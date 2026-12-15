'use strict';
// Frozen task copies: exercise the rendered fragments. Never invoke clone or a creation endpoint.
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const page=name=>fs.readFileSync('src/renderer/pages/page-'+name+'-center.js','utf8');
const task=page('task'),feedback=page('feedback'),decision=page('decision');
const option=(source,needle)=>{
  const matches=source.split('\n').filter(l=>l.includes(needle));
  assert.equal(matches.length,1,needle);
  return matches[0].trim().replace(/\+\s*$/,'');
};
const fragments=[
  option(task,"gwAction('task.menuCloneTask', tid)"),
  option(feedback,"gwAction('fb.cloneTask', tid)"),
  option(decision,"gwAction('dec.cloneTask', taskId)"),
  option(decision,'renderPartialCompletionWarning(_decisionAuditLogs, taskId, recs,'),
];
function draw(type,management=false) {
  const ctx={_managementView:management,taskObj:{task_type:type},t:{task_type:type},taskId:7,tid:7,
    gwAction:(name,id)=>'data-action="'+name+'" data-id="'+id+'"',escapeHtml:String,_decisionAuditLogs:[],
    _snapshots:[],recs:[{completion_truncated:1}]};
  ctx.window={t:s=>s};
  const i=decision.indexOf('function renderPartialCompletionWarning('),j=decision.indexOf('\nwindow.viewDecisionDetail',i);
  assert(i>=0&&j>i);
  vm.createContext(ctx);vm.runInContext(decision.slice(i,j),ctx);
  return fragments.map((s,index)=>{
    if(index===2)ctx.t=(s,p)=>s.replace('{n}',p?.n||'');
    return vm.runInContext('('+s+')',ctx);
  });
}
const unsupported=draw('scale_up_deduction');
for(const html of unsupported)assert.doesNotMatch(html,/data-action=|复制任务设置/);
assert.match(unsupported[3],/只收到 1 条完整建议/);
assert.match(unsupported[3],/放大推演页/);
const ordinary=draw('current_optimization');
for(const html of ordinary){assert.match(html,/复制任务设置/);assert.match(html,/data-id="7"/);}
assert.match(ordinary[3],/只收到 1 条完整建议/);
assert.equal(draw('current_optimization',true)[2],'');
assert.equal(draw('scale_up_deduction',true)[2],'');
console.log('PASS clone affordances: ordinary and scale-up across task, feedback, decision header, warning and management view');
