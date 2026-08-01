import { contentSha256 } from './canonical-hash';

export const PRODUCTION_EVIDENCE_SNAPSHOT_CONTRACT = 'production_evidence_snapshot.v2' as const;
export type ProductionEvidenceSnapshotStatus = 'VALID' | 'STALE' | 'REVOKED' | 'BLOCKED';

export interface EvidenceWindowV2 {
  start: string;
  end: string;
  timezone: string;
}

export interface SnapshotArtifactAnchorV2 {
  artifact_uid: string;
  sha256: string;
}

export interface SnapshotFactV2 {
  field_code: string;
  value: number | string | boolean | null;
  unit: string | null;
  observed_at: string | null;
  effective_at: string | null;
  quality_code: string | null;
  quality_grade: string;
  verification_status: string;
  lineage_id: string;
}

export interface SnapshotEventV2 {
  event_id: string;
  type: string;
  start: string;
  end: string | null;
  severity: string;
  source: string;
}

export interface SnapshotModelRefV2 {
  model_registry_id: number;
  model_version: string;
  dataset_sha256: string;
  evidence_sha256: string;
  registry_status: string;
  qualification_status: string | null;
}

export interface SnapshotReconciliationRefV2 {
  run_id: string;
  model_id: string;
  model_version: number | null;
  model_definition_sha256: string | null;
  classification: string | null;
  window_start: string | null;
  window_end: string | null;
}

export interface ProductionEvidenceSnapshotContentV2 {
  contract: typeof PRODUCTION_EVIDENCE_SNAPSHOT_CONTRACT;
  process_code: string;
  production_batch_id: string;
  task_id: number;
  recommendation_id: number | null;
  evidence_window: EvidenceWindowV2;
  anchors: {
    graph: SnapshotArtifactAnchorV2;
    field_semantics: SnapshotArtifactAnchorV2;
    units: SnapshotArtifactAnchorV2;
    constraints: SnapshotArtifactAnchorV2;
  };
  lineage_ids: string[];
  facts: SnapshotFactV2[];
  events: SnapshotEventV2[];
  cycle_context: Record<string, unknown> | null;
  data_quality: Record<string, unknown>;
  model_refs: SnapshotModelRefV2[];
  reconciliation_refs: SnapshotReconciliationRefV2[];
  consumer_refs: Record<string, unknown>;
}

export interface SnapshotBlockReasonV2 {
  code: string;
  message: string;
}

export interface SnapshotBuildBlockedV2 {
  status: 'BLOCKED';
  persisted: false;
  reasons: SnapshotBlockReasonV2[];
}

export interface SnapshotBuildPersistedV2 {
  status: 'VALID';
  persisted: true;
  id: string;
  artifact_uid: string;
  snapshot_sha256: string;
  supersedes_snapshot_id: string | null;
  created_at: string;
}

export type SnapshotBuildResultV2 = SnapshotBuildBlockedV2 | SnapshotBuildPersistedV2;

/** 哈希只覆盖可重放的规范事实；snapshot id、actor、发布时间不进入内容身份。 */
export function productionEvidenceSnapshotSha256(content: ProductionEvidenceSnapshotContentV2): string {
  return contentSha256(content);
}

