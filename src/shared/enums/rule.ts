export enum RuleType {
  SAFETY_BOUNDARY = 'safety_boundary',
  PARAMETER_LIMIT = 'parameter_limit',
  EQUIPMENT_LOAD = 'equipment_load',
  ENERGY_CONSTRAINT = 'energy_constraint',
  EMISSION_CONSTRAINT = 'emission_constraint',
  RAW_MATERIAL_CONSTRAINT = 'raw_material_constraint',
  FORBIDDEN_ADJUSTMENT = 'forbidden_adjustment',
  // ── 通用元规则类型（global 作用域，跟具体工厂/图谱无关）──────────────
  DEVIATION_CONTROL = 'deviation_control',     // G2：设定值-实际值偏差
  SUSTAINED_VIOLATION = 'sustained_violation', // G3：连续越限升级
  MASS_BALANCE = 'mass_balance',               // G4：物料平衡闭合
  PHYSICAL_SANITY = 'physical_sanity',         // G5：物理合理性
  FLAMMABILITY_MARGIN = 'flammability_margin', // 平台安全网·阶段一：燃爆裕度（按介质危险性自动生效）
  ENERGY_BALANCE = 'energy_balance',           // 平台安全网·阶段二：能量守恒闭合（与物料平衡对称）
  RATE_SPIKE = 'rate_spike',                   // 平台安全网·阶段二：运行数据侧变化率突变
}

export enum TargetScopeType {
  AREA = 'area',
  STAGE = 'stage',
  UNIT = 'unit',
  METRIC = 'metric',
  GLOBAL = 'global', // 全局通用元规则（不绑定具体测点/工段/区域/设备）
}

export enum HitAction {
  BLOCK = 'block',
  WARN = 'warn',
  NOTIFY = 'notify',
}

export enum ExperienceType {
  RAW_MATERIAL = 'raw_material',
  STAGE = 'stage',
  EQUIPMENT = 'equipment',
  TUNING = 'tuning',
  ABNORMAL = 'abnormal',
  STRATEGY = 'strategy',
}

export enum CaseType {
  SUCCESS = 'success',
  FAILURE = 'failure',
  DEVIATION = 'deviation',
}

export enum ConclusionFlag {
  PASS = 'pass',
  RISK = 'risk',
  FAIL = 'fail',
}

export enum FeedbackStatus {
  NOT_STARTED = 'not_started',
  PARTIAL_FEEDBACK = 'partial_feedback',
  COMPLETED = 'completed',
  VALIDATED = 'validated',
}

export enum ReviewStatus {
  NOT_STARTED = 'not_started',
  IN_PROGRESS = 'in_progress',
  EXPERIENCE_DRAFTING = 'experience_drafting',
  COMPLETED = 'completed',
}