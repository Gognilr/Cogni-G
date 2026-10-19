'use strict';

// Regression gate for the development-only historian seed. It runs in an isolated
// Electron userData directory and imports only the two seed functions (never main()).
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const SCRATCH = process.env.DEV_SEED_REVIEW_SCRATCH || 'E:/CogniG-scratch/v69-development-seed-reader-20261019';
const CHILD = process.env.DEV_SEED_REVIEW_ELECTRON_CHILD === '1';

function inside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

if (!CHILD) {
  if (process.versions.electron) throw new Error('DEV_SEED_REVIEW_NODE_PARENT_REQUIRED');
  fs.mkdirSync(SCRATCH, { recursive: true });
  const logPath = path.join(SCRATCH, `gate-${process.pid}.log`);
  const exitPath = path.join(SCRATCH, `gate-${process.pid}.exit`);
  let code = 1;
  try {
    const electron = require('electron');
    const scenarios = [
      { name: 'baseline', mutation: false, expected: 0 },
      { name: 'retired-sql-mutation', mutation: true, expected: 1 },
    ];
    const scenarioLogs = [];
    for (const scenario of scenarios) {
      const runDir = path.join(SCRATCH, `run-${scenario.name}-${process.pid}`);
      const tempDir = path.join(runDir, 'temp');
      const userData = path.join(runDir, 'userData');
      assert.ok(inside(SCRATCH, runDir) && inside(runDir, tempDir) && inside(runDir, userData), 'DEV_SEED_REVIEW_SCRATCH_SCOPE');
      fs.mkdirSync(tempDir, { recursive: true });
      fs.mkdirSync(userData, { recursive: true });
      const env = { ...process.env, DEV_SEED_REVIEW_ELECTRON_CHILD: '1', DEV_SEED_REVIEW_RUN_DIR: runDir,
        DEV_SEED_REVIEW_USER_DATA: userData, DEV_SEED_REVIEW_MUTATION: scenario.mutation ? 'retired-sql' : '', TEMP: tempDir, TMP: tempDir };
      delete env.NODE_ENV;
      delete env.ELECTRON_RUN_AS_NODE;
      const result = spawnSync(electron, ['--no-sandbox', __filename], {
        cwd: ROOT, env, encoding: 'utf8', timeout: 180000, windowsHide: true,
      });
      if (result.error) throw result.error;
      const childCode = Number.isInteger(result.status) ? result.status : 1;
      const log = `${result.stdout || ''}${result.stderr || ''}`;
      const scenarioLog = path.join(SCRATCH, `gate-${scenario.name}-${process.pid}.log`);
      fs.writeFileSync(scenarioLog, log);
      const childExit = path.join(runDir, 'child.exit');
      assert.ok(fs.existsSync(childExit), `DEV_SEED_REVIEW_${scenario.name.toUpperCase()}_CHILD_EXIT_RECEIPT_EXISTS`);
      const receiptCode = Number(fs.readFileSync(childExit, 'utf8'));
      assert.equal(receiptCode, childCode, `DEV_SEED_REVIEW_${scenario.name.toUpperCase()}_CHILD_EXIT_RECEIPT_MATCHES`);
      assert.equal(childCode, scenario.expected, `DEV_SEED_REVIEW_${scenario.name.toUpperCase()}_EXPECTED_EXIT_${scenario.expected}`);
      fs.writeFileSync(path.join(SCRATCH, `gate-${scenario.name}-${process.pid}.process.exit`), String(childCode));
      fs.writeFileSync(path.join(SCRATCH, `gate-${scenario.name}-${process.pid}.child.exit`), String(receiptCode));
      if (scenario.mutation) {
        assert.ok(log.includes('DEV_SEED_REVIEW_RETIRED_SAMPLE_SQL_ROLLBACK_CONTROL'), 'DEV_SEED_REVIEW_MUTATION_NAMED_ASSERTION_RED');
        assert.ok(/no such table: historian_samples/i.test(log), 'DEV_SEED_REVIEW_MUTATION_RETIRED_TABLE_CAUSE');
        fs.writeFileSync(path.join(SCRATCH, `gate-${scenario.name}-${process.pid}.receipt.json`), JSON.stringify({
          scenario: scenario.name, processExit: childCode, childExitReceipt: receiptCode,
          namedAssertion: 'DEV_SEED_REVIEW_RETIRED_SAMPLE_SQL_ROLLBACK_CONTROL',
          cause: 'no such table: historian_samples', validRed: true,
        }, null, 2));
        console.log('EXPECTED_RED DEV_SEED_REVIEW_RETIRED_SAMPLE_SQL_ROLLBACK_CONTROL process_exit=1 child_exit_receipt=1');
      } else {
        assert.match(log, /DEV_SEED_REVIEW passed=4 failed=0/, 'DEV_SEED_REVIEW_BASELINE_FOUR_SCENARIOS');
        fs.writeFileSync(path.join(SCRATCH, `gate-${scenario.name}-${process.pid}.receipt.json`), JSON.stringify({
          scenario: scenario.name, processExit: childCode, childExitReceipt: receiptCode,
          passingScenarios: 4, failedScenarios: 0,
        }, null, 2));
        console.log('PASS DEV_SEED_REVIEW_BASELINE process_exit=0 child_exit_receipt=0 scenarios=4');
      }
      scenarioLogs.push(log);
      fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
      assert.ok(!fs.existsSync(runDir), `DEV_SEED_REVIEW_${scenario.name.toUpperCase()}_RUN_DIR_CLEANED`);
    }
    fs.writeFileSync(logPath, scenarioLogs.join('\n--- isolated child ---\n'));
    code = 0;
  } catch (error) {
    fs.appendFileSync(logPath, `${error.stack || error}\n`);
    code = 1;
  }
  fs.writeFileSync(exitPath, String(code));
  if (fs.existsSync(logPath)) process.stdout.write(fs.readFileSync(logPath));
  console.log(`DEV_SEED_REVIEW_PARENT exit=${code} baseline=0 mutation=1 isolated_run_dirs_cleaned=true`);
  process.exit(code);
}

const { app } = require('electron');
const RUN_DIR = process.env.DEV_SEED_REVIEW_RUN_DIR;
const USER_DATA = process.env.DEV_SEED_REVIEW_USER_DATA;
const MUTATION = process.env.DEV_SEED_REVIEW_MUTATION === 'retired-sql';
if (!RUN_DIR || !USER_DATA || !inside(RUN_DIR, USER_DATA)) throw new Error('DEV_SEED_REVIEW_USER_DATA_SCOPE');
app.setPath('userData', USER_DATA);

async function run() {
  let database;
  let db;
  let passed = 0;
  const mark = name => { passed += 1; console.log(`PASS ${name}`); };
  try {
    process.env.COGNIG_RUNTIME_MODE = 'DEVELOPMENT';
    database = require(path.join(ROOT, 'dist/main/database'));
    db = database.initDatabase(path.join(USER_DATA, 'development-seed-review.db'));
    const packs = require(path.join(ROOT, 'dist/services/industry-pack-service'));
    const pack = packs.parsePackFile(fs.readFileSync(path.join(ROOT, 'resources/industry-packs/needle-coke-demo.cgpack'), 'utf8'));
    packs.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const modeService = require(path.join(ROOT, 'dist/services/runtime-mode-service'));
    modeService.switchMode('DEVELOPMENT', { name: 'development-seed-review' }, db);

    const Module = require('node:module');
    const originalLoad = Module._load;
    let mainInvocations = 0;
    Module._load = function loadWithSafeElectron(request, parent, isMain) {
      if (request === 'electron') return { app: { whenReady() { mainInvocations += 1; throw new Error('seed main must not run in this test'); } } };
      return originalLoad.call(this, request, parent, isMain);
    };
    const seedPath = path.join(ROOT, 'scripts/seed-current-development-demo.js');
    let seed;
    try { seed = require(seedPath); } finally { Module._load = originalLoad; }
    assert.equal(mainInvocations, 0, 'DEV_SEED_REVIEW_IMPORT_DOES_NOT_RUN_MAIN');
    mark('DEV_SEED_REVIEW_IMPORT_DOES_NOT_RUN_MAIN');

    const receipts = require(path.join(ROOT, 'dist/services/import-receipt-service'));
    const raw = require(path.join(ROOT, 'dist/services/historian-raw-layer'));
    const processCode = seed.PROCESS_CODE;
    const fieldCode = 'h101_outlet_temp';
    assert.ok(db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=? AND process_code=?').get(fieldCode, processCode),
      'DEV_SEED_REVIEW_NEEDLE_COKE_FIELD_EXISTS');

    if (MUTATION) {
      const ModuleForMutation = require('node:module');
      const seedPath = path.join(ROOT, 'scripts/seed-current-development-demo.js');
      const mutatedModule = new ModuleForMutation(seedPath, module);
      let source = fs.readFileSync(seedPath, 'utf8');
      const anchor = "    const derived = raw.deriveReceiptFields(db, batchId, binding, new Set(fields.map(([fieldCode]) => fieldCode)));\n    if (derived.rejected !== 0 || derived.fields.length !== fields.length) {\n      throw new Error(`演示历史规范字段推导不完整：${JSON.stringify(derived)}`);\n    }";
      assert.equal(source.split(anchor).length - 1, 1, 'DEV_SEED_REVIEW_MUTATION_ANCHOR');
      source = source.replace(anchor,
        "    for (const point of points) db.prepare('INSERT OR IGNORE INTO historian_samples (batch_id,field_code,sampled_at,value) VALUES (?,?,?,?)').run(batchId,point.field_code,point.sampled_at.slice(0,19),point.value);");
      mutatedModule.filename = seedPath;
      mutatedModule.paths = ModuleForMutation._nodeModulePaths(path.dirname(seedPath));
      mutatedModule._compile(source, seedPath);
      assert.doesNotThrow(
        () => mutatedModule.exports.seedHistorianReceipt(db, null, receipts.findReceiptBySha, receipts.recordAggregateFileLineage),
        'DEV_SEED_REVIEW_RETIRED_SAMPLE_SQL_ROLLBACK_CONTROL',
      );
      throw new Error('DEV_SEED_REVIEW_MUTATION_CONTROL_DID_NOT_FAIL');
    }

    function addImportedConflict() {
      const at = '2026-06-20T08:00:00';
      const batchId = receipts.writeImportReceipt({
        fileName: 'review-imported-control.csv', fileSha256: crypto.createHash('sha256').update('review-imported-control').digest('hex'),
        rowCount: 1, timeFrom: at, timeTo: at, status: 'imported', importedBy: 'development-seed-review',
        processCode, sourceDeclaredBy: 'development-seed-review', sourceDeclaredAt: new Date().toISOString(),
      }, db);
      db.prepare("INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,actor_name,created_at) VALUES (?,NULL,'IMPORT','review',?)")
        .run(batchId, new Date().toISOString());
      raw.writeRawColumn(db, batchId, { tag: 'REVIEW-IMPORTED-H101', columnIndex: 0 }, [{ sampledAt: at, value: 777 }]);
      const binding = { byTag: new Map([['REVIEW-IMPORTED-H101', { field_code: fieldCode, scale: 1, offset: 0 }]]), ignored: new Set() };
      db.transaction(() => raw.deriveReceiptFields(db, batchId, binding, new Set([fieldCode])))();
      return batchId;
    }

    function addOtherPackDemo() {
      const at = '2026-06-20T13:00:00';
      const inserted = db.prepare(`INSERT INTO historian_import_batches
        (file_name,file_sha256,row_count,time_from,time_to,status,imported_by,process_code,
         source_declared_by,source_declared_at,data_origin,pack_id)
        VALUES (?,?,1,?,?,'processed','review',?,?,?,'SYNTHETIC_DEMO','other-development-pack')`).run(
        'review-other-pack.csv', crypto.createHash('sha256').update('review-other-pack').digest('hex'), at, at,
        processCode, 'review', new Date().toISOString(),
      );
      const batchId = Number(inserted.lastInsertRowid);
      db.prepare("INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,actor_name,created_at) VALUES (?,NULL,'IMPORT','review',?)")
        .run(batchId, new Date().toISOString());
      raw.writeRawColumn(db, batchId, { tag: 'REVIEW-OTHER-PACK-H101', columnIndex: 0 }, [{ sampledAt: at, value: 888 }]);
      const binding = { byTag: new Map([['REVIEW-OTHER-PACK-H101', { field_code: fieldCode, scale: 1, offset: 0 }]]), ignored: new Set() };
      db.transaction(() => raw.deriveReceiptFields(db, batchId, binding, new Set([fieldCode])))();
      return batchId;
    }

    const importedId = addImportedConflict();
    const otherPackId = addOtherPackDemo();
    const writeLineage = receipts.recordAggregateFileLineage;
    const seeded = seed.seedHistorianReceipt(db, null, receipts.findReceiptBySha, writeLineage);
    const ownBatchId = seeded.batchId;
    const own = db.prepare('SELECT data_origin,pack_id,file_name,file_sha256 FROM historian_import_batches WHERE batch_id=?').get(ownBatchId);
    assert.deepEqual(own, {
      data_origin: 'SYNTHETIC_DEMO', pack_id: seed.DEMO_HISTORIAN_PACK_ID,
      file_name: 'DEMO-NC-HISTORIAN-20260620.csv', file_sha256: seeded.fileSha256,
    });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM historian_raw_blocks WHERE batch_id=?').get(ownBatchId).n, 4);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM historian_observation_contributions WHERE batch_id=?').get(ownBatchId).n, 100);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM historian_observation_sources WHERE batch_id=?').get(ownBatchId).n, 99,
      'one colliding imported canonical value wins; all other demo values are canonical sources');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM historian_observation_conflicts WHERE field_code=? AND status='OPEN'").get(fieldCode).n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='historian_samples'").get().n, 0,
      'retired projection absent from migrated database');
    const { createProcessHistorianReader } = require(path.join(ROOT, 'dist/services/authorized-historian-reader'));
    const displayReader = createProcessHistorianReader(db, { processCode, purpose: 'display' });
    const importedWinner = displayReader.readProcessWindow({ start: '2026-06-20T08:00:00', end: '2026-06-20T08:00:00', pageSize: 10 });
    assert.equal(importedWinner.points.find(point => point.fieldCode === fieldCode).value, 777);
    assert.ok(importedWinner.points.find(point => point.fieldCode === fieldCode).sources.some(source => source.receiptId === importedId));
    const otherPackPoint = displayReader.readProcessWindow({ start: '2026-06-20T13:00:00', end: '2026-06-20T13:00:00', pageSize: 10 });
    assert.equal(otherPackPoint.points.find(point => point.fieldCode === fieldCode).value, 888);
    assert.ok(otherPackPoint.points.find(point => point.fieldCode === fieldCode).sources.some(source => source.receiptId === otherPackId));
    mark('DEV_SEED_REVIEW_SYNTHETIC_ORIGIN_CANONICAL_AND_RAW_PRESERVED');

    const firstByField = seed.canonicalFirstTimestampsForDemoReceipt(db, ownBatchId);
    assert.equal(firstByField.get(fieldCode), '2026-06-20T08:10:00');
    assert.equal(firstByField.get('dc101_top_pressure'), '2026-06-20T08:00:00');
    seed.ensureDemoReceiptLineage(db, writeLineage);
    const lineage = db.prepare(`SELECT field_code,timestamp,source_file_sha256 FROM data_lineage_records
      WHERE entity_type='import_batch' AND import_batch_id=? ORDER BY field_code`).all(ownBatchId);
    assert.equal(lineage.length, 4);
    assert.equal(lineage.find(row => row.field_code === fieldCode).timestamp, '2026-06-20T08:10:00');
    assert.ok(lineage.every(row => row.source_file_sha256 === seeded.fileSha256));
    mark('DEV_SEED_REVIEW_LINEAGE_USES_CANONICAL_FIRST_FIELD_TIME');

    const before = {
      raw: db.prepare('SELECT COUNT(*) n FROM historian_raw_blocks WHERE batch_id=?').get(ownBatchId).n,
      contributions: db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions WHERE batch_id=?').get(ownBatchId).n,
      lineage: db.prepare("SELECT COUNT(*) n FROM data_lineage_records WHERE entity_type='import_batch' AND import_batch_id=?").get(ownBatchId).n,
    };
    const repeated = seed.seedHistorianReceipt(db, null, receipts.findReceiptBySha, writeLineage);
    seed.ensureDemoReceiptLineage(db, writeLineage);
    assert.equal(repeated.batchId, ownBatchId);
    assert.deepEqual({
      raw: db.prepare('SELECT COUNT(*) n FROM historian_raw_blocks WHERE batch_id=?').get(ownBatchId).n,
      contributions: db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions WHERE batch_id=?').get(ownBatchId).n,
      lineage: db.prepare("SELECT COUNT(*) n FROM data_lineage_records WHERE entity_type='import_batch' AND import_batch_id=?").get(ownBatchId).n,
    }, before);
    assert.equal(db.prepare('SELECT data_origin FROM historian_import_batches WHERE batch_id=?').get(importedId).data_origin, 'IMPORTED');
    assert.equal(db.prepare('SELECT data_origin,pack_id FROM historian_import_batches WHERE batch_id=?').get(otherPackId).data_origin, 'SYNTHETIC_DEMO');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM data_lineage_records WHERE import_batch_id IN (?,?)').get(importedId, otherPackId).n, 0,
      'ensureDemoReceiptLineage only processes this script stable demo pack');
    mark('DEV_SEED_REVIEW_RERUN_IDEMPOTENT_AND_OTHER_SOURCES_UNTOUCHED');

    console.log(`DEV_SEED_REVIEW passed=${passed} failed=0`);
    fs.writeFileSync(path.join(RUN_DIR, 'child.exit'), '0');
    app.quit();
  } catch (error) {
    fs.writeFileSync(path.join(RUN_DIR, 'child.exit'), '1');
    throw error;
  } finally {
    if (db && db.open) db.close();
    if (database) { try { database.closeDatabase(); } catch (_) {} }
  }
}

app.whenReady().then(run).catch(error => {
  console.error(error.stack || error);
  app.exit(1);
});
