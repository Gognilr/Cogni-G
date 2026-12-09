'use strict';

// Q-G8-08: the development demo reader is pack-scoped and never changes formal engine admission.
// Run through a Node parent so Electron gets isolated TEMP/TMP and userData under scratch.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const SCRATCH = process.env.G8_DEMO_READER_SCRATCH || 'E:/CogniG-scratch/v69-g8-demo-reader-scope-20261019';
const CHILD = process.env.G8_DEMO_READER_ELECTRON_CHILD === '1';

function inside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

if (!CHILD) {
  if (process.versions.electron) throw new Error('G8_DEMO_READER_NODE_PARENT_REQUIRED');
  fs.mkdirSync(SCRATCH, { recursive: true });
  const runDir = path.join(SCRATCH, `run-${process.pid}`);
  const tempDir = path.join(runDir, 'temp');
  const userData = path.join(runDir, 'userData');
  const outPath = path.join(SCRATCH, `parent-${process.pid}.out.log`);
  const errPath = path.join(SCRATCH, `parent-${process.pid}.err.log`);
  const exitPath = path.join(SCRATCH, `parent-${process.pid}.exit`);
  let code = 1;
  try {
    assert.ok(inside(SCRATCH, runDir) && inside(runDir, tempDir) && inside(runDir, userData), 'G8_DEMO_READER_SCRATCH_SCOPE');
    fs.mkdirSync(tempDir, { recursive: true });
    fs.mkdirSync(userData, { recursive: true });
    const electron = require('electron');
    const launch = mutation => {
      const env = { ...process.env, G8_DEMO_READER_ELECTRON_CHILD: '1', G8_DEMO_READER_RUN_DIR: runDir,
        G8_DEMO_READER_USER_DATA: userData, TEMP: tempDir, TMP: tempDir };
      if (mutation) env.G8_DEMO_READER_MUTATION = mutation;
      else delete env.G8_DEMO_READER_MUTATION;
      delete env.NODE_ENV;
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawnSync(electron, ['--no-sandbox', __filename], { cwd: ROOT, env, encoding: 'utf8', timeout: 300000, windowsHide: true });
      if (child.error) throw child.error;
      const childCode = Number.isInteger(child.status) ? child.status : 1;
      const suffix = mutation || 'baseline';
      fs.writeFileSync(path.join(SCRATCH, `${suffix}-${child.pid}.out.log`), child.stdout || '');
      fs.writeFileSync(path.join(SCRATCH, `${suffix}-${child.pid}.err.log`), child.stderr || '');
      const childExitPath = path.join(SCRATCH, `child-${child.pid}.exit`);
      assert.equal(Number(fs.readFileSync(childExitPath, 'utf8')), childCode, `G8_DEMO_READER_CHILD_EXIT_RECEIPT_${suffix}`);
      return { childCode, stdout: child.stdout || '', stderr: child.stderr || '', pid: child.pid };
    };
    const baseline = launch(null);
    fs.writeFileSync(outPath, baseline.stdout);
    fs.writeFileSync(errPath, baseline.stderr);
    assert.equal(baseline.childCode, 0, 'G8_DEMO_READER_BASELINE_GREEN');
    const controls = [
      ['modeguard', 'G8_DEMO_READER_PERSISTED_PRODUCTION_MODE_GUARD'],
      ['pack-filter', 'G8_DEMO_RECEIPT_CANNOT_BORROW_OTHER_PACK_SOURCE'],
      ['corrected-exclusion', 'G8_DEMO_TRAINING_STILL_EXCLUDES_CORRECTED_WINDOW'],
      ['fresh-window-exclusion', 'G8_DEMO_FRESH_CONFIRMED_WINDOW_REQUIRES_CURRENT_KEY_SOURCE'],
    ];
    for (const [mutation, namedRed] of controls) {
      const negative = launch(mutation);
      const log = `${negative.stdout}\n${negative.stderr}`;
      fs.writeFileSync(path.join(SCRATCH, `${mutation}-${negative.pid}.expected-red.log`), log);
      assert.equal(negative.childCode, 1, `G8_DEMO_READER_${mutation.toUpperCase()}_EXPECTED_EXIT_1`);
      assert.ok(log.includes(namedRed), `G8_DEMO_READER_${mutation.toUpperCase()}_NAMED_RED_${namedRed}`);
      console.log(`EXPECTED_RED ${namedRed} child_exit=1`);
    }
    code = 0;
  } catch (error) {
    fs.appendFileSync(errPath, `${error.stack || error}\n`);
    code = 1;
  } finally {
    if (inside(SCRATCH, runDir)) fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    fs.writeFileSync(exitPath, String(code));
  }
  if (fs.existsSync(outPath)) process.stdout.write(fs.readFileSync(outPath));
  if (fs.existsSync(errPath)) process.stderr.write(fs.readFileSync(errPath));
  console.log(`G8_DEMO_READER_PARENT child_exit=${code} run_dir_cleaned=${!fs.existsSync(runDir)}`);
  process.exit(code);
}

const { app } = require('electron');
const USER_DATA = process.env.G8_DEMO_READER_USER_DATA;
if (!USER_DATA || !inside(process.env.G8_DEMO_READER_RUN_DIR, USER_DATA)) throw new Error('G8_DEMO_READER_USER_DATA_SCOPE');
app.setPath('userData', USER_DATA);

// Negative controls compile mutated copies of emitted modules in memory. Neither dist nor source is modified.
const mutation = process.env.G8_DEMO_READER_MUTATION;
if (mutation) {
  const Module = require('node:module');
  const originalCompile = Module.prototype._compile;
  Module.prototype._compile = function compileWithDemoMutation(source, filename) {
    const normalized = path.resolve(filename).toLowerCase();
    let mutated = source;
    if ((mutation === 'modeguard' || mutation === 'pack-filter') && normalized.endsWith(`${path.sep}authorized-historian-reader.js`)) {
      if (mutation === 'modeguard') {
        const anchor = "    (0, runtime_mode_read_policy_1.assertDemoSeedAllowed)('historian:demo-read', db);";
        assert.equal(mutated.split(anchor).length - 1, 1, 'G8_DEMO_MUTATION_MODEGUARD_ANCHOR');
        mutated = mutated.replace(anchor, '  // negative control: persisted mode guard removed');
      } else {
        const sqlAnchor = "WHERE process_code=? AND pack_id=? AND data_origin IN ('SYNTHETIC_DEMO','V65_SYNTHETIC_DEMO')\n    ORDER BY batch_id";
        const argsAnchor = ').all(processCode, packId)';
        assert.equal(mutated.split(sqlAnchor).length - 1, 1, 'G8_DEMO_MUTATION_PACK_SQL_ANCHOR');
        assert.equal(mutated.split(argsAnchor).length - 1, 1, 'G8_DEMO_MUTATION_PACK_ARGS_ANCHOR');
        mutated = mutated.replace(sqlAnchor, 'WHERE process_code=?\n    ORDER BY batch_id').replace(argsAnchor, ').all(processCode)');
      }
    } else if (mutation === 'corrected-exclusion' && normalized.endsWith(`${path.sep}historian-field-read-service.js`)) {
      const anchor = "new Set(['training', 'grouping', 'demo_training'])";
      assert.equal(mutated.split(anchor).length - 1, 1, 'G8_DEMO_MUTATION_CORRECTION_ANCHOR');
      mutated = mutated.replace(anchor, "new Set(['training', 'grouping'])");
    } else if (mutation === 'fresh-window-exclusion' && normalized.endsWith(`${path.sep}historian-field-read-compact-adapter.js`)) {
      const anchor = " || filter.purpose === 'demo_training'";
      assert.equal(mutated.split(anchor).length - 1, 1, 'G8_DEMO_MUTATION_FRESH_WINDOW_ANCHOR');
      mutated = mutated.replace(anchor, '');
    }
    if (((mutation === 'modeguard' || mutation === 'pack-filter') && normalized.endsWith(`${path.sep}authorized-historian-reader.js`)) ||
        (mutation === 'corrected-exclusion' && normalized.endsWith(`${path.sep}historian-field-read-service.js`)) ||
        (mutation === 'fresh-window-exclusion' && normalized.endsWith(`${path.sep}historian-field-read-compact-adapter.js`))) {
      if (mutated === source) throw new Error(`G8_DEMO_MUTATION_NOT_APPLIED:${mutation}`);
    }
    return originalCompile.call(this, mutated, filename);
  };
}

function runGate() {
  const dbPath = path.join(USER_DATA, `demo-reader-${process.env.G8_DEMO_READER_MUTATION || 'baseline'}.db`);
  const { initDatabase } = require(path.join(ROOT, 'dist/main/database'));
  const db = initDatabase(dbPath);
  const packService = require(path.join(ROOT, 'dist/services/industry-pack-service'));
  const pack = packService.parsePackFile(fs.readFileSync(path.join(ROOT, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
  packService.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
  const receiptService = require(path.join(ROOT, 'dist/services/import-receipt-service'));
  const raw = require(path.join(ROOT, 'dist/services/historian-raw-layer'));
  const modeService = require(path.join(ROOT, 'dist/services/runtime-mode-service'));
  const processCode = 'fcc';
  const fieldCode = 'fcc_cat_to_oil';
  const sampledAt = '2026-10-19T10:00:00';
  const sampledAtPlusOne = '2026-10-19T10:00:01';
  const sampledAtPlusTwo = '2026-10-19T10:00:02';
  const batches = {};
  let column = 0;
  function makeReceipt(name, packId, dataOrigin, value, at) {
    const batchId = receiptService.writeImportReceipt({
      fileName: `${name}.csv`, fileSha256: crypto.createHash('sha256').update(name).digest('hex'),
      rowCount: 1, timeFrom: at, timeTo: at, status: 'imported', importedBy: 'G8 demo reader scope gate',
      processCode, sourceDeclaredBy: 'scope gate', sourceDeclaredAt: new Date().toISOString(), dataOrigin,
    }, db);
    db.prepare('UPDATE historian_import_batches SET pack_id=?,data_origin=? WHERE batch_id=?').run(packId, dataOrigin, batchId);
    raw.writeRawColumn(db, batchId, { tag: `${name}-CAT`, columnIndex: ++column }, [{ sampledAt: at, value }]);
    const binding = { byTag: new Map([[`${name}-CAT`.toUpperCase(), { field_code: fieldCode, scale: 1, offset: 0 }]]), ignored: new Set() };
    db.transaction(() => raw.deriveReceiptFields(db, batchId, binding, new Set([fieldCode])))();
    if (!db.prepare('SELECT 1 FROM historian_receipt_bindings WHERE batch_id=?').get(batchId)) {
      db.prepare("INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at) VALUES (?,NULL,'IMPORT',?)").run(batchId, new Date().toISOString());
    }
    return batchId;
  }

  // Pack B is created first so its conflicting candidate is the canonical winner.
  // A reader constrained to pack A must fail closed rather than borrow B's winner.
  batches.packBWinner = makeReceipt('demo-pack-b-winner', 'demo-pack-b', 'SYNTHETIC_DEMO', 8.25, sampledAt);
  batches.packAConflict = makeReceipt('demo-pack-a-conflict', 'demo-pack-a', 'SYNTHETIC_DEMO', 6.5, sampledAt);
  batches.packAPlain = makeReceipt('demo-pack-a-plain', 'demo-pack-a', 'SYNTHETIC_DEMO', 4.25, sampledAtPlusOne);
  batches.unknown = makeReceipt('demo-unknown-origin', 'demo-pack-a', 'UNREGISTERED_ORIGIN', 3.5, sampledAtPlusTwo);

  const { createDemoHistorianReader } = require(path.join(ROOT, 'dist/services/authorized-historian-reader'));
  const { isEngineAdmittedOrigin } = require(path.join(ROOT, 'dist/services/ml-engine-contract'));
  const mark = name => console.log(`PASS ${name}`);

  const readerA = createDemoHistorianReader(db, { processCode, packId: 'demo-pack-a', purpose: 'receipt' });
  const receiptOnly = readerA.readProcessWindow({ start: sampledAt, end: sampledAtPlusTwo, pageSize: 20 });
  assert.ok(receiptOnly.points.every(point => point.sources.every(source => source.receiptId !== batches.packBWinner)),
    'G8_DEMO_RECEIPT_CANNOT_BORROW_OTHER_PACK_SOURCE');
  assert.ok(receiptOnly.points.every(point => point.value !== 8.25), 'G8_DEMO_RECEIPT_CANNOT_BORROW_OTHER_PACK_WINNER');
  assert.ok(!readerA.allowedBatchIds.includes(batches.unknown),
    'G8_DEMO_READER_EXCLUDES_UNREGISTERED_ORIGIN_BEFORE_READ');
  mark('G8_DEMO_RECEIPT_PACK_SCOPE_AND_UNKNOWN_ORIGIN');

  const readerB = createDemoHistorianReader(db, { processCode, packId: 'demo-pack-b', purpose: 'training' });
  const packB = readerB.readProcessWindow({ start: sampledAt, end: sampledAt, pageSize: 20 });
  assert.equal(packB.points.length, 1, 'pack B reader can read its own synthetic canonical source');
  assert.deepEqual(packB.points[0].sources.map(source => source.receiptId), [batches.packBWinner]);
  mark('G8_DEMO_TRAINING_EXACT_PACK_SOURCE');

  const correctedWindow = Number(db.prepare(`INSERT INTO steady_state_windows
    (batch_id,win_start,win_end,stats_json,status,process_code,data_origin)
    VALUES (?, ?, ?, '{}','confirmed',?,'SYNTHETIC_DEMO')`).run(batches.packAPlain, sampledAtPlusOne, sampledAtPlusOne, processCode).lastInsertRowid);
  const jobId = `g8-demo-corrected-${process.pid}`;
  db.prepare(`INSERT INTO historian_rebind_jobs(job_id,profile_id,profile_version,from_revision,to_revision,reason,status,created_at)
    VALUES (?, 'demo-profile',1,1,2,'CHANGE','DONE',?)`).run(jobId, new Date().toISOString());
  db.prepare(`INSERT INTO historian_corrected_windows(window_id,batch_id,job_id,corrected_at) VALUES (?,?,?,?)`)
    .run(correctedWindow, batches.packAPlain, jobId, new Date().toISOString());
  const correctedReceipt = readerA.readReceiptContribution({ batchId: batches.packAPlain, start: sampledAtPlusOne, end: sampledAtPlusOne, pageSize: 20 });
  assert.equal(correctedReceipt.points.length, 1, 'demo_receipt remains available to inspect original receipt facts');
  const correctedTraining = createDemoHistorianReader(db, { processCode, packId: 'demo-pack-a', purpose: 'training' })
    .readProcessWindow({ start: sampledAtPlusOne, end: sampledAtPlusOne, pageSize: 20 });
  assert.ok(!correctedTraining.points.some(point => point.fieldCode === fieldCode && point.value === 4.25),
    'G8_DEMO_TRAINING_STILL_EXCLUDES_CORRECTED_WINDOW');
  assert.ok(correctedTraining.counts.excludedCorrectedWindow > 0, 'G8_DEMO_TRAINING_CORRECTION_COUNT');
  mark('G8_DEMO_RECEIPT_ORIGINAL_AND_TRAINING_CORRECTION_EXCLUSION');

  const freshWindow = Number(db.prepare(`INSERT INTO steady_state_windows
    (batch_id,win_start,win_end,stats_json,status,process_code,data_origin)
    VALUES (?, ?, ?, '{}','confirmed',?,'SYNTHETIC_DEMO')`).run(batches.packAPlain, sampledAtPlusOne, sampledAtPlusOne, processCode).lastInsertRowid);
  assert.ok(freshWindow > correctedWindow, 'fixture fresh confirmed window must be newer than the corrected window');
  const restoredTraining = createDemoHistorianReader(db, { processCode, packId: 'demo-pack-a', purpose: 'training' })
    .readProcessWindow({ start: sampledAtPlusOne, end: sampledAtPlusOne, pageSize: 20 });
  assert.ok(restoredTraining.points.some(point => point.fieldCode === fieldCode && point.value === 4.25),
    'G8_DEMO_FRESH_CONFIRMED_WINDOW_REQUIRES_CURRENT_KEY_SOURCE');
  mark('G8_DEMO_FRESH_CONFIRMED_WINDOW_RESTORES_BACKED_CURRENT_KEY');

  assert.equal(isEngineAdmittedOrigin('SYNTHETIC_DEMO'), false, 'G8_SYNTHETIC_REMAINS_FORMALLY_ENGINE_INELIGIBLE');
  assert.equal(isEngineAdmittedOrigin('V65_SYNTHETIC_DEMO'), false, 'G8_V65_SYNTHETIC_REMAINS_FORMALLY_ENGINE_INELIGIBLE');
  mark('G8_SYNTHETIC_ORIGINS_REMAIN_ENGINE_INELIGIBLE');

  modeService.switchMode('PRODUCTION', { name: 'demo-reader-scope-gate' }, db);
  assert.throws(() => createDemoHistorianReader(db, { processCode, packId: 'demo-pack-a', purpose: 'receipt' }),
    error => /PRODUCTION|RUNTIME_MODE|演示|demo/i.test(String(error && (error.errorCode || error.message))),
    'G8_DEMO_READER_PERSISTED_PRODUCTION_MODE_GUARD');
  mark('G8_DEMO_READER_PERSISTED_PRODUCTION_MODE_GUARD');
  db.close();
}

app.whenReady().then(() => {
  const exitPath = path.join(SCRATCH, `child-${process.pid}.exit`);
  fs.mkdirSync(SCRATCH, { recursive: true });
  try {
    runGate();
    fs.writeFileSync(exitPath, '0');
    app.quit();
  } catch (error) {
    console.error(error.stack || error);
    fs.writeFileSync(exitPath, '1');
    app.exit(1);
  }
});
