/**
 * 迁移 v36：V5.6 I1 工艺包放大模板按工艺隔离
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 36,
  label: 'V5.6 I1 工艺包放大模板按工艺隔离',
  statements: [
    `CREATE TABLE IF NOT EXISTS process_pack_scaleup_templates (
      process_code TEXT NOT NULL,
      pack_id TEXT NOT NULL,
      template_json TEXT NOT NULL,
      template_sha256 TEXT NOT NULL,
      source_version TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (process_code, pack_id),
      FOREIGN KEY (process_code) REFERENCES process_defs(process_code)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_process_pack_scaleup_templates_process
       ON process_pack_scaleup_templates(process_code, updated_at DESC)`,
  ],
};
