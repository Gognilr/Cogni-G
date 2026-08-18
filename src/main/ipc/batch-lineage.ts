import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { auditRepository } from '../../repositories/audit-repository';
import { batchLineageService } from '../../services/batch-lineage-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { getDatabase } from '../database';

const Id = z.string().trim().min(1).max(128);
const Confirm = z.object({ batch_id: Id, process_window_id: Id, material_lot_ids: z.array(Id).min(1).max(200), lab_lineage_ids: z.array(Id).max(500).optional(), product_batch_id: Id.nullable().optional(), confidence: z.number().finite().min(0).max(1), note: z.string().trim().max(1000).nullable().optional() });
export function registerBatchLineageHandlers(ctx: IpcContext): void {
  const operator = () => { try { return ctx.currentUser().username; } catch { return '系统'; } };
  const editable = (token: unknown) => { const p = parseIpcInput(Id, token); if (!p.ok) return p.result; try { capabilityManager.verify(p.data, 'graph.edit', { reusable: true }); return null; } catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); } };
  ipcMain.handle('batchLineage:list', (_e, processCode?: unknown) => {
    const parsed = parseIpcInput(z.string().trim().min(1).max(64).optional(), processCode);
    if (!parsed.ok) return parsed.result;
    try {
      return ipcOk(productionBatchAccessService.list(ctx.currentUser(), parsed.data));
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'BATCH_LIST_FAILED', (error as Error).message);
    }
  });
  ipcMain.handle('batchLineage:card', (_e, batchId: unknown) => {
    const parsed = parseIpcInput(Id, batchId);
    if (!parsed.ok) return parsed.result;
    try {
      const actor = ctx.currentUser();
      productionBatchAccessService.assert(actor, parsed.data, 'read');
      const card = batchLineageService.card(parsed.data);
      return card ? ipcOk(productionBatchAccessService.projectCard(actor, card)) : ipcErr('NOT_FOUND', '生产批次不存在');
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'BATCH_CARD_FAILED', (error as Error).message);
    }
  });
  ipcMain.handle('batchLineage:listAssignableUsers', (_e, batchId: unknown) => {
    const parsed = parseIpcInput(Id, batchId);
    if (!parsed.ok) return parsed.result;
    try {
      return ipcOk(productionBatchAccessService.listAssignableUsers(ctx.currentUser(), parsed.data));
    } catch (error) {
      return ipcErr(
        (error as { errorCode?: string }).errorCode || 'BATCH_ASSIGNEE_LIST_FAILED',
        (error as Error).message,
      );
    }
  });
  ipcMain.handle('batchLineage:confirm', (_e, input: unknown, token: unknown) => {
    const parsed = parseIpcInput(Confirm, input);
    if (!parsed.ok) return parsed.result;
    try {
      const actor = ctx.currentUser();
      productionBatchAccessService.assert(actor, parsed.data.batch_id, 'write');
      const auth = editable(token);
      if (auth) return auth;
      // Q1：幂等回放——已确认的批次重复点击确认时返回已确认状态，而非抛"已确认锁定"错误。
      // 这不替代服务层事务内的 locked_at 检查（那是并发安全保证），只是让重复点击的 UX 更诚实。
      // ⚠ 必须放在 editable(token) 之后：首版放在能力令牌校验之前，等于让未持有效
      //   graph.edit 令牌的调用方也能经这个出口读到确认状态与质量等级，
      //   把一次写操作的鉴权门变成可绕过的读出口。
      const existing = getDatabase().prepare(
        'SELECT locked_at, data_quality_grade FROM production_batches WHERE id = ?'
      ).get(parsed.data.batch_id) as { locked_at: string | null; data_quality_grade: string | null } | undefined;
      if (existing?.locked_at) {
        return ipcOk({ already_confirmed: true, batch_id: parsed.data.batch_id, grade: existing.data_quality_grade });
      }
      const card = getDatabase().transaction(() => {
        const confirmed = batchLineageService.confirm(parsed.data, operator());
        auditRepository.writeAuditLog({
          action_code: 'PRODUCTION_BATCH_CONFIRMED',
          action_target_type: 'production_batch',
          action_target_uuid: parsed.data.batch_id,
          operator_name: operator(),
          detail_json: JSON.stringify({
            process_window_id: parsed.data.process_window_id,
            material_lot_ids: parsed.data.material_lot_ids,
            lab_lineage_ids: parsed.data.lab_lineage_ids || [],
            product_batch_id: parsed.data.product_batch_id || null,
            confidence: parsed.data.confidence,
            note: parsed.data.note || null,
          }),
        });
        return confirmed;
      })();
      return ipcOk(productionBatchAccessService.projectCard(actor, card));
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'BATCH_CONFIRM_FAILED', (error as Error).message);
    }
  });
  ipcMain.handle('batchLineage:bindQualityEvents', (_e, batchId: unknown, eventIds: unknown, token: unknown) => {
    const parsed = parseIpcInput(
      z.object({ batchId: Id, eventIds: z.array(Id).min(1).max(500) }),
      { batchId, eventIds },
    );
    if (!parsed.ok) return parsed.result;
    try {
      productionBatchAccessService.assert(ctx.currentUser(), parsed.data.batchId, 'write');
      const auth = editable(token);
      if (auth) return auth;
      const result = getDatabase().transaction(() => {
        const bound = batchLineageService.bindQualityEvents(parsed.data.batchId, parsed.data.eventIds);
        auditRepository.writeAuditLog({
          action_code: 'BATCH_QUALITY_EVENTS_BOUND',
          action_target_type: 'production_batch',
          action_target_uuid: parsed.data.batchId,
          operator_name: operator(),
          detail_json: JSON.stringify({ event_ids: parsed.data.eventIds, bound: bound.bound }),
        });
        return bound;
      })();
      return ipcOk(result);
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'BATCH_QUALITY_BIND_FAILED', (error as Error).message);
    }
  });
  /**
   * R30：质量例外处理入口。鉴权与 bindQualityEvents 同级——本条会改写批次的
   * 「未解决例外」计数，属于写操作，故同样要求 batch write 作用域 + graph.edit 能力令牌。
   * 处理说明没有对应列，落在审计明细里（本表只记处理人与处理时刻）。
   */
  ipcMain.handle('batchLineage:resolveQualityEvents', (_e, batchId: unknown, eventIds: unknown, note: unknown, token: unknown) => {
    const parsed = parseIpcInput(
      z.object({
        batchId: Id,
        eventIds: z.array(Id).min(1).max(500),
        note: z.string().trim().min(1).max(1000),
      }),
      { batchId, eventIds, note },
    );
    if (!parsed.ok) return parsed.result;
    try {
      productionBatchAccessService.assert(ctx.currentUser(), parsed.data.batchId, 'write');
      const auth = editable(token);
      if (auth) return auth;
      const result = getDatabase().transaction(() => {
        // 处理时刻由服务层取当前时刻；IPC 不接受调用方传入的时间。
        const outcome = batchLineageService.resolveQualityEvents(
          parsed.data.batchId, parsed.data.eventIds, operator(),
        );
        auditRepository.writeAuditLog({
          action_code: 'BATCH_QUALITY_EVENTS_RESOLVED',
          action_target_type: 'production_batch',
          action_target_uuid: parsed.data.batchId,
          operator_name: operator(),
          detail_json: JSON.stringify({
            event_ids: parsed.data.eventIds,
            resolved: outcome.resolved,
            already_resolved: outcome.alreadyResolved,
            resolved_at: outcome.resolved_at,
            note: parsed.data.note,
          }),
        });
        return outcome;
      })();
      return ipcOk(result);
    } catch (error) {
      return ipcErr((error as { errorCode?: string }).errorCode || 'BATCH_QUALITY_RESOLVE_FAILED', (error as Error).message);
    }
  });
}
