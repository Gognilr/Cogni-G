import { ipcMain } from 'electron';
import { getDatabase } from '../database';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { predictionObservationService } from '../../services/prediction-observation-service';

const Purpose = z.enum(['ANALYSIS', 'SHADOW']).optional();
const ModelId = z.number().int().positive().safe();
const Id = z.string().trim().min(1).max(128);
const Prediction = z.object({ model_registry_id: z.number().int().positive(), task_id: z.number().int().positive().nullable().optional(), batch_id: Id.nullable().optional(), target_field_code: Id, predicted_value: z.number().finite().nullable().optional(), predicted_lower: z.number().finite().nullable().optional(), predicted_upper: z.number().finite().nullable().optional(), capabilityToken: z.string().trim().min(1) });
const Actual = z.object({ id: Id, actual_value: z.number().finite(), actual_unit: z.string().trim().min(1).max(64).nullable().optional(), actual_lineage_id: Id.nullable().optional(), observed_at: z.string().trim().min(1).max(64).optional(), capabilityToken: z.string().trim().min(1) });

/** M1：写入预测/实绩均须可审计 capability，读覆盖率保持只读。 */
export function registerPredictionObservationHandlers(ctx: IpcContext): void {
  const actor = () => ctx.actor().name;
  const write = (token: string): ReturnType<typeof ipcErr> | null => { try { capabilityManager.verify(token, 'prediction.observation.edit', { reusable: true }); return null; } catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); } };
  const assertTaskOrAdmin = (taskId: number | null | undefined, action: 'read' | 'write'): void => {
    ctx.requireAuth();
    if (taskId == null) ctx.requireAdmin();
    else ctx.assertEntityAccess('task', taskId, action);
  };
  ipcMain.handle('predictionObservation:recordPrediction', (_e, raw: unknown) => {
    const parsed = parseIpcInput(Prediction, raw); if (!parsed.ok) return parsed.result;
    try { assertTaskOrAdmin(parsed.data.task_id, 'write'); }
    catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const auth = write(parsed.data.capabilityToken); if (auth) return auth;
    try { const { capabilityToken: _token, ...input } = parsed.data; return ipcOk(predictionObservationService.recordPrediction(input, actor())); } catch (e) { return ipcErr('PREDICTION_RECORD_FAILED', (e as Error).message); }
  });
  ipcMain.handle('predictionObservation:recordActual', (_e, raw: unknown) => {
    const parsed = parseIpcInput(Actual, raw); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); ctx.assertEntityAccess('prediction_observation', parsed.data.id, 'write'); }
    catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const auth = write(parsed.data.capabilityToken); if (auth) return auth;
    try { const { id, capabilityToken: _token, ...input } = parsed.data; return ipcOk(predictionObservationService.recordActual(id, input, actor())); } catch (e) { return ipcErr('ACTUAL_RECORD_FAILED', (e as Error).message); }
  });
  ipcMain.handle('predictionObservation:get', (_e, raw: unknown) => { const parsed = parseIpcInput(z.object({ id: Id }), raw); if (!parsed.ok) return parsed.result; try { ctx.requireAuth(); ctx.assertEntityAccess('prediction_observation', parsed.data.id, 'read'); return ipcOk(predictionObservationService.get(parsed.data.id)); } catch (e) { return ipcErr('PREDICTION_READ_FAILED', (e as Error).message); } });
  // 聚合沿用已授权的分析工艺；台账明细与影子用途只对当前有效管理员开放。
  function requireModelRead(modelId: number, adminOnly: boolean) {
    ctx.requireAuth();
    if (adminOnly) ctx.requireAdmin();
    const user = ctx.currentUser();
    const db = getDatabase();
    const valid = db.prepare("SELECT 1 FROM users WHERE id=? AND username=? AND is_active=1 AND role=? AND account_kind='human'")
      .get(user.id, user.username, user.role);
    if (!valid) throw new Error('UNAUTHORIZED');
    const model = db.prepare('SELECT process_code FROM ml_model_registry WHERE id=?').get(modelId) as { process_code: string } | undefined;
    if (!model?.process_code?.trim()) throw new Error('UNAUTHORIZED');
    productionBatchAccessService.assertProcessScope(user, model.process_code);
  }

  ipcMain.handle('predictionObservation:listByModel', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ model_registry_id: ModelId, limit: z.number().int().positive().max(200).optional(), purpose: Purpose }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    const { model_registry_id: modelId, limit, purpose } = parsed.data;
    try { requireModelRead(modelId, true); } catch { return ipcErr('UNAUTHORIZED', '无法确认当前模型的读取权限。'); }
    try { return ipcOk(predictionObservationService.listByModel(modelId, limit, purpose)); }
    catch (e) { return ipcErr('PREDICTION_LIST_FAILED', (e as Error).message); }
  });

  ipcMain.handle('predictionObservation:coverage', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ model_registry_id: ModelId, target_field_code: Id.optional(), purpose: Purpose }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    const { model_registry_id: modelId, target_field_code: target, purpose } = parsed.data;
    try { requireModelRead(modelId, purpose === 'SHADOW'); } catch { return ipcErr('UNAUTHORIZED', '无法确认当前模型的读取权限。'); }
    try { return ipcOk(predictionObservationService.coverage(modelId, target, purpose)); }
    catch (e) { return ipcErr('PREDICTION_COVERAGE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('predictionObservation:summaryForTask', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ task_id: z.number().int().positive() }), raw); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); ctx.assertEntityAccess('task', parsed.data.task_id, 'read'); }
    catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try { return ipcOk(predictionObservationService.summaryForTask(parsed.data.task_id)); }
    catch (e) { return ipcErr('PREDICTION_SUMMARY_FAILED', (e as Error).message); }
  });
}
