import { contentSha256 } from './canonical-hash';

/** V6.2 O7：安全策略学习/安全 RL 只读研究门。 */
export const SAFETY_POLICY_RESEARCH_GATE_CONTRACT = 'safety_policy_research_gate.v1' as const;

export type SafetyPolicyFamily = 'CONSTRAINED_POLICY' | 'SAFE_RL';
export type SafetyPolicyResearchDecision = 'GO_SHADOW_RESEARCH' | 'NO_GO' | 'BLOCKED';

export interface SafetyResearchEnvironment {
  environment_id: string;
  version: string;
  transition_hash: string;
  deterministic_seed: string;
  scenario_count: number;
  reproducible: boolean;
  replayable: boolean;
  source_ref: string;
}

export interface SafetyResearchBarrier {
  barrier_ids: string[];
  invariant_set_hash: string;
  domain_range_ref: string;
  violation_action: 'ABORT' | 'ROLLBACK' | 'SHADOW_ONLY';
  source_ref: string;
}

export interface SafetyResearchExecutionBoundary {
  shadow_only: boolean;
  direct_control_writes: boolean;
  control_channels: string[];
  timeout_ms: number;
  rollback_plan_ref: string;
  production_delivery_requested?: boolean;
}

export interface SafetyResearchReview {
  author_id: string;
  reviewer_id: string;
  decision: 'APPROVE_SHADOW' | 'REJECT';
  reviewed_at: string;
  evidence_ref: string;
}

export interface SafetyPolicyResearchGateInput {
  contract?: typeof SAFETY_POLICY_RESEARCH_GATE_CONTRACT;
  research_id: string;
  policy_family: SafetyPolicyFamily;
  policy_ref: string;
  policy_hash: string;
  environment: SafetyResearchEnvironment;
  barrier: SafetyResearchBarrier;
  execution: SafetyResearchExecutionBoundary;
  review?: SafetyResearchReview;
}

export interface SafetyPolicyResearchGateResult {
  contract: typeof SAFETY_POLICY_RESEARCH_GATE_CONTRACT;
  research_id: string;
  policy_family: SafetyPolicyFamily;
  decision: SafetyPolicyResearchDecision;
  production_delivery: 'FORBIDDEN';
  blockers: string[];
  environment: Pick<SafetyResearchEnvironment, 'environment_id' | 'version' | 'transition_hash' | 'scenario_count'>;
  barrier: Pick<SafetyResearchBarrier, 'barrier_ids' | 'invariant_set_hash' | 'violation_action'>;
  review: { reviewed: boolean; independent: boolean; decision: SafetyResearchReview['decision'] | null };
  content_sha256: string;
}

export function safetyPolicyResearchGateSha256(value: Omit<SafetyPolicyResearchGateResult, 'content_sha256'>): string {
  return contentSha256(value);
}
