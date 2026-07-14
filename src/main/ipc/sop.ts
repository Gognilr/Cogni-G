import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { sopService } from '../../services/sop-service';

export function registerSopHandlers(ctx: IpcContext): void {
  function requireSopToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'sop.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  ipcMain.handle('sop:list', (_event, processCode?: string) => {
    try { return ipcOk(sopService.list(processCode)); }
    catch (e) { return ipcErr('SOP_LIST_FAILED', (e as Error).message); }
  });
  ipcMain.handle('sop:get', (_event, id: number) => {
    try {
      const row = sopService.get(parseInt(String(id), 10));
      return row ? ipcOk(row) : ipcErr('NOT_FOUND', 'SOP 不存在');
    } catch (e) { return ipcErr('SOP_GET_FAILED', (e as Error).message); }
  });
  ipcMain.handle('sop:generate', (_event, goldenTaskId: number, token?: string) => {
    ctx.assertEntityAccess('task', goldenTaskId, 'export');
    const authErr = requireSopToken(token);
    if (authErr) return authErr;
    try {
      const user = ctx.currentUser();
      return ipcOk(sopService.generateFromGolden(goldenTaskId, { userId: user.id, name: user.display_name || user.username, role: user.role }));
    }
    catch (e) { return ipcErr('SOP_GENERATE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('sop:update', (_event, params: { id: number; content_json: unknown }, token?: string) => {
    const authErr = requireSopToken(token);
    if (authErr) return authErr;
    try {
      const user = ctx.currentUser();
      return ipcOk(sopService.updateSop(params.id, params.content_json, { userId: user.id, name: user.display_name || user.username, role: user.role }));
    }
    catch (e) { return ipcErr('SOP_UPDATE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('sop:issue', (_event, id: number, token?: string) => {
    const authErr = requireSopToken(token);
    if (authErr) return authErr;
    try {
      ctx.requireAdmin();
      const user = ctx.currentUser();
      return ipcOk(sopService.issue(id, {
        userId: user.id,
        name: user.display_name,
        role: user.role,
      }));
    } catch (e) {
      return ipcErr('SOP_ISSUE_FAILED', (e as Error).message);
    }
  });
  ipcMain.handle('sop:createRevision', (_event, id: number, token?: string) => {
    const authErr = requireSopToken(token);
    if (authErr) return authErr;
    try {
      const user = ctx.currentUser();
      return ipcOk(sopService.createRevision(id, {
        userId: user.id,
        name: user.display_name,
        role: user.role,
      }));
    } catch (e) {
      return ipcErr('SOP_REVISION_FAILED', (e as Error).message);
    }
  });
  ipcMain.handle('sop:reportHtml', (_event, id: number, lang?: string) => {
    try { return ipcOk(sopService.buildHtml(id, lang || 'zh')); }
    catch (e) { return ipcErr('SOP_REPORT_FAILED', (e as Error).message); }
  });
}
