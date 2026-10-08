import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { CAPABILITY_GATE_DEFINITIONS, CapabilityKey } from '../../services/capability-gate-contract';
import { mlReadinessService } from '../../services/ml-readiness-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { mlEngineStatusService } from '../../services/ml-engine-status-service';
import { mlEngineOrchestrator } from '../../services/ml-engine-orchestrator';
import { securityProfileForAuthorization } from '../ipc-capabilities';

const CAPABILITIES = new Set(CAPABILITY_GATE_DEFINITIONS.map(item => item.key));
const MlReadinessInput = z.object({
  process_code: z.string().trim().min(1).max(128),
  capability: z.string().refine(value => CAPABILITIES.has(value as CapabilityKey)),
  model_registry_id: z.number().int().positive().optional(),
}).strict();

export function registerMlReadinessHandlers(ctx: IpcContext): void {
  ipcMain.handle('mlReadiness:get', (_event, raw: unknown) => {
    const parsed = parseIpcInput(MlReadinessInput, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      return ipcOk(mlReadinessService.get({
        process_code: parsed.data.process_code,
        capability: parsed.data.capability as CapabilityKey,
        model_registry_id: parsed.data.model_registry_id,
      }));
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'ML_READINESS_QUERY_FAILED', (error as Error).message);
    }
  });

  ipcMain.handle('mlReadiness:coldStartStatus', (_event, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ process_code: z.string().trim().min(1).max(128) }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      return ipcOk(mlReadinessService.getProductionColdStartStatus(parsed.data.process_code));
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'ML_COLD_START_STATUS_FAILED', (error as Error).message);
    }
  });

  // V6.8 S3-4：驾驶舱「本厂数据引擎」只读卡的状态源。只读，无写通道；按工艺做范围校验。
  ipcMain.handle('mlEngine:status', (_event, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ process_code: z.string().trim().min(1).max(128) }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      return ipcOk(mlEngineStatusService.getStatus(parsed.data.process_code, { engineEnabled: mlEngineOrchestrator.enabled(), securityProfile: securityProfileForAuthorization() }));
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'ML_ENGINE_STATUS_FAILED', (error as Error).message);
    }
  });
}
