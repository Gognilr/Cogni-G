'use strict';

/* V6.0 F3: TC-BATCH-002/003，生产任务必须锚定已确认批次，且上下文来自批次过程窗。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-f3-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'f3.db'));
    const db = database.getDatabase();
    const { switchMode } = require(path.join(root, 'dist', 'services', 'runtime-mode-service'));
    const { productionBatchTaskService } = require(path.join(root, 'dist', 'services', 'production-batch-task-service'));
    const { taskRepository } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
    const { TaskType, TaskSource, ConfidentialityLevel } = require(path.join(root, 'dist', 'shared', 'enums'));
    const now = '2026-07-26T00:00:00.000Z';
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,locked_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('f3-batch', 'F3-PC', 'process', 'F3-001', '2026-07-20T00:00:00.000Z', '2026-07-20T02:00:00.000Z', 'confirmed', 'A', now, now, now);
    db.prepare(`INSERT INTO batch_process_windows (id,batch_id,process_code,window_start,window_end,window_type,confidence,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('f3-window', 'f3-batch', 'F3-PC', '2026-07-20T00:00:00.000Z', '2026-07-20T02:00:00.000Z', 'steady', 0.95, now);
    db.prepare('INSERT INTO historian_import_batches (file_name,file_sha256,imported_at,status) VALUES (?,?,?,?)').run('f3.csv', 'f3sha', now, 'processed');
    const importBatchId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
    db.prepare('INSERT INTO historian_samples (batch_id,field_code,sampled_at,value) VALUES (?,?,?,?)').run(importBatchId, 'f3_temp', '2026-07-20T00:30:00.000Z', 100);
    db.prepare('INSERT INTO historian_samples (batch_id,field_code,sampled_at,value) VALUES (?,?,?,?)').run(importBatchId, 'f3_temp', '2026-07-20T01:30:00.000Z', 104);
    switchMode('PRODUCTION', { name: 'F3 test' }, db);

    assert.throws(() => taskRepository.createTask({
      task_name: 'unbound', task_type: TaskType.CURRENT_OPTIMIZATION, task_source: TaskSource.MANUAL_CREATE,
      confidentiality_level: ConfidentialityLevel.NORMAL, target_summary: '', creator_name: 'F3',
    }), /必须绑定/, 'TC-BATCH-002: PRODUCTION 普通建任务入口不得绕过批次锚定');

    const created = productionBatchTaskService.create({ batch_id: 'f3-batch', creator_name: 'F3' });
    const task = db.prepare('SELECT production_batch_id,process_code,runtime_mode,evidence_status,data_quality_grade FROM analysis_tasks WHERE id=?').get(created.task_id);
    assert.deepStrictEqual(task, { production_batch_id: 'f3-batch', process_code: 'F3-PC', runtime_mode: 'PRODUCTION', evidence_status: 'batch_confirmed', data_quality_grade: 'A' });
    const metric = db.prepare('SELECT actual_value,current_value,average_value,data_source,sampled_at FROM task_process_metric_values WHERE task_id=? AND field_code=?').get(created.task_id, 'f3_temp');
    assert.deepStrictEqual(metric, { actual_value: 102, current_value: 102, average_value: 102, data_source: 'historian', sampled_at: '2026-07-20T00:00:00.000Z' }, 'TC-BATCH-003: 不重复手填，过程窗样本自动聚合入任务上下文并附来源');
    assert.throws(() => productionBatchTaskService.create({ batch_id: 'missing', creator_name: 'F3' }), /不存在/);
    const taskIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'task.ts'), 'utf8');
    const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const gateway = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js'), 'utf8');
    assert.match(taskIpc, /task:createFromProductionBatch/, 'F3 IPC must be registered');
    assert.match(taskIpc, /parseIpcInput\(z\.object/, 'F3 IPC must validate its DTO');
    assert.match(preload, /createFromProductionBatch:\s*\(input/, 'F3 IPC must be exposed through preload');
    assert.match(gateway, /pipelineCreateTaskFromBatch/, 'F2 confirmed batch card must expose the task action');
    assert.match(gateway, /window\.api\.task\.createFromProductionBatch/, 'F2 batch card must call the F3 IPC');
    console.log('V6.0 F3 production batch task regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
