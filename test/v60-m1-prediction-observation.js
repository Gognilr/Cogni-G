'use strict';
const assert = require('assert'); const crypto = require('crypto'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { app } = require('electron');
app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..'); const dist = (...p) => path.join(root, 'dist', ...p); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-m1-')); let database;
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
    const task = Number(db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,task_status,creator_name,target_summary,production_batch_id,created_at,updated_at) VALUES ('M1-T','M1','current_optimization','review_completed','M1','M1','m1-batch',?,?)`).run(now, now).lastInsertRowid);
    // 06-B: independently synthetic tasks. Never infer the historical batch from a new assignment.
    for(const pc of ['m1_pc','other_pc']) db.prepare('INSERT OR IGNORE INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)').run(pc,pc);
    const addBatch = db.prepare('INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)');
    addBatch.run('m1-draft','m1_pc','production','M1-draft','draft',now,now);
    addBatch.run('m1-foreign','other_pc','production','M1-foreign','confirmed',now,now);
    addBatch.run('m1-next','m1_pc','production','M1-next','confirmed',now,now);
    const mk = (key,pc,batch,origin='IMPORTED') => Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,creator_name,target_summary,process_code,production_batch_id,data_origin)
      VALUES(?,?,'current_optimization','M1','Synthetic',?,?,?)`).run('M1-'+key,key,pc,batch,origin).lastInsertRowid);
    const shadow = (id,extra={}) => svc.recordShadowPrediction({model_registry_id:model.id, task_id:id,
      target_field_code:'m1_quality',predicted_value:0,predicted_lower:-1,predicted_upper:1,ood_flag:false,...extra},'fixture');
    // Synthetic already-reviewed cell fixtures only. No product history is
    // relabelled; the real unverified writer is separately tested by 06-E.
    const {recordOrigin,recordConsumption}=require(dist('services','data-provenance-service'));
    const measured=(id,value,day)=>db.transaction(()=>{
      const stamp='2026-07-'+day+'T02:00:00Z', review='2026-07-'+day+'T03:00:00Z';
      const sha=crypto.createHash('sha256').update('synthetic-'+id+'-'+day).digest('hex');
      const receipt=Number(db.prepare(`INSERT INTO historian_import_batches
        (file_name,file_sha256,row_count,time_from,time_to,status,imported_by,imported_at)
        VALUES ('synthetic.xlsx',?,1,NULL,NULL,'lab_task_imported','synthetic lab',?)`).run(sha,stamp).lastInsertRowid);
      const table='task_product_result_values',column='actual_value_number',field='m1_quality';
      let rowId=db.prepare('SELECT id FROM task_product_result_values WHERE task_id=? AND field_code=?').get(id,field)?.id;
      if(!rowId) rowId=Number(db.prepare('INSERT INTO task_product_result_values (task_id,field_code,field_name,unit) VALUES (?,?,?,?)').run(id,field,field,'kg').lastInsertRowid);
      db.prepare("UPDATE task_product_result_values SET actual_value_number=?,sampled_at=?,data_source='lab_report' WHERE id=?").run(value,stamp,rowId);
      const link=recordOrigin({dataClass:'LAB_RESULT',entityType:'task_product_result_value',entityId:String(rowId),
        fieldCode:field,valueKind:'OBSERVED',acquisitionSource:'FILE',verificationStatus:'VERIFIED',qualityGrade:'B',
        sourceSystem:'LIMS_FILE_EXPORT',sourceFileSha256:sha,sourceLocator:JSON.stringify({file_sha256:sha,cell:'B2',
          target_table:table,target_row_id:rowId,value_column:column,target_column:column,field_code:field,sampled_at:stamp}),
        importBatchId:receipt,sourceDeclaredBy:'synthetic lab',sourceDeclaredAt:stamp,value,originalValue:value,unit:'kg',
        verifiedBy:'synthetic reviewer',verifiedAt:review,verificationNote:'isolated M1 input only'},db);
      recordConsumption({lineageIds:link.id,consumerType:'task',consumerId:String(id),
        purpose:['lab_report_task',table,rowId,column].join(':')},db);
      return svc.backfillActualFromTask({task_id:id,field_code:field,actual_value:value,observed_at:stamp,task_cell_lineage_id:link.id},'synthetic lab');
    })();
    const fill = id => svc.backfillActualFromTask({task_id:id,field_code:'m1_quality',actual_value:0},'synthetic lab');
    const stats = () => svc.shadowStats(model.id,['m1_quality'])[0];
    const marks = () => { const r=stats();return [r.observed,r.batches,r.covered,r.with_interval,r.ood_judged]; };
    const rebind = db.prepare('UPDATE analysis_tasks SET production_batch_id=? WHERE id=?');
    assert.throws(()=>shadow(mk('foreign-task','other_pc','m1-foreign')),/同一工艺/);
    assert.throws(()=>shadow(mk('foreign-batch','m1_pc','m1-foreign')),/工艺必须一致/);
    assert.throws(()=>shadow(mk('pending','m1_pc','m1-draft')),/已确认/);
    const first=mk('pinned','m1_pc','m1-batch');
    assert.throws(()=>shadow(first,{batch_id:'m1-next'}),/同一工艺/);
    const exact=shadow(first,{created_at:now});assert.ok(exact);assert.equal(measured(first,0,'26').observation_id,exact);
    assert.deepStrictEqual(marks(),[1,1,1,1,1]);assert.equal(stats().mae,0);

    const {ipcMain}=require('electron');
    const {createIpcContext,setCurrentUser}=require(dist('main','ipc-context'));
    const {registerPredictionObservationHandlers}=require(dist('main','ipc','prediction-observation'));
    const actions=new Map(),origRegister=ipcMain.handle;
    try {
      ipcMain.handle=(topic,cb)=>actions.set(topic,cb);
      registerPredictionObservationHandlers(createIpcContext());
    } finally {ipcMain.handle=origRegister;}
    function query(name,body={}) {
      return actions.get('predictionObservation:'+name)({}, {model_registry_id:model.id,...body});
    }
    const admin=db.prepare('SELECT id,username,display_name,role FROM users WHERE id=?').get(actor.userId);
    setCurrentUser(null);
    assert.equal(query('coverage').errorCode,'UNAUTHORIZED');
    assert.equal(query('listByModel',{purpose:'SHADOW'}).errorCode,'UNAUTHORIZED');
    setCurrentUser({ ...admin,role:'operator' });
    assert.equal(query('listByModel').errorCode,'UNAUTHORIZED');
    assert.equal(query('coverage',{purpose:'SHADOW'}).errorCode,'UNAUTHORIZED');
    setCurrentUser(admin);
    assert.equal(query('coverage',{purpose:'ALL'}).ok,false);
    assert.equal(query('listByModel',{purpose:'unknown'}).ok,false);
    assert.equal(query('coverage',{model_registry_id:model.id+250}).errorCode,'UNAUTHORIZED');
    db.prepare('UPDATE users SET is_active=0 WHERE id=?').run(admin.id);
    assert.equal(query('coverage').errorCode,'UNAUTHORIZED');
    db.prepare('UPDATE users SET is_active=1 WHERE id=?').run(admin.id);
    assert.deepStrictEqual(query('listByModel').data,[]);
    const rows=query('listByModel',{purpose:'SHADOW',limit:1});
    assert.equal(rows.ok,true,JSON.stringify(rows));
    assert.deepStrictEqual(rows.data.map(r=>r.id),[exact]);
    assert.deepStrictEqual(query('coverage',{purpose:'SHADOW'}).data,{total:1,with_interval:1,covered:1,coverage:1});
    assert.equal(query('coverage').data.total,0);
    setCurrentUser(null);
    console.log('PASS Q204 PURPOSE AND LIVE ACCESS');
    const missing=mk('unbound','m1_pc',null);const unbound=shadow(missing);
    assert.ok(unbound);rebind.run('m1-next',missing);fill(missing);
    assert.equal(svc.get(unbound).batch_id,null);assert.equal(stats().attempts,2);
    assert.deepStrictEqual(marks(),[1,1,1,1,1],'late binding cannot create measured evidence');
    const old=mk('legacy','m1_pc','m1-next','LEGACY_EXISTING');shadow(old);fill(old);
    assert.equal(stats().attempts,2);assert.equal(svc.recentCoverage(model.id,5).n,1);
    rebind.run('m1-next',first);
    assert.deepStrictEqual(marks(),[0,0,0,0,0]);assert.equal(stats().coverage,null);
    assert.equal(svc.coverage(model.id,'m1_quality','SHADOW').total,0);
    assert.equal(svc.recentCoverage(model.id,5).n,0);
    assert.equal(svc.get(exact).batch_id,'m1-batch','no rewrite of source pin');
    console.log('06-B SHADOW zero, wrong process, unconfirmed, unbound, drift and legacy checks passed');
    const p1 = svc.recordPrediction({ model_registry_id: model.id, task_id: task, batch_id: 'm1-batch', target_field_code: 'm1_quality', predicted_value: 100, predicted_lower: 90, predicted_upper: 110 }, 'M1');
    const actual = svc.recordActual(p1.id, { actual_value: 105, actual_unit: '%', observed_at: now }, 'M1'); assert.strictEqual(actual.error_value, 5); assert.strictEqual(actual.error_percent, 5); assert.strictEqual(svc.coverage(model.id, 'm1_quality').coverage, null, 'manual value never contributes to readiness coverage');
    const p2 = svc.recordPrediction({ model_registry_id: model.id, batch_id: 'm1-batch', target_field_code: 'm1_quality', predicted_value: 100, predicted_lower: 90, predicted_upper: 110 }, 'M1'); svc.recordActual(p2.id, { actual_value: 120 }, 'M1'); assert.strictEqual(svc.coverage(model.id, 'm1_quality').total, 0);
    // M1 still proves exact interval arithmetic using service-produced rows;
    // manually entered demonstration/operational notes remain on the ledger.
    db.prepare("UPDATE ml_model_registry SET status='active' WHERE id=?").run(model.id);
    db.prepare("UPDATE analysis_tasks SET process_code='m1_pc',data_origin='IMPORTED' WHERE id=?").run(task);
    const auto = (day,value) => {
      const row = svc.autoRegisterTaskPrediction({task_id:task,computed_at:'2026-07-'+day+'T00:00:00.000Z',
        prediction_json:JSON.stringify({predictions:[{field_code:'m1_quality',predicted_value:100,conf_lo:90,conf_hi:110}]})},'engine fixture');
      assert.deepStrictEqual(row.registered,['m1_quality']);assert(measured(task,value,day).filled);
    };
    auto('26',105);assert.strictEqual(svc.coverage(model.id, 'm1_quality').coverage,1);
    auto('27',120);assert.strictEqual(svc.coverage(model.id, 'm1_quality').coverage,0.5);
    assert.strictEqual(svc.coverage(model.id, 'm1_quality').total,2);
    const gate=require(dist('services','production-evidence-gate-service'));
    const select=(at,mid=model.id,tid=task,bid='m1-batch')=>gate.listSnapshotPredictionObservations(db,mid,tid,bid,Date.parse(at));
    const end='2026-07-28T00:00:00Z';
    assert.strictEqual(select(end).length,2);
    assert.strictEqual(select('2026-07-26T02:59:59Z').length,0,'do not borrow a later verification');
    assert.strictEqual(select('2026-07-26T03:00:00Z').length,1,'inclusive review cut-off');
    assert.strictEqual(select('2026-12-01T00:00:00Z').length,0);
    for(const args of [[model.id+1,task,'m1-batch'],[model.id,first,'m1-batch'],[model.id,task,'m1-next']])
      assert.strictEqual(select(end,...args).length,0);
    console.log('LOCK-D M1 verified synthetic cells only; C1 exact model/task/batch, as-of, lookback');
    assert.strictEqual(svc.listByModel(model.id).length,4);
    setCurrentUser(admin);
    assert.equal(query('coverage').data.total,2,'手工记录不计入核验覆盖率');
    assert.equal(query('coverage').data.coverage,0.5);
    assert.ok(query('listByModel').data.every(row=>row.purpose==='ANALYSIS'));
    assert.equal(query('coverage',{purpose:'SHADOW'}).data.total,0,'错批次后仍按原门槛剔除');
    setCurrentUser(null);

    assert.throws(() => svc.recordPrediction({ model_registry_id: model.id, task_id: task, batch_id: 'not-real', target_field_code: 'm1_quality' }, 'M1'), /生产批次不存在/); assert.throws(() => svc.recordActual(p1.id, { actual_value: 106 }, 'M1'), /已回录/);
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prediction_observations'").get()); assert(db.prepare("SELECT 1 FROM pragma_foreign_key_list('prediction_observations') WHERE \"table\"='production_batches' AND \"from\"='batch_id'").get());
    db.exec('DROP TABLE prediction_observations'); assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prediction_observations'").get()); console.log('V6.0 M1 prediction observation regression passed');
  } finally { try { database && database.closeDatabase(); } catch (_) {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} app.quit(); }
}).catch(e => { console.error(e); app.exit(1); });
