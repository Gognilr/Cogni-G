/** V6.0 J4：锚定不可变 COMPLETE ACTUAL 运行，反推指定原料的最高采购单价。 */
import { getDatabase } from '../main/database';

export interface BreakEvenPurchasePriceInput {
  task_id: number;
  raw_item_code: string;
  /** 毛利率 = (收入 - 原料 - 能耗) / 收入，0 即盈亏平衡。 */
  target_margin_rate?: number;
  actual_run_id?: string;
}

export interface BreakEvenPurchasePriceResult {
  state: 'CALCULATED' | 'INPUT_INSUFFICIENT'; task_id: number; raw_item_code: string; target_margin_rate: number;
  currency: string | null; quantity: number | null; quantity_unit: string | null; max_unit_price: number | null;
  target_contribution_margin: number | null; other_raw_cost: number | null; energy_cost: number | null;
  product_revenue: number | null; feasible: boolean | null; declarations: Array<{ code: string; reason: string }>;
  actual_run_id: string | null; source_evidence_sha256: string | null;
  method: 'REVENUE_MINUS_TARGET_MARGIN_MINUS_OTHER_COSTS_DIV_SELECTED_RAW_QTY';
}

function money(value: number): number { return Math.round((value + Number.EPSILON) * 100) / 100; }

export class BreakEvenPurchasePriceService {
  evaluate(input: BreakEvenPurchasePriceInput): BreakEvenPurchasePriceResult {
    const taskId = Number(input.task_id);
    const itemCode = typeof input.raw_item_code === 'string' ? input.raw_item_code.trim() : '';
    const rate = input.target_margin_rate === undefined ? 0 : Number(input.target_margin_rate);
    if (!Number.isInteger(taskId) || taskId <= 0) throw new Error('task_id 必须为正整数');
    if (!itemCode) throw new Error('必须指定待反推的原料条目');
    if (!Number.isFinite(rate) || rate < 0 || rate >= 1) throw new Error('target_margin_rate 必须在 [0, 1)');
    const db = getDatabase();
    const run = input.actual_run_id
      ? db.prepare(`SELECT * FROM economic_calculation_runs WHERE id=? AND task_id=? AND calculation_type='ACTUAL' AND status='COMPLETE'`).get(input.actual_run_id, taskId)
      : db.prepare(`SELECT * FROM economic_calculation_runs WHERE task_id=? AND calculation_type='ACTUAL' AND status='COMPLETE' ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(taskId);
    const actual = run as { id: string; source_evidence_sha256: string | null; calculation_snapshot_json: string; energy_cost: number; product_revenue: number } | undefined;
    const declarations: Array<{ code: string; reason: string }> = [];
    if (!actual) declarations.push({ code: 'COMPLETE_ACTUAL_RUN_REQUIRED', reason: '未找到可验证的 COMPLETE ACTUAL 运行，不能反推实际采购上限' });
    const lines = actual ? db.prepare('SELECT * FROM economic_calculation_lines WHERE run_id=?').all(actual.id) as Array<Record<string, unknown>> : [];
    const selected = lines.find(line => line.line_type === 'RAW' && line.item_code === itemCode && String(line.status).startsWith('CALCULATED'));
    if (actual && !selected) declarations.push({ code: 'RAW_ITEM_NOT_FOUND', reason: '指定原料不是该 ACTUAL 最小科目的主原料行' });
    const quantity = selected ? Number(selected.quantity) : null;
    if (selected && (!Number.isFinite(quantity) || quantity! <= 0)) declarations.push({ code: 'RAW_QUANTITY_INVALID', reason: 'ACTUAL 原料数量缺失或不大于零' });
    const productRevenue = actual ? Number(actual.product_revenue) : null;
    if (actual && (!Number.isFinite(productRevenue) || productRevenue! <= 0)) declarations.push({ code: 'PRODUCT_REVENUE_INVALID', reason: 'ACTUAL 产品收入缺失或不大于零' });
    let currency: string | null = null;
    if (actual) {
      try { currency = String((JSON.parse(actual.calculation_snapshot_json) as { currency?: unknown }).currency || '') || null; } catch { declarations.push({ code: 'ACTUAL_SNAPSHOT_INVALID', reason: 'ACTUAL 快照损坏' }); }
    }
    if (declarations.length > 0 || !actual || !selected || quantity == null || productRevenue == null) return {
      state: 'INPUT_INSUFFICIENT', task_id: taskId, raw_item_code: itemCode, target_margin_rate: rate,
      currency, quantity, quantity_unit: selected ? String(selected.quantity_unit || '') || null : null, max_unit_price: null,
      target_contribution_margin: null, other_raw_cost: null, energy_cost: actual ? Number(actual.energy_cost) : null, product_revenue: productRevenue,
      feasible: null, declarations, actual_run_id: actual?.id ?? null, source_evidence_sha256: actual?.source_evidence_sha256 ?? null,
      method: 'REVENUE_MINUS_TARGET_MARGIN_MINUS_OTHER_COSTS_DIV_SELECTED_RAW_QTY',
    };
    const otherRawCost = lines.filter(line => line.line_type === 'RAW' && line.item_code !== itemCode && String(line.status).startsWith('CALCULATED'))
      .reduce((sum, line) => sum + Number(line.amount || 0), 0);
    const energyCost = Number(actual.energy_cost);
    const targetMargin = productRevenue * rate;
    const maxUnitPrice = (productRevenue - targetMargin - otherRawCost - energyCost) / quantity;
    return {
      state: 'CALCULATED', task_id: taskId, raw_item_code: itemCode, target_margin_rate: rate, currency,
      quantity, quantity_unit: String(selected.quantity_unit || '') || null, max_unit_price: money(maxUnitPrice), target_contribution_margin: money(targetMargin),
      other_raw_cost: money(otherRawCost), energy_cost: money(energyCost), product_revenue: money(productRevenue), feasible: maxUnitPrice >= 0,
      declarations: [], actual_run_id: actual.id, source_evidence_sha256: actual.source_evidence_sha256,
      method: 'REVENUE_MINUS_TARGET_MARGIN_MINUS_OTHER_COSTS_DIV_SELECTED_RAW_QTY',
    };
  }
}

export const breakEvenPurchasePriceService = new BreakEvenPurchasePriceService();
