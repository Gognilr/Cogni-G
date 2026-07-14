'use strict';

/* V5.7 S2-D2: training case/session ownership and fail-closed case resolution. */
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-training-'));
  let database;
  let context;
  let sandboxMode;
  let originalSandboxActive;
  let trainingService;
  const originals = {};
  const originalHandle = ipcMain.handle;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'training.db'));
    const db = database.getDatabase();
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));

    sandboxMode = require(path.join(root, 'dist', 'main', 'sandbox-mode'));
    originalSandboxActive = sandboxMode.isSandboxActive;
    sandboxMode.isSandboxActive = () => true;

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('training-owner', 'Training Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('training-other', 'Training Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('training-admin', 'Training Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, displayName, role = 'operator') => ({ id, username, display_name: displayName, role });

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'training access')`);
    const ownTask = Number(addTask.run('TR-T-OWN', 'owner-task', 'Training Owner', ownerId).lastInsertRowid);
    const ownTask2 = Number(addTask.run('TR-T-OWN2', 'owner-task-2', 'Training Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('TR-T-OTHER', 'other-task', 'Training Other', otherId).lastInsertRowid);

    const addCase = db.prepare(`INSERT INTO case_reviews
      (linked_task_id, case_code, case_name, case_type, result_summary)
      VALUES (?, ?, ?, 'optimization', 'fixture')`);
    const ownCase = Number(addCase.run(ownTask, 'CASE-OWNER', 'owner case').lastInsertRowid);
    const ownCase2 = Number(addCase.run(ownTask2, '123ABC', 'numeric-prefix case code').lastInsertRowid);
    const otherCase = Number(addCase.run(otherTask, 'CASE-OTHER', 'other case').lastInsertRowid);

    const addSession = db.prepare(`INSERT INTO training_sessions
      (trainee, case_ref, scenario_json, actions_json, score_json, report_json)
      VALUES (?, ?, ?, '[]', NULL, NULL)`);
    const scenario = taskId => JSON.stringify({
      task_id: taskId, task_code: `T-${taskId}`, task_name: `Task ${taskId}`,
      task_type: 'process_optimization', process_code: null, target_summary: null, adjustable_fields: [],
    });
    const ownSession = Number(addSession.run('owner', 'CASE-OWNER', scenario(ownTask)).lastInsertRowid);
    const otherSession = Number(addSession.run('other', 'CASE-OTHER', scenario(otherTask)).lastInsertRowid);
    const orphanSession = Number(addSession.run('orphan', 'ORPHAN', null).lastInsertRowid);
    const malformedSession = Number(addSession.run('malformed', 'MALFORMED', '{bad-json').lastInsertRowid);
    const danglingSession = Number(addSession.run('dangling', 'DANGLING', scenario(99999991)).lastInsertRowid);

    trainingService = require(path.join(root, 'dist', 'services', 'training-service')).trainingService;
    originals.startSession = trainingService.startSession;
    originals.applyAction = trainingService.applyAction;
    originals.finishSession = trainingService.finishSession;
    originals.listSessions = trainingService.listSessions;
    const calls = { start: 0, action: 0, finish: 0, list: 0 };
    trainingService.startSession = params => {
      calls.start++;
      return originals.startSession.call(trainingService, params);
    };
    trainingService.applyAction = async sessionId => {
      calls.action++;
      db.prepare("UPDATE training_sessions SET actions_json='[\"called\"]' WHERE id=?").run(sessionId);
      return { sessionId, result: {}, action: {} };
    };
    trainingService.finishSession = sessionId => {
      calls.finish++;
      db.prepare("UPDATE training_sessions SET report_json='{\"called\":true}' WHERE id=?").run(sessionId);
      return { sessionId, score: {}, report: {} };
    };
    trainingService.listSessions = limit => {
      calls.list++;
      return originals.listSessions.call(trainingService, limit);
    };

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => {
      assert(!handlers.has(channel), `duplicate handler: ${channel}`);
      handlers.set(channel, handler);
    };
    context.setCurrentUser(actor(ownerId, 'training-owner', 'Training Owner'));
    const ctx = context.createIpcContext();
    require(path.join(root, 'dist', 'main', 'ipc', 'training')).registerTrainingHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `unregistered handler: ${channel}`);
      return handler({}, ...args);
    };

    // Direct task and caseRef paths all resolve server-side before entering the service.
    assert.strictEqual((await invoke('training:start', { taskId: ownTask, trainee: 'direct' })).ok, true);
    assert.strictEqual((await invoke('training:start', { caseRef: 'CASE-OWNER', trainee: 'code' })).ok, true);
    assert.strictEqual((await invoke('training:start', { caseRef: `case:${ownCase}`, trainee: 'case-prefix' })).ok, true);
    assert.strictEqual((await invoke('training:start', { caseRef: String(ownCase), trainee: 'numeric-id' })).ok, true);
    assert.strictEqual((await invoke('training:start', { caseRef: '123ABC', trainee: 'numeric-prefix-code' })).data.scenario.task_id, ownTask2);
    assert.strictEqual((await invoke('training:start', { taskId: ownTask, caseRef: 'CASE-OWNER', trainee: 'consistent' })).ok, true);
    assert.strictEqual(calls.start, 6);

    let before = { ...calls };
    await expectCode(() => invoke('training:start', { taskId: otherTask }), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('training:start', { caseRef: 'CASE-OTHER' }), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('training:start', { taskId: ownTask, caseRef: 'CASE-OTHER' }), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('training:start', { taskId: 99999999 }), 'ENTITY_NOT_FOUND');
    assert.deepStrictEqual(calls, before, 'refused task/case starts must not enter training service');

    for (const badRef of [`case:${ownCase}junk`, '99999999', 'NO-SUCH-CASE']) {
      const result = await invoke('training:start', { caseRef: badRef });
      assert.strictEqual(result.ok, false);
      assert.strictEqual(result.errorCode, 'CASE_TASK_UNRESOLVED');
    }
    const mismatch = await invoke('training:start', { taskId: ownTask, caseRef: '123ABC' });
    assert.strictEqual(mismatch.ok, false);
    assert.strictEqual(mismatch.errorCode, 'CASE_TASK_MISMATCH');
    assert.deepStrictEqual(calls, before);

    assert.strictEqual((await invoke('training:action', ownSession, { x: 1 })).ok, true);
    assert.strictEqual((await invoke('training:finish', ownSession)).ok, true);
    assert.strictEqual(db.prepare('SELECT actions_json FROM training_sessions WHERE id=?').get(ownSession).actions_json, '["called"]');
    assert.strictEqual(db.prepare('SELECT report_json FROM training_sessions WHERE id=?').get(ownSession).report_json, '{"called":true}');

    before = { ...calls };
    const otherActionsBefore = db.prepare('SELECT actions_json FROM training_sessions WHERE id=?').get(otherSession).actions_json;
    const otherReportBefore = db.prepare('SELECT report_json FROM training_sessions WHERE id=?').get(otherSession).report_json;
    await expectCode(() => invoke('training:action', otherSession, { x: 1 }), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('training:finish', otherSession), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('training:action', orphanSession, { x: 1 }), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('training:finish', malformedSession), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('training:action', danglingSession, { x: 1 }), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('training:action', 99999999, { x: 1 }), 'ENTITY_NOT_FOUND');
    await expectCode(() => invoke('training:finish', 99999999), 'ENTITY_NOT_FOUND');
    assert.deepStrictEqual(calls, before, 'refused sessions must not enter action/finish services');
    assert.strictEqual(db.prepare('SELECT actions_json FROM training_sessions WHERE id=?').get(otherSession).actions_json, otherActionsBefore);
    assert.strictEqual(db.prepare('SELECT report_json FROM training_sessions WHERE id=?').get(otherSession).report_json, otherReportBefore);

    const ownerList = await invoke('training:listSessions', 100);
    assert.strictEqual(ownerList.ok, true);
    assert(ownerList.data.some(row => row.id === ownSession));
    assert(ownerList.data.every(row => row.scenario && [ownTask, ownTask2].includes(row.scenario.task_id)));
    assert.strictEqual(ownerList.data.some(row => [otherSession, orphanSession, malformedSession, danglingSession].includes(row.id)), false);
    assert.strictEqual(calls.list, 0, 'operator list must use owner-filtered SQL, not global service list');

    // Admin keeps all-session visibility and cross-owner execution, including inspection of orphan rows.
    context.setCurrentUser(actor(adminId, 'training-admin', 'Training Admin', 'admin'));
    const adminList = await invoke('training:listSessions', 100);
    assert.strictEqual(adminList.ok, true);
    for (const id of [ownSession, otherSession, orphanSession, malformedSession, danglingSession]) {
      assert(adminList.data.some(row => row.id === id), `admin list should contain session ${id}`);
    }
    assert.strictEqual(calls.list, 1);
    assert.strictEqual((await invoke('training:action', otherSession, { x: 1 })).ok, true);
    assert.strictEqual((await invoke('training:finish', otherSession)).ok, true);
    assert.strictEqual((await invoke('training:action', orphanSession, { x: 1 })).ok, true);
    assert.strictEqual((await invoke('training:start', { caseRef: `case:${otherCase}`, trainee: 'admin' })).ok, true);

    console.log('V5.7 S2-D2 training access regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try { if (sandboxMode && originalSandboxActive) sandboxMode.isSandboxActive = originalSandboxActive; } catch (_) {}
    try {
      if (trainingService) {
        for (const [name, fn] of Object.entries(originals)) trainingService[name] = fn;
      }
    } catch (_) {}
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
