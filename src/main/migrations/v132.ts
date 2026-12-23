import type Database from 'better-sqlite3';
import type { VersionedMigration } from './types';

export const V132_REVERSE_SQL = `
DROP INDEX IF EXISTS idx_cdpr_auto_route_receipts_task;
DROP TABLE IF EXISTS cdpr_auto_route_receipts;
DROP INDEX IF EXISTS idx_summary_table_import_rows_batch;
DROP TABLE IF EXISTS summary_table_import_rows;
DROP TABLE IF EXISTS summary_table_imports;
`.trim();

export function upSmartDropAndCdprTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS summary_table_imports (
      id TEXT PRIMARY KEY,
      file_name TEXT NOT NULL,
      sheet_name TEXT,
      process_code TEXT,
      batch_name TEXT,
      header_row_index INTEGER NOT NULL DEFAULT 0,
      imported_rows INTEGER NOT NULL DEFAULT 0,
      input_columns_json TEXT NOT NULL,
      outcome_columns_json TEXT NOT NULL,
      ignored_columns_json TEXT NOT NULL,
      warnings_json TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS summary_table_import_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT NOT NULL,
      row_index INTEGER NOT NULL,
      inputs_json TEXT NOT NULL,
      outcomes_json TEXT NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES summary_table_imports(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_summary_table_import_rows_batch
      ON summary_table_import_rows(batch_id);
    CREATE TABLE IF NOT EXISTS cdpr_auto_route_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_name TEXT NOT NULL,
      task_id INTEGER NOT NULL,
      task_code TEXT,
      matched_by TEXT NOT NULL,
      recommendation_count INTEGER NOT NULL DEFAULT 0,
      is_cdpr1 INTEGER NOT NULL DEFAULT 0,
      routed_by TEXT,
      routed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cdpr_auto_route_receipts_task
      ON cdpr_auto_route_receipts(task_id);
  `);
}

export function verifyV132SmartDropTables(db: Database.Database): void {
  const required = ['summary_table_imports', 'summary_table_import_rows', 'cdpr_auto_route_receipts'];
  for (const tbl of required) {
    const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
    if (!row) {
      throw new Error(`v132 迁移校验失败：缺少表 ${tbl}`);
    }
  }
}

export const migration: VersionedMigration = {
  version: 132,
  label: 'v1.0.0：收编一拖即喂自由汇总表与 .cdpr 自动归位回执表',
  statements: [],
  run: upSmartDropAndCdprTables,
};
