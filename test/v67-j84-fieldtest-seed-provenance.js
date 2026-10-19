'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { validateFieldTestSeedDb } = require('../scripts/validate-fieldtest-seed-db.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-j84-seed-'));
const base = path.join(root, 'base.db');
const PACK = 'builtin-needle-coke-demo';

function makeDb(target) {
  const db = new Database(target);
  db.pragma('foreign_keys = ON');
  db.exec(`
    PRAGMA user_version=119;
    CREATE TABLE system_runtime_profiles (
      id INTEGER PRIMARY KEY, mode TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 0,
      created_by TEXT, activated_at TEXT
    );
    CREATE TABLE audit_logs (id INTEGER PRIMARY KEY, action_code TEXT, detail_json TEXT);
    CREATE TABLE field_dictionary (field_code TEXT PRIMARY KEY, process_code TEXT);
    CREATE TABLE historian_import_batches (
      batch_id INTEGER PRIMARY KEY, process_code TEXT,
      data_origin TEXT, pack_id TEXT
    );
    CREATE TABLE steady_state_windows (
      window_id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL,
      process_code TEXT, data_origin TEXT, pack_id TEXT,
      FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
    );
    CREATE TABLE historian_field_keys (
      field_id INTEGER PRIMARY KEY, field_code TEXT NOT NULL UNIQUE,
      FOREIGN KEY(field_code) REFERENCES field_dictionary(field_code)
    );
    CREATE TABLE historian_observations (
      field_id INTEGER NOT NULL, sampled_second INTEGER NOT NULL,
      value REAL NOT NULL, PRIMARY KEY(field_id,sampled_second),
      FOREIGN KEY(field_id) REFERENCES historian_field_keys(field_id)
    ) WITHOUT ROWID;
    CREATE TABLE historian_observation_sources (
      field_id INTEGER NOT NULL, sampled_second INTEGER NOT NULL, batch_id INTEGER NOT NULL,
      PRIMARY KEY(field_id,sampled_second,batch_id),
      FOREIGN KEY(field_id,sampled_second) REFERENCES historian_observations(field_id,sampled_second),
      FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
    ) WITHOUT ROWID;
    CREATE TABLE historian_observation_contributions (
      field_id INTEGER NOT NULL, sampled_second INTEGER NOT NULL, batch_id INTEGER NOT NULL,
      candidate_value REAL NOT NULL, PRIMARY KEY(field_id,sampled_second,batch_id,candidate_value),
      FOREIGN KEY(field_id,sampled_second) REFERENCES historian_observations(field_id,sampled_second),
      FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
    ) WITHOUT ROWID;
  `);
  db.prepare('INSERT INTO field_dictionary VALUES (?,?)').run('field_a', 'P1');
  db.prepare("INSERT INTO historian_import_batches VALUES (1,'P1','SYNTHETIC_DEMO',?)").run(PACK);
  db.prepare("INSERT INTO steady_state_windows VALUES (1,1,'P1','SYNTHETIC_DEMO',?)").run(PACK);
  db.prepare('INSERT INTO historian_field_keys VALUES (1,\'field_a\')').run();
  db.prepare('INSERT INTO historian_observations VALUES (1,1797552000,42.5)').run();
  db.prepare('INSERT INTO historian_observation_sources VALUES (1,1797552000,1)').run();
  db.prepare('INSERT INTO historian_observation_contributions VALUES (1,1797552000,1,42.5)').run();
  db.close();
}

function copyDb(name) {
  const target = path.join(root, name);
  fs.copyFileSync(base, target);
  return target;
}

function mutate(target, sql) {
  const db = new Database(target);
  db.pragma('foreign_keys = OFF');
  db.exec(sql);
  db.close();
}

function rejectedAt(target, assertion, expected) {
  let error;
  try { validateFieldTestSeedDb(target); } catch (caught) { error = caught; }
  assert.ok(error, `${assertion}: invalid seed must be rejected`);
  assert.match(String(error.message), expected, assertion);
}

function rejectedWithDiagnostics(target, assertion, diagnostics) {
  let error;
  try { validateFieldTestSeedDb(target); } catch (caught) { error = caught; }
  assert.ok(error, `${assertion}: invalid seed must be rejected`);
  for (const diagnostic of diagnostics) {
    assert.ok(error.summary?.errors?.some((item) => item.includes(diagnostic)),
      `${assertion}: missing validator diagnostic ${diagnostic}`);
  }
}

try {
  makeDb(base);
  let positive;
  try { positive = validateFieldTestSeedDb(base); }
  catch (error) { assert.fail(`FIELDTEST_V119_CANONICAL_SEED_ACCEPTED: ${error.message}`); }
  assert.strictEqual(positive.valid, true, 'FIELDTEST_V119_CANONICAL_SEED_ACCEPTED');
  assert.strictEqual(positive.user_version, 119, 'FIELDTEST_V119_SEED_SCHEMA_VERSION');

  const activeProfile = copyDb('active-profile.db');
  mutate(activeProfile, "INSERT INTO system_runtime_profiles (mode,is_active,created_by,activated_at) VALUES ('DEVELOPMENT',1,'系统','2026-08-18 12:59:28')");
  rejectedAt(activeProfile, 'FIELDTEST_ACTIVE_RUNTIME_REJECTED', /active runtime profile/);

  const legacy = copyDb('legacy-origin.db');
  mutate(legacy, "UPDATE historian_import_batches SET pack_id=NULL,data_origin='LEGACY_EXISTING'");
  rejectedAt(legacy, 'FIELDTEST_LEGACY_RECEIPT_ORIGIN_REJECTED', /LEGACY_EXISTING|非允许演示来源/);

  const missingPack = copyDb('missing-pack.db');
  mutate(missingPack, 'UPDATE steady_state_windows SET pack_id=NULL');
  rejectedAt(missingPack, 'FIELDTEST_WINDOW_PACK_REQUIRED', /缺 pack_id/);

  const staleAudit = copyDb('stale-runtime-audit.db');
  mutate(staleAudit, "INSERT INTO audit_logs VALUES (1,'RUNTIME_MODE_INITIALIZED','{}')");
  rejectedAt(staleAudit, 'FIELDTEST_STALE_RUNTIME_AUDIT_REJECTED', /历史 runtime 初始化审计/);

  const disallowedSource = copyDb('canonical-source-nonsynthetic.db');
  mutate(disallowedSource, "UPDATE historian_import_batches SET data_origin='IMPORTED' WHERE batch_id=1");
  rejectedWithDiagnostics(disallowedSource, 'FIELDTEST_CANONICAL_SOURCE_ORIGIN_ALLOWED', [
    'historian_import_batches 有 1 条非 SYNTHETIC_DEMO 来源',
    'historian_observation_sources 有 1 条引用孤儿回执或非允许演示来源',
  ]);

  const disallowedContribution = copyDb('canonical-contribution-nonsynthetic.db');
  mutate(disallowedContribution, "UPDATE historian_import_batches SET data_origin='IMPORTED' WHERE batch_id=1");
  rejectedWithDiagnostics(disallowedContribution, 'FIELDTEST_CANONICAL_CONTRIBUTION_ORIGIN_ALLOWED', [
    'historian_import_batches 有 1 条非 SYNTHETIC_DEMO 来源',
    'historian_observation_contributions 有 1 条引用孤儿回执或非允许演示来源',
  ]);

  const orphanSource = copyDb('canonical-source-orphan.db');
  mutate(orphanSource, 'INSERT INTO historian_observation_sources VALUES (1,1797552000,999)');
  rejectedAt(orphanSource, 'FIELDTEST_CANONICAL_SOURCE_RECEIPT_EXISTS', /孤儿|foreign_key_check/);

  const sourceWithoutContribution = copyDb('canonical-source-without-contribution.db');
  mutate(sourceWithoutContribution, 'DELETE FROM historian_observation_contributions');
  rejectedAt(sourceWithoutContribution, 'FIELDTEST_CANONICAL_SOURCE_HAS_MATCHING_CONTRIBUTION', /缺少完整来源或匹配贡献/);

  const foreignReceiptContribution = copyDb('canonical-contribution-orphan.db');
  mutate(foreignReceiptContribution, 'INSERT INTO historian_observation_contributions VALUES (1,1797552000,999,42.5)');
  rejectedAt(foreignReceiptContribution, 'FIELDTEST_CANONICAL_CONTRIBUTION_RECEIPT_EXISTS', /孤儿|foreign_key_check/);

  const nullWindowProcess = copyDb('window-null-process.db');
  mutate(nullWindowProcess, 'UPDATE steady_state_windows SET process_code=NULL');
  rejectedAt(nullWindowProcess, 'FIELDTEST_WINDOW_NULL_PROCESS_FAIL_CLOSED', /工艺\/pack\/来源与回执不一致/);

  const sourceFieldProcessMismatch = copyDb('source-field-process-mismatch.db');
  mutate(sourceFieldProcessMismatch, "UPDATE historian_import_batches SET process_code='P2' WHERE batch_id=1");
  rejectedWithDiagnostics(sourceFieldProcessMismatch, 'FIELDTEST_SOURCE_FIELD_RECEIPT_PROCESS_MATCH', [
    'historian_observation_sources 有 1 条引用孤儿回执或非允许演示来源，或字段/回执工艺不一致',
  ]);

  const contributionFieldProcessMismatch = copyDb('contribution-field-process-mismatch.db');
  mutate(contributionFieldProcessMismatch, "UPDATE historian_import_batches SET process_code='P2' WHERE batch_id=1");
  rejectedWithDiagnostics(contributionFieldProcessMismatch, 'FIELDTEST_CONTRIBUTION_FIELD_RECEIPT_PROCESS_MATCH', [
    'historian_observation_contributions 有 1 条引用孤儿回执或非允许演示来源，或字段/回执工艺不一致',
  ]);

  console.log(JSON.stringify({
    gate: 'TC67-J84-FIELDTEST-SEED-PROVENANCE',
    result: 'GREEN',
    passed: 13,
    cases: [
      'v119 canonical seed accepted without historian_samples',
      'active runtime profile rejected',
      'legacy receipt origin rejected',
      'missing window pack rejected',
      'stale runtime audit rejected',
      'canonical source receipt origin rejected',
      'canonical contribution receipt origin rejected',
      'orphan canonical source receipt rejected',
      'source without matching contribution rejected',
      'orphan canonical contribution receipt rejected',
      'window NULL process rejected fail-closed',
      'canonical source field/receipt process mismatch rejected',
      'canonical contribution field/receipt process mismatch rejected',
    ],
  }, null, 2));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
