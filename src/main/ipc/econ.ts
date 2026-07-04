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
import { IpcContext } from '../ipc-context';
import { getDatabase } from '../database';
import { capabilityManager } from '../ipc-capabilities';
import { economicCalcService } from '../../services/economic-calc-service';
import { econOptimizerService, EconOptimizeOptions } from '../../services/econ-optimizer-service';
import { whatIfService } from '../../services/whatif-service';
import { materialSubstitutionService } from '../../services/material-substitution-service';
import { carbonAccountingService } from '../../services/carbon-accounting-service';
import { equipmentLossService } from '../../services/equipment-loss-service';
import { ipcOk, ipcErr } from '../ipc-result';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerEconHandlers(_ctx: IpcContext): void {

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
        SELECT ep.book_id, ep.item_code, ep.unit_price,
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
    const p = params as { book_id?: unknown; item_code?: string; unit_price?: unknown; unit?: string };
    const bookId = parseInt(String(p.book_id), 10);
    if (!isFinite(bookId)) return ipcErr('INVALID_PARAM', 'book_id 不合法');
    const code = (typeof p.item_code === 'string') ? p.item_code.trim() : '';
    if (!code) return ipcErr('INVALID_PARAM', 'item_code 不能为空');
    const price = parseFloat(String(p.unit_price));
    if (!isFinite(price)) return ipcErr('INVALID_PARAM', '单价必须是有效数字');
    const unit = (typeof p.unit === 'string' && p.unit.trim()) ? p.unit.trim() : null;
    try {
      const db = getDatabase();
      const bookOk = db.prepare('SELECT id FROM econ_price_books WHERE id = ?').get(bookId);
      if (!bookOk) return ipcErr('NOT_FOUND', `账套 ${bookId} 不存在`);
      const itemOk = db.prepare('SELECT item_code FROM econ_items WHERE item_code = ?').get(code);
      if (!itemOk) return ipcErr('NOT_FOUND', `条目 ${code} 不存在（请先在条目目录创建）`);
      db.prepare(`
        INSERT INTO econ_prices (book_id, item_code, unit_price, unit)
             VALUES (?, ?, ?, ?)
        ON CONFLICT(book_id, item_code) DO UPDATE SET
             unit_price = excluded.unit_price, unit = excluded.unit
      `).run(bookId, code, price, unit);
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
        SELECT efl.field_code, efl.item_code, efl.link_role, efl.updated_at,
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
    const p = params as { field_code?: string; item_code?: string; link_role?: string };
    const fc = (typeof p.field_code === 'string') ? p.field_code.trim() : '';
    if (!fc) return ipcErr('INVALID_PARAM', 'field_code 不能为空');
    const code = (typeof p.item_code === 'string') ? p.item_code.trim() : '';
    if (!code) return ipcErr('INVALID_PARAM', 'item_code 不能为空');
    const role = (p.link_role === 'output') ? 'output' : 'consume';
    try {
      const db = getDatabase();
      const itemOk = db.prepare('SELECT item_code FROM econ_items WHERE item_code = ?').get(code);
      if (!itemOk) return ipcErr('NOT_FOUND', `条目 ${code} 不存在`);
      db.prepare(`
        INSERT INTO econ_field_links (field_code, item_code, link_role, updated_at)
             VALUES (?, ?, ?, datetime('now'))
        ON CONFLICT(field_code) DO UPDATE SET
             item_code = excluded.item_code, link_role = excluded.link_role,
             updated_at = excluded.updated_at
      `).run(fc, code, role);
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
    try {
      return ipcOk(economicCalcService.marginalImpactDistribution(rid, o));
    } catch (e) {
      return ipcErr('CALC_FAILED', (e as Error).message);
    }
  });

  /** A4：What-if 利润推演（只读本地计算 + predictEphemeral，不落库，免 token） */
  ipcMain.handle('econ:whatif', async (_event, input: unknown) => {
    if (!input || typeof input !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    try {
      return ipcOk(await whatIfService.run(input as { taskId: number; overrides: Record<string, number>; bookId?: number }));
    } catch (e) {
      return ipcErr('WHATIF_FAILED', (e as Error).message);
    }
  });

  /** A4：What-if 可调字段与滑杆范围（只读，前端不构造六层包） */
  ipcMain.handle('econ:whatifFields', (_event, taskId: unknown) => {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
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
      return ipcOk(economicCalcService.goldenEconRows(bid));
    } catch (e) {
      return ipcErr('GOLDEN_ECON_FAILED', (e as Error).message);
    }
  });

  /** C5：设备健康经济损失诊断（只读本地估算，免 token；缺数据返回 null 不臆测） */
  ipcMain.handle('econ:equipmentLoss', (_event, taskId: unknown) => {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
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
    try {
      return ipcOk(equipmentLossService.estimateForNode(tid, nid));
    } catch (e) {
      return ipcErr('EQUIPMENT_LOSS_FAILED', (e as Error).message);
    }
  });

  /** A1：保存一次经济核算快照（写本地库，需 econ.edit token） */
  ipcMain.handle('econ:snapshot', (_event, taskId: unknown, bookId?: unknown, token?: string) => {
    const authErr = requireEconToken(token);
    if (authErr) return authErr;
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    const bid = (bookId === undefined || bookId === null || bookId === '') ? undefined : parseInt(String(bookId), 10);
    if (bid !== undefined && !isFinite(bid)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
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
    try {
      return ipcOk(economicCalcService.listSnapshots(tid, lim));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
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
}
