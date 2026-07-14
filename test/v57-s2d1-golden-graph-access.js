'use strict';

/* V5.7 S2-D1: golden batch isolation and task-balance entity authorization. */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function expectCode(fn, code) {
  let caught = null;
  try { await fn(); } catch (error) { caught = error; }
  assert(caught, `expected ${code}`);
  assert.strictEqual(caught.errorCode, code, `error code should be ${code}`);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2d1-'));
  let database;
  let context;
  let graphRagService;
  let originalValidate;
  const originalHandle = ipcMain.handle;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's2d1.db'));
    const db = database.getDatabase();
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('s2d1-owner', 'S2D1 Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('s2d1-other', 'S2D1 Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s2d1-admin', 'S2D1 Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, displayName, role = 'operator') => ({ id, username, display_name: displayName, role });

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, task_status, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', 'feedback_completed', ?, ?, 'S2-D1')`);
    const ownTask = Number(addTask.run('S2D1-T-OWN', 'owner-visible', 'S2D1 Owner', ownerId).lastInsertRowid);
    const ownPinTask = Number(addTask.run('S2D1-T-PIN', 'owner-pin', 'S2D1 Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S2D1-T-OTHER', 'other-secret', 'S2D1 Other', otherId).lastInsertRowid);

    const addGolden = db.prepare("INSERT INTO golden_batches (task_id, label, pinned_at, is_active) VALUES (?, ?, datetime('now'), 1)");
    const ownGolden = Number(addGolden.run(ownTask, 'owner-golden').lastInsertRowid);
    const otherGolden = Number(addGolden.run(otherTask, 'other-golden').lastInsertRowid);

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => {
      assert(!handlers.has(channel), `duplicate handler: ${channel}`);
      handlers.set(channel, handler);
    };

    context.setCurrentUser(actor(ownerId, 's2d1-owner', 'S2D1 Owner'));
    const ctx = context.createIpcContext();
    const accessCalls = [];
    const assertAccess = ctx.assertEntityAccess.bind(ctx);
    ctx.assertEntityAccess = (kind, id, action) => {
      accessCalls.push({ kind, id, action });
      return assertAccess(kind, id, action);
    };

    graphRagService = require(path.join(root, 'dist', 'services', 'graph-rag-service')).graphRagService;
    originalValidate = graphRagService.validateTaskBalance;
    const balanceCalls = [];
    graphRagService.validateTaskBalance = (taskId, options) => {
      balanceCalls.push({ taskId, writeFlags: options && options.writeFlags === true });
      return { taskId, writeFlags: options && options.writeFlags === true };
    };

    require(path.join(root, 'dist', 'main', 'ipc', 'golden-batch')).registerGoldenBatchHandlers(ctx);
    require(path.join(root, 'dist', 'main', 'ipc', 'graph')).registerGraphHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `unregistered handler: ${channel}`);
      return handler({}, ...args);
    };

    // Operator list is filtered in SQL and must not expose another task's metadata.
    const ownerList = await invoke('goldenBatch:list');
    assert.strictEqual(ownerList.ok, true);
    assert.deepStrictEqual(ownerList.data.map(row => row.task_id), [ownTask]);
    assert.strictEqual(ownerList.data.some(row => row.task_name === 'other-secret'), false);

    assert.strictEqual((await invoke('goldenBatch:isGolden', ownTask)).data, true);
    await expectCode(() => invoke('goldenBatch:isGolden', otherTask), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('goldenBatch:isGolden', 99999999), 'ENTITY_NOT_FOUND');

    const goldenCountBeforeDeniedPin = db.prepare('SELECT COUNT(*) AS n FROM golden_batches').get().n;
    await expectCode(() => invoke('goldenBatch:pin', otherTask, 'forbidden'), 'ENTITY_ACCESS_DENIED');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM golden_batches').get().n, goldenCountBeforeDeniedPin);
    assert.strictEqual(db.prepare('SELECT label FROM golden_batches WHERE task_id = ?').get(otherTask).label, 'other-golden');

    const pinResult = await invoke('goldenBatch:pin', ownPinTask, 'owner-created');
    assert.strictEqual(pinResult.ok, true);
    assert.strictEqual(db.prepare('SELECT is_active FROM golden_batches WHERE task_id = ?').get(ownPinTask).is_active, 1);

    await expectCode(() => invoke('goldenBatch:unpin', otherGolden), 'ENTITY_ACCESS_DENIED');
    assert.strictEqual(db.prepare('SELECT is_active FROM golden_batches WHERE id = ?').get(otherGolden).is_active, 1);
    await expectCode(() => invoke('goldenBatch:unpin', 99999999), 'ENTITY_NOT_FOUND');
    assert.strictEqual((await invoke('goldenBatch:unpin', ownGolden)).ok, true);
    assert.strictEqual(db.prepare('SELECT is_active FROM golden_batches WHERE id = ?').get(ownGolden).is_active, 0);

    // false/omitted is a read permission; true is a write permission.
    assert.strictEqual((await invoke('graph:validateTaskBalance', ownTask, false)).data.writeFlags, false);
    assert.strictEqual((await invoke('graph:validateTaskBalance', ownTask, true)).data.writeFlags, true);
    assert(accessCalls.some(call => call.kind === 'task' && call.id === ownTask && call.action === 'read'));
    assert(accessCalls.some(call => call.kind === 'task' && call.id === ownTask && call.action === 'write'));
    assert.deepStrictEqual(balanceCalls, [
      { taskId: ownTask, writeFlags: false },
      { taskId: ownTask, writeFlags: true },
    ]);

    const callsBeforeGraphRefusal = balanceCalls.length;
    await expectCode(() => invoke('graph:validateTaskBalance', otherTask, false), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('graph:validateTaskBalance', otherTask, true), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('graph:validateTaskBalance', 99999999, false), 'ENTITY_NOT_FOUND');
    await expectCode(() => invoke('graph:validateTaskBalance', 99999999, true), 'ENTITY_NOT_FOUND');
    assert.strictEqual(balanceCalls.length, callsBeforeGraphRefusal, 'refused graph calls must not enter the service');

    // Admin keeps full visibility and cross-owner read/write access.
    context.setCurrentUser(actor(adminId, 's2d1-admin', 'S2D1 Admin', 'admin'));
    const adminList = await invoke('goldenBatch:list');
    assert.strictEqual(adminList.ok, true);
    assert(adminList.data.some(row => row.task_id === otherTask && row.task_name === 'other-secret'));
    assert.strictEqual((await invoke('goldenBatch:isGolden', otherTask)).data, true);
    assert.strictEqual((await invoke('graph:validateTaskBalance', otherTask, false)).ok, true);
    assert.strictEqual((await invoke('graph:validateTaskBalance', otherTask, true)).ok, true);
    assert.strictEqual((await invoke('goldenBatch:unpin', otherGolden)).ok, true);
    assert.strictEqual(db.prepare('SELECT is_active FROM golden_batches WHERE id = ?').get(otherGolden).is_active, 0);

    console.log('V5.7 S2-D1 golden/graph access regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try { if (graphRagService && originalValidate) graphRagService.validateTaskBalance = originalValidate; } catch (_) {}
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
