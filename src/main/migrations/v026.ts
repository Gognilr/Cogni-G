/**
 * 迁移 v26：V1.1.5.6 R1 运行清单内容快照
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 26,
  label: 'V1.1.5.6 R1 运行清单内容快照',
  statements: [
    `CREATE TABLE IF NOT EXISTS decision_run_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      manifest_id INTEGER NOT NULL UNIQUE,
      schema_version INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      payload_sha256 TEXT NOT NULL,
      encryption_mode TEXT NOT NULL DEFAULT 'none',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (manifest_id) REFERENCES decision_run_manifests(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_decision_run_snapshots_manifest ON decision_run_snapshots(manifest_id)`,
  ],
};
