/**
 * V6.2 H2 · 机理基线 + ML 残差灰箱门 TC62-HYBRID。
 *
 * 反例必须证明：正常时只做 baseline + residual；OOD 时基线主导；
 * 缺基线、未批准、NaN、单位/量纲/schema 不一致均不补零、不伪造预测。
 */

'use strict';

const assert = require('assert');
const { app } = require('electron');

let passed = 0;
const ok = label => { passed += 1; console.log('  ✓ ' + label); };

app.whenReady().then(() => {
  try {
    const { hybridModelService } = require('../dist/services/hybrid-model-service');
    const base = {
      fragment_id: 'reactor.h2.fixture',
      revision: 3,
      formula_revision: 'approved-formula-v3',
      approval_status: 'APPROVED',
      evaluation_status: 'READY',
      output_field_code: 'product_temperature',
      value: 80,
      unit: '°C',
      dimension: 'Θ',
      baseline_hash: 'b'.repeat(64),
    };
    const residual = {
      value: 2,
      unit: '°C',
      dimension: 'Θ',
      model_version: 'xgboost-h2-v1',
      feature_schema_hash: 's'.repeat(64),
      ood_status: 'IN_DOMAIN',
      interval: { lower: 1, upper: 3, method: 'cqr_mondrian_oof', calibrated: true },
    };
    const request = {
      target_field_code: 'product_temperature',
      expected_unit: '°C',
      expected_dimension: 'Θ',
      expected_feature_schema_hash: 's'.repeat(64),
      baseline: base,
      residual,
    };

    const ready = hybridModelService.compose(request);
    assert.strictEqual(ready.status, 'READY');
    assert.strictEqual(ready.predicted_value, 82);
    assert.strictEqual(ready.baseline_value, 80);
    assert.strictEqual(ready.residual_value, 2);
    assert.strictEqual(ready.residual_applied, true);
    assert.strictEqual(ready.interval.lower, 1);
    assert.strictEqual(ready.canonical_hash.length, 64);
    ok('TC62-HYBRID-001 正常工况只按 baseline + residual 组合');

    const ood = hybridModelService.compose({
      ...request,
      residual: { ...residual, value: 99, ood_status: 'OUT_OF_DOMAIN' },
    });
    assert.strictEqual(ood.status, 'BASELINE_ONLY');
    assert.strictEqual(ood.predicted_value, 80);
    assert.strictEqual(ood.residual_value, 99);
    assert.strictEqual(ood.residual_applied, false);
    assert.strictEqual(ood.interval, null);
    ok('TC62-HYBRID-002 OOD 时批准基线主导且保留未应用残差证据');

    const unknown = hybridModelService.compose({
      ...request,
      residual: { ...residual, ood_status: 'UNKNOWN' },
    });
    assert.strictEqual(unknown.status, 'BLOCKED');
    assert(unknown.failure_codes.includes('OOD_REJECTED'));
    assert.strictEqual(unknown.predicted_value, null);
    ok('TC62-HYBRID-003 OOD 证据未知时拒答');

    const noBaseline = hybridModelService.compose({ ...request, baseline: null });
    assert.strictEqual(noBaseline.status, 'BLOCKED');
    assert(noBaseline.failure_codes.includes('BASELINE_UNAVAILABLE'));
    assert.strictEqual(noBaseline.predicted_value, null);
    assert.notStrictEqual(noBaseline.predicted_value, 0);
    ok('TC62-HYBRID-004 缺基线不得静默补零');

    const unapproved = hybridModelService.compose({
      ...request,
      baseline: { ...base, approval_status: 'DRAFT' },
    });
    assert.strictEqual(unapproved.status, 'BLOCKED');
    assert(unapproved.failure_codes.includes('MECHANISM_UNAPPROVED'));
    ok('TC62-HYBRID-005 未批准机理不得进入生产组合');

    const baselineNan = hybridModelService.compose({
      ...request,
      baseline: { ...base, value: NaN },
    });
    assert.strictEqual(baselineNan.status, 'BLOCKED');
    assert(baselineNan.failure_codes.includes('BASELINE_NONFINITE'));
    assert.strictEqual(baselineNan.predicted_value, null);
    ok('TC62-HYBRID-006 基线 NaN fail-closed');

    const residualNan = hybridModelService.compose({
      ...request,
      residual: { ...residual, value: NaN },
    });
    assert.strictEqual(residualNan.status, 'BLOCKED');
    assert(residualNan.failure_codes.includes('RESIDUAL_NONFINITE'));
    assert.strictEqual(residualNan.predicted_value, null);
    ok('TC62-HYBRID-007 残差 NaN fail-closed');

    const unitMismatch = hybridModelService.compose({
      ...request,
      residual: { ...residual, unit: 'kPa' },
    });
    assert.strictEqual(unitMismatch.status, 'BLOCKED');
    assert(unitMismatch.failure_codes.includes('UNIT_MISMATCH'));
    ok('TC62-HYBRID-008 单位冲突不组合');

    const dimensionMismatch = hybridModelService.compose({
      ...request,
      residual: { ...residual, dimension: 'M/L/T²' },
    });
    assert.strictEqual(dimensionMismatch.status, 'BLOCKED');
    assert(dimensionMismatch.failure_codes.includes('DIMENSION_MISMATCH'));
    ok('TC62-HYBRID-009 量纲冲突不组合');

    const schemaMismatch = hybridModelService.compose({
      ...request,
      residual: { ...residual, feature_schema_hash: 'x'.repeat(64) },
    });
    assert.strictEqual(schemaMismatch.status, 'BLOCKED');
    assert(schemaMismatch.failure_codes.includes('SCHEMA_MISMATCH'));
    ok('TC62-HYBRID-010 训练/推理 schema hash 漂移阻断');

    const sameAgain = hybridModelService.compose(JSON.parse(JSON.stringify(request)));
    assert.deepStrictEqual(sameAgain, ready);
    ok('TC62-HYBRID-011 同输入组合收据可确定重放');
    console.log('V6.2 H2 hybrid passed: ' + passed + '/11');
  } finally {
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
