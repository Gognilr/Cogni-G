/**
 * 迁移 v40：V5.8 R5 规则检查不确定状态审计
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 40,
  label: 'V5.8 R5 规则检查不确定状态审计',
  statements: [],
  run: (db) => {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='rule_check_logs'").get();
    if (!exists) {
      db.exec(`CREATE TABLE rule_check_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        check_stage TEXT NOT NULL,
        passed INTEGER NOT NULL DEFAULT 0,
        determinate INTEGER NOT NULL DEFAULT 1,
        summary TEXT NOT NULL DEFAULT '',
        violations_json TEXT,
        checked_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (task_id) REFERENCES analysis_tasks(id)
      )`);
      return;
    }
    const columns = new Set((db.prepare("SELECT name FROM pragma_table_info('rule_check_logs')").all() as Array<{ name: string }>).map(r => r.name));
    if (!columns.has('determinate')) db.exec(`ALTER TABLE rule_check_logs ADD COLUMN determinate INTEGER NOT NULL DEFAULT 1`);
    if (!columns.has('summary')) db.exec(`ALTER TABLE rule_check_logs ADD COLUMN summary TEXT NOT NULL DEFAULT ''`);
  },
};
