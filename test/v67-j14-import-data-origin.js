'use strict';

/*
 * V6.7 J14/H1 · v119 来源归属回归门。
 *
 * 业务约束：导入回执持有 data_origin；规范读数必须保留真实贡献回执。v119
 * 不再以 historian_samples 携带来源；读数身份为 field_code + 严格墙上秒，
 * 来源由独立回执集合记录。本门同时验证读口、演示来源准入与按包清理边界。
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const root = process.env.COGNIG_REPO_ROOT || 'E:/GitHub/Cogni-G';
const scratchRoot = process.env.J14_V119_SCRATCH || 'E:/CogniG-scratch/v119-j14-upgrade-draft-20261019';

// Dist services load the logger's Electron facade at require time. This stub only
// satisfies logger initialization; all database, writer, reader, and cleanup calls
// below use the real built services and a fresh migrated SQLite database.
const originalLoad = Module._load;
let electronApp = null;
try {
  // Capture the real app before stubbing Electron for the imported services.
  // Under ordinary Node this resolves to the package path (or is unavailable).
  const runtime = require('electron');
  if (runtime && runtime.app && typeof runtime.app.exit === 'function') electronApp = runtime.app;
} catch {}

function hardExit(code) {
  if (electronApp) {
    electronApp.exit(code);
    return;
  }
  process.exit(code);
}

Module._load = function loadWithElectronStub(request, parent, isMain) {
  if (request === 'electron') {
    return { app: { isPackaged: false, getPath: () => scratchRoot, getAppPath: () => root } };
  }
  return originalLoad.apply(this, arguments);
};

let passed = 0;
function pass(name) {
  passed += 1;
  console.log(`PASS ${name}`);
}
function executable(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter(line => !/^\s*(\/\/|\*)/.test(line)).join('\n');
}

const readSource = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const receiptSource = readSource('src/services/import-receipt-service.ts');
const labelsSource = readSource('src/renderer/human-labels.js');
const historianSource = readSource('src/services/historian-import-service.ts');
const limsSource = readSource('src/services/lims-import-service.ts');
const labReportSource = readSource('src/services/lab-report-service.ts');
const rebindSource = readSource('src/services/historian-rebind-service.ts');
const compactWriterSource = readSource('src/services/historian-compact-observation-writer.ts');

// J14-1: a real imported file receives the named receipt origin.
{
  const exec = executable(receiptSource);
  assert.match(exec, /export const IMPORT_DATA_ORIGIN = 'IMPORTED'/, 'J14_1_NAMED_IMPORT_RECEIPT_ORIGIN');
  assert.match(exec, /originArgs = hasOriginCol \? \[IMPORT_DATA_ORIGIN\]/, 'J14_1_RECEIPT_INSERT_WRITES_ORIGIN');
  assert.match(exec, /data_origin/, 'J14_1_RECEIPT_SCHEMA_COLUMN');
  pass('J14_1_IMPORT_ORIGIN_IS_STORED_ON_RECEIPT');
}

// J14-2: absence of the optional source column on a pre-migration database remains
// a receipt compatibility behavior; it does not change the v119 read model.
{
  const exec = executable(receiptSource);
  assert.match(exec, /hasOriginCol = batchColumns\.includes\('data_origin'\)/, 'J14_2_OPTIONAL_RECEIPT_COLUMN_CHECK');
  assert.match(exec, /hasOriginCol \? ', data_origin' : ''/, 'J14_2_OPTIONAL_RECEIPT_COLUMN_FALLBACK');
  pass('J14_2_OLD_RECEIPT_SCHEMA_FALLBACK_REMAINS');
}

// J14-3: compact facts do not duplicate receipt provenance into a retired sample
// projection. The contribution/source tables carry receipt IDs; the writer never
// invents a second per-reading data_origin value.
{
  const exec = executable(compactWriterSource);
  const sql = exec.match(/insertObservation:\s*prepare\(db,'([^']+)'\)/);
  assert(sql, 'J14_3_COMPACT_CANONICAL_INSERT_EXISTS');
  assert.match(sql[1], /historian_observations\(field_id,sampled_second,value\)/, 'J14_3_COMPACT_FACT_COLUMNS');
  assert.doesNotMatch(sql[1], /data_origin|batch_id|observation_id/, 'J14_3_FACT_HAS_NO_DUPLICATE_RECEIPT_OR_ROW_ID');
  assert.match(exec, /historian_observation_contributions/, 'J14_3_VALUE_CANDIDATES_RETAIN_RECEIPT_FACTS');
  assert.match(exec, /historian_observation_sources/, 'J14_3_CANONICAL_SOURCE_RECEIPTS_RETAINED');
  assert.doesNotMatch(exec, /historian_samples/, 'J14_3_RETIRED_SAMPLE_PROJECTION_NOT_USED');
  pass('J14_3_RECEIPT_IS_ORIGIN_AUTHORITY_FOR_COMPACT_FACTS');
}

// J14-4: stable identity is the product key, not an invented durable observation ID.
{
  const exec = executable(compactWriterSource);
  assert.match(exec, /interface ObservationKey\s*\{\s*fieldId:\s*number;\s*sampledSecond:\s*number\s*\}/,
    'J14_4_FIELD_AND_SECOND_ARE_CANONICAL_KEY');
  assert.match(exec, /observationKeyToken\s*=\s*\(key:\s*ObservationKey\)(?:\s*:\s*string)?\s*=>\s*`\$\{key\.fieldId\}:\$\{key\.sampledSecond\}`/,
    'J14_4_STABLE_KEY_TOKEN');
  assert.doesNotMatch(exec, /observation_id|historian_samples/, 'J14_4_NO_RETIRED_ROW_ID');
  pass('J14_4_FIELD_SECOND_IDENTITY_REPLACES_SAMPLE_IDENTITY');
}

// J14-5: the receipt origin remains displayable in the user-facing enum.
{
  const value = executable(receiptSource).match(/export const IMPORT_DATA_ORIGIN = '(\w+)'/)[1];
  const enumBlock = labelsSource.match(/dataOrigin:\s*\{([\s\S]*?)\},/);
  assert(enumBlock, 'J14_5_DATA_ORIGIN_ENUM_EXISTS');
  assert(new RegExp('\\b' + value + '\\s*:').test(enumBlock[1]), `J14_5_${value}_LABEL_EXISTS`);
  assert.match(enumBlock[1], /SYNTHETIC_DEMO\s*:/, 'J14_5_SYNTHETIC_ORIGIN_LABEL_EXISTS');
  pass('J14_5_RECEIPT_ORIGINS_HAVE_USER_LABELS');
}

function main() {
  fs.mkdirSync(scratchRoot, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(scratchRoot, 'j14-v119-'));
  const dbPath = path.join(tempDir, 'j14.db');
  const { initDatabase, closeDatabase } = require(path.join(root, 'dist/main/database'));
  let db;
  try {
    db = initDatabase(dbPath);
    const packService = require(path.join(root, 'dist/services/industry-pack-service'));
    for (const packFile of ['fcc.cgpack', 'needle-coke-demo.cgpack']) {
      const parsed = packService.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs', packFile), 'utf8'));
      packService.importPack(db, { manifest: parsed.manifest, payload: parsed.payload },
        { strategy: 'skip', packId: parsed.manifest.pack_id });
    }
    const processRow = db.prepare("SELECT process_code FROM process_defs WHERE process_code='fcc'").get();
    const needleField = db.prepare(`SELECT field_code FROM field_dictionary WHERE process_code='needle_coke'
      ORDER BY field_code LIMIT 1`).get();
    assert(processRow && needleField, 'J14 fixture requires registered FCC and needle-coke packs');

    const receiptService = require(path.join(root, 'dist/services/import-receipt-service'));
    const seedCanonical = require(path.join(root, 'test/helpers/canonical-historian-fixture'));
    const { createProcessHistorianReader, createDemoHistorianReader } = require(path.join(root, 'dist/services/authorized-historian-reader'));
    const { isEngineAdmittedOrigin } = require(path.join(root, 'dist/services/ml-engine-contract'));
    const demoDataService = require(path.join(root, 'dist/services/demo-data-service')).demoDataService;
    const fieldCode = 'fcc_cat_to_oil';
        const at = offset => `2026-10-19T10:00:${String(offset).padStart(2, '0')}`;
    let receiptIndex = 0;
    function addReceipt({ label, processCode = 'fcc', field = fieldCode, sampledAt, value, origin = 'IMPORTED', packId = null }) {
      const name = `j14-v119-${processCode}-${label}-${++receiptIndex}`;
      const batchId = receiptService.writeImportReceipt({
        fileName: `${name}.csv`, fileSha256: crypto.createHash('sha256').update(name).digest('hex'),
        rowCount: 1, timeFrom: sampledAt, timeTo: sampledAt, status: 'imported', importedBy: 'J14 v119 gate',
        processCode, sourceDeclaredBy: 'J14 v119 gate', sourceDeclaredAt: '2026-10-19T00:00:00.000Z',
      }, db);
      db.prepare('UPDATE historian_import_batches SET data_origin=?,pack_id=? WHERE batch_id=?').run(origin, packId, batchId);
      seedCanonical(db, { batchId, processCode, fieldCode: field, origin, readings: [{ sampledAt, value }] });
      const stored = db.prepare('SELECT process_code,data_origin,pack_id FROM historian_import_batches WHERE batch_id=?').get(batchId);
      assert.equal(stored.process_code, processCode, 'J14 fixture receipt process is explicit');
      assert.equal(stored.data_origin, origin, 'J14 fixture origin remains on its receipt');
      assert.equal(stored.pack_id, packId, 'J14 fixture pack is explicit');
      return batchId;
    }
    function fieldRead(reader, field, start, end = start) {
      return reader.readFieldSeries({ fieldCode: field, start, end, pageSize: 100 });
    }

    // J14-6: real imported receipt origin is available from its source receipt in the
    // canonical reader; no physical historian_samples data_origin copy is required.
    const importedA = addReceipt({ label: 'import-a', sampledAt: at(0), value: 10, origin: 'IMPORTED' });
    const importedB = addReceipt({ label: 'import-b-same', sampledAt: at(1), value: 20, origin: 'IMPORTED' });
    const importReader = createProcessHistorianReader(db, { processCode: 'fcc', purpose: 'training' });
    const importedPoint = fieldRead(importReader, fieldCode, at(0));
    assert.equal(importedPoint.points.length, 1, 'J14_6_IMPORTED_RECEIPT_POINT_VISIBLE_TO_TRAINING');
    assert.deepEqual(importedPoint.points[0].sources.map(source => source.receiptId), [importedA],
      'J14_6_CANONICAL_FACT_SOURCE_IS_IMPORTED_RECEIPT');
    assert.equal(db.prepare('SELECT data_origin FROM historian_import_batches WHERE batch_id=?').get(importedA).data_origin, 'IMPORTED');
    pass('J14_6_IMPORTED_RECEIPT_ORIGIN_FOLLOWS_CANONICAL_SOURCE');

    // J14-7: no synthetic or unknown origin reaches ordinary training. The explicit
    // server demo reader admits only the exact process+pack+known-synthetic receipt;
    // the actual cleanup service removes that pack's contributions while preserving
    // another synthetic pack and unmarked imported/legacy receipts.
    const targetPack = 'j14-synthetic-target';
    const otherPack = 'j14-synthetic-other';
    const targetSynthetic = addReceipt({ label: 'target-demo', sampledAt: at(2), value: 30, origin: 'SYNTHETIC_DEMO', packId: targetPack });
    const otherSynthetic = addReceipt({ label: 'other-demo', sampledAt: at(3), value: 40, origin: 'V65_SYNTHETIC_DEMO', packId: otherPack });
    const legacy = addReceipt({ label: 'legacy', sampledAt: at(4), value: 50, origin: 'LEGACY_EXISTING' });
    const crossProcess = addReceipt({ label: 'same-pack-other-process', processCode: 'needle_coke', field: needleField.field_code,
      sampledAt: at(5), value: 60, origin: 'SYNTHETIC_DEMO', packId: targetPack });
    const allFcc = fieldRead(createProcessHistorianReader(db, { processCode: 'fcc', purpose: 'training' }), fieldCode, at(0), at(4));
    assert.deepEqual(allFcc.points.map(point => point.sources[0].receiptId), [importedA, importedB],
      'J14_7_ORDINARY_TRAINING_ADMITS_IMPORTED_ONLY');
    assert.ok(allFcc.counts.excludedIneligibleOrigin >= 3, 'J14_7_SYNTHETIC_AND_LEGACY_EXCLUSION_COUNT');
    assert.equal(isEngineAdmittedOrigin('SYNTHETIC_DEMO'), false, 'J14_7_SYNTHETIC_REMAINS_ENGINE_INELIGIBLE');
    assert.equal(isEngineAdmittedOrigin('V65_SYNTHETIC_DEMO'), false, 'J14_7_V65_SYNTHETIC_REMAINS_ENGINE_INELIGIBLE');

    const demoReader = createDemoHistorianReader(db, { processCode: 'fcc', packId: targetPack, purpose: 'training' });
    assert.deepEqual(demoReader.allowedBatchIds, [targetSynthetic], 'J14_7_DEMO_READER_BINDS_EXACT_PROCESS_AND_PACK');
    assert.ok(!demoReader.allowedBatchIds.includes(crossProcess), 'J14_7_DEMO_READER_REJECTS_CROSS_PROCESS_RECEIPT');
    const targetPoint = fieldRead(demoReader, fieldCode, at(2));
    assert.deepEqual(targetPoint.points.map(point => point.sources[0].receiptId), [targetSynthetic],
      'J14_7_EXPLICIT_DEMO_TRAINING_READS_ONLY_ITS_PACK');
    assert.ok(!demoReader.allowedBatchIds.includes(legacy), 'J14_7_UNKNOWN_OR_LEGACY_ORIGIN_NOT_ADMITTED');

    demoDataService.clearSyntheticSeedData(targetPack);
    assert.equal(db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(targetSynthetic), undefined,
      'J14_7_TARGET_SYNTHETIC_RECEIPT_CLEARED');
    assert.equal(db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(crossProcess), undefined,
      'J14_7_ALL_TARGET_PACK_RECEIPTS_CLEARED');
    assert.ok(db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(otherSynthetic),
      'J14_7_OTHER_SYNTHETIC_PACK_PRESERVED');
    assert.ok(db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(importedA),
      'J14_7_IMPORTED_RECEIPT_PRESERVED');
    assert.ok(db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(legacy),
      'J14_7_UNMARKED_LEGACY_RECEIPT_PRESERVED');
    assert.equal(fieldRead(createDemoHistorianReader(db, { processCode: 'fcc', packId: targetPack, purpose: 'receipt' }),
      fieldCode, at(2)).points.length, 0, 'J14_7_TARGET_CANONICAL_SOURCE_REMOVED');
    assert.equal(fieldRead(createDemoHistorianReader(db, { processCode: 'fcc', packId: otherPack, purpose: 'receipt' }),
      fieldCode, at(3)).points.length, 1, 'J14_7_OTHER_PACK_CANONICAL_SOURCE_RETAINED');
    pass('J14_7_ORIGIN_ADMISSION_PROCESS_PACK_AND_CLEANUP_SCOPE');

    // J14-8: derived steady-state metadata still inherits its source from the receipt.
    const historianExec = executable(historianSource);
    const steadyInsert = historianExec.match(/INSERT INTO steady_state_windows[\s\S]*?`\);/);
    assert(steadyInsert, 'J14_8_STEADY_WINDOW_INSERT_EXISTS');
    assert.match(steadyInsert[0], /data_origin/, 'J14_8_STEADY_WINDOW_STORES_SOURCE_ORIGIN');
    assert.match(steadyInsert[0], /SELECT data_origin FROM historian_import_batches WHERE batch_id\s*=\s*\?/,
      'J14_8_STEADY_WINDOW_INHERITS_RECEIPT_ORIGIN');
    assert.doesNotMatch(steadyInsert[0], /'IMPORTED'/, 'J14_8_STEADY_WINDOW_DOES_NOT_HARDCODE_IMPORTED');
    pass('J14_8_STEADY_WINDOW_ORIGIN_IS_RECEIPT_DERIVED');

    // H1: current source-specific writers preserve a receipt ID through the one compact
    // writer path; none writes the retired projection or a duplicate point-level origin.
    for (const [name, source, requirements] of [
      ['LIMS', limsSource, [/writeImportReceipt/, /ingestObservations/]],
      ['lab report', labReportSource, [/writeRawColumn/, /deriveReceiptFields/]],
      ['mapping rebind', rebindSource, [/deriveReceiptFields/, /createProcessHistorianReader/]],
    ]) {
      const exec = executable(source);
      for (const requirement of requirements) assert.match(exec, requirement, `H1_${name}_USES_RECEIPT_BOUND_PATH_${requirement}`);
      assert.doesNotMatch(exec, /historian_samples/, `H1_${name}_DOES_NOT_WRITE_RETIRED_SAMPLE_PROJECTION`);
      pass(`H1_${name.toUpperCase().replace(/\W+/g, '_')}_SOURCE_PATH_IS_RECEIPT_SCOPED`);
    }

    // H1 runtime: mapping re-derivation through the real raw layer keeps the same
    // imported receipt as the canonical source and cannot stamp a second origin.
    const rebindReceipt = addReceipt({ label: 'mapping-rederive', sampledAt: at(6), value: 70, origin: 'IMPORTED' });
    const rawLayer = require(path.join(root, 'dist/services/historian-raw-layer'));
    const rawTag = 'J14-REBIND-CAT';
    rawLayer.writeRawColumn(db, rebindReceipt, { tag: rawTag, columnIndex: 50 }, [{ sampledAt: at(6), value: 71 }]);
    db.transaction(() => rawLayer.deriveReceiptFields(db, rebindReceipt, {
      byTag: new Map([[rawTag, { field_code: fieldCode, scale: 1, offset: 0 }]]), ignored: new Set(),
    }, new Set([fieldCode])))();
    const reboundPoint = fieldRead(createProcessHistorianReader(db, { processCode: 'fcc', purpose: 'training' }), fieldCode, at(6));
    assert.deepEqual(reboundPoint.points.map(point => point.sources[0].receiptId), [rebindReceipt],
      'H1_REDERIVED_POINT_RETAINS_OWN_RECEIPT_SOURCE');
    assert.equal(db.prepare('SELECT data_origin FROM historian_import_batches WHERE batch_id=?').get(rebindReceipt).data_origin,
      'IMPORTED', 'H1_REDERIVATION_DOES_NOT_REWRITE_RECEIPT_ORIGIN');
    pass('H1_MAPPING_REDERIVATION_PRESERVES_RECEIPT_PROVENANCE');

    assert.equal(passed, 12, `TC67-J14/H1 expected 12 checks, got ${passed}`);
    console.log(`TC67-J14/H1 v119 通过：${passed}/12`);
  } finally {
    try { closeDatabase(); } catch {}
    try { fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch {}
  }
}

let exitCode = 0;
try {
  main();
  if (process.env.J14_HARD_EXIT_NEGATIVE_CONTROL === '1') {
    assert.fail('J14_HARD_EXIT_NEGATIVE_CONTROL: deliberate failure after all 12 business assertions');
  }
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  exitCode = 1;
} finally {
  Module._load = originalLoad;
}
hardExit(exitCode);
