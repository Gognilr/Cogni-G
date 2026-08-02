import { contentSha256 } from './canonical-hash';

/** V6.2 O5：影子运行与建议执行级显示的服务端安全盾。 */
export const SAFETY_SHIELD_CONTRACT = 'recommendation_safety_shield.v1' as const;
export const SHIELD_STATUSES = ['SHADOW_ONLY', 'REVIEW_REQUIRED', 'EXECUTABLE_SUGGESTION', 'BLOCKED'] as const;
export type ShieldStatus = typeof SHIELD_STATUSES[number];
export const SHIELD_GATE_STATUSES = ['PASS', 'CONDITIONAL', 'FAIL'] as const;
export type ShieldGateStatus = typeof SHIELD_GATE_STATUSES[number];
export const SHIELD_GATE_CODES = [
  'SHADOW_READ_ONLY',
  'CANDIDATE_ADMISSION',
  'ROBUST_STRATEGY',
  'STRESS_TEST',
  'RULE_CHECK',
  'MECHANISM_CHECK',
  'PERMISSION',
  'UNCERTAINTY',
  'HUMAN_APPROVAL',
  'ACTION_PACKAGE',
] as const;
export type ShieldGateCode = typeof SHIELD_GATE_CODES[number];

export interface ShadowRunInput {
  candidate_id: string;
  envelope_sha256: string;
  evidence_origin: 'MAIN_PROCESS' | 'RENDERER';
  read_only: boolean;
  completed: boolean;
  result_sha256?: string | null;
  attempted_write_channels?: string[];
  recommendation_write_count?: number;
  control_write_count?: number;
  failure_reason?: string | null;
}

export interface ShadowRunReceipt {
  contract: typeof SAFETY_SHIELD_CONTRACT;
  shadow_run_id: string;
  candidate_id: string;
  envelope_sha256: string;
  status: 'COMPLETED' | 'FAILED' | 'BLOCKED';
  read_only: true;
  direct_control_allowed: false;
  recommendation_write_count: number;
  control_write_count: number;
  attempted_write_channels: string[];
  result_sha256: string | null;
  reason_codes: string[];
  content_sha256: string;
}

export interface ShieldGateEvidence {
  status: ShieldGateStatus;
  evidence_ref?: string | null;
  reason_codes?: string[];
}

export interface ShieldHumanApproval {
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  author_user_id: number | null;
  approver_user_id: number | null;
  decision_id: string | null;
  proof_receipt_id: string | null;
}

export interface ShieldActionPackage {
  observation_duration_minutes: number;
  monitor_field_codes: string[];
  stop_condition_codes: string[];
  rollback_condition_codes: string[];
  owner_user_id: number | null;
}

export interface SafetyShieldInput {
  candidate_id: string;
  envelope_sha256: string;
  evidence_origin: 'MAIN_PROCESS' | 'RENDERER';
  shadow: ShadowRunReceipt;
  candidate_admission: 'ACCEPTED' | 'CONDITIONAL' | 'REJECTED';
  robust_strategy: 'ROBUST' | 'CONDITIONAL' | 'ABANDONED';
  stress_test: 'ROBUST' | 'CONDITIONAL' | 'ABANDONED';
  rule_check: ShieldGateEvidence;
  mechanism_check: ShieldGateEvidence;
  permission: ShieldGateEvidence & { scope_match: boolean; capability_verified: boolean };
  uncertainty_mode: 'PREDICT' | 'DEGRADED' | 'CHECK_ONLY' | 'ABSTAIN';
  human_approval: ShieldHumanApproval;
  action_package?: ShieldActionPackage | null;
}

export interface ShieldGateResult {
  code: ShieldGateCode;
  status: ShieldGateStatus;
  reason_codes: string[];
  evidence_ref: string | null;
}

export interface SafetyShieldDecision {
  contract: typeof SAFETY_SHIELD_CONTRACT;
  decision_id: string;
  candidate_id: string;
  envelope_sha256: string;
  status: ShieldStatus;
  can_display_shadow: boolean;
  can_display_executable: false | true;
  direct_control_allowed: false;
  control_write_channels: [];
  gates: ShieldGateResult[];
  reason_codes: string[];
  condition_codes: string[];
  observation: ShieldActionPackage | null;
  rollback_required: true;
  content_sha256: string;
}

export function shadowRunSha256(value: Omit<ShadowRunReceipt, 'content_sha256'>): string {
  return contentSha256(value);
}

export function safetyShieldSha256(value: Omit<SafetyShieldDecision, 'content_sha256' | 'decision_id'>): string {
  return contentSha256(value);
}
