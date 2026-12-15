import { normalizeRejectionTags } from '../shared/contracts/rejection-reasons';
import { auditRepository } from '../repositories/audit-repository';
import { productionActionAdmission } from './pinned-production-evidence';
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

// 所有入口只按数据库中的建议、字典和提出时基准校核。空值是未指定批准值，不能换成 0。
function validateApproval(current: DecisionResult['recommendation'], input: DecisionInput): void {
  const value = input.final_execution_value;
  if (input.expert_decision_status === 'rejected') {
    if (value != null) throw new DecisionWorkflowError('INVALID_PARAM', '驳回建议不能同时记录批准值');
    return;
  }
  if (input.expert_decision_status !== 'accepted' && input.expert_decision_status !== 'partially_accepted') {
    throw new DecisionWorkflowError('INVALID_PARAM', '无效的决策状态');
  }
  if (value == null) return;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DecisionWorkflowError('INVALID_PARAM', '批准值必须是有限数值');
  }
  const check = (lo: number | null, hi: number | null, label: string) => {
    if ((lo != null && (!Number.isFinite(lo) || value < lo)) ||
        (hi != null && (!Number.isFinite(hi) || value > hi))) {
      throw new DecisionWorkflowError('APPROVAL_OUT_OF_RANGE', '批准值超出' + label + '或范围无效');
    }
  };
  check(current.suggested_range_min, current.suggested_range_max, '建议范围');
  if (current.action_target_type !== 'metric') return;
  const db = getDatabase();
  const meta = db.prepare(`SELECT fd.process_code, t.process_code AS task_process, fd.unit,
      fd.safe_range_min, fd.safe_range_max, fd.max_step_change
    FROM field_dictionary fd JOIN analysis_tasks t ON t.id=?
    WHERE fd.field_code=?`).get(current.task_id,current.action_target_code) as {
    process_code: string|null; task_process: string|null; unit: string|null;
    safe_range_min: number|null; safe_range_max: number|null; max_step_change: number|null;
  } | undefined;
  const unit = (u: string|null|undefined) => u?.trim() || null;
  if (!meta || (meta.process_code != null && meta.process_code !== meta.task_process) ||
      unit(meta.unit) !== unit(current.unit)) {
    throw new DecisionWorkflowError('APPROVAL_FIELD_MISMATCH', '无法核对批准值的字段、工艺或单位');
  }
  check(meta.safe_range_min, meta.safe_range_max, '字段安全区间');
  const step = meta.max_step_change;
  if (step != null) {
    const base = current.current_value_at_proposal;
    if (!Number.isFinite(step) || step < 0 || base == null || !Number.isFinite(base) ||
        unit(current.current_value_unit_at_proposal) !== unit(meta.unit) || Math.abs(value-base) > step) {
      throw new DecisionWorkflowError('APPROVAL_STEP_EXCEEDED', '批准值超过单步上限或缺少可核对的原始基准');
    }
  }
  const limit = db.prepare('SELECT min_value,max_value,unit FROM industrial_limits WHERE param_code=? AND enabled=1')
    .get(current.action_target_code) as { min_value:number|null; max_value:number|null; unit:string|null } | undefined;
  if (!limit) return;
  if (unit(limit.unit) !== unit(meta.unit)) throw new DecisionWorkflowError('APPROVAL_FIELD_MISMATCH','无法核对安全红线单位');
  check(limit.min_value, limit.max_value, '安全红线');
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
    if (input.final_execution_value != null && !Number.isFinite(input.final_execution_value)) {
      throw new DecisionWorkflowError('INVALID_PARAM', '批准值必须是有限数值');
    }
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
      validateApproval(current, input);
      // 幂等键和工作流摘要仍绑定原始请求，保证历史请求可精确重放；仅新写入使用目录值。
      let storedTags = input.rejection_tags_json;
      if (input.expert_decision_status === 'rejected') {
        try { storedTags = normalizeRejectionTags(storedTags); }
        catch (err) { throw new DecisionWorkflowError('INVALID_PARAM', (err as Error).message); }
      }
      // 同一事务校验当前资格与该条建议的 MV，拒绝与幂等重放不依赖在线生产放行。
      const admission = input.expert_decision_status === 'rejected' ? null :
        productionActionAdmission(db,current.task_id,input.recommendation_id,input.final_execution_value ?? null);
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
            rejection_tags_json: storedTags,
            updated_at: decisionAt,
          }, expected);
        },
      });
      if (admission) auditRepository.writeAuditLog({
        action_code:'PRODUCTION_RECOMMENDATION_MV_CHECKED', action_target_type:'recommendation',
        action_target_id:input.recommendation_id, operator_name:actor.name, detail_json:JSON.stringify(admission),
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
  sedimentRejectionDrafts(limit = 20, changedIds?: number[]): number {
    // 从本次成功驳回反查工艺与字段；合成历史导入未指定 id 时仍逐工艺发现。先限定来源再做阈值判断。
    const db = getDatabase();
    const groups = new Map<string, Set<string>>();
    const sql = `SELECT DISTINCT t.process_code, r.action_target_code FROM recommendations r
      JOIN analysis_tasks t ON t.id=r.task_id
      WHERE r.expert_decision_status='rejected' AND t.task_type<>'scale_up_deduction'
        AND r.action_target_type='metric' AND trim(t.process_code)<>'' AND trim(r.action_target_code)<>''`;
    const collect = (rows: unknown[]) => {
      for (const row of rows as Array<{process_code:string;action_target_code:string}>) {
        const fields = groups.get(row.process_code) ?? new Set<string>();
        fields.add(row.action_target_code);
        groups.set(row.process_code,fields);
      }
    };
    if (changedIds) {
      const byId = db.prepare(sql + ' AND r.id=?');
      for (const id of new Set(changedIds)) collect(byId.all(id));
    } else collect(db.prepare(sql).all());
    let created = 0;
    for (const [processCode, fields] of groups) {
      const patterns = recommendationRepository.aggregateRejectionPatterns(limit, { processCode, fieldCodes:[...fields] });
      created += ruleRepository.checkAndSeedRejectionDrafts(patterns, processCode);
    }
    return created;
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
