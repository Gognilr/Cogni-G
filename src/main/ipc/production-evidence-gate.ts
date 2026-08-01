import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { productionEvidenceGateService } from '../../services/production-evidence-gate-service';
import { boundedJsonRecord } from '../ipc-json-limits';

const Id = z.string().trim().min(1).max(128);

/** 七维原始输入（宽松容错，归一化在服务层做）。 */
const RawDims = z.object({
  dataGrade: z.string().trim().max(16).nullable().optional(),
  modelStatus: z.string().trim().max(32).nullable().optional(),
  ood: z.string().trim().max(32).nullable().optional(),
  ruleVerdict: z.string().trim().max(32).nullable().optional(),
  ruleBlocked: z.boolean().optional(),
  physicsCheckPassed: z.boolean().nullable().optional(),
  safety: z.string().trim().max(32).nullable().optional(),
  mv: z.string().trim().max(32).nullable().optional(),
  economic: z.string().trim().max(32).nullable().optional(),
  hierarchicalDivergence: z.boolean().optional(),
  missingEvidence: z.array(z.string().trim().max(256)).max(64).optional(),
});

const AssessSchema = z.object({ dims: RawDims });
const SnapshotSchema = z.object({
  task_id: z.number().int().positive(),
  recommendation_id: z.number().int().positive().nullable().optional(),
  batch_id: Id.nullable().optional(),
  dims: RawDims,
  refs: boundedJsonRecord({ maxBytes: 64 * 1024, maxDepth: 8, maxKeys: 512, maxArrayItems: 1000 }).optional(),
  capabilityToken: z.string().trim().min(1),
});

/**
 * N1：生产证据门联判 IPC。assess 纯判定只读；snapshot 落库须 capability（影响正式建议准入）。
 */
export function registerProductionEvidenceGateHandlers(ctx: IpcContext): void {
  const failure = (error: unknown, fallback: string) => {
    const value = error as { errorCode?: unknown; message?: unknown };
    return ipcErr(typeof value?.errorCode === 'string' ? value.errorCode : fallback, String(value?.message || '生产证据操作失败'));
  };
  ipcMain.handle('productionEvidence:assess', (_e, raw: unknown) => {
    const parsed = parseIpcInput(AssessSchema, raw); if (!parsed.ok) return parsed.result;
    try { return ipcOk(productionEvidenceGateService.assess(parsed.data.dims)); }
    catch (e) { return ipcErr('PRODUCTION_EVIDENCE_ASSESS_FAILED', (e as Error).message); }
  });

  ipcMain.handle('productionEvidence:snapshot', (_e, raw: unknown) => {
    const parsed = parseIpcInput(SnapshotSchema, raw); if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      ctx.assertEntityAccess('task', parsed.data.task_id, 'write');
    } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try { capabilityManager.verify(parsed.data.capabilityToken, 'production.evidence.snapshot', { reusable: true }); }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
    try {
      const { capabilityToken: _token, ...input } = parsed.data;
      const user = ctx.currentUser();
      return ipcOk(productionEvidenceGateService.snapshot({
        ...input, actor_user_id: user.id, actor_name: ctx.actor().name, actor_role: user.role,
      }));
    } catch (e) { return failure(e, 'PRODUCTION_EVIDENCE_SNAPSHOT_FAILED'); }
  });

  ipcMain.handle('productionEvidence:get', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ id: Id }), raw); if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      const snapshot = productionEvidenceGateService.get(parsed.data.id);
      if (snapshot) ctx.assertEntityAccess('task', Number(snapshot.task_id), 'read');
      return ipcOk(snapshot);
    }
    catch (e) { return ipcErr('PRODUCTION_EVIDENCE_READ_FAILED', (e as Error).message); }
  });

  ipcMain.handle('productionEvidence:listByTask', (_e, raw: unknown) => {
    const parsed = parseIpcInput(z.object({ task_id: z.number().int().positive(), limit: z.number().int().positive().max(500).optional() }), raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      ctx.assertEntityAccess('task', parsed.data.task_id, 'read');
      return ipcOk(productionEvidenceGateService.listByTask(parsed.data.task_id, parsed.data.limit));
    }
    catch (e) { return ipcErr('PRODUCTION_EVIDENCE_LIST_FAILED', (e as Error).message); }
  });
}
