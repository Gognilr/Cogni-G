/**
 * V4.0 A8 碳排与绿色工厂核算。
 *
 * 口径：能耗数量来自 A2 economicCalcService.energy_lines；碳因子按能源条目
 * item_code 优先匹配，必要时回退名称匹配。碳排与碳成本为本地估算值，不进入外发链路。
 */
import { getDatabase } from '../main/database';
import { economicCalcService } from './economic-calc-service';
import { ServiceMessageItem, createWarnCollector } from './service-messages';

export interface CarbonFactor {
  energy_type: string;
  factor_kgco2_per_unit: number;
  unit: string;
  source: string | null;
  updated_at?: string;
}

export interface CarbonLine {
  energy_type: string;
  name: string;
  field_code: string;
  qty: number;
  unit: string;
  factor_unit: string | null;
  factor_kgco2_per_unit: number | null;
  kgCo2: number;
  source: string | null;
}

export interface CarbonTaskResult {
  taskId: number;
  book_id: number | null;
  totalKgCo2: number;
  totalTonCo2: number;
  carbonCost: number | null;
  lines: CarbonLine[];
  /** GX-11：complete=所有能耗行均计入；partial=存在缺因子/单位不可换算而按 0 计的能耗行，总量偏低。 */
  status: 'complete' | 'partial';
  /** GX-11：因缺碳因子或单位不可换算而未计入碳排的能耗行数（>0 即 partial）。 */
  uncounted_lines: number;
  warnings: string[];
  /** V5.9-U9：渲染层优先消费的结构化提示；warnings 保留用于旧快照兼容。 */
  warning_items?: ServiceMessageItem[];
}

function normUnit(u: string): string {
  return u.trim().toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '').replace(/²/g, '2').replace(/³/g, '3');
}

export class CarbonAccountingService {
  listFactors(): CarbonFactor[] {
    const db = getDatabase();
    return db.prepare('SELECT * FROM econ_carbon_factors ORDER BY energy_type').all() as CarbonFactor[];
  }

  upsertFactor(params: { energy_type?: string; factor_kgco2_per_unit?: unknown; unit?: string; source?: string | null }): CarbonFactor {
    const db = getDatabase();
    const energyType = (params.energy_type || '').trim();
    if (!energyType) throw new Error('energy_type 不能为空');
    const factor = parseFloat(String(params.factor_kgco2_per_unit));
    if (!isFinite(factor) || factor < 0) throw new Error('factor_kgco2_per_unit 必须是非负数字');
    const unit = (params.unit || '').trim();
    if (!unit) throw new Error('unit 不能为空');
    const source = params.source && String(params.source).trim() ? String(params.source).trim() : null;
    db.prepare(`
      INSERT INTO econ_carbon_factors (energy_type, factor_kgco2_per_unit, unit, source, updated_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(energy_type) DO UPDATE SET
        factor_kgco2_per_unit = excluded.factor_kgco2_per_unit,
        unit = excluded.unit,
        source = excluded.source,
        updated_at = excluded.updated_at
    `).run(energyType, factor, unit, source);
    return db.prepare('SELECT * FROM econ_carbon_factors WHERE energy_type = ?').get(energyType) as CarbonFactor;
  }

  deleteFactor(energyType: string): { energy_type: string; deleted: true } {
    const db = getDatabase();
    const key = (energyType || '').trim();
    if (!key) throw new Error('energy_type 不能为空');
    const r = db.prepare('DELETE FROM econ_carbon_factors WHERE energy_type = ?').run(key);
    if (r.changes === 0) throw new Error(`碳排因子 ${key} 不存在`);
    return { energy_type: key, deleted: true };
  }

  carbonForTask(taskId: number, bookId?: number): CarbonTaskResult {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) throw new Error('taskId 不合法');
    const calc = economicCalcService.calcForTask(tid, bookId);
    const factors = this.factorMap();
    const warnings = [...calc.warnings];
    const warningItems: ServiceMessageItem[] = [...(calc.warning_items || [])];
    const warn = createWarnCollector(warnings, warningItems);
    const lines: CarbonLine[] = [];
    let total = 0;
    let uncounted = 0;  // GX-11：缺因子/单位不可换算而按 0 计的能耗行

    for (const line of calc.energy_lines) {
      const factor = factors.get(line.item_code) || factors.get(line.name);
      if (!factor) {
        uncounted++;
        warn('能源条目 {name}({code}) 未配置碳排因子', { name: line.name, code: line.item_code });
        lines.push({
          energy_type: line.item_code,
          name: line.name,
          field_code: line.field_code,
          qty: line.qty,
          unit: line.unit,
          factor_unit: null,
          factor_kgco2_per_unit: null,
          kgCo2: 0,
          source: null,
        });
        continue;
      }
      const qty = this.convert(line.qty, line.unit, factor.unit);
      if (qty === null) {
        uncounted++;
        warn('能源条目 {name} 单位 {unit} 与碳因子单位 {factorUnit} 不可换算，碳排按 0 计', {
          name: line.name, unit: line.unit, factorUnit: factor.unit,
        });
        lines.push({
          energy_type: factor.energy_type,
          name: line.name,
          field_code: line.field_code,
          qty: line.qty,
          unit: line.unit,
          factor_unit: factor.unit,
          factor_kgco2_per_unit: factor.factor_kgco2_per_unit,
          kgCo2: 0,
          source: factor.source || null,
        });
        continue;
      }
      const kgCo2 = this.roundQty(qty * factor.factor_kgco2_per_unit);
      total += kgCo2;
      lines.push({
        energy_type: factor.energy_type,
        name: line.name,
        field_code: line.field_code,
        qty,
        unit: factor.unit,
        factor_unit: factor.unit,
        factor_kgco2_per_unit: factor.factor_kgco2_per_unit,
        kgCo2,
        source: factor.source || null,
      });
    }

    total = this.roundQty(total);
    if (uncounted > 0) {
      warn('碳排总量偏低：{count} 个能耗行因缺碳因子或单位不可换算按 0 计，非全口径，请勿作正式碳核算依据', { count: uncounted });
    }
    return {
      taskId: tid,
      book_id: calc.book_id,
      totalKgCo2: total,
      totalTonCo2: this.roundQty(total / 1000),
      carbonCost: null,
      lines,
      status: uncounted > 0 ? 'partial' : 'complete',
      uncounted_lines: uncounted,
      warnings,
      warning_items: warningItems,
    };
  }

  savingsOf(deltaEnergy: Record<string, number>): { totalKgCo2: number; lines: Array<{ energy_type: string; deltaQty: number; kgCo2: number }> } {
    const factors = this.factorMap();
    const lines: Array<{ energy_type: string; deltaQty: number; kgCo2: number }> = [];
    let total = 0;
    for (const [energyType, rawDelta] of Object.entries(deltaEnergy || {})) {
      const deltaQty = parseFloat(String(rawDelta));
      const factor = factors.get(energyType);
      if (!factor || !isFinite(deltaQty)) continue;
      const kgCo2 = this.roundQty(deltaQty * factor.factor_kgco2_per_unit);
      total += kgCo2;
      lines.push({ energy_type: energyType, deltaQty, kgCo2 });
    }
    return { totalKgCo2: this.roundQty(total), lines };
  }

  private factorMap(): Map<string, CarbonFactor> {
    const map = new Map<string, CarbonFactor>();
    for (const factor of this.listFactors()) {
      map.set(factor.energy_type, factor);
    }
    return map;
  }

  private convert(value: number, fromUnit: string, toUnit: string): number | null {
    if (!fromUnit || !toUnit || normUnit(fromUnit) === normUnit(toUnit)) return value;
    const db = getDatabase();
    // GX-2 修复：unit_conversions 无 base_unit 列（原查询必抛 no such column），真实列为
    //   dimension（同族判定）+ factor/offset（base=value×factor+offset）。与
    //   economic-calc-service.convert 同口径：跨 dimension / 无换算行 → null，调用方降级不臆造。
    const lookup = db.prepare(
      `SELECT factor, offset, dimension FROM unit_conversions WHERE from_unit = ? ORDER BY (pack_id='builtin') DESC LIMIT 1`
    );
    const from = lookup.get(normUnit(fromUnit)) as { factor: number; offset: number; dimension: string } | undefined;
    const to = lookup.get(normUnit(toUnit)) as { factor: number; offset: number; dimension: string } | undefined;
    if (!from || !to || from.dimension !== to.dimension) return null;
    const base = value * from.factor + from.offset;
    return (base - to.offset) / to.factor;
  }

  private roundQty(v: number): number {
    return Math.round(v * 10000) / 10000;
  }
}

export const carbonAccountingService = new CarbonAccountingService();
