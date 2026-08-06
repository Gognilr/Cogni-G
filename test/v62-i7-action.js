/* V6.2 I7：经济分层、结构化动作包与反馈证据专项门 TC62-ACTION。 */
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
const { RecommendationActionService, EconomicResultService } = require('../dist/services');
const { RecommendationRepository } = require('../dist/repositories/recommendation-repository');

let passed = 0;
const ok = label => { passed += 1; console.log(`  ✓ ${label}`); };

function createDb() {
  const db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE analysis_tasks (
      id INTEGER PRIMARY KEY,
      process_code TEXT,
      production_batch_id TEXT,
      task_status TEXT NOT NULL DEFAULT 'awaiting_feedback'
    );
    CREATE TABLE production_batches (
      id TEXT PRIMARY KEY,
      process_code TEXT NOT NULL,
      status TEXT NOT NULL
    );
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT NOT NULL,
      unit TEXT,
      variable_role TEXT,
      is_manipulable INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE task_process_metric_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      actual_value REAL,
      current_value REAL,
      unit TEXT
    );
    CREATE TABLE recommendations (
      id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL,
      recommendation_code TEXT NOT NULL,
      recommendation_type TEXT NOT NULL,
      goal_type TEXT NOT NULL,
      goal_text TEXT NOT NULL,
      action_target_type TEXT NOT NULL,
      action_target_code TEXT NOT NULL,
      action_target_name TEXT NOT NULL,
      action_direction TEXT NOT NULL,
      suggested_range_min REAL,
      suggested_range_max REAL,
      unit TEXT,
      expert_decision_status TEXT NOT NULL DEFAULT 'pending',
      final_execution_value REAL,
      expert_feedback_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE execution_feedbacks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      recommendation_id INTEGER,
      feedback_status TEXT NOT NULL DEFAULT 'not_started',
      actual_execution_note TEXT,
      actual_result_summary TEXT,
      deviation_reason TEXT,
      feedback_user TEXT NOT NULL,
      feedback_time TEXT NOT NULL,
      sample_class TEXT,
      sample_weight REAL,
      actual_values_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE economic_calculation_runs (
      id TEXT PRIMARY KEY,
      batch_id TEXT,
      task_id INTEGER NOT NULL,
      calculation_type TEXT NOT NULL,
      status TEXT NOT NULL,
      raw_cost REAL,
      energy_cost REAL,
      product_revenue REAL,
      byproduct_revenue REAL,
      contribution_margin REAL,
      calculation_snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      source_evidence_sha256 TEXT
    );
  `);
  return db;
}

function expectCode(fn, code) {
  assert.throws(fn, error => error && (error.errorCode === code || error.code === code || String(error.message).includes(code)), `应抛出 ${code}`);
}

const db = createDb();
try {
  assert.ok(migrations.LATEST_MIGRATION_VERSION >= 79, 'I7 migration package must remain part of the current migration head');
  migrations.migrateV79ForTest(db);
  for (const column of ['action_package_json', 'action_package_sha256']) {
    assert(db.prepare("SELECT 1 FROM pragma_table_info('recommendations') WHERE name=?").get(column));
  }
  for (const column of ['execution_trajectory_json', 'observation_started_at', 'observation_ended_at', 'production_batch_id', 'actual_quality_json', 'actual_energy_json', 'actual_revenue', 'feedback_evidence_status', 'feedback_evidence_sha256']) {
    assert(db.prepare("SELECT 1 FROM pragma_table_info('execution_feedbacks') WHERE name=?").get(column));
  }
  assert(db.prepare("SELECT 1 FROM pragma_table_info('economic_calculation_runs') WHERE name='economic_result_layer'").get());
  assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trg_i7_economic_layer_insert_contract'").get());
  ok('TC62-ACTION-001 v79 extends existing recommendation, feedback and economic facts');

  const now = new Date().toISOString();
  db.prepare('INSERT INTO production_batches(id,process_code,status) VALUES (?,?,?)').run('I7-BATCH', 'I7-PROCESS', 'confirmed');
  db.prepare('INSERT INTO analysis_tasks(id,process_code,production_batch_id,task_status) VALUES (?,?,?,?)').run(7101, 'I7-PROCESS', 'I7-BATCH', 'awaiting_feedback');
  db.prepare('INSERT INTO field_dictionary(field_code,field_name,unit,variable_role,is_manipulable) VALUES (?,?,?,?,?)').run('I7-TEMP', '反应温度', 'C', 'MV', 1);
  db.prepare('INSERT INTO task_process_metric_values(task_id,field_code,actual_value,current_value,unit) VALUES (?,?,?,?,?)').run(7101, 'I7-TEMP', 100, 100, 'C');
  db.prepare(`INSERT INTO recommendations
    (id,task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,action_target_name,action_direction,suggested_range_min,suggested_range_max,unit,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    7102, 7101, 'I7-REC', 'process_adjustment', 'quality_target', '稳定出口质量', 'metric', 'I7-TEMP', '反应温度', 'increase', 105, 110, 'C', now, now,
  );

  const action = new RecommendationActionService(db);
  const packageInput = {
    recommendation_id: 7102,
    target_min: 105,
    target_max: 110,
    direction: 'increase',
    step_limit: 6,
    max_rate: 1,
    steps: [
      { step_no: 1, target_value: 105, delta: 5, max_rate: 1, duration_minutes: 30 },
      { step_no: 2, target_value: 110, delta: 5, max_rate: 1, duration_minutes: 30 },
    ],
    observation: { duration_minutes: 120, monitor_field_codes: ['I7-TEMP', 'I7-QUALITY'] },
    stop_conditions: [{ code: 'TEMP_HIGH', description: '温度超过安全上限', field_code: 'I7-TEMP', operator: '>', threshold: 120, unit: 'C' }],
    rollback_conditions: [{ code: 'QUALITY_DROP', description: '质量指标恶化', field_code: 'I7-QUALITY', operator: '<', threshold: 90, unit: '%' }],
    prerequisites: { interlocks: ['温控联锁可用'], permits: ['工艺负责人批准'] },
    owner: { user_id: 17, name: 'I7 operator', role: 'process_engineer' },
    approval_evidence: { decision_id: 'decision-I7-1', evidence_snapshot_id: 'snapshot-I7-1', proof_receipt_id: null },
  };
  const actionPackage = action.build(packageInput, 'I7 operator');
  assert.strictEqual(actionPackage.variable.current_value, 100, '当前值必须由服务端事实读取');
  assert.strictEqual(actionPackage.variable.target_value, 107.5);
  assert.match(actionPackage.action_package_sha256, /^[a-f0-9]{64}$/);
  assert.deepStrictEqual(action.get(7102).steps.map(x => x.step_no), [1, 2]);
  expectCode(() => action.build({ ...packageInput, steps: [{ step_no: 1, delta: 9 }] }, 'I7 operator'), 'STEP_LIMIT_EXCEEDED');
  db.prepare('UPDATE recommendations SET action_package_json=? WHERE id=?').run('{"tampered":true}', 7102);
  expectCode(() => action.get(7102), 'ACTION_PACKAGE_TAMPERED');
  db.prepare('UPDATE recommendations SET action_package_json=?, action_package_sha256=? WHERE id=?')
    .run(JSON.stringify({ ...actionPackage, action_package_sha256: undefined }), actionPackage.action_package_sha256, 7102);
  ok('TC62-ACTION-002 action package has server current value, target, step/rate, observation, stop/rollback, owner and approval evidence');

  const econ = new EconomicResultService(db);
  const opportunity = econ.record({
    task_id: 7101, layer: 'OPPORTUNITY_ESTIMATE', kind: 'LOSS', value: -1200, currency: 'USD',
    components: { expected_loss: -1200 }, basis: { model_id: 'model-i7', evidence: 'snapshot-I7-1' },
  }, 'I7 analyst');
  const actual = econ.record({
    task_id: 7101, layer: 'PRODUCTION_ACTUAL', kind: 'BENEFIT', value: 980, currency: 'USD',
    components: { product_revenue: 1800, energy_cost: -420, raw_cost: -400 }, production_batch_id: 'I7-BATCH',
    evidence_snapshot_id: 'snapshot-I7-actual', basis: { actual_run: 'MES' },
  }, 'I7 operator');
  const finance = econ.record({
    task_id: 7101, layer: 'FINANCE_CONFIRMED', kind: 'BENEFIT', value: 910, currency: 'USD',
    components: { confirmed_benefit: 910 }, production_batch_id: 'I7-BATCH', source_run_id: actual.run_id,
    basis: { voucher: 'FIN-I7-1' }, confirmed_by: 'finance-user', confirmation_evidence: { voucher_id: 'FIN-I7-1' },
  }, 'finance-user');
  assert.deepStrictEqual(econ.listForTask(7101).map(x => x.layer), ['OPPORTUNITY_ESTIMATE', 'PRODUCTION_ACTUAL', 'FINANCE_CONFIRMED']);
  assert.strictEqual(finance.source_run_id, actual.run_id);
  expectCode(() => econ.record({ task_id: 7101, layer: 'FINANCE_CONFIRMED', kind: 'BENEFIT', value: 1, currency: 'USD', production_batch_id: 'I7-BATCH', basis: { x: 1 }, confirmed_by: 'finance-user', confirmation_evidence: { x: 1 } }, 'finance-user'), 'SOURCE_LAYER_MISMATCH');
  db.prepare('UPDATE economic_calculation_runs SET economic_result_json=? WHERE id=?').run('{"contract":"economic_result_layer.v1","run_id":"bad"}', opportunity.run_id);
  expectCode(() => econ.get(opportunity.run_id), 'RESULT_CORRUPTED');
  ok('TC62-ACTION-003 economic layers remain distinct and finance confirmation requires a production-actual source');

  const feedbackRepo = new RecommendationRepository();
  db.prepare(`INSERT INTO execution_feedbacks
    (task_id,feedback_user,feedback_time,feedback_evidence_status,feedback_evidence_sha256,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?)`).run(7101, 'I7 operator', now, 'PARTIAL', 'p'.repeat(64), now, now);
  feedbackRepo.updateTaskFeedbackSampleClass(7101, 'A', 1, db);
  assert.strictEqual(db.prepare('SELECT sample_class FROM execution_feedbacks WHERE task_id=?').get(7101).sample_class, null);
  db.prepare('UPDATE execution_feedbacks SET feedback_evidence_status=? WHERE task_id=?').run('COMPLETE', 7101);
  feedbackRepo.updateTaskFeedbackSampleClass(7101, 'A', 1, db);
  assert.strictEqual(db.prepare('SELECT sample_class FROM execution_feedbacks WHERE task_id=?').get(7101).sample_class, 'A');
  const feedbackSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'execution-feedback-workflow-service.ts'), 'utf8');
  assert(feedbackSource.includes('actual_quality') && feedbackSource.includes('observation_started_at') && feedbackSource.includes('feedbackEvidenceStatus'));
  ok('TC62-ACTION-004 incomplete execution/observation evidence cannot become A-class; complete evidence can');

  const ipc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipc', 'rule.ts'), 'utf8');
  const econIpc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipc', 'econ.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'preload.ts'), 'utf8');
  assert(ipc.includes("ipcMain.handle('recommendation:buildActionPackage'") && ipc.includes("ipcMain.handle('recommendation:getActionPackage'") && ipc.includes('RecommendationActionPackageSchema'));
  assert(econIpc.includes("ipcMain.handle('econ:recordResultLayer'") && econIpc.includes("ipcMain.handle('econ:listResultLayers'") && econIpc.includes('EconomicResultSchema'));
  assert(!preload.includes("ipcRenderer.invoke('recommendation:buildActionPackage'") && !preload.includes("ipcRenderer.invoke('recommendation:getActionPackage'") && !preload.includes("ipcRenderer.invoke('econ:recordResultLayer'") && !preload.includes("ipcRenderer.invoke('econ:listResultLayers'"));
  ok('TC62-ACTION-005 action/economic handlers retain schema-checked contracts without backend-only preload bridges');

  const reverseDb = createDb();
  migrations.migrateV79ForTest(reverseDb);
  reverseDb.exec(migrations.V79_REVERSE_SQL);
  assert(!reverseDb.prepare("SELECT 1 FROM pragma_table_info('recommendations') WHERE name='action_package_json'").get());
  assert(!reverseDb.prepare("SELECT 1 FROM pragma_table_info('economic_calculation_runs') WHERE name='economic_result_layer'").get());
  migrations.migrateV79ForTest(reverseDb);
  assert(reverseDb.prepare("SELECT 1 FROM pragma_table_info('execution_feedbacks') WHERE name='feedback_evidence_status'").get());
  ok('TC62-ACTION-006 v79 reverse and re-forward restore the I7 contract');

  console.log(`V6.2 I7 action passed: ${passed}/6`);
  try { db.close(); } catch (_) {}
  try { reverseDb.close(); } catch (_) {}
  app.exit(0);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  try { db.close(); } catch (_) {}
  app.exit(1);
}
