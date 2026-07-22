/**
 * H6 训练沙箱模式 IPC（sandbox:* 命名空间）
 *
 * 切换方式 = 重启进入：enter/exit 写/删标记后，延迟一拍重启进程（先让 IPC 回执刷出），
 * 由 sandbox-mode.applySandboxRedirectAtStartup() 在下次启动时按标记决定 userData 指向。
 *
 * 鉴权：进入/退出都要求主进程管理员身份；"退出并清空沙箱目录"属于破坏性操作，
 * 在管理员身份之外额外要求一次性 Capability Token。
 */
import { ipcMain, app } from 'electron';
import { IpcContext } from '../ipc-context';
import { setIsQuitting } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { isSandboxActive, enterSandbox, exitSandbox, getSandboxDir } from '../sandbox-mode';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerSandboxHandlers(ctx: IpcContext): void {

  /** 延迟重启（先让本次 IPC 回执刷出，再走优雅退出钩子 stopMlService + closeDatabase） */
  function scheduleRelaunch(): void {
    setTimeout(() => {
      try { setIsQuitting(true); } catch { /* 忽略 */ }
      try { app.relaunch(); } catch { /* 忽略 */ }
      try { app.quit(); } catch { /* 忽略 */ }
    }, 400);
  }

  ipcMain.handle('sandbox:getStatus', () => {
    try {
      return ipcOk({ active: isSandboxActive(), sandboxDir: getSandboxDir() });
    } catch (e) {
      return ipcErr('STATUS_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('sandbox:enter', async (_event, params: unknown) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (isSandboxActive()) return ipcErr('ALREADY_SANDBOX', '已在沙箱模式中');
    const p = (params || {}) as { cloneProduction?: boolean };
    try {
      await enterSandbox({ cloneProduction: !!p.cloneProduction });
      scheduleRelaunch();
      return ipcOk({ relaunching: true });
    } catch (e) {
      return ipcErr('ENTER_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('sandbox:exit', (_event, params: unknown, token?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (!isSandboxActive()) return ipcErr('NOT_SANDBOX', '当前不在沙箱模式');
    const p = (params || {}) as { wipeSandbox?: boolean };
    if (p.wipeSandbox) {
      // 破坏性操作：要求一次性 Capability Token（op=sandbox.wipe）
      try {
        capabilityManager.verify(token || '', 'sandbox.wipe', { reusable: false });
      } catch (e) {
        return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
      }
    }
    try {
      exitSandbox({ wipeSandbox: !!p.wipeSandbox });
      scheduleRelaunch();
      return ipcOk({ relaunching: true });
    } catch (e) {
      return ipcErr('EXIT_FAILED', (e as Error).message);
    }
  });
}
