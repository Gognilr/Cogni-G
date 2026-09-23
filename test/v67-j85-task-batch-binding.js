'use strict';

/* V6.7 J85：历史稳态窗以 task 模式确认时，PRODUCTION 必须在创建任务的同一调用中
 * 绑定唯一且已确认的生产批次；无归属/多归属必须在建任务前 fail-closed。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v67-j85-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'j85.db'));
    const db = database.getDatabase();
    const { switchMode } = require(path.join(root, 'dist', 'services', 'runtime-mode-service'));
    const { historianImportService } = require(path.join(root, 'dist', 'services', 'historian-import-service'));
    const graphRepository = require(path.join(root, 'dist', 'repositories', 'graph-repository')).graphRepository;

    const now = '2026-09-22T00:00:00.000Z';
    const cycleStart = '2026-09-21T00:00:00.000Z';
    const cycleEnd = '2026-09-21T04:00:00.000Z';
    const winStart = '2026-09-21T01:00:00.000Z';
    const winEnd = '2026-09-21T02:00:00.000Z';

    db.prepare("INSERT INTO process_defs (process_code, process_name) VALUES ('J85-PC','J85测试工艺')").run();
    graphRepository.upsertField({
      field_code: 'J85_TEMP', field_name: 'J85温度', unit: 'u', field_category: 'process',
    });
    db.prepare("UPDATE field_dictionary SET process_code='J85-PC' WHERE field_code='J85_TEMP'").run();
    db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,locked_at,locked_by,created_at,updated_at)
      VALUES ('J85-PB','J85-PC','process','J85-001',?,?,?,?,?,?,?,?)`).run(
      cycleStart, cycleEnd, 'confirmed', 'A', now, 'J85操作员', now, now,
    );
    db.prepare(`INSERT INTO batch_process_windows
      (id,batch_id,process_code,window_start,window_end,window_type,confidence,created_at)
      VALUES ('J85-CYCLE','J85-PB','J85-PC',?,?, 'production_cycle',1,?)`).run(cycleStart, cycleEnd, now);

    const stats = JSON.stringify({ J85_TEMP: { mean: 100, std: 0.5, slope: 0, n: 3 } });
    const winId = Number(db.prepare(`INSERT INTO steady_state_windows
      (batch_id,win_start,win_end,stats_json,status,process_code,data_origin)
      VALUES (NULL,?,?,?,?,?,'IMPORTED')`).run(winStart, winEnd, stats, 'candidate', 'J85-PC').lastInsertRowid);

    switchMode('PRODUCTION', { name: 'J85测试操作员' }, db);
    const confirmed = await historianImportService.confirmWindows([winId], 'task', {
      operatorName: 'J85测试操作员',
    });
    assert.strictEqual(confirmed.confirmed, 1, 'J85：唯一包含批次的稳态窗必须确认成功');
    assert.strictEqual(confirmed.taskIds.length, 1, 'J85：必须生成一条任务');
    const task = db.prepare(
      'SELECT production_batch_id,process_code,runtime_mode,evidence_status FROM analysis_tasks WHERE id=?'
    ).get(confirmed.taskIds[0]);
    assert.deepStrictEqual(task, {
      production_batch_id: 'J85-PB', process_code: 'J85-PC', runtime_mode: 'PRODUCTION', evidence_status: 'batch_confirmed',
    }, 'J85：任务创建时必须带权威生产批次、工艺与批次证据分类');
    const linked = db.prepare(
      'SELECT batch_id,steady_state_window_id,window_type,data_origin FROM batch_process_windows WHERE id=?'
    ).get(`steady-link:${winId}`);
    assert.deepStrictEqual(linked, {
      batch_id: 'J85-PB', steady_state_window_id: winId, window_type: 'steady', data_origin: 'IMPORTED',
    }, 'J85：任务确认后的稳态窗链接也必须继承来源');

    const noMatchStart = '2026-09-22T01:00:00.000Z';
    const noMatchEnd = '2026-09-22T02:00:00.000Z';
    const noMatchId = Number(db.prepare(`INSERT INTO steady_state_windows
      (batch_id,win_start,win_end,stats_json,status,process_code,data_origin)
      VALUES (NULL,?,?,?,?,?,'IMPORTED')`).run(
      noMatchStart, noMatchEnd, stats, 'candidate', 'J85-PC',
    ).lastInsertRowid);
    const beforeTasks = db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n;
    await assert.rejects(
      historianImportService.confirmWindows([noMatchId], 'task', { operatorName: 'J85测试操作员' }),
      /必须绑定已确认的生产批次/,
      'J85：无唯一生产批次时必须在创建任务前阻断',
    );
    assert.strictEqual(
      db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n,
      beforeTasks,
      'J85：阻断不得留下孤儿任务',
    );
    assert.strictEqual(
      db.prepare('SELECT status FROM steady_state_windows WHERE window_id=?').get(noMatchId).status,
      'candidate',
      'J85：阻断不得确认稳态窗',
    );
    console.log('TC67-J85 通过：生产 task 确认绑定批次，未归属窗 fail-closed 且无孤儿任务');
    process.exitCode = 0;
  } catch (error) {
    console.error('TC67-J85 失败:', error && error.stack ? error.stack : error);
    process.exitCode = 1;
  } finally {
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
