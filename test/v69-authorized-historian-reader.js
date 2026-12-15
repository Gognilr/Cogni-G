'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const scratchRoot = require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-authorized-historian-reader');
fs.mkdirSync(scratchRoot, { recursive: true });
const runDir = fs.mkdtempSync(path.join(scratchRoot, 'run-'));
let passed = 0;
let failed = 0;
const check = (name, run) => {
  try { run(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}: ${error.stack || error}`); }
};

function loadAuthorizedReaderSource() {
  const sourcePath = path.join(root, 'src/services/authorized-historian-reader.ts');
  if (!fs.existsSync(sourcePath)) return null;
  const ts = require(path.join(root, 'node_modules/typescript'));
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: sourcePath,
  }).outputText;
  const compiledPath = path.join(root, 'dist/services/authorized-historian-reader.js');
  const loaded = new Module(compiledPath, module);
  loaded.filename = compiledPath;
  loaded.paths = Module._nodeModulePaths(path.dirname(compiledPath));
  loaded._compile(compiled, compiledPath);
  return loaded.exports;
}

app.setPath('userData', path.join(runDir, 'userData'));
app.whenReady().then(() => {
  let db;
  try {
    const database = require(path.join(root, 'dist/main/database'));
    db = database.initDatabase(path.join(runDir, 'authorized-reader.db'));
    const packService = require(path.join(root, 'dist/services/industry-pack-service'));
    const pack = packService.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packService.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    let factory;
    let processFactory;
    try {
      const source = loadAuthorizedReaderSource();
      factory = source?.createAuthorizedHistorianReader;
      processFactory = source?.createProcessHistorianReader;
    }
    catch (error) { console.error(`AUTHORIZED_READER_SOURCE_LOAD_ERROR ${error.stack || error}`); }
    check('AUTHORIZED_HISTORIAN_READER_FACTORY_EXPORTED', () => {
      assert.equal(typeof factory, 'function', 'authorized reader factory must be implemented and exported');
      assert.equal(typeof processFactory, 'function', 'server-only process reader factory must be implemented and exported');
    });
    if (typeof factory !== 'function' || typeof processFactory !== 'function') return;

    const hash = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
    const addUser = db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES (?,?,? ,?,?)`);
    const adminId = Number(addUser.run('auth-reader-admin', '读口管理员', 'x', 'admin', 1).lastInsertRowid);
    const operatorId = Number(addUser.run('auth-reader-operator', '读口操作员', 'x', 'operator', 1).lastInsertRowid);
    const deniedId = Number(addUser.run('auth-reader-denied', '无范围操作员', 'x', 'operator', 1).lastInsertRowid);
    const inactiveId = Number(addUser.run('auth-reader-inactive', '停用管理员', 'x', 'admin', 0).lastInsertRowid);
    // The production CHECK permits only these roles; bypass it solely to prove the factory fails closed on corrupt legacy rows.
    db.pragma('ignore_check_constraints = ON');
    const viewerId = Number(addUser.run('auth-reader-viewer', '只读外角色', 'x', 'viewer', 1).lastInsertRowid);
    db.pragma('ignore_check_constraints = OFF');
    const scope = db.prepare(`INSERT INTO user_access_scopes
      (user_id,plant_code,unit_code,process_code,granted_by_user_id,created_at) VALUES (?,NULL,NULL,?,?,?)`);
    scope.run(operatorId, 'fcc', adminId, new Date().toISOString());
    scope.run(operatorId, 'empty-process', adminId, new Date().toISOString());

    const receiptService = require(path.join(root, 'dist/services/import-receipt-service'));
    const ingestion = require(path.join(root, 'dist/services/observation-ingestion-service'));
    function receipt(processCode, label) {
      return receiptService.writeImportReceipt({
        fileName: `authorized-reader-${label}.csv`, fileSha256: hash(label), rowCount: 1,
        timeFrom: '2026-10-17T12:00:00', timeTo: '2026-10-17T12:00:00', status: 'imported',
        importedBy: '读口测试', processCode, sourceDeclaredBy: '读口测试',
      }, db);
    }
    const receiptA = receipt('fcc', 'fcc-a');
    const receiptB = receipt('fcc', 'fcc-b');
    const otherReceipt = receipt('other-process', 'other');
    db.prepare(`INSERT INTO process_defs (process_code,process_name,is_builtin)
      VALUES ('other-process','读口其它工艺',0)`).run();
    const fieldCode = 'fcc_feed_preheat_temp';
    const binding = db.prepare(`INSERT INTO historian_receipt_bindings
      (batch_id,profile_id,profile_version,mapping_revision,reason,job_id,actor_name,created_at)
      VALUES (?,NULL,NULL,1,'IMPORT',NULL,'读口测试',?)`);
    for (const id of [receiptA, receiptB, otherReceipt]) binding.run(id, new Date().toISOString());
    const ingest = db.transaction(() => {
      ingestion.ingestObservations(db, receiptA, [{ fieldCode, sampledAt: '2026-10-17T12:00:00', value: 21 }]);
      ingestion.ingestObservations(db, receiptB, [{ fieldCode, sampledAt: '2026-10-17T12:00:00', value: 21 }]);
      ingestion.ingestObservations(db, otherReceipt, [{ fieldCode, sampledAt: '2026-10-17T12:00:00', value: 99 }]);
    });
    ingest();

    const make = (userId, processCode) => factory(db, { actorUserId: userId, processCode, purpose: 'preview' });
    check('AUTHORIZED_HISTORIAN_READER_ACTIVE_ROLE_AND_SCOPE_FROM_DB', () => {
      const reader = make(operatorId, 'fcc');
      assert.deepEqual([...reader.allowedBatchIds], [receiptA, receiptB]);
      assert.ok(Object.isFrozen(reader.allowedBatchIds), 'exposed receipt scope must be immutable');
      assert.throws(() => make(deniedId, 'fcc'), /ENTITY_ACCESS_DENIED|未获得该工艺范围/);
      assert.throws(() => make(inactiveId, 'fcc'), /未获得历史数据读取授权/);
      assert.throws(() => make(viewerId, 'fcc'), /未获得历史数据读取授权/);
    });

    check('AUTHORIZED_HISTORIAN_READER_PROCESS_AND_RECEIPT_ACL_NO_LEAK', () => {
      const reader = make(operatorId, 'fcc');
      const window = reader.readProcessWindow({ start: '2026-10-17T12:00:00', end: '2026-10-17T12:00:00', pageSize: 20 });
      assert.equal(window.points.length, 1);
      assert.equal(window.points[0].value, 21);
      assert.equal(window.points[0].fieldCode, fieldCode);
      assert.deepEqual(window.points[0].sources.map(row => row.receiptId), [receiptA, receiptB]);
      assert.equal(reader.readFieldSeries({ fieldCode, pageSize: 20 }).points.length, 1);
      const attemptedCallerScopeOverride = reader.readProcessWindow({
        processCode: 'other-process', allowedBatchIds: [otherReceipt], purpose: 'task', pageSize: 20,
      });
      assert.equal(attemptedCallerScopeOverride.points[0].value, 21,
        'caller-supplied process/receipt scope must never override the server-derived scope');
      assert.throws(() => reader.readReceiptContribution({ batchId: otherReceipt, pageSize: 20 }), /未获得该回执的访问授权/);
      const receiptOnly = reader.readReceiptContribution({ batchId: receiptB, pageSize: 20 });
      assert.equal(receiptOnly.points.length, 1);
      assert.deepEqual(receiptOnly.points[0].receiptContributions.map(row => row.receiptId), [receiptB]);
    });

    check('AUTHORIZED_HISTORIAN_READER_EMPTY_AUTHORIZED_PROCESS_RETURNS_NO_DATA', () => {
      const reader = make(operatorId, 'empty-process');
      assert.deepEqual([...reader.allowedBatchIds], []);
      assert.deepEqual(reader.readProcessWindow({ pageSize: 20 }).points, []);
    });

    check('AUTHORIZED_HISTORIAN_READER_ADMIN_IS_ACTIVE_AND_PROCESS_BOUNDED', () => {
      const reader = make(adminId, 'fcc');
      assert.deepEqual([...reader.allowedBatchIds], [receiptA, receiptB]);
      assert.ok(!reader.allowedBatchIds.includes(otherReceipt));
    });

    check('PROCESS_HISTORIAN_READER_SERVER_SCOPE_IS_REGISTERED_AND_PROCESS_BOUNDED', () => {
      const reader = processFactory(db, { processCode: 'other-process', purpose: 'training' });
      assert.deepEqual([...reader.allowedBatchIds], [otherReceipt]);
      assert.throws(() => reader.readReceiptContribution({ batchId: receiptA, pageSize: 20 }), /未获得该回执的访问授权/);
      assert.throws(() => processFactory(db, { processCode: 'not-registered', purpose: 'training' }), error => error.errorCode === 'PROCESS_HISTORIAN_READER_PROCESS_UNREGISTERED' && /工艺尚未登记/.test(error.message));
    });
  } catch (error) {
    failed++;
    console.error(`FAIL AUTHORIZED_HISTORIAN_READER_FIXTURE_SETUP: ${error.stack || error}`);
  } finally {
    try { if (db) db.close(); } catch (error) { failed++; console.error(`FAIL AUTHORIZED_HISTORIAN_READER_DB_CLOSE: ${error.stack || error}`); }
    try { fs.rmSync(runDir, { recursive: true, force: true }); }
    catch (error) { failed++; console.error(`FAIL AUTHORIZED_HISTORIAN_READER_SCRATCH_CLEANUP: ${error.stack || error}`); }
    console.log(`authorized historian reader: ${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
    app.exit(failed ? 1 : 0);
  }
}).catch(error => {
  console.error(`AUTHORIZED_HISTORIAN_READER_STARTUP_ERROR ${error.stack || error}`);
  process.exitCode = 1;
  app.exit(1);
});
