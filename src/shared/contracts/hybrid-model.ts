/**
 * V6.2 H2 · 机理基线 + ML 残差灰箱契约。
 *
 * H1 只冻结局部机理片段；H2 负责规定如何把一个已批准的机理输出与
 * 同 schema 的学习残差组合。残差不是机理，OOD/缺证据时不能静默补零。
 */

export const HYBRID_MODEL_CONTRACT = 'hybrid_model.v1' as const;

export const HYBRID_FAILURE_CODES = [
  'BASELINE_UNAVAILABLE',
  'BASELINE_NONFINITE',
  'MECHANISM_UNAPPROVED',
  'RESIDUAL_UNAVAILABLE',
  'RESIDUAL_NONFINITE',
  'MODEL_VERSION_MISSING',
  'SCHEMA_MISMATCH',
  'UNIT_MISMATCH',
  'DIMENSION_MISMATCH',
  'OOD_REJECTED',
  'COMPOSITION_NONFINITE',
] as const;
export type HybridFailureCode = (typeof HYBRID_FAILURE_CODES)[number];

export type HybridOodStatus = 'IN_DOMAIN' | 'NEAR_BOUNDARY' | 'OUT_OF_DOMAIN' | 'UNKNOWN';
export type HybridCompositionStatus = 'READY' | 'BASELINE_ONLY' | 'BLOCKED';

export interface HybridInterval {
  lower: number;
  upper: number;
  method: string;
  calibrated: boolean;
}

export interface HybridBaselineEvidence {
  fragment_id: string;
  revision: number;
  formula_revision: string;
  approval_status: string;
  evaluation_status: 'READY' | 'DEGRADED' | 'BLOCKED';
  output_field_code: string;
  value: number | null;
  unit: string;
  dimension: string;
  baseline_hash: string | null;
}

export interface HybridResidualEvidence {
  value: number | null;
  unit: string;
  dimension: string;
  model_version: string;
  feature_schema_hash: string;
  ood_status: HybridOodStatus;
  interval: HybridInterval | null;
}

export interface HybridCompositionInput {
  target_field_code: string;
  expected_unit: string;
  expected_dimension: string;
  expected_feature_schema_hash: string;
  baseline: HybridBaselineEvidence | null;
  residual: HybridResidualEvidence | null;
}

export interface HybridCompositionResult {
  contract: typeof HYBRID_MODEL_CONTRACT;
  target_field_code: string;
  status: HybridCompositionStatus;
  degradation_action: 'BASELINE_ONLY' | null;
  failure_codes: HybridFailureCode[];
  predicted_value: number | null;
  baseline_value: number | null;
  residual_value: number | null;
  residual_applied: boolean;
  unit: string;
  dimension: string;
  ood_status: HybridOodStatus;
  interval: HybridInterval | null;
  mechanism_fragment_id: string | null;
  mechanism_revision: number | null;
  mechanism_formula_revision: string | null;
  model_version: string | null;
  feature_schema_hash: string | null;
  canonical_hash: string;
}
