'use strict';
/**
 * Batch 3（P2）单测：跨表边界原地保存 + 旧快照失效 + 最近 5 任务试检 + 区间防呆。
 */
const assert = require('assert');
const Database = require('better-sqlite3');

const {
  applyInlineBoundaryUpdate,
  dryRunBoundaryOnRecentTasks,
} = require('../../dist/services/boundary-inline-update-service');

function createTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT NOT NULL,
      unit TEXT,
      safe_range_min REAL,
      safe_range_max REAL,
      repeatability_r REAL,
      description TEXT,
      updated_at TEXT
    );
    INSERT INTO field_dictionary VALUES ('TEMP_REACTOR', '反应温度', '℃', 150, 220, NULL, '初始说明', NULL);

    CREATE TABLE industrial_limits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      process_code TEXT,
      field_code TEXT,
      min_value REAL,
      max_value REAL,
      unit TEXT,
      updated_at TEXT
    );
    INSERT INTO industrial_limits (process_code, field_code, min_value, max_value, unit) VALUES ('PROC-A', 'TEMP_REACTOR', 160, 210, '℃');

    CREATE TABLE constraint_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code TEXT,
      min_value REAL,
      max_value REAL,
      description TEXT,
      updated_at TEXT
    );
    INSERT INTO constraint_rules (field_code, min_value, max_value, description) VALUES ('TEMP_REACTOR', 165, 205, '原规则');

    CREATE TABLE decision_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      is_stale INTEGER DEFAULT 0
    );
    INSERT INTO decision_snapshots (is_stale) VALUES (0), (0);

    CREATE TABLE tasks (
      id INTEGER PRIMARY KEY,
      task_code TEXT,
      task_name TEXT,
      process_code TEXT
    );
    CREATE TABLE task_metric_values (
      task_id INTEGER,
      field_code TEXT,
      value_num REAL
    );
  `);
  for (let i = 1; i <= 7; i++) {
    db.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?)').run(i, `AT-${i}`, `批次任务 ${i}`, 'PROC-A');
  }
  // 最近 5 个任务为 id=7,6,5,4,3
  db.prepare('INSERT INTO task_metric_values VALUES (?, ?, ?)').run(7, 'TEMP_REACTOR', 180); // pass
  db.prepare('INSERT INTO task_metric_values VALUES (?, ?, ?)').run(6, 'TEMP_REACTOR', 215); // violation (>200)
  db.prepare('INSERT INTO task_metric_values VALUES (?, ?, ?)').run(5, 'TEMP_REACTOR', 155); // violation (<160)
  db.prepare('INSERT INTO task_metric_values VALUES (?, ?, ?)').run(4, 'TEMP_REACTOR', 190); // pass
  // 任务 3 无数据
  return db;
}

function run() {
  const db = createTestDb();
  try {
    // 1. 区间防呆：min > max 直接拒绝
    assert.throws(
      () => applyInlineBoundaryUpdate({ targetKind: 'dict', fieldCode: 'TEMP_REACTOR', min: 220, max: 180 }, { username: 'tester' }, { db }),
      /下限/,
    );

    // 2. 同事务落回字典 + 旧快照失效
    const rDict = applyInlineBoundaryUpdate(
      { targetKind: 'dict', fieldCode: 'TEMP_REACTOR', min: 160, max: 200, unit: '℃', repeatabilityR: 0.8 },
      { username: 'eng1' },
      { db },
    );
    assert.strictEqual(rDict.updatedRows, 1);
    assert.strictEqual(rDict.invalidatedSnapshots, 2);
    const dictRow = db.prepare('SELECT safe_range_min, safe_range_max, repeatability_r FROM field_dictionary WHERE field_code=?').get('TEMP_REACTOR');
    assert.strictEqual(dictRow.safe_range_min, 160);
    assert.strictEqual(dictRow.safe_range_max, 200);
    assert.strictEqual(dictRow.repeatability_r, 0.8);
    const staleCnt = db.prepare('SELECT COUNT(*) AS c FROM decision_snapshots WHERE is_stale=1').get().c;
    assert.strictEqual(staleCnt, 2);

    // 3. 落回工业极值 & 约束规则
    const rLim = applyInlineBoundaryUpdate(
      { targetKind: 'industrial_limit', fieldCode: 'TEMP_REACTOR', processCode: 'PROC-A', min: 162, max: 198 },
      { username: 'eng1' },
      { db },
    );
    assert.strictEqual(rLim.updatedRows, 1);

    const rRule = applyInlineBoundaryUpdate(
      { targetKind: 'constraint_rule', fieldCode: 'TEMP_REACTOR', targetId: 1, min: 165, max: 195, note: '收紧上限' },
      { username: 'eng1' },
      { db },
    );
    assert.strictEqual(rRule.updatedRows, 1);

    const invCnt = db.prepare('SELECT COUNT(*) AS c FROM boundary_snapshot_invalidations').get().c;
    assert.strictEqual(invCnt, 3);

    // 4. 最近 5 任务试检（仅取最新 5 条：id 7,6,5,4,3）
    const dry = dryRunBoundaryOnRecentTasks({ fieldCode: 'TEMP_REACTOR', processCode: 'PROC-A', min: 160, max: 200 }, { db });
    assert.strictEqual(dry.checkedCount, 5);
    assert.strictEqual(dry.passCount, 2);
    assert.strictEqual(dry.violationCount, 2);
    assert.strictEqual(dry.noDataCount, 1);
    assert.strictEqual(dry.tasks[0].taskId, 7);
    assert.strictEqual(dry.tasks[1].status, 'violation');
    assert.strictEqual(dry.tasks[2].status, 'violation');
    assert.strictEqual(dry.tasks[4].status, 'no_data');

    console.log('PASS: p2-boundary-inline-batch3 (atomic inline update + invalidation + dry-run verified)');
  } finally {
    db.close();
  }
}

run();
