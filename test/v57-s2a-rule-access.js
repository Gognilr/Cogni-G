'use strict';

/* V5.7 S2-A：rule/recommendation/loop IPC 实体权限与拒绝零副作用。 */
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
  return caught;
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s2a-rule-'));
  let database;
  let context;
  const originalHandle = ipcMain.handle;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's2a-rule.db'));
    const db = database.getDatabase();
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));

    const addUser = db.prepare('INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ownerId = Number(addUser.run('s2a-owner', 'S2A Owner', 'x', 'operator').lastInsertRowid);
    const otherId = Number(addUser.run('s2a-other', 'S2A Other', 'x', 'operator').lastInsertRowid);
    const adminId = Number(addUser.run('s2a-admin', 'S2A Admin', 'x', 'admin').lastInsertRowid);
    const actor = (id, username, display_name, role = 'operator') => ({ id, username, display_name, role });

    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, task_status, creator_name, creator_user_id, target_summary)
      VALUES (?, ?, 'process_optimization', 'decision_finalized', ?, ?, 'S2-A')`);
    const ownTask = Number(addTask.run('S2A-T-OWN', 'own', 'S2A Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('S2A-T-OTHER', 'other', 'S2A Other', otherId).lastInsertRowid);

    const addRec = db.prepare(`INSERT INTO recommendations
      (task_id, recommendation_code, recommendation_type, goal_type, goal_text,
       action_target_type, action_target_code, action_target_name, action_direction,
       expert_decision_status)
      VALUES (?, ?, 'adjustment', 'quality', 'goal', 'field', 'f', 'F', 'increase', 'pending')`);
    const ownRec = Number(addRec.run(ownTask, 'S2A-R-OWN').lastInsertRowid);
    const otherRec = Number(addRec.run(otherTask, 'S2A-R-OTHER').lastInsertRowid);

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => {
      assert(!handlers.has(channel), `handler 重复：${channel}`);
      handlers.set(channel, handler);
    };

    context.setCurrentUser(actor(ownerId, 's2a-owner', 'S2A Owner'));
    const ctx = context.createIpcContext();
    const ruleModule = require(path.join(root, 'dist', 'main', 'ipc', 'rule'));
    ruleModule.registerRuleHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler：${channel}`);
      return handler({}, ...args);
    };

    const { ruleEngineService } = require(path.join(root, 'dist', 'services', 'rule-engine-service'));
    const { closedLoopService } = require(path.join(root, 'dist', 'services', 'closed-loop-service'));
    const { mlBridgeService } = require(path.join(root, 'dist', 'services', 'ml-bridge-service'));
    const { biasCorrectionService } = require(path.join(root, 'dist', 'services', 'bias-correction-service'));
    const calls = { mlCheck: 0, restoredCheck: 0, createCase: 0, summary: 0, drafts: 0, complete: 0, convert: 0, bbn: 0, bias: 0 };
    ruleEngineService.checkMLOutput = (taskId) => { calls.mlCheck++; return { passed: true, taskId }; };
    ruleEngineService.checkRestoredRecommendations = (taskId) => { calls.restoredCheck++; return { passed: true, taskId }; };
    closedLoopService.createCaseReviewFromTask = (taskId) => { calls.createCase++; return { id: 9001, linked_task_id: taskId }; };
    closedLoopService.generateDeviationSummary = (taskId) => { calls.summary++; return { task_id: taskId }; };
    closedLoopService.generateExperienceDrafts = (taskId) => { calls.drafts++; return [{ source_task_id: taskId }]; };
    closedLoopService.completeReview = (taskId) => { calls.complete++; return { task_id: taskId }; };
    // H14 不再接受渲染器自报来源。由现有草稿表查询所属任务，只有业务落库仍使用计数桩。
    assert(!handlers.has('loop:convertDraftToExperience'), '旧自报草稿入口不得恢复');
    const { experienceDraftService } = require(path.join(root, 'dist', 'services', 'experience-draft-service'));
    const addDraft = db.prepare(`INSERT INTO experience_drafts
      (source_task_id,experience_code,polarity,draft_json,basis_text,status,generated_at)
      VALUES (?,?,'positive','{}','S2A','pending','2026-10-09')`);
    const ownDraft = Number(addDraft.run(ownTask, 'S2A-DRAFT').lastInsertRowid);
    const otherDraft = Number(addDraft.run(otherTask, 'S2A-OTHER').lastInsertRowid);
    experienceDraftService.confirm = (id, actorName) => {
      calls.convert++;
      assert.strictEqual(id, ownDraft);
      assert.strictEqual(actorName, 'S2A Owner');
      return { experience_id: 9002, already_in_library: false };
    };
    mlBridgeService.updateBbn = async () => { calls.bbn++; return { ok: true, new_p_value: 0.5, new_sample_count: 1 }; };
    biasCorrectionService.recomputeAndStoreBias = () => { calls.bias++; return null; };

    // 本人任务正例：所有指定 rule/loop 入口可达业务层。
    assert.strictEqual((await invoke('rule:createCaseReviewFromTask', ownTask)).linked_task_id, ownTask);
    assert.strictEqual((await invoke('rule:checkMLOutput', ownTask, {})).taskId, ownTask);
    assert.strictEqual((await invoke('rule:checkRestored', ownTask, {})).taskId, ownTask);
    assert.strictEqual((await invoke('loop:generateDeviationSummary', ownTask)).task_id, ownTask);
    assert.strictEqual((await invoke('loop:generateExperienceDrafts', ownTask))[0].source_task_id, ownTask);
    assert.strictEqual((await invoke('loop:completeReview', ownTask, 'spoofed')).task_id, ownTask);
    const confirmed = await invoke('experienceDraft:confirm', { draft_id: ownDraft }, 'spoofed');
    assert.strictEqual(confirmed.ok, true);
    assert.strictEqual(confirmed.data.experience_id, 9002);
    assert.strictEqual(calls.convert, 1);

    const ownList = await invoke('recommendation:listByTask', ownTask);
    assert.deepStrictEqual(ownList.map(row => row.id), [ownRec]);
    assert.strictEqual((await invoke('recommendation:getDetail', ownRec)).id, ownRec);
    await invoke('recommendation:decide', { recommendation_id: ownRec, expert_decision_status: 'accepted' });
    assert.strictEqual(db.prepare('SELECT expert_decision_status FROM recommendations WHERE id=?').get(ownRec).expert_decision_status, 'accepted');
    await invoke('recommendation:saveFeedback', { task_id: ownTask, recommendation_id: ownRec, feedback_user: 'S2A Owner', actual_result_summary: 'ok' });
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual((await invoke('recommendation:getFeedbacks', ownTask)).length, 1);

    const positiveCalls = { ...calls };
    const otherStatusBefore = db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(otherTask).task_status;
    const otherDecisionBefore = db.prepare('SELECT expert_decision_status FROM recommendations WHERE id=?').get(otherRec).expert_decision_status;
    const feedbackCountBefore = Number(db.prepare('SELECT COUNT(*) AS n FROM execution_feedbacks').get().n);

    // 他人根/下级 ID：全部拒绝，且 guard 必须发生在规则、闭环、DB、BBN、偏差更新前。
    for (const [channel, args] of [
      ['rule:createCaseReviewFromTask', [otherTask]],
      ['rule:checkMLOutput', [otherTask, {}]],
      ['rule:checkRestored', [otherTask, {}]],
      ['recommendation:listByTask', [otherTask]],
      ['recommendation:getDetail', [otherRec]],
      ['recommendation:decide', [{ recommendation_id: otherRec, expert_decision_status: 'rejected', rejection_tags_json: '[{"category":"x","label":"y"}]' }]],
      ['recommendation:getFeedbacks', [otherTask]],
      ['loop:generateDeviationSummary', [otherTask]],
      ['loop:generateExperienceDrafts', [otherTask]],
      ['loop:completeReview', [otherTask, 'spoofed']],
    ]) {
      await expectCode(() => invoke(channel, ...args), 'ENTITY_ACCESS_DENIED');
    }
    const denied = await invoke('experienceDraft:confirm', { draft_id: otherDraft });
    assert.strictEqual(denied.ok, false);
    assert.strictEqual(denied.errorCode, 'ENTITY_ACCESS_DENIED');
    const splice = await invoke('experienceDraft:confirm', { draft_id: otherDraft, source_task_id: ownTask });
    assert.strictEqual(splice.ok, false);
    assert.strictEqual(calls.convert, 1);
    await expectCode(() => invoke('recommendation:saveFeedback', { task_id: otherTask, recommendation_id: otherRec, feedback_user: 'attacker' }), 'ENTITY_ACCESS_DENIED');
    await expectCode(() => invoke('recommendation:saveFeedback', { task_id: ownTask, recommendation_id: otherRec, feedback_user: 'splice' }), 'ENTITY_ACCESS_DENIED');
    await new Promise(resolve => setImmediate(resolve));

    assert.deepStrictEqual(calls, positiveCalls, '拒绝路径不得进入规则/闭环/ML/偏差服务');
    assert.strictEqual(db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(otherTask).task_status, otherStatusBefore);
    assert.strictEqual(db.prepare('SELECT expert_decision_status FROM recommendations WHERE id=?').get(otherRec).expert_decision_status, otherDecisionBefore);
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM execution_feedbacks').get().n), feedbackCountBefore);

    // 不存在与无权稳定区分。
    await expectCode(() => invoke('recommendation:listByTask', 99999999), 'ENTITY_NOT_FOUND');
    await expectCode(() => invoke('recommendation:getDetail', 99999999), 'ENTITY_NOT_FOUND');
    await expectCode(() => invoke('loop:completeReview', 99999999, 'x'), 'ENTITY_NOT_FOUND');
    const missing = await invoke('experienceDraft:confirm', { draft_id: 99999999 });
    assert.strictEqual(missing.ok, false);
    assert.strictEqual(missing.errorCode, 'NOT_FOUND');
    assert.strictEqual(calls.convert, 1);

    // admin 可跨任务，但 task + recommendation 不同根仍拒绝，防拼接写入。
    context.setCurrentUser(actor(adminId, 's2a-admin', 'S2A Admin', 'admin'));
    assert.strictEqual((await invoke('recommendation:getDetail', otherRec)).id, otherRec);
    assert.strictEqual((await invoke('recommendation:listByTask', otherTask))[0].id, otherRec);
    await expectCode(() => invoke('recommendation:saveFeedback', { task_id: ownTask, recommendation_id: otherRec, feedback_user: 'admin-splice' }), 'ENTITY_ACCESS_DENIED');
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM execution_feedbacks').get().n), feedbackCountBefore);
    const mismatchAudit = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='entity_access_refused' AND action_target_type='recommendation' AND action_target_id=? ORDER BY id DESC LIMIT 1").get(otherRec);
    assert(mismatchAudit, '跨根拼接拒绝必须写最小审计');
    assert.strictEqual(JSON.parse(mismatchAudit.detail_json).reason, 'root_mismatch');

    console.log('V5.7 S2-A rule/recommendation access regression passed');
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
