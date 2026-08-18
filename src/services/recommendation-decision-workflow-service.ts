import { getDatabase } from '../main/database';
import { recommendationRepository } from '../repositories/recommendation-repository';
import { ruleRepository } from '../repositories/rule-repository';
import { stableContentSha256, WorkflowActor, workflowService } from './workflow-service';

export class DecisionWorkflowError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'DecisionWorkflowError';
  }
}

export interface DecisionInput {
  recommendation_id: number;
  expert_decision_status: 'accepted' | 'partially_accepted' | 'rejected';
  final_execution_value?: number | null;
  expert_feedback_note?: string | null;
  rejection_tags_json?: string | null;
  /** 合成历史事实回放的业务发生时间；真实 UI 决策省略，默认当前时间。 */
  decision_at?: string | null;
  expected_decision_status?: string;
  idempotency_key?: string;
}

export interface DecisionResult {
  recommendation: NonNullable<ReturnType<typeof recommendationRepository.getRecommendationDetail>>;
  idempotent: boolean;
  idempotencyKey: string;
}

class RecommendationDecisionWorkflowService {
  decide(input: DecisionInput, actor: WorkflowActor): DecisionResult {
    const db = getDatabase();
    const expected = String(input.expected_decision_status || 'pending');
    const decisionAt = input.decision_at == null ? undefined : String(input.decision_at).trim() || undefined;
    if (decisionAt && !Number.isFinite(Date.parse(decisionAt))) {
      throw new DecisionWorkflowError('INVALID_PARAM', 'decision_at 必须是有效时间');
    }
    const payload = {
      recommendation_id: input.recommendation_id,
      expert_decision_status: input.expert_decision_status,
      final_execution_value: input.final_execution_value == null ? null : input.final_execution_value,
      expert_feedback_note: String(input.expert_feedback_note || '').trim() || null,
      rejection_tags_json: input.rejection_tags_json || null,
      decision_at: decisionAt || null,
      expected_decision_status: expected,
      actor_user_id: actor.userId == null ? null : actor.userId,
    };
    const payloadHash = stableContentSha256(payload);
    const idempotencyKey = String(input.idempotency_key || `decision:${input.recommendation_id}:${payloadHash}`).trim();
    if (!idempotencyKey) throw new DecisionWorkflowError('INVALID_PARAM', 'idempotency_key 不能为空');

    return db.transaction((): DecisionResult => {
      const current = recommendationRepository.getRecommendationDetail(input.recommendation_id);
      if (!current) throw new DecisionWorkflowError('NOT_FOUND', '建议不存在');
      const prior = db.prepare(`SELECT content_sha256 FROM workflow_action_logs
        WHERE entity_type='recommendation' AND entity_id=? AND action='expert_decision' AND note=?
        ORDER BY id DESC LIMIT 1`).get(input.recommendation_id, idempotencyKey) as { content_sha256: string | null } | undefined;
      if (prior) {
        if (prior.content_sha256 !== payloadHash) throw new DecisionWorkflowError('IDEMPOTENCY_CONFLICT', '同一幂等键对应不同决策内容');
        return { recommendation: current, idempotent: true, idempotencyKey };
      }
      if (current.expert_decision_status !== expected) {
        throw new DecisionWorkflowError('STATE_CONFLICT', `建议状态已由 ${expected} 变为 ${current.expert_decision_status}`);
      }
      let decided: typeof current | null = null;
      workflowService.transition({
        entityType: 'recommendation', entityId: input.recommendation_id, action: 'expert_decision',
        fromStatus: current.expert_decision_status, toStatus: input.expert_decision_status,
        actor, note: idempotencyKey, content: payload, createdAt: decisionAt || null,
        update: () => {
          decided = recommendationRepository.decideRecommendation(input.recommendation_id, {
            expert_decision_status: input.expert_decision_status as any,
            final_execution_value: input.final_execution_value == null ? undefined : input.final_execution_value,
            expert_feedback_note: input.expert_feedback_note == null ? undefined : input.expert_feedback_note,
            rejection_tags_json: input.rejection_tags_json,
            updated_at: decisionAt,
          }, expected);
        },
      });
      if (!decided) throw new DecisionWorkflowError('STATE_CONFLICT', '建议决策未落库');
      return { recommendation: decided, idempotent: false, idempotencyKey };
    })();
  }

  /**
   * P5-3：由正式建议决策路径共享的驳回沉淀入口。
   *
   * IPC 和合成数据工厂都必须走这里，避免一边通过工作流落库、一边绕过工作流
   * 直接拼 constraint_rules。RuleRepository 负责指纹去重、来源标记和草稿落库。
   */
  sedimentRejectionDrafts(limit = 20): number {
    const patterns = recommendationRepository.aggregateRejectionPatterns(limit);
    return ruleRepository.checkAndSeedRejectionDrafts(patterns);
  }

  decideBatch(inputs: DecisionInput[], actor: WorkflowActor): {
    total: number; succeeded: number; failed: number;
    results: Array<{ recommendation_id: number; ok: boolean; idempotent?: boolean; errorCode?: string; errorMsg?: string }>;
  } {
    const results = inputs.map(input => {
      try {
        const result = this.decide(input, actor);
        return { recommendation_id: input.recommendation_id, ok: true, idempotent: result.idempotent };
      } catch (error) {
        const err = error as Error & { errorCode?: string };
        return { recommendation_id: input.recommendation_id, ok: false, errorCode: err.errorCode || 'DECISION_FAILED', errorMsg: err.message };
      }
    });
    return { total: results.length, succeeded: results.filter(x => x.ok).length, failed: results.filter(x => !x.ok).length, results };
  }
}

export const recommendationDecisionWorkflowService = new RecommendationDecisionWorkflowService();
