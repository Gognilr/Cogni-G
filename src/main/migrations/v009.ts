/**
 * 迁移 v9：V5.0 速赢项：historian 映射模板、批次谱系、SOP 文档
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 9,
  label: 'V5.0 速赢项：historian 映射模板、批次谱系、SOP 文档',
  statements: [
    `CREATE TABLE IF NOT EXISTS historian_mapping_templates (
      template_id    INTEGER PRIMARY KEY AUTOINCREMENT,
      template_name  TEXT NOT NULL,
      header_sig     TEXT NOT NULL,
      mapping_json   TEXT NOT NULL DEFAULT '[]',
      source_hint    TEXT,
      process_code   TEXT,
      enabled        INTEGER NOT NULL DEFAULT 1,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at   TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_hist_map_sig ON historian_mapping_templates(header_sig, enabled)`,
    `CREATE TABLE IF NOT EXISTS batch_genealogy (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_kind  TEXT NOT NULL,
      parent_code  TEXT NOT NULL,
      child_kind   TEXT NOT NULL,
      child_code   TEXT NOT NULL,
      task_id      INTEGER,
      source       TEXT NOT NULL DEFAULT 'auto',
      note         TEXT,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(parent_kind, parent_code, child_kind, child_code)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_genealogy_parent ON batch_genealogy(parent_kind, parent_code)`,
    `CREATE INDEX IF NOT EXISTS idx_genealogy_child ON batch_genealogy(child_kind, child_code)`,
    `CREATE TABLE IF NOT EXISTS sop_documents (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      title          TEXT NOT NULL,
      process_code   TEXT NOT NULL,
      golden_task_id INTEGER,
      content_json   TEXT NOT NULL,
      version        INTEGER NOT NULL DEFAULT 1,
      status         TEXT NOT NULL DEFAULT 'draft',
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at     TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_sop_documents_process ON sop_documents(process_code, status)`,
    `CREATE INDEX IF NOT EXISTS idx_sop_documents_golden ON sop_documents(golden_task_id)`,
  ],
};
