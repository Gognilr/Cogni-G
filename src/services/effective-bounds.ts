import type Database from 'better-sqlite3';
import { classifyScopedRule, readScopedRuleContext } from './constraint-compiler-service';

/**
 * V6.8 H19：出境披露的「有效边界」。
 *
 * 有效边界 = 字段字典安全范围 ∩ 作用域硬规则（constraint_rules，hit_action=block）的上下界。
 * 作用域解析与硬 / 软口径一律复用 classifyScopedRule（与编译器、第二道规则同源），不另写一份。
 * 无交集（下界 >= 上界，与编译器 CONSTRAINT_CONFLICT 同一判据）时如实标 conflict，由调用方披露「无可行区间」，
 * 不得把矛盾区间出境。
 */
export interface EffectiveBounds {
  min: number | null;
  max: number | null;
  /** 有作用域硬规则参与且与字典范围无交集。 */
  conflict: boolean;
  /** 有效边界比字典范围更窄（有作用域硬规则实际收窄）。 */
  narrowed: boolean;
  rule_names: string[];
}

export interface EffectiveBoundsResolver {
  resolve(fieldCode: string, dictMin: number | null, dictMax: number | null): EffectiveBounds;
}

/** 无作用域硬规则可用（含读取失败）时的解析器：原样返回字典范围，不收窄、不声称冲突。 */
const PASSTHROUGH: EffectiveBoundsResolver = {
  resolve: (_fieldCode, dictMin, dictMax) => ({ min: dictMin, max: dictMax, conflict: false, narrowed: false, rule_names: [] }),
};

export function createEffectiveBoundsResolver(db: Database.Database, processCode: string | null | undefined): EffectiveBoundsResolver {
  const code = (processCode ?? '').trim();
  const byField = new Map<string, Array<{ lower: number | null; upper: number | null; name: string }>>();
  try {
    const ctx = readScopedRuleContext(db, code);
    for (const rule of ctx.rules) {
      const cls = classifyScopedRule(rule, code, ctx.field_codes, ctx.nodes);
      if (cls.kind !== 'bounded' || !cls.hard) continue;
      const name = typeof rule.rule_name === 'string' && rule.rule_name.trim() ? rule.rule_name.trim() : '未命名约束规则';
      for (const fieldCode of cls.fields) {
        const list = byField.get(fieldCode) ?? [];
        list.push({ lower: cls.lower, upper: cls.upper, name });
        byField.set(fieldCode, list);
      }
    }
  } catch {
    return PASSTHROUGH;
  }
  if (byField.size === 0) return PASSTHROUGH;
  return {
    resolve(fieldCode, dictMin, dictMax) {
      const rules = byField.get(fieldCode);
      if (!rules || rules.length === 0) return { min: dictMin, max: dictMax, conflict: false, narrowed: false, rule_names: [] };
      let lo = dictMin;
      let hi = dictMax;
      for (const r of rules) {
        if (r.lower !== null) lo = lo === null ? r.lower : Math.max(lo, r.lower);
        if (r.upper !== null) hi = hi === null ? r.upper : Math.min(hi, r.upper);
      }
      const conflict = lo !== null && hi !== null && lo >= hi;
      return { min: lo, max: hi, conflict, narrowed: lo !== dictMin || hi !== dictMax, rule_names: Array.from(new Set(rules.map(r => r.name))) };
    },
  };
}

/**
 * 把一对界值按字段在本任务实际套用的同一变换映射到出境坐标系。
 * 负斜率时两端互换（下界仍在前）；任一端取不到干净变换返回 null = 整条剔除，不回退原值。
 * 斜率符号由 0 与 1e6 两个探针点判定（变换是线性的，探针点远大于取整精度）。
 */
export function mapBoundPair(
  transform: (fieldCode: string, rawValue: number) => number | null,
  fieldCode: string,
  lo: number | null,
  hi: number | null,
): { lo: number | null; hi: number | null } | null {
  if (lo === null && hi === null) return { lo: null, hi: null };
  const t0 = transform(fieldCode, 0);
  const t1 = transform(fieldCode, 1e6);
  if (t0 === null || t1 === null) return null;
  const a = lo === null ? null : transform(fieldCode, lo);
  const b = hi === null ? null : transform(fieldCode, hi);
  if ((lo !== null && a === null) || (hi !== null && b === null)) return null;
  return t1 < t0 ? { lo: b, hi: a } : { lo: a, hi: b };
}

/** 字典范围与作用域硬规则无交集时，出境条目的人话说明（不含任何数值）。 */
export const EFFECTIVE_BOUNDS_CONFLICT_NOTE = '该参数的字典安全范围与作用域硬规则没有交集，无可行区间可披露；请不要对其给出调整建议。';

/**
 * 把 layer6 条目（含 safe_range{min,max}）的区间就地换成有效边界。
 * 无交集时不出境矛盾区间：区间置空并写入说明；条目本身保留，使大模型知道该字段「无可行区间」。
 */
export function applyEffectiveBounds(item: Record<string, unknown>, resolver: EffectiveBoundsResolver): void {
  const fieldCode = typeof item.field_code === 'string' ? item.field_code : '';
  if (!fieldCode) return;
  const range = item.safe_range && typeof item.safe_range === 'object' ? item.safe_range as Record<string, unknown> : {};
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const eff = resolver.resolve(fieldCode, num(range.min), num(range.max));
  if (eff.conflict) {
    item.safe_range = { min: null, max: null };
    item.safe_range_note = EFFECTIVE_BOUNDS_CONFLICT_NOTE;
    return;
  }
  if (eff.narrowed) item.safe_range = { min: eff.min, max: eff.max };
}
