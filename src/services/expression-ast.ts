/**
 * 受限布尔/数值表达式 AST —— 纯核心（无数据库依赖）。
 *
 * 由 expression-rule-service.ts 抽出（2026-07-23，V6.0 DF1）：类型 / 校验 / 求值 /
 * 字段收集这套「与 AST 结构相关、不触库」的逻辑独立成模块，使得**仓内工具**
 * （如 tools/data-factory 数据工厂）可直接 import 复用同一个受限求值器，而不必
 * 通过 expression-rule-service → main/database 链拉入 Electron/SQLite 运行时。
 *
 * 安全红线（全局裁定 3 / 永久规则表达式红线）：
 *   - 除 JSON 结构/类型校验外，**无任何动态执行**（无 eval/Function/new Function）。
 *   - 未知字段 / 除零 / 定义域外 → 抛 ExprEvalSkip，由调用方决定跳过策略。
 *   - == 用 1e-9 容差；其余比较严格。
 *   - 本模块是**唯一求值路径**：任何新增数值/规则求值必须复用此处，禁止新建 parser。
 *
 * expression-rule-service.ts 从本模块 re-export 全部符号，既有 import 点零改动。
 */

// ─── AST 类型 ────────────────────────────────────────────────────────────────

export type BinOp = '+' | '-' | '*' | '/' | '>' | '>=' | '<' | '<=' | '==' | '!=' | 'and' | 'or';
export type FnName = 'pow' | 'exp' | 'ln' | 'sqrt' | 'abs' | 'min' | 'max';

export type ExprNode =
  | { t: 'field'; code: string }
  | { t: 'const'; v: number }
  | { t: 'bin'; op: BinOp; l: ExprNode; r: ExprNode }
  | { t: 'not'; x: ExprNode }
  | { t: 'fn'; name: FnName; args: ExprNode[] };

export const ARITH_OPS = new Set<BinOp>(['+', '-', '*', '/']);
const CMP_OPS = new Set<BinOp>(['>', '>=', '<', '<=', '==', '!=']);
const LOGIC_OPS = new Set<BinOp>(['and', 'or']);
const ALL_OPS = new Set<BinOp>([...ARITH_OPS, ...CMP_OPS, ...LOGIC_OPS]);
export const FN_ARITY: Record<FnName, number> = { pow: 2, exp: 1, ln: 1, sqrt: 1, abs: 1, min: 2, max: 2 };
export const FN_NAMES = new Set<FnName>(Object.keys(FN_ARITY) as FnName[]);

const MAX_NODES = 50;
const MAX_DEPTH = 10;
// Floating-point representation tolerance, not an engineering or regulatory tolerance.
const EQ_ABS_FLOOR = 1e-9;
function equalNumbers(a: number, b: number): boolean {
  const tolerance = Math.max(EQ_ABS_FLOOR, 8 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)));
  return a === b || Math.abs(a - b) < tolerance;
}
function finiteArithmetic(value: number): number {
  if (!Number.isFinite(value)) throw new ExprEvalSkip('算术结果溢出或非有限');
  return value;
}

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
 * 且**静态类型可推导**——根节点类型必须符合 opts.root（默认布尔）。
 */
export function validateExprAst(ast: unknown, opts?: { root?: 'boolean' | 'number' }): ValidateResult {
  const expectedRoot = opts?.root ?? 'boolean';
  let count = 0;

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
  constructor(public readonly reason: string, public readonly code: 'MISSING_VALUE'|'EVALUATION_ERROR' = 'EVALUATION_ERROR') {
    super(reason);
    this.name = 'ExprEvalSkip';
  }
}

/** 求值受限布尔 AST（假定已过 validateExprAst，仍做防御性运行期守卫）。 */
export function evaluateExprAst(ast: ExprNode, valuesMap: Record<string, number>): boolean {
  const ev = createEvaluator(valuesMap);
  const out = ev(ast);
  if (typeof out !== 'boolean') throw new ExprEvalSkip('根表达式未求值为布尔');
  return out;
}

/** 求值受限数值 AST，供机理关联式库 / 数据工厂机理层使用。 */
export function evaluateExprNumeric(ast: ExprNode, valuesMap: Record<string, number>): number {
  const out = createEvaluator(valuesMap)(ast);
  if (typeof out !== 'number' || !Number.isFinite(out)) throw new ExprEvalSkip('根表达式未求值为有限数值');
  return out;
}

/** 共用受限求值器；仅解释已校验的 AST，绝不进行动态执行。 */
export function createEvaluator(valuesMap: Record<string, number>): (node: ExprNode) => number | boolean {
  const ev = (node: ExprNode): number | boolean => {
    switch (node.t) {
      case 'field': {
        const v = valuesMap[node.code];
        if (v === undefined || v === null || typeof v !== 'number' || !Number.isFinite(v)) {
          throw new ExprEvalSkip(`字段「${node.code}」缺失或非有限数值`, v === undefined || v === null ? 'MISSING_VALUE' : 'EVALUATION_ERROR');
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
        const op = node.op;
        if (op === 'and' || op === 'or') {
          if (typeof l !== 'boolean') throw new ExprEvalSkip('逻辑运算的操作数非布尔');
          if (op === 'and' ? !l : l) return l;
          const rhs = ev(node.r);
          if (typeof rhs !== 'boolean') throw new ExprEvalSkip('逻辑运算的操作数非布尔');
          return rhs;
        }
        const r = ev(node.r);
        if (ARITH_OPS.has(op)) {
          if (typeof l !== 'number' || typeof r !== 'number') throw new ExprEvalSkip('算术运算的操作数非数值');
          switch (op) {
            case '+': return finiteArithmetic(l + r);
            case '-': return finiteArithmetic(l - r);
            case '*': return finiteArithmetic(l * r);
            case '/':
              if (r === 0) throw new ExprEvalSkip('表达式出现除零');
              return finiteArithmetic(l / r);
          }
        }
        if (CMP_OPS.has(op)) {
          if (typeof l !== 'number' || typeof r !== 'number') throw new ExprEvalSkip('比较运算的操作数非数值');
          switch (op) {
            case '>': return l > r;
            case '>=': return l >= r;
            case '<': return l < r;
            case '<=': return l <= r;
            case '==': return equalNumbers(l, r);
            case '!=': return !equalNumbers(l, r);
          }
        }
        throw new ExprEvalSkip('未知的二元运算');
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

// ─── 字段收集 ────────────────────────────────────────────────────────────────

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
