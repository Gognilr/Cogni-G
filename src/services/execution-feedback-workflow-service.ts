import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { recommendationRepository } from '../repositories/recommendation-repository';
import { biasCorrectionService } from './bias-correction-service';
import { experienceDraftService, type PersistedExperienceDraft } from './experience-draft-service';
import { stableContentSha256, WorkflowActor, workflowService } from './workflow-service';
import { TaskStatus } from '../shared/enums';
import { taskStateMachine } from './task-state-machine';

export class FeedbackWorkflowError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'FeedbackWorkflowError';
  }
}

export interface SubmitExecutionFeedbackInput {
  task_id: number;
  recommendation_id?: number | null;
  actual_execution_note?: string | null;
  actual_result_summary: string;
  deviation_reason?: string | null;
  actual_values_json?: string;
  /** I7：结构化实际执行轨迹与观察证据。 */
  execution_trajectory?: Array<{ at: string; field_code: string; value: number; unit?: string | null }>;
  executed_at?: string | null;
  observation_started_at?: string | null;
  observation_ended_at?: string | null;
  observation_window?: Record<string, unknown> | null;
  production_batch_id?: string | null;
  operating_snapshot?: Record<string, unknown> | null;
  actual_quality?: Record<string, number> | null;
  actual_energy?: Record<string, number> | null;
  actual_revenue?: number | null;
  abort_reason?: string | null;
  /** 客户端重试标识；相同键只能提交相同的业务载荷。 */
  idempotency_key?: string;
  /** 乐观并发前置状态；未传时保持兼容既有 decision_finalized/awaiting_feedback 入口。 */
  expected_task_status?: 'decision_finalized' | 'awaiting_feedback';
}

export interface SubmitExecutionFeedbackResult {
  feedback: ReturnType<typeof recommendationRepository.saveExecutionFeedback>;
  /** V6.8 H14：已落库、仍待确认的经验草稿（带库内 draft_id）；放大推演任务恒为空。 */
  experienceCandidates: PersistedExperienceDraft[];
  taskStatus: 'feedback_completed';
  idempotent: boolean;
  payloadHash: string;
}

interface TaskRow { id: number; is_archived: number; task_status: string; production_batch_id: string | null; process_code: string | null; }

function normalizeActualValues(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch {
    throw new FeedbackWorkflowError('INVALID_PARAM', 'actual_values_json 必须是合法 JSON');
  }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
    throw new FeedbackWorkflowError('INVALID_PARAM', 'actual_values_json 必须是字段值对象');
  }
  const normalized: Record<string, number> = {};
  for (const key of Object.keys(parsed as Record<string, unknown>).sort()) {
    const value = (parsed as Record<string, unknown>)[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new FeedbackWorkflowError('INVALID_PARAM', `实绩字段 ${key} 必须是有限数值`);
    }
    normalized[key] = value;
  }
  return Object.keys(normalized).length > 0 ? JSON.stringify(normalized) : undefined;
}

// Reject only a provably reversed end point. The start may include a pre-execution baseline.
// A mixed floating/local and offset timestamp has no shared clock; do not invent one here.
function endsBeforeExecution(end: string, execution: string): boolean {
  const shape = /^(\d{4}-\d\d-\d\d)[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/i;
  const a = shape.exec(end);
  const b = shape.exec(execution);
  if (!a || !b || !!a[2] !== !!b[2]) return false;
  // Date.parse alone normalizes non-existent calendar dates such as 30 February.
  if ([a[1], b[1]].some(day => new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) !== day)) return false;
  const time = (v: string) => Date.parse(v.replace(' ', 'T') + (a[2] ? '' : 'Z'));
  return time(end) < time(execution);
}

function normalizeTime(value: unknown, label: string, required = false): string | null {
  if (value == null || String(value).trim() === '') {
    if (required) throw new FeedbackWorkflowError('INVALID_PARAM', `${label} 不能为空`);
    return null;
  }
  const text = String(value).trim();
  if (!Number.isFinite(Date.parse(text))) throw new FeedbackWorkflowError('INVALID_PARAM', `${label} 必须是合法时间`);
  return text;
}

function normalizeNumericEvidence(raw: Record<string, number> | null | undefined, label: string): Record<string, number> {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new FeedbackWorkflowError('INVALID_PARAM', `${label} 必须是对象`);
  const out: Record<string, number> = {};
  for (const key of Object.keys(raw).sort()) {
    const name = key.trim();
    if (!name || typeof raw[key] !== 'number' || !Number.isFinite(raw[key])) {
      throw new FeedbackWorkflowError('INVALID_PARAM', `${label}.${name || '<empty>'} 必须是有限数值`);
    }
    out[name] = raw[key];
  }
  return out;
}

function normalizeObjectEvidence(raw: Record<string, unknown> | null | undefined, label: string): Record<string, unknown> {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new FeedbackWorkflowError('INVALID_PARAM', `${label} 必须是对象`);
  return raw;
}

function normalizeTrajectory(raw: SubmitExecutionFeedbackInput['execution_trajectory']): Array<{ at: string; field_code: string; value: number; unit: string | null }> {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > 2000) throw new FeedbackWorkflowError('INVALID_PARAM', 'execution_trajectory 必须是最多 2000 项的数组');
  return raw.map((item, index) => {
    const at = normalizeTime(item?.at, `execution_trajectory[${index}].at`, true)!;
    const fieldCode = String(item?.field_code || '').trim();
    if (!fieldCode) throw new FeedbackWorkflowError('INVALID_PARAM', `execution_trajectory[${index}].field_code 不能为空`);
    if (typeof item?.value !== 'number' || !Number.isFinite(item.value)) throw new FeedbackWorkflowError('INVALID_PARAM', `execution_trajectory[${index}].value 必须是有限数`);
    return { at, field_code: fieldCode, value: item.value, unit: String(item?.unit || '').trim() || null };
  });
}

/** 反馈可有多次登记；重提必须回到原提交的同一业务行，不能按任务取最近记录。
 * 仅使用同事务产生的审计回执定位。缺少唯一凭据（包括旧库缺回执）须待核，不猜。
 */
function originalFeedback(taskId: number, actorId: number | null, actorName: string,
  payloadHash: string, evidenceHash: string, keyHash: string) {
  const db = getDatabase();
  const conflict = (): never => {
    throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', '原反馈回执缺失、存在冲突或内容已变化，请核对记录');
  };
  const receipts = db.prepare(`
    SELECT detail_json FROM audit_logs
    WHERE action_code='execution_feedback_submitted' AND action_target_type='task'
      AND action_target_id=? AND operator_name=?
      AND CASE WHEN json_valid(detail_json) THEN json_extract(detail_json,'$.payload_sha256') END=?
      AND CASE WHEN json_valid(detail_json) THEN COALESCE(json_extract(detail_json,'$.request_sha256'),?) END=?
    LIMIT 2`).all(taskId, actorName, payloadHash, keyHash, keyHash) as Array<{ detail_json: string }>;
  if (receipts.length !== 1) return conflict();
  const receipt = JSON.parse(receipts[0].detail_json);
  if (!Number.isSafeInteger(receipt.feedback_id) || receipt.feedback_id < 1 ||
      receipt.feedback_evidence_sha256 !== evidenceHash) return conflict();
  const row = db.prepare('SELECT * FROM execution_feedbacks WHERE id=? AND task_id=?')
    .get(receipt.feedback_id, taskId) as Record<string, unknown> | undefined;
  if (!row || row.feedback_user !== actorName || row.recommendation_id !== receipt.recommendation_id ||
      row.feedback_evidence_sha256 !== evidenceHash) return conflict();
  // 不能只相信行上存的摘要；按首次提交协议从实际留存的各字段重建原载荷。
  try {
    const read = (key: string) => JSON.parse(String(row[key]));
    const replay = {
      task_id: row.task_id, recommendation_id: row.recommendation_id, actor_user_id: actorId,
      actual_execution_note: row.actual_execution_note, actual_result_summary: row.actual_result_summary,
      deviation_reason: row.deviation_reason, actual_values_json: row.actual_values_json,
      production_batch_id: row.production_batch_id, execution_trajectory: read('execution_trajectory_json'),
      executed_at: row.executed_at, observation_started_at: row.observation_started_at,
      observation_ended_at: row.observation_ended_at, observation_window: read('observation_window_json'),
      operating_snapshot: read('operating_snapshot_json'), actual_quality: read('actual_quality_json'),
      actual_energy: read('actual_energy_json'), actual_revenue: row.actual_revenue, abort_reason: row.abort_reason,
      feedback_evidence_status: row.feedback_evidence_status, feedback_evidence_sha256: row.feedback_evidence_sha256,
    };
    if (stableContentSha256(replay) !== payloadHash) return conflict();
  } catch { return conflict(); }
  return row as unknown as ReturnType<typeof recommendationRepository.saveExecutionFeedback>;
}

class ExecutionFeedbackWorkflowService {
  submit(input: SubmitExecutionFeedbackInput, actor: WorkflowActor): SubmitExecutionFeedbackResult {
    const db = getDatabase();
    const summary = String(input.actual_result_summary || '').trim();
    if (!summary) throw new FeedbackWorkflowError('INVALID_PARAM', '实际结果摘要不能为空');
    const actualValuesJson = normalizeActualValues(input.actual_values_json);
    const trajectory = normalizeTrajectory(input.execution_trajectory);
    const executedAt = normalizeTime(input.executed_at, 'executed_at');
    const observationStartedAt = normalizeTime(input.observation_started_at, 'observation_started_at');
    const observationEndedAt = normalizeTime(input.observation_ended_at, 'observation_ended_at');
    if (observationStartedAt && observationEndedAt && Date.parse(observationEndedAt) < Date.parse(observationStartedAt)) {
      throw new FeedbackWorkflowError('INVALID_PARAM', '观察窗结束时间不能早于开始时间');
    }
    const observationWindow = normalizeObjectEvidence(input.observation_window, 'observation_window');
    const productionBatchId = String(input.production_batch_id || '').trim() || null;
    const operatingSnapshot = normalizeObjectEvidence(input.operating_snapshot, 'operating_snapshot');
    const actualQuality = normalizeNumericEvidence(input.actual_quality, 'actual_quality');
    const actualEnergy = normalizeNumericEvidence(input.actual_energy, 'actual_energy');
    const actualRevenue = input.actual_revenue == null ? null : (typeof input.actual_revenue === 'number' && Number.isFinite(input.actual_revenue)
      ? input.actual_revenue : (() => { throw new FeedbackWorkflowError('INVALID_PARAM', 'actual_revenue 必须是有限数值'); })());
    const abortReason = String(input.abort_reason || '').trim() || null;
    const scopeTask = db.prepare('SELECT id, is_archived, task_status, production_batch_id, process_code FROM analysis_tasks WHERE id = ?').get(input.task_id) as TaskRow | undefined;
    if (!scopeTask) throw new FeedbackWorkflowError('NOT_FOUND', '任务不存在');
    if (productionBatchId && scopeTask.production_batch_id && productionBatchId !== scopeTask.production_batch_id) {
      throw new FeedbackWorkflowError('ENTITY_ACCESS_DENIED', '反馈批次与任务绑定批次不一致');
    }
    const completeEvidence = trajectory.length > 0 && !!executedAt && !!observationStartedAt && !!observationEndedAt
      && Object.keys(observationWindow).length > 0 && !!productionBatchId && Object.keys(operatingSnapshot).length > 0
      && Object.keys(actualQuality).length > 0 && Object.keys(actualEnergy).length > 0 && actualRevenue != null && !abortReason
      && !!scopeTask.production_batch_id && scopeTask.production_batch_id === productionBatchId;
    const feedbackEvidenceStatus: 'COMPLETE' | 'PARTIAL' = completeEvidence ? 'COMPLETE' : 'PARTIAL';
    const evidencePayload = {
      task_id: input.task_id, production_batch_id: productionBatchId, execution_trajectory: trajectory,
      executed_at: executedAt, observation_started_at: observationStartedAt, observation_ended_at: observationEndedAt,
      observation_window: observationWindow, operating_snapshot: operatingSnapshot,
      actual_quality: actualQuality, actual_energy: actualEnergy, actual_revenue: actualRevenue,
      abort_reason: abortReason, feedback_evidence_status: feedbackEvidenceStatus,
    };
    const feedbackEvidenceSha256 = stableContentSha256(evidencePayload);
    const expectedTaskStatus = input.expected_task_status == null ? null : String(input.expected_task_status);
    if (expectedTaskStatus !== null && expectedTaskStatus !== 'decision_finalized' && expectedTaskStatus !== 'awaiting_feedback') {
      throw new FeedbackWorkflowError('INVALID_PARAM', 'expected_task_status 不合法');
    }
    const normalized = {
      recommendation_id: input.recommendation_id == null ? null : input.recommendation_id,
      actual_execution_note: String(input.actual_execution_note || '').trim() || null,
      actual_result_summary: summary,
      deviation_reason: String(input.deviation_reason || '').trim() || null,
      actual_values_json: actualValuesJson || null,
      ...evidencePayload,
      feedback_evidence_sha256: feedbackEvidenceSha256,
      actor_user_id: actor.userId == null ? null : actor.userId,
    };
    const payloadHash = stableContentSha256(normalized);
    const idempotencyKey = String(input.idempotency_key || `feedback:${input.task_id}:${payloadHash}`).trim();
    if (!idempotencyKey) throw new FeedbackWorkflowError('INVALID_PARAM', 'idempotency_key 不能为空');
    const keyHash = stableContentSha256({ task_id: input.task_id, idempotency_key: idempotencyKey });

    return db.transaction((): SubmitExecutionFeedbackResult => {
      const task = db.prepare('SELECT id, is_archived, task_status, production_batch_id, process_code FROM analysis_tasks WHERE id = ?').get(input.task_id) as TaskRow | undefined;
      if (!task) throw new FeedbackWorkflowError('NOT_FOUND', '任务不存在');

      const priorLogs = db.prepare(`
        SELECT id, actor_user_id, actor_name, content_sha256 FROM workflow_action_logs
         WHERE entity_type = 'task' AND entity_id = ?
           AND action = 'submit_execution_feedback' AND note = ?
         LIMIT 2
      `).all(input.task_id, idempotencyKey) as Array<{ id: number; actor_user_id: number | null; actor_name: string; content_sha256: string | null }>;
      if (priorLogs.length > 1) throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', '反馈请求存在多条登记，请核对记录');
      const prior = priorLogs[0];
      if (prior) {
        if (prior.content_sha256 !== payloadHash) {
          throw new FeedbackWorkflowError('IDEMPOTENCY_CONFLICT', '同一幂等键对应不同反馈内容');
        }
        if (prior.actor_user_id !== normalized.actor_user_id) {
          throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', '反馈提交人不匹配');
        }
        const feedback = originalFeedback(input.task_id, prior.actor_user_id, prior.actor_name,
          payloadHash, feedbackEvidenceSha256, keyHash);
        return {
          feedback,
          experienceCandidates: experienceDraftService.listPendingForTask(input.task_id),
          taskStatus: 'feedback_completed', idempotent: true, payloadHash,
        };
      }

      // 精确的旧回执只读重放走上面的分支；新的业务写入必须复核当前在用状态与范围。
      if (task.is_archived || task.production_batch_id !== scopeTask.production_batch_id
          || task.process_code !== scopeTask.process_code) {
        throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', '任务已移入回收站或关联对象已改变，请刷新核对');
      }
      if (expectedTaskStatus !== null && task.task_status !== expectedTaskStatus) {
        throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', `任务状态已由 ${expectedTaskStatus} 变为 ${task.task_status}`);
      }
      if (task.task_status !== 'decision_finalized' && task.task_status !== 'awaiting_feedback') {
        throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', `任务状态 ${task.task_status} 不允许提交执行反馈`);
      }

      if (input.recommendation_id != null) {
        const rec = db.prepare('SELECT id, task_id, expert_decision_status FROM recommendations WHERE id = ?')
          .get(input.recommendation_id) as { id: number; task_id: number; expert_decision_status: string } | undefined;
        if (!rec) throw new FeedbackWorkflowError('NOT_FOUND', '建议不存在');
        if (rec.task_id !== input.task_id) throw new FeedbackWorkflowError('ENTITY_ACCESS_DENIED', '反馈任务与建议不属于同一任务');
        if (!rec.expert_decision_status || rec.expert_decision_status === 'pending') {
          throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', '建议尚未完成专家决策');
        }
      }
      const pending = db.prepare(`SELECT COUNT(*) AS n FROM recommendations
        WHERE task_id = ? AND (expert_decision_status IS NULL OR expert_decision_status = 'pending')`)
        .get(input.task_id) as { n: number };
      if (pending.n > 0) throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', '仍有建议尚未完成专家决策');

      if (completeEvidence && observationEndedAt && executedAt && endsBeforeExecution(observationEndedAt, executedAt)) {
        throw new FeedbackWorkflowError('INVALID_PARAM', '观察窗已在执行前结束，请核对执行时间和观察结束时间');
      }
      // “直接填反馈”仍是一个用户动作；两条合法边同属本次提交事务。
      if (task.task_status === TaskStatus.DECISION_FINALIZED &&
          !taskStateMachine.transition(input.task_id, TaskStatus.AWAITING_FEEDBACK, actor.name)) {
        throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', '任务状态已变化，请刷新后重试');
      }
      let feedback!: ReturnType<typeof recommendationRepository.saveExecutionFeedback>;
      let candidates: PersistedExperienceDraft[] = [];
      workflowService.transition({
        entityType: 'task', entityId: input.task_id, action: 'submit_execution_feedback',
        fromStatus: TaskStatus.AWAITING_FEEDBACK, toStatus: TaskStatus.FEEDBACK_COMPLETED, actor,
        content: normalized,
        note: idempotencyKey,
        update: tx => {
          feedback = recommendationRepository.saveExecutionFeedback({
            task_id: input.task_id,
            recommendation_id: input.recommendation_id == null ? undefined : input.recommendation_id,
            actual_execution_note: normalized.actual_execution_note || undefined,
            actual_result_summary: summary,
            deviation_reason: normalized.deviation_reason || undefined,
            feedback_user: actor.name.trim(),
            actual_values_json: actualValuesJson,
            execution_trajectory_json: JSON.stringify(trajectory),
            executed_at: executedAt || undefined,
            observation_started_at: observationStartedAt || undefined,
            observation_ended_at: observationEndedAt || undefined,
            observation_window_json: JSON.stringify(observationWindow),
            production_batch_id: productionBatchId || undefined,
            operating_snapshot_json: JSON.stringify(operatingSnapshot),
            actual_quality_json: JSON.stringify(actualQuality),
            actual_energy_json: JSON.stringify(actualEnergy),
            actual_revenue: actualRevenue,
            abort_reason: abortReason || undefined,
            feedback_evidence_status: feedbackEvidenceStatus,
            feedback_evidence_sha256: feedbackEvidenceSha256,
          });
          if (!taskStateMachine.transition(input.task_id, TaskStatus.FEEDBACK_COMPLETED, actor.name)) {
            throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', '任务状态已变化，请刷新后重试');
          }
          const marked = tx.prepare(`UPDATE analysis_tasks SET feedback_status = 'completed'
            WHERE id = ? AND task_status = ?`).run(input.task_id, TaskStatus.FEEDBACK_COMPLETED);
          if (marked.changes !== 1) throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', '任务状态已变化，请刷新后重试');
          const predictionDigest = biasCorrectionService.recomputeAndStoreBias(input.task_id, actualValuesJson);
          candidates = experienceDraftService.persistForTask(input.task_id);
          auditRepository.writeAuditLog({
            action_code: 'execution_feedback_submitted', action_target_type: 'task',
            action_target_id: input.task_id, operator_name: actor.name.trim(),
            detail_json: JSON.stringify({ process_code:task.process_code, prediction_digest:predictionDigest,
              feedback_id: feedback.id, recommendation_id: normalized.recommendation_id, request_sha256: keyHash, payload_sha256: payloadHash, feedback_evidence_status: feedbackEvidenceStatus, feedback_evidence_sha256: feedbackEvidenceSha256 }),
          });
        },
      });
      return { feedback, experienceCandidates: candidates, taskStatus: 'feedback_completed', idempotent: false, payloadHash };
    })();
  }
}

export const executionFeedbackWorkflowService = new ExecutionFeedbackWorkflowService();
