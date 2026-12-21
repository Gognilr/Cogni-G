'use strict';
// Run after build. The fast read probe can also run alone in an existing Node/SQLite process.
// Full test: production v127+ throwaway DB, handlers, access guard, transitions and registry;
// isolated Electron shell/IPC transport and dialog adapters; actual Chromium UI/print.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { contentSha256 } = require('../dist/shared/contracts/canonical-hash');

function checkClosedRead() {
  const db = new (require('better-sqlite3'))(':memory:');
  try {
    db.exec("CREATE TABLE analysis_tasks(id,task_code,task_status); INSERT INTO analysis_tasks VALUES(7,'T7','archived');" +
      "CREATE TABLE analysis_tasks_archive(original_task_id,task_code,task_name,snapshot_json);" +
      "CREATE TABLE decision_run_manifests(task_id,settings_json); INSERT INTO decision_run_manifests VALUES(7,'after-close');");
    const html = '<h1>Original</h1><section>before-close</section>';
    const data = {schema:'gongzhice-closed-report-v1',task_id:7,task_code:'T7',task_name:'T7',closed_at:'2026-01-01T00:00:00Z',zh:html,en:html,evidence_sha256:'b'.repeat(64)};
    const snapshot = () => JSON.stringify({archived_at:data.closed_at,closed_report:{data,sha256:contentSha256(data)}});
    db.prepare("INSERT INTO analysis_tasks_archive VALUES(7,'T7','T7',?)").run(snapshot());
    const mod = {};
    new Function('require','exports',fs.readFileSync(require.resolve('../dist/services/closed-task-report'),'utf8'))(
      name => name==='../main/database'?{getDatabase:()=>db}:name==='../shared/contracts/canonical-hash'?{contentSha256}:{},mod);
    const read = () => mod.readClosedReport(7,'zh');
    const write = v => db.prepare('UPDATE analysis_tasks_archive SET snapshot_json=?').run(v);
    assert.equal(read().html,html);
    db.exec("UPDATE decision_run_manifests SET settings_json='never-substitute'");
    assert.equal(read().html,html);
    const raw = JSON.parse(snapshot()); raw.closed_report.data.zh += 'tampered'; write(JSON.stringify(raw));
    assert.throws(read,/REPORT_SNAPSHOT_INVALID/);
    data.zh = '<h1>Original</h1><section><img src=x></section>'; write(snapshot());
    assert.throws(read,/REPORT_SNAPSHOT_INVALID/);
    for (const old of [null,'{bad','{}']) {
      write(old); const before = db.prepare("SELECT total_changes()").pluck().get();
      const result = read();
      assert.equal(result.marker,null); assert.match(result.html,/历史报告缺失/);
      assert.doesNotMatch(result.html,/never-substitute/);
      assert.equal(db.prepare('SELECT snapshot_json FROM analysis_tasks_archive').pluck().get(),old);
      assert.equal(db.prepare("SELECT total_changes()").pluck().get(),before);
    }
    db.exec('DELETE FROM analysis_tasks_archive');
    assert.match(read().html,/未使用当前配置/);
    return true;
  } finally { db.close(); }
}
module.exports = { checkClosedRead };

async function run() {
  if (!process.argv.includes('--integration-only')) checkClosedRead();
  const { chromium } = require('playwright');
  const Module = require('node:module'), original = Module._load;
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'w51-report-'));
  const dbPath = path.join(dir,'fixture.db');
  const handlers = new Map(), files = [];
  let db, database, browser, pdfPage, duringDialog = () => {}, duringPrint = () => {};
  class PDFWindow {
    webContents = {
      on(){},setWindowOpenHandler(){},executeJavaScript:code=>pdfPage.evaluate(code),
      printToPDF:async()=>{duringPrint();return pdfPage.pdf({format:'A4',printBackground:true});}
    };
    async loadURL(url){assert.equal(url,'about:blank');await pdfPage.goto(url);}
    isDestroyed(){return false;} destroy(){}
    static getAllWindows(){return [];}
  }
  const electron = {
    app:{isPackaged:true,getPath:()=>dir,getAppPath:()=>process.cwd(),on(){}},
    ipcMain:{handle:(name,fn)=>handlers.set(name,fn),on(){}},Notification:{isSupported:()=>false},
    BrowserWindow:PDFWindow,
    dialog:{showSaveDialog:async opts=>{
      const filePath = path.join(dir,files.length + path.extname(opts.defaultPath));files.push(filePath);
      duringDialog();return {filePath,canceled:false};
    }}
  };
  Module._load = function(name) {return name==='electron'?electron:original.apply(this,arguments);};
  try {
    database = require('../dist/main/database');
    db = database.initDatabase(dbPath);
    const { assertEntityAccess } = require('../dist/main/entity-access-guard');
    const { taskRepository } = require('../dist/repositories/task-repository');
    const { reportRegistryService } = require('../dist/services/report-registry-service');
    const actor = {id:5,display_name:'Owner',username:'owner',role:'operator'};
    let user = actor;
    const ctx = {
      currentUser:()=>user,requireAuth(){assert(user);},assertNonEmptyString(v){assert.equal(typeof v,'string');assert(v);},
      assertPositiveInt(v){assert(Number.isSafeInteger(v) && v>0);},
      assertTaskAccess:id=>assertEntityAccess(user,'task',id,'read'),
      assertEntityAccess:(type,id,action)=>assertEntityAccess(user,type,id,action)
    };
    require('../dist/main/ipc/task').registerTaskHandlers(ctx);
    require('../dist/main/ipc/system').registerSystemHandlers(ctx);
    const invoke = (key,...args)=>handlers.get(key)({},...args);
    const close = (id,from='review_completed')=>invoke('task:transition',id,'archived','spoof',{expected_status:from,idempotency_key:'close-'+id});
    const get = (id=777,mode='report-zh')=>invoke('task:getDetail',id,mode);
    const record = (id=777)=>db.prepare('SELECT snapshot_json FROM analysis_tasks_archive WHERE original_task_id=?').pluck().get(id);
    const status = id=>db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').pluck().get(id);
    db.exec("INSERT INTO analysis_tasks(id,task_code,task_name,task_type,creator_name,creator_user_id,task_status,target_summary,process_code,production_batch_id) VALUES " +
      "(777,'TX777','Report <img src=x>','quality_opt','Owner',5,'review_completed','goal-777','PX','B1')," +
      "(778,'TX778','other-owner','quality_opt','Other',6,'review_completed','goal-778','PX','B2')," +
      "(779,'TX779','rollback','quality_opt','Owner',5,'review_completed','goal-779','PX','B3')," +
      "(780,'TX780','legacy','quality_opt','Owner',5,'archived','legacy','PX','B4')," +
      "(781,'TX781','direct','quality_opt','Owner',5,'feedback_completed','direct','PX','B5');");
    db.exec("INSERT INTO field_dictionary(field_code,field_name) VALUES('fx98','dictionary-old');" +
      "INSERT INTO task_raw_materials(id,task_id,material_type_code,material_type_name) VALUES(830,777,'raw','material-old');" +
      "INSERT INTO task_raw_material_metric_values(task_id,task_raw_material_id,field_code,field_name,value_number,unit) VALUES(777,830,'fx98','raw',0,'u');" +
      "INSERT INTO task_device_areas(id,task_id,area_code,area_name,area_index) VALUES(831,777,'area','area',1);" +
      "INSERT INTO task_process_stages(id,task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES(832,777,831,'stage','stage-old',1);" +
      "INSERT INTO task_process_units(id,task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES(833,777,832,'unit','unit-old','demo',1);" +
      "INSERT INTO task_process_metric_values(task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,setpoint_value,actual_value) VALUES(777,832,833,'process','process-old',2.5,0);" +
      "INSERT INTO task_stage_result_values(task_id,task_process_stage_id,result_code,result_name,current_value_text) VALUES(777,832,'inter','result','inter-old');" +
      "INSERT INTO task_product_result_values(task_id,field_code,field_name,actual_value_number) VALUES(777,'product','product-old',7.25);" +
      "INSERT INTO ml_prediction_results(task_id,prediction_json,model_version,shap_json) VALUES(777,'[{\"field_code\":\"fx98\",\"predicted_value\":0,\"q10\":0,\"q90\":0.124}]','prediction-old','SHAP_PRIVATE');" +
      "INSERT INTO recommendations(task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,action_target_name,action_direction,final_execution_value,model_reasoning_summary,completion_truncated) VALUES(777,'r','demo','demo','goal-rec-old','field','fx98','metric','up',0,'reasoning-old',1);" +
      "INSERT INTO execution_feedbacks(task_id,feedback_status,actual_execution_note,actual_result_summary,feedback_user,feedback_time) VALUES(777,'completed','action-old','feedback-old','Owner','2026-01-01 01:00:00'),(777,'completed','invalid-time',NULL,'Owner','2026-02-30 00:00:00');" +
      "INSERT INTO decision_snapshots(snapshot_id,task_id,desens_version,rule_version,raw_input_hash,diagnosis_json) VALUES('d-old',777,'desens-old','rules-old','input-old','PRIVATE_DIAGNOSIS');" +
      "INSERT INTO decision_run_manifests(entity_type,entity_id,task_id,input_snapshot_sha256,model_version,settings_json,manifest_sha256) VALUES('task',777,777,'input-old','model-old','{\"config_version\":\"config-old\",\"secret\":\"PRIVATE_SETTING\"}','manifest-old');" +
      "INSERT INTO task_field_mappings(task_id,target_field_category,original_field_code,original_field_name,original_value,desensitized_value,strategy_type) VALUES(777,'demo','fx98','metric','PRIVATE_VALUE','4','demo'),(778,'demo','fx98','metric','OTHER_PRIVATE','5','demo');");
    db.exec("INSERT INTO decision_run_snapshots(manifest_id,schema_version,payload_json,payload_sha256) SELECT id,1,'PRIVATE_PAYLOAD','snapshot-old' FROM decision_run_manifests WHERE task_id=777;");
    const audit = require('../dist/repositories/audit-repository').auditRepository;
    for(let i=0;i<22;i++)audit.writeAuditLog({action_code:'demo'+i,action_target_type:'analysis_task',action_target_id:777,operator_name:'Op-'+i,detail_json:'{"x":"PRIVATE_AUDIT"}'});
    audit.writeAuditLog({action_code:'demo',action_target_type:'analysis_task',action_target_id:778,operator_name:'OTHER_PRIVATE'});
    assert.throws(()=>close(778)); await assert.rejects(get(778));
    const before = await get();assert(before.report_evidence_sha256);assert(!before.closed_report);
    assert.equal(close(777),true);
    const originalSnapshot = record(), sealed = JSON.parse(originalSnapshot).closed_report;
    const originalView = await get(), zh = originalView.closed_report;
    assert.equal(zh.html,sealed.data.zh);assert.equal(zh.marker,'closed:zh:'+sealed.sha256);
    assert.equal((await get(777,'report-en')).closed_report.html,sealed.data.en);
    assert.doesNotMatch(zh.html,/PRIVATE|OTHER|<img|2026-02-30|Op-0</);
    for (const needle of ['&lt;img','dictionary-old','material-old','process-old','unit-old','stage-old','inter-old','product-old','7.25','prediction-old','0 ~ 0.124','reasoning-old','action-old','feedback-old','rules-old','input-old','model-old','config-old','manifest-old','snapshot-old','Op-21','任务审计','模型输出被截断','报告证据页']) {
      assert(zh.html.includes(needle),needle);
    }
    assert.match(zh.html,/k 值.*?<td>1<\/td>/);
    assert.equal((zh.html.match(/<td>Op-/g)||[]).length,19);
    assert.equal((await invoke('task:getDetail',777)).closed_report,undefined);
    const listed = taskRepository.listArchivedTasks({creator_user_id:5}).tasks.find(t=>t.original_task_id===777);
    assert(!('closed_report' in JSON.parse(listed.snapshot_json)));
    assert.deepEqual(JSON.parse(listed.snapshot_json).feature_context,JSON.parse(originalSnapshot).feature_context);
    assert.equal(close(777),true);assert.equal(record(),originalSnapshot);
    assert.throws(()=>invoke('task:transition',777,'draft','Owner'));
    assert.equal(close(781,'feedback_completed'),true);assert((await get(781)).closed_report.marker);
    assert.match((await get(780)).closed_report.html,/历史报告缺失/);assert.equal(record(780),undefined);
    assert.throws(()=>taskRepository.archiveTask(780,'Owner'),/BACKFILL_FORBIDDEN/);
    assert.equal(record(780),undefined);
    assert.equal(taskRepository.softArchiveTask(777).success,true);
    assert.equal(taskRepository.listArchivedTasks({creator_user_id:5}).tasks.some(t=>t.original_task_id===777),false);
    assert.equal(taskRepository.restoreArchivedTask(777).success,true);
    assert.equal(record(),originalSnapshot);
    console.log('PASS v'+db.pragma('user_version',{simple:true}),'both closure paths, sections, truncation/zero, audit 20, redactions, training projection, no replay, no legacy backfill');
    function atomicFailure(expected) {
      assert.throws(()=>close(779),expected);
      assert.equal(status(779),'review_completed');assert.equal(record(779),undefined);
      assert.equal(db.prepare("SELECT count(*) FROM workflow_action_logs WHERE entity_type='task' AND entity_id=779").pluck().get(),0);
      assert.equal(db.prepare("SELECT count(*) FROM audit_logs WHERE action_target_type='analysis_task' AND action_target_id=779").pluck().get(),0);
    }
    db.exec("CREATE TRIGGER stop_archive BEFORE INSERT ON analysis_tasks_archive BEGIN SELECT RAISE(ABORT,'synthetic'); END;");
    atomicFailure(/synthetic/); db.exec('DROP TRIGGER stop_archive;');
    // RENAME followed by another RENAME rewrites SQL quoting. Roll back only
    // after proving the real failed query and every business rollback invariant.
    const usageTriggers = () => db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name='data_usage_links' ORDER BY name").all();
    const initialUsageTriggers = usageTriggers();
    assert(initialUsageTriggers.some(row=>row.name==='trg_lab_review_data_usage_links_delete'));
    db.exec('SAVEPOINT fault_usage_links');
    try {
      db.exec('ALTER TABLE data_usage_links RENAME TO unavailable_links');
      atomicFailure(/no such table: (?:main\.)?data_usage_links/);
    } finally {
      db.exec('ROLLBACK TO fault_usage_links; RELEASE fault_usage_links');
    }
    assert.deepEqual(usageTriggers(),initialUsageTriggers);
    assert.equal(close(779),true);
    console.log('PASS transaction rollback (archive write and evidence query), workflow receipt and audit rollback, retry');
    db.exec("UPDATE analysis_tasks SET task_name='changed-name',target_summary='changed-goal' WHERE id=777;" +
      "UPDATE field_dictionary SET field_name='changed-dictionary' WHERE field_code='fx98';" +
      "UPDATE task_product_result_values SET actual_value_number=999.99 WHERE task_id=777;" +
      "UPDATE decision_run_manifests SET settings_json='{\"config_version\":\"changed-config\"}' WHERE task_id=777;" +
      "UPDATE decision_snapshots SET rule_version='changed-rules' WHERE task_id=777;" +
      "UPDATE ml_prediction_results SET prediction_json='[]' WHERE task_id=777;" +
      "UPDATE execution_feedbacks SET actual_result_summary='changed-feedback' WHERE task_id=777;" +
      "UPDATE recommendations SET model_reasoning_summary='changed-reasoning' WHERE task_id=777;");
    audit.writeAuditLog({action_code:'later',action_target_type:'analysis_task',action_target_id:777,operator_name:'changed-audit'});
    assert.deepEqual(await get(),originalView);
    database.closeDatabase();db=database.initDatabase(dbPath);
    assert.deepEqual(usageTriggers(),initialUsageTriggers);
    assert.deepEqual(await get(),originalView);
    assert.equal(record(),originalSnapshot);
    const sameId=get();user={...actor};await assert.rejects(sameId,/REPORT_SESSION_CHANGED/);
    const pending=get(); user={...actor,id:6}; await assert.rejects(pending);await assert.rejects(get());
    db.exec('UPDATE analysis_tasks SET executor_user_id=6 WHERE id=777');assert.deepEqual(await get(),originalView);
    db.exec('UPDATE analysis_tasks SET executor_user_id=NULL WHERE id=777');await assert.rejects(get());user=actor;
    const restore = value=>db.prepare('UPDATE analysis_tasks_archive SET snapshot_json=? WHERE original_task_id=777').run(value);
    const stale = JSON.parse(originalSnapshot);stale.closed_report.data.zh='changed';restore(JSON.stringify(stale));await assert.rejects(get());
    restore(originalSnapshot);
    console.log('PASS identical closure after 9 changes and database reopen, foreign user, assignment, revocation, session switch, digest mismatch');
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
    const page=await browser.newPage();pdfPage=await browser.newPage();
    const js=fs.readFileSync(path.join(__dirname,'../src/renderer/pages/page-task-center.js'),'utf8');
    await page.addScriptTag({content:js.slice(js.indexOf('var _taskReportExportBusy'),js.indexOf('// UI-5: leave_'))});
    await page.exposeFunction('invoke',invoke);
    await page.evaluate(()=>{
      Object.assign(window,{currentUserInfo:{id:5},currentPage:'task',currentOperatorName:'Owner',notices:[],
        showToast:(msg,kind)=>notices.push([msg,kind]),t:s=>s,escapeHtml:s=>String(s).replace(/</g,'&lt;'),gwApiErr:e=>e.message,
        icon:()=>'',gwAction:()=>'',taskTypeLabels:{},taskStatusLabels:{},lang:'zh',getLang:()=>lang,
        api:{task:{getById:id=>invoke('task:getById',id),getDetail:(id,mode)=>invoke('task:getDetail',id,mode)},
          settingsControl:{getPreference:async()=>''},report:{
            exportPdfRegistered:(...args)=>invoke('report:exportPdf',...args),
            exportDocRegistered:(...args)=>invoke('report:exportDoc',...args)}}});
    });
    const open = (id=777, locale='zh') => page.evaluate(async ([id,locale])=>{
      window.lang=locale;await openTaskReport(id); const body=document.querySelector('.report-content-wrap');
      return body?{text:body.innerText,disabled:document.querySelector('#reportDocBtn').disabled,images:body.querySelectorAll('img').length}:notices;
    },[id,locale]);
    const legacy=await open(780);assert.match(legacy.text,/历史报告缺失/);assert.equal(legacy.disabled,true);
    const registry = ()=>reportRegistryService.list('task',777);
    const reg = {entity_type:'task',entity_id:777,report_type:'formal_task_analysis',preview:zh.marker};
    for (const fmt of ['Doc','Pdf']) {
      const exportIt = (registration,code='TX777')=>invoke('report:export'+fmt,'forged-body',code,registration,'zh');
      assert.equal((await exportIt({...reg,entity_id:780},'TX780')).ok,false);
      assert.equal((await exportIt({...reg,preview:'stale'})).ok,false);
      assert.equal((await exportIt({...reg,report_type:'not_formal'})).ok,false);
      assert.equal((await exportIt(reg,'TX778')).ok,false);
      await assert.rejects(exportIt({...reg,entity_type:'analysis_task'}));
      await assert.rejects(exportIt({...reg,entity_id:778},'TX778'));
    }
    assert.equal(files.length+registry().length,0);
    const save = fmt=>page.evaluate(async fmt=>{
      document.querySelector('.report-content-wrap').innerHTML='forged-body';
      await window['exportReport'+fmt]('TX777');return notices.at(-1);
    },fmt);
    for(const fmt of ['Doc','Pdf']) {
      const locale=fmt==='Pdf'?'en':'zh', view=await open(777,locale);
      assert.equal(view.images,0);assert.match(view.text,/config-old/);assert.match(view.text,/reasoning-old/);assert.doesNotMatch(view.text,/changed-|PRIVATE/);
      const notice=await save(fmt);assert.equal(notice[1],'success',JSON.stringify(notice));
      const bytes=fs.readFileSync(files.at(-1));assert(reportRegistryService.verifyArtifact(bytes).registered);
      const reg=registry()[0];assert.equal(JSON.parse(reg.metadata_json).closed_report_sha256,sealed.sha256);
      assert.equal(reg.content_sha256,contentSha256({html:sealed.data[locale],format:fmt.toLowerCase(),report_type:'formal_task_analysis'}));
      const actual=fmt==='Doc'?bytes.toString('utf8'):await pdfPage.locator('body').innerText();
      if(fmt==='Pdf') assert.equal(bytes.subarray(0,4).toString(),'%PDF');
      assert.match(actual,/config-old/);assert.match(actual,/goal-rec-old/);assert.doesNotMatch(actual,/changed-|forged-body|PRIVATE/);
      const n=registry().length;
      for(const action of [()=>{user={...actor,id:6};},()=>restore('{}'),()=>restore(JSON.stringify(stale))]){
        await open(777,locale);duringDialog=action;
        assert.equal((await save(fmt))[1],'error');assert(!fs.existsSync(files.at(-1)));assert.equal(registry().length,n);
        duringDialog=()=>{};user=actor;restore(originalSnapshot);
      }
      if(fmt==='Pdf') {
        await open(777,locale);duringPrint=()=>restore('{}');
        assert.equal((await save(fmt))[1],'error');assert(!fs.existsSync(files.at(-1)));assert.equal(registry().length,n);
        duringPrint=()=>{};restore(originalSnapshot);
      }
      console.log('PASS',browser.version(),fmt,locale,'production body and artifact digests, forged preview ignored, no writes on privilege/snapshot loss');
    }
    console.log('PASS Q098 isolated synthetic suite');
  } finally {
    Module._load=original;
    if(browser)await browser.close();
    if(database)database.closeDatabase();
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
if (require.main===module) Promise.resolve(run()).finally(() => { if (process.versions.electron) process.exit(process.exitCode || 0); });