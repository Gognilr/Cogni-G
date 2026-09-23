import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { batchAlignmentService } from '../../services/batch-alignment-service';
import { taskBatchAlignmentService } from '../../services/task-batch-alignment-service';

const Input = z.object({
  process_code: z.string().trim().min(1).max(64),
  lab_results: z.array(z.object({ id: z.string().trim().min(1).max(128), sampled_at: z.string().trim().min(1).max(64), tested_at: z.string().trim().min(1).max(64).nullable().optional(), sample_no: z.string().trim().max(128).nullable().optional(), source_record_id: z.string().trim().max(128).nullable().optional() })).min(1).max(500),
  sample_lag_hours: z.number().finite().min(0).max(720).optional(), max_sample_lag_hours: z.number().finite().positive().max(720).optional(), ambiguity_margin: z.number().finite().min(0).max(1).optional(), product_batch_ids: z.array(z.string().trim().min(1).max(128)).max(500).optional(),
});

/** G4 是只读建议计算；确认成批和写审计由下游 F2 承担。 */
export function registerBatchAlignmentHandlers(_ctx: IpcContext): void {
  ipcMain.handle('batchAlignment:suggest', (_e, input: unknown) => {
    const parsed = parseIpcInput(Input, input); if (!parsed.ok) return parsed.result;
    try { return ipcOk(batchAlignmentService.align(parsed.data)); }
    catch (e) { return ipcErr('BATCH_ALIGNMENT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('batchAlignment:listTaskReviews', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({
      process_code: z.string().trim().min(1).max(64).optional(),
      limit: z.number().int().positive().max(500).optional(),
    }).strict(), raw ?? {});
    if (!parsed.ok) return parsed.result;
    try { return ipcOk(taskBatchAlignmentService.listPending(parsed.data.process_code, parsed.data.limit)); }
    catch (e) { return ipcErr('TASK_BATCH_ALIGNMENT_QUEUE_FAILED', (e as Error).message); }
  });
}
