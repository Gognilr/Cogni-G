/* V6.2 O6/V7：现场证据演示种子自检。仅验证合成数据 fail-closed，不生成现场结论。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const fixturePath = path.join(__dirname, 'fixtures', 'v62-field-evidence-demo.json');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const { ControlledPilotService } = require('../dist/services/controlled-pilot-service');
const { FieldAcceptanceService } = require('../dist/services/field-acceptance-service');
const { SafetyPolicyResearchGateService } = require('../dist/services/safety-policy-research-gate-service');

assert.strictEqual(fixture.origin, 'SYNTHETIC_DEMO_NOT_REAL_PRODUCTION');
assert.strictEqual(fixture.do_not_promote, true);
assert.strictEqual(fixture.storage_policy.database_target, 'ISOLATED_TEST_DATABASE_ONLY');
assert.strictEqual(fixture.storage_policy.write_to_production_database, false);
assert.strictEqual(fixture.storage_policy.cleanup_after_test, true);
assert.strictEqual(fixture.process.process_code, 'needle_coke');
assert.strictEqual(fixture.production_batches.length, 3);
assert.strictEqual(fixture.field_users.length, 2);
assert.strictEqual(fixture.field_user_records.length, 4);
assert.strictEqual(fixture.operating_conditions.length, 33);
assert(fixture.operating_conditions.every((item) => item.batch_id && item.node_id && item.stage_code && item.source_ref));
const batchIds = new Set(fixture.production_batches.map((item) => item.id));
const userIds = new Set(fixture.field_users.map((item) => item.user_id));
assert(fixture.operating_conditions.every((item) => batchIds.has(item.batch_id)));
assert(fixture.field_user_records.every((item) => batchIds.has(item.batch_id) && userIds.has(item.user_id)));
assert(fixture.v7_input.cases.every((item) => item.production_batch_ids.every((id) => batchIds.has(id))));
assert.strictEqual(fixture.signoff_template.length, 2);
assert(fixture.signoff_template.every((item) => item.signature_status === 'TEST_SEED_SIGNATURE'));
assert.deepStrictEqual(fixture.o6_input.signoffs.map((item) => item.user_id), ['seed-project-owner', 'seed-process-owner']);
assert.deepStrictEqual(fixture.v7_input.signoffs.map((item) => item.user_id), ['seed-project-owner', 'seed-process-owner']);
assert.strictEqual(fixture.fat.status, 'PENDING_EXTERNAL_EXECUTION');
assert.strictEqual(fixture.sat.status, 'PENDING_EXTERNAL_EXECUTION');
assert.strictEqual(fixture.v7_input.fat_sat.fat.status, 'PENDING_EXTERNAL_EXECUTION');
assert.strictEqual(fixture.v7_input.fat_sat.sat.status, 'PENDING_EXTERNAL_EXECUTION');

const pilot = new ControlledPilotService().evaluate(fixture.o6_input);
assert.strictEqual(pilot.status, 'NO_FIELD_CONCLUSION');
assert.strictEqual(pilot.claim_status, 'NO_FIELD_CONCLUSION');
assert(pilot.claim_block_reasons.includes('DATA_ORIGIN_NOT_REAL_PRODUCTION'));
assert(!pilot.claim_block_reasons.includes('FIELD_SIGNOFF_REQUIRED'));
assert.deepStrictEqual(pilot.signoff_user_ids, ['seed-process-owner', 'seed-project-owner']);

const acceptance = new FieldAcceptanceService().evaluate(fixture.v7_input);
assert.strictEqual(acceptance.status, 'NO_FIELD_CONCLUSION');
assert.strictEqual(acceptance.claim_status, 'NO_FIELD_CONCLUSION');
assert(acceptance.claim_block_reasons.includes('DATA_ORIGIN_NOT_REAL_PRODUCTION'));
assert(acceptance.claim_block_reasons.includes('REAL_ENVIRONMENT_CONFIRMATION_REQUIRED'));
assert(acceptance.claim_block_reasons.includes('FAT_NOT_PASSED'));
assert(acceptance.claim_block_reasons.includes('SAT_NOT_PASSED'));
assert(acceptance.claim_block_reasons.includes('O6_PILOT_NOT_SIGNED'));
assert(!acceptance.claim_block_reasons.includes('FIELD_SIGNOFF_REQUIRED'));
assert.deepStrictEqual(acceptance.signoff_user_ids, ['seed-process-owner', 'seed-project-owner']);
assert.strictEqual(acceptance.problem_types.length, 3);

assert.strictEqual(fixture.o7_input.data_origin, 'SYNTHETIC');
assert.strictEqual(fixture.o7_input.test_seed, true);
const research = new SafetyPolicyResearchGateService().evaluate(fixture.o7_input);
assert.strictEqual(research.decision, 'GO_SHADOW_RESEARCH');
assert.strictEqual(research.production_delivery, 'FORBIDDEN');
assert.strictEqual(research.review.independent, true);
assert.strictEqual(research.environment.environment_id, fixture.o7_input.environment.environment_id);
const deliveryAttempt = new SafetyPolicyResearchGateService().evaluate({
  ...fixture.o7_input,
  execution: { ...fixture.o7_input.execution, production_delivery_requested: true },
});
assert.strictEqual(deliveryAttempt.decision, 'BLOCKED');
assert(deliveryAttempt.blockers.includes('PRODUCTION_DELIVERY_FORBIDDEN'));

console.log('[v62-field-evidence-demo] PASS 针状焦实际工艺编码/节点/测点/批次/用户记录结构完整');
console.log('[v62-field-evidence-demo] PASS 项目负责人/工艺负责人测试种子签字已填充，但未冒充现场签批');
console.log('[v62-field-evidence-demo] PASS O7 基于同一批次工况完成可复现影子回放，生产交付仍被强制禁止');
console.log('[v62-field-evidence-demo] PASS O6/V7 均保持 NO_FIELD_CONCLUSION，未生成现场或产品声明');
