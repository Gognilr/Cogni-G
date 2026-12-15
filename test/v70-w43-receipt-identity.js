'use strict';
// Q209: synthetic metrics only. Never train, load a model, write a receipt or activate anything.
const assert = require('node:assert/strict');
const {registrableMetrics: shape} = require('../dist/services/formal-training-run-service');
const {assessProductionBacktest: assess} = require('../dist/services/ml-production-backtest');
const mode='time_rolling_batch';
const target={r2:0,validation_mode:mode,validation_available:true,skill_score:0.1,
  previous_value_baseline:{available:true,skill_score:0.2}};
const artifacts={snapshot_path:'/synthetic/snapshot',model_meta:'/synthetic/meta',
  scaler:'/synthetic/scaler',models:['/synthetic/m1','/synthetic/m2']};
const legacy={version_id:8,training_run_id:'trial',sample_count:80,target_count:2,validation_mode:mode,artifacts};
const targetMetrics={Y1:target,Y2:{...target,r2:-0.2}};
const interval={calibrated:true,status:'available',split_mode:mode,calibration_n:40,evaluation_n:40,empirical_coverage:0.85};
const interval_calibration={Y1:interval,Y2:{...interval}};
const generation={generation_id:'trial',contract_version:2,schema_revision:1,schema_hash:'a'.repeat(64),process_code:'scope'};
const version={...legacy,metrics:targetMetrics,interval_calibration,process_code:'scope',model_generation:generation};
const input={trainingRunId:'trial',targetMetrics,version,sampleCount:80};
const expected=['Y1','Y2'];
let n=0,failed=0;
function check(name,fn){
  n++;try{fn();}catch(e){failed++;console.error('FAIL',name,e.message.slice(0,90));}
}
function refused(result) {
  assert.equal(result.artifactPaths,null);assert.equal(result.metrics.status,undefined);
  assert.equal(result.metrics.version,undefined);assert.equal(result.metrics.Y1,undefined,'never keep unbound flat metrics');
}
for (const [name,patch] of [
  ['count disagrees',{target_count:3}],['invalid count',{target_count:null}],['coerced count',{target_count:'2'}],
  ['zero version',{version_id:0}],['unsafe version',{version_id:Number.MAX_SAFE_INTEGER+1}],
  ['null count',{sample_count:null}],['zero samples',{sample_count:0}],['fractional samples',{sample_count:7.5}],
  ['invalid path',{artifacts:{...artifacts,model_meta:' '}}],['missing model',{artifacts:{...artifacts,models:['a','']}}],
  ['non-text model',{artifacts:{...artifacts,models:['a',7]}}]
]) check(name,()=>refused(shape({...input,version:{...version,...patch}})));
for(const [name,metrics] of [
  ['partial',{Y1:target}],['invalid metric',{Y1:target,Y2:{r2:NaN}}],
  ['reserved',{Y1:target,version:target}],['reserved status',{Y1:target,status:target}],
  ['spaced',{Y1:target,'Y2 ':target}],['split disagreement',{Y1:target,Y2:{...target,validation_mode:'time_rolling'}}]
]) check(name,()=>refused(shape({...input,targetMetrics:metrics})));
check('missing declarations cannot be reconstructed from an unrelated status',()=>{
  const {sample_count,target_count,...partial}=version;
  refused(shape({...input,version:partial}));
  refused(shape({...input,version:partial,sampleCount:0}));
  refused(shape({...input,version:legacy}));
  refused(shape({...input,version:{...legacy,interval_calibration}}));
});
check('an incomplete declaration cannot look complete after selecting a smaller target set',()=>{
  const result=shape({...input,version:{...version,target_count:3}});
  assert.equal(result.metrics.version,undefined);
});
for(const [name,delta] of [
  ['no archive',null],['missing metrics',{metrics:undefined}],['missing calibration',{interval_calibration:undefined}],
  ['missing generation',{model_generation:undefined}],['wrong run',{training_run_id:'other'}],
  ['wrong generation',{model_generation:{...generation,generation_id:'other'}}],
  ['wrong process',{process_code:'other'}],['damaged hash',{model_generation:{...generation,schema_hash:'bad'}}],
  ['partial archive',{metrics:{Y1:target}}],['invalid archive',{metrics:{...targetMetrics,Y2:{...target,r2:NaN}}}],
  ['wrong mode',{validation_mode:'random_kfold'}],['wrong target',{interval_calibration:{Y1:interval,Y3:interval}}],
  ['mixed split',{interval_calibration:{...interval_calibration,Y1:{...interval,split_mode:'group_batch'}}}],
  ['false claim',{interval_calibration:{...interval_calibration,Y1:{...interval,calibrated:false}}}],
  ['wrong count',{interval_calibration:{...interval_calibration,Y1:{...interval,calibration_n:'40'}}}]
]) check(name,()=>refused(shape({...input,version:delta&&{...version,...delta}})));
check('same names and counts in a later status must not overwrite archived metrics',()=>{
  const latest={Y1:{...target,r2:-0.4},Y2:{...target,r2:-0.6},added:12,total:80,
    version:{training_run_id:'other'},status:{},interval_calibration:{},foreign:'unbound'};
  const result=shape({...input,targetMetrics:latest});
  assert.deepEqual(result.metrics.status,targetMetrics);
  assert.equal(result.metrics.Y1.r2,0);assert.equal(result.metrics.Y2.r2,-0.2);
  assert.equal(result.metrics.foreign,undefined);assert.equal(result.metrics.total,80);
  assert.deepEqual(result.metrics.version.interval_calibration,interval_calibration);
  assert.deepEqual(result.metrics.version.model_generation,generation);
  assert.equal(result.metrics.interval_calibration,undefined);
  const bad=shape({...input,targetMetrics:latest,version:null});
  assert.deepEqual(bad.metrics,{added:12,total:80});assert.equal(bad.artifactPaths,null);
});
check('exact declaration retains only archived calibration; no in-place mutation',()=>{
  const fixture=input;
  const original=JSON.stringify(fixture);
  const receipt=shape(fixture);
  assert.deepEqual(receipt.metrics.version.interval_calibration,interval_calibration);
  assert.deepEqual(Object.keys(receipt.metrics.status),expected);
  assert.equal(receipt.metrics.status.Y1.r2,0);assert.equal(receipt.metrics.status.Y2.r2,-0.2);
  const removed={...receipt.metrics,version:{...receipt.metrics.version,interval_calibration:undefined}};
  assert.equal(assess(removed,expected,0.8,{registeredTargets:expected}).passed,false);
  assert.equal(assess(receipt.metrics,expected,0.8,{registeredTargets:expected}).passed,true);
  assert.equal(assess(receipt.metrics,expected,0.9,{registeredTargets:expected}).passed,false);
  const drift={...receipt.metrics,version:{...receipt.metrics.version,target_count:3}};
  assert.equal(assess(drift,expected,0.8,{registeredTargets:expected}).passed,false);
  assert.equal(JSON.stringify(fixture),original);
});
console.log('Q209 ENVELOPE',n-failed,'/',n);
if (failed) process.exitCode=1;
