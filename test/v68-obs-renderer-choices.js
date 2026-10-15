'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const {loadRenderer,escapeHtml}=require('./helpers/renderer-vm');
const root=path.resolve(__dirname,'..');let passed=0,failed=0;
async function test(name,run){try{await run();passed++;console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name+': '+e.message);}}
function importer(decisions,mode){
 const e=loadRenderer([], {document:{getElementById:()=>null},window:{api:{}}});
 const ui=fs.readFileSync(path.join(root,'src/renderer/pages/ui-components.js'),'utf8');
 const start=ui.indexOf('  function gwSelect(o) {'),end=ui.indexOf('  window.gwSelect = gwSelect;',start);
 assert.ok(start>=0&&end>start);vm.runInContext('var _esc=escapeHtml,_t=t;'+ui.slice(start,end),e.context);
 let source=fs.readFileSync(path.join(root,'src/renderer/pages/data-gateway/operator-import-panel.js'),'utf8');
 assert.ok(source.includes('  window.GwOperatorImport = {'));
 source=source.replace('  window.GwOperatorImport = {','  window.__obsProbe={seed:_seedDefaultChoices,ready:_operatorChoicesReady,html:_operatorConfirmationHtml,set:function(p,m){_mode=m;_tsPreview=p;_limsPreview=p;_tsChoices=Object.create(null);},choices:function(){return _tsChoices;}};\n  window.GwOperatorImport = {');
 vm.runInContext(source,e.context);const p=e.window.__obsProbe;p.set({automaticMapping:{plan:{decisions,summary:{blocked:0}}}},mode);return p;
}
function decision(method,candidates=1){return {raw_tag:'XX-9999',disposition:'NEEDS_CONFIRMATION',method,candidates:Array.from({length:candidates},(_,i)=>({field_code:'test_'+i,field_name:'温度候选'+i,field_unit:'',requires_source_unit_confirmation:false,rank_score:i?2:5,conflicts:[],unit_options:[]}))};}
async function choices(providers){const e=loadRenderer(['src/renderer/pages/page-task-center.js'],{document:{getElementById:()=>null},window:{api:{model:{listProviders:async()=>providers}}}});await e.window.chooseOutboundMethod(1);return e.modals.at(-1).body;}
const input=(body,id)=>{const m=body.match(new RegExp('<input[^>]*(?:id|value)="'+id+'"[^>]*>'));assert.ok(m,'input '+id);return m[0];};
(async()=>{
 for(const mode of ['TIMESERIES','LIMS']){
  await test('OBS9 '+mode+' 陌生列高分排名仍未选且不能确认',()=>{const d=decision('PROCESS_FIELD_RANKED'),p=importer([d],mode);p.seed();assert.strictEqual(p.choices()['XX-9999'],undefined);assert.strictEqual(p.ready([d]),false);const html=p.html([d]);assert.match(html,/<option value="" selected>/);assert.doesNotMatch(html,/<option value="0" selected>/);p.seed();assert.strictEqual(p.ready([d]),false);});
 }
 for(const method of ['NORMALIZED_TAG','FIELD_NAME','FIELD_ALIAS'])await test('OBS9 唯一 '+method+' 对应可预选',()=>{const d=decision(method),p=importer([d],'TIMESERIES');p.seed();assert.strictEqual(p.choices()['XX-9999'].candidate_index,0);assert.strictEqual(p.ready([d]),true);});
 await test('OBS9 歧义名称不能预选',()=>{const d=decision('FIELD_NAME',2),p=importer([d],'TIMESERIES');p.seed();assert.strictEqual(p.ready([d]),false);});
 await test('OBS9 未知匹配方法不能预选',()=>{const d=decision('UNKNOWN'),p=importer([d],'TIMESERIES');p.seed();assert.strictEqual(p.ready([d]),false);});
 const unavailable={id:'missing',name:'无凭据',enabled:true,is_default:true,provider_type:'cloud',api_key_configured:false};
 const available={id:'usable',name:'有凭据',enabled:true,provider_type:'cloud',api_key_configured:true};
 const local={id:'local',name:'本地',enabled:true,provider_type:'local',api_key_configured:false};
 await test('OBS5 无凭据默认模型禁选，可用模型默认选中',async()=>{const b=await choices([unavailable,available,local]);assert.match(input(b,'missing'),/disabled/);assert.doesNotMatch(input(b,'missing'),/checked/);assert.match(input(b,'usable'),/checked/);assert.doesNotMatch(input(b,'local'),/disabled/);assert.match(b,/未配置凭据，在线不可用/);});
 await test('OBS5 只有无凭据云端：在线禁用、离线可选',async()=>{const b=await choices([unavailable]);assert.match(input(b,'chkDoOnline'),/disabled/);assert.match(input(b,'chkExportCDP'),/checked/);assert.doesNotMatch(input(b,'chkExportCDP'),/disabled/);assert.match(b,/前往模型配置/);});
 await test('OBS5 仅本地无云端Key仍可选',async()=>{const b=await choices([local]);assert.doesNotMatch(input(b,'chkDoOnline'),/disabled/);assert.match(input(b,'local'),/checked/);});
 // 仅本地锁（沙箱 / 任务锁定 local_only）：云端即使有凭据也不可选，原因写锁定而不是引导去填 Key。
 async function lockedChoices(providers,opts){const e=loadRenderer(['src/renderer/pages/page-task-center.js'],{document:{getElementById:()=>null},window:{_sandboxActive:!!opts.sandbox,api:{model:{listProviders:async()=>providers},task:{getById:async()=>({id:1,forced_routing_policy:opts.policy||null})}}}});await e.window.chooseOutboundMethod(1);return e.modals.at(-1).body;}
 await test('OBS5L-UI 未锁定任务：有凭据云端照常默认选中',async()=>{const b=await lockedChoices([available,local],{policy:null});assert.match(input(b,'usable'),/checked/);assert.doesNotMatch(input(b,'usable'),/disabled/);});
 await test('OBS5L-UI 沙箱：云端禁选、本地默认选中',async()=>{const b=await lockedChoices([available,local],{sandbox:true});assert.match(input(b,'usable'),/disabled/);assert.doesNotMatch(input(b,'usable'),/checked/);assert.match(input(b,'local'),/checked/);assert.match(b,/沙箱模式仅限本地模型/);});
 await test('OBS5L-UI 锁定仅本地任务：云端禁选、本地默认选中',async()=>{const b=await lockedChoices([available,local],{policy:'local_only'});assert.match(input(b,'usable'),/disabled/);assert.match(input(b,'local'),/checked/);assert.match(b,/本任务锁定为仅本地分析/);});
 await test('OBS5L-UI 锁定且无本地模型：在线禁用、写明锁定原因、不引导填 Key',async()=>{const b=await lockedChoices([available],{policy:'local_only'});assert.match(input(b,'chkDoOnline'),/disabled/);assert.match(b,/本任务锁定为仅本地分析/);assert.doesNotMatch(b,/前往模型配置/);});
 await test('OBS5 继续分析入口保留单个可用模型编号',async()=>{
  let submitted;const e=loadRenderer(['src/renderer/pages/page-task-center.js'],{document:{getElementById:id=>id==='chkDoOnline'?{checked:true}:{checked:false},querySelectorAll:()=>[{value:'usable',disabled:false}]},window:{api:{task:{update:async()=>({})}}}});
  e.window.callModel=async(id,ids)=>{submitted={id,ids};};
  vm.runInContext('callModel=window.callModel;',e.context);
  await e.window.executeSubmitTask(7);
  assert.strictEqual(submitted.id,7);assert.deepStrictEqual(Array.from(submitted.ids||[]),['usable'],'单选模型必须传到入队入口，不能丢失后回到无凭据默认模型');
 });
 console.log(JSON.stringify({passed,failed}));process.exitCode=failed?1:0;
})().catch(e=>{console.error(e);process.exitCode=1;});
