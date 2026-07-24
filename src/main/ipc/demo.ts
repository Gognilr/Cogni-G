import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { demoDataService } from '../../services/demo-data-service';

// O2：针状焦演示数据「一键载入 / 一键清除」的高危 IPC 门禁（demo:* 命名空间）。
// 设计边界：数据构造/SQL 归 G6（demo-data-service），本模块只负责安全那一半——
//   · install / clear = 破坏性管理动作 → admin + demo.manage 一次性 token（consume，防重放）；
//   · status = 只读，免 token，供 UI 决定按钮态；
//   · 幂等由 service 保证（重复载入只补缺、重复清除 = 0 变更）。
export function registerDemoHandlers(ctx: IpcContext): void {
  // 载入/清除共用：先 admin 门，再一次性消费 demo.manage token（严格一次一验，不给会话级复用）。
  function requireDemoManage(token?: string): ReturnType<typeof ipcErr> | null {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try { capabilityManager.consume(token || '', 'demo.manage'); return null; }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
  }

  // 只读：演示数据安装态 + 分项统计（免 token）。
  ipcMain.handle('demo:status', () => {
    try {
      return ipcOk(demoDataService.getStatus());
    } catch (e) {
      return ipcErr('STATUS_FAILED', (e as Error).message);
    }
  });

  // 高危：载入针状焦演示数据（admin + demo.manage token）。
  ipcMain.handle('demo:install', (_event, token?: string) => {
    const authErr = requireDemoManage(token);
    if (authErr) return authErr;
    try { return ipcOk(demoDataService.installNeedleCokeDemoData()); }
    catch (e) {
      // V6.0 A1：生产模式拒绝给独立错误码，UI 可据此提示"请先切换运行模式"而非当作故障重试。
      const code = (e as { errorCode?: string }).errorCode === 'RUNTIME_MODE_FORBIDDEN'
        ? 'RUNTIME_MODE_FORBIDDEN' : 'INSTALL_FAILED';
      return ipcErr(code, (e as Error).message);
    }
  });

  // 高危：整体清除针状焦演示数据（admin + demo.manage token，按 pack_id / 演示标记批量删）。
  ipcMain.handle('demo:clear', (_event, token?: string) => {
    const authErr = requireDemoManage(token);
    if (authErr) return authErr;
    try { return ipcOk(demoDataService.clearNeedleCokeDemoData()); }
    catch (e) { return ipcErr('CLEAR_FAILED', (e as Error).message); }
  });
}
