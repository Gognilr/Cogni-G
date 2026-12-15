/**
 * V4.0 econ:* 命名空间（经济效益推演中心，A1–A8 承载）
 *
 * 本文件当前承载：
 *   A2 经济核算（calcTask / energyByArea，只读免 token，本地计算）
 *   A1 经济核算快照（snapshot 写需 econ.edit；listSnapshots 只读）
 *   A6/A7 经济寻优提交（optimizeSubmit，进度轮询复用现有 ml:reverseInferStatus|Cancel）
 *   A3 账套 CRUD（写操作统一走 econ.edit token）
 *   A5 原料替代候选 CRUD + 经济评估（候选价格 C 级，仅本地）
 *   A8 碳排核算与碳因子管理（碳因子写需 econ.edit）
 *   C4 黄金批次经济增强（动态计算，不改 golden_batches 表结构）
 *   C5 设备健康经济损失诊断（只读本地估算）
 *
 * ⚠️ 与既有 economics:*（H4 字段系数，graph.edit）并存不合并——见复核方案 §5.0.2 三条禁令。
 * ⚠️ 安全红线：核算结果（成本/毛利/价格）属 C 级，只经本命名空间只读返回前端本地展示，
 *   绝不写入六层包/外发链路。
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { getDatabase } from '../database';
import { capabilityManager } from '../ipc-capabilities';
import { economicCalcService } from '../../services/economic-calc-service';
import { econOptimizerService, EconOptimizeOptions } from '../../services/econ-optimizer-service';
import { whatIfService } from '../../services/whatif-service';
import { materialSubstitutionService } from '../../services/material-substitution-service';
import { carbonAccountingService } from '../../services/carbon-accounting-service';
import { equipmentLossService } from '../../services/equipment-loss-service';
import { fieldEconomicsDerivationService } from '../../services/field-economics-derivation-service';
import { batchEconomicAccountingService, EconomicCalculationType } from '../../services/batch-economic-accounting-service';
import { economicTraceabilityService } from '../../services/economic-traceability-service';
import { economicResultService, EconomicResultError } from '../../services/economic-result-service';
import { ECONOMIC_RESULT_KINDS, ECONOMIC_RESULT_LAYERS, type EconomicResultInput } from '../../shared/contracts/economic-result';
import { breakEvenPurchasePriceService } from '../../services/break-even-purchase-price-service';
import { ipcOk, ipcErr } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { RateLimiter } from '../utils/rate-limiter';

// R8：计算型 IPC 独立额度，避免与敏感写操作共用桶并产生跨功能拒绝。
const whatIfLimiter = new RateLimiter({ tokensPerInterval: 20, intervalMs: 60_000 });
const BatchRunInputSchema = z.object({
  task_id: z.number().int().positive(),
  calculation_type: z.enum(['ACTUAL', 'ESTIMATED', 'SCENARIO']),
  price_book_id: z.number().int().positive().optional(),
  overrides: z.record(z.string(), z.number().finite()).optional(),
});
const BatchRunListSchema = z.number().int().positive();
const EconomicResultSchema = z.object({
  task_id: z.number().int().positive(),
  layer: z.enum(ECONOMIC_RESULT_LAYERS),
  kind: z.enum(ECONOMIC_RESULT_KINDS),
  value: z.number().finite(),
  currency: z.string().trim().regex(/^[A-Z][A-Z0-9_-]{0,15}$/),
  components: z.record(z.string(), z.number().finite()).optional(),
  production_batch_id: z.string().trim().max(256).nullable().optional(),
  source_run_id: z.string().trim().max(256).nullable().optional(),
  evidence_snapshot_id: z.string().trim().max(256).nullable().optional(),
  basis: z.record(z.string(), z.unknown()),
  confirmed_by: z.string().trim().max(256).nullable().optional(),
  confirmation_evidence: z.record(z.string(), z.unknown()).nullable().optional(),
}).strict();
const EconomicRunTraceSchema = z.guid();
const ConversionFormulaSchema = z.object({
  name: z.string().trim().min(1).max(128),
  input_schema: z.record(z.string(), z.object({ unit: z.string().trim().min(1).max(64), dimension: z.string().trim().min(1).max(64) }).strict()),
  output_dimension: z.string().trim().min(1).max(64),
  output_unit: z.string().trim().min(1).max(64),
  expression: z.any().refine(value => value !== undefined, '公式表达式必填'),
}).strict();
const ApproveFormulaSchema = z.object({ formula_id: z.guid(), reason: z.string().trim().min(1).max(1000) }).strict();
const EvaluateFormulaSchema = z.object({ formula_id: z.guid(), values: z.record(z.string(), z.number().finite()) });
const BreakEvenPurchasePriceSchema = z.object({ task_id: z.number().int().positive(), raw_item_code: z.string().trim().min(1), target_margin_rate: z.number().finite().min(0).lt(1).optional(), actual_run_id: z.guid().optional() }).strict();

export type QuickSetupPriceSource =
  | 'five_price_product'
  | 'five_price_raw'
  | 'five_price_electricity'
  | 'five_price_gas'
  | 'five_price_steam'
  | 'existing_default'
  | 'missing';

export interface QuickSetupInput {
  process_code: string;
  product_price: number;
  main_raw_price: number;
  electricity_price: number;
  steam_price: number;
  gas_price?: number | null;
}

export interface QuickSetupPriceEntry {
  item_code: string;
  item_name: string;
  item_type: string;
  unit: string;
  unit_price: number;
  source: QuickSetupPriceSource;
}

export interface QuickSetupGapEntry {
  item_code: string;
  item_name: string;
  item_type: string;
  unit: string;
  pack_default_price: number | null;
  source: 'existing_default' | 'missing';
}

export interface QuickSetupResult {
  book_id: number;
  book_name: string;
  process_code: string;
  prices: QuickSetupPriceEntry[];
  gaps: QuickSetupGapEntry[];
}

const QUICK_BOOK_NAME = '快速账套（估算）';
const QUICK_BOOK_NOTE = '估算口径：基于 5 个简化价格参数快速建立，精度有限，仅供参考';

function classifyQuickEnergyUnit(unit: string): 'electricity' | 'gas' | 'steam' {
  const u = unit.toLowerCase().trim();
  if (u === 'kwh' || u.endsWith('kwh')) return 'electricity';
  if (u === 'nm3' || u === 'm3' || u === 'scm' || u === 'std m3') return 'gas';
  return 'steam';
}

function normalizeProcessCode(processCode: string): string {
  return processCode.trim();
}

/**
 * V5.1 H1：按目标工艺建立快速估算账套。
 *
 * 关键边界：econ_field_links 本身没有 process_code，工艺范围只能通过
 * field_dictionary.process_code 反查。允许 process_code 为空的共享字段进入，
 * 但绝不全局扫描所有绑定，避免把别的工艺条目写进当前快速账套。
 */
export function quickSetupForProcess(input: QuickSetupInput): QuickSetupResult {
  const processCode = normalizeProcessCode(input.process_code);
  if (!processCode) throw new Error('未指定工艺（process_code），快速账套建立已阻断');

  const db = getDatabase();

  interface LinkedItem { item_code: string; item_type: string; name: string; unit: string }
  const linkedItems = db.prepare(`
    SELECT DISTINCT ei.item_code, ei.item_type, ei.name,
           COALESCE(NULLIF(ei.default_unit, ''), '') AS unit
      FROM econ_items ei
     INNER JOIN econ_field_links efl ON efl.item_code = ei.item_code
      LEFT JOIN field_dictionary fd ON fd.field_code = efl.field_code
     WHERE fd.process_code = ?
        OR fd.process_code IS NULL
        OR fd.process_code = ''
     ORDER BY ei.item_type, ei.name
  `).all(processCode) as LinkedItem[];

  const prices: QuickSetupPriceEntry[] = [];
  const gaps: QuickSetupGapEntry[] = [];

  const bookId = (db.transaction((): number => {
    const existingBook = db.prepare(
      'SELECT id FROM econ_price_books WHERE name = ? ORDER BY id LIMIT 1'
    ).get(QUICK_BOOK_NAME) as { id: number } | undefined;

    let bid: number;
    if (existingBook) {
      bid = existingBook.id;
      db.prepare(
        "UPDATE econ_price_books SET note = ?, updated_at = datetime('now') WHERE id = ?"
      ).run(QUICK_BOOK_NOTE, bid);
    } else {
      bid = Number(db.prepare(
        "INSERT INTO econ_price_books (name, currency, is_active, note) VALUES (?, 'CNY', 0, ?)"
      ).run(QUICK_BOOK_NAME, QUICK_BOOK_NOTE).lastInsertRowid);
    }

    db.prepare('DELETE FROM econ_prices WHERE book_id = ?').run(bid);
    const insertPrice = db.prepare(
      'INSERT INTO econ_prices (book_id, item_code, unit_price, unit, effective_at) VALUES (?, ?, ?, ?, ?)'
    );
    const effectiveAt = new Date().toISOString();

    for (const item of linkedItems) {
      let assignedPrice: number | null = null;
      let source: QuickSetupPriceSource | null = null;

      if (item.item_type === 'product') {
        assignedPrice = input.product_price;
        source = 'five_price_product';
      } else if (item.item_type === 'raw') {
        assignedPrice = input.main_raw_price;
        source = 'five_price_raw';
      } else if (item.item_type === 'energy') {
        const cat = classifyQuickEnergyUnit(item.unit);
        if (cat === 'electricity') {
          assignedPrice = input.electricity_price;
          source = 'five_price_electricity';
        } else if (cat === 'gas' && input.gas_price !== null && input.gas_price !== undefined) {
          assignedPrice = input.gas_price;
          source = 'five_price_gas';
        } else if (cat === 'steam') {
          assignedPrice = input.steam_price;
          source = 'five_price_steam';
        }
      }

      if (assignedPrice !== null && source !== null) {
        insertPrice.run(bid, item.item_code, assignedPrice, item.unit || null, effectiveAt);
        prices.push({
          item_code: item.item_code,
          item_name: item.name,
          item_type: item.item_type,
          unit: item.unit,
          unit_price: assignedPrice,
          source,
        });
        continue;
      }

      const fallback = db.prepare(`
        SELECT ep.unit_price,
               COALESCE(NULLIF(ep.unit, ''), ei2.default_unit) AS unit
          FROM econ_prices ep
          LEFT JOIN econ_items ei2 ON ei2.item_code = ep.item_code
         WHERE ep.item_code = ? AND ep.book_id != ?
         ORDER BY (SELECT is_active FROM econ_price_books WHERE id = ep.book_id) DESC, ep.book_id
         LIMIT 1
      `).get(item.item_code, bid) as { unit_price: number; unit: string | null } | undefined;

      if (fallback) {
        const unit = fallback.unit || item.unit || null;
        insertPrice.run(bid, item.item_code, fallback.unit_price, unit, effectiveAt);
        prices.push({
          item_code: item.item_code,
          item_name: item.name,
          item_type: item.item_type,
          unit: unit || '',
          unit_price: fallback.unit_price,
          source: 'existing_default',
        });
      }

      gaps.push({
        item_code: item.item_code,
        item_name: item.name,
        item_type: item.item_type,
        unit: item.unit,
        pack_default_price: fallback ? fallback.unit_price : null,
        source: fallback ? 'existing_default' : 'missing',
      });
    }

    return bid;
  }))();

  return {
    book_id: bookId,
    book_name: QUICK_BOOK_NAME,
    process_code: processCode,
    prices,
    gaps,
  };
}

export function registerEconHandlers(ctx: IpcContext): void {

  /**
   * A3 写操作统一鉴权：econ.edit 会话级 reusable token（8h）。
   * 独立于既有 economics: 的 graph.edit（复核方案 §5.0.2 三条禁令）。
   */
  function requireEconToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'econ.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // A3 · 经济数据字典与价格账套管理（econ_items / econ_price_books / econ_prices /
  //      econ_field_links）。读免 token；写需 econ.edit（admin 在经济中心页取得）。
  //      红线：econ_prices.unit_price 属 C 级机密，仅本地展示，绝不外发。
  // ══════════════════════════════════════════════════════════════════════════

  /** A3：可计价条目列表（原料/产品/能源），免 token */
  ipcMain.handle('econ:listItems', (_event, itemType?: unknown) => {
    try {
      const db = getDatabase();
      const type = (typeof itemType === 'string' && itemType.trim()) ? itemType.trim() : null;
      const rows = type
        ? db.prepare('SELECT * FROM econ_items WHERE item_type = ? ORDER BY item_type, name').all(type)
        : db.prepare('SELECT * FROM econ_items ORDER BY item_type, name').all();
      return ipcOk(rows);
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** A3：新建/更新可计价条目（需 econ.edit） */
  ipcMain.handle('econ:upsertItem', (_event, params: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { item_code?: string; item_type?: string; name?: string; default_unit?: string; note?: string };
    const code = (typeof p.item_code === 'string') ? p.item_code.trim() : '';
    if (!code) return ipcErr('INVALID_PARAM', '条目编码（item_code）不能为空');
    const type = (typeof p.item_type === 'string') ? p.item_type.trim() : '';
    if (type !== 'raw' && type !== 'product' && type !== 'energy') {
      return ipcErr('INVALID_PARAM', '条目类型必须是 raw / product / energy');
    }
    const name = (typeof p.name === 'string') ? p.name.trim() : '';
    if (!name) return ipcErr('INVALID_PARAM', '条目名称不能为空');
    const unit = (typeof p.default_unit === 'string' && p.default_unit.trim()) ? p.default_unit.trim() : null;
    const note = (typeof p.note === 'string' && p.note.trim()) ? p.note.trim() : null;
    try {
      const db = getDatabase();
      db.prepare(`
        INSERT INTO econ_items (item_code, item_type, name, default_unit, note, updated_at)
             VALUES (?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(item_code) DO UPDATE SET
             item_type = excluded.item_type, name = excluded.name,
             default_unit = excluded.default_unit, note = excluded.note,
             updated_at = excluded.updated_at
      `).run(code, type, name, unit, note);
      return ipcOk({ item_code: code });
    } catch (e) {
      return ipcErr('UPSERT_FAILED', (e as Error).message);
    }
  });

  /** A3：删除条目（被 econ_prices/econ_field_links 引用 → 阻断），需 econ.edit */
  ipcMain.handle('econ:deleteItem', (_event, itemCode: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    const code = (typeof itemCode === 'string') ? itemCode.trim() : '';
    if (!code) return ipcErr('INVALID_PARAM', 'itemCode 不能为空');
    try {
      const db = getDatabase();
      const priceRef = db.prepare('SELECT COUNT(*) AS n FROM econ_prices WHERE item_code = ?').get(code) as { n: number };
      const linkRef = db.prepare('SELECT COUNT(*) AS n FROM econ_field_links WHERE item_code = ?').get(code) as { n: number };
      if (priceRef.n > 0 || linkRef.n > 0) {
        return ipcErr('IN_USE', `条目 ${code} 已被价格明细或字段绑定引用，无法删除（先解除引用）`);
      }
      const r = db.prepare('DELETE FROM econ_items WHERE item_code = ?').run(code);
      if (r.changes === 0) return ipcErr('NOT_FOUND', `条目 ${code} 不存在`);
      return ipcOk({ item_code: code, deleted: true });
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });

  /** A3：价格账套列表（激活账套优先），免 token */
  ipcMain.handle('econ:listBooks', () => {
    try {
      const db = getDatabase();
      const rows = db.prepare('SELECT * FROM econ_price_books ORDER BY is_active DESC, updated_at DESC').all();
      return ipcOk(rows);
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** GX-12：列出绕过「已审核换算」资格门的历史绑定，供管理员批量复核（只读）。 */
  ipcMain.handle('econ:listLegacyFieldLinks', () => {
    try {
      return ipcOk(economicCalcService.listLegacyFieldLinks());
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** A3：新建/更新账套（需 econ.edit）。is_active 由 activateBook 专管，此处不改。 */
  ipcMain.handle('econ:upsertBook', (_event, params: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { id?: unknown; name?: string; currency?: string; effective_from?: string; note?: string };
    const name = (typeof p.name === 'string') ? p.name.trim() : '';
    if (!name) return ipcErr('INVALID_PARAM', '账套名称不能为空');
    const currency = (typeof p.currency === 'string' && p.currency.trim()) ? p.currency.trim() : 'CNY';
    const effFrom = (typeof p.effective_from === 'string' && p.effective_from.trim()) ? p.effective_from.trim() : null;
    const note = (typeof p.note === 'string' && p.note.trim()) ? p.note.trim() : null;
    try {
      const db = getDatabase();
      const id = (p.id === undefined || p.id === null || p.id === '') ? null : parseInt(String(p.id), 10);
      if (id !== null && !isFinite(id)) return ipcErr('INVALID_PARAM', 'id 不合法');
      if (id !== null) {
        const r = db.prepare(`
          UPDATE econ_price_books SET name = ?, currency = ?, effective_from = ?, note = ?, updated_at = datetime('now')
           WHERE id = ?
        `).run(name, currency, effFrom, note, id);
        if (r.changes === 0) return ipcErr('NOT_FOUND', `账套 ${id} 不存在`);
        return ipcOk({ id });
      }
      const r = db.prepare(`
        INSERT INTO econ_price_books (name, currency, is_active, effective_from, note, updated_at)
             VALUES (?, ?, 0, ?, ?, datetime('now'))
      `).run(name, currency, effFrom, note);
      return ipcOk({ id: Number(r.lastInsertRowid) });
    } catch (e) {
      return ipcErr('UPSERT_FAILED', (e as Error).message);
    }
  });

  /** A3：激活账套（全局互斥，全表置 0 → 目标置 1），需 econ.edit */
  ipcMain.handle('econ:activateBook', (_event, bookId: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    const id = parseInt(String(bookId), 10);
    if (!isFinite(id)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
    try {
      const db = getDatabase();
      const exists = db.prepare('SELECT id FROM econ_price_books WHERE id = ?').get(id);
      if (!exists) return ipcErr('NOT_FOUND', `账套 ${id} 不存在`);
      const tx = db.transaction(() => {
        db.prepare('UPDATE econ_price_books SET is_active = 0 WHERE is_active = 1').run();
        db.prepare("UPDATE econ_price_books SET is_active = 1, updated_at = datetime('now') WHERE id = ?").run(id);
      });
      tx();
      return ipcOk({ id, is_active: 1 });
    } catch (e) {
      return ipcErr('ACTIVATE_FAILED', (e as Error).message);
    }
  });

  /** A3：删除账套（级联删其价格明细），需 econ.edit */
  ipcMain.handle('econ:deleteBook', (_event, bookId: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    const id = parseInt(String(bookId), 10);
    if (!isFinite(id)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
    try {
      const db = getDatabase();
      const tx = db.transaction(() => {
        db.prepare('DELETE FROM econ_prices WHERE book_id = ?').run(id);
        return db.prepare('DELETE FROM econ_price_books WHERE id = ?').run(id);
      });
      const r = tx();
      if (r.changes === 0) return ipcErr('NOT_FOUND', `账套 ${id} 不存在`);
      return ipcOk({ id, deleted: true });
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });

  /** A3：某账套价格明细（JOIN econ_items），免 token */
  ipcMain.handle('econ:listPrices', (_event, bookId: unknown) => {
    const id = parseInt(String(bookId), 10);
    if (!isFinite(id)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
    try {
      const db = getDatabase();
      const rows = db.prepare(`
        SELECT ep.book_id, ep.item_code, ep.unit_price, ep.effective_at,
               COALESCE(NULLIF(ep.unit, ''), ei.default_unit) AS unit,
               ei.name AS item_name, ei.item_type
          FROM econ_prices ep
     LEFT JOIN econ_items ei ON ei.item_code = ep.item_code
         WHERE ep.book_id = ?
      ORDER BY ei.item_type, ei.name
      `).all(id);
      return ipcOk(rows);
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** A3：新建/更新单价（需 econ.edit）。unit_price 属 C 级机密。 */
  ipcMain.handle('econ:upsertPrice', (_event, params: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { book_id?: unknown; item_code?: string; unit_price?: unknown; unit?: string; effective_at?: string };
    const bookId = parseInt(String(p.book_id), 10);
    if (!isFinite(bookId)) return ipcErr('INVALID_PARAM', 'book_id 不合法');
    const code = (typeof p.item_code === 'string') ? p.item_code.trim() : '';
    if (!code) return ipcErr('INVALID_PARAM', 'item_code 不能为空');
    const price = parseFloat(String(p.unit_price));
    if (!isFinite(price)) return ipcErr('INVALID_PARAM', '单价必须是有效数字');
    const unit = (typeof p.unit === 'string' && p.unit.trim()) ? p.unit.trim() : null;
    const effectiveAt = (typeof p.effective_at === 'string' && p.effective_at.trim()) ? p.effective_at.trim() : new Date().toISOString();
    try {
      const db = getDatabase();
      const bookOk = db.prepare('SELECT id FROM econ_price_books WHERE id = ?').get(bookId);
      if (!bookOk) return ipcErr('NOT_FOUND', `账套 ${bookId} 不存在`);
      const itemOk = db.prepare('SELECT item_code FROM econ_items WHERE item_code = ?').get(code);
      if (!itemOk) return ipcErr('NOT_FOUND', `条目 ${code} 不存在（请先在条目目录创建）`);
      db.prepare(`
        INSERT INTO econ_prices (book_id, item_code, unit_price, unit, effective_at)
             VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(book_id, item_code,effective_at) DO UPDATE SET
             unit_price = excluded.unit_price, unit = excluded.unit
      `).run(bookId, code, price, unit, effectiveAt);
      return ipcOk({ book_id: bookId, item_code: code });
    } catch (e) {
      return ipcErr('UPSERT_FAILED', (e as Error).message);
    }
  });

  /** A3：删除单价，需 econ.edit */
  ipcMain.handle('econ:deletePrice', (_event, bookId: unknown, itemCode: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    const id = parseInt(String(bookId), 10);
    const code = (typeof itemCode === 'string') ? itemCode.trim() : '';
    if (!isFinite(id) || !code) return ipcErr('INVALID_PARAM', '参数不合法');
    try {
      const db = getDatabase();
      const r = db.prepare('DELETE FROM econ_prices WHERE book_id = ? AND item_code = ?').run(id, code);
      if (r.changes === 0) return ipcErr('NOT_FOUND', '价格记录不存在');
      return ipcOk({ book_id: id, item_code: code, deleted: true });
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });

  // ══════════════════════════════════════════════════════════════════════════
  // A8 · 碳排与绿色工厂核算。能耗量来自 A2 energy_lines；碳因子写需 econ.edit。
  // ══════════════════════════════════════════════════════════════════════════

  ipcMain.handle('econ:listCarbonFactors', () => {
    try {
      return ipcOk(carbonAccountingService.listFactors());
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('econ:upsertCarbonFactor', (_event, params: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    try {
      return ipcOk(carbonAccountingService.upsertFactor(params as {
        energy_type?: string;
        factor_kgco2_per_unit?: unknown;
        unit?: string;
        source?: string | null;
      }));
    } catch (e) {
      return ipcErr('UPSERT_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('econ:deleteCarbonFactor', (_event, energyType: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    const key = (typeof energyType === 'string') ? energyType.trim() : '';
    if (!key) return ipcErr('INVALID_PARAM', 'energy_type 不能为空');
    try {
      return ipcOk(carbonAccountingService.deleteFactor(key));
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('econ:carbonTask', (_event, taskId: unknown, bookId?: unknown) => {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    const bid = (bookId === undefined || bookId === null || bookId === '') ? undefined : parseInt(String(bookId), 10);
    if (bid !== undefined && !isFinite(bid)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
    ctx.assertEntityAccess('task', tid, 'read');
    try {
      return ipcOk(carbonAccountingService.carbonForTask(tid, bid));
    } catch (e) {
      return ipcErr('CARBON_FAILED', (e as Error).message);
    }
  });

  /** A3：字段↔条目绑定列表（JOIN field_dictionary 取 field_name），免 token */
  ipcMain.handle('econ:listFieldLinks', () => {
    try {
      const db = getDatabase();
      const rows = db.prepare(`
        SELECT efl.field_code, efl.item_code, efl.link_role, efl.required_for_formal_calc, efl.measurement_role, efl.pricing_eligibility, efl.formula_id, efl.updated_at,
               fd.field_name, fd.unit AS field_unit,
               ei.name AS item_name, ei.item_type
          FROM econ_field_links efl
     LEFT JOIN field_dictionary fd ON fd.field_code = efl.field_code
     LEFT JOIN econ_items ei ON ei.item_code = efl.item_code
      ORDER BY efl.updated_at DESC
      `).all();
      return ipcOk(rows);
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** A3：新建/更新字段绑定（需 econ.edit）。field_code 沿用铁律#8 全局唯一。 */
  ipcMain.handle('econ:upsertFieldLink', (_event, params: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { field_code?: string; item_code?: string; link_role?: string; required_for_formal_calc?: unknown; measurement_role?: string; pricing_eligibility?: string; formula_id?: string | null };
    const fc = (typeof p.field_code === 'string') ? p.field_code.trim() : '';
    if (!fc) return ipcErr('INVALID_PARAM', 'field_code 不能为空');
    const code = (typeof p.item_code === 'string') ? p.item_code.trim() : '';
    if (!code) return ipcErr('INVALID_PARAM', 'item_code 不能为空');
    const role = (p.link_role === 'output') ? 'output' : 'consume';
    const required = p.required_for_formal_calc === false || p.required_for_formal_calc === 0 || p.required_for_formal_calc === '0' ? 0 : 1;
    const measurementRole = p.measurement_role === 'quantity' ? 'quantity' : 'unreviewed';
    const eligibility = p.pricing_eligibility === 'approved_conversion' ? 'approved_conversion' : (p.pricing_eligibility === 'direct' ? 'direct' : 'blocked');
    const formulaId = typeof p.formula_id === 'string' && p.formula_id.trim() ? p.formula_id.trim() : null;
    if (measurementRole !== 'quantity' || eligibility === 'blocked') return ipcErr('INVALID_PARAM', '正式计价绑定必须选择数量角色和已审核计价资格');
    try {
      const db = getDatabase();
      const itemOk = db.prepare('SELECT item_code FROM econ_items WHERE item_code = ?').get(code);
      if (!itemOk) return ipcErr('NOT_FOUND', `条目 ${code} 不存在`);
      if (eligibility === 'approved_conversion') {
        if (!formulaId) return ipcErr('INVALID_PARAM', '已审核换算绑定必须选择 Approved 转换公式');
        const formula = db.prepare(`SELECT input_schema_json,validation_status FROM conversion_formulas WHERE id=?`).get(formulaId) as { input_schema_json: string; validation_status: string } | undefined;
        if (!formula || formula.validation_status !== 'APPROVED') return ipcErr('INVALID_PARAM', '转换公式不存在或尚未 Approved');
        const schema = JSON.parse(formula.input_schema_json) as Record<string, unknown>;
        if (!Object.prototype.hasOwnProperty.call(schema, fc)) return ipcErr('INVALID_PARAM', '转换公式输入模式未声明当前 field_code');
      }
      db.prepare(`
        INSERT INTO econ_field_links (field_code, item_code, link_role, required_for_formal_calc, measurement_role, pricing_eligibility, formula_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(field_code) DO UPDATE SET
             item_code = excluded.item_code, link_role = excluded.link_role,
             required_for_formal_calc = excluded.required_for_formal_calc, measurement_role = excluded.measurement_role, pricing_eligibility = excluded.pricing_eligibility,
             formula_id = excluded.formula_id,
             updated_at = excluded.updated_at
      `).run(fc, code, role, required, measurementRole, eligibility, eligibility === 'approved_conversion' ? formulaId : null);
      return ipcOk({ field_code: fc });
    } catch (e) {
      return ipcErr('UPSERT_FAILED', (e as Error).message);
    }
  });

  /** A3：删除字段绑定，需 econ.edit */
  ipcMain.handle('econ:deleteFieldLink', (_event, fieldCode: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    const fc = (typeof fieldCode === 'string') ? fieldCode.trim() : '';
    if (!fc) return ipcErr('INVALID_PARAM', 'fieldCode 不能为空');
    try {
      const db = getDatabase();
      const r = db.prepare('DELETE FROM econ_field_links WHERE field_code = ?').run(fc);
      if (r.changes === 0) return ipcErr('NOT_FOUND', `字段绑定 ${fc} 不存在`);
      return ipcOk({ field_code: fc, deleted: true });
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });

  /** C3：AI 建议经济影响边际估算（只读，本地计算，免 token） */
  ipcMain.handle('econ:marginalImpact', (_event, recommendationId: unknown) => {
    const rid = parseInt(String(recommendationId), 10);
    if (!isFinite(rid)) return ipcErr('INVALID_PARAM', 'recommendationId 不合法');
    ctx.assertEntityAccess('recommendation', rid, 'read');
    try {
      return ipcOk(economicCalcService.marginalImpact(rid));
    } catch (e) {
      return ipcErr('CALC_FAILED', (e as Error).message);
    }
  });

  /** O3#6：利润不确定性蒙特卡洛传播（P10–P90 利润区间，只读本地计算，免 token） */
  ipcMain.handle('econ:marginalImpactDistribution', (_event, recommendationId: unknown, opts?: unknown) => {
    const rid = parseInt(String(recommendationId), 10);
    if (!isFinite(rid)) return ipcErr('INVALID_PARAM', 'recommendationId 不合法');
    const o = (opts && typeof opts === 'object') ? opts as { samples?: number; seed?: number } : undefined;
    ctx.assertEntityAccess('recommendation', rid, 'execute');
    try {
      return ipcOk(economicCalcService.marginalImpactDistribution(rid, o));
    } catch (e) {
      return ipcErr('CALC_FAILED', (e as Error).message);
    }
  });

  /** A4：What-if 利润推演（只读本地计算 + predictEphemeral，不落库，免 token） */
  ipcMain.handle('econ:whatif', async (_event, input: unknown) => {
    if (!input || typeof input !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const taskId = parseInt(String((input as { taskId?: unknown }).taskId), 10);
    if (!Number.isFinite(taskId) || taskId <= 0) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    ctx.assertEntityAccess('task', taskId, 'execute');
    if (!whatIfLimiter.tryRemoveTokens(1)) return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '高成本 What-if 请求过于频繁，请稍后重试');
    const rawOverrides = (input as { overrides?: unknown }).overrides;
    if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides) || Object.keys(rawOverrides).length > 100) return ipcErr('INVALID_PARAM', 'overrides 必须是不超过 100 项的对象');
    if (!Object.values(rawOverrides as Record<string, unknown>).every(v => typeof v === 'number' && Number.isFinite(v))) return ipcErr('INVALID_PARAM', 'overrides 含非法数值');
    try {
      const result = await whatIfService.run(input as { taskId: number; overrides: Record<string, number>; bookId?: number });
      // 生产结果总会包含 newEcon；保留测试/兼容 adapter 的最小 DTO，不能因此改变 IPC 成功语义。
      if (result.newEcon && typeof result.newEcon.status === 'string') result.formal_status = result.newEcon.status;
      return ipcOk(result);
    } catch (e) {
      return ipcErr('WHATIF_FAILED', (e as Error).message);
    }
  });
  ipcMain.handle('econ:saveWhatif', async (_event, input: unknown, token?: string) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return ipcErr('INVALID_PARAM', '参数不合法');
    const taskId = parseInt(String((input as { taskId?: unknown }).taskId), 10);
    if (!Number.isFinite(taskId) || taskId <= 0) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    ctx.assertEntityAccess('task', taskId, 'write');
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    try { return ipcOk(await whatIfService.saveRun(input as Parameters<typeof whatIfService.saveRun>[0])); }
    catch (e) { return ipcErr('SAVE_WHATIF_FAILED', (e as Error).message); }
  });
  /** R2：派生重放始终新建 What-if run + manifest，不能覆盖历史签封证据。 */
  ipcMain.handle('econ:replayWhatif', async (_event, sourceManifestId: unknown, token?: string) => {
    const id = parseInt(String(sourceManifestId), 10);
    if (!Number.isFinite(id) || id <= 0) return ipcErr('INVALID_PARAM', 'sourceManifestId 不合法');
    ctx.assertEntityAccess('run_manifest', id, 'execute');
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    try { return ipcOk(await whatIfService.replaySavedRun(id)); }
    catch (e) { return ipcErr('REPLAY_WHATIF_FAILED', (e as Error).message); }
  });

  /** A4：What-if 可调字段与滑杆范围（只读，前端不构造六层包） */
  ipcMain.handle('econ:whatifFields', (_event, taskId: unknown) => {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    ctx.assertEntityAccess('task', tid, 'read');
    try {
      return ipcOk(whatIfService.listAdjustableFields(tid));
    } catch (e) {
      return ipcErr('WHATIF_FIELDS_FAILED', (e as Error).message);
    }
  });

  /** A5：候选原料列表（只读，免 token；itemCode 为空时返回全部候选） */
  ipcMain.handle('econ:listAlternatives', (_event, itemCode?: unknown) => {
    const code = typeof itemCode === 'string' && itemCode.trim() ? itemCode.trim() : undefined;
    try {
      return ipcOk(materialSubstitutionService.listAlternatives(code));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** A5：新建/更新候选原料（需 econ.edit；unit_price 属 C 级机密） */
  ipcMain.handle('econ:upsertAlternative', (_event, params: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    try {
      return ipcOk(materialSubstitutionService.upsertAlternative(params as {
        id?: number;
        item_code: string;
        alt_name: string;
        unit_price: number;
        quality_json?: string | Record<string, unknown> | null;
        note?: string | null;
      }));
    } catch (e) {
      return ipcErr('UPSERT_FAILED', (e as Error).message);
    }
  });

  /** A5：删除候选原料（需 econ.edit） */
  ipcMain.handle('econ:deleteAlternative', (_event, alternativeId: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    const id = parseInt(String(alternativeId), 10);
    if (!isFinite(id)) return ipcErr('INVALID_PARAM', 'alternativeId 不合法');
    try {
      return ipcOk(materialSubstitutionService.deleteAlternative(id));
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });

  /** A5：原料替代经济评估（只读本地计算 + A4 predictEphemeral，不落库，免 token） */
  ipcMain.handle('econ:evaluateAlternative', async (_event, taskId: unknown, alternativeId: unknown, bookId?: unknown) => {
    const tid = parseInt(String(taskId), 10);
    const aid = parseInt(String(alternativeId), 10);
    if (!isFinite(tid) || !isFinite(aid)) return ipcErr('INVALID_PARAM', '参数不合法');
    const bid = (bookId === undefined || bookId === null || bookId === '') ? undefined : parseInt(String(bookId), 10);
    if (bid !== undefined && !isFinite(bid)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
    ctx.assertEntityAccess('task', tid, 'execute');
    try {
      return ipcOk(await materialSubstitutionService.evaluate(tid, aid, bid));
    } catch (e) {
      return ipcErr('EVALUATE_FAILED', (e as Error).message);
    }
  });

  /** A2/A1：任务经济核算（只读，本地，免 token） */
  ipcMain.handle('econ:calcTask', (_event, taskId: unknown, bookId?: unknown) => {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    const bid = (bookId === undefined || bookId === null || bookId === '') ? undefined : parseInt(String(bookId), 10);
    if (bid !== undefined && !isFinite(bid)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
    ctx.assertEntityAccess('task', tid, 'read');
    try {
      return ipcOk(economicCalcService.calcForTask(tid, bid));
    } catch (e) {
      return ipcErr('CALC_FAILED', (e as Error).message);
    }
  });

  /** A2：能耗成本按装置区聚合（只读，免 token） */
  ipcMain.handle('econ:energyByArea', (_event, taskId: unknown, bookId?: unknown) => {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    const bid = (bookId === undefined || bookId === null || bookId === '') ? undefined : parseInt(String(bookId), 10);
    if (bid !== undefined && !isFinite(bid)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
    ctx.assertEntityAccess('task', tid, 'read');
    try {
      return ipcOk(economicCalcService.energyByArea(tid, bid));
    } catch (e) {
      return ipcErr('CALC_FAILED', (e as Error).message);
    }
  });

  /** C4：黄金批次经济列（只读动态计算，免 token；不写回 golden_batches） */
  ipcMain.handle('econ:goldenEconRows', (_event, bookId?: unknown) => {
    const bid = (bookId === undefined || bookId === null || bookId === '') ? undefined : parseInt(String(bookId), 10);
    if (bid !== undefined && !isFinite(bid)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
    try {
      const rows = economicCalcService.goldenEconRows(bid);
      const actor = ctx.currentUser();
      if (actor.role === 'admin') return ipcOk(rows);
      const ownedTaskIds = new Set((getDatabase().prepare(
        'SELECT id FROM analysis_tasks WHERE creator_user_id = ?',
      ).all(actor.id) as Array<{ id: number }>).map((row) => Number(row.id)));
      const owned = rows.filter((row) => ownedTaskIds.has(Number(row.task_id)));
      return ipcOk(owned);
    } catch (e) {
      return ipcErr('GOLDEN_ECON_FAILED', (e as Error).message);
    }
  });

  /** C5：设备健康经济损失诊断（只读本地估算，免 token；缺数据返回 null 不臆测） */
  ipcMain.handle('econ:equipmentLoss', (_event, taskId: unknown) => {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    ctx.assertEntityAccess('task', tid, 'read');
    try {
      return ipcOk(equipmentLossService.estimateForTask(tid));
    } catch (e) {
      return ipcErr('EQUIPMENT_LOSS_FAILED', (e as Error).message);
    }
  });

  /** C5：单节点设备健康经济损失诊断（只读本地估算，免 token） */
  ipcMain.handle('econ:equipmentLossNode', (_event, taskId: unknown, nodeId: unknown) => {
    const tid = parseInt(String(taskId), 10);
    const nid = (typeof nodeId === 'string') ? nodeId.trim() : '';
    if (!isFinite(tid) || !nid) return ipcErr('INVALID_PARAM', '参数不合法');
    ctx.assertEntityAccess('task', tid, 'read');
    const relation = getDatabase().prepare(`
      SELECT t.process_code AS task_process_code, n.process_code AS node_process_code
        FROM analysis_tasks t
        JOIN cp_graph_nodes n ON n.node_id = ? AND n.is_active = 1
       WHERE t.id = ?
    `).get(nid, tid) as { task_process_code: string | null; node_process_code: string | null } | undefined;
    if (!relation) return ipcErr('ENTITY_NOT_FOUND', '任务或图谱节点不存在');
    if (!relation.task_process_code || !relation.node_process_code || relation.task_process_code !== relation.node_process_code) {
      return ipcErr('ENTITY_ACCESS_DENIED', '图谱节点不属于当前任务工艺');
    }
    try {
      return ipcOk(equipmentLossService.estimateForNode(tid, nid));
    } catch (e) {
      return ipcErr('EQUIPMENT_LOSS_FAILED', (e as Error).message);
    }
  });

  /** A1：保存一次经济核算快照（写本地库，需 econ.edit token） */
  ipcMain.handle('econ:snapshot', (_event, taskId: unknown, bookId?: unknown, token?: string) => {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    const bid = (bookId === undefined || bookId === null || bookId === '') ? undefined : parseInt(String(bookId), 10);
    if (bid !== undefined && !isFinite(bid)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
    ctx.assertEntityAccess('task', tid, 'write');
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    try {
      return ipcOk(economicCalcService.snapshot(tid, bid));
    } catch (e) {
      return ipcErr('SNAPSHOT_FAILED', (e as Error).message);
    }
  });

  /** A1：查询任务经济核算快照（只读，免 token） */
  ipcMain.handle('econ:listSnapshots', (_event, taskId: unknown, limit?: unknown) => {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    const lim = (limit === undefined || limit === null || limit === '') ? undefined : parseInt(String(limit), 10);
    if (lim !== undefined && !isFinite(lim)) return ipcErr('INVALID_PARAM', 'limit 不合法');
    ctx.assertEntityAccess('task', tid, 'read');
    try {
      return ipcOk(economicCalcService.listSnapshots(tid, lim));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** V6.0 J2：三账分离的最小批次核算；写需 econ.edit，ACTUAL 只接受已绑批次任务。 */
  ipcMain.handle('econ:createBatchRun', (_event, input: unknown, token?: string) => {
    const parsed = parseIpcInput(BatchRunInputSchema, input); if (!parsed.ok) return parsed.result;
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    ctx.assertEntityAccess('task', parsed.data.task_id, 'write');
    try {
      return ipcOk(batchEconomicAccountingService.create({ task_id: parsed.data.task_id, calculation_type: parsed.data.calculation_type as EconomicCalculationType, price_book_id: parsed.data.price_book_id, overrides: parsed.data.overrides }));
    } catch (e) {
      return ipcErr('BATCH_ECON_CREATE_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('econ:listBatchRuns', (_event, taskId: unknown) => {
    const parsed = parseIpcInput(BatchRunListSchema, taskId); if (!parsed.ok) return parsed.result;
    ctx.assertEntityAccess('task', parsed.data, 'read');
    try { return ipcOk(batchEconomicAccountingService.listForTask(parsed.data)); }
    catch (e) { return ipcErr('BATCH_ECON_LIST_FAILED', (e as Error).message); }
  });

  /** V6.2 I7：写入预计机会、生产实绩或财务确认结果；三层共享既有经济运行事实。 */
  ipcMain.handle('econ:recordResultLayer', (_event, input: unknown, token?: string) => {
    const parsed = parseIpcInput(EconomicResultSchema, input); if (!parsed.ok) return parsed.result;
    const authErr = requireEconToken(token); if (authErr) return authErr;
    ctx.assertEntityAccess('task', parsed.data.task_id, 'write');
    try {
      const actor = ctx.actor();
      return ipcOk(economicResultService.record(parsed.data as EconomicResultInput, actor.name));
    } catch (error) {
      if (error instanceof EconomicResultError) return ipcErr(error.errorCode, error.message);
      throw error;
    }
  });

  ipcMain.handle('econ:listResultLayers', (_event, taskId: unknown) => {
    const parsed = parseIpcInput(BatchRunListSchema, taskId); if (!parsed.ok) return parsed.result;
    ctx.assertEntityAccess('task', parsed.data, 'read');
    try { return ipcOk(economicResultService.listForTask(parsed.data)); }
    catch (error) {
      if (error instanceof EconomicResultError) return ipcErr(error.errorCode, error.message);
      throw error;
    }
  });

  /** V6.0 J3：明细追溯为只读，不补造血缘；数量/价格/公式/封签均原样返回。 */
  ipcMain.handle('econ:getBatchRunTrace', (_event, runId: unknown) => {
    const parsed = parseIpcInput(EconomicRunTraceSchema, runId); if (!parsed.ok) return parsed.result;
    try {
      const taskId = economicTraceabilityService.taskIdForRun(parsed.data);
      if (taskId == null) return ipcErr('NOT_FOUND', '经济运行不存在');
      ctx.assertEntityAccess('task', taskId, 'read');
      return ipcOk(economicTraceabilityService.getRunTrace(parsed.data, ctx.currentUser().role === 'admin'));
    }
    catch (e) { return ipcErr('BATCH_ECON_TRACE_FAILED', (e as Error).message); }
  });

  /** J3：公式注册是经济写操作；AST 在 service 内按唯一白名单验证。 */
  ipcMain.handle('econ:registerConversionFormula', (_event, input: unknown, token?: string) => {
    const parsed = parseIpcInput(ConversionFormulaSchema, input); if (!parsed.ok) return parsed.result;
    const authErr = requireEconToken(token); if (authErr) return authErr;
    try {
      const actor = ctx.actor();
      return ipcOk(economicTraceabilityService.registerFormula({ ...parsed.data, expression: parsed.data.expression! }, { userId: actor.userId, name: actor.name }));
    }
    catch (e) { return ipcErr('CONVERSION_FORMULA_REGISTER_FAILED', (e as Error).message); }
  });

  ipcMain.handle('econ:approveConversionFormula', (_event, input: unknown, token?: string) => {
    const parsed = parseIpcInput(ApproveFormulaSchema, input); if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      capabilityManager.verify(token || '', 'econ.formula.approve');
      const actor = ctx.actor();
      return ipcOk(economicTraceabilityService.approveFormula(parsed.data.formula_id, parsed.data.reason, { userId: actor.userId, name: actor.name }));
    } catch (e) { return ipcErr('CONVERSION_FORMULA_APPROVE_FAILED', (e as Error).message); }
  });

  ipcMain.handle('econ:evaluateConversionFormula', (_event, input: unknown) => {
    const parsed = parseIpcInput(EvaluateFormulaSchema, input); if (!parsed.ok) return parsed.result;
    try { return ipcOk(economicTraceabilityService.evaluateFormula(parsed.data.formula_id, parsed.data.values)); }
    catch (e) { return ipcErr('CONVERSION_FORMULA_EVALUATE_FAILED', (e as Error).message); }
  });

  /** V6.0 J4：只读反推；不写价格、不生成平行账，缺少真实且量纲有效的输入时显式返回声明。 */
  ipcMain.handle('econ:breakEvenPurchasePrice', (_event, input: unknown) => {
    const parsed = parseIpcInput(BreakEvenPurchasePriceSchema, input); if (!parsed.ok) return parsed.result;
    ctx.assertEntityAccess('task', parsed.data.task_id, 'read');
    try { return ipcOk(breakEvenPurchasePriceService.evaluate(parsed.data)); }
    catch (e) { return ipcErr('BREAK_EVEN_CALC_FAILED', (e as Error).message); }
  });

  /**
   * A6/A7：提交经济寻优（异步 job）。系数取自本地 field_economics（C 级，仅发 localhost ML），
   * 进度/结果/取消复用现有 ml:reverseInferStatus / ml:reverseInferCancel。
   */
  ipcMain.handle('econ:optimizeSubmit', async (_event, params: unknown) => {
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as {
      process_code?: string; sense?: string; targetMetric?: string;
      constraints?: Record<string, [number, number]>; numPareto?: unknown;
    };
    const processCode = (typeof p.process_code === 'string') ? p.process_code.trim() : '';
    if (!processCode) return ipcErr('INVALID_PARAM', '未指定工艺（process_code），经济寻优已阻断');
    const metric = p.targetMetric;
    if (metric !== 'profit' && metric !== 'energy' && metric !== 'cost') {
      return ipcErr('INVALID_PARAM', 'targetMetric 必须是 profit / energy / cost');
    }
    const opts: EconOptimizeOptions = {
      targetMetric: metric,
      sense: p.sense === 'minimize' ? 'minimize' : (p.sense === 'maximize' ? 'maximize' : undefined),
      numPareto: p.numPareto !== undefined ? parseInt(String(p.numPareto), 10) : undefined,
    };
    if (p.constraints && typeof p.constraints === 'object') {
      const cons: Record<string, [number, number]> = {};
      for (const [fc, range] of Object.entries(p.constraints)) {
        if (!Array.isArray(range) || range.length !== 2) continue;
        const lo = parseFloat(String(range[0]));
        const hi = parseFloat(String(range[1]));
        if (isFinite(lo) && isFinite(hi) && lo < hi) cons[fc] = [lo, hi];
      }
      if (Object.keys(cons).length > 0) opts.constraints = cons;
    }
    try {
      const res = await econOptimizerService.optimizeEconomic(processCode, opts);
      if (!res.ok) return ipcErr('OPTIMIZE_FAILED', res.error || '提交经济寻优失败');
      return ipcOk({ job_id: res.job_id });
    } catch (e) {
      return ipcErr('OPTIMIZE_FAILED', (e as Error).message);
    }
  });

  /**
   * G3：边际经济系数自动推导（ML 敏感度 × 产品单价 → field_economics）。
   * 写 op econ.edit（deriveFieldEconomics 会写 field_economics）。
   *   - process_code 为空 → P1 安全门阻断（不调 ML）。
   *   - ML 离线 / 无任务 / 无产品定价 → 服务层返回 available:false + warnings（正常业务结果，非错误 → ipcOk）。
   *   - **绝不覆盖 note 非 'auto:' 前缀的人工/专家行**（专家修正优先）——由服务层保证，见 skipped_manual。
   * ⚠ 与既有 economics:*（H4 手填系数，graph.edit）并存：本 handler 走 econ.edit，
   *   前端「一键推导」按钮须独立取 econ.edit token（不复用工艺组态中心页缓存的 graph.edit）。
   */
  ipcMain.handle('econ:deriveCoefficients', async (_event, params: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    const p = (params && typeof params === 'object') ? params as { process_code?: string } : {};
    const processCode = (typeof p.process_code === 'string') ? p.process_code.trim() : '';
    if (!processCode) return ipcErr('INVALID_PARAM', '未指定工艺（process_code），系数推导已阻断');
    try {
      const res = await fieldEconomicsDerivationService.deriveFieldEconomics(processCode);
      return ipcOk(res);
    } catch (e) {
      return ipcErr('DERIVE_FAILED', (e as Error).message);
    }
  });

  /**
   * G2：快速账套建立（5 个价出毛利估算）
   * 写 op econ.edit。建/更新名称='快速账套（估算）' 的账套，
   * 按目标 process_code（或 task_id 解析出的 process_code）范围内的 econ_field_links 自动分配价格：
   *   product(item_type=product) → product_price
   *   原料(item_type=raw)        → main_raw_price
   *   电(energy,unit=kWh)        → electricity_price
   *   气(energy,unit=Nm3/m3)    → gas_price（可选）
   *   蒸汽/其他能源              → steam_price
   * 未被 5 个输入价覆盖的目标工艺条目，回退查同 item_code 的既有本地价格写入，
   * 并纳入 gaps 清单（source=existing_default/missing，不再伪称 pack_default）。
   * 返回 { book_id, book_name, process_code, prices, gaps }
   * 注：不自动激活账套，由前端调 econ:activateBook 完成激活。
   */
  ipcMain.handle('econ:quickSetup', (_event, params: unknown, token?: string) => {
    if (!params || typeof params !== 'object') {
      const authErr = requireEconToken(token);
      if (authErr) return authErr;
      return ipcErr('INVALID_PARAM', '参数不合法');
    }

    const p = params as {
      process_code?: unknown;
      task_id?: unknown;
      product_price?: unknown;
      main_raw_price?: unknown;
      electricity_price?: unknown;
      steam_price?: unknown;
      gas_price?: unknown;
    };

    const hasTaskId = p.task_id !== undefined && p.task_id !== null && p.task_id !== '';
    const taskId = hasTaskId ? parseInt(String(p.task_id), 10) : null;
    if (hasTaskId && (!Number.isFinite(taskId) || taskId! <= 0)) return ipcErr('INVALID_PARAM', 'task_id 不合法');
    if (taskId !== null) ctx.assertEntityAccess('task', taskId, 'read');
    const authErr = requireEconToken(token);
    if (authErr) return authErr;

    const productPrice     = parseFloat(String(p.product_price));
    const mainRawPrice     = parseFloat(String(p.main_raw_price));
    const electricityPrice = parseFloat(String(p.electricity_price));
    const steamPrice       = parseFloat(String(p.steam_price));
    const gasPrice = (p.gas_price !== undefined && p.gas_price !== null && p.gas_price !== '')
      ? parseFloat(String(p.gas_price)) : null;

    if (!isFinite(productPrice)     || productPrice < 0)     return ipcErr('INVALID_PARAM', '产品单价必须是非负数');
    if (!isFinite(mainRawPrice)     || mainRawPrice < 0)     return ipcErr('INVALID_PARAM', '主原料单价必须是非负数');
    if (!isFinite(electricityPrice) || electricityPrice < 0) return ipcErr('INVALID_PARAM', '电价必须是非负数');
    if (!isFinite(steamPrice)       || steamPrice < 0)       return ipcErr('INVALID_PARAM', '蒸汽价格必须是非负数');
    if (gasPrice !== null && (!isFinite(gasPrice) || gasPrice < 0)) return ipcErr('INVALID_PARAM', '燃料气价格必须是非负数');

    try {
      const db = getDatabase();
      let processCode = (typeof p.process_code === 'string') ? p.process_code.trim() : '';
      if (!processCode && taskId !== null) {
        const row = db.prepare('SELECT process_code FROM analysis_tasks WHERE id = ?').get(taskId) as { process_code: string | null } | undefined;
        processCode = (row?.process_code || '').trim();
      }
      if (!processCode) return ipcErr('INVALID_PARAM', '未指定工艺（process_code），快速账套建立已阻断');

      const result = quickSetupForProcess({
        process_code: processCode,
        product_price: productPrice,
        main_raw_price: mainRawPrice,
        electricity_price: electricityPrice,
        steam_price: steamPrice,
        gas_price: gasPrice,
      });
      return ipcOk(result);
    } catch (e) {
      return ipcErr('SETUP_FAILED', (e as Error).message);
    }
  });
}
