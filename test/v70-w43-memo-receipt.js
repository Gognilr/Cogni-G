'use strict';
// Real ledger functions in a synthetic view. Transport, capability and dialogs are dummies.
const assert=require('node:assert/strict'), vm=require('node:vm');
const text=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/renderer/pages/page-ml-monitor.js'),'utf8');
function part(a,b){const i=text.indexOf(a),j=text.indexOf(b,i);assert(i>=0&&j>i,a);return text.slice(i,j);}
const source=part('function _mlLifecycleAdmin()', 'window.mlStopService =')+
  part('function _mlMetricNumber(', 'function _mlMetricMeasure(')+
  part('function _mlModelRow(', '// R14：「发起模型资格评估」');
const manual={id:'memo',purpose:'ANALYSIS',model_registry_id:7,task_id:null,batch_id:'B',
  target_field_code:'X',predicted_value:0,predicted_lower:0,predicted_upper:null,
  actual_value:null,actual_capture_method:'UNKNOWN',data_origin:'TEST_MANUAL'};
async function fixture(mode, options={}) {
  const ctx={currentPage:'page-ml-monitor',mlMonitorTab:'governance',_mlGovernanceRequest:1,
    _mlCurrentProcessCode:'pc',_mlGovernanceRows:[{id:7,process_code:'pc'}],currentUserInfo:{id:8,role:'admin'},
    _capModalVersion:1,t:key=>key,escapeHtml:String,formatUtcDate:()=>'',gwApiErr:(_,msg)=>msg,
    _mlProcessName:String,_mlFieldText:String,_mlFieldLabel:String,gwSelect:()=>'',gwField:()=>'',gwAction:()=>'',
    _mlReadinessProgressHtml:()=>'',_mlLoadReadinessProgress:async()=>({data:{},errors:{}})};
  const notices=[],writes=[],fields={mlPredTarget:{value:'X'},mlPredBatch:{value:'B'},
    mlPredValue:{value:'0'},mlPredLower:{value:'0'},mlPredUpper:{value:''},mlGovernanceList:{}};
  let dialog=null, prompt, refresh=0, resume;
  ctx.window=ctx;
  ctx.document={getElementById:key=>fields[key]||null};
  ctx._capOpenModal=()=>dialog;
  ctx.showToast=(s,level)=>notices.push([s,level]);
  ctx.showModal=()=>{dialog={};ctx._capModalVersion++;};
  ctx.closeModal=()=>{dialog=null;};
  ctx.showPromptModal=(_label,_placeholder,cb)=>{ctx.showModal();prompt=cb;};
  ctx.withCapability=async(op,hint,invoke)=>{
    assert.equal(op,'prediction.observation.edit');
    if (options.password) {ctx.showModal();ctx.closeModal();}
    if (options.cancel) return null;
    if (options.before) options.before(ctx);
    return invoke('dummy');
  };
  const ok=data=>({ok:true,data});
  const write=async data=>{
    writes.push(data);
    if (options.pending) await new Promise(resolve=>{resume=resolve;});
    if (options.fail) throw new Error('transport');
    const receipt=ok(mode==='new'?{...manual,id:'fresh'}:{...manual,actual_value:0,actual_capture_method:'MANUAL_NOTE'});
    return options.reply?options.reply(receipt):receipt;
  };
  ctx.api={predictionObservation:{recordPrediction:write,recordActual:write,
    listByModel:async()=>ok([{...manual}]),coverage:async()=>ok({total:0,with_interval:0,coverage:null,covered:0})},
    modelQualification:{activeThresholds:async()=>ok({thresholds:{target_fields:['X']}})},
    batchLineage:{list:async()=>ok([{id:'B',process_code:'pc'}])}};
  vm.runInNewContext(source,ctx);
  await ctx.mlPredictionLedger(7);
  ctx.mlPredictionLedger=id=>{assert.equal(Number(id),7); refresh++;};
  function send() {
    if(mode==='new') return ctx.mlSubmitPrediction('7');
    ctx.mlFillActual('memo');
    if (!prompt) return;
    const cb=prompt;prompt=null;ctx.closeModal();return cb('0');
  }
  return {ctx,fields,send,writes,notices,resume:()=>resume(),refresh:()=>refresh};
}
async function main() {
  for(const mode of ['new','fill']) {
    const bad=[{model_registry_id:8},{target_field_code:'Y'},{batch_id:null},{task_id:1},
      {purpose:'SHADOW'},{data_origin:'IMPORTED'},{predicted_value:1},{predicted_lower:null},
      {predicted_upper:0},{id:mode==='new'?'':'other'},{actual_capture_method:'TASK_MEASUREMENT'},
      {actual_value:mode==='new'?0:null}];
    for(const reply of [()=>null,()=>({ok:true}),r=>({...r,ok:'true'}),...bad.map(fields=>r=>({ok:true,data:{...r.data,...fields}}))]) {
      const f=await fixture(mode,{reply});await f.send();
      assert.equal(f.refresh(),0,'do not refresh on unverified '+mode);
      assert.equal(f.notices.at(-1)?.[1],'error','do not silently consume an empty receipt');
    }
    for(const password of [true,false]) {
      const f=await fixture(mode,{password});await f.send();
      assert.equal(f.writes.length,1);assert.equal(f.refresh(),1);assert.equal(f.notices.at(-1)[1],'success');
      assert.equal(f.writes[0][mode==='new'?'predicted_value':'actual_value'],0);
    }
    const fail=await fixture(mode,{fail:true});await fail.send();assert.equal(fail.notices.at(-1)[1],'error');
    const cancel=await fixture(mode,{cancel:true});await cancel.send();assert.equal(cancel.writes.length,0);
    const before=await fixture(mode,{before:c=>{c.currentUserInfo.id++;}});await before.send();assert.equal(before.writes.length,0);
    const repeat=await fixture(mode,{pending:true});const first=repeat.send();repeat.send();
    assert.equal(repeat.writes.length,1);repeat.resume();await first;assert.equal(repeat.refresh(),1);
    for(const change of [c=>c.currentUserInfo={...c.currentUserInfo},c=>c.currentUserInfo.id++,c=>c.currentPage='other',
      c=>c.mlMonitorTab='status',c=>c._mlGovernanceRequest++,c=>c._mlCurrentProcessCode='b',
      c=>c._mlGovernanceRows=[],c=>c.showModal(),c=>{c.showModal();c.closeModal();}]) {
      const f=await fixture(mode,{pending:true});const pending=f.send();change(f.ctx);f.resume();await pending;
      assert.equal(f.refresh(),0);assert.equal(f.notices.length,0);
    }
  }
  for(const change of [f=>f.ctx.closeModal(),f=>f.fields.mlPredValue.value='4']) {
    const f=await fixture('new',{pending:true});const pending=f.send();change(f);f.resume();await pending;
    assert.equal(f.refresh(),0);assert.equal(f.notices.length,0);
  }
  console.log('PASS manual memo: two actions, 30 invalid acknowledgements, zero, prompt, duplicate and stale views');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
