/* V6.2 V7：现场 FAT/SAT 契约。合成夹具仅验证声明资格门，不构成现场签字。 */
const assert = require('assert');
const { app } = require('electron');

function log(message) { console.log(`[v62-v7-acceptance] ${message}`); }

function acceptanceCase(index, type) {
  return {
    case_id: `case-${index}`,
    problem_type: type,
    process_code: 'P-1',
    production_batch_ids: [`production-batch-${index}`],
    evidence_snapshot_ids: [`snapshot-${index}`],
    recommendation_ids: [`recommendation-${index}`],
    completion_minutes: 20 + index,
    help_requests: index % 2,
    false_positive_count: index === 1 ? 1 : 0,
    false_negative_count: 0,
    adoption: index === 2 ? 'OVERRIDDEN' : 'ACCEPTED',
    rollback_performed: index === 2,
    constraint_status: 'PASS',
    benefit_value: 1000 * index,
    benefit_unit: 'CNY/batch',
    benefit_source_ref: `benefit:${index}`,
    source_ref: `fat-sat:evidence-${index}`,
  };
}

function input(overrides = {}) {
  return {
    acceptance_id: 'fat-sat-1',
    o6_pilot_id: 'pilot-o6-1',
    o6_status: 'SIGNED',
    data_origin: 'REAL_PRODUCTION',
    real_environment_confirmed: true,
    fat_sat: {
      fat: { status: 'PASS', site_ref: 'factory-site-1', executed_at: '2026-08-01T02:00:00Z', evidence_ref: 'fat:1' },
      sat: { status: 'PASS', site_ref: 'production-site-1', executed_at: '2026-08-02T02:00:00Z', evidence_ref: 'sat:1' },
    },
    product_claim_requested: true,
    cases: [
      acceptanceCase(1, 'QUALITY_VARIATION'),
      acceptanceCase(2, 'ENERGY_INTENSITY'),
      acceptanceCase(3, 'CONSTRAINT_NEAR_MISS'),
    ],
    signoffs: [
      { user_id: 'u-project-owner', role: 'PROJECT_OWNER', signed_at: '2026-08-01T00:00:00Z', evidence_ref: 'signoff:project' },
      { user_id: 'u-process-owner', role: 'PROCESS_OWNER', signed_at: '2026-08-01T01:00:00Z', evidence_ref: 'signoff:process' },
    ],
    ...overrides,
  };
}

app.whenReady().then(() => {
  const { FieldAcceptanceService } = require('../dist/services/field-acceptance-service');
  const service = new FieldAcceptanceService();
  let passed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
      log(`PASS ${name}`);
    } catch (error) {
      console.error(`[v62-v7-acceptance] FAIL ${name}`, error);
      app.exit(1);
    }
  };

  let signed;
  check('001 三类真实生产问题+O6签字+双负责人签字才允许产品声明', () => {
    signed = service.evaluate(input());
    assert.strictEqual(signed.status, 'SIGNED');
    assert.strictEqual(signed.claim_status, 'PRODUCT_CLAIM_ALLOWED');
    assert.strictEqual(signed.problem_types.length, 3);
    assert.strictEqual(signed.fat_sat.fat.status, 'PASS');
    assert.strictEqual(signed.fat_sat.sat.status, 'PASS');
    assert.deepStrictEqual(signed.signoff_user_ids, ['u-process-owner', 'u-project-owner']);
  });

  check('002 完成时间/求助/误报漏报/采纳/回退/收益均有摘要', () => {
    assert.strictEqual(signed.summary.mean_completion_minutes, 22);
    assert.strictEqual(signed.summary.mean_help_requests, 0.666666666667);
    assert.strictEqual(signed.summary.false_positive_count, 1);
    assert.strictEqual(signed.summary.false_negative_count, 0);
    assert.strictEqual(signed.summary.adopted_count, 2);
    assert.strictEqual(signed.summary.overridden_count, 1);
    assert.strictEqual(signed.summary.rollback_count, 1);
    assert.strictEqual(signed.summary.benefit_observation_count, 3);
  });

  check('003 少于三类问题不得形成产品声明', () => {
    const result = service.evaluate(input({ cases: input().cases.slice(0, 2) }));
    assert.strictEqual(result.status, 'NO_FIELD_CONCLUSION');
    assert.strictEqual(result.claim_status, 'NO_FIELD_CONCLUSION');
    assert(result.claim_block_reasons.includes('THREE_PROBLEM_TYPES_REQUIRED'));
  });

  check('004 O6未签字、非真实生产或未确认现场环境均阻断', () => {
    const result = service.evaluate(input({ o6_status: 'REVIEW_REQUIRED', data_origin: 'MIXED', real_environment_confirmed: false }));
    assert.strictEqual(result.claim_status, 'NO_FIELD_CONCLUSION');
    assert(result.claim_block_reasons.includes('O6_PILOT_NOT_SIGNED'));
    assert(result.claim_block_reasons.includes('DATA_ORIGIN_NOT_REAL_PRODUCTION'));
    assert(result.claim_block_reasons.includes('REAL_ENVIRONMENT_CONFIRMATION_REQUIRED'));
  });

  check('005 缺双签或同一人兼任两个角色不得通过', () => {
    const result = service.evaluate(input({ signoffs: [input().signoffs[0]] }));
    assert.strictEqual(result.claim_status, 'NO_FIELD_CONCLUSION');
    assert(result.claim_block_reasons.includes('FIELD_SIGNOFF_REQUIRED'));
    const same = service.evaluate(input({ signoffs: [input().signoffs[0], { ...input().signoffs[0], role: 'PROCESS_OWNER' }] }));
    assert(same.claim_block_reasons.includes('INDEPENDENT_SIGNOFF_REQUIRED'));
  });

  check('006 BLOCKED 约束案例不能支持产品声明', () => {
    const result = service.evaluate(input({ cases: input().cases.map((item, index) => index === 0 ? { ...item, constraint_status: 'BLOCKED' } : item) }));
    assert.strictEqual(result.status, 'BLOCKED');
    assert.strictEqual(result.claim_status, 'NO_FIELD_CONCLUSION');
    assert(result.claim_block_reasons.includes('PRODUCT_CLAIM_BLOCKED'));
  });

  check('007 记录缺字段/重复/跨范围引用 fail-closed', () => {
    assert.throws(() => service.evaluate(input({ cases: [acceptanceCase(1, 'QUALITY_VARIATION'), acceptanceCase(1, 'ENERGY_INTENSITY'), acceptanceCase(3, 'CONSTRAINT_NEAR_MISS')] })), /CASE_DUPLICATE/);
    assert.throws(() => service.evaluate(input({ cases: input().cases.map(item => item.case_id === 'case-1' ? { ...item, production_batch_ids: [] } : item) })), /CASE_REF_REQUIRED/);
    assert.throws(() => service.evaluate(input({ cases: input().cases.map((item, index) => index === 1 ? { ...item, process_code: 'P-2' } : item) })), /CASE_PROCESS_SCOPE_MISMATCH/);
    assert.throws(() => service.evaluate(input({ cases: input().cases.map(item => ({ ...item, rollback_performed: 'false' })) })), /CASE_ROLLBACK_FLAG_INVALID/);
    assert.throws(() => service.evaluate(input({ product_claim_requested: 'true' })), /PRODUCT_CLAIM_FLAG_INVALID/);
    assert.throws(() => service.evaluate(input({ real_environment_confirmed: 'true' })), /REAL_ENVIRONMENT_FLAG_INVALID/);
    assert.throws(() => service.evaluate(input({ signoffs: input().signoffs.map(signoff => ({ ...signoff, signed_at: 0 })) })), /SIGNOFF_TIME_REQUIRED/);
    assert.throws(() => service.evaluate(input({ fat_sat: undefined })), /FAT_SAT_EVIDENCE_REQUIRED/);
    const pending = service.evaluate(input({ fat_sat: { ...input().fat_sat, sat: { ...input().fat_sat.sat, status: 'PENDING_EXTERNAL_EXECUTION', executed_at: null } } }));
    assert.strictEqual(pending.status, 'NO_FIELD_CONCLUSION');
    assert(pending.claim_block_reasons.includes('SAT_NOT_PASSED'));
  });

  check('008 输入重排保持确定性哈希', () => {
    const reversed = service.evaluate(input({ cases: input().cases.slice().reverse() }));
    assert.strictEqual(signed.content_sha256, reversed.content_sha256);
  });

  log(`总计 ${passed}/8`);
  if (passed !== 8) app.exit(1);
  app.quit();
}).catch((error) => {
  console.error('[v62-v7-acceptance] fatal', error);
  app.exit(1);
  app.quit();
});
