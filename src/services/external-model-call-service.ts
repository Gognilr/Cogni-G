import { TaskType, CallStatus, AuditActionCode, TaskStatus, RecommendationType, GoalType, ActionTargetType, ActionDirection, PriorityLevel, RiskLevel, ConfidenceLevel, ExpertDecisionStatus } from '../shared/enums';
import { promptTemplateRepository } from '../repositories/prompt-template-repository';
import { isSandboxActive } from '../main/sandbox-mode';
import { taskRepository } from '../repositories/task-repository';
import { processRepository } from '../repositories/process-repository';
import { auditRepository } from '../repositories/audit-repository';
import { recommendationRepository } from '../repositories/recommendation-repository';
import { settingsRepository } from '../repositories/settings-repository';
import { routingPolicyRepository } from '../repositories/routing-policy-repository';
import { promptRenderingService, RenderedPrompt } from './prompt-rendering-service';
import { v2ProtocolAdapter, V2ResponsePayload } from './v2-protocol-adapter';
import { taskStateMachine } from './task-state-machine';
import { taskContextBuilder } from './task-context-builder';
import { desensitizationPipeline } from './desensitization-pipeline';
import { ruleEngineService } from './rule-engine-service';
import { mlBridgeService } from './ml-bridge-service';
import { recommendationVerifier } from './recommendation-verifier';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';

export interface ModelCallConfig {
  endpoint_url: string;
  api_key?: string;
  timeout_ms: number;
  model_type?: string;
  /** 由 getActiveProviderConfig() 传入，用于构造 OpenAI 兼容请求体 */
  temperature?: number;
  max_tokens?: number;
  system_prompt_prefix?: string;
  /** 模型上下文窗口大小，用于自动裁剪过大的上下文 */
  input_token_limit?: number;
}

export interface ModelCallResult {
  success: boolean;
  request_id: string;
  call_status: CallStatus;
  audit_id: number;
  response?: V2ResponsePayload;
  error_message?: string;
  duration_ms: number;
  /** F 多模型：本次落库的建议条数（callMultiModel 聚合判据用） */
  recommendation_count?: number;
}

/**
 * F 真·多模型主流程：单次调用的可选参数。全部可选、默认 undefined →
 * 单发路径字节级不变；仅 callMultiModel 在并行分发时逐 provider 传入。
 */
export interface MultiCallOptions {
  /** 绑定指定 provider（跳过 GD-3 编排器"选一个"；local/cloud 门禁仍按 provider_type 决定） */
  forceProviderId?: string;
  /** 抑制结尾的成功/失败状态机推进（交 callMultiModel 跑完全部模型后统一收尾） */
  suppressFinalTransition?: boolean;
  /** 给本次落库的建议打来源模型标签（决策中心分组展示用） */
  recommendationTag?: { source_provider_id?: string; source_model_name?: string };
}

const MAX_RESPONSE_BYTES = 50 * 1024 * 1024; // 50 MB — 防止超大响应 OOM

// ── P2-3：SHAP 归因一致性 ─────────────────────────────────────────────────────
// 从 shap_json（ML server 返回的归因列表）提取全局 Top-k 特征，
// 与建议引用的 evidence_fields_json（E 集合，P2-1 实现后填充）计算交集覆盖率。
// 契约：shap_json 格式 = Array<{field_code, top_features: Array<{feature, shap_value?}>}>
function computeShapConsistency(
  evidenceFieldCodes: string[],
  shapJson: string | null,
  k = 8,
): { consistency: number | null; topShapFields: string[]; suspectCitations: string[] } {
  const result = { consistency: null as number | null, topShapFields: [] as string[], suspectCitations: [] as string[] };
  if (!shapJson) return result;

  try {
    const shapList = JSON.parse(shapJson) as Array<{
      field_code?: string;
      top_features?: Array<{ feature?: string; shap_value?: number; contribution?: number }>;
    }>;

    // 从所有预测目标的 top_features 汇总全局特征重要性（|shap_value| 或 |contribution|）
    const featureScore = new Map<string, number>();
    for (const sv of shapList) {
      for (const tf of sv.top_features ?? []) {
        const feat = tf.feature;
        if (!feat) continue;
        const score = Math.abs(Number(tf.shap_value ?? tf.contribution ?? 0));
        featureScore.set(feat, (featureScore.get(feat) ?? 0) + score);
      }
    }

    // 按累积分数降序排列，取前 k*2 条用于 suspect 检测
    const ranked = [...featureScore.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([f]) => f);

    result.topShapFields = ranked.slice(0, k);

    // suspect_citations：E 中排名 > 15 的字段（模型认为不重要，AI 却引用 → 疑似虚引）
    const rankIndex = new Map(ranked.map((f, i) => [f, i + 1]));
    if (evidenceFieldCodes.length > 0) {
      result.suspectCitations = evidenceFieldCodes.filter(f => {
        const rank = rankIndex.get(f);
        return rank !== undefined && rank > 15;
      });

      // S = top-k SHAP 字段集合；E = 证据字段集合
      const S = new Set(result.topShapFields);
      const intersection = evidenceFieldCodes.filter(f => S.has(f)).length;
      result.consistency = intersection / Math.min(evidenceFieldCodes.length, k);
    }
  } catch { /* 解析失败 → null */ }

  return result;
}

// ── P2-4：四分量加权聚合最终置信度 ─────────────────────────────────────────────
// formula: final = Σ(wi×ci) / Σ(wi)  其中 wi 仅对非 null 分量归一化
// 默认权重 [ml=0.50, verification=0.25, shap=0.15, self_check=0.10]（可由 app_settings 覆盖）
// 分量缺失（null）时自动归一化剩余权重，不强制使用 0 填充
function aggregateFinalConfidence(params: {
  ml_confidence: number | null;
  verification_score: number | null;
  shap_consistency: number | null;
  self_check_bonus: number | null;
  weights?: [number, number, number, number];
}): number | null {
  const w = params.weights ?? [0.50, 0.25, 0.15, 0.10];
  const components = [
    { v: params.ml_confidence, w: w[0] },
    { v: params.verification_score, w: w[1] },
    { v: params.shap_consistency, w: w[2] },
    { v: params.self_check_bonus, w: w[3] },
  ].filter(c => c.v !== null && c.v !== undefined && Number.isFinite(c.v as number));

  if (components.length === 0) return null;

  const totalW = components.reduce((s, c) => s + c.w, 0);
  if (totalW === 0) return null;
  const weighted = components.reduce((s, c) => s + (c.v as number) * c.w, 0);
  return Math.round((weighted / totalW) * 10000) / 10000;
}

export class ExternalModelCallService {
  private config: ModelCallConfig = {
    endpoint_url: '',
    timeout_ms: 30000,
  };

  setConfig(config: Partial<ModelCallConfig>): void {
    this.config = { ...this.config, ...config };
  }

  getConfig(): ModelCallConfig {
    return { ...this.config };
  }

  async callExternalModel(taskId: number, operatorName: string, opts?: MultiCallOptions): Promise<ModelCallResult> {
    const startTime = Date.now();
    const requestId = uuidv4();
    // F 多模型：本次落库的建议条数（成功路径累加；供 callMultiModel 聚合）
    let _recCountThisCall = 0;
    // P2-T5：为本次分析生成唯一快照 ID（供 CBR 和审计追溯使用）
    const snapshotId = uuidv4();

    const task = taskRepository.getTaskById(taskId);
    if (!task) {
      return {
        success: false,
        request_id: requestId,
        call_status: CallStatus.FAILED,
        audit_id: 0,
        error_message: '任务不存在',
        duration_ms: Date.now() - startTime,
      };
    }

    // 注：外发确认（outbound_permission）门禁已下移到「GD-3 provider 路由」之后，
    // 仅对云端路径强制；本地路径数据不出本机，无需外发确认（见下方 isLocalProvider 分支）。

    // 图谱硬阻断：cp_graph_nodes 为空时拒绝分析，要求操作员先完成工艺建模
    {
      let _gNodeCount = 0;
      try {
        const { graphRepository: _grc } = require('../repositories/graph-repository') as typeof import('../repositories/graph-repository');
        _gNodeCount = _grc.listAllNodes().length;
      } catch { /* 查询异常视为图谱为空 */ }
      if (_gNodeCount === 0) {
        auditRepository.writeAuditLog({
          action_code: 'GRAPH_EMPTY_BLOCKED',
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: operatorName,
          detail_json: JSON.stringify({ reason: '工艺图谱节点为空，分析已硬阻断' }),
        });
        return {
          success: false,
          request_id: requestId,
          call_status: CallStatus.FAILED,
          audit_id: 0,
          error_message: '🚫 工艺图谱未建立：请先在「工艺图谱」页面完成节点与管线录入，再发起分析。',
          duration_ms: Date.now() - startTime,
        };
      }
    }

    // 注：端点校验已下移到「GD-3 provider 路由」之后（针对绑定后的实际目标 provider 校验），
    // 避免初始默认 provider 无端点却要路由到本地模型时被误拒。

    // 注：G6 DP 差分隐私预算检查已下移到「GD-3 provider 路由」之后，
    // 仅对云端外发路径生效；本地路径不出网，不计入差分隐私预算。

    const activeTemplate = promptTemplateRepository.getActiveTemplate(task.task_type, this.config.model_type);
    if (!activeTemplate) {
      return {
        success: false,
        request_id: requestId,
        call_status: CallStatus.FAILED,
        audit_id: 0,
        error_message: `未找到 ${task.task_type} 类型的启用模板`,
        duration_ms: Date.now() - startTime,
      };
    }

    const activeVersion = promptTemplateRepository.getPromptTemplateVersionDetail(
      activeTemplate.template_code,
      activeTemplate.active_version_no
    );
    if (!activeVersion) {
      return {
        success: false,
        request_id: requestId,
        call_status: CallStatus.FAILED,
        audit_id: 0,
        error_message: '启用的模板版本不存在',
        duration_ms: Date.now() - startTime,
      };
    }

    const taskDetail = processRepository.getTaskDetail(taskId);
    if (!taskDetail) {
      return {
        success: false,
        request_id: requestId,
        call_status: CallStatus.FAILED,
        audit_id: 0,
        error_message: '任务详情获取失败',
        duration_ms: Date.now() - startTime,
      };
    }

    // P1-4：renderTemplate 已下移到 desensitize 之后（约束界值脱敏依赖脱敏阶段写入的
    // task_field_mappings 仿射参数，且需知 isLocalProvider 决定云端脱敏/本地明文）。
    let renderedPrompt: RenderedPrompt;

    const contextPackage = taskContextBuilder.build(taskDetail);

    // F6：读取当前任务类型激活的脱敏策略模板（先按 task_type 精确匹配，再回退 global）
    let activeTemplateId: number | undefined;
    try {
      const { auditRepository: ar } = require('../repositories/audit-repository');
      const fromActivation = ar.getActiveTemplateIdForTaskType(task.task_type);
      if (fromActivation != null) {
        activeTemplateId = fromActivation;
      } else {
        // 向后兼容：旧版用 settings 键 active_strategy_template_id 存全局激活
        const { settingsRepository: sr } = require('../repositories/settings-repository');
        const stored: string | undefined = sr.get('active_strategy_template_id');
        if (stored && stored.trim() !== '') {
          const parsed = parseInt(stored, 10);
          if (!isNaN(parsed)) activeTemplateId = parsed;
        }
      }
    } catch { /* 无模板配置时忽略 */ }

    // ── ML 推理 + 第一道规则校验（前移：为 GD-3 路由提供新鲜信号）────────────────
    // 方案①：本地可信 ML 服务直接消费【原始】contextPackage（不依赖脱敏，跨任务自洽）。
    // 前移原因：其 trust/ood/confidence 信号驱动 hybrid 模式的自动升级判断，
    // 必须在 provider 路由决策之前就绪。本地 ML 运行于 localhost + X-ML-Token + 同机，
    // 处于「数据不出本机」的保密边界内。
    let mlPrediction: { prediction_json: string; shap_json: string | null; anomaly_flags_json: string | null; model_version: string | null } | null = null;
    let firstRuleResult: { passed: boolean; violations: Array<{ field_code: string; violation_level: string; rule_description: string; actual_value: number; limit_value: number }>; summary: string } =
      { passed: true, violations: [], summary: '跳过' };
    // P1-01 安全门：任务未落定所属工艺（process_code 为空）时**禁止**调用 ML 预测。
    //   否则 mlBridgeService 会以 undefined process_code 路由到默认工艺（needle_coke）引擎，
    //   用错误工艺的模型预测本任务 → 静默模型误用（审查红线）。此处硬阻断，主链路按
    //   mlPrediction=null 既有降级路径继续（规则/LLM 不受影响），并审计 + 引导用户落定工艺。
    const _taskProcCode = (typeof task.process_code === 'string' && task.process_code.trim()) ? task.process_code.trim() : null;
    if (!_taskProcCode) {
      mlPrediction = null;
      firstRuleResult = { passed: true, violations: [], summary: '任务未落定工艺，已跳过 ML 预测（避免模型误用）' };
      try {
        auditRepository.writeAuditLog({
          action_code: 'ML_PREDICT_SKIPPED_NO_PROCESS',
          action_target_type: 'task', action_target_id: taskId, operator_name: 'system',
          detail_json: JSON.stringify({ reason: '任务 process_code 为空，跳过 ML 预测以避免落入默认工艺模型' }),
        });
      } catch { /* 审计失败不阻断 */ }
    } else {
      try {
        mlPrediction = await mlBridgeService.predict({
          task_id: taskId,
          context_json: contextPackage as unknown as Record<string, unknown>,
        });
        // ML 已在真实物理空间，预测值无需逆变换，直接用于规则校验（对比真实 safe_range）
        const predictions = JSON.parse(mlPrediction.prediction_json || '{}').predictions || [];
        firstRuleResult = ruleEngineService.checkMLOutput(taskId, {
          predictions: predictions as Array<{ field_code: string; predicted_value: number }>,
        });
      } catch (mlErr) {
        mlPrediction = null;
      }
    }

    // 通用元规则（global 作用域，G2/G3/G4/G5）：与具体工厂/图谱无关，对输入数据 + 图谱
    // 评估后并入第一道拦截结果（驱动 hybrid 升级判断 + 决策中心可见）。异常自动跳过。
    try {
      const globalRes = ruleEngineService.evaluateGlobalConstraints(taskId);
      if (globalRes.violations.length > 0) {
        firstRuleResult.violations = firstRuleResult.violations.concat(
          globalRes.violations as typeof firstRuleResult.violations
        );
        if (!globalRes.passed) firstRuleResult.passed = false;
        firstRuleResult.summary = `${firstRuleResult.violations.length}项违规`;
      }
    } catch { /* 通用规则评估异常不阻断主管线 */ }

    // ── GD-3: 策略驱动的 provider 路由（编排器决策 → 绑定本次调用，不改全局默认）──
    // cloud_only → 云端脱敏外发；local_only → 本地原始数据；hybrid → 本地优先，
    // 按本次 ML 信号（trust/ood/confidence/规则违例）自动升级到云端。
    // 安全保守原则：解析失败时维持云端脱敏路径（宁可误脱敏也不误裸发）。
    let _resolvedProviderType: 'local' | 'cloud' = 'cloud';
    let _resolvedProviderId = 'unknown';
    let _routingMode: 'cloud_only' | 'local_only' | 'hybrid' = 'cloud_only';
    let _escalated = false;
    let _escalationReason: import('../shared/types/ai-envelope').EscalationReason | null = null;
    try {
      const { modelConfigService: _mcs } = require('./model-config-service') as typeof import('./model-config-service');

      // F 多模型：forceProviderId 直接绑定该 provider，跳过编排器"选一个"。
      // local/cloud 安全门禁（脱敏/明文、DP、金丝雀）仍按 provider_type 决定，一字不动。
      if (opts?.forceProviderId) {
        let _bound = _mcs.getProvider(opts.forceProviderId);
        if (!_bound) _bound = _mcs.getDefaultProvider();
        if (_bound) {
          this.setConfig(_mcs.buildProviderCallConfig(_bound));
          _resolvedProviderType = _bound.provider_type === 'local' ? 'local' : 'cloud';
          _resolvedProviderId = _bound.id || opts.forceProviderId;
          _routingMode = _resolvedProviderType === 'local' ? 'local_only' : 'cloud_only';
        }
      } else {
      const { aiOrchestratorService: _orch } = require('./ai-orchestrator-service') as typeof import('./ai-orchestrator-service');

      // 从本次新鲜 ML 预测提取升级信号
      let _trust: number | null = null, _conf: number | null = null;
      let _ood: import('../shared/types/ai-envelope').OodStatus | null = null;
      if (mlPrediction) {
        try {
          const _pj = JSON.parse(mlPrediction.prediction_json || '{}');
          _trust = _pj.trust_score ?? null;
          _conf = _pj.confidence_score ?? null;
          _ood = _pj.ood_status ?? null;
        } catch { /* 信号缺失 → null（编排器保守升级） */ }
      }

      // 2026-06-09：运行模式收紧到任务级——任务创建时锁定的策略优先于全局配置
      // H6：沙箱模式强制 local_only（数据绝不出沙箱：不消耗 DP 预算、不污染反哺语料）
      const _forcedPolicy = isSandboxActive()
        ? 'local_only'
        : ((task.forced_routing_policy as 'cloud_only' | 'local_only' | 'hybrid' | null | undefined) ?? null);
      const _decision = _orch.decide({
        task_id: taskId,
        interactive: false,                 // 后台队列 = 深度分析路径
        trust_score: _trust,
        confidence_score: _conf,
        ood_status: _ood,
        rule_violations: firstRuleResult.violations.length,
        manual_override: null,
        forced_policy: _forcedPolicy,
      });
      _routingMode = _decision.routing_mode;
      _escalated = !!_decision.will_escalate && _decision.routing_mode === 'hybrid';
      _escalationReason = _decision.escalation_reason;

      const _status = _orch.getStatus();
      // 解析目标 provider id：升级/云端 → 云端 provider；否则 → 决策给出的本地 provider
      const _targetId: string | null = _decision.will_escalate
        ? (_status.cloud_provider_id || null)
        : (_decision.selected_local_provider_id || null);
      // 回退链：显式 id → 按类型查启用 provider → 全局默认
      let _bound = _targetId ? _mcs.getProvider(_targetId) : null;
      if (!_bound) _bound = _mcs.findEnabledProviderByType(_decision.will_escalate ? 'cloud' : 'local');
      if (!_bound) _bound = _mcs.getDefaultProvider();
      if (_bound) {
        this.setConfig(_mcs.buildProviderCallConfig(_bound));
        _resolvedProviderType = _bound.provider_type === 'local' ? 'local' : 'cloud';
        _resolvedProviderId = _bound.id || 'unknown';
      }
      } // end else（非 forceProviderId）
    } catch { /* 路由解析失败 → 维持队列注入的默认配置（云端脱敏路径） */ }
    const isLocalProvider = _resolvedProviderType === 'local';

    // P3-1：读取调用模式（single | two_stage）。读取失败/旧库无列 → single（向下兼容）。
    // G7：读取工具调用回路开关（默认关闭）。
    let _callMode: 'single' | 'two_stage' = 'single';
    let _toolLoopEnabled = false;
    try {
      const _rc = routingPolicyRepository.getConfig();
      _callMode = _rc.call_mode;
      _toolLoopEnabled = !!_rc.tool_loop_enabled;
    } catch { _callMode = 'single'; _toolLoopEnabled = false; }

    // ── 云端路径门禁（本地路径不出网，全部跳过）：外发确认 + DP 预算 ──────────────
    if (!isLocalProvider) {
      if (!task.outbound_permission) {
        return {
          success: false, request_id: requestId, call_status: CallStatus.CANCELLED,
          audit_id: 0, error_message: '任务未完成外发确认，禁止调用外部模型',
          duration_ms: Date.now() - startTime,
        };
      }
      // G6: DP 差分隐私预算检查（每日外发调用次数上限，仅云端外发计入）
      // P3-1：两段式如实计费——需预留 2 次额度（诊断段 + 开方段）。
      const dpBudgetCheck = this.checkDpBudget();
      const _needBudget = _callMode === 'two_stage' ? 2 : 1;
      if (dpBudgetCheck.remaining < _needBudget) {
        auditRepository.writeAuditLog({
          action_code: 'DP_BUDGET_EXHAUSTED', action_target_type: 'analysis_task',
          action_target_id: taskId, operator_name: operatorName,
          detail_json: JSON.stringify({ used: dpBudgetCheck.used, limit: dpBudgetCheck.limit, need: _needBudget }),
        });
        return {
          success: false, request_id: requestId, call_status: CallStatus.CANCELLED,
          audit_id: 0,
          error_message: _needBudget > 1
            ? `差分隐私预算不足（两段式调用需 ${_needBudget} 次额度，今日剩余 ${dpBudgetCheck.remaining}/${dpBudgetCheck.limit}，明日重置）`
            : `差分隐私预算已耗尽（今日已调用 ${dpBudgetCheck.used}/${dpBudgetCheck.limit} 次，明日重置）`,
          duration_ms: Date.now() - startTime,
        };
      }
    }
    // 端点校验（云端/本地均需）：绑定后的 this.config.endpoint_url 为实际目标
    if (!this.config.endpoint_url) {
      return {
        success: false, request_id: requestId, call_status: CallStatus.FAILED,
        audit_id: 0,
        error_message: isLocalProvider
          ? '本地模型端点未配置，请在「模型接口配置」填写本地服务地址（如 http://localhost:11434/v1/chat/completions）'
          : '外部模型端点未配置',
        duration_ms: Date.now() - startTime,
      };
    }

    // ── GD-2 条件脱敏网关：本地原始 / 云端脱敏 ─────────────────────────────────
    const desensitizedPackage = isLocalProvider
      // 本地路径：原始数据直接使用，保留真实字段名/真实化学名（激活模型化工知识库）
      ? (contextPackage as unknown as ReturnType<typeof desensitizationPipeline.desensitize>)
      // 云端路径：现有确定性脱敏（GD-6 守卫：模式A行为精确复现）
      : desensitizationPipeline.desensitize(taskId, contextPackage, { templateId: activeTemplateId });

    // P1-4：约束前置披露——在脱敏之后渲染 prompt。
    //   云端路径：传入 boundCtx，physical_constraints/candidate_space 的界值按字段值同一
    //   线性变换脱敏（与脱敏值同坐标系），P0 屏蔽字段约束整条剔除（界值泄露量级）。
    //   本地路径：不传 boundCtx，界值保持明文（数据不出本机）。
    const boundCtx = isLocalProvider ? undefined : {
      transform: (fieldCode: string, rawValue: number): number | null =>
        desensitizationPipeline.desensitizeBoundValue(taskId, fieldCode, rawValue),
    };
    // G9 知识包 RAG：预取本厂资料/行业参考双块（fail-open，失败不阻断主流程）
    const ragBlocks = await this.fetchRagBlocks(task, taskDetail);

    try {
      renderedPrompt = promptRenderingService.renderTemplate(
        activeVersion, taskDetail, this.config.model_type, undefined, boundCtx, ragBlocks,
      );
    } catch (err) {
      return {
        success: false,
        request_id: requestId,
        call_status: CallStatus.FAILED,
        audit_id: 0,
        error_message: `模板渲染失败: ${err}`,
        duration_ms: Date.now() - startTime,
      };
    }

    const requestPayload = v2ProtocolAdapter.assembleRequestPayload({
      task_type: task.task_type,
      model_type: this.config.model_type,
      rendered_prompt: renderedPrompt.rendered_text,
      task_context: desensitizedPackage.task_summary as unknown as Record<string, unknown>,
      input_context: (desensitizedPackage as unknown as Record<string, unknown>),
      knowledge_context: this.buildKnowledgeContext(task, taskDetail),
      analysis_options: this.buildAnalysisOptions(task.task_type),
      security_context: this.buildSecurityContext(task),
      ml_context: mlPrediction ? {
        prediction_json: mlPrediction.prediction_json,
        shap_json: mlPrediction.shap_json,
        anomaly_flags_json: mlPrediction.anomaly_flags_json,
        rule_check_passed: firstRuleResult.passed,
        rule_violation_count: firstRuleResult.violations.length,
      } : undefined,
    });

    // requestPayloadStr / hash / preview 仅用于审计日志，不发往外部 API
    // 安全修复：preview 只保存结构化摘要（层名+字段数），不落盘任何业务值，防止敏感上下文二次存入审计表
    const requestPayloadStr = JSON.stringify(requestPayload);
    const requestPayloadHash = `sha256:${crypto.createHash('sha256').update(requestPayloadStr).digest('hex').slice(0, 16)}`;
    const payloadSummaryParts: string[] = [];
    try {
      const payloadAny = requestPayload as unknown as Record<string, unknown>;
      const msgs = payloadAny['messages'] as Array<unknown> | undefined;
      if (msgs) payloadSummaryParts.push(`messages:${msgs.length}`);
      const ctx = payloadAny['context'] as Record<string, unknown> | undefined;
      if (ctx) {
        const layerNames = ['layer1_task_basic', 'layer2_raw_materials', 'layer3_process_dynamic', 'layer4_intermediate', 'layer5_product_quality'];
        for (const ln of layerNames) {
          if (ctx[ln]) {
            const val = ctx[ln];
            const cnt = Array.isArray(val) ? val.length : (typeof val === 'object' && val ? Object.keys(val).length : 1);
            payloadSummaryParts.push(`${ln}:${cnt}`);
          }
        }
      }
    } catch { /* 摘要生成失败不阻断主流程 */ }
    const requestPayloadPreview = `[摘要] ${payloadSummaryParts.join(', ')} | hash:${requestPayloadHash}`;

    // ── 构造 OpenAI 兼容格式请求体 ──
    // main/index.ts 在调用前已通过 getActiveProviderConfig() → setConfig() 注入了
    // temperature / max_tokens / system_prompt_prefix，此处直接从 this.config 读取。
    // model_type 格式为 "vendor:model_name"，API 只需 model_name 部分。
    const rawModelType = this.config.model_type || 'deepseek-v4-pro';
    const apiModelName = rawModelType.includes(':') ? rawModelType.split(':').slice(1).join(':') : rawModelType;
    const apiTemperature = typeof this.config.temperature === 'number' ? this.config.temperature : 0.7;
    const apiMaxTokens = typeof this.config.max_tokens === 'number' ? this.config.max_tokens : 8192;
    const apiSystemPrefix = this.config.system_prompt_prefix || '';

    // ── Token 预算裁剪：避免超出模型上下文窗口 ──
    const inputTokenLimit = typeof this.config.input_token_limit === 'number'
      ? this.config.input_token_limit
      : 32768;
    const systemTokens = apiSystemPrefix ? this.estimateTokens(apiSystemPrefix) : 0;
    const promptTokens = this.estimateTokens(renderedPrompt.rendered_text);
    const contextBudget = inputTokenLimit - apiMaxTokens - systemTokens - promptTokens - 600;
    // GD-2: 本地路径跳过 token 裁剪和字段名剥离（真实字段名保留以激活化工知识库）
    // 云端路径保持现有行为（GD-6：裁剪→剥离字段名，模式A精确复现）
    const prunedPackage = isLocalProvider
      ? (desensitizedPackage as unknown as Record<string, unknown>)
      : this.pruneContextForTokenBudget(desensitizedPackage as unknown as Record<string, unknown>, contextBudget);

    // T5：彻底移除真实字段名（仅云端路径；本地路径真实字段名是激活知识库的关键）
    // #16：在字段名脱敏之外，再剥离结构性标识符（设备位号 node_code / 设备·物料·区域·工段
    // 真实名称 / plant_code / node_id）——这些此前裸露在六层包结构中随包出境，是"位号未脱敏"
    // 的根因，也是金丝雀对合规外发误拦的来源。一致性抽象别名（UNIT_n/区域n…）保留拓扑可读性。
    const strippedPackage = isLocalProvider
      ? prunedPackage
      : this.stripStructuralIdentifiers(this.stripRealFieldNames(prunedPackage));

    const contextJson = JSON.stringify(strippedPackage, null, 2);
    // DR-7：外发 contextJson 的 SHA256 摘要（防篡改），写入 decision_snapshots.raw_input_hash
    const rawInputHash = crypto.createHash('sha256').update(contextJson, 'utf8').digest('hex');
    const mlBlock = this.buildMLContextBlock(mlPrediction, firstRuleResult);
    const analysisHints = this.buildAnalysisHints(strippedPackage);
    const resampleBlock = this.buildResamplingSuggestions(mlPrediction, strippedPackage);

    // GD-2 Stage 1: 本地路径构建证据块（含真实字段名和预测绝对值；不出网）
    let _localEvidenceBlock = '';
    if (isLocalProvider) {
      try {
        const { buildLocalContextPack } = require('./local-context-builder') as typeof import('./local-context-builder');
        const _rawMats = (taskDetail.raw_materials || []) as Parameters<typeof buildLocalContextPack>[2];
        const _procMetrics = (taskDetail.process_metric_values || []) as Parameters<typeof buildLocalContextPack>[3];
        _localEvidenceBlock = buildLocalContextPack(taskId, mlPrediction, _rawMats, _procMetrics).evidence_block_text;
      } catch { /* 证据块构建失败不阻断主流程 */ }
    }

    // GD-2: T3 出站审计记录（仅云端路径）；本地路径在 GD-5 血缘里标注"原始数据未出本机"
    let _outboundApprovalUuid: string | null = null;
    if (!isLocalProvider) {
      try {
        const { outboundSecurityRepository: _osr } = require('../repositories/outbound-security-repository') as typeof import('../repositories/outbound-security-repository');

        // A2 修复：从 task_field_mappings 取真实字段分级计数（告别 0/0/0 占位符）
        let _fieldSummary = { total: 0, a: 0, b: 0, c_blocked: 0, map: [] as import('../repositories/outbound-security-repository').DesensFieldEntry[] };
        try {
          const db = require('../main/database').getDatabase() as import('better-sqlite3').Database;
          const mappings = db.prepare(
            `SELECT tfm.original_field_code, tfm.original_field_name, tfm.desensitized_value,
                    COALESCE(fc.classification, 'B') as classification
             FROM task_field_mappings tfm
             LEFT JOIN field_classification fc ON fc.field_code = tfm.original_field_code
             WHERE tfm.task_id = ? AND tfm.strategy_type != 'FIELD_ALIAS'
             ORDER BY tfm.created_at DESC LIMIT 100`
          ).all(taskId) as Array<{ original_field_code: string; original_field_name: string; desensitized_value: string; classification: string }>;

          const seen = new Set<string>();
          for (const m of mappings) {
            if (seen.has(m.original_field_code)) continue;
            seen.add(m.original_field_code);
            const cls = m.classification as 'A' | 'B' | 'C';
            _fieldSummary.total++;
            if (cls === 'A') _fieldSummary.a++;
            else if (cls === 'C') _fieldSummary.c_blocked++;
            else _fieldSummary.b++;
            _fieldSummary.map.push({
              real_label: m.original_field_name || m.original_field_code,
              alias: m.desensitized_value || '',
              class: cls,
            });
          }
        } catch { /* 字段统计失败时回退 0/0/0，不阻断 */ }

        const _approval = _osr.createApproval({
          task_id: taskId,
          snapshot_id: snapshotId,
          target_provider_id: _resolvedProviderId,
          desensitization_applied: true,
          field_summary: _fieldSummary,
          payload_hash: requestPayloadHash,
          escalation_reason: 'manual_override',
          escalation_detail: { routing_stage: 1, note: 'Stage1 cloud call - auto-approved' },
          expires_minutes: 60,
        });
        // Stage 1：云端调用自动批准（出站审批人工闸开关由 require_outbound_approval 控制，Stage 2+ 生效）
        _osr.approve(_approval.approval_uuid, operatorName || '系统', 'Stage1 automatic pre-approval');
        _osr.consumeApproval(_approval.approval_uuid);
        _outboundApprovalUuid = _approval.approval_uuid;
      } catch { /* T3 写入失败不阻断主流程 */ }
    }

    const _contextLabel = isLocalProvider
      ? '【工艺数据上下文（原始数据·本地专属·不出网）】'
      : '【工艺数据上下文（已脱敏）】';
    const userContent = `${renderedPrompt.rendered_text}\n\n---\n\n${_contextLabel}\n\`\`\`json\n${contextJson}\n\`\`\`${analysisHints ? '\n\n' + analysisHints : ''}${mlBlock ? '\n\n' + mlBlock : ''}${resampleBlock ? '\n\n' + resampleBlock : ''}${_localEvidenceBlock ? '\n\n' + _localEvidenceBlock : ''}`;

    // ── Phase 9-T4：图拓扑感知脱敏路径（零回归风险）──────────────────────────
    // 若图谱有节点 → 启用 YAML Prompt 蜕变范式；否则回退到现有 JSON 路径。
    let _graphObfCtx: import('./obfuscation-engine').ObfuscationContext | null = null;
    let _graphModeEnabled = false;
    let _graphSystemPrompt = '';
    // Phase 11-T2/T3：物理校验结果（供图谱建议保存后写入 P1/P4 双模态字段）
    let _graphMassViolations: Array<{ node_id: string; display_name: string; imbalance_ratio: number }> = [];
    let _graphHeadWarnings: Array<{ from_node_name: string; to_node_name: string }> = [];
    try {
      const { graphRepository: gRepo } = require('../repositories/graph-repository') as typeof import('../repositories/graph-repository');
      const gNodes = gRepo.listAllNodes();
      if (gNodes.length > 0) {
        const { createObfuscationContext } = require('./obfuscation-engine') as typeof import('./obfuscation-engine');
        const { buildStructuredPrompt, buildTemporalSnapshots } = require('./llm-gateway') as typeof import('./llm-gateway');
        const { graphRagService: gRag } = require('./graph-rag-service') as typeof import('./graph-rag-service');

        _graphObfCtx = createObfuscationContext(taskId);
        const gEdges = gRepo.listAllEdges();
        const massVio = gRag.validateMassBalance(gNodes, gEdges);
        const anchorId = massVio.length > 0 ? massVio[0].node_id : null;
        // 缓存物理校验结果，供下方图谱建议保存后判定 P1/P4
        _graphMassViolations = massVio;
        try { _graphHeadWarnings = gRag.validateHydraulicHead(gNodes, gEdges); } catch { _graphHeadWarnings = []; }

        let snNodes = gNodes;
        let snEdges = gEdges;
        if (anchorId) {
          try {
            const sub = gRepo.getSubgraph(anchorId, 2, 1);
            if (sub.nodes.length > 1) { snNodes = sub.nodes; snEdges = sub.edges; }
          } catch { /* 回退全图 */ }
        }

        const tSnapshots = buildTemporalSnapshots(taskDetail.process_metric_values, gNodes);
        const gwOut = buildStructuredPrompt({
          taskId,
          taskObjective: task.target_summary ?? '',
          subgraph: { nodes: snNodes, edges: snEdges, anchorNodeId: anchorId },
          temporalMetrics: tSnapshots,
          obfuscationCtx: _graphObfCtx,
        });
        if (gwOut.graphMode) {
          _graphModeEnabled = true;
          _graphSystemPrompt = gwOut.systemPrompt;
        }
      }
    } catch { /* 图谱路径失败时静默回退 */ }
    // ──────────────────────────────────────────────────────────────────────────

    const apiMessages: Array<{ role: string; content: string }> = [];
    // 合并图谱 YAML 系统提示 + 原有系统前缀
    const _combinedSystem = [_graphSystemPrompt, apiSystemPrefix].filter(Boolean).join('\n\n---\n\n');
    if (_combinedSystem) {
      apiMessages.push({ role: 'system', content: _combinedSystem });
    }
    apiMessages.push({ role: 'user', content: userContent });

    // ── P3-1 两段式调用：Stage 1 诊断（仅诊断，不开方）────────────────────────────
    // 在 Stage 2（现有五段式开方）之前先做一次"工况诊断"调用，把诊断结论块注入 Stage 2
    // 的 user 消息。两段共用同一脱敏映射（伪名一致性天然保证），各段输出短→根治截断。
    // 图谱 YAML 模式（_graphModeEnabled）是另一套单发结构化范式，不与两段式组合。
    let _diagnosisJson: string | null = null;      // Stage 1 诊断 JSON（供快照 + 决策中心诊断卡）
    let _toolTraceJson: string | null = null;      // G7：工具调用轨迹 JSON（供快照 + 决策中心审查）
    let _solutionStage: 'single' | 'solution' = 'single'; // Stage 2 语料的 call_stage 标记
    if (_callMode === 'two_stage' && !_graphModeEnabled) {
      const _diagInstruction = this.buildDiagnosisInstruction();
      const _stage1User = `${_diagInstruction}\n\n---\n\n${_contextLabel}\n\`\`\`json\n${contextJson}\n\`\`\`${mlBlock ? '\n\n' + mlBlock : ''}`;
      const _stage1Messages: Array<{ role: string; content: string }> = [];
      if (_combinedSystem) _stage1Messages.push({ role: 'system', content: _combinedSystem });
      _stage1Messages.push({ role: 'user', content: _stage1User });

      // 出境前兜底清洗整组消息（含 system + mlBlock 等包外自由文本），与金丝雀扫同一文本对齐
      this.scrubMessagesForOutbound(taskId, _stage1Messages, isLocalProvider);

      // 金丝雀闸（云端）：Stage 1 出境文本——命中阻断则整体中止（不降级，因 Stage 2 同上下文必同样命中）
      const _g1 = this.runCanaryGate(taskId, operatorName, requestId, isLocalProvider,
        _stage1Messages.map(m => m.content).join('\n'), startTime);
      if (_g1) return _g1;

      const _s1 = await this.runDiagnosisStage({
        taskId, operatorName, requestId, isLocalProvider,
        messages: _stage1Messages,
        apiModelName, apiMaxTokens,
        snapshotId, taskType: task.task_type,
        promptTemplateCode: activeTemplate.template_code,
        promptVersionNo: typeof activeTemplate.active_version_no === 'number' ? activeTemplate.active_version_no : undefined,
        desensitizedPrompt: _diagInstruction,
        systemPrompt: apiSystemPrefix || undefined,
      });

      if (_s1.degraded) {
        // 失败降级：审计降级原因，回退单段（Stage 2 不注入诊断块，按现有协议执行一次）
        auditRepository.writeAuditLog({
          action_code: 'TWO_STAGE_DEGRADED',
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: operatorName,
          detail_json: JSON.stringify({ request_id: requestId, reason: _s1.degradeReason ?? 'Stage1 失败' }),
        });
      } else {
        _solutionStage = 'solution';
        _diagnosisJson = _s1.diagnosisJson;
        // 把诊断结论块注入 Stage 2 的 user 消息（apiBody 在下方构造时自动包含）
        apiMessages[apiMessages.length - 1].content += '\n\n' + _s1.diagnosisBlock;
      }
    }
    // ──────────────────────────────────────────────────────────────────────────

    // ── G7 LLM 工具调用回路（agentic，≤2 轮只读工具）────────────────────────────
    // 在最终开方调用之前，先给模型提供本地只读工具（衡算/历史统计/单位换算），
    // 模型可请求工具→主进程执行（结果脱敏到伪名坐标系）→回灌，最多 2 轮，
    // 第 3 轮即下方既有的最终调用（强制最终答案）。工具结果块注入最终 user 消息。
    // 图谱 YAML 模式（_graphModeEnabled，字段为伪名 F_xxxx）暂不组合，与两段式同口径跳过。
    if (_toolLoopEnabled && !_graphModeEnabled) {
      const _tr = await this.runToolRounds({
        taskId, operatorName, requestId, isLocalProvider,
        baseMessages: apiMessages,
        apiModelName, apiMaxTokens,
        snapshotId, taskType: task.task_type,
        promptTemplateCode: activeTemplate.template_code,
        promptVersionNo: typeof activeTemplate.active_version_no === 'number' ? activeTemplate.active_version_no : undefined,
        systemPrompt: apiSystemPrefix || undefined,
        startTime,
      });
      if (_tr.cancelled) return _tr.cancelled;  // 工具轮出境被金丝雀阻断 → 整体中止
      if (_tr.toolBlock) {
        // 工具结果块注入最终 user 消息（apiBody 在下方构造时自动包含）
        apiMessages[apiMessages.length - 1].content += '\n\n' + _tr.toolBlock;
      }
      if (_tr.trace.length > 0) _toolTraceJson = JSON.stringify(_tr.trace);
    }
    // ──────────────────────────────────────────────────────────────────────────

    // 出境前最终兜底清洗：在 apiBody 构造（实际发送内容）之前，对**全部 apiMessages**
    // （system + user + 两段式诊断块 + 工具结果块等所有拼接来源）做结构性标识符清洗，
    // 与下方 H1 金丝雀扫描的是同一段文本——脱敏侧与校验侧严格对齐，根治"包外文本块残留
    // 位号被金丝雀误拦"。必须置于 apiBody 之前，否则 body 含原文而金丝雀扫到的是清洗后文本。
    this.scrubMessagesForOutbound(taskId, apiMessages, isLocalProvider);

    const apiBody = JSON.stringify({
      model: apiModelName,
      messages: apiMessages,
      max_tokens: apiMaxTokens,
      temperature: apiTemperature,
      stream: true,
    });

    let audit = auditRepository.createExternalCallAudit({
      task_id: taskId,
      request_id: requestId,
      endpoint_name: this.config.endpoint_url,
      request_payload_hash: requestPayloadHash,
      request_payload_preview: requestPayloadPreview,
      call_status: CallStatus.SENDING,
      prompt_template_code: activeTemplate.template_code,
      prompt_template_version: activeTemplate.active_version_no,
      rendered_prompt_hash: renderedPrompt.rendered_hash,
    });

    auditRepository.writeAuditLog({
      action_code: AuditActionCode.MODEL_CALL_STARTED,
      action_target_type: 'analysis_task',
      action_target_id: taskId,
      operator_name: operatorName,
      detail_json: JSON.stringify({
        request_id: requestId,
        template_code: activeTemplate.template_code,
        template_version: activeTemplate.active_version_no,
        rendered_prompt_hash: renderedPrompt.rendered_hash,
      }),
    });

    // 前端 callModel() 会在加入队列后立即预推进到 calling_model，
    // 因此这里需要容错：若任务已经是 calling_model 则跳过（避免状态机报错）。
    const _currentTask = taskRepository.getTaskById(taskId);
    if (_currentTask && _currentTask.task_status !== TaskStatus.CALLING_MODEL) {
      taskStateMachine.transition(taskId, TaskStatus.CALLING_MODEL, operatorName);
    }

    promptTemplateRepository.recordPromptTemplateUsage({
      task_id: taskId,
      request_id: requestId,
      template_code: activeTemplate.template_code,
      template_version_no: activeTemplate.active_version_no,
      model_type: this.config.model_type,
      schema_version: 'v2',
      rendered_prompt_hash: renderedPrompt.rendered_hash,
      request_payload_summary: requestPayloadPreview,
      call_status: CallStatus.SENDING,
    });

    let responsePayload: V2ResponsePayload | null = null;
    let callStatus: CallStatus;
    let errorMessage: string | null = null;
    let httpStatus: number | null = null;
    let responsePreview: string | null = null;
    // 五.5 修复：本次调用是否至少落库一条建议（图谱路径 / 标准 v2 路径任一即可）。
    // 用于在"信封解析成功但零有效建议"时阻止任务静默推进到待决策（空结果）。
    let _anyRecommendationSaved = false;

    // ── H1：出境文本"泄漏金丝雀"扫描（与脱敏管道完全独立的最后防线）──────────────
    // Stage 2（最终消息，含两段式注入的诊断块）出境前再扫一遍；命中阻断则整体中止。
    // P3-1：与 Stage 1 共用同一闸逻辑（runCanaryGate），覆盖两次出境事件。
    {
      const _g2 = this.runCanaryGate(taskId, operatorName, requestId, isLocalProvider,
        apiMessages.map(m => m.content).join('\n'), startTime);
      if (_g2) return _g2;
    }
    // ──────────────────────────────────────────────────────────────────────────

    // 构建请求头（所有重试共用同一套 Headers）
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.config.api_key) {
      headers['Authorization'] = `Bearer ${this.config.api_key}`;
    }

    // 读取重试配置（来自 app_settings 表）
    const retryConfig = this.loadRetryConfig();

    // 指数退避重试循环
    // attempt=0 为首次请求；attempt=1..maxRetries 为各次重试
    let attemptResult: {
      ok: boolean;
      httpStatus: number | null;
      responseText: string | null;
      thrownError: Error | null;
      isTimeout: boolean;
      isRetryable: boolean;
      diag?: {
        ttfbMs: number | null;
        chunkCount: number;
        totalResponseBytes: number;
        durationMs: number;
        failureStage: 'connecting' | 'first_byte' | 'streaming' | 'parsing' | null;
      };
    } | null = null;

    for (let attempt = 0; attempt <= retryConfig.maxRetries; attempt++) {
      attemptResult = await this.executeHttpAttempt(
        this.config.endpoint_url,
        headers,
        apiBody,
        this.config.timeout_ms
      );

      // 成功，或不可重试的错误（4xx非429、解析失败等） → 立即跳出
      if (attemptResult.ok || !attemptResult.isRetryable) {
        break;
      }

      // 还有重试机会 → 记录日志后等待退避时间（含抖动 + 30s 上限）
      if (attempt < retryConfig.maxRetries) {
        const maxDelayMs = 30000;
        const expDelay = Math.min(retryConfig.baseDelayMs * Math.pow(2, attempt), maxDelayMs);
        const jitter = expDelay * 0.25 * (Math.random() * 2 - 1); // ±25% 随机抖动
        const delayMs = Math.max(0, Math.round(expDelay + jitter));
        const errorReason = attemptResult.thrownError
          ? (attemptResult.isTimeout
              ? `超时 (${this.config.timeout_ms}ms)`
              : `网络错误: ${attemptResult.thrownError.message}`)
          : `HTTP ${attemptResult.httpStatus}`;

        auditRepository.writeAuditLog({
          action_code: AuditActionCode.MODEL_CALL_RETRYING,
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: operatorName,
          detail_json: JSON.stringify({
            request_id: requestId,
            attempt: attempt + 1,
            max_retries: retryConfig.maxRetries,
            error_reason: errorReason,
            next_retry_delay_ms: delayMs,
          }),
        });

        await this.sleep(delayMs);
      }
    }

    // 根据最终 attemptResult 决定 callStatus
    if (!attemptResult) {
      // 理论上不会走到这里，保底处理
      callStatus = CallStatus.FAILED;
      errorMessage = '未知错误：重试循环未产生任何结果';
    } else if (attemptResult.thrownError) {
      // 网络异常 或 超时
      callStatus = attemptResult.isTimeout ? CallStatus.TIMEOUT : CallStatus.FAILED;
      errorMessage = attemptResult.isTimeout
        ? `请求超时 (${this.config.timeout_ms}ms)`
        : `网络请求异常: ${attemptResult.thrownError.message}`;
      httpStatus = null;
      responsePreview = null;
    } else {
      // 拿到了 HTTP 响应（可能是 2xx 也可能是 4xx/5xx）
      httpStatus = attemptResult.httpStatus;
      const responseText = attemptResult.responseText ?? '';
      responsePreview = responseText.length > 500 ? responseText.slice(0, 500) + '...' : responseText;

      if (attemptResult.ok) {
        // 从 OpenAI 兼容响应中提取模型生成内容
        // DeepSeek/GPT 返回 { choices: [{ message: { content: "..." } }] }
        // v2ProtocolAdapter 需要解析的是模型输出的 JSON 文本，而非 API 外层结构
        let contentToParse = responseText;
        try {
          const rawResp = JSON.parse(responseText) as Record<string, unknown>;
          const choices = rawResp.choices as Array<{ message?: { content?: string } }> | undefined;
          if (Array.isArray(choices) && choices.length > 0) {
            const msgContent = choices[0]?.message?.content;
            if (typeof msgContent === 'string' && msgContent.length > 0) {
              contentToParse = msgContent;
            }
          }
        } catch { /* 解析失败则原样传给 parseResponsePayload */ }

        // ── Phase 9-T4 + Zod 重试接线（覆盖层，不替换现有路径）────────────
        if (_graphModeEnabled && _graphObfCtx && contentToParse) {
          try {
            const { createDecryptionEngine } = require('./decryption-engine') as typeof import('./decryption-engine');
            const extFieldCodes = taskDetail.process_metric_values
              .filter((m: { is_external_send: boolean | number }) => m.is_external_send)
              .map((m: { field_code: string }) => m.field_code);
            const decryptEng = createDecryptionEngine(extFieldCodes);

            // Zod 重试：严格解析失败时最多追加 2 次 LLM 纠正调用，全部文本收集后批量重试
            const _zodTexts: string[] = [contentToParse];
            {
              let _needsRetry = false;
              try { decryptEng.parse(contentToParse); } catch { _needsRetry = true; }
              for (let _zr = 0; _needsRetry && _zr < 2; _zr++) {
                const _corrMsgs = [
                  ...apiMessages,
                  { role: 'assistant' as const, content: _zodTexts[_zodTexts.length - 1] },
                  { role: 'user' as const, content: '你的上一次回复不是合法 JSON 对象。请仅返回符合要求的 JSON 对象（含 target_node、action_type、target_metric、reasoning_chain），不要包含任何额外文字或代码块标记。' },
                ];
                const _corrBody = JSON.stringify({ model: apiModelName, messages: _corrMsgs, max_tokens: Math.min(apiMaxTokens, 1024), temperature: 0.1, stream: true });
                const _ra = await this.executeHttpAttempt(this.config.endpoint_url, headers, _corrBody, this.config.timeout_ms);
                if (_ra.ok && _ra.responseText) {
                  let _rc = _ra.responseText;
                  try {
                    const _rj = JSON.parse(_ra.responseText) as Record<string, unknown>;
                    const _ch = (_rj.choices as Array<{ message?: { content?: string } }> | undefined);
                    if (Array.isArray(_ch) && _ch.length > 0) { const _mc = _ch[0]?.message?.content; if (typeof _mc === 'string' && _mc.length > 0) _rc = _mc; }
                  } catch { /* 原样使用 */ }
                  _zodTexts.push(_rc);
                  try { decryptEng.parse(_rc); _needsRetry = false; } catch { /* 继续下次 */ }
                } else { break; } // HTTP 失败，不再追加
              }
            }

            // 使用 parseAndRestoreWithRetry 批量重试；全部失败时宽松兜底（is_loose_parse=true）
            const decryptedAction = decryptEng.parseAndRestoreWithRetry(_zodTexts, _graphObfCtx, 2);

            const dirMap: Record<string, string> = { INCREASE: 'increase', DECREASE: 'decrease', HOLD: 'hold' };
            const _dirEnumMap: Record<string, ActionDirection> = {
              INCREASE: ActionDirection.INCREASE,
              DECREASE: ActionDirection.DECREASE,
              HOLD: ActionDirection.HOLD,
            };
            const graphRec = {
              task_id: taskId,
              recommendation_code: `GR-${Date.now()}`,
              recommendation_type: RecommendationType.PROCESS_ADJUSTMENT,
              goal_type: GoalType.STABILITY_TARGET,
              goal_text: task.target_summary ?? '图谱逆向溯因分析',
              action_target_type: ActionTargetType.METRIC,
              action_target_code: decryptedAction.target_metric_restored,
              action_target_name: decryptedAction.target_node_restored,
              action_direction: _dirEnumMap[decryptedAction.action_type] ?? ActionDirection.HOLD,
              suggested_range_min: null,
              suggested_range_max: null,
              unit: null,
              priority_level: PriorityLevel.HIGH,
              risk_level: RiskLevel.MEDIUM,
              constraint_notes: '来源：图拓扑感知脱敏网关（V3.0 Phase 9）',
              risk_notes: null as string | null,
              evidence_rules_json: null,
              evidence_experiences_json: null,
              evidence_cases_json: null,
              model_reasoning_summary: decryptedAction.reasoning_chain_restored,
              confidence_level: ConfidenceLevel.MEDIUM,
              expert_decision_status: ExpertDecisionStatus.PENDING,
              final_execution_value: null,
              expert_feedback_note: null,
            };

            if (decryptedAction.is_loose_parse) {
              // 宽松模式：多次重试均失败，输出质量不足，不落推荐库，仅写审计日志
              auditRepository.writeAuditLog({
                action_code: 'GRAPH_MODE_LOOSE_PARSE_SKIP',
                action_target_type: 'analysis_task',
                action_target_id: taskId,
                operator_name: operatorName,
                detail_json: JSON.stringify({
                  reason: 'Zod 严格解析连续失败，宽松模式结果不落推荐库',
                  retry_count: _zodTexts.length - 1,
                }),
              });
            } else {
              // 严格解析通过：保存建议 + P1/P4 物理校验落库
              recommendationRepository.saveRecommendations(taskId, [{ ...graphRec, template_version_id: activeTemplate.active_version_no, source_provider_id: opts?.recommendationTag?.source_provider_id ?? null, source_model_name: opts?.recommendationTag?.source_model_name ?? null }]);
              _anyRecommendationSaved = true;
              _recCountThisCall += 1;

              // ── Phase 11-T2/T3：P1/P4 双模态物理校验落库 ─────────────────
              try {
                const _tgt = decryptedAction.target_node_restored;
                let _passed = true;
                let _blockReason: string | null = null;
                const _massHit = _graphMassViolations.find(v => v.display_name === _tgt || v.node_id === _tgt);
                const _headHit = _graphHeadWarnings.find(w => w.from_node_name === _tgt || w.to_node_name === _tgt);
                if (_massHit) {
                  _passed = false;
                  _blockReason = `MASS_BALANCE_VIOLATION：目标节点「${_tgt}」存在质量守恒失衡（失衡率 ${(_massHit.imbalance_ratio * 100).toFixed(1)}%），调整该节点参数可能加剧物料不平衡，已标记为高风险并需人工复核`;
                } else if (_headHit) {
                  _passed = false;
                  _blockReason = `HYDRAULIC_HEAD_VIOLATION：目标节点「${_tgt}」涉及液压高差异常（${_headHit.from_node_name} → ${_headHit.to_node_name}），调整可能引发物料倒流，已标记为高风险并需人工复核`;
                }
                const _saved = recommendationRepository
                  .listRecommendationsByTask(taskId)
                  .find(r => r.recommendation_code === graphRec.recommendation_code);
                if (_saved) {
                  recommendationRepository.setPhysicsCheckResult((_saved as { id: number }).id, _passed, _blockReason);
                }
              } catch { /* 物理校验落库失败不影响建议保存 */ }

              auditRepository.writeAuditLog({
                action_code: 'GRAPH_MODE_RECOMMENDATION_SAVED',
                action_target_type: 'analysis_task',
                action_target_id: taskId,
                operator_name: operatorName,
                detail_json: JSON.stringify({
                  target_node: decryptedAction.target_node_restored,
                  action_type: decryptedAction.action_type,
                  target_metric: decryptedAction.target_metric_restored,
                  retry_count: _zodTexts.length - 1,
                }),
              });
            }
          } catch { /* 图谱解析失败，回退现有路径 */ } finally {
            // 持久化字段别名（F_xxxx → 原始 field_code）到 task_field_mappings，
            // 供 restore() 在分析结束后仍能反查图谱模式的临时别名。
            // strategy_type 使用 'FIELD_ALIAS' 标记，desensitized_value 存储别名（F_xxxx），
            // original_field_code 存储真实代码（如 calcination_temp）。
            try {
              const fieldAliases = _graphObfCtx.getFieldAliasEntries();
              for (const { alias, originalFieldCode } of fieldAliases) {
                auditRepository.createTaskFieldMapping({
                  task_id: taskId,
                  external_call_id: null,
                  target_field_category: 'metric' as import('../shared/enums/audit').TargetFieldCategory,
                  original_field_code: originalFieldCode,
                  original_field_name: originalFieldCode, // 别名条目无原始名可填，用 code 代替
                  original_value: '',
                  desensitized_value: alias,             // F_0001 / F_0003 等
                  strategy_type: 'FIELD_ALIAS' as import('../shared/enums/audit').DesensitizationStrategyType,
                  strategy_params_json: JSON.stringify({ alias, original_field_code: originalFieldCode }),
                  correlation_group_id: null,
                });
              }
              if (fieldAliases.length > 0) {
                console.log(`[GraphMode] 已持久化 ${fieldAliases.length} 条字段别名映射，restore() 可反查`);
              }
            } catch (e) {
              console.warn('[GraphMode] 字段别名持久化失败（不影响主流程）:', (e as Error).message);
            }
            _graphObfCtx.clear();
          }
        }
        // ──────────────────────────────────────────────────────────────────────

        responsePayload = v2ProtocolAdapter.parseResponsePayload(contentToParse);
        if (responsePayload) {
          callStatus = CallStatus.SUCCESS;

          const restoredResult = desensitizationPipeline.restore(taskId, responsePayload as unknown as Record<string, unknown>);

          const secondRuleResult = restoredResult.rule_check;

          const finalPayload = secondRuleResult.passed
            ? restoredResult.restored_json
            : this.filterHardViolations(restoredResult.restored_json, secondRuleResult as unknown as { violations: Array<{ field_code: string; violation_level: string }> });

          const recommendations = v2ProtocolAdapter.parseRecommendations(
            finalPayload as unknown as V2ResponsePayload
          );
          if (recommendations.length > 0) {
            recommendationRepository.saveRecommendations(taskId, recommendations.map(r => ({ ...r, task_id: taskId, template_version_id: activeTemplate.active_version_no, source_provider_id: opts?.recommendationTag?.source_provider_id ?? null, source_model_name: opts?.recommendationTag?.source_model_name ?? null })));
            _anyRecommendationSaved = true;
            _recCountThisCall += recommendations.length;
            // 置信度三维算法：保存建议后立即用本次调用上下文重新计算并回写
            const confidenceLevel = this.computeConfidenceLevel({
              ruleCheckFirst: firstRuleResult,
              ruleCheckSecond: secondRuleResult as unknown as { passed: boolean; violations: Array<{ violation_level: string }> } | null,
              mlPrediction,
              taskId,
            });
            recommendationRepository.bulkUpdateConfidence(taskId, confidenceLevel);
            // P2-T2：回写综合可信度数值评分（0-1）
            const numericConfidence = mlPrediction && typeof (mlPrediction as any).confidence_score === 'number'
              ? (mlPrediction as any).confidence_score as number : null;
            if (numericConfidence !== null) {
              recommendationRepository.bulkUpdateConfidenceScore(taskId, numericConfidence);
            }
            // ADV-1：回写 5 维 TrustScore 及维度明细
            const trustScore = mlPrediction && typeof (mlPrediction as any).trust_score === 'number'
              ? (mlPrediction as any).trust_score as number : null;
            if (trustScore !== null) {
              const breakdown = (mlPrediction as any).trust_score_breakdown ?? {};
              recommendationRepository.bulkUpdateTrustScore(taskId, trustScore, JSON.stringify(breakdown));
            }
            // P2-2：ML 交叉验证（本地裁判）——把建议动作反事实复算，盖"复核章"。
            //   ML 离线/异常 → unverifiable，不阻断主管线；用 RAW contextPackage 复算（真实空间）。
            let p2VerifyResult: { verdict: string; detail: unknown[]; verification_score: number | null; note?: string } =
              { verdict: 'unverifiable', detail: [], verification_score: null };
            try {
              p2VerifyResult = await recommendationVerifier.verifyRecommendations(
                taskId,
                recommendations as unknown as Array<{ action_target_code?: string | null; suggested_range_min?: number | null; suggested_range_max?: number | null }>,
                contextPackage as unknown as Record<string, unknown>,
                mlPrediction ? { prediction_json: mlPrediction.prediction_json, ood_status: (mlPrediction as any).ood_status } : null,
              );
              recommendationRepository.bulkUpdateVerificationVerdict(taskId, p2VerifyResult.verdict);
            } catch { /* P2-2 失败不阻断主流程 */ }

            // P2-3：SHAP 归因一致性（evidence_fields_json 由 P2-1 填充；当前 E 为空 → consistency=null，
            //        仍存储 top_shap_fields 供 P2-4 消费和 P2-1 实现后自动激活）
            try {
              const savedRecs = recommendationRepository.listRecommendationsByTask(taskId);
              const evidenceFields: string[] = [];
              for (const rec of savedRecs) {
                try {
                  const arr = JSON.parse((rec as any).evidence_fields_json || '[]');
                  if (Array.isArray(arr)) evidenceFields.push(...(arr as string[]));
                } catch { /* 忽略解析失败 */ }
              }
              const uniqueEvidence = [...new Set(evidenceFields)];
              const shapResult = computeShapConsistency(uniqueEvidence, mlPrediction?.shap_json ?? null);
              const verifyJson = JSON.stringify({
                // P2-2 本地裁判明细（与 P2-3 SHAP 合并存储于 local_verification_json）
                verification_verdict: p2VerifyResult.verdict,
                verification_score: p2VerifyResult.verification_score,
                verification_detail: p2VerifyResult.detail,
                shap_consistency: shapResult.consistency,
                shap_top_fields: shapResult.topShapFields,
                suspect_citations: shapResult.suspectCitations,
                computed_at: new Date().toISOString(),
              });
              recommendationRepository.bulkUpdateShapConsistency(taskId, shapResult.consistency, verifyJson);
              // P2-4：四分量加权聚合最终置信度（verification_score 由 P2-2 提供）
              const aggConf = aggregateFinalConfidence({
                ml_confidence: numericConfidence,
                verification_score: p2VerifyResult.verification_score,
                shap_consistency: shapResult.consistency,
                self_check_bonus: null,   // P3-2 待实现
              });
              if (aggConf !== null) {
                recommendationRepository.bulkUpdateAggregatedConfidence(taskId, aggConf);
              }
            } catch { /* P2-3/P2-4 失败不阻断主流程 */ }
            // P2-T5 + DR-7：写入分析快照（含规范书要求的全部字段）
            try {
              const mlMeta = mlPrediction ? JSON.parse(mlPrediction.prediction_json || '{}') : {};

              // DR-7：提取触发的强制规则列表（第一道 + 第二道拦截违规合并）
              const allViolations: Array<{ rule_code?: string; violation_level?: string; field_code?: string }> = [
                ...(firstRuleResult.violations ?? []),
                ...(((secondRuleResult as unknown as { violations?: Array<unknown> })?.violations ?? []) as Array<unknown>),
              ] as Array<{ rule_code?: string; violation_level?: string; field_code?: string }>;
              const triggeredRulesJson = allViolations.length > 0
                ? JSON.stringify(allViolations.map(v => ({
                    rule_code: (v as any).rule_code ?? (v as any).field_code ?? 'UNKNOWN',
                    violation_level: (v as any).violation_level ?? 'unknown',
                  })))
                : null;

              // DR-7：从 LLM 响应中提取解释文本（explanations.model_reasoning_summary 优先）
              const llmExplanation = (responsePayload as any)?.explanations?.model_reasoning_summary
                ?? (responsePayload as any)?.result_summary
                ?? null;
              // 截断过长文本，避免 BLOB 膨胀
              const llmExplanationTruncated = typeof llmExplanation === 'string'
                ? llmExplanation.slice(0, 2000)
                : null;

              auditRepository.createDecisionSnapshot({
                snapshot_id: snapshotId,
                task_id: taskId,
                desens_version: String(activeTemplateId ?? ''),
                prompt_template_code: activeTemplate.template_code,
                prompt_version_no: parseInt(String(activeTemplate.active_version_no), 10) || 1,
                rule_version: null,
                ml_model_version: mlPrediction?.model_version ?? null,
                ood_status: mlMeta.ood_status ?? (mlPrediction as any)?.ood_status ?? null,
                confidence_score: numericConfidence,
                // DR-7 新增字段
                raw_input_hash: rawInputHash,
                triggered_rules: triggeredRulesJson,
                llm_explanation: llmExplanationTruncated,
                physics_corrected_value: null, // 由 reverseInfer SLSQP 独立写入，此处留空
                diagnosis_json: _diagnosisJson, // P3-1：两段式诊断结论（验收③快照可验证）
                tool_trace_json: _toolTraceJson, // G7：工具调用轨迹（决策中心可审查）
              });
            } catch (snapErr) {
              console.warn('[Snapshot] 写入失败（跳过）:', snapErr);
            }
          }
        } else {
          callStatus = CallStatus.FAILED;
          const preview = contentToParse.slice(0, 120).replace(/\n/g, ' ');
          errorMessage = `响应解析失败，非预期的响应格式。模型返回内容预览：${preview}`;
        }
      } else {
        callStatus = CallStatus.FAILED;
        errorMessage = `HTTP ${httpStatus}: ${responseText.slice(0, 200)}`;
      }
    }

    // 五.5 修复：信封解析成功（callStatus=SUCCESS）但本次未落库任何有效建议时，
    // 不得静默推进到「待决策」（否则用户看到一个零结果的待决策任务）。
    // 典型成因：图谱模式 Zod 严格解析连续失败走宽松跳过 + 标准 v2 路径解析出 0 条建议。
    // 统一降级为可重试的失败态（ANALYSIS_FAILED），并给出人话错误信息。
    if (callStatus === CallStatus.SUCCESS && !_anyRecommendationSaved) {
      callStatus = CallStatus.FAILED;
      errorMessage = '模型已返回响应，但本次内容未能解析出任何可用的结构化建议（已自动纠正并重试仍失败）。任务不会进入待决策，请点击「重试」重新调用；若反复出现，请检查 Prompt 模板格式要求或更换模型。';
    }

    const durationMs = Date.now() - startTime;

    auditRepository.updateExternalCallAudit(audit.id, {
      response_payload_preview: responsePreview ?? undefined,
      http_status: httpStatus || undefined,
      call_status: callStatus,
      error_message: errorMessage || undefined,
      duration_ms: durationMs,
    });

    promptTemplateRepository.recordPromptTemplateUsage({
      task_id: taskId,
      request_id: requestId,
      template_code: activeTemplate.template_code,
      template_version_no: activeTemplate.active_version_no,
      model_type: this.config.model_type,
      schema_version: 'v2',
      rendered_prompt_hash: renderedPrompt.rendered_hash,
      request_payload_summary: requestPayloadPreview,
      response_payload_summary: responsePreview ?? undefined,
      call_status: callStatus,
    });

    if (callStatus === CallStatus.SUCCESS) {
      // GD-4 Stage 3 · 8.8 语料自动采集——每次成功的调用都写入 T4（越早蓄水越好）
      // 仅采集云端路径（本地路径的原始数据不进入脱敏态语料库）
      if (!isLocalProvider) {
        try {
          const { distillationCorpusRepository: _dcr } = require('../repositories/distillation-corpus-repository') as typeof import('../repositories/distillation-corpus-repository');

          // 从 HTTP 原始响应提取模型生成内容
          const _rawHttp = attemptResult?.responseText ?? '';
          let _cloudContent = _rawHttp;
          try {
            const _rj = JSON.parse(_rawHttp) as Record<string, unknown>;
            const _choices = _rj.choices as Array<{ message?: { content?: string } }> | undefined;
            if (_choices?.[0]?.message?.content) _cloudContent = _choices[0].message.content;
          } catch { /* 保留原始 HTTP 响应 */ }

          // 提取 DeepSeek-R1 风格的 <think>...</think> CoT
          const _cotMatch = _cloudContent.match(/<think>([\s\S]*?)<\/think>/);
          const _cot = _cotMatch ? _cotMatch[1].trim() : null;

          _dcr.create({
            task_id: taskId,
            snapshot_id: snapshotId,
            outbound_approval_uuid: _outboundApprovalUuid ?? undefined,
            usable_for_fewshot: true,
            usable_for_sft: !!_cot,       // 有 CoT = SFT 高质量候选
            usable_for_rag: false,         // RAG 规则需人工蒸馏后另行标记
            usable_for_dpo: false,         // DPO 需配对，单条不自动标记
            system_prompt: apiSystemPrefix || undefined,
            desensitized_prompt: renderedPrompt.rendered_text.slice(0, 4000),
            cloud_response_full: _cloudContent.slice(0, 8000),
            cloud_cot: _cot ? _cot.slice(0, 4000) : undefined,
            cloud_model_id: apiModelName,
            cloud_model_version: undefined,
            prompt_template_code: activeTemplate?.template_code,
            prompt_version_no: typeof activeTemplate?.active_version_no === 'number' ? activeTemplate.active_version_no : undefined,
            desens_state: 'desensitized',
            task_type: task.task_type,
            call_stage: _solutionStage, // P3-1：two_stage 成功=solution；单段/降级=single
          });
        } catch { /* 语料采集失败不阻断主流程 */ }
      }

      auditRepository.writeAuditLog({
        action_code: AuditActionCode.MODEL_CALL_SUCCEEDED,
        action_target_type: 'analysis_task',
        action_target_id: taskId,
        operator_name: operatorName,
        detail_json: JSON.stringify({
          request_id: requestId,
          duration_ms: durationMs,
          recommendation_count: responsePayload?.recommendations?.length || 0,
        }),
      });

      // F 多模型：suppressFinalTransition 时由 callMultiModel 跑完全部 provider 后统一收尾，
      // 此处不推进状态机（避免 N 次调用 N 次跳转/通知）。
      if (!opts?.suppressFinalTransition) {
        taskStateMachine.transition(taskId, TaskStatus.RESULT_GENERATED, operatorName);
        // D-1 修正：第二跳走状态机，保持审计日志/桌面通知/校验的单一入口
        taskStateMachine.transition(taskId, TaskStatus.AWAITING_EXPERT_DECISION, operatorName);
      }
      // G6: 成功调用后消耗 DP 预算计数（仅云端外发计入；本地路径不出网不计）
      if (!isLocalProvider) this.consumeDpBudget();
    } else {
      auditRepository.writeAuditLog({
        action_code: AuditActionCode.MODEL_CALL_FAILED,
        action_target_type: 'analysis_task',
        action_target_id: taskId,
        operator_name: operatorName,
        detail_json: JSON.stringify({
          request_id: requestId,
          call_status: callStatus,
          error_message: errorMessage,
          duration_ms: durationMs,
          last_attempt_diag: attemptResult?.diag ?? null,
        }),
      });

      // D-2 设计意图：失败兜底必须直接落地，不受状态机 canTransition 校验阻挡
      // （调用前任务状态可能已被并发推进，canTransition 可能拒绝，但失败状态必须记录）
      // F 多模型：suppressFinalTransition 时单个 provider 失败不直接拖整任务进失败态，
      // 由 callMultiModel 按"全部模型聚合"判定（≥1 成功即推进待决策）。
      if (!opts?.suppressFinalTransition) {
        taskRepository.updateTaskStatus(taskId, TaskStatus.ANALYSIS_FAILED);
      }
    }

    // GD-5: 写入模型血缘记录（路由模式/升级状态来自编排器决策）
    try {
      const { aiInferenceLineageRepository: _linRepo } = require('../repositories/ai-inference-lineage-repository') as typeof import('../repositories/ai-inference-lineage-repository');
      // hybrid 升级时实际经过 ML→（本地评估）→云端；其余为单脑路径
      const _routePath: import('../shared/types/ai-envelope').BrainType[] = _escalated
        ? ['xgboost', 'local_llm', 'cloud_llm']
        : (isLocalProvider ? ['xgboost', 'local_llm'] : ['xgboost', 'cloud_llm']);
      _linRepo.create({
        task_id: taskId,
        snapshot_id: snapshotId,
        routing_mode: _routingMode,
        route_path: _routePath,
        brains_used: [{
          model_id: _resolvedProviderId || (isLocalProvider ? 'local' : 'cloud'),
          version: null,
          kind: isLocalProvider ? 'local' : 'cloud',
          trust_score: null,
          confidence_score: null,
          latency_ms: durationMs,
        }],
        final_brain: isLocalProvider ? 'local_llm' : 'cloud_llm',
        escalated: _escalated,
        escalation_reason: _escalationReason ?? undefined,
        outbound_approval_uuid: _outboundApprovalUuid ?? undefined,
        desens_state: isLocalProvider ? 'raw' : 'desensitized',
        total_latency_ms: durationMs,
      });
    } catch { /* 血缘写入失败不阻断主流程 */ }

    // 记录运行模式到任务表（供任务列表展示）
    try {
      const db = require('../main/database').getDatabase() as import('better-sqlite3').Database;
      db.prepare('UPDATE analysis_tasks SET routing_mode = ? WHERE id = ?').run(_routingMode, taskId);
    } catch { /* 写入失败不阻断主流程 */ }

    return {
      success: callStatus === CallStatus.SUCCESS,
      request_id: requestId,
      call_status: callStatus,
      audit_id: audit.id,
      response: responsePayload || undefined,
      error_message: errorMessage || undefined,
      duration_ms: durationMs,
      recommendation_count: _recCountThisCall,
    };
  }

  // ── F 真·多模型主流程：并行（串行执行）分发编排 ──────────────────────────────
  /**
   * 对选中的 N 个 provider 各跑一遍【完整安全链路】callExternalModel（串行，避免共享
   * 映射表/限流/DP 竞态），各自落 recommendations（带来源模型标签），跑完后做 3 维仲裁，
   * 并按"全部模型聚合"统一推进状态机（≥1 模型落了 ≥1 条建议 → 待决策；否则 → 可重试失败）。
   *
   * 安全口径与单发完全一致：每个 provider 的脱敏/金丝雀/DP/规则双拦截/还原各自独立生效。
   */
  async callMultiModel(taskId: number, operatorName: string, providerIds: string[]): Promise<ModelCallResult> {
    const startTime = Date.now();
    const requestId = uuidv4();

    // 许可证守卫：多模型并行调度
    try {
      const { licenseService } = require('./license-service') as typeof import('./license-service');
      licenseService.requireFeature('multi.model.dispatch');
    } catch (e) {
      taskRepository.updateTaskStatus(taskId, TaskStatus.ANALYSIS_FAILED);
      return { success: false, request_id: requestId, call_status: CallStatus.FAILED, audit_id: 0,
        error_message: `多模型并行调度需要授权（multi.model.dispatch）：${(e as Error).message}`, duration_ms: Date.now() - startTime };
    }

    const ids = [...new Set(providerIds.filter(Boolean))];
    if (ids.length < 2) {
      // 退化为单发（不应发生；前端已分流，此处兜底）
      return this.callExternalModel(taskId, operatorName, ids.length === 1 ? { forceProviderId: ids[0] } : undefined);
    }

    const { modelConfigService: _mcs } = require('./model-config-service') as typeof import('./model-config-service');

    // DP 预算预检：统计本批需出境的云端模型数（两段式 ×2），不足直接整体失败
    try {
      const _rc = routingPolicyRepository.getConfig();
      const _per = _rc.call_mode === 'two_stage' ? 2 : 1;
      let _cloudCount = 0;
      for (const pid of ids) {
        const p = _mcs.getProvider(pid);
        if (p && p.provider_type !== 'local') _cloudCount++;
      }
      if (_cloudCount > 0) {
        const _dp = this.checkDpBudget();
        if (_dp.remaining < _cloudCount * _per) {
          taskRepository.updateTaskStatus(taskId, TaskStatus.ANALYSIS_FAILED);
          return { success: false, request_id: requestId, call_status: CallStatus.CANCELLED, audit_id: 0,
            error_message: `差分隐私预算不足：本批 ${_cloudCount} 个云端模型${_per > 1 ? '（两段式各 2 次）' : ''}共需 ${_cloudCount * _per} 次额度，今日剩余 ${_dp.remaining}/${_dp.limit}，明日重置。请减少勾选模型或改日再试。`,
            duration_ms: Date.now() - startTime };
        }
      }
    } catch { /* DP 预检异常不阻断（各 provider 调用内仍有逐次硬闸） */ }

    auditRepository.writeAuditLog({
      action_code: 'MULTI_MODEL_DISPATCH_STARTED', action_target_type: 'analysis_task',
      action_target_id: taskId, operator_name: operatorName,
      detail_json: JSON.stringify({ request_id: requestId, provider_count: ids.length, provider_ids: ids }),
    });

    // ── 串行调每个 provider，逐个写 task_model_arbitration meta 行 ─────────────
    const perModel: Array<{ rowId: number; modelKey: string; recCount: number }> = [];
    let anySaved = false;
    // 同名 provider 去歧义：source_model_name 作为建议分组键，必须唯一
    const _seenNames = new Map<string, number>();
    for (const pid of ids) {
      const provider = _mcs.getProvider(pid);
      let modelName = (provider && (provider.name || provider.model_name)) || pid;
      const _dup = _seenNames.get(modelName) ?? 0;
      _seenNames.set(modelName, _dup + 1);
      if (_dup > 0) modelName = `${modelName} (${_dup + 1})`;
      let res: ModelCallResult;
      try {
        res = await this.callExternalModel(taskId, operatorName, {
          forceProviderId: pid,
          suppressFinalTransition: true,
          recommendationTag: { source_provider_id: pid, source_model_name: modelName },
        });
      } catch (e) {
        res = { success: false, request_id: requestId, call_status: CallStatus.FAILED, audit_id: 0,
          error_message: (e as Error).message || '调用异常', duration_ms: 0, recommendation_count: 0 };
      }
      const recCount = res.recommendation_count ?? 0;
      if (recCount > 0) anySaved = true;
      const rowId = taskRepository.insertModelArbitration({
        task_id: taskId,
        provider_id: pid,
        model_name: modelName,
        status: res.success && recCount > 0 ? 'success' : 'failed',
        recommendation_count: recCount,
        error_message: res.error_message ?? null,
        dispatch_round: requestId,
      });
      perModel.push({ rowId, modelKey: modelName, recCount });
    }

    // ── 3 维仲裁：用各模型本次落库的建议向量 ─────────────────────────────────
    try {
      const allRecs = recommendationRepository.listRecommendationsByTask(taskId);
      const { computeArbitration } = require('./model-arbitration') as typeof import('./model-arbitration');
      const arbInputs = perModel
        .filter(pm => pm.recCount > 0)
        .map(pm => ({
          model_key: pm.modelKey,
          recommendations: allRecs
            .filter(r => (r as { source_model_name?: string | null }).source_model_name === pm.modelKey)
            .map(r => ({ action_target_code: r.action_target_code, suggested_range_min: r.suggested_range_min, suggested_range_max: r.suggested_range_max })),
          confidence_score: null as number | null,
        }));
      const arbMap = computeArbitration(arbInputs);
      for (const pm of perModel) {
        const a = arbMap.get(pm.modelKey);
        if (a && a.arbitration_score !== null) {
          taskRepository.updateModelArbitration(pm.rowId, a.arbitration_score, a.breakdown ? JSON.stringify(a.breakdown) : null);
        }
      }
    } catch { /* 仲裁失败不阻断：建议已落库，决策中心仍可逐条决策 */ }

    // ── 聚合收尾：≥1 模型落了建议 → 待决策；否则可重试失败态 ───────────────────
    const durationMs = Date.now() - startTime;
    if (anySaved) {
      try {
        taskStateMachine.transition(taskId, TaskStatus.RESULT_GENERATED, operatorName);
        taskStateMachine.transition(taskId, TaskStatus.AWAITING_EXPERT_DECISION, operatorName);
      } catch { taskRepository.updateTaskStatus(taskId, TaskStatus.AWAITING_EXPERT_DECISION); }
      auditRepository.writeAuditLog({
        action_code: 'MULTI_MODEL_DISPATCH_SUCCEEDED', action_target_type: 'analysis_task',
        action_target_id: taskId, operator_name: operatorName,
        detail_json: JSON.stringify({ request_id: requestId, models: perModel.map(p => ({ model: p.modelKey, rec: p.recCount })) }),
      });
      return { success: true, request_id: requestId, call_status: CallStatus.SUCCESS, audit_id: 0,
        duration_ms: durationMs, recommendation_count: perModel.reduce((s, p) => s + p.recCount, 0) };
    } else {
      taskRepository.updateTaskStatus(taskId, TaskStatus.ANALYSIS_FAILED);
      auditRepository.writeAuditLog({
        action_code: 'MULTI_MODEL_DISPATCH_FAILED', action_target_type: 'analysis_task',
        action_target_id: taskId, operator_name: operatorName,
        detail_json: JSON.stringify({ request_id: requestId, provider_count: ids.length }),
      });
      return { success: false, request_id: requestId, call_status: CallStatus.FAILED, audit_id: 0,
        error_message: '所有所选模型均未产出可用建议。任务不会进入待决策，请点击「重试」重新调用，或检查模型配置 / Prompt 模板格式。',
        duration_ms: durationMs, recommendation_count: 0 };
    }
  }

  // ── P3-1 两段式调用：辅助方法 ──────────────────────────────────────────────

  /**
   * H1 金丝雀闸（可复用）：扫描"实际发往 API 的全部出境文本"，命中 C 类敏感内容时
   * 按模式 block（返回 CANCELLED 结果，调用方据此整体中止）/ warn（放行返回 null）。
   * 本地路径数据不出网 → 直接放行（null）。审计只记命中类别与 field_code，绝不记原始值。
   * 从 callExternalModel 内联块提取，供 Stage 1 / Stage 2 两次出境共用同一逻辑。
   */
  private runCanaryGate(
    taskId: number,
    operatorName: string,
    requestId: string,
    isLocalProvider: boolean,
    outboundText: string,
    startTime: number,
  ): ModelCallResult | null {
    if (isLocalProvider) return null;
    try {
      const _canary = require('./outbound-canary-service') as typeof import('./outbound-canary-service');
      const _scan = _canary.scanForTask(taskId, outboundText);
      if (!_scan.clean) {
        const _mode = _canary.getCanaryMode();
        const _hitSummary = _scan.hits.slice(0, 20).map(h => ({ kind: h.kind, field_code: h.field_code }));
        auditRepository.writeAuditLog({
          action_code: 'CANARY_BLOCKED',
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: operatorName,
          detail_json: JSON.stringify({ request_id: requestId, mode: _mode, hit_count: _scan.hits.length, hits: _hitSummary }),
        });
        if (_mode === 'block') {
          const _kinds = [...new Set(_scan.hits.map(h => h.label))].slice(0, 5).join('、');
          return {
            success: false, request_id: requestId, call_status: CallStatus.CANCELLED,
            audit_id: 0,
            error_message: `外发泄漏金丝雀拦截：检测到 ${_scan.hits.length} 处疑似敏感内容未脱敏（${_kinds}）。这是与脱敏管道独立的最后防线，已阻断外发。请检查脱敏规则与字段分级配置，或在「系统设置」将金丝雀切为仅警告模式后重试。`,
            duration_ms: Date.now() - startTime,
          };
        }
        console.warn(`[Canary] 任务 #${taskId} 外发文本命中 ${_scan.hits.length} 处敏感内容（warn 模式放行）`);
      }
    } catch (e) {
      const _mode = (() => { try { return (require('./outbound-canary-service') as typeof import('./outbound-canary-service')).getCanaryMode(); } catch { return 'block'; } })();
      if (_mode === 'block') {
        auditRepository.writeAuditLog({
          action_code: 'CANARY_ERROR_BLOCKED', action_target_type: 'analysis_task', action_target_id: taskId,
          operator_name: operatorName, detail_json: JSON.stringify({ request_id: requestId, error: (e as Error).message }),
        });
        return {
          success: false, request_id: requestId, call_status: CallStatus.CANCELLED, audit_id: 0,
          error_message: `外发泄漏金丝雀自检异常，为安全起见已阻断外发：${(e as Error).message}`,
          duration_ms: Date.now() - startTime,
        };
      }
      console.warn('[Canary] 扫描异常（warn 模式放行）:', (e as Error).message);
    }
    return null;
  }

  /** P3-1：Stage 1 诊断指令（仅诊断，不开方），要求模型输出结构化诊断 JSON。 */
  private buildDiagnosisInstruction(): string {
    return [
      '【第一阶段 · 工况诊断（仅诊断，暂不开方）】',
      '请基于上述工艺数据与 ML 信号，只做工况诊断，不要给出任何调整建议。严格输出如下 JSON（不要包含其它文字或代码块标记）：',
      '{',
      '  "anomalies": [{"field": "字段编码", "observation": "观测到的异常现象", "severity": "low|medium|high"}],',
      '  "root_cause_ranking": [{"cause": "根因描述", "confidence": 0.0, "related_fields": ["字段编码"]}],',
      '  "summary": "一句话工况诊断总结"',
      '}',
      'anomalies 列出偏离设定/越限/趋势异常的关键测点；root_cause_ranking 按置信度从高到低列出可能的根本原因（沿因果链推理，而非罗列所有异常）。',
    ].join('\n');
  }

  /** P3-1：宽松解析 Stage 1 诊断响应（去 markdown 围栏 + 括号配平提取首个 JSON 对象）。 */
  private parseDiagnosis(text: string): {
    anomalies: Array<{ field?: string; observation?: string; severity?: string }>;
    root_cause_ranking: Array<{ cause?: string; confidence?: number | string; related_fields?: unknown }>;
    summary: string;
  } | null {
    if (!text) return null;
    let s = text.trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();
    const start = s.indexOf('{');
    if (start < 0) return null;
    let depth = 0, end = -1, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) return null;
    try {
      const obj = JSON.parse(s.slice(start, end + 1)) as Record<string, unknown>;
      const anomalies = Array.isArray(obj.anomalies) ? obj.anomalies : [];
      const rcr = Array.isArray(obj.root_cause_ranking) ? obj.root_cause_ranking : [];
      const summary = typeof obj.summary === 'string' ? obj.summary : '';
      if (anomalies.length === 0 && rcr.length === 0 && !summary) return null; // 无任何信号视为解析失败
      return {
        anomalies: anomalies as Array<{ field?: string; observation?: string; severity?: string }>,
        root_cause_ranking: rcr as Array<{ cause?: string; confidence?: number | string; related_fields?: unknown }>,
        summary,
      };
    } catch { return null; }
  }

  /** P3-1：把 Stage 1 诊断结论格式化为注入 Stage 2 prompt 的自然语言块。 */
  private buildDiagnosisBlock(diag: ReturnType<ExternalModelCallService['parseDiagnosis']>): string {
    if (!diag) return '';
    const lines: string[] = ['【上一步诊断结论（已确认 · 请针对以下主因开方）】'];
    if (diag.anomalies.length > 0) {
      lines.push('异常观测：');
      for (const a of diag.anomalies.slice(0, 12)) {
        lines.push(`- ${a.field ?? '?'}：${a.observation ?? ''}（严重度 ${a.severity ?? 'unknown'}）`);
      }
    }
    if (diag.root_cause_ranking.length > 0) {
      lines.push('根因排序（按置信度）：');
      diag.root_cause_ranking.slice(0, 8).forEach((r, i) => {
        const rf = Array.isArray(r.related_fields) ? (r.related_fields as unknown[]).join('、') : '';
        lines.push(`${i + 1}. ${r.cause ?? ''}（置信度 ${r.confidence ?? '-'}）${rf ? ' — 相关字段：' + rf : ''}`);
      });
    }
    if (diag.summary) lines.push(`诊断摘要：${diag.summary}`);
    lines.push('要求：你的所有建议必须针对上述诊断列出的主因，不得调整与根因无关的孤立参数。');
    return lines.join('\n');
  }

  /**
   * P3-1：执行 Stage 1 诊断调用。返回诊断块（注入 Stage 2）+ 诊断 JSON（落快照）。
   * 失败（HTTP 失败 / 诊断 JSON 解析失败）→ degraded=true，调用方降级单段。
   * 金丝雀闸由调用方在本方法之前执行（覆盖 Stage 1 出境文本）。
   * DP 计费：HTTP 成功即如实消耗 1 次（数据已发往云端，即便诊断解析失败也不隐瞒）。
   */
  private async runDiagnosisStage(args: {
    taskId: number; operatorName: string; requestId: string; isLocalProvider: boolean;
    messages: Array<{ role: string; content: string }>;
    apiModelName: string; apiMaxTokens: number;
    snapshotId: string; taskType: string;
    promptTemplateCode?: string; promptVersionNo?: number;
    systemPrompt?: string; desensitizedPrompt?: string;
  }): Promise<{ diagnosisBlock: string; diagnosisJson: string | null; degraded: boolean; degradeReason?: string }> {
    const FAIL = (reason: string) => ({ diagnosisBlock: '', diagnosisJson: null, degraded: true, degradeReason: reason });
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.config.api_key) headers['Authorization'] = `Bearer ${this.config.api_key}`;
      const body = JSON.stringify({
        model: args.apiModelName,
        messages: args.messages,
        max_tokens: Math.min(args.apiMaxTokens, 2048), // 诊断段输出短，上限低，根治截断
        temperature: 0.3,
        stream: true,
      });

      const retryConfig = this.loadRetryConfig();
      let attempt: Awaited<ReturnType<ExternalModelCallService['executeHttpAttempt']>> | null = null;
      for (let i = 0; i <= retryConfig.maxRetries; i++) {
        attempt = await this.executeHttpAttempt(this.config.endpoint_url, headers, body, this.config.timeout_ms);
        if (attempt.ok || !attempt.isRetryable) break;
        if (i < retryConfig.maxRetries) {
          const d = Math.min(retryConfig.baseDelayMs * Math.pow(2, i), 30000);
          await this.sleep(Math.max(0, Math.round(d)));
        }
      }
      if (!attempt || !attempt.ok || !attempt.responseText) {
        return FAIL(`Stage1 HTTP 失败: ${attempt?.httpStatus ?? attempt?.thrownError?.message ?? 'unknown'}`);
      }

      // 数据已发往云端 → 如实计 DP（即便后续诊断解析失败也不隐瞒）
      if (!args.isLocalProvider) this.consumeDpBudget();

      let content = attempt.responseText;
      try {
        const rj = JSON.parse(attempt.responseText) as Record<string, unknown>;
        const ch = rj.choices as Array<{ message?: { content?: string } }> | undefined;
        if (ch?.[0]?.message?.content) content = ch[0].message.content;
      } catch { /* 原样使用 */ }

      const diag = this.parseDiagnosis(content);
      if (!diag) return FAIL('Stage1 诊断 JSON 解析失败');
      const diagnosisJson = JSON.stringify(diag);

      // 语料采集（云端）：call_stage='diagnosis'
      if (!args.isLocalProvider) {
        try {
          const { distillationCorpusRepository: _dcr } = require('../repositories/distillation-corpus-repository') as typeof import('../repositories/distillation-corpus-repository');
          const _cot = (() => { const m = content.match(/<think>([\s\S]*?)<\/think>/); return m ? m[1].trim() : null; })();
          _dcr.create({
            task_id: args.taskId,
            snapshot_id: args.snapshotId,
            usable_for_fewshot: true,
            usable_for_sft: !!_cot,
            system_prompt: args.systemPrompt,
            desensitized_prompt: args.desensitizedPrompt?.slice(0, 4000),
            cloud_response_full: content.slice(0, 8000),
            cloud_cot: _cot ? _cot.slice(0, 4000) : undefined,
            cloud_model_id: args.apiModelName,
            prompt_template_code: args.promptTemplateCode,
            prompt_version_no: args.promptVersionNo,
            desens_state: 'desensitized',
            task_type: args.taskType,
            call_stage: 'diagnosis',
          });
        } catch { /* 采集失败不阻断 */ }
      }

      auditRepository.writeAuditLog({
        action_code: 'TWO_STAGE_DIAGNOSIS_DONE',
        action_target_type: 'analysis_task',
        action_target_id: args.taskId,
        operator_name: args.operatorName,
        detail_json: JSON.stringify({
          request_id: args.requestId,
          anomaly_count: diag.anomalies.length,
          root_cause_count: diag.root_cause_ranking.length,
        }),
      });

      return { diagnosisBlock: this.buildDiagnosisBlock(diag), diagnosisJson, degraded: false };
    } catch (e) {
      return FAIL(`Stage1 异常: ${(e as Error).message}`);
    }
  }

  /** G7：工具调用指令（列出白名单工具 + tool_requests 协议），追加到工具轮 prompt。 */
  private buildToolInstruction(): string {
    const { TOOL_SPECS } = require('./llm-tool-registry') as typeof import('./llm-tool-registry');
    const lines: string[] = [
      '【可用本地工具（只读）】',
      '在给出最终建议前，你可以请求以下本地工具来核实数据（最多 2 轮，之后必须给最终答案）：',
    ];
    for (const s of TOOL_SPECS) {
      lines.push(`- ${s.name}：${s.description} 参数：${s.args}`);
    }
    lines.push(
      '若需要调用工具，请**仅**返回如下 JSON（不要任何其它文字或代码块标记）：',
      '{"tool_requests":[{"tool":"工具名","args":{...}}]}',
      '若不需要工具、可直接作答，则按既定的最终输出格式回答（届时不要返回 tool_requests）。',
      '注意：工具返回的数值已脱敏到与上下文一致的坐标系，请直接基于其相对关系推理。',
    );
    return lines.join('\n');
  }

  /** G7：从模型响应中解析 tool_requests 数组（去围栏 + 括号配平取首个含 tool_requests 的对象）。 */
  private parseToolRequests(text: string): Array<{ tool: string; args: unknown }> | null {
    if (!text || text.indexOf('tool_requests') < 0) return null;
    let s = text.trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();
    const key = s.indexOf('tool_requests');
    // 从 tool_requests 之前最近的 '{' 开始做括号配平
    let objStart = s.lastIndexOf('{', key);
    if (objStart < 0) objStart = s.indexOf('{');
    if (objStart < 0) return null;
    let depth = 0, end = -1, inStr = false, esc = false;
    for (let i = objStart; i < s.length; i++) {
      const c = s[i];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) return null;
    try {
      const obj = JSON.parse(s.slice(objStart, end + 1)) as Record<string, unknown>;
      const reqs = obj.tool_requests;
      if (!Array.isArray(reqs) || reqs.length === 0) return null;
      const out: Array<{ tool: string; args: unknown }> = [];
      for (const r of reqs) {
        if (r && typeof r === 'object' && typeof (r as Record<string, unknown>).tool === 'string') {
          out.push({ tool: (r as Record<string, unknown>).tool as string, args: (r as Record<string, unknown>).args ?? {} });
        }
      }
      return out.length > 0 ? out : null;
    } catch { return null; }
  }

  /**
   * G7：执行 LLM 工具调用回路（最多 2 轮）。每轮：构造带工具说明的消息 → 金丝雀闸 →
   * HTTP 调用 → 解析 tool_requests → 执行只读工具（结果经脱敏坐标系）→ 累积结果块。
   * 返回工具结果块（注入最终调用）+ 轨迹（落快照/决策中心审查）。
   * 安全：每轮出境前过金丝雀（独立防线）；工具结果数值经字段变换通道脱敏；本地模式返回真实值。
   * DP：工具轮属同一分析会话，按规格**不额外计 DP**（DP 配额跟踪"分析会话数"，最终调用计 1 次）；
   *     但金丝雀对每一轮出境文本独立把关（安全控制不因 DP 口径而放松）。
   * 降级：任一轮 HTTP 失败/解析失败 → 停止工具轮，带已积累结果进入最终调用（不阻断主管线）。
   */
  private async runToolRounds(args: {
    taskId: number; operatorName: string; requestId: string; isLocalProvider: boolean;
    baseMessages: Array<{ role: string; content: string }>;
    apiModelName: string; apiMaxTokens: number;
    snapshotId: string; taskType: string;
    promptTemplateCode?: string; promptVersionNo?: number; systemPrompt?: string;
    startTime: number;
  }): Promise<{
    toolBlock: string;
    trace: Array<{ round: number; requests: Array<{ tool: string; args: unknown }>; results: Array<{ tool: string; ok: boolean; result?: unknown; error?: string }> }>;
    cancelled?: ModelCallResult;
  }> {
    const MAX_ROUNDS = 2;
    const MAX_REQS_PER_ROUND = 4;
    const trace: Array<{ round: number; requests: Array<{ tool: string; args: unknown }>; results: Array<{ tool: string; ok: boolean; result?: unknown; error?: string }> }> = [];
    const accumulated: string[] = [];
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { executeTool } = require('./llm-tool-registry') as typeof import('./llm-tool-registry');
      const toolInstruction = this.buildToolInstruction();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.config.api_key) headers['Authorization'] = `Bearer ${this.config.api_key}`;
      const retryConfig = this.loadRetryConfig();

      for (let round = 1; round <= MAX_ROUNDS; round++) {
        // 构造本轮消息：base + 工具说明 + 此前累积的工具结果
        const roundMessages = args.baseMessages.map(m => ({ role: m.role, content: m.content }));
        const lastIdx = roundMessages.length - 1;
        roundMessages[lastIdx].content +=
          '\n\n' + toolInstruction + (accumulated.length ? '\n\n' + accumulated.join('\n\n') : '');

        // 出境前兜底清洗整组消息（base 含未清洗 userContent，与金丝雀扫同一文本对齐）
        this.scrubMessagesForOutbound(args.taskId, roundMessages, args.isLocalProvider);

        // 金丝雀闸（云端）：本轮出境文本——命中阻断则整体中止（带已积累结果块）
        const g = this.runCanaryGate(args.taskId, args.operatorName, args.requestId, args.isLocalProvider,
          roundMessages.map(m => m.content).join('\n'), args.startTime);
        if (g) return { toolBlock: accumulated.join('\n\n'), trace, cancelled: g };

        // HTTP 调用（工具请求体量小，max_tokens 上限低，根治截断）
        const body = JSON.stringify({
          model: args.apiModelName,
          messages: roundMessages,
          max_tokens: Math.min(args.apiMaxTokens, 1024),
          temperature: 0.2,
          stream: true,
        });
        let attempt: Awaited<ReturnType<ExternalModelCallService['executeHttpAttempt']>> | null = null;
        for (let i = 0; i <= retryConfig.maxRetries; i++) {
          attempt = await this.executeHttpAttempt(this.config.endpoint_url, headers, body, this.config.timeout_ms);
          if (attempt.ok || !attempt.isRetryable) break;
          if (i < retryConfig.maxRetries) {
            await this.sleep(Math.max(0, Math.round(Math.min(retryConfig.baseDelayMs * Math.pow(2, i), 30000))));
          }
        }
        if (!attempt || !attempt.ok || !attempt.responseText) break; // HTTP 失败 → 降级，停工具轮

        let content = attempt.responseText;
        try {
          const rj = JSON.parse(attempt.responseText) as Record<string, unknown>;
          const ch = rj.choices as Array<{ message?: { content?: string } }> | undefined;
          if (ch?.[0]?.message?.content) content = ch[0].message.content;
        } catch { /* 原样使用 */ }

        const requests = this.parseToolRequests(content);
        if (!requests || requests.length === 0) break; // 模型不再请求工具 → 进入最终调用

        // 执行只读工具（每轮上限 MAX_REQS_PER_ROUND）
        const results: Array<{ tool: string; ok: boolean; result?: unknown; error?: string }> = [];
        const resultLines: string[] = [];
        for (const req of requests.slice(0, MAX_REQS_PER_ROUND)) {
          const r = executeTool(req.tool, req.args, { taskId: args.taskId, isLocalProvider: args.isLocalProvider });
          results.push({ tool: req.tool, ok: r.ok, result: r.result, error: r.error });
          resultLines.push(`- ${req.tool}(${JSON.stringify(req.args)}) → ${r.ok ? JSON.stringify(r.result) : '错误：' + r.error}`);
        }
        accumulated.push(`【工具调用结果 · 第 ${round} 轮】\n${resultLines.join('\n')}`);
        trace.push({ round, requests: requests.slice(0, MAX_REQS_PER_ROUND), results });

        // 语料采集（云端）：call_stage='tool_round_N'
        if (!args.isLocalProvider) {
          try {
            const { distillationCorpusRepository: _dcr } = require('../repositories/distillation-corpus-repository') as typeof import('../repositories/distillation-corpus-repository');
            _dcr.create({
              task_id: args.taskId,
              snapshot_id: args.snapshotId,
              usable_for_fewshot: false,
              usable_for_sft: false,
              system_prompt: args.systemPrompt,
              desensitized_prompt: toolInstruction.slice(0, 4000),
              cloud_response_full: content.slice(0, 8000),
              cloud_model_id: args.apiModelName,
              prompt_template_code: args.promptTemplateCode,
              prompt_version_no: args.promptVersionNo,
              desens_state: 'desensitized',
              task_type: args.taskType,
              call_stage: `tool_round_${round}`,
            });
          } catch { /* 采集失败不阻断 */ }
        }

        auditRepository.writeAuditLog({
          action_code: 'TOOL_ROUND_DONE',
          action_target_type: 'analysis_task',
          action_target_id: args.taskId,
          operator_name: args.operatorName,
          detail_json: JSON.stringify({
            request_id: args.requestId, round,
            tools: results.map(r => ({ tool: r.tool, ok: r.ok })),
          }),
        });
      }
      return { toolBlock: accumulated.join('\n\n'), trace };
    } catch (e) {
      console.warn('[G7 ToolLoop] 工具回路异常（降级，不阻断主管线）:', (e as Error).message);
      return { toolBlock: accumulated.join('\n\n'), trace };
    }
  }

  /**
   * G6: 检查今日差分隐私预算是否尚有余量
   * 预算存储在 app_settings：dp_budget_daily_limit（默认100）、dp_budget_used_today、dp_budget_last_date
   */
  private checkDpBudget(): { ok: boolean; used: number; limit: number; remaining: number } {
    try {
      const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
      const lastDate = settingsRepository.get('dp_budget_last_date') || '';
      let used = parseInt(settingsRepository.get('dp_budget_used_today') || '0', 10);
      if (isNaN(used) || lastDate !== today) {
        used = 0; // 日期变了，重置计数（惰性重置，不依赖定时器）
      }
      const limit = parseInt(settingsRepository.get('dp_budget_daily_limit') || '100', 10);
      const safeLimit = isNaN(limit) || limit <= 0 ? 100 : limit;
      return { ok: used < safeLimit, used, limit: safeLimit, remaining: Math.max(0, safeLimit - used) };
    } catch {
      return { ok: true, used: 0, limit: 100, remaining: 100 }; // 读取失败则不阻断
    }
  }

  /**
   * G6: 消耗一次 DP 预算，更新 app_settings 计数
   */
  private consumeDpBudget(): void {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const lastDate = settingsRepository.get('dp_budget_last_date') || '';
      let used = parseInt(settingsRepository.get('dp_budget_used_today') || '0', 10);
      if (isNaN(used) || lastDate !== today) {
        used = 0;
        settingsRepository.set('dp_budget_last_date', today);
      }
      settingsRepository.set('dp_budget_used_today', String(used + 1));
    } catch (e) {
      console.warn('[ExternalModelCallService] consumeDpBudget failed:', e);
    }
  }

  private buildInputContext(taskDetail: ReturnType<typeof processRepository.getTaskDetail>): Record<string, unknown> {
    if (!taskDetail) return {};
    return {
      task_code: taskDetail.task.task_code,
      task_name: taskDetail.task.task_name,
      task_type: taskDetail.task.task_type,
      target_summary: taskDetail.task.target_summary,
      constraint_summary: taskDetail.task.constraint_summary,
      confidentiality_level: taskDetail.task.confidentiality_level,
      raw_materials: taskDetail.raw_materials.map(m => ({
        type: m.material_type_name,
        code: m.material_type_code,
        batch: m.material_batch_code || '-',
      })),
      raw_material_metrics: taskDetail.raw_material_metrics
        .filter(m => m.is_external_send)
        .map(m => ({ field: m.field_name, code: m.field_code, value: m.value_number ?? m.value_text ?? '-', unit: m.unit || '' })),
      process_metrics: taskDetail.process_metric_values
        .filter(m => m.is_external_send)
        .map(m => ({
          field: m.field_name,
          code: m.field_code,
          setpoint: m.setpoint_value ?? '-',
          actual: m.actual_value ?? '-',
          average: m.average_value ?? '-',
          max: m.max_value ?? '-',
          min: m.min_value ?? '-',
          unit: m.unit || '',
        })),
      stage_results: taskDetail.stage_result_values.map(r => ({
        result: r.result_name,
        code: r.result_code,
        current: r.current_value_number ?? r.current_value_text ?? '-',
        target: r.target_value_number ?? r.target_value_text ?? '-',
        deviation: r.deviation_value ?? '-',
        unit: r.unit || '',
      })),
      product_results: taskDetail.product_result_values.map(p => ({
        field: p.field_name,
        code: p.field_code,
        current: p.current_value_number ?? p.current_value_text ?? '-',
        target: p.target_value_number ?? p.target_value_text ?? '-',
        unit: p.unit || '',
      })),
    };
  }

  private buildKnowledgeContext(
    task: ReturnType<typeof taskRepository.getTaskById>,
    taskDetail?: ReturnType<typeof processRepository.getTaskDetail>,
  ): Record<string, unknown> {
    if (!task) return {};
    try {
      const { ruleRepository } = require('../repositories/rule-repository');

      // 构建任务代码集合，用于规则相关性判断
      const areaCodes = new Set((taskDetail?.device_areas || []).map((a: { area_code: string }) => a.area_code));
      const stageCodes = new Set((taskDetail?.process_stages || []).map((s: { stage_code: string }) => s.stage_code));
      const unitCodes = new Set((taskDetail?.process_units || []).map((u: { unit_code: string }) => u.unit_code));
      const fieldCodes = new Set((taskDetail?.process_metric_values || []).map((m: { field_code: string }) => m.field_code));

      const allRules: Array<Record<string, unknown>> = ruleRepository.listConstraintRules({ enabled: true });
      const allExps: Array<Record<string, unknown>> = ruleRepository.listExpertExperiences({ enabled: true });

      // 规则：优先命中当前任务字段的规则
      const priorityScore: Record<string, number> = { high: 10, medium: 5, low: 1 };
      const scoredRules = allRules
        .map(r => {
          const scopeCode = String(r['target_scope_code'] || '');
          const inTask = areaCodes.has(scopeCode) || stageCodes.has(scopeCode) || unitCodes.has(scopeCode) || fieldCodes.has(scopeCode);
          return { r, score: (priorityScore[String(r['priority_level'])] ?? 1) + (inTask ? 20 : 0) };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 20);

      // 经验：过滤与当前任务类型匹配的经验（applicable_goal_type = task_type 或 null）
      const taskType = task.task_type;
      const matchedExps = allExps
        .map(e => {
          const goalType = e['applicable_goal_type'] as string | null;
          if (goalType !== null && goalType !== taskType) return null;
          let score = goalType === taskType ? 3 : 1;
          if (e['applicable_area_code'] && areaCodes.has(String(e['applicable_area_code']))) score += 2;
          if (e['applicable_stage_code'] && stageCodes.has(String(e['applicable_stage_code']))) score += 2;
          if (e['applicable_unit_code'] && unitCodes.has(String(e['applicable_unit_code']))) score += 2;
          return { e, score };
        })
        .filter((x): x is { e: Record<string, unknown>; score: number } => x !== null)
        .sort((a, b) => b.score - a.score)
        .slice(0, 15);

      return {
        task_constraint_note: task.constraint_summary || '',
        matched_rules: scoredRules.map(({ r }) => ({
          type: r['rule_type'], priority: r['priority_level'],
          scope: r['target_scope_code'],
          description: r['rule_description'] || r['trigger_expression'],
          action: r['hit_action'],
        })),
        matched_experiences: matchedExps.map(({ e }) => ({
          type: e['experience_type'], title: e['experience_title'],
          goal_type: e['applicable_goal_type'],
          recommended: e['recommended_action'],
          forbidden: e['forbidden_action'] || null,
        })),
        total_active_rules: allRules.length,
        total_active_experiences: allExps.length,
        matched_experience_count: matchedExps.length,
      };
    } catch {
      return { constraint_summary: task.constraint_summary || '', expert_note: task.expert_note || '' };
    }
  }

  private buildAnalysisOptions(taskType: TaskType): Record<string, unknown> {
    return {
      task_type: taskType,
      include_stage_results: true,
      include_product_results: true,
      include_predicted_results: true,
      include_risk_analysis: true,
      include_explanations: true,
    };
  }

  private buildSecurityContext(task: ReturnType<typeof taskRepository.getTaskById>): Record<string, unknown> {
    if (!task) return {};
    return {
      outbound_permission: task.outbound_permission,
      confidentiality_level: task.confidentiality_level,
      desensitized: true,
    };
  }

  /**
   * 构造"分析提示"块，让大模型显式利用上下文中已携带的时滞配置与数据质量元数据，
   * 以及新增的无量纲偏差比字段（target_deviation_ratio / setpoint_deviation_ratio）。
   *
   * 设计依据（化工质量预测方法论）：
   *   1. 上游工况事件对下游成品的影响存在传递时延（停留时间），不能按同一时刻直接归因；
   *   2. 人工录入数据存在质量差异，应按 data_quality 标记调整对异常值的信任度；
   *   3. 无量纲偏差比保留了相对偏离信息，比脱敏后的绝对数值更能反映"偏了多少"。
   *
   * 仅在对应数据存在时输出相应条目；全部为空时返回空字符串（不污染 prompt）。
   */
  private buildAnalysisHints(pkg: Record<string, unknown>): string {
    const hints: string[] = [];

    // 0. 语义摘要：引导模型优先据自然语言摘要快速定位异常（报告 §5.1 TabLLM）
    const semantic = pkg.semantic_summary;
    if (Array.isArray(semantic) && semantic.length > 0) {
      hints.push(
        '- 关键信号摘要：上下文 semantic_summary 已用自然语言概括了本批次的关键异常信号' +
        '（CPK 退化、参数趋势、超限时长、数据质量、工况事件）。请优先据此快速定位问题，再结合明细数据深入分析。'
      );
    }

    // 1. 时滞配置：提示模型按传递时延对齐因果，而非同一时刻直接归因
    const lagConfig = pkg.lag_config;
    if (Array.isArray(lagConfig) && lagConfig.length > 0) {
      hints.push(
        '- 时间传递时延：上下文 lag_config 给出了上游工艺参数对下游质量指标的影响时延区间，' +
        '其中 lag_min_minutes / lag_max_minutes 为数值化的时延边界（分钟）、aggregation 为该窗口内的聚合方式。' +
        '分析参数波动或工况事件对成品质量的影响时，请按 [lag_min_minutes, lag_max_minutes] 区间在时间轴上对齐因果，' +
        '不要将同一时刻的波动与质量结果直接对应；若某因果关系所需的时延窗口缺乏对应数据，请勿给出强因果结论。'
      );
    }

    // 2. 数据质量：提示模型按质量标记调整对异常值的信任度
    const dq = pkg.data_quality as { overall_score?: number; flags?: unknown[] } | undefined;
    if (dq && Array.isArray(dq.flags) && dq.flags.length > 0) {
      const score = typeof dq.overall_score === 'number' ? dq.overall_score : null;
      hints.push(
        '- 数据质量：上下文 data_quality 标记了人工录入数据的质量问题' +
        (score != null ? `（整体可信度评分 ${score}）` : '') +
        '。对被标记为传感器异常/缺失的字段，请谨慎采信其极值，不要将疑似录入误差当作真实工况突变。'
      );
    }

    // 3. 无量纲偏差比：解释新增字段的含义，引导模型据此判断偏离幅度
    hints.push(
      '- 偏差比字段：target_deviation_ratio = 当前值/目标值 - 1，setpoint_deviation_ratio = 实测值/设定值 - 1，' +
      '均为无量纲相对偏差（正值偏高、负值偏低）。请优先依据偏差比判断各指标偏离程度，绝对数值已脱敏仅供参考。'
    );

    // 4. 因果拓扑：引导模型沿真实流向反推根因（报告 §2.1/§6 Do-演算思路）
    const topo = pkg.causal_topology as {
      nodes?: unknown[]; edges?: unknown[]; inferred_edges?: unknown[]; source?: string;
    } | undefined;
    if (topo && Array.isArray(topo.edges) && topo.edges.length > 0) {
      let t = '- 因果拓扑：上下文 causal_topology 给出了脱敏后的工艺流向（nodes 已代号化，'
        + 'edges.type 标明物料/能量/控制流类型，linked_field 关联到具体参数 field_code）。'
        + '做工艺调节反推时，请沿 edges 指示的流向向上游追溯根因，'
        + '不要建议调整位于下游、对当前质量无因果贡献的孤立参数。';
      if (Array.isArray(topo.inferred_edges) && topo.inferred_edges.length > 0) {
        t += ' 另有 inferred_edges 为数据驱动（DAG）发现的因果边，属统计推断、置信度低于人工建模拓扑，'
          + '可作为补充线索但不应作为强结论的唯一依据。';
      }
      hints.push(t);
    }

    if (hints.length === 0) return '';
    return '【分析提示（请在推理中遵循）】\n' + hints.join('\n');
  }

  /**
   * 主动补采样建议（报告 §3.3 / §7.2 Citrine 主动学习闭环，规则版）。
   *
   * 复用分析链路中已计算的信号，不额外调用 ML 服务：
   *   - 认知不确定性 / OOD 状态（来自 ML prediction_json）
   *   - PSI 漂移（来自 prediction_json.psi_info，已在预测时算好）
   *   - 数据质量缺失字段（来自脱敏上下文 data_quality.flags）
   *   - 高严重度工况事件（来自上下文 events）
   *
   * 目的：当信息不足时，让系统主动提示"补什么数据"，而非给出低置信结论。
   * 全部基于字段编码与定性等级，安全外发。无建议时返回空字符串。
   */
  private buildResamplingSuggestions(
    mlPrediction: { prediction_json: string } | null,
    pkg: Record<string, unknown>,
  ): string {
    const suggestions: string[] = [];
    try {
      // 1. ML 不确定性 / OOD / 漂移
      if (mlPrediction) {
        const m = JSON.parse(mlPrediction.prediction_json) as {
          epistemic_uncertainty?: number | null;
          ood_status?: string;
          psi_info?: { overall_drift?: string; high_drift_features?: string[] };
        };
        if (typeof m.epistemic_uncertainty === 'number' && m.epistemic_uncertainty > 0.5) {
          suggestions.push('当前工况认知不确定性偏高（模型对该区域知识不足），建议在关键工段补采样以缩小外推风险。');
        }
        if (m.ood_status === 'out_of_dist') {
          suggestions.push('当前工况落在训练数据分布之外，建议在该工况点补充实测样本后再重新训练模型。');
        }
        const drift = m.psi_info;
        if (drift && drift.overall_drift === 'high' && Array.isArray(drift.high_drift_features) && drift.high_drift_features.length > 0) {
          suggestions.push(`以下字段相对训练分布显著漂移：${drift.high_drift_features.slice(0, 5).join('、')}，建议重新标定或针对性补采。`);
        }
      }
      // 2. 数据质量缺失字段
      const dq = pkg.data_quality as { flags?: Array<{ field_code?: string; type?: string }> } | undefined;
      if (dq && Array.isArray(dq.flags)) {
        const missing = dq.flags.filter(f => f.type === 'missing' && f.field_code).map(f => f.field_code as string);
        if (missing.length > 0) {
          suggestions.push(`以下字段本批次数据缺失，建议优先补测：${Array.from(new Set(missing)).slice(0, 5).join('、')}。`);
        }
      }
      // 3. 高严重度事件后建议复采
      const events = pkg.events as Array<{ type?: string; severity?: string; at_minutes?: number }> | undefined;
      if (Array.isArray(events)) {
        const sev = events.filter(e => e.severity === 'high');
        if (sev.length > 0) {
          const e = sev[0];
          suggestions.push(`t=${e.at_minutes ?? '?'}min 发生高严重度工况事件，建议在事件后窗口内补采样，以评估其对成品质量的滞后影响。`);
        }
      }
    } catch { /* 解析失败不阻断主流程 */ }

    if (suggestions.length === 0) return '';
    return '【主动补采样建议（信息不足时请优先建议补数据，而非给出低置信结论）】\n'
      + suggestions.map(s => '- ' + s).join('\n');
  }

  /**
   * 构造发给大模型的 ML 数据参考块。
   *
   * 包含四个部分（均为已脱敏的数值）：
   *   1. SHAP 特征重要性 Top-8：告知模型哪些参数对当前预测结果贡献最大
   *   2. XGBoost 预测值 vs 当前值：提供量化的偏差参考及置信区间
   *   3. 异常检测标记：明确哪些参数已触发异常，需重点关注
   *   4. 规则引擎预检结果：第一道拦截的硬/软违规情况
   *
   * 如 mlPrediction 为 null，则返回空字符串（ML 服务不可用时不影响主流程）。
   */
  private buildMLContextBlock(
    mlPrediction: { prediction_json: string; shap_json: string | null; anomaly_flags_json: string | null; model_version: string | null } | null,
    ruleResult: { passed: boolean; violations: Array<{ field_code: string; violation_level: string; rule_description: string; actual_value: number; limit_value: number }>; summary: string },
  ): string {
    if (!mlPrediction) return '';

    // 方案① 后 ML 在真实物理空间预测，本块发往【外部大模型】，因此一律以
    // 无量纲/相对指标（贡献占比、相对偏差%、相对区间宽度%、相对超限%）表达，隐去绝对数值，
    // 既不泄露真实量级，又保留供模型推理的相对关系。
    const lines: string[] = ['【机器学习预测参考数据（相对量化指标，绝对数值已隐去，供分析辅助）】'];

    // ── 0. 整体可信度与不确定性（全部为 0-1 无量纲分值或定性等级，安全外发）──
    // 报告 §2.3 核心建议：把局部模型的不确定性传给大模型，让其对低可信数据自动降权。
    try {
      const m = JSON.parse(mlPrediction.prediction_json) as {
        source?: string;
        ood_status?: string;
        confidence_score?: number | null;
        trust_score?: number | null;
        aleatoric_uncertainty?: number | null;
        epistemic_uncertainty?: number | null;
      };
      const oodMap: Record<string, string> = {
        in_dist: '分布内（当前工况落在训练数据覆盖范围内，预测可信）',
        near_boundary: '接近边界（部分偏离训练分布，需谨慎）',
        out_of_dist: '分布外（明显偏离训练数据，外推风险高）',
        unknown: '未知（无模型或信息不足）',
      };
      const pct = (v: number | null | undefined) => (typeof v === 'number' ? Math.round(v * 100) + '%' : '—');
      const uLines: string[] = [];
      if (m.ood_status) uLines.push(`  · 分布状态(OOD)：${oodMap[m.ood_status] || m.ood_status}`);
      if (m.confidence_score != null) uLines.push(`  · 综合可信度：${pct(m.confidence_score)}`);
      if (m.trust_score != null) uLines.push(`  · 信任分(TrustScore)：${pct(m.trust_score)}`);
      if (m.epistemic_uncertainty != null) uLines.push(`  · 认知不确定性：${pct(m.epistemic_uncertainty)}（高=当前工况偏离训练数据、模型知识不足）`);
      if (m.aleatoric_uncertainty != null) uLines.push(`  · 偶然不确定性：${pct(m.aleatoric_uncertainty)}（高=工艺本身波动大）`);
      if (uLines.length > 0) {
        lines.push('\n◆ 整体可信度与不确定性（务必据此调整结论强度）：');
        lines.push(...uLines);
        if (m.source === 'formula') {
          lines.push('  · 注：当前为公式回退预测（无 XGBoost 模型），可信度中性，仅作趋势参考。');
        }
        // 报告 §2.3 推理规则：让 LLM 对不确定性做出明确的保守化响应
        lines.push('  ⮑ 推理规则：认知不确定性或 OOD 偏高时，请降低结论确定性、给出保守区间，'
          + '并在建议中显式标注"建议补充采样验证"；TrustScore 偏低时优先输出'
          + '"信息不足，建议补测关键字段"而非给出强结论。');
      }
    } catch { /* 解析失败，跳过本节 */ }

    // ── 1. SHAP 特征重要性（归一化为贡献占比，不暴露绝对贡献值）──
    try {
      if (mlPrediction.shap_json) {
        const shapData = JSON.parse(mlPrediction.shap_json) as Record<string, unknown>;
        const features = shapData.top_features as Array<{ field_code: string; feature_name?: string; shap_value: number; importance_rank?: number }> | undefined;
        if (Array.isArray(features) && features.length > 0) {
          const totalAbs = features.reduce((s, f) => s + Math.abs(f.shap_value || 0), 0) || 1;
          lines.push('\n◆ SHAP 特征重要性（影响预测的关键参数，按贡献占比排序）：');
          features.slice(0, 8).forEach((f, i) => {
            const name = f.feature_name || f.field_code;
            const dir = f.shap_value >= 0 ? '正向↑' : '负向↓';
            const share = (Math.abs(f.shap_value) / totalAbs * 100).toFixed(1);
            lines.push(`  ${i + 1}. ${name}：贡献占比 ${share}% (${dir})`);
          });
        }
      }
    } catch { /* 解析失败，跳过本节 */ }

    // ── 2. 预测结果（仅相对偏差% + 相对区间宽度%，不暴露绝对预测值）──
    // prediction_target_type 字段区分两条路径的语义：
    //   'product_quality'  — XGBoost 路径，预测产品质量标签（训练时的 label_cols）
    //   'process_parameter'— 公式回退路径，估算工艺参数向设定值的趋近方向
    try {
      const predData = JSON.parse(mlPrediction.prediction_json) as Record<string, unknown>;
      const predictions = predData.predictions as Array<{
        field_code: string;
        field_name?: string;
        predicted_value: number;
        current_value?: number | null;
        q10?: number | null;
        q90?: number | null;
        conf_lo?: number | null;
        conf_hi?: number | null;
        deviation_pct?: number;
        prediction_target_type?: string;
      }> | undefined;
      if (Array.isArray(predictions) && predictions.length > 0) {
        const firstType = predictions[0]?.prediction_target_type;
        const targetLabel = firstType === 'product_quality'
          ? 'XGBoost 产品质量预测'
          : firstType === 'process_parameter'
            ? '工艺参数趋势估算（无 XGBoost 模型，公式回退；目标类型与有模型时不同）'
            : '预测结果';
        lines.push(`\n◆ ${targetLabel}（相对偏差与区间宽度，绝对数值已隐去）：`);
        predictions.slice(0, 12).forEach(p => {
          const name = p.field_name || p.field_code;
          // 相对偏差%：优先用已有 deviation_pct，否则由当前值推算
          let devStr = '';
          if (typeof p.deviation_pct === 'number' && Number.isFinite(p.deviation_pct)) {
            devStr = `  预测偏差: ${p.deviation_pct >= 0 ? '+' : ''}${p.deviation_pct.toFixed(1)}%`;
          } else if (typeof p.current_value === 'number' && p.current_value !== 0 && typeof p.predicted_value === 'number') {
            const dp = (p.predicted_value - p.current_value) / Math.abs(p.current_value) * 100;
            devStr = `  预测偏差: ${dp >= 0 ? '+' : ''}${dp.toFixed(1)}%`;
          }
          // 相对区间宽度%：优先 conformal 区间(conf_lo/hi)，否则分位数(q10/q90)
          let ciStr = '';
          const lo = typeof p.conf_lo === 'number' ? p.conf_lo : (typeof p.q10 === 'number' ? p.q10 : null);
          const hi = typeof p.conf_hi === 'number' ? p.conf_hi : (typeof p.q90 === 'number' ? p.q90 : null);
          if (lo != null && hi != null && typeof p.predicted_value === 'number' && p.predicted_value !== 0) {
            const halfWidthPct = (hi - lo) / 2 / Math.abs(p.predicted_value) * 100;
            ciStr = `  区间相对宽度: ±${Math.abs(halfWidthPct).toFixed(1)}%`;
          }
          if (devStr || ciStr) lines.push(`  • ${name}:${devStr}${ciStr}`);
          else lines.push(`  • ${name}: 已生成预测（绝对数值见本机 ML 监控，未外发）`);
        });
      }
    } catch { /* 解析失败，跳过本节 */ }

    // ── 3. 异常检测标记 ──
    try {
      if (mlPrediction.anomaly_flags_json) {
        const anomalies = JSON.parse(mlPrediction.anomaly_flags_json) as Array<{
          field_code: string;
          field_name?: string;
          anomaly_type?: string;
          severity?: string;
          description?: string;
        }>;
        if (Array.isArray(anomalies) && anomalies.length > 0) {
          lines.push('\n◆ ML 异常检测（已触发异常的参数，需重点关注）：');
          anomalies.forEach(a => {
            const name = a.field_name || a.field_code;
            const sev = a.severity ? `[严重度: ${a.severity}]` : '';
            const desc = a.description ? ` — ${a.description}` : '';
            lines.push(`  ⚠ ${name} ${sev}${a.anomaly_type ? ': ' + a.anomaly_type : ''}${desc}`);
          });
        } else {
          lines.push('\n◆ ML 异常检测：当前工艺状态未发现显著异常');
        }
      }
    } catch { /* 解析失败，跳过本节 */ }

    // ── 4. 规则引擎预检结果（以相对超限% 表达，不暴露绝对实际/限值）──
    if (ruleResult.violations && ruleResult.violations.length > 0) {
      lines.push('\n◆ 规则引擎预检（第一道拦截，建议中务必引用）：');
      ruleResult.violations.forEach(v => {
        const tag = v.violation_level === 'HARD_VIOLATION' ? '❌ 硬约束违规' : '⚠ 软约束警告';
        let exc = '';
        if (typeof v.actual_value === 'number' && typeof v.limit_value === 'number' && v.limit_value !== 0) {
          const e = (v.actual_value - v.limit_value) / Math.abs(v.limit_value) * 100;
          exc = ` | 相对限值 ${e >= 0 ? '超出 +' : '低于 '}${e.toFixed(1)}%`;
        }
        lines.push(`  ${tag} [${v.field_code}]: ${v.rule_description}${exc}`);
      });
    } else {
      lines.push('\n◆ 规则引擎预检：全部通过，无约束违规');
    }

    // ── 元信息 ──
    if (mlPrediction.model_version) {
      lines.push(`\n（ML 模型版本: ${mlPrediction.model_version}）`);
    }
    lines.push('（以上 ML 数据仅供辅助参考，请结合工艺机理和专家经验综合判断；若 ML 结论与规则约束冲突，以规则约束为准）');

    return lines.join('\n');
  }

  // 注：方案① 后 ML 直接消费原始数据，预测值已在真实物理空间，原 restoreMLPredictions
  // 逆变换已不再需要，故移除。脱敏仅用于外部 LLM 调用路径（见 buildMLContextBlock）。

  /**
   * T5 外发请求字段名清洗：
   * 1. 从 field_classification 表加载 C 类字段（external_send_allowed=0），从外发包中彻底删除
   * 2. 从 desensitization_rules 表加载 alias_field_name，替换 field_name 以消除业务语义
   * 对 field_code 保持不变（restore() 依赖其关联 task_field_mappings）
   */
  private stripRealFieldNames(pkg: Record<string, unknown>): Record<string, unknown> {
    // 加载 C 类字段集合
    let cClassCodes = new Set<string>();
    let aliasMap = new Map<string, string>(); // field_code → alias_field_name
    try {
      const classifications = auditRepository.listFieldClassifications();
      for (const c of classifications) {
        // 与脱敏管道一致：禁用（enabled=0）的分级视为未配置、不强制屏蔽（toggle 时已对 C 类强制安全警告）
        const clsEnabled = (c.enabled == null) || c.enabled === 1;
        if (c.external_send_allowed === 0 && clsEnabled) cClassCodes.add(c.field_code);
      }
      const rules = auditRepository.listDesensitizationRules();
      for (const r of rules) {
        if (r.alias_field_name && r.target_field_code) {
          aliasMap.set(r.target_field_code, r.alias_field_name);
        }
      }
    } catch (e) {
      console.warn('[stripRealFieldNames] 加载字段分级/规则失败，降级为无过滤模式:', e);
      return pkg;
    }

    if (cClassCodes.size === 0 && aliasMap.size === 0) return pkg;

    const result = JSON.parse(JSON.stringify(pkg)) as Record<string, unknown>;

    // 通用字段处理：过滤 C 类、替换 field_name 别名
    const processFieldArray = (arr: Array<Record<string, unknown>>, codeKey: string, nameKey: string) => {
      return arr
        .filter(item => !cClassCodes.has(item[codeKey] as string))
        .map(item => {
          const code = item[codeKey] as string;
          if (aliasMap.has(code)) {
            return { ...item, [nameKey]: aliasMap.get(code) };
          }
          return item;
        });
    };

    // Layer 2：原料指标
    if (Array.isArray(result.layer2_raw_material)) {
      for (const mat of result.layer2_raw_material as Array<Record<string, unknown>>) {
        if (Array.isArray(mat.metrics)) {
          mat.metrics = processFieldArray(mat.metrics as Array<Record<string, unknown>>, 'field_code', 'field_name');
        }
      }
    }

    // Layer 3：工艺动态（三层嵌套）
    if (Array.isArray(result.layer3_process_dynamic)) {
      for (const area of result.layer3_process_dynamic as Array<Record<string, unknown>>) {
        if (Array.isArray(area.stages)) {
          for (const stage of area.stages as Array<Record<string, unknown>>) {
            if (Array.isArray(stage.units)) {
              for (const unit of stage.units as Array<Record<string, unknown>>) {
                if (Array.isArray(unit.metrics)) {
                  unit.metrics = processFieldArray(unit.metrics as Array<Record<string, unknown>>, 'field_code', 'field_name');
                }
              }
            }
          }
        }
      }
    }

    // Layer 4：中间体结果（result_code / result_name）
    if (Array.isArray(result.layer4_intermediate)) {
      result.layer4_intermediate = processFieldArray(
        result.layer4_intermediate as Array<Record<string, unknown>>,
        'result_code', 'result_name'
      );
    }

    // Layer 5：产品质量
    if (Array.isArray(result.layer5_product_quality)) {
      result.layer5_product_quality = processFieldArray(
        result.layer5_product_quality as Array<Record<string, unknown>>,
        'field_code', 'field_name'
      );
    }

    return result;
  }

  /**
   * #16：剥离六层包中的结构性身份标识（仅云端外发路径调用）。
   *
   * 背景：stripRealFieldNames 只脱敏「指标 field_name」，但六层包的结构骨架还携带大量
   * 真实身份信息——设备位号（unit_code/material_type_code = cp_graph_nodes.node_code）、
   * 设备/物料/区域/工段的真实名称、plant_code、node_id。它们随包 JSON 序列化出境，即
   * 「位号未脱敏」的根因（也触发出境金丝雀对合规调用的误拦）。
   *
   * 处理：用一致性抽象别名替换（同一原始码跨层映射到同一别名，保留拓扑可关联性）：
   *   - 区域 area_code/area_name → AREA_n / 区域n
   *   - 工段 stage_code/stage_name → STAGE_n / 工段n
   *   - 设备节点 unit_code/node_id → UNIT_n，unit_name/node_name → 单元n
   *   - 原料 material_type_code → MAT_n，material_type_name → 物料n，批次/供应商 → null
   *   - plant_code → null
   * 保留：unit_type / equipment_class_desc（通用类目，助推理且非位号）、field_code（restore 依赖）。
   * causal_topology 在 task-context-builder 已用 N1/N2 抽象，无需再处理。
   */
  private stripStructuralIdentifiers(pkg: Record<string, unknown>): Record<string, unknown> {
    const result = JSON.parse(JSON.stringify(pkg)) as Record<string, unknown>;

    // 一致性别名表：原始码 → { code, name }，跨层复用保证同一实体别名稳定一致。
    const mkAliaser = (codePrefix: string, namePrefix: string) => {
      const map = new Map<string, { code: string; name: string }>();
      return (orig: unknown): { code: string; name: string } | null => {
        if (orig === null || orig === undefined || orig === '') return null;
        const k = String(orig);
        if (!map.has(k)) { const n = map.size + 1; map.set(k, { code: codePrefix + n, name: namePrefix + n }); }
        return map.get(k) as { code: string; name: string };
      };
    };
    const aliasArea = mkAliaser('AREA_', '区域');
    const aliasStage = mkAliaser('STAGE_', '工段');
    const aliasMat = mkAliaser('MAT_', '物料');
    // 设备节点按 node_id 优先建别名（layer3/4/5 共用 → 同一物理节点跨层别名一致）；
    // 无 node_id 时回退按 unit_code 建别名。
    const nodeMap = new Map<string, { code: string; name: string }>();
    const aliasNode = (nodeId: unknown, fallbackCode: unknown): { code: string; name: string } | null => {
      const key = (nodeId !== null && nodeId !== undefined && nodeId !== '') ? String(nodeId)
        : ((fallbackCode !== null && fallbackCode !== undefined && fallbackCode !== '') ? String(fallbackCode) : null);
      if (key === null) return null;
      if (!nodeMap.has(key)) { const n = nodeMap.size + 1; nodeMap.set(key, { code: 'UNIT_' + n, name: '单元' + n }); }
      return nodeMap.get(key) as { code: string; name: string };
    };

    // task_summary.plant_code（真实厂区指纹）
    if (result.task_summary && typeof result.task_summary === 'object') {
      const ts = result.task_summary as Record<string, unknown>;
      if (ts.plant_code != null) ts.plant_code = null;
    }

    // Layer 1：静态装置区
    if (Array.isArray(result.layer1_static)) {
      for (const area of result.layer1_static as Array<Record<string, unknown>>) {
        const a = aliasArea(area.area_code);
        if (a) { area.area_code = a.code; if (area.area_name != null) area.area_name = a.name; }
      }
    }

    // Layer 2：原料
    if (Array.isArray(result.layer2_raw_material)) {
      for (const mat of result.layer2_raw_material as Array<Record<string, unknown>>) {
        const m = aliasMat(mat.material_type_code ?? mat.node_id);
        if (m) { mat.material_type_code = m.code; if (mat.material_type_name != null) mat.material_type_name = m.name; }
        if (mat.material_batch_code != null) mat.material_batch_code = null;
        if (mat.supplier_code != null) mat.supplier_code = null;
        if (mat.node_id != null && m) mat.node_id = m.code;
        if (mat.area_code != null) { const a = aliasArea(mat.area_code); if (a) mat.area_code = a.code; }
      }
    }

    // Layer 3：工艺动态（区域 → 工段 → 设备单元）
    if (Array.isArray(result.layer3_process_dynamic)) {
      for (const area of result.layer3_process_dynamic as Array<Record<string, unknown>>) {
        const a = aliasArea(area.area_code);
        if (a) { area.area_code = a.code; if (area.area_name != null) area.area_name = a.name; }
        if (Array.isArray(area.stages)) {
          for (const stage of area.stages as Array<Record<string, unknown>>) {
            const s = aliasStage(stage.stage_code);
            if (s) { stage.stage_code = s.code; if (stage.stage_name != null) stage.stage_name = s.name; }
            if (Array.isArray(stage.units)) {
              for (const unit of stage.units as Array<Record<string, unknown>>) {
                const u = aliasNode(unit.node_id, unit.unit_code);
                if (u) {
                  if (unit.unit_code != null) unit.unit_code = u.code;
                  if (unit.unit_name != null) unit.unit_name = u.name;
                  if (unit.node_id != null) unit.node_id = u.code;
                }
              }
            }
          }
        }
      }
    }

    // Layer 4 / Layer 5：中间体 / 产品（携带 node_id + node_name）
    for (const layerKey of ['layer4_intermediate', 'layer5_product_quality']) {
      const layer = result[layerKey];
      if (!Array.isArray(layer)) continue;
      for (const item of layer as Array<Record<string, unknown>>) {
        if (item.node_id == null && item.node_name == null) continue;
        const u = aliasNode(item.node_id, item.node_name);
        if (u) {
          if (item.node_id != null) item.node_id = u.code;
          if (item.node_name != null) item.node_name = u.name;
        }
      }
    }

    // 兜底：全文扫描替换自由文本中残留的真实位号（node_code）。
    // 上方按字段逐层替换了结构化键（unit_code / material_type_code / node_id / *_name），
    // 但 natural_language 描述、事件时间线 description、affected_nodes 等自由文本不在
    // 结构化替换范围内，位号可能残留。金丝雀对全出境文本做子串匹配，任何残留都会命中。
    // 解决：把整包 JSON 序列化后，对每个已知 node_code 做字符串替换（长的先替换避免子串冲突）。
    try {
      const db = (require('../main/database') as typeof import('../main/database')).getDatabase();
      const nodeRows = db.prepare(
        "SELECT node_id, node_code, display_name FROM cp_graph_nodes WHERE is_active = 1 AND node_code IS NOT NULL AND length(node_code) >= 3"
      ).all() as { node_id: string; node_code: string; display_name: string | null }[];
      if (nodeRows.length > 0) {
        let json = JSON.stringify(result);
        // 按 node_code 长度降序，避免短串先替换破坏长串（如 H-101 先于 H-1）
        const sorted = [...nodeRows].sort((a, b) => b.node_code.length - a.node_code.length);
        for (const row of sorted) {
          const alias = aliasNode(row.node_id, row.node_code);
          const code = alias ? alias.code : 'UNIT';
          // node_code 替换
          if (json.includes(row.node_code)) {
            json = json.split(row.node_code).join(code);
          }
          // display_name 替换（设备真实名称，如"1#焦炭塔"）
          if (row.display_name && row.display_name.length >= 2 && json.includes(row.display_name)) {
            const nameAlias = alias ? alias.name : code;
            json = json.split(row.display_name).join(nameAlias);
          }
        }
        return JSON.parse(json) as Record<string, unknown>;
      }
    } catch { /* 兜底失败不阻断，返回已部分替换的结果 */ }

    return result;
  }

  /**
   * H1 配套：对"最终组装的完整出境文本"做结构性标识符兜底清洗。
   *
   * stripStructuralIdentifiers 只清洗六层包 JSON 的结构化键；但实际出境的 userContent
   * 还拼接了 mlBlock（规则描述 rule_description / SHAP feature_name / 字段名等自由文本）、
   * analysisHints、resampleBlock 等——这些来源的真实位号 / 真实字段名 / 原料名不在包结构里，
   * 不经 stripStructuralIdentifiers，会被出境金丝雀按子串扫描命中而**误拦合规外发**
   * （根因：金丝雀扫的是整段出境文本，脱敏却只覆盖了包结构）。
   *
   * 本函数对最终文本按 DB 清单做字符串替换，与金丝雀扫描的是同一段文本，使脱敏侧与
   * 校验侧对齐。替换顺序刻意为「C 类字段名→字段码」→「位号」→「原料名」：字段码可能
   * 含位号子串，先替字段名再统一过位号清洗，避免新引入的字段码再次泄漏位号。
   * 注：**不触碰任何数值**（金丝雀的 C 类数值由脱敏管道在包层屏蔽；文本层盲替数字会
   * 破坏模型推理）。仅云端路径调用（本地路径保留真实名以激活知识库）。
   */
  private scrubOutboundText(taskId: number, text: string): string {
    if (!text) return text;
    try {
      const db = (require('../main/database') as typeof import('../main/database')).getDatabase();
      let out = text;

      // 1. C 类字段真实名称 → 字段码（C 类绝不可外发，残留即真实泄漏，替为伪名字段码）
      try {
        const cRows = db.prepare(
          `SELECT fd.field_code AS code, fd.field_name AS name
             FROM field_dictionary fd
             JOIN field_classification fc ON fc.field_code = fd.field_code
            WHERE (fc.classification = 'C' OR fc.external_send_allowed = 0) AND fd.field_name IS NOT NULL`
        ).all() as { code: string; name: string }[];
        const named = cRows.filter(r => r.name && r.name.trim().length >= 2)
          .sort((a, b) => b.name.trim().length - a.name.trim().length); // 长名先替，避免子串冲突
        for (const r of named) {
          const nm = r.name.trim();
          if (out.includes(nm)) out = out.split(nm).join(r.code);
        }
      } catch { /* 字段名清洗失败不阻断 */ }

      // 2. 图谱位号 node_code + 设备真实名 display_name（含上一步引入的字段码里的位号子串）
      const nodeRows = db.prepare(
        "SELECT node_code, display_name FROM cp_graph_nodes WHERE is_active = 1 AND node_code IS NOT NULL AND length(node_code) >= 3"
      ).all() as { node_code: string; display_name: string | null }[];
      if (nodeRows.length > 0) {
        // 稳定别名：按 node_code 排序编号，保证同一位号每次替换为同一代号
        const sortedByCode = [...nodeRows].sort((a, b) => a.node_code.localeCompare(b.node_code));
        const aliasIdx = new Map<string, number>();
        sortedByCode.forEach((r, i) => aliasIdx.set(r.node_code, i + 1));
        for (const r of [...nodeRows].sort((a, b) => b.node_code.length - a.node_code.length)) {
          if (out.includes(r.node_code)) out = out.split(r.node_code).join('UNIT_' + aliasIdx.get(r.node_code));
        }
        for (const r of [...nodeRows]
          .filter(r => r.display_name && r.display_name.trim().length >= 2)
          .sort((a, b) => b.display_name!.trim().length - a.display_name!.trim().length)) {
          const nm = r.display_name!.trim();
          if (out.includes(nm)) out = out.split(nm).join('单元' + aliasIdx.get(r.node_code));
        }
      }

      // 3. 原料/产品真实名称 → MAT_n（与金丝雀 materialNames 清单同源）
      const matNames = new Set<string>();
      try {
        (db.prepare('SELECT material_type_name AS n FROM task_raw_materials WHERE task_id = ?').all(taskId) as { n: string }[])
          .forEach(r => { const n = (r.n || '').trim(); if (n.length >= 3) matNames.add(n); });
      } catch { /* 降级 */ }
      try {
        (db.prepare('SELECT product_name AS n FROM cp_graph_product_defs WHERE is_active = 1').all() as { n: string }[])
          .forEach(r => { const n = (r.n || '').trim(); if (n.length >= 3) matNames.add(n); });
      } catch { /* 降级 */ }
      let mi = 0;
      for (const n of [...matNames].sort((a, b) => b.length - a.length)) {
        mi++;
        if (out.includes(n)) out = out.split(n).join('MAT_' + mi);
      }

      return out;
    } catch {
      return text; // 清洗自身异常不阻断；金丝雀仍是独立兜底防线
    }
  }

  /**
   * 对一组出境消息逐条做结构性标识符清洗（原地修改 content）。
   * 仅云端路径执行；本地路径保留真实名（激活本机化工知识库），整体跳过。
   * 在"实际发送内容构造"与"金丝雀扫描"之前调用，保证脱敏侧与校验侧扫的是同一段文本。
   */
  private scrubMessagesForOutbound(taskId: number, messages: Array<{ role: string; content: string }>, isLocalProvider: boolean): void {
    if (isLocalProvider) return;
    for (const m of messages) {
      if (m && typeof m.content === 'string' && m.content) {
        m.content = this.scrubOutboundText(taskId, m.content);
      }
    }
  }

  private filterHardViolations(payload: Record<string, unknown>, ruleResult: { violations: Array<{ field_code: string; violation_level: string }> }): Record<string, unknown> {
    const result = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
    const hardFields = new Set(ruleResult.violations.filter(v => v.violation_level === 'HARD_VIOLATION').map(v => v.field_code));
    if (hardFields.size === 0) return result;
    if (result.recommendations && Array.isArray(result.recommendations)) {
      result.recommendations = result.recommendations.filter((rec: Record<string, unknown>) => {
        // 修复：V2 建议对象本身没有顶层 field_code 字段（一直比较 undefined，
        // 导致本过滤器实际从未生效）；真实的目标字段代码位于
        // suggestion_five_part.action.action_target_code
        const fivePart = rec.suggestion_five_part as Record<string, unknown> | undefined;
        const action = fivePart && (fivePart.action as Record<string, unknown> | undefined);
        const targetCode = action && (action.action_target_code as string | undefined);
        return !targetCode || !hardFields.has(targetCode);
      });
    }
    return result;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 置信度三维综合算法
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * 三维置信度算法，取代旧版线性扣分：
   *
   * 维度1 — 规则通过率（权重 40%）
   *   第一道 + 第二道规则拦截的通过情况：
   *   - 无违规：100 分
   *   - 仅软约束警告：70 分
   *   - 有硬约束违规：30 分（建议已被过滤，但置信度应降低）
   *
   * 维度2 — ML 预测质量（权重 35%）
   *   - ML 不可用（桩实现 / 服务挂）：50 分（中立，不加分也不大幅扣分）
   *   - ML 可用但有异常标记（anomaly_flags）：60 分
   *   - ML 可用且无异常：100 分
   *
   * 维度3 — 数据质量（权重 25%）
   *   从 task_data_quality_flags 表查询该任务的数据质量标记数量：
   *   - 无质量标记：100 分
   *   - 有 1-2 个轻微标记：75 分
   *   - 有 3+ 个标记：50 分
   *
   * 综合分 = 40%×维度1 + 35%×维度2 + 25%×维度3
   * 分级：≥80 = high；50-79 = medium；<50 = low
   */
  private computeConfidenceLevel(ctx: {
    ruleCheckFirst: { passed: boolean; violations: Array<{ violation_level: string }> };
    ruleCheckSecond: { passed: boolean; violations: Array<{ violation_level: string }> } | null;
    mlPrediction: { prediction_json: string; anomaly_flags_json: string | null } | null;
    taskId: number;
  }): 'high' | 'medium' | 'low' {
    // ── 维度1：规则通过率 ──
    const allViolations = [
      ...(ctx.ruleCheckFirst.violations || []),
      ...((ctx.ruleCheckSecond?.violations) || []),
    ];
    const hasHard = allViolations.some(v => v.violation_level === 'HARD_VIOLATION');
    const hasSoft = allViolations.some(v => v.violation_level === 'SOFT_WARNING');
    const ruleScore = hasHard ? 30 : hasSoft ? 70 : 100;

    // ── 维度2：ML 预测质量 ──
    let mlScore = 50; // ML 不可用时给中立分
    if (ctx.mlPrediction) {
      try {
        const anomalies = ctx.mlPrediction.anomaly_flags_json
          ? JSON.parse(ctx.mlPrediction.anomaly_flags_json)
          : [];
        const hasAnomaly = Array.isArray(anomalies) && anomalies.length > 0;
        mlScore = hasAnomaly ? 60 : 100;
      } catch {
        mlScore = 60; // 解析失败当作有异常
      }
    }

    // ── 维度3：数据质量标记 ──
    let dataScore = 100;
    try {
      const db = (require('../main/database') as typeof import('../main/database')).getDatabase();
      const row = db.prepare(
        'SELECT COUNT(*) as cnt FROM task_data_quality_flags WHERE task_id = ?'
      ).get(ctx.taskId) as { cnt: number };
      if (row.cnt >= 3) dataScore = 50;
      else if (row.cnt >= 1) dataScore = 75;
    } catch {
      dataScore = 75; // 查询失败时保守估计
    }

    // ── 综合得分 ──
    const composite = ruleScore * 0.40 + mlScore * 0.35 + dataScore * 0.25;

    if (composite >= 80) return 'high';
    if (composite >= 50) return 'medium';
    return 'low';
  }

  // ─────────────────────────────────────────────────────────────────────────
  // HTTP 重试辅助方法
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * 从 app_settings 读取重试配置；键不存在时使用安全默认值。
   */
  private loadRetryConfig(): { maxRetries: number; baseDelayMs: number } {
    const maxRetriesStr = settingsRepository.get('model_max_retries');
    const baseDelayStr = settingsRepository.get('model_retry_base_delay_ms');
    return {
      maxRetries: maxRetriesStr ? Math.max(0, Math.min(10, parseInt(maxRetriesStr, 10) || 0)) : 3,
      baseDelayMs: baseDelayStr ? Math.max(100, parseInt(baseDelayStr, 10) || 1000) : 1000,
    };
  }

  /**
   * 判断 HTTP 状态码是否属于可重试错误：
   * - 429 Too Many Requests（限流，稍后重试）
   * - 5xx Server Error（服务端临时故障）
   * 4xx（非429）属于客户端错误，重试没有意义，不重试。
   */
  private isRetryableHttpStatus(status: number): boolean {
    return status === 429 || (status >= 500 && status <= 599);
  }

  /**
   * 执行单次 HTTP 流式请求（SSE/stream:true），捕获所有异常并统一返回结构，不抛出。
   *
   * 三层超时防护：
   *   1. 首字节超时（FIRST_BYTE_TIMEOUT_MS=30s）：连接建立后等首个 chunk 的上限
   *   2. Chunk 间隙超时（CHUNK_GAP_TIMEOUT_MS=30s）：任意两个 chunk 之间的最大间隔
   *   3. 整体超时（overallTimeoutMs = max(config.timeout_ms, 60s)）：整个请求的硬上限
   *
   * 为什么用 stream:true：stream:false 在大模型推理期间 TCP 连接空闲
   * 会被中间网络设备 RST，导致 "terminated" 错误。SSE 持续传输 token
   * 可保持连接活跃，彻底规避该问题。
   */
  private async executeHttpAttempt(
    url: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs: number
  ): Promise<{
    ok: boolean;
    httpStatus: number | null;
    responseText: string | null;
    thrownError: Error | null;
    isTimeout: boolean;
    isRetryable: boolean;
    diag: {
      ttfbMs: number | null;
      chunkCount: number;
      totalResponseBytes: number;
      durationMs: number;
      failureStage: 'connecting' | 'first_byte' | 'streaming' | 'parsing' | null;
    };
  }> {
    // 三层超时均与用户配置联动（同时保证最小值，避免配置过小导致误判）
    // - 首字节超时：连接建立后等首个 chunk 的上限（与配置值同长）
    // - Chunk 间隙超时：任意两个 chunk 之间的最大间隔（与配置值同长，避免长 prompt 推理中断）
    // - 整体超时：整个请求的硬上限（不小于配置值）
    const FIRST_BYTE_TIMEOUT_MS = Math.max(timeoutMs, 30000);
    const CHUNK_GAP_TIMEOUT_MS = Math.max(timeoutMs, 30000);
    const overallTimeoutMs = Math.max(timeoutMs, 60000);

    const startMs = Date.now();
    const diag = {
      ttfbMs: null as number | null,
      chunkCount: 0,
      totalResponseBytes: 0,
      durationMs: 0,
      failureStage: null as 'connecting' | 'first_byte' | 'streaming' | 'parsing' | null,
    };

    let didTimeout = false;
    const controller = new AbortController();

    const overallTimer = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, overallTimeoutMs);

    let firstByteTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, FIRST_BYTE_TIMEOUT_MS);

    let chunkGapTimer: ReturnType<typeof setTimeout> | null = null;
    const resetChunkGap = () => {
      if (chunkGapTimer) clearTimeout(chunkGapTimer);
      chunkGapTimer = setTimeout(() => {
        didTimeout = true;
        controller.abort();
      }, CHUNK_GAP_TIMEOUT_MS);
    };

    const clearAllTimers = () => {
      clearTimeout(overallTimer);
      if (firstByteTimer) { clearTimeout(firstByteTimer); firstByteTimer = null; }
      if (chunkGapTimer) { clearTimeout(chunkGapTimer); chunkGapTimer = null; }
    };

    diag.failureStage = 'connecting';

    try {
      const httpResponse = await fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });

      if (!httpResponse.ok) {
        clearAllTimers();
        const errText = await httpResponse.text().catch(() => '');
        diag.durationMs = Date.now() - startMs;
        return {
          ok: false,
          httpStatus: httpResponse.status,
          responseText: errText,
          thrownError: null,
          isTimeout: false,
          isRetryable: this.isRetryableHttpStatus(httpResponse.status),
          diag,
        };
      }

      // 已收到响应头，清除首字节计时器，启动 chunk-gap 计时器
      if (firstByteTimer) { clearTimeout(firstByteTimer); firstByteTimer = null; }
      diag.failureStage = 'first_byte';
      diag.ttfbMs = Date.now() - startMs;
      resetChunkGap();

      if (!httpResponse.body) {
        // 不支持流式读取，fallback 到 text()
        const contentLength = parseInt(httpResponse.headers.get('content-length') ?? '0', 10);
        if (contentLength > MAX_RESPONSE_BYTES) {
          throw new Error(`响应体过大（Content-Length: ${contentLength} 字节），已拒绝`);
        }
        const text = await httpResponse.text();
        if (Buffer.byteLength(text, 'utf-8') > MAX_RESPONSE_BYTES) {
          throw new Error(`响应体过大（超过 ${MAX_RESPONSE_BYTES / 1024 / 1024} MB），已拒绝`);
        }
        clearAllTimers();
        diag.failureStage = null;
        diag.durationMs = Date.now() - startMs;
        return {
          ok: true,
          httpStatus: httpResponse.status,
          responseText: text,
          thrownError: null,
          isTimeout: false,
          isRetryable: false,
          diag,
        };
      }

      // ── SSE 流读取 ──
      diag.failureStage = 'streaming';
      const reader = httpResponse.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      const contentChunks: string[] = [];

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        resetChunkGap();
        diag.chunkCount++;
        diag.totalResponseBytes += value.byteLength;

        if (diag.totalResponseBytes > MAX_RESPONSE_BYTES) {
          reader.cancel().catch(() => undefined);
          clearAllTimers();
          throw new Error(`响应体过大（超过 ${MAX_RESPONSE_BYTES / 1024 / 1024} MB），已中止流读取`);
        }

        buffer += decoder.decode(value, { stream: true });

        // 按行切分解析 SSE
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? ''; // 最后一行可能不完整，留待下次

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const dataStr = trimmed.slice(5).trim();
          if (dataStr === '[DONE]') continue;
          try {
            const parsed = JSON.parse(dataStr) as Record<string, unknown>;
            const choices = parsed.choices as Array<{ delta?: { content?: string } }> | undefined;
            if (Array.isArray(choices) && choices.length > 0) {
              const delta = choices[0]?.delta?.content;
              if (typeof delta === 'string') contentChunks.push(delta);
            }
          } catch { /* 非 JSON 行，忽略 */ }
        }
      }

      clearAllTimers();
      diag.failureStage = 'parsing';
      diag.durationMs = Date.now() - startMs;

      // 将拼装好的内容包装成标准 OpenAI 非流式响应格式，供后续代码复用
      const assembledContent = contentChunks.join('');
      const responseText = JSON.stringify({
        choices: [{ message: { role: 'assistant', content: assembledContent } }],
      });

      diag.failureStage = null;
      return {
        ok: true,
        httpStatus: httpResponse.status,
        responseText,
        thrownError: null,
        isTimeout: false,
        isRetryable: false,
        diag,
      };
    } catch (err) {
      clearAllTimers();
      diag.durationMs = Date.now() - startMs;
      const isTimeout = didTimeout || (err as Error).name === 'AbortError';
      return {
        ok: false,
        httpStatus: null,
        responseText: null,
        thrownError: err as Error,
        isTimeout,
        isRetryable: true,
        diag,
      };
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Token 预算工具方法
  // ─────────────────────────────────────────────────────────────────────────

  /** 粗估 token 数量：英文约 4 字符/token，中文约 1.5 字符/token，取保守估计 */
  private estimateTokens(text: string): number {
    let count = 0;
    for (const ch of text) {
      count += ch.charCodeAt(0) > 127 ? 2 : 1;
    }
    return Math.ceil(count / 3);
  }

  /**
   * 按三级优先级裁剪上下文包，使其 token 估算值不超过 budget。
   *
   * 级别 full（默认）：只压缩 null/undefined 值
   * 级别 external_only：只保留 is_external_send=true 的字段
   * 级别 core_only：只保留 task_summary / raw_materials / process_metrics / product_results
   */
  private pruneContextForTokenBudget(
    pkg: Record<string, unknown>,
    budget: number
  ): Record<string, unknown> {
    if (budget <= 0) {
      // 预算耗尽，只保留最核心字段
      return this.extractCoreOnly(pkg);
    }

    const full = this.compactObject(pkg);
    if (this.estimateTokens(JSON.stringify(full)) <= budget) return full;

    const externalOnly = this.extractExternalOnly(pkg);
    if (this.estimateTokens(JSON.stringify(externalOnly)) <= budget) return externalOnly;

    return this.extractCoreOnly(pkg);
  }

  /** 移除对象中所有 null/undefined 值（浅层递归） */
  private compactObject(obj: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined) continue;
      if (Array.isArray(v)) {
        result[k] = v.filter(item => item !== null && item !== undefined);
      } else if (typeof v === 'object') {
        result[k] = this.compactObject(v as Record<string, unknown>);
      } else {
        result[k] = v;
      }
    }
    return result;
  }

  /** 只保留标记了 is_external_send 的数组成员 */
  private extractExternalOnly(pkg: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(pkg)) {
      if (Array.isArray(v)) {
        result[k] = (v as Array<Record<string, unknown>>).filter(
          item => item && (item.is_external_send === true || item.is_external_send === 1)
        );
      } else {
        result[k] = v;
      }
    }
    return result;
  }

  /** 只保留最关键的四层数据 */
  private extractCoreOnly(pkg: Record<string, unknown>): Record<string, unknown> {
    const keys = ['task_summary', 'raw_materials', 'process_metrics', 'product_results'];
    const result: Record<string, unknown> = {};
    for (const k of keys) {
      if (pkg[k] !== undefined) result[k] = pkg[k];
    }
    return result;
  }

  /**
   * 返回一个在指定毫秒后 resolve 的 Promise，用于退避等待。
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // ─────────────────────────────────────────────────────────────────────────
  // G9 知识包 RAG 双块预取
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * G9：预取本厂资料（plant_doc）与行业参考（industry_ref）两块知识，注入 prompt。
   *
   * 设计原则：
   *   - fail-open：RAG 不可用 / 无文档时返回 undefined，主流程不中断
   *   - 后过滤分流：RAG 引擎仅返回 vector_id，通过 getDocsByVectorIds 查 doc_class
   *     （避免修改 ml/server.py，兼容现有 RagEngine 实现）
   *   - 安全：知识库文档 is_local_only=1，仅提取摘要/片段注入 prompt，不暴露完整内容
   *   - 独立：不依赖脱敏管道（文档内容本厂自管，非被分析的生产数据）
   *
   * 查询字符串 = 任务类型关键词 + 六层包摘要关键词（task_summary.description/keywords）
   */
  private async fetchRagBlocks(
    task: { task_type: string; task_name: string } | null | undefined,
    taskDetail: unknown,
  ): Promise<import('./prompt-rendering-service').RagBlocks | undefined> {
    try {
      const { localKnowledgeRepository } = require('../repositories/local-knowledge-repository') as
        typeof import('../repositories/local-knowledge-repository');

      // 构造查询字符串：任务类型 + 任务名 + 上下文描述关键词
      const taskTypeCN: Record<string, string> = {
        target_achievement: '目标达成',
        current_optimization: '当前优化',
        raw_material_reverse: '原料反推',
        process_reverse: '工艺反推',
        review_diagnosis: '复盘诊断',
      };
      const typeTerm = taskTypeCN[task?.task_type ?? ''] ?? (task?.task_type ?? '');
      const nameTerm = task?.task_name ?? '';
      // 提取 task_summary 中的描述词
      let descTerm = '';
      try {
        const td = taskDetail as Record<string, unknown>;
        const summary = td?.task_summary as Record<string, unknown> | undefined;
        descTerm = String(summary?.description ?? summary?.task_description ?? '').slice(0, 80);
      } catch { /* 忽略 */ }
      const query = [typeTerm, nameTerm, descTerm].filter(Boolean).join(' ').trim().slice(0, 200);
      if (!query) return undefined;

      // 调用 RAG 检索，top_k=6（3 本厂 + 3 行业，按 doc_class 分后各取 ≤3）
      const ragResult = await mlBridgeService.callRag<{
        results: Array<{ vector_id: string; score: number; text?: string }>;
      }>('retrieve', { query, top_k: 6 });

      const vectorIds = (ragResult?.results ?? []).map(r => r.vector_id).filter(Boolean);
      if (vectorIds.length === 0) return undefined;

      const docs = localKnowledgeRepository.getDocsByVectorIds(vectorIds);
      if (docs.length === 0) return undefined;

      const plantDocs = docs.filter(d => d.doc_class === 'plant_doc');
      const industryRefs = docs.filter(d => d.doc_class === 'industry_ref');

      // 格式化每块：引用标注（如有）+ 标题 + 内容摘要（≤200 字）
      const formatDoc = (d: typeof docs[number], idx: number): string => {
        const label = d.citation_label ? `${d.citation_label}` : `[K${idx + 1}]`;
        const excerpt = d.content_full.replace(/\s+/g, ' ').slice(0, 200);
        return `${label} 《${d.title}》\n${excerpt}${d.content_full.length > 200 ? '……' : ''}`;
      };

      const plant_docs = plantDocs.slice(0, 3).map(formatDoc).join('\n\n') ||
        '（本厂资料暂无与当前任务相关的文档）';
      const industry_refs = industryRefs.slice(0, 3).map(formatDoc).join('\n\n') ||
        '（行业参考暂无与当前任务相关的文档）';

      return { plant_docs, industry_refs };
    } catch {
      // fail-open：RAG 不可用不阻断分析
      return undefined;
    }
  }
}

export const externalModelCallService = new ExternalModelCallService();
