'use strict';

/* V5.7 S2-D2: process events and lineage task ownership isolation. */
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2d2-'));
  let database;
  let context;
  let capabilityManager;
  let originalVerify;
  let eventRepository;
  let originalEventList;
  let lineageService;
  let originalLineageList;
  const originalHandle = ipcMain.handle;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's2d2.db'));
    const db = database.getDatabase();
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('s2d2-owner', 'S2D2 Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('s2d2-other', 'S2D2 Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s2d2-admin', 'S2D2 Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, displayName, role = 'operator') => ({ id, username, display_name: displayName, role });

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S2-D2')`);
    const ownTask = Number(addTask.run('S2D2-T-OWN', 'owner-task', 'S2D2 Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S2D2-T-OTHER', 'other-task', 'S2D2 Other', otherId).lastInsertRowid);

    eventRepository = require(path.join(root, 'dist', 'repositories', 'event-repository')).eventRepository;
    const makeEvent = (taskId, description) => eventRepository.create({
      task_id: taskId,
      event_type: 'other',
      severity: 'info',
      started_at: '2026-07-14T01:00:00.000Z',
      ended_at: null,
      affected_node_ids_json: null,
      description,
      source: 'manual',
      created_by: 'fixture',
    });
    const ownEvent = makeEvent(ownTask, 'owner-event');
    const otherEvent = makeEvent(otherTask, 'other-event');
    const systemEvent = makeEvent(null, 'system-event');
    const systemMutableEvent = makeEvent(null, 'system-mutable');

    lineageService = require(path.join(root, 'dist', 'services', 'batch-lineage-event-service')).batchLineageEventService;
    const makeLineage = taskId => lineageService.append({
      event_type: 'material',
      task_id: taskId,
      occurred_at: '2026-07-14T02:00:00.000Z',
      payload: { batch: taskId == null ? 'SYSTEM' : `TASK-${taskId}` },
    }, { userId: ownerId, name: 'fixture' });
    makeLineage(ownTask);
    makeLineage(otherTask);
    makeLineage(null);

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => {
      assert(!handlers.has(channel), `duplicate handler: ${channel}`);
      handlers.set(channel, handler);
    };

    const tokenCalls = [];
    capabilityManager = require(path.join(root, 'dist', 'main', 'ipc-capabilities')).capabilityManager;
    originalVerify = capabilityManager.verify;
    capabilityManager.verify = (token, op) => { tokenCalls.push({ token, op }); return true; };

    let eventListCalls = 0;
    originalEventList = eventRepository.list;
    eventRepository.list = params => { eventListCalls++; return originalEventList.call(eventRepository, params); };
    let lineageListCalls = 0;
    originalLineageList = lineageService.list;
    lineageService.list = taskId => { lineageListCalls++; return originalLineageList.call(lineageService, taskId); };

    context.setCurrentUser(actor(ownerId, 's2d2-owner', 'S2D2 Owner'));
    const ctx = context.createIpcContext();
    require(path.join(root, 'dist', 'main', 'ipc', 'events')).registerEventHandlers(ctx);
    require(path.join(root, 'dist', 'main', 'ipc', 'trace')).registerTraceHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `unregistered handler: ${channel}`);
      return handler({}, ...args);
    };

    const ownEvents = await invoke('event:list', { taskId: ownTask });
    assert.strictEqual(ownEvents.ok, true);
    assert.deepStrictEqual(ownEvents.data.map(row => row.event_id), [ownEvent.event_id]);
    const ownAndSystem = await invoke('event:list', { taskId: ownTask, includeDeviceLevel: true });
    assert(ownAndSystem.data.some(row => row.event_id === ownEvent.event_id));
    assert(ownAndSystem.data.some(row => row.event_id === systemEvent.event_id));
    assert.strictEqual(ownAndSystem.data.some(row => row.event_id === otherEvent.event_id), false);
    for (const noTaskParams of [{}, { taskId: null }]) {
      const deviceOnly = await invoke('event:list', noTaskParams);
      assert(deviceOnly.data.length >= 2);
      assert(deviceOnly.data.every(row => row.task_id === null), 'operator no-task event list must be device-only');
    }

    const eventListBeforeRefusal = eventListCalls;
    await expectCode(() => invoke('event:list', { taskId: otherTask }), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('event:list', { taskId: 99999999 }), 'ENTITY_NOT_FOUND');
    assert.strictEqual(eventListCalls, eventListBeforeRefusal, 'refused event list must not call repository');

    const processCountBefore = db.prepare('SELECT COUNT(*) AS n FROM process_events').get().n;
    const tokensBeforeCreateRefusal = tokenCalls.length;
    await expectCode(() => invoke('event:create', {
      task_id: otherTask, event_type: 'other', started_at: '2026-07-14T03:00:00.000Z', description: 'forbidden',
    }, 'valid'), 'ENTITY_ACCESS_DENIED');
    assert.strictEqual(tokenCalls.length, tokensBeforeCreateRefusal, 'entity refusal must precede token verification');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM process_events').get().n, processCountBefore);
    assert.strictEqual((await invoke('event:create', {
      task_id: ownTask, event_type: 'other', started_at: '2026-07-14T03:01:00.000Z', description: 'owner-created',
    }, 'valid')).ok, true);
    assert.strictEqual((await invoke('event:create', {
      task_id: null, event_type: 'other', started_at: '2026-07-14T03:02:00.000Z', description: 'system-created',
    }, 'valid')).ok, true);

    const tokensBeforeMutationRefusal = tokenCalls.length;
    await expectCode(() => invoke('event:update', otherEvent.event_id, { description: 'forbidden-update' }, 'valid'), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('event:delete', otherEvent.event_id, 'valid'), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('event:update', 99999999, { description: 'missing' }, 'valid'), 'ENTITY_NOT_FOUND');
    await expectCode(() => invoke('event:delete', 99999999, 'valid'), 'ENTITY_NOT_FOUND');
    assert.strictEqual(tokenCalls.length, tokensBeforeMutationRefusal);
    assert.strictEqual(db.prepare('SELECT description FROM process_events WHERE event_id=?').get(otherEvent.event_id).description, 'other-event');
    assert(db.prepare('SELECT 1 FROM process_events WHERE event_id=?').get(otherEvent.event_id));
    assert.strictEqual((await invoke('event:update', systemMutableEvent.event_id, { description: 'system-updated' }, 'valid')).ok, true);
    assert.strictEqual((await invoke('event:delete', systemMutableEvent.event_id, 'valid')).ok, true);
    assert.strictEqual(db.prepare('SELECT 1 FROM process_events WHERE event_id=?').get(systemMutableEvent.event_id), undefined);

    const ownLineage = await invoke('trace:listEvents', ownTask);
    assert.strictEqual(ownLineage.ok, true);
    assert(ownLineage.data.every(row => row.task_id === ownTask));
    const systemLineage = await invoke('trace:listEvents');
    assert(systemLineage.data.length >= 1);
    assert(systemLineage.data.every(row => row.task_id === null), 'operator no-task lineage list must be system-only');
    const lineageListBeforeRefusal = lineageListCalls;
    await expectCode(() => invoke('trace:listEvents', otherTask), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('trace:listEvents', 99999999), 'ENTITY_NOT_FOUND');
    assert.strictEqual(lineageListCalls, lineageListBeforeRefusal);

    const edgeCountBefore = db.prepare('SELECT COUNT(*) AS n FROM batch_genealogy').get().n;
    const lineageCountBefore = db.prepare('SELECT COUNT(*) AS n FROM batch_lineage_events').get().n;
    const tokensBeforeTraceRefusal = tokenCalls.length;
    await expectCode(() => invoke('trace:addEdge', {
      parent_kind: 'material', parent_code: 'DENIED-M', child_kind: 'production', child_code: 'DENIED-P', task_id: otherTask,
    }, 'valid'), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('trace:appendEvent', {
      event_type: 'material', task_id: otherTask, payload: { batch: 'DENIED' },
    }, 'valid'), 'ENTITY_ACCESS_DENIED');
    assert.strictEqual(tokenCalls.length, tokensBeforeTraceRefusal);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM batch_genealogy').get().n, edgeCountBefore);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM batch_lineage_events').get().n, lineageCountBefore);

    assert.strictEqual((await invoke('trace:addEdge', {
      parent_kind: 'material', parent_code: 'OWN-M', child_kind: 'production', child_code: 'OWN-P', task_id: ownTask,
    }, 'valid')).ok, true);
    assert.strictEqual((await invoke('trace:addEdge', {
      parent_kind: 'material', parent_code: 'SYS-M', child_kind: 'production', child_code: 'SYS-P', task_id: null,
    }, 'valid')).ok, true);
    assert.strictEqual((await invoke('trace:appendEvent', {
      event_type: 'material', task_id: ownTask, payload: { batch: 'OWN-APPEND' },
    }, 'valid')).ok, true);
    assert.strictEqual((await invoke('trace:appendEvent', {
      event_type: 'material', task_id: null, payload: { batch: 'SYSTEM-APPEND' },
    }, 'valid')).ok, true);

    context.setCurrentUser(actor(adminId, 's2d2-admin', 'S2D2 Admin', 'admin'));
    const adminEvents = await invoke('event:list', {});
    assert(adminEvents.data.some(row => row.task_id === ownTask));
    assert(adminEvents.data.some(row => row.task_id === otherTask));
    assert(adminEvents.data.some(row => row.task_id === null));
    assert.strictEqual((await invoke('event:update', otherEvent.event_id, { description: 'admin-updated' }, 'valid')).ok, true);
    assert.strictEqual((await invoke('event:list', { taskId: otherTask })).ok, true);
    const adminLineage = await invoke('trace:listEvents');
    assert(adminLineage.data.some(row => row.task_id === ownTask));
    assert(adminLineage.data.some(row => row.task_id === otherTask));
    assert(adminLineage.data.some(row => row.task_id === null));
    assert.strictEqual((await invoke('trace:listEvents', otherTask)).ok, true);
    assert.strictEqual((await invoke('trace:addEdge', {
      parent_kind: 'material', parent_code: 'ADMIN-M', child_kind: 'production', child_code: 'ADMIN-P', task_id: otherTask,
    }, 'valid')).ok, true);
    assert.strictEqual((await invoke('trace:appendEvent', {
      event_type: 'material', task_id: otherTask, payload: { batch: 'ADMIN-APPEND' },
    }, 'valid')).ok, true);

    console.log('V5.7 S2-D2 events/trace access regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try { if (capabilityManager && originalVerify) capabilityManager.verify = originalVerify; } catch (_) {}
    try { if (eventRepository && originalEventList) eventRepository.list = originalEventList; } catch (_) {}
    try { if (lineageService && originalLineageList) lineageService.list = originalLineageList; } catch (_) {}
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
