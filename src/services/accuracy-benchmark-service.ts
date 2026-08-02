import {
  ACCURACY_BENCHMARK_CONTRACT,
  ACCURACY_SPLITS,
  accuracyBenchmarkSha256,
  type AccuracyBenchmarkInput,
  type AccuracyBenchmarkResult,
  type AccuracyRecord,
  type AccuracySplit,
  type AccuracySplitMetrics,
} from '../shared/contracts/accuracy-benchmark';

export class AccuracyBenchmarkError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'AccuracyBenchmarkError';
    this.code = code;
  }
}

function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function sortedUnique(values: string[]): string[] { return [...new Set(values.filter(Boolean))].sort(); }
function ratio(numerator: number, denominator: number): number | null { return denominator > 0 ? Number((numerator / denominator).toFixed(12)) : null; }

function validateRecord(record: AccuracyRecord): void {
  if (!record || !record.record_id || !record.batch_id || !record.condition_key || !Number.isFinite(Date.parse(record.observed_at))) {
    throw new AccuracyBenchmarkError('RECORD_IDENTITY_INVALID', '记录必须包含 record/batch/time/condition 身份');
  }
  if (!finite(record.actual)) throw new AccuracyBenchmarkError('ACTUAL_NON_FINITE', `记录 ${record.record_id} actual 非有限`);
  if (!['IN_DOMAIN', 'NEAR_BOUNDARY', 'OUT_OF_DOMAIN', 'UNKNOWN'].includes(record.ood_status)) throw new AccuracyBenchmarkError('OOD_STATUS_INVALID', `记录 ${record.record_id} OOD 无效`);
  if (record.predicted != null && !finite(record.predicted)) throw new AccuracyBenchmarkError('PREDICTED_NON_FINITE', `记录 ${record.record_id} predicted 非有限`);
  if (record.interval_lower != null && !finite(record.interval_lower)) throw new AccuracyBenchmarkError('INTERVAL_INVALID', `记录 ${record.record_id} interval_lower 非有限`);
  if (record.interval_upper != null && !finite(record.interval_upper)) throw new AccuracyBenchmarkError('INTERVAL_INVALID', `记录 ${record.record_id} interval_upper 非有限`);
  if (record.interval_lower != null && record.interval_upper != null && record.interval_lower > record.interval_upper) throw new AccuracyBenchmarkError('INTERVAL_ORDER_INVALID', `记录 ${record.record_id} 区间下界大于上界`);
  if (!Number.isInteger(record.missing_feature_count ?? 0) || (record.missing_feature_count ?? 0) < 0) throw new AccuracyBenchmarkError('MISSING_COUNT_INVALID', `记录 ${record.record_id} 缺失特征数无效`);
  if (record.refused !== true && record.refused !== false) throw new AccuracyBenchmarkError('REFUSAL_FLAG_INVALID', `记录 ${record.record_id} refused 无效`);
}

function metric(split: AccuracySplit, records: AccuracyRecord[]): AccuracySplitMetrics {
  const predicted = records.filter(record => !record.refused && finite(record.predicted));
  const errors = predicted.map(record => (record.predicted as number) - record.actual);
  const intervals = records.filter(record => finite(record.interval_lower) && finite(record.interval_upper));
  const coverage = intervals.filter(record => (record.interval_lower as number) <= record.actual && record.actual <= (record.interval_upper as number)).length;
  const expectedOod = records.filter(record => record.expected_ood === true);
  const detectedOod = records.filter(record => record.ood_status === 'OUT_OF_DOMAIN' || record.ood_status === 'NEAR_BOUNDARY');
  const truePositive = records.filter(record => record.expected_ood === true && (record.ood_status === 'OUT_OF_DOMAIN' || record.ood_status === 'NEAR_BOUNDARY')).length;
  const missing = records.reduce((sum, record) => sum + (record.missing_feature_count ?? 0), 0);
  const ruleHits = records.filter(record => record.rule_violation === true).length;
  return {
    split,
    record_count: records.length,
    batch_count: new Set(records.map(record => record.batch_id)).size,
    predicted_count: predicted.length,
    refused_count: records.filter(record => record.refused).length,
    refusal_rate: ratio(records.filter(record => record.refused).length, records.length),
    mae: errors.length > 0 ? Number((errors.reduce((sum, error) => sum + Math.abs(error), 0) / errors.length).toFixed(12)) : null,
    rmse: errors.length > 0 ? Number(Math.sqrt(errors.reduce((sum, error) => sum + error * error, 0) / errors.length).toFixed(12)) : null,
    interval_count: intervals.length,
    interval_coverage: ratio(coverage, intervals.length),
    ood_expected_count: expectedOod.length,
    ood_detected_count: detectedOod.length,
    ood_true_positive_count: truePositive,
    ood_recall: ratio(truePositive, expectedOod.length),
    rule_violation_count: ruleHits,
    rule_hit_rate: ratio(ruleHits, records.length),
    missing_feature_count: missing,
    missing_rate: ratio(records.filter(record => (record.missing_feature_count ?? 0) > 0).length, records.length),
  };
}

export class AccuracyBenchmarkService {
  evaluate(input: AccuracyBenchmarkInput): AccuracyBenchmarkResult {
    if (!input || typeof input.target_name !== 'string' || !input.target_name.trim()) throw new AccuracyBenchmarkError('TARGET_REQUIRED', 'target_name 不能为空');
    if (!Array.isArray(input.records) || input.records.length === 0 || input.records.length > 100000) throw new AccuracyBenchmarkError('RECORDS_INVALID', 'records 必须为 1–100000 条');
    const records = input.records.slice().sort((a, b) => a.record_id.localeCompare(b.record_id));
    const recordIds = new Set<string>();
    for (const record of records) {
      validateRecord(record);
      if (recordIds.has(record.record_id)) throw new AccuracyBenchmarkError('RECORD_DUPLICATE', `记录 ${record.record_id} 重复`);
      recordIds.add(record.record_id);
    }
    const batchLatest = new Map<string, number>();
    for (const record of records) batchLatest.set(record.batch_id, Math.max(batchLatest.get(record.batch_id) ?? 0, Date.parse(record.observed_at)));
    const batchesByTime = [...batchLatest.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([batch]) => batch);
    const batchCount = batchesByTime.length;
    const timeCount = input.time_holdout_batch_count ?? 1;
    const batchHoldoutCount = input.batch_holdout_batch_count ?? 1;
    if (!Number.isInteger(timeCount) || timeCount < 0 || !Number.isInteger(batchHoldoutCount) || batchHoldoutCount < 0 || timeCount + batchHoldoutCount >= batchCount + 1) throw new AccuracyBenchmarkError('SPLIT_CONFIG_INVALID', '留出批次数量无效');
    const timeBatches = new Set(batchesByTime.slice(Math.max(0, batchCount - timeCount)));
    const remainingAfterTime = batchesByTime.filter(batch => !timeBatches.has(batch));
    const batchBatches = new Set(remainingAfterTime.slice(Math.max(0, remainingAfterTime.length - batchHoldoutCount)));
    const conditionKeys = new Set((input.condition_holdout_keys || []).map(value => String(value).trim()).filter(Boolean));
    const assignment = new Map<string, AccuracySplit>();
    for (const record of records) {
      let split: AccuracySplit = 'TRAINING_BASELINE';
      if (timeBatches.has(record.batch_id)) split = 'TIME_HOLDOUT';
      else if (batchBatches.has(record.batch_id)) split = 'BATCH_HOLDOUT';
      else if (record.is_extreme === true) split = 'EXTREME_HOLDOUT';
      else if (conditionKeys.has(record.condition_key)) split = 'CONDITION_HOLDOUT';
      assignment.set(record.record_id, split);
    }
    const splitBatchIds = Object.fromEntries(ACCURACY_SPLITS.map(split => [split, sortedUnique(records.filter(record => assignment.get(record.record_id) === split).map(record => record.batch_id))])) as Record<AccuracySplit, string[]>;
    const splitMetrics = Object.fromEntries(ACCURACY_SPLITS.map(split => [split, metric(split, records.filter(record => assignment.get(record.record_id) === split))])) as Record<AccuracySplit, AccuracySplitMetrics>;
    const minBatches = input.min_production_batches ?? 3;
    const claimBlockReasons: string[] = [];
    if (input.data_origin !== 'REAL_PRODUCTION') claimBlockReasons.push('DATA_ORIGIN_NOT_REAL_PRODUCTION');
    if (batchCount < minBatches) claimBlockReasons.push('PRODUCTION_BATCH_COUNT_BELOW_MINIMUM');
    if (input.signed_off !== true) claimBlockReasons.push('NO_INDEPENDENT_SIGNOFF');
    const claimStatus: AccuracyBenchmarkResult['claim_status'] = claimBlockReasons.length > 0 ? 'NO_FIELD_CONCLUSION' : 'EVIDENCE_READY';
    const base = {
      contract: ACCURACY_BENCHMARK_CONTRACT,
      target_name: input.target_name.trim(),
      data_origin: input.data_origin,
      record_count: records.length,
      production_batch_count: batchCount,
      split_batch_ids: splitBatchIds,
      split_metrics: splitMetrics,
      claim_status: claimStatus,
      claim_block_reasons: sortedUnique(claimBlockReasons),
    };
    return { ...base, content_sha256: accuracyBenchmarkSha256(base) };
  }
}

export const accuracyBenchmarkService = new AccuracyBenchmarkService();

// V6.1 M11 的旧式可注入基准接口仍由历史专项门禁直接加载；保留为兼容导出，
// 不与当前基于生产证据记录的 AccuracyBenchmarkService 混用。
export {
  buildGroupedFolds,
  pairedBootstrapCi,
  runAccuracyBenchmark,
} from './accuracy-benchmark-legacy';
export type {
  AccuracyVerdict,
  BenchmarkComparison,
  BenchmarkOptions,
  BenchmarkPrediction,
  BenchmarkReport,
  BenchmarkSample,
  BenchmarkVariant,
  GroupedFold,
  VariantMetrics,
} from './accuracy-benchmark-legacy';
