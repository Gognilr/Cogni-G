import type Database from 'better-sqlite3';

export function readAffectedTasks(database: Database.Database, batchIds: number[]): Array<{ task_id: number; task_name: string; batch_id: number }> {
  if (!batchIds.length) return [];
  const tasks = new Map<string, { task_id: number; task_name: string; batch_id: number }>();
  const add = (rows: Array<{ task_id: number; task_name: string; batch_id: number }>) => {
    for (const row of rows) tasks.set(`${row.task_id}:${row.batch_id}`, row);
  };
  const placeholders = batchIds.map(() => '?').join(',');
  const hasTaskSnapshots = Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_file_evidence_snapshots'").get());
  if (hasTaskSnapshots) {
    add(database.prepare(`SELECT DISTINCT s.task_id, t.task_name, s.import_batch_id AS batch_id
      FROM task_file_evidence_snapshots s JOIN analysis_tasks t ON t.id=s.task_id
      WHERE s.import_batch_id IN (${placeholders})`).all(...batchIds) as Array<{ task_id: number; task_name: string; batch_id: number }>);
  }
  if (hasTaskSnapshots) {
    add(database.prepare(`SELECT DISTINCT s.task_id,t.task_name,CAST(json_extract(j.value,'$.receipt_id') AS INTEGER) AS batch_id
      FROM task_file_evidence_snapshots s JOIN analysis_tasks t ON t.id=s.task_id
      JOIN json_each(s.payload_json,'$.source_receipts') j
      WHERE CAST(json_extract(j.value,'$.receipt_id') AS INTEGER) IN (${placeholders})`)
      .all(...batchIds) as Array<{task_id:number;task_name:string;batch_id:number}>);
  }
  const hasProductionSnapshots = Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_evidence_snapshots'").get());
  if (hasProductionSnapshots) {
    // 生产批次任务的时序来源被冻结在 hash-bound v2 consumer_refs 中；同时覆盖
    // canonical backing 与 conflict-only 回执，后者虽不支撑聚合值，映射更正仍会影响冲突事实。
    add(database.prepare(`SELECT DISTINCT s.task_id,t.task_name,CAST(json_extract(j.value,'$.receipt_id') AS INTEGER) AS batch_id
      FROM production_evidence_snapshots s JOIN analysis_tasks t ON t.id=s.task_id
      JOIN json_each(s.evidence_json,'$.consumer_refs.historian_conflicts.source_receipts') j
      WHERE s.snapshot_contract_version=2
        AND CAST(json_extract(j.value,'$.receipt_id') AS INTEGER) IN (${placeholders})`)
      .all(...batchIds) as Array<{task_id:number;task_name:string;batch_id:number}>);
  }
  // V6.8 S3-5：化验文件建 / 补进任务不发时序文件快照，任务与回执的关联只在交接链接表里——
  // 撤销映射版本时这些任务同样要被标记（沿用 B3 口径，不能因为没有快照就漏标）。
  if (database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_import_handoff_links'").get()) {
    add(database.prepare(`SELECT DISTINCT h.task_id, t.task_name, h.batch_id
      FROM task_import_handoff_links h JOIN analysis_tasks t ON t.id=h.task_id
      WHERE h.batch_id IN (${placeholders})`).all(...batchIds) as Array<{ task_id: number; task_name: string; batch_id: number }>);
  }
  const steadyColumns = new Set((database.prepare('PRAGMA table_info(steady_state_windows)').all() as Array<{ name: string }>).map(row => row.name));
  if (steadyColumns.has('task_id') && steadyColumns.has('batch_id')) {
    add(database.prepare(`SELECT DISTINCT w.task_id, t.task_name, w.batch_id
      FROM steady_state_windows w JOIN analysis_tasks t ON t.id=w.task_id
      WHERE w.batch_id IN (${placeholders}) AND w.task_id IS NOT NULL`).all(...batchIds) as Array<{ task_id: number; task_name: string; batch_id: number }>);
  }
  return [...tasks.values()].sort((a, b) => a.task_id - b.task_id || a.batch_id - b.batch_id);
}
