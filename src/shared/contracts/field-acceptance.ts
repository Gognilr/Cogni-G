import { contentSha256 } from './canonical-hash';

/** V6.2 V7：现场 FAT/SAT 与产品声明资格契约。 */
export const FIELD_ACCEPTANCE_CONTRACT = 'field_acceptance.v1' as const;

export type FieldAcceptanceStatus = 'SIGNED' | 'NO_FIELD_CONCLUSION' | 'BLOCKED';
export type FieldAcceptanceClaimStatus = 'PRODUCT_CLAIM_ALLOWED' | 'REPORT_ONLY' | 'NO_FIELD_CONCLUSION';
export type FieldProblemType = 'QUALITY_VARIATION' | 'ENERGY_INTENSITY' | 'CONSTRAINT_NEAR_MISS' | 'ROOT_CAUSE' | 'OTHER';
export type FieldAcceptanceTestStatus = 'PASS' | 'CONDITIONAL' | 'BLOCKED' | 'PENDING_EXTERNAL_EXECUTION';

export interface FieldAcceptanceCase {
  case_id: string;
  problem_type: FieldProblemType;
  process_code: string;
  production_batch_ids: string[];
  evidence_snapshot_ids: string[];
  recommendation_ids: string[];
  completion_minutes: number;
  help_requests: number;
  false_positive_count: number;
  false_negative_count: number;
  adoption: 'ACCEPTED' | 'REJECTED' | 'OVERRIDDEN' | 'NOT_APPLICABLE';
  rollback_performed: boolean;
  constraint_status: 'PASS' | 'CONDITIONAL' | 'BLOCKED';
  benefit_value?: number | null;
  benefit_unit?: string | null;
  benefit_source_ref?: string | null;
  source_ref: string;
}

export interface FieldAcceptanceSignoff {
  user_id: string;
  role: 'PROJECT_OWNER' | 'PROCESS_OWNER';
  signed_at: string;
  evidence_ref: string;
}

export interface FieldAcceptanceTestEvidence {
  status: FieldAcceptanceTestStatus;
  site_ref: string;
  executed_at: string | null;
  evidence_ref: string;
}

export interface FieldAcceptanceInput {
  contract?: typeof FIELD_ACCEPTANCE_CONTRACT;
  acceptance_id: string;
  o6_pilot_id: string;
  o6_status: 'SIGNED' | 'REVIEW_REQUIRED' | 'NO_FIELD_CONCLUSION' | 'SHADOW_ONLY' | 'BLOCKED';
  data_origin: 'REAL_PRODUCTION' | 'SYNTHETIC' | 'MIXED';
  real_environment_confirmed: boolean;
  fat_sat: {
    fat: FieldAcceptanceTestEvidence;
    sat: FieldAcceptanceTestEvidence;
  };
  product_claim_requested?: boolean;
  cases: FieldAcceptanceCase[];
  signoffs?: FieldAcceptanceSignoff[];
}

export interface FieldAcceptanceResult {
  contract: typeof FIELD_ACCEPTANCE_CONTRACT;
  acceptance_id: string;
  o6_pilot_id: string;
  process_code: string;
  status: FieldAcceptanceStatus;
  claim_status: FieldAcceptanceClaimStatus;
  claim_block_reasons: string[];
  fat_sat: FieldAcceptanceInput['fat_sat'];
  problem_types: FieldProblemType[];
  case_count: number;
  summary: {
    mean_completion_minutes: number;
    mean_help_requests: number;
    false_positive_count: number;
    false_negative_count: number;
    adopted_count: number;
    rejected_count: number;
    overridden_count: number;
    rollback_count: number;
    constraint_blocked_count: number;
    benefit_observation_count: number;
  };
  signoff_user_ids: string[];
  content_sha256: string;
}

export function fieldAcceptanceSha256(value: Omit<FieldAcceptanceResult, 'content_sha256'>): string {
  return contentSha256(value);
}
