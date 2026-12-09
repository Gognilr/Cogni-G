'use strict';
// Synthetic IPC, real shipped browser controllers, native <dialog> and action dispatcher.
// This is renderer evidence, not a real database, Electron IPC authorization or field acceptance.
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'), dir=path.join(root,'src/renderer/pages');
async function main() {
  const edge=process.platform==='win32' && [process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean)
    .map(p=>path.join(p,'Microsoft/Edge/Application/msedge.exe')).find(p=>fs.existsSync(p));
  const browser=await chromium.launch({executablePath:process.env.R59_CHROMIUM_PATH||edge||undefined});
  let count=0;
  try {
    async function scenario(entry,mode,extra,fn) {
      const page=await browser.newPage(); page.setDefaultTimeout(4500);
      const errs=[]; page.on('pageerror',e=>errs.push(e.message));
      try {
        await page.route('**/*',route=>route.request().url()==='https://r59.invalid/'?
          route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh"><body><main id="fixture"></main></body></html>'}):route.abort());
        await page.goto('https://r59.invalid/');
        await page.evaluate(({mode,extra})=>{
          const w=window;
          w.currentUserInfo={id:7,role:'operator'};
          w.escapeHtml=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
          w.t=(s,params={})=>s.replace(/\{(\w+)\}/g,(_,k)=>String(params[k]??k));
          w.showToast=(s,level)=>{w.toasts.push([s,level]);};
          w.showModal=(_title,body,footer)=>{document.getElementById('fixture').innerHTML=body+footer;};
          w.closeModal=()=>{document.getElementById('fixture').replaceChildren();};
          w.renderDataGateway=()=>{}; w.getPageContentEl=()=>document.getElementById('fixture');
          w.ensureFieldMeta=async()=>{}; w.showSkeleton=()=>{}; w.formatUtcDate=s=>s;
          const ok=data=>({ok:true,data}), grant=()=>({propose:true,approve:w.authorized,reject:w.authorized,withdraw:true});
          w.calls=[];w.toasts=[];w.authorized=mode==='single_user';w.allowToken=true;w.stale=false;
          const source={profile_id:'11111111-1111-4111-8111-111111111111',version:1,current_mapping_revision:8,source_system_name:'合成来源',process_code:'UNIT'};
          const candidate={field_code:'new_temp',field_name:'新温度',field_unit:'c',unit_options:[{unit_code:'c',display_label:'摄氏度'}]};
          let proposal;
          const view=()=>({...proposal,stale:w.stale,actions:grant()});
          let digest='1'.repeat(64);let snapshotCalls=0;const preview=()=>({mode,base_revision:8,preview_hash:digest,actions:grant(),changed_tags:['TI-01'],
            changes:[{raw_tag:'TI-01',before:'old_temp',after:extra==='removal'?null:'new_temp'}],scanned_receipts:11,affected_receipts:3,unavailable_receipts:1,affected_tasks:2,
            visible_tasks:[{task_id:2,task_name:'任务甲'}],approval_resource_ids:['scope-A']});
          w.requestCapabilityToken=async(op)=>{w.calls.push(['token',op]);return w.allowToken?'local-test-token':null;};
          w.api={graph:{listProcesses:async()=>ok([{process_code:'UNIT'}])},
            dict:{listFields:async()=>ok([{field_code:'old_temp',field_name:'原温度'},candidate])},
            sourceProfile:{receiptColumnMappings:async()=>ok({columns:[{raw_tag:'TI-01',field_name:'原温度',field_unit:'c'}],jobs:[]}),
              receiptColumnCandidates:async()=>ok({current_mapping_revision:8,decision:{raw_tag:'TI-01',candidates:[candidate]}})},
            mappingException:{list:async()=>ok([{exception_id:'22222222-2222-4222-8222-222222222222',row_revision:3,status:'OPEN',raw_tag:'TI-01',source_unit:'c',candidates:[candidate]}])},
            mappingChange:{sources:async()=>ok({items:[source]}),
              source:async()=> extra==='unavailable-snapshot' && !snapshotCalls++ ? {ok:false,errorMsg:'合成来源读取失败'} : ok({mappings:[{raw_tag:'TI-01',field_code:'old_temp',scale_factor:1,offset_value:0,source_unit:'c',target_unit:'c',authority_rank:7,substitution_order:3}]}),
              preview:async({draft})=>{w.calls.push(['preview',draft]);digest=draft.mappings?.[0]?.scale_factor===2?'2'.repeat(64):'1'.repeat(64);return ok(preview());},
              propose:async(q)=>{w.calls.push(['propose',q]); await new Promise(r=>setTimeout(r,20));
                proposal={proposal_id:'33333333-3333-4333-8333-333333333333',entry:q.draft.entry,status:'PENDING',
                created_at:'2026-01-01T00:00:00.000Z',preview_hash:q.preview_hash,reason:q.reason,proposer_name:'甲',approval_resource_ids:['scope-A']};return ok(view());},
              list:async()=>ok({items:proposal?[view()]:[]}),get:async()=>ok({proposal:view(),preview:w.stale?null:preview()}),
              decide:async(q,token)=>{w.calls.push(['decide',q,token]);if(extra==='revoked')return {ok:false,errorMsg:'审批权限已撤回'};
                proposal={...proposal,decision_reason:q.reason,status:({APPROVE:'APPROVED',REJECT:'REJECTED',WITHDRAW:'WITHDRAWN'})[q.decision],
                  mapping_revision:q.decision==='APPROVE'?9:null,rebind_job_id:q.decision==='APPROVE'?'job-1':null};return ok(view());}}};
        },{mode,extra});
        for(const file of ['ui-components.js','data-gateway/mapping-change-review.js','data-gateway/binding-correction-panel.js','data-gateway/pipeline-exception-drawer.js','data-gateway/source-onboarding-studio.js','page-data-gateway.js'])
          await page.addScriptTag({path:path.join(dir,file)});
        const action=x=>page.locator('[data-action="'+x+'"]');
        if(entry==='STUDIO'){
          await page.evaluate(()=>window.dgSwitchTab('mapping-proposals'));
          await page.locator('#srcPubProfileSelect').selectOption({index:1});
          if(extra==='unavailable-snapshot'){
            await page.getByRole('alert').filter({hasText:'合成来源读取失败'}).waitFor();
            assert.equal(await action('src.previewMappingImpact').count(),0);
            assert.equal((await page.evaluate(()=>window.calls)).length,0);await action('src.pubRetryBase').click();
          }
          await page.locator('#pubFieldCode-0').selectOption('new_temp');
          assert.equal(await action('src.revokeMappingRevision').count(),0);
          await action('src.previewMappingImpact').press('Enter');
        } else if(entry==='EXCEPTION'){
          await page.evaluate(()=>window.GwExceptionDrawer.open('UNMAPPED_TAG',null));
          await action('ps.excProposeCandidate').press('Enter');
        } else {
          await page.evaluate(()=>window.GwBindingCorrection.open(12));await action('bc.edit').click();
          await page.locator('#bcChoice').selectOption('0');await action('bc.save').press('Enter');
        }
        const dlg=page.locator('dialog[aria-labelledby="mapping-change-title"]');
        const btn=(name)=>dlg.getByRole('button',{name,exact:true});
        await btn('仅提交提议').waitFor();
        const read=()=>page.evaluate(()=>window.calls);
        const calls=await read(), draft=calls[0][1];assert.equal(draft.entry,entry);assert.deepEqual(calls.map(c=>c[0]),['preview']);
        if(entry==='STUDIO'){assert.equal(draft.mappings[0].field_code,'new_temp');assert.equal(draft.mappings[0].authority_rank,7);}
        if(entry==='EXCEPTION')assert.equal(draft.rule.field_code,'new_temp');
        if(entry==='RECEIPT')assert.deepEqual(draft.choice,{raw_tag:'TI-01',candidate_index:0,source_unit:'c',unit_action:'DIRECT'});
        for(const [label,n] of [['已扫描回执',11],['实际受影响回执',3],['不可核实的回执',1],['受影响任务',2]]){
          assert.equal(await dlg.locator('dt').filter({hasText:label}).locator('xpath=following-sibling::dd[1]').textContent(),String(n));
        }
        await fn({page,dlg,btn,read,action});
        assert.deepEqual(errs,[]); count++;console.log('PASS '+entry+' '+mode+' '+extra);
      } catch(e) { console.error(entry,mode,extra,'page errors:',errs,'visible UI:',(await page.locator('body').innerText()).slice(0,700)); throw e; } finally {await page.close();}
    }
    async function submit({dlg,btn,read},ordinary){
      await dlg.getByLabel('提议理由',{exact:true}).fill('已核对合成字段');
      await btn('仅提交提议').press('Enter');await btn('重新读取提议').waitFor();
      assert.equal((await read()).filter(c=>c[0]==='propose').length,1);
      assert.equal((await read()).filter(c=>c[0]==='decide').length,0);
      assert.equal(await btn(ordinary?'批准并应用':'本人确认并应用').count(),ordinary?0:1);
    }
    for(const entry of ['STUDIO','EXCEPTION','RECEIPT'])for(const mode of ['single_user','controlled']){
      await scenario(entry,mode,'flow',async o=>{
        const {page,dlg,btn,read}=o,controlled=mode==='controlled';await submit(o,controlled);
        if(controlled){
          await btn('关闭').click();await page.getByRole('button',{name:'查看映射提议',exact:true}).click();
          await page.evaluate(()=>{window.authorized=true;});await btn('查看提议').click();
        }
        await dlg.getByLabel('处理理由',{exact:true}).fill('同意本次合成变更');
        const approve=btn(controlled?'批准并应用':'本人确认并应用');
        await page.evaluate(()=>{window.allowToken=false;});await approve.click();
        assert.equal((await read()).filter(c=>c[0]==='decide').length,0);
        await page.evaluate(()=>{window.allowToken=true;});await approve.click();
        await dlg.getByText('映射已批准。生效版本：9',{exact:true}).waitFor();
        const decisions=(await read()).filter(c=>c[0]==='decide');assert.equal(decisions.length,1);
        assert.equal(decisions[0][1].decision,'APPROVE');assert.equal(decisions[0][2],'local-test-token');
        assert((await read()).filter(c=>c[0]==='token').every(c=>c[1]==='mapping.change.approve'));
        assert.equal(await approve.count(),0);
      });
    }
    await scenario('EXCEPTION','controlled','cancel-in-drawer',async({page,dlg,read})=>{
      await dlg.getByRole('button',{name:'仅提交提议'}).focus();await page.keyboard.press('Escape');
      assert.equal(await dlg.count(),0);assert.equal(await page.locator('.gw-drawer').count(),1);
      assert.equal((await read()).length,1);
    });
    await scenario('STUDIO','controlled','removal',async({dlg,read})=>{
      assert.match(await dlg.locator('strong').innerText(),/将移除 1 条映射/);assert.equal((await read()).length,1);
    });
    await scenario('STUDIO','controlled','unavailable-snapshot',async({dlg,read})=>{
      assert.equal(await dlg.getByRole('button',{name:'仅提交提议'}).count(),1);assert.equal((await read()).length,1);
    });
    await scenario('STUDIO','single_user','edited-previews-do-not-carry-over',async o=>{
      const {page,dlg,btn,read,action}=o;await btn('关闭').click();
      await page.locator('#pubScaleFactor-0').fill('2');await action('src.previewMappingImpact').click();
      await dlg.getByLabel('提议理由',{exact:true}).fill('更正缩放');await btn('仅提交提议').click();await btn('本人确认并应用').waitFor();
      const calls=await read(), ps=calls.filter(c=>c[0]==='preview'), qs=calls.filter(c=>c[0]==='propose');
      assert.deepEqual(ps.map(c=>c[1].mappings[0].scale_factor),[1,2]);assert.equal(qs.length,1);
      assert.equal(qs[0][1].preview_hash,'2'.repeat(64));assert.equal(qs[0][1].draft.mappings[0].scale_factor,2);
      assert.equal(calls.filter(c=>c[0]==='decide').length,0);
    });
    for(const decision of ['REJECT','WITHDRAW'])await scenario('RECEIPT','controlled',decision,async o=>{
      const {page,dlg,btn,read}=o;await submit(o,true);await page.evaluate(()=>{window.stale=true;window.authorized=true;});
      await btn('重新读取提议').click();await dlg.getByText(/原预览已不适用/).waitFor();assert.equal(await btn('批准并应用').count(),0);
      await dlg.getByLabel('处理理由',{exact:true}).fill('需复核证据');await btn(decision==='REJECT'?'驳回提议':'撤回提议').click();
      await dlg.getByText('本提议未应用，不会因此安排重算。',{exact:true}).waitFor();
      const c=(await read()).filter(c=>c[0]==='decide');assert.equal(c.length,1);assert.equal(c[0][1].decision,decision);
      assert.equal((await read()).filter(c=>c[0]==='token').length,decision==='REJECT'?1:0);
    });
    await scenario('STUDIO','single_user','revoked',async o=>{
      const {dlg,btn,read}=o;await submit(o,false);await dlg.getByLabel('处理理由').fill('核对合成字段');
      await btn('本人确认并应用').click();await dlg.getByText('未确认处理结果，请重新读取提议。',{exact:true}).waitFor();
      assert.equal(await btn('本人确认并应用').count(),0);assert.equal(await dlg.getByText(/映射已批准/).count(),0);
      assert.equal((await read()).filter(c=>c[0]==='decide').length,1);
    });
    console.log('R59 browser renderer scenarios: '+count+' passed');
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
