'use strict';

/* V6.2 O3：稳健多目标与非支配筛选门 TC62-ROBUST。 */
const assert = require('assert');
const { app } = require('electron');
const BetterSqlite3 = require('better-sqlite3');

process.on('uncaughtException', error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});

let RobustOptimizationService;
let EconOptimizerService;
let ROBUST_STRATEGY_CONTRACT;
let STRATEGY_LABELS;
let DECISION_CANDIDATE_ENVELOPE_CONTRACT;
let passed = 0;
const ok = label => { passed += 1; console.log(`  ✓ ${label}`); };

function envelope(id, objectives) {
  return {
    contract: DECISION_CANDIDATE_ENVELOPE_CONTRACT,
    candidate_id: id,
    source: 'DE_STRATEGY',
    snapshot_id: 'o3-snapshot',
    process_code: 'O3-PROCESS',
    model_registry_id: 301,
    feature_schema_sha256: '1'.repeat(64),
    constraint_set_sha256: '2'.repeat(64),
    variables: [{ field_code: 'MV_1', from_value: 10, to_value: 11, unit: 'u', max_step: 2 }],
    predicted_outcomes: { quality: { point: objectives.quality, lower: objectives.quality - 0.02, upper: objectives.quality + 0.02, unit: '%' } },
    ood: 'IN_DOMAIN',
    cvar: 0.1,
    cvar_status: 'CALIBRATED',
    objective_values: objectives,
    random_seed: 99,
  };
}

function candidate(id, values, intervals, extra = {}) {
  return {
    envelope: envelope(id, values),
    admission_status: 'ACCEPTED',
    objective_values: values,
    objective_intervals: intervals,
    uncertainty_score: 0.1,
    safety_margin: 0.8,
    cvar: 0.08,
    cvar_status: 'CALIBRATED',
    ...extra,
  };
}

app.whenReady().then(() => {
  ({ RobustOptimizationService } = require('../dist/services/robust-optimization-service'));
  ({ EconOptimizerService } = require('../dist/services/econ-optimizer-service'));
  ({ ROBUST_STRATEGY_CONTRACT, STRATEGY_LABELS } = require('../dist/shared/contracts/robust-strategy'));
  ({ DECISION_CANDIDATE_ENVELOPE_CONTRACT } = require('../dist/shared/contracts/candidate-admission'));

  const service = new RobustOptimizationService();
  const baseIntervals = {
    quality: { lower: 0.88, upper: 0.92, unit: '%' },
    energy: { lower: 95, upper: 105, unit: 'kWh' },
    cost: { lower: 48, upper: 52, unit: 'CNY' },
  };
  const a = candidate('o3-a', { quality: 0.9, energy: 100, cost: 50 }, baseIntervals, { safety_margin: 0.85 });
  const b = candidate('o3-b', { quality: 0.85, energy: 80, cost: 45 }, {
    quality: { lower: 0.83, upper: 0.87, unit: '%' }, energy: { lower: 75, upper: 85, unit: 'kWh' }, cost: { lower: 43, upper: 47, unit: 'CNY' },
  }, { safety_margin: 0.75, uncertainty_score: 0.2 });
  const c = candidate('o3-c', { quality: 0.8, energy: 70, cost: 40 }, {
    quality: { lower: 0.78, upper: 0.82, unit: '%' }, energy: { lower: 65, upper: 75, unit: 'kWh' }, cost: { lower: 38, upper: 42, unit: 'CNY' },
  }, { safety_margin: 0.65, uncertainty_score: 0.35 });
  const dominated = candidate('o3-dominated', { quality: 0.84, energy: 90, cost: 48 }, {
    quality: { lower: 0.82, upper: 0.86, unit: '%' }, energy: { lower: 85, upper: 95, unit: 'kWh' }, cost: { lower: 46, upper: 50, unit: 'CNY' },
  });

  const result = service.filter({
    candidates: [a, b, c, dominated],
    objective_senses: { quality: 'maximize', energy: 'minimize', cost: 'minimize' },
  });
  assert.strictEqual(result.contract, ROBUST_STRATEGY_CONTRACT);
  assert.strictEqual(result.feasible, true);
  assert.strictEqual(result.retained_count, 3);
  assert(result.rejected.some(item => item.candidate_id === 'o3-dominated' && item.reason_codes.includes('DOMINATED_CANDIDATE')));
  assert.deepStrictEqual(result.strategy_points.map(item => item.label), STRATEGY_LABELS);
  assert.strictEqual(new Set(result.strategy_points.map(item => item.candidate_id)).size, 3);
  ok('TC62-ROBUST-001 使用 worst-case 目标真实筛除 dominated 候选并生成三类唯一策略点');

  const reordered = service.filter({
    candidates: [dominated, c, a, b],
    objective_senses: { cost: 'minimize', quality: 'maximize', energy: 'minimize' },
  });
  assert.strictEqual(reordered.content_sha256, result.content_sha256);
  assert.deepStrictEqual(reordered.strategy_points, result.strategy_points);
  ok('TC62-ROBUST-002 目标/候选重排不改变策略点和 canonical hash');

  const unavailable = service.filter({
    candidates: [candidate('o3-no-risk', { quality: 0.9, energy: 100, cost: 50 }, baseIntervals, { cvar_status: 'UNAVAILABLE', cvar: null })],
    objective_senses: { quality: 'maximize' },
  });
  assert(unavailable.warnings.includes('RISK_UNAVAILABLE'));
  assert.strictEqual(unavailable.strategy_points[0].cvar_status, 'UNAVAILABLE');
  ok('TC62-ROBUST-003 CVaR 不可用显式保留 warning，不以普通分数冒充尾部风险');

  const rejected = service.filter({
    candidates: [candidate('o3-admission-rejected', { quality: 0.9, energy: 100, cost: 50 }, baseIntervals, { admission_status: 'REJECTED' })],
    objective_senses: { quality: 'maximize' },
  });
  assert.strictEqual(rejected.feasible, false);
  assert(rejected.rejected[0].reason_codes.includes('ADMISSION_REJECTED'));
  ok('TC62-ROBUST-004 O2 已拒绝候选不得进入策略点，无可行集如实返回');

  const db = new BetterSqlite3(':memory:');
  try {
    db.exec(`CREATE TABLE field_dictionary(field_code TEXT PRIMARY KEY, process_code TEXT);
      CREATE TABLE field_economics(field_code TEXT PRIMARY KEY, value REAL);
      CREATE TABLE econ_field_links(field_code TEXT, item_code TEXT);
      CREATE TABLE econ_items(item_code TEXT PRIMARY KEY, item_type TEXT);`);
    db.prepare('INSERT INTO field_dictionary VALUES (?,?)').run('o3_a', 'O3-PROCESS');
    db.prepare('INSERT INTO field_dictionary VALUES (?,?)').run('o3_b', 'OTHER-PROCESS');
    db.prepare('INSERT INTO field_economics VALUES (?,?)').run('o3_a', 10);
    db.prepare('INSERT INTO field_economics VALUES (?,?)').run('o3_b', 99);
    db.prepare('INSERT INTO field_economics VALUES (?,?)').run('o3_global', 5);
    const econ = new EconOptimizerService(db);
    const payload = econ.buildEconomicPayload('O3-PROCESS', { targetMetric: 'profit' });
    assert.strictEqual(payload.ok, true);
    assert.strictEqual(payload.payload.econ_coeffs.o3_a, 10);
    assert.strictEqual(payload.payload.econ_coeffs.o3_global, 5);
    assert(!Object.prototype.hasOwnProperty.call(payload.payload.econ_coeffs, 'o3_b'));
    ok('TC62-ROBUST-005 经济系数按 field_dictionary.process_code 隔离，排除其他工艺污染');
  } finally {
    db.close();
  }

  console.log(`\nV6.2 O3 TC62-ROBUST passed: ${passed} assertions`);
  setTimeout(() => app.exit(0), 100);
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
