'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const { app } = require('electron');
const dir = fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-i3d-'));
app.setPath('userData', path.join(dir, 'userData'));
app.whenReady().then(async () => {
  let passed = 0, failed = 0, exitCode = 1;
  const test = async (name, run) => { try { await run(); passed++; console.log('PASS ' + name); } catch (e) { failed++; console.error('FAIL ' + name, e); } };
  const database = require('../dist/main/database');
  try {
    const db = database.initDatabase(path.join(dir, 'lab.db'));
    const { epochSecondsToWallTime } = require('../dist/services/historian-field-read-service');
    const packs = require('../dist/services/industry-pack-service');
    const pack = packs.parsePackFile(fs.readFileSync('resources/industry-packs/fcc.cgpack', 'utf8'));
    packs.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const uid = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('i3d','化验更正','x','admin')").run().lastInsertRowid);
    const actor = { userId: uid, operatorName: '化验更正' };
    const lims = require('../dist/services/lims-operator-import-service').limsOperatorImportService;
    const file = path.join(dir, 'lab-a.csv');
    const content = 'sample_no,sampled_at,tested_at,review_status,method_no,item_name,value,unit\nS1,2026-06-01 09:00:00,2026-06-01 10:00:00,approved,M1,温度甲,920,f\nS2,2026-06-01 11:00:00,2026-06-01 12:00:00,approved,M1,温度甲,930,f\nS1,2026-06-01 09:00:00,2026-06-01 10:00:00,approved,M2,留存项目,940,f\n';
    fs.writeFileSync(file, content);
    const preview = await lims.preview(file, 'fcc');
    const decision = preview.automaticMapping.plan.decisions.find(d => d.raw_tag === '温度甲');
    const oldField = 'fcc_feed_preheat_temp', newField = 'fcc_riser_outlet_temp';
    const index = decision.candidates.findIndex(c => c.field_code === oldField);
    assert.ok(index >= 0, '夹具需要真实 FCC 温度候选');
    const unit = { unit_code: 'f' };
    await lims.confirmMappings({ file_path: file, process_code: 'fcc', default_timezone: 'Asia/Shanghai', choices: [
      { raw_tag: '温度甲', candidate_index: index, source_unit: unit.unit_code, unit_action: 'CONVERT' }, { raw_tag: '留存项目', skip: true },
    ] }, actor);
    const receipt = await lims.importFile({ filePath: file, processCode: 'fcc', operatorName: actor.operatorName, operatorUserId: uid });
    await test('LAB_CURRENT_READING_KEY_HAS_NO_RETIRED_ROW_ID_DEPENDENCY', () => {
      const roots=db.prepare("SELECT entity_type,entity_id,field_code,timestamp FROM data_lineage_records WHERE import_batch_id=? AND source_system='LIMS_FILE_EXPORT' AND field_code IS NOT NULL").all(receipt.batchId);
      assert.ok(roots.length>=2,'LAB_CURRENT_READING_KEY_HAS_NO_RETIRED_ROW_ID_DEPENDENCY');
      assert.ok(roots.every(row=>row.entity_type==='historian_field_reading'),'LAB_CURRENT_READING_KEY_HAS_NO_RETIRED_ROW_ID_DEPENDENCY');
      for(const row of roots) assert.deepStrictEqual(JSON.parse(row.entity_id),['historian_field_reading.v1',row.field_code,row.timestamp]);
      assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_samples'").get(),undefined,
        'v119 retires the projection; no row identifier is repurposed');
    });
    const oldTask = require('../dist/services/task-import-handoff-service').taskImportHandoffService.handoff({ batch_id: receipt.batchId,
      process_code: 'fcc', mode: 'create', analysis_purpose: '化验更正前分析', actor: { user_id: uid, name: actor.operatorName } });
    const frozenEvidence = () => db.prepare('SELECT payload_json,snapshot_sha256 FROM task_file_evidence_snapshots WHERE task_id=? ORDER BY rowid').all(oldTask.task_id);
    const frozenEvidenceBefore = frozenEvidence();
    db.prepare("UPDATE analysis_tasks SET task_status='decision_finalized' WHERE id=?").run(oldTask.task_id);
    const taskValues = () => JSON.stringify(['task_process_metric_values','task_product_result_values','task_raw_material_values','task_intermediate_values']
      .filter(table => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
      .map(table => db.prepare(`SELECT * FROM ${table} WHERE task_id=? ORDER BY id`).all(oldTask.task_id)));
    const taskBefore = taskValues();
    const crossBatch = require('../dist/services/import-receipt-service').writeImportReceipt({ fileName: 'other-timeline.csv', fileSha256: 'e'.repeat(64), rowCount: 1,
      timeFrom: '2026-06-01T08:00:00', timeTo: '2026-06-01T10:00:00', status: 'imported', importedBy: actor.operatorName,
      processCode: 'fcc', sourceDeclaredBy: actor.operatorName, sourceDeclaredAt: new Date().toISOString() }, db);
    const pairedWindow = Number(db.prepare("INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,process_code,data_origin) VALUES(?,'2026-06-01T08:00:00','2026-06-01T10:00:00','{}','confirmed','fcc','IMPORTED')").run(crossBatch).lastInsertRowid);
    db.prepare("INSERT INTO label_pairings(label_field_code,label_sampled_at,window_id,window_feature_schema_hash,data_origin) VALUES(?,'2026-06-01T09:00:00',?,?,'IMPORTED')")
      .run(oldField, pairedWindow, require('../dist/shared/ml/window-feature-schema').WINDOW_FEATURE_SCHEMA_CURRENT_HASH);
    await test('LAB_ORIGINAL_BEFORE_CONVERSION', () => {
      const roots = db.prepare("SELECT original_value_json FROM data_lineage_records WHERE import_batch_id=? AND source_system='LIMS_FILE_EXPORT'").all(receipt.batchId).map(r => JSON.parse(r.original_value_json).originalValue);
      assert.ok(roots.some(r => r.itemName === '温度甲' && r.value === 920), '血缘原值必须是 920，不能是换算后的摄氏度');
      assert.ok(roots.some(r => r.itemName === '留存项目' && r.value === 940 && r.methodNo === 'M2'), '不导入项目也必须保留五项语义和原值');
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_raw_blocks WHERE batch_id=?').get(receipt.batchId).n, 0, '化验不建原值块');
    });
    await test('LAB_INITIAL_BINDING_AND_COLUMNS', () => {
      assert.ok(require('../dist/services/historian-rebind-service').receiptBindingNow(db, receipt.batchId), '化验须有初始绑定台账');
      const columns = require('../dist/services/binding-correction-service').receiptColumnMappings(db, receipt.batchId).columns;
      assert.strictEqual(columns.length, 2, '逐项修改必须列出忽略项');
    });
    await test('LAB_REBIND_EQUALS_FRESH_IMPORT_AND_REPEAT', async () => {
      const svc = require('../dist/services/binding-correction-service');
      const candidates = svc.receiptColumnCandidates(db, receipt.batchId, '温度甲');
      const nextIndex = candidates.decision.candidates.findIndex(c => c.field_code === newField);
      assert.ok(nextIndex >= 0);
      const nextUnit = candidates.decision.candidates[nextIndex].unit_options.find(u => u.unit_code === 'f');
      assert.ok(nextUnit, '更正候选须提供已登记温度单位：' + JSON.stringify(candidates.decision.candidates[nextIndex]));
      const { MappingRevisionRepository } = require('../dist/repositories/mapping-revision-repository');
      const { SourceProfileService } = require('../dist/services/source-profile-service');
      const { MappingRevisionService } = require('../dist/services/mapping-revision-service');
      const repo = new MappingRevisionRepository(db), sink = { write() {} };
      const confirmation = new (require('../dist/services/operator-mapping-confirmation-service').OperatorMappingConfirmationService)(db, new SourceProfileService(db, sink, repo), new MappingRevisionService(repo, sink));
      const decisions = new (require('../dist/services/automatic-mapping-decision-service').AutomaticMappingDecisionService)(db);
      const changed = confirmation.changeColumnMapping({ batch_id: receipt.batchId, choice: { raw_tag: '温度甲', candidate_index: nextIndex, source_unit: nextUnit.unit_code, unit_action: 'CONVERT' } }, (column, pc) => decisions.changeCandidates(column, pc), actor);
      const rebind = require('../dist/services/historian-rebind-service');
      const job = rebind.runRebindJob(db, changed.rebind_job_id);
      assert.strictEqual(job.status, 'DONE', job.error);
      assert.strictEqual(job.result.receipts_skipped.length, 0, '有血缘原值的化验不得跳过');
      assert.ok(require('../dist/services/rebind-downstream').isCorrectedWindow(db, pairedWindow), '化验更正必须排除配对到另一回执的已确认窗');
      const values = batchId => db.prepare(`SELECT f.field_code,c.sampled_second,c.candidate_value AS value
        FROM historian_observation_contributions c JOIN historian_field_keys f USING(field_id)
        WHERE c.batch_id=? ORDER BY f.field_code,c.sampled_second,c.candidate_value`).all(batchId)
        .map(row => ({ field_code: row.field_code, sampled_at: epochSecondsToWallTime(row.sampled_second), value: row.value }));
      const actual = values(receipt.batchId);
      assert.strictEqual(actual.length, 2);
      assert.ok(actual.every(row => row.field_code === newField));
      assert.ok(Math.abs(actual[0].value - ((920-32)*5/9)) < 1e-6 && Math.abs(actual[1].value - ((930-32)*5/9)) < 1e-6, '原值只换算一次：' + JSON.stringify(actual));
      rebind.runRebindJob(db, changed.rebind_job_id);
      assert.deepStrictEqual(values(receipt.batchId), actual, 'DONE 重执行必须一致');
      const freshFile = path.join(dir, 'lab-b.csv');
      fs.writeFileSync(freshFile, content.replace(/2026-06-01/g, '2026-06-02'));
      const fresh = await lims.importFile({ filePath: freshFile, processCode: 'fcc', operatorName: actor.operatorName, operatorUserId: uid });
      const comparable = rows => rows.map(r => ({ field: r.field_code, time: r.sampled_at.slice(10), value: r.value }));
      assert.deepStrictEqual(comparable(actual), comparable(values(fresh.batchId)), '重算与按新对应新导入逐值一致');
      assert.strictEqual(taskValues(), taskBefore, '化验更正也不能修改已决策任务值');
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM task_binding_corrections WHERE task_id=? AND batch_id=?').get(oldTask.task_id, receipt.batchId).n, 1, '化验交接链接必须被更正标注');
      const correctedLineage = db.prepare("SELECT id FROM data_lineage_records WHERE import_batch_id=? AND field_code=? AND json_extract(original_value_json,'$.originalValue.reboundFrom') IS NOT NULL LIMIT 1").get(receipt.batchId, newField);
      assert.ok(correctedLineage, '重推化验必须追加逐值血缘');
      assert.ok(db.prepare('SELECT 1 FROM data_transformations WHERE output_lineage_id=?').get(correctedLineage.id), '新血缘须能回溯原始文件行');
      assert.deepStrictEqual(frozenEvidence(), frozenEvidenceBefore, '已冻结旧证据的payload和摘要必须逐字节不变');
      const extra = svc.receiptColumnCandidates(db, receipt.batchId, '留存项目');
      const extraIndex = extra.decision.candidates.findIndex(c => c.field_code === oldField);
      const restored = confirmation.changeColumnMapping({ batch_id: receipt.batchId, choice: { raw_tag: '留存项目', candidate_index: extraIndex, source_unit: 'f', unit_action: 'CONVERT' } }, (column, pc) => decisions.changeCandidates(column, pc), actor);
      const pendingTask = db.prepare('SELECT field_codes_json FROM task_binding_corrections WHERE task_id=? AND batch_id=? AND job_id=?')
        .get(oldTask.task_id, receipt.batchId, restored.rebind_job_id);
      assert.ok(JSON.parse(pendingTask?.field_codes_json || '[]').includes(oldField), 'IGNORED 转 MAPPED 的目标字段须在排队时标记');
      assert.strictEqual(rebind.runRebindJob(db, restored.rebind_job_id).status, 'DONE');
      const restoredValue = db.prepare(`SELECT candidate_value AS value FROM historian_observation_contributions c
        JOIN historian_field_keys f USING(field_id) WHERE c.batch_id=? AND f.field_code=?`).get(receipt.batchId, oldField);
      assert.ok(Math.abs(restoredValue.value - ((940-32)*5/9)) < 1e-6, '不导入的化验项目更正后可从血缘原值恢复');

      // 用隔离夹具模拟旧版本已经写入的同名混单位回执。
      const legacy = db.prepare(`SELECT id FROM data_lineage_records WHERE import_batch_id=?
        AND json_extract(original_value_json,'$.originalValue.itemName')='温度甲'
        AND json_extract(original_value_json,'$.originalValue.reboundFrom') IS NULL ORDER BY rowid LIMIT 1`).get(receipt.batchId);
      db.prepare(`UPDATE data_lineage_records SET original_value_json=json_set(original_value_json,'$.originalValue.unit','℃') WHERE id=?`).run(legacy.id);
      assert.deepStrictEqual(svc.receiptColumnCandidates(db, receipt.batchId, '温度甲').decision,
        { raw_tag: '温度甲', candidates: [], allow_skip_only: true });
      assert.throws(() => confirmation.changeColumnMapping({ batch_id: receipt.batchId,
        choice: { raw_tag: '温度甲', candidate_index: nextIndex, source_unit: 'f', unit_action: 'CONVERT' } },
      (column, pc) => decisions.changeCandidates(column, pc), actor), /多个来源单位/);
      const skipped = confirmation.changeColumnMapping({ batch_id: receipt.batchId, choice: { raw_tag: '温度甲', skip: true } },
        (column, pc) => decisions.changeCandidates(column, pc), actor);
      const skippedJob = rebind.runRebindJob(db, skipped.rebind_job_id);
      assert.strictEqual(skippedJob.status, 'DONE', skippedJob.error);
      assert.ok(values(receipt.batchId).every(row => row.field_code !== newField));
      assert.strictEqual(svc.receiptColumnMappings(db, receipt.batchId).columns.find(row => row.raw_tag === '温度甲').disposition, 'IGNORED');
    });
    exitCode = failed ? 1 : 0;
  } catch (e) { console.error(e); }
  finally {
    console.log(`[V69-I3D-LIMS] ${passed}/${passed + failed} passed`);
    await new Promise(resolve => setImmediate(resolve));
    try { database.closeDatabase(); } catch { }
    try { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e) { console.error(e); exitCode = 1; }
    app.exit(exitCode);
  }
});
