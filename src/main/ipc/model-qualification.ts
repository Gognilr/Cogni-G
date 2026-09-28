import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { capabilityManager } from '../ipc-capabilities';
import { modelQualificationService } from '../../services/model-qualification-service';
import { mlReadinessConfigService } from '../../services/ml-readiness-config-service';
import { CAPABILITY_GATE_DEFINITIONS, type CapabilityKey } from '../../services/capability-gate-contract';

/** V6.7 J69：合法能力键取自契约，不在通道层另抄一份。 */
const CAPABILITY_KEYS = new Set<string>(CAPABILITY_GATE_DEFINITIONS.map(item => item.key));

const IdSchema = z.object({ modelId: z.number().int().positive() });
const ActiveThresholdsSchema = z.object({
  modelId: z.number().int().positive(),
  capability: z.string().refine(value => CAPABILITY_KEYS.has(value as CapabilityKey)).optional(),
});
const LatestListSchema = z.object({ modelIds: z.array(z.number().int().positive()).min(1).max(200) });
// R14（资格评估表单化）：passed 由服务端现算、不采信自报，改为可选；readiness_criteria / readiness_evidence 服务端从不读取，同样可选。
const GateSchema = z.object({ passed: z.boolean().optional(), evidence_reference: z.string().trim().max(500), metrics: z.record(z.unknown()).optional() });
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
  readiness_criteria: ReadinessCriteriaSchema.optional(), readiness_evidence: ReadinessEvidenceSchema.optional(),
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
  // V6.7 J69：能力键可选，默认 model_qualification（8 项全部可冻）。
  capability: z.string().refine(value => CAPABILITY_KEYS.has(value as CapabilityKey)).optional(),
  // V6.7 J63：读取方（ml-readiness-service）把它列为必填，冻结入口必须也收它，
  // 否则冻结成功但能力门读不回来，production_ready 恒 false。
  min_effective_samples: z.number().int().positive(),
  min_independent_batches: z.number().int().positive(),
  min_time_span_days: z.number().positive(),
  min_raw_material_domains: z.number().int().positive(),
  min_operating_domains: z.number().int().positive(),
  // V6.7 J69：下面四项**按能力声明**要求，故通道层只管形状、必填与否交服务层按契约判。
  // 通道层写死必填会把「不按目标判定」的能力挡在门外——那正是 J69 要修的裂口。
  min_verified_labels_per_target: z.number().int().positive().optional(),
  max_ood_rate: z.number().min(0).max(1).optional(),
  target_fields: z.array(z.string().trim().min(1)).max(64).optional(),
  engineering_tolerance_by_target: z.record(z.number().positive()).optional(),
  // Z1 ㊿：区间覆盖率下限此前不在通道 schema 里——zod 默认剥掉未知键，服务端永远收不到它；而生产模式下
  // 服务端要求 model_qualification 必须带这项（「当前没有默认值」），于是门槛在生产模式恒冻不了、资格恒不可达。
  min_interval_coverage: z.number().gt(0).max(1).nullable().optional(),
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
      const { modelId, capabilityToken: _token, capability, ...input } = parsed.data;
      const user = ctx.currentUser();
      return ipcOk(mlReadinessConfigService.freeze(modelId, input, {
        userId: user.id, name: ctx.actor().name, role: user.role,
      }, (capability as CapabilityKey | undefined) || undefined));
    } catch (e) { return failure(e, 'ML_READINESS_FREEZE_FAILED'); }
  });
  // V6.7 J69：该模型训练收据里声明的目标字段（只读）。冻结表单用它**预填** target_fields——
  // 模板给空数组会让用户照着填也过不去，而那些目标产品本来就知道。
  ipcMain.handle('modelQualification:declaredTargets', (_event, raw?: unknown) => {
    const parsed = parseIpcInput(IdSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    try { return ipcOk(mlReadinessConfigService.declaredTargets(parsed.data.modelId)); }
    catch (e) { return ipcErr('ML_READINESS_READ_FAILED', (e as Error).message); }
  });
  ipcMain.handle('modelQualification:activeThresholds', (_event, raw?: unknown) => {
    // V6.7 J69：可按能力读（默认 model_qualification），界面才能逐项显示"冻没冻"。
    const parsed = parseIpcInput(ActiveThresholdsSchema, raw); if (!parsed.ok) return parsed.result;
    const auth = requireAdmin(); if (auth) return auth;
    try {
      return ipcOk(mlReadinessConfigService.activeConfig(
        parsed.data.modelId, (parsed.data.capability as CapabilityKey | undefined) || undefined));
    } catch (e) { return ipcErr('ML_READINESS_READ_FAILED', (e as Error).message); }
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
