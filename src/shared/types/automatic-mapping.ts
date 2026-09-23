export type AutomaticMappingDisposition = 'AUTO_APPLY' | 'NEEDS_CONFIRMATION' | 'BLOCKED';

export type AutomaticMappingMethod =
  | 'APPROVED_PROFILE_EXACT'
  | 'APPROVED_TEMPLATE_EXACT'
  | 'NORMALIZED_TAG'
  | 'FIELD_NAME'
  | 'FIELD_ALIAS'
  | 'NONE';

export type AutomaticMappingReasonCode =
  | 'APPROVED_PROFILE_EXACT'
  | 'APPROVED_TEMPLATE_EXACT'
  | 'NAME_OR_ALIAS_CANDIDATE'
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
  conflicts: AutomaticMappingConflict[];
  evidence: AutomaticMappingEvidence[];
  /** B3 操作员路径：需要先从已登记的同量纲单位中选择来源单位。 */
  requires_source_unit_confirmation?: boolean;
  unit_options?: Array<{ unit_code: string; display_label: string }>;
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
