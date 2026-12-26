import { bindAnalysisPreview, analysisPreviewForWire, type AnalysisWireProof } from './outbound/analysis-preview-evidence';
import { makeLogger } from '../main/logger';
const log = makeLogger('Svc/ExtModel');
import { captureTaskReferenceOrigin, prepareTaskReferenceAttempt,
  type TaskReferenceGuard, type TaskReferenceOrigin } from './outbound/task-local-reference';
import { DecisionResultBinding } from './decision-result-binding';
import { checkLocalEndpoint, localEndpointRejectedMessage } from './local-endpoint-policy';
import { TaskType, CallStatus, AuditActionCode, TaskStatus, RecommendationType, GoalType, ActionTargetType, ActionDirection, PriorityLevel, RiskLevel, ConfidenceLevel, ExpertDecisionStatus } from '../shared/enums';
import { semanticHashRef, semanticSha256Hex } from '../shared/contracts/canonical-hash';
import { promptTemplateRepository } from '../repositories/prompt-template-repository';
import { isSandboxActive } from '../main/sandbox-mode';
import { resolveLocalOnlyLock, requiresLoopbackOnly, isLiteralLoopback } from './routing-lock';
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
import { admitRestoredCandidates, assertWritableNow, type SecondRuleDecision, type RestoredAdmission } from './outbound/restored-recommendation-admission';
export { admitRestoredCandidates } from './outbound/restored-recommendation-admission';

import { ruleEngineService } from './rule-engine-service';
import { mlBridgeService, isMlFeatureContractBlocked, isMlLoadedModelMismatch, isMlPredictionAbstained, describeMlAbstain } from './ml-bridge-service';
import { resolveActiveQualifiedModel, resolveProductionEligibleModel } from './ml-model-eligibility';
import { mlEngineOrchestrator } from './ml-engine-orchestrator';

import { isFormalRecommendationAllowed, isProductionMode } from './runtime-mode-service';
import { v4 as uuidv4 } from 'uuid';
import { bindBalancePreview, balancePreviewForWire, type BalanceWireProof } from './outbound/balance-preview-evidence';
import { scrubMessagesForOutbound, scrubOutboundText } from './outbound/outbound-scrub';
import { buildInputContext, buildKnowledgeContext, buildAnalysisOptions, buildSecurityContext, buildAnalysisHints, buildResamplingSuggestions, buildMLContextBlock, fetchRagBlocks } from './outbound/context-builders';
import { buildOutboundEnvelope, OutboundSessionBudget, type EnvelopeResult } from './outbound/context-envelope';
import { processOutboundCompletion } from './outbound/outbound-completion-processor';
import { currentModelCallSignal, runWatchedModelCall } from './calling-model-watchdog';
import { graphRecommendationPhysics } from './outbound/graph-recommendation-physics';
import { renderOutboundPrompt, buildOutboundContext, assembleOutboundMessages } from './outbound/outbound-request-builder';
import { listOutboundIdentityMappings, restoreOutboundIdentityPayload } from './outbound/outbound-identity-projection';
import { assertScaleupDeductionLicense, SCALEUP_DEDUCTION_LICENSE_REASON } from './outbound/scaleup-deduction-license-guard';
import { refreshScaleupMlPrior } from './scaleup-deduction-outbound';
import { analysisEnrichmentService } from './analysis-enrichment-service';
import { inspectAuthorizedOutboundBody, prepareAuthorizedOutboundEnvelope, readOutboundPrivacyBudget, recordReviewedOutboundPermission } from './outbound/authorized-outbound-envelope';
import { outboundFieldMappings, outboundPolicyVersion } from './outbound/preview-context';
import {
  OutboundPreviewRejectedError,
  matchesOutboundRequestApproval,
  outboundBodySha256,
  outboundRequestSha256,
  requestOutboundPreviewApproval,
  type OutboundPreviewIdentityMapping,
} from '../main/outbound-preview-approval';
import {
  planOutboundPreviewBinding,
  recordOutboundPreviewBinding,
  type OutboundPreviewApprovalScope,
  type OutboundPreviewBindingCandidate,
} from './outbound/outbound-preview-binding';
import { MAX_RESPONSE_BYTES, MAX_OUTBOUND_REQUEST_BYTES, loadRetryConfig, isRetryableHttpStatus, executeHttpAttempt, estimateTokens, pruneContextForTokenBudget, compactObject, extractExternalOnly, extractCoreOnly, sleep, TransportDiagnostic } from './outbound/http-transport';
import { diagnoseEmptyCompletion, isBudgetExhausted } from './outbound/completion-diagnosis';
import { isProviderOnlineUsable, isReasoningModel } from './model-config-service';
import { completionAuditDetail, retryTruncatedCompletion } from './outbound/truncated-completion';
import { buildProviderHeaders, buildProviderRequestBody } from './outbound/provider-protocol';
import { applyLlmOutputPolicy, markAiHypothesis } from './llm-output-policy-service';
import { getDatabase } from '../main/database';
import { contextRetrievalService } from './context-retrieval-service';
import {
  buildC5OutboundContext,
  validateC5FinalOutboundBody,
  validateC5StructuredResponse,
  type C5EvidenceReference,
  type C5OutboundContextResult,
} from './outbound/c5-outbound-gate';

interface OutboundPreviewSession {
  taskId: number;
  requestId: string;
  operatorName: string;
  localContextJson: string;
  activeStrategyTemplateId: number | null;
  taskType: string;
  mayGrantPermission: boolean;
  approvedScopes: OutboundPreviewApprovalScope[];
  /** V6.8 Z1 ⑬：本次外发台账单号；首个云端 HTTP 真正发出时据此把台账推进为 sent。 */
  approvalUuid?: string | null;
  balanceProof?: BalanceWireProof;
  /** 仅主进程内本次调用的校验器；不含笔记正文，不作为预览参数传递。 */
  localReference?: { guard: TaskReferenceGuard; graph: boolean };
  analysisProof?: AnalysisWireProof;
}

function wasOutboundPreviewConfirmed(taskId: number, contentHash: string, requestHash: string, policyVersion: string): boolean {
  for (const row of auditRepository.listAuditLogsByTask(taskId)) {
    if (row.action_code !== AuditActionCode.OUTBOUND_PREVIEW_CONFIRMED || !row.detail_json) continue;
    try {
      const detail = JSON.parse(row.detail_json) as {
        content_sha256?: unknown; request_sha256?: unknown; policy_version?: unknown;
      };
      if (detail.content_sha256 === contentHash && detail.request_sha256 === requestHash
        && detail.policy_version === policyVersion) return true;
    } catch { /* Ignore unrelated or legacy audit details. */ }
  }
  return false;
}

function createOutboundPreviewSession(
  taskId: number,
  requestId: string,
  operatorName: string,
  taskType: string,
  activeStrategyTemplateId: number | undefined,
  contextPackage: unknown,
  mayGrantPermission = false,
): OutboundPreviewSession {
  let localContextJson: string;
  try { localContextJson = JSON.stringify(contextPackage, null, 2); }
  catch { throw new OutboundPreviewRejectedError('本地上下文无法安全生成预览，已阻断发送'); }
  if (typeof localContextJson !== 'string') throw new OutboundPreviewRejectedError('本地上下文无法安全生成预览，已阻断发送');
  return {
    taskId,
    requestId,
    operatorName,
    localContextJson,
    activeStrategyTemplateId: activeStrategyTemplateId ?? null,
    taskType,
    mayGrantPermission,
    approvedScopes: [],
  };
}

function safeOutboundDestination(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    url.username = '';
    url.password = '';
    for (const key of [...url.searchParams.keys()]) {
      url.searchParams.set(key, /key|token|secret|auth|password/i.test(key) ? '[hidden]' : '[value hidden]');
    }
    url.hash = '';
    return url.toString();
  } catch { return endpoint.replace(/(https?:\/\/)[^/@]+@/i, '$1[credentials]@'); }
}

/** Every cloud HTTP attempt is identity-scanned and preview-approved after body serialization. */
async function executeGuardedOutboundAttempt(
  taskId: number,
  isLocalProvider: boolean,
  previewSession: OutboundPreviewSession | null,
  callStage: string,
  ...args: Parameters<typeof executeHttpAttempt>
): ReturnType<typeof executeHttpAttempt> {
  const signal = currentModelCallSignal(taskId);
  signal?.throwIfAborted();
  const reference = previewSession?.localReference;
  if (reference && (!isLocalProvider || previewSession?.taskId !== taskId)) {
    throw new OutboundPreviewRejectedError('本机参考不可转发，请重新发起分析。');
  }
  if (isLocalProvider) {
    // RV-1 纵深：本地路径明文发送，每次发请求前再确认目的地在本机或内网（入口处已校验一次）
    const endpointVerdict = checkLocalEndpoint(args[0]);
    if (!endpointVerdict.ok) throw new OutboundPreviewRejectedError(localEndpointRejectedMessage(endpointVerdict));
  }
  if (!isLocalProvider) {
    const body = args[2];
    if (!previewSession || previewSession.taskId !== taskId) {
      throw new OutboundPreviewRejectedError('完整外发预览会话不可用，已阻断发送');
    }
    const contentHash = outboundBodySha256(body);
    const requestHash = outboundRequestSha256(args[0], args[1], body);
    let policyVersion = outboundPolicyVersion(previewSession);
    let coverageIssues = inspectAuthorizedOutboundBody(taskId, body, 'direct');
    const identityMappings = listOutboundIdentityMappings(taskId);
    const fieldMappings = outboundFieldMappings(taskId);
    const candidate: OutboundPreviewBindingCandidate = {
      destination_sha256: semanticHashRef('outbound.destination', args[0]),
      policy_version: policyVersion,
      request_sha256: requestHash,
      identity_mapping_keys: identityMappings.map(mapping => semanticHashRef('outbound.preview.identity', mapping)),
      field_mapping_keys: fieldMappings.map(mapping => semanticHashRef('outbound.preview.field', mapping)),
    };
    const bindingPlan = planOutboundPreviewBinding(previewSession.approvedScopes, candidate);
    if (bindingPlan.mode === 'blocked') {
      throw new OutboundPreviewRejectedError('外发策略在本次分析中途变化，已阻断发送；请重新预览');
    }
    if (bindingPlan.mode === 'auto_bind' && coverageIssues.length === 0) {
      auditRepository.writeAuditLog({
        action_code: AuditActionCode.OUTBOUND_PREVIEW_AUTO_BOUND,
        action_target_type: 'analysis_task',
        action_target_id: taskId,
        operator_name: previewSession.operatorName,
        detail_json: JSON.stringify({
          request_id: previewSession.requestId,
          call_stage: callStage,
          request_sha256: requestHash,
          content_sha256: contentHash,
          destination_sha256: candidate.destination_sha256,
          policy_version: policyVersion,
          confirmation_request_sha256: bindingPlan.confirmation_request_sha256,
        }),
      });
    } else {
      const preview = await requestOutboundPreviewApproval({
        task_id: taskId,
        call_stage: callStage,
        request_id: previewSession.requestId,
        policy_version: policyVersion,
        content_sha256: contentHash,
        request_sha256: requestHash,
        destination_url: safeOutboundDestination(args[0]),
        header_summary: Object.entries(args[1]).map(([name, value]) => ({
          name,
          value: /authorization|api[-_]?key|token|secret/i.test(name) ? '••••••（凭据已隐藏）' : value,
        })),
        ...(() => { const evidence=balancePreviewForWire(previewSession.balanceProof,body,'direct',coverageIssues.length===0);
          return evidence ? {material_balance_evidence:evidence} : {}; })(),
        ...(() => { const evidence=analysisPreviewForWire(previewSession.analysisProof,body,'direct',coverageIssues.length===0);
          return evidence ? {analysis_evidence:evidence} : {}; })(),
        local_context_json: previewSession.localContextJson,
        outbound_body: (() => {
          try { return JSON.stringify(JSON.parse(body), null, 2); }
          catch { return body; }
        })(),
        identity_mappings: identityMappings,
        field_mappings: fieldMappings,
        new_identity_mapping_indexes: bindingPlan.new_identity_mapping_indexes,
        new_field_mapping_indexes: bindingPlan.new_field_mapping_indexes,
        binding_reason: bindingPlan.reason === 'initial' || bindingPlan.reason === 'new_destination'
          || bindingPlan.reason === 'new_aliases' ? bindingPlan.reason : null,
        previously_confirmed: coverageIssues.length === 0
          && wasOutboundPreviewConfirmed(taskId, contentHash, requestHash, policyVersion),
        can_send: coverageIssues.length === 0,
        coverage_issues: coverageIssues,
        excluded_unscoped_experience_count: require('../repositories/rule-repository').ruleRepository.countUnscopedManualExperiences({ enabled: true }),
      }, {
        onRefresh: () => {
          policyVersion = outboundPolicyVersion(previewSession);
          candidate.policy_version = policyVersion;
          coverageIssues = inspectAuthorizedOutboundBody(taskId, body, 'direct');
          const canSend = coverageIssues.length === 0;
          const balanceEv = balancePreviewForWire(previewSession.balanceProof, body, 'direct', canSend);
          const analysisEv = analysisPreviewForWire(previewSession.analysisProof, body, 'direct', canSend);
          return {
            policy_version: policyVersion,
            can_send: canSend,
            coverage_issues: coverageIssues,
            ...(balanceEv ? { material_balance_evidence: balanceEv } : {}),
            ...(analysisEv ? { analysis_evidence: analysisEv } : {}),
          };
        },
      });
      signal?.throwIfAborted();
      if (!matchesOutboundRequestApproval(requestHash, preview)) {
        // 原因码进消息：失败弹窗按码给排查指引（_blockReasonGuidance）。覆盖闸拦下时点名字段与处理岗位，
        // 否则一律落回「查 ML / 查 API Key」的通用话术——Z1 装机时就是这样把人往错处带。
        if (coverageIssues.length > 0) {
          throw new OutboundPreviewRejectedError('OUTBOUND_POLICY_COVERAGE_BLOCKED：外发策略未覆盖，未发送请求。'
            + coverageIssues.map(issue => `${issue.field_name}［${issue.field_code}］：${issue.reason}`).join('；'));
        }
        throw new OutboundPreviewRejectedError('OUTBOUND_PREVIEW_NOT_CONFIRMED：操作者取消或未确认本次完整外发内容，未发送请求');
      }
      // Recheck identity, coverage, alias snapshots and fingerprints after the operator reviews the preview.
      const reviewedCoverageIssues = inspectAuthorizedOutboundBody(taskId, body, 'direct');
      const reviewedIdentityKeys = listOutboundIdentityMappings(taskId)
        .map(mapping => semanticHashRef('outbound.preview.identity', mapping));
      const reviewedFieldKeys = outboundFieldMappings(taskId)
        .map(mapping => semanticHashRef('outbound.preview.field', mapping));
      if (outboundPolicyVersion(previewSession) !== policyVersion
        || outboundBodySha256(body) !== contentHash
        || outboundRequestSha256(args[0], args[1], body) !== requestHash
        || reviewedCoverageIssues.length > 0
        || JSON.stringify(reviewedIdentityKeys) !== JSON.stringify(candidate.identity_mapping_keys)
        || JSON.stringify(reviewedFieldKeys) !== JSON.stringify(candidate.field_mapping_keys)) {
        throw new OutboundPreviewRejectedError('预览期间外发策略或内容已变化，已阻断发送；请重新预览');
      }
      auditRepository.writeAuditLog({
        action_code: AuditActionCode.OUTBOUND_PREVIEW_CONFIRMED,
        action_target_type: 'analysis_task',
        action_target_id: taskId,
        operator_name: previewSession.operatorName,
        detail_json: JSON.stringify({
          request_id: previewSession.requestId,
          call_stage: callStage,
          content_sha256: contentHash,
          request_sha256: requestHash,
          policy_version: policyVersion,
        }),
      });
      recordOutboundPreviewBinding(previewSession.approvedScopes, candidate);
    }
    recordReviewedOutboundPermission(taskId, previewSession.mayGrantPermission);
    previewSession.mayGrantPermission = false;
    // V6.8 Z1 ⑬：只有到达云端请求出口才推进外发台账。
    if (previewSession.approvalUuid) {
      const { outboundSecurityRepository } = require('../repositories/outbound-security-repository') as
        typeof import('../repositories/outbound-security-repository');
      outboundSecurityRepository.markSent(previewSession.approvalUuid);
    }
  }
  // 所有轮次（包括重试、诊断和工具回合）在实际请求前用主库复核；不依赖先前 UI 或模型名单。
  const loopbackOnly = isLocalProvider && requiresLoopbackOnly(getDatabase(), taskId);
  if (loopbackOnly && !isLiteralLoopback(args[0])) {
    throw new OutboundPreviewRejectedError('ROUTING_LOCAL_ONLY：无可外发字段，不能发送至内网或其他主机');
  }
  // 五个入口都经过这里；不回写 apiMessages/apiBody，每次调用按当前许可构造一次性副本。
  const local = reference && prepareTaskReferenceAttempt(
    reference.guard, callStage, args[0], args[1], args[2], reference.graph);
  return executeHttpAttempt(args[0], args[1], local?.body ?? args[2], args[3], args[4], taskId, loopbackOnly || !!reference)
    .then(result => local ? local.filter(result) : result, error => {
      if (local) throw new OutboundPreviewRejectedError('本机模型调用中止，请重试。');
      throw error;
    });
}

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
  transport_diagnostic?: TransportDiagnostic;
  attempt_count?: number;
  /** F 多模型：本次落库的建议条数（callMultiModel 聚合判据用） */
  recommendation_count?: number;
  /** V5.7 M5：本次结果是否具备进入专家决策的完整证据。 */
  decision_evidence?: DecisionEvidenceStatus;
}

export type VerificationState = 'complete' | 'degraded' | 'blocked';

export interface DecisionEvidenceStatus {
  state: VerificationState;
  source_mode: 'online_local' | 'online_cloud' | 'hybrid' | 'offline_import';
  /**
   * V6.7 J68 新增 `abstained`：**模型跑了、证据不足主动拒答**。
   * 此前它被记成 `failed`（更早还出现过 `unavailable`），于是审计里"模型拒答"与
   * "模型算错了 / 服务挂了"长得一模一样——看的人只能往 API Key、网络那边排查。
   */
  ml_status: 'passed' | 'failed' | 'skipped' | 'unavailable' | 'abstained' | 'not_used';
  /** ML 的第一道预测输出规则只在有合格 ML 结果时适用。 */
  first_rule_status: 'passed' | 'violated' | 'failed' | 'skipped' | 'not_applicable';
  rule_status: 'passed' | 'violated' | 'failed' | 'skipped';
  /** 输入侧第一道/全局规则命中项；违规可进入分析结果，不等于外发许可或建议值安全结论。 */
  rule_violations: Array<{ field_code: string; violation_level: string; rule_description: string; actual_value: number | null; limit_value: number | null }>;
  verifier_status: 'passed' | 'failed' | 'skipped';
  missing_evidence: string[];
  decision_allowed: boolean;
  reason_codes: string[];
}

/**
 * ML 预测失败的三种处置——判错一种，界面就把人引向完全无关的地方。
 *
 *  · 特征契约漂移（V6.1 M9）：模型工件与当前平台的特征口径不同，重试多少次都只会算出错值，
 *    出路是重训或回滚模型，不是重启服务；
 *  · 拒答（V6.7 J52）：模型跑了、证据不足不敢答，与大模型配置/API Key/网络毫无关系。
 *    `MlPredictionAbstainedError` 自带的命中率、缺失列名与待补证据由 `describeMlAbstain` 摊开；
 *    **V6.7 J68：`ml_status` 记 `abstained`**——此前记 `failed`（"模型算错了"）、
 *    更早还出现过 `unavailable`（"服务挂了"），两者都把一次**正确的保守行为**写成了故障，
 *    审计里因此分不出"模型拒答"与"模型坏了"；
 *  · **拒答里带 `OUT_OF_DOMAIN`** 时另有一层含义：这正是 A-01 的 L1 禁令要管的情形
 *    （生产模式下超出应用域不得产出正式建议）。此前那条禁令挂在"解析 prediction_json 后看
 *    applicability_domain"的分支上，而侧车判超域时是**直接抛拒答**、根本走不到那里 ⇒
 *    `PRODUCTION_OOD_RECOMMENDATION_BLOCKED` 从写下那天起一条都没落过。见 J68。
 *  · 其余才是真的不可用/超时。
 */
function classifyMlFailure(mlErr: unknown): {
  reasonCode: string; message: string;
  mlStatus: DecisionEvidenceStatus['ml_status']; missingEvidence: string[];
  /** 拒答自带的原因码（只有拒答分支有值）。 */
  abstainReasonCodes?: string[];
  /** 拒答原因里含 OUT_OF_DOMAIN —— 触发 A-01 L1 禁令的那一路。 */
  outOfDomain?: boolean;
} {
  const msg = (mlErr as Error).message || '未知 ML 异常';
  const isTimeout = /timeout|timed out|超时/i.test(msg) || (mlErr as Error).name === 'AbortError';
  if (isMlLoadedModelMismatch(mlErr)) {
    return {
      reasonCode: 'ML_LOADED_MODEL_MISMATCH',
      message: `侧车无法加载已上岗版本的模型，本次不使用本地模型并继续规则和大模型分析：${msg}`,
      mlStatus: 'not_used',
      missingEvidence: [],
    };
  }
  if (isMlFeatureContractBlocked(mlErr)) {
    return {
      reasonCode: 'ML_FEATURE_SCHEMA_DRIFT',
      message: `ML 特征契约与模型工件不一致，本次不使用该模型并继续规则和大模型分析；管理员需重训或回滚模型：${msg}`,
      mlStatus: 'not_used',
      missingEvidence: [],
    };
  }
  const evidence = ['ml_prediction', 'first_rule_check', 'global_rule_check'];
  if (isMlPredictionAbstained(mlErr)) {
    const reasons = Array.isArray((mlErr as { reasonCodes?: unknown }).reasonCodes)
      ? ((mlErr as { reasonCodes: unknown[] }).reasonCodes).map(String)
      : [];
    return {
      reasonCode: 'ML_UQ_ABSTAIN',
      message: `${msg}${describeMlAbstain(mlErr)}`,
      mlStatus: 'abstained',
      missingEvidence: evidence,
      abstainReasonCodes: reasons,
      outOfDomain: reasons.includes('OUT_OF_DOMAIN'),
    };
  }
  return {
    reasonCode: isTimeout ? 'ML_PREDICT_TIMEOUT' : 'ML_PREDICT_UNAVAILABLE',
    message: `ML 预测不可用：${msg}`,
    mlStatus: 'unavailable',
    missingEvidence: evidence,
  };
}

/**
 * F 真·多模型主流程：单次调用的可选参数。全部可选、默认 undefined →
 * 单发路径字节级不变；仅 callMultiModel 在并行分发时逐 provider 传入。
 */
export interface MultiCallOptions {
  /** 经主进程入队鉴权后，允许在完整出境确认时首次登记任务授权。 */
  requestOutboundReview?: boolean;
  /** 绑定指定 provider（跳过 GD-3 编排器"选一个"；local/cloud 门禁仍按 provider_type 决定） */
  forceProviderId?: string;
  /** 抑制结尾的成功/失败状态机推进（交 callMultiModel 跑完全部模型后统一收尾） */
  suppressFinalTransition?: boolean;
  /** 给本次落库的建议打来源模型标签（决策中心分组展示用） */
  recommendationTag?: { source_provider_id?: string; source_model_name?: string };
  /** 多模型编排专用：延迟响应产物，直到聚合 CAS 与调度审计可同事务提交。 */
  persistenceStage?: ModelResponsePersistenceStage;
}

export interface ModelResponsePersistenceUnit {
  outcome: 'succeeded' | 'failed' | 'cancelled';
  persistArtifacts: () => void;
  persistCallMetadata: () => void;
  persistBusinessAudit: () => void;
}

export interface ModelResponsePersistenceStage {
  units: ModelResponsePersistenceUnit[];
}

export function commitModelResponseAtomically(params: {
  taskId: number;
  operatorName: string;
  suppressFinalTransition: boolean;
  unit: ModelResponsePersistenceUnit;
}): { artifactsApplied: boolean } {
  const commit = getDatabase().transaction(() => {
    let artifactsApplied = true;
    if (!params.suppressFinalTransition) {
      const terminal = taskStateMachine.finalizeModelCall(params.taskId, params.unit.outcome, params.operatorName);
      artifactsApplied = terminal.changed;
    }
    if (artifactsApplied) params.unit.persistArtifacts();
    params.unit.persistCallMetadata();
    if (artifactsApplied) params.unit.persistBusinessAudit();
    return { artifactsApplied };
  });
  return commit();
}

export function commitStagedModelResponsesAtomically(params: {
  taskId: number;
  outcome: 'succeeded' | 'failed' | 'cancelled';
  operatorName: string;
  stage: ModelResponsePersistenceStage;
  persistAggregate: () => void;
}): { artifactsApplied: boolean } {
  const commit = getDatabase().transaction(() => {
    const terminal = taskStateMachine.finalizeModelCall(params.taskId, params.outcome, params.operatorName);
    if (terminal.changed) {
      for (const unit of params.stage.units) {
        unit.persistArtifacts();
        unit.persistCallMetadata();
        unit.persistBusinessAudit();
      }
      params.persistAggregate();
    } else {
      // 幂等重放不重复建议/快照/调度审计，但本次真实外部调用的审计元数据仍需收尾。
      for (const unit of params.stage.units) unit.persistCallMetadata();
    }
    return { artifactsApplied: terminal.changed };
  });
  return commit();
}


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

/**
 * C5 派生上下文身份：以裁剪后的包本身为语义载荷（不是某串序列化字节），走 canonicalJson
 * 规范化——键序由规范化决定，不受字面量书写顺序影响。
 *
 * 返回的是**裸 64 位十六进制**而非完整语义引用：C5 证据引用契约的 `sha256` 由
 * `isSha256()` 校验，不匹配就**静默丢弃**这条派生上下文证据（不报错、不降级）。
 * 域分隔仍保留在哈希预映射里，只是不出现在这个字段的取值形态上。
 */
function c5DerivedContextSha256(payload: unknown): string {
  return semanticSha256Hex('outbound.c5-derived-context', payload);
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

  async callExternalModel(taskId: number, operatorName: string, opts?: MultiCallOptions,
    origin = captureTaskReferenceOrigin(taskId, opts?.forceProviderId ? [opts.forceProviderId] : undefined)): Promise<ModelCallResult> {
    return runWatchedModelCall(taskId, () => this.runExternalModelCall(taskId, operatorName, opts, origin));
  }

  private async runExternalModelCall(taskId: number, operatorName: string, opts: MultiCallOptions | undefined,
    origin: TaskReferenceOrigin | null): Promise<ModelCallResult> {
    const signal = currentModelCallSignal(taskId);
    const startTime = Date.now();
    const requestId = uuidv4();
    // F 多模型：本次落库的建议条数（成功路径累加；供 callMultiModel 聚合）
    let _recCountThisCall = 0;
    let analysisSnapshotScheduled = false;
    let completionEvidence: ReturnType<typeof completionAuditDetail> | null = null;
    // P2-T5：为本次分析生成唯一快照 ID（供 CBR 和审计追溯使用）
    const snapshotId = uuidv4();
    // P1-01 原子收口：模型响应后的建议、快照和业务审计先暂存为同步写动作，
    // 最终与状态机 CAS 一起在同一个最外层 SQLite 事务内提交。
    const responsePersistenceActions: Array<() => void> = [];
    const decisionBinding = new DecisionResultBinding(taskId);
    // 多模型路径必须把所有可观察写入延迟到聚合 CAS 事务。两段式 Stage 1
    // 即使后续解析失败也已经真实出境，因此这里只累计次数，最终再原子计费。
    let deferredDpBudgetUnits = 0;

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

    const configuredEvidenceSource = (): DecisionEvidenceStatus['source_mode'] => {
      try {
        const policy = routingPolicyRepository.getConfig().policy;
        return policy === 'local_only' ? 'online_local' : policy === 'hybrid' ? 'hybrid' : 'online_cloud';
      } catch {
        return 'online_cloud';
      }
    };
    let mlEvidenceStatus: DecisionEvidenceStatus['ml_status'] = 'skipped';
    let firstRuleEvidenceStatus: DecisionEvidenceStatus['first_rule_status'] = 'skipped';
    let globalRuleEvidenceStatus: DecisionEvidenceStatus['rule_status'] = 'passed';
    let decisionEvidenceRuleViolations: DecisionEvidenceStatus['rule_violations'] = [];
    let globalRuleReasonCodes: string[] = [];
    let mlEvidenceReasonCodes: string[] = [];
    const createDecisionEvidence = (allowed: boolean, missingEvidence: string[] = []): DecisionEvidenceStatus => ({
      state: allowed ? 'complete' : 'degraded',
      source_mode: configuredEvidenceSource(),
      ml_status: mlEvidenceStatus,
      first_rule_status: firstRuleEvidenceStatus,
      rule_status: globalRuleEvidenceStatus,
      rule_violations: decisionEvidenceRuleViolations,
      verifier_status: 'skipped',
      missing_evidence: missingEvidence,
      decision_allowed: allowed,
      reason_codes: [...new Set([...mlEvidenceReasonCodes, ...globalRuleReasonCodes])],
    });
    const stopForMissingDecisionEvidence = (params: {
      state: 'degraded' | 'blocked';
      reasonCode: string;
      message: string;
      mlStatus: DecisionEvidenceStatus['ml_status'];
      ruleStatus: DecisionEvidenceStatus['rule_status'];
      missingEvidence: string[];
      sourceMode?: DecisionEvidenceStatus['source_mode'];
      firstRuleStatus?: DecisionEvidenceStatus['first_rule_status'];
    }): ModelCallResult => {
      const evidence: DecisionEvidenceStatus = {
        state: params.state,
        source_mode: params.sourceMode ?? configuredEvidenceSource(),
        ml_status: params.mlStatus,
        first_rule_status: params.firstRuleStatus ?? firstRuleEvidenceStatus,
        rule_status: params.ruleStatus,
        rule_violations: decisionEvidenceRuleViolations,
        verifier_status: 'skipped',
        missing_evidence: params.missingEvidence,
        decision_allowed: false,
        reason_codes: [...new Set([...mlEvidenceReasonCodes, ...globalRuleReasonCodes, params.reasonCode])],
      };
      let auditId = 0;
      try {
        auditId = auditRepository.writeAuditLog({
          action_code: params.state === 'blocked' ? 'DECISION_EVIDENCE_BLOCKED' : 'DECISION_EVIDENCE_DEGRADED',
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: operatorName,
          detail_json: JSON.stringify(evidence),
        }).id;
      } catch (auditErr) {
        log.error(`[DecisionEvidence] 阻断审计写入失败: ${(auditErr as Error).message}`);
      }
      return {
        success: false,
        request_id: requestId,
        call_status: CallStatus.FAILED,
        audit_id: auditId,
        error_message: `[${params.reasonCode}] ${params.message}`,
        duration_ms: Date.now() - startTime,
        recommendation_count: 0,
        decision_evidence: evidence,
      };
    };

    // V6.8 S4-2b（S4 方案 §3.4）：放大推演任务的外发入口许可门。建任务时过的是 scaleup 通道的许可门，
    // 任务建出后许可证降档（不再含 scaleup）或过期，已建任务仍可从通用分析入口发出去——这里在任何
    // ML / 脱敏 / 网络动作之前再过一次同口径的门（直连与队列都经过本函数；离线导出在 cdp-export-service 里同样过门）。
    try {
      assertScaleupDeductionLicense(task.task_type);
    } catch (licenseErr) {
      return stopForMissingDecisionEvidence({
        state: 'blocked',
        reasonCode: SCALEUP_DEDUCTION_LICENSE_REASON,
        message: (licenseErr as Error).message,
        mlStatus: mlEvidenceStatus,
        ruleStatus: 'skipped',
        missingEvidence: ['scaleup_license'],
      });
    }

    // 注：外发确认（outbound_permission）门禁已下移到「GD-3 provider 路由」之后，
    // 仅对云端路径强制；本地路径数据不出本机，无需外发确认（见下方 isLocalProvider 分支）。

    // C3：图谱硬阻断只能检查当前任务的工艺作用域，不得回退到全库图谱。
    {
      let _gNodeCount = 0;
      let _graphScopeReady = false;
      try {
        const processCode = typeof task.process_code === 'string' && task.process_code.trim()
          ? task.process_code.trim()
          : null;
        if (processCode) {
          const scoped = contextRetrievalService.retrieve({
            processCode,
            budget: { max_nodes: 5000, max_edges: 10000 },
          });
          _gNodeCount = scoped.nodes.length;
          _graphScopeReady = true;
        }
      } catch (e) {
        const message = (e as Error).message;
        log.error(`[GraphGate] 图谱节点查询失败，拒绝分析: ${message}`);
        try {
          auditRepository.writeAuditLog({
            action_code: 'GRAPH_QUERY_FAILED', action_target_type: 'analysis_task', action_target_id: taskId,
            operator_name: operatorName, detail_json: JSON.stringify({ message }),
          });
        } catch (auditError) {
          // R9：审计存储故障不得掩盖真实的图谱依赖故障。
          log.error(`[GraphGate] GRAPH_QUERY_FAILED 审计写入失败: ${(auditError as Error).message}`);
        }
        return {
          success: false, request_id: requestId, call_status: CallStatus.FAILED, audit_id: 0,
          error_message: '工艺图谱查询失败，请检查数据库连接或联系管理员后重试。',
          duration_ms: Date.now() - startTime,
        };
      }
      if (_graphScopeReady && _gNodeCount === 0) {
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

    // V6.8 S4-2b（S4 方案 §3.5）：放大推演任务的 ML 先验证据——构造上下文之前先（异步）刷新一次，
    // 因为 taskContextBuilder.build 是同步的、先验可能要等侧车。只有起始级工艺有已上岗模型才会真的调 ML，
    // 且只预测起始级基准工况；没有模型 / 离线 / OOD 时先验缺省，**永不阻断**分析，也不碰下面 A1 主链的 ML 状态。
    // 函数本身不抛出；这里仍兜一层，防止可选先验把整次分析拖垮。
    if (task.task_type === TaskType.SCALE_UP_DEDUCTION) {
      try { await refreshScaleupMlPrior(taskId); } catch (priorErr) { log.warn(`[ml-prior] 先验刷新失败（不阻断）:: ${(priorErr as Error).message}`); }
    }

    // V7.0 W3-4 底座：build() 是同步的，后台增强证据先在这里落库（幂等：预览已算过则只查表；绝不抛错）。
    // ensure 只读写增强台账、不改任务输入，上面取到的 taskDetail 仍是当前输入。
    await analysisEnrichmentService.ensure(taskId);

    const contextPackage = taskContextBuilder.build(taskDetail);

    // F6：读取当前任务类型激活的脱敏策略模板（先按 task_type 精确匹配，再回退 global）
    const activeTemplateId = auditRepository.getActiveTemplateIdForTaskType(task.task_type) ?? undefined;

    const outboundPreviewSession = createOutboundPreviewSession(
      taskId, requestId, operatorName, task.task_type, activeTemplateId, contextPackage,
      opts?.requestOutboundReview === true && !task.outbound_permission,
    );

    // ── ML 推理 + 第一道规则校验（前移：为 GD-3 路由提供新鲜信号）────────────────
    // 正式模式只调用通过生产资格门的模型；研发/演示模式按工艺检查侧车是否确有已加载模型。
    // 未达生产资格的研发模型只作临时参考并明确披露，不写入生产预测与可信度证据。
    // 本地 ML 服务直接消费【原始】contextPackage（不依赖脱敏，跨任务自洽）。
    // 前移原因：其 trust/ood/confidence 信号驱动 hybrid 模式的自动升级判断，
    // 必须在 provider 路由决策之前就绪。本地 ML 运行于 localhost + X-ML-Token + 同机，
    // 处于「数据不出本机」的保密边界内。
    let mlPrediction: { prediction_json: string; shap_json: string | null; anomaly_flags_json: string | null; model_version: string | null } | null = null;
    let developmentDemoModel = false;
    let firstRuleResult: { passed: boolean; violations: Array<{ field_code: string; violation_level: string; rule_description: string; actual_value: number | null; limit_value: number | null }>; summary: string } =
      { passed: false, violations: [], summary: '尚未执行' };
    const recordMlNotUsed = (reasonCode: string, detail: Record<string, unknown> = {}): void => {
      mlEvidenceStatus = 'not_used';
      firstRuleEvidenceStatus = 'not_applicable';
      const supplementalCodes = Array.isArray(detail.abstain_reason_codes)
        ? detail.abstain_reason_codes.filter((code): code is string => typeof code === 'string')
        : [];
      mlEvidenceReasonCodes = [...new Set([...mlEvidenceReasonCodes, reasonCode, ...supplementalCodes])];
      firstRuleResult.summary = 'ML 未使用；第一道预测规则不适用';
      try {
        auditRepository.writeAuditLog({
          action_code: 'ML_PREDICTION_NOT_USED',
          action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
          detail_json: JSON.stringify({ request_id: requestId, process_code: _taskProcCode, reason_code: reasonCode, ...detail }),
        });
      } catch { /* 诊断审计失败不把可选 ML 变成外发阻断 */ }
    };
    // P1-01 安全门：任务未落定所属工艺（process_code 为空）时**禁止**调用 ML 预测。
    //   否则 mlBridgeService 会以 undefined process_code 路由到默认工艺（needle_coke）引擎，
    //   用错误工艺的模型预测本任务 → 静默模型误用（审查红线）。缺工艺仍 fail-closed，
    //   不因可选 ML 解绑而放开。
    const _taskProcCode = (typeof task.process_code === 'string' && task.process_code.trim()) ? task.process_code.trim() : null;
    if (!_taskProcCode) {
      mlEvidenceStatus = 'skipped';
      mlEvidenceReasonCodes = ['ML_SKIPPED_NO_PROCESS'];
      try {
        auditRepository.writeAuditLog({
          action_code: 'ML_PREDICT_SKIPPED_NO_PROCESS',
          action_target_type: 'task', action_target_id: taskId, operator_name: 'system',
          detail_json: JSON.stringify({ reason: '任务 process_code 为空，跳过 ML 预测以避免落入默认工艺模型' }),
        });
      } catch { /* 审计失败不阻断 */ }
      return stopForMissingDecisionEvidence({
        state: 'degraded',
        reasonCode: 'ML_SKIPPED_NO_PROCESS',
        message: '任务未落定所属工艺，ML 证据已跳过；本次结果不可用于决策',
        mlStatus: mlEvidenceStatus,
        ruleStatus: 'skipped',
        missingEvidence: ['ml_prediction', 'first_rule_check', 'global_rule_check'],
      });
    } else if (isProductionMode()) {
      // V6.8 S3-c：数据引擎影子期——把本次分析的原始包排给候选模型做影子预测（只排队；结果只写预测台账 SHADOW，
      // 不写 ml_prediction_results、不回到本分析、不进外发包；非生产 / 沙盘 / 受控档内部直接忽略）。
      try { mlEngineOrchestrator.queueShadowObservation(taskId, _taskProcCode, contextPackage as unknown as Record<string, unknown>); } catch { /* 影子排队失败不影响分析 */ }
      const eligibility = resolveActiveQualifiedModel(_taskProcCode);

      if (!eligibility.eligible) {
        recordMlNotUsed(eligibility.reasonCode);
      } else {
        try {
          mlPrediction = await mlBridgeService.predict({
            task_id: taskId,
            context_json: contextPackage as unknown as Record<string, unknown>,
          });
          mlEvidenceStatus = 'passed';
        } catch (mlErr) {
          const classified = classifyMlFailure(mlErr);
          // V6.7 J68：**拒答里带 OUT_OF_DOMAIN 就是 A-01 的 L1 情形**，仍必须走禁令。
          if (classified.outOfDomain && !isFormalRecommendationAllowed(['OUT_OF_DOMAIN'])) {
            mlEvidenceStatus = 'abstained';
            mlEvidenceReasonCodes = [...new Set([classified.reasonCode, 'OUT_OF_DOMAIN', ...(classified.abstainReasonCodes || [])])];
            auditRepository.writeAuditLog({
              action_code: 'PRODUCTION_OOD_RECOMMENDATION_BLOCKED',
              action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
              detail_json: JSON.stringify({
                request_id: requestId, rule: 'L1', source: 'ml_abstain',
                abstain_reason_codes: classified.abstainReasonCodes || [],
              }),
            });
            return stopForMissingDecisionEvidence({
              state: 'blocked', reasonCode: 'OUT_OF_DOMAIN',
              message: '当前工况超出模型应用域（本地模型已主动拒答），生产模式不产出正式建议；'
                + '请开展线下 DOE、小试或专家复核。',
              mlStatus: mlEvidenceStatus, ruleStatus: 'skipped', missingEvidence: ['in_domain_applicability'],
            });
          }
          if (classified.reasonCode === 'ML_FEATURE_SCHEMA_DRIFT') {
            try {
              auditRepository.writeAuditLog({
                action_code: AuditActionCode.ML_FEATURE_SCHEMA_DRIFT_ALERT,
                action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
                detail_json: JSON.stringify({
                  request_id: requestId,
                  process_code: _taskProcCode,
                  model_registry_id: eligibility.model?.id ?? null,
                  model_version: eligibility.model?.model_version ?? null,
                  reason_code: classified.reasonCode,
                  required_action: 'retrain_or_rollback',
                  error: classified.message,
                }),
              });
            } catch (auditError) {
              log.error(`[M5] ML 特征契约漂移管理员告警审计写入失败：${String((auditError as Error)?.message || auditError)}`);
            }
            recordMlNotUsed(classified.reasonCode, {
              administrator_alert: AuditActionCode.ML_FEATURE_SCHEMA_DRIFT_ALERT,
              model_registry_id: eligibility.model?.id ?? null,
              model_version: eligibility.model?.model_version ?? null,
            });
          } else if (classified.mlStatus === 'failed') {
            mlEvidenceStatus = 'failed';
            mlEvidenceReasonCodes = [classified.reasonCode];
            return stopForMissingDecisionEvidence({
              state: 'blocked', reasonCode: classified.reasonCode, message: classified.message,
              mlStatus: mlEvidenceStatus, ruleStatus: 'skipped', missingEvidence: classified.missingEvidence,
            });
          }
          // 无预测值不是规则通过：继续其余分析链，并将 ML 明确记为未使用及原始原因。
          recordMlNotUsed(classified.reasonCode, {
            abstain_reason_codes: classified.abstainReasonCodes || [],
          });
        }
      }
    } else {
      try {
        const modelLoaded = await mlBridgeService.isModelLoadedForProcess(_taskProcCode);
        if (!modelLoaded) {
          recordMlNotUsed('ML_DEVELOPMENT_MODEL_NOT_LOADED');
        } else {
          // 此查询只用于决定披露和是否持久化；研发模式调用不受生产资格结果阻断。
          developmentDemoModel = !resolveProductionEligibleModel(_taskProcCode).eligible;
          mlPrediction = developmentDemoModel
            ? await mlBridgeService.predictEphemeral({
                task_id: taskId,
                context_json: contextPackage as unknown as Record<string, unknown>,
              })
            : await mlBridgeService.predict({
                task_id: taskId,
                context_json: contextPackage as unknown as Record<string, unknown>,
              });
          mlEvidenceStatus = 'passed';
          if (developmentDemoModel) {
            mlEvidenceReasonCodes = [...new Set([...mlEvidenceReasonCodes, 'ML_DEVELOPMENT_UNQUALIFIED_MODEL'])];
          }
        }
      } catch (mlErr) {
        const classified = classifyMlFailure(mlErr);
        recordMlNotUsed(classified.reasonCode, {
          abstain_reason_codes: classified.abstainReasonCodes || [],
          development_mode: true,
        });
      }
    }

    signal?.throwIfAborted();
    if (mlPrediction) {
          let predictions: Array<{ field_code: string; predicted_value: number }> = [];
          try {
            const parsed = JSON.parse(mlPrediction.prediction_json || '{}') as {
              predictions?: Array<{ field_code: string; predicted_value: number }>;
              applicability_domain?: { level?: string; reason_codes?: string[] };
            };
            if (!Array.isArray(parsed.predictions)) throw new Error('prediction_json.predictions 不是数组');
            predictions = parsed.predictions;

            // A-01 L1 仍仅对有资格模型的明确超域结果生效。
            if (parsed.applicability_domain?.level === 'OUT_OF_DOMAIN'
              && !isFormalRecommendationAllowed(['OUT_OF_DOMAIN'])) {
              mlEvidenceReasonCodes = ['OUT_OF_DOMAIN'];
              auditRepository.writeAuditLog({
                action_code: 'PRODUCTION_OOD_RECOMMENDATION_BLOCKED',
                action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
                detail_json: JSON.stringify({ request_id: requestId, applicability_domain: parsed.applicability_domain, rule: 'L1' }),
              });
              return stopForMissingDecisionEvidence({
                state: 'blocked', reasonCode: 'OUT_OF_DOMAIN',
                message: '当前工况超出模型应用域，生产模式不产出正式建议；请开展线下 DOE、小试或专家复核。',
                mlStatus: mlEvidenceStatus, ruleStatus: 'skipped', missingEvidence: ['in_domain_applicability'],
              });
            }
          } catch (parseErr) {
            if (!isProductionMode()) {
              mlPrediction = null;
              developmentDemoModel = false;
              recordMlNotUsed('ML_OUTPUT_INVALID', { development_mode: true, error: (parseErr as Error).message });
            } else {
              mlEvidenceStatus = 'failed';
              mlEvidenceReasonCodes = ['ML_OUTPUT_INVALID'];
              return stopForMissingDecisionEvidence({
                state: 'blocked',
                reasonCode: 'ML_OUTPUT_INVALID',
                message: `ML 输出不可校验：${(parseErr as Error).message}`,
                mlStatus: mlEvidenceStatus,
                ruleStatus: 'skipped',
                missingEvidence: ['valid_ml_prediction', 'first_rule_check', 'global_rule_check'],
              });
            }
          }

          // ML 已在真实物理空间，预测值无需逆变换，直接用于规则校验（对比真实 safe_range）。
          if (mlPrediction) {
            try {
              firstRuleResult = ruleEngineService.checkMLOutput(taskId, { predictions });
              firstRuleEvidenceStatus = firstRuleResult.passed ? 'passed' : 'violated';
              decisionEvidenceRuleViolations = [...firstRuleResult.violations];
            } catch (ruleErr) {
              firstRuleEvidenceStatus = 'failed';
              return stopForMissingDecisionEvidence({
                state: 'blocked',
                reasonCode: 'FIRST_RULE_EXECUTION_FAILED',
                message: `第一道规则校验执行失败：${(ruleErr as Error).message}`,
                mlStatus: mlEvidenceStatus,
                ruleStatus: 'failed',
                missingEvidence: ['first_rule_check', 'global_rule_check'],
              });
            }
          }
        }

    // 通用元规则（global 作用域，G2/G3/G4/G5）：与具体工厂/图谱无关，对输入数据 + 图谱
    // 评估后并入第一道拦截结果（驱动 hybrid 升级判断 + 决策中心可见）。执行异常 fail-closed。
    try {
      const globalRes = ruleEngineService.evaluateGlobalConstraints(taskId);
      if (globalRes.determinate === false) {
        globalRuleEvidenceStatus = 'failed';
        return stopForMissingDecisionEvidence({ state: 'blocked', reasonCode: 'GLOBAL_RULE_INDETERMINATE', message: globalRes.summary || '全局规则未形成确定结论，已阻断外发', mlStatus: mlEvidenceStatus, ruleStatus: 'failed', missingEvidence: ['global_rule_check'] });
      }
      if (globalRes.violations.length > 0) {
        firstRuleResult.violations = firstRuleResult.violations.concat(
          globalRes.violations as typeof firstRuleResult.violations
        );
        decisionEvidenceRuleViolations = [...firstRuleResult.violations];
        if (!globalRes.passed) firstRuleResult.passed = false;
        firstRuleResult.summary = `${firstRuleResult.violations.length}项违规`;
        // 输入/图谱侧全局规则用于提示与路由升级；warn 和 block 命中都随请求传递给模型，
        // 让异常工况仍可分析。它们不代替第二道建议值安全规则；规则无法判定或执行异常仍阻断。
        globalRuleEvidenceStatus = 'violated';
        globalRuleReasonCodes = ['GLOBAL_CONSTRAINT_VIOLATION'];
      }
    } catch (globalRuleErr) {
      globalRuleEvidenceStatus = 'failed';
      return stopForMissingDecisionEvidence({
        state: 'blocked',
        reasonCode: 'GLOBAL_RULE_EXECUTION_FAILED',
        message: `全局规则校验执行失败：${(globalRuleErr as Error).message}`,
        mlStatus: mlEvidenceStatus,
        ruleStatus: 'failed',
        missingEvidence: ['global_rule_check'],
      });
    }

    // ── GD-3: 策略驱动的 provider 路由（编排器决策 → 绑定本次调用，不改全局默认）──
    // cloud_only → 云端脱敏外发；local_only → 本地原始数据；hybrid → 本地优先，
    // 按本次 ML 信号（trust/ood/confidence/规则违例）自动升级到云端。
    // 安全保守原则：解析失败时维持云端脱敏路径（宁可误脱敏也不误裸发）。
    let _resolvedProviderType: 'local' | 'cloud' = 'cloud';
    let _resolvedProviderId = 'unknown';
    let boundToEnabledLoopback = false;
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
          // 排队后模型可能被停用或删除。无外发字段的任务不可静默改绑到默认服务。
          boundToEnabledLoopback = !!_bound.enabled && _bound.id === opts.forceProviderId
            && _bound.provider_type === 'local' && isLiteralLoopback(this.config.endpoint_url);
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

    // 仅本地锁：放在路由解析之后统一检查，强制指定模型、编排器退回默认云端、
    // 路由解析异常退回队列默认配置三条路都在这里被拦（此前只有编排器分支读锁）。
    const _localOnlyLock = resolveLocalOnlyLock(task);
    const missingLoopback = task.forced_routing_policy === 'local_only'
      && requiresLoopbackOnly(getDatabase(), taskId) && !boundToEnabledLoopback;
    if (_localOnlyLock && (!isLocalProvider || missingLoopback)) {
      auditRepository.writeAuditLog({
        action_code: 'OUTBOUND_BLOCKED_LOCAL_ONLY' as any,
        action_target_type: 'analysis_task',
        action_target_id: taskId,
        operator_name: operatorName,
        detail_json: JSON.stringify({ request_id: requestId, reason: _localOnlyLock.reason, provider_id: _resolvedProviderId }),
      });
      return { success: false, request_id: requestId, call_status: CallStatus.FAILED, audit_id: 0,
        error_message: missingLoopback ? 'ROUTING_LOCAL_ONLY：已选本机模型不可用，请重新选择'
          : `ROUTING_LOCAL_ONLY：${_localOnlyLock.message}`,
        duration_ms: Date.now() - startTime,
        decision_evidence: createDecisionEvidence(false, ['routing_policy']) };
    }

    // OBS-5：纵深保护；直接调用或旧客户端也不能用空凭据发云端请求。
    if (!isProviderOnlineUsable({ provider_type: isLocalProvider ? 'local' : 'cloud', api_key: this.config.api_key ?? '' })) {
      return { success: false, request_id: requestId, call_status: CallStatus.FAILED, audit_id: 0,
        error_message: 'PROVIDER_ONLINE_UNAVAILABLE：云端模型未配置有效凭据，在线不可用',
        duration_ms: Date.now() - startTime,
        decision_evidence: createDecisionEvidence(false, ['provider_credentials']) };
    }

    // P3-1：读取调用模式（single | two_stage）。读取失败/旧库无列 → single（向下兼容）。
    // G7：读取工具调用回路开关（默认关闭）。
    let _callMode: 'single' | 'two_stage' = 'single';
    let _toolLoopEnabled = false;
    try {
      const _rc = routingPolicyRepository.getConfig();
      _callMode = _rc.call_mode;
      _toolLoopEnabled = !!_rc.tool_loop_enabled;
    } catch { _callMode = 'single'; _toolLoopEnabled = false; }

    // V6.8 R12（负责人裁定 2026-09-26）：本产品是单机软件，外发唯一一次人工确认是发送前的逐请求
    // 完整预览（executeGuardedOutboundAttempt：每个云端请求都须操作者看过完整出境正文并确认，
    // 拒绝即零发送），不设第二审批人。原 S6 双人审批闸（routing_config.require_outbound_approval，
    // 审批人≠发起人）在单人装机只会静默轮询 60 分钟后超时，在线分析永久不可达（Z1 装机实测），已撤除。
    // 审批单与「批准+消费」审计照写，作为外发台账；批准人如实记为 system:auto-policy，不冒充人工。
    const _approvalMode = 'operator_preview' as const;

    // ── 云端路径门禁（本地路径不出网，全部跳过）：外发确认 + DP 预算 ──────────────
    if (!isLocalProvider) {
      const units = _callMode === 'two_stage' ? 2 : 1;
      const authorization = prepareAuthorizedOutboundEnvelope(task, units, outboundPreviewSession.mayGrantPermission);
      if (!authorization.ok) {
        if (authorization.code === 'DP_BUDGET_EXHAUSTED') {
          auditRepository.writeAuditLog({
            action_code: 'DP_BUDGET_EXHAUSTED', action_target_type: 'analysis_task',
            action_target_id: taskId, operator_name: operatorName,
            detail_json: JSON.stringify({ used: authorization.budget.used, limit: authorization.budget.limit, need: units }),
          });
        }
        const reason = authorization.code === 'OUTBOUND_PERMISSION_REQUIRED' ? 'outbound_permission'
          : authorization.code === 'ROUTING_LOCAL_ONLY' ? 'routing_policy' : 'dp_budget';
        return {
          success: false, request_id: requestId, call_status: CallStatus.CANCELLED,
          audit_id: 0, error_message: authorization.message,
          duration_ms: Date.now() - startTime,
          decision_evidence: createDecisionEvidence(false, [reason]),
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
        decision_evidence: createDecisionEvidence(false, ['provider_endpoint']),
      };
    }
    // RV-1（2026-09-30 负责人裁定）：本地路径是明文、不脱敏、不经 C2 的——「本地」又只是配置里自报的类型，
    // 所以端点必须真的在本机或内网，否则在任何 HTTP 之前拒绝（不回落云端、不静默改走脱敏路径）。
    if (isLocalProvider) {
      const endpointVerdict = checkLocalEndpoint(this.config.endpoint_url);
      if (!endpointVerdict.ok) {
        auditRepository.writeAuditLog({
          action_code: 'LOCAL_ENDPOINT_REJECTED', action_target_type: 'analysis_task', action_target_id: taskId,
          operator_name: operatorName,
          detail_json: JSON.stringify({ provider_id: _resolvedProviderId, host: endpointVerdict.host, reason: endpointVerdict.reason }),
        });
        return {
          success: false, request_id: requestId, call_status: CallStatus.FAILED,
          audit_id: 0,
          error_message: localEndpointRejectedMessage(endpointVerdict),
          duration_ms: Date.now() - startTime,
          decision_evidence: createDecisionEvidence(false, ['provider_endpoint']),
        };
      }
    }

    // ── 外发内容构建：与离线导出共用同一实现（outbound-request-builder）──────────
    // 这段原先内联在此处，2026-09-18 抽出。抽出的动机不是整洁，是**正确性**：
    // `.cdp` 离线导出曾是另一条手写的路，不脱敏、不剥离、不过 C5 门、不用产品模板，
    // 导致"网关的结果与直连不是一回事"。现在两条路走同一份代码。
    // 路由已实际选中并审核后才查许可。云端、局域网、默认回落均不读受限正文。
    const localGuard = isLocalProvider && !_escalated && _routingMode !== 'cloud_only'
      && (!opts?.forceProviderId || opts.forceProviderId === _resolvedProviderId)
      ? origin?.(taskId, _resolvedProviderId, () => this.config) : null;
    const _promptBuilt = await renderOutboundPrompt({
      taskId, task, taskDetail, isLocalProvider,
      contextPackage, activeTemplateId, activeVersion,
      modelType: this.config.model_type || '',
      mlPrediction, ruleResult: firstRuleResult,
    });
    signal?.throwIfAborted();
    if (!_promptBuilt.ok) {
      return {
        success: false,
        request_id: requestId,
        call_status: CallStatus.FAILED,
        audit_id: 0,
        error_message: _promptBuilt.errorMessage,
        duration_ms: Date.now() - startTime,
        decision_evidence: createDecisionEvidence(false, ['outbound_prompt']),
      };
    }
    const desensitizedPackage = _promptBuilt.desensitizedPackage;
    renderedPrompt = _promptBuilt.renderedPrompt;
    const requestPayload = _promptBuilt.requestPayload;
    const requestPayloadHash = _promptBuilt.requestPayloadHash;
    const requestPayloadPreview = _promptBuilt.requestPayloadPreview;

    // ── 构造统一聊天消息；线协议由 provider adapter 决定 ──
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
    const systemTokens = estimateTokens([apiSystemPrefix, renderedPrompt.system_text].filter(Boolean).join('\n'));
    const promptTokens = estimateTokens(renderedPrompt.user_text);
    const contextBudget = inputTokenLimit - apiMaxTokens - systemTokens - promptTokens - 600;

    const _ctxBuilt = buildOutboundContext({
      taskId, taskDetail, isLocalProvider,
      desensitizedPackage, mlPrediction, ruleResult: firstRuleResult,
      contextBudget, requestId, operatorName,
    });
    if (!_ctxBuilt.ok) return stopForMissingDecisionEvidence(_ctxBuilt);
    const strippedPackage = _ctxBuilt.strippedPackage;
    const contextJson = _ctxBuilt.contextJson;
    const rawInputHash = _ctxBuilt.rawInputHash;
    const mlBlock = _ctxBuilt.mlBlock;
    const analysisHints = _ctxBuilt.analysisHints;
    const resampleBlock = _ctxBuilt.resampleBlock;
    const _localEvidenceBlock = _ctxBuilt.localEvidenceBlock;
    const _c5EvidenceRefs = _ctxBuilt.c5EvidenceRefs;
    const _c5ResponseInstruction = _ctxBuilt.c5ResponseInstruction;
    const outboundEnvelope = _ctxBuilt.outboundEnvelope;
    const _c5Context = _ctxBuilt.c5Context;


    // GD-2/S6: T3 出站审计记录（仅云端路径）；本地路径在 GD-5 血缘里标注"原始数据未出本机"。
    // 红线：
    //   1) 外发的人工确认只有一处：发送前逐请求完整预览（R12，见上方 _approvalMode 说明）。
    //   2) escalation_reason 必须反映 GD-3 路由的真实升级原因，不得硬编码。
    //   3) 审批记录创建/批准/消费的写入失败一律 fail-closed（阻断外发），不得吞异常继续。
    //   4) 台账批准人记为 system:auto-policy，不冒充人工，也不复用发起人身份。
    //   5) 消费审批与"外发已获准"的审计落账必须原子（同一 SQLite 事务）。
    let _outboundApprovalUuid: string | null = null;
    if (!isLocalProvider) {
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
      } catch { /* 字段统计失败时回退 0/0/0（仅影响审批弹窗展示，不是安全门），不阻断 */ }

      // 真实来源：GD-3 编排器给出的升级原因（_escalationReason）；从未发生升级、
      // 一开始就路由到云端时（cloud_only / forceProviderId），如实标注为策略直连，
      // 不得再冒用 'manual_override' 这种"人工强制升级"的假身份。
      const _honestEscalationReason: import('../repositories/outbound-security-repository').OutboundEscalationReason =
        _escalationReason ?? 'policy_direct_cloud';

      let _approval: import('../repositories/outbound-security-repository').OutboundApproval;
      try {
        _approval = _osr.createApproval({
          task_id: taskId,
          snapshot_id: snapshotId,
          target_provider_id: _resolvedProviderId,
          desensitization_applied: true,
          field_summary: _fieldSummary,
          payload_hash: requestPayloadHash,
          // V6.1 M8：外发审批必须带得起账——Token/费用估算、裁剪级别、裁剪前后测点数、
          // 逐条裁剪原因与最终字节数。此前这两列恒为 null，"发了多少、裁了什么"无据可查。
          payload_token_estimate: outboundEnvelope?.report.tokenEstimate,
          escalation_reason: _honestEscalationReason,
          escalation_detail: {
            routing_stage: 1,
            // S6：发起人身份留痕，供 approve() 拒绝"发起人自批"。
            requested_by: operatorName,
            ml_evidence: {
              ml_status: mlEvidenceStatus,
              first_rule_status: firstRuleEvidenceStatus,
              reason_codes: mlEvidenceReasonCodes,
            },
            approval_mode: _approvalMode,
            note: 'Stage1 cloud call - single-workstation product: the operator confirms the exact outbound request in the pre-send preview (R12); no second approver',
            envelope: outboundEnvelope ? {
              level: outboundEnvelope.report.level,
              metrics_before: outboundEnvelope.report.metricsBefore,
              metrics_after: outboundEnvelope.report.metricsAfter,
              drops: outboundEnvelope.report.drops,
              byte_size: outboundEnvelope.report.byteSize,
              cost_tier: outboundEnvelope.report.costTier,
              payload_sha256: outboundEnvelope.report.payloadSha256,
            } : null,
          },
          expires_minutes: 60,
        });
      } catch (createErr) {
        // fail-closed：审批记录都建不起来，绝不允许照发。
        try {
          auditRepository.writeAuditLog({
            action_code: 'OUTBOUND_APPROVAL_CREATE_FAILED', action_target_type: 'analysis_task',
            action_target_id: taskId, operator_name: operatorName,
            detail_json: JSON.stringify({ request_id: requestId, message: (createErr as Error).message }),
          });
        } catch { /* 审计写入失败不得掩盖阻断结论 */ }
        return stopForMissingDecisionEvidence({
          state: 'blocked', reasonCode: 'OUTBOUND_APPROVAL_CREATE_FAILED',
          message: `出站审批记录创建失败，已阻断外发：${(createErr as Error).message}`,
          mlStatus: mlEvidenceStatus, ruleStatus: 'passed', missingEvidence: ['outbound_approval'],
        });
      }

      // 消费审批 + 落账审计必须原子：任一环节失败（含审计写入失败）整体回滚，不得已消费未记账、
      // 也不得记账后仍照发。台账「批准+消费」在同一事务内完成，actor 明确标注为系统策略，
      // 不冒充人工审批、也不复用发起人身份；人工确认发生在随后的逐请求完整预览（R12）。
      try {
        const _commit = getDatabase().transaction(() => {
          const _ar = _osr.approve(_approval.approval_uuid, 'system:auto-policy',
            '单机产品：外发由发送前逐请求完整预览的操作者确认（R12），不设第二审批人');
          if (!_ar.ok) throw new Error(_ar.reason || '台账自动批准失败');
          const _cr = _osr.consumeApproval(_approval.approval_uuid);
          if (!_cr.allowed) throw new Error(_cr.reason || '审批单不可用，拒绝外发');
          auditRepository.writeAuditLog({
            action_code: 'OUTBOUND_APPROVAL_CONSUMED', action_target_type: 'analysis_task', action_target_id: taskId,
            operator_name: operatorName,
            detail_json: JSON.stringify({
              request_id: requestId, approval_uuid: _approval.approval_uuid,
              approval_mode: _approvalMode,
              escalation_reason: _honestEscalationReason,
            }),
          });
        });
        _commit();
      } catch (consumeErr) {
        try {
          auditRepository.writeAuditLog({
            action_code: 'OUTBOUND_APPROVAL_CONSUME_FAILED', action_target_type: 'analysis_task', action_target_id: taskId,
            operator_name: operatorName,
            detail_json: JSON.stringify({ request_id: requestId, approval_uuid: _approval.approval_uuid, message: (consumeErr as Error).message }),
          });
        } catch { /* 审计写入失败不得掩盖阻断结论 */ }
        return stopForMissingDecisionEvidence({
          state: 'blocked', reasonCode: 'OUTBOUND_APPROVAL_CONSUME_FAILED',
          message: `出站审批落账失败，已阻断外发：${(consumeErr as Error).message}`,
          mlStatus: mlEvidenceStatus, ruleStatus: 'passed', missingEvidence: ['outbound_approval'],
        });
      }
      _outboundApprovalUuid = _approval.approval_uuid;
      outboundPreviewSession.approvalUuid = _approval.approval_uuid;
    }

    const _msgBuilt = assembleOutboundMessages({
      taskId, task, taskDetail, isLocalProvider, renderedPrompt, contextJson,
      analysisHints, mlBlock, resampleBlock,
      localEvidenceBlock: _localEvidenceBlock,
      systemPrefix: apiSystemPrefix,
      c5ResponseInstruction: _c5ResponseInstruction,
    });
    const _contextLabel = _msgBuilt.contextLabel;
    const userContent = _msgBuilt.userContent;
    if (!isLocalProvider) outboundPreviewSession.balanceProof = bindBalancePreview(contextJson,userContent,text=>scrubOutboundText(taskId,text));
    if (!isLocalProvider) outboundPreviewSession.analysisProof = bindAnalysisPreview(contextJson,userContent,text=>scrubOutboundText(taskId,text));
    const _combinedSystem = _msgBuilt.combinedSystem;
    const apiMessages = _msgBuilt.apiMessages;
    const _graphModeEnabled = _msgBuilt.graphModeEnabled;
    if (localGuard) outboundPreviewSession.localReference = { guard: localGuard, graph: _graphModeEnabled };
    const _graphObfCtx = _msgBuilt.graphObfCtx;
    const _graphMassViolations = _msgBuilt.graphMassViolations;
    const _graphHeadWarnings = _msgBuilt.graphHeadWarnings;

    // ── P3-1 两段式调用：Stage 1 诊断（仅诊断，不开方）────────────────────────────
    // 在 Stage 2（现有五段式开方）之前先做一次"工况诊断"调用，把诊断结论块注入 Stage 2
    // 的 user 消息。两段共用同一脱敏映射（伪名一致性天然保证），各段输出短→根治截断。
    // 图谱两段式复用同一脱敏图谱；诊断独立 JSON，开方仍沿用图谱四段契约。
    // V6.1 M8：会话累计 Token 账本。两段式诊断、工具轮与最终开方共用同一本账——
    // 只看单条消息的预算，等于允许把一次会话拆成 N 段绕过上限。
    const _sessionBudget = new OutboundSessionBudget(inputTokenLimit);
    let _diagnosisJson: string | null = null;      // Stage 1 诊断 JSON（供快照 + 决策中心诊断卡）
    let _toolTraceJson: string | null = null;      // G7：工具调用轨迹 JSON（供快照 + 决策中心审查）
    let _solutionStage: 'single' | 'solution' = 'single'; // Stage 2 语料的 call_stage 标记
    // V6.0 A1（A-01⑤）：本次调用累计的**管线降级**原因码。生产模式下一旦非空即不得产出正式建议。
    const _degradations: string[] = [];
    let _stage1FailureCode: string | null = null;
    let _stage1FailureReason: string | null = null;
    if (_callMode === 'two_stage') {
      const _diagInstruction = this.buildDiagnosisInstruction();
      const _stage1User = `${_diagInstruction}\n\n---\n\n${_contextLabel}\n\`\`\`json\n${contextJson}\n\`\`\`${mlBlock ? '\n\n' + mlBlock : ''}`;
      const { buildGraphDiagnosisMessages } = require('./outbound/graph-diagnosis-contract') as typeof import('./outbound/graph-diagnosis-contract');
      const _stage1Messages: Array<{ role: string; content: string }> = _graphModeEnabled
        ? buildGraphDiagnosisMessages(apiMessages, _diagInstruction) : [];
      if (!_graphModeEnabled) {
        if (_combinedSystem) _stage1Messages.push({ role: 'system', content: _combinedSystem });
        _stage1Messages.push({ role: 'user', content: _stage1User });
      }

      // 出境前兜底清洗整组消息（含 system + mlBlock 等包外自由文本），与金丝雀扫同一文本对齐
      scrubMessagesForOutbound(taskId, _stage1Messages, isLocalProvider);

      // 金丝雀闸（云端）：Stage 1 出境文本——命中阻断则整体中止（不降级，因 Stage 2 同上下文必同样命中）
      const _g1 = this.runCanaryGate(taskId, operatorName, requestId, isLocalProvider,
        _stage1Messages.map(m => m.content).join('\n'), startTime);
      if (_g1) return _g1;

      // M8：诊断段先记账。发不起就不发——不是"先发了再说"。
      const _s1Tokens = estimateTokens(_stage1Messages.map(m => m.content).join('\n'));
      if (!isLocalProvider && !_sessionBudget.canAfford(_s1Tokens + apiMaxTokens)) {
        return stopForMissingDecisionEvidence({
          state: 'blocked', reasonCode: 'OUTBOUND_SESSION_BUDGET_EXCEEDED',
          message: `两段式诊断段超出会话累计预算（本段约 ${_s1Tokens} Token，已用 ${_sessionBudget.used}/${inputTokenLimit}），已在本地阻断`,
          mlStatus: mlEvidenceStatus, ruleStatus: 'passed',
          missingEvidence: ['outbound_context_within_budget'],
        });
      }
      if (!isLocalProvider) _sessionBudget.consume('stage1_diagnosis', _s1Tokens);

    let _s1: Awaited<ReturnType<typeof this.runDiagnosisStage>>;
      try {
        _s1 = await this.runDiagnosisStage({
          taskId, operatorName, requestId, isLocalProvider, previewSession: outboundPreviewSession,
          messages: _stage1Messages,
          graphDiagnosis: _graphModeEnabled,
          graphDiagnosisAliases: _graphModeEnabled ? [
            ...(_graphObfCtx?.exportAliasMap().nodes.map(entry => entry[0]) ?? []),
            ...(_graphObfCtx?.exportAliasMap().fields.map(entry => entry[0]) ?? []),
            ...listOutboundIdentityMappings(taskId).filter(entry => entry.kind === 'field_code').map(entry => entry.outbound_value),
          ] : undefined,
          apiModelName, apiMaxTokens,
          snapshotId, taskType: task.task_type,
          promptTemplateCode: activeTemplate.template_code,
          promptVersionNo: typeof activeTemplate.active_version_no === 'number' ? activeTemplate.active_version_no : undefined,
          desensitizedPrompt: _diagInstruction,
          systemPrompt: apiSystemPrefix || undefined,
          deferDpBudgetConsumption: () => { deferredDpBudgetUnits += 1; },
        });
      } catch (error) {
        if (!(error instanceof OutboundPreviewRejectedError)) throw error;
        if (deferredDpBudgetUnits > 0) this.consumeDpBudgetStrict(deferredDpBudgetUnits);
        return {
          success: false, request_id: requestId, call_status: CallStatus.CANCELLED, audit_id: 0,
          error_message: error.message, duration_ms: Date.now() - startTime,
        };
      }

      signal?.throwIfAborted();
      if (_s1.degraded) {
        // 失败降级：审计降级原因，回退单段（Stage 2 不注入诊断块，按现有协议执行一次）
        _degradations.push(`TWO_STAGE_DEGRADED:${_s1.degradeReason ?? 'Stage1 失败'}`);
        _stage1FailureCode = _s1.degradeCode ?? 'STAGE1_FAILED';
        _stage1FailureReason = _s1.degradeReason ?? 'Stage1 失败';
        auditRepository.writeAuditLog({
          action_code: 'TWO_STAGE_DEGRADED',
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: operatorName,
          detail_json: JSON.stringify({
            request_id: requestId,
            reason: _s1.degradeReason ?? 'Stage1 失败',
            failure_code: _s1.degradeCode ?? 'STAGE1_FAILED',
            finish_reason: _s1.completionEvidence.finishReason,
            usage: _s1.completionEvidence.usage,
          }),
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
        taskId, operatorName, requestId, isLocalProvider, previewSession: outboundPreviewSession,
        allowedEvidenceFieldCodes: _c5Context?.allowed_evidence_field_codes ?? [],
        baseMessages: apiMessages,
        apiModelName, apiMaxTokens,
        snapshotId, taskType: task.task_type,
        promptTemplateCode: activeTemplate.template_code,
        promptVersionNo: typeof activeTemplate.active_version_no === 'number' ? activeTemplate.active_version_no : undefined,
        systemPrompt: apiSystemPrefix || undefined,
        startTime,
      });
      signal?.throwIfAborted();
      if (_tr.cancelled) {
        if (deferredDpBudgetUnits > 0) this.consumeDpBudgetStrict(deferredDpBudgetUnits);
        return _tr.cancelled; // 工具轮阻断或拒绝 → 整体中止
      }
      if (_tr.toolBlock) {
        // 工具结果块注入最终 user 消息（apiBody 在下方构造时自动包含）
        apiMessages[apiMessages.length - 1].content += '\n\n' + _tr.toolBlock;
      }
      if (_tr.trace.length > 0) _toolTraceJson = JSON.stringify(_tr.trace);
    }
    // ──────────────────────────────────────────────────────────────────────────

    // ── V6.0 A1（A-01⑤）：降级不得产出"正式建议" ────────────────────────────────
    // 全部降级信号在此刻已确定（两段式回退等均发生在最终开方调用之前），因此在**发出最终调用之前**
    // 就地阻断——生产模式下既不外发、也不落库，直接给出可复跑的失败态。非生产模式行为字节级不变。
    if (!isFormalRecommendationAllowed(_degradations)) {
      auditRepository.writeAuditLog({
        action_code: 'PRODUCTION_DEGRADED_RECOMMENDATION_BLOCKED',
        action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
        detail_json: JSON.stringify({ request_id: requestId, degradations: _degradations, rule: 'A-01⑤' }),
      });
      const _stage1BudgetExhausted = _stage1FailureCode === 'STAGE1_COMPLETION_BUDGET_EXHAUSTED';
      const _blocked = stopForMissingDecisionEvidence({
        state: 'blocked',
        reasonCode: _stage1BudgetExhausted ? 'TWO_STAGE_DIAGNOSIS_BUDGET_EXHAUSTED' : 'PRODUCTION_PIPELINE_DEGRADED',
        message: _stage1BudgetExhausted
          ? `两段式首段诊断未完成：${_stage1FailureReason || '模型输出预算耗尽（finish_reason=length）'}。请按上述提示调整模型输出预算或切换非推理型模型后重新提交；本次未生成正式建议。`
          : `分析管线已降级（${_degradations.join('、')}），生产模式下不产出正式建议；请修复后重跑`,
        mlStatus: mlEvidenceStatus,
        ruleStatus: 'passed',
        missingEvidence: ['undegraded_pipeline'],
      });
      if (!opts?.suppressFinalTransition) taskStateMachine.finalizeModelCall(taskId, 'failed', operatorName);
      return _blocked;
    }

    // 出境前最终兜底清洗：在 apiBody 构造（实际发送内容）之前，对**全部 apiMessages**
    // （system + user + 两段式诊断块 + 工具结果块等所有拼接来源）做结构性标识符清洗，
    // 与下方 H1 金丝雀扫描的是同一段文本——脱敏侧与校验侧严格对齐，根治"包外文本块残留
    // 位号被金丝雀误拦"。必须置于 apiBody 之前，否则 body 含原文而金丝雀扫到的是清洗后文本。
    scrubMessagesForOutbound(taskId, apiMessages, isLocalProvider);
    // Bind the response to exact field aliases visible in this call, not a live
    // catalog lookup after transport. An old alias from this or another task is
    // not evidence. Narrative replacements are deliberately not accepted here.
    const sentGraphFields = new Map<string,string>();
    const sentGraphNodes = new Set<string>();
    if (_graphModeEnabled && _graphObfCtx) {
      const sentText=apiMessages.map(m=>m.content).join('\n');
      const aliases=new Set(sentText.match(/\b(?:F_(?:[A-F0-9]{20}|[0-9]{4})|Node_[A-F0-9]{8})\b/g) ?? []);
      for (const entry of _graphObfCtx.getFieldAliasEntries()) {
        if (aliases.has(entry.alias)) sentGraphFields.set(entry.alias,entry.originalFieldCode);
      }
      try {
        for (const entry of listOutboundIdentityMappings(taskId)) {
          if (entry.kind==='field_code' && aliases.has(entry.outbound_value)) {
            sentGraphFields.set(entry.outbound_value,entry.local_value);
          }
        }
      } catch { /* absent mapping cannot approve a response field */ }
      for (const entry of _graphObfCtx.getNodeAliasEntries()) {
        if (aliases.has(entry.alias)) sentGraphNodes.add(entry.alias);
      }
    }

    const apiBody = buildProviderRequestBody(this.config, {
      model: apiModelName,
      messages: apiMessages,
      maxTokens: apiMaxTokens,
      temperature: apiTemperature,
      stream: true,
    });

    // V6.2 C5：对实际 provider body 做最后一次字节/Token/成本/图谱块复验。
    // M8 只负责上下文信封；这里检查 prompt、诊断块、工具结果和 provider 包装后的
    // 完整序列化结果，任何失败都发生在 executeHttpAttempt 之前。
    const _c5FinalGate = validateC5FinalOutboundBody({
      body: apiBody,
      messages: apiMessages,
      is_cloud: !isLocalProvider,
      token_budget: inputTokenLimit,
      max_request_bytes: MAX_OUTBOUND_REQUEST_BYTES,
      session_used_tokens: _sessionBudget.used,
      reserved_output_tokens: isLocalProvider ? 0 : apiMaxTokens,
      expected_graph_block_count: _graphModeEnabled ? 1 : 0,
    });
    if (!_c5FinalGate.allowed) {
      try {
        auditRepository.writeAuditLog({
          action_code: 'OUTBOUND_BUDGET_EXCEEDED',
          action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
          detail_json: JSON.stringify({
            request_id: requestId,
            stage: 'c5_final_body',
            c5_context_hash: _c5Context?.canonical_hash ?? null,
            c5_report: _c5FinalGate.report,
            session_rounds: _sessionBudget.history,
          }),
        });
      } catch { /* 审计失败不得掩盖阻断 */ }
      return stopForMissingDecisionEvidence({
        state: 'blocked',
        reasonCode: _c5FinalGate.report.blocked_reasons[0] || 'C5_FINAL_BODY_BLOCKED',
        message: `C5 最终外发体门阻断：${_c5FinalGate.report.blocked_reasons.join('、')}`,
        mlStatus: mlEvidenceStatus, ruleStatus: 'passed',
        missingEvidence: ['c5_final_body_within_budget', 'c5_registered_evidence'],
      });
    }
    if (!isLocalProvider) {
      _sessionBudget.consume('final_solution', _c5FinalGate.report.final_body_tokens ?? _c5FinalGate.report.token_estimate);
    }

    // SENDING 行、开始审计、状态预推进和 prompt usage 必须一起建立。任何一步失败，
    // 整包回滚，数据库里不会遗留一条无人能收尾的 SENDING。
    const audit = getDatabase().transaction(() => {
      const created = auditRepository.createExternalCallAudit({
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
      // 因此这里需要容错：若任务已经是 calling_model 则跳过。
      const currentTask = taskRepository.getTaskById(taskId);
      if (currentTask && currentTask.task_status !== TaskStatus.CALLING_MODEL) {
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
      return created;
    })();

    let responsePayload: V2ResponsePayload | null = null;
    let callStatus: CallStatus;
    let errorMessage: string | null = null;
    let httpStatus: number | null = null;
    let responsePreview: string | null = null;
    let _emptyContentDiagnosis: string | null = null; // 空正文的具体归因；null 才落回通用话术
    // 五.5 修复：本次调用是否至少落库一条建议（图谱路径 / 标准 v2 路径任一即可）。
    // 用于在"信封解析成功但零有效建议"时阻止任务静默推进到待决策（空结果）。
    let _anyRecommendationSaved = false;
    // 从传输层推导：手抄的字段清单会在传输层加字段时悄悄落后（completion 就是这么漏的）。
    let attemptResult: Awaited<ReturnType<typeof executeHttpAttempt>> | null = null;
    let attemptCount = 0;

    const finishCreatedAuditAsFailure = (result: ModelCallResult): ModelCallResult => {
      const durationMs = Date.now() - startTime;
      const failedUnit: ModelResponsePersistenceUnit = {
        outcome: result.call_status === CallStatus.CANCELLED ? 'cancelled' : 'failed',
        persistArtifacts: () => {
          if (deferredDpBudgetUnits > 0) this.consumeDpBudgetStrict(deferredDpBudgetUnits);
        },
        persistCallMetadata: () => {
          auditRepository.updateExternalCallAudit(audit.id, {
            call_status: result.call_status,
            error_message: result.error_message || '模型调用异常',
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
            call_status: result.call_status,
          });
        },
        persistBusinessAudit: () => {
          auditRepository.writeAuditLog({
            action_code: result.call_status === CallStatus.CANCELLED ? 'MODEL_CALL_CANCELLED' : AuditActionCode.MODEL_CALL_FAILED,
            action_target_type: 'analysis_task',
            action_target_id: taskId,
            operator_name: operatorName,
            detail_json: JSON.stringify({
              request_id: requestId,
              call_status: result.call_status,
              error_message: result.error_message,
              duration_ms: durationMs,
            }),
          });
        },
      };
      if (opts?.persistenceStage) {
        opts.persistenceStage.units.push(failedUnit);
      } else {
        commitModelResponseAtomically({
          taskId,
          operatorName,
          suppressFinalTransition: !!opts?.suppressFinalTransition,
          unit: failedUnit,
        });
      }
      return { ...result, audit_id: audit.id, duration_ms: durationMs };
    };

    // ── H1：出境文本"泄漏金丝雀"扫描（与脱敏管道完全独立的最后防线）──────────────
    // Stage 2（最终消息，含两段式注入的诊断块）出境前再扫一遍；命中阻断则整体中止。
    // P3-1：与 Stage 1 共用同一闸逻辑（runCanaryGate），覆盖两次出境事件。
    try {
    {
      const _g2 = this.runCanaryGate(taskId, operatorName, requestId, isLocalProvider,
        apiMessages.map(m => m.content).join('\n'), startTime);
      if (_g2) return finishCreatedAuditAsFailure(_g2);
    }
    // ──────────────────────────────────────────────────────────────────────────

    // 构建请求头（所有重试共用同一套 Headers）
    const headers = buildProviderHeaders(this.config);

    // 读取重试配置（来自 app_settings 表）
    const retryConfig = loadRetryConfig();

    // 指数退避重试循环
    // attempt=0 为首次请求；attempt=1..maxRetries 为各次重试
    for (let attempt = 0; attempt <= retryConfig.maxRetries; attempt++) {
      attemptCount = attempt + 1;
      attemptResult = await executeGuardedOutboundAttempt(taskId, isLocalProvider, outboundPreviewSession,
        _solutionStage === 'solution' ? 'two_stage_solution' : 'final_solution',
        this.config.endpoint_url,
        headers,
        apiBody,
        this.config.timeout_ms
      );
      signal?.throwIfAborted();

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
            transport_diagnostic: attemptResult.diag,
          }),
        });

        await sleep(delayMs);
      }
    }

    if (attemptResult) attemptResult = await retryTruncatedCompletion({ attempt:attemptResult,
      reasoning:isReasoningModel({model_name:apiModelName}),body:apiBody,maxTokens:apiMaxTokens,
      allowed:(body,maxTokens) => validateC5FinalOutboundBody({body,messages:apiMessages,is_cloud:!isLocalProvider,
        token_budget:inputTokenLimit,max_request_bytes:MAX_OUTBOUND_REQUEST_BYTES,session_used_tokens:_sessionBudget.used,
        reserved_output_tokens:isLocalProvider?0:maxTokens,expected_graph_block_count:_graphModeEnabled?1:0}).allowed,
      execute:async body => { attemptCount++;
        if (!isLocalProvider) _sessionBudget.consume('truncated_output_retry',estimateTokens(body));
        return executeGuardedOutboundAttempt(taskId,isLocalProvider,outboundPreviewSession,
        'truncated_output_retry',this.config.endpoint_url,headers,body,this.config.timeout_ms); },
    });
    signal?.throwIfAborted();
    // 截断辅助函数会在重试失败时保留旧响应；授权如果已失效，不能沿用初次响应。
    localGuard?.check();
    // 根据最终 attemptResult 决定 callStatus
    if (!attemptResult) {
      // 理论上不会走到这里，保底处理
      callStatus = CallStatus.FAILED;
      errorMessage = '未知错误：重试循环未产生任何结果';
    } else if (attemptResult.thrownError) {
      // 网络异常 或 超时
      callStatus = attemptResult.isTimeout ? CallStatus.TIMEOUT : CallStatus.FAILED;
      const timeoutNames: Record<string, string> = {
        first_byte: '首响应', chunk_gap: '流式分块间隙', overall: '整体请求',
      };
      const timeoutName = timeoutNames[attemptResult.diag.timeoutStage || ''] || '网络请求';
      errorMessage = attemptResult.isTimeout
        ? `${timeoutName}超时（有效超时 ${Math.round(this.config.timeout_ms / 1000)} 秒，已尝试 ${attemptCount} 次；TTFB ${attemptResult.diag.ttfbMs ?? '-'}ms，已收 ${attemptResult.diag.chunkCount} 个分块）`
        : `网络请求异常: ${attemptResult.thrownError.message}`;
      httpStatus = null;
      responsePreview = null;
    } else {
      // 拿到了 HTTP 响应（可能是 2xx 也可能是 4xx/5xx）
      httpStatus = attemptResult.httpStatus;
      const responseText = attemptResult.responseText ?? '';
      responsePreview = localGuard ? null : responseText.length > 500 ? responseText.slice(0, 500) + '...' : responseText;

      if (attemptResult.ok) {
        // 形态先于内容：空正文有好几种成因，判据与话术见 outbound/completion-diagnosis.ts。
        const _budgetExhausted = isBudgetExhausted(attemptResult.completion);
        _emptyContentDiagnosis = diagnoseEmptyCompletion(attemptResult.completion, apiMaxTokens);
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
        const rejectWrite = (reason: string) => finishCreatedAuditAsFailure({ ...stopForMissingDecisionEvidence({
          state: 'blocked', reasonCode: reason, message: '本地第二道规则未批准本次建议，未写入建议库。', mlStatus: mlEvidenceStatus,
          ruleStatus: 'failed', missingEvidence: ['second_rule_check'], sourceMode: _routingMode === 'hybrid'
            ? 'hybrid' : isLocalProvider ? 'online_local' : 'online_cloud',
        }), audit_id: audit.id });
        let strictGraphHandled = false;
        let graphBlockReason: string | null = null;
        if (_graphModeEnabled && _graphObfCtx && contentToParse && !_budgetExhausted) {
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
                const _corrBody = buildProviderRequestBody(this.config, {
                  model: apiModelName,
                  messages: _corrMsgs,
                  // 不再压到 1024：推理型模型光思维链就要几千 token，压小＝必然再次 finish_reason='length'。
                  maxTokens: apiMaxTokens,
                  temperature: 0.1,
                  stream: true,
                });
                const _ra = await executeGuardedOutboundAttempt(taskId, isLocalProvider, outboundPreviewSession,
                  `graph_correction_retry_${_zr + 1}`, this.config.endpoint_url, headers, _corrBody, this.config.timeout_ms);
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
            const wireField=decryptedAction.raw_payload.target_metric.trim();
            const canonicalField=sentGraphFields.get(wireField);
            const unresolvedWireField=!canonicalField && (!isLocalProvider || /^F_[A-F0-9]+$/i.test(wireField));
            const graphRec = {
              task_id: taskId,
              recommendation_code: `GR-${Date.now()}`,
              recommendation_type: RecommendationType.PROCESS_ADJUSTMENT,
              goal_type: GoalType.STABILITY_TARGET,
              goal_text: task.target_summary ?? '图谱逆向溯因分析',
              action_target_type: ActionTargetType.METRIC,
              action_target_code: canonicalField ?? wireField,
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
              model_reasoning_summary: markAiHypothesis(restoreOutboundIdentityPayload(taskId, decryptedAction.reasoning_chain_restored)),
              confidence_level: ConfidenceLevel.MEDIUM,
              expert_decision_status: ExpertDecisionStatus.PENDING,
              final_execution_value: null,
              expert_feedback_note: null,
            };

            if (decryptedAction.is_loose_parse) {
              // 宽松模式：多次重试均失败，输出质量不足，不落推荐库，仅写审计日志
              responsePersistenceActions.push(() => {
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
              });
            } else {
              strictGraphHandled = true;
              // Shape and alias restoration do not establish permission. A direction with
              // no magnitude is still an explicit field action (including HOLD).
              const nodeRestored = sentGraphNodes.has(decryptedAction.raw_payload.target_node)
                || (isLocalProvider && _graphObfCtx.getNodeAliasEntries().some(entry=>sentGraphNodes.has(entry.alias)
                  && entry.restoreLabel===decryptedAction.raw_payload.target_node));
              const admission: RestoredAdmission = nodeRestored && !unresolvedWireField && graphRec.action_target_code.trim()
                ? admitRestoredCandidates(taskId, [graphRec])
                : { ok: false, reason: 'GRAPH_RESTORATION_FAILED' };
              if (!admission.ok) {
                graphBlockReason = admission.reason;
              } else {
                _anyRecommendationSaved = true;
                _recCountThisCall += 1;
                responsePersistenceActions.push(() => {
                  assertWritableNow(taskId, [graphRec]);
                  recommendationRepository.saveRecommendations(taskId, [{
                    ...graphRec, ...graphRecommendationPhysics(decryptedAction.target_node_restored, _graphMassViolations, _graphHeadWarnings),
                    completion_truncated: completionEvidence?.truncated ? 1 : 0,
                    template_version_id: activeTemplate.active_version_no,
                    source_provider_id: opts?.recommendationTag?.source_provider_id ?? null,
                    source_model_name: opts?.recommendationTag?.source_model_name ?? null,
                  }], decisionBinding.collect);

                  auditRepository.writeAuditLog({
                    action_code: 'GRAPH_MODE_RECOMMENDATION_SAVED',
                    action_target_type: 'analysis_task',
                    action_target_id: taskId,
                    operator_name: operatorName,
                    detail_json: JSON.stringify({
                      target_node: decryptedAction.target_node_restored,
                      action_type: decryptedAction.action_type,
                      target_metric: graphRec.action_target_code,
                      retry_count: _zodTexts.length - 1,
                    }),
                  });
                });
              }
            }
          } catch (error) {
            if (error instanceof OutboundPreviewRejectedError && localGuard) throw error;
            graphBlockReason = 'GRAPH_RESTORATION_FAILED';
          } finally {
            // 持久化字段别名（F_xxxx → 原始 field_code）到 task_field_mappings，
            // 供 restore() 在分析结束后仍能反查图谱模式的临时别名。
            // strategy_type 使用 'FIELD_ALIAS' 标记，desensitized_value 存储别名（F_xxxx），
            // original_field_code 存储真实代码（如 calcination_temp）。
            try {
              const fieldAliases = _graphObfCtx.getFieldAliasEntries();
              for (const { alias, originalFieldCode } of fieldAliases) {
                responsePersistenceActions.push(() => {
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
                });
              }
              if (fieldAliases.length > 0) {
                log.info(`[GraphMode] 已登记 ${fieldAliases.length} 条字段别名映射，待终态事务提交`);
              }
            } catch (e) {
              log.warn(`[GraphMode] 字段别名持久化失败（不影响主流程）: ${(e as Error).message}`);
            }
            _graphObfCtx.clear();
          }
        }
        // ──────────────────────────────────────────────────────────────────────

        // ── 响应处理：与离线导入共用同一实现（outbound-completion-processor）────────
        // 这段原先内联在此处，2026-09-18 抽出。发出去的内容统一了，收回来的若各解析
        // 各的，结果照样不一致——旧网关就是自己解析 JSON、自己校验字段码。
        if (graphBlockReason) return rejectWrite(graphBlockReason);
        // A strict graph response has one contract; do not parse extra keys a second
        // time as an independent V2 response after authorizing (or rejecting) it.
        const _processed = strictGraphHandled ? { ok: true as const, responsePayload: null, restoredJson: null, secondRuleResult: null, recommendations: [] }
          : processOutboundCompletion({
          taskId, contentToParse, contextPackage,
          c5AllowedEvidenceFieldCodes: _c5Context?.allowed_evidence_field_codes ?? [],
          c5EvidenceRefs: _c5EvidenceRefs,
          c5ContextHash: _c5Context?.canonical_hash ?? null,
          requestId, operatorName,
        });
        if (!_processed.ok) {
          const sourceMode: DecisionEvidenceStatus['source_mode'] = _routingMode === 'hybrid'
            ? 'hybrid' : isLocalProvider ? 'online_local' : 'online_cloud';
          const blocked = stopForMissingDecisionEvidence({
            state: 'blocked',
            reasonCode: _processed.reasonCode,
            message: _processed.message,
            mlStatus: mlEvidenceStatus,
            ruleStatus: _processed.ruleStatus,
            missingEvidence: _processed.missingEvidence,
            sourceMode,
          });
          return finishCreatedAuditAsFailure({ ...blocked, audit_id: audit.id });
        }
        responsePayload = _processed.responsePayload;
        completionEvidence = completionAuditDetail(responsePayload, attemptResult.completion,
          _recCountThisCall + _processed.recommendations.length);
        if (responsePayload) {
          callStatus = CallStatus.SUCCESS;
          let secondRuleResult = _processed.secondRuleResult;
          let finalPayload = _processed.restoredJson;
          let recommendations = _processed.recommendations;
          // The shared restoration pipeline may remove hard-violating V2 records.
          // Re-evaluate the actual survivors, in restored coordinates, before saving.
          if (secondRuleResult && (secondRuleResult as SecondRuleDecision).passed !== true) {
            const candidates = finalPayload?.recommendations;
            const admission = admitRestoredCandidates(taskId, Array.isArray(candidates) ? candidates : []);
            if (!admission.ok) return rejectWrite(admission.reason);
            finalPayload = { ...finalPayload, recommendations: admission.candidates };
            recommendations = v2ProtocolAdapter.parseRecommendations(finalPayload as unknown as V2ResponsePayload);
            secondRuleResult = admission.decision;
          }
          if (recommendations.length > 0) {
            const recommendationsToSave = recommendations.map(r => ({
              ...r,
              // O1：即使通过本地规则，模型文本仍是待专家确认的候选假设，绝不伪装成生产事实。
              model_reasoning_summary: markAiHypothesis(r.model_reasoning_summary),
              task_id: taskId,
              template_version_id: activeTemplate.active_version_no,
              source_provider_id: opts?.recommendationTag?.source_provider_id ?? null,
              source_model_name: opts?.recommendationTag?.source_model_name ?? null,
              completion_truncated: completionEvidence?.truncated ? 1 as const : 0 as const,
            }));
            _anyRecommendationSaved = true;
            _recCountThisCall += recommendations.length;
            // 置信度与本地复核先完成纯计算；所有数据库写在终态事务内一次提交。
            const confidenceLevel = this.computeConfidenceLevel({
              ruleCheckFirst: firstRuleResult,
              ruleCheckSecond: secondRuleResult as unknown as { passed: boolean; violations: Array<{ violation_level: string }> } | null,
              mlPrediction: developmentDemoModel ? null : mlPrediction,
              taskId,
            });
            // P2-T2：回写综合可信度数值评分（0-1）
            const numericConfidence = mlPrediction && !developmentDemoModel && typeof (mlPrediction as any).confidence_score === 'number'
              ? (mlPrediction as any).confidence_score as number : null;
            // ADV-1：回写 5 维 TrustScore 及维度明细
            const trustScore = mlPrediction && !developmentDemoModel && typeof (mlPrediction as any).trust_score === 'number'
              ? (mlPrediction as any).trust_score as number : null;
            const trustBreakdown = (mlPrediction as any)?.trust_score_breakdown ?? {};
            await decisionBinding.prepare(recommendationsToSave);
            analysisSnapshotScheduled = true;
            responsePersistenceActions.push(() => {
              const checked = finalPayload?.recommendations;
              assertWritableNow(taskId, Array.isArray(checked) ? checked : []);
              recommendationRepository.saveRecommendations(taskId, recommendationsToSave, decisionBinding.collect);
              recommendationRepository.bulkUpdateConfidence(taskId, confidenceLevel);
              if (numericConfidence !== null) recommendationRepository.bulkUpdateConfidenceScore(taskId, numericConfidence);
              if (mlPrediction && trustScore !== null) {
                recommendationRepository.bulkUpdateTrustScore(taskId, trustScore, JSON.stringify(trustBreakdown));
              }

              let shapConsistency: number | null = null;
              if (mlPrediction && !developmentDemoModel) {
                // A4/R8：只有生产资格模型才计算并保存 SHAP 引用一致性。
                const savedRecs = recommendationRepository.listRecommendationsByTask(taskId);
                const evidenceFields: string[] = [];
                for (const rec of savedRecs) {
                  try {
                    const arr = JSON.parse((rec as any).evidence_fields_json || '[]');
                    if (Array.isArray(arr)) evidenceFields.push(...(arr as string[]));
                  } catch { /* 忽略解析失败 */ }
                }
                const uniqueEvidence = [...new Set(evidenceFields)];
                const shapResult = computeShapConsistency(uniqueEvidence, mlPrediction.shap_json ?? null);
                shapConsistency = shapResult.consistency;
                const localEvidenceJson = JSON.stringify({
                  shap_consistency: shapResult.consistency,
                  shap_top_fields: shapResult.topShapFields,
                  suspect_citations: shapResult.suspectCitations,
                  computed_at: new Date().toISOString(),
                });
                recommendationRepository.bulkUpdateShapConsistency(taskId, shapResult.consistency, localEvidenceJson);
              }
              // A4：verifier 已停用，不存在 verification_score；未运行的验证永远不参与聚合。
              const aggConf = aggregateFinalConfidence({
                ml_confidence: numericConfidence,
                verification_score: null,
                shap_consistency: shapConsistency,
                self_check_bonus: null,   // P3-2 待实现
              });
              if (aggConf !== null) {
                recommendationRepository.bulkUpdateAggregatedConfidence(taskId, aggConf);
              }

              // P2-T5 + DR-7：写入分析快照（含规范书要求的全部字段）
              const mlMeta = mlPrediction && !developmentDemoModel ? JSON.parse(mlPrediction.prediction_json || '{}') : {};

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
                ml_model_version: developmentDemoModel ? null : mlPrediction?.model_version ?? null,
                ood_status: developmentDemoModel ? null : mlMeta.ood_status ?? (mlPrediction as any)?.ood_status ?? null,
                confidence_score: numericConfidence,
                // DR-7 新增字段
                raw_input_hash: rawInputHash,
                triggered_rules: triggeredRulesJson,
                llm_explanation: llmExplanationTruncated,
                physics_corrected_value: null, // 由 reverseInfer SLSQP 独立写入，此处留空
                diagnosis_json: _diagnosisJson, // P3-1：两段式诊断结论（验收③快照可验证）
                tool_trace_json: _toolTraceJson, // G7：工具调用轨迹（决策中心可审查）
                completion_json: decisionBinding.seal(snapshotId, completionEvidence,
                  _routingMode === 'hybrid' ? 'hybrid' : isLocalProvider ? 'online_local' : 'online_cloud', 'restored', firstRuleEvidenceStatus),
              });
            });
          } else if (task.task_type === TaskType.REVIEW_DIAGNOSIS) {
            // F8：复盘诊断的正确产物是“结构化诊断”，不是伪装成参数调整建议。
            // 仍写决策快照并推进状态机，使专家可在决策中心审阅诊断卡。
            _anyRecommendationSaved = true;
            const reviewPayload = finalPayload as unknown as V2ResponsePayload;
            const reviewDiagnosis = JSON.stringify({
              review_diagnosis: true,
              summary: reviewPayload.result_summary,
              diagnostic_findings: reviewPayload.diagnostic_findings ?? [],
              risk_analysis: reviewPayload.risk_analysis,
              explanations: reviewPayload.explanations,
              self_check: reviewPayload.self_check,
            });
            _diagnosisJson = reviewDiagnosis;
            analysisSnapshotScheduled = true;
            responsePersistenceActions.push(() => {
              const mlMeta = mlPrediction && !developmentDemoModel ? JSON.parse(mlPrediction.prediction_json || '{}') : {};
              auditRepository.createDecisionSnapshot({
                snapshot_id: snapshotId,
                task_id: taskId,
                desens_version: String(activeTemplateId ?? ''),
                prompt_template_code: activeTemplate.template_code,
                prompt_version_no: parseInt(String(activeTemplate.active_version_no), 10) || 1,
                rule_version: null,
                ml_model_version: developmentDemoModel ? null : mlPrediction?.model_version ?? null,
                ood_status: developmentDemoModel ? null : mlMeta.ood_status ?? (mlPrediction as any)?.ood_status ?? null,
                confidence_score: !developmentDemoModel && typeof (mlPrediction as any)?.confidence_score === 'number' ? (mlPrediction as any).confidence_score : null,
                raw_input_hash: rawInputHash,
                triggered_rules: firstRuleResult.violations.length > 0
                  ? JSON.stringify(firstRuleResult.violations.map(v => ({ rule_code: (v as any).rule_code ?? v.field_code ?? 'UNKNOWN', violation_level: v.violation_level ?? 'unknown' })))
                  : null,
                llm_explanation: reviewPayload.explanations?.model_reasoning_summary?.slice(0, 2000) || reviewPayload.result_summary.slice(0, 2000),
                physics_corrected_value: null,
                diagnosis_json: reviewDiagnosis,
                tool_trace_json: _toolTraceJson,
                completion_json: decisionBinding.seal(snapshotId, completionEvidence,
                  _routingMode === 'hybrid' ? 'hybrid' : isLocalProvider ? 'online_local' : 'online_cloud', 'review', firstRuleEvidenceStatus),
              });
            });
          }
        } else if (_anyRecommendationSaved) {
          callStatus = CallStatus.SUCCESS;
        } else {
          callStatus = CallStatus.FAILED;
          const preview = localGuard ? '本机参考响应不展示原文' : contentToParse.slice(0, 120).replace(/\n/g, ' ');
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
      errorMessage = _emptyContentDiagnosis
        || '模型已返回响应，但本次内容未能解析出任何可用的结构化建议（已自动纠正并重试仍失败）。任务不会进入待决策，请点击「重试」重新调用；若反复出现，请检查 Prompt 模板格式要求或更换模型。';
    }
    } catch (error) {
      const previewRejected = error instanceof OutboundPreviewRejectedError;
      return finishCreatedAuditAsFailure({
        success: false,
        request_id: requestId,
        call_status: previewRejected ? CallStatus.CANCELLED : CallStatus.FAILED,
        audit_id: audit.id,
        error_message: previewRejected
          ? (error as Error).message
          : `模型调用异常: ${(error as Error).message || String(error)}`,
        duration_ms: Date.now() - startTime,
      });
    }

    const durationMs = Date.now() - startTime;
    if (callStatus === CallStatus.SUCCESS && !isLocalProvider) deferredDpBudgetUnits += 1;
    if (callStatus === CallStatus.SUCCESS && _anyRecommendationSaved && !analysisSnapshotScheduled) {
      responsePersistenceActions.push(() => auditRepository.createDecisionSnapshot({
        snapshot_id: snapshotId, task_id: taskId,
        prompt_template_code: activeTemplate.template_code,
        prompt_version_no: parseInt(String(activeTemplate.active_version_no), 10) || 1,
        raw_input_hash: rawInputHash, diagnosis_json: _diagnosisJson, tool_trace_json: _toolTraceJson,
        completion_json: decisionBinding.seal(snapshotId, completionEvidence,
          _routingMode === 'hybrid' ? 'hybrid' : isLocalProvider ? 'online_local' : 'online_cloud', 'graph', firstRuleEvidenceStatus),
      }));
    }

    const persistOperationalSideEffects = () => {
      if (deferredDpBudgetUnits > 0) this.consumeDpBudgetStrict(deferredDpBudgetUnits);

      // GD-5：血缘与 routing_mode 也是模型调用结果的一部分。多模型模式下必须
      // 与聚合 CAS 同事务，聚合失败时由 SQLite 外层事务整体回滚。
      try {
        const { aiInferenceLineageRepository: lineageRepository } = require('../repositories/ai-inference-lineage-repository') as typeof import('../repositories/ai-inference-lineage-repository');
        const routePath: import('../shared/types/ai-envelope').BrainType[] = _escalated
          ? ['xgboost', 'local_llm', 'cloud_llm']
          : (isLocalProvider ? ['xgboost', 'local_llm'] : ['xgboost', 'cloud_llm']);
        lineageRepository.create({
          task_id: taskId,
          snapshot_id: snapshotId,
          routing_mode: _routingMode,
          route_path: routePath,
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
      } catch (error) {
        log.warn(`[ExternalModelCallService] AI 血缘写入失败: ${(error as Error).message}`);
      }

      try {
        getDatabase().prepare('UPDATE analysis_tasks SET routing_mode = ? WHERE id = ?').run(_routingMode, taskId);
      } catch (error) {
        log.warn(`[ExternalModelCallService] routing_mode 写入失败: ${(error as Error).message}`);
      }
    };

    const responseUnit: ModelResponsePersistenceUnit = {
      outcome: callStatus === CallStatus.SUCCESS ? 'succeeded' : 'failed',
      persistArtifacts: () => {
        // A comparison can await a local prediction or a multi-provider commit.
        // Consent, caller and endpoint must still be the ones bound to this result.
        if (responsePersistenceActions.length) localGuard?.check();
        for (const persist of responsePersistenceActions) persist();
        persistOperationalSideEffects();
      },
      persistCallMetadata: () => {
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
      },
      persistBusinessAudit: () => {

      if (callStatus === CallStatus.SUCCESS) {
      // GD-4 Stage 3 · 8.8 语料自动采集——每次成功的调用都写入 T4（越早蓄水越好）
      // 仅采集云端路径（本地路径的原始数据不进入脱敏态语料库）
      if (!isLocalProvider && !responsePayload?.truncated) {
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
          ...completionAuditDetail(responsePayload,attemptResult?.completion,_recCountThisCall),
          decision_evidence: createDecisionEvidence(true),
        }),
      });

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
          attempt_count: attemptCount,
          decision_evidence: createDecisionEvidence(false, ['external_model_response']),
        }),
      });

      }
      },
    };
    signal?.throwIfAborted();
    if (opts?.persistenceStage) {
      opts.persistenceStage.units.push(responseUnit);
    } else {
      commitModelResponseAtomically({
        taskId,
        operatorName,
        suppressFinalTransition: !!opts?.suppressFinalTransition,
        unit: responseUnit,
      });
    }

    return {
      success: callStatus === CallStatus.SUCCESS,
      request_id: requestId,
      call_status: callStatus,
      audit_id: audit.id,
      response: responsePayload || undefined,
      error_message: errorMessage || undefined,
      duration_ms: durationMs,
      transport_diagnostic: attemptResult?.diag,
      attempt_count: attemptCount,
      recommendation_count: _recCountThisCall,
      decision_evidence: createDecisionEvidence(callStatus === CallStatus.SUCCESS,
        callStatus === CallStatus.SUCCESS ? [] : ['external_model_response']),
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
  async callMultiModel(taskId: number, operatorName: string, providerIds: string[], requestOutboundReview = false,
    origin = captureTaskReferenceOrigin(taskId, providerIds)): Promise<ModelCallResult> {
    return runWatchedModelCall(taskId, () => this.runMultiModelCall(taskId, operatorName, providerIds, requestOutboundReview, origin));
  }

  private async runMultiModelCall(taskId: number, operatorName: string, providerIds: string[], requestOutboundReview: boolean,
    origin: TaskReferenceOrigin | null): Promise<ModelCallResult> {
    const signal = currentModelCallSignal(taskId);
    const startTime = Date.now();
    const requestId = uuidv4();

    // 许可证守卫：多模型并行调度
    try {
      const { licenseService } = require('./license-service') as typeof import('./license-service');
      licenseService.requireFeature('multi.model.dispatch');
    } catch (e) {
      taskStateMachine.finalizeModelCall(taskId, 'failed', operatorName);
      return { success: false, request_id: requestId, call_status: CallStatus.FAILED, audit_id: 0,
        error_message: `多模型并行调度需要授权（multi.model.dispatch）：${(e as Error).message}`, duration_ms: Date.now() - startTime };
    }

    const ids = [...new Set(providerIds.filter(Boolean))];
    if (ids.length < 2) {
      // 退化为单发（不应发生；前端已分流，此处兜底）
      return this.callExternalModel(taskId, operatorName, { forceProviderId: ids[0], requestOutboundReview }, origin);
    }

    const { modelConfigService: _mcs } = require('./model-config-service') as typeof import('./model-config-service');
    const persistenceStage: ModelResponsePersistenceStage = { units: [] };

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
        const _dp = readOutboundPrivacyBudget();
        if (_dp.remaining < _cloudCount * _per) {
          taskStateMachine.finalizeModelCall(taskId, 'failed', operatorName);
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

    // ── 串行调每个 provider；响应产物与仲裁行均暂存到聚合终态事务 ───────────────
    const perModel: Array<{
      providerId: string;
      modelKey: string;
      recCount: number;
      status: 'success' | 'failed';
      errorMessage: string | null;
    }> = [];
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
          requestOutboundReview,
          suppressFinalTransition: true,
          recommendationTag: { source_provider_id: pid, source_model_name: modelName },
          persistenceStage,
        }, origin);
      } catch (e) {
        res = { success: false, request_id: requestId, call_status: CallStatus.FAILED, audit_id: 0,
          error_message: (e as Error).message || '调用异常', duration_ms: 0, recommendation_count: 0 };
      }
      signal?.throwIfAborted();
      const recCount = res.recommendation_count ?? 0;
      if (recCount > 0) anySaved = true;
      perModel.push({
        providerId: pid,
        modelKey: modelName,
        recCount,
        status: res.success && recCount > 0 ? 'success' : 'failed',
        errorMessage: res.error_message ?? null,
      });
    }

    // ── 聚合收尾：≥1 模型落了建议 → 待决策；否则可重试失败态 ───────────────────
    const durationMs = Date.now() - startTime;
    const allCancelled = persistenceStage.units.length > 0 && persistenceStage.units.every(unit=>unit.outcome==='cancelled');
    const aggregateOutcome = anySaved ? 'succeeded' : allCancelled ? 'cancelled' : 'failed';
    try {
      commitStagedModelResponsesAtomically({
        taskId,
        outcome: aggregateOutcome,
        operatorName,
        stage: persistenceStage,
        persistAggregate: () => {
        const rows = perModel.map(pm => ({
          ...pm,
          rowId: taskRepository.insertModelArbitration({
            task_id: taskId,
            provider_id: pm.providerId,
            model_name: pm.modelKey,
            status: pm.status,
            recommendation_count: pm.recCount,
            error_message: pm.errorMessage,
            dispatch_round: requestId,
          }),
        }));

        // 3 维仲裁读取的是本事务刚写入的建议；仲裁异常降级为逐条决策，不破坏原子收口。
        try {
          const allRecs = recommendationRepository.listRecommendationsByTask(taskId);
          const { computeArbitration } = require('./model-arbitration') as typeof import('./model-arbitration');
          const arbInputs = rows
            .filter(pm => pm.recCount > 0)
            .map(pm => ({
              model_key: pm.modelKey,
              recommendations: allRecs
                .filter(r => (r as { source_model_name?: string | null }).source_model_name === pm.modelKey)
                .map(r => ({ action_target_code: r.action_target_code, suggested_range_min: r.suggested_range_min, suggested_range_max: r.suggested_range_max })),
              confidence_score: null as number | null,
            }));
          const arbMap = computeArbitration(arbInputs);
          for (const pm of rows) {
            const a = arbMap.get(pm.modelKey);
            if (a && a.arbitration_score !== null) {
              taskRepository.updateModelArbitration(pm.rowId, a.arbitration_score, a.breakdown ? JSON.stringify(a.breakdown) : null);
            }
          }
        } catch { /* 仲裁算法失败不阻断：已落库建议仍可逐条决策 */ }

        auditRepository.writeAuditLog({
          action_code: anySaved ? 'MULTI_MODEL_DISPATCH_SUCCEEDED' : allCancelled ? 'MULTI_MODEL_DISPATCH_CANCELLED' : 'MULTI_MODEL_DISPATCH_FAILED',
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: operatorName,
          detail_json: JSON.stringify(anySaved
            ? { request_id: requestId, models: perModel.map(p => ({ model: p.modelKey, rec: p.recCount })) }
            : { request_id: requestId, provider_count: ids.length }),
        });
        },
      });
    } catch (error) {
      // 聚合 CAS/仲裁/调度审计失败时，外层事务已经回滚建议、快照、DP、血缘、
      // routing_mode 与终态。真实 provider 调用的生命周期元数据仍必须单独收尾，
      // 否则此前已建立的 external_call_audits 会永久停在 SENDING。
      getDatabase().transaction(() => {
        for (const unit of persistenceStage.units) unit.persistCallMetadata();
      })();
      throw error;
    }

    if (anySaved) {
      return { success: true, request_id: requestId, call_status: CallStatus.SUCCESS, audit_id: 0,
        duration_ms: durationMs, recommendation_count: perModel.reduce((s, p) => s + p.recCount, 0) };
    } else {
      // V6.4 B2：此前这里返回一句与真实原因完全无关的固定文案（"检查模型配置 / Prompt
      // 模板格式"），而每个模型的真实失败原因只写进 `task_model_arbitration`，用户看不到。
      // 实机上云端分析被 C5 成本门拦下时，用户拿到的就是这条无关指引，排查方向被带偏。
      // 成本门虽已删除，但这一层仍会吞掉**下一个**阻断码，属独立缺陷，故单独修：
      // 把逐模型的真实 errorMessage 去重后按 provider 列出，固定文案退化为兜底。
      const reasons: string[] = [];
      const seen = new Set<string>();
      for (const unit of perModel) {
        const message = (unit.errorMessage || '').trim();
        if (!message) continue;
        const line = `${unit.modelKey || unit.providerId}：${message}`;
        if (seen.has(line)) continue;
        seen.add(line);
        reasons.push(line);
      }
      const detail = reasons.length
        ? `所有所选模型均未产出可用建议。逐模型原因：${reasons.join('；')}`
        : '所有所选模型均未产出可用建议，且未回传任何原因——请查看审计中心的外发记录定位。';
      return { success: false, request_id: requestId, call_status: allCancelled ? CallStatus.CANCELLED : CallStatus.FAILED, audit_id: 0,
        error_message: `${detail} 任务不会进入待决策，可点击「重试」重新调用。`,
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
        log.warn(`[Canary] 任务 #${taskId} 外发文本命中 ${_scan.hits.length} 处敏感内容（warn 模式放行）`);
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
      log.warn(`[Canary] 扫描异常（warn 模式放行）: ${(e as Error).message}`);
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
    const lines: string[] = ['【上一步模型诊断结论（待证据核查 · 请针对以下主因开方）】'];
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
    previewSession: OutboundPreviewSession;
    messages: Array<{ role: string; content: string }>;
    graphDiagnosis?: boolean;
    graphDiagnosisAliases?: string[];
    apiModelName: string; apiMaxTokens: number;
    snapshotId: string; taskType: string;
    promptTemplateCode?: string; promptVersionNo?: number;
    systemPrompt?: string; desensitizedPrompt?: string;
    deferDpBudgetConsumption?: () => void;
  }): Promise<{
    diagnosisBlock: string; diagnosisJson: string | null; degraded: boolean; degradeReason?: string;
    degradeCode?: string; completionEvidence: { finishReason: string | null; usage: Record<string, unknown> | null };
  }> {
    let completionEvidence: { finishReason: string | null; usage: Record<string, unknown> | null } = { finishReason: null, usage: null };
    const FAIL = (reason: string, code = 'STAGE1_FAILED') => ({
      diagnosisBlock: '', diagnosisJson: null, degraded: true, degradeReason: reason,
      degradeCode: code, completionEvidence,
    });
    try {
      const headers = buildProviderHeaders(this.config);
      const body = buildProviderRequestBody(this.config, {
        model: args.apiModelName,
        messages: args.messages,
        // 诊断段正文本身短，压低上限可根治截断——但**推理型模型例外**：
        // 它的思维链也吃这份预算，压小＝正文一个字都轮不上（J50 的同一个坑）。
        maxTokens: isReasoningModel({ model_name: args.apiModelName })
          ? args.apiMaxTokens : Math.min(args.apiMaxTokens, 2048),
        temperature: 0.3,
        stream: true,
      });

      const retryConfig = loadRetryConfig();
      let attempt: Awaited<ReturnType<typeof executeHttpAttempt>> | null = null;
      for (let i = 0; i <= retryConfig.maxRetries; i++) {
        attempt = await executeGuardedOutboundAttempt(args.taskId, args.isLocalProvider, args.previewSession,
          'two_stage_diagnosis', this.config.endpoint_url, headers, body, this.config.timeout_ms);
        if (attempt.ok || !attempt.isRetryable) break;
        if (i < retryConfig.maxRetries) {
          const d = Math.min(retryConfig.baseDelayMs * Math.pow(2, i), 30000);
          await sleep(Math.max(0, Math.round(d)));
        }
      }
      if (attempt?.completion) {
        completionEvidence = {
          finishReason: attempt.completion.finishReason ?? null,
          usage: attempt.completion.usage ?? null,
        };
      }
      if (!attempt || !attempt.ok || !attempt.responseText) {
        return FAIL(`Stage1 HTTP 失败: ${attempt?.httpStatus ?? attempt?.thrownError?.message ?? 'unknown'}`);
      }

      // 数据已发往云端 → 如实计 DP（即便后续诊断解析失败也不隐瞒）
      if (!args.isLocalProvider) {
        if (args.deferDpBudgetConsumption) args.deferDpBudgetConsumption();
        else this.consumeDpBudget();
      }

      let content = attempt.responseText;
      try {
        const rj = JSON.parse(attempt.responseText) as Record<string, unknown>;
        const ch = rj.choices as Array<{ message?: { content?: string } }> | undefined;
        if (ch?.[0]?.message?.content) content = ch[0].message.content;
      } catch { /* 原样使用 */ }

      const diag = this.parseDiagnosis(content);
      if (!diag) {
        // 正文为空时"解析失败"是错的归因——先问形态（同 J50）。
        const _shapeMsg = diagnoseEmptyCompletion(attempt.completion, args.apiMaxTokens);
        const _budgetExhausted = attempt.completion.finishReason === 'length' || isBudgetExhausted(attempt.completion);
        const _failure = _shapeMsg ? 'Stage1 诊断未产出：' + _shapeMsg
          : _budgetExhausted ? 'Stage1 图谱诊断输出被预算截断（finish_reason=length），请提高该模型的最大输出 Token 后重新提交'
            : 'Stage1 诊断 JSON 解析失败';
        return FAIL(_failure,
          _budgetExhausted ? 'STAGE1_COMPLETION_BUDGET_EXHAUSTED' : 'STAGE1_DIAGNOSIS_PARSE_FAILED');
      }
      if (args.graphDiagnosis) {
        const { isGraphDiagnosisInScope } = require('./outbound/graph-diagnosis-contract') as typeof import('./outbound/graph-diagnosis-contract');
        if (!isGraphDiagnosisInScope(diag, args.messages, args.graphDiagnosisAliases)) return FAIL('Stage1 图谱诊断结构或别名范围不合法', 'STAGE1_GRAPH_DIAGNOSIS_OUT_OF_SCOPE');
      }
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

      return { diagnosisBlock: this.buildDiagnosisBlock(diag), diagnosisJson, degraded: false, completionEvidence };
    } catch (e) {
      if (e instanceof OutboundPreviewRejectedError) throw e;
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
    allowedEvidenceFieldCodes: readonly string[];
    previewSession: OutboundPreviewSession;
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
      const headers = buildProviderHeaders(this.config);
      const retryConfig = loadRetryConfig();

      for (let round = 1; round <= MAX_ROUNDS; round++) {
        // 构造本轮消息：base + 工具说明 + 此前累积的工具结果
        const roundMessages = args.baseMessages.map(m => ({ role: m.role, content: m.content }));
        const lastIdx = roundMessages.length - 1;
        roundMessages[lastIdx].content +=
          '\n\n' + toolInstruction + (accumulated.length ? '\n\n' + accumulated.join('\n\n') : '');

        // 出境前兜底清洗整组消息（base 含未清洗 userContent，与金丝雀扫同一文本对齐）
        scrubMessagesForOutbound(args.taskId, roundMessages, args.isLocalProvider);

        // 金丝雀闸（云端）：本轮出境文本——命中阻断则整体中止（带已积累结果块）
        const g = this.runCanaryGate(args.taskId, args.operatorName, args.requestId, args.isLocalProvider,
          roundMessages.map(m => m.content).join('\n'), args.startTime);
        if (g) return { toolBlock: accumulated.join('\n\n'), trace, cancelled: g };

        // HTTP 调用（工具请求体量小，max_tokens 上限低，根治截断）
        const body = buildProviderRequestBody(this.config, {
          model: args.apiModelName,
          messages: roundMessages,
          // 同上：工具请求体量小，但推理型模型的思维链不小。
          maxTokens: isReasoningModel({ model_name: args.apiModelName })
            ? args.apiMaxTokens : Math.min(args.apiMaxTokens, 1024),
          temperature: 0.2,
          stream: true,
        });
        let attempt: Awaited<ReturnType<typeof executeHttpAttempt>> | null = null;
        for (let i = 0; i <= retryConfig.maxRetries; i++) {
          attempt = await executeGuardedOutboundAttempt(args.taskId, args.isLocalProvider, args.previewSession,
            `tool_round_${round}`, this.config.endpoint_url, headers, body, this.config.timeout_ms);
          if (attempt.ok || !attempt.isRetryable) break;
          if (i < retryConfig.maxRetries) {
            await sleep(Math.max(0, Math.round(Math.min(retryConfig.baseDelayMs * Math.pow(2, i), 30000))));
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
          const r = executeTool(req.tool, req.args, { taskId: args.taskId, isLocalProvider: args.isLocalProvider,
            allowedEvidenceFieldCodes: args.allowedEvidenceFieldCodes });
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
      if (e instanceof OutboundPreviewRejectedError) {
        return {
          toolBlock: accumulated.join('\n\n'), trace,
          cancelled: {
            success: false,
            request_id: args.requestId,
            call_status: CallStatus.CANCELLED,
            audit_id: 0,
            error_message: (e as Error).message,
            duration_ms: Date.now() - args.startTime,
          },
        };
      }
      log.warn(`[G7 ToolLoop] 工具回路异常（降级，不阻断主管线）: ${(e as Error).message}`);
      return { toolBlock: accumulated.join('\n\n'), trace };
    }
  }

  /**
   * G6: 消耗一次 DP 预算，更新 app_settings 计数
   */
  private consumeDpBudgetStrict(units = 1): void {
    if (!Number.isInteger(units) || units <= 0) return;
    const today = new Date().toISOString().slice(0, 10);
    const lastDate = settingsRepository.get('dp_budget_last_date') || '';
    let used = parseInt(settingsRepository.get('dp_budget_used_today') || '0', 10);
    if (isNaN(used) || lastDate !== today) {
      used = 0;
      settingsRepository.set('dp_budget_last_date', today);
    }
    settingsRepository.set('dp_budget_used_today', String(used + units));
  }

  private consumeDpBudget(): void {
    try {
      this.consumeDpBudgetStrict(1);
    } catch (e) {
      log.warn(`[ExternalModelCallService] consumeDpBudget failed:: ${e}`);
    }
  }


  // 注：方案① 后 ML 直接消费原始数据，预测值已在真实物理空间，原 restoreMLPredictions
  // 逆变换已不再需要，故移除。脱敏仅用于外部 LLM 调用路径（见 buildMLContextBlock）。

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

}

export const externalModelCallService = new ExternalModelCallService();
