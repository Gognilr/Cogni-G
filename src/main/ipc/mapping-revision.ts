/** 映射版本只读查询与影响预览；发布映射后的补齐由持久重算作业接管。 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { getDatabase } from '../database';
import { parseIpcInput } from '../ipc-policy';
import { ipcErr, ipcOk, type IpcResult } from '../ipc-result';
import { auditRepository } from '../../repositories/audit-repository';
import { MappingRevisionRepository } from '../../repositories/mapping-revision-repository';
import {
  GetMappingRevisionSnapshotSchema,
  ListMappingRevisionHistorySchema,
  MappingRevisionService,
  MappingRevisionServiceError,
  PreviewMappingRevisionImpactSchema,
} from '../../services/mapping-revision-service';
import type {
  MappingRevisionAuditEvent,
} from '../../shared/types/mapping-revision';

function service(): MappingRevisionService {
  const repository = new MappingRevisionRepository(getDatabase());
  return new MappingRevisionService(repository, {
    write(event: MappingRevisionAuditEvent): void {
      auditRepository.writeAuditLog({
        action_code: event.actionCode,
        action_target_type: event.targetType,
        action_target_uuid: event.targetId,
        operator_name: event.actor.operatorName,
        detail_json: JSON.stringify(event.detail),
      });
    },
  });
}

function mappingRevisionError(error: unknown, fallbackCode: string): IpcResult<never> {
  if (error instanceof MappingRevisionServiceError) return ipcErr(error.errorCode, error.message);
  return ipcErr(fallbackCode, (error as Error).message);
}


/**
 * IPC 边界 schema：与服务内部的 zod 校验是两道独立门，不是重复劳动。
 * 服务可被脚本/回归直连调用，IPC 必须在跨进程边界先拒绝畸形入参
 * （`ipc-new-handler-gate` 规则②硬要求 parseIpcInput）。
 */
const ListReceiptsByScopeSchema = z.tuple([
  z.enum(['SCOPED', 'LEGACY_UNSCOPED']),
  z.number().int().positive().max(5_000).optional(),
]);

export function registerMappingRevisionHandlers(ctx: IpcContext): void {
  // ── 不可变 revision 历史与单版本快照（只读，管理员）─────────────────────
  // “回退”只读取旧快照供管理员重新发布为 next revision；这里没有直接写回、
  // 改状态或移动 current_mapping_revision 的通道。
  ipcMain.handle('mappingRevision:listHistory', (_event, raw: unknown) => {
    const parsed = parseIpcInput(ListMappingRevisionHistorySchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      return ipcOk(service().listRevisionHistory(parsed.data));
    } catch (error) {
      return mappingRevisionError(error, 'MAPPING_REVISION_HISTORY_FAILED');
    }
  });

  ipcMain.handle('mappingRevision:getSnapshot', (_event, raw: unknown) => {
    const parsed = parseIpcInput(GetMappingRevisionSnapshotSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      return ipcOk(service().getRevisionSnapshot(parsed.data));
    } catch (error) {
      return mappingRevisionError(error, 'MAPPING_REVISION_SNAPSHOT_FAILED');
    }
  });

  // ── 影响预览（只读，管理员）───────────────────────────────────────────────
  ipcMain.handle('mappingRevision:previewImpact', (_event, raw: unknown) => {
    try {
      ctx.requireAdmin();
    } catch (error) {
      return ipcErr('UNAUTHORIZED', (error as Error).message);
    }
    const parsed = parseIpcInput(PreviewMappingRevisionImpactSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      return ipcOk(service().previewRevisionImpact(parsed.data));
    } catch (error) {
      return mappingRevisionError(error, 'MAPPING_REVISION_PREVIEW_FAILED');
    }
  });

  // ── 按作用域检索冻结回执（只读，管理员）──────────────────────────────────
  // scope 取 'SCOPED' | 'LEGACY_UNSCOPED'；主要用途是让 LEGACY_UNSCOPED 回执
  // （无 profile 三元组，previewImpact 查不到）也能被检索、追溯上游失效范围。
  ipcMain.handle('mappingRevision:listReceiptsByScope', (_event, scope: unknown, limit?: unknown) => {
    try {
      ctx.requireAdmin();
    } catch (error) {
      return ipcErr('UNAUTHORIZED', (error as Error).message);
    }
    const parsed = parseIpcInput(ListReceiptsByScopeSchema, [scope, limit ?? undefined]);
    if (!parsed.ok) {
      // 保留原有稳定错误码：前端按码判断，不解析中文。
      return ipcErr('MAPPING_REVISION_SCOPE_INVALID', 'scope 必须是 SCOPED 或 LEGACY_UNSCOPED，limit 必须是正整数');
    }
    const [scopeValue, parsedLimit] = parsed.data;
    try {
      return ipcOk(service().listReceiptsByScope(scopeValue, parsedLimit));
    } catch (error) {
      return mappingRevisionError(error, 'MAPPING_REVISION_LIST_FAILED');
    }
  });
}
