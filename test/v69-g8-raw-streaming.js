'use strict';

/** G8 raw streaming resource gate; this is a bounded-data-flow check, not a 2 GiB scale gate. */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { app } = require('electron');

const root = process.env.COGNIG_REPO_ROOT || path.resolve(__dirname, '..');
const scratch = process.env.G8_RAW_SCRATCH || 'E:/CogniG-scratch/v69-g8-raw-streaming-20261018';
const resolvedScratch = path.resolve(scratch);
if (!resolvedScratch.toLowerCase().startsWith('e:\\cognig-scratch\\'))
  throw new Error(`G8 raw scratch must stay under E:\\CogniG-scratch: ${resolvedScratch}`);
process.env.TEMP = resolvedScratch;
process.env.TMP = resolvedScratch;
const logFile = path.join(scratch, `raw-streaming-${process.env.G8_RAW_MUTATION || 'normal'}-${process.pid}.log`);
const mutation = process.env.G8_RAW_MUTATION === 'materialize';
let passed = 0;
let failed = 0;
function log(message) {
  fs.appendFileSync(logFile, `${message}\n`);
  console.log(message);
}
function check(name, action) {
  try { action(); passed += 1; log(`PASS ${name}`); }
  catch (error) { failed += 1; log(`FAIL ${name}: ${error && error.stack || error}`); }
}

// Mutation probe compiles only the current dist module in memory; no source or dist file is written.
if (mutation) {
  const originalExtension = Module._extensions['.js'];
  Module._extensions['.js'] = function(loadModule, filename) {
    if (path.resolve(filename) !== path.join(root, 'dist/services/historian-raw-layer.js'))
      return originalExtension(loadModule, filename);
    const originalSource = fs.readFileSync(filename, 'utf8');
    let replaced = 0;
    const mutatedSource = originalSource.replace(/const rows = \(function\* \(\) \{([\s\S]*?)\}\)\(\);/, (_all, body) => {
      replaced += 1;
      return `const rows = [...(function* () {${body}})()];`;
    });
    if (replaced !== 1) throw new Error(`G8_RAW_MUTATION_ANCHOR expected=1 actual=${replaced}`);
    loadModule._compile(mutatedSource, filename);
    log('MUTATION G8_RAW_ROWS_MATERIALIZED_IN_MEMORY');
  };
}

fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(logFile, 'START\n');
app.whenReady().then(() => {
  fs.mkdirSync(scratch, { recursive: true });
  const userData = path.join(scratch, `userdata-${mutation ? 'mutated' : 'normal'}-${process.pid}`);
  const resolvedUserData = path.resolve(userData);
  if (!resolvedUserData.toLowerCase().startsWith(resolvedScratch.toLowerCase() + path.sep))
    throw new Error(`G8 raw userData must stay under scratch: ${resolvedUserData}`);
  fs.mkdirSync(userData, { recursive: true });
  app.setPath('temp', resolvedScratch);
  app.setPath('userData', userData);
  check('G8_RAW_RUNTIME_PATHS_STAY_IN_SCRATCH', () => {
    assert.equal(path.resolve(process.env.TEMP).toLowerCase(), resolvedScratch.toLowerCase());
    assert.equal(path.resolve(process.env.TMP).toLowerCase(), resolvedScratch.toLowerCase());
    assert.equal(path.resolve(app.getPath('temp')).toLowerCase(), resolvedScratch.toLowerCase());
    assert.equal(path.resolve(app.getPath('userData')).toLowerCase(), resolvedUserData.toLowerCase());
  });
  const database = require(path.join(root, 'dist/main/database'));
  const db = database.initDatabase(path.join(userData, 'raw-streaming.db'));
  try {
    const packService = require(path.join(root, 'dist/services/industry-pack-service'));
    const pack = packService.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packService.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });

    // Install the SQL observer before loading the derivation module so cached writer statements are observed too.
    const originalPrepare = db.prepare.bind(db);
    const events = [];
    db.prepare = sql => {
      const statement = originalPrepare(sql);
      const normalized = String(sql).replace(/\s+/g, ' ').trim().toLowerCase();
      const rawRead = normalized.includes('from historian_raw_blocks') && normalized.includes('limit 1');
      const canonicalInsert = normalized.startsWith('insert into historian_observations(');
      if (!rawRead && !canonicalInsert) return statement;
      return new Proxy(statement, {
        get(target, property) {
          const value = Reflect.get(target, property, target);
          if (property === 'get' && rawRead) return (...args) => {
            const row = target.get(...args);
            if (row) events.push({ type: 'raw-block-read', blockSeq: row.block_seq });
            return row;
          };
          if (property === 'run' && canonicalInsert) return (...args) => {
            const result = target.run(...args);
            events.push({ type: 'canonical-insert', changes: result.changes });
            return result;
          };
          return typeof value === 'function' ? value.bind(target) : value;
        }
      });
    };

    const receiptService = require(path.join(root, 'dist/services/import-receipt-service'));
    const raw = require(path.join(root, 'dist/services/historian-raw-layer'));
    const { RAW_BLOCK_MAX } = raw;
    const fieldCode = 'fcc_cat_to_oil';
    const tag = 'FCC-CAT-TO-OIL-STREAM';
    const now = new Date().toISOString();
    const makeReceipt = name => {
      const batchId = receiptService.writeImportReceipt({
        fileName: `${name}.csv`, fileSha256: crypto.createHash('sha256').update(name).digest('hex'),
        rowCount: 2 * RAW_BLOCK_MAX + 17,
        timeFrom: '2026-10-01T00:00:00', timeTo: '2026-10-02T12:00:00', status: 'imported',
        importedBy: 'G8 raw streaming gate', processCode: 'fcc', sourceDeclaredBy: 'gate',
        sourceDeclaredAt: now, dataOrigin: 'IMPORTED'
      }, db);
      originalPrepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES(?,'IMPORT',?)")
        .run(batchId, now);
      return batchId;
    };
    const buildReadings = (count, startOffsetSeconds = 0) => (function* () {
      const base = Date.UTC(2026, 9, 1, 0, 0, 0) + startOffsetSeconds * 1000;
      for (let index = 0; index < count; index += 1) {
        yield { sampledAt: new Date(base + index * 1000).toISOString().slice(0, 19), value: 4 + index / 1_000_000 };
      }
    })();
    const mainReceipt = makeReceipt('g8-raw-streaming-main');
    const rowCount = 2 * RAW_BLOCK_MAX + 17;
    assert.equal(raw.writeRawColumn(db, mainReceipt, { tag, columnIndex: 0 }, buildReadings(rowCount)), 3,
      'fixture must cover three immutable raw blocks');
    const binding = { byTag: new Map([[tag, { field_code: fieldCode, scale: 1, offset: 0 }]]), ignored: new Set() };

    events.length = 0;
    db.transaction(() => raw.deriveReceiptFields(db, mainReceipt, binding, new Set([fieldCode])))();
    const observed = events.slice();
    const rawReadEvents = observed.filter(event => event.type === 'raw-block-read');
    const insertPositions = observed.map((event, index) => event.type === 'canonical-insert' ? index : -1).filter(index => index >= 0);
    const lastRawReadPosition = observed.reduce((last, event, index) => event.type === 'raw-block-read' ? index : last, -1);
    const firstInsertPosition = insertPositions[0] ?? -1;
    check('G8_RAW_DERIVATION_WRITES_BEFORE_ALL_BLOCKS_ARE_READ', () => {
      assert.equal(rawReadEvents.length, 3, `expected 3 block fetches, saw ${rawReadEvents.length}`);
      assert.equal(new Set(rawReadEvents.map(event => event.blockSeq)).size, 3, 'each block must be fetched exactly once');
      assert.ok(firstInsertPosition >= 0, 'no canonical INSERT observed');
      assert.ok(firstInsertPosition < lastRawReadPosition,
        `first canonical INSERT at event ${firstInsertPosition}; last raw block read at ${lastRawReadPosition}`);
    });

    const field = originalPrepare('SELECT field_id FROM historian_field_keys WHERE field_code=?').get(fieldCode);
    const canonical = originalPrepare(`SELECT COUNT(*) AS n,MIN(sampled_second) AS first_second,MAX(sampled_second) AS last_second,
      MIN(value) AS min_value,MAX(value) AS max_value FROM historian_observations WHERE field_id=?`).get(field.field_id);
    const sourceCounts = originalPrepare(`SELECT COUNT(*) AS n,COUNT(DISTINCT sampled_second) AS distinct_n,
      COUNT(DISTINCT batch_id) AS receipt_n FROM historian_observation_sources WHERE field_id=?`).get(field.field_id);
    const rawHashes = originalPrepare(`SELECT block_seq,n,payload,payload_sha256 FROM historian_raw_blocks
      WHERE batch_id=? ORDER BY block_seq`).all(mainReceipt);
    check('G8_RAW_CANONICAL_SOURCES_AND_RAW_HASHES_MATCH', () => {
      assert.equal(canonical.n, rowCount);
      assert.equal(sourceCounts.n, rowCount);
      assert.equal(sourceCounts.distinct_n, rowCount);
      assert.equal(sourceCounts.receipt_n, 1);
      assert.equal(canonical.min_value, 4);
      assert.equal(canonical.max_value, 4 + (rowCount - 1) / 1_000_000);
      assert.equal(rawHashes.length, 3);
      assert.deepEqual(rawHashes.map(row => row.n), [RAW_BLOCK_MAX, RAW_BLOCK_MAX, 17]);
      for (const row of rawHashes) assert.equal(crypto.createHash('sha256').update(row.payload).digest('hex'), row.payload_sha256,
        `raw block ${row.block_seq} hash must match its payload`);
    });

    const rollbackReceipt = makeReceipt('g8-raw-streaming-rollback');
    const rollbackTag = 'FCC-CAT-TO-OIL-ROLLBACK';
    raw.writeRawColumn(db, rollbackReceipt, { tag: rollbackTag, columnIndex: 0 }, buildReadings(RAW_BLOCK_MAX + 5, rowCount + 10));
    const rollbackBinding = { byTag: new Map([[rollbackTag, { field_code: fieldCode, scale: 1, offset: 0 }]]), ignored: new Set() };
    originalPrepare('CREATE TABLE g8_raw_insert_counter(n INTEGER NOT NULL)').run();
    originalPrepare('INSERT INTO g8_raw_insert_counter(n) VALUES(0)').run();
    originalPrepare(`CREATE TRIGGER g8_raw_fail_after_partial BEFORE INSERT ON historian_observations
      WHEN NEW.field_id=${Number(field.field_id)} BEGIN
        UPDATE g8_raw_insert_counter SET n=n+1;
        SELECT CASE WHEN (SELECT n FROM g8_raw_insert_counter)=5 THEN RAISE(ABORT,'G8_RAW_INJECTED_AFTER_PARTIAL_WRITES') END;
      END`).run();
    let rollbackError;
    try { db.transaction(() => raw.deriveReceiptFields(db, rollbackReceipt, rollbackBinding, new Set([fieldCode])))(); }
    catch (error) { rollbackError = error; }
    originalPrepare('DROP TRIGGER g8_raw_fail_after_partial').run();
    const rollbackFacts = originalPrepare(`SELECT COUNT(*) AS n FROM historian_observation_contributions
      WHERE batch_id=?`).get(rollbackReceipt).n;
    const attemptedInserts = originalPrepare('SELECT n FROM g8_raw_insert_counter').get().n;
    check('G8_RAW_DERIVATION_ROLLS_BACK_PARTIAL_CANONICAL_WRITES', () => {
      assert.ok(rollbackError && /G8_RAW_INJECTED_AFTER_PARTIAL_WRITES/.test(rollbackError.message), 'trigger failure must escape after four preceding inserts');
      assert.equal(attemptedInserts, 0, 'transaction must roll back both preceding canonical writes and trigger counter changes');
      assert.equal(rollbackFacts, 0, `rollback receipt left ${rollbackFacts} contribution rows`);
      assert.equal(originalPrepare('SELECT COUNT(*) AS n FROM historian_raw_blocks WHERE batch_id=?').get(rollbackReceipt).n, 2,
        'immutable raw blocks must survive canonical transaction rollback');
    });
  } finally {
    try { database.closeDatabase(); } catch { /* database may already be closed */ }
    if (resolvedUserData.toLowerCase().startsWith(resolvedScratch.toLowerCase() + path.sep))
      fs.rmSync(resolvedUserData, { recursive: true, force: true });
  }
  log(`V69_G8_RAW_STREAMING passed=${passed} failed=${failed} total=4 mutation=${mutation ? 'materialize' : 'none'}`);
  fs.writeFileSync(path.join(scratch, `raw-streaming-${mutation ? 'mutated' : 'normal'}.exit`), String(failed ? 1 : 0));
  app.exit(failed ? 1 : 0);
}).catch(error => {
  log(`FATAL ${error && error.stack || error}`);
  fs.writeFileSync(path.join(scratch, `raw-streaming-${mutation ? 'mutated' : 'normal'}.exit`), '1');
  app.exit(1);
});
