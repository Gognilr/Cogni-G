'use strict';
const assert=require('node:assert/strict');
const {loadRenderer}=require('./helpers/renderer-vm');
function make(){
  const x={calls:[],result:true,dialogs:0,closed:0,task:{id:31,task_status:'reviewing'},summary:null,
    drafts:{count:0,items:[]},completed:{case_review_id:null,deviation_summary:null,experience_drafts:[]}};
  const body={innerHTML:''},footer={innerHTML:'',querySelector:()=>null};
  const dialog={open:true,addEventListener(){},classList:{contains:()=>false},
    querySelector:key=>key==='.modal-body'?body:key==='.modal-footer'?footer:null};
  const env=loadRenderer(['src/renderer/pages/page-task-center.js'],{
    currentUserInfo:{id:5},currentPage:'page-feedback-center',currentOperatorName:'synthetic',
    document:{getElementById:id=>id==='globalModal'?x.dialog:null},
    _capOpenModal:()=>x.dialog||null,_capModalVersion:0,setTimeout(){},
    showModal(){x.dialog=dialog;x.dialogs++;env.context._capModalVersion++;},
    closeModal(){x.closed++;x.dialog=null;},
    showConfirmModal(message,cb){x.dialog=dialog;env.context._capModalVersion++;
      x.confirm=()=>{x.dialog=null;return cb();};},
    window:{api:{
      task:{getById:async()=>x.task,transition:async(...args)=>{x.calls.push(args);return x.result;}},
      experienceDraft:{list:async()=>({ok:true,data:x.drafts})},
      loop:{generateDeviationSummary:async()=>x.summary,completeReview:async id=>{
        x.calls.push(['complete',id]);return x.completed;}},
    }}
  });
  return Object.assign(x,{env,body,footer,open:()=>env.call('openReviewModal',31),
    start:()=>env.call('startReview',31),archive:()=>env.call('archiveTask',31),
    complete:()=>{env.call('doCompleteReview',31);return env.call('_taskConfirmCompleteReview',31);},
    swap:()=>{env.context.currentUserInfo={id:5};}});
}
const mixed={total_recommendations:2,accepted_count:1,partially_accepted_count:0,rejected_count:1,pending_count:0,
  deviations:[{},{}],overall_conclusion:'synthetic'};
(async()=>{
  for(const reply of [{ok:false},{ok:true},false,null,1,undefined]){
    const x=make();x.result=reply;await x.start();assert.equal(x.dialogs,0);
    const y=make();y.task.task_status='feedback_completed';y.result=reply;y.archive();await y.confirm();
    assert.equal(y.env.toasts.some(t=>t.type==='success'),false);
  }
  for(const st of ['review_completed','feedback_completed']){
    const x=make();x.task.task_status=st;x.archive();await Promise.all([x.confirm(),x.confirm()]);
    assert.equal(x.calls.length,1);assert.equal(x.calls[0][1],'archived');
    assert.equal(x.calls[0][3].expected_status,st);assert.equal(x.calls[0][3].idempotency_key,'task-archive:31:'+st);
    assert.equal(x.env.toasts.at(-1).type,'success');
  }
  for(const task of [null,{id:31,task_status:'reviewing'},{id:32,task_status:'review_completed'},
    {id:31,task_status:'review_completed',is_archived:1}]){
    const x=make();x.task=task;x.archive();await x.confirm();assert.equal(x.calls.length,0);
  }
  for(const change of [x=>x.swap(),x=>{x.env.context.currentPage='page-task-center';},
    x=>{x.env.context._capModalVersion++;}]){
    const x=make();let release;x.result=new Promise(y=>{release=y;});
    const pending=x.start();await x.start();change(x);release(true);await pending;
    assert.equal(x.calls.length,1);assert.equal(x.dialogs,0);
    const y=make();y.task.task_status='feedback_completed';y.archive();const request=y.confirm();change(y);
    await request;assert.equal(y.calls.length,0);
    const z=make();await z.open();change(z);assert.equal(await z.complete(),false);assert.equal(z.calls.length,0);
    const late=make();await late.open();const c=late.complete();change(late);assert.equal(await c,false);
    assert.equal(late.closed,0);assert.equal(late.env.toasts.length,0);
  }
  const item={draft_id:1,status:'pending',source_task_id:31};
  for(const alter of [x=>{x.task.id=32;},x=>{x.summary=undefined;},x=>{x.summary={...mixed,pending_count:-1};},
    x=>{x.summary={...mixed,accepted_count:5};},x=>{x.drafts.count=1;},x=>{x.drafts={count:2,items:[item,item]};}]){
    const x=make();alter(x);await x.open();assert.match(x.body.innerHTML,/role="alert"/);
    assert.equal(await x.complete(),false);assert.equal(x.calls.length,0);
  }
  for(const change of [{deviation_summary:undefined},{case_review_id:3},
    {experience_drafts:[{source_task_id:32}]},{deviation_summary:{...mixed,accepted_count:0,pending_count:1}}]){
    const x=make();Object.assign(x.completed,change);await x.open();
    assert.equal(await x.complete(),false);assert.equal(x.closed,0);
  }
  for(const summary of [null,mixed]){
    const x=make();x.summary=summary;x.completed.deviation_summary=summary;
    if(summary){x.completed.case_review_id=9;x.completed.experience_drafts=[{source_task_id:31}];}
    await x.start();assert.equal(x.dialogs,1);assert.equal(await x.complete(),true);
    assert.equal(x.closed,1);assert.equal(x.env.toasts.at(-1).type,'success');
    assert.equal(x.env.toasts.at(-1).message.includes('#9'),!!summary);
  }
  console.log('PASS T09 review / archive continuity, malformed and legitimate receipts');
})().catch(e=>{console.error(e);process.exitCode=1;});
