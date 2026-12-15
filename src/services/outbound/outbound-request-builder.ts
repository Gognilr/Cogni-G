/**
 * 外发请求构建器：**直连与离线导出共用的唯一实现**。
 *
 * 为什么存在这个文件：2026-09-18 阶段 6 验收发现，`.cdp` 离线导出是**另一条手写的路**——
 * 既不脱敏、不剥离结构标识符、不过 C5 出境门，也不用产品自己的提示词模板，于是网关拿到的
 * 包「比直连更没用（没有数值），同时比直连外泄更多（真实字段码与设备位号）」。
 * 负责人定的产品意图是：**网关只是物理隔离的搬运通道，结果应当与直连一致**。
 * 因此这里把原先内联在 `callExternalModel` 里的那段**原样搬出来**，两条路都调它。
 *
 * ⚠ 三个函数**必须按顺序调用**：renderOutboundPrompt → buildOutboundContext → assembleOutboundMessages。
 * 中间夹着的 token 预算常量由调用方按自己的 provider 配置计算后传入（它依赖渲染结果，
 * 又被上下文门消费，所以留在调用方而不是藏进构建器）。
 *
 * ⚠ 这里**不做**发送、不做出站审批、不写决策快照——那些是调用方各自的职责：
 * 直连要审批闸，离线导出要的是"导出即视为一次外发"的同等约束。
 */
import { promptRenderingService, RenderedPrompt } from '../prompt-rendering-service';
import type { AnalysisTask } from '../../shared/types/task';
import type { PromptTemplateVersion } from '../../shared/types/prompt';
import { v2ProtocolAdapter } from '../v2-protocol-adapter';
import { desensitizationPipeline } from '../desensitization-pipeline';
import { auditRepository } from '../../repositories/audit-repository';
import { semanticHashRef, semanticSha256Hex } from '../../shared/contracts/canonical-hash';
import { contextRetrievalService } from '../context-retrieval-service';
import { stripRealFieldNames, stripStructuralIdentifiers } from './outbound-scrub';
import { currentModelCallSignal } from '../calling-model-watchdog';
import { fieldAliasForClassification } from './outbound-identity-projection';
import { buildKnowledgeContext, buildAnalysisOptions, buildSecurityContext, buildAnalysisHints, buildResamplingSuggestions, buildMLContextBlock, fetchRagBlocks } from './context-builders';
import { buildOutboundEnvelope, type EnvelopeResult } from './context-envelope';
import { MAX_OUTBOUND_REQUEST_BYTES } from './http-transport';
import { buildC5OutboundContext, type C5EvidenceReference, type C5OutboundContextResult } from './c5-outbound-gate';

/** 见 external-model-call-service 内同名实现：C5 证据引用要的是裸 64 位十六进制。 */
function c5DerivedContextSha256(payload: unknown): string {
  return semanticSha256Hex('outbound.c5-derived-context', payload);
}

export interface MlPredictionForOutbound {
  prediction_json: string;
  shap_json: string | null;
  anomaly_flags_json: string | null;
  model_version: string | null;
}

export interface RuleResultForOutbound {
  passed: boolean;
  violations: Array<{ field_code: string; violation_level: string; rule_description: string; actual_value: number | null; limit_value: number | null }>;
  summary: string;
}

/** 阻断结果的字段形态与 callExternalModel 的 stopForMissingDecisionEvidence 入参保持一致。 */
export interface OutboundBlocked {
  ok: false;
  state: 'blocked';
  reasonCode: string;
  message: string;
  mlStatus: 'passed' | 'failed' | 'skipped' | 'unavailable';
  ruleStatus: 'passed' | 'failed' | 'skipped' | 'violated';
  missingEvidence: string[];
}

export interface RenderedOutboundPrompt {
  ok: true;
  desensitizedPackage: ReturnType<typeof desensitizationPipeline.desensitize>;
  renderedPrompt: RenderedPrompt;
  requestPayload: unknown;
  requestPayloadHash: string;
  requestPayloadPreview: string;
}

/**
 * 第一步：脱敏 → 渲染产品自己的提示词模板 → 组装 v2 请求载荷。
 *
 * 云端（含离线导出）走确定性脱敏；本地 provider 用原始包（真实字段名是激活知识库的关键）。
 */
type RenderOutboundPromptInput = {
  taskId: number;
  task: AnalysisTask;
  taskDetail: Parameters<typeof promptRenderingService.renderTemplate>[1];
  isLocalProvider: boolean;
  contextPackage: unknown;
  activeTemplateId?: number;
  activeVersion: PromptTemplateVersion;
  modelType: string;
  mlPrediction: MlPredictionForOutbound | null;
  ruleResult: RuleResultForOutbound;
};

export async function renderOutboundPrompt(input: RenderOutboundPromptInput): Promise<RenderedOutboundPrompt | { ok: false; errorMessage: string }> {
  // 两类知识库文档均为本机专属，云端不做检索（包括标题、引用与节选）。
  const ragBlocks = input.isLocalProvider === true ? await fetchRagBlocks(input.task, input.taskDetail) : undefined;
  currentModelCallSignal(input.taskId)?.throwIfAborted();
  return renderOutboundPromptWithRag(input, ragBlocks);
}

export function renderOutboundPromptWithRag(
  input: RenderOutboundPromptInput,
  ragBlocks: Awaited<ReturnType<typeof fetchRagBlocks>>,
): RenderedOutboundPrompt | { ok: false; errorMessage: string } {
  const { taskId, task, taskDetail, isLocalProvider, activeTemplateId, activeVersion, modelType, mlPrediction } = input;
  const contextPackage = input.contextPackage as any;
  const firstRuleResult = input.ruleResult;
  let renderedPrompt: RenderedPrompt;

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
    try {
      // V6.4 P2-B：第 4 参数此前恒为 undefined，导致 `security_context.desensitized`
      // 在云端恒为 false —— 我们向模型汇报"这份数据没脱敏"，而它其实脱过，模型可能
      // 据此把脱敏值当真实量级推理。脱敏包在上方十几行已算出，这里按 provider 分流：
      // 云端传脱敏包（true），本地不传（false，数据本就未脱敏，不能谎报已脱敏）。
      renderedPrompt = promptRenderingService.renderTemplate(
        activeVersion, taskDetail, modelType,
        isLocalProvider ? undefined : (desensitizedPackage as unknown as Record<string, unknown>),
        boundCtx, isLocalProvider === true ? ragBlocks : undefined,
      );
    } catch (err) {
      return { ok: false as const, errorMessage: `模板渲染失败: ${err}` };
    }

    const requestPayload = v2ProtocolAdapter.assembleRequestPayload({
      task_type: task.task_type,
      model_type: modelType,
      rendered_prompt: renderedPrompt.rendered_text,
      task_context: desensitizedPackage.task_summary as unknown as Record<string, unknown>,
      input_context: (desensitizedPackage as unknown as Record<string, unknown>),
      knowledge_context: buildKnowledgeContext(task, taskDetail),
      analysis_options: buildAnalysisOptions(task.task_type),
      security_context: buildSecurityContext(task),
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
    // 摘要对准实际发出的那串字节；不再截断到 16 位（截断后既无法比对也谈不上防篡改）。
    const requestPayloadHash = semanticHashRef('outbound.request-payload', requestPayloadStr);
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


  return { ok: true, desensitizedPackage, renderedPrompt, requestPayload, requestPayloadHash, requestPayloadPreview };
}

export interface BuiltOutboundContext {
  ok: true;
  strippedPackage: Record<string, unknown>;
  contextJson: string;
  rawInputHash: string;
  mlBlock: string;
  analysisHints: string;
  resampleBlock: string;
  localEvidenceBlock: string;
  c5EvidenceRefs: C5EvidenceReference[];
  c5ResponseInstruction: string;
  /** 调用方后续写审批详情与决策快照时还要用，原样带出。 */
  outboundEnvelope: EnvelopeResult | null;
  c5Context: C5OutboundContextResult | null;
}

/**
 * 第二步：预算信封 → 剥离真实字段名与结构标识符 → C5 出境门 → 派生各文本块。
 *
 * 三处阻断（预算超限 / C5 不放行 / C5 编译失败）原样保留，包括它们各自的审计落账。
 * 离线导出走同一道门 ⇒ 不存在「直连被拦、导出放行」的绕过口。
 */
export function buildOutboundContext(input: {
  taskId: number;
  taskDetail: Parameters<typeof promptRenderingService.renderTemplate>[1];
  isLocalProvider: boolean;
  desensitizedPackage: unknown;
  mlPrediction: MlPredictionForOutbound | null;
  ruleResult: RuleResultForOutbound;
  contextBudget: number;
  requestId: string;
  operatorName: string;
}): BuiltOutboundContext | OutboundBlocked {
  const { taskId, taskDetail, isLocalProvider, contextBudget, requestId, operatorName, mlPrediction } = input;
  const desensitizedPackage = input.desensitizedPackage as any;
  const firstRuleResult = input.ruleResult;
  const blocked = (o: Omit<OutboundBlocked, 'ok'>): OutboundBlocked => ({ ok: false, ...o });

    // GD-2: 本地路径跳过 token 裁剪和字段名剥离（真实字段名保留以激活化工知识库）
    // 云端路径保持现有行为（GD-6：裁剪→剥离字段名，模式A精确复现）
    // V6.1 M8：云端路径改用外发信封——递归到 metrics[] 过滤 is_external_send、
    // core_only 用真实层键、Token+字节双门、最小上下文仍超即 fail-closed。
    let outboundEnvelope: EnvelopeResult | null = null;
    if (!isLocalProvider) {
      outboundEnvelope = buildOutboundEnvelope(
        desensitizedPackage as unknown as Record<string, unknown>,
        { tokenBudget: contextBudget, maxRequestBytes: MAX_OUTBOUND_REQUEST_BYTES },
      );
      if (outboundEnvelope.report.blocked) {
        // 旧实现在这里会把一份近乎空白的包照发不误——模型据此"分析"出建议，
        // 本地看不出异常。超限必须在本地阻断，外部端点收到 0 次请求。
        try {
          auditRepository.writeAuditLog({
            action_code: 'OUTBOUND_BUDGET_EXCEEDED',
            action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
            detail_json: JSON.stringify({ request_id: requestId, ...outboundEnvelope.report }),
          });
        } catch { /* 审计失败不得掩盖阻断 */ }
        return blocked({
          state: 'blocked',
          reasonCode: 'OUTBOUND_BUDGET_EXCEEDED',
          message: `外发上下文超出预算，已在本地阻断（${outboundEnvelope.report.blockReason}）。请缩小批次时间窗、减少分析目标或字段后重试。`,
          mlStatus: 'passed',
          ruleStatus: 'passed',
          missingEvidence: ['outbound_context_within_budget'],
        });
      }
    }
    const prunedPackage = isLocalProvider
      ? (desensitizedPackage as unknown as Record<string, unknown>)
      : (outboundEnvelope as EnvelopeResult).payload;

    // T5：云端先剔除 C 类字段和供应链身份，再由同一任务的身份清单统一替换其余标识。
    let strippedPackage = isLocalProvider
      ? prunedPackage
      : stripStructuralIdentifiers(taskId, stripRealFieldNames(prunedPackage));

    // V6.2 C5：M8 信封之后再过一次最终语义白名单。该层不重新查库拼装上下文，
    // 只删除原始 historian 点、血缘/路径/结构身份，并把已登记 evidence ref
    // 与结构化响应契约放进同一份可审计包。local 也走此契约，只是不套云端 C 类
    // 外发限制；这样本地 provider 不能绕过 C2/C3/C4 的上下文边界。
    let _c5Context: C5OutboundContextResult | null = null;
    let _c5EvidenceRefs: C5EvidenceReference[] = [];
    let _c5ResponseInstruction = '';
    try {
      const c5Classifications: Record<string, string> = {};
      if (!isLocalProvider) {
        try {
          for (const row of auditRepository.listFieldClassifications()) {
            c5Classifications[fieldAliasForClassification(taskId, row.field_code)] = row.external_send_allowed === 0 ? 'C' : row.classification;
          }
        } catch { /* 白名单读取失败由既有脱敏管线兜底，C5 仍继续做结构/预算门 */ }
      }
      const c5PayloadHash = c5DerivedContextSha256(strippedPackage);
      _c5Context = buildC5OutboundContext({
        payload: strippedPackage,
        is_cloud: !isLocalProvider,
        token_budget: Math.max(0, contextBudget),
        max_request_bytes: MAX_OUTBOUND_REQUEST_BYTES,
        field_classifications: c5Classifications,
        derived_context_ref: { ref_id: `context:${c5PayloadHash.slice(0, 24)}`, sha256: c5PayloadHash },
        expected_graph_block_count: 0,
      });
      if (!_c5Context.report.allowed) {
        auditRepository.writeAuditLog({
          action_code: 'C5_OUTBOUND_CONTEXT_BLOCKED',
          action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
          detail_json: JSON.stringify({ request_id: requestId, report: _c5Context.report, canonical_hash: _c5Context.canonical_hash }),
        });
        return blocked({
          state: 'blocked',
          reasonCode: _c5Context.report.blocked_reasons[0] || 'C5_OUTBOUND_CONTEXT_BLOCKED',
          message: `C5 外发上下文门阻断：${_c5Context.report.blocked_reasons.join('、')}`,
          mlStatus: 'passed', ruleStatus: 'passed',
          missingEvidence: ['c5_outbound_context'],
        });
      }
      strippedPackage = _c5Context.payload;
      _c5EvidenceRefs = _c5Context.evidence_references;
      _c5ResponseInstruction = _c5Context.response_instruction;
    } catch (c5Err) {
      auditRepository.writeAuditLog({
        action_code: 'C5_OUTBOUND_CONTEXT_COMPILATION_FAILED',
        action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
        detail_json: JSON.stringify({ request_id: requestId, message: (c5Err as Error).message }),
      });
      return blocked({
        state: 'blocked', reasonCode: 'C5_OUTBOUND_CONTEXT_COMPILATION_FAILED',
        message: `C5 外发上下文编译失败：${(c5Err as Error).message}`,
        mlStatus: 'passed', ruleStatus: 'passed', missingEvidence: ['c5_outbound_context'],
      });
    }

    const contextJson = JSON.stringify(strippedPackage, null, 2);
    // DR-7：实际外发字节的防篡改摘要，写入 decision_snapshots.raw_input_hash。
    const rawInputHash = semanticHashRef('outbound.decision-raw-input', contextJson);
    const mlBlock = buildMLContextBlock(mlPrediction, firstRuleResult);
    const analysisHints = buildAnalysisHints(strippedPackage);
    const resampleBlock = buildResamplingSuggestions(mlPrediction, strippedPackage);

    // GD-2 Stage 1: 本地路径构建证据块（含真实字段名和预测绝对值；不出网）
    let _localEvidenceBlock = '';
    if (isLocalProvider === true) {
      try {
        const { buildLocalContextPack } = require('../local-context-builder') as typeof import('../local-context-builder');
        const _rawMats = (taskDetail.raw_materials || []) as Parameters<typeof buildLocalContextPack>[2];
        const _procMetrics = (taskDetail.process_metric_values || []) as Parameters<typeof buildLocalContextPack>[3];
        _localEvidenceBlock = buildLocalContextPack(taskId, mlPrediction, _rawMats, _procMetrics).evidence_block_text;
      } catch { /* 证据块构建失败不阻断主流程 */ }
    }

  return {
    ok: true,
    strippedPackage: strippedPackage as Record<string, unknown>,
    contextJson, rawInputHash, mlBlock, analysisHints, resampleBlock,
    localEvidenceBlock: _localEvidenceBlock,
    c5EvidenceRefs: _c5EvidenceRefs,
    c5ResponseInstruction: _c5ResponseInstruction,
    outboundEnvelope,
    c5Context: _c5Context,
  };
}

export interface AssembledOutboundMessages {
  contextLabel: string;
  userContent: string;
  combinedSystem: string;
  apiMessages: Array<{ role: string; content: string }>;
  graphModeEnabled: boolean;
  graphObfCtx: import('../obfuscation-engine').ObfuscationContext | null;
  graphMassViolations: Array<{ node_id: string; display_name: string; imbalance_ratio: number }>;
  graphHeadWarnings: Array<{ from_node_name: string; to_node_name: string }>;
}

/**
 * 第三步：拼 userContent → 图拓扑感知脱敏（YAML 范式）→ 组装最终 messages。
 *
 * ⚠ 图谱模式的别名反查表（`graphObfCtx`）**只存在于内存**。离线导出必须把它持久化到本机，
 * 否则回包里的别名还原不回来——别名出境、映射留家，这正是物理隔离该有的形态。
 */
export function assembleOutboundMessages(input: {
  taskId: number;
  task: AnalysisTask;
  taskDetail: Parameters<typeof promptRenderingService.renderTemplate>[1];
  isLocalProvider: boolean;
  renderedPrompt: RenderedPrompt;
  contextJson: string;
  analysisHints: string;
  mlBlock: string;
  resampleBlock: string;
  localEvidenceBlock: string;
  systemPrefix: string;
  c5ResponseInstruction: string;
}): AssembledOutboundMessages {
  const { taskId, task, taskDetail, isLocalProvider, renderedPrompt, contextJson, analysisHints, mlBlock, resampleBlock } = input;
  // 独立调用组装器时也不允许将本机证据（含规程节选）带到外发消息。
  const _localEvidenceBlock = isLocalProvider === true ? input.localEvidenceBlock : '';
  const apiSystemPrefix = input.systemPrefix;
  const _c5ResponseInstruction = input.c5ResponseInstruction;

    const _contextLabel = isLocalProvider
      ? '【工艺数据上下文（原始数据·本地专属·不出网）】'
      : '【工艺数据上下文（已脱敏）】';
    const userContent = `${renderedPrompt.user_text}\n\n---\n\n${_contextLabel}\n\`\`\`json\n${contextJson}\n\`\`\`${analysisHints ? '\n\n' + analysisHints : ''}${mlBlock ? '\n\n' + mlBlock : ''}${resampleBlock ? '\n\n' + resampleBlock : ''}${_localEvidenceBlock ? '\n\n' + _localEvidenceBlock : ''}`;

    // ── Phase 9-T4：图拓扑感知脱敏路径（零回归风险）──────────────────────────
    // 若图谱有节点 → 启用 YAML Prompt 蜕变范式；否则回退到现有 JSON 路径。
    let _graphObfCtx: import('../obfuscation-engine').ObfuscationContext | null = null;
    let _graphModeEnabled = false;
    let _graphSystemPrompt = '';
    // Phase 11-T2/T3：物理校验结果（供图谱建议保存后写入 P1/P4 双模态字段）
    let _graphMassViolations: Array<{ node_id: string; display_name: string; imbalance_ratio: number }> = [];
    let _graphHeadWarnings: Array<{ from_node_name: string; to_node_name: string }> = [];
    try {
      const { contextRetrievalService } = require('../context-retrieval-service') as typeof import('../context-retrieval-service');
      const processCode = typeof task.process_code === 'string' && task.process_code.trim() ? task.process_code.trim() : null;
      if (!processCode) throw new Error('C3_PROCESS_SCOPE_REQUIRED');
      const scoped = contextRetrievalService.retrieve({
        processCode,
        budget: { max_nodes: 5000, max_edges: 10000 },
      });
      const gNodes = scoped.nodes;
      if (gNodes.length > 0) {
        const { createObfuscationContext } = require('../obfuscation-engine') as typeof import('../obfuscation-engine');
        const { buildStructuredPrompt, buildTemporalSnapshots } = require('../llm-gateway') as typeof import('../llm-gateway');
        const { graphRagService: gRag } = require('../graph-rag-service') as typeof import('../graph-rag-service');

        _graphObfCtx = createObfuscationContext(taskId);
        const gEdges = scoped.edges;
        const massVio = gRag.validateMassBalance(gNodes, gEdges);
        const anchorId = massVio.length > 0 ? massVio[0].node_id : null;
        // 缓存物理校验结果，供下方图谱建议保存后判定 P1/P4
        _graphMassViolations = massVio;
        try { _graphHeadWarnings = gRag.validateHydraulicHead(gNodes, gEdges); } catch { _graphHeadWarnings = []; }

        let snNodes = gNodes;
        let snEdges = gEdges;
        if (anchorId) {
          const sub = contextRetrievalService.selectGraph(scoped, {
            processCode,
            anchorNodeId: anchorId,
            upDepth: 2,
            downDepth: 1,
            budget: { max_nodes: 5000, max_edges: 10000 },
          });
          if (sub.nodes.length > 1) { snNodes = sub.nodes; snEdges = sub.edges; }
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
    const _combinedSystem = [
      apiSystemPrefix,
      renderedPrompt.system_text,
      _graphSystemPrompt,
      // 图谱模式有自己的严格四段输出契约；标准 V2 路径追加 C5 响应契约。
      (!_graphModeEnabled ? _c5ResponseInstruction : ''),
    ].filter(Boolean).join('\n\n---\n\n');
    if (_combinedSystem) {
      apiMessages.push({ role: 'system', content: _combinedSystem });
    }
    apiMessages.push({ role: 'user', content: userContent });


  return {
    contextLabel: _contextLabel,
    userContent,
    combinedSystem: _combinedSystem,
    apiMessages,
    graphModeEnabled: _graphModeEnabled,
    graphObfCtx: _graphObfCtx,
    graphMassViolations: _graphMassViolations,
    graphHeadWarnings: _graphHeadWarnings,
  };
}
