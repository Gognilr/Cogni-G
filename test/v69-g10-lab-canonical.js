'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const { app, ipcMain } = require('electron');
const root = process.env.COGNIG_REPO_ROOT || path.resolve(__dirname, '..');
const dir = fs.mkdtempSync('E:/CogniG-scratch/v69-g10-product-');
app.setPath('userData', path.join(dir, 'userData'));
app.whenReady().then(async () => {
  let passed = 0, failed = 0;
  const test = async (name, run) => { try { await run(); passed++; console.log('PASS ' + name); }
    catch (error) { failed++; console.error('FAIL ' + name + ': ' + error.stack); } };
  const database = require(path.join(root, 'dist/main/database'));
  const oldHandle = ipcMain.handle;
  try {
    const db = database.initDatabase(path.join(dir, 'fixture.db'));
    const packs = require(path.join(root, 'dist/services/industry-pack-service'));
    const pack = packs.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packs.importPack(db, {manifest: pack.manifest, payload: pack.payload}, {strategy:'skip', packId:pack.manifest.pack_id});
    const service = require(path.join(root, 'dist/services/lab-report-service')).labReportService;
    const raw = require(path.join(root, 'dist/services/historian-raw-layer'));
    const field = 'fcc_feed_preheat_temp', time = '2026-06-01T08:00:00';
    const contract = {sourceSystem:'lab_report', sourceRecord:'G10合成化验报告', sourceTimezone:'Asia/Shanghai', qualityCode:'good', unitsConfirmed:true};
    const write = (name, value, sampledAt = time, process = 'fcc') => {
      const file = path.join(dir, name + '.csv'); fs.writeFileSync(file, name + ',' + value);
      return service.writeToHistorian(file, [{field_code:field, value}], sampledAt, undefined, undefined, contract, '合成化验员', process);
    };
    let first, second, third;
    await test('G10_REPORT_VISIBLE_IN_CANONICAL_WITH_PROCESS_AND_RAW', () => {
      first = write('report-a', 200);
      assert.strictEqual(db.prepare('SELECT value FROM historian_observations WHERE field_code=? AND sampled_at=?').get(field,time)?.value, 200);
      assert.strictEqual(db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(first.batchId).process_code, 'fcc');
      assert.strictEqual(raw.readRawReadings(db, first.batchId)[0].value, 200);
      assert.ok(db.prepare('SELECT 1 FROM historian_receipt_bindings WHERE batch_id=?').get(first.batchId));
      const frozen = db.prepare('SELECT mapping_plan_json FROM historian_import_mapping_receipts WHERE batch_id=?').get(first.batchId);
      assert.strictEqual(JSON.parse(frozen.mapping_plan_json).applied_mappings[0].field_code, field);
      assert.strictEqual(first.lineageRecorded, 1);
    });
    await test('G10_SAME_VALUE_REPORTS_KEEP_BOTH_REAL_SOURCES', () => {
      second = write('report-b', 200);
      const sources = db.prepare(`SELECT s.batch_id FROM historian_observation_sources s JOIN historian_observations o USING(observation_id)
        WHERE o.field_code=? AND o.sampled_at=? ORDER BY s.batch_id`).all(field,time).map(row=>row.batch_id);
      assert.deepStrictEqual(sources, [first.batchId,second.batchId]);
    });
    await test('G10_DIFFERENT_REPORT_VALUE_KEEPS_RAW_AND_CONFLICT', () => {
      third = write('report-c', 210);
      const conflict = db.prepare('SELECT incoming_value FROM historian_observation_conflicts WHERE incoming_batch=?').get(third.batchId);
      assert.strictEqual(conflict?.incoming_value, 210);
      assert.strictEqual(raw.readRawReadings(db,third.batchId)[0].value,210);
      const origin = db.prepare('SELECT original_value_json,entity_type FROM data_lineage_records WHERE import_batch_id=?').get(third.batchId);
      assert.strictEqual(JSON.parse(origin.original_value_json).originalValue.value,210);
      assert.strictEqual(origin.entity_type,'lab_report_raw_record', '异值不能给其他来源提供的规范值背书');
    });
    await test('G10_REDERIVE_REPORT_FROM_FROZEN_RAW_IS_IDENTICAL', () => {
      const result = raw.rederiveReceiptFromRaw(db,first.batchId);
      assert.strictEqual(result.rejected,0);
      assert.strictEqual(db.prepare('SELECT value FROM historian_observations WHERE field_code=? AND sampled_at=?').get(field,time)?.value,200);
      assert.strictEqual(raw.readRawReadings(db,first.batchId)[0].value,200);
    });
    await test('G10_SINGLE_SOURCE_REDERIVE_KEEPS_READABLE_LINEAGE', () => {
      const isolatedTime = '2026-06-01T09:30:00';
      const receipt = write('report-single-source', 205, isolatedTime);
      const beforeSample = db.prepare('SELECT id,batch_id,value FROM historian_samples WHERE field_code=? AND sampled_at=?')
        .get(field, isolatedTime);
      assert.ok(beforeSample, 'single-source report must create a projection sample');
      const oldLineage = db.prepare(`SELECT id,entity_type,entity_id,import_batch_id,source_file_sha256,source_locator,
        original_value_json,current_value_json FROM data_lineage_records WHERE import_batch_id=? AND entity_type='historian_sample'`)
        .get(receipt.batchId);
      assert.ok(oldLineage, 'single-source report must record lineage on its canonical sample');
      assert.strictEqual(oldLineage.entity_id, String(beforeSample.id));
      const oldBytes = JSON.stringify(oldLineage);

      raw.rederiveReceiptFromRaw(db, receipt.batchId);

      const afterSample = db.prepare('SELECT id,batch_id,value FROM historian_samples WHERE field_code=? AND sampled_at=?')
        .get(field, isolatedTime);
      assert.ok(afterSample, 'rederive must leave the canonical sample available');
      console.log(`[G10_SINGLE_SOURCE_REDERIVE_DIAGNOSTIC] sample_id ${beforeSample.id} -> ${afterSample.id}`);
      const lineage = require(path.join(root, 'dist/services/data-provenance-service'));
      const visible = lineage.listLineageByEntity('historian_sample', String(afterSample.id), db);
      assert.ok(visible.some(row => row.id === oldLineage.id),
        'G10_SINGLE_SOURCE_REDERIVE_KEEPS_READABLE_LINEAGE: current sample cannot read its original report lineage');
      assert.ok(visible.some(row => row.id === oldLineage.id && row.importBatchId === afterSample.batch_id),
        'G10_SINGLE_SOURCE_REDERIVE_KEEPS_READABLE_LINEAGE: lineage batch must match the current sample batch');
      assert.strictEqual(JSON.stringify(db.prepare(`SELECT id,entity_type,entity_id,import_batch_id,source_file_sha256,source_locator,
        original_value_json,current_value_json FROM data_lineage_records WHERE id=?`).get(oldLineage.id)), oldBytes,
        'G10_SINGLE_SOURCE_REDERIVE_KEEPS_READABLE_LINEAGE: original lineage bytes must remain unchanged');
    });
    await test('G10_INVALID_SCOPE_TIME_AND_NONFINITE_WRITE_NO_RECEIPT', () => {
      const before = db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n;
      assert.throws(()=>write('invalid-process',1,time,'unknown_process'),/不属于/);
      assert.throws(()=>write('missing-process',1,time,''),/选择.*工艺/);
      assert.throws(()=>write('invalid-time',1,'无采样时间'),/采样时间/);
      assert.throws(()=>write('invalid-value',Infinity),/有效读数/);
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n,before);
    });
    await test('G10_LINEAGE_FAILURE_ROLLS_BACK_RECEIPT_RAW_AND_CANONICAL', () => {
      const before = db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n;
      db.exec("CREATE TRIGGER g10_lineage_fail BEFORE INSERT ON data_lineage_records WHEN NEW.source_system='LAB_REPORT_FILE' BEGIN SELECT RAISE(ABORT,'g10 evidence failure'); END");
      try { assert.throws(()=>write('evidence-failure',220,'2026-06-01T09:00:00'),/g10 evidence failure/); }
      finally { db.exec('DROP TRIGGER g10_lineage_fail'); }
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n,before);
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_observations WHERE field_code=? AND sampled_at=?').get(field,'2026-06-01T09:00:00').n,0);
    });
    const context = require(path.join(root,'dist/main/ipc-context'));
    const uid = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('g10-scope','合成操作员','x','operator')").run().lastInsertRowid);
    context.setCurrentUser({id:uid,username:'g10-scope',display_name:'合成操作员',role:'operator'});
    const handlers = new Map(); ipcMain.handle = (channel,handler)=>handlers.set(channel,handler);
    require(path.join(root,'dist/main/ipc/lab-report')).registerLabReportHandlers(context.createIpcContext());
    ipcMain.handle = oldHandle;
    await test('G10_IPC_VALIDATES_INPUT_CAPABILITY_AND_PROCESS_BEFORE_READ', async () => {
      const handler = handlers.get('labReport:writeToHistorian');
      assert.strictEqual((await handler({},null)).ok,false);
      const input = {file_path:path.join(dir,'nonexistent.xlsx'),template_id:1,process_code:'fcc',data_contract:contract};
      const noToken = await handler({},input); assert.strictEqual(noToken.ok,false); assert.strictEqual(noToken.errorCode,'CAPABILITY_REQUIRED');
      const token = require(path.join(root,'dist/main/ipc-capabilities')).capabilityManager.issue('historian.import',uid);
      const noScope = await handler({},{...input,capabilityToken:token});
      assert.strictEqual(noScope.ok,false); assert.match(JSON.stringify(noScope),/访问授权/);
    });
    await test('G10_AUTHORIZED_IPC_WRITES_CANONICAL', async () => {
      db.prepare('INSERT INTO user_access_scopes(user_id,process_code,granted_by_user_id,created_at) VALUES(?,?,?,?)')
        .run(uid,'fcc',uid,new Date().toISOString());
      const template = service.upsertTemplate({template_name:'G10合成模板',
        mapping_json:JSON.stringify([{mode:'cell',cell:'B1',field_code:field}]),
        anchor_json:JSON.stringify({sample_time:{cell:'A1'}})});
      // 仅替换依赖的表格解析结果；IPC、权限、模板应用和所有写入仍走默认产品实现。
      const parse = service.parseLabFile;
      service.parseLabFile = async () => ({cells:[[1,1,'2026-06-01 12:00:00'],[1,2,230]],row_count:1,col_count:2});
      try {
        const token = require(path.join(root,'dist/main/ipc-capabilities')).capabilityManager.issue('historian.import',uid);
        const result = await handlers.get('labReport:writeToHistorian')({}, {file_path:path.join(dir,'report-a.csv'),
          template_id:template,process_code:'fcc',data_contract:contract,capabilityToken:token});
        assert.strictEqual(result.ok,true,JSON.stringify(result));
        assert.strictEqual(db.prepare('SELECT value FROM historian_observations WHERE field_code=? AND sampled_at=?').get(field,'2026-06-01T12:00:00')?.value,230);
        assert.strictEqual(db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(result.data.batchId).process_code,'fcc');
      } finally { service.parseLabFile = parse; }
    });
  } finally { ipcMain.handle = oldHandle; database.closeDatabase(); }
  console.log(`[V69-G10-PRODUCT] ${passed}/${passed+failed} passed`);
  app.exit(failed ? 1 : 0);
}).catch(error=>{console.error(error.stack);app.exit(1);});
