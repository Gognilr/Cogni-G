/**
 * V4.0 D1 training:* 命名空间（操作员虚拟推演培训）
 *
 * 红线：D1 只在 H6 沙箱模式可用。沙箱切换由 sandbox:* 完成并重启，
 * 本命名空间不做热切换，不写生产训练记录。
 */
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { isSandboxActive } from '../sandbox-mode';
import { ipcOk, ipcErr, IpcResult } from '../ipc-result';
import { trainingService } from '../../services/training-service';

export function trainingSandboxGuardForTest(): IpcResult<never> | null {
  if (isSandboxActive()) return null;
  return ipcErr('SANDBOX_ONLY', '沙盘演练仅在训练沙箱模式中可用，请先到系统设置进入训练沙箱并重启。');
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerTrainingHandlers(_ctx: IpcContext): void {
  function guard() {
    return trainingSandboxGuardForTest();
  }

  ipcMain.handle('training:start', (_event, params: unknown) => {
    const g = guard();
    if (g) return g;
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    try {
      return ipcOk(trainingService.startSession(params as { caseRef?: string; taskId?: unknown; trainee?: string | null }));
    } catch (e) {
      return ipcErr('START_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('training:action', async (_event, sessionId: unknown, overrides: unknown, bookId?: unknown) => {
    const g = guard();
    if (g) return g;
    try {
      return ipcOk(await trainingService.applyAction(sessionId, overrides, bookId));
    } catch (e) {
      return ipcErr('ACTION_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('training:finish', (_event, sessionId: unknown) => {
    const g = guard();
    if (g) return g;
    try {
      return ipcOk(trainingService.finishSession(sessionId));
    } catch (e) {
      return ipcErr('FINISH_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('training:listSessions', (_event, limit?: unknown) => {
    const g = guard();
    if (g) return g;
    try {
      return ipcOk(trainingService.listSessions(limit));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });
}
