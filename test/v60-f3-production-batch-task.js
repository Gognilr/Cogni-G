'use strict';

/* V6.0 F3 / V6.8 B1: 文件来源任务只需注册工艺；批次任务仍从已确认批次装配上下文。 */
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
    db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active,created_at)
      VALUES (?,?,?,?,1,?)`).run('f3-admin', 'F3 管理员', 'test-only-hash', 'admin', now);
    const assigneeUserId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
    // V6.4 O64-3 收口时补 locked_by：批次确认是具名行为，而窗口聚合值的派生血缘正是以
    // 「谁在何时确认锁定了这个批次」作为核验凭据。原夹具只写了 locked_at，没有锁定人，
    // 按新口径就是"凭据不齐"，派生行只能是 UNVERIFIED。补的是夹具的残缺，不是放宽服务端。
    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,locked_at,locked_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('f3-batch', 'F3-PC', 'process', 'F3-001', '2026-07-20T00:00:00', '2026-07-20T02:00:00', 'confirmed', 'A', now, 'F3 管理员', now, now);
    db.prepare('INSERT INTO process_defs (process_code,process_name) VALUES (?,?)').run('F3-PC', 'F3 测试工艺');
    db.prepare(`INSERT INTO batch_process_windows (id,batch_id,process_code,window_start,window_end,window_type,confidence,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('f3-window', 'f3-batch', 'F3-PC', '2026-07-20T00:00:00', '2026-07-20T02:00:00', 'steady', 0.95, now);
    // 单位不可省：C1 要求任务事实与血缘的单位都非空且相等，无单位的字段本就不该成为权威证据。
    db.prepare('INSERT INTO field_dictionary (field_code,field_name,process_code,unit) VALUES (?,?,?,?)').run('f3_temp', 'F3 温度', 'F3-PC', '℃');
    db.prepare('INSERT INTO field_dictionary (field_code,field_name,process_code) VALUES (?,?,?)').run('other_temp', '其他工艺温度', 'OTHER-PC');
    const { writeImportReceipt } = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
    const { writeRawColumn, deriveReceiptFields } = require(path.join(root, 'dist', 'services', 'historian-raw-layer'));
    const fileSha = value => require('crypto').createHash('sha256').update(value).digest('hex');
    const createReceipt = (fileName, sha, fields) => {
      const sourceFileSha256 = fileSha(sha);
      const batchId = writeImportReceipt({ fileName, fileSha256: sourceFileSha256, rowCount: fields.length,
        timeFrom: '2026-07-20T00:00:00', timeTo: '2026-07-20T02:00:00', status: 'processed', importedBy: 'F3 管理员',
        processCode: 'F3-PC', sourceDeclaredBy: 'gate', sourceDeclaredAt: now, dataOrigin: 'IMPORTED' }, db);
      db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at)
        VALUES (?,NULL,'IMPORT',?)`).run(batchId, now);
      const byTag = new Map();
      let columnIndex = 0;
      for (const field of fields) {
        const tag = `${fileName}-${field.fieldCode}`;
        writeRawColumn(db, batchId, { tag, columnIndex: ++columnIndex }, [{ sampledAt: field.sampledAt, value: field.value }]);
        byTag.set(tag.toUpperCase(), { field_code: field.fieldCode, scale: 1, offset: 0 });
      }
      db.transaction(() => deriveReceiptFields(db, batchId, { byTag, ignored: new Set() }, new Set(fields.map(field => field.fieldCode))))();
      return { batchId, sourceFileSha256 };
    };
    const firstReceipt = createReceipt('f3.csv', 'f3sha', [
      { fieldCode: 'f3_temp', sampledAt: '2026-07-20T00:30:00', value: 100 },
    ]);
    const secondReceipt = createReceipt('f3-2.csv', 'f3sha2', [
      { fieldCode: 'f3_temp', sampledAt: '2026-07-20T01:30:00', value: 104 },
      { fieldCode: 'other_temp', sampledAt: '2026-07-20T01:00:00', value: 999 },
    ]);
    const importBatchId = firstReceipt.batchId;
    const secondImportBatchId = secondReceipt.batchId;
    // V6.4 O64-1/O64-3：两条回执的聚合级血缘走真实登记服务补齐（不直插表）。原夹具直接写
    // historian_samples 而从未登记过血缘，于是窗口聚合值没有可追溯上游，派生血缘只能落
    // UNVERIFIED、快照必被 C1_LINEAGE_UNVERIFIED 阻断。这同样是夹具的残缺：现场数据一定经
    // 导入回执进来，回执必带聚合血缘。
    const { recordAggregateFileLineage } = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
    for (const [receiptId, fileName, sha] of [[importBatchId, 'f3.csv', firstReceipt.sourceFileSha256], [secondImportBatchId, 'f3-2.csv', secondReceipt.sourceFileSha256]]) {
      const lin = recordAggregateFileLineage({
        batchId: receiptId, fileName, fileSha256: sha, sourceSystem: 'DCS_FILE_EXPORT',
        declaredBy: 'F3 管理员', declaredAt: now, qualityCode: 'GOOD', qualityGrade: 'A',
        fields: [{ fieldCode: 'f3_temp', tag: 'TI-F3', firstTimestamp: '2026-07-20T00:30:00' }],
      }, db);
      assert.strictEqual(lin.records, 1, `回执 ${receiptId} 的聚合血缘必须登记成功：${JSON.stringify(lin.skipped)}`);
    }
    // V6.4 Q1 收口时补：D1 让"由已确认批次建任务"在同事务内自动发布权威证据快照，
    // 而快照发布要过 `governance_acl_grants`（fail-closed，无 admin 旁路）。本夹具建于 V6.0，
    // 那时这层还不存在，于是 D1 落地后本用例就红在"缺少匹配的业务授权"。
    // 这是 §7 O64-2 登记的"授予路径已补、各下游链路未逐条验证"里的一条：修法是让夹具里的
    // 用户**真的被授权**（走真实 grantAccess，不直插表），不是把服务端的 fail-closed 放开。
    const { governanceService } = require(path.join(root, 'dist', 'services', 'governance-service'));
    governanceService.grantAccess(
      { userId: assigneeUserId, name: 'F3 管理员', role: 'admin' }, assigneeUserId, 'PROCESS_ENGINEER',
      {
        action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: 'f3-batch',
        scope: governanceService.resolveResourceScope('PRODUCTION_BATCH', 'f3-batch'),
      },
    );
    switchMode('PRODUCTION', { name: 'F3 test' }, db);

    const baseTask = {
      task_type: TaskType.CURRENT_OPTIMIZATION, task_source: TaskSource.MANUAL_CREATE,
      confidentiality_level: ConfidentialityLevel.NORMAL, target_summary: '', creator_name: 'F3',
    };
    assert.throws(() => taskRepository.createTask({ ...baseTask, task_name: 'missing-process' }), /必须指定工艺/,
      'B1: PRODUCTION 文件来源任务必须指定工艺');
    assert.throws(() => taskRepository.createTask({ ...baseTask, task_name: 'unregistered-process', process_code: 'MISSING-PC' }), /工艺未注册/,
      'B1: PRODUCTION 文件来源任务不得绑定不存在的工艺');
    const fileTask = taskRepository.createTask({ ...baseTask, task_name: 'file-source-task', process_code: 'F3-PC' });
    const fileTaskBasis = db.prepare('SELECT production_batch_id,process_code,runtime_mode,evidence_status FROM analysis_tasks WHERE id=?').get(fileTask.id);
    assert.deepStrictEqual(fileTaskBasis, {
      production_batch_id: null, process_code: 'F3-PC', runtime_mode: 'PRODUCTION', evidence_status: 'file_source',
    }, 'B1: 无批次正式任务记录文件来源证据分类与工艺');

    const preview = productionBatchTaskService.preview({ batch_id: 'f3-batch' });
    assert.strictEqual(preview.field_count, 1, '创建前摘要必须排除重叠时间窗内的其他工艺字段');
    assert.deepStrictEqual(preview.source_import_batches, [importBatchId, secondImportBatchId], '来源回执必须覆盖窗口内全部相关文件');
    const created = productionBatchTaskService.create({
      batch_id: 'f3-batch', creator_name: 'F3', creator_user_id: assigneeUserId,
      responsible_user_id: assigneeUserId, executor_user_id: assigneeUserId,
    });
    assert.deepStrictEqual(created.source_import_batches, [importBatchId, secondImportBatchId]);
    const task = db.prepare('SELECT production_batch_id,process_code,runtime_mode,evidence_status,data_quality_grade FROM analysis_tasks WHERE id=?').get(created.task_id);
    assert.deepStrictEqual(task, { production_batch_id: 'f3-batch', process_code: 'F3-PC', runtime_mode: 'PRODUCTION', evidence_status: 'batch_confirmed', data_quality_grade: 'A' });
    const metric = db.prepare('SELECT actual_value,current_value,average_value,data_source,sampled_at FROM task_process_metric_values WHERE task_id=? AND field_code=?').get(created.task_id, 'f3_temp');
    assert.deepStrictEqual(metric, { actual_value: 102, current_value: 102, average_value: 102, data_source: 'historian', sampled_at: '2026-07-20T00:00:00' }, 'TC-BATCH-003: 不重复手填，过程窗样本自动聚合入任务上下文并附来源');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_process_metric_values WHERE task_id=? AND field_code=?').get(created.task_id, 'other_temp').n, 0, '重叠时间窗的其他工艺字段不得串入任务上下文');
    const retried = productionBatchTaskService.create({
      batch_id: 'f3-batch', creator_name: 'F3', creator_user_id: assigneeUserId,
      responsible_user_id: assigneeUserId, executor_user_id: assigneeUserId,
    });
    assert.strictEqual(retried.task_id, created.task_id, '同批次同用途重试必须复用原任务');
    assert.strictEqual(retried.reused, true);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks WHERE production_batch_id=?').get('f3-batch').n, 1, '重复点击不得产生第二个生产任务');
    assert.throws(() => productionBatchTaskService.create({
      batch_id: 'missing', creator_name: 'F3', creator_user_id: assigneeUserId,
      responsible_user_id: assigneeUserId, executor_user_id: assigneeUserId,
    }), /不存在/);
    const taskIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'task.ts'), 'utf8');
    const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const batchList = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'pipeline-batch-list.js'), 'utf8');
    assert.match(taskIpc, /task:createFromProductionBatch/, 'F3 IPC must be registered');
    assert.match(taskIpc, /parseIpcInput\(z\.object/, 'F3 IPC must validate its DTO');
    assert.match(preload, /createFromProductionBatch:\s*\(input/, 'F3 IPC must be exposed through preload');
    assert.match(batchList, /previewFromProductionBatch/, 'confirmed batch card must show a server-derived preview before creation');
    assert.match(batchList, /window\.api\.task\.createFromProductionBatch/, 'confirmed batch card must call the F3 IPC');
    console.log('V6.0 F3 production batch task regression passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
