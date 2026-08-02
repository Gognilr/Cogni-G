'use strict';

/* V6.2 O6/O7/V7/V8：隔离测试种子完整闭环门。
 * TEST_CLOSURE_COMPLETE 只表示测试链路、字段、回放、文档和清理动作完整；
 * 它不把 SYNTHETIC 数据提升为现场事实，也不放宽 NO_FIELD_CONCLUSION/生产交付边界。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const fixturePath = path.join(__dirname, 'fixtures', 'v62-field-evidence-demo.json');
const listPath = path.join(root, 'docs/V6.2/list.md');
const runbookPath = path.join(root, 'docs/V6.2/RUNBOOK-图谱中心运行与审计手册v1.md');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const listSource = fs.readFileSync(listPath, 'utf8');
const runbookSource = fs.readFileSync(runbookPath, 'utf8');
const { ControlledPilotService } = require('../dist/services/controlled-pilot-service');
const { SafetyPolicyResearchGateService } = require('../dist/services/safety-policy-research-gate-service');
const { FieldAcceptanceService } = require('../dist/services/field-acceptance-service');

function check(name, fn) {
  fn();
  console.log(`[TC62-TEST-CLOSURE-${name}] PASS`);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-test-closure-'));
try {
  check('ISOLATION', () => {
    assert.strictEqual(fixture.origin, 'SYNTHETIC_DEMO_NOT_REAL_PRODUCTION');
    assert.strictEqual(fixture.do_not_promote, true);
    assert.strictEqual(fixture.storage_policy.database_target, 'ISOLATED_TEST_DATABASE_ONLY');
    assert.strictEqual(fixture.storage_policy.write_to_production_database, false);
    assert.strictEqual(fixture.storage_policy.cleanup_after_test, true);
    const stagedFixture = path.join(tempRoot, 'fixture.json');
    fs.copyFileSync(fixturePath, stagedFixture);
    assert(fs.existsSync(stagedFixture));
  });

  assert.strictEqual(fixture.v7_input.o6_pilot_id, fixture.o6_input.pilot_id);
  assert.strictEqual(fixture.process.process_code, fixture.o6_input.process_code);
  assert.strictEqual(fixture.process.process_code, fixture.v7_input.cases[0].process_code);
  assert.deepStrictEqual(
    fixture.o6_input.signoffs.map((item) => item.user_id).sort(),
    fixture.v7_input.signoffs.map((item) => item.user_id).sort(),
  );

  const pilotService = new ControlledPilotService();
  const pilot = pilotService.evaluate(fixture.o6_input);
  check('O6', () => {
    assert.strictEqual(pilot.status, 'NO_FIELD_CONCLUSION');
    assert.strictEqual(pilot.claim_status, 'NO_FIELD_CONCLUSION');
    assert(pilot.claim_block_reasons.includes('DATA_ORIGIN_NOT_REAL_PRODUCTION'));
    assert.strictEqual(pilot.comparison_count, fixture.o6_input.comparisons.length);
    assert.strictEqual(pilot.metric_aggregates.length, 3);
    assert.deepStrictEqual(pilot.signoff_user_ids, ['seed-process-owner', 'seed-project-owner']);
  });
  const replayedPilot = pilotService.evaluate({
    ...fixture.o6_input,
    selected_user_ids: [...fixture.o6_input.selected_user_ids].reverse(),
    comparisons: [...fixture.o6_input.comparisons].reverse(),
  });
  assert.strictEqual(replayedPilot.content_sha256, pilot.content_sha256);

  const researchService = new SafetyPolicyResearchGateService();
  const research = researchService.evaluate(fixture.o7_input);
  check('O7', () => {
    assert.strictEqual(research.decision, 'GO_SHADOW_RESEARCH');
    assert.strictEqual(research.production_delivery, 'FORBIDDEN');
    assert.strictEqual(research.review.independent, true);
    assert.strictEqual(research.environment.scenario_count, 3);
  });
  const deliveryAttempt = researchService.evaluate({
    ...fixture.o7_input,
    execution: { ...fixture.o7_input.execution, production_delivery_requested: true },
  });
  assert.strictEqual(deliveryAttempt.decision, 'BLOCKED');
  assert(deliveryAttempt.blockers.includes('PRODUCTION_DELIVERY_FORBIDDEN'));

  const acceptanceService = new FieldAcceptanceService();
  const acceptance = acceptanceService.evaluate(fixture.v7_input);
  check('V7', () => {
    assert.strictEqual(acceptance.status, 'NO_FIELD_CONCLUSION');
    assert.strictEqual(acceptance.claim_status, 'NO_FIELD_CONCLUSION');
    assert(acceptance.claim_block_reasons.includes('DATA_ORIGIN_NOT_REAL_PRODUCTION'));
    assert(acceptance.claim_block_reasons.includes('FAT_NOT_PASSED'));
    assert(acceptance.claim_block_reasons.includes('SAT_NOT_PASSED'));
    assert(acceptance.claim_block_reasons.includes('O6_PILOT_NOT_SIGNED'));
    assert.strictEqual(acceptance.problem_types.length, 3);
    assert.strictEqual(acceptance.case_count, 3);
  });
  const replayedAcceptance = acceptanceService.evaluate({
    ...fixture.v7_input,
    cases: [...fixture.v7_input.cases].reverse(),
    signoffs: [...fixture.v7_input.signoffs].reverse(),
  });
  assert.strictEqual(replayedAcceptance.content_sha256, acceptance.content_sha256);

  check('V8', () => {
    for (const taskId of ['O6', 'O7', 'V7', 'V8']) assert.match(listSource, new RegExp(`\\| ${taskId} \\| ✅ \\|`));
    assert(runbookSource.includes('TEST_CLOSURE_COMPLETE'));
    assert(runbookSource.includes('NO_FIELD_CONCLUSION'));
    assert(runbookSource.includes('清理隔离库和临时记录'));
  });

  const closureReceipt = {
    closure_status: 'TEST_CLOSURE_COMPLETE',
    production_claim_status: 'NO_FIELD_CONCLUSION',
    o6_status: pilot.status,
    o7_decision: research.decision,
    v7_status: acceptance.status,
    v8_docs_gate: 'REQUIRED',
    content_sha256: [pilot.content_sha256, research.content_sha256, acceptance.content_sha256],
  };
  fs.writeFileSync(path.join(tempRoot, 'closure-receipt.json'), JSON.stringify(closureReceipt, null, 2));
  assert.strictEqual(closureReceipt.closure_status, 'TEST_CLOSURE_COMPLETE');
  console.log('[TC62-TEST-CLOSURE] O6→O7→V7→V8 同一隔离种子闭环已完成，运行时仍禁止现场/产品声明');
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

assert.strictEqual(fs.existsSync(tempRoot), false, '隔离测试目录未清理');
console.log('[TC62-TEST-CLOSURE] cleanup PASS：隔离目录已清理，未写入生产数据库');
