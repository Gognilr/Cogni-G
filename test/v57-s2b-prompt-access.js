'use strict';

/* V5.7 S2-B：prompt/context IPC 必须在模板读取、渲染和六层包构建前完成任务授权。 */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function expectCode(fn, code) {
  let caught = null;
  try { await fn(); } catch (error) { caught = error; }
  assert(caught, `应抛出 ${code}`);
  assert.strictEqual(caught.errorCode, code, `错误码应为 ${code}`);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2b-prompt-'));
  let database;
  let context;
  const originalHandle = ipcMain.handle;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's2b-prompt.db'));
    const db = database.getDatabase();
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('s2b-owner', 'S2B Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('s2b-other', 'S2B Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s2b-admin', 'S2B Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, displayName, role = 'operator') => ({ id, username, display_name: displayName, role });

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S2-B prompt')`);
    const ownTask = Number(addTask.run('S2B-T-OWN', 'own', 'S2B Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S2B-T-OTHER', 'other', 'S2B Other', otherId).lastInsertRowid);

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => {
      assert(!handlers.has(channel), `handler 重复：${channel}`);
      handlers.set(channel, handler);
    };

    context.setCurrentUser(actor(ownerId, 's2b-owner', 'S2B Owner'));
    const ctx = context.createIpcContext();
    const { promptManagementService } = require(path.join(root, 'dist', 'services', 'prompt-management-service'));
    const calls = { usage: 0, render: 0, context: 0 };
    promptManagementService.getUsageByTask = taskId => { calls.usage++; return [{ task_id: taskId }]; };
    promptManagementService.renderTemplate = (_code, _version, taskId, modelType) => { calls.render++; return { task_id: taskId, model_type: modelType }; };
    promptManagementService.buildContext = taskId => { calls.context++; return { task_id: taskId, layers: 6 }; };

    const promptModule = require(path.join(root, 'dist', 'main', 'ipc', 'prompt'));
    promptModule.registerPromptHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler：${channel}`);
      return handler({}, ...args);
    };

    // owner 正例。
    assert.strictEqual((await invoke('prompt:getUsageByTask', ownTask))[0].task_id, ownTask);
    assert.strictEqual((await invoke('prompt:renderTemplate', 'S2B-TPL', '1.0', ownTask, 'local')).task_id, ownTask);
    assert.strictEqual((await invoke('context:build', ownTask)).layers, 6);
    assert.deepStrictEqual(calls, { usage: 1, render: 1, context: 1 });

    // 他人任务与不存在任务均须在任何模板/任务详情/六层包业务调用前拒绝。
    const beforeRefusal = { ...calls };
    await expectCode(() => invoke('prompt:getUsageByTask', otherTask), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('prompt:renderTemplate', 'S2B-TPL', '1.0', otherTask, 'cloud'), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('context:build', otherTask), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('prompt:getUsageByTask', 99999999), 'ENTITY_NOT_FOUND');
    await expectCode(() => invoke('prompt:renderTemplate', 'S2B-TPL', '1.0', 99999999), 'ENTITY_NOT_FOUND');
    await expectCode(() => invoke('context:build', 99999999), 'ENTITY_NOT_FOUND');
    assert.deepStrictEqual(calls, beforeRefusal, '拒绝路径不得读取模板、渲染任务提示词或构建六层包');

    // admin 跨任务正例。
    context.setCurrentUser(actor(adminId, 's2b-admin', 'S2B Admin', 'admin'));
    assert.strictEqual((await invoke('prompt:getUsageByTask', otherTask))[0].task_id, otherTask);
    assert.strictEqual((await invoke('prompt:renderTemplate', 'S2B-TPL', '1.0', otherTask, 'local')).task_id, otherTask);
    assert.strictEqual((await invoke('context:build', otherTask)).task_id, otherTask);
    assert.deepStrictEqual(calls, { usage: 2, render: 2, context: 2 });

    console.log('V5.7 S2-B prompt/context access regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
