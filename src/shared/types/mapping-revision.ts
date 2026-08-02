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

/**
 * 导入冻结专用 actor：`userId` 可为 null。
 *
 * 只有「导入回执冻结」这一条路径允许无登录态 —— 服务层直连调用（脚本、回归、离线工具）
 * 没有 currentUser，而 v61 已把 `operator_user_id` 放开为可空、身份底线交给
 * NOT NULL 的 `operator_name`。影响预览、规则发布、安全回灌等管理员写操作继续使用
 * 严格的 `MappingRevisionActor`，不得因为这里放开就一并放松。
 */
export interface MappingReceiptFreezeActor {
  userId: number | null;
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
  /** I3：来源权威顺序，数值越小越优先；旧 v61 快照缺失时按 1000 解释。 */
  authority_rank?: number;
  /** I3：替代顺序，0 为主来源，正数为已批准替代；旧快照缺失时按 0 解释。 */
  substitution_order?: number;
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

export interface MappingRevisionHistoryItem {
  profile_id: string;
  profile_version: number;
  mapping_revision: number;
  status: 'approved' | 'disabled';
  snapshot_sha256: string;
  mapping_count: number;
  approved_by_user_id: number;
  approved_by_name: string;
  approved_at: string;
  created_at: string;
  is_current: boolean;
  governance: MappingRevisionGovernanceView | null;
}

export type MappingRevisionSnapshotMapping =
  Omit<GovernedMappingSnapshotEntry, 'raw_tag_normalized'>;

export interface MappingRevisionSnapshotView extends MappingRevisionHistoryItem {
  process_code: string;
  /** 可直接作为下一次 preview/publish 的 mappings 输入；规范化位号由服务端重算。 */
  mappings: MappingRevisionSnapshotMapping[];
}

/** v60：每条冻结回执要么完整绑定来源档案三元组，要么显式声明"无作用域"——
 *  数据库 CHECK 是唯一守恒来源，这里的联合类型只是把该守恒也带进 TS 类型系统。 */
export type MappingScope = 'SCOPED' | 'LEGACY_UNSCOPED';

/** LEGACY_UNSCOPED 回执实际生效的映射快照（旧兼容路径：无已发布 source profile）。
 *  不复用 AutomaticMappingPlan——那套结构的 applied_mapping 强制要求 profile_id，
 *  天然无法表达"无作用域"，故单独定义一个不依赖 profile 的最小快照形状。 */
export interface LegacyUnscopedMappingEntry {
  raw_tag: string;
  field_code: string;
  scale_factor: number;
  offset_value: number;
}

export interface LegacyUnscopedMappingSnapshot {
  local_only: true;
  scope: 'LEGACY_UNSCOPED';
  /** 本次实际生效的映射（可为空集——旧兼容路径也可能一个位号都没映上）。 */
  applied_mappings: LegacyUnscopedMappingEntry[];
  summary: {
    total: number;
    auto_apply: number;
    needs_confirmation: number;
    blocked: number;
  };
}

export interface FrozenMappingReceipt {
  batch_id: number;
  mapping_scope: MappingScope;
  profile_id: string | null;
  profile_version: number | null;
  mapping_revision: number | null;
  mapping_snapshot_sha256: string | null;
  template_id: string | null;
  template_version: number | null;
  mapping_plan: AutomaticMappingPlan | LegacyUnscopedMappingSnapshot;
  mapping_plan_sha256: string;
  auto_apply_count: number;
  needs_confirmation_count: number;
  blocked_count: number;
  rule_approved_by_user_id: number | null;
  rule_approved_by_name: string | null;
  /** v61：可空。无登录态的服务层直连导入记 null，身份底线由 operator_name 承担。 */
  operator_user_id: number | null;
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
  /** 冻结路径的 userId 可为 null（见 MappingReceiptFreezeActor）；审计以 operatorName 为身份底线。 */
  actor: MappingReceiptFreezeActor;
  detail: Record<string, unknown>;
}

export interface MappingRevisionAuditSink {
  write(event: MappingRevisionAuditEvent): void;
}
