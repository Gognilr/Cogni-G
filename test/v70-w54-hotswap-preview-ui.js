'use strict';
// 真页面和委托，仅读取合成回执；不启用任何 provider、服务、设置或模型。
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync('src/renderer/pages/page-model-config.js','utf8');
const provider = { id:'ft', name:'本地甲', provider_type:'local', enabled:false, is_finetuned:true,
  endpoint_url:'http://127.0.0.1:8000/v1', model_name:'test', vendor:'custom' };
const valid = { simulation_only:true, provider_id:'ft', provider_name:provider.name, provider_enabled:false,
  is_finetuned:true, finetune_info:{base_model:null,finetune_method:null},
  decision_selected_provider:'ft', decision_will_escalate:false };
function setup(overrides={}, role='admin') {
  const p = {...provider,...overrides};
  const calls = [], actions = {}, nodes = {};
  const ui = {
    currentUserInfo:{id:5,role},currentPage:'page-settings',currentSettingsTab:'model_config',
    document:{getElementById:id=>nodes[id]||null},
    t:String,icon:()=>'',escapeHtml:String,showToast:msg=>{throw Error(msg);},
    gwAction:Object.assign(name=>name,{on:(_,name)=>name}),gwRegisterActions:m=>Object.assign(actions,m),
    api:{finetune:{verifyHotswap(...args){calls.push(args);return ui.reply();}}},
    reply:()=>({ok:true,data:valid}),
  };
  ui.window=ui;
  vm.runInNewContext(source,ui);
  ui._providersCache=[p];
  ui._selectedProviderId=p.id;
  const html=ui.renderProviderDetailPanel(p);
  function node(id,value='') {
    return nodes[id]={id,value,defaultValue:value,dataset:{},style:{},textContent:'',disabled:false};
  }
  node('settingsModelConfigBody');
  for(const [key,value] of Object.entries({BaseUrl:p.endpoint_url,Model:p.model_name,ApiKey:'',Temp:'0.7',
    MaxTokens:'4096',InputLimit:'32768',Timeout:'30000',Enabled:''}))node('mpDetail'+key,value);
  nodes.mpDetailEnabled.checked=p.enabled;
  node('mpSaveBtn');node('mpPreviewBtn');
  const box=node('mpPreviewResult');
  return {ui,html,nodes,box,calls,run:()=>actions['mc.verifyHotswap'](p.id)};
}

async function main(){
  const local=setup();
  assert.match(local.html,/只读路由预览/);
  assert.match(local.html,/mpPreviewResult/);
  assert.doesNotMatch(local.html,/热插拔验证/);
  for(const ctx of [setup({},'operator'),setup({provider_type:'cloud'}),setup({is_finetuned:'true'}),setup({is_finetuned:false})]){
    assert.doesNotMatch(ctx.html,/mc.verifyHotswap/);
    await ctx.run();
    assert.equal(ctx.calls.length,0);
  }
  await local.run();
  assert.deepEqual(local.calls,[['ft']]);
  assert.match(local.box.textContent,/模拟选择此配置/);
  assert.match(local.box.textContent,/未启用/);
  assert.match(local.box.textContent,/0\.9/);
  assert.match(local.box.textContent,/不调用模型/);
  const alt=setup({enabled:true});
  alt.ui.reply=()=>({ok:true,data:{...valid,provider_enabled:true,decision_will_escalate:true,
    decision_selected_provider:null,finetune_info:{base_model:'base',finetune_method:'lora'}}});
  await alt.run();
  assert.match(alt.box.textContent,/模拟转交/);
  assert.match(alt.box.textContent,/base/);
  for(const ctx of [setup({endpoint_url:''}),setup({model_name:'  '})]){
    await ctx.run();assert.equal(ctx.calls.length,0);assert.match(ctx.box.textContent,/缺少/);
  }
  for(const key of ['mpDetailModel','mpDetailApiKey','mpDetailBaseUrl','mpDetailTimeout','mpDetailEnabled']){
    const ctx=setup();
    if(key==='mpDetailEnabled')ctx.nodes[key].checked=true;
    else ctx.nodes[key].value='unsaved';
    await ctx.run();assert.equal(ctx.calls.length,0);assert.match(ctx.box.textContent,/先保存/);
  }
  for(const reply of [null,valid,{ok:false,error:'private',data:valid},{ok:true,data:null},
      {ok:false,errorCode:'PROVIDER_NOT_READY'},{ok:false,errorCode:'IPC_UNAUTHORIZED_SENDER'},
      {ok:true,errorCode:'UNAUTHORIZED',data:valid},new Error('private'),
      ...[{simulation_only:undefined},{is_finetuned:1},{provider_id:'other'},{provider_enabled:true},
        {provider_name:'other'},{gd7_verification:{}},{finetune_info:null},{finetune_info:{base_model:7,finetune_method:null}},
        {decision_selected_provider:'other'},{decision_selected_provider:null},{decision_will_escalate:true},
        {decision_will_escalate:0}].map(patch=>({ok:true,data:{...valid,...patch}}))]){
    local.ui.reply=()=>{if(reply instanceof Error)throw reply;return reply;};
    await local.run();
    assert.match(local.box.textContent,/未能预览|配置不完整/);
    assert.doesNotMatch(local.box.textContent,/模拟选择|模拟转交|private|生效/);
    assert.equal(local.nodes.mpPreviewBtn.disabled,false);
  }
  const missing=setup();delete missing.ui.api.finetune;
  await missing.run();assert.match(missing.box.textContent,/未能预览/);
  for(const mutate of [
    x=>{x.ui.currentUserInfo={id:5,role:'admin'};}, x=>{x.ui.currentUserInfo.id=6;},
    x=>{x.ui.currentUserInfo.role='operator';},x=>{x.ui.currentPage='page-dashboard';},
    x=>{x.ui.currentSettingsTab='security';},x=>{x.ui._selectedProviderId=null;},
    x=>{x.nodes.settingsModelConfigBody={};},x=>{x.nodes.mpPreviewResult={};},
    x=>{x.ui.markProviderDirty();}, x=>{x.nodes.mpDetailEnabled.checked=true;},
  ]){
    const ctx=setup();
    let finish;
    ctx.ui.reply=()=>new Promise(resolve=>{finish=resolve;});
    const waiting=ctx.run();
    await ctx.run();assert.equal(ctx.calls.length,1);
    mutate(ctx);
    finish({ok:true,data:valid});await waiting;
    assert.doesNotMatch(ctx.box.textContent,/模拟选择|模拟转交/);
  }
  console.log('PASS Q169 local simulation, missing/dirty inputs, invalid receipts, duplicate and late responses');
}
main().catch(e=>{console.error(e.message.slice(0,200));process.exitCode=1;});
