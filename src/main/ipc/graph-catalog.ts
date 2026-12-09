import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { graphRepository } from '../../repositories/graph-repository';
import type { UpsertEquipmentClassParams } from '../../repositories/graph-repository';
import { ipcOk, ipcErr, type IpcResult } from '../ipc-result';
import { getDatabase } from '../database';

type RequireGraphEdit = (capabilityToken?: string) => IpcResult<never> | null;

/**
 * V6.3 M1：图谱资源字典/设备类目 registrar。
 *
 * 这些 handler 共享 graph.edit 能力域，但不参与节点、边、导入或回放
 * 流程；独立 registrar 让资源定义的权限边界和后续审查不再挤在 graph.ts。
 */
export function registerGraphCatalogHandlers(
  _ctx: IpcContext,
  requireGraphEdit: RequireGraphEdit,
): void {
  registerGraphAreaStageHandlers(requireGraphEdit);
  registerGraphProductHandlers(requireGraphEdit);
  registerGraphEquipmentHandlers(requireGraphEdit);
}

function registerGraphAreaStageHandlers(requireGraphEdit: RequireGraphEdit): void {
  // ── Q1b 区域/工段管理（cp_graph_area_defs / cp_graph_stage_defs）─────────

  ipcMain.handle('graph:listAreaDefs', () => {
    try {
      const db = getDatabase();
      const rows = db.prepare('SELECT * FROM cp_graph_area_defs ORDER BY sort_order ASC, area_code ASC').all();
      return ipcOk(rows);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:upsertAreaDef', (_event, params: { area_code: string; area_name: string; area_segment?: number; sort_order?: number; process_code?: string | null }, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.area_code || !params?.area_name) return ipcErr('INVALID_PARAM', 'area_code 和 area_name 不能为空');
    try {
      const db = getDatabase();
      db.prepare(`
        INSERT INTO cp_graph_area_defs (area_code, area_name, area_segment, sort_order, process_code)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(area_code) DO UPDATE SET
          area_name    = excluded.area_name,
          area_segment = excluded.area_segment,
          sort_order   = excluded.sort_order,
          process_code = COALESCE(excluded.process_code, cp_graph_area_defs.process_code)
      `).run(params.area_code, params.area_name, params.area_segment ?? 1, params.sort_order ?? 0, params.process_code || null); // Q-186：带工艺码，专家经验按 process_code 匹配区域
      return ipcOk({ area_code: params.area_code });
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:deleteAreaDef', (_event, areaCode: string, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!areaCode) return ipcErr('INVALID_PARAM', 'areaCode 不能为空');
    try {
      const db = getDatabase();
      const changes = db.prepare('DELETE FROM cp_graph_area_defs WHERE area_code = ?').run(areaCode).changes;
      return changes > 0 ? ipcOk({ areaCode }) : ipcErr('NOT_FOUND', `区域 ${areaCode} 不存在`);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:listStageDefs', (_event, areaCode?: string) => {
    try {
      const db = getDatabase();
      const rows = areaCode
        ? db.prepare('SELECT * FROM cp_graph_stage_defs WHERE area_code = ? ORDER BY sort_order ASC, stage_code ASC').all(areaCode)
        : db.prepare('SELECT * FROM cp_graph_stage_defs ORDER BY sort_order ASC, stage_code ASC').all();
      return ipcOk(rows);
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:upsertStageDef', (_event, params: { stage_code: string; stage_name: string; area_code?: string | null; sort_order?: number; process_code?: string | null }, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!params?.stage_code || !params?.stage_name) return ipcErr('INVALID_PARAM', 'stage_code 和 stage_name 不能为空');
    try {
      const db = getDatabase();
      db.prepare(`
        INSERT INTO cp_graph_stage_defs (stage_code, stage_name, area_code, sort_order, process_code)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(stage_code) DO UPDATE SET
          stage_name = excluded.stage_name,
          area_code  = excluded.area_code,
          sort_order = excluded.sort_order,
          process_code = COALESCE(excluded.process_code, cp_graph_stage_defs.process_code)
      `).run(params.stage_code, params.stage_name, params.area_code ?? null, params.sort_order ?? 0, params.process_code || null);
      return ipcOk({ stage_code: params.stage_code });
    } catch (e) { return ipcErr('DB_ERROR', (e as Error).message); }
  });

  ipcMain.handle('graph:deleteStageDef', (_event, stageCode: string, capabilityToken?: string) => {
    const authErr = requireGraphEdit(capabilityToken);
    if (authErr) return authErr;
    if (!stageCode) return ipcErr('INVALID_PARAM', 'stageCode 不能为空');
    try {
      const db = getDatabase();
      const changes = db.prepare('DELETE FROM cp_graph_stage_defs WHERE stage_code = ?').run(stageCode).changes;
      return changes > 0 ? ipcOk({ stageCode }) : ipcErr('NOT_FOUND', `工段 ${stageCode} 不存在`);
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
