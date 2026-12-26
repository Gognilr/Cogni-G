import { bindAnalysisPreview, analysisPreviewForWire, type AnalysisWireProof } from './outbound/analysis-preview-evidence';
import { bindBalancePreview, balancePreviewForWire, type BalanceWireProof } from './outbound/balance-preview-evidence';
import { taskRepository } from '../repositories/task-repository';
import crypto from 'crypto';
import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import fs from 'fs';
import path from 'path';
import { estimateTokens } from './outbound/http-transport';
import { resolveActiveQualifiedModel } from './ml-model-eligibility';
import { fieldAliasForClassification, listOutboundIdentityMappings, projectOutboundIdentityPayload } from './outbound/outbound-identity-projection';
import { consumeOutboundPrivacyBudget, inspectAuthorizedOutboundBody, prepareAuthorizedOutboundEnvelope, recordReviewedOutboundPermission } from './outbound/authorized-outbound-envelope';
import { matchesOutboundRequestApproval, outboundBodySha256, outboundRequestSha256, requestOutboundPreviewApproval } from '../main/outbound-preview-approval';
import { outboundFieldMappings, outboundPolicyVersion, withTransientOutboundPreview } from './outbound/preview-context';
import { getCanaryMode, scanForTask } from './outbound-canary-service';
import { assertScaleupDeductionLicense } from './outbound/scaleup-deduction-license-guard';
import { refreshScaleupMlPrior } from './scaleup-deduction-outbound';
import { isScaleupDeductionTaskType } from '../shared/scaleup-deduction-exclusion';
import { desensitizationPipeline } from './desensitization-pipeline';
import { desensitizationService } from './desensitization-service';
import { captureOfflineRestorationSnapshot, type OfflineRestorationSnapshot } from './outbound/offline-restoration-snapshot';

const CDP_MAGIC = Buffer.from('CDP1');
const CDP_VERSION = 1;

type ExportOptions = { includeMetrics?: boolean; includeStageResults?: boolean; includeProductResults?: boolean; includeStrategyJson?: boolean };
type CloudTaskPreview = NonNullable<ReturnType<typeof desensitizationService.previewFromPipelineRun>> & {
  prompt_text: string;
  template_name: string;
  fidelity: ReturnType<typeof desensitizationPipeline.computeFidelityScore> | null;
};
type PreparedCdpExport = { bytes: Buffer; record: () => void };

export class CdpExportService {
  /**
   * 构建外发载荷。
   *
   * **2026-09-18 重写。** 旧实现是一条手写的路：不脱敏、不剥离结构标识符、不过 C5 出境门、
   * 不用产品自己的提示词模板，而且**刻意剔掉三张值表**（注释写着"含未脱敏的真实测量值"）。
   * 后果被阶段 6 验收实测抓到：网关送出去的 Prompt 只有 858 字、零工艺数据，模型只能给
   * 定性建议，回包又因"无可复算的建议动作"被本地佐证器拒收——整条路走不通；
   * 与此同时，直连路径专门剥掉的真实 `field_code` 与设备位号，却原样躺在包里。
   *
   * 产品意图（负责人 2026-09-18 确认）：**网关只是物理隔离的搬运通道，结果应当与直连一致。**
   * 所以这里改为调用 `outbound-request-builder` —— 与 `callExternalModel` 是同一份实现：
   * 脱敏 → 产品模板渲染 → 预算信封 → 剥离字段名与结构标识符 → C5 出境门 → 组装 messages。
   *
   * 三条边界写死在这里，别再改回去：
   * 1. **导出即一次外发**：C5 门、预算门与脱敏一个都不能跳。跳任何一个都会造出
   *    "同一份内容直连被拦、走导出却放行"的合规旁路——物理隔离反而成了绕过口。
   * 2. **别名映射留在本机**：图谱模式的节点/字段别名反查表只出现在本地 `cdp_export_contexts`，
   *    绝不随包出境。出去的只有别名，回来的也只有别名，还原在本机完成。
   * 3. **假定的 provider 配置要如实写进包里**：导出时并不知道网关最终用哪个模型，
   *    包是按"当前启用 provider"的预算与模板构建的，这一点必须可审计，不能装作无关。
   */
  private async buildPayload(taskId: number, task: any, options: ExportOptions, operatorName: string, previewOnly: true): Promise<CloudTaskPreview | null>;
  private async buildPayload(taskId: number, task: any, options: ExportOptions, operatorName: string, previewOnly?: false, requestOutboundReview?: boolean): Promise<PreparedCdpExport>;
  private async buildPayload(
    taskId: number,
    task: any,
    options: ExportOptions,
    operatorName: string,
    previewOnly = false,
    requestOutboundReview = false,
  ): Promise<PreparedCdpExport | CloudTaskPreview | null> {
    const { processRepository } = require('../repositories/process-repository') as typeof import('../repositories/process-repository');
    const { taskContextBuilder } = require('./task-context-builder') as typeof import('./task-context-builder');
    const { promptTemplateRepository } = require('../repositories/prompt-template-repository') as typeof import('../repositories/prompt-template-repository');
    const { auditRepository } = require('../repositories/audit-repository') as typeof import('../repositories/audit-repository');
    const { modelConfigService } = require('./model-config-service') as typeof import('./model-config-service');
    const { ruleEngineService } = require('./rule-engine-service') as typeof import('./rule-engine-service');
    const { isFormalRecommendationAllowed } = require('./runtime-mode-service') as typeof import('./runtime-mode-service');
    const { getDatabase } = require('../main/database') as typeof import('../main/database');
    const { renderOutboundPromptWithRag, buildOutboundContext, assembleOutboundMessages } =
      require('./outbound/outbound-request-builder') as typeof import('./outbound/outbound-request-builder');

    // V6.8 S4-2b：离线导出就是一次外发——放大推演任务在这里同样先过许可门（建任务后许可证降档 / 过期也拒），
    // 且 ML 先验与直连同口径刷新（只有起始级工艺有已上岗模型才调用，缺省 / 离线 / OOD 都不阻断导出）。
    assertScaleupDeductionLicense(task.task_type);
    const mayGrantPermission = requestOutboundReview && !task.outbound_permission;
    if (!previewOnly) {
      const authorization = prepareAuthorizedOutboundEnvelope(task, 1, mayGrantPermission);
      if (!authorization.ok) throw new Error(`${authorization.code}：${authorization.message}`);
      if (isScaleupDeductionTaskType(task.task_type)) await refreshScaleupMlPrior(taskId);
    }

    // V7.0 W3-4 底座：预览与导出共用本函数，build() 之前先把后台增强证据落库（幂等、绝不抛错），
    // 预览、导出与在线直连读到同一行 READY 证据，三路同源。
    const { analysisEnrichmentService } = require('./analysis-enrichment-service') as typeof import('./analysis-enrichment-service');
    await analysisEnrichmentService.ensure(taskId);

    const taskDetail = processRepository.getTaskDetail(taskId);
    if (!taskDetail) throw new Error('任务详情获取失败，无法构建外发包');
    const contextPackage = taskContextBuilder.build(taskDetail);

    // 与直连相同：全局输入规则违规随分析上下文传递；结论不确定或执行异常仍阻断导出。
    let globalRuleViolations: Array<{ field_code: string; violation_level: string; rule_description: string; actual_value: number | null; limit_value: number | null }> = [];
    let globalRulePassed = true;
    try {
      const globalResult = ruleEngineService.evaluateGlobalConstraints(taskId, !previewOnly);
      if (globalResult.determinate === false) {
        throw new Error(`GLOBAL_RULE_INDETERMINATE：${globalResult.summary || '全局规则未形成确定结论'}`);
      }
      globalRuleViolations = globalResult.violations;
      globalRulePassed = globalResult.passed;
    } catch (error) {
      const message = (error as Error).message || String(error);
      if (/^GLOBAL_RULE_(INDETERMINATE|EXECUTION_FAILED)|^GLOBAL_CONSTRAINT_VIOLATION/.test(message)) throw error;
      throw new Error(`GLOBAL_RULE_EXECUTION_FAILED：${message}`);
    }

    // ── 与直连同源的 provider 配置 ───────────────────────────────────────────
    // 导出包按"当前启用 provider"的模板与预算构建；这是唯一诚实的选择——
    // 换成写死的默认值，等于让离线包和直连用两套预算，结果又会不一致。
    const providerConfig = modelConfigService.getActiveProviderConfig();
    const providerRow = modelConfigService.getDefaultProvider();
    if (!providerConfig || !providerRow) {
      throw new Error('没有启用的外发模型配置，无法构建与直连一致的离线包。请先在系统设置里启用一个模型。');
    }
    const modelType = providerConfig.model_type || '';
    const apiMaxTokens = typeof providerConfig.max_tokens === 'number' ? providerConfig.max_tokens : 8192;
    const apiSystemPrefix = providerConfig.system_prompt_prefix || '';
    const inputTokenLimit = typeof providerConfig.input_token_limit === 'number' ? providerConfig.input_token_limit : 32768;

    const activeTemplate = promptTemplateRepository.getActiveTemplate(task.task_type, modelType);
    if (!activeTemplate) throw new Error(`未找到 ${task.task_type} 类型的启用模板，无法构建外发包`);
    const activeVersion = promptTemplateRepository.getPromptTemplateVersionDetail(
      activeTemplate.template_code, activeTemplate.active_version_no);
    if (!activeVersion) throw new Error('启用的模板版本不存在，无法构建外发包');

    const activeTemplateId = auditRepository.getActiveTemplateIdForTaskType(task.task_type) ?? undefined;

    // ── 可选 ML 与第一道规则：资格、模型版本都必须与直连一致 ────────────────
    // 离线导出不另起推理；只携带当前已合格模型版本对应的已存预测。没有可用预测时，
    // 明确标为 not_used / not_applicable，不能把默认的 passed=false 冒充规则失败。
    let mlPrediction: {
      prediction_json: string; shap_json: string | null;
      anomaly_flags_json: string | null; model_version: string | null;
    } | null = null;
    let mlPredictionSource = 'absent';
    const taskProcessCode = typeof task.process_code === 'string' ? task.process_code.trim() : '';
    if (!taskProcessCode) throw new Error('ML_SKIPPED_NO_PROCESS：任务未落定所属工艺，禁止导出以免误用默认工艺模型');
    const eligibility = resolveActiveQualifiedModel(taskProcessCode);
    let mlStatus: 'passed' | 'not_used' = 'not_used';
    let firstRuleStatus: 'passed' | 'violated' | 'not_applicable' = 'not_applicable';
    let mlReasonCodes: string[] = eligibility.eligible ? [] : [eligibility.reasonCode];
    let ruleResult = { passed: true, violations: [] as Array<{ field_code: string; violation_level: string; rule_description: string; actual_value: number | null; limit_value: number | null }>, summary: '第一道预测规则不适用：本次未使用 ML' };

    if (eligibility.eligible) {
      const { mlBridgeService, isMlFeatureContractBlocked, isMlPredictionAbstained } =
        require('./ml-bridge-service') as typeof import('./ml-bridge-service');
      try {
        const row = getDatabase().prepare(
          `SELECT prediction_json, shap_json, anomaly_flags_json, model_version
           FROM ml_prediction_results WHERE task_id = ? ORDER BY computed_at DESC LIMIT 1`
        ).get(taskId) as { prediction_json: string; shap_json: string | null; anomaly_flags_json: string | null; model_version: string | null } | undefined;
        if (!row) {
          mlReasonCodes = ['ML_PREDICTION_RECORD_ABSENT'];
        } else if (!row.model_version || row.model_version !== eligibility.model.model_version) {
          mlReasonCodes = ['ML_PREDICTION_RECORD_ABSENT'];
        } else {
          mlPrediction = row;
          mlPredictionSource = 'stored_qualified_model';
        }
      } catch {
        mlReasonCodes = ['ML_PREDICTION_READ_FAILED'];
      }

      // A1 直连在合格模型缺少现成预测时会尝试一次本机推理。CDP 同样尝试，但用
      // predictEphemeral 避免覆盖任务基线预测；失败按 A1 分类为 not_used 或 fail-closed。
      if (!mlPrediction) {
        try {
          const output = await mlBridgeService.predictEphemeral({
            task_id: taskId,
            context_json: contextPackage as unknown as Record<string, unknown>,
          });
          if (!output.prediction_json) throw new Error('ML_OUTPUT_INVALID：缺少 prediction_json');
          let parsed: { source?: unknown };
          try { parsed = JSON.parse(output.prediction_json) as { source?: unknown }; }
          catch { throw new Error('ML_OUTPUT_INVALID：prediction_json 不是合法 JSON'); }
          if (parsed.source === 'formula') throw new Error('工艺当前没有可用训练模型，本次返回公式估算而非模型预测');
          mlPrediction = {
            prediction_json: output.prediction_json,
            shap_json: output.shap_json ?? null,
            anomaly_flags_json: output.anomaly_flags_json ?? null,
            model_version: output.model_version ?? null,
          };
          mlPredictionSource = 'current_qualified_model';
          mlReasonCodes = [];
        } catch (error) {
          const message = (error as Error).message || String(error);
          if (/^ML_OUTPUT_INVALID/.test(message)) throw error;
          if (isMlFeatureContractBlocked(error)) {
            throw new Error(`ML_FEATURE_SCHEMA_DRIFT：${message}`);
          }
          if (isMlPredictionAbstained(error)) {
            const abstainReasons = Array.isArray((error as { reasonCodes?: unknown }).reasonCodes)
              ? (error as { reasonCodes: unknown[] }).reasonCodes.filter((code): code is string => typeof code === 'string')
              : [];
            if (abstainReasons.includes('OUT_OF_DOMAIN') && !isFormalRecommendationAllowed(['OUT_OF_DOMAIN'])) {
              throw new Error(`OUT_OF_DOMAIN：${abstainReasons.join(', ')}`);
            }
            mlReasonCodes = [...new Set(['ML_UQ_ABSTAIN', ...abstainReasons])];
          } else {
            const isTimeout = /timeout|timed out|超时/i.test(message) || (error as Error).name === 'AbortError';
            mlReasonCodes = [isTimeout ? 'ML_PREDICT_TIMEOUT' : 'ML_PREDICT_UNAVAILABLE'];
          }
        }
      }
    }

    if (mlPrediction) {
      let predictions: unknown;
      let parsed: { predictions?: unknown; applicability_domain?: { level?: string } };
      try {
        parsed = JSON.parse(mlPrediction.prediction_json) as {
          predictions?: unknown;
          applicability_domain?: { level?: string };
        };
      } catch {
        throw new Error('ML_OUTPUT_INVALID：prediction_json 不是合法 JSON');
      }
      try {
        if (!Array.isArray(parsed.predictions)) throw new Error('ML_OUTPUT_INVALID：prediction_json.predictions 不是数组');
        if (parsed.applicability_domain?.level === 'OUT_OF_DOMAIN'
          && !isFormalRecommendationAllowed(['OUT_OF_DOMAIN'])) {
          throw new Error('OUT_OF_DOMAIN：当前工况超出已合格模型的应用域，生产模式不产出正式建议');
        }
        predictions = parsed.predictions;
      } catch (error) { throw error; }
      try {
        ruleResult = ruleEngineService.checkMLOutput(taskId, { predictions } as never, !previewOnly) as typeof ruleResult;
        mlStatus = 'passed';
        firstRuleStatus = ruleResult.passed ? 'passed' : 'violated';
      } catch (error) {
        throw new Error(`FIRST_RULE_EXECUTION_FAILED：${(error as Error).message}`);
      }
    }
    if (globalRuleViolations.length > 0) {
      ruleResult.violations = [...ruleResult.violations, ...globalRuleViolations];
      ruleResult.passed = ruleResult.passed && globalRulePassed;
      ruleResult.summary = `${ruleResult.violations.length}项违规`;
    }
    const decisionEvidence = {
      state: 'complete', source_mode: 'offline_import', ml_status: mlStatus,
      first_rule_status: firstRuleStatus,
      rule_status: globalRuleViolations.length > 0 ? 'violated' : 'passed',
      rule_violations: ruleResult.violations,
      missing_evidence: [], decision_allowed: true,
      reason_codes: [...new Set([...mlReasonCodes, ...(globalRuleViolations.length > 0 ? ['GLOBAL_CONSTRAINT_VIOLATION'] : [])])],
    };

    const requestId = `cdp-export-${crypto.randomUUID()}`;

    // CDP 预览和导出均按外发处理，不预取或传入本地知识，即使当前启用的是本地模型。
    const prepare = () => {
      // ── 第一步：脱敏 + 产品模板渲染（isLocalProvider 恒 false —— 导出就是要出网）──
      const prompt = renderOutboundPromptWithRag({
        taskId, task, taskDetail: taskDetail as never, isLocalProvider: false,
        contextPackage, activeTemplateId, activeVersion, modelType,
        mlPrediction, ruleResult,
      }, undefined);
      if (!prompt.ok) throw new Error(prompt.errorMessage);

      // ── 第二步：预算 + 剥离 + C5 出境门（与直连同一道门，不放行就不给导出）──────
      const systemTokens = estimateTokens([apiSystemPrefix, prompt.renderedPrompt.system_text].filter(Boolean).join('\n'));
      const promptTokens = estimateTokens(prompt.renderedPrompt.user_text);
      const contextBudget = inputTokenLimit - apiMaxTokens - systemTokens - promptTokens - 600;
      const ctx = buildOutboundContext({
        taskId, taskDetail: taskDetail as never, isLocalProvider: false,
        desensitizedPackage: prompt.desensitizedPackage,
        mlPrediction, ruleResult, contextBudget, requestId, operatorName,
      });
      if (!ctx.ok) {
        // 阻断原因原样上抛：界面要说得出"为什么导不出来"，而不是给一个空包。
        throw new Error(`外发内容未通过出境门（${ctx.reasonCode}）：${ctx.message}`);
      }

      // ── 第三步：组装最终 messages（含图谱 YAML 范式，与直连一致）──────────────
      const msgs = assembleOutboundMessages({
        taskId, task, taskDetail: taskDetail as never, isLocalProvider: false,
        renderedPrompt: prompt.renderedPrompt, contextJson: ctx.contextJson,
        analysisHints: ctx.analysisHints, mlBlock: ctx.mlBlock, resampleBlock: ctx.resampleBlock,
        localEvidenceBlock: ctx.localEvidenceBlock, systemPrefix: apiSystemPrefix,
        c5ResponseInstruction: ctx.c5ResponseInstruction,
      });

      const payload: Record<string, unknown> = {
        header: {
          magic: 'CDP1',
          version: CDP_VERSION,
          exported_at: new Date().toISOString(),
          exported_by: 'chemical-decision-system',
          // CDP 是带完整性校验的可携文件，不是加密容器；调用方必须如实提示。
          confidentiality: 'integrity_checked_not_encrypted',
          // 包里的正文已过与直连相同的脱敏 + 剥离 + C5 门。说明这一点是为了让网关
          // 与接收方都知道：这不是原始数据，别当真实量级推理。
          desensitized: true,
          outbound_pipeline: 'shared_with_direct_call',
        },
        task: {
          task_code: task.task_code,
          task_type: task.task_type,
          process_code: task.process_code,
          confidentiality_level: task.confidentiality_level,
        },
        // ── 网关要发的就是这个，原样发，不许自己拼 ────────────────────────────
        request: {
          messages: msgs.apiMessages,
          temperature: typeof providerConfig.temperature === 'number' ? providerConfig.temperature : 0.7,
          max_tokens: apiMaxTokens,
          // 网关按这个契约解析响应；与直连是同一份 C5 响应契约。
          response_contract: ctx.c5ResponseInstruction,
          graph_mode: msgs.graphModeEnabled,
        },
        // 导出时假定的 provider 形态：网关最终用哪个模型由网关配置决定，
        // 但包是按这套预算与模板构建的，必须可审计。
        assumptions: {
          provider_id: providerRow.id,
          model_type: modelType,
          input_token_limit: inputTokenLimit,
          context_budget: contextBudget,
          ml_prediction_source: mlPredictionSource,
          ml_status: mlStatus,
          first_rule_status: firstRuleStatus,
          ml_reason_codes: [...new Set(mlReasonCodes)],
          rule_check_passed: mlPrediction ? ruleResult.passed : null,
        },
        // 允许回写字段：仍然只给本任务已登记的字段码，网关不得凭空造字段。
        allowed_action_targets: this.buildAllowedActionTargets(taskDetail).filter(target =>
          ctx.c5Context?.allowed_evidence_field_codes.includes(fieldAliasForClassification(taskId, target.field_code))),
      };

      const projectedPayload = projectOutboundIdentityPayload(taskId, payload);
      const body = JSON.stringify(projectedPayload, null, 2);
      return { prompt, ctx, msgs, projectedPayload, body };
    };
    if (previewOnly) return withTransientOutboundPreview(() => {
      const { prompt, projectedPayload, body } = prepare();
      inspectAuthorizedOutboundBody(taskId, body, 'cdp');
      const fields = desensitizationService.previewFromPipelineRun(taskId);
      if (!fields) return null;
      let fidelity: CloudTaskPreview['fidelity'] = null;
      try { fidelity = desensitizationPipeline.computeFidelityScore(contextPackage, prompt.desensitizedPackage); }
      catch { /* 保真度为可选说明。 */ }
      return {
        ...fields, fidelity,
        prompt_text: JSON.stringify((projectedPayload.request as { messages: unknown[] }).messages, null, 2),
        template_name: activeTemplate.template_name || activeTemplate.template_code,
      };
    });
    const { ctx, msgs, projectedPayload, body } = prepare();
    const restorationSnapshot = captureOfflineRestorationSnapshot(taskId, body);
    const balanceProof=bindBalancePreview(ctx.contextJson,msgs.userContent,text=>projectOutboundIdentityPayload(taskId,text));
    const analysisProof=bindAnalysisPreview(ctx.contextJson,msgs.userContent,text=>projectOutboundIdentityPayload(taskId,text));
    await this.confirmExport(taskId, task.task_type, activeTemplateId ?? null, requestId, body, contextPackage, balanceProof, analysisProof);
    const utf8 = Buffer.from(body, 'utf-8');
    const checksum = crypto.createHash('sha256').update(utf8).digest();
    const combined = Buffer.concat([CDP_MAGIC, checksum, utf8]);

    // ── 别名反查表落本机，绝不出境 ──────────────────────────────────────────
    const record = () => {
      recordReviewedOutboundPermission(taskId, mayGrantPermission);
      consumeOutboundPrivacyBudget(1);
      this.persistExportContext(taskId, checksum.toString('hex'), msgs, operatorName, {
        allowed_evidence_field_codes: ctx.c5Context?.allowed_evidence_field_codes ?? [],
        evidence_refs: ctx.c5EvidenceRefs,
        canonical_hash: ctx.c5Context?.canonical_hash ?? null,
        decision_evidence: decisionEvidence,
        restoration_version: 1,
        restoration_snapshot: restorationSnapshot,
        process_binding: {
          local_process_code: task.process_code,
          exported_process_code: (projectedPayload.task as { process_code: string }).process_code,
        },
      });
      auditRepository.writeAuditLog({
        action_code: 'OUTBOUND_PREVIEW_CONFIRMED', action_target_type: 'analysis_task',
        action_target_id: taskId, operator_name: operatorName,
        detail_json: JSON.stringify({ request_id: requestId, call_stage: 'cdp', content_sha256: checksum.toString('hex') }),
      });
    };
    return { bytes: combined, record };
  }

  async previewTaskOutbound(taskId: number, operatorName: string): Promise<CloudTaskPreview | null> {
    const task = taskRepository.getTaskById(taskId);
    return task ? this.buildPayload(taskId, task, {}, operatorName, true) : null;
  }

  private async confirmExport(
    taskId: number,
    taskType: string,
    activeStrategyTemplateId: number | null,
    requestId: string,
    body: string,
    localContext: unknown,
    balanceProof?: BalanceWireProof,
    analysisProof?: AnalysisWireProof,
  ): Promise<void> {
    const policy = { taskType, activeStrategyTemplateId };
    let policyVersion = outboundPolicyVersion(policy);
    let coverage = inspectAuthorizedOutboundBody(taskId, body, 'cdp');
    if (!scanForTask(taskId, body).clean && getCanaryMode() === 'block') {
      throw new Error('CANARY_BLOCKED：离线导出命中敏感内容，已阻断');
    }
    const identityMappings = listOutboundIdentityMappings(taskId);
    const fieldMappings = outboundFieldMappings(taskId);
    const requestHash = outboundRequestSha256('cdp:export', {}, body);
    const approved = await requestOutboundPreviewApproval({
      task_id: taskId, call_stage: 'cdp', request_id: requestId,
      policy_version: policyVersion, content_sha256: outboundBodySha256(body), request_sha256: requestHash,
      destination_url: '离线 CDP 数据包', header_summary: [],
      ...(() => { const evidence=balancePreviewForWire(balanceProof,body,'cdp',coverage.length===0);
        return evidence ? {material_balance_evidence:evidence} : {}; })(),
      ...(() => { const evidence=analysisPreviewForWire(analysisProof,body,'cdp',coverage.length===0);
        return evidence ? {analysis_evidence:evidence} : {}; })(),
      local_context_json: JSON.stringify(localContext), outbound_body: body,
      identity_mappings: identityMappings, field_mappings: fieldMappings,
      new_identity_mapping_indexes: [], new_field_mapping_indexes: [], binding_reason: 'initial',
      previously_confirmed: false, can_send: coverage.length === 0, coverage_issues: coverage,
    }, {
      onRefresh: () => {
        policyVersion = outboundPolicyVersion(policy);
        coverage = inspectAuthorizedOutboundBody(taskId, body, 'cdp');
        const canSend = coverage.length === 0;
        const balanceEv = balancePreviewForWire(balanceProof, body, 'cdp', canSend);
        const analysisEv = analysisPreviewForWire(analysisProof, body, 'cdp', canSend);
        return {
          policy_version: policyVersion,
          can_send: canSend,
          coverage_issues: coverage,
          ...(balanceEv ? { material_balance_evidence: balanceEv } : {}),
          ...(analysisEv ? { analysis_evidence: analysisEv } : {}),
        };
      },
    });
    if (!matchesOutboundRequestApproval(requestHash, approved)) {
      throw new Error(coverage.length ? 'OUTBOUND_POLICY_COVERAGE_BLOCKED：离线导出缺少有效脱敏策略'
        : 'OUTBOUND_PREVIEW_NOT_CONFIRMED：操作者未确认离线数据包');
    }
    if (outboundPolicyVersion(policy) !== policyVersion ||
      semanticSha256Hex('outbound.cdp.fields', outboundFieldMappings(taskId)) !== semanticSha256Hex('outbound.cdp.fields', fieldMappings) ||
      semanticSha256Hex('outbound.cdp.identities', listOutboundIdentityMappings(taskId)) !== semanticSha256Hex('outbound.cdp.identities', identityMappings) ||
      inspectAuthorizedOutboundBody(taskId, body, 'cdp').length ||
      (!scanForTask(taskId, body).clean && getCanaryMode() === 'block')) {
      throw new Error('预览期间外发策略已变化，已阻断导出，请重新预览');
    }
  }

  /** 允许回写字段：沿用旧实现的口径（本任务已登记的字段码 + 单位），去重保序。 */
  private buildAllowedActionTargets(detail: any): Array<{ field_code: string; unit: string | null }> {
    const targets = [
      ...(detail.process_metric_values || []),
      ...(detail.raw_material_metrics || []),
      ...(detail.product_result_values || []),
    ] as Array<{ field_code?: string; unit?: string | null }>;
    return [...new Map(targets
      .filter(item => typeof item.field_code === 'string' && item.field_code.length > 0)
      .map(item => [item.field_code!, { field_code: item.field_code!, unit: item.unit || null }]))
      .values()];
  }

  /**
   * 把图谱别名反查表存到本机，供导入回包时还原。
   *
   * ⚠ 这张表是**解密钥匙**：出境的是 `Node_8F2A1B3C` 这样的别名，钥匙必须留在本机。
   * 任何"把它一起打进 .cdp 方便网关还原"的想法都是在拆掉物理隔离的意义。
   */
  private persistExportContext(
    taskId: number,
    manifestSha256: string,
    msgs: { graphModeEnabled: boolean; graphObfCtx: { exportAliasMap?: () => Record<string, unknown> } | null },
    operatorName: string,
    c5Context: {
      allowed_evidence_field_codes: string[];
      evidence_refs: unknown[];
      canonical_hash: string | null;
      decision_evidence: Record<string, unknown>;
      restoration_version: 1;
      restoration_snapshot: OfflineRestorationSnapshot;
      process_binding: { local_process_code: string; exported_process_code: string };
    },
  ): void {
    const { getDatabase } = require('../main/database') as typeof import('../main/database');
    let aliasMapJson: string | null = null;
    try {
      if (msgs.graphModeEnabled && msgs.graphObfCtx && typeof msgs.graphObfCtx.exportAliasMap === 'function') {
        aliasMapJson = JSON.stringify(msgs.graphObfCtx.exportAliasMap());
      }
    } catch { /* 别名表导出失败不阻断导出：回包还原时会按"无映射"如实报错，不会静默错还原 */ }
    getDatabase().prepare(
      `INSERT OR REPLACE INTO cdp_export_contexts
         (task_id, input_manifest_sha256, graph_mode, alias_map_json, c5_context_json, exported_by)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(taskId, manifestSha256, msgs.graphModeEnabled ? 1 : 0, aliasMapJson, JSON.stringify(c5Context), operatorName);
  }

  /** 导出到指定完整路径（含文件名），供 showSaveDialog 使用 */
  async exportTaskToPath(taskId: number, filePath: string, options: ExportOptions, operatorName = '未知', requestOutboundReview = false): Promise<{ filePath: string; fileHash: string }> {
    if (!filePath || !path.isAbsolute(filePath)) throw new Error('导出路径必须是绝对路径');
    const normalized = path.normalize(filePath);
    if (path.normalize(filePath).split(path.sep).includes('..')) throw new Error('导出路径包含非法字符');
    const task = taskRepository.getTaskById(taskId);
    if (!task) throw new Error('任务不存在');
    const prepared = await this.buildPayload(taskId, task, options, operatorName, false, requestOutboundReview);
    return this.writeAuthorizedFile(taskId, normalized, prepared);
  }

  /** 兼容旧调用：导出到目录（自动生成文件名） */
  async exportTask(taskId: number, exportDir: string, options: { includeMetrics?: boolean; includeStageResults?: boolean; includeProductResults?: boolean; includeStrategyJson?: boolean }, operatorName = '未知'): Promise<{ filePath: string; fileHash: string }> {
    const task = taskRepository.getTaskById(taskId);
    if (!task) throw new Error('任务不存在');
    const prepared = await this.buildPayload(taskId, task, options, operatorName);
    const checksum = prepared.bytes.subarray(4, 36);
    const fileHash = checksum.toString('hex').substring(0, 16);
    const safeName = task.task_code.replace(/[^A-Za-z0-9_-]/g, '_');
    const fileName = `${safeName}_${fileHash}.cdp`;
    const filePath = path.join(exportDir, fileName);
    return this.writeAuthorizedFile(taskId, filePath, prepared);
  }

  private writeAuthorizedFile(taskId: number, filePath: string, prepared: PreparedCdpExport): { filePath: string; fileHash: string } {
    const { getDatabase } = require('../main/database') as typeof import('../main/database');
    // 台账与出境上下文、网关回包共用完整指纹；16 位短码仅供文件名和界面显示。
    const manifestSha256 = prepared.bytes.subarray(4, 36).toString('hex');
    getDatabase().transaction(() => {
      prepared.record();
      taskRepository.saveExportLog(taskId, filePath, manifestSha256);
      fs.writeFileSync(filePath, prepared.bytes);
    })();
    return { filePath, fileHash: manifestSha256.slice(0, 16) };
  }

  /**
   * parseAndVerify — 解析并校验 CDP 文件，返回 payload 供调用方使用。
   *
   * 安全修复（审计报告 #10）：
   *   原方法名 importTask + 返回 {taskId: 0} 会误导调用方认为已"导入"任务（taskId=0 ≠ 已创建）。
   *   现在明确语义：此方法只做"解析+校验"，不写入 DB，不创建任务。
   *   返回字段 status='parsed' 表明这是预览/验证步骤，不是导入完成步骤。
   *   真正的任务创建由调用方（IPC task:receiveOfflineResult）决定是否进行。
   */
  importTask(filePath: string): {
    taskId: 0;
    payload: Record<string, unknown>;
    status: 'parsed';
    warning: string;
  } {
    const buffer = fs.readFileSync(filePath);

    if (buffer.length < 36) throw new Error('文件损坏：长度不足');
    const magic = buffer.subarray(0, 4);
    if (!magic.equals(CDP_MAGIC)) throw new Error('文件格式不正确：不是有效的 .cdp 文件');

    const storedChecksum = buffer.subarray(4, 36);
    const payloadBuffer = buffer.subarray(36);
    const computedChecksum = crypto.createHash('sha256').update(payloadBuffer).digest();
    if (!storedChecksum.equals(computedChecksum)) throw new Error('校验失败：文件可能已损坏或篡改');

    const payload = JSON.parse(payloadBuffer.toString('utf-8')) as Record<string, unknown>;
    const header = payload.header as Record<string, unknown> | undefined;
    if (!header || header.magic !== 'CDP1') throw new Error('文件头不正确');

    return {
      taskId: 0,                      // 0 表示"尚未写入 DB"，不是真实任务 ID
      payload,
      status: 'parsed',               // 语义明确：仅解析/校验，未导入
      warning: 'CDP 文件已通过校验，但尚未写入数据库。请调用 task:receiveOfflineResult 完成实际导入。',
    };
  }

  verifyFile(filePath: string): { valid: boolean; header?: Record<string, unknown>; hash?: string } {
    try {
      const result = this.importTask(filePath);
      return {
        valid: true,
        header: result.payload.header as Record<string, unknown>,
        // 仅供界面展示的短指纹，**不是**完整性凭据——文件完整性已由第 154 行的字节级
        // checksum 判定，那一步不通过时 importTask 早就抛错了，走不到这里。
        hash: semanticSha256Hex('cdp.verify-display-fingerprint', result.payload).substring(0, 16),
      };
    } catch {
      return { valid: false };
    }
  }
}

export const cdpExportService = new CdpExportService();
