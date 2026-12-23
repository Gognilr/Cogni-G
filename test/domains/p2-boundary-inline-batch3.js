'use strict';
/**
 * Batch 3（P2）单测（对齐真实 DDL Schema）：
 * 跨表边界原地保存（field_dictionary / industrial_limits.param_code / constraint_rules.lower_bound+upper_bound）
 * + 同事务 production_evidence_snapshots 标 STALE + audit_logs 留痕
 * + 最近 5 任务联合三张真实值表试检 + 区间防呆。
 */
const assert = require('assert');
const Database = require('better-sqlite3');

const {
  applyInlineBoundaryUpdate,
  dryRunBoundaryOnRecentTasks,
} = require('../../dist/services/boundary-inline-update-service');

function createRealSchemaTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT NOT NULL,
      unit TEXT,
      safe_range_min REAL,
      safe_range_max REAL,
      repeatability_r REAL,
      repeatability_note TEXT,
      updated_at TEXT
    );
    INSERT INTO field_dictionary VALUES ('TEMP_REACTOR', '反应温度', '℃', 150, 220, NULL, NULL, NULL);

    CREATE TABLE industrial_limits (
      param_code TEXT PRIMARY KEY,
      param_name TEXT NOT NULL,
      min_value REAL NOT NULL,
      max_value REAL NOT NULL,
      unit TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT
    );
    INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled)
    VALUES ('TEMP_REACTOR', '反应温度', 160, 210, '℃', 1);

    CREATE TABLE constraint_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_code TEXT NOT NULL UNIQUE,
      rule_name TEXT NOT NULL,
      rule_type TEXT NOT NULL,
      target_scope_type TEXT NOT NULL,
      target_scope_code TEXT NOT NULL,
      trigger_expression TEXT NOT NULL,
      lower_bound REAL,
      upper_bound REAL,
      rule_description TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT
    );
    INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, lower_bound, upper_bound, rule_description, enabled)
    VALUES ('CR-TEMP', '反应温度约束', 'range', 'field', 'TEMP_REACTOR', 'TEMP_REACTOR <= 205', 165, 205, '原规则', 1);

    CREATE TABLE analysis_tasks (
      id INTEGER PRIMARY KEY,
      task_code TEXT,
      task_name TEXT,
      process_code TEXT
    );
    CREATE TABLE task_process_metric_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      actual_value REAL
    );
    CREATE TABLE task_raw_material_metric_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      value_number REAL
    );
    CREATE TABLE task_product_result_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      field_code TEXT NOT NULL,
      actual_value_number REAL
    );
    CREATE TABLE production_evidence_snapshots (
      id TEXT PRIMARY KEY,
      task_id INTEGER NOT NULL,
      snapshot_status TEXT NOT NULL DEFAULT 'ACTIVE',
      invalidated_at TEXT,
      invalidation_reason TEXT
    );
    CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action_code TEXT NOT NULL,
      action_target_type TEXT NOT NULL,
      action_target_id INTEGER NOT NULL DEFAULT 0,
      action_target_uuid TEXT,
      operator_name TEXT NOT NULL,
      detail_json TEXT
    );
  `);
  for (let i = 1; i <= 7; i++) {
    db.prepare('INSERT INTO analysis_tasks VALUES (?, ?, ?, ?)').run(i, `AT-${i}`, `批次任务 ${i}`, 'PROC-A');
  }
  db.prepare("INSERT INTO production_evidence_snapshots (id, task_id, snapshot_status) VALUES ('S1', 7, 'ACTIVE'), ('S2', 6, 'ACTIVE')").run();
  // 最近 5 个任务为 id=7,6,5,4,3（跨三张真实值表）
  db.prepare('INSERT INTO task_process_metric_values (task_id, field_code, actual_value) VALUES (?, ?, ?)').run(7, 'TEMP_REACTOR', 180); // pass
  db.prepare('INSERT INTO task_raw_material_metric_values (task_id, field_code, value_number) VALUES (?, ?, ?)').run(6, 'TEMP_REACTOR', 215); // violation (>200)
  db.prepare('INSERT INTO task_product_result_values (task_id, field_code, actual_value_number) VALUES (?, ?, ?)').run(5, 'TEMP_REACTOR', 155); // violation (<160)
  db.prepare('INSERT INTO task_process_metric_values (task_id, field_code, actual_value) VALUES (?, ?, ?)').run(4, 'TEMP_REACTOR', 190); // pass
  // 任务 3 无数据
  return db;
}

function run() {
  const db = createRealSchemaTestDb();
  try {
    // 1. 区间防呆：min > max 直接拒绝
    assert.throws(
      () => applyInlineBoundaryUpdate({ targetKind: 'dict', fieldCode: 'TEMP_REACTOR', min: 220, max: 180 }, { username: 'tester' }, { db }),
      /下限/,
    );

    // 2. 同事务落回字典 + production_evidence_snapshots 标 STALE
    const rDict = applyInlineBoundaryUpdate(
      { targetKind: 'dict', fieldCode: 'TEMP_REACTOR', processCode: 'PROC-A', min: 160, max: 200, unit: '℃', repeatabilityR: 0.8 },
      { username: 'eng1' },
      { db },
    );
    assert.strictEqual(rDict.updatedRows, 1);
    assert.strictEqual(rDict.invalidatedSnapshots, 2);
    const dictRow = db.prepare('SELECT safe_range_min, safe_range_max, repeatability_r FROM field_dictionary WHERE field_code=?').get('TEMP_REACTOR');
    assert.strictEqual(dictRow.safe_range_min, 160);
    assert.strictEqual(dictRow.safe_range_max, 200);
    assert.strictEqual(dictRow.repeatability_r, 0.8);
    const staleCnt = db.prepare("SELECT COUNT(*) AS c FROM production_evidence_snapshots WHERE snapshot_status='STALE' AND invalidated_at IS NOT NULL").get().c;
    assert.strictEqual(staleCnt, 2);

    // 3. 落回工业极值（真实主键 param_code） & 约束规则（真实列 lower_bound/upper_bound）
    const rLim = applyInlineBoundaryUpdate(
      { targetKind: 'industrial_limit', fieldCode: 'TEMP_REACTOR', processCode: 'PROC-A', min: 162, max: 198 },
      { username: 'eng1' },
      { db },
    );
    assert.strictEqual(rLim.updatedRows, 1);
    const limRow = db.prepare('SELECT min_value, max_value FROM industrial_limits WHERE param_code=?').get('TEMP_REACTOR');
    assert.strictEqual(limRow.min_value, 162);
    assert.strictEqual(limRow.max_value, 198);

    const rRule = applyInlineBoundaryUpdate(
      { targetKind: 'constraint_rule', fieldCode: 'TEMP_REACTOR', targetId: 1, min: 165, max: 195, note: '收紧上限' },
      { username: 'eng1' },
      { db },
    );
    assert.strictEqual(rRule.updatedRows, 1);
    const ruleRow = db.prepare('SELECT lower_bound, upper_bound, rule_description FROM constraint_rules WHERE id=1').get();
    assert.strictEqual(ruleRow.lower_bound, 165);
    assert.strictEqual(ruleRow.upper_bound, 195);
    assert.strictEqual(ruleRow.rule_description, '收紧上限');

    const auditCnt = db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE action_code='BOUNDARY_INLINE_UPDATED'").get().c;
    assert.strictEqual(auditCnt, 3);

    // 4. 最近 5 任务试检（仅取最新 5 条：id 7,6,5,4,3，覆盖三张真实任务值表）
    const dry = dryRunBoundaryOnRecentTasks({ fieldCode: 'TEMP_REACTOR', processCode: 'PROC-A', min: 160, max: 200 }, { db });
    assert.strictEqual(dry.checkedCount, 5);
    assert.strictEqual(dry.passCount, 2);
    assert.strictEqual(dry.violationCount, 2);
    assert.strictEqual(dry.noDataCount, 1);
    assert.strictEqual(dry.tasks[0].taskId, 7);
    assert.strictEqual(dry.tasks[1].status, 'violation');
    assert.strictEqual(dry.tasks[2].status, 'violation');
    assert.strictEqual(dry.tasks[4].status, 'no_data');

    console.log('PASS: p2-boundary-inline-batch3 (real schema inline update + STALE invalidation + 3-table dry-run verified)');
  } finally {
    db.close();
  }
}

run();
