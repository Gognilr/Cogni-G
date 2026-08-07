/**
 * 迁移 v56：V6.0 外部审查 B2：配置变更集稳定用户归属
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireIndex } from './helpers';

function migrateV56ConfigChangeOwnership(db: Database.Database): void {
  const columns = new Set(
    (db.prepare('PRAGMA table_info(configuration_change_sets)').all() as Array<{ name: string }>).map(row => row.name)
  );
  for (const column of ['requested_by_user_id', 'reviewed_by_user_id', 'applied_by_user_id']) {
    if (!columns.has(column)) db.exec(`ALTER TABLE configuration_change_sets ADD COLUMN ${column} INTEGER`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_config_change_sets_requester
    ON configuration_change_sets(requested_by_user_id, status, updated_at DESC)`);
  verifyConfigChangeOwnershipSchema(db, '[v56]');
}

export function verifyConfigChangeOwnershipSchema(db: Database.Database, context: string): void {
  const columns = new Set(
    (db.prepare('PRAGMA table_info(configuration_change_sets)').all() as Array<{ name: string }>).map(row => row.name)
  );
  const missing = ['requested_by_user_id', 'reviewed_by_user_id', 'applied_by_user_id']
    .filter(column => !columns.has(column));
  if (missing.length > 0) {
    throw new MigrationError(`${context} configuration_change_sets 稳定身份列缺失：${missing.join('、')}`);
  }
  requireIndex(db, context, 'configuration_change_sets', 'idx_config_change_sets_requester');
}

export const migration: VersionedMigration = {
  version: 56,
  label: 'V6.0 外部审查 B2：配置变更集稳定用户归属',
  statements: [],
  run: migrateV56ConfigChangeOwnership,
};
