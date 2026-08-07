/**
 * 迁移 v6：V4.0 D1 沙盘培训会话表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 6,
  label: 'V4.0 D1 沙盘培训会话表',
  statements: [
    `CREATE TABLE IF NOT EXISTS training_sessions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      trainee       TEXT,
      case_ref      TEXT,
      scenario_json TEXT,
      actions_json  TEXT,
      score_json    TEXT,
      report_json   TEXT,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_training_sessions_created ON training_sessions(created_at)`,
  ],
};
