'use strict';

/* V5.7 S2-B：真实 SQLite + Phase8 实际 handler 的跨任务攻击测试。 */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function expectEntityError(invoke, code, label) {
  await assert.rejects(
    Promise.resolve().then(invoke),
    error => Boolean(error && error.errorCode === code),
    `${label} 应抛出 ${code}`,
  );
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2b-phase8-'));
  const originalHandle = ipcMain.handle;
  const restores = [];
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's2b-phase8.db'));
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const guardModule = require(path.join(root, 'dist', 'main', 'entity-access-guard'));
    const phase8 = require(path.join(root, 'dist', 'main', 'ipc', 'phase8'));
    const outbound = require(path.join(root, 'dist', 'repositories', 'outbound-security-repository')).outboundSecurityRepository;
    const lineage = require(path.join(root, 'dist', 'repositories', 'ai-inference-lineage-repository')).aiInferenceLineageRepository;
    const orchestrator = require(path.join(root, 'dist', 'services', 'ai-orchestrator-service')).aiOrchestratorService;
    const localReport = require(path.join(root, 'dist', 'services', 'local-report-service')).localReportService;
    const modelConfig = require(path.join(root, 'dist', 'services', 'model-config-service')).modelConfigService;
    const dpoJudge = require(path.join(root, 'dist', 'services', 'dpo-judge-service')).dpoJudgeService;

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('s2b-owner', 'S2B Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('s2b-other', 'S2B Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s2b-admin', 'S2B Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, display_name, role = 'operator') => ({ id, username, display_name, role });

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S2-B')`);
    const ownTask = Number(addTask.run('S2B-T-OWN', 'own', 'S2B Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S2B-T-OTHER', 'other', 'S2B Other', otherId).lastInsertRowid);

    const addApproval = db.prepare(`INSERT INTO outbound_security_audits
      (approval_uuid, task_id, target_provider_id, payload_hash, system_sign, status, expires_at)
      VALUES (?, ?, 's2b-cloud', 'hash', 'sign', 'pending', datetime('now', '+1 day'))`);
    addApproval.run('s2b-own-read', ownTask);
    addApproval.run('s2b-own-approve', ownTask);
    addApproval.run('s2b-own-reject', ownTask);
    addApproval.run('s2b-other', otherTask);

    context.setCurrentUser(actor(ownerId, 's2b-owner', 'S2B Owner'));
    const ctx = context.createIpcContext();
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    phase8.registerPhase8Handlers(ctx);
    ipcMain.handle = originalHandle;

    const channels = [
      'outbound:getPending', 'outbound:approve', 'outbound:reject', 'outbound:listAudits',
      'lineage:getByTask', 'orchestrator:preview', 'localReport:generate', 'dpo:judgeAndStore',
    ];
    for (const channel of channels) assert.strictEqual(typeof handlers.get(channel), 'function', `${channel} 应注册真实 handler`);

    const effects = {
      guard: 0, outboundGet: 0, approve: 0, reject: 0, outboundList: 0,
      lineage: 0, orchestrator: 0, provider: 0, localReport: 0, limiter: 0, dpo: 0,
    };
    const replace = (object, key, replacement) => {
      const original = object[key];
      restores.push(() => { object[key] = original; });
      object[key] = replacement(original);
    };
    replace(guardModule, 'assertEntityAccess', original => (...args) => {
      effects.guard++;
      return original(...args);
    });
    replace(outbound, 'getApproval', original => (...args) => {
      effects.outboundGet++;
      return original.apply(outbound, args);
    });
    replace(outbound, 'approve', original => (...args) => {
      effects.approve++;
      return original.apply(outbound, args);
    });
    replace(outbound, 'reject', original => (...args) => {
      effects.reject++;
      return original.apply(outbound, args);
    });
    replace(outbound, 'listByTask', original => (...args) => {
      effects.outboundList++;
      return original.apply(outbound, args);
    });
    replace(lineage, 'getByTask', original => (...args) => {
      effects.lineage++;
      return original.apply(lineage, args);
    });
    replace(orchestrator, 'decide', () => input => {
      effects.orchestrator++;
      return { task_id: input.task_id, policy: 'local_only', route: 'local' };
    });
    replace(modelConfig, 'listProviders', () => () => {
      effects.provider++;
      return [{ provider_type: 'local', enabled: true, endpoint_url: 'http://127.0.0.1:1', model_name: 's2b-local' }];
    });
    replace(localReport, 'generate', () => async input => {
      effects.localReport++;
      return { success: true, enhanced_report: input.cloud_analysis_text, source: 'local_enhanced', local_model_id: 's2b-local', latency_ms: 1 };
    });
    replace(dpoJudge, 'judgeAndStore', () => async input => {
      effects.dpo++;
      return { ok: true, corpus_uuid: `s2b-${input.task_id}`, preferred: 'a' };
    });
    replace(ctx.sensitiveIpcLimiter, 'tryRemoveTokens', original => (...args) => {
      effects.limiter++;
      return original.apply(ctx.sensitiveIpcLimiter, args);
    });

    const ownReportInput = {
      task_id: ownTask, cloud_analysis_text: 'own',
      local_context_pack: { evidence_block_text: 'renderer context is not authorization' },
    };
    const ownDpoInput = {
      task_id: ownTask, task_type: 'process_optimization', desensitized_prompt: 'p', candidate_a: 'a', candidate_b: 'b',
    };

    // owner 正例穿过实际 handler；审批 UUID 由 resolver 反查 task，不接收 renderer taskId。
    assert.strictEqual((await handlers.get('outbound:getPending')({}, 's2b-own-read')).data.task_id, ownTask);
    assert.strictEqual((await handlers.get('outbound:listAudits')({}, ownTask)).ok, true);
    assert.strictEqual((await handlers.get('lineage:getByTask')({}, ownTask)).ok, true);
    assert.strictEqual((await handlers.get('orchestrator:preview')({}, ownTask, true)).data.task_id, ownTask);
    assert.strictEqual((await handlers.get('localReport:generate')({}, ownReportInput)).ok, true);
    assert.strictEqual((await handlers.get('dpo:judgeAndStore')({ sender: { id: 1 } }, ownDpoInput, 'spoof')).ok, true);
    assert.strictEqual((await handlers.get('outbound:approve')({ sender: { id: 1 } }, 's2b-own-approve', 'spoof')).ok, true);
    assert.strictEqual((await handlers.get('outbound:reject')({ sender: { id: 1 } }, 's2b-own-reject', 'spoof')).ok, true);
    assert.strictEqual(db.prepare("SELECT status FROM outbound_security_audits WHERE approval_uuid='s2b-own-approve'").get().status, 'approved');
    assert.strictEqual(db.prepare("SELECT status FROM outbound_security_audits WHERE approval_uuid='s2b-own-reject'").get().status, 'rejected');

    // DR-10 必须先于实体 resolver：非法 sender 的 guard 与全部业务副作用都为 0。
    for (const key of Object.keys(effects)) effects[key] = 0;
    Object.defineProperty(ctx, 'mainWindowId', { value: 101, configurable: true });
    assert.strictEqual((await handlers.get('outbound:approve')({ sender: { id: 202 } }, 's2b-own-read', 'spoof')).errorCode, 'IPC_UNAUTHORIZED_SENDER');
    assert.strictEqual((await handlers.get('outbound:reject')({ sender: { id: 202 } }, 's2b-own-read', 'spoof')).errorCode, 'IPC_UNAUTHORIZED_SENDER');
    assert.strictEqual((await handlers.get('dpo:judgeAndStore')({ sender: { id: 202 } }, ownDpoInput, 'spoof')).errorCode, 'IPC_UNAUTHORIZED_SENDER');
    assert.deepStrictEqual(effects, {
      guard: 0, outboundGet: 0, approve: 0, reject: 0, outboundList: 0,
      lineage: 0, orchestrator: 0, provider: 0, localReport: 0, limiter: 0, dpo: 0,
    });
    assert.strictEqual(db.prepare("SELECT status FROM outbound_security_audits WHERE approval_uuid='s2b-own-read'").get().status, 'pending');
    Object.defineProperty(ctx, 'mainWindowId', { value: null, configurable: true });

    // operator 跨任务：八个入口全部拒绝，且 repository/network/rate/report/DB 业务副作用为 0。
    for (const key of Object.keys(effects)) effects[key] = 0;
    const foreignReportInput = { ...ownReportInput, task_id: otherTask, local_context_pack: { task_id: ownTask, evidence_block_text: '伪造本人 context' } };
    const foreignDpoInput = { ...ownDpoInput, task_id: otherTask };
    const foreignCases = [
      ['outbound:getPending', [{}, 's2b-other']],
      ['outbound:approve', [{ sender: { id: 1 } }, 's2b-other', 'spoof']],
      ['outbound:reject', [{ sender: { id: 1 } }, 's2b-other', 'spoof']],
      ['outbound:listAudits', [{}, otherTask]],
      ['lineage:getByTask', [{}, otherTask]],
      ['orchestrator:preview', [{}, otherTask, true]],
      ['localReport:generate', [{}, foreignReportInput]],
      ['dpo:judgeAndStore', [{ sender: { id: 1 } }, foreignDpoInput, 'spoof']],
    ];
    for (const [channel, args] of foreignCases) {
      await expectEntityError(() => handlers.get(channel)(...args), 'ENTITY_ACCESS_DENIED', channel);
    }
    assert.strictEqual(effects.guard, foreignCases.length, '每个越权入口应且仅应执行一次实体 guard');
    for (const key of Object.keys(effects).filter(key => key !== 'guard')) {
      assert.strictEqual(effects[key], 0, `越权时 ${key} 副作用必须为 0`);
    }
    assert.strictEqual(db.prepare("SELECT status FROM outbound_security_audits WHERE approval_uuid='s2b-other'").get().status, 'pending');

    // 不存在必须与越权稳定区分，且不得落入业务 repository 的自定义 NOT_FOUND。
    for (const key of Object.keys(effects)) effects[key] = 0;
    await expectEntityError(() => handlers.get('outbound:getPending')({}, 's2b-missing'), 'ENTITY_NOT_FOUND', 'missing approval');
    await expectEntityError(() => handlers.get('outbound:listAudits')({}, 99999999), 'ENTITY_NOT_FOUND', 'missing task');
    assert.strictEqual(effects.guard, 2);
    assert.strictEqual(effects.outboundGet, 0);
    assert.strictEqual(effects.outboundList, 0);

    context.setCurrentUser(actor(adminId, 's2b-admin', 'S2B Admin', 'admin'));
    assert.strictEqual((await handlers.get('outbound:getPending')({}, 's2b-other')).data.task_id, otherTask);
    assert.strictEqual((await handlers.get('lineage:getByTask')({}, otherTask)).ok, true);

    console.log('V5.7 S2-B phase8 access regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    while (restores.length) {
      try { restores.pop()(); } catch (_) {}
    }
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
