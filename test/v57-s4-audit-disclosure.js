'use strict';

/* V5.7 S4：真实审计 handler + 隔离 SQLite，验证 owner 最小披露、admin 全局与导出二次授权。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain, dialog } = require('electron');

async function expectCode(run, code) {
  let caught = null;
  try { await run(); } catch (error) { caught = error; }
  assert(caught, `应抛出 ${code}`);
  assert.strictEqual(caught.errorCode, code);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s4-'));
  const handlers = new Map();
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's4.db'));
    const db = database.getDatabase();
    const context = require(dist('main', 'ipc-context'));
    const repo = require(dist('repositories', 'audit-repository')).auditRepository;

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('audit-owner', 'Audit Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('audit-other', 'Audit Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('audit-admin', 'Audit Admin', 'x', 'admin').lastInsertRowid);
    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S4')`);
    const ownTask = Number(addTask.run('S4-OWN', 'own', 'Audit Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S4-OTHER', 'other', 'Audit Other', otherId).lastInsertRowid);
    const ownExternal = repo.createExternalCallAudit({ task_id: ownTask, request_id: 'S4-E-OWN', endpoint_name: 'model', request_payload_hash: 'hash-own', call_status: 'success' });
    const otherExternal = repo.createExternalCallAudit({ task_id: otherTask, request_id: 'S4-E-OTHER', endpoint_name: 'model', request_payload_hash: 'hash-other', call_status: 'success' });
    repo.writeAuditLog({ action_code: 'S4_OWN', action_target_type: 'analysis_task', action_target_id: ownTask, operator_name: 'Audit Owner' });
    repo.writeAuditLog({ action_code: 'S4_OTHER', action_target_type: 'analysis_task', action_target_id: otherTask, operator_name: 'Audit Other' });
    repo.batchWriteRestoreAuditLogs([{ task_id: ownTask, field_code: 'x', restore_mode: 'REDACTED', operator_name: 'Audit Owner' }]);
    repo.batchWriteRestoreAuditLogs([{ task_id: otherTask, field_code: 'x', restore_mode: 'FULL_RESTORE', operator_name: 'Audit Other' }]);
    repo.createDecisionSnapshot({ snapshot_id: 'S4-S-OWN', task_id: ownTask });
    repo.createDecisionSnapshot({ snapshot_id: 'S4-S-OTHER', task_id: otherTask });

    replace(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));
    const pdf = require(dist('services', 'audit-pdf-service')).auditPdfService;
    const compliance = require(dist('services', 'compliance-report-service')).complianceReportService;
    const effects = { dialog: 0, pdf: 0, stats: 0, html: 0, verify: 0 };
    let switchAfterDialog = null;
    replace(dialog, 'showSaveDialog', async () => {
      effects.dialog++;
      if (switchAfterDialog) switchAfterDialog();
      return { canceled: false, filePath: path.join(dir, 'audit.pdf') };
    });
    replace(pdf, 'exportTaskAuditPdf', async (taskId) => { effects.pdf++; return { success: true, taskId }; });
    replace(compliance, 'stats', () => { effects.stats++; return { total: 2 }; });
    replace(compliance, 'buildReportHtml', () => { effects.html++; return '<html/>'; });
    replace(repo, 'verifyChain', () => { effects.verify++; return { ok: true }; });

    const ctx = context.createIpcContext();
    require(dist('main', 'ipc', 'audit')).registerAuditHandlers(ctx);
    const invoke = (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler: ${channel}`);
      return handler({}, ...args);
    };
    const asUser = (id, username, display_name, role = 'operator') => context.setCurrentUser({ id, username, display_name, role });

    asUser(ownerId, 'audit-owner', 'Audit Owner');
    const ownList = await invoke('audit:listExternalCallAudits', { limit: 50, offset: 0 });
    assert.deepStrictEqual(ownList.audits.map((x) => x.id), [ownExternal.id], 'operator 无 task 条件时只能看到本人外发审计，total 同步过滤');
    assert.strictEqual(ownList.total, 1);
    assert.strictEqual((await invoke('audit:getExternalCallAuditDetail', ownExternal.id)).id, ownExternal.id);
    assert.strictEqual((await invoke('audit:listAuditLogsByTask', ownTask)).length, 1);
    assert.strictEqual((await invoke('field:listRestoreAuditLogs', ownTask)).length, 1);
    assert.strictEqual((await invoke('audit:listDecisionSnapshots', ownTask)).length, 1);

    const beforeDenied = { ...effects };
    await expectCode(() => Promise.resolve(invoke('audit:listExternalCallAudits', { task_id: otherTask })), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('audit:getExternalCallAuditDetail', otherExternal.id)), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('audit:listAuditLogsByTask', otherTask)), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('field:listRestoreAuditLogs', otherTask)), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => Promise.resolve(invoke('audit:listDecisionSnapshots', otherTask)), 'ENTITY_ACCESS_DENIED');
    assert.strictEqual((await invoke('audit:listAuditLogs', {})).errorCode, 'UNAUTHORIZED');
    assert.strictEqual((await invoke('audit:complianceStats', '2026-01-01', '2026-12-31')).errorCode, 'UNAUTHORIZED');
    assert.strictEqual((await invoke('audit:complianceReportHtml', {}, 'zh')).errorCode, 'UNAUTHORIZED');
    assert.strictEqual((await invoke('audit:verifyChain')).errorCode, 'UNAUTHORIZED');
    assert.deepStrictEqual(effects, beforeDenied, '拒绝审计详情/全局报告不得触发 dialog、PDF、统计或链校验副作用');

    await expectCode(() => Promise.resolve(invoke('audit:exportPdf', otherTask, '', 'forged')), 'ENTITY_ACCESS_DENIED');
    assert.strictEqual(effects.dialog, 0, '他人任务导出必须在 dialog 前拒绝');
    assert.strictEqual(effects.pdf, 0, '他人任务导出不得写文件');
    await expectCode(() => Promise.resolve(invoke('audit:exportPdf', 999999, '', 'forged')), 'ENTITY_NOT_FOUND');
    assert.strictEqual(effects.dialog, 0);

    // 初始 owner 合法，但保存对话框返回前切换为 other：写文件前二次检查必须阻断。
    switchAfterDialog = () => asUser(otherId, 'audit-other', 'Audit Other');
    asUser(ownerId, 'audit-owner', 'Audit Owner');
    await expectCode(() => invoke('audit:exportPdf', ownTask, '', 'forged'), 'ENTITY_ACCESS_DENIED');
    switchAfterDialog = null;
    assert.strictEqual(effects.dialog, 1, '初始 owner 可打开 dialog');
    assert.strictEqual(effects.pdf, 0, '会话切换后不得继续写 PDF');

    asUser(adminId, 'audit-admin', 'Audit Admin', 'admin');
    const adminList = await invoke('audit:listExternalCallAudits', { limit: 50, offset: 0 });
    assert.deepStrictEqual(adminList.audits.map((x) => x.id).sort((a, b) => a - b), [ownExternal.id, otherExternal.id].sort((a, b) => a - b));
    assert.strictEqual(adminList.total, 2, 'admin 保留全量外发审计');
    assert.strictEqual((await invoke('audit:getExternalCallAuditDetail', otherExternal.id)).id, otherExternal.id);
    assert.strictEqual((await invoke('audit:listAuditLogs', {})).total >= 2, true);
    assert.strictEqual((await invoke('audit:complianceStats', '2026-01-01', '2026-12-31')).ok, true);
    assert.strictEqual((await invoke('audit:complianceReportHtml', {}, 'zh')).ok, true);
    assert.strictEqual((await invoke('audit:verifyChain')).ok, true);
    assert.strictEqual((await invoke('audit:exportPdf', otherTask, '', 'admin')).success, true);
    assert.strictEqual(effects.pdf, 1, 'admin 导出通过二次授权后才写 PDF');
    console.log('V5.7 S4 audit disclosure regression passed');
  } finally {
    while (originals.length) {
      const [object, key, value] = originals.pop();
      object[key] = value;
    }
    try { database?.closeDatabase(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
