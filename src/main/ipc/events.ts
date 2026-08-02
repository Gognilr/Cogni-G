/**
 * P0-A4 工况事件实体 IPC（event:* 命名空间）
 *
 * event:list   — 读操作，免 token
 * event:create — 写操作，需 event.edit（#11 轻量专用 op，reusable 8h；不再复用 graph.edit）
 * event:update — 写操作，需 event.edit；operator 只能改自己任务的事件
 * event:delete — 写操作，需 event.edit；operator 只能改自己任务的事件
 */
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcOk, ipcErr } from '../ipc-result';
import { eventRepository } from '../../repositories/event-repository';

export function registerEventHandlers(ctx: IpcContext): void {

  function requireEditToken(token?: string) {
    try {
      // #11：工况事件写操作使用专用轻量 op 'event.edit'，与图谱拓扑编辑 graph.edit 解耦
      capabilityManager.verify(token || '', 'event.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  /**
   * 按任务 ID / 时间窗 / 类型查询事件列表（read-only，免 token）。
   * params.taskId=null 查询装置级事件。
   * params.includeDeviceLevel=true 时返回任务事件 + 装置级事件。
   */
  ipcMain.handle('event:list', (_event, params: unknown) => {
    const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
    const taskId = p.taskId !== undefined && p.taskId !== null ? Number(p.taskId) : undefined;
    if (taskId !== undefined) {
      ctx.assertPositiveInt(taskId, 'taskId');
      ctx.assertEntityAccess('task', taskId, 'read');
    }
    try {
      const rows = eventRepository.list({
        taskId,
        eventType:          typeof p.eventType === 'string' ? p.eventType : undefined,
        fromTime:           typeof p.fromTime  === 'string' ? p.fromTime  : undefined,
        toTime:             typeof p.toTime    === 'string' ? p.toTime    : undefined,
        includeDeviceLevel: Boolean(p.includeDeviceLevel),
      });
      if (taskId === undefined && ctx.currentUser().role !== 'admin') {
        return ipcOk(rows.filter(row => row.task_id === null));
      }
      return ipcOk(rows);
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** 创建一条事件（需 Capability Token）。task_id=null → 装置级事件。 */
  ipcMain.handle('event:create', (_event, params: unknown, capabilityToken?: string) => {
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as Record<string, unknown>;

    const taskId = p.task_id != null ? Number(p.task_id) : null;
    if (taskId !== null) {
      ctx.assertPositiveInt(taskId, 'task_id');
      ctx.assertEntityAccess('task', taskId, 'write');
    }

    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;

    if (!p.event_type || typeof p.event_type !== 'string') return ipcErr('INVALID_PARAM', 'event_type 不能为空');
    if (!p.started_at || typeof p.started_at !== 'string') return ipcErr('INVALID_PARAM', 'started_at 不能为空');

    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    const jsonText = (value: unknown): string | null => {
      if (value == null) return null;
      if (typeof value === 'string') return value;
      try { return JSON.stringify(value); } catch { return null; }
    };

    try {
      const row = eventRepository.create({
        task_id:                taskId,
        process_code:           typeof p.process_code === 'string' ? p.process_code : null,
        production_batch_id:    typeof p.production_batch_id === 'string' ? p.production_batch_id : null,
        event_type:             String(p.event_type),
        severity:               typeof p.severity === 'string' ? p.severity : 'info',
        started_at:             String(p.started_at),
        ended_at:               typeof p.ended_at === 'string' ? p.ended_at : null,
        affected_node_ids_json: typeof p.affected_node_ids_json === 'string' ? p.affected_node_ids_json : null,
        description:            typeof p.description === 'string' ? p.description : null,
        source:                 'manual',
        confirmation_status:    typeof p.confirmation_status === 'string' ? p.confirmation_status as any : undefined,
        trigger_variable:       typeof p.trigger_variable === 'string' ? p.trigger_variable : null,
        human_action:           typeof p.human_action === 'string' ? p.human_action : null,
        recovery_action:        typeof p.recovery_action === 'string' ? p.recovery_action : null,
        root_cause_status:      typeof p.root_cause_status === 'string' ? p.root_cause_status as any : undefined,
        impact_scope_json:      jsonText(p.impact_scope_json),
        feedback_ids_json:      jsonText(p.feedback_ids_json),
        created_by:             cu?.display_name ?? null,
      });
      return ipcOk(row);
    } catch (e) {
      return ipcErr('CREATE_FAILED', (e as Error).message);
    }
  });

  /** 更新一条事件（需 Capability Token）。operator 只能改自己任务的事件。 */
  ipcMain.handle('event:update', (_event, eventId: unknown, params: unknown, capabilityToken?: string) => {
    const id = Number(eventId);
    ctx.assertPositiveInt(id, 'eventId');
    ctx.assertEntityAccess('process_event', id, 'write');

    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;

    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    try {
      const updated = eventRepository.update(id, params as Record<string, unknown>);
      if (!updated) return ipcErr('NOT_FOUND', `事件 ${id} 不存在`);
      return ipcOk(updated);
    } catch (e) {
      return ipcErr('UPDATE_FAILED', (e as Error).message);
    }
  });

  /** 删除一条事件（需 Capability Token）。operator 只能删除自己任务的事件。 */
  ipcMain.handle('event:delete', (_event, eventId: unknown, capabilityToken?: string) => {
    const id = Number(eventId);
    ctx.assertPositiveInt(id, 'eventId');
    ctx.assertEntityAccess('process_event', id, 'delete');

    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;

    try {
      eventRepository.delete(id);
      return ipcOk({ event_id: id, deleted: true });
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });
}
