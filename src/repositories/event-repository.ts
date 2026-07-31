/**
 * P0-A4 工况事件实体 Repository
 *
 * 新表 process_events：绝对时间戳 + 影响节点 + 9 类型枚举 + 装置级事件（task_id=NULL）
 * 旧表 task_process_events：保留读取兼容（legacy），新写入全走本 Repository
 */
import { getDatabase } from '../main/database';

export interface ProcessEventRow {
  event_id: number;
  task_id: number | null;
  event_type: string;
  severity: string;
  started_at: string;
  ended_at: string | null;
  affected_node_ids_json: string | null;
  description: string | null;
  source: string;
  created_by: string | null;
  created_at: string;
  /** legacy migration 原始 id（幂等用，对外不暴露） */
  legacy_id?: number | null;
}

export type CreateEventParams = Omit<ProcessEventRow, 'event_id' | 'created_at'>;
export type UpdateEventParams = Partial<Omit<ProcessEventRow, 'event_id' | 'task_id' | 'created_at' | 'legacy_id'>>;

const VALID_EVENT_TYPES = new Set([
  'drum_switch', 'feed_change', 'steam_adjust', 'quench',
  'power_dip', 'shutdown', 'startup', 'instrument_fault', 'other',
]);

const VALID_SEVERITIES = new Set(['info', 'warning', 'critical']);

export class EventRepository {

  list(params: {
    taskId?: number | null;
    eventType?: string;
    fromTime?: string;
    toTime?: string;
    includeDeviceLevel?: boolean;
  }): ProcessEventRow[] {
    const db = getDatabase();
    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (params.taskId !== undefined) {
      if (params.includeDeviceLevel) {
        conditions.push('(task_id = ? OR task_id IS NULL)');
        bindings.push(params.taskId);
      } else {
        conditions.push('task_id = ?');
        bindings.push(params.taskId);
      }
    }
    if (params.eventType) {
      conditions.push('event_type = ?');
      bindings.push(params.eventType);
    }
    // M10：时间边界比较必须两边同形。`started_at` 是调用方给的字符串，实际库里
    // 'T' 分隔与空格分隔混存（IPC 传 ISO、旧迁移数据传空格形），而 'T'(0x54) > ' '(0x20)，
    // 直接字符串比较会静默错筛——同一时刻的两种写法落到边界两侧。
    // 这里对 `started_at` 与边界统一做「去 'T'、截到秒」归一化后再比。
    // 归一化在列上，故走不了 idx_events_task 之外的时间索引；本表是任务级小表
    // （单任务/单装置事件量级为十条到百条），全表扫描代价远低于错筛。
    const normalizeTime = (value: string): string =>
      value.trim().replace('T', ' ').replace(/(\.\d+)?Z?$/, '').slice(0, 19);
    if (params.fromTime) {
      conditions.push("substr(replace(started_at,'T',' '),1,19) >= ?");
      bindings.push(normalizeTime(params.fromTime));
    }
    if (params.toTime) {
      conditions.push("substr(replace(started_at,'T',' '),1,19) <= ?");
      bindings.push(normalizeTime(params.toTime));
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    return db.prepare(`
      SELECT event_id, task_id, event_type, severity, started_at, ended_at,
             affected_node_ids_json, description, source, created_by, created_at
        FROM process_events
       ${where}
       ORDER BY started_at ASC
    `).all(...bindings) as ProcessEventRow[];
  }

  create(params: CreateEventParams): ProcessEventRow {
    const db = getDatabase();
    if (!VALID_EVENT_TYPES.has(params.event_type)) {
      throw new Error(`无效的事件类型：${params.event_type}（允许：${[...VALID_EVENT_TYPES].join('/')}）`);
    }
    const severity = params.severity && VALID_SEVERITIES.has(params.severity) ? params.severity : 'info';
    const result = db.prepare(`
      INSERT INTO process_events
        (task_id, event_type, severity, started_at, ended_at,
         affected_node_ids_json, description, source, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(
      params.task_id ?? null,
      params.event_type,
      severity,
      params.started_at,
      params.ended_at ?? null,
      params.affected_node_ids_json ?? null,
      params.description ?? null,
      params.source ?? 'manual',
      params.created_by ?? null,
    );
    return db.prepare('SELECT * FROM process_events WHERE event_id = ?')
      .get(result.lastInsertRowid) as ProcessEventRow;
  }

  update(eventId: number, params: UpdateEventParams): ProcessEventRow | null {
    const db = getDatabase();
    const sets: string[] = [];
    const bindings: unknown[] = [];

    if (params.event_type !== undefined) {
      if (!VALID_EVENT_TYPES.has(params.event_type)) {
        throw new Error(`无效的事件类型：${params.event_type}`);
      }
      sets.push('event_type = ?'); bindings.push(params.event_type);
    }
    if (params.severity !== undefined) {
      sets.push('severity = ?'); bindings.push(VALID_SEVERITIES.has(params.severity) ? params.severity : 'info');
    }
    if (params.started_at !== undefined) { sets.push('started_at = ?'); bindings.push(params.started_at); }
    if (params.ended_at !== undefined)   { sets.push('ended_at = ?');   bindings.push(params.ended_at ?? null); }
    if (params.affected_node_ids_json !== undefined) {
      sets.push('affected_node_ids_json = ?'); bindings.push(params.affected_node_ids_json ?? null);
    }
    if (params.description !== undefined) { sets.push('description = ?'); bindings.push(params.description ?? null); }

    if (sets.length === 0) return this.getById(eventId);

    bindings.push(eventId);
    db.prepare(`UPDATE process_events SET ${sets.join(', ')} WHERE event_id = ?`).run(...bindings);
    return this.getById(eventId);
  }

  delete(eventId: number): void {
    const db = getDatabase();
    db.prepare('DELETE FROM process_events WHERE event_id = ?').run(eventId);
  }

  getById(eventId: number): ProcessEventRow | null {
    const db = getDatabase();
    return (db.prepare('SELECT * FROM process_events WHERE event_id = ?').get(eventId) as ProcessEventRow | undefined) ?? null;
  }

  getTaskIdForEvent(eventId: number): number | null {
    const db = getDatabase();
    const row = db.prepare('SELECT task_id FROM process_events WHERE event_id = ?').get(eventId) as { task_id: number | null } | undefined;
    return row?.task_id ?? null;
  }
}

export const eventRepository = new EventRepository();
