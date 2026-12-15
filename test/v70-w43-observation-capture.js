'use strict';
const assert = require('assert'); const crypto = require('crypto'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { app } = require('electron');
app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..'); const dist = (...p) => path.join(root, 'dist', ...p); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-06-e-')); let database;
  try {
    app.setPath('userData', dir); database = require(dist('main', 'database')); database.initDatabase(path.join(dir, 'm1.db')); const db = database.getDatabase();
    const registry = require(dist('services', 'model-registry-service')).modelRegistryService; const svc = require(dist('services', 'prediction-observation-service')).predictionObservationService;
    const governance = require(dist('services', 'governance-service')).governanceService;
    const actor = { userId: Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('m1-admin','M1 Admin','x','admin')").run().lastInsertRowid), name: 'M1 Admin', role: 'admin' };
    governance.grantAccess(actor, actor.userId, 'MODEL_TRAINER', { action: 'CREATE', resource_type: 'MODEL_VALIDATION', resource_id: '*', scope: { process_code: 'm1_pc' } });
    const snapshot = JSON.stringify({ schema_version: 1, measurements: [] }); const hash = crypto.createHash('sha256').update(snapshot).digest('hex');
    db.prepare('INSERT INTO field_dictionary (field_code,field_name) VALUES (?,?)').run('m1_quality', 'M1质量');
    const candidate = Number(db.prepare("INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name) VALUES ('m1_pc','FEEDBACK','m1',?,?,'consumed','M1')").run(snapshot, hash).lastInsertRowid);
    const cfg = JSON.stringify({ feature_field_codes: ['m1_quality'], target_field_codes: ['m1_quality'] });
    const validation = JSON.stringify({ passed: true, dataset_sha256: hash }); const paths = JSON.stringify({ snapshot_path: '/m1/snapshot.json', artifact_paths: { model_meta: '/m1/meta.json', scaler: '/m1/scaler.pkl', models: ['/m1/model.pkl'] } }); const metrics = JSON.stringify({ status: { m1_quality: { r2: 0.9, validation_available: true, validation_mode: 'kfold_random', skill_score: 0.9 } }, version: { version_id: 1, training_run_id: 'm1-run', sample_count: 1, target_count: 1, snapshot_path: '/m1/snapshot.json', artifact_paths: { model_meta: '/m1/meta.json', scaler: '/m1/scaler.pkl', models: ['/m1/model.pkl'] } } });
    const run = Number(db.prepare(`INSERT INTO model_training_runs (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name) VALUES (?,'m1_pc','LOCAL_TRAINING','m1-run',?,? ,?,?,?,?, 'validated',?,'M1')`).run(candidate, cfg, snapshot, hash, metrics, validation, paths, actor.userId).lastInsertRowid);
    const model = registry.registerCandidate(run, actor); const now = '2026-07-26T00:00:00.000Z';
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,created_at,updated_at) VALUES ('m1-batch','m1_pc','process','M1-001','confirmed',?,?)`).run(now, now);
    const task = Number(db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,task_status,creator_name,target_summary,production_batch_id,created_at,updated_at) VALUES ('M1-T','M1','current_optimization','draft','M1','M1','m1-batch',?,?)`).run(now, now).lastInsertRowid);
    // Only the synthetic fixture makes this a current registry row. No model is approved here.
    db.prepare("UPDATE ml_model_registry SET status='active' WHERE id=?").run(model.id);
    db.prepare("UPDATE analysis_tasks SET process_code='m1_pc',data_origin='IMPORTED' WHERE id=?").run(task);
    const field = 'm1_quality';
    const lab = require(dist('services','lab-report-service')).labReportService;
    const handoff = require(dist('services','lims-lab-handoff')).writeLabValuesToTask;
    const filePath = path.join(dir,'sample.xlsx');
    const XLSX = require('xlsx');
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['metric','value'],[field,0]]),'sample');
    XLSX.writeFile(book,filePath);
    const digest = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    const source = { filePath, actorUserId:actor.userId };
    const labContract = { sourceSystem:'lab_report',sourceRecord:'sample.xlsx',sourceTimezone:'Asia/Shanghai',
      qualityCode:'good',unitsConfirmed:true };
    const make = (name) => Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,target_summary,production_batch_id,process_code,data_origin)
      VALUES (?,?,'current_optimization','draft','M1','M1','m1-batch','m1_pc','IMPORTED')`).run(name,name).lastInsertRowid);
    const addCell = (id) => db.prepare('INSERT INTO task_product_result_values (task_id,field_code,field_name,unit) VALUES (?,?,?,?)')
      .run(id,field,field,'kg');
    const forecast = (id, day = '26') => {
      const row = svc.autoRegisterTaskPrediction({task_id:id,computed_at:'2026-07-'+day+'T00:00:00.000Z',
        prediction_json:JSON.stringify({predictions:[{field_code:field,predicted_value:4,conf_lo:0,conf_hi:9}]})},'engine fixture');
      assert.deepStrictEqual(row.registered,[field]);
      return db.prepare('SELECT id FROM prediction_observations WHERE task_id=? ORDER BY rowid DESC LIMIT 1').get(id).id;
    };
    const stamp = '2026-07-29T12:00:00';
    const apply = id => lab.writeToTask(id,[{field_code:field,value:0,cell:'B2'}],stamp,labContract,actor.name,source);
    const success = x => assert.deepStrictEqual(x.ledger.filled,[field],JSON.stringify(x.ledger));
    const refused = (x,why) => {
      assert.deepStrictEqual(x.ledger.filled,[]);
      assert.strictEqual(x.ledger.skipped[0]?.reason,why,JSON.stringify(x.ledger));
    };
    assert.strictEqual(db.pragma('user_version', {simple:true}),131);
    assert(db.pragma('table_info(prediction_observations)').some(x=>x.name==='actual_capture_method'));
    const failAudit = () => db.exec(`CREATE TEMP TRIGGER fail_capture BEFORE INSERT ON audit_logs
      WHEN NEW.action_code='PREDICTION_OBSERVATION_ACTUAL_RECORDED'
      BEGIN SELECT RAISE(ABORT,'capture audit fault'); END`);
    const undoFault = () => db.exec('DROP TRIGGER temp.fail_capture');
    const countAudit = id => db.prepare(`SELECT count(*) AS n FROM audit_logs
      WHERE action_code='PREDICTION_OBSERVATION_ACTUAL_RECORDED' AND action_target_uuid=?`).get(id).n;
    addCell(task);
    const first = forecast(task);
    assert.throws(() => svc.recordActual(first,{actual_value:0},actor.name),/手工/);
    failAudit();
    const failure = apply(task);
    assert.match(failure.ledger.skipped[0]?.reason || '', /RECORD_ACTUAL_FAILED:.*capture audit fault/);
    assert.strictEqual(svc.get(first).actual_value,null);
    assert.strictEqual(svc.get(first).actual_lineage_id,null);
    assert.strictEqual(countAudit(first),0);
    // The independently valid laboratory task value still has its own source.
    assert.strictEqual(db.prepare('SELECT actual_value_number AS n FROM task_product_result_values WHERE task_id=?').get(task).n,0);
    undoFault();
    success(apply(task));
    const actual = svc.get(first);
    assert.strictEqual(actual.actual_value,0);
    assert.strictEqual(actual.error_value,-4);
    assert.strictEqual(actual.actual_capture_method,'TASK_MEASUREMENT');
    assert.strictEqual(svc.coverage(model.id,field).total,0,'task cell is unverified');
    const gate=require(dist('services','production-evidence-gate-service'));
    assert.deepStrictEqual(gate.listSnapshotPredictionObservations(db,model.id,task,'m1-batch',Date.parse('2026-07-30T00:00:00Z')),[]);
    assert.strictEqual(actual.actual_unit,'kg');
    assert.strictEqual(countAudit(first),1);
    const cell = db.prepare('SELECT * FROM data_lineage_records WHERE id=?').get(actual.actual_lineage_id);
    assert.strictEqual(cell.source_file_sha256,digest);
    assert.strictEqual(JSON.parse(cell.source_locator).cell,'B2');
    assert.strictEqual(cell.verification_status,'UNVERIFIED');
    assert.strictEqual(db.prepare("SELECT consumer_id FROM data_usage_links WHERE lineage_id=? AND consumer_type='task'").get(cell.id).consumer_id,String(task));
    const second = forecast(task,'27');
    refused(apply(task),'TASK_CELL_ALREADY_USED');
    assert.strictEqual(svc.get(second).actual_value,null);
    const other=make('OTHER');
    const incoming = forecast(other);
    const attempt = overrides => db.transaction(()=>svc.backfillActualFromTask({
        task_id:task,field_code:field,actual_value:0,observed_at:actual.observed_at,task_cell_lineage_id:cell.id,...overrides,
      },actor.name))();
    for(const bad of [{task_id:other},{actual_value:5},{observed_at:now},{task_cell_lineage_id:'unknown'}]) {
      assert.strictEqual(attempt(bad).reason,'TASK_CELL_SOURCE_UNVERIFIED');
    }
    assert.strictEqual(svc.get(incoming).actual_value,null);
    const third = forecast(task,'28');
    refused(apply(task),'TASK_CELL_AMBIGUOUS_PREDICTION');
    for (const id of [second,third]) assert.strictEqual(svc.get(id).actual_value,null);
    console.log('06-E CAPTURE v126 source, zero, audit rollback/retry, duplicate, mismatch, ambiguity');

    const manual = svc.recordPrediction({model_registry_id:model.id,task_id:other,target_field_code:field,predicted_value:2},actor.name);
    failAudit();
    assert.throws(()=>svc.recordActual(manual.id,{actual_value:0},actor.name),/capture audit fault/);
    undoFault();
    assert.strictEqual(svc.get(manual.id).actual_value,null);
    assert.strictEqual(countAudit(manual.id),0);
    assert.strictEqual(svc.recordActual(manual.id,{actual_value:0},actor.name).data_origin,'TEST_MANUAL');
    assert.throws(()=>svc.recordActual(manual.id,{actual_value:1},actor.name),/已回录/);
    assert.strictEqual(countAudit(manual.id),1);
    assert.strictEqual(svc.get(manual.id).actual_capture_method,'MANUAL_NOTE');
    assert(svc.backfillActualFromTask({task_id:other,field_code:field,actual_value:2},actor.name).filled);
    assert.strictEqual(svc.get(incoming).actual_lineage_id,null);
    assert.strictEqual(svc.get(incoming).actual_capture_method,'UNKNOWN');
    const receiptId = Number(db.prepare(`INSERT INTO historian_import_batches
      (file_name,file_sha256,row_count,time_from,time_to,status,imported_by,imported_at)
      VALUES ('sample.xlsx',?,1,NULL,NULL,'imported',?,?)`).run(digest,actor.name,stamp).lastInsertRowid);
    // Exercise the real cell writer, not the upstream selection/permission path.
    const fromLims = (id,count,basis) => db.transaction(()=>handoff(db,{
      taskId:id,processCode:'m1_pc',receipt:{batch_id:receiptId,file_name:'sample.xlsx',file_sha256:digest},
      actor:{name:actor.name,user_id:actor.userId},
      selection:{omitted:[],evidence_window:basis==='LATEST_SAMPLE'?null:{start:stamp,end:stamp},picks:[{
        field_code:field,value:0,sampled_at:stamp,reading_key:'sample:2',lag_minutes_min:0,lag_minutes_max:0,
        candidate_count:count,basis,
      }]},
    }))();
    for (const [label,count,basis] of [['one',1,'LAG_ALIGNED_TO_EVIDENCE_WINDOW'],['many',2,'LAG_ALIGNED_TO_EVIDENCE_WINDOW'],['latest',1,'LATEST_SAMPLE']]) {
      const tid = make('LIMS-'+label);
      const pid = forecast(tid);
      const out = fromLims(tid,count,basis);
      if(label==='one'){
        success(out);
        assert.strictEqual(svc.get(pid).actual_value,0);
        const link=db.prepare('SELECT source_locator AS l FROM data_lineage_records WHERE id=?').get(svc.get(pid).actual_lineage_id);
        assert.strictEqual(JSON.parse(link.l).historian_reading_key,'sample:2');
      }else{
        refused(out,'TASK_CELL_SOURCE_UNVERIFIED');
        assert.strictEqual(svc.get(pid).actual_value,null);
      }
    }
    assert.deepStrictEqual(db.pragma('foreign_key_check'),[]);
    console.log('06-E PASS manual rollback, old method unlocated, LIMS unique writer only; not a qualification');
  } finally { try { database && database.closeDatabase(); } catch (_) {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
}).then(() => app.exit(0)).catch(e => { console.error(e); app.exit(1); });
