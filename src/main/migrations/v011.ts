/**
 * 迁移 v11：V5.0 V5-7 异常诊断会话日志表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 11,
  label: 'V5.0 V5-7 异常诊断会话日志表',
  statements: [
    // 轻量会话日志（免 token 写，口径=decision_snapshots）：记录用户勾选的症状 +
    // 反向 BFS 排序后的根因结果，供事后追溯诊断历史。纯审计增益，非高危写。
    `CREATE TABLE IF NOT EXISTS diagnosis_sessions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      symptoms_json TEXT NOT NULL,
      results_json  TEXT NOT NULL,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_diagnosis_sessions_created ON diagnosis_sessions(created_at)`,
  ],
};
