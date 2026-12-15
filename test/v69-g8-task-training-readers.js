'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const targets = {
  task: fs.readFileSync(path.join(root, 'src/services/production-batch-task-service.ts'), 'utf8'),
  label: fs.readFileSync(path.join(root, 'src/services/label-window-feature-service.ts'), 'utf8'),
  readiness: fs.readFileSync(path.join(root, 'src/services/ml-readiness-service.ts'), 'utf8'),
};
const scenarios = [
  ['G8_TASK_READS_CANONICAL_WINDOW', () => {
    assert.ok(/createProcessHistorianReader\(db,\s*\{\s*processCode:\s*batch\.process_code,\s*purpose:\s*'task'/s.test(targets.task), 'task reader must bind process and task purpose');
    assert.ok(!/FROM\s+historian_samples/i.test(targets.task), 'task reader must not read projection');
  }],
  ['G8_TASK_LINEAGE_IS_FIELD_SCOPED', () => {
    assert.ok(/upstreamImportBatchIdsByField/.test(targets.task), 'derived lineage must receive per-field receipt IDs');
    assert.ok(/fieldSourceImportBatchesByField/.test(targets.task), 'task preparation must retain per-field receipt IDs');
  }],
  ['G8_LABEL_READER_USES_WINDOW_PROCESS_AND_TRAINING', () => {
    assert.ok(/createProcessHistorianReader/.test(targets.label), 'label features must use the authorized historian reader');
    assert.ok(/SELECT\s+process_code\s+FROM\s+steady_state_windows/i.test(targets.label), 'process must come from the requested window');
    assert.ok(/purpose:\s*'training'/.test(targets.label), 'training purpose must preserve corrected-window exclusion');
    assert.ok(!/FROM\s+historian_samples/i.test(targets.label), 'label features must not read projection');
  }],
  ['G8_READINESS_DOES_NOT_USE_SAMPLE_IDENTITY', () => {
    assert.ok(/createProcessHistorianReader/.test(targets.readiness), 'readiness sequence count must use field reader');
    assert.ok(/purpose:\s*'training'/.test(targets.readiness), 'readiness must use training exclusion semantics');
    assert.ok(/point\.sources/.test(targets.readiness), 'point identity must include the canonical source set');
    assert.ok(!/COUNT\s*\(\s*DISTINCT\s+h\.id\s*\)/i.test(targets.readiness), 'projection row ID is not point identity');
    assert.ok(!/JOIN\s+historian_samples/i.test(targets.readiness), 'readiness must not join projection');
  }],
  ['G8_MIGRATED_READERS_HAVE_NO_RETIRED_PHYSICAL_ID_SQL', () => {
    for (const [name, text] of Object.entries(targets)) {
      assert.ok(!/historian_samples|observation_id/i.test(text), `${name} reader must not depend on retired projection or historical row IDs`);
    }
  }],
];

let passed = 0;
let failed = 0;
for (const [name, run] of scenarios) {
  try {
    run();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error.message}`);
  }
}
console.log(`V69_G8_TASK_TRAINING_READERS passed=${passed} failed=${failed} total=${scenarios.length}`);
if (failed) process.exit(1);

if (failed === 0 && process.env.G8_READERS_STATIC_ONLY !== '1') {
  const { app } = require('electron');
  app.whenReady().then(() => {
    const scratch = require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-task-training-readers-20261017');
    fs.mkdirSync(scratch, { recursive: true });
    const realLog = path.join(scratch, 'real-gate.log');
    const realExit = path.join(scratch, 'real-gate.exit');
    fs.writeFileSync(realLog, '');
    const realPass = message => { fs.appendFileSync(realLog, `PASS ${message}\n`); console.log(`PASS ${message}`); };
    const userData = path.join(scratch, `userdata-${process.pid}`);
    fs.mkdirSync(userData, { recursive: true });
    app.setPath('userData', userData);
    const { initDatabase, getDatabase } = require(path.join(root, 'dist/main/database'));
    const db = initDatabase(path.join(userData, 'g8-readers.db'));
    const packService = require(path.join(root, 'dist/services/industry-pack-service'));
    const pack = packService.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packService.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const receiptService = require(path.join(root, 'dist/services/import-receipt-service'));
    const raw = require(path.join(root, 'dist/services/historian-raw-layer'));
    const processCode = 'fcc';
    const sampledAt = '2026-10-17T10:00:00';
    const sampledAtEnd = '2026-10-17T10:00:01';
    let columnIndex = 0;
    const createReceipt = (name, fields) => {
      const batchId = receiptService.writeImportReceipt({
        fileName: `${name}.csv`,
        fileSha256: require('node:crypto').createHash('sha256').update(name).digest('hex'),
        rowCount: fields.length,
        timeFrom: sampledAt,
        timeTo: sampledAt,
        status: 'imported',
        importedBy: 'G8读口专项门',
        processCode,
        sourceDeclaredBy: 'gate',
        sourceDeclaredAt: new Date().toISOString(),
        dataOrigin: 'IMPORTED',
      }, db);
      db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at)
        VALUES (?,NULL,'IMPORT',?)`).run(batchId, new Date().toISOString());
      for (const field of fields) {
        const tag = `${name}-${field.fieldCode}`;
        raw.writeRawColumn(db, batchId, { tag, columnIndex: ++columnIndex }, [{ sampledAt: field.sampledAt || sampledAt, value: field.value }]);
        const binding = { byTag: new Map([[tag.toUpperCase(), { field_code: field.fieldCode, scale: 1, offset: 0 }]]), ignored: new Set() };
        db.transaction(() => raw.deriveReceiptFields(db, batchId, binding, new Set([field.fieldCode])))();
      }
      return batchId;
    };
    const receiptA = createReceipt('g8-reader-a', [{ fieldCode: 'fcc_cat_to_oil', value: 6.2 }]);
    const receiptB = createReceipt('g8-reader-b', [{ fieldCode: 'fcc_stab_pressure', sampledAt: sampledAtEnd, value: 1.3 }]);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,locked_at,locked_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('g8-reader-production', processCode, 'process', 'G8-R-1', sampledAt, sampledAt,
      'confirmed', 'A', now, 'gate', now, now);
    const steadyWindowId = Number(db.prepare(`INSERT INTO steady_state_windows
      (batch_id,win_start,win_end,stats_json,status,process_code,data_origin)
      VALUES (?, ?, ?, ?, 'confirmed', ?, 'IMPORTED')`).run(receiptA, sampledAt, sampledAt,
      JSON.stringify({ fields: { fcc_cat_to_oil: {}, fcc_stab_pressure: {} } }), processCode).lastInsertRowid);
    db.prepare(`INSERT INTO batch_process_windows
      (id,batch_id,process_code,window_start,window_end,window_type,steady_state_window_id,confidence,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run('g8-reader-window', 'g8-reader-production', processCode, sampledAt, sampledAtEnd,
      'steady', steadyWindowId, 1, now);

    const { createProcessHistorianReader } = require(path.join(root, 'dist/services/authorized-historian-reader'));
    const readerProbe = createProcessHistorianReader(db, { processCode, purpose: 'task' })
      .readProcessWindow({ start: sampledAt, end: sampledAtEnd, pageSize: 10 });
    fs.appendFileSync(realLog, `DIAG READER ${JSON.stringify({ allowed: createProcessHistorianReader(db, { processCode, purpose: 'task' }).allowedBatchIds,
      count: readerProbe.points.length, counts: readerProbe.counts, points: readerProbe.points })}\n`);
    const taskService = require(path.join(root, 'dist/services/production-batch-task-service')).productionBatchTaskService;
    const preview = taskService.preview({ batch_id: 'g8-reader-production' });
    assert.equal(preview.field_count, 2, 'canonical window contains the two imported FCC fields');
    const prepared = taskService.prepare('g8-reader-production');
    assert.deepEqual(prepared.fieldSourceImportBatchesByField, {
      fcc_cat_to_oil: [receiptA],
      fcc_stab_pressure: [receiptB],
    }, 'each field retains only its actual canonical source receipt');
    realPass('G8_TASK_CANONICAL_FACTS_AND_FIELD_SCOPED_SOURCES');

    const { SteadyWindowSampleIndex } = require(path.join(root, 'dist/services/label-window-feature-service'));
    const fields = ['fcc_cat_to_oil', 'fcc_stab_pressure'];
    const uncorrected = new SteadyWindowSampleIndex(db, steadyWindowId, sampledAt, sampledAtEnd, fields);
    assert.deepEqual(uncorrected.fieldCodes().sort(), fields.slice().sort(), 'training index sees canonical FCC fields');
    db.prepare(`INSERT INTO historian_rebind_jobs
      (job_id,profile_id,profile_version,from_revision,to_revision,reason,status,created_at)
      VALUES (?, 'g8-profile',1,1,2,'CHANGE','DONE',?)`).run(`g8-corrected-${process.pid}`, now);
    db.prepare(`INSERT INTO historian_corrected_windows(window_id,batch_id,job_id,corrected_at)
      VALUES (?,?,?,?)`).run(steadyWindowId, receiptA, `g8-corrected-${process.pid}`, now);
    const corrected = new SteadyWindowSampleIndex(db, steadyWindowId, sampledAt, sampledAtEnd, fields);
    assert.deepEqual(corrected.fieldCodes(), ['fcc_stab_pressure'], 'training reader excludes the corrected source fact while retaining the other receipt');
    realPass('G8_TRAINING_READER_CORRECTED_SOURCE_EXCLUSION');

    const { mlReadinessService } = require(path.join(root, 'dist/services/ml-readiness-service'));
    const readiness = mlReadinessService.get({ process_code: processCode, capability: 'mechanism' }, db);
    assert.equal(readiness.effective_sample_count, 1, 'readiness counts canonical field/time facts after training correction exclusion');
    realPass('G8_READINESS_CANONICAL_SOURCE_AWARE_COUNT');
    fs.appendFileSync(realLog, 'V69_G8_TASK_TRAINING_READERS_REAL passed=3 failed=0 total=3\n');
    fs.writeFileSync(realExit, '0');
    db.close();
    app.exit(0);
  }).catch(error => {
    const scratch = require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-task-training-readers-20261017');
    fs.mkdirSync(scratch, { recursive: true });
    fs.appendFileSync(path.join(scratch, 'real-gate.log'), `FAIL G8_TASK_TRAINING_READERS_REAL: ${error.stack || error}\n`);
    fs.writeFileSync(path.join(scratch, 'real-gate.exit'), '1');
    console.error(error.stack || error);
    app.exit(1);
  });
}
