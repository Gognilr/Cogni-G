'use strict';
// Local renderer only. No production calls, models, exports, previews or policy writes.
const assert = require('node:assert/strict');
const {loadRenderer} = require('./helpers/renderer-vm');

function preview(code='first') {
  return {source:'pipeline', prompt_text:'synthetic-draft', p0_count:0,p1_count:0,p2_count:0,p3_count:1,
    affine_count:0, dimless_count:0, deviation_count:0, pseudonym_count:0, uncovered_count:0,
    fields:[{level:'P3', category:'metric', field_code:code, original_value:0,desensitized_value:0}]};
}
function boot() {
  const state = {editor:{},dialog:null,calls:[],route:0};
  const button = {style:{minWidth:'4px'},disabled:false,innerHTML:'<b>preview</b>',dataset:{}};
  const api = {
    desensitization:{previewFull:async id=>{state.calls.push(id);return preview();}},
    routing:{getConfig:async()=>{state.route++;return {ok:true,data:{call_mode:'two_stage'}};}}
  };
  const env = loadRenderer(['src/renderer/pages/page-task-center.js'],{
    currentUserInfo:{id:6,role:'operator'}, currentPage:'page-task-center', _capModalVersion:2,
    currentEditTaskId:7, _analysisGeneration:1, _capOpenModal:()=>state.dialog,
    gwEmpty:({title})=>title, gwUnwrap:v=>v.data,
    document:{querySelectorAll:()=>[button],getElementById:()=>state.editor},window:{api}
  });
  return {state,button,api,env,open:(id=7)=>env.call('openDesensPreview',id)};
}

(async()=>{
  for(const stage of ['preview','route']) {
    for(const change of [x=>{x.env.context.currentUserInfo={id:6,role:'operator'};},
      x=>{x.env.context.currentUserInfo.id++;},x=>{x.env.context.currentPage='page-dashboard';},
      x=>{x.env.context._capModalVersion++;}, x=>{x.state.dialog={};},x=>{x.env.context._analysisGeneration++;},
      x=>{x.env.context.currentEditTaskId=8;},x=>{x.state.editor={};}]) {
      const x=boot(); x.env.context.currentPage='page-task-data-editor';
      if(stage==='preview') x.api.desensitization.previewFull=async()=>{change(x);return preview();};
      else x.api.routing.getConfig=async()=>{change(x);return {ok:true,data:{}};};
      await x.open();
      assert.equal(x.env.modals.length+x.env.toasts.length,0,stage+' stale response');
      assert.equal(x.state.route,0);
      assert.equal(x.button.disabled,false);
      assert.equal(x.button.innerHTML,'<b>preview</b>');
      assert.equal(x.button.style.minWidth,'4px');
    }
  }
  const race=boot();
  let finish;
  race.api.desensitization.previewFull=id=>id===7?new Promise(resolve=>{finish=resolve;}):preview('second');
  const pending=race.open(); await race.open(8); finish(preview()); await pending;
  assert.equal(race.env.modals.length,1); assert.match(race.env.modals[0].body,/second/);
  assert.equal(race.button.disabled,false); assert.equal(race.button.innerHTML,'<b>preview</b>');
  const invalid=boot(); await invalid.open(0); invalid.env.context.currentUserInfo=null; await invalid.open();
  assert.deepEqual(invalid.state.calls,[]);
  for(const patch of [null,{ok:false},{errorCode:'denied'},{source:'unknown'},{fields:{}},
      {fields:[null]},{fields:[{}]},{p3_count:'1'},{uncovered_count:1},{p0_count:-1},{p1_count:undefined},
      ...[{category:'wrong'},{level:'wrong'},{level:''},{field_code:' '},{original_value:{}}].map(
        overrides=>({fields:[{...preview().fields[0],...overrides}]}))]){
    const x=boot(); x.api.desensitization.previewFull=async()=>patch===null?null:{...preview(),...patch};
    await x.open();
    assert.equal(x.env.modals.length,0);assert.equal(x.env.toasts.at(-1).type,'error');
    assert.equal(x.state.route,0);
  }
  const fallback=boot();
  fallback.api.desensitization.previewFull=async()=>({...preview(),preview_error:'synthetic failure',prompt_text:null});
  await fallback.open();
  const body=fallback.env.modals[0].body;
  assert.match(body,/仅展示本机规则/); assert.doesNotMatch(body,/AI 实际将收到/);
  assert.match(body,/无法生成脱敏请求草稿/);assert.doesNotMatch(body,/两段式|发送给AI的值/);
  assert.equal(fallback.state.route,0);
  const conflict=boot();
  conflict.api.desensitization.previewFull=async()=>({...preview(),preview_error:'error'});
  await conflict.open();assert.doesNotMatch(conflict.env.modals[0].body,/synthetic-draft/);
  assert.match(fallback.env.modals[0].footer,/task.confirmOutboundAndSend/);
  const ok=boot();ok.api.desensitization.previewFull=async()=>({...preview(),fidelity:{n_fields:1}});
  await ok.open(); const current=ok.env.modals[0].body;
  assert.match(current,/synthetic-draft/);assert.match(current,/本次预览值/);assert.match(current,/两段式/);
  assert.match(current,/原值直传/);assert.match(current,/>0<\/td>/);assert.doesNotMatch(current,/NaN%|AI 实际将收到/);
  const hidden=boot();hidden.button.disabled=true;
  hidden.api.desensitization.previewFull=async()=>({...preview(),p3_count:0,uncovered_count:1,
    fields:[{...preview().fields[0],level:'UNCOVERED'}]});
  await hidden.open(); assert.match(hidden.env.modals[0].body,/未应用策略/);assert.equal(hidden.button.disabled,true);
  console.log('PASS preview: 16 stale contexts, race, shape/count, draft-only, covered and uncovered');
})().catch(e=>{console.error(e);process.exitCode=1;});
