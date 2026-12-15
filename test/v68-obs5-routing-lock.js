'use strict';

// OBS-5 复核补修：仅本地锁（沙箱 / 任务锁定 local_only）在三条落点上都必须零 HTTP——
// 显式单选云端（forceProviderId）、不指定模型时编排器退回默认云端、多模型并行分发；
// 入队 IPC 在改任务状态前拒绝。`--sandbox` 在真实沙箱重定向下复跑。
// 正向对照：同一夹具不加锁时确实发出 HTTP，证明零请求断言不是恒真。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, ipcMain } = require('electron');

const SANDBOX = process.argv.includes('--sandbox');
const dir = fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/v68-obs5-lock-'));
app.setPath('userData', dir);
if (SANDBOX) fs.writeFileSync(path.join(dir, '.sandbox-active'), '1');

const { buildWorld, dist } = require('./helpers/s4-deduction-world');
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('PASS ' + name); }
  catch (e) { failed++; console.error('FAIL ' + name + ': ' + (e && e.stack)); }
}

app.whenReady().then(async () => {
  let database;
  const restore = [];
  const patch = (o, k, v) => { restore.push([o, k, o[k]]); o[k] = v; };
  try {
    const sandboxMode = require(dist('main', 'sandbox-mode'));
    if (SANDBOX) sandboxMode.applySandboxRedirectAtStartup();
    assert.strictEqual(sandboxMode.isSandboxActive(), SANDBOX, '沙箱开关与本轮模式一致');

    database = require(dist('main', 'database'));
    database.initDatabase(path.join(app.getPath('userData'), 'lock.db'));
    require(dist('services', 'seed-data')).initializeSeedData();
    const w = buildWorld(), db = w.db;
    const svc = require(dist('services', 'external-model-call-service')).externalModelCallService;
    const config = require(dist('services', 'model-config-service')).modelConfigService;
    const transport = require(dist('services', 'outbound', 'http-transport'));
    const approval = require(dist('main', 'outbound-preview-approval'));
    const license = require(dist('services', 'license-service')).licenseService;
    patch(license, 'requireFeature', () => undefined);

    const cloudA = config.saveProvider({ id: 'obs5-cloud-a', name: '合成云端A', provider_type: 'cloud', vendor: 'custom',
      endpoint_url: 'https://example.invalid/v1/chat/completions', api_key: 'synthetic-test-key', model_name: 'stub', enabled: true, timeout_ms: 1000 });
    config.saveProvider({ id: 'obs5-cloud-b', name: '合成云端B', provider_type: 'cloud', vendor: 'custom',
      endpoint_url: 'https://example.invalid/v1/chat/completions', api_key: 'synthetic-test-key', model_name: 'stub', enabled: true, timeout_ms: 1000 });
    for (const p of config.listProviders()) {
      if (p.provider_type === 'local' && p.enabled) config.saveProvider({ id: p.id, enabled: false });
    }
    config.setDefaultProvider(cloudA.id);
    svc.setConfig(config.buildProviderCallConfig(cloudA));

    approval.setOutboundPreviewWindowProvider(() => ({ isDestroyed: () => false, isMinimized: () => false, show: () => {}, focus: () => {},
      webContents: { isDestroyed: () => false, send: (channel, r) => {
        if (channel === 'model:outboundPreviewRequired') approval.resolveOutboundPreviewApproval(r.preview_id, r.task_id, r.can_send ? r.request_sha256 : null);
      } } }));
    const bodies = [];
    patch(transport, 'executeHttpAttempt', async (_url, _headers, body) => {
      bodies.push(body);
      return { ok: true, httpStatus: 200, responseText: JSON.stringify({ choices: [{ message: { content: '{}' } }] }),
        thrownError: null, isTimeout: false, isRetryable: false };
    });

    const newTask = (policy) => {
      const id = w.create().task_id;
      db.prepare('UPDATE analysis_tasks SET outbound_permission=1, forced_routing_policy=? WHERE id=?').run(policy, id);
      return id;
    };
    const blockedAudits = (id) => db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_target_id=? AND action_code='OUTBOUND_BLOCKED_LOCAL_ONLY'").get(id).n;
    // 夹具 create() 对同一输入幂等，各用例共用一个任务：审计一律按调用前后的增量计。
    const expectBlocked = (result, id, reason, base) => {
      assert.strictEqual(bodies.length, 0, '仅本地锁下不得发出任何 HTTP');
      assert.strictEqual(blockedAudits(id) - base, 1, '本次调用恰好留一条拦截审计');
      assert.strictEqual(result.success, false);
      assert.match(String(result.error_message), /ROUTING_LOCAL_ONLY/);
      const detail = JSON.parse(db.prepare("SELECT detail_json FROM audit_logs WHERE action_target_id=? AND action_code='OUTBOUND_BLOCKED_LOCAL_ONLY' ORDER BY id DESC LIMIT 1").get(id).detail_json);
      assert.strictEqual(detail.reason, reason);
    };
    // 沙箱轮不锁任务，锁来自沙箱本身；普通轮锁任务。
    const lockPolicy = SANDBOX ? null : 'local_only';
    const lockReason = SANDBOX ? 'SANDBOX' : 'TASK_LOCKED';

    if (!SANDBOX) {
      await test('OBS5L-0 正向对照：未加锁任务单选云端确实发出 HTTP', async () => {
        const id = newTask(null); bodies.length = 0; const base = blockedAudits(id);
        await svc.callExternalModel(id, '合成测试', { forceProviderId: cloudA.id, suppressFinalTransition: true });
        assert.ok(bodies.length >= 1, '夹具必须能走到 HTTP，否则零请求断言恒真');
        assert.strictEqual(blockedAudits(id) - base, 0, '未加锁不得出现拦截审计');
      });
    }

    await test(`OBS5L-1 ${lockReason}：显式单选云端零 HTTP 并留审计`, async () => {
      const id = newTask(lockPolicy); bodies.length = 0; const base = blockedAudits(id);
      const result = await svc.callExternalModel(id, '合成测试', { forceProviderId: cloudA.id, suppressFinalTransition: true });
      expectBlocked(result, id, lockReason, base);
    });

    await test(`OBS5L-2 ${lockReason}：不指定模型、无本地模型时退回默认云端也被拦`, async () => {
      const id = newTask(lockPolicy); bodies.length = 0; const base = blockedAudits(id);
      const result = await svc.callExternalModel(id, '合成测试', { suppressFinalTransition: true });
      expectBlocked(result, id, lockReason, base);
    });

    await test(`OBS5L-3 ${lockReason}：多模型并行分发含云端零 HTTP`, async () => {
      const id = newTask(lockPolicy); bodies.length = 0; const base = blockedAudits(id);
      // 并行分发的收尾要求任务已处于调用中（真实流程由入队推进）。
      db.prepare("UPDATE analysis_tasks SET task_status='calling_model' WHERE id=?").run(id);
      const multiBase = db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_target_id=? AND action_code='MULTI_MODEL_DISPATCH_STARTED'").get(id).n;
      const result = await svc.callMultiModel(id, '合成测试', [cloudA.id, 'obs5-cloud-b']);
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_target_id=? AND action_code='MULTI_MODEL_DISPATCH_STARTED'").get(id).n - multiBase, 1,
        '必须真的进入并行分发（不是被授权门提前挡掉）');
      assert.strictEqual(bodies.length, 0, '仅本地锁下并行分发不得发出任何 HTTP');
      assert.strictEqual(result.success, false);
      assert.strictEqual(blockedAudits(id) - base, 2, '每个云端模型各被拦一次；实际审计：' + db.prepare('SELECT action_code FROM audit_logs WHERE action_target_id=? ORDER BY id').all(id).map(r => r.action_code).join(',') + '；返回：' + result.error_message);
    });

    await test(`OBS5L-4 ${lockReason}：入队 IPC 选云端在改任务状态前拒绝`, async () => {
      const id = newTask(lockPolicy); bodies.length = 0; const base = blockedAudits(id);
      const before = db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(id).task_status;
      const handlers = new Map();
      patch(ipcMain, 'handle', (channel, handler) => handlers.set(channel, handler));
      const capGuard = require(dist('main', 'ipc-capability-guard'));
      patch(capGuard, 'consumeCapabilityOrErr', () => null);
      const ctx = {
        assertEntityAccess: () => ({ allowed: true }),
        currentUser: () => ({ id: 1, username: 'obs5', display_name: '合成测试', role: 'admin' }),
        requireAuth: () => undefined, requireAdmin: () => undefined, mainWindowId: null,
        sensitiveIpcLimiter: { tryRemoveTokens: () => true },
        assertSafeFilePath: () => undefined, assertPositiveInt: () => undefined,
      };
      require(dist('main', 'ipc', 'model')).registerModelHandlers(ctx);
      const r = await handlers.get('model:enqueue')({ sender: { id: 1 } }, id, '合成测试', 'token', [cloudA.id]);
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.errorCode, 'ROUTING_LOCAL_ONLY');
      assert.strictEqual(db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(id).task_status, before, '拒绝时任务状态不变');
      assert.strictEqual(bodies.length, 0);
    });
  } catch (e) { failed++; console.error(e && e.stack); }
  finally {
    for (const [o, k, v] of restore.reverse()) o[k] = v;
    try { require(dist('main', 'outbound-preview-approval')).setOutboundPreviewWindowProvider(null); } catch { /* 清理失败不影响结论 */ }
    if (database) database.closeDatabase();
    console.log('isolated_fixture=' + dir);
    console.log(JSON.stringify({ mode: SANDBOX ? 'sandbox' : 'normal', passed, failed }));
    app.exit(failed ? 1 : 0);
  }
});
