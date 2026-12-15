'use strict';
// Targeted desktop task-detail proof. Uses the real preload, registered ML/task handlers and temporary SQLite.
// Model output is a saved synthetic fixture: this is a reading/attribution test, not model validation.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
module.exports=async function testTaskPredictionReceipt({db,dist,root,processRepo,processCode,targetA,targetB,creator,other,modelId}){
 const {BrowserWindow,ipcMain}=require('electron'), ipc=require(dist('main','ipc-context'));
 const ctx=ipc.createIpcContext(), previous=ipc.getCurrentUser();
 const mk=n=>Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES(?,?,'synthetic-only','operator',1)").run(n,n).lastInsertRowid);
 creator=mk('q109-reader');other=mk('q109-other');const actor={id:creator,username:'q109-reader',display_name:'Q109 Reader',role:'operator'};
 ipc.setCurrentUser(actor);
 let failNextRead=false;
 const register=ipcMain.handle.bind(ipcMain);
 // A transient read exception exercises the normal retry rendering without changing SQLite tables.
 ipcMain.handle=(ch,fn)=>register(ch,ch==='ml:getPrediction'?((...args)=>{if(failNextRead){failNextRead=false;throw Error('TEMPORARY_RECEIPT_READ_UNAVAILABLE');}return fn(...args);}):fn);
 try{
   require(dist('main','ipc-auth-gate')).withAuthGate(()=>{
     require(dist('main','ipc','ml')).registerMlHandlers(ctx);
     require(dist('main','ipc','task')).registerTaskHandlers(ctx);
   });
 }finally{ipcMain.handle=register;}
 // The other audit sections aren't under test. ML, task detail, authorization and preload remain product code.
 for(const ch of ['audit:computeKAnonymity','audit:listDecisionSnapshots','audit:listAuditLogsByTask']){
   ipcMain.removeHandler(ch);ipcMain.handle(ch,()=>ch==='audit:computeKAnonymity'?null:[]);
 }
 const make=(key)=>Number(db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,creator_name,creator_user_id,
     target_summary,process_code,task_status,data_origin) VALUES(?,?,'current_optimization','Q109 Reader',?,'Synthetic fixture',?,'draft','IMPORTED')`)
   .run('Q109-'+key,'Q109 synthetic '+key,creator,processCode).lastInsertRowid);
 const id=make('a'),legacy=make('legacy'),empty=make('empty'),cal={status:'available',calibrated:true,calibration_n:24,evaluation_n:12};
 const predictions=[{field_code:targetA,field_name:'Index A',predicted_value:0,q10:-2,q90:2,conf_lo:-3,conf_hi:3,conf_method:'isolated_oof',interval_calibration:cal,unit:'1'},
   {field_code:targetB,field_name:'Index B',predicted_value:4,q10:3,q90:5,conf_lo:-20,conf_hi:20,conf_method:'unavailable',interval_calibration:{status:'unavailable'}}];
 const groups=[{field_code:targetA,base_value:1,shap_value:-1,abs_shap_total:3,top_features:[{feature:'synthetic_x',contribution:-2,feature_value:0},{feature:'synthetic_y',contribution:1},{feature:'synthetic_z',contribution:0}]},
   {field_code:targetB,method:'permutation_importance_not_local_attribution',top_features:[{feature:'synthetic_k',contribution:0.25}]}];
 const payload={task_id:id,prediction_json:JSON.stringify({source:'xgboost',predictions}),shap_json:JSON.stringify(groups),model_version:'j53-run'};
 // Keep the actual writer path distinct from the separate, fully bound positive synthetic read fixture.
 // Never repair the rows produced by saveMLPrediction; these must stand on their own.
 const generated=make('v124-writer');
 processRepo.saveMLPrediction(generated,{...payload,task_id:generated});
 const natural=db.prepare("SELECT data_origin,created_at,target_field_code FROM prediction_observations WHERE task_id=? AND model_registry_id=? AND purpose='ANALYSIS' ORDER BY target_field_code").all(generated,modelId);
 assert.equal(natural.length,2);
 // Independent deterministic positive, explicitly typed at creation. No existing task, prediction or source is repaired.
 const fixtureAt='2026-01-03T03:04:05.001Z';
 db.prepare('INSERT INTO ml_prediction_results(task_id,prediction_json,shap_json,model_version,computed_at) VALUES(?,?,?,?,?)')
   .run(id,payload.prediction_json,payload.shap_json,payload.model_version,fixtureAt);
 const fixturePin=db.prepare(`INSERT INTO prediction_observations
   (id, model_registry_id, task_id, target_field_code, predicted_value, created_at, purpose, data_origin)
   VALUES (?, ?, ?, ?, ?, ?, 'ANALYSIS', 'IMPORTED')`);
 for(const entry of predictions) fixturePin.run(require('crypto').randomUUID(),modelId,id,entry.field_code,entry.predicted_value,fixtureAt);
 const rec=db.prepare('SELECT * FROM ml_prediction_results WHERE task_id=?').get(id);
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM prediction_observations WHERE task_id=? AND model_registry_id=? AND purpose='ANALYSIS'").get(id,modelId).n,2);
 // Existing historical rows can have usable data but no verified event. Do not fetch a different task to fill one in.
 db.prepare('INSERT INTO ml_prediction_results(task_id,prediction_json,shap_json,model_version,computed_at) VALUES(?,?,?,?,?)')
   .run(legacy,rec.prediction_json,rec.shap_json,rec.model_version,rec.computed_at);
 const wc=new BrowserWindow({show:false,webPreferences:{preload:dist('main','preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
 ipc.setMainWindow(wc);
 const js=s=>wc.webContents.executeJavaScript(s).catch(err=>{
   throw new Error('synthetic renderer step: '+s.slice(0,42)+' / '+err.message);
 }), read=n=>js('window.api.ml.getPrediction('+n+',"task_detail_v1")');
 try {
   await wc.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<html><body><main></main></body></html>'));
   const automatic=await read(generated);
   console.log('Q109 natural writer: '+JSON.stringify({origins:natural.map(row=>row.data_origin),state:automatic.state}));
   assert.deepEqual(natural.map(row=>row.data_origin),['IMPORTED','IMPORTED']);
   assert.equal(automatic.state,'recorded','origin-preserving writer must pair a verified event');
   assert.equal(automatic.model_registry_id,modelId);assert.equal(automatic.training_run_id,'j53-run');
   assert.equal(automatic.targets[0].point,0);
   const wrong=make('wrongOrigin');
   db.prepare('INSERT INTO ml_prediction_results(task_id,prediction_json,shap_json,model_version,computed_at) VALUES(?,?,?,?,?)')
     .run(wrong,payload.prediction_json,payload.shap_json,payload.model_version,fixtureAt);
   const wrongPin=db.prepare(`INSERT INTO prediction_observations
     (id, model_registry_id, task_id, target_field_code, predicted_value, created_at, purpose, data_origin)
     VALUES (?, ?, ?, ?, ?, ?, 'ANALYSIS', 'LEGACY_EXISTING')`);
   for(const entry of predictions) wrongPin.run(require('crypto').randomUUID(),modelId,wrong,entry.field_code,entry.predicted_value,fixtureAt);
   assert.deepEqual(await read(wrong),{schema:'task_prediction_detail.v1',task_id:wrong,state:'unverified'},'do not upgrade wrong-source rows');
   const ledger=require(dist('services','prediction-observation-service')).predictionObservationService;
   const memo=ledger.recordPrediction({model_registry_id:modelId,task_id:generated,target_field_code:targetA,
     predicted_value:0,data_origin:'IMPORTED',created_at:'2099-01-03T03:04:05.001Z'},'synthetic');
   assert.equal(memo.data_origin,'TEST_MANUAL');
   const autoId=db.prepare("SELECT id FROM prediction_observations WHERE task_id=? AND data_origin='IMPORTED' AND target_field_code=?").get(generated,targetA).id;
   assert.throws(()=>ledger.recordActual(autoId,{actual_value:7},'synthetic'),/不可手工/);
   assert.equal(ledger.get(autoId).actual_value,null);
   const fill=ledger.backfillActualFromTask({task_id:generated,field_code:targetA,actual_value:0},'synthetic');
   assert.equal(fill.observation_id,autoId);assert.equal(ledger.get(autoId).actual_value,0);
   assert.equal(ledger.get(memo.id).actual_value,null);
   assert.equal((await read(generated)).state,'recorded');
   console.log('PASS 03-E product writer and verified read; reject mismatched source and manual substitution');
   const r=await read(id);assert.equal(r.state,'recorded',JSON.stringify(r));assert.equal(r.model_registry_id,modelId);assert.equal(r.training_run_id,'j53-run');assert.equal(r.receipt_id,rec.id);
   assert.deepEqual(r.targets[0].quantile,[-2,2]);assert.deepEqual(r.targets[0].calibrated,[-3,3]);assert.equal(r.targets[1].calibrated,null);
   assert.deepEqual(r.targets[0].attribution.features.map(x=>x.contribution),[-2,1,0]);assert.equal(r.targets[1].attribution.kind,'permutation');
   db.prepare("UPDATE ml_prediction_results SET model_version='q109-retained-unproven-generation' WHERE id=?").run(rec.id);
   try{assert.deepEqual(await read(id),{schema:'task_prediction_detail.v1',task_id:id,state:'unverified'});}
   finally{db.prepare('UPDATE ml_prediction_results SET model_version=? WHERE id=?').run(rec.model_version,rec.id);}
   assert.equal((await read(legacy)).state,'unverified');assert.equal((await read(empty)).state,'absent');
   await assert.rejects(()=>js('window.api.ml.getPrediction('+id+',"unsupported")'));
   // 只在本测试的合成临时库变换单个目标，逐次读并校验，最后恢复原始 JSON。
   const variant=async delta=>{
     const changed=JSON.parse(rec.prediction_json);Object.assign(changed.predictions[1],delta);
     db.prepare('UPDATE ml_prediction_results SET prediction_json=? WHERE id=?').run(JSON.stringify(changed),rec.id);
     try {return await read(id);} finally{db.prepare('UPDATE ml_prediction_results SET prediction_json=? WHERE id=?').run(rec.prediction_json,rec.id);}
   };
   assert.equal((await variant({uncertainty_decision:'ABSTAIN'})).state,'abstained');
   assert.equal((await variant({predicted_value:4.5})).state,'unverified');
   assert.equal((await variant({q10:7,q90:4})).targets[1].quantile,null);
   assert.equal((await variant({q10:null,q90:4})).targets[1].quantile,null);
   assert.equal((await variant({interval_calibration:{...cal,evaluation_n:0},conf_method:'isolated_oof'})).targets[1].calibrated,null);
   assert.equal((await variant({interval_calibration:cal,conf_method:'isolated_oof',conf_lo:8,conf_hi:2})).targets[1].calibrated,null);
   ipc.setCurrentUser(null);try{const denied=await read(id);assert.equal(denied.errorCode,'UNAUTHORIZED');assert.equal(denied.targets,undefined);}finally{ipc.setCurrentUser(actor);}
   assert.equal((await js('window.api.ml.getPrediction('+id+')')).prediction_json,rec.prediction_json,'no-mode historical ABI preserved');
   // Mirror the authenticated operator once, before real task-detail requests. No anonymous fallback.
   assert.equal(ipc.getCurrentUser(),actor);
   await js(`window.currentUserInfo=${JSON.stringify(ipc.getCurrentUser())};window.currentPage='page-task-center';true;`);
   await js(`window.t=(x)=>x; window.escapeHtml=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');window.icon=()=>'';window.formatUtcDate=String;
     window.closeTaskMenu=()=>{};window.fieldText=String;window.ensureFieldMeta=async()=>{};window.gwApiErr=(e,d)=>e?.message||d;window.showToast=(msg)=>{window.lastToast=String(msg)};window.showModal=(title,body)=>{document.querySelector('main').innerHTML=body};
     window.taskStatusLabels={};window.taskTypeLabels={};window.taskStatusTags={};window.gwRegisterActions=x=>Object.assign(window._actions||(window._actions={}),x);
     window.gwAction=(k,...args)=>'data-act="'+k+'"';window.gwAction.on=()=>'';window.isPageAllowedForCurrentRole=()=>false;true;`);
   // executeJavaScript 只返回可复制值，不能把最后赋值的函数作为 IPC 返回值。
   await js(fs.readFileSync(path.join(root,'src/renderer/pages/page-task-center.js'),'utf8')+'\n;true;');
   await js('window.viewTaskDetail('+id+')');
   const screen=await js(`(()=>{const s=document.querySelector('[data-ml-receipt]');if(!s)throw Error('missing real task detail: '+window.lastToast);
      s.querySelectorAll('summary').forEach(x=>x.click());return {text:s.textContent,groups:[...s.querySelectorAll('details')].map(e=>[e.open,e.textContent]),heads:[...s.querySelectorAll('th')].map(e=>e.textContent)};})()`);
   assert.ok(screen.text.includes('Index A')&&screen.text.includes('Index B')&&!screen.heads.includes('当前值')&&!screen.heads.includes('字段编码'));
   assert.ok(screen.text.includes('原始分位数')&&screen.text.includes('覆盖率未核实')&&!screen.text.includes('90%'));
   const report=await js(`_buildReportEvidenceHtml({ml:{prediction_json:JSON.stringify({predictions:[
     {field_code:'X',confidence_interval_low:-100,q10:0,q90:5},
     {field_code:'Y',confidence_interval_low:9,confidence_interval_high:6,q90:7},
     {field_code:'Z',confidence_interval_low:1,confidence_interval_high:2},
     {field_code:'A',unit:'  mg/L ',predicted_value:0,current_value:0.00001,q10:0,q90:0.00002,conf_lo:-30,conf_hi:30},
     {field_code:'B',unit:'  ',predicted_value:0.002},
     {field_code:'C',unit:{name:'not-a-unit'},predicted_value:1},
     {field_code:'D',unit:'<sample>',predicted_value:2},
   ]})}})`);
   assert.ok(report.includes('[0, 5]')&&report.includes('[1, 2]')&&report.includes('未核实校准'));
   assert.ok(!report.includes('置信区间')&&!report.includes('[-100, 5]')&&!report.includes('[9, 6]'));
   assert.ok(report.includes('<th>单位</th>'));
   assert.ok(report.includes('<td>0</td><td>0.00001</td><td>[0, 0.00002]</td><td>—</td><td>mg/L</td>'));
   assert.ok(report.includes('<td>B</td><td>0.002</td><td>—</td><td>—</td><td>—</td><td>—</td>'));
   assert.ok(report.includes('<td>X</td><td>—</td><td>—</td><td>[0, 5]</td><td>—</td><td>—</td>'));
   assert.ok(report.includes('<td>&lt;sample&gt;</td>')&&!report.includes('[object Object]')&&!report.includes('[-30, 30]'));
   assert.ok(screen.groups[0][0]&&screen.groups[0][1].includes('synthetic_x')&&screen.groups[0][1].includes('负向')&&screen.groups[0][1].includes('零贡献'));
   assert.ok(screen.groups[1][0]&&screen.groups[1][1].includes('全局置换重要性')&&!screen.groups[1][1].includes('正向'));
   const section=async task=>{await js('window.viewTaskDetail('+task+')');return js("document.querySelector('[data-ml-receipt]').textContent");};
   assert.ok((await section(empty)).includes('没有留存'));assert.ok((await section(legacy)).includes('来源无法核实'));
   failNextRead=true;assert.ok((await section(id)).includes('读取失败'));
   await js("window._actions['task.menuViewDetail']("+id+");true");
   for(let n=0;n<40&&!await js("document.querySelector('[data-ml-receipt]').textContent.includes('Index A')");n++)await new Promise(r=>setTimeout(r,25));
   assert.ok(await js("document.querySelector('[data-ml-receipt]').textContent.includes('Index A')"),'retry re-reads this task');
   const readSame=()=>db.prepare('SELECT prediction_json,shap_json,computed_at FROM ml_prediction_results WHERE task_id=?').get(id);
   const before=readSame();ipc.setCurrentUser({id:other,username:'q109-other',display_name:'other',role:'operator'});
   await assert.rejects(()=>read(id));ipc.setCurrentUser(actor);assert.deepEqual(readSame(),before);
   db.prepare(`INSERT INTO workflow_action_logs(entity_type,entity_id,action,from_status,to_status,actor_name,created_at)
     VALUES('task',?,'task_transition','archived','draft','synthetic',?)`).run(id,rec.computed_at);
   assert.equal((await read(id)).state,'obsolete');assert.ok((await section(id)).includes('记录已失效'));assert.deepEqual(readSame(),before);
   console.log('PASS 03-C Q109 isolated Electron receipt: independent bound fixture: same task/process/event/model, two target groups, 3 SHAP directions, calibration metadata vs raw quantiles; no-mode, denied, absent, unverified, obsolete, no reporting mutation.');
 }finally{ipc.setMainWindow(null);wc.destroy();ipc.setCurrentUser(previous);}
};
