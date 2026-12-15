'use strict';

// Final unified run only: node test/v70-w53-local-comparison.js after building dist.
// Synthetic values, no live grants, model, sidecar, user database or training.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname, '..');
const dist = file => path.join(root,'dist',file);
const { contentSha256: hash } = require(dist('shared/contracts/canonical-hash'));
const sqlite = new DatabaseSync(':memory:');
const previous = new Map();
function stub(file, exports) {
  const id = require.resolve(dist(file));
  previous.set(id,require.cache[id]);
  require.cache[id] = {id,filename:id,loaded:true,exports};
}
let depth = 0;
const db = {
  get inTransaction() { return depth > 0; },
  prepare(sql) { return sqlite.prepare(sql); },
  transaction(fn) {
    return (...args) => {
      const sp = 'bound' + ++depth;
      sqlite.exec('SAVEPOINT ' + sp);
      try { return fn(...args); }
      catch (err) { sqlite.exec('ROLLBACK TO ' + sp); throw err; }
      finally { sqlite.exec('RELEASE ' + sp); depth--; }
    };
  },
};
const anchor = hash({revision:1});
const task = {id:7,process_code:'pc',production_batch_id:'batch'};
const model = {id:3,process_code:'pc',status:'active',training_run_evidence_id:5,training_run_id:'run',
  model_version:'version',qualificationReceipt:hash({epoch:1}),evidence_sha256:'model-proof',dataset_sha256:'dataset'};
const user = {id:23,role:'operator',username:'fixture'};
const session = new AbortController();
let active = model, attempt = 0, bad = '', changes = 0, failManifest = false;
const output = {passed:true,determinate:true,violations:[]};
const detail = {task,process_metric_values:[{field_code:'mv',unit:'u',actual_value:0}],
  product_result_values:[{field_code:'goal',unit:'v',target_value_number:4}]};
const frozen = {process_code:'pc',production_batch_id:'batch',recommendation_id:null,
  facts:[{field_code:'mv',unit:'u',value:0}],anchors:Object.fromEntries(
    ['graph','field_semantics','units','constraints'].map(k => [k,{sha256:anchor,artifact_uid:'rev'}]))};
const pin = {id:'pin',sha:'evidence',current_status:'VALID',frozen_status:'QUALIFIED',frozen_gate:{scope:'BATCH_INPUT'},frozen};
const row = {task_id:7,recommendation_code:'A',recommendation_type:'adjust',goal_type:'technical',goal_text:'goal',
  action_target_type:'metric',action_target_code:'mv',action_target_name:'MV',action_direction:'increase',
  suggested_range_min:1,suggested_range_max:3,unit:'u',priority_level:'medium',risk_level:'low',
  confidence_level:'medium',completion_truncated:0};
function setup() {
  sqlite.exec(`
    CREATE TABLE analysis_tasks(id,process_code,production_batch_id,is_archived);
    INSERT INTO analysis_tasks VALUES (7,'pc','batch',0);
    CREATE TABLE production_batches(id,process_code,status);
    INSERT INTO production_batches VALUES ('batch','pc','confirmed');
    CREATE TABLE artifact_versions(artifact_uid,status,content_sha256,kind);
    INSERT INTO artifact_versions VALUES ('ev','ACTIVE','evidence','EVIDENCE_SNAPSHOT'),('rev','ACTIVE','${anchor}','GRAPH_REVISION');
    CREATE TABLE production_evidence_snapshots(id,task_id,process_code,batch_id,snapshot_sha256,artifact_uid,
      snapshot_contract_version,recommendation_id,superseded_by_snapshot_id);
    INSERT INTO production_evidence_snapshots VALUES ('pin',7,'pc','batch','evidence','ev',2,NULL,NULL);
    CREATE TABLE model_training_runs(id,training_run_id,process_code,dataset_sha256,lineage_status,training_config_json);
    INSERT INTO model_training_runs VALUES (5,'run','pc','dataset','active','{"feature_field_codes":["mv"],"target_field_codes":["goal"]}');
    CREATE TABLE field_dictionary(field_code,field_name,process_code,unit,precision_abs,variable_role,safe_range_min,safe_range_max,max_step_change,is_manipulable);
    INSERT INTO field_dictionary VALUES ('mv','<MV>','pc','u',NULL,'MV',-1,5,4,1),('goal','Y','pc','v',NULL,'CV',0,10,NULL,0);
    CREATE TABLE industrial_limits(enabled,param_code,min_value,max_value,unit);
    CREATE TABLE decision_snapshots(id INTEGER PRIMARY KEY,task_id,snapshot_id,completion_json);
    CREATE TABLE whatif_runs(id INTEGER PRIMARY KEY,task_id,overrides_json,result_json);
    CREATE TABLE decision_run_manifests(id INTEGER PRIMARY KEY,entity_id,task_id,entity_type,algorithm_version,
      evidence_snapshot_id,evidence_snapshot_artifact_uid,model_version,graph_sha256,input_snapshot_sha256);
    CREATE TABLE recommendations(id INTEGER PRIMARY KEY,task_id,recommendation_code,recommendation_type,goal_type,goal_text,
      action_target_type,action_target_code,action_target_name,action_direction,suggested_range_min,suggested_range_max,
      unit,priority_level,risk_level,constraint_notes,risk_notes,evidence_rules_json,evidence_experiences_json,
      evidence_cases_json,evidence_fields_json,model_reasoning_summary,confidence_level,expert_decision_status,
      final_execution_value,expert_feedback_note,block_reason,physics_check_passed,self_check_flag,self_check_violation,
      template_version_id,citations_json,source_provider_id,source_model_name,current_value_at_proposal,
      current_value_unit_at_proposal,current_value_source_table_at_proposal,completion_truncated,created_at,updated_at);
    INSERT INTO recommendations(id,task_id,recommendation_code) VALUES (49,7,'A');
  `);
  stub('main/database',{getDatabase:()=>db});
  stub('main/entity-access-guard',{assertEntityAccess:actor=>assert.equal(actor,user)});
  stub('main/ipc-context',{getCurrentUser:()=>user,getIsAuthenticated:()=>true,getSessionEndSignal:()=>session.signal});
  stub('repositories/process-repository',{processRepository:{getTaskDetail:()=>detail}});
  stub('repositories/audit-repository',{auditRepository:{writeAuditLog:()=>changes++}});
  stub('services/recommendation-action-service',{resolveAuthoritativeCurrentValue:()=>({value:0,unit:'u',sourceTable:'task_process_metric_values'})});
  stub('services/analysis-enrichment-service',{computeTaskInputSha256:hash});
  stub('services/artifact-version-service',Object.fromEntries(['GraphRevision','FieldSemanticSet','UnitSet','ConstraintSet']
    .map(k => ['compute'+k+'Content',()=>({revision:1})])));
  stub('services/ml-model-eligibility',{qualifiedLocalModel:()=>active});
  stub('services/pinned-production-evidence',{readPinnedProductionEvidence:()=>pin,
    productionActionAdmission:()=>({snapshot_id:'pin',snapshot_sha256:'evidence'})});
  stub('services/governance-service',{governanceService:{resolveResourceScope:()=>({}),assertResourceAccess:()=>({}),assertAccess:()=>({})}});
  stub('services/rule-engine-service',{ruleEngineService:{
    checkMLOutput:(_id,_out,record)=>{assert.equal(record,false);return output;},
    evaluateGlobalConstraints:(_id,record)=>{assert.equal(record,false);return output;},
  }});
  stub('services/runtime-mode-service',{isProductionMode:()=>true});
  stub('services/task-context-builder',{taskContextBuilder:{build:()=>({})}});
  stub('services/whatif-predict-service',{applyNestedOverrides:(ctx,overrides)=>{ctx.mv=overrides.mv;return [];}});
  stub('services/ml-bridge-service',{mlBridgeService:{predictEphemeral:async ({context_json:ctx},expected)=>{
    assert.equal(expected.processCode,'pc'); assert.equal(expected.trainingRunId,'run');
    expected.confirm();
    assert.equal(db.inTransaction,false);
    attempt++;
    const value = 2 + ctx.mv + (bad === 'recheck' && attempt % 2 ? 0.1 : 0);
    return {served_training_run_id:bad === 'run'?'wrong':'run',ood_status:'in_dist',uncertainty_decision:'PREDICT',
      prediction_json:JSON.stringify({source:'xgboost',
        applicability_domain:{level:bad === 'domain' ? 'OUT_OF_DOMAIN' : 'IN_DOMAIN',formal_recommendation_allowed:true},
        predictions:[{field_code:'goal',predicted_value:value,conf_lo:value-1,conf_hi:value+1,
        interval_calibration:{status:'available',calibrated:bad !== 'uncalibrated',split_mode:'time_rolling_batch',empirical_coverage:0.91}}]})};
  }}});
  stub('services/workflow-service',{stableContentSha256:hash});
  stub('services/run-manifest-service',{runManifestService:{
    getById:()=>({snapshot:{integrity_ok:true}}),
    createOn:(database,m)=>{
      assert.equal(database.inTransaction,true);
      assert.equal(m.evidenceSnapshotId,'pin');
      assert.equal(m.evidenceSnapshotArtifactUid,'ev');
      if (failManifest) throw new Error('ROLLBACK_REQUIRED');
      return database.prepare('INSERT INTO decision_run_manifests VALUES (NULL,?,?,?,?,?,?,?,?,?)').run(
        m.entityId,m.taskId,m.entityType,m.algorithmVersion,m.evidenceSnapshotId,m.evidenceSnapshotArtifactUid,m.modelVersion,anchor,hash(m.inputSnapshot)).lastInsertRowid;
    },
  }});
}
async function run() {
  setup();
  const { DecisionResultBinding,readLocalComparisons } = require(dist('services/decision-result-binding'));
  const { comparePoints } = require(dist('services/decision-local-comparison'));
  const { recommendationRepository: repo } = require(dist('repositories/recommendation-repository'));
  const read = () => readLocalComparisons(7,id=>assert.equal(id,1));
  const proposals = [{...row,action_direction:'decrease'},row];
  const save = db.transaction(binding=>{
    repo.saveRecommendations(7,proposals,binding.collect);
    const completion = binding.seal('s',{},'online_local','restored','passed');
    assert.doesNotMatch(completion,/predicted_value|SYSTEM_PREDICTED/);
    db.prepare('INSERT INTO decision_snapshots VALUES (NULL,7,?,?)').run('s',completion);
  });
  active = null;
  await new DecisionResultBinding(7).prepare(proposals);
  assert.equal(attempt,0);
  active = model;
  const binding = new DecisionResultBinding(7);
  await binding.prepare(proposals);
  assert.equal(changes,0,'preview must not write refusals');
  assert.equal(attempt,8);
  failManifest = true;
  assert.throws(()=>save(binding),/ROLLBACK_REQUIRED/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recommendations').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM whatif_runs').get().n,0);
  failManifest = false;
  const final = new DecisionResultBinding(7);
  await final.prepare(proposals);
  save(final);
  const calls = attempt;
  sqlite.exec('PRAGMA query_only=ON');
  const cards = read();
  assert.equal(cards.length,1);
  assert.equal(cards[0].recommendation_id,50);
  assert.deepEqual(cards[0].result.points.map(p=>p.value),[1,2,3,0]);
  assert.equal(cards[0].result.points[1].comparison,'frontier');
  assert.equal(cards[0].result.points[0].comparison,'dominated');
  assert.equal(comparePoints([cards[0].result.points[0]])[0].comparison,'not_compared');
  assert.deepEqual(readLocalComparisons(7,()=>{throw new Error('revoked');}),[]);
  active=null; assert.deepEqual(read(),[]); active=model;
  active={...model,qualificationReceipt:hash({epoch:2})}; assert.deepEqual(read(),[]); active=model;
  active={...model,qualificationReceipt:''}; assert.deepEqual(read(),[]); active=model;
  assert.equal(JSON.stringify(cards).includes(model.qualificationReceipt),false);
  pin.current_status='STALE'; assert.deepEqual(read(),[]); pin.current_status='VALID';
  detail.process_metric_values[0].actual_value=99;
  assert.deepEqual(read(),[]);
  detail.process_metric_values[0].actual_value=0;
  assert.equal(attempt,calls);
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(root,'src/renderer/components/decision-local-comparison.js'),'utf8'),
    {window,t:s=>s,escapeHtml:s=>s.replaceAll('<','&lt;').replaceAll('>','&gt;')});
  const snapshots=db.prepare('SELECT * FROM decision_snapshots').all();
  const render = options => window.renderDecisionLocalComparison(task,[repo.getRecommendationDetail(50)],snapshots,options);
  const options={ok:true,data:{task_id:7,comparisons:cards}};
  const html=render(options);
  assert.equal((html.match(/data-position=/g)||[]).length,4);
  assert.match(html,/&lt;MV&gt;/);
  assert.doesNotMatch(html,/SHADOW_ONLY|<button|<input|onclick|<MV>/);
  assert.equal(render({ok:true,data:{task_id:7}}),'');
  cards[0].result.points.pop();
  assert.equal(render(options),'');
  sqlite.exec("PRAGMA query_only=OFF; UPDATE whatif_runs SET result_json='{}'");
  assert.deepEqual(read(),[]);
  for (bad of ['domain','run','uncalibrated','recheck']) {
    const other = new DecisionResultBinding(7);
    await other.prepare([row]);
    db.transaction(()=>{
      repo.saveRecommendations(7,[row],other.collect);
      const data=JSON.parse(other.seal('reject-'+bad,{},'offline_import','offline','passed'));
      assert.equal(data.decision_binding.rows[0].manifest_id,null,bad);
    })();
  }
}
run().finally(()=>{
  for (const [id,old] of previous) { if(old) require.cache[id]=old; else delete require.cache[id]; }
  sqlite.close();
}).catch(err=>{console.error(err);process.exitCode=1;});
