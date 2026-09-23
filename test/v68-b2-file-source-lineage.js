'use strict';

/** V6.8 B2：模板文件与时序窗文件任务的逐值来源、快照阻断和事务原子性。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, dialog, ipcMain } = require('electron');
const XLSX = require('xlsx');

const root = path.resolve(__dirname, '..');
const originals = [];
const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-b2-'));
  let database;
  let exitCode = 1;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'b2.db'));
    const db = database.getDatabase();
    const migrations = require(path.join(root, 'dist', 'main', 'db-migrations'));
    assert.strictEqual(db.pragma('user_version', { simple: true }), migrations.LATEST_MIGRATION_VERSION, '新库必须应用到当前 head');
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_file_evidence_snapshots'").get(),
      '文件来源证据快照表必须已建');

    const processCode = 'needle_coke';
    db.prepare(`INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin)
      VALUES (?, 'B2 隔离回归工艺', 1)`).run(processCode);
    const fieldCode = `b2_temperature_${Date.now()}`;
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,data_type,field_category,standard_field_type,process_code)
      VALUES (?,?,?,'number','process','temperature',?)`).run(fieldCode, 'B2 测试温度', 'c', processCode);
    const userId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES ('v68-b2-admin','V6.8 B2 管理员','x','admin',1)`).run().lastInsertRowid);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,creator_name,creator_user_id,target_summary,process_code)
      VALUES (?,?, 'process_optimization', ?, ?, 'B2 regression', ?)`).run(
      `V68-B2-${Date.now()}`, 'V6.8 B2 文件导入回归', 'V6.8 B2 管理员', userId, processCode,
    ).lastInsertRowid);

    const areaId = Number(db.prepare(`INSERT INTO task_device_areas
      (task_id,area_code,area_name,area_index) VALUES (?,'B2-AREA','B2 区域',0)`).run(taskId).lastInsertRowid);
    const stageId = Number(db.prepare(`INSERT INTO task_process_stages
      (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (? ,?,'B2-STAGE','B2 工段',0)`)
      .run(taskId, areaId).lastInsertRowid);
    const unitId = Number(db.prepare(`INSERT INTO task_process_units
      (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)
      VALUES (?,?,'B2-UNIT','B2 装置','unit',0)`).run(taskId, stageId).lastInsertRowid);
    const rawMaterialId = Number(db.prepare(`INSERT INTO task_raw_materials
      (task_id,material_type_code,material_type_name) VALUES (?,'B2-RAW','B2 原料')`).run(taskId).lastInsertRowid);

    const metricId = Number(db.prepare(`INSERT INTO task_process_metric_values
      (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,unit,actual_value)
      VALUES (?,?,?,?,?,'c',1)`).run(taskId, stageId, unitId, fieldCode, 'B2 测试温度').lastInsertRowid);
    const stageResultId = Number(db.prepare(`INSERT INTO task_stage_result_values
      (task_id,task_process_stage_id,result_code,result_name,unit,current_value_number)
      VALUES (?,?,?,?,'c',2)`).run(taskId, stageId, fieldCode, 'B2 中间温度').lastInsertRowid);
    const productId = Number(db.prepare(`INSERT INTO task_product_result_values
      (task_id,field_code,field_name,unit,actual_value_number)
      VALUES (?,?,?,'c',3)`).run(taskId, fieldCode, 'B2 产品温度').lastInsertRowid);
    const rawId = Number(db.prepare(`INSERT INTO task_raw_material_metric_values
      (task_id,task_raw_material_id,field_code,field_name,unit,value_number)
      VALUES (?,?,?,?,'c',4)`).run(taskId, rawMaterialId, fieldCode, 'B2 原料温度').lastInsertRowid);

    const workbookPath = path.join(dir, 'b2-template.xlsx');
    const aoa = (headers, row) => [headers, [], row]; // 空白行用于证明血缘行号是 Excel 物理行，而非压缩后的序号。
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa(
      ['id','field_code','单位','设定值','实测值'], [metricId,fieldCode,'K',null,373.15],
    )), '工艺参数');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa(
      ['id','result_code','单位','当前值','目标值'], [stageResultId,fieldCode,'K',373.15,null],
    )), '中间检测');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa(
      ['id','field_code','单位','当前值','目标值','实际值'], [productId,fieldCode,'K',null,null,373.15],
    )), '产品指标');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa(
      ['id','field_code','单位','数值'], [rawId,fieldCode,'K',373.15],
    )), '原料参数');
    XLSX.writeFile(wb, workbookPath);

    const safeXlsx = require(path.join(root, 'dist', 'services', 'safe-xlsx-ingestion-service'));
    const parsedForRows = await safeXlsx.safeXlsxIngestionService.parseFile(workbookPath, {
      sheetNames: ['工艺参数','中间检测','产品指标','原料参数'], maxRows: 50_001, maxColumns: 64,
      maxCells: 500_000, maxCellChars: 4_096, maxTotalStringChars: 8 * 1024 * 1024, timeoutMs: 10_000,
    });
    for (const sheet of parsedForRows.sheets) {
      assert.deepStrictEqual(sheet.rowNumbers, [1,3], `${sheet.name} 必须保留工作表物理行号`);
    }

    const handlers = new Map();
    replace(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));
    let openPath = workbookPath;
    replace(dialog, 'showOpenDialog', async () => ({ canceled: false, filePaths: [openPath] }));
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    context.setCurrentUser({ id: userId, username: 'v68-b2-admin', display_name: 'V6.8 B2 管理员', role: 'admin' });
    require(path.join(root, 'dist', 'main', 'ipc', 'system')).registerSystemHandlers(context.createIpcContext());
    const importHandler = handlers.get('template:importTaskData');
    assert.ok(importHandler, '真实模板导入 IPC handler 已注册');
    const imported = await importHandler({ sender: { id: 1 } }, taskId);
    assert.strictEqual(imported.ok, true, `模板导入失败：${JSON.stringify(imported)}`);
    assert.strictEqual(imported.evidence_status, 'BLOCKED', '未核验文件必须保持 BLOCKED');
    assert.strictEqual(imported.summary.includes('已记录文件来源'), true);
    assert.strictEqual(imported.data, undefined);
    assert.strictEqual(imported.evidence_snapshot_id != null, true, '模板导入必须同事务发布文件来源快照');
    const { semanticSha256Hex } = require(path.join(root, 'dist', 'shared', 'contracts', 'canonical-hash'));
    const templateSnapshot = db.prepare('SELECT payload_json,snapshot_sha256 FROM task_file_evidence_snapshots WHERE id=?')
      .get(imported.evidence_snapshot_id);
    assert.strictEqual(templateSnapshot.snapshot_sha256,
      semanticSha256Hex('task.file-evidence-snapshot', JSON.parse(templateSnapshot.payload_json)),
      '快照必须用统一的版本化语义哈希封签');
    assert.strictEqual(db.prepare('SELECT fact_count FROM task_file_evidence_snapshots WHERE id=?')
      .get(imported.evidence_snapshot_id).fact_count, 4, '四层任务值都必须被冻结到快照');
    const cascade = require(path.join(root, 'dist', 'repositories', 'task-cascade-policy')).previewTaskCascadeImpact(db, taskId);
    assert.ok(!cascade.unlabeled.includes('task_file_evidence_snapshots'), '任务级联删除策略必须识别新快照表');
    assert.ok(cascade.deletes.some(row => row.table === 'task_file_evidence_snapshots'
      && row.label === '文件来源任务证据快照' && row.count === 1), '删除预览必须给文件来源快照显示人语名称');

    const expectedTargets = [
      ['task_process_metric_value', metricId, 'E3'],
      ['task_stage_result_value', stageResultId, 'D3'],
      ['task_product_result_value', productId, 'F3'],
      ['task_raw_material_metric_value', rawId, 'D3'],
    ];
    for (const [entityType, rowId, cell] of expectedTargets) {
      const rows = db.prepare(`SELECT id,source_locator,source_file_sha256,source_declared_by,source_declared_at,
          value_kind,acquisition_source,verification_status,quality_grade,import_batch_id
        FROM data_lineage_records WHERE entity_type=? AND entity_id=? AND field_code=?
        ORDER BY created_at,id`).all(entityType, String(rowId), fieldCode);
      const source = rows.find(row => row.acquisition_source === 'FILE');
      const converted = rows.find(row => row.value_kind === 'CALCULATED');
      assert.ok(source, `${entityType} 必须有 FILE 原始值血缘`);
      assert.ok(converted, `${entityType} 的 K→c 必须有派生换算血缘`);
      assert.strictEqual(source.verification_status, 'UNVERIFIED');
      assert.strictEqual(source.quality_grade, 'BLOCKED');
      assert.strictEqual(source.source_declared_by, 'V6.8 B2 管理员');
      assert.ok(source.source_declared_at && source.import_batch_id > 0);
      assert.match(source.source_file_sha256, /^[a-f0-9]{64}$/);
      const locator = JSON.parse(source.source_locator);
      assert.strictEqual(locator.worksheet, entityType === 'task_process_metric_value' ? '工艺参数'
        : entityType === 'task_stage_result_value' ? '中间检测'
          : entityType === 'task_product_result_value' ? '产品指标' : '原料参数');
      assert.strictEqual(locator.row, 3, `${entityType} 的源行必须是工作表第 3 行`);
      assert.strictEqual(locator.cell, cell, `${entityType} 必须冻结 Excel 列与行`);
      assert.strictEqual(locator.source_unit, 'K');
      assert.strictEqual(locator.target_unit, 'c');
      assert.ok(locator.unit_conversion && locator.unit_conversion.method === 'industrial_quantity_service');
      const edge = db.prepare(`SELECT transformation_type,performed_by FROM data_transformations
        WHERE input_lineage_id=? AND output_lineage_id=?`).get(source.id, converted.id);
      assert.deepStrictEqual(edge, { transformation_type: 'unit_convert', performed_by: 'V6.8 B2 管理员' });
    }
    for (const [sql, id] of [
      ['SELECT actual_value AS value FROM task_process_metric_values WHERE id=?', metricId],
      ['SELECT current_value_number AS value FROM task_stage_result_values WHERE id=?', stageResultId],
      ['SELECT actual_value_number AS value FROM task_product_result_values WHERE id=?', productId],
      ['SELECT value_number AS value FROM task_raw_material_metric_values WHERE id=?', rawId],
    ]) assert.ok(Math.abs(db.prepare(sql).get(id).value - 100) < 1e-6, 'K→c 换算结果必须写入任务值');

    const templateReceipt = db.prepare('SELECT batch_id,file_sha256 FROM historian_import_batches WHERE status=?')
      .get('task_file_imported');
    assert.ok(templateReceipt, '模板文件必须冻结为可引用回执');
    const historianImport = require(path.join(root, 'dist', 'services', 'historian-import-service')).historianImportService;
    assert.ok(!historianImport.listBatches().some(row => row.batch_id === templateReceipt.batch_id),
      '模板文件的血缘外键回执不得伪装为可用历史导入批次');

    // 缺失逐值血缘必须阻断快照并指名字段；事务调用方确保此前的值更新一并回滚。
    const publish = require(path.join(root, 'dist', 'services', 'task-file-evidence-snapshot-service')).publishTaskFileEvidenceSnapshot;
    const beforeValue = db.prepare('SELECT actual_value FROM task_process_metric_values WHERE id=?').get(metricId).actual_value;
    const beforeSnapshots = db.prepare('SELECT COUNT(*) AS n FROM task_file_evidence_snapshots').get().n;
    let missingLineageError = null;
    try {
      db.transaction(() => {
        db.prepare('UPDATE task_process_metric_values SET actual_value=999 WHERE id=?').run(metricId);
        publish(db, {
          task_id: taskId, process_code: processCode, source_kind: 'TASK_TEMPLATE_FILE',
          import_batch_id: templateReceipt.batch_id, source_file_name: 'missing-lineage.xlsx',
          source_file_sha256: templateReceipt.file_sha256, facts: [{ lineage_id: 'missing-b2-lineage', field_code: fieldCode, locator: {} }],
          actor_user_id: userId, actor_name: 'V6.8 B2 管理员', declared_at: new Date().toISOString(),
        });
      })();
    } catch (error) { missingLineageError = error; }
    assert.ok(missingLineageError, '删掉血缘写入后快照必须阻断');
    assert.strictEqual(missingLineageError.errorCode, 'B2_LINEAGE_MISSING');
    assert.ok(missingLineageError.message.includes(fieldCode), '阻断错误必须点名缺血缘字段');
    assert.strictEqual(db.prepare('SELECT actual_value FROM task_process_metric_values WHERE id=?').get(metricId).actual_value,
      beforeValue, '快照阻断时任务值写入必须回滚');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_file_evidence_snapshots').get().n, beforeSnapshots,
      '快照阻断不能留下半成品文件快照');

    // 实际 FILE 血缘插入失败时，已写入的任务值与文件回执同样必须随事务回滚。
    const rollbackPath = path.join(dir, 'b2-lineage-write-failure.xlsx');
    const rollbackWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(rollbackWb, XLSX.utils.aoa_to_sheet([
      ['id','field_code','单位','设定值','实测值'], [metricId,fieldCode,'c',null,123],
    ]), '工艺参数');
    XLSX.writeFile(rollbackWb, rollbackPath);
    const parsedRollback = await safeXlsx.safeXlsxIngestionService.parseFile(rollbackPath, { sheetNames: ['工艺参数'] });
    const importService = require(path.join(root, 'dist', 'services', 'task-file-import-service')).importTaskTemplateFile;
    const beforeRollbackValue = db.prepare('SELECT actual_value FROM task_process_metric_values WHERE id=?').get(metricId).actual_value;
    const beforeRollbackReceipts = db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n;
    db.exec(`CREATE TRIGGER b2_test_fail_lineage BEFORE INSERT ON data_lineage_records
      BEGIN SELECT RAISE(ABORT,'B2 forced lineage insert failure'); END`);
    let forcedFailure = null;
    try { importService(db, taskId, parsedRollback, { userId, name: 'V6.8 B2 管理员' }); }
    catch (error) { forcedFailure = error; }
    finally { db.exec('DROP TRIGGER IF EXISTS b2_test_fail_lineage'); }
    assert.ok(forcedFailure, '血缘写入实际失败时导入应失败');
    assert.strictEqual(db.prepare('SELECT actual_value FROM task_process_metric_values WHERE id=?').get(metricId).actual_value,
      beforeRollbackValue, '血缘失败后任务值必须回滚');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM historian_import_batches').get().n, beforeRollbackReceipts,
      '血缘失败后导入回执必须回滚');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_file_evidence_snapshots').get().n, beforeSnapshots,
      '血缘失败后不得发布快照');

    // 时序文件窗必须复用 fillTaskFromWindowStats + 派生血缘回调，并继续保持 FILE_SOURCE BLOCKED。
    const hash = value => crypto.createHash('sha256').update(value).digest('hex');
    const timeStart = '2026-09-01T00:00:00.000Z';
    const timeEnd = '2026-09-01T02:00:00.000Z';
    const timeHash = hash('V6.8 B2 historian source file');
    const importBatchId = Number(db.prepare(`INSERT INTO historian_import_batches
      (file_name,file_sha256,row_count,time_from,time_to,status,imported_by,imported_at,process_code)
      VALUES ('b2-timeseries.csv',?,3,?,?,'imported','V6.8 B2 管理员',?,?)`).run(
      timeHash,timeStart,timeEnd,new Date().toISOString(),processCode,
    ).lastInsertRowid);
    const receiptLineage = require(path.join(root, 'dist', 'services', 'import-receipt-service')).recordAggregateFileLineage({
      batchId: importBatchId, fileName: 'b2-timeseries.csv', fileSha256: timeHash,
      sourceSystem: 'DCS_FILE_EXPORT', declaredBy: 'V6.8 B2 管理员', declaredAt: new Date().toISOString(),
      qualityCode: 'GOOD', qualityGrade: 'B',
      fields: [{ fieldCode, tag: 'B2-TI-1', firstTimestamp: timeStart }],
    }, db);
    assert.strictEqual(receiptLineage.records, 1, `时序来源回执血缘登记失败：${JSON.stringify(receiptLineage.skipped)}`);
    for (const [at, value] of [
      ['2026-09-01T00:20:00.000Z',20], ['2026-09-01T01:00:00.000Z',22], ['2026-09-01T01:40:00.000Z',24],
    ]) db.prepare(`INSERT INTO historian_samples (batch_id,field_code,sampled_at,value) VALUES (?,?,?,?)`)
      .run(importBatchId,fieldCode,at,value);
    const windowStats = JSON.stringify({ [fieldCode]: { mean: 22, std: 2, slope: 0, n: 3 } });
    const windowId = Number(db.prepare(`INSERT INTO steady_state_windows
      (batch_id,win_start,win_end,stats_json,status,process_code,data_origin)
      VALUES (?,?,?,?,'candidate',?,'IMPORTED')`).run(importBatchId,timeStart,timeEnd,windowStats,processCode).lastInsertRowid);
    const beforeProductionSnapshots = db.prepare('SELECT COUNT(*) AS n FROM production_evidence_snapshots').get().n;
    const confirmed = await historianImport.confirmWindows([windowId], 'file_task', {
      operatorName: 'V6.8 B2 管理员', operatorUserId: userId,
    });
    assert.strictEqual(confirmed.confirmed, 1);
    assert.strictEqual(confirmed.taskIds.length, 1);
    const windowTaskId = confirmed.taskIds[0];
    assert.ok(db.prepare(`SELECT 1 FROM analysis_tasks WHERE id=? AND production_batch_id IS NULL`).get(windowTaskId),
      '文件稳态窗任务不得暗绑生产批次');
    assert.deepStrictEqual(db.prepare('SELECT status,task_id FROM steady_state_windows WHERE window_id=?').get(windowId),
      { status: 'confirmed', task_id: windowTaskId });
    const windowSnapshot = db.prepare(`SELECT * FROM task_file_evidence_snapshots WHERE task_id=?`).get(windowTaskId);
    assert.ok(windowSnapshot);
    assert.strictEqual(windowSnapshot.source_kind, 'HISTORIAN_FILE_WINDOW');
    assert.strictEqual(windowSnapshot.evidence_status, 'BLOCKED');
    const windowPayload = JSON.parse(windowSnapshot.payload_json);
    assert.strictEqual(windowSnapshot.snapshot_sha256,
      semanticSha256Hex('task.file-evidence-snapshot', windowPayload),
      '时序文件窗快照也必须遵守相同语义哈希域');
    assert.deepStrictEqual(windowPayload.evidence_window, { start: timeStart, end: timeEnd });
    assert.strictEqual(windowPayload.facts[0].locator.window_id, windowId);
    assert.strictEqual(windowPayload.facts[0].locator.aggregation, 'mean');
    assert.strictEqual(windowPayload.facts[0].locator.sample_count, 3);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM production_evidence_snapshots').get().n,
      beforeProductionSnapshots, '文件来源快照不得写入 C1 权威生产准入快照');
      const aggregateBadgeCall = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-data-editor.js'), 'utf8');
      const badgeModule = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'task-field-evidence-badges.js'), 'utf8');
      const rendererIndex = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
      assert.match(badgeModule, /entityType:\s*'task_field'[\s\S]*String\(taskId\)\s*\+\s*'::'\s*\+\s*String\(fieldCode\)/,
        '字段血缘徽标模块必须使用任务与字段编码组成稳定下钻键');
      for (const entityType of ['task_raw_material_metric_value', 'task_process_metric_value',
        'task_stage_result_value', 'task_product_result_value']) {
        assert.match(aggregateBadgeCall, new RegExp(`TaskFieldEvidenceBadges\\.render\\([^\\n]+['"]${entityType}['"]`),
          `${entityType} 必须同时渲染逐值与任务字段血缘入口`);
      }
      assert.ok(rendererIndex.indexOf('pages/task-field-evidence-badges.js') < rendererIndex.indexOf('pages/page-task-data-editor.js'),
        '字段血缘徽标模块必须先于任务值编辑器加载');
    const gatewayUi = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js'), 'utf8');
    assert.match(gatewayUi, /dgConfirmFileTaskBtn[\s\S]*'file_task'/,
      '时序数据网关必须提供显式文件来源建任务入口');
    const historianIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'historian.ts'), 'utf8');
    assert.match(historianIpc, /mode !== 'file_task'/, '时序 IPC 必须接受且校验 file_task 模式');
    assert.strictEqual(migrations.LATEST_MIGRATION_VERSION, 104, '当前迁移 head 应包含 v104 B5 导入回执到任务交接表');

    exitCode = 0;
    console.log('V6.8 B2 file-source lineage regression passed (template 4/4; atomic rollback; historian window lineage)');
  } finally {
    try { require(path.join(root, 'dist', 'main', 'ipc-context')).setCurrentUser(null); } catch (_) {}
    while (originals.length) { const [object, key, value] = originals.pop(); object[key] = value; }
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.exit(exitCode);
  }
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
