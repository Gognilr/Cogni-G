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
// AST 纯核心已抽出至 expression-ast.ts（无 DB 依赖，供 tools/data-factory 等仓内工具复用）。
// 本服务从其 import 后**原样 re-export**，保证既有 `import { X } from './expression-rule-service'` 零改动。
import {
  ARITH_OPS,
  FN_ARITY,
  FN_NAMES,
  type BinOp,
  type FnName,
  type ExprNode,
  type ValidateResult,
  validateExprAst,
  ExprEvalSkip,
  evaluateExprAst,
  evaluateExprNumeric,
  collectFields,
} from './expression-ast';

export {
  type BinOp,
  type FnName,
  type ExprNode,
  type ValidateResult,
  validateExprAst,
  ExprEvalSkip,
  evaluateExprAst,
  evaluateExprNumeric,
  collectFields,
};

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
    const out: ExpressionCheckResult = { violations: [], warnings: [], evaluated: 0, skipped: 0 };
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
        out.skipped += 1;
        if (e instanceof ExprEvalSkip) {
          out.warnings.push(`[表达式规则·跳过] 规则「${row.name}」(#${row.id}) ${e.reason}，本条规则整体跳过（不判违规）`);
        } else {
          out.warnings.push(`[表达式规则·跳过] 规则「${row.name}」(#${row.id}) 求值异常：${(e as Error).message}，已跳过`);
        }
        continue;
      }

      out.evaluated += 1;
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
  /** V6.8 S4-2b：真正求出结论（通过或违规）的规则个数。 */
  evaluated: number;
  /** V6.8 S4-2b：缺字段 / 除零 / 求值异常而整体跳过（未判定）的规则个数。 */
  skipped: number;
}

export const expressionRuleService = new ExpressionRuleService();
