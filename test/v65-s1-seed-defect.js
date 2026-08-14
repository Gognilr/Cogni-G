'use strict';

// TC65-SEED-DEFECT：只在隔离临时库运行；绝不打开或写入用户活动库。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-s1-'));
app.setPath('userData', tempDir);

function count(db, sql, ...params) {
  return Number(db.prepare(sql).get(...params).n || 0);
}

async function main() {
  await app.whenReady();
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const dbPath = path.join(tempDir, 's1.db');
  database.initDatabase(dbPath);
  const db = database.getDatabase();

  // 正式启动顺序中的第二段种子入口；初始化函数内部还会验证演示种子门。
  const { initializeSeedData } = require(path.join(root, 'dist', 'services', 'seed-data'));
  initializeSeedData();

  const nullProcessTasks = count(db, 'SELECT COUNT(*) AS n FROM analysis_tasks WHERE process_code IS NULL');
  assert.strictEqual(nullProcessTasks, 0, 'S1-R1: 新库不应产生工艺归属为空的任务');

  const steadyWindows = db.prepare(
    "SELECT window_id, process_code FROM steady_state_windows WHERE status='confirmed' ORDER BY window_id",
  ).all();
  assert.ok(steadyWindows.length > 0, 'S1-R2: 正式稳态种子应至少写入一个已确认稳态窗');
  assert.ok(steadyWindows.every(row => row.process_code === 'needle_coke'), 'S1-R2: 稳态窗必须带 needle_coke 工艺归属');

  // 用真实 link service 建一个最小生产周期，再验证 steady 链接不是只靠空集通过。
  const cycleBatchId = 'TC65-S1-BATCH-001';
  const cycleWindowId = 'TC65-S1-CYCLE-WINDOW-001';
  const firstWindow = steadyWindows[0];
  db.prepare(`
    INSERT INTO production_batches
      (id, process_code, batch_type, batch_no, start_time, end_time, status, source_system, created_at, updated_at)
    VALUES (?, 'needle_coke', 'production', ?, ?, ?, 'confirmed', 'TC65-SEED-DEFECT', ?, ?)
  `).run(
    cycleBatchId,
    cycleBatchId,
    '2026-06-20T00:00:00',
    '2026-06-21T00:00:00',
    new Date().toISOString(),
    new Date().toISOString(),
  );
  db.prepare(`
    INSERT INTO batch_process_windows
      (id, batch_id, process_code, window_start, window_end, window_type, steady_state_window_id, confidence, alignment_method, created_at)
    VALUES (?, ?, 'needle_coke', '2026-06-20T00:00:00', '2026-06-21T00:00:00', 'production_cycle', NULL, 1, 'TC65_FIXTURE', ?)
  `).run(cycleWindowId, cycleBatchId, new Date().toISOString());
  const { linkSteadyWindowToProductionBatch } = require(path.join(root, 'dist', 'services', 'steady-window-batch-link-service'));
  const linkResult = linkSteadyWindowToProductionBatch(db, firstWindow.window_id);
  assert.strictEqual(linkResult.status, 'LINKED', 'S1-R2: 稳态窗必须经正式 link service 关联到生产批次');
  assert.strictEqual(
    count(db, "SELECT COUNT(*) AS n FROM batch_process_windows WHERE window_type='steady' AND steady_state_window_id IS NULL"),
    0,
    'S1-R2: steady 类型关联行不得为空 steady_state_window_id',
  );
  assert.strictEqual(
    count(db, "SELECT COUNT(*) AS n FROM batch_process_windows WHERE window_type='production_cycle' AND steady_state_window_id IS NULL"),
    1,
    'S1-R2: production_cycle 容器仍允许没有 steady_state_window_id',
  );

  const feedbackRows = db.prepare(`
    SELECT t.task_code, e.sample_class, e.sample_weight,
           t.target_summary,
           SUM(CASE WHEN r.expert_decision_status='rejected' THEN 1 ELSE 0 END) AS rejected_count,
           COUNT(r.id) AS recommendation_count
      FROM execution_feedbacks e
      JOIN analysis_tasks t ON t.id=e.task_id
      JOIN recommendations r ON r.task_id=t.id
     WHERE t.task_source='system_demo_seed' AND t.target_summary LIKE 'SYNTHETIC_DEMO：针状焦工艺反馈样本 %'
     GROUP BY t.id, e.id
     ORDER BY t.task_code
  `).all();
  assert.strictEqual(feedbackRows.length, 3, 'S1-R3: 应有 A/B/C 三条合成闭环反馈样本');
  const expected = { A: ['A', 0, 1], B: ['B', 1, 3], C: ['C', 4, 5] };
  for (const row of feedbackRows) {
    const suffix = String(row.target_summary).slice(-1);
    const [sampleClass, rejectedCount, recommendationCount] = expected[suffix] || [];
    assert.ok(sampleClass, `S1-R3: 未知的反馈种子 ${row.target_summary}`);
    assert.strictEqual(row.sample_class, sampleClass, `S1-R3: ${row.target_summary} 分级不符合闭环分类器`);
    assert.strictEqual(Number(row.sample_weight), sampleClass === 'A' ? 1 : (sampleClass === 'B' ? 0.5 : 2));
    assert.strictEqual(Number(row.rejected_count), rejectedCount);
    assert.strictEqual(Number(row.recommendation_count), recommendationCount);
  }
  assert.strictEqual(
    count(db, "SELECT COUNT(*) AS n FROM execution_feedbacks WHERE sample_class IS NULL OR sample_class NOT IN ('A','B','C')"),
    0,
    'S1-R3: 新库中的反馈样本必须全部有合法 A/B/C 分级',
  );

  console.log(JSON.stringify({
    gate: 'TC65-SEED-DEFECT',
    db_scope: dbPath,
    null_process_tasks: nullProcessTasks,
    confirmed_steady_windows: steadyWindows.length,
    linked_steady_windows: count(db, "SELECT COUNT(*) AS n FROM batch_process_windows WHERE window_type='steady' AND steady_state_window_id IS NOT NULL"),
    feedback_classes: feedbackRows.map(row => ({ target_summary: row.target_summary, sample_class: row.sample_class, sample_weight: row.sample_weight })),
    result: 'GREEN',
  }));

  // State-notification delivery is queued by the task state machine. Let the
  // queue drain before closing the isolated database so a passing gate does
  // not emit a misleading "database connection is not open" warning.
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  database.closeDatabase();
  app.quit();
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
