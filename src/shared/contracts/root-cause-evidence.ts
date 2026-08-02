import { contentSha256 } from './canonical-hash';

/** V6.2 W3：异常传播与根因证据路径的内部 UI 契约。 */
export const ROOT_CAUSE_EVIDENCE_PATH_CONTRACT = 'root_cause_evidence_path.v1' as const;

export const ROOT_CAUSE_EVIDENCE_TYPES = [
  'PHYSICAL_FLOW',
  'CONTROL_RELATION',
  'MECHANISM_ASSERTION',
  'STATISTICAL_ASSOCIATION',
  'CAUSAL_HYPOTHESIS',
  'CAUSAL_VALIDATED',
  'EVENT_OBSERVATION',
  'MODEL_ATTRIBUTION',
] as const;
export type RootCauseEvidenceType = (typeof ROOT_CAUSE_EVIDENCE_TYPES)[number];

/** 数值的语义与颜色/排序分离；RELATED/INFERRED/VALIDATED 不是概率。 */
export const ROOT_CAUSE_CLAIM_LEVELS = [
  'STRUCTURAL',
  'OBSERVED',
  'RELATED',
  'INFERRED',
  'VALIDATED',
] as const;
export type RootCauseClaimLevel = (typeof ROOT_CAUSE_CLAIM_LEVELS)[number];

export const ROOT_CAUSE_STRENGTH_SEMANTICS = [
  'NONE',
  'STRUCTURAL_CONFIDENCE',
  'CONDITIONAL_PROBABILITY',
  'ABSOLUTE_SHAP',
  'STATISTICAL_EFFECT',
] as const;
export type RootCauseStrengthSemantic = (typeof ROOT_CAUSE_STRENGTH_SEMANTICS)[number];

export type RootCausePathDirection = 'UPSTREAM' | 'DOWNSTREAM';

export interface RootCauseScope {
  process_code: string;
  batch_id: string;
  evidence_window: { start: string; end: string; timezone: string };
}

export interface RootCauseAnchor {
  node_id: string;
  field_code: string | null;
  display_name: string;
  node_code: string | null;
}

export interface RootCauseAnomalyFact {
  field_code: string;
  value: number | string | boolean | null;
  unit: string | null;
  observed_at: string | null;
  quality_code: string | null;
  quality_grade: string;
  verification_status: string;
  lineage_id: string;
  source_ref: string;
}

export interface RootCauseEvidenceLink {
  link_id: string;
  from_ref: string;
  to_ref: string;
  evidence_type: RootCauseEvidenceType;
  claim_level: RootCauseClaimLevel;
  strength: number | null;
  strength_semantics: RootCauseStrengthSemantic;
  lag_seconds: number | null;
  applicable_scope: {
    process_code: string;
    batch_id: string;
    condition_codes: string[];
  };
  evidence_count: number;
  interval: { low: number | null; high: number | null } | null;
  last_reviewed_at: string | null;
  source_ref: string;
  statement: string;
}

export interface RootCausePathNode {
  ref: string;
  display_name: string;
  node_code: string | null;
  linked_field_code: string | null;
}

export interface RootCausePath {
  path_id: string;
  direction: RootCausePathDirection;
  root_ref: string;
  anchor_ref: string;
  nodes: RootCausePathNode[];
  evidence_links: RootCauseEvidenceLink[];
  path_strength: number | null;
  strength_semantics: RootCauseStrengthSemantic;
  claim_level: RootCauseClaimLevel;
  statement: string;
}

export interface RootCauseEventEvidence {
  event_id: string;
  type: string;
  start: string;
  end: string | null;
  severity: string;
  source: string;
  evidence_type: 'EVENT_OBSERVATION';
  claim_level: 'OBSERVED';
  source_ref: string;
}

export interface RootCauseRuleEvidence {
  rule_ref: string;
  rule_code: string | null;
  description: string | null;
  related_to_anchor: boolean;
  evidence_type: 'MECHANISM_ASSERTION';
  claim_level: 'RELATED';
  source_ref: string;
}

export interface RootCauseModelAttribution {
  feature_ref: string;
  feature_name: string | null;
  shap_value: number | null;
  magnitude: number | null;
  direction: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'UNKNOWN';
  evidence_type: 'MODEL_ATTRIBUTION';
  claim_level: 'INFERRED';
  source_ref: string;
  model_version: string | null;
  statement: string;
}

export interface RootCauseBlockedReason {
  code: string;
  message: string;
  source_ref: string | null;
}

export interface RootCauseRetrievalSummary {
  canonical_hash: string;
  node_ids: string[];
  edge_ids: string[];
  excluded: Array<{ kind: 'node' | 'edge'; id: string; reason: string }>;
}

export interface RootCauseProjectionSummary {
  canonical_hash: string;
  included: Array<{ kind: string; id: string }>;
  excluded: Array<{ kind: string; id: string; reason: string }>;
}

export interface RootCauseEvidencePathResult {
  contract: typeof ROOT_CAUSE_EVIDENCE_PATH_CONTRACT;
  snapshot_ref: { id: string; sha256: string; artifact_uid: string };
  scope: RootCauseScope;
  task_id: number;
  anchor: RootCauseAnchor;
  anomaly_facts: RootCauseAnomalyFact[];
  paths: RootCausePath[];
  events: RootCauseEventEvidence[];
  rules: RootCauseRuleEvidence[];
  mechanism_evidence: RootCauseEvidenceLink[];
  model_attributions: RootCauseModelAttribution[];
  statistical_evidence: RootCauseEvidenceLink[];
  causal_evidence: RootCauseEvidenceLink[];
  blocked_reasons: RootCauseBlockedReason[];
  status: 'AVAILABLE' | 'PARTIAL' | 'BLOCKED';
  evidence_summary: {
    structural_links: number;
    observed_events: number;
    related_rules: number;
    model_attributions: number;
    statistical_links: number;
    causal_hypotheses: number;
    causal_validated: number;
  };
  retrieval: RootCauseRetrievalSummary;
  projection: RootCauseProjectionSummary;
  canonical_hash: string;
}

export function rootCauseEvidencePathSha256(value: Omit<RootCauseEvidencePathResult, 'canonical_hash'>): string {
  return contentSha256(value);
}
