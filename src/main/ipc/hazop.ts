import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { hazopService } from '../../services/hazop-service';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerHazopHandlers(_ctx: IpcContext): void {
  function requireHazopToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'hazop.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  ipcMain.handle('hazop:listStudies', () => {
    try { return ipcOk(hazopService.listStudies()); }
    catch (e) { return ipcErr('LIST_FAILED', (e as Error).message); }
  });

  ipcMain.handle('hazop:generate', (_event, params: unknown, token?: string) => {
    const authErr = requireHazopToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { process_code?: unknown; area_code?: unknown; title?: unknown };
    try {
      return ipcOk(hazopService.generateStudy(
        String(p.process_code || ''),
        p.area_code == null ? undefined : String(p.area_code),
        String(p.title || '')
      ));
    } catch (e) {
      return ipcErr('GENERATE_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('hazop:getStudy', (_event, id: unknown) => {
    const sid = parseInt(String(id), 10);
    if (!Number.isFinite(sid)) return ipcErr('INVALID_PARAM', 'id 不合法');
    try {
      const row = hazopService.getStudy(sid);
      if (!row) return ipcErr('NOT_FOUND', 'HAZOP 研究不存在');
      return ipcOk(row);
    } catch (e) {
      return ipcErr('GET_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('hazop:updateRow', (_event, params: unknown, token?: string) => {
    const authErr = requireHazopToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { row_id?: unknown; patch?: unknown };
    const rid = parseInt(String(p.row_id), 10);
    if (!Number.isFinite(rid)) return ipcErr('INVALID_PARAM', 'row_id 不合法');
    if (!p.patch || typeof p.patch !== 'object' || Array.isArray(p.patch)) return ipcErr('INVALID_PARAM', 'patch 不合法');
    try { return ipcOk(hazopService.updateRow(rid, p.patch as Parameters<typeof hazopService.updateRow>[1])); }
    catch (e) { return ipcErr('UPDATE_FAILED', (e as Error).message); }
  });

  ipcMain.handle('hazop:deleteStudy', (_event, id: unknown, token?: string) => {
    const authErr = requireHazopToken(token);
    if (authErr) return authErr;
    const sid = parseInt(String(id), 10);
    if (!Number.isFinite(sid)) return ipcErr('INVALID_PARAM', 'id 不合法');
    try { return ipcOk(hazopService.deleteStudy(sid)); }
    catch (e) { return ipcErr('DELETE_FAILED', (e as Error).message); }
  });

  ipcMain.handle('hazop:reportHtml', (_event, id: unknown, lang?: unknown) => {
    const sid = parseInt(String(id), 10);
    if (!Number.isFinite(sid)) return ipcErr('INVALID_PARAM', 'id 不合法');
    try { return ipcOk(hazopService.buildReportHtml(sid, String(lang || 'zh'))); }
    catch (e) { return ipcErr('REPORT_FAILED', (e as Error).message); }
  });
}
