'use strict';
// 06-N: run the real compiled champion comparison against synthetic validation
// facts. No qualifications, registry activation or production model writes.
const assert=require('node:assert/strict');
const { DatabaseSync }=require('node:sqlite');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const db=new DatabaseSync(':memory:');
try {
  db.exec("CREATE TABLE ml_model_registry(id INTEGER PRIMARY KEY,process_code,status,training_run_evidence_id,created_by_user_id,model_version,activated_at);"+
    "INSERT INTO ml_model_registry VALUES (1,'P','active',10,7,'old','2025-01-01'), (2,'P','approved',20,7,'new',NULL);"+
    'CREATE TABLE model_training_runs(id INTEGER PRIMARY KEY,process_code,training_config_json);'+
    'CREATE TABLE model_qualifications(id,model_registry_id,qualification_status,evidence_complete,updated_at);'+
    'CREATE TABLE model_validation_runs(id,model_registry_id,validation_type,dataset_snapshot_id,metrics_json,pass,executed_at,executed_by_user_id);');
  const js=fs.readFileSync(path.resolve(__dirname,'../dist/services/champion-challenger-service.js'),'utf8');
  const exports={};
  function mock(name){
    if(name==='../main/database')return {getDatabase:()=>db};
    if(name==='crypto'||name==='node:crypto')return require(name);
    if(name==='../shared/contracts/champion-challenger')return require('../dist/shared/contracts/champion-challenger');
    return {};
  }
  vm.runInNewContext(js,{exports,require:mock},{filename:'champion-challenger-service.js'});
  const service=exports.championChallengerService;
  let record;
  service.persistAssessment=assessment=>{record=assessment;};
  const declared=(id,targets,pc='P')=>db.prepare('INSERT OR REPLACE INTO model_training_runs VALUES (?,?,?)')
    .run(id,pc,JSON.stringify({target_field_codes:targets}));
  const batch=(id,mae,ref='holdout',pass=1,user=7,extra={})=>{
    db.prepare("DELETE FROM model_validation_runs WHERE model_registry_id=? AND validation_type='BATCH_HOLDOUT'").run(id);
    fact(id,'BATCH_HOLDOUT',{mae_by_target:mae,...extra},ref,pass,user);
  };
  function fact(id,kind,metrics,ref='ref',pass=1,user=7){
    db.prepare('INSERT INTO model_validation_runs VALUES (?,?,?,?,?,?,?,?)')
      .run(id+kind,id,kind,ref,JSON.stringify(metrics),pass,'2025-01-05',user);
  }
  const compare=()=>{
    record=undefined;
    const result=service.evaluate(2);
    assert.equal(record,result);
    assert.equal(result.decision,'BLOCKED','no qualification issued by this fixture');
    assert.ok(result.reason_codes.includes('QUALIFICATION_NOT_QUALIFIED'));
    return result.gate_results;
  };
  const shadow={sample_count:30,failure_rate:0,constraint_violation_rate:0,recommendations_written:0,same_snapshot:true};
  const a={A:1,B:0},b={A:0.9,B:0};
  declared(10,['A','B']);declared(20,['B','A']);
  batch(1,a);batch(2,b);
  fact(2,'TIME_HOLDOUT',{mae_by_target:b});fact(2,'ENGINEERING_TOLERANCE',{});
  fact(2,'OOD',{observed_ood_rate:0});fact(2,'SHADOW',shadow);
  const before=compare();
  for(const name of ['approval','comparison','shadow','constraints','ood'])assert.equal(before[name].passed,true,name);
  for(const bad of [{A:0.9},{A:0.9,B:null},{A:0.9,B:-1},{A:0.9,B:0,C:0},{A:0.9,B:0.001}]){
    batch(2,bad);assert.equal(compare().comparison.passed,false);
  }
  batch(2,b,'holdout',1,7,{metrics_by_target:{mae:{A:0.9,B:1}}});
  assert.equal(compare().comparison.passed,false);
  batch(2,b);
  for(const args of [[{A:1}],[a,'other'],[a,'holdout',0],[a,'holdout',1,null]]){
    batch(1,...args);assert.equal(compare().comparison.passed,false);
  }
  batch(1,a);
  for(const fields of [[],['A'],['A','A'],['A','B','C'],['B',' A'],null]){
    declared(20,fields);assert.equal(compare().comparison.passed,false);
  }
  declared(20,['B','A'],'elsewhere');assert.equal(compare().comparison.passed,false);
  declared(20,['B','A']);assert.equal(compare().comparison.passed,true);
  db.exec("UPDATE ml_model_registry SET status='candidate' WHERE id=2");
  assert.equal(compare().approval.passed,false);
  assert.ok(record.reason_codes.includes('CANDIDATE_NOT_APPROVED'));
  console.log('PASS T10 BOTH DECLARATIONS AND BATCH REFERENCE');
  const change=db.prepare('UPDATE model_validation_runs SET metrics_json=? WHERE validation_type=?');
  for(const [patch,gate] of [[{failure_rate:-0.2},'shadow'],[{constraint_violation_rate:-1},'constraints'],
    [{sample_count:30.25},'shadow'],[{sample_count:0},'shadow'],[{recommendations_written:1},'shadow']]){
    change.run(JSON.stringify({...shadow,...patch}),'SHADOW');
    assert.equal(compare()[gate].passed,false,JSON.stringify(patch));
  }
  change.run(JSON.stringify(shadow),'SHADOW');
  change.run(JSON.stringify({observed_ood_rate:-0.05}),'OOD');
  assert.equal(compare().ood.passed,false);
  assert.equal(db.prepare('SELECT count(*) n FROM model_qualifications').get().n,0);
  console.log('PASS T10 INVALID OBSERVATION RATES AND NO ACTIVATION');

  // 06-AG: inconsistent aliases and missing target evidence must not look like successful subgates.
  change.run(JSON.stringify({observed_ood_rate:0}),'OOD');
  const errors={abs_error_p95_by_target:{A:0.1,B:0},tolerance_by_target:{A:0.1,B:0.01},p95_missing_targets:[]};
  const time={mae_by_target:b,d1_missing:[]};
  const cases=[
    ['TIME_HOLDOUT','time_holdout',time,
      [{mae_by_target:{A:1}},{mae_by_target:{A:1,B:null}},{mae_by_target:{A:1,B:0,C:1}},
        {...time,d1_missing:['B']},{...time,metrics_by_target:{mae:{A:0.4,B:0}}}],
      [time,{metrics_by_target:{mae:b}},{metrics_by_target:b}]],
    ['ENGINEERING_TOLERANCE','engineering_tolerance',errors,
      [{},{max_abs_error_by_target:{A:0}},{...errors,abs_error_p95_by_target:{A:0.1,B:-1}},
        {...errors,p95_missing_targets:['A']},{...errors,tolerance_by_target:{A:0.1}},
        {...errors,tolerance_by_target:{A:0.09,B:0.01}},{...errors,tolerance_by_target:{A:0.1,B:'0.01'}}],
      [errors,{max_abs_error_by_target:b},{abs_error_p95_by_target:b}]],
    ['OOD','ood',{observed_ood_rate:0},
      [{observed_ood_rate:0,ood_rate:1},{observed_ood_rate:'0',ood_rate:0}],
      [{observed_ood_rate:0,ood_rate:0},{ood_rate:0}]],
    ['SHADOW','shadow',shadow,
      [{n:0},{n:30,observations:31},{shadow_failure_rate:1},{constraint_violations_rate:1},
        {snapshot_match:false},{recommendation_writes:1},{sample_count:null,n:30}].map(p=>({...shadow,...p})),
      [{...shadow,n:30,observations:30,snapshot_match:true,recommendation_writes:0},
        {observations:30,shadow_failure_rate:0,constraint_violations_rate:0,snapshot_match:true,recommendation_writes:0}]]
  ];
  const bad=[],counts=[0,0];
  for(const [type,name,base,negative,positive] of cases){
    for(const [wanted,list] of [[false,negative],[true,positive]])for(const metrics of list){
      change.run(JSON.stringify(metrics),type);
      const gates=compare();
      if(gates[name].passed!==wanted || (!wanted && !record.reason_codes.includes('VALIDATION_EVIDENCE_MISSING'))) bad.push(name);
      counts[Number(wanted)]++;
    }
    change.run(JSON.stringify(base),type);
  }
  assert.deepEqual(bad,[],'bad facts passed or valid facts lost: '+JSON.stringify(bad));
  batch(1,a,'holdout',1,7,{d1_missing:['A']});assert.equal(compare().comparison.passed,false);
  batch(1,a);batch(2,b,'holdout',1,7,{d1_missing:['B']});assert.equal(compare().batch_holdout.passed,false);
  batch(2,b);assert.equal(compare().comparison.passed,true);
  assert.equal(db.prepare('SELECT count(*) n FROM model_qualifications').get().n,0);
  console.log('PASS 06-AG',counts,'+ both D1 missing markers; no qualification or activation.');
} finally { db.close(); }
