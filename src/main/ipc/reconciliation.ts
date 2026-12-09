import { mlEngineOrchestrator } from '../../services/ml-engine-orchestrator';
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { reconciliationService } from '../../services/reconciliation-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';

export function registerReconciliationHandlers(ctx: IpcContext): void {
  mlEngineOrchestrator.registerGraphBalanceProvider();
  const actor = () => {
    const current = ctx.actor();
    return { userId: current.userId, name: current.name, role: current.role } as const;
  };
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
}
