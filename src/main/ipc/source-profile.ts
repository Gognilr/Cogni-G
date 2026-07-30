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
