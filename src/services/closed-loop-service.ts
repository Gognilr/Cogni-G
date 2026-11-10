import { taskRepository } from '../repositories/task-repository';
import { restoreOutboundIdentityPayload } from './outbound/outbound-identity-projection';
import { processRepository } from '../repositories/process-repository';
import { recommendationRepository } from '../repositories/recommendation-repository';
import { ruleRepository } from '../repositories/rule-repository';
import { auditRepository } from '../repositories/audit-repository';
import { taskStateMachine } from './task-state-machine';
import { caseAutoSedimentationService } from './case-auto-sedimentation-service';
import { isScaleupDeductionTaskType } from '../shared/scaleup-deduction-exclusion';
import { TaskStatus, AuditActionCode, CaseType, ConclusionFlag, ExperienceType } from '../shared/enums';

export interface DeviationSummary {
  total_recommendations: number;
  accepted_count: number;
  partially_accepted_count: number;
  rejected_count: number;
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
  deviation_summary: DeviationSummary;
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

    const deviations: DeviationItem[] = [];
    for (const rec of recommendations) {
      const suggestedRange = rec.suggested_range_min != null && rec.suggested_range_max != null
        ? `${rec.suggested_range_min} ~ ${rec.suggested_range_max} ${rec.unit || ''}`
        : '未指定';

      let deviationDesc = '';
      if (rec.expert_decision_status === 'accepted') {
        deviationDesc = rec.final_execution_value != null
          ? `执行值: ${rec.final_execution_value} ${rec.unit || ''}，建议范围: ${suggestedRange}`
          : '已采纳，但未记录执行值';
      } else if (rec.expert_decision_status === 'partially_accepted') {
        deviationDesc = rec.final_execution_value != null
          ? `部分采纳，执行值: ${rec.final_execution_value} ${rec.unit || ''}，建议范围: ${suggestedRange}`
          : '部分采纳，但未记录执行值';
      } else {
        deviationDesc = `已驳回，建议范围: ${suggestedRange}`;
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

    let overallConclusion = '';
    if (rejected.length === recommendations.length) {
      overallConclusion = '所有建议均被驳回，模型建议与专家判断存在较大偏差。';
    } else if (partially.length > 0) {
      overallConclusion = `部分建议被部分采纳或驳回（${partially.length}条部分采纳，${rejected.length}条驳回），模型建议存在一定偏差。`;
    } else {
      overallConclusion = `所有建议均被采纳（${accepted.length}条），模型建议与专家判断基本一致。`;
    }

    return {
      total_recommendations: recommendations.length,
      accepted_count: accepted.length,
      partially_accepted_count: partially.length,
      rejected_count: rejected.length,
      deviations,
      overall_conclusion: overallConclusion,
    };
  }

  /**
   * 经验沉淀候选生成（正/反双向）。
   *
   * - 正向（accepted / partially_accepted）：沉淀「推荐动作 + 成功信号」，
   *   成功信号优先取本任务真实反馈结果（execution_feedbacks.actual_result_summary）。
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
    // 用真实结果增强成功/风险信号；无反馈则降级用建议自身字段。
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
            `实际执行: ${rec.final_execution_value ?? '未记录'} ${rec.unit || ''}`,
            `实际结果: ${fbResult || '未记录'}`,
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
          recommended_action: `${rec.action_direction} ${rec.action_target_name}，执行值 ${rec.final_execution_value ?? rec.suggested_range_min ?? '待定'} ${rec.unit || ''}`,
          forbidden_action: null,
          success_signal: fbResult || (rec.final_execution_value != null ? `执行值为 ${rec.final_execution_value} ${rec.unit || ''}` : null),
          risk_signal: rec.risk_notes || null,
          experience_body: [
            ...bodyCommon,
            `实际执行: ${rec.final_execution_value ?? '未记录'} ${rec.unit || ''}`,
            `实际结果: ${fbResult || '未记录'}`,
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

  /** 解析 recommendations.rejection_tags_json（[{label,category}|{parent,child}] 等）为「大类/子项」可读串。 */
  private _parseRejectionTags(raw: string | null | undefined): string {
    if (!raw) return '';
    try {
      const tags = JSON.parse(raw) as Array<{ parent?: string; child?: string; label?: string; category?: string }>;
      if (!Array.isArray(tags)) return '';
      return tags
        .map(t => {
          const cat = t.category ?? t.parent ?? '';
          const item = t.label ?? t.child ?? '';
          return cat && item ? `${cat}/${item}` : (item || cat);
        })
        .filter(Boolean)
        .join('、');
    } catch {
      return '';
    }
  }

  createCaseReviewFromTask(taskId: number) {
    const caseReview = ruleRepository.createCaseReviewFromTask(taskId);
    if (!caseReview) return null;

    const deviationSummary = this.generateDeviationSummary(taskId);
    if (!deviationSummary) return caseReview;

    const conclusionFlag = this.determineConclusionFlag(deviationSummary);
    let caseType = CaseType.SUCCESS;
    if (conclusionFlag === 'risk') caseType = CaseType.DEVIATION;
    else if (conclusionFlag === 'fail') caseType = CaseType.FAILURE;

    return ruleRepository.updateCaseReview(caseReview.id, {
      deviation_summary: deviationSummary.overall_conclusion,
      review_summary: JSON.stringify(deviationSummary),
      case_type: caseType,
    }) || caseReview;
  }

  completeReview(taskId: number, operatorName: string): ReviewResult | null {
    const task = taskRepository.getTaskById(taskId);
    if (!task) return null;

    const deviationSummary = this.generateDeviationSummary(taskId);
    const experienceDrafts = this.generateExperienceDrafts(taskId);

    taskRepository.updateTask(taskId, {
      review_status: 'completed',
      expert_note: deviationSummary?.overall_conclusion || null,
    } as any);

    taskStateMachine.transition(taskId, TaskStatus.REVIEW_COMPLETED, operatorName);

    let caseReviewId: number | null = null;
    try {
      const caseReview = this.createCaseReviewFromTask(taskId);
      if (caseReview) caseReviewId = caseReview.id;
    } catch {
      // Case review creation is best-effort
    }
    try { caseAutoSedimentationService.sediment(taskId, caseReviewId); } catch { /* evidence sedimentation is best-effort */ }

    // P2-T9: 样本权重分层 — 根据偏差摘要自动分类并写入 execution_feedbacks
    try {
      const sampleClass = this._classifyFeedbackSample(deviationSummary);
      const sampleWeight = sampleClass === 'A' ? 1.0 : (sampleClass === 'B' ? 0.5 : 2.0);
      recommendationRepository.updateTaskFeedbackSampleClass(taskId, sampleClass, sampleWeight);
    } catch {
      // 样本分类为尽力而为，失败不阻断主流程
    }

    auditRepository.writeAuditLog({
      action_code: AuditActionCode.REVIEW_COMPLETED,
      action_target_type: 'analysis_task',
      action_target_id: taskId,
      operator_name: operatorName,
      detail_json: JSON.stringify({
        deviation_summary: deviationSummary?.overall_conclusion,
        experience_drafts_count: experienceDrafts.length,
        case_review_id: caseReviewId,
      }),
    });

    return {
      deviation_summary: deviationSummary!,
      experience_drafts: experienceDrafts,
      case_review_id: caseReviewId,
    };
  }

  convertDraftToExperience(draft: ExperienceDraft, ownerName: string): boolean {
    try {
      ruleRepository.createExpertExperience({
        experience_code: draft.experience_code,
        experience_title: draft.experience_title,
        experience_type: draft.experience_type as ExperienceType,
        applicable_goal_type: null,
        applicable_area_code: null,
        applicable_stage_code: null,
        applicable_unit_code: null,
        trigger_condition: null,
        recommended_action: draft.recommended_action,
        forbidden_action: draft.forbidden_action,
        success_signal: draft.success_signal,
        risk_signal: draft.risk_signal,
        experience_body: draft.experience_body,
        owner_expert_name: ownerName,
        enabled: true,
        // 经验沉淀闭环：回填来源任务，支持「哪些经验来自任务 X」溯源
        source_task_id: draft.source_task_id ?? null,
      });
      return true;
    } catch {
      return false;
    }
  }

  private determineConclusionFlag(summary: DeviationSummary | null): ConclusionFlag {
    if (!summary) return ConclusionFlag.PASS;
    if (summary.rejected_count === summary.total_recommendations) return ConclusionFlag.FAIL;
    if (summary.partially_accepted_count > 0 || summary.rejected_count > 0) return ConclusionFlag.RISK;
    return ConclusionFlag.PASS;
  }

  /**
   * P2-T9 样本权重分层：根据偏差摘要计算反馈样本分类。
   *
   * 分类规则：
   *   A（正样本，weight=1.0）: rejected_count === 0（所有建议全部采纳）
   *   C（负样本，weight=2.0）: rejected_count / total >= 0.8（80%以上被驳回）
   *   B（混合，weight=0.5）  : 介于两者之间
   */
  private _classifyFeedbackSample(summary: DeviationSummary | null): 'A' | 'B' | 'C' {
    if (!summary || summary.total_recommendations === 0) return 'B';
    if (summary.rejected_count === 0) return 'A';
    const rejectedRatio = summary.rejected_count / summary.total_recommendations;
    if (rejectedRatio >= 0.8) return 'C';
    return 'B';
  }
}

export const closedLoopService = new ClosedLoopService();
