'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
if(!process.versions.electron){
 const dir=fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-reconfirmation-scope-')),env={...process.env,G8_SCOPE_DIR:dir,TEMP:dir,TMP:dir};
 delete env.NODE_ENV;delete env.ELECTRON_RUN_AS_NODE;let code=1;
 try{const r=require('node:child_process').spawnSync(require('electron'),['--no-sandbox',__filename],{cwd:root,env,stdio:'inherit',windowsHide:true});if(r.error)throw r.error;code=r.status??1;}
 finally{assert.ok(path.resolve(dir).startsWith(path.resolve(require('./helpers/qa-scratch')('E:/CogniG-scratch'))+path.sep));fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}process.exit(code);
}
let dbModule;
let db;
const scratch = process.env.G8_SCOPE_DIR;
app.setPath('userData',scratch);
const pass = name => console.log(`PASS ${name}`);

app.whenReady().then(() => {
  let exitCode = 1;
  try {
    dbModule = require(path.join(root, 'dist/main/database'));
    db = dbModule.initDatabase(path.join(scratch, 'reconfirmation-scope.db'));
    const packService = require(path.join(root, 'dist/services/industry-pack-service'));
    const pack = packService.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packService.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });

    const receiptService = require(path.join(root, 'dist/services/import-receipt-service'));
    const seedCanonical = require('./helpers/canonical-historian-fixture');
    const processCode = 'fcc';
    const sampledAt = '2026-10-18T10:00:00';
    const endAt = '2026-10-18T10:10:00';
    const createReceipt = (name, fieldCode, value) => {
      const batchId = receiptService.writeImportReceipt({
        fileName: `${name}.csv`,
        fileSha256: require('node:crypto').createHash('sha256').update(name).digest('hex'),
        rowCount: 1, timeFrom: sampledAt, timeTo: sampledAt, status: 'imported',
        importedBy: 'G8 reconfirmation scope gate', processCode,
        sourceDeclaredBy: 'gate', sourceDeclaredAt: new Date().toISOString(), dataOrigin: 'IMPORTED',
      }, db);
      seedCanonical(db, { batchId, processCode, fieldCode, readings: [{ sampledAt, value }] });
      return batchId;
    };
    const receiptA = createReceipt('g8-reconfirm-a', 'fcc_cat_to_oil', 6.2);
    const receiptB = createReceipt('g8-reconfirm-b', 'fcc_stab_pressure', 1.3);
    const insertWindow = (batchId, start, end) => Number(db.prepare(`INSERT INTO steady_state_windows
      (batch_id,win_start,win_end,stats_json,status,process_code,data_origin)
      VALUES (?,?,?,'{}','confirmed',?,'IMPORTED')`).run(batchId, start, end, processCode).lastInsertRowid);
    const oldWindowId = insertWindow(receiptA, sampledAt, endAt);
    const jobId = `g8-reconfirm-scope-${process.pid}`;
    db.prepare(`INSERT INTO historian_rebind_jobs
      (job_id,profile_id,profile_version,from_revision,to_revision,reason,status,created_at)
      VALUES (?,'g8-scope-profile',1,1,2,'CHANGE','DONE',?)`).run(jobId, new Date().toISOString());
    const correctedAt = new Date().toISOString();
    db.prepare(`INSERT INTO historian_corrected_windows(window_id,batch_id,job_id,corrected_at)
      VALUES (?,?,?,?)`).run(oldWindowId, receiptA, jobId, correctedAt);

    const { createProcessHistorianReader } = require(path.join(root, 'dist/services/authorized-historian-reader'));
    const read = fieldCode => createProcessHistorianReader(db, { processCode, purpose: 'training' })
      .readFieldSeries({ fieldCode, start: sampledAt, end: sampledAt, pageSize: 10 });
    assert.equal(read('fcc_cat_to_oil').points.length, 0, '旧 A 窗更正后，A 字段训练点必须排除');
    assert.equal(read('fcc_stab_pressure').points.length, 1, '旧 A 窗更正只排除 A，B 的同期独立读数应可用');
    pass('G8_OLD_CORRECTED_WINDOW_EXCLUDES_ONLY_STALE_RECEIPT');

    const oldBWindowId = insertWindow(receiptB, sampledAt, endAt);
    db.prepare(`INSERT INTO historian_corrected_windows(window_id,batch_id,job_id,corrected_at)
      VALUES (?,?,?,?)`).run(oldBWindowId, receiptB, jobId, correctedAt);
    assert.equal(read('fcc_stab_pressure').points.length, 0, 'B 自己的窗更正后才排除 B');

    // 只为 A 的同一回执新增、更晚且未标更正的确认窗。
    const freshWindowId = insertWindow(receiptA, sampledAt, endAt);
    assert.ok(freshWindowId > oldWindowId, 'fresh confirmed A window must be later than its corrected predecessor');
    assert.equal(read('fcc_cat_to_oil').points.length, 1, 'A 自身有新确认窗后，其当前贡献可恢复训练读取');
    assert.equal(read('fcc_stab_pressure').points.length, 0,
      'G8_RECONFIRMATION_MUST_NOT_RELEASE_OTHER_RECEIPT_FIELD: A 的新窗不得解除仅由 B 提供字段的更正排除');
    pass('G8_RECONFIRMATION_MUST_NOT_RELEASE_OTHER_RECEIPT_FIELD');

    const allowedIds = createProcessHistorianReader(db, { processCode, purpose: 'training' }).allowedBatchIds;
    assert.ok(allowedIds.includes(receiptA) && allowedIds.includes(receiptB), 'A/B receipts must both be eligible process-scope evidence');
    exitCode = 0;
    console.log('V69_G8_RECONFIRMATION_SCOPE passed=2 failed=0 total=2');
  } catch (error) {
    console.error(error.stack || error);
  } finally {
    try { if (dbModule) dbModule.closeDatabase(); } catch {}
    console.log(JSON.stringify({ failed: exitCode ? 1 : 0, scratch }));
    app.exit(exitCode);
  }
}).catch(error => {
  console.error(error.stack || error);
  app.exit(1);
});
