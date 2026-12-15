/**
 * V6.4 A2：数据目录变更 IPC（`dataLocation:*` 命名空间）。
 *
 * 启动期的重定向与 fail-closed 判据在 `src/main/data-location.ts`；本模块只提供
 * **应用内的变更入口**，做三件启动期做不了的事：鉴权、把库和 ML 服务先放开、搬完重启。
 *
 * 三条纪律：
 * ① **先放开文件再搬**。Windows 上只要主库连接还开着、ML 子进程还占着 `ml/`，
 *    整目录搬迁就会 EBUSY。顺序固定为 停 ML → 关库 → 搬 → 写指针 → 重启。
 * ② **失败要能回到能用的状态**。库已经关了，直接返回错误会留下一个连不上库的界面；
 *    仅在原位与指针一致、没有遗留搬迁标记时恢复连接；不可打开空库。
 * ③ **沙箱模式下拒绝**。沙箱本身就是一次 userData 重定向，两层重定向叠加后
 *    "指针指向哪"和"实际在哪"会彻底对不上，而这正是 A1-F 那类事故的温床。
 */
import { ipcMain, app, dialog } from 'electron';
import path from 'path';
import { z } from 'zod';
import type { IpcContext } from '../ipc-context';
import { setIsQuitting } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';
import { canReopenDataDir, changeDataDir, clearPointer, defaultUserDataDir, pointerFilePath } from '../data-location';
import { MAIN_DB_FILE_NAME } from '../user-data-layout';
import { isSandboxActive } from '../sandbox-mode';
import { closeDatabase, initDatabase } from '../database';
import { getMlStatus, setMlUserStopped, startMlService, stopMlService } from '../bootstrap';
import { dbReadWorkerService } from '../db-read-worker-service';
import { auditRepository } from '../../repositories/audit-repository';
import { closeLogStream, makeLogger, resumeLogStream } from '../logger';

const log = makeLogger('A2');

export const DATA_DIR_CAPABILITY_OP = 'datadir.change';

const changeSchema = z.object({ targetDir: z.string().min(1).max(1024) }).strict();

export function registerDataLocationHandlers(ctx: IpcContext): void {
  let relocationPending = false;

  /** 延迟重启：先让本次 IPC 回执刷出，再走优雅退出钩子。与沙箱切换同一范式。 */
  function scheduleRelaunch(): void {
    setTimeout(() => {
      try { setIsQuitting(true); } catch { /* 忽略 */ }
      try { app.relaunch(); } catch { /* 忽略 */ }
      try { app.quit(); } catch { /* 忽略 */ }
    }, 600);
  }

  /**
   * 搬迁前后的公共流程。`move` 只负责"把数据挪到哪、指针怎么写"，其余（鉴权、
   * 放开文件、失败恢复、审计、重启）在这里一次写对。
   */
  async function performRelocation(
    actionCode: string,
    operatorName: string,
    move: (currentDir: string, defaultDir: string) => { movedTo: string; skipped: string[] },
  ) {
    if (relocationPending) return ipcErr('RELOCATION_IN_PROGRESS', '数据目录正在变更，请等待应用重启');
    const currentDir = app.getPath('userData');
    const defaultDir = defaultUserDataDir();

    // 审计必须写在关库**之前**——关了就写不进去了。故记的是"发起变更"这个事实，
    // 成败由日志和下一次启动的实际目录佐证，不在这里假装已经成功。
    try {
      auditRepository.writeAuditLog({
        action_code: actionCode,
        action_target_type: 'system',
        action_target_id: 0,
        operator_name: operatorName,
        detail_json: JSON.stringify({ from: currentDir, default_dir: defaultDir }),
      });
    } catch (e) {
      return ipcErr('AUDIT_UNAVAILABLE', `审计不可用，已阻断数据目录变更：${(e as Error).message}`);
    }

    relocationPending = true;
    const mlStatus = getMlStatus();
    let databaseClosed = false;
    let result: { movedTo: string; skipped: string[] };
    try {
      setMlUserStopped(true);
      stopMlService();
      await closeLogStream();
      await dbReadWorkerService.close();
      closeDatabase();
      databaseClosed = true;
      result = move(currentDir, defaultDir);
    } catch (e) {
      const message = (e as Error).message;
      if (databaseClosed && !canReopenDataDir(defaultDir, currentDir)) {
        // 保持 relocationPending，避免二次搬迁、恢复旧日志或重启后误开空库。
        return ipcErr('RECOVERY_REQUIRED', message + '。已阻止重开，请先核对数据目录与迁移记录。');
      }
      resumeLogStream();
      log.error(`数据目录变更失败：${message}`);
      // 搬迁未开始，或已完整退回原位。
      try {
        if (databaseClosed) initDatabase();
        setMlUserStopped(mlStatus.userStopped);
        if (mlStatus.running && !mlStatus.userStopped) startMlService();
      } catch (reopen) {
        log.error('变更失败后恢复服务失败：' + (reopen as Error).message);
        return ipcErr('RECOVERY_REQUIRED', message + '。原目录服务未恢复，请先核对：' + currentDir);
      }
      relocationPending = false;
      return ipcErr('CHANGE_FAILED', message);
    }

    resumeLogStream(result.movedTo);
    log.info(`数据目录已变更：${currentDir} → ${result.movedTo}`
      + (result.skipped.length > 0 ? `（目标已存在同名项，跳过：${result.skipped.join('、')}）` : ''));
    scheduleRelaunch();
    return ipcOk({ movedTo: result.movedTo, skipped: result.skipped, relaunching: true });
  }

  ipcMain.handle('dataLocation:getStatus', (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const dataDir = app.getPath('userData');
      const defaultDir = defaultUserDataDir();
      return ipcOk({
        dataDir,
        defaultDir,
        isDefault: path.resolve(dataDir) === path.resolve(defaultDir),
        pointerFile: pointerFilePath(defaultDir),
        mainDbPath: path.join(dataDir, MAIN_DB_FILE_NAME),
        sandboxActive: isSandboxActive(),
      });
    } catch (e) {
      return ipcErr('STATUS_FAILED', (e as Error).message);
    }
  });

  /** 选目录。单独一个 handler 是因为渲染层拿不到真实路径，只能由主进程弹系统对话框。 */
  ipcMain.handle('dataLocation:browse', async (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const r = await dialog.showOpenDialog({
        title: '选择数据目录（建议选择非系统盘、且在 IT 备份范围内的卷）',
        properties: ['openDirectory', 'createDirectory'],
      });
      return ipcOk({ canceled: r.canceled, dir: r.canceled ? '' : (r.filePaths[0] || '') });
    } catch (e) {
      return ipcErr('BROWSE_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('dataLocation:change', (_event, input: unknown, token?: string) => {
    const parsed = parseIpcInput(changeSchema, input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (isSandboxActive()) {
      return ipcErr('SANDBOX_ACTIVE', '沙箱模式下不能变更数据目录。请先退出沙箱回到生产模式再变更。');
    }
    const capErr = consumeCapabilityOrErr(token, DATA_DIR_CAPABILITY_OP, {
      targetType: 'system', targetId: 0, operatorName: ctx.actor().name,
    });
    if (capErr) return capErr;

    return performRelocation('data_dir_change', ctx.actor().name, (currentDir, defaultDir) =>
      changeDataDir(currentDir, defaultDir, parsed.data.targetDir));
  });

  /**
   * 改回默认目录：先把数据搬回默认目录，**搬成功之后**才删指针。
   * 顺序与 `changeDataDir` 同理——先删指针再搬，搬失败就成了"指针没了、数据还在外面"，
   * 下次启动会在默认目录新建空库，正是 A2 全篇在防的那件事。
   */
  ipcMain.handle('dataLocation:resetToDefault', (_event, input: unknown, token?: string) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    if (isSandboxActive()) {
      return ipcErr('SANDBOX_ACTIVE', '沙箱模式下不能变更数据目录。请先退出沙箱回到生产模式再变更。');
    }
    if (path.resolve(app.getPath('userData')) === path.resolve(defaultUserDataDir())) {
      return ipcErr('ALREADY_DEFAULT', '当前已经在默认数据目录，无需恢复。');
    }
    const capErr = consumeCapabilityOrErr(token, DATA_DIR_CAPABILITY_OP, {
      targetType: 'system', targetId: 0, operatorName: ctx.actor().name,
    });
    if (capErr) return capErr;

    return performRelocation('data_dir_reset', ctx.actor().name, (currentDir, defaultDir) => {
      const moved = changeDataDir(currentDir, defaultDir, defaultDir);
      // changeDataDir 已原子写入指向默认目录的有效指针。仅清理冗余指针失败时，
      // 保留已提交的结果；不得误走回滚、重开旧库。
      try { clearPointer(defaultDir); } catch (e) { log.warn((e as Error).message); }
      return moved;
    });
  });
}
