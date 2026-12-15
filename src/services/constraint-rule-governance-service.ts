import crypto from 'crypto';
import { z } from 'zod';
import { getDatabase } from '../main/database';
import type { IpcActor } from '../main/ipc-context';
import { auditRepository } from '../repositories/audit-repository';
import { ruleRepository } from '../repositories/rule-repository';
import { HitAction, RuleType, TargetScopeType } from '../shared/enums';
import type { ConstraintRule } from '../shared/types';
import { BINDING_FORMS, bindingFields, canonicalBindingJson, parseBinding, type RuleBinding } from './constraint-rule-binding';
import { assertConstraintBindingScope } from './constraint-rule-scope-service';

const PREVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_IMPORT_ROWS = 1_000;
const RULE_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const STRICT_NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

const ConstraintRuleShape = {
  rule_code: z.string().trim().min(1).max(128).regex(RULE_CODE_PATTERN),
  rule_name: z.string().trim().min(1).max(256),
  rule_type: z.nativeEnum(RuleType),
  target_scope_type: z.nativeEnum(TargetScopeType),
  target_scope_code: z.string().trim().min(1).max(256),
  trigger_expression: z.string().trim().min(1).max(4_000).refine(
    value => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value),
    '表达式包含非法控制字符',
  ),
  lower_bound: z.number().finite().nullable(),
  upper_bound: z.number().finite().nullable(),
  priority_level: z.enum(['high', 'medium', 'low']),
  hit_action: z.nativeEnum(HitAction),
  rule_description: z.string().max(4_000).nullable(),
  enabled: z.boolean(),
  // V6.8 H18：结构化约束绑定。form 与 binding 同有同无；内容由 parseBinding 校验，库层再有触发器兜底。
  binding_form: z.enum(BINDING_FORMS).nullable().optional(),
  binding: z.record(z.string(), z.unknown()).nullable().optional(),
} as const;

export const ConstraintRuleMutationSchema = z.object(ConstraintRuleShape).strict().superRefine((value, ctx) => {
  if (value.lower_bound !== null && value.upper_bound !== null && value.lower_bound >= value.upper_bound) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['upper_bound'],
      message: '上限必须大于下限',
    });
  }
  const bindingForm = value.binding_form ?? null;
  const bindingBody = value.binding ?? null;
  if ((bindingForm === null) !== (bindingBody === null)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['binding'], message: '约束形态与内容必须同时提供或同时为空' });
  } else if (bindingForm !== null) {
    const parsedBinding = parseBinding(bindingForm, bindingBody);
    if (!parsedBinding.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['binding'], message: parsedBinding.errors.join('；') });
    if (value.target_scope_type === TargetScopeType.GLOBAL) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['binding_form'], message: '全局规则由规则引擎内置判定，不能设置结构化约束' });
    }
  }
  if (value.target_scope_type === TargetScopeType.GLOBAL && value.target_scope_code !== '*') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['target_scope_code'],
      message: '全局规则的作用域编码必须为 *',
    });
  }
});

export const ConstraintRulePatchSchema = z.object({
  rule_code: ConstraintRuleShape.rule_code.optional(),
  rule_name: ConstraintRuleShape.rule_name.optional(),
  rule_type: ConstraintRuleShape.rule_type.optional(),
  target_scope_type: ConstraintRuleShape.target_scope_type.optional(),
  target_scope_code: ConstraintRuleShape.target_scope_code.optional(),
  trigger_expression: ConstraintRuleShape.trigger_expression.optional(),
  lower_bound: ConstraintRuleShape.lower_bound.optional(),
  upper_bound: ConstraintRuleShape.upper_bound.optional(),
  priority_level: ConstraintRuleShape.priority_level.optional(),
  hit_action: ConstraintRuleShape.hit_action.optional(),
  rule_description: ConstraintRuleShape.rule_description.optional(),
  enabled: ConstraintRuleShape.enabled.optional(),
  binding_form: ConstraintRuleShape.binding_form,
  binding: ConstraintRuleShape.binding,
}).strict().refine(value => Object.keys(value).length > 0, '至少提供一个待修改字段')
  .refine(value => (value.binding_form === undefined) === (value.binding === undefined), '约束形态与内容必须一起修改');

export interface ConstraintRuleImportError {
  row: number;
  code: string;
  errorCode: string;
  message: string;
}

export interface ConstraintRuleImportPreview {
  preview_id: string | null;
  valid: boolean;
  file_name: string;
  file_sha256: string;
  total_rows: number;
  valid_rows: number;
  errors: ConstraintRuleImportError[];
  identical_rows: number;
  conflicts: ConstraintRuleImportConflict[];
  expires_at: string | null;
}

export interface ConstraintRuleImportConflict {
  row: number;
  code: string;
  fields: Array<(typeof importColumns)[number]>;
}

interface ComparedImportRow {
  row: number;
  code: string;
  id: number;
  existing: string;
}

interface PreparedImportRow {
  row: number;
  rule: Omit<ConstraintRule, 'id'>;
}

interface StoredPreview {
  id: string;
  actorUserId: number;
  fileName: string;
  fileSha256: string;
  createdAtMs: number;
  expiresAtMs: number;
  rows: PreparedImportRow[];
  identical: ComparedImportRow[];
  conflicts: ComparedImportRow[];
}

export class RuleGovernanceError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'RuleGovernanceError';
  }
}

function stringCell(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  return '';
}

function nullableStringCell(value: unknown): string | null {
  const text = stringCell(value);
  return text ? text : null;
}

function numberCell(value: unknown): number | null | undefined {
  if (value === '' || value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  const text = stringCell(value);
  if (!STRICT_NUMBER_PATTERN.test(text)) return undefined;
  const parsed = parseFloat(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function booleanCell(value: unknown): boolean | undefined {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  const text = stringCell(value).toLowerCase();
  if (text === 'true' || text === '1') return true;
  if (text === 'false' || text === '0') return false;
  return undefined;
}

/** 导入表里 binding_json 单元格：空 = 无绑定；非空须是 JSON 对象，否则给一个让 schema 拒绝的占位值。 */
function bindingCell(value: unknown): Record<string, unknown> | null {
  const text = stringCell(value);
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : ('__invalid__' as unknown as Record<string, unknown>);
  } catch { return '__invalid__' as unknown as Record<string, unknown>; }
}

function issueMessage(error: z.ZodError): string {
  return error.issues.map(issue => {
    const field = issue.path.join('.') || 'row';
    return `${field}: ${issue.message}`;
  }).join('；');
}

type BindingInput = { binding_form?: ConstraintRule['binding_form']; binding?: Record<string, unknown> | null };

/** 写库前：把 UI 给的 {形态, 内容对象} 规整成两列（规范化 JSON）；没有绑定则两列都为 null。 */
function bindingColumns(input: BindingInput): { binding_form: ConstraintRule['binding_form']; binding_json: string | null } {
  if (!input.binding_form || !input.binding) return { binding_form: null, binding_json: null };
  const parsed = parseBinding(input.binding_form, input.binding);
  if (!parsed.ok) throw new RuleGovernanceError('SCHEMA_VALIDATION_FAILED', parsed.errors.join('；'));
  return { binding_form: input.binding_form, binding_json: canonicalBindingJson(parsed.binding) };
}

function withoutBindingObject<T extends BindingInput>(data: T): Omit<T, 'binding'> {
  const { binding: _binding, ...rest } = data;
  return rest;
}

/** 绑定里的参数必须都在字段字典里（服务端拒不存在的参数；是否属于某工艺由编译时按工艺判定）。 */
function assertBindingFieldsExist(db: ReturnType<typeof getDatabase>, binding: RuleBinding | null): void {
  if (!binding) return;
  for (const code of bindingFields(binding)) {
    if (!db.prepare('SELECT 1 FROM field_dictionary WHERE field_code = ? LIMIT 1').get(code)) {
      throw new RuleGovernanceError('SCHEMA_VALIDATION_FAILED', '结构化约束里选择的参数不在字段字典中');
    }
  }
}

function bindingOf(input: BindingInput): RuleBinding | null {
  if (!input.binding_form || !input.binding) return null;
  const parsed = parseBinding(input.binding_form, input.binding);
  return parsed.ok ? parsed.binding : null;
}

function existingBindingObject(before: ConstraintRule): Record<string, unknown> | null {
  if (!before.binding_json) return null;
  try { const value = JSON.parse(before.binding_json); return value && typeof value === 'object' ? value as Record<string, unknown> : null; } catch { return null; }
}

function assertBindingInput(db: ReturnType<typeof getDatabase>, input: BindingInput & { target_scope_type: string; target_scope_code: string }, before?: ConstraintRule): void {
  const binding = bindingOf(input);
  if (!binding) return;
  // 旧异常绑定仅可在同一作用域原样保留；任何范围或绑定变更重新校验。
  const previous = before ? bindingOf({ binding_form: before.binding_form, binding: existingBindingObject(before) }) : null;
  if (before && previous && before.target_scope_type === input.target_scope_type && before.target_scope_code === input.target_scope_code
    && canonicalBindingJson(previous) === canonicalBindingJson(binding)) return;
  assertBindingFieldsExist(db, binding);
  try { assertConstraintBindingScope(db, input, binding); }
  catch (error) { throw new RuleGovernanceError('SCHEMA_VALIDATION_FAILED', (error as Error).message); }
}

// Compare workbook-visible values. Source and audit metadata are never taken from a workbook or overwritten.
const importColumns = [
  'rule_code', 'rule_name', 'rule_type', 'target_scope_type', 'target_scope_code', 'trigger_expression',
  'lower_bound', 'upper_bound', 'priority_level', 'hit_action', 'rule_description', 'enabled', 'binding_form', 'binding_json',
] as const;

function importValues(rule: Omit<ConstraintRule, 'id'>): unknown[] {
  return importColumns.map(column => {
    const value = rule[column];
    if (column === 'enabled') return Boolean(value);
    if (column === 'rule_description') return nullableStringCell(value);
    if (column === 'binding_form') return value ?? null;
    if (column === 'binding_json') {
      if (!rule.binding_form) return value || null; // orphan JSON is a conflict, never an automatic skip
      const input = bindingCell(value);
      const parsed = parseBinding(rule.binding_form, input);
      return parsed.ok ? canonicalBindingJson(parsed.binding) : { invalid: value ?? null };
    }
    if (column === 'upper_bound' || column === 'lower_bound') return value ?? null;
    return stringCell(value);
  });
}

export class ConstraintRuleGovernanceService {
  private readonly previews = new Map<string, StoredPreview>();

  private prunePreviews(now = Date.now()): void {
    for (const [id, preview] of this.previews) {
      if (preview.expiresAtMs <= now) this.previews.delete(id);
    }
  }

  previewRows(
    rawRows: Array<Record<string, unknown>>,
    file: { name: string; sha256: string },
    actor: IpcActor,
  ): ConstraintRuleImportPreview {
    this.prunePreviews();
    if (!/^[0-9a-f]{64}$/i.test(file.sha256)) {
      throw new RuleGovernanceError('SCHEMA_VALIDATION_FAILED', '文件 SHA-256 不合法');
    }

    const errors: ConstraintRuleImportError[] = [];
    const prepared: PreparedImportRow[] = [];
    const seenCodes = new Map<string, number>();
    const identical: ComparedImportRow[] = [];
    const conflicting: ComparedImportRow[] = [];
    const conflicts: ConstraintRuleImportConflict[] = [];
    const existingCodes = new Map<string, ConstraintRule[]>();
    for (const record of ruleRepository.listConstraintRules()) {
      const code = record.rule_code.toLowerCase();
      existingCodes.set(code, [...(existingCodes.get(code) ?? []), record]);
    }

    if (rawRows.length === 0) {
      errors.push({ row: 1, code: '', errorCode: 'RULE_IMPORT_EMPTY', message: '工作表没有数据行' });
    }
    if (rawRows.length > MAX_IMPORT_ROWS) {
      errors.push({
        row: 1,
        code: '',
        errorCode: 'RULE_IMPORT_ROW_LIMIT',
        message: `单次最多导入 ${MAX_IMPORT_ROWS} 行`,
      });
    }

    rawRows.slice(0, MAX_IMPORT_ROWS).forEach((raw, index) => {
      const rowNumber = index + 2;
      const code = stringCell(raw.rule_code);
      const lowerBound = numberCell(raw.lower_bound);
      const upperBound = numberCell(raw.upper_bound);
      const enabled = booleanCell(raw.enabled ?? 1);
      const candidate = {
        rule_code: code,
        rule_name: stringCell(raw.rule_name),
        rule_type: stringCell(raw.rule_type),
        target_scope_type: stringCell(raw.target_scope_type),
        target_scope_code: stringCell(raw.target_scope_code),
        trigger_expression: stringCell(raw.trigger_expression),
        lower_bound: lowerBound,
        upper_bound: upperBound,
        priority_level: stringCell(raw.priority_level || 'medium'),
        hit_action: stringCell(raw.hit_action || 'block'),
        rule_description: nullableStringCell(raw.rule_description),
        enabled,
        binding_form: nullableStringCell(raw.binding_form),
        binding: bindingCell(raw.binding_json),
      };
      const parsed = ConstraintRuleMutationSchema.safeParse(candidate);
      if (!parsed.success) {
        errors.push({
          row: rowNumber,
          code,
          errorCode: 'SCHEMA_VALIDATION_FAILED',
          message: issueMessage(parsed.error),
        });
        return;
      }

      const normalizedCode = parsed.data.rule_code.toLowerCase();
      const firstRow = seenCodes.get(normalizedCode);
      if (firstRow !== undefined) {
        errors.push({
          row: rowNumber,
          code: parsed.data.rule_code,
          errorCode: 'DUPLICATE_RULE_CODE',
          message: `规则编码与第 ${firstRow} 行重复`,
        });
        return;
      }
      seenCodes.set(normalizedCode, rowNumber);
      const rule = { ...withoutBindingObject(parsed.data), ...bindingColumns(parsed.data) } as Omit<ConstraintRule, 'id'>;
      const matches = existingCodes.get(normalizedCode) ?? [];
      if (matches.length > 1) {
        errors.push({ row: rowNumber, code, errorCode: 'DUPLICATE_RULE_CODE',
          message: '现有规则含多个同码记录；请先在规则管理中核对' });
        return;
      }
      if (matches.length === 1) {
        const before = importValues(matches[0]);
        const incoming = importValues(rule);
        const snapshot = { row: rowNumber, code, id: matches[0].id, existing: JSON.stringify(before) };
        const fields = importColumns.filter((_column, index) => JSON.stringify(before[index]) !== JSON.stringify(incoming[index]));
        if (fields.length) {
          conflicting.push(snapshot);
          conflicts.push({ row: rowNumber, code, fields });
        } else identical.push(snapshot);
        return;
      }
      try { assertBindingInput(getDatabase(), parsed.data); } catch (error) {
        errors.push({ row: rowNumber, code, errorCode: 'SCHEMA_VALIDATION_FAILED', message: (error as Error).message });
        return;
      }
      prepared.push({ row: rowNumber, rule });
    });

    if (errors.length > 0) {
      auditRepository.writeAuditLog({
        action_code: 'CONSTRAINT_RULES_IMPORT_VALIDATION_FAILED',
        action_target_type: 'constraint_rule',
        operator_name: actor.name,
        detail_json: JSON.stringify({
          file_name: file.name,
          file_sha256: file.sha256,
          total: rawRows.length,
          successes: [],
          failures: errors,
        }),
      });
      return {
        preview_id: null,
        valid: false,
        file_name: file.name,
        file_sha256: file.sha256,
        total_rows: rawRows.length,
        valid_rows: prepared.length,
        errors,
        identical_rows: identical.length,
        conflicts,
        expires_at: null,
      };
    }

    // 同一操作者只保留最近一份待确认预览，避免陈旧文件被误确认。
    for (const [id, preview] of this.previews) {
      if (preview.actorUserId === actor.userId) this.previews.delete(id);
    }
    if (!prepared.length) {
      return {
        preview_id: null, valid: true, file_name: file.name, file_sha256: file.sha256,
        total_rows: rawRows.length, valid_rows: 0, identical_rows: identical.length,
        conflicts, errors: [], expires_at: null,
      };
    }
    const now = Date.now();
    const preview: StoredPreview = {
      id: crypto.randomUUID(),
      actorUserId: actor.userId,
      fileName: file.name,
      fileSha256: file.sha256,
      createdAtMs: now,
      expiresAtMs: now + PREVIEW_TTL_MS,
      rows: prepared,
      identical,
      conflicts: conflicting,
    };
    this.previews.set(preview.id, preview);
    return {
      preview_id: preview.id,
      valid: true,
      file_name: preview.fileName,
      file_sha256: preview.fileSha256,
      total_rows: rawRows.length,
      valid_rows: prepared.length,
      identical_rows: identical.length,
      conflicts,
      errors: [],
      expires_at: new Date(preview.expiresAtMs).toISOString(),
    };
  }

  commitPreview(previewId: string, actor: IpcActor, skipRows: number[] = []): { imported: number; skipped: number; file_sha256: string } {
    this.prunePreviews();
    const preview = this.previews.get(previewId);
    if (!preview || preview.actorUserId !== actor.userId) {
      throw new RuleGovernanceError('RULE_IMPORT_PREVIEW_NOT_FOUND', '导入预览不存在、已过期或不属于当前管理员');
    }

    const selected = new Set(skipRows);
    if (selected.size !== skipRows.length || selected.size !== preview.conflicts.length
        || preview.conflicts.some(item => !selected.has(item.row))) {
      throw new RuleGovernanceError('RULE_IMPORT_SKIP_CONFIRMATION_REQUIRED', '请逐行确认跳过所有同码差异规则；本次未写入');
    }
    const db = getDatabase();
    const commit = db.transaction(() => {
      const successes: Array<{ row: number; code: string; id: number }> = [];
      const skipped = [
        ...preview.identical.map(item => ({ ...item, reason: 'identical' })),
        ...preview.conflicts.map(item => ({ ...item, reason: 'explicit_skip' })),
      ];
      for (const item of skipped) {
        const matches = db.prepare('SELECT * FROM constraint_rules WHERE lower(rule_code) = lower(?)').all(item.code) as ConstraintRule[];
        if (matches.length !== 1 || matches[0].id !== item.id || JSON.stringify(importValues(matches[0])) !== item.existing) {
          throw new RuleGovernanceError('RULE_IMPORT_CONFLICT', `第 ${item.row} 行规则编码 ${item.code} 在确认前已有变化，请重新预览`);
        }
      }
      for (const item of preview.rows) {
        const duplicate = db.prepare(
          'SELECT 1 FROM constraint_rules WHERE lower(rule_code) = lower(?) LIMIT 1',
        ).get(item.rule.rule_code);
        if (duplicate) {
          throw new RuleGovernanceError(
            'RULE_IMPORT_CONFLICT',
            `第 ${item.row} 行规则编码 ${item.rule.rule_code} 在确认前已被占用`,
          );
        }
        assertBindingInput(db, { ...item.rule, binding: item.rule.binding_json ? JSON.parse(item.rule.binding_json) : null });
        const saved = ruleRepository.createConstraintRule(item.rule);
        successes.push({ row: item.row, code: saved.rule_code, id: saved.id });
      }
      auditRepository.writeAuditLog({
        action_code: 'CONSTRAINT_RULES_IMPORTED',
        action_target_type: 'constraint_rule',
        operator_name: actor.name,
        detail_json: JSON.stringify({
          preview_id: preview.id,
          file_name: preview.fileName,
          file_sha256: preview.fileSha256,
          total: preview.rows.length + skipped.length,
          successes,
          skipped: skipped.map(({ row, code, id, reason }) => ({ row, code, id, reason })),
          failures: [],
        }),
      });
      return { imported: successes.length, skipped: skipped.length, file_sha256: preview.fileSha256 };
    });

    const result = commit();
    this.previews.delete(previewId);
    return result;
  }

  createConstraintRule(
    input: z.infer<typeof ConstraintRuleMutationSchema>,
    actor: IpcActor,
  ): ConstraintRule {
    const parsed = ConstraintRuleMutationSchema.safeParse(input);
    if (!parsed.success) {
      throw new RuleGovernanceError('SCHEMA_VALIDATION_FAILED', issueMessage(parsed.error));
    }
    const db = getDatabase();
    return db.transaction(() => {
      const duplicate = db.prepare(
        'SELECT 1 FROM constraint_rules WHERE lower(rule_code)=lower(?) LIMIT 1',
      ).get(parsed.data.rule_code);
      if (duplicate) throw new RuleGovernanceError('DUPLICATE_RULE_CODE', '规则编码已存在');
      assertBindingInput(db, parsed.data);
      const saved = ruleRepository.createConstraintRule({ ...withoutBindingObject(parsed.data), ...bindingColumns(parsed.data) } as Omit<ConstraintRule, 'id'>);
      auditRepository.writeAuditLog({
        action_code: 'CONSTRAINT_RULE_CREATED',
        action_target_type: 'constraint_rule',
        action_target_id: saved.id,
        operator_name: actor.name,
        detail_json: JSON.stringify({ after: parsed.data }),
      });
      return saved;
    })();
  }

  validateUpdateInput(
    ruleId: number,
    patch: unknown,
  ): z.infer<typeof ConstraintRulePatchSchema> {
    const parsedPatch = ConstraintRulePatchSchema.safeParse(patch);
    if (!parsedPatch.success) {
      throw new RuleGovernanceError('SCHEMA_VALIDATION_FAILED', issueMessage(parsedPatch.error));
    }
    const before = ruleRepository.getConstraintRuleDetail(ruleId);
    if (!before) throw new RuleGovernanceError('NOT_FOUND', `未找到 id=${ruleId} 的约束规则`);
    const full = ConstraintRuleMutationSchema.safeParse({
      rule_code: before.rule_code,
      rule_name: before.rule_name,
      rule_type: before.rule_type,
      target_scope_type: before.target_scope_type,
      target_scope_code: before.target_scope_code,
      trigger_expression: before.trigger_expression,
      lower_bound: before.lower_bound,
      upper_bound: before.upper_bound,
      priority_level: before.priority_level,
      hit_action: before.hit_action,
      rule_description: before.rule_description,
      enabled: Boolean(before.enabled),
      binding_form: before.binding_form ?? null,
      binding: existingBindingObject(before),
      ...parsedPatch.data,
    });
    if (!full.success) {
      throw new RuleGovernanceError('SCHEMA_VALIDATION_FAILED', issueMessage(full.error));
    }
    assertBindingInput(getDatabase(), full.data, before);
    return parsedPatch.data;
  }

  updateConstraintRule(
    ruleId: number,
    patch: z.infer<typeof ConstraintRulePatchSchema>,
    actor: IpcActor,
  ): ConstraintRule {
    const parsedPatch = ConstraintRulePatchSchema.safeParse(patch);
    if (!parsedPatch.success) {
      throw new RuleGovernanceError('SCHEMA_VALIDATION_FAILED', issueMessage(parsedPatch.error));
    }
    const db = getDatabase();
    return db.transaction(() => {
      const before = ruleRepository.getConstraintRuleDetail(ruleId);
      if (!before) throw new RuleGovernanceError('NOT_FOUND', `未找到 id=${ruleId} 的约束规则`);
      const fullCandidate = {
        rule_code: before.rule_code,
        rule_name: before.rule_name,
        rule_type: before.rule_type,
        target_scope_type: before.target_scope_type,
        target_scope_code: before.target_scope_code,
        trigger_expression: before.trigger_expression,
        lower_bound: before.lower_bound,
        upper_bound: before.upper_bound,
        priority_level: before.priority_level,
        hit_action: before.hit_action,
        rule_description: before.rule_description,
        enabled: Boolean(before.enabled),
        binding_form: before.binding_form ?? null,
        binding: existingBindingObject(before),
        ...parsedPatch.data,
      };
      const full = ConstraintRuleMutationSchema.safeParse(fullCandidate);
      if (!full.success) {
        throw new RuleGovernanceError('SCHEMA_VALIDATION_FAILED', issueMessage(full.error));
      }
      const duplicate = db.prepare(
        'SELECT 1 FROM constraint_rules WHERE lower(rule_code)=lower(?) AND id<>? LIMIT 1',
      ).get(full.data.rule_code, ruleId);
      if (duplicate) throw new RuleGovernanceError('DUPLICATE_RULE_CODE', '规则编码已存在');
      assertBindingInput(db, full.data, before);
      const dbPatch: Record<string, unknown> = { ...withoutBindingObject(parsedPatch.data) };
      if (parsedPatch.data.binding_form !== undefined) Object.assign(dbPatch, bindingColumns(parsedPatch.data));
      const saved = ruleRepository.updateConstraintRule(ruleId, dbPatch as Partial<ConstraintRule>);
      if (!saved) throw new RuleGovernanceError('STATE_CONFLICT', '规则修改未生效');
      auditRepository.writeAuditLog({
        action_code: 'CONSTRAINT_RULE_UPDATED',
        action_target_type: 'constraint_rule',
        action_target_id: ruleId,
        operator_name: actor.name,
        detail_json: JSON.stringify({
          changed_fields: Object.keys(parsedPatch.data),
          before,
          after: full.data,
        }),
      });
      return saved;
    })();
  }

  deleteConstraintRule(ruleId: number, actor: IpcActor): { deleted: true } {
    const db = getDatabase();
    return db.transaction(() => {
      const before = ruleRepository.getConstraintRuleDetail(ruleId);
      if (!before) throw new RuleGovernanceError('NOT_FOUND', `未找到 id=${ruleId} 的约束规则`);
      if (!ruleRepository.deleteConstraintRule(ruleId)) {
        throw new RuleGovernanceError('STATE_CONFLICT', '规则删除未生效');
      }
      auditRepository.writeAuditLog({
        action_code: 'CONSTRAINT_RULE_DELETED',
        action_target_type: 'constraint_rule',
        action_target_id: ruleId,
        operator_name: actor.name,
        detail_json: JSON.stringify({ ruleId, rule_code: before.rule_code }),
      });
      return { deleted: true as const };
    })();
  }

  confirmDraftRule(ruleId: number, actor: IpcActor): ConstraintRule {
    const db = getDatabase();
    return db.transaction(() => {
      const rule = ruleRepository.confirmDraftRule(ruleId);
      if (!rule) throw new RuleGovernanceError('NOT_FOUND', `未找到 id=${ruleId} 的草稿规则`);
      auditRepository.writeAuditLog({
        action_code: 'CONSTRAINT_RULE_DRAFT_CONFIRMED',
        action_target_type: 'constraint_rule',
        action_target_id: ruleId,
        operator_name: actor.name,
        detail_json: JSON.stringify({ ruleId, rule_code: rule.rule_code }),
      });
      return rule;
    })();
  }

  ignoreDraftRule(ruleId: number, actor: IpcActor): { ignored: true } {
    const db = getDatabase();
    return db.transaction(() => {
      const before = ruleRepository.getConstraintRuleDetail(ruleId);
      if (!before || !ruleRepository.ignoreDraftRule(ruleId)) {
        throw new RuleGovernanceError('NOT_FOUND', `未找到 id=${ruleId} 的草稿规则`);
      }
      auditRepository.writeAuditLog({
        action_code: 'CONSTRAINT_RULE_DRAFT_IGNORED',
        action_target_type: 'constraint_rule',
        action_target_id: ruleId,
        operator_name: actor.name,
        detail_json: JSON.stringify({ ruleId, rule_code: before.rule_code }),
      });
      return { ignored: true as const };
    })();
  }
}

export const constraintRuleGovernanceService = new ConstraintRuleGovernanceService();
