import { readRejectionReasons } from '../shared/contracts/rejection-reasons';
import { getDatabase } from '../main/database';
import { taskRepository } from '../repositories/task-repository';
import { restoreOutboundIdentityPayload } from './outbound/outbound-identity-projection';
import { processRepository } from '../repositories/process-repository';
import { recommendationRepository } from '../repositories/recommendation-repository';
import { ruleRepository } from '../repositories/rule-repository';
import { auditRepository } from '../repositories/audit-repository';
import { taskStateMachine } from './task-state-machine';
import { caseAutoSedimentationService } from './case-auto-sedimentation-service';
import { isScaleupDeductionTaskType } from '../shared/scaleup-deduction-exclusion';
import { TaskStatus, AuditActionCode, CaseType } from '../shared/enums';

export interface DeviationSummary {
  total_recommendations: number;
  accepted_count: number;
  partially_accepted_count: number;
  rejected_count: number;
  pending_count: number;
  deviations: DeviationItem[];
  overall_conclusion: string;
}

export interface DeviationItem {
  recommendation_code: string;
  goal_text: string;
  suggested_range: string;
  final_execution_value: number | null;
  deviation_description: string;
}

export interface ExperienceDraft {
  experience_code: string;
  experience_title: string;
  experience_type: string;
  recommended_action: string;
  forbidden_action: string | null;
  success_signal: string | null;
  risk_signal: string | null;
  experience_body: string;
  source_task_id: number;
  /** 经验极性：positive=采纳沉淀的「推荐动作」；negative=驳回沉淀的「禁止动作/教训」 */
  polarity: 'positive' | 'negative';
}

export interface ReviewResult {
  deviation_summary: DeviationSummary | null;
  experience_drafts: ExperienceDraft[];
  case_review_id: number | null;
}

export class ClosedLoopService {
  generateDeviationSummary(taskId: number): DeviationSummary | null {
    const recommendations = recommendationRepository.listRecommendationsByTask(taskId);
    if (recommendations.length === 0) return null;

    const accepted = recommendations.filter(r => r.expert_decision_status === 'accepted');
    const partially = recommendations.filter(r => r.expert_decision_status === 'partially_accepted');
    const rejected = recommendations.filter(r => r.expert_decision_status === 'rejected');

    const pendingCount = recommendations.length - accepted.length - partially.length - rejected.length;
    const deviations: DeviationItem[] = [];
    for (const rec of recommendations) {
      const suggestedRange = rec.suggested_range_min != null && rec.suggested_range_max != null
        ? `${rec.suggested_range_min} ~ ${rec.suggested_range_max} ${rec.unit || ''}`
        : '未指定';

      let deviationDesc = '';
      if (rec.expert_decision_status === 'accepted') {
        deviationDesc = rec.final_execution_value != null
          ? `已采纳，决策记录值: ${rec.final_execution_value} ${rec.unit || ''}，建议范围: ${suggestedRange}`
          : '已采纳，但无决策记录值';
      } else if (rec.expert_decision_status === 'partially_accepted') {
        deviationDesc = rec.final_execution_value != null
          ? `部分采纳，决策记录值: ${rec.final_execution_value} ${rec.unit || ''}，建议范围: ${suggestedRange}`
          : '部分采纳，但无决策记录值';
      } else if (rec.expert_decision_status === 'rejected') {
        deviationDesc = `已驳回，建议范围: ${suggestedRange}`;
      } else {
        deviationDesc = `尚未形成有效决策，建议范围: ${suggestedRange}`;
      }

      if (rec.expert_feedback_note) {
        deviationDesc += ` | 备注: ${rec.expert_feedback_note}`;
      }

      deviations.push({
        recommendation_code: rec.recommendation_code,
        goal_text: rec.goal_text,
        suggested_range: suggestedRange,
        final_execution_value: rec.final_execution_value,
        deviation_description: deviationDesc,
      });
    }

    // 决策、实际执行和随后测得的效果不是同一个事实。对未识别状态保留待决，
    // 不把“没有驳回”当作“全部采纳”，也不从采纳率推断工艺是否改善。
    const counts = `${accepted.length} 条采纳，${partially.length} 条部分采纳，${rejected.length} 条驳回，${pendingCount} 条待决`;
    const overallConclusion = pendingCount > 0
      ? `${counts}。尚有建议未决，暂不能形成完整复盘结论。`
      : `${counts}。以上仅为决策记录，不代表实际执行或效果。`;

    return {
      total_recommendations: recommendations.length,
      accepted_count: accepted.length,
      partially_accepted_count: partially.length,
      rejected_count: rejected.length,
      pending_count: pendingCount,
      deviations,
      overall_conclusion: overallConclusion,
    };
  }

  /**
   * 经验沉淀候选生成（正/反双向）。
   *
   * - 正向（accepted / partially_accepted）：保留「推荐动作 + 决策记录值」供核对，
   *   任务级反馈文字供人工核对，不是逐条成功证据。
   * - 反向（rejected）：沉淀「禁止动作 + 风险信号」，风险信号取驳回标签 + 专家备注 + 偏差原因。
   *   反向经验喂给 prompt-rendering-service 一直空着的 forbidden_action 槽位（「别再犯」类教训）。
   *
   * 反馈提交后的「沉淀经验」卡与复盘弹窗共用本方法；调用时点（feedback_completed 之后）
   * 决策已定、反馈已落库，故 rec 决策状态 + 真实结果都可用。
   */
  generateExperienceDrafts(taskId: number): ExperienceDraft[] {
    const recommendations = recommendationRepository.listRecommendationsByTask(taskId).map(rec => restoreOutboundIdentityPayload(taskId, rec));
    const task = taskRepository.getTaskById(taskId);
    if (!task || recommendations.length === 0) return [];
    // V6.8 H14：放大推演任务的数值是起始规模基准值，不是真实观测——其反馈不产生经验草稿（判据单一来源见 shared/scaleup-deduction-exclusion）。
    if (isScaleupDeductionTaskType((task as { task_type?: string | null }).task_type)) return [];

    // 取本任务最新一条执行反馈（getExecutionFeedbacksByTask 按 created_at DESC，[0] 为最新），
    // 原有任务级摘要只读展示，不用它替代逐条执行结果。
    let fbResult: string | null = null;
    let fbDeviation: string | null = null;
    try {
      const feedbacks = recommendationRepository.getExecutionFeedbacksByTask(taskId);
      if (feedbacks && feedbacks.length > 0) {
        fbResult = (feedbacks[0].actual_result_summary || '').trim() || null;
        fbDeviation = (feedbacks[0].deviation_reason || '').trim() || null;
      }
    } catch { /* 反馈读取失败不阻断草稿生成 */ }

    const codeBase = task.task_code.replace('AT-', '');
    const rangeStr = (rec: { suggested_range_min: number | null; suggested_range_max: number | null; unit: string | null }) =>
      `${rec.suggested_range_min ?? '-'} ~ ${rec.suggested_range_max ?? '-'} ${rec.unit || ''}`;
    const drafts: ExperienceDraft[] = [];

    for (const rec of recommendations) {
      const status = rec.expert_decision_status;
      const bodyCommon = [
        `目标: ${rec.goal_text}`,
        `动作: ${rec.action_direction} ${rec.action_target_name} (${rec.action_target_code})`,
        `建议范围: ${rangeStr(rec)}`,
        `决策状态: ${status}`,
        `来源任务: ${task.task_code} - ${task.task_name}`,
      ];

      // GX-13：被规则硬拦截（block_reason 非空）或物理校验未通过（physics_check_passed=0）的建议，
      //   即便被专家采纳也不得沉淀为「positive 推荐经验」——否则不可信结论会被固化为正式知识、
      //   反哺后续分析。此类转为「告诫型」草稿（polarity=negative），显著标注拦截历史。
      const _blocked = !!((rec as { block_reason?: string | null }).block_reason && String((rec as { block_reason?: string | null }).block_reason).trim());
      const _physicsFailed = (rec as { physics_check_passed?: number | string | null }).physics_check_passed === 0
        || (rec as { physics_check_passed?: number | string | null }).physics_check_passed === '0';
      const _flaggedButAccepted = _blocked || _physicsFailed;

      if ((status === 'accepted' || status === 'partially_accepted') && _flaggedButAccepted) {
        const flagText = _blocked
          ? `规则拦截：${String((rec as { block_reason?: string | null }).block_reason).trim()}`
          : '物理校验未通过';
        drafts.push({
          experience_code: `EXP-CAUTION-${codeBase}-${rec.recommendation_code}`,
          experience_title: `慎用·${rec.goal_text.slice(0, 26)}`,
          experience_type: 'abnormal',
          recommended_action: `针对「${rec.goal_text.slice(0, 26)}」：该 AI 建议曾被系统拦截（${flagText}），即便本次被采纳也不得直接复用，须专家复核后方可参考`,
          forbidden_action: `${rec.action_direction} ${rec.action_target_name}（建议范围 ${rangeStr(rec)}）——曾被系统拦截，勿无条件照搬`,
          success_signal: null,
          risk_signal: [flagText, rec.risk_notes, fbDeviation].filter(Boolean).join(' | ') || null,
          experience_body: [
            ...bodyCommon,
            `⚠ 拦截历史: ${flagText}`,
            `决策记录值: ${rec.final_execution_value ?? '未记录'} ${rec.unit || ''}`,
            `任务反馈摘要（归属待核）: ${fbResult || '未记录'}`,
            `专家备注: ${rec.expert_feedback_note || '无'}`,
          ].join('\n'),
          source_task_id: taskId,
          polarity: 'negative',
        });
      } else if (status === 'accepted' || status === 'partially_accepted') {
        drafts.push({
          experience_code: `EXP-POS-${codeBase}-${rec.recommendation_code}`,
          experience_title: `经验·${rec.goal_text.slice(0, 28)}`,
          experience_type: 'tuning',
          recommended_action: `${rec.action_direction} ${rec.action_target_name}，决策记录值 ${rec.final_execution_value ?? '待定'} ${rec.unit || ''}`,
          forbidden_action: null,
          // 尚无逐条、可核对的效果证据。不要把决策值或任务级自由文本写成成功信号。
          success_signal: null,
          risk_signal: rec.risk_notes || null,
          experience_body: [
            ...bodyCommon,
            `决策记录值: ${rec.final_execution_value ?? '未记录'} ${rec.unit || ''}`,
            `任务反馈摘要（归属待核）: ${fbResult || '未记录'}`,
            `约束与风险: ${rec.constraint_notes || '无'} | ${rec.risk_notes || '无'}`,
            `专家备注: ${rec.expert_feedback_note || '无'}`,
          ].join('\n'),
          source_task_id: taskId,
          polarity: 'positive',
        });
      } else if (status === 'rejected') {
        const tagText = this._parseRejectionTags((rec as { rejection_tags_json?: string | null }).rejection_tags_json);
        const riskSignal = [tagText, rec.expert_feedback_note, fbDeviation].filter(Boolean).join(' | ') || null;
        drafts.push({
          experience_code: `EXP-NEG-${codeBase}-${rec.recommendation_code}`,
          experience_title: `禁忌·${rec.goal_text.slice(0, 28)}`,
          experience_type: 'abnormal',
          // recommended_action 在库中 NOT NULL：反向经验给出「应规避」的引导，禁止细节落 forbidden_action。
          recommended_action: `针对「${rec.goal_text.slice(0, 28)}」，勿照搬此类 AI 建议（详见禁止动作），需结合专家判断`,
          forbidden_action: `${rec.action_direction} ${rec.action_target_name}（建议范围 ${rangeStr(rec)}）——经专家驳回`,
          success_signal: null,
          risk_signal: riskSignal,
          experience_body: [
            ...bodyCommon,
            `驳回原因: ${tagText || '未标注'}`,
            `专家备注: ${rec.expert_feedback_note || '无'}`,
            `执行偏差: ${fbDeviation || '无'}`,
          ].join('\n'),
          source_task_id: taskId,
          polarity: 'negative',
        });
      }
    }

    return drafts;
  }

  private _parseRejectionTags(raw: string | null | undefined): string {
    return readRejectionReasons(raw).localText;
  }

  createCaseReviewFromTask(taskId: number) {
    return this.recordDecisionDifference(taskId, false);
  }

  private hasDecisionDifference(summary: DeviationSummary | null): summary is DeviationSummary {
    return summary != null && summary.pending_count === 0 &&
      (summary.partially_accepted_count > 0 || (summary.accepted_count > 0 && summary.rejected_count > 0));
  }

  private recordDecisionDifference(taskId: number, completing: boolean) {
    if (!Number.isSafeInteger(taskId) || taskId <= 0) return null;
    return getDatabase().transaction(() => {
      const summary = this.generateDeviationSummary(taskId);
      if (summary?.pending_count) throw new Error('还有建议待决，请先核对。');
      if (!this.hasDecisionDifference(summary)) return null;
      const created = ruleRepository.createCaseReviewFromTask(taskId, completing);
      if (!created) return null;
      const review = JSON.stringify(summary);
      const saved = ruleRepository.updateCaseReview(created.id, {
        deviation_summary: summary.overall_conclusion,
        review_summary: review,
      });
      if (!saved || saved.id !== created.id || !Number.isSafeInteger(saved.id) || saved.id <= 0 ||
          saved.linked_task_id !== taskId || saved.case_type !== CaseType.DEVIATION ||
          (saved.golden_flag !== false && (saved.golden_flag as unknown) !== 0) ||
          saved.review_summary !== review || saved.deviation_summary !== summary.overall_conclusion) {
        throw new Error('偏差案例未保存');
      }
      return saved;
    })();
  }

  completeReview(taskId: number, operatorName: string): ReviewResult {
    const result = getDatabase().transaction((): ReviewResult => {
      const task = taskRepository.getTaskById(taskId);
      if (!task || task.is_archived || task.task_status !== TaskStatus.REVIEWING) {
        throw new Error('任务不在复盘中，请刷新后按当前状态操作');
      }
      const summary = this.generateDeviationSummary(taskId);
      if (summary?.pending_count) throw new Error('还有建议待决，请先核对。');
      const drafts = this.generateExperienceDrafts(taskId);
      if (!taskStateMachine.transition(taskId, TaskStatus.REVIEW_COMPLETED, operatorName)) {
        throw new Error('任务状态已改变，请刷新后重试');
      }
      const updated = taskRepository.updateTask(taskId, {
        review_status: 'completed',
        ...(summary && !task.expert_note ? { expert_note: summary.overall_conclusion } : {}),
      });
      if (!updated || updated.review_status !== 'completed') throw new Error('任务复盘未保存');

      // 自动路径只为有明确分歧的决策创建“偏差”记录。库中没有“效果待证”的案例类型：
      // 单凭全采纳 / 全驳回或没有建议，不能自动建立成功 / 失败案例。人工入口同样受限，只有同任务同完整偏差正文才视为自动路径的重复项。
      let caseId: number | null = null;
      if (this.hasDecisionDifference(summary) && !isScaleupDeductionTaskType(task.task_type)
        && !getDatabase().prepare(`SELECT 1 FROM case_reviews
          WHERE linked_task_id=? AND case_type=? AND deviation_summary=? AND review_summary=? LIMIT 1`)
          .get(taskId, CaseType.DEVIATION, summary.overall_conclusion, JSON.stringify(summary))) {
        const saved = this.recordDecisionDifference(taskId, true);
        if (!saved || saved.case_type !== CaseType.DEVIATION) throw new Error('偏差案例未保存');
        caseId = saved.id;
      }
      auditRepository.writeAuditLog({
        action_code: AuditActionCode.REVIEW_COMPLETED,
        action_target_type: 'analysis_task',
        action_target_id: taskId,
        operator_name: operatorName,
        detail_json: JSON.stringify({
          deviation_summary: summary?.overall_conclusion,
          experience_drafts_count: drafts.length,
          case_review_id: caseId,
        }),
      });
      return { deviation_summary: summary, experience_drafts: drafts, case_review_id: caseId };
    })();

    // 原可选派生不在复盘事务内；不对无案例的行调用语料沉淀。
    if (result.case_review_id != null) {
      try { caseAutoSedimentationService.sediment(taskId, result.case_review_id); } catch { /* 辅助动作 */ }
    }
    try {
      const sampleClass = this._classifyFeedbackSample(result.deviation_summary);
      const sampleWeight = sampleClass === 'A' ? 1.0 : (sampleClass === 'B' ? 0.5 : 2.0);
      recommendationRepository.updateTaskFeedbackSampleClass(taskId, sampleClass, sampleWeight);
    } catch { /* 旧样本分类不参与复盘提交，也不是有效性判定 */ }
    return result;
  }

  /**
   * P2-T9 样本权重分层：根据偏差摘要计算反馈样本分类。
   *
   * 分类规则：
   *   A（正样本，weight=1.0）: 所有建议全部采纳
   *   C（负样本，weight=2.0）: rejected_count / total >= 0.8（80%以上被驳回）
   *   B（混合，weight=0.5）  : 介于两者之间
   */
  private _classifyFeedbackSample(summary: DeviationSummary | null): 'A' | 'B' | 'C' {
    if (!summary || summary.total_recommendations === 0) return 'B';
    if (summary.accepted_count === summary.total_recommendations) return 'A';
    const rejectedRatio = summary.rejected_count / summary.total_recommendations;
    if (rejectedRatio >= 0.8) return 'C';
    return 'B';
  }
}

export const closedLoopService = new ClosedLoopService();
