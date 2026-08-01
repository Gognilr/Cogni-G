import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { reconciliationService } from '../../services/reconciliation-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';

const Term = z.union([
  z.string().trim().min(1).max(128),
  z.object({
    field_code: z.string().trim().min(1).max(128).optional(),
    fieldCode: z.string().trim().min(1).max(128).optional(),
    stream_code: z.string().trim().min(1).max(128).optional(),
    boundary_role: z.enum([
      'EXTERNAL_FEED', 'PRODUCT', 'INTERNAL_RECYCLE', 'VENT', 'BLOWDOWN', 'LOSS',
      'INVENTORY_ACCUMULATION', 'REACTION_CONSUMPTION', 'REACTION_GENERATION',
      'PHASE_TRANSFER_IN', 'PHASE_TRANSFER_OUT',
      'ENTHALPY_IN', 'ENTHALPY_OUT', 'POWER_IN', 'POWER_OUT', 'HEAT_LOSS',
    ]).optional(),
    direction: z.enum(['IN', 'OUT', 'INTERNAL']).optional(),
    coefficient: z.number().finite().positive().optional(),
    density_field_code: z.string().trim().min(1).max(128).nullable().optional(),
    composition_field_code: z.string().trim().min(1).max(128).nullable().optional(),
    composition_role: z.enum(['COMPONENT_FRACTION', 'MOISTURE_FRACTION']).nullable().optional(),
  }).strict(),
]);
const ModelInput = z.object({
  process_code: z.string().trim().min(1).max(64), name: z.string().trim().min(1).max(128),
  input_definition: z.array(Term).min(1).max(200), output_definition: z.array(Term).min(1).max(200),
  inventory_definition: z.array(Term).max(200).nullable().optional(), loss_definition: z.array(Term).max(200).nullable().optional(),
  tolerance: z.number().finite().gt(0).lt(1).nullable().optional(), status: z.enum(['draft', 'active', 'inactive']).optional(),
  contract_version: z.union([z.literal(1), z.literal(2)]).optional(),
  balance_kind: z.enum(['MATERIAL', 'ENERGY']).optional(),
  system_boundary: z.string().trim().min(1).max(512).optional(),
  target_basis: z.enum(['MASS', 'MOLAR', 'VOLUME', 'ENERGY']).optional(),
  target_dry_or_wet: z.enum(['DRY', 'WET', 'NOT_APPLICABLE']).optional(),
  target_actual_or_standard: z.enum(['ACTUAL', 'STANDARD', 'NOT_APPLICABLE']).optional(),
  reference_temperature_c: z.number().finite().gt(-273.15).nullable().optional(),
  reference_pressure_kpa: z.number().finite().positive().nullable().optional(),
  applicable_modes: z.array(z.string().trim().min(1).max(128)).min(1).max(100).optional(),
  applicable_cycle_phases: z.array(z.string().trim().min(1).max(128)).min(1).max(100).optional(),
  valid_from: z.string().trim().min(1).max(64).nullable().optional(),
  valid_until: z.string().trim().min(1).max(64).nullable().optional(),
}).strict();
const ReconciliationValue = z.object({
  value: z.number().finite().nullable(),
  unit: z.string().trim().min(1).max(64),
  source: z.enum(['BATCH_FACT', 'FILE_IMPORT', 'MANUAL_VERIFIED']),
  source_record_id: z.string().trim().min(1).max(256),
  observed_at: z.string().trim().min(1).max(64).nullable().optional(),
  window_start: z.string().trim().min(1).max(64).nullable().optional(),
  window_end: z.string().trim().min(1).max(64).nullable().optional(),
}).strict();
const RunInput = z.object({
  model_id: z.string().trim().min(1).max(128),
  batch_id: z.string().trim().min(1).max(128),
  values: z.record(z.string().trim().min(1).max(128), ReconciliationValue)
    .refine(v => Object.keys(v).length <= 500, 'values 超出上限'),
  window_start: z.string().trim().min(1).max(64).optional(),
  window_end: z.string().trim().min(1).max(64).optional(),
  operating_mode: z.string().trim().min(1).max(128).optional(),
  cycle_phase: z.string().trim().min(1).max(128).optional(),
}).strict();

export function registerReconciliationHandlers(ctx: IpcContext): void {
  const actor = () => {
    const current = ctx.actor();
    return { userId: current.userId, name: current.name, role: current.role } as const;
  };
  ipcMain.handle('reconciliation:listModels', (_e, processCode?: unknown) => {
    const p = parseIpcInput(z.string().trim().min(1).max(64).optional(), processCode); if (!p.ok) return p.result;
    try {
      const current = ctx.currentUser();
      if (p.data) productionBatchAccessService.assertProcessScope(current, p.data);
      const rows = reconciliationService.list(p.data) as Array<Record<string, unknown> & { process_code: string }>;
      return ipcOk(p.data ? rows : productionBatchAccessService.filterProcesses(current, rows));
    } catch (e) { return ipcErr((e as { errorCode?: string }).errorCode || 'QUERY_FAILED', (e as Error).message); }
  });
  ipcMain.handle('reconciliation:getModel', (_e, id: unknown) => {
    const p = parseIpcInput(z.string().trim().min(1).max(128), id); if (!p.ok) return p.result;
    try {
      const model = reconciliationService.get(p.data);
      if (!model) return ipcErr('NOT_FOUND', '协调模型不存在');
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), String(model.process_code));
      return ipcOk(model);
    } catch (e) { return ipcErr((e as { errorCode?: string }).errorCode || 'QUERY_FAILED', (e as Error).message); }
  });
  ipcMain.handle('reconciliation:saveModel', (_e, id: unknown, input: unknown, token?: unknown) => {
    const pid = parseIpcInput(z.string().trim().min(1).max(128).nullable(), id); if (!pid.ok) return pid.result;
    const p = parseIpcInput(ModelInput, input); if (!p.ok) return p.result;
    const pt = parseIpcInput(z.string().trim().min(1).max(4096), token); if (!pt.ok) return pt.result;
    try { capabilityManager.verify(pt.data, 'graph.edit', { reusable: true }); }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
    try {
      const current = ctx.currentUser();
      if (pid.data) {
        const existing = reconciliationService.get(pid.data);
        if (!existing) return ipcErr('NOT_FOUND', '协调模型不存在');
        productionBatchAccessService.assertProcessScope(current, String(existing.process_code));
      }
      productionBatchAccessService.assertProcessScope(current, p.data.process_code);
      const saved = reconciliationService.save(pid.data, p.data as Parameters<typeof reconciliationService.save>[1], actor());
      return ipcOk(saved);
    } catch (e) { return ipcErr((e as { errorCode?: string }).errorCode || 'VALIDATION_FAILED', (e as Error).message); }
  });
  ipcMain.handle('reconciliation:approveModel', (_e, id: unknown, note: unknown, token?: unknown) => {
    const pid = parseIpcInput(z.string().trim().min(1).max(128), id); if (!pid.ok) return pid.result;
    const pn = parseIpcInput(z.string().trim().max(512).nullable().optional(), note); if (!pn.ok) return pn.result;
    const pt = parseIpcInput(z.string().trim().min(1).max(4096), token); if (!pt.ok) return pt.result;
    try { capabilityManager.verify(pt.data, 'graph.edit', { reusable: true }); }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
    try {
      const model = reconciliationService.get(pid.data);
      if (!model) return ipcErr('NOT_FOUND', '协调模型不存在');
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), String(model.process_code));
      return ipcOk(reconciliationService.approveModel(pid.data, actor(), pn.data));
    } catch (e) { return ipcErr((e as { errorCode?: string }).errorCode || 'APPROVAL_FAILED', (e as Error).message); }
  });
  ipcMain.handle('reconciliation:run', async (_e, input: unknown) => {
    const p = parseIpcInput(RunInput, input); if (!p.ok) return p.result;
    try {
      const current = ctx.currentUser();
      productionBatchAccessService.assert(current, p.data.batch_id, 'execute');
      const model = reconciliationService.get(p.data.model_id);
      if (!model) return ipcErr('NOT_FOUND', '协调模型不存在');
      productionBatchAccessService.assertProcessScope(current, String(model.process_code));
      const result = await reconciliationService.run(p.data, actor());
      return ipcOk(result);
    } catch (e) { return ipcErr((e as { errorCode?: string }).errorCode || 'RECONCILIATION_FAILED', (e as Error).message); }
  });
  ipcMain.handle('reconciliation:listRuns', (_e, modelId?: unknown, batchId?: unknown) => {
    const p = parseIpcInput(z.object({ modelId: z.string().trim().min(1).max(128).optional(), batchId: z.string().trim().min(1).max(128) }).strict(), { modelId, batchId }); if (!p.ok) return p.result;
    try {
      const current = ctx.currentUser();
      productionBatchAccessService.assert(current, p.data.batchId, 'read');
      if (p.data.modelId) {
        const model = reconciliationService.get(p.data.modelId);
        if (!model) return ipcErr('NOT_FOUND', '协调模型不存在');
        productionBatchAccessService.assertProcessScope(current, String(model.process_code));
      }
      return ipcOk(reconciliationService.listRuns(p.data.modelId, p.data.batchId));
    } catch (e) { return ipcErr((e as { errorCode?: string }).errorCode || 'QUERY_FAILED', (e as Error).message); }
  });
}
