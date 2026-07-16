/**
 * G6 物性计算库 — 主进程侧关联式求值器
 *
 * 职责：
 *   1. 从 property_correlations 表查询并评估 Antoine / polynomial 关联式
 *   2. 解析 field_dictionary.compute_expr（如 Tsat/Psat 表达式），在不依赖 ML 服务的情况下同步计算派生字段值
 *   3. propLookup：先尝试调 ML /prop_lookup（CoolProp），source='none' 时回退关联式
 *
 * 与 ML 服务的关系：
 *   - ML /prop_lookup 只用 CoolProp（Python 侧）
 *   - 本服务只用 DB 关联式（同步，主进程侧）
 *   - 两者独立，CoolProp 缺失时本服务可单独工作
 */

import { getDatabase } from '../main/database';

// ─── 类型 ────────────────────────────────────────────────────────────────────

export interface PropResult {
  ok: boolean;
  source: 'coolprop' | 'correlation' | 'none';
  coolprop_available?: boolean;
  rho?: number | null;
  mu?: number | null;
  cp?: number | null;
  h?: number | null;
  psat?: number | null;
  tsat?: number | null;
  error?: string;
}

interface AntoineParams {
  A: number;
  B: number;
  C: number;
  T_min?: number;
  T_max?: number;
}

interface PolynomialParams {
  coeffs: number[];
  x_min?: number;
  x_max?: number;
}

interface VogelParams {
  A: number;
  B: number;
  C: number;
  T_min?: number;
  T_max?: number;
}

interface CorrelationRow {
  id: number;
  name: string;
  formula_type: string;
  params_json: string;
  valid_range_json: string | null;
  fluid: string;
  output_property: string;
  unit: string | null;
  pack_id: string | null;
  enabled: number;
}

// ─── Antoine 公式评估 ────────────────────────────────────────────────────────

/**
 * Antoine 方程：log10(P_mmHg) = A - B/(C + T_C)
 * 返回 P_MPa（megapascals）
 */
export function evaluateAntoine(params: AntoineParams, T_C: number): number | null {
  if (params.T_min !== undefined && T_C < params.T_min) return null;
  if (params.T_max !== undefined && T_C > params.T_max) return null;
  const log10P_mmHg = params.A - params.B / (params.C + T_C);
  const P_mmHg = Math.pow(10, log10P_mmHg);
  return P_mmHg * 133.322 / 1e6; // mmHg → Pa → MPa
}

/**
 * Antoine 方程逆解：给定 P_MPa，求 T_C
 * T_C = B / (A - log10(P_mmHg)) - C
 */
export function evaluateAntoineTsat(params: AntoineParams, P_MPa: number): number | null {
  if (P_MPa <= 0) return null;
  const P_mmHg = P_MPa * 1e6 / 133.322;
  const log10P = Math.log10(P_mmHg);
  const denom = params.A - log10P;
  if (Math.abs(denom) < 1e-12) return null;
  const T_C = params.B / denom - params.C;
  if (params.T_min !== undefined && T_C < params.T_min) return null;
  if (params.T_max !== undefined && T_C > params.T_max) return null;
  return T_C;
}

// ─── 多项式公式评估 ──────────────────────────────────────────────────────────

/**
 * 多项式：y = Σ(coeffs[i] * x^i)
 */
export function evaluatePolynomial(params: PolynomialParams, x: number): number | null {
  if (params.x_min !== undefined && x < params.x_min) return null;
  if (params.x_max !== undefined && x > params.x_max) return null;
  let y = 0;
  for (let i = 0; i < params.coeffs.length; i++) {
    y += params.coeffs[i] * Math.pow(x, i);
  }
  return y;
}

// ─── Vogel 粘度公式评估 ───────────────────────────────────────────────────────

/**
 * Vogel 方程（液体粘度）：ln(μ) = A + B/(C + T_C)，T 单位 ℃，返回 μ（单位同标定常数，通常 mPa·s）。
 * 用 Vogel 而非多项式：液体粘度随温度近指数衰减，低阶多项式拟合会在端部发散（甚至变负），
 * 三参 Vogel 在整个液相温域稳定且物理合理。
 */
export function evaluateVogel(params: VogelParams, T_C: number): number | null {
  if (params.T_min !== undefined && T_C < params.T_min) return null;
  if (params.T_max !== undefined && T_C > params.T_max) return null;
  const denom = params.C + T_C;
  if (Math.abs(denom) < 1e-12) return null;
  const mu = Math.exp(params.A + params.B / denom);
  return isFinite(mu) ? mu : null;
}

// ─── DB 关联式查询 ────────────────────────────────────────────────────────────

/**
 * 从 property_correlations 表同步查找并评估关联式。
 * @param fluid 流体名（大小写不敏感）
 * @param output_property 目标物性（'psat'|'tsat'|'rho'|...）
 * @param T_C 温度（℃），可选
 * @param P_MPa 压力（MPa），可选
 * @returns 计算结果或 null（无数据/越界）
 */
export function lookupFromCorrelations(
  fluid: string,
  output_property: string,
  T_C?: number,
  P_MPa?: number,
): number | null {
  try {
    const db = getDatabase();
    // 同一 (fluid, output_property) 可有多条分温/压区间的关联式（如水 1–100℃ 与 99–374℃
    // 两套 Antoine）。逐条按 id 评估，返回首个落在各自有效区间内（非 null）的结果——
    // 即自动选中区间覆盖查询点的那条，超出所有区间则返回 null。
    const rows = db.prepare(
      `SELECT * FROM property_correlations
       WHERE lower(fluid) = lower(?) AND lower(output_property) = lower(?) AND enabled = 1
       ORDER BY id ASC`
    ).all(fluid, output_property) as CorrelationRow[];

    if (rows.length === 0) return null;
    const isTsat = output_property.toLowerCase() === 'tsat';

    for (const row of rows) {
      const params = JSON.parse(row.params_json || '{}');
      let out: number | null = null;
      if (row.formula_type === 'antoine') {
        const ap = params as AntoineParams;
        if (isTsat && P_MPa !== undefined) out = evaluateAntoineTsat(ap, P_MPa);
        else if (T_C !== undefined) out = evaluateAntoine(ap, T_C);
      } else if (row.formula_type === 'polynomial') {
        const pp = params as PolynomialParams;
        const x = isTsat ? P_MPa : T_C;
        if (x !== undefined) out = evaluatePolynomial(pp, x);
      } else if (row.formula_type === 'vogel') {
        const vp = params as VogelParams;
        if (T_C !== undefined) out = evaluateVogel(vp, T_C); // 粘度恒按温度求值
      }
      if (out !== null) return out; // 命中区间内的关联式
    }
    return null; // 所有区间均不覆盖查询点
  } catch {
    return null;
  }
}

// ─── compute_expr 解析器 ──────────────────────────────────────────────────────

/**
 * 解析并评估 field_dictionary.compute_expr 派生表达式（同步）。
 *
 * 支持的语法：
 *   Tsat({fluid}, {P_field_code}) - {T_field_code}   → 过冷度
 *   Psat({fluid}, {T_field_code})                     → 饱和蒸汽压
 *   {T_field_code} - Tsat({fluid}, {P_field_code})    → 过热度
 *
 * fieldValues: { field_code: number } 当前任务已知字段值映射
 */
export function evaluateComputeExpr(
  expr: string,
  fieldValues: Record<string, number>,
): number | null {
  if (!expr || !expr.trim()) return null;

  try {
    // 规范化空白
    let e = expr.trim();

    // 替换 Tsat(fluid, P_field) → 数值
    e = e.replace(/Tsat\s*\(\s*([^,)]+)\s*,\s*\{([^}]+)\}\s*\)/gi, (_m, fluid, pField) => {
      const P_MPa = fieldValues[pField.trim()];
      if (P_MPa === undefined || isNaN(P_MPa)) return 'null';
      const tsat = lookupFromCorrelations(fluid.trim(), 'tsat', undefined, P_MPa);
      return tsat !== null ? String(tsat) : 'null';
    });

    // 替换 Psat(fluid, T_field) → 数值
    e = e.replace(/Psat\s*\(\s*([^,)]+)\s*,\s*\{([^}]+)\}\s*\)/gi, (_m, fluid, tField) => {
      const T_C = fieldValues[tField.trim()];
      if (T_C === undefined || isNaN(T_C)) return 'null';
      const psat = lookupFromCorrelations(fluid.trim(), 'psat', T_C);
      return psat !== null ? String(psat) : 'null';
    });

    // 替换 {field_code} → 字段值
    e = e.replace(/\{([^}]+)\}/g, (_m, code) => {
      const v = fieldValues[code.trim()];
      return v !== undefined && !isNaN(v) ? String(v) : 'null';
    });

    // 若含 null，整体无法计算
    if (e.includes('null')) return null;

    // 安全求值：只允许数字、运算符、括号、小数点（快速前置拒绝）
    if (!/^[\d\s+\-*/().e]+$/i.test(e)) return null;

    // P2-4：改用自研递归下降算术解析器替代 eval——仅支持数字/科学计数、四则、括号、
    //   一元正负号。彻底移除动态执行面（无 eval/Function），消除安全审计红旗。
    const tokens = tokenizeArithmetic(e);
    if (!tokens) return null;
    const result = evalArithmeticTokens(tokens);
    return result !== null && isFinite(result) ? result : null;
  } catch {
    return null;
  }
}

/** P2-4：把已通过白名单的算术串切成 token（数字/科学计数 或 单字符运算符/括号）。非法字符 → null。 */
function tokenizeArithmetic(e: string): string[] | null {
  const tokens: string[] = [];
  let i = 0;
  const n = e.length;
  while (i < n) {
    const c = e[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (c === '(' || c === ')' || c === '+' || c === '-' || c === '*' || c === '/') {
      tokens.push(c); i++; continue;
    }
    const m = /^[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?/.exec(e.slice(i));
    if (m && m[0]) { tokens.push(m[0]); i += m[0].length; continue; }
    return null; // 未知字符
  }
  return tokens;
}

/**
 * P2-4：递归下降求值。文法（标准优先级 + 一元号）：
 *   expr   := term (('+'|'-') term)*
 *   term   := factor (('*'|'/') factor)*
 *   factor := ('+'|'-') factor | number | '(' expr ')'
 * 括号不匹配 / 多余 token / 非有限值 → null（调用方降级，不臆造）。
 */
function evalArithmeticTokens(tokens: string[]): number | null {
  let pos = 0;
  const peek = (): string | undefined => tokens[pos];
  const parseExpr = (): number => {
    let v = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = tokens[pos++];
      const r = parseTerm();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };
  const parseTerm = (): number => {
    let v = parseFactor();
    while (peek() === '*' || peek() === '/') {
      const op = tokens[pos++];
      const r = parseFactor();
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  const parseFactor = (): number => {
    const t = peek();
    if (t === '+' || t === '-') { pos++; const v = parseFactor(); return t === '-' ? -v : v; }
    if (t === '(') {
      pos++;
      const v = parseExpr();
      if (tokens[pos] !== ')') throw new Error('括号不匹配');
      pos++;
      return v;
    }
    if (t !== undefined && /^[0-9.]/.test(t)) {
      pos++;
      const num = Number(t);
      if (!isFinite(num)) throw new Error('非法数字');
      return num;
    }
    throw new Error('意外 token');
  };
  try {
    const v = parseExpr();
    if (pos !== tokens.length) return null; // 有多余未消费 token
    return isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

// ─── 属性 CRUD ────────────────────────────────────────────────────────────────

export interface UpsertCorrelationParams {
  id?: number;
  name: string;
  formula_type: 'antoine' | 'polynomial' | 'vogel';
  params_json: string;
  valid_range_json?: string | null;
  fluid: string;
  output_property: string;
  unit?: string | null;
  pack_id?: string | null;
  enabled?: number;
}

export function listCorrelations(): CorrelationRow[] {
  const db = getDatabase();
  return db.prepare('SELECT * FROM property_correlations ORDER BY fluid, output_property').all() as CorrelationRow[];
}

export function upsertCorrelation(params: UpsertCorrelationParams): CorrelationRow {
  const db = getDatabase();
  if (params.id) {
    db.prepare(`
      UPDATE property_correlations SET
        name = ?, formula_type = ?, params_json = ?, valid_range_json = ?,
        fluid = ?, output_property = ?, unit = ?, enabled = ?
      WHERE id = ?
    `).run(
      params.name, params.formula_type, params.params_json,
      params.valid_range_json ?? null, params.fluid, params.output_property,
      params.unit ?? null, params.enabled ?? 1, params.id,
    );
    return db.prepare('SELECT * FROM property_correlations WHERE id = ?').get(params.id) as CorrelationRow;
  } else {
    const r = db.prepare(`
      INSERT INTO property_correlations
        (name, formula_type, params_json, valid_range_json, fluid, output_property, unit, pack_id, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      params.name, params.formula_type, params.params_json,
      params.valid_range_json ?? null, params.fluid, params.output_property,
      params.unit ?? null, params.pack_id ?? null, params.enabled ?? 1,
    );
    return db.prepare('SELECT * FROM property_correlations WHERE id = ?').get(r.lastInsertRowid) as CorrelationRow;
  }
}

export function deleteCorrelation(id: number): void {
  const db = getDatabase();
  db.prepare('DELETE FROM property_correlations WHERE id = ?').run(id);
}

// ─── propLookup（主进程侧，带回退）────────────────────────────────────────────

/**
 * 先尝试 ML /prop_lookup（CoolProp），source='none' 时回退 DB 关联式。
 * 仅限主进程调用（需 mlBridgeService）。
 * 实际调用在 ipc/property.ts，此处仅导出同步回退用于 compute_expr。
 */
export function propLookupFromCorrelationsOnly(
  fluid: string,
  T_C: number,
  P_MPa: number,
): PropResult {
  const psat = lookupFromCorrelations(fluid, 'psat', T_C, P_MPa);
  const tsat = lookupFromCorrelations(fluid, 'tsat', T_C, P_MPa);
  const rho = lookupFromCorrelations(fluid, 'rho', T_C, P_MPa);
  const mu = lookupFromCorrelations(fluid, 'mu', T_C, P_MPa);   // 密度/粘度/比热关联式补齐后回退也能返回
  const cp = lookupFromCorrelations(fluid, 'cp', T_C, P_MPa);

  const hasAny = psat !== null || tsat !== null || rho !== null || mu !== null || cp !== null;
  return {
    ok: true,
    source: hasAny ? 'correlation' : 'none',
    psat,
    tsat,
    rho,
    mu,
    cp,
    h: null,
  };
}
