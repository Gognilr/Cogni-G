'use strict';

/** G11 v117 migration behavior on an isolated legacy-schema fixture reconstructed from empty v119. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const scratch = require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-luna-g11-20261017/migration');
let passed = 0;
let failed = 0;

function check(name, fn) {
  try { fn(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n${error && error.stack || error}`); }
}

function assertV117(db) {
  const cols = db.prepare('PRAGMA table_info(historian_observation_contributions)').all();
  assert.deepStrictEqual(cols.map(c => c.name), ['observation_id', 'batch_id', 'candidate_value']);
  assert.deepStrictEqual(cols.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name),
    ['observation_id', 'batch_id', 'candidate_value']);
  const indexes = db.prepare('PRAGMA index_list(historian_observation_contributions)').all();
  const batchIndex = indexes.find(i => i.name === 'idx_obs_contrib_batch');
  assert.ok(batchIndex, 'batch prefix index exists');
  assert.strictEqual(db.prepare('PRAGMA index_info(idx_obs_contrib_batch)').all()[0].name, 'batch_id');
  assert.strictEqual(db.prepare('PRAGMA foreign_key_list(historian_observation_contributions)').all().length, 2);
  assert.deepStrictEqual(db.prepare('PRAGMA foreign_key_list(historian_observation_conflicts)').all(), []);
}

function insertV116Evidence(db) {
  const now = '2026-10-17T00:00:00.000Z';
  db.prepare(`INSERT INTO historian_import_batches(file_name,file_sha256,row_count,imported_at)
    VALUES('g11-a.csv',?,1,?)`).run('a'.repeat(64), now);
  db.prepare(`INSERT INTO historian_import_batches(file_name,file_sha256,row_count,imported_at)
    VALUES('g11-b.csv',?,1,?)`).run('b'.repeat(64), now);
  const a = db.prepare('SELECT batch_id FROM historian_import_batches WHERE file_sha256=?').get('a'.repeat(64)).batch_id;
  const b = db.prepare('SELECT batch_id FROM historian_import_batches WHERE file_sha256=?').get('b'.repeat(64)).batch_id;
  const observationId = Number(db.prepare(`INSERT INTO historian_observations(field_code,sampled_at,value)
    VALUES('fcc_feed_preheat_temp','2026-06-01T00:00:00',200)`).run().lastInsertRowid);
  db.prepare('INSERT INTO historian_observation_sources(observation_id,batch_id) VALUES(?,?)').run(observationId, a);
  db.prepare(`INSERT INTO historian_observation_conflicts
    (field_code,sampled_at,existing_value,incoming_value,existing_batch,incoming_batch,status,resolved_by,resolved_at,resolution_note,created_at)
    VALUES('fcc_feed_preheat_temp','2026-06-01T00:00:00',200,210,?,?,'RESOLVED_KEEP','G11 test','2026-10-17T01:02:03.000Z','fixed audit bytes','2026-10-17T01:00:00.000Z')`)
    .run(a, b);
  return { a, b, observationId };
}

function conflictBytes(db) {
  return db.prepare('SELECT * FROM historian_observation_conflicts ORDER BY conflict_id').all();
}

app.whenReady().then(async () => {
  fs.mkdirSync(scratch, { recursive: true });
  const base = path.resolve(scratch).toLowerCase() + path.sep;
  const database = require(path.join(root, 'dist/main/database'));
  const migrations = require(path.join(root, 'dist/main/db-migrations'));
  const BetterSqlite = require('better-sqlite3');
  app.setPath('userData', path.join(scratch, 'userData'));
  const paths = ['fresh.db', 'failure.db'];
  for (const filename of paths) {
    const p = path.resolve(scratch, filename);
    if (!p.toLowerCase().startsWith(base)) throw new Error(`test DB path escaped scratch: ${p}`);
    try { fs.rmSync(p, { force: true }); } catch { /* absent */ }
  }

  try {
    // Fresh production initialization must finish at the registered compact v119 schema.
    let db = database.initDatabase(path.join(scratch, 'fresh.db'));
    check('G11_MIGRATION_FRESH_DATABASE_HAS_V117_SCHEMA', () => {
      assert.strictEqual(db.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION);
      require(path.join(root,'dist/main/migrations/v119')).verifyV119CompactHistorian(db);
      assert.deepStrictEqual(db.prepare('PRAGMA table_info(historian_observation_contributions)').all().map(c=>c.name),
        ['field_id','sampled_second','batch_id','candidate_value']);
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='historian_samples'").get().n,0);
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions').get().n, 0);
    });
    database.closeDatabase();

    // Reconstruct a synthetic v116 schema from the empty current schema. This drill is isolated
    // historical migration evidence; it never introduces a product compatibility/backfill path.
    db = database.initDatabase(path.join(scratch, 'failure.db'));
    database.closeDatabase();
    const failurePath = path.join(scratch, 'failure.db');
    db = new BetterSqlite(failurePath);
    migrations.reverseV119ForTest(db);
    migrations.reverseV117ForTest(db);
    db.pragma('user_version = 116');
    const original = insertV116Evidence(db);
    const originalConflict = conflictBytes(db);
    // Force failure after CREATE TABLE, at the next DDL statement; the runner must roll the whole package back.
    db.exec('CREATE INDEX idx_obs_contrib_batch ON historian_observations(sampled_at)');
    let migrationError;
    try { db.transaction(() => migrations.migrateV117ForTest(db))(); } catch (error) { migrationError = error; }
    check('G11_MIGRATION_FAILURE_ROLLS_BACK_TABLE_CONFLICT_SCHEMA_ROWS_AND_VERSION', () => {
      assert.ok(migrationError, 'injected v117 failure must surface');
      assert.strictEqual(migrationError.name, 'SqliteError', 'injected conflicting index must abort the v117 fixture transaction');
      assert.strictEqual(db.pragma('user_version', { simple: true }), 116);
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='historian_observation_contributions'").get().n, 0);
      assert.strictEqual(db.prepare('PRAGMA foreign_key_list(historian_observation_conflicts)').all().length, 2);
      assert.deepStrictEqual(conflictBytes(db), originalConflict, 'old conflict row must remain byte-equivalent');
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='index' AND name='idx_obs_contrib_batch'").get().n, 1,
        'failure-injection index itself remains after rollback');
      assert.ok(original.a < original.b && original.observationId > 0);
    });
    db.exec('DROP INDEX idx_obs_contrib_batch');
    db.transaction(() => migrations.migrateV117ForTest(db))();
    db.pragma('user_version = 117');
    const migratedConflict = conflictBytes(db);
    check('G11_MIGRATION_REENTRY_PRESERVES_EXISTING_FACTS', () => {
      db.transaction(() => migrations.migrateV117ForTest(db))();
      assertV117(db);
      assert.deepStrictEqual(conflictBytes(db), migratedConflict);
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_observation_sources').get().n, 1);
    });
    check('G11_MIGRATION_V116_FORWARD_PRESERVES_ROWS_WITHOUT_BACKFILL', () => {
      assert.strictEqual(db.pragma('user_version', { simple: true }), 117);
      assertV117(db);
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions').get().n, 0,
        'v117 must not manufacture contribution facts for pre-existing canonical/source rows');
      assert.deepStrictEqual(migratedConflict, originalConflict, 'resolved conflict must preserve every stored column');
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_observation_sources').get().n, 1);
      assert.strictEqual(db.prepare('SELECT value FROM historian_observations WHERE observation_id=?').get(original.observationId).value, 200);
    });

    // Refusal paths are atomic: candidate facts and then orphan history each block reverse with schema untouched.
    db.prepare(`INSERT INTO historian_observation_contributions(observation_id,batch_id,candidate_value) VALUES(?,?,?)`)
      .run(original.observationId, original.a, 200);
    let contributionError;
    try { migrations.reverseV117ForTest(db); } catch (error) { contributionError = error; }
    check('G11_MIGRATION_REVERSE_REFUSES_CONTRIBUTION_FACTS_ATOMICALLY', () => {
      assert.match(String(contributionError?.message), /contribution facts exist/);
      assert.strictEqual(db.pragma('user_version', { simple: true }), 117);
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions').get().n, 1);
      assertV117(db);
    });
    db.prepare('DELETE FROM historian_observation_contributions').run();
    db.prepare('UPDATE historian_observation_conflicts SET existing_batch=999999 WHERE conflict_id=?')
      .run(migratedConflict[0].conflict_id);
    let orphanError;
    try { migrations.reverseV117ForTest(db); } catch (error) { orphanError = error; }
    check('G11_MIGRATION_REVERSE_REFUSES_ORPHAN_AUDIT_REFERENCE_ATOMICALLY', () => {
      assert.match(String(orphanError?.message), /receipt ids cannot be restored/);
      assert.strictEqual(db.pragma('user_version', { simple: true }), 117);
      assert.strictEqual(db.prepare('SELECT existing_batch FROM historian_observation_conflicts WHERE conflict_id=?')
        .get(migratedConflict[0].conflict_id).existing_batch, 999999);
      assertV117(db);
    });

    // Valid empty-data reverse restores v116's two batch FKs; forward migration can then be applied again.
    db.prepare('UPDATE historian_observation_conflicts SET existing_batch=? WHERE conflict_id=?')
      .run(original.a, migratedConflict[0].conflict_id);
    const beforeLegalReverse = conflictBytes(db);
    migrations.reverseV117ForTest(db);
    check('G11_MIGRATION_EMPTY_REVERSE_RESTORES_V116_FKS_AND_AUDIT', () => {
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='historian_observation_contributions'").get().n, 0);
      assert.strictEqual(db.prepare('PRAGMA foreign_key_list(historian_observation_conflicts)').all().length, 2);
      assert.deepStrictEqual(conflictBytes(db), beforeLegalReverse);
    });
    db.pragma('user_version = 116');
    db.transaction(() => migrations.migrateV117ForTest(db))();
    db.pragma('user_version = 117');
    check('G11_MIGRATION_REFORWARD_IS_STRUCTURALLY_AND_AUDIT_EQUIVALENT', () => {
      assert.strictEqual(db.pragma('user_version', { simple: true }), 117);
      assertV117(db);
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions').get().n, 0);
      assert.deepStrictEqual(conflictBytes(db), beforeLegalReverse);
    });
    db.close();
  } finally {
    try { database.closeDatabase(); } catch { /* singleton may already be closed */ }
  }
  console.log(`[V69-G11-MIGRATION] ${passed} passed / ${failed} failed`);
  app.exit(failed ? 1 : 0);
}).catch(error => { console.error(error && error.stack || error); app.exit(1); });
