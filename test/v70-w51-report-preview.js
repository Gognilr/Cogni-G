'use strict';
// npm run build first. Real Chromium preview + compiled export handlers and evidence queries.
// In-memory SQLite only. No customer profiles, real save dialogs, file writes or registration.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const Database = require('better-sqlite3');
const db = new Database(':memory:');
const database = {getDatabase: () => db};
const handlers = new Map();
const entries = [], writes = [];
let owner, allowed, onSave, onPrint, dialogs, pdfPage;
const user = {id:5, username:'synthetic'};
class WindowAdapter {
  webContents = {
    setWindowOpenHandler(){}, on(){},
    executeJavaScript: js => pdfPage.evaluate(js),
    printToPDF: async () => { onPrint(); return pdfPage.pdf({format:'A4'}); }
  };
  async loadURL(url){ assert.equal(url,'about:blank'); await pdfPage.goto(url); }
  isDestroyed(){return false;}
  destroy(){}
}
function load(file, deps) {
  const out = {};
  new Function('require','exports',fs.readFileSync('dist/'+file+'.js','utf8'))(
    name => Object.hasOwn(deps,name) ? deps[name] : {}, out);
  return out;
}
const evidence = load('services/report-evidence-service', {
  '../main/database':database,
  './workflow-service':{stableContentSha256:require('../dist/shared/contracts/canonical-hash').contentSha256}
});
const closed = load('services/closed-task-report', {
  '../main/database':database, '../shared/contracts/canonical-hash':require('../dist/shared/contracts/canonical-hash')
});
const {auditRepository} = load('repositories/audit-repository', {
  '../main/database':database, '../shared/enums':{TaskType:{}}
});
const {productionEvidenceGateService} = load('services/production-evidence-gate-service',{'../main/database':database,'./ml-engine-contract':require('../dist/services/ml-engine-contract'),'../shared/contracts/evidence-rule-scope':require('../dist/shared/contracts/evidence-rule-scope')});
load('main/ipc/system',{
  electron:{ipcMain:{handle:(key,fn)=>handlers.set(key,fn)},BrowserWindow:WindowAdapter,
    dialog:{showSaveDialog:async()=>{dialogs++;onSave();return {filePath:'memory-only'};}}},
  path:require('node:path'),os:require('node:os'),zod:require('zod'),
  fs:{writeFileSync:(_,bytes)=>writes.push(bytes)},'../logger':{makeLogger:()=>({error:()=>{}})},
  '../database':database,'../../services/report-evidence-service':evidence,'../../services/closed-task-report':closed,
  '../../services/report-registry-service':{reportRegistryService:{
    register:(_html,_format,_actor,reg)=>entries.push(reg),recordArtifact:()=> 'a'.repeat(64)
  }}
}).registerSystemHandlers({
  requireAuth(){},currentUser:()=>owner,
  assertEntityAccess(type,id,right){
    if(!allowed || type!=='task' || id!==7 || right!=='export') throw Error('denied');
    return {root_kind:type,root_id:id};
  }
});

db.exec(`
  CREATE TABLE analysis_tasks(id,task_code,process_code,production_batch_id,task_status);
  CREATE TABLE decision_snapshots(id INTEGER PRIMARY KEY,task_id,snapshot_id,raw_input_hash,created_at,rule_version);
  CREATE TABLE production_evidence_snapshots(id,task_id,recommendation_id,batch_id,evidence_status,data_grade,
    model_status,ood_status,rule_status,safety_status,economic_status,snapshot_contract_version,snapshot_status,
    snapshot_sha256,invalidated_at,invalidation_reason,created_at,process_code,published_at,superseded_by_snapshot_id);
  CREATE TABLE decision_run_manifests(id,task_id,settings_json,created_at,model_version,rule_set_sha256,manifest_sha256);
  CREATE TABLE decision_run_snapshots(manifest_id,payload_sha256,payload_json,encryption_mode);
  INSERT INTO analysis_tasks VALUES(7,'T7','P','A','review_completed');
  INSERT INTO decision_run_manifests VALUES(1,7,'{"config_version":1}','2026-01-02',NULL,NULL,NULL);
`);
function reset(){
  dialogs=entries.length=writes.length=0;owner=user;allowed=true;onSave=onPrint=()=>{};
  db.exec(`
    DELETE FROM decision_snapshots; DELETE FROM production_evidence_snapshots;
    UPDATE analysis_tasks SET production_batch_id='A';
    UPDATE decision_run_manifests SET settings_json='{"config_version":1}';
    INSERT INTO decision_snapshots VALUES(1,7,'d1','h1','2026-01-01','r1'),(2,7,'d2','h2','2026-01-01','r2');
    INSERT INTO production_evidence_snapshots VALUES('g1',7,NULL,'A','X','A','X','X','X','X','X',2,
      'VALID','s1',NULL,NULL,'2026-01-01','P','2026-01-01',NULL);
  `);
}
async function run(browser){
  const page = await browser.newPage();
  pdfPage = await browser.newPage();
  const js=fs.readFileSync('src/renderer/pages/page-task-center.js','utf8');
  await page.addScriptTag({content:js.slice(js.indexOf('var _taskReportExportBusy'),js.indexOf('// UI-5: leave_'))});
  await page.exposeFunction('exportFixture',(fmt,...args)=>handlers.get('report:export'+fmt)({},...args));
  async function open(failure=false) {
    const fixture={digest:evidence.reportEvidenceService.buildTaskAppendix(7,'zh').evidence_sha256,task:db.prepare('SELECT * FROM analysis_tasks').get(),snapshots:auditRepository.listDecisionSnapshotsByTask(7),
      gate:failure?{ok:false}:{ok:true,data:productionEvidenceGateService.listByTask(7,1)}};
    const status=await page.evaluate(async({task,snapshots,gate,digest})=>{
      Object.assign(window,{currentUserInfo:{id:5},currentPage:'task',currentOperatorName:'synthetic',notices:[],
        showToast:(msg,kind)=>notices.push([msg,kind]),t:s=>s,escapeHtml:String,gwApiErr:e=>e.message,
        icon:()=>'',gwAction:()=>'',taskTypeLabels:{},taskStatusLabels:{},ensureFieldMeta:async()=>{},
        api:{task:{getById:async()=>task,getDetail:async()=>({task,report_evidence_sha256:digest})},
          productionEvidence:{listByTask:async(id,n)=>id===7&&n===1?gate:null},
          recommendation:{listByTask:async()=>[],getFeedbacks:async()=>[]},
          audit:{listDecisionSnapshots:async()=>snapshots,listAuditLogsByTask:async()=>[],computeKAnonymity:async()=>null},
          ml:{getPrediction:async()=>null},settingsControl:{getPreference:async()=>''},
          report:{exportPdfRegistered:(...args)=>exportFixture('Pdf',...args),
            exportDocRegistered:(...args)=>exportFixture('Doc',...args)}}});
      await openTaskReport(7);
      return document.querySelector('.report-content-wrap')?true:notices;
    },fixture);
    assert.equal(status,true,JSON.stringify(status));
  }
  const changeConfig=()=>db.exec(`UPDATE decision_run_manifests SET settings_json='{"config_version":2}'`);
  for(const fmt of ['Doc','Pdf']){
    const save=()=>page.evaluate(async fmt=>{await window['exportReport'+fmt]('T7');return notices.at(-1);},fmt);
    for(const sql of [
      "UPDATE production_evidence_snapshots SET snapshot_status='STALE'",
      "UPDATE production_evidence_snapshots SET snapshot_status='REVOKED'",
      "UPDATE production_evidence_snapshots SET id='g2'",
      "UPDATE production_evidence_snapshots SET snapshot_sha256='s2'",
      "UPDATE decision_snapshots SET raw_input_hash='new' WHERE id=2",
      "INSERT INTO decision_snapshots VALUES(3,7,'d3','h2','2026-01-01','r3')",
      "DELETE FROM decision_snapshots", "UPDATE analysis_tasks SET production_batch_id='B'"
    ]) {
      reset();await open();db.exec(sql);
      assert.equal((await save())[1],'error',sql);
      assert.equal(dialogs+writes.length+entries.length,0,sql);
    }
    reset();await open();changeConfig();assert.equal((await save())[1],'error');
    assert.equal(dialogs+writes.length+entries.length,0,'config changed before click');
    reset();await open(true);assert.equal((await save())[1],'error');assert.equal(dialogs+writes.length+entries.length,0);
    for(const action of [changeConfig,()=>{owner={id:6};},()=>{allowed=false;}]){
      reset();await open();onSave=action;
      assert.equal((await save())[1],'error');assert.equal(dialogs,1);assert.equal(writes.length+entries.length,0);
    }
    if(fmt==='Pdf'){
      reset();await open();onPrint=changeConfig;
      assert.equal((await save())[1],'error');assert.equal(writes.length+entries.length,0);
      reset();await open();onPrint=()=>{allowed=false;};
      assert.equal((await save())[1],'error');assert.equal(writes.length+entries.length,0);
    }
    for(const empty of [true,false]){
      reset();if(empty)db.exec('DELETE FROM decision_snapshots;DELETE FROM production_evidence_snapshots;');
      await open();assert.equal((await save())[1],'success');
      assert.equal(writes.length,1);assert.equal(entries.length,1);
      assert.equal('preview' in entries[0],false);assert.match(entries[0].metadata.report_evidence_sha256,/^[0-9a-f]{64}$/);
      if(fmt==='Pdf')assert.equal(writes[0].subarray(0,4).toString(),'%PDF');
      else assert.match(writes[0].toString(),/report-evidence-page/);
    }
    console.log('PASS',browser.version(),fmt,'8 stale, unavailable gate, config change before click, in dialog and during PDF render, session and permission loss, empty and populated success');
  }
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
  try{await run(browser);}finally{db.close();await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
