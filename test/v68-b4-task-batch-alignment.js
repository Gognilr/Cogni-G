'use strict';

/** V6.8 B4：文件任务确定性批次对齐、歧义待办、幂等、晚到批次重试与迁移边界。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
let exitCode = 1;

async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-b4-'));
  let databaseModule;
  try {
    app.setPath('userData', userData);
    databaseModule = require(path.join(root, 'dist', 'main', 'database'));
    databaseModule.initDatabase(path.join(userData, 'b4.db'));
    const db = databaseModule.getDatabase();
    const migrations = require(path.join(root, 'dist', 'main', 'db-migrations'));
    const registry = require(path.join(root, 'dist', 'main', 'migrations', 'registry'));
    const BetterSqlite = require('better-sqlite3');
    const migration = registry.VERSIONED_MIGRATIONS.find(item => item.version === 103);
    assert.ok(migration, 'v103 必须位于唯一版本迁移登记表');
    assert.strictEqual(db.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION, '新库必须安装到最新迁移');

    const migrationProbe = new BetterSqlite(':memory:');
    migrationProbe.exec(`CREATE TABLE analysis_tasks(id INTEGER PRIMARY KEY);
      CREATE TABLE steady_state_windows(window_id INTEGER PRIMARY KEY);
      CREATE TABLE production_batches(id TEXT PRIMARY KEY);`);
    migration.run(migrationProbe);
    assert.ok(migrationProbe.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_batch_alignment_reviews'").get(), '存量升级必须建出批次对齐待办表');
    migrationProbe.exec(migrations.V103_REVERSE_SQL);
    assert.strictEqual(migrationProbe.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='task_batch_alignment_reviews'").get().n, 0, 'v103 反向脚本必须删除待办表');
    migrationProbe.close();

    const rollbackProbe = new BetterSqlite(':memory:');
    rollbackProbe.exec(`CREATE TABLE analysis_tasks(id INTEGER PRIMARY KEY);
      CREATE TABLE steady_state_windows(window_id INTEGER PRIMARY KEY);
      CREATE TABLE production_batches(id TEXT PRIMARY KEY);
      CREATE TABLE task_batch_alignment_reviews(review_id TEXT PRIMARY KEY);`);
    assert.throws(() => migration.run(rollbackProbe), '畸形同名 v103 表必须使迁移校验失败');
    assert.strictEqual(rollbackProbe.prepare('PRAGMA table_info(task_batch_alignment_reviews)').all().map(row => row.name).join(','), 'review_id', 'v103 失败不得改写预存表');
    assert.strictEqual(rollbackProbe.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name='idx_task_batch_alignment_reviews_status'").get().n, 0, 'v103 失败必须回滚同包索引');
    rollbackProbe.close();

    const now = new Date().toISOString();
    const process = suffix => `b4_${suffix}_${Date.now()}_${Math.random().toString(16).slice(2, 7)}`;
    const addProcess = code => db.prepare(`INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)`).run(code, code);
    const addBatch = (id, processCode, start, end, status = 'confirmed') => {
      db.prepare(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,created_at,updated_at)
        VALUES(?,?,'production',?,?,?,?)`).run(id, processCode, `NO-${id}`, status, now, now);
      db.prepare(`INSERT INTO batch_process_windows(id,batch_id,process_code,window_start,window_end,window_type,confidence,alignment_method,created_at)
        VALUES(?,?,?,?,?,'production_cycle',1,'B4_TEST',?)`).run(`cycle:${id}`, id, processCode, start, end, now);
    };
    const addTaskWindow = (processCode, label, start, end) => {
      const task = db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_source,creator_name,
          confidentiality_level,target_summary,process_code,evidence_status)
        VALUES(?,?, 'current_optimization','manual_create','B4 test','normal','文件来源测试任务；尚未关联确认生产批次',?,'file_source')`)
        .run(`AT-B4-${label}-${Math.random().toString(16).slice(2, 8)}`, `B4 ${label}`, processCode);
      const window = db.prepare(`INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,task_id,process_code)
        VALUES(NULL,?,?,'{"b4_field":{"mean":1,"std":0,"slope":0,"n":5}}','confirmed',?,?)`)
        .run(start, end, Number(task.lastInsertRowid), processCode);
      return { taskId: Number(task.lastInsertRowid), windowId: Number(window.lastInsertRowid) };
    };

    const service = require(path.join(root, 'dist', 'services', 'task-batch-alignment-service')).taskBatchAlignmentService;

    const uniqueProcess = process('unique'); addProcess(uniqueProcess);
    addBatch('b4-unique-batch', uniqueProcess, '2026-03-01T00:00:00.000Z', '2026-03-02T00:00:00.000Z');
    const unique = addTaskWindow(uniqueProcess, 'unique', '2026-03-01T05:00:00.000Z', '2026-03-01T08:00:00.000Z');
    const linked = service.alignFileTask(unique.taskId, unique.windowId, 'B4 操作员');
    assert.strictEqual(linked.status, 'LINKED', '唯一已确认的完整包含候选应自动关联');
    assert.strictEqual(db.prepare('SELECT production_batch_id FROM analysis_tasks WHERE id=?').get(unique.taskId).production_batch_id, 'b4-unique-batch');
    assert.strictEqual(db.prepare('SELECT evidence_status FROM analysis_tasks WHERE id=?').get(unique.taskId).evidence_status, 'batch_confirmed', '成功关联应升级任务证据依据');
    assert.strictEqual(db.prepare('SELECT batch_id FROM batch_process_windows WHERE steady_state_window_id=? AND window_type=\'steady\'').get(unique.windowId).batch_id, 'b4-unique-batch', '稳态窗批次装配链必须保留');
    assert.strictEqual(db.prepare('SELECT status FROM task_batch_alignment_reviews WHERE task_id=?').get(unique.taskId).status, 'LINKED', '成功对齐必须留下台账');
    const auditCount = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='FILE_TASK_BATCH_ALIGNMENT_RECORDED' AND action_target_id=?").get(unique.taskId).n;
    assert.strictEqual(auditCount, 1, '自动关联必须写入审计链');
    assert.strictEqual(service.alignFileTask(unique.taskId, unique.windowId, 'B4 操作员').status, 'ALREADY_LINKED', '重复执行必须幂等');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='FILE_TASK_BATCH_ALIGNMENT_RECORDED' AND action_target_id=?").get(unique.taskId).n, auditCount, '幂等重放不得重复审计');

    const materialProcess = process('material'); addProcess(materialProcess);
    addBatch('b4-material-a', materialProcess, '2026-03-10T00:00:00.000Z', '2026-03-11T00:00:00.000Z');
    addBatch('b4-material-b', materialProcess, '2026-03-10T00:00:00.000Z', '2026-03-12T00:00:00.000Z');
    db.prepare(`INSERT INTO material_lots(id,material_code,material_name,supplier_lot_no,created_at)
      VALUES('b4-material-lot','B4-RAW','B4 原料','MAT-2026-0310',?)`).run(now);
    db.prepare(`INSERT INTO batch_material_links(batch_id,material_lot_id,relation_type,created_at)
      VALUES('b4-material-b','b4-material-lot','raw_material',?)`).run(now);
    const material = addTaskWindow(materialProcess, 'material', '2026-03-10T05:00:00.000Z', '2026-03-10T08:00:00.000Z');
    db.prepare(`INSERT INTO task_raw_materials(task_id,material_type_code,material_type_name,material_batch_code)
      VALUES(?,'B4-RAW','B4 原料','MAT-2026-0310')`).run(material.taskId);
    assert.strictEqual(service.alignFileTask(material.taskId, material.windowId, 'B4 操作员').production_batch_id, 'b4-material-b', '原料批号可在多个时间候选中唯一消歧');

    const ambiguousProcess = process('ambiguous'); addProcess(ambiguousProcess);
    addBatch('b4-ambiguous-a', ambiguousProcess, '2026-04-01T00:00:00.000Z', '2026-04-02T00:00:00.000Z');
    addBatch('b4-ambiguous-b', ambiguousProcess, '2026-04-01T00:00:00.000Z', '2026-04-03T00:00:00.000Z');
    const ambiguous = addTaskWindow(ambiguousProcess, 'ambiguous', '2026-04-01T05:00:00.000Z', '2026-04-01T08:00:00.000Z');
    const pending = service.alignFileTask(ambiguous.taskId, ambiguous.windowId, 'B4 操作员');
    assert.strictEqual(pending.status, 'AMBIGUOUS', '多个候选必须记为歧义（S3-3：不进待办、不自选、样本不入训练）');
    assert.deepStrictEqual(pending.candidate_batch_ids, ['b4-ambiguous-a', 'b4-ambiguous-b'], '不得静默选最近一个批次');
    assert.strictEqual(db.prepare('SELECT evidence_status FROM analysis_tasks WHERE id=?').get(ambiguous.taskId).evidence_status, 'file_source', '歧义不得升级任务证据等级');
    assert.strictEqual(service.listPending(ambiguousProcess).length, 0, 'S3-3：歧义不再进入数据工程待办');
    assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='TASK_BATCH_ALIGNMENT_AMBIGUOUS' AND action_target_id=?").get(ambiguous.taskId).n, 1, '歧义必须留审计');

    const materialConflictProcess = process('materialconflict'); addProcess(materialConflictProcess);
    addBatch('b4-material-conflict', materialConflictProcess, '2026-04-10T00:00:00.000Z', '2026-04-11T00:00:00.000Z');
    const materialConflict = addTaskWindow(materialConflictProcess, 'material-conflict', '2026-04-10T05:00:00.000Z', '2026-04-10T08:00:00.000Z');
    db.prepare(`INSERT INTO task_raw_materials(task_id,material_type_code,material_type_name,material_batch_code)
      VALUES(?,'B4-RAW','B4 原料','MAT-NOT-LINKED')`).run(materialConflict.taskId);
    const conflict = service.alignFileTask(materialConflict.taskId, materialConflict.windowId, 'B4 操作员');
    assert.strictEqual(conflict.status, 'AMBIGUOUS', '原料批号与候选装配链冲突时不得自动关联');
    assert.deepStrictEqual(conflict.candidate_batch_ids, ['b4-material-conflict']);

    const noMatchProcess = process('none'); addProcess(noMatchProcess);
    const noMatch = addTaskWindow(noMatchProcess, 'none', '2026-05-01T05:00:00.000Z', '2026-05-01T08:00:00.000Z');
    assert.strictEqual(service.alignFileTask(noMatch.taskId, noMatch.windowId).status, 'NO_MATCH', '无候选应正常返回');
    assert.strictEqual(db.prepare('SELECT evidence_status FROM analysis_tasks WHERE id=?').get(noMatch.taskId).evidence_status, 'file_source', '无候选任务仍保持可分析的文件来源状态');

    const draftProcess = process('draft'); addProcess(draftProcess);
    addBatch('b4-unconfirmed-batch', draftProcess, '2026-06-01T00:00:00.000Z', '2026-06-02T00:00:00.000Z', 'draft');
    const draft = addTaskWindow(draftProcess, 'unconfirmed', '2026-06-01T05:00:00.000Z', '2026-06-01T08:00:00.000Z');
    assert.strictEqual(service.alignFileTask(draft.taskId, draft.windowId).status, 'NO_MATCH', '未确认批次不能成为自动关联候选');

    const lateProcess = process('late'); addProcess(lateProcess);
    const late = addTaskWindow(lateProcess, 'late', '2026-07-01T05:00:00.000Z', '2026-07-01T08:00:00.000Z');
    assert.strictEqual(service.alignFileTask(late.taskId, late.windowId).status, 'NO_MATCH', '批次尚未确认时只保留文件来源');
    addBatch('b4-late-batch', lateProcess, '2026-07-01T00:00:00.000Z', '2026-07-02T00:00:00.000Z');
    const lateResults = service.alignTasksForConfirmedBatch('b4-late-batch', 'B4 装配确认人');
    assert.strictEqual(lateResults.length, 1, '新批次确认后应重试匹配时间窗内的文件来源任务');
    assert.strictEqual(lateResults[0].status, 'LINKED');
    assert.strictEqual(db.prepare('SELECT production_batch_id FROM analysis_tasks WHERE id=?').get(late.taskId).production_batch_id, 'b4-late-batch');

    exitCode = 0;
    console.log('V6.8 B4 task batch alignment regression passed');
  } catch (error) {
    console.error(error && error.stack || error);
    try { if (databaseModule) databaseModule.closeDatabase(); } catch (_e) {}
    exitCode = 1;
  } finally {
    try { if (databaseModule) databaseModule.closeDatabase(); } catch (_e) {}
    app.exit(exitCode);
  }
}

main();
