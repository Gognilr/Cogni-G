'use strict';
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-j3-')); let database;
  try {
    app.setPath('userData', dir); database = require(path.join(root, 'dist', 'main', 'database')); database.initDatabase(path.join(dir, 'j3.db'));
    const db = database.getDatabase(); const now = '2026-07-26T00:00:00.000Z';
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,created_at,updated_at) VALUES ('j3-b','J3','process','J3-001','confirmed',?,?)`).run(now,now);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,production_batch_id,created_at,updated_at) VALUES ('J3-T','J3','current_optimization','review_completed','J3','J3','J3','j3-b',?,?)`).run(now,now).lastInsertRowid);
    const rawId = Number(db.prepare(`INSERT INTO task_raw_materials (task_id,material_type_code,material_type_name) VALUES (?,?,?)`).run(taskId,'raw','raw').lastInsertRowid);
    db.prepare(`INSERT INTO task_raw_material_metric_values (task_id,task_raw_material_id,field_code,field_name,value_number,unit) VALUES (?,?,?,?,?,?)`).run(taskId,rawId,'j3_raw','raw',10,'t');
    db.prepare(`INSERT INTO task_product_result_values (task_id,field_code,field_name,actual_value_number,unit) VALUES (?,?,?,?,?)`).run(taskId,'j3_product','product',8,'t');
    db.prepare(`INSERT INTO econ_items (item_code,item_type,name,default_unit) VALUES ('j3-raw','raw','raw','t'),('j3-product','product','product','t')`).run();
    db.prepare(`INSERT INTO econ_field_links (field_code,item_code,link_role,measurement_role,pricing_eligibility,required_for_formal_calc) VALUES ('j3_raw','j3-raw','consume','quantity','direct',1),('j3_product','j3-product','output','quantity','direct',1)`).run();
    const bookId = Number(db.prepare(`INSERT INTO econ_price_books (name,currency,is_active,effective_from) VALUES ('J3', 'CNY',1,?)`).run(now).lastInsertRowid);
    db.prepare(`INSERT INTO econ_prices (book_id,item_code,unit_price,unit) VALUES (?,?,?,?),(?,?,?,?)`).run(bookId,'j3-raw',100,'t',bookId,'j3-product',300,'t');
    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit) VALUES ('j3_raw','raw','t'),('j3_product','product','t')`).run();
    // 唯一真实血缘：raw 行可下钻，product 刻意无血缘以证明不伪造来源。
    db.prepare(`INSERT INTO data_lineage_records (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,source_system,source_record_id,original_value_json,current_value_json,unit,timestamp,batch_id,version,created_at)
      VALUES ('j3-lineage','task_field',?,'j3_raw','OBSERVED','INTERNAL','VERIFIED','A','LIMS','R-1','{}','10','t',?,'j3-b',1,?)`).run(String(taskId),now,now);
    const { batchEconomicAccountingService } = require(path.join(root, 'dist', 'services', 'batch-economic-accounting-service'));
    const { economicTraceabilityService } = require(path.join(root, 'dist', 'services', 'economic-traceability-service'));
    const { switchMode } = require(path.join(root, 'dist', 'services', 'runtime-mode-service'));
    const run = batchEconomicAccountingService.create({ task_id: taskId, calculation_type: 'ACTUAL', price_book_id: bookId });
    const trace = economicTraceabilityService.getRunTrace(run.id);
    const raw = trace.lines.find(x => x.item_code === 'j3-raw'); const product = trace.lines.find(x => x.item_code === 'j3-product');
    assert.strictEqual(raw.quantity_trace_status, 'TRACEABLE'); assert.strictEqual(raw.quantity_lineage_id, 'j3-lineage');
    assert.strictEqual(product.quantity_trace_status, 'UNTRACED_DECLARED'); assert.strictEqual(product.error_code, 'QUANTITY_LINEAGE_UNAVAILABLE');
    assert(trace.run.calculation_snapshot.price_snapshot.prices.some(x => x.item_code === 'j3-raw')); // 断言到**域**而不只是形状：域写错（例如误用 econ.batch-source-evidence）以前查不出来。
// 此处无法独立复算——哈希载荷含 selected 段，快照未暴露它；复算证明在 semanticHashRef 自身的门里。
assert.match(trace.run.price_snapshot_sha256, /^semantic-sha256:v1:econ\.batch-price-snapshot:[a-f0-9]{64}$/);
    const ast = { t:'bin',op:'*',l:{t:'field',code:'mass'},r:{t:'const',v:1000} };
    assert.throws(() => economicTraceabilityService.registerFormula({ name:'bad', input_schema:{mass:{unit:'t',dimension:'M1'}}, output_dimension:'M1', output_unit:'kg', expression:{ t:'fn',name:'evil',args:[] } }, { userId: 101, name: 'J3-maker' }), /AST/);
    const draft = economicTraceabilityService.registerFormula({ name:'t-to-kg', input_schema:{mass:{unit:'t',dimension:'M1'}}, output_dimension:'M1', output_unit:'kg', expression:ast }, { userId: 101, name: 'J3-maker' });
    assert.strictEqual(economicTraceabilityService.evaluateFormula(draft.id,{mass:2}).value,2000);
    assert.throws(() => economicTraceabilityService.approveFormula(draft.id, 'self', { userId: 101, name: 'J3-maker' }), /必须不同/);
    const approved = economicTraceabilityService.approveFormula(draft.id, '量纲与样例复算通过', { userId: 102, name: 'J3-checker' });
    const unapproved = economicTraceabilityService.registerFormula({ name:'t-to-kg-draft', input_schema:{mass:{unit:'t',dimension:'M1'}}, output_dimension:'M1', output_unit:'kg', expression:ast }, { userId: 101, name: 'J3-maker' });
    assert.strictEqual(approved.version,1); switchMode('PRODUCTION',{name:'J3'});
    assert.throws(() => economicTraceabilityService.evaluateFormula(unapproved.id,{mass:2}), /Approved/);
    assert.strictEqual(economicTraceabilityService.evaluateFormula(approved.id,{mass:2}).value,2000); switchMode('DEVELOPMENT',{name:'J3'});
    const linkedAst = { t:'bin',op:'*',l:{t:'field',code:'j3_raw'},r:{t:'const',v:1000} };
    const linkedDraft = economicTraceabilityService.registerFormula({
      name:'j3-raw-t-to-kg', input_schema:{j3_raw:{unit:'t',dimension:'M1'}}, output_dimension:'M1', output_unit:'kg', expression:linkedAst,
    }, { userId: 101, name: 'J3-maker' });
    economicTraceabilityService.approveFormula(linkedDraft.id, '经济明细换算复算通过', { userId: 102, name: 'J3-checker' });
    db.prepare(`UPDATE econ_field_links SET pricing_eligibility='approved_conversion',formula_id=? WHERE field_code='j3_raw'`).run(linkedDraft.id);
    db.prepare(`UPDATE econ_prices SET unit='kg',unit_price=0.1 WHERE book_id=? AND item_code='j3-raw'`).run(bookId);
    const formulaRun = batchEconomicAccountingService.create({ task_id: taskId, calculation_type: 'ACTUAL', price_book_id: bookId });
    const formulaTrace = economicTraceabilityService.getRunTrace(formulaRun.id);
    const formulaLine = formulaTrace.lines.find(x => x.item_code === 'j3-raw');
    assert.strictEqual(formulaLine.formula_id, linkedDraft.id, 'Approved 公式必须接入经济明细');
    assert.strictEqual(formulaLine.quantity, 10000, '转换公式必须实际改变计价数量');
    // O-6 收口：封签改为带域与版本的语义哈希引用；断言完整形态，不接受裸十六进制退化。
    assert.match(formulaLine.formula_input_sha256,
      /^semantic-sha256:v1:econ\.conversion-formula-input:[a-f0-9]{64}$/, '公式输入封签必须随明细落库');
    console.log('V6.0 J3 economic traceability regression passed');
  } finally { try { database && database.closeDatabase(); } catch (_) {} try { fs.rmSync(dir,{recursive:true,force:true}); } catch (_) {} app.quit(); }
}).catch(e => { console.error(e); app.exit(1); });
