export type PilotMode = 'HISTORICAL_BLIND' | 'OFFLINE_SHADOW';
export type BatchState = 'PLANNED' | 'IMPORTED' | 'PREDICTION_FROZEN' | 'RESULT_UNLOCKED';

export interface ReadinessGate {
  process_code: string;
  declared_material_scope: string[];
  declared_operating_regimes: string[];
  time_out_definition: string;
  required_target_fields: string[];
  expected_ood_boundary: string;
  planned_min_independent_batches: number;
  planned_min_calendar_days: number;
}

export interface PilotBatchPlan {
  batch_id: string;
  production_at: string;
  material_scope: string;
  operating_regime: string;
  is_time_out: boolean;
  expected_input_sha256?: string;
}

export interface PilotPlan {
  schema_version: 1;
  pilot_id: string;
  mode: PilotMode;
  frozen_at: string;
  frozen_by: string;
  readiness_gate: ReadinessGate;
  batches: PilotBatchPlan[];
}

export interface PilotInputArtifact {
  schema_version: 1;
  batch_id: string;
  imported_at: string;
  source_receipts: Array<{
    receipt_id: string;
    source_file_sha256: string;
    source_declared_by: string;
  }>;
  feature_snapshot_sha256: string;
  data_quality_status: 'A' | 'B' | 'C' | 'D';
}

export interface FrozenPredictionArtifact {
  schema_version: 1;
  batch_id: string;
  predicted_at: string;
  model_registry_id: number;
  model_version: string;
  data_passed: boolean;
  ood_status: 'IN' | 'NEAR' | 'OUT' | 'UNKNOWN';
  evidence_gate_status: 'Qualified' | 'Conditional' | 'Experimental' | 'Blocked';
  blocked_reasons: string[];
  targets: Array<{
    field_code: string;
    predicted_value: number;
    predicted_lower?: number;
    predicted_upper?: number;
  }>;
  recommendations: Array<{
    field_code: string;
    recommended_value: number;
  }>;
}

export interface ResultArtifact {
  schema_version: 1;
  batch_id: string;
  observed_at: string;
  source_file_sha256: string;
  source_declared_by: string;
  targets: Array<{
    field_code: string;
    actual_value: number;
    unit?: string;
    lineage_id: string;
  }>;
}

export interface BatchLedgerEntry {
  batch_id: string;
  production_at: string;
  state: BatchState;
  input_sha256: string | null;
  prediction_sha256: string | null;
  result_sha256: string | null;
  comparison_sha256: string | null;
}

export interface AuditEntry {
  seq: number;
  at: string;
  action: string;
  batch_id: string | null;
  artifact_sha256: string | null;
  previous_hash: string;
  entry_hash: string;
}

export interface PilotWorkspaceState {
  schema_version: 1;
  pilot_id: string;
  mode: PilotMode;
  plan_sha256: string;
  created_at: string;
  batches: BatchLedgerEntry[];
  audit: AuditEntry[];
  report_json_sha256?: string | null;
  report_markdown_sha256?: string | null;
}
