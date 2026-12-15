'use strict';
// R54: isolated fact projection, not an installation, live model, training, promotion or field sign-off.
// The five reviews and deployment history below are synthetic. The assessment and signed reads are product code.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { app } = require('electron');
const Database = require('better-sqlite3');
const pc = 'local_a';
const now = () => new Date().toISOString();
function schema(db) {
  db.exec(`
    CREATE TABLE system_runtime_profiles(id INTEGER PRIMARY KEY,mode,is_active);
    INSERT INTO system_runtime_profiles VALUES(1,'PRODUCTION',1);
    CREATE TABLE users(id INTEGER PRIMARY KEY,username,display_name,account_kind,role,is_active);
    INSERT INTO users VALUES(21,'reviewer',NULL,'human','admin',1),(22,'owner',NULL,'human','admin',1);
    CREATE TABLE governance_acl_grants(id,user_id,business_duty,action,resource_type,resource_id,site_code,plant_code,
      process_code,batch_id,granted_by_user_id,granted_at,revoked_at);
    CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,action_code,action_target_type,action_target_id,action_target_uuid,
      operator_name,detail_json,created_at,prev_hash,entry_hash);
    CREATE TABLE model_training_candidates(id INTEGER PRIMARY KEY,process_code,status,dataset_snapshot_json,dataset_sha256,
      data_origin,reviewed_by,reviewed_at,review_note,lineage_status);
    CREATE TABLE data_quality_assessments(id,entity_type,entity_id,assessed_at,grade,gate_status,overall_score);
    INSERT INTO data_quality_assessments VALUES('a1','field_series','X','2025-01-01T00:00:00Z','A','PASS',100);
    CREATE TABLE data_quality_events(assessment_id,field_code,event_type,severity,message,resolved);
    CREATE TABLE model_training_runs(id INTEGER PRIMARY KEY,candidate_id,process_code,source_type,source_reference,
      training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,
      artifact_paths_json,status,created_by_user_id,created_by_name,created_at,data_origin,lineage_status,lineage_invalidation_reason);
    CREATE TABLE ml_model_registry(id INTEGER PRIMARY KEY,model_version,process_code,training_run_evidence_id,training_run_id,
      dataset_sha256,evidence_sha256,training_metrics_json,validation_json,artifact_paths_json,created_by_user_id,
      created_by_name,status DEFAULT 'candidate',validated_by_user_id,validated_by_name,validated_at,approved_by_user_id,
      approved_by_name,approved_at,approval_note,activated_by_user_id,activated_by_name,activated_at,retired_at,retired_reason);
    CREATE TABLE ml_readiness_configuration(id INTEGER PRIMARY KEY,model_registry_id,process_code,model_schema_version,
      capability,config_version,thresholds_json,active,created_by_user_id,created_by_name,created_at);
    CREATE TABLE ml_engine_threshold_registrations(id INTEGER PRIMARY KEY,process_code,capability,config_json,config_sha256,
      registered_at,registered_by_user_id,source,superseded_at);
    CREATE TABLE ml_engine_runs(id INTEGER PRIMARY KEY,model_registry_id,process_code,started_at,finished_at,status,stage,reason_code);
    CREATE TABLE model_validation_runs(id,model_registry_id,validation_type,dataset_snapshot_id,metrics_json,pass,
      executed_at,executed_by,executed_by_user_id);
    CREATE TABLE model_qualifications(id,model_registry_id,qualification_status,engineering_complete,evidence_complete,
      training_batch_count,validation_batch_count,training_time_start,training_time_end,validation_time_start,validation_time_end,
      raw_material_domain_json,operating_domain_json,engineering_tolerance_json,validation_metrics_json,ood_metrics_json,
      shadow_metrics_json,qualified_by,qualified_at,created_at,updated_at,assessed_by_user_id,lineage_status DEFAULT 'active');
    CREATE TABLE production_batches(id TEXT PRIMARY KEY,process_code,status,start_time,end_time,product_code);
    CREATE TABLE batch_material_links(batch_id,material_lot_id);
    CREATE TABLE analysis_tasks(id INTEGER PRIMARY KEY,process_code,production_batch_id,data_origin);
    CREATE TABLE prediction_observations(id TEXT PRIMARY KEY,model_registry_id,task_id INTEGER,batch_id,target_field_code,
      purpose,data_origin,predicted_value,predicted_lower,predicted_upper,actual_value,actual_capture_method,
      actual_lineage_id,actual_unit,created_at,observed_at,ood_flag);
    CREATE TABLE data_lineage_records(id TEXT PRIMARY KEY,field_code,acquisition_source,value_kind,source_system,
      verification_status,verified_by,source_declared_by,unit,current_value_json,verified_at,version,entity_id,source_file_sha256);
    CREATE TABLE data_usage_links(lineage_id,consumer_type,consumer_id TEXT);
    CREATE TABLE lab_receipt_snapshots(source_version,fingerprint);
    INSERT INTO lab_receipt_snapshots VALUES('sole-independent-proof','never-qualification');
  `);
}
function project(db,engine) {
  schema(db);
  const { auditRepository } = require('../dist/repositories/audit-repository');
  const { DATA_ENGINE_USER_ID,DATA_ENGINE_USERNAME,DATA_ENGINE_DISPLAY_NAME,runAsDataEngine } = require('../dist/main/data-engine-identity');
  const { governanceService } = require('../dist/services/governance-service');
  const { modelQualificationService: qualification } = require('../dist/services/model-qualification-service');
  const { modelRegistryService: registry } = require('../dist/services/model-registry-service');
  const { qualifiedLocalModel: read } = require('../dist/services/ml-model-eligibility');
  const { canonicalJson,contentSha256 } = require('../dist/shared/contracts/canonical-hash');
  const { TRAINING_ADMISSION_RULE_VERSION } = require('../dist/services/training-admission-service');
  const { normalizeThresholds,R10_DEFAULT_THRESHOLDS } = require('../dist/services/ml-engine-threshold-registry');
  const actor = engine ? {userId:DATA_ENGINE_USER_ID,name:DATA_ENGINE_DISPLAY_NAME,role:'operator'}
    : {userId:21,name:'reviewer',role:'admin'};
  const inRole = f => engine ? runAsDataEngine(f) : f();
  const audit = (action_code,action_target_type,id,detail) => auditRepository.writeAuditLog({
    action_code, action_target_type, operator_name:actor.name, detail_json:JSON.stringify(detail),
    ...(typeof id === 'number' ? {action_target_id:id} : {action_target_uuid:id}),
  },db);
  const cap = 'model_qualification';
  const limits = normalizeThresholds({...R10_DEFAULT_THRESHOLDS,min_effective_samples:100,target_fields:['Y'],
    engineering_tolerance_by_target:{Y:1}});
  if (engine) {
    db.prepare("INSERT INTO users VALUES(?,?,?,'system','operator',1)").run(actor.userId,DATA_ENGINE_USERNAME,actor.name);
    db.prepare("INSERT INTO ml_engine_threshold_registrations VALUES(1,?,?,?,?,?,?, 'R10_DEFAULT',NULL)")
      .run(pc,cap,JSON.stringify(limits),contentSha256(limits),'2025-01-01T00:00:00Z',actor.userId);
    audit('ML_ENGINE_THRESHOLDS_PREREGISTERED','ml_engine_threshold_registrations',1,{process_code:pc,capability:cap,
      config_sha256:contentSha256(limits)});
  } else {
    for (const [action,duty] of [['CREATE','MODEL_TRAINER'],['VALIDATE','MODEL_VALIDATOR'],
      ['APPROVE','MODEL_VALIDATOR'],['ACTIVATE','MODEL_ACTIVATOR']]) {
      governanceService.grantAccess({userId:22,name:'owner',role:'admin'},actor.userId,duty,{
        action,resource_type:'MODEL_VALIDATION',resource_id:action === 'CREATE' ? 'training:3' : '1',scope:{process_code:pc}});
    }
  }
  const snapshot = canonicalJson({process_code:pc,data_origin:'IMPORTED',entities:[{entityType:'field_series',entityId:'X'}]});
  const sha = createHash('sha256').update(snapshot).digest('hex');
  const config = {target_field_codes:['Y'],feature_field_codes:['X'],purpose:'FORMAL',admission_decision:'ALLOWED',
    admission_grade:'A',admission_rule_version:TRAINING_ADMISSION_RULE_VERSION};
  const artifacts = {snapshot_path:'/projection/x',artifact_paths:{model_meta:'/projection/m',scaler:'/projection/s',models:['/projection/y']}};
  const metrics = {status:{Y:{r2:0.4,skill_score:0.2,validation_available:true,validation_mode:'time_rolling_batch',
      previous_value_baseline:{available:true,skill_score:0.1}}},
    version:{training_run_id:'r3',version_id:3,sample_count:150,target_count:1,...artifacts,
      interval_calibration:{Y:{status:'available',split_mode:'time_rolling_batch',empirical_coverage:0.9}}}};
  db.prepare("INSERT INTO model_training_candidates VALUES(2,?,'consumed',?,?,'IMPORTED',NULL,NULL,NULL,'active')").run(pc,snapshot,sha);
  db.prepare(`INSERT INTO model_training_runs VALUES(3,2,?,'LOCAL_TRAINING','candidate:2','r3',?,?,?,?,?,?,
    'validated',?,?,'2025-01-02T00:00:00Z','IMPORTED','active',NULL)`)
    .run(pc,JSON.stringify(config),snapshot,sha,JSON.stringify(metrics),JSON.stringify({passed:true,dataset_sha256:sha}),
      JSON.stringify(artifacts),actor.userId,actor.name);
  audit('TRAINING_RUN_STARTED','model_training_run',3,{process_code:pc,purpose:'FORMAL',candidate_id:2,
    training_run_id:'r3',dataset_sha256:sha,data_origin:'IMPORTED',admission_grade:'A',admission_decision:'ALLOWED'});
  const model = inRole(() => registry.registerCandidate(3,actor));
  const thresholds = {...limits,version:'product-frozen-v1',model_registry_id:1,process_code:pc,capability:cap,
    model_schema_version:model.model_version};
  db.prepare("INSERT INTO ml_readiness_configuration VALUES(4,1,?,?,?,'cfg4',?,1,?,?,?)")
    .run(pc,model.model_version,cap,JSON.stringify(thresholds),actor.userId,actor.name,now());
  audit('ML_READINESS_THRESHOLDS_FROZEN','ml_readiness_configuration',4,{model_registry_id:1,config_version:'cfg4',thresholds});
  if (engine) db.exec(`
    INSERT INTO ml_engine_runs VALUES(50,1,'local_a','2025-01-02T00:00:00Z','2025-01-02T01:00:00Z','SUCCEEDED','REGISTER','SHADOW_STARTED');
    INSERT INTO ml_engine_runs VALUES(51,1,'local_a','2025-03-01T00:00:00Z',NULL,'RUNNING','QUALIFY',NULL);`);
  for (const gate of ['TIME_HOLDOUT','BATCH_HOLDOUT','ENGINEERING_TOLERANCE','OOD','SHADOW']) {
    const review = {observed_ood_rate:0};
    if (engine) review.engine_run_id = ['SHADOW','OOD'].includes(gate) ? 51 : 50;
    db.prepare("INSERT INTO model_validation_runs VALUES(?,1,?,?,?,1,?,?,?)")
      .run(gate,gate,sha,JSON.stringify(review),now(),actor.name,actor.userId);
    audit('MODEL_VALIDATION_RUN_RECORDED','model_validation_runs',gate,{model_registry_id:1,process_code:pc,
      validation_type:gate,dataset_snapshot_id:sha,pass:true});
  }
  for (let i=0;i<6;i++) {
    db.prepare("INSERT INTO production_batches VALUES(?,?,'confirmed','2025-01-01','2025-03-01',?)").run('b'+i,pc,'p'+i);
    db.prepare("INSERT INTO batch_material_links VALUES(?,?)").run('b'+i,'m'+i);
  }
  for (let i=1;i<=30;i++) {
    const batch='b'+(i%6);
    db.prepare("INSERT INTO analysis_tasks VALUES(?,?,?,'IMPORTED')").run(i,pc,batch);
    db.prepare(`INSERT INTO prediction_observations VALUES(?,1,?,?,'Y',?,'IMPORTED',0,-1,1,0,'TASK_MEASUREMENT',?,'kg',
      '2025-02-01T01:00:00Z','2025-02-01T02:00:00Z',0)`)
      .run('o'+i,i,batch,engine?'SHADOW':'ANALYSIS','l'+i);
    db.prepare(`INSERT INTO data_lineage_records VALUES(?,'Y','FILE','OBSERVED','LIMS_FILE_EXPORT','VERIFIED','v','d',
      'kg','0','2025-02-01T03:00:00Z',1,?,?)`).run('l'+i,'e'+i,'d'.repeat(64));
    db.prepare("INSERT INTO data_usage_links VALUES(?,'task',?)").run('l'+i,String(i));
  }
  const g = {evidence_reference:sha};
  const q = inRole(() => qualification.assess(1,{actor_name:actor.name,actor_user_id:actor.userId,actor_role:actor.role,
    data_gate:g,time_holdout:g,batch_holdout:g,engineering_tolerance:g,ood:g,shadow:g}));
  assert.equal(q.qualification_status,'QUALIFIED',JSON.stringify(q));
  const receipt = JSON.parse(db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='MODEL_QUALIFICATION_ASSESSED'").get().detail_json);
  assert.equal(receipt.r54?.qualificationId,q.id);
  assert.equal(receipt.r54.validations.length,5);
  assert.equal(read(pc),null,'assessment does not grant activation');
  // Only a synthetic state for testing the guarded reader. Never invoke activation, training or inference.
  const time=now();
  db.prepare(`UPDATE ml_model_registry SET status='active',validated_by_user_id=?,validated_by_name=?,validated_at=?,
    approved_by_user_id=?,approved_by_name=?,approved_at=?,approval_note='ok',activated_by_user_id=?,activated_by_name=?,activated_at=?`)
    .run(...Array(3).fill([actor.userId,actor.name,time]).flat());
  const independence={review_independence:'SELF_REVIEW'};
  audit('ML_MODEL_VALIDATED','ml_model_registry',1,{...independence,evidence_sha256:model.evidence_sha256});
  audit('ML_MODEL_APPROVED','ml_model_registry',1,{...independence,note:'ok'});
  assert.equal(read(pc),null,'status is insufficient without activation record');
  audit('ML_MODEL_ACTIVATED','ml_model_registry',1,{...independence,process_code:pc,note:'go',evidence_sha256:model.evidence_sha256});
  if (engine) {
    assert.equal(read(pc),null,'interrupted activation cycle');
    db.prepare("UPDATE ml_engine_runs SET status='SUCCEEDED',stage='ACTIVATE',reason_code='ACTIVATED',finished_at=? WHERE id=51").run(now());
  }
  return read;
}

function verify(db,engine,read) {
  const observe = (code=pc) => {
    const count=() => db.prepare('SELECT total_changes() n').get().n;
    const before=count();
    db.pragma('query_only=ON');
    try { return read(code); }
    finally { db.pragma('query_only=OFF'); assert.equal(count(),before); }
  };
  const pin=observe();
  assert.equal(pin?.id,1);
  assert.equal(pin.training_run_id,'r3');
  assert.match(pin.qualificationReceipt,/^[0-9a-f]{64}$/);
  for (const code of ['',null,42,'local_b',' local_a','local_a\0']) assert.equal(observe(code),null);
  const reject = sql => {
    db.exec('SAVEPOINT changed');
    try {
      db.exec(sql);
      assert.ok(db.prepare('SELECT changes() n').get().n > 0,sql);
      assert.equal(observe(),null,sql);
    } finally {db.exec('ROLLBACK TO changed; RELEASE changed');}
    assert.equal(observe()?.qualificationReceipt,pin.qualificationReceipt);
  };
  [
    "UPDATE system_runtime_profiles SET mode='DEVELOPMENT'",
    "UPDATE ml_model_registry SET model_version='wrong'",
    "UPDATE ml_model_registry SET process_code='local_b'",
    "UPDATE ml_model_registry SET status='retired'",
    "INSERT INTO ml_model_registry(id,status,process_code) VALUES(2,'active','local_a')",
    "UPDATE ml_model_registry SET activated_by_user_id=NULL",
    "UPDATE ml_model_registry SET training_run_id='changed'",
    "UPDATE ml_model_registry SET approval_note='forged'",
    "UPDATE model_training_runs SET lineage_status='revoked'",
    "UPDATE model_training_candidates SET lineage_status='revoked'",
    "UPDATE model_training_runs SET source_type='IMPORTED_MODEL'",
    "DELETE FROM audit_logs WHERE action_code='TRAINING_RUN_STARTED'",
    "UPDATE data_quality_assessments SET grade='D'",
    "UPDATE ml_readiness_configuration SET config_version='new-same-values'",
    "UPDATE ml_readiness_configuration SET active=0",
    "UPDATE model_qualifications SET qualification_status='SUSPENDED'",
    "UPDATE model_qualifications SET lineage_status='stale'",
    "UPDATE model_qualifications SET assessed_by_user_id=NULL",
    "UPDATE model_validation_runs SET pass=0 WHERE validation_type='OOD'",
    "UPDATE model_validation_runs SET id='other' WHERE validation_type='SHADOW'",
    "UPDATE model_validation_runs SET metrics_json='{}' WHERE validation_type='BATCH_HOLDOUT'",
    "UPDATE audit_logs SET entry_hash='bad' WHERE action_code='ML_MODEL_APPROVED'",
    "UPDATE audit_logs SET detail_json=json_remove(detail_json,'$.r54') WHERE action_code='MODEL_QUALIFICATION_ASSESSED'",
    "DELETE FROM audit_logs WHERE action_code='MODEL_QUALIFICATION_ASSESSED'",
    "DELETE FROM audit_logs WHERE action_code='ML_READINESS_THRESHOLDS_FROZEN'",
    "UPDATE prediction_observations SET id='replay' WHERE id='o1'",
    "UPDATE data_lineage_records SET version=2 WHERE id='l2'",
    "UPDATE data_lineage_records SET verified_by='d' WHERE id='l3'",
    "UPDATE prediction_observations SET actual_capture_method='MANUAL_NOTE' WHERE id='o5'",
    "UPDATE prediction_observations SET actual_value=NULL",
    "UPDATE production_batches SET status='draft' WHERE id='b1'",
    "DELETE FROM data_usage_links WHERE lineage_id='l1'",
    ...(engine ? [
      "UPDATE ml_engine_runs SET status='INTERRUPTED' WHERE id=51",
      "UPDATE ml_engine_runs SET status='FAILED' WHERE id=50",
      "UPDATE ml_engine_threshold_registrations SET config_sha256='bad'",
      "UPDATE prediction_observations SET ood_flag=1 WHERE id='o3'",
    ] : [
      "UPDATE users SET is_active=0 WHERE id=21",
      "UPDATE governance_acl_grants SET revoked_at='revoked' WHERE action='ACTIVATE'",
      "UPDATE governance_acl_grants SET revoked_at='revoked' WHERE action='VALIDATE'",
      "UPDATE governance_acl_grants SET id='regrant' WHERE action='APPROVE'",
      "DELETE FROM audit_logs WHERE action_code='GOVERNANCE_ACCESS_GRANTED'",
    ]),
  ].forEach(reject);
  return pin.qualificationReceipt;
}

app.whenReady().then(() => {
  const database=require('../dist/main/database'), original=database.getDatabase;
  const {bindSecurityProfileResolver} = require('../dist/main/ipc-capabilities');
  let db;
  try {
    for (const engine of [false,true]) {
      db=new Database(':memory:');
      database.getDatabase=()=>db;
      bindSecurityProfileResolver(()=>engine?'single_user':'controlled');
      const read=project(db,engine);
      const receipt=verify(db,engine,read);
      const bytes=db.serialize();
      db.close();
      db=new Database(bytes);
      db.pragma('query_only=ON');
      assert.equal(read(pc)?.qualificationReceipt,receipt,'same signed version after reopen');
      db.pragma('query_only=OFF');
      db.exec("UPDATE model_training_runs SET lineage_status='revoked'");
      const revoked=db.serialize();
      db.close();
      db=new Database(revoked);
      db.pragma('query_only=ON');
      assert.equal(read(pc),null,'revocation survives reopen, no cached grant');
      db.close();
    }
    console.log('R54 synthetic reader only: explicit version, approvals, ledger, revocation, reopen');
  } finally { if(db?.open)db.close(); database.getDatabase=original; }
}).then(()=>app.exit(0),error=>{console.error(error.stack||error);app.exit(1);});
