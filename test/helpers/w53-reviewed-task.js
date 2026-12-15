'use strict';

// 仅供 J29 内存库 / S4X 临时库。为样本装配器造最小、可重算摘要的定稿和实绩；
// 不伪造化验/模型证明，不写 VERIFIED，不构造质量准入结果。
function addSyntheticFeedback(db,{id,recId,actorId,process,batch,quality,sha,audit}) {
  const at='2026-01-01T00:00:00Z',actor='W53 fixture',note='W53:feedback:'+id;
  const evidence={task_id:id,production_batch_id:batch,execution_trajectory:[{field_code:'fixture_X',value:0,unit:null,at}],
    executed_at:at,observation_started_at:at,observation_ended_at:at,observation_window:{start:at,end:at},
    operating_snapshot:{fixture_X:0},actual_quality:quality,actual_energy:{fixture_E:0},actual_revenue:0,
    abort_reason:null,feedback_evidence_status:'COMPLETE'};
  const feedback_evidence_sha256=sha(evidence);
  const content={...evidence,recommendation_id:recId,actual_execution_note:null,actual_result_summary:'fixture',
    deviation_reason:null,actual_values_json:JSON.stringify(quality),feedback_evidence_sha256,actor_user_id:actorId};
  const feedbackId=Number(db.prepare(`INSERT INTO execution_feedbacks
    (task_id,recommendation_id,feedback_status,actual_result_summary,feedback_user,actual_values_json,
     execution_trajectory_json,executed_at,observation_started_at,observation_ended_at,observation_window_json,
     production_batch_id,operating_snapshot_json,actual_quality_json,actual_energy_json,actual_revenue,
     feedback_evidence_status,feedback_evidence_sha256,data_origin,sample_class,sample_weight)
    VALUES (?,?,'completed','fixture',?,?,?,?,?,?,?,?,?,?,?,0,'COMPLETE',?,'IMPORTED','A',1.2)`)
    .run(id,recId,actor,content.actual_values_json,JSON.stringify(evidence.execution_trajectory),at,at,at,
      JSON.stringify(evidence.observation_window),batch,JSON.stringify(evidence.operating_snapshot),
      JSON.stringify(quality),JSON.stringify(evidence.actual_energy),feedback_evidence_sha256).lastInsertRowid);
  const event=db.prepare(`INSERT INTO workflow_action_logs
    (entity_type,entity_id,action,from_status,to_status,actor_name,actor_user_id,note,content_sha256,created_at)
    VALUES ('task',?,?,?,?,?,?,?,?,'2026-01-01 00:01:00')`);
  event.run(id,'task_transition','awaiting_expert_decision','decision_finalized',actor,actorId,'W53:final:'+id,
    sha({task_id:id,to_status:'decision_finalized',expected_status:'awaiting_expert_decision',actor_user_id:actorId}));
  event.run(id,'submit_execution_feedback','awaiting_feedback','feedback_completed',actor,actorId,note,sha(content));
  audit({action_code:'execution_feedback_submitted',action_target_type:'task',action_target_id:id,operator_name:actor,
    detail_json:JSON.stringify({process_code:process,prediction_digest:null,feedback_id:feedbackId,
      recommendation_id:recId,feedback_evidence_status:'COMPLETE',feedback_evidence_sha256,
      payload_sha256:sha(content),request_sha256:sha({task_id:id,idempotency_key:note})})});
}

function prepareJ29(db,sha) {
  db.exec(`ALTER TABLE analysis_tasks ADD COLUMN data_origin TEXT DEFAULT 'IMPORTED';
    ALTER TABLE analysis_tasks ADD COLUMN task_status TEXT DEFAULT 'archived';
    ALTER TABLE analysis_tasks ADD COLUMN feedback_status TEXT DEFAULT 'completed';
    ALTER TABLE analysis_tasks ADD COLUMN is_archived INTEGER DEFAULT 0;
    ALTER TABLE task_product_result_values ADD COLUMN unit TEXT DEFAULT 'ppm';
    ALTER TABLE production_batches ADD COLUMN data_origin TEXT DEFAULT 'IMPORTED';
    CREATE TABLE batch_process_windows(id,batch_id,process_code,window_start,window_end,confidence);
    CREATE TABLE data_usage_links(lineage_id,consumer_type,consumer_id,purpose);
    CREATE TABLE data_lineage_records(id,import_batch_id);
    CREATE TABLE recommendations(id,task_id,expert_decision_status,data_origin);
    INSERT INTO recommendations VALUES (91,9,'accepted','IMPORTED');
    CREATE TABLE execution_feedbacks(id INTEGER PRIMARY KEY,task_id,recommendation_id,feedback_status,actual_result_summary,
      feedback_user,actual_values_json,execution_trajectory_json,executed_at,observation_started_at,observation_ended_at,
      observation_window_json,production_batch_id,operating_snapshot_json,actual_quality_json,actual_energy_json,
      actual_revenue,feedback_evidence_status,feedback_evidence_sha256,data_origin,sample_class,sample_weight,
      actual_execution_note,deviation_reason,abort_reason);
    CREATE TABLE workflow_action_logs(id INTEGER PRIMARY KEY,entity_type,entity_id,action,from_status,to_status,
      actor_name,actor_user_id,note,content_sha256,created_at);
    CREATE TABLE audit_logs(action_code,action_target_type,action_target_id,operator_name,detail_json);`);
  return ()=>addSyntheticFeedback(db,{id:9,recId:91,actorId:23,process:'fcc',batch:'batch',quality:{quality:40},sha,
    audit:r=>db.prepare('INSERT INTO audit_logs VALUES(?,?,?,?,?)').run(r.action_code,r.action_target_type,
      r.action_target_id,r.operator_name,r.detail_json)});
}

module.exports={addSyntheticFeedback,prepareJ29};
