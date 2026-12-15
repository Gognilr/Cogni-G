'use strict';

/* V6.2 C5：最终外发体与结构化响应证据门专项测试。 */
const assert = require('assert');
const crypto = require('crypto');
process.on('uncaughtException', error => {
  console.error(error);
  process.exit(1);
});
const {
  buildC5OutboundContext,
  validateC5FinalOutboundBody,
  validateC5StructuredResponse,
  countC5CanonicalGraphBlocks,
} = require('../dist/services/outbound/c5-outbound-gate');

const MAX_BYTES = 8 * 1024 * 1024;
const derivedHash = crypto.createHash('sha256').update('c5-derived-context', 'utf8').digest('hex');
const registeredHash = crypto.createHash('sha256').update('registered-temporal-summary', 'utf8').digest('hex');

const payload = {
  task_summary: { task_code: 'TASK-C5', target_summary: 'stability', constraint_summary: 'within safe range' },
  layer2_raw_material: [
    { field_code: 'RM_A', field_name: 'feed', actual_value: 12.4, is_external_send: true },
    { field_code: 'SECRET_FIELD', field_name: 'private', actual_value: 99, is_external_send: false },
  ],
  layer3_process_dynamic: [{
    plant_code: 'PLANT-001',
    area_name: 'area-1',
    node_id: 'NODE-001',
    display_name: 'Reactor R-101',
    metrics: [{ field_code: 'FLOW_A', field_name: 'flow', actual_value: 18.1, is_external_send: true }],
  }],
  temporal_summary: { fields: [{ field_code: 'FLOW_A', mean: 18, slope: 0.2 }] },
  historian_points: [{ field_code: 'FLOW_A', sampled_at: '2026-08-01T00:00:00Z', value: 18 }],
  provenance: { source_system: 'historian', file_path: 'C:\\private\\raw.csv' },
  low_priority_summary: 'this key is retained only to prove deterministic unknown-key handling',
};

const input = {
  payload,
  is_cloud: true,
  token_budget: 100000,
  max_request_bytes: MAX_BYTES,
  field_classifications: { SECRET_FIELD: 'C', RM_A: 'B', FLOW_A: 'B' },
  evidence_references: [{
    ref_id: 'temporal:flow-a',
    ref_type: 'TEMPORAL_SUMMARY',
    sha256: registeredHash,
    status: 'REGISTERED',
  }],
  derived_context_ref: { ref_id: 'context:c5-test', sha256: derivedHash },
  expected_graph_block_count: 0,
};

const context = buildC5OutboundContext(input);
const { projectOutboundContextLayers, projectOutboundDerivedContext } = require('../dist/services/outbound/context-projection');
const layerFixture = {
  layer3_process_dynamic: [{area_code:'AA', stages:[{stage_code:'SS', units:[{unit_code:'UU', metrics:[
    {field_code:'FLOW_A', actual_value:0.4, setpoint_value:318.721, average_value:391.349, max_value:419.276, min_value:300.298},
  ]}]}]}],
  layer4_intermediate: [
    {result_code:'INTERMEDIATE_B', current_value:0.8, target_value:236.497, deviation_value:24.917, target_deviation_ratio:0.4189},
    {result_code:'SECRET_FIELD', current_value:967.549},
  ],
  layer5_product_quality: [{field_code:'FLOW_A', current_value:0.15, target_value:326.598, deviation_value:1.337, target_deviation_ratio:0.579}],
  computed_fields: [{field_code:'FLOW_A', value:331.25, expr:'private_formula'}, {field_code:'SECRET_FIELD', value:881.5}],
  cycle_context: {cycle_phase_hours:2, natural_language:'private_trajectory', FLOW_A__cyc_mean:118.0, SECRET_FIELD__cyc_max:771.2},
};
projectOutboundContextLayers(layerFixture);
projectOutboundDerivedContext(layerFixture, field => field === 'FLOW_A' ? {map: x => x / 100, mapDelta: x => x / 100} : null);
const layerOut = buildC5OutboundContext({...input, payload:layerFixture, field_classifications:{
  SECRET_FIELD:'C',FLOW_A:'B',INTERMEDIATE_B:'B',
}});
const layerJson = JSON.stringify(layerOut.payload);
assert(layerJson.includes('INTERMEDIATE_B'));
assert(!layerJson.includes('SECRET_FIELD'));
for (const marker of ['deviation_value','target_deviation_ratio','setpoint_value','average_value','min_value','max_value',
  'target_value','private_formula','private_trajectory','967.549','881.5','771.2']) assert(!layerJson.includes(marker),marker);
assert.deepStrictEqual(layerFixture.computed_fields,[{field_code:'FLOW_A',value:3.3125}]);
assert.deepStrictEqual(layerFixture.cycle_context,{cycle_phase_hours:2,features:[{field_code:'FLOW_A',statistic:'mean',value:1.18}]});
assert.strictEqual(context.contract, 'outbound_context.v6.2');
assert.strictEqual(context.schema_version, 'v6.2-c5.1');
assert.strictEqual(context.report.allowed, true);
// V6.4 B2：Token 计价整维删除。原断言守的是 cost_status===CONFIGURED，属于守实现细节；
// 能力删除后它必然红。改为守当前能力：报告不得再携带任何成本字段，云端未配价格
// 也不得再产生成本类阻断——否则等于悄悄把计价放回来。
for (const costKey of ['cost_status', 'cost_estimate', 'cost_per_kilo_token', 'max_cost']) {
  assert.ok(!(costKey in context.report), `V6.4 B2 已删除计价维，报告不应再带 ${costKey}`);
}
assert.match(context.report.payload_sha256, /^[0-9a-f]{64}$/);
assert(context.payload.layer2_raw_material.some(item => item.field_code === 'RM_A'));
assert(context.payload.layer3_process_dynamic, 'authorized process context must remain');
const payloadJson = JSON.stringify(context.payload);
for (const forbidden of ['SECRET_FIELD', 'historian_points', 'sampled_at', 'source_system', 'file_path', 'node_id', 'display_name', 'PLANT-001']) {
  assert(!payloadJson.includes(forbidden), `cloud payload leaked ${forbidden}`);
}
assert(payloadJson.includes('FLOW_A'), 'authorized field code must remain available');
const secretInventory = context.field_inventory.find(item => item.field_code === 'SECRET_FIELD');
assert(secretInventory && secretInventory.included === false && secretInventory.classification === 'C');
for (const reason of ['C5_CLASS_C_BLOCKED', 'C5_RAW_HISTORIAN_SERIES_BLOCKED', 'C5_PROVENANCE_IDENTIFIER_BLOCKED', 'C5_STRUCTURAL_IDENTIFIER_BLOCKED']) {
  assert(context.report.drops.some(drop => drop.reason_code === reason), `missing drop reason ${reason}`);
}
assert(context.evidence_references.some(ref => ref.ref_id === 'context:c5-test'));
assert(context.payload.evidence_registry && context.payload.response_schema === 'v6.2-c5-response.v1');
assert(context.response_instruction.includes('evidence_fields'));

const reordered = buildC5OutboundContext({
  ...input,
  payload: { ...payload, layer3_process_dynamic: [...payload.layer3_process_dynamic].reverse() },
});
assert.strictEqual(reordered.canonical_hash, context.canonical_hash, 'canonical context hash must be deterministic');

const trimmed = buildC5OutboundContext({
  payload: {
    task_summary: { task_code: 'T-TRIM', summary: 'keep this protected field' },
    negative_experience_summary: Array.from({ length: 240 }, (_, i) => `drop-${i}`),
  },
  is_cloud: true,
  token_budget: 80,
  max_request_bytes: MAX_BYTES,
  derived_context_ref: { ref_id: 'context:trim', sha256: derivedHash },
});
assert.strictEqual(trimmed.report.allowed, true, `trimmed context was blocked: ${trimmed.report.blocked_reasons.join(',')}`);
assert(trimmed.payload.task_summary, 'protected task summary must survive budget trimming');
assert(trimmed.report.drops.some(drop => drop.reason_code === 'C5_BUDGET_LOW_PRIORITY_DROP'));

// V6.4 B2：原用例断言"云端未配单价必须被拦下"。该阻断已按负责人裁定整维删除——
// 理由是模型调用费用属于副线，不该卡死主链路。用例反转为守新能力：**必须放行**。
// 这不是把断言改宽：下面同时锁住 token/字节预算仍会拦，护栏没有被一起拆掉。
const missingPrice = buildC5OutboundContext({ ...input });
assert.strictEqual(missingPrice.report.allowed, true,
  `云端未配价格不应再被阻断，实得 ${missingPrice.report.blocked_reasons.join(',')}`);
assert.ok(!missingPrice.report.blocked_reasons.some(r => /COST/i.test(r)), '不得再出现成本类阻断码');
const tokenStarved = buildC5OutboundContext({ ...input, token_budget: 1 });
assert.ok(tokenStarved.report.blocked_reasons.includes('C5_CONTEXT_TOKEN_BUDGET_EXCEEDED'),
  'token 预算护栏必须仍然生效——删的是钱不是量');
const localContext = buildC5OutboundContext({ ...input, is_cloud: false });
assert.strictEqual(localContext.report.allowed, true);
assert.ok(!('cost_status' in localContext.report), 'V6.4 B2：本地路径同样不再有成本口径');

const graphMarker = '[Section 2: Spatial Topology Network]';
const graphBody = JSON.stringify({ messages: [{ role: 'user', content: graphMarker }] });
assert.strictEqual(countC5CanonicalGraphBlocks(graphBody), 1);
const finalBody = validateC5FinalOutboundBody({
  body: graphBody,
  messages: [{ role: 'user', content: graphMarker }],
  is_cloud: true,
  token_budget: 10000,
  max_request_bytes: MAX_BYTES,
  session_used_tokens: 0,
  reserved_output_tokens: 100,
  expected_graph_block_count: 1,
});
assert.strictEqual(finalBody.allowed, true, finalBody.report.blocked_reasons.join(','));
const duplicateGraph = validateC5FinalOutboundBody({
  body: JSON.stringify({ messages: [{ role: 'user', content: `${graphMarker}\n${graphMarker}` }] }),
  messages: [{ role: 'user', content: `${graphMarker}\n${graphMarker}` }],
  is_cloud: true,
  token_budget: 10000,
  max_request_bytes: MAX_BYTES,
  expected_graph_block_count: 1,
});
assert(duplicateGraph.report.blocked_reasons.includes('C5_CANONICAL_GRAPH_BLOCK_COUNT_MISMATCH'));
const unpricedFinal = validateC5FinalOutboundBody({
  body: '{}', messages: [{ role: 'user', content: 'x' }], is_cloud: true,
  token_budget: 10000, max_request_bytes: MAX_BYTES, expected_graph_block_count: 0,
});
// V6.4 B2：同上反转——终 body 门不再因未配价格阻断，但字节上限必须仍然拦得住。
assert.ok(!unpricedFinal.report.blocked_reasons.some(r => /COST/i.test(r)),
  `终 body 门不应再有成本类阻断，实得 ${unpricedFinal.report.blocked_reasons.join(',')}`);
const oversizedFinal = validateC5FinalOutboundBody({
  body: '{}', messages: [{ role: 'user', content: 'x' }], is_cloud: true,
  token_budget: 10000, max_request_bytes: 1, expected_graph_block_count: 0,
});
assert.ok(oversizedFinal.report.blocked_reasons.includes('C5_FINAL_BODY_BYTES_EXCEEDED'),
  '终 body 字节护栏必须仍然生效');

const validResponse = validateC5StructuredResponse({
  schema_version: 'v2',
  recommendations: [{ suggestion_five_part: { evidence_fields: [{ field_code: 'FLOW_A' }] } }],
  evidence_refs: [{ ref_id: context.evidence_references.find(ref => ref.ref_type === 'DERIVED_CONTEXT').ref_id }],
}, context.allowed_evidence_field_codes, context.evidence_references);
assert.strictEqual(validResponse.valid, true, validResponse.errors.join(','));
const missingResponse = validateC5StructuredResponse({
  schema_version: 'v2', recommendations: [{ suggestion_five_part: { evidence_fields: [] } }],
}, context.allowed_evidence_field_codes, context.evidence_references);
assert.strictEqual(missingResponse.valid, true);
assert(missingResponse.missing_evidence_count > 0);
const fabricatedResponse = validateC5StructuredResponse({
  schema_version: 'v2', recommendations: [{ suggestion_five_part: { evidence_fields: [{ field_code: 'MODEL_INVENTED_FIELD' }] } }],
  evidence_refs: [{ ref_id: 'model-invented-ref' }],
}, context.allowed_evidence_field_codes, context.evidence_references);
assert.strictEqual(fabricatedResponse.valid, false);
assert(fabricatedResponse.invalid_evidence_refs.includes('MODEL_INVENTED_FIELD'));
assert(fabricatedResponse.invalid_evidence_refs.includes('model-invented-ref'));

console.log('V6.2 C5 outbound gate passed: whitelist/desensitization, raw historian blocking, budget/cost gates, single graph block, deterministic hash, and response evidence validation');
process.exit(0);
