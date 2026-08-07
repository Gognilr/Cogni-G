/**
 * 迁移 v41：V5.8 R13 历史裁剪审计表索引补偿
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 41,
  label: 'V5.8 R13 历史裁剪审计表索引补偿',
  statements: [],
  run: (db) => {
    const columns = new Set((db.prepare("SELECT name FROM pragma_table_info('audit_logs')").all() as Array<{ name: string }>).map(r => r.name));
    if (!columns.has('action_target_type')) db.exec(`ALTER TABLE audit_logs ADD COLUMN action_target_type TEXT NOT NULL DEFAULT 'legacy'`);
    if (!columns.has('action_target_id')) db.exec(`ALTER TABLE audit_logs ADD COLUMN action_target_id INTEGER NOT NULL DEFAULT 0`);
    if (!columns.has('created_at')) {
      db.exec(`ALTER TABLE audit_logs ADD COLUMN created_at TEXT`);
      db.exec(`UPDATE audit_logs SET created_at = datetime('now') WHERE created_at IS NULL`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_audit_logs_target_time ON audit_logs(action_target_type, action_target_id, created_at)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_audit_logs_time ON audit_logs(created_at)`);
  },
};
