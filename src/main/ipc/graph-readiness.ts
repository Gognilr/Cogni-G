import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { graphReadinessService } from '../../services/graph-readiness-service';

const GraphReadinessInput = z.object({
  process_code: z.string().trim().min(1).max(128),
}).strict();

/** V6.2 W4：只读、按工艺作用域的工业就绪度体检。 */
export function registerGraphReadinessHandlers(ctx: IpcContext): void {
  ipcMain.handle('graphReadiness:get', (_event, raw: unknown) => {
    const parsed = parseIpcInput(GraphReadinessInput, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      return ipcOk(graphReadinessService.get(parsed.data.process_code));
    } catch (error) {
      return ipcErr(
        (error as { code?: string; errorCode?: string }).code
          || (error as { errorCode?: string }).errorCode
          || 'GRAPH_READINESS_QUERY_FAILED',
        (error as Error).message,
      );
    }
  });
}
