// T09 · feedback renderer only, synthetic responses. No live capability, storage or training.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const src = fs.readFileSync('src/renderer/pages/page-feedback-center.js','utf8');
const row = {
  task_id:7, recommendation_id:3, before_value:100, recommended_value:110, approved_value:110,
  executed_value:100, observed_value:110, missing_json:'[]', side_effects_json:'[]', training_candidate_id:null
};
function testBed() {
  const rec={id:3,task_id:7,final_execution_value:110,suggested_range_min:110,suggested_range_max:110};
  const elements = {
    effectExecuted3:{value:'100'},effectObserved3:{value:'110'},effectSideEffects3:{value:''},effectStatus3:{},
    effectivenessCards:{}
  };
  function lookup(k){return elements[k.replace(/-3$/,'3')];}
  const f={
    currentUserInfo:{id:1},currentPage:'page-feedback-center',_capModalVersion:0,
    gwAction:x=>x,gwRegisterActions:()=>{}, HumanLabels:{enumLabel:()=>''},
    escapeHtml:String,gwApiErr:(e,fallback)=>e.message||fallback,
    t:(s,a={})=>s.replace(/\{(\w+)\}/g,(_,k)=>String(a[k])),
    events:[], dialog:null, html:'', writes:0, reply:{ok:true,data:{...row}},
    listed:{ok:true,data:[{...row}]},prefill:{ok:true,data:[]},
    showModal:(title,body)=>{f.html=body; f._capModalVersion++; f.dialog={querySelector:s=>lookup(s.slice(1))};},
    closeModal:()=>{f.dialog=null;}, _capOpenModal:()=>f.dialog,
    document:{getElementById:lookup}, showToast:(text,kind)=>f.events.push({text,kind}),
    requestCapabilityToken:async()=>'SYNTHETIC',
    api:{
      recommendation:{listByTask:async()=>[rec]},
      recommendationEffectiveness:{
        list:async()=>f.listed, prefillImported:async()=>f.prefill,
        upsert:async request=>{f.writes++;f.request=request;return f.reply;}
      }
    },
    elements
  };
  f.window=f;
  vm.runInNewContext(src,f);
  f.open=()=>f.recordRecommendationEffectiveness(7);
  f.save=()=>f.saveRecommendationEffectiveness(3);
  return f;
}
async function run() {
  for(const data of [{missing_json:'{'},{missing_json:'null'},{missing_json:'["Wrong"]'},
    {approved_value:105},{executed_value:null},{observed_value:undefined},{executed_value:NaN},
    {training_candidate_id:0},{training_candidate_id:'1'},{missing_json:'["Executed","Executed"]',executed_value:null}]) {
    const f=testBed();f.listed.data=[{...row,...data}];await f.open();
    assert.doesNotMatch(f.html,/证据完整|tag-success/);assert.match(f.html,/记录不一致/);
  }
  for(const listed of [{ok:false},null,{ok:true,data:[row,row]},{ok:true,data:[{...row,task_id:8}]},
    {ok:true,data:[{...row,recommendation_id:4}]}]) {
    const f=testBed();f.listed=listed;await f.open();assert.equal(f.dialog,null);assert.equal(f.events.at(-1).kind,'error');
  }
  for(const edit of [null,{...row,task_id:8},{...row,recommendation_id:8},{...row,observed_value:101},
    {...row,side_effects_json:'["other"]'},{...row,missing_json:'{'},{...row,approved_value:90}]) {
    const f=testBed();await f.open();f.reply.data=edit;await f.save();assert.equal(f.events.at(-1).kind,'error');
  }
  for(const executed of [0,100,105,110]){
    const f=testBed();await f.open();f.elements.effectExecuted3.value=String(executed);f.reply.data.executed_value=executed;
    await Promise.all([f.save(),f.save()]);assert.equal(f.writes,1);assert.equal(f.request.executed_value,executed);
    assert.equal(f.events.at(-1).kind,'warning');assert.match(f.events.at(-1).text,/未确认有训练候选/);
    assert.doesNotMatch(f.html,/证据完整|已进入|tag-success/);assert.match(f.html,/不证明已按建议执行/);
  }
  {
    const f=testBed();await f.open();f.elements.effectExecuted3.value='';
    f.reply.data={...row,executed_value:null,missing_json:'["Executed"]'};
    await f.save();assert.equal(f.request.executed_value,null);assert.match(f.events.at(-1).text,/待补录：实际执行值/);
  }
  for(const bad of ['1kg','0xAF','1e-999','1e999']) {
    const f=testBed();await f.open();f.elements.effectExecuted3.value=bad;await f.save();
    assert.equal(f.writes,0);assert.equal(f.events.at(-1).kind,'error');
  }
  {
    const f=testBed();f.listed.data=[];f.prefill={ok:false};await f.open();
    assert.match(f.html,/预填暂不可用/);assert.doesNotMatch(f.html,/暂无已导入化验/);
    f.requestCapabilityToken=async()=>{f._capModalVersion++;f.dialog=null;return 'SYNTHETIC';};
    f.reply.data.training_candidate_id=17;await f.save();assert.equal(f.writes,1);
    assert.match(f.events.at(-1).text,/#17，未核实审核状态/);assert.doesNotMatch(f.events.at(-1).text,/已进入|通过|有效/);
  }
  for(const change of [f=>f.closeModal(),f=>f.showModal('other','next'),f=>{f.currentUserInfo={id:2};},f=>f['leave_page-feedback-center']()]){
    const f=testBed();await f.open();let resolve;
    f.reply=new Promise(r=>{resolve=r;});const finish=f.save();await new Promise(r=>setImmediate(r));assert.equal(f.writes,1);
    change(f);resolve({ok:true,data:row});await finish;assert.deepEqual(f.events,[]);
  }
  console.log('PASS T09 effect receipt: five values, scope, auth modal, zero, candidate, stale responses');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
