import { ipcMain } from 'electron';
import { z } from 'zod';
import type { IpcContext } from '../ipc-context';
import { parseIpcInput } from '../ipc-policy';
import { ipcErr, ipcOk } from '../ipc-result';
import { getDatabase } from '../database';
import { recordDedicatedLabCellReview } from '../../services/lab-cell-review-service';
import { listRegisteredLabReceipts, verifyRegisteredLabReceipt } from '../../services/lab-receipt-verification-service';

const task = z.object({ taskId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict();
const verify = task.extend({ ticket: z.string().regex(/^[0-9a-f]{64}$/) });

/** 仅当前任务。不给渲染层可枚举的血缘/模型/观测 ID，不收身份、回执、时点或实际值。 */
export function registerLabReceiptReviewHandlers(ctx: IpcContext): void {
  ipcMain.handle('labCellReview:listReceipts', (_event, raw: unknown) => {
    const input = parseIpcInput(task, raw);
    if (!input.ok) return input.result;
    try {
      ctx.requireAuth();
      ctx.assertEntityAccess('task', input.data.taskId, 'read');
      return ipcOk(listRegisteredLabReceipts(getDatabase(), input.data));
    } catch {
      return ipcErr('ENTITY_ACCESS_DENIED', '该任务当前不可核验');
    }
  });
  ipcMain.handle('labCellReview:verifyReceipt', (_event, raw: unknown) => {
    const input = parseIpcInput(verify, raw);
    if (!input.ok) return input.result;
    try {
      ctx.requireAuth();
      ctx.assertEntityAccess('task', input.data.taskId, 'read');
      return ipcOk(verifyRegisteredLabReceipt(getDatabase(), input.data, recordDedicatedLabCellReview));
    } catch {
      return ipcErr('STATE_CONFLICT', '未能核验，请刷新任务并确认权限和原始记录');
    }
  });
}
