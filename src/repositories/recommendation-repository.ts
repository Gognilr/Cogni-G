import { getDatabase } from '../main/database';
import type Database from 'better-sqlite3';
import { Recommendation, ExecutionFeedback } from '../shared/types';
import { ExpertDecisionStatus, FeedbackStatus, ActionDirection, ActionTargetType } from '../shared/enums';
import { auditRepository } from './audit-repository';
import { resolveAuthoritativeCurrentValue } from '../services/recommendation-action-service';

type PendingRecommendation = Omit<Recommendation, 'id' | 'created_at' | 'updated_at'> & {
  /** V6 优化器输出来源标记；仅此类建议启用 MV/max_step_change 安全门。 */
  optimizer_generated?: boolean;
};

/**
 * N2 推荐动作安全收口。
 *
 * 优化器产出的受控变量建议（optimizer_generated=true）必须经过这里，
 * 而不是只在某一个优化器页面做展示级过滤。目标类型不能用于推断来源：
 * 离线导入、人工或 LLM 建议也可能使用 process_metric，不能因缺少 V6 优化器
 * 元数据而被误删：
 * - 只有 field_dictionary 明确标为 MV 或 is_manipulable=1 的字段可以成为动作目标；
 * - 有 max_step_change 且能取得任务当前值时，建议区间逐端裁剪到允许步长内；
 * - 过滤/裁剪一律写仅追加审计链，避免“看起来合规”却无法回放原始输出。
 */
function enforceRecommendationActionSafety(taskId: number, items: PendingRecommendation[], record = true): PendingRecommendation[] {
  const db = getDatabase();
  const hasTable = (name: string): boolean => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  // 兼容历史最小夹具：没有 V6 字典表时维持旧路径，完整生产库必有该表并 fail-closed 执行 MV 门。
  if (!hasTable('field_dictionary')) return items;

  const metaStmt = db.prepare(`SELECT variable_role, is_manipulable, max_step_change
    FROM field_dictionary WHERE field_code=?`);
  const processStmt = hasTable('task_process_metric_values')
    // task_process_metric_values 的生产权威值列是 actual_value；不得引用仅历史迁移中出现过的 current_value。
    ? db.prepare(`SELECT actual_value AS value FROM task_process_metric_values
      WHERE task_id=? AND field_code=? ORDER BY id DESC LIMIT 1`) : null;
  const rawStmt = hasTable('task_raw_material_metric_values')
    ? db.prepare(`SELECT value_number AS value FROM task_raw_material_metric_values
      WHERE task_id=? AND field_code=? ORDER BY id DESC LIMIT 1`) : null;
  const productStmt = hasTable('task_product_result_values')
    ? db.prepare(`SELECT actual_value_number AS value FROM task_product_result_values
      WHERE task_id=? AND field_code=? ORDER BY id DESC LIMIT 1`) : null;

  const kept: PendingRecommendation[] = [];
  for (const item of items) {
    if (item.optimizer_generated !== true) {
      kept.push(item);
      continue;
    }
    const fieldCode = typeof item.action_target_code === 'string' ? item.action_target_code.trim() : '';
    const meta = fieldCode ? metaStmt.get(fieldCode) as { variable_role?: string | null; is_manipulable?: number | null; max_step_change?: number | null } | undefined : undefined;
    const actionable = meta?.variable_role === 'MV' || meta?.is_manipulable === 1;
    if (!actionable) {
      if (record) auditRepository.writeAuditLog({
        action_code: 'RECOMMENDATION_NON_MV_FILTERED', action_target_type: 'analysis_task', action_target_id: taskId,
        operator_name: 'system', detail_json: JSON.stringify({ field_code: fieldCode || null, recommendation_code: item.recommendation_code, variable_role: meta?.variable_role ?? null }),
      });
      continue;
    }

    const maxStep = typeof meta?.max_step_change === 'number' && Number.isFinite(meta.max_step_change) && meta.max_step_change > 0
      ? meta.max_step_change : null;
    if (maxStep == null) { kept.push(item); continue; }
    const currentRow = (processStmt?.get(taskId, fieldCode) || rawStmt?.get(taskId, fieldCode) || productStmt?.get(taskId, fieldCode)) as { value?: number | null } | undefined;
    const current = typeof currentRow?.value === 'number' && Number.isFinite(currentRow.value) ? currentRow.value : null;
    // 有步限却无权威当前值时无法计算变化量：fail-closed，绝不原样放行。
    if (current == null) {
      if (record) auditRepository.writeAuditLog({
        action_code: 'RECOMMENDATION_MAX_STEP_BASELINE_MISSING', action_target_type: 'analysis_task', action_target_id: taskId,
        operator_name: 'system', detail_json: JSON.stringify({ field_code: fieldCode, recommendation_code: item.recommendation_code, max_step_change: maxStep, reason: '任务无可用当前实测值，无法验证单次调整幅度' }),
      });
      continue;
    }

    const floor = current - maxStep, ceiling = current + maxStep;
    const clamp = (value: number | null | undefined): number | null | undefined =>
      typeof value === 'number' && Number.isFinite(value) ? Math.max(floor, Math.min(ceiling, value)) : value;
    const min = clamp(item.suggested_range_min);
    const max = clamp(item.suggested_range_max);
    if (min !== item.suggested_range_min || max !== item.suggested_range_max) {
      if (record) auditRepository.writeAuditLog({
        action_code: 'RECOMMENDATION_MAX_STEP_CLIPPED', action_target_type: 'analysis_task', action_target_id: taskId,
        operator_name: 'system', detail_json: JSON.stringify({
          field_code: fieldCode, recommendation_code: item.recommendation_code, current_value: current,
          max_step_change: maxStep, original_range: [item.suggested_range_min ?? null, item.suggested_range_max ?? null],
          clipped_range: [min ?? null, max ?? null],
        }),
      });
      kept.push({ ...item, suggested_range_min: min ?? null, suggested_range_max: max ?? null });
    } else kept.push(item);
  }
  return kept;
}

/**
 * R34：建议创建时把「提出时刻的权威当前值」解析出来并冻结，同时校验
 * `action_direction` 与「目标值相对当前值的位置」是否自洽。
 *
 * 复用 `recommendationActionService.resolveAuthoritativeCurrentValue()` 的同一份
 * 取值口径（按 task_process_metric_values / task_raw_material_metric_values /
 * task_product_result_values / task_stage_result_values 逐表回退），不另写第二套。
 *
 * 只对 `action_target_type='metric'` 且方向为 increase/decrease 的建议做方向自洽校验——
 * area/stage/unit 目标或 hold/replace/optimize_combination 方向没有单一数值可比较。
 * 冲突时 fail-closed：拒绝写入该条建议并落仅追加审计日志，**不**把方向静默改成看起来
 *自洽的值（那会让错误的模型输出看起来是对的）。无法解析到当前值时不阻断创建——
 * 建到那一步就是"未留痕"的诚实状态，动作包生成阶段的 CURRENT_VALUE_MISSING 门仍会把关。
 */
function attachCurrentValueAndValidateDirection(taskId: number, items: PendingRecommendation[], record = true): PendingRecommendation[] {
  const db = getDatabase();
  const kept: PendingRecommendation[] = [];
  for (const item of items) {
    const fieldCode = typeof item.action_target_code === 'string' ? item.action_target_code.trim() : '';
    if (item.action_target_type !== ActionTargetType.METRIC || !fieldCode) {
      kept.push(item);
      continue;
    }
    const current = resolveAuthoritativeCurrentValue(db, taskId, fieldCode);
    if (!current) {
      kept.push(item);
      continue;
    }
    const direction = item.action_direction;
    if (direction === ActionDirection.INCREASE || direction === ActionDirection.DECREASE) {
      const targetMin = typeof item.suggested_range_min === 'number' && Number.isFinite(item.suggested_range_min)
        ? item.suggested_range_min : null;
      const targetMax = typeof item.suggested_range_max === 'number' && Number.isFinite(item.suggested_range_max)
        ? item.suggested_range_max : null;
      const targetReference = targetMin != null && targetMax != null ? (targetMin + targetMax) / 2 : (targetMin ?? targetMax);
      if (targetReference != null) {
        const conflict = (direction === ActionDirection.INCREASE && targetReference <= current.value)
          || (direction === ActionDirection.DECREASE && targetReference >= current.value);
        if (conflict) {
          if (record) auditRepository.writeAuditLog({
            action_code: 'RECOMMENDATION_DIRECTION_VS_CURRENT_VALUE_CONFLICT',
            action_target_type: 'analysis_task', action_target_id: taskId,
            operator_name: 'system',
            detail_json: JSON.stringify({
              reason_code: 'DIRECTION_CONFLICT_VS_CURRENT_VALUE',
              field_code: fieldCode, recommendation_code: item.recommendation_code,
              action_direction: direction,
              current_value: current.value, current_value_unit: current.unit, current_value_source_table: current.sourceTable,
              suggested_range_min: targetMin, suggested_range_max: targetMax, target_reference: targetReference,
            }),
          });
          continue; // fail-closed：拒绝入库，不静默纠正方向
        }
      }
    }
    kept.push({
      ...item,
      current_value_at_proposal: current.value,
      current_value_unit_at_proposal: current.unit,
      current_value_source_table_at_proposal: current.sourceTable,
    });
  }
  return kept;
}

export class RecommendationRepository {
  listRecommendationsByTask(taskId: number): Recommendation[] {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM recommendations WHERE task_id = ? ORDER BY priority_level DESC, id ASC'
    ).all(taskId) as Recommendation[];
  }

  getRecommendationDetail(recommendationId: number): Recommendation | null {
    const db = getDatabase();
    return (db.prepare('SELECT * FROM recommendations WHERE id = ?').get(recommendationId) as Recommendation) || null;
  }

  // Speculation only. The actual write repeats both guards and records all refusals.
  previewRecommendations(taskId: number, recommendations: PendingRecommendation[]): PendingRecommendation[] {
    return attachCurrentValueAndValidateDirection(taskId,
      enforceRecommendationActionSafety(taskId, recommendations, false), false);
  }

  saveRecommendations(taskId: number, recommendations: PendingRecommendation[], onInserted?: (ids: readonly number[]) => void): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    const safeRecommendations = enforceRecommendationActionSafety(taskId, recommendations);
    // R34：MV/步限过滤之后再解析当前值 + 校验方向——用的是过滤/裁剪后即将真正落库的
    // suggested_range_min/max，而不是模型原始输出的未裁剪区间。
    const validatedRecommendations = attachCurrentValueAndValidateDirection(taskId, safeRecommendations);
    const stmt = db.prepare(`
      INSERT INTO recommendations (task_id, recommendation_code, recommendation_type, goal_type, goal_text,
        action_target_type, action_target_code, action_target_name, action_direction,
        suggested_range_min, suggested_range_max, unit, priority_level, risk_level,
        constraint_notes, risk_notes, evidence_rules_json, evidence_experiences_json,
        evidence_cases_json, evidence_fields_json, model_reasoning_summary, confidence_level,
        expert_decision_status, final_execution_value, expert_feedback_note,
        block_reason, physics_check_passed,
        self_check_flag, self_check_violation,
        template_version_id, citations_json,
        source_provider_id, source_model_name,
        current_value_at_proposal, current_value_unit_at_proposal, current_value_source_table_at_proposal, completion_truncated,
        created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMany = db.transaction((items: typeof validatedRecommendations) => {
      const ids: number[] = [];
      for (const r of items) {
        const inserted = stmt.run(
          taskId, r.recommendation_code, r.recommendation_type, r.goal_type, r.goal_text,
          r.action_target_type, r.action_target_code, r.action_target_name, r.action_direction,
          r.suggested_range_min ?? null, r.suggested_range_max ?? null, r.unit ?? null,
          r.priority_level, r.risk_level,
          r.constraint_notes ?? null, r.risk_notes ?? null,
          r.evidence_rules_json ?? null, r.evidence_experiences_json ?? null,
          r.evidence_cases_json ?? null, (r as any).evidence_fields_json ?? null,
          r.model_reasoning_summary ?? null,
          r.confidence_level, ExpertDecisionStatus.PENDING,
          null, null,
          (r as any).block_reason ?? null,
          // 默认写 NULL（非图谱模式建议不显示 P1/P4 卡）；图谱模式由 setPhysicsCheckResult 显式回写 0/1
          (r as any).physics_check_passed ?? null,
          // P3-2：模型自检标记（0/1）+ 违规描述
          (r as any).self_check_flag ?? 0,
          (r as any).self_check_violation ?? null,
          // P5-1：模板版本号埋点
          (r as any).template_version_id ?? null,
          // G9：知识引用脚注
          (r as any).citations_json ?? null,
          // F 多模型：建议来源模型维度（单发为 NULL → 决策中心维持单视图）
          (r as any).source_provider_id ?? null,
          (r as any).source_model_name ?? null,
          // R34：提出时刻的权威当前值快照（无法解析时三列均为 NULL）
          r.current_value_at_proposal ?? null,
          r.current_value_unit_at_proposal ?? null,
          r.current_value_source_table_at_proposal ?? null,
          r.completion_truncated ?? null,
          now, now
        );
        if (onInserted) ids.push(Number(inserted.lastInsertRowid));
      }
      onInserted?.(ids);
    });
    insertMany(validatedRecommendations);
  }

  /**
   * Phase 11-T3：写入单条建议的物理校验结果（P1/P4 双模态）。
   * block_reason 非空 → P1 拦截；为 null → P4 通过。
   * 由 ExternalModelCallService 图谱模式路径在保存建议后调用。
   */
  setPhysicsCheckResult(recommendationId: number, passed: boolean, blockReason: string | null): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE recommendations SET physics_check_passed = ?, block_reason = ?, updated_at = ? WHERE id = ?'
    ).run(passed ? 1 : 0, blockReason ?? null, now, recommendationId);
  }

  /**
   * 批量更新任务下所有建议的置信度等级。
   * 在模型调用完成后，由 ExternalModelCallService 根据多维算法统一回写。
   */
  bulkUpdateConfidence(taskId: number, confidenceLevel: 'high' | 'medium' | 'low'): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE recommendations SET confidence_level = ?, updated_at = ? WHERE task_id = ?'
    ).run(confidenceLevel, now, taskId);
  }

  /**
   * P2-T2 批量写入任务下所有建议的综合可信度数值评分（0-1）。
   * ML 预测完成后由 ExternalModelCallService 调用，与 confidence_level 并存。
   */
  bulkUpdateConfidenceScore(taskId: number, confidenceScore: number): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    const clamped = Math.max(0, Math.min(1, confidenceScore));
    db.prepare(
      'UPDATE recommendations SET confidence_score = ?, updated_at = ? WHERE task_id = ?'
    ).run(clamped, now, taskId);
  }

  /**
   * ADV-1 批量写入任务下所有建议的 5 维 TrustScore 及维度明细。
   * ML 预测完成后由 ExternalModelCallService 调用。
   */
  bulkUpdateTrustScore(taskId: number, trustScore: number, breakdownJson: string): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    const clamped = Math.max(0, Math.min(1, trustScore));
    db.prepare(
      'UPDATE recommendations SET trust_score = ?, trust_score_breakdown_json = ?, updated_at = ? WHERE task_id = ?'
    ).run(clamped, breakdownJson, now, taskId);
  }

  /**
   * P2-T7：驳回时强制要求 rejection_tags_json 非空（至少一条标签）。
   * 更新 expert_decision_status / final_execution_value / expert_feedback_note / rejection_tags_json。
   */
  decideRecommendation(recommendationId: number, params: {
    expert_decision_status: ExpertDecisionStatus;
    final_execution_value?: number;
    expert_feedback_note?: string;
    rejection_tags_json?: string | null;
    /** 合成历史回放可传业务发生时间；普通 UI 决策不传则使用当前时间。 */
    updated_at?: string;
  }, expectedDecisionStatus?: string): Recommendation | null {
    // 驳回时强制校验驳回原因非空
    if (params.expert_decision_status === ExpertDecisionStatus.REJECTED) {
      const tagsStr = params.rejection_tags_json;
      if (!tagsStr) {
        throw new Error('驳回建议时必须提供驳回原因标签（rejection_tags_json 不得为空）');
      }
      try {
        const tags = JSON.parse(tagsStr);
        if (!Array.isArray(tags) || tags.length === 0) {
          throw new Error('驳回原因标签数组不得为空');
        }
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        throw new Error('驳回原因标签格式无效：' + message);
      }
    }
    const db = getDatabase();
    const now = params.updated_at || new Date().toISOString();
    const result = db.prepare(`
      UPDATE recommendations
      SET expert_decision_status = ?, final_execution_value = ?, expert_feedback_note = ?,
          rejection_tags_json = ?, updated_at = ?
      WHERE id = ?${expectedDecisionStatus === undefined ? '' : ' AND expert_decision_status = ?'}
    `).run(
      params.expert_decision_status,
      params.final_execution_value ?? null,
      params.expert_feedback_note ?? null,
      params.rejection_tags_json ?? null,
      now,
      recommendationId,
      ...(expectedDecisionStatus === undefined ? [] : [expectedDecisionStatus]),
    );
    if (expectedDecisionStatus !== undefined && result.changes !== 1) {
      const error = new Error('建议状态已被并发修改') as Error & { errorCode?: string };
      error.errorCode = 'STATE_CONFLICT';
      throw error;
    }
    return this.getRecommendationDetail(recommendationId);
  }

  saveExecutionFeedback(params: {
    task_id: number;
    recommendation_id?: number;
    actual_execution_note?: string;
    actual_result_summary?: string;
    deviation_reason?: string;
    feedback_user: string;
    actual_values_json?: string;
    execution_trajectory_json?: string;
    executed_at?: string;
    observation_started_at?: string;
    observation_ended_at?: string;
    observation_window_json?: string;
    production_batch_id?: string;
    operating_snapshot_json?: string;
    actual_quality_json?: string;
    actual_energy_json?: string;
    actual_revenue?: number | null;
    abort_reason?: string;
    feedback_evidence_status?: 'COMPLETE' | 'PARTIAL';
    feedback_evidence_sha256?: string;
    /**
     * 业务反馈时刻。缺省取当前时间；历史语料导入必须显式传入真实业务时刻，
     * 否则会重演 R25「业务标识没跟着业务时间走」——同一条反馈在建议表上是三年前，
     * 在反馈表上却是导入当天。
     */
    feedback_time?: string;
  }): ExecutionFeedback {
    const db = getDatabase();
    const now = params.feedback_time || new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO execution_feedbacks (task_id, recommendation_id, feedback_status, actual_execution_note,
        actual_result_summary, deviation_reason, feedback_user, feedback_time, actual_values_json,
        execution_trajectory_json, executed_at, observation_started_at, observation_ended_at,
        observation_window_json, production_batch_id, operating_snapshot_json, actual_quality_json,
        actual_energy_json, actual_revenue, abort_reason, feedback_evidence_status, feedback_evidence_sha256,
        created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(params.task_id, params.recommendation_id || null, FeedbackStatus.COMPLETED,
      params.actual_execution_note || null, params.actual_result_summary || null,
      params.deviation_reason || null, params.feedback_user, now,
      params.actual_values_json || null, params.execution_trajectory_json || null,
      params.executed_at || null, params.observation_started_at || null, params.observation_ended_at || null,
      params.observation_window_json || null, params.production_batch_id || null,
      params.operating_snapshot_json || null, params.actual_quality_json || null,
      params.actual_energy_json || null, params.actual_revenue ?? null, params.abort_reason || null,
      params.feedback_evidence_status || null, params.feedback_evidence_sha256 || null, now, now);
    return db.prepare('SELECT * FROM execution_feedbacks WHERE id = ?').get(result.lastInsertRowid) as ExecutionFeedback;
  }

  getExecutionFeedbacksByTask(taskId: number): ExecutionFeedback[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM execution_feedbacks WHERE task_id = ? ORDER BY created_at DESC').all(taskId) as ExecutionFeedback[];
  }

  /**
   * P2-T9 反馈样本权重分层：写入该任务所有执行反馈的 sample_class 和 sample_weight。
   * 由 closedLoopService.completeReview() 根据偏差摘要统计结果自动调用。
   *
   * 分类规则：
   *   A（正样本，weight=1.0）: rejected_count === 0
   *   C（负样本，weight=2.0）: rejected_count / total >= 0.8
   *   B（混合，weight=0.5）:   介于两者之间
   */
  updateTaskFeedbackSampleClass(taskId: number, sampleClass: 'A' | 'B' | 'C', sampleWeight: number, database?: Database.Database): void {
    const db = database ?? getDatabase();
    const now = new Date().toISOString();
    // I7：显式提交过但证据不完整的反馈不得直接成为 A 类训练样本。
    // 旧反馈的 NULL 状态保留兼容，不把历史存量无证据地重写成“完整”。
    const incomplete = (db.prepare(`SELECT 1 FROM execution_feedbacks
      WHERE task_id=? AND feedback_evidence_status IS NOT NULL
        AND feedback_evidence_status<>'COMPLETE' LIMIT 1`).get(taskId));
    // V6.8 S4-2a（§3.6）：放大推演任务的执行反馈不产生训练样本分层（A/B/C 都不写）——它的数值是放大基准，不是目标装置实测。
    const isDeduction = !!db.prepare("SELECT 1 FROM analysis_tasks WHERE id=? AND task_type='scale_up_deduction'").get(taskId);
    const effectiveClass = isDeduction || (sampleClass === 'A' && incomplete) ? null : sampleClass;
    const effectiveWeight = effectiveClass == null ? null : sampleWeight;
    db.prepare(
      'UPDATE execution_feedbacks SET sample_class = ?, sample_weight = ?, updated_at = ? WHERE task_id = ?',
    ).run(effectiveClass, effectiveWeight, now, taskId);
  }

  /**
   * P2-T9 样本分层统计：按 sample_class 聚合执行反馈的样本数与平均权重。
   * 供 ML 监控训练卡展示 A/B/C 三类样本分布。
   */
  getSampleClassStats(): Array<{
    sample_class: 'A' | 'B' | 'C';
    sample_count: number;
    avg_weight: number;
  }> {
    const db = getDatabase();
    return db
      .prepare(
        `SELECT sample_class, COUNT(*) AS sample_count, AVG(sample_weight) AS avg_weight
         FROM execution_feedbacks
         WHERE sample_class IS NOT NULL
         GROUP BY sample_class
         ORDER BY sample_class`,
      )
      .all() as Array<{ sample_class: 'A' | 'B' | 'C'; sample_count: number; avg_weight: number }>;
  }

  /**
   * P2-T8 Few-Shot 注入：按任务 ID 列表查询已驳回且有标签的建议。
   * 用于向 System Prompt 注入历史失败教训（rejection_history 占位符）。
   *
   * @param taskIds 目标任务 ID 数组（通常来自 CBR 相似案例）
   * @param limit   最多返回记录数（上层再取前 3 格式化）
   */
  getRejectedRecommendationsForTasks(
    taskIds: number[],
    limit = 10,
  ): Array<{
    task_id: number;
    task_name: string;
    task_code: string;
    action_target_name: string | null;
    goal_text: string | null;
    action_direction: string | null;
    rejection_tags_json: string | null;
    expert_feedback_note: string | null;
  }> {
    if (taskIds.length === 0) return [];
    const db = getDatabase();
    const placeholders = taskIds.map(() => '?').join(',');
    return db.prepare(`
      SELECT r.task_id, t.task_name, t.task_code,
             r.action_target_name, r.goal_text, r.action_direction,
             r.rejection_tags_json, r.expert_feedback_note
      FROM recommendations r
      JOIN analysis_tasks t ON t.id = r.task_id
      WHERE r.task_id IN (${placeholders})
        AND r.expert_decision_status = 'rejected'
        AND r.rejection_tags_json IS NOT NULL
      ORDER BY r.updated_at DESC
      LIMIT ?
    `).all([...taskIds, limit]) as Array<{
      task_id: number;
      task_name: string;
      task_code: string;
      action_target_name: string | null;
      goal_text: string | null;
      action_direction: string | null;
      rejection_tags_json: string | null;
      expert_feedback_note: string | null;
    }>;
  }

  /**
   * P1-5 负面经验注入：聚合高驳回率 (field+direction) 组合。
   * 条件：同一 (action_target_code, action_direction) 总建议数 ≥ 3，驳回率 ≥ 60%。
   * 返回按驳回率降序排列，上限 limit 条，供 buildNegativeExperienceBlock() 格式化注入。
   */
  aggregateRejectionPatterns(limit = 8, scope?: { processCode: string | null; fieldCodes: string[] }): Array<{
    action_target_code: string;
    action_direction: string;
    total_count: number;
    rejected_count: number;
    rejection_rate: number;
    source_recommendation_ids: number[];
    source_task_ids: number[];
  }> {
    // 外发摘要必须在聚合与截取 Top-N 前限定来源工艺及当前任务字段；
    // 未提供 scope 的本地全库经验发现仍保留原口径。
    if (scope && (!scope.processCode || scope.fieldCodes.length === 0)) return [];
    const db = getDatabase();
    const scopeSql = scope
      ? ` AND task_id IN (SELECT id FROM analysis_tasks WHERE process_code = ?)
          AND action_target_code IN (${scope.fieldCodes.map(() => '?').join(',')})`
      : '';
    const scopeParams = scope ? [scope.processCode, ...scope.fieldCodes] : [];
    const rows = db.prepare(`
      SELECT
        action_target_code,
        action_direction,
        COUNT(*) AS total_count,
        SUM(CASE WHEN expert_decision_status = 'rejected' THEN 1 ELSE 0 END) AS rejected_count,
        CAST(SUM(CASE WHEN expert_decision_status = 'rejected' THEN 1 ELSE 0 END) AS REAL) / COUNT(*) AS rejection_rate,
        GROUP_CONCAT(CASE WHEN expert_decision_status = 'rejected' THEN id END) AS source_recommendation_ids,
        GROUP_CONCAT(DISTINCT CASE WHEN expert_decision_status = 'rejected' THEN task_id END) AS source_task_ids
      FROM recommendations
      WHERE task_id NOT IN (SELECT id FROM analysis_tasks WHERE task_type = 'scale_up_deduction')
      ${scopeSql}
      GROUP BY action_target_code, action_direction
      HAVING total_count >= 3 AND rejection_rate >= 0.6
      ORDER BY rejection_rate DESC, total_count DESC
      LIMIT ?
    `).all(...scopeParams, limit) as Array<{
      action_target_code: string;
      action_direction: string;
      total_count: number;
      rejected_count: number;
      rejection_rate: number;
      source_recommendation_ids: string | null;
      source_task_ids: string | null;
    }>;
    const parseIds = (value: string | null): number[] => String(value || '')
      .split(',')
      .map(item => Number(item))
      .filter(item => Number.isInteger(item) && item > 0);
    return rows.map(row => ({
      action_target_code: row.action_target_code,
      action_direction: row.action_direction,
      total_count: row.total_count,
      rejected_count: row.rejected_count,
      rejection_rate: row.rejection_rate,
      source_recommendation_ids: parseIds(row.source_recommendation_ids),
      source_task_ids: parseIds(row.source_task_ids),
    }));
  }

  /**
   * R18：读取某个 target/direction 组的当前驳回证据。
   *
   * 草稿规则只保存来源关联，不保存第一次越过阈值时的统计快照；规则中心
   * 需要的数字必须从当前 recommendations 重算，避免语料继续增长后用户
   * 看到已经过期的“总数/驳回率”。
   */
  getRejectionEvidence(actionTargetCode: string, actionDirection: string): {
    action_target_code: string;
    action_direction: string;
    total_count: number;
    rejected_count: number;
    rejection_rate: number;
  } | null {
    const db = getDatabase();
    const row = db.prepare(`
      SELECT action_target_code, action_direction,
             COUNT(*) AS total_count,
             COALESCE(SUM(CASE WHEN expert_decision_status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected_count
        FROM recommendations
       WHERE action_target_code = ? AND action_direction = ?
         AND task_id NOT IN (SELECT id FROM analysis_tasks WHERE task_type = 'scale_up_deduction')
       GROUP BY action_target_code, action_direction
    `).get(actionTargetCode, actionDirection) as {
      action_target_code: string;
      action_direction: string;
      total_count: number;
      rejected_count: number;
    } | undefined;
    if (!row || row.total_count <= 0) return null;
    return {
      action_target_code: row.action_target_code,
      action_direction: row.action_direction,
      total_count: Number(row.total_count),
      rejected_count: Number(row.rejected_count),
      rejection_rate: Number(row.rejected_count) / Number(row.total_count),
    };
  }

  /**
   * P2-3 SHAP 一致性：批量更新任务下所有建议的 shap_consistency + local_verification_json。
   * consistency 为 null 时（E 集合为空）仅写入 local_verification_json（top_shap_fields 仍有价值）。
   */
  bulkUpdateShapConsistency(taskId: number, consistency: number | null, localVerificationJson: string): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE recommendations SET shap_consistency = ?, local_verification_json = ?, updated_at = ? WHERE task_id = ?'
    ).run(consistency ?? null, localVerificationJson, now, taskId);
  }

  /**
   * P2-2 ML 交叉验证裁判：批量写入任务下所有建议的本地裁判结论（"复核章"）。
   * verdict 写入独立列便于 UI 查询；明细随 local_verification_json（与 P2-3 SHAP 合并存储）。
   */
  bulkUpdateVerificationVerdict(taskId: number, verdict: string): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE recommendations SET verification_verdict = ?, updated_at = ? WHERE task_id = ?'
    ).run(verdict, now, taskId);
  }

  /**
   * P2-4 可信度聚合：批量写入任务下所有建议的四分量加权聚合置信度。
   */
  bulkUpdateAggregatedConfidence(taskId: number, score: number): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    const clamped = Math.max(0, Math.min(1, score));
    db.prepare(
      'UPDATE recommendations SET aggregated_confidence = ?, updated_at = ? WHERE task_id = ?'
    ).run(clamped, now, taskId);
  }
}

export const recommendationRepository = new RecommendationRepository();
