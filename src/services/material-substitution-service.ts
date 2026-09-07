/**
 * V4.0 A5 原料替代经济评估。
 *
 * 候选原料价格与派生毛利均属 C 级商业机密：仅在本地 econ:* 链路展示，
 * 不写入任务值、不进入六层包、不外发。品质影响复用 A4 What-if 的
 * predictEphemeral 编排，候选单价只在本服务返回值中内存替换。
 */
import { getDatabase } from '../main/database';
import { economicCalcService, EconCalcResult } from './economic-calc-service';
import { readTaskNumericValues } from './task-field-values';
import { whatIfService } from './whatif-service';

export type MaterialSubstitutionVerdict = 'better' | 'neutral' | 'worse';

export interface MaterialAlternativeRow {
  id: number;
  item_code: string;
  item_name: string | null;
  default_unit: string | null;
  alt_name: string;
  unit_price: number;
  quality_json: string | null;
  note: string | null;
  updated_at: string;
  quality_fields_count: number;
}

export interface MaterialAlternativeInput {
  id?: number;
  item_code: string;
  alt_name: string;
  unit_price: number;
  quality_json?: string | Record<string, unknown> | null;
  note?: string | null;
}

export interface MaterialSubstitutionResult {
  alternative: MaterialAlternativeRow;
  base: EconCalcResult;
  alt: EconCalcResult;
  deltaMargin: number;
  predictedQualityDelta: Record<string, number>;
  verdict: MaterialSubstitutionVerdict;
  warnings: string[];
}

interface ItemRow {
  item_code: string;
  item_type: string;
  name: string;
  default_unit: string | null;
}

interface AlternativeDbRow {
  id: number;
  item_code: string;
  item_name: string | null;
  default_unit: string | null;
  alt_name: string;
  unit_price: number;
  quality_json: string | null;
  note: string | null;
  updated_at: string;
}

export class MaterialSubstitutionService {
  listAlternatives(itemCode?: string): MaterialAlternativeRow[] {
    const db = getDatabase();
    const code = typeof itemCode === 'string' && itemCode.trim() ? itemCode.trim() : null;
    const sql = `
      SELECT a.id, a.item_code, i.name AS item_name, i.default_unit,
             a.alt_name, a.unit_price, a.quality_json, a.note, a.updated_at
        FROM econ_material_alternatives a
   LEFT JOIN econ_items i ON i.item_code = a.item_code
       ${code ? 'WHERE a.item_code = ?' : ''}
    ORDER BY a.updated_at DESC, a.id DESC
    `;
    const rows = code
      ? db.prepare(sql).all(code) as AlternativeDbRow[]
      : db.prepare(sql).all() as AlternativeDbRow[];
    return rows.map((row) => this.decorateRow(row));
  }

  upsertAlternative(input: MaterialAlternativeInput): { id: number } {
    const normalized = this.normalizeInput(input);
    const db = getDatabase();
    const item = db.prepare('SELECT item_code, item_type, name, default_unit FROM econ_items WHERE item_code = ?')
      .get(normalized.item_code) as ItemRow | undefined;
    if (!item) throw new Error(`原料条目 ${normalized.item_code} 不存在`);
    if (item.item_type !== 'raw') throw new Error(`条目 ${normalized.item_code} 不是原料类型，不能作为替代对象`);

    if (normalized.id !== undefined) {
      const r = db.prepare(`
        UPDATE econ_material_alternatives
           SET item_code = ?, alt_name = ?, unit_price = ?, quality_json = ?, note = ?, updated_at = datetime('now')
         WHERE id = ?
      `).run(
        normalized.item_code,
        normalized.alt_name,
        normalized.unit_price,
        normalized.quality_json,
        normalized.note,
        normalized.id,
      );
      if (r.changes === 0) throw new Error(`候选原料 #${normalized.id} 不存在`);
      return { id: normalized.id };
    }

    const r = db.prepare(`
      INSERT INTO econ_material_alternatives (item_code, alt_name, unit_price, quality_json, note, updated_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
    `).run(
      normalized.item_code,
      normalized.alt_name,
      normalized.unit_price,
      normalized.quality_json,
      normalized.note,
    );
    return { id: Number(r.lastInsertRowid) };
  }

  deleteAlternative(idRaw: number): { id: number; deleted: true } {
    const id = parseInt(String(idRaw), 10);
    if (!isFinite(id)) throw new Error('候选原料 id 不合法');
    const r = getDatabase().prepare('DELETE FROM econ_material_alternatives WHERE id = ?').run(id);
    if (r.changes === 0) throw new Error(`候选原料 #${id} 不存在`);
    return { id, deleted: true };
  }

  async evaluate(taskIdRaw: number, alternativeIdRaw: number, bookIdRaw?: number): Promise<MaterialSubstitutionResult> {
    const taskId = parseInt(String(taskIdRaw), 10);
    const alternativeId = parseInt(String(alternativeIdRaw), 10);
    if (!isFinite(taskId)) throw new Error('taskId 不合法');
    if (!isFinite(alternativeId)) throw new Error('alternativeId 不合法');
    const bookId = bookIdRaw === undefined || bookIdRaw === null ? undefined : parseInt(String(bookIdRaw), 10);
    if (bookId !== undefined && !isFinite(bookId)) throw new Error('bookId 不合法');

    const db = getDatabase();
    const row = db.prepare(`
      SELECT a.id, a.item_code, i.name AS item_name, i.default_unit,
             a.alt_name, a.unit_price, a.quality_json, a.note, a.updated_at
        FROM econ_material_alternatives a
   LEFT JOIN econ_items i ON i.item_code = a.item_code
       WHERE a.id = ?
       LIMIT 1
    `).get(alternativeId) as AlternativeDbRow | undefined;
    if (!row) throw new Error(`候选原料 #${alternativeId} 不存在`);

    const alternative = this.decorateRow(row);
    const qualityOverrides = this.parseQualityObject(row.quality_json);
    const whatIf = await whatIfService.run({ taskId, overrides: qualityOverrides, bookId });
    const warnings = [...whatIf.warnings];
    const alt = this.applyAlternativePrice(whatIf.newEcon, alternative, warnings);
    const deltaMargin = this.roundMoney(alt.gross_margin - whatIf.baseEcon.gross_margin);
    const predictedQualityDelta = Object.keys(whatIf.deltaYield || {}).length > 0
      ? whatIf.deltaYield
      : this.computeOverrideDeltas(taskId, qualityOverrides);

    return {
      alternative,
      base: whatIf.baseEcon,
      alt,
      deltaMargin,
      predictedQualityDelta,
      verdict: this.verdict(deltaMargin),
      warnings: this.dedupe(warnings),
    };
  }

  private applyAlternativePrice(
    input: EconCalcResult,
    alternative: MaterialAlternativeRow,
    warnings: string[],
  ): EconCalcResult {
    const rawLines = input.raw_lines.map((line) => ({ ...line }));
    let matched = false;
    for (const line of rawLines) {
      if (line.item_code !== alternative.item_code) continue;
      matched = true;
      line.unit_price = alternative.unit_price;
      line.cost = this.roundMoney(line.qty * alternative.unit_price);
    }
    if (!matched) {
      warnings.push(`当前任务未包含原料条目 ${alternative.item_code} 的消耗量，候选单价未参与成本替换`);
    }
    const rawCost = this.roundMoney(rawLines.reduce((sum, line) => sum + line.cost, 0));
    const energyLines = input.energy_lines.map((line) => ({ ...line }));
    const productLines = input.product_lines.map((line) => ({ ...line }));
    const energyCost = this.roundMoney(energyLines.reduce((sum, line) => sum + line.cost, 0));
    const productRevenue = this.roundMoney(productLines.reduce((sum, line) => sum + line.cost, 0));
    const residualMargin = this.roundMoney(input.gross_margin - (input.product_revenue - input.raw_cost - input.energy_cost));
    return {
      ...input,
      raw_lines: rawLines,
      energy_lines: energyLines,
      product_lines: productLines,
      raw_cost: rawCost,
      energy_cost: energyCost,
      product_revenue: productRevenue,
      gross_margin: this.roundMoney(productRevenue - rawCost - energyCost + residualMargin),
      warnings: this.dedupe([...input.warnings, ...warnings]),
    };
  }

  private normalizeInput(input: MaterialAlternativeInput): {
    id?: number;
    item_code: string;
    alt_name: string;
    unit_price: number;
    quality_json: string | null;
    note: string | null;
  } {
    if (!input || typeof input !== 'object') throw new Error('参数不合法');
    const id = input.id === undefined || input.id === null
      ? undefined
      : parseInt(String(input.id), 10);
    if (id !== undefined && !isFinite(id)) throw new Error('候选原料 id 不合法');
    const itemCode = typeof input.item_code === 'string' ? input.item_code.trim() : '';
    if (!itemCode) throw new Error('被替代原料不能为空');
    const altName = typeof input.alt_name === 'string' ? input.alt_name.trim() : '';
    if (!altName) throw new Error('候选名称不能为空');
    const unitPrice = parseFloat(String(input.unit_price));
    if (!isFinite(unitPrice)) throw new Error('候选单价必须是有效数字');
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null;
    return {
      id,
      item_code: itemCode,
      alt_name: altName,
      unit_price: unitPrice,
      quality_json: this.normalizeQualityJson(input.quality_json),
      note,
    };
  }

  private normalizeQualityJson(raw: string | Record<string, unknown> | null | undefined): string | null {
    const obj = typeof raw === 'string' ? this.parseJsonObject(raw) : raw;
    if (obj === null || obj === undefined) return null;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('品质覆盖必须是 JSON 对象');
    const out: Record<string, number> = {};
    for (const [fieldCode, valueRaw] of Object.entries(obj)) {
      const fc = String(fieldCode || '').trim();
      const value = parseFloat(String(valueRaw));
      if (fc && isFinite(value)) out[fc] = value;
    }
    return Object.keys(out).length ? JSON.stringify(out) : null;
  }

  private parseQualityObject(raw: string | null): Record<string, number> {
    if (!raw) return {};
    const obj = this.parseJsonObject(raw);
    if (!obj) return {};
    const out: Record<string, number> = {};
    for (const [fieldCode, valueRaw] of Object.entries(obj)) {
      const fc = String(fieldCode || '').trim();
      const value = parseFloat(String(valueRaw));
      if (fc && isFinite(value)) out[fc] = value;
    }
    return out;
  }

  private parseJsonObject(raw: string): Record<string, unknown> | null {
    const text = String(raw || '').trim();
    if (!text) return null;
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('品质覆盖必须是 JSON 对象');
    return parsed as Record<string, unknown>;
  }

  private decorateRow(row: AlternativeDbRow): MaterialAlternativeRow {
    return {
      id: row.id,
      item_code: row.item_code,
      item_name: row.item_name || null,
      default_unit: row.default_unit || null,
      alt_name: row.alt_name,
      unit_price: row.unit_price,
      quality_json: row.quality_json || null,
      note: row.note || null,
      updated_at: row.updated_at,
      quality_fields_count: Object.keys(this.parseQualityObject(row.quality_json || null)).length,
    };
  }

  private verdict(deltaMargin: number): MaterialSubstitutionVerdict {
    if (deltaMargin > 0.01) return 'better';
    if (deltaMargin < -0.01) return 'worse';
    return 'neutral';
  }

  private computeOverrideDeltas(taskId: number, overrides: Record<string, number>): Record<string, number> {
    const baseValues = readTaskNumericValues(taskId);
    const out: Record<string, number> = {};
    for (const [fieldCode, nextRaw] of Object.entries(overrides)) {
      const next = parseFloat(String(nextRaw));
      const current = parseFloat(String(baseValues[fieldCode]));
      if (isFinite(next) && isFinite(current)) out[fieldCode] = this.round4(next - current);
    }
    return out;
  }

  private roundMoney(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private round4(value: number): number {
    return Math.round(value * 10000) / 10000;
  }

  private dedupe(items: string[]): string[] {
    return Array.from(new Set(items.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())));
  }
}

export const materialSubstitutionService = new MaterialSubstitutionService();
