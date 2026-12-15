'use strict';
// 只执行编译后的评分服务、培训页函数；虚构会话及内存替身，禁止打开数据库或真实推演。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
const scenario = {task_id:7,task_code:'TEST',task_name:'synthetic',process_code:'demo',
  adjustable_fields:[{fieldCode:'synthetic_input',currentValue:0}]};
const metric = {field_code:'a',field_name:'同名',unit:'%',actual_value_number:40,target_value_number:60,task_id:7};
let session, detail, prediction, weights, writes;
function reset() {
  session = {id:1,scenario_json:JSON.stringify(scenario),actions_json:'[]'};
  detail = {task:{id:7,process_code:'demo'},product_result_values:[{...metric}],raw_material_metrics:[],process_metric_values:[]};
  writes=0;
  weights=null;
}
const db = {prepare(sql) {
  if (sql.includes('FROM training_sessions WHERE id')) return {get:()=>({...session})};
  if (sql.includes('FROM field_dictionary')) return {get:code=>({
    unit:code==='a'?'%':'g',safe_range_min:0,safe_range_max:code==='a'?100:1000
  })};
  if (sql.startsWith('UPDATE training_sessions SET actions_json')) return {run:actions=>{session.actions_json=actions;session.score_json=session.report_json=null;}};
  if (sql.startsWith('UPDATE training_sessions SET score_json')) return {run:(score,report)=>{writes++;session.score_json=score;session.report_json=report;}};
  throw Error('unexpected DB access');
}};
const fakes = {
  '../main/database':{getDatabase:()=>db},
  '../repositories/process-repository':{processRepository:{getTaskDetail:()=>detail}},
  '../repositories/settings-repository':{settingsRepository:{get:()=>weights}},
  './whatif-service':{}, '../shared/economics-flag':{isEconomicsEnabled:()=>false},
  './whatif-predict-service':{whatIfPredictService:{predict:async()=>prediction,round4:v=>Math.round(v*10000)/10000}}
};
const mod = {};
vm.runInNewContext(read('dist/services/training-service.js'),{exports:mod,require:id=>{
  assert(Object.hasOwn(fakes,id),id); return fakes[id];
}});
const svc = mod.trainingService;
function sample(value=46) {
  return {deltaYield:{a:value-40},predicted:{a:value},baseValues:{a:40},oodFlag:false,
    confidence:0.8,degraded:false,warnings:[],ruleCheck:{passed:true,determinate:true,violations:[]}};
}
async function act(data=sample(),v=1) {
  prediction=data;
  return svc.applyAction(1,{synthetic_input:v});
}
function finish() {
  const result=svc.finishSession(1);
  assert.equal(JSON.stringify(result.report),session.report_json);
  return result.score;
}
async function trial(data,change,v) {
  reset();
  if (change) change(detail);
  await act(data,v);
  return finish();
}
(async()=>{
  reset();
  assert.throws(()=>finish(),/有效推演/);
  assert.equal(writes,0);
  const flat=await trial(sample(40));
  const better=await trial(sample(46));
  const worse=await trial(sample(34));
  assert.equal(flat.quality,50);
  assert.equal(better.quality,53);
  assert.equal(worse.quality,47);
  assert(better.total>flat.total && flat.total>worse.total);
  assert.equal(better.economy,null);
  assert.equal(better.energy,null);
  assert.equal((await trial(sample(34),d=>{d.product_result_values[0].target_value_number=0;})).quality,53);
  assert.equal((await trial(sample(90))).quality,45); // 越过目标后更远，不是越大越好
  const mix=sample();
  mix.deltaYield.b=-60;mix.predicted.b=340;mix.baseValues.b=400;
  const mixed=await trial(mix,d=>d.product_result_values.push({...metric,field_code:'b',unit:'g',actual_value_number:400,target_value_number:0}));
  assert.equal(mixed.quality,53); // 同名不同编码按各自单位先归一
  for (const change of [
    d=>{d.product_result_values[0].unit='g';},
    d=>{d.product_result_values[0].task_id=8;},
    d=>{d.product_result_values[0].target_value_number=null;},
    d=>{d.product_result_values[0].target_value_text='区间';},
    d=>{d.product_result_values[0].target_value_number=110;},
    d=>d.product_result_values.push({...metric}),
    d=>d.product_result_values.push({...metric,field_code:'b',unit:'g'}),
    d=>d.process_metric_values.push({field_code:'a'}),
    d=>{d.task.process_code='other';}
  ]) {
    const absent=await trial(sample(),change);
    assert.equal(absent.quality,null);assert.equal(absent.total,null);
  }
  for (const patch of [{oodFlag:true},{degraded:true},{deltaYield:{}},{baseValues:{a:41}},{predicted:{a:NaN}}]) {
    assert.equal((await trial({...sample(),...patch})).total,null);
  }
  assert.equal((await trial(sample(),null,0)).total,null);
  assert.equal((await trial({...sample(),ruleCheck:{determinate:false,passed:false,violations:[]}})).safety,null);
  reset();
  const hard=sample();
  hard.ruleCheck.passed=false;
  hard.ruleCheck.violations=Array.from({length:13},(_,i)=>({field_code:'dummy',violation_level:i===12?'HARD_VIOLATION':'PASS'}));
  await act(hard);
  for(let i=0;i<6;i++)await act();
  const scoped=finish();
  assert.equal(scoped.safety,75);
  assert.equal(JSON.parse(session.actions_json)[0].result.ruleConsequences[0].level,'HARD_VIOLATION');
  assert.equal(JSON.stringify(scoped.hardSteps),'[1]');
  assert(scoped.total<better.total);
  assert.equal(JSON.parse(session.report_json).action_count,7);
  weights='{"safety":0,"quality":1,"economy":0,"energy":0}';
  assert.equal(finish().total,null);
  reset();
  let resolve;
  const slow=act(new Promise(r=>{resolve=r;}));
  await act(hard);
  resolve(sample()); await slow;
  assert.equal(JSON.parse(session.actions_json).length,2);
  assert.equal(finish().safety,75);
  const ui={window:{},gwRegisterActions:()=>{},gwAction:()=>'',icon:()=>'',fieldText:x=>x,
    escapeHtml:String,t:x=>x,gwEmpty:()=>'',showToast:()=>{},renderTrainingCenter:()=>{}};
  ui.window=ui;
  ui.moduleEnabled=()=>false;
  vm.runInNewContext(read('src/renderer/pages/page-training-center.js'),ui);
  ui._trainingSession={id:1,scenario:{...scenario,adjustable_fields:[]},actions:[]};
  assert.match(ui._trainingRenderSession(),/primary" [^>]*disabled/);
  let attempts=0;
  ui.api={training:{finish:async()=>{attempts++;return null;}}};
  await ui.trainingFinish();
  assert.equal(attempts,0);
  ui._trainingSession.actions=JSON.parse(session.actions_json);
  ui._trainingSession.report=JSON.parse(session.report_json);
  assert.match(ui._trainingRenderSession(),/硬约束违规步骤：1/);
  ui._trainingSession.report.score={safety:null,quality:null,total:null,hardSteps:[]};
  assert.match(ui._trainingRenderSession(),/未评分/);
  console.log('Q171 PASS zero rejected, targets 53/50/47, zero target and units, unknown unscored, hard step 1 safety 75, concurrent append, page');
})().catch(e=>{console.error(e);process.exitCode=1;});
