'use strict';
// 真实 transitionTask 与反馈页脚本；只替换导航宿主、授权读取及状态流转 IPC。
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const read = n => fs.readFileSync(path.join(__dirname, '../src/renderer/pages/page-' + n + '.js'), 'utf8');
const task = read('task-center');
const transition = task.slice(task.indexOf('window.transitionTask ='), task.indexOf('window.softArchiveTask =', task.indexOf('window.transitionTask =')));
const runner = new vm.Script(transition + '\n' + read('feedback-center'));
const center = 'page-feedback-center';
const saved = {keyword:'other', page:3, pageSize:16, tab:'archived'};
const valid = {id:7, task_name:'A<old>', task_code:'T7', is_archived:0, task_status:'decision_finalized'};
const flush = () => new Promise(resolve => setImmediate(resolve));
function start(readTask = async()=>valid, blocked = false) {
  const calls = {reads:[], lists:[], writes:[], opens:[], other:0};
  const el = {innerHTML:'', querySelector:()=>null};
  const x = {
    currentUserInfo:{id:1}, currentOperatorName:'operator', currentPage:'page-decision-center', clearTimeout,
    t:k=>k, showToast:()=>{}, showSkeleton:node=>{node.innerHTML='...';},
    getPageContentEl:()=>x.el,el, document:{getElementById:()=>null},
    gwRegisterActions:a=>{ x.actions=a; }, gwAction:(name,...args)=>'data-test="'+[name,...args].join(':')+'"',
    escapeHtml:s=>String(s).replace(/</g,'&lt;'), gwEmpty:()=> 'error', taskStatusLabels:{},
    showFeedbackModal:id=>calls.opens.push(id), completeFeedback:id=>calls.opens.push('resume:'+id),
    openTaskReport:id=>calls.opens.push('report:'+id),
    viewTaskDetail:id=>calls.opens.push('detail:'+id),
    api:{
      task:{transition:async(...params)=>{calls.writes.push(params); return true;},
        getById:async id=>{calls.reads.push(id);return readTask();},
        list:async q=>{calls.lists.push(q);throw Error('stop after params');}},
      graph:{listProcesses:async()=>{calls.other++;return [];}}
    },
    switchPage:p=>{
      assert.equal(p,center); if(blocked) return;
      x.currentPage=p;
      x['applyPageState_'+center](saved); // B4 同步恢复
      Promise.resolve().then(()=>x.renderFeedbackCenter()); // ensurePageRuntime
    }
  };
  x.window=x; runner.runInNewContext(x);
  const done = async()=>{assert.equal(await x.transitionTask(7,'decision_finalized','awaiting_expert_decision',()=>true),true);await flush();};
  const click = name=>{
    const opt = Array.from(el.innerHTML.matchAll(/data-test="([^"]+)"/g)).map(m=>m[1].split(':')).find(p=>p[0]===name);
    assert.ok(opt,'missing '+name+' in '+el.innerHTML);
    return ()=>x.actions[name](...opt.slice(1).map(Number));
  };
  return {calls,x,el,done,click};
}
(async()=>{
  const a=start(); await a.done();
  assert.equal(a.calls.lists.length,0,'old archived filter swallowed task: '+JSON.stringify(a.calls.lists));
  assert.deepEqual(a.calls.reads,[7]);assert.equal(a.calls.other,0);
  assert.equal(a.calls.writes.length,1); assert.deepEqual(a.calls.opens,[]);
  assert.match(a.el.innerHTML,/A&lt;old>/); assert.match(a.el.innerHTML,/T7/);
  a.x['applyPageState_'+center](saved);await flush(); // B4 迟到
  assert.deepEqual(a.calls.reads,[7]);assert.equal(a.calls.lists.length,0);
  const state=a.x['getPageState_'+center]();
  assert.equal(state.tab,'archived'); assert.equal(state.page,3); assert.equal(state.keyword,'other');
  assert.doesNotMatch(JSON.stringify(state),/T7|landing|taskId/i);
  const proceed=a.click('fb.landingFeedback'); proceed(); a.click('fb.landingDetail')();
  assert.deepEqual(a.calls.opens,[7,'detail:7']);
  a.click('fb.landingBack')(); await flush();
  assert.equal(a.calls.lists.length,1);assert.equal(a.calls.lists[0].offset,32);
  assert.equal(a.calls.lists[0].task_status,'archived');assert.equal(a.calls.lists[0].keyword,'other');
  proceed(); assert.deepEqual(a.calls.opens,[7,'detail:7']);
  const b=start(async()=>({...valid,task_status:'awaiting_feedback',is_archived:null}));await b.done();
  const old=b.click('fb.landingFeedback');old();b.x.currentUserInfo={id:1};old();assert.deepEqual(b.calls.opens,['resume:7']);
  for(const row of [null, false, {ok:true,...valid},{...valid,id:8},{...valid,is_archived:1},
    {...valid,task_status:'archived'},{...valid,task_status:'draft'}, {...valid,is_archived:undefined},new Error('denied')]){
    let current=row;const bad=start(async()=>{if(current instanceof Error)throw current;return current;});
    await bad.done();assert.doesNotMatch(bad.el.innerHTML,/T7|fb.landingFeedback|fb.landingDetail/);
    assert.equal(bad.calls.lists.length,0);current=valid;bad.click('fb.landingRetry')();await flush();
    assert.match(bad.el.innerHTML,/T7/);assert.equal(bad.calls.writes.length,1);
  }
  for(const change of [x=>{x.currentUserInfo={id:1};},x=>{x.currentUserInfo.id=2;},x=>{x.currentPage='page-task-center';},
    x=>{x.el={};},x=>x['leave_'+center]()]){
    let resolve;const later=start(()=>new Promise(r=>{resolve=r;}));await later.done();
    change(later.x);resolve(valid);await flush();assert.doesNotMatch(later.el.innerHTML,/T7/);
    assert.equal(later.calls.other,0);assert.deepEqual(later.calls.opens,[]);
  }
  for(const status of ['feedback_completed','reviewing','review_completed']){
    const result=start(async()=>({...valid,task_status:status}));await result.done();
    assert.deepEqual(result.calls.opens,[]);assert.deepEqual(result.calls.lists,[]);
    assert.match(result.el.innerHTML,/查看报告/);assert.doesNotMatch(result.el.innerHTML,/fb.landingFeedback/);
    const view=result.click('fb.landingReport');
    view();assert.deepEqual(result.calls.opens,['report:7']);
    result.x.document.getElementById=id=>id==='globalModal'?{}:null;view();
    result.x.document.getElementById=()=>null;
    await result.x.renderFeedbackCenter();view();
    const after=result.click('fb.landingReport');
    result.x.currentUserInfo={id:1};after();
    assert.deepEqual(result.calls.opens,['report:7']);
    assert.equal(result.calls.writes.length,1);
  }
  for(const status of ['decision_finalized','awaiting_feedback']){
    const early=start(async()=>({...valid,task_status:status}));await early.done();
    assert.doesNotMatch(early.el.innerHTML,/fb.landingReport/);
    early.x.actions['fb.landingReport'](early.x._feedbackListVersion);
    assert.deepEqual(early.calls.opens,[]);
  }
  const onPage=start(async()=>({...valid,task_status:'feedback_completed'}));await onPage.done();
  const report=onPage.click('fb.landingReport');onPage.click('fb.landingBack')();await flush();report();
  assert.deepEqual(onPage.calls.opens,[]);assert.equal(onPage.calls.lists[0].offset,32);
  assert.equal(onPage.calls.lists[0].task_status,'archived');assert.equal(onPage.calls.lists[0].keyword,'other');
  console.log('PASS T09: same task report on three stages, guarded stale actions and unchanged list filters.');
  const denied=start(undefined,true);await denied.done();denied.x.currentPage=center;await denied.x.renderFeedbackCenter();
  assert.deepEqual(denied.calls.reads,[]);assert.equal(denied.calls.lists.length,1);
  console.log('PASS T09 decision → feedback: saved filters intact, scoped id, 9 unavailable, 5 stale, blocked navigation');
})().catch(e=>{console.error(e);process.exitCode=1;});
