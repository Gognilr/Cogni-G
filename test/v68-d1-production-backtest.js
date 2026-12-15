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

check('无效冻结值不能出现总体阻断却单目标通过', () => {
  for (const bad of [null,undefined,NaN,Infinity,-0.1,0,1.2,'0.8',true]) {
    const result = assessProductionBacktest(makeMetrics(), ['quality'], bad);
    assert.strictEqual(result.passed,false);
    assert.strictEqual(result.targets.quality.passed,false);
    assert.ok(result.targets.quality.missing.some(reason=>reason.includes('冻结')));
  }
  for (const row of [{skill_score:1.01},{previous_value_baseline:{available:true,skill_score:1.01}}]) {
    assert.strictEqual(assessProductionBacktest(makeMetrics({status:row}),['quality'],0.94).passed,false);
  }
  assert.strictEqual(assessProductionBacktest(makeMetrics(),['quality'],0.94).passed,true);
});

check('预登记与训练清单须一一对应，错误声明不能冒充单目标通过', () => {
  const valid = ['quality'];
  for (const bad of [null,undefined,{},[],[null],[''],['quality',''],[' quality'],['quality','quality'],
      ['quality',null],['quality',false],['quality',1],['quality','yield'],['yield']]) {
    const train = assessProductionBacktest(makeMetrics(),bad,0.9,{registeredTargets:valid});
    const pre = assessProductionBacktest(makeMetrics(),valid,0.9,{registeredTargets:bad});
    assert.strictEqual(train.passed,false);
    assert.strictEqual(pre.passed,false);
    assert.strictEqual(pre.targets.quality.passed,false);
  }
  const metrics = makeMetrics();
  metrics.version.target_count = 2;
  assert.strictEqual(assessProductionBacktest(metrics,valid,0.9).passed,false);
  metrics.version.target_count = 1;
  metrics.status.hidden = {...metrics.status.quality};
  assert.strictEqual(assessProductionBacktest(metrics,valid,0.9).passed,false);
  delete metrics.status.hidden;
  metrics.version.interval_calibration.hidden = {...metrics.version.interval_calibration.quality};
  assert.strictEqual(assessProductionBacktest(metrics,valid,0.9).passed,false);
});

check('两目标顺序无关；不能用聚合数、另一目标或另一种切分填补失败项', () => {
  const metrics = makeMetrics();
  metrics.status.yield = {...metrics.status.quality};
  metrics.version.target_count = 2;
  metrics.version.interval_calibration.yield = {...metrics.version.interval_calibration.quality};
  metrics.version.empirical_coverage = 1;
  const assess = () => assessProductionBacktest(metrics,['yield','quality'],0.90,
    {registeredTargets:['quality','yield']});
  assert.strictEqual(assess().passed,true);
  for (const bad of [{empirical_coverage:0.89},{status:'unavailable'},{empirical_coverage:null},
      {split_mode:'time_rolling'},{split_mode:'group_batch'},undefined]) {
    if (bad) metrics.version.interval_calibration.yield = {...metrics.version.interval_calibration.quality,...bad};
    else delete metrics.version.interval_calibration.yield;
    const result = assess();
    assert.strictEqual(result.passed,false);
    assert.strictEqual(result.targets.quality.passed,true);
    assert.strictEqual(result.targets.yield.passed,false);
  }
  delete metrics.status.yield;
  assert.strictEqual(assess().passed,false);
  for (const name of ['model-qualification-service','ml-model-eligibility','model-card-service','ml-engine-orchestrator']) {
    const source = fs.readFileSync(path.join(root,'src','services',name+'.ts'),'utf8');
    assert.match(source,/assessProductionBacktest\([^;]+registeredTargets:/,name);
  }
});
check('显式校准、计数或基线冲突不能借用另一目标的高分', () => {
  const metrics = makeMetrics();
  const quality = metrics.status.quality;
  quality.baseline = {kind:'train_mean'};
  quality.previous_value_baseline.forecast_horizon = 'one_step_ahead';
  const interval = metrics.version.interval_calibration.quality;
  Object.assign(interval,{calibrated:true,calibration_n:40,evaluation_n:50});
  const assess = () => assessProductionBacktest(metrics,['quality','yield'],0.9,
    {registeredTargets:['yield','quality']});
  metrics.status.yield = {...quality};
  metrics.version.interval_calibration.yield = {...interval};
  assert.strictEqual(assess().passed,true);
  const wrong = [
    ['baseline',{kind:'previous_observed_value'},'train_mean_skill_score'],
    ['previous_value_baseline',{...quality.previous_value_baseline,kind:'train_mean'},'previous_value_skill_score'],
    ['previous_value_baseline',{...quality.previous_value_baseline,forecast_horizon:'two_steps'},'previous_value_skill_score'],
  ];
  for (const [field,value,score] of wrong) {
    metrics.status.yield = {...quality,[field]:value};
    const result = assess();
    assert.strictEqual(result.passed,false);
    assert.strictEqual(result.targets.quality.passed,true);
    assert.strictEqual(result.targets.yield.passed,false);
    assert.strictEqual(result.targets.yield[score],null);
  }
  metrics.status.yield = {...quality};
  for (const field of ['calibrated','calibration_n','evaluation_n']) {
    for (const bad of field==='calibrated'?[false,'true',1,null]:[0,-1,0.9,'20',null,Number.MAX_SAFE_INTEGER+1]) {
      metrics.version.interval_calibration.yield = {...interval,[field]:bad};
      const result = assess();
      assert.strictEqual(result.passed,false);
      assert.strictEqual(result.targets.quality.passed,true);
      assert.strictEqual(result.targets.yield.passed,false);
      assert.strictEqual(result.targets.yield.interval_coverage,null);
    }
  }
});
assert.strictEqual(passed,11);
console.log('v68-d1-production-backtest: '+passed+'/11 passed');
console.log('PASS Q209 TARGET SCOPE AND THRESHOLD');
