import crypto from 'crypto';
import type Database from 'better-sqlite3';
import type { AutomaticMappingPlan } from '../shared/types/automatic-mapping';
import type {
  FrozenMappingReceipt,
  GovernedMappingSnapshotEntry,
  LegacyUnscopedMappingSnapshot,
  MappingBackfillResult,
  MappingExceptionConflictKind,
  MappingExceptionType,
  MappingRevisionGovernanceView,
  MappingRevisionHistoryItem,
  MappingRevisionSnapshotView,
  MappingRevisionImpactScope,
  MappingScope,
  SourceMappingRevisionGovernanceSink,
  SourceMappingRevisionPublishedEvent,
} from '../shared/types/mapping-revision';

const REQUIRED_TABLES = [
  'source_profiles',
  'source_profile_mapping_revisions',
  'source_profile_mappings',
  'source_mapping_revision_governance',
  'historian_import_batches',
  'historian_import_mapping_receipts',
  'historian_mapping_backfill_operations',
  'historian_mapping_exceptions',
  'historian_unmapped_rows',
  'historian_samples',
  'field_dictionary',
  'cp_graph_nodes',
  'cp_graph_node_metrics',
] as const;
const MAX_REVISION_MAPPINGS = 5_000;

function hasColumn(database: Database.Database, table: string, column: string): boolean {
  return (database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some(row => row.name === column);
}

export class MappingRevisionRepositoryError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'MappingRevisionRepositoryError';
  }
}

export interface MappingRevisionRow {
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
}

export interface FrozenReceiptRow {
  batch_id: number;
  idempotency_key: string;
  request_sha256: string;
  mapping_scope: MappingScope;
  profile_id: string | null;
  profile_version: number | null;
  mapping_revision: number | null;
  mapping_snapshot_sha256: string | null;
  template_id: string | null;
  template_version: number | null;
  mapping_plan_json: string;
  mapping_plan_sha256: string;
  auto_apply_count: number;
  needs_confirmation_count: number;
  blocked_count: number;
  rule_approved_by_user_id: number | null;
  rule_approved_by_name: string | null;
  /** v61：可空。无登录态的服务层直连导入记 null；operator_name 仍为 NOT NULL。 */
  operator_user_id: number | null;
  operator_name: string;
  frozen_at: string;
}

export interface UnmappedHistorianRow {
  id: number;
  batch_id: number;
  tag_name: string;
  sampled_at: string;
  value: number;
}

export interface HistorianSampleRow {
  id: number;
  batch_id: number;
  field_code: string;
  sampled_at: string;
  value: number;
}

export interface TargetFieldState {
  field_code: string;
  process_code: string | null;
  unit: string | null;
  bound_to_process: number;
}

export interface MappingExceptionInsert {
  exception_id: string;
  operation_id: string;
  import_batch_id: number;
  unmapped_row_id: number;
  exception_type: MappingExceptionType;
  conflict_kind: MappingExceptionConflictKind;
  raw_tag: string;
  raw_tag_normalized: string;
  field_code: string | null;
  sampled_at: string;
  candidate_value: number;
  existing_sample_id: number | null;
  existing_value: number | null;
  source_unit: string | null;
  target_unit: string | null;
  evidence: Record<string, unknown>;
  evidence_sha256: string;
  created_by_user_id: number;
  created_by_name: string;
  created_at: string;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stableValue(item)]),
    );
  }
  return value;
}

export function stableMappingJson(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

export function mappingSha256(value: unknown): string {
  return crypto.createHash('sha256').update(stableMappingJson(value), 'utf8').digest('hex');
}

export function normalizeMappingRawTag(value: string): string {
  return value.normalize('NFKC').trim().toUpperCase();
}

export function normalizeMappingUnit(value: string | null | undefined): string {
  if (!value) return '';
  return value.trim().toLowerCase()
    .replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '')
    .replace(/²/g, '2').replace(/³/g, '3');
}

function mappingSignature(mapping: GovernedMappingSnapshotEntry, withPolicy: boolean): string {
  const signature: Record<string, unknown> = {
    field_code: mapping.field_code,
    scale_factor: mapping.scale_factor,
    offset_value: mapping.offset_value,
    source_unit: mapping.source_unit,
    target_unit: mapping.target_unit,
  };
  // 旧 v61 快照没有 I3 策略字段时保持旧 hash；新 revision 一旦携带策略字段，
  // 则把它们纳入影响范围和快照签名，避免只改来源优先级却不触发失效传播。
  if (withPolicy) {
    signature.authority_rank = mapping.authority_rank ?? 1000;
    signature.substitution_order = mapping.substitution_order ?? 0;
  }
  return stableMappingJson(signature);
}

/**
 * V6.7 K12：**成对**判断要不要把 I3 策略字段纳入签名。
 *
 * 原实现按**单侧**是否携带策略字段决定签名形状，于是同一条映射在两条路径上会得到
 * 不同的签名：
 *   · 影响预览（`mapping-revision-service.previewRevisionImpact`）的归一化**不带**
 *     `authority_rank` / `substitution_order` ⇒ 5 字段签名；
 *   · 实际发布（`source-profile-service.publishMappingRevision`）的归一化**带**它们 ⇒ 7 字段；
 *   · 而库里读出的 `before` 带这两列 ⇒ 7 字段。
 * 结果：一条相对当前版本**完全没变**的映射，预览侧判"变了"、发布侧判"没变"，
 * 两边算出的 `changed_raw_tags` 不同 ⇒ `impact_scope_sha256` 不同 ⇒
 * 发布被自己的预览拒掉，提示「影响预览已变化，请刷新影响范围后重新审批」——
 * 而刷新多少次都没用，因为分歧不在数据、在算法。
 *
 * 首客验收实测：20 条待发布映射里有 2 条（`CI-3001`/`CI-3002`，其字段在字典里单位为空、
 * 前后都是 null）恰好没变，发布就永远失败。此前一直没暴露，是因为首次发布时 `prior` 为空，
 * 两侧都判"全部新增"、恰好一致；只有"以当前版本为基础增量编辑"才会出现未变化行。
 *
 * 修法不是让两个调用方各自记得对齐——那迟早再分家——而是让**比较函数自己**决定口径：
 * 任一侧携带策略字段就两侧都纳入（缺的一侧按发布时实际写入的默认值 1000/0 计），
 * 两侧都不带才退回旧的 5 字段形状（老快照对老快照，hash 不变）。
 */
function mappingPairChanged(
  before: GovernedMappingSnapshotEntry,
  after: GovernedMappingSnapshotEntry,
): boolean {
  const withPolicy = before.authority_rank !== undefined || before.substitution_order !== undefined
    || after.authority_rank !== undefined || after.substitution_order !== undefined;
  return mappingSignature(before, withPolicy) !== mappingSignature(after, withPolicy);
}

function parseJson<T>(value: string, code: string, label: string): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new MappingRevisionRepositoryError(code, `${label} JSON 已损坏`);
  }
}

export class MappingRevisionRepository implements SourceMappingRevisionGovernanceSink {
  constructor(private readonly database: Database.Database) {
    if (!database) {
      throw new MappingRevisionRepositoryError('MAPREV_SCHEMA_NOT_READY', '未提供数据库连接');
    }
  }

  assertSchema(): void {
    const missing = REQUIRED_TABLES.filter(table =>
      !this.database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
    if (missing.length > 0) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_SCHEMA_NOT_READY',
        `v60 映射治理 schema 未就绪：${missing.join(', ')}`,
      );
    }
  }

  transaction<T>(work: () => T): T {
    return this.database.transaction(work)();
  }

  previewImpact(input: {
    profile_id: string;
    profile_version: number;
    expected_mapping_revision: number;
    proposed_mappings: GovernedMappingSnapshotEntry[];
  }): { impact_scope: MappingRevisionImpactScope; impact_scope_sha256: string } {
    this.assertSchema();
    const profile = this.database.prepare(`SELECT current_mapping_revision
      FROM source_profiles WHERE profile_id=? AND version=?`).get(
      input.profile_id,
      input.profile_version,
    ) as { current_mapping_revision: number } | undefined;
    if (!profile) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_PROFILE_NOT_FOUND',
        `来源档案不存在：${input.profile_id}@${input.profile_version}`,
      );
    }
    if (profile.current_mapping_revision !== input.expected_mapping_revision) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_REVISION_CONFLICT',
        `映射 revision 已变更（current=${profile.current_mapping_revision}）`,
      );
    }

    const prior = input.expected_mapping_revision > 0
      ? this.readMappings(input.profile_id, input.profile_version, input.expected_mapping_revision)
      : [];
    const priorByTag = new Map(prior.map(mapping => [mapping.raw_tag_normalized, mapping]));
    const proposedByTag = new Map(input.proposed_mappings.map(mapping => [
      mapping.raw_tag_normalized,
      mapping,
    ]));
    const changedRawTags = [...new Set([...priorByTag.keys(), ...proposedByTag.keys()])]
      .filter(tag => {
        const before = priorByTag.get(tag);
        const after = proposedByTag.get(tag);
        return !before || !after || mappingPairChanged(before, after);
      })
      .sort((a, b) => a.localeCompare(b));
    const changed = new Set(changedRawTags);

    const receiptRows = this.database.prepare(`SELECT batch_id, mapping_plan_json
      FROM historian_import_mapping_receipts
      WHERE profile_id=? AND profile_version=?
      ORDER BY batch_id`).all(input.profile_id, input.profile_version) as Array<{
        batch_id: number;
        mapping_plan_json: string;
      }>;
    const affectedReceiptIds: number[] = [];
    for (const receipt of receiptRows) {
      const plan = parseJson<AutomaticMappingPlan>(
        receipt.mapping_plan_json,
        'MAPREV_RECEIPT_CORRUPT',
        `文件导入回执 #${receipt.batch_id} 的映射计划`,
      );
      if (plan.decisions.some(decision => changed.has(normalizeMappingRawTag(decision.raw_tag)))) {
        affectedReceiptIds.push(receipt.batch_id);
      }
    }
    // V6.9 I3b：与发布同口径——撤销后版本号不复用，新版本号 = max(当前, 已停用的最大号) + 1（已批准的新版本在登记时已插入，不计）
    const maxUsed = (this.database.prepare(`SELECT COALESCE(MAX(mapping_revision),0) AS m FROM source_profile_mapping_revisions
      WHERE profile_id=? AND profile_version=? AND status<>'approved'`).get(input.profile_id, input.profile_version) as { m: number }).m;
    const impactScope: MappingRevisionImpactScope = {
      profile_id: input.profile_id,
      profile_version: input.profile_version,
      base_mapping_revision: input.expected_mapping_revision,
      proposed_mapping_revision: Math.max(input.expected_mapping_revision, maxUsed) + 1,
      changed_raw_tags: changedRawTags,
      affected_receipt_ids: affectedReceiptIds,
      receipt_count_examined: receiptRows.length,
      basis: 'FROZEN_MAPPING_PLANS',
    };
    return {
      impact_scope: impactScope,
      impact_scope_sha256: mappingSha256(impactScope),
    };
  }

  write(event: SourceMappingRevisionPublishedEvent): void {
    this.assertSchema();
    const revision = this.getRevision(
      event.profile_id,
      event.profile_version,
      event.mapping_revision,
    );
    if (!revision || revision.status !== 'approved') {
      throw new MappingRevisionRepositoryError(
        'MAPREV_REVISION_NOT_APPROVED',
        '待登记的映射 revision 不存在或未审批',
      );
    }
    if (revision.snapshot_sha256 !== event.mapping_snapshot_sha256) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_SNAPSHOT_CONFLICT',
        '映射 revision 的快照 hash 与治理事件不一致',
      );
    }
    const preview = this.previewImpact({
      profile_id: event.profile_id,
      profile_version: event.profile_version,
      expected_mapping_revision: event.base_mapping_revision,
      proposed_mappings: event.mappings,
    });
    if (preview.impact_scope_sha256 !== event.governance.expected_impact_scope_sha256) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_IMPACT_STALE',
        '影响预览已变化，请刷新影响范围后重新审批',
      );
    }
    this.database.prepare(`INSERT INTO source_mapping_revision_governance
      (profile_id, profile_version, mapping_revision, base_mapping_revision, governance_origin,
       change_summary, approval_reason, impact_scope_json, impact_scope_sha256,
       approved_by_user_id, approved_by_name, approved_at)
      VALUES (?, ?, ?, ?, 'NATIVE', ?, ?, ?, ?, ?, ?, ?)`).run(
      event.profile_id,
      event.profile_version,
      event.mapping_revision,
      event.base_mapping_revision,
      event.governance.change_summary,
      event.governance.approval_reason,
      stableMappingJson(preview.impact_scope),
      preview.impact_scope_sha256,
      event.actor.userId,
      event.actor.operatorName,
      event.created_at,
    );
  }

  getRevision(profileId: string, profileVersion: number, mappingRevision: number): MappingRevisionRow | null {
    return (this.database.prepare(`SELECT profile_id, profile_version, mapping_revision, status,
      snapshot_sha256, mapping_count, approved_by_user_id, approved_by_name, approved_at, created_at
      FROM source_profile_mapping_revisions
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?`).get(
      profileId,
      profileVersion,
      mappingRevision,
    ) as MappingRevisionRow | undefined) ?? null;
  }

  listRevisionHistory(input: {
    profile_id: string;
    profile_version: number;
    before_mapping_revision?: number;
    limit: number;
  }): MappingRevisionHistoryItem[] {
    this.assertSchema();
    const profile = this.getProfile(input.profile_id, input.profile_version);
    if (!profile) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_PROFILE_NOT_FOUND',
        `来源档案不存在：${input.profile_id}@${input.profile_version}`,
      );
    }
    const boundedLimit = Math.max(1, Math.min(input.limit, 200));
    const rows = (input.before_mapping_revision === undefined
      ? this.database.prepare(`SELECT profile_id, profile_version, mapping_revision, status,
          snapshot_sha256, mapping_count, approved_by_user_id, approved_by_name, approved_at, created_at
        FROM source_profile_mapping_revisions
        WHERE profile_id=? AND profile_version=?
        ORDER BY mapping_revision DESC
        LIMIT ?`).all(input.profile_id, input.profile_version, boundedLimit)
      : this.database.prepare(`SELECT profile_id, profile_version, mapping_revision, status,
          snapshot_sha256, mapping_count, approved_by_user_id, approved_by_name, approved_at, created_at
        FROM source_profile_mapping_revisions
        WHERE profile_id=? AND profile_version=? AND mapping_revision<?
        ORDER BY mapping_revision DESC
        LIMIT ?`).all(
        input.profile_id,
        input.profile_version,
        input.before_mapping_revision,
        boundedLimit,
      )) as MappingRevisionRow[];
    return rows.map(row => ({
      ...row,
      is_current: row.mapping_revision === profile.current_mapping_revision,
      governance: this.getGovernance(row.profile_id, row.profile_version, row.mapping_revision),
    }));
  }

  readRevisionSnapshot(
    profileId: string,
    profileVersion: number,
    mappingRevision: number,
  ): MappingRevisionSnapshotView | null {
    this.assertSchema();
    const profile = this.getProfile(profileId, profileVersion);
    if (!profile) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_PROFILE_NOT_FOUND',
        `来源档案不存在：${profileId}@${profileVersion}`,
      );
    }
    const revision = this.getRevision(profileId, profileVersion, mappingRevision);
    if (!revision) return null;
    if (revision.mapping_count > MAX_REVISION_MAPPINGS) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_MAPPING_LIMIT_EXCEEDED',
        `映射 revision 超过 ${MAX_REVISION_MAPPINGS} 条读取上限`,
      );
    }
    const actualCount = (this.database.prepare(`SELECT COUNT(*) AS count
      FROM source_profile_mappings
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?`).get(
      profileId,
      profileVersion,
      mappingRevision,
    ) as { count: number }).count;
    if (actualCount !== revision.mapping_count) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_SNAPSHOT_CORRUPT',
        `映射 revision ${mappingRevision} 的映射数量与快照元数据不一致`,
      );
    }
    if (actualCount > MAX_REVISION_MAPPINGS) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_MAPPING_LIMIT_EXCEEDED',
        `映射 revision 超过 ${MAX_REVISION_MAPPINGS} 条读取上限`,
      );
    }
    const mappings = this.readMappings(profileId, profileVersion, mappingRevision);
    const actualHash = mappingSha256({
      profile_id: profileId,
      profile_version: profileVersion,
      process_code: profile.process_code,
      mappings,
    });
    if (actualHash !== revision.snapshot_sha256) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_SNAPSHOT_CORRUPT',
        `映射 revision ${mappingRevision} 的快照 hash 校验失败`,
      );
    }
    return {
      ...revision,
      process_code: profile.process_code,
      is_current: mappingRevision === profile.current_mapping_revision,
      governance: this.getGovernance(profileId, profileVersion, mappingRevision),
      mappings: mappings.map(({ raw_tag_normalized: _normalized, ...mapping }) => mapping),
    };
  }

  getGovernance(
    profileId: string,
    profileVersion: number,
    mappingRevision: number,
  ): MappingRevisionGovernanceView | null {
    const row = this.database.prepare(`SELECT profile_id, profile_version, mapping_revision,
      base_mapping_revision, governance_origin, change_summary, approval_reason,
      impact_scope_json, impact_scope_sha256, approved_by_user_id, approved_by_name, approved_at
      FROM source_mapping_revision_governance
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?`).get(
      profileId,
      profileVersion,
      mappingRevision,
    ) as {
      profile_id: string;
      profile_version: number;
      mapping_revision: number;
      base_mapping_revision: number;
      governance_origin: 'NATIVE' | 'LEGACY_V59';
      change_summary: string;
      approval_reason: string | null;
      impact_scope_json: string;
      impact_scope_sha256: string;
      approved_by_user_id: number;
      approved_by_name: string;
      approved_at: string;
    } | undefined;
    if (!row) return null;
    const impact = parseJson<MappingRevisionImpactScope>(
      row.impact_scope_json,
      'MAPREV_GOVERNANCE_CORRUPT',
      '映射 revision 影响范围',
    );
    if (mappingSha256(impact) !== row.impact_scope_sha256) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_GOVERNANCE_CORRUPT',
        '映射 revision 影响范围 hash 校验失败',
      );
    }
    const { impact_scope_json: _impactJson, ...rest } = row;
    return { ...rest, impact_scope: impact };
  }

  readMappings(
    profileId: string,
    profileVersion: number,
    mappingRevision: number,
  ): GovernedMappingSnapshotEntry[] {
    const hasMeasurementPolicy = hasColumn(this.database, 'source_profile_mappings', 'authority_rank')
      && hasColumn(this.database, 'source_profile_mappings', 'substitution_order');
    return this.database.prepare(hasMeasurementPolicy ? `SELECT raw_tag, raw_tag_normalized, field_code, scale_factor,
      offset_value, source_unit, target_unit, legacy_mapping_id, authority_rank, substitution_order
      FROM source_profile_mappings
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?
      ORDER BY raw_tag_normalized` : `SELECT raw_tag, raw_tag_normalized, field_code, scale_factor,
      offset_value, source_unit, target_unit, legacy_mapping_id
      FROM source_profile_mappings
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?
      ORDER BY raw_tag_normalized`).all(
      profileId,
      profileVersion,
      mappingRevision,
    ) as GovernedMappingSnapshotEntry[];
  }

  getImportBatch(batchId: number): { batch_id: number; process_code: string | null } | null {
    return (this.database.prepare(`SELECT batch_id, process_code
      FROM historian_import_batches WHERE batch_id=?`).get(batchId) as {
      batch_id: number;
      process_code: string | null;
    } | undefined) ?? null;
  }

  getProfile(profileId: string, profileVersion: number): {
    profile_id: string;
    version: number;
    process_code: string;
    status: 'draft' | 'approved' | 'disabled';
    current_mapping_revision: number;
  } | null {
    return (this.database.prepare(`SELECT profile_id, version, process_code, status,
      current_mapping_revision FROM source_profiles WHERE profile_id=? AND version=?`).get(
      profileId,
      profileVersion,
    ) as {
      profile_id: string;
      version: number;
      process_code: string;
      status: 'draft' | 'approved' | 'disabled';
      current_mapping_revision: number;
    } | undefined) ?? null;
  }

  findFrozenReceiptByIdempotency(idempotencyKey: string): FrozenReceiptRow | null {
    return (this.database.prepare(`SELECT * FROM historian_import_mapping_receipts
      WHERE idempotency_key=?`).get(idempotencyKey) as FrozenReceiptRow | undefined) ?? null;
  }

  getFrozenReceipt(batchId: number): FrozenReceiptRow | null {
    return (this.database.prepare(`SELECT * FROM historian_import_mapping_receipts
      WHERE batch_id=?`).get(batchId) as FrozenReceiptRow | undefined) ?? null;
  }

  getFrozenReceipts(batchIds: number[]): FrozenReceiptRow[] {
    if (batchIds.length === 0) return [];
    const placeholders = batchIds.map(() => '?').join(',');
    return this.database.prepare(`SELECT * FROM historian_import_mapping_receipts
      WHERE batch_id IN (${placeholders}) ORDER BY batch_id`).all(...batchIds) as FrozenReceiptRow[];
  }

  insertFrozenReceipt(input: Omit<FrozenReceiptRow, 'frozen_at'> & { frozen_at: string }): void {
    this.database.prepare(`INSERT INTO historian_import_mapping_receipts
      (batch_id, idempotency_key, request_sha256, mapping_scope, profile_id, profile_version, mapping_revision,
       mapping_snapshot_sha256, template_id, template_version, mapping_plan_json, mapping_plan_sha256,
       auto_apply_count, needs_confirmation_count, blocked_count, rule_approved_by_user_id,
       rule_approved_by_name, operator_user_id, operator_name, frozen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      input.batch_id,
      input.idempotency_key,
      input.request_sha256,
      input.mapping_scope,
      input.profile_id,
      input.profile_version,
      input.mapping_revision,
      input.mapping_snapshot_sha256,
      input.template_id,
      input.template_version,
      input.mapping_plan_json,
      input.mapping_plan_sha256,
      input.auto_apply_count,
      input.needs_confirmation_count,
      input.blocked_count,
      input.rule_approved_by_user_id,
      input.rule_approved_by_name,
      input.operator_user_id,
      input.operator_name,
      input.frozen_at,
    );
  }

  /** v60：按作用域枚举检索冻结回执（走 idx_hist_mapping_receipts_scope）。
   *  存在的意义：LEGACY_UNSCOPED 回执没有 profile 三元组可供影响预览按 profile 定位，
   *  必须留一条不依赖 profile 的检索路径，否则"无作用域"事实虽落库仍等于不可见。 */
  listFrozenReceiptsByScope(scope: MappingScope, limit = 200): FrozenReceiptRow[] {
    this.assertSchema();
    return this.database.prepare(`SELECT * FROM historian_import_mapping_receipts
      WHERE mapping_scope=? ORDER BY frozen_at DESC LIMIT ?`).all(scope, Math.max(1, Math.min(limit, 2000))) as FrozenReceiptRow[];
  }

  frozenReceiptView(row: FrozenReceiptRow, idempotent: boolean): FrozenMappingReceipt {
    const plan = row.mapping_scope === 'LEGACY_UNSCOPED'
      ? parseJson<LegacyUnscopedMappingSnapshot>(
        row.mapping_plan_json,
        'MAPREV_RECEIPT_CORRUPT',
        `文件导入回执 #${row.batch_id} 的无作用域映射快照`,
      )
      : parseJson<AutomaticMappingPlan>(
        row.mapping_plan_json,
        'MAPREV_RECEIPT_CORRUPT',
        `文件导入回执 #${row.batch_id} 的映射计划`,
      );
    if (mappingSha256(plan) !== row.mapping_plan_sha256) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_RECEIPT_CORRUPT',
        `文件导入回执 #${row.batch_id} 的映射计划 hash 校验失败`,
      );
    }
    return {
      batch_id: row.batch_id,
      mapping_scope: row.mapping_scope,
      profile_id: row.profile_id,
      profile_version: row.profile_version,
      mapping_revision: row.mapping_revision,
      mapping_snapshot_sha256: row.mapping_snapshot_sha256,
      template_id: row.template_id,
      template_version: row.template_version,
      mapping_plan: plan,
      mapping_plan_sha256: row.mapping_plan_sha256,
      auto_apply_count: row.auto_apply_count,
      needs_confirmation_count: row.needs_confirmation_count,
      blocked_count: row.blocked_count,
      rule_approved_by_user_id: row.rule_approved_by_user_id,
      rule_approved_by_name: row.rule_approved_by_name,
      operator_user_id: row.operator_user_id,
      operator_name: row.operator_name,
      frozen_at: row.frozen_at,
      idempotent,
    };
  }

  findBackfillByIdempotency(idempotencyKey: string): {
    request_sha256: string;
    actor_user_id: number;
    result_json: string;
  } | null {
    return (this.database.prepare(`SELECT request_sha256, actor_user_id, result_json
      FROM historian_mapping_backfill_operations WHERE idempotency_key=?`).get(idempotencyKey) as {
      request_sha256: string;
      actor_user_id: number;
      result_json: string;
    } | undefined) ?? null;
  }

  insertBackfillOperation(input: {
    operation_id: string;
    idempotency_key: string;
    request_sha256: string;
    profile_id: string;
    profile_version: number;
    mapping_revision: number;
    mapping_snapshot_sha256: string;
    selected_receipt_ids: number[];
    selected_receipts_sha256: string;
    actor_user_id: number;
    actor_name: string;
    result: MappingBackfillResult;
    result_sha256: string;
    completed_at: string;
  }): void {
    this.database.prepare(`INSERT INTO historian_mapping_backfill_operations
      (operation_id, idempotency_key, request_sha256, profile_id, profile_version, mapping_revision,
       mapping_snapshot_sha256, selected_receipt_ids_json, selected_receipts_sha256,
       actor_user_id, actor_name, result_json, result_sha256, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      input.operation_id,
      input.idempotency_key,
      input.request_sha256,
      input.profile_id,
      input.profile_version,
      input.mapping_revision,
      input.mapping_snapshot_sha256,
      stableMappingJson(input.selected_receipt_ids),
      input.selected_receipts_sha256,
      input.actor_user_id,
      input.actor_name,
      stableMappingJson(input.result),
      input.result_sha256,
      input.completed_at,
    );
  }

  parseBackfillResult(value: string): MappingBackfillResult {
    return parseJson<MappingBackfillResult>(
      value,
      'MAPREV_BACKFILL_CORRUPT',
      '映射回灌幂等回执',
    );
  }

  readUnmappedRows(batchIds: number[]): UnmappedHistorianRow[] {
    if (batchIds.length === 0) return [];
    const placeholders = batchIds.map(() => '?').join(',');
    return this.database.prepare(`SELECT id, batch_id, tag_name, sampled_at, value
      FROM historian_unmapped_rows
      WHERE batch_id IN (${placeholders})
      ORDER BY batch_id, id`).all(...batchIds) as UnmappedHistorianRow[];
  }

  findSample(fieldCode: string, sampledAt: string): HistorianSampleRow | null {
    return (this.database.prepare(`SELECT id, batch_id, field_code, sampled_at, value
      FROM historian_samples WHERE field_code=? AND sampled_at=?`).get(
      fieldCode,
      sampledAt,
    ) as HistorianSampleRow | undefined) ?? null;
  }

  readTargetField(fieldCode: string, processCode: string): TargetFieldState | null {
    return (this.database.prepare(`SELECT f.field_code, f.process_code, f.unit,
      EXISTS(
        SELECT 1 FROM cp_graph_node_metrics nm
        JOIN cp_graph_nodes n ON n.node_id=nm.node_id
        WHERE nm.field_code=f.field_code AND n.process_code=?
      ) AS bound_to_process
      FROM field_dictionary f WHERE f.field_code=?`).get(
      processCode,
      fieldCode,
    ) as TargetFieldState | undefined) ?? null;
  }

  insertSample(input: {
    batch_id: number;
    field_code: string;
    sampled_at: string;
    value: number;
  }): number {
    // V6.8 H1：映射回填仍属于原始导入批次，沿用回执的来源而不是列默认值。
    const result = this.database.prepare(`INSERT INTO historian_samples
      (batch_id, field_code, sampled_at, value, data_origin)
      VALUES (?, ?, ?, ?, COALESCE((SELECT data_origin FROM historian_import_batches WHERE batch_id=?), 'LEGACY_EXISTING'))`).run(
      input.batch_id,
      input.field_code,
      input.sampled_at,
      input.value,
      input.batch_id,
    );
    return Number(result.lastInsertRowid);
  }

  deleteUnmappedRow(rowId: number): void {
    const result = this.database.prepare('DELETE FROM historian_unmapped_rows WHERE id=?').run(rowId);
    if (result.changes !== 1) {
      throw new MappingRevisionRepositoryError(
        'MAPREV_UNMAPPED_ROW_CONFLICT',
        `未映射暂存行 ${rowId} 已被并发处理`,
      );
    }
  }

  insertException(input: MappingExceptionInsert): void {
    const hasWorkflowSchema = Boolean(this.database.prepare(
      "SELECT 1 FROM pragma_table_info('historian_mapping_exceptions') WHERE name='fingerprint_sha256'",
    ).get());
    if (hasWorkflowSchema) {
      const operation = this.database.prepare(`SELECT profile_id,profile_version
        FROM historian_mapping_backfill_operations WHERE operation_id=?`).get(input.operation_id) as {
        profile_id: string;
        profile_version: number;
      } | undefined;
      const profile = operation
        ? this.getProfile(operation.profile_id, operation.profile_version)
        : null;
      const evidenceJson = stableMappingJson(input.evidence);
      const candidates = Array.isArray(input.evidence.candidates) ? input.evidence.candidates : [];
      const fingerprint = mappingSha256({
        source_kind: 'BACKFILL',
        operation_id: input.operation_id,
        unmapped_row_id: input.unmapped_row_id,
        exception_type: input.exception_type,
        conflict_kind: input.conflict_kind,
      });
      this.database.prepare(`INSERT INTO historian_mapping_exceptions
        (exception_id,fingerprint_sha256,operation_id,import_batch_id,unmapped_row_id,source_kind,
         profile_id,profile_version,process_code,exception_type,conflict_kind,raw_tag,
         raw_tag_normalized,field_code,sampled_at,candidate_value,existing_sample_id,existing_value,
         source_unit,target_unit,candidates_json,proposed_rule_json,evidence_json,evidence_sha256,
         status,assigned_to_user_id,assigned_to_name,resolution_note,published_mapping_revision,
         row_revision,created_by_user_id,created_by_name,created_at,updated_at,resolved_at)
        VALUES (?,?,?,?,?,'BACKFILL',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,?,
          'OPEN',NULL,NULL,NULL,NULL,1,?,?,?,?,NULL)`).run(
        input.exception_id,
        fingerprint,
        input.operation_id,
        input.import_batch_id,
        input.unmapped_row_id,
        operation?.profile_id ?? null,
        operation?.profile_version ?? null,
        profile?.process_code ?? null,
        input.exception_type,
        input.conflict_kind,
        input.raw_tag,
        input.raw_tag_normalized,
        input.field_code,
        input.sampled_at,
        input.candidate_value,
        input.existing_sample_id,
        input.existing_value,
        input.source_unit,
        input.target_unit,
        stableMappingJson(candidates),
        evidenceJson,
        input.evidence_sha256,
        input.created_by_user_id,
        input.created_by_name,
        input.created_at,
        input.created_at,
      );
      return;
    }
    this.database.prepare(`INSERT INTO historian_mapping_exceptions
      (exception_id, operation_id, import_batch_id, unmapped_row_id, exception_type, conflict_kind,
       raw_tag, raw_tag_normalized, field_code, sampled_at, candidate_value, existing_sample_id,
       existing_value, source_unit, target_unit, evidence_json, evidence_sha256, status,
       created_by_user_id, created_by_name, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?)`).run(
      input.exception_id,
      input.operation_id,
      input.import_batch_id,
      input.unmapped_row_id,
      input.exception_type,
      input.conflict_kind,
      input.raw_tag,
      input.raw_tag_normalized,
      input.field_code,
      input.sampled_at,
      input.candidate_value,
      input.existing_sample_id,
      input.existing_value,
      input.source_unit,
      input.target_unit,
      stableMappingJson(input.evidence),
      input.evidence_sha256,
      input.created_by_user_id,
      input.created_by_name,
      input.created_at,
    );
  }

  countUnmappedRows(batchIds: number[]): number {
    if (batchIds.length === 0) return 0;
    const placeholders = batchIds.map(() => '?').join(',');
    return Number((this.database.prepare(`SELECT COUNT(*) AS n FROM historian_unmapped_rows
      WHERE batch_id IN (${placeholders})`).get(...batchIds) as { n: number }).n);
  }
}
