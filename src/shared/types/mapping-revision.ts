import type { AutomaticMappingPlan } from './automatic-mapping';

export type MappingExceptionType =
  | 'UNMAPPED_TAG'
  | 'AMBIGUOUS_MATCH'
  | 'UNIT_CONFLICT'
  | 'PROCESS_CONFLICT'
  | 'UNBOUND_FIELD'
  | 'TEMPLATE_DRIFT'
  | 'DUPLICATE_CONFLICT';

export type MappingExceptionConflictKind =
  | 'NO_APPROVED_MAPPING'
  | 'AMBIGUOUS_PLAN_DECISION'
  | 'SOURCE_UNIT_MISSING'
  | 'SOURCE_UNIT_MISMATCH'
  | 'TARGET_UNIT_MISMATCH'
  | 'NON_FINITE_CONVERSION'
  | 'TARGET_FIELD_NOT_FOUND'
  | 'TARGET_FIELD_PROCESS_CONFLICT'
  | 'TARGET_FIELD_UNBOUND'
  | 'DUPLICATE_SAME_VALUE'
  | 'DUPLICATE_DIFFERENT_VALUE'
  | 'TEMPLATE_DRIFT';

export interface MappingRevisionActor {
  userId: number;
  operatorName: string;
}

export interface MappingRevisionGovernanceInput {
  change_summary: string;
  approval_reason: string;
  expected_impact_scope_sha256: string;
}

export interface GovernedMappingSnapshotEntry {
  raw_tag: string;
  raw_tag_normalized: string;
  field_code: string;
  scale_factor: number;
  offset_value: number;
  source_unit: string | null;
  target_unit: string | null;
  legacy_mapping_id: number | null;
}

export interface MappingRevisionImpactScope {
  profile_id: string;
  profile_version: number;
  base_mapping_revision: number;
  proposed_mapping_revision: number;
  changed_raw_tags: string[];
  affected_receipt_ids: number[];
  receipt_count_examined: number;
  basis: 'FROZEN_MAPPING_PLANS';
}

export interface SourceMappingRevisionPublishedEvent {
  profile_id: string;
  profile_version: number;
  process_code: string;
  base_mapping_revision: number;
  mapping_revision: number;
  mapping_snapshot_sha256: string;
  mappings: GovernedMappingSnapshotEntry[];
  governance: MappingRevisionGovernanceInput;
  actor: MappingRevisionActor;
  created_at: string;
}

/**
 * SourceProfileService 在自身 SQLite 事务内调用。实现必须使用同一数据库连接同步写入，
 * 抛错会使 mapping revision、当前 revision 指针、审计和治理事实一并回滚。
 */
export interface SourceMappingRevisionGovernanceSink {
  write(event: SourceMappingRevisionPublishedEvent): void;
}

export interface MappingRevisionGovernanceView {
  profile_id: string;
  profile_version: number;
  mapping_revision: number;
  base_mapping_revision: number;
  governance_origin: 'NATIVE' | 'LEGACY_V59';
  change_summary: string;
  approval_reason: string | null;
  impact_scope: MappingRevisionImpactScope;
  impact_scope_sha256: string;
  approved_by_user_id: number;
  approved_by_name: string;
  approved_at: string;
}

export interface FrozenMappingReceipt {
  batch_id: number;
  profile_id: string;
  profile_version: number;
  mapping_revision: number;
  mapping_snapshot_sha256: string | null;
  template_id: string | null;
  template_version: number | null;
  mapping_plan: AutomaticMappingPlan;
  mapping_plan_sha256: string;
  auto_apply_count: number;
  needs_confirmation_count: number;
  blocked_count: number;
  rule_approved_by_user_id: number | null;
  rule_approved_by_name: string | null;
  operator_user_id: number;
  operator_name: string;
  frozen_at: string;
  idempotent: boolean;
}

export interface MappingBackfillExceptionCounts {
  total: number;
  by_type: Record<MappingExceptionType, number>;
  by_conflict_kind: Partial<Record<MappingExceptionConflictKind, number>>;
}

export interface MappingBackfillResult {
  operation_id: string;
  profile_id: string;
  profile_version: number;
  mapping_revision: number;
  mapping_snapshot_sha256: string;
  selected_receipt_ids: number[];
  rows_examined: number;
  matched_rows: number;
  inserted_rows: number;
  remaining_rows: number;
  exceptions: MappingBackfillExceptionCounts;
  result_sha256: string;
  completed_at: string;
  idempotent: boolean;
}

export interface MappingRevisionAuditEvent {
  actionCode:
    | 'MAPPING_RECEIPT_FROZEN'
    | 'MAPPING_BACKFILL_COMPLETED';
  targetType: 'historian_import_receipt' | 'mapping_backfill_operation';
  targetId: string;
  actor: MappingRevisionActor;
  detail: Record<string, unknown>;
}

export interface MappingRevisionAuditSink {
  write(event: MappingRevisionAuditEvent): void;
}
