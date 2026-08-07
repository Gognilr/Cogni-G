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
    // 不写死 head 版本号：V6.2 G3 已因写死版本导致下一包落地即红。改为断言"新库达到 head"
    // 并逐一验各包产物存在——新增迁移只需在此追加一行产物断言，不必改版本常量。
    assert(migrations.LATEST_MIGRATION_VERSION >= 83, `head 不得回退，实际 ${migrations.LATEST_MIGRATION_VERSION}`);
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_evidence_snapshots'").get());
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_candidate_admissions'").get());
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_pipeline_run_events'").get());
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

  check('002 head 之后无隐式包，且计划严格升序至 head', () => {
    const head = migrations.LATEST_MIGRATION_VERSION;
    const plan = migrations.getMigrationPlan(head - 2).map((item) => item.version);
    assert.deepStrictEqual(plan, [head - 1, head]);
    assert.deepStrictEqual(migrations.getMigrationPlan(head), []);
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

  check('006 v83 fresh → reverse → re-forward 保持 index/trigger 结构（O-4 流水线台账）', () => {
    const db = makeParents();
    migrations.migrateV83ForTest(db);
    const cols = db.prepare('PRAGMA table_info(decision_pipeline_run_events)').all().map((row) => row.name);
    assert.deepStrictEqual(cols, ['id', 'run_id', 'manifest_id', 'action_code', 'detail_json', 'operator_name', 'created_at']);
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_pipeline_run_events_run'").get());
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_pipeline_run_events_immutable_update'").get());
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_pipeline_run_events_immutable_delete'").get());
    db.exec(migrations.V83_REVERSE_SQL);
    assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_pipeline_run_events'").get());
    migrations.migrateV83ForTest(db);
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_pipeline_run_events'").get());
    db.close();
  });

  check('007 v83 畸形同名表阻断，不以 CREATE IF NOT EXISTS 假绿', () => {
    const db = makeParents();
    db.exec('CREATE TABLE decision_pipeline_run_events (id INTEGER PRIMARY KEY)');
    assert.throws(() => migrations.migrateV83ForTest(db), /结构漂移/);
    db.close();
  });

  log(`总计 ${passed}/7`);
  if (passed !== 7) app.exit(1);
  app.quit();
}).catch((error) => {
  console.error('[v62-v1-db] fatal', error);
  app.exit(1);
  app.quit();
});
