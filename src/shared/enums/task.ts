export enum TaskType {
  TARGET_ACHIEVEMENT = 'target_achievement',
  CURRENT_OPTIMIZATION = 'current_optimization',
  RAW_MATERIAL_REVERSE = 'raw_material_reverse',
  PROCESS_REVERSE = 'process_reverse',
  REVIEW_DIAGNOSIS = 'review_diagnosis',
  // V4.0 C2 · 价值优化任务类型（经济目标；task_type 为自由 TEXT，零 schema 改动）。
  // 加入本枚举即自动纳入 audit-repository.VALID_ACTIVATION_TASK_TYPES 白名单，
  // 使策略脱敏模板可按类型激活（复核方案 C2 步骤 2「机制自动覆盖新类型」）。
  PROFIT_MAX = 'profit_max',
  ENERGY_MIN = 'energy_min',
  COST_MIN = 'cost_min',
  // V6.8 S4-2a（R24）· 放大推演：一类普通分析任务，只能由放大页的 scaleupDeduction:create 建出，
  // 不得从「新建任务」入口手工创建，也不得被改成别的类型（task-repository 在创建 / 改类型两处挡）。
  // 其数值是起始规模基准值贴着目标级字段名，一律不得进入训练 / 语料 / 案例（§3.6，test:v68-s4-train-exclusion）。
  SCALE_UP_DEDUCTION = 'scale_up_deduction',
}

export enum TaskSource {
  MANUAL_CREATE = 'manual_create',
  HISTORY_COPY = 'history_copy',
  CASE_TRANSFER = 'case_transfer',
  SYSTEM_DEMO_SEED = 'system_demo_seed',
}

export enum TaskStatus {
  DRAFT = 'draft',
  READY_FOR_REVIEW = 'ready_for_review',
  CALLING_MODEL = 'calling_model',
  AWAITING_OFFLINE_RESULT = 'awaiting_offline_result',
  ANALYSIS_FAILED = 'analysis_failed',
  RESULT_GENERATED = 'result_generated',
  AWAITING_EXPERT_DECISION = 'awaiting_expert_decision',
  DECISION_FINALIZED = 'decision_finalized',
  AWAITING_FEEDBACK = 'awaiting_feedback',
  FEEDBACK_COMPLETED = 'feedback_completed',
  REVIEWING = 'reviewing',
  REVIEW_COMPLETED = 'review_completed',
  ARCHIVED = 'archived',
}

export enum ConfidentialityLevel {
  NORMAL = 'normal',
  SENSITIVE = 'sensitive',
  CORE = 'core',
}
