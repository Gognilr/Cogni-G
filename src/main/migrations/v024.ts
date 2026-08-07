/**
 * 迁移 v24：V1.1.5.6 F1 单机专家复核语义
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 24,
  label: 'V1.1.5.6 F1 单机专家复核语义',
  statements: [],
  run: (db) => {
    const addIfMissing = (table: string, column: string, ddl: string): void => {
      const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
      if (!tableExists) return;
      const exists = db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column);
      if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    };
    addIfMissing('experiment_measurements', 'review_mode', "review_mode TEXT CHECK (review_mode IN ('self_check', 'independent_review'))");
    addIfMissing('moc_requests', 'review_mode', "review_mode TEXT CHECK (review_mode IN ('self_check', 'independent_review'))");
    addIfMissing('sop_documents', 'review_mode', "review_mode TEXT CHECK (review_mode IN ('self_check', 'independent_review'))");
    addIfMissing('sop_documents', 'created_by_user_id', 'created_by_user_id INTEGER');
    addIfMissing('sop_documents', 'created_by_name', 'created_by_name TEXT');
  },
};
