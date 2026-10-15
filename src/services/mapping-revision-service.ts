import crypto from 'crypto';
import { z } from 'zod';
import type { AutomaticMappingDecision, AutomaticMappingPlan } from '../shared/types/automatic-mapping';
import type {
  FrozenMappingReceipt,
  GovernedMappingSnapshotEntry,
  LegacyUnscopedMappingSnapshot,
  MappingBackfillExceptionCounts,
  MappingBackfillResult,
  MappingExceptionConflictKind,
  MappingExceptionType,
  MappingReceiptFreezeActor,
  MappingRevisionActor,
  MappingRevisionAuditSink,
  MappingRevisionHistoryItem,
  MappingRevisionSnapshotView,
  MappingScope,
} from '../shared/types/mapping-revision';
import {
  MappingRevisionRepository,
  MappingRevisionRepositoryError,
  mappingSha256,
  normalizeMappingRawTag,
  normalizeMappingUnit,
  stableMappingJson,
} from '../repositories/mapping-revision-repository';

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/;
const SHA256 = /^[0-9a-f]{64}$/i;
const MAX_MAPPINGS = 5_000;
const MAX_SELECTED_RECEIPTS = 500;

const ActorSchema = z.object({
  userId: z.number().int().positive(),
  operatorName: z.string().trim().min(1).max(128),
}).strict();

/**
 * 导入冻结专用 actor（运行时校验，类型见 `MappingReceiptFreezeActor`）：`userId` 可为 null。
 *
 * 只有这一条路径允许无登录态 —— 服务层直连调用（脚本、回归、离线工具）没有 currentUser，
 * 而 v61 已把 `operator_user_id` 放开为可空、身份底线交给 NOT NULL 的 `operator_name`。
 * 影响预览、规则发布、安全回灌等管理员写操作**继续使用严格的 ActorSchema**，
 * 不得因为这里放开就一并放松。
 */
const FreezeActorSchema = z.object({
  userId: z.number().int().positive().nullable(),
  operatorName: z.string().trim().min(1).max(128),
}).strict();

const ProposedMappingSchema = z.object({
  raw_tag: z.string().trim().min(1).max(256),
  field_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  scale_factor: z.number().finite().default(1),
  offset_value: z.number().finite().default(0),
  source_unit: z.string().trim().min(1).max(64).nullable().optional(),
  target_unit: z.string().trim().min(1).max(64).nullable().optional(),
  legacy_mapping_id: z.number().int().positive().nullable().optional(),
  /**
   * V6.7 K12：I3 策略字段必须与发布路径的 `SourceMappingEntrySchema` **取同样的域和默认值**。
   *
   * 原先这里没有它们，而本 schema 是 `.strict()`：
   *   · 调用方带上它们 ⇒ 预览直接被 schema 拒；
   *   · 调用方不带 ⇒ 预览按默认值算影响面，而发布按调用方的真实值算 ⇒
   *     两侧 `impact_scope_sha256` 不等 ⇒ 发布被自己的预览拒掉，且刷新无用。
   * 也就是说：**只要有人真的去用 I3 的来源优先级，映射版本就发布不了**。
   */
  authority_rank: z.number().int().min(0).max(1_000_000).default(1000),
  substitution_order: z.number().int().min(0).max(10_000).default(0),
}).strict();

export const PreviewMappingRevisionImpactSchema = z.object({
  profile_id: z.string().uuid(),
  profile_version: z.number().int().positive(),
  expected_mapping_revision: z.number().int().nonnegative(),
  proposed_mappings: z.array(ProposedMappingSchema).min(1).max(MAX_MAPPINGS),
}).strict();

export const FreezeMappingReceiptSchema = z.object({
  idempotency_key: z.string().trim().regex(IDEMPOTENCY_KEY),
  batch_id: z.number().int().positive(),
  /** v60：显式作用域声明，不靠"source_profile 是否为空"隐式猜测——调用方必须
   *  明确知道自己在冻结哪种事实。缺省 SCOPED 保持旧调用点（未显式传参）零改动。 */
  mapping_scope: z.enum(['SCOPED', 'LEGACY_UNSCOPED']).default('SCOPED'),
  mapping_plan: z.unknown(),
}).strict();

// ── v60：LEGACY_UNSCOPED 映射快照（旧兼容路径：无已发布 source profile）──────
// 刻意不复用 AutomaticMappingPlanSchema：那套结构的 applied_mapping 强制要求
// profile_id/profile_version/mapping_revision，天然表达不了"无作用域"。
const LegacyUnscopedMappingEntrySchema = z.object({
  raw_tag: z.string().trim().min(1).max(256),
  field_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  scale_factor: z.number().finite(),
  offset_value: z.number().finite(),
}).strict();

export const LegacyUnscopedMappingSnapshotSchema = z.object({
  local_only: z.literal(true),
  scope: z.literal('LEGACY_UNSCOPED'),
  applied_mappings: z.array(LegacyUnscopedMappingEntrySchema).max(MAX_MAPPINGS),
  summary: z.object({
    total: z.number().int().nonnegative(),
    auto_apply: z.number().int().nonnegative(),
    needs_confirmation: z.number().int().nonnegative(),
    blocked: z.number().int().nonnegative(),
  }).strict(),
}).strict();

export const BackfillSelectedReceiptsSchema = z.object({
  idempotency_key: z.string().trim().regex(IDEMPOTENCY_KEY),
  profile_id: z.string().uuid(),
  profile_version: z.number().int().positive(),
  mapping_revision: z.number().int().positive(),
  selected_receipt_ids: z.array(z.number().int().positive()).min(1).max(MAX_SELECTED_RECEIPTS),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.selected_receipt_ids).size !== value.selected_receipt_ids.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['selected_receipt_ids'],
      message: '明确选择的文件导入回执不能重复',
    });
  }
});

export const ListMappingRevisionHistorySchema = z.object({
  profile_id: z.string().uuid(),
  profile_version: z.number().int().positive(),
  before_mapping_revision: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(200).optional(),
}).strict();

export const GetMappingRevisionSnapshotSchema = z.object({
  profile_id: z.string().uuid(),
  profile_version: z.number().int().positive(),
  mapping_revision: z.number().int().positive(),
}).strict();

const AppliedMappingSchema = z.object({
  field_code: z.string().trim().min(1).max(128),
  scale_factor: z.number().finite(),
  offset_value: z.number().finite(),
  source_unit: z.string().nullable(),
  target_unit: z.string().nullable(),
  profile_id: z.string().uuid(),
  profile_version: z.number().int().positive(),
  mapping_revision: z.number().int().nonnegative(),
  template_id: z.string().nullable(),
  template_version: z.number().int().positive().nullable(),
}).strict();

const MappingDecisionSchema = z.object({
  raw_tag: z.string().trim().min(1).max(256),
  source_unit: z.string().nullable(),
  method: z.enum([
    'APPROVED_PROFILE_EXACT',
    'APPROVED_TEMPLATE_EXACT',
    'NORMALIZED_TAG',
    'FIELD_NAME',
    'FIELD_ALIAS',
    'PROCESS_FIELD_RANKED',
    'OPERATOR_IGNORED',
    'TAG_LIST_EXACT',
    'NONE',
  ]),
  reason: z.object({
    code: z.string().trim().min(1).max(128),
    message: z.string().trim().min(1).max(1_000),
  }).strict(),
  evidence: z.array(z.unknown()),
  candidates: z.array(z.unknown()),
  disposition: z.enum(['AUTO_APPLY', 'NEEDS_CONFIRMATION', 'BLOCKED', 'IGNORED']),
  applied_mapping: AppliedMappingSchema.nullable(),
}).strict();

const AutomaticMappingPlanSchema = z.object({
  local_only: z.literal(true),
  header_fingerprint_sha256: z.string().regex(SHA256).toLowerCase(),
  source_profile: z.object({
    profile_id: z.string().uuid(),
    version: z.number().int().positive(),
    process_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
    source_system_code: z.string().trim().min(1).max(128),
    source_system_name: z.string().trim().min(1).max(256),
    current_mapping_revision: z.number().int().nonnegative(),
    header_fingerprint_sha256: z.string().regex(SHA256).toLowerCase().nullable(),
    // The automatic-mapping planner carries the approved profile's timezone so
    // historian imports can interpret local timestamps consistently.
    default_timezone: z.string().trim().min(1).max(64).optional(),
  }).strict().nullable(),
  source_profile_candidates: z.array(z.object({
    profile_id: z.string().uuid(),
    version: z.number().int().positive(),
    source_system_code: z.string(),
    source_system_name: z.string(),
  }).strict()),
  controlled_template: z.object({
    template_id: z.string().trim().min(1).max(256),
    template_version: z.number().int().positive(),
  }).strict().nullable(),
  decisions: z.array(MappingDecisionSchema).min(1).max(MAX_MAPPINGS),
  summary: z.object({
    total: z.number().int().nonnegative(),
    auto_apply: z.number().int().nonnegative(),
    needs_confirmation: z.number().int().nonnegative(),
    blocked: z.number().int().nonnegative(),
    ignored: z.number().int().nonnegative().optional(),
    disposition: z.enum(['AUTO_APPLY', 'NEEDS_CONFIRMATION', 'BLOCKED', 'IGNORED']),
  }).strict(),
}).strict();

export class MappingRevisionServiceError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'MappingRevisionServiceError';
  }
}

function issueMessage(error: z.ZodError): string {
  return error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('；');
}

function parseInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new MappingRevisionServiceError('MAPREV_INPUT_INVALID', issueMessage(parsed.error));
  }
  return parsed.data;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function validateAutomaticMappingPlan(raw: unknown): AutomaticMappingPlan {
  const parsed = AutomaticMappingPlanSchema.safeParse(raw);
  if (!parsed.success) {
    throw new MappingRevisionServiceError('MAPREV_PLAN_INVALID', issueMessage(parsed.error));
  }
  const plan = parsed.data as AutomaticMappingPlan;
  if (!plan.source_profile) {
    throw new MappingRevisionServiceError(
      'MAPREV_PROFILE_REQUIRED',
      '文件导入回执只能冻结已确定的来源档案，未知或歧义来源必须先处理',
    );
  }
  const counts = {
    auto: plan.decisions.filter(decision => decision.disposition === 'AUTO_APPLY').length,
    confirm: plan.decisions.filter(decision => decision.disposition === 'NEEDS_CONFIRMATION').length,
    blocked: plan.decisions.filter(decision => decision.disposition === 'BLOCKED').length,
    ignored: plan.decisions.filter(decision => decision.disposition === 'IGNORED').length,
  };
  if (plan.summary.total !== plan.decisions.length
    || plan.summary.auto_apply !== counts.auto
    || plan.summary.needs_confirmation !== counts.confirm
    || plan.summary.blocked !== counts.blocked
    || (plan.summary.ignored ?? 0) !== counts.ignored) {
    throw new MappingRevisionServiceError('MAPREV_PLAN_INVALID', '映射计划汇总与逐列决策不一致');
  }
  for (const decision of plan.decisions) {
    if (decision.disposition === 'AUTO_APPLY' && !decision.applied_mapping) {
      throw new MappingRevisionServiceError('MAPREV_PLAN_INVALID', `自动应用列 ${decision.raw_tag} 缺少冻结映射`);
    }
    if (decision.disposition !== 'AUTO_APPLY' && decision.applied_mapping) {
      throw new MappingRevisionServiceError('MAPREV_PLAN_INVALID', `非自动应用列 ${decision.raw_tag} 不得携带已应用映射`);
    }
    const applied = decision.applied_mapping;
    if (applied && (applied.profile_id !== plan.source_profile.profile_id
      || applied.profile_version !== plan.source_profile.version
      || applied.mapping_revision !== plan.source_profile.current_mapping_revision)) {
      throw new MappingRevisionServiceError(
        'MAPREV_PLAN_INVALID',
        `列 ${decision.raw_tag} 的冻结映射版本与来源档案不一致`,
      );
    }
    if (applied && applied.template_id !== null
      && (!plan.controlled_template
        || applied.template_id !== plan.controlled_template.template_id
        || applied.template_version !== plan.controlled_template.template_version)) {
      throw new MappingRevisionServiceError(
        'MAPREV_PLAN_INVALID',
        `列 ${decision.raw_tag} 的模板版本与映射计划不一致`,
      );
    }
  }
  return plan;
}

function exceptionCounts(): MappingBackfillExceptionCounts {
  return {
    total: 0,
    by_type: {
      UNMAPPED_TAG: 0,
      AMBIGUOUS_MATCH: 0,
      UNIT_CONFLICT: 0,
      PROCESS_CONFLICT: 0,
      UNBOUND_FIELD: 0,
      TEMPLATE_DRIFT: 0,
      DUPLICATE_CONFLICT: 0,
    },
    by_conflict_kind: {},
  };
}

export class MappingRevisionService {
  constructor(
    private readonly repository: MappingRevisionRepository,
    private readonly auditSink: MappingRevisionAuditSink,
  ) {
    if (!repository) {
      throw new MappingRevisionServiceError('MAPREV_SCHEMA_NOT_READY', '未提供映射治理仓储');
    }
    if (!auditSink || typeof auditSink.write !== 'function') {
      throw new MappingRevisionServiceError('MAPREV_AUDIT_REQUIRED', '映射治理写操作必须配置同步审计写入器');
    }
  }

  previewRevisionImpact(raw: unknown): {
    impact_scope: ReturnType<MappingRevisionRepository['previewImpact']>['impact_scope'];
    impact_scope_sha256: string;
  } {
    const input = parseInput(PreviewMappingRevisionImpactSchema, raw);
    const normalized = input.proposed_mappings.map(mapping => ({
      raw_tag: mapping.raw_tag,
      raw_tag_normalized: normalizeMappingRawTag(mapping.raw_tag),
      field_code: mapping.field_code,
      scale_factor: mapping.scale_factor ?? 1,
      offset_value: mapping.offset_value ?? 0,
      source_unit: mapping.source_unit ?? null,
      target_unit: mapping.target_unit ?? null,
      legacy_mapping_id: mapping.legacy_mapping_id ?? null,
      // K12：与 source-profile-service 的发布归一化逐字一致。少一个字段，
      // 影响面就会在两条路径上算出不同结果，发布必被自己的预览拒掉。
      authority_rank: mapping.authority_rank ?? 1000,
      substitution_order: mapping.substitution_order ?? 0,
    })).sort((a, b) => a.raw_tag_normalized.localeCompare(b.raw_tag_normalized));
    const duplicate = normalized.find((mapping, index) =>
      normalized.findIndex(candidate => candidate.raw_tag_normalized === mapping.raw_tag_normalized) !== index);
    if (duplicate) {
      throw new MappingRevisionServiceError(
        'MAPREV_DUPLICATE_SCOPE',
        `同一 revision 内原始位号重复：${duplicate.raw_tag}`,
      );
    }
    return this.repository.previewImpact({
      profile_id: input.profile_id,
      profile_version: input.profile_version,
      expected_mapping_revision: input.expected_mapping_revision,
      proposed_mappings: normalized,
    });
  }

  listRevisionHistory(raw: unknown): MappingRevisionHistoryItem[] {
    const input = parseInput(ListMappingRevisionHistorySchema, raw);
    try {
      return this.repository.listRevisionHistory({
        profile_id: input.profile_id,
        profile_version: input.profile_version,
        before_mapping_revision: input.before_mapping_revision,
        limit: input.limit ?? 50,
      });
    } catch (error) {
      if (error instanceof MappingRevisionRepositoryError) {
        throw new MappingRevisionServiceError(error.errorCode, error.message);
      }
      throw error;
    }
  }

  getRevisionSnapshot(raw: unknown): MappingRevisionSnapshotView {
    const input = parseInput(GetMappingRevisionSnapshotSchema, raw);
    try {
      const snapshot = this.repository.readRevisionSnapshot(
        input.profile_id,
        input.profile_version,
        input.mapping_revision,
      );
      if (!snapshot) {
        throw new MappingRevisionServiceError(
          'MAPREV_REVISION_NOT_FOUND',
          `映射 revision 不存在：${input.profile_id}@${input.profile_version}#${input.mapping_revision}`,
        );
      }
      if (snapshot.mappings.length > MAX_MAPPINGS) {
        throw new MappingRevisionServiceError(
          'MAPREV_MAPPING_LIMIT_EXCEEDED',
          `映射 revision 超过 ${MAX_MAPPINGS} 条读取上限`,
        );
      }
      return snapshot;
    } catch (error) {
      if (error instanceof MappingRevisionRepositoryError) {
        throw new MappingRevisionServiceError(error.errorCode, error.message);
      }
      throw error;
    }
  }

  // 冻结是唯一允许无登录态的路径，故用放开后的 MappingReceiptFreezeActor；
  // 影响预览 / 规则发布 / 安全回灌继续要求严格的 MappingRevisionActor。
  freezeImportReceipt(raw: unknown, rawActor: MappingReceiptFreezeActor): FrozenMappingReceipt {
    this.repository.assertSchema();
    // 不走通用 parseInput<T>：mapping_scope 带 .default()，Output≠Input，
    // 而 parseInput 的签名 (schema: z.ZodType<T>) 会强制 Input=Output=T，
    // 与该 schema 的真实 Input 类型冲突（TS 对多参数 ZodType 泛型的已知局限）。
    const parsedInput = FreezeMappingReceiptSchema.safeParse(raw);
    if (!parsedInput.success) {
      throw new MappingRevisionServiceError('MAPREV_INPUT_INVALID', issueMessage(parsedInput.error));
    }
    const input = parsedInput.data;
    const actor = parseInput(FreezeActorSchema, rawActor);
    if (input.mapping_scope === 'LEGACY_UNSCOPED') {
      return this.freezeLegacyUnscopedReceipt(input, actor);
    }
    // ↓ SCOPED 分支：与扩 schema 前逐字节一致，未放松任何既有校验。
    const plan = validateAutomaticMappingPlan(input.mapping_plan);
    const profileRef = plan.source_profile as NonNullable<AutomaticMappingPlan['source_profile']>;
    const planHash = mappingSha256(plan);
    const requestHash = mappingSha256({
      operation: 'FREEZE_MAPPING_RECEIPT',
      batch_id: input.batch_id,
      mapping_plan_sha256: planHash,
    });

    const replay = this.repository.findFrozenReceiptByIdempotency(input.idempotency_key);
    if (replay) {
      if (replay.request_sha256 !== requestHash || replay.operator_user_id !== actor.userId) {
        throw new MappingRevisionServiceError(
          'MAPREV_IDEMPOTENCY_CONFLICT',
          '同一 idempotency_key 已用于其他回执冻结请求',
        );
      }
      return this.repository.frozenReceiptView(replay, true);
    }

    return this.repository.transaction(() => {
      const batch = this.repository.getImportBatch(input.batch_id);
      if (!batch) {
        throw new MappingRevisionServiceError('MAPREV_RECEIPT_NOT_FOUND', `文件导入回执不存在：#${input.batch_id}`);
      }
      if (batch.process_code !== null && batch.process_code !== profileRef.process_code) {
        throw new MappingRevisionServiceError(
          'MAPREV_RECEIPT_PROCESS_CONFLICT',
          `文件导入回执工艺 ${batch.process_code} 与来源档案 ${profileRef.process_code} 不一致`,
        );
      }
      if (this.repository.getFrozenReceipt(input.batch_id)) {
        throw new MappingRevisionServiceError(
          'MAPREV_RECEIPT_ALREADY_FROZEN',
          `文件导入回执 #${input.batch_id} 已冻结映射计划，不允许覆盖`,
        );
      }
      const profile = this.repository.getProfile(profileRef.profile_id, profileRef.version);
      if (!profile || profile.status !== 'approved') {
        throw new MappingRevisionServiceError('MAPREV_PROFILE_NOT_APPROVED', '来源档案不存在或未审批');
      }
      if (profile.process_code !== profileRef.process_code
        || profile.current_mapping_revision !== profileRef.current_mapping_revision) {
        throw new MappingRevisionServiceError(
          'MAPREV_PLAN_STALE',
          '来源档案或当前映射 revision 已变化，请重新生成映射计划',
        );
      }

      let snapshotHash: string | null = null;
      let ruleApproverId: number | null = null;
      let ruleApproverName: string | null = null;
      if (profileRef.current_mapping_revision > 0) {
        const revision = this.repository.getRevision(
          profileRef.profile_id,
          profileRef.version,
          profileRef.current_mapping_revision,
        );
        if (!revision || revision.status !== 'approved') {
          throw new MappingRevisionServiceError('MAPREV_REVISION_NOT_APPROVED', '映射 revision 不存在或未审批');
        }
        if (!this.repository.getGovernance(
          profileRef.profile_id,
          profileRef.version,
          profileRef.current_mapping_revision,
        )) {
          throw new MappingRevisionServiceError('MAPREV_GOVERNANCE_REQUIRED', '映射 revision 缺少审批和影响范围事实');
        }
        snapshotHash = revision.snapshot_sha256;
        ruleApproverId = revision.approved_by_user_id;
        ruleApproverName = revision.approved_by_name;
      }
      const frozenAt = nowIso();
      this.repository.insertFrozenReceipt({
        batch_id: input.batch_id,
        idempotency_key: input.idempotency_key,
        request_sha256: requestHash,
        mapping_scope: 'SCOPED',
        profile_id: profileRef.profile_id,
        profile_version: profileRef.version,
        mapping_revision: profileRef.current_mapping_revision,
        mapping_snapshot_sha256: snapshotHash,
        template_id: plan.controlled_template?.template_id ?? null,
        template_version: plan.controlled_template?.template_version ?? null,
        mapping_plan_json: stableMappingJson(plan),
        mapping_plan_sha256: planHash,
        auto_apply_count: plan.summary.auto_apply,
        needs_confirmation_count: plan.summary.needs_confirmation,
        blocked_count: plan.summary.blocked,
        rule_approved_by_user_id: ruleApproverId,
        rule_approved_by_name: ruleApproverName,
        operator_user_id: actor.userId,
        operator_name: actor.operatorName,
        frozen_at: frozenAt,
      });
      this.auditSink.write({
        actionCode: 'MAPPING_RECEIPT_FROZEN',
        targetType: 'historian_import_receipt',
        targetId: String(input.batch_id),
        actor,
        detail: {
          batch_id: input.batch_id,
          profile_id: profileRef.profile_id,
          profile_version: profileRef.version,
          mapping_revision: profileRef.current_mapping_revision,
          mapping_snapshot_sha256: snapshotHash,
          template_id: plan.controlled_template?.template_id ?? null,
          template_version: plan.controlled_template?.template_version ?? null,
          mapping_plan_sha256: planHash,
          summary: plan.summary,
        },
      });
      const stored = this.repository.getFrozenReceipt(input.batch_id);
      if (!stored) {
        throw new MappingRevisionServiceError('MAPREV_RECEIPT_FREEZE_FAILED', '映射计划冻结后未能回读');
      }
      return this.repository.frozenReceiptView(stored, false);
    });
  }

  /**
   * v60：LEGACY_UNSCOPED 分支——旧兼容导入（无已发布 source profile / 无自动映射计划）
   * 仍然必须落一条真实、可检索的冻结事实，而不是"声明但不落库"。
   * 三元组由数据库 CHECK 强制为 NULL；`mapping_plan_json` 记录本次实际生效的映射
   * （可以是空集，见 `LegacyUnscopedMappingSnapshotSchema`）。
   */
  private freezeLegacyUnscopedReceipt(
    input: { idempotency_key: string; batch_id: number; mapping_plan?: unknown },
    actor: MappingReceiptFreezeActor,
  ): FrozenMappingReceipt {
    const snapshotParsed = LegacyUnscopedMappingSnapshotSchema.safeParse(input.mapping_plan);
    if (!snapshotParsed.success) {
      throw new MappingRevisionServiceError('MAPREV_PLAN_INVALID', issueMessage(snapshotParsed.error));
    }
    const snapshot: LegacyUnscopedMappingSnapshot = snapshotParsed.data;
    const planHash = mappingSha256(snapshot);
    const requestHash = mappingSha256({
      operation: 'FREEZE_MAPPING_RECEIPT',
      mapping_scope: 'LEGACY_UNSCOPED',
      batch_id: input.batch_id,
      mapping_plan_sha256: planHash,
    });

    const replay = this.repository.findFrozenReceiptByIdempotency(input.idempotency_key);
    if (replay) {
      if (replay.request_sha256 !== requestHash || replay.operator_user_id !== actor.userId) {
        throw new MappingRevisionServiceError(
          'MAPREV_IDEMPOTENCY_CONFLICT',
          '同一 idempotency_key 已用于其他回执冻结请求',
        );
      }
      return this.repository.frozenReceiptView(replay, true);
    }

    return this.repository.transaction(() => {
      const batch = this.repository.getImportBatch(input.batch_id);
      if (!batch) {
        throw new MappingRevisionServiceError('MAPREV_RECEIPT_NOT_FOUND', `文件导入回执不存在：#${input.batch_id}`);
      }
      if (this.repository.getFrozenReceipt(input.batch_id)) {
        throw new MappingRevisionServiceError(
          'MAPREV_RECEIPT_ALREADY_FROZEN',
          `文件导入回执 #${input.batch_id} 已冻结映射计划，不允许覆盖`,
        );
      }
      const frozenAt = nowIso();
      this.repository.insertFrozenReceipt({
        batch_id: input.batch_id,
        idempotency_key: input.idempotency_key,
        request_sha256: requestHash,
        mapping_scope: 'LEGACY_UNSCOPED',
        profile_id: null,
        profile_version: null,
        mapping_revision: null,
        mapping_snapshot_sha256: null,
        template_id: null,
        template_version: null,
        mapping_plan_json: stableMappingJson(snapshot),
        mapping_plan_sha256: planHash,
        auto_apply_count: snapshot.summary.auto_apply,
        needs_confirmation_count: snapshot.summary.needs_confirmation,
        blocked_count: snapshot.summary.blocked,
        rule_approved_by_user_id: null,
        rule_approved_by_name: null,
        operator_user_id: actor.userId,
        operator_name: actor.operatorName,
        frozen_at: frozenAt,
      });
      this.auditSink.write({
        actionCode: 'MAPPING_RECEIPT_FROZEN',
        targetType: 'historian_import_receipt',
        targetId: String(input.batch_id),
        actor,
        detail: {
          batch_id: input.batch_id,
          mapping_scope: 'LEGACY_UNSCOPED',
          mapping_plan_sha256: planHash,
          summary: snapshot.summary,
        },
      });
      const stored = this.repository.getFrozenReceipt(input.batch_id);
      if (!stored) {
        throw new MappingRevisionServiceError('MAPREV_RECEIPT_FREEZE_FAILED', '映射计划冻结后未能回读');
      }
      return this.repository.frozenReceiptView(stored, false);
    });
  }

  /** v60：按作用域枚举列出冻结回执（只读）。存在的意义见仓储层
   *  `listFrozenReceiptsByScope` 注释——LEGACY_UNSCOPED 回执没有 profile 三元组，
   *  必须留一条不依赖 profile 的检索路径，否则"无作用域"事实虽落库仍等于不可见。 */
  listReceiptsByScope(scope: MappingScope, limit = 200): FrozenMappingReceipt[] {
    this.repository.assertSchema();
    return this.repository.listFrozenReceiptsByScope(scope, limit)
      .map(row => this.repository.frozenReceiptView(row, false));
  }

  backfillSelectedReceipts(raw: unknown, rawActor: MappingRevisionActor): MappingBackfillResult {
    this.repository.assertSchema();
    const input = parseInput(BackfillSelectedReceiptsSchema, raw);
    const actor = parseInput(ActorSchema, rawActor);
    const selectedReceiptIds = [...input.selected_receipt_ids].sort((a, b) => a - b);
    const requestHash = mappingSha256({
      operation: 'BACKFILL_SELECTED_RECEIPTS',
      profile_id: input.profile_id,
      profile_version: input.profile_version,
      mapping_revision: input.mapping_revision,
      selected_receipt_ids: selectedReceiptIds,
    });
    const replay = this.repository.findBackfillByIdempotency(input.idempotency_key);
    if (replay) {
      if (replay.request_sha256 !== requestHash || replay.actor_user_id !== actor.userId) {
        throw new MappingRevisionServiceError(
          'MAPREV_IDEMPOTENCY_CONFLICT',
          '同一 idempotency_key 已用于其他映射回灌请求',
        );
      }
      return { ...this.repository.parseBackfillResult(replay.result_json), idempotent: true };
    }

    return this.repository.transaction(() => {
      const profile = this.repository.getProfile(input.profile_id, input.profile_version);
      if (!profile) {
        throw new MappingRevisionServiceError(
          'MAPREV_PROFILE_NOT_FOUND',
          `来源档案不存在：${input.profile_id}@${input.profile_version}`,
        );
      }
      const revision = this.repository.getRevision(
        input.profile_id,
        input.profile_version,
        input.mapping_revision,
      );
      if (!revision || revision.status !== 'approved') {
        throw new MappingRevisionServiceError('MAPREV_REVISION_NOT_APPROVED', '目标映射 revision 不存在或未审批');
      }
      if (!this.repository.getGovernance(input.profile_id, input.profile_version, input.mapping_revision)) {
        throw new MappingRevisionServiceError('MAPREV_GOVERNANCE_REQUIRED', '目标映射 revision 缺少治理事实');
      }
      const receiptRows = this.repository.getFrozenReceipts(selectedReceiptIds);
      if (receiptRows.length !== selectedReceiptIds.length) {
        const found = new Set(receiptRows.map(receipt => receipt.batch_id));
        const missing = selectedReceiptIds.filter(batchId => !found.has(batchId));
        throw new MappingRevisionServiceError(
          'MAPREV_RECEIPT_NOT_FROZEN',
          `以下文件导入回执尚未冻结映射计划：${missing.join(', ')}`,
        );
      }
      const receiptPlans = new Map<number, AutomaticMappingPlan>();
      for (const receipt of receiptRows) {
        // v60：LEGACY_UNSCOPED 回执没有 profile 三元组（皆为 NULL），必然命中下面的
        // 不等式判断——这里显式判 mapping_scope 只是让 TS 也能确认窄化到 SCOPED，
        // 不改变运行期语义（原本 profile_id 不等式已能拦下 legacy 回执）。
        if (receipt.mapping_scope !== 'SCOPED'
          || receipt.profile_id !== input.profile_id || receipt.profile_version !== input.profile_version) {
          throw new MappingRevisionServiceError(
            'MAPREV_RECEIPT_SCOPE_CONFLICT',
            `文件导入回执 #${receipt.batch_id} 不属于目标来源档案版本（或为无作用域回执，无法参与安全回灌）`,
          );
        }
        const view = this.repository.frozenReceiptView(receipt, false);
        receiptPlans.set(receipt.batch_id, view.mapping_plan as AutomaticMappingPlan);
      }

      const mappings = this.repository.readMappings(
        input.profile_id,
        input.profile_version,
        input.mapping_revision,
      );
      if (mappingSha256({
        profile_id: input.profile_id,
        profile_version: input.profile_version,
        process_code: profile.process_code,
        mappings: mappings.map(mapping => ({
          raw_tag: mapping.raw_tag,
          raw_tag_normalized: mapping.raw_tag_normalized,
          field_code: mapping.field_code,
          scale_factor: mapping.scale_factor,
          offset_value: mapping.offset_value,
          source_unit: mapping.source_unit,
          target_unit: mapping.target_unit,
          legacy_mapping_id: mapping.legacy_mapping_id,
        })),
      }) !== revision.snapshot_sha256) {
        throw new MappingRevisionServiceError('MAPREV_SNAPSHOT_CORRUPT', '目标映射 revision 快照 hash 校验失败');
      }
      const mappingByTag = new Map(mappings.map(mapping => [mapping.raw_tag_normalized, mapping]));
      const rows = this.repository.readUnmappedRows(selectedReceiptIds);
      const operationId = crypto.randomUUID();
      const completedAt = nowIso();
      const exceptions = exceptionCounts();
      let matchedRows = 0;
      let insertedRows = 0;

      const recordException = (
        row: (typeof rows)[number],
        exceptionType: MappingExceptionType,
        conflictKind: MappingExceptionConflictKind,
        detail: {
          field_code?: string | null;
          existing_sample_id?: number | null;
          existing_value?: number | null;
          source_unit?: string | null;
          target_unit?: string | null;
          evidence: Record<string, unknown>;
        },
      ): void => {
        const evidence = {
          import_batch_id: row.batch_id,
          unmapped_row_id: row.id,
          raw_tag: row.tag_name,
          sampled_at: row.sampled_at,
          candidate_value: row.value,
          mapping_revision: input.mapping_revision,
          conflict_kind: conflictKind,
          ...detail.evidence,
        };
        this.repository.insertException({
          exception_id: crypto.randomUUID(),
          operation_id: operationId,
          import_batch_id: row.batch_id,
          unmapped_row_id: row.id,
          exception_type: exceptionType,
          conflict_kind: conflictKind,
          raw_tag: row.tag_name,
          raw_tag_normalized: normalizeMappingRawTag(row.tag_name),
          field_code: detail.field_code ?? null,
          sampled_at: row.sampled_at,
          candidate_value: row.value,
          existing_sample_id: detail.existing_sample_id ?? null,
          existing_value: detail.existing_value ?? null,
          source_unit: detail.source_unit ?? null,
          target_unit: detail.target_unit ?? null,
          evidence,
          evidence_sha256: mappingSha256(evidence),
          created_by_user_id: actor.userId,
          created_by_name: actor.operatorName,
          created_at: completedAt,
        });
        exceptions.total++;
        exceptions.by_type[exceptionType]++;
        exceptions.by_conflict_kind[conflictKind] =
          (exceptions.by_conflict_kind[conflictKind] ?? 0) + 1;
      };

      for (const row of rows) {
        const normalizedTag = normalizeMappingRawTag(row.tag_name);
        const mapping = mappingByTag.get(normalizedTag);
        if (!mapping) {
          recordException(row, 'UNMAPPED_TAG', 'NO_APPROVED_MAPPING', {
            evidence: { reason: '目标 revision 不含该来源位号的已审批精确映射' },
          });
          continue;
        }
        matchedRows++;
        const plan = receiptPlans.get(row.batch_id) as AutomaticMappingPlan;
        const sourceDecisions = plan.decisions.filter(
          decision => normalizeMappingRawTag(decision.raw_tag) === normalizedTag,
        );
        if (sourceDecisions.length > 1) {
          recordException(row, 'AMBIGUOUS_MATCH', 'AMBIGUOUS_PLAN_DECISION', {
            field_code: mapping.field_code,
            source_unit: mapping.source_unit,
            target_unit: mapping.target_unit,
            evidence: { decision_count: sourceDecisions.length },
          });
          continue;
        }
        const sourceDecision: AutomaticMappingDecision | undefined = sourceDecisions[0];
        if (mapping.source_unit) {
          if (!sourceDecision?.source_unit) {
            recordException(row, 'UNIT_CONFLICT', 'SOURCE_UNIT_MISSING', {
              field_code: mapping.field_code,
              source_unit: null,
              target_unit: mapping.target_unit,
              evidence: { expected_source_unit: mapping.source_unit },
            });
            continue;
          }
          if (normalizeMappingUnit(sourceDecision.source_unit) !== normalizeMappingUnit(mapping.source_unit)) {
            recordException(row, 'UNIT_CONFLICT', 'SOURCE_UNIT_MISMATCH', {
              field_code: mapping.field_code,
              source_unit: sourceDecision.source_unit,
              target_unit: mapping.target_unit,
              evidence: { expected_source_unit: mapping.source_unit },
            });
            continue;
          }
        }
        const field = this.repository.readTargetField(mapping.field_code, profile.process_code);
        if (!field) {
          recordException(row, 'UNMAPPED_TAG', 'TARGET_FIELD_NOT_FOUND', {
            field_code: mapping.field_code,
            source_unit: sourceDecision?.source_unit ?? null,
            target_unit: mapping.target_unit,
            evidence: { reason: '目标字段已不存在' },
          });
          continue;
        }
        if (field.process_code !== null && field.process_code !== profile.process_code) {
          recordException(row, 'PROCESS_CONFLICT', 'TARGET_FIELD_PROCESS_CONFLICT', {
            field_code: mapping.field_code,
            source_unit: sourceDecision?.source_unit ?? null,
            target_unit: mapping.target_unit,
            evidence: { target_process_code: field.process_code, expected_process_code: profile.process_code },
          });
          continue;
        }
        if (field.bound_to_process !== 1) {
          recordException(row, 'UNBOUND_FIELD', 'TARGET_FIELD_UNBOUND', {
            field_code: mapping.field_code,
            source_unit: sourceDecision?.source_unit ?? null,
            target_unit: mapping.target_unit,
            evidence: { process_code: profile.process_code },
          });
          continue;
        }
        if (mapping.target_unit && field.unit
          && normalizeMappingUnit(mapping.target_unit) !== normalizeMappingUnit(field.unit)) {
          recordException(row, 'UNIT_CONFLICT', 'TARGET_UNIT_MISMATCH', {
            field_code: mapping.field_code,
            source_unit: sourceDecision?.source_unit ?? null,
            target_unit: mapping.target_unit,
            evidence: { field_unit: field.unit },
          });
          continue;
        }
        const convertedValue = row.value * mapping.scale_factor + mapping.offset_value;
        if (!Number.isFinite(convertedValue)) {
          recordException(row, 'UNIT_CONFLICT', 'NON_FINITE_CONVERSION', {
            field_code: mapping.field_code,
            source_unit: sourceDecision?.source_unit ?? null,
            target_unit: mapping.target_unit,
            evidence: { scale_factor: mapping.scale_factor, offset_value: mapping.offset_value },
          });
          continue;
        }
        const existing = this.repository.findSample(mapping.field_code, row.sampled_at);
        if (existing) {
          const sameValue = Object.is(existing.value, convertedValue) || existing.value === convertedValue;
          recordException(
            row,
            'DUPLICATE_CONFLICT',
            sameValue ? 'DUPLICATE_SAME_VALUE' : 'DUPLICATE_DIFFERENT_VALUE',
            {
              field_code: mapping.field_code,
              existing_sample_id: existing.id,
              existing_value: existing.value,
              source_unit: sourceDecision?.source_unit ?? null,
              target_unit: mapping.target_unit,
              evidence: {
                existing_batch_id: existing.batch_id,
                converted_value: convertedValue,
                values_equal: sameValue,
              },
            },
          );
          continue;
        }
        this.repository.insertSample({
          batch_id: row.batch_id,
          field_code: mapping.field_code,
          sampled_at: row.sampled_at,
          value: convertedValue,
        });
        this.repository.deleteUnmappedRow(row.id);
        insertedRows++;
      }

      const remainingRows = this.repository.countUnmappedRows(selectedReceiptIds);
      const resultBody = {
        operation_id: operationId,
        profile_id: input.profile_id,
        profile_version: input.profile_version,
        mapping_revision: input.mapping_revision,
        mapping_snapshot_sha256: revision.snapshot_sha256,
        selected_receipt_ids: selectedReceiptIds,
        rows_examined: rows.length,
        matched_rows: matchedRows,
        inserted_rows: insertedRows,
        remaining_rows: remainingRows,
        exceptions,
        completed_at: completedAt,
      };
      const resultSha = mappingSha256(resultBody);
      const result: MappingBackfillResult = {
        ...resultBody,
        result_sha256: resultSha,
        idempotent: false,
      };
      this.repository.insertBackfillOperation({
        operation_id: operationId,
        idempotency_key: input.idempotency_key,
        request_sha256: requestHash,
        profile_id: input.profile_id,
        profile_version: input.profile_version,
        mapping_revision: input.mapping_revision,
        mapping_snapshot_sha256: revision.snapshot_sha256,
        selected_receipt_ids: selectedReceiptIds,
        selected_receipts_sha256: mappingSha256(selectedReceiptIds),
        actor_user_id: actor.userId,
        actor_name: actor.operatorName,
        result,
        result_sha256: resultSha,
        completed_at: completedAt,
      });
      this.auditSink.write({
        actionCode: 'MAPPING_BACKFILL_COMPLETED',
        targetType: 'mapping_backfill_operation',
        targetId: operationId,
        actor,
        detail: {
          profile_id: input.profile_id,
          profile_version: input.profile_version,
          mapping_revision: input.mapping_revision,
          mapping_snapshot_sha256: revision.snapshot_sha256,
          selected_receipt_ids: selectedReceiptIds,
          rows_examined: rows.length,
          matched_rows: matchedRows,
          inserted_rows: insertedRows,
          remaining_rows: remainingRows,
          exceptions,
          result_sha256: resultSha,
        },
      });
      return result;
    });
  }
}
