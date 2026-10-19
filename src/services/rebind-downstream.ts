import type Database from 'better-sqlite3';
import { readAffectedTasks } from './source-mapping-affected-tasks';
import { createProcessHistorianReader } from './authorized-historian-reader';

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
  const receipt = db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(batchId) as
    { process_code: string | null } | undefined;
  if (receipt?.process_code) {
    const labelRows = db.prepare(`SELECT DISTINCT w.window_id,COALESCE(w.batch_id,?) AS batch_id,
        p.label_field_code,p.label_sampled_at
      FROM label_pairings p JOIN steady_state_windows w ON w.window_id=p.window_id
      WHERE w.status='confirmed' AND w.process_code=?`).all(batchId, receipt.process_code) as Array<{
        window_id: number; batch_id: number; label_field_code: string; label_sampled_at: string;
      }>;
    const labels = new Map<string, Array<{ windowId: number; batchId: number }>>();
    for (const row of labelRows) {
      const key = `${row.label_field_code}\u0000${row.label_sampled_at}`;
      const matches = labels.get(key) ?? [];
      matches.push({ windowId: Number(row.window_id), batchId: Number(row.batch_id) });
      labels.set(key, matches);
    }
    if (labels.size > 0) {
      const reader = createProcessHistorianReader(db, { processCode: receipt.process_code, purpose: 'receipt' });
      let cursor: string | undefined;
      do {
        const page = reader.readReceiptContribution({ batchId, pageSize: 500, cursor });
        for (const point of page.points) {
          if (!point.receiptContributions?.some(source => source.receiptId === batchId)) continue;
          const matches = labels.get(`${point.fieldCode}\u0000${point.sampledAt}`) ?? [];
          for (const match of matches) {
            db.prepare(`INSERT OR IGNORE INTO historian_corrected_windows(window_id,batch_id,job_id,corrected_at)
              VALUES(?,?,?,?)`).run(match.windowId, match.batchId, jobId, now);
          }
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
    }
  }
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
