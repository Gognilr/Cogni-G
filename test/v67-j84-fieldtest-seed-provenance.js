'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { validateFieldTestSeedDb } = require('../scripts/validate-fieldtest-seed-db.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-j84-seed-'));
const base = path.join(root, 'base.db');

function makeDb(target) {
  const db = new Database(target);
  db.exec(`
    CREATE TABLE system_runtime_profiles (
      id INTEGER PRIMARY KEY,
      mode TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0,
      created_by TEXT,
      activated_at TEXT
    );
    CREATE TABLE historian_import_batches (
      batch_id INTEGER PRIMARY KEY,
      pack_id TEXT,
      data_origin TEXT
    );
    CREATE TABLE historian_samples (
      id INTEGER PRIMARY KEY,
      pack_id TEXT,
      data_origin TEXT
    );
    CREATE TABLE steady_state_windows (
      window_id INTEGER PRIMARY KEY,
      pack_id TEXT,
      data_origin TEXT
    );
    CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY,
      action_code TEXT,
      detail_json TEXT
    );
  `);
  db.prepare("INSERT INTO historian_import_batches VALUES (1,'builtin-needle-coke-demo','SYNTHETIC_DEMO')").run();
  db.prepare("INSERT INTO historian_samples VALUES (1,'builtin-needle-coke-demo','SYNTHETIC_DEMO')").run();
  db.prepare("INSERT INTO steady_state_windows VALUES (1,'builtin-needle-coke-demo','SYNTHETIC_DEMO')").run();
  db.close();
}

function copyDb(name) {
  const target = path.join(root, name);
  fs.copyFileSync(base, target);
  return target;
}

function mutate(target, sql) {
  const db = new Database(target);
  db.exec(sql);
  db.close();
}

try {
  makeDb(base);
  const positive = validateFieldTestSeedDb(base);
  assert.strictEqual(positive.valid, true);

  const activeProfile = copyDb('active-profile.db');
  mutate(activeProfile, "INSERT INTO system_runtime_profiles (mode,is_active,created_by,activated_at) VALUES ('DEVELOPMENT',1,'系统','2026-08-18 12:59:28')");
  assert.throws(() => validateFieldTestSeedDb(activeProfile), /active runtime profile/);

  const legacy = copyDb('legacy-origin.db');
  mutate(legacy, "UPDATE historian_samples SET pack_id=NULL,data_origin='LEGACY_EXISTING'");
  assert.throws(() => validateFieldTestSeedDb(legacy), /LEGACY_EXISTING/);

  const missingPack = copyDb('missing-pack.db');
  mutate(missingPack, "UPDATE steady_state_windows SET pack_id=NULL");
  assert.throws(() => validateFieldTestSeedDb(missingPack), /缺 pack_id/);

  const staleAudit = copyDb('stale-runtime-audit.db');
  mutate(staleAudit, "INSERT INTO audit_logs VALUES (1,'RUNTIME_MODE_INITIALIZED','{}')");
  assert.throws(() => validateFieldTestSeedDb(staleAudit), /历史 runtime 初始化审计/);

  console.log(JSON.stringify({
    gate: 'TC67-J84-FIELDTEST-SEED-PROVENANCE',
    result: 'GREEN',
    passed: 5,
    cases: ['clean seed accepted', 'active runtime profile rejected', 'legacy historian origin rejected', 'missing pack_id rejected', 'stale runtime audit rejected'],
  }, null, 2));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
