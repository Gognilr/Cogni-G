import type { ProductionEvidenceSnapshotContentV2, SnapshotEventV2, SnapshotFactV2 } from './production-evidence-snapshot-v2';

export const CANONICAL_CONTEXT_IR_CONTRACT = 'canonical_context_ir.v1' as const;
export const GRAPH_PROJECTION_CONTRACT = 'graph_projection.v1' as const;
export const CONTEXT_COMPILER_MANIFEST_CONTRACT = 'context_compiler_manifest.v1' as const;
export const CONTEXT_COMPILER_VERSION = 'v6.2-c2.1' as const;

export const CONTEXT_PROFILES = [
  'INTERNAL_NUMERIC',
  'INTERNAL_PHYSICS',
  'UI_REPLAY',
  'UI_ROOT_CAUSE',
  'OUTBOUND_LLM',
] as const;
export type ContextProfile = (typeof CONTEXT_PROFILES)[number];

export interface ContextProjectionBudget {
  max_nodes: number;
  max_edges: number;
  max_fields: number;
  max_facts: number;
  max_events: number;
  max_bytes: number;
  max_tokens: number;
}

export interface ContextScope {
  site: string | null;
  plant: string | null;
  process_code: string;
  batch_id: string;
}

export interface CanonicalContextFact extends SnapshotFactV2 {
  /** 字段语义集的稳定摘要；不复制另一份字段事实。 */
  semantic_revision: number | null;
  canonical_unit: string | null;
  sensitivity_level: string | null;
}

export interface CanonicalSemanticField {
  field_code: string;
  semantic_id: string | null;
  semantic_revision: number | null;
  quantity_kind: string | null;
  canonical_unit: string | null;
  value_semantics: string | null;
  instrument_role: string | null;
  decision_role: string | null;
  mapping_status: string | null;
  mapping_confidence: number | null;
  sensitivity_level: string | null;
}

export interface CanonicalContextProvenance {
  field_code: string;
  lineage_id: string;
  quality_grade: string;
  verification_status: string;
  source: 'PRODUCTION_EVIDENCE_SNAPSHOT';
}

export interface CanonicalGraphNode {
  node_id: string;
  node_type: string;
  display_name: string | null;
  node_code: string | null;
  parent_area_code: string | null;
  parent_stage_code: string | null;
  unit: string | null;
  linked_field_code: string | null;
  physical_constraints: Record<string, unknown> | null;
}

export interface CanonicalGraphEdge {
  edge_id: string;
  from_node: string;
  to_node: string;
  edge_type: string;
  medium: string | null;
  flow_quantity: number | null;
  flow_unit: string | null;
  linked_flow_field_code: string | null;
  is_feedback_loop: boolean;
}

export interface CanonicalGraphBinding {
  node_id: string;
  field_code: string;
  sort_order: number;
  is_external_send: boolean;
}

export interface CanonicalGraphRevision {
  id: string;
  sha256: string;
  process_code: string;
  nodes: CanonicalGraphNode[];
  edges: CanonicalGraphEdge[];
  field_bindings: CanonicalGraphBinding[];
}

export interface CanonicalContextIR {
  contract: typeof CANONICAL_CONTEXT_IR_CONTRACT;
  snapshot_ref: { id: string; sha256: string; artifact_uid: string };
  scope: ContextScope;
  semantics: {
    schema_sha256: string;
    artifact_uid: string;
    fields: CanonicalSemanticField[];
  };
  temporal_alignment: {
    evidence_window: ProductionEvidenceSnapshotContentV2['evidence_window'];
    lag_policy_sha256: string | null;
    multi_rate_policy_sha256: string | null;
    missing_policy_codes: string[];
  };
  facts: CanonicalContextFact[];
  events: SnapshotEventV2[];
  provenance: CanonicalContextProvenance[];
  graph_revision: CanonicalGraphRevision;
  units: { artifact_uid: string; sha256: string; content: Record<string, unknown> };
  mechanism_evidence: unknown[];
  causal_evidence: unknown[];
  constraints: { artifact_uid: string; sha256: string; rules: Array<Record<string, unknown>> };
  policy: { classification_revision: string | null; route: 'INTERNAL_ONLY' | 'OUTBOUND_LLM' };
  compiler: {
    version: typeof CONTEXT_COMPILER_VERSION;
    profile: 'FOUR_WAY';
    manifest_sha256: string | null;
  };
}

export interface ProjectionIncludedItem {
  kind: 'node' | 'edge' | 'field' | 'fact' | 'event' | 'constraint';
  id: string;
}

export interface ProjectionExcludedItem extends ProjectionIncludedItem {
  reason: string;
}

export interface ProjectionEnvelope {
  contract: typeof GRAPH_PROJECTION_CONTRACT;
  profile: ContextProfile;
  snapshot_ref: CanonicalContextIR['snapshot_ref'];
  scope: ContextScope;
  data: unknown;
  included: ProjectionIncludedItem[];
  excluded: ProjectionExcludedItem[];
  budget: ContextProjectionBudget & { used_bytes: number; used_tokens: number };
  canonical_hash: string;
}

export interface ContextCompilerManifest {
  contract: typeof CONTEXT_COMPILER_MANIFEST_CONTRACT;
  compiler_version: typeof CONTEXT_COMPILER_VERSION;
  snapshot_ref: CanonicalContextIR['snapshot_ref'];
  profiles: ContextProfile[];
  budget: ContextProjectionBudget;
  ir_sha256: string;
  manifest_sha256: string;
}

export interface CompiledCanonicalContext {
  contract: typeof CANONICAL_CONTEXT_IR_CONTRACT;
  ir: CanonicalContextIR;
  projections: Partial<Record<ContextProfile, ProjectionEnvelope>>;
  manifest: ContextCompilerManifest;
  canonical_hash: string;
}
