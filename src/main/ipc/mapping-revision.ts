/**
 * V6.1 B8 · 映射版本影响预览 + 安全回灌 IPC（mappingRevision:* 命名空间）
 *
 * 背景：`MappingRevisionService`（previewRevisionImpact / freezeImportReceipt /
 * backfillSelectedReceipts）此前没有任何 IPC 出口——服务与仓储都已实现并通过
 * TC61-MAPREV-001~009 专项测试，但全仓无消费者。本文件只补 IPC 接线，不改写
 * service/repository 的既有语义。
 *
 * 鉴权与写法对齐 `source-profile.ts`：
 * - 影响预览为只读操作，仅要求管理员登录（ctx.requireAdmin()）。
 * - 安全回灌是写操作：管理员 + Capability Token（复用 'historian.import'，
 *   与数据导入中心其余写操作同一会话级 token，避免同页面内重复弹窗验证）+
 *   Zod 输入 schema 校验（服务内部已做，这里仅做 IPC 边界的原始类型防御）+
 *   事务内同步审计（MappingRevisionService 内部经 auditSink 写 audit_logs，
 *   与批次回执/回灌记录同一事务提交）+ 幂等 key 防重复提交。
 *
 * 冻结回执（freezeImportReceipt）不在本文件暴露：按 V6.1 B8 任务边界，冻结只能
 * 发生在 historian-import-service.importFile() 的正式导入成功路径内，不允许
 * 前端单独调用把任意映射计划安到某个历史批次上。
 *
 * v60 扩 schema 后追加 `mappingRevision:listReceiptsByScope`（只读）：
 * LEGACY_UNSCOPED 回执没有 profile 三元组，previewRevisionImpact 是按 profile
 * 定位查询、天然查不到它们——如果没有这条按 mapping_scope 检索的出口，"无作用域"
 * 事实虽然落库仍等于对外不可见，违背本次扩 schema 的初衷（上游失效要能传播到它）。
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { getDatabase } from '../database';
import { parseIpcInput } from '../ipc-policy';
import { ipcErr, ipcOk, type IpcResult } from '../ipc-result';
import { auditRepository } from '../../repositories/audit-repository';
import { MappingRevisionRepository } from '../../repositories/mapping-revision-repository';
import {
  BackfillSelectedReceiptsSchema,
  GetMappingRevisionSnapshotSchema,
  ListMappingRevisionHistorySchema,
  MappingRevisionService,
  MappingRevisionServiceError,
  PreviewMappingRevisionImpactSchema,
} from '../../services/mapping-revision-service';
import type {
  MappingRevisionActor,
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

function actor(ctx: IpcContext): MappingRevisionActor {
  const current = ctx.actor();
  return { userId: current.userId, operatorName: current.name };
}

function mappingRevisionError(error: unknown, fallbackCode: string): IpcResult<never> {
  if (error instanceof MappingRevisionServiceError) return ipcErr(error.errorCode, error.message);
  return ipcErr(fallbackCode, (error as Error).message);
}

function requireBackfillWriteToken(ctx: IpcContext, capabilityToken?: string): IpcResult<never> | null {
  try {
    ctx.requireAdmin();
  } catch (error) {
    return ipcErr('UNAUTHORIZED', (error as Error).message);
  }
  try {
    // 与数据导入中心其余写操作复用同一会话级 token（见 ipc-capabilities.ts 的
    // 'historian.import' 8h TTL 注释）：安全回灌本质是导入中心内的补录动作。
    capabilityManager.verify(capabilityToken || '', 'historian.import', { reusable: true });
    return null;
  } catch (error) {
    const code = (error as { errorCode?: string }).errorCode || 'CAPABILITY_REQUIRED';
    return ipcErr(code, (error as Error).message);
  }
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

  // ── 安全回灌（写操作：管理员 + Capability Token + 明确选择的回执集合）──────
  ipcMain.handle(
    'mappingRevision:backfillSelectedReceipts',
    (_event, raw: unknown, capabilityToken?: string) => {
      const auth = requireBackfillWriteToken(ctx, capabilityToken);
      if (auth) return auth;
      const parsed = parseIpcInput(BackfillSelectedReceiptsSchema, raw);
      if (!parsed.ok) return parsed.result;
      try {
        return ipcOk(service().backfillSelectedReceipts(parsed.data, actor(ctx)));
      } catch (error) {
        return mappingRevisionError(error, 'MAPPING_REVISION_BACKFILL_FAILED');
      }
    },
  );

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
