/**
 * 迁移 v10：V5.0 V5-4 DOE 实验战役与轮次表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 10,
  label: 'V5.0 V5-4 DOE 实验战役与轮次表',
  statements: [
    `CREATE TABLE IF NOT EXISTS doe_campaigns (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      name          TEXT NOT NULL,
      process_code  TEXT NOT NULL,
      objective     TEXT NOT NULL,
      sense         TEXT NOT NULL DEFAULT 'maximize',
      status        TEXT NOT NULL DEFAULT 'active',
      note          TEXT,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_doe_campaigns_process ON doe_campaigns(process_code, status)`,
    `CREATE TABLE IF NOT EXISTS doe_runs (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id    INTEGER NOT NULL,
      round_no       INTEGER NOT NULL,
      suggested_json TEXT NOT NULL,
      acquisition    TEXT,
      status         TEXT NOT NULL DEFAULT 'suggested',
      result_json    TEXT,
      result_note    TEXT,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      done_at        TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_doe_runs_campaign ON doe_runs(campaign_id, round_no)`,
  ],
};
