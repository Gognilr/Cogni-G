import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { capabilityManager } from '../ipc-capabilities';
import { parseIpcInput } from '../ipc-policy';
import { z } from 'zod';
import { modelRegistryService } from '../../services/model-registry-service';
import { modelCardService } from '../../services/model-card-service';

function positiveId(value: unknown, name: string): number | null {
  const raw = String(value).trim();
  if (!/^(?:[1-9]\d*)$/.test(raw)) return null;
  const id = parseInt(raw, 10);
  return Number.isSafeInteger(id) ? id : null;
}

/** M3：模型注册表是全局 ML 发布边界，所有写操作限定管理员；审批/激活另需一次性 capability。 */
export function registerModelRegistryHandlers(ctx: IpcContext): void {
  const actor = () => {
    const user = ctx.currentUser();
    return { userId: user.id, name: user.display_name || user.username, role: user.role };
  };
  const requireCapability = (token: unknown, op: 'model.registry.approve' | 'model.registry.activate') => {
    try { capabilityManager.consume(typeof token === 'string' ? token : '', op); return null; }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
  };
  const requireAdmin = (): ReturnType<typeof ipcErr> | null => {
    try { ctx.requireAdmin(); return null; }
    catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
  };
  const failure = (error: unknown, fallback: string) => {
    const value = error as { errorCode?: unknown; message?: unknown };
    return ipcErr(typeof value?.errorCode === 'string' ? value.errorCode : fallback, String(value?.message || '模型治理操作失败'));
  };

  ipcMain.handle('modelRegistry:list', (_event, processCode?: unknown) => {
    const auth = requireAdmin(); if (auth) return auth;
    try { return ipcOk(modelRegistryService.list(processCode)); }
    catch (e) { return ipcErr('MODEL_REGISTRY_LIST_FAILED', (e as Error).message); }
  });
  // V6.7 J38：训练收据清单。界面此前看不到任何一条训练收据，于是"注册成候选"
  // 这一步没有起点——注册 IPC 在、服务层在，只是谁也够不着（与 J37 同型的死层）。
  ipcMain.handle('modelRegistry:listTrainingReceipts', (_event, input?: unknown) => {
    const auth = requireAdmin(); if (auth) return auth;
    const parsed = parseIpcInput(
      z.object({ processCode: z.string().trim().max(64).optional(), limit: z.number().int().positive().max(50).optional() }).optional(),
      input,
    );
    if (!parsed.ok) return parsed.result;
    try { return ipcOk(modelRegistryService.listTrainingReceipts(parsed.data?.processCode, parsed.data?.limit)); }
    catch (e) { return ipcErr('MODEL_REGISTRY_RECEIPTS_FAILED', (e as Error).message); }
  });
  ipcMain.handle('modelRegistry:registerCandidate', (_event, trainingRunEvidenceId: unknown) => {
    const auth = requireAdmin(); if (auth) return auth;
    if (positiveId(trainingRunEvidenceId, 'trainingRunEvidenceId') == null) return ipcErr('INVALID_PARAM', 'trainingRunEvidenceId 不合法');
    try { return ipcOk(modelRegistryService.registerCandidate(trainingRunEvidenceId, actor())); }
    catch (e) { return failure(e, 'MODEL_REGISTRY_REGISTER_FAILED'); }
  });
  ipcMain.handle('modelRegistry:validate', (_event, modelId: unknown) => {
    const auth = requireAdmin(); if (auth) return auth;
    if (positiveId(modelId, 'modelId') == null) return ipcErr('INVALID_PARAM', 'modelId 不合法');
    try { return ipcOk(modelRegistryService.validate(modelId, actor())); }
    catch (e) { return failure(e, 'MODEL_REGISTRY_VALIDATE_FAILED'); }
  });
  ipcMain.handle('modelRegistry:approve', (_event, modelId: unknown, note: unknown, token?: unknown) => {
    const auth = requireAdmin(); if (auth) return auth;
    if (positiveId(modelId, 'modelId') == null || typeof note !== 'string' || !note.trim()) return ipcErr('INVALID_PARAM', 'modelId 或审批意见不合法');
    const capability = requireCapability(token, 'model.registry.approve'); if (capability) return capability;
    try { return ipcOk(modelRegistryService.approve(modelId, note, actor())); }
    catch (e) { return failure(e, 'MODEL_REGISTRY_APPROVE_FAILED'); }
  });
  ipcMain.handle('modelRegistry:activate', (_event, modelId: unknown, note: unknown, token?: unknown) => {
    const auth = requireAdmin(); if (auth) return auth;
    if (positiveId(modelId, 'modelId') == null || typeof note !== 'string' || !note.trim()) return ipcErr('INVALID_PARAM', 'modelId 或发布说明不合法');
    const capability = requireCapability(token, 'model.registry.activate'); if (capability) return capability;
    try { return ipcOk(modelRegistryService.activate(modelId, note, actor())); }
    catch (e) { return failure(e, 'MODEL_REGISTRY_ACTIVATE_FAILED'); }
  });
  ipcMain.handle('modelRegistry:rollback', (_event, modelId: unknown, reason: unknown, token?: unknown) => {
    const auth = requireAdmin(); if (auth) return auth;
    if (positiveId(modelId, 'modelId') == null || typeof reason !== 'string' || !reason.trim()) return ipcErr('INVALID_PARAM', 'modelId 或回滚原因不合法');
    const capability = requireCapability(token, 'model.registry.activate'); if (capability) return capability;
    try { return ipcOk(modelRegistryService.activate(modelId, reason, actor(), true)); }
    catch (e) { return failure(e, 'MODEL_REGISTRY_ROLLBACK_FAILED'); }
  });
  // M6：模型卡读取/生成仅面向管理员；生成前会重新复核 M3 训练、Hash 与制品证据，
  // 不能以任意 model_version 字符串伪造卡片或发布结论。
  ipcMain.handle('modelRegistry:generateCard', (_event, modelId: unknown) => {
    const auth = requireAdmin(); if (auth) return auth;
    if (positiveId(modelId, 'modelId') == null) return ipcErr('INVALID_PARAM', 'modelId 不合法');
    try { return ipcOk(modelCardService.generate(modelId, actor())); }
    catch (e) { return ipcErr('MODEL_CARD_GENERATE_FAILED', (e as Error).message); }
  });
  ipcMain.handle('modelRegistry:getCard', (_event, modelId: unknown) => {
    const auth = requireAdmin(); if (auth) return auth;
    if (positiveId(modelId, 'modelId') == null) return ipcErr('INVALID_PARAM', 'modelId 不合法');
    try { return ipcOk(modelCardService.get(modelId)); }
    catch (e) { return ipcErr('MODEL_CARD_GET_FAILED', (e as Error).message); }
  });
  ipcMain.handle('modelRegistry:recordIndustrialValidation', (_event, modelId: unknown, record: unknown, token?: unknown) => {
    const auth = requireAdmin(); if (auth) return auth;
    if (positiveId(modelId, 'modelId') == null) return ipcErr('INVALID_PARAM', 'modelId 不合法');
    const capability = requireCapability(token, 'model.registry.approve'); if (capability) return capability;
    try { return ipcOk(modelCardService.recordIndustrialValidation(modelId, record, actor())); }
    catch (e) { return ipcErr('MODEL_CARD_INDUSTRIAL_VALIDATION_FAILED', (e as Error).message); }
  });
  ipcMain.handle('modelRegistry:releaseGate', (_event, modelId: unknown) => {
    const auth = requireAdmin(); if (auth) return auth;
    if (positiveId(modelId, 'modelId') == null) return ipcErr('INVALID_PARAM', 'modelId 不合法');
    try { return ipcOk(modelCardService.releaseGate(modelId)); }
    catch (e) { return ipcErr('MODEL_CARD_RELEASE_GATE_FAILED', (e as Error).message); }
  });
}
