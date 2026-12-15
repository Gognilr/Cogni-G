'use strict';
// 最终统一验收：编译后的生产筛查、先验、报告和内存库；版本、会话和本机侧车是抽象替身。
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const raw = new DatabaseSync(':memory:');
const db = { exec: sql => raw.exec(sql), prepare: sql => raw.prepare(sql),
  transaction: fn => () => {
    raw.exec('BEGIN');
    try { const value = fn(); raw.exec('COMMIT'); return value; }
    catch (e) { raw.exec('ROLLBACK'); throw e; }
  } };
function stub(file, exports) {
  const key = require.resolve('../dist/' + file);
  require.cache[key] = { id:key, filename:key, loaded:true, exports };
}
let actor = true, entitled = true, production = true, approved = true, assessment = 'qa', generation = 'model-A';
let receipt = 'b'.repeat(64);
let controller = new AbortController(), calls = 0, fault = '';
const registry = () => ({ id: 4, status:'active', process_code:'P', model_version:'V1', training_run_id:generation,
  activated_at:'2026-01-01', evidence_sha256:'a'.repeat(64) });
stub('main/database', { getDatabase: () => db });
stub('main/logger', { makeLogger: () => ({warn() {}}) });
stub('main/ipc-context', { getSessionEndSignal: () => controller.signal, getCurrentUser: () => actor ? {id:1} : null,
  getIsAuthenticated: () => actor });
stub('main/entity-access-guard', { assertEntityAccess: (_a,kind,id) => {
  if (!entitled && kind === 'task' && id === 1) throw new Error('denied');
} });
stub('repositories/settings-repository', { settingsRepository: { get: () => null } });
stub('repositories/audit-repository', { auditRepository:{writeAuditLog(){}} });
stub('repositories/process-repository', { processRepository:{getTaskDetail:id => ({ id })} });
for (const name of ['graph','task']) stub('repositories/'+name+'-repository',{});
for (const name of ['economic-calc-service','run-manifest-service','workflow-service','scaleup-field-mapping-service',
  'data-provenance-service','task-value-evidence-service']) stub('services/'+name,{});
stub('services/runtime-mode-service', {isProductionMode:() => production});
stub('services/outbound/scaleup-deduction-license-guard', {assertScaleupDeductionLicense() {}});
stub('services/ml-model-eligibility', {qualifiedLocalModel: pc => approved && pc === 'P' ? {...registry(),qualificationReceipt:receipt} : null,
  resolveActiveQualifiedModel: () => ({eligible:true, model:registry()})});
stub('services/model-qualification-service', {modelQualificationService:{latest: () => ({
  id:assessment, model_registry_id:4, qualification_status:'QUALIFIED',
  engineering_complete:true, evidence_complete:true, missing_evidence:[]
})}});
stub('services/model-registry-service', {modelRegistryService:{verifyRegisteredModel: () => ({
  registry:registry(), evidence:{job:{training_config_json:JSON.stringify({
    feature_field_codes:['x','y'],target_field_codes:['a','b','elsewhere']
  })}}
})}});
stub('services/ml-task-feature-context', {recordLocalFeatureOverrides(){},buildFeatureContext: () => ({
  process_code:'P',features:{x:2,y:4},labels:{a:10,b:10}
})});
stub('services/task-context-builder', {taskContextBuilder:{build: () => ({
  layer3_process_dynamic:[{stages:[{units:[{metrics:[
    {field_code:'x',actual_value:2},{field_code:'y',actual_value:4}
  ]}]}]}]
})}});
stub('services/ml-bridge-service', {mlBridgeService:{
  isModelLoadedForProcess: async () => true,
  predictEphemeral: async ({task_id,context_json}, pin) => {
    assert.equal(task_id,1);
    const [x,y] = context_json.layer3_process_dynamic[0].stages[0].units[0].metrics.map(m => m.actual_value);
    if (pin) {
      calls++; pin.confirm(); assert.equal(pin.trainingRunId,generation); assert.equal(pin.processCode,'P');
      if (fault === 'logout') { controller.abort(); controller = new AbortController(); }
      if (fault === 'switch') generation = 'model-B';
      pin.confirm();
    }
    const predictions = [['a',10+2*(x-2)],['b',10-2*(x-2)+3*(y-4)],['elsewhere',y*1000]]
      .filter(([field])=> !(pin && fault==='missing' && field==='b'))
      .map(([field_code,predicted_value])=>({field_code,predicted_value,q10:predicted_value-1,q90:predicted_value+1}));
    return { model_version:generation,served_training_run_id:pin && fault==='version'?'old':generation,
      ood_status:pin && fault==='ood'?'near_boundary':'in_dist', uncertainty_decision:'PREDICT',
      prediction_json:JSON.stringify({source:pin && fault==='fallback'?'formula':'xgboost',predictions}) };
  }
}});
const { semanticSha256Hex } = require('../dist/shared/contracts/canonical-hash');
const schema = require('../dist/services/scaleup-deduction-morris-schema');
const {refreshScaleupMlPrior,buildScaleupContextBlock} = require('../dist/services/scaleup-deduction-outbound');
const {getDeductionReport,buildDeductionReport} = require('../dist/services/scaleup-deduction-report');
const {readDeductionMorris} = require('../dist/services/scaleup-deduction-morris');
db.exec(`
  PRAGMA foreign_keys=ON;
  CREATE TABLE analysis_tasks(id INTEGER PRIMARY KEY,process_code,task_type,is_archived,task_status,task_name);
  INSERT INTO analysis_tasks VALUES (1,'P','standard',0,'result_generated','Base'),
    (2,'T','scale_up_deduction',0,'result_generated','A'), (3,'T','scale_up_deduction',0,'result_generated','B');
  CREATE TABLE scaleup_projects(id,status); INSERT INTO scaleup_projects VALUES(1,'active');
  CREATE TABLE scaleup_deduction_tasks(task_id INTEGER PRIMARY KEY,project_id,from_level,to_level,
    from_process_code,to_process_code,base_task_id,scale_ratio,extrapolation_exceeded,unmapped_count,
    mapping_snapshot_json,mapping_snapshot_sha256,ml_prior_status,ml_prior_json,created_at);
  CREATE TABLE task_process_metric_values(id,task_id,field_code,actual_value);
  CREATE TABLE task_raw_material_metric_values(id,task_id,field_code,value_number);
  CREATE TABLE task_stage_result_values(id,task_id,result_code,current_value_number);
  CREATE TABLE task_product_result_values(id,task_id,field_code,actual_value_number);
  CREATE TABLE field_dictionary(field_code,field_name,unit);
  CREATE TABLE recommendations(id,task_id,action_target_code,action_target_name,action_direction,
    suggested_range_min,suggested_range_max,unit,risk_level,expert_decision_status);
  CREATE TABLE execution_feedbacks(id,task_id,feedback_time,actual_result_summary,actual_execution_note,deviation_reason,actual_values_json);
`);
schema.upScaleupMorrisRuns(db);
const pairs = [['a',10],['b',10],['x',2],['y',4]];
const snap = {from_process_code:'P',to_process_code:'T',carried:pairs.map(([fc],i)=>({
  from_field_code:fc,to_field_code:'map_'+fc,layer:i<2?'product':'process'
})),basis_values_sha256:semanticSha256Hex('scaleup.deduction-basis-values',pairs.map(([fc,v])=>['map_'+fc,v]))};
for (const [i,[fc,v]] of pairs.entries()) {
  db.prepare('INSERT INTO field_dictionary VALUES(?,?,NULL)').run('map_'+fc,'Label '+fc);
  const table = i<2?'task_product_result_values':'task_process_metric_values';
  for (const id of [1,2,3]) db.prepare('INSERT INTO '+table+' VALUES(?,?,?,?)').run(i,id,id===1?fc:'map_'+fc,v);
}
for (const id of [2,3]) db.prepare("INSERT INTO scaleup_deduction_tasks VALUES(?,1,'lab','pilot','P','T',1,2,0,0,?,?,NULL,NULL,'now')")
  .run(id,JSON.stringify(snap),semanticSha256Hex('scaleup.deduction-mapping-snapshot',snap));
const count = id => db.prepare('SELECT count(*) AS n FROM scaleup_morris_runs WHERE task_id=?').get(id).n;
const refresh = async id => {
  const prior = await refreshScaleupMlPrior(id);
  await new Promise(resolve=>setImmediate(resolve));
  return prior;
};
(async () => {
  approved=false; await refresh(2); assert.equal(calls,0); assert.equal(getDeductionReport(2).morris,null);
  approved=true; const first = await refresh(2), a = getDeductionReport(2).morris;
  assert.equal(a.run_id,first.morris_run_id); assert.equal(a.targets.length,2);
  assert.equal(a.targets[0].effects[0].name,'Label x'); assert.equal(a.targets[1].effects[0].name,'Label y');
  assert.ok(a.targets[0].effects[0].mu_star>0 && a.targets[1].effects[1].mu_star>0);
  assert.ok(!JSON.stringify(a).includes(receipt));
  assert.equal(calls,16); assert.equal(count(2),1);
  assert.ok(!JSON.stringify(buildScaleupContextBlock(2)).includes(a.run_id));
  assert.ok(!JSON.stringify(buildScaleupContextBlock(2)).includes('mu_star'));
  const doc = buildDeductionReport(2,a.run_id).html;
  assert.ok(doc.includes(a.run_id) && doc.includes('Label a') && doc.includes('Label b') && !doc.includes('elsewhere'));
  await refresh(3); const other = getDeductionReport(3).morris;
  assert.notEqual(a.run_id,other.run_id);
  assert.equal(readDeductionMorris(3,JSON.stringify(first)),null);
  await refresh(2); assert.equal(count(2),2); assert.equal(count(3),1);
  assert.equal(getDeductionReport(3).morris.run_id,other.run_id);
  assert.notEqual(getDeductionReport(2).morris.run_id,a.run_id);
  assert.throws(()=>buildDeductionReport(2,a.run_id),/已变更/);
  assert.equal(readDeductionMorris(2,JSON.stringify(first)),null);
  assert.throws(()=>db.exec("UPDATE scaleup_morris_runs SET training_run_id='wrong'"),/IMMUTABLE/);
  for (const change of [()=>{actor=false;},()=>{entitled=false;},()=>{production=false;},()=>{approved=false;},
    ()=>{assessment='new';},()=>{generation='new';},()=>{receipt='c'.repeat(64);},()=>{receipt='';}]) {
    change(); assert.equal(getDeductionReport(2).morris,null);
    actor=entitled=approved=production=true; assessment='qa'; generation='model-A'; receipt='b'.repeat(64);
  }
  for (fault of ['missing','ood','fallback','version','switch','logout']) {
    await refresh(2); assert.equal(count(2),2,fault); assert.equal(getDeductionReport(2).morris,null,fault);
    generation='model-A';
  }
  db.exec('DELETE FROM analysis_tasks WHERE id=3'); assert.equal(count(3),0); assert.equal(count(2),2);
  db.exec(schema.SCALEUP_MORRIS_RUNS_REVERSE_SQL); schema.upScaleupMorrisRuns(db);
  assert.equal(count(2),0); assert.equal(getDeductionReport(2).morris,null);
  raw.close();
})().catch(e=>{console.error(e);process.exitCode=1;});
