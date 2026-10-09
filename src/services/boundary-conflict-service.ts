/**
 * V6.8 S6-2（R26）：边界矛盾检查——只读、提示不阻断。
 *
 * 参数边界分散在字段安全范围、物理极值、约束规则、表达式规则、节点物理约束、连线设计参数几处，
 * 彼此可能说法打架。本服务按工艺把下面六类问题找出来，供两处展示：
 *  - 「规则与约束 → 参数边界」页签顶部的提示区；
 *  - 工艺组态的「组态检查」。
 *
 *  1. safe_beyond_physical：字段安全范围超出物理极值；
 *  2. bounds_inverted：上下限颠倒（或上下限相同）——字段安全范围 / 物理极值 / 约束规则；
 *  3. rule_beyond_physical：约束规则的界值超出物理极值；
 *  4. unit_mismatch：单位与字段规范单位不一致——字段自己的单位、物理极值的单位、连线设计流量的单位；
 *  5. manipulable_no_range：可调参数缺少安全范围（缺上限 / 缺下限 / 两端皆缺）；
 *  6. rule_uncheckable：无法自动校核的规则（H15 复核裁定并入：约束集 DEGRADED / RULE_NOT_COMPILED 的展示面）。
 *
 * V6.8 H16 增补（S6-2 复核裁定 ①）：节点物理约束（cp_graph_nodes.physical_constraints_json）的工作范围也进
 * 第 1、2 两类——上下限颠倒记 bounds_inverted、工作范围超出该参数的物理极值记 safe_beyond_physical，
 * 二者的 subject 为 node_workspace（指向节点属性面板的「物理约束」区）。取值口径与编译器的 extractPhysicalBounds 同形。
 *
 * 红线：
 *  - **只读、不阻断**：不写任何表，不改任何读取方；没有任何既有调用方，只被 rule:getBoundaryConflicts 引用。
 *    结论只是提示，不进入规则引擎 / 决策流水线 / 提示词 / 脱敏 / 放大推演的任何判定。
 *  - **口径同源**：约束规则的作用域与「能否编译」取自 constraint-compiler-service 导出的 classifyScopedRule
 *    与 compileForProcess 的结论，不另写一份作用域解析；字段 / 极值 / 连线取原表。
 *  - 不拼界面文案：只给分类、数值与指向（renderer 用 t() 转人话），也不暴露字段编码以外的内部标识给界面。
 */
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { classifyScopedRule, constraintCompilerService, readScopedRuleContext } from './constraint-compiler-service';
import { normalizeUnitCode } from './industrial-quantity-service';

type DB = Database.Database;

/** 「在哪里改」的编辑器指向，与参数边界卡同形（渲染层共用一套打开逻辑）；这里独立声明，避免新服务反向依赖卡片服务。 */
export type BoundaryEditor =
  | { kind: 'field_dictionary'; field_code: string }
  | { kind: 'industrial_limit'; param_code: string; param_name: string; min_value: number; max_value: number; unit: string | null }
  | { kind: 'constraint_rule'; rule_id: number }
  | { kind: 'expression_rule'; rule_id: number }
  | { kind: 'graph_node'; node_id: string; focus?: 'node_constraints' | 'edge_design'; edge_id?: string };

export type BoundaryConflictKind =
  | 'safe_beyond_physical'
  | 'bounds_inverted'
  | 'rule_beyond_physical'
  | 'unit_mismatch'
  | 'manipulable_no_range'
  | 'rule_uncheckable';

/** 渲染层据此挑文案；服务不拼句子。 */
export type BoundaryConflictSubject = 'safe_range' | 'physical_limit' | 'constraint_rule' | 'field_unit' | 'edge_flow_unit' | 'expression_rule' | 'node_workspace';

export type UncheckableReason =
  | 'adjustment_semantics'
  | 'scope_not_bindable'
  | 'type_unsupported'
  | 'no_bounds'
  | 'expression_invalid'
  | 'unknown';

export interface BoundaryConflict {
  conflict_id: string;
  kind: BoundaryConflictKind;
  /** 涉及的参数（无法指到单个参数的为 null，如整工艺规则）。 */
  field_code: string | null;
  field_name: string | null;
  subject: BoundaryConflictSubject;
  /** 规则名 / 极值名 / 连线两端名；字段自己的为 null。 */
  subject_name: string | null;
  /** 被检查的界值（safe_range / rule 为其上下界）。 */
  lower: number | null;
  upper: number | null;
  /** 对照的界值（物理极值上下界）。 */
  ref_lower: number | null;
  ref_upper: number | null;
  /** 哪一端出了问题：lower / upper / both。 */
  side: 'lower' | 'upper' | 'both' | null;
  unit: string | null;
  /** 单位矛盾：被检查的单位与对照（规范）单位。 */
  ref_unit: string | null;
  reason: UncheckableReason | null;
  editor: BoundaryEditor;
}

export interface BoundaryConflictView {
  process_code: string;
  /** 统一约束集整体状态（READY / DEGRADED / BLOCKED），供展示「为什么有些规则没被自动校核」。 */
  constraint_set_status: string;
  conflicts: BoundaryConflict[];
  counts: Record<BoundaryConflictKind, number>;
}

interface FieldRow {
  field_code: string; field_name: string | null; unit: string | null; canonical_unit: string | null;
  safe_range_min: number | null; safe_range_max: number | null;
}
interface LimitRow { param_code: string; param_name: string | null; min_value: number; max_value: number; unit: string | null }
interface EdgeRow {
  edge_id: string; from_node: string; to_node: string; flow_unit: string | null; linked_flow_field_code: string | null;
}
interface NodeRow { node_id: string; display_name: string | null }

const KIND_ORDER: BoundaryConflictKind[] = [
  'bounds_inverted', 'safe_beyond_physical', 'rule_beyond_physical', 'unit_mismatch', 'manipulable_no_range', 'rule_uncheckable',
];

function tableExists(db: DB, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}
function hasColumn(db: DB, table: string, column: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column));
}
const finiteOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const textOrNull = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s || null;
};
const sameUnit = (a: string, b: string): boolean => normalizeUnitCode(a) === normalizeUnitCode(b);

/** 一个界值是否落在 [min, max] 之外。 */
const outside = (v: number, min: number, max: number): boolean => v < min || v > max;

function uncheckableReason(code: string | null, reason: string | null): UncheckableReason {
  switch (code) {
    case 'RULE_ADJUSTMENT_SEMANTICS': return 'adjustment_semantics';
    case 'RULE_SCOPE_NOT_BINDABLE': return 'scope_not_bindable';
    case 'RULE_TYPE_UNSUPPORTED': return 'type_unsupported';
    case 'RULE_NO_BOUNDS': return 'no_bounds';
    default: break;
  }
  return reason ? 'expression_invalid' : 'unknown';
}

class BoundaryConflictService {
  check(processCodeRaw: unknown, dbOverride?: DB): BoundaryConflictView {
    const processCode = typeof processCodeRaw === 'string' ? processCodeRaw.trim() : '';
    if (!processCode || processCode.length > 128) throw new Error('process_code 不合法');
    const db = dbOverride ?? getDatabase();
    const conflicts: BoundaryConflict[] = [];
    const add = (c: Omit<BoundaryConflict, 'conflict_id'>, key: string) => {
      conflicts.push({ conflict_id: `${c.kind}|${key}`, ...c });
    };

    // 统一约束集：只读编译（INSPECT 不会因缺项整体阻断读取）。
    const set = constraintCompilerService.compileForProcess(processCode, { operation: 'INSPECT' }, db);
    const mv = new Set(set.mv_whitelist);

    // ── 原表：本工艺（含未分类）字段、启用的物理极值 ───────────────────────────
    const canonicalCol = hasColumn(db, 'field_dictionary', 'canonical_unit') ? 'canonical_unit' : 'NULL AS canonical_unit';
    const fieldRows = (tableExists(db, 'field_dictionary')
      ? db.prepare(`SELECT field_code, field_name, unit, ${canonicalCol}, safe_range_min, safe_range_max FROM field_dictionary WHERE (process_code = ? OR process_code IS NULL) ORDER BY field_code ASC`).all(processCode)
      : []) as FieldRow[];
    const fieldMap = new Map(fieldRows.map(f => [f.field_code, f]));
    const nameOf = (code: string | null): string | null => (code ? textOrNull(fieldMap.get(code)?.field_name) ?? code : null);
    const limitRows = (tableExists(db, 'industrial_limits')
      ? db.prepare('SELECT param_code, param_name, min_value, max_value, unit FROM industrial_limits WHERE enabled = 1 ORDER BY param_code ASC').all()
      : []) as LimitRow[];
    const limitMap = new Map<string, LimitRow>();
    for (const l of limitRows) if (fieldMap.has(l.param_code)) limitMap.set(l.param_code, l);
    const validLimit = (l: LimitRow | undefined): l is LimitRow =>
      !!l && finiteOrNull(l.min_value) !== null && finiteOrNull(l.max_value) !== null && l.min_value < l.max_value;
    const fieldEditor = (code: string): BoundaryEditor => ({ kind: 'field_dictionary', field_code: code });
    const limitEditor = (l: LimitRow): BoundaryEditor => ({
      kind: 'industrial_limit', param_code: l.param_code, param_name: l.param_name ?? l.param_code,
      min_value: l.min_value, max_value: l.max_value, unit: textOrNull(l.unit),
    });
    const base = {
      lower: null, upper: null, ref_lower: null, ref_upper: null, side: null, unit: null, ref_unit: null, reason: null, subject_name: null,
    } as const;

    for (const f of fieldRows) {
      const lo = finiteOrNull(f.safe_range_min);
      const hi = finiteOrNull(f.safe_range_max);
      const unit = textOrNull(f.unit);
      const limit = limitMap.get(f.field_code);

      // 2. 上下限颠倒：字段安全范围
      const safeInverted = lo !== null && hi !== null && lo >= hi;
      if (safeInverted) {
        add({ ...base, kind: 'bounds_inverted', field_code: f.field_code, field_name: nameOf(f.field_code), subject: 'safe_range', lower: lo, upper: hi, unit, editor: fieldEditor(f.field_code) }, `safe|${f.field_code}`);
      }
      // 1. 安全范围超出物理极值（范围本身有效、极值有效才比；颠倒的另算）
      if (!safeInverted && validLimit(limit) && (lo !== null || hi !== null)) {
        const loOut = lo !== null && outside(lo, limit.min_value, limit.max_value);
        const hiOut = hi !== null && outside(hi, limit.min_value, limit.max_value);
        if (loOut || hiOut) {
          add({
            ...base, kind: 'safe_beyond_physical', field_code: f.field_code, field_name: nameOf(f.field_code), subject: 'safe_range',
            lower: lo, upper: hi, ref_lower: limit.min_value, ref_upper: limit.max_value, side: loOut && hiOut ? 'both' : loOut ? 'lower' : 'upper',
            unit: textOrNull(limit.unit) ?? unit, editor: fieldEditor(f.field_code),
          }, `safe|${f.field_code}`);
        }
      }
      // 5. 可调参数缺少安全范围
      if (mv.has(f.field_code) && (lo === null || hi === null)) {
        add({
          ...base, kind: 'manipulable_no_range', field_code: f.field_code, field_name: nameOf(f.field_code), subject: 'safe_range',
          lower: lo, upper: hi, side: lo === null && hi === null ? 'both' : lo === null ? 'lower' : 'upper', unit, editor: fieldEditor(f.field_code),
        }, f.field_code);
      }
      // 4. 单位：字段自己的单位 vs 字段规范单位；物理极值的单位 vs 字段规范单位
      const canonical = textOrNull(f.canonical_unit);
      if (unit && canonical && !sameUnit(unit, canonical)) {
        add({ ...base, kind: 'unit_mismatch', field_code: f.field_code, field_name: nameOf(f.field_code), subject: 'field_unit', unit, ref_unit: canonical, editor: fieldEditor(f.field_code) }, `field|${f.field_code}`);
      }
      const reference = canonical ?? unit;
      const limitUnit = textOrNull(limit?.unit);
      if (limit && limitUnit && reference && !sameUnit(limitUnit, reference)) {
        add({
          ...base, kind: 'unit_mismatch', field_code: f.field_code, field_name: nameOf(f.field_code), subject: 'physical_limit',
          subject_name: textOrNull(limit.param_name), unit: limitUnit, ref_unit: reference, editor: limitEditor(limit),
        }, `limit|${f.field_code}`);
      }
    }
    // 2. 上下限颠倒：物理极值（本工艺字段对应的启用极值）
    for (const limit of limitMap.values()) {
      if (finiteOrNull(limit.min_value) !== null && finiteOrNull(limit.max_value) !== null && limit.min_value >= limit.max_value) {
        add({
          ...base, kind: 'bounds_inverted', field_code: limit.param_code, field_name: nameOf(limit.param_code), subject: 'physical_limit',
          subject_name: textOrNull(limit.param_name), lower: limit.min_value, upper: limit.max_value, unit: textOrNull(limit.unit), editor: limitEditor(limit),
        }, `limit|${limit.param_code}`);
      }
    }

    // ── V6.8 H16：节点物理约束（工作范围）颠倒 / 超出物理极值 ───────────────────
    if (tableExists(db, 'cp_graph_nodes')) {
      const nodeRows = db.prepare('SELECT node_id, display_name, linked_field_code, physical_constraints_json FROM cp_graph_nodes WHERE is_active = 1 AND physical_constraints_json IS NOT NULL AND (process_code = ? OR process_code IS NULL) ORDER BY node_id ASC').all(processCode) as Array<{ node_id: string; display_name: string | null; linked_field_code: string | null; physical_constraints_json: string | null }>;
      for (const node of nodeRows) {
        let parsed: unknown = null;
        try { parsed = JSON.parse(String(node.physical_constraints_json)); } catch { continue; } // 不可解析的由编译结果以 BLOCKED 收录
        const ranges: Array<{ code: string; lo: number | null; hi: number | null }> = [];
        const boundsOf = (o: Record<string, unknown>) => ({ lo: finiteOrNull(o.lower ?? o.min ?? o.safe_range_min), hi: finiteOrNull(o.upper ?? o.max ?? o.safe_range_max) });
        const walk = (value: unknown): void => {
          if (!value || typeof value !== 'object' || Array.isArray(value)) return;
          for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
            if (fieldMap.has(key) && child && typeof child === 'object' && !Array.isArray(child)) {
              const b = boundsOf(child as Record<string, unknown>);
              if (b.lo !== null && b.hi !== null) ranges.push({ code: key, ...b });
            }
            walk(child);
          }
        };
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && node.linked_field_code && fieldMap.has(node.linked_field_code)) {
          const b = boundsOf(parsed as Record<string, unknown>);
          if (b.lo !== null && b.hi !== null) ranges.push({ code: node.linked_field_code, ...b });
        }
        walk(parsed);
        const nodeEditor: BoundaryEditor = { kind: 'graph_node', node_id: node.node_id, focus: 'node_constraints' };
        const nodeName = textOrNull(node.display_name) ?? '';
        const seen = new Set<string>();
        for (const r of ranges) {
          const dedupe = `${r.code}|${r.lo}|${r.hi}`;
          if (seen.has(dedupe)) continue;
          seen.add(dedupe);
          const limit = limitMap.get(r.code);
          const unit = textOrNull(limit?.unit) ?? textOrNull(fieldMap.get(r.code)?.unit);
          if (r.lo !== null && r.hi !== null && r.lo >= r.hi) {
            add({ ...base, kind: 'bounds_inverted', field_code: r.code, field_name: nameOf(r.code), subject: 'node_workspace', subject_name: nodeName, lower: r.lo, upper: r.hi, unit, editor: nodeEditor }, `node|${node.node_id}|${r.code}`);
            continue; // 颠倒的范围不再叠报越界
          }
          if (!validLimit(limit) || r.lo === null || r.hi === null) continue;
          const loOut = outside(r.lo, limit.min_value, limit.max_value);
          const hiOut = outside(r.hi, limit.min_value, limit.max_value);
          if (!loOut && !hiOut) continue;
          add({
            ...base, kind: 'safe_beyond_physical', field_code: r.code, field_name: nameOf(r.code), subject: 'node_workspace', subject_name: nodeName,
            lower: r.lo, upper: r.hi, ref_lower: limit.min_value, ref_upper: limit.max_value, side: loOut && hiOut ? 'both' : loOut ? 'lower' : 'upper',
            unit, editor: nodeEditor,
          }, `node|${node.node_id}|${r.code}`);
        }
      }
    }

    // ── 约束规则：与编译器同一份作用域分类 ───────────────────────────────────
    const ctx = readScopedRuleContext(db, processCode);
    for (const rule of ctx.rules) {
      const cls = classifyScopedRule(rule, processCode, ctx.field_codes, ctx.nodes);
      if (cls.kind === 'skip' || cls.kind === 'meta') continue; // 全局元规则的上下界是它自己的阈值，不是取值边界
      const ruleId = Number(rule.id);
      if (!Number.isFinite(ruleId)) continue;
      const ruleName = textOrNull(rule.rule_name) ?? textOrNull(rule.rule_code) ?? '';
      const editor: BoundaryEditor = { kind: 'constraint_rule', rule_id: ruleId };
      const fieldCode = cls.fields.length === 1 ? cls.fields[0] : null;
      const lo = cls.lower;
      const hi = cls.upper;
      if (lo !== null && hi !== null && lo >= hi) {
        add({ ...base, kind: 'bounds_inverted', field_code: fieldCode, field_name: nameOf(fieldCode), subject: 'constraint_rule', subject_name: ruleName, lower: lo, upper: hi, editor }, `rule|${ruleId}`);
        continue;
      }
      // 3. 约束规则界值超出物理极值：只比能落到取值边界上的规则（bounded）；禁调类的上下界是调整幅度，不比
      if (cls.kind !== 'bounded') continue;
      for (const code of cls.fields) {
        const limit = limitMap.get(code);
        if (!validLimit(limit)) continue;
        const loOut = lo !== null && outside(lo, limit.min_value, limit.max_value);
        const hiOut = hi !== null && outside(hi, limit.min_value, limit.max_value);
        if (!loOut && !hiOut) continue;
        add({
          ...base, kind: 'rule_beyond_physical', field_code: code, field_name: nameOf(code), subject: 'constraint_rule', subject_name: ruleName,
          lower: lo, upper: hi, ref_lower: limit.min_value, ref_upper: limit.max_value, side: loOut && hiOut ? 'both' : loOut ? 'lower' : 'upper',
          unit: textOrNull(limit.unit) ?? textOrNull(fieldMap.get(code)?.unit), editor,
        }, `rule|${ruleId}|${code}`);
      }
    }

    // 4. 连线设计流量的单位 vs 它绑定的流量字段的规范单位
    if (tableExists(db, 'cp_graph_edges') && tableExists(db, 'cp_graph_nodes') && hasColumn(db, 'cp_graph_edges', 'linked_flow_field_code')) {
      const nodes = db.prepare('SELECT node_id, display_name FROM cp_graph_nodes WHERE is_active = 1 AND (process_code = ? OR process_code IS NULL)').all(processCode) as NodeRow[];
      const nodeMap = new Map(nodes.map(n => [n.node_id, n]));
      const edges = db.prepare('SELECT edge_id, from_node, to_node, flow_unit, linked_flow_field_code FROM cp_graph_edges WHERE is_active = 1 ORDER BY edge_id ASC').all() as EdgeRow[];
      for (const e of edges) {
        const from = nodeMap.get(e.from_node);
        const to = nodeMap.get(e.to_node);
        const code = textOrNull(e.linked_flow_field_code);
        const flowUnit = textOrNull(e.flow_unit);
        if ((!from && !to) || !code || !flowUnit) continue;
        const field = fieldMap.get(code);
        const reference = textOrNull(field?.canonical_unit) ?? textOrNull(field?.unit);
        if (!field || !reference || sameUnit(flowUnit, reference)) continue;
        const name = [from?.display_name, to?.display_name].filter(Boolean).join(' → ') || null;
        add({
          ...base, kind: 'unit_mismatch', field_code: code, field_name: nameOf(code), subject: 'edge_flow_unit', subject_name: name,
          unit: flowUnit, ref_unit: reference, editor: { kind: 'graph_node', node_id: (from ?? to)!.node_id, focus: 'edge_design', edge_id: e.edge_id },
        }, `edge|${e.edge_id}`);
      }
    }

    // 6. 无法自动校核的规则：取编译结论（RULE_NOT_COMPILED / 表达式不可验证），不重新判定
    const exprNames = new Map<string, string>();
    if (tableExists(db, 'expression_rules')) {
      for (const r of db.prepare('SELECT id, name FROM expression_rules').all() as Array<{ id: number; name: string }>) exprNames.set(String(r.id), r.name);
    }
    const seenUncheckable = new Set<string>();
    for (const c of set.constraints) {
      const meta = c.metadata as Record<string, unknown>;
      if (meta.enforced_by === 'RULE_ENGINE_META') continue;
      const code = typeof meta.not_compilable_code === 'string' ? meta.not_compilable_code : null;
      if (c.source.source_type === 'constraint_rules') {
        if (c.operator !== 'expression' || (!code && !c.reason)) continue; // 上下界颠倒（operator=between）另有归类
        const ruleId = Number(c.source.source_id);
        const key = `rule|${c.source.source_id}`;
        if (seenUncheckable.has(key)) continue;
        seenUncheckable.add(key);
        const fieldCode = c.scope.field_codes.length === 1 && fieldMap.has(c.scope.field_codes[0]) ? c.scope.field_codes[0] : null;
        add({
          ...base, kind: 'rule_uncheckable', field_code: fieldCode, field_name: nameOf(fieldCode), subject: 'constraint_rule',
          subject_name: textOrNull(meta.rule_name) ?? textOrNull(meta.rule_code) ?? '', reason: uncheckableReason(code, c.reason),
          editor: { kind: 'constraint_rule', rule_id: Number.isFinite(ruleId) ? ruleId : 0 },
        }, key);
      } else if (c.source.source_type === 'expression_rules' && c.reason) {
        const ruleId = Number(c.source.source_id);
        const key = `expr|${c.source.source_id}`;
        if (seenUncheckable.has(key)) continue;
        seenUncheckable.add(key);
        add({
          ...base, kind: 'rule_uncheckable', field_code: null, field_name: null, subject: 'expression_rule',
          subject_name: exprNames.get(c.source.source_id) ?? '', reason: 'expression_invalid',
          editor: { kind: 'expression_rule', rule_id: Number.isFinite(ruleId) ? ruleId : 0 },
        }, key);
      }
    }

    conflicts.sort((a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
      || (a.field_name ?? '').localeCompare(b.field_name ?? '', 'zh')
      || a.conflict_id.localeCompare(b.conflict_id));
    const counts = Object.fromEntries(KIND_ORDER.map(k => [k, 0])) as Record<BoundaryConflictKind, number>;
    for (const c of conflicts) counts[c.kind] += 1;
    return { process_code: processCode, constraint_set_status: set.status, conflicts, counts };
  }
}

export const boundaryConflictService = new BoundaryConflictService();
