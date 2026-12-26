export interface DeviceArea {
  id: number;
  task_id: number;
  area_code: string;
  area_name: string;
  area_index: number;
  constraint_summary: string | null;
  expert_note: string | null;
}

export interface ProcessStage {
  id: number;
  task_id: number;
  task_device_area_id: number;
  stage_code: string;
  stage_name: string;
  stage_index: number;
  stage_goal: string | null;
  stage_constraint: string | null;
  stage_note: string | null;
}

export interface ProcessUnit {
  id: number;
  task_id: number;
  task_process_stage_id: number;
  unit_code: string;
  unit_name: string;
  unit_type: string;
  unit_index: number;
  is_key_unit: boolean;
  constraint_summary: string | null;
}

export interface ProcessMetricValue {
  id: number;
  task_id: number;
  task_process_stage_id: number;
  task_process_unit_id: number;
  field_code: string;
  field_name: string;
  setpoint_value: number | null;
  actual_value: number | null;
  average_value: number | null;
  max_value: number | null;
  min_value: number | null;
  fluctuation_value: number | null;
  unit: string | null;
  is_external_send: boolean;
  expert_comment: string | null;
  cpk?: number | null;
  exceed_duration_minutes?: number | null;
  process_state?: string | null;
  /** Phase 8-T2 四维时空字段 */
  current_value?: number | null;
  value_t_minus_1?: number | null;
  value_t_minus_2?: number | null;
  sample_interval_mins?: number | null;
  operator_trend_tag?: string | null;
  evidence_state?: 'file' | 'batch' | 'manual_entry' | 'manual_modified' | 'mismatch' | 'scaleup_basis' | 'unclassified';
}

export interface StageResultValue {
  id: number;
  task_id: number;
  task_process_stage_id: number;
  result_code: string;
  result_name: string;
  current_value_number: number | null;
  current_value_text: string | null;
  target_value_number: number | null;
  target_value_text: string | null;
  deviation_value: number | null;
  conclusion_flag: string | null;
  /** V6.7 J49：窗口标准差（`{field}__std` 的取值来源）。人工录入的任务留 NULL。 */
  fluctuation_value?: number | null;
  unit: string | null;
  sample_process_state?: string | null;
  sample_time_minutes?: number | null;
  evidence_state?: 'file' | 'batch' | 'manual_entry' | 'manual_modified' | 'mismatch' | 'scaleup_basis' | 'unclassified';
}

export interface ProductMetricValue {
  id: number;
  task_id: number;
  field_code: string;
  field_name: string;
  current_value_number: number | null;
  target_value_number: number | null;
  actual_value_number: number | null;
  current_value_text: string | null;
  target_value_text: string | null;
  actual_value_text: string | null;
  deviation_value: number | null;
  grade_result: string | null;
  conclusion_flag: string | null;
  /** V6.7 J49：窗口标准差（`{field}__std` 的取值来源）。人工录入的任务留 NULL。 */
  fluctuation_value?: number | null;
  unit: string | null;
  evidence_state?: 'file' | 'batch' | 'manual_entry' | 'manual_modified' | 'mismatch' | 'scaleup_basis' | 'unclassified';
}

export interface DeviceAreaTemplate {
  id: number;
  area_code: string;
  area_name: string;
  area_order: number;
  description: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProcessStageTemplate {
  id: number;
  device_area_template_id: number;
  stage_code: string;
  stage_name: string;
  stage_order: number;
  description: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProcessUnitTemplate {
  id: number;
  stage_template_id: number;
  unit_code: string;
  unit_name: string;
  unit_type: string;
  unit_order: number;
  is_key_unit: boolean;
  constraint_summary: string | null;
  description: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProcessMetricDefinition {
  id: number;
  unit_template_id: number;
  field_code: string;
  field_name: string;
  data_type: string;
  unit: string | null;
  allow_external_send: boolean;
  is_key_metric: boolean;
  description: string | null;
  enabled: boolean;
  safe_range_min?: number | null;
  safe_range_max?: number | null;
  constraint_type?: string | null;
  unit_type_group?: string | null;
}

export interface StageResultDefinition {
  id: number;
  stage_template_id: number;
  result_code: string;
  result_name: string;
  data_type: string;
  unit: string | null;
  allow_external_send: boolean;
  description: string | null;
  enabled: boolean;
}

export interface ProductQualityMetricDefinition {
  id: number;
  field_code: string;
  field_name: string;
  data_type: string;
  unit: string | null;
  allow_external_send: boolean;
  is_key_metric: boolean;
  description: string | null;
  enabled: boolean;
}

export interface TaskDetail {
  task: import('./task').AnalysisTask;
  raw_materials: import('./task').RawMaterialCondition[];
  raw_material_metrics: import('./task').RawMaterialMetricValue[];
  device_areas: DeviceArea[];
  process_stages: ProcessStage[];
  process_units: ProcessUnit[];
  process_metric_values: ProcessMetricValue[];
  stage_result_values: StageResultValue[];
  product_result_values: ProductMetricValue[];
}

export interface ProcessEvent {
  id: number;
  task_id: number;
  event_type: string;
  event_description: string | null;
  relative_time_minutes: number | null;
  duration_minutes: number | null;
  severity: string;
  is_external_send: boolean;
}

export interface DataQualityFlag {
  id: number;
  task_id: number;
  field_code: string;
  quality_type: string;
  quality_note: string | null;
  affected_duration_minutes: number | null;
}

export interface QualityLagConfig {
  id: number;
  quality_field_code: string;
  process_field_code: string;
  lag_minutes_min: number;
  lag_minutes_max: number;
  aggregation: string;
  note: string | null;
  enabled: boolean;
}

export interface MLPredictionResult {
  id: number;
  task_id: number;
  prediction_json: string;
  shap_json: string | null;
  anomaly_flags_json: string | null;
  model_version: string | null;
  computed_at: string;
}

export interface RuleCheckLog {
  id: number;
  task_id: number;
  check_stage: string;
  passed: boolean;
  violations_json: string | null;
  checked_at: string;
}

export interface RuleCheckResult {
  passed: boolean;
  /** true=规则已完整评估；false=缺输入或执行失败，不能被视为通过。 */
  determinate: boolean;
  violations: Array<{
    field_code: string;
    violation_level: 'HARD_VIOLATION' | 'SOFT_WARNING' | 'PASS';
    rule_description: string;
    /** 英文界面的结构化描述，业务字段名保留原文。 */
    rule_description_en?: string;
    actual_value: number | null;
    limit_value: number | null;
    /** Local expert evidence only. Omit when the compared coordinate has no proven unit. */
    unit?: string | null;
    /** H5：第二道规则的区间违规落在哪一端：lower=下端、upper=上端、range=区间自相矛盾、field=任务外字段、clamped=还原时被夹到安全边界、unrestored=数值未还原无法核对、unverifiable=还原失败无法核对、structured=违反约束规则的结构化绑定（禁调 / 合计上下限 / 偏差上限，H18）。 */
    range_end?: 'lower' | 'upper' | 'range' | 'field' | 'clamped' | 'unrestored' | 'unverifiable' | 'point' | 'structured';
    /**
     * P1-4 埋点：该违规字段的约束是否已在 prompt 中"前置披露"（hard_constraints 块）。
     * 用于上线后验证"披露 → 拦截率下降"假设（ML 监控中心对比）。
     * 第二道拦截中凡能匹配到约束规则的字段，其约束均已进入披露块 → true。
     */
    was_predisclosed?: boolean;
  }>;
  summary: string;
  /**
   * V6.8 S4-2b：放大推演任务的第二道规则按「放大专用模式」校核时才有。
   * 表达式规则里缺少基准值的规则记「未判定」、不阻断；这里给出已校核 / 未判定个数，供 L2 如实显示。
   */
  expression_rule_coverage?: { evaluated: number; unresolved: number };
  /**
   * V6.8 H17：第二道规则按字段 / 设备 / 工段 / 区域作用域读取约束规则（constraint_rules）的覆盖：
   * evaluated=本次建议涉及的字段上已按上下界校核的规则数；unresolved=无法自动校核的规则数（不可编译 / 表达式或上下界无效），
   * 它们不计为通过；unresolved_rule_names 是这些规则的人话名（不含内部编码）。
   */
  scoped_rule_coverage?: { evaluated: number; unresolved: number; unresolved_rule_names: string[] };
}

export interface TaskContextPackage {
  task_summary: {
    task_code: string;
    task_name: string;
    task_type: string;
    target_summary: string;
    constraint_summary: string | null;
    confidentiality_level: string;
    plant_code: string | null;
  };
  layer1_static: unknown[];
  layer2_raw_material: unknown[];
  layer3_process_dynamic: unknown[];
  layer4_intermediate: unknown[];
  layer5_product_quality: unknown[];
  layer6_constraint_boundary: unknown[];
  /** @deprecated 旧事件列表（保留向后兼容，新代码用 event_timeline）。 */
  events?: unknown[];
  /** P0-A4 工况事件时间线：结构化列表 + 自然语言摘要。 */
  event_timeline?: { structured: unknown[]; natural_language: string };
  data_quality: { overall_score: number; flags: unknown[] };
  lag_config: unknown[];
  semantic_summary?: string[];
  causal_topology?: {
    nodes: Array<{ id: string; type: string; linked_field: string | null }>;
    edges: Array<{ from: string; to: string; type: string }>;
    inferred_edges?: Array<{ from_field: string; to_field: string; strength: number; direction: string }>;
    source: 'graph' | 'merged';
  };
  ml_prediction?: unknown;
  shap_explanation?: unknown[];
  rule_check_first_pass?: RuleCheckResult;
  desensitization_note?: string;
  /** V1.1 OPT-03：未绑图同工艺字段参与单机分析时的显式标记（跳过拓扑/物料衡算校核，绝不伪造图谱关系）。 */
  topology_check_summary?: {
    has_unbound_fields: boolean;
    unbound_field_codes: string[];
    skipped_checks: Array<'topology' | 'material_balance'>;
    note: string;
  };
}
