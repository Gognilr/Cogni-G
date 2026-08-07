/**
 * 迁移 v31：V1.1.5.6 R3 报告注册表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 31,
  label: 'V1.1.5.6 R3 报告注册表',
  statements: [
    `CREATE TABLE IF NOT EXISTS report_registry (
      id INTEGER PRIMARY KEY AUTOINCREMENT, entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL, manifest_id INTEGER,
      report_type TEXT NOT NULL, content_sha256 TEXT NOT NULL, generated_by_user_id INTEGER, generated_by_name TEXT,
      generated_at TEXT NOT NULL DEFAULT (datetime('now')), status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded','revoked')),
      supersedes_report_id INTEGER, metadata_json TEXT NOT NULL DEFAULT '{}',
      FOREIGN KEY(manifest_id) REFERENCES decision_run_manifests(id), FOREIGN KEY(supersedes_report_id) REFERENCES report_registry(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_report_registry_entity ON report_registry(entity_type, entity_id, generated_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_report_registry_manifest ON report_registry(manifest_id)`,
  ],
};
