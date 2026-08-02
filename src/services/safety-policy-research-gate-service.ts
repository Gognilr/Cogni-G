import {
  SAFETY_POLICY_RESEARCH_GATE_CONTRACT,
  safetyPolicyResearchGateSha256,
  type SafetyPolicyResearchGateInput,
  type SafetyPolicyResearchGateResult,
  type SafetyResearchBarrier,
  type SafetyResearchEnvironment,
  type SafetyResearchReview,
} from '../shared/contracts/safety-policy-research-gate';

export class SafetyPolicyResearchGateError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'SafetyPolicyResearchGateError';
    this.code = code;
  }
}

function clean(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function sortedUnique(values: readonly string[]): string[] { return [...new Set(values.map(clean).filter(Boolean))].sort(); }
function requireText(value: unknown, code: string, label: string): string {
  const normalized = clean(value);
  if (!normalized) throw new SafetyPolicyResearchGateError(code, `${label} 不能为空`);
  return normalized;
}
function finitePositiveInteger(value: unknown): boolean { return Number.isInteger(value) && Number(value) > 0; }

function normalizeEnvironment(environment: SafetyResearchEnvironment): SafetyResearchEnvironment {
  const normalized = {
    ...environment,
    environment_id: requireText(environment?.environment_id, 'ENVIRONMENT_ID_REQUIRED', 'environment.environment_id'),
    version: requireText(environment?.version, 'ENVIRONMENT_VERSION_REQUIRED', 'environment.version'),
    transition_hash: requireText(environment?.transition_hash, 'TRANSITION_HASH_REQUIRED', 'environment.transition_hash'),
    deterministic_seed: requireText(environment?.deterministic_seed, 'DETERMINISTIC_SEED_REQUIRED', 'environment.deterministic_seed'),
    source_ref: requireText(environment?.source_ref, 'ENVIRONMENT_SOURCE_REQUIRED', 'environment.source_ref'),
  };
  if (!finitePositiveInteger(normalized.scenario_count)) throw new SafetyPolicyResearchGateError('SCENARIO_COUNT_INVALID', 'environment.scenario_count 必须为正整数');
  if (typeof normalized.reproducible !== 'boolean' || typeof normalized.replayable !== 'boolean') throw new SafetyPolicyResearchGateError('ENVIRONMENT_FLAGS_INVALID', 'environment reproducible/replayable 必须是布尔值');
  return normalized;
}

function normalizeBarrier(barrier: SafetyResearchBarrier): SafetyResearchBarrier {
  const normalized = {
    ...barrier,
    barrier_ids: sortedUnique(Array.isArray(barrier?.barrier_ids) ? barrier.barrier_ids : []),
    invariant_set_hash: requireText(barrier?.invariant_set_hash, 'INVARIANT_SET_REQUIRED', 'barrier.invariant_set_hash'),
    domain_range_ref: requireText(barrier?.domain_range_ref, 'DOMAIN_RANGE_REQUIRED', 'barrier.domain_range_ref'),
    source_ref: requireText(barrier?.source_ref, 'BARRIER_SOURCE_REQUIRED', 'barrier.source_ref'),
  };
  if (normalized.barrier_ids.length === 0) throw new SafetyPolicyResearchGateError('BARRIER_IDS_REQUIRED', '至少需要一个控制屏障 ID');
  if (!['ABORT', 'ROLLBACK', 'SHADOW_ONLY'].includes(normalized.violation_action)) throw new SafetyPolicyResearchGateError('VIOLATION_ACTION_INVALID', 'violation_action 无效');
  return normalized;
}

function normalizeReview(review?: SafetyResearchReview): SafetyResearchReview | null {
  if (!review) return null;
  const reviewedAt = requireText(review.reviewed_at, 'REVIEW_TIME_REQUIRED', 'review.reviewed_at');
  const normalized = {
    ...review,
    author_id: requireText(review.author_id, 'REVIEW_AUTHOR_REQUIRED', 'review.author_id'),
    reviewer_id: requireText(review.reviewer_id, 'REVIEWER_REQUIRED', 'review.reviewer_id'),
    evidence_ref: requireText(review.evidence_ref, 'REVIEW_EVIDENCE_REQUIRED', 'review.evidence_ref'),
    reviewed_at: reviewedAt,
  };
  if (!['APPROVE_SHADOW', 'REJECT'].includes(normalized.decision)) throw new SafetyPolicyResearchGateError('REVIEW_DECISION_INVALID', 'review.decision 无效');
  if (!Number.isFinite(Date.parse(normalized.reviewed_at))) throw new SafetyPolicyResearchGateError('REVIEW_TIME_INVALID', 'review.reviewed_at 无效');
  return normalized;
}

export class SafetyPolicyResearchGateService {
  evaluate(input: SafetyPolicyResearchGateInput): SafetyPolicyResearchGateResult {
    if (!input || input.contract && input.contract !== SAFETY_POLICY_RESEARCH_GATE_CONTRACT) throw new SafetyPolicyResearchGateError('CONTRACT_INVALID', '安全策略研究契约版本不支持');
    const researchId = requireText(input.research_id, 'RESEARCH_ID_REQUIRED', 'research_id');
    const policyRef = requireText(input.policy_ref, 'POLICY_REF_REQUIRED', 'policy_ref');
    const policyHash = requireText(input.policy_hash, 'POLICY_HASH_REQUIRED', 'policy_hash');
    if (!['CONSTRAINED_POLICY', 'SAFE_RL'].includes(input.policy_family)) throw new SafetyPolicyResearchGateError('POLICY_FAMILY_INVALID', 'policy_family 无效');
    const environment = normalizeEnvironment(input.environment);
    const barrier = normalizeBarrier(input.barrier);
    const review = normalizeReview(input.review);
    const blockers: string[] = [];
    const execution = input.execution;
    if (!execution || execution.shadow_only !== true) blockers.push('SHADOW_ONLY_REQUIRED');
    if (execution?.direct_control_writes !== false) blockers.push(execution?.direct_control_writes === true ? 'DIRECT_CONTROL_FORBIDDEN' : 'DIRECT_CONTROL_FLAG_REQUIRED');
    if (!Array.isArray(execution?.control_channels)) blockers.push('CONTROL_CHANNELS_REQUIRED');
    else if (execution.control_channels.length > 0) blockers.push('CONTROL_CHANNEL_FORBIDDEN');
    if (execution?.production_delivery_requested === undefined) blockers.push('PRODUCTION_DELIVERY_FLAG_REQUIRED');
    else if (typeof execution.production_delivery_requested !== 'boolean') blockers.push('PRODUCTION_DELIVERY_FLAG_INVALID');
    else if (execution.production_delivery_requested === true) blockers.push('PRODUCTION_DELIVERY_FORBIDDEN');
    if (!finitePositiveInteger(execution?.timeout_ms)) blockers.push('TIMEOUT_REQUIRED');
    if (!clean(execution?.rollback_plan_ref)) blockers.push('ROLLBACK_PLAN_REQUIRED');
    if (environment.reproducible !== true) blockers.push('ENVIRONMENT_NOT_REPRODUCIBLE');
    if (environment.replayable !== true) blockers.push('REPLAY_REQUIRED');
    if (!review) blockers.push('INDEPENDENT_REVIEW_REQUIRED');
    else {
      if (review.author_id === review.reviewer_id) blockers.push('AUTHOR_REVIEWER_MUST_DIFFER');
      if (review.decision !== 'APPROVE_SHADOW') blockers.push('REVIEW_REJECTED');
    }
    const blocked = blockers.some(code => ['DIRECT_CONTROL_FORBIDDEN', 'CONTROL_CHANNEL_FORBIDDEN', 'PRODUCTION_DELIVERY_FORBIDDEN', 'SHADOW_ONLY_REQUIRED'].includes(code));
    const decision: SafetyPolicyResearchGateResult['decision'] = blocked ? 'BLOCKED' : blockers.length > 0 ? 'NO_GO' : 'GO_SHADOW_RESEARCH';
    const base = {
      contract: SAFETY_POLICY_RESEARCH_GATE_CONTRACT,
      research_id: researchId,
      policy_family: input.policy_family,
      decision,
      production_delivery: 'FORBIDDEN' as const,
      blockers: [...new Set(blockers)].sort(),
      environment: {
        environment_id: environment.environment_id,
        version: environment.version,
        transition_hash: environment.transition_hash,
        scenario_count: environment.scenario_count,
      },
      barrier: {
        barrier_ids: barrier.barrier_ids,
        invariant_set_hash: barrier.invariant_set_hash,
        violation_action: barrier.violation_action,
      },
      review: {
        reviewed: Boolean(review),
        independent: Boolean(review && review.author_id !== review.reviewer_id),
        decision: review?.decision ?? null,
      },
    } satisfies Omit<SafetyPolicyResearchGateResult, 'content_sha256'>;
    // policyRef/policyHash are validated inputs but deliberately not emitted as executable authority;
    // the result only carries the gate facts and remains a shadow research receipt.
    void policyRef;
    void policyHash;
    return { ...base, content_sha256: safetyPolicyResearchGateSha256(base) };
  }
}

export const safetyPolicyResearchGateService = new SafetyPolicyResearchGateService();
