'use strict';

/* V6.0 F4: 旧任务视角对象只加主线锚点，不补造 Batch、不复制事件数据。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-f4-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'f4.db'));
    const db = database.getDatabase();
    const { batchLineageEventService } = require(path.join(root, 'dist', 'services', 'batch-lineage-event-service'));
    const { goldenBatchRepository } = require(path.join(root, 'dist', 'repositories', 'golden-batch-repository'));
    const now = '2026-07-26T00:00:00.000Z';
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,start_time,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('f4-batch', 'F4-PC', 'process', 'F4-001', now, 'confirmed', now, now);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,target_summary,production_batch_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run('F4-TASK', 'F4 anchor task', 'current_optimization', 'review_completed', 'F4', 'F4', 'f4-batch', now, now).lastInsertRowid);
    const legacyTaskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,target_summary,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('F4-LEGACY', 'F4 legacy task', 'current_optimization', 'review_completed', 'F4', 'F4', now, now).lastInsertRowid);

    const event = batchLineageEventService.append({ event_type: 'product', task_id: taskId, payload: { output: 'ok' } }, { name: 'F4' });
    assert.strictEqual(event.batch_id, 'f4-batch', '任务已绑批时，事件必须自动锚定同一 production_batch');
    assert.throws(() => batchLineageEventService.append({ event_type: 'product', task_id: taskId, batch_id: 'missing', payload: {} }, { name: 'F4' }), /不一致/, '不得把任务事件强行写到另一批次');

    const golden = goldenBatchRepository.pin(taskId, 'F4 golden');
    assert.strictEqual(golden.production_batch_id, 'f4-batch', '黄金批次只保存生产批次引用锚点');
    const legacyGolden = goldenBatchRepository.pin(legacyTaskId, 'F4 legacy golden');
    assert.strictEqual(legacyGolden.production_batch_id, null, '历史任务无真实 Batch 时不得补造或猜测');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM production_batches').get().n, 1, 'F4 不得为历史对象创建平行批次');
    console.log('V6.0 F4 batch anchor regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
