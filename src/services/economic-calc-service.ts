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

export interface CostLine {
  item_code: string;
  name: string;
  field_code: string;
  qty: number;
  unit: string;
  unit_price: number;
  cost: number;
}

export interface EnergyCostLine extends CostLine {
  node_code: string | null;
  area_code: string | null;
}

export interface EconCalcResult {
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

interface PriceRow { item_code: string; unit_price: number; unit: string | null }
interface LinkRow {
  field_code: string; item_code: string; link_role: string;
  item_type: string; name: string; default_unit: string | null;
}

/** 单位归一（与 llm-tool-registry.normUnit 同口径）：小写、去空白、℃→c、去 °、²³→23 */
function normUnit(u: string): string {
  return u.trim().toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '').replace(/²/g, '2').replace(/³/g, '3');
}

export class EconomicCalcService {

  /**
   * 核算某任务在某账套下的成本/收入/毛利。bookId 省略 = 当前激活账套。
   * 缺账套/缺价/缺换算均降级（warnings + 该行按 0），绝不抛错中断。
   */
  calcForTask(taskId: number, bookId?: number): EconCalcResult {
    const db = getDatabase();
    const warnings: string[] = [];

    // 1. 账套
    let book: { id: number; currency: string } | undefined;
    if (bookId !== undefined && bookId !== null) {
      book = db.prepare('SELECT id, currency FROM econ_price_books WHERE id = ?').get(bookId) as typeof book;
      if (!book) warnings.push(`价格账套 #${bookId} 不存在，价格按 0 计`);
    } else {
      book = db.prepare('SELECT id, currency FROM econ_price_books WHERE is_active = 1 LIMIT 1').get() as typeof book;
      if (!book) warnings.push('未激活价格账套，全部价格按 0 计');
    }

    // 2. 价格映射（C 级，仅本地）
    const prices = new Map<string, PriceRow>();
    if (book) {
      const rows = db.prepare('SELECT item_code, unit_price, unit FROM econ_prices WHERE book_id = ?').all(book.id) as PriceRow[];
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
      SELECT l.field_code, l.item_code, l.link_role, i.item_type, i.name, i.default_unit
        FROM econ_field_links l
        JOIN econ_items i ON i.item_code = l.item_code
    `).all() as LinkRow[];

    const fieldUnitStmt = db.prepare('SELECT unit FROM field_dictionary WHERE field_code = ?');
    const nodeStmt = db.prepare(`
      SELECT n.node_code, n.parent_area_code
        FROM cp_graph_node_metrics m
        JOIN cp_graph_nodes n ON n.node_id = m.node_id AND n.is_active = 1
       WHERE m.field_code = ?
       LIMIT 1
    `);

    const result: EconCalcResult = {
      book_id: book ? book.id : null,
      currency: book ? book.currency : 'CNY',
      raw_cost: 0, energy_cost: 0, product_revenue: 0, gross_margin: 0,
      raw_lines: [], energy_lines: [], product_lines: [],
      warnings,
    };

    for (const link of links) {
      const qtyRaw = values.get(link.field_code);
      if (qtyRaw === undefined || !isFinite(qtyRaw)) continue; // 本任务无该字段值

      const price = prices.get(link.item_code);
      const fieldUnitRow = fieldUnitStmt.get(link.field_code) as { unit: string | null } | undefined;
      const fieldUnit = (fieldUnitRow && fieldUnitRow.unit) ? fieldUnitRow.unit : '';
      const priceUnit = (price && price.unit) ? price.unit : (link.default_unit || fieldUnit);

      let unitPrice = 0;
      let qty = qtyRaw;
      if (!price) {
        if (book) warnings.push(`条目「${link.name}」(${link.item_code}) 在当前账套无价格，按 0 计`);
      } else {
        unitPrice = price.unit_price;
        // 单位对齐：字段单位 ≠ 价格单位时经 unit_conversions 折到价格单位（base 域中转）
        if (fieldUnit && priceUnit && normUnit(fieldUnit) !== normUnit(priceUnit)) {
          const converted = this.convert(qtyRaw, fieldUnit, priceUnit);
          if (converted === null) {
            warnings.push(`字段 ${link.field_code} 单位 ${fieldUnit} 与计价单位 ${priceUnit} 不可换算，该行成本按 0 计`);
            unitPrice = 0;
          } else {
            qty = converted;
          }
        }
      }

      const cost = Math.round(qty * unitPrice * 100) / 100;
      const base: CostLine = {
        item_code: link.item_code, name: link.name, field_code: link.field_code,
        qty, unit: priceUnit || fieldUnit, unit_price: unitPrice, cost,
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
    return result;
  }

  /**
   * A1：锁定一次本地经济核算结果，写入防篡改快照。
   * sha256 覆盖 breakdown_json；价格/成本/利润仍只在本地库中保存，不进入外发链路。
   */
  snapshot(taskId: number, bookId?: number): EconCalcSnapshotRef {
    const db = getDatabase();
    const calc = this.calcForTask(taskId, bookId);
    const breakdownJson = JSON.stringify(calc);
    const sha256 = crypto.createHash('sha256').update(breakdownJson, 'utf8').digest('hex');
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
