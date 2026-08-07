/**
 * 迁移 v35：V5.7 M6 模型卡与工业验证证据门
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 35,
  label: 'V5.7 M6 模型卡与工业验证证据门',
  statements: [
    `CREATE TABLE IF NOT EXISTS ml_model_cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_registry_id INTEGER NOT NULL UNIQUE,
      model_version TEXT NOT NULL,
      process_code TEXT NOT NULL,
      card_json TEXT NOT NULL,
      card_sha256 TEXT NOT NULL,
      industrial_validation_json TEXT NOT NULL DEFAULT '{}',
      generated_by_user_id INTEGER,
      generated_by_name TEXT NOT NULL,
      generated_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(model_registry_id) REFERENCES ml_model_registry(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ml_model_cards_process ON ml_model_cards(process_code, updated_at DESC)`,
  ],
};
