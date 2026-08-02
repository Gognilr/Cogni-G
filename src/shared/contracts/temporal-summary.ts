import { contentSha256 } from './canonical-hash';

/** V6.2 C4：安全动态摘要编译契约。 */
export const TEMPORAL_SUMMARY_CONTRACT = 'temporal_summary.v1' as const;
export const TEMPORAL_SUMMARY_SCHEMA_VERSION = 'v6.2-temporal-summary.v1' as const;

export const TEMPORAL_SUMMARY_FORMULAS = {
  mean: 'arithmetic_mean_v1: sum(x) / n',
  std: 'population_stddev_v1: sqrt(sum((x - mean)^2) / n)',
  min: 'minimum_v1: min(x)',
  max: 'maximum_v1: max(x)',
  slope: 'ols_slope_v1: cov(t_hours, x) / var(t_hours)',
  n: 'count_valid_observations_v1: count(finite(x))',
  timepoint: 'latest_chronological_observation_v1: sort(timestamp ASC), take last three',
  delta: 'dimensionless_delta_v1: (T0 - T-1) / max(abs(mean), max - min)',
  curvature: 'dimensionless_curvature_v1: (T0 - 2*T-1 + T-2) / max(abs(mean), max - min)',
  changePoint: 'pelt_l2_bic_v1: PELT mean-change with robust sigma and BIC penalty',
  cyclePhase: 'cycle_phase_hours_v1: explicit cycle_context.phase_hours',
  cyclePhaseRatio: 'cycle_phase_ratio_v1: phase_hours / duration_hours',
} as const;

export type TemporalSummaryFormulaId = keyof typeof TEMPORAL_SUMMARY_FORMULAS;

/** 公式定义进入 schema hash；新增/修改公式必须升 TEMPORAL_SUMMARY_SCHEMA_VERSION。 */
export const TEMPORAL_SUMMARY_SCHEMA = {
  contract: TEMPORAL_SUMMARY_CONTRACT,
  version: TEMPORAL_SUMMARY_SCHEMA_VERSION,
  formulas: TEMPORAL_SUMMARY_FORMULAS,
  units: {
    mean: 'field_unit',
    std: 'field_unit',
    min: 'field_unit',
    max: 'field_unit',
    slope: 'field_unit_per_hour',
    n: 'count',
    timepoint: 'field_unit',
    delta: '1',
    curvature: '1',
    changePoint: 'timestamp',
    cyclePhase: 'hour',
    cyclePhaseRatio: '1',
  },
} as const;

export const TEMPORAL_SUMMARY_SCHEMA_SHA256 = contentSha256(TEMPORAL_SUMMARY_SCHEMA);

export interface TemporalEvidenceWindow {
  start: string;
  end: string;
  timezone: string;
}

export type TemporalQualityStatus = 'VALID' | 'SUSPECT' | 'INVALID';

export interface TemporalObservation {
  observation_id: string;
  field_code: string;
  sampled_at: string;
  value: number;
  unit: string;
  quality_status?: TemporalQualityStatus;
  source?: string | null;
}

export interface TemporalFieldInput {
  field_code: string;
  unit: string | null;
  observations: TemporalObservation[];
}

export interface TemporalCycleContext {
  cycle_id?: string | null;
  phase_hours?: number | null;
  duration_hours?: number | null;
}

export interface TemporalSummaryInput {
  process_code: string;
  evidence_window: TemporalEvidenceWindow;
  fields: TemporalFieldInput[];
  cycle_context?: TemporalCycleContext | null;
  lag_policy_sha256?: string | null;
  multi_rate_policy_sha256?: string | null;
}

export type TemporalDerivedStatus = 'AVAILABLE' | 'MISSING' | 'BLOCKED';

export interface TemporalDerivedValue {
  value: number | null;
  unit: string;
  formula_id: TemporalSummaryFormulaId;
  formula: string;
  schema_hash: string;
  source_observation_ids: string[];
  status: TemporalDerivedStatus;
  reason_codes: string[];
}

export interface TemporalTimepoint extends TemporalDerivedValue {
  timestamp: string | null;
}

export interface TemporalChangePoint {
  index: number;
  timestamp: string;
  observation_id: string;
  method: string;
  formula_id: 'changePoint';
  formula: string;
  schema_hash: string;
  source_observation_ids: string[];
}

export interface TemporalFieldSummary {
  field_code: string;
  unit: string | null;
  source_observation_ids: string[];
  mean: TemporalDerivedValue;
  std: TemporalDerivedValue;
  min: TemporalDerivedValue;
  max: TemporalDerivedValue;
  slope: TemporalDerivedValue;
  n: TemporalDerivedValue;
  timepoints: {
    t_minus_2: TemporalTimepoint;
    t_minus_1: TemporalTimepoint;
    t0: TemporalTimepoint;
  };
  dimensionless_derivatives: {
    delta: TemporalDerivedValue;
    curvature: TemporalDerivedValue;
  };
  change_points: TemporalChangePoint[];
  status: 'READY' | 'DEGRADED' | 'BLOCKED';
  reason_codes: string[];
}

export interface TemporalCycleSummary {
  cycle_id: string | null;
  phase_hours: TemporalDerivedValue;
  phase_ratio: TemporalDerivedValue;
}

export interface TemporalSummaryExcludedObservation {
  observation_id: string;
  field_code: string;
  reason_code: string;
}

export interface TemporalSummaryResult {
  contract: typeof TEMPORAL_SUMMARY_CONTRACT;
  schema_version: typeof TEMPORAL_SUMMARY_SCHEMA_VERSION;
  schema_hash: string;
  process_code: string;
  evidence_window: TemporalEvidenceWindow;
  alignment: {
    lag_policy_sha256: string | null;
    multi_rate_policy_sha256: string | null;
    status: 'READY' | 'DEGRADED';
    reason_codes: string[];
  };
  fields: TemporalFieldSummary[];
  cycle: TemporalCycleSummary;
  excluded_observations: TemporalSummaryExcludedObservation[];
  issues: string[];
  canonical_hash: string;
}
