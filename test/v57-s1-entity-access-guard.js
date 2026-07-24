'use strict';

/* V5.7 S1：真实 SQLite 实体归属解析与拒绝审计，不接入具体业务 IPC。 */
const assert = require('assert');
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

function expectCode(fn, code) {
  let caught = null;
  try { fn(); } catch (error) { caught = error; }
  assert(caught, `应抛出 ${code}`);
  assert.strictEqual(caught.errorCode, code, `错误码应为 ${code}`);
  return caught;
}

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s1-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's1.db'));
    const db = database.getDatabase();
    const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const guard = require(path.join(root, 'dist', 'main', 'entity-access-guard'));

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('s1-owner', 'S1 Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('s1-other', 'S1 Other', 'x', 'operator').lastInsertRowid);
    const assignedId = Number(addUser.run('s1-assigned', 'S1 Assigned', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s1-admin', 'S1 Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, display_name, role = 'operator') => ({ id, username, display_name, role });

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', ?, ?, 'S1')`);
    const ownTask = Number(addTask.run('S1-T-OWN', 'own', 'S1 Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S1-T-OTHER', 'other', 'S1 Other', otherId).lastInsertRowid);

    const addRec = db.prepare(`INSERT INTO recommendations
      (task_id, recommendation_code, recommendation_type, goal_type, goal_text,
       action_target_type, action_target_code, action_target_name, action_direction)
      VALUES (?, ?, 'adjustment', 'quality', 'g', 'field', 'f', 'F', 'increase')`);
    const ownRec = Number(addRec.run(ownTask, 'S1-R-OWN').lastInsertRowid);
    const otherRec = Number(addRec.run(otherTask, 'S1-R-OTHER').lastInsertRowid);
    const ownSnapshot = Number(db.prepare('INSERT INTO decision_snapshots (snapshot_id, task_id) VALUES (?, ?)').run('S1-S-OWN', ownTask).lastInsertRowid);
    const otherSnapshot = Number(db.prepare('INSERT INTO decision_snapshots (snapshot_id, task_id) VALUES (?, ?)').run('S1-S-OTHER', otherTask).lastInsertRowid);
    const ownAudit = Number(db.prepare(`INSERT INTO external_call_audits
      (task_id, request_id, endpoint_name, request_payload_hash, call_status, created_at)
      VALUES (?, ?, 's1', 'hash', 'success', datetime('now'))`).run(ownTask, 'S1-A-OWN').lastInsertRowid);
    const otherAudit = Number(db.prepare(`INSERT INTO external_call_audits
      (task_id, request_id, endpoint_name, request_payload_hash, call_status, created_at)
      VALUES (?, ?, 's1', 'hash', 'success', datetime('now'))`).run(otherTask, 'S1-A-OTHER').lastInsertRowid);

    const projectId = Number(db.prepare("INSERT INTO scaleup_projects (name, status) VALUES ('S1 Project', 'active')").run().lastInsertRowid);
    const scaleupRunId = Number(db.prepare(`INSERT INTO scaleup_runs
      (project_id, from_level, to_level) VALUES (?, 'lab', 'pilot')`).run(projectId).lastInsertRowid);

    // V6.0 Q3/Q4：experiment/measurement/training_job/doe_campaign/doe_run 五个实体随 experiment_*/doe_*
    // 表退役（v43）从 entity-access-guard 一并摘除，本用例的对应夹具与断言 Q5 清账。以下仅覆盖幸存实体类型。
    context.setCurrentUser(actor(ownerId, 's1-owner', 'S1 Owner'));
    const ctx = context.createIpcContext();
    assert.strictEqual(ctx.assertEntityAccess('task', ownTask, 'read').root_id, ownTask);
    assert.strictEqual(ctx.assertEntityAccess('recommendation', ownRec, 'write').root_id, ownTask);
    assert.strictEqual(ctx.assertEntityAccess('decision_snapshot', ownSnapshot, 'export').root_id, ownTask);
    assert.strictEqual(ctx.assertEntityAccess('external_call_audit', ownAudit, 'read').root_id, ownTask);
    for (const [kind, id] of [
      ['project', projectId], ['scaleup_run', scaleupRunId],
    ]) {
      assert.strictEqual(ctx.assertEntityAccess(kind, id, 'read').reason, 'global_authenticated', `${kind} 是现有 schema 的登录用户共享实体`);
    }

    expectCode(() => ctx.assertEntityAccess('task', otherTask, 'read'), 'ENTITY_ACCESS_DENIED');
    expectCode(() => ctx.assertEntityAccess('recommendation', otherRec, 'write'), 'ENTITY_ACCESS_DENIED');
    expectCode(() => ctx.assertEntityAccess('decision_snapshot', otherSnapshot, 'export'), 'ENTITY_ACCESS_DENIED');
    expectCode(() => ctx.assertEntityAccess('external_call_audit', otherAudit, 'read'), 'ENTITY_ACCESS_DENIED');

    context.setCurrentUser(actor(ownerId, 's1-owner', 'S1 Owner'));
    expectCode(() => ctx.assertEntityAccess('task', 99999999, 'read'), 'ENTITY_NOT_FOUND');
    expectCode(() => ctx.assertEntityAccess('recommendation', 99999999, 'read'), 'ENTITY_NOT_FOUND');
    expectCode(() => ctx.assertEntityAccess('task', 0, 'read'), 'ENTITY_NOT_FOUND');

    context.setCurrentUser(actor(adminId, 's1-admin', 'S1 Admin', 'admin'));
    for (const [kind, id] of [
      ['task', otherTask], ['recommendation', otherRec], ['decision_snapshot', otherSnapshot],
      ['external_call_audit', otherAudit], ['project', projectId], ['scaleup_run', scaleupRunId],
    ]) {
      assert.strictEqual(ctx.assertEntityAccess(kind, id, 'read').reason, 'admin', `admin 应访问 ${kind}`);
    }
    expectCode(() => ctx.assertEntityAccess('recommendation', 99999999, 'read'), 'ENTITY_NOT_FOUND');

    const refusals = db.prepare("SELECT * FROM audit_logs WHERE action_code='entity_access_refused' ORDER BY id").all();
    assert(refusals.length >= 7, '无权和不存在请求必须生成最小化拒绝审计');
    for (const row of refusals) {
      const detail = JSON.parse(row.detail_json);
      assert.deepStrictEqual(Object.keys(detail).sort(), ['actor_user_id', 'operation', 'reason', 'target_id', 'target_type'].sort());
      assert(!JSON.stringify(detail).includes('S1 Other'), '拒绝审计不得泄露实体内容或 owner 名称');
    }

    assert.strictEqual(guard.EntityAccessError.prototype.name, 'Error', '错误类型应继承 Error');
    console.log('V5.7 S1 entity access guard regression passed');
  } finally {
    try { contextCleanup(); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch((error) => { console.error(error); app.exit(1); });

function contextCleanup() {
  // require 放在函数内，避免初始化失败时遮蔽原始异常。
  const context = require(path.resolve(__dirname, '..', 'dist', 'main', 'ipc-context'));
  context.setCurrentUser(null);
}
