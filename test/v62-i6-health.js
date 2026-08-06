/* V6.2 I6：事件—周期—设备健康证据闭环专项门 TC62-HEALTH。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const BetterSqlite3 = require('better-sqlite3');

process.on('uncaughtException', error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});

const migrations = require('../dist/main/db-migrations');
const {
  migrateV78ForTest,
  V78_REVERSE_SQL,
  LATEST_MIGRATION_VERSION,
} = migrations;
const {
  EquipmentHealthService,
  EQUIPMENT_HEALTH_CONTRACT,
} = require('../dist/services');
const { EventRepository } = require('../dist/repositories/event-repository');

let passed = 0;
const ok = label => { passed += 1; console.log(`  ✓ ${label}`); };

function createDb() {
  const db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE cp_graph_nodes (
      node_id TEXT PRIMARY KEY,
      process_code TEXT,
      health_baseline_at TEXT,
      cumulative_throughput REAL
    );
    CREATE TABLE operation_cycles (
      cycle_id INTEGER PRIMARY KEY,
      node_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      FOREIGN KEY (node_id) REFERENCES cp_graph_nodes(node_id)
    );
    CREATE TABLE analysis_tasks (
      id INTEGER PRIMARY KEY,
      process_code TEXT
    );
    CREATE TABLE process_events (
      event_id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      affected_node_ids_json TEXT,
      description TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      legacy_id INTEGER UNIQUE
    );
  `);
  return db;
}

function expectThrows(fn, code) {
  assert.throws(fn, error => !code || error.code === code || String(error.message).includes(code));
}

const db = createDb();
try {
  assert(LATEST_MIGRATION_VERSION >= 78, 'I6 must remain available at or after migration head v78');
  migrateV78ForTest(db);
  assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='equipment_health_evidence'").get());
  assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_health_evidence_immutable_update'").get());
  ok('TC62-HEALTH-001 v78 evidence table, indexes and immutability guards');

  db.prepare('INSERT INTO cp_graph_nodes(node_id,process_code,health_baseline_at,cumulative_throughput) VALUES (?,?,?,?)')
    .run('I6-NODE-A', 'I6-PROCESS', '2026-07-01T00:00:00Z', null);
  db.prepare('INSERT INTO cp_graph_nodes(node_id,process_code,health_baseline_at,cumulative_throughput) VALUES (?,?,?,?)')
    .run('I6-NODE-B', 'OTHER-PROCESS', '2026-07-01T00:00:00Z', 900);
  db.prepare('INSERT INTO operation_cycles(cycle_id,node_id,started_at,ended_at) VALUES (?,?,?,?)')
    .run(601, 'I6-NODE-A', '2026-07-10T00:00:00Z', null);
  db.prepare('INSERT INTO analysis_tasks(id,process_code) VALUES (?,?)').run(6101, 'I6-PROCESS');

  const events = new EventRepository(db);
  const health = new EquipmentHealthService(db);
  const evidenceInput = {
    evidence_id: 'I6-EVIDENCE-1',
    node_id: 'I6-NODE-A',
    cycle_id: 601,
    process_code: 'I6-PROCESS',
    observed_at: '2026-07-10T12:00:00Z',
    cumulative_throughput: 1200,
    throughput_unit: 't',
    severe_exposure: { overtemperature_hours: 2, high_pressure_hours: 1 },
    startup_count: 3,
    switch_count: 4,
    regeneration_count: 1,
    maintenance_quality: 'ACCEPTED',
    performance_decay: { efficiency_delta: -0.08, unit: 'fraction' },
    uncertainty: { confidence: 0.82, interval: 0.06 },
    source: 'maintenance-system',
    source_record_id: 'MAINT-601',
    created_by: 'I6-test',
  };
  const evidence = health.recordEvidence(evidenceInput);
  assert.strictEqual(evidence.evidence_sha256.length, 64);
  assert.deepStrictEqual(health.recordEvidence(evidenceInput).severe_exposure, evidence.severe_exposure);
  ok('TC62-HEALTH-002 health evidence is canonical, idempotent and carries all required dimensions');

  expectThrows(() => health.recordEvidence({ ...evidenceInput, cumulative_throughput: 1201 }), 'EVIDENCE_ID_CONFLICT');
  expectThrows(() => health.recordEvidence({ ...evidenceInput, process_code: 'OTHER-PROCESS', evidence_id: 'I6-BAD-SCOPE' }), 'SCOPE_MISMATCH');
  expectThrows(() => db.prepare('UPDATE equipment_health_evidence SET cumulative_throughput=0 WHERE evidence_id=?').run(evidence.evidence_id), 'I6_HEALTH_EVIDENCE_IMMUTABLE');
  ok('TC62-HEALTH-003 scope mismatch, evidence ID collision and in-place tampering fail closed');

  const startup = events.create({
    task_id: 6101,
    process_code: 'I6-PROCESS',
    event_type: 'startup',
    severity: 'warning',
    started_at: '2026-07-10T01:00:00Z',
    ended_at: '2026-07-10T01:10:00Z',
    affected_node_ids_json: JSON.stringify(['I6-NODE-A']),
    description: '启动污染窗口',
    source: 'DCS',
    confirmation_status: 'CONFIRMED',
    trigger_variable: 'mode',
    human_action: '切换至自动',
    recovery_action: '确认压力恢复',
    root_cause_status: 'CONFIRMED',
    impact_scope_json: JSON.stringify({ scope: 'node', node_id: 'I6-NODE-A' }),
    feedback_ids_json: JSON.stringify([9002, 9001]),
    created_by: 'operator',
  });
  const shutdown = events.create({
    task_id: null,
    process_code: 'I6-PROCESS',
    production_batch_id: 'I6-BATCH-1',
    event_type: 'shutdown',
    severity: 'critical',
    started_at: '2026-07-10T02:00:00Z',
    ended_at: '2026-07-10T04:00:00Z',
    affected_node_ids_json: JSON.stringify(['I6-NODE-A']),
    description: '高压停车',
    source: 'historian',
    confirmation_status: 'CONFIRMED',
    trigger_variable: 'pressure',
    human_action: '紧急停车',
    recovery_action: '泄压后复位',
    root_cause_status: 'SUSPECTED',
    impact_scope_json: JSON.stringify({ scope: 'batch', batch_id: 'I6-BATCH-1' }),
    feedback_ids_json: JSON.stringify([9003]),
    created_by: 'system',
  });
  events.create({
    task_id: null,
    process_code: 'I6-PROCESS',
    event_type: 'feed_change',
    severity: 'info',
    started_at: '2026-07-10T05:00:00Z',
    ended_at: null,
    affected_node_ids_json: JSON.stringify(['I6-NODE-B']),
    description: '其他节点事件，不应串入 A',
    source: 'DCS',
    confirmation_status: 'UNCONFIRMED',
    root_cause_status: 'UNKNOWN',
    created_by: 'system',
  });
  const listed = events.list({ taskId: undefined, fromTime: '2026-07-10T00:00:00Z', toTime: '2026-07-10T06:00:00Z', includeDeviceLevel: true });
  assert.strictEqual(listed.find(row => row.event_id === startup.event_id).trigger_variable, 'mode');
  assert.strictEqual(listed.find(row => row.event_id === shutdown.event_id).production_batch_id, 'I6-BATCH-1');
  assert.deepStrictEqual(JSON.parse(listed.find(row => row.event_id === startup.event_id).feedback_ids_json), [9001, 9002]);
  ok('TC62-HEALTH-004 events retain source/actions/recovery/root-cause/impact/task-batch-feedback relations');

  const assessment = health.assess('I6-NODE-A', {
    cycleId: 601,
    processCode: 'I6-PROCESS',
    asOf: '2026-07-10T18:00:00Z',
  });
  assert.strictEqual(assessment.contract, EQUIPMENT_HEALTH_CONTRACT);
  assert.strictEqual(assessment.status, 'READY');
  assert.strictEqual(assessment.cumulative_throughput.value, 1200);
  assert.strictEqual(assessment.severe_exposure.critical_event_count, 1);
  assert.strictEqual(assessment.severe_exposure.critical_exposure_hours, 2);
  assert.deepStrictEqual(assessment.transitions.event_derived, { startup_count: 1, switch_count: 0, regeneration_count: 0 });
  assert.strictEqual(assessment.event_evidence.length, 2, 'node B event must be excluded');
  assert.strictEqual(assessment.assessment_sha256.length, 64);
  ok('TC62-HEALTH-005 assessment combines explicit health evidence and scoped event exposure without cross-node leakage');

  const blocked = health.assess('I6-NODE-A', { cycleId: 601, processCode: 'OTHER-PROCESS', asOf: '2026-07-10T18:00:00Z' });
  assert.strictEqual(blocked.status, 'BLOCKED');
  assert(blocked.reasons.includes('PROCESS_SCOPE_MISMATCH'));
  const partial = health.assess('I6-NODE-B', { processCode: 'OTHER-PROCESS', asOf: '2026-07-10T18:00:00Z' });
  assert.strictEqual(partial.status, 'PARTIAL');
  assert(partial.reasons.includes('HEALTH_EVIDENCE_MISSING'));
  ok('TC62-HEALTH-006 missing evidence and wrong process are explicit PARTIAL/BLOCKED, never inferred healthy');

  const cycleIpc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipc', 'cycles.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'preload.ts'), 'utf8');
  assert(cycleIpc.includes("ipcMain.handle('cycle:recordHealthEvidence'"));
  assert(!preload.includes("ipcRenderer.invoke('cycle:recordHealthEvidence'"));
  ok('TC62-HEALTH-007 cycle append-only health evidence remains a main-process handler without a renderer bridge');

  const reverseDb = createDb();
  migrateV78ForTest(reverseDb);
  reverseDb.exec(V78_REVERSE_SQL);
  assert(!reverseDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='equipment_health_evidence'").get());
  assert(!reverseDb.prepare("SELECT 1 FROM pragma_table_info('process_events') WHERE name='confirmation_status'").get());
  migrateV78ForTest(reverseDb);
  assert(reverseDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='equipment_health_evidence'").get());
  ok('TC62-HEALTH-008 reverse and re-forward restore the v78 health contract');

  console.log(`V6.2 I6 health passed: ${passed}/8`);
  try { db.close(); } catch (_) {}
  app.exit(0);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  try { db.close(); } catch (_) {}
  app.exit(1);
}
