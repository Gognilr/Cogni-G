/**
 * V6.0 A1 运行模式 IPC（runtime:* 命名空间）
 *
 * · runtime:getMode      —— 只读当前模式（免 token，供 A2 顶部状态条与各页面读取）；
 * · runtime:listProfiles —— 只读模式变更历史（admin，治理页下钻用）；
 * · runtime:switchMode   —— 高危写：admin + 一次性 Capability Token（op=runtime.switchMode）。
 *   切换会改变全系统证据门的严格度（禁演示数据 / 禁测试模型晋级 / 禁降级出正式建议），
 *   故刻意不给会话级复用 TTL，一次切换验证一次。
 *
 * 切换成功后向渲染进程广播 `runtime:modeChanged`，A2 状态条据此即时刷新，无需轮询。
 * 三个 channel 均按 ipc-new-handler-gate 要求：ipcOk/ipcErr 返回 + parseIpcInput 校验入参。
 */
import { app, ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { capabilityManager } from '../ipc-capabilities';
import {
  getActiveMode, listRuntimeProfiles, switchMode, RUNTIME_MODES,
} from '../../services/runtime-mode-service';

const NoInputSchema = z.undefined().optional();
const SwitchModeSchema = z.object({
  mode: z.enum(RUNTIME_MODES),
  capabilityToken: z.string().trim().min(1),
});

export function registerRuntimeHandlers(ctx: IpcContext): void {
  // 只读：当前运行模式 + 可选模式清单（免 token；仍受 withAuthGate 登录门约束）。
  ipcMain.handle('runtime:getMode', (_event, input?: unknown) => {
    const parsed = parseIpcInput(NoInputSchema, input); if (!parsed.ok) return parsed.result;
    try {
      // packaged：是否打包安装版（首启向导据此决定「许可证一步是否必需、不可跳过」，S1-6 / R20）
      return ipcOk({ mode: getActiveMode(), modes: [...RUNTIME_MODES], packaged: app.isPackaged });
    } catch (e) {
      return ipcErr('RUNTIME_MODE_READ_FAILED', (e as Error).message);
    }
  });

  // 只读：模式变更历史（admin）。
  ipcMain.handle('runtime:listProfiles', (_event, input?: unknown) => {
    const parsed = parseIpcInput(NoInputSchema, input); if (!parsed.ok) return parsed.result;
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      return ipcOk(listRuntimeProfiles());
    } catch (e) {
      return ipcErr('RUNTIME_PROFILE_LIST_FAILED', (e as Error).message);
    }
  });

  // 高危：切换运行模式（admin + runtime.switchMode 一次性 token）。
  ipcMain.handle('runtime:switchMode', (_event, mode: unknown, capabilityToken?: unknown) => {
    const parsed = parseIpcInput(SwitchModeSchema, {
      mode: typeof mode === 'string' ? mode.trim().toUpperCase() : mode,
      capabilityToken,
    });
    if (!parsed.ok) return parsed.result;
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try { capabilityManager.consume(parsed.data.capabilityToken, 'runtime.switchMode'); }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
    try {
      const actorName = (() => { try { return ctx.currentUser().display_name; } catch { return '系统'; } })();
      const profile = switchMode(parsed.data.mode, { name: actorName });
      try {
        ctx.getMainWindow()?.webContents.send('runtime:modeChanged', { mode: profile.mode });
      } catch { /* 广播失败不影响切换本身 */ }
      return ipcOk(profile);
    } catch (e) {
      return ipcErr('RUNTIME_MODE_SWITCH_FAILED', (e as Error).message);
    }
  });
}
