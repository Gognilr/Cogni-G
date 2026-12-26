import { copyColumnMappingChoices } from './column-mapping-choices';
import { enqueueRebindJob, type RebindReason } from './historian-rebind-service';
import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type {
  MappingRevisionGovernanceInput,
  SourceMappingRevisionGovernanceSink,
} from '../shared/types/mapping-revision';

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/;
const SHA256 = /^[0-9a-f]{64}$/i;
const MAX_MAPPINGS_PER_REVISION = 5_000;

function hasColumn(database: Database.Database, table: string, column: string): boolean {
  return (database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some(row => row.name === column);
}

const NullableIdentifier = z.string().trim().min(1).max(128).regex(IDENTIFIER).nullable().optional();
const ActorSchema = z.object({
  userId: z.number().int().positive(),
  operatorName: z.string().trim().min(1).max(128),
}).strict();

export const SourceProfileDefinitionSchema = z.object({
  source_system_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  source_system_name: z.string().trim().min(1).max(256),
  plant_code: NullableIdentifier,
  unit_code: NullableIdentifier,
  process_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  equipment_report_id: z.string().trim().min(1).max(256).nullable().optional(),
  file_name_regex: z.string().trim().min(1).max(256),
  sheet_name: z.string().trim().min(1).max(128).nullable().optional(),
  adapter_kind: z.enum(['csv', 'excel', 'json', 'lims']),
  layout: z.enum(['wide', 'long', 'table']),
  header_row: z.number().int().min(1).max(10_000),
  unit_row: z.number().int().min(1).max(10_000).nullable().optional(),
  header_fingerprint_sha256: z.string().trim().regex(SHA256).toLowerCase().nullable().optional(),
  default_timezone: z.string().trim().min(1).max(64),
  quality_code_convention: z.record(z.string(), z.string().max(128)).default({}),
  unit_convention: z.record(z.string(), z.string().max(128)).default({}),
  applicable_scope: z.string().trim().max(1_000).nullable().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.unit_row !== null && value.unit_row !== undefined && value.unit_row === value.header_row) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['unit_row'],
      message: 'unit_row 不能与 header_row 相同',
    });
  }
  if (!isSafeFileNameRegex(value.file_name_regex)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['file_name_regex'],
      message: '文件名规则不是受控安全正则',
    });
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value.default_timezone }).format();
  } catch {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['default_timezone'],
      message: 'default_timezone 必须是有效 IANA 时区',
    });
  }
});

export const SaveSourceProfileDraftSchema = z.object({
  idempotency_key: z.string().trim().regex(IDEMPOTENCY_KEY),
  profile_id: z.guid().optional(),
  version: z.number().int().positive().optional(),
  base_version: z.number().int().positive().optional(),
  expected_revision: z.number().int().positive().optional(),
  profile: SourceProfileDefinitionSchema,
}).strict().superRefine((value, ctx) => {
  const creating = value.profile_id === undefined;
  const updating = value.profile_id !== undefined && value.version !== undefined;
  const revising = value.profile_id !== undefined && value.base_version !== undefined;
  if ([creating, updating, revising].filter(Boolean).length !== 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '必须且只能选择新建、更新 draft 或基于已审批版本新建版本',
    });
  }
  if (creating && (value.expected_revision !== undefined || value.version !== undefined || value.base_version !== undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '新建档案不能携带版本或 revision' });
  }
  if ((updating || revising) && value.expected_revision === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['expected_revision'], message: '修改必须携带 expected_revision' });
  }
  if (value.version !== undefined && value.base_version !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'version 与 base_version 不能同时提供' });
  }
});

export const SourceProfileRefSchema = z.object({
  idempotency_key: z.string().trim().regex(IDEMPOTENCY_KEY),
  profile_id: z.guid(),
  version: z.number().int().positive(),
  expected_revision: z.number().int().positive(),
}).strict();

/**
 * V6.7 B2：首次认领表头强指纹。
 *
 * 背景（首客验收 D3f 实测）：`source_profiles.header_fingerprint_sha256` 是**匹配前置**，
 * 但「登记新来源」向导没有任何字段能填它 ⇒ 永远为 NULL ⇒
 * `matchSourceProfile()` 恒定落到 `FINGERPRINT_REQUIRED`，新客户永远导不进第一份数据。
 *
 * 为什么不走「派生新版本 → 改字段 → 发布」的正规改档路径：
 * `publish()` 会把旧版本置 disabled，而 `source_profile_mappings` 按
 * (profile_id, profile_version, mapping_revision) 建行、新版本 `current_mapping_revision=0`
 * ⇒ **已发布的映射会整批失效**。用改档路径补一个"观测到的事实"，代价是丢掉全部映射。
 *
 * 因此把它定义成一个**收窄到不能再窄**的独立操作：
 *   · 只能在 `header_fingerprint_sha256 IS NULL` 时写入（NULL→具体值只会让匹配**更严**，
 *     不可能让原本不匹配的文件命中；改写已有值才是真正的政策变更，仍须走改档路径）；
 *   · 重复用同一指纹调用直接返回成功（天然幂等），换指纹则报错；
 *   · 指纹不接受渲染进程传入，由主进程用本次真实解析的表头算出（见 ipc/historian.ts）。
 */
export const BindSourceProfileHeaderFingerprintSchema = z.object({
  profile_id: z.guid(),
  version: z.number().int().positive(),
  header_fingerprint_sha256: z.string().trim().regex(SHA256).toLowerCase(),
}).strict();

export const SourceProfileListSchema = z.object({
  process_code: z.string().trim().min(1).max(128).regex(IDENTIFIER).optional(),
  status: z.enum(['draft', 'approved', 'disabled']).optional(),
  source_system_code: z.string().trim().min(1).max(128).regex(IDENTIFIER).optional(),
}).strict().optional();

export const SourceProfileMatchSchema = z.object({
  file_name: z.string().trim().min(1).max(512),
  process_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  adapter_kind: z.enum(['csv', 'excel', 'json', 'lims']),
  layout: z.enum(['wide', 'long', 'table']),
  sheet_name: z.string().trim().min(1).max(128).nullable().optional(),
  header_row: z.number().int().min(1).max(10_000).optional(),
  header_fingerprint_sha256: z.string().trim().regex(SHA256).toLowerCase().nullable().optional(),
  source_system_code: z.string().trim().min(1).max(128).regex(IDENTIFIER).optional(),
  plant_code: NullableIdentifier,
  unit_code: NullableIdentifier,
}).strict();

export const SourceMappingEntrySchema = z.object({
  raw_tag: z.string().trim().min(1).max(256),
  field_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  scale_factor: z.number().finite().default(1),
  offset_value: z.number().finite().default(0),
  source_unit: z.string().trim().min(1).max(64).nullable().optional(),
  target_unit: z.string().trim().min(1).max(64).nullable().optional(),
  legacy_mapping_id: z.number().int().positive().nullable().optional(),
  /** I3：来源权威顺序，数值越小越优先。 */
  authority_rank: z.number().int().min(0).max(1_000_000).default(1000),
  /** I3：替代顺序，0 为主来源，正数为已批准替代。 */
  substitution_order: z.number().int().min(0).max(10_000).default(0),
}).strict();

export const MappingRevisionGovernanceSchema = z.object({
  change_summary: z.string().trim().min(1).max(1_000),
  approval_reason: z.string().trim().min(1).max(2_000),
  expected_impact_scope_sha256: z.string().trim().regex(SHA256).toLowerCase(),
}).strict();

export const PublishSourceMappingRevisionSchema = z.object({
  idempotency_key: z.string().trim().regex(IDEMPOTENCY_KEY),
  profile_id: z.guid(),
  profile_version: z.number().int().positive(),
  process_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  expected_mapping_revision: z.number().int().nonnegative(),
  mappings: z.array(SourceMappingEntrySchema).min(1).max(MAX_MAPPINGS_PER_REVISION),
  governance: MappingRevisionGovernanceSchema.optional(),
}).strict();

/**
 * 正式 IPC 发布边界必须携带治理事实。上面的宽松 schema 仅保留给 B6 时代的
 * 服务层直连兼容测试；生产 handler 不允许再走无治理发布路径。
 */
export const GovernedPublishSourceMappingRevisionSchema =
  PublishSourceMappingRevisionSchema.extend({
    governance: MappingRevisionGovernanceSchema,
  }).strict();

export const ResolveExactMappingsSchema = z.object({
  profile_id: z.guid(),
  profile_version: z.number().int().positive(),
  process_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  raw_tags: z.array(z.string().trim().min(1).max(256)).min(1).max(MAX_MAPPINGS_PER_REVISION),
}).strict();

export interface SourceProfileActor {
  userId: number;
  operatorName: string;
}

export interface SourceProfileAuditEvent {
  actionCode:
    | 'SOURCE_PROFILE_DRAFT_SAVED'
    | 'SOURCE_PROFILE_PUBLISHED'
    | 'SOURCE_PROFILE_DISABLED'
    | 'SOURCE_MAPPING_REVISION_PUBLISHED'
    | 'SOURCE_PROFILE_HEADER_FINGERPRINT_BOUND';
  targetType: 'source_profile' | 'source_mapping_revision';
  targetId: string;
  actor: SourceProfileActor;
  detail: Record<string, unknown>;
}

/**
 * 必须同步写入同一个数据库连接。实现抛错时，SourceProfileService 的外层事务会一并回滚，
 * 从而保持“业务写与审计同一提交语义”。权限与 Capability Token 由 IPC 在调用 service 前校验。
 */
export interface SourceProfileAuditSink {
  write(event: SourceProfileAuditEvent): void;
}

export class SourceProfileError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'SourceProfileError';
  }
}

export interface SourceProfileView {
  profile_id: string;
  version: number;
  revision: number;
  source_system_code: string;
  source_system_name: string;
  plant_code: string | null;
  unit_code: string | null;
  process_code: string;
  equipment_report_id: string | null;
  file_name_regex: string;
  sheet_name: string | null;
  adapter_kind: 'csv' | 'excel' | 'json' | 'lims';
  layout: 'wide' | 'long' | 'table';
  header_row: number;
  unit_row: number | null;
  header_fingerprint_sha256: string | null;
  default_timezone: string;
  quality_code_convention: Record<string, string>;
  unit_convention: Record<string, string>;
  applicable_scope: string | null;
  status: 'draft' | 'approved' | 'disabled';
  current_mapping_revision: number;
  /** V6.7 J10：本次「派生新版本」从哪个版本继承了映射（非派生时缺省）。 */
  carried_from_version?: number;
  /** V6.7 J10：本次派生继承过来的映射条数（非派生时缺省）。 */
  carried_mapping_count?: number;
  created_by_user_id: number;
  created_by_name: string;
  approved_by_user_id: number | null;
  approved_by_name: string | null;
  approved_at: string | null;
  disabled_by_user_id: number | null;
  disabled_by_name: string | null;
  disabled_at: string | null;
  first_used_at: string | null;
  last_used_at: string | null;
  hit_count: number;
  last_failure_code: string | null;
  last_failure_message: string | null;
  created_at: string;
  updated_at: string;
}

interface SourceProfileRow extends Omit<SourceProfileView, 'quality_code_convention' | 'unit_convention'> {
  quality_code_json: string;
  unit_convention_json: string;
}

export interface SourceProfileMatchResult {
  outcome: 'MATCHED' | 'NO_MATCH' | 'AMBIGUOUS' | 'NEEDS_CONFIRMATION';
  profile: SourceProfileView | null;
  candidates: SourceProfileView[];
  reason:
    | 'APPROVED_DETERMINISTIC_MATCH'
    | 'NO_APPROVED_PROFILE'
    | 'MULTIPLE_APPROVED_PROFILES'
    | 'STRONG_FINGERPRINT_REQUIRED';
}

export interface SourceMappingView {
  profile_id: string;
  profile_version: number;
  mapping_revision: number;
  process_code: string;
  raw_tag: string;
  raw_tag_normalized: string;
  field_code: string;
  scale_factor: number;
  offset_value: number;
  source_unit: string | null;
  target_unit: string | null;
  legacy_mapping_id: number | null;
  authority_rank?: number;
  substitution_order?: number;
}

export interface PublishedMappingRevision {
  rebind_job_id?: string | null;
  profile_id: string;
  profile_version: number;
  mapping_revision: number;
  snapshot_sha256: string;
  mapping_count: number;
  mappings: SourceMappingView[];
  idempotent: boolean;
}

export interface ExactMappingPlan {
  profile_id: string;
  profile_version: number;
  mapping_revision: number;
  matched: SourceMappingView[];
  unmapped_raw_tags: string[];
}

export interface LegacyMappingAssignmentView {
  legacy_mapping_id: number;
  tag_name: string;
  field_code: string;
  scale_factor: number;
  offset_value: number;
  enabled: boolean;
  assignment_status: 'ASSIGNED' | 'PENDING_ASSIGNMENT';
  assigned_profile_id: string | null;
  assigned_profile_version: number | null;
  assigned_process_code: string | null;
  assigned_mapping_revision: number | null;
}

const REQUIRED_TABLES = [
  'source_profiles',
  'source_profile_operations',
  'source_profile_mapping_revisions',
  'source_profile_mappings',
  'process_defs',
  'field_dictionary',
  'cp_graph_nodes',
  'cp_graph_node_metrics',
  'historian_tag_mappings',
] as const;

function isSafeFileNameRegex(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > 256) return false;
  // 不接收 lookaround、内联 flag、反向引用或嵌套量词，避免管理员配置成为 ReDoS 入口。
  if (/\(\?/.test(pattern) || /\\[1-9]/.test(pattern) || /\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) return false;
  try {
    new RegExp(pattern, 'u');
    return true;
  } catch {
    return false;
  }
}

function issueMessage(error: z.ZodError): string {
  return error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('；');
}

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new SourceProfileError('SOURCE_INPUT_INVALID', issueMessage(parsed.error));
  return parsed.data;
}

function normalizeRawTag(rawTag: string): string {
  return rawTag.normalize('NFKC').trim().toUpperCase();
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

function stableJson(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

function sha256(value: unknown): string {
  return crypto.createHash('sha256').update(stableJson(value), 'utf8').digest('hex');
}

function nowIso(): string {
  return new Date().toISOString();
}

function rowToView(row: SourceProfileRow): SourceProfileView {
  let quality: Record<string, string>;
  let units: Record<string, string>;
  try {
    quality = JSON.parse(row.quality_code_json) as Record<string, string>;
    units = JSON.parse(row.unit_convention_json) as Record<string, string>;
  } catch {
    throw new SourceProfileError('SOURCE_PROFILE_CORRUPT', `来源档案 ${row.profile_id}@${row.version} 的 JSON 配置损坏`);
  }
  const { quality_code_json: _quality, unit_convention_json: _units, ...rest } = row;
  return { ...rest, quality_code_convention: quality, unit_convention: units };
}

function profileSelect(): string {
  return `profile_id, version, revision, source_system_code, source_system_name, plant_code, unit_code,
    process_code, equipment_report_id, file_name_regex, sheet_name, adapter_kind, layout, header_row,
    unit_row, header_fingerprint_sha256, default_timezone, quality_code_json, unit_convention_json,
    applicable_scope, status, current_mapping_revision, created_by_user_id, created_by_name,
    approved_by_user_id, approved_by_name, approved_at, disabled_by_user_id, disabled_by_name,
    disabled_at, first_used_at, last_used_at, hit_count, last_failure_code, last_failure_message,
    created_at, updated_at`;
}

export class SourceProfileService {
  constructor(
    private readonly database: Database.Database,
    private readonly auditSink: SourceProfileAuditSink,
    private readonly mappingRevisionGovernanceSink?: SourceMappingRevisionGovernanceSink,
  ) {
    if (!database) throw new SourceProfileError('SOURCE_SCHEMA_NOT_READY', '未提供数据库连接');
    if (!auditSink || typeof auditSink.write !== 'function') {
      throw new SourceProfileError('SOURCE_AUDIT_REQUIRED', '来源档案写操作必须配置同步审计写入器');
    }
  }

  private assertSchema(): void {
    const missing = REQUIRED_TABLES.filter(
      table => !this.database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table),
    );
    if (missing.length > 0) {
      throw new SourceProfileError('SOURCE_SCHEMA_NOT_READY', `v59 来源档案 schema 未就绪：${missing.join(', ')}`);
    }
  }

  private actor(raw: SourceProfileActor): SourceProfileActor {
    return parseInput(ActorSchema, raw);
  }

  private replayOperation<T>(
    idempotencyKey: string,
    operation: 'SAVE_DRAFT' | 'PUBLISH' | 'DISABLE' | 'PUBLISH_MAPPING',
    requestHash: string,
    actor: SourceProfileActor,
  ): T | undefined {
    const prior = this.database.prepare(`SELECT operation, request_sha256, actor_user_id, result_json
      FROM source_profile_operations WHERE idempotency_key=?`).get(idempotencyKey) as {
        operation: string;
        request_sha256: string;
        actor_user_id: number;
        result_json: string;
      } | undefined;
    if (!prior) return undefined;
    if (prior.actor_user_id !== actor.userId) {
      throw new SourceProfileError('SOURCE_IDEMPOTENCY_ACTOR_CONFLICT', 'idempotency_key 已由其他操作者使用');
    }
    if (prior.operation !== operation || prior.request_sha256 !== requestHash) {
      throw new SourceProfileError('SOURCE_IDEMPOTENCY_CONFLICT', '同一 idempotency_key 已用于不同来源档案请求');
    }
    try {
      return JSON.parse(prior.result_json) as T;
    } catch {
      throw new SourceProfileError('SOURCE_PROFILE_CORRUPT', `幂等回执损坏：${idempotencyKey}`);
    }
  }

  private recordOperation(
    idempotencyKey: string,
    operation: 'SAVE_DRAFT' | 'PUBLISH' | 'DISABLE' | 'PUBLISH_MAPPING',
    requestHash: string,
    actor: SourceProfileActor,
    profileId: string,
    profileVersion: number,
    resultRevision: number,
    result: unknown,
    createdAt: string,
  ): void {
    this.database.prepare(`INSERT INTO source_profile_operations
      (idempotency_key, operation, request_sha256, actor_user_id, profile_id, profile_version,
       result_revision, result_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      idempotencyKey, operation, requestHash, actor.userId, profileId, profileVersion,
      resultRevision, stableJson(result), createdAt,
    );
  }

  private getRow(profileId: string, version: number): SourceProfileRow | null {
    return (this.database.prepare(
      `SELECT ${profileSelect()} FROM source_profiles WHERE profile_id=? AND version=?`,
    ).get(profileId, version) as SourceProfileRow | undefined) ?? null;
  }

  private requireRow(profileId: string, version: number): SourceProfileRow {
    const row = this.getRow(profileId, version);
    if (!row) throw new SourceProfileError('SOURCE_PROFILE_NOT_FOUND', `来源档案不存在：${profileId}@${version}`);
    return row;
  }

  private assertProcess(processCode: string): void {
    if (!this.database.prepare('SELECT 1 FROM process_defs WHERE process_code=?').get(processCode)) {
      throw new SourceProfileError('SOURCE_PROFILE_PROCESS_NOT_FOUND', `工艺不存在：${processCode}`);
    }
  }

  /**
   * 三种模式：
   * 1) 无 profile_id：新建 v1 draft；
   * 2) profile_id + version：以 expected_revision 更新既有 draft；
   * 3) profile_id + base_version：从发布过的版本派生下一个 draft 版本。
   */
  saveDraft(raw: unknown, rawActor: SourceProfileActor): SourceProfileView {
    this.assertSchema();
    const input = parseInput(SaveSourceProfileDraftSchema, raw);
    const actor = this.actor(rawActor);
    const requestHash = sha256({ operation: 'SAVE_DRAFT', input });
    const replay = this.replayOperation<SourceProfileView>(
      input.idempotency_key, 'SAVE_DRAFT', requestHash, actor,
    );
    if (replay) return replay;

    const transaction = this.database.transaction(() => {
      this.assertProcess(input.profile.process_code);
      const now = nowIso();
      let profileId: string;
      let version: number;
      let revision = 1;
      /** V6.7 J10：本次 saveDraft 是「从 approved 派生新版本」时，基线版本号；其余情形为 null。 */
      let derivedFromVersion: number | null = null;

      if (!input.profile_id) {
        profileId = crypto.randomUUID();
        version = 1;
      } else if (input.version !== undefined) {
        profileId = input.profile_id;
        version = input.version;
        const current = this.requireRow(profileId, version);
        if (current.status !== 'draft') {
          throw new SourceProfileError('SOURCE_PROFILE_STATE_INVALID', '只有 draft 来源档案可直接修改');
        }
        if (current.revision !== input.expected_revision) {
          throw new SourceProfileError('SOURCE_PROFILE_REVISION_CONFLICT', `档案 revision 已变更（current=${current.revision}）`);
        }
        revision = current.revision + 1;
      } else {
        profileId = input.profile_id;
        const base = this.requireRow(profileId, input.base_version as number);
        if (base.status !== 'approved' && base.status !== 'disabled') {
          throw new SourceProfileError('SOURCE_PROFILE_STATE_INVALID', '只能从发布过的来源档案派生新版本');
        }
        if (base.revision !== input.expected_revision) {
          throw new SourceProfileError('SOURCE_PROFILE_REVISION_CONFLICT', `基线 revision 已变更（current=${base.revision}）`);
        }
        const draftExists = this.database.prepare(
          "SELECT 1 FROM source_profiles WHERE profile_id=? AND status='draft'",
        ).get(profileId);
        if (draftExists) {
          throw new SourceProfileError('SOURCE_PROFILE_DRAFT_EXISTS', '该来源档案已有未发布 draft');
        }
        const max = this.database.prepare(
          'SELECT COALESCE(MAX(version),0) AS version FROM source_profiles WHERE profile_id=?',
        ).get(profileId) as { version: number };
        version = max.version + 1;
        // V6.7 J10：记住派生基线，插入新版本行之后把它的映射整批继承过来（见下方 carry 调用）。
        derivedFromVersion = input.base_version as number;
      }

      const profile = input.profile;
      const args = [
        profileId, version, revision, profile.source_system_code, profile.source_system_name,
        profile.plant_code ?? null, profile.unit_code ?? null, profile.process_code,
        profile.equipment_report_id ?? null, profile.file_name_regex, profile.sheet_name ?? null,
        profile.adapter_kind, profile.layout, profile.header_row, profile.unit_row ?? null,
        profile.header_fingerprint_sha256 ?? null, profile.default_timezone,
        stableJson(profile.quality_code_convention), stableJson(profile.unit_convention),
        profile.applicable_scope ?? null, actor.userId, actor.operatorName, now, now,
      ];

      if (input.version !== undefined) {
        const result = this.database.prepare(`UPDATE source_profiles SET
          revision=?, source_system_code=?, source_system_name=?, plant_code=?, unit_code=?, process_code=?,
          equipment_report_id=?, file_name_regex=?, sheet_name=?, adapter_kind=?, layout=?, header_row=?,
          unit_row=?, header_fingerprint_sha256=?, default_timezone=?, quality_code_json=?,
          unit_convention_json=?, applicable_scope=?, updated_at=?
          WHERE profile_id=? AND version=? AND status='draft' AND revision=?`).run(
          revision, profile.source_system_code, profile.source_system_name, profile.plant_code ?? null,
          profile.unit_code ?? null, profile.process_code, profile.equipment_report_id ?? null,
          profile.file_name_regex, profile.sheet_name ?? null, profile.adapter_kind, profile.layout,
          profile.header_row, profile.unit_row ?? null, profile.header_fingerprint_sha256 ?? null,
          profile.default_timezone, stableJson(profile.quality_code_convention),
          stableJson(profile.unit_convention), profile.applicable_scope ?? null, now,
          profileId, version, input.expected_revision,
        );
        if (result.changes !== 1) {
          throw new SourceProfileError('SOURCE_PROFILE_REVISION_CONFLICT', '来源档案被并发修改');
        }
      } else {
        this.database.prepare(`INSERT INTO source_profiles (
          profile_id, version, revision, source_system_code, source_system_name, plant_code, unit_code,
          process_code, equipment_report_id, file_name_regex, sheet_name, adapter_kind, layout,
          header_row, unit_row, header_fingerprint_sha256, default_timezone, quality_code_json,
          unit_convention_json, applicable_scope, status, current_mapping_revision,
          created_by_user_id, created_by_name, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'draft', 0, ?,?,?,?)`).run(...args);
      }

      // V6.7 J10：派生新版本必须把基线版本的映射一起带过来。
      const carried = derivedFromVersion === null
        ? null
        : this.carryMappingsToDerivedVersion(profileId, derivedFromVersion, version, now);

      const saved: SourceProfileView = {
        ...rowToView(this.requireRow(profileId, version)),
        // 派生时把继承结果一并返回：界面必须能当场说出「继承了几条」，
        // 否则用户面对的还是「我改了个字段，映射还在吗」这个没人回答的问题。
        ...(carried ? { carried_from_version: derivedFromVersion as number, carried_mapping_count: carried.mapping_count } : {}),
      };
      this.auditSink.write({
        actionCode: 'SOURCE_PROFILE_DRAFT_SAVED',
        targetType: 'source_profile',
        targetId: `${profileId}@${version}`,
        actor,
        detail: {
          profile_id: profileId, version, revision, process_code: profile.process_code,
          // J10：派生时把「继承了几条映射、从哪个版本、落在哪个 revision」记进审计。
          // 不记的话，现场看到"映射还在"也无从判断它是继承来的还是有人重建了一遍。
          derived_from_version: derivedFromVersion,
          carried_mapping_count: carried ? carried.mapping_count : null,
          carried_mapping_revision: carried ? carried.mapping_revision : null,
        },
      });
      this.recordOperation(
        input.idempotency_key, 'SAVE_DRAFT', requestHash, actor,
        profileId, version, revision, saved, now,
      );
      return saved;
    });
    return transaction();
  }

  publish(rawRef: unknown, rawActor: SourceProfileActor): SourceProfileView {
    this.assertSchema();
    const ref = parseInput(SourceProfileRefSchema, rawRef);
    const actor = this.actor(rawActor);
    const requestHash = sha256({ operation: 'PUBLISH', ref });
    const replay = this.replayOperation<SourceProfileView>(
      ref.idempotency_key, 'PUBLISH', requestHash, actor,
    );
    if (replay) return replay;
    const transaction = this.database.transaction(() => {
      const current = this.requireRow(ref.profile_id, ref.version);
      if (current.status !== 'draft') {
        throw new SourceProfileError('SOURCE_PROFILE_STATE_INVALID', '只有 draft 来源档案可发布');
      }
      if (current.revision !== ref.expected_revision) {
        throw new SourceProfileError('SOURCE_PROFILE_REVISION_CONFLICT', `档案 revision 已变更（current=${current.revision}）`);
      }
      this.assertProcess(current.process_code);
      const now = nowIso();
      const prior = this.database.prepare(
        "SELECT version FROM source_profiles WHERE profile_id=? AND status='approved' AND version<>?",
      ).get(ref.profile_id, ref.version) as { version: number } | undefined;
      if (prior) {
        this.database.prepare(`UPDATE source_profiles SET status='disabled', revision=revision+1,
          disabled_by_user_id=?, disabled_by_name=?, disabled_at=?, updated_at=?
          WHERE profile_id=? AND version=? AND status='approved'`).run(
          actor.userId, actor.operatorName, now, now, ref.profile_id, prior.version,
        );
      }
      const result = this.database.prepare(`UPDATE source_profiles SET status='approved', revision=revision+1,
        approved_by_user_id=?, approved_by_name=?, approved_at=?, disabled_by_user_id=NULL,
        disabled_by_name=NULL, disabled_at=NULL, updated_at=?
        WHERE profile_id=? AND version=? AND status='draft' AND revision=?`).run(
        actor.userId, actor.operatorName, now, now, ref.profile_id, ref.version, ref.expected_revision,
      );
      if (result.changes !== 1) {
        throw new SourceProfileError('SOURCE_PROFILE_REVISION_CONFLICT', '来源档案被并发修改');
      }
      const saved = rowToView(this.requireRow(ref.profile_id, ref.version));
      this.auditSink.write({
        actionCode: 'SOURCE_PROFILE_PUBLISHED',
        targetType: 'source_profile',
        targetId: `${ref.profile_id}@${ref.version}`,
        actor,
        detail: { profile_id: ref.profile_id, version: ref.version, revision: saved.revision, superseded_version: prior?.version ?? null },
      });
      this.recordOperation(
        ref.idempotency_key, 'PUBLISH', requestHash, actor,
        ref.profile_id, ref.version, saved.revision, saved, now,
      );
      return saved;
    });
    return transaction();
  }

  disable(rawRef: unknown, rawActor: SourceProfileActor): SourceProfileView {
    this.assertSchema();
    const ref = parseInput(SourceProfileRefSchema, rawRef);
    const actor = this.actor(rawActor);
    const requestHash = sha256({ operation: 'DISABLE', ref });
    const replay = this.replayOperation<SourceProfileView>(
      ref.idempotency_key, 'DISABLE', requestHash, actor,
    );
    if (replay) return replay;
    const transaction = this.database.transaction(() => {
      const current = this.requireRow(ref.profile_id, ref.version);
      if (current.status !== 'approved') {
        throw new SourceProfileError('SOURCE_PROFILE_STATE_INVALID', '只有 approved 来源档案可停用');
      }
      if (current.revision !== ref.expected_revision) {
        throw new SourceProfileError('SOURCE_PROFILE_REVISION_CONFLICT', `档案 revision 已变更（current=${current.revision}）`);
      }
      const now = nowIso();
      const result = this.database.prepare(`UPDATE source_profiles SET status='disabled', revision=revision+1,
        disabled_by_user_id=?, disabled_by_name=?, disabled_at=?, updated_at=?
        WHERE profile_id=? AND version=? AND status='approved' AND revision=?`).run(
        actor.userId, actor.operatorName, now, now, ref.profile_id, ref.version, ref.expected_revision,
      );
      if (result.changes !== 1) {
        throw new SourceProfileError('SOURCE_PROFILE_REVISION_CONFLICT', '来源档案被并发修改');
      }
      const saved = rowToView(this.requireRow(ref.profile_id, ref.version));
      this.auditSink.write({
        actionCode: 'SOURCE_PROFILE_DISABLED',
        targetType: 'source_profile',
        targetId: `${ref.profile_id}@${ref.version}`,
        actor,
        detail: { profile_id: ref.profile_id, version: ref.version, revision: saved.revision },
      });
      this.recordOperation(
        ref.idempotency_key, 'DISABLE', requestHash, actor,
        ref.profile_id, ref.version, saved.revision, saved, now,
      );
      return saved;
    });
    return transaction();
  }

  /**
   * B2：把本次文件的表头强指纹认领到已发布来源档案上（仅首次，NULL → 具体值）。
   * 设计边界与「为什么不走改档路径」见 BindSourceProfileHeaderFingerprintSchema 的注释。
   */
  bindHeaderFingerprint(rawInput: unknown, rawActor: SourceProfileActor): SourceProfileView {
    this.assertSchema();
    const input = parseInput(BindSourceProfileHeaderFingerprintSchema, rawInput);
    const actor = this.actor(rawActor);
    const transaction = this.database.transaction(() => {
      const current = this.requireRow(input.profile_id, input.version);
      if (current.status !== 'approved') {
        throw new SourceProfileError(
          'SOURCE_PROFILE_STATE_INVALID',
          '只有已发布的来源档案能认领表头指纹',
        );
      }
      if (current.header_fingerprint_sha256 !== null) {
        // 天然幂等：同一份表头重复认领直接返回成功，不制造"第二次点就报错"的假故障。
        if (current.header_fingerprint_sha256.toLowerCase() === input.header_fingerprint_sha256) {
          return rowToView(current);
        }
        throw new SourceProfileError(
          'SOURCE_PROFILE_FINGERPRINT_ALREADY_BOUND',
          '该来源档案已认领过另一份表头。更换表头属于改档，请派生新版本后重新发布。',
        );
      }
      const now = nowIso();
      const result = this.database.prepare(`UPDATE source_profiles
        SET header_fingerprint_sha256=?, revision=revision+1, updated_at=?
        WHERE profile_id=? AND version=? AND status='approved'
          AND header_fingerprint_sha256 IS NULL AND revision=?`).run(
        input.header_fingerprint_sha256, now, input.profile_id, input.version, current.revision,
      );
      if (result.changes !== 1) {
        throw new SourceProfileError('SOURCE_PROFILE_REVISION_CONFLICT', '来源档案被并发修改');
      }
      const saved = rowToView(this.requireRow(input.profile_id, input.version));
      this.auditSink.write({
        actionCode: 'SOURCE_PROFILE_HEADER_FINGERPRINT_BOUND',
        targetType: 'source_profile',
        targetId: `${input.profile_id}@${input.version}`,
        actor,
        detail: {
          profile_id: input.profile_id,
          version: input.version,
          revision: saved.revision,
          header_fingerprint_sha256: input.header_fingerprint_sha256,
        },
      });
      return saved;
    });
    return transaction();
  }

  list(rawFilter?: unknown): SourceProfileView[] {
    this.assertSchema();
    const filter = parseInput(SourceProfileListSchema, rawFilter);
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter?.process_code) { where.push('process_code=?'); params.push(filter.process_code); }
    if (filter?.status) { where.push('status=?'); params.push(filter.status); }
    if (filter?.source_system_code) { where.push('source_system_code=?'); params.push(filter.source_system_code); }
    const sql = `SELECT ${profileSelect()} FROM source_profiles
      ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY source_system_code, profile_id, version DESC`;
    return (this.database.prepare(sql).all(...params) as SourceProfileRow[]).map(rowToView);
  }

  matchPreview(raw: unknown): SourceProfileMatchResult {
    this.assertSchema();
    const input = parseInput(SourceProfileMatchSchema, raw);
    const rows = this.database.prepare(`SELECT ${profileSelect()} FROM source_profiles
      WHERE status='approved' AND process_code=? AND adapter_kind=? AND layout=?
      ORDER BY profile_id, version DESC`).all(input.process_code, input.adapter_kind, input.layout) as SourceProfileRow[];
    const candidates = rows.filter(row => {
      if (!isSafeFileNameRegex(row.file_name_regex)) {
        throw new SourceProfileError(
          'SOURCE_PROFILE_CORRUPT',
          `来源档案 ${row.profile_id}@${row.version} 含不安全文件名规则`,
        );
      }
      if (!new RegExp(row.file_name_regex, 'u').test(input.file_name)) return false;
      if (row.sheet_name !== null && row.sheet_name !== (input.sheet_name ?? null)) return false;
      if (input.header_row !== undefined && row.header_row !== input.header_row) return false;
      if (row.header_fingerprint_sha256 !== null
        && row.header_fingerprint_sha256 !== (input.header_fingerprint_sha256 ?? null)) return false;
      if (input.source_system_code && row.source_system_code !== input.source_system_code) return false;
      if (input.plant_code !== undefined && row.plant_code !== (input.plant_code ?? null)) return false;
      if (input.unit_code !== undefined && row.unit_code !== (input.unit_code ?? null)) return false;
      return true;
    }).map(rowToView);

    if (candidates.length === 0) {
      return { outcome: 'NO_MATCH', profile: null, candidates: [], reason: 'NO_APPROVED_PROFILE' };
    }
    if (candidates.length > 1) {
      return { outcome: 'AMBIGUOUS', profile: null, candidates, reason: 'MULTIPLE_APPROVED_PROFILES' };
    }
    const only = candidates[0];
    if (!only.header_fingerprint_sha256 || !input.header_fingerprint_sha256) {
      return { outcome: 'NEEDS_CONFIRMATION', profile: null, candidates, reason: 'STRONG_FINGERPRINT_REQUIRED' };
    }
    return { outcome: 'MATCHED', profile: only, candidates, reason: 'APPROVED_DETERMINISTIC_MATCH' };
  }

  publishMappingRevision(raw: unknown, rawActor: SourceProfileActor, options: {
    forceNewRevision?: boolean;
    rebindReason?: RebindReason;
    beforeEnqueue?: (revision: number) => void;
  } = {}): PublishedMappingRevision {
    this.assertSchema();
    const input = parseInput(PublishSourceMappingRevisionSchema, raw);
    const actor = this.actor(rawActor);
    if (this.mappingRevisionGovernanceSink && !input.governance) {
      throw new SourceProfileError(
        'SOURCE_MAPPING_GOVERNANCE_REQUIRED',
        '映射 revision 发布必须携带审批理由和最新影响范围 hash',
      );
    }
    if (!this.mappingRevisionGovernanceSink && input.governance) {
      throw new SourceProfileError(
        'SOURCE_MAPPING_GOVERNANCE_NOT_READY',
        '映射治理存储未接线，拒绝接受无法持久化的审批事实',
      );
    }
    const requestHash = sha256({ operation: 'PUBLISH_MAPPING', input });
    const replay = this.replayOperation<PublishedMappingRevision>(
      input.idempotency_key, 'PUBLISH_MAPPING', requestHash, actor,
    );
    if (replay) return { ...replay, idempotent: true };
    const normalized = input.mappings.map(mapping => ({
      ...mapping,
      scale_factor: mapping.scale_factor ?? 1,
      offset_value: mapping.offset_value ?? 0,
      raw_tag_normalized: normalizeRawTag(mapping.raw_tag),
      source_unit: mapping.source_unit ?? null,
      target_unit: mapping.target_unit ?? null,
      legacy_mapping_id: mapping.legacy_mapping_id ?? null,
      authority_rank: mapping.authority_rank ?? 1000,
      substitution_order: mapping.substitution_order ?? 0,
    }));
    const duplicate = normalized.find((mapping, index) =>
      normalized.findIndex(candidate => candidate.raw_tag_normalized === mapping.raw_tag_normalized) !== index);
    if (duplicate) {
      throw new SourceProfileError('SOURCE_MAPPING_DUPLICATE_SCOPE', `同一 revision 内原始位号重复：${duplicate.raw_tag}`);
    }

    const transaction = this.database.transaction(() => {
      const profile = this.requireRow(input.profile_id, input.profile_version);
      if (profile.status !== 'approved') {
        throw new SourceProfileError('SOURCE_MAPPING_PROFILE_NOT_APPROVED', '只有 approved 来源档案可发布精确映射');
      }
      if (profile.process_code !== input.process_code) {
        throw new SourceProfileError('SOURCE_MAPPING_PROCESS_CONFLICT', '映射 process_code 与来源档案不一致');
      }
      if (profile.current_mapping_revision !== input.expected_mapping_revision) {
        throw new SourceProfileError(
          'SOURCE_MAPPING_REVISION_CONFLICT',
          `映射 revision 已变更（current=${profile.current_mapping_revision}）`,
        );
      }

      // V6.7 K9：三类"逐条都可能中招"的字段问题一次报全。
      //
      // 原先在循环里遇到第一条就抛，于是 9 个字段没绑图谱时，用户要**发布 9 次**
      // 才能知道全貌，每次只被告知一个名字。首客验收实测就撞到这一幕：
      // 随包 FCC 包登记 29 个字段却只绑了 20 个，剩下 9 个全是物料流量与能耗计量，
      // 而它们恰好都在同一批待发布映射里。
      //
      // 只合并"同一类、可并列列出"的问题；后面涉及 legacy 归属的校验仍逐条抛，
      // 因为那几类各自的修法不同，混在一句里反而看不懂。
      const unboundFieldCodes = new Set<string>();
      {
        const missing: string[] = [];
        const wrongProcess: string[] = [];
        for (const mapping of normalized) {
          const field = this.database.prepare(
            'SELECT field_code, process_code FROM field_dictionary WHERE field_code=?',
          ).get(mapping.field_code) as { field_code: string; process_code: string | null } | undefined;
          if (!field) { missing.push(mapping.field_code); continue; }
          if (field.process_code !== null && field.process_code !== input.process_code) {
            wrongProcess.push(`${mapping.field_code}（属于 ${field.process_code}）`);
            continue;
          }
          const bound = this.database.prepare(`SELECT 1 FROM cp_graph_node_metrics nm
            JOIN cp_graph_nodes n ON n.node_id=nm.node_id
            WHERE nm.field_code=? AND n.process_code=? AND n.is_active=1 LIMIT 1`).get(mapping.field_code, input.process_code);
          if (!bound) {
            if (field.process_code === null) {
              const otherBound = this.database.prepare(`SELECT n.process_code FROM cp_graph_node_metrics nm
                JOIN cp_graph_nodes n ON n.node_id=nm.node_id
                WHERE nm.field_code=? AND n.process_code IS NOT NULL AND n.process_code<>? AND n.is_active=1 LIMIT 1`)
                .get(mapping.field_code, input.process_code) as { process_code: string } | undefined;
              if (otherBound) {
                wrongProcess.push(`${mapping.field_code}（已绑定工艺 ${otherBound.process_code}）`);
                continue;
              }
            }
            // V1.1 OPT-03：同工艺未绑图字段允许作为无拓扑约束普通工艺参数发布映射（跳过拓扑/物料衡算校核，绝不伪造图谱绑定）
            unboundFieldCodes.add(mapping.field_code);
          }
        }
        if (missing.length) {
          throw new SourceProfileError(
            'SOURCE_MAPPING_FIELD_NOT_FOUND',
            `字段字典不存在（共 ${missing.length} 个）：${missing.join('、')}`,
          );
        }
        if (wrongProcess.length) {
          throw new SourceProfileError(
            'SOURCE_MAPPING_FIELD_PROCESS_CONFLICT',
            `以下字段属于其他工艺（共 ${wrongProcess.length} 个）：${wrongProcess.join('、')}`,
          );
        }
      }

      for (const mapping of normalized) {
        const field = this.database.prepare(
          'SELECT field_code, process_code FROM field_dictionary WHERE field_code=?',
        ).get(mapping.field_code) as { field_code: string; process_code: string | null } | undefined;
        // 兜底：正常情况下上面的前置扫描已经拦住，这里只防并发改字典。
        if (!field) {
          throw new SourceProfileError('SOURCE_MAPPING_FIELD_NOT_FOUND', `字段字典不存在：${mapping.field_code}`);
        }
        if (field.process_code !== null && field.process_code !== input.process_code) {
          throw new SourceProfileError(
            'SOURCE_MAPPING_FIELD_PROCESS_CONFLICT',
            `字段 ${mapping.field_code} 属于其他工艺：${field.process_code}`,
          );
        }
        const bound = this.database.prepare(`SELECT 1 FROM cp_graph_node_metrics nm
          JOIN cp_graph_nodes n ON n.node_id=nm.node_id
          WHERE nm.field_code=? AND n.process_code=? AND n.is_active=1 LIMIT 1`).get(mapping.field_code, input.process_code);
        if (!bound && field.process_code === null) {
          const otherBound = this.database.prepare(`SELECT n.process_code FROM cp_graph_node_metrics nm
            JOIN cp_graph_nodes n ON n.node_id=nm.node_id
            WHERE nm.field_code=? AND n.process_code IS NOT NULL AND n.process_code<>? AND n.is_active=1 LIMIT 1`)
            .get(mapping.field_code, input.process_code) as { process_code: string } | undefined;
          if (otherBound) {
            throw new SourceProfileError(
              'SOURCE_MAPPING_FIELD_PROCESS_CONFLICT',
              `字段 ${mapping.field_code} 已绑定其他工艺：${otherBound.process_code}`,
            );
          }
        }
        if (!bound) unboundFieldCodes.add(mapping.field_code);
        if (mapping.legacy_mapping_id !== null) {
          const legacy = this.database.prepare(`SELECT id, tag_name, field_code, scale_factor, offset_value, enabled
            FROM historian_tag_mappings WHERE id=?`).get(mapping.legacy_mapping_id) as {
              id: number; tag_name: string; field_code: string; scale_factor: number; offset_value: number; enabled: number;
            } | undefined;
          if (!legacy) {
            throw new SourceProfileError('SOURCE_MAPPING_LEGACY_NOT_FOUND', `旧 exact 映射不存在：${mapping.legacy_mapping_id}`);
          }
          if (legacy.enabled !== 1) {
            throw new SourceProfileError('SOURCE_MAPPING_LEGACY_DISABLED', `旧 exact 映射已停用：${mapping.legacy_mapping_id}`);
          }
          if (normalizeRawTag(legacy.tag_name) !== mapping.raw_tag_normalized
            || legacy.field_code !== mapping.field_code
            || legacy.scale_factor !== mapping.scale_factor
            || legacy.offset_value !== mapping.offset_value) {
            throw new SourceProfileError(
              'SOURCE_MAPPING_LEGACY_CONFLICT',
              `旧 exact 映射 ${mapping.legacy_mapping_id} 与待发布作用域映射不一致`,
            );
          }
          const assigned = this.database.prepare(
            'SELECT profile_id, profile_version, process_code FROM source_profile_mappings WHERE legacy_mapping_id=? LIMIT 1',
          ).get(mapping.legacy_mapping_id) as { profile_id: string; profile_version: number; process_code: string } | undefined;
          if (assigned && (assigned.profile_id !== input.profile_id
            || assigned.process_code !== input.process_code)) {
            throw new SourceProfileError(
              'SOURCE_MAPPING_LEGACY_ALREADY_ASSIGNED',
              `旧 exact 映射 ${mapping.legacy_mapping_id} 已归属其他来源作用域`,
            );
          }
        }
      }

      const hasMeasurementPolicy = hasColumn(this.database, 'source_profile_mappings', 'authority_rank')
        && hasColumn(this.database, 'source_profile_mappings', 'substitution_order');
      const snapshotMappings = normalized
        .map(mapping => ({
          raw_tag: mapping.raw_tag,
          raw_tag_normalized: mapping.raw_tag_normalized,
          field_code: mapping.field_code,
          scale_factor: mapping.scale_factor,
          offset_value: mapping.offset_value,
          source_unit: mapping.source_unit,
          target_unit: mapping.target_unit,
          legacy_mapping_id: mapping.legacy_mapping_id,
          ...(hasMeasurementPolicy ? {
            authority_rank: mapping.authority_rank,
            substitution_order: mapping.substitution_order,
          } : {}),
        }))
        .sort((a, b) => a.raw_tag_normalized.localeCompare(b.raw_tag_normalized));
      const snapshotHash = sha256({
        profile_id: input.profile_id,
        profile_version: input.profile_version,
        process_code: input.process_code,
        mappings: snapshotMappings,
      });
      if (input.expected_mapping_revision > 0) {
        const current = this.database.prepare(`SELECT snapshot_sha256, mapping_count
          FROM source_profile_mapping_revisions
          WHERE profile_id=? AND profile_version=? AND mapping_revision=? AND status='approved'`).get(
          input.profile_id, input.profile_version, input.expected_mapping_revision,
        ) as { snapshot_sha256: string; mapping_count: number } | undefined;
        if (!options.forceNewRevision && current?.snapshot_sha256 === snapshotHash) {
          const mappings = this.readMappings(input.profile_id, input.profile_version, input.expected_mapping_revision);
          const result = {
            profile_id: input.profile_id,
            profile_version: input.profile_version,
            mapping_revision: input.expected_mapping_revision,
            snapshot_sha256: current.snapshot_sha256,
            mapping_count: current.mapping_count,
            mappings,
            idempotent: true,
          };
          this.recordOperation(
            input.idempotency_key, 'PUBLISH_MAPPING', requestHash, actor,
            input.profile_id, input.profile_version, input.expected_mapping_revision, result, nowIso(),
          );
          return result;
        }
      }

      // V6.9 I3b：撤销后档案指针会退回此前的已批准版本，被撤销的版本号仍占着——新版本号越过已停用的最大号，
      // 不能按「当前 + 1」复用停用版本的号（否则撤销后再确认必撞主键）。
      const maxUsed = (this.database.prepare(`SELECT COALESCE(MAX(mapping_revision),0) AS m FROM source_profile_mapping_revisions
        WHERE profile_id=? AND profile_version=? AND status<>'approved'`).get(input.profile_id, input.profile_version) as { m: number }).m;
      const nextRevision = Math.max(input.expected_mapping_revision, maxUsed) + 1;
      const now = nowIso();
      this.database.prepare(`INSERT INTO source_profile_mapping_revisions
        (profile_id, profile_version, mapping_revision, status, snapshot_sha256, mapping_count,
         approved_by_user_id, approved_by_name, approved_at, created_at)
        VALUES (?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?)`).run(
        input.profile_id, input.profile_version, nextRevision, snapshotHash, normalized.length,
        actor.userId, actor.operatorName, now, now,
      );
      const insert = hasMeasurementPolicy
        ? this.database.prepare(`INSERT INTO source_profile_mappings
          (mapping_id, profile_id, profile_version, mapping_revision, process_code, raw_tag,
           raw_tag_normalized, field_code, scale_factor, offset_value, source_unit, target_unit,
           legacy_mapping_id, created_at, authority_rank, substitution_order)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        : this.database.prepare(`INSERT INTO source_profile_mappings
          (mapping_id, profile_id, profile_version, mapping_revision, process_code, raw_tag,
           raw_tag_normalized, field_code, scale_factor, offset_value, source_unit, target_unit,
           legacy_mapping_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const mapping of normalized) {
        const values = [
          crypto.randomUUID(), input.profile_id, input.profile_version, nextRevision,
          input.process_code, mapping.raw_tag, mapping.raw_tag_normalized, mapping.field_code,
          mapping.scale_factor, mapping.offset_value, mapping.source_unit, mapping.target_unit,
          mapping.legacy_mapping_id, now,
        ];
        if (hasMeasurementPolicy) values.push(mapping.authority_rank, mapping.substitution_order);
        insert.run(...values);
      }
      if (this.mappingRevisionGovernanceSink) {
        this.mappingRevisionGovernanceSink.write({
          profile_id: input.profile_id,
          profile_version: input.profile_version,
          process_code: input.process_code,
          base_mapping_revision: input.expected_mapping_revision,
          mapping_revision: nextRevision,
          mapping_snapshot_sha256: snapshotHash,
          mappings: snapshotMappings,
          governance: input.governance as MappingRevisionGovernanceInput,
          actor,
          created_at: now,
        });
      }
      const updated = this.database.prepare(`UPDATE source_profiles
        SET current_mapping_revision=?, revision=revision+1, updated_at=?
        WHERE profile_id=? AND version=? AND status='approved' AND current_mapping_revision=?`).run(
        nextRevision, now, input.profile_id, input.profile_version, input.expected_mapping_revision,
      );
      if (updated.changes !== 1) {
        throw new SourceProfileError('SOURCE_MAPPING_REVISION_CONFLICT', '映射 revision 被并发发布');
      }
      copyColumnMappingChoices(this.database, input.profile_id, input.profile_version, input.expected_mapping_revision, nextRevision);
      options.beforeEnqueue?.(nextRevision);
      this.auditSink.write({
        actionCode: 'SOURCE_MAPPING_REVISION_PUBLISHED',
        targetType: 'source_mapping_revision',
        targetId: `${input.profile_id}@${input.profile_version}#${nextRevision}`,
        actor,
        detail: {
          ...(unboundFieldCodes.size > 0 ? {
            unbound_fields: [...unboundFieldCodes].sort(),
            topology_check_skipped: true,
          } : {}),
          profile_id: input.profile_id,
          profile_version: input.profile_version,
          mapping_revision: nextRevision,
          process_code: input.process_code,
          snapshot_sha256: snapshotHash,
          mapping_count: normalized.length,
        },
      });
      const rebindJobId = enqueueRebindJob(this.database, {
        profileId: input.profile_id, profileVersion: input.profile_version,
        fromRevision: input.expected_mapping_revision, toRevision: nextRevision,
        reason: options.rebindReason ?? 'CHANGE', actorName: actor.operatorName,
      });
      const published = {
        rebind_job_id: rebindJobId,
        profile_id: input.profile_id,
        profile_version: input.profile_version,
        mapping_revision: nextRevision,
        snapshot_sha256: snapshotHash,
        mapping_count: normalized.length,
        mappings: this.readMappings(input.profile_id, input.profile_version, nextRevision),
        idempotent: false,
      };
      this.recordOperation(
        input.idempotency_key, 'PUBLISH_MAPPING', requestHash, actor,
        input.profile_id, input.profile_version, nextRevision, published, now,
      );
      return published;
    });
    return transaction();
  }

  resolveExactMappings(raw: unknown): ExactMappingPlan {
    this.assertSchema();
    const input = parseInput(ResolveExactMappingsSchema, raw);
    const profile = this.requireRow(input.profile_id, input.profile_version);
    if (profile.status !== 'approved') {
      throw new SourceProfileError('SOURCE_MAPPING_PROFILE_NOT_APPROVED', '停用或草稿来源档案不能自动应用映射');
    }
    if (profile.process_code !== input.process_code) {
      throw new SourceProfileError('SOURCE_MAPPING_PROCESS_CONFLICT', '请求 process_code 与来源档案不一致');
    }
    const currentRevision = profile.current_mapping_revision;
    if (currentRevision === 0) {
      return {
        profile_id: input.profile_id,
        profile_version: input.profile_version,
        mapping_revision: 0,
        matched: [],
        unmapped_raw_tags: [...input.raw_tags],
      };
    }
    const all = this.readMappings(input.profile_id, input.profile_version, currentRevision);
    const byTag = new Map(all.map(mapping => [mapping.raw_tag_normalized, mapping]));
    const matched: SourceMappingView[] = [];
    const unmapped: string[] = [];
    for (const rawTag of input.raw_tags) {
      const mapping = byTag.get(normalizeRawTag(rawTag));
      if (mapping) matched.push(mapping);
      else unmapped.push(rawTag);
    }
    return {
      profile_id: input.profile_id,
      profile_version: input.profile_version,
      mapping_revision: currentRevision,
      matched,
      unmapped_raw_tags: unmapped,
    };
  }

  listLegacyExactMappings(): LegacyMappingAssignmentView[] {
    this.assertSchema();
    return this.database.prepare(`SELECT
      h.id AS legacy_mapping_id, h.tag_name, h.field_code, h.scale_factor, h.offset_value, h.enabled,
      m.profile_id AS assigned_profile_id, m.profile_version AS assigned_profile_version,
      m.process_code AS assigned_process_code, m.mapping_revision AS assigned_mapping_revision
      FROM historian_tag_mappings h
      LEFT JOIN source_profile_mappings m ON m.mapping_id=(
        SELECT m2.mapping_id FROM source_profile_mappings m2
        WHERE m2.legacy_mapping_id=h.id
        ORDER BY m2.profile_version DESC, m2.mapping_revision DESC
        LIMIT 1
      )
      ORDER BY h.id`).all().map((raw: unknown) => {
      const row = raw as {
        legacy_mapping_id: number; tag_name: string; field_code: string; scale_factor: number;
        offset_value: number; enabled: number; assigned_profile_id: string | null;
        assigned_profile_version: number | null; assigned_process_code: string | null;
        assigned_mapping_revision: number | null;
      };
      return {
        ...row,
        enabled: row.enabled === 1,
        assignment_status: row.assigned_profile_id ? 'ASSIGNED' as const : 'PENDING_ASSIGNMENT' as const,
      };
    });
  }

  /**
   * V6.7 J10：**派生新版本时把当前 approved 版本的映射整批继承过来**。
   *
   * 缺陷本体：`source_profile_mappings` / `source_profile_mapping_revisions` 都按
   * `(profile_id, profile_version, mapping_revision)` 建行，而派生出的新版本
   * `current_mapping_revision` 初始为 **0**，`resolveExactMappings()` 在 `0` 时直接返回空。
   * 于是**改来源档案的任何一个字段（哪怕只是补个文件名规则），该档案下全部已发布映射立即失效、
   * 全部位号回到未映射，且过程中没有任何提示**——首客场景是 29 条逐条建起来的映射一次改档全作废。
   *
   * ⚠ **不得用「让用户重建一遍映射」当解法**：那是把绕过步骤交给用户。
   * 档案字段（文件名规则、时区、表头行…）与位号映射是两件事，改前者不构成作废后者的理由。
   *
   * 继承什么、不继承什么：
   *   · **继承**当前 revision 的映射行与该 revision 的登记行——它们是「这个档案当前认的映射」这件事实，
   *     跨版本延续是对的；新行重新生成 `mapping_id`（主键）并改写 `profile_version`。
   *   · **不继承** `source_mapping_revision_governance`（审批理由、影响范围哈希）。
   *     那是「某人在某时刻批准了某次发布」的事件，复制它等于伪造一次从未发生的审批。
   *     继承这件事本身由 `SOURCE_PROFILE_DRAFT_SAVED` 审计的 `carried_*` 字段留痕。
   *
   * 列集合从 `PRAGMA table_info` 现算，不硬编码：v75 给这张表加过 `authority_rank` /
   * `substitution_order`，写死列名的复制会在加列那天悄悄漏掉新列。
   *
   * @returns 继承结果；基线没有任何已发布映射时返回 `null`（不是错误——新档案本来就没有映射）。
   */
  private carryMappingsToDerivedVersion(
    profileId: string,
    baseVersion: number,
    newVersion: number,
    now: string,
  ): { mapping_revision: number; mapping_count: number } | null {
    const base = this.database.prepare(
      'SELECT current_mapping_revision FROM source_profiles WHERE profile_id=? AND version=?',
    ).get(profileId, baseVersion) as { current_mapping_revision: number } | undefined;
    const baseRevision = base ? Number(base.current_mapping_revision || 0) : 0;
    if (baseRevision <= 0) return null;

    const revisionRow = this.database.prepare(`SELECT snapshot_sha256, mapping_count,
      approved_by_user_id, approved_by_name, approved_at
      FROM source_profile_mapping_revisions
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?`)
      .get(profileId, baseVersion, baseRevision) as {
        snapshot_sha256: string; mapping_count: number;
        approved_by_user_id: number; approved_by_name: string; approved_at: string;
      } | undefined;
    if (!revisionRow) return null;

    // 先插 revision 登记行：mappings 的外键指向它，顺序反了会直接撞 FK。
    this.database.prepare(`INSERT INTO source_profile_mapping_revisions
      (profile_id, profile_version, mapping_revision, status, snapshot_sha256, mapping_count,
       approved_by_user_id, approved_by_name, approved_at, created_at)
      VALUES (?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?)`).run(
      profileId, newVersion, baseRevision, revisionRow.snapshot_sha256, revisionRow.mapping_count,
      revisionRow.approved_by_user_id, revisionRow.approved_by_name, revisionRow.approved_at, now,
    );

    const columns = (this.database.prepare('PRAGMA table_info(source_profile_mappings)')
      .all() as Array<{ name: string }>).map(column => column.name);
    const carriedColumns = columns.filter(name => name !== 'mapping_id' && name !== 'profile_version');
    const insert = this.database.prepare(
      `INSERT INTO source_profile_mappings (mapping_id, profile_version, ${carriedColumns.join(', ')})
       VALUES (?, ?, ${carriedColumns.map(() => '?').join(', ')})`,
    );
    const rows = this.database.prepare(
      `SELECT ${carriedColumns.join(', ')} FROM source_profile_mappings
       WHERE profile_id=? AND profile_version=? AND mapping_revision=?`,
    ).all(profileId, baseVersion, baseRevision) as Array<Record<string, unknown>>;
    for (const row of rows) {
      insert.run(crypto.randomUUID(), newVersion, ...carriedColumns.map(name => row[name] as never));
    }

    this.database.prepare(
      'UPDATE source_profiles SET current_mapping_revision=? WHERE profile_id=? AND version=?',
    ).run(baseRevision, profileId, newVersion);

    return { mapping_revision: baseRevision, mapping_count: rows.length };
  }

  private readMappings(profileId: string, version: number, revision: number): SourceMappingView[] {
    const hasMeasurementPolicy = hasColumn(this.database, 'source_profile_mappings', 'authority_rank')
      && hasColumn(this.database, 'source_profile_mappings', 'substitution_order');
    const rows = this.database.prepare(hasMeasurementPolicy ? `SELECT profile_id, profile_version, mapping_revision, process_code,
      raw_tag, raw_tag_normalized, field_code, scale_factor, offset_value, source_unit, target_unit,
      legacy_mapping_id, authority_rank, substitution_order
      FROM source_profile_mappings
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?
      ORDER BY raw_tag_normalized` : `SELECT profile_id, profile_version, mapping_revision, process_code,
      raw_tag, raw_tag_normalized, field_code, scale_factor, offset_value, source_unit, target_unit,
      legacy_mapping_id
      FROM source_profile_mappings
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?
      ORDER BY raw_tag_normalized`).all(profileId, version, revision) as SourceMappingView[];
    return rows;
  }
}
