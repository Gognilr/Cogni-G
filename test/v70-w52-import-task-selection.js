'use strict';
const assert=require('node:assert/strict'), vm=require('node:vm');
const s=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/renderer/pages/page-task-data-editor.js'),'utf8');
function part(a,b){const i=s.indexOf(a), j=s.indexOf(b,i);assert(i>=0&&j>i,a);return s.slice(i,j);}
const js=new vm.Script([
  part('window._onDrawerImport =','// ── 来源对照面板'),
  part('function _tdeTaskInputsLocked(', 'function _tdeApplyTaskInputsReadOnly('),
  part('var _tdeInputWriteState =','function _tdeQueueInputWrite('),
  part(s.includes('var _graphImportView =')?'var _graphImportView =':'var _graphImportNodes =','// P0-A4 工况事件')
].join('\n'));
function boot() {
  const panel={querySelectorAll:()=>x.checks}, root={dataset:{}},drawer={};
  const id=v=>v;
  const x={t:id,escapeHtml:id,icon:()=>'',pidMiniSymbol:()=>'',_editorAreaLabel:id,_editorStageLabel:id,
    gwAction:Object.assign(()=>'',{on:()=>''}),currentUserInfo:{id:5},currentPage:'page-task-data-editor',
    currentEditTaskId:7,_currentEditorTaskId:7,_wizardActive:true,_wizardStep:1,checks:[],sent:[],logs:[],renders:0,closed:0,
    document:{getElementById:k=>({editorGraphImportPanel:panel,editorScrollContainer:root,editorImportDrawer:drawer})[k],
      querySelectorAll:k=>k.includes('node-chk')?x.checks:[]},
    closeImportDrawer:()=>x.closed++,showToast:(s,l)=>x.logs.push([s,l]),gwApiErr:()=>'',renderTaskDataEditor:()=>x.renders++,
    api:{graph:{},process:{importSubgraph:(tid,ids)=>new Promise(resolve=>{x.sent.push([tid,...ids]);x.reply=resolve;})},
      settingsControl:{getPreference:async()=>({ok:true,data:x.pref})}}};
  x.window=x;js.runInNewContext(x);x._tdeWritesForTask(7);
  x.load=async(bound='A',visible=['A','B'],active=['B',null])=>{
    x.api.graph.listProcesses=async()=>visible?{ok:true,data:visible.map(p=>({process_code:p,process_name:p}))}:{ok:false};
    x.api.graph.listNodes=async()=>({ok:true,data:active.map(p=>({node_id:p||'U',display_name:'node',node_type:'source',process_code:p,is_active:1}))});
    await x.loadEditorGraphImportPanel(7,'target_achievement',bound,{task:{id:7,task_status:'draft',process_code:bound}});
    return panel.innerHTML;
  };
  x.checks=[{dataset:{nodeId:'U'},closest:()=>({style:{}})},{dataset:{nodeId:'B'},closest:()=>({style:{display:'none'}})}];
  return x;
}
const zero={areas:0,stages:0,units:0,metrics:0,raw_materials:0,products:0,stage_results:0,skipped_nodes:0};
const good={success:true,counts:{...zero,raw_materials:1}};
(async()=>{
  const x=boot();const html=await x.load();
  assert.match(html,/value="A" selected/);assert.match(html,/data-node-id="U"/);assert.doesNotMatch(html,/data-node-id="B"/);
  x._onGraphImportProcessChange('B');assert.equal(x._graphImportProcessCode,'A');
  const op=x._onDrawerImport(7);await x._onDrawerImport(7);
  assert.deepEqual(x.sent,[[7,'U']]);assert.equal(x.taskEditorAllowsAnalysis(7),false);
  x.reply(good);await op;assert.equal(x.renders,1);assert.equal(x._wizardStep,2);
  assert.equal(x.taskEditorAllowsAnalysis(7),true);
  const y=boot();
  for(const scope of [null,['B']]) {assert.doesNotMatch(await y.load('A',scope),/data-node-id=/);await y._onDrawerImport(7);}
  assert.equal(y.sent.length,0);
  await y.load('',['B'],['A','B']);assert.equal(y._graphImportProcessCode,'B');
  for(const pref of ['C','B']){
    y.pref=pref;await y.load('',['A','B'],['A','B']);assert.equal(y._graphImportProcessCode,pref==='C'?'':'B');
  }
  for(const receipt of [null,{success:true},{success:'false',counts:zero},{...good,error:'bad'},
    {success:false,error:'fake'},{success:true,counts:{...zero,units:-1}}]) {
    const b=boot();await b.load();const op=b._onDrawerImport(7);b.reply(receipt);await op;
    assert.equal(b.closed+b.renders,0);assert.equal(b._wizardStep,1);assert.notEqual(b.logs.at(-1)[1],'success');
  }
  for(const counts of [zero,{...zero,skipped_nodes:1},{...zero,stage_results:2}]) {
    const b=boot();await b.load();const op=b._onDrawerImport(7);b.reply({success:true,counts});await op;
    assert.equal(b.renders,1);assert.equal(b._wizardStep,1);assert.equal(b.logs.at(-1)[1],counts.stage_results?'success':'info');
    if(counts.stage_results)assert.match(b.logs.at(-1)[0],/中间产物结果 2/);
  }
  for(const change of [b=>{b.currentUserInfo={id:5};},b=>{b.currentEditTaskId=8;},b=>{b.currentPage='other';},
    b=>{b._tdeInputWriteState.revision++;},b=>{b._graphImportView=null;},b=>{b._graphImportView.epoch={};}]) {
    const b=boot();await b.load();const op=b._onDrawerImport(7);change(b);b.reply(good);await op;
    assert.equal(b.closed+b.renders,0);assert.equal(b._wizardStep,1);assert.notEqual(b.logs.at(-1)[1],'success');
  }
  const b=boot();await b.load();let release;b.api.graph.listNodes=()=>new Promise(r=>{release=r;});
  const old=b.loadEditorGraphImportPanel(7,'other','B',{task:{id:7,task_status:'draft',process_code:'B'}});
  await b.load();release({ok:true,data:[{node_id:'B',is_active:1,process_code:'B'}]});await old;
  assert.equal(b._graphImportProcessCode,'A');assert.equal(b._graphImportNodes[0].node_id,'U');
  b._tdeInputWriteState.invalid.add('test');await b._onDrawerImport(7);assert.equal(b.sent.length,0);
  console.log('PASS B4 graph UI');
})().catch(e=>{console.error(e.message.slice(0,200));process.exitCode=1;});
