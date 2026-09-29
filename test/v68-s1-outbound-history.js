'use strict';

/**
 * V6.8 S1-2 · desensitization:outboundHistory（「开始分析」判断要不要先弹脱敏策略预览的依据）。
 *
 * 只回答一个问题：任务所在工艺此前是否有过「人工确认的完整外发」（审计 OUTBOUND_PREVIEW_CONFIRMED）。
 *   ① 同工艺的另一个任务确认过 → true；② 别的工艺确认过 → false（不串工艺）；③ 从没确认过 → false；
 *   ④ 工艺为空的任务 → false（不能凭空当作「同工艺」）；
 *   该挡的仍挡：⑤ 入参非法 → 拒绝；⑥ 无权访问该任务 → 拒绝（不泄露其他工艺的外发历史）。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s1-oh-'));
  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'oh.db'));
    const db = database.getDatabase();
    const addTask = (code, processCode) => Number(db.prepare(`INSERT INTO analysis_tasks (task_code, task_name, task_type, creator_name, target_summary, process_code)
      VALUES (?, ?, 'current_optimization', 'tester', 'x', ?)`).run(code, code, processCode).lastInsertRowid);
    const confirmedA = addTask('OH-A', 'proc_a');
    const sameProcessB = addTask('OH-B', 'proc_a');
    const otherProcess = addTask('OH-C', 'proc_c');
    const noProcess = addTask('OH-D', null);
    const audit = (taskId, action) => db.prepare(`INSERT INTO audit_logs (action_code, action_target_type, action_target_id, operator_name, detail_json)
      VALUES (?, 'analysis_task', ?, 'tester', '{}')`).run(action, taskId);
    audit(confirmedA, 'OUTBOUND_PREVIEW_CONFIRMED');
    audit(otherProcess, 'TASK_UPDATED'); // 别的审计事件不算确认
    audit(noProcess, 'OUTBOUND_PREVIEW_CONFIRMED'); // 工艺为空：不能当作任何工艺的确认历史

    const handlers = {};
    const originalHandle = ipcMain.handle;
    ipcMain.handle = (channel, fn) => { handlers[channel] = fn; };
    let denyAccess = false;
    try {
      const { registerAuditHandlers } = require(path.join(root, 'dist', 'main', 'ipc', 'audit'));
      registerAuditHandlers(new Proxy({
        currentUser: () => ({ username: 'u', display_name: 'u' }),
        requireAuth() {}, requireAdmin() {},
        assertEntityAccess() { if (denyAccess) throw new Error('无权访问该任务'); },
      }, { get: (t, k) => (k in t ? t[k] : () => undefined) }));
    } finally { ipcMain.handle = originalHandle; }
    const handler = handlers['desensitization:outboundHistory'];
    assert.strictEqual(typeof handler, 'function', '缺少 desensitization:outboundHistory 通道');
    const ask = (id) => handler({}, id);

    await test('① 同工艺的另一个任务确认过 → true', async () => {
      const r = await ask(sameProcessB);
      assert.deepStrictEqual([r.ok, r.data.confirmed_before], [true, true]);
    });
    await test('② 别的工艺只有别的审计事件 → false（不串工艺、不把无关事件当确认）', async () => {
      assert.strictEqual((await ask(otherProcess)).data.confirmed_before, false);
    });
    await test('③ 工艺没有任何确认记录 → false', async () => {
      const lone = addTask('OH-E', 'proc_e');
      assert.strictEqual((await ask(lone)).data.confirmed_before, false);
    });
    await test('④ 工艺为空的任务 → false（不能凭空当作同工艺）', async () => {
      assert.strictEqual((await ask(noProcess)).data.confirmed_before, false);
    });
    await test('⑤ 入参非法 → 拒绝', async () => {
      for (const bad of [0, -1, 1.5, '5', null, undefined]) {
        const r = await ask(bad);
        assert.strictEqual(r.ok, false, `应拒绝 ${String(bad)}`);
      }
    });
    await test('⑥ 无权访问该任务 → 拒绝，不泄露外发历史', async () => {
      denyAccess = true;
      try { assert.throws(() => ask(confirmedA), /无权访问/); }
      finally { denyAccess = false; }
    });
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(`[V68-S1-OUTBOUND-HISTORY] ${passed}/${passed + failed} 通过`);
  app.exit(failed ? 1 : 0);
}).catch((error) => { console.error(error); app.exit(1); });
