'use strict';

/** G8 product-service source-distribution and storage gate on the real v119 FCC schema. */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = process.env.COGNIG_REPO_ROOT || path.resolve(__dirname, '..');
const SCRATCH = process.env.G8_SOURCE_SCALE_SCRATCH || 'E:/CogniG-scratch/v69-g8-source-scale-20261018';
const IS_ELECTRON_CHILD = process.env.G8_SOURCE_SCALE_ELECTRON_CHILD === '1';
const RUN_DIR = process.env.G8_SOURCE_SCALE_RUN_DIR || null;
const USER_DATA = process.env.G8_SOURCE_SCALE_USER_DATA || path.join(SCRATCH, `userdata-${process.pid}`);
const LOG = path.join(SCRATCH, `gate-${process.pid}.log`);
const RECEIPT_JSON = path.join(SCRATCH, 'source-scale-receipt.json');
const EXIT_FILE = path.join(SCRATCH, `gate-${process.pid}.exit`);

function isInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
function samePath(left, right) {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
}

if (!IS_ELECTRON_CHILD) {
  if (process.versions.electron) throw new Error('G8_SOURCE_SCALE_NODE_PARENT_REQUIRED');
  fs.mkdirSync(SCRATCH, { recursive: true });
  const runDir = path.join(SCRATCH, `run-${process.pid}`);
  const tempDir = path.join(runDir, 'temp');
  const userDataDir = path.join(runDir, 'userData');
  const stdoutPath = path.join(SCRATCH, `launcher-${process.pid}.out.log`);
  const stderrPath = path.join(SCRATCH, `launcher-${process.pid}.err.log`);
  const launcherExitPath = path.join(SCRATCH, `launcher-${process.pid}.exit`);
  const launcherReceiptPath = path.join(SCRATCH, `launcher-${process.pid}.json`);
  let exitCode = 1;
  let childPid = null;
  let tempPathsVerified = false;
  try {
    if (!isInside(SCRATCH, runDir) || !isInside(runDir, tempDir) || !isInside(runDir, userDataDir)) {
      throw new Error('G8_SOURCE_SCALE_SCRATCH_PATH_INVALID');
    }
    fs.mkdirSync(tempDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    const childEnv = { ...process.env,
      G8_SOURCE_SCALE_SCRATCH: SCRATCH,
      G8_SOURCE_SCALE_RUN_DIR: runDir,
      G8_SOURCE_SCALE_USER_DATA: userDataDir,
      G8_SOURCE_SCALE_ELECTRON_CHILD: '1',
      TEMP: tempDir,
      TMP: tempDir,
    };
    delete childEnv.NODE_ENV;
    delete childEnv.ELECTRON_RUN_AS_NODE;
    const electronBinary = require('electron');
    const stdoutFd = fs.openSync(stdoutPath, 'w');
    const stderrFd = fs.openSync(stderrPath, 'w');
    let child;
    try {
      child = spawnSync(electronBinary, ['--no-sandbox', path.resolve(__filename)], {
        cwd: ROOT,
        env: childEnv,
        stdio: ['ignore', stdoutFd, stderrFd],
        windowsHide: true,
      });
    } finally {
      fs.closeSync(stdoutFd);
      fs.closeSync(stderrFd);
    }
    if (child.error) throw child.error;
    childPid = child.pid;
    const childExit = Number.isInteger(child.status) ? child.status : 1;
    const childExitFile = path.join(SCRATCH, `gate-${child.pid}.exit`);
    if (!fs.existsSync(childExitFile) || Number(fs.readFileSync(childExitFile, 'utf8')) !== childExit) {
      throw new Error(`G8_SOURCE_SCALE_CHILD_EXIT_RECEIPT_MISMATCH:${childExit}`);
    }
    const childReceipt = JSON.parse(fs.readFileSync(RECEIPT_JSON, 'utf8'));
    if (!isInside(SCRATCH, runDir) || !isInside(runDir, tempDir) || !isInside(runDir, userDataDir) ||
        !childReceipt.runtime || !samePath(childReceipt.runtime.runDir, runDir) ||
        !samePath(childReceipt.runtime.temp, tempDir) || !samePath(childReceipt.runtime.tmp, tempDir) ||
        !samePath(childReceipt.runtime.userData, userDataDir)) {
      throw new Error('G8_SOURCE_SCALE_CHILD_TEMP_PATH_ESCAPED_RUN_DIR');
    }
    tempPathsVerified = true;
    exitCode = childExit;
  } catch (error) {
    fs.appendFileSync(stderrPath, `${error && error.stack || error}\n`);
    exitCode = 1;
  } finally {
    try {
      if (isInside(SCRATCH, runDir)) fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
      if (fs.existsSync(runDir)) throw new Error('G8_SOURCE_SCALE_RUN_DIR_NOT_CLEANED');
    } catch (error) {
      fs.appendFileSync(stderrPath, `SCRATCH_CLEANUP_ERROR ${error && error.stack || error}\n`);
      exitCode = 1;
    }
    fs.writeFileSync(launcherReceiptPath, JSON.stringify({ childPid, runDir, tempDir, userDataDir,
      tempPathsVerified, runDirCleaned: !fs.existsSync(runDir), exitCode }, null, 2));
    fs.writeFileSync(launcherExitPath, String(exitCode));
  }
  try {
    if (fs.existsSync(stdoutPath)) fs.writeSync(1, fs.readFileSync(stdoutPath));
    if (fs.existsSync(stderrPath)) fs.writeSync(2, fs.readFileSync(stderrPath));
  } catch (error) {
    fs.appendFileSync(stderrPath, `LAUNCHER_OUTPUT_FORWARD_ERROR ${error && error.stack || error}\n`);
    exitCode = 1;
    fs.writeFileSync(launcherExitPath, String(exitCode));
  }
  console.log(`G8_SOURCE_SCALE_PARENT child_exit=${exitCode} run_dir_cleaned=${!fs.existsSync(runDir)}`);
  process.exit(exitCode);
}

const { app } = require('electron');
app.setPath('userData', USER_DATA);
const UNIQUE_POINTS = Number(process.env.G8_SOURCE_SCALE_POINTS || 1_000_000);
const HALF_POINTS = Math.floor(UNIQUE_POINTS / 2);
const SECOND_HALF_POINTS = UNIQUE_POINTS - HALF_POINTS;
const PAGE_SIZE = 2_000;
const BASE_SECOND = Date.UTC(2026, 0, 1, 0, 0, 0) / 1000;
const START = '2026-01-01T00:00:00';
const HOUR_END = '2026-01-01T00:59:59';
const PROCESS_CODE = 'fcc';
const FIELD_CODES = ['fcc_cat_to_oil', 'fcc_stab_pressure', 'fcc_feed_preheat_temp'];

let passed = 0;
let failed = 0;
let db;
let database;
let receipt = { suite: 'G8 product-service source distribution', points: UNIQUE_POINTS };
function log(message) {
  const line = `${message}\n`;
  fs.appendFileSync(LOG, line);
  console.log(message);
}
function scenario(name, action) {
  try {
    const result = action();
    passed += 1;
    log(`PASS ${name}`);
    return result;
  } catch (error) {
    failed += 1;
    log(`FAIL ${name}: ${error && error.stack || error}`);
    return undefined;
  }
}
function wallSecond(second) {
  return new Date(second * 1000).toISOString().slice(0, 19);
}
function valueAt(index) {
  return 50 + (index % 100_000) / 1000 + index * 1e-9;
}
function makeRowsRange(startIndex, count, valueOffset = 0) {
  return (function* () {
    const endIndex = startIndex + count;
    for (let index = startIndex; index < endIndex; index += 1) {
      const field = FIELD_CODES[index % FIELD_CODES.length];
      const second = BASE_SECOND + Math.floor(index / FIELD_CODES.length);
      yield { fieldCode: field, sampledAt: wallSecond(second), value: valueAt(index) + valueOffset };
    }
  })();
}
function pointKeyForIndex(index) {
  return { fieldCode: FIELD_CODES[index % FIELD_CODES.length], sampledAt: wallSecond(BASE_SECOND + Math.floor(index / FIELD_CODES.length)) };
}
function makeReceipt(receiptService, name, rowCount, timeFrom, timeTo) {
  const now = new Date().toISOString();
  const batchId = receiptService.writeImportReceipt({
    fileName: `${name}.csv`,
    fileSha256: crypto.createHash('sha256').update(`G8:${name}:${UNIQUE_POINTS}`).digest('hex'),
    rowCount,
    timeFrom,
    timeTo,
    status: 'imported',
    importedBy: 'G8来源分布规模门',
    processCode: PROCESS_CODE,
    sourceDeclaredBy: 'G8来源分布规模门',
    sourceDeclaredAt: now,
    dataOrigin: 'IMPORTED',
  }, db);
  db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at)
    VALUES (?,NULL,'IMPORT',?)`).run(batchId, now);
  return batchId;
}
function scanReader(readPage, { start, end, batchId, pageSize = PAGE_SIZE }) {
  let cursor;
  let points = 0;
  let first = null;
  let last = null;
  let sourcedPoints = 0;
  let conflicts = 0;
  const begun = performance.now();
  do {
    const request = { start, end, pageSize, ...(cursor ? { cursor } : {}) };
    const page = batchId === undefined
      ? readPage.process(request)
      : readPage.receipt({ ...request, batchId });
    for (const point of page.points) {
      points += 1;
      sourcedPoints += point.sources.length;
      conflicts += point.openConflicts.length;
      if (first === null) first = `${point.fieldCode}@${point.sampledAt}`;
      last = `${point.fieldCode}@${point.sampledAt}`;
    }
    if (page.hasMore && (!page.nextCursor || page.nextCursor === cursor)) throw new Error('G8_SOURCE_SCALE_CURSOR_STALLED');
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return { elapsedMs: Number((performance.now() - begun).toFixed(2)), points, sourcedPoints, conflicts, first, last };
}
function cacheCold() {
  db.pragma('shrink_memory');
}

fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(LOG, 'START\n');
app.whenReady().then(async () => {
  fs.mkdirSync(USER_DATA, { recursive: true });
  try {
    assert.ok(RUN_DIR && isInside(SCRATCH, RUN_DIR), 'G8_SOURCE_SCALE_RUN_DIR_MUST_BE_UNDER_SCRATCH');
    assert.ok(isInside(RUN_DIR, USER_DATA), 'G8_SOURCE_SCALE_USER_DATA_MUST_BE_UNDER_RUN_DIR');
    assert.ok(process.env.TEMP && isInside(RUN_DIR, process.env.TEMP), 'G8_SOURCE_SCALE_TEMP_MUST_BE_UNDER_RUN_DIR');
    assert.ok(process.env.TMP && isInside(RUN_DIR, process.env.TMP), 'G8_SOURCE_SCALE_TMP_MUST_BE_UNDER_RUN_DIR');
    receipt.runtime = { runDir: RUN_DIR, userData: USER_DATA, temp: process.env.TEMP, tmp: process.env.TMP };
    process.env.COGNIG_RUNTIME_MODE = 'PRODUCTION';
    database = require(path.join(ROOT, 'dist/main/database'));
    db = database.initDatabase(path.join(USER_DATA, 'source-scale.db'));

    const packService = require(path.join(ROOT, 'dist/services/industry-pack-service'));
    const pack = packService.parsePackFile(fs.readFileSync(path.join(ROOT, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packService.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    scenario('G8_SOURCE_SCALE_USES_MIGRATED_V119_FCC_DATABASE', () => {
      const latestMigration = require(path.join(ROOT, 'dist/main/db-migrations')).LATEST_MIGRATION_VERSION;
      assert.equal(db.pragma('user_version', { simple: true }), latestMigration);
      assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_samples'").get(), undefined);
      for (const code of FIELD_CODES) assert.ok(db.prepare('SELECT 1 FROM field_dictionary WHERE field_code=? AND process_code=?').get(code, PROCESS_CODE), `${code} must be an actual FCC field`);
    });

    const receiptService = require(path.join(ROOT, 'dist/services/import-receipt-service'));
    const writer = require(path.join(ROOT, 'dist/services/historian-compact-observation-writer'));
    assert.equal(UNIQUE_POINTS, 1_000_000, 'G8 three-distribution source scale gate requires exactly one million unique keys');
    const endSecond = BASE_SECOND + Math.floor((UNIQUE_POINTS - 1) / FIELD_CODES.length);
    const halfEndSecond = BASE_SECOND + Math.floor((HALF_POINTS - 1) / FIELD_CODES.length);
    const secondHalfStartSecond = BASE_SECOND + Math.floor(HALF_POINTS / FIELD_CODES.length);
    const receiptA1 = makeReceipt(receiptService, 'g8-source-scale-one-source-first-half', HALF_POINTS, START, wallSecond(halfEndSecond));
    const receiptA2 = makeReceipt(receiptService, 'g8-source-scale-one-source-second-half', SECOND_HALF_POINTS, wallSecond(secondHalfStartSecond), wallSecond(endSecond));
    const receiptB1 = makeReceipt(receiptService, 'g8-source-scale-same-value-first-half', HALF_POINTS, START, wallSecond(halfEndSecond));
    const receiptB2 = makeReceipt(receiptService, 'g8-source-scale-same-value-second-half', SECOND_HALF_POINTS, wallSecond(secondHalfStartSecond), wallSecond(endSecond));
    const receiptC = makeReceipt(receiptService, 'g8-source-scale-conflicting-value-all-keys', UNIQUE_POINTS, START, wallSecond(endSecond));
    receipt.receipts = { primaryFirstHalf: receiptA1, primarySecondHalf: receiptA2, equalFirstHalf: receiptB1, equalSecondHalf: receiptB2, conflicting: receiptC };
    const ingestMs = {};
    const ingestA1Start = performance.now();
    const resultA1 = db.transaction(() => writer.ingestObservations(db, receiptA1, makeRowsRange(0, HALF_POINTS)))();
    ingestMs.oneSourceFirstHalf = Number((performance.now() - ingestA1Start).toFixed(2));
    const ingestA2Start = performance.now();
    const resultA2 = db.transaction(() => writer.ingestObservations(db, receiptA2, makeRowsRange(HALF_POINTS, SECOND_HALF_POINTS)))();
    ingestMs.oneSourceSecondHalf = Number((performance.now() - ingestA2Start).toFixed(2));
    const phaseSnapshots = [];
    const snapshotStorage = label => {
      db.pragma('wal_checkpoint(TRUNCATE)');
      const vacuumStart = performance.now();
      db.exec('VACUUM');
      const vacuumMs = Number((performance.now() - vacuumStart).toFixed(2));
      const bytes = fs.statSync(path.join(USER_DATA, 'source-scale.db')).size;
      const dbstat = db.prepare('SELECT name,SUM(pgsize) AS bytes FROM dbstat GROUP BY name ORDER BY bytes DESC').all();
      const pointCount = db.prepare('SELECT COUNT(*) AS n FROM historian_observations').get().n;
      const sourceCount = db.prepare('SELECT COUNT(*) AS n FROM historian_observation_sources').get().n;
      const candidateCount = db.prepare('SELECT COUNT(*) AS n FROM historian_observation_contributions').get().n;
      const openConflictCount = db.prepare("SELECT COUNT(*) AS n FROM historian_observation_conflicts WHERE status='OPEN'").get().n;
      const phase = { label, uniqueCanonicalPoints: pointCount, sourceRows: sourceCount, contributionRows: candidateCount,
        openConflicts: openConflictCount, postVacuumBytes: bytes, bytesPerUniqueKey: bytes / UNIQUE_POINTS, vacuumMs, dbstat };
      phaseSnapshots.push(phase);
      return phase;
    };
    const oneSource = snapshotStorage('one-source');
    scenario('G8_SOURCE_SCALE_ONE_SOURCE_DISTRIBUTION_IS_ONE_MILLION_UNIQUE_KEYS', () => {
      assert.equal(resultA1.created + resultA2.created, UNIQUE_POINTS);
      assert.equal(oneSource.uniqueCanonicalPoints, UNIQUE_POINTS);
      assert.equal(oneSource.sourceRows, UNIQUE_POINTS);
      assert.equal(oneSource.contributionRows, UNIQUE_POINTS);
      assert.equal(oneSource.openConflicts, 0);
    });

    const ingestB1Start = performance.now();
    const resultB1 = db.transaction(() => writer.ingestObservations(db, receiptB1, makeRowsRange(0, HALF_POINTS)))();
    ingestMs.twoSameValueFirstHalf = Number((performance.now() - ingestB1Start).toFixed(2));
    const ingestB2Start = performance.now();
    const resultB2 = db.transaction(() => writer.ingestObservations(db, receiptB2, makeRowsRange(HALF_POINTS, SECOND_HALF_POINTS)))();
    ingestMs.twoSameValueSecondHalf = Number((performance.now() - ingestB2Start).toFixed(2));
    const twoSameValue = snapshotStorage('two-same-value-sources');
    scenario('G8_SOURCE_SCALE_TWO_EQUAL_SOURCES_COVER_ALL_MILLION_KEYS', () => {
      assert.equal(resultB1.reused + resultB2.reused, UNIQUE_POINTS);
      assert.equal(resultB1.sourcesAdded + resultB2.sourcesAdded, UNIQUE_POINTS);
      assert.equal(twoSameValue.uniqueCanonicalPoints, UNIQUE_POINTS);
      assert.equal(twoSameValue.sourceRows, 2 * UNIQUE_POINTS);
      assert.equal(twoSameValue.contributionRows, 2 * UNIQUE_POINTS);
      assert.equal(twoSameValue.openConflicts, 0);
    });

    const ingestCStart = performance.now();
    const resultC = db.transaction(() => writer.ingestObservations(db, receiptC, makeRowsRange(0, UNIQUE_POINTS, 1)))();
    ingestMs.thirdConflictingSource = Number((performance.now() - ingestCStart).toFixed(2));
    const threeSourceConflict = snapshotStorage('third-conflicting-candidate-all-keys');
    const stats = {
      uniquePoints: UNIQUE_POINTS,
      ingestMs,
      ingestResults: { oneSourceFirstHalf: resultA1, oneSourceSecondHalf: resultA2,
        equalFirstHalf: resultB1, equalSecondHalf: resultB2, conflictingAllKeys: resultC },
      phaseSnapshots,
    };
    receipt.stats = stats;
    scenario('G8_SOURCE_SCALE_THIRD_DIFFERENT_CANDIDATE_CONFLICTS_ALL_MILLION_KEYS', () => {
      assert.equal(resultC.conflicts, UNIQUE_POINTS);
      assert.equal(threeSourceConflict.uniqueCanonicalPoints, UNIQUE_POINTS);
      assert.equal(threeSourceConflict.sourceRows, 2 * UNIQUE_POINTS, 'third differing candidate is not a canonical source');
      assert.equal(threeSourceConflict.contributionRows, 3 * UNIQUE_POINTS);
      assert.equal(threeSourceConflict.openConflicts, UNIQUE_POINTS);
    });

    const idFor = (index) => {
      const key = pointKeyForIndex(index);
      const field = db.prepare('SELECT field_id FROM historian_field_keys WHERE field_code=?').get(key.fieldCode);
      const second = Math.floor(Date.parse(`${key.sampledAt}Z`) / 1000);
      return { ...key, fieldId: field.field_id, second };
    };
    const keyOne = idFor(0);
    const keyTwo = idFor(HALF_POINTS);
    const keyConflict = idFor(2);
    const sourceSet = key => db.prepare(`SELECT batch_id FROM historian_observation_sources
      WHERE field_id=? AND sampled_second=? ORDER BY batch_id`).all(key.fieldId, key.second).map(row => row.batch_id);
    const conflictRow = db.prepare(`SELECT field_code,sampled_at,existing_batch,incoming_batch,existing_value,incoming_value,status
      FROM historian_observation_conflicts WHERE field_code=? AND sampled_at=? AND status='OPEN'`).get(keyConflict.fieldCode, keyConflict.sampledAt);
    scenario('G8_SOURCE_SCALE_PRESERVES_TWO_SOURCES_AND_FULL_OPEN_CONFLICT_FACTS', () => {
      assert.deepEqual(sourceSet(keyOne), [receiptA1, receiptB1]);
      assert.deepEqual(sourceSet(keyTwo), [receiptA2, receiptB2]);
      assert.deepEqual(sourceSet(keyConflict), [receiptA1, receiptB1]);
      assert.ok(conflictRow);
      assert.equal(conflictRow.existing_batch, receiptA1);
      assert.equal(conflictRow.incoming_batch, receiptC);
      assert.equal(conflictRow.existing_value, valueAt(2));
      assert.equal(conflictRow.incoming_value, valueAt(2) + 1);
      assert.equal(conflictRow.status, 'OPEN');
    });

    const { createProcessHistorianReader } = require(path.join(ROOT, 'dist/services/authorized-historian-reader'));
    const reader = createProcessHistorianReader(db, { processCode: PROCESS_CODE, purpose: 'task' });
    const readPage = {
      process: options => reader.readProcessWindow(options),
      receipt: options => reader.readReceiptContribution(options),
    };
    const cacheAndMeasure = action => {
      cacheCold();
      const cold = action();
      const warm = action();
      return { sqliteCacheColdMs: cold.elapsedMs, warmMs: warm.elapsedMs, coldResult: cold, warmResult: warm };
    };
    const receiptRead = cacheAndMeasure(() => scanReader(readPage, {
      start: START, end: HOUR_END, batchId: receiptA1, pageSize: PAGE_SIZE,
    }));
    const sameValueReceiptRead = cacheAndMeasure(() => scanReader(readPage, {
      start: START, end: HOUR_END, batchId: receiptB1, pageSize: PAGE_SIZE,
    }));
    const timeRangeRead = cacheAndMeasure(() => scanReader(readPage, {
      start: START, end: HOUR_END, pageSize: PAGE_SIZE,
    }));
    receipt.reads = { byPrimaryReceipt: receiptRead, bySameValueReceipt: sameValueReceiptRead, byTimeRange: timeRangeRead };
    scenario('G8_SOURCE_SCALE_READER_COLD_WARM_RECEIPT_AND_TIME_RANGE', () => {
      assert.equal(receiptRead.coldResult.points, 10_800);
      assert.equal(receiptRead.warmResult.points, 10_800);
      assert.equal(sameValueReceiptRead.coldResult.points, 10_800);
      assert.equal(sameValueReceiptRead.warmResult.points, 10_800);
      assert.equal(timeRangeRead.coldResult.points, 10_800);
      assert.equal(timeRangeRead.warmResult.points, 10_800);
      assert.equal(receiptRead.coldResult.conflicts, 10_800);
      assert.equal(sameValueReceiptRead.coldResult.sourcedPoints, 10_800 * 2);
    });

    const taskId = 'g8-source-scale-task-batch';
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,created_at,updated_at)
      VALUES(?,?,'process',?, ?, ?, 'confirmed','A',?,?)`)
      .run(taskId, PROCESS_CODE, 'G8-SS-1', START, HOUR_END, now, now);
    db.prepare(`INSERT INTO batch_process_windows
      (id,batch_id,process_code,window_start,window_end,window_type,confidence,created_at)
      VALUES(?,?,?,?,?,'steady',1,?)`)
      .run('g8-source-scale-window', taskId, PROCESS_CODE, START, HOUR_END, now);
    const taskService = require(path.join(ROOT, 'dist/services/production-batch-task-service')).productionBatchTaskService;
    const measureTaskPreview = () => {
      const started = performance.now();
      const preview = taskService.preview({ batch_id: taskId });
      return { elapsedMs: Number((performance.now() - started).toFixed(2)), preview };
    };
    cacheCold();
    const taskCold = measureTaskPreview();
    const taskWarm = measureTaskPreview();
    receipt.taskAggregate = {
      sqliteCacheColdMs: taskCold.elapsedMs,
      warmMs: taskWarm.elapsedMs,
      fieldCount: taskCold.preview.field_count,
      sourceImportBatches: taskCold.preview.source_import_batches,
      primaryReceiptReceipts: [receiptA1, receiptA2],
      sameValueReceipts: [receiptB1, receiptB2],
      conflictOnlyReceipt: receiptC,
      windowStart: START,
      windowEnd: HOUR_END,
    };
    scenario('G8_SOURCE_SCALE_REAL_PRODUCTION_TASK_PREPARE_AGGREGATES_CANONICAL_SOURCES', () => {
      assert.equal(taskCold.preview.field_count, FIELD_CODES.length);
      assert.equal(taskWarm.preview.field_count, FIELD_CODES.length);
      assert.deepEqual(taskCold.preview.source_import_batches, [receiptA1, receiptB1]);
      assert.deepEqual(taskWarm.preview.source_import_batches, [receiptA1, receiptB1]);
      assert.ok(!taskCold.preview.source_import_batches.includes(receiptC), 'conflict-only receipt is not a canonical task source');
    });

    const plans = {
      canonicalTimeRange: db.prepare(`EXPLAIN QUERY PLAN SELECT field_id,sampled_second,value FROM historian_observations
        WHERE field_id=? AND sampled_second>=? AND sampled_second<=? ORDER BY sampled_second LIMIT ?`)
        .all(keyOne.fieldId, BASE_SECOND, BASE_SECOND + 3599, PAGE_SIZE),
      sourcesByReceipt: db.prepare(`EXPLAIN QUERY PLAN SELECT field_id,sampled_second FROM historian_observation_sources WHERE batch_id=?`)
        .all(receiptA1),
      contributionsByReceipt: db.prepare(`EXPLAIN QUERY PLAN SELECT field_id,sampled_second,candidate_value FROM historian_observation_contributions WHERE batch_id=?`)
        .all(receiptA1),
    };
    receipt.queryPlans = Object.fromEntries(Object.entries(plans).map(([name, rows]) => [name, rows.map(row => row.detail)]));
    scenario('G8_SOURCE_SCALE_RECEIPT_AND_TIME_PLANS_USE_INDEXED_SEARCH', () => {
      assert.match(receipt.queryPlans.canonicalTimeRange.join('\n'), /SEARCH .*PRIMARY KEY/i);
      assert.match(receipt.queryPlans.sourcesByReceipt.join('\n'), /SEARCH .*idx_obs_src_batch/i);
      assert.match(receipt.queryPlans.contributionsByReceipt.join('\n'), /SEARCH .*idx_obs_contrib_batch/i);
      assert.doesNotMatch(receipt.queryPlans.sourcesByReceipt.join('\n'), /SCAN historian_observation_sources/i);
      assert.doesNotMatch(receipt.queryPlans.contributionsByReceipt.join('\n'), /SCAN historian_observation_contributions/i);
    });

    db.pragma('wal_checkpoint(TRUNCATE)');
    receipt.storage = {
      phaseSnapshots,
      preDeleteFileBytes: fs.statSync(path.join(USER_DATA, 'source-scale.db')).size,
      afterThreeSourceVacuumBytes: threeSourceConflict.postVacuumBytes,
      afterThreeSourceDbstat: threeSourceConflict.dbstat,
    };
    scenario('G8_SOURCE_SCALE_RECORDS_DBSTAT_VACUUM_BYTES_FOR_ALL_THREE_DISTRIBUTIONS', () => {
      assert.equal(phaseSnapshots.length, 3);
      assert.deepEqual(phaseSnapshots.map(phase => phase.label), ['one-source', 'two-same-value-sources', 'third-conflicting-candidate-all-keys']);
      for (const phase of phaseSnapshots) {
        assert.ok(phase.postVacuumBytes > 0);
        assert.ok(Number.isFinite(phase.bytesPerUniqueKey));
        assert.ok(phase.dbstat.some(row => row.name === 'historian_observations'));
        assert.ok(phase.dbstat.some(row => row.name === 'historian_observation_sources'));
        assert.ok(phase.dbstat.some(row => row.name === 'historian_observation_contributions'));
      }
    });

    const remove = batchId => {
      const started = performance.now();
      const count = db.transaction(() => writer.removeReceiptContribution(db, batchId))().length;
      return { elapsedMs: Number((performance.now() - started).toFixed(2)), removedUniqueKeys: count };
    };
    receipt.removeConflictingSource = remove(receiptC);
    const afterConflictRemoval = {
      canonicalRows: db.prepare('SELECT COUNT(*) AS n FROM historian_observations').get().n,
      sourceRows: db.prepare('SELECT COUNT(*) AS n FROM historian_observation_sources').get().n,
      contributionRows: db.prepare('SELECT COUNT(*) AS n FROM historian_observation_contributions').get().n,
      openConflicts: db.prepare("SELECT COUNT(*) AS n FROM historian_observation_conflicts WHERE status='OPEN'").get().n,
      firstHalfSources: sourceSet(keyOne), secondHalfSources: sourceSet(keyTwo),
    };
    receipt.afterConflictRemoval = afterConflictRemoval;
    scenario('G8_SOURCE_SCALE_REMOVING_THIRD_CONFLICTING_RECEIPT_RETAINS_BOTH_EQUAL_SOURCES', () => {
      assert.equal(receipt.removeConflictingSource.removedUniqueKeys, UNIQUE_POINTS);
      assert.equal(afterConflictRemoval.canonicalRows, UNIQUE_POINTS);
      assert.equal(afterConflictRemoval.sourceRows, 2 * UNIQUE_POINTS);
      assert.equal(afterConflictRemoval.contributionRows, 2 * UNIQUE_POINTS);
      assert.equal(afterConflictRemoval.openConflicts, 0);
      assert.deepEqual(afterConflictRemoval.firstHalfSources, [receiptA1, receiptB1]);
      assert.deepEqual(afterConflictRemoval.secondHalfSources, [receiptA2, receiptB2]);
    });

    receipt.removePrimaryFirstHalf = remove(receiptA1);
    const afterPrimaryRemoval = {
      canonicalRows: db.prepare('SELECT COUNT(*) AS n FROM historian_observations').get().n,
      sourceRows: db.prepare('SELECT COUNT(*) AS n FROM historian_observation_sources').get().n,
      firstHalfSources: sourceSet(keyOne), secondHalfSources: sourceSet(keyTwo),
      firstHalfValue: db.prepare('SELECT value FROM historian_observations WHERE field_id=? AND sampled_second=?').get(keyOne.fieldId, keyOne.second).value,
    };
    receipt.afterPrimaryRemoval = afterPrimaryRemoval;
    scenario('G8_SOURCE_SCALE_REMOVING_PRIMARY_SOURCE_RESELECTS_EQUAL_REMAINING_RECEIPT', () => {
      assert.equal(receipt.removePrimaryFirstHalf.removedUniqueKeys, HALF_POINTS);
      assert.equal(afterPrimaryRemoval.canonicalRows, UNIQUE_POINTS);
      assert.equal(afterPrimaryRemoval.sourceRows, UNIQUE_POINTS + SECOND_HALF_POINTS);
      assert.deepEqual(afterPrimaryRemoval.firstHalfSources, [receiptB1]);
      assert.deepEqual(afterPrimaryRemoval.secondHalfSources, [receiptA2, receiptB2]);
      assert.equal(afterPrimaryRemoval.firstHalfValue, valueAt(0));
    });

    receipt.removeEqualSecondHalf = remove(receiptB2);
    const afterEqualRemoval = {
      canonicalRows: db.prepare('SELECT COUNT(*) AS n FROM historian_observations').get().n,
      sourceRows: db.prepare('SELECT COUNT(*) AS n FROM historian_observation_sources').get().n,
      firstHalfSources: sourceSet(keyOne), secondHalfSources: sourceSet(keyTwo),
      secondHalfValue: db.prepare('SELECT value FROM historian_observations WHERE field_id=? AND sampled_second=?').get(keyTwo.fieldId, keyTwo.second).value,
    };
    receipt.afterEqualRemoval = afterEqualRemoval;
    scenario('G8_SOURCE_SCALE_REMOVING_SECOND_SOURCE_RETAINS_PRIMARY_RECEIPT', () => {
      assert.equal(receipt.removeEqualSecondHalf.removedUniqueKeys, SECOND_HALF_POINTS);
      assert.equal(afterEqualRemoval.canonicalRows, UNIQUE_POINTS);
      assert.equal(afterEqualRemoval.sourceRows, UNIQUE_POINTS);
      assert.deepEqual(afterEqualRemoval.firstHalfSources, [receiptB1]);
      assert.deepEqual(afterEqualRemoval.secondHalfSources, [receiptA2]);
      assert.equal(afterEqualRemoval.secondHalfValue, valueAt(HALF_POINTS));
    });

    receipt.result = { passed, failed, total: passed + failed };
    fs.writeFileSync(RECEIPT_JSON, JSON.stringify(receipt, null, 2));
  } catch (error) {
    failed += 1;
    log(`FATAL ${error && error.stack || error}`);
    receipt.failure = String(error && error.stack || error);
    receipt.result = { passed, failed, total: passed + failed };
    fs.writeFileSync(RECEIPT_JSON, JSON.stringify(receipt, null, 2));
  } finally {
    try { if (database) database.closeDatabase(); } catch (error) { log(`CLOSE_ERROR ${error.message}`); }
    try {
      if (path.resolve(USER_DATA).toLowerCase().startsWith(path.resolve(SCRATCH).toLowerCase() + path.sep)) {
        fs.rmSync(USER_DATA, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
      }
    } catch (error) { log(`SCRATCH_CLEANUP_ERROR ${error.message}`); }
    const exitCode = failed ? 1 : 0;
    fs.writeFileSync(EXIT_FILE, String(exitCode));
    log(`V69_G8_SOURCE_SCALE passed=${passed} failed=${failed} total=${passed + failed} exit=${exitCode}`);
    app.exit(exitCode);
  }
}).catch(error => {
  fs.appendFileSync(LOG, `FATAL ${error && error.stack || error}\n`);
  fs.writeFileSync(RECEIPT_JSON, JSON.stringify({ suite: 'G8 product-service source distribution', failure: String(error && error.stack || error), result: { passed, failed: failed + 1 } }, null, 2));
  fs.writeFileSync(EXIT_FILE, '1');
  app.exit(1);
});
