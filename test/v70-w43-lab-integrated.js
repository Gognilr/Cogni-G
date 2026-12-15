'use strict';
// No real accounts, jobs, windows, files or data. Uses a local CSV and the actual
// v128 schema, registered handlers and policies with offline Chromium as renderer.
// Node 24. Requires CHROMIUM_PATH if Playwright has no bundled browser.
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-lab-flow-'));
const previous = Module._load, handlers = new Map();
let selected = '', queued = 0, database, browser;
const event = { sender: { id: 91, isDestroyed: () => false } };
const mock = {
  app: { getPath: () => dir, getAppPath: () => path.resolve(__dirname, '..'), isPackaged: false },
  ipcMain: { handle: (key, fn) => { assert(!handlers.has(key)); handlers.set(key, fn); } },
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [selected] }) },
};
Module._load = function (name, ...args) { return name === 'electron' ? mock : previous.call(this, name, ...args); };
const send = (key, ...args) => handlers.get(key)(event, ...args);
const ok = res => { assert.equal(res.ok, true, res.errorCode + ':' + res.errorMsg); return res.data; };
async function main() {
  database = require('../dist/main/database');
  const db = database.initDatabase(path.join(dir, 'flow.db'));
  assert.equal(db.pragma('user_version',{simple:true}),131);
  const context = require('../dist/main/ipc-context');
  const ctx = context.createIpcContext();
  const { withAuthGate } = require('../dist/main/ipc-auth-gate');
  const engine = require('../dist/services/ml-engine-orchestrator').mlEngineOrchestrator;
  engine.nudge = () => { queued++; };
  withAuthGate(() => {
    require('../dist/main/ipc/auth').registerAuthHandlers(ctx);
    require('../dist/main/ipc/lab-verifier').registerLabVerifierHandlers(ctx);
    require('../dist/main/ipc/lab-cell-review').registerLabReceiptReviewHandlers(ctx);
    require('../dist/main/ipc/lims-import').registerLimsImportHandlers(ctx);
    require('../dist/main/ipc/task').registerTaskHandlers(ctx);
  });
  const list = taskId => send('labCellReview:listReceipts', {taskId});
  const verify = input => send('labCellReview:verifyReceipt', input);
  const manage = input => send('labVerifier:manage', input);
  assert(!handlers.has('labCellReview:list') && !handlers.has('labCellReview:verify'));
  assert.equal(list(1).errorCode,'UNAUTHORIZED');
  const fixture = require('./v70-w43-lab-receipt-verification');
  const f = fixture.seedRegisteredLabReceiptFixture(db);
  const { taskId, processCode, verifierUserId:userId, sourceUserId, issuer, login } = f;
  const users = require('../dist/repositories/user-repository').userRepository;
  const secret = randomUUID();
  const hash = await require('../dist/main/auth-password').hashArgon2idPassword(secret);
  for (const id of [sourceUserId,issuer]) users.updatePasswordHash(id,hash);
  login(issuer);
  const token = async op => ok(await send('auth:requestCapability',secret,op)).token;
  const assignment = async (op,previousId) => ok(manage({
    op,userId,processCode,previousId,token:await token('lab.verifier.manage')
  }));
  await assignment('revoke', f.grantId);
  const assignmentId=(await assignment('grant',null)).grantId;
  login(sourceUserId);
  const initialFile = await fixture.prepareRegisteredLabFile(db,f,dir);
  selected=initialFile.filePath;
  const file_path=ok(await send('limsImport:pickFile'));
  const base={file_path,process_code:processCode};
  const preview=ok(await send('limsImport:previewOperator',base));
  assert.equal(preview.fileSha256,initialFile.expectedFileSha256);
  const {batchId:receiptId} = ok(await send('limsImport:importOperator',{
    ...base,preview_nonce:preview.previewNonce,expected_file_sha256:preview.fileSha256,source_timezone:'Asia/Shanghai',
  },await token('historian.import')));
  assert.equal(queued,1);
  assert(Number.isSafeInteger(receiptId) && receiptId>0);
  console.log('PASS reauthentication and separate grant, original access scopes, selected CSV, verified mapping, preview nonce and import; scheduling intercepted');
  db.prepare("UPDATE analysis_tasks SET forced_routing_policy='local_only' WHERE id=?").run(taskId);
  const area=db.prepare("INSERT INTO task_device_areas(task_id,area_code,area_name,area_index) VALUES(?,'ar','ar',0)").run(taskId).lastInsertRowid;
  const st=db.prepare("INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES(?,?,'st','st',0)").run(taskId,area).lastInsertRowid;
  const unit=db.prepare("INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES(?,?,'u','u','unit',0)").run(taskId,st).lastInsertRowid;
  db.prepare("INSERT INTO task_process_metric_values(task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,current_value) VALUES(?,?,?,'fixture','fixture',10,10)").run(taskId,st,unit);
  const sm = require('../dist/services/task-state-machine').taskStateMachine;
  for(const status of ['ready_for_review','calling_model']) assert(sm.transition(taskId,status,'fixture'));
  db.prepare("INSERT INTO recommendations(task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,action_target_name,action_direction,expert_decision_status) VALUES(?,'r','demo','demo','test','field',?,'metric','up','pending')").run(taskId,f.fieldCode);
  assert(sm.finalizeModelCall(taskId,'succeeded','fixture').changed);
  const frozen = require('../dist/shared/task-input-lifecycle').assertTaskInputsWritable;
  assert.throws(()=>frozen(db,taskId),e=>e.errorCode==='TASK_INPUTS_FROZEN');
  const unchanged = () => ['analysis_tasks','prediction_observations','recommendations','ml_model_registry',
    'task_product_result_values','task_stage_result_values','task_process_metric_values','task_raw_material_metric_values',
    'data_lineage_records'].map(name=>db.prepare('SELECT * FROM '+name).all());
  const before=unchanged();
  const noRows = res=>assert(!res.ok||res.data.length===0);
  noRows(list(taskId));
  login(userId);
  const row=ok(list(taskId))[0];
  assert(row,'post-result, pre-decision must be reachable');
  assert.deepEqual(Object.keys(row).sort(),['batchNo','fieldCode','receiptId','sampledAtUtc','sourceRow','ticket','unit','value']);
  assert.equal(row.receiptId,receiptId);
  assert.equal(row.value,0);
  assert.equal(row.sampledAtUtc,f.observedAt);
  assert.equal(verify({taskId,ticket:row.ticket,sourceUserId}).ok,false);
  login(issuer);
  await assignment('revoke',assignmentId);
  login(userId);
  assert(!verify({taskId,ticket:row.ticket}).ok);noRows(list(taskId));
  login(issuer);const newId=(await assignment('grant',null)).grantId;login(userId);
  assert.notEqual(assignmentId,newId);
  console.log('PASS task status audit, independent assignment required, denial while revoked, no extra fields');
  browser=await chromium.launch(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{});
  const page=await browser.newPage({offline:true});
  const errors = await require('./v70-w43-lab-review-ui').installLabViews(page);
  await page.addScriptTag({path:'src/renderer/pages/pid-symbols.js'});
  let used;
  await page.exposeFunction('readTask',id=>send('task:getDetail',id));
  await page.exposeFunction('listRows',input=>send('labCellReview:listReceipts',input));
  await page.exposeFunction('verifyRow',input=>{used=input;return verify(input);});
  await page.evaluate(async ({taskId,userId})=>{
    currentUserInfo={id:userId,role:'operator'};currentPage='page-task-center';
    window.api={ task:{getDetail:window.readTask},
      audit:{computeKAnonymity:async()=>({available:false}),listDecisionSnapshots:async()=>[],listAuditLogsByTask:async()=>[]},
      labCellReview:{listReceipts:window.listRows,verifyReceipt:window.verifyRow} };
    await viewTaskDetail(taskId);
  },{taskId,userId});
  const panel=page.locator('#taskLabReview');
  assert(await panel.count(),JSON.stringify(await page.evaluate(()=>messages)));
  await panel.locator('[data-action="task.labRead"]').click();
  await panel.locator('input').waitFor();
  const text=await panel.textContent();
  for (const expected of ['0 kg',String(receiptId),f.batchNo,f.fieldCode,f.observedAt]) assert(text.includes(expected),expected);
  assert(await panel.locator('[data-action="task.labVerify"]').isDisabled());
  await panel.locator('input').check();
  await panel.locator('[data-action="task.labVerify"]').click();
  await page.waitForFunction(()=>document.querySelector('#taskLabReview').textContent.includes('已记录'));
  assert.deepEqual(errors,[]);
  const one = sql=>db.prepare(sql).get();
  const count = table=>one('SELECT count(*) n FROM '+table).n;
  const tables=['lab_receipt_snapshots','lab_measured_cells','lab_cell_review_sources','lab_cell_reviews'];
  const cell=one('SELECT * FROM lab_measured_cells');
  assert.equal(cell.actual_value,0); assert.equal(cell.source_user_id,sourceUserId);
  assert.equal(cell.recorded_by_user_id,userId); assert.equal(cell.observation_id,f.observationId);
  assert.equal(one('SELECT grant_id FROM lab_cell_reviews').grant_id,newId);
  assert.deepEqual(tables.map(count),[1,1,1,1]);assert.deepEqual(unchanged(),before);
  assert(!verify(used).ok); noRows(list(taskId));
  console.log('PASS task detail → original receipt → explicit confirmation → zero measurement, identity and grant; replay denied; prediction, inputs, output, eligibility unchanged');
  assert(sm.transition(taskId,'decision_finalized','fixture'));noRows(list(taskId));
  assert.equal(one('SELECT invalidated FROM lab_cell_review_sources').invalidated,0);
  const {executeTaskCascade} = require('../dist/repositories/task-cascade-policy');
  const audit = () => one("SELECT id,detail_json FROM audit_logs WHERE action_code='LAB_CELL_REVIEW_VERIFIED'");
  const proof=audit();
  assert(proof && !proof.detail_json.includes(f.batchNo) && !proof.detail_json.includes('actual_value'));
  for(const id of [taskId,undefined]) {
    db.exec('SAVEPOINT sweep');
    try{
      executeTaskCascade(db,id);
      db.prepare('DELETE FROM analysis_tasks WHERE id=?').run(taskId);
      assert.deepEqual(tables.map(count),[0,0,0,0]);assert.deepEqual(audit(),proof);
      assert.deepEqual(db.pragma('foreign_key_check'),[]);noRows(list(taskId));
    } finally { db.exec('ROLLBACK TO sweep; RELEASE sweep'); }
    assert.deepEqual(tables.map(count),[1,1,1,1]);
  }
  console.log('PASS decided task closed, historical proof intact; per-task and bulk task cleanup remove attachment and index, retain minimal audit; rollback and FK clean');
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  if(browser)await browser.close();
  database?.closeDatabase();
  Module._load=previous;
  fs.rmSync(dir,{recursive:true,force:true});
});
