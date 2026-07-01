/**
 * G6 物性计算库 IPC（prop:* 命名空间）
 *
 * - prop:listCorrelations  — 免 token，读
 * - prop:upsertCorrelation — 需 graph.edit Capability Token（reusable 8h）
 * - prop:deleteCorrelation — 需 graph.edit Capability Token
 * - prop:lookup            — 免 token，先调 ML /prop_lookup（CoolProp），回退 DB 关联式
 */
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcOk, ipcErr } from '../ipc-result';
import {
  listCorrelations,
  upsertCorrelation,
  deleteCorrelation,
  propLookupFromCorrelationsOnly,
  UpsertCorrelationParams,
} from '../../services/prop-correlation-service';
import { mlBridgeService } from '../../services/ml-bridge-service';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerPropertyHandlers(_ctx: IpcContext): void {

  function requireEditToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'graph.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  /** 读取全部物性关联式（免 token） */
  ipcMain.handle('prop:listCorrelations', () => {
    try {
      return ipcOk(listCorrelations());
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** 新建或更新一条关联式（需 Capability Token） */
  ipcMain.handle('prop:upsertCorrelation', (_event, params: unknown, capabilityToken?: string) => {
    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;

    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as Partial<UpsertCorrelationParams>;

    if (!p.name?.trim()) return ipcErr('INVALID_PARAM', '关联式名称不能为空');
    if (!p.fluid?.trim()) return ipcErr('INVALID_PARAM', '流体名不能为空');
    if (!p.output_property?.trim()) return ipcErr('INVALID_PARAM', '目标物性不能为空');
    if (!p.formula_type || !['antoine', 'polynomial', 'vogel'].includes(p.formula_type)) {
      return ipcErr('INVALID_PARAM', '公式类型必须是 antoine、polynomial 或 vogel');
    }
    if (!p.params_json?.trim()) return ipcErr('INVALID_PARAM', 'params_json 不能为空');
    try { JSON.parse(p.params_json); } catch { return ipcErr('INVALID_PARAM', 'params_json 必须是合法 JSON'); }

    try {
      const result = upsertCorrelation(p as UpsertCorrelationParams);
      return ipcOk(result);
    } catch (e) {
      return ipcErr('UPSERT_FAILED', (e as Error).message);
    }
  });

  /** 删除一条关联式（需 Capability Token） */
  ipcMain.handle('prop:deleteCorrelation', (_event, id: unknown, capabilityToken?: string) => {
    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;

    const numId = parseInt(String(id), 10);
    if (!isFinite(numId) || numId <= 0) return ipcErr('INVALID_PARAM', 'id 必须是正整数');
    try {
      deleteCorrelation(numId);
      return ipcOk({ id: numId, deleted: true });
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });

  /**
   * G6 物性查询：先调 ML /prop_lookup（CoolProp），source='none' 时回退 DB 关联式。
   * 免 token（只读，不外发数据）。
   */
  ipcMain.handle('prop:lookup', async (_event, params: unknown) => {
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { fluid?: string; T_C?: unknown; P_MPa?: unknown };

    if (!p.fluid?.trim()) return ipcErr('INVALID_PARAM', '流体名不能为空');
    const T_C = parseFloat(String(p.T_C));
    const P_MPa = parseFloat(String(p.P_MPa));
    if (!isFinite(T_C)) return ipcErr('INVALID_PARAM', 'T_C 必须是有效数字');
    if (!isFinite(P_MPa)) return ipcErr('INVALID_PARAM', 'P_MPa 必须是有效数字');

    try {
      // 1. 先尝试 CoolProp（ML 服务）
      const mlResult = await mlBridgeService.propLookup(p.fluid.trim(), T_C, P_MPa);
      if (mlResult.ok && mlResult.source !== 'none') {
        return ipcOk(mlResult);
      }

      // 2. CoolProp 不可用，回退 DB 关联式
      const corrResult = propLookupFromCorrelationsOnly(p.fluid.trim(), T_C, P_MPa);
      return ipcOk(corrResult);
    } catch (e) {
      return ipcErr('LOOKUP_FAILED', (e as Error).message);
    }
  });
}
