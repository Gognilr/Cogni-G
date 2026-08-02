import {
  CONTROLLED_PILOT_CONTRACT,
  controlledPilotSha256,
  type ControlledPilotClaimStatus,
  type ControlledPilotComparison,
  type ControlledPilotInput,
  type ControlledPilotMetricAggregate,
  type ControlledPilotMetricCategory,
  type ControlledPilotMetricObservation,
  type ControlledPilotResult,
  type ControlledPilotSignoff,
} from '../shared/contracts/controlled-pilot';

export class ControlledPilotError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'ControlledPilotError';
    this.code = code;
  }
}

function clean(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function sortedUnique(values: readonly string[]): string[] { return [...new Set(values.map(clean).filter(Boolean))].sort(); }
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function nonNegativeInteger(value: unknown): boolean { return Number.isInteger(value) && Number(value) >= 0; }
function mean(values: number[]): number { return values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(12)) : 0; }

function requireText(value: unknown, code: string, label: string): string {
  const normalized = clean(value);
  if (!normalized) throw new ControlledPilotError(code, `${label} 不能为空`);
  return normalized;
}

function validateMetric(metric: ControlledPilotMetricObservation, category: ControlledPilotMetricCategory, comparisonId: string): void {
  requireText(metric.metric_code, 'METRIC_CODE_REQUIRED', `${comparisonId}.${category}.metric_code`);
  requireText(metric.unit, 'METRIC_UNIT_REQUIRED', `${comparisonId}.${category}.unit`);
  requireText(metric.source_ref, 'METRIC_SOURCE_REQUIRED', `${comparisonId}.${category}.source_ref`);
  if (!finite(metric.baseline_value) || !finite(metric.advice_value)) {
    throw new ControlledPilotError('METRIC_VALUE_NON_FINITE', `${comparisonId}.${category}.${metric.metric_code} 数值必须有限`);
  }
}

function validateSignoff(signoff: ControlledPilotSignoff): void {
  requireText(signoff.user_id, 'SIGNOFF_USER_REQUIRED', 'signoff.user_id');
  requireText(signoff.evidence_ref, 'SIGNOFF_EVIDENCE_REQUIRED', 'signoff.evidence_ref');
  if (!['PROJECT_OWNER', 'PROCESS_OWNER'].includes(signoff.role)) throw new ControlledPilotError('SIGNOFF_ROLE_INVALID', '签字角色必须是项目负责人或工艺负责人');
  const signedAt = requireText(signoff.signed_at, 'SIGNOFF_TIME_REQUIRED', 'signoff.signed_at');
  if (!Number.isFinite(Date.parse(signedAt))) throw new ControlledPilotError('SIGNOFF_TIME_INVALID', '签字时间无效');
}

function validateComparison(input: ControlledPilotInput, comparison: ControlledPilotComparison): void {
  const comparisonId = requireText(comparison.comparison_id, 'COMPARISON_ID_REQUIRED', 'comparison_id');
  const processCode = requireText(comparison.process_code, 'PROCESS_REQUIRED', `${comparisonId}.process_code`);
  if (processCode !== clean(input.process_code)) throw new ControlledPilotError('PROCESS_MISMATCH', `${comparisonId} 跨工艺，拒绝合并试点结果`);
  requireText(comparison.user_id, 'USER_REQUIRED', `${comparisonId}.user_id`);
  requireText(comparison.baseline_batch_id, 'BASELINE_BATCH_REQUIRED', `${comparisonId}.baseline_batch_id`);
  requireText(comparison.advice_run_id, 'ADVICE_RUN_REQUIRED', `${comparisonId}.advice_run_id`);
  requireText(comparison.evidence_snapshot_id, 'EVIDENCE_SNAPSHOT_REQUIRED', `${comparisonId}.evidence_snapshot_id`);
  requireText(comparison.recommendation_id, 'RECOMMENDATION_REQUIRED', `${comparisonId}.recommendation_id`);
  if (!input.shadow_only) requireText(comparison.advice_batch_id, 'ADVICE_BATCH_REQUIRED', `${comparisonId}.advice_batch_id`);
  if (!comparison.constraints || !['PASS', 'CONDITIONAL', 'BLOCKED'].includes(comparison.constraints.status)) throw new ControlledPilotError('CONSTRAINT_STATUS_INVALID', `${comparisonId} 约束状态无效`);
  if (!nonNegativeInteger(comparison.constraints.violation_count)) throw new ControlledPilotError('CONSTRAINT_COUNT_INVALID', `${comparisonId} 约束违例数无效`);
  requireText(comparison.constraints.source_ref, 'CONSTRAINT_SOURCE_REQUIRED', `${comparisonId}.constraints.source_ref`);
  if (!comparison.adoption || !['ACCEPTED', 'REJECTED', 'OVERRIDDEN', 'NOT_APPLICABLE'].includes(comparison.adoption.decision)) throw new ControlledPilotError('ADOPTION_DECISION_INVALID', `${comparisonId} 采纳状态无效`);
  requireText(comparison.adoption.source_ref, 'ADOPTION_SOURCE_REQUIRED', `${comparisonId}.adoption.source_ref`);
  if (typeof comparison.adoption.rollback_performed !== 'boolean') throw new ControlledPilotError('ROLLBACK_FLAG_INVALID', `${comparisonId} 回退标记无效`);
  if (!comparison.manual_burden || !finite(comparison.manual_burden.completion_minutes) || comparison.manual_burden.completion_minutes < 0 || !nonNegativeInteger(comparison.manual_burden.help_requests) || !nonNegativeInteger(comparison.manual_burden.manual_steps)) throw new ControlledPilotError('MANUAL_BURDEN_INVALID', `${comparisonId} 人工负担数据无效`);
  requireText(comparison.manual_burden.source_ref, 'MANUAL_BURDEN_SOURCE_REQUIRED', `${comparisonId}.manual_burden.source_ref`);
  for (const [category, metrics] of [['QUALITY', comparison.quality], ['ENERGY', comparison.energy], ['BENEFIT', comparison.benefit]] as const) {
    if (!Array.isArray(metrics) || metrics.length === 0) throw new ControlledPilotError('METRIC_CATEGORY_EMPTY', `${comparisonId}.${category} 至少需要一条基线/建议观测`);
    for (const metric of metrics) validateMetric(metric, category, comparisonId);
  }
}

function aggregateMetrics(comparisons: ControlledPilotComparison[]): ControlledPilotMetricAggregate[] {
  const buckets = new Map<string, { category: ControlledPilotMetricCategory; metricCode: string; unit: string; baseline: number[]; advice: number[]; refs: string[] }>();
  const categories: Array<[ControlledPilotMetricCategory, keyof Pick<ControlledPilotComparison, 'quality' | 'energy' | 'benefit'>]> = [
    ['QUALITY', 'quality'], ['ENERGY', 'energy'], ['BENEFIT', 'benefit'],
  ];
  for (const comparison of comparisons) {
    for (const [category, key] of categories) {
      for (const metric of comparison[key]) {
        const metricCode = clean(metric.metric_code);
        const unit = clean(metric.unit);
        const bucketKey = `${category}\u0000${metricCode}\u0000${unit}`;
        const bucket = buckets.get(bucketKey) ?? { category, metricCode, unit, baseline: [], advice: [], refs: [] };
        bucket.baseline.push(metric.baseline_value);
        bucket.advice.push(metric.advice_value);
        bucket.refs.push(clean(metric.source_ref));
        buckets.set(bucketKey, bucket);
      }
    }
  }
  return [...buckets.values()]
    .sort((a, b) => `${a.category}\u0000${a.metricCode}\u0000${a.unit}`.localeCompare(`${b.category}\u0000${b.metricCode}\u0000${b.unit}`))
    .map(bucket => {
      const baselineMean = mean(bucket.baseline);
      const adviceMean = mean(bucket.advice);
      return {
        category: bucket.category,
        metric_code: bucket.metricCode,
        unit: bucket.unit,
        observation_count: bucket.baseline.length,
        baseline_mean: baselineMean,
        advice_mean: adviceMean,
        delta_mean: Number((adviceMean - baselineMean).toFixed(12)),
        source_refs: sortedUnique(bucket.refs),
      };
    });
}

function countClaims(status: ControlledPilotResult['status']): ControlledPilotClaimStatus {
  if (status === 'SIGNED') return 'FIELD_EVIDENCE_READY';
  if (status === 'REVIEW_REQUIRED') return 'REPORT_ONLY';
  return 'NO_FIELD_CONCLUSION';
}

export class ControlledPilotService {
  evaluate(input: ControlledPilotInput): ControlledPilotResult {
    if (!input || input.contract && input.contract !== CONTROLLED_PILOT_CONTRACT) throw new ControlledPilotError('CONTRACT_INVALID', '试点契约版本不支持');
    if (input.shadow_only !== undefined && typeof input.shadow_only !== 'boolean') throw new ControlledPilotError('CONTROL_BOUNDARY_INVALID', 'shadow_only 必须是布尔值');
    if (input.direct_control_writes !== undefined && typeof input.direct_control_writes !== 'boolean') throw new ControlledPilotError('CONTROL_BOUNDARY_INVALID', 'direct_control_writes 必须是布尔值');
    const pilotId = requireText(input.pilot_id, 'PILOT_ID_REQUIRED', 'pilot_id');
    const processCode = requireText(input.process_code, 'PROCESS_REQUIRED', 'process_code');
    if (!['REAL_PRODUCTION', 'SYNTHETIC', 'MIXED'].includes(input.data_origin)) throw new ControlledPilotError('DATA_ORIGIN_INVALID', 'data_origin 无效');
    if (!Array.isArray(input.comparisons) || input.comparisons.length === 0 || input.comparisons.length > 1000) throw new ControlledPilotError('COMPARISONS_INVALID', 'comparisons 必须为 1–1000 组');
    if (!Array.isArray(input.selected_user_ids) || input.selected_user_ids.length === 0) throw new ControlledPilotError('USERS_REQUIRED', '至少选择一个试点用户');
    for (const refGroup of [input.source_refs?.evidence_snapshot_ids, input.source_refs?.recommendation_ids, input.source_refs?.feedback_ids]) {
      if (!Array.isArray(refGroup) || refGroup.length === 0 || refGroup.some(ref => !clean(ref))) throw new ControlledPilotError('SOURCE_REFS_REQUIRED', '试点必须保留证据快照、建议和反馈引用');
    }
    const comparisons = [...input.comparisons].sort((a, b) => clean(a.comparison_id).localeCompare(clean(b.comparison_id)));
    const comparisonIds = new Set<string>();
    for (const comparison of comparisons) {
      validateComparison(input, comparison);
      const id = clean(comparison.comparison_id);
      if (comparisonIds.has(id)) throw new ControlledPilotError('COMPARISON_DUPLICATE', `comparison ${id} 重复`);
      comparisonIds.add(id);
    }
    const selectedUsers = sortedUnique(input.selected_user_ids);
    if (comparisons.some(comparison => !selectedUsers.includes(clean(comparison.user_id)))) throw new ControlledPilotError('USER_OUTSIDE_SCOPE', '比较记录包含未列入试点范围的用户');

    if (typeof input.low_risk_scope !== 'boolean') throw new ControlledPilotError('LOW_RISK_SCOPE_INVALID', 'low_risk_scope 必须是布尔值');
    if (typeof input.rollback_tested !== 'boolean') throw new ControlledPilotError('ROLLBACK_FLAG_INVALID', 'rollback_tested 必须是布尔值');
    const hardBlockReasons: string[] = [];
    if (input.low_risk_scope !== true) hardBlockReasons.push('LOW_RISK_SCOPE_REQUIRED');
    if (input.direct_control_writes !== false) {
      hardBlockReasons.push(input.direct_control_writes === true ? 'DIRECT_CONTROL_CHANNEL_FORBIDDEN' : 'DIRECT_CONTROL_BOUNDARY_REQUIRED');
    }
    const claimBlockReasons: string[] = [];
    if (input.data_origin !== 'REAL_PRODUCTION') claimBlockReasons.push('DATA_ORIGIN_NOT_REAL_PRODUCTION');
    if (input.rollback_tested !== true) claimBlockReasons.push('ROLLBACK_NOT_VERIFIED');
    if (comparisons.some(comparison => comparison.constraints.status === 'BLOCKED')) claimBlockReasons.push('CONSTRAINT_BLOCKED');
    const signoffs = Array.isArray(input.signoffs) ? input.signoffs.slice().sort((a, b) => `${a.role}\u0000${a.user_id}`.localeCompare(`${b.role}\u0000${b.user_id}`)) : [];
    for (const signoff of signoffs) validateSignoff(signoff);
    const projectOwner = signoffs.find(signoff => signoff.role === 'PROJECT_OWNER');
    const processOwner = signoffs.find(signoff => signoff.role === 'PROCESS_OWNER');
    if (!projectOwner || !processOwner) claimBlockReasons.push('FIELD_SIGNOFF_REQUIRED');
    else if (projectOwner.user_id === processOwner.user_id) claimBlockReasons.push('INDEPENDENT_SIGNOFF_REQUIRED');
    const sourceSnapshotIds = sortedUnique(input.source_refs.evidence_snapshot_ids);
    const sourceRecommendationIds = sortedUnique(input.source_refs.recommendation_ids);
    const sourceFeedbackIds = sortedUnique(input.source_refs.feedback_ids);
    const comparisonBatchIds = comparisons.flatMap(comparison => [clean(comparison.baseline_batch_id), clean(comparison.advice_batch_id)]).filter(Boolean);
    if (input.data_origin === 'REAL_PRODUCTION' && comparisonBatchIds.length < comparisons.length * 2) claimBlockReasons.push('REAL_BATCH_REF_REQUIRED');
    if (sourceSnapshotIds.length === 0 || sourceRecommendationIds.length === 0 || sourceFeedbackIds.length === 0) claimBlockReasons.push('SOURCE_REF_INCOMPLETE');

    const status: ControlledPilotResult['status'] = hardBlockReasons.length > 0
      ? 'BLOCKED'
      : input.shadow_only === true
        ? 'SHADOW_ONLY'
        : claimBlockReasons.length > 0
          ? 'NO_FIELD_CONCLUSION'
      : comparisons.some(comparison => comparison.constraints.status === 'BLOCKED')
        ? 'NO_FIELD_CONCLUSION'
        : comparisons.some(comparison => comparison.constraints.status === 'CONDITIONAL')
          ? 'REVIEW_REQUIRED'
          : 'SIGNED';
    const metricAggregates = aggregateMetrics(comparisons);
    const constraintSummary = comparisons.reduce((summary, comparison) => {
      summary[`${comparison.constraints.status.toLowerCase()}_count` as 'pass_count' | 'conditional_count' | 'blocked_count'] += 1;
      summary.violation_count += comparison.constraints.violation_count;
      return summary;
    }, { pass_count: 0, conditional_count: 0, blocked_count: 0, violation_count: 0 });
    const adoptionSummary = comparisons.reduce((summary, comparison) => {
      const decision = comparison.adoption.decision.toLowerCase();
      summary[`${decision}_count` as 'accepted_count' | 'rejected_count' | 'overridden_count' | 'not_applicable_count'] += 1;
      summary.offered_count += comparison.adoption.decision === 'NOT_APPLICABLE' ? 0 : 1;
      summary.rollback_count += comparison.adoption.rollback_performed ? 1 : 0;
      return summary;
    }, { offered_count: 0, accepted_count: 0, rejected_count: 0, overridden_count: 0, not_applicable_count: 0, rollback_count: 0 });
    const base = {
      contract: CONTROLLED_PILOT_CONTRACT,
      pilot_id: pilotId,
      process_code: processCode,
      data_origin: input.data_origin,
      status,
      claim_status: countClaims(status),
      claim_block_reasons: sortedUnique([...hardBlockReasons, ...claimBlockReasons]),
      selected_user_ids: selectedUsers,
      selected_batch_ids: sortedUnique(comparisonBatchIds),
      comparison_count: comparisons.length,
      metric_aggregates: metricAggregates,
      constraint_summary: constraintSummary,
      adoption_summary: adoptionSummary,
      manual_burden_summary: {
        mean_completion_minutes: mean(comparisons.map(comparison => comparison.manual_burden.completion_minutes)),
        mean_help_requests: mean(comparisons.map(comparison => comparison.manual_burden.help_requests)),
        mean_manual_steps: mean(comparisons.map(comparison => comparison.manual_burden.manual_steps)),
      },
      source_refs: {
        evidence_snapshot_ids: sourceSnapshotIds,
        recommendation_ids: sourceRecommendationIds,
        feedback_ids: sourceFeedbackIds,
      },
      signoff_user_ids: sortedUnique(signoffs.map(signoff => signoff.user_id)),
    } satisfies Omit<ControlledPilotResult, 'content_sha256'>;
    return { ...base, content_sha256: controlledPilotSha256(base) };
  }
}

export const controlledPilotService = new ControlledPilotService();
