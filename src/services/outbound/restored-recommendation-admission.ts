import { ruleEngineService } from '../rule-engine-service';

export type SecondRuleDecision = ReturnType<typeof ruleEngineService.checkRestoredRecommendations>;
export type RestoredAdmission<T = unknown> = { ok: true; candidates: T[]; decision: SecondRuleDecision }
  | { ok: false; reason: string };

// Cross-field violations can survive removal of the named target. Never infer a pass
// from filtering, or from a missing result. The check also records local rule evidence.
export function admitRestoredCandidates<T>(taskId: number, candidates: T[],
  check: (items: T[]) => SecondRuleDecision = items => ruleEngineService.checkRestoredRecommendations(taskId, { recommendations: items }),
): RestoredAdmission<T> {
  if (!candidates.length) return { ok: false, reason: 'SECOND_RULE_NO_CANDIDATES' };
  const clean = (r: SecondRuleDecision) => r.determinate === true && r.passed === true
    && Array.isArray(r.violations) && !r.violations.some(v => v.violation_level === 'HARD_VIOLATION');
  try {
    const initial = check(candidates);
    if (clean(initial)) return { ok: true, candidates, decision: initial };
    if (initial.determinate !== true) return { ok: false, reason: 'SECOND_RULE_INDETERMINATE' };
    const hard = new Set(initial.violations.filter(v => v.violation_level === 'HARD_VIOLATION').map(v => v.field_code));
    if (!hard.size || hard.has('')) return { ok: false, reason: 'SECOND_RULE_HARD_REJECTED' };
    const survivors = candidates.filter(candidate => {
      if (!candidate || typeof candidate !== 'object') return false;
      const r = candidate as { field_code?: string; target_field_code?: string; action_target_code?: string;
        suggestion_five_part?: { action?: { action_target_code?: string } } };
      const code = r.field_code || r.target_field_code || r.suggestion_five_part?.action?.action_target_code || r.action_target_code;
      return !code || !hard.has(code);
    });
    if (!survivors.length || survivors.length === candidates.length) return { ok: false, reason: 'SECOND_RULE_HARD_REJECTED' };
    const recheck = check(survivors);
    return clean(recheck) ? { ok: true, candidates: survivors, decision: recheck }
      : { ok: false, reason: recheck.determinate === true ? 'SECOND_RULE_HARD_REJECTED' : 'SECOND_RULE_INDETERMINATE' };
  } catch {
    return { ok: false, reason: 'SECOND_RULE_EXECUTION_FAILED' };
  }
}

// Recheck at the actual write boundary as well: responses can be staged for
// multi-model settlement, after which the task's constraints may have changed.
// Never silently persist a subset that differs from the review/count snapshot.
export function assertWritableNow<T>(taskId:number, candidates:T[], check?: (items:T[])=>SecondRuleDecision): void {
  const current = admitRestoredCandidates(taskId, candidates, check);
  if (!current.ok) throw new Error(current.reason);
  if (current.candidates.length !== candidates.length) throw new Error('SECOND_RULE_CHANGED_BEFORE_COMMIT');
}
