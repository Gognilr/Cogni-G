'use strict';
// 仅合成回执和内存 SQL；不调用模型、训练或外部连接。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { contentSha256: sha } = require('../dist/shared/contracts/canonical-hash');
const { readTaskFeedback, feedbackSamplePolicy, matchingTaskSamples } = require('../dist/services/task-feedback-evidence');
const { readTaskPredictionDetail, pinTaskPrediction } = require('../dist/services/task-prediction-detail');

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.transaction = fn=>()=>{db.exec('SAVEPOINT r'); try {return fn();} finally {db.exec('RELEASE r');}};
  const at = '2025-01-01T00:00:00Z';
  db.exec(`
    CREATE TABLE analysis_tasks(id,process_code,production_batch_id,task_status,task_type,data_origin,feedback_status,is_archived);
    INSERT INTO analysis_tasks VALUES(1,'P','B','feedback_completed','current_optimization','IMPORTED','completed',0);
    CREATE TABLE production_batches(id,process_code,data_origin);
    INSERT INTO production_batches VALUES('B','P','IMPORTED');
    CREATE TABLE recommendations(id,task_id,expert_decision_status,data_origin);
    INSERT INTO recommendations VALUES(2,1,'accepted','IMPORTED'),(3,1,'rejected','IMPORTED');
    CREATE TABLE field_dictionary(field_code,process_code,unit);
    INSERT INTO field_dictionary VALUES('Y','P','u');
    CREATE TABLE workflow_action_logs(id,entity_type,entity_id,action,from_status,to_status,actor_name,actor_user_id,note,content_sha256,created_at);
    CREATE TABLE audit_logs(action_code,action_target_type,action_target_id,operator_name,detail_json);
    CREATE TABLE ml_prediction_results(id,task_id,prediction_json,model_version,computed_at,shap_json,anomaly_flags_json);
    CREATE TABLE prediction_observations(task_id,created_at,target_field_code,predicted_value,batch_id,model_registry_id,purpose,data_origin);
    INSERT INTO prediction_observations VALUES (1,'${at}','Y',2,'B',5,'ANALYSIS','IMPORTED');
    CREATE TABLE ml_model_registry(id,process_code,training_run_id,training_run_evidence_id);
    INSERT INTO ml_model_registry VALUES(5,'P','r1',9);
    CREATE TABLE model_training_runs(id,process_code,training_run_id,lineage_status,status);
    INSERT INTO model_training_runs VALUES(9,'P','r1','active','validated');
    CREATE TABLE execution_feedbacks(id,task_id,production_batch_id,feedback_status,feedback_evidence_status,abort_reason,
      data_origin,feedback_user,recommendation_id,execution_trajectory_json,executed_at,observation_started_at,observation_ended_at,
      observation_window_json,operating_snapshot_json,actual_quality_json,actual_energy_json,actual_revenue,feedback_evidence_sha256,
      actual_result_summary,actual_execution_note,deviation_reason,actual_values_json,sample_class,sample_weight);`);
  db.prepare("INSERT INTO ml_prediction_results VALUES (7,1,?,'r1',?,'[]','[]')").run(JSON.stringify({
    source:'xgboost',predictions:[{field_code:'Y',unit:'u',predicted_value:2}]}),at);
  const e={task_id:1,production_batch_id:'B',execution_trajectory:[{field_code:'X',at,value:0,unit:null}],executed_at:at,
    observation_started_at:at,observation_ended_at:at,observation_window:{start:at,end:at},operating_snapshot:{X:0},
    actual_quality:{Y:0},actual_energy:{E:0},actual_revenue:0,abort_reason:null,feedback_evidence_status:'COMPLETE'};
  const actual=JSON.stringify({Y:0});
  const payload=sha({...e,actor_user_id:1,recommendation_id:2,actual_execution_note:null,actual_result_summary:'synthetic',
    deviation_reason:null,actual_values_json:actual,feedback_evidence_sha256:sha(e)});
  db.prepare(`INSERT INTO execution_feedbacks VALUES(4,1,'B','completed','COMPLETE',NULL,'IMPORTED','fixture',2,
    ?,?,?,?,?,?,?,?,0,?,'synthetic',NULL,NULL,?,'C',2)`).run(JSON.stringify(e.execution_trajectory),at,at,at,
      JSON.stringify(e.observation_window),JSON.stringify(e.operating_snapshot),JSON.stringify(e.actual_quality),
      JSON.stringify(e.actual_energy),sha(e),actual);
  const add = db.prepare("INSERT INTO workflow_action_logs VALUES (?,'task',1,?,?,?,'fixture',1,'key',?,'2025-01-01 00:01:00')");
  add.run(1,'task_transition','awaiting_expert_decision','decision_finalized',
    sha({task_id:1,to_status:'decision_finalized',expected_status:'awaiting_expert_decision',actor_user_id:1}));
  add.run(2,'submit_execution_feedback','awaiting_feedback','feedback_completed',payload);
  const pin = pinTaskPrediction(db,1);
  assert.ok(pin);
  db.prepare("INSERT INTO audit_logs VALUES ('execution_feedback_submitted','task',1,'fixture',?)").run(JSON.stringify({
    process_code:'P',prediction_digest:pin,feedback_id:4,recommendation_id:2,feedback_evidence_sha256:sha(e),
    payload_sha256:payload,request_sha256:sha({task_id:1,idempotency_key:'key'})}));
  return db;
}

test('Q027 同任务同工艺同训练版本绑定到原回执，实绩为零，仅读出差值；不接收后补预测或旧全局值',t=>{
  const db=fixture(t);
  const before=db.prepare('SELECT total_changes() n').get().n;
  const row=readTaskPredictionDetail(db,1);
  assert.equal(row.targets[0].point,2);
  assert.deepEqual(row.feedback_comparison,{feedback_id:4,observations:[{code:'Y',actual:0,delta:-2}]});
  assert.equal(db.prepare('SELECT total_changes() n').get().n,before);
  for(const sql of ["UPDATE ml_prediction_results SET model_version='r2'",
    "UPDATE ml_prediction_results SET id=12", "UPDATE prediction_observations SET predicted_value=0",
    "UPDATE prediction_observations SET purpose='SHADOW'", "UPDATE ml_model_registry SET process_code='P2'",
    "UPDATE model_training_runs SET lineage_status='revoked'", "UPDATE field_dictionary SET unit='other'",
    "UPDATE audit_logs SET detail_json=json_remove(detail_json,'$.prediction_digest')"]) {
    db.exec('SAVEPOINT change; '+sql);
    assert.equal(readTaskPredictionDetail(db,1).feedback_comparison,undefined,sql);
    db.exec('ROLLBACK TO change; RELEASE change');
  }
});

test('Q028 定稿和实际反馈两端同时复核；人工标记、历史 A、驳回数不授予已验证状态',t=>{
  const db=fixture(t);
  const current=()=>readTaskFeedback(db,1,'P');
  const fc={process_code:'P',labels:{Y:0},dq_flag_count:2,data_quality:{grade:'A',score:0.85}};
  const policy=feedbackSamplePolicy(fc,current(),true);
  assert.equal(policy._sample_weight,0.85);
  assert.equal(policy._label_verification_status,'UNVERIFIED');
  assert.equal(feedbackSamplePolicy(fc,current(),false)._sample_weight,0.5);
  assert.equal(feedbackSamplePolicy({...fc,labels:{Y:1}},current(),true),null);
  db.exec("UPDATE execution_feedbacks SET sample_class='A',sample_weight=1; DELETE FROM recommendations WHERE id=3");
  assert.deepEqual(feedbackSamplePolicy(fc,current(),true),policy);
  for(const sql of ["DELETE FROM workflow_action_logs WHERE id=1","UPDATE recommendations SET expert_decision_status='rejected'",
    "UPDATE execution_feedbacks SET actual_quality_json='{}'","UPDATE execution_feedbacks SET feedback_evidence_status='PARTIAL'",
    "UPDATE execution_feedbacks SET abort_reason='aborted'","UPDATE analysis_tasks SET task_type='scale_up_deduction'",
    "UPDATE analysis_tasks SET production_batch_id='other'","UPDATE analysis_tasks SET is_archived=1",
    "UPDATE production_batches SET process_code='P2'","UPDATE audit_logs SET detail_json='{}'"]) {
    db.exec('SAVEPOINT change; '+sql);
    assert.equal(current(),null,sql);
    db.exec('ROLLBACK TO change; RELEASE change');
  }
  const sample={...policy,_source_kind:'task_context',_task_id:1,Y:0};
  const old={...sample,_sample_weight:2,_label_verification_status:'VERIFIED'};
  const other={_source_kind:'historian',Y:1};
  assert.deepEqual(matchingTaskSamples([old,other,sample,sample,{_task_id:3,Y:1}],[sample]),[other,sample]);
  assert.throws(()=>matchingTaskSamples([old,other],[sample]),/不一致/);
});
