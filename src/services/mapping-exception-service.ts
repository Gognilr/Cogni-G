import { z } from 'zod';
import type { AutomaticMappingPlan } from '../shared/types/automatic-mapping';
import { validateAutomaticMappingPlan } from './mapping-revision-service';
import {
  SourceProfileService,
  type PublishedMappingRevision,
} from './source-profile-service';
import {
  MappingRevisionRepository,
  mappingSha256,
  normalizeMappingRawTag,
} from '../repositories/mapping-revision-repository';
import {
  MappingExceptionRepository,
  MappingExceptionRepositoryError,
} from '../repositories/mapping-exception-repository';
import type {
  MappingExceptionAuditSink,
  MappingExceptionCandidate,
  MappingExceptionView,
  ProposedMappingRule,
} from '../shared/types/mapping-exception';
import type { MappingExceptionType } from '../shared/types/mapping-revision';

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/;
const SHA256 = /^[0-9a-f]{64}$/i;
const ExceptionTypeSchema = z.enum([
  'UNMAPPED_TAG',
  'AMBIGUOUS_MATCH',
  'UNIT_CONFLICT',
  'PROCESS_CONFLICT',
  'UNBOUND_FIELD',
  'TEMPLATE_DRIFT',
  'DUPLICATE_CONFLICT',
]);
const SourceKindSchema = z.enum(['BACKFILL', 'DCS', 'LIMS']);
const StatusSchema = z.enum(['OPEN', 'ASSIGNED', 'PENDING_APPROVAL', 'RESOLVED', 'REJECTED']);
const ActorSchema = z.object({
  userId: z.number().int().positive(),
  operatorName: z.string().trim().min(1).max(128),
}).strict();
const CandidateSchema = z.object({
  field_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  field_name: z.string().trim().min(1).max(256),
  field_unit: z.string().trim().min(1).max(64).nullable(),
  field_process_code: z.string().trim().min(1).max(128).nullable(),
  recommended_reason: z.string().trim().min(1).max(1000),
  conflict_reasons: z.array(z.string().trim().min(1).max(500)).max(10),
}).strict();

export const MappingExceptionListSchema = z.object({
  import_batch_id: z.number().int().positive().optional(),
  source_kind: SourceKindSchema.optional(),
  status: StatusSchema.optional(),
  exception_type: ExceptionTypeSchema.optional(),
  profile_id: z.string().uuid().optional(),
  assigned_to_me: z.boolean().optional(),
  unresolved_only: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
}).strict().optional();

export const MappingExceptionGetSchema = z.object({
  exception_id: z.string().uuid(),
}).strict();

export const MaterializeReceiptExceptionsSchema = z.object({
  import_batch_id: z.number().int().positive(),
}).strict();

export const SubmitMappingExceptionSchema = z.object({
  source_kind: z.enum(['DCS', 'LIMS']),
  source_reference: z.string().trim().min(1).max(512),
  import_batch_id: z.number().int().positive().nullable().optional(),
  profile_id: z.string().uuid().nullable().optional(),
  profile_version: z.number().int().positive().nullable().optional(),
  process_code: z.string().trim().min(1).max(128).regex(IDENTIFIER).nullable().optional(),
  exception_type: ExceptionTypeSchema,
  conflict_kind: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  raw_tag: z.string().trim().min(1).max(256),
  sampled_at: z.string().datetime().nullable().optional(),
  candidate_value: z.number().finite().nullable().optional(),
  source_unit: z.string().trim().min(1).max(64).nullable().optional(),
  candidates: z.array(CandidateSchema).max(3),
  reason: z.string().trim().min(1).max(2000),
}).strict().superRefine((value, ctx) => {
  if ((value.profile_id === null || value.profile_id === undefined)
    !== (value.profile_version === null || value.profile_version === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'profile_id/profile_version 必须同时提供或同时为空' });
  }
  if (value.source_kind === 'DCS' && !value.import_batch_id) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['import_batch_id'], message: 'DCS 例外必须绑定文件导入回执' });
  }
});

export const AssignMappingExceptionSchema = z.object({
  exception_id: z.string().uuid(),
  expected_row_revision: z.number().int().positive(),
  assigned_to_user_id: z.number().int().positive(),
  assigned_to_name: z.string().trim().min(1).max(128),
  note: z.string().trim().min(1).max(1000),
}).strict();

export const ProposeMappingRuleSchema = z.object({
  exception_id: z.string().uuid(),
  expected_row_revision: z.number().int().positive(),
  field_code: z.string().trim().min(1).max(128).regex(IDENTIFIER),
  scale_factor: z.number().finite(),
  offset_value: z.number().finite(),
  source_unit: z.string().trim().min(1).max(64).nullable().optional(),
  target_unit: z.string().trim().min(1).max(64).nullable().optional(),
  resolution_note: z.string().trim().min(1).max(2000),
}).strict();

export const PreviewExceptionRuleImpactSchema = z.object({
  exception_id: z.string().uuid(),
  expected_row_revision: z.number().int().positive(),
}).strict();

export const ApproveExceptionRuleSchema = z.object({
  exception_id: z.string().uuid(),
  expected_row_revision: z.number().int().positive(),
  idempotency_key: z.string().trim().regex(IDEMPOTENCY_KEY),
  expected_mapping_revision: z.number().int().nonnegative(),
  expected_impact_scope_sha256: z.string().trim().regex(SHA256).toLowerCase(),
  change_summary: z.string().trim().min(1).max(1000),
  approval_reason: z.string().trim().min(1).max(2000),
}).strict();

export const FinishMappingExceptionSchema = z.object({
  exception_id: z.string().uuid(),
  expected_row_revision: z.number().int().positive(),
  resolution_note: z.string().trim().min(1).max(2000),
  outcome: z.enum(['RESOLVED', 'REJECTED']),
}).strict();

export interface MappingExceptionActor {
  userId: number;
  operatorName: string;
}

export class MappingExceptionServiceError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'MappingExceptionServiceError';
  }
}

function parseInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new MappingExceptionServiceError(
      'MAPEXC_INPUT_INVALID',
      parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('；'),
    );
  }
  return parsed.data;
}

function nowIso(): string {
  return new Date().toISOString();
}

function mapReasonToType(reason: string): MappingExceptionType {
  if (reason === 'UNIT_CONFLICT' || reason === 'DIMENSION_CONFLICT') return 'UNIT_CONFLICT';
  if (reason === 'PROCESS_CONFLICT') return 'PROCESS_CONFLICT';
  if (reason === 'UNBOUND_FIELD') return 'UNBOUND_FIELD';
  if (reason === 'SOURCE_PROFILE_STRONG_FINGERPRINT_REQUIRED') return 'TEMPLATE_DRIFT';
  if (reason === 'DUPLICATE_RAW_TAG') return 'DUPLICATE_CONFLICT';
  if (reason === 'AMBIGUOUS_MATCH' || reason === 'DETERMINISTIC_RULE_CONFLICT') return 'AMBIGUOUS_MATCH';
  return 'UNMAPPED_TAG';
}

function candidatesOf(decision: AutomaticMappingPlan['decisions'][number]): MappingExceptionCandidate[] {
  return decision.candidates.slice(0, 3).map(candidate => ({
    field_code: candidate.field_code,
    field_name: candidate.field_name,
    field_unit: candidate.field_unit,
    field_process_code: candidate.field_process_code,
    recommended_reason: candidate.recommended_reason,
    conflict_reasons: candidate.conflicts.map(conflict => conflict.message).slice(0, 10),
  }));
}

export class MappingExceptionService {
  constructor(
    private readonly repository: MappingExceptionRepository,
    private readonly revisionRepository: MappingRevisionRepository,
    private readonly sourceProfileService: SourceProfileService,
    private readonly auditSink: MappingExceptionAuditSink,
  ) {
    if (!repository || !revisionRepository || !sourceProfileService) {
      throw new MappingExceptionServiceError('MAPEXC_SCHEMA_NOT_READY', '映射例外服务依赖未配置');
    }
    if (!auditSink || typeof auditSink.write !== 'function') {
      throw new MappingExceptionServiceError('MAPEXC_AUDIT_REQUIRED', '映射例外写操作必须配置同步审计');
    }
  }

  list(raw: unknown, rawActor: MappingExceptionActor): MappingExceptionView[] {
    const input = parseInput(MappingExceptionListSchema, raw) ?? {};
    const actor = parseInput(ActorSchema, rawActor);
    return this.translate(() => this.repository.list({
      import_batch_id: input.import_batch_id,
      source_kind: input.source_kind,
      status: input.status,
      exception_type: input.exception_type,
      profile_id: input.profile_id,
      assigned_to_user_id: input.assigned_to_me ? actor.userId : undefined,
      unresolved_only: input.unresolved_only ?? true,
      limit: input.limit ?? 100,
    }));
  }

  get(raw: unknown): MappingExceptionView {
    const input = parseInput(MappingExceptionGetSchema, raw);
    const result = this.translate(() => this.repository.get(input.exception_id));
    if (!result) throw new MappingExceptionServiceError('MAPEXC_NOT_FOUND', `映射例外不存在：${input.exception_id}`);
    return result;
  }

  materializeReceipt(raw: unknown, rawActor: MappingExceptionActor): {
    created: number;
    existing: number;
    exceptions: MappingExceptionView[];
  } {
    const input = parseInput(MaterializeReceiptExceptionsSchema, raw);
    const actor = parseInput(ActorSchema, rawActor);
    return this.translate(() => this.repository.transaction(() => {
      const frozen = this.repository.getFrozenPlan(input.import_batch_id);
      if (!frozen) {
        throw new MappingExceptionServiceError(
          'MAPEXC_RECEIPT_NOT_FROZEN',
          `文件导入回执 #${input.import_batch_id} 尚未冻结映射计划`,
        );
      }
      let rawPlan: unknown;
      try {
        rawPlan = JSON.parse(frozen.mapping_plan_json);
      } catch {
        throw new MappingExceptionServiceError('MAPEXC_PLAN_CORRUPT', '冻结映射计划 JSON 已损坏');
      }
      if (mappingSha256(rawPlan) !== frozen.mapping_plan_sha256) {
        throw new MappingExceptionServiceError('MAPEXC_PLAN_CORRUPT', '冻结映射计划 hash 校验失败');
      }
      let plan: AutomaticMappingPlan | null = null;
      if (frozen.mapping_scope === 'SCOPED') {
        try {
          plan = validateAutomaticMappingPlan(rawPlan);
        } catch {
          throw new MappingExceptionServiceError(
            'MAPEXC_PLAN_CORRUPT',
            '冻结映射计划结构或内部汇总校验失败',
          );
        }
      }
      const profile = frozen.profile_id && frozen.profile_version
        ? this.repository.getProfile(frozen.profile_id, frozen.profile_version)
        : null;
      const unmapped = this.repository.listUnmappedTags(input.import_batch_id);
      const decisions = frozen.mapping_scope === 'SCOPED'
        ? (plan as AutomaticMappingPlan).decisions.filter(decision => decision.disposition !== 'AUTO_APPLY')
        : [];
      const decisionByTag = new Map(decisions.map(decision => [normalizeMappingRawTag(decision.raw_tag), decision]));
      let created = 0;
      let existing = 0;
      const exceptions: MappingExceptionView[] = [];
      for (const row of unmapped) {
        const normalized = normalizeMappingRawTag(row.raw_tag);
        const decision = decisionByTag.get(normalized);
        const exceptionType = decision ? mapReasonToType(decision.reason.code) : 'UNMAPPED_TAG';
        const evidence = {
          source: 'FROZEN_MAPPING_PLAN',
          import_batch_id: input.import_batch_id,
          mapping_plan_sha256: frozen.mapping_plan_sha256,
          row_count: row.row_count,
          decision: decision ?? null,
        };
        const result = this.repository.insert({
          fingerprint_sha256: mappingSha256({
            source_kind: 'DCS',
            import_batch_id: input.import_batch_id,
            raw_tag_normalized: normalized,
            exception_type: exceptionType,
            mapping_plan_sha256: frozen.mapping_plan_sha256,
          }),
          import_batch_id: input.import_batch_id,
          source_kind: 'DCS',
          profile_id: frozen.profile_id,
          profile_version: frozen.profile_version,
          process_code: profile?.process_code ?? null,
          exception_type: exceptionType,
          conflict_kind: decision?.reason.code ?? 'NO_APPROVED_MAPPING',
          raw_tag: row.raw_tag,
          raw_tag_normalized: normalized,
          field_code: decision?.candidates[0]?.field_code ?? null,
          sampled_at: row.sampled_at,
          candidate_value: row.candidate_value,
          source_unit: decision?.source_unit ?? null,
          target_unit: decision?.candidates[0]?.field_unit ?? null,
          candidates: decision ? candidatesOf(decision) : [],
          evidence,
          actor,
          created_at: nowIso(),
        });
        if (result.idempotent) existing++; else {
          created++;
          this.auditSink.write({
            actionCode: 'MAPPING_EXCEPTION_MATERIALIZED',
            targetType: 'mapping_exception',
            targetId: result.view.exception_id,
            actor,
            detail: {
              import_batch_id: input.import_batch_id,
              exception_type: exceptionType,
              evidence_sha256: result.view.evidence_sha256,
            },
          });
        }
        exceptions.push(result.view);
      }
      return { created, existing, exceptions };
    }));
  }

  submit(raw: unknown, rawActor: MappingExceptionActor): {
    exception: MappingExceptionView;
    idempotent: boolean;
  } {
    const input = parseInput(SubmitMappingExceptionSchema, raw);
    const actor = parseInput(ActorSchema, rawActor);
    return this.translate(() => this.repository.transaction(() => {
      const normalized = normalizeMappingRawTag(input.raw_tag);
      const evidence = {
        source: 'HUMAN_SUBMISSION',
        source_reference: input.source_reference,
        reason: input.reason,
      };
      const result = this.repository.insert({
        fingerprint_sha256: mappingSha256({
          source_kind: input.source_kind,
          source_reference: input.source_reference,
          import_batch_id: input.import_batch_id ?? null,
          raw_tag_normalized: normalized,
          exception_type: input.exception_type,
          conflict_kind: input.conflict_kind,
        }),
        import_batch_id: input.import_batch_id ?? null,
        source_kind: input.source_kind,
        profile_id: input.profile_id ?? null,
        profile_version: input.profile_version ?? null,
        process_code: input.process_code ?? null,
        exception_type: input.exception_type,
        conflict_kind: input.conflict_kind,
        raw_tag: input.raw_tag,
        raw_tag_normalized: normalized,
        field_code: input.candidates[0]?.field_code ?? null,
        sampled_at: input.sampled_at ?? null,
        candidate_value: input.candidate_value ?? null,
        source_unit: input.source_unit ?? null,
        target_unit: input.candidates[0]?.field_unit ?? null,
        candidates: input.candidates,
        evidence,
        actor,
        created_at: nowIso(),
      });
      if (!result.idempotent) {
        this.auditSink.write({
          actionCode: 'MAPPING_EXCEPTION_SUBMITTED',
          targetType: 'mapping_exception',
          targetId: result.view.exception_id,
          actor,
          detail: {
            source_kind: input.source_kind,
            exception_type: input.exception_type,
            source_reference: input.source_reference,
            evidence_sha256: result.view.evidence_sha256,
          },
        });
      }
      return { exception: result.view, idempotent: result.idempotent };
    }));
  }

  assign(raw: unknown, rawActor: MappingExceptionActor): MappingExceptionView {
    const input = parseInput(AssignMappingExceptionSchema, raw);
    const actor = parseInput(ActorSchema, rawActor);
    return this.translate(() => this.repository.transaction(() => {
      const updated = this.repository.assign({ ...input, updated_at: nowIso() });
      this.auditSink.write({
        actionCode: 'MAPPING_EXCEPTION_ASSIGNED',
        targetType: 'mapping_exception',
        targetId: updated.exception_id,
        actor,
        detail: {
          assigned_to_user_id: input.assigned_to_user_id,
          assigned_to_name: input.assigned_to_name,
          note: input.note,
          row_revision: updated.row_revision,
        },
      });
      return updated;
    }));
  }

  proposeRule(raw: unknown, rawActor: MappingExceptionActor): MappingExceptionView {
    const input = parseInput(ProposeMappingRuleSchema, raw);
    const actor = parseInput(ActorSchema, rawActor);
    return this.translate(() => this.repository.transaction(() => {
      const current = this.requireCurrent(input.exception_id, input.expected_row_revision);
      if (!current.profile_id || !current.profile_version || !current.process_code) {
        throw new MappingExceptionServiceError(
          'MAPEXC_PROFILE_REQUIRED',
          '形成待审批规则前必须先确定来源档案和工艺作用域',
        );
      }
      const field = this.repository.targetField(input.field_code, current.process_code);
      if (!field) throw new MappingExceptionServiceError('MAPEXC_FIELD_NOT_FOUND', `字段不存在：${input.field_code}`);
      if (field.process_code !== null && field.process_code !== current.process_code) {
        throw new MappingExceptionServiceError('MAPEXC_PROCESS_CONFLICT', '目标字段属于其他工艺');
      }
      if (field.bound_to_process !== 1) {
        throw new MappingExceptionServiceError('MAPEXC_FIELD_UNBOUND', '目标字段尚未绑定当前工艺图谱');
      }
      if (input.target_unit && field.unit && input.target_unit.toLowerCase() !== field.unit.toLowerCase()) {
        throw new MappingExceptionServiceError('MAPEXC_UNIT_CONFLICT', '目标单位与字段字典单位不一致');
      }
      const proposedRule: ProposedMappingRule = {
        raw_tag: current.raw_tag,
        field_code: input.field_code,
        scale_factor: input.scale_factor,
        offset_value: input.offset_value,
        source_unit: input.source_unit ?? null,
        target_unit: input.target_unit ?? field.unit,
      };
      const updated = this.repository.proposeRule({
        exception_id: input.exception_id,
        expected_row_revision: input.expected_row_revision,
        proposed_rule: proposedRule,
        resolution_note: input.resolution_note,
        updated_at: nowIso(),
      });
      this.auditSink.write({
        actionCode: 'MAPPING_EXCEPTION_RULE_PROPOSED',
        targetType: 'mapping_exception',
        targetId: updated.exception_id,
        actor,
        detail: {
          proposed_rule: proposedRule,
          row_revision: updated.row_revision,
        },
      });
      return updated;
    }));
  }

  previewRuleImpact(raw: unknown): {
    impact_scope: ReturnType<MappingRevisionRepository['previewImpact']>['impact_scope'];
    impact_scope_sha256: string;
    mapping_count: number;
  } {
    const input = parseInput(PreviewExceptionRuleImpactSchema, raw);
    const current = this.requireCurrent(input.exception_id, input.expected_row_revision);
    const publication = this.publicationFor(current);
    const preview = this.revisionRepository.previewImpact({
      profile_id: publication.profile_id,
      profile_version: publication.profile_version,
      expected_mapping_revision: publication.expected_mapping_revision,
      proposed_mappings: publication.mappings.map(mapping => ({
        ...mapping,
        raw_tag_normalized: normalizeMappingRawTag(mapping.raw_tag),
        legacy_mapping_id: null,
      })),
    });
    return { ...preview, mapping_count: publication.mappings.length };
  }

  approveRule(raw: unknown, rawActor: MappingExceptionActor): {
    exception: MappingExceptionView;
    published: PublishedMappingRevision;
  } {
    const input = parseInput(ApproveExceptionRuleSchema, raw);
    const actor = parseInput(ActorSchema, rawActor);
    return this.translate(() => this.repository.transaction(() => {
      const current = this.requireCurrent(input.exception_id, input.expected_row_revision);
      const publication = this.publicationFor(current);
      if (publication.expected_mapping_revision !== input.expected_mapping_revision) {
        throw new MappingExceptionServiceError(
          'MAPEXC_MAPPING_REVISION_CONFLICT',
          `当前映射 revision 已变更（current=${publication.expected_mapping_revision}）`,
        );
      }
      const published = this.sourceProfileService.publishMappingRevision({
        idempotency_key: input.idempotency_key,
        profile_id: publication.profile_id,
        profile_version: publication.profile_version,
        process_code: publication.process_code,
        expected_mapping_revision: input.expected_mapping_revision,
        mappings: publication.mappings,
        governance: {
          change_summary: input.change_summary,
          approval_reason: input.approval_reason,
          expected_impact_scope_sha256: input.expected_impact_scope_sha256,
        },
      }, actor);
      const updated = this.repository.finish({
        exception_id: input.exception_id,
        expected_row_revision: input.expected_row_revision,
        status: 'RESOLVED',
        resolution_note: input.approval_reason,
        published_mapping_revision: published.mapping_revision,
        updated_at: nowIso(),
      });
      this.auditSink.write({
        actionCode: 'MAPPING_EXCEPTION_RULE_APPROVED',
        targetType: 'mapping_exception',
        targetId: updated.exception_id,
        actor,
        detail: {
          mapping_revision: published.mapping_revision,
          snapshot_sha256: published.snapshot_sha256,
          selected_receipt_ids: [],
          note: '规则发布不自动回灌；历史回执必须另行显式选择',
          row_revision: updated.row_revision,
        },
      });
      return { exception: updated, published };
    }));
  }

  finish(raw: unknown, rawActor: MappingExceptionActor): MappingExceptionView {
    const input = parseInput(FinishMappingExceptionSchema, raw);
    const actor = parseInput(ActorSchema, rawActor);
    return this.translate(() => this.repository.transaction(() => {
      this.requireCurrent(input.exception_id, input.expected_row_revision);
      const updated = this.repository.finish({
        exception_id: input.exception_id,
        expected_row_revision: input.expected_row_revision,
        status: input.outcome,
        resolution_note: input.resolution_note,
        published_mapping_revision: null,
        updated_at: nowIso(),
      });
      this.auditSink.write({
        actionCode: input.outcome === 'RESOLVED'
          ? 'MAPPING_EXCEPTION_RESOLVED'
          : 'MAPPING_EXCEPTION_REJECTED',
        targetType: 'mapping_exception',
        targetId: updated.exception_id,
        actor,
        detail: {
          resolution_note: input.resolution_note,
          rule_published: false,
          row_revision: updated.row_revision,
        },
      });
      return updated;
    }));
  }

  private requireCurrent(exceptionId: string, expectedRevision: number): MappingExceptionView {
    const current = this.repository.get(exceptionId);
    if (!current) throw new MappingExceptionServiceError('MAPEXC_NOT_FOUND', `映射例外不存在：${exceptionId}`);
    if (current.row_revision !== expectedRevision) {
      throw new MappingExceptionServiceError('MAPEXC_REVISION_CONFLICT', '映射例外已更新，请刷新后重试');
    }
    if (current.status === 'RESOLVED' || current.status === 'REJECTED') {
      throw new MappingExceptionServiceError('MAPEXC_TERMINAL', '终态映射例外不可再次修改');
    }
    return current;
  }

  private publicationFor(current: MappingExceptionView): {
    profile_id: string;
    profile_version: number;
    process_code: string;
    expected_mapping_revision: number;
    mappings: ProposedMappingRule[];
  } {
    if (current.status !== 'PENDING_APPROVAL' || !current.proposed_rule
      || !current.profile_id || !current.profile_version || !current.process_code) {
      throw new MappingExceptionServiceError('MAPEXC_RULE_NOT_PENDING', '映射例外没有待审批规则');
    }
    const profile = this.repository.getProfile(current.profile_id, current.profile_version);
    if (!profile || profile.status !== 'approved') {
      throw new MappingExceptionServiceError('MAPEXC_PROFILE_NOT_APPROVED', '来源档案不存在或未审批');
    }
    const mappings = this.repository.readMappings(
      current.profile_id,
      current.profile_version,
      profile.current_mapping_revision,
    );
    const normalized = normalizeMappingRawTag(current.proposed_rule.raw_tag);
    const merged = mappings
      .filter(mapping => normalizeMappingRawTag(mapping.raw_tag) !== normalized)
      .concat([current.proposed_rule])
      .sort((a, b) => normalizeMappingRawTag(a.raw_tag).localeCompare(normalizeMappingRawTag(b.raw_tag)));
    if (merged.length > 5000) {
      throw new MappingExceptionServiceError('MAPEXC_MAPPING_LIMIT_EXCEEDED', '映射 revision 超过 5000 条上限');
    }
    return {
      profile_id: current.profile_id,
      profile_version: current.profile_version,
      process_code: current.process_code,
      expected_mapping_revision: profile.current_mapping_revision,
      mappings: merged,
    };
  }

  private translate<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (error instanceof MappingExceptionRepositoryError) {
        throw new MappingExceptionServiceError(error.errorCode, error.message);
      }
      throw error;
    }
  }
}
