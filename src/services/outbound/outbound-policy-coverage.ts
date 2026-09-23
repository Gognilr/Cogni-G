import { getDatabase } from '../../main/database';
import { listOutboundIdentityMappings } from './outbound-identity-projection';

export interface OutboundPolicyCoverageIssue {
  field_code: string;
  field_name: string;
  reason: string;
  required_role: string;
}

const SUPPORTED_FIELD_STRATEGIES = new Set([
  'P0_BLOCK', 'P1_DEVIATION', 'P2_AFFINE', 'P3_PASS', 'P3_ALIAS', 'STAT_PERTURB',
  'DIMENSIONLESS', 'BUCKINGHAM_PI', 'FPE_PSEUDONYM', 'HMAC_PSEUDONYM',
]);
const REQUIRED_ROLE = '系统管理员（维护字段分级与脱敏策略）';

/** Fail closed when a field alias in the exact outgoing request has no active classification or applied strategy. */
export function inspectOutboundPolicyCoverage(taskId: number, outboundPayload: unknown): OutboundPolicyCoverageIssue[] {
  const db = getDatabase();
  const serialized = typeof outboundPayload === 'string' ? outboundPayload : JSON.stringify(outboundPayload);
  if (typeof serialized !== 'string') {
    return [{ field_code: '(请求体)', field_name: '完整请求体', reason: '请求体无法序列化，策略覆盖无法核验', required_role: REQUIRED_ROLE }];
  }

  const codesByAlias = new Map<string, { fieldCode: string; fieldName: string }>();
  for (const mapping of listOutboundIdentityMappings(taskId)) {
    if (mapping.kind === 'field_code') {
      codesByAlias.set(mapping.outbound_value, { fieldCode: mapping.local_value, fieldName: mapping.label });
    }
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_field_mappings'").get()) {
    const aliases = db.prepare(`SELECT original_field_code, original_field_name, desensitized_value
      FROM task_field_mappings WHERE task_id=? AND strategy_type='FIELD_ALIAS' ORDER BY id`).all(taskId) as Array<{
        original_field_code: string; original_field_name: string; desensitized_value: string;
      }>;
    for (const row of aliases) {
      if (row.desensitized_value) codesByAlias.set(row.desensitized_value, {
        fieldCode: row.original_field_code,
        fieldName: row.original_field_name || row.original_field_code,
      });
    }
  }

  const candidates = [...codesByAlias.entries()]
    .filter(([alias]) => serialized.includes(alias))
    .map(([, mapping]) => mapping);
  const uniqueCandidates = [...new Map(candidates.map(item => [item.fieldCode, item])).values()];
  const issues: OutboundPolicyCoverageIssue[] = [];
  for (const candidate of uniqueCandidates) {
    const classification = db.prepare(`SELECT classification, external_send_allowed, enabled
      FROM field_classification WHERE field_code=?`).get(candidate.fieldCode) as {
        classification: string; external_send_allowed: number; enabled: number;
      } | undefined;
    let reason: string | null = null;
    if (!classification || !['A', 'B', 'C'].includes(String(classification.classification).toUpperCase())) {
      reason = '字段尚未登记有效的 A/B/C 分级';
    } else if (Number(classification.enabled ?? 1) !== 1) {
      reason = '字段分级已停用';
    } else if (![0, 1].includes(Number(classification.external_send_allowed))) {
      reason = '字段缺少明确的外发许可结论';
    } else {
      const applied = db.prepare(`SELECT strategy_type FROM task_field_mappings
        WHERE task_id=? AND original_field_code=? AND strategy_type != 'FIELD_ALIAS'
        ORDER BY id DESC LIMIT 1`).get(taskId, candidate.fieldCode) as { strategy_type: string } | undefined;
      if (!applied || !SUPPORTED_FIELD_STRATEGIES.has(applied.strategy_type)) {
        reason = '本次任务没有已应用且受支持的脱敏策略映射';
      } else if (Number(classification.external_send_allowed) === 0 && applied.strategy_type !== 'P0_BLOCK') {
        reason = '字段禁止外发，但本次缺少屏蔽策略映射';
      }
    }
    if (reason) {
      issues.push({
        field_code: candidate.fieldCode,
        field_name: candidate.fieldName,
        reason,
        required_role: REQUIRED_ROLE,
      });
    }
  }
  return issues;
}
