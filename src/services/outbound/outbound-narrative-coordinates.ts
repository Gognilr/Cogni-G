/** DEF-6: recommendation-local narrative coordinates, after both safety gates. */
import { getDatabase } from '../../main/database';
import { auditRepository } from '../../repositories/audit-repository';
import { desensitizationPipeline } from '../desensitization-pipeline';
import type { FabricatedValueFlag } from '../llm-output-policy-service';

type Obj = Record<string, unknown>;
const object = (value: unknown): Obj => value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : {};
const NUMBER = '[-+]?\\d+(?:\\.\\d+)?(?:e[-+]?\\d+)?';
// Identifiers are consumed whole, as in O1; never split ROT2 / F_xxx / rule IDs.
const TOKENS = /[A-Za-z_][A-Za-z0-9_]*|(?<![\d.])[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;
const PENDING = '[待本地证据复核]';
const numeric = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !new RegExp(`^${NUMBER}$`, 'i').test(value.trim())) return null;
  const n = parseFloat(value); return Number.isFinite(n) ? n : null;
};
const normalizeUnit = (value: unknown): string => String(value ?? '').trim().replace(/°C/gi, '℃');

interface Mapping { original_field_code: string; original_field_name: string; original_value: string | null; desensitized_value: string; strategy_type: string }

/** Only this recommendation's target field may supply an original-value echo. */
function fieldEchoes(rows: readonly Mapping[], fieldCode: string): Map<number, number> {
  const candidates = new Map<number, Set<number>>();
  for (const row of rows) {
    if (row.original_field_code !== fieldCode || ['FIELD_ALIAS', 'P3_ALIAS'].includes(row.strategy_type)) continue;
    const sent = numeric(row.desensitized_value);
    const local = numeric(desensitizationPipeline.decryptFieldValue(row.original_value ?? ''));
    if (sent === null || local === null) continue;
    const values = candidates.get(sent) ?? new Set<number>(); values.add(local); candidates.set(sent, values);
  }
  return new Map([...candidates].filter(([, values]) => values.size === 1).map(([sent, values]) => [sent, [...values][0]]));
}

/** Does not restore numbers globally, infer deltas, or resurrect filtered candidates. */
export function restoreRecommendationNarrativeCoordinates(taskId: number, before: Obj, filtered: Obj, operatorName: string, snapshot?: readonly Mapping[]): Obj {
  const result = structuredClone(filtered);
  if (!Array.isArray(result.recommendations)) return result;
  const rows = snapshot ?? getDatabase().prepare(`SELECT original_field_code, original_field_name, original_value, desensitized_value, strategy_type
    FROM task_field_mappings WHERE task_id=? ORDER BY id`).all(taskId) as Mapping[];
  const source = Array.isArray(before.recommendations) ? before.recommendations.map(object) : [];
  const flags: FabricatedValueFlag[] = [];
  const range = new RegExp(`((?:建议(?:的)?(?:区间|范围)(?:为|是)?|建议(?:小步)?(?:上调|下调|升温|降温|调整)?至|suggested\\s+range(?:\\s+is)?|recommend(?:ed)?\\s+range(?:\\s+is)?)\\s*[\\[（(]?\\s*)(${NUMBER})(\\s*(?:,|，|~|～|至|–|—|-)\\s*)(${NUMBER})(\\s*[\\]）)]?\\s*)([\\p{L}°℃%/·]+)?`, 'giu');
  const policy = object(result.output_policy);

  result.recommendations = result.recommendations.map((value, index) => {
    const rec = object(value), fp = object(rec.suggestion_five_part), action = object(fp.action), magnitude = object(fp.magnitude);
    const field = typeof action.action_target_code === 'string' ? action.action_target_code : '';
    const originalCandidates = source.filter(item => item.recommendation_code === rec.recommendation_code && object(object(item.suggestion_five_part).action).action_target_code === field);
    const original = originalCandidates.length === 1 ? object(object(originalCandidates[0].suggestion_five_part).magnitude) : {};
    const classification = field ? auditRepository.getFieldClassification(field) : null;
    const full = classification?.restore_whitelist === 1 && classification.external_send_allowed === 1
      && rec.restoration_failed !== true && rec._values_not_restored !== true;
    const sentLo = numeric(original.suggested_range_min), sentHi = numeric(original.suggested_range_max);
    const localLo = numeric(magnitude.suggested_range_min), localHi = numeric(magnitude.suggested_range_max);
    const validRange = full && sentLo !== null && sentHi !== null && localLo !== null && localHi !== null;
    const echoes = full ? fieldEchoes(rows, field) : new Map<number, number>();
    const ownName = String(action.action_target_name ?? '');
    const foreignNames = rows.filter(row => row.original_field_code !== field).flatMap(row => [row.original_field_code, row.original_field_name]).filter(name => name && name !== ownName);
    const ambiguousSubject = (prefix: string): boolean => /其他|另一|other\s+(?:field|parameter)/i.test(prefix)
      || foreignNames.some(name => prefix.includes(name));
    const review = (text: unknown, path: string): unknown => {
      if (typeof text !== 'string') return text;
      // Protected replacements survive numeric review and never enter a second transform.
      const protectedValues = new Map<string, string>();
      const protect = (n: number): string => {
        let stem = 'DEFLOCAL', key: string;
        do { stem += 'X'; key = stem + '_END'; } while (protectedValues.has(key) || text.includes(key));
        protectedValues.set(key, String(n)); return key;
      };
      let out = text.replace(range, (whole: string, prefix: string, lo: string, separator: string, hi: string, suffix: string, unit: string | undefined, offset: number) => {
        const clausePrefix = text.slice(0, offset).split(/[;；。\n]/).pop() ?? '';
        // Some replies omit the repeated unit and continue with prose after ']'.
        const explicitUnit = unit && !/^(?:处于|位于|以内|且|并|未|满足|低于|高于|需要)/.test(unit) ? unit : undefined;
        if (!validRange || numeric(lo) !== sentLo || numeric(hi) !== sentHi || ambiguousSubject(clausePrefix)
          || (explicitUnit && normalizeUnit(explicitUnit) !== normalizeUnit(magnitude.unit))) return whole;
        return prefix + protect(localLo as number) + separator + protect(localHi as number) + suffix + (unit ?? '');
      });
      out = out.replace(TOKENS, (token: string, offset: number) => {
        if (/^[A-Za-z_]/.test(token)) return token;
        const n = numeric(token);
        const preceding = out.slice(0, offset).split(/[;；。\n]/).pop() ?? '';
        // A current-value claim requires an explicit role, same subject and compatible unit.
        const current = /(?:当前(?:值)?|current(?:\s+value)?)\s*[:：为是=（(]?\s*$/i.test(preceding);
        const after = out.slice(offset + token.length);
        const unit = after.match(/^\s*(℃|°C|%|[A-Za-z]+(?:\/[A-Za-z]+)?)/i)?.[1];
        if (current && !ambiguousSubject(preceding) && n !== null && echoes.has(n)
          && (!unit || normalizeUnit(unit) === normalizeUnit(magnitude.unit))) return protect(echoes.get(n) as number);
        flags.push({ path, value: token, reason: 'UNVERIFIED_NUMERIC_CLAIM' });
        return PENDING;
      });
      // No unverified safety claim should retain a definitive "within limit" conclusion.
      out = out.split(/([;；。])/).map(clause => clause.includes(PENDING)
        ? clause.replace(/未越界|未超过|低于(?=\s*\[待本地证据复核\])/g, PENDING) : clause).join('');
      for (const [key, replacement] of protectedValues) out = out.split(key).join(replacement);
      return out;
    };
    const base = `recommendations[${index}].suggestion_five_part`;
    const cr = object(fp.constraints_and_risks);
    for (const key of ['constraint_notes', 'risk_notes']) {
      if (Array.isArray(cr[key])) cr[key] = (cr[key] as unknown[]).map((text, i) => review(text, `${base}.constraints_and_risks.${key}[${i}]`));
    }
    const evidence = object(fp.evidence);
    evidence.model_reasoning_summary = review(evidence.model_reasoning_summary, `${base}.evidence.model_reasoning_summary`);
    return rec;
  });
  result.output_policy = { ...policy, fact_layer_write_allowed: false,
    fabricated_value_flags: [...(Array.isArray(policy.fabricated_value_flags) ? policy.fabricated_value_flags : []), ...flags] };
  if (flags.length > 0) {
    // Append through the chained audit API. Failure propagates to the shared fail-closed gate.
    auditRepository.writeAuditLog({ action_code: 'NARRATIVE_COORDINATE_REVIEW', action_target_type: 'analysis_task',
      action_target_id: taskId, operator_name: operatorName,
      detail_json: JSON.stringify({ fact_layer_write_allowed: false, flags }) });
  }
  return result;
}
