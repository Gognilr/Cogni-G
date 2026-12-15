'use strict';
// 真实渲染页面 + 本地端点纯校验，其余均为内存替身；不启动 Electron、不发网络请求。
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const {assertLocalEndpoint}=require('../dist/services/local-endpoint-policy');
const source=fs.readFileSync('src/renderer/pages/page-model-config.js','utf8');
const el={},actions={},messages=[],writes=[],calls=[];
const local='http://127.0.0.1:11434/v1/chat/completions', old='http://localhost:8000/v1/chat/completions';
let modal='',closed=0,deny=false,saved=null;
function field(id,value=''){
  return el[id]={id,value,defaultValue:value,style:{},dataset:{},disabled:false,textContent:'',innerHTML:''};
}
function defer(){
  let done,fail;
  const promise=new Promise((ok,no)=>{done=ok;fail=no;});
  return {promise,done,fail};
}
const api={model:{
  saveProvider:async data=>{
    writes.push(data);
    if(deny)return {ok:false,errorCode:'UNAUTHORIZED'};
    if(data.provider_type==='local')assertLocalEndpoint(data.endpoint_url);
    const {api_key,...safe}=data;
    saved={...saved,...safe,id:'p',api_key_configured:!!api_key};
    return saved;
  },
  listProviders:async()=>saved?[saved]:[],
  testConnection:id=>{calls.push(id);return {success:true};},
  diagnoseConnection:id=>{calls.push(id);return {success:true};}
},local:{ping:(id,url)=>{calls.push([id,url]);return response(url);}}};
function response(url){return {ok:true,data:{provider_id:'p',endpoint:url,reachable:true,latency_ms:4,loaded_models:[]}};}
const ui={api,document:{getElementById:id=>el[id]||null},t:x=>x,icon:()=>'',gwApiErr:(_,msg)=>msg,
  escapeHtml:String,safeParseFloat:Number,safeParseInt:Number,getPageContentEl:()=>null,
  showModal:(_,html,buttons)=>{modal=html+buttons;},closeModal:()=>{closed++;},
  showToast:(s,type)=>messages.push([s,type]),gwRegisterActions:map=>Object.assign(actions,map),
  gwAction:Object.assign(name=>name,{on:(_,name)=>name})};
ui.window=ui;
vm.runInNewContext(source,ui);
function form(type,url){
  ui.showCreateProviderModal();
  for(const [name,value] of Object.entries({Type:type,Name:'example',Vendor:'openai',BaseUrl:url,ApiKey:'',Model:'m',LocalHint:'',CreateBtn:'',ModelSuggestions:''})){
    assert(modal.includes('id="cp'+name+'"'));field('cp'+name,value);
  }
  actions['mc.onTypeChange']();
}
function drawer(){
  ui._providersCache=[saved];ui._selectedProviderId='p';
  const html=ui.renderProviderDetailPanel(saved);
  const values={BaseUrl:saved.endpoint_url,ApiKey:'',Model:'m',Temp:'0.7',MaxTokens:'4096',InputLimit:'32768',Timeout:'30000'};
  for(const [name,value] of Object.entries(values)){
    const id='mpDetail'+name;
    assert(html.includes('id="'+id+'"'));field(id,value);
  }
  for(const suffix of ['SaveBtn','TestBtn','DiagBtn','HealthBtn','DetailTestResult','HealthResult'])field('mp'+suffix);
  return html;
}
async function run(){
  form('cloud','https://cloud.example.invalid/v1');
  el.cpApiKey.value='synthetic-key';
  await ui.createProvider();
  assert.equal(writes[0].provider_type,'cloud');assert.equal(writes[0].enabled,true);
  assert.equal(writes[0].api_key,'synthetic-key');assert.equal(closed,1);
  form('local','https://cloud.example.invalid/v1');
  assert(el.cpVendor.disabled && !el.cpLocalHint.hidden);
  await ui.createProvider();assert.equal(closed,1);assert.equal(messages.at(-1)[1],'error');
  el.cpBaseUrl.value=local;
  deny=true;await ui.createProvider();assert.equal(closed,1);assert.equal(messages.at(-1)[1],'error');
  deny=false;await ui.createProvider();assert.equal(closed,2);
  const payload=writes.at(-1);
  assert.equal(payload.vendor,'custom');assert.equal(payload.provider_type,'local');
  assert.equal(payload.enabled,false);assert.equal(payload.is_default,false);
  assert.equal(payload.api_key,null);assert(!Object.hasOwn(payload,'is_finetuned'));
  assert.equal(calls.length,0);
  const html=drawer();
  assert(html.includes('mpHealthBtn'));assert(!html.includes('synthetic-key'));
  const check=()=>ui.pingLocalProvider('p',old);
  const light=()=>ui.testProviderFromDetail('p'),diagnose=()=>ui.diagnoseProviderFromDetail('p');
  for(const id of ['mpDetailBaseUrl','mpDetailModel','mpDetailApiKey','mpDetailTemp','mpDetailMaxTokens','mpDetailInputLimit','mpDetailTimeout']){
    el[id].value='unsaved';await check();await light();await diagnose();
    assert.equal(calls.length,0);el[id].value=el[id].defaultValue;
  }
  await check();assert.deepEqual(calls.pop(),['p',local]);
  assert.match(el.mpHealthResult.textContent,/未核验 HTTP/);
  el.mpDetailBaseUrl.value=old;
  deny=true;await ui.saveProviderDetail('p');
  assert.equal(messages.at(-1)[1],'error');assert.equal(ui._providersCache[0].endpoint_url,local);
  deny=false;await ui.saveProviderDetail('p');assert.equal(writes.at(-1).api_key,'');
  assert.equal(ui._providersCache[0].endpoint_url,old);drawer();
  api.local.ping=()=>response(local);await check();assert.match(el.mpHealthResult.textContent,/地址不符/);
  api.local.ping=()=>({ok:false,data:response(old).data});await check();assert.equal(el.mpHealthResult.textContent,'检测失败');
  let late=defer();api.local.ping=()=>late.promise;
  const pending=check();el.mpDetailBaseUrl.value=local;actions['mc.markDirty']();
  el.mpDetailBaseUrl.value=old;late.done(response(old));await pending;
  assert.equal(el.mpHealthResult.textContent,'—');assert(!el.mpHealthBtn.disabled);
  messages.length=0;
  late=defer();api.model.testConnection=()=>late.promise;
  const first=light();await diagnose();late.done({success:true});await first;
  assert.deepEqual(messages.map(x=>x[0]),['真实负载诊断通过']);
  messages.length=0;
  late=defer();api.model.diagnoseConnection=()=>late.promise;
  const second=diagnose();drawer();late.fail(Error('late'));await second;
  assert.equal(messages.length,0);
  ui.document.addEventListener=()=>{};
  vm.runInNewContext(fs.readFileSync('src/renderer/pages/page-settings.js','utf8'),ui);
  ui.currentPage='page-settings';
  ui.currentUserInfo={id:1,role:'admin'};
  ui._selectedProviderId=null;
  ui.currentSettingsTab='model_config';
  const tab=field('settingsTabContent'),host=field('settingsModelConfigBody');
  const firstLoad=defer();
  api.model.listProviders=()=>firstLoad.promise;
  ui.renderSettingsTabContent({},'dark');
  assert.match(tab.innerHTML,/settingsModelConfigBody/);assert.match(host.innerHTML,/加载中/);
  api.model.listProviders=async()=>[{...saved,id:'new',name:'current-provider'}];
  await ui.renderModelConfig();
  firstLoad.done([{...saved,id:'old',name:'stale-provider'}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(host.innerHTML,/current-provider/);assert.doesNotMatch(host.innerHTML,/stale-provider/);
  assert.equal(ui._providersCache[0].id,'new');
  messages.length=0;deny=true;
  await ui.toggleProviderEnabled('new',true);
  assert.equal(messages.at(-1)[1],'error');assert(!messages.some(x=>x[1]==='success'));deny=false;
  for(const invalid of [null,{ok:false},[{}],[saved,saved],new Error('denied')]){
    ui._selectedProviderId='p';
    api.model.listProviders=async()=>{if(invalid instanceof Error)throw invalid;return invalid;};
    await ui.renderModelConfig();
    assert.match(host.innerHTML,/role="alert"/);assert.doesNotMatch(host.innerHTML,/mc.showCreateModal/);
    assert.equal(ui._selectedProviderId,null);assert.equal(ui._providersCache.length,0);
  }
  api.model.listProviders=async()=>[];
  await ui.renderModelConfig();assert.match(host.innerHTML,/mc.showCreateModal/);
  for(const change of [()=>{ui.currentUserInfo={id:2};},()=>{ui.currentUserInfo.id=3;},
      ()=>{ui.currentPage='page-task-center';},()=>{field('settingsModelConfigBody');}]){
    ui.currentPage='page-settings';
    const pendingList=defer();api.model.listProviders=()=>pendingList.promise;
    const waiting=ui.renderModelConfig();
    change();pendingList.done([{...saved,name:'stale-provider'}]);await waiting;
    assert.equal(ui._providersCache.length,0);assert.doesNotMatch(host.innerHTML,/stale-provider/);
    assert.doesNotMatch(el.settingsModelConfigBody.innerHTML,/stale-provider/);
  }
  console.log('PASS Q169 SHARED SETTINGS HOST');
  console.log('Q169 local/cloud creation, rejected writes, dirty fields, stale endpoint and delayed replies passed');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
