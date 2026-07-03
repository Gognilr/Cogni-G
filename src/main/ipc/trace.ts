import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { batchTraceService } from '../../services/batch-trace-service';

export function registerTraceHandlers(ctx: IpcContext): void {
  function requireTraceToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'trace.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  ipcMain.handle('trace:up', (_event, kind: string, code: string) => {
    try { return ipcOk(batchTraceService.traceUp(kind, code)); }
    catch (e) { return ipcErr('TRACE_UP_FAILED', (e as Error).message); }
  });
  ipcMain.handle('trace:down', (_event, kind: string, code: string) => {
    try { return ipcOk(batchTraceService.traceDown(kind, code)); }
    catch (e) { return ipcErr('TRACE_DOWN_FAILED', (e as Error).message); }
  });
  ipcMain.handle('trace:impact', (_event, kind: string, code: string) => {
    try { return ipcOk(batchTraceService.impactSet(kind, code)); }
    catch (e) { return ipcErr('TRACE_IMPACT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('trace:addEdge', (_event, params: any, token?: string) => {
    const authErr = requireTraceToken(token);
    if (authErr) return authErr;
    try { return ipcOk(batchTraceService.addEdge(params)); }
    catch (e) { return ipcErr('TRACE_ADD_FAILED', (e as Error).message); }
  });
  ipcMain.handle('trace:deleteEdge', (_event, id: number, token?: string) => {
    const authErr = requireTraceToken(token);
    if (authErr) return authErr;
    try { return ipcOk(batchTraceService.deleteEdge(id)); }
    catch (e) { return ipcErr('TRACE_DELETE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('trace:seedAll', (_event, token?: string) => {
    const authErr = requireTraceToken(token);
    if (authErr) return authErr;
    try {
      ctx.requireAdmin();
      return ipcOk(batchTraceService.seedFromAllTasks());
    } catch (e) {
      return ipcErr('TRACE_SEED_FAILED', (e as Error).message);
    }
  });
}
