import { getDatabase } from '../main/database';
import { stableContentSha256 } from './workflow-service';

export type BatchLineageEventType = 'material' | 'product' | 'rework' | 'split' | 'merge' | 'package' | 'scrap';
const TYPES = new Set<BatchLineageEventType>(['material', 'product', 'rework', 'split', 'merge', 'package', 'scrap']);

export interface BatchLineageEventInput {
  event_type: BatchLineageEventType;
  task_id?: number | null;
  /** Wave 2 F4: 事件锚定到 production_batches 主线；不复制批次业务数据。 */
  batch_id?: string | null;
  occurred_at?: string | null;
  payload: Record<string, unknown>;
}

/** 轻量 LIMS 边界内的不可变批次事件；更正须追加新事件，绝不 UPDATE/DELETE 历史。 */
export class BatchLineageEventService {
  append(input: BatchLineageEventInput, actor: { userId?: number | null; name?: string | null }): unknown {
    if (!TYPES.has(input.event_type)) throw new Error('不支持的谱系事件类型');
    if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) throw new Error('谱系事件 payload 必须是对象');
    const taskId = input.task_id == null ? null : Number(input.task_id);
    if (taskId != null && (!Number.isInteger(taskId) || taskId <= 0)) throw new Error('task_id 不合法');
    const requestedBatchId = input.batch_id == null ? null : String(input.batch_id).trim();
    if (requestedBatchId === '') throw new Error('batch_id 不得为空字符串');
    const occurredAt = input.occurred_at ? String(input.occurred_at) : null;
    const db = getDatabase();
    return db.transaction(() => {
      const task = taskId == null ? undefined : db.prepare(
        'SELECT production_batch_id FROM analysis_tasks WHERE id=?'
      ).get(taskId) as { production_batch_id: string | null } | undefined;
      if (taskId != null && !task) throw new Error('关联任务不存在');

      // 有任务归属时，事件必须跟同一生产批次；这样旧 task 视角与新批次主线不会分叉。
      const taskBatchId = task?.production_batch_id ?? null;
      if (taskBatchId && requestedBatchId && taskBatchId !== requestedBatchId) {
        throw new Error('谱系事件 batch_id 与关联任务的 production_batch_id 不一致');
      }
      const batchId = requestedBatchId ?? taskBatchId;
      if (batchId && !db.prepare('SELECT 1 FROM production_batches WHERE id=?').get(batchId)) {
        throw new Error('关联生产批次不存在');
      }
      const canonical = { event_type: input.event_type, task_id: taskId, batch_id: batchId, occurred_at: occurredAt, payload: input.payload };
      const result = db.prepare(`INSERT INTO batch_lineage_events
        (event_type, task_id, batch_id, occurred_at, actor_user_id, actor_name, payload_json, payload_sha256)
        VALUES (?, ?, ?, COALESCE(?, datetime('now')), ?, ?, ?, ?)`)
        .run(input.event_type, taskId, batchId, occurredAt, actor.userId == null ? null : actor.userId, actor.name || null,
          JSON.stringify(input.payload), stableContentSha256(canonical));
      return db.prepare('SELECT * FROM batch_lineage_events WHERE id=?').get(Number(result.lastInsertRowid));
    })();
  }

  list(taskId?: number): unknown[] {
    const db = getDatabase();
    if (taskId != null) return db.prepare('SELECT * FROM batch_lineage_events WHERE task_id=? ORDER BY occurred_at DESC, id DESC').all(taskId);
    return db.prepare('SELECT * FROM batch_lineage_events ORDER BY occurred_at DESC, id DESC LIMIT 200').all();
  }
}
export const batchLineageEventService = new BatchLineageEventService();
