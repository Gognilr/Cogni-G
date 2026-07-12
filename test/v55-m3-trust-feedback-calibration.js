/* V5.5 M3：TrustScore 执行反馈分箱事实报告（纯函数，无数据库/Electron依赖）。 */
const assert = require('assert');
const path = require('path');
const { buildTrustScoreCalibrationReport } = require(path.join(
  __dirname, '..', 'dist', 'services', 'trust-score-calibration-service'
));

const rows = [
  {
    task_id: 1,
    prediction_json: JSON.stringify({ trust_score: 0.10, predictions: [{ field_code: 'y', q10: 8, q90: 12 }] }),
    actual_values_json: JSON.stringify({ y: 10 }),
    adopted: 1,
  },
  {
    task_id: 2,
    prediction_json: JSON.stringify({ trust_score: 0.90, predictions: [{ field_code: 'y', q10: 8, q90: 12 }] }),
    actual_values_json: JSON.stringify({ y: 15 }),
    adopted: 0,
  },
  {
    task_id: 3,
    prediction_json: JSON.stringify({ trust_score: 0.90, predictions: [{ field_code: 'y', conf_lo: 8, conf_hi: 12 }] }),
    actual_values_json: JSON.stringify({ y: 11 }),
    adopted: null,
  },
  {
    task_id: 4,
    prediction_json: JSON.stringify({ confidence_score: 0.99, predictions: [{ field_code: 'y', q10: 8, q90: 12 }] }),
    actual_values_json: JSON.stringify({ y: 10 }),
    adopted: 1,
  },
];

const report = buildTrustScoreCalibrationReport(rows);
assert.strictEqual(report.available, true);
assert.strictEqual(report.is_probability_calibration, false, 'TrustScore 不得被伪装为概率校准');
assert.strictEqual(report.scored_task_count, 3, '无 trust_score 的旧记录不得混入 confidence_score');
assert.strictEqual(report.outcome_task_count, 3, 'q10/q90 与 conf_lo/conf_hi 均可作为存档区间事实');
assert.strictEqual(report.adoption_task_count, 2);
assert.strictEqual(report.bins[0].strict_interval_hit_rate, 1);
assert.strictEqual(report.bins[0].adoption_rate, 1);
assert.strictEqual(report.bins[4].strict_interval_hit_rate, 0.5);
assert.strictEqual(report.bins[4].adoption_rate, 0);
assert.strictEqual(report.adequate_sample_size, false, '小样本报告必须明确未达推荐样本量');

const unavailable = buildTrustScoreCalibrationReport([{ task_id: 9, prediction_json: '{}', actual_values_json: null, adopted: null }]);
assert.strictEqual(unavailable.available, false);
assert(unavailable.reason, '缺少可审计 TrustScore 时必须给出 unavailable 原因');
console.log('V5.5 M3 trust feedback calibration tests passed');
