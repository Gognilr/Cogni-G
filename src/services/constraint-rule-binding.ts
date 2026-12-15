/**
 * V6.8 H18：约束规则的结构化绑定（禁调 / 聚合量上下限 / 偏差限）。
 *
 * 此前 constraint_rules 只有自由文本触发表达式与一对上下界：禁调类的上下界是调整幅度，工段负荷是一组量的合计，
 * 偏差限是两个量之差——都不是「某个字段的取值边界」，编译器与第二道规则只能如实标「不可编译」。
 * 这里给三种形态各一份明确的结构化形态，并提供**唯一一套**解释与判定：
 *   · 编译器（constraint-compiler-service：收入约束集、evaluateCandidate）与
 *   · 第二道规则（rule-engine-service.checkRestoredRecommendations）
 * 都调用 evaluateBinding，不各写一份。
 *
 * 判定语义（对建议区间取保守口径：区间内**任一点**越界即越界，与 H5 对区间两端各自校验同一原则）：
 *   · forbidden  禁调：建议里出现被禁字段即违规；若允许小幅调整（max_change 非空），则建议两端相对当前值的
 *                调整量超过 max_change（按 direction 只看升 / 降 / 双向）才违规；
 *   · aggregate  聚合量：被聚合字段取「建议值（无建议用当前值）」后求和 / 均值，最小 / 最大可能值越过上下限即违规；
 *   · deviation  偏差限：两个字段（建议值或当前值）之差的绝对值，最坏情形超过上限即违规。
 * 取不到判定所需的当前值 ⇒ 状态为 undetermined（未判定），绝不当作通过。
 * 建议区间只给一端时，另一端取同一个值（点值）。
 */

export const BINDING_FORMS = ['forbidden', 'aggregate', 'deviation'] as const;
export type BindingForm = typeof BINDING_FORMS[number];

export const FORBIDDEN_DIRECTIONS = ['both', 'increase', 'decrease'] as const;
export type ForbiddenDirection = typeof FORBIDDEN_DIRECTIONS[number];

export const AGGREGATE_METHODS = ['sum', 'mean'] as const;
export type AggregateMethod = typeof AGGREGATE_METHODS[number];

export interface ForbiddenBinding {
  form: 'forbidden';
  fields: string[];
  /** null = 完全禁调（建议里出现即违规）；非空 = 允许的单次最大调整量（与字段同单位）。 */
  max_change: number | null;
  direction: ForbiddenDirection;
}
export interface AggregateBinding {
  form: 'aggregate';
  fields: string[];
  method: AggregateMethod;
  lower: number | null;
  upper: number | null;
  unit: string | null;
}
export interface DeviationBinding {
  form: 'deviation';
  field_a: string;
  field_b: string;
  max_deviation: number;
  unit: string | null;
}
export type RuleBinding = ForbiddenBinding | AggregateBinding | DeviationBinding;

const MAX_FIELDS = 50;
const FIELD_CODE_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:\-]{0,127}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseFields(raw: unknown, errors: string[], label: string): string[] {
  if (!Array.isArray(raw) || raw.length === 0) { errors.push(`${label}至少选择一个参数`); return []; }
  if (raw.length > MAX_FIELDS) { errors.push(`${label}最多选择 ${MAX_FIELDS} 个参数`); return []; }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !FIELD_CODE_PATTERN.test(item)) { errors.push(`${label}含有不合法的参数`); return []; }
    if (out.includes(item)) { errors.push(`${label}含有重复的参数`); return []; }
    out.push(item);
  }
  return out;
}

function checkKeys(raw: Record<string, unknown>, allowed: string[], errors: string[]): void {
  for (const key of Object.keys(raw)) if (!allowed.includes(key)) errors.push('结构化约束含有不认识的项');
}

function optionalUnit(raw: unknown, errors: string[]): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || raw.trim().length === 0 || raw.length > 32) { errors.push('单位不合法'); return null; }
  return raw.trim();
}

export type BindingParseResult = { ok: true; binding: RuleBinding } | { ok: false; errors: string[] };

/**
 * 校验并规整一份结构化绑定。form 与对象里的 form 必须一致。非法一律返回人话错误，不抛。
 * 服务端写入（治理服务）、库内读取（编译器 / 第二道规则）都走这一个函数，保证两侧同一判据。
 */
export function parseBinding(form: unknown, raw: unknown): BindingParseResult {
  const errors: string[] = [];
  if (typeof form !== 'string' || !(BINDING_FORMS as readonly string[]).includes(form)) return { ok: false, errors: ['约束形态不合法'] };
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return { ok: false, errors: ['结构化约束内容无法解析'] }; }
  }
  if (!isRecord(value)) return { ok: false, errors: ['结构化约束内容缺失'] };
  if (value.form !== undefined && value.form !== form) errors.push('约束形态与内容不一致');
  if (form === 'forbidden') {
    checkKeys(value, ['form', 'fields', 'max_change', 'direction'], errors);
    const fields = parseFields(value.fields, errors, '禁调范围');
    let maxChange: number | null = null;
    if (value.max_change !== undefined && value.max_change !== null) {
      if (!finite(value.max_change) || value.max_change <= 0) errors.push('允许的单次调整量必须是大于 0 的数');
      else maxChange = value.max_change;
    }
    const direction = value.direction === undefined ? 'both' : value.direction;
    if (typeof direction !== 'string' || !(FORBIDDEN_DIRECTIONS as readonly string[]).includes(direction)) errors.push('调整方向不合法');
    else if (maxChange === null && direction !== 'both') errors.push('完全禁调时不区分方向');
    if (errors.length) return { ok: false, errors: Array.from(new Set(errors)) };
    return { ok: true, binding: { form: 'forbidden', fields, max_change: maxChange, direction: direction as ForbiddenDirection } };
  }
  if (form === 'aggregate') {
    checkKeys(value, ['form', 'fields', 'method', 'lower', 'upper', 'unit'], errors);
    const fields = parseFields(value.fields, errors, '合计范围');
    const method = value.method;
    if (typeof method !== 'string' || !(AGGREGATE_METHODS as readonly string[]).includes(method)) errors.push('合计方式不合法');
    const lower = value.lower === undefined || value.lower === null ? null : value.lower;
    const upper = value.upper === undefined || value.upper === null ? null : value.upper;
    if (lower !== null && !finite(lower)) errors.push('下限不是有效数值');
    if (upper !== null && !finite(upper)) errors.push('上限不是有效数值');
    if (lower === null && upper === null) errors.push('上下限至少填一个');
    if (finite(lower) && finite(upper) && lower >= upper) errors.push('上限必须大于下限');
    const unit = optionalUnit(value.unit, errors);
    if (errors.length) return { ok: false, errors: Array.from(new Set(errors)) };
    return { ok: true, binding: { form: 'aggregate', fields, method: method as AggregateMethod, lower: lower as number | null, upper: upper as number | null, unit } };
  }
  checkKeys(value, ['form', 'field_a', 'field_b', 'max_deviation', 'unit'], errors);
  const a = value.field_a;
  const b = value.field_b;
  if (typeof a !== 'string' || !FIELD_CODE_PATTERN.test(a)) errors.push('请选择设定值参数');
  if (typeof b !== 'string' || !FIELD_CODE_PATTERN.test(b)) errors.push('请选择实测值参数');
  if (typeof a === 'string' && a === b) errors.push('比较的两个参数不能相同');
  if (!finite(value.max_deviation) || value.max_deviation <= 0) errors.push('偏差上限必须是大于 0 的数');
  const unit = optionalUnit(value.unit, errors);
  if (errors.length) return { ok: false, errors: Array.from(new Set(errors)) };
  return { ok: true, binding: { form: 'deviation', field_a: a as string, field_b: b as string, max_deviation: value.max_deviation as number, unit } };
}

/** 绑定里涉及的全部字段（按出现顺序、去重）。 */
export function bindingFields(binding: RuleBinding): string[] {
  return binding.form === 'deviation' ? [binding.field_a, binding.field_b] : binding.fields.slice();
}

/** 规范化 JSON（键序固定），用于落库与进约束集元数据，使同一绑定的哈希稳定。 */
export function canonicalBindingJson(binding: RuleBinding): string {
  if (binding.form === 'forbidden') return JSON.stringify({ form: binding.form, fields: binding.fields, max_change: binding.max_change, direction: binding.direction });
  if (binding.form === 'aggregate') return JSON.stringify({ form: binding.form, fields: binding.fields, method: binding.method, lower: binding.lower, upper: binding.upper, unit: binding.unit });
  return JSON.stringify({ form: binding.form, field_a: binding.field_a, field_b: binding.field_b, max_deviation: binding.max_deviation, unit: binding.unit });
}

export interface ProposedRange { lo: number | null; hi: number | null; magnitude_unknown?: boolean }
export interface BindingEvalInput {
  /** 当前值（任务实测值 / 候选基线）。 */
  current: Record<string, number>;
  /** 建议值：字段 → 区间。只有缺键才表示没有建议；显式目标若无可信端点，不得拿当前值或 0 代替。 */
  proposed: Record<string, ProposedRange>;
}
export type BindingViolationKind = 'FORBIDDEN_PRESENT' | 'STEP_EXCEEDED' | 'AGGREGATE_BELOW' | 'AGGREGATE_ABOVE' | 'DEVIATION_EXCEEDED';
export interface BindingViolation {
  kind: BindingViolationKind;
  /** 违规归因到的字段（聚合 / 偏差取第一个被建议的字段）。 */
  field_code: string;
  value: number | null;
  limit: number | null;
}
export type BindingState = 'not_applicable' | 'passed' | 'violated' | 'undetermined';
export interface BindingEvalResult {
  state: BindingState;
  violations: BindingViolation[];
  /** 判定需要却取不到当前值的字段。 */
  missing: string[];
}

function pointRange(range: ProposedRange | undefined): { lo: number; hi: number } | null {
  if (!range) return null;
  const lo = finite(range.lo) ? range.lo : null;
  const hi = finite(range.hi) ? range.hi : null;
  if (lo === null && hi === null) return null;
  return { lo: lo ?? (hi as number), hi: hi ?? (lo as number) };
}

/** 一条结构化绑定对一组建议的判定——编译器与第二道规则共用的唯一实现。 */
export function evaluateBinding(binding: RuleBinding, input: BindingEvalInput): BindingEvalResult {
  const violations: BindingViolation[] = [];
  const missing: string[] = [];
  const done = (state: BindingState): BindingEvalResult => ({ state, violations, missing: Array.from(new Set(missing)) });

  const targeted = (code: string) => Object.prototype.hasOwnProperty.call(input.proposed, code);
  const incomplete = (code: string) => targeted(code) && (input.proposed[code].magnitude_unknown === true || !pointRange(input.proposed[code]));
  if (binding.form === 'forbidden') {
    let involved = false;
    for (const code of binding.fields) {
      const range = pointRange(input.proposed[code]);
      if (!targeted(code)) continue;
      involved = true;
      if (binding.max_change === null) {
        violations.push({ kind: 'FORBIDDEN_PRESENT', field_code: code, value: range?.lo ?? null, limit: null });
        continue;
      }
      if (incomplete(code)) missing.push(code);
      if (!range) continue;
      const current = input.current[code];
      if (!finite(current)) { missing.push(code); continue; }
      for (const end of Array.from(new Set([range.lo, range.hi]))) {
        const delta = end - current;
        if (!finite(delta)) { missing.push(code); continue; }
        const up = delta > binding.max_change && binding.direction !== 'decrease';
        const down = -delta > binding.max_change && binding.direction !== 'increase';
        if (up || down) violations.push({ kind: 'STEP_EXCEEDED', field_code: code, value: end, limit: binding.max_change });
      }
    }
    if (!involved) return done('not_applicable');
    if (violations.length) return done('violated');
    return done(missing.length ? 'undetermined' : 'passed');
  }

  if (binding.form === 'aggregate') {
    const proposedFields = binding.fields.filter(targeted);
    if (proposedFields.length === 0) return done('not_applicable');
    let low = 0;
    let high = 0;
    for (const code of binding.fields) {
      const range = pointRange(input.proposed[code]);
      if (incomplete(code)) { missing.push(code); continue; }
      if (range) { low += range.lo; high += range.hi; continue; }
      const current = input.current[code];
      if (!finite(current)) { missing.push(code); continue; }
      low += current; high += current;
    }
    if (!finite(low) || !finite(high)) missing.push(...binding.fields);
    if (missing.length) return done('undetermined');
    if (binding.method === 'mean') { low /= binding.fields.length; high /= binding.fields.length; }
    if (binding.lower !== null && low < binding.lower) violations.push({ kind: 'AGGREGATE_BELOW', field_code: proposedFields[0], value: low, limit: binding.lower });
    if (binding.upper !== null && high > binding.upper) violations.push({ kind: 'AGGREGATE_ABOVE', field_code: proposedFields[0], value: high, limit: binding.upper });
    return done(violations.length ? 'violated' : 'passed');
  }

  const rangeA = pointRange(input.proposed[binding.field_a]);
  const rangeB = pointRange(input.proposed[binding.field_b]);
  if (!targeted(binding.field_a) && !targeted(binding.field_b)) return done('not_applicable');
  const resolve = (code: string, range: { lo: number; hi: number } | null): { lo: number; hi: number } | null => {
    if (incomplete(code)) { missing.push(code); return null; }
    if (range) return range;
    const current = input.current[code];
    if (!finite(current)) { missing.push(code); return null; }
    return { lo: current, hi: current };
  };
  const a = resolve(binding.field_a, rangeA);
  const b = resolve(binding.field_b, rangeB);
  if (!a || !b) return done('undetermined');
  const worst = Math.max(Math.abs(a.lo - b.hi), Math.abs(a.hi - b.lo));
  if (!finite(worst)) {missing.push(binding.field_a,binding.field_b);return done('undetermined');}
  if (worst > binding.max_deviation) {
    violations.push({ kind: 'DEVIATION_EXCEEDED', field_code: rangeA ? binding.field_a : binding.field_b, value: worst, limit: binding.max_deviation });
  }
  return done(violations.length ? 'violated' : 'passed');
}

const FORM_LABELS: Record<BindingForm, string> = { forbidden: '禁止调整', aggregate: '合计上下限', deviation: '偏差上限' };
export function bindingFormLabel(form: BindingForm): string { return FORM_LABELS[form]; }

/** 一句人话描述绑定内容（不含字段编码；nameOf 取不到名称时用「某参数」）。 */
export function describeBinding(binding: RuleBinding, nameOf: (fieldCode: string) => string | null): string {
  const label = (code: string): string => nameOf(code) ?? '某参数';
  if (binding.form === 'forbidden') {
    const names = binding.fields.map(label).join('、');
    if (binding.max_change === null) return `禁止调整：${names}`;
    const dir = binding.direction === 'increase' ? '上调' : binding.direction === 'decrease' ? '下调' : '调整';
    return `${names} 单次${dir}不得超过 ${binding.max_change}`;
  }
  if (binding.form === 'aggregate') {
    const names = binding.fields.map(label).join('、');
    const method = binding.method === 'sum' ? '合计' : '平均';
    const unit = binding.unit ?? '';
    const range = `${binding.lower !== null ? `不低于 ${binding.lower}${unit}` : ''}${binding.lower !== null && binding.upper !== null ? '，' : ''}${binding.upper !== null ? `不高于 ${binding.upper}${unit}` : ''}`;
    return `${names} 的${method}${range}`;
  }
  return `${label(binding.field_a)} 与 ${label(binding.field_b)} 的偏差不得超过 ${binding.max_deviation}${binding.unit ?? ''}`;
}
