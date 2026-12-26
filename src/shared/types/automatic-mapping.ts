/**
 * IGNORED：操作员在该来源档案当前映射版本上明确选择「不导入此列」。它不是阻断，
 * 也不是自动应用（不携带映射），导入时该列不产生样本；下次同格式文件不再询问。
 */
export type AutomaticMappingDisposition = 'AUTO_APPLY' | 'NEEDS_CONFIRMATION' | 'BLOCKED' | 'IGNORED';

export type AutomaticMappingMethod =
  | 'APPROVED_PROFILE_EXACT'
  | 'APPROVED_TEMPLATE_EXACT'
  | 'NORMALIZED_TAG'
  | 'FIELD_NAME'
  | 'FIELD_ALIAS'
  | 'PROCESS_FIELD_RANKED'
  | 'OPERATOR_IGNORED'
  /** V6.9 I2 / R30：命中本工艺工厂位号表（正式映射版本）登记的对应。 */
  | 'TAG_LIST_EXACT'
  | 'NONE';

export type AutomaticMappingReasonCode =
  | 'APPROVED_PROFILE_EXACT'
  | 'APPROVED_TEMPLATE_EXACT'
  | 'NAME_OR_ALIAS_CANDIDATE'
  | 'PROCESS_FIELD_RANKED_CANDIDATE'
  | 'TAG_LIST_CANDIDATE'
  | 'TAG_LIST_CONFLICT'
  | 'NO_CANDIDATE_FIELD'
  | 'IGNORED_BY_OPERATOR'
  | 'SOURCE_PROFILE_NOT_MATCHED'
  | 'SOURCE_PROFILE_AMBIGUOUS'
  | 'SOURCE_PROFILE_STRONG_FINGERPRINT_REQUIRED'
  | 'DETERMINISTIC_RULE_CONFLICT'
  | 'DUPLICATE_RAW_TAG'
  | 'AMBIGUOUS_MATCH'
  | 'UNMAPPED_TAG'
  | 'TARGET_FIELD_NOT_FOUND'
  | 'UNIT_CONFLICT'
  | 'DIMENSION_CONFLICT'
  | 'PROCESS_CONFLICT'
  | 'UNBOUND_FIELD';

export interface AutomaticMappingEvidence {
  kind:
    | 'SOURCE_PROFILE'
    | 'MAPPING_REVISION'
    | 'CONTROLLED_TEMPLATE'
    | 'RAW_TAG'
    | 'FIELD_CODE'
    | 'FIELD_NAME'
    | 'FIELD_ALIAS'
    | 'UNIT'
    | 'DIMENSION'
    | 'PROCESS'
    | 'GRAPH_BINDING'
    | 'SAMPLE_VALUE';
  summary: string;
  value?: string | number | boolean | null;
  reference?: string | null;
}

export interface AutomaticMappingConflict {
  code:
    | 'TARGET_FIELD_NOT_FOUND'
    | 'UNIT_CONFLICT'
    | 'DIMENSION_CONFLICT'
    | 'PROCESS_CONFLICT'
    | 'UNBOUND_FIELD';
  message: string;
}

export interface AutomaticMappingCandidate {
  field_code: string;
  field_name: string;
  field_unit: string | null;
  field_process_code: string | null;
  method: Exclude<AutomaticMappingMethod, 'NONE'>;
  matched_value: string;
  graph_nodes: Array<{
    node_id: string;
    display_name: string;
    node_code: string | null;
    process_code: string | null;
  }>;
  sample_values: Array<string | number | boolean | null>;
  recommended_reason: string;
  /** V6.9 I2：位号前缀（TI / PI / FI…）对应的物理量与该字段一致；界面据此先只列这些候选。 */
  prefix_match?: boolean;
  conflicts: AutomaticMappingConflict[];
  evidence: AutomaticMappingEvidence[];
  /** B3 操作员路径：需要先从已登记的同量纲单位中选择来源单位。 */
  requires_source_unit_confirmation?: boolean;
  unit_options?: Array<{ unit_code: string; display_label: string }>;
  /**
   * V6.8 B3 补：建议预选的来源单位。仅当它是已登记选项、且样本值在该单位下落在字段安全范围内时给出；
   * 否则为 null，由操作员自己选（界面不预选）。它只是预选，操作员确认前可改。
   */
  suggested_source_unit?: string | null;
  /** V6.8 B3 补：按工艺字段排序的候选分值（越大越靠前），仅 PROCESS_FIELD_RANKED 使用。 */
  rank_score?: number;
  /** V1.1 OPT-07：从单行复合表头拆解提取出的原始单位（保留原表头文本，仅作候选与建议单位）。 */
  extracted_unit?: string | null;
  /** V1.1 OPT-07：从单行复合表头拆解剥离出的纯名称。 */
  decomposed_name?: string | null;
  /** V1.1 OPT-03：候选字段未绑定当前工艺图谱节点，作为无拓扑约束的普通工艺参数参与单机分析。 */
  graph_unbound?: boolean;
  /** V1.1 OPT-03：显式标注未入图字段跳过拓扑与物料衡算校核。 */
  topology_check_skipped?: boolean;
  /** V1.1 OPT-03：未入图跳过拓扑/物料衡算校核的说明。 */
  topology_check_note?: string;
}

export interface AutomaticAppliedMapping {
  field_code: string;
  scale_factor: number;
  offset_value: number;
  source_unit: string | null;
  target_unit: string | null;
  profile_id: string;
  profile_version: number;
  mapping_revision: number;
  template_id: string | null;
  template_version: number | null;
}

export interface AutomaticMappingDecision {
  raw_tag: string;
  source_unit: string | null;
  method: AutomaticMappingMethod;
  reason: {
    code: AutomaticMappingReasonCode;
    message: string;
  };
  evidence: AutomaticMappingEvidence[];
  candidates: AutomaticMappingCandidate[];
  disposition: AutomaticMappingDisposition;
  applied_mapping: AutomaticAppliedMapping | null;
}

export interface AutomaticMappingSourceProfileRef {
  profile_id: string;
  version: number;
  process_code: string;
  source_system_code: string;
  source_system_name: string;
  current_mapping_revision: number;
  header_fingerprint_sha256: string | null;
  default_timezone?: string;
}

export interface AutomaticMappingProfileCandidate {
  profile_id: string;
  version: number;
  source_system_code: string;
  source_system_name: string;
}

export interface AutomaticMappingPlan {
  local_only: true;
  /** 服务端当前已批准位号表事实，独立于本次是否仍有列走 TAG_LIST_EXACT。 */
  tag_list_active?: boolean;
  header_fingerprint_sha256: string;
  source_profile: AutomaticMappingSourceProfileRef | null;
  source_profile_candidates: AutomaticMappingProfileCandidate[];
  controlled_template: {
    template_id: string;
    template_version: number;
  } | null;
  decisions: AutomaticMappingDecision[];
  summary: {
    total: number;
    auto_apply: number;
    needs_confirmation: number;
    blocked: number;
    /** 操作员已明确忽略的列数（不导入、不询问）。旧计划没有该字段时视为 0。 */
    ignored?: number;
    disposition: AutomaticMappingDisposition;
  };
}

/**
 * B7 只接受服务端内部 resolver 返回的模板；模板对象不属于 renderer/IPC 输入。
 * 持久化实现必须先证明 status=approved、来源档案版本、工艺和强指纹均精确一致。
 */
export interface ApprovedControlledMappingTemplate {
  template_id: string;
  template_version: number;
  status: 'approved';
  profile_id: string;
  profile_version: number;
  process_code: string;
  header_fingerprint_sha256: string;
  mappings: Array<{
    source_header: string;
    field_code: string;
    scale_factor: number;
    offset_value: number;
    source_unit: string | null;
    target_unit: string | null;
  }>;
}

export interface ApprovedControlledTemplateResolver {
  resolve(input: {
    profile_id: string;
    profile_version: number;
    process_code: string;
    header_fingerprint_sha256: string;
    headers: string[];
  }): ApprovedControlledMappingTemplate | null;
}
