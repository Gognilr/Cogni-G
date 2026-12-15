'use strict';
// 合成用户、详情、节点与 IPC。只运行正式定稿入口、动作分派和状态回执代码。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname,'../src/renderer/pages/page-'+name+'.js'),'utf8');
const decision = read('decision-center'), task = read('task-center');
function part(text, begin, end) {
  const i = text.indexOf(begin), j = text.indexOf(end, i);
  assert(i >= 0 && j > i, begin);
  return text.slice(i,j);
}
const action = decision.split('\n').find(line=>line.includes("'dec.confirmCompleteDecision':"));
assert(action);
const script = new vm.Script([
  part(decision,'function _isManagementEvidenceView()', 'function _n2Tone('),
  part(decision,'window.confirmCompleteDecision =','// B18:'),
  part(task,'window.transitionTask =','window.softArchiveTask ='),
  'window.actions={'+action+'};'
].join('\n'));

const waiting = 'awaiting_expert_decision', final = 'decision_finalized';
function boot(status = waiting, mutate = ()=>{}) {
  const writes = [], pages = [], toasts = [];
  let closes = 0, reads = 0, dialogs = 0;
  const row = {id:7,task_status:status};
  const page = {querySelector:s=>s==='#decisionDetailContent'?x.root:null};
  const x = {
    currentUserInfo:{id:5,role:'operator'},currentOperatorName:'A',currentPage:'page-decision-center',
    _n2Request:3,_currentDecisionTaskId:7,_decisionManagementSummary:false,_capModalVersion:1,
    root:{}, _capOpenModal:()=>x.modal, getPageContentEl:()=>page, t:k=>k, gwApiErr:()=>'',gwAction:()=>'',
    switchPage:p=>pages.push(p),closeModal:()=>closes++,showModal:()=>dialogs++,showToast:(m,type)=>toasts.push(type),
    api:{task:{
      getById:async id=>{ assert.equal(id,7); reads++; await Promise.resolve(); return mutate('read',x,row); },
      transition:async (id,to,actor,opts)=>{
        writes.push([id,to,actor,opts.expected_status,opts.idempotency_key]);
        await Promise.resolve();
        return mutate(to,x,true);
      }
    }}
  };
  x.window=x;
  script.runInNewContext(x);
  const click=(id=7,pending=0,request=3)=>x.actions['dec.confirmCompleteDecision'](id,pending,request);
  return {x,click,writes,pages,toasts,counts:()=>[reads,dialogs,closes]};
}

(async()=>{
  for (const phase of [waiting,final]) {
    for (const receipt of [false,null,undefined,0,1,'true',{ok:true},{ok:false},Error('no authority')]) {
      const f=boot('result_generated',(at,x,value)=>{
        if(at!==phase) return value;
        if(receipt instanceof Error) throw receipt;
        return receipt;
      });
      await f.click(); await new Promise(resolve=>setImmediate(resolve));
      assert.equal(f.writes.length,phase===waiting?1:2,'do not advance without recovery receipt');
      assert.deepEqual(f.pages,[]); assert.deepEqual(f.toasts,['error']);
    }
  }
  for(const status of [waiting,'result_generated']) {
    const f=boot(status,(at,x,value)=>at==='read'?Object.freeze(value):value);
    await Promise.all([f.click(),f.click()]);
    assert.deepEqual(f.counts(),[1,0,0]);
    const expected=[[7,final,'A',waiting,'task-transition:7:'+waiting+':'+final]];
    if(status!==waiting) expected.unshift([7,waiting,'A',status,'decision-recovery:7']);
    assert.deepEqual(f.writes,expected);
    assert.deepEqual(f.toasts,['success']); assert.deepEqual(f.pages,['page-feedback-center']);
  }
  for(const row of [null,{id:8,task_status:waiting},{id:'7',task_status:waiting},{id:7,task_status:'archived'},
    {ok:false,id:7,task_status:waiting}]) {
    const f=boot(waiting,()=>row);
    await f.click(); assert.deepEqual(f.writes,[]); assert.deepEqual(f.toasts,['error']);
  }
  for(const phase of ['read',waiting,final]) {
    for(const change of [x=>{x.currentUserInfo={id:5};},x=>{x.currentUserInfo.id=8;},x=>{x.currentPage='page-dashboard';},
      x=>{x._currentDecisionTaskId=8;},x=>{x._n2Request++;},x=>{x.root={};},x=>{x.modal={};},x=>{x._capModalVersion++;}]) {
      const f=boot('result_generated',(at,x,value)=>{ if(at===phase) change(x); return value; });
      await f.click();
      assert.equal(f.writes.length,['read',waiting,final].indexOf(phase));
      assert.deepEqual(f.counts(),[1,0,0]); assert.deepEqual(f.pages,[]); assert.deepEqual(f.toasts,[]);
    }
  }
  const f=boot();
  await f.click(7,1); await f.click(7,0,2); await f.click('7'); await f.click(8);
  assert.deepEqual(f.counts(),[0,1,0]); assert.deepEqual(f.writes,[]);
  assert(decision.includes("gwAction('dec.confirmCompleteDecision', taskId, pendingCount, request)"));
  console.log('PASS decision handoff: direct, recovery, double click, 18 bad replies, 5 mismatches, 24 stale boundaries');
})().catch(err=>{console.error(err); process.exitCode=1;});
