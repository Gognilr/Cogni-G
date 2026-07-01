import { CallStatus, DesensitizationStrategyType, TargetFieldCategory, ScenarioType } from '../enums';

export interface ExternalCallAudit {
  id: number;
  task_id: number;
  request_id: string;
  endpoint_name: string;
  request_payload_hash: string;
  request_payload_preview: string | null;
  response_payload_preview: string | null;
  http_status: number | null;
  call_status: CallStatus;
  error_message: string | null;
  duration_ms: number | null;
  desensitization_rule_version: string | null;
  prompt_template_code: string | null;
  prompt_template_version: string | null;
  rendered_prompt_hash: string | null;
  created_at: string;
}

export interface AuditLog {
  id: number;
  action_code: string;
  action_target_type: string;
  /** 整数型主键（非 UUID 实体传入真实 ID；UUID 实体填 0，配合 action_target_uuid 使用） */
  action_target_id: number;
  /** UUID 主键实体（如图谱节点/边）的标识符，与 action_target_id=0 配合使用 */
  action_target_uuid: string | null;
  operator_name: string;
  detail_json: string | null;
  created_at: string;
  /** H2 哈希链：上一条记录的 entry_hash（创世锚为 GENESIS_HASH） */
  prev_hash: string | null;
  /** H2 哈希链：本条记录的 SHA256 摘要，覆盖全部业务字段 */
  entry_hash: string | null;
}

export interface DesensitizationRule {
  id: number;
  rule_code: string;
  target_field_code: string;
  target_field_category: TargetFieldCategory;
  alias_field_name: string | null;
  strategy_type: DesensitizationStrategyType;
  allow_external_send: boolean;
  strategy_config_json: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

// =============== 新增类型：策略模板 ===============
export interface DesensitizationStrategyTemplate {
  id: number;
  template_code: string;
  template_name: string;
  scenario_type: ScenarioType | string;
  description: string;
  enabled: boolean;
  rule_ids: number[];
  created_at: string;
  updated_at: string;
}

// =============== 新增类型：字段映射（用于还原） ===============
export interface TaskFieldMapping {
  id: number;
  task_id: number;
  external_call_id: number | null;
  target_field_category: TargetFieldCategory;
  original_field_code: string;
  original_field_name: string;
  original_value: string | null;
  desensitized_value: string;
  strategy_type: DesensitizationStrategyType;
  strategy_params_json: string | null;
  correlation_group_id: number | null;
  created_at: string;
}

// =============== 新增类型：策略配置 ===============
export interface PerturbationConfig {
  perturbation_ratio: number;
  preserve_mean: boolean;
  preserve_std: boolean;
  random_seed: number | null;
  precision: number;
  range_min: number | null;
  range_max: number | null;
}

export interface RangeClippingConfig {
  min_value: number;
  max_value: number;
}

export interface StrategyConfig {
  perturbation?: PerturbationConfig;
  rangeClipping?: RangeClippingConfig;
}