import crypto from 'crypto';
import Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { mlBridgeService, type ReconciliationEngineResult } from './ml-bridge-service';
import { industrialQuantityService } from './industrial-quantity-service';

type TermInput = string | { field_code?: string; fieldCode?: string; coefficient?: number };
type Term = { fieldCode: string; coefficient: number };

export interface ReconciliationModelInput {
  process_code: string;
  name: string;
  input_definition: TermInput[];
  output_definition: TermInput[];
  inventory_definition?: TermInput[] | null;
  loss_definition?: TermInput[] | null;
  tolerance?: number | null;
  status?: 'draft' | 'active' | 'inactive';
}

export interface ReconciliationRunInput {
  model_id: string;
  batch_id: string;
  values: Record<string, {
    value: number | null;
    unit: string;
    source: 'BATCH_FACT' | 'FILE_IMPORT' | 'MANUAL_VERIFIED';
    source_record_id: string;
  } | undefined>;
}

/** I2 训练前物料平衡门的可审计结论。仅 `eligible_for_a=true` 的绑定批次可保留 A 类资格。 */
export interface BatchTrainingEligibility {
  eligible_for_a: boolean;
  code: 'NOT_BATCH_BOUND' | 'BATCH_NOT_FOUND' | 'PROCESS_MISMATCH' | 'NOT_CONFIGURED' | 'PASSED' | 'NOT_CHECKED' | 'OVER_LIMIT';
  batch_id: string | null;
  process_code: string;
  model_ids: string[];
  blocking_run_ids: string[];
  reason: string;
}

function now(): string { return new Date().toISOString(); }
function matrixRank(matrix: number[][], tolerance = 1e-10): number {
  const a = matrix.map(row => row.slice()); let rank = 0;
  const rows = a.length; const cols = a[0]?.length ?? 0;
  for (let col = 0; col < cols && rank < rows; col++) {
    let pivot = rank;
    for (let r = rank + 1; r < rows; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) <= tolerance) continue;
    [a[rank], a[pivot]] = [a[pivot], a[rank]];
    const divisor = a[rank][col]; for (let j = col; j < cols; j++) a[rank][j] /= divisor;
    for (let r = 0; r < rows; r++) if (r !== rank) { const factor = a[r][col]; for (let j = col; j < cols; j++) a[r][j] -= factor * a[rank][j]; }
    rank++;
  }
  return rank;
}
function parseJson(raw: string | null): unknown { try { return raw ? JSON.parse(raw) : []; } catch { throw new Error('协调模型定义 JSON 损坏'); } }
function parseTerms(value: unknown, sign: number, seen: Set<string>): Term[] {
  if (!Array.isArray(value)) throw new Error('协调模型字段定义必须为数组');
  return value.map((entry) => {
    const raw = typeof entry === 'string' ? entry : (entry && typeof entry === 'object' ? ((entry as Record<string, unknown>).field_code ?? (entry as Record<string, unknown>).fieldCode) : null);
    const code = typeof raw === 'string' ? raw.trim() : '';
    if (!code) throw new Error('协调模型存在空 field_code');
    if (seen.has(code)) throw new Error(`协调模型字段重复：${code}`);
    seen.add(code);
    const given = entry && typeof entry === 'object' ? Number((entry as Record<string, unknown>).coefficient ?? 1) : 1;
    if (!Number.isFinite(given) || given === 0) throw new Error(`协调模型字段 ${code} 的系数无效`);
    return { fieldCode: code, coefficient: sign * given };
  });
}

export class ReconciliationService {
  private db(): Database.Database { return getDatabase(); }

  list(processCode?: string): Array<Record<string, unknown>> {
    const db = this.db();
    return processCode
      ? db.prepare('SELECT * FROM reconciliation_models WHERE process_code=? ORDER BY name, version DESC').all(processCode) as Array<Record<string, unknown>>
      : db.prepare('SELECT * FROM reconciliation_models ORDER BY process_code, name, version DESC').all() as Array<Record<string, unknown>>;
  }

  get(id: string): Record<string, unknown> | undefined {
    return this.db().prepare('SELECT * FROM reconciliation_models WHERE id=?').get(id) as Record<string, unknown> | undefined;
  }

  /**
   * I2：训练前只接受“全部已启用装置平衡均直接通过”的批次。
   * - 未绑定生产批次的历史/R&D 任务不伪装为已检查；保留既有训练语义。
   * - 有配置却未跑协调，或 FAILED / PASSED_AFTER_ELIMINATION，均不得作为 A 类样本。
   * - `tolerance` 是 I1 已定的 α（χ² 显著性水平），不另造平行的允许偏差口径。
   */
  assessBatchTrainingEligibility(processCode: string | null | undefined, batchId: string | null | undefined): BatchTrainingEligibility {
    const code = typeof processCode === 'string' ? processCode.trim() : '';
    const batch = typeof batchId === 'string' ? batchId.trim() : '';
    if (!batch) return { eligible_for_a: true, code: 'NOT_BATCH_BOUND', batch_id: null, process_code: code, model_ids: [], blocking_run_ids: [], reason: '任务未绑定生产批次，不适用装置平衡门' };
    if (!code) return { eligible_for_a: false, code: 'NOT_CHECKED', batch_id: batch, process_code: '', model_ids: [], blocking_run_ids: [], reason: '绑定批次的任务缺少 process_code，无法执行装置平衡检查' };
    const db = this.db();
    const boundBatch = db.prepare('SELECT process_code FROM production_batches WHERE id=?').get(batch) as { process_code: string } | undefined;
    if (!boundBatch) {
      return { eligible_for_a: false, code: 'BATCH_NOT_FOUND', batch_id: batch, process_code: code, model_ids: [], blocking_run_ids: [], reason: '绑定的生产批次不存在' };
    }
    if (boundBatch.process_code !== code) {
      return { eligible_for_a: false, code: 'PROCESS_MISMATCH', batch_id: batch, process_code: code, model_ids: [], blocking_run_ids: [], reason: '批次所属工艺与任务 process_code 不一致' };
    }
    const models = db.prepare("SELECT id FROM reconciliation_models WHERE process_code=? AND status='active' ORDER BY id").all(code) as Array<{ id: string }>;
    if (models.length === 0) return { eligible_for_a: true, code: 'NOT_CONFIGURED', batch_id: batch, process_code: code, model_ids: [], blocking_run_ids: [], reason: '该装置尚无启用的平衡配置' };
    const latestRun = db.prepare('SELECT id,status,residuals_json FROM reconciliation_runs WHERE model_id=? AND batch_id=? ORDER BY created_at DESC, id DESC LIMIT 1');
    const blocking: string[] = [];
    for (const model of models) {
      const run = latestRun.get(model.id, batch) as { id: string; status: string; residuals_json: string | null } | undefined;
      if (!run) { blocking.push(`missing:${model.id}`); continue; }
      let eliminated = 0;
      try {
        const parsed = run.residuals_json ? JSON.parse(run.residuals_json) as { eliminated?: unknown } : null;
        eliminated = Array.isArray(parsed?.eliminated) ? parsed!.eliminated.length : 0;
      } catch { eliminated = 1; }
      if (run.status !== 'PASSED' || eliminated > 0) blocking.push(run.id);
    }
    if (blocking.length > 0) {
      const unchecked = blocking.some(id => id.startsWith('missing:'));
      return { eligible_for_a: false, code: unchecked ? 'NOT_CHECKED' : 'OVER_LIMIT', batch_id: batch, process_code: code, model_ids: models.map(m => m.id), blocking_run_ids: blocking,
        reason: unchecked ? '存在启用的装置平衡配置但批次尚未完成协调' : '批次物料平衡超限或依赖剔除测点后才通过，不得进入 A 级训练池' };
    }
    return { eligible_for_a: true, code: 'PASSED', batch_id: batch, process_code: code, model_ids: models.map(m => m.id), blocking_run_ids: [], reason: '全部启用的装置平衡配置均直接通过' };
  }

  save(id: string | null, input: ReconciliationModelInput, approvedBy?: string): Record<string, unknown> {
    const db = this.db();
    const processCode = input.process_code.trim();
    const name = input.name.trim();
    if (!processCode || !name) throw new Error('process_code 和 name 不能为空');
    const check = new Set<string>();
    // Parse before write: a malformed balance definition must never enter the model ledger.
    parseTerms(input.input_definition, 1, check);
    parseTerms(input.output_definition, -1, check);
    parseTerms(input.inventory_definition ?? [], -1, check);
    parseTerms(input.loss_definition ?? [], -1, check);
    const tolerance = input.tolerance == null ? null : Number(input.tolerance);
    if (tolerance != null && (!Number.isFinite(tolerance) || tolerance <= 0 || tolerance >= 1)) throw new Error('tolerance 必须是 0 到 1 之间的 alpha');
    const existing = id ? this.get(id) : undefined;
    if (id && !existing) throw new Error('协调模型不存在');
    const version = existing ? Number(existing.version) + 1 : 1;
    const savedId = id || crypto.randomUUID();
    const status = input.status ?? 'draft';
    const args = [processCode, name, version, JSON.stringify(input.input_definition), JSON.stringify(input.output_definition),
      input.inventory_definition ? JSON.stringify(input.inventory_definition) : null, input.loss_definition ? JSON.stringify(input.loss_definition) : null,
      tolerance, status, status === 'active' ? (approvedBy || null) : null, status === 'active' ? now() : null, now(), savedId];
    if (existing) {
      db.prepare(`UPDATE reconciliation_models SET process_code=?,name=?,version=?,input_definition_json=?,output_definition_json=?,inventory_definition_json=?,loss_definition_json=?,tolerance=?,status=?,approved_by=?,approved_at=?,created_at=? WHERE id=?`).run(...args);
    } else {
      db.prepare(`INSERT INTO reconciliation_models (process_code,name,version,input_definition_json,output_definition_json,inventory_definition_json,loss_definition_json,tolerance,status,approved_by,approved_at,created_at,id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...args);
    }
    return this.get(savedId)!;
  }

  async run(input: ReconciliationRunInput): Promise<ReconciliationEngineResult & { run_id?: string; raw_balance_error?: number; reconciled_balance_error?: number; excluded_missing_precision?: string[] }> {
    const db = this.db();
    const model = this.get(input.model_id);
    if (!model) throw new Error('协调模型不存在');
    if (model.status !== 'active') throw new Error('仅已启用的协调模型可执行');
    const batch = db.prepare('SELECT process_code FROM production_batches WHERE id=?').get(input.batch_id) as { process_code: string } | undefined;
    if (!batch) throw new Error('协调批次不存在');
    if (batch.process_code !== model.process_code) throw new Error('协调批次与模型工艺不匹配');
    const seen = new Set<string>();
    const terms = [
      ...parseTerms(parseJson(model.input_definition_json as string), 1, seen),
      ...parseTerms(parseJson(model.output_definition_json as string), -1, seen),
      ...parseTerms(parseJson(model.inventory_definition_json as string | null), -1, seen),
      ...parseTerms(parseJson(model.loss_definition_json as string | null), -1, seen),
    ];
    const dict = db.prepare('SELECT field_code, unit, standard_field_type, precision_abs FROM field_dictionary WHERE field_code=?');
    const y: number[] = [], rawValues: Array<number | null> = [], sigma: number[] = [], measured: boolean[] = [], excluded: string[] = [];
    const evidenceLedger: Array<{ field_code: string; value: number | null; unit: string; source: string; source_record_id: string }> = [];
    let expectedDimension: string | null = null;
    let expectedBaseUnit: string | null = null;
    for (const term of terms) {
      const evidence = input.values[term.fieldCode];
      if (!evidence) throw new Error(`协调字段 ${term.fieldCode} 缺少值及证据`);
      if (!evidence.unit.trim() || !evidence.source_record_id.trim()) throw new Error(`协调字段 ${term.fieldCode} 缺少单位或证据引用`);
      const field = dict.get(term.fieldCode) as { field_code: string; unit: string | null; standard_field_type: string | null; precision_abs: number | null } | undefined;
      if (!field) throw new Error(`协调字段 ${term.fieldCode} 不在字段字典`);
      const rawNumber = evidence.value;
      if (rawNumber != null && (typeof rawNumber !== 'number' || !Number.isFinite(rawNumber))) throw new Error(`协调字段 ${term.fieldCode} 的值必须为有限数或 null`);
      const basis = industrialQuantityService.fromField(term.fieldCode, rawNumber ?? 0, evidence.unit, db);
      if (expectedDimension == null) {
        expectedDimension = basis.dim;
        expectedBaseUnit = basis.baseUnit;
      } else if (basis.dim !== expectedDimension || basis.baseUnit !== expectedBaseUnit) {
        throw new Error(`协调模型含不同量纲或不同 base 单位：${term.fieldCode}`);
      }
      const precision = field.precision_abs == null ? null : Number(field.precision_abs);
      const normalizedPrecision = precision != null && Number.isFinite(precision) && precision > 0
        ? Math.abs(industrialQuantityService.fromField(term.fieldCode, (rawNumber ?? 0) + precision, evidence.unit, db).value - basis.value)
        : null;
      // Missing precision is explicitly an unmeasured variable, never a guessed sigma.
      const isMeasured = rawNumber != null && normalizedPrecision != null && normalizedPrecision > 0;
      if (rawNumber != null && !isMeasured) excluded.push(term.fieldCode);
      y.push(rawNumber == null ? 0 : basis.value);
      rawValues.push(rawNumber == null ? null : basis.value);
      sigma.push(isMeasured ? normalizedPrecision! / Math.sqrt(3) : 1);
      measured.push(isMeasured);
      evidenceLedger.push({ field_code: term.fieldCode, value: rawNumber, unit: evidence.unit, source: evidence.source, source_record_id: evidence.source_record_id });
    }
    const constraints = [terms.map(t => t.coefficient)];
    const unknownColumns = constraints.map(row => row.filter((_coefficient, i) => !measured[i]));
    const unknownCount = measured.filter(v => !v).length;
    const observable = matrixRank(unknownColumns) === unknownCount;
    const alpha = model.tolerance == null ? 0.05 : Number(model.tolerance);
    // I1 §3.5: reject before the engine when a missing-precision/unmeasured
    // variable cannot be independently solved by the balance configuration.
    const result: ReconciliationEngineResult = observable
      ? await mlBridgeService.reconcile({ constraints, c: [0], y, sigma, measured_mask: measured, alpha, labels: terms.map(t => t.fieldCode) })
      : { status: 'UNOBSERVABLE', reason: '未测变量不可观测：请补充独立计量或拆分平衡模型', eliminated: [] };
    const raw = rawValues.every(value => value != null) ? terms.reduce((sum, term, i) => sum + term.coefficient * y[i], 0) : null;
    const reconciled = result.x_hat ? terms.reduce((sum, term, i) => sum + term.coefficient * result.x_hat![i], 0) : null;
    const runId = crypto.randomUUID();
    db.prepare(`INSERT INTO reconciliation_runs (id,model_id,batch_id,raw_balance_error,reconciled_balance_error,status,residuals_json,adjusted_values_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)`).run(
      runId, input.model_id, input.batch_id, raw, reconciled, result.status,
      JSON.stringify({ chi2: result.chi2 ?? null, z_scores: result.z_scores ?? null, eliminated: result.eliminated, u_hat: result.u_hat ?? null, excluded_missing_precision: excluded }),
      JSON.stringify({
        labels: terms.map(t => t.fieldCode),
        raw_values: rawValues,
        normalized_engine_values: y,
        normalized_unit: expectedBaseUnit,
        reconciled_values: result.x_hat ?? null,
        adjustments: result.adjustments ?? null,
        model_version: model.version,
        evidence: evidenceLedger,
        evidence_hash: crypto.createHash('sha256').update(JSON.stringify(evidenceLedger)).digest('hex'),
      }), now());
    return { ...result, run_id: runId, raw_balance_error: raw ?? undefined, reconciled_balance_error: reconciled ?? undefined, excluded_missing_precision: excluded };
  }

  listRuns(modelId?: string, batchId?: string): Array<Record<string, unknown>> {
    const db = this.db();
    if (modelId) return db.prepare('SELECT * FROM reconciliation_runs WHERE model_id=? ORDER BY created_at DESC').all(modelId) as Array<Record<string, unknown>>;
    if (batchId) return db.prepare('SELECT * FROM reconciliation_runs WHERE batch_id=? ORDER BY created_at DESC').all(batchId) as Array<Record<string, unknown>>;
    return db.prepare('SELECT * FROM reconciliation_runs ORDER BY created_at DESC LIMIT 500').all() as Array<Record<string, unknown>>;
  }
}

export const reconciliationService = new ReconciliationService();
