'use strict';
// Renderer + synthetic IPC only: no database, model training, registry or qualification writes.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const page = fs.readFileSync('src/renderer/pages/page-ml-monitor.js', 'utf8');
function section(start,end) {
  const i = page.indexOf(start), j = page.indexOf(end,i);
  assert(i >= 0 && i < j,start);
  return page.slice(i,j);
}
const code = section('window.mlOnProcessChange = async function','function _mlTrainingSourceLabel') +
  section('function _mlLifecycleAdmin()', 'window.mlStopService =') +
  section('function _mlGovernanceGate(', 'var _mlLedgerSeq') +
  section('// R14：','function _mlCardNum(') +
  section('gwRegisterActions({','  // 当前工艺选择') + '});';
async function scenario(op, change = {}) {
  const status = {validate:'candidate',approve:'validated',activate:'approved'}[op];
  const next = {validate:'validated',approve:'approved',activate:'active'}[op];
  const row = {id:7,process_code:'A',model_version:'m7',status,training_run_id:'run',
    training_run_evidence_id:99,dataset_sha256:'b'.repeat(64),evidence_sha256:'c'.repeat(64),
    validated_by_user_id:status==='candidate'?null:4,validated_at:status==='candidate'?null:'2025-12-28 00:00:00',
    approved_at:status==='approved'?'2025-12-29 00:00:00':null,
    approval_note:status==='approved'?'first':null,approved_by_user_id:status==='approved'?3:null};
  const step = next==='active'?'activated':next;
  const data = {...row,status:next,[step+'_by_user_id']:5,[step+'_at']:'2026-01-01 00:00:00'};
  if (op==='approve') data.approval_note='memo';
  const btn = {disabled:false}, root = {contains:el=>el===btn};
  const calls = [], messages = [], caps = [], ok = data=>({ok:true,data});
  let refreshed = 0, confirm, actions;
  const registry = {listTrainingReceipts:()=>ok([]),list:()=>ok([row]),[op]:async(...args)=>{
    calls.push(args);
    change.during?.(ctx,row);
    return change.reply ? change.reply(ok(data)) : ok(data);
  }};
  const ctx = {api:{modelRegistry:registry,modelQualification:{listLatest:()=>ok({7:null}),
    readinessProgress:()=>ok({model_registry_id:7,process_code:'A',thresholds_frozen:false,total_verified:0})}},
    currentPage:'page-ml-monitor',mlMonitorTab:'governance',currentUserInfo:{id:5,role:'admin'},
    _mlCurrentProcessCode:'A',_mlGovernanceRows:[],_capOpenModal:()=>null,_capModalVersion:0,
    document:{getElementById:k=>k==='mlGovernanceList'?root:null},
    showPromptModal:(_,p,cb)=>{confirm=cb;ctx._capModalVersion++;},
    withCapability:async(name,hint,cb)=>{caps.push(name);change.token?.(ctx,row);return cb('fixture');},
    showToast:(msg,kind)=>messages.push(kind),gwApiErr:(_,fallback)=>fallback,
    gwRegisterActions:map=>{actions=map;},gwAction:String,escapeHtml:String,icon:String,
    t:String,formatUtcDate:String,productionStatusBadge:String};
  ctx.window=ctx;
  vm.runInNewContext(code,ctx);
  await ctx.mlRefreshModelGovernance();
  const action = 'ml.registry'+op[0].toUpperCase()+op.slice(1);
  assert(root.innerHTML.includes(action),root.innerHTML);
  ctx.mlRefreshModelGovernance = ()=>refreshed++;
  change.before?.(ctx,row);
  async function click() {
    const result=actions[action](change.id??7,btn);
    if (confirm) {
      change.prompt?.(ctx,row);
      const cb=confirm; confirm=null;
      await cb(' memo ');
    }
    await result;
  }
  const first=click();
  if (change.twice) await click();
  await first;
  if (change.again) await click();
  return {calls,messages,caps,refreshed};
}
(async()=>{
  let count=0, failed=0;
  async function check(op,name,options,calls,messages) {
    count++;
    try {
      const out=await scenario(op,options);
      assert.equal(out.calls.length,calls);
      assert.deepEqual(out.messages,messages);
      assert.equal(out.refreshed,Number(messages.includes('success')));
      if (calls) {
        assert.deepEqual(out.calls[0],op==='validate'?[7]:[7,'memo','fixture']);
        assert.deepEqual(out.caps,op==='validate'?[]:['model.registry.'+op]);
      }
    } catch(e) {failed++;if(failed<=5) console.error(op,name,e.message.slice(0,180));}
  }
  for (const op of ['validate','approve','activate']) {
    await check(op,'bound receipt',{twice:true},1,['success']);
    await check(op,'denied',{reply:()=>({ok:false,errorCode:'DENIED'})},1,['error']);
    for (const id of [0,-7,'7x',7.8,'07',8,Number.MAX_SAFE_INTEGER+1])
      await check(op,'bad id '+id,{id},0,[]);
    if(op!=='validate') {
      await check(op,'replaced prompt',{prompt:c=>c._capModalVersion++},0,[]);
      await check(op,'cancelled token',{before:c=>c.withCapability=async()=>null},0,[]);
    }
    for (const [name,fn] of Object.entries({
      relogin:c=>c.currentUserInfo={...c.currentUserInfo},actor:c=>c.currentUserInfo.id++,
      revoke:c=>c.currentUserInfo.role='operator',tab:c=>c.mlMonitorTab='status',
      process:c=>c._mlCurrentProcessCode='B',page:c=>c.currentPage='other',
      view:c=>c._mlGovernanceRequest++,host:c=>c.document.getElementById=()=>null,
      row:c=>c._mlGovernanceRows=[{...c._mlGovernanceRows[0]}],
      status:(_,r)=>r.status='retired',hash:(_,r)=>r.evidence_sha256='d'.repeat(64)
    })) {
      await check(op,name+' before',{before:fn},0,[]);
      await check(op,name+' late',{during:fn},1,[]);
      if(op!=='validate') {
        await check(op,name+' prompt',{prompt:fn},0,[]);
        await check(op,name+' token',{token:fn},0,[]);
      }
    }
    for (const [name,reply] of Object.entries({
      impossibleTime:r=>({...r,data:{...r.data,[({validate:'validated',approve:'approved',activate:'activated'})[op]+'_at']:'2026-02-30 20:20:20'}}),
      ...(op!=='validate'?{changedValidator:r=>({...r,data:{...r.data,validated_by_user_id:21}})}:{}),
      anotherModel:r=>({...r,data:{...r.data,id:12}}),
      anotherRun:r=>({...r,data:{...r.data,training_run_id:'anotherRun'}}),
      anotherHash:r=>({...r,data:{...r.data,evidence_sha256:'e'.repeat(64)}}),
      anotherProcess:r=>({...r,data:{...r.data,process_code:'B'}}),
      anotherDataset:r=>({...r,data:{...r.data,dataset_sha256:'e'.repeat(64)}}),
      anotherVersion:r=>({...r,data:{...r.data,model_version:'anotherVersion'}}),
      wrongState:r=>({...r,data:{...r.data,status:'retired'}}),
      ...(op==='activate'?{anotherApprover:r=>({...r,data:{...r.data,approved_by_user_id:21}})}:{}),
      missing:()=>undefined,lost:()=>{throw Error('lost');},bad:()=>({ok:true}),
      contradiction:r=>({...r,errorCode:'NO'}),wrongFlag:r=>({...r,ok:1}),
      ...Object.fromEntries(['id','model_version','training_run_evidence_id','training_run_id',
        'process_code','dataset_sha256','evidence_sha256','status',
        ({validate:'validated',approve:'approved',activate:'activated'})[op]+'_by_user_id',
        ({validate:'validated',approve:'approved',activate:'activated'})[op]+'_at',
        ...(op==='validate'?[]:['approval_note'])].map(k=>[k,r=>({...r,data:{...r.data,[k]:null}})]))
    })) await check(op,name,{reply,again:true},1,['warning']);
  }
  console.log('W4-3 synthetic decision receipts',count-failed,'/',count);
  if(failed) process.exitCode=1;
})();
