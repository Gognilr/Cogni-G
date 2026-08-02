/* eslint-disable no-console */
const assert = require('assert');
const Database = require('better-sqlite3');
const { app } = require('electron');

function log(message) { console.log(`[v62-v1-db] ${message}`); }

app.whenReady().then(() => {
  const migrations = require('../dist/main/db-migrations');
  const database = require('../dist/main/database');
  let passed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed += 1;
      log(`PASS ${name}`);
    } catch (error) {
      console.error(`[v62-v1-db] FAIL ${name}`, error);
      app.exit(1);
    }
  };

  check('001 新库达到当前 head 且关键历史快照表可读', () => {
    const db = database.initDatabase(':memory:');
    assert.strictEqual(Number(db.pragma('user_version', { simple: true })), migrations.LATEST_MIGRATION_VERSION);
    assert.strictEqual(migrations.LATEST_MIGRATION_VERSION, 82);
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_evidence_snapshots'").get());
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_candidate_admissions'").get());
    database.closeDatabase();
  });

  const makeParents = () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE decision_run_manifests (id INTEGER PRIMARY KEY);
      CREATE TABLE production_evidence_snapshots (id TEXT PRIMARY KEY);
    `);
    return db;
  };

  check('002 当前 head 计划只剩 v82，head 之后无隐式包', () => {
    assert.deepStrictEqual(migrations.getMigrationPlan(81).map((item) => item.version), [82]);
    assert.deepStrictEqual(migrations.getMigrationPlan(82), []);
  });

  check('003 v82 fresh → reverse → re-forward 保持 FK/index/trigger/hash 结构', () => {
    const db = makeParents();
    migrations.migrateV82ForTest(db);
    const cols = db.prepare('PRAGMA table_info(decision_candidate_admissions)').all().map((row) => row.name);
    assert(cols.includes('envelope_sha256') && cols.includes('decision_sha256'));
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_candidate_admission_snapshot'").get());
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_candidate_admission_immutable_update'").get());
    db.exec(migrations.V82_REVERSE_SQL);
    assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_candidate_admissions'").get());
    migrations.migrateV82ForTest(db);
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_candidate_admissions'").get());
    db.close();
  });

  check('004 畸形同名表阻断，不以 CREATE IF NOT EXISTS 假绿', () => {
    const db = makeParents();
    db.exec('CREATE TABLE decision_candidate_admissions (admission_id TEXT PRIMARY KEY)');
    assert.throws(() => migrations.migrateV82ForTest(db), /结构漂移/);
    db.close();
  });

  check('005 追加式账的外键/check/hash/不可变触发器存在', () => {
    const db = makeParents();
    migrations.migrateV82ForTest(db);
    const fks = db.prepare('PRAGMA foreign_key_list(decision_candidate_admissions)').all();
    assert(fks.some((row) => row.table === 'decision_run_manifests' && row.from === 'manifest_id'));
    assert(fks.some((row) => row.table === 'production_evidence_snapshots' && row.from === 'snapshot_id'));
    assert(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='decision_candidate_admissions'").get().sql.includes('length(NEW.envelope_sha256)<>64') || db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_candidate_admission_insert_contract'").get());
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_candidate_admission_immutable_delete'").get());
    db.close();
  });

  log(`总计 ${passed}/5`);
  if (passed !== 5) app.exit(1);
  app.quit();
}).catch((error) => {
  console.error('[v62-v1-db] fatal', error);
  app.exit(1);
  app.quit();
});
