/** V6.0 J2：三账分离的最小批次核算；不替代 ERP/财务正式利润核算。 */
import crypto from 'crypto';
import { semanticHashRef } from '../shared/contracts/canonical-hash';
import { getDatabase } from '../main/database';
import { economicCalcService, EconCalcResult, CostLine } from './economic-calc-service';

export type EconomicCalculationType = 'ACTUAL' | 'ESTIMATED' | 'SCENARIO';
const TYPES: readonly EconomicCalculationType[] = ['ACTUAL', 'ESTIMATED', 'SCENARIO'];

export interface CreateBatchEconomicRunInput {
  task_id: number;
  calculation_type: EconomicCalculationType;
  price_book_id?: number;
  /** SCENARIO 必须显式给出至少一个字段覆盖，避免把估算账伪装成情景账。 */
  overrides?: Record<string, number>;
}

interface TaskBatch { production_batch_id: string | null; process_code: string | null }

function asFiniteNumberMap(input: unknown): Record<string, number> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const n = typeof value === 'number' ? value : Number(value);
    if (key.trim() && Number.isFinite(n)) out[key.trim()] = n;
  }
  return out;
}

/** 最小科目只取每类金额最大的已计价行；其余不是被吞掉，而是写进缺项/范围声明。 */
function primary(lines: CostLine[]): CostLine | null {
  return lines.filter(line => !line.blocked && Number.isFinite(line.cost))
    .sort((a, b) => Math.abs(b.cost) - Math.abs(a.cost))[0] || null;
}

// 域必须由调用方给：本文件的两处摘要一个是"证据谱系"、一个是"价格快照选型"，
// 语义完全不同。共用一个无域助手时，两者只要载荷字节偶然相同就会撞出同一摘要。
function sha(domain: string, value: unknown): string {
  return semanticHashRef(domain, value);
}

export class BatchEconomicAccountingService {
  create(input: CreateBatchEconomicRunInput) {
    if (!Number.isInteger(input.task_id) || input.task_id <= 0) throw new Error('task_id 不合法');
    if (!TYPES.includes(input.calculation_type)) throw new Error('calculation_type 必须为 ACTUAL/ESTIMATED/SCENARIO');
    const db = getDatabase();
    const task = db.prepare('SELECT production_batch_id,process_code FROM analysis_tasks WHERE id=?').get(input.task_id) as TaskBatch | undefined;
    if (!task) throw new Error('任务不存在');
    if (input.calculation_type === 'ACTUAL') {
      if (!task.production_batch_id) throw new Error('ACTUAL 账必须绑定已确认生产批次');
      const batch = db.prepare('SELECT process_code,status FROM production_batches WHERE id=?').get(task.production_batch_id) as { process_code: string; status: string } | undefined;
      if (!batch || batch.status.toLowerCase() !== 'confirmed') throw new Error('ACTUAL 账只接受 confirmed 生产批次');
      if (!task.process_code || batch.process_code !== task.process_code) throw new Error('ACTUAL 账的任务工艺与生产批次不匹配');
    }
    const overrides = asFiniteNumberMap(input.overrides);
    if (input.calculation_type === 'SCENARIO' && Object.keys(overrides).length === 0) throw new Error('SCENARIO 账必须显式给出至少一个情景覆盖值');

    const calc = input.calculation_type === 'SCENARIO'
      ? economicCalcService.calcWithOverrides(input.task_id, overrides, input.price_book_id)
      : economicCalcService.calcForTask(input.task_id, input.price_book_id);
    if (input.calculation_type === 'SCENARIO') {
      const applied = calc.applied_overrides || [];
      if (applied.length !== Object.keys(overrides).length) throw new Error('SCENARIO 覆盖含未绑定或被忽略字段');
      if (!applied.some(item => item.changed)) throw new Error('SCENARIO 覆盖未改变任何有效经济输入');
    }
    return this.persist(input, task.production_batch_id, calc, overrides);
  }

  private persist(input: CreateBatchEconomicRunInput, batchId: string | null, calc: EconCalcResult, overrides: Record<string, number>) {
    const db = getDatabase();
    const raw = primary(calc.raw_lines);
    const energy = primary(calc.energy_lines);
    const product = primary(calc.product_lines);
    const omitted = [
      ['主原料', raw, calc.raw_lines.length], ['主要能耗', energy, calc.energy_lines.length], ['主产品', product, calc.product_lines.length],
    ].filter(([, line]) => !line).map(([name]) => `${name}缺项`);
    const sourceLineage = new Map<string, { id: string; field_code: string; value_kind: string; verification_status: string; acquisition_source: string; source_record_id: string | null; source_file_sha256: string | null; timestamp: string | null }>();
    if (input.calculation_type === 'ACTUAL' && batchId) {
      const findActual = db.prepare(`SELECT id,field_code,value_kind,verification_status,acquisition_source,source_record_id,source_file_sha256,timestamp
        FROM data_lineage_records
        WHERE field_code=? AND batch_id=? AND value_kind='OBSERVED' AND verification_status IN ('VERIFIED','APPROVED')
        ORDER BY created_at DESC,id DESC LIMIT 1`);
      for (const line of [raw, energy, product].filter((item): item is CostLine => !!item)) {
        const row = findActual.get(line.field_code, batchId) as { id: string; field_code: string; value_kind: string; verification_status: string; acquisition_source: string; source_record_id: string | null; source_file_sha256: string | null; timestamp: string | null } | undefined;
        if (row) sourceLineage.set(line.field_code, row);
      }
    }
    const sourceMissing = input.calculation_type === 'ACTUAL'
      ? [raw, energy, product].filter((item): item is CostLine => !!item).filter(line => !sourceLineage.has(line.field_code)).map(line => `ACTUAL 来源不足：${line.field_code} 缺少同批次 OBSERVED 且 VERIFIED/APPROVED 的血缘`)
      : [];
    const explicitMissing = [
      ...omitted,
      ...(calc.missing_inputs || []).map(x => x.reason || x.code),
      ...(calc.blocked_lines || []).map(x => x.reason),
      ...sourceMissing,
    ];
    const rawCost = raw ? raw.cost : 0;
    const energyCost = energy ? energy.cost : 0;
    const productRevenue = product ? product.cost : 0;
    const resolvedBookId = input.price_book_id ?? calc.book_id;
    const price = resolvedBookId == null ? undefined : db.prepare('SELECT updated_at,effective_from FROM econ_price_books WHERE id=?').get(resolvedBookId) as { updated_at?: string; effective_from?: string | null } | undefined;
    const taskEffectiveAt = economicCalcService.getTaskEffectiveAt(input.task_id);
    const priceRows = resolvedBookId == null ? [] : economicCalcService.getEffectivePriceRowsForTask(input.task_id, resolvedBookId);
    if (input.calculation_type === 'ACTUAL' && !price?.effective_from) explicitMissing.push('ACTUAL 价格账套缺少 effective_from，不能证明批次时点价格口径');
    const evidenceRows = [...sourceLineage.values()].sort((a, b) => a.field_code.localeCompare(b.field_code));
    const sourceEvidenceSha256 = sha('econ.batch-source-evidence', { batch_id: batchId, calculation_type: input.calculation_type, lineage: evidenceRows });
    const priceSnapshot = { book_id: resolvedBookId ?? null, book_updated_at: price?.updated_at ?? null, effective_from: price?.effective_from ?? null, task_effective_at: taskEffectiveAt, prices: priceRows };
    const snapshot = {
      scope: 'RULE_15_MINIMUM',
      declaration: '仅主原料成本、主要能耗、主产品收入；不追八项全算；缺项显式声明。',
      calculation_type: input.calculation_type,
      currency: calc.currency,
      selected: { raw_item_code: raw?.item_code || null, energy_item_code: energy?.item_code || null, product_item_code: product?.item_code || null },
      omitted_line_counts: { raw: Math.max(0, calc.raw_lines.length - (raw ? 1 : 0)), energy: Math.max(0, calc.energy_lines.length - (energy ? 1 : 0)), product: Math.max(0, calc.product_lines.length - (product ? 1 : 0)) },
      missing_declarations: explicitMissing,
      calc_state: calc.calc_state || calc.status,
      price_snapshot: priceSnapshot,
      source_contract: {
        kind: input.calculation_type === 'ACTUAL' ? 'CONFIRMED_BATCH_OBSERVATION' : input.calculation_type === 'ESTIMATED' ? 'TASK_CURRENT_ESTIMATE' : 'TASK_BASELINE_WITH_OVERRIDES',
        batch_id: batchId,
        lineage: evidenceRows,
        source_evidence_sha256: sourceEvidenceSha256,
      },
      scenario_overrides: input.calculation_type === 'SCENARIO' ? (calc.applied_overrides || []) : undefined,
    };
    const runId = crypto.randomUUID();
    const now = new Date().toISOString();
    const status = explicitMissing.length || calc.status !== 'complete' ? 'INCOMPLETE' : 'COMPLETE';
    const write = db.transaction(() => {
      db.prepare(`INSERT INTO economic_calculation_runs
        (id,batch_id,task_id,calculation_type,price_book_id,price_book_updated_at,price_snapshot_sha256,status,raw_cost,energy_cost,utility_cost,product_revenue,byproduct_revenue,contribution_margin,calculation_snapshot_json,created_at,source_evidence_sha256)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        runId, batchId, input.task_id, input.calculation_type, resolvedBookId,
        price?.updated_at ?? null, sha('econ.batch-price-snapshot', { price_snapshot: priceSnapshot, selected: { raw, energy, product } }), status,
        rawCost, energyCost, null, productRevenue, null, productRevenue - rawCost - energyCost, JSON.stringify(snapshot), now, sourceEvidenceSha256,
      );
      const insert = db.prepare(`INSERT INTO economic_calculation_lines
        (id,run_id,line_type,item_code,quantity,quantity_unit,unit_price,price_unit,amount,quantity_lineage_id,price_source,formula_id,status,error_code,created_at,formula_input_sha256)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      const findLineage = db.prepare(`SELECT id FROM data_lineage_records
        WHERE field_code=? AND ((? IS NOT NULL AND batch_id=?) OR entity_id=?) ORDER BY created_at DESC,id DESC LIMIT 1`);
      for (const [type, line] of [['RAW', raw], ['ENERGY', energy], ['PRODUCT', product]] as Array<[string, CostLine | null]>) {
        if (line) {
          const lineage = input.calculation_type === 'ACTUAL'
            ? sourceLineage.get(line.field_code)
            : findLineage.get(line.field_code, batchId, batchId, String(input.task_id)) as { id: string } | undefined;
          // 无真实血缘时保留 null + 显式状态；严禁以 task id 或字段编码伪造 FK。
          insert.run(crypto.randomUUID(), runId, type, line.item_code, line.qty, line.unit, line.unit_price, line.unit, line.cost, lineage?.id ?? null, 'econ_price_book', line.formula_id ?? null, lineage ? 'CALCULATED' : 'CALCULATED_UNTRACED', lineage ? null : 'QUANTITY_LINEAGE_UNAVAILABLE', now, line.formula_input_sha256 ?? null);
        }
        else insert.run(crypto.randomUUID(), runId, type, `MISSING_${type}`, null, null, null, null, null, null, null, null, 'DECLARED_MISSING', 'MISSING_MINIMUM_ACCOUNT', now, null);
      }
      if (batchId) {
        const existing = db.prepare('SELECT id FROM batch_economic_results WHERE batch_id=?').get(batchId) as { id: string } | undefined;
        const column = input.calculation_type === 'ACTUAL' ? 'actual_run_id' : input.calculation_type === 'ESTIMATED' ? 'estimated_run_id' : 'scenario_run_id';
        if (existing) db.prepare(`UPDATE batch_economic_results SET ${column}=?, updated_at=? WHERE id=?`).run(runId, now, existing.id);
        else db.prepare(`INSERT INTO batch_economic_results (id,batch_id,${column},created_at,updated_at) VALUES (?,?,?,?,?)`).run(crypto.randomUUID(), batchId, runId, now, now);
      }
    });
    write();
    return { id: runId, status, calculation_type: input.calculation_type, batch_id: batchId, raw_cost: rawCost, energy_cost: energyCost, product_revenue: productRevenue, contribution_margin: productRevenue - rawCost - energyCost, missing_declarations: explicitMissing, snapshot };
  }

  listForTask(taskId: number) {
    return getDatabase().prepare(`SELECT id,batch_id,task_id,calculation_type,status,raw_cost,energy_cost,product_revenue,contribution_margin,calculation_snapshot_json,created_at
      FROM economic_calculation_runs WHERE task_id=? ORDER BY created_at DESC,rowid DESC`).all(taskId);
  }
}

export const batchEconomicAccountingService = new BatchEconomicAccountingService();
