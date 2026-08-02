import { contentSha256 } from './canonical-hash';

/** V6.2 O2：所有优化来源共享的候选信封。 */
export const DECISION_CANDIDATE_ENVELOPE_CONTRACT = 'decision_candidate_envelope.v1' as const;
export const CANDIDATE_ADMISSION_CONTRACT = 'candidate_admission.v1' as const;

export const CANDIDATE_SOURCES = ['WHAT_IF', 'REVERSE', 'GPBO', 'DE_STRATEGY'] as const;
export type CandidateSource = typeof CANDIDATE_SOURCES[number];

export const CANDIDATE_OOD_STATUSES = ['IN_DOMAIN', 'NEAR_BOUNDARY', 'OUT_OF_DOMAIN', 'UNKNOWN'] as const;
export type CandidateOodStatus = typeof CANDIDATE_OOD_STATUSES[number];

export const CVAR_STATUSES = ['CALIBRATED', 'UNAVAILABLE'] as const;
export type CvarStatus = typeof CVAR_STATUSES[number];

export const ADMISSION_STATUSES = ['ACCEPTED', 'CONDITIONAL', 'REJECTED'] as const;
export type AdmissionStatus = typeof ADMISSION_STATUSES[number];

export const ADMISSION_CHECK_STATUSES = ['PASS', 'CONDITIONAL', 'FAIL', 'SKIPPED'] as const;
export type AdmissionCheckStatus = typeof ADMISSION_CHECK_STATUSES[number];

export const ADMISSION_CHECK_ORDER = [
  'SCHEMA_FINITE',
  'MV_WHITELIST',
  'UNIT_DIMENSION',
  'STEP_RATE',
  'INDUSTRIAL_WORKSPACE',
  'PHYSICAL_MECHANISM',
  'PREDICT_EPHEMERAL',
  'OOD',
  'CONFORMAL_INTERVAL',
  'CVAR',
  'PRODUCTION_EVIDENCE',
  'DUPLICATE',
  'NON_DOMINATED',
] as const;
export type AdmissionCheckCode = typeof ADMISSION_CHECK_ORDER[number];

export interface CandidateVariable {
  field_code: string;
  from_value: number;
  to_value: number;
  unit: string;
  max_step?: number;
  max_rate?: number;
}

export interface CandidatePredictedOutcome {
  point: number;
  lower?: number;
  upper?: number;
  unit: string;
}

/** 主进程/ML bridge 的独立复核结果，不接受 renderer 直接宣称为证据。 */
export interface CandidateIndependentPrediction {
  predicted_outcomes: Record<string, CandidatePredictedOutcome>;
  ood: CandidateOodStatus;
  interval_available: boolean;
  interval_reason?: string | null;
  cvar?: number | null;
  cvar_status?: CvarStatus;
}

export interface DecisionCandidateEnvelope {
  contract: typeof DECISION_CANDIDATE_ENVELOPE_CONTRACT;
  candidate_id: string;
  source: CandidateSource;
  snapshot_id: string;
  process_code: string;
  model_registry_id: number;
  feature_schema_sha256: string;
  constraint_set_sha256: string;
  variables: CandidateVariable[];
  predicted_outcomes: Record<string, CandidatePredictedOutcome>;
  ood: CandidateOodStatus;
  cvar?: number | null;
  cvar_status: CvarStatus;
  objective_values: Record<string, number>;
  random_seed?: number;
}

export interface CandidateAdmissionCheck {
  order: number;
  code: AdmissionCheckCode;
  status: AdmissionCheckStatus;
  reason_codes: string[];
  evidence_refs: string[];
}

export interface CandidateAdmissionDecision {
  contract: typeof CANDIDATE_ADMISSION_CONTRACT;
  admission_id: string;
  candidate_id: string;
  envelope_sha256: string;
  constraint_set_sha256: string;
  snapshot_id: string;
  process_code: string;
  status: AdmissionStatus;
  reason_codes: string[];
  condition_codes: string[];
  checks: CandidateAdmissionCheck[];
  created_at: string;
}

export function decisionCandidateEnvelopeSha256(envelope: DecisionCandidateEnvelope): string {
  return contentSha256(envelope);
}

export function candidateAdmissionSha256(decision: Omit<CandidateAdmissionDecision, 'admission_id' | 'created_at'>): string {
  return contentSha256(decision);
}
