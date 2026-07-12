import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { experimentService } from '../../services/experiment-service';

/** V5.5：轻量实验记录底座。读操作按 owner 归属过滤，所有写操作均需 experiment.edit。 */
export function registerExperimentHandlers(ctx: IpcContext): void {
  const actor = () => {
    const user = ctx.currentUser();
    return { userId: user.id, name: user.display_name || user.username, role: user.role } as const;
  };
  const requireToken = (token?: string) => {
    try { capabilityManager.verify(token || '', 'experiment.edit', { reusable: true }); return null; }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
  };
  const object = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

  ipcMain.handle('experiment:list', () => {
    try { return ipcOk(experimentService.list(actor())); }
    catch (e) { return ipcErr('LIST_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:get', (_event, id: unknown) => {
    try {
      const item = experimentService.get(id, actor());
      return item ? ipcOk(item) : ipcErr('NOT_FOUND', '实验记录不存在');
    } catch (e) { return ipcErr('GET_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:create', (_event, params: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    const input = object(params); if (!input) return ipcErr('INVALID_PARAM', '参数不合法');
    try { return ipcOk(experimentService.create(input, actor())); }
    catch (e) { return ipcErr('CREATE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:addSample', (_event, experimentId: unknown, params: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    const input = object(params); if (!input) return ipcErr('INVALID_PARAM', '参数不合法');
    try { return ipcOk(experimentService.addSample(experimentId, input, actor())); }
    catch (e) { return ipcErr('ADD_SAMPLE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:addMeasurement', (_event, experimentId: unknown, params: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    const input = object(params); if (!input) return ipcErr('INVALID_PARAM', '参数不合法');
    try { return ipcOk(experimentService.addMeasurement(experimentId, input, actor())); }
    catch (e) { return ipcErr('ADD_MEASUREMENT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('experiment:transition', (_event, experimentId: unknown, toStatus: unknown, note?: unknown, token?: string) => {
    const auth = requireToken(token); if (auth) return auth;
    const status = String(toStatus || '');
    if (!['in_progress', 'completed', 'void'].includes(status)) return ipcErr('INVALID_PARAM', '目标状态不合法');
    try { return ipcOk(experimentService.transition(experimentId, status as 'in_progress' | 'completed' | 'void', actor(), note == null ? null : String(note))); }
    catch (e) {
      const err = e as Error & { code?: string };
      return ipcErr(err.code || 'TRANSITION_FAILED', err.message);
    }
  });
}
