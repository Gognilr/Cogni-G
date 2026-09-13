import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { getDatabase } from '../database';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { auditRepository } from '../../repositories/audit-repository';
import {
  MappingRevisionRepository,
  MappingRevisionRepositoryError,
} from '../../repositories/mapping-revision-repository';
import {
  GovernedPublishSourceMappingRevisionSchema,
  ResolveExactMappingsSchema,
  SaveSourceProfileDraftSchema,
  SourceProfileError,
  SourceProfileListSchema,
  SourceProfileRefSchema,
  SourceProfileService,
  type SourceProfileActor,
  type SourceProfileAuditEvent,
} from '../../services/source-profile-service';
import { historianImportService } from '../../services/historian-import-service';

/** B2：渲染层请求体——**刻意不含 header_fingerprint_sha256**，指纹只能由主进程算。 */
const BindHeaderFingerprintRequestSchema = z.object({
  profile_id: z.string().uuid(),
  version: z.number().int().positive(),
  process_code: z.string().trim().min(1).max(128),
  file_path: z.string().trim().min(1).max(4_096),
}).strict();

function service(): SourceProfileService {
  const database = getDatabase();
  return new SourceProfileService(database, {
    write(event: SourceProfileAuditEvent): void {
      auditRepository.writeAuditLog({
        action_code: event.actionCode,
        action_target_type: event.targetType,
        action_target_uuid: event.targetId,
        operator_name: event.actor.operatorName,
        detail_json: JSON.stringify(event.detail),
      });
    },
  }, new MappingRevisionRepository(database));
}

function actor(ctx: IpcContext): SourceProfileActor {
  const current = ctx.actor();
  return { userId: current.userId, operatorName: current.name };
}

function sourceError(error: unknown, fallbackCode: string) {
  if (error instanceof SourceProfileError) return ipcErr(error.errorCode, error.message);
  if (error instanceof MappingRevisionRepositoryError) return ipcErr(error.errorCode, error.message);
  return ipcErr(fallbackCode, (error as Error).message);
}

function requireAdminWrite(ctx: IpcContext, capabilityToken?: string) {
  try {
    ctx.requireAdmin();
  } catch (error) {
    return ipcErr('UNAUTHORIZED', (error as Error).message);
  }
  try {
    capabilityManager.verify(capabilityToken || '', 'historian.import', { reusable: true });
    return null;
  } catch (error) {
    const code = (error as { errorCode?: string }).errorCode || 'CAPABILITY_REQUIRED';
    return ipcErr(code, (error as Error).message);
  }
}

export function registerSourceProfileHandlers(ctx: IpcContext): void {
  ipcMain.handle('sourceProfile:list', (_event, raw: unknown) => {
    const parsed = parseIpcInput(SourceProfileListSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      return ipcOk(service().list(parsed.data));
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_LIST_FAILED');
    }
  });

  ipcMain.handle('sourceProfile:saveDraft', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(SaveSourceProfileDraftSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      return ipcOk(service().saveDraft(parsed.data, actor(ctx)));
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_SAVE_FAILED');
    }
  });

  ipcMain.handle('sourceProfile:publish', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(SourceProfileRefSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      return ipcOk(service().publish(parsed.data, actor(ctx)));
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_PUBLISH_FAILED');
    }
  });

  ipcMain.handle('sourceProfile:disable', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(SourceProfileRefSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      return ipcOk(service().disable(parsed.data, actor(ctx)));
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_DISABLE_FAILED');
    }
  });

  /**
   * V6.7 B2：认领本次文件的表头强指纹。
   *
   * 渲染进程只能给「哪份文件 + 哪个工艺 + 认领到哪个来源档案」，**不能传指纹本身**——
   * 与 historian-import-service 的 B7 边界同口径（调用方不得注入 fingerprint/headers/
   * columns/profile id）。指纹一律取自主进程本次真实解析出的决策计划。
   *
   * 三道前置，缺一不认领：
   *   ① 计划必须是「没选出来源档案」的状态（选出来了说明本就不缺指纹）；
   *   ② 请求认领的档案必须出现在本次计划的候选里（即它确实按元数据匹配了这份文件）；
   *   ③ 服务层再验一次「当前指纹为 NULL」（首次认领）。
   */
  ipcMain.handle('sourceProfile:bindHeaderFingerprint', async (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(BindHeaderFingerprintRequestSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      const preview = await historianImportService.previewFile(parsed.data.file_path, {
        automaticMapping: { processCode: parsed.data.process_code },
      });
      const automatic = preview.automaticMapping;
      const plan = automatic?.plan ?? null;
      if (!plan) {
        return ipcErr(
          'SOURCE_PROFILE_FINGERPRINT_NOT_APPLICABLE',
          automatic?.blockReason || '本次文件未能生成映射决策，无法认领表头。',
        );
      }
      if (plan.source_profile) {
        return ipcErr(
          'SOURCE_PROFILE_FINGERPRINT_NOT_APPLICABLE',
          '本次文件已能唯一匹配到来源档案，无需认领表头。',
        );
      }
      const candidate = plan.source_profile_candidates.find(
        item => item.profile_id === parsed.data.profile_id && item.version === parsed.data.version,
      );
      if (!candidate) {
        return ipcErr(
          'SOURCE_PROFILE_FINGERPRINT_NOT_APPLICABLE',
          '该来源档案不在本次文件的候选范围内，不能认领这份表头。',
        );
      }
      return ipcOk(service().bindHeaderFingerprint({
        profile_id: parsed.data.profile_id,
        version: parsed.data.version,
        header_fingerprint_sha256: plan.header_fingerprint_sha256,
      }, actor(ctx)));
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_FINGERPRINT_BIND_FAILED');
    }
  });

  ipcMain.handle('sourceProfile:listLegacyExactMappings', (_event) => {
    const parsed = parseIpcInput(z.undefined(), undefined);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      return ipcOk(service().listLegacyExactMappings());
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_LEGACY_LIST_FAILED');
    }
  });

  ipcMain.handle('fieldMapping:publishRevision', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(GovernedPublishSourceMappingRevisionSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      return ipcOk(service().publishMappingRevision(parsed.data, actor(ctx)));
    } catch (error) {
      return sourceError(error, 'SOURCE_MAPPING_PUBLISH_FAILED');
    }
  });

  ipcMain.handle('fieldMapping:resolveExact', (_event, raw: unknown) => {
    const parsed = parseIpcInput(ResolveExactMappingsSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      return ipcOk(service().resolveExactMappings(parsed.data));
    } catch (error) {
      return sourceError(error, 'SOURCE_MAPPING_RESOLVE_FAILED');
    }
  });
}
