import type Database from 'better-sqlite3';
import { readAffectedTasks } from './source-mapping-affected-tasks';

export function isCorrectedWindow(db: Database.Database, windowId: number): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_corrected_windows'").get()) return false;
  return Boolean(db.prepare('SELECT 1 FROM historian_corrected_windows WHERE window_id=?').get(windowId));
}

/** 与本回执重算在同一事务，不改任务值、快照、决策或已训练模型。 */
export function markRebindDownstream(db: Database.Database, batchId: number, jobId: string, fields: string[], from: number, to: number): void {
  const now = new Date().toISOString();
  for (const task of readAffectedTasks(db, [batchId])) {
    db.prepare(`INSERT OR IGNORE INTO task_binding_corrections
      (task_id,batch_id,job_id,field_codes_json,from_revision,to_revision,created_at) VALUES(?,?,?,?,?,?,?)`)
      .run(task.task_id, batchId, jobId, JSON.stringify(fields), from, to, now);
  }
  db.prepare(`INSERT OR IGNORE INTO historian_corrected_windows(window_id,batch_id,job_id,corrected_at)
    SELECT window_id,batch_id,?,? FROM steady_state_windows WHERE batch_id=? AND status='confirmed'`).run(jobId, now, batchId);
  // 化验回执的标签可能配到另一份时序回执的窗，不能只按窗本身的回执号排除。
  db.prepare(`INSERT OR IGNORE INTO historian_corrected_windows(window_id,batch_id,job_id,corrected_at)
    SELECT DISTINCT w.window_id,COALESCE(w.batch_id,s.batch_id),?,? FROM label_pairings p
    JOIN historian_samples s ON s.field_code=p.label_field_code AND s.sampled_at=p.label_sampled_at
    JOIN steady_state_windows w ON w.window_id=p.window_id
    WHERE s.batch_id=? AND w.status='confirmed'`).run(jobId, now, batchId);
  // 未确认的派生统计不再代表当前数据；已确认/已拒绝的旧记录继续留作证据。
  db.prepare("DELETE FROM steady_state_windows WHERE batch_id=? AND status IN ('candidate','insufficient_data')").run(batchId);
}

/** 旧训练候选的事实清单可能指向已更正的窗；质量等级和专家批准不能覆盖这一阻断。 */
export function correctedWindowsForAdmission(db: Database.Database, entities: Array<{ entityType: string; entityId: string }>, candidateId?: number | null): number[] {
  const ids = entities.filter(ref => ref.entityType === 'steady_window').map(ref => Number.parseInt(ref.entityId, 10));
  if (candidateId) {
    const row = db.prepare('SELECT dataset_snapshot_json FROM model_training_candidates WHERE id=?').get(candidateId) as { dataset_snapshot_json: string } | undefined;
    if (row) {
      const data = JSON.parse(row.dataset_snapshot_json) as { facts?: { window_ids?: number[] }; window_ids?: number[] };
      ids.push(...(data.facts?.window_ids ?? data.window_ids ?? []));
    }
  }
  return [...new Set(ids)].filter(id => Number.isSafeInteger(id) && isCorrectedWindow(db, id));
}
