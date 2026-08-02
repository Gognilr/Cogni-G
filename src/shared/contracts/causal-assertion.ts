/** V6.2 H4：时态因果—机理断言与追加式证据修订契约。 */
export const CAUSAL_ASSERTION_CONTRACT = 'causal_assertion.v1' as const;

export const CAUSAL_EVIDENCE_FAMILIES = [
  'MECHANISM',
  'OPERATIONAL_EVENT',
  'DAG_BBN',
  'STATISTICAL_ASSOCIATION',
  'MODEL_ATTRIBUTION',
  'CAUSAL_HYPOTHESIS',
  'CAUSAL_VALIDATED',
] as const;
export type CausalEvidenceFamily = (typeof CAUSAL_EVIDENCE_FAMILIES)[number];

export const CAUSAL_CLAIM_LEVELS = ['OBSERVED', 'RELATED', 'INFERRED', 'VALIDATED'] as const;
export type CausalClaimLevel = (typeof CAUSAL_CLAIM_LEVELS)[number];

export const CAUSAL_REVIEW_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type CausalReviewStatus = (typeof CAUSAL_REVIEW_STATUSES)[number];

export const CAUSAL_EFFECT_DIRECTIONS = ['POSITIVE', 'NEGATIVE', 'MIXED', 'UNKNOWN'] as const;
export type CausalEffectDirection = (typeof CAUSAL_EFFECT_DIRECTIONS)[number];

export type CausalAssertionStatus = 'RECORDED' | 'DEGRADED' | 'VALIDATED';

export interface CausalAssetScope {
  site_codes: string[];
  unit_codes: string[];
  equipment_ids: string[];
  node_ids: string[];
  field_codes: string[];
}

export interface CausalEffectInterval {
  low: number | null;
  high: number | null;
}

export interface CausalEffect {
  direction: CausalEffectDirection;
  estimate: number | null;
  unit: string | null;
  interval: CausalEffectInterval | null;
  semantics: string;
}

export interface CausalReview {
  status: CausalReviewStatus;
  reviewer: string | null;
  reviewed_at: string | null;
  note: string | null;
}

export interface CausalAssertionInput {
  assertion_key: string;
  process_code: string;
  asset_scope: CausalAssetScope;
  parent_ref: string;
  child_ref: string;
  evidence_family: CausalEvidenceFamily;
  claim_level: CausalClaimLevel;
  lag_seconds: number | null;
  condition_codes: string[];
  effect: CausalEffect;
  data_hash: string;
  code_hash: string;
  confounders: string[];
  negative_controls: string[];
  review: CausalReview;
  supersedes_revision_id?: string | null;
  created_by: string;
}

export interface CausalAssertionRevision extends CausalAssertionInput {
  contract: typeof CAUSAL_ASSERTION_CONTRACT;
  revision_id: string;
  revision: number;
  supersedes_revision_id: string | null;
  status: CausalAssertionStatus;
  degradation_code: string | null;
  conflict_codes: string[];
  assertion_sha256: string;
  created_at: string;
}
