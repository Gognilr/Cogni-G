import { getDatabase } from '../main/database';
import { BinOp, ExprEvalSkip, ExprNode, FnName, evaluateExprAst, evaluateExprNumeric, validateExprAst } from './expression-rule-service';
import { resetBuiltinMechanismCorrelations } from '../main/db-seeds-mechanism';

export type MechanismCriterion = 'ratio' | 'range' | 'boolean';
export interface MechanismCorrelationRow {
  id: number; name: string; description: string | null; process_code: string | null;
  expr_json: string; binding_json: string | null; placeholder_labels_json: string | null;
  criterion_type: MechanismCriterion; deviation_pct: number | null; range_lo: number | null; range_hi: number | null;
  severity: 'hard' | 'soft'; builtin: number; pack_id: string | null; enabled: number; created_at: string; updated_at: string | null;
}
export type MechanismValue = number | { value: number; unit?: string | null };
export interface MechanismEvaluation {
  passed: boolean | null; basis_value?: number; target_value?: number; deviation_pct?: number;
  criterion: MechanismCriterion; severity: string; description: string | null; skipped?: boolean; warning?: string; warnings?: string[];
}

const parseJson = <T>(raw: string | null | undefined, fallback: T): T => {
  try { return raw ? JSON.parse(raw) as T : fallback; } catch { return fallback; }
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function collectFields(node: ExprNode, out = new Set<string>()): Set<string> {
  if (node.t === 'field') out.add(node.code);
  else if (node.t === 'bin') { collectFields(node.l, out); collectFields(node.r, out); }
  else if (node.t === 'not') collectFields(node.x, out);
  else if (node.t === 'fn') for (const arg of node.args) collectFields(arg, out);
  return out;
}

export class MechanismCorrelationService {
  list(processCode?: string): MechanismCorrelationRow[] {
    const db = getDatabase();
    if (processCode) return db.prepare('SELECT * FROM mechanism_correlations WHERE process_code IS NULL OR process_code=? ORDER BY builtin DESC, id ASC').all(processCode) as MechanismCorrelationRow[];
    return db.prepare('SELECT * FROM mechanism_correlations ORDER BY builtin DESC, id ASC').all() as MechanismCorrelationRow[];
  }

  save(input: Partial<MechanismCorrelationRow> & { name?: unknown; expr?: unknown; expr_json?: unknown }): MechanismCorrelationRow {
    const name = String(input.name || '').trim();
    if (!name) throw new Error('关联式名称不能为空');
    const criterion = String(input.criterion_type || 'ratio') as MechanismCriterion;
    if (!['ratio', 'range', 'boolean'].includes(criterion)) throw new Error('判据类型仅支持 ratio、range 或 boolean');
    const expr = input.expr ?? parseJson<unknown>(typeof input.expr_json === 'string' ? input.expr_json : null, null);
    const validation = validateExprAst(expr, { root: criterion === 'boolean' ? 'boolean' : 'number' });
    if (!validation.ok) throw new Error(`关联式表达式不合法：${validation.error}`);
    const binding = isObj(input.binding_json) ? input.binding_json : parseJson<Record<string, unknown>>(typeof input.binding_json === 'string' ? input.binding_json : null, {});
    const labels = isObj(input.placeholder_labels_json) ? input.placeholder_labels_json : parseJson<Record<string, unknown>>(typeof input.placeholder_labels_json === 'string' ? input.placeholder_labels_json : null, {});
    const ast = expr as ExprNode;
    const missing = [...collectFields(ast)].filter((code) => code.startsWith('$') && (typeof binding[code] !== 'string' || !String(binding[code]).trim()));
    const enabled = input.enabled === undefined ? 1 : (input.enabled ? 1 : 0);
    if (enabled && missing.length) throw new Error(`启用失败：占位符未完成绑定（${missing.join('、')}）`);
    const db = getDatabase();
    const params = [name, input.description ?? null, input.process_code ?? null, JSON.stringify(ast), JSON.stringify(binding), JSON.stringify(labels), criterion,
      input.deviation_pct ?? null, input.range_lo ?? null, input.range_hi ?? null, input.severity === 'hard' ? 'hard' : 'soft', input.builtin ? 1 : 0, input.pack_id ?? null, enabled];
    const id = Number(input.id);
    if (Number.isInteger(id) && id > 0) {
      const exists = db.prepare('SELECT id FROM mechanism_correlations WHERE id=?').get(id);
      if (!exists) throw new Error('关联式不存在');
      db.prepare(`UPDATE mechanism_correlations SET name=?, description=?, process_code=?, expr_json=?, binding_json=?, placeholder_labels_json=?, criterion_type=?, deviation_pct=?, range_lo=?, range_hi=?, severity=?, builtin=?, pack_id=?, enabled=?, updated_at=datetime('now') WHERE id=?`).run(...params, id);
      return db.prepare('SELECT * FROM mechanism_correlations WHERE id=?').get(id) as MechanismCorrelationRow;
    }
    const result = db.prepare(`INSERT INTO mechanism_correlations (name,description,process_code,expr_json,binding_json,placeholder_labels_json,criterion_type,deviation_pct,range_lo,range_hi,severity,builtin,pack_id,enabled) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...params);
    return db.prepare('SELECT * FROM mechanism_correlations WHERE id=?').get(result.lastInsertRowid) as MechanismCorrelationRow;
  }

  delete(id: number): boolean { return getDatabase().prepare('DELETE FROM mechanism_correlations WHERE id=?').run(id).changes > 0; }
  resetBuiltins(): number { return resetBuiltinMechanismCorrelations(getDatabase()); }

  resolveAst(row: Pick<MechanismCorrelationRow, 'expr_json' | 'binding_json'>): ExprNode {
    const ast = parseJson<unknown>(row.expr_json, null);
    const binding = parseJson<Record<string, unknown>>(row.binding_json, {});
    const replace = (node: unknown): ExprNode => {
      if (!isObj(node) || typeof node.t !== 'string') throw new ExprEvalSkip('关联式 AST 无法解析');
      if (node.t === 'field') {
        const code = String(node.code || '');
        if (!code) throw new ExprEvalSkip('关联式字段为空');
        if (!code.startsWith('$')) return { t: 'field', code };
        const bound = binding[code];
        if (typeof bound !== 'string' || !bound.trim()) throw new ExprEvalSkip(`占位符「${code}」未绑定`);
        return { t: 'field', code: bound.trim() };
      }
      if (node.t === 'const') return { t: 'const', v: Number(node.v) };
      if (node.t === 'not') return { t: 'not', x: replace(node.x) };
      if (node.t === 'bin') return { t: 'bin', op: String(node.op) as BinOp, l: replace(node.l), r: replace(node.r) };
      if (node.t === 'fn') return { t: 'fn', name: String(node.name) as FnName, args: Array.isArray(node.args) ? node.args.map(replace) : [] };
      throw new ExprEvalSkip('关联式 AST 节点类型未知');
    };
    const resolved = replace(ast);
    const check = validateExprAst(resolved, { root: 'number' });
    if (!check.ok) {
      const boolCheck = validateExprAst(resolved, { root: 'boolean' });
      if (!boolCheck.ok) throw new ExprEvalSkip(`关联式 AST 无法解析：${check.error}`);
    }
    return resolved;
  }

  evaluateCorrelation(row: MechanismCorrelationRow, basisValues: Record<string, MechanismValue>, targetValues: Record<string, MechanismValue>): MechanismEvaluation {
    const criterion = row.criterion_type;
    try {
      const ast = this.resolveAst(row);
      const warnings = this.dimensionWarnings(ast);
      const basis = this.normalizeValues(basisValues);
      const target = this.normalizeValues(targetValues);
      if (criterion === 'boolean') {
        const basisValue = evaluateExprAst(ast, basis);
        const targetValue = evaluateExprAst(ast, target);
        return { passed: targetValue, basis_value: basisValue ? 1 : 0, target_value: targetValue ? 1 : 0, criterion, severity: row.severity, description: row.description, warnings };
      }
      const basisValue = evaluateExprNumeric(ast, basis);
      const targetValue = evaluateExprNumeric(ast, target);
      if (criterion === 'range') {
        const passed = (row.range_lo === null || row.range_lo === undefined || targetValue >= row.range_lo) && (row.range_hi === null || row.range_hi === undefined || targetValue <= row.range_hi);
        return { passed, basis_value: basisValue, target_value: targetValue, criterion, severity: row.severity, description: row.description, warnings };
      }
      if (Math.abs(basisValue) < 1e-12) return { passed: null, criterion, severity: row.severity, description: row.description, skipped: true, warning: '基准值过小无法计算比值', warnings };
      const deviation = (targetValue / basisValue - 1) * 100;
      const limit = Math.abs(Number(row.deviation_pct ?? 0));
      return { passed: Math.abs(deviation) <= limit, basis_value: basisValue, target_value: targetValue, deviation_pct: deviation, criterion, severity: row.severity, description: row.description, warnings };
    } catch (e) {
      const warning = e instanceof ExprEvalSkip ? e.reason : (e as Error).message;
      return { passed: null, criterion, severity: row.severity, description: row.description, skipped: true, warning };
    }
  }

  private normalizeValues(values: Record<string, MechanismValue>): Record<string, number> {
    const db = getDatabase(); const out: Record<string, number> = {};
    const conversion = db.prepare('SELECT factor, offset FROM unit_conversions WHERE lower(from_unit)=lower(?) ORDER BY (pack_id=\'builtin\') DESC LIMIT 1');
    for (const [code, raw] of Object.entries(values || {})) {
      const value = typeof raw === 'number' ? raw : raw?.value;
      if (typeof value !== 'number' || !Number.isFinite(value)) { out[code] = value as number; continue; }
      const unit = typeof raw === 'number' ? null : raw.unit;
      const row = unit ? conversion.get(unit) as { factor: number; offset: number } | undefined : undefined;
      out[code] = row ? value * row.factor + row.offset : value;
    }
    return out;
  }

  private dimensionWarnings(ast: ExprNode): string[] {
    const db = getDatabase(); const warnings: string[] = [];
    const fieldDim = db.prepare(`SELECT d.m_exp,d.l_exp,d.t_exp,d.theta_exp FROM field_dictionary f JOIN field_type_dimensions d ON d.standard_field_type=f.standard_field_type AND COALESCE(d.pack_id,'builtin')='builtin' WHERE f.field_code=? LIMIT 1`);
    type Dim = [number, number, number, number] | null;
    const same = (a: Dim, b: Dim) => !!a && !!b && a.every((v, i) => v === b[i]);
    const walk = (n: ExprNode): Dim => {
      if (n.t === 'const') return [0, 0, 0, 0];
      if (n.t === 'field') { const d = fieldDim.get(n.code) as { m_exp: number; l_exp: number; t_exp: number; theta_exp: number } | undefined; return d ? [d.m_exp, d.l_exp, d.t_exp, d.theta_exp] : null; }
      if (n.t === 'not') return null;
      if (n.t === 'fn') {
        const args = n.args.map(walk);
        if (['exp', 'ln'].includes(n.name) && args[0] && !same(args[0], [0, 0, 0, 0])) warnings.push(`函数「${n.name}」的输入量纲不是无量纲，请人工复核`);
        if (n.name === 'sqrt') return args[0] ? args[0].map((v) => v / 2) as Dim : null;
        if (n.name === 'pow') {
          // pow(x, n)：n 为常量整数时，结果量纲 = x 的各指数 × n；n 非常量整数（变量/表达式/非整数）时量纲未知。
          const expNode = n.args[1];
          const isConstInt = !!expNode && expNode.t === 'const' && Number.isInteger(expNode.v);
          if (!isConstInt) return null;
          return args[0] ? args[0].map((v) => v * (expNode as { t: 'const'; v: number }).v) as Dim : null;
        }
        return args[0] || null;
      }
      const l = walk(n.l), r = walk(n.r);
      if (['+', '-', '>', '>=', '<', '<=', '==', '!='].includes(n.op) && l && r && !same(l, r)) warnings.push(`运算符「${n.op}」两侧量纲不一致，请人工复核`);
      if (n.op === '*') return l && r ? l.map((v, i) => v + r[i]) as Dim : null;
      if (n.op === '/') return l && r ? l.map((v, i) => v - r[i]) as Dim : null;
      return l;
    };
    walk(ast); return [...new Set(warnings)];
  }
}

export const mechanismCorrelationService = new MechanismCorrelationService();
