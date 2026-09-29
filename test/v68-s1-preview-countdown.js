'use strict';

/**
 * V6.8 S1-4 · C2 完整外发预览：倒计时与「延长 10 分钟」（⚠ 安全）。
 *
 * 此前确认窗口固定 10 分钟且界面没有任何提示，操作员核对长请求时会被静默取消。改为：请求带到期时间，
 * 界面显示倒计时，剩 2 分钟变色并出现「延长 10 分钟」，每次 +10 分钟、创建起累计不超过 60 分钟。
 * 安全语义不变：超时仍是「未确认、零发送」；延长不等于批准（批准仍须逐请求点按钮并带指纹）。本门锁定：
 *   ① 请求携带 expires_at（+10 分钟）与 max_expires_at（+60 分钟）；
 *   ② 延长后旧定时器被清除、不会在原时刻触发，新到期 = 旧到期 + 10 分钟；
 *   ③ 累计到 60 分钟后拒绝再延长，到期时间不变；
 *   ④ 超时（含延长后的最终到期）→ 解析为 null（零发送），审批条目移除；
 *   该挡的仍挡：
 *   ⑤ 延长不批准：延长后条目仍待确认，只有带指纹的 resolve 才能通过；任务号不符 / 已结束的预览不能延长；
 *   ⑥ 非主窗口来源调用延长 IPC → 拒绝（并写审计），不会延长；
 *   ⑦ 界面倒计时：剩 ≤2 分钟变色并允许延长，超出上限不再出现延长；到期视为超时；渲染层接线源码锁定。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

const MIN = 60 * 1000;

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s1-pc-'));
  app.setPath('userData', dir);
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(path.join(dir, 'pc.db'));
  const approval = require(path.join(root, 'dist', 'main', 'outbound-preview-approval'));

  // ── 可控时钟：桩掉 setTimeout / clearTimeout / Date.now ──
  const realSetTimeout = global.setTimeout;
  const realClearTimeout = global.clearTimeout;
  const realNow = Date.now;
  let now = Date.parse('2026-09-29T10:00:00.000Z');
  let seq = 0;
  const timers = new Map();
  const cleared = [];
  function installClock() {
    Date.now = () => now;
    global.setTimeout = (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; };
    global.clearTimeout = (id) => { cleared.push(id); timers.delete(id); };
  }
  function restoreClock() { Date.now = realNow; global.setTimeout = realSetTimeout; global.clearTimeout = realClearTimeout; }
  function advance(ms) {
    now += ms;
    for (const [id, t] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at <= now) { timers.delete(id); t.fn(); }
    }
  }

  const sent = [];
  const fakeWindow = {
    isDestroyed: () => false, isMinimized: () => false, show() {}, focus() {},
    webContents: { isDestroyed: () => false, send: (channel, request) => sent.push({ channel, request }) },
  };
  approval.setOutboundPreviewWindowProvider(() => fakeWindow);
  const input = (taskId) => ({
    task_id: taskId, call_stage: 'final_solution', request_id: 'r-' + taskId, policy_version: 'p', content_sha256: 'a'.repeat(64),
    request_sha256: 'semantic-sha256:v1:outbound.request:' + 'b'.repeat(64), destination_url: 'https://m.example/v1', header_summary: [],
    local_context_json: '{}', outbound_body: '{}', identity_mappings: [], field_mappings: [], new_identity_mapping_indexes: [],
    new_field_mapping_indexes: [], binding_reason: 'initial', previously_confirmed: false, can_send: true, coverage_issues: [],
  });
  function open(taskId) {
    sent.length = 0;
    const promise = approval.requestOutboundPreviewApproval(input(taskId));
    const request = sent.find((s) => s.channel === 'model:outboundPreviewRequired').request;
    const outcome = { value: undefined, settled: false };
    promise.then((v) => { outcome.value = v; outcome.settled = true; });
    return { request, outcome, id: request.preview_id };
  }

  installClock();
  try {
    await test('① 请求携带到期时间：expires_at = 创建 +10 分钟，max_expires_at = 创建 +60 分钟', async () => {
      const p = open(7001);
      assert.strictEqual(Date.parse(p.request.expires_at) - Date.parse(p.request.created_at), 10 * MIN);
      assert.strictEqual(Date.parse(p.request.max_expires_at) - Date.parse(p.request.created_at), 60 * MIN);
      assert.strictEqual(timers.size, 1);
      approval.resolveOutboundPreviewApproval(p.id, 7001, null);
    });

    await test('② 延长：新到期 = 旧到期 + 10 分钟；旧定时器被清除，原时刻不再触发', async () => {
      const p = open(7002);
      const [oldId] = [...timers.keys()];
      advance(8 * MIN);
      const r = approval.extendOutboundPreviewApproval(p.id, 7002);
      assert.strictEqual(r.ok, true);
      assert.strictEqual(Date.parse(r.expires_at) - Date.parse(p.request.created_at), 20 * MIN);
      assert.ok(cleared.includes(oldId), '旧定时器必须被清除');
      advance(3 * MIN); // 越过原到期时刻（+10 分钟）
      await Promise.resolve();
      assert.strictEqual(p.outcome.settled, false, '延长后不得在原到期时刻自动取消');
      approval.resolveOutboundPreviewApproval(p.id, 7002, null);
    });

    await test('③ 累计到 60 分钟后拒绝再延长，到期时间不变', async () => {
      const p = open(7003);
      for (let i = 0; i < 5; i++) assert.strictEqual(approval.extendOutboundPreviewApproval(p.id, 7003).ok, true, `第 ${i + 1} 次延长应成功`);
      const before = [...timers.values()].map((t) => t.at);
      const r = approval.extendOutboundPreviewApproval(p.id, 7003);
      assert.deepStrictEqual({ ok: r.ok, reason: r.reason }, { ok: false, reason: 'MAX_REACHED' });
      assert.strictEqual(Date.parse(r.expires_at) - Date.parse(p.request.created_at), 60 * MIN);
      assert.deepStrictEqual([...timers.values()].map((t) => t.at), before, '拒绝延长不得改动定时器');
      approval.resolveOutboundPreviewApproval(p.id, 7003, null);
    });

    await test('④ 超时（含延长后的最终到期）→ 解析为 null（零发送），条目移除', async () => {
      const a = open(7004);
      advance(10 * MIN + 1);
      await Promise.resolve();
      assert.deepStrictEqual([a.outcome.settled, a.outcome.value], [true, null]);
      assert.strictEqual(approval.pendingOutboundPreviewTask(a.id), null);
      const b = open(7005);
      approval.extendOutboundPreviewApproval(b.id, 7005);
      advance(19 * MIN);
      await Promise.resolve();
      assert.strictEqual(b.outcome.settled, false, '延长期内不应超时');
      advance(2 * MIN);
      await Promise.resolve();
      assert.deepStrictEqual([b.outcome.settled, b.outcome.value], [true, null], '延长后的最终到期仍按未确认处理');
    });

    await test('⑤ 该挡的仍挡：延长不批准；任务号不符/已结束的预览不能延长；批准仍须带指纹', async () => {
      const p = open(7006);
      assert.strictEqual(approval.extendOutboundPreviewApproval(p.id, 9999).reason, 'NOT_FOUND', '任务号不符不得延长');
      approval.extendOutboundPreviewApproval(p.id, 7006);
      await Promise.resolve();
      assert.strictEqual(p.outcome.settled, false, '延长本身不得放行');
      assert.strictEqual(approval.pendingOutboundPreviewTask(p.id), 7006);
      const hash = p.request.request_sha256;
      assert.strictEqual(approval.resolveOutboundPreviewApproval(p.id, 7006, hash), true);
      await Promise.resolve();
      assert.strictEqual(p.outcome.value, hash, '批准仍走带指纹的 resolve');
      assert.strictEqual(approval.extendOutboundPreviewApproval(p.id, 7006).reason, 'NOT_FOUND', '已结束的预览不能再延长');
    });
  } finally { restoreClock(); }

  await test('⑥ 非主窗口来源调用延长 IPC → 拒绝，且不延长', async () => {
    const handlers = {};
    const originalHandle = ipcMain.handle;
    ipcMain.handle = (channel, fn) => { handlers[channel] = fn; };
    const state = { extended: 0, audits: 0 };
    try {
      const { registerModelHandlers } = require(path.join(root, 'dist', 'main', 'ipc', 'model'));
      const ctx = new Proxy({
        mainWindowId: 100, getMainWindow: () => fakeWindow,
        currentUser: () => ({ username: 'u', display_name: 'u' }),
        requireAuth() {}, assertEntityAccess() {},
      }, { get: (t, k) => (k in t ? t[k] : () => undefined) });
      registerModelHandlers(ctx);
    } finally { ipcMain.handle = originalHandle; }
    const handler = handlers['model:extendOutboundPreview'];
    assert.strictEqual(typeof handler, 'function', '缺少 model:extendOutboundPreview 通道');
    installClock();
    try {
      const p = open(7007);
      const expiresBefore = [...timers.values()].map((t) => t.at);
      const denied = await handler({ sender: { id: 999 } }, p.id);
      assert.strictEqual(denied.ok, false);
      assert.strictEqual(denied.errorCode, 'IPC_UNAUTHORIZED_SENDER');
      const audit = database.getDatabase().prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE action_code='IPC_UNAUTHORIZED_SENDER' AND detail_json LIKE '%extendOutboundPreview%'").get();
      assert.strictEqual(audit.c, 1, '非主窗口来源应留审计');
      assert.deepStrictEqual([...timers.values()].map((t) => t.at), expiresBefore, '非主窗口调用不得改动到期时间');
      const allowed = await handler({ sender: { id: 100 } }, p.id);
      assert.strictEqual(allowed.ok, true);
      assert.strictEqual(allowed.data.ok, true, '主窗口调用应能延长');
      const missing = await handler({ sender: { id: 100 } }, 'no-such-preview');
      assert.deepStrictEqual(missing.data && { ok: missing.data.ok, reason: missing.data.reason }, { ok: false, reason: 'NOT_FOUND' });
      approval.resolveOutboundPreviewApproval(p.id, 7007, null);
    } finally { restoreClock(); }
    void state;
  });

  await test('⑦ 界面倒计时：剩 ≤2 分钟变色可延长；超出上限不再出现延长；到期视为超时；接线源码锁定', async () => {
    const env = loadRenderer(['src/renderer/pages/page-task-center.js'], { window: { api: {} } });
    const count = env.window.outboundPreviewCountdown;
    const base = 1_000_000_000_000;
    const exp = base + 10 * MIN;
    const max = base + 60 * MIN;
    let s = count(exp, base, max);
    assert.deepStrictEqual([s.text, s.warn, s.expired, s.canExtend], ['10:00', false, false, true]);
    s = count(exp, exp - 90 * 1000, max);
    assert.deepStrictEqual([s.text, s.warn, s.canExtend], ['01:30', true, true], '剩 1 分 30 秒：变色且可延长');
    s = count(max, max - 60 * 1000, max);
    assert.deepStrictEqual([s.warn, s.canExtend], [true, false], '已到 60 分钟上限：变色但不再可延长');
    assert.strictEqual(count(exp, exp + 1, max).expired, true, '过了到期时间视为超时');
    const ui = fs.readFileSync(path.join(root, 'src/renderer/pages/page-task-center.js'), 'utf8');
    const preload = fs.readFileSync(path.join(root, 'src/main/preload.ts'), 'utf8');
    assert.ok(/window\.api\.model\.extendOutboundPreview\(requestId\)/.test(ui) && /data-outbound-preview-countdown/.test(ui), '弹窗必须接线倒计时与延长');
    assert.ok(/expirePreview/.test(ui) && /resolveOutboundPreview\(requestId, null\)/.test(ui), '到期时界面必须按「未确认」收起');
    assert.ok(/extendOutboundPreview:[\s\S]{0,140}model:extendOutboundPreview/.test(preload), 'preload 必须暴露延长通道');
  });

  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  console.log(`[V68-S1-PREVIEW-COUNTDOWN] ${passed}/${passed + failed} 通过`);
  app.exit(failed ? 1 : 0);
}).catch((error) => { console.error(error); app.exit(1); });
