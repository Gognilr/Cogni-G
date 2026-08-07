/** V6.0 J3：经济明细追溯与转换公式注册。表达式只复用受限 AST 核心。 */
import crypto from 'crypto';
import { getDatabase } from '../main/database';
import { semanticHashRef } from '../shared/contracts/canonical-hash';
import { ExprNode, evaluateExprNumeric, validateExprAst } from './expression-ast';
import { isProductionMode } from './runtime-mode-service';
import { industrialQuantityService } from './industrial-quantity-service';
import { add, dimensionKey, dimensionless, div, makeQuantity, mul, parseDimensionKey, type DimensionKey, type Quantity } from './industrial-quantity';
import { auditRepository } from '../repositories/audit-repository';

export type FormulaStatus = 'DRAFT' | 'APPROVED' | 'RETIRED';

export interface FormulaInputSpec {
  unit: string;
  dimension: string;
}

export interface RegisterConversionFormulaInput {
  name: string;
  input_schema: Record<string, FormulaInputSpec>;
  output_dimension: string;
  output_unit: string;
  expression: unknown;
}

interface FormulaRow {
  id: string; name: string; input_schema_json: string; output_dimension: string; expression: string;
  output_unit: string; version: number; validation_status: FormulaStatus; approved_by: string | null;
  approved_at: string | null; created_at: string; created_by_user_id: number | null; created_by_name: string | null;
  ast_sha256: string | null; approval_reason: string | null;
}

export interface FormulaActor { userId: number; name: string }

function parseAst(value: unknown): ExprNode {
  const ast = typeof value === 'string' ? JSON.parse(value) : value;
  const checked = validateExprAst(ast, { root: 'number' });
  if (!checked.ok) throw new Error(`转换公式 AST 非法：${checked.error}`);
  return ast as ExprNode;
}

export class EconomicTraceabilityService {
  registerFormula(input: RegisterConversionFormulaInput, actor: FormulaActor) {
    const name = String(input.name || '').trim();
    const outputDimension = String(input.output_dimension || '').trim();
    const outputUnit = String(input.output_unit || '').trim();
    if (!name || !outputDimension || !outputUnit || !input.input_schema || Array.isArray(input.input_schema)) throw new Error('公式名称、输入模式、输出量纲与输出单位均为必填');
    if (!Number.isInteger(actor.userId) || actor.userId <= 0) throw new Error('公式创建人必须来自已认证会话');
    const ast = parseAst(input.expression);
    const fields = new Set(Object.keys(input.input_schema));
    if (fields.size === 0 || fields.size > 32) throw new Error('公式输入模式必须声明 1–32 个字段');
    const unknown = this.collectFields(ast).filter(x => !fields.has(x));
    if (unknown.length) throw new Error(`公式引用了输入模式未声明字段：${unknown.join(', ')}`);
    const db = getDatabase();
    const symbolic: Record<string, Quantity> = {};
    for (const [code, spec] of Object.entries(input.input_schema)) {
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error(`公式输入 ${code} 的 schema 不合法`);
      const dim = String(spec.dimension || '').trim() as DimensionKey;
      const unit = String(spec.unit || '').trim();
      if (!code.trim() || !unit || !dim || !industrialQuantityService.isRegisteredDim(dim, db)) throw new Error(`公式输入 ${code} 的单位或量纲未登记`);
      const unitDim = industrialQuantityService.dimensionOfUnit(unit, db);
      if (unitDim !== dim) throw new Error(`公式输入 ${code} 的单位 ${unit} 与量纲 ${dim} 不一致`);
      const base = industrialQuantityService.convertToBase(1, unit, dim, db);
      symbolic[code] = makeQuantity(1, base.baseUnit, dim);
    }
    if (!industrialQuantityService.isRegisteredDim(outputDimension, db)) throw new Error(`输出量纲 ${outputDimension} 未登记`);
    if (industrialQuantityService.dimensionOfUnit(outputUnit, db) !== outputDimension) throw new Error(`输出单位 ${outputUnit} 与输出量纲 ${outputDimension} 不一致`);
    const inferred = this.inferDimension(ast, symbolic);
    if (inferred.dim !== outputDimension) throw new Error(`公式 AST 推导量纲 ${inferred.dim} 与声明输出量纲 ${outputDimension} 不一致`);
    const existing = db.prepare('SELECT MAX(version) AS version FROM conversion_formulas WHERE name=?').get(name) as { version?: number | null };
    const now = new Date().toISOString();
    const astJson = JSON.stringify(ast);
    const row: FormulaRow = {
      id: crypto.randomUUID(), name, input_schema_json: JSON.stringify(input.input_schema), output_dimension: outputDimension,
      output_unit: outputUnit, expression: astJson, version: Number(existing.version || 0) + 1, validation_status: 'DRAFT',
      approved_by: null, approved_at: null, created_at: now, created_by_user_id: actor.userId, created_by_name: actor.name,
      // 摘要对准落库的 expression 字节（astJson），域分隔由 semanticHashRef 负责。
      ast_sha256: semanticHashRef('econ.conversion-formula-ast', astJson), approval_reason: null,
    };
    db.prepare(`INSERT INTO conversion_formulas
      (id,name,input_schema_json,output_dimension,expression,version,validation_status,approved_by,approved_at,created_at,
       created_by_user_id,created_by_name,ast_sha256,output_unit,approval_reason)
      VALUES (@id,@name,@input_schema_json,@output_dimension,@expression,@version,@validation_status,@approved_by,@approved_at,@created_at,
       @created_by_user_id,@created_by_name,@ast_sha256,@output_unit,@approval_reason)`).run(row);
    return { ...row, input_schema: input.input_schema, expression: ast };
  }

  approveFormula(formulaId: string, reason: string, actor: FormulaActor) {
    const db = getDatabase();
    const note = String(reason || '').trim();
    if (!note) throw new Error('公式审批理由不能为空');
    const row = db.prepare('SELECT * FROM conversion_formulas WHERE id=?').get(formulaId) as FormulaRow | undefined;
    if (!row) throw new Error('转换公式不存在');
    if (row.validation_status !== 'DRAFT') throw new Error('仅 DRAFT 公式可审批');
    if (row.created_by_user_id === actor.userId) throw new Error('公式创建人与审批人必须不同');
    const now = new Date().toISOString();
    const tx = db.transaction(() => {
      db.prepare(`UPDATE conversion_formulas SET validation_status='APPROVED',approved_by=?,approved_at=?,approval_reason=? WHERE id=? AND validation_status='DRAFT'`)
        .run(`user:${actor.userId}`, now, note, formulaId);
      auditRepository.writeAuditLog({
        action_code: 'ECON_CONVERSION_FORMULA_APPROVED',
        action_target_type: 'conversion_formula',
        action_target_uuid: formulaId,
        operator_name: actor.name,
        detail_json: JSON.stringify({ formula_id: formulaId, version: row.version, ast_sha256: row.ast_sha256, approval_reason: note, creator_user_id: row.created_by_user_id, approver_user_id: actor.userId }),
      });
    });
    tx();
    return db.prepare('SELECT * FROM conversion_formulas WHERE id=?').get(formulaId);
  }

  evaluateFormula(formulaId: string, values: Record<string, number>) {
    const row = getDatabase().prepare('SELECT * FROM conversion_formulas WHERE id=?').get(formulaId) as FormulaRow | undefined;
    if (!row) throw new Error('转换公式不存在');
    if (isProductionMode() && row.validation_status !== 'APPROVED') throw new Error('生产模式只允许使用 Approved 转换公式');
    const inputSchema = JSON.parse(row.input_schema_json) as Record<string, unknown>;
    for (const code of Object.keys(inputSchema)) {
      if (!Number.isFinite(values[code])) throw new Error(`转换公式输入缺失或无效：${code}`);
    }
    const value = evaluateExprNumeric(parseAst(row.expression), values);
    if (!Number.isFinite(value)) throw new Error('转换公式输出不是有限数');
    return {
      formula_id: row.id,
      formula_version: row.version,
      output_dimension: row.output_dimension,
      output_unit: row.output_unit,
      value,
      // 输入身份：按 code 字典序的 [code, value] 对；semanticHashRef 内部走 canonicalJson，
      // 非有限数会 loud fail 而不是被 JSON.stringify 悄悄写成 null。
      input_sha256: semanticHashRef('econ.conversion-formula-input', Object.keys(inputSchema).sort().map(code => [code, values[code]])),
    };
  }

  taskIdForRun(runId: string): number | null {
    const row = getDatabase().prepare('SELECT task_id FROM economic_calculation_runs WHERE id=?').get(runId) as { task_id: number } | undefined;
    return row ? Number(row.task_id) : null;
  }

  getRunTrace(runId: string, includeSensitive = true) {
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
    const result: { run: Record<string, unknown>; lines: Array<Record<string, unknown>> } = {
      run: { ...run, calculation_snapshot: snapshot, price_snapshot_sha256: run.price_snapshot_sha256 || null },
      lines: lines.map(line => ({ ...line,
        quantity_trace_status: line.quantity_lineage_id ? 'TRACEABLE' : 'UNTRACED_DECLARED',
        formula_trace_status: line.formula_id ? 'FORMULA_RECORDED' : 'DIRECT_QUANTITY',
        price_trace: { source: line.price_source || null, price_book_id: run.price_book_id || null, price_book_name: run.price_book_name || null, price_book_updated_at: run.price_book_updated_at || null, snapshot_sha256: run.price_snapshot_sha256 || null },
      })),
    };
    if (!includeSensitive) {
      delete (result.run as Record<string, unknown>).calculation_snapshot_json;
      (result.run as Record<string, unknown>).calculation_snapshot = { declaration: snapshot.declaration, calculation_type: snapshot.calculation_type, source_contract: snapshot.source_contract };
      result.lines = result.lines.map(line => ({ ...line, unit_price: null, amount: null, price_trace: { source: line.price_source || null, snapshot_sha256: run.price_snapshot_sha256 || null } }));
    }
    return result;
  }

  private collectFields(ast: ExprNode): string[] {
    const walk = (node: ExprNode): string[] => node.t === 'field' ? [node.code] : node.t === 'bin' ? [...walk(node.l), ...walk(node.r)] : node.t === 'not' ? walk(node.x) : node.t === 'fn' ? node.args.flatMap(walk) : [];
    return [...new Set(walk(ast))];
  }

  private inferDimension(ast: ExprNode, fields: Record<string, Quantity>): Quantity {
    if (ast.t === 'field') {
      const value = fields[ast.code];
      if (!value) throw new Error(`公式字段 ${ast.code} 未声明`);
      return value;
    }
    if (ast.t === 'const') return dimensionless(ast.v);
    if (ast.t === 'not') throw new Error('数值转换公式不得含 not');
    if (ast.t === 'bin') {
      if (!['+', '-', '*', '/'].includes(ast.op)) throw new Error(`数值转换公式不得含 ${ast.op}`);
      const left = this.inferDimension(ast.l, fields);
      const right = this.inferDimension(ast.r, fields);
      if (ast.op === '+') return add(left, right);
      if (ast.op === '-') return add(left, right);
      return ast.op === '*' ? mul(left, right) : div(left, right);
    }
    const args = ast.args.map(arg => this.inferDimension(arg, fields));
    if (ast.name === 'abs') return args[0];
    if (ast.name === 'min' || ast.name === 'max') return add(args[0], args[1]);
    if (ast.name === 'sqrt') return this.powDimension(args[0], 0.5);
    if (ast.name === 'pow') {
      if (ast.args[1].t !== 'const') throw new Error('pow 的指数必须是常量');
      return this.powDimension(args[0], ast.args[1].v);
    }
    if (args[0].dim !== dimensionless(1).dim) throw new Error(`${ast.name} 只接受无量纲输入`);
    return dimensionless(1);
  }

  private powDimension(value: Quantity, exponent: number): Quantity {
    const parsed = parseDimensionKey(value.dim);
    if (!parsed || !Number.isFinite(exponent)) throw new Error('公式幂运算的量纲无法解析');
    const dim = dimensionKey({
      cur: parsed.cur * exponent,
      m: parsed.m * exponent,
      l: parsed.l * exponent,
      t: parsed.t * exponent,
      theta: parsed.theta * exponent,
      n: parsed.n * exponent,
    });
    return makeQuantity(1, `${value.baseUnit}^${exponent}`, dim, { derived: true });
  }
}

export const economicTraceabilityService = new EconomicTraceabilityService();
