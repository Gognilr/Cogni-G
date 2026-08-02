/* V6.2 O6：受控现场试点证据契约。合成夹具只验证门逻辑，不构成现场数据或签字。 */
const assert = require('assert');
const { app } = require('electron');

function log(message) { console.log(`[v62-o6-pilot] ${message}`); }

function comparison(overrides = {}) {
  return {
    comparison_id: 'cmp-1',
    process_code: 'P-1',
    user_id: 'u-operator',
    baseline_batch_id: 'batch-baseline-1',
    advice_batch_id: 'batch-advice-1',
    advice_run_id: 'run-1',
    evidence_snapshot_id: 'snapshot-1',
    recommendation_id: 'recommendation-1',
    quality: [{ metric_code: 'quality.outlet_cv', baseline_value: 12, advice_value: 9, unit: '%', source_ref: 'evidence:quality-1' }],
    energy: [{ metric_code: 'energy.steam', baseline_value: 100, advice_value: 94, unit: 'kg/t', source_ref: 'evidence:energy-1' }],
    benefit: [{ metric_code: 'benefit.contribution_margin', baseline_value: 0, advice_value: 1200, unit: 'CNY/batch', source_ref: 'evidence:benefit-1' }],
    constraints: { status: 'PASS', violation_count: 0, source_ref: 'receipt:constraints-1' },
    adoption: { decision: 'ACCEPTED', rollback_performed: false, source_ref: 'feedback:adoption-1' },
    manual_burden: { completion_minutes: 18, help_requests: 1, manual_steps: 4, source_ref: 'feedback:burden-1' },
    ...overrides,
  };
}

function input(overrides = {}) {
  return {
    pilot_id: 'pilot-o6-contract',
    process_code: 'P-1',
    data_origin: 'REAL_PRODUCTION',
    low_risk_scope: true,
    shadow_only: false,
    direct_control_writes: false,
    rollback_tested: true,
    selected_user_ids: ['u-operator'],
    source_refs: {
      evidence_snapshot_ids: ['snapshot-1'],
      recommendation_ids: ['recommendation-1'],
      feedback_ids: ['feedback-1'],
    },
    comparisons: [comparison()],
    signoffs: [
      { user_id: 'u-project-owner', role: 'PROJECT_OWNER', signed_at: '2026-08-01T00:00:00Z', evidence_ref: 'signoff:project-1' },
      { user_id: 'u-process-owner', role: 'PROCESS_OWNER', signed_at: '2026-08-01T01:00:00Z', evidence_ref: 'signoff:process-1' },
    ],
    ...overrides,
  };
}

app.whenReady().then(() => {
  const { ControlledPilotService } = require('../dist/services/controlled-pilot-service');
  const service = new ControlledPilotService();
  let passed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
      log(`PASS ${name}`);
    } catch (error) {
      console.error(`[v62-o6-pilot] FAIL ${name}`, error);
      app.exit(1);
    }
  };

  let signed;
  check('001 完整字段试点记录才可进入 SIGNED', () => {
    signed = service.evaluate(input());
    assert.strictEqual(signed.status, 'SIGNED');
    assert.strictEqual(signed.claim_status, 'FIELD_EVIDENCE_READY');
    assert.deepStrictEqual(signed.selected_batch_ids, ['batch-advice-1', 'batch-baseline-1']);
    assert.deepStrictEqual(signed.signoff_user_ids, ['u-process-owner', 'u-project-owner']);
  });

  check('002 质量/能耗/收益不跨单位相加且人工负担可复核', () => {
    assert.strictEqual(signed.metric_aggregates.length, 3);
    const energy = signed.metric_aggregates.find(metric => metric.category === 'ENERGY');
    const benefit = signed.metric_aggregates.find(metric => metric.category === 'BENEFIT');
    assert.strictEqual(energy.delta_mean, -6);
    assert.strictEqual(benefit.delta_mean, 1200);
    assert.strictEqual(signed.manual_burden_summary.mean_completion_minutes, 18);
    assert.strictEqual(signed.manual_burden_summary.mean_help_requests, 1);
  });

  check('003 条件约束只能报告，不得直接成为现场建议', () => {
    const result = service.evaluate(input({ comparisons: [comparison({ constraints: { status: 'CONDITIONAL', violation_count: 1, source_ref: 'receipt:constraints-conditional' } })] }));
    assert.strictEqual(result.status, 'REVIEW_REQUIRED');
    assert.strictEqual(result.claim_status, 'REPORT_ONLY');
    assert.strictEqual(result.constraint_summary.conditional_count, 1);
    const blocked = service.evaluate(input({ comparisons: [comparison({ constraints: { status: 'BLOCKED', violation_count: 1, source_ref: 'receipt:constraints-blocked' } })] }));
    assert.strictEqual(blocked.status, 'NO_FIELD_CONCLUSION');
    assert.strictEqual(blocked.claim_status, 'NO_FIELD_CONCLUSION');
    assert(blocked.claim_block_reasons.includes('CONSTRAINT_BLOCKED'));
  });

  check('004 合成/混合数据或缺现场签字统一 NO_FIELD_CONCLUSION', () => {
    const synthetic = service.evaluate(input({ data_origin: 'SYNTHETIC', signoffs: [] }));
    assert.strictEqual(synthetic.status, 'NO_FIELD_CONCLUSION');
    assert.strictEqual(synthetic.claim_status, 'NO_FIELD_CONCLUSION');
    assert(synthetic.claim_block_reasons.includes('DATA_ORIGIN_NOT_REAL_PRODUCTION'));
    assert(synthetic.claim_block_reasons.includes('FIELD_SIGNOFF_REQUIRED'));
  });

  check('005 影子运行只保留 baseline/建议 run，不要求伪造生产 advice batch', () => {
    const shadow = service.evaluate(input({ shadow_only: true, comparisons: [comparison({ advice_batch_id: undefined })] }));
    assert.strictEqual(shadow.status, 'SHADOW_ONLY');
    assert.strictEqual(shadow.claim_status, 'NO_FIELD_CONCLUSION');
    assert.deepStrictEqual(shadow.selected_batch_ids, ['batch-baseline-1']);
  });

  check('006 低风险边界、控制写入和回退缺失均 fail-closed', () => {
    assert.strictEqual(service.evaluate(input({ low_risk_scope: false })).status, 'BLOCKED');
    assert.strictEqual(service.evaluate(input({ direct_control_writes: true })).status, 'BLOCKED');
    assert.strictEqual(service.evaluate(input({ direct_control_writes: undefined })).status, 'BLOCKED');
    assert.throws(() => service.evaluate(input({ direct_control_writes: 'false' })), /CONTROL_BOUNDARY_INVALID/);
    assert.throws(() => service.evaluate(input({ shadow_only: 'true' })), /CONTROL_BOUNDARY_INVALID/);
    assert.throws(() => service.evaluate(input({ low_risk_scope: 'true' })), /LOW_RISK_SCOPE_INVALID/);
    assert.throws(() => service.evaluate(input({ rollback_tested: 'true' })), /ROLLBACK_FLAG_INVALID/);
    assert.throws(() => service.evaluate(input({ signoffs: input().signoffs.map(signoff => ({ ...signoff, signed_at: 0 })) })), /SIGNOFF_TIME_REQUIRED/);
    const noRollback = service.evaluate(input({ rollback_tested: false }));
    assert.strictEqual(noRollback.status, 'NO_FIELD_CONCLUSION');
    assert(noRollback.claim_block_reasons.includes('ROLLBACK_NOT_VERIFIED'));
  });

  check('007 工艺/用户/引用边界和独立签字失败不静默合并', () => {
    assert.throws(() => service.evaluate(input({ comparisons: [comparison({ process_code: 'P-2' })] })), /PROCESS_MISMATCH/);
    assert.throws(() => service.evaluate(input({ selected_user_ids: ['u-other'] })), /USER_OUTSIDE_SCOPE/);
    assert.strictEqual(service.evaluate(input({ signoffs: [input().signoffs[0], { ...input().signoffs[0], role: 'PROCESS_OWNER' }] })).claim_status, 'NO_FIELD_CONCLUSION');
  });

  check('008 输入重排保持确定性哈希', () => {
    const reversed = service.evaluate(input({ comparisons: [comparison({ comparison_id: 'cmp-2', user_id: 'u-operator', baseline_batch_id: 'batch-baseline-2', advice_batch_id: 'batch-advice-2', evidence_snapshot_id: 'snapshot-2', recommendation_id: 'recommendation-2' }), comparison()] }));
    const reordered = service.evaluate(input({ comparisons: [comparison(), comparison({ comparison_id: 'cmp-2', user_id: 'u-operator', baseline_batch_id: 'batch-baseline-2', advice_batch_id: 'batch-advice-2', evidence_snapshot_id: 'snapshot-2', recommendation_id: 'recommendation-2' })].reverse() }));
    assert.strictEqual(reversed.content_sha256, reordered.content_sha256);
  });

  log(`总计 ${passed}/8`);
  if (passed !== 8) app.exit(1);
  app.quit();
}).catch((error) => {
  console.error('[v62-o6-pilot] fatal', error);
  app.exit(1);
  app.quit();
});
