/* eslint-disable no-console */
const assert = require('assert');
const { app } = require('electron');

function log(message) { console.log(`[v62-v3-accuracy] ${message}`); }

app.whenReady().then(() => {
  const { AccuracyBenchmarkService } = require('../dist/services/accuracy-benchmark-service');
  const service = new AccuracyBenchmarkService();
  let passed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
      log(`PASS ${name}`);
    } catch (error) {
      console.error(`[v62-v3-accuracy] FAIL ${name}`, error);
      app.exit(1);
    }
  };
  const records = [
    { record_id: 'r1', batch_id: 'b1', observed_at: '2026-01-01T00:00:00Z', condition_key: 'C1', actual: 10, predicted: 9, interval_lower: 8, interval_upper: 12, refused: false, ood_status: 'IN_DOMAIN', expected_ood: false, rule_violation: false, missing_feature_count: 0 },
    { record_id: 'r2', batch_id: 'b2', observed_at: '2026-01-02T00:00:00Z', condition_key: 'C2', actual: 20, predicted: 22, interval_lower: 15, interval_upper: 21, refused: false, ood_status: 'OUT_OF_DOMAIN', expected_ood: true, rule_violation: false, missing_feature_count: 0 },
    { record_id: 'r3', batch_id: 'b3', observed_at: '2026-01-03T00:00:00Z', condition_key: 'C1', actual: 30, predicted: null, refused: true, ood_status: 'NEAR_BOUNDARY', expected_ood: true, rule_violation: true, missing_feature_count: 2 },
    { record_id: 'r4', batch_id: 'b4', observed_at: '2026-01-04T00:00:00Z', condition_key: 'C3', actual: 40, predicted: 42, interval_lower: 35, interval_upper: 45, refused: false, ood_status: 'OUT_OF_DOMAIN', expected_ood: true, rule_violation: true, missing_feature_count: 1, is_extreme: true },
  ];

  let result;
  check('001 时间/批次/工况/极端留出按 batch 分组且互不串组', () => {
    result = service.evaluate({
      target_name: 'quality', data_origin: 'SYNTHETIC', records,
      time_holdout_batch_count: 1,
      batch_holdout_batch_count: 1,
      condition_holdout_keys: ['C2'],
    });
    assert.deepStrictEqual(result.split_batch_ids.TIME_HOLDOUT, ['b4']);
    assert.deepStrictEqual(result.split_batch_ids.BATCH_HOLDOUT, ['b3']);
    assert.deepStrictEqual(result.split_batch_ids.CONDITION_HOLDOUT, ['b2']);
    assert.deepStrictEqual(result.split_batch_ids.TRAINING_BASELINE, ['b1']);
    const all = Object.values(result.split_batch_ids).flat();
    assert.strictEqual(new Set(all).size, 4);
  });

  check('002 MAE/RMSE/覆盖率按非拒答预测独立计算', () => {
    assert.strictEqual(result.split_metrics.TRAINING_BASELINE.mae, 1);
    assert.strictEqual(result.split_metrics.TRAINING_BASELINE.rmse, 1);
    assert.strictEqual(result.split_metrics.TRAINING_BASELINE.interval_coverage, 1);
    assert.strictEqual(result.split_metrics.BATCH_HOLDOUT.refused_count, 1);
    assert.strictEqual(result.split_metrics.BATCH_HOLDOUT.predicted_count, 0);
    assert.strictEqual(result.split_metrics.BATCH_HOLDOUT.refusal_rate, 1);
  });

  check('003 OOD/规则命中/缺失率/拒答均进入分层指标', () => {
    const condition = result.split_metrics.CONDITION_HOLDOUT;
    assert.strictEqual(condition.ood_expected_count, 1);
    assert.strictEqual(condition.ood_true_positive_count, 1);
    assert.strictEqual(condition.ood_recall, 1);
    assert.strictEqual(condition.missing_rate, 0);
    assert.strictEqual(result.split_metrics.BATCH_HOLDOUT.rule_hit_rate, 1);
    assert.strictEqual(result.split_metrics.TIME_HOLDOUT.missing_rate, 1);
  });

  check('004 合成数据只返回 NO_FIELD_CONCLUSION，不宣称现场准确率', () => {
    assert.strictEqual(result.claim_status, 'NO_FIELD_CONCLUSION');
    assert(result.claim_block_reasons.includes('DATA_ORIGIN_NOT_REAL_PRODUCTION'));
    assert(result.claim_block_reasons.includes('NO_INDEPENDENT_SIGNOFF'));
  });

  check('005 同一 batch/记录重复或区间反转阻断', () => {
    assert.throws(() => service.evaluate({ target_name: 'quality', data_origin: 'SYNTHETIC', records: [{ ...records[0], record_id: 'r1' }, { ...records[0], record_id: 'r1' }] }), /RECORD_DUPLICATE/);
    assert.throws(() => service.evaluate({ target_name: 'quality', data_origin: 'SYNTHETIC', records: [{ ...records[0], interval_lower: 12, interval_upper: 8 }] }), /INTERVAL_ORDER_INVALID/);
  });

  check('006 重排记录仍保持确定性结果哈希', () => {
    const reversed = service.evaluate({
      target_name: 'quality', data_origin: 'SYNTHETIC', records: records.slice().reverse(),
      time_holdout_batch_count: 1, batch_holdout_batch_count: 1, condition_holdout_keys: ['C2'],
    });
    assert.strictEqual(result.content_sha256, reversed.content_sha256);
  });

  log(`总计 ${passed}/6`);
  if (passed !== 6) app.exit(1);
  app.quit();
}).catch((error) => {
  console.error('[v62-v3-accuracy] fatal', error);
  app.exit(1);
  app.quit();
});
