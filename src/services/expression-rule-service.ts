/**
 * V5.3 E1 — 规则引擎 2.0：跨字段表达式约束（受限布尔 AST）
 *
 * 定位：既有 rule-engine-service 仅支持单字段 safe_range 硬/软约束，跨字段关系
 * （A>B、A-B≥Δ、条件联锁）表达不了。本服务提供一套「受限布尔表达式 AST」的
 * 校验 / 求值 / 人语化 + CRUD + 双道拦截评估入口 checkExpressionRules。
 *
 * 安全红线（永久规则 & 本战线要求）：
 *   - 除 JSON.parse + 递归结构/类型校验外，**无任何动态执行**（无 eval/Function/new Function）。
 *   - 未知字段 → 本条规则整体跳过并产出 loud warning（既不判违规也不静默）。
 *   - 除零 → 同样跳过 + warning。
 *   - == 用 1e-9 容差；其余比较严格。
 *
 * AST 形态（Fable 定稿，严格遵守）：
 *   ExprNode =
 *     | { t:'field', code:string }
 *     | { t:'const', v:number }
 *     | { t:'bin',   op, l:ExprNode, r:ExprNode }   // op ∈ + - * / > >= < <= == != and or
 *     | { t:'not',   x:ExprNode }
 *     | { t:'fn',    name, args:ExprNode[] }         // 受限数值函数白名单
 *   根节点求值结果必须是布尔（根 op ∈ 比较/逻辑）。语义 = 约束成立即通过，求值为 false 即违规。
 */

import { getDatabase } from '../main/database';

// ─── AST 类型 ────────────────────────────────────────────────────────────────

export type BinOp = '+' | '-' | '*' | '/' | '>' | '>=' | '<' | '<=' | '==' | '!=' | 'and' | 'or';
export type FnName = 'pow' | 'exp' | 'ln' | 'sqrt' | 'abs' | 'min' | 'max';

export type ExprNode =
  | { t: 'field'; code: string }
  | { t: 'const'; v: number }
  | { t: 'bin'; op: BinOp; l: ExprNode; r: ExprNode }
  | { t: 'not'; x: ExprNode }
  | { t: 'fn'; name: FnName; args: ExprNode[] };

const ARITH_OPS = new Set<BinOp>(['+', '-', '*', '/']);
const CMP_OPS = new Set<BinOp>(['>', '>=', '<', '<=', '==', '!=']);
const LOGIC_OPS = new Set<BinOp>(['and', 'or']);
const ALL_OPS = new Set<BinOp>([...ARITH_OPS, ...CMP_OPS, ...LOGIC_OPS]);
const FN_ARITY: Record<FnName, number> = { pow: 2, exp: 1, ln: 1, sqrt: 1, abs: 1, min: 2, max: 2 };
const FN_NAMES = new Set<FnName>(Object.keys(FN_ARITY) as FnName[]);

const MAX_NODES = 50;
const MAX_DEPTH = 10;
const EQ_TOL = 1e-9;

// ─── 校验 ────────────────────────────────────────────────────────────────────

export interface ValidateResult {
  ok: boolean;
  error?: string;
  node_count?: number;
  depth?: number;
}

/**
 * 存储前校验：非法即拒存并给中文错误。
 * 校验项：节点数 ≤50、深度 ≤10、op 白名单、const 有限数、field.code 非空字符串、
 * 且**静态类型可推导**——根节点类型必须为布尔（根 op ∈ 比较/逻辑，或 not）。
 * 字段恒为数值类型，算符/比较/逻辑的操作数类型在存储期即可静态判定，类型不匹配直接拒存。
 */
export function validateExprAst(ast: unknown, opts?: { root?: 'boolean' | 'number' }): ValidateResult {
  const expectedRoot = opts?.root ?? 'boolean';
  let count = 0;

  // 递归：返回该子树的静态类型（'number' | 'boolean'），非法则抛中文错误。
  const infer = (node: unknown, depth: number): 'number' | 'boolean' => {
    count++;
    if (count > MAX_NODES) throw new Error(`表达式节点数超过上限（>${MAX_NODES}）`);
    if (depth > MAX_DEPTH) throw new Error(`表达式嵌套深度超过上限（>${MAX_DEPTH}）`);
    if (node === null || typeof node !== 'object') throw new Error('表达式节点必须为对象');
    const n = node as Record<string, unknown>;

    switch (n.t) {
      case 'field': {
        if (typeof n.code !== 'string' || n.code.trim() === '') throw new Error('field 节点的 code 必须为非空字符串');
        return 'number';
      }
      case 'const': {
        if (typeof n.v !== 'number' || !Number.isFinite(n.v)) throw new Error('const 节点的 v 必须为有限数字');
        return 'number';
      }
      case 'not': {
        const xt = infer(n.x, depth + 1);
        if (xt !== 'boolean') throw new Error('not 只能作用于布尔子表达式');
        return 'boolean';
      }
      case 'fn': {
        if (typeof n.name !== 'string' || !FN_NAMES.has(n.name as FnName)) {
          throw new Error(`不支持的函数：${String(n.name)}`);
        }
        if (!Array.isArray(n.args)) throw new Error(`函数「${n.name}」的 args 必须为数组`);
        const name = n.name as FnName;
        if (n.args.length !== FN_ARITY[name]) throw new Error(`函数「${name}」必须有 ${FN_ARITY[name]} 个参数`);
        for (const arg of n.args) {
          if (infer(arg, depth + 1) !== 'number') throw new Error(`函数「${name}」的参数必须为数值表达式`);
        }
        return 'number';
      }
      case 'bin': {
        const op = n.op as BinOp;
        if (typeof op !== 'string' || !ALL_OPS.has(op)) throw new Error(`不支持的运算符：${String(n.op)}`);
        const lt = infer(n.l, depth + 1);
        const rt = infer(n.r, depth + 1);
        if (ARITH_OPS.has(op)) {
          if (lt !== 'number' || rt !== 'number') throw new Error(`算术运算符「${op}」的操作数必须为数值`);
          return 'number';
        }
        if (CMP_OPS.has(op)) {
          if (lt !== 'number' || rt !== 'number') throw new Error(`比较运算符「${op}」的操作数必须为数值`);
          return 'boolean';
        }
        // 逻辑
        if (lt !== 'boolean' || rt !== 'boolean') throw new Error(`逻辑运算符「${op}」的操作数必须为布尔表达式`);
        return 'boolean';
      }
      default:
        throw new Error(`未知的节点类型：${String(n.t)}`);
    }
  };

  try {
    const rootType = infer(ast, 1);
    if (rootType !== expectedRoot) {
      throw new Error(expectedRoot === 'boolean' ? '根表达式必须求值为布尔（顶层须为比较或逻辑运算）' : '根表达式必须求值为数值');
    }
    return { ok: true, node_count: count, depth: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ─── 求值 ────────────────────────────────────────────────────────────────────

/** 求值时的「跳过本条规则」信号——缺失字段 / 除零 / 类型异常，携带中文原因。 */
export class ExprEvalSkip extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = 'ExprEvalSkip';
  }
}

/**
 * 求值受限布尔 AST。field 取 valuesMap[code]：
 *   - 缺失/非有限 → 抛 ExprEvalSkip（调用方据此跳过本条规则并产出 loud warning）
 *   - 除零 → 抛 ExprEvalSkip
 * 返回根结果（布尔）。假定 ast 已过 validateExprAst（类型已静态保证），仍做防御性运行期守卫。
 */
export function evaluateExprAst(ast: ExprNode, valuesMap: Record<string, number>): boolean {
  const ev = createEvaluator(valuesMap);
  const out = ev(ast);
  if (typeof out !== 'boolean') throw new ExprEvalSkip('根表达式未求值为布尔');
  return out;
}

/** 求值受限数值 AST，供机理关联式库使用。 */
export function evaluateExprNumeric(ast: ExprNode, valuesMap: Record<string, number>): number {
  const out = createEvaluator(valuesMap)(ast);
  if (typeof out !== 'number' || !Number.isFinite(out)) throw new ExprEvalSkip('根表达式未求值为有限数值');
  return out;
}

/** 共用受限求值器；仅解释已校验的 AST，绝不进行动态执行。 */
function createEvaluator(valuesMap: Record<string, number>): (node: ExprNode) => number | boolean {
  const ev = (node: ExprNode): number | boolean => {
    switch (node.t) {
      case 'field': {
        const v = valuesMap[node.code];
        if (v === undefined || v === null || typeof v !== 'number' || !Number.isFinite(v)) {
          throw new ExprEvalSkip(`字段「${node.code}」缺失或非有限数值`);
        }
        return v;
      }
      case 'const':
        if (!Number.isFinite(node.v)) throw new ExprEvalSkip('常量为非有限数值');
        return node.v;
      case 'not': {
        const x = ev(node.x);
        if (typeof x !== 'boolean') throw new ExprEvalSkip('not 作用于非布尔结果');
        return !x;
      }
      case 'bin': {
        const l = ev(node.l);
        const r = ev(node.r);
        const op = node.op;
        if (ARITH_OPS.has(op)) {
          if (typeof l !== 'number' || typeof r !== 'number') throw new ExprEvalSkip('算术运算的操作数非数值');
          switch (op) {
            case '+': return l + r;
            case '-': return l - r;
            case '*': return l * r;
            case '/':
              if (r === 0) throw new ExprEvalSkip('表达式出现除零');
              return l / r;
          }
        }
        if (CMP_OPS.has(op)) {
          if (typeof l !== 'number' || typeof r !== 'number') throw new ExprEvalSkip('比较运算的操作数非数值');
          switch (op) {
            case '>': return l > r;
            case '>=': return l >= r;
            case '<': return l < r;
            case '<=': return l <= r;
            case '==': return Math.abs(l - r) < EQ_TOL;
            case '!=': return Math.abs(l - r) >= EQ_TOL;
          }
        }
        // 逻辑
        if (typeof l !== 'boolean' || typeof r !== 'boolean') throw new ExprEvalSkip('逻辑运算的操作数非布尔');
        return op === 'and' ? (l && r) : (l || r);
      }
      case 'fn': {
        if (!FN_NAMES.has(node.name)) throw new ExprEvalSkip('未知的函数');
        if (!Array.isArray(node.args) || node.args.length !== FN_ARITY[node.name]) {
          throw new ExprEvalSkip(`函数「${node.name}」参数数量异常`);
        }
        const args = node.args.map(ev);
        if (args.some((arg) => typeof arg !== 'number' || !Number.isFinite(arg))) throw new ExprEvalSkip(`函数「${node.name}」的参数非有限数值`);
        const numbers = args as number[];
        let result: number;
        switch (node.name) {
          case 'pow': result = Math.pow(numbers[0], numbers[1]); break;
          case 'exp': result = Math.exp(numbers[0]); break;
          case 'ln':
            if (numbers[0] <= 0) throw new ExprEvalSkip('自然对数定义域外');
            result = Math.log(numbers[0]); break;
          case 'sqrt':
            if (numbers[0] < 0) throw new ExprEvalSkip('平方根定义域外');
            result = Math.sqrt(numbers[0]); break;
          case 'abs': result = Math.abs(numbers[0]); break;
          case 'min': result = Math.min(numbers[0], numbers[1]); break;
          case 'max': result = Math.max(numbers[0], numbers[1]); break;
          default: throw new ExprEvalSkip('未知的函数');
        }
        if (!Number.isFinite(result)) throw new ExprEvalSkip('函数结果溢出或非有限');
        return result;
      }
    }
    throw new ExprEvalSkip('未知的节点类型');
  };

  return ev;
}

// ─── 人语描述 ────────────────────────────────────────────────────────────────

const OP_CN: Record<BinOp, string> = {
  '+': '加', '-': '减', '*': '乘', '/': '除以',
  '>': '必须大于', '>=': '必须不小于', '<': '必须小于', '<=': '必须不大于',
  '==': '必须等于', '!=': '必须不等于',
  'and': '且', 'or': '或',
};
const OP_EN: Record<BinOp, string> = {
  '+': 'plus', '-': 'minus', '*': 'times', '/': 'divided by',
  '>': 'must be greater than', '>=': 'must be at least', '<': 'must be less than', '<=': 'must be at most',
  '==': 'must equal', '!=': 'must not equal',
  'and': 'and', 'or': 'or',
};

/** 收集 AST 中出现的全部字段 code（去重，保序）。 */
export function collectFields(ast: ExprNode): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (n: ExprNode): void => {
    if (n.t === 'field') { if (!seen.has(n.code)) { seen.add(n.code); out.push(n.code); } }
    else if (n.t === 'not') walk(n.x);
    else if (n.t === 'bin') { walk(n.l); walk(n.r); }
    else if (n.t === 'fn') n.args.forEach(walk);
  };
  walk(ast);
  return out;
}

/**
 * 生成人语描述：字段名优先 field_dictionary.field_name 回退 code，算符转中文。
 * nameMap 缺省时自行按 collectFields 查库；也可由调用方传入以省一次查询。
 */
export function describeExprAst(ast: ExprNode, nameMap?: Record<string, string>): string {
  const names = nameMap ?? loadFieldNames(collectFields(ast));
  const fmtNum = (v: number): string => (Number.isInteger(v) ? String(v) : String(v));
  const render = (n: ExprNode): string => {
    switch (n.t) {
      case 'field': return names[n.code] || n.code;
      case 'const': return fmtNum(n.v);
      case 'not': return `非（${render(n.x)}）`;
      case 'bin': {
        const label = OP_CN[n.op];
        if (ARITH_OPS.has(n.op)) return `（${render(n.l)} ${label} ${render(n.r)}）`;
        return `${render(n.l)} ${label} ${render(n.r)}`;
      }
      case 'fn': {
        const args = n.args.map(render);
        switch (n.name) {
          case 'pow': return `（${args[0]}）的（${args[1]}）次幂`;
          case 'exp': return `e 的（${args[0]}）次方`;
          case 'ln': return `（${args[0]}）的自然对数`;
          case 'sqrt': return `（${args[0]}）的平方根`;
          case 'abs': return `（${args[0]}）的绝对值`;
          case 'min': return `（${args[0]} 与 ${args[1]} 的较小值）`;
          case 'max': return `（${args[0]} 与 ${args[1]} 的较大值）`;
        }
      }
    }
  };
  return render(ast);
}

/** 英文界面使用的人语描述；字段显示名是业务数据，不强行机翻。 */
export function describeExprAstEn(ast: ExprNode, nameMap?: Record<string, string>): string {
  const names = nameMap ?? loadFieldNames(collectFields(ast));
  const render = (n: ExprNode): string => {
    switch (n.t) {
      case 'field': return names[n.code] || n.code;
      case 'const': return String(n.v);
      case 'not': return `not (${render(n.x)})`;
      case 'bin': {
        const body = `${render(n.l)} ${OP_EN[n.op]} ${render(n.r)}`;
        return ARITH_OPS.has(n.op) ? `(${body})` : body;
      }
      case 'fn': {
        const args = n.args.map(render);
        switch (n.name) {
          case 'pow': return `${args[0]} to the power of ${args[1]}`;
          case 'exp': return `e to the power of ${args[0]}`;
          case 'ln': return `the natural logarithm of ${args[0]}`;
          case 'sqrt': return `the square root of ${args[0]}`;
          case 'abs': return `the absolute value of ${args[0]}`;
          case 'min': return `the smaller of ${args[0]} and ${args[1]}`;
          case 'max': return `the larger of ${args[0]} and ${args[1]}`;
        }
      }
    }
  };
  return render(ast);
}

/** 从 field_dictionary 批量取 field_name（缺失字段不入 map，描述时回退 code）。 */
function loadFieldNames(codes: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (codes.length === 0) return out;
  try {
    const db = getDatabase();
    const placeholders = codes.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT field_code, field_name FROM field_dictionary WHERE field_code IN (${placeholders})`
    ).all(...codes) as Array<{ field_code: string; field_name: string | null }>;
    for (const r of rows) if (r.field_name) out[r.field_code] = r.field_name;
  } catch { /* 无表/异常 → 空 map，描述回退 code */ }
  return out;
}

// ─── CRUD ────────────────────────────────────────────────────────────────────

export interface ExpressionRuleRow {
  id: number;
  name: string;
  process_code: string | null;
  expr_json: string;
  severity: 'hard' | 'soft';
  enabled: number;
  created_at: string;
  updated_at: string | null;
}

/** 列表项：附带解析后的 AST 与人语描述，供 E2 UI 直接渲染。 */
export interface ExpressionRuleView extends ExpressionRuleRow {
  expr: ExprNode | null;
  description: string;
}

export interface SaveExpressionRuleInput {
  id?: number;
  name: string;
  process_code?: string | null;
  expr: ExprNode;                 // AST 对象（服务负责 JSON 序列化落库）
  severity?: 'hard' | 'soft';
  enabled?: boolean;
}

function toView(row: ExpressionRuleRow): ExpressionRuleView {
  let expr: ExprNode | null = null;
  try { expr = JSON.parse(row.expr_json) as ExprNode; } catch { expr = null; }
  return {
    ...row,
    expr,
    description: expr ? describeExprAst(expr) : '(表达式解析失败)',
  };
}

export class ExpressionRuleService {
  validate = validateExprAst;
  evaluate = evaluateExprAst;
  describe = describeExprAst;

  /** 列表：processCode 传入时返回「该工艺规则 + 全局规则(process_code IS NULL)」；不传返回全部。 */
  list(processCode?: string | null): ExpressionRuleView[] {
    const db = getDatabase();
    let rows: ExpressionRuleRow[];
    if (processCode === undefined) {
      rows = db.prepare('SELECT * FROM expression_rules ORDER BY id DESC').all() as ExpressionRuleRow[];
    } else if (processCode === null) {
      rows = db.prepare('SELECT * FROM expression_rules WHERE process_code IS NULL ORDER BY id DESC').all() as ExpressionRuleRow[];
    } else {
      rows = db.prepare(
        'SELECT * FROM expression_rules WHERE process_code IS NULL OR process_code = ? ORDER BY id DESC'
      ).all(processCode) as ExpressionRuleRow[];
    }
    return rows.map(toView);
  }

  /** 保存（新增或更新）。save 前强制 validate，非法抛中文 Error。 */
  save(input: SaveExpressionRuleInput): ExpressionRuleView {
    if (!input || typeof input.name !== 'string' || input.name.trim() === '') {
      throw new Error('规则名称不能为空');
    }
    const v = validateExprAst(input.expr);
    if (!v.ok) throw new Error(`表达式校验失败：${v.error}`);
    const severity: 'hard' | 'soft' = input.severity === 'soft' ? 'soft' : 'hard';
    const processCode = input.process_code == null || input.process_code === '' ? null : String(input.process_code);
    const enabled = input.enabled === false ? 0 : 1;
    const exprJson = JSON.stringify(input.expr);

    const db = getDatabase();
    if (input.id) {
      db.prepare(
        `UPDATE expression_rules
            SET name = ?, process_code = ?, expr_json = ?, severity = ?, enabled = ?, updated_at = datetime('now')
          WHERE id = ?`
      ).run(input.name.trim(), processCode, exprJson, severity, enabled, input.id);
      const row = db.prepare('SELECT * FROM expression_rules WHERE id = ?').get(input.id) as ExpressionRuleRow | undefined;
      if (!row) throw new Error(`未找到 id=${input.id} 的表达式规则`);
      return toView(row);
    }
    const r = db.prepare(
      `INSERT INTO expression_rules (name, process_code, expr_json, severity, enabled)
       VALUES (?, ?, ?, ?, ?)`
    ).run(input.name.trim(), processCode, exprJson, severity, enabled);
    const row = db.prepare('SELECT * FROM expression_rules WHERE id = ?').get(r.lastInsertRowid) as ExpressionRuleRow;
    return toView(row);
  }

  delete(id: number): boolean {
    const db = getDatabase();
    return db.prepare('DELETE FROM expression_rules WHERE id = ?').run(id).changes > 0;
  }

  // ─── 双道拦截评估入口 ─────────────────────────────────────────────────────

  /**
   * 按给定数值上下文评估所有生效的表达式规则。
   * @param valuesMap field_code → 数值（调用方已叠加预测值/建议中点）
   * @param processCode 任务所属工艺；生效规则 = 全局(process_code NULL) + 同工艺
   * @returns 违规数组（含 severity、人语描述、参与字段实际值快照）+ loud warnings
   */
  checkExpressionRules(valuesMap: Record<string, number>, processCode: string | null): ExpressionCheckResult {
    const out: ExpressionCheckResult = { violations: [], warnings: [] };
    let rows: ExpressionRuleRow[];
    try {
      const db = getDatabase();
      rows = db.prepare(
        `SELECT * FROM expression_rules
          WHERE enabled = 1 AND (process_code IS NULL OR process_code = ?)`
      ).all(processCode) as ExpressionRuleRow[];
    } catch {
      return out; // 无表/异常 → 无违规（与既有规则引擎 fail-safe 一致）
    }

    for (const row of rows) {
      let ast: ExprNode;
      try {
        ast = JSON.parse(row.expr_json) as ExprNode;
      } catch {
        out.warnings.push(`[表达式规则] 规则「${row.name}」(#${row.id}) 的 expr_json 解析失败，已跳过`);
        continue;
      }
      const fields = collectFields(ast);
      const nameMap = loadFieldNames(fields);
      // 参与字段实际值快照（仅取上下文中存在的）
      const snapshot: Record<string, number> = {};
      for (const f of fields) if (valuesMap[f] !== undefined) snapshot[f] = valuesMap[f];

      let result: boolean;
      try {
        result = evaluateExprAst(ast, valuesMap);
      } catch (e) {
        if (e instanceof ExprEvalSkip) {
          out.warnings.push(`[表达式规则·跳过] 规则「${row.name}」(#${row.id}) ${e.reason}，本条规则整体跳过（不判违规）`);
        } else {
          out.warnings.push(`[表达式规则·跳过] 规则「${row.name}」(#${row.id}) 求值异常：${(e as Error).message}，已跳过`);
        }
        continue;
      }

      if (result) continue; // 约束成立 → 通过
      // 求值为 false → 违规
      const severity: 'hard' | 'soft' = row.severity === 'soft' ? 'soft' : 'hard';
      out.violations.push({
        rule_id: row.id,
        rule_name: row.name,
        severity,
        violation_level: severity === 'hard' ? 'HARD_VIOLATION' : 'SOFT_WARNING',
        description: describeExprAst(ast, nameMap),
        description_en: describeExprAstEn(ast, nameMap),
        fields,
        field_values: snapshot,
      });
    }
    return out;
  }
}

export interface ExpressionRuleViolation {
  rule_id: number;
  rule_name: string;
  severity: 'hard' | 'soft';
  violation_level: 'HARD_VIOLATION' | 'SOFT_WARNING';
  description: string;          // 人语描述
  description_en: string;       // 英文界面人语描述
  fields: string[];            // 参与字段 code
  field_values: Record<string, number>; // 参与字段实际值快照
}

export interface ExpressionCheckResult {
  violations: ExpressionRuleViolation[];
  warnings: string[];
}

export const expressionRuleService = new ExpressionRuleService();
