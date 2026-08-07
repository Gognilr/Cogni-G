'use strict';
/*
 * V6.0 J5 — economic golden replay regression.
 *
 * The golden is deliberately a complete Rule-15 minimum account: raw material,
 * energy and product.  It proves both the live recalculation contract and that
 * an already sealed snapshot remains an independently checkable historical
 * basis after the price book changes.  No business data is modified outside the
 * disposable test database.
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

function projection(result) {
  const line = (x) => ({ item_code: x.item_code, qty: x.qty, unit: x.unit, unit_price: x.unit_price, cost: x.cost });
  return {
    status: result.status,
    currency: result.currency,
    raw_cost: result.raw_cost,
    energy_cost: result.energy_cost,
    product_revenue: result.product_revenue,
    gross_margin: result.gross_margin,
    raw_lines: result.raw_lines.map(line),
    energy_lines: result.energy_lines.map(line),
    product_lines: result.product_lines.map(line),
  };
}

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-j5-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'j5.db'));
    const db = database.getDatabase();
    const now = '2026-07-26T00:00:00.000Z';
    const suffix = 'j5_golden';

    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,target_summary,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('J5-GOLDEN', 'J5 Golden', 'current_optimization', 'review_completed', 'J5', 'golden replay', now, now).lastInsertRowid);
    const rawId = Number(db.prepare('INSERT INTO task_raw_materials (task_id,material_type_code,material_type_name) VALUES (?,?,?)')
      .run(taskId, suffix + '_raw_material', 'J5 raw material').lastInsertRowid);
    db.prepare('INSERT INTO task_raw_material_metric_values (task_id,task_raw_material_id,field_code,field_name,value_number,unit) VALUES (?,?,?,?,?,?)')
      .run(taskId, rawId, suffix + '_raw_qty', 'J5 raw quantity', 3, 't');
    db.prepare('INSERT INTO task_product_result_values (task_id,field_code,field_name,actual_value_number,unit) VALUES (?,?,?,?,?)')
      .run(taskId, suffix + '_product_qty', 'J5 product quantity', 2, 't');
    const areaId = db.prepare('INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,?,?,?)')
      .run(taskId, suffix + '_area', 'J5 area', 0).lastInsertRowid;
    const stageId = db.prepare('INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,?)')
      .run(taskId, areaId, suffix + '_stage', 'J5 stage', 0).lastInsertRowid;
    const unitId = db.prepare('INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,?,?)')
      .run(taskId, stageId, suffix + '_unit', 'J5 unit', 'reactor', 0).lastInsertRowid;
    db.prepare('INSERT OR REPLACE INTO field_dictionary (field_code,field_name,field_category,unit,updated_at) VALUES (?,?,?,?,?)')
      .run(suffix + '_energy_qty', 'J5 energy quantity', 'process', 'kWh', now);
    db.prepare('INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value) VALUES (?,?,?,?,?,?)')
      .run(taskId, stageId, unitId, suffix + '_energy_qty', 'J5 energy quantity', 400);

    db.prepare('INSERT INTO econ_items (item_code,item_type,name,default_unit) VALUES (?,?,?,?),(?,?,?,?),(?,?,?,?)').run(
      suffix + '_raw', 'raw', 'J5 raw', 't', suffix + '_energy', 'energy', 'J5 energy', 'kWh', suffix + '_product', 'product', 'J5 product', 't'
    );
    db.prepare(`INSERT INTO econ_field_links (field_code,item_code,link_role,measurement_role,pricing_eligibility,required_for_formal_calc)
      VALUES (?,?,?,?,?,?),(?,?,?,?,?,?),(?,?,?,?,?,?)`).run(
      suffix + '_raw_qty', suffix + '_raw', 'consume', 'quantity', 'direct', 1,
      suffix + '_energy_qty', suffix + '_energy', 'consume', 'quantity', 'direct', 1,
      suffix + '_product_qty', suffix + '_product', 'output', 'quantity', 'direct', 1,
    );
    const bookId = Number(db.prepare('INSERT INTO econ_price_books (name,currency,is_active) VALUES (?,?,1)').run('J5 Golden', 'CNY').lastInsertRowid);
    db.prepare('INSERT INTO econ_prices (book_id,item_code,unit_price,unit) VALUES (?,?,?,?),(?,?,?,?),(?,?,?,?)').run(
      bookId, suffix + '_raw', 2000, 't', bookId, suffix + '_energy', 0.5, 'kWh', bookId, suffix + '_product', 7000, 't'
    );

    const { economicCalcService } = require(path.join(root, 'dist', 'services', 'economic-calc-service'));
    const expected = {
      status: 'complete', currency: 'CNY', raw_cost: 6000, energy_cost: 200, product_revenue: 14000, gross_margin: 7800,
      raw_lines: [{ item_code: suffix + '_raw', qty: 3, unit: 't', unit_price: 2000, cost: 6000 }],
      energy_lines: [{ item_code: suffix + '_energy', qty: 400, unit: 'kWh', unit_price: 0.5, cost: 200 }],
      product_lines: [{ item_code: suffix + '_product', qty: 2, unit: 't', unit_price: 7000, cost: 14000 }],
    };

    // Golden replay: re-run exactly the immutable fixture inputs, then compare
    // the semantically relevant result instead of volatile warning/timestamp data.
    assert.deepStrictEqual(projection(economicCalcService.calcForTask(taskId, bookId)), expected, 'live replay must equal the J5 golden');
    const snap = economicCalcService.snapshot(taskId, bookId);
    const row = db.prepare('SELECT raw_cost,energy_cost,product_revenue,gross_margin,breakdown_json,sha256 FROM econ_calc_snapshots WHERE id=?').get(snap.id);
    // O-6 收口：封签改走 semanticHashRef（域分隔 + 版本标记），载荷仍是落库的 breakdown_json
    // 字节本身。这里用同一入口独立复算，仍然是"改了正文封签就对不上"的验证。
    const { semanticHashRef } = require(path.join(root, 'dist', 'shared', 'contracts', 'canonical-hash'));
    assert.strictEqual(semanticHashRef('econ.calc-snapshot', row.breakdown_json), row.sha256, 'sealed snapshot hash must verify');
    const replayedSnapshot = projection(JSON.parse(row.breakdown_json));
    assert.deepStrictEqual(replayedSnapshot, expected, 'snapshot payload must replay to the same golden result');
    assert.deepStrictEqual({ raw_cost: row.raw_cost, energy_cost: row.energy_cost, product_revenue: row.product_revenue, gross_margin: row.gross_margin },
      { raw_cost: expected.raw_cost, energy_cost: expected.energy_cost, product_revenue: expected.product_revenue, gross_margin: expected.gross_margin },
      'snapshot summary columns must agree with replay payload');
    // 篡改断言必须与封签走同一算法，否则拿裸 sha256 比语义引用——不篡改也恒不相等，
    // 这条断言就变成了永远通过的摆设。
    assert.notStrictEqual(semanticHashRef('econ.calc-snapshot', row.breakdown_json + 'tampered'), row.sha256, 'tampered payload must fail its seal');

    // Repricing changes a live run, never the sealed historical replay.
    db.prepare('UPDATE econ_prices SET unit_price=? WHERE book_id=? AND item_code=?').run(2100, bookId, suffix + '_raw');
    const repriced = projection(economicCalcService.calcForTask(taskId, bookId));
    assert.strictEqual(repriced.raw_cost, 6300, 'live repricing must be observable');
    assert.strictEqual(repriced.gross_margin, 7500, 'live repricing must change margin');
    assert.deepStrictEqual(projection(JSON.parse(row.breakdown_json)), expected, 'sealed snapshot replay must remain historical after repricing');
    console.log('V6.0 J5 economic golden replay regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
