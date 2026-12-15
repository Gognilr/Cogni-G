import type Database from 'better-sqlite3';
import { MigrationError } from './types';

// 由版本登记层分配版本。空表起步，不能从管理员、既有范围、历史化验或同名旧表推定授权。
// 用户由外键绑定；工艺允许移除，旧记录保留给管理员回收，重建同码工艺不得继承。
const objects = {
  lab_verifier_grants: `CREATE TABLE lab_verifier_grants (
    grant_id TEXT PRIMARY KEY NOT NULL CHECK(length(grant_id)=36),
    user_id INTEGER NOT NULL REFERENCES users(id) CHECK(user_id>0),
    process_code TEXT NOT NULL CHECK(length(process_code) BETWEEN 1 AND 64
      AND substr(process_code,1,1) GLOB '[A-Za-z0-9]' AND process_code NOT GLOB '*[^A-Za-z0-9_-]*'
      AND upper(process_code)<>'ALL'),
    process_created_at TEXT NOT NULL CHECK(length(trim(process_created_at))>0),
    granted_by INTEGER NOT NULL REFERENCES users(id) CHECK(granted_by>0 AND granted_by<>user_id),
    granted_at TEXT NOT NULL CHECK(length(trim(granted_at))>0),
    invalidated_at TEXT,
    revoked_by INTEGER REFERENCES users(id),
    revoked_at TEXT,
    CHECK((revoked_by IS NULL AND revoked_at IS NULL) OR
          (revoked_by IS NOT NULL AND revoked_by>0 AND revoked_at IS NOT NULL AND length(trim(revoked_at))>0))
  )`,
  ux_lab_verifier_open: `CREATE UNIQUE INDEX ux_lab_verifier_open
    ON lab_verifier_grants(user_id,process_code) WHERE revoked_at IS NULL`,
  trg_lab_verifier_issue: `CREATE TRIGGER trg_lab_verifier_issue BEFORE INSERT ON lab_verifier_grants
    WHEN NEW.revoked_at IS NOT NULL OR NEW.invalidated_at IS NOT NULL
      OR NOT EXISTS (SELECT 1 FROM users WHERE id=NEW.user_id AND is_active=1 AND account_kind='human')
      OR NOT EXISTS (SELECT 1 FROM users WHERE id=NEW.granted_by AND is_active=1 AND account_kind='human' AND role='admin')
      OR NOT EXISTS (SELECT 1 FROM process_defs WHERE process_code=NEW.process_code AND created_at=NEW.process_created_at)
    BEGIN SELECT RAISE(ABORT,'LAB_VERIFIER_INVALID_GRANT'); END`,
  trg_lab_verifier_transition: `CREATE TRIGGER trg_lab_verifier_transition BEFORE UPDATE ON lab_verifier_grants
    WHEN OLD.revoked_at IS NOT NULL OR NEW.grant_id IS NOT OLD.grant_id OR NEW.user_id IS NOT OLD.user_id
      OR NEW.process_code IS NOT OLD.process_code OR NEW.process_created_at IS NOT OLD.process_created_at
      OR NEW.granted_by IS NOT OLD.granted_by OR NEW.granted_at IS NOT OLD.granted_at
      OR (OLD.invalidated_at IS NOT NULL AND NEW.invalidated_at IS NOT OLD.invalidated_at)
      OR (NEW.revoked_at IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM users WHERE id=NEW.revoked_by AND is_active=1 AND account_kind='human' AND role='admin'))
    BEGIN SELECT RAISE(ABORT,'LAB_VERIFIER_INVALID_TRANSITION'); END`,
  trg_lab_verifier_user: `CREATE TRIGGER trg_lab_verifier_user
    AFTER UPDATE OF is_active,account_kind,username,created_at,role ON users
    WHEN NEW.is_active IS NOT 1 OR NEW.account_kind IS NOT 'human' OR NEW.username IS NOT OLD.username
      OR NEW.created_at IS NOT OLD.created_at OR NEW.role IS NOT OLD.role
    BEGIN
      UPDATE lab_verifier_grants SET invalidated_at=datetime('now')
      WHERE user_id=OLD.id AND revoked_at IS NULL AND invalidated_at IS NULL;
    END`,
  trg_lab_verifier_process_removed: `CREATE TRIGGER trg_lab_verifier_process_removed AFTER DELETE ON process_defs
    BEGIN
      UPDATE lab_verifier_grants SET invalidated_at=datetime('now')
      WHERE process_code=OLD.process_code AND revoked_at IS NULL AND invalidated_at IS NULL;
    END`,
  trg_lab_verifier_process_replaced: `CREATE TRIGGER trg_lab_verifier_process_replaced
    AFTER UPDATE OF process_code,created_at ON process_defs
    WHEN NEW.process_code IS NOT OLD.process_code OR NEW.created_at IS NOT OLD.created_at
    BEGIN
      UPDATE lab_verifier_grants SET invalidated_at=datetime('now')
      WHERE process_code=OLD.process_code AND revoked_at IS NULL AND invalidated_at IS NULL;
    END`,
};

/** 核对约束、唯一索引的列及条件、触发器正文，不接受只有名字相同的结构。 */
export function verifyLabVerifierGrants(db: Database.Database): void {
  const schema = db.prepare('SELECT sql FROM main.sqlite_schema WHERE name=?');
  for (const [name, sql] of Object.entries(objects)) {
    const row = schema.get(name) as { sql: string } | undefined;
    if (row?.sql !== sql) throw new MigrationError('具名化验核验授权结构不符：' + name);
  }
  if (db.prepare('PRAGMA foreign_key_check(lab_verifier_grants)').get()) {
    throw new MigrationError('具名化验核验授权账号引用不完整');
  }
}

export function upLabVerifierGrants(db: Database.Database): void {
  db.transaction(() => {
    for (const sql of Object.values(objects)) db.exec(sql);
    verifyLabVerifierGrants(db);
  })();
}

// 仅隔离逆向验证。三个附属父表的触发器必须显式摘除，其他索引和触发器随表移除。
export const LAB_VERIFIER_GRANTS_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_lab_verifier_process_replaced;
  DROP TRIGGER IF EXISTS trg_lab_verifier_process_removed;
  DROP TRIGGER IF EXISTS trg_lab_verifier_user;
  DROP TABLE IF EXISTS lab_verifier_grants;
`;

export function downLabVerifierGrants(db: Database.Database): void {
  db.transaction(() => db.exec(LAB_VERIFIER_GRANTS_REVERSE_SQL))();
}
