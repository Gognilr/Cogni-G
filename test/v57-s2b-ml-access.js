'use strict';

/* V5.7 S2-B：执行真实注册后的 ML handler，验证 task guard 与拒绝零副作用。 */
const assert = require('assert');
const path = require('path');
const { app, ipcMain } = require('electron');

async function expectCode(run, code) {
  let caught = null;
  try { await run(); } catch (error) { caught = error; }
  assert(caught, `应抛出 ${code}`);
  assert.strictEqual(caught.errorCode, code);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const handlers = new Map();
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };

  try {
    replace(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));
    const { EntityAccessError } = require(dist('main', 'entity-access-guard'));
    const ml = require(dist('services', 'ml-bridge-service')).mlBridgeService;
    const tasks = require(dist('repositories', 'task-repository')).taskRepository;
    const processRepo = require(dist('repositories', 'process-repository')).processRepository;
    const contextBuilder = require(dist('services', 'task-context-builder')).taskContextBuilder;
    const database = require(dist('main', 'database'));

    const effects = { mlPredict: 0, ephemeral: 0, archive: 0, prediction: 0, taskDetail: 0, context: 0, db: 0 };
    const ownerByTask = new Map([[1, 1], [2, 2], [10, 1], [20, 2]]);
    const fakeDb = {
      prepare(sql) {
        effects.db++;
        return {
          get(...args) {
            if (sql.includes('creator_user_id')) return ownerByTask.get(Number(args[0])) === Number(args[1]) ? { 1: 1 } : undefined;
            if (sql.includes('SELECT process_code FROM analysis_tasks')) return { process_code: 'S2B-PC' };
            if (sql.includes('FROM field_dictionary')) {
              return { field_name: args[0] === 'x' ? 'X' : 'Y', unit: 'u', safe_range_min: 0, safe_range_max: 10, monotonic_json: null };
            }
            return undefined;
          },
          all() { return []; },
          run() { return { changes: 1 }; },
        };
      },
    };
    replace(database, 'getDatabase', () => fakeDb);
    replace(ml, 'predict', async ({ task_id }) => { effects.mlPredict++; return { ok: true, task_id }; });
    replace(ml, 'predictEphemeral', async ({ context_json }) => {
      effects.ephemeral++;
      const metrics = Array.isArray(context_json.process_metric_values) ? context_json.process_metric_values : [];
      const x = Number(metrics.find((m) => m.field_code === 'x')?.actual_value ?? 5);
      return { prediction_json: JSON.stringify({ predictions: { y: { value: x * 2, q10: x, q90: x * 3 } } }), ood_status: 'in_dist' };
    });
    replace(tasks, 'findSimilarArchivedTasks', (_taskId, topN) => {
      effects.archive++;
      // 他人候选故意排第一：handler 必须先取足够候选，再按 owner 过滤和截断。
      return [
        { task_id: 20, task_name: 'other', task_code: 'OTHER', distance: 1, similarity: 0.5, goal_summary: 'secret' },
        { task_id: 10, task_name: 'own', task_code: 'OWN', distance: 2, similarity: 0.3, goal_summary: 'own goal' },
      ].slice(0, topN);
    });
    replace(processRepo, 'getMLPrediction', () => {
      effects.prediction++;
      return { prediction_json: JSON.stringify({ predictions: { y: { value: 10 } } }), shap_json: null };
    });
    replace(processRepo, 'getTaskDetail', (taskId) => {
      effects.taskDetail++;
      return { id: taskId, process_metric_values: [{ field_code: 'x', actual_value: 5 }] };
    });
    replace(contextBuilder, 'build', (detail) => {
      effects.context++;
      return { task_id: detail.id, process_metric_values: [{ field_code: 'x', actual_value: 5 }] };
    });

    let actor = { id: 1, username: 'operator-a', display_name: 'Operator A', role: 'operator' };
    const guardCalls = [];
    const ctx = {
      assertEntityAccess(kind, id, action) {
        guardCalls.push({ kind, id, action, actor: actor.id });
        if (id === 999) throw new EntityAccessError('ENTITY_NOT_FOUND', '目标实体不存在');
        if (actor.role !== 'admin' && ownerByTask.get(id) !== actor.id) throw new EntityAccessError('ENTITY_ACCESS_DENIED', '无权访问目标实体');
        return { root_kind: 'task', root_id: id, owner_user_id: ownerByTask.get(id) ?? null, allowed: true, reason: actor.role === 'admin' ? 'admin' : 'owner' };
      },
      currentUser: () => actor,
      requireAuth: () => undefined,
      requireAdmin: () => undefined,
      assertPositiveInt: () => undefined,
      assertSafeFilePath: () => undefined,
      sensitiveIpcLimiter: { tryRemoveTokens: () => true },
      mainWindowId: null,
      getMainWindow: () => null,
    };

    require(dist('main', 'ipc', 'ml')).registerMlHandlers(ctx);
    const event = { sender: { id: 1 }, reply: () => undefined };
    const invoke = (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler：${channel}`);
      return handler(event, ...args);
    };
    const calls = [
      ['ml:predict', [1, { raw: true }]],
      ['ml:findSimilarArchived', [1, 1]],
      ['ml:getPrediction', [1]],
      ['ml:computeGainMatrix', [1]],
      ['ml:whatIfSweep', [1, 'x']],
      ['ml:whatIfPoint', [1, { x: 6 }]],
    ];

    const ownerResults = [];
    for (const [channel, args] of calls) ownerResults.push(await invoke(channel, ...args));
    assert.deepStrictEqual(ownerResults[1].data.map((row) => row.task_id), [10], '他人候选排名靠前时，operator 仍应得到本人 Top-1 且不泄露他人');
    assert(ownerResults[3].ok && ownerResults[4].ok && ownerResults[5].ok, 'owner 应完成三种 ML 推演');
    assert.deepStrictEqual(guardCalls.slice(0, 6).map(x => x.action), ['execute', 'read', 'read', 'execute', 'execute', 'execute']);

    const deniedBaseline = { ...effects };
    for (const [channel, args] of calls.map(([channel, args]) => [channel, [2, ...args.slice(1)]])) {
      await expectCode(() => Promise.resolve(invoke(channel, ...args)), 'ENTITY_ACCESS_DENIED');
    }
    assert.deepStrictEqual(effects, deniedBaseline, '他人任务拒绝时 ML、DB、归档、context 与 prediction 调用均应为 0 增量');

    const missingBaseline = { ...effects };
    for (const [channel, args] of calls.map(([channel, args]) => [channel, [999, ...args.slice(1)]])) {
      await expectCode(() => Promise.resolve(invoke(channel, ...args)), 'ENTITY_NOT_FOUND');
    }
    assert.deepStrictEqual(effects, missingBaseline, '不存在任务拒绝时不得进入任何下游调用');

    actor = { id: 9, username: 'admin', display_name: 'Admin', role: 'admin' };
    const adminResults = [];
    for (const [channel, args] of calls.map(([channel, args]) => [channel, [2, ...args.slice(1)]])) {
      adminResults.push(await invoke(channel, ...args));
    }
    assert.deepStrictEqual(adminResults[1].data.map((row) => row.task_id), [20], 'admin 可跨任务读取，但同样必须遵守规范化 requestedTopN');
    assert(adminResults[3].ok && adminResults[4].ok && adminResults[5].ok, 'admin 可跨任务执行 ML 推演');
    console.log('V5.7 S2-B ML entity access regression passed');
  } finally {
    while (originals.length) { const [object, key, value] = originals.pop(); object[key] = value; }
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });
