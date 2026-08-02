import { contentHashRef, type HashRef } from './canonical-hash';

/** V6.2 H3：拓扑感知时空 Challenger 的离线/影子回放契约。 */
export const TOPOLOGY_TEMPORAL_CHALLENGER_CONTRACT = 'topology_temporal_challenger.v1' as const;

export const H3_DECISIONS = ['SHADOW_READY', 'HOLD', 'CIRCUIT_OPEN', 'BLOCKED'] as const;
export type H3Decision = typeof H3_DECISIONS[number];

export const H3_GRAPH_SOURCES = ['SERVER_DB_FACTS', 'SYNTHETIC_DEMO'] as const;
export type H3GraphSource = typeof H3_GRAPH_SOURCES[number];

export const H3_OBSERVATION_QUALITY = ['VALID', 'SUSPECT', 'INVALID'] as const;
export type H3ObservationQuality = typeof H3_OBSERVATION_QUALITY[number];

export interface H3GraphNode {
  node_id: string;
  node_code: string;
  process_code: string;
  graph_revision: string;
  field_codes: string[];
}

export interface H3GraphEdge {
  edge_id: string;
  from_node_id: string;
  to_node_id: string;
  edge_type: string;
  lag_seconds: number;
  weight: number | null;
  is_feedback_loop: boolean;
}

export interface H3Observation {
  observation_id: string;
  node_id: string;
  field_code: string;
  observed_at: string;
  value: number;
  unit: string;
  quality_status: H3ObservationQuality;
}

export interface H3SnapshotRef {
  snapshot_id: string;
  snapshot_sha256: HashRef;
  graph_revision: string;
  graph_sha256: HashRef;
  feature_schema_sha256: HashRef;
  immutable: true;
  replayable: true;
  source: H3GraphSource;
}

export interface H3TopologyPath {
  node_ids: string[];
  edge_ids: string[];
}

export interface H3Comparison {
  comparison_id: string;
  target_node_id: string;
  target_field_code: string;
  cutoff_at: string;
  actual_at: string;
  unit: string;
  champion_prediction: number;
  challenger_prediction: number;
  interval: { lower: number; upper: number };
  actual_value: number;
  latency_ms: number;
  failed: boolean;
  constraint_violation: boolean;
  feature_observation_ids: string[];
  topology_path: H3TopologyPath;
  snapshot_id: string;
}

export interface H3ExecutionBoundary {
  shadow_only: boolean;
  direct_control_writes: boolean;
  control_channels: string[];
  recommendation_writes: number;
  production_delivery_requested: boolean;
  timeout_ms: number;
}

export interface H3ResourceBudget {
  max_nodes: number;
  max_edges: number;
  max_observations: number;
  max_comparisons: number;
}

export const DEFAULT_H3_RESOURCE_BUDGET: H3ResourceBudget = Object.freeze({
  max_nodes: 10_000,
  max_edges: 30_000,
  max_observations: 100_000,
  max_comparisons: 10_000,
});

export interface TopologyTemporalChallengerInput {
  contract?: typeof TOPOLOGY_TEMPORAL_CHALLENGER_CONTRACT;
  replay_id: string;
  challenger_id: string;
  process_code: string;
  snapshot: H3SnapshotRef;
  nodes: H3GraphNode[];
  edges: H3GraphEdge[];
  observations: H3Observation[];
  comparisons: H3Comparison[];
  execution: H3ExecutionBoundary;
  resource_budget?: H3ResourceBudget;
}

export interface H3GraphSummary {
  node_count: number;
  edge_count: number;
  observation_count: number;
  feedback_edge_count: number;
}

export interface H3TemporalSummary {
  comparison_count: number;
  leakage_free: true;
  valid_interval_count: number;
  average_latency_ms: number | null;
  p95_latency_ms: number | null;
  failed_count: number;
  timeout_count: number;
  constraint_violation_count: number;
}

export interface H3ComparisonMetrics {
  evaluated_count: number;
  champion_mae: number | null;
  challenger_mae: number | null;
  regression_ratio: number | null;
  interval_coverage: number | null;
}

export interface H3ResourceUsage {
  node_count: number;
  edge_count: number;
  observation_count: number;
  comparison_count: number;
  budget: H3ResourceBudget;
}

export interface H3H6Handoff {
  same_snapshot: true;
  shadow_only: true;
  recommendation_writes: 0;
  direct_control_writes: false;
  auto_promotion: false;
  promotion_eligible: false;
}

export interface TopologyTemporalChallengerResult {
  contract: typeof TOPOLOGY_TEMPORAL_CHALLENGER_CONTRACT;
  replay_id: string;
  challenger_id: string;
  process_code: string;
  decision: H3Decision;
  production_delivery: 'FORBIDDEN';
  graph_summary: H3GraphSummary;
  temporal_summary: H3TemporalSummary;
  comparison_metrics: H3ComparisonMetrics;
  paired_records: H3Comparison[];
  resource_usage: H3ResourceUsage;
  feature_plan_sha256: HashRef;
  h6_handoff: H3H6Handoff;
  blockers: string[];
  warnings: string[];
  content_sha256: string;
}

export interface H3TopologyHashInput {
  graph_revision: string;
  nodes: H3GraphNode[];
  edges: H3GraphEdge[];
}

export interface H3FeatureSchemaHashInput {
  process_code: string;
  graph_revision: string;
  nodes: H3GraphNode[];
}

export interface H3SnapshotHashInput {
  snapshot_id: string;
  graph_revision: string;
  source: H3GraphSource;
  graph_sha256: HashRef;
  feature_schema_sha256: HashRef;
  nodes: H3GraphNode[];
  edges: H3GraphEdge[];
  observations: H3Observation[];
}

function byId<T extends { node_id?: string; edge_id?: string; observation_id?: string }>(left: T, right: T): number {
  const leftId = left.observation_id ?? left.edge_id ?? left.node_id ?? '';
  const rightId = right.observation_id ?? right.edge_id ?? right.node_id ?? '';
  return leftId.localeCompare(rightId);
}

function sortedNodes(nodes: H3GraphNode[]): H3GraphNode[] {
  return nodes.map(node => ({ ...node, field_codes: [...node.field_codes].sort() })).sort(byId);
}

function sortedEdges(edges: H3GraphEdge[]): H3GraphEdge[] {
  return [...edges].sort(byId);
}

function sortedObservations(observations: H3Observation[]): H3Observation[] {
  return [...observations].sort(byId);
}

export function topologyGraphSha256(input: H3TopologyHashInput): HashRef {
  return contentHashRef({
    graph_revision: input.graph_revision,
    nodes: sortedNodes(input.nodes),
    edges: sortedEdges(input.edges),
  });
}

export function topologyFeatureSchemaSha256(input: H3FeatureSchemaHashInput): HashRef {
  return contentHashRef({
    process_code: input.process_code,
    graph_revision: input.graph_revision,
    nodes: sortedNodes(input.nodes).map(node => ({
      node_id: node.node_id,
      field_codes: node.field_codes,
    })),
  });
}

export function topologySnapshotSha256(input: H3SnapshotHashInput): HashRef {
  return contentHashRef({
    snapshot_id: input.snapshot_id,
    graph_revision: input.graph_revision,
    source: input.source,
    graph_sha256: input.graph_sha256,
    feature_schema_sha256: input.feature_schema_sha256,
    nodes: sortedNodes(input.nodes),
    edges: sortedEdges(input.edges),
    observations: sortedObservations(input.observations),
  });
}
