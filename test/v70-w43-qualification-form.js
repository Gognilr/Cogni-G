'use strict';
// Real governance actions, modal, select and capability helpers. Synthetic IPC only.
const fs = require('node:fs'), assert = require('node:assert/strict');
const { chromium } = require('playwright');
const app = fs.readFileSync('src/renderer/app.js','utf8');
function slice(a,b) {
  const start=app.indexOf(a), end=app.indexOf(b,start);
  assert(start>=0 && end>start,a);
  return app.slice(start,end);
}
async function main() {
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {});
  console.log('Chromium',browser.version());
  const errors=[];
  try {
    const page=await browser.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    await page.setContent('<div id="mlGovernanceList"></div>');
    await page.addScriptTag({content:slice('var _modalEscHandler','function showConfirmModal(')+
      slice('function escapeHtml(str)','window.escapeHtml =')+
      slice('var _capModalVersion','window.withCapability =')});
    for (const file of ['ui-components.js','page-ml-monitor.js','ml-monitor/qualification-form.js'])
      await page.addScriptTag({path:'src/renderer/pages/'+file});
    assert.deepEqual(errors,[]);
    const results=await page.evaluate(async()=>{
      const tasks=[], ok=data=>({ok:true,data}), step=()=>new Promise(r=>setTimeout(r,0));
      const clicks=key=>document.querySelector('[data-action="ml.'+key+'"]')?.click();
      const start=()=>clicks('startQualification'), submit=()=>clicks('submitQualification');
      const hash='b'.repeat(64), other='c'.repeat(64);
      const run={id:'v1',model_registry_id:7,validation_type:'OOD',dataset_snapshot_id:hash,pass:0,
        current_for_snapshot:true,can_correct:true,executed_by:'<em>x</em>',executed_by_user_id:5};
      const old={...run,id:'v0',current_for_snapshot:false,can_correct:false,pass:1};
      Object.assign(window,{t:String,icon:()=>'',productionStatusBadge:()=>'',formatUtcDate:String});
      gwRegisterActions({'app.capabilitySubmit':(op,button)=>_capPrompt.submit(op,button)});
      async function check(name,body) {
        closeModal();
        const model={id:7,process_code:'P',model_version:'m',status:'validated',trainer_user_id:5,
          dataset_sha256:'a'.repeat(64),evidence_sha256:'e'.repeat(64),training_run_id:'run',training_run_evidence_id:22};
        const x={rows:[run,old],calls:[],messages:[],probes:0,reads:0};
        Object.assign(window,{currentUserInfo:{role:'admin',id:5},currentPage:'page-ml-monitor',
          mlMonitorTab:'governance',_mlCurrentProcessCode:'P',showToast:(_,kind)=>x.messages.push(kind),
          api:{modelRegistry:{list:()=>ok([model]),listTrainingReceipts:()=>ok([])},
            modelValidation:{list:async()=>{x.reads++;return x.read?x.read():ok(x.rows);}},
            auth:{isStepUpRequired:async()=>{x.probes++;return ok({required:!!x.prompt});},
              requestCapability:()=>ok({token:'fixture'})},
            modelQualification:{listLatest:()=>ok({7:null}),readinessProgress:()=>ok({model_registry_id:7,process_code:'P',thresholds_frozen:false}),
              assess:async input=>{x.calls.push(input);return x.reply?x.reply():ok({id:'qual1',model_registry_id:7,qualification_status:'DEVELOPMENT'});}}}});
        await mlRefreshModelGovernance();
        try {tasks.push([name,!!(await body(x,model))]);} catch(e) {tasks.push([name,false,String(e)]);}
        await step();
      }
      for (const [name,read] of Object.entries({
        denied:()=>({ok:false,errorCode:'DENIED'}),thrown:()=>{throw Error('offline');},malformed:()=>ok({}),
        wrong:()=>ok([{...run,model_registry_id:101}]),badPass:()=>ok([{...run,pass:true}]),
        ambiguous:()=>ok([run,{...run,id:'v2'}]),orphan:()=>ok([old])
      })) await check(name,async x=>{x.read=read;start();await step();submit();await step();
        return !_capOpenModal() && x.probes===0 && !x.calls.length && x.messages.includes('error');});
      for(const [name,change] of Object.entries({
        relogin:()=>{window.currentUserInfo={...currentUserInfo};},revoke:()=>{currentUserInfo.role='operator';},
        process:()=>{window._mlCurrentProcessCode='Q';},leave:()=>window['leave_page-ml-monitor'](),
        hash:row=>{row.dataset_sha256=other;},view:()=>{_mlGovernanceRequest++;}
      })) {
        await check(name+' late open',async(x,row)=>{start();change(row);await step();return !_capOpenModal()&&!x.messages.length;});
        await check(name+' before submit',async(x,row)=>{start();await step();change(row);submit();await step();return !x.probes&&!x.calls.length;});
      }
      await check('correction and self-review',async()=>{start();await step();const el=document.querySelector('#mlQual_ood');
        return el.options.length===1 && el.value===hash && el.textContent.includes('未通过') &&
          el.textContent.includes('本人复核') && !el.querySelector('em');});
      await check('distinct snapshots and gates',async x=>{
        x.rows.push({...run,id:'v2',pass:1,dataset_snapshot_id:other},{...run,id:'v3',validation_type:'TIME_HOLDOUT'});
        start();await step();const el=document.querySelector('#mlQual_ood');
        if(el.value!==other || el.options.length!==2)return false;
        el.value=hash; submit();submit();await step();
        const arg=x.calls[0];
        return x.calls.length===1&&arg.ood.evidence_reference===hash&&arg.time_holdout.evidence_reference===hash&&
          arg.shadow.evidence_reference===''&&arg.data_gate.evidence_reference==='a'.repeat(64)&&arg.modelId===7&&
          arg.capabilityToken==='fixture'&&!('passed' in arg.ood)&&x.messages.includes('success');
      });
      await check('real empty is not failed read',async x=>{x.rows=[];start();await step();submit();await step();
        return x.calls.length===1&&x.calls[0].ood.evidence_reference==='';});
      await check('correction after open',async x=>{start();await step();x.rows=[{...run,id:'v2',pass:1},old];submit();await step();
        return !x.calls.length&&x.messages.length>0;});
      await check('second read failed',async x=>{start();await step();x.read=()=>({ok:false});submit();await step();
        return !x.calls.length&&x.messages.includes('error');});
      await check('step-up',async x=>{x.prompt=true;start();await step();submit();await step();
        document.getElementById('capabilityPasswordInput').value='mock';document.getElementById('capabilitySubmitBtn').click();await step();
        return x.calls.length===1&&x.messages.includes('success');});
      await check('old submit on replacement',async x=>{start();await step();showModal('new','x','');await mlSubmitQualification(7);
        return !x.calls.length&&!x.probes&&_capOpenModal()?.textContent.includes('new');});
      await check('mismatched receipt',async x=>{x.reply=()=>ok({id:'q',model_registry_id:99});start();await step();submit();await step();
        return x.calls.length===1&&!x.messages.includes('success')&&x.messages.length===1;});
      await check('duplicate during delayed write',async x=>{let finish;x.reply=()=>new Promise(r=>{finish=r;});start();await step();
        submit();await step();submit();await step();showModal('replacement','x','');finish(ok({id:'q',model_registry_id:7,qualification_status:'VALIDATED'}));await step();
        return x.calls.length===1&&!x.messages.length&&_capOpenModal()?.textContent.includes('replacement');});
      await check('cached token and close',async x=>{
        getCachedCapabilityToken('model.qualification.assess');
        _capTokenCache['model.qualification.assess']='fixture';
        start();await step();submit();closeModal();await step();return !x.calls.length;});
      await check('cancel prompt', async x=>{x.prompt=true;start();await step();submit();await step();
        if(!document.getElementById('capabilityPasswordInput'))return false;
        closeModal();await step();return !x.calls.length&&!x.messages.length;});
      await check('revoked during second read',async x=>{start();await step();
        x.read=()=>{currentUserInfo.role='operator';return ok(x.rows);};
        submit();await step();return !x.calls.length&&!x.messages.length;});
      await check('stale token retry',async x=>{
        x.reply=()=>x.calls.length===1?{ok:false,errorCode:'CAPABILITY_EXPIRED'}:ok({id:'qual',model_registry_id:7,qualification_status:'DEVELOPMENT'});
        start();await step();submit();await step();
        return x.calls.length===2&&x.probes===2&&x.messages.join()==='success';});
      await check('denied receipt, no success',async x=>{x.reply=()=>({ok:false,errorCode:'DENIED'});
        start();await step();submit();await step();return x.calls.length===1&&x.messages.join()==='error';});
      await check('unknown write outcome',async x=>{x.reply=()=>{throw Error('disconnected');};
        start();await step();submit();await step();submit();await step();return x.calls.length===1&&x.messages.join()==='warning';});
      return tasks;
    });
    console.log(results.map(([name,pass,err])=>(pass?'PASS':'FAIL')+' '+name+(err?' '+err:'')).join('\n'));
    console.log('W4-3 qualification form',results.filter(x=>x[1]).length,'/',results.length);
    assert.deepEqual(errors,[]);assert(results.every(x=>x[1]));
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
