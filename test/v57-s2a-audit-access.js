'use strict';

/* V5.7 S2-A：真实 SQLite + 实际 audit IPC handler 的跨任务攻击测试。 */
const assert = require('assert');
const { app, ipcMain, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

function hasEntityCode(error, code) {
  return Boolean(error && error.errorCode === code);
}

async function expectEntityError(invoke, code, label) {
  await assert.rejects(
    Promise.resolve().then(invoke),
    error => hasEntityCode(error, code),
    `${label} 应抛出 ${code}`,
  );
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2a-audit-'));
  let database;
  const originalHandle = ipcMain.handle;
  const originalShowSaveDialog = dialog.showSaveDialog;
  let promptRepository;
  let desensitizationService;
  let desensitizationPipeline;
  let originalGetActiveTemplate;
  let originalRestoreValues;
  let originalPipelineRestore;
  let capabilityGuard;
  let originalConsumeCapability;
  let originalTryRemoveTokens;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's2a-audit.db'));
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const auditIpc = require(path.join(root, 'dist', 'main', 'ipc', 'audit'));
    promptRepository = require(path.join(root, 'dist', 'repositories', 'prompt-template-repository')).promptTemplateRepository;
    desensitizationService = require(path.join(root, 'dist', 'services', 'desensitization-service')).desensitizationService;
    desensitizationPipeline = require(path.join(root, 'dist', 'services', 'desensitization-pipeline')).desensitizationPipeline;
    capabilityGuard = require(path.join(root, 'dist', 'main', 'ipc-capability-guard'));

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('s2a-owner', 'S2A Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('s2a-other', 'S2A Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s2a-admin', 'S2A Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, display_name, role = 'operator') => ({ id, username, display_name, role });

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S2-A')`);
    const ownTask = Number(addTask.run('S2A-T-OWN', 'own', 'S2A Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S2A-T-OTHER', 'other', 'S2A Other', otherId).lastInsertRowid);
    const addExternalAudit = db.prepare(`INSERT INTO external_call_audits
      (task_id, request_id, endpoint_name, request_payload_hash, call_status, created_at)
      VALUES (?, ?, 's2a', 'hash', 'success', datetime('now'))`);
    const ownAudit = Number(addExternalAudit.run(ownTask, 'S2A-A-OWN').lastInsertRowid);
    const otherAudit = Number(addExternalAudit.run(otherTask, 'S2A-A-OTHER').lastInsertRowid);

    context.setCurrentUser(actor(ownerId, 's2a-owner', 'S2A Owner'));
    const ctx = context.createIpcContext();
    const guardCalls = [];
    const realAssertEntityAccess = ctx.assertEntityAccess.bind(ctx);
    ctx.assertEntityAccess = (kind, id, action) => {
      guardCalls.push({ kind, id, action });
      return realAssertEntityAccess(kind, id, action);
    };

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    auditIpc.registerAuditHandlers(ctx);
    ipcMain.handle = originalHandle;

    const requiredChannels = [
      'audit:exportPdf', 'audit:listExternalCallAudits', 'audit:getExternalCallAuditDetail',
      'audit:listAuditLogsByTask', 'audit:listTaskFieldMappings', 'audit:listDecisionSnapshots',
      'audit:computeKAnonymity', 'audit:computeReidentificationRisk',
      'audit:updateStrategyTemplate', 'audit:deleteStrategyTemplate',
      'desensitization:preview', 'desensitization:previewFull',
      'desensitization:confirmOutboundFields', 'desensitization:process',
      'desensitization:restore', 'desensitization:getMappings',
      'desensitization:pipelineProcess', 'desensitization:pipelineRestore',
      'field:listRestoreAuditLogs',
    ];
    for (const channel of requiredChannels) {
      assert.strictEqual(typeof handlers.get(channel), 'function', `${channel} 应注册真实 handler`);
    }

    const editTemplate = handlers.get('audit:updateStrategyTemplate');
    const deleteTemplate = handlers.get('audit:deleteStrategyTemplate');
    assert.strictEqual((await editTemplate({}, 1, { template_name: '阻断检查' })).errorCode, 'UNAUTHORIZED');
    assert.strictEqual((await deleteTemplate({}, 1)).errorCode, 'UNAUTHORIZED');
    context.setCurrentUser(actor(adminId, 's2a-admin', 'S2A Admin', 'admin'));
    const { capabilityManager } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    const templateToken = () => capabilityManager.issue('audit:manageStrategyTemplate', adminId);
    const template = await handlers.get('audit:createStrategyTemplate')({}, {
      template_code: 'Q167_TEMPLATE', template_name: '模板原名称', scenario_type: 'default',
      description: '隔离模板', enabled: true, rule_ids: [],
    });
    assert.strictEqual((await editTemplate({}, template.id, { template_name: '模板新名称' })).errorCode, 'CAPABILITY_REQUIRED');
    const edited = await editTemplate({}, template.id, { template_name: '模板新名称' }, templateToken());
    assert.strictEqual(edited.data.template_name, '模板新名称');
    await handlers.get('audit:activateTemplateForTaskType')({}, 'global', template.id);
    assert.strictEqual((await deleteTemplate({}, template.id, templateToken())).errorCode, 'TEMPLATE_IN_USE');
    await handlers.get('audit:deactivateTemplateForTaskType')({}, 'global');
    assert.strictEqual((await deleteTemplate({}, template.id, templateToken())).ok, true);
    const filtered = await handlers.get('audit:listAuditLogs')({}, {
      action_code: 'STRATEGY_TEMPLATE_DELETED', operator_name: 'S2A Admin',
      from: '2000-01-01T00:00:00.000Z', to: '2100-01-01T00:00:00.000Z', limit: 5,
    });
    assert.deepStrictEqual(filtered.logs.map(row => row.action_target_id), [template.id]);
    const minuteFilter = { action_code: 'STRATEGY_TEMPLATE_DELETED', operator_name: 'S2A Admin',
      from: '2000-01-01T00:00Z', to: '2100-01-01T00:00Z', limit: 5 };
    const list = args => handlers.get('audit:listAuditLogs')({}, args);
    assert.deepStrictEqual((await list(minuteFilter)).logs.map(row => row.action_target_id), [template.id]);
    assert.strictEqual((await list({ ...minuteFilter, from: '2000-01-01T00:00+08:00' })).ok, false);
    assert.strictEqual((await list({ ...minuteFilter, to: minuteFilter.from })).ok, false);
    context.setCurrentUser(actor(ownerId, 's2a-owner', 'S2A Owner'));

    // 本人通过真实 handler 读取；下级 auditId 必须从数据库反查所属 task。
    assert(Array.isArray(await handlers.get('audit:listAuditLogsByTask')({}, ownTask)));
    assert(Array.isArray(await handlers.get('audit:listTaskFieldMappings')({}, ownTask)));
    assert(Array.isArray(await handlers.get('audit:listDecisionSnapshots')({}, ownTask)));
    assert.strictEqual((await handlers.get('audit:getExternalCallAuditDetail')({}, ownAudit)).id, ownAudit);

    // 无 task_id 的全局列表留给 S4，本棒不擅自一刀切；带 task_id 时必须接 task guard。
    const callsBeforeGlobalList = guardCalls.length;
    await handlers.get('audit:listExternalCallAudits')({}, { limit: 5, offset: 0 });
    assert.strictEqual(guardCalls.length, callsBeforeGlobalList, '无 task_id 的全局列表不应在 S2-A 改变语义');
    await handlers.get('audit:listExternalCallAudits')({}, { task_id: ownTask, limit: 5, offset: 0 });
    assert.deepStrictEqual(guardCalls.at(-1), { kind: 'task', id: ownTask, action: 'read' });

    let dialogCalls = 0;
    let promptCalls = 0;
    let restoreCalls = 0;
    let pipelineRestoreCalls = 0;
    let capabilityCalls = 0;
    let limiterCalls = 0;
    dialog.showSaveDialog = async () => { dialogCalls++; return { canceled: true }; };
    originalGetActiveTemplate = promptRepository.getActiveTemplate;
    promptRepository.getActiveTemplate = (...args) => { promptCalls++; return originalGetActiveTemplate.apply(promptRepository, args); };
    originalRestoreValues = desensitizationService.restoreDesensitizedValues;
    desensitizationService.restoreDesensitizedValues = (...args) => { restoreCalls++; return originalRestoreValues.apply(desensitizationService, args); };
    originalPipelineRestore = desensitizationPipeline.restore;
    desensitizationPipeline.restore = (...args) => { pipelineRestoreCalls++; return originalPipelineRestore.apply(desensitizationPipeline, args); };
    originalConsumeCapability = capabilityGuard.consumeCapabilityOrErr;
    capabilityGuard.consumeCapabilityOrErr = (...args) => { capabilityCalls++; return originalConsumeCapability.apply(capabilityGuard, args); };
    originalTryRemoveTokens = ctx.sensitiveIpcLimiter.tryRemoveTokens;
    ctx.sensitiveIpcLimiter.tryRemoveTokens = (...args) => { limiterCalls++; return originalTryRemoveTokens.apply(ctx.sensitiveIpcLimiter, args); };

    // DR-10 必须最先执行：非法 sender 不得解析实体，也不得消费 capability、限流或恢复。
    // 直接固定本次 handler context 的窗口 ID，避免测试受 Electron 全局窗口状态影响。
    Object.defineProperty(ctx, 'mainWindowId', { value: 101, configurable: true });
    const guardCallsBeforeBadSender = guardCalls.length;
    const badSenderResult = await handlers.get('desensitization:restore')(
      { sender: { id: 202 } }, ownTask, {}, 'renderer-spoof', undefined,
    );
    assert.strictEqual(badSenderResult.errorCode, 'IPC_UNAUTHORIZED_SENDER');
    assert.strictEqual(guardCalls.length, guardCallsBeforeBadSender, '非法 sender 不得调用 entity guard');
    assert.strictEqual(capabilityCalls, 0, '非法 sender 不得消费 capability');
    assert.strictEqual(limiterCalls, 0, '非法 sender 不得进入限流器');
    assert.strictEqual(restoreCalls, 0, '非法 sender 不得执行 restore');
    assert.strictEqual(pipelineRestoreCalls, 0, '非法 sender 不得执行 pipeline restore');
    Object.defineProperty(ctx, 'mainWindowId', { value: null, configurable: true });

    const foreignCases = [
      ['audit:exportPdf', [{}, otherTask, '', 'renderer-spoof']],
      ['audit:listExternalCallAudits', [{}, { task_id: otherTask }]],
      ['audit:getExternalCallAuditDetail', [{}, otherAudit]],
      ['audit:listAuditLogsByTask', [{}, otherTask]],
      ['audit:listTaskFieldMappings', [{}, otherTask]],
      ['audit:listDecisionSnapshots', [{}, otherTask]],
      ['audit:computeKAnonymity', [{}, otherTask]],
      ['audit:computeReidentificationRisk', [{}, otherTask]],
      ['desensitization:preview', [{}, otherTask]],
      ['desensitization:previewFull', [{}, otherTask]],
      ['desensitization:confirmOutboundFields', [{}, otherTask, []]],
      ['desensitization:process', [{}, otherTask, 'renderer-spoof']],
      ['desensitization:restore', [{ sender: { id: 999 } }, otherTask, {}, 'renderer-spoof', undefined]],
      ['desensitization:getMappings', [{}, otherTask]],
      ['desensitization:pipelineProcess', [{}, otherTask]],
      ['desensitization:pipelineRestore', [{}, otherTask, {}, 'renderer-spoof']],
      ['field:listRestoreAuditLogs', [{}, otherTask]],
    ];
    for (const [channel, args] of foreignCases) {
      await expectEntityError(() => handlers.get(channel)(...args), 'ENTITY_ACCESS_DENIED', channel);
    }
    assert.strictEqual(dialogCalls, 0, '越权导出必须在打开保存对话框前拒绝');
    assert.strictEqual(promptCalls, 0, '越权 previewFull 不得构建 prompt');
    assert.strictEqual(restoreCalls, 0, '越权 restore 不得消费 token、限流或执行恢复');
    assert.strictEqual(pipelineRestoreCalls, 0, '越权 pipelineRestore 不得执行恢复');
    assert.strictEqual(capabilityCalls, 0, '越权 restore 必须在 capability 消费前拒绝');
    assert.strictEqual(limiterCalls, 0, '越权 restore 必须在限流器前拒绝');

    await expectEntityError(
      () => handlers.get('audit:listAuditLogsByTask')({}, 99999999),
      'ENTITY_NOT_FOUND',
      '不存在 task',
    );
    await expectEntityError(
      () => handlers.get('audit:getExternalCallAuditDetail')({}, 99999999),
      'ENTITY_NOT_FOUND',
      '不存在 external audit',
    );

    context.setCurrentUser(actor(adminId, 's2a-admin', 'S2A Admin', 'admin'));
    assert.strictEqual((await handlers.get('audit:getExternalCallAuditDetail')({}, otherAudit)).id, otherAudit);
    assert(Array.isArray(await handlers.get('audit:listAuditLogsByTask')({}, otherTask)));

    const refusals = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='entity_access_refused'").get().n;
    assert(refusals >= foreignCases.length + 2, '越权与不存在请求必须留下最小拒绝审计');
    console.log('V5.7 S2-A audit/desensitization access regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    dialog.showSaveDialog = originalShowSaveDialog;
    if (promptRepository && originalGetActiveTemplate) promptRepository.getActiveTemplate = originalGetActiveTemplate;
    if (desensitizationService && originalRestoreValues) desensitizationService.restoreDesensitizedValues = originalRestoreValues;
    if (desensitizationPipeline && originalPipelineRestore) desensitizationPipeline.restore = originalPipelineRestore;
    if (capabilityGuard && originalConsumeCapability) capabilityGuard.consumeCapabilityOrErr = originalConsumeCapability;
    try {
      if (originalTryRemoveTokens) {
        const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
        context.createIpcContext().sensitiveIpcLimiter.tryRemoveTokens = originalTryRemoveTokens;
      }
    } catch (_) {}
    try {
      const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
      context.setMainWindow(null);
      context.setCurrentUser(null);
    } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
