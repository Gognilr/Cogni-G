'use strict';

/* V6.2 I4：稳态必需字段、事件阻断、时滞和多速率对齐专项门 TC62-STEADY。 */
const assert = require('assert');
const { app } = require('electron');
process.on('uncaughtException', error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});

const {
  SteadyAlignmentService,
  STEADY_ALIGNMENT_CONTRACT,
  computeSteadyRequirementPolicySha256,
} = require('../dist/services/steady-alignment-service');
const {
  WINDOW_FEATURE_SCHEMA_V1_HASH,
} = require('../dist/shared/ml/window-feature-schema');
const migrations = require('../dist/main/db-migrations');
const {
  migrateV76ForTest,
  V76_REVERSE_SQL,
  LATEST_MIGRATION_VERSION,
} = migrations;

let passed = 0;
const ok = label => { passed += 1; console.log(`  ✓ ${label}`); };

function createDb() {
  const db = new BetterSqlite3(':memory:');
  db.exec(`
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT NOT NULL DEFAULT '',
      process_code TEXT,
      is_steady_required INTEGER NOT NULL DEFAULT 0,
      sampling_period_s REAL,
      lag_minutes INTEGER
    );
    CREATE TABLE quality_lag_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quality_field_code TEXT NOT NULL,
      process_field_code TEXT NOT NULL,
      lag_minutes_min INTEGER NOT NULL,
      lag_minutes_max INTEGER NOT NULL,
      aggregation TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE process_events (
      event_id INTEGER PRIMARY KEY,
      task_id INTEGER,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      affected_node_ids_json TEXT
    );
    CREATE TABLE analysis_tasks (id INTEGER PRIMARY KEY, process_code TEXT);
    CREATE TABLE cp_graph_nodes (node_id TEXT PRIMARY KEY, process_code TEXT);
  `);
  return db;
}

function insertProfile(db, profile) {
  db.prepare(`
    INSERT INTO steady_state_requirement_profiles(
      profile_id, process_code, product_field_code, operating_condition_key,
      required_fields_json, multi_rate_policy_json, lag_policy_json,
      feature_schema_hash, policy_sha256, enabled
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    profile.profile_id,
    profile.process_code,
    profile.product_field_code,
    profile.operating_condition_key,
    JSON.stringify(profile.required_fields),
    JSON.stringify(profile.multi_rate_policy),
    JSON.stringify(profile.lag_policy),
    profile.feature_schema_hash,
    profile.policy_sha256,
  );
}

const BetterSqlite3 = require('better-sqlite3');
const db = createDb();
try {
  assert(LATEST_MIGRATION_VERSION >= 76, 'I4 must remain available at or after migration head v76');
  migrateV76ForTest(db);
  assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='steady_state_requirement_profiles'").get());
  assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_steady_requirement_process'").get());
  ok('TC62-STEADY-001 v76 profile table/index and current head');

  const processCode = 'I4-PROCESS';
  const fields = [
    ['i4_flow', '流量', 10, 1],
    ['i4_temp', '温度', 10, 1],
    ['i4_label', '产品化验', 10, 0],
  ];
  const insertField = db.prepare(`
    INSERT INTO field_dictionary(field_code, field_name, process_code, is_steady_required, sampling_period_s, lag_minutes)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const field of fields) insertField.run(field[0], field[1], processCode, field[3], field[2], field[0] === 'i4_label' ? 30 : null);
  const profile = {
    profile_id: 'I4-PROFILE-DEFAULT',
    process_code: processCode,
    product_field_code: 'i4_label',
    operating_condition_key: 'DEFAULT',
    required_fields: ['i4_flow', 'i4_temp'],
    multi_rate_policy: { mode: 'SAME_RATE_ONLY' },
    lag_policy: { resolution: 'FIXED', aggregation: 'mean' },
    feature_schema_hash: WINDOW_FEATURE_SCHEMA_V1_HASH,
  };
  profile.policy_sha256 = computeSteadyRequirementPolicySha256(profile);
  insertProfile(db, profile);
  db.prepare(`
    INSERT INTO quality_lag_configs(quality_field_code, process_field_code, lag_minutes_min, lag_minutes_max, aggregation)
    VALUES ('i4_label', 'i4_flow', 30, 30, 'mean')
  `).run();

  const service = new SteadyAlignmentService(db);
  const resolved = service.resolveRequirement(processCode, 'i4_label');
  assert.strictEqual(resolved.source, 'EXPLICIT_PROFILE');
  assert.deepStrictEqual(resolved.required_fields, ['i4_flow', 'i4_temp']);
  assert.deepStrictEqual(resolved.issues, []);
  ok('TC62-STEADY-002 工艺/产品 profile 按哈希校验并冻结必需字段与策略');

  const ready = service.assessWindow({
    processCode,
    productFieldCode: 'i4_label',
    startIso: '2026-08-01T00:00:00.000Z',
    endIso: '2026-08-01T01:00:00.000Z',
    observedFieldCodes: ['i4_flow', 'i4_temp'],
    fieldPoints: { i4_flow: 60, i4_temp: 60 },
  });
  assert.strictEqual(ready.status, 'READY');
  assert.strictEqual(ready.alignment_policy_sha256.length, 64);
  ok('TC62-STEADY-003 必需字段齐全且同采样率时允许进入稳态对齐');

  const missing = service.assessWindow({
    processCode,
    productFieldCode: 'i4_label',
    startIso: '2026-08-01T00:00:00.000Z',
    endIso: '2026-08-01T01:00:00.000Z',
    observedFieldCodes: ['i4_flow'],
    fieldPoints: { i4_flow: 60 },
  });
  assert.strictEqual(missing.status, 'BLOCKED');
  assert(missing.issues.some(item => item.code === 'REQUIRED_STEADY_FIELD_MISSING'));
  ok('TC62-STEADY-004 缺少产品/工艺必需字段时阻断稳态窗');

  db.prepare('UPDATE field_dictionary SET sampling_period_s = 20 WHERE field_code = ?').run('i4_temp');
  const differentRate = service.assessWindow({
    processCode,
    productFieldCode: 'i4_label',
    startIso: '2026-08-01T00:00:00.000Z',
    endIso: '2026-08-01T01:00:00.000Z',
    observedFieldCodes: ['i4_flow', 'i4_temp'],
    fieldPoints: { i4_flow: 60, i4_temp: 30 },
  });
  assert.strictEqual(differentRate.status, 'BLOCKED');
  assert(differentRate.issues.some(item => item.code === 'MULTI_RATE_NOT_ALLOWED'));
  db.prepare('UPDATE field_dictionary SET sampling_period_s = 10 WHERE field_code = ?').run('i4_temp');
  ok('TC62-STEADY-005 无显式重采样网格且多速率违反 SAME_RATE_ONLY 时阻断');

  db.prepare('INSERT INTO analysis_tasks(id, process_code) VALUES (41, ?)').run(processCode);
  db.prepare(`
    INSERT INTO process_events(event_id, task_id, event_type, severity, started_at, ended_at, affected_node_ids_json)
    VALUES (1, 41, 'feed_change', 'warning', '2026-08-01T00:20:00.000Z', '2026-08-01T00:25:00.000Z', '[]')
  `).run();
  const eventBlocked = service.assessWindow({
    processCode,
    productFieldCode: 'i4_label',
    startIso: '2026-08-01T00:00:00.000Z',
    endIso: '2026-08-01T01:00:00.000Z',
    observedFieldCodes: ['i4_flow', 'i4_temp'],
    fieldPoints: { i4_flow: 60, i4_temp: 60 },
  });
  assert.strictEqual(eventBlocked.status, 'BLOCKED');
  assert(eventBlocked.event_blockers.some(item => item.event_type === 'feed_change'));
  db.prepare('DELETE FROM process_events').run();
  ok('TC62-STEADY-006 工艺事件与稳态窗重叠时写入阻断证据');

  const stats = JSON.stringify({
    i4_flow: { n: 60, mean: 100, std: 0.1 },
    i4_temp: { n: 60, mean: 80, std: 0.1 },
    __meta: {
      i4_contract: STEADY_ALIGNMENT_CONTRACT,
      feature_schema_hash: WINDOW_FEATURE_SCHEMA_V1_HASH,
      alignment_status: 'READY',
    },
  });
  const windows = [{
    window_id: 101,
    win_start: '2026-08-01T00:00:00.000Z',
    win_end: '2026-08-01T01:00:00.000Z',
    stats_json: stats,
    process_code: processCode,
  }];
  const aligned = service.alignLabelToWindows({
    labelFieldCode: 'i4_label',
    processCode,
    labelSampledAt: '2026-08-01T00:30:00.000Z',
    windows,
  });
  assert.strictEqual(aligned.status, 'READY');
  assert.strictEqual(aligned.candidates.length, 1);
  assert.strictEqual(aligned.candidates[0].window_id, 101);
  assert.strictEqual(aligned.candidates[0].lagMinutes, 30);
  assert.strictEqual(aligned.policy_source, 'QUALITY_LAG_CONFIG');
  ok('TC62-STEADY-007 质量时滞配置在唯一窗口内确定性配对并携带策略哈希');

  const legacy = service.alignLabelToWindows({
    labelFieldCode: 'i4_label',
    processCode,
    labelSampledAt: '2026-08-01T00:30:00.000Z',
    windows: [{ ...windows[0], stats_json: JSON.stringify({ i4_flow: { n: 60, mean: 100 } }) }],
  });
  assert.strictEqual(legacy.status, 'DEGRADED');
  assert.strictEqual(legacy.candidates.length, 1);
  assert.strictEqual(legacy.candidates[0].legacyUnverified, true);
  ok('TC62-STEADY-008 存量无 I4 元数据窗口仅按 DEGRADED 兼容读取');

  const incomplete = service.alignLabelToWindows({
    labelFieldCode: 'i4_label',
    processCode,
    labelSampledAt: '2026-08-01T00:30:00.000Z',
    windows: [{
      ...windows[0],
      stats_json: JSON.stringify({
        i4_flow: { n: 60, mean: 100 },
        __meta: { i4_contract: STEADY_ALIGNMENT_CONTRACT, feature_schema_hash: WINDOW_FEATURE_SCHEMA_V1_HASH },
      }),
    }],
  });
  assert.strictEqual(incomplete.status, 'BLOCKED');
  assert(incomplete.reason_codes.includes('REQUIRED_STEADY_FIELD_MISSING'));
  ok('TC62-STEADY-009 新窗口缺必需字段不进入标签配对');

  const ambiguousDb = createDb();
  try {
    ambiguousDb.prepare(`
      INSERT INTO field_dictionary(field_code, field_name, process_code, sampling_period_s, lag_minutes)
      VALUES ('label', 'label', 'P', 10, 30), ('flow', 'flow', 'P', 10, NULL)
    `).run();
    ambiguousDb.prepare(`
      INSERT INTO quality_lag_configs(quality_field_code, process_field_code, lag_minutes_min, lag_minutes_max, aggregation)
      VALUES ('label', 'flow', 10, 20, 'mean'), ('label', 'flow', 30, 40, 'mean')
    `).run();
    const ambiguous = new SteadyAlignmentService(ambiguousDb).alignLabelToWindows({
      labelFieldCode: 'label', processCode: 'P', labelSampledAt: '2026-08-01T00:30:00.000Z', windows: [],
    });
    assert.strictEqual(ambiguous.status, 'BLOCKED');
    assert(ambiguous.reason_codes.includes('AMBIGUOUS_LAG_POLICY'));
    ok('TC62-STEADY-010 冲突时滞策略 fail-closed，不猜固定 lag');
  } finally {
    ambiguousDb.close();
  }

  db.exec(V76_REVERSE_SQL);
  assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='steady_state_requirement_profiles'").get());
  migrateV76ForTest(db);
  assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='steady_state_requirement_profiles'").get());
  ok('TC62-STEADY-011 v76 反向迁移后可重复前进且不丢失结构契约');
  console.log(`\nV6.2 I4 TC62-STEADY passed: ${passed} assertions`);
  setTimeout(() => app.exit(0), 100);
} finally {
  db.close();
}
