import { ipcMain } from 'electron';
import { getDatabase } from '../database';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { capabilityManager } from '../ipc-capabilities';
import { championChallengerService } from '../../services/champion-challenger-service';

const RecordSchema = z.object({
  model_registry_id: z.number().int().positive().safe(),
  process_code: z.string().trim().min(1).max(120),
  validation_type: z.enum(['TIME_HOLDOUT', 'BATCH_HOLDOUT', 'OOD', 'ENGINEERING_TOLERANCE', 'SHADOW']),
  dataset_snapshot_id: z.string().trim().min(1).max(200),
  metrics: z.record(z.string(), z.unknown()),
  pass: z.boolean(),
  supersedes_validation_id: z.string().trim().min(1).max(128).optional(),
  correction_reason: z.string().trim().min(1).max(500).optional(),
  capabilityToken: z.string().trim().min(1),
}).strict();
const ListSchema = z.object({ model_registry_id: z.number().int().positive().safe() });

/**
 * S5：`model_validation_runs` 的唯一应用层写 IPC。晋级门、图谱/ML 就绪度与模型资格
 * 四个读方继续各自直接查同一张表；本注册器只负责让服务端真实写入这张表成为可能，
 * 不改变任何读方查询逻辑。
 */
export function registerModelValidationHandlers(ctx: IpcContext): void {
  const requireAdmin = (): ReturnType<typeof ipcErr> | null => {
    try {
      ctx.requireAdmin();
      const user = ctx.currentUser();
      return getDatabase().prepare("SELECT 1 FROM users WHERE id=? AND username=? AND is_active=1 AND role='admin' AND account_kind='human'").get(user.id, user.username)
        ? null : ipcErr('UNAUTHORIZED', '管理员会话已变更，请重新登录。');
    } catch { return ipcErr('UNAUTHORIZED', '无法确认管理员身份。'); }
  };
  const actor = () => {
    const user = ctx.currentUser();
    return { userId: user.id, name: user.display_name || user.username, role: user.role } as const;
  };
  const failure = (error: unknown, fallback: string) => {
    const value = error as { errorCode?: unknown; message?: unknown };
    return ipcErr(typeof value?.errorCode === 'string' ? value.errorCode : fallback, String(value?.message || '模型验证记录操作失败'));
  };

  ipcMain.handle('modelValidation:record', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(RecordSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    try { capabilityManager.consume(parsed.data.capabilityToken, 'model.validation.record'); }
    catch (error) { return ipcErr('CAPABILITY_REQUIRED', (error as Error).message); }
    try {
      const { capabilityToken: _token, ...input } = parsed.data;
      return ipcOk(championChallengerService.recordValidationRun(input, actor()));
    } catch (error) { return failure(error, 'MODEL_VALIDATION_RECORD_FAILED'); }
  });

  ipcMain.handle('modelValidation:list', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(ListSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    try { return ipcOk(championChallengerService.listValidationRuns(parsed.data.model_registry_id)); }
    catch (error) { return failure(error, 'MODEL_VALIDATION_LIST_FAILED'); }
  });
}
