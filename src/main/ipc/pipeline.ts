/**
 * V6.1 P1：流水线状态聚合器 IPC。
 *
 * `pipeline:getState` 是纯聚合读取，登录态即可调用，不验 Capability Token
 * ——与既有只读 IPC（historian:listBatches/getBatchDetail、batchLineage:list/card）同惯例。
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { PipelineStateError, pipelineStateService } from '../../services/pipeline-state-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';

const GetStateInput = z.object({ batchId: z.number().int().positive() });

export function registerPipelineHandlers(ctx: IpcContext): void {
  ipcMain.handle('pipeline:getState', (_event, raw: unknown) => {
    const parsed = parseIpcInput(GetStateInput, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
    } catch (error) {
      return ipcErr('UNAUTHORIZED', (error as Error).message);
    }
    try {
      productionBatchAccessService.assertImportBatch(ctx.currentUser(), parsed.data.batchId);
      return ipcOk(pipelineStateService.getState(parsed.data.batchId));
    } catch (error) {
      if (error instanceof PipelineStateError) return ipcErr(error.errorCode, error.message);
      return ipcErr('PIPELINE_STATE_FAILED', (error as Error).message);
    }
  });
}
