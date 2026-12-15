'use strict';
// Only renderer functions and synthetic IPC replies. No actual picker, export or registry.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync('src/renderer/pages/page-task-center.js', 'utf8');
function segment(a,b) {
  const start=source.indexOf(a), stop=source.indexOf(b,start);
  assert(start>=0 && stop>start,a);
  return source.slice(start,stop);
}
const script = new vm.Script(segment('var _taskReportExportBusy','function _buildPrintableHtml') +
  segment('function _ctReportFmtTime','function _buildReportHtml'));
const file = {ok:true, filePath:'SYNTHETIC', reportId:20, artifactSha256:'a'.repeat(64)};
const report = {id:20,entity_type:'task',entity_id:9,report_type:'formal_task_analysis',
  content_sha256:'b'.repeat(64),generated_at:'2026-12-05 00:15:00'};
const data = {filePath:file.filePath,sha256:file.artifactSha256,registered:true,report};
function boot(){
  const x = {
    currentUserInfo:{id:5},currentPage:'page-feedback-center',api:{report:{}},
    overlay:{querySelector:()=>({innerHTML:'synthetic'})},notices:[],sends:[],
    document:{getElementById:id=>id==='taskReportOverlay'?x.overlay:null},
    t:(s,params)=>s.replace('{at}',params?.at || ''),gwApiErr:e=>e.message||e.error||'未知错误',
    showToast:(s,type)=>x.notices.push([s,type]),icon:()=>'',_buildPrintableHtml:s=>s
  };
  x.window=x; script.runInNewContext(x); x._taskReportTaskId=7;x._ctReportOwner=x._ctReceiptView();
  x._ctReportPreview=x._ctPreviewMarker({id:7,task_code:'TASK7'},[],{ok:true,data:[]});
  for (const name of ['exportPdfRegistered','exportDocRegistered','pickAndVerify']) {
    x.api.report[name]=(...args)=>new Promise((resolve,reject)=>x.sends.push({name,args,resolve,reject}));
  }
  return x;
}
async function run(method,response) {
  const x=boot(), job=x[method]('TASK7');
  if(response==='throw') x.sends[0].reject(Error('private error')); else x.sends[0].resolve(response);
  await job; assert.equal(x._taskReportExportBusy,false);return x.notices;
}
function reportPage(){
  const x=boot();
  const task={id:7,task_code:'R7',task_type:'current_optimization',process_code:'A',production_batch_id:'1',cycle_id:7,
    task_status:'feedback_completed',target_summary:'goal',confidentiality_level:'restricted'};
  const detail={task:{...task},process_metric_values:[{task_id:7,actual_value:0}]};
  const api=x.api;
  x.overlay=null;
  x.currentOperatorName='synthetic';x.ensureFieldMeta=async()=>{};
  x.document.createElement=()=>({style:{},querySelector:()=>({innerHTML:'synthetic'}),remove(){if(x.overlay===this)x.overlay=null;}});
  x.document.body={appendChild:el=>{x.overlay=el;}};
  api.task={getById:async()=>task,getDetail:async()=>detail};
  api.settingsControl={getPreference:async()=>''};
  api.recommendation={listByTask:async()=>[{task_id:7}],getFeedbacks:async()=>[{task_id:7}]};
  api.audit={listDecisionSnapshots:async()=>[{task_id:7}],listAuditLogsByTask:async()=>[{action_target_type:'analysis_task',action_target_id:7}],computeKAnonymity:async()=>null};
  api.ml={getPrediction:async()=>null};
  api.productionEvidence={listByTask:async(id,limit)=>{
    assert.equal(id,7); assert.equal(limit,1);return {ok:true,data:[]};
  }};
  x._buildReportHtml=(task,detail,recs,feedbacks,wm,op,today,evidence)=>{
    x.seen={task,detail,recs,feedbacks,evidence};
    return 'SYNTHETIC REPORT';
  };
  return {x,task,detail,api};
}
async function scopeCases() {
  const bad=[
    b=>{b.detail.task.process_code='B';},
    b=>{b.detail.task.production_batch_id='2';},
    b=>{b.detail.task.task_status='archived';},
    b=>{b.detail.task.cycle_id=8;},
    b=>{b.detail.task.confidentiality_level='other';},
    b=>{b.detail.task.analysis_completed_at='2026-12-01 01:02:03';},
    b=>{b.detail.task.updated_at='2026-12-01 01:02:03';},
    b=>{b.api.recommendation.listByTask=async()=>[{task_id:8}];},
    b=>{b.api.recommendation.getFeedbacks=async()=>[{}];},
    ...['raw_materials','process_units','process_stages','raw_material_metrics','process_metric_values',
      'stage_result_values','product_result_values'].map(key=>b=>{b.detail[key]=[{task_id:8}];})
  ];
  for (const change of bad) {
    const b=reportPage(); change(b); await b.x.openTaskReport(7);
    assert.equal(b.x.overlay,null,'mismatched report rendered');
    assert.equal(b.x.notices.at(-1)[1],'error');
  }
  const b=reportPage();
  b.detail.task.unread=0;b.task.unread=1;
  await b.x.openTaskReport(7);assert(b.x.overlay);
  assert.equal(b.x.seen.detail.process_metric_values[0].actual_value,0);
  assert.equal(b.x.seen.evidence.snapshots.length,1); assert.equal(b.x.seen.evidence.auditLogs.length,1);
  b.api.audit.listDecisionSnapshots=async()=>[{task_id:7},{task_id:9}];
  b.api.audit.listAuditLogsByTask=async()=>[{action_target_type:'recommendation',action_target_id:7}];
  b.api.audit.computeKAnonymity=async()=>({task_id:9,k:5});
  b.api.ml.getPrediction=async()=>({task_id:8,prediction_json:'[]'});
  await b.x.openTaskReport(7);assert(b.x.overlay);
  const evidence=b.x.seen.evidence;
  assert(evidence.ml._reportUnavailable && evidence.kAnonymity._reportUnavailable);
  assert(evidence.snapshotsUnavailable && evidence.auditUnavailable);
  assert.equal(evidence.snapshots.length+evidence.auditLogs.length,0);
  b.detail.task.process_code='B';await b.x.openTaskReport(7);assert.equal(b.x.overlay,null);
  for(const method of ['exportReportPdf','exportReportDoc','printTaskReport','verifyExportedReport']) {
    for(const change of [x=>{x.currentPage='other';},x=>{x.currentUserInfo={id:5};}]) {
      const {x}=reportPage();x.print=()=>x.sends.push('print');
      await x.openTaskReport(7);assert(x.overlay);change(x);
      const pending=x[method]('R7');
      assert.equal(x.sends.length,0,'operation sent on a stale overlay');
      await pending;assert.equal(x.overlay,null);
    }
  }
  console.log('PASS 04-R: 16 required mismatches, optional evidence isolation, unread, old report and 8 stale actions.');
}
(async()=>{
  await scopeCases();
  const verify='verifyExportedReport';
  for (const kind of ['Pdf','Doc']) {
    const method='exportReport'+kind;
    for (const invalid of [{ok:true},null,true,{...file,reportId:0},{...file,artifactSha256:'bad'},
      {...file,filePath:' '},{...file,ok:1},{...file,error:'bad'},{...file,errorMsg:'bad'},
      {...file,canceled:true},{ok:false,error:'failed'},'throw']) {
      const [[msg,level]]=await run(method,invalid);
      assert(['error','warning'].includes(level),kind+' invalid receipt');
      assert.match(msg,/目标位置/);assert.doesNotMatch(msg,/SYNTHETIC|private error/);
    }
    const x=boot(), pending=x[method]('TASK7');
    await x[method]('TASK7');assert.equal(x.sends.length,1);
    assert.equal(x.sends[0].name,'export'+kind+'Registered');
    assert.deepEqual(JSON.parse(JSON.stringify(x.sends[0].args)),['synthetic','TASK7',
      {entity_type:'task',entity_id:7,report_type:'formal_task_analysis',preview:JSON.stringify([7,'TASK7',null,null,null,null])}]);
    x.sends[0].resolve(file);await pending;assert.equal(x.notices[0][1],'success');
    assert.match(x.notices[0][0],/SYNTHETIC/);
    assert.equal((await run(method,{canceled:true}))[0][1],'info');
  }
  const [match]=await run(verify,{ok:true,data});
  assert.equal(match[1],'success');assert.match(match[0],/导出时间/);assert.match(match[0],/仅核对文件指纹/);
  assert.match((await run(verify,{ok:true,data:{...data,registered:false,report:null}}))[0][0],/未匹配本机登记/);
  assert.deepEqual(await run(verify,{ok:true,data:{canceled:true}}),[]);
  assert.deepEqual(await run(verify,{ok:false,errorMsg:'报告验证失败：未登记'}),[['报告验证失败：未登记','error']]);
  for(const invalid of [null,{}, {...data,registered:'true'},{...data,registered:false},
    {...data,report:null},{...data,sha256:'x'},{...data,filePath:''},{...data,errorCode:'bad'},
    {...data,canceled:true}, ...[{id:-1},{content_sha256:'bad'},{generated_at:'2026-02-29 12:00:00'},
      {generated_at:''}].map(update=>({...data,report:{...report,...update}}))]){
    assert.equal((await run(verify,{ok:true,data:invalid}))[0][1],'error');
  }
  for(const method of [verify,'exportReportPdf','exportReportDoc']) {
    for(const change of [x=>{x.currentUserInfo={id:5};},x=>{x.currentUserInfo.id=9;},
      x=>{x.currentPage='other';},x=>{x._taskReportTaskId=9;},x=>{x.overlay={};},x=>{x._ctReportRequest++;}]) {
      const x=boot(),job=x[method]('TASK7'); change(x);
      x.sends[0].resolve(method===verify?{ok:true,data}:file);await job;
      assert.deepEqual(x.notices,[]);assert.equal(x._taskReportExportBusy,false);
    }
  }
  const x=boot(), slow=x[verify](), fast=x[verify]();
  x.sends[1].resolve({ok:true,data:{canceled:true}});await fast;
  x.sends[0].resolve({ok:true,data});await slow;assert.deepEqual(x.notices,[]);
  console.log('PASS 04-Q: registration, cancellation, file fingerprint, 37 bad receipts, 18 stale views and late verification.');
})().catch(e=>{console.error(e);process.exitCode=1;});
