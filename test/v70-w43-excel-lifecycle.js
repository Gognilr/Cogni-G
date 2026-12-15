'use strict';
// 真实注册和工艺/授权/收据，临时 SQLite；选择器、许可、解析、侧车 RPC 替身，不执行训练。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, ipcMain } = require('electron');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v70-w43-excel-'));
app.setPath('userData', dir);

const processCode = 'w43_excerpt_fixture';
const tmpWorkbook = path.join(dir, 'fictional.xlsx');
const fakeSha = 'a'.repeat(64);

async function main() {
  const database = require('../dist/main/database');
  const db = database.initDatabase(path.join(dir, 'w43.db'));
  try {
    const { createIpcContext, setCurrentUser } = require('../dist/main/ipc-context');
    const { capabilityManager } = require('../dist/main/ipc-capabilities');
    const { safeXlsxIngestionService } = require('../dist/services/safe-xlsx-ingestion-service');
    const { mlBridgeService } = require('../dist/services/ml-bridge-service');
    const { licenseService } = require('../dist/services/license-service');
    const { registerMlTrainingHandlers } = require('../dist/main/ipc/ml-training');
    const { dialog } = require('electron');

    const fixture = (username, role) => {
      const id = Number(db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,?,?)')
        .run(username, username, 'synthetic-only', role).lastInsertRowid);
      return { id, username, display_name: username, role };
    };
    const admin = fixture('w43-excel-admin', 'admin');
    const operator = fixture('w43-excel-operator', 'operator');
    const calls = new Map();
    const register = ipcMain.handle;
    try {
      ipcMain.handle = (topic, action) => calls.set(topic, action);
      const context=createIpcContext();
      Object.defineProperty(context,'mainWindowId',{value:1});
      context.getMainWindow=()=>({webContents:{id:1}});
      registerMlTrainingHandlers(context);
    } finally { ipcMain.handle = register; }
    const invoke = (topic, ...args) => calls.get(topic)({ sender: { id: 1 } }, ...args);
    const addConfig = db.prepare(`INSERT INTO ml_training_configs
      (process_code,revision,settings_json,updated_at,updated_by) VALUES(?,2,?,?,?)`);
    addConfig.run(processCode, JSON.stringify({ featureCols: ['fixture_lower'], labelCols: ['fixture_outcome'], modelType: 'pls' }),
      new Date().toISOString(), admin.username);
    let allowed=true, picked=0, parsed=0, digest=fakeSha, enough=true;
    licenseService.requireFeature = feature => {
      assert.equal(feature,'ml.train');
      if (!allowed) throw Error('not licensed');
    };
    dialog.showOpenDialog=async()=>{picked++;return {canceled:false,filePaths:[tmpWorkbook]};};
    safeXlsxIngestionService.parseFile = async () => {
      parsed++;
      return { filePath: tmpWorkbook, sha256: fakeSha, sheets:[{truncated:false}] };
    };
    let launched = 0;
    let resolveOutcome;
    mlBridgeService.callMLService = async (endpoint, payload) => {
      if (endpoint === '/health') return { status: 'ok', service_state: 'ready' };
      assert.equal(payload.process_code, processCode);
      if (endpoint === '/excel_training_outcome') {
        return new Promise(resolve => {
          resolveOutcome = (status, metrics={fixture_outcome:{r2:0.9}}) => resolve({ process_code: payload.process_code,
            training_run_id: payload.training_run_id, message: 'synthetic exact outcome', status, metrics });
        });
      }
      assert.equal(payload.expected_sha256, fakeSha);
      assert.deepEqual(payload.excel_config.feature_cols, ['fixture_lower']);
      assert.deepEqual(payload.excel_config.label_cols, ['fixture_outcome']);
      if (endpoint === '/validate_excel') return { ok: true, enough, process_code: processCode, file_sha256: digest,
        feat_cols:['fixture_lower'],label_cols:['fixture_outcome'],trainable:10,missing_features:[],missing_labels:[] };
      assert.equal(endpoint, '/train_from_excel');
      launched++;
      return { ok: true, process_code: processCode, training_run_id: payload.training_run_id };
    };

    setCurrentUser(admin);
    const status = run => db.prepare('SELECT * FROM model_training_runs WHERE training_run_id=?').get(run);
    const pick=async()=>{const picked=await invoke('ml:pickExcelFile',processCode);assert.equal(picked.ok,true,JSON.stringify(picked));};
    const check=async()=>{await pick();return invoke('ml:validateExcel',tmpWorkbook,processCode);};
    const before=()=>db.prepare("SELECT count(*) n FROM model_training_runs").get().n;
    const original=before();
    allowed=false;
    assert.equal((await invoke('ml:pickExcelFile',processCode)).ok,false);
    allowed=true;
    assert.equal((await calls.get('ml:pickExcelFile')({sender:{id:99}},processCode)).ok,false);
    assert.equal(picked,0);
    assert.equal((await invoke('ml:validateExcel',tmpWorkbook,processCode)).ok,false);
    assert.equal(parsed,0);
    await pick();setCurrentUser(operator);
    assert.equal((await invoke('ml:validateExcel',tmpWorkbook,processCode)).ok,false);
    assert.equal(parsed,0);setCurrentUser(admin);
    digest='b'.repeat(64);
    assert.equal((await check()).ok,false);
    digest=fakeSha;enough=false;
    assert.equal((await check()).preflight_token,undefined);
    enough=true;
    const submit=(v,token,code=processCode)=>invoke('ml:trainFromExcel',tmpWorkbook,code,v.preflight_token,token);
    const cap=()=>capabilityManager.issue('ml:trainFromExcel',admin.id);
    let pending=await check();
    assert.equal((await submit(pending,undefined)).ok,false);
    assert.equal((await submit(pending,cap())).ok,false,'already consumed preview');
    pending=await check();
    assert.equal((await submit(pending,cap(),'other')).ok,false);
    pending=await check();await pick();
    assert.equal((await submit(pending,cap())).ok,false);
    pending=await check();
    db.prepare("UPDATE ml_training_configs SET revision=revision+1 WHERE process_code=?").run(processCode);
    assert.equal((await submit(pending,cap())).ok,false);
    pending=await check();allowed=false;
    assert.equal((await submit(pending,cap())).ok,false);allowed=true;
    pending=await check();db.prepare("UPDATE users SET is_active=0 WHERE id=?").run(admin.id);
    assert.equal((await submit(pending,cap())).ok,false);
    db.prepare("UPDATE users SET is_active=1 WHERE id=?").run(admin.id);
    assert.equal(before(),original);assert.equal(launched,0);
    const started = async () => {
      const preview = await check();
      assert.equal(preview.process_code, processCode);
      assert.ok(preview.preflight_token, JSON.stringify(preview));
      const cap = capabilityManager.issue('ml:trainFromExcel', admin.id);
      const result = await invoke('ml:trainFromExcel', tmpWorkbook, processCode, preview.preflight_token, cap);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.purpose, 'RESEARCH');
      assert.equal(status(result.training_run_id).process_code, processCode);
      assert.equal(status(result.training_run_id).finished_at, null, '受理时不能写成训练结束');
      return result.training_run_id;
    };
    assert.equal((await invoke('ml:validateExcel', tmpWorkbook)).ok, false);
    assert.equal((await invoke('ml:trainFromExcel', tmpWorkbook, processCode)).ok, false);
    assert.equal(launched, 0);
    const good = await started();
    resolveOutcome('done');
    await new Promise(resolve => setImmediate(resolve));
    const goodReceipt = status(good);
    assert.ok(goodReceipt.finished_at);
    assert.equal(goodReceipt.status, 'candidate'); // 研发收据不能晋级为 validated
    assert.match(goodReceipt.training_metrics_json, /fixture_outcome/);
    const bad = await started();
    resolveOutcome('failed');
    await new Promise(resolve => setImmediate(resolve));
    const badReceipt = status(bad);
    assert.equal(badReceipt.status, 'failed');
    assert.match(badReceipt.failure_reason, /研发训练失败/);
    const wait=mlBridgeService.awaitExcelTrainingOutcome.bind(mlBridgeService);
    mlBridgeService.awaitExcelTrainingOutcome=async(process_code,training_run_id)=>({status:'unknown',process_code,training_run_id});
    const missing = await started();
    mlBridgeService.awaitExcelTrainingOutcome=wait;
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(status(missing).finished_at,null);
    assert(!String(status(missing).training_metrics_json).includes('fixture_outcome'));
    assert.equal(launched,3);
    const delayed = await started();
    const delayedRow=status(delayed);
    const {finishTrainingRun}=require('../dist/services/formal-training-run-service');
    finishTrainingRun(db,{runId:delayedRow.id,actorName:admin.username,ok:false,failureReason:'already settled'});
    const frozen=status(delayed);
    resolveOutcome('done');await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(status(delayed),frozen,'late success must not replace an existing terminal receipt');
    const incomplete = await started();
    const resolveExact=resolveOutcome;
    resolveExact('done',{wrong_target:{mae:1}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(status(incomplete).finished_at,null,'partial or wrong-target metrics are not completion');
    assert.equal(launched,5);
    console.log('PASS Q139 RESEARCH TERMINAL SINGLE WRITE');
    console.log('PASS Q139 AUTH FILE CONFIG AND EXACT RECEIPTS');
    setCurrentUser(null);
  } finally { database.closeDatabase(); }
}

app.whenReady().then(main).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
