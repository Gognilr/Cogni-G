'use strict';
// 云端/Windows：tsc 后 node --test test/v70-w45-report-view.test.js。真实页面，合成 IPC 与内存库。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const ok = data => ({ ok: true, data });
const row = id => ({ task_id:id, task_name:'任务<'+id+'>', task_status:'decision_finalized',
  project_id:3, from_level:'lab', to_level:'pilot', scale_ratio:2, extrapolation_exceeded:0 });
const report = id => ({ ...row(id), from_label:'小试', to_label:'中试', prior:{status:'unavailable',entries:[]},
  rows:[{ target_code:'x', target_name:'指标', range_min:1, range_max:3, actual_value:2, verdict:'hit' }],
  counts:{hit:1,miss:0,pending:0,total:1}, disclosures:[] });
function page() {
  const els = {}, actions = {};
  const el = (id,value='') => (els[id]={id,value,innerHTML:'',disabled:false});
  const c = {
    currentPage:'page-scaleup-center', currentUserInfo:{id:1}, taskStatusLabels:{}, setTimeout(){},
    document:{getElementById:id=>els[id] || null}, getPageContentEl:()=>els.content,
    t:(key,v={})=>key.replace(/{(\w+)}/g,(_,k)=>v[k]), escapeHtml:s=>String(s??'').replaceAll('<','&lt;').replaceAll('>','&gt;'),
    icon:()=>'', gwAction:Object.assign((k,...a)=>[k,...a].join(':'),{on:()=>''}),
    gwRegisterActions:x=>Object.assign(actions,x), gwApiErr:()=>'', gwFieldLabelInit:async()=>{}, gwFieldLabel:x=>x,
    gwTabs:()=>'', gwEmpty:x=>[x.title,x.action].join(' '), gwEmptyState:x=>x.title, formatUtcDate:x=>x,
    gwParseNum:x=>x==null?null:parseFloat(x), gwSvcMsgList:()=>[], isOperatorRole:()=>false, moduleEnabled:()=>false,
    showToast(){}, showModal:()=>el('suMapBody'), acquireCapabilityToken:async()=>'synthetic',
    GwFeatureModules:{unwrap:r=>r && r.ok?r.data:null,scaleupState:{get:k=>k==='projectId'?3:'project'}},
    api:{scaleup:{
      listProjects:async()=>ok([{id:3,name:'P'}]), getProject:async()=>ok(c._scaleupDetailCache),
      projectSummary:async()=>ok({project:{id:3},level_completion:{},latest_run:null}),
      listFieldMappings:async()=>ok({mappings:[]}), confirmFieldMapping:async()=>ok({id:6})
    },scaleupDeduction:{
      list:async()=>ok([row(8),row(4)]),report:async q=>ok(q.task_id?report(q.task_id):[report(8),report(4)])
    }}
  };
  c.window=c; vm.createContext(c);
  for (const f of ['scaleup-api','scaleup-dashboard-contract','page-scaleup-center']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/renderer/pages/'+f+'.js'),'utf8'),c);
  }
  c._scaleupDetailCache={id:3,name:'P',status:'active',levels:{lab:{process_code:'L'},pilot:{process_code:'P'},prod:{process_code:'T'}}};
  return {c,el,actions};
}
test('项目摘要与报告同取最新任务，旧运行与其他任务不混入；拒绝/串号不能回退',async()=>{
  const {c,el,actions}=page(), box=el('scaleupDashBox'), out=el('scaleupReportBox');
  const api=c.api.scaleupDeduction;
  await c.scaleupRenderDashboardBox(3);
  await c.scaleupRenderReportBox(3);
  for (const target of [box,out]) {
    assert.match(target.innerHTML,/任务&lt;8&gt;/);
    assert.match(target.innerHTML,/命中 1 项 · 偏离 0 项 · 待实测 0 项/);
  }
  assert.doesNotMatch(box.innerHTML,/任务&lt;4&gt;|数据不足|μ\*/);
  assert.match(out.innerHTML,/任务&lt;4&gt;/);
  for (const data of [{ok:false},ok(report(4)),ok({}),ok({...report(8),project_id:99})]) {
    api.report=async()=>data; await c.scaleupRenderDashboardBox(3);
    assert.match(box.innerHTML,/重试/); assert.doesNotMatch(box.innerHTML,/命中 1 项|还没有放大推演|数据不足/);
  }
  api.list=async()=>ok([]); await actions['scaleup.retrySummary'](3);
  assert.match(box.innerHTML,/还没有放大推演/);
});
test('详情失败不引导新建；报告异常与合法空、迟到返回、换用户、换项目',async()=>{
  const {c,el,actions}=page(), content=el('content'), box=el('scaleupReportBox');
  c.api.scaleup.getProject=async()=>({ok:false});
  await c.renderScaleupCenter();
  assert.match(content.innerHTML,/重试/); assert.doesNotMatch(content.innerHTML,/暂无放大项目/);
  const api=c.api.scaleupDeduction;
  for (const x of [ok({}),ok([null]),{ok:false,data:[]},ok([report(8),report(8)])]) {
    api.report=async()=>x; await c.scaleupRenderReportBox(3);
    assert.match(box.innerHTML,/重试/); assert.doesNotMatch(box.innerHTML,/还没有放大推演/);
  }
  let finish;
  api.report=()=>new Promise(resolve=>{finish=resolve;});
  const old=c.scaleupRenderReportBox(3);
  api.report=async()=>ok([]); await actions['scaleup.retryReport'](3);
  finish(ok([report(4)])); await old;
  assert.match(box.innerHTML,/还没有放大推演报告/);
  for(const change of [()=>{c.currentUserInfo={id:2};},()=>{c._scaleupProjectId=9;}]) {
    api.report=()=>new Promise(resolve=>{finish=resolve;});
    const pending=c.scaleupRenderReportBox(3); change(); finish(ok([report(8)])); await pending;
    assert.doesNotMatch(box.innerHTML,/任务&lt;8&gt;/);
  }
});
test('归档可读项目/报告，不给编辑、映射、实测、发起入口',async()=>{
  const {c,el}=page(), p=c._scaleupDetailCache, box=el('scaleupReportBox');
  p.status='archived'; assert.match(c._scaleupRenderProjectList([p]),/已归档/);
  for (const tab of ['project','deduce']) {
    c._scaleupTab=tab; const html=c._scaleupRenderDetail(p,true);
    assert.match(html,/已归档/);assert.doesNotMatch(html,/showLevelModal|showFieldMappingModal|suDedStartBtn/);
  }
  await c.scaleupRenderReportBox(3);
  assert.match(box.innerHTML,/dedExport/);assert.doesNotMatch(box.innerHTML,/dedFeedback/);
});
test('两个运行先后返回隔离；无资格不冒充全局敏感度；读取失败可重试',async()=>{
  const {c,el}=page(), box=el('scaleupRiskBox');
  const runs=[21,22].map(id=>({id,project_id:3,from_level:'lab',to_level:'pilot',
    risk_json:JSON.stringify({project_id:3,run_id:id,sensitivity:[{field_code:'ONLY'+id,rank:1,base_value:2,swing:0.1}]})}));
  let finish;
  c._scaleupRiskRunId=21; c.api.scaleup.listRuns=()=>new Promise(resolve=>{finish=resolve;});
  const old=c.scaleupRenderRiskBox(3,true); await new Promise(resolve=>setImmediate(resolve));
  c._scaleupRiskRunId=22; c.api.scaleup.listRuns=async()=>ok(runs);
  await c.scaleupRenderRiskBox(3,true); finish(ok([runs[0]]));await old;
  assert.match(box.innerHTML,/ONLY22/);assert.doesNotMatch(box.innerHTML,/ONLY21|μ\*=/);
  const forged=c.scaleupRenderRiskResult({run_id:22,project_id:3},[{run_id:22,mu_star:9,field_code:'not-qualified'}],{});
  assert.doesNotMatch(forged,/μ\*=|not-qualified/);
  c.api.scaleup.listRuns=async()=>({ok:false});await c.scaleupRenderRiskBox(3,true);
  assert.match(box.innerHTML,/重试/);assert.doesNotMatch(box.innerHTML,/暂无可评估推演记录/);
});
test('映射按入口锁定工艺对；成功后即便不关弹层也刷新就绪',async()=>{
  const {c,el}=page(), calls=[];
  const legacy=el('suFrom','pilot'); el('suTo','prod'); el('suDedFrom','lab');el('suDedTo','pilot');
  el('suDedBase','1');el('suDedReadiness');el('suDedStartBtn');
  c.api.scaleup.listFieldMappings=async p=>{calls.push([p.from_process_code,p.to_process_code]);return ok({mappings:[]});};
  c.api.scaleupDeduction.assess=async()=>{calls.push('assess');return ok({ready:false,blocks:[]});};
  await c.scaleupShowFieldMappingModal('legacy');legacy.value='lab';
  await c.scaleupConfirmFieldMapping(6);
  assert.deepEqual(calls.filter(Array.isArray),[['P','T'],['P','T']]);
  assert.equal(calls.filter(x=>x==='assess').length,1);
});
test('真实 upsertLevel + SQLite：合法写入，归档后新增/改写均拒绝，历史原样保留',async t=>{
  const db=new DatabaseSync(':memory:');
  const stub=(name,exports={})=>{const key=require.resolve('../dist/'+name);require.cache[key]={id:key,filename:key,loaded:true,exports};};
  stub('main/database',{getDatabase:()=>db});
  for (const k of ['process','graph','task','audit','settings']) stub('repositories/'+k+'-repository');
  for (const k of ['ml-task-feature-context','ml-bridge-service','task-context-builder','economic-calc-service','run-manifest-service','workflow-service','scaleup-field-mapping-service','data-provenance-service','task-value-evidence-service','scaleup-deduction-outbound']) stub('services/'+k);
  const {scaleupService:svc}=require('../dist/services/scaleup-service');
  db.exec("CREATE TABLE scaleup_projects(id INTEGER PRIMARY KEY,status);INSERT INTO scaleup_projects VALUES(3,'active'); CREATE TABLE scaleup_levels(project_id,level,process_code,scale_basis_json,dataset_note,UNIQUE(project_id,level));");
  const write=(level,n)=>svc.upsertLevel({project_id:3,level,scale_basis:{volume_m3:n}});
  write('lab',2);write('lab',3);
  const read=()=>db.prepare('SELECT * FROM scaleup_levels').all(), before=read();
  assert.equal(JSON.parse(before[0].scale_basis_json).volume_m3,3);
  db.exec("UPDATE scaleup_projects SET status='archived'");
  for (const level of ['lab','prod']) assert.throws(()=>write(level,4),/归档/);
  assert.deepEqual(read(),before);
  await t.test('真实列表/报告服务：同秒取新任务，忽略其他项目及回收站，历史数据可读',async()=>{
    const {scaleupDeductionService:ded}=require('../dist/services/scaleup-deduction-service');
    const reports=require('../dist/services/scaleup-deduction-report');
    db.exec(`
      CREATE TABLE analysis_tasks(id,task_status,task_name,is_archived);
      INSERT INTO analysis_tasks VALUES (4,'decision_finalized','旧任务',0),(8,'decision_finalized','新任务',0),
        (9,'decision_finalized','已移入回收站',1),(10,'decision_finalized','其他项目',0);
      CREATE TABLE scaleup_deduction_tasks(task_id,project_id,from_level,to_level,base_task_id,scale_ratio,extrapolation_exceeded,unmapped_count,ml_prior_status,created_at);
      INSERT INTO scaleup_deduction_tasks SELECT id,CASE WHEN id=10 THEN 4 ELSE 3 END,'lab','pilot',1,2,0,0,'unavailable','2026-01-01 10:00:00' FROM analysis_tasks;
      CREATE TABLE recommendations(id,task_id,action_target_code,action_target_name,action_direction,suggested_range_min,suggested_range_max,unit,risk_level,expert_decision_status);
      INSERT INTO recommendations VALUES(1,8,'x','指标','adjust',1,3,NULL,'low','accepted');
      CREATE TABLE execution_feedbacks(id,task_id,feedback_time,actual_result_summary,actual_execution_note,deviation_reason,actual_values_json);
      INSERT INTO execution_feedbacks VALUES(1,8,NULL,NULL,NULL,NULL,'{"x":5}'),(2,8,NULL,NULL,NULL,NULL,'{"x":2}');
    `);
    const {c,el}=page(), box=el('scaleupDashBox'), out=el('scaleupReportBox');
    c._scaleupDetailCache.status='archived';
    const requests=[];
    c.api.scaleupDeduction.list=async q=>ok(ded.listByProject(q.project_id));
    c.api.scaleupDeduction.report=async q=>{
      requests.push({...q});
      return ok(q.task_id ? reports.getDeductionReport(q.task_id) : reports.listDeductionReports(q.project_id));
    };
    await c.scaleupRenderDashboardBox(3);await c.scaleupRenderReportBox(3);
    assert.deepEqual(requests,[{task_id:8},{project_id:3}]);
    for (const target of [box,out]) {
      assert.match(target.innerHTML,/新任务/);assert.match(target.innerHTML,/命中 1 项 · 偏离 0 项/);
      assert.match(target.innerHTML,/预测命中率 100/);assert.doesNotMatch(target.innerHTML,/已移入回收站|其他项目|dedFeedback/);
    }
    assert.match(out.innerHTML,/旧任务/);assert.doesNotMatch(box.innerHTML,/旧任务/);
  });
  db.close();
});
