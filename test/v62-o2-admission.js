'use strict';

/* V6.2 O2：统一候选信封与准入门 TC62-ADMISSION。 */
const assert = require('assert');
const { app } = require('electron');
const BetterSqlite3 = require('better-sqlite3');

process.on('uncaughtException', error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});

let candidateAdmissionService;
let constraintCompilerService;
let DECISION_CANDIDATE_ENVELOPE_CONTRACT;
let CANDIDATE_ADMISSION_CONTRACT;
let migrations;

let passed = 0;
const ok = label => { passed += 1; console.log(`  ✓ ${label}`); };
const hash = value => require('crypto').createHash('sha256').update(String(value)).digest('hex');

function createDb() {
  const db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE analysis_tasks (id INTEGER PRIMARY KEY, process_code TEXT NOT NULL);
    CREATE TABLE decision_run_manifests (
      id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL,
      evidence_snapshot_id TEXT
    );
    CREATE TABLE production_evidence_snapshots (
      id TEXT PRIMARY KEY,
      task_id INTEGER NOT NULL,
      process_code TEXT NOT NULL,
      evidence_status TEXT,
      data_grade TEXT,
      model_status TEXT,
      ood_status TEXT,
      rule_status TEXT,
      safety_status TEXT,
      economic_status TEXT,
      evidence_json TEXT,
      snapshot_status TEXT NOT NULL
    );
    CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action_code TEXT NOT NULL,
      action_target_type TEXT NOT NULL,
      action_target_id INTEGER NOT NULL DEFAULT 0,
      action_target_uuid TEXT,
      operator_name TEXT NOT NULL,
      detail_json TEXT,
      created_at TEXT NOT NULL,
      prev_hash TEXT,
      entry_hash TEXT
    );
  `);
  migrations.migrateV82ForTest(db);
  assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_candidate_admissions'").get());
  db.exec(migrations.V82_REVERSE_SQL);
  assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_candidate_admissions'").get());
  migrations.migrateV82ForTest(db);
  db.prepare('INSERT INTO analysis_tasks(id,process_code) VALUES (?,?)').run(6201, 'O2-PROCESS');
  db.prepare(`INSERT INTO production_evidence_snapshots
    (id,task_id,process_code,evidence_status,data_grade,model_status,ood_status,rule_status,safety_status,economic_status,evidence_json,snapshot_status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'o2-snapshot', 6201, 'O2-PROCESS', 'QUALIFIED', 'A', 'QUALIFIED', 'IN_DOMAIN',
    'corroborated', 'WITHIN', 'ACTUAL_COMPLETE', JSON.stringify({ dims: { mv: 'MV_ACTIONABLE', physicsCheckPassed: true } }), 'VALID',
  );
  db.prepare('INSERT INTO decision_run_manifests(id,task_id,evidence_snapshot_id) VALUES (?,?,?)').run(7201, 6201, 'o2-snapshot');
  db.prepare(`INSERT INTO production_evidence_snapshots
    (id,task_id,process_code,evidence_status,data_grade,model_status,ood_status,rule_status,safety_status,economic_status,evidence_json,snapshot_status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'o2-no-model-snapshot', 6201, 'O2-PROCESS', 'CONDITIONAL', 'A', 'NOT_USED', null,
    'corroborated', 'WITHIN', 'ACTUAL_COMPLETE', JSON.stringify({ dims: { mv: 'MV_ACTIONABLE', physicsCheckPassed: true } }), 'VALID',
  );
  db.prepare('INSERT INTO decision_run_manifests(id,task_id,evidence_snapshot_id) VALUES (?,?,?)').run(7202, 6201, 'o2-no-model-snapshot');
  return db;
}

function makeSet() {
  return constraintCompilerService.compile({
    process_code: 'O2-PROCESS',
    operation: 'GPBO',
    fields: [{ field_code: 'MV_TEMP', unit: 'C', dimension: 'temperature', safe_range_min: 0, safe_range_max: 100, variable_role: 'MV', max_step_change: 10 }],
    industrial_limits: [{ param_code: 'MV_TEMP', min_value: 5, max_value: 95, unit: 'C' }],
    current_values: { MV_TEMP: 50 },
  });
}

function makeEnvelope(set, id = 'o2-candidate-1', to = 55) {
  return {
    contract: DECISION_CANDIDATE_ENVELOPE_CONTRACT,
    candidate_id: id,
    source: 'GPBO',
    snapshot_id: 'o2-snapshot',
    process_code: 'O2-PROCESS',
    model_registry_id: 91,
    feature_schema_sha256: hash('feature-schema'),
    constraint_set_sha256: set.content_sha256,
    variables: [{ field_code: 'MV_TEMP', from_value: 50, to_value: to, unit: 'C', max_step: 10, max_rate: 10 }],
    predicted_outcomes: { QUALITY: { point: 0.92, lower: 0.88, upper: 0.96, unit: '%' } },
    ood: 'IN_DOMAIN',
    cvar: 0.08,
    cvar_status: 'CALIBRATED',
    objective_values: { quality: 0.92 },
    random_seed: 42,
  };
}

function makeInput(set, envelope, overrides = {}) {
  return {
    envelope,
    constraint_set: set,
    independent_prediction: {
      predicted_outcomes: envelope.predicted_outcomes,
      ood: envelope.ood,
      interval_available: true,
      cvar: envelope.cvar,
      cvar_status: envelope.cvar_status,
    },
    production_evidence: {
      snapshot_id: envelope.snapshot_id,
      raw_dims: { dataGrade: 'A', modelStatus: 'QUALIFIED', ood: 'IN_DOMAIN', ruleVerdict: 'corroborated', physicsCheckPassed: true, safety: 'WITHIN', mv: 'MV_ACTIONABLE', economic: 'ACTUAL_COMPLETE' },
    },
    ...overrides,
  };
}

app.whenReady().then(() => {
  ({ candidateAdmissionService, constraintCompilerService, DECISION_CANDIDATE_ENVELOPE_CONTRACT, CANDIDATE_ADMISSION_CONTRACT } = require('../dist/services'));
  migrations = require('../dist/main/db-migrations');
  const set = makeSet();
  const goodEnvelope = makeEnvelope(set);
  const good = candidateAdmissionService.evaluate(makeInput(set, goodEnvelope));
  assert.strictEqual(good.contract, CANDIDATE_ADMISSION_CONTRACT);
  assert.strictEqual(good.status, 'ACCEPTED');
  assert.deepStrictEqual(good.checks.map(check => check.code), [
    'SCHEMA_FINITE', 'MV_WHITELIST', 'UNIT_DIMENSION', 'STEP_RATE', 'INDUSTRIAL_WORKSPACE',
    'PHYSICAL_MECHANISM', 'PREDICT_EPHEMERAL', 'OOD', 'CONFORMAL_INTERVAL', 'CVAR',
    'PRODUCTION_EVIDENCE', 'DUPLICATE', 'NON_DOMINATED',
  ]);
  ok('TC62-ADMISSION-001 合法候选通过固定 13 步顺序并生成可重放准入决定');

  const noPrediction = candidateAdmissionService.evaluate(makeInput(set, makeEnvelope(set, 'o2-no-predict'), { independent_prediction: null }));
  assert.strictEqual(noPrediction.status, 'REJECTED');
  assert(noPrediction.reason_codes.includes('PREDICT_EPHEMERAL_MISSING'));
  ok('TC62-ADMISSION-002 缺独立 predictEphemeral 复核时拒绝，不接受候选自报');

  const overStep = candidateAdmissionService.evaluate(makeInput(set, makeEnvelope(set, 'o2-over-step', 70)));
  assert.strictEqual(overStep.status, 'REJECTED');
  assert(overStep.reason_codes.some(code => code.startsWith('STEP_LIMIT_EXCEEDED')));
  ok('TC62-ADMISSION-003 超过 max step/rate 拒绝并保留机读原因');

  const riskUnavailable = candidateAdmissionService.evaluate(makeInput(set, makeEnvelope(set, 'o2-risk-unavailable'), {
    independent_prediction: { predicted_outcomes: goodEnvelope.predicted_outcomes, ood: 'NEAR_BOUNDARY', interval_available: false, cvar_status: 'UNAVAILABLE' },
  }));
  assert.strictEqual(riskUnavailable.status, 'CONDITIONAL');
  assert(riskUnavailable.condition_codes.includes('RISK_UNAVAILABLE'));
  assert(riskUnavailable.condition_codes.includes('OOD_NEAR_BOUNDARY'));
  ok('TC62-ADMISSION-004 OOD 边界、区间或 CVaR 缺证降为 CONDITIONAL，不冒充已校准风险');

  const dominated = candidateAdmissionService.evaluate(makeInput(set, makeEnvelope(set, 'o2-dominated'), {
    peer_candidates: [{ ...goodEnvelope, candidate_id: 'o2-peer', objective_values: { quality: 0.95 } }],
  }));
  assert.strictEqual(dominated.status, 'REJECTED');
  assert(dominated.reason_codes.includes('DOMINATED_CANDIDATE'));
  ok('TC62-ADMISSION-005 重复/非支配检查阻断被支配候选');

  const db = createDb();
  try {
    ok('TC62-ADMISSION-006 v82 准入账可反向删除并重复前进');
    const first = candidateAdmissionService.admitBatch({
      manifest_id: 7201,
      actor: { user_id: 62, name: 'O2 Operator' },
      candidates: [makeInput(set, goodEnvelope)],
    }, db);
    assert.strictEqual(first.feasible, true);
    assert.strictEqual(first.accepted_count, 1);
    const idem = candidateAdmissionService.admitBatch({
      manifest_id: 7201,
      actor: { user_id: 62, name: 'O2 Operator' },
      candidates: [makeInput(set, goodEnvelope)],
    }, db);
    assert.strictEqual(idem.decisions[0].admission_id, first.decisions[0].admission_id);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM decision_candidate_admissions').get().n, 1);
    ok('TC62-ADMISSION-007 ACCEPTED/拒绝明细写入 v82 追加账且同输入幂等');

    assert.throws(() => db.prepare('UPDATE decision_candidate_admissions SET status=\'REJECTED\'').run(), /O2_CANDIDATE_ADMISSION_IMMUTABLE/);
    assert.throws(() => db.prepare('DELETE FROM decision_candidate_admissions').run(), /O2_CANDIDATE_ADMISSION_IMMUTABLE/);
    ok('TC62-ADMISSION-008 准入正文、状态和删除面由 DB 触发器封死');

    const noModelEnvelope = { ...makeEnvelope(set, 'o2-no-model-candidate'), snapshot_id: 'o2-no-model-snapshot' };
    const noModel = candidateAdmissionService.admitBatch({
      manifest_id: 7202,
      actor: { user_id: 62, name: 'O2 Operator' },
      candidates: [makeInput(set, noModelEnvelope)],
    }, db);
    assert.strictEqual(noModel.feasible, true, '无历史模型参考仍可把附条件候选送入专家决策');
    assert.strictEqual(noModel.conditional_count, 1);
    assert.strictEqual(noModel.decisions[0].status, 'CONDITIONAL');
    assert(noModel.decisions[0].condition_codes.includes('MODEL_NOT_USED'));
    ok('TC62-ADMISSION-009 无历史模型参考不拒绝候选，附条件结果仍进入专家决策');
  } finally {
    db.close();
  }

  console.log(`\nV6.2 O2 TC62-ADMISSION passed: ${passed} assertions`);
  setTimeout(() => app.exit(0), 100);
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
