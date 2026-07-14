'use strict';

/* V5.7 S2-A：执行真实注册后的 model/CDP handler，证明实体 guard 位于副作用之前。 */
const assert = require('assert');
const path = require('path');
const { app, ipcMain, dialog } = require('electron');

function accessError(EntityAccessError, code) {
  return new EntityAccessError(code, code === 'ENTITY_NOT_FOUND' ? '目标实体不存在' : '无权访问目标实体');
}

async function expectCode(promiseFactory, code) {
  let caught = null;
  try { await promiseFactory(); } catch (error) { caught = error; }
  assert(caught, `应拒绝并抛出 ${code}`);
  assert.strictEqual(caught.errorCode, code, `应保留 S1 错误码 ${code}`);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const handlers = new Map();
  const originals = [];
  const replace = (object, key, value) => {
    originals.push([object, key, object[key]]);
    object[key] = value;
  };

  try {
    replace(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));

    const { EntityAccessError } = require(dist('main', 'entity-access-guard'));
    const external = require(dist('services', 'external-model-call-service')).externalModelCallService;
    const config = require(dist('services', 'model-config-service')).modelConfigService;
    const queue = require(dist('main', 'model-queue'));
    const capGuard = require(dist('main', 'ipc-capability-guard'));
    const capabilities = require(dist('main', 'ipc-capabilities')).capabilityManager;
    const license = require(dist('services', 'license-service')).licenseService;
    const tasks = require(dist('repositories', 'task-repository')).taskRepository;
    const audit = require(dist('repositories', 'audit-repository')).auditRepository;

    const effects = { network: 0, queue: 0, dialog: 0, capability: 0, limiter: 0, arbitration: 0, exportList: 0 };
    let securityAudits = 0;
    replace(external, 'callExternalModel', async (taskId) => { effects.network++; return { ok: true, taskId }; });
    replace(external, 'setConfig', () => undefined);
    replace(config, 'getActiveProviderConfig', () => null);
    replace(queue, 'mqEnqueue', (taskId) => { effects.queue++; return { queued: true, taskId }; });
    replace(capGuard, 'consumeCapabilityOrErr', () => { effects.capability++; return null; });
    replace(capabilities, 'consume', () => { effects.capability++; });
    replace(license, 'requireFeature', () => undefined);
    replace(tasks, 'listModelArbitration', (taskId) => { effects.arbitration++; return [{ task_id: taskId }]; });
    replace(tasks, 'listExportLogs', (taskId) => { effects.exportList++; return [{ task_id: taskId }]; });
    replace(tasks, 'getTaskById', (taskId) => ({ id: taskId, task_code: `S2A-${taskId}` }));
    replace(audit, 'writeAuditLog', () => { securityAudits++; return {}; });
    replace(dialog, 'showSaveDialog', async () => { effects.dialog++; return { canceled: true }; });

    const guardCalls = [];
    const ctx = {
      assertEntityAccess(kind, id, action) {
        guardCalls.push({ kind, id, action });
        if (id === 2) throw accessError(EntityAccessError, 'ENTITY_ACCESS_DENIED');
        if (id === 999) throw accessError(EntityAccessError, 'ENTITY_NOT_FOUND');
        return { root_kind: 'task', root_id: id, owner_user_id: 1, allowed: true, reason: 'owner' };
      },
      currentUser: () => ({ id: 1, username: 'operator-a', display_name: 'Operator A', role: 'operator' }),
      requireAuth: () => undefined,
      requireAdmin: () => undefined,
      mainWindowId: null,
      sensitiveIpcLimiter: { tryRemoveTokens: () => { effects.limiter++; return true; } },
      assertSafeFilePath: () => undefined,
      assertPositiveInt: () => undefined,
    };

    require(dist('main', 'ipc', 'model')).registerModelHandlers(ctx);
    const invoke = (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler：${channel}`);
      return handler({ sender: { id: 1 } }, ...args);
    };
    const invokeAsSender = (channel, senderId, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler：${channel}`);
      return handler({ sender: { id: senderId } }, ...args);
    };

    // DR-10 必须先于实体解析：非法 renderer 既不查询目标实体，也不进入后续副作用。
    ctx.mainWindowId = 7;
    const guardCountBeforeBadSender = guardCalls.length;
    const effectsBeforeBadSender = { ...effects };
    const badModelSender = await invokeAsSender('model:callExternalModel', 8, 2, 'B', 'token');
    const badCdpSender = await invokeAsSender('cdp:export', 8, 2, 'ignored', {}, 'token');
    assert.strictEqual(badModelSender.errorCode, 'IPC_UNAUTHORIZED_SENDER');
    assert.strictEqual(badCdpSender.errorCode, 'IPC_UNAUTHORIZED_SENDER');
    assert.strictEqual(guardCalls.length, guardCountBeforeBadSender, '非法 sender 不得触发实体 DB 解析');
    assert.deepStrictEqual(effects, effectsBeforeBadSender, '非法 sender 不得进入 capability、限流、网络、队列或 dialog');
    assert.strictEqual(securityAudits, 2, '非法 sender 必须保留最小安全审计');
    ctx.mainWindowId = null;

    const modelResult = await invoke('model:callExternalModel', 1, '伪造姓名', 'token');
    assert.strictEqual(modelResult.taskId, 1);
    const enqueueResult = await invoke('model:enqueue', 1, '伪造姓名', 'token');
    assert.strictEqual(enqueueResult.taskId, 1);
    assert.deepStrictEqual(await invoke('model:listArbitration', 1), [{ task_id: 1 }]);
    assert.deepStrictEqual(await invoke('cdp:export', 1, 'ignored', {}, 'token'), { canceled: true });
    assert.deepStrictEqual(await invoke('cdp:listExports', 1), [{ task_id: 1 }]);
    assert.deepStrictEqual(guardCalls.slice(0, 5).map(x => [x.kind, x.action]), [
      ['task', 'execute'], ['task', 'execute'], ['task', 'read'], ['task', 'export'], ['task', 'read'],
    ]);

    const channels = [
      ['model:callExternalModel', [2, 'B', 'token']],
      ['model:enqueue', [2, 'B', 'token']],
      ['model:listArbitration', [2]],
      ['cdp:export', [2, 'ignored', {}, 'token']],
      ['cdp:listExports', [2]],
    ];
    const beforeDenied = { ...effects };
    for (const [channel, args] of channels) {
      await expectCode(() => Promise.resolve(invoke(channel, ...args)), 'ENTITY_ACCESS_DENIED');
    }
    assert.deepStrictEqual(effects, beforeDenied, '他人任务拒绝不得触发网络、队列、dialog、token、限流或查询副作用');

    const beforeMissing = { ...effects };
    for (const [channel, args] of channels.map(([channel, args]) => [channel, [999, ...args.slice(1)]])) {
      await expectCode(() => Promise.resolve(invoke(channel, ...args)), 'ENTITY_NOT_FOUND');
    }
    assert.deepStrictEqual(effects, beforeMissing, '不存在任务拒绝不得触发任何下游副作用');

    assert.strictEqual(effects.network, 1, '只有本人任务触发一次模型网络调用');
    assert.strictEqual(effects.queue, 1, '只有本人任务入列一次');
    assert.strictEqual(effects.dialog, 1, '只有本人任务打开一次导出对话框');
    assert.strictEqual(effects.capability, 3, '本人模型调用、入列和导出各消费一次 capability');
    assert.strictEqual(effects.limiter, 3, '本人模型调用、入列和导出各进入一次限流器');
    assert.strictEqual(effects.arbitration, 1, '只有本人任务查询一次仲裁结果');
    assert.strictEqual(effects.exportList, 1, '只有本人任务查询一次导出记录');
    console.log('V5.7 S2-A model/CDP entity access regression passed');
  } finally {
    while (originals.length) {
      const [object, key, value] = originals.pop();
      object[key] = value;
    }
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
