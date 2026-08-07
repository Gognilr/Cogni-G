/**
 * 迁移 v2：V4.0 A1 经济核算快照表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 2,
  label: 'V4.0 A1 经济核算快照表',
  statements: [
    `CREATE TABLE IF NOT EXISTS econ_calc_snapshots (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id         INTEGER NOT NULL,
      book_id         INTEGER,
      raw_cost        REAL NOT NULL,
      energy_cost     REAL NOT NULL,
      product_revenue REAL NOT NULL,
      gross_margin    REAL NOT NULL,
      breakdown_json  TEXT NOT NULL,
      sha256          TEXT NOT NULL,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_econ_snap_task ON econ_calc_snapshots(task_id, created_at)`,
  ],
};
