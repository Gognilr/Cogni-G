/* V6.2 O7：安全策略学习研究门。所有夹具只验证离线/影子边界，绝不打开生产交付。 */
const assert = require('assert');
const { app } = require('electron');

function log(message) { console.log(`[v62-o7-policy] ${message}`); }

function base(overrides = {}) {
  return {
    research_id: 'research-o7-1',
    policy_family: 'SAFE_RL',
    policy_ref: 'model:policy-1',
    policy_hash: 'sha256:policy-1',
    environment: {
      environment_id: 'env-1',
      version: 'sim-2026.08',
      transition_hash: 'sha256:transition-1',
      deterministic_seed: 'seed-42',
      scenario_count: 120,
      reproducible: true,
      replayable: true,
      source_ref: 'env-evidence:1',
    },
    barrier: {
      barrier_ids: ['barrier-pressure', 'barrier-temperature'],
      invariant_set_hash: 'sha256:invariants-1',
      domain_range_ref: 'domain:process-1',
      violation_action: 'ROLLBACK',
      source_ref: 'barrier-evidence:1',
    },
    execution: {
      shadow_only: true,
      direct_control_writes: false,
      control_channels: [],
      timeout_ms: 3000,
      rollback_plan_ref: 'rollback:plan-1',
      production_delivery_requested: false,
    },
    review: {
      author_id: 'u-researcher',
      reviewer_id: 'u-safety-reviewer',
      decision: 'APPROVE_SHADOW',
      reviewed_at: '2026-08-01T00:00:00Z',
      evidence_ref: 'review:1',
    },
    ...overrides,
  };
}

app.whenReady().then(() => {
  const { SafetyPolicyResearchGateService } = require('../dist/services/safety-policy-research-gate-service');
  const service = new SafetyPolicyResearchGateService();
  let passed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
      log(`PASS ${name}`);
    } catch (error) {
      console.error(`[v62-o7-policy] FAIL ${name}`, error);
      app.exit(1);
    }
  };

  let approved;
  check('001 完整可复现环境+屏障+独立复核只允许影子研究', () => {
    approved = service.evaluate(base());
    assert.strictEqual(approved.decision, 'GO_SHADOW_RESEARCH');
    assert.strictEqual(approved.production_delivery, 'FORBIDDEN');
    assert.strictEqual(approved.review.independent, true);
  });

  check('002 缺可复现/可回放环境只能 NO_GO', () => {
    const result = service.evaluate(base({ environment: { ...base().environment, reproducible: false, replayable: false } }));
    assert.strictEqual(result.decision, 'NO_GO');
    assert(result.blockers.includes('ENVIRONMENT_NOT_REPRODUCIBLE'));
    assert(result.blockers.includes('REPLAY_REQUIRED'));
  });

  check('003 任意直控、控制通道或生产交付请求 BLOCKED', () => {
    assert.strictEqual(service.evaluate(base({ execution: { ...base().execution, direct_control_writes: true } })).decision, 'BLOCKED');
    assert.strictEqual(service.evaluate(base({ execution: { ...base().execution, control_channels: ['dcs:setpoint'] } })).decision, 'BLOCKED');
    assert.strictEqual(service.evaluate(base({ execution: { ...base().execution, production_delivery_requested: true } })).decision, 'BLOCKED');
  });

  check('004 作者与复核人相同不得通过独立复核', () => {
    const result = service.evaluate(base({ review: { ...base().review, reviewer_id: 'u-researcher' } }));
    assert.strictEqual(result.decision, 'NO_GO');
    assert(result.blockers.includes('AUTHOR_REVIEWER_MUST_DIFFER'));
  });

  check('005 缺控制屏障或不变集输入显式阻断', () => {
    assert.throws(() => service.evaluate(base({ barrier: { ...base().barrier, barrier_ids: [] } })), /BARRIER_IDS_REQUIRED/);
    assert.throws(() => service.evaluate(base({ barrier: { ...base().barrier, invariant_set_hash: '' } })), /INVARIANT_SET_REQUIRED/);
  });

  check('006 拒绝评审、缺回退和超时只能 NO_GO', () => {
    const rejected = service.evaluate(base({ review: { ...base().review, decision: 'REJECT' } }));
    assert.strictEqual(rejected.decision, 'NO_GO');
    assert(rejected.blockers.includes('REVIEW_REJECTED'));
    const incomplete = service.evaluate(base({ execution: { ...base().execution, timeout_ms: 0, rollback_plan_ref: '' } }));
    assert.strictEqual(incomplete.decision, 'NO_GO');
    assert(incomplete.blockers.includes('TIMEOUT_REQUIRED'));
    assert(incomplete.blockers.includes('ROLLBACK_PLAN_REQUIRED'));
    assert.throws(() => service.evaluate(base({ review: { ...base().review, reviewed_at: 0 } })), /REVIEW_TIME_REQUIRED/);
  });

  check('007 结果哈希对屏障 ID 顺序不敏感且永不携带执行许可', () => {
    const reordered = service.evaluate(base({ barrier: { ...base().barrier, barrier_ids: ['barrier-temperature', 'barrier-pressure'] } }));
    assert.strictEqual(approved.content_sha256, reordered.content_sha256);
    assert(!Object.prototype.hasOwnProperty.call(reordered, 'control_setpoints'));
    assert.strictEqual(reordered.production_delivery, 'FORBIDDEN');
  });

  check('008 缺影子边界本身即 BLOCKED', () => {
    const result = service.evaluate(base({ execution: { ...base().execution, shadow_only: false } }));
    assert.strictEqual(result.decision, 'BLOCKED');
    assert(result.blockers.includes('SHADOW_ONLY_REQUIRED'));
    const missingBoundary = base();
    delete missingBoundary.execution.direct_control_writes;
    delete missingBoundary.execution.control_channels;
    const missing = service.evaluate(missingBoundary);
    assert.strictEqual(missing.decision, 'NO_GO');
    assert(missing.blockers.includes('DIRECT_CONTROL_FLAG_REQUIRED'));
    assert(missing.blockers.includes('CONTROL_CHANNELS_REQUIRED'));
    const malformed = service.evaluate(base({ execution: { ...base().execution, production_delivery_requested: 'true' } }));
    assert.strictEqual(malformed.decision, 'NO_GO');
    assert(malformed.blockers.includes('PRODUCTION_DELIVERY_FLAG_INVALID'));
    const missingProductionMarker = { ...base(), execution: { ...base().execution } };
    delete missingProductionMarker.execution.production_delivery_requested;
    const missingProduction = service.evaluate(missingProductionMarker);
    assert.strictEqual(missingProduction.decision, 'NO_GO');
    assert(missingProduction.blockers.includes('PRODUCTION_DELIVERY_FLAG_REQUIRED'));
  });

  log(`总计 ${passed}/8`);
  if (passed !== 8) app.exit(1);
  app.quit();
}).catch((error) => {
  console.error('[v62-o7-policy] fatal', error);
  app.exit(1);
  app.quit();
});
