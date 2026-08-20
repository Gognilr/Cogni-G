'use strict';

// TC65-R40-ECON-QUANTITY：针状焦经济演示必须用真实数量字段计价。
// 反例判据：六条演示绑定不得再指向温度/密度/热值等强度或质量指标；三张任务值表
// 必须分别从 actual_value / value_number / actual_value_number 读取数量事实。
// 只使用隔离临时库，不触碰活动库。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r40-'));
app.setPath('userData', tempDir);

const LINK_EXPECTATIONS = {
  rm_fcc_slurry_feed_qty: ['demo_fcc_slurry', 'consume'],
  rm_fuel_gas_consumption_qty: ['demo_fuel_gas', 'consume'],
  util_grid_electricity_qty: ['demo_grid_electricity', 'consume'],
  util_steam_consumption_qty: ['demo_steam', 'consume'],
  prod_needle_coke_output_qty: ['demo_needle_coke', 'output'],
  prod_light_hc_output_qty: ['demo_light_hc', 'output'],
};

async function main() {
  await app.whenReady();
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const dbPath = path.join(tempDir, 'chemical-decision.db');
  database.initDatabase(dbPath);
  const db = database.getDatabase();

  const seeds = require(path.join(root, 'dist', 'main', 'db-seeds-demo'));
  seeds.seedNeedleCokeEconomicDemo(db);
  seeds.seedNeedleCokeOperationalDemo(db);

  const fieldRows = db.prepare(`SELECT field_code, unit, pack_id
    FROM field_dictionary WHERE field_code IN (${Object.keys(LINK_EXPECTATIONS).map(() => '?').join(',')})
    ORDER BY field_code`).all(...Object.keys(LINK_EXPECTATIONS));
  assert.strictEqual(fieldRows.length, 6, `数量字段未完整落入 field_dictionary：${JSON.stringify(fieldRows)}`);
  assert.ok(fieldRows.every(row => row.pack_id === 'builtin-needle-coke-demo'),
    `数量字段缺少演示包边界：${JSON.stringify(fieldRows)}`);

  const links = db.prepare(`SELECT field_code, item_code, link_role,
      measurement_role, pricing_eligibility, pack_id
    FROM econ_field_links
    WHERE field_code IN (${Object.keys(LINK_EXPECTATIONS).map(() => '?').join(',')})
    ORDER BY field_code`).all(...Object.keys(LINK_EXPECTATIONS));
  assert.strictEqual(links.length, 6, `经济绑定未完整落入：${JSON.stringify(links)}`);
  for (const row of links) {
    const expected = LINK_EXPECTATIONS[row.field_code];
    assert.deepStrictEqual([row.item_code, row.link_role], expected, `绑定角色错误：${JSON.stringify(row)}`);
    assert.strictEqual(row.measurement_role, 'quantity', `数量绑定 measurement_role 错误：${JSON.stringify(row)}`);
    assert.strictEqual(row.pricing_eligibility, 'direct', `数量绑定 pricing_eligibility 错误：${JSON.stringify(row)}`);
    assert.strictEqual(row.pack_id, 'builtin-needle-coke-demo', `数量绑定缺少演示包边界：${JSON.stringify(row)}`);
  }

  const task = db.prepare('SELECT id FROM analysis_tasks WHERE task_code=?').get('DEMO-NC-GOLDEN-001');
  assert.ok(task, '没有找到针状焦黄金演示任务，夹具失效');
  const book = db.prepare('SELECT id FROM econ_price_books WHERE name=?').get('针状焦演示账套（虚构）');
  assert.ok(book, '没有找到针状焦演示账套，夹具失效');

  const processValues = db.prepare(`SELECT field_code, actual_value AS value, unit
    FROM task_process_metric_values WHERE task_id=? AND field_code IN (?,?) ORDER BY field_code`)
    .all(task.id, 'util_grid_electricity_qty', 'util_steam_consumption_qty');
  assert.strictEqual(processValues.length, 2, `过程数量事实未写入 actual_value：${JSON.stringify(processValues)}`);

  const rawValues = db.prepare(`SELECT field_code, value_number AS value, unit
    FROM task_raw_material_metric_values WHERE task_id=? AND field_code IN (?,?) ORDER BY field_code`)
    .all(task.id, 'rm_fcc_slurry_feed_qty', 'rm_fuel_gas_consumption_qty');
  assert.strictEqual(rawValues.length, 2, `原料数量事实未写入 value_number：${JSON.stringify(rawValues)}`);

  const productValues = db.prepare(`SELECT field_code, actual_value_number AS value, unit
    FROM task_product_result_values WHERE task_id=? AND field_code IN (?,?) ORDER BY field_code`)
    .all(task.id, 'prod_needle_coke_output_qty', 'prod_light_hc_output_qty');
  assert.strictEqual(productValues.length, 2, `产品数量事实未写入 actual_value_number：${JSON.stringify(productValues)}`);
  assert.ok([...processValues, ...rawValues, ...productValues].every(row => Number.isFinite(Number(row.value)) && Number(row.value) > 0),
    '数量事实必须是正的有限数值');

  const { EconomicCalcService } = require(path.join(root, 'dist', 'services', 'economic-calc-service'));
  const calc = new EconomicCalcService().calcForTask(task.id, book.id);
  const quantityCodes = Object.keys(LINK_EXPECTATIONS);
  const badBlocked = (calc.blocked_lines || []).filter(line => quantityCodes.includes(line.field_code));
  assert.strictEqual(badBlocked.length, 0, `六条数量绑定仍被经济门阻断：${JSON.stringify(badBlocked)}`);
  assert.ok(calc.raw_cost > 0 && calc.raw_cost < 100000000, `raw_cost 不合理：${calc.raw_cost}`);
  assert.ok(calc.energy_cost > 0 && calc.energy_cost < 5000000, `energy_cost 不合理：${calc.energy_cost}`);
  assert.ok(calc.product_revenue > 0 && calc.product_revenue < 300000000, `product_revenue 不合理：${calc.product_revenue}`);
  assert.ok(Number.isFinite(calc.gross_margin), `gross_margin 不是有限数：${calc.gross_margin}`);
  assert.ok(!(calc.warnings || []).some(w => /非数量字段|NON_QUANTITY_FIELD/.test(String(w))),
    `经济结果仍报告数量绑定为非数量字段：${JSON.stringify(calc.warnings)}`);

  const { DemoDataService } = require(path.join(root, 'dist', 'services', 'demo-data-service'));
  new DemoDataService().clearNeedleCokeDemoData();
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM field_dictionary WHERE pack_id='builtin-needle-coke-demo' AND field_code IN ('rm_fcc_slurry_feed_qty','rm_fuel_gas_consumption_qty','util_grid_electricity_qty','util_steam_consumption_qty','prod_needle_coke_output_qty','prod_light_hc_output_qty')").get().n, 0,
    '清理演示包后数量字段仍残留');
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM econ_field_links WHERE item_code LIKE 'demo_%'").get().n, 0,
    '清理演示包后 demo_* 经济绑定仍残留');
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM analysis_tasks WHERE task_code='DEMO-NC-GOLDEN-001'").get().n, 0,
    '清理演示包后黄金任务仍残留');

  database.closeDatabase();
  app.quit();
  console.log('TC65-R40-ECON-QUANTITY GREEN');
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
