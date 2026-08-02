import { contentSha256 } from './canonical-hash';

/** V6.2 V3：按 production batch 分组的预测准确性/校准基准。 */
export const ACCURACY_BENCHMARK_CONTRACT = 'accuracy_benchmark.v1' as const;
export const ACCURACY_SPLITS = ['TRAINING_BASELINE', 'TIME_HOLDOUT', 'BATCH_HOLDOUT', 'CONDITION_HOLDOUT', 'EXTREME_HOLDOUT'] as const;
export type AccuracySplit = typeof ACCURACY_SPLITS[number];

export interface AccuracyRecord {
  record_id: string;
  batch_id: string;
  observed_at: string;
  condition_key: string;
  actual: number;
  predicted?: number | null;
  interval_lower?: number | null;
  interval_upper?: number | null;
  refused: boolean;
  ood_status: 'IN_DOMAIN' | 'NEAR_BOUNDARY' | 'OUT_OF_DOMAIN' | 'UNKNOWN';
  expected_ood?: boolean | null;
  rule_violation?: boolean;
  missing_feature_count?: number;
  is_extreme?: boolean;
}

export interface AccuracyBenchmarkInput {
  contract?: typeof ACCURACY_BENCHMARK_CONTRACT;
  target_name: string;
  data_origin: 'REAL_PRODUCTION' | 'SYNTHETIC' | 'MIXED';
  records: AccuracyRecord[];
  time_holdout_batch_count?: number;
  batch_holdout_batch_count?: number;
  condition_holdout_keys?: string[];
  min_production_batches?: number;
  signed_off?: boolean;
}

export interface AccuracySplitMetrics {
  split: AccuracySplit;
  record_count: number;
  batch_count: number;
  predicted_count: number;
  refused_count: number;
  refusal_rate: number | null;
  mae: number | null;
  rmse: number | null;
  interval_count: number;
  interval_coverage: number | null;
  ood_expected_count: number;
  ood_detected_count: number;
  ood_true_positive_count: number;
  ood_recall: number | null;
  rule_violation_count: number;
  rule_hit_rate: number | null;
  missing_feature_count: number;
  missing_rate: number | null;
}

export interface AccuracyBenchmarkResult {
  contract: typeof ACCURACY_BENCHMARK_CONTRACT;
  target_name: string;
  data_origin: AccuracyBenchmarkInput['data_origin'];
  record_count: number;
  production_batch_count: number;
  split_batch_ids: Record<AccuracySplit, string[]>;
  split_metrics: Record<AccuracySplit, AccuracySplitMetrics>;
  claim_status: 'NO_FIELD_CONCLUSION' | 'REPORT_ONLY' | 'EVIDENCE_READY';
  claim_block_reasons: string[];
  content_sha256: string;
}

export function accuracyBenchmarkSha256(value: Omit<AccuracyBenchmarkResult, 'content_sha256'>): string {
  return contentSha256(value);
}
