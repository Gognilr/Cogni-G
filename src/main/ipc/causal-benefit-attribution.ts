import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { causalBenefitAttributionService } from '../../services/causal-benefit-attribution-service';

const Task = z.object({ task_id: z.number().int().positive() });
export function registerCausalBenefitAttributionHandlers(ctx: IpcContext) {
  ipcMain.handle('causalAttribution:attribute', async (_e, raw: unknown) => {
    const p = parseIpcInput(Task.extend({ capabilityToken: z.string().trim().min(1) }), raw); if (!p.ok) return p.result;
    try {
      ctx.requireAuth();
      ctx.assertEntityAccess('task', p.data.task_id, 'execute');
      capabilityManager.consume(p.data.capabilityToken, 'causal.attribution.run');
      return ipcOk(await causalBenefitAttributionService.attribute(p.data.task_id));
    }
    catch (e) { return ipcErr('CAUSAL_ATTRIBUTION_FAILED', (e as Error).message); }
  });
  ipcMain.handle('causalAttribution:list', (_e, raw: unknown) => {
    const p = parseIpcInput(Task, raw); if (!p.ok) return p.result;
    try {
      ctx.requireAuth();
      ctx.assertEntityAccess('task', p.data.task_id, 'read');
      return ipcOk(causalBenefitAttributionService.list(p.data.task_id));
    }
    catch (e) { return ipcErr('CAUSAL_ATTRIBUTION_READ_FAILED', (e as Error).message); }
  });
}
