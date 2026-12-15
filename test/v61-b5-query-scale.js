'use strict';

/* V6.1 B5 scale regression, migrated to the v119 canonical historian read port. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-b5-query-'));
let database;
const QUERY_SAMPLES = 1_000_000;
const QUERY_RECEIPTS = 5;
const QUERY_FIELDS = 20;
const MAX_QUERY_MS = 1_500;

function medianMs(runs, fn) {
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const started = process.hrtime.bigint();
    fn();
    samples.push(Number(process.hrtime.bigint() - started) / 1e6);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

function recordingDatabase(db, captured) {
  return {
    transaction: fn => db.transaction(fn),
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        all(...params) { captured.push({ sql, params }); return statement.all(...params); },
        get(...params) { captured.push({ sql, params }); return statement.get(...params); },
      };
    },
  };
}

function capturedObservationQuery(captured) {
  const query = captured.find(item => /\b(?:FROM|JOIN) historian_observations o\b/.test(item.sql)
    && item.sql.includes('historian_observation_contributions'));
  assert(query, '统一读口必须实际执行带来源证明的规范观测查询');
  return query;
}

function explain(db, query) {
  return db.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all(...query.params).map(row => row.detail).join(' | ');
}

async function main() {
  app.setPath('userData', testDir);
  await app.whenReady();
  database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(testDir, 'b5-query.db'));
  const db = database.getDatabase();

  db.prepare("INSERT OR REPLACE INTO process_defs (process_code,process_name) VALUES ('B5-PC','B5 工艺')").run();
  const fieldCodes = [];
  for (let i = 1; i <= QUERY_FIELDS; i++) {
    const code = `b5_scale_f${i}`;
    fieldCodes.push(code);
    db.prepare(`INSERT OR REPLACE INTO field_dictionary
      (field_code,field_name,unit,field_category,process_code) VALUES (?,?,?,?,?)`)
      .run(code, `B5 规模字段 ${i}`, 'C', 'process', 'B5-PC');
  }

  const receiptIds = [];
  const importedAt = '2026-07-30T00:00:00';
  const { writeImportReceipt } = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
  for (let i = 0; i < QUERY_RECEIPTS; i++) {
    const id = writeImportReceipt({
      fileName: `b5-scale-${i}.csv`,
      fileSha256: require('node:crypto').createHash('sha256').update(`b5-scale-${i}`).digest('hex'),
      rowCount: QUERY_SAMPLES / QUERY_RECEIPTS,
      timeFrom: '2026-01-01T00:00:00', timeTo: '2026-01-01T13:53:19',
      status: 'imported', importedBy: 'b5-scale', processCode: 'B5-PC',
      sourceDeclaredBy: 'b5-scale', sourceDeclaredAt: importedAt,
    }, db);
    db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,reason,created_at)
      VALUES (?,'IMPORT',?)`).run(id, importedAt);
    receiptIds.push(id);
  }

  // Keep the full 1,000,000-point production-shaped corpus. CTE bulk writes avoid a million JS/native crossings.
  const perField = QUERY_SAMPLES / QUERY_FIELDS;
  const baseSecond = Date.UTC(2026, 0, 1, 0, 0, 0) / 1000;
  const insertBulk = db.transaction(() => {
    for (let f = 0; f < fieldCodes.length; f++) {
      const field = db.prepare('SELECT field_id FROM historian_field_keys WHERE field_code=?').get(fieldCodes[f]);
      const fieldId = field ? Number(field.field_id) : Number(db.prepare('INSERT INTO historian_field_keys(field_code) VALUES (?)').run(fieldCodes[f]).lastInsertRowid);
      const batchId = receiptIds[f % receiptIds.length];
      db.prepare(`WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM seq WHERE n+1<?)
        INSERT INTO historian_observations(field_id,sampled_second,value)
        SELECT ?,?+n,(n%1000)/10.0 FROM seq`).run(perField, fieldId, baseSecond);
      db.prepare(`WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM seq WHERE n+1<?)
        INSERT INTO historian_observation_sources(field_id,sampled_second,batch_id)
        SELECT ?,?+n,? FROM seq`).run(perField, fieldId, baseSecond, batchId);
      db.prepare(`WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM seq WHERE n+1<?)
        INSERT INTO historian_observation_contributions(field_id,sampled_second,batch_id,candidate_value)
        SELECT ?,?+n,?,(n%1000)/10.0 FROM seq`).run(perField, fieldId, baseSecond, batchId);
    }
  });
  insertBulk();
  const totalSamples = db.prepare('SELECT COUNT(*) AS n FROM historian_observations').get().n;
  assert.strictEqual(totalSamples, QUERY_SAMPLES, 'TC61-SCALE-006: current canonical store must retain the full million-point scale');
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_observation_sources').get().n, QUERY_SAMPLES,
    'TC61-SCALE-006: every point must retain its source receipt fact');
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_observation_contributions').get().n, QUERY_SAMPLES,
    'TC61-SCALE-006: every point must retain its candidate contribution fact');
  assert.strictEqual(db.prepare('SELECT COUNT(DISTINCT batch_id) AS n FROM historian_observation_sources').get().n, QUERY_RECEIPTS);
  assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sqlite_stat1'").get(),
    'TC61-SCALE-006: production baseline must not preload planner statistics');
  assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_samples'").get(),
    'TC61-SCALE-006: retired projection must stay absent');
  console.log(`✓ TC61-SCALE-006 ${totalSamples} canonical points / ${QUERY_RECEIPTS} receipts, full source and contribution facts`);

  const { HistorianFieldReadService } = require(path.join(root, 'dist', 'services', 'historian-field-read-service'));
  const Adapter = require(path.join(root, 'dist', 'services', 'historian-field-read-compact-adapter')).HistorianFieldReadSqliteAdapter;
  const captured = [];
  const reader = new HistorianFieldReadService(new Adapter(recordingDatabase(db, captured)));
  const start = '2026-01-01T02:00:00';
  const end = '2026-01-01T03:00:00';
  const allowedBatchIds = receiptIds;

  const processResult = reader.readProcessWindow({ processCode: 'B5-PC', purpose: 'task', allowedBatchIds, start, end, pageSize: 500 });
  assert(processResult.points.length > 0, 'TC61-SCALE-007: canonical process window must return points');
  const processQuery = capturedObservationQuery(captured);
  const processPlan = explain(db, processQuery);
  assert(/SEARCH o USING PRIMARY KEY/.test(processPlan), `TC61-SCALE-007: unified process-window read must range-search the clustered key: ${processPlan}`);
  assert(!/SCAN o\b/.test(processPlan), `TC61-SCALE-007: canonical process-window read regressed to observation scan: ${processPlan}`);
  const windowMs = medianMs(5, () => reader.readProcessWindow({ processCode: 'B5-PC', purpose: 'task', allowedBatchIds, start, end, pageSize: 500 }));
  assert(windowMs <= MAX_QUERY_MS, `TC61-SCALE-007: unified process-window page median ${windowMs.toFixed(1)}ms > ${MAX_QUERY_MS}ms`);
  console.log(`✓ TC61-SCALE-007 unified process window uses clustered-key range search, median ${windowMs.toFixed(1)}ms`);

  captured.length = 0;
  const fieldResult = reader.readFieldSeries({ processCode: 'B5-PC', purpose: 'task', allowedBatchIds,
    fieldCode: fieldCodes[0], start, end, pageSize: 500 });
  assert(fieldResult.points.length > 0, 'TC61-SCALE-008: field/time read must return canonical points');
  const fieldQuery = capturedObservationQuery(captured);
  const fieldPlan = explain(db, fieldQuery);
  assert(/SEARCH o USING PRIMARY KEY/.test(fieldPlan), `TC61-SCALE-008: field/time read must search the clustered key: ${fieldPlan}`);
  assert(!/SCAN o\b/.test(fieldPlan), `TC61-SCALE-008: field/time read regressed to observation scan: ${fieldPlan}`);
  const fieldMs = medianMs(5, () => reader.readFieldSeries({ processCode: 'B5-PC', purpose: 'task', allowedBatchIds,
    fieldCode: fieldCodes[0], start, end, pageSize: 500 }));
  assert(fieldMs <= MAX_QUERY_MS, `TC61-SCALE-008: field/time page median ${fieldMs.toFixed(1)}ms > ${MAX_QUERY_MS}ms`);
  console.log(`✓ TC61-SCALE-008 unified field/time page uses clustered-key range search, median ${fieldMs.toFixed(1)}ms`);

  captured.length = 0;
  const batchId = receiptIds[1];
  const receiptInput = { processCode: 'B5-PC', purpose: 'receipt', allowedBatchIds, batchId, start, end, pageSize: 500 };
  const receiptResult = reader.readReceiptContribution(receiptInput);
  assert.equal(receiptResult.points.length, receiptInput.pageSize, 'TC61-SCALE-009: filter by receipt before applying the page limit');
  assert(receiptResult.points.every(point => point.receiptContributions.some(source => source.receiptId === batchId && source.supportsCanonical)),
    'TC61-SCALE-009: every returned point must carry the requested receipt’s contribution');
  const receiptQuery = capturedObservationQuery(captured);
  const receiptPlan = explain(db, receiptQuery);
  assert(/SEARCH o USING PRIMARY KEY/.test(receiptPlan), `TC61-SCALE-009: receipt read must range-search the clustered key: ${receiptPlan}`);
  assert(!/SCAN o\b/.test(receiptPlan), `TC61-SCALE-009: receipt read regressed to observation scan: ${receiptPlan}`);
  const receiptMs = medianMs(5, () => reader.readReceiptContribution(receiptInput));
  assert(receiptMs <= MAX_QUERY_MS, `TC61-SCALE-009: receipt-contribution page median ${receiptMs.toFixed(1)}ms > ${MAX_QUERY_MS}ms`);
  console.log(`✓ TC61-SCALE-009 unified receipt-contribution page is scoped and indexed, median ${receiptMs.toFixed(1)}ms`);

  // The v119 downgrade remains loss-blocked on real data; the empty drill proves reverse/remigration structure.
  const migration119 = require(path.join(root, 'dist', 'main', 'migrations', 'v119'));
  assert.throws(() => migration119.reverseV119ForTest(db), /v119 reverse/,
    'TC61-SCALE-010: downgrade must refuse to discard compact canonical facts');
  console.log('✓ TC61-SCALE-010 v119 reverse refuses the populated canonical store');

  const drillPath = path.join(testDir, 'b5-migration-drill.db');
  database.closeDatabase();
  database.initDatabase(drillPath);
  let drill = database.getDatabase();
  require('./domains/migration-reliability').reverseEvidenceFixturePacks(
    drill, require(path.join(root, 'dist', 'main', 'db-migrations')));
  migration119.reverseV119ForTest(drill);
  assert(!drill.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_field_keys'").get(),
    'TC61-SCALE-010: empty reverse must remove the compact field-key table');
  assert.deepStrictEqual(drill.prepare('PRAGMA table_info(historian_observations)').all().map(row => row.name),
    ['observation_id', 'field_code', 'sampled_at', 'value', 'created_at'],
    'TC61-SCALE-010: reverse must restore the legacy observation identity shape');
  assert(drill.prepare('PRAGMA table_info(historian_observation_sources)').all().some(row => row.name === 'observation_id'),
    'TC61-SCALE-010: reverse must restore source links to the legacy observation key');
  const legacyIndexNames = new Set(drill.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='historian_samples'").all().map(row => row.name));
  assert(legacyIndexNames.has('idx_hist_field_time') && legacyIndexNames.has('idx_hist_time') && legacyIndexNames.has('idx_hist_batch_time'),
    'TC61-SCALE-010: reverse drill must restore the historical table/index shape');
  drill.pragma('user_version = 118');
  database.closeDatabase();
  database.initDatabase(drillPath);
  drill = database.getDatabase();
  const latestMigration = require(path.join(root, 'dist', 'main', 'db-migrations')).LATEST_MIGRATION_VERSION;
  assert.strictEqual(drill.pragma('user_version', { simple: true }), latestMigration, 'TC61-SCALE-010: remigration must reach the current head');
  assert(drill.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_obs_second'").get(),
    'TC61-SCALE-010: remigration must restore the compact time index');
  assert(!drill.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_samples'").get(),
    'TC61-SCALE-010: remigration must retire the old projection again');
  console.log('✓ TC61-SCALE-010 empty v119 reverse/remigration preserves intended schema transition');
  console.log('V6.1 B5 query scale regression passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  try { if (database) database.closeDatabase(); } catch (_) {}
  try { fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) {}
  setTimeout(() => app.exit(process.exitCode || 0), 500);
});
