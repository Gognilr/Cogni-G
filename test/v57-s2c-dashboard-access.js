'use strict';

/* V5.7 S2-C：dashboard/attention 实际 handler + SQLite 跨任务隔离测试。 */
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2c-dashboard-'));
  const originalHandle = ipcMain.handle;
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's2c-dashboard.db'));
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const dashboardIpc = require(path.join(root, 'dist', 'main', 'ipc', 'dashboard'));
    // 经济下线（默认关）时聚合不读经济表，只断言显式下线；打开态才验 owner 过滤（verify:econ 覆盖）
    const econOn = require(path.join(root, 'dist', 'shared', 'economics-flag')).isEconomicsEnabled();
    const econSnapshotTask = (scene) => {
      if (econOn) return scene.data.economics.latest_snapshot.task_id;
      assert.strictEqual(scene.data.economics.available, false, '经济下线态聚合不得返回经济数据');
      assert.strictEqual(scene.data.economics.offline, true);
      assert.strictEqual(scene.data.economics.latest_snapshot, undefined, '经济下线态不得带出经济快照');
      return null;
    };

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('s2c-owner', 'S2C Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('s2c-other', 'S2C Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s2c-admin', 'S2C Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, display_name, role = 'operator') => ({ id, username, display_name, role });

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S2-C')`);
    const ownTask = Number(addTask.run('S2C-T-OWN', 'own', 'S2C Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S2C-T-OTHER', 'other', 'S2C Other', otherId).lastInsertRowid);

    const addRec = db.prepare(`INSERT INTO recommendations
      (task_id, recommendation_code, recommendation_type, goal_type, goal_text,
       action_target_type, action_target_code, action_target_name, action_direction,
       expert_decision_status, physics_check_passed, created_at)
      VALUES (?, ?, 'adjustment', 'quality', ?, 'field', 'f', 'F', 'increase', 'pending', ?, ?)`);
    const ownRec = Number(addRec.run(ownTask, 'S2C-R-OWN', 'own finding', 1, '2026-07-14T01:00:00Z').lastInsertRowid);
    const otherRec = Number(addRec.run(otherTask, 'S2C-R-OTHER', 'other finding', 0, '2026-07-14T02:00:00Z').lastInsertRowid);

    db.prepare(`INSERT INTO econ_calc_snapshots
      (task_id, book_id, raw_cost, energy_cost, product_revenue, gross_margin, breakdown_json, sha256, created_at)
      VALUES (?, NULL, 10, 20, 100, 70, '{}', 'own-sha', '2026-07-14T01:00:00Z')`).run(ownTask);
    db.prepare(`INSERT INTO econ_calc_snapshots
      (task_id, book_id, raw_cost, energy_cost, product_revenue, gross_margin, breakdown_json, sha256, created_at)
      VALUES (?, NULL, 30, 40, 200, 130, '{}', 'other-sha', '2026-07-14T02:00:00Z')`).run(otherTask);

    const projectId = Number(db.prepare("INSERT INTO scaleup_projects (name, status) VALUES ('S2C Shared Project', 'active')").run().lastInsertRowid);
    // V6.0 Q3：DOE 退役，dashboard 场景概览不再返回 experiments.campaigns，相关夹具与断言 Q5 摘除。

    context.setCurrentUser(actor(ownerId, 's2c-owner', 'S2C Owner'));
    const ctx = context.createIpcContext();
    let guardCalls = 0;
    const realGuard = ctx.assertEntityAccess.bind(ctx);
    ctx.assertEntityAccess = (...args) => { guardCalls++; return realGuard(...args); };

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    dashboardIpc.registerDashboardHandlers(ctx);
    ipcMain.handle = originalHandle;
    for (const channel of ['attention:getOutstanding', 'attention:setAck', 'dashboard:sceneSummary']) {
      assert.strictEqual(typeof handlers.get(channel), 'function', `${channel} 应注册真实 handler`);
    }

    const ownerAttention = await handlers.get('attention:getOutstanding')({});
    assert.strictEqual(ownerAttention.ok, true);
    assert.deepStrictEqual(ownerAttention.data.findings.map(f => f.findingKey), [`rec:${ownRec}`]);
    assert(ownerAttention.data.findings.every(f => f.taskId === ownTask), 'operator 只能看到本人任务发现');

    const ownerScene = await handlers.get('dashboard:sceneSummary')({});
    if (econOn) assert.strictEqual(econSnapshotTask(ownerScene), ownTask, 'operator 经济快照必须按 owner 过滤');
    else econSnapshotTask(ownerScene);
    assert(ownerScene.data.scaleup.projects.some(p => p.id === projectId), 'scaleup 保持 global_authenticated');

    const ackResult = await handlers.get('attention:setAck')({}, {
      findingKey: `rec:${ownRec}`, state: 'acknowledged', note: 'owner ack',
    });
    assert.strictEqual(ackResult.ok, true);
    assert.strictEqual(db.prepare('SELECT ack_state FROM attention_acks WHERE finding_key=?').get(`rec:${ownRec}`).ack_state, 'acknowledged');

    const writesBeforeForeign = db.prepare('SELECT COUNT(*) AS n FROM attention_acks').get().n;
    await expectEntityError(
      () => handlers.get('attention:setAck')({}, { findingKey: `rec:${otherRec}`, state: 'muted' }),
      'ENTITY_ACCESS_DENIED',
      '跨任务 recommendation ack',
    );
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM attention_acks').get().n, writesBeforeForeign, '越权 ack 必须零 DB 写入');
    assert.strictEqual(db.prepare('SELECT 1 FROM attention_acks WHERE finding_key=?').get(`rec:${otherRec}`), undefined);

    const maliciousKeys = [
      '', 'rec:0', 'rec:-1', 'rec:+1', 'rec:1.0', 'rec:1 OR 1=1', 'rec:1:extra',
      'task:1', 'foo', ' rec:1', 'rec:999999999999999999999999999999',
    ];
    const guardBeforeMalicious = guardCalls;
    const rowsBeforeMalicious = db.prepare('SELECT COUNT(*) AS n FROM attention_acks').get().n;
    for (const findingKey of maliciousKeys) {
      const result = await handlers.get('attention:setAck')({}, { findingKey, state: 'acknowledged' });
      assert.strictEqual(result.ok, false, `恶意 key 必须 fail closed: ${findingKey}`);
      assert.strictEqual(result.errorCode, 'INVALID_PARAM');
    }
    assert.strictEqual(guardCalls, guardBeforeMalicious, '格式非法 key 不得进入实体解析');
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM attention_acks').get().n, rowsBeforeMalicious, '恶意 key 必须零 DB 写入');

    await expectEntityError(
      () => handlers.get('attention:setAck')({}, { findingKey: 'rec:99999999', state: 'acknowledged' }),
      'ENTITY_NOT_FOUND',
      '不存在 recommendation',
    );
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM attention_acks').get().n, rowsBeforeMalicious);

    context.setCurrentUser(actor(otherId, 's2c-other', 'S2C Other'));
    const otherAttention = await handlers.get('attention:getOutstanding')({});
    assert.deepStrictEqual(otherAttention.data.findings.map(f => f.findingKey), [`rec:${otherRec}`]);
    const otherScene = await handlers.get('dashboard:sceneSummary')({});
    if (econOn) assert.strictEqual(econSnapshotTask(otherScene), otherTask);
    else econSnapshotTask(otherScene);
    assert(otherScene.data.scaleup.projects.some(p => p.id === projectId));

    context.setCurrentUser(actor(adminId, 's2c-admin', 'S2C Admin', 'admin'));
    const adminAttention = await handlers.get('attention:getOutstanding')({});
    assert.deepStrictEqual(
      new Set(adminAttention.data.findings.map(f => f.findingKey)),
      new Set([`rec:${ownRec}`, `rec:${otherRec}`]),
      'admin 保留全量发现',
    );
    const adminScene = await handlers.get('dashboard:sceneSummary')({});
    if (econOn) assert.strictEqual(econSnapshotTask(adminScene), otherTask, 'admin 保留全量最新经济快照');
    else econSnapshotTask(adminScene);
    const adminAck = await handlers.get('attention:setAck')({}, { findingKey: `rec:${otherRec}`, state: 'claimed' });
    assert.strictEqual(adminAck.ok, true);

    console.log('V5.7 S2-C dashboard access regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    try {
      const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
      context.setCurrentUser(null);
    } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
