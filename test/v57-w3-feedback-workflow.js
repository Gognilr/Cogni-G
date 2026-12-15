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
    const awaitingTask = Number(addTask.run('W3-AWAIT', 'awaiting', 'awaiting_feedback', 'W3 Owner', ownerId).lastInsertRowid);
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

    const q038Failures = [];
    const q038 = (label, run) => {
      try { run(); } catch (error) { q038Failures.push(label + ': ' + error.message); }
    };
    const stateTrail = id => db.prepare(`SELECT detail_json FROM audit_logs
      WHERE action_target_type='analysis_task' AND action_target_id=?
        AND action_code IN ('TASK_STATUS_CHANGED','FEEDBACK_COMPLETED') ORDER BY id`).all(id)
      .map(row=>{const {from,to} = JSON.parse(row.detail_json);return [from,to];});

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

    q038('Q038_CANONICAL_FEEDBACK_PATH', () => {
      assert.deepStrictEqual(stateTrail(task), [
        ['decision_finalized', 'awaiting_feedback'], ['awaiting_feedback', 'feedback_completed'],
      ], 'direct submit must record both canonical task edges');
      assert.strictEqual(db.prepare("SELECT from_status FROM workflow_action_logs WHERE entity_id=? AND action='submit_execution_feedback'").get(task).from_status, 'awaiting_feedback');
    });
    const awaiting = await invoke('workflow:submitExecutionFeedback', {
      task_id: awaitingTask, expected_task_status: 'awaiting_feedback', actual_result_summary: 'already awaiting',
    });
    assert(awaiting.ok);
    q038('Q038_EXISTING_AWAITING_PATH', () => {
      assert.deepStrictEqual(stateTrail(awaitingTask), [['awaiting_feedback','feedback_completed']]);
    });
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
    auditRepository.writeAuditLog = (row) => {
      if (row.action_code === 'execution_feedback_submitted') throw new Error('W3 injected audit failure');
      return originalAudit.call(auditRepository, row);
    };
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

    assert.deepStrictEqual(stateTrail(rollbackTask), [], 'both canonical edges rolled back with the feedback, bias, and final audit');

    // T09: material present does not make a wholly pre-execution window valid.
    const clockId = Number(addTask.run('W3-CLOCK', 'observation order', 'decision_finalized', 'W3 Owner', ownerId).lastInsertRowid);
    db.prepare("UPDATE analysis_tasks SET production_batch_id='B' WHERE id=?").run(clockId);
    const timed = {
      task_id:clockId, actual_result_summary:'result', production_batch_id:'B', idempotency_key:'w3-clock',
      execution_trajectory:[{at:'2025-03-02T10:00:00Z',field_code:'X',value:0,unit:'%'}],
      executed_at:'2025-03-02T10:00:00Z', observation_started_at:'2025-03-01T08:00:00Z',
      observation_ended_at:'2025-03-01T08:30:00Z', observation_window:{label:'W3'},
      operating_snapshot:{X:0}, actual_quality:{Y:0}, actual_energy:{Z:0}, actual_revenue:0
    };
    for (const override of [{}, {observation_ended_at:'2025-03-02T17:59:59+08:00'},
        {executed_at:'2025-03-02 10:00:00',observation_ended_at:'2025-03-02 09:59:59'}]) {
      const invalid = await invoke('workflow:submitExecutionFeedback',{...timed,...override});
      assert.equal(invalid.ok,false); assert.equal(invalid.errorCode,'INVALID_PARAM');
      assert.equal(db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(clockId).task_status,'decision_finalized');
      assert.deepEqual(stateTrail(clockId),[]);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM execution_feedbacks WHERE task_id=?').get(clockId).n,0);
      assert.equal(db.prepare("SELECT COUNT(*) n FROM workflow_action_logs WHERE entity_type='task' AND entity_id=?").get(clockId).n,0);
    }
    const corrected = {...timed,observation_ended_at:'2025-03-02T18:00:00+08:00'};
    const valid = await invoke('workflow:submitExecutionFeedback',corrected);
    assert.equal(valid.ok,true); assert.equal(valid.data.feedback.feedback_evidence_status,'COMPLETE');
    assert.equal(valid.data.feedback.actual_revenue,0);
    const repeated = await invoke('workflow:submitExecutionFeedback',corrected);
    assert.equal(repeated.data.idempotent,true);
    assert.equal(repeated.data.feedback.id,valid.data.feedback.id);
    assert.equal(stateTrail(clockId).length,2);
    console.log('PASS T09 reversed structured window rejected atomically; baseline, offset equality, zero and replay preserved');

    const archived = Number(addTask.run('W3-HIDDEN', 'archived draft', 'decision_finalized', 'W3 Owner', ownerId).lastInsertRowid);
    db.prepare('UPDATE analysis_tasks SET is_archived=1 WHERE id=?').run(archived);
    const archivedResponse = await invoke('workflow:submitExecutionFeedback', {
      task_id: archived, expected_task_status: 'decision_finalized', actual_result_summary: 'do not write',
    });
    assert.strictEqual(archivedResponse.ok, false);
    assert.deepStrictEqual(stateTrail(archived), []);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM execution_feedbacks WHERE task_id=?').get(archived).n, 0);
    // 完成的是这次表单工作流。缺批次、轨迹、结果等材料不会变成完整证据。
    assert.strictEqual(db.prepare('SELECT feedback_evidence_status FROM execution_feedbacks WHERE id=?').get(first.data.feedback.id).feedback_evidence_status, 'PARTIAL');
    assert.strictEqual(stateTrail(task).length, 2, '重放不得再次推进状态');
    assert.deepStrictEqual(q038Failures, [], q038Failures.join('\n'));
    console.log('PASS 03-D Q038 canonical feedback edges, archived task blocked, PARTIAL retained, replay and final audit rollback');

    const page = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-decision-center.js'), 'utf8');
    const block = page.slice(page.indexOf('window.submitFeedback ='), page.indexOf('// ══', page.indexOf('window.submitFeedback =')));
    assert(block.includes('window.api.workflow.submitExecutionFeedback'));
    assert(!block.includes('window.api.recommendation.saveFeedback'));
    assert(!block.includes('window.api.task.transition'));
    assert(block.includes('workflowResult.ok !== true'), '页面必须显式处理主进程失败');

    // W5-2/04-B：同一任务另有更新的反馈，重提必须找回原回执，不得二次触发数据引擎。
    const { recommendationRepository } = require(path.join(root, 'dist', 'repositories', 'recommendation-repository'));
    const { mlEngineOrchestrator } = require(path.join(root, 'dist', 'services', 'ml-engine-orchestrator'));
    const replayId = Number(addTask.run('W3-T5', 'replay', 'decision_finalized', 'W3 Owner', ownerId).lastInsertRowid);
    db.prepare("UPDATE analysis_tasks SET process_code='W3-PC' WHERE id=?").run(replayId);
    const replayBody = { task_id:replayId, actual_result_summary:'initial', idempotency_key:'w3-unique-replay',
      actual_values_json:'{"temperature":0}', actual_quality: { value:0 }, actual_revenue:0 };
    const savedNudge = mlEngineOrchestrator.nudge;
    let nudges = 0;
    mlEngineOrchestrator.nudge = () => { nudges++; };
    try {
      const initial = await invoke('workflow:submitExecutionFeedback', replayBody);
      assert.strictEqual(initial.ok, true);
      assert.strictEqual(nudges, 1);
      const later = recommendationRepository.saveExecutionFeedback({
        task_id:replayId, actual_result_summary:'other result', feedback_user:'W3 Owner',
      });
      const replay = await invoke('workflow:submitExecutionFeedback', replayBody);
      assert.strictEqual(replay.ok, true, replay.errorCode);
      assert.strictEqual(replay.data.idempotent, true);
      assert.strictEqual(replay.data.feedback.id, initial.data.feedback.id);
      assert.notStrictEqual(replay.data.feedback.id, later.id);
      assert.strictEqual(replay.data.feedback.actual_result_summary, 'initial');
      assert.strictEqual(nudges, 1);
      const changed = await invoke('workflow:submitExecutionFeedback', { ...replayBody, actual_result_summary:'changed' });
      assert.strictEqual(changed.errorCode, 'IDEMPOTENCY_CONFLICT');
      // 同一行的结果被改写，列中存放的摘要仍是旧值，也不能继续返回成功。
      db.prepare("UPDATE execution_feedbacks SET actual_result_summary='mutated' WHERE id=?").run(initial.data.feedback.id);
      assert.strictEqual((await invoke('workflow:submitExecutionFeedback', replayBody)).errorCode, 'WORKFLOW_CONFLICT');
      db.prepare("UPDATE execution_feedbacks SET actual_result_summary='initial' WHERE id=?").run(initial.data.feedback.id);
      const detail = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='execution_feedback_submitted' AND action_target_id=?").get(replayId);
      auditRepository.writeAuditLog({
        action_code:'execution_feedback_submitted', action_target_type:'task', action_target_id:replayId,
        operator_name:'W3 Owner', detail_json:detail.detail_json,
      });
      assert.strictEqual((await invoke('workflow:submitExecutionFeedback', replayBody)).errorCode, 'WORKFLOW_CONFLICT');
      assert.strictEqual(nudges, 1);
      assert.strictEqual(db.prepare('SELECT count(*) n FROM execution_feedbacks WHERE task_id=?').get(replayId).n, 2);
    } finally { mlEngineOrchestrator.nudge = savedNudge; }
    console.log('PASS 04-B original feedback by receipt / no second nudge / conflict on duplicate or drift');

    // T08：仅检查已获授权并归一的内存事实；不是写入、模型上岗或实际效果证明。
    const { assessTaskObservation: assess } = require(path.join(root, 'dist', 'services', 'task-observation-attribution'));
    const at = hour => '2026-12-10T' + String(hour).padStart(2, '0') + ':00:00.000Z';
    const common = { processCode:'T08', taskId:1, productionBatchId:'A', executionId:11,
      sampleId:'A-s', targetField:'Y', unit:'kg' };
    const link = { id:'first', modelId:5, trainingRunId:'run-1' };
    const event = { ...common, actionField:'A-metric', confirmed:true, executedAt:at(5), windowStart:at(6),
      windowEnd:at(9), forecastRef:link };
    const fact = { ...common, lineageId:'L-A', sourceRecordId:'R-A', verified:true, value:0,
      sampledAt:at(7), availableAt:at(14), registeredAt:at(16) };
    const firstForecast = { ...common, ...link, purpose:'ANALYSIS', value:1,
      issuedAt:at(4), windowStart:at(6), windowEnd:at(9) };
    const second = { ...firstForecast, id:'second', issuedAt:at(8), value:2 };
    const b = { ...fact, taskId:2, productionBatchId:'B', sampleId:'B-s', executionId:12,
      lineageId:'L-B', sourceRecordId:'R-B', sampledAt:at(8), availableAt:at(9), registeredAt:at(10) };
    assert.deepStrictEqual(assess(event, fact, [second, firstForecast]), { state:'MATCHED', lineageId:'L-A', forecastId:'first' });
    assert.deepStrictEqual(assess(event, fact, [firstForecast, second]), assess(event, fact, [second, firstForecast]));
    assert.strictEqual(assess(event, b, [firstForecast]).state, 'PENDING');
    for (const change of [{ unit:'g' }, { productionBatchId:'B' }, { taskId:2 }, { processCode:'other' },
      { targetField:event.actionField }, { executionId:12 }, { sampleId:'missing' }, { sourceRecordId:'' },
      { lineageId:'' }, { verified:false }, { value:null }, { sampledAt:at(4) }, { sampledAt:at(10) },
      { availableAt:at(6) }, { registeredAt:at(13) }, { registeredAt:'2026-12-10 15:00:00' }]) {
      assert.strictEqual(assess(event, { ...fact, ...change }, [firstForecast]).state, 'PENDING', JSON.stringify(change));
    }
    assert.strictEqual(assess({ ...event, confirmed:false }, fact, [firstForecast]).state, 'PENDING');
    assert.strictEqual(assess({ ...event, forecastRef:null }, fact, [second]).reason, 'NO_PREDICTION');
    assert.strictEqual(assess({ ...event, forecastRef:{ ...link, id:second.id } }, fact, [second]).reason, 'LATE_PREDICTION');
    for (const candidates of [[], [second], [firstForecast, firstForecast], ...[
      { modelId:6 }, { trainingRunId:'changed' }, { unit:'g' }, { targetField:'A-metric' }, { purpose:'SHADOW' },
      { executionId:12 }, { productionBatchId:'B' }, { windowEnd:at(6) }, { value:null }, { issuedAt:at(7) },
    ].map(delta => [{ ...firstForecast, ...delta }])]) {
      const checked = assess(event, fact, candidates);
      assert.strictEqual(checked.state, 'MEASUREMENT_ONLY');
      assert.strictEqual(checked.forecastId, undefined);
    }
    console.log('PASS T08 read-only contract: exact event, independent A/Y, batch, source, times, late, no forecast');
    // 03-B / Q108：只构造决策，不构造实测结果。真实主进程处理函数 + 隔离 SQLite。
    const addDecision = db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,
       action_target_code,action_target_name,action_direction,expert_decision_status)
      VALUES (?,?,'adjustment','quality','synthetic advice','field','f','F','increase',?)`);
    const reviewFields = id => db.prepare('SELECT task_status,review_status,expert_note FROM analysis_tasks WHERE id=?').get(id);
    const reviewCases = id => db.prepare('SELECT id,case_type,deviation_summary,review_summary FROM case_reviews WHERE linked_task_id=?').all(id);
    const reviewTask = (code, decisions, status = 'reviewing') => {
      const id = Number(addTask.run(code, 'synthetic review', status, 'W3 Owner', ownerId).lastInsertRowid);
      decisions.forEach((v, i) => addDecision.run(id, code + '-' + i, v));
      return id;
    };
    const closeReview = async id => invoke('loop:completeReview', id, 'not-authoritative');
    for (const [code, decisions, counts] of [
      ['W3-MIX', ['accepted','accepted','accepted','rejected','rejected'], [3,0,2,0]],
      ['W3-PAIR', ['accepted','rejected'], [1,0,1,0]],
      ['W3-PART', ['partially_accepted'], [0,1,0,0]],
    ]) {
      const id = reviewTask(code, decisions);
      const mix = await invoke('loop:generateDeviationSummary', id);
      assert.deepStrictEqual([mix.accepted_count, mix.partially_accepted_count, mix.rejected_count, mix.pending_count], counts);
      assert(mix.overall_conclusion.includes(counts[0] + ' 条采纳') && mix.overall_conclusion.includes(counts[2] + ' 条驳回'));
      assert.doesNotMatch(mix.overall_conclusion, /所有建议均被采纳/);
      assert.match(mix.overall_conclusion, /不代表实际执行或效果/);
      const stored = await closeReview(id);
      assert.deepStrictEqual(reviewFields(id), { task_status: 'review_completed', review_status: 'completed', expert_note: mix.overall_conclusion });
      const cases = reviewCases(id);
      assert.strictEqual(cases.length, 1);
      assert.strictEqual(cases[0].id, stored.case_review_id);
      assert.strictEqual(cases[0].case_type, 'deviation');
      assert.strictEqual(cases[0].deviation_summary, mix.overall_conclusion);
      assert.deepStrictEqual(JSON.parse(cases[0].review_summary), mix);
      await assert.rejects(closeReview(id), /不在复盘中/);
      assert.deepStrictEqual(reviewCases(id), cases);
    }
    const pending = reviewTask('W3-PENDING', ['accepted','pending']);
    const unresolved = await invoke('loop:generateDeviationSummary', pending);
    assert.deepStrictEqual([unresolved.rejected_count, unresolved.pending_count], [0,1]);
    assert.match(unresolved.overall_conclusion, /暂不能形成完整复盘结论/);
    assert.match(unresolved.deviations.find(row => row.recommendation_code === 'W3-PENDING-1').deviation_description, /尚未形成有效决策/);
    const pendingBefore = reviewFields(pending);
    await assert.rejects(closeReview(pending), /待决/);
    assert.deepStrictEqual(reviewFields(pending), pendingBefore);
    assert.deepStrictEqual(reviewCases(pending), []);
    const wrongState = reviewTask('W3-WRONG', ['accepted'], 'feedback_completed');
    await assert.rejects(closeReview(wrongState), /不在复盘中/);
    const allAccepted = reviewTask('W3-YES', ['accepted']);
    db.prepare("UPDATE analysis_tasks SET expert_note='prior note' WHERE id=?").run(allAccepted);
    db.prepare('UPDATE recommendations SET final_execution_value=0 WHERE task_id=?').run(allAccepted);
    const onlyDecision = await closeReview(allAccepted);
    assert.match(onlyDecision.deviation_summary.deviations[0].deviation_description, /决策记录值: 0/);
    assert.strictEqual(reviewFields(allAccepted).expert_note, 'prior note');
    assert.strictEqual(onlyDecision.case_review_id, null);
    assert(onlyDecision.experience_drafts.length > 0);
    for (const draft of onlyDecision.experience_drafts) {
      assert.strictEqual(draft.success_signal, null);
      assert.doesNotMatch(draft.experience_body, /实际执行: 0/);
    }
    assert.deepStrictEqual(reviewCases(allAccepted), []);
    for (const [code, decisions] of [['W3-NO', ['rejected']], ['W3-NONE', []]]) {
      const id = reviewTask(code, decisions);
      assert.strictEqual((await closeReview(id)).case_review_id, null);
      assert.deepStrictEqual(reviewCases(id), []);
    }
    const atomic = reviewTask('W3-ATOMIC', ['accepted','rejected']);
    const beforeReview = reviewFields(atomic);
    let atFinalReviewAudit = false;
    auditRepository.writeAuditLog = function(entry) {
      if (entry.action_target_id === atomic && entry.action_code === 'REVIEW_COMPLETED' && JSON.parse(entry.detail_json || '{}').case_review_id) {
        atFinalReviewAudit = true;
        throw new Error('injected final review audit failure');
      }
      return originalAudit.call(auditRepository, entry);
    };
    try {
      await assert.rejects(closeReview(atomic), /injected final review audit failure/);
      assert.strictEqual(atFinalReviewAudit, true);
    } finally { auditRepository.writeAuditLog = originalAudit; }
    assert.deepStrictEqual(reviewFields(atomic), beforeReview);
    assert.deepStrictEqual(reviewCases(atomic), []);
    assert.strictEqual(Number(db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_target_type='analysis_task' AND action_target_id=? AND action_code='REVIEW_COMPLETED'").get(atomic).n), 0);
    console.log('PASS 03-B mixed, partial and pending decisions / no inferred success / no extra case / atomic rollback');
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
