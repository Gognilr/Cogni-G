import { contentSha256 } from './canonical-hash';

export const PRODUCTION_EVIDENCE_SNAPSHOT_CONTRACT = 'production_evidence_snapshot.v2' as const;
/**
 * 持久化生命周期状态。legacy v1 行使用独立的 LEGACY_V1，尚未进入 v2 生命周期；
 * 七维内容裁决的 BLOCKED 仍在 evidence_status / evidence_json 中，v2 发布入口的
 * 不落库结果则使用 REJECTED。三者不能互相替换。
 */
export type ProductionEvidenceSnapshotStatus = 'VALID' | 'STALE' | 'REVOKED' | 'LEGACY_V1';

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

/** v2 发布校验失败：拒绝写入，不是已持久化快照的内容裁决状态。 */
export interface SnapshotBuildRejectedV2 {
  status: 'REJECTED';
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

export type SnapshotBuildResultV2 = SnapshotBuildRejectedV2 | SnapshotBuildPersistedV2;

export interface BlockedReasonProjectionV2 {
  blocked_reason_code: string | null;
  blocked_dims: string | null;
}

/**
 * 将七维首因投影到只读 SQL 列。输入顺序就是 evaluate() 的裁决顺序，
 * 因此 blocked_reason_code 保留第一首因，blocked_dims 保留完整维度集合。
 */
export function projectBlockedReasonsV2(reasons: unknown): BlockedReasonProjectionV2 {
  const rows = Array.isArray(reasons)
    ? reasons.filter((reason): reason is Record<string, unknown> => Boolean(reason) && typeof reason === 'object')
    : [];
  const code = rows.map(row => typeof row.code === 'string' ? row.code.trim() : '')
    .find(value => value.length > 0) ?? null;
  const dims = [...new Set(rows
    .map(row => typeof row.dim === 'string' ? row.dim.trim() : '')
    .filter(value => value.length > 0))];
  return {
    blocked_reason_code: code,
    blocked_dims: rows.length > 0 ? JSON.stringify(dims) : null,
  };
}

/** 从 v1 顶层 reasons[] / v2 consumer_refs.evidence_gate.reasons[] 读取首因。 */
export function projectBlockedReasonFromEvidenceJsonV2(evidenceJson: unknown): BlockedReasonProjectionV2 {
  let root: Record<string, unknown> | null = null;
  if (typeof evidenceJson === 'string') {
    try {
      const parsed: unknown = JSON.parse(evidenceJson);
      root = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
    } catch {
      return { blocked_reason_code: null, blocked_dims: null };
    }
  } else if (evidenceJson && typeof evidenceJson === 'object') {
    root = evidenceJson as Record<string, unknown>;
  }
  if (!root) return { blocked_reason_code: null, blocked_dims: null };
  const topReasons = Array.isArray(root.reasons) ? root.reasons : [];
  const consumerRefs = root.consumer_refs && typeof root.consumer_refs === 'object'
    ? root.consumer_refs as Record<string, unknown> : null;
  const evidenceGate = consumerRefs?.evidence_gate && typeof consumerRefs.evidence_gate === 'object'
    ? consumerRefs.evidence_gate as Record<string, unknown> : null;
  const nestedReasons = Array.isArray(evidenceGate?.reasons) ? evidenceGate.reasons : [];
  return projectBlockedReasonsV2(topReasons.length > 0 ? topReasons : nestedReasons);
}

/** 哈希只覆盖可重放的规范事实；snapshot id、actor、发布时间不进入内容身份。 */
export function productionEvidenceSnapshotSha256(content: ProductionEvidenceSnapshotContentV2): string {
  return contentSha256(content);
}
