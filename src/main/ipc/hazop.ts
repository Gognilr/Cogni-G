import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { hazopService } from '../../services/hazop-service';

export function registerHazopHandlers(ctx: IpcContext): void {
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
    try {
      const user = ctx.currentUser();
      return ipcOk(hazopService.updateRow(rid, p.patch as Parameters<typeof hazopService.updateRow>[1], {
        userId: user.id, name: user.display_name || user.username, role: user.role,
      }));
    }
    catch (e) { return ipcErr('UPDATE_FAILED', (e as Error).message); }
  });

  ipcMain.handle('hazop:transitionStudy', (_event, params: unknown, token?: string) => {
    const authErr = requireHazopToken(token);
    if (authErr) return authErr;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { study_id?: unknown; action?: unknown; note?: unknown };
    const studyId = parseInt(String(p.study_id), 10);
    if (!Number.isFinite(studyId)) return ipcErr('INVALID_PARAM', 'study_id 不合法');
    const action = String(p.action || '');
    if (!['submit_review', 'complete_review', 'approve', 'return_to_draft'].includes(action)) {
      return ipcErr('INVALID_PARAM', 'action 不合法');
    }
    try {
      // 批准是研究级签发动作，必须管理员；其余动作仍要求 capability 和登录身份。
      if (action === 'approve') ctx.requireAdmin();
      const user = ctx.currentUser();
      return ipcOk(hazopService.transitionStudy(studyId, action as Parameters<typeof hazopService.transitionStudy>[1], {
        userId: user.id, name: user.display_name || user.username, role: user.role,
      }, p.note == null ? null : String(p.note)));
    } catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'TRANSITION_FAILED', err.message);
    }
  });

  ipcMain.handle('hazop:createRevision', (_event, id: unknown, token?: string) => {
    const authErr = requireHazopToken(token);
    if (authErr) return authErr;
    const studyId = parseInt(String(id), 10);
    if (!Number.isFinite(studyId)) return ipcErr('INVALID_PARAM', 'study_id 不合法');
    try {
      const user = ctx.currentUser();
      return ipcOk(hazopService.createRevision(studyId, { userId: user.id, name: user.display_name || user.username, role: user.role }));
    } catch (e) { return ipcErr('REVISION_FAILED', (e as Error).message); }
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
