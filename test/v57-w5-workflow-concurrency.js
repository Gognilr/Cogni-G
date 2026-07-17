'use strict';

/* V5.7 W5：真实 IPC + SQLite 的幂等、乐观并发与页面失败语义回归。 */
const assert = require('assert');
const { app, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

function errorCode(error) { return error && error.errorCode; }

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-w5-'));
  const originalHandle = ipcMain.handle;
  let database;
  let context;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'w5.db'));
    const db = database.getDatabase();
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));

    const ownerId = Number(db.prepare("INSERT INTO users (username,display_name,password_hash,role) VALUES ('w5-owner','W5 Owner','x','operator')").run().lastInsertRowid);
    const addTask = db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,creator_user_id,target_summary)
      VALUES (?,?,'process_optimization',?,?,?,'W5')`);
    const archiveTask = Number(addTask.run('W5-ARCHIVE', 'archive', 'feedback_completed', 'W5 Owner', ownerId).lastInsertRowid);
    const feedbackTask = Number(addTask.run('W5-FEEDBACK', 'feedback', 'awaiting_feedback', 'W5 Owner', ownerId).lastInsertRowid);
    const decisionTask = Number(addTask.run('W5-DECISION', 'decision', 'decision_finalized', 'W5 Owner', ownerId).lastInsertRowid);
    const addRec = db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,
       action_target_code,action_target_name,action_direction,expert_decision_status)
      VALUES (?,?,'adjustment','quality','goal','field','f','F','increase',?)`);
    const feedbackRec = Number(addRec.run(feedbackTask, 'W5-R-FEEDBACK', 'accepted').lastInsertRowid);
    const batchGood = Number(addRec.run(decisionTask, 'W5-R-GOOD', 'pending').lastInsertRowid);
    const batchStale = Number(addRec.run(decisionTask, 'W5-R-STALE', 'accepted').lastInsertRowid);

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => {
      assert(!handlers.has(channel), `重复注册 handler: ${channel}`);
      handlers.set(channel, handler);
    };
    context.setCurrentUser({ id: ownerId, username: 'w5-owner', display_name: 'W5 Owner', role: 'operator' });
    const ctx = context.createIpcContext();
    require(path.join(root, 'dist', 'main', 'ipc', 'task')).registerTaskHandlers(ctx);
    require(path.join(root, 'dist', 'main', 'ipc', 'rule')).registerRuleHandlers(ctx);
    const invoke = async (channel, ...args) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler: ${channel}`);
      return handler({}, ...args);
    };

    // 同键反馈重试只能返回同一结果；同键载荷漂移明确拒绝，不能静默重复写入。
    const feedbackPayload = {
      task_id: feedbackTask, recommendation_id: feedbackRec,
      actual_execution_note: 'executed', actual_result_summary: 'stable',
      expected_task_status: 'awaiting_feedback', idempotency_key: 'w5-feedback-1',
    };
    const feedbackFirst = await invoke('workflow:submitExecutionFeedback', feedbackPayload);
    assert.strictEqual(feedbackFirst.ok, true);
    assert.strictEqual(feedbackFirst.data.idempotent, false);
    const feedbackRetry = await invoke('workflow:submitExecutionFeedback', feedbackPayload);
    assert.strictEqual(feedbackRetry.ok, true);
    assert.strictEqual(feedbackRetry.data.idempotent, true);
    const feedbackDrift = await invoke('workflow:submitExecutionFeedback', { ...feedbackPayload, actual_result_summary: 'changed' });
    assert.strictEqual(feedbackDrift.ok, false);
    assert.strictEqual(feedbackDrift.errorCode, 'IDEMPOTENCY_CONFLICT');
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM execution_feedbacks WHERE task_id=?').get(feedbackTask).n), 1);

    // 批量逐项提交：状态冲突只影响该项，成功项仍有独立审计；同一批次不伪装为全成功。
    const batch = await invoke('recommendation:decideBatch', [
      { recommendation_id: batchGood, expert_decision_status: 'accepted', expected_decision_status: 'pending', idempotency_key: 'w5-batch-good' },
      { recommendation_id: batchStale, expert_decision_status: 'rejected', expected_decision_status: 'pending', idempotency_key: 'w5-batch-stale' },
    ]);
    assert.strictEqual(batch.ok, true);
    assert.deepStrictEqual({ total: batch.data.total, succeeded: batch.data.succeeded, failed: batch.data.failed }, { total: 2, succeeded: 1, failed: 1 });
    assert.strictEqual(batch.data.results[0].ok, true);
    assert.strictEqual(batch.data.results[1].ok, false);
    assert.strictEqual(batch.data.results[1].errorCode, 'STATE_CONFLICT');
    assert.strictEqual(db.prepare('SELECT expert_decision_status FROM recommendations WHERE id=?').get(batchGood).expert_decision_status, 'accepted');
    assert.strictEqual(db.prepare('SELECT expert_decision_status FROM recommendations WHERE id=?').get(batchStale).expert_decision_status, 'accepted');

    // 两个“并发”归档请求观察同一旧状态：一个成功，另一个必须 CAS 冲突；重试同键则幂等。
    const archiveArgs = [archiveTask, 'archived', 'spoofed', { expected_status: 'feedback_completed', idempotency_key: 'w5-archive-1' }];
    const [archiveOne, archiveTwo] = await Promise.allSettled([
      invoke('task:transition', ...archiveArgs),
      invoke('task:transition', archiveTask, 'archived', 'spoofed', { expected_status: 'feedback_completed', idempotency_key: 'w5-archive-2' }),
    ]);
    assert.strictEqual(archiveOne.status, 'fulfilled', archiveOne.status === 'rejected' ? String(archiveOne.reason && archiveOne.reason.stack || archiveOne.reason) : '');
    assert.strictEqual(archiveOne.value, true);
    assert.strictEqual(archiveTwo.status, 'rejected');
    assert.strictEqual(errorCode(archiveTwo.reason), 'STATE_CONFLICT');
    assert.strictEqual(db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(archiveTask).task_status, 'archived');
    assert.strictEqual(Number(db.prepare('SELECT COUNT(*) n FROM analysis_tasks_archive WHERE original_task_id=?').get(archiveTask).n), 1);
    assert.strictEqual(await invoke('task:transition', ...archiveArgs), true);
    assert.strictEqual(Number(db.prepare("SELECT COUNT(*) n FROM workflow_action_logs WHERE entity_type='task' AND entity_id=? AND action='task_transition'").get(archiveTask).n), 1);
    let keyDrift = null;
    try { await invoke('task:transition', archiveTask, 'draft', 'spoofed', { expected_status: 'archived', idempotency_key: 'w5-archive-1' }); } catch (error) { keyDrift = error; }
    assert.strictEqual(errorCode(keyDrift), 'IDEMPOTENCY_CONFLICT');

    // 旧入口不得再绕过状态机并伪造归档成功。
    const legacy = await invoke('task:archive', decisionTask, 'spoofed');
    assert.strictEqual(legacy.ok, false);
    assert.strictEqual(legacy.errorCode, 'DEPRECATED');
    assert.strictEqual(db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(decisionTask).task_status, 'decision_finalized');

    // 页面必须把 awaiting_feedback 导向真实反馈事务，不得仅将状态改成 feedback_completed。
    const taskPage = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-center.js'), 'utf8');
    const completeBlock = taskPage.slice(taskPage.indexOf('window.completeFeedback ='), taskPage.indexOf('// ── 归档', taskPage.indexOf('window.completeFeedback =')));
    // P1-4 事件委托迁移后，行内联 onclick 已改为 gwAction('task.showFeedbackModal', tid) + 委托注册转调
    // showFeedbackModal(tid)；断言随之改为核对委托渲染点 + 注册表转调，语义不变（仍是"真实反馈事务"）。
    assert(taskPage.includes("st === 'awaiting_feedback') primary") && taskPage.includes("gwAction('task.showFeedbackModal', tid)"));
    assert(taskPage.includes("'task.showFeedbackModal': function (tid) { showFeedbackModal(tid); }"));
    assert(!completeBlock.includes("task.transition(taskId, 'feedback_completed'"));
    assert(completeBlock.includes('showFeedbackModal'));
    const decisionPage = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-decision-center.js'), 'utf8');
    const submitBlock = decisionPage.slice(decisionPage.indexOf('window.submitFeedback ='), decisionPage.indexOf('// ═', decisionPage.indexOf('window.submitFeedback =')));
    assert(submitBlock.includes('window.api.workflow.submitExecutionFeedback'));
    assert(submitBlock.includes('workflowResult.ok !== true'));

    console.log('V5.7 W5 workflow concurrency regression passed');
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
