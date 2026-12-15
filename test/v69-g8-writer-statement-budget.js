'use strict';

/** G8 writer: statement preparation must be bounded by SQL shapes, not by point count. */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { app } = require('electron');

const root = process.env.COGNIG_REPO_ROOT || path.resolve(__dirname, '..');
const scratch = require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-writer-statement-budget-20261018');
let passed = 0, failed = 0;
if (process.env.G8_WRITER_SOURCE_UNDER_TEST === '1') {
  const ts = require('typescript');
  const extension = Module._extensions['.js'];
  Module._extensions['.js'] = function(loaded, filename) {
    if (path.basename(filename) !== 'historian-compact-observation-writer.js') return extension(loaded, filename);
    const sourcePath = path.join(root, 'src/services/historian-compact-observation-writer.ts');
    const source = fs.readFileSync(sourcePath, 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true
    } }).outputText;
    loaded._compile(compiled, filename);
    console.log(`SOURCE_UNDER_TEST ${sourcePath}`);
  };
}
function check(name, fn) {
  try { fn(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n${error && error.stack || error}`); }
}

app.whenReady().then(() => {
  fs.mkdirSync(scratch, { recursive: true });
  const userData = path.join(scratch, 'writer-userdata');
  if (!path.resolve(userData).toLowerCase().startsWith(path.resolve(scratch).toLowerCase() + path.sep)) {
    throw new Error('G8 writer scratch DB 路径越界');
  }
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  app.setPath('userData', userData);
  const database = require(path.join(root, 'dist/main/database'));
  const db = database.initDatabase(path.join(userData, 'writer-budget.db'));
  try {
    const packs = require(path.join(root, 'dist/services/industry-pack-service'));
    const pack = packs.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packs.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const receiptService = require(path.join(root, 'dist/services/import-receipt-service'));
    const writer = require(path.join(root, 'dist/services/observation-ingestion-service'));
    const compact = require(path.join(root, 'dist/services/historian-compact-observation-writer'));
    const originalPrepare = db.prepare.bind(db);
    let prepareCalls = 0;
    db.prepare = sql => { prepareCalls++; return originalPrepare(sql); };

    function batch(name) {
      const batchId = receiptService.writeImportReceipt({
        fileName: `${name}.csv`,
        fileSha256: crypto.createHash('sha256').update(name).digest('hex'),
        rowCount: 2, timeFrom: '2026-06-01T00:00:00', timeTo: '2026-06-01T00:00:00',
        status: 'imported', importedBy: 'G8 statement budget', processCode: 'fcc',
        sourceDeclaredBy: 'G8 statement budget', sourceDeclaredAt: new Date().toISOString(), dataOrigin: 'IMPORTED'
      }, db);
      originalPrepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES(?,'IMPORT',?)")
        .run(batchId, new Date().toISOString());
      return batchId;
    }
    function rows(start, count) {
      return Array.from({ length: count }, (_, index) => ({
        fieldCode: 'fcc_feed_preheat_temp',
        sampledAt: new Date(Date.UTC(2026, 5, 1, 0, 0, start + index)).toISOString().slice(0, 19),
        value: 180
      }));
    }
    function measure(size, suffix) {
      const low = batch(`writer-${suffix}-low`);
      const high = batch(`writer-${suffix}-high`);
      const points = rows(size * (suffix === '5k' ? 0 : 1), size);
      prepareCalls = 0;
      db.transaction(() => writer.ingestObservations(db, low, points))();
      db.transaction(() => writer.ingestObservations(db, high, points))();
      db.transaction(() => compact.removeReceiptContribution(db, low))();
      const count = prepareCalls;
      console.log(`STATEMENT_BUDGET size=${size} prepareCalls=${count}`);
      return count;
    }

    const fiveK = measure(5000, '5k');
    const tenK = measure(10000, '10k');
    check('G8_WRITER_PREPARE_BUDGET_NOT_LINEAR', () => {
      assert.ok(fiveK <= 120, `5k replay/delete prepared ${fiveK} statements; budget=120`);
      assert.ok(tenK <= 120, `10k replay/delete prepared ${tenK} statements; budget=120`);
      assert.ok(tenK - fiveK <= 20, `doubling points added ${tenK - fiveK} prepares; budget=20`);
    });

    check('G8_WRITER_REJECTS_SOURCE_WITHOUT_OWN_WINNING_CANDIDATE', () => {
      const source = batch('writer-damaged-source');
      const other = batch('writer-damaged-other-source');
      const at = '2026-06-02T00:00:00';
      db.transaction(() => writer.ingestObservations(db, source, [{ fieldCode: 'fcc_feed_preheat_temp', sampledAt: at, value: 190 }]))();
      db.transaction(() => writer.ingestObservations(db, other, [{ fieldCode: 'fcc_feed_preheat_temp', sampledAt: at, value: 190 }]))();
      originalPrepare('DELETE FROM historian_observation_contributions WHERE field_id=(SELECT field_id FROM historian_field_keys WHERE field_code=?) AND sampled_second=? AND batch_id=?')
        .run('fcc_feed_preheat_temp', Math.floor(Date.parse(`${at}Z`) / 1000), source);
      assert.throws(() => db.transaction(() => compact.removeReceiptContribution(db, source))(), /可核验的原始贡献记录/,
        '源批次没有与当前规范值匹配的贡献事实时，必须在清理前拒绝');
    });
  } finally {
    try { database.closeDatabase(); } catch { /* close if this database build exposes it */ }
  }
  console.log(`[V69-G8-WRITER] ${passed} passed / ${failed} failed`);
  app.exit(failed ? 1 : 0);
}).catch(error => { console.error(error && error.stack || error); app.exit(1); });
