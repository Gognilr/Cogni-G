import { ipcMain } from 'electron';
import { kickRebindJobs } from '../rebind-scheduler';
import type { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { getDatabase } from '../database';
import { ipcErr, ipcOk, type IpcResult } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { auditRepository } from '../../repositories/audit-repository';
import {
  MappingExceptionRepository,
  MappingExceptionRepositoryError,
} from '../../repositories/mapping-exception-repository';
import {
  MappingRevisionRepository,
  MappingRevisionRepositoryError,
} from '../../repositories/mapping-revision-repository';
import {
  ApproveExceptionRuleSchema,
  AssignMappingExceptionSchema,
  FinishMappingExceptionSchema,
  MappingExceptionGetSchema,
  MappingExceptionListSchema,
  MappingExceptionService,
  MappingExceptionServiceError,
  MaterializeReceiptExceptionsSchema,
  PreviewExceptionRuleImpactSchema,
  ProposeMappingRuleSchema,
  SubmitMappingExceptionSchema,
  type MappingExceptionActor,
} from '../../services/mapping-exception-service';
import {
  SourceProfileError,
  SourceProfileService,
  type SourceProfileAuditEvent,
} from '../../services/source-profile-service';
import type { MappingExceptionAuditEvent } from '../../shared/types/mapping-exception';

function service(): MappingExceptionService {
  const database = getDatabase();
  const revisionRepository = new MappingRevisionRepository(database);
  const writeAudit = (
    actionCode: string,
    targetType: string,
    targetId: string,
    operatorName: string,
    detail: Record<string, unknown>,
  ): void => {
    auditRepository.writeAuditLog({
      action_code: actionCode,
      action_target_type: targetType,
      action_target_uuid: targetId,
      operator_name: operatorName,
      detail_json: JSON.stringify(detail),
    });
  };
  const sourceProfileService = new SourceProfileService(database, {
    write(event: SourceProfileAuditEvent): void {
      writeAudit(
        event.actionCode,
        event.targetType,
        event.targetId,
        event.actor.operatorName,
        event.detail,
      );
    },
  }, revisionRepository);
  return new MappingExceptionService(
    new MappingExceptionRepository(database),
    revisionRepository,
    sourceProfileService,
    {
      write(event: MappingExceptionAuditEvent): void {
        writeAudit(
          event.actionCode,
          event.targetType,
          event.targetId,
          event.actor.operatorName,
          event.detail,
        );
      },
    },
  );
}

function actor(ctx: IpcContext): MappingExceptionActor {
  const current = ctx.actor();
  return { userId: current.userId, operatorName: current.name };
}

function errorResult(error: unknown, fallbackCode: string): IpcResult<never> {
  if (error instanceof MappingExceptionServiceError
    || error instanceof MappingExceptionRepositoryError
    || error instanceof MappingRevisionRepositoryError
    || error instanceof SourceProfileError) {
    return ipcErr(error.errorCode, error.message);
  }
  return ipcErr(fallbackCode, (error as Error).message);
}

function requireAdminWrite(ctx: IpcContext, capabilityToken?: string): IpcResult<never> | null {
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

export function registerMappingExceptionHandlers(ctx: IpcContext): void {
  ipcMain.handle('mappingException:list', (_event, raw: unknown) => {
    const parsed = parseIpcInput(MappingExceptionListSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      return ipcOk(service().list(parsed.data, actor(ctx)));
    } catch (error) {
      return errorResult(error, 'MAPPING_EXCEPTION_LIST_FAILED');
    }
  });

  ipcMain.handle('mappingException:get', (_event, raw: unknown) => {
    const parsed = parseIpcInput(MappingExceptionGetSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      return ipcOk(service().get(parsed.data));
    } catch (error) {
      return errorResult(error, 'MAPPING_EXCEPTION_GET_FAILED');
    }
  });

  ipcMain.handle('mappingException:materializeReceipt', (_event, raw: unknown) => {
    const parsed = parseIpcInput(MaterializeReceiptExceptionsSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      return ipcOk(service().materializeReceipt(parsed.data, actor(ctx)));
    } catch (error) {
      return errorResult(error, 'MAPPING_EXCEPTION_MATERIALIZE_FAILED');
    }
  });

  ipcMain.handle('mappingException:submit', (_event, raw: unknown) => {
    const parsed = parseIpcInput(SubmitMappingExceptionSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      return ipcOk(service().submit(parsed.data, actor(ctx)));
    } catch (error) {
      return errorResult(error, 'MAPPING_EXCEPTION_SUBMIT_FAILED');
    }
  });

  ipcMain.handle('mappingException:proposeRule', (_event, raw: unknown) => {
    const parsed = parseIpcInput(ProposeMappingRuleSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      return ipcOk(service().proposeRule(parsed.data, actor(ctx)));
    } catch (error) {
      return errorResult(error, 'MAPPING_EXCEPTION_PROPOSE_FAILED');
    }
  });

  ipcMain.handle('mappingException:previewRuleImpact', (_event, raw: unknown) => {
    const parsed = parseIpcInput(PreviewExceptionRuleImpactSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      return ipcOk(service().previewRuleImpact(parsed.data));
    } catch (error) {
      return errorResult(error, 'MAPPING_EXCEPTION_PREVIEW_FAILED');
    }
  });

  ipcMain.handle(
    'mappingException:assign',
    (_event, raw: unknown, capabilityToken?: string) => {
      const parsed = parseIpcInput(AssignMappingExceptionSchema, raw);
      if (!parsed.ok) return parsed.result;
      const auth = requireAdminWrite(ctx, capabilityToken);
      if (auth) return auth;
      try {
        return ipcOk(service().assign(parsed.data, actor(ctx)));
      } catch (error) {
        return errorResult(error, 'MAPPING_EXCEPTION_ASSIGN_FAILED');
      }
    },
  );

  ipcMain.handle(
    'mappingException:approveRule',
    (_event, raw: unknown, capabilityToken?: string) => {
      const parsed = parseIpcInput(ApproveExceptionRuleSchema, raw);
      if (!parsed.ok) return parsed.result;
      const auth = requireAdminWrite(ctx, capabilityToken);
      if (auth) return auth;
      try {
        const approved = service().approveRule(parsed.data, actor(ctx));
        kickRebindJobs();
        return ipcOk(approved);
      } catch (error) {
        return errorResult(error, 'MAPPING_EXCEPTION_APPROVE_FAILED');
      }
    },
  );

  ipcMain.handle(
    'mappingException:finish',
    (_event, raw: unknown, capabilityToken?: string) => {
      const parsed = parseIpcInput(FinishMappingExceptionSchema, raw);
      if (!parsed.ok) return parsed.result;
      const auth = requireAdminWrite(ctx, capabilityToken);
      if (auth) return auth;
      try {
        return ipcOk(service().finish(parsed.data, actor(ctx)));
      } catch (error) {
        return errorResult(error, 'MAPPING_EXCEPTION_FINISH_FAILED');
      }
    },
  );
}
