import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import {
  collectFields,
  evaluateExprAst,
  validateExprAst,
  type ExprNode,
} from './expression-ast';
import {
  CONSTRAINT_COMPILER_VERSION,
  CONSTRAINT_KINDS,
  CONSTRAINT_OPERATIONS,
  CONSTRAINT_SET_CONTRACT,
  type CompiledConstraint,
  type ConstraintKind,
  type ConstraintOperation,
  type ConstraintSet,
  type ConstraintSetAdapters,
  type ConstraintSource,
  withConstraintSetHash,
} from '../shared/contracts/constraint-set';
import {
  bindingFields,
  canonicalBindingJson,
  parseBinding,
  type RuleBinding,
} from './constraint-rule-binding';

import { readTaskNumericValues } from './task-field-values';
import { evaluateBindingWithFrozenUnits, freezeBindingUnits, readTaskSourceUnits, type FrozenBindingUnits, type UnitMap } from './constraint-binding-units';
import { normalizeUnitCode } from './industrial-quantity-service';

type DB = Database.Database;
type JsonScalar = string | number | boolean | null;

export interface ConstraintFieldInput {
  field_code: string;
  field_name?: string | null;
  process_code?: string | null;
  field_category?: string | null;
  data_type?: string | null;
  unit?: string | null;
  standard_field_type?: string | null;
  dimension?: string | null;
  safe_range_min?: number | null;
  safe_range_max?: number | null;
  constraint_type?: string | null;
  variable_role?: string | null;
  decision_role?: string | null;
  /** v70 语义身份层的量类。`RATIO`/`DIMENSIONLESS`/`COUNT` 是**显式声明的无量纲**。 */
  quantity_kind?: string | null;
  canonical_unit?: string | null;
  is_manipulable?: number | boolean | null;
  max_step_change?: number | null;
  monotonic_json?: string | null;
}

export interface ConstraintLimitInput {
  param_code: string;
  param_name?: string | null;
  min_value: number | null;
  max_value: number | null;
  unit?: string | null;
  enabled?: number | boolean | null;
}

export interface ConstraintRuleInput {
  id?: number | string | null;
  rule_code?: string | null;
  rule_name?: string | null;
  rule_type?: string | null;
  target_scope_type?: string | null;
  target_scope_code?: string | null;
  trigger_expression?: string | null;
  lower_bound?: number | null;
  upper_bound?: number | null;
  priority_level?: number | null;
  hit_action?: string | null;
  rule_description?: string | null;
  enabled?: number | boolean | null;
  process_code?: string | null;
  /** V6.8 H18：结构化绑定（禁调 / 聚合量上下限 / 偏差限）；缺省或 null = 旧的纯文本规则。 */
  binding_form?: string | null;
  binding_json?: string | null;
}

export interface ConstraintExpressionRuleInput {
  id?: number | string | null;
  name?: string | null;
  process_code?: string | null;
  expr_json: string | unknown;
  severity?: string | null;
  enabled?: number | boolean | null;
}

export interface ConstraintMechanismInput {
  id?: number | string | null;
  name?: string | null;
  process_code?: string | null;
  expr_json: string | unknown;
  binding_json?: string | unknown | null;
  severity?: string | null;
  enabled?: number | boolean | null;
  range_lo?: number | null;
  range_hi?: number | null;
}

export interface ConstraintGraphNodeInput {
  node_id: string;
  /** H15：设备位号 / 所属工段 / 所属区域——约束规则的设备、工段、区域作用域靠它们定位。 */
  node_code?: string | null;
  parent_stage_code?: string | null;
  parent_area_code?: string | null;
  process_code?: string | null;
  linked_field_code?: string | null;
  physical_constraints_json?: string | unknown | null;
  equipment_class?: string | null;
}

export interface ConstraintBalanceInput {
  id?: string | number | null;
  process_code?: string | null;
  balance_kind?: string | null;
  status?: string | null;
  contract_version?: number | string | null;
  definition_v2_json?: string | unknown | null;
  definition_sha256?: string | null;
  approved_by_user_id?: number | null;
  valid_until?: string | null;
}

export interface ConstraintCycleInput {
  cycle_id: number;
  cycle_type?: string | null;
  phase?: string | null;
  runtime_mode?: string | null;
  started_at?: string | null;
  ended_at?: string | null;
}

export interface ConstraintCompilerInput {
  process_code: string;
  operation?: ConstraintOperation;
  task_id?: number | null;
  snapshot_ref?: string | null;
  fields?: ConstraintFieldInput[];
  industrial_limits?: ConstraintLimitInput[];
  constraint_rules?: ConstraintRuleInput[];
  expression_rules?: ConstraintExpressionRuleInput[];
  mechanism_correlations?: ConstraintMechanismInput[];
  graph_nodes?: ConstraintGraphNodeInput[];
  reconciliation_models?: ConstraintBalanceInput[];
  cycle?: ConstraintCycleInput | null;
  current_values?: Record<string, number>;
  current_units?: UnitMap;
  proposed_units?: UnitMap;
  required_fields?: string[];
  require_balance?: boolean;
  require_cycle_mode?: boolean;
  ood_evidence?: { ready: boolean; reason?: string | null } | null;
}

export interface CandidateEvaluation {
  passed: boolean;
  reasons: string[];
  checked_constraint_ids: string[];
  warnings?: string[];
  undetermined_constraint_ids?: string[];
  constraint_set_sha256: string;
}

export class ConstraintCompilerError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ConstraintCompilerError';
    this.code = code;
  }
}

const OPTIMIZER_OPERATIONS = new Set<ConstraintOperation>(['WHAT_IF', 'REVERSE', 'GPBO', 'STRATEGY_POINT']);
const HARD_SEVERITIES = new Set(['hard', 'HARD', 'critical', 'CRITICAL']);

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function asBool(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}

function asText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

function parseJson(value: unknown): unknown | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

function isHard(value: unknown, fallback = true): boolean {
  const normalized = asText(value);
  return normalized ? HARD_SEVERITIES.has(normalized) : fallback;
}

function source(type: string, id: string | number | null | undefined, revision: unknown = null): ConstraintSource {
  return {
    source_type: type,
    source_id: id === null || id === undefined || String(id).trim() === '' ? `${type}:unknown` : String(id),
    source_revision: asText(revision),
  };
}

function scope(processCode: string, fieldCodes: string[] = [], nodeId: string | null = null, cycleId: number | null = null) {
  return {
    process_code: processCode,
    field_codes: [...new Set(fieldCodes)].sort(),
    node_id: nodeId,
    cycle_id: cycleId,
  };
}

function scalarMetadata(values: Record<string, unknown>): Record<string, JsonScalar> {
  const out: Record<string, JsonScalar> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || finite(value)) out[key] = value as JsonScalar;
  }
  return out;
}

function constraintId(kind: ConstraintKind, sourceValue: ConstraintSource, fields: string[], suffix = ''): string {
  const key = `${kind}|${sourceValue.source_type}|${sourceValue.source_id}|${fields.slice().sort().join(',')}|${suffix}`;
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  return `o1:${kind.toLowerCase()}:${Math.abs(hash).toString(36)}`;
}

function makeConstraint(args: {
  kind: ConstraintKind;
  hard?: boolean;
  status?: 'READY' | 'BLOCKED';
  processCode: string;
  fields?: string[];
  nodeId?: string | null;
  cycleId?: number | null;
  source: ConstraintSource;
  operator: CompiledConstraint['operator'];
  lower?: number | null;
  upper?: number | null;
  unit?: string | null;
  dimension?: string | null;
  expression?: unknown | null;
  metadata?: Record<string, unknown>;
  reason?: string | null;
  suffix?: string;
}): CompiledConstraint {
  const fields = [...new Set(args.fields ?? [])].filter(Boolean).sort();
  return {
    constraint_id: constraintId(args.kind, args.source, fields, args.suffix),
    kind: args.kind,
    hard: args.hard !== false,
    status: args.status ?? 'READY',
    scope: scope(args.processCode, fields, args.nodeId ?? null, args.cycleId ?? null),
    source: args.source,
    operator: args.operator,
    lower: args.lower ?? null,
    upper: args.upper ?? null,
    unit: args.unit ?? null,
    dimension: args.dimension ?? null,
    expression: args.expression ?? null,
    metadata: scalarMetadata(args.metadata ?? {}),
    reason: args.reason ?? null,
  };
}

function sortConstraints(items: CompiledConstraint[]): CompiledConstraint[] {
  return items.slice().sort((a, b) =>
    `${a.kind}|${a.constraint_id}`.localeCompare(`${b.kind}|${b.constraint_id}`));
}

function parseMonotonic(value: unknown): Record<string, 1 | -1> | null {
  const parsed = parseJson(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const out: Record<string, 1 | -1> = {};
  for (const [key, direction] of Object.entries(parsed as Record<string, unknown>)) {
    if ((direction === 1 || direction === -1) && key.trim()) out[key] = direction;
    else return null;
  }
  return out;
}

function parseExpression(value: unknown): { ast: ExprNode | null; fields: string[]; error: string | null } {
  const ast = parseJson(value);
  if (!ast) return { ast: null, fields: [], error: 'EXPRESSION_JSON_INVALID' };
  const checked = validateExprAst(ast);
  if (!checked.ok) return { ast: null, fields: [], error: 'EXPRESSION_AST_INVALID' };
  const typed = ast as ExprNode;
  return { ast: typed, fields: collectFields(typed).sort(), error: null };
}

function emptyAdapters(): ConstraintSetAdapters {
  return {
    what_if: { bounds: {}, limits: [] },
    reverse_inference: { feature_bounds: {}, mv_whitelist: [] },
    gpbo: { bounds: {}, max_step_change: {}, mechanism_constraints: [] },
    strategy_point: { mv_whitelist: [], bounds: {}, physical_constraints: [] },
  };
}

function activeScope(processCode: string, rowProcess: unknown): boolean {
  const value = asText(rowProcess);
  return value === null || value === processCode;
}

function tableExists(db: DB, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function columnExists(db: DB, table: string, column: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column));
}

function readTaskContext(db: DB, taskId: number | null | undefined, processCode: string): Partial<ConstraintCompilerInput> {
  if (!taskId || !tableExists(db, 'analysis_tasks')) return {};
  const task = db.prepare('SELECT * FROM analysis_tasks WHERE id=?').get(taskId) as Record<string, unknown> | undefined;
  if (!task) throw new ConstraintCompilerError('TASK_NOT_FOUND', `任务 ${taskId} 不存在`);
  const out: Partial<ConstraintCompilerInput> = {};
  const cycleId = finite(task.cycle_id) ? task.cycle_id : null;
  if (cycleId !== null && tableExists(db, 'operation_cycles')) {
    const cycle = db.prepare('SELECT * FROM operation_cycles WHERE cycle_id=?').get(cycleId) as Record<string, unknown> | undefined;
    if (cycle) {
      out.cycle = {
        cycle_id: cycleId,
        cycle_type: asText(cycle.cycle_type),
        phase: asText(task.cycle_phase_hours) ?? null,
        runtime_mode: asText(task.runtime_mode) ?? asText(cycle.runtime_mode),
        started_at: asText(cycle.started_at),
        ended_at: asText(cycle.ended_at),
      };
    }
  }
  if (tableExists(db, 'task_process_metric_values')) {
    out.current_values = readTaskNumericValues(taskId, db);
    out.current_units = readTaskSourceUnits(taskId, db);
  }
  if (asText(task.process_code) && asText(task.process_code) !== processCode) {
    throw new ConstraintCompilerError('PROCESS_SCOPE_MISMATCH', `任务 ${taskId} 不属于工艺 ${processCode}`);
  }
  return out;
}

function readGraphNodes(db: DB, processCode: string): ConstraintGraphNodeInput[] {
  // H15：作用域定位列（位号 / 工段 / 区域）在老库可能缺列，按实有列取，缺的当没有。
  const nodeColumns = new Set((db.prepare("SELECT name FROM pragma_table_info('cp_graph_nodes')").all() as Array<{ name: string }>).map(row => row.name));
  const scopeColumns = ['node_code', 'parent_stage_code', 'parent_area_code'].filter(column => nodeColumns.has(column));
  return db.prepare(
    `SELECT node_id, ${scopeColumns.length ? scopeColumns.join(', ') + ', ' : ''}process_code, linked_field_code, physical_constraints_json, equipment_class FROM cp_graph_nodes WHERE is_active = 1 AND (process_code = ? OR process_code IS NULL) ORDER BY node_id ASC`
  ).all(processCode) as ConstraintGraphNodeInput[];
}

function readSources(db: DB, input: ConstraintCompilerInput): ConstraintCompilerInput {
  const processCode = input.process_code;
  const out: ConstraintCompilerInput = { ...input };
  const task = readTaskContext(db, input.task_id, processCode);
  out.current_values = input.current_values ?? task.current_values ?? {};
  out.current_units = input.current_units ?? (input.current_values === undefined ? task.current_units : {}) ?? {};
  out.cycle = input.cycle ?? task.cycle ?? null;

  if (!input.fields && tableExists(db, 'field_dictionary')) {
    const rows = db.prepare(
      'SELECT * FROM field_dictionary WHERE (process_code = ? OR process_code IS NULL) ORDER BY field_code ASC'
    ).all(processCode) as Array<Record<string, unknown>>;
    const dimensions = tableExists(db, 'field_type_dimensions')
      ? db.prepare('SELECT standard_field_type, m_exp, l_exp, t_exp, theta_exp, dimensionless FROM field_type_dimensions ORDER BY standard_field_type, pack_id').all() as Array<Record<string, unknown>>
      : [];
    const dimensionMap = new Map<string, string>();
    for (const row of dimensions) {
      const type = asText(row.standard_field_type);
      if (!type || dimensionMap.has(type)) continue;
      dimensionMap.set(type, [row.m_exp, row.l_exp, row.t_exp, row.theta_exp, row.dimensionless].map(String).join(','));
    }
    out.fields = rows.map(row => ({
      field_code: String(row.field_code),
      field_name: asText(row.field_name),
      process_code: asText(row.process_code),
      field_category: asText(row.field_category),
      data_type: asText(row.data_type),
      unit: asText(row.unit),
      standard_field_type: asText(row.standard_field_type),
      dimension: dimensionMap.get(String(row.standard_field_type ?? '')) ?? null,
      safe_range_min: finite(row.safe_range_min) ? row.safe_range_min : null,
      safe_range_max: finite(row.safe_range_max) ? row.safe_range_max : null,
      constraint_type: asText(row.constraint_type),
      variable_role: asText(row.variable_role),
      decision_role: asText(row.decision_role),
      quantity_kind: asText(row.quantity_kind),
      canonical_unit: asText(row.canonical_unit),
      is_manipulable: row.is_manipulable as number | null,
      max_step_change: finite(row.max_step_change) ? row.max_step_change : null,
      monotonic_json: asText(row.monotonic_json),
    }));
  } else out.fields = input.fields ?? [];

  if (!input.industrial_limits && tableExists(db, 'industrial_limits')) {
    out.industrial_limits = db.prepare(
      'SELECT * FROM industrial_limits WHERE enabled = 1 ORDER BY param_code ASC'
    ).all() as ConstraintLimitInput[];
  } else out.industrial_limits = input.industrial_limits ?? [];
  if (!input.constraint_rules && tableExists(db, 'constraint_rules')) {
    out.constraint_rules = db.prepare('SELECT * FROM constraint_rules WHERE enabled = 1 ORDER BY id ASC').all() as ConstraintRuleInput[];
  } else out.constraint_rules = input.constraint_rules ?? [];
  if (!input.expression_rules && tableExists(db, 'expression_rules')) {
    out.expression_rules = db.prepare('SELECT * FROM expression_rules WHERE enabled = 1 ORDER BY id ASC').all() as ConstraintExpressionRuleInput[];
  } else out.expression_rules = input.expression_rules ?? [];
  if (!input.mechanism_correlations && tableExists(db, 'mechanism_correlations')) {
    out.mechanism_correlations = db.prepare('SELECT * FROM mechanism_correlations WHERE enabled = 1 ORDER BY id ASC').all() as ConstraintMechanismInput[];
  } else out.mechanism_correlations = input.mechanism_correlations ?? [];
  if (!input.graph_nodes && tableExists(db, 'cp_graph_nodes')) {
    out.graph_nodes = readGraphNodes(db, processCode);
  } else out.graph_nodes = input.graph_nodes ?? [];
  if (!input.reconciliation_models && tableExists(db, 'reconciliation_models')) {
    out.reconciliation_models = db.prepare(
      'SELECT * FROM reconciliation_models WHERE process_code = ? ORDER BY version DESC, id DESC'
    ).all(processCode) as ConstraintBalanceInput[];
  } else out.reconciliation_models = input.reconciliation_models ?? [];
  return out;
}

function extractPhysicalBounds(value: unknown, fieldCodes: Set<string>, out: Array<{ fieldCode: string; lower: number | null; upper: number | null; path: string }>, path = ''): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const object = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(object)) {
    const nextPath = path ? `${path}.${key}` : key;
    if (fieldCodes.has(key) && child && typeof child === 'object' && !Array.isArray(child)) {
      const range = child as Record<string, unknown>;
      const lower = range.lower ?? range.min ?? range.safe_range_min;
      const upper = range.upper ?? range.max ?? range.safe_range_max;
      if (lower != null || upper != null) out.push({fieldCode:key,lower:lower==null?null:finite(lower)?lower:NaN,upper:upper==null?null:finite(upper)?upper:NaN,path:nextPath});
    }
    extractPhysicalBounds(child, fieldCodes, out, nextPath);
  }
}

/**
 * 该字段是否**显式声明**为无量纲量。
 *
 * v70 的量类枚举里 `RATIO` / `DIMENSIONLESS` / `COUNT` 表示"这个量本来就没有单位"，
 * 与"单位不知道"（`UNKNOWN` 或整列留空）是两件完全不同的事。优化操作要求 MV 字段带
 * 单位与量纲，目的是防止"拿不知道单位的数去比边界"；对确实无量纲的量套这条要求，
 * 逼出来的只能是一个假单位。
 *
 * V6.4 Q1 收口时由 R2 真实窗口旅程逼出来：D3 把 `recycle_ratio`（循环比）的
 * `decision_role` 正确标成 `MV`，它随之进入 MV 白名单，于是每次 O1 编译都报
 * `UNIT_MISSING:recycle_ratio` + `DIMENSION_MISSING:recycle_ratio` 并整条流水线 BLOCKED。
 * 判据改为守"是否真的知道它的量纲"这项能力：显式无量纲即算已知，`UNKNOWN` 仍然报缺。
 */
function isDeclaredDimensionless(field: ConstraintFieldInput): boolean {
  const kind = asText(field.quantity_kind)?.toUpperCase();
  return kind === 'RATIO' || kind === 'DIMENSIONLESS' || kind === 'COUNT';
}

function hasExplicitMv(field: ConstraintFieldInput): boolean {
  return asText(field.variable_role)?.toUpperCase() === 'MV'
    || asText(field.decision_role)?.toUpperCase() === 'MV'
    || asBool(field.is_manipulable);
}

/**
 * H15：约束规则（constraint_rules）的作用域与口径。
 *
 * constraint_rules 表**没有** process_code 列；作用域由 target_scope_type + target_scope_code 表达：
 *  - metric：scope_code 是字段码（旧代码里也写作 field）；
 *  - unit：scope_code 是设备位号 / 节点 id；
 *  - stage / area：scope_code 是工段 / 区域码；
 *  - global：scope_code 恒为 '*'，上下界是元规则自己的阈值参数（占量程百分比、连续点数……），**不是字段取值边界**；
 *  - 空类型 + 空码或等于工艺码：整工艺规则（沿用旧口径）。
 * 触发表达式 trigger_expression：库里是自由文本（描述性，仓内没有任何文本解析器，规则引擎也不解析它）；
 * 只有以 { 开头的才按 AST JSON 走与表达式规则同一套校验。
 */
const RULE_VALUE_LIMIT_TYPES = new Set(['safety_boundary', 'parameter_limit', 'equipment_load', 'energy_constraint', 'emission_constraint', 'raw_material_constraint']);
const RULE_BLOCKING_ACTIONS = new Set(['block', 'hard', 'critical']);

/** 命中动作 → 是否硬：block 才硬；warn / notify 是提示。动作缺失按硬处理（fail-closed）。 */
function ruleIsHard(hitAction: unknown): boolean {
  const normalized = asText(hitAction)?.toLowerCase();
  return normalized ? RULE_BLOCKING_ACTIONS.has(normalized) : true;
}

type RuleScopeResolution =
  | { applicable: false }
  | { applicable: true; fields: string[]; uncompilable: { code: string; reason: string } | null; meta: boolean };

function resolveRuleScope(
  rule: ConstraintRuleInput,
  processCode: string,
  fieldCodes: Set<string>,
  nodes: ConstraintGraphNodeInput[],
  triggerFields: string[],
): RuleScopeResolution {
  const scopeType = asText(rule.target_scope_type)?.toLowerCase() ?? '';
  const scopeCode = asText(rule.target_scope_code) ?? '';
  const ruleType = asText(rule.rule_type)?.toLowerCase() ?? '';
  if (scopeType === 'global') return { applicable: true, fields: [], uncompilable: null, meta: true };
  let fields: string[] = [];
  let unbindable: string | null = null;
  const processNodes = nodes.filter(n => activeScope(processCode, n.process_code));
  if (scopeCode === processCode || (scopeType === '' && scopeCode === '')) {
    // 整工艺规则（沿用旧口径）：不指向某个参数；触发表达式里出现的字段只用于定位展示，不当作被约束的参数。
    fields = triggerFields.filter(code => fieldCodes.has(code));
    unbindable = '整工艺规则未绑定到具体参数';
  } else if (scopeType === 'metric' || scopeType === 'field') {
    if (!fieldCodes.has(scopeCode)) return { applicable: false };
    fields = [scopeCode];
  } else if (scopeType === 'unit') {
    const node = processNodes.find(n => n.node_id === scopeCode || asText(n.node_code) === scopeCode);
    if (!node) return { applicable: false };
    const linked = asText(node.linked_field_code);
    if (linked && fieldCodes.has(linked)) fields = [linked];
    else unbindable = '设备作用域的规则未绑定到具体参数';
  } else if (scopeType === 'stage' || scopeType === 'area') {
    const hit = processNodes.some(n => asText(scopeType === 'stage' ? n.parent_stage_code : n.parent_area_code) === scopeCode);
    if (!hit) return { applicable: false };
    unbindable = scopeType === 'stage' ? '工段作用域的规则不对应单个参数' : '区域作用域的规则不对应单个参数';
  } else return { applicable: false };

  if (ruleType === 'forbidden_adjustment') return { applicable: true, fields, meta: false, uncompilable: { code: 'RULE_ADJUSTMENT_SEMANTICS', reason: '禁调类规则的上下界是调整幅度而不是取值边界，暂无法编入约束集' } };
  if (unbindable) return { applicable: true, fields, meta: false, uncompilable: { code: 'RULE_SCOPE_NOT_BINDABLE', reason: unbindable } };
  if (!RULE_VALUE_LIMIT_TYPES.has(ruleType)) return { applicable: true, fields, meta: false, uncompilable: { code: 'RULE_TYPE_UNSUPPORTED', reason: '规则类型的上下界口径未知，暂无法编入约束集' } };
  return { applicable: true, fields, uncompilable: null, meta: false };
}

/**
 * H17：约束规则的统一分类——编译器（compile）与第二道规则（rule-engine-service.checkRestoredRecommendations）共用，
 * 保证「同一条规则对同一建议」两处判定同源，不各写一份作用域解析。
 */
type ParsedTrigger = { ast: ExprNode | null; fields: string[]; error: string | null };
export type ScopedRuleClass =
  | { kind: 'skip' }
  | { kind: 'meta' | 'expression_invalid' | 'bound_invalid' | 'bounded'; hard: boolean; lower: number | null; upper: number | null; parsed: ParsedTrigger | null; fields: string[] }
  | { kind: 'structured'; hard: boolean; lower: null; upper: null; parsed: null; fields: string[]; binding: RuleBinding }
  | { kind: 'uncompilable'; hard: boolean; lower: number | null; upper: number | null; parsed: ParsedTrigger | null; fields: string[]; code: string; reason: string };

export function classifyScopedRule(rule: ConstraintRuleInput, processCode: string, fieldCodes: Set<string>, nodes: ConstraintGraphNodeInput[]): ScopedRuleClass {
  const triggerText = asText(rule.trigger_expression);
  const parsed = triggerText !== null && triggerText.startsWith('{') ? parseExpression(triggerText) : null;
  const resolved = resolveRuleScope(rule, processCode, fieldCodes, nodes, parsed ? parsed.fields : []);
  if (!resolved.applicable) return { kind: 'skip' };
  const hard = ruleIsHard(rule.hit_action);
  const lower = finite(rule.lower_bound) ? rule.lower_bound : null;
  const upper = finite(rule.upper_bound) ? rule.upper_bound : null;
  const common = { hard, lower, upper, parsed, fields: resolved.fields };
  if (parsed && !parsed.ast) return { kind: 'expression_invalid', ...common };
  if (resolved.meta) return { kind: 'meta', ...common };
  // V6.8 H18：带结构化绑定的规则按绑定解释（禁调 / 聚合量上下限 / 偏差限），不再看规则类型与上下界；
  // 作用域是否适用仍由 resolveRuleScope 决定（上面 skip 已处理）。没有绑定的旧文本规则走下面原有分类，仍标不可编译。
  const bindingForm = asText(rule.binding_form);
  const bindingJson = asText(rule.binding_json);
  if (bindingForm !== null || bindingJson !== null) {
    const parsedBinding = parseBinding(bindingForm, bindingJson);
    // 绑定存在却无法解析：与上下界无效同口径 fail-closed（硬规则编译阻断、第二道拦截）。
    if (!parsedBinding.ok) return { kind: 'bound_invalid', ...common };
    const bound = bindingFields(parsedBinding.binding);
    const unknownField = bound.find(code => !fieldCodes.has(code));
    if (unknownField !== undefined) {
      return { kind: 'uncompilable', ...common, fields: bound.filter(code => fieldCodes.has(code)), code: 'RULE_BINDING_FIELD_UNKNOWN', reason: '结构化约束绑定的参数不在本工艺的字段字典里，暂无法编入约束集' };
    }
    return { kind: 'structured', hard, lower: null, upper: null, parsed: null, fields: bound, binding: parsedBinding.binding };
  }
  let notCompilable = resolved.uncompilable;
  if (!notCompilable && lower === null && upper === null) notCompilable = { code: 'RULE_NO_BOUNDS', reason: parsed?.ast ? '规则只有触发表达式、没有上下界，触发条件的违规语义未定义，暂无法编入约束集' : '规则没有数值上下界，触发条件是描述性文本，暂无法编入约束集' };
  if (!notCompilable && lower !== null && upper !== null && lower >= upper) return { kind: 'bound_invalid', ...common };
  if (notCompilable) return { kind: 'uncompilable', ...common, code: notCompilable.code, reason: notCompilable.reason };
  return { kind: 'bounded', ...common };
}

/** H17：第二道规则读取约束规则所需的上下文（与 readSources 同源的字段 / 节点 / 规则读取）。 */
export function readScopedRuleContext(db: DB, processCode: string): {
  field_codes: Set<string>;
  field_names: Map<string, string>;
  nodes: ConstraintGraphNodeInput[];
  rules: ConstraintRuleInput[];
} {
  const fieldCodes = new Set<string>();
  const fieldNames = new Map<string, string>();
  if (tableExists(db, 'field_dictionary')) {
    const rows = db.prepare('SELECT field_code, field_name FROM field_dictionary WHERE (process_code = ? OR process_code IS NULL) ORDER BY field_code ASC').all(processCode) as Array<{ field_code: string; field_name: string | null }>;
    for (const row of rows) { fieldCodes.add(String(row.field_code)); const name = asText(row.field_name); if (name) fieldNames.set(String(row.field_code), name); }
  }
  const nodes = tableExists(db, 'cp_graph_nodes') ? readGraphNodes(db, processCode) : [];
  const rules = tableExists(db, 'constraint_rules')
    ? (db.prepare('SELECT * FROM constraint_rules WHERE enabled = 1 ORDER BY id ASC').all() as ConstraintRuleInput[]).filter(row => activeScope(processCode, row.process_code))
    : [];
  return { field_codes: fieldCodes, field_names: fieldNames, nodes, rules };
}

export class ConstraintCompilerService {
  compileForProcess(processCode: string, options: {
    operation?: ConstraintOperation;
    taskId?: number | null;
    snapshotRef?: string | null;
    requiredFields?: string[];
    requireBalance?: boolean;
    requireCycleMode?: boolean;
    oodEvidence?: { ready: boolean; reason?: string | null } | null;
  } = {}, db?: DB): ConstraintSet {
    const normalized = processCode.trim();
    if (!normalized) throw new ConstraintCompilerError('PROCESS_CODE_REQUIRED', 'process_code 不能为空');
    const sourceDb = db ?? getDatabase();
    return this.compile(readSources(sourceDb, {
      process_code: normalized,
      operation: options.operation,
      task_id: options.taskId ?? null,
      snapshot_ref: options.snapshotRef ?? null,
      required_fields: options.requiredFields,
      require_balance: options.requireBalance,
      require_cycle_mode: options.requireCycleMode,
      ood_evidence: options.oodEvidence,
    }), sourceDb);
  }

  compile(input: ConstraintCompilerInput, db?: DB): ConstraintSet {
    const processCode = input.process_code.trim();
    if (!processCode) throw new ConstraintCompilerError('PROCESS_CODE_REQUIRED', 'process_code 不能为空');
    const operation = input.operation ?? 'INSPECT';
    if (!CONSTRAINT_OPERATIONS.includes(operation)) throw new ConstraintCompilerError('OPERATION_INVALID', `不支持的约束操作 ${operation}`);
    const fields = (input.fields ?? []).filter(field => activeScope(processCode, field.process_code)).slice().sort((a, b) => a.field_code.localeCompare(b.field_code));
    const limits = (input.industrial_limits ?? []).filter(limit => limit.enabled === undefined || asBool(limit.enabled)).slice().sort((a, b) => a.param_code.localeCompare(b.param_code));
    const failures: string[] = [];
    const warnings: string[] = [];
    const constraints: CompiledConstraint[] = [];
    const adapters = emptyAdapters();
    const fieldMap = new Map(fields.map(field => [field.field_code, field]));
    const nativeUnits: UnitMap = Object.fromEntries(fields.map(f=>[f.field_code,asText(f.unit)]));
    type PartialBound = { lower: number | null; upper: number | null; unit: string | null; ids: string[] };
    const bounds = new Map<string, PartialBound>();
    const present = (v: unknown) => v !== null && v !== undefined;
    const invalid = (lo: unknown, hi: unknown) => (present(lo) && !finite(lo)) || (present(hi) && !finite(hi))
      || (finite(lo) && finite(hi) && lo >= hi);
    const op = (lo: number|null, hi:number|null) => lo!==null && hi!==null ? 'between' : lo!==null ? 'min' : 'max';
    const addBound = (code: string, item: CompiledConstraint) => {
      const prior = bounds.get(code);
      const lower = prior?.lower == null ? item.lower : item.lower===null ? prior.lower : Math.max(prior.lower,item.lower);
      const upper = prior?.upper == null ? item.upper : item.upper===null ? prior.upper : Math.min(prior.upper,item.upper);
      if (lower!==null && upper!==null && lower >= upper) failures.push(`CONSTRAINT_CONFLICT:${code}`);
      else bounds.set(code,{lower,upper,unit:item.unit ?? prior?.unit ?? null,ids:[...(prior?.ids??[]),item.constraint_id]});
    };
    for (const limit of limits) {
      const code=limit.param_code, src=source('industrial_limits',code);
      const lo=finite(limit.min_value)?limit.min_value:null, hi=finite(limit.max_value)?limit.max_value:null;
      if ((!present(limit.min_value) && !present(limit.max_value)) || invalid(limit.min_value,limit.max_value)) {
        failures.push(`INDUSTRIAL_LIMIT_INVALID:${code}`);
        constraints.push(makeConstraint({kind:'INDUSTRIAL_LIMIT',processCode,fields:[code],source:src,operator:'between',hard:true,status:'BLOCKED',reason:'工业极值没有有效边界'}));
        continue;
      }
      const native=asText(fieldMap.get(code)?.unit), lu=asText(limit.unit);
      if (native && lu && normalizeUnitCode(native)!==normalizeUnitCode(lu)) {
        failures.push(`INDUSTRIAL_LIMIT_UNIT_MISMATCH:${code}`);
        constraints.push(makeConstraint({kind:'INDUSTRIAL_LIMIT',processCode,fields:[code],source:src,operator:op(lo,hi),hard:true,status:'BLOCKED',unit:lu,reason:'工业极值与候选单位不同，不可直接比较'}));
        continue;
      }
      const item=makeConstraint({kind:'INDUSTRIAL_LIMIT',processCode,fields:[code],source:src,operator:op(lo,hi),lower:lo,upper:hi,unit:lu,metadata:{param_name:asText(limit.param_name)}});
      constraints.push(item);
      if (fieldMap.has(code)) addBound(code,item);
    }
    for (const field of fields) {
      const fieldSource = source('field_dictionary', field.field_code);
      const min=field.safe_range_min, max=field.safe_range_max;
      const lo=finite(min)?min:null, hi=finite(max)?max:null;
      // W3-3: legacy/default is SOFT; only an explicit hard bound blocks a point.
      const hard = asText(field.constraint_type)?.toLowerCase()==='hard';
      if (present(min)||present(max)) {
        const bad=invalid(min,max);
        const item=makeConstraint({kind:'FIELD_SAFE_RANGE',processCode,fields:[field.field_code],source:fieldSource,operator:op(lo,hi),
          hard,status:bad?'BLOCKED':'READY',lower:lo,upper:hi,unit:asText(field.unit),dimension:asText(field.dimension),reason:bad?'安全范围无效':null});
        constraints.push(item);
        if (bad) (hard?failures:warnings).push(`FIELD_SAFE_RANGE_INVALID:${field.field_code}`);
        else addBound(field.field_code,item);
      }
      if (finite(field.max_step_change) && field.max_step_change >= 0) {
        constraints.push(makeConstraint({ kind: 'STEP_LIMIT', processCode, fields: [field.field_code], source: fieldSource, operator: 'delta_abs_max', upper: field.max_step_change, unit: asText(field.unit), dimension: asText(field.dimension), metadata: { max_step_change: field.max_step_change } }));
      }
      const monotonic = parseMonotonic(field.monotonic_json);
      if (field.monotonic_json && !monotonic) {
        failures.push(`MONOTONICITY_INVALID:${field.field_code}`);
        constraints.push(makeConstraint({ kind: 'MONOTONICITY', processCode, fields: [field.field_code], source: fieldSource, operator: 'monotonic', hard: true, status: 'BLOCKED', reason: 'monotonic_json 不是合法的 {field: 1|-1} 映射' }));
      } else if (monotonic) {
        for (const [target, direction] of Object.entries(monotonic)) {
          constraints.push(makeConstraint({ kind: 'MONOTONICITY', processCode, fields: [field.field_code, target], source: fieldSource, operator: 'monotonic', hard: true, metadata: { source_field: field.field_code, target_field: target, direction,
            source_baseline_unit:input.current_units?.[field.field_code]??null, target_baseline_unit:input.current_units?.[target]??null,
            source_candidate_unit:input.proposed_units?.[field.field_code]??nativeUnits[field.field_code]??null,target_prediction_unit:nativeUnits[target]??null } }));
        }
      }
    }

    const mvWhitelist = fields.filter(hasExplicitMv).map(field => field.field_code).sort();
    if (mvWhitelist.length > 0) {
      constraints.push(makeConstraint({ kind: 'MV_WHITELIST', processCode, fields: mvWhitelist, source: source('field_dictionary', 'mv_whitelist'), operator: 'membership', metadata: { count: mvWhitelist.length } }));
    } else if (OPTIMIZER_OPERATIONS.has(operation)) {
      failures.push('MV_WHITELIST_MISSING');
      constraints.push(makeConstraint({ kind: 'MV_WHITELIST', processCode, source: source('field_dictionary', 'mv_whitelist'), operator: 'membership', hard: true, status: 'BLOCKED', reason: '优化操作没有明确的 MV 白名单' }));
    }
    for (const fieldCode of input.required_fields ?? []) {
      if (!mvWhitelist.includes(fieldCode)) failures.push(`NON_MV_FIELD:${fieldCode}`);
      const field = fieldMap.get(fieldCode);
      if (!field) failures.push(`FIELD_NOT_FOUND:${fieldCode}`);
    }

    for (const fieldCode of mvWhitelist) {
      const field = fieldMap.get(fieldCode);
      if (!field) continue;
      if (OPTIMIZER_OPERATIONS.has(operation)) {
        // 显式无量纲的量（比值/计数）没有单位是**正确状态**，不是信息缺失；
        // 量类为 UNKNOWN 或未标注的字段仍然照旧报缺。
        const dimensionless = isDeclaredDimensionless(field);
        if (!asText(field.unit) && !dimensionless) failures.push(`UNIT_MISSING:${fieldCode}`);
        if (!asText(field.dimension) && !dimensionless) failures.push(`DIMENSION_MISSING:${fieldCode}`);
        // Search bounds are checked after intersecting all sources.
      }
    }
    adapters.reverse_inference.mv_whitelist = mvWhitelist.slice();
    adapters.gpbo.max_step_change = Object.fromEntries(constraints.filter(item => item.kind === 'STEP_LIMIT' && item.upper !== null).flatMap(item => item.scope.field_codes.map(fieldCode => [fieldCode, item.upper as number])));
    adapters.strategy_point.mv_whitelist = mvWhitelist.slice();
    adapters.strategy_point.bounds = { ...adapters.gpbo.bounds };

    // H15：约束规则按作用域真实语义收录（见 resolveRuleScope）。bounds 在此之前已含字段安全范围与工业极值，
    // 硬规则（block）的数值边界与既有边界取交集——与设备工作区同一套做法，使 adapters 与 evaluateCandidate 口径一致。
    {
      const ruleFieldCodes = new Set(fields.map(field => field.field_code));
      const ruleNodes = input.graph_nodes ?? [];
      for (const rule of (input.constraint_rules ?? []).filter(row => row.enabled === undefined || asBool(row.enabled)).filter(row => activeScope(processCode, row.process_code))) {
        const cls = classifyScopedRule(rule, processCode, ruleFieldCodes, ruleNodes);
        if (cls.kind === 'skip') continue;
        const ruleId = rule.id ?? rule.rule_code ?? 'unknown';
        const ruleSource = source('constraint_rules', rule.id ?? rule.rule_code);
        const ruleHard = cls.hard;
        const lower = cls.lower;
        const upper = cls.upper;
        const kind: ConstraintKind = asText(rule.rule_type)?.toLowerCase().includes('interlock') ? 'INTERLOCK' : 'EXPRESSION_RULE';
        const triggerText = asText(rule.trigger_expression);
        const baseMetadata = { rule_code: asText(rule.rule_code), rule_name: asText(rule.rule_name), scope_type: asText(rule.target_scope_type), scope_code: asText(rule.target_scope_code), hit_action: asText(rule.hit_action), trigger_form: triggerText === null ? 'none' : cls.parsed ? 'ast' : 'text' };
        if (cls.kind === 'expression_invalid') {
          // 写成 AST JSON 却校验不过：fail-closed（硬规则整体阻断），与表达式规则同一判据。
          if (ruleHard) failures.push(`RULE_EXPRESSION_INVALID:${ruleId}`);
          constraints.push(makeConstraint({ kind, processCode, fields: cls.fields, source: ruleSource, operator: 'expression', hard: ruleHard, status: ruleHard ? 'BLOCKED' : 'READY', expression: null, metadata: baseMetadata, reason: '约束规则表达式不可验证' }));
          continue;
        }
        if (cls.kind === 'meta') {
          // 全局元规则：上下界是元规则自己的阈值，由规则引擎按 rule_code 判定；编译集如实收录并标明执行方，不当取值边界。
          constraints.push(makeConstraint({ kind, processCode, source: ruleSource, operator: 'expression', hard: ruleHard, expression: null, metadata: { ...baseMetadata, enforced_by: 'RULE_ENGINE_META', threshold_lower: lower, threshold_upper: upper } }));
          continue;
        }
        if (cls.kind === 'bound_invalid') {
          if (ruleHard) failures.push(`RULE_BOUND_INVALID:${ruleId}`);
          constraints.push(makeConstraint({ kind, processCode, fields: cls.fields, source: ruleSource, operator: 'between', hard: ruleHard, status: ruleHard ? 'BLOCKED' : 'READY', lower, upper, metadata: baseMetadata, reason: '规则上下界无效' }));
          continue;
        }
        if (cls.kind === 'structured') {
          // H18：结构化绑定——收入约束集（不当取值边界、不并入 bounds）；判定走 evaluateBinding（evaluateCandidate 与第二道规则共用）。
          constraints.push(makeConstraint({ kind, processCode, fields: cls.fields, source: ruleSource, operator: 'expression', hard: ruleHard, expression: null, metadata: { ...baseMetadata, binding_form: cls.binding.form, binding_json: canonicalBindingJson(cls.binding), binding_unit_plan_json: JSON.stringify(freezeBindingUnits(cls.binding, { currentUnits: input.current_units ?? {}, proposedUnits: input.proposed_units ?? nativeUnits, nativeUnits }, db)) } }));
          continue;
        }
        if (cls.kind === 'uncompilable') {
          // 不可编译：不静默丢弃——收录一条带原因的约束并给集合挂警告（集合降级为 DEGRADED），调用方据此如实披露。
          warnings.push(`RULE_NOT_COMPILED:${ruleId}`);
          constraints.push(makeConstraint({ kind, processCode, fields: cls.fields, source: ruleSource, operator: 'expression', hard: ruleHard, expression: null, metadata: { ...baseMetadata, not_compilable_code: cls.code, lower_bound: lower, upper_bound: upper }, reason: cls.reason }));
          continue;
        }
        const ruleOperator: CompiledConstraint['operator'] = lower !== null && upper !== null ? 'between' : lower !== null ? 'min' : 'max';
        for (const fieldCode of cls.fields) {
          const item = makeConstraint({ kind, processCode, fields: [fieldCode], source: ruleSource, operator: ruleOperator, hard: ruleHard, lower, upper, unit: asText(fieldMap.get(fieldCode)?.unit), metadata: baseMetadata });
          constraints.push(item);
          if (ruleHard) addBound(fieldCode,item);
        }
      }
    }

    for (const rule of (input.expression_rules ?? []).filter(row => row.enabled === undefined || asBool(row.enabled)).filter(row => activeScope(processCode, row.process_code))) {
      const parsed = parseExpression(rule.expr_json);
      const hard = isHard(rule.severity, true);
      const item = makeConstraint({ kind: 'EXPRESSION_RULE', processCode, fields: parsed.fields, source: source('expression_rules', rule.id ?? rule.name), operator: 'expression', hard, status: parsed.error && hard ? 'BLOCKED' : 'READY', expression: parsed.ast, reason: parsed.error ? '表达式必须通过布尔 AST 校验' : null });
      constraints.push(item);
      if (parsed.error && hard) failures.push(`${parsed.error}:${rule.id ?? rule.name ?? 'unknown'}`);
    }

    for (const mechanism of (input.mechanism_correlations ?? []).filter(row => row.enabled === undefined || asBool(row.enabled)).filter(row => activeScope(processCode, row.process_code))) {
      const parsed = parseExpression(mechanism.expr_json);
      const hard = isHard(mechanism.severity, false);
      constraints.push(makeConstraint({ kind: 'MECHANISM_DOMAIN', processCode, fields: parsed.fields, source: source('mechanism_correlations', mechanism.id ?? mechanism.name), operator: 'expression', hard, status: parsed.error && hard ? 'BLOCKED' : 'READY', expression: parsed.ast, lower: finite(mechanism.range_lo) ? mechanism.range_lo : null, upper: finite(mechanism.range_hi) ? mechanism.range_hi : null, metadata: { range_lo: finite(mechanism.range_lo) ? mechanism.range_lo : null, range_hi: finite(mechanism.range_hi) ? mechanism.range_hi : null }, reason: parsed.error ? '机理域表达式不可验证' : null }));
      if (parsed.error && hard) failures.push(`MECHANISM_EXPRESSION_INVALID:${mechanism.id ?? mechanism.name ?? 'unknown'}`);
    }

    const fieldCodes = new Set(fields.map(field => field.field_code));
    for (const node of (input.graph_nodes ?? []).filter(row => activeScope(processCode, row.process_code))) {
      const parsed = parseJson(node.physical_constraints_json);
      if (node.physical_constraints_json && !parsed) {
        failures.push(`EQUIPMENT_WORKSPACE_INVALID:${node.node_id}`);
        constraints.push(makeConstraint({ kind: 'EQUIPMENT_WORKSPACE', processCode, fields: node.linked_field_code ? [node.linked_field_code] : [], nodeId: node.node_id, source: source('cp_graph_nodes', node.node_id), operator: 'between', hard: true, status: 'BLOCKED', reason: '设备工作区 JSON 不可解析' }));
        continue;
      }
      const ranges: Array<{ fieldCode: string; lower: number | null; upper: number | null; path: string }> = [];
      if (node.linked_field_code && parsed && typeof parsed === 'object') {
        const object = parsed as Record<string, unknown>;
        const lower = object.lower ?? object.min ?? object.safe_range_min;
        const upper = object.upper ?? object.max ?? object.safe_range_max;
        if (lower != null || upper != null) ranges.push({fieldCode:node.linked_field_code,lower:lower==null?null:finite(lower)?lower:NaN,upper:upper==null?null:finite(upper)?upper:NaN,path:node.linked_field_code});
      }
      extractPhysicalBounds(parsed, fieldCodes, ranges);
      for (const range of ranges) {
        if (invalid(range.lower,range.upper)) { failures.push(`EQUIPMENT_WORKSPACE_INVALID:${node.node_id}`); continue; }
        const item = makeConstraint({kind:'EQUIPMENT_WORKSPACE',processCode,fields:[range.fieldCode],nodeId:node.node_id,source:source('cp_graph_nodes',node.node_id),operator:op(range.lower,range.upper),lower:range.lower,upper:range.upper,unit:asText(fieldMap.get(range.fieldCode)?.unit),metadata:{path:range.path,equipment_class:asText(node.equipment_class)}});
        constraints.push(item); addBound(range.fieldCode,item);
      }
    }
    adapters.strategy_point.physical_constraints = constraints.filter(item => ['EQUIPMENT_WORKSPACE', 'INTERLOCK', 'MASS_BALANCE', 'ENERGY_BALANCE', 'MECHANISM_DOMAIN'].includes(item.kind)).map(item => ({ constraint_id: item.constraint_id, kind: item.kind, fields: item.scope.field_codes, hard: item.hard }));

    const balanceRows = (input.reconciliation_models ?? []).filter(row => activeScope(processCode, row.process_code));
    const activeBalances = balanceRows.filter(row => ['active', 'approved', 'published'].includes(asText(row.status)?.toLowerCase() ?? '') && String(row.contract_version ?? '') === '2');
    if (input.require_balance && activeBalances.length === 0) failures.push('BALANCE_MODEL_MISSING');
    for (const balance of activeBalances) {
      const definition = parseJson(balance.definition_v2_json);
      const kind = asText(balance.balance_kind)?.toUpperCase() === 'ENERGY' ? 'ENERGY_BALANCE' : 'MASS_BALANCE';
      const valid = Boolean(definition && typeof definition === 'object');
      if (!valid) {
        failures.push(`BALANCE_DEFINITION_INVALID:${balance.id ?? kind}`);
      }
      const item = makeConstraint({ kind, processCode, source: source('reconciliation_models', balance.id ?? kind, balance.definition_sha256), fields: [], operator: 'expression', hard: true, status: valid ? 'READY' : 'BLOCKED', expression: definition, reason: valid ? null : '守恒模型 definition_v2_json 不可解析' });
      constraints.push(item);
    }

    if (input.require_cycle_mode) {
      if (!input.cycle) {
        failures.push('CYCLE_MODE_MISSING');
        constraints.push(makeConstraint({ kind: 'CYCLE_MODE', processCode, source: source('analysis_tasks', input.task_id ?? 'cycle'), operator: 'membership', hard: true, status: 'BLOCKED', reason: '该优化操作要求显式周期/模式' }));
      } else {
        constraints.push(makeConstraint({ kind: 'CYCLE_MODE', processCode, cycleId: input.cycle.cycle_id, source: source('operation_cycles', input.cycle.cycle_id), operator: 'membership', metadata: { cycle_type: asText(input.cycle.cycle_type), phase: asText(input.cycle.phase), runtime_mode: asText(input.cycle.runtime_mode) } }));
      }
    }
    if (input.ood_evidence) {
      const ready = input.ood_evidence.ready === true;
      constraints.push(makeConstraint({ kind: 'OOD_EVIDENCE', processCode, source: source('uq_evidence', input.task_id ?? 'request'), operator: 'membership', hard: true, status: ready ? 'READY' : 'BLOCKED', reason: ready ? null : input.ood_evidence.reason ?? '缺少 OOD/最小证据' }));
      if (!ready) failures.push('OOD_EVIDENCE_MISSING');
    }

    for (const [fieldCode, bound] of bounds) {
      if (bound.lower!==null && bound.upper!==null) adapters.what_if.bounds[fieldCode]=[bound.lower,bound.upper];
    }
    if (OPTIMIZER_OPERATIONS.has(operation)) for (const code of mvWhitelist) {
      if (!adapters.what_if.bounds[code]) failures.push(`BOUNDS_MISSING:${code}`);
    }
    adapters.what_if.limits = Object.entries(adapters.what_if.bounds).sort(([a], [b]) => a.localeCompare(b)).map(([field_code, pair]) => ({ field_code, min: pair[0], max: pair[1], unit: asText(fieldMap.get(field_code)?.unit) }));
    adapters.reverse_inference.feature_bounds = Object.fromEntries(Object.entries(adapters.what_if.bounds).sort(([a], [b]) => a.localeCompare(b)));
    adapters.gpbo.bounds = Object.fromEntries(Object.entries(adapters.what_if.bounds).sort(([a], [b]) => a.localeCompare(b)));
    adapters.strategy_point.bounds = Object.fromEntries(Object.entries(adapters.what_if.bounds).sort(([a], [b]) => a.localeCompare(b)));
    adapters.gpbo.mechanism_constraints = constraints.filter(item => item.kind === 'MECHANISM_DOMAIN').map(item => ({ constraint_id: item.constraint_id, expr: item.expression, hard: item.hard, fields: item.scope.field_codes }));

    const uniqueFailures = [...new Set(failures)].sort();
    const uniqueWarnings = [...new Set(warnings)].sort();
    const status: ConstraintSet['status'] = uniqueFailures.length > 0 ? 'BLOCKED' : uniqueWarnings.length > 0 ? 'DEGRADED' : 'READY';
    const base = {
      contract: CONSTRAINT_SET_CONTRACT,
      compiler_version: CONSTRAINT_COMPILER_VERSION,
      process_code: processCode,
      operation,
      task_id: input.task_id ?? null,
      snapshot_ref: input.snapshot_ref ?? null,
      status,
      constraints: sortConstraints(constraints),
      mv_whitelist: mvWhitelist,
      current_values: Object.fromEntries(Object.entries(input.current_values ?? {}).filter(([, value]) => finite(value)).sort(([a], [b]) => a.localeCompare(b))),
      failure_codes: uniqueFailures,
      warning_codes: uniqueWarnings,
      adapters,
    };
    return withConstraintSetHash(base);
  }

  evaluateCandidate(set: ConstraintSet, candidate: Record<string, number>, options: { currentValues?: Record<string, number>; currentUnits?: UnitMap; predictedValues?: Record<string,number> } = {}): CandidateEvaluation {
    // A one-sided box is insufficient to generate points, but can check a supplied point.
    const supplied = Object.keys(candidate);
    const reasons = set.status === 'BLOCKED' ? set.failure_codes.filter(reason => {
      if (!reason.startsWith('BOUNDS_MISSING:') || !supplied.length) return true;
      const code=reason.slice('BOUNDS_MISSING:'.length);
      return !set.constraints.some(c=>c.status==='READY' && c.scope.field_codes.includes(code) && ['min','max','between'].includes(c.operator)
        && (finite(c.lower)||finite(c.upper)));
    }) : [];
    const warnings: string[] = [], undetermined = new Set<string>();
    const checked = new Set<string>();
    const baselineValues: Record<string, number> = { ...set.current_values, ...(options.currentValues ?? {}) };
    const values: Record<string, number> = { ...baselineValues, ...candidate };
    const candidateFields = Object.keys(candidate).sort();
    if (reasons.length) return { passed: false, reasons, checked_constraint_ids: [], constraint_set_sha256: set.content_sha256 };
    for (const fieldCode of candidateFields) {
      const value = candidate[fieldCode];
      if (!finite(value)) reasons.push(`NON_FINITE_CANDIDATE:${fieldCode}`);
      if (!set.mv_whitelist.includes(fieldCode)) reasons.push(`NON_MV_FIELD:${fieldCode}`);
      const pointBounds=set.constraints.filter(c=>c.status==='READY' && ['between','min','max'].includes(c.operator)
        && c.scope.field_codes.includes(fieldCode) && (finite(c.lower)||finite(c.upper)));
      if (!pointBounds.length) reasons.push(`BOUNDS_MISSING:${fieldCode}`);
      for (const b of pointBounds) {
        checked.add(b.constraint_id);
        if ((b.lower!==null && value<b.lower) || (b.upper!==null && value>b.upper)) {
          (b.hard?reasons:warnings).push(`${b.hard?'OUT_OF_BOUNDS':'SOFT_OUT_OF_BOUNDS'}:${fieldCode}`);
        }
      }
    }
    for (const item of set.constraints) {
      if (item.status === 'BLOCKED' || (!item.hard && typeof item.metadata.binding_form !== 'string')) continue;
      if (item.kind === 'STEP_LIMIT') {
        const fieldCode = item.scope.field_codes[0];
        const baseline = baselineValues[fieldCode];
        const next = candidate[fieldCode];
        checked.add(item.constraint_id);
        if (next !== undefined && !finite(baseline)) reasons.push(`STEP_BASELINE_MISSING:${fieldCode}`);
        else if (next !== undefined && item.upper !== null && Math.abs(next - baseline) > item.upper) reasons.push(`STEP_LIMIT_EXCEEDED:${fieldCode}`);
      } else if (item.operator === 'expression' && item.expression) {
        checked.add(item.constraint_id);
        const expression = item.expression as ExprNode;
        const missing = collectFields(expression).filter(fieldCode => !finite(values[fieldCode]));
        if (missing.length > 0) reasons.push(`EXPRESSION_VALUES_MISSING:${item.constraint_id}`);
        else {
          try { if (!evaluateExprAst(expression, values)) reasons.push(`EXPRESSION_VIOLATION:${item.constraint_id}`); }
          catch { reasons.push(`EXPRESSION_EVALUATION_BLOCKED:${item.constraint_id}`); }
        }
      } else if (typeof item.metadata.binding_form === 'string' && typeof item.metadata.binding_json === 'string') {
        // V6.8 H18：规则的结构化绑定（禁调 / 聚合量上下限 / 偏差限）。候选值当作点值建议，当前值取基线；与第二道规则共用 evaluateBinding。
        const parsedBinding = parseBinding(item.metadata.binding_form, item.metadata.binding_json);
        if (!parsedBinding.ok) { (item.hard?reasons:warnings).push(`STRUCTURED_RULE_INVALID:${item.constraint_id}`); continue; }
        const proposed: Record<string, { lo: number; hi: number }> = {};
        for (const [fieldCode, value] of Object.entries(candidate)) if (finite(value)) proposed[fieldCode] = { lo: value, hi: value };
        const raw = parseJson(item.metadata.binding_unit_plan_json);
        const frozen = (raw && typeof raw==='object' && !Array.isArray(raw) ? raw : {}) as FrozenBindingUnits;
        // An externally replaced baseline is not the frozen observation. Accept its
        // coordinate only when the caller explicitly supplies the same measured unit.
        for (const code of Object.keys(options.currentValues ?? {})) {
          if (frozen[code]?.current && normalizeUnitCode(options.currentUnits?.[code])!==normalizeUnitCode(frozen[code].current?.from)) {
            frozen[code] = {...frozen[code],current:null};
          }
        }
        const outcome = evaluateBindingWithFrozenUnits(parsedBinding.binding, { current: baselineValues, proposed }, frozen);
        if (outcome.state === 'not_applicable') continue;
        checked.add(item.constraint_id);
        if (outcome.state === 'violated') (item.hard?reasons:warnings).push(`STRUCTURED_RULE_VIOLATION:${item.constraint_id}`);
        else if (outcome.state === 'undetermined') { checked.delete(item.constraint_id); undetermined.add(item.constraint_id); (item.hard?reasons:warnings).push(`STRUCTURED_RULE_VALUES_MISSING:${item.constraint_id}`); }
      } else if (item.kind === 'MONOTONICITY') {
        const sourceField = item.metadata.source_field, targetField = item.metadata.target_field;
        if (typeof sourceField!=='string' || typeof targetField!=='string' || !Object.prototype.hasOwnProperty.call(candidate,sourceField)) continue;
        const s0=baselineValues[sourceField], s1=candidate[sourceField], t0=baselineValues[targetField], t1=options.predictedValues?.[targetField];
        // Compare signs within each field, never absolute values of different quantities.
        // An unchanged source imposes no change direction. A missing prediction is
        // explicitly undetermined; baseline fallback or a proposed target is not a prediction.
        const coord = (key:string) => typeof item.metadata[key]==='string' ? normalizeUnitCode(String(item.metadata[key])) : '';
        const sourceUnit=Object.prototype.hasOwnProperty.call(options.currentValues??{},sourceField)
          ? normalizeUnitCode(options.currentUnits?.[sourceField]) : coord('source_baseline_unit');
        const targetUnit=Object.prototype.hasOwnProperty.call(options.currentValues??{},targetField)
          ? normalizeUnitCode(options.currentUnits?.[targetField]) : coord('target_baseline_unit');
        const sameSource=!!sourceUnit && sourceUnit===coord('source_candidate_unit');
        const sameTarget=!!targetUnit && targetUnit===coord('target_prediction_unit');
        if (sameSource && finite(s0)&&finite(s1)&&s0===s1) continue;
        if (!sameSource||!sameTarget||!finite(s0)||!finite(s1)||!finite(t0)||!finite(t1)) {
          undetermined.add(item.constraint_id); warnings.push(`MONOTONIC_EVIDENCE_MISSING:${item.constraint_id}`); continue;
        }
        checked.add(item.constraint_id);
        const sourceDir=s1>s0?1:-1, targetDir=t1>t0?1:t1<t0?-1:0;
        if (targetDir && sourceDir*targetDir!==item.metadata.direction) reasons.push(`MONOTONICITY_VIOLATION:${item.constraint_id}`);
      }
    }
    return { passed: reasons.length === 0, warnings:[...new Set(warnings)].sort(), undetermined_constraint_ids:[...undetermined].sort(), reasons: [...new Set(reasons)].sort(), checked_constraint_ids: [...checked].sort(), constraint_set_sha256: set.content_sha256 };
  }

  toOptimizerPayload(set: ConstraintSet): Record<string, unknown> {
    const missing=set.mv_whitelist.filter(code=>!set.adapters.gpbo.bounds[code]).map(code=>`BOUNDS_MISSING:${code}`);
    return {
      bounds: set.adapters.gpbo.bounds,
      feature_bounds: set.adapters.reverse_inference.feature_bounds,
      limits: set.adapters.what_if.limits,
      max_step_change: set.adapters.gpbo.max_step_change,
      mechanism_constraints: set.adapters.gpbo.mechanism_constraints,
      mv_whitelist: set.mv_whitelist,
      current_values: set.current_values,
      constraint_set_sha256: set.content_sha256,
      constraint_status: missing.length ? 'BLOCKED' : set.status,
      constraint_failures: [...new Set([...set.failure_codes,...missing])].sort(),
    };
  }
}

export const constraintCompilerService = new ConstraintCompilerService();

export { CONSTRAINT_KINDS };
