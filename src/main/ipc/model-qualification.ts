import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { capabilityManager } from '../ipc-capabilities';
import { modelQualificationService } from '../../services/model-qualification-service';
import { mlReadinessConfigService } from '../../services/ml-readiness-config-service';

const IdSchema = z.object({ modelId: z.number().int().positive() });
const LatestListSchema = z.object({ modelIds: z.array(z.number().int().positive()).min(1).max(200) });
const GateSchema = z.object({ passed: z.boolean(), evidence_reference: z.string().trim().max(500), metrics: z.record(z.unknown()).optional() });
const ReadinessCriteriaSchema = z.object({
  min_independent_batches: z.number().int().positive(), min_time_span_days: z.number().positive(),
  min_raw_material_domains: z.number().int().positive(), min_operating_domains: z.number().int().positive(),
  min_verified_labels_per_target: z.number().int().positive(),
  engineering_tolerance_by_target: z.record(z.number().positive()).refine(v => Object.keys(v).length > 0), max_ood_rate: z.number().min(0).max(1),
});
const ReadinessEvidenceSchema = z.object({
  real_independent_production_data: z.boolean(), independent_batch_count: z.number().int().nonnegative(), time_span_days: z.number().nonnegative(),
  raw_material_domain_count: z.number().int().nonnegative(), operating_domain_count: z.number().int().nonnegative(),
  verified_labels_by_target: z.record(z.number().nonnegative()), observed_ood_rate: z.number().min(0).max(1),
});
const AssessSchema = z.object({
  modelId: z.number().int().positive(), capabilityToken: z.string().trim().min(1), data_gate: GateSchema, time_holdout: GateSchema,
  batch_holdout: GateSchema, ood: GateSchema, engineering_tolerance: GateSchema, shadow: GateSchema,
  readiness_criteria: ReadinessCriteriaSchema, readiness_evidence: ReadinessEvidenceSchema,
  training_batch_count: z.number().int().nonnegative().optional(), validation_batch_count: z.number().int().nonnegative().optional(),
  training_time_start: z.string().trim().max(40).optional(), training_time_end: z.string().trim().max(40).optional(),
  validation_time_start: z.string().trim().max(40).optional(), validation_time_end: z.string().trim().max(40).optional(),
  raw_material_domain: z.record(z.unknown()).optional(), operating_domain: z.record(z.unknown()).optional(),
});

// V6.7 J40：预声明并冻结 readiness 门槛。阈值只能**先**声明，所以它是独立一条通道，
// 不跟 assess 混在一起（混在一起就等于"评价时顺手把门槛也写了"）。
const FreezeThresholdsSchema = z.object({
  modelId: z.number().int().positive(),
  capabilityToken: z.string().trim().min(1),
  reason: z.string().trim().min(1).max(500),
  min_independent_batches: z.number().int().positive(),
  min_time_span_days: z.number().positive(),
  min_raw_material_domains: z.number().int().positive(),
  min_operating_domains: z.number().int().positive(),
  min_verified_labels_per_target: z.number().int().positive(),
  max_ood_rate: z.number().min(0).max(1),
  target_fields: z.array(z.string().trim().min(1)).min(1).max(64),
  engineering_tolerance_by_target: z.record(z.number().positive()).refine(v => Object.keys(v).length > 0),
});

/** V6.0 K3：资格是 model_qualifications 的独立事实账；绝不改写注册表生命周期。 */
export function registerModelQualificationHandlers(ctx: IpcContext): void {
  const failure = (error: unknown, fallback: string) => {
    const value = error as { errorCode?: unknown; message?: unknown };
    return ipcErr(typeof value?.errorCode === 'string' ? value.errorCode : fallback, String(value?.message || '模型资格操作失败'));
  };
  const requireAdmin = (): ReturnType<typeof ipcErr> | null => {
    try { ctx.requireAdmin(); return null; } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
  };
  ipcMain.handle('modelQualification:latest', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(IdSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    try { return ipcOk(modelQualificationService.latest(parsed.data.modelId)); }
    catch (e) { return ipcErr('MODEL_QUALIFICATION_READ_FAILED', (e as Error).message); }
  });
  ipcMain.handle('modelQualification:listLatest', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(LatestListSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    try { return ipcOk(Object.fromEntries(parsed.data.modelIds.map(id => [id, modelQualificationService.latest(id)]))); }
    catch (e) { return ipcErr('MODEL_QUALIFICATION_READ_FAILED', (e as Error).message); }
  });
  ipcMain.handle('modelQualification:assess', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(AssessSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    try { capabilityManager.consume(parsed.data.capabilityToken, 'model.qualification.assess'); }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
    try {
      const { modelId, capabilityToken: _token, ...input } = parsed.data;
      const user = ctx.currentUser();
      return ipcOk(modelQualificationService.assess(modelId, {
        ...input, actor_name: ctx.actor().name, actor_user_id: user.id, actor_role: user.role,
      }));
    } catch (e) { return failure(e, 'MODEL_QUALIFICATION_ASSESS_FAILED'); }
  });
  ipcMain.handle('modelQualification:freezeThresholds', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(FreezeThresholdsSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    try { capabilityManager.consume(parsed.data.capabilityToken, 'model.qualification.assess'); }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
    try {
      const { modelId, capabilityToken: _token, ...input } = parsed.data;
      const user = ctx.currentUser();
      return ipcOk(mlReadinessConfigService.freeze(modelId, input, {
        userId: user.id, name: ctx.actor().name, role: user.role,
      }));
    } catch (e) { return failure(e, 'ML_READINESS_FREEZE_FAILED'); }
  });
  ipcMain.handle('modelQualification:activeThresholds', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(IdSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    try { return ipcOk(mlReadinessConfigService.activeConfig(parsed.data.modelId)); }
    catch (e) { return ipcErr('ML_READINESS_READ_FAILED', (e as Error).message); }
  });
  // V6.7 J53：资格进度只读投影。没有它，11 目标 × 30 条的门槛在界面上就是
  // 一个永远不亮的 QUALIFIED——差在哪、还差多少条、OOD 有没有超，用户一概看不见。
  ipcMain.handle('modelQualification:readinessProgress', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(IdSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    try { return ipcOk(modelQualificationService.readinessProgress(parsed.data.modelId)); }
    catch (e) { return ipcErr('MODEL_QUALIFICATION_READ_FAILED', (e as Error).message); }
  });
}
