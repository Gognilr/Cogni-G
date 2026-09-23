'use strict';

/* V5.7 S2-C：隔离 SQLite + 真实 handler，验证模板行级同根和报告登记关系。 */
const assert = require('assert');
const { app, ipcMain, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');

async function expectCode(run, code) {
  let caught = null;
  try { await run(); } catch (error) { caught = error; }
  assert(caught, `应抛出 ${code}`);
  assert.strictEqual(caught.errorCode, code, `应保留错误码 ${code}`);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2c-'));
  const handlers = new Map();
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's2c.db'));
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('s2c-owner', 'S2C Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('s2c-other', 'S2C Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s2c-admin', 'S2C Admin', 'x', 'admin').lastInsertRowid);
    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S2C')`);
    const ownTask = Number(addTask.run('S2C-T-OWN', 'own', 'S2C Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S2C-T-OTHER', 'other', 'S2C Other', otherId).lastInsertRowid);

    function addChildren(taskId, suffix) {
      const area = Number(db.prepare(`INSERT INTO task_device_areas
        (task_id, area_code, area_name, area_index) VALUES (?, ?, ?, 1)`).run(taskId, `A-${suffix}`, `Area ${suffix}`).lastInsertRowid);
      const stage = Number(db.prepare(`INSERT INTO task_process_stages
        (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, ?, 1)`)
        .run(taskId, area, `S-${suffix}`, `Stage ${suffix}`).lastInsertRowid);
      const unit = Number(db.prepare(`INSERT INTO task_process_units
        (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, ?, 'reactor', 1)`)
        .run(taskId, stage, `U-${suffix}`, `Unit ${suffix}`).lastInsertRowid);
      const material = Number(db.prepare(`INSERT INTO task_raw_materials
        (task_id, material_type_code, material_type_name) VALUES (?, ?, ?)`)
        .run(taskId, `RM-${suffix}`, `Material ${suffix}`).lastInsertRowid);
      const metric = Number(db.prepare(`INSERT INTO task_process_metric_values
        (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value)
        VALUES (?, ?, ?, ?, ?, 1)`).run(taskId, stage, unit, `x-${suffix}`, `X ${suffix}`).lastInsertRowid);
      const stageResult = Number(db.prepare(`INSERT INTO task_stage_result_values
        (task_id, task_process_stage_id, result_code, result_name, current_value_number)
        VALUES (?, ?, ?, ?, 1)`).run(taskId, stage, `sr-${suffix}`, `SR ${suffix}`).lastInsertRowid);
      const product = Number(db.prepare(`INSERT INTO task_product_result_values
        (task_id, field_code, field_name, actual_value_number) VALUES (?, ?, ?, 1)`)
        .run(taskId, `p-${suffix}`, `P ${suffix}`).lastInsertRowid);
      const raw = Number(db.prepare(`INSERT INTO task_raw_material_metric_values
        (task_id, task_raw_material_id, field_code, field_name, value_number)
        VALUES (?, ?, ?, ?, 1)`).run(taskId, material, `r-${suffix}`, `R ${suffix}`).lastInsertRowid);
      return { metric, stageResult, product, raw };
    }
    const own = addChildren(ownTask, 'OWN');
    const other = addChildren(otherTask, 'OTHER');
    db.prepare('UPDATE analysis_tasks SET process_code=? WHERE id IN (?, ?)').run('PC', ownTask, otherTask);
    const addField = db.prepare(`INSERT INTO field_dictionary (field_code, field_name, data_type, field_category)
      VALUES (?, ?, 'number', ?)`);
    for (const [suffix, category] of [
      ['x-OWN', 'process'], ['sr-OWN', 'intermediate'], ['p-OWN', 'product'], ['r-OWN', 'raw_material'],
      ['x-OTHER', 'process'], ['sr-OTHER', 'intermediate'], ['p-OTHER', 'product'], ['r-OTHER', 'raw_material'],
    ]) addField.run(suffix, suffix, category);

    const ownWhatif = Number(db.prepare(`INSERT INTO whatif_runs
      (task_id, overrides_json, result_json) VALUES (?, '{}', '{}')`).run(ownTask).lastInsertRowid);
    const otherWhatif = Number(db.prepare(`INSERT INTO whatif_runs
      (task_id, overrides_json, result_json) VALUES (?, '{}', '{}')`).run(otherTask).lastInsertRowid);
    const addManifest = db.prepare(`INSERT INTO decision_run_manifests
      (entity_type, entity_id, task_id, input_snapshot_sha256, settings_json, manifest_sha256)
      VALUES ('whatif_snapshot', ?, ?, 'input', '{}', ?)`);
    const ownManifest = Number(addManifest.run(ownWhatif, ownTask, 'manifest-own').lastInsertRowid);
    const otherManifest = Number(addManifest.run(otherWhatif, otherTask, 'manifest-other').lastInsertRowid);
    const addReport = db.prepare(`INSERT INTO report_registry
      (entity_type, entity_id, manifest_id, report_type, content_sha256, generated_by_user_id, generated_by_name)
      VALUES ('whatif_snapshot', ?, ?, 'pdf', 'hash', ?, ?)`);
    const ownReport = Number(addReport.run(ownWhatif, ownManifest, ownerId, 'S2C Owner').lastInsertRowid);
    const otherReport = Number(addReport.run(otherWhatif, otherManifest, otherId, 'S2C Other').lastInsertRowid);
    const ownSop = Number(db.prepare(`INSERT INTO sop_documents
      (title, process_code, golden_task_id, content_json) VALUES ('own sop', 'PC', ?, '{}')`).run(ownTask).lastInsertRowid);
    const orphanSop = Number(db.prepare(`INSERT INTO sop_documents
      (title, process_code, golden_task_id, content_json) VALUES ('orphan sop', 'PC', NULL, '{}')`).run().lastInsertRowid);
    // V6.0 Q3/Q4：HAZOP/MOC 退役、hazop_studies/moc_requests 表已删，相关报告实体夹具与断言 Q5 摘除。

    let openPath = '';
    let openDialogs = 0;
    let saveDialogs = 0;
    replace(dialog, 'showOpenDialog', async () => { openDialogs++; return { canceled: false, filePaths: [openPath] }; });
    replace(dialog, 'showSaveDialog', async () => { saveDialogs++; return { canceled: true }; });
    replace(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));

    context.setCurrentUser({ id: ownerId, username: 's2c-owner', display_name: 'S2C Owner', role: 'operator' });
    const ctx = context.createIpcContext();
    require(path.join(root, 'dist', 'main', 'ipc', 'system')).registerSystemHandlers(ctx);
    const invoke = (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler：${channel}`);
      return handler({ sender: { id: 1 } }, ...args);
    };

    const writeWorkbook = (name, sheets) => {
      const wb = XLSX.utils.book_new();
      for (const [sheetName, rows] of Object.entries(sheets)) {
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), sheetName);
      }
      const file = path.join(dir, name);
      XLSX.writeFile(wb, file);
      return file;
    };
    const rowValues = () => ({
      metric: db.prepare('SELECT actual_value FROM task_process_metric_values WHERE id=?').get(own.metric).actual_value,
      stage: db.prepare('SELECT current_value_number FROM task_stage_result_values WHERE id=?').get(own.stageResult).current_value_number,
      product: db.prepare('SELECT actual_value_number FROM task_product_result_values WHERE id=?').get(own.product).actual_value_number,
      raw: db.prepare('SELECT value_number FROM task_raw_material_metric_values WHERE id=?').get(own.raw).value_number,
    });

    const dialogBeforeRootDenials = openDialogs + saveDialogs;
    await expectCode(() => Promise.resolve(invoke('template:exportTaskData', otherTask)), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('template:importTaskData', otherTask)), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('template:exportTaskData', 999999)), 'ENTITY_NOT_FOUND');
    await expectCode(() => Promise.resolve(invoke('template:importTaskData', 999999)), 'ENTITY_NOT_FOUND');
    assert.strictEqual(openDialogs + saveDialogs, dialogBeforeRootDenials, '任务根拒绝必须发生在 dialog 前');

    // 前面本人合法行、后面他人行：全文件预检必须阻止前面合法行被部分写入。
    openPath = writeWorkbook('mixed.xlsx', {
      '工艺参数': [{ id: own.metric, '实测值': 11 }],
      '中间检测': [{ id: other.stageResult, '当前值': 22 }],
    });
    const beforeMixed = rowValues();
    await expectCode(() => Promise.resolve(invoke('template:importTaskData', ownTask)), 'ENTITY_ACCESS_DENIED');
    assert.deepStrictEqual(rowValues(), beforeMixed, '后续他人子行拒绝时，前面的本人行不得部分写入');

    for (const [label, sheet, row] of [
      ['metric', '工艺参数', { id: other.metric, '实测值': 2 }],
      ['stage', '中间检测', { id: other.stageResult, '当前值': 2 }],
      ['product', '产品指标', { id: other.product, '实际值': 2 }],
      ['raw', '原料参数', { id: other.raw, '数值': 2 }],
    ]) {
      openPath = writeWorkbook(`other-${label}.xlsx`, { [sheet]: [row] });
      const before = rowValues();
      await expectCode(() => Promise.resolve(invoke('template:importTaskData', ownTask)), 'ENTITY_ACCESS_DENIED');
      assert.deepStrictEqual(rowValues(), before, `${label} 他人子行不得写入任何本人数据`);
    }
    openPath = writeWorkbook('missing.xlsx', { '产品指标': [{ id: 999999, '实际值': 8 }] });
    await expectCode(() => Promise.resolve(invoke('template:importTaskData', ownTask)), 'ENTITY_NOT_FOUND');

    openPath = writeWorkbook('own.xlsx', {
      '工艺参数': [{ id: own.metric, '实测值': 31 }],
      '中间检测': [{ id: own.stageResult, '当前值': 32 }],
      '产品指标': [{ id: own.product, '实际值': 33 }],
      '原料参数': [{ id: own.raw, '数值': 34 }],
    });
    const importResult = await invoke('template:importTaskData', ownTask);
    assert.strictEqual(importResult.ok, true);
    assert.deepStrictEqual(rowValues(), { metric: 31, stage: 32, product: 33, raw: 34 });

    const exportResult = await invoke('template:exportTaskData', ownTask);
    assert.deepStrictEqual(exportResult, { canceled: true });

    const registration = { entity_type: 'whatif_snapshot', entity_id: ownWhatif, manifest_id: ownManifest, supersedes_report_id: ownReport };
    assert.deepStrictEqual(await invoke('report:exportPdf', '<h1>own</h1>', 'OWN', registration), { canceled: true });
    assert.deepStrictEqual(await invoke('report:exportDoc', '<h1>own</h1>', 'OWN', registration), { canceled: true });
    assert.deepStrictEqual(await invoke('report:exportDoc', '<h1>sop</h1>', 'SOP', { entity_type: 'sop_document', entity_id: ownSop }), { canceled: true });

    const saveBeforeBadReports = saveDialogs;
    await expectCode(() => Promise.resolve(invoke('report:exportPdf', '<p>x</p>', 'S2C-T-OTHER')), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('report:exportPdf', '<p>x</p>', 'X', {
      entity_type: 'whatif_snapshot', entity_id: ownWhatif, manifest_id: otherManifest,
    })), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('report:exportDoc', '<p>x</p>', 'X', {
      entity_type: 'whatif_snapshot', entity_id: ownWhatif, supersedes_report_id: otherReport,
    })), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('report:exportPdf', '<p>x</p>', 'X', {
      entity_type: 'whatif_snapshot', entity_id: 999999,
    })), 'ENTITY_NOT_FOUND');
    await expectCode(() => Promise.resolve(invoke('report:exportDoc', '<p>x</p>', 'X', {
      entity_type: 'sop_document', entity_id: orphanSop,
    })), 'EVIDENCE_INCOMPLETE');
    assert.strictEqual(saveDialogs, saveBeforeBadReports, '报告实体/manifest/supersedes 拒绝必须发生在 dialog/BrowserWindow/fs 前');

    context.setCurrentUser({ id: adminId, username: 's2c-admin', display_name: 'S2C Admin', role: 'admin' });
    assert.deepStrictEqual(await invoke('report:exportPdf', '<p>admin</p>', 'ADMIN', {
      entity_type: 'whatif_snapshot', entity_id: otherWhatif, manifest_id: otherManifest, supersedes_report_id: otherReport,
    }), { canceled: true });
    console.log('V5.7 S2-C system entity access regression passed');
  } finally {
    try {
      const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
      context.setCurrentUser(null);
    } catch (_) {}
    while (originals.length) { const [object, key, value] = originals.pop(); object[key] = value; }
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
