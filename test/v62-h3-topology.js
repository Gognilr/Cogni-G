'use strict';

/* V6.2 H3 TC62-GNN：拓扑—时序 Challenger 只做同快照影子回放与安全门。 */
const assert = require('assert');
const fixture = require('./fixtures/v62-field-evidence-demo.json');

const {
  topologyTemporalChallengerService,
} = require('../dist/services/topology-temporal-challenger-service');
const {
  topologyGraphSha256,
  topologyFeatureSchemaSha256,
  topologySnapshotSha256,
} = require('../dist/shared/contracts/topology-temporal-challenger');

let passed = 0;
const ok = label => { passed += 1; console.log(`  PASS ${label}`); };

const graphRevision = 'needle-coke.demo.graph-r6';
const snapshotId = 'fixture:v62-field-evidence-demo:h3:snapshot-001';

const nodes = [
  { node_id: 'nc-f01', node_code: 'F-01', process_code: 'needle_coke', graph_revision: graphRevision, field_codes: ['rm_fcc_slurry_density_20'] },
  { node_id: 'nc-t101', node_code: 'T-101', process_code: 'needle_coke', graph_revision: graphRevision, field_codes: ['t101_settling_temp', 't101_interface_level'] },
  { node_id: 'nc-t102', node_code: 'T-102', process_code: 'needle_coke', graph_revision: graphRevision, field_codes: [] },
  { node_id: 'nc-h101', node_code: 'H-101', process_code: 'needle_coke', graph_revision: graphRevision, field_codes: ['h101_outlet_temp'] },
  { node_id: 'nc-dc101', node_code: 'DC-101', process_code: 'needle_coke', graph_revision: graphRevision, field_codes: ['dc101_top_pressure'] },
  { node_id: 'nc-k201', node_code: 'K-201', process_code: 'needle_coke', graph_revision: graphRevision, field_codes: ['calcination_temp'] },
  { node_id: 'nc-t201', node_code: 'T-201', process_code: 'needle_coke', graph_revision: graphRevision, field_codes: ['prod_needle_coke_true_density'] },
];

// 这些边与 src/main/database.ts 的 needle_coke seedDemoGraphTopology 保持一致。
const edges = [
  { edge_id: 'nce-f01-t101', from_node_id: 'nc-f01', to_node_id: 'nc-t101', edge_type: 'MATERIAL_FLOW', lag_seconds: 120, weight: 1, is_feedback_loop: false },
  { edge_id: 'nce-t101-t102', from_node_id: 'nc-t101', to_node_id: 'nc-t102', edge_type: 'MATERIAL_FLOW', lag_seconds: 180, weight: 1, is_feedback_loop: false },
  { edge_id: 'nce-t102-h101', from_node_id: 'nc-t102', to_node_id: 'nc-h101', edge_type: 'MATERIAL_FLOW', lag_seconds: 240, weight: 1, is_feedback_loop: false },
  { edge_id: 'nce-h101-dc101', from_node_id: 'nc-h101', to_node_id: 'nc-dc101', edge_type: 'MATERIAL_FLOW', lag_seconds: 90, weight: 1, is_feedback_loop: false },
  { edge_id: 'nce-dc101-k201', from_node_id: 'nc-dc101', to_node_id: 'nc-k201', edge_type: 'MATERIAL_FLOW', lag_seconds: 300, weight: 1, is_feedback_loop: false },
  { edge_id: 'nce-k201-t201', from_node_id: 'nc-k201', to_node_id: 'nc-t201', edge_type: 'MATERIAL_FLOW', lag_seconds: 600, weight: 1, is_feedback_loop: false },
];

const condition = (batchId, fieldCode) => {
  const row = fixture.operating_conditions.find(item => item.batch_id === batchId && item.field_code === fieldCode);
  assert(row, `fixture condition missing: ${batchId}/${fieldCode}`);
  return row;
};

const observationFromFixture = (observationId, batchId, fieldCode, observedAt) => {
  const row = condition(batchId, fieldCode);
  return {
    observation_id: observationId,
    node_id: row.node_id,
    field_code: row.field_code,
    observed_at: observedAt,
    value: row.value,
    unit: row.unit,
    quality_status: 'VALID',
  };
};

const observations = [
  observationFromFixture('h3-observation-001', 'demo-batch-baseline-20260801-001', 'rm_fcc_slurry_density_20', '2026-08-01T01:00:00Z'),
  observationFromFixture('h3-observation-002', 'demo-batch-baseline-20260801-001', 't101_settling_temp', '2026-08-01T01:05:00Z'),
  observationFromFixture('h3-observation-003', 'demo-batch-advice-20260801-002', 'rm_fcc_slurry_density_20', '2026-08-01T09:00:00Z'),
  observationFromFixture('h3-observation-004', 'demo-batch-advice-20260801-002', 't101_settling_temp', '2026-08-01T09:05:00Z'),
  observationFromFixture('h3-observation-005', 'demo-batch-acceptance-20260801-003', 'rm_fcc_slurry_density_20', '2026-08-01T18:00:00Z'),
  observationFromFixture('h3-observation-006', 'demo-batch-acceptance-20260801-003', 't101_settling_temp', '2026-08-01T18:05:00Z'),
];

const comparison = (comparisonId, cutoffAt, actualAt, actualValue, championPrediction, challengerPrediction, observationIds, latencyMs) => ({
  comparison_id: comparisonId,
  target_node_id: 'nc-h101',
  target_field_code: 'h101_outlet_temp',
  cutoff_at: cutoffAt,
  actual_at: actualAt,
  unit: '℃',
  champion_prediction: championPrediction,
  challenger_prediction: challengerPrediction,
  interval: { lower: actualValue - 3, upper: actualValue + 3 },
  actual_value: actualValue,
  latency_ms: latencyMs,
  failed: false,
  constraint_violation: false,
  feature_observation_ids: observationIds,
  topology_path: {
    node_ids: ['nc-f01', 'nc-t101', 'nc-t102', 'nc-h101'],
    edge_ids: ['nce-f01-t101', 'nce-t101-t102', 'nce-t102-h101'],
  },
  snapshot_id: snapshotId,
});

const comparisons = [
  comparison('h3-comparison-001', '2026-08-01T07:00:00Z', '2026-08-01T08:00:00Z', condition('demo-batch-baseline-20260801-001', 'h101_outlet_temp').value, 491, 492, ['h3-observation-001', 'h3-observation-002'], 35),
  comparison('h3-comparison-002', '2026-08-01T15:00:00Z', '2026-08-01T16:00:00Z', condition('demo-batch-advice-20260801-002', 'h101_outlet_temp').value, 493, 494, ['h3-observation-003', 'h3-observation-004'], 40),
  comparison('h3-comparison-003', '2026-08-02T00:00:00Z', '2026-08-02T01:00:00Z', condition('demo-batch-acceptance-20260801-003', 'h101_outlet_temp').value, 492, 491.5, ['h3-observation-005', 'h3-observation-006'], 30),
];

const graphSha256 = topologyGraphSha256({ graph_revision: graphRevision, nodes, edges });
const featureSchemaSha256 = topologyFeatureSchemaSha256({ process_code: 'needle_coke', graph_revision: graphRevision, nodes });
const snapshotSha256 = topologySnapshotSha256({
  snapshot_id: snapshotId,
  graph_revision: graphRevision,
  source: 'SYNTHETIC_DEMO',
  graph_sha256: graphSha256,
  feature_schema_sha256: featureSchemaSha256,
  nodes,
  edges,
  observations,
});

const baseInput = {
  replay_id: 'h3-replay-needle-coke-001',
  challenger_id: 'needle-coke-topology-temporal-v1',
  process_code: 'needle_coke',
  snapshot: {
    snapshot_id: snapshotId,
    snapshot_sha256: snapshotSha256,
    graph_revision: graphRevision,
    graph_sha256: graphSha256,
    feature_schema_sha256: featureSchemaSha256,
    immutable: true,
    replayable: true,
    source: 'SYNTHETIC_DEMO',
  },
  nodes,
  edges,
  observations,
  comparisons,
  execution: {
    shadow_only: true,
    direct_control_writes: false,
    control_channels: [],
    recommendation_writes: 0,
    production_delivery_requested: false,
    timeout_ms: 100,
  },
  resource_budget: { max_nodes: 20, max_edges: 20, max_observations: 20, max_comparisons: 10 },
};

const clone = value => JSON.parse(JSON.stringify(value));
const expectCode = (fn, code) => assert.throws(fn, error => error && error.code === code, `expected ${code}`);

const ready = topologyTemporalChallengerService.replay(baseInput);
assert.strictEqual(ready.contract, 'topology_temporal_challenger.v1');
assert.strictEqual(ready.decision, 'SHADOW_READY');
assert.strictEqual(ready.production_delivery, 'FORBIDDEN');
assert.deepStrictEqual(ready.graph_summary, { node_count: 7, edge_count: 6, observation_count: 6, feedback_edge_count: 0 });
assert.strictEqual(ready.temporal_summary.leakage_free, true);
assert.strictEqual(ready.temporal_summary.comparison_count, 3);
assert.strictEqual(ready.temporal_summary.failed_count, 0);
assert.strictEqual(ready.temporal_summary.timeout_count, 0);
assert.strictEqual(ready.paired_records.length, 3);
assert.strictEqual(ready.paired_records[0].champion_prediction, 491);
assert.strictEqual(ready.paired_records[0].actual_value, 492);
assert.deepStrictEqual(ready.resource_usage, {
  node_count: 7,
  edge_count: 6,
  observation_count: 6,
  comparison_count: 3,
  budget: { max_nodes: 20, max_edges: 20, max_observations: 20, max_comparisons: 10 },
});
assert.strictEqual(ready.h6_handoff.same_snapshot, true);
assert.strictEqual(ready.h6_handoff.shadow_only, true);
assert.strictEqual(ready.h6_handoff.recommendation_writes, 0);
assert.strictEqual(ready.h6_handoff.auto_promotion, false);
assert.strictEqual(ready.h6_handoff.promotion_eligible, false);
assert.strictEqual('recommendations' in ready, false);
assert.match(ready.feature_plan_sha256, /^sha256:[0-9a-f]{64}$/);
assert.match(ready.content_sha256, /^[0-9a-f]{64}$/);
ok('TC62-GNN-001 同一不可变快照完成拓扑路径、历史特征和成对影子回放');

const reordered = clone(baseInput);
reordered.nodes.reverse();
reordered.edges.reverse();
reordered.observations.reverse();
reordered.comparisons.reverse();
assert.deepStrictEqual(topologyTemporalChallengerService.replay(reordered), ready);
ok('TC62-GNN-002 输入顺序变化不改变拓扑计划和回放结果');

const invalidContract = clone(baseInput);
invalidContract.contract = 'topology_temporal_challenger.v0';
expectCode(() => topologyTemporalChallengerService.replay(invalidContract), 'H3_CONTRACT_INVALID');
ok('TC62-GNN-CONTRACT 不支持的契约版本 fail-closed');

const futureLeak = clone(baseInput);
futureLeak.observations.find(item => item.observation_id === 'h3-observation-001').observed_at = '2026-08-01T07:01:00Z';
expectCode(() => topologyTemporalChallengerService.replay(futureLeak), 'H3_FUTURE_FEATURE_LEAKAGE');
ok('TC62-GNN-003 cutoff 之后的特征观测 fail-closed，禁止时态泄漏');

const graphDrift = clone(baseInput);
graphDrift.snapshot.graph_sha256 = `sha256:${'b'.repeat(64)}`;
expectCode(() => topologyTemporalChallengerService.replay(graphDrift), 'H3_GRAPH_HASH_MISMATCH');
ok('TC62-GNN-004 graph revision 内容漂移被 hash 绑定拦截');

const sourceDrift = clone(baseInput);
sourceDrift.snapshot.source = 'SERVER_DB_FACTS';
expectCode(() => topologyTemporalChallengerService.replay(sourceDrift), 'H3_SNAPSHOT_HASH_MISMATCH');
ok('TC62-GNN-SOURCE snapshot source 漂移被快照 hash 绑定拦截');

const missingQuality = clone(baseInput);
delete missingQuality.observations[0].quality_status;
expectCode(() => topologyTemporalChallengerService.replay(missingQuality), 'H3_REQUIRED_FIELD');
ok('TC62-GNN-QUALITY 缺少观测质量状态 fail-closed');

const missingFeedbackFlag = clone(baseInput);
delete missingFeedbackFlag.edges[0].is_feedback_loop;
expectCode(() => topologyTemporalChallengerService.replay(missingFeedbackFlag), 'H3_BOOLEAN_REQUIRED');
ok('TC62-GNN-FEEDBACK 缺少反馈边标记 fail-closed');

const boundary = clone(baseInput);
boundary.execution.production_delivery_requested = true;
boundary.execution.direct_control_writes = true;
boundary.execution.control_channels = ['DCS'];
boundary.execution.recommendation_writes = 1;
const blocked = topologyTemporalChallengerService.replay(boundary);
assert.strictEqual(blocked.decision, 'BLOCKED');
assert(blocked.blockers.includes('H3_PRODUCTION_DELIVERY_FORBIDDEN'));
assert(blocked.blockers.includes('H3_DIRECT_CONTROL_WRITE_FORBIDDEN'));
assert(blocked.blockers.includes('H3_RECOMMENDATION_WRITE_FORBIDDEN'));
assert.strictEqual(blocked.h6_handoff.auto_promotion, false);
ok('TC62-GNN-005 生产交付、控制通道和 recommendations 写入均被硬阻断');

const timeout = clone(baseInput);
timeout.execution.timeout_ms = 20;
const circuitOpen = topologyTemporalChallengerService.replay(timeout);
assert.strictEqual(circuitOpen.decision, 'CIRCUIT_OPEN');
assert.strictEqual(circuitOpen.temporal_summary.timeout_count, 3);
assert.strictEqual(circuitOpen.h6_handoff.shadow_only, true);
ok('TC62-GNN-006 超时进入 CIRCUIT_OPEN，仍不影响 Champion 主链');

const constraint = clone(baseInput);
constraint.comparisons[1].constraint_violation = true;
const hold = topologyTemporalChallengerService.replay(constraint);
assert.strictEqual(hold.decision, 'HOLD');
assert(hold.warnings.includes('H3_CONSTRAINT_VIOLATION_OBSERVED'));
assert.strictEqual(hold.h6_handoff.promotion_eligible, false);
ok('TC62-GNN-007 工程约束反例只产生 HOLD，不自动晋级');

const invalidInterval = clone(baseInput);
invalidInterval.comparisons[0].interval = { lower: 500, upper: 400 };
expectCode(() => topologyTemporalChallengerService.replay(invalidInterval), 'H3_INTERVAL_INVALID');
ok('TC62-GNN-008 无效预测区间拒绝进入回放');

const budget = clone(baseInput);
budget.resource_budget.max_edges = 2;
const budgetBlocked = topologyTemporalChallengerService.replay(budget);
assert.strictEqual(budgetBlocked.decision, 'BLOCKED');
assert(budgetBlocked.blockers.includes('H3_EDGE_BUDGET_EXCEEDED'));
ok('TC62-GNN-009 资源预算超限进入 BLOCKED，保留可审计原因');

console.log(`V6.2 H3 topology-temporal challenger passed: ${passed}/13`);
