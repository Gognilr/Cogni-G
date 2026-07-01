import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { goldenBatchRepository } from '../../repositories/golden-batch-repository';
import { getDatabase } from '../database';
import { ipcOk, ipcErr } from '../ipc-result';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerGoldenBatchHandlers(_ctx: IpcContext): void {

  /** 列出所有启用的黄金批次（免 token） */
  ipcMain.handle('goldenBatch:list', () => {
    try {
      return ipcOk(goldenBatchRepository.listActive());
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** 检查任务是否为黄金批次（免 token） */
  ipcMain.handle('goldenBatch:isGolden', (_event, taskId: number) => {
    try {
      return ipcOk(goldenBatchRepository.isGolden(taskId));
    } catch (e) {
      return ipcErr('CHECK_FAILED', (e as Error).message);
    }
  });

  /**
   * 钦定任务为黄金批次（免 token，但校验任务状态）。
   * 仅 feedback_completed / reviewing / review_completed / archived 状态可设。
   * 活跃上限 5 条；超出时返回警告（不阻断），由前端提示用户先停用旧的。
   */
  ipcMain.handle('goldenBatch:pin', (_event, taskId: number, label?: string) => {
    try {
      const db = getDatabase();
      const task = db.prepare('SELECT task_status FROM analysis_tasks WHERE id = ?').get(taskId) as
        { task_status: string } | undefined;
      if (!task) return ipcErr('TASK_NOT_FOUND', `任务 ${taskId} 不存在`);
      const allowed = ['feedback_completed', 'reviewing', 'review_completed', 'archived'];
      if (!allowed.includes(task.task_status)) {
        return ipcErr('INVALID_STATUS', '只有已完成反馈（及之后）的任务才能设为黄金批次');
      }
      const gb = goldenBatchRepository.pin(taskId, label);
      const activeCount = (db.prepare(
        'SELECT COUNT(*) AS n FROM golden_batches WHERE is_active = 1'
      ).get() as { n: number }).n;
      return ipcOk({ goldenBatch: gb, activeCount, warning: activeCount > 5 ? '活跃黄金批次已超过 5 个，建议停用部分旧批次' : null });
    } catch (e) {
      return ipcErr('PIN_FAILED', (e as Error).message);
    }
  });

  /** 停用黄金批次（不删除，保留记录，免 token） */
  ipcMain.handle('goldenBatch:unpin', (_event, id: number) => {
    try {
      goldenBatchRepository.unpin(id);
      return ipcOk(true);
    } catch (e) {
      return ipcErr('UNPIN_FAILED', (e as Error).message);
    }
  });
}
