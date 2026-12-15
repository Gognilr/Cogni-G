// W4-3: isolated browser. Real dialogs and delegated actions, synthetic IPC; never grants production access.
'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const app = require('node:fs').readFileSync('src/renderer/app.js','utf8');
function part(a,b) {
  const i=app.indexOf(a), j=app.indexOf(b,i+1);
  assert.ok(i>=0 && j>i,a);
  return app.slice(i,j);
}
async function installLabViews(page) {
    page.setDefaultTimeout(3600);
    const errors=[];
    page.on('pageerror',e=>{errors.push(e.message); console.log(e.message);});
    await page.setContent('<main></main>');
    await page.addScriptTag({content: `
      var t=x=>x,icon=()=>'',currentPage='page-settings',currentUserInfo={id:1,role:'admin'},_modalEscHandler=null;
      var trapFocus=()=>{},releaseFocusTrap=()=>{},messages=[],showToast=(s,k)=>messages.push([s,k]),formatUtcDate=()=>'-';
      var ensureFieldMeta=async()=>{},taskTypeLabels={},taskStatusLabels={},taskStatusTags={};
    `});
    await page.addScriptTag({path:'src/renderer/pages/ui-components.js'});
    await page.addScriptTag({content:[
      part('function _destroyModalNow(dialog)','function showConfirmModal('),
      part('function escapeHtml(str)','window.escapeHtml = escapeHtml;'),
      part('function gwUnwrap(result, fallback)','window.gwUnwrap = gwUnwrap;'),
      part('var _capModalVersion = 0;','window.clearCapabilityTokenCache = clearCapabilityTokenCache;'),
      'gwRegisterActions({'+part("'app.capabilityCancel': function","// G0 行业包导入冲突处置")+'});'
    ].join('\n')});
    for(const p of ['page-settings','page-task-center'])await page.addScriptTag({path:'src/renderer/pages/'+p+'.js'});
    return errors;
}
module.exports={installLabViews};
async function main() {
  const browser=await chromium.launch(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {});
  try {
    const page=await browser.newPage({offline:true});
    const errors=await installLabViews(page);
    const results=await page.evaluate(async()=>{
      const checks=[], $=x=>document.querySelector(x), act=name=>$('[data-action="'+name+'"]');
      const step=()=>new Promise(r=>setTimeout(r,0));
      const check=(name,pass)=>{if(!pass)throw Error(name+': '+JSON.stringify(messages));checks.push(name);};
      const ok=data=>({ok:true,data});
      const granted='02f90444-2cf7-49bb-a8f1-50a144f24262';
      const task={id:12,production_batch_id:'B1',task_code:'T12',task_name:'Sample',task_status:'draft',task_type:'sample'};
      const row={value:0,unit:'kg',fieldCode:'<mark>X</mark>',sampledAtUtc:'2026-09-02T03:30:00.000Z',batchNo:'B1<mark>',sourceRow:17,receiptId:333,ticket:'a'.repeat(64)};
      let actions=[],reviews=[],read=async()=>ok([row]), listed=null, prior=null, edited=false, hold;
      window.api={
        auth:{listUsers:async()=>ok([{id:2,username:'<mark>A</mark>',display_name:'A',role:'operator',is_active:true}]),
          isStepUpRequired:async()=>ok({required:true}),requestCapability:async(p,op)=>p==='test'&&op==='lab.verifier.manage'?ok({token:'temporary'}):{ok:false}},
        settingsControl:{getSecurityProfile:async()=>ok({profile:'single_user'})},
        graph:{listProcesses:async()=>ok([{process_code:'P',process_name:'<mark>Plant</mark>'}])},
        labVerifier:{manage:async x=>{
          if(x.op==='list')return ok({grants:listed?[{processCode:'P',grantId:listed}]:[]});
          if(x.op==='describe')return ok({canGrant:!prior,grantId:prior});
          actions.push(x);return {...ok({granted:x.op==='grant',grantId:granted}),auditId:19};
        }},
        task:{getDetail:async()=>({task})},
        audit:{computeKAnonymity:async()=>ok({available:false}),listDecisionSnapshots:async()=>ok([]),listAuditLogsByTask:async()=>ok([])},
        labCellReview:{listReceipts:async({taskId})=>taskId===12?read():{ok:false},verifyReceipt:async x=>{reviews.push(x);return ok({verified:!edited});}}
      };
      currentSettingsTab='users';await renderUserManagementTab($('main'));
      check('standalone visible without general ACL',act('settings.labVerifiers')&&!act('settings.manageDuties'));
      const grant=async()=>{act('settings.labVerifiers').click();await step();const select=$('#labGrantProcess');
        select.value='P';select.dispatchEvent(new Event('change',{bubbles:true}));await step();};
      const submit=async()=>{$('#labGrantChange').click();await step();$('#capabilityPasswordInput').value='test';$('#capabilitySubmitBtn').click();await step();};
      await grant();check('names escaped',!$('#globalModal mark'));
      $('#labGrantChange').click();await step();closeModal();await step();check('cancel',!actions.length);
      await grant();await submit();check('dedicated strong grant',actions.length===1&&actions[0].op==='grant'&&actions[0].token==='temporary'&&
        actions[0].userId===2&&actions[0].previousId===null&&actions[0].processCode==='P'&&messages.at(-1)[1]==='success');
      prior=granted;await grant();check('stale list denied',$('#labGrantChange').disabled);closeModal();
      listed=granted;await grant();await submit();check('precise revocation',actions[1].op==='revoke'&&actions[1].previousId===granted);
      await grant();currentUserInfo={...currentUserInfo};$('#labGrantChange').click();check('session replacement',!$('#capabilityPasswordInput'));closeModal();
      currentPage='page-task-center';currentUserInfo={id:2,role:'operator'};
      await viewTaskDetail(12);check('task detail',!!act('task.labRead'));
      const refresh=async()=>{act('task.labRead').click();await step();};
      await refresh();const body=$('#taskLabReview');
      check('zero value, no ticket or markup disclosure',body.textContent.includes('0 kg')&&!body.querySelector('mark')&&!body.outerHTML.includes(row.ticket));
      check('visible evidence locator', ['333','17','B1','2026-09-02T03:30:00.000Z'].every(k=>body.textContent.includes(k)));
      const confirm=async()=>{const btn=act('task.labVerify');check('no implicit confirmation',btn.disabled);body.querySelector('input').click();btn.click();btn.click();await step();};
      await confirm();check('single explicit review',reviews.length===1&&reviews[0].ticket===row.ticket&&reviews[0].taskId===12&&Object.keys(reviews[0]).length===2&&body.textContent.includes('已记录'));
      edited=true;await refresh();await confirm();check('mismatched receipt',!body.textContent.includes('已记录')&&!act('task.labVerify'));
      for(const value of [{ok:false},ok([row,row]),ok([{...row,receiptId:0}]),ok([{...row,sourceRow:null}]),ok([{...row,batchNo:''}]),ok([{...row,sampledAtUtc:'2026-09-02T03:30:00'}]),ok([{...row,value:null}])]){
        read=async()=>value;await refresh();check('invalid or denied',!act('task.labVerify')&&!body.textContent.includes('0 kg'));
      }
      read=()=>new Promise(r=>{hold=r;});await refresh();currentUserInfo={...currentUserInfo};hold(ok([row]));await step();
      check('late list hidden',!act('task.labVerify')&&!body.textContent.includes('0 kg'));
      closeModal();
      for(const status of ['result_generated','awaiting_expert_decision','calling_model','decision_finalized','awaiting_feedback','archived']){
        task.task_status=status;await viewTaskDetail(12);
        check('window '+status,!!act('task.labRead')===['result_generated','awaiting_expert_decision'].includes(status));closeModal();
      }
      return checks;
    });
    assert.deepEqual(errors,[]);console.log('Q209 delegated UI synthetic',results.length,results.join(', '));
  } finally {await browser.close();}
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
