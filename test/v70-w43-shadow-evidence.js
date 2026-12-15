'use strict';
// A genuine product database first. The distinct :memory: tables below are
// intentionally just a fact projection, NOT a v126 install, schema or qualification test.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {app}=require('electron');
const dist=(...p)=>path.join(__dirname,'..','dist',...p);
const epoch={processCode:'scope_a',modelId:6,trainingRunId:'run-6',datasetSha256:'d'.repeat(64),configId:12,configVersion:'frozen-12'};
const frozen={target_fields:['B','A'],min_verified_labels_per_target:30,min_independent_batches:6,min_interval_coverage:0.75,max_ood_rate:0.10};
function seed(db){
  db.exec(`
    CREATE TABLE ml_model_registry(id,process_code,training_run_evidence_id,training_run_id,dataset_sha256,model_version,status);
    CREATE TABLE model_training_runs(id,process_code,training_run_id,dataset_sha256,training_config_json,status,lineage_status);
    CREATE TABLE ml_readiness_configuration(id,model_registry_id,process_code,model_schema_version,capability,active,config_version,thresholds_json);
    CREATE TABLE analysis_tasks(id INTEGER PRIMARY KEY,process_code,production_batch_id,data_origin);
    CREATE TABLE production_batches(id TEXT PRIMARY KEY,process_code,status);
    CREATE TABLE prediction_observations(model_registry_id,task_id INTEGER,batch_id,target_field_code,purpose,data_origin,
      predicted_value,predicted_lower,predicted_upper,actual_value,actual_capture_method,created_at,observed_at,ood_flag);
    CREATE TABLE data_lineage_records(id PRIMARY KEY, field_code, acquisition_source, value_kind, source_system,
      verification_status, verified_by, source_declared_by, unit, current_value_json, verified_at);
    CREATE TABLE data_usage_links(lineage_id,consumer_type,consumer_id);
    CREATE TABLE model_qualifications(model_registry_id,qualification_status);
    INSERT INTO model_qualifications VALUES(6,'QUALIFIED');
  `);
  db.prepare("INSERT INTO ml_model_registry VALUES(6,'scope_a',3,'run-6',?,'v6','active')").run(epoch.datasetSha256);
  db.prepare("INSERT INTO model_training_runs VALUES(3,'scope_a','run-6',?,?,'validated','active')").run(epoch.datasetSha256,JSON.stringify({target_field_codes:['A','B']}));
  db.prepare("INSERT INTO ml_readiness_configuration VALUES(12,6,'scope_a','v6','model_qualification',1,'frozen-12',?)").run(JSON.stringify(frozen));
  for(let i=0;i<6;i++)db.prepare("INSERT INTO production_batches VALUES(?,'scope_a','confirmed')").run('prod-'+i);
  const task=db.prepare("INSERT INTO analysis_tasks VALUES(?,'scope_a',?,'IMPORTED')");
  const add=db.prepare("INSERT INTO prediction_observations VALUES(6,?,?,?,'SHADOW','IMPORTED',0,-1,1,0,'TASK_MEASUREMENT','2026-03-01T00:00:00Z','2026-03-01T02:00:00+01:00',0)");
  for(let i=1;i<=180;i++){
    const batch='prod-'+i%6;task.run(i,batch);add.run(i,batch,'A');
    if(i<=30)add.run(i,batch,'B');
  }
  // Separate in-memory projection only. Never mark historical product rows verified.
  db.exec(`ALTER TABLE prediction_observations ADD COLUMN actual_unit TEXT DEFAULT 'kg';
    ALTER TABLE prediction_observations ADD COLUMN actual_lineage_id TEXT;
    UPDATE prediction_observations SET actual_lineage_id=target_field_code||task_id;
    INSERT INTO data_lineage_records SELECT actual_lineage_id,target_field_code,'FILE','OBSERVED','LIMS_FILE_EXPORT',
        'VERIFIED','synthetic-reviewer','synthetic-provider','kg','0','2026-03-01T04:00:00Z' FROM prediction_observations;
    INSERT INTO data_usage_links SELECT actual_lineage_id,'task',CAST(task_id AS TEXT) FROM prediction_observations;`);
}
function verifyProjection(db,read){
  seed(db);
  // Bind JS numbers with the same INTEGER affinity as the real task key.
  // Never allow a no-op mutation (e.g. 'B1' vs SQLite's 'B1.0') to look like a check.
  assert.deepEqual(db.prepare("SELECT id FROM data_lineage_records WHERE id IN ('B1','B2') ORDER BY id").all().map(r=>r.id),['B1','B2']);
  const audit=(expected=epoch)=>{
    const start=db.prepare('SELECT total_changes() n').get().n;
    const out=read(db,expected);
    assert.equal(db.prepare('SELECT total_changes() n').get().n,start,'diagnostics cannot write');
    return out;
  };
  const clean=audit();assert.equal(clean.state,'OBSERVATION_CHECKS_MET',JSON.stringify(clean));
  assert.deepEqual(clean.targets.map(r=>[r.field,r.attempts,r.measured,r.batches,r.coverage]),[['A',180,180,6,1],['B',30,30,6,1]]);
  const variant=(sql,check)=>{
    db.exec('SAVEPOINT one');try{
      db.exec(sql);
      if(sql.startsWith('UPDATE data_lineage_records ')) assert.equal(db.prepare('SELECT changes() n').get().n,1,sql);
      check(audit());
    }
    finally{db.exec('ROLLBACK TO one;RELEASE one');}
  };
  const bad=(sql,gap,extra=()=>{})=>variant(sql,r=>{
    assert.equal(r.state,'TARGET_GAPS',sql+JSON.stringify(r));assert.deepEqual(r.targets[0].gaps,[]);
    const broken=r.targets[1];assert.ok(broken.gaps.includes(gap),sql+JSON.stringify(broken));extra(broken);
  });
  const update=(set,n=1)=>"UPDATE prediction_observations SET "+set+" WHERE target_field_code='B' AND task_id<="+n;
  // 1/210 failures, 4/210 OOD and 200/210 covered would all look fine if pooled.
  bad(update('predicted_value=NULL'),'FAILURE_RATE',r=>assert.equal(r.failed,1));
  bad(update('ood_flag=1',4),'OOD_RATE',r=>assert.equal(r.oodRate,4/30));
  bad(update('ood_flag=NULL'),'OOD_MISSING');
  bad(update('actual_value=5',10)+";UPDATE data_lineage_records SET current_value_json='5' WHERE id IN (SELECT actual_lineage_id FROM prediction_observations WHERE actual_value=5)",'LOW_COVERAGE',r=>assert.equal(r.coverage,20/30));
  bad(update('predicted_lower=NULL,predicted_upper=NULL'),'INCOMPLETE_INTERVALS');
  bad(update('predicted_upper=-2'),'INVALID_INTERVAL');
  bad(update('actual_value=NULL'),'INSUFFICIENT_LABELS',r=>assert.equal(r.pending,1));
  bad(update("actual_value='zero'"),'INVALID_VALUE');
  bad("DELETE FROM prediction_observations WHERE target_field_code='B'",'INSUFFICIENT_LABELS',r=>{
    assert.equal(r.coverage,null);assert.equal(r.failureRate,null);assert.equal(r.oodRate,null);
  });
  console.log('06-C TARGET individual failure, OOD, coverage, missing values, true zero and no denominator');
  for(const origin of ['LEGACY_EXISTING','TEST_MANUAL','TEST_ROUNDTRIP','SYNTHETIC_DEMO']){
    bad(update("data_origin='"+origin+"'"),'INSUFFICIENT_LABELS',r=>assert.equal(r.excludedSource,1));
  }
  for(const capture of ['UNKNOWN','MANUAL_NOTE']){
    bad(update("actual_capture_method='"+capture+"'"),'INSUFFICIENT_LABELS',r=>assert.equal(r.excludedCapture,1));
  }
  for (const change of ["verification_status='UNVERIFIED'", "verified_by=source_declared_by","verified_at='2026-02-28T00:00:00Z'",
    "verified_at='2026-03-01 03:00:00'","current_value_json='1'","field_code='A'","unit='g'"]) {
    bad("UPDATE data_lineage_records SET "+change+" WHERE id='B1'",'INSUFFICIENT_LABELS',r=>assert.equal(r.excludedCapture,1));
  }
  bad(update("actual_lineage_id=NULL"),'INSUFFICIENT_LABELS');
  bad(update("actual_lineage_id='B2'"),'INSUFFICIENT_LABELS');
  bad(update("batch_id=NULL"),'BATCH_OR_SOURCE_CONFLICT');
  bad(update("batch_id='prod-4'"),'BATCH_OR_SOURCE_CONFLICT');
  bad(update("data_origin='REAL_PRODUCTION'"),'BATCH_OR_SOURCE_CONFLICT');
  bad(update("observed_at='2026-03-01T01:00:00+02:00'"),'INVALID_TIME_ORDER');
  bad(update("observed_at='2026-03-01 02:00:00'"),'INVALID_TIME_ORDER');
  bad(update("observed_at='2026-02-31T02:00:00Z'"),'INVALID_TIME_ORDER');
  bad("INSERT INTO prediction_observations SELECT * FROM prediction_observations WHERE target_field_code='B' AND task_id=1",'AMBIGUOUS_OBSERVATION');
  bad(update("purpose='ANALYSIS'"),'INSUFFICIENT_LABELS');
  variant("UPDATE production_batches SET status='draft' WHERE id='prod-1'",r=>assert.ok(r.targets.every(t=>t.gaps.includes('INSUFFICIENT_BATCHES'))));
  console.log('06-C SOURCE unknown, memo, unbound, drift, wrong chronology, duplicate and unconfirmed rejected');
  for(const stale of [{processCode:'scope_b'},{configId:13},{configVersion:'old'},{modelId:5},{trainingRunId:'run-5'},{datasetSha256:'a'.repeat(64)}]){
    assert.deepEqual(audit({...epoch,...stale}),{state:'EPOCH_MISMATCH',targets:[]});
  }
  for(const sql of ["UPDATE model_training_runs SET lineage_status='invalidated'","UPDATE ml_model_registry SET status='retired'",
    "UPDATE model_training_runs SET process_code='scope_b'","UPDATE model_training_runs SET training_run_id='run-old'",
    "INSERT INTO ml_readiness_configuration SELECT * FROM ml_readiness_configuration"]){
    variant(sql,r=>assert.equal(r.state,'EPOCH_MISMATCH'));
  }
  const limits=delta=>"UPDATE ml_readiness_configuration SET thresholds_json='"+JSON.stringify({...frozen,...delta})+"'";
  variant(limits({target_fields:['A']}),r=>assert.equal(r.state,'TARGET_MISMATCH'));
  variant(limits({target_fields:['A','B','B']}),r=>assert.equal(r.state,'TARGET_MISMATCH'));
  variant(limits({min_interval_coverage:'0.75'}),r=>assert.equal(r.state,'THRESHOLDS_UNAVAILABLE'));
  variant('DROP TABLE model_training_runs',r=>assert.equal(r.state,'READ_UNAVAILABLE'));
  assert.deepEqual(audit(),clean);
  console.log('06-C EPOCH wrong process, run, snapshot, target set, invalidated lineage and stale qualification');
}
app.whenReady().then(()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cognig-06c-'));let product,projection,code=1;
  try {
    app.setPath('userData',dir);
    product=require(dist('main','database'));product.initDatabase(path.join(dir,'product.db'));
    const db=product.getDatabase(),read=require(dist('services','shadow-evidence-audit')).readShadowEvidenceAudit;
    const version=db.pragma('user_version',{simple:true});
    const cols=db.prepare('PRAGMA table_info(prediction_observations)').all();
    const before=db.prepare('SELECT total_changes() n').get().n;
    if(!cols.some(c=>c.name==='actual_capture_method')){
      assert.deepEqual(read(db,epoch),{state:'CAPTURE_SCHEMA_UNAVAILABLE',targets:[]});
    }else{
      assert.deepEqual(read(db,epoch),{state:'EPOCH_MISMATCH',targets:[]});
    }
    assert.equal(db.prepare('SELECT total_changes() n').get().n,before);
    assert.equal(db.pragma('user_version',{simple:true}),version);
    console.log('06-C REAL SCHEMA user_version='+version+' captureColumn='+cols.some(c=>c.name==='actual_capture_method'));
    const Database=require('better-sqlite3');projection=new Database(':memory:');
    verifyProjection(projection,read);
    console.log('06-C PASS diagnostic only, never promotion');code=0;
  }catch(e){console.error(e.stack||e);}
  finally{
    try{projection?.close();product?.closeDatabase();fs.rmSync(dir,{recursive:true,force:true});}
    catch(e){console.error(e.stack||e);code=1;}
    app.exit(code);
  }
}).catch(e=>{console.error(e);app.exit(1);});
