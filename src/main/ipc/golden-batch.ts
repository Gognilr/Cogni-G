import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { goldenBatchRepository } from '../../repositories/golden-batch-repository';
import { getDatabase } from '../database';
import { ipcOk, ipcErr } from '../ipc-result';

export function registerGoldenBatchHandlers(ctx: IpcContext): void {

  /** 列出所有启用的黄金批次（免 token） */
  ipcMain.handle('goldenBatch:list', () => {
    try {
      const actor = ctx.currentUser();
      if (actor.role === 'admin') {
        return ipcOk(goldenBatchRepository.listActive());
      }
      const rows = getDatabase().prepare(`
        SELECT gb.*, t.task_name, t.task_code, t.task_type
          FROM golden_batches gb
          JOIN analysis_tasks t ON t.id = gb.task_id
         WHERE gb.is_active = 1 AND t.creator_user_id = ?
         ORDER BY gb.pinned_at DESC
      `).all(actor.id);
      return ipcOk(rows);
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** 检查任务是否为黄金批次（免 token） */
  ipcMain.handle('goldenBatch:isGolden', (_event, taskId: number) => {
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'read');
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
    ctx.assertPositiveInt(taskId, 'taskId');
    ctx.assertEntityAccess('task', taskId, 'write');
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
    ctx.assertPositiveInt(id, 'id');
    ctx.assertEntityAccess('golden_batch', id, 'write');
    try {
      goldenBatchRepository.unpin(id);
      return ipcOk(true);
    } catch (e) {
      return ipcErr('UNPIN_FAILED', (e as Error).message);
    }
  });
}
