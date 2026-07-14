'use strict';

/* V5.7 S2-D1：隔离 SQLite + 真实 econ handler，验证任务根权限和拒绝零业务副作用。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

async function expectCode(run, code) {
  let caught = null;
  try { await run(); } catch (error) { caught = error; }
  assert(caught, `应抛出 ${code}`);
  assert.strictEqual(caught.errorCode, code, `应保留错误码 ${code}`);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2d1-'));
  const handlers = new Map();
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  let database;

  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's2d1.db'));
    const db = database.getDatabase();
    const context = require(dist('main', 'ipc-context'));

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('econ-owner', 'Econ Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('econ-other', 'Econ Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('econ-admin', 'Econ Admin', 'x', 'admin').lastInsertRowid);
    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary, process_code)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S2-D1', ?)`);
    const ownTask = Number(addTask.run('ECON-OWN', 'own', 'Econ Owner', ownerId, 'PC-OWN').lastInsertRowid);
    const otherTask = Number(addTask.run('ECON-OTHER', 'other', 'Econ Other', otherId, 'PC-OTHER').lastInsertRowid);
    const addRec = db.prepare(`INSERT INTO recommendations
      (task_id, recommendation_code, recommendation_type, goal_type, goal_text,
       action_target_type, action_target_code, action_target_name, action_direction)
      VALUES (?, ?, 'adjustment', 'quality', 'goal', 'field', 'x', 'X', 'increase')`);
    const ownRec = Number(addRec.run(ownTask, 'REC-OWN').lastInsertRowid);
    const otherRec = Number(addRec.run(otherTask, 'REC-OTHER').lastInsertRowid);

    const addWhatif = db.prepare("INSERT INTO whatif_runs (task_id, overrides_json, result_json) VALUES (?, '{}', '{}')");
    const ownRun = Number(addWhatif.run(ownTask).lastInsertRowid);
    const otherRun = Number(addWhatif.run(otherTask).lastInsertRowid);
    const addManifest = db.prepare(`INSERT INTO decision_run_manifests
      (entity_type, entity_id, task_id, input_snapshot_sha256, settings_json, manifest_sha256)
      VALUES ('whatif_snapshot', ?, ?, 'input', '{}', ?)`);
    const ownManifest = Number(addManifest.run(ownRun, ownTask, 'manifest-own').lastInsertRowid);
    const otherManifest = Number(addManifest.run(otherRun, otherTask, 'manifest-other').lastInsertRowid);

    db.prepare("INSERT INTO cp_graph_nodes (node_id, display_name, process_code) VALUES ('node-own', 'Own node', 'PC-OWN')").run();
    db.prepare("INSERT INTO cp_graph_nodes (node_id, display_name, process_code) VALUES ('node-other', 'Other node', 'PC-OTHER')").run();

    replace(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));
    const capability = require(dist('main', 'ipc-capabilities')).capabilityManager;
    const calc = require(dist('services', 'economic-calc-service')).economicCalcService;
    const whatif = require(dist('services', 'whatif-service')).whatIfService;
    const material = require(dist('services', 'material-substitution-service')).materialSubstitutionService;
    const carbon = require(dist('services', 'carbon-accounting-service')).carbonAccountingService;
    const equipment = require(dist('services', 'equipment-loss-service')).equipmentLossService;
    const effects = {
      token: 0, carbon: 0, marginal: 0, distribution: 0, whatif: 0, save: 0, replay: 0,
      fields: 0, alternative: 0, calc: 0, energy: 0, golden: 0, equipment: 0, node: 0,
      snapshot: 0, snapshots: 0,
    };
    replace(capability, 'verify', () => { effects.token++; });
    replace(carbon, 'carbonForTask', (taskId) => { effects.carbon++; return { taskId }; });
    replace(calc, 'marginalImpact', (id) => { effects.marginal++; return { id }; });
    replace(calc, 'marginalImpactDistribution', (id) => { effects.distribution++; return { id }; });
    replace(calc, 'calcForTask', (taskId) => { effects.calc++; return { taskId }; });
    replace(calc, 'energyByArea', (taskId) => { effects.energy++; return [{ taskId }]; });
    replace(calc, 'goldenEconRows', () => {
      effects.golden++;
      return [{ id: 1, task_id: ownTask, gross_margin: 11 }, { id: 2, task_id: otherTask, gross_margin: 99 }];
    });
    replace(calc, 'snapshot', (taskId) => { effects.snapshot++; return { taskId }; });
    replace(calc, 'listSnapshots', (taskId) => { effects.snapshots++; return [{ taskId }]; });
    replace(whatif, 'run', async ({ taskId }) => { effects.whatif++; return { taskId }; });
    replace(whatif, 'saveRun', async ({ taskId }) => { effects.save++; return { taskId }; });
    replace(whatif, 'replaySavedRun', async (id) => { effects.replay++; return { id }; });
    replace(whatif, 'listAdjustableFields', (taskId) => { effects.fields++; return [{ taskId }]; });
    replace(material, 'evaluate', async (taskId) => { effects.alternative++; return { taskId }; });
    replace(equipment, 'estimateForTask', (taskId) => { effects.equipment++; return [{ taskId }]; });
    replace(equipment, 'estimateForNode', (taskId, nodeId) => { effects.node++; return { taskId, nodeId }; });

    const ctx = context.createIpcContext();
    require(dist('main', 'ipc', 'econ')).registerEconHandlers(ctx);
    const invoke = (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler: ${channel}`);
      return handler({}, ...args);
    };
    const asUser = (id, username, display_name, role = 'operator') => {
      context.setCurrentUser({ id, username, display_name, role });
    };

    asUser(ownerId, 'econ-owner', 'Econ Owner');
    assert.strictEqual((await invoke('econ:carbonTask', ownTask)).data.taskId, ownTask);
    assert.strictEqual((await invoke('econ:marginalImpact', ownRec)).data.id, ownRec);
    assert.strictEqual((await invoke('econ:marginalImpactDistribution', ownRec)).data.id, ownRec);
    assert.strictEqual((await invoke('econ:whatif', { taskId: ownTask, overrides: {} })).data.taskId, ownTask);
    assert.strictEqual((await invoke('econ:saveWhatif', { taskId: ownTask, overrides: {} }, 'token')).data.taskId, ownTask);
    assert.strictEqual((await invoke('econ:replayWhatif', ownManifest, 'token')).data.id, ownManifest);
    assert.strictEqual((await invoke('econ:whatifFields', ownTask)).data[0].taskId, ownTask);
    assert.strictEqual((await invoke('econ:evaluateAlternative', ownTask, 1)).data.taskId, ownTask);
    assert.strictEqual((await invoke('econ:calcTask', ownTask)).data.taskId, ownTask);
    assert.strictEqual((await invoke('econ:energyByArea', ownTask)).data[0].taskId, ownTask);
    assert.strictEqual((await invoke('econ:equipmentLoss', ownTask)).data[0].taskId, ownTask);
    assert.strictEqual((await invoke('econ:equipmentLossNode', ownTask, 'node-own')).data.nodeId, 'node-own');
    assert.strictEqual((await invoke('econ:snapshot', ownTask, undefined, 'token')).data.taskId, ownTask);
    assert.strictEqual((await invoke('econ:listSnapshots', ownTask)).data[0].taskId, ownTask);

    const refusalCount = () => Number((db.prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action_code = 'entity_access_refused'",
    ).get() || { n: 0 }).n);
    const refusalsBeforeGolden = refusalCount();
    const operatorGolden = await invoke('econ:goldenEconRows');
    assert.deepStrictEqual(operatorGolden.data.map((row) => row.task_id), [ownTask], 'operator 只能看到本人黄金批次经济明细');
    assert.strictEqual(refusalCount(), refusalsBeforeGolden, '正常黄金批次过滤不得写越权拒绝审计');
    asUser(adminId, 'econ-admin', 'Econ Admin', 'admin');
    const adminGolden = await invoke('econ:goldenEconRows');
    assert.deepStrictEqual(adminGolden.data.map((row) => row.task_id), [ownTask, otherTask], 'admin 保留全量黄金批次视图');
    assert.strictEqual((await invoke('econ:carbonTask', otherTask)).data.taskId, otherTask, 'admin 可访问他人任务');

    asUser(ownerId, 'econ-owner', 'Econ Owner');
    const denied = [
      ['econ:carbonTask', [otherTask]],
      ['econ:marginalImpact', [otherRec]],
      ['econ:marginalImpactDistribution', [otherRec]],
      ['econ:whatif', [{ taskId: otherTask, overrides: {} }]],
      ['econ:saveWhatif', [{ taskId: otherTask, overrides: {} }, 'token']],
      ['econ:replayWhatif', [otherManifest, 'token']],
      ['econ:whatifFields', [otherTask]],
      ['econ:evaluateAlternative', [otherTask, 1]],
      ['econ:calcTask', [otherTask]],
      ['econ:energyByArea', [otherTask]],
      ['econ:equipmentLoss', [otherTask]],
      ['econ:equipmentLossNode', [otherTask, 'node-other']],
      ['econ:snapshot', [otherTask, undefined, 'token']],
      ['econ:listSnapshots', [otherTask]],
      ['econ:quickSetup', [{ task_id: otherTask, product_price: 1, main_raw_price: 1, electricity_price: 1, steam_price: 1 }, 'token']],
    ];
    const beforeDenied = { ...effects };
    for (const [channel, args] of denied) {
      await expectCode(() => Promise.resolve(invoke(channel, ...args)), 'ENTITY_ACCESS_DENIED');
    }
    assert.deepStrictEqual(effects, beforeDenied, '越权拒绝不得消费 token 或进入计算/保存服务');

    const missing = [
      ['econ:carbonTask', [999999]],
      ['econ:marginalImpact', [999999]],
      ['econ:whatif', [{ taskId: 999999, overrides: {} }]],
      ['econ:saveWhatif', [{ taskId: 999999, overrides: {} }, 'token']],
      ['econ:replayWhatif', [999999, 'token']],
      ['econ:snapshot', [999999, undefined, 'token']],
      ['econ:quickSetup', [{ task_id: 999999, product_price: 1, main_raw_price: 1, electricity_price: 1, steam_price: 1 }, 'token']],
    ];
    const beforeMissing = { ...effects };
    for (const [channel, args] of missing) {
      await expectCode(() => Promise.resolve(invoke(channel, ...args)), 'ENTITY_NOT_FOUND');
    }
    assert.deepStrictEqual(effects, beforeMissing, '不存在实体拒绝不得消费 token 或进入业务服务');

    const beforeSplice = { ...effects };
    const splice = await invoke('econ:equipmentLossNode', ownTask, 'node-other');
    assert.strictEqual(splice.errorCode, 'ENTITY_ACCESS_DENIED', '任务+异工艺节点拼接必须 fail closed');
    assert.deepStrictEqual(effects, beforeSplice, '节点拼接拒绝不得执行损失估算');
    const missingNode = await invoke('econ:equipmentLossNode', ownTask, 'node-missing');
    assert.strictEqual(missingNode.errorCode, 'ENTITY_NOT_FOUND');
    assert.deepStrictEqual(effects, beforeSplice, '不存在节点不得执行损失估算');

    assert.strictEqual(effects.token, 3, '仅本人 save/replay/snapshot 消费 capability');
    console.log('V5.7 S2-D1 econ entity access regression passed');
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
