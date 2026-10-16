import path from 'path';
import { readColumnMappingChoices, writeColumnMappingChoice } from './column-mapping-choices';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { semanticHashRef } from '../shared/contracts/canonical-hash';
import { industrialQuantityService } from './industrial-quantity-service';
import type {
  AutomaticMappingDecision,
  AutomaticMappingPlan,
} from '../shared/types/automatic-mapping';
import {
  MappingRevisionService,
} from './mapping-revision-service';
import {
  SourceProfileService,
  type SourceProfileActor,
  type SourceProfileView,
} from './source-profile-service';
import { enqueueRebindJob, receiptBindingNow } from './historian-rebind-service';
import { readRawColumnPreview, normalizeRawTag } from './historian-raw-layer';

export interface OperatorMappingChoice {
  raw_tag: string;
  /** V6.8 B3 补：true = 操作员确认该列不导入；此时不得携带候选、单位或处理方式。 */
  skip?: boolean;
  /** V6.9 I0 / R31：true = 以后再说；本次不对应、不忽略，不得携带候选、单位或处理方式。 */
  defer?: boolean;
  candidate_index?: number;
  /** 无量纲字段（字段无规范单位且无物理量类别）可省略。 */
  source_unit?: string;
  unit_action?: 'DIRECT' | 'CONVERT';
}

export interface ConfirmOperatorMappingsInput {
  file_path: string;
  process_code: string;
  default_timezone: string;
  choices: OperatorMappingChoice[];
}

/** 一列的选择：候选字段（+ 来源单位与处理方式）/ 不导入 / 以后再说，三者恰选其一。 */
export const OperatorMappingChoiceSchema = z.object({
  raw_tag: z.string().trim().min(1).max(256),
  skip: z.boolean().optional(),
  /** V6.9 I0 / R31：「以后再说」——本次不对应、不忽略；原值随导入暂存，同格式文件上补确认后可重跑映射补进字段数据。 */
  defer: z.boolean().optional(),
  candidate_index: z.number().int().min(0).max(5000).optional(),
  source_unit: z.string().trim().min(1).max(64).optional(),
  unit_action: z.enum(['DIRECT', 'CONVERT']).optional(),
}).strict().superRefine((choice, ctx) => {
  if (choice.skip === true && choice.defer === true) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `列 ${choice.raw_tag} 不能同时选择不导入和以后再说` });
  } else if (choice.defer === true) {
    if (choice.candidate_index !== undefined || choice.source_unit !== undefined || choice.unit_action !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `列 ${choice.raw_tag} 已选择以后再说，不得同时携带候选或单位` });
    }
  } else if (choice.skip === true) {
    if (choice.candidate_index !== undefined || choice.source_unit !== undefined || choice.unit_action !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `列 ${choice.raw_tag} 已选择不导入，不得同时携带候选或单位` });
    }
  } else if (choice.candidate_index === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `列 ${choice.raw_tag} 必须选择候选字段或选择不导入` });
  }
});

export const ConfirmOperatorMappingsSchema = z.object({
  file_path: z.string().trim().min(1).max(4096),
  process_code: z.string().trim().min(1).max(128),
  default_timezone: z.string().trim().min(1).max(64),
  /** V6.9 F6：Excel 多工作表时，操作员在预览里选的那张表。 */
  sheet: z.union([z.string().trim().min(1).max(256), z.number().int().min(0).max(4096)]).optional(),
  choices: z.array(OperatorMappingChoiceSchema).min(1).max(5000),
}).strict();

/** V6.9 I3b（R34）：在回执上改一列的对应。 */
export const ChangeColumnMappingSchema = z.object({
  batch_id: z.number().int().positive(),
  choice: OperatorMappingChoiceSchema,
  /** 界面看到的映射版本；与当前不一致即拒绝（别人刚改过）。 */
  expected_mapping_revision: z.number().int().min(0).optional(),
  reason: z.string().trim().min(4).max(1_000).optional(),
}).strict();
export type ChangeColumnMappingInput = z.infer<typeof ChangeColumnMappingSchema>;

interface StoredMapping {
  raw_tag: string;
  raw_tag_normalized: string;
  field_code: string;
  scale_factor: number;
  offset_value: number;
  source_unit: string | null;
  target_unit: string | null;
  legacy_mapping_id: number | null;
  authority_rank: number;
  substitution_order: number;
}

export class OperatorMappingConfirmationError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'OperatorMappingConfirmationError';
  }
}

function normalizedTag(value: string): string {
  return value.normalize('NFKC').trim().toUpperCase();
}

function normalizedUnit(value: string | null | undefined): string {
  return String(value ?? '').trim().toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '');
}

function idempotencyPrefix(input: unknown, actor: SourceProfileActor, headerFingerprint: string): string {
  const identity = semanticHashRef('opmap.confirm', {
    actor: actor.userId,
    headerFingerprint,
    input,
  });
  return `operator-map.${identity}`;
}

function profileSourceCode(): string {
  return 'OPERATOR_FILE';
}

export class OperatorMappingConfirmationService {
  constructor(
    private readonly database: Database.Database,
    private readonly sourceProfiles: SourceProfileService,
    private readonly mappingRevisions: MappingRevisionService,
  ) {}

  confirm(
    input: ConfirmOperatorMappingsInput,
    plan: AutomaticMappingPlan,
    file: {
      fileName: string;
      processCode: string;
      adapterKind: 'csv' | 'excel' | 'json' | 'lims';
      layout: 'wide' | 'long' | 'table';
      headerRow: number;
      sheetName: string | null;
    },
    actor: SourceProfileActor,
  ): { mapping_revision: number; confirmed_columns: number; reused_columns: number; ignored_columns: number; deferred_columns: number } {
    if (!this.database) throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_SCHEMA_NOT_READY', '数据库连接不可用');
    if (!plan || plan.local_only !== true || plan.summary.disposition === 'BLOCKED') {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_PLAN_BLOCKED', '当前文件含阻断项，不能保存操作员映射');
    }
    const confirmationDecisions = plan.decisions.filter(item => item.disposition === 'NEEDS_CONFIRMATION');
    if (plan.summary.blocked !== 0 || confirmationDecisions.length === 0) {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_PLAN_INVALID', '当前文件没有可确认的映射候选');
    }
    if (input.process_code !== file.processCode
      || (plan.source_profile && input.process_code !== plan.source_profile.process_code)) {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_PROCESS_CONFLICT', '确认工艺与服务端映射计划不一致');
    }
    if (input.choices.length !== confirmationDecisions.length) {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_CHOICES_INCOMPLETE', '必须逐列确认所有待确认候选');
    }

    const decisionByTag = new Map(confirmationDecisions.map(item => [normalizedTag(item.raw_tag), item]));
    const choiceByTag = new Map<string, OperatorMappingChoice>();
    for (const choice of input.choices) {
      const key = normalizedTag(choice.raw_tag);
      if (choiceByTag.has(key) || !decisionByTag.has(key)) {
        throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_CHOICE_INVALID', '确认列与本次服务端计划不一致或重复');
      }
      choiceByTag.set(key, choice);
    }

    const selected: StoredMapping[] = [];
    const skipped: Array<{ raw_tag: string; raw_tag_normalized: string }> = [];
    let deferred = 0;
    for (const decision of confirmationDecisions) {
      const choice = choiceByTag.get(normalizedTag(decision.raw_tag));
      if (!choice) throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_CHOICES_INCOMPLETE', `缺少列 ${decision.raw_tag} 的确认`);
      if (choice.defer === true) { deferred += 1; continue; }
      if (choice.skip === true) {
        skipped.push({ raw_tag: decision.raw_tag, raw_tag_normalized: normalizedTag(decision.raw_tag) });
        continue;
      }
      selected.push(this.resolveMappedChoice(decision, choice));
    }

    const prefix = idempotencyPrefix(input, actor, plan.header_fingerprint_sha256);
    return this.database.transaction(() => {
      let profile = this.findSelectedProfile(plan);
      if (!profile) {
        profile = this.createAndPublishProfile(input, plan, file, actor, prefix);
      }
      if (profile.process_code !== input.process_code || profile.status !== 'approved') {
        throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_PROFILE_INVALID', '来源范围已变化或未处于已发布状态，请重新预览');
      }
      if (plan.source_profile
        && profile.current_mapping_revision !== plan.source_profile.current_mapping_revision) {
        throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_PROFILE_STALE', '映射版本已被其他人更新，请重新预览');
      }
      if (plan.source_profile && !plan.source_profile.header_fingerprint_sha256) {
        this.sourceProfiles.bindHeaderFingerprint({
          profile_id: profile.profile_id,
          version: profile.version,
          header_fingerprint_sha256: plan.header_fingerprint_sha256,
        }, actor);
      }

      const mappings = this.readCurrentMappings(profile);
      const byTag = new Map(mappings.map(mapping => [mapping.raw_tag_normalized, mapping]));
      for (const decision of plan.decisions) {
        if (decision.disposition !== 'AUTO_APPLY' || !decision.applied_mapping) continue;
        const key = normalizedTag(decision.raw_tag);
        if (byTag.has(key)) continue;
        const applied = decision.applied_mapping;
        const candidate = decision.candidates[0];
        if (!candidate || candidate.conflicts.length > 0 || !candidate.field_unit) {
          throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_AUTO_RULE_INVALID', `列 ${decision.raw_tag} 的既有规则无法安全固化`);
        }
        byTag.set(key, {
          raw_tag: decision.raw_tag,
          raw_tag_normalized: key,
          field_code: applied.field_code,
          scale_factor: applied.scale_factor,
          offset_value: applied.offset_value,
          source_unit: applied.source_unit,
          target_unit: applied.target_unit ?? candidate.field_unit,
          legacy_mapping_id: null,
          authority_rank: 1000,
          substitution_order: 0,
        });
      }
      for (const mapping of selected) byTag.set(mapping.raw_tag_normalized, mapping);
      if (byTag.size === 0) {
        throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_ALL_SKIPPED', '所有列都选择了不导入或以后再说，本次文件没有可导入的数据');
      }
      const previousIgnored = this.readIgnoredTags(profile);
      if (selected.length === 0) {
        // 只新增忽略、没有新映射：不另起 revision，忽略记录挂在当前 revision 上。
        this.writeIgnoredTags(profile, profile.current_mapping_revision, skipped, previousIgnored, byTag, actor);
        for (const item of skipped) writeColumnMappingChoice(this.database, profile.profile_id, profile.version, profile.current_mapping_revision, item.raw_tag_normalized, 'IGNORED');
        // V6.9 I3b：新忽略的列从已导入回执的未映射暂存里清掉（重算作业的暂存自检会发现并重建）
        if (skipped.length > 0) {
          enqueueRebindJob(this.database, {
            profileId: profile.profile_id, profileVersion: profile.version,
            fromRevision: profile.current_mapping_revision, toRevision: profile.current_mapping_revision,
            reason: 'CHANGE', actorName: actor.operatorName,
          });
        }
        return {
          mapping_revision: profile.current_mapping_revision,
          confirmed_columns: 0,
          reused_columns: plan.summary.auto_apply,
          ignored_columns: skipped.length,
          deferred_columns: deferred,
        };
      }
      const proposed = [...byTag.values()]
        .sort((a, b) => a.raw_tag_normalized.localeCompare(b.raw_tag_normalized))
        .map(({ raw_tag_normalized: _normalized, ...mapping }) => mapping);
      const impact = this.mappingRevisions.previewRevisionImpact({
        profile_id: profile.profile_id,
        profile_version: profile.version,
        expected_mapping_revision: profile.current_mapping_revision,
        proposed_mappings: proposed,
      });
      const published = this.sourceProfiles.publishMappingRevision({
        idempotency_key: `${prefix}.revision`,
        profile_id: profile.profile_id,
        profile_version: profile.version,
        process_code: profile.process_code,
        expected_mapping_revision: profile.current_mapping_revision,
        mappings: proposed,
        governance: {
          change_summary: '操作员按本次服务端解析候选确认表头映射',
          approval_reason: '操作员逐列选择候选，并依据字段规范单位确认来源单位；换算仅由已登记单位表计算。',
          expected_impact_scope_sha256: impact.impact_scope_sha256,
        },
      }, actor, { rebindReason: 'LATE_BIND' });
      for (const mapping of selected) writeColumnMappingChoice(this.database, profile.profile_id, profile.version, published.mapping_revision, mapping.raw_tag_normalized, 'MAPPED');
      for (const item of skipped) writeColumnMappingChoice(this.database, profile.profile_id, profile.version, published.mapping_revision, item.raw_tag_normalized, 'IGNORED');
      // 新 revision 上：沿用此前仍未映射的忽略列 + 本次新忽略的列。
      this.writeIgnoredTags(profile, published.mapping_revision, skipped, previousIgnored, byTag, actor);
      // V6.9 I3b（R32）：此前「以后再说」或不认识的列在同格式文件上确认后，历史回执里的原值自动补进字段数据
      // 公共发布服务已在同一事务排入补齐作业，避免按调用路径漏排或重复排队。
      return {
        mapping_revision: published.mapping_revision,
        confirmed_columns: selected.length,
        reused_columns: plan.summary.auto_apply,
        ignored_columns: skipped.length,
        deferred_columns: deferred,
      };
    })();
  }

  private readIgnoredTags(profile: SourceProfileView): Array<{ raw_tag: string; raw_tag_normalized: string }> {
    if (profile.current_mapping_revision <= 0) return [];
    return this.database.prepare(`SELECT raw_tag, raw_tag_normalized FROM source_profile_ignored_tags
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?`).all(
      profile.profile_id, profile.version, profile.current_mapping_revision,
    ) as Array<{ raw_tag: string; raw_tag_normalized: string }>;
  }

  /**
   * 一列的选择 → 一条映射：候选必须无冲突、无量纲字段不得带单位、来源单位须在已登记候选里、
   * 同单位直接用 / 不同单位按已登记换算（量纲不一致的候选在服务端已被排除）。表头确认与 V6.9 I3「改一列对应」共用。
   */
  private resolveMappedChoice(decision: AutomaticMappingDecision, choice: OperatorMappingChoice): StoredMapping {
    const candidate = decision.candidates[choice.candidate_index as number];
    if (!candidate || candidate.conflicts.length > 0) {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_CANDIDATE_INVALID', `列 ${decision.raw_tag} 的候选已失效或含冲突`);
    }
    // 无量纲字段：字段无规范单位、服务端也未要求来源单位 ⇒ 恒等映射，不接受任何单位或换算声明。
    if (!candidate.field_unit && !candidate.requires_source_unit_confirmation) {
      if (choice.source_unit !== undefined || (choice.unit_action !== undefined && choice.unit_action !== 'DIRECT')) {
        throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_DIMENSIONLESS_UNIT', `列 ${decision.raw_tag} 映射到无量纲字段，不得声明单位或换算`);
      }
      return {
        raw_tag: decision.raw_tag,
        raw_tag_normalized: normalizedTag(decision.raw_tag),
        field_code: candidate.field_code,
        scale_factor: 1,
        offset_value: 0,
        source_unit: null,
        target_unit: null,
        legacy_mapping_id: null,
        authority_rank: 1000,
        substitution_order: 0,
      };
    }
    if (!choice.source_unit || !choice.unit_action) {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_CHOICES_INCOMPLETE', `列 ${decision.raw_tag} 必须确认来源单位和处理方式`);
    }
    const sourceUnit = choice.source_unit;
    if (candidate.requires_source_unit_confirmation
      && !candidate.unit_options?.some(option => normalizedUnit(option.unit_code) === normalizedUnit(sourceUnit))) {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_UNIT_NOT_REGISTERED', `列 ${decision.raw_tag} 的来源单位不在服务端已登记候选中`);
    }
    if (!candidate.requires_source_unit_confirmation
      && normalizedUnit(sourceUnit) !== normalizedUnit(decision.source_unit)) {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_SOURCE_UNIT_CHANGED', `列 ${decision.raw_tag} 的来源单位与服务端文件预览不一致`);
    }
    const targetUnit = candidate.field_unit;
    if (!targetUnit) {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_TARGET_UNIT_MISSING', `字段 ${candidate.field_name} 没有规范单位`);
    }
    const sameUnit = normalizedUnit(sourceUnit) === normalizedUnit(targetUnit);
    if ((sameUnit && choice.unit_action !== 'DIRECT') || (!sameUnit && choice.unit_action !== 'CONVERT')) {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_UNIT_ACTION_INVALID', `列 ${decision.raw_tag} 必须按已登记单位关系选择直接使用或换算`);
    }
    // 同一单位即恒等映射，不查换算表（%、g/cm³、μg/g、kWh、Nm³ 等未登记换算关系的单位只能走这条）。
    const formula = sameUnit ? { scale: 1, offset: 0 } : this.deriveApprovedConversion(candidate.field_code, sourceUnit, targetUnit);
    return {
      raw_tag: decision.raw_tag,
      raw_tag_normalized: normalizedTag(decision.raw_tag),
      field_code: candidate.field_code,
      scale_factor: formula.scale,
      offset_value: formula.offset,
      source_unit: sourceUnit,
      target_unit: targetUnit,
      legacy_mapping_id: null,
      authority_rank: 1000,
      substitution_order: 0,
    };
  }

  /**
   * V6.9 I3b（R34）：操作员在某份回执上改一列的对应——改成本工艺另一个字段（单位按已登记单位选择，
   * 与首次确认同一套校验）、不导入、或以后再说。不能新建字段、不能写换算公式。
   * 在来源档案当前映射版本基础上改这一列并发布新版本（署名、治理与首次确认相同），同一事务排重算作业：
   * 该档案名下全部回执按新版本重算受影响字段。候选由服务端从本回执保存的原值现算，渲染层只回传选择。
   */
  changeColumnMapping(
    input: ChangeColumnMappingInput,
    candidatesFor: (column: { raw_tag: string; source_unit: null; declared_unit: string | null; description: string | null; sample_values: number[] }, processCode: string) => AutomaticMappingDecision,
    actor: SourceProfileActor,
  ): { mapping_revision: number; previous_mapping_revision: number; rebind_job_id: string | null } {
    const parsedInput = ChangeColumnMappingSchema.parse(input);
    const choice = parsedInput.choice;
    const key = normalizeRawTag(choice.raw_tag);
    return this.database.transaction(() => {
      const ledger = this.database.prepare(`SELECT profile_id, profile_version FROM historian_receipt_bindings
        WHERE batch_id=? ORDER BY id DESC LIMIT 1`).get(parsedInput.batch_id) as { profile_id: string | null; profile_version: number | null } | undefined;
      if (!ledger?.profile_id || ledger.profile_version === null) {
        throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_CHANGE_NO_PROFILE', '这份回执不是按来源档案导入的（或没有保存原始读数），不能在回执上改对应；请删除后按新对应重新导入');
      }
      const block = this.database.prepare(`SELECT raw_tag, declared_unit, description, t0, payload FROM historian_raw_blocks
        WHERE batch_id=? AND raw_tag_normalized=? ORDER BY column_index, block_seq LIMIT 1`).get(parsedInput.batch_id, key) as
        { raw_tag: string; declared_unit: string | null; description: string | null; t0: string; payload: Buffer } | undefined;
      if (!block) throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_CHANGE_NO_RAW', `回执 #${parsedInput.batch_id} 里没有列 ${choice.raw_tag} 的原始读数`);
      const profile = this.findSelectedProfile({ source_profile: { profile_id: ledger.profile_id, version: ledger.profile_version } } as AutomaticMappingPlan);
      if (!profile || profile.status !== 'approved') {
        throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_PROFILE_INVALID', '来源档案已停用，不能改对应');
      }
      if (parsedInput.expected_mapping_revision !== undefined && parsedInput.expected_mapping_revision !== profile.current_mapping_revision) {
        throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_PROFILE_STALE', '映射版本已被其他人更新，请刷新后再改');
      }

      const mappings = new Map(this.readCurrentMappings(profile).map(mapping => [mapping.raw_tag_normalized, mapping]));
      const previousIgnored = this.readIgnoredTags(profile);
      // 把仍然生效的冻结模板对应带入新版本；显式更正/忽略/以后再说不能再被模板补回来。
      const current = receiptBindingNow(this.database, parsedInput.batch_id);
      const frozen = this.database.prepare('SELECT mapping_plan_json FROM historian_import_mapping_receipts WHERE batch_id=?').get(parsedInput.batch_id) as { mapping_plan_json: string } | undefined;
      const plan = frozen ? JSON.parse(frozen.mapping_plan_json) as AutomaticMappingPlan : null;
      for (const decision of plan?.decisions ?? []) {
        const applied = decision.applied_mapping;
        const tag = normalizeRawTag(decision.raw_tag);
        const active = current?.binding.byTag.get(tag);
        if (!applied?.template_id || !active || mappings.has(tag)) continue;
        mappings.set(tag, {
          raw_tag: decision.raw_tag, raw_tag_normalized: tag, field_code: active.field_code,
          scale_factor: active.scale, offset_value: active.offset, source_unit: applied.source_unit,
          target_unit: applied.target_unit, legacy_mapping_id: null, authority_rank: 1000, substitution_order: 0,
        });
      }
      const wasIgnored = previousIgnored.some(item => item.raw_tag_normalized === key)
        || readColumnMappingChoices(this.database, profile.profile_id, profile.version, profile.current_mapping_revision).get(key) === 'IGNORED';
      const before = mappings.get(key);
      let selected: StoredMapping | null = null;
      if (choice.skip !== true && choice.defer !== true) {
        const values = readRawColumnPreview(this.database, parsedInput.batch_id, choice.raw_tag).sample_values;
        const decision = candidatesFor({ raw_tag: block.raw_tag, source_unit: null, declared_unit: block.declared_unit, description: block.description, sample_values: values }, profile.process_code);
        if (decision.disposition === 'BLOCKED' || decision.candidates.length === 0) {
          throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_CANDIDATE_INVALID', `列 ${block.raw_tag} 在本工艺没有可选的无冲突字段`);
        }
        selected = this.resolveMappedChoice({ ...decision, raw_tag: before?.raw_tag ?? block.raw_tag }, choice);
      }
      const unchanged = selected
        ? Boolean(before && before.field_code === selected.field_code && before.scale_factor === selected.scale_factor && before.offset_value === selected.offset_value)
        : choice.skip === true ? (!before && wasIgnored) : (!before && !wasIgnored);
      if (unchanged) throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_CHANGE_NOOP', `列 ${block.raw_tag} 的对应没有变化`);

      if (selected) mappings.set(key, selected);
      else mappings.delete(key);
      if (mappings.size === 0) {
        throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_ALL_SKIPPED', '改完以后这个来源档案一列对应都没有了；请改成别的字段，或删除回执');
      }
      const ignoredNext = previousIgnored.filter(item => item.raw_tag_normalized !== key);
      const skipped = choice.skip === true ? [{ raw_tag: block.raw_tag, raw_tag_normalized: key }] : [];
      const proposed = [...mappings.values()]
        .sort((a, b) => a.raw_tag_normalized.localeCompare(b.raw_tag_normalized))
        .map(({ raw_tag_normalized: _normalized, ...mapping }) => mapping);
      const impact = this.mappingRevisions.previewRevisionImpact({
        profile_id: profile.profile_id,
        profile_version: profile.version,
        expected_mapping_revision: profile.current_mapping_revision,
        proposed_mappings: proposed,
      });
      const target = selected ? `${selected.field_code}${selected.source_unit ? `（来源单位 ${selected.source_unit}）` : ''}` : choice.skip === true ? '不导入' : '以后再说';
      const published = this.sourceProfiles.publishMappingRevision({
        idempotency_key: `operator-change.${semanticHashRef('operator-mapping-change.v1', {
          batch: parsedInput.batch_id, tag: key, choice, actor: actor.userId, base: profile.current_mapping_revision,
        })}`,
        profile_id: profile.profile_id,
        profile_version: profile.version,
        process_code: profile.process_code,
        expected_mapping_revision: profile.current_mapping_revision,
        mappings: proposed,
        governance: {
          change_summary: `操作员在回执 #${parsedInput.batch_id} 上把列 ${block.raw_tag} 的对应改为：${target}`,
          approval_reason: parsedInput.reason
            ?? '操作员从服务端按本回执原始读数现算的候选中选择；单位按字段规范单位与已登记换算确认，不新建字段、不写换算公式。',
          expected_impact_scope_sha256: impact.impact_scope_sha256,
        },
      }, actor, { forceNewRevision: true });
      this.writeIgnoredTags(profile, published.mapping_revision, skipped, ignoredNext, mappings, actor);
      writeColumnMappingChoice(this.database, profile.profile_id, profile.version, published.mapping_revision, key,
        choice.skip ? 'IGNORED' : choice.defer ? 'DEFERRED' : 'MAPPED');
      const jobId = published.rebind_job_id ?? null;
      return { mapping_revision: published.mapping_revision, previous_mapping_revision: profile.current_mapping_revision, rebind_job_id: jobId };
    })();
  }

  private writeIgnoredTags(
    profile: SourceProfileView,
    mappingRevision: number,
    skipped: Array<{ raw_tag: string; raw_tag_normalized: string }>,
    previous: Array<{ raw_tag: string; raw_tag_normalized: string }>,
    mapped: Map<string, StoredMapping>,
    actor: SourceProfileActor,
  ): void {
    if (mappingRevision <= 0) return;
    const insert = this.database.prepare(`INSERT OR IGNORE INTO source_profile_ignored_tags
      (id, profile_id, profile_version, mapping_revision, process_code, raw_tag, raw_tag_normalized,
       ignored_by_user_id, ignored_by_name, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const now = new Date().toISOString();
    for (const item of [...previous, ...skipped]) {
      if (mapped.has(item.raw_tag_normalized)) continue; // 已被映射的列不再算忽略
      insert.run(randomUUID(), profile.profile_id, profile.version, mappingRevision, profile.process_code,
        item.raw_tag, item.raw_tag_normalized, actor.userId, actor.operatorName, now);
    }
  }

  private deriveApprovedConversion(fieldCode: string, sourceUnit: string, targetUnit: string): { scale: number; offset: number } {
    try {
      const zero = industrialQuantityService.fromField(fieldCode, 0, sourceUnit, this.database);
      const one = industrialQuantityService.fromField(fieldCode, 1, sourceUnit, this.database);
      const convertedZero = industrialQuantityService.toDisplay(zero, targetUnit, this.database).value;
      const convertedOne = industrialQuantityService.toDisplay(one, targetUnit, this.database).value;
      const scale = convertedOne - convertedZero;
      if (!Number.isFinite(scale) || !Number.isFinite(convertedZero)) throw new Error('换算结果不是有限数');
      return { scale, offset: convertedZero };
    } catch (error) {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_CONVERSION_UNAVAILABLE', `没有可用的已登记换算：${(error as Error).message}`);
    }
  }

  private findSelectedProfile(plan: AutomaticMappingPlan): SourceProfileView | null {
    if (!plan.source_profile) return null;
    const row = this.database.prepare(`SELECT profile_id, version, revision, source_system_code, source_system_name,
      plant_code, unit_code, process_code, equipment_report_id, file_name_regex, sheet_name, adapter_kind, layout,
      header_row, unit_row, header_fingerprint_sha256, default_timezone, quality_code_json, unit_convention_json,
      applicable_scope, status, current_mapping_revision, created_by_user_id, created_by_name,
      approved_by_user_id, approved_by_name, approved_at, disabled_by_user_id, disabled_by_name, disabled_at,
      first_used_at, last_used_at, hit_count, last_failure_code, last_failure_message, created_at, updated_at
      FROM source_profiles WHERE profile_id=? AND version=? AND status='approved'`).get(
      plan.source_profile.profile_id, plan.source_profile.version,
    ) as (SourceProfileView & { quality_code_json: string; unit_convention_json: string }) | undefined;
    if (!row) throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_PROFILE_STALE', '来源档案已变化，请重新预览');
    return {
      ...row,
      quality_code_convention: JSON.parse(row.quality_code_json),
      unit_convention: JSON.parse(row.unit_convention_json),
    } as SourceProfileView;
  }

  private createAndPublishProfile(
    input: ConfirmOperatorMappingsInput,
    plan: AutomaticMappingPlan,
    file: { fileName: string; processCode: string; adapterKind: 'csv' | 'excel' | 'json' | 'lims'; layout: 'wide' | 'long' | 'table'; headerRow: number; sheetName: string | null },
    actor: SourceProfileActor,
    prefix: string,
  ): SourceProfileView {
    const extension = path.extname(file.fileName).slice(1).toLowerCase();
    if (!/^[a-z0-9]{1,12}$/.test(extension)) {
      throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_FILE_TYPE_UNSUPPORTED', '文件名后缀不受支持，无法安全复用映射');
    }
    const draft = this.sourceProfiles.saveDraft({
      idempotency_key: `${prefix}.draft`,
      profile: {
        source_system_code: profileSourceCode(),
        source_system_name: '操作员确认的文件来源',
        plant_code: null,
        unit_code: null,
        process_code: input.process_code,
        file_name_regex: `^.*\\.${extension}$`,
        sheet_name: file.sheetName,
        adapter_kind: file.adapterKind,
        layout: file.layout,
        header_row: file.headerRow,
        unit_row: null,
        header_fingerprint_sha256: plan.header_fingerprint_sha256,
        default_timezone: input.default_timezone,
        quality_code_convention: {},
        unit_convention: {},
        applicable_scope: '按工艺、文件类型、布局和表头指纹复用操作员确认映射',
      },
    }, actor);
    return this.sourceProfiles.publish({
      idempotency_key: `${prefix}.profile`,
      profile_id: draft.profile_id,
      version: draft.version,
      expected_revision: draft.revision,
    }, actor);
  }

  private readCurrentMappings(profile: SourceProfileView): StoredMapping[] {
    if (profile.current_mapping_revision <= 0) return [];
    const columns = new Set((this.database.prepare('PRAGMA table_info(source_profile_mappings)').all() as Array<{ name: string }>).map(row => row.name));
    const hasPolicy = columns.has('authority_rank') && columns.has('substitution_order');
    const rows = this.database.prepare(`SELECT raw_tag, raw_tag_normalized, field_code, scale_factor, offset_value,
      source_unit, target_unit, legacy_mapping_id${hasPolicy ? ', authority_rank, substitution_order' : ''}
      FROM source_profile_mappings
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?`).all(
      profile.profile_id, profile.version, profile.current_mapping_revision,
    ) as Array<Omit<StoredMapping, 'authority_rank' | 'substitution_order'> & Partial<Pick<StoredMapping, 'authority_rank' | 'substitution_order'>>>;
    return rows.map(row => ({ ...row, authority_rank: row.authority_rank ?? 1000, substitution_order: row.substitution_order ?? 0 }));
  }
}

export function parseOperatorMappingConfirmation(raw: unknown): ConfirmOperatorMappingsInput {
  const parsed = ConfirmOperatorMappingsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new OperatorMappingConfirmationError('OPERATOR_MAPPING_INPUT_INVALID', parsed.error.issues.map(issue => issue.message).join('；'));
  }
  return parsed.data;
}
