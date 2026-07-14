'use strict';

const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-w3-'));
  const originalHandle = ipcMain.handle;
  let database;
  let context;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'w3.db'));
    const db = database.getDatabase();
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));

    const ownerId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('w3-owner','W3 Owner','x','operator')").run().lastInsertRowid);
    const otherId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('w3-other','W3 Other','x','operator')").run().lastInsertRowid);
    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,creator_user_id,target_summary)
      VALUES (?,?,'process_optimization',?,?,?,'W3')`);
    const task = Number(addTask.run('W3-T1', 'success', 'decision_finalized', 'W3 Owner', ownerId).lastInsertRowid);
    const rollbackTask = Number(addTask.run('W3-T2', 'rollback', 'decision_finalized', 'W3 Owner', ownerId).lastInsertRowid);
    const illegalTask = Number(addTask.run('W3-T3', 'illegal', 'reviewing', 'W3 Owner', ownerId).lastInsertRowid);
    const otherTask = Number(addTask.run('W3-T4', 'other', 'decision_finalized', 'W3 Other', otherId).lastInsertRowid);
    const addRec = db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,
       action_target_code,action_target_name,action_direction,expert_decision_status)
      VALUES (?,?,'adjustment','quality','goal','field','f','F','increase','accepted')`);
    const rec = Number(addRec.run(task, 'W3-R1').lastInsertRowid);
    const rollbackRec = Number(addRec.run(rollbackTask, 'W3-R2').lastInsertRowid);
    const otherRec = Number(addRec.run(otherTask, 'W3-R4').lastInsertRowid);

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    context.setCurrentUser({ id: ownerId, username: 'w3-owner', display_name: 'W3 Owner', role: 'operator' });
    require(path.join(root, 'dist', 'main', 'ipc', 'rule')).registerRuleHandlers(context.createIpcContext());
    const invoke = (channel, ...args) => handlers.get(channel)({}, ...args);

    const payload = {
      task_id: task, recommendation_id: rec, feedback_user: 'spoofed',
      actual_execution_note: 'executed', actual_result_summary: 'stable',
      actual_values_json: JSON.stringify({ temp: 100 }),
    };
    const first = await invoke('workflow:submitExecutionFeedback', payload);
    assert.strictEqual(first.ok, true);
    assert.strictEqual(first.data.idempotent, false);
    assert.strictEqual(first.data.feedback.feedback_user, 'W3 Owner', '操作者必须取自主进程会话');
    assert.deepStrictEqual(db.prepare('SELECT task_status,feedback_status FROM analysis_tasks WHERE id=?').get(task), {
      task_status: 'feedback_completed', feedback_status: 'completed',
    });
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM execution_feedbacks WHERE task_id=?').get(task).n), 1);
    assert.strictEqual(Number(db.prepare("SELECT COUNT(*) n FROM workflow_action_logs WHERE entity_type='task' AND entity_id=? AND action='submit_execution_feedback'").get(task).n), 1);
    assert.strictEqual(Number(db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_code='execution_feedback_submitted' AND action_target_id=?").get(task).n), 1);

    const duplicate = await invoke('workflow:submitExecutionFeedback', payload);
    assert.strictEqual(duplicate.ok, true);
    assert.strictEqual(duplicate.data.idempotent, true);
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM execution_feedbacks WHERE task_id=?').get(task).n), 1, '相同请求不得重复写反馈');
    assert.strictEqual(Number(db.prepare("SELECT COUNT(*) n FROM workflow_action_logs WHERE entity_id=? AND action='submit_execution_feedback'").get(task).n), 1, '相同请求不得重复写工作流日志');
    const conflict = await invoke('workflow:submitExecutionFeedback', { ...payload, actual_result_summary: 'changed' });
    assert.strictEqual(conflict.ok, false);
    assert.strictEqual(conflict.errorCode, 'WORKFLOW_CONFLICT');

    const illegal = await invoke('workflow:submitExecutionFeedback', {
      task_id: illegalTask, actual_execution_note: 'x', actual_result_summary: 'x',
    });
    assert.strictEqual(illegal.ok, false);
    assert.strictEqual(illegal.errorCode, 'WORKFLOW_CONFLICT');
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM execution_feedbacks WHERE task_id=?').get(illegalTask).n), 0);

    let denied = null;
    try { await invoke('workflow:submitExecutionFeedback', { task_id: otherTask, recommendation_id: otherRec, actual_result_summary: 'attack' }); }
    catch (e) { denied = e; }
    assert(denied && denied.errorCode === 'ENTITY_ACCESS_DENIED');
    let splice = null;
    try { await invoke('workflow:submitExecutionFeedback', { task_id: rollbackTask, recommendation_id: otherRec, actual_result_summary: 'splice' }); }
    catch (e) { splice = e; }
    assert(splice && splice.errorCode === 'ENTITY_ACCESS_DENIED');

    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const { biasCorrectionService } = require(path.join(root, 'dist', 'services', 'bias-correction-service'));
    const originalAudit = auditRepository.writeAuditLog;
    const originalBias = biasCorrectionService.recomputeAndStoreBias;
    biasCorrectionService.recomputeAndStoreBias = () => {
      db.prepare("INSERT INTO pred_bias_state(field_code,bias_value,n_samples,updated_at) VALUES ('w3_rollback',1,1,datetime('now'))").run();
    };
    auditRepository.writeAuditLog = () => { throw new Error('W3 injected audit failure'); };
    let injected = null;
    try {
      await invoke('workflow:submitExecutionFeedback', {
        task_id: rollbackTask, recommendation_id: rollbackRec,
        actual_execution_note: 'x', actual_result_summary: 'rollback', actual_values_json: '{"temp":99}',
      });
    } catch (e) { injected = e; }
    auditRepository.writeAuditLog = originalAudit;
    biasCorrectionService.recomputeAndStoreBias = originalBias;
    assert(injected && /injected/.test(injected.message));
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM execution_feedbacks WHERE task_id=?').get(rollbackTask).n), 0);
    assert.strictEqual(db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(rollbackTask).task_status, 'decision_finalized');
    assert.strictEqual(Number(db.prepare("SELECT COUNT(*) n FROM pred_bias_state WHERE field_code='w3_rollback'").get().n), 0);
    assert.strictEqual(Number(db.prepare("SELECT COUNT(*) n FROM workflow_action_logs WHERE entity_id=? AND action='submit_execution_feedback'").get(rollbackTask).n), 0);

    const page = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-decision-center.js'), 'utf8');
    const block = page.slice(page.indexOf('window.submitFeedback ='), page.indexOf('// ══', page.indexOf('window.submitFeedback =')));
    assert(block.includes('window.api.workflow.submitExecutionFeedback'));
    assert(!block.includes('window.api.recommendation.saveFeedback'));
    assert(!block.includes('window.api.task.transition'));
    assert(block.includes('workflowResult.ok !== true'), '页面必须显式处理主进程失败');

    console.log('V5.7 W3 execution feedback workflow regression passed');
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
