/** V6.0 J4：基于已通过量纲门的真实任务核算，反推指定原料的最高采购单价。 */
import { economicCalcService } from './economic-calc-service';

export interface BreakEvenPurchasePriceInput {
  task_id: number;
  raw_item_code: string;
  /** 毛利率 = (收入 - 原料 - 能耗) / 收入，0 即盈亏平衡。 */
  target_margin_rate?: number;
  price_book_id?: number;
}

export interface BreakEvenPurchasePriceResult {
  state: 'CALCULATED' | 'INPUT_INSUFFICIENT'; task_id: number; raw_item_code: string; target_margin_rate: number;
  currency: string | null; quantity: number | null; quantity_unit: string | null; max_unit_price: number | null;
  target_contribution_margin: number | null; other_raw_cost: number | null; energy_cost: number | null;
  product_revenue: number | null; feasible: boolean | null; declarations: Array<{ code: string; reason: string }>;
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
    const calc = economicCalcService.calcForTask(taskId, input.price_book_id);
    const declarations = (calc.missing_inputs || []).map(item => ({ code: item.code, reason: item.reason }));
    if (calc.status !== 'complete') declarations.push({ code: 'INCOMPLETE_ECONOMIC_CALC', reason: '经济核算未完成，不能反推采购上限' });
    for (const line of calc.blocked_lines || []) declarations.push({ code: `BLOCKED:${line.reason_code}`, reason: line.reason });
    const selected = calc.raw_lines.find(line => line.item_code === itemCode);
    if (!selected) declarations.push({ code: 'RAW_ITEM_NOT_FOUND', reason: '指定原料不在当前真实核算的原料行中' });
    if (selected && selected.blocked) declarations.push({ code: `RAW_ITEM_BLOCKED:${selected.blocked_reason_code || 'UNKNOWN'}`, reason: '指定原料未通过计价/量纲门，不能反推单价' });
    if (selected && (!Number.isFinite(selected.qty) || selected.qty <= 0)) declarations.push({ code: 'RAW_QUANTITY_INVALID', reason: '指定原料数量缺失或不大于零，不能除以数量反推单价' });
    if (!Number.isFinite(calc.product_revenue) || calc.product_revenue <= 0) declarations.push({ code: 'PRODUCT_REVENUE_INVALID', reason: '产品收入缺失或不大于零，无法定义目标利润率' });
    if (declarations.length > 0 || !selected) return { state: 'INPUT_INSUFFICIENT', task_id: taskId, raw_item_code: itemCode, target_margin_rate: rate,
      currency: calc.currency || null, quantity: selected?.qty ?? null, quantity_unit: selected?.unit ?? null, max_unit_price: null,
      target_contribution_margin: null, other_raw_cost: null, energy_cost: null, product_revenue: Number.isFinite(calc.product_revenue) ? calc.product_revenue : null,
      feasible: null, declarations, method: 'REVENUE_MINUS_TARGET_MARGIN_MINUS_OTHER_COSTS_DIV_SELECTED_RAW_QTY' };
    const otherRawCost = calc.raw_lines.filter(line => line.item_code !== itemCode && !line.blocked).reduce((sum, line) => sum + line.cost, 0);
    const targetMargin = calc.product_revenue * rate;
    const maxUnitPrice = (calc.product_revenue - targetMargin - otherRawCost - calc.energy_cost) / selected.qty;
    return { state: 'CALCULATED', task_id: taskId, raw_item_code: itemCode, target_margin_rate: rate, currency: calc.currency,
      quantity: selected.qty, quantity_unit: selected.unit, max_unit_price: money(maxUnitPrice), target_contribution_margin: money(targetMargin),
      other_raw_cost: money(otherRawCost), energy_cost: money(calc.energy_cost), product_revenue: money(calc.product_revenue), feasible: maxUnitPrice >= 0,
      declarations: [], method: 'REVENUE_MINUS_TARGET_MARGIN_MINUS_OTHER_COSTS_DIV_SELECTED_RAW_QTY' };
  }
}

export const breakEvenPurchasePriceService = new BreakEvenPurchasePriceService();
