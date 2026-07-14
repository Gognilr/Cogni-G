'use strict';

/* V5.7 S2-E：DOE global_authenticated 语义与实体存在性顺序测试。 */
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2e-doe-'));
  const originalHandle = ipcMain.handle;
  const restores = [];
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's2e-doe.db'));
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const doeIpc = require(path.join(root, 'dist', 'main', 'ipc', 'doe'));
    const capabilities = require(path.join(root, 'dist', 'main', 'ipc-capabilities')).capabilityManager;
    const license = require(path.join(root, 'dist', 'services', 'license-service')).licenseService;
    const doe = require(path.join(root, 'dist', 'services', 'doe-service')).doeService;

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const operatorId = Number(addUser.run('s2e-operator', 'S2E Operator', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s2e-admin', 'S2E Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, display_name, role = 'operator') => ({ id, username, display_name, role });

    const campaignId = Number(db.prepare(`INSERT INTO doe_campaigns
      (name, process_code, objective, status) VALUES ('S2E DOE', 'S2E-PC', 'yield', 'active')`).run().lastInsertRowid);
    const runId = Number(db.prepare(`INSERT INTO doe_runs
      (campaign_id, round_no, suggested_json, acquisition, status)
      VALUES (?, 1, '{}', 'manual', 'suggested')`).run(campaignId).lastInsertRowid);

    context.setCurrentUser(actor(operatorId, 's2e-operator', 'S2E Operator'));
    const ctx = context.createIpcContext();
    const guardCalls = [];
    const realGuard = ctx.assertEntityAccess.bind(ctx);
    ctx.assertEntityAccess = (...args) => {
      const result = realGuard(...args);
      guardCalls.push({ kind: args[0], id: args[1], action: args[2], reason: result.reason });
      return result;
    };

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    doeIpc.registerDoeHandlers(ctx);
    ipcMain.handle = originalHandle;
    const guardedChannels = [
      'doe:getCampaign', 'doe:configureFactors', 'doe:suggestNext', 'doe:recordResult',
      'doe:cancelRun', 'doe:convergence', 'doe:completeCampaign', 'doe:reopenCampaign',
    ];
    for (const channel of ['doe:listCampaigns', 'doe:createCampaign', ...guardedChannels]) {
      assert.strictEqual(typeof handlers.get(channel), 'function', `${channel} 应注册真实 handler`);
    }

    const effects = {
      license: 0, token: 0, list: 0, create: 0, get: 0, configure: 0,
      suggest: 0, record: 0, cancel: 0, convergence: 0, complete: 0, reopen: 0,
    };
    const replace = (object, key, replacement) => {
      const original = object[key];
      restores.push(() => { object[key] = original; });
      object[key] = replacement(original);
    };
    replace(license, 'requireFeatureIfLicensed', () => () => { effects.license++; });
    replace(capabilities, 'verify', () => () => { effects.token++; });
    replace(doe, 'listCampaigns', () => () => { effects.list++; return [{ id: campaignId, name: 'S2E DOE' }]; });
    replace(doe, 'createCampaign', () => input => { effects.create++; return { id: 1000, ...input }; });
    replace(doe, 'getCampaign', () => id => { effects.get++; return { id, name: 'S2E DOE', runs: [], factors: [], constraints: [] }; });
    replace(doe, 'configureFactors', () => () => { effects.configure++; });
    replace(doe, 'suggestNextRound', () => async () => { effects.suggest++; return []; });
    replace(doe, 'recordResult', () => id => { effects.record++; return { id }; });
    replace(doe, 'cancelRun', () => id => { effects.cancel++; return { id, status: 'cancelled' }; });
    replace(doe, 'convergence', () => () => { effects.convergence++; return { rounds: [], should_stop: false, stop_reason: null }; });
    replace(doe, 'completeCampaign', () => id => { effects.complete++; return { id, status: 'completed' }; });
    replace(doe, 'reopenCampaign', () => id => { effects.reopen++; return { id, status: 'active' }; });

    const invokeProtected = async () => {
      assert.strictEqual((await handlers.get('doe:getCampaign')({}, campaignId)).ok, true);
      assert.strictEqual((await handlers.get('doe:configureFactors')({}, campaignId, [], 'token')).ok, true);
      assert.strictEqual((await handlers.get('doe:suggestNext')({}, campaignId, 'auto', 1, 'token')).ok, true);
      assert.strictEqual((await handlers.get('doe:recordResult')({}, runId, { yield: 1 }, 'done', 'token')).ok, true);
      assert.strictEqual((await handlers.get('doe:cancelRun')({}, runId, 'reason', 'token')).ok, true);
      assert.strictEqual((await handlers.get('doe:convergence')({}, campaignId)).ok, true);
      assert.strictEqual((await handlers.get('doe:completeCampaign')({}, campaignId, 'done', 'token')).ok, true);
    };

    // operator 对现有 DOE campaign/run 保持 global_authenticated；list/create 语义不收紧。
    assert.strictEqual((await handlers.get('doe:listCampaigns')()).ok, true);
    assert.strictEqual((await handlers.get('doe:createCampaign')({}, { name: 'Operator Global DOE' }, 'token')).ok, true);
    await invokeProtected();
    const operatorReopen = await handlers.get('doe:reopenCampaign')({}, campaignId, 'reopen', 'token');
    assert.strictEqual(operatorReopen.errorCode, 'UNAUTHORIZED', 'reopen 保留 admin-only 业务门');
    assert(guardCalls.every(call => call.reason === 'global_authenticated'), 'operator DOE guard 必须保持 global_authenticated');
    assert.deepStrictEqual(
      guardCalls.map(call => [call.kind, call.action]),
      [
        ['doe_campaign', 'read'], ['doe_campaign', 'write'], ['doe_campaign', 'execute'],
        ['doe_run', 'write'], ['doe_run', 'write'], ['doe_campaign', 'read'],
        ['doe_campaign', 'execute'], ['doe_campaign', 'execute'],
      ],
      'guard 动作类型必须与清单一致',
    );
    assert.strictEqual(effects.reopen, 0, 'operator reopen 不得进入 service');

    context.setCurrentUser(actor(adminId, 's2e-admin', 'S2E Admin', 'admin'));
    guardCalls.length = 0;
    assert.strictEqual((await handlers.get('doe:listCampaigns')()).ok, true);
    assert.strictEqual((await handlers.get('doe:createCampaign')({}, { name: 'Admin Global DOE' }, 'token')).ok, true);
    await invokeProtected();
    assert.strictEqual((await handlers.get('doe:reopenCampaign')({}, campaignId, 'reopen', 'token')).ok, true);
    assert(guardCalls.every(call => call.reason === 'admin'), 'admin 保持 DOE 全局访问');

    // 不存在必须在 license/token/service/业务 DB 前稳定 NOT_FOUND，包括 admin reopen。
    for (const key of Object.keys(effects)) effects[key] = 0;
    guardCalls.length = 0;
    const beforeCounts = {
      campaigns: db.prepare('SELECT COUNT(*) AS n FROM doe_campaigns').get().n,
      runs: db.prepare('SELECT COUNT(*) AS n FROM doe_runs').get().n,
    };
    const missingCases = [
      ['doe:getCampaign', [{}, 99999999]],
      ['doe:configureFactors', [{}, 99999999, [], 'token']],
      ['doe:suggestNext', [{}, 99999999, 'auto', 1, 'token']],
      ['doe:recordResult', [{}, 99999999, { yield: 1 }, 'done', 'token']],
      ['doe:cancelRun', [{}, 99999999, 'reason', 'token']],
      ['doe:convergence', [{}, 99999999]],
      ['doe:completeCampaign', [{}, 99999999, 'done', 'token']],
      ['doe:reopenCampaign', [{}, 99999999, 'reopen', 'token']],
    ];
    for (const [channel, args] of missingCases) {
      await expectEntityError(() => handlers.get(channel)(...args), 'ENTITY_NOT_FOUND', channel);
    }
    assert.deepStrictEqual(effects, {
      license: 0, token: 0, list: 0, create: 0, get: 0, configure: 0,
      suggest: 0, record: 0, cancel: 0, convergence: 0, complete: 0, reopen: 0,
    });
    assert.deepStrictEqual({
      campaigns: db.prepare('SELECT COUNT(*) AS n FROM doe_campaigns').get().n,
      runs: db.prepare('SELECT COUNT(*) AS n FROM doe_runs').get().n,
    }, beforeCounts, '不存在实体拒绝必须零业务 DB 写入');

    console.log('V5.7 S2-E DOE access regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    while (restores.length) {
      try { restores.pop()(); } catch (_) {}
    }
    try {
      const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
      context.setCurrentUser(null);
    } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
