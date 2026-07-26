/** V6.0 J3：经济明细追溯与转换公式注册。表达式只复用受限 AST 核心。 */
import crypto from 'crypto';
import { getDatabase } from '../main/database';
import { ExprNode, evaluateExprNumeric, validateExprAst } from './expression-ast';
import { isProductionMode } from './runtime-mode-service';

export type FormulaStatus = 'DRAFT' | 'APPROVED' | 'RETIRED';
const FORMULA_STATUSES: readonly FormulaStatus[] = ['DRAFT', 'APPROVED', 'RETIRED'];

export interface RegisterConversionFormulaInput {
  name: string;
  input_schema: Record<string, unknown>;
  output_dimension: string;
  expression: unknown;
  validation_status?: FormulaStatus;
  approved_by?: string;
}

interface FormulaRow {
  id: string; name: string; input_schema_json: string; output_dimension: string; expression: string;
  version: number; validation_status: FormulaStatus; approved_by: string | null; approved_at: string | null; created_at: string;
}

function parseAst(value: unknown): ExprNode {
  const ast = typeof value === 'string' ? JSON.parse(value) : value;
  const checked = validateExprAst(ast, { root: 'number' });
  if (!checked.ok) throw new Error(`转换公式 AST 非法：${checked.error}`);
  return ast as ExprNode;
}

export class EconomicTraceabilityService {
  registerFormula(input: RegisterConversionFormulaInput) {
    const name = String(input.name || '').trim();
    const outputDimension = String(input.output_dimension || '').trim();
    if (!name || !outputDimension || !input.input_schema || Array.isArray(input.input_schema)) throw new Error('公式名称、输入模式与输出量纲均为必填');
    const status = (input.validation_status || 'DRAFT').toUpperCase() as FormulaStatus;
    if (!FORMULA_STATUSES.includes(status)) throw new Error('公式状态必须是 DRAFT/APPROVED/RETIRED');
    const ast = parseAst(input.expression);
    const fields = new Set(Object.keys(input.input_schema));
    const unknown = this.collectFields(ast).filter(x => !fields.has(x));
    if (unknown.length) throw new Error(`公式引用了输入模式未声明字段：${unknown.join(', ')}`);
    const approvedBy = String(input.approved_by || '').trim();
    if (status === 'APPROVED' && !approvedBy) throw new Error('Approved 公式必须填写审批人');
    const db = getDatabase();
    const existing = db.prepare('SELECT MAX(version) AS version FROM conversion_formulas WHERE name=?').get(name) as { version?: number | null };
    const now = new Date().toISOString();
    const row: FormulaRow = {
      id: crypto.randomUUID(), name, input_schema_json: JSON.stringify(input.input_schema), output_dimension: outputDimension,
      expression: JSON.stringify(ast), version: Number(existing.version || 0) + 1, validation_status: status,
      approved_by: status === 'APPROVED' ? approvedBy : null, approved_at: status === 'APPROVED' ? now : null, created_at: now,
    };
    db.prepare(`INSERT INTO conversion_formulas (id,name,input_schema_json,output_dimension,expression,version,validation_status,approved_by,approved_at,created_at)
      VALUES (@id,@name,@input_schema_json,@output_dimension,@expression,@version,@validation_status,@approved_by,@approved_at,@created_at)`).run(row);
    return { ...row, input_schema: input.input_schema, expression: ast };
  }

  evaluateFormula(formulaId: string, values: Record<string, number>) {
    const row = getDatabase().prepare('SELECT * FROM conversion_formulas WHERE id=?').get(formulaId) as FormulaRow | undefined;
    if (!row) throw new Error('转换公式不存在');
    if (isProductionMode() && row.validation_status !== 'APPROVED') throw new Error('生产模式只允许使用 Approved 转换公式');
    const inputSchema = JSON.parse(row.input_schema_json) as Record<string, unknown>;
    for (const code of Object.keys(inputSchema)) {
      if (!Number.isFinite(values[code])) throw new Error(`转换公式输入缺失或无效：${code}`);
    }
    return { formula_id: row.id, formula_version: row.version, output_dimension: row.output_dimension, value: evaluateExprNumeric(parseAst(row.expression), values) };
  }

  getRunTrace(runId: string) {
    const db = getDatabase();
    const run = db.prepare(`SELECT r.*, b.name AS price_book_name FROM economic_calculation_runs r
      LEFT JOIN econ_price_books b ON b.id=r.price_book_id WHERE r.id=?`).get(runId) as Record<string, unknown> | undefined;
    if (!run) throw new Error('经济运行不存在');
    const lines = db.prepare(`SELECT l.*, f.name AS formula_name, f.version AS formula_version, f.validation_status AS formula_status,
      d.source_system AS quantity_source_system,d.source_record_id AS quantity_source_record_id,d.source_file_sha256 AS quantity_source_sha256,
      d.source_locator AS quantity_source_locator,d.acquisition_source AS quantity_acquisition_source,d.verification_status AS quantity_verification_status
      FROM economic_calculation_lines l LEFT JOIN conversion_formulas f ON f.id=l.formula_id
      LEFT JOIN data_lineage_records d ON d.id=l.quantity_lineage_id WHERE l.run_id=? ORDER BY l.created_at,l.id`).all(runId) as Array<Record<string, unknown>>;
    const snapshot = JSON.parse(String(run.calculation_snapshot_json || '{}')) as Record<string, unknown>;
    return {
      run: { ...run, calculation_snapshot: snapshot, price_snapshot_sha256: run.price_snapshot_sha256 || null },
      lines: lines.map(line => ({ ...line,
        quantity_trace_status: line.quantity_lineage_id ? 'TRACEABLE' : 'UNTRACED_DECLARED',
        formula_trace_status: line.formula_id ? 'FORMULA_RECORDED' : 'DIRECT_QUANTITY',
        price_trace: { source: line.price_source || null, price_book_id: run.price_book_id || null, price_book_name: run.price_book_name || null, price_book_updated_at: run.price_book_updated_at || null, snapshot_sha256: run.price_snapshot_sha256 || null },
      })),
    };
  }

  private collectFields(ast: ExprNode): string[] {
    const walk = (node: ExprNode): string[] => node.t === 'field' ? [node.code] : node.t === 'bin' ? [...walk(node.l), ...walk(node.r)] : node.t === 'not' ? walk(node.x) : node.t === 'fn' ? node.args.flatMap(walk) : [];
    return [...new Set(walk(ast))];
  }
}

export const economicTraceabilityService = new EconomicTraceabilityService();
