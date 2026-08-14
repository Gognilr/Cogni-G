/**
 * V4.0 A1/A2 经济核算引擎（绝对经济模型公共底座）
 *
 * 职责：把任务实测值（原料消耗/能耗量/产品产出）按价格账套折算为
 *       原料成本 + 能耗成本 + 产品收入 → 毛利，能耗行附装置(node)/装置区(area)归属。
 *
 * ⚠️ 安全红线（不可违反）：
 *   econ_prices.unit_price 与一切派生成本/毛利属 C 级商业机密，永不出境——
 *   本服务结果只经 econ:* 只读 IPC 到前端本地展示，绝不写入六层包/外发链路。
 *
 * ⚠️ 接口冻结：EconCalcResult 是 A 模块与 C3/C4/C5/B4 的公共契约（波及 8 处），
 *   扩展只加可选字段，不改既有字段名/语义。
 *
 * 口径声明（红线一）：本核算为工艺优化边际测算，不替代 ERP/财务正式利润核算，
 *   所有消费本结果的 UI/报告必须常驻该声明。
 *
 * 数值读取契约（架构书 §3.2，BUG-1 教训）：三张任务值表的值列名各不相同——
 *   task_process_metric_values.actual_value / task_raw_material_metric_values.value_number /
 *   task_product_result_values.actual_value_number。不得复用其他仓库的取值函数。
 */
import crypto from 'crypto';
import { getDatabase } from '../main/database';
import { semanticHashRef } from '../shared/contracts/canonical-hash';
import { ServiceMessageItem, createWarnCollector } from './service-messages';
import { goldenBatchRepository, GoldenBatch } from '../repositories/golden-batch-repository';
import {
  DimensionError,
  DIM_CURRENCY,
  assertDim,
  currency as makeCurrency,
  div as qDiv,
  makeQuantity,
  mul as qMul,
  type DimensionKey,
} from './industrial-quantity';
import { industrialQuantityService } from './industrial-quantity-service';
import { economicTraceabilityService } from './economic-traceability-service';

/**
 * V6.0 E2：显式阻断状态码。取代历史「算不出就按 0 计」的静默降级——
 * 任一计价行不成立时，结果整体标 `calc_state = 'ECON_CALC_BLOCKED'`，并在
 * `blocked_lines` 列出缺什么、怎么修（人话中文）。
 */
export const ECON_CALC_BLOCKED = 'ECON_CALC_BLOCKED';

/** E2：计价行被阻断的原因分类（渲染层可据此分组，文案仍以 reason/suggested_action 为准）。 */
export type EconBlockedReasonCode =
  | 'MISSING_PRICE_BOOK'        // 无激活价格账套 / 指定账套不存在
  | 'MISSING_PRICE'             // 账套内该条目无价格
  | 'MISSING_QUANTITY'          // 正式核算必填数量字段无有效实测值
  | 'NON_QUANTITY_FIELD'        // 温度/物性/热值/质量指标不是数量，不能直接乘单价
  | 'DIMENSION_MISMATCH'        // E2 量纲门：数量 × 单价 ≠ 货币（CUR1）
  | 'UNREGISTERED_DIMENSION'    // 数量或计价单位量纲未登记，跨单位计价无法证明量纲齐性
  | 'NO_UNIT_CONVERSION'        // 同量纲但缺 unit_conversions 换算关系
  | 'CONVERSION_NOT_APPROVED';  // 跨单位计价缺「已审核换算」资格

/**
 * E2：一条被阻断的计价行。**这不是财务凭证**（规则 #15）——只用于告诉用户
 * 「这条边际经济证据为什么算不出来、去哪里补」。
 */
export interface EconCalcBlockedLine {
  /** 恒为 'ECON_CALC_BLOCKED'，便于消费方无需理解分类码即可判定。 */
  status: typeof ECON_CALC_BLOCKED;
  reason_code: EconBlockedReasonCode;
  field_code: string;
  /** 人语优先（规则 #14①）：字段中文名，无名时回退编码。 */
  field_label: string;
  field_unit: string;
  item_code: string;
  item_name: string;
  link_role: string;
  price_unit: string;
  qty: number | null;
  unit_price: number | null;
  /** 人话中文原因（不含编码术语）。 */
  reason: string;
  /** 人话中文修复建议（告诉用户去哪个页面补什么）。 */
  suggested_action: string;
  /** 量纲门细节（仅量纲相关阻断有值）：数量量纲 / 单价量纲 / 乘积量纲。 */
  qty_dim?: string | null;
  price_dim?: string | null;
  product_dim?: string | null;
}

export interface CostLine {
  item_code: string;
  name: string;
  field_code: string;
  qty: number;
  unit: string;
  unit_price: number;
  cost: number;
  /**
   * E2：该行未通过计价门（金额不成立）。历史消费方仍能读到 cost=0（契约冻结不改列），
   * 但**看到 blocked=true 就不得把 0 当作真实金额**——真实原因见 EconCalcResult.blocked_lines。
   */
  blocked?: true;
  blocked_reason_code?: EconBlockedReasonCode;
  formula_id?: string | null;
  formula_input_sha256?: string | null;
}

export interface EnergyCostLine extends CostLine {
  node_code: string | null;
  area_code: string | null;
}

export interface EconCalcResult {
  /** A3：complete 才可作为正式毛利/快照/报告依据；draft_incomplete 仅供草稿估算。 */
  status: 'complete' | 'draft_incomplete';
  /**
   * V5.9-U5：`reason` / `suggested_action` 仍为中文成品串（逐字不变，兼容既有消费方）；
   * 新增 `*_tpl` / `reason_params` 供渲染层 `t(tpl, params)` 出多语言文本。缺 tpl 时回退中文串。
   */
  missing_inputs: Array<{ code: string; reason: string; field_label?: string; metric_type?: string; field_unit?: string; price_unit?: string; suggested_action?: string;
    reason_tpl?: string; reason_params?: Record<string, string | number>; action_tpl?: string }>;
  book_id: number | null;
  currency: string;
  raw_cost: number;
  energy_cost: number;
  product_revenue: number;
  gross_margin: number;
  raw_lines: CostLine[];
  energy_lines: EnergyCostLine[];
  product_lines: CostLine[];
  warnings: string[];
  /** V5.9-U5：与 warnings 一一对应的结构化版本，渲染层优先消费（见 service-messages.ts）。 */
  warning_items?: ServiceMessageItem[];
  applied_overrides?: Array<{ field_code: string; base_value: number | null; override_value: number; changed: boolean }>;
  /**
   * V6.0 E2：真实三态。`status` 是冻结契约（二态，语义逐字不变），本字段在其上**只做收紧**：
   * 凡 `calc_state === 'ECON_CALC_BLOCKED'` 者，`status` 必为 `draft_incomplete`（绝不会是
   * `complete`）——即正式性判定没有被放宽，只是把「哪些行是按 0 糊过去的」显式说了出来。
   */
  calc_state?: 'complete' | 'draft_incomplete' | typeof ECON_CALC_BLOCKED;
  /** E2：被阻断的计价行清单（缺失字段 + 修复建议）。空数组 = 无阻断。 */
  blocked_lines?: EconCalcBlockedLine[];
}

export interface EconCalcSnapshotRef {
  id: number;
  sha256: string;
}

export interface EconCalcSnapshotRow {
  id: number;
  task_id: number;
  book_id: number | null;
  raw_cost: number;
  energy_cost: number;
  product_revenue: number;
  gross_margin: number;
  breakdown_json: string;
  sha256: string;
  created_at: string;
}

export type EconImpactRiskLevel = 'low' | 'mid' | 'high';

export interface MarginalImpactField {
  fieldCode: string;
  fieldName: string | null;
  currentValue: number | null;
  suggestedValue: number | null;
  /** O3#6：建议目标值的不确定区间下/上界（来自建议 suggested_range 或 evidence ci，用于蒙特卡洛传播）。 */
  suggestedLow?: number | null;
  suggestedHigh?: number | null;
  delta: number | null;
  coefficient: number | null;
  currency: string;
  impact: number | null;
  basis: string[];
}

/**
 * O3#6：利润不确定性分布（把建议目标值的 CI 蒙特卡洛传播过经济边际公式，
 * 输出 P10–P90 利润区间而非单点毛利）。接 ML 认知/偶然分解——区间来自 ML 预测的
 * 目标带（evidence ci），无带时回退建议 suggested_range；均无则分布退化为单点。
 */
export interface MarginalImpactDistribution {
  recommendationId: number;
  taskId: number;
  currency: string;
  point_delta_profit: number | null;   // 单点（midpoint）估计，= marginalImpact.deltaProfit
  p10: number | null;
  p50: number | null;
  p90: number | null;
  mean: number | null;
  std: number | null;
  samples_used: number;                 // 实际蒙特卡洛采样数（0 = 无区间，分布退化）
  has_uncertainty: boolean;             // 是否有字段带不确定区间
  basis: string[];
}

export interface MarginalImpactResult {
  recommendationId: number;
  taskId: number;
  deltaProfit: number | null;
  deltaCost: number | null;
  riskLevel: EconImpactRiskLevel;
  /** GX-8：可量化字段数/调整字段总数（<1 表示收益仅覆盖部分字段，排序时须警惕低估）。 */
  coverage: number | null;
  /** GX-8：参与合并的字段经济系数币种是否一致；不一致时 deltaProfit 拒算为 null。 */
  currencyConsistent: boolean;
  basis: string[];
  fieldImpacts: MarginalImpactField[];
}

export interface GoldenBatchEconRow extends GoldenBatch {
  /** 仅 complete 可参与经济比较或作为经济型 SOP 的来源。 */
  calc_status: EconCalcResult['status'];
  formal_eligible: boolean;
  book_id: number | null;
  currency: string;
  raw_cost: number | null;
  energy_cost: number | null;
  product_revenue: number | null;
  gross_margin: number | null;
  output_qty: number | null;
  unit_raw_cost: number | null;
  unit_energy_cost: number | null;
  gross_margin_per_output: number | null;
  economic_score: number | null;
  warnings: string[];
  /** V5.9-U5：结构化提示（渲染层翻译用），与 warnings 一一对应。 */
  warning_items?: ServiceMessageItem[];
}

export interface PriceRow { item_code: string; unit_price: number; unit: string | null; effective_at?: string }
interface LinkRow {
  field_code: string; item_code: string; link_role: string;
  item_type: string; name: string; default_unit: string | null; required_for_formal_calc?: number;
  measurement_role?: string; pricing_eligibility?: string; formula_id?: string | null;
}
interface TaskValueRow { field_code: string; v: number | null }

function econMetricType(fieldCode: string, unit: string): string {
  const code = String(fieldCode || '').toLowerCase();
  const u = normUnit(unit || '');
  if (u === 'c' || u === 'f' || /temp|temperature/.test(code)) return '温度指标';
  if (/g\/cm3|kg\/m3/.test(u) || /density/.test(code)) return '物性指标';
  if (/mj\//.test(u) || /heat_value|calorific/.test(code)) return '热值指标';
  if (/%|ppm/.test(u) || /quality|yield|ash|sulfur/.test(code)) return '质量指标';
  return '数量字段';
}
interface CoeffRow { value: number; currency: string | null }
interface MarginalTarget {
  fieldCode: string;
  currentValue: number | null;
  suggestedValue: number | null;
  suggestedLow?: number | null;   // O3#6：建议目标值不确定区间下界
  suggestedHigh?: number | null;  // O3#6：建议目标值不确定区间上界
}

/** 单位归一（与 llm-tool-registry.normUnit 同口径）：小写、去空白、℃→c、去 °、²³→23 */
function normUnit(u: string): string {
  return u.trim().toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '').replace(/²/g, '2').replace(/³/g, '3');
}

export class EconomicCalcService {

  /**
   * S11: economic calculations consume the price version effective at the task's
   * production-batch time, never the calculation execution time.
   */
  getTaskEffectiveAt(taskId: number): string {
    const row = getDatabase().prepare(`
      SELECT COALESCE(p.start_time, t.created_at) AS effective_at
        FROM analysis_tasks t
        LEFT JOIN production_batches p ON p.id = t.production_batch_id
       WHERE t.id = ?
    `).get(taskId) as { effective_at: string | null } | undefined;
    return row?.effective_at || new Date().toISOString();
  }

  /** S11: return the last effective price for every item at a task timestamp. */
  getEffectivePriceRowsForTask(taskId: number, bookId: number): PriceRow[] {
    const db = getDatabase();
    const effectiveAt = this.getTaskEffectiveAt(taskId);
    return db.prepare(`
      SELECT p.item_code, p.unit_price, p.unit, p.effective_at
        FROM econ_prices p
       WHERE p.book_id = ?
         AND datetime(p.effective_at) <= datetime(?)
         AND datetime(p.effective_at) = (
           SELECT MAX(datetime(p2.effective_at))
             FROM econ_prices p2
            WHERE p2.book_id = p.book_id
              AND p2.item_code = p.item_code
              AND datetime(p2.effective_at) <= datetime(?)
         )
       ORDER BY p.item_code
    `).all(bookId, effectiveAt, effectiveAt) as PriceRow[];
  }

  /**
   * 核算某任务在某账套下的成本/收入/毛利。bookId 省略 = 当前激活账套。
   * 缺账套/缺价/缺换算均降级（warnings + 该行按 0），绝不抛错中断。
   */
  calcForTask(taskId: number, bookId?: number): EconCalcResult {
    const db = getDatabase();
    const warnings: string[] = [];
    // V5.9-U5：warn() 双写——中文串进 warnings（逐字不变），结构化项进 warningItems（渲染层翻译用）
    const warningItems: ServiceMessageItem[] = [];
    const warn = createWarnCollector(warnings, warningItems);
    const missingInputs: EconCalcResult['missing_inputs'] = [];

    // 1. 账套
    let book: { id: number; currency: string } | undefined;
    if (bookId !== undefined && bookId !== null) {
      book = db.prepare('SELECT id, currency FROM econ_price_books WHERE id = ?').get(bookId) as typeof book;
      if (!book) { warn('价格账套 #{id} 不存在，价格按 0 计', { id: bookId }); missingInputs.push({ code: 'price_book', reason: '指定价格账套不存在', reason_tpl: '指定价格账套不存在' }); }
    } else {
      book = db.prepare('SELECT id, currency FROM econ_price_books WHERE is_active = 1 LIMIT 1').get() as typeof book;
      if (!book) { warn('未激活价格账套，全部价格按 0 计'); missingInputs.push({ code: 'price_book', reason: '未激活价格账套', reason_tpl: '未激活价格账套' }); }
    }

    // 2. 价格映射（C 级，仅本地）
    const prices = new Map<string, PriceRow>();
    if (book) {
      const rows = this.getEffectivePriceRowsForTask(taskId, book.id);
      for (const r of rows) prices.set(r.item_code, r);
    }

    // 3. 任务字段值（三表三正确列 UNION，勿改列名）
    const valueRows = db.prepare(`
      SELECT field_code, actual_value        AS v FROM task_process_metric_values      WHERE task_id = ? AND actual_value        IS NOT NULL
      UNION ALL
      SELECT field_code, value_number        AS v FROM task_raw_material_metric_values WHERE task_id = ? AND value_number        IS NOT NULL
      UNION ALL
      SELECT field_code, actual_value_number AS v FROM task_product_result_values      WHERE task_id = ? AND actual_value_number IS NOT NULL
    `).all(taskId, taskId, taskId) as Array<{ field_code: string; v: number }>;
    const values = new Map<string, number>();
    for (const r of valueRows) values.set(r.field_code, r.v); // 重复字段取后值（与黄金批次同语义）

    // 4. 遍历字段绑定
    const links = db.prepare(`
      SELECT l.field_code, l.item_code, l.link_role, l.required_for_formal_calc, l.measurement_role, l.pricing_eligibility, l.formula_id, i.item_type, i.name, i.default_unit
        FROM econ_field_links l
        JOIN econ_items i ON i.item_code = l.item_code
    `).all() as LinkRow[];

    const fieldUnitStmt = db.prepare('SELECT unit, field_name FROM field_dictionary WHERE field_code = ?');
    const nodeStmt = db.prepare(`
      SELECT n.node_code, n.parent_area_code
        FROM cp_graph_node_metrics m
        JOIN cp_graph_nodes n ON n.node_id = m.node_id AND n.is_active = 1
       WHERE m.field_code = ?
       LIMIT 1
    `);

    const result: EconCalcResult = {
      status: 'complete', missing_inputs: missingInputs,
      book_id: book ? book.id : null,
      currency: book ? book.currency : 'CNY',
      raw_cost: 0, energy_cost: 0, product_revenue: 0, gross_margin: 0,
      raw_lines: [], energy_lines: [], product_lines: [],
      warnings,
    };

    // E2：本次核算被阻断的计价行（缺什么 + 怎么修）。
    const blockedLines: EconCalcBlockedLine[] = [];

    for (const link of links) {
      const qtyRaw = values.get(link.field_code);
      if (qtyRaw === undefined || !isFinite(qtyRaw)) {
        if (Number(link.required_for_formal_calc) === 1) {
          const fieldUnitRow = fieldUnitStmt.get(link.field_code) as { unit: string | null; field_name: string | null } | undefined;
          const fieldLabel = (fieldUnitRow && fieldUnitRow.field_name) ? fieldUnitRow.field_name : link.field_code;
          warn('“{label}”是正式核算必填数量，但当前任务未录入有效数值；该项未计入正式成本/收入', { label: fieldLabel });
          missingInputs.push({ code: `input:${link.field_code}`, reason: '正式核算必填数量缺失', field_label: fieldLabel, field_unit: fieldUnitRow?.unit || '', suggested_action: '请在任务数据编辑器录入该数量，或将该绑定复核为非必填',
            reason_tpl: '正式核算必填数量缺失', action_tpl: '请在任务数据编辑器录入该数量，或将该绑定复核为非必填' });
          blockedLines.push(this.blockedLine(
            { reason_code: 'MISSING_QUANTITY', reason: '这是正式核算必填的数量，但当前任务没有录入有效数值', suggested_action: '请在任务数据编辑器录入该数量；若该项本就不参与正式核算，请把绑定改为非必填' },
            { field_code: link.field_code, field_label: fieldLabel, field_unit: fieldUnitRow?.unit || '',
              item_code: link.item_code, item_name: link.name, link_role: link.link_role,
              price_unit: link.default_unit || '', qty: null, unit_price: null },
          ));
        }
        continue;
      }

      // 新建/修改绑定必须经 econ:upsertFieldLink 写入口校验角色和资格；
      // 此处兼容历史工艺包的直写行，仍由下方数量语义和单位换算闸门防止误计价。
      const legacyBinding = link.pricing_eligibility !== 'direct' && link.pricing_eligibility !== 'approved_conversion';

      const price = prices.get(link.item_code);
      const fieldUnitRow = fieldUnitStmt.get(link.field_code) as { unit: string | null; field_name: string | null } | undefined;
      const fieldUnit = (fieldUnitRow && fieldUnitRow.unit) ? fieldUnitRow.unit : '';
      const fieldLabel = (fieldUnitRow && fieldUnitRow.field_name) ? fieldUnitRow.field_name : link.field_code;
      const metricType = econMetricType(link.field_code, fieldUnit);
      const priceUnit = (price && price.unit) ? price.unit : (link.default_unit || fieldUnit);

      const lineCtx = {
        field_code: link.field_code, field_label: fieldLabel, field_unit: fieldUnit,
        item_code: link.item_code, item_name: link.name, link_role: link.link_role,
        price_unit: priceUnit, qty: qtyRaw, unit_price: price ? price.unit_price : null,
      };
      let unitPrice = 0;
      let qty = qtyRaw;
      let formulaId: string | null = null;
      let formulaInputSha256: string | null = null;
      // E2：本行的量纲门结论（放行时携带数量/单价量纲，供金额结算走 E1 mul）
      let gateDims: { qtyDim: DimensionKey | null; priceDim: DimensionKey | null } = { qtyDim: null, priceDim: null };
      let lineBlocked: EconBlockedReasonCode | null = null;
      if (!price) {
        // E2：从「按 0 计」升级为显式阻断——数值仍为 0（契约冻结），但本行进 blocked_lines
        lineBlocked = book ? 'MISSING_PRICE' : 'MISSING_PRICE_BOOK';
        if (book) {
          warn('条目「{name}」({code}) 在当前账套无价格，按 0 计', { name: link.name, code: link.item_code });
          missingInputs.push({ code: `price:${link.item_code}`, reason: `条目 ${link.name} 缺少价格`, reason_tpl: '条目 {name} 缺少价格', reason_params: { name: link.name } });
          blockedLines.push(this.blockedLine(
            { reason_code: 'MISSING_PRICE', reason: `条目「${link.name}」在当前价格账套里没有单价，这一项的金额无法计算`, suggested_action: '请在经济中心为该条目补一条价格（或切换到已配价的账套）' },
            lineCtx));
        } else {
          blockedLines.push(this.blockedLine(
            { reason_code: 'MISSING_PRICE_BOOK', reason: '没有可用的价格账套，所有条目都取不到单价', suggested_action: '请在经济中心新建或激活一个价格账套' },
            lineCtx));
        }
      } else {
        unitPrice = price.unit_price;
        // 单位对齐：字段单位 ≠ 价格单位时经 unit_conversions 折到价格单位（base 域中转）
        if (metricType !== '数量字段') {
          warn('“{label}”属于{metric}，不能直接作为{priceUnit}数量；该项未计入正式成本/收入', { label: fieldLabel, metric: metricType, priceUnit: priceUnit || '计价' });
          missingInputs.push({ code: `unit:${link.field_code}`, reason: `${metricType}不能直接计价`, field_label: fieldLabel, metric_type: metricType, field_unit: fieldUnit, price_unit: priceUnit, suggested_action: '请补充对应数量字段，或配置经审核的换算公式',
            reason_tpl: '{metric}不能直接计价', reason_params: { metric: metricType }, action_tpl: '请补充对应数量字段，或配置经审核的换算公式' });
          blockedLines.push(this.blockedLine(
            { reason_code: 'NON_QUANTITY_FIELD', reason: `“${fieldLabel}”是${metricType}，不是可以直接乘单价的数量`, suggested_action: '请改用对应的数量字段（如产量/耗量）计价，或先配置经审核的换算公式把它折成数量' },
            lineCtx));
          lineBlocked = 'NON_QUANTITY_FIELD';
          unitPrice = 0;
        } else {
          // ── E2 量纲门（在单位换算之前）：数量 × 单价 必须恰为货币量纲 ──
          const gate = this.dimensionGate(link.field_code, fieldUnit, priceUnit);
          if (!gate.ok) {
            warn('“{label}”的数量单位 {from} 与计价单位 {to} 量纲不成立，该项金额无法计算（不再按 0 计）', { label: fieldLabel, from: fieldUnit || '（空）', to: priceUnit || '（空）' });
            missingInputs.push({ code: `dimension:${link.field_code}`, reason: gate.reason, field_label: fieldLabel, metric_type: metricType, field_unit: fieldUnit, price_unit: priceUnit, suggested_action: gate.suggested_action,
              reason_tpl: gate.reason, action_tpl: gate.suggested_action });
            blockedLines.push(this.blockedLine(
              { reason_code: gate.reason_code, reason: gate.reason, suggested_action: gate.suggested_action,
                qty_dim: gate.qty_dim, price_dim: gate.price_dim, product_dim: gate.product_dim },
              lineCtx));
            lineBlocked = gate.reason_code;
            unitPrice = 0;
          } else {
            gateDims = { qtyDim: gate.qtyDim, priceDim: gate.priceDim };
            if (link.pricing_eligibility === 'approved_conversion') {
              if (!link.formula_id) {
                lineBlocked = 'CONVERSION_NOT_APPROVED';
                missingInputs.push({ code: `formula:${link.field_code}`, reason: '已审核换算绑定缺少 Approved 公式', field_label: fieldLabel });
                blockedLines.push(this.blockedLine(
                  { reason_code: 'CONVERSION_NOT_APPROVED', reason: `“${fieldLabel}”未绑定 Approved 转换公式`, suggested_action: '请先注册并由另一名管理员审批转换公式，再绑定到该经济字段' },
                  lineCtx));
              } else {
                try {
                  const evaluated = economicTraceabilityService.evaluateFormula(link.formula_id, { [link.field_code]: qtyRaw });
                  if (normUnit(evaluated.output_unit) !== normUnit(priceUnit)) throw new Error(`公式输出单位 ${evaluated.output_unit} 与计价单位 ${priceUnit} 不一致`);
                  qty = evaluated.value;
                  formulaId = evaluated.formula_id;
                  formulaInputSha256 = evaluated.input_sha256;
                } catch (e) {
                  lineBlocked = 'CONVERSION_NOT_APPROVED';
                  missingInputs.push({ code: `formula:${link.field_code}`, reason: (e as Error).message, field_label: fieldLabel });
                  blockedLines.push(this.blockedLine(
                    { reason_code: 'CONVERSION_NOT_APPROVED', reason: (e as Error).message, suggested_action: '请修复公式状态、输入模式或输出单位后重新核算' },
                    lineCtx));
                }
              }
            } else if (fieldUnit && priceUnit && normUnit(fieldUnit) !== normUnit(priceUnit)) {
              const converted = this.convert(qtyRaw, fieldUnit, priceUnit);
              if (converted === null || (!legacyBinding && link.pricing_eligibility !== 'approved_conversion')) {
                warn('“{label}”的数量单位 {from} 无法换算为计价单位 {to}；该项未计入正式成本/收入', { label: fieldLabel, from: fieldUnit, to: priceUnit });
                const _noApproval = !legacyBinding && link.pricing_eligibility !== 'approved_conversion';
                missingInputs.push({ code: `unit:${link.field_code}`, reason: _noApproval ? '跨单位计价缺少已审核换算资格' : '数量单位缺少有效换算关系', field_label: fieldLabel, metric_type: metricType, field_unit: fieldUnit, price_unit: priceUnit, suggested_action: '请补充同量纲单位换算规则，并在绑定中标记为已审核换算',
                  reason_tpl: _noApproval ? '跨单位计价缺少已审核换算资格' : '数量单位缺少有效换算关系', action_tpl: '请补充同量纲单位换算规则，并在绑定中标记为已审核换算' });
                blockedLines.push(this.blockedLine(
                  _noApproval
                    ? { reason_code: 'CONVERSION_NOT_APPROVED', reason: `“${fieldLabel}”要从 ${fieldUnit} 折算到计价单位 ${priceUnit} 才能计价，但该绑定没有「已审核换算」资格`, suggested_action: '请在工艺组态中心复核该绑定确为计价数量，并标记为「已审核换算」' }
                    : { reason_code: 'NO_UNIT_CONVERSION', reason: `“${fieldLabel}”的数量单位 ${fieldUnit} 没有到计价单位 ${priceUnit} 的换算关系`, suggested_action: '请在单位换算表补齐同量纲换算规则，或改用与计价单位一致的数量字段' },
                  lineCtx));
                lineBlocked = _noApproval ? 'CONVERSION_NOT_APPROVED' : 'NO_UNIT_CONVERSION';
                unitPrice = 0;
              } else {
                qty = converted;
                // GX-12：历史绑定（pricing_eligibility 非 direct/approved_conversion）绕过「已审核换算」
                //   资格门自动跨单位计价——换算本身同族线性风险低，但绑定语义（该字段是否确为计价数量）
                //   未经复核。此前静默通过，现每次实际折算时 loud 点名，令绕过可感知（详见 listLegacyFieldLinks）。
                if (legacyBinding) {
                  warn('“{label}”经历史绑定自动跨单位折算计价（{from}→{to}），该绑定未标记「已审核换算」资格，请在工艺组态中心复核其确为计价数量', { label: fieldLabel, from: fieldUnit, to: priceUnit });
                }
              }
            }
          }
        }
      }

      // 金额结算：量纲门放行时走 E1 mul（量纲与数值同源）；被阻断行金额恒为 0 且带 blocked 标记
      const cost = lineBlocked
        ? 0
        : this.settleCost(qty, unitPrice, normUnit(priceUnit || fieldUnit), gateDims.qtyDim, gateDims.priceDim, result.currency);
      const base: CostLine = {
        item_code: link.item_code, name: link.name, field_code: link.field_code,
        qty, unit: priceUnit || fieldUnit, unit_price: unitPrice, cost,
        formula_id: formulaId,
        formula_input_sha256: formulaInputSha256,
        ...(lineBlocked ? { blocked: true as const, blocked_reason_code: lineBlocked } : {}),
      };

      if (link.link_role === 'output') {
        result.product_lines.push(base);
        result.product_revenue += cost;
      } else if (link.item_type === 'energy') {
        const nodeRow = nodeStmt.get(link.field_code) as { node_code: string | null; parent_area_code: string | null } | undefined;
        result.energy_lines.push({
          ...base,
          node_code: nodeRow ? (nodeRow.node_code || null) : null,
          area_code: nodeRow ? (nodeRow.parent_area_code || null) : null,
        });
        result.energy_cost += cost;
      } else {
        result.raw_lines.push(base);
        result.raw_cost += cost;
      }
    }

    result.raw_cost = Math.round(result.raw_cost * 100) / 100;
    result.energy_cost = Math.round(result.energy_cost * 100) / 100;
    result.product_revenue = Math.round(result.product_revenue * 100) / 100;
    result.gross_margin = Math.round((result.product_revenue - result.raw_cost - result.energy_cost) * 100) / 100;
    result.status = missingInputs.length > 0 || !book?.currency ? 'draft_incomplete' : 'complete';
    if (!book?.currency) missingInputs.push({ code: 'currency', reason: '账套货币缺失', reason_tpl: '账套货币缺失' });
    result.warning_items = warningItems;
    // E2：把阻断清单下沉为显式状态（只可能把 draft_incomplete 进一步标成 ECON_CALC_BLOCKED）
    this.applyBlockedState(result, blockedLines);
    return result;
  }

  /**
   * Recalculate economics for a task using in-memory field overrides.
   * This is used by A4 What-if and never writes task values back to SQLite.
   */
  calcWithOverrides(taskId: number, overrides: Record<string, number>, bookId?: number): EconCalcResult {
    const db = getDatabase();
    const base = this.calcForTask(taskId, bookId);
    const result: EconCalcResult = {
      ...base,
      raw_lines: base.raw_lines.map((x) => ({ ...x })),
      energy_lines: base.energy_lines.map((x) => ({ ...x })),
      product_lines: base.product_lines.map((x) => ({ ...x })),
      warnings: [...base.warnings],
      // V5.9-U5：结构化提示同样要深拷贝，否则 What-if 的追加会污染 base（同一数组引用）
      warning_items: [...(base.warning_items || [])],
      // E2：基线阻断行同样要深拷贝（覆盖过程会追加，不得污染 base）
      blocked_lines: [...(base.blocked_lines || [])],
      applied_overrides: [],
    };
    const warn = createWarnCollector(result.warnings, result.warning_items!);
    const blockedLines = result.blocked_lines!;

    let book: { id: number; currency: string } | undefined;
    if (bookId !== undefined && bookId !== null) {
      book = db.prepare('SELECT id, currency FROM econ_price_books WHERE id = ?').get(bookId) as typeof book;
    } else if (base.book_id !== null) {
      book = db.prepare('SELECT id, currency FROM econ_price_books WHERE id = ?').get(base.book_id) as typeof book;
    }

    const linkStmt = db.prepare(`
      SELECT l.field_code, l.item_code, l.link_role, i.item_type, i.name, i.default_unit
        FROM econ_field_links l
        JOIN econ_items i ON i.item_code = l.item_code
       WHERE l.field_code = ?
       LIMIT 1
    `);
    const prices = book
      ? new Map(this.getEffectivePriceRowsForTask(taskId, book.id).map((row) => [row.item_code, row] as const))
      : new Map<string, PriceRow>();
    const fieldUnitStmt = db.prepare('SELECT unit, field_name FROM field_dictionary WHERE field_code = ?');
    const nodeStmt = db.prepare(`
      SELECT n.node_code, n.parent_area_code
        FROM cp_graph_node_metrics m
        JOIN cp_graph_nodes n ON n.node_id = m.node_id AND n.is_active = 1
       WHERE m.field_code = ?
       LIMIT 1
    `);

    const unlinkedFields: string[] = [];
    const baseValueStmt = db.prepare(`SELECT v FROM (
      SELECT actual_value AS v FROM task_process_metric_values WHERE task_id=? AND field_code=?
      UNION ALL SELECT value_number AS v FROM task_raw_material_metric_values WHERE task_id=? AND field_code=?
      UNION ALL SELECT actual_value_number AS v FROM task_product_result_values WHERE task_id=? AND field_code=?
    ) WHERE v IS NOT NULL LIMIT 1`);
    for (const [fieldCode, rawValue] of Object.entries(overrides || {})) {
      const qtyRaw = parseFloat(String(rawValue));
      if (!fieldCode || !isFinite(qtyRaw)) continue;
      const link = linkStmt.get(fieldCode) as LinkRow | undefined;
      if (!link) {
        unlinkedFields.push(fieldCode);
        continue;
      }
      const baseValueRow = baseValueStmt.get(taskId, fieldCode, taskId, fieldCode, taskId, fieldCode) as { v: number } | undefined;

      const price = prices.get(link.item_code);
      const fieldUnitRow = fieldUnitStmt.get(link.field_code) as { unit: string | null; field_name: string | null } | undefined;
      const fieldUnit = (fieldUnitRow && fieldUnitRow.unit) ? fieldUnitRow.unit : '';
      const fieldName = (fieldUnitRow && fieldUnitRow.field_name) ? fieldUnitRow.field_name : link.field_code;
      const priceUnit = (price && price.unit) ? price.unit : (link.default_unit || fieldUnit);

      let unitPrice = 0;
      let qty = qtyRaw;
      let gateDims: { qtyDim: DimensionKey | null; priceDim: DimensionKey | null } = { qtyDim: null, priceDim: null };
      let lineBlocked: EconBlockedReasonCode | null = null;
      const metricType = econMetricType(link.field_code, fieldUnit);
      const lineCtx = {
        field_code: link.field_code, field_label: fieldName, field_unit: fieldUnit,
        item_code: link.item_code, item_name: link.name, link_role: link.link_role,
        price_unit: priceUnit, qty: qtyRaw, unit_price: price ? price.unit_price : null,
      };
      // E2：同一 field 反复 What-if 时先摘掉该字段的旧阻断行，避免同因重复堆积
      for (let i = blockedLines.length - 1; i >= 0; i--) {
        if (blockedLines[i].field_code === link.field_code) blockedLines.splice(i, 1);
      }
      if (metricType !== '数量字段') {
        warn('“{label}”是{metric}，不能直接按数量乘单价；本次 What-if 不计入经济结果。', { label: fieldName, metric: metricType });
        result.missing_inputs.push({ code: `unit:${link.field_code}`, reason: `${metricType}不能直接计价`, field_label: fieldName, metric_type: metricType, field_unit: fieldUnit, price_unit: priceUnit, suggested_action: '请补充对应数量字段，或配置经审核的换算公式',
          reason_tpl: '{metric}不能直接计价', reason_params: { metric: metricType }, action_tpl: '请补充对应数量字段，或配置经审核的换算公式' });
        blockedLines.push(this.blockedLine(
          { reason_code: 'NON_QUANTITY_FIELD', reason: `“${fieldName}”是${metricType}，不是可以直接乘单价的数量`, suggested_action: '请改用对应的数量字段（如产量/耗量）计价，或先配置经审核的换算公式把它折成数量' },
          lineCtx));
        lineBlocked = 'NON_QUANTITY_FIELD';
      } else if (!price) {
        lineBlocked = book ? 'MISSING_PRICE' : 'MISSING_PRICE_BOOK';
        if (book) {
          warn('条目「{name}」({code}) 在当前账套无价格，按 0 计', { name: link.name, code: link.item_code });
          blockedLines.push(this.blockedLine(
            { reason_code: 'MISSING_PRICE', reason: `条目「${link.name}」在当前价格账套里没有单价，这一项的金额无法计算`, suggested_action: '请在经济中心为该条目补一条价格（或切换到已配价的账套）' },
            lineCtx));
        } else {
          blockedLines.push(this.blockedLine(
            { reason_code: 'MISSING_PRICE_BOOK', reason: '没有可用的价格账套，所有条目都取不到单价', suggested_action: '请在经济中心新建或激活一个价格账套' },
            lineCtx));
        }
      } else {
        unitPrice = price.unit_price;
        // ── E2 量纲门（与 calcForTask 同一实现，What-if 不得比正式路径宽松）──
        const gate = this.dimensionGate(link.field_code, fieldUnit, priceUnit);
        if (!gate.ok) {
          warn('“{label}”的数量单位 {from} 与计价单位 {to} 量纲不成立，本次 What-if 不计入经济结果（不再按 0 计）。', { label: fieldName, from: fieldUnit || '（空）', to: priceUnit || '（空）' });
          result.missing_inputs.push({ code: `dimension:${link.field_code}`, reason: gate.reason, field_label: fieldName, metric_type: metricType, field_unit: fieldUnit, price_unit: priceUnit, suggested_action: gate.suggested_action,
            reason_tpl: gate.reason, action_tpl: gate.suggested_action });
          blockedLines.push(this.blockedLine(
            { reason_code: gate.reason_code, reason: gate.reason, suggested_action: gate.suggested_action,
              qty_dim: gate.qty_dim, price_dim: gate.price_dim, product_dim: gate.product_dim },
            lineCtx));
          lineBlocked = gate.reason_code;
          unitPrice = 0;
        } else {
          gateDims = { qtyDim: gate.qtyDim, priceDim: gate.priceDim };
          if (fieldUnit && priceUnit && normUnit(fieldUnit) !== normUnit(priceUnit)) {
            const converted = this.convert(qtyRaw, fieldUnit, priceUnit);
            if (converted === null) {
              warn('“{label}”的单位“{from}”不能换算为计价单位“{to}”，本次 What-if 不计入经济结果。', { label: fieldName, from: fieldUnit, to: priceUnit });
              result.missing_inputs.push({ code: `unit:${link.field_code}`, reason: '数量单位缺少有效换算关系', field_label: fieldName, metric_type: metricType, field_unit: fieldUnit, price_unit: priceUnit, suggested_action: '请补充同量纲单位换算规则或选择正确的计价数量字段',
                reason_tpl: '数量单位缺少有效换算关系', action_tpl: '请补充同量纲单位换算规则或选择正确的计价数量字段' });
              blockedLines.push(this.blockedLine(
                { reason_code: 'NO_UNIT_CONVERSION', reason: `“${fieldName}”的数量单位 ${fieldUnit} 没有到计价单位 ${priceUnit} 的换算关系`, suggested_action: '请在单位换算表补齐同量纲换算规则，或改用与计价单位一致的数量字段' },
                lineCtx));
              lineBlocked = 'NO_UNIT_CONVERSION';
              unitPrice = 0;
            } else {
              qty = converted;
            }
          }
        }
      }

      const cost = lineBlocked
        ? 0
        : this.settleCost(qty, unitPrice, normUnit(priceUnit || fieldUnit), gateDims.qtyDim, gateDims.priceDim, result.currency);
      const line: CostLine = {
        item_code: link.item_code,
        name: link.name,
        field_code: link.field_code,
        qty,
        unit: priceUnit || fieldUnit,
        unit_price: unitPrice,
        cost,
        ...(lineBlocked ? { blocked: true as const, blocked_reason_code: lineBlocked } : {}),
      };
      result.applied_overrides!.push({
        field_code: fieldCode,
        base_value: baseValueRow && Number.isFinite(baseValueRow.v) ? Number(baseValueRow.v) : null,
        override_value: qtyRaw,
        changed: !baseValueRow || Number(baseValueRow.v) !== qtyRaw,
      });

      if (link.link_role === 'output') {
        const idx = result.product_lines.findIndex((x) => x.field_code === fieldCode);
        const oldCost = idx >= 0 ? result.product_lines[idx].cost : 0;
        if (idx >= 0) result.product_lines.splice(idx, 1);
        result.product_lines.push(line);
        result.product_revenue = this.roundMoney(result.product_revenue - oldCost + cost);
      } else if (link.item_type === 'energy') {
        const idx = result.energy_lines.findIndex((x) => x.field_code === fieldCode);
        const oldCost = idx >= 0 ? result.energy_lines[idx].cost : 0;
        if (idx >= 0) result.energy_lines.splice(idx, 1);
        const nodeRow = nodeStmt.get(link.field_code) as { node_code: string | null; parent_area_code: string | null } | undefined;
        result.energy_lines.push({
          ...line,
          node_code: nodeRow ? (nodeRow.node_code || null) : null,
          area_code: nodeRow ? (nodeRow.parent_area_code || null) : null,
        });
        result.energy_cost = this.roundMoney(result.energy_cost - oldCost + cost);
      } else {
        const idx = result.raw_lines.findIndex((x) => x.field_code === fieldCode);
        const oldCost = idx >= 0 ? result.raw_lines[idx].cost : 0;
        if (idx >= 0) result.raw_lines.splice(idx, 1);
        result.raw_lines.push(line);
        result.raw_cost = this.roundMoney(result.raw_cost - oldCost + cost);
      }
    }

    result.gross_margin = this.roundMoney(result.product_revenue - result.raw_cost - result.energy_cost);

    // GX-3 修复：覆盖过程新引入的计价缺口（非数量字段/单位无法换算/账套缺价）此前只 push 进
    //   missing_inputs，却不下沉到 status，导致 What-if 签封门、放大经济评估、系数派生拿到基线的
    //   旧 complete 标志（草稿穿透）。此处与 calcForTask 同式按 missing_inputs 重算正式性。
    result.status = result.missing_inputs.length > 0 ? 'draft_incomplete' : 'complete';
    // E2：What-if 同样落显式阻断态（只可能收紧 draft_incomplete，不可能把 complete 放宽）
    this.applyBlockedState(result, blockedLines);

    if (unlinkedFields.length > 0) {
      const shown = unlinkedFields.slice(0, 10);
      const rest = unlinkedFields.length - shown.length;
      const suffix = rest > 0 ? ` 等 ${rest} 项` : '';
      warn('以下覆盖字段未配置经济条目绑定（econ_field_links），未参与经济核算：{fields}{suffix}', { fields: shown.join(', '), suffix });
    }

    return result;
  }

  /**
   * GX-12：列出所有「历史绑定」经济字段绑定行——pricing_eligibility 非 direct/approved_conversion
   * （多为旧工艺包直写、默认 'blocked'）。这些行在跨单位计价时会绕过「已审核换算」资格门自动折算，
   * 供管理员在工艺组态中心批量复核其绑定语义是否成立。只读，不改任何数据。
   */
  listLegacyFieldLinks(): Array<{ field_code: string; field_name: string | null; item_code: string; item_name: string; link_role: string; pricing_eligibility: string; field_unit: string | null; price_unit: string | null }> {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT l.field_code, l.item_code, l.link_role,
             COALESCE(l.pricing_eligibility, 'blocked') AS pricing_eligibility,
             i.name AS item_name, i.default_unit,
             fd.field_name, fd.unit AS field_unit
        FROM econ_field_links l
        JOIN econ_items i ON i.item_code = l.item_code
        LEFT JOIN field_dictionary fd ON fd.field_code = l.field_code
       WHERE COALESCE(l.pricing_eligibility, 'blocked') NOT IN ('direct', 'approved_conversion')
       ORDER BY l.field_code
    `).all() as Array<{ field_code: string; item_code: string; link_role: string; pricing_eligibility: string; item_name: string; default_unit: string | null; field_name: string | null; field_unit: string | null }>;
    return rows.map((r) => ({
      field_code: r.field_code,
      field_name: r.field_name,
      item_code: r.item_code,
      item_name: r.item_name,
      link_role: r.link_role,
      pricing_eligibility: r.pricing_eligibility,
      field_unit: r.field_unit,
      price_unit: r.default_unit,
    }));
  }

  readTaskNumericValues(taskId: number): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [fieldCode, value] of this.readTaskValues(taskId).entries()) {
      out[fieldCode] = value;
    }
    return out;
  }

  /**
   * A1：锁定一次本地经济核算结果，写入防篡改快照。
   * sha256 覆盖 breakdown_json；价格/成本/利润仍只在本地库中保存，不进入外发链路。
   */
  snapshot(taskId: number, bookId?: number): EconCalcSnapshotRef {
    const db = getDatabase();
    const calc = this.calcForTask(taskId, bookId);
    if (calc.status !== 'complete') throw new Error(`经济输入不完整，不能生成正式毛利快照：${calc.missing_inputs.map(x => x.code).join(', ')}`);
    const breakdownJson = JSON.stringify(calc);
    // 摘要对准**落库的那串字节**（breakdown_json 存的就是 breakdownJson），故以该字符串
    // 为语义载荷；域分隔与版本标记由 semanticHashRef 负责，不再自拼 createHash。
    const sha256 = semanticHashRef('econ.calc-snapshot', breakdownJson);
    const r = db.prepare(`
      INSERT INTO econ_calc_snapshots
        (task_id, book_id, raw_cost, energy_cost, product_revenue, gross_margin, breakdown_json, sha256)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      taskId,
      calc.book_id,
      calc.raw_cost,
      calc.energy_cost,
      calc.product_revenue,
      calc.gross_margin,
      breakdownJson,
      sha256,
    );
    return { id: Number(r.lastInsertRowid), sha256 };
  }

  /** A1：按任务回看最近的经济核算快照。 */
  listSnapshots(taskId: number, limit = 20): EconCalcSnapshotRow[] {
    const db = getDatabase();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    return db.prepare(`
      SELECT id, task_id, book_id, raw_cost, energy_cost, product_revenue, gross_margin,
             breakdown_json, sha256, created_at
        FROM econ_calc_snapshots
       WHERE task_id = ?
    ORDER BY created_at DESC, id DESC
       LIMIT ?
    `).all(taskId, safeLimit) as EconCalcSnapshotRow[];
  }

  marginalImpact(recommendationId: number): MarginalImpactResult {
    const db = getDatabase();
    const rid = parseInt(String(recommendationId), 10);
    if (!isFinite(rid)) throw new Error('recommendationId 不合法');

    const rec = db.prepare('SELECT * FROM recommendations WHERE id = ?').get(rid) as any;
    if (!rec) throw new Error(`建议 ${rid} 不存在`);

    const basis: string[] = [];
    const targets = this.extractMarginalTargets(rec);
    if (targets.length === 0) basis.push('未找到结构化调整字段');

    const taskId = parseInt(String(rec.task_id), 10);
    const taskValues = this.readTaskValues(taskId);
    const fieldNameStmt = db.prepare('SELECT field_name FROM field_dictionary WHERE field_code = ?');
    const coeffStmt = db.prepare('SELECT value, currency FROM field_economics WHERE field_code = ?');
    const fieldImpacts: MarginalImpactField[] = [];

    for (const target of targets) {
      const fieldBasis: string[] = [];
      const currentValue = target.currentValue !== null ? target.currentValue : (taskValues.get(target.fieldCode) ?? null);
      const suggestedValue = target.suggestedValue;
      const coeff = coeffStmt.get(target.fieldCode) as CoeffRow | undefined;
      const fieldRow = fieldNameStmt.get(target.fieldCode) as { field_name: string | null } | undefined;

      let delta: number | null = null;
      let impact: number | null = null;
      if (currentValue === null) fieldBasis.push(`字段 ${target.fieldCode} 缺少当前任务值`);
      if (suggestedValue === null) fieldBasis.push(`字段 ${target.fieldCode} 缺少建议目标值`);
      if (!coeff) fieldBasis.push(`字段 ${target.fieldCode} 未配置经济系数`);

      if (currentValue !== null && suggestedValue !== null && coeff) {
        delta = this.roundMoney(suggestedValue - currentValue);
        impact = this.roundMoney(delta * coeff.value);
        fieldBasis.push(`字段 ${target.fieldCode}: Δ=${delta} × 系数=${coeff.value}`);
      }

      fieldImpacts.push({
        fieldCode: target.fieldCode,
        fieldName: fieldRow ? (fieldRow.field_name || null) : null,
        currentValue,
        suggestedValue,
        suggestedLow: target.suggestedLow ?? null,
        suggestedHigh: target.suggestedHigh ?? null,
        delta,
        coefficient: coeff ? coeff.value : null,
        currency: coeff ? (coeff.currency || 'CNY') : 'CNY',
        impact,
        basis: fieldBasis,
      });
      basis.push(...fieldBasis);
    }

    const measurable = fieldImpacts.filter(f => f.impact !== null);
    // GX-8：覆盖率 = 可量化字段/调整字段总数；<1 说明收益只覆盖部分字段，收益条用于排序时须提示低估。
    const coverage = fieldImpacts.length > 0
      ? Math.round(measurable.length / fieldImpacts.length * 100) / 100
      : null;
    // GX-8：币种一致性——逐字段 field_economics.currency 可不同，混币直接相加无意义，拒算并提示。
    const currencySet = new Set(measurable.map(f => f.currency || 'CNY'));
    const currencyConsistent = currencySet.size <= 1;
    let deltaProfit: number | null = null;
    let deltaCost: number | null = null;
    if (measurable.length > 0 && currencyConsistent) {
      deltaProfit = this.roundMoney(measurable.reduce((sum, f) => sum + (f.impact || 0), 0));
      deltaCost = this.roundMoney(-deltaProfit);
    } else if (measurable.length > 0 && !currencyConsistent) {
      basis.push(`调整字段经济系数币种不一致（${Array.from(currencySet).join('/')}），拒绝合并为单一收益，请先统一币种`);
    }
    if (coverage !== null && coverage < 1) {
      basis.push(`仅 ${measurable.length}/${fieldImpacts.length} 个调整字段已量化，预计收益为部分口径（可能低估）`);
    }

    return {
      recommendationId: rid,
      taskId,
      deltaProfit,
      deltaCost,
      riskLevel: this.estimateImpactRisk(rec, basis),
      coverage,
      currencyConsistent,
      basis,
      fieldImpacts,
    };
  }

  /**
   * O3#6：利润不确定性蒙特卡洛传播。复用 marginalImpact 的字段级 delta×系数模型，
   * 但把每个字段的建议目标值在其不确定区间 [suggestedLow, suggestedHigh] 内均匀采样，
   * 逐样本重算 Σ(sample−current)×系数 得利润样本，输出 P10/P50/P90/均值/标准差。
   * 无任一字段带区间 → 分布退化为单点（p10=p50=p90=point）。采样数限流 [200, 20000]。
   * @param opts.samples 采样次数（默认 4000），opts.seed 固定随机种子（默认 0 → 可复现）。
   */
  marginalImpactDistribution(recommendationId: number, opts?: { samples?: number; seed?: number }): MarginalImpactDistribution {
    const base = this.marginalImpact(recommendationId);
    const basis: string[] = [];

    // 可量化字段：有当前值 + 有系数（与单点口径一致）
    const usable = base.fieldImpacts.filter(f => f.currentValue !== null && f.coefficient !== null);
    const bands = usable.map(f => {
      const lo = this.firstNumber(f.suggestedLow);
      const hi = this.firstNumber(f.suggestedHigh);
      const hasBand = lo !== null && hi !== null && hi > lo;
      return { current: f.currentValue as number, coeff: f.coefficient as number, point: f.suggestedValue, lo, hi, hasBand };
    });
    const hasUncertainty = bands.some(b => b.hasBand);

    if (!hasUncertainty) {
      basis.push('无字段带不确定区间，利润分布退化为单点估计');
      const p = base.deltaProfit;
      return {
        recommendationId: base.recommendationId, taskId: base.taskId,
        currency: usable[0]?.currency || 'CNY',
        point_delta_profit: p, p10: p, p50: p, p90: p, mean: p, std: p === null ? null : 0,
        samples_used: 0, has_uncertainty: false, basis,
      };
    }

    const N = Math.max(200, Math.min(20000, Math.floor(opts?.samples ?? 4000)));
    const rnd = this.mulberry32((opts?.seed ?? 0) >>> 0 || 0x9e3779b9);
    const samples: number[] = new Array(N);
    for (let i = 0; i < N; i++) {
      let profit = 0;
      for (const b of bands) {
        // 带区间字段在 [lo,hi] 均匀采样；无区间字段用点估计（缺则跳过，不臆造）
        let sv: number | null;
        if (b.hasBand) sv = (b.lo as number) + rnd() * ((b.hi as number) - (b.lo as number));
        else sv = b.point;
        if (sv === null) continue;
        profit += (sv - b.current) * b.coeff;
      }
      samples[i] = profit;
    }
    samples.sort((a, b) => a - b);
    const mean = samples.reduce((s, v) => s + v, 0) / N;
    const variance = samples.reduce((s, v) => s + (v - mean) * (v - mean), 0) / N;
    basis.push(`${bands.filter(b => b.hasBand).length} 个字段带不确定区间，均匀采样 ${N} 次传播`);

    return {
      recommendationId: base.recommendationId, taskId: base.taskId,
      currency: usable[0]?.currency || 'CNY',
      point_delta_profit: base.deltaProfit,
      p10: this.roundMoney(this.quantileSorted(samples, 0.1)),
      p50: this.roundMoney(this.quantileSorted(samples, 0.5)),
      p90: this.roundMoney(this.quantileSorted(samples, 0.9)),
      mean: this.roundMoney(mean),
      std: this.roundMoney(Math.sqrt(Math.max(0, variance))),
      samples_used: N,
      has_uncertainty: true,
      basis: [...base.basis, ...basis],
    };
  }

  /** 已升序数组的线性插值分位数。 */
  private quantileSorted(sorted: number[], q: number): number {
    if (sorted.length === 0) return 0;
    if (sorted.length === 1) return sorted[0];
    const pos = Math.max(0, Math.min(1, q)) * (sorted.length - 1);
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  /** mulberry32 确定性 PRNG（固定种子 → 可复现，供离线回归断言）。 */
  private mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** 仅能耗分项按装置区二次聚合（A2 分装置视图用）。area_code 为空的归入 null 组。 */
  energyByArea(taskId: number, bookId?: number): Array<{ area_code: string | null; cost: number }> {
    const calc = this.calcForTask(taskId, bookId);
    const byArea = new Map<string | null, number>();
    for (const line of calc.energy_lines) {
      const key = line.area_code || null;
      byArea.set(key, (byArea.get(key) || 0) + line.cost);
    }
    return Array.from(byArea.entries())
      .map(([area_code, cost]) => ({ area_code, cost: Math.round(cost * 100) / 100 }))
      .sort((a, b) => b.cost - a.cost);
  }

  /**
   * C4：黄金批次经济增强。经济值按需动态计算，不写回 golden_batches，
   * 因此切换价格账套后不会出现冗余列陈旧。
   */
  goldenEconRows(bookId?: number): GoldenBatchEconRow[] {
    const batches = goldenBatchRepository.listActive();
    const rows: Array<GoldenBatchEconRow & { _scoreBasis: number | null }> = batches.map((batch) => {
      try {
        const calc = this.calcForTask(batch.task_id, bookId);
        const formalEligible = calc.status === 'complete';
        const outputQty = this.roundQty(calc.product_lines.reduce((sum, line) => sum + line.qty, 0));
        const hasOutput = outputQty > 0;
        const warnings = [...calc.warnings];
        const warningItems: ServiceMessageItem[] = [...(calc.warning_items || [])];
        const warn = createWarnCollector(warnings, warningItems);
        if (!hasOutput) warn('产品产出量缺失，单位成本与经济评分不可计算');
        if (!formalEligible) warn('经济输入不完整：该黄金批次不参与经济评分、排序或经济型 SOP 生成');
        const unitRaw = formalEligible && hasOutput ? this.roundMoney(calc.raw_cost / outputQty) : null;
        const unitEnergy = formalEligible && hasOutput ? this.roundMoney(calc.energy_cost / outputQty) : null;
        const marginPerOutput = formalEligible && hasOutput ? this.roundMoney(calc.gross_margin / outputQty) : null;
        return {
          ...batch,
          calc_status: calc.status,
          formal_eligible: formalEligible,
          book_id: calc.book_id,
          currency: calc.currency,
          raw_cost: calc.raw_cost,
          energy_cost: calc.energy_cost,
          product_revenue: calc.product_revenue,
          gross_margin: calc.gross_margin,
          output_qty: hasOutput ? outputQty : null,
          unit_raw_cost: unitRaw,
          unit_energy_cost: unitEnergy,
          gross_margin_per_output: marginPerOutput,
          economic_score: null,
          warnings,
          warning_items: warningItems,
          _scoreBasis: marginPerOutput,
        };
      } catch (e) {
        return {
          ...batch,
          calc_status: 'draft_incomplete',
          formal_eligible: false,
          book_id: bookId ?? null,
          currency: 'CNY',
          raw_cost: null,
          energy_cost: null,
          product_revenue: null,
          gross_margin: null,
          output_qty: null,
          unit_raw_cost: null,
          unit_energy_cost: null,
          gross_margin_per_output: null,
          economic_score: null,
          warnings: [(e as Error).message],
          _scoreBasis: null,
        };
      }
    });

    const basis = rows
      .map(r => r._scoreBasis)
      .filter((v): v is number => typeof v === 'number' && isFinite(v));
    if (basis.length > 0) {
      const min = Math.min(...basis);
      const max = Math.max(...basis);
      for (const row of rows) {
        if (row._scoreBasis === null || !isFinite(row._scoreBasis)) {
          row.economic_score = null;
        } else if (max === min) {
          row.economic_score = 100;
        } else {
          row.economic_score = this.roundScore(((row._scoreBasis - min) / (max - min)) * 100);
        }
      }
    }

    return rows.map(({ _scoreBasis, ...row }) => row);
  }

  private extractMarginalTargets(rec: any): MarginalTarget[] {
    const targets = new Map<string, MarginalTarget>();
    const actionField = (typeof rec.action_target_code === 'string') ? rec.action_target_code.trim() : '';
    if (actionField) {
      targets.set(actionField, {
        fieldCode: actionField,
        currentValue: null,
        suggestedValue: this.midpoint(rec.suggested_range_min, rec.suggested_range_max),
        suggestedLow: this.firstNumber(rec.suggested_range_min),
        suggestedHigh: this.firstNumber(rec.suggested_range_max),
      });
    }

    let evidence: unknown = null;
    try {
      evidence = rec.evidence_fields_json ? JSON.parse(rec.evidence_fields_json) : null;
    } catch (_e) {
      evidence = null;
    }
    if (Array.isArray(evidence)) {
      for (const item of evidence) {
        const target = this.targetFromEvidenceItem(item);
        if (!target) continue;
        const existing = targets.get(target.fieldCode);
        if (existing) {
          if (existing.currentValue === null && target.currentValue !== null) existing.currentValue = target.currentValue;
          if (existing.suggestedValue === null && target.suggestedValue !== null) existing.suggestedValue = target.suggestedValue;
          if (existing.suggestedLow == null && target.suggestedLow != null) existing.suggestedLow = target.suggestedLow;
          if (existing.suggestedHigh == null && target.suggestedHigh != null) existing.suggestedHigh = target.suggestedHigh;
        } else if (target.currentValue !== null || target.suggestedValue !== null) {
          targets.set(target.fieldCode, target);
        }
      }
    }
    return Array.from(targets.values());
  }

  private targetFromEvidenceItem(item: unknown): MarginalTarget | null {
    if (typeof item === 'string') {
      const fc = item.trim();
      return fc ? { fieldCode: fc, currentValue: null, suggestedValue: null } : null;
    }
    if (!item || typeof item !== 'object') return null;
    const row = item as Record<string, unknown>;
    const fieldCode = this.firstString(row.field_code, row.fieldCode, row.code, row.field);
    if (!fieldCode) return null;
    const suggestedValue = this.firstNumber(
      row.suggested_value, row.suggestedValue,
      row.recommended_value, row.recommendedValue,
      row.target_value, row.targetValue,
      row.new_value, row.newValue,
    ) ?? this.midpoint(row.suggested_range_min, row.suggested_range_max);
    // O3#6：优先取 ML 预测目标带（ci_low/ci_high，认知+偶然合成区间），回退建议 range。
    const suggestedLow = this.firstNumber(row.ci_low, row.ciLow, row.suggested_range_min, row.q10);
    const suggestedHigh = this.firstNumber(row.ci_high, row.ciHigh, row.suggested_range_max, row.q90);
    return {
      fieldCode,
      currentValue: this.firstNumber(
        row.current_value, row.currentValue,
        row.actual_value, row.actualValue,
        row.value_number, row.valueNumber,
        row.value,
      ),
      suggestedValue,
      suggestedLow,
      suggestedHigh,
    };
  }

  private readTaskValues(taskId: number): Map<string, number> {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT field_code, actual_value AS v
        FROM task_process_metric_values
       WHERE task_id = ? AND actual_value IS NOT NULL
      UNION ALL
      SELECT field_code, value_number AS v
        FROM task_raw_material_metric_values
       WHERE task_id = ? AND value_number IS NOT NULL
      UNION ALL
      SELECT field_code, COALESCE(actual_value_number, current_value_number) AS v
        FROM task_product_result_values
       WHERE task_id = ? AND COALESCE(actual_value_number, current_value_number) IS NOT NULL
    `).all(taskId, taskId, taskId) as TaskValueRow[];
    const out = new Map<string, number>();
    for (const row of rows) {
      const v = this.firstNumber(row.v);
      if (v !== null) out.set(row.field_code, v);
    }
    return out;
  }

  private estimateImpactRisk(rec: any, basis: string[]): EconImpactRiskLevel {
    const risk = (typeof rec.risk_level === 'string') ? rec.risk_level.toLowerCase() : '';
    const verdict = (typeof rec.verification_verdict === 'string') ? rec.verification_verdict : '';
    const physics = rec.physics_check_passed;
    const blocked = !!(rec.block_reason && String(rec.block_reason).trim());
    if (blocked || physics === 0 || physics === '0' || risk === 'high' || verdict === 'contradicted') {
      basis.push('规则/物理校验存在高风险信号');
      return 'high';
    }
    if (physics === null || physics === undefined || risk === 'medium' || risk === 'mid' ||
        verdict === 'magnitude_doubt' || verdict === 'unverifiable' ||
        rec.self_check_flag === 1 || rec.self_check_flag === '1') {
      basis.push('规则/物理校验信号待复核');
      return 'mid';
    }
    basis.push('规则/物理校验通过或未见高风险信号');
    return 'low';
  }

  private midpoint(min: unknown, max: unknown): number | null {
    const lo = this.firstNumber(min);
    const hi = this.firstNumber(max);
    if (lo !== null && hi !== null) return (lo + hi) / 2;
    if (lo !== null) return lo;
    if (hi !== null) return hi;
    return null;
  }

  private firstNumber(...values: unknown[]): number | null {
    for (const value of values) {
      if (value === undefined || value === null || value === '') continue;
      const n = parseFloat(String(value));
      if (isFinite(n)) return n;
    }
    return null;
  }

  private firstString(...values: unknown[]): string | null {
    for (const value of values) {
      if (typeof value !== 'string') continue;
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
    return null;
  }

  private roundMoney(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private roundQty(value: number): number {
    return Math.round(value * 1000000) / 1000000;
  }

  private roundScore(value: number): number {
    return Math.round(value * 100) / 100;
  }

  // ══ V6.0 E2 · 经济量纲门 ══════════════════════════════════════════════════
  //
  // 规格：`t × 元/t → CUR1` 合法；`℃ × 元/kWh` / `g/cm3 × 元/t` / `MJ/Nm3 × 元/Nm3` 阻断。
  // 实现纪律：**只消费 E1 内核**（industrial-quantity 的 mul/div/assertDim + 服务层
  // dimensionOfField/dimensionOfUnit），本文件不自造任何量纲代数或单位族表。
  //
  // 量纲来源三取一（越靠前越权威）：
  //   ① field_dictionary.standard_field_type → field_type_dimensions（字段登记量纲）
  //   ② 字段录入单位所属 unit_conversions 族 → 同表（单位推断量纲）
  //   ③ 同单位计价（字段单位 === 计价单位）：量纲恒等，无需登记即可证明齐性
  // 两个来源都拿得到且互相矛盾 → 阻断（字典登记错了，比算错更该修）。

  /** E2 量纲门判定结果。ok=false 即 ECON_CALC_BLOCKED（调用方按行落 blocked_lines）。 */
  private dimensionGate(
    fieldCode: string,
    fieldUnit: string,
    priceUnit: string,
  ): { ok: true; qtyDim: DimensionKey | null; priceDim: DimensionKey | null }
    | { ok: false; reason_code: EconBlockedReasonCode; reason: string; suggested_action: string;
        qty_dim: string | null; price_dim: string | null; product_dim: string | null } {
    const fu = normUnit(fieldUnit || '');
    const pu = normUnit(priceUnit || '');
    const svc = industrialQuantityService;

    const typeDim = svc.dimensionOfField(fieldCode);
    const unitDim = fu ? svc.dimensionOfUnit(fu) : null;

    // ① 字段自身两个量纲来源打架：字典登记的标准类型与录入单位所属量纲族不一致
    if (typeDim && unitDim && typeDim !== unitDim) {
      return {
        ok: false, reason_code: 'DIMENSION_MISMATCH',
        reason: `字段的标准类型量纲与其录入单位「${fieldUnit}」所属量纲不一致，无法确定这是哪一种物理量`,
        suggested_action: '请在字段字典核对该字段的标准字段类型与计量单位，二者必须描述同一种物理量',
        qty_dim: typeDim, price_dim: unitDim, product_dim: null,
      };
    }

    let qtyDim = typeDim || unitDim;
    let priceDim = pu ? svc.dimensionOfUnit(pu) : null;

    // 「量纲恒等」的两种情形——此时数量与单价分母描述同一种物理量，**不发生任何跨单位折算**，
    // 无需登记即可证明齐性（收紧不等于把既有合法链路全盘阻断）：
    //   ⓐ 同单位计价：字段单位 === 计价单位；
    //   ⓑ 字段未声明计量单位（field_dictionary 无行或 unit 为空）——既有契约是「该数量已按
    //     计价单位计量」（下方换算闸门以 `fieldUnit &&` 显式跳过折算），E2 不得把它改判为阻断，
    //     否则大量未进字典的经济绑定字段会从「能算出钱」变成 0（这正是 E2 承诺不做的事）。
    // 注意：恒等只补「缺失」的那一侧，绝不覆盖已知量纲——字段已登记标准类型时（如 temperature），
    // 仍要与计价单位量纲相乘核验，跨量纲照样阻断。
    const unitIdentity = (fu === pu) || fu === '';
    if (unitIdentity) {
      if (!priceDim) priceDim = qtyDim;
      if (!qtyDim) qtyDim = priceDim;
    }

    if (!qtyDim || !priceDim) {
      // 恒等情形下两侧量纲都查不到（如 kWh 未入换算表）：退回朴素乘法，与历史口径逐位一致
      if (unitIdentity) return { ok: true, qtyDim: null, priceDim: null };
      return {
        ok: false, reason_code: 'UNREGISTERED_DIMENSION',
        reason: !qtyDim
          ? `数量单位「${fieldUnit || '（空）'}」未登记量纲，无法证明它可以按「${priceUnit || '（空）'}」计价`
          : `计价单位「${priceUnit || '（空）'}」未登记量纲，无法证明数量单位「${fieldUnit || '（空）'}」可以折算过去`,
        suggested_action: '请在字段字典为该字段登记标准字段类型，或在单位换算表补齐该单位所属的量纲族',
        qty_dim: qtyDim, price_dim: priceDim, product_dim: null,
      };
    }

    // ② 真正的量纲门：数量 × 单价 必须恰好落在货币量纲 CUR1 上（走 E1 的 mul/assertDim）
    try {
      const probe = this.priceProduct(1, 1, pu || fu, qtyDim, priceDim, 'CNY');
      assertDim(probe, DIM_CURRENCY);
    } catch (e) {
      const de = e instanceof DimensionError ? e : null;
      let productDim: string | null = null;
      try { productDim = this.priceProduct(1, 1, pu || fu, qtyDim, priceDim, 'CNY').dim; } catch { /* 乘法本身就抛，无乘积量纲 */ }
      return {
        ok: false, reason_code: 'DIMENSION_MISMATCH',
        reason: `数量单位「${fieldUnit || '（空）'}」乘以计价单位「每${priceUnit || '（空）'}」得不到金额，两者不是同一种物理量`,
        suggested_action: '请改用与计价单位同量纲的数量字段，或先配置经审核的换算（如 体积×密度→质量）再计价',
        qty_dim: qtyDim, price_dim: priceDim,
        product_dim: productDim || (de ? de.code : null),
      };
    }
    return { ok: true, qtyDim, priceDim };
  }

  /**
   * E2：用 E1 的 div/mul 把「数量 × 单价」算成一个货币量值——
   * 单价量纲 = CUR1 ÷ 数量量纲（元/t 即 CUR1M-1），乘回数量量纲后恰为 CUR1。
   * 数值口径与历史 `qty * unitPrice` 逐位一致（qty 已折算到计价单位）。
   */
  private priceProduct(
    qty: number, unitPrice: number, unitCode: string,
    qtyDim: DimensionKey, priceDim: DimensionKey, currencyCode: string,
  ) {
    const qtyQ = makeQuantity(qty, unitCode, qtyDim);
    const priceQ = qDiv(makeCurrency(unitPrice, currencyCode || 'CNY'), makeQuantity(1, unitCode, priceDim));
    return qMul(qtyQ, priceQ);
  }

  /**
   * E2：金额结算。量纲已知 → 走 E1 mul（量纲与数值同源）；量纲未知但同单位（门已放行）
   * → 退回朴素乘法。任一异常都不吞：交由调用方落 ECON_CALC_BLOCKED。
   */
  private settleCost(
    qty: number, unitPrice: number, unitCode: string,
    qtyDim: DimensionKey | null, priceDim: DimensionKey | null, currencyCode: string,
  ): number {
    if (qtyDim && priceDim) {
      const product = this.priceProduct(qty, unitPrice, unitCode, qtyDim, priceDim, currencyCode);
      return this.roundMoney(assertDim(product, DIM_CURRENCY).value);
    }
    return this.roundMoney(qty * unitPrice);
  }

  /** E2：组装一条阻断行（人语中文，编码只作次要标注）。 */
  private blockedLine(
    part: Pick<EconCalcBlockedLine, 'reason_code' | 'reason' | 'suggested_action'> & Partial<EconCalcBlockedLine>,
    ctx: { field_code: string; field_label: string; field_unit: string; item_code: string; item_name: string;
           link_role: string; price_unit: string; qty: number | null; unit_price: number | null },
  ): EconCalcBlockedLine {
    return {
      status: ECON_CALC_BLOCKED,
      reason_code: part.reason_code,
      field_code: ctx.field_code,
      field_label: ctx.field_label,
      field_unit: ctx.field_unit,
      item_code: ctx.item_code,
      item_name: ctx.item_name,
      link_role: ctx.link_role,
      price_unit: ctx.price_unit,
      qty: ctx.qty,
      unit_price: ctx.unit_price,
      reason: part.reason,
      suggested_action: part.suggested_action,
      qty_dim: part.qty_dim ?? null,
      price_dim: part.price_dim ?? null,
      product_dim: part.product_dim ?? null,
    };
  }

  /**
   * E2：把阻断清单下沉为结果状态。**只收紧不放宽**——
   * complete 永远不会因为本方法而变多：有阻断行必然同时有 missing_inputs（每处阻断都同步登记），
   * 故 status 早已是 draft_incomplete，本方法只是把它进一步标成 ECON_CALC_BLOCKED。
   */
  private applyBlockedState(result: EconCalcResult, blocked: EconCalcBlockedLine[]): void {
    result.blocked_lines = blocked;
    result.calc_state = blocked.length > 0 ? ECON_CALC_BLOCKED : result.status;
  }

  /**
   * 同族线性单位换算（unit_conversions：base = value×factor + offset，只到 base 单位中转）。
   * 跨 dimension / 无换算行 → null（调用方降级，不臆造）。
   */
  private convert(value: number, from: string, to: string): number | null {
    const f = normUnit(from);
    const t = normUnit(to);
    if (f === t) return value;
    const db = getDatabase();
    const lookup = db.prepare(
      `SELECT factor, offset, dimension FROM unit_conversions WHERE from_unit = ? ORDER BY (pack_id='builtin') DESC LIMIT 1`
    );
    const rf = lookup.get(f) as { factor: number; offset: number; dimension: string } | undefined;
    const rt = lookup.get(t) as { factor: number; offset: number; dimension: string } | undefined;
    if (!rf || !rt) return null;
    if (rf.dimension !== rt.dimension) return null;
    const baseVal = value * rf.factor + rf.offset;
    return (baseVal - rt.offset) / rt.factor;
  }
}

export const economicCalcService = new EconomicCalcService();
