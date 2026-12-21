/**
 * V6.8 S6-1（R26）：参数边界卡的只读汇总。
 *
 * 「参数能调到哪、不能怎样」原本分散在六处：字段安全范围、物理极值、约束规则、表达式规则、
 * 节点物理约束、连线设计参数；字段语义层另有「是否可调」与「单步最大调整量」。
 * 本服务以**参数**为中心把它们并排给出，供「规则与约束 → 参数边界」页签渲染。
 *
 * 红线（R26 / 方案 §9）：
 *  - **只读**：不写任何表，不改任何读取方。规则引擎、脱敏、提示词、放大推演继续读原表，行为零变化；
 *    本文件只被新通道 rule:getParameterBoundaryCards 调用，没有任何既有调用方。
 *  - **数据不迁移**：每一项都带「在哪里改」的编辑器指向，编辑仍写回各自原表。
 *  - 约束的合法性（上下界颠倒、表达式不可验证、范围冲突……）以 constraintCompilerService.compileForProcess
 *    的结论为准，本文件不另起一套判据；数值取编译结果（字段/极值等同时核对原表行）。
 *
 * 取值来源（逐类）：
 *  - 字段安全范围 / 单步最大调整量 / 是否可调 ← 编译结果里的 FIELD_SAFE_RANGE / STEP_LIMIT / mv_whitelist
 *  - 物理极值 ← 原表 industrial_limits（启用行）取值，编译结果里的 INDUSTRIAL_LIMIT 给合法性
 *  - 约束规则 ← 原表 constraint_rules（启用行）取值与作用域，编译结果给合法性；
 *      注意编译器只收「作用域编码为空或等于工艺编码」的规则（activeScope），针对某个字段 / 设备 / 全局的规则
 *      不会进编译结果——这里照原表归到所属参数（metric）或「整体规则」，并如实标 compiled=false
 *  - 表达式规则 / 节点物理约束 ← 编译结果的 EXPRESSION_RULE / EQUIPMENT_WORKSPACE
 *  - 连线设计参数 ← 原表 cp_graph_edges（编译器不编连线），按流量字段绑定归到参数，其余归「整体」
 */
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { constraintCompilerService } from './constraint-compiler-service';
import type { CompiledConstraint, ConstraintSet } from '../shared/contracts/constraint-set';

type DB = Database.Database;

export type BoundaryItemType =
  | 'safe_range'
  | 'physical_limit'
  | 'step_limit'
  | 'constraint_rule'
  | 'expression_rule'
  | 'node_workspace'
  | 'edge_design';

/** 渲染层据此转成人话；这里只给分类，不拼文案。 */
export type BoundaryProblem = 'invalid_bounds' | 'range_conflict' | 'unverifiable' | 'unreadable';

export type BoundaryEditor =
  | { kind: 'field_dictionary'; field_code: string }
  | { kind: 'industrial_limit'; param_code: string; param_name: string; min_value: number; max_value: number; unit: string | null }
  | { kind: 'constraint_rule'; rule_id: number }
  | { kind: 'expression_rule'; rule_id: number }
  /** V6.8 H16：focus 指明直达工艺组态里的哪一块编辑区——node_constraints = 节点属性面板的「物理约束」区；edge_design = 该连线的「设计参数」编辑。 */
  | { kind: 'graph_node'; node_id: string; focus?: 'node_constraints' | 'edge_design'; edge_id?: string };

export interface BoundaryItem {
  item_id: string;
  type: BoundaryItemType;
  /** 硬约束（违反即拦）还是软约束（提示）。 */
  hard: boolean;
  /** 合法性问题；null = 合法。 */
  problem: BoundaryProblem | null;
  lower: number | null;
  upper: number | null;
  unit: string | null;
  /** 来源的名称（规则名 / 设备名 / 连线两端名），极值与字段来源为 null。 */
  source_name: string | null;
  /** 命中后的动作（仅约束规则）：block / warn / notify。 */
  hit_action: string | null;
  /** 连线设计参数的人语化取值（设计流量 / 压力 / 温度），其余类型为 null。 */
  edge: { flow_quantity: number | null; flow_unit: string | null; design_pressure: number | null; design_temperature: number | null; extra_param_count: number; medium: string | null } | null;
  /** 该项是否已被统一约束集（compileForProcess）收录；false = 仍由原表读取方按原样读取。 */
  compiled: boolean;
  /** 原始来源（给门与审计对照用，界面不显示）。 */
  source: { source_type: string; source_id: string };
  editor: BoundaryEditor;
}

export interface BoundaryCard {
  field_code: string;
  field_name: string;
  unit: string | null;
  /** 是否可调（统一约束集的 MV 白名单是否含该参数）。 */
  manipulable: boolean;
  items: BoundaryItem[];
}

export interface BoundaryProcessItem {
  scope: 'global' | 'area' | 'stage' | 'unit' | 'node' | 'edge' | 'expression';
  item: BoundaryItem;
  /** 作用对象的人语名（区域 / 工段 / 设备名），全局为 null。 */
  target_name: string | null;
}

export interface BoundaryCardsView {
  process_code: string;
  /** 统一约束集整体状态与哈希（只读汇总的依据，给门对照）。 */
  constraint_set: { status: ConstraintSet['status']; content_sha256: string; constraint_count: number };
  cards: BoundaryCard[];
  /** 不对应某一个参数的整体性边界（全局 / 区域 / 工段 / 设备规则，未绑定参数的连线与设备设计限，无法定位参数的表达式规则）。 */
  process_items: BoundaryProcessItem[];
}

interface FieldRow {
  field_code: string; field_name: string | null; unit: string | null; process_code: string | null;
  safe_range_min: number | null; safe_range_max: number | null;
}
interface LimitRow { param_code: string; param_name: string; min_value: number; max_value: number; unit: string | null }
interface RuleRow {
  id: number; rule_code: string; rule_name: string; rule_type: string;
  target_scope_type: string; target_scope_code: string; lower_bound: number | null; upper_bound: number | null; hit_action: string;
}
interface ExprRow { id: number; name: string }
interface NodeRow {
  node_id: string; display_name: string; node_code: string | null; linked_field_code: string | null;
  parent_area_code: string | null; parent_stage_code: string | null; physical_constraints_json: string | null;
}
interface EdgeRow {
  edge_id: string; from_node: string; to_node: string; medium: string | null;
  flow_quantity: number | null; flow_unit: string | null; design_pressure: number | null; design_temperature: number | null;
  design_params_json: string | null; linked_flow_field_code: string | null;
}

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

function problemOf(constraint: CompiledConstraint | undefined): BoundaryProblem | null {
  if (!constraint) return null;
  if (constraint.status !== 'BLOCKED' && !constraint.reason) return null;
  switch (constraint.kind) {
    case 'FIELD_SAFE_RANGE': return 'invalid_bounds';
    case 'INDUSTRIAL_LIMIT': return constraint.lower !== null && constraint.upper !== null ? 'range_conflict' : 'invalid_bounds';
    case 'EQUIPMENT_WORKSPACE': return 'unreadable';
    case 'EXPRESSION_RULE':
    case 'INTERLOCK':
      return constraint.operator === 'expression' ? 'unverifiable' : 'invalid_bounds';
    default: return 'unverifiable';
  }
}

function edgeDesignParamCount(json: string | null): number {
  if (!json) return 0;
  try {
    const parsed = JSON.parse(json) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return Object.keys(parsed as Record<string, unknown>).length;
  } catch { /* 解析不了就当没有可数的项 */ }
  return 0;
}

class ParameterBoundaryCardService {
  getCards(processCodeRaw: unknown, dbOverride?: DB): BoundaryCardsView {
    const processCode = typeof processCodeRaw === 'string' ? processCodeRaw.trim() : '';
    if (!processCode || processCode.length > 128) throw new Error('process_code 不合法');
    const db = dbOverride ?? getDatabase();

    // 统一约束集：只读编译（INSPECT 不要求 MV 白名单 / 单位齐全，不会因缺项整体阻断读取）。
    const set = constraintCompilerService.compileForProcess(processCode, { operation: 'INSPECT' }, db);
    const compiledBySource = new Map<string, CompiledConstraint[]>();
    for (const c of set.constraints) {
      const key = `${c.source.source_type}|${c.source.source_id}`;
      const list = compiledBySource.get(key) ?? [];
      list.push(c);
      compiledBySource.set(key, list);
    }
    const mv = new Set(set.mv_whitelist);

    // 参数 = 该工艺（含未分类）的字段。
    const fieldRows = (tableExists(db, 'field_dictionary')
      ? db.prepare('SELECT field_code, field_name, unit, process_code, safe_range_min, safe_range_max FROM field_dictionary WHERE (process_code = ? OR process_code IS NULL) ORDER BY field_code ASC').all(processCode)
      : []) as FieldRow[];
    const fieldMap = new Map(fieldRows.map(f => [f.field_code, f]));

    const nodeRows = (tableExists(db, 'cp_graph_nodes')
      ? db.prepare('SELECT node_id, display_name, node_code, linked_field_code, parent_area_code, parent_stage_code, physical_constraints_json FROM cp_graph_nodes WHERE is_active = 1 AND (process_code = ? OR process_code IS NULL) ORDER BY node_id ASC').all(processCode)
      : []) as NodeRow[];
    const nodeMap = new Map(nodeRows.map(n => [n.node_id, n]));

    const cardItems = new Map<string, BoundaryItem[]>();
    const processItems: BoundaryProcessItem[] = [];
    const push = (fieldCode: string, item: BoundaryItem) => {
      const list = cardItems.get(fieldCode) ?? [];
      list.push(item);
      cardItems.set(fieldCode, list);
    };

    const baseItem = (partial: Partial<BoundaryItem> & Pick<BoundaryItem, 'item_id' | 'type' | 'source' | 'editor'>): BoundaryItem => ({
      hard: true, problem: null, lower: null, upper: null, unit: null, source_name: null, hit_action: null, edge: null, compiled: true,
      ...partial,
    });

    // ── 字段字典来源：安全范围 / 单步最大调整量 ───────────────────────────────
    for (const c of set.constraints) {
      if (c.source.source_type !== 'field_dictionary') continue;
      if (c.kind !== 'FIELD_SAFE_RANGE' && c.kind !== 'STEP_LIMIT') continue;
      const fieldCode = c.scope.field_codes[0];
      const row = fieldMap.get(fieldCode);
      if (!row) continue;
      const editor: BoundaryEditor = { kind: 'field_dictionary', field_code: fieldCode };
      if (c.kind === 'FIELD_SAFE_RANGE') {
        const problem = problemOf(c);
        push(fieldCode, baseItem({
          item_id: `safe_range|${fieldCode}`, type: 'safe_range', hard: c.hard, problem,
          lower: problem ? finiteOrNull(row.safe_range_min) : c.lower, upper: problem ? finiteOrNull(row.safe_range_max) : c.upper,
          unit: textOrNull(row.unit), source: { source_type: 'field_dictionary', source_id: fieldCode }, editor,
        }));
      } else {
        push(fieldCode, baseItem({
          item_id: `step_limit|${fieldCode}`, type: 'step_limit', hard: c.hard,
          upper: c.upper, unit: textOrNull(row.unit), source: { source_type: 'field_dictionary', source_id: fieldCode }, editor,
        }));
      }
    }

    // ── 物理极值：原表取值，编译结果给合法性 ──────────────────────────────────
    const limitRows = (tableExists(db, 'industrial_limits')
      ? db.prepare('SELECT param_code, param_name, min_value, max_value, unit FROM industrial_limits WHERE enabled = 1 ORDER BY param_code ASC').all()
      : []) as LimitRow[];
    const conflictFields = new Set(
      set.failure_codes
        .filter(code => code.startsWith('CONSTRAINT_CONFLICT:'))
        .map(code => code.slice('CONSTRAINT_CONFLICT:'.length)),
    );
    for (const limit of limitRows) {
      const compiled = compiledBySource.get(`industrial_limits|${limit.param_code}`) ?? [];
      const blocked = compiled.find(c => c.status === 'BLOCKED' || c.reason);
      const problem = problemOf(blocked) ?? (conflictFields.has(limit.param_code) ? 'range_conflict' : null);
      push(limit.param_code, baseItem({
        item_id: `physical_limit|${limit.param_code}`, type: 'physical_limit', hard: true,
        problem, lower: limit.min_value, upper: limit.max_value, unit: textOrNull(limit.unit),
        source_name: textOrNull(limit.param_name), compiled: compiled.length > 0,
        source: { source_type: 'industrial_limits', source_id: limit.param_code },
        editor: { kind: 'industrial_limit', param_code: limit.param_code, param_name: limit.param_name, min_value: limit.min_value, max_value: limit.max_value, unit: textOrNull(limit.unit) },
      }));
    }

    // ── 约束规则：原表取值与作用域 ───────────────────────────────────────────
    const ruleRows = (tableExists(db, 'constraint_rules')
      ? db.prepare('SELECT id, rule_code, rule_name, rule_type, target_scope_type, target_scope_code, lower_bound, upper_bound, hit_action FROM constraint_rules WHERE enabled = 1 ORDER BY id ASC').all()
      : []) as RuleRow[];
    const areaCodes = new Set(nodeRows.map(n => n.parent_area_code).filter((v): v is string => !!v));
    const stageCodes = new Set(nodeRows.map(n => n.parent_stage_code).filter((v): v is string => !!v));
    const areaNames = new Map<string, string>();
    const stageNames = new Map<string, string>();
    if (tableExists(db, 'cp_graph_area_defs')) for (const r of db.prepare('SELECT area_code, area_name FROM cp_graph_area_defs').all() as Array<{ area_code: string; area_name: string }>) areaNames.set(r.area_code, r.area_name);
    if (tableExists(db, 'cp_graph_stage_defs')) for (const r of db.prepare('SELECT stage_code, stage_name FROM cp_graph_stage_defs').all() as Array<{ stage_code: string; stage_name: string }>) stageNames.set(r.stage_code, r.stage_name);

    for (const rule of ruleRows) {
      const compiled = compiledBySource.get(`constraint_rules|${rule.id}`) ?? [];
      const blocked = compiled.find(c => c.status === 'BLOCKED' || c.reason);
      const item = baseItem({
        item_id: `constraint_rule|${rule.id}`, type: 'constraint_rule', hard: rule.hit_action === 'block',
        problem: problemOf(blocked), lower: finiteOrNull(rule.lower_bound), upper: finiteOrNull(rule.upper_bound),
        source_name: rule.rule_name, hit_action: rule.hit_action, compiled: compiled.length > 0,
        source: { source_type: 'constraint_rules', source_id: String(rule.id) },
        editor: { kind: 'constraint_rule', rule_id: rule.id },
      });
      const scopeType = rule.target_scope_type;
      const scopeCode = rule.target_scope_code;
      const compiledFields = compiled.flatMap(c => c.scope.field_codes).filter(code => fieldMap.has(code));
      if (compiledFields.length > 0) {
        for (const code of new Set(compiledFields)) push(code, item);
      } else if (scopeType === 'metric') {
        if (fieldMap.has(scopeCode)) push(scopeCode, item);
      } else if (scopeType === 'global') {
        // 全局规则的上下界另有口径（如占量程百分比），不当作某个参数的边界展示数值。
        processItems.push({ scope: 'global', target_name: null, item: { ...item, lower: null, upper: null } });
      } else if (scopeType === 'area') {
        if (areaCodes.has(scopeCode)) processItems.push({ scope: 'area', target_name: areaNames.get(scopeCode) ?? null, item });
      } else if (scopeType === 'stage') {
        if (stageCodes.has(scopeCode)) processItems.push({ scope: 'stage', target_name: stageNames.get(scopeCode) ?? null, item });
      } else if (scopeType === 'unit') {
        const node = nodeRows.find(n => n.node_id === scopeCode || n.node_code === scopeCode);
        if (node) {
          if (node.linked_field_code && fieldMap.has(node.linked_field_code)) push(node.linked_field_code, item);
          else processItems.push({ scope: 'unit', target_name: node.display_name, item });
        }
      }
    }

    // ── 表达式规则：编译结果取值（跨字段规则出现在每个相关参数的卡上）────────────
    const exprRows = (tableExists(db, 'expression_rules')
      ? db.prepare('SELECT id, name FROM expression_rules WHERE enabled = 1 ORDER BY id ASC').all()
      : []) as ExprRow[];
    const exprNames = new Map(exprRows.map(r => [String(r.id), r.name]));
    for (const c of set.constraints) {
      if (c.source.source_type !== 'expression_rules') continue;
      const ruleId = Number(c.source.source_id);
      const item = baseItem({
        item_id: `expression_rule|${c.source.source_id}`, type: 'expression_rule', hard: c.hard,
        problem: problemOf(c), source_name: exprNames.get(c.source.source_id) ?? null,
        source: { source_type: 'expression_rules', source_id: c.source.source_id },
        editor: { kind: 'expression_rule', rule_id: Number.isFinite(ruleId) ? ruleId : 0 },
      });
      const fields = c.scope.field_codes.filter(code => fieldMap.has(code));
      if (fields.length === 0) processItems.push({ scope: 'expression', target_name: null, item });
      else for (const code of fields) push(code, item);
    }

    // ── 节点物理约束：编译结果取值 ───────────────────────────────────────────
    const nodeCovered = new Set<string>();
    for (const c of set.constraints) {
      if (c.source.source_type !== 'cp_graph_nodes') continue;
      const nodeId = c.scope.node_id ?? c.source.source_id;
      nodeCovered.add(nodeId);
      const node = nodeMap.get(nodeId);
      const item = baseItem({
        item_id: `node_workspace|${nodeId}|${c.scope.field_codes.join(',')}|${textOrNull(c.metadata.path) ?? ''}`, type: 'node_workspace', hard: c.hard,
        problem: problemOf(c), lower: c.lower, upper: c.upper, source_name: node?.display_name ?? null,
        source: { source_type: 'cp_graph_nodes', source_id: nodeId },
        editor: { kind: 'graph_node', node_id: nodeId, focus: 'node_constraints' },
      });
      const fields = c.scope.field_codes.filter(code => fieldMap.has(code));
      if (fields.length === 0) processItems.push({ scope: 'node', target_name: node?.display_name ?? null, item });
      else for (const code of fields) push(code, item);
    }
    // 有物理约束但没能落到具体参数上的设备：整体性设备设计限，如实列出（不吞掉）。
    for (const node of nodeRows) {
      if (nodeCovered.has(node.node_id) || !textOrNull(node.physical_constraints_json)) continue;
      let count = 0;
      try {
        const parsed = JSON.parse(String(node.physical_constraints_json)) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) count = Object.keys(parsed as Record<string, unknown>).length;
      } catch { /* 不可解析的已由编译结果以 BLOCKED 收录 */ }
      if (count === 0) continue;
      processItems.push({
        scope: 'node', target_name: node.display_name,
        item: baseItem({
          item_id: `node_workspace|${node.node_id}||`, type: 'node_workspace', hard: true, source_name: node.display_name,
          compiled: false, source: { source_type: 'cp_graph_nodes', source_id: node.node_id },
          editor: { kind: 'graph_node', node_id: node.node_id, focus: 'node_constraints' },
        }),
      });
    }

    // ── 连线设计参数：编译器不编连线，原表读取 ────────────────────────────────
    const edgeRows = (tableExists(db, 'cp_graph_edges')
      ? db.prepare(`SELECT edge_id, from_node, to_node, medium, flow_quantity, flow_unit, design_pressure, design_temperature, design_params_json${hasColumn(db, 'cp_graph_edges', 'linked_flow_field_code') ? ', linked_flow_field_code' : ", NULL AS linked_flow_field_code"} FROM cp_graph_edges WHERE is_active = 1 ORDER BY edge_id ASC`).all()
      : []) as EdgeRow[];
    for (const edge of edgeRows) {
      const from = nodeMap.get(edge.from_node);
      const to = nodeMap.get(edge.to_node);
      if (!from && !to) continue; // 与本工艺没有关系的连线
      const extra = edgeDesignParamCount(edge.design_params_json);
      const flow = finiteOrNull(edge.flow_quantity);
      const pressure = finiteOrNull(edge.design_pressure);
      const temperature = finiteOrNull(edge.design_temperature);
      if (flow === null && pressure === null && temperature === null && extra === 0) continue;
      const name = [from?.display_name, to?.display_name].filter(Boolean).join(' → ') || null;
      const item = baseItem({
        item_id: `edge_design|${edge.edge_id}`, type: 'edge_design', hard: true, source_name: name, compiled: false,
        source: { source_type: 'cp_graph_edges', source_id: edge.edge_id },
        editor: { kind: 'graph_node', node_id: (from ?? to)!.node_id, focus: 'edge_design', edge_id: edge.edge_id },
        edge: { flow_quantity: flow, flow_unit: textOrNull(edge.flow_unit), design_pressure: pressure, design_temperature: temperature, extra_param_count: extra, medium: textOrNull(edge.medium) },
      });
      const bound = textOrNull(edge.linked_flow_field_code);
      if (bound && fieldMap.has(bound)) push(bound, item);
      else processItems.push({ scope: 'edge', target_name: name, item });
    }

    // ── 汇成卡片：有任何边界项、或可调的参数各一张 ───────────────────────────────
    const cards: BoundaryCard[] = [];
    for (const field of fieldRows) {
      const items = cardItems.get(field.field_code) ?? [];
      const manipulable = mv.has(field.field_code);
      if (items.length === 0 && !manipulable) continue;
      cards.push({
        field_code: field.field_code,
        field_name: textOrNull(field.field_name) ?? field.field_code,
        unit: textOrNull(field.unit),
        manipulable,
        items,
      });
    }
    cards.sort((a, b) => a.field_name.localeCompare(b.field_name, 'zh') || a.field_code.localeCompare(b.field_code));

    return {
      process_code: processCode,
      constraint_set: { status: set.status, content_sha256: set.content_sha256, constraint_count: set.constraints.length },
      cards,
      process_items: processItems,
    };
  }
}

export const parameterBoundaryCardService = new ParameterBoundaryCardService();
