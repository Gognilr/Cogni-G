'use strict';
/* V6.0 J2：三账强制区分、最小科目可复算、缺项显式声明。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-j2-')); let database;
  try {
    app.setPath('userData', dir); database = require(path.join(root, 'dist', 'main', 'database')); database.initDatabase(path.join(dir, 'j2.db'));
    const db = database.getDatabase(); const now = '2026-07-26T00:00:00.000Z';
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,created_at,updated_at) VALUES ('j2-b','J2','process','J2-001','confirmed',?,?)`).run(now, now);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,production_batch_id,created_at,updated_at) VALUES ('J2-T','J2','current_optimization','review_completed','J2','J2','J2','j2-b',?,?)`).run(now, now).lastInsertRowid);
    const rawId = Number(db.prepare(`INSERT INTO task_raw_materials (task_id,material_type_code,material_type_name) VALUES (?,?,?)`).run(taskId, 'raw', '主原料').lastInsertRowid);
    db.prepare(`INSERT INTO task_raw_material_metric_values (task_id,task_raw_material_id,field_code,field_name,value_number,unit) VALUES (?,?,?,?,?,?)`).run(taskId, rawId, 'j2_raw', '主原料量', 10, 't');
    db.prepare(`INSERT INTO task_product_result_values (task_id,field_code,field_name,actual_value_number,unit) VALUES (?,?,?,?,?)`).run(taskId, 'j2_product', '主产品量', 8, 't');
    db.prepare(`INSERT INTO econ_items (item_code,item_type,name,default_unit) VALUES ('raw-item','raw','主原料','t'),('energy-item','energy','主要能耗','kWh'),('product-item','product','主产品','t')`).run();
    db.prepare(`INSERT INTO econ_field_links (field_code,item_code,link_role,measurement_role,pricing_eligibility,required_for_formal_calc) VALUES ('j2_raw','raw-item','consume','quantity','direct',1),('j2_energy','energy-item','consume','quantity','direct',1),('j2_product','product-item','output','quantity','direct',1)`).run();
    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit,standard_field_type) VALUES ('j2_raw','raw','t','mass'),('j2_product','product','t','mass')`).run();
    for (const code of ['j2_raw', 'j2_product']) {
      db.prepare(`INSERT INTO data_lineage_records (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,batch_id,created_at)
        VALUES (?,?,?,?, 'OBSERVED','INTERNAL','VERIFIED','A','j2-b',?)`).run(`j2-lineage-${code}`, 'task_field', String(taskId), code, now);
    }
    const bookId = Number(db.prepare(`INSERT INTO econ_price_books (name,currency,is_active,effective_from) VALUES ('J2','CNY',1,?)`).run(now).lastInsertRowid);
    db.prepare(`INSERT INTO econ_prices (book_id,item_code,unit_price,unit) VALUES (?,?,?,?),(?,?,?,?),(?,?,?,?)`).run(bookId,'raw-item',100,'t',bookId,'energy-item',2,'kWh',bookId,'product-item',300,'t');
    const { batchEconomicAccountingService } = require(path.join(root, 'dist', 'services', 'batch-economic-accounting-service'));
    const actual = batchEconomicAccountingService.create({ task_id: taskId, calculation_type: 'ACTUAL', price_book_id: bookId });
    assert.strictEqual(actual.calculation_type, 'ACTUAL'); assert.strictEqual(actual.batch_id, 'j2-b'); assert(actual.missing_declarations.some(x => /主要能耗/.test(x)), '缺少主要能耗必须显式声明');
    const estimated = batchEconomicAccountingService.create({ task_id: taskId, calculation_type: 'ESTIMATED', price_book_id: bookId });
    assert.strictEqual(estimated.batch_id, 'j2-b', '已绑批次任务的 ESTIMATED 账应保留批次锚点，但账别不得冒充 ACTUAL');
    assert.throws(() => batchEconomicAccountingService.create({ task_id: taskId, calculation_type: 'SCENARIO', price_book_id: bookId }), /至少一个情景覆盖值/);
    const scenario = batchEconomicAccountingService.create({ task_id: taskId, calculation_type: 'SCENARIO', price_book_id: bookId, overrides: { j2_raw: 12 } });
    assert.strictEqual(scenario.calculation_type, 'SCENARIO');
    assert.throws(() => batchEconomicAccountingService.create({ task_id: taskId, calculation_type: 'SCENARIO', price_book_id: bookId, overrides: { typo_unknown: 12 } }), /未绑定或被忽略/);
    assert.throws(() => batchEconomicAccountingService.create({ task_id: taskId, calculation_type: 'SCENARIO', price_book_id: bookId, overrides: { j2_raw: 10 } }), /未改变/);
    const lines = db.prepare('SELECT line_type,status FROM economic_calculation_lines WHERE run_id=? ORDER BY line_type').all(actual.id);
    assert(lines.some(x => x.line_type === 'ENERGY' && x.status === 'DECLARED_MISSING'), '缺项必须作为明细行而非静默归零');
    const anchor = db.prepare('SELECT actual_run_id,estimated_run_id,scenario_run_id FROM batch_economic_results WHERE batch_id=?').get('j2-b');
    assert.deepStrictEqual(anchor, { actual_run_id: actual.id, estimated_run_id: estimated.id, scenario_run_id: scenario.id }, 'J1 批次结果表必须分别锚定三账，不能用同一列覆盖');
    assert.throws(
      () => db.prepare('UPDATE batch_economic_results SET actual_run_id=? WHERE batch_id=?').run(estimated.id, 'j2-b'),
      /run\/batch\/type mismatch/,
      'ESTIMATED run 不得串入 actual_run_id'
    );
    assert.throws(
      () => db.prepare('UPDATE batch_economic_results SET scenario_run_id=? WHERE batch_id=?').run('missing-run', 'j2-b'),
      /run\/batch\/type mismatch/,
      '不存在的运行不得写入批次经济结果'
    );
    const page = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-economics-center.js'), 'utf8'); const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    assert.match(page, /批次三账/); assert.match(page, /createBatchRun/); assert.match(preload, /createBatchRun/);
    console.log('V6.0 J2 batch accounting regression passed');
  } finally { try { database && database.closeDatabase(); } catch (_) {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} app.quit(); }
}).catch(e => { console.error(e); app.exit(1); });
