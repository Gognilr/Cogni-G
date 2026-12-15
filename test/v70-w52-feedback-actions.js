'use strict';
// Real feedback list and delegated actions; no writable IPC, task or role changes.
const vm=require('node:vm'), assert=require('node:assert/strict'), fs=require('node:fs');
const source=fs.readFileSync('src/renderer/pages/page-feedback-center.js','utf8');
const el={querySelector:()=>null,innerHTML:''};
const log=[], actions={};
let result, reads=0;
const action=(key,id)=>'data-action="'+key+'" data-id="'+id+'"';
action.on=()=>''; action.withEvent=action;
const ui={
  clearTimeout, currentPage:'page-feedback-center', currentUserInfo:{id:8}, document:{getElementById:()=>null},
  getPageContentEl:()=>el, showSkeleton:()=>{}, gwAction:action, gwRegisterActions:o=>Object.assign(actions,o),
  gwEmptyState:o=>o.title,gwEmpty:o=>o.title+o.desc,taskTypeLabels:{},taskStatusLabels:{},taskStatusTags:{},
  formatUtcDate:()=>'', icon:()=>'',t:k=>k,escapeHtml:String,closeTaskMenu:()=>log.push('close'),
  openTaskReport:id=>log.push('report:'+id),showFeedbackModal:id=>log.push('initial:'+id),
  completeFeedback:id=>log.push('await:'+id),openReviewModal:id=>log.push('review:'+id),
  api:{task:{list:async()=>{reads++;return result;}},graph:{listProcesses:async()=>[]},goldenBatch:{list:async()=>({ok:true,data:[]})}},
};
ui.window=ui;vm.createContext(ui);vm.runInContext(source,ui);
function task(state,id=7){return {id,task_status:state,task_name:'T'+id,task_code:'X',task_type:'A'};}
function list(row){return {tasks:[row],total:1};}
async function render(data){result=data;await ui.renderFeedbackCenter();return el.innerHTML;}
(async()=>{
  const cases=[
    ['feedback_completed','fb.openTaskReport','report:7'], ['reviewing','fb.openReportMenu','report:7'],
    ['review_completed','fb.openTaskReport','report:7'], ['decision_finalized','fb.showFeedbackModal','initial:7'],
    ['awaiting_feedback','fb.completeFeedback','await:7'], ['archived','fb.openTaskReport','report:7'],
  ];
  for(const [st,key,expected] of cases){
    ui._feedbackCenterTab=st==='archived'?'archived':'active';
    const html=await render(list(task(st)));
    assert.ok(html.includes(action(key,7)),html.slice(-400));
    assert.doesNotMatch(html,/再次反馈|可多次填写|fb\.reFeedback/);
    assert.match(html,/不能据此认定效果/);
    if(expected==='report:7') {
      assert.doesNotMatch(html,/fb\.showFeedbackModal|fb\.completeFeedback/);
      assert.ok(html.includes(action('fb.recordEffectiveness',7)));
    }
    if(st==='reviewing') assert.ok(html.includes(action('fb.openReviewModal',7)));
    actions[key](7);assert.ok(log.includes(expected));log.length=0;
  }
  ui._feedbackCenterTab='active';
  assert.match(await render({tasks:[],total:0}),/暂无处于反馈/);
  for(const bad of [undefined,{}, {ok:false,tasks:[],total:0},list(task('archived')),list(task('feedback_completed',0))])
    assert.match(await render(bad),/加载失败.*未能核实/);
  for(const invalidate of [
    ()=>{ui.currentUserInfo={id:8};},()=>{ui.currentPage='page-task-center';},
    ()=>{ui._feedbackCenterTab='archived';},()=>ui['leave_page-feedback-center'](),
    ()=>render(list(task('feedback_completed',42)))
  ]){
    let resolve;const start=reads;
    const pending=render(new Promise(r=>{resolve=r;}));
    await new Promise(r=>setImmediate(r));assert.equal(reads,start+1);
    el.innerHTML='next';await invalidate();const wanted=el.innerHTML;
    resolve(list(task('reviewing',37)));await pending;
    assert.equal(el.innerHTML,wanted);
    ui.currentPage='page-feedback-center';ui._feedbackCenterTab='active';
  }
  console.log('PASS T09 feedback list: six stages, empty vs failure, five late replies');
})().catch(e=>{console.error(e);process.exitCode=1;});
