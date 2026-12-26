import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { graphRepository } from '../../repositories/graph-repository';
import type { UpsertEquipmentClassParams } from '../../repositories/graph-repository';
import { auditRepository } from '../../repositories/audit-repository';
import { industrialQuantityService } from '../../services/industrial-quantity-service';
import { ipcOk, ipcErr, type IpcResult } from '../ipc-result';
import { getDatabase } from '../database';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { z } from 'zod';
import { parseIpcInput } from '../ipc-policy';

type RequireGraphEdit = (capabilityToken?: string) => IpcResult<never> | null;

/**
 * V6.3 M1：图谱资源字典/设备类目 registrar。
 *
 * 这些 handler 共享 graph.edit 能力域，但不参与节点、边、导入或回放
 * 流程；独立 registrar 让资源定义的权限边界和后续审查不再挤在 graph.ts。
 */
export function registerGraphCatalogHandlers(
  ctx: IpcContext,
  requireGraphEdit: RequireGraphEdit,
): void {
  registerGraphAreaStageHandlers(ctx, requireGraphEdit);
  registerGraphProductHandlers(requireGraphEdit);
  registerGraphEquipmentHandlers(requireGraphEdit);
  registerGraphBatchDictHandlers(ctx, requireGraphEdit);
}

/** Batch 3（P2）+ B1-1：类 Excel 字典宽表行内批量原子保存（携带工艺作用域 + 精准失效快照）。 */
function registerGraphBatchDictHandlers(ctx: IpcContext, requireGraphEdit: RequireGraphEdit): void {
  const ItemSchema = z.object({
    field_code: z.string().trim().min(1).max(128),
    field_name: z.string().trim().min(1).max(256),
    process_code: z.string().trim().min(1).max(128).nullable().optional(),
    unit: z.string().max(64).nullable().optional(),
    safe_range_min: z.number().finite().nullable().optional(),
    safe_range_max: z.number().finite().nullable().optional(),
    repeatability_r: z.number().finite().positive().nullable().optional(),
    test_method: z.string().max(128).nullable().optional(),
    description: z.string().max(500).nullable().optional(),
  }).strict();
  const BatchSchema = z.object({
    process_code: z.string().trim().min(1).max(128).nullable().optional(),
    items: z.array(ItemSchema).min(1).max(500),
  }).strict();

  ipcMain.handle('graph:batchUpsertFields', (_event, input: unknown, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    const parsed = parseIpcInput(BatchSchema, input);
    if (!parsed.ok) return parsed.result;
    const batchProcessCode = parsed.data.process_code ?? null;
    if (batchProcessCode !== null) {
      const denied = catalogScopeDenied(ctx, batchProcessCode);
      if (denied) return denied;
    }
    const db = getDatabase();
    const lookupOwner = db.prepare('SELECT process_code FROM field_dictionary WHERE field_code = ?');
    for (const item of parsed.data.items) {
      if (item.process_code !== undefined && item.process_code !== null && batchProcessCode !== null && item.process_code !== batchProcessCode) {
        return ipcErr('GRAPH_CATALOG_SCOPE_MISMATCH', `字段 ${item.field_code} 工艺归属与当前目标工艺不一致`);
      }
      const targetProcessCode = item.process_code ?? batchProcessCode;
      const existing = lookupOwner.get(item.field_code) as CatalogScopeRow | undefined;
      if (targetProcessCode === null) {
        const denied = catalogScopeDenied(ctx, existing?.process_code ?? null);
        if (denied) return denied;
      } else {
        const denied = catalogScopeDenied(ctx, targetProcessCode);
        if (denied) return denied;
        if (existing && existing.process_code === null) {
          // 既有未归属全局字段仅管理员可维护，避免借工艺宽表越权修改共享字段。
          const globalDenied = catalogScopeDenied(ctx, null);
          if (globalDenied) return globalDenied;
        }
      }
    }
    try {
      const result = graphRepository.batchUpsertFields(parsed.data);
      const actor = (() => { try { const u = ctx.currentUser(); return u.display_name || u.username; } catch { return '系统'; } })();
      auditRepository.writeAuditLog({
        action_code: 'DICT_BATCH_UPDATED',
        action_target_type: 'field_dictionary',
        operator_name: actor,
        detail_json: JSON.stringify({
          process_code: batchProcessCode,
          saved_count: result.savedCount,
          field_codes: result.savedFieldCodes.slice(0, 50),
          renamed_codes: result.renamedCodes.slice(0, 20),
          invalidated_snapshots: result.invalidatedSnapshots,
          invalidation_reasons: result.invalidationReasons.slice(0, 20),
        }),
      });
      industrialQuantityService.clearCache();
      return ipcOk(result);
    } catch (e) {
      return ipcErr('BATCH_DICT_SAVE_FAILED', (e as Error).message);
    }
  });
}


type CatalogScopeKey = { code: string; processCode: string | null };
type CatalogScopeRow = { process_code: string | null };

function scopedCatalogKey(input: unknown, codeField: 'area_code' | 'stage_code'): CatalogScopeKey | null {
  // 旧调用只提供编码：仅兼容明确未归属的历史定义，不允许盲删工艺记录。
  if (typeof input === 'string') return input.trim() ? { code: input.trim(), processCode: null } : null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const data = input as Record<string, unknown>;
  const code = data[codeField];
  const processCode = data.process_code;
  if (typeof code !== 'string' || !code.trim() || !(processCode === null || (typeof processCode === 'string' && processCode.trim()))) return null;
  return { code: code.trim(), processCode: typeof processCode === 'string' ? processCode.trim() : null };
}

function catalogScopeDenied(ctx: IpcContext, processCode: string | null): IpcResult<never> | null {
  try {
    if (processCode === null) ctx.requireAdmin();
    else productionBatchAccessService.assertProcessScope(ctx.currentUser(), processCode);
    return null;
  } catch {
    return ipcErr('UNAUTHORIZED', '没有维护该工艺或历史未归属字典的权限');
  }
}

function filterCatalogRows(ctx: IpcContext, rows: CatalogScopeRow[]): CatalogScopeRow[] {
  const user = ctx.currentUser();
  if (user.role === 'admin') return rows;
  // 每种工艺检查一次，只显示经服务端授权的定义；无归属的历史定义只供管理员整理。
  const codes = [...new Set(rows.flatMap(row => row.process_code ? [row.process_code] : []))];
  const allowed = new Set(productionBatchAccessService.filterProcesses(user, codes.map(process_code => ({ process_code }))).map(row => row.process_code));
  return rows.filter(row => row.process_code !== null && allowed.has(row.process_code));
}

function registerGraphAreaStageHandlers(ctx: IpcContext, requireGraphEdit: RequireGraphEdit): void {
  ipcMain.handle('graph:listAreaDefs', () => {
    try {
      const rows = getDatabase().prepare('SELECT * FROM cp_graph_area_defs ORDER BY sort_order ASC, area_code ASC').all() as CatalogScopeRow[];
      return ipcOk(filterCatalogRows(ctx, rows));
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:upsertAreaDef', (_event, params: { area_code: string; area_name: string; area_segment?: number; sort_order?: number; process_code?: string | null }, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.area_code || !params?.area_name) return ipcErr('INVALID_PARAM', 'area_code 和 area_name 不能为空');
    if (params.process_code != null && (typeof params.process_code !== 'string' || !params.process_code.trim())) {
      return ipcErr('INVALID_PARAM', '工艺不能为空');
    }
    try {
      const db = getDatabase();
      const processCode = params.process_code?.trim() || null;
      const existing = db.prepare('SELECT process_code FROM cp_graph_area_defs WHERE area_code = ?').get(params.area_code) as CatalogScopeRow | undefined;
      const denied = catalogScopeDenied(ctx, existing ? existing.process_code : processCode);
      if (denied) return denied;
      const result = db.prepare(`
        INSERT INTO cp_graph_area_defs (area_code, area_name, area_segment, sort_order, process_code)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(area_code) DO UPDATE SET
          area_name    = excluded.area_name,
          area_segment = excluded.area_segment,
          sort_order   = excluded.sort_order
        WHERE cp_graph_area_defs.process_code IS excluded.process_code
      `).run(params.area_code, params.area_name, params.area_segment ?? 1, params.sort_order ?? 0, processCode);
      return result.changes > 0 ? ipcOk({ area_code: params.area_code })
        : ipcErr('GRAPH_CATALOG_SCOPE_MISMATCH', '区域编码已在其他工艺或历史字典中使用，不能更改所属工艺');
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:deleteAreaDef', (_event, raw: unknown, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    const key = scopedCatalogKey(raw, 'area_code');
    if (!key) return ipcErr('INVALID_PARAM', '区域编码或工艺范围不合法');
    try {
      const db = getDatabase();
      const existing = db.prepare('SELECT process_code FROM cp_graph_area_defs WHERE area_code = ?').get(key.code) as CatalogScopeRow | undefined;
      if (!existing) return ipcErr('NOT_FOUND', '区域不存在');
      const denied = catalogScopeDenied(ctx, existing.process_code);
      if (denied) return denied;
      const changes = db.prepare('DELETE FROM cp_graph_area_defs WHERE area_code = ? AND process_code IS ?').run(key.code, key.processCode).changes;
      return changes > 0 ? ipcOk({ areaCode: key.code }) : ipcErr('GRAPH_CATALOG_SCOPE_MISMATCH', '不能删除其他工艺的区域');
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:listStageDefs', (_event, areaCode?: string) => {
    try {
      const db = getDatabase();
      const rows = (areaCode
        ? db.prepare('SELECT * FROM cp_graph_stage_defs WHERE area_code = ? ORDER BY sort_order ASC, stage_code ASC').all(areaCode)
        : db.prepare('SELECT * FROM cp_graph_stage_defs ORDER BY sort_order ASC, stage_code ASC').all()) as CatalogScopeRow[];
      return ipcOk(filterCatalogRows(ctx, rows));
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:upsertStageDef', (_event, params: { stage_code: string; stage_name: string; area_code?: string | null; sort_order?: number; process_code?: string | null }, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.stage_code || !params?.stage_name) return ipcErr('INVALID_PARAM', 'stage_code 和 stage_name 不能为空');
    if (params.process_code != null && (typeof params.process_code !== 'string' || !params.process_code.trim())) {
      return ipcErr('INVALID_PARAM', '工艺不能为空');
    }
    try {
      const db = getDatabase();
      const processCode = params.process_code?.trim() || null;
      const existing = db.prepare('SELECT process_code FROM cp_graph_stage_defs WHERE stage_code = ?').get(params.stage_code) as CatalogScopeRow | undefined;
      const denied = catalogScopeDenied(ctx, existing ? existing.process_code : processCode);
      if (denied) return denied;
      if (existing && existing.process_code !== processCode) {
        return ipcErr('GRAPH_CATALOG_SCOPE_MISMATCH', '工段编码已在其他工艺或历史字典中使用，不能更改所属工艺');
      }
      if (params.area_code) {
        const area = db.prepare('SELECT process_code FROM cp_graph_area_defs WHERE area_code = ?').get(params.area_code) as CatalogScopeRow | undefined;
        if (!area) return ipcErr('NOT_FOUND', '归属区域不存在');
        const areaDenied = catalogScopeDenied(ctx, area.process_code);
        if (areaDenied) return areaDenied;
        if (area.process_code != null && area.process_code !== processCode) {
          return ipcErr('GRAPH_CATALOG_SCOPE_MISMATCH', '工段不能归入其他工艺的区域');
        }
      }
      const result = db.prepare(`
        INSERT INTO cp_graph_stage_defs (stage_code, stage_name, area_code, sort_order, process_code)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(stage_code) DO UPDATE SET
          stage_name = excluded.stage_name,
          area_code  = excluded.area_code,
          sort_order = excluded.sort_order
        WHERE cp_graph_stage_defs.process_code IS excluded.process_code
      `).run(params.stage_code, params.stage_name, params.area_code ?? null, params.sort_order ?? 0, processCode);
      return result.changes > 0 ? ipcOk({ stage_code: params.stage_code })
        : ipcErr('GRAPH_CATALOG_SCOPE_MISMATCH', '工段编码已在其他工艺或历史字典中使用，不能更改所属工艺');
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:deleteStageDef', (_event, raw: unknown, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    const key = scopedCatalogKey(raw, 'stage_code');
    if (!key) return ipcErr('INVALID_PARAM', '工段编码或工艺范围不合法');
    try {
      const db = getDatabase();
      const existing = db.prepare('SELECT process_code FROM cp_graph_stage_defs WHERE stage_code = ?').get(key.code) as CatalogScopeRow | undefined;
      if (!existing) return ipcErr('NOT_FOUND', '工段不存在');
      const denied = catalogScopeDenied(ctx, existing.process_code);
      if (denied) return denied;
      const changes = db.prepare('DELETE FROM cp_graph_stage_defs WHERE stage_code = ? AND process_code IS ?').run(key.code, key.processCode).changes;
      return changes > 0 ? ipcOk({ stageCode: key.code }) : ipcErr('GRAPH_CATALOG_SCOPE_MISMATCH', '不能删除其他工艺的工段');
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });
}

function registerGraphProductHandlers(requireGraphEdit: RequireGraphEdit): void {
  // ── 产品/中间产物定义（cp_graph_product_defs / cp_graph_product_metrics）──

  ipcMain.handle('graph:listProductDefs', (_event, productType?: string) => {
    try {
      const db = getDatabase();
      const rows = productType
        ? db.prepare('SELECT * FROM cp_graph_product_defs WHERE product_type = ? ORDER BY sort_order ASC, product_code ASC').all(productType)
        : db.prepare('SELECT * FROM cp_graph_product_defs ORDER BY sort_order ASC, product_code ASC').all();
      return ipcOk(rows);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:upsertProductDef', (_event, params: { product_code: string; product_name: string; product_type?: string; default_unit?: string | null; description?: string | null; is_active?: number; sort_order?: number }, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.product_code || !params?.product_name) return ipcErr('INVALID_PARAM', 'product_code 和 product_name 不能为空');
    try {
      const db = getDatabase();
      db.prepare(`
        INSERT INTO cp_graph_product_defs (product_code, product_name, product_type, default_unit, description, is_active, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(product_code) DO UPDATE SET
          product_name = excluded.product_name,
          product_type = excluded.product_type,
          default_unit = excluded.default_unit,
          description  = excluded.description,
          is_active    = excluded.is_active,
          sort_order   = excluded.sort_order
      `).run(params.product_code, params.product_name, params.product_type ?? 'product', params.default_unit ?? null, params.description ?? null, params.is_active ?? 1, params.sort_order ?? 0);
      return ipcOk({ product_code: params.product_code });
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:deleteProductDef', (_event, productCode: string, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!productCode) return ipcErr('INVALID_PARAM', 'productCode 不能为空');
    try {
      const db = getDatabase();
      const def = db.prepare('SELECT id FROM cp_graph_product_defs WHERE product_code = ?').get(productCode) as { id: number } | undefined;
      if (!def) return ipcErr('NOT_FOUND', `产品 ${productCode} 不存在`);
      db.prepare('DELETE FROM cp_graph_product_metrics WHERE product_id = ?').run(def.id);
      db.prepare('DELETE FROM cp_graph_product_defs WHERE product_code = ?').run(productCode);
      return ipcOk({ productCode });
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:listProductMetrics', (_event, productId: number) => {
    try {
      const db = getDatabase();
      const rows = db.prepare('SELECT * FROM cp_graph_product_metrics WHERE product_id = ? ORDER BY sort_order ASC, field_code ASC').all(productId);
      return ipcOk(rows);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:upsertProductMetric', (_event, params: { product_id: number; field_code: string; field_name: string; unit?: string | null; data_type?: string; sort_order?: number }, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.product_id || !params?.field_code || !params?.field_name) return ipcErr('INVALID_PARAM', '必填字段不能为空');
    try {
      const db = getDatabase();
      db.prepare(`
        INSERT INTO cp_graph_product_metrics (product_id, field_code, field_name, unit, data_type, sort_order)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(product_id, field_code) DO UPDATE SET
          field_name = excluded.field_name,
          unit       = excluded.unit,
          data_type  = excluded.data_type,
          sort_order  = excluded.sort_order
      `).run(params.product_id, params.field_code, params.field_name, params.unit ?? null, params.data_type ?? 'number', params.sort_order ?? 0);
      return ipcOk({ product_id: params.product_id, field_code: params.field_code });
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:deleteProductMetric', (_event, id: number, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    try {
      const db = getDatabase();
      const changes = db.prepare('DELETE FROM cp_graph_product_metrics WHERE id = ?').run(id).changes;
      return changes > 0 ? ipcOk({ id }) : ipcErr('NOT_FOUND', `指标 ${id} 不存在`);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

}

function registerGraphEquipmentHandlers(requireGraphEdit: RequireGraphEdit): void {
  // ── P0-A1：设备类目 CRUD ──────────────────────────────────────────────────────

  ipcMain.handle('graph:listEquipmentClasses', () => {
    try {
      return ipcOk(graphRepository.listEquipmentClasses());
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('graph:upsertEquipmentClass', (_event, params: UpsertEquipmentClassParams, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.class_code || !params?.class_name) {
      return ipcErr('INVALID_PARAM', 'class_code 和 class_name 不能为空');
    }
    try {
      const def = graphRepository.upsertEquipmentClass(params);
      return ipcOk(def);
    } catch (e) {
      return ipcErr('DB_ERROR', (e as Error).message);
    }
  });

  ipcMain.handle('graph:deleteEquipmentClass', (_event, classCode: string, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!classCode) return ipcErr('INVALID_PARAM', 'classCode 不能为空');
    try {
      const ok = graphRepository.deleteEquipmentClass(classCode);
      return ipcOk({ removed: ok });
    } catch (e) {
      return ipcErr('BUILTIN_CLASS_DELETE_FORBIDDEN', (e as Error).message);
    }
  });
}
