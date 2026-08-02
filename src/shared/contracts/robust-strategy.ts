import { contentSha256 } from './canonical-hash';
import type { AdmissionStatus, DecisionCandidateEnvelope } from './candidate-admission';

/** V6.2 O3：稳健多目标筛选与策略点输出契约。 */
export const ROBUST_STRATEGY_CONTRACT = 'robust_strategy.v1' as const;
export const STRATEGY_LABELS = ['CONSERVATIVE', 'BALANCED', 'AGGRESSIVE'] as const;
export type StrategyLabel = typeof STRATEGY_LABELS[number];
export type ObjectiveSense = 'maximize' | 'minimize';

export interface RobustObjectiveInterval {
  lower: number;
  upper: number;
  unit?: string | null;
}

export interface RobustCandidateInput {
  envelope: DecisionCandidateEnvelope;
  admission_status?: AdmissionStatus;
  objective_values?: Record<string, number>;
  objective_intervals?: Record<string, RobustObjectiveInterval>;
  uncertainty_score?: number | null;
  safety_margin?: number | null;
  cvar?: number | null;
  cvar_status?: 'CALIBRATED' | 'UNAVAILABLE';
}

export interface RobustRejectedCandidate {
  candidate_id: string;
  reason_codes: string[];
  envelope_sha256: string;
}

export interface StrategyPoint {
  label: StrategyLabel;
  candidate_id: string;
  score: number;
  objective_values: Record<string, number>;
  worst_case_objectives: Record<string, number>;
  uncertainty_score: number | null;
  safety_margin: number | null;
  cvar: number | null;
  cvar_status: 'CALIBRATED' | 'UNAVAILABLE';
  condition_codes: string[];
}

export interface RobustFilterResult {
  contract: typeof ROBUST_STRATEGY_CONTRACT;
  objective_senses: Record<string, ObjectiveSense>;
  considered_count: number;
  retained_count: number;
  feasible: boolean;
  strategy_points: StrategyPoint[];
  rejected: RobustRejectedCandidate[];
  missing_strategy_labels: StrategyLabel[];
  warnings: string[];
  content_sha256: string;
}

export function robustStrategySha256(value: Omit<RobustFilterResult, 'content_sha256'>): string {
  return contentSha256(value);
}
