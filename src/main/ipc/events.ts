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
import { getDatabase } from '../database';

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
    try {
      const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
      return ipcOk(eventRepository.list({
        taskId:             p.taskId !== undefined ? (p.taskId === null ? null : Number(p.taskId)) : undefined,
        eventType:          typeof p.eventType === 'string' ? p.eventType : undefined,
        fromTime:           typeof p.fromTime  === 'string' ? p.fromTime  : undefined,
        toTime:             typeof p.toTime    === 'string' ? p.toTime    : undefined,
        includeDeviceLevel: Boolean(p.includeDeviceLevel),
      }));
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** 创建一条事件（需 Capability Token）。task_id=null → 装置级事件。 */
  ipcMain.handle('event:create', (_event, params: unknown, capabilityToken?: string) => {
    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;

    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as Record<string, unknown>;

    if (!p.event_type || typeof p.event_type !== 'string') return ipcErr('INVALID_PARAM', 'event_type 不能为空');
    if (!p.started_at || typeof p.started_at !== 'string') return ipcErr('INVALID_PARAM', 'started_at 不能为空');

    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();

    try {
      const row = eventRepository.create({
        task_id:                p.task_id != null ? Number(p.task_id) : null,
        event_type:             String(p.event_type),
        severity:               typeof p.severity === 'string' ? p.severity : 'info',
        started_at:             String(p.started_at),
        ended_at:               typeof p.ended_at === 'string' ? p.ended_at : null,
        affected_node_ids_json: typeof p.affected_node_ids_json === 'string' ? p.affected_node_ids_json : null,
        description:            typeof p.description === 'string' ? p.description : null,
        source:                 'manual',
        created_by:             cu?.display_name ?? null,
      });
      return ipcOk(row);
    } catch (e) {
      return ipcErr('CREATE_FAILED', (e as Error).message);
    }
  });

  /** 更新一条事件（需 Capability Token）。operator 只能改自己任务的事件。 */
  ipcMain.handle('event:update', (_event, eventId: unknown, params: unknown, capabilityToken?: string) => {
    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;

    const id = Number(eventId);
    if (!Number.isInteger(id) || id <= 0) return ipcErr('INVALID_PARAM', 'eventId 无效');

    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    if (cu && cu.role === 'operator') {
      // operator 只能修改自己任务的事件（装置级事件 task_id=NULL 也允许，因没有任务归属限制）
      const taskId = eventRepository.getTaskIdForEvent(id);
      if (taskId !== null) {
        const task = getDatabase().prepare(
          'SELECT creator_user_id FROM analysis_tasks WHERE id = ?'
        ).get(taskId) as { creator_user_id: number | null } | undefined;
        if (task && task.creator_user_id !== cu.id) { // P0-#2：归属判定用稳定主键（NULL→operator 拒绝）
          return ipcErr('FORBIDDEN', '操作员只能修改自己任务的事件记录');
        }
      }
    }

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
    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;

    const id = Number(eventId);
    if (!Number.isInteger(id) || id <= 0) return ipcErr('INVALID_PARAM', 'eventId 无效');

    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    if (cu && cu.role === 'operator') {
      const taskId = eventRepository.getTaskIdForEvent(id);
      if (taskId !== null) {
        const task = getDatabase().prepare(
          'SELECT creator_user_id FROM analysis_tasks WHERE id = ?'
        ).get(taskId) as { creator_user_id: number | null } | undefined;
        if (task && task.creator_user_id !== cu.id) { // P0-#2：归属判定用稳定主键（NULL→operator 拒绝）
          return ipcErr('FORBIDDEN', '操作员只能删除自己任务的事件记录');
        }
      }
    }

    try {
      eventRepository.delete(id);
      return ipcOk({ event_id: id, deleted: true });
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });
}
