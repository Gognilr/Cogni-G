import { createHash } from 'crypto';

export const CHAMPION_CHALLENGER_CONTRACT = 'champion_challenger.v1' as const;

export const CHAMPION_DECISIONS = [
  'PROMOTE_ELIGIBLE',
  'HOLD',
  'BLOCKED',
  'ROLLBACK_REQUIRED',
] as const;
export type ChampionDecision = typeof CHAMPION_DECISIONS[number];

export const CHAMPION_ACTIONS = [
  'CHALLENGER_PROMOTE',
  'ROLLBACK',
  'CIRCUIT_BREAKER_ROLLBACK',
] as const;
export type ChampionAction = typeof CHAMPION_ACTIONS[number];

export interface ChampionChallengerCriteria {
  criteria_id: string;
  max_regression_ratio: number;
  max_ood_rate: number;
  min_shadow_samples: number;
  max_shadow_failure_rate: number;
  max_constraint_violation_rate: number;
  require_same_snapshot: true;
  require_no_recommendation_write: true;
}

export const DEFAULT_CHAMPION_CRITERIA: ChampionChallengerCriteria = Object.freeze({
  criteria_id: 'tc62-champ-default.v1',
  max_regression_ratio: 0.05,
  max_ood_rate: 0.10,
  min_shadow_samples: 30,
  max_shadow_failure_rate: 0.02,
  max_constraint_violation_rate: 0,
  require_same_snapshot: true,
  require_no_recommendation_write: true,
});

export interface ChampionGateResult {
  passed: boolean;
  evidence_reference: string | null;
  metrics: Record<string, unknown>;
}

export interface ChampionChallengerAssessment {
  contract: typeof CHAMPION_CHALLENGER_CONTRACT;
  decision_id: string;
  decision: ChampionDecision;
  process_code: string;
  candidate_model_registry_id: number;
  champion_model_registry_id: number | null;
  criteria: ChampionChallengerCriteria;
  criteria_sha256: string;
  gate_results: Record<string, ChampionGateResult>;
  reason_codes: string[];
  evidence: Record<string, unknown>;
  evaluated_at: string;
}

export interface ChampionDeploymentResult {
  assessment: ChampionChallengerAssessment;
  action: ChampionAction;
  registry_model_id: number;
  deployment_history_id: string;
}

export interface ChampionRollbackSignal {
  circuit_open: boolean;
  shadow_failure_rate?: number;
  constraint_violation_rate?: number;
  reason?: string;
}

export function canonicalChampionValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalChampionValue).join(',')}]`;
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonicalChampionValue(object[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function championCriteriaSha256(criteria: ChampionChallengerCriteria): string {
  return createHash('sha256').update(canonicalChampionValue(criteria), 'utf8').digest('hex');
}

export function championAssessmentSha256(assessment: ChampionChallengerAssessment): string {
  return createHash('sha256').update(canonicalChampionValue({
    ...assessment,
    decision_id: undefined,
    evaluated_at: undefined,
  }), 'utf8').digest('hex');
}
