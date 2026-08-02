import { contentSha256 } from './canonical-hash';
import type { ObjectiveSense, StrategyLabel } from './robust-strategy';

/** V6.2 O4：六类工业扰动的可复核压力测试结果契约。 */
export const STRESS_SCENARIO_CONTRACT = 'stress_scenario.v1' as const;
export const STRESS_DIMENSIONS = [
  'RAW_MATERIAL',
  'UTILITY_DISTURBANCE',
  'INSTRUMENT_BIAS',
  'EQUIPMENT_DECAY',
  'LABEL_DELAY',
  'MODEL_MISMATCH',
] as const;
export type StressDimension = typeof STRESS_DIMENSIONS[number];

export const STRESS_SCENARIO_KINDS = ['BASELINE', 'SINGLE_FACTOR', 'JOINT'] as const;
export type StressScenarioKind = typeof STRESS_SCENARIO_KINDS[number];
export const STRESS_RESULT_STATUSES = ['ROBUST', 'CONDITIONAL', 'ABANDONED'] as const;
export type StressResultStatus = typeof STRESS_RESULT_STATUSES[number];
export const STRESS_PROBABILITY_BASES = ['EMPIRICAL', 'WEIGHTED'] as const;
export type StressProbabilityBasis = typeof STRESS_PROBABILITY_BASES[number];

/** 所有扰动值均为 0–1 的幅度，不把方向/单位藏在压力测试契约中。 */
export interface StressVector {
  RAW_MATERIAL: number;
  UTILITY_DISTURBANCE: number;
  INSTRUMENT_BIAS: number;
  EQUIPMENT_DECAY: number;
  LABEL_DELAY: number;
  MODEL_MISMATCH: number;
}

export interface StressScenario {
  scenario_id: string;
  kind: StressScenarioKind;
  factors: StressVector;
  /** 没有现场频率校准时留空；服务会明确返回 EMPIRICAL。 */
  weight?: number | null;
  evidence_ref?: string | null;
}

export interface StressScenarioEvaluation {
  candidate_id: string;
  scenario_id: string;
  objective_values: Record<string, number>;
  /** 每个 O1 硬约束的有符号余量；<0 即越限。 */
  constraint_margins: Record<string, number>;
  model_mismatch_score?: number | null;
  label_delay_hours?: number | null;
  status?: 'EVALUATED' | 'UNAVAILABLE' | 'FAILED';
  reason_codes?: string[];
}

export interface StressCandidateInput {
  candidate_id: string;
  strategy_label?: StrategyLabel | null;
  admission_status?: 'ACCEPTED' | 'CONDITIONAL' | 'REJECTED';
  evaluations: StressScenarioEvaluation[];
}

export interface StressCandidateResult {
  candidate_id: string;
  strategy_label: StrategyLabel | null;
  status: StressResultStatus;
  scenario_count: number;
  evaluated_count: number;
  violation_count: number;
  violation_probability: number;
  probability_basis: StressProbabilityBasis;
  worst_case_scenario_id: string | null;
  worst_case_objectives: Record<string, number>;
  min_constraint_margin: number | null;
  max_model_mismatch_score: number | null;
  max_label_delay_hours: number | null;
  violation_scenario_ids: string[];
  abandonment_reasons: string[];
  condition_codes: string[];
}

export interface StressAnalysisInput {
  contract?: typeof STRESS_SCENARIO_CONTRACT;
  scenarios: StressScenario[];
  candidates: StressCandidateInput[];
  objective_senses: Record<string, ObjectiveSense>;
  max_violation_probability: number;
  max_model_mismatch_score?: number | null;
  max_label_delay_hours?: number | null;
}

export interface StressAnalysisResult {
  contract: typeof STRESS_SCENARIO_CONTRACT;
  scenario_count: number;
  candidate_count: number;
  candidate_results: StressCandidateResult[];
  feasible_strategy_labels: StrategyLabel[];
  abandoned_candidate_ids: string[];
  warnings: string[];
  content_sha256: string;
}

export interface StressMatrixOptions {
  moderate_level?: number;
  extreme_level?: number;
  include_single_factor?: boolean;
}

export function stressScenarioSha256(value: Omit<StressAnalysisResult, 'content_sha256'>): string {
  return contentSha256(value);
}
