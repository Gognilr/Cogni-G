'use strict';
/* V6.0 J4 / TC-ECON-004：最高采购价反推必须只依赖真实、量纲有效的核算行，重复结果一致。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-j4-')); let database;
  try {
    app.setPath('userData', dir); database = require(path.join(root, 'dist', 'main', 'database')); database.initDatabase(path.join(dir, 'j4.db'));
    const db = database.getDatabase(); const now = '2026-07-26T00:00:00.000Z';
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,task_status,creator_name,target_summary,created_at,updated_at) VALUES ('J4-T','J4','current_optimization','review_completed','J4','J4',?,?)`).run(now, now).lastInsertRowid);
    const rawId = Number(db.prepare(`INSERT INTO task_raw_materials (task_id,material_type_code,material_type_name) VALUES (?,?,?)`).run(taskId, 'raw', 'Raw').lastInsertRowid);
    db.prepare(`INSERT INTO task_raw_material_metric_values (task_id,task_raw_material_id,field_code,field_name,value_number,unit) VALUES (?,?,?,?,?,?)`).run(taskId, rawId, 'j4_raw_a', 'Raw A', 10, 't');
    db.prepare(`INSERT INTO task_raw_material_metric_values (task_id,task_raw_material_id,field_code,field_name,value_number,unit) VALUES (?,?,?,?,?,?)`).run(taskId, rawId, 'j4_raw_b', 'Raw B', 5, 't');
    db.prepare(`INSERT INTO task_product_result_values (task_id,field_code,field_name,actual_value_number,unit) VALUES (?,?,?,?,?)`).run(taskId, 'j4_product', 'Product', 10, 't');
    const areaId = Number(db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,?,?,?)`).run(taskId, 'A1', 'A1', 1).lastInsertRowid);
    const stageId = Number(db.prepare(`INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,?)`).run(taskId, areaId, 'S1', 'S1', 1).lastInsertRowid);
    const unitId = Number(db.prepare(`INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,?,?)`).run(taskId, stageId, 'U1', 'U1', 'unit', 1).lastInsertRowid);
    db.prepare(`INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit) VALUES (?,?,?,?,?,?,?)`).run(taskId, stageId, unitId, 'j4_energy', 'Energy', 100, 'kWh');
    const fd = db.prepare(`INSERT INTO field_dictionary (field_code,field_name,field_category,unit,updated_at) VALUES (?,?,?,?,datetime('now'))`);
    fd.run('j4_raw_a', 'Raw A', 'raw_material', 't'); fd.run('j4_raw_b', 'Raw B', 'raw_material', 't'); fd.run('j4_energy', 'Energy', 'process', 'kWh'); fd.run('j4_product', 'Product', 'product', 't');
    db.prepare(`INSERT INTO econ_items (item_code,item_type,name,default_unit) VALUES ('j4-raw-a','raw','Raw A','t'),('j4-raw-b','raw','Raw B','t'),('j4-energy','energy','Energy','kWh'),('j4-product','product','Product','t')`).run();
    db.prepare(`INSERT INTO econ_field_links (field_code,item_code,link_role,measurement_role,pricing_eligibility,required_for_formal_calc) VALUES ('j4_raw_a','j4-raw-a','consume','quantity','direct',1),('j4_raw_b','j4-raw-b','consume','quantity','direct',1),('j4_energy','j4-energy','consume','quantity','direct',1),('j4_product','j4-product','output','quantity','direct',1)`).run();
    const bookId = Number(db.prepare(`INSERT INTO econ_price_books (name,currency,is_active) VALUES ('J4','CNY',1)`).run().lastInsertRowid);
    db.prepare(`INSERT INTO econ_prices (book_id,item_code,unit_price,unit) VALUES (?,?,?,?),(?,?,?,?),(?,?,?,?),(?,?,?,?)`).run(bookId,'j4-raw-a',100,'t',bookId,'j4-raw-b',50,'t',bookId,'j4-energy',2,'kWh',bookId,'j4-product',200,'t');
    const { breakEvenPurchasePriceService: svc } = require(path.join(root, 'dist', 'services', 'break-even-purchase-price-service'));
    const input = { task_id: taskId, raw_item_code: 'j4-raw-a', target_margin_rate: 0, price_book_id: bookId };
    const first = svc.evaluate(input); const second = svc.evaluate(input);
    assert.strictEqual(first.state, 'CALCULATED'); assert.deepStrictEqual(second, first, 'TC-ECON-004：固定输入重复计算必须完全一致');
    assert.strictEqual(first.max_unit_price, 155, '盈亏平衡 = (2000 - 250 - 200) / 10');
    const target = svc.evaluate({ ...input, target_margin_rate: 0.2 });
    assert.strictEqual(target.max_unit_price, 115, '20% 目标利润率 = (2000 - 400 - 250 - 200) / 10');
    db.prepare(`DELETE FROM econ_prices WHERE book_id=? AND item_code='j4-energy'`).run(bookId);
    const insufficient = svc.evaluate(input);
    assert.strictEqual(insufficient.state, 'INPUT_INSUFFICIENT'); assert.strictEqual(insufficient.max_unit_price, null);
    assert(insufficient.declarations.some(x => x.code === 'price:j4-energy'), '缺价必须显式声明，不得按零伪造采购上限');
    const page = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-economics-center.js'), 'utf8'); const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    assert.match(page, /breakEvenPurchasePrice/); assert.match(preload, /breakEvenPurchasePrice/);
    console.log('V6.0 J4 break-even purchase price regression passed');
  } finally { try { database && database.closeDatabase(); } catch (_) {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} app.quit(); }
}).catch(e => { console.error(e); app.exit(1); });
