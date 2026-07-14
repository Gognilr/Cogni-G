import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { recommendationRepository } from '../repositories/recommendation-repository';
import { biasCorrectionService } from './bias-correction-service';
import { closedLoopService, ExperienceDraft } from './closed-loop-service';
import { stableContentSha256, WorkflowActor, workflowService } from './workflow-service';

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
  /** 客户端重试标识；相同键只能提交相同的业务载荷。 */
  idempotency_key?: string;
  /** 乐观并发前置状态；未传时保持兼容既有 decision_finalized/awaiting_feedback 入口。 */
  expected_task_status?: 'decision_finalized' | 'awaiting_feedback';
}

export interface SubmitExecutionFeedbackResult {
  feedback: ReturnType<typeof recommendationRepository.saveExecutionFeedback>;
  experienceCandidates: ExperienceDraft[];
  taskStatus: 'feedback_completed';
  idempotent: boolean;
  payloadHash: string;
}

interface TaskRow { id: number; task_status: string; }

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

class ExecutionFeedbackWorkflowService {
  submit(input: SubmitExecutionFeedbackInput, actor: WorkflowActor): SubmitExecutionFeedbackResult {
    const db = getDatabase();
    const summary = String(input.actual_result_summary || '').trim();
    if (!summary) throw new FeedbackWorkflowError('INVALID_PARAM', '实际结果摘要不能为空');
    const actualValuesJson = normalizeActualValues(input.actual_values_json);
    const expectedTaskStatus = input.expected_task_status == null ? null : String(input.expected_task_status);
    if (expectedTaskStatus !== null && expectedTaskStatus !== 'decision_finalized' && expectedTaskStatus !== 'awaiting_feedback') {
      throw new FeedbackWorkflowError('INVALID_PARAM', 'expected_task_status 不合法');
    }
    const normalized = {
      task_id: input.task_id,
      recommendation_id: input.recommendation_id == null ? null : input.recommendation_id,
      actual_execution_note: String(input.actual_execution_note || '').trim() || null,
      actual_result_summary: summary,
      deviation_reason: String(input.deviation_reason || '').trim() || null,
      actual_values_json: actualValuesJson || null,
      actor_user_id: actor.userId == null ? null : actor.userId,
    };
    const payloadHash = stableContentSha256(normalized);
    const idempotencyKey = String(input.idempotency_key || `feedback:${input.task_id}:${payloadHash}`).trim();
    if (!idempotencyKey) throw new FeedbackWorkflowError('INVALID_PARAM', 'idempotency_key 不能为空');

    return db.transaction((): SubmitExecutionFeedbackResult => {
      const task = db.prepare('SELECT id, task_status FROM analysis_tasks WHERE id = ?').get(input.task_id) as TaskRow | undefined;
      if (!task) throw new FeedbackWorkflowError('NOT_FOUND', '任务不存在');

      const prior = db.prepare(`
        SELECT id, content_sha256 FROM workflow_action_logs
         WHERE entity_type = 'task' AND entity_id = ?
           AND action = 'submit_execution_feedback' AND note = ?
         ORDER BY id DESC LIMIT 1
      `).get(input.task_id, idempotencyKey) as { id: number; content_sha256: string | null } | undefined;
      if (prior) {
        if (prior.content_sha256 !== payloadHash) {
          throw new FeedbackWorkflowError('IDEMPOTENCY_CONFLICT', '同一幂等键对应不同反馈内容');
        }
        const feedback = db.prepare('SELECT * FROM execution_feedbacks WHERE task_id = ? ORDER BY id DESC LIMIT 1')
          .get(input.task_id) as ReturnType<typeof recommendationRepository.saveExecutionFeedback> | undefined;
        if (!feedback) throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', '幂等日志存在但反馈记录缺失');
        return {
          feedback,
          experienceCandidates: closedLoopService.generateExperienceDrafts(input.task_id),
          taskStatus: 'feedback_completed', idempotent: true, payloadHash,
        };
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

      let feedback!: ReturnType<typeof recommendationRepository.saveExecutionFeedback>;
      let candidates: ExperienceDraft[] = [];
      workflowService.transition({
        entityType: 'task', entityId: input.task_id, action: 'submit_execution_feedback',
        fromStatus: task.task_status, toStatus: 'feedback_completed', actor,
        content: normalized,
        note: idempotencyKey,
        update: tx => {
          feedback = recommendationRepository.saveExecutionFeedback({
            task_id: input.task_id,
            recommendation_id: input.recommendation_id == null ? undefined : input.recommendation_id,
            actual_execution_note: normalized.actual_execution_note || undefined,
            actual_result_summary: summary,
            deviation_reason: normalized.deviation_reason || undefined,
            feedback_user: actor.name,
            actual_values_json: actualValuesJson,
          });
          biasCorrectionService.recomputeAndStoreBias(input.task_id, actualValuesJson);
          candidates = closedLoopService.generateExperienceDrafts(input.task_id);
          const moved = tx.prepare(`UPDATE analysis_tasks
              SET task_status = 'feedback_completed', feedback_status = 'completed', updated_at = ?
              WHERE id = ? AND task_status = ?`)
            .run(new Date().toISOString(), input.task_id, task.task_status);
          if (moved.changes !== 1) throw new FeedbackWorkflowError('WORKFLOW_CONFLICT', '任务状态已变化，请刷新后重试');
          auditRepository.writeAuditLog({
            action_code: 'execution_feedback_submitted', action_target_type: 'task',
            action_target_id: input.task_id, operator_name: actor.name,
            detail_json: JSON.stringify({ feedback_id: feedback.id, recommendation_id: normalized.recommendation_id, payload_sha256: payloadHash }),
          });
        },
      });
      return { feedback, experienceCandidates: candidates, taskStatus: 'feedback_completed', idempotent: false, payloadHash };
    })();
  }
}

export const executionFeedbackWorkflowService = new ExecutionFeedbackWorkflowService();
