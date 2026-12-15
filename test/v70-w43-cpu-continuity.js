'use strict';
// Isolated CPU continuity. Profiles, inputs and responses are synthetic, but training, process
// selection, restart, feature extraction, prediction and the SQLite ledger must be real.
// No activation. Fixture truth checks arithmetic only; an unlocated reading is not a verified label.
const assert = require('node:assert/strict');
const crypto = require('node:crypto'), fs = require('node:fs'), net = require('node:net');
const path = require('node:path'), os = require('node:os'), {spawn} = require('node:child_process');
// The supervisor owns this disposable directory and only removes it AFTER the
// tested Electron process exits. Chromium/userData and Windows SQLite may keep
// handles until process exit. Never let a cleanup error hide a failing assertion.
const {spawnSync} = require('node:child_process');
const childFlag='--cogni-w43-child';
if (!process.argv.includes(childFlag)) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cogni-w43-'));
  let rc=1;
  try {
    const exe=process.versions.electron ? process.execPath : require('electron');
    const child=spawnSync(exe,['--no-sandbox','--user-data-dir='+path.join(temp,'electron'),__filename,childFlag,temp],{stdio:'inherit',windowsHide:true});
    if (child.error) throw child.error;
    rc=typeof child.status==='number' ? child.status : 1;
  } finally {
    try {fs.rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
    catch (error) {console.error('W4-3 fixture cleanup:',error.message);if(rc===0)rc=1;}
  }
  process.exit(rc);
}
const {app} = require('electron');
const root = path.join(__dirname, '..'), dist = p => require(path.join(root,'dist',p));
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const freePort = () => new Promise((resolve,reject)=>{ const s=net.createServer(); s.once('error',reject); s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port));}); });
const moment = n=>new Date(n).toISOString().slice(0,19); // canonical, local wall-clock source
const now = () => new Date().toISOString();
const signal = (i,b) => { const x=2+(i*13+b*5)%23, z=1+(i*11+b*7)%17; return {x,z,y:2*x+z+((i+3*b)%7-3)*0.15}; };
function seed(db,pc,nBatches) {
  const q=pc+'_q', x=pc+'_x', z=pc+'_z', mid=pc+'_mid';
  db.prepare('INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)').run(pc,pc);
  const field=db.prepare('INSERT INTO field_dictionary(field_code,field_name,field_category,process_code,lag_minutes,repeatability_r,repeatability_note) VALUES (?,?,?,?,0,?,?)');
  for(const [f,role,r] of [[x,'process',null],[z,'process',null],[q,'product',4],[mid,'intermediate',3]]) field.run(f,f,role,pc,r,r?'Simulated lab repeatability declared before training':null);
  dist('services/ml-training-config').saveTrainingConfig(db,pc,{featureCols:[x,z],labelCols:[q],modelType:'random_forest',hyperparamSearch:false,validation:{mode:'time_rolling_batch',folds:4}},{name:'fixture'});
  const canonical = require('./helpers/canonical-historian-fixture');
  const receipts = dist('services/import-receipt-service');
  for(let b=0;b<nBatches;b++) {
    const start = Date.UTC(2026,0,1+b*4,8), end=start+3600000, batch=pc+'-'+b;
    const rows=Array.from({length:40},(_,i)=>({...signal(i,b),sampledAt:moment(start+(i+1)*60000)}));
    const receipt=receipts.writeImportReceipt({fileName:batch+'.csv',fileSha256:crypto.createHash('sha256').update(JSON.stringify({pc,b,rows})).digest('hex'),rowCount:rows.length,timeFrom:moment(start),timeTo:moment(end),status:'imported',importedBy:'Fixture',processCode:pc,sourceDeclaredBy:'fixture',sourceDeclaredAt:now(),dataOrigin:'IMPORTED'},db);
    for(const [f,k] of [[x,'x'],[z,'z'],[q,'y']]) {
      canonical(db,{batchId:receipt,processCode:pc,fieldCode:f,readings:rows.map(v=>({sampledAt:v.sampledAt,value:v[k]}))});
      db.prepare("INSERT INTO data_quality_assessments(id,entity_type,entity_id,grade,overall_score,gate_status,rule_version,assessed_at,assessed_by) VALUES (?,'import_receipt_field',?,'A',0.95,'PASS','H1-v1',?,'fixture')").run('qa-'+receipt+'-'+f,receipt+'#'+f,now());
    }
    db.prepare("INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,start_time,end_time,product_code,data_quality_grade,created_at,updated_at) VALUES(?,?,'production',?,'confirmed',?,?,?,'A',?,?)").run(batch,pc,batch,moment(start),moment(end),b%2?'P1':'P2',now(),now());
    const stats=Object.fromEntries([x,z].map(f=>[f,{mean:10,std:1,slope:0,n:40,r_stat:0.4,r_steady:true}]));
    const w=db.prepare("INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,process_code,data_origin) VALUES(?,?,?,?,'confirmed',?,'IMPORTED')").run(receipt,moment(start),moment(end),JSON.stringify(stats),pc).lastInsertRowid;
    db.prepare("INSERT INTO batch_process_windows(id,batch_id,process_code,window_start,window_end,window_type,steady_state_window_id,confidence,created_at) VALUES(?,?,?,?,?,'steady',?,1,?)").run('win-'+batch,batch,pc,moment(start),moment(end),w,now());
    if(b<2){const lot='lot-'+batch;db.prepare('INSERT INTO material_lots(id,material_code,material_name,supplier_lot_no,created_at) VALUES(?,?,?,?,?)').run(lot,lot,lot,lot,now());db.prepare("INSERT INTO batch_material_links(batch_id,material_lot_id,relation_type,created_at) VALUES(?,?,'raw_material',?)").run(batch,lot,now());}
  }
  return {pc,x,z,q,mid};
}
function inputTask(db,s,i){
  // Independent future measurements fixed BEFORE prediction, never use the predicted value as the label.
  const b=i%12, x=9+i%8, z=6+i%5, actual=2*x+z;
  const id=Number(db.prepare("INSERT INTO analysis_tasks(task_code,task_name,task_type,task_source,creator_name,confidentiality_level,target_summary,process_code,production_batch_id,data_origin) VALUES(?,?,'current_optimization','manual_create','fixture','normal','test',?,?,'IMPORTED')").run(s.pc+'-shadow-'+i,'shadow '+i,s.pc,s.pc+'-later-'+b).lastInsertRowid);
  const area=db.prepare("INSERT INTO task_device_areas(task_id,area_code,area_name,area_index) VALUES(?,'ar','ar',0)").run(id).lastInsertRowid;
  const st=db.prepare("INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES(?,?,'st','st',0)").run(id,area).lastInsertRowid;
  const unit=db.prepare("INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES(?,?,'u','u','unit',0)").run(id,st).lastInsertRowid;
  for(const [f,v] of [[s.x,x],[s.z,z]])db.prepare('INSERT INTO task_process_metric_values(task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,current_value) VALUES(?,?,?,?,?,?,?)').run(id,st,unit,f,f,v,v);
  return {id,actual};
}
async function run() {
  const temp=process.argv[process.argv.indexOf(childFlag)+1], models=path.join(temp,'models'), logpath=path.join(temp,'sidecar.log');
  fs.mkdirSync(models);const port=await freePort(),base='http://127.0.0.1:'+port, python=process.env.COGNIG_TEST_ML_PYTHON || path.join(root,'ml','.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  assert.ok(fs.existsSync(python),'Set COGNIG_TEST_ML_PYTHON to the project ML interpreter');
  let child,log,database;
  const launch=async()=>{
    log=fs.openSync(logpath,'a'); child=spawn(python,[path.join(root,'ml','server.py')],{cwd:path.join(root,'ml'),env:{...process.env,ML_PORT:String(port),ML_MODEL_DIR:models,ML_AUTH_TOKEN:'',ML_PARENT_PID:String(process.pid),MKL_NUM_THREADS:'1',NUMEXPR_NUM_THREADS:'1',PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1'},stdio:['ignore',log,log],windowsHide:true});
    for(let i=0;i<500;i++){if(child.exitCode!==null)throw Error('sidecar exited: '+child.exitCode);try{if((await fetch(base+'/health',{signal:AbortSignal.timeout(1500)})).ok)return;}catch{} await sleep(200);} throw Error('sidecar startup timeout');
  };
  const stop=async()=>{if(child&&child.exitCode===null&&child.signalCode===null){const close=new Promise(r=>child.once('exit',r));child.kill();await close;}if(log!==undefined){fs.closeSync(log);log=undefined;}};
  try{
    await launch();process.env.NODE_ENV='test';process.env.COGNIPLANT_TEST_ML_SERVICE_URL=base;app.setPath('userData',temp);
    database=dist('main/database');database.initDatabase(path.join(temp,'acceptance.db'));const db=database.getDatabase();
    const bridge=dist('services/ml-bridge-service').mlBridgeService, {MlEngineOrchestrator}=dist('services/ml-engine-orchestrator');
    const history=dist('services/historian-import-service').historianImportService;
    const eligibility=dist('services/ml-model-eligibility'), qual=dist('services/model-qualification-service').modelQualificationService, obs=dist('services/prediction-observation-service').predictionObservationService;
    const assessor=dist('services/ml-production-backtest').assessProductionBacktest;
    delete process.env.NODE_ENV;delete process.env.COGNIPLANT_TEST_ML_SERVICE_URL;
    dist('main/ipc-capabilities').bindSecurityProfileResolver(()=>'single_user');
    db.prepare("INSERT OR REPLACE INTO app_settings(setting_key,setting_value) VALUES('security_profile','single_user')").run();
    dist('services/runtime-mode-service').switchMode('PRODUCTION',{name:'isolated policy simulation'});
    const A=seed(db,'w43_a',12), B=seed(db,'w43_b',2);
    const trainingBatches=db.prepare('SELECT id,end_time FROM production_batches WHERE process_code=?').all(A.pc);
    assert.equal(trainingBatches.length,12);
    const engine=new MlEngineOrchestrator();
    const preview=async s=>history.pairLabelsWithFeatures({commit:false,restrictProcessCode:s.pc,restrictLabelFields:[A.q,B.q,A.mid],admittedDataOrigins:['IMPORTED'],allowImportReceiptGroups:true});
    for(const s of [A,B]){const p=await preview(s);assert.deepEqual([...new Set(p.paired.map(r=>r.field_code))],[s.q],JSON.stringify(p.unpaired.slice(0,3))); assert.equal(p.paired.length,s===A?480:80);}
    assert.equal(eligibility.qualifiedLocalModel(A.pc),null);
    const first=await engine.runOnce(A.pc,'gate');assert.equal(first.reason_code,'SHADOW_STARTED',JSON.stringify(first));
    const run=db.prepare('SELECT * FROM model_training_runs WHERE process_code=?').get(A.pc);
    const model=db.prepare('SELECT * FROM ml_model_registry WHERE process_code=?').get(A.pc);
    const prep=db.prepare('SELECT * FROM ml_engine_threshold_registrations WHERE process_code=?').get(A.pc);
    const rowsConfig=db.prepare('SELECT id,config_version,thresholds_json FROM ml_readiness_configuration WHERE model_registry_id=? AND active=1').all(model.id);
    assert.equal(rowsConfig.length,1);
    const config=rowsConfig[0],frozen=JSON.parse(config.thresholds_json);
    assert.deepEqual(frozen.target_fields,[A.q]); assert.equal(frozen.min_interval_coverage,0.75); assert.equal(frozen.min_verified_labels_per_target,30);
    assert.ok(Date.parse(prep.registered_at)<Date.parse(run.created_at),'preregistration must precede training');assert.equal(model.training_run_evidence_id,run.id);assert.equal(db.prepare('SELECT COUNT(*) n FROM model_training_runs WHERE process_code=?').get(B.pc).n,0);
    const metrics=JSON.parse(run.training_metrics_json), version=await bridge.trainingVersionFor(run.training_run_id,A.pc);
    assert.ok(version);assert.equal(await bridge.trainingVersionFor(run.training_run_id,B.pc),null);assert.equal(version.training_run_id,metrics.version.training_run_id);
    assert.equal(version.sample_count,480);assert.equal(metrics.status[A.q].validation_mode,'time_rolling_batch');
    const rawCalibration=version.interval_calibration?.[A.q];
    assert.equal(rawCalibration?.status,'available');assert.equal(rawCalibration.split_mode,'time_rolling_batch');
    assert.ok(Number.isFinite(rawCalibration.empirical_coverage));
    const d1=assessor(metrics,[A.q],frozen.min_interval_coverage);
    assert.equal(db.pragma('user_version',{simple:true}),131);
    assert.deepEqual(metrics.status,version.metrics);
    assert.deepEqual(metrics.version.interval_calibration,version.interval_calibration);
    assert.deepEqual(metrics.version.model_generation,version.model_generation);
    const withoutCalibration={...metrics,version:{...metrics.version,interval_calibration:undefined}};
    assert.equal(assessor(withoutCalibration,[A.q],frozen.min_interval_coverage).passed,false,
      'no D1 approval without calibration');
    assert.deepEqual(d1,assessor({status:version.metrics,version},[A.q],frozen.min_interval_coverage));
    console.log('06-F TRAIN',JSON.stringify({samples:version.sample_count,trainBatches:trainingBatches.length,
      mode:metrics.status[A.q].validation_mode,sidecarCoverage:rawCalibration.empirical_coverage,
      receiptHasCalibration:!!metrics.version.interval_calibration,receiptPass:d1.passed}));
    const pending=await engine.runOnce(A.pc,'gate');assert.equal(pending.reason_code,'SHADOW_ACCUMULATING',JSON.stringify(pending));
    await stop();await launch();bridge.setAuthToken('');const resumed=new MlEngineOrchestrator();
    const restarted=await bridge.trainingVersionFor(run.training_run_id,A.pc);
    assert.equal(restarted?.training_run_id,run.training_run_id);assert.equal(restarted.version_id,version.version_id);
    const last=trainingBatches.map(b=>b.end_time).sort().at(-1);
    for(let b=0;b<12;b++){
      const batch=A.pc+'-later-'+b,start=Date.UTC(2026,3,b+1,8);
      assert.ok(moment(start)>last);assert.ok(!trainingBatches.some(t=>t.id===batch));
      db.prepare("INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,start_time,end_time,product_code,data_quality_grade,created_at,updated_at) VALUES(?,?,'production',?,'confirmed',?,?,?,'A',?,?)")
        .run(batch,A.pc,batch,moment(start),moment(start+3600000),b%2?'P1':'P2',now(),now());
    }
    const predict=id=>bridge.predictShadow(model.id,{task_id:id,context_json:{}});
    const invalid=inputTask(db,A,101).id;
    db.prepare("UPDATE analysis_tasks SET data_origin='LEGACY_EXISTING' WHERE id=?").run(invalid);
    await assert.rejects(predict(invalid),e=>e.errorCode==='SHADOW_TASK_NOT_OBSERVABLE');
    const foreign=inputTask(db,A,102).id;
    db.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(B.pc,foreign);
    await assert.rejects(predict(foreign),e=>e.errorCode==='SHADOW_TASK_NOT_OBSERVABLE');
    const mutable=inputTask(db,A,103).id;
    // The async call has already verified the task by the time it yields to the real sidecar.
    const inFlight=predict(mutable);
    db.prepare('UPDATE analysis_tasks SET production_batch_id=? WHERE id=?').run(A.pc+'-later-9',mutable);
    await assert.rejects(inFlight,e=>e.errorCode==='SHADOW_TASK_NOT_OBSERVABLE' && e.message.includes('等待期间'));
    assert.equal(db.prepare('SELECT COUNT(*) n FROM prediction_observations WHERE model_registry_id=?').get(model.id).n,0);
    console.log('06-F RESTART exact version; legacy, wrong process and in-flight batch reassignment rejected');
    // Freeze all fixture labels and baselines before the first holdout run. Neither
    // baseline sees holdout labels. This stresses arithmetic, not field performance.
    const expected=new Map();
    const historyValues=Array.from({length:12},(_,b)=>Array.from({length:40},(_,i)=>signal(i,b).y)).flat();
    const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
    const trainMean=mean(historyValues),lastKnown=historyValues.at(-1);
    const holdout=Array.from({length:36},(_,i)=>{
      const {id,actual}=inputTask(db,A,i);
      return {id,fixedMeasurement:i<24?actual:actual+1000};
    });
    const sampleHash=crypto.createHash('sha256').update(JSON.stringify(holdout)).digest('hex');
    for(let i=0;i<holdout.length;i++){
      const {id,fixedMeasurement}=holdout[i];
      expected.set(id,fixedMeasurement);
      assert.ok(resumed.queueShadowObservation(id,A.pc,{}));await resumed.drainShadow();
      const p=db.prepare("SELECT * FROM prediction_observations WHERE task_id=? AND model_registry_id=? AND target_field_code=? AND purpose='SHADOW'").get(id,model.id,A.q);
      assert.ok(p && Number.isFinite(p.predicted_value),'missing real prediction '+i+': '+JSON.stringify(p));
      assert.equal(p.batch_id,A.pc+'-later-'+i%12);assert.equal(p.data_origin,'IMPORTED');
      assert.throws(()=>obs.recordActual(p.id,{actual_value:fixedMeasurement},'manual note'),/不可手工/);
      const measured=obs.backfillActualFromTask({task_id:id,field_code:A.q,actual_value:fixedMeasurement},'synthetic task lab');
      assert.equal(measured.observation_id,p.id);
      if(i===0)assert.equal((await predict(id)).duplicated,1);
    }
    const rows=db.prepare("SELECT * FROM prediction_observations WHERE model_registry_id=? AND purpose='SHADOW'").all(model.id);
    assert.equal(rows.length,36);
    for(const obsRow of rows){assert.equal(obsRow.actual_value,expected.get(obsRow.task_id));assert.ok(!trainingBatches.some(t=>t.id===obsRow.batch_id));}
    assert.equal(sampleHash,crypto.createHash('sha256').update(JSON.stringify(holdout)).digest('hex'));
    assert.equal(new Set(rows.map(r=>r.task_id)).size,36);
    assert.equal(new Set(rows.map(r=>r.batch_id)).size,12);
    assert.ok(rows.every(r=>r.actual_capture_method==='UNKNOWN'&&r.actual_lineage_id===null));
    assert.ok(rows.every(r=>Number.isFinite(r.predicted_lower)&&Number.isFinite(r.predicted_upper)&&r.predicted_lower<=r.predicted_upper));
    const inside=rows.filter(r=>r.predicted_lower<=expected.get(r.task_id)&&expected.get(r.task_id)<=r.predicted_upper).length;
    const rate=inside/rows.length;
    assert.ok(rate<=24/36 && rate<frozen.min_interval_coverage);
    const mae=fn=>mean(rows.map(r=>Math.abs(fn(r)-expected.get(r.task_id))));
    const errors={model:mae(r=>r.predicted_value),trainMean:mae(()=>trainMean),lastTrainingValue:mae(()=>lastKnown)};
    assert.ok(Object.values(errors).every(Number.isFinite));
    console.log('06-F BLIND',JSON.stringify({syntheticOnly:true,answered:rows.length,batches:12,truthCount:expected.size,
      mae:errors,intervalCount:rows.length,covered:inside,coverage:rate,meanWidth:mean(rows.map(r=>r.predicted_upper-r.predicted_lower)),
      frozenMin:frozen.min_interval_coverage,deliberatelyShifted:12}));
    const audit=obs.shadowStats(model.id,[A.q])[0];
    assert.equal(audit.attempts,36);
    assert.equal(audit.observed,0);assert.equal(audit.batches,0);assert.equal(audit.with_interval,0);
    assert.equal(audit.coverage,null);
    assert.equal(obs.recentCoverage(model.id,36).n,0);
    assert.equal(obs.coverage(model.id,A.q,'SHADOW').coverage,null);
    const read=dist('services/shadow-evidence-audit').readShadowEvidenceAudit;
    const epoch={processCode:A.pc,modelId:model.id,trainingRunId:run.training_run_id,datasetSha256:run.dataset_sha256,
      configId:config.id,configVersion:config.config_version};
    const scope=read(db,epoch);
    assert.equal(scope.state,'TARGET_GAPS',JSON.stringify(scope));
    assert.deepEqual(scope.targets.map(t=>[t.field,t.attempts,t.measured,t.excludedCapture,t.coverage]),[[A.q,36,0,36,null]]);
    assert.equal(read(db,{...epoch,trainingRunId:'other'}).state,'EPOCH_MISMATCH');
    const progress=qual.readinessProgress(model.id);
    assert.equal(progress.total_verified,0);
    assert.equal(progress.total_excluded_non_evidence,36);
    assert.equal(progress.total_shortfall,30);
    assert.equal(progress.targets[0].pending_observations,0);
    console.log('06-F REFUSED',JSON.stringify({target:A.q,attempts:audit.attempts,verified:progress.total_verified,
      excluded:progress.total_excluded_non_evidence,required:progress.total_required,eligibleCoverage:audit.coverage,
      gaps:scope.targets[0].gaps}));
    assert.equal(db.prepare('SELECT COUNT(*) n FROM ml_prediction_results').get().n,0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ml_model_registry WHERE status='active'").get().n,0);
    assert.notEqual(qual.latest(model.id)?.qualification_status,'QUALIFIED');
    assert.equal(eligibility.qualifiedLocalModel(A.pc),null);
    console.log('06-F PASS CPU synthetic continuity, unknown sources excluded, no model activated');
  } catch(e){if(fs.existsSync(logpath)) console.error(fs.readFileSync(logpath,'utf8').slice(-4000));throw e;}
  finally {try {await stop();} finally {database?.closeDatabase();}}
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
