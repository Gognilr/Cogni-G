/**
 * 模型响应处理：**直连与离线导入共用的唯一实现**。
 *
 * 与 `outbound-request-builder` 是同一件事的另一半。发出去的内容统一了，收回来的
 * 若各解析各的，结果照样不一致——旧的网关就是自己解析 JSON、自己校验字段码，
 * 于是同一份响应在两条路上走两套契约。现在解析只发生在这里一处。
 *
 * 链条与直连原先内联的那段逐字一致：
 *   parseResponsePayload → C5 响应证据门 → LLM 输出策略 → 脱敏还原（内含第二道规则）
 *   → 硬违规过滤 → parseRecommendations
 *
 * ⚠ 不写业务事实、建议或决策快照、不改任务状态：那些是两条路各自的事
 * （直连要写审计与快照，离线导入要走它自己的状态机）。这里只负责"把文本变成候选建议"。
 */
import { v2ProtocolAdapter, V2ResponsePayload } from '../v2-protocol-adapter';
import { desensitizationPipeline } from '../desensitization-pipeline';
import { applyLlmOutputPolicy } from '../llm-output-policy-service';
import { auditRepository } from '../../repositories/audit-repository';
import { validateC5StructuredResponse, type C5EvidenceReference } from './c5-outbound-gate';
import { filterHardViolations } from './outbound-scrub';
import { restoreOutboundIdentityPayload } from './outbound-identity-projection';
import { restoreEchoedDesensitizedValues } from './outbound-value-echo-restore';
import { restoreRecommendationNarrativeCoordinates } from './outbound-narrative-coordinates';
import type { OfflineRestorationSnapshot } from './offline-restoration-snapshot';

export interface CompletionProcessBlocked {
  ok: false;
  reasonCode: string;
  message: string;
  missingEvidence: string[];
  ruleStatus: 'passed' | 'failed';
}

export interface CompletionProcessed {
  ok: true;
  /** 模型响应解析结果为空（不是错误：空响应的归因由调用方按 finish_reason 判） */
  empty: boolean;
  responsePayload: V2ResponsePayload | null;
  restoredJson: Record<string, unknown> | null;
  secondRuleResult: unknown;
  recommendations: ReturnType<typeof v2ProtocolAdapter.parseRecommendations>;
}

/**
 * 处理一次模型响应文本。
 *
 * @param contentToParse 模型输出正文（已从 API 外层信封里取出来的那一段）
 */
export function processOutboundCompletion(input: {
  taskId: number;
  contentToParse: string;
  contextPackage: unknown;
  c5AllowedEvidenceFieldCodes: string[];
  c5EvidenceRefs: C5EvidenceReference[];
  c5ContextHash: string | null;
  restorationSnapshot?: OfflineRestorationSnapshot;
  requestId: string;
  operatorName: string;
}): CompletionProcessed | CompletionProcessBlocked {
  const { taskId, contentToParse, contextPackage, requestId, operatorName, restorationSnapshot } = input;

  let responsePayload = v2ProtocolAdapter.parseResponsePayload(contentToParse);
  if (responsePayload) {
    // V6.2 C5：响应只能引用外发前已登记的字段/证据。模型自造的 evidence id
    // 不得进入 restore 或推荐落库；缺少证据可以降级，但非法引用必须先阻断。
    const c5Check = validateC5StructuredResponse(
      responsePayload,
      input.c5AllowedEvidenceFieldCodes,
      input.c5EvidenceRefs,
    );
    if (!c5Check.valid) {
      const reason = c5Check.invalid_evidence_refs.length > 0
        ? 'C5_RESPONSE_EVIDENCE_REFERENCE_NOT_REGISTERED'
        : (c5Check.errors[0] || 'C5_RESPONSE_SCHEMA_INVALID');
      try {
        auditRepository.writeAuditLog({
          action_code: 'C5_RESPONSE_EVIDENCE_BLOCKED',
          action_target_type: 'analysis_task', action_target_id: taskId, operator_name: operatorName,
          detail_json: JSON.stringify({
            request_id: requestId,
            reason_code: reason,
            errors: c5Check.errors,
            invalid_evidence_refs: c5Check.invalid_evidence_refs,
            missing_evidence_count: c5Check.missing_evidence_count,
            c5_context_hash: input.c5ContextHash,
          }),
        });
      } catch { /* 审计失败不得掩盖响应阻断 */ }
      return {
        ok: false, reasonCode: reason,
        message: `C5 响应证据门阻断：${c5Check.errors.join('、')}`,
        missingEvidence: ['c5_registered_evidence_reference'],
        ruleStatus: 'passed',
      };
    }

    // O1：模型输出先经用途分类与自造数值启发式处理；策略元数据仅随审计/展示流转，
    // 不会把任何模型文本写入 task_* 事实表。正式候选仍须经过 restore 白名单和双规则门。
    responsePayload = applyLlmOutputPolicy(
      responsePayload as unknown as Record<string, unknown>,
      contextPackage,
    ).payload as unknown as V2ResponsePayload;
  }

  if (!responsePayload) {
    return { ok: true, empty: true, responsePayload: null, restoredJson: null, secondRuleResult: null, recommendations: [] };
  }

  let restoredResult: ReturnType<typeof desensitizationPipeline.restore>;
  try {
    // V6.8 Z1 ⑳：先把出境代号还原为本地字段编码/名称，数值还原与第二道规则校验才对得上字段。
    responsePayload = restoreOutboundIdentityPayload(taskId, responsePayload, restorationSnapshot?.identities);
    restoredResult = desensitizationPipeline.restore(taskId, responsePayload as unknown as Record<string, unknown>, operatorName, restorationSnapshot?.fieldMappings);
  } catch (secondRuleErr) {
    return {
      ok: false, reasonCode: 'SECOND_RULE_EXECUTION_FAILED',
      message: `第二道规则校验执行失败：${(secondRuleErr as Error).message}`,
      missingEvidence: ['second_rule_check', 'recommendation_verifier'],
      ruleStatus: 'failed',
    };
  }

  const secondRuleResult = restoredResult.rule_check;
  if ((secondRuleResult as unknown as { determinate?: boolean }).determinate === false) {
    return {
      ok: false, reasonCode: 'SECOND_RULE_INDETERMINATE',
      message: (secondRuleResult as unknown as { summary?: string }).summary || '第二道规则校验未形成确定结论，已阻断建议落库',
      missingEvidence: ['second_rule_check'],
      ruleStatus: 'failed',
    };
  }

  // ㉞：结构化数值已由管线还原；自由文本里模型原样引用的脱敏数值此时才换回真值（排在最后，不会被二次反变换）。
  const filteredPayload = (secondRuleResult as unknown as { passed: boolean }).passed
    ? restoredResult.restored_json
    : filterHardViolations(restoredResult.restored_json, secondRuleResult as unknown as { violations: Array<{ field_code: string; violation_level: string }> });
  // DEF-6: original-value echoes outside recommendations retain their existing path.
  // Recommendation text is field-scoped; global echoes must not alter another field's
  // newly proposed endpoints before/after their verified coordinate association.
  let finalPayload: Record<string, unknown>;
  try {
    const echoed = restoreEchoedDesensitizedValues(taskId, { ...filteredPayload, recommendations: [] }, restorationSnapshot?.fieldMappings);
    finalPayload = restoreRecommendationNarrativeCoordinates(taskId,
      responsePayload as unknown as Record<string, unknown>, { ...echoed, recommendations: filteredPayload.recommendations }, operatorName, restorationSnapshot?.fieldMappings);
  } catch (error) {
    return { ok: false, reasonCode: 'NARRATIVE_COORDINATE_REVIEW_FAILED',
      message: `建议说明的本地数值复核失败：${(error as Error).message}`,
      missingEvidence: ['narrative_coordinate_review'], ruleStatus: 'failed' };
  }

  const recommendations = v2ProtocolAdapter.parseRecommendations(finalPayload as unknown as V2ResponsePayload);

  return {
    ok: true, empty: false,
    responsePayload,
    restoredJson: finalPayload as unknown as Record<string, unknown>,
    secondRuleResult,
    recommendations,
  };
}
