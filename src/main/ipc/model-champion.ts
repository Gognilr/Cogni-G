import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { capabilityManager } from '../ipc-capabilities';
import { championChallengerService } from '../../services/champion-challenger-service';

const EvaluateSchema = z.object({
  candidate_model_registry_id: z.number().int().positive(),
  champion_model_registry_id: z.number().int().positive().optional(),
  capabilityToken: z.string().trim().min(1),
});
const PromoteSchema = z.object({
  candidate_model_registry_id: z.number().int().positive(),
  note: z.string().trim().min(1).max(1000),
  capabilityToken: z.string().trim().min(1),
});
const RollbackSchema = z.object({
  process_code: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(1).max(1000),
  capabilityToken: z.string().trim().min(1),
});
const AutoRollbackSchema = z.object({
  process_code: z.string().trim().min(1).max(120),
  signal: z.object({
    circuit_open: z.boolean(),
    shadow_failure_rate: z.number().min(0).max(1).optional(),
    constraint_violation_rate: z.number().min(0).max(1).optional(),
    reason: z.string().trim().max(1000).optional(),
  }),
  capabilityToken: z.string().trim().min(1),
});

export function registerModelChampionHandlers(ctx: IpcContext): void {
  const requireAdmin = (): ReturnType<typeof ipcErr> | null => {
    try { ctx.requireAdmin(); return null; } catch (error) { return ipcErr('UNAUTHORIZED', (error as Error).message); }
  };
  const actor = () => {
    const user = ctx.currentUser();
    return { userId: user.id, name: user.display_name || user.username, role: user.role } as const;
  };
  const consume = (token: string, op: string): ReturnType<typeof ipcErr> | null => {
    try { capabilityManager.consume(token, op); return null; }
    catch (error) { return ipcErr('CAPABILITY_REQUIRED', (error as Error).message); }
  };
  const failure = (error: unknown, fallback: string) => {
    const value = error as { errorCode?: unknown; message?: unknown };
    return ipcErr(typeof value?.errorCode === 'string' ? value.errorCode : fallback, String(value?.message || 'Champion/Challenger 操作失败'));
  };

  ipcMain.handle('modelChampion:evaluate', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(EvaluateSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    const capability = consume(parsed.data.capabilityToken, 'model.champion.evaluate'); if (capability) return capability;
    try { return ipcOk(championChallengerService.evaluate(parsed.data.candidate_model_registry_id, {
      champion_model_registry_id: parsed.data.champion_model_registry_id, actor: actor(),
    })); } catch (error) { return failure(error, 'MODEL_CHAMPION_EVALUATE_FAILED'); }
  });

  ipcMain.handle('modelChampion:promote', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(PromoteSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    const capability = consume(parsed.data.capabilityToken, 'model.champion.promote'); if (capability) return capability;
    try { return ipcOk(championChallengerService.promote(parsed.data.candidate_model_registry_id, parsed.data.note, actor())); }
    catch (error) { return failure(error, 'MODEL_CHAMPION_PROMOTE_FAILED'); }
  });

  ipcMain.handle('modelChampion:rollback', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(RollbackSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    const capability = consume(parsed.data.capabilityToken, 'model.champion.rollback'); if (capability) return capability;
    try { return ipcOk(championChallengerService.rollback(parsed.data.process_code, parsed.data.reason, actor())); }
    catch (error) { return failure(error, 'MODEL_CHAMPION_ROLLBACK_FAILED'); }
  });

  ipcMain.handle('modelChampion:autoRollback', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(AutoRollbackSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    const capability = consume(parsed.data.capabilityToken, 'model.champion.rollback'); if (capability) return capability;
    try { return ipcOk(championChallengerService.automaticRollback(parsed.data.process_code, parsed.data.signal, actor())); }
    catch (error) { return failure(error, 'MODEL_CHAMPION_AUTO_ROLLBACK_FAILED'); }
  });
}
