import type Database from 'better-sqlite3';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import type { TaskFeatureContext } from './ml-task-feature-context';

type Row = Record<string, unknown>;
const object = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const map = (v: unknown): v is Row => object(v) && Object.keys(v).length > 0;
const numeric = (v: unknown): v is Record<string,number> => map(v) && Object.values(v).every(Number.isFinite);
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
const parse = (s: unknown): unknown => JSON.parse(String(s));
const real = (s: unknown) => s === 'IMPORTED' || s === 'REAL_PRODUCTION';

/** 只认这一轮定稿后的最后一笔实绩。旧库、丢失/被修改的摘要、管理标记、仅驳回或重开的任务不能补证。 */
export function readTaskFeedback(db: Database.Database, taskId: number, process: string) {
  if (!positive(taskId) || !process || process.trim() !== process) return null;
  try {
    const f = db.prepare(`SELECT f.*,t.data_origin AS task_origin,b.data_origin AS batch_origin
      FROM analysis_tasks t JOIN production_batches b ON b.id=t.production_batch_id AND b.process_code=t.process_code
      JOIN execution_feedbacks f ON f.id=(SELECT MAX(id) FROM execution_feedbacks WHERE task_id=t.id)
      WHERE t.id=? AND t.process_code=? AND t.task_type<>'scale_up_deduction' AND COALESCE(t.is_archived,0)=0
        AND t.task_status IN ('feedback_completed','reviewing','review_completed','archived')
        AND t.feedback_status='completed' AND f.feedback_status='completed' AND f.production_batch_id=b.id
        AND f.feedback_evidence_status='COMPLETE' AND f.abort_reason IS NULL
        AND f.data_origin NOT IN ('SYNTHETIC_DEMO','TEST_MANUAL')
        AND EXISTS (SELECT 1 FROM recommendations r WHERE r.task_id=t.id
          AND r.expert_decision_status IN ('accepted','partially_accepted')
          AND r.data_origin NOT IN ('SYNTHETIC_DEMO','TEST_MANUAL') AND (f.recommendation_id IS NULL OR r.id=f.recommendation_id))
        AND NOT EXISTS (SELECT 1 FROM recommendations r WHERE r.task_id=t.id AND
          (r.expert_decision_status IS NULL OR r.expert_decision_status NOT IN ('accepted','partially_accepted','rejected')))`)
      .get(taskId,process) as Row | undefined;
    if (!f || !real(f.task_origin) || !real(f.batch_origin) || !positive(f.id) || typeof f.production_batch_id !== 'string') return null;
    const w = db.prepare(`SELECT * FROM workflow_action_logs WHERE entity_type='task' AND entity_id=?
      AND action='submit_execution_feedback' ORDER BY id DESC LIMIT 1`).get(taskId) as Row | undefined;
    const d = db.prepare(`SELECT * FROM workflow_action_logs WHERE entity_type='task' AND entity_id=?
      AND (to_status IN ('draft','decision_finalized') OR from_status='archived') ORDER BY id DESC LIMIT 1`).get(taskId) as Row | undefined;
    if (!w || !d || !positive(d.id) || !positive(w.id) || d.id >= w.id || !positive(w.actor_user_id) || !positive(d.actor_user_id) ||
        d.action !== 'task_transition' || d.from_status !== 'awaiting_expert_decision' || d.to_status !== 'decision_finalized' ||
        w.from_status !== 'awaiting_feedback' || w.to_status !== 'feedback_completed' || w.actor_name !== f.feedback_user ||
        typeof w.actor_name !== 'string' || typeof w.note !== 'string' || !w.note) return null;
    if (![d.from_status, null].some(expected_status => contentSha256({
      task_id:taskId, to_status:d.to_status, expected_status, actor_user_id:d.actor_user_id,
    }) === d.content_sha256)) return null;
    const evidence = {
      task_id:taskId, production_batch_id:f.production_batch_id, execution_trajectory:parse(f.execution_trajectory_json),
      executed_at:f.executed_at, observation_started_at:f.observation_started_at, observation_ended_at:f.observation_ended_at,
      observation_window:parse(f.observation_window_json), operating_snapshot:parse(f.operating_snapshot_json),
      actual_quality:parse(f.actual_quality_json), actual_energy:parse(f.actual_energy_json),
      actual_revenue:f.actual_revenue, abort_reason:f.abort_reason, feedback_evidence_status:f.feedback_evidence_status,
    };
    const {actual_quality:quality,actual_energy:energy,execution_trajectory:trajectory} = evidence;
    if (!numeric(quality) || !numeric(energy) || !map(evidence.observation_window) || !map(evidence.operating_snapshot) ||
        !Array.isArray(trajectory) || !trajectory.length || !trajectory.every(x => object(x) && Number.isFinite(x.value)) ||
        !Number.isFinite(evidence.actual_revenue) ||
        ![f.executed_at,f.observation_started_at,f.observation_ended_at].every(s=>typeof s==='string' && Number.isFinite(Date.parse(s))) ||
        contentSha256(evidence) !== f.feedback_evidence_sha256) return null;
    const payload = contentSha256({...evidence, recommendation_id:f.recommendation_id, actor_user_id:w.actor_user_id,
      actual_execution_note:f.actual_execution_note, actual_result_summary:f.actual_result_summary, deviation_reason:f.deviation_reason,
      actual_values_json:f.actual_values_json, feedback_evidence_sha256:f.feedback_evidence_sha256});
    if (payload !== w.content_sha256) return null;
    const audits = db.prepare(`SELECT detail_json FROM audit_logs WHERE action_code='execution_feedback_submitted'
      AND action_target_type='task' AND action_target_id=? AND operator_name=?
      AND CASE WHEN json_valid(detail_json) THEN json_extract(detail_json,'$.feedback_id') END=? LIMIT 2`)
      .all(taskId,w.actor_name,f.id) as Row[];
    if (audits.length !== 1) return null;
    const audit = parse(audits[0].detail_json);
    if (!object(audit) || audit.payload_sha256 !== payload || audit.feedback_evidence_sha256 !== f.feedback_evidence_sha256 ||
        audit.request_sha256 !== contentSha256({task_id:taskId,idempotency_key:w.note}) ||
        audit.recommendation_id !== f.recommendation_id || audit.process_code !== process) return null;
    const values = f.actual_values_json == null ? {} : parse(f.actual_values_json);
    if (!object(values) || !Object.values(values).every(Number.isFinite)) return null;
    const actual: Record<string,number> = Object.create(null);
    for (const group of [values,quality,energy]) for (const [key,value] of Object.entries(group)) {
      if (typeof value !== 'number' || (key in actual && actual[key] !== value)) return null;
      actual[key] = value;
    }
    return {taskId,process,feedbackId:f.id,batch:f.production_batch_id,actual,quality,payload,
      predictionDigest:audit.prediction_digest,executedAt:String(f.executed_at),finalizedAt:String(d.created_at)};
  } catch { return null; }
}

type Feedback = NonNullable<ReturnType<typeof readTaskFeedback>>;

/** 准入仍由原质量闸门决定。这里只产生候选，不把用户填写的反馈当作独立核验。 */
export function feedbackSamplePolicy(fc: TaskFeatureContext, feedback: Feedback, balanceEligible: boolean) {
  const {grade,score} = fc.data_quality;
  if (fc.process_code !== feedback.process || !grade || !['A','B','C'].includes(grade) ||
      !Object.keys(fc.labels).length || Object.entries(fc.labels).some(([code,value]) =>
        !Number.isFinite(value) || !Object.prototype.hasOwnProperty.call(feedback.quality,code) || feedback.quality[code] !== value)) return null;
  // 沿用特征契约的实测质量分。没有质量标记时没有扣分项；有标记缺评分则不能推断。
  const quality = score === null && fc.dq_flag_count === 0 ? 1 : score;
  if (quality === null || !Number.isFinite(quality) || quality <= 0 || quality > 1) return null;
  const sampleClass = grade === 'A' && !balanceEligible ? 'B' : grade;
  return {
    _sample_class: sampleClass, _sample_weight: sampleClass === 'A' ? quality : Math.min(0.5, quality),
    _label_verification_status:'UNVERIFIED' as const, _quality_rule_version:'task-feedback-quality-v1',
    _feedback_id: feedback.feedbackId, _feedback_payload_sha256: feedback.payload,
  };
}

/** SQLite 池保留旧行供审计。对任务样本只允许本次已准入并重新核对的原始整行；不改直接导入样本。 */
export function matchingTaskSamples(pool: Row[], admitted: Row[]) {
  const allowed = new Set(admitted.map(s=>contentSha256(s)));
  const matched = new Set<string>();
  const result = pool.filter(row=>{
    if (row._source_kind !== 'task_context' && !Object.prototype.hasOwnProperty.call(row,'_task_id')) return true;
    const key = contentSha256(row);
    if (!allowed.has(key) || matched.has(key)) return false;
    matched.add(key);
    return true;
  });
  if (!matched.size || matched.size !== allowed.size) throw new Error('本次任务样本与有效训练池不一致，请重新核对反馈与质量依据');
  return result;
}
