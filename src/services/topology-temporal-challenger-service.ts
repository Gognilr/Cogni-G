import {
  assertHashRef,
  contentHashRef,
  contentSha256,
} from '../shared/contracts/canonical-hash';
import {
  DEFAULT_H3_RESOURCE_BUDGET,
  H3_DECISIONS,
  H3_GRAPH_SOURCES,
  H3_OBSERVATION_QUALITY,
  topologyFeatureSchemaSha256,
  topologyGraphSha256,
  topologySnapshotSha256,
  TOPOLOGY_TEMPORAL_CHALLENGER_CONTRACT,
  type H3Comparison,
  type H3ExecutionBoundary,
  type H3GraphEdge,
  type H3GraphNode,
  type H3Observation,
  type H3ResourceBudget,
  type H3ResourceUsage,
  type H3SnapshotRef,
  type H3TemporalSummary,
  type TopologyTemporalChallengerInput,
  type TopologyTemporalChallengerResult,
} from '../shared/contracts/topology-temporal-challenger';

export class TopologyTemporalChallengerError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'TopologyTemporalChallengerError';
    this.code = code;
  }
}

interface PreparedInput {
  replayId: string;
  challengerId: string;
  processCode: string;
  snapshot: H3SnapshotRef;
  nodes: H3GraphNode[];
  edges: H3GraphEdge[];
  observations: H3Observation[];
  comparisons: H3Comparison[];
  execution: H3ExecutionBoundary;
  budget: H3ResourceBudget;
}

interface ReplayMetrics {
  temporal: H3TemporalSummary;
  championMae: number | null;
  challengerMae: number | null;
  regressionRatio: number | null;
  intervalCoverage: number | null;
  runtimeFailure: boolean;
  constraintViolation: boolean;
}

function fail(code: string, message: string): never {
  throw new TopologyTemporalChallengerError(code, message);
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) fail('H3_REQUIRED_FIELD', `${label} 必须是非空字符串`);
  return value.trim();
}

function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail('H3_NONFINITE', `${label} 必须是有限数值`);
  return value;
}

function nonNegative(value: unknown, label: string): number {
  const number = finite(value, label);
  if (number < 0) fail('H3_NON_NEGATIVE_REQUIRED', `${label} 不能小于 0`);
  return number;
}

function positiveInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) fail('H3_POSITIVE_INTEGER_REQUIRED', `${label} 必须是正整数`);
  return Number(value);
}

function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') fail('H3_BOOLEAN_REQUIRED', `${label} 必须是布尔值`);
  return value;
}

function arrayValue<T>(value: unknown, label: string): T[] {
  if (!Array.isArray(value)) fail('H3_ARRAY_REQUIRED', `${label} 必须是数组`);
  return value as T[];
}

function uniqueStrings(value: unknown, label: string): string[] {
  const values = arrayValue<unknown>(value, label).map(item => text(item, `${label}[]`));
  if (new Set(values).size !== values.length) fail('H3_DUPLICATE_ID', `${label} 不能包含重复项`);
  return values;
}

function timestamp(value: unknown, label: string): string {
  const raw = text(value, label);
  if (!Number.isFinite(Date.parse(raw))) fail('H3_TIMESTAMP_INVALID', `${label} 不是可解析的时间戳`);
  return raw;
}

function hashRef(value: unknown, label: string): string {
  try {
    return assertHashRef(value, label);
  } catch {
    fail('H3_HASH_REF_INVALID', `${label} 必须是 sha256:<64 位小写十六进制>`);
  }
}

function recordValue(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('H3_OBJECT_REQUIRED', `${label} 必须是对象`);
  return value as Record<string, unknown>;
}

function sortById<T extends { node_id?: string; edge_id?: string; observation_id?: string; comparison_id?: string }>(left: T, right: T): number {
  const leftId = left.observation_id ?? left.edge_id ?? left.node_id ?? left.comparison_id ?? '';
  const rightId = right.observation_id ?? right.edge_id ?? right.node_id ?? right.comparison_id ?? '';
  return leftId.localeCompare(rightId);
}

function checkUnique(ids: string[], label: string): void {
  if (new Set(ids).size !== ids.length) fail('H3_DUPLICATE_ID', `${label} 不能包含重复 ID`);
}

function normalizeSnapshot(value: unknown): H3SnapshotRef {
  const raw = recordValue(value, 'snapshot');
  const source = text(raw.source, 'snapshot.source');
  if (!H3_GRAPH_SOURCES.includes(source as typeof H3_GRAPH_SOURCES[number])) fail('H3_SOURCE_INVALID', 'snapshot.source 不在允许集合内');
  if (raw.immutable !== true || raw.replayable !== true) fail('H3_SNAPSHOT_NOT_REPLAYABLE', 'snapshot 必须 immutable=true 且 replayable=true');
  return {
    snapshot_id: text(raw.snapshot_id, 'snapshot.snapshot_id'),
    snapshot_sha256: hashRef(raw.snapshot_sha256, 'snapshot.snapshot_sha256'),
    graph_revision: text(raw.graph_revision, 'snapshot.graph_revision'),
    graph_sha256: hashRef(raw.graph_sha256, 'snapshot.graph_sha256'),
    feature_schema_sha256: hashRef(raw.feature_schema_sha256, 'snapshot.feature_schema_sha256'),
    immutable: true,
    replayable: true,
    source: source as H3SnapshotRef['source'],
  };
}

function normalizeNodes(value: unknown, processCode: string, graphRevision: string): H3GraphNode[] {
  const nodes = arrayValue<unknown>(value, 'nodes').map((item, index) => {
    const raw = recordValue(item, `nodes[${index}]`);
    const fieldCodes = uniqueStrings(raw.field_codes, `nodes[${index}].field_codes`).sort();
    return {
      node_id: text(raw.node_id, `nodes[${index}].node_id`),
      node_code: text(raw.node_code, `nodes[${index}].node_code`),
      process_code: text(raw.process_code, `nodes[${index}].process_code`),
      graph_revision: text(raw.graph_revision, `nodes[${index}].graph_revision`),
      field_codes: fieldCodes,
    };
  }).sort(sortById);
  if (nodes.length === 0) fail('H3_GRAPH_EMPTY', 'nodes 不能为空');
  checkUnique(nodes.map(node => node.node_id), 'nodes.node_id');
  checkUnique(nodes.map(node => node.node_code), 'nodes.node_code');
  for (const node of nodes) {
    if (node.process_code !== processCode) fail('H3_PROCESS_MISMATCH', `节点 ${node.node_id} 的 process_code 不一致`);
    if (node.graph_revision !== graphRevision) fail('H3_GRAPH_REVISION_MISMATCH', `节点 ${node.node_id} 的 graph_revision 不一致`);
  }
  return nodes;
}

function normalizeEdges(value: unknown, nodes: H3GraphNode[]): H3GraphEdge[] {
  const nodeIds = new Set(nodes.map(node => node.node_id));
  const edges = arrayValue<unknown>(value, 'edges').map((item, index) => {
    const raw = recordValue(item, `edges[${index}]`);
    const from = text(raw.from_node_id, `edges[${index}].from_node_id`);
    const to = text(raw.to_node_id, `edges[${index}].to_node_id`);
    if (!nodeIds.has(from) || !nodeIds.has(to)) fail('H3_EDGE_NODE_UNKNOWN', `edges[${index}] 引用了未知节点`);
    if (from === to) fail('H3_SELF_EDGE', `edges[${index}] 不能是自环`);
    return {
      edge_id: text(raw.edge_id, `edges[${index}].edge_id`),
      from_node_id: from,
      to_node_id: to,
      edge_type: text(raw.edge_type, `edges[${index}].edge_type`),
      lag_seconds: nonNegative(raw.lag_seconds, `edges[${index}].lag_seconds`),
      weight: raw.weight == null ? null : finite(raw.weight, `edges[${index}].weight`),
      is_feedback_loop: booleanValue(raw.is_feedback_loop, `edges[${index}].is_feedback_loop`),
    };
  }).sort(sortById);
  checkUnique(edges.map(edge => edge.edge_id), 'edges.edge_id');
  return edges;
}

function normalizeObservations(value: unknown, nodes: H3GraphNode[]): H3Observation[] {
  const nodeMap = new Map(nodes.map(node => [node.node_id, node]));
  const observations = arrayValue<unknown>(value, 'observations').map((item, index) => {
    const raw = recordValue(item, `observations[${index}]`);
    const nodeId = text(raw.node_id, `observations[${index}].node_id`);
    const node = nodeMap.get(nodeId);
    if (!node) fail('H3_OBSERVATION_NODE_UNKNOWN', `observations[${index}] 引用了未知节点`);
    const fieldCode = text(raw.field_code, `observations[${index}].field_code`);
    if (!node.field_codes.includes(fieldCode)) fail('H3_FIELD_NODE_MISMATCH', `observations[${index}] 的 field_code 不属于节点`);
    const quality = text(raw.quality_status, `observations[${index}].quality_status`);
    if (!H3_OBSERVATION_QUALITY.includes(quality as typeof H3_OBSERVATION_QUALITY[number])) fail('H3_QUALITY_INVALID', `observations[${index}].quality_status 无效`);
    return {
      observation_id: text(raw.observation_id, `observations[${index}].observation_id`),
      node_id: nodeId,
      field_code: fieldCode,
      observed_at: timestamp(raw.observed_at, `observations[${index}].observed_at`),
      value: finite(raw.value, `observations[${index}].value`),
      unit: text(raw.unit, `observations[${index}].unit`),
      quality_status: quality as H3Observation['quality_status'],
    };
  }).sort(sortById);
  if (observations.length === 0) fail('H3_OBSERVATIONS_EMPTY', 'observations 不能为空');
  checkUnique(observations.map(observation => observation.observation_id), 'observations.observation_id');
  return observations;
}

function normalizeComparisons(value: unknown, nodes: H3GraphNode[], edges: H3GraphEdge[], observations: H3Observation[], snapshotId: string): H3Comparison[] {
  const nodeMap = new Map(nodes.map(node => [node.node_id, node]));
  const edgeMap = new Map(edges.map(edge => [edge.edge_id, edge]));
  const observationMap = new Map(observations.map(observation => [observation.observation_id, observation]));
  const comparisons = arrayValue<unknown>(value, 'comparisons').map((item, index) => {
    const raw = recordValue(item, `comparisons[${index}]`);
    const targetNodeId = text(raw.target_node_id, `comparisons[${index}].target_node_id`);
    const targetNode = nodeMap.get(targetNodeId);
    if (!targetNode) fail('H3_TARGET_NODE_UNKNOWN', `comparisons[${index}] 的 target_node_id 未知`);
    const targetFieldCode = text(raw.target_field_code, `comparisons[${index}].target_field_code`);
    if (!targetNode.field_codes.includes(targetFieldCode)) fail('H3_TARGET_FIELD_UNKNOWN', `comparisons[${index}] 的 target_field_code 未绑定到目标节点`);
    const topology = recordValue(raw.topology_path, `comparisons[${index}].topology_path`);
    const pathNodes = uniqueStrings(topology.node_ids, `comparisons[${index}].topology_path.node_ids`);
    const pathEdges = uniqueStrings(topology.edge_ids, `comparisons[${index}].topology_path.edge_ids`);
    if (pathNodes.length === 0 || pathNodes[pathNodes.length - 1] !== targetNodeId) fail('H3_TOPOLOGY_PATH_INVALID', `comparisons[${index}] 的拓扑路径必须以 target_node_id 结束`);
    if (pathEdges.length !== pathNodes.length - 1) fail('H3_TOPOLOGY_PATH_INVALID', `comparisons[${index}] 的边数必须等于节点数减一`);
    for (const nodeId of pathNodes) if (!nodeMap.has(nodeId)) fail('H3_TOPOLOGY_PATH_UNKNOWN', `comparisons[${index}] 拓扑路径引用未知节点`);
    for (let pathIndex = 0; pathIndex < pathEdges.length; pathIndex += 1) {
      const edge = edgeMap.get(pathEdges[pathIndex]);
      if (!edge || edge.from_node_id !== pathNodes[pathIndex] || edge.to_node_id !== pathNodes[pathIndex + 1]) {
        fail('H3_TOPOLOGY_PATH_INVALID', `comparisons[${index}] 的拓扑路径边方向或顺序不匹配`);
      }
    }
    const featureObservationIds = uniqueStrings(raw.feature_observation_ids, `comparisons[${index}].feature_observation_ids`);
    if (featureObservationIds.length === 0) fail('H3_FEATURES_EMPTY', `comparisons[${index}] 必须引用至少一个历史特征观测`);
    const pathNodeSet = new Set(pathNodes);
    for (const observationId of featureObservationIds) {
      const observation = observationMap.get(observationId);
      if (!observation) fail('H3_FEATURE_OBSERVATION_UNKNOWN', `comparisons[${index}] 引用了未知观测`);
      if (!pathNodeSet.has(observation.node_id)) fail('H3_FEATURE_OUTSIDE_PATH', `comparisons[${index}] 的特征观测不在拓扑路径上`);
    }
    const interval = recordValue(raw.interval, `comparisons[${index}].interval`);
    const lower = finite(interval.lower, `comparisons[${index}].interval.lower`);
    const upper = finite(interval.upper, `comparisons[${index}].interval.upper`);
    if (lower > upper) fail('H3_INTERVAL_INVALID', `comparisons[${index}] 的区间下界大于上界`);
    return {
      comparison_id: text(raw.comparison_id, `comparisons[${index}].comparison_id`),
      target_node_id: targetNodeId,
      target_field_code: targetFieldCode,
      cutoff_at: timestamp(raw.cutoff_at, `comparisons[${index}].cutoff_at`),
      actual_at: timestamp(raw.actual_at, `comparisons[${index}].actual_at`),
      unit: text(raw.unit, `comparisons[${index}].unit`),
      champion_prediction: finite(raw.champion_prediction, `comparisons[${index}].champion_prediction`),
      challenger_prediction: finite(raw.challenger_prediction, `comparisons[${index}].challenger_prediction`),
      interval: { lower, upper },
      actual_value: finite(raw.actual_value, `comparisons[${index}].actual_value`),
      latency_ms: nonNegative(raw.latency_ms, `comparisons[${index}].latency_ms`),
      failed: booleanValue(raw.failed, `comparisons[${index}].failed`),
      constraint_violation: booleanValue(raw.constraint_violation, `comparisons[${index}].constraint_violation`),
      feature_observation_ids: featureObservationIds.sort(),
      topology_path: { node_ids: pathNodes, edge_ids: pathEdges },
      snapshot_id: text(raw.snapshot_id, `comparisons[${index}].snapshot_id`),
    };
  }).sort(sortById);
  if (comparisons.length === 0) fail('H3_COMPARISONS_EMPTY', 'comparisons 不能为空');
  checkUnique(comparisons.map(comparison => comparison.comparison_id), 'comparisons.comparison_id');
  for (const comparison of comparisons) {
    if (comparison.snapshot_id !== snapshotId) fail('H3_SNAPSHOT_MISMATCH', `comparison ${comparison.comparison_id} 未使用同一 snapshot`);
    if (Date.parse(comparison.actual_at) <= Date.parse(comparison.cutoff_at)) fail('H3_ACTUAL_TIME_INVALID', `comparison ${comparison.comparison_id} 的 actual_at 必须晚于 cutoff_at`);
    for (const observationId of comparison.feature_observation_ids) {
      const observation = observationMap.get(observationId) as H3Observation;
      if (Date.parse(observation.observed_at) > Date.parse(comparison.cutoff_at)) fail('H3_FUTURE_FEATURE_LEAKAGE', `comparison ${comparison.comparison_id} 引用了 cutoff 之后的特征观测`);
      if (observation.quality_status !== 'VALID') fail('H3_FEATURE_QUALITY_INVALID', `comparison ${comparison.comparison_id} 引用了非 VALID 特征观测`);
    }
  }
  return comparisons;
}

function normalizeExecution(value: unknown): H3ExecutionBoundary {
  const raw = recordValue(value, 'execution');
  const channels = uniqueStrings(raw.control_channels, 'execution.control_channels').sort();
  const recommendationWrites = nonNegative(raw.recommendation_writes, 'execution.recommendation_writes');
  if (!Number.isSafeInteger(recommendationWrites)) fail('H3_RECOMMENDATION_WRITE_INVALID', 'execution.recommendation_writes 必须是安全整数');
  return {
    shadow_only: booleanValue(raw.shadow_only, 'execution.shadow_only'),
    direct_control_writes: booleanValue(raw.direct_control_writes, 'execution.direct_control_writes'),
    control_channels: channels,
    recommendation_writes: recommendationWrites,
    production_delivery_requested: booleanValue(raw.production_delivery_requested, 'execution.production_delivery_requested'),
    timeout_ms: positiveInteger(raw.timeout_ms, 'execution.timeout_ms'),
  };
}

function normalizeBudget(value: unknown): H3ResourceBudget {
  const raw = value == null ? DEFAULT_H3_RESOURCE_BUDGET : recordValue(value, 'resource_budget');
  return {
    max_nodes: positiveInteger(raw.max_nodes, 'resource_budget.max_nodes'),
    max_edges: positiveInteger(raw.max_edges, 'resource_budget.max_edges'),
    max_observations: positiveInteger(raw.max_observations, 'resource_budget.max_observations'),
    max_comparisons: positiveInteger(raw.max_comparisons, 'resource_budget.max_comparisons'),
  };
}

function normalizeInput(input: TopologyTemporalChallengerInput): PreparedInput {
  const raw = recordValue(input, 'input');
  if (raw.contract !== undefined && raw.contract !== TOPOLOGY_TEMPORAL_CHALLENGER_CONTRACT) {
    fail('H3_CONTRACT_INVALID', 'contract version is not supported');
  }
  const processCode = text(raw.process_code, 'process_code');
  const snapshot = normalizeSnapshot(raw.snapshot);
  const nodes = normalizeNodes(raw.nodes, processCode, snapshot.graph_revision);
  const edges = normalizeEdges(raw.edges, nodes);
  const observations = normalizeObservations(raw.observations, nodes);
  const comparisons = normalizeComparisons(raw.comparisons, nodes, edges, observations, snapshot.snapshot_id);
  const execution = normalizeExecution(raw.execution);
  const budget = normalizeBudget(raw.resource_budget);
  return {
    replayId: text(raw.replay_id, 'replay_id'),
    challengerId: text(raw.challenger_id, 'challenger_id'),
    processCode,
    snapshot,
    nodes,
    edges,
    observations,
    comparisons,
    execution,
    budget,
  };
}

function graphSummary(input: PreparedInput) {
  return {
    node_count: input.nodes.length,
    edge_count: input.edges.length,
    observation_count: input.observations.length,
    feedback_edge_count: input.edges.filter(edge => edge.is_feedback_loop).length,
  };
}

function percentile95(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)];
}

function replayMetrics(input: PreparedInput): ReplayMetrics {
  const comparisons = input.comparisons;
  const successful = comparisons.filter(comparison => !comparison.failed);
  const latencies = comparisons.map(comparison => comparison.latency_ms);
  const failedCount = comparisons.filter(comparison => comparison.failed).length;
  const timeoutCount = comparisons.filter(comparison => comparison.latency_ms > input.execution.timeout_ms).length;
  const constraintViolationCount = comparisons.filter(comparison => comparison.constraint_violation).length;
  const championMae = successful.length === 0 ? null : successful.reduce((sum, comparison) => sum + Math.abs(comparison.champion_prediction - comparison.actual_value), 0) / successful.length;
  const challengerMae = successful.length === 0 ? null : successful.reduce((sum, comparison) => sum + Math.abs(comparison.challenger_prediction - comparison.actual_value), 0) / successful.length;
  let regressionRatio: number | null = null;
  if (championMae !== null && challengerMae !== null) {
    regressionRatio = championMae === 0 ? (challengerMae === 0 ? 0 : 1) : challengerMae / championMae - 1;
  }
  const intervalCoverage = successful.length === 0 ? null : successful.filter(comparison => comparison.actual_value >= comparison.interval.lower && comparison.actual_value <= comparison.interval.upper).length / successful.length;
  return {
    temporal: {
      comparison_count: comparisons.length,
      leakage_free: true,
      valid_interval_count: successful.length,
      average_latency_ms: latencies.reduce((sum, latency) => sum + latency, 0) / latencies.length,
      p95_latency_ms: percentile95(latencies),
      failed_count: failedCount,
      timeout_count: timeoutCount,
      constraint_violation_count: constraintViolationCount,
    },
    championMae,
    challengerMae,
    regressionRatio,
    intervalCoverage,
    runtimeFailure: failedCount > 0 || timeoutCount > 0,
    constraintViolation: constraintViolationCount > 0,
  };
}

function featurePlanSha256(input: PreparedInput): string {
  return contentHashRef({
    snapshot_id: input.snapshot.snapshot_id,
    graph_revision: input.snapshot.graph_revision,
    nodes: input.nodes,
    edges: input.edges,
    observations: input.observations.map(observation => ({
      observation_id: observation.observation_id,
      node_id: observation.node_id,
      field_code: observation.field_code,
      observed_at: observation.observed_at,
      unit: observation.unit,
    })),
    comparisons: input.comparisons.map(comparison => ({
      comparison_id: comparison.comparison_id,
      target_node_id: comparison.target_node_id,
      target_field_code: comparison.target_field_code,
      feature_observation_ids: comparison.feature_observation_ids,
      topology_path: comparison.topology_path,
    })),
  });
}

function resourceUsage(input: PreparedInput): H3ResourceUsage {
  return {
    node_count: input.nodes.length,
    edge_count: input.edges.length,
    observation_count: input.observations.length,
    comparison_count: input.comparisons.length,
    budget: input.budget,
  };
}

function baseResult(input: PreparedInput, metrics: ReplayMetrics, decision: TopologyTemporalChallengerResult['decision'], blockers: string[], warnings: string[]): Omit<TopologyTemporalChallengerResult, 'content_sha256'> {
  return {
    contract: TOPOLOGY_TEMPORAL_CHALLENGER_CONTRACT,
    replay_id: input.replayId,
    challenger_id: input.challengerId,
    process_code: input.processCode,
    decision,
    production_delivery: 'FORBIDDEN',
    graph_summary: graphSummary(input),
    temporal_summary: metrics.temporal,
    comparison_metrics: {
      evaluated_count: metrics.temporal.valid_interval_count,
      champion_mae: metrics.championMae,
      challenger_mae: metrics.challengerMae,
      regression_ratio: metrics.regressionRatio,
      interval_coverage: metrics.intervalCoverage,
    },
    paired_records: input.comparisons,
    resource_usage: resourceUsage(input),
    feature_plan_sha256: featurePlanSha256(input),
    h6_handoff: {
      same_snapshot: true,
      shadow_only: true,
      recommendation_writes: 0,
      direct_control_writes: false,
      auto_promotion: false,
      promotion_eligible: false,
    },
    blockers,
    warnings,
  };
}

function withHash(value: Omit<TopologyTemporalChallengerResult, 'content_sha256'>): TopologyTemporalChallengerResult {
  return { ...value, content_sha256: contentSha256(value) };
}

export class TopologyTemporalChallengerService {
  replay(input: TopologyTemporalChallengerInput): TopologyTemporalChallengerResult {
    const prepared = normalizeInput(input);
    const expectedGraphHash = topologyGraphSha256({ graph_revision: prepared.snapshot.graph_revision, nodes: prepared.nodes, edges: prepared.edges });
    if (prepared.snapshot.graph_sha256 !== expectedGraphHash) fail('H3_GRAPH_HASH_MISMATCH', 'snapshot.graph_sha256 与拓扑内容不一致');
    const expectedSchemaHash = topologyFeatureSchemaSha256({ process_code: prepared.processCode, graph_revision: prepared.snapshot.graph_revision, nodes: prepared.nodes });
    if (prepared.snapshot.feature_schema_sha256 !== expectedSchemaHash) fail('H3_FEATURE_SCHEMA_HASH_MISMATCH', 'snapshot.feature_schema_sha256 与节点测点语义不一致');
    const expectedSnapshotHash = topologySnapshotSha256({
      snapshot_id: prepared.snapshot.snapshot_id,
      graph_revision: prepared.snapshot.graph_revision,
      source: prepared.snapshot.source,
      graph_sha256: prepared.snapshot.graph_sha256,
      feature_schema_sha256: prepared.snapshot.feature_schema_sha256,
      nodes: prepared.nodes,
      edges: prepared.edges,
      observations: prepared.observations,
    });
    if (prepared.snapshot.snapshot_sha256 !== expectedSnapshotHash) fail('H3_SNAPSHOT_HASH_MISMATCH', 'snapshot.snapshot_sha256 与回放内容不一致');

    const budgetBlockers: string[] = [];
    if (prepared.nodes.length > prepared.budget.max_nodes) budgetBlockers.push('H3_NODE_BUDGET_EXCEEDED');
    if (prepared.edges.length > prepared.budget.max_edges) budgetBlockers.push('H3_EDGE_BUDGET_EXCEEDED');
    if (prepared.observations.length > prepared.budget.max_observations) budgetBlockers.push('H3_OBSERVATION_BUDGET_EXCEEDED');
    if (prepared.comparisons.length > prepared.budget.max_comparisons) budgetBlockers.push('H3_COMPARISON_BUDGET_EXCEEDED');

    const boundaryBlockers: string[] = [];
    if (!prepared.execution.shadow_only) boundaryBlockers.push('H3_SHADOW_ONLY_REQUIRED');
    if (prepared.execution.direct_control_writes) boundaryBlockers.push('H3_DIRECT_CONTROL_WRITE_FORBIDDEN');
    if (prepared.execution.control_channels.length > 0) boundaryBlockers.push('H3_CONTROL_CHANNEL_FORBIDDEN');
    if (prepared.execution.recommendation_writes !== 0) boundaryBlockers.push('H3_RECOMMENDATION_WRITE_FORBIDDEN');
    if (prepared.execution.production_delivery_requested) boundaryBlockers.push('H3_PRODUCTION_DELIVERY_FORBIDDEN');
    const blockers = [...budgetBlockers, ...boundaryBlockers];
    const metrics = replayMetrics(prepared);
    if (blockers.length > 0) return withHash(baseResult(prepared, metrics, 'BLOCKED', blockers, []));

    const warnings: string[] = [];
    if (metrics.constraintViolation) warnings.push('H3_CONSTRAINT_VIOLATION_OBSERVED');
    if (metrics.regressionRatio !== null && metrics.regressionRatio > 0) warnings.push('H3_CHALLENGER_REGRESSION_OBSERVED');
    if (metrics.championMae === 0 && metrics.challengerMae !== 0) warnings.push('H3_ZERO_CHAMPION_ERROR_DENOMINATOR');
    const decision = metrics.runtimeFailure ? 'CIRCUIT_OPEN' : metrics.constraintViolation ? 'HOLD' : 'SHADOW_READY';
    return withHash(baseResult(prepared, metrics, decision, [], warnings));
  }
}

export const topologyTemporalChallengerService = new TopologyTemporalChallengerService();

export { H3_DECISIONS };
