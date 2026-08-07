/**
 * 迁移 v58：外部审核整改 R-B：用户角色数据库约束
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const USERS_TABLE_WITH_ROLE_CHECK_SQL = `CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'operator' CHECK(role IN ('admin','operator')),
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
)`;

const USERS_TABLE_WITHOUT_ROLE_CHECK_SQL = `CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'operator',
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
)`;

function verifyV58UserRoleConstraint(db: Database.Database): void {
  const sql = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!/CHECK\s*\(\s*role\s+IN\s*\(\s*'admin'\s*,\s*'operator'\s*\)\s*\)/i.test(sql)) {
    throw new MigrationError('[v58] users.role CHECK(admin/operator) 未建立');
  }
  const invalid = Number((db.prepare(
    "SELECT COUNT(*) AS n FROM users WHERE role NOT IN ('admin','operator')"
  ).get() as { n: number }).n);
  if (invalid > 0) throw new MigrationError(`[v58] users 仍有 ${invalid} 行非法角色`);
}

function migrateV58UserRoleConstraint(db: Database.Database): void {
  const usersTable = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"
  ).get() as { sql?: string } | undefined;
  // M4 的裁剪迁移夹具只保留被测业务表，可能不含认证子系统。真实应用初始化会先建 users；
  // 对此类历史裁剪库保持可升级，不能为了一个不存在的可选表制造空认证表。
  if (!usersTable) return;

  if (/CHECK\s*\(\s*role\s+IN\s*\(\s*'admin'\s*,\s*'operator'\s*\)\s*\)/i.test(String(usersTable.sql || ''))) {
    verifyV58UserRoleConstraint(db);
    return;
  }

  const invalid = db.prepare(
    "SELECT id, username, role FROM users WHERE role NOT IN ('admin','operator') ORDER BY id LIMIT 10"
  ).all() as Array<{ id: number; username: string; role: string }>;
  if (invalid.length > 0) {
    throw new MigrationError(
      `[v58] users.role 存在非法存量值，拒绝静默改写：${invalid
        .map(row => `${row.id}/${row.username}=${row.role}`)
        .join('、')}`
    );
  }

  const countBefore = Number((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n);
  db.exec(`
    DROP INDEX IF EXISTS idx_users_username;
    DROP INDEX IF EXISTS idx_users_role;
    ALTER TABLE users RENAME TO _v58_users_legacy;
    ${USERS_TABLE_WITH_ROLE_CHECK_SQL};
    INSERT INTO users (id,username,display_name,password_hash,role,is_active,created_at,last_login_at)
      SELECT id,username,display_name,password_hash,role,is_active,created_at,last_login_at
      FROM _v58_users_legacy;
    DROP TABLE _v58_users_legacy;
    CREATE INDEX idx_users_username ON users(username);
    CREATE INDEX idx_users_role ON users(role);
  `);
  const countAfter = Number((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n);
  if (countAfter !== countBefore) {
    throw new MigrationError(`[v58] users 重建前后行数不一致：${countBefore} → ${countAfter}`);
  }
  verifyV58UserRoleConstraint(db);
}

/**
 * v58 反向演练脚本：仅移除 role CHECK，完整保留用户行与索引。
 * 供发布前升级/回退演练使用，不由应用启动路径自动执行。
 */
export const V58_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_users_username;
  DROP INDEX IF EXISTS idx_users_role;
  ALTER TABLE users RENAME TO _v58_users_checked;
  ${USERS_TABLE_WITHOUT_ROLE_CHECK_SQL};
  INSERT INTO users (id,username,display_name,password_hash,role,is_active,created_at,last_login_at)
    SELECT id,username,display_name,password_hash,role,is_active,created_at,last_login_at
    FROM _v58_users_checked;
  DROP TABLE _v58_users_checked;
  CREATE INDEX idx_users_username ON users(username);
  CREATE INDEX idx_users_role ON users(role);
`;

export const migration: VersionedMigration = {
  version: 58,
  label: '外部审核整改 R-B：用户角色数据库约束',
  statements: [],
  run: migrateV58UserRoleConstraint,
};
