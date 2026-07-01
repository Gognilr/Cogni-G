import { RecommendationType, GoalType, ActionTargetType, ActionDirection, PriorityLevel, RiskLevel, ConfidenceLevel, ExpertDecisionStatus } from '../enums';

export interface Recommendation {
  id: number;
  task_id: number;
  recommendation_code: string;
  recommendation_type: RecommendationType;
  goal_type: GoalType;
  goal_text: string;
  action_target_type: ActionTargetType;
  action_target_code: string;
  action_target_name: string;
  action_direction: ActionDirection;
  suggested_range_min: number | null;
  suggested_range_max: number | null;
  unit: string | null;
  priority_level: PriorityLevel;
  risk_level: RiskLevel;
  constraint_notes: string | null;
  risk_notes: string | null;
  evidence_rules_json: string | null;
  evidence_experiences_json: string | null;
  evidence_cases_json: string | null;
  model_reasoning_summary: string | null;
  confidence_level: ConfidenceLevel;
  expert_decision_status: ExpertDecisionStatus;
  final_execution_value: number | null;
  expert_feedback_note: string | null;
  // P2-1/P2-3: AI 实际引用字段编码集合（P2-1 填充，P2-3 消费）
  evidence_fields_json?: string | null;
  // P2-3: 局部验证摘要 JSON {shap_consistency, shap_top_fields, suspect_citations}
  local_verification_json?: string | null;
  // P2-3: SHAP 归因一致性得分 0-1（E 为空时 null）
  shap_consistency?: number | null;
  // P2-4: 四分量加权聚合最终置信度 0-1
  aggregated_confidence?: number | null;
  // P3-2: 模型自检标记（1=自检发现该建议潜在违规）
  self_check_flag?: number | null;
  // P3-2: 违规描述 JSON 字符串（含 violated_constraint 等）
  self_check_violation?: string | null;
  // P5-1: 生成本条建议时使用的 Prompt 模板版本号（用于胜率统计）
  template_version_id?: string | null;
  // F 真·多模型主流程：建议来源模型维度（单发为 NULL → 决策中心维持单视图）
  source_provider_id?: string | null;
  source_model_name?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExecutionFeedback {
  id: number;
  task_id: number;
  recommendation_id: number | null;
  feedback_status: string;
  actual_execution_note: string | null;
  actual_result_summary: string | null;
  deviation_reason: string | null;
  feedback_user: string;
  feedback_time: string;
  created_at: string;
  updated_at: string;
}

export interface FivePartSuggestion {
  goal: {
    goal_type: string;
    goal_text: string;
  };
  action: {
    action_target_type: string;
    action_target_code: string;
    action_target_name: string;
    action_direction: string;
  };
  magnitude: {
    suggested_range_min: number;
    suggested_range_max: number;
    unit: string;
  };
  constraints_and_risks: {
    constraint_notes: string[];
    risk_notes: string[];
    risk_level: string;
  };
  evidence: {
    rules: Array<{ rule_code: string; rule_summary: string }>;
    experiences: Array<{ experience_code: string; experience_summary: string }>;
    cases: Array<{ case_code: string; case_summary: string }>;
    model_reasoning_summary: string;
  };
}