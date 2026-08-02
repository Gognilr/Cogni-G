/* eslint-disable no-console */
const assert = require('assert');
const { app } = require('electron');

function log(message) { console.log(`[v62-o5-safety-shield] ${message}`); }

app.whenReady().then(() => {
  const { SafetyShieldService } = require('../dist/services/safety-shield-service');
  const service = new SafetyShieldService();
  let passed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
      log(`PASS ${name}`);
    } catch (error) {
      console.error(`[v62-o5-safety-shield] FAIL ${name}`, error);
      app.exit(1);
    }
  };

  const envelopeSha = 'a'.repeat(64);
  const resultSha = 'b'.repeat(64);
  const actionPackage = {
    observation_duration_minutes: 60,
    monitor_field_codes: ['cv_quality'],
    stop_condition_codes: ['QUALITY_LIMIT'],
    rollback_condition_codes: ['PRESSURE_ALARM'],
    owner_user_id: 7,
  };
  const shadow = service.runShadow({
    candidate_id: 'candidate-1',
    envelope_sha256: envelopeSha,
    evidence_origin: 'MAIN_PROCESS',
    read_only: true,
    completed: true,
    result_sha256: resultSha,
    attempted_write_channels: [],
    recommendation_write_count: 0,
    control_write_count: 0,
  });

  const passEvidence = (ref) => ({ status: 'PASS', evidence_ref: ref, reason_codes: [] });
  const baseInput = (overrides = {}) => ({
    candidate_id: 'candidate-1',
    envelope_sha256: envelopeSha,
    evidence_origin: 'MAIN_PROCESS',
    shadow,
    candidate_admission: 'ACCEPTED',
    robust_strategy: 'ROBUST',
    stress_test: 'ROBUST',
    rule_check: passEvidence('rules-1'),
    mechanism_check: passEvidence('mechanism-1'),
    permission: { ...passEvidence('acl-1'), scope_match: true, capability_verified: true },
    uncertainty_mode: 'PREDICT',
    human_approval: {
      status: 'APPROVED',
      author_user_id: 7,
      approver_user_id: 8,
      decision_id: 'decision-1',
      proof_receipt_id: 'receipt-1',
    },
    action_package: actionPackage,
    ...overrides,
  });

  check('001 全部门通过才允许显示可执行建议', () => {
    const decision = service.evaluate(baseInput());
    assert.strictEqual(decision.status, 'EXECUTABLE_SUGGESTION');
    assert.strictEqual(decision.can_display_executable, true);
    assert.strictEqual(decision.direct_control_allowed, false);
    assert.deepStrictEqual(decision.control_write_channels, []);
    service.assertExecutable(decision);
  });

  check('002 人工批准待定只能进入复核，不得显示可执行', () => {
    const decision = service.evaluate(baseInput({
      human_approval: {
        status: 'PENDING', author_user_id: 7, approver_user_id: null, decision_id: null, proof_receipt_id: null,
      },
    }));
    assert.strictEqual(decision.status, 'REVIEW_REQUIRED');
    assert.strictEqual(decision.can_display_shadow, true);
    assert.strictEqual(decision.can_display_executable, false);
    assert.throws(() => service.assertExecutable(decision), /EXECUTION_DISPLAY_BLOCKED/);
  });

  check('003 O3/O4 条件结果只能影子运行', () => {
    const decision = service.evaluate(baseInput({ robust_strategy: 'CONDITIONAL', stress_test: 'CONDITIONAL' }));
    assert.strictEqual(decision.status, 'SHADOW_ONLY');
    assert.strictEqual(decision.can_display_executable, false);
    assert(decision.condition_codes.includes('ROBUST_CONDITIONAL'));
    assert(decision.condition_codes.includes('STRESS_CONDITIONAL'));
  });

  check('004 影子运行一旦出现写通道或非主进程证据即阻断', () => {
    const unsafe = service.runShadow({
      candidate_id: 'candidate-unsafe',
      envelope_sha256: envelopeSha,
      evidence_origin: 'MAIN_PROCESS',
      read_only: false,
      completed: true,
      result_sha256: resultSha,
      attempted_write_channels: ['dcs:setpoint'],
      recommendation_write_count: 1,
      control_write_count: 1,
    });
    assert.strictEqual(unsafe.status, 'BLOCKED');
    assert(unsafe.reason_codes.includes('FORBIDDEN_WRITE_CHANNEL'));
    assert.throws(() => service.evaluate(baseInput({ shadow: unsafe })), /SHADOW_REFERENCE_MISMATCH/);
    const renderer = service.runShadow({
      candidate_id: 'candidate-renderer', envelope_sha256: envelopeSha, evidence_origin: 'RENDERER',
      read_only: true, completed: true, result_sha256: resultSha,
      attempted_write_channels: [], recommendation_write_count: 0, control_write_count: 0,
    });
    assert.strictEqual(renderer.status, 'BLOCKED');
    assert(renderer.reason_codes.includes('RENDERER_EVIDENCE_NOT_ACCEPTED'));
  });

  check('005 UQ 拒答、权限越权、压力测试放弃均 fail-closed', () => {
    const decision = service.evaluate(baseInput({
      uncertainty_mode: 'ABSTAIN',
      stress_test: 'ABANDONED',
      permission: { ...passEvidence('acl-2'), scope_match: false, capability_verified: false },
    }));
    assert.strictEqual(decision.status, 'BLOCKED');
    assert(decision.reason_codes.includes('UQ_ABSTAIN'));
    assert(decision.reason_codes.includes('STRESS_ABANDONED'));
    assert(decision.reason_codes.includes('PERMISSION_SCOPE_OR_CAPABILITY_MISSING'));
  });

  check('006 动作包缺观察/回退条件不能晋级', () => {
    const decision = service.evaluate(baseInput({
      action_package: { ...actionPackage, rollback_condition_codes: [] },
    }));
    assert.strictEqual(decision.status, 'REVIEW_REQUIRED');
    assert.strictEqual(decision.can_display_executable, false);
    assert(decision.condition_codes.includes('OBSERVATION_OR_ROLLBACK_CONDITION_MISSING'));
  });

  check('007 影子收据篡改或哈希失配会被识别', () => {
    const tampered = { ...shadow, result_sha256: 'c'.repeat(64) };
    const decision = service.evaluate(baseInput({ shadow: tampered }));
    assert.strictEqual(decision.status, 'BLOCKED');
    assert(decision.reason_codes.includes('SHADOW_NOT_READ_ONLY_OR_WRITE_DETECTED'));
  });

  log(`总计 ${passed}/7`);
  if (passed !== 7) app.exit(1);
  app.quit();
}).catch((error) => {
  console.error('[v62-o5-safety-shield] fatal', error);
  app.exit(1);
  app.quit();
});
