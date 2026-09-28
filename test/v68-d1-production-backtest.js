'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const helperPath = path.join(root, 'dist', 'services', 'ml-production-backtest.js');
assert.ok(fs.existsSync(helperPath), 'build the project before running D1 backtest regression');
const { assessProductionBacktest } = require(helperPath);

const makeMetrics = (overrides = {}) => ({
  status: {
    quality: {
      validation_mode: 'time_rolling_batch',
      validation_available: true,
      skill_score: 0.18,
      previous_value_baseline: { kind: 'previous_observed_value', available: true, skill_score: 0.09 },
      ...overrides.status,
    },
  },
  version: {
    interval_calibration: {
      quality: { status: 'available', split_mode: 'time_rolling_batch', empirical_coverage: 0.94 },
      ...overrides.interval,
    },
  },
});

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`D1 ${passed} PASS ${name}`); }

check('时间/批次隔离、双基准胜出且覆盖率达冻结下限时通过', () => {
  const result = assessProductionBacktest(makeMetrics(), ['quality'], 0.9);
  assert.strictEqual(result.passed, true);
  assert.strictEqual(result.targets.quality.train_mean_skill_score, 0.18);
  assert.strictEqual(result.targets.quality.previous_value_skill_score, 0.09);
  assert.strictEqual(result.targets.quality.interval_coverage, 0.94);
});

check('随机 K 折即使分数很高也不能作为生产回测', () => {
  const result = assessProductionBacktest(makeMetrics({ status: { validation_mode: 'random_kfold' } }), ['quality'], 0.9);
  assert.strictEqual(result.passed, false);
  assert.ok(result.targets.quality.missing.some(reason => /时间滚动/.test(reason)));
});

check('时间回测输给历史均值时阻断', () => {
  const result = assessProductionBacktest(makeMetrics({ status: { skill_score: -0.01 } }), ['quality'], 0.9);
  assert.strictEqual(result.passed, false);
  assert.ok(result.targets.quality.missing.some(reason => /历史均值/.test(reason)));
});

check('时间回测输给上一实测值时阻断', () => {
  const result = assessProductionBacktest(makeMetrics({ status: { previous_value_baseline: { available: true, skill_score: 0 } } }), ['quality'], 0.9);
  assert.strictEqual(result.passed, false);
  assert.ok(result.targets.quality.missing.some(reason => /上一实测值/.test(reason)));
});

check('区间覆盖率低于预先冻结下限时阻断', () => {
  const result = assessProductionBacktest(makeMetrics({ interval: { quality: { status: 'available', split_mode: 'time_rolling_batch', empirical_coverage: 0.82 } } }), ['quality'], 0.9);
  assert.strictEqual(result.passed, false);
  assert.ok(result.targets.quality.missing.some(reason => /区间覆盖率未达到/.test(reason)));
});

check('缺负责人阈值、缺区间证据或目标字段时均阻断且不填默认数', () => {
  assert.strictEqual(assessProductionBacktest(makeMetrics(), ['quality'], null).passed, false);
  assert.strictEqual(assessProductionBacktest(makeMetrics({ interval: { quality: {} } }), ['quality'], 0.9).passed, false);
  const empty = assessProductionBacktest(makeMetrics(), [], 0.9);
  assert.strictEqual(empty.passed, false);
  assert.ok(empty.missing.some(reason => /未声明预测目标/.test(reason)));
});

check('资格服务、生产模型选择与模型卡共用回测判据，随机验证不能绕过', () => {
  const qualification = fs.readFileSync(path.join(root, 'src', 'services', 'model-qualification-service.ts'), 'utf8');
  const eligibility = fs.readFileSync(path.join(root, 'src', 'services', 'ml-model-eligibility.ts'), 'utf8');
  const card = fs.readFileSync(path.join(root, 'src', 'services', 'model-card-service.ts'), 'utf8');
  const renderer = [path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js')].concat(fs.readdirSync(path.join(root, 'src', 'renderer', 'pages', 'ml-monitor')).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(root, 'src', 'renderer', 'pages', 'ml-monitor', f))).map((p) => fs.readFileSync(p, 'utf8')).join('\n') /* Z1 ㊿：门槛表单已搬到 ml-monitor/readiness-thresholds.js */;
  assert.ok(qualification.includes('assessProductionBacktest') && qualification.includes('isProductionMode(db)'));
  assert.ok(eligibility.includes('ML_PRODUCTION_BACKTEST_INCOMPLETE') && eligibility.includes('assessProductionBacktest'));
  assert.ok(card.includes('d1_production_backtest') && card.includes('assessProductionBacktest'));
  assert.ok(renderer.includes('mlShowModelCard') && renderer.includes('previous_value_skill_score'));
  assert.ok(renderer.includes('min_interval_coverage') && renderer.includes('留空时模型不能取得生产资格'));
});

console.log(`v68-d1-production-backtest: ${passed}/7 passed`);
