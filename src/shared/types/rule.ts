import { RuleType, TargetScopeType, HitAction, ExperienceType, CaseType } from '../enums';

export interface ConstraintRule {
  id: number;
  rule_code: string;
  rule_name: string;
  rule_type: RuleType;
  target_scope_type: TargetScopeType;
  target_scope_code: string;
  trigger_expression: string;
  lower_bound: number | null;
  upper_bound: number | null;
  priority_level: string;
  hit_action: HitAction;
  rule_description: string | null;
  enabled: boolean;
}

export interface ExpertExperience {
  id: number;
  experience_code: string;
  experience_title: string;
  experience_type: ExperienceType;
  applicable_goal_type: string | null;
  applicable_area_code: string | null;
  applicable_stage_code: string | null;
  applicable_unit_code: string | null;
  trigger_condition: string | null;
  recommended_action: string;
  forbidden_action: string | null;
  success_signal: string | null;
  risk_signal: string | null;
  experience_body: string;
  owner_expert_name: string;
  enabled: boolean;
  // 经验沉淀闭环：来源任务 id（反馈后「沉淀经验」转出时回填；手工录入/存量行为 null）
  source_task_id?: number | null;
}

export interface CaseReview {
  id: number;
  linked_task_id: number;
  case_code: string;
  case_name: string;
  case_type: CaseType;
  golden_flag: boolean;
  result_summary: string;
  deviation_summary: string | null;
  review_summary: string | null;
  generated_experience_flag: boolean;
  enabled?: boolean;
}