'use strict';

// G8 service-source contract gate. This deliberately checks production read
// boundaries, not a copied helper or test-only branch.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const crypto = require('node:crypto');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const source = name => fs.readFileSync(path.join(root, 'src/services', name), 'utf8');
const cases = [];
function check(name, run) {
  try { run(); cases.push({ name, ok: true }); console.log(`PASS ${name}`); }
  catch (error) { cases.push({ name, ok: false }); console.error(`FAIL ${name}: ${error.message}`); }
}

const graph = source('graph-replay-service.ts');
const assembly = source('batch-assembly-service.ts');
const ml = source('ml-engine-sample-service.ts');
const rebind = source('rebind-downstream.ts');
const facade = source('authorized-historian-reader.ts');

check('G8_GRAPH_REPLAY_BOTH_PATHS_USE_PROCESS_READER_AND_NO_PROJECTION_SQL', () => {
  assert.ok((graph.match(/readCanonicalHistorianRows\(db,/g) || []).length >= 2,
    'file-evidence and authoritative replay must each read through the process-scoped helper');
  assert.match(graph, /readFieldSeries\(/, 'graph replay must read every selected field through the field-series API');
  assert.doesNotMatch(graph, /FROM\s+historian_samples/i, 'graph replay must not read the retired projection');
});

check('G8_GRAPH_DISPLAY_PURPOSE_ADMITS_SYNTHETIC_DEMO_WITHOUT_WIDENING_TRAINING', () => {
  assert.match(graph, /purpose:\s*'display'/,
    'graph browsing and replay must opt into the explicit display-only origin purpose');
  assert.match(facade, /'display'/,
    'the read facade must accept display as a distinct purpose');
  assert.match(source('historian-field-read-service.ts'), /SYNTHETIC_DEMO/,
    'the read service must admit registered demo origins only for display');
  assert.match(ml, /purpose:\s*'receipt'/,
    'engine detection must continue using its non-display purpose');
});

check('G8_ASSEMBLY_SAMPLE_EXISTENCE_IS_SAME_PROCESS_CANONICAL_READ', () => {
  assert.match(assembly, /createProcessHistorianReader\(/,
    'batch assembly must use the same-process server reader');
  assert.match(assembly, /readProcessWindow\(/,
    'assembly must ask for canonical points within each batch window');
  assert.doesNotMatch(assembly, /FROM\s+historian_samples/i,
    'batch assembly must not accept another process projection point');
});

check('G8_ENGINE_CANDIDATES_ENUMERATE_RECEIPTS_THEN_READ_CANONICAL_TIMES', () => {
  assert.match(ml, /createProcessHistorianReader\(/,
    'engine detection must bind to the requested registered process');
  assert.match(ml, /readReceiptContribution\(/,
    'engine timestamps must come from each receipt contribution, not another receipt canonical value');
  assert.doesNotMatch(ml, /JOIN\s+historian_samples|FROM\s+historian_samples/i,
    'engine receipt selection and timestamps must not depend on the projection');
});

check('G8_REBIND_LABEL_MATCH_USES_RECEIPT_CONTRIBUTION_AND_RECEIPT_PURPOSE', () => {
  assert.match(rebind, /createProcessHistorianReader\(/,
    'rebind must scope label-window lookup to the changed receipt process');
  assert.match(rebind, /readReceiptContribution\(/,
    'rebind must match old label field/time against that receipt contribution');
  assert.doesNotMatch(rebind, /JOIN\s+historian_samples|FROM\s+historian_samples/i,
    'rebind must not search the retired projection');
  assert.match(rebind, /purpose:\s*'receipt'/,
    'receipt purpose must keep corrected-window points visible for invalidation');
});

check('G8_READER_SKIPS_ONLY_EXPLICIT_RECEIPT_ACCESS_DENIAL', () => {
  assert.match(facade, /error instanceof EntityAccessError && error\.errorCode === 'ENTITY_ACCESS_DENIED'/,
    'only explicit receipt-level ACL denial may be omitted');
  assert.match(facade, /assertHistorianProcessScope\(db, actor, processCode\)/,
    'the supplied database must own the actor process scope check');
  assert.match(facade, /assertHistorianImportBatch\(db, actor, Number\(row.batch_id\)\)/,
    'the same supplied database must own each receipt ACL check');
  assert.doesNotMatch(facade, /from ['"]\.\.\/main\/database['"]|requireActiveDatabase/,
    'the explicit-database reader must remain usable outside the main-process singleton');
});

const failed = cases.filter(row => !row.ok);
console.log(`v69-g8-graph-engine-readers: ${cases.length - failed.length} passed, ${failed.length} failed`);

const scratchRoot = require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-g8-graph-engine-readers');
fs.mkdirSync(scratchRoot, { recursive: true });
const runDir = fs.mkdtempSync(path.join(scratchRoot, 'assembly-'));

function loadSourceService(fileName) {
  const sourcePath = path.join(root, 'src/services', fileName);
  const ts = require(path.join(root, 'node_modules/typescript'));
  const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: sourcePath,
  }).outputText;
  const compiledPath = path.join(root, 'dist/services', fileName.replace(/\.ts$/, '.js'));
  const loaded = new Module(compiledPath, module);
  loaded.filename = compiledPath;
  loaded.paths = Module._nodeModulePaths(path.dirname(compiledPath));
  Module._cache[compiledPath] = loaded;
  loaded._compile(compiled, compiledPath);
  return loaded.exports;
}

app.setPath('userData', path.join(runDir, 'userData'));
app.whenReady().then(async () => {
  let db;
  let integrationPassed = 0;
  let integrationFailed = 0;
  let activeAssertion = 'G8_ASSEMBLY_FOREIGN_PROCESS_POINT_EXCLUDED_AND_LOCAL_CANONICAL_POINT_ACCEPTED';
  try {
    const database = require(path.join(root, 'dist/main/database'));
    db = database.initDatabase(path.join(runDir, 'g8-assembly.db'));
    const packService = require(path.join(root, 'dist/services/industry-pack-service'));
    const pack = packService.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packService.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    db.prepare(`INSERT INTO process_defs (process_code,process_name,is_builtin)
      VALUES ('g8-other-process','G8其他工艺',0)`).run();
    const helperPath = path.join(root, 'dist/services/authorized-historian-reader.js');
    const originalResolveFilename = Module._resolveFilename;
    Module._resolveFilename = function (request, parent, isMain, options) {
      if (request === './authorized-historian-reader' && parent?.filename === path.join(root, 'dist/services/batch-assembly-service.js')) {
        return helperPath;
      }
      return originalResolveFilename.call(this, request, parent, isMain, options);
    };
    // Load the current source read stack into the dist module slots so this gate
    // exercises unbuilt G8/I4 source without changing the shared dist directory.
    loadSourceService('historian-field-read-service.ts');
    loadSourceService('historian-field-read-sqlite-adapter.ts');
    const helper = loadSourceService('authorized-historian-reader.ts');
    assert.equal(typeof helper.createProcessHistorianReader, 'function', 'G8_SOURCE_PROCESS_READER_REQUIRED');
    const assembly = loadSourceService('batch-assembly-service.ts').batchAssemblyService;
    const graphReplay = loadSourceService('graph-replay-service.ts').graphReplayService;
    const mlReaders = loadSourceService('ml-engine-sample-service.ts');
    const rebindDownstream = loadSourceService('rebind-downstream.ts');
    Module._resolveFilename = originalResolveFilename;
    const receiptService = require(path.join(root, 'dist/services/import-receipt-service'));
    const ingestion = require(path.join(root, 'dist/services/observation-ingestion-service'));
    const fieldCode = 'fcc_feed_preheat_temp';
    const makeReceipt = (processCode, label, origin = 'IMPORTED') => {
      const receiptId = receiptService.writeImportReceipt({
        fileName: `${label}.csv`, fileSha256: crypto.createHash('sha256').update(label).digest('hex'), rowCount: 1,
        timeFrom: '2026-10-17T12:30:00', timeTo: '2026-10-17T12:30:00', status: 'imported', importedBy: 'G8专项',
        processCode, sourceDeclaredBy: 'G8专项',
      }, db);
      db.prepare(`INSERT INTO historian_receipt_bindings
        (batch_id,profile_id,profile_version,mapping_revision,reason,job_id,actor_name,created_at)
        VALUES (?,NULL,NULL,1,'IMPORT',NULL,'G8专项',?)`).run(receiptId, new Date().toISOString());
      if (origin !== 'IMPORTED') db.prepare('UPDATE historian_import_batches SET data_origin=? WHERE batch_id=?').run(origin, receiptId);
      return receiptId;
    };
    const foreignReceipt = makeReceipt('g8-other-process', 'g8-foreign-sample');
    ingestion.ingestObservations(db, foreignReceipt, [{ fieldCode, sampledAt: '2026-10-17T12:30:00', value: 90 }]);
    const stamp = new Date().toISOString();
    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,created_at,updated_at)
      VALUES ('g8-batch','fcc','production','G8-ASM-001',?,?, 'draft',?,?)`)
      .run('2026-10-17T12:00:00', '2026-10-17T13:00:00', stamp, stamp);
    db.prepare(`INSERT INTO batch_process_windows
      (id,batch_id,process_code,window_start,window_end,window_type,created_at)
      VALUES ('g8-window','g8-batch','fcc','2026-10-17T12:00:00','2026-10-17T13:00:00','steady',?)`).run(stamp);

    const foreignOnly = assembly.preflightConfirm('g8-batch');
    assert.ok(foreignOnly.missing.some(row => row.field === 'process_window_samples'),
      'G8_ASSEMBLY_FOREIGN_PROCESS_POINT_MUST_NOT_SATISFY_WINDOW');
    const localReceipt = makeReceipt('fcc', 'g8-local-sample');
    ingestion.ingestObservations(db, localReceipt, [{ fieldCode, sampledAt: '2026-10-17T12:35:00', value: 91 }]);
    const sameProcess = assembly.preflightConfirm('g8-batch');
    assert.ok(!sameProcess.missing.some(row => row.field === 'process_window_samples'),
      'G8_ASSEMBLY_CANONICAL_POINT_FROM_BATCH_PROCESS_SATISFIES_WINDOW');
    integrationPassed++;
    console.log('PASS G8_ASSEMBLY_FOREIGN_PROCESS_POINT_EXCLUDED_AND_LOCAL_CANONICAL_POINT_ACCEPTED');

    const demoTimeA = '2026-10-17T13:00:00';
    const demoTimeB = '2026-10-17T13:00:10';
    const demoReceipt = makeReceipt('fcc', 'g8-demo-display', 'SYNTHETIC_DEMO');
    const v65DemoReceipt = makeReceipt('fcc', 'g8-v65-demo-display', 'V65_SYNTHETIC_DEMO');
    const importedReceipt = makeReceipt('fcc', 'g8-real-engine-input');
    ingestion.ingestObservations(db, demoReceipt, [{ fieldCode, sampledAt: demoTimeA, value: 88 }]);
    ingestion.ingestObservations(db, v65DemoReceipt, [{ fieldCode, sampledAt: demoTimeB, value: 90 }]);
    ingestion.ingestObservations(db, importedReceipt, [{ fieldCode, sampledAt: '2026-10-17T13:00:20', value: 92 }]);

    activeAssertion = 'G8_DISPLAY_READER_INCLUDES_REGISTERED_SYNTHETIC_ORIGINS';
    const displayReader = helper.createProcessHistorianReader(db, { processCode: 'fcc', purpose: 'display' });
    const displayPage = displayReader.readFieldSeries({ fieldCode, start: demoTimeA, end: '2026-10-17T13:00:30', pageSize: 20 });
    assert.deepEqual(displayPage.points.map(point => point.sampledAt).sort(), [demoTimeA, demoTimeB, '2026-10-17T13:00:20'].sort(),
      'G8_DISPLAY_READER_INCLUDES_REGISTERED_SYNTHETIC_ORIGINS');
    activeAssertion = 'G8_TRAINING_READER_EXCLUDES_REGISTERED_SYNTHETIC_ORIGINS';
    const trainingPage = helper.createProcessHistorianReader(db, { processCode: 'fcc', purpose: 'training' })
      .readFieldSeries({ fieldCode, start: demoTimeA, end: '2026-10-17T13:00:30', pageSize: 20 });
    assert.deepEqual(trainingPage.points.map(point => point.sampledAt), ['2026-10-17T13:00:20'],
      'G8_TRAINING_READER_EXCLUDES_REGISTERED_SYNTHETIC_ORIGINS');

    const nodeId = db.prepare(`SELECT node_id FROM cp_graph_nodes WHERE process_code='fcc' AND is_active=1 ORDER BY node_id LIMIT 1`)
      .get()?.node_id;
    assert.ok(nodeId, 'G8_GRAPH_FCC_NODE_REQUIRED');
    db.prepare('INSERT OR IGNORE INTO cp_graph_node_metrics(node_id,field_code,sort_order) VALUES(?,?,999)')
      .run(nodeId, fieldCode);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_source,confidentiality_level,target_summary,creator_name,task_status,process_code,created_at,updated_at)
      VALUES (?,'G8图谱演示回放','analysis','manual','internal','G8 display fixture','G8专项','draft','fcc',?,?)`)
      .run(`G8-DISPLAY-${process.pid}`, new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
    const fileSnapshotId = `g8-display-${process.pid}`;
    db.prepare(`INSERT INTO task_file_evidence_snapshots
      (id,task_id,process_code,source_kind,import_batch_id,source_file_name,source_file_sha256,evidence_status,
       evidence_window_start,evidence_window_end,fact_count,lineage_ids_json,payload_json,snapshot_sha256,
       declared_by_user_id,declared_by,declared_at,published_at)
      VALUES (?,?,'fcc','HISTORIAN_FILE_WINDOW',?,'g8-display.csv',?,'BLOCKED',?,?,1,'[]','{}',?,1,'G8专项',?,?)`)
      .run(fileSnapshotId, taskId, demoReceipt, 'd'.repeat(64), demoTimeA, '2026-10-17T13:00:30', 'e'.repeat(64), new Date().toISOString(), new Date().toISOString());
    activeAssertion = 'G8_GRAPH_FILE_REPLAY_DISPLAYS_SYNTHETIC_DEMO';
    const graphResult = graphReplay.replay({ snapshotId: `file:${fileSnapshotId}`, bucketCount: 8 }, db);
    assert.ok(graphResult.lanes.metrics.some(series => series.field_code === fieldCode && series.buckets.length > 0),
      'G8_GRAPH_FILE_REPLAY_DISPLAYS_SYNTHETIC_DEMO');
    integrationPassed++;
    console.log('PASS G8_GRAPH_FILE_REPLAY_DISPLAYS_SYNTHETIC_DEMO');
    integrationPassed++;
    console.log('PASS G8_DISPLAY_READER_INCLUDES_REGISTERED_SYNTHETIC_ORIGINS');
    integrationPassed++;
    console.log('PASS G8_TRAINING_READER_EXCLUDES_REGISTERED_SYNTHETIC_ORIGINS');

    // Exercise the real receipt-enumeration + canonical-read path. Only the heavy
    // steady detector is stubbed so the test can observe exactly which receipts
    // reached it without depending on sampling-count heuristics.
    activeAssertion = 'G8_ENGINE_REDETECTION_EXCLUDES_SYNTHETIC_RECEIPTS';
    db.prepare("UPDATE historian_import_batches SET status='archived' WHERE process_code='fcc'").run();
    db.prepare("UPDATE historian_import_batches SET status='imported' WHERE batch_id IN (?,?,?)").run(demoReceipt, v65DemoReceipt, importedReceipt);
    const importService = require(path.join(root, 'dist/services/historian-import-service')).historianImportService;
    const oldDetect = importService.detectSteadyWindowsInBackground;
    const reachedDetector = [];
    importService.detectSteadyWindowsInBackground = async batchId => { reachedDetector.push(Number(batchId)); return { windows: [], diagnostics: [] }; };
    try { await mlReaders.detectPendingEngineWindows('fcc'); }
    finally { importService.detectSteadyWindowsInBackground = oldDetect; }
    assert.deepEqual(reachedDetector, [importedReceipt], 'G8_ENGINE_REDETECTION_EXCLUDES_SYNTHETIC_RECEIPTS');
    integrationPassed++;
    console.log('PASS G8_ENGINE_REDETECTION_EXCLUDES_SYNTHETIC_RECEIPTS');

    // A changed receipt may support a label that is paired to another receipt's
    // steady window; only exact field/time keys contributed by the changed receipt
    // should invalidate those downstream windows.
    const rebindAt = '2026-10-17T14:00:00';
    const changedLabelReceipt = makeReceipt('fcc', 'g8-rebind-label');
    const unrelatedLabelReceipt = makeReceipt('fcc', 'g8-rebind-unrelated');
    const sharedField = 'fcc_prod_gasoline_ron';
    ingestion.ingestObservations(db, changedLabelReceipt, [{ fieldCode: sharedField, sampledAt: rebindAt, value: 93 }]);
    ingestion.ingestObservations(db, unrelatedLabelReceipt, [{ fieldCode: 'fcc_cat_to_oil', sampledAt: rebindAt, value: 6.5 }]);
    const changedWindow = Number(db.prepare(`INSERT INTO steady_state_windows
      (batch_id,win_start,win_end,stats_json,status,process_code,data_origin)
      VALUES (?,?,?,?, 'confirmed','fcc','IMPORTED')`).run(unrelatedLabelReceipt, rebindAt, rebindAt,
      JSON.stringify({ fields: {} })).lastInsertRowid);
    const unrelatedWindow = Number(db.prepare(`INSERT INTO steady_state_windows
      (batch_id,win_start,win_end,stats_json,status,process_code,data_origin)
      VALUES (?,?,?,?, 'confirmed','fcc','IMPORTED')`).run(unrelatedLabelReceipt, rebindAt, rebindAt,
      JSON.stringify({ fields: {} })).lastInsertRowid);
    db.prepare('INSERT INTO label_pairings(label_field_code,label_sampled_at,window_id) VALUES(?,?,?)')
      .run(sharedField, rebindAt, changedWindow);
    db.prepare('INSERT INTO label_pairings(label_field_code,label_sampled_at,window_id) VALUES(?,?,?)')
      .run('fcc_cat_to_oil', rebindAt, unrelatedWindow);
    const rebindJobId = `g8-rebind-${process.pid}`;
    db.prepare(`INSERT INTO historian_rebind_jobs(job_id,profile_id,profile_version,from_revision,to_revision,reason,status,created_at)
      VALUES (?,'g8-profile',1,1,2,'CHANGE','DONE',?)`).run(rebindJobId, new Date().toISOString());
    activeAssertion = 'G8_REBIND_CHANGED_RECEIPT_INVALIDATES_CROSS_RECEIPT_LABEL_WINDOW';
    db.transaction(() => rebindDownstream.markRebindDownstream(db, changedLabelReceipt, rebindJobId,
      [sharedField], 1, 2))();
    assert.ok(db.prepare('SELECT 1 FROM historian_corrected_windows WHERE window_id=?').get(changedWindow),
      'G8_REBIND_CHANGED_RECEIPT_INVALIDATES_CROSS_RECEIPT_LABEL_WINDOW');
    assert.equal(db.prepare('SELECT 1 FROM historian_corrected_windows WHERE window_id=?').get(unrelatedWindow), undefined,
      'G8_REBIND_UNRELATED_RECEIPT_DOES_NOT_INVALIDATE_LABEL_WINDOW');
    integrationPassed++;
    console.log('PASS G8_REBIND_CHANGED_RECEIPT_INVALIDATES_CROSS_RECEIPT_LABEL_WINDOW');
    integrationPassed++;
    console.log('PASS G8_REBIND_UNRELATED_RECEIPT_DOES_NOT_INVALIDATE_LABEL_WINDOW');

    activeAssertion = 'G8_BUILTIN_DEMO_SEED_WRITES_CANONICAL_CONTRIBUTIONS';
    const needlePack = packService.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/needle-coke-demo.cgpack'), 'utf8'));
    packService.importPack(db, { manifest: needlePack.manifest, payload: needlePack.payload }, { strategy: 'skip', packId: needlePack.manifest.pack_id });
    process.env.COGNIG_RUNTIME_MODE = 'DEVELOPMENT';
    loadSourceService('observation-ingestion-service.ts');
    const seedData = loadSourceService('seed-data.ts');
    seedData.initializeSeedData();
    const seededReceipt = db.prepare(`SELECT batch_id,row_count,time_from,time_to FROM historian_import_batches
      WHERE file_name='稳态配对示例数据_seed.csv'`).get();
    assert.ok(seededReceipt, 'G8_BUILTIN_DEMO_SEED_RECEIPT_CREATED');
    const seededCanonicalCount = Number(db.prepare(`SELECT COUNT(*) AS n FROM historian_observation_sources
      WHERE batch_id=?`).get(seededReceipt.batch_id).n);
    assert.equal(seededCanonicalCount, Number(seededReceipt.row_count),
      'G8_BUILTIN_DEMO_SEED_WRITES_CANONICAL_CONTRIBUTIONS');
    const seededDisplay = helper.createProcessHistorianReader(db, { processCode: 'needle_coke', purpose: 'display' })
      .readReceiptContribution({ batchId: Number(seededReceipt.batch_id), start: seededReceipt.time_from, end: seededReceipt.time_to, pageSize: 500 });
    console.log(`DIAG G8_SEEDED_DISPLAY ${JSON.stringify({ batch: seededReceipt, allowed: helper.createProcessHistorianReader(db,
      { processCode: 'needle_coke', purpose: 'display' }).allowedBatchIds, counts: seededDisplay.counts, points: seededDisplay.points.length })}`);
    assert.ok(seededDisplay.points.length > 0, 'G8_FIRST_SEED_IS_READABLE_FOR_DISPLAY');
    const seededTraining = helper.createProcessHistorianReader(db, { processCode: 'needle_coke', purpose: 'training' })
      .readReceiptContribution({ batchId: Number(seededReceipt.batch_id), start: seededReceipt.time_from, end: seededReceipt.time_to, pageSize: 500 });
    assert.equal(seededTraining.points.length, 0, 'G8_FIRST_SEED_REMAINS_EXCLUDED_FROM_TRAINING');
    integrationPassed++;
    console.log('PASS G8_BUILTIN_DEMO_SEED_WRITES_CANONICAL_CONTRIBUTIONS');
    integrationPassed++;
    console.log('PASS G8_FIRST_SEED_IS_READABLE_FOR_DISPLAY');
    integrationPassed++;
    console.log('PASS G8_FIRST_SEED_REMAINS_EXCLUDED_FROM_TRAINING');

    const seedPoint = seededDisplay.points[0];
    const seedSample = { field_code: seedPoint.fieldCode, sampled_at: seedPoint.sampledAt, value: seedPoint.value };
    const customerReceipt = receiptService.writeImportReceipt({
      fileName: 'g8-demo-clean-customer.csv', fileSha256: crypto.createHash('sha256').update('g8-demo-clean-customer').digest('hex'),
      rowCount: 1, timeFrom: seedSample.sampled_at, timeTo: seedSample.sampled_at, status: 'imported',
      importedBy: 'G8客户来源保留', processCode: 'needle_coke', sourceDeclaredBy: 'G8客户来源保留',
    }, db);
    db.prepare("UPDATE historian_import_batches SET data_origin='IMPORTED' WHERE batch_id=?").run(customerReceipt);
    db.prepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES(?,'IMPORT',?)").run(customerReceipt,new Date().toISOString());
    ingestion.ingestObservations(db, customerReceipt, [{ fieldCode: seedSample.field_code, sampledAt: seedSample.sampled_at, value: seedSample.value }]);
    const demoService = loadSourceService('demo-data-service.ts').demoDataService;
    demoService.clearNeedleCokeDemoData();
    const remained = helper.createProcessHistorianReader(db, { processCode: 'needle_coke', purpose: 'display' })
      .readFieldSeries({ fieldCode: seedSample.field_code, start: seedSample.sampled_at, end: seedSample.sampled_at, pageSize: 1 }).points[0];
    assert.ok(remained, 'G8_DEMO_CLEAR_PRESERVES_SHARED_CANONICAL_CUSTOMER_FACT');
    assert.equal(Number(remained.value), Number(seedSample.value), 'G8_DEMO_CLEAR_PRESERVES_SHARED_CANONICAL_VALUE');
    assert.deepEqual(remained.sources.map(source => source.receiptId), [customerReceipt],
      'G8_DEMO_CLEAR_REMOVES_ONLY_SYNTHETIC_SOURCE');
    assert.equal(db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(seededReceipt.batch_id), undefined,
      'G8_DEMO_CLEAR_REMOVES_SEEDED_RECEIPT');
    integrationPassed++;
    console.log('PASS G8_DEMO_CLEAR_PRESERVES_SHARED_CANONICAL_CUSTOMER_FACT');
    integrationPassed++;
    console.log('PASS G8_DEMO_CLEAR_REMOVES_ONLY_SYNTHETIC_SOURCE');
  } catch (error) {
    integrationFailed++;
    console.error(`FAIL ${activeAssertion}: ${error.stack || error}`);
  } finally {
    try { if (db) db.close(); }
    catch (error) { integrationFailed++; console.error(`FAIL G8_ASSEMBLY_DB_CLOSE: ${error.stack || error}`); }
    try { fs.rmSync(runDir, { recursive: true, force: true }); }
    catch (error) { integrationFailed++; console.error(`FAIL G8_ASSEMBLY_SCRATCH_CLEANUP: ${error.stack || error}`); }
    const totalFailed = failed.length + integrationFailed;
    console.log(`v69-g8-graph-engine-readers: ${cases.length - failed.length + integrationPassed} passed, ${totalFailed} failed`);
    process.exitCode = totalFailed ? 1 : 0;
    app.exit(totalFailed ? 1 : 0);
  }
}).catch(error => {
  console.error(`G8_TEST_STARTUP_ERROR: ${error.stack || error}`);
  app.exit(1);
});
