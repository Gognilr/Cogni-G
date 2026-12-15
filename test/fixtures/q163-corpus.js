'use strict';

// 与主程序共用提交与状态迁移：不自行拼 COMPLETE/摘要/回执，也不强置 validated。
const { randomUUID } = require('node:crypto');

function prepareDecision(db, id, status = 'accepted') {
  const tid = id ?? Number(db.prepare(`INSERT INTO analysis_tasks
    (task_code,task_name,task_type,creator_name,target_summary,process_code)
    VALUES (?,'Q163','current_optimization','Q163','Q163','Q163_A')`).run(randomUUID()).lastInsertRowid);
  const batch = 'Q163-' + tid;
  db.prepare("UPDATE analysis_tasks SET production_batch_id=?,task_status='awaiting_expert_decision' WHERE id=?")
    .run(batch, tid);
  const rid = Number(db.prepare(`INSERT INTO recommendations
    (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,
     action_target_code,action_target_name,action_direction,expert_decision_status,final_execution_value)
    VALUES (?,?,'parameter_adjustment','quality','Q163','process_parameter','q163_field','Q163','increase',?,0)`)
    .run(tid, randomUUID(), status).lastInsertRowid);
  return { tid, rid, batch };
}

function submitFeedback({ tid, rid, batch }, overrides = {}) {
  const { executionFeedbackWorkflowService } = require('../../dist/services/execution-feedback-workflow-service');
  const executed = '2026-09-01T08:00:00Z';
  return executionFeedbackWorkflowService.submit({
    task_id: tid, recommendation_id: rid, production_batch_id: batch,
    actual_result_summary: 'Q163', actual_values_json: '{"q163_field":0}',
    execution_trajectory: [{ at: executed, field_code: 'q163_field', value: 0 }],
    executed_at: executed, observation_started_at: executed, observation_ended_at: '2026-09-01T09:00:00Z',
    observation_window: { minutes: 60 }, operating_snapshot: { q163_field: 0 },
    actual_quality: { quality: 0 }, actual_energy: { energy: 0 }, actual_revenue: 0,
    ...overrides,
  }, { userId: null, name: 'Q163', role: 'operator' }).feedback;
}

function finalize(tid) {
  const { taskStateMachine } = require('../../dist/services/task-state-machine');
  if (!taskStateMachine.transition(tid, 'decision_finalized', 'Q163')) throw new Error('Q163 decision');
}

function qualify(db, id) {
  const prepared = prepareDecision(db, id);
  finalize(prepared.tid);
  if (submitFeedback(prepared).feedback_evidence_status !== 'COMPLETE') throw new Error('Q163 feedback');
  return prepared.tid;
}

module.exports = { prepareDecision, finalize, submitFeedback, qualify };
