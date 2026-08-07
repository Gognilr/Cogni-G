/**
 * 迁移 v4：V4.0 A5 原料替代候选表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 4,
  label: 'V4.0 A5 原料替代候选表',
  statements: [
    `CREATE TABLE IF NOT EXISTS econ_material_alternatives (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      item_code    TEXT NOT NULL,
      alt_name     TEXT NOT NULL,
      unit_price   REAL NOT NULL,
      quality_json TEXT,
      note         TEXT,
      updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_econ_material_alt_item ON econ_material_alternatives(item_code, updated_at)`,
  ],
};
