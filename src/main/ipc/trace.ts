import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { batchTraceService } from '../../services/batch-trace-service';
import { batchLineageEventService, BatchLineageEventInput } from '../../services/batch-lineage-event-service';
import { getDatabase } from '../database';
import { parseIpcInput } from '../ipc-policy';
import { z } from 'zod';

/** B3：批次种类的唯一合法枚举，与 batch-trace-service.BatchKind、v85 的 CHECK 约束同源。 */
const BatchKindSchema = z.enum(['material', 'production', 'product']);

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
  // B3：批次码候选列表（只读）。界面据此把手输框换成选择器。
  ipcMain.handle('trace:listBatchCodes', (_event, kind: unknown) => {
    const parsed = parseIpcInput(BatchKindSchema, kind);
    if (!parsed.ok) return parsed.result;
    try { return ipcOk(batchTraceService.listBatchCodes(parsed.data)); }
    catch (e) { return ipcErr('TRACE_LIST_CODES_FAILED', (e as Error).message); }
  });
  ipcMain.handle('trace:impact', (_event, kind: string, code: string) => {
    try { return ipcOk(batchTraceService.impactSet(kind, code)); }
    catch (e) { return ipcErr('TRACE_IMPACT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('trace:addEdge', (_event, params: any, token?: string) => {
    const taskId = params && params.task_id != null ? Number(params.task_id) : null;
    if (taskId !== null) {
      ctx.assertPositiveInt(taskId, 'task_id');
      ctx.assertEntityAccess('task', taskId, 'write');
    }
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
  // R4：事件是 append-only 的事实账本；旧 batch_genealogy 边继续负责图遍历兼容。
  ipcMain.handle('trace:listEvents', (_event, taskId?: unknown) => {
    const id = taskId == null ? undefined : parseInt(String(taskId), 10);
    if (id != null && (!Number.isFinite(id) || id <= 0)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    if (id !== undefined) {
      ctx.assertEntityAccess('task', id, 'read');
    }
    try {
      if (id === undefined && ctx.currentUser().role !== 'admin') {
        return ipcOk(getDatabase().prepare(
          'SELECT * FROM batch_lineage_events WHERE task_id IS NULL ORDER BY occurred_at DESC, id DESC LIMIT 200',
        ).all());
      }
      return ipcOk(batchLineageEventService.list(id));
    }
    catch (e) { return ipcErr('TRACE_EVENT_LIST_FAILED', (e as Error).message); }
  });
  ipcMain.handle('trace:appendEvent', (_event, params: unknown, token?: string) => {
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '谱系事件参数不合法');
    const input = params as BatchLineageEventInput;
    const taskId = input.task_id != null ? Number(input.task_id) : null;
    if (taskId !== null) {
      ctx.assertPositiveInt(taskId, 'task_id');
      ctx.assertEntityAccess('task', taskId, 'write');
    }
    const authErr = requireTraceToken(token);
    if (authErr) return authErr;
    try {
      const user = ctx.currentUser();
      return ipcOk(batchLineageEventService.append(input, { userId: user.id, name: user.display_name || user.username }));
    } catch (e) { return ipcErr('TRACE_EVENT_APPEND_FAILED', (e as Error).message); }
  });
}
