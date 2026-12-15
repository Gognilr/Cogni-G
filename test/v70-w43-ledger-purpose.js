'use strict';
const assert = require('node:assert/strict');
const {loadRenderer} = require('./helpers/renderer-vm');

async function main() {
  const calls = [];
  let confirm, batchCalls = 0, cleared = 0;
  let row = { model_registry_id:7, target_field_code:'X', created_at:'2026-03-04', predicted_value:0 };
  const observations = {
    listByModel: async (id,limit,purpose) => {
      calls.push(['list',id,limit,purpose]);
      return {ok:true,data:purpose==='SHADOW' ?
        [{...row,id:'s',purpose,data_origin:'IMPORTED',predicted_upper:0}] :
        [{...row,id:'m',purpose,data_origin:'TEST_MANUAL',predicted_lower:0},
         {...row,id:'a',purpose,data_origin:'REAL_PRODUCTION'}]};
    },
    coverage:async(id,target,purpose)=>{
      calls.push(['coverage',id,target,purpose]);
      return {ok:true,data:{total:1,with_interval:1,coverage:0}};
    },
  };
  const vm=loadRenderer(['src/renderer/pages/page-ml-monitor.js'],{
    Boolean,NaN,currentUserInfo:{id:5,role:'admin'},
    window:{api:{modelQualification:{
      readinessProgress:async()=>({ok:true,data:null}),
      activeThresholds:async()=>({ok:true,data:{thresholds:{target_fields:['X']}}})
    },batchLineage:{list:async code=>{
      assert.equal(code,'pc');
      batchCalls++;
      return {ok:true,data:[{id:'p',batch_no:'IN-SCOPE',process_code:'pc'},{id:'q',batch_no:'OTHER-PC',process_code:'other'}]};
    }},predictionObservation:observations,ml:{clearData:async code=>{assert.equal(code,'pc'); cleared++; return {ok:true};}}}},
    gwSelect:o=>o.id+o.options.map(b=>b.label).join(','),gwField:o=>o.control,
    fieldLabel:x=>x,fieldText:x=>x,formatUtcDate:()=>'',showConfirmModal:(msg,cb)=>{confirm={msg,cb};},
    document:{getElementById:()=>null}
  });
  vm.context._mlGovernanceRows=[{id:7,process_code:'pc'}];
  vm.context._mlCurrentProcessCode='other';
  const open=(purpose)=>vm.call('mlPredictionLedger',7,purpose);
  const html=()=>vm.modals.at(-1).body;
  await open('SHADOW');
  assert.match(html(),/仅上界 0/);
  assert.match(html(),/覆盖率 0%/);
  assert.doesNotMatch(html(),/mlPredValue|ml.fillActual|ml.submitPrediction/);
  assert.equal(batchCalls,0);
  await open();
  assert.equal(batchCalls,1);
  assert.match(html(),/仅下界 0/);
  assert.match(html(),/IN-SCOPE/);
  assert.doesNotMatch(html(),/OTHER-PC/);
  assert.match(html(),/手工备忘不作为模型资格或覆盖率证据/);
  assert.equal((html().match(/ml\.fillActual/g)||[]).length,1);
  assert.match(html(),/data-arg="m"/);
  assert.deepEqual(calls,[
    ['list',7,50,'SHADOW'],['coverage',7,undefined,'SHADOW'],
    ['list',7,50,'ANALYSIS'],['coverage',7,undefined,'ANALYSIS']
  ]);
  assert.equal(typeof vm.actions['ml.ledgerPurpose'],'function');
  const list=observations.listByModel,coverage=observations.coverage;
  let resume;
  observations.listByModel=()=>new Promise(resolve=>{resume=resolve;});
  const slow=open();
  observations.listByModel=list;
  await open('SHADOW');
  const n=vm.modals.length;
  resume({ok:true,data:[]});await slow;
  assert.equal(vm.modals.length,n,'stale response cannot replace a newer purpose');
  assert.equal(vm.window._mlLedgerModelId,null);
  observations.listByModel=async()=>{throw new Error('test');};
  await open();
  assert.equal(vm.modals.length,n);
  assert.match(vm.toasts.at(-1).message,/台账读取失败/);
  observations.listByModel=async()=>({ok:true,data:[{...row,purpose:'SHADOW'}]});
  await open();
  assert.equal(vm.modals.length,n);
  observations.listByModel=list;
  observations.coverage=async()=>({ok:false,errorCode:'UNAUTHORIZED'});
  await open();assert.equal(vm.modals.length,n);
  observations.coverage=async()=>({ok:false,errorCode:'READ_FAILED'});
  await open('SHADOW');assert.match(html(),/覆盖率读取失败/);
  observations.coverage=coverage;
  const late=open();
  vm.context.currentUserInfo={id:6,role:'admin'};
  await late;
  assert.equal(vm.modals.length,n+1);
  vm.context._mlCurrentProcessCode='';
  vm.call('mlClearData');assert.equal(confirm,undefined);
  vm.context._mlCurrentProcessCode='pc';
  vm.call('mlClearData');
  assert.match(confirm.msg,/工艺 pc 的训练池/);
  vm.context._mlCurrentProcessCode='other';
  await confirm.cb();assert.equal(cleared,0);
  vm.context._mlCurrentProcessCode='pc';
  vm.call('mlClearData');
  vm.context.currentUserInfo={id:6,role:'operator'};
  await confirm.cb();assert.equal(cleared,0);
  await open();assert.equal(vm.modals.length,n+1);
  console.log('PASS Q103 MEMO AND SHADOW DISPLAY');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
