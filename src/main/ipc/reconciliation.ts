import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { auditRepository } from '../../repositories/audit-repository';
import { reconciliationService } from '../../services/reconciliation-service';

const Term = z.union([z.string().trim().min(1).max(128), z.object({ field_code: z.string().trim().min(1).max(128).optional(), fieldCode: z.string().trim().min(1).max(128).optional(), coefficient: z.number().finite().refine(v => v !== 0, 'coefficient 不能为 0').optional() })]);
const ModelInput = z.object({
  process_code: z.string().trim().min(1).max(64), name: z.string().trim().min(1).max(128),
  input_definition: z.array(Term).min(1).max(200), output_definition: z.array(Term).min(1).max(200),
  inventory_definition: z.array(Term).max(200).nullable().optional(), loss_definition: z.array(Term).max(200).nullable().optional(),
  tolerance: z.number().finite().gt(0).lt(1).nullable().optional(), status: z.enum(['draft', 'active', 'inactive']).optional(),
});
const ReconciliationValue = z.object({
  value: z.number().finite().nullable(),
  unit: z.string().trim().min(1).max(64),
  source: z.enum(['BATCH_FACT', 'FILE_IMPORT', 'MANUAL_VERIFIED']),
  source_record_id: z.string().trim().min(1).max(256),
}).strict();
const RunInput = z.object({
  model_id: z.string().trim().min(1).max(128),
  batch_id: z.string().trim().min(1).max(128),
  values: z.record(z.string().trim().min(1).max(128), ReconciliationValue)
    .refine(v => Object.keys(v).length <= 500, 'values 超出上限'),
}).strict();

export function registerReconciliationHandlers(ctx: IpcContext): void {
  const operator = () => { try { return ctx.currentUser().username; } catch { return '系统'; } };
  ipcMain.handle('reconciliation:listModels', (_e, processCode?: unknown) => {
    const p = parseIpcInput(z.string().trim().min(1).max(64).optional(), processCode); if (!p.ok) return p.result;
    try { return ipcOk(reconciliationService.list(p.data)); } catch (e) { return ipcErr('QUERY_FAILED', (e as Error).message); }
  });
  ipcMain.handle('reconciliation:getModel', (_e, id: unknown) => {
    const p = parseIpcInput(z.string().trim().min(1).max(128), id); if (!p.ok) return p.result;
    const model = reconciliationService.get(p.data); return model ? ipcOk(model) : ipcErr('NOT_FOUND', '协调模型不存在');
  });
  ipcMain.handle('reconciliation:saveModel', (_e, id: unknown, input: unknown, token?: unknown) => {
    const pid = parseIpcInput(z.string().trim().min(1).max(128).nullable(), id); if (!pid.ok) return pid.result;
    const p = parseIpcInput(ModelInput, input); if (!p.ok) return p.result;
    const pt = parseIpcInput(z.string().trim().min(1).max(4096), token); if (!pt.ok) return pt.result;
    try { capabilityManager.verify(pt.data, 'graph.edit', { reusable: true }); }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
    try {
      const saved = reconciliationService.save(pid.data, p.data as Parameters<typeof reconciliationService.save>[1], operator());
      auditRepository.writeAuditLog({ action_code: 'RECONCILIATION_MODEL_SAVED', action_target_type: 'reconciliation_model', action_target_uuid: String(saved.id), operator_name: operator(), detail_json: JSON.stringify({ process_code: saved.process_code, version: saved.version, status: saved.status }) });
      return ipcOk(saved);
    } catch (e) { return ipcErr('VALIDATION_FAILED', (e as Error).message); }
  });
  ipcMain.handle('reconciliation:run', async (_e, input: unknown) => {
    const p = parseIpcInput(RunInput, input); if (!p.ok) return p.result;
    try {
      const result = await reconciliationService.run(p.data);
      auditRepository.writeAuditLog({ action_code: 'RECONCILIATION_EXECUTED', action_target_type: 'reconciliation_run', action_target_uuid: result.run_id, operator_name: operator(), detail_json: JSON.stringify({ model_id: p.data.model_id, batch_id: p.data.batch_id, status: result.status, eliminated_count: result.eliminated.length }) });
      return ipcOk(result);
    } catch (e) { return ipcErr('RECONCILIATION_FAILED', (e as Error).message); }
  });
  ipcMain.handle('reconciliation:listRuns', (_e, modelId?: unknown, batchId?: unknown) => {
    const p = parseIpcInput(z.object({ modelId: z.string().trim().min(1).max(128).optional(), batchId: z.string().trim().min(1).max(128).optional() }), { modelId, batchId }); if (!p.ok) return p.result;
    try { return ipcOk(reconciliationService.listRuns(p.data.modelId, p.data.batchId)); } catch (e) { return ipcErr('QUERY_FAILED', (e as Error).message); }
  });
}
