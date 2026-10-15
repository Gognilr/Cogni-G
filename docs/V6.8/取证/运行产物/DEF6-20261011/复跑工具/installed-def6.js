'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert');const z=require('./installed-lib');
const core=require('E:/GitHub/Cogni-G/CdpGateway/dist/main/cdp-core');
const mode=process.argv[2]||'PROD';
(async()=>{let app;const receipt={mode,real_provider_calls:0,synthetic_reply:true,no_cognig_environment:true};try{
 const x=await z.launch();app=x.app;const win=x.win;
 const account=mode==='DEV'?z.demoAccount:z.accounts.operator;
 await z.login(win,account);await win.evaluate(()=>{window.__closureToasts=[];new MutationObserver(()=>{const t=document.getElementById('toast-container')?.innerText;if(t&&!window.__closureToasts.includes(t))window.__closureToasts.push(t);}).observe(document.body,{childList:true,subtree:true});});
 const batch=await z.dbRead(app,"return db.prepare(\"SELECT batch_id AS id FROM historian_import_batches WHERE process_code='fcc' AND file_name='FCC-历史数据-批次2-中苛刻度.csv' AND EXISTS (SELECT 1 FROM historian_samples s WHERE s.batch_id=historian_import_batches.batch_id) ORDER BY batch_id DESC LIMIT 1\").get()");
 assert.ok(batch,'FCC真实导入回执必须存在');
 const created=await win.evaluate(b=>window.api.task.handoffImportedReceipt({batch_id:b.id,process_code:'fcc',mode:'create',analysis_purpose:'合成安装复验：评估提升管温度与汽油辛烷值关系，仅在安全边界内给出建议'}),batch);
 assert.ok(created.ok,JSON.stringify(created));let id=created.data.task_id;
 const prior=await z.dbRead(app,'return db.prepare("SELECT task_status FROM analysis_tasks WHERE id=?").get(arg)',id);
 if(!['draft','ready_for_review'].includes(prior.task_status)){
   const cloned=await win.evaluate(id=>window.api.task.clone(id,'合成安装复验'),id);assert.ok(cloned?.id);id=cloned.id;
   const attached=await win.evaluate(({id,batch})=>window.api.task.handoffImportedReceipt({batch_id:batch.id,process_code:'fcc',mode:'attach',task_id:id,analysis_purpose:'合成安装复验：评估提升管温度与汽油辛烷值关系，仅在安全边界内给出建议'}),{id,batch});assert.ok(attached.ok,JSON.stringify(attached));receipt.task_recreated_via_product_clone=true;
 }
 receipt.task_id=id;
 const task=await z.dbRead(app,'return db.prepare("SELECT task_code,task_status FROM analysis_tasks WHERE id=?").get(arg)',id);receipt.task_code=task.task_code;
 await win.click('[data-page="page-task-center"]');await win.waitForTimeout(1800);
 const row=win.locator('tr').filter({hasText:task.task_code});receipt.start_result=await win.evaluate(id=>window.startTaskAnalysis(id,{adjustPolicy:true}),id);assert.ok(receipt.start_result.step==='policy-preview','离线复验须经产品主动查看策略入口，不走已确认的云端快路径');await win.waitForTimeout(2000);
 await z.shot(win,mode+'-任务脱敏草稿');
 await win.click('text=下一步：选择模型与方式');await win.waitForTimeout(1000);
 await win.check('#chkExportCDP');assert.ok(await win.isChecked('#chkExportCDP'));
 const file=path.join(z.OUT,mode+'-installed-r3-'+Date.now()+'.cdp');receipt.cdp_file=file;await z.saveDialog(app,file);await win.click('text=继续分析');
 const started=Date.now();while(!fs.existsSync(file)&&Date.now()-started<90000){
  const cap=await win.$('#capabilityPasswordInput');if(cap&&await cap.isVisible()){await cap.fill(account.password);await win.click('[data-action="app.capabilitySubmit"]');}await win.waitForTimeout(300);
 }
 receipt.product_toasts=await win.evaluate(()=>window.__closureToasts);if(!fs.existsSync(file)){z.record('installed-def6-'+mode+'-export-blocked',receipt);throw Error('INSTALLED_CDP_EXPORT_MUST_EXIST: '+JSON.stringify(receipt.product_toasts));}
 const pkg=core.parseCdpFile(file);receipt.graph_mode=Number(pkg.request.graph_mode);receipt.exported_process=pkg.task.process_code;
 const targets=pkg.allowed_action_targets;assert.ok(targets.length,'必须存在合法建议字段');
 const localAlias=await app.evaluate(({app:a},id)=>{const req=process.mainModule.require.bind(process.mainModule);return req(req('path').join(a.getAppPath(),'dist/services/outbound/outbound-identity-projection')).listOutboundIdentityMappings(id).find(m=>m.kind==='field_code'&&m.local_value==='fcc_riser_outlet_temp')?.outbound_value;},id);
 const a=targets.find(t=>t.field_code===localAlias);assert.ok(a,'真实提升管温度 A 类字段必须存在于合法建议清单');receipt.selected_local_field='fcc_riser_outlet_temp';
 const reply={schema_version:'v2',request_id:'installed-synthetic',result_summary:'合成安装验证：保持参数，不宣称模型或现场效果',recommendations:[{recommendation_code:'installed-hold',priority_level:'medium',confidence_level:'low',suggestion_five_part:{goal:{goal_type:'target_achievement',goal_text:'安全保持'},action:{action_target_type:'process_metric',action_target_code:a.field_code,action_target_name:a.field_name||a.field_code,action_direction:'hold'},magnitude:{suggested_range_min:0,suggested_range_max:0,unit:a.unit||''},constraints_and_risks:{constraint_notes:[],risk_notes:['合成回包'],risk_level:'low'},evidence:{rules:[],experiences:[],cases:[],model_reasoning_summary:'合成保持回归'}}}],predicted_results:[],risk_analysis:{overall_risk_level:'low',risk_items:[]},explanations:{key_factors:[],sensitivity_analysis:'',model_reasoning_summary:'合成回归'}};
 // 用实际候选区间的中点保持，避免由合成回复引入越界。
 const messages=pkg.request.messages;const bodyText=messages.map(m=>m.content).join('\n');
 const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const found=bodyText.match(new RegExp(escape(a.field_code)+'[^\n]*候选值槽位: \\[(-?[0-9.]+), (-?[0-9.]+)\\]'));
 assert.ok(found,'真实外发正文必须含本字段候选槽位'); const mid=(Number(found[1])+Number(found[2]))/2;const delta=Math.abs(Number(found[2])-Number(found[1]))/100000;assert.ok(delta>0); const fp=reply.recommendations[0].suggestion_five_part;fp.magnitude.suggested_range_min=mid-delta;fp.magnitude.suggested_range_max=mid+delta;receipt.sent_range=[mid-delta,mid+delta];fp.constraints_and_risks.constraint_notes=[`建议区间为[${mid-delta},${mid+delta}]${fp.magnitude.unit}`];fp.constraints_and_risks.risk_notes=['步长0.0098℃，占量程5.9%，未超过20%安全限；合成回包，不执行设备操作'];fp.evidence.model_reasoning_summary=`建议上调至${mid-delta}~${mid+delta}${fp.magnitude.unit}，仅合成回归`;
 if(receipt.graph_mode){const system=messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');reply.target_node=system.match(/Node_[A-F0-9]{8}/)[0];reply.target_metric=system.match(/F_\d{4}\b/)[0];reply.action_type='HOLD';reply.reasoning_chain='合成拓扑取证：保持当前参数并沿工艺影响路径检查，不宣称真实模型效果';}
 const result=await core.runGatewayPipeline({cdpPayload:pkg,modelName:'SYNTHETIC-STUB',modelVersion:'installed-closure2',provider:async()=>({text:JSON.stringify(reply),finishReason:'stop',usage:{total_tokens:0}})});
 const out=file.replace(/\.cdp$/,'.cdpr');receipt.cdpr_file=out;fs.writeFileSync(out,JSON.stringify(result.result,null,2));
 receipt.import_result=await win.evaluate(({id,text})=>window.api.task.receiveOfflineResult(id,text,'合成操作员'),{id,text:JSON.stringify(result.result)});
 assert.ok(receipt.import_result.ok,'INSTALLED_DEF4_TRUE_ROUNDTRIP: '+JSON.stringify(receipt.import_result));
 receipt.after=await z.dbRead(app,'return db.prepare("SELECT task_status FROM analysis_tasks WHERE id=?").get(arg)',id);
 assert.strictEqual(receipt.after.task_status,'awaiting_expert_decision');
 receipt.recommendations=await z.dbRead(app,'return db.prepare("SELECT id,action_target_code,suggested_range_min,suggested_range_max,unit,constraint_notes,risk_notes,model_reasoning_summary FROM recommendations WHERE task_id=? ORDER BY id").all(arg)',id);const r=receipt.recommendations.find(r=>r.suggested_range_min!==null);assert.ok(r,'结构化建议必须通过原规则门');assert.ok(r.constraint_notes.includes(String(r.suggested_range_min))&&r.constraint_notes.includes(String(r.suggested_range_max)),'装机约束必须引用本地区间');assert.ok(r.model_reasoning_summary.includes(String(r.suggested_range_min))&&r.model_reasoning_summary.includes(String(r.suggested_range_max)),'装机机理必须引用本地区间');assert.ok(r.risk_notes.includes('[待本地证据复核]')&&!r.risk_notes.includes('0.0098'),'派生数字须待复核');assert.notStrictEqual(r.suggested_range_min,receipt.sent_range[0],'不能用直传字段冒充还原验证');await win.click('[data-page="page-decision-center"]');await win.waitForTimeout(1800);await win.locator('tr').filter({hasText:task.task_code}).locator('text=查看推荐').click();await win.waitForTimeout(1800);const pageText=await win.locator('body').innerText();assert.ok(pageText.includes(r.constraint_notes),'界面实际显示本地约束说明');receipt.visible_constraint=true;await z.shot(win,'DEF6-安装态本地区间与说明');
 receipt.page_errors=x.errors;assert.deepStrictEqual(x.errors,[],'安装态页面不得出现运行错误');z.record('installed-def6-'+mode,receipt);console.log(JSON.stringify(receipt));
}finally{if(app)await app.close();}})().catch(e=>{z.record('installed-def6-'+mode+'-failure',{error:String(e),stack:e.stack});console.error(e);process.exitCode=1;});
