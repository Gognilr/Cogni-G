// T10: latest() read projection only. Table and rows are synthetic and in memory.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const db = require('better-sqlite3')(':memory:');
db.exec('CREATE TABLE model_qualifications (id TEXT, model_registry_id INTEGER, qualification_status TEXT, engineering_complete INTEGER, evidence_complete INTEGER, updated_at TEXT, validation_metrics_json TEXT)');
const src = fs.readFileSync('src/services/model-qualification-service.ts','utf8');
const a=src.indexOf('  latest(modelIdRaw:'), b=src.indexOf('export const modelQualificationService',a);
assert(a>0&&b>a);
const js=ts.transpileModule('class Reader {\n'+src.slice(a,b)+'\nreturn new Reader();',{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText;
const reader=new Function('getDatabase','positiveId','SHADOW_MIN_OBSERVATIONS_PER_TARGET','SHADOW_MIN_DISTINCT_BATCHES','DEFAULT_CHAMPION_CRITERIA',js)(()=>db,n=>n,10,2,{max_shadow_failure_rate:0.02});
const d1={passed:true,required:true,missing:[],training_source:{production_grade:true},
  derivation_source:'IMMUTABLE_TRAINING_RECEIPT_AND_FROZEN_THRESHOLD'};
let failure=0, count=0;
const insert=db.prepare("INSERT INTO model_qualifications VALUES(?,7,'QUALIFIED',1,1,'2026-01-01',?)");
function check(name,partial,expected) {
  count++;
  const json=JSON.stringify({missing_evidence:[],D1_BACKTEST:d1,...partial});
  insert.run(String(count),json);
  try{
    const before=db.prepare('SELECT total_changes() n').get().n;
    const row=reader.latest(7);
    assert.equal(row.id,String(count));assert.equal(row.qualification_status,'QUALIFIED');
    assert.equal(db.prepare('SELECT validation_metrics_json FROM model_qualifications WHERE id=?').get(String(count)).validation_metrics_json,json);
    assert.equal(db.prepare('SELECT total_changes() n').get().n,before);
    expected(row);
  }catch(e){failure++;console.error('FAIL',name,e.message.slice(0,100));}
}
assert.equal(reader.latest(7),null);
check('complete',{},row=>{assert.equal(row.gate_results.D1_FORMAL,true);assert.deepEqual(row.missing_evidence,[]);});
for(const malformed of [undefined,null,{},[false],[null,'a'],['a']])
  check('missing list '+JSON.stringify(malformed),{missing_evidence:malformed},row=>assert(row.missing_evidence.length>0));
for(const scope of [{required:false},{required:undefined},{required:'true'},{training_source:{production_grade:false}},
  {training_source:null},{derivation_source:'unknown'},{missing:['x']},{missing:null},{passed:false}])
  check('scope '+JSON.stringify(scope),{D1_BACKTEST:{...d1,...scope},D1_FORMAL:{passed:true}},row=>{
    assert.equal(row.gate_results.D1_FORMAL,false);
    if(scope.required===false)assert.equal(row.gate_results.D1_BACKTEST,true);
  });
for(const value of [null,{passed:'true'},{}])
  check('invalid shadow '+JSON.stringify(value),{CURRENT_SHADOW:value},row=>assert.equal(row.gate_results.CURRENT_SHADOW,false));
check('no shadow declaration',{},row=>assert(!Object.hasOwn(row.gate_results,'CURRENT_SHADOW')));

// The ledger aggregates and pinned epoch proof are persisted by two distinct readers.
// A true flag from one cannot erase contradictory evidence in this same receipt.
const criteria={target_fields:['A','B'],min_verified_labels_per_target:20,min_independent_batches:3,min_interval_coverage:0.75,max_ood_rate:0.1};
const target=field=>({target_field_code:field,attempts:20,failed:0,observed:20,batches:3,with_interval:20,covered:15,coverage:0.75,mae:0,ood_judged:20,ood_flagged:2});
const epoch=field=>({field,attempts:20,failed:0,measured:20,batches:3,intervals:20,covered:15,coverage:0.75,oodJudged:20,oodFlagged:2,excludedSource:1,excludedCapture:0,pending:0,failureRate:0,oodRate:0.1,gaps:[]});
const good={passed:true,derivation_source:'CURRENT_MODEL_SHADOW_LEDGER',per_target:[target('B'),target('A')],
  epoch_audit:{state:'OBSERVATION_CHECKS_MET',targets:[epoch('A'),epoch('B')]},failure_rate:0,ood_rate:0.1};
function shadow(name,mutate,expected=false){
  const fixture=structuredClone({CURRENT_SHADOW:good,ml_readiness_configuration:criteria});
  const g=fixture.CURRENT_SHADOW;
  mutate(g,g.per_target[0],g.epoch_audit.targets[1],fixture.ml_readiness_configuration,fixture);
  check(name,fixture,row=>assert.equal(row.gate_results.CURRENT_SHADOW,expected));
}
shadow('two targets, independent order, exact cutoffs',()=>{},true);
shadow('pending and unverified excluded', (g,t,e)=>{t.attempts=e.attempts=t.ood_judged=e.oodJudged=22;e.excludedCapture=e.pending=1;e.oodRate=2/22;g.ood_rate=4/42;},true);
shadow('failure at ceiling', (g,t,e)=>{t.attempts=e.attempts=50;t.ood_judged=e.oodJudged=49;t.failed=e.failed=1;e.pending=29;e.oodRate=2/49;e.failureRate=1/50;g.ood_rate=4/69;g.failure_rate=1/70;},true);
for(const [name,fn] of Object.entries({
  bare:(g,t,e,c,f)=>f.CURRENT_SHADOW={passed:true},missingFreeze:(g,t,e,c,f)=>delete f.ml_readiness_configuration,
  weakSource:g=>g.derivation_source='UNKNOWN',badState:g=>g.epoch_audit.state='TARGET_GAPS',noEpoch:g=>g.epoch_audit=null,
  hiddenGap:(g,t,e)=>e.gaps=['LOW_COVERAGE'],badGap:(g,t,e)=>e.gaps=null,
  extraTarget:(g,t,e,c)=>c.target_fields.push('C'),duplicate:(g,t)=>t.target_field_code='A',badEpoch:(g,t,e)=>e.field='A',
  unregistered:(g,t,e)=>t.target_field_code=e.field='C',ambiguous:(g,t,e,c)=>c.target_fields=['A','A'],
  missingStats:g=>g.per_target.pop(),noEpochRows:g=>g.epoch_audit.targets=[],
  higherCount:(g,t,e,c)=>c.min_verified_labels_per_target=21,moreBatches:(g,t,e,c)=>c.min_independent_batches=4,
  highThreshold:(g,t,e,c)=>c.min_interval_coverage=0.76,lowLimit:(g,t,e,c)=>c.max_ood_rate=0.09,
  stringLimit:(g,t,e,c)=>c.max_ood_rate='0.1',coverageMismatch:(g,t)=>t.coverage=1,
  partialInterval:(g,t,e)=>{t.with_interval=e.intervals=19;t.coverage=e.coverage=15/19;},
  lowCoverage:(g,t,e)=>{t.covered=e.covered=14;t.coverage=e.coverage=0.7;},
  hiddenPending:(g,t,e)=>e.pending=1,impossible:(g,t,e)=>t.batches=e.batches=21,negative:(g,t,e)=>e.excludedCapture=-1,
  fractional:(g,t,e)=>t.batches=e.batches=3.3,epochFailed:(g,t,e)=>e.failed=1,
  epochFraction:(g,t,e)=>e.coverage=1,noOOD:(g,t,e)=>e.oodJudged=0,overOOD:(g,t)=>t.ood_flagged=21,
  epochRate:(g,t,e)=>e.oodRate=null,wrongRate:g=>g.ood_rate=0,wrongFailures:g=>g.failure_rate=0.01,
  overFailures:(g,t,e)=>{t.failed=e.failed=1;t.attempts=e.attempts=21;e.failureRate=1/21;g.failure_rate=1/41;},
  invalidCount:(g,t,e)=>t.failed=e.failed='0',wrongDenominator:(g,t,e)=>{e.attempts++;e.pending++;},
}))shadow(name,fn);
for(const reasons of [null,'none',[],['EXCLUDED_SOURCE']])check('formal source '+JSON.stringify(reasons),
  {D1_BACKTEST:{...d1,training_source:{production_grade:true,reasons}}},row=>assert.equal(row.gate_results.D1_FORMAL,Array.isArray(reasons)&&reasons.length===0));
db.close();
console.log('T10 formal read proof',count-failure,'/',count);
if(failure)process.exitCode=1;
