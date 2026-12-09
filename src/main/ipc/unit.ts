/**
 * 方案B：单位录入主表 IPC（unit:* 命名空间，只读免 token）
 *
 * unit:listForSelect — 返回按 group 分组的录入单位（builtin + 所有已导入行业包合并去重，
 * 同 unit_code 取 builtin 优先）。前端 UNIT_OPTIONS 登录后水合自此（失败回退硬编码）。
 */
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcOk, ipcErr } from '../ipc-result';
import { getDatabase } from '../database';
import { invalidateQuantityMetadataCaches } from '../../services/quantity-cache-epoch';

/** 单位归一（与 database.ts:normUnitCode / llm-tool-registry.ts:normUnit 同口径）。 */
function normUnitCode(u: string): string {
  return u.trim().toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '').replace(/²/g, '2').replace(/³/g, '3');
}

interface UnitRow {
  unit_code: string;
  display_label: string;
  group_label: string;
  dimension: string | null;
  convertible: number;
  sort_order: number;
  pack_id: string | null;
}

export interface UnitGroup {
  group_label: string;
  units: Array<{ unit_code: string; display_label: string; dimension: string | null; convertible: number }>;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerUnitHandlers(_ctx: IpcContext): void {

  function requireEditToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'graph.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  ipcMain.handle('unit:listForSelect', () => {
    try {
      const db = getDatabase();
      // builtin 优先：同 unit_code 多来源时，按 pack_id='builtin' 排前去重
      const rows = db.prepare(
        `SELECT unit_code, display_label, group_label, dimension, convertible, sort_order, pack_id
           FROM units
          ORDER BY group_label, sort_order, unit_code`
      ).all() as UnitRow[];

      const seen = new Set<string>();
      const byGroup = new Map<string, UnitGroup>();
      const order: string[] = [];
      // 先 builtin 后包，保证 builtin 优先占位
      const sorted = rows.slice().sort((a, b) => {
        const ab = a.pack_id === 'builtin' ? 0 : 1;
        const bb = b.pack_id === 'builtin' ? 0 : 1;
        return ab - bb;
      });
      for (const r of sorted) {
        if (seen.has(r.unit_code)) continue;
        seen.add(r.unit_code);
        if (!byGroup.has(r.group_label)) {
          byGroup.set(r.group_label, { group_label: r.group_label, units: [] });
          order.push(r.group_label);
        }
        byGroup.get(r.group_label)!.units.push({
          unit_code: r.unit_code, display_label: r.display_label,
          dimension: r.dimension, convertible: r.convertible,
        });
      }
      // 组内按 sort_order 还原（上面 builtin 优先打乱了组内序）
      const result = order.map(g => {
        const grp = byGroup.get(g)!;
        const orderMap = new Map<string, number>();
        for (const r of rows) if (!orderMap.has(r.unit_code)) orderMap.set(r.unit_code, r.sort_order);
        grp.units.sort((a, b) => (orderMap.get(a.unit_code) ?? 0) - (orderMap.get(b.unit_code) ?? 0));
        return grp;
      });
      return ipcOk(result);
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** 管理用：全部单位扁平列表（含 pack_id / 换算因子），供单位管理面板（免 token，只读） */
  ipcMain.handle('unit:listAll', () => {
    try {
      const db = getDatabase();
      const rows = db.prepare(
        `SELECT u.unit_code, u.display_label, u.group_label, u.dimension, u.convertible, u.sort_order, u.pack_id,
                c.factor AS factor, c.offset AS offset
           FROM units u
           LEFT JOIN unit_conversions c ON c.from_unit = u.unit_code AND c.dimension = u.dimension AND c.pack_id = u.pack_id
          ORDER BY u.group_label, u.sort_order, u.unit_code`
      ).all();
      return ipcOk(rows);
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /**
   * 管理员新增录入单位（需 graph.edit Capability Token）。
   * 写 units 行（pack_id='user'，区别于内置、可随导出包带走）；若带 factor 且 dimension，则同步写
   * unit_conversions 行（from_unit→该 dimension 的 base，pack_id='user'）→ 新单位即进 G7 unit_convert。
   * unit_code 由 display_label 归一；已存在（任何来源）则报错（全局唯一）。
   */
  ipcMain.handle('unit:add', (_event, params: unknown, capabilityToken?: string) => {
    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;

    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { display_label?: string; group_label?: string; dimension?: string | null; factor?: unknown; offset?: unknown };
    const display = (p.display_label || '').trim();
    const group = (p.group_label || '').trim();
    if (!display) return ipcErr('INVALID_PARAM', '单位显示符不能为空');
    if (!group) return ipcErr('INVALID_PARAM', '请选择单位归类');
    const code = normUnitCode(display);
    if (!code) return ipcErr('INVALID_PARAM', '单位显示符归一后为空');

    const hasFactor = p.factor !== undefined && p.factor !== null && String(p.factor).trim() !== '';
    const factor = hasFactor ? parseFloat(String(p.factor)) : null;
    const offset = (p.offset !== undefined && p.offset !== null && String(p.offset).trim() !== '') ? parseFloat(String(p.offset)) : 0;
    const dimension = (p.dimension || '').trim() || null;
    if (hasFactor) {
      if (!isFinite(factor as number) || factor === 0) return ipcErr('INVALID_PARAM', '换算因子必须是非零数字');
      if (!dimension) return ipcErr('INVALID_PARAM', '填写换算因子时必须指定量纲');
    }

    try {
      const db = getDatabase();
      const dup = db.prepare('SELECT pack_id FROM units WHERE unit_code = ? LIMIT 1').get(code) as { pack_id: string } | undefined;
      if (dup) return ipcErr('DUPLICATE', `单位「${display}」(${code}) 已存在（来源：${dup.pack_id || 'builtin'}）`);

      const convertible = hasFactor ? 1 : 0;
      const tx = db.transaction(() => {
        db.prepare(`INSERT INTO units (unit_code, display_label, group_label, dimension, convertible, sort_order, pack_id) VALUES (?, ?, ?, ?, ?, 999, 'user')`)
          .run(code, display, group, dimension, convertible);
        if (hasFactor && dimension) {
          // base = 该 dimension 现有 base 单位（factor=1,offset=0）；无则以自身为 base
          const baseRow = db.prepare(`SELECT to_unit FROM unit_conversions WHERE dimension=? AND factor=1 AND offset=0 LIMIT 1`).get(dimension) as { to_unit: string } | undefined;
          const base = baseRow ? baseRow.to_unit : code;
          db.prepare(`INSERT INTO unit_conversions (from_unit, to_unit, factor, offset, dimension, pack_id) VALUES (?, ?, ?, ?, ?, 'user')`)
            .run(code, base, factor, offset, dimension);
        }
      });
      tx();
      invalidateQuantityMetadataCaches(); // Q-013：单位/换算表写入后失效量纲换算缓存
      return ipcOk({ unit_code: code, display_label: display, group_label: group, convertible });
    } catch (e) {
      return ipcErr('ADD_FAILED', (e as Error).message);
    }
  });

  /** 删除用户新增单位（需 token；仅 pack_id='user'，内置单位不可删）。联删其换算行。 */
  ipcMain.handle('unit:delete', (_event, unitCode: unknown, capabilityToken?: string) => {
    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;
    const code = normUnitCode(String(unitCode || ''));
    if (!code) return ipcErr('INVALID_PARAM', 'unit_code 不能为空');
    try {
      const db = getDatabase();
      const row = db.prepare('SELECT pack_id FROM units WHERE unit_code = ? LIMIT 1').get(code) as { pack_id: string } | undefined;
      if (!row) return ipcErr('NOT_FOUND', '单位不存在');
      if (row.pack_id !== 'user') return ipcErr('PROTECTED', '仅可删除用户新增单位，内置/行业包单位不可删除');
      const tx = db.transaction(() => {
        db.prepare(`DELETE FROM units WHERE unit_code = ? AND pack_id = 'user'`).run(code);
        db.prepare(`DELETE FROM unit_conversions WHERE from_unit = ? AND pack_id = 'user'`).run(code);
      });
      tx();
      invalidateQuantityMetadataCaches(); // Q-013
      return ipcOk({ unit_code: code, deleted: true });
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });
}
