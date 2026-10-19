'use strict';

/** V6.8 B5：导入完成页交接到任务的幂等、范围、快照和原子性回归。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-b5-'));
  let database;
  let exitCode = 1;
  const originalRuntimeMode = process.env.COGNIG_RUNTIME_MODE;
  try {
    app.setPath('userData', dir);
    process.env.COGNIG_RUNTIME_MODE = 'PRODUCTION';
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'b5.db'));
    if (originalRuntimeMode === undefined) delete process.env.COGNIG_RUNTIME_MODE;
    else process.env.COGNIG_RUNTIME_MODE = originalRuntimeMode;
    const db = database.getDatabase();
    const migrations = require(path.join(root, 'dist', 'main', 'db-migrations'));
    assert.ok(migrations.LATEST_MIGRATION_VERSION >= 104, 'B5 回归必须运行包含 v104 的迁移');
    assert.strictEqual(db.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION, '新库必须应用到最新迁移');
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_import_handoff_links'").get(),
      '任务回执幂等关联表必须存在');

    const processCode = 'needle_coke';
    db.prepare(`INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin)
      VALUES (?, 'B5 隔离回归工艺', 1)`).run(processCode);
    const userId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES ('v68-b5-operator','V6.8 B5 操作员','x','admin',1)`).run().lastInsertRowid);
    const fields = {};
    for (const suffix of ['a','b','c']) {
      const code = `b5_temperature_${suffix}_${Date.now()}`;
      db.prepare(`INSERT INTO field_dictionary
        (field_code,field_name,unit,data_type,field_category,standard_field_type,process_code)
        VALUES (?,?,?,'number','process','temperature',?)`).run(code, `B5 ${suffix} 温度`, 'c', processCode);
      fields[suffix] = code;
    }

    const receiptService = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
    const historianRaw = require(path.join(root, 'dist', 'services', 'historian-raw-layer'));
    const handoffService = require(path.join(root, 'dist', 'services', 'task-import-handoff-service')).taskImportHandoffService;
    const taskRepository = require(path.join(root, 'dist', 'repositories', 'task-repository')).taskRepository;
    const hash = value => crypto.createHash('sha256').update(value).digest('hex');
    let receiptSequence = 0;
    const createReceipt = (suffix, code, values, status = 'imported') => {
      const startDate = new Date(Date.parse('2026-09-04T00:00:00.000Z') + receiptSequence++ * 3_600_000);
      const start = startDate.toISOString();
      const end = new Date(startDate.getTime() + 3_600_000).toISOString();
      const fileName = `b5-${suffix}.csv`;
      const fileSha = hash(`V6.8 B5 ${suffix}`);
      const batchId = receiptService.writeImportReceipt({
        fileName, fileSha256: fileSha, rowCount: values.length, timeFrom: start, timeTo: end,
        status, importedBy: 'V6.8 B5 操作员', processCode,
        sourceDeclaredBy: 'V6.8 B5 操作员', sourceDeclaredAt: new Date().toISOString(),
      }, db);
      if (code) {
        const lineage = receiptService.recordAggregateFileLineage({
          batchId, fileName, fileSha256: fileSha, sourceSystem: 'DCS_FILE_EXPORT',
          declaredBy: 'V6.8 B5 操作员', declaredAt: new Date().toISOString(), qualityCode: 'GOOD', qualityGrade: 'B',
          fields: [{ fieldCode: code, tag: `B5-${suffix}`, firstTimestamp: start }],
        }, db);
        assert.strictEqual(lineage.records, 1, `回执字段血缘登记失败：${JSON.stringify(lineage.skipped)}`);
        db.prepare(`INSERT INTO historian_receipt_bindings
          (batch_id,profile_id,profile_version,mapping_revision,reason,actor_name,created_at)
          VALUES (?,NULL,NULL,NULL,'IMPORT','V6.8 B5 操作员',?)`).run(batchId, new Date().toISOString());
        const tag = `B5-${suffix}`;
        historianRaw.writeRawColumn(db, batchId, { tag, columnIndex: 0 }, values.map((value, index) => ({
          sampledAt: new Date(startDate.getTime() + index * 20 * 60_000).toISOString().slice(0, 19), value,
        })));
        const binding = { byTag: new Map([[historianRaw.normalizeRawTag(tag), { field_code: code, scale: 1, offset: 0 }]]), ignored: new Set() };
        db.transaction(() => historianRaw.deriveReceiptFields(db, batchId, binding, new Set([code])))();
      }
      return { batchId, fileSha };
    };

    const actor = { user_id: userId, name: 'V6.8 B5 操作员' };
    const receiptA = createReceipt('series-a', fields.a, [2, 4, 6]);
    const beforeProdSnapshots = db.prepare('SELECT COUNT(*) AS n FROM production_evidence_snapshots').get().n;
    const withPreparedHash = request => {
      const preview = handoffService.previewEvidenceWindow(request.batch_id, request.process_code,
        request.window_mode || 'auto', userId);
      return preview ? { ...request, expected_prepared_sha256: preview.prepared_sha256 } : request;
    };
    const requestA = withPreparedHash({
      batch_id: receiptA.batchId, process_code: processCode, mode: 'create',
      analysis_purpose: '核对升温段稳定性', actor, window_mode: 'whole_file',
    });
    const created = handoffService.handoff(requestA);
    assert.strictEqual(created.source_kind, 'HISTORIAN_TIMESERIES');
    assert.strictEqual(created.added_field_count, 1);
    assert.strictEqual(created.linked_only, false);
    const task = taskRepository.getTaskById(created.task_id);
    assert.strictEqual(task.evidence_status, 'file_source', 'PRODUCTION 任务必须如实标为文件来源');
    assert.strictEqual(task.process_code, processCode);
    assert.strictEqual(task.responsible_user_id, userId, '默认责任人取当前操作员');
    assert.strictEqual(task.executor_user_id, userId, '默认执行人取当前操作员');
    assert.strictEqual(db.prepare(`SELECT AVG(actual_value) AS value FROM task_process_metric_values
      WHERE task_id=? AND field_code=?`).get(created.task_id, fields.a).value, 4, '时序样本应按整份文件范围汇总');
    const evidenceWindow = db.prepare(`SELECT evidence_window_start,evidence_window_end,evidence_window_source
      FROM analysis_tasks WHERE id=?`).get(created.task_id);
    assert.strictEqual(evidenceWindow.evidence_window_source, 'file_import_range');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM steady_state_windows WHERE task_id=?').get(created.task_id).n,
      0, '普通文件范围不得伪造成稳态窗');
    const snapshot = db.prepare(`SELECT source_kind,evidence_status,payload_json FROM task_file_evidence_snapshots
      WHERE task_id=?`).get(created.task_id);
    assert.deepStrictEqual({ source_kind: snapshot.source_kind, evidence_status: snapshot.evidence_status },
      { source_kind: 'HISTORIAN_FILE_WINDOW', evidence_status: 'BLOCKED' });
    const payload = JSON.parse(snapshot.payload_json);
    assert.strictEqual(payload.evidence_window.start, evidenceWindow.evidence_window_start);
    assert.strictEqual(payload.facts[0].locator.range_kind, 'file_import_range');
    assert.strictEqual(payload.facts[0].locator.window_id, null, '文件范围定位不得杜撰 steady_state_windows.window_id');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM production_evidence_snapshots').get().n,
      beforeProdSnapshots, 'B5 文件来源快照不得进入 C1 生产准入快照');
    assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM task_import_handoff_links
      WHERE batch_id=? AND task_id=?`).get(receiptA.batchId, created.task_id).n, 1);
    assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='TASK_IMPORT_RECEIPT_LINKED'
      AND action_target_id=?`).get(created.task_id).n, 1, '回执交接必须审计');

    const replay = handoffService.handoff(withPreparedHash(requestA));
    assert.strictEqual(replay.task_id, created.task_id, '重复点击必须返回同一任务');
    assert.strictEqual(replay.idempotent_replay, true);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_file_evidence_snapshots WHERE task_id=?').get(created.task_id).n,
      1, '幂等重放不得重复发布快照');
    assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM task_import_handoff_links WHERE batch_id=?`).get(receiptA.batchId).n,
      1, '幂等重放不得重复写回执关联');
    assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='TASK_IMPORT_RECEIPT_LINKED'
      AND action_target_id=?`).get(created.task_id).n, 1, '幂等重放不得重复审计');
    assert.throws(() => handoffService.handoff(withPreparedHash({ ...requestA, analysis_purpose: '另一项分析目的' })),
      error => error.errorCode === 'B5_IDEMPOTENCY_CONFLICT');

    const taskToSupplement = taskRepository.createTask({
      task_name: 'B5 已有草稿任务', task_type: 'current_optimization', task_source: 'manual_create',
      confidentiality_level: 'normal', target_summary: 'B5 existing task', creator_name: actor.name,
      creator_user_id: userId, process_code: processCode, production_batch_id: null,
    });
    const existingArea = Number(db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index)
      VALUES (?,'B5-EXIST','B5 已有区域',0)`).run(taskToSupplement.id).lastInsertRowid);
    const existingStage = Number(db.prepare(`INSERT INTO task_process_stages
      (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,'B5-EXIST','B5 已有工段',0)`)
      .run(taskToSupplement.id, existingArea).lastInsertRowid);
    const existingUnit = Number(db.prepare(`INSERT INTO task_process_units
      (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)
      VALUES (?,?,'B5-EXIST','B5 已有装置','unit',0)`).run(taskToSupplement.id, existingStage).lastInsertRowid);
    db.prepare(`INSERT INTO task_process_metric_values
      (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,unit,actual_value)
      VALUES (?,?,?,?,?,'c',77)`).run(taskToSupplement.id, existingStage, existingUnit, fields.a, '已有值');

    const receiptB = createReceipt('series-b', fields.b, [10, 14]);
    const attached = handoffService.handoff(withPreparedHash({
      batch_id: receiptB.batchId, process_code: processCode, mode: 'attach', task_id: taskToSupplement.id,
      analysis_purpose: '补入另一字段作对照', actor, window_mode: 'whole_file',
    }));
    assert.strictEqual(attached.task_id, taskToSupplement.id);
    assert.strictEqual(attached.added_field_count, 1);
    assert.strictEqual(db.prepare(`SELECT actual_value FROM task_process_metric_values
      WHERE task_id=? AND field_code=?`).get(taskToSupplement.id, fields.a).actual_value, 77,
    '补入不得覆盖已有任务值');
    assert.strictEqual(db.prepare(`SELECT AVG(actual_value) AS value FROM task_process_metric_values
      WHERE task_id=? AND field_code=?`).get(taskToSupplement.id, fields.b).value, 12);

    const receiptCollision = createReceipt('series-collision', fields.a, [1, 3]);
    const linkCountBeforeCollision = db.prepare('SELECT COUNT(*) AS n FROM task_import_handoff_links').get().n;
    assert.throws(() => handoffService.handoff(withPreparedHash({
      batch_id: receiptCollision.batchId, process_code: processCode, mode: 'attach', task_id: taskToSupplement.id,
      analysis_purpose: '重复字段必须阻断', actor, window_mode: 'whole_file',
    })), error => error.errorCode === 'B5_TASK_FIELD_CONFLICT' && error.message.includes(fields.a)
      && error.message.includes('从历史库取时序'));  // ㉔：拒绝必须给出正确出路
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_import_handoff_links').get().n,
      linkCountBeforeCollision, '字段冲突时不得留下回执关联');

    const receiptFacts = createReceipt('facts', null, [], 'facts_imported');
    const factsTask = handoffService.handoff({
      batch_id: receiptFacts.batchId, process_code: processCode, mode: 'create',
      analysis_purpose: '追溯生产周期来源', actor,
    });
    assert.strictEqual(factsTask.source_kind, 'CONTROLLED_FACTS');
    assert.strictEqual(factsTask.linked_only, true);
    assert.strictEqual(factsTask.added_field_count, 0);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_file_evidence_snapshots WHERE task_id=?').get(factsTask.task_id).n,
      0, '无测点值的受控事实不得伪造逐值快照');

    const receiptFailure = createReceipt('forced-failure', fields.c, [8, 9]);
    const beforeTasks = db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n;
    const beforeLinks = db.prepare('SELECT COUNT(*) AS n FROM task_import_handoff_links').get().n;
    db.exec(`CREATE TRIGGER b5_test_fail_snapshot BEFORE INSERT ON task_file_evidence_snapshots
      BEGIN SELECT RAISE(ABORT,'B5 forced snapshot failure'); END`);
    let failed = null;
    try {
      handoffService.handoff(withPreparedHash({
        batch_id: receiptFailure.batchId, process_code: processCode, mode: 'create',
        analysis_purpose: '验证事务回滚', actor, window_mode: 'whole_file',
      }));
    } catch (error) { failed = error; }
    finally { db.exec('DROP TRIGGER IF EXISTS b5_test_fail_snapshot'); }
    assert.ok(failed, '快照发布失败必须让整个任务交接失败');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n, beforeTasks,
      '快照失败后新任务必须回滚');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_import_handoff_links').get().n, beforeLinks,
      '快照失败后回执关联必须回滚');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_process_metric_values WHERE field_code=?').get(fields.c).n,
      0, '快照失败后任务值必须回滚');

    const ui = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js'), 'utf8');
    const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'task.ts'), 'utf8');
    assert.match(ui, /_confirmImport[\s\S]*?_persistReceiptDraft\(\)/, '时序导入成功后必须保存可恢复回执');
    assert.match(ui, /_confirmFacts[\s\S]*?_persistReceiptDraft\(\)/, '受控事实导入成功后必须保存可恢复回执');
    assert.match(ui, /localStorage\.setItem\(_recoveryKey/, '退出页面后必须保留可恢复的回执和表单进度');
    assert.match(ui, /localStorage\.getItem\(_recoveryKey/, '重进页面必须重新读取持久回执');
    assert.match(ui, /用这份数据建任务/);
    assert.match(ui, /补进已有任务/);
    assert.match(preload, /handoffImportedReceipt[\s\S]*?task:handoffImportedReceipt/);
    assert.match(ipc, /task:handoffImportedReceipt[\s\S]*?assertImportBatch[\s\S]*?assertProcessScope/,
      '服务端必须校验回执和工艺权限');

    exitCode = 0;
    console.log('V6.8 B5 import-task handoff regression passed (create, supplement, recovery wiring, idempotency, rollback)');
  } finally {
    if (originalRuntimeMode === undefined) delete process.env.COGNIG_RUNTIME_MODE;
    else process.env.COGNIG_RUNTIME_MODE = originalRuntimeMode;
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.exit(exitCode);
  }
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
