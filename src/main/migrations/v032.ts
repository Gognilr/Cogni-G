/**
 * 迁移 v32：V1.1.5.6 R4 批次谱系事件
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 32,
  label: 'V1.1.5.6 R4 批次谱系事件',
  statements: [
    `CREATE TABLE IF NOT EXISTS batch_lineage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL CHECK(event_type IN ('material','product','rework','split','merge','package','scrap')),
      task_id INTEGER, occurred_at TEXT NOT NULL DEFAULT (datetime('now')), actor_user_id INTEGER, actor_name TEXT,
      payload_json TEXT NOT NULL, payload_sha256 TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(task_id) REFERENCES analysis_tasks(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_batch_lineage_events_task_time ON batch_lineage_events(task_id, occurred_at, id)`,
  ],
};
