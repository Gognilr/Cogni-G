import type { ContextProjectionBudget } from './canonical-context-ir';

/** V6.2 W2：图谱中心生产批次回放的稳定契约。 */
export const GRAPH_REPLAY_CONTRACT = 'graph_replay_timeline.v1' as const;
export const GRAPH_REPLAY_PROFILE = 'UI_REPLAY' as const;

export type GraphReplayStatus = 'READY' | 'PARTIAL' | 'BLOCKED';

export interface GraphReplayWindow {
  start: string;
  end: string;
  timezone: string;
  source: 'EVIDENCE_SNAPSHOT' | 'VIEWPORT';
}

export interface GraphReplayBucket {
  index: number;
  start: string;
  end: string;
  first_at: string | null;
  last_at: string | null;
  min: number | null;
  max: number | null;
  first: number | null;
  last: number | null;
  delta: number | null;
  rate_per_minute: number | null;
  n: number;
}

export interface GraphReplayMetricSeries {
  field_code: string;
  field_name: string;
  role: string | null;
  unit: string | null;
  value_semantics: string | null;
  source: 'LOCAL_HISTORIAN_AGGREGATE' | 'SNAPSHOT_FACT';
  buckets: GraphReplayBucket[];
}

export interface GraphReplayEvent {
  event_id: string;
  event_type: string;
  severity: string;
  started_at: string;
  ended_at: string | null;
  affected_node_ids: string[];
  description: string | null;
  source: string;
  task_id: number | null;
}

export interface GraphReplayQualityFlag {
  field_code: string;
  quality_type: string;
  quality_note: string | null;
  affected_duration_minutes: number | null;
  source: 'TASK_DATA_QUALITY_FLAGS';
}

export interface GraphReplayLabPoint {
  field_code: string;
  field_name: string;
  value: number | null;
  text_value: string | null;
  unit: string | null;
  at: string | null;
  relative_sample_time_minutes: number | null;
  grade: string | null;
  conclusion: string | null;
  source: 'TASK_PRODUCT_RESULT' | 'TASK_STAGE_RESULT';
}

export interface GraphReplayReconciliationPoint {
  run_id: string;
  field_code: string;
  at: string | null;
  adjustment: number | null;
  residual: number | null;
  residual_zscore: number | null;
  status: string;
  source: 'RECONCILIATION_RUN';
}

export interface GraphReplayGoldenPoint {
  field_code: string;
  value: number | null;
  unit: string | null;
  at: string | null;
  delta: number | null;
  standardized_deviation: number | null;
}

export interface GraphReplayGoldenLane {
  status: string;
  snapshot_id: string | null;
  batch_id: string | null;
  batch_no: string | null;
  points: GraphReplayGoldenPoint[];
  sample_batch_count?: number;
  selection_sha256?: string | null;
}

export interface GraphReplayDiagnostic {
  code: string;
  message: string;
  count?: number;
}

export interface GraphReplayTimeline {
  contract: typeof GRAPH_REPLAY_CONTRACT;
  status: GraphReplayStatus;
  /** Z1 ㊹：文件来源证据（未关联确认生产批次）回放时为 FILE_SOURCE，界面据此标注；权威快照为 AUTHORITATIVE。 */
  evidence_kind?: 'AUTHORITATIVE' | 'FILE_SOURCE';
  evidence_label?: string | null;
  authority: {
    snapshot_id: string;
    task_id: number;
    batch_id: string | null;
    batch_no: string | null;
    process_code: string;
    snapshot_status: string;
    snapshot_sha256: string | null;
  };
  window: {
    evidence: GraphReplayWindow;
    selected: GraphReplayWindow;
    bucket_count: number;
  };
  projection: {
    profile: typeof GRAPH_REPLAY_PROFILE;
    canonical_hash: string;
    included_count: number;
    excluded_count: number;
    budget: ContextProjectionBudget;
  };
  lanes: {
    metrics: GraphReplayMetricSeries[];
    events: GraphReplayEvent[];
    quality: GraphReplayQualityFlag[];
    lab: GraphReplayLabPoint[];
    reconciliation: GraphReplayReconciliationPoint[];
    golden: GraphReplayGoldenLane;
  };
  diagnostics: GraphReplayDiagnostic[];
  /** 明确声明响应不含 historian 原始点，便于 UI/审计边界检查。 */
  raw_points_externalized: false;
  canonical_hash: string;
}

export interface GraphReplayInput {
  snapshotId: string;
  windowStart?: string | null;
  windowEnd?: string | null;
  bucketCount?: number;
  anchorNodeId?: string | null;
}
