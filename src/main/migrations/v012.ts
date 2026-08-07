/**
 * 迁移 v12：V5.0 V5-1 HAZOP 研究与分析行表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 12,
  label: 'V5.0 V5-1 HAZOP 研究与分析行表',
  statements: [
    // HAZOP 辅助分析底稿：研究主表 + 节点×参数×引导词行表。定位=辅助生成底稿，
    // 专家补偏差后果与建议，分析结论以专家评审会为准。ai_prefilled=1 系统预填行，
    // 专家改后置 0 留痕"人已复核"。
    `CREATE TABLE IF NOT EXISTS hazop_studies (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      title        TEXT NOT NULL,
      process_code TEXT NOT NULL,
      area_code    TEXT,
      status       TEXT NOT NULL DEFAULT 'draft',
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS hazop_rows (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      study_id       INTEGER NOT NULL,
      node_code      TEXT NOT NULL,
      parameter      TEXT NOT NULL,
      guideword      TEXT NOT NULL,
      deviation      TEXT,
      causes         TEXT,
      consequences   TEXT,
      safeguards     TEXT,
      recommendation TEXT,
      risk_rank      TEXT,
      ai_prefilled   INTEGER NOT NULL DEFAULT 1,
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_hazop_rows_study ON hazop_rows(study_id, node_code)`,
  ],
};
