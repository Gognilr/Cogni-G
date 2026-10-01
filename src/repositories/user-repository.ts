/**
 * user-repository.ts  W-33
 * 多用户账户体系 CRUD。密码哈希由 auth.ts 负责（Argon2id），
 * 本 Repository 只做数据读写，不直接处理明文密码。
 */
import { getDatabase } from '../main/database';

export type UserRole = 'admin' | 'operator';
/** V6.8 S3-2：`system` 只有一个——数据引擎的系统账号（不能登录、不进用户管理，见 data-engine-identity）。 */
export type UserAccountKind = 'human' | 'system';

export interface User {
  id: number;
  username: string;
  display_name: string;
  password_hash: string;
  role: UserRole;
  is_active: number;
  created_at: string;
  last_login_at: string | null;
  account_kind: UserAccountKind;
}

export interface UserPublic {
  id: number;
  username: string;
  display_name: string;
  role: UserRole;
  is_active: number;
  created_at: string;
  last_login_at: string | null;
}

export class UserRepository {

  /** 按用户名查找（含密码哈希，仅供认证使用）*/
  findByUsername(username: string): User | null {
    const db = getDatabase();
    return (db.prepare('SELECT * FROM users WHERE username = ? AND is_active = 1').get(username) as User) ?? null;
  }

  findById(id: number): User | null {
    const db = getDatabase();
    return (db.prepare('SELECT * FROM users WHERE id = ?').get(id) as User) ?? null;
  }

  listAll(): UserPublic[] {
    const db = getDatabase();
    return db.prepare(
      "SELECT id, username, display_name, role, is_active, created_at, last_login_at FROM users WHERE account_kind='human' ORDER BY role DESC, id ASC"
    ).all() as UserPublic[];
  }

  /** 只数真人账号：系统账号随迁移存在，不能让「已有用户」把首次管理员向导挡掉。 */
  countAll(): number {
    const db = getDatabase();
    return ((db.prepare("SELECT COUNT(*) as n FROM users WHERE account_kind='human'").get() as { n: number }).n);
  }

  countAdmins(): number {
    const db = getDatabase();
    return ((db.prepare("SELECT COUNT(*) as n FROM users WHERE role = 'admin' AND is_active = 1").get() as { n: number }).n);
  }

  create(params: { username: string; display_name: string; password_hash: string; role: UserRole }): User {
    const db = getDatabase();
    const result = db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role)
       VALUES (?, ?, ?, ?)`
    ).run(params.username, params.display_name, params.password_hash, params.role);
    return this.findById(result.lastInsertRowid as number)!;
  }

  /** 系统账号不可管理：以下三个写方法在仓储层也拒绝（库层另有 SYSTEM_ACCOUNT_IMMUTABLE 触发器兜底）。 */
  isSystemAccount(id: number): boolean {
    const db = getDatabase();
    return !!db.prepare("SELECT 1 FROM users WHERE id = ? AND account_kind = 'system'").get(id);
  }

  updatePasswordHash(id: number, passwordHash: string): boolean {
    const db = getDatabase();
    return db.prepare("UPDATE users SET password_hash = ? WHERE id = ? AND account_kind = 'human'").run(passwordHash, id).changes > 0;
  }

  updateProfile(id: number, data: { display_name?: string; role?: UserRole }): boolean {
    const db = getDatabase();
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (data.display_name !== undefined) { sets.push('display_name = ?'); vals.push(data.display_name); }
    if (data.role !== undefined) { sets.push('role = ?'); vals.push(data.role); }
    if (!sets.length) return false;
    vals.push(id);
    return db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ? AND account_kind = 'human'`).run(...vals).changes > 0;
  }

  setActive(id: number, active: boolean): boolean {
    const db = getDatabase();
    return db.prepare("UPDATE users SET is_active = ? WHERE id = ? AND account_kind = 'human'").run(active ? 1 : 0, id).changes > 0;
  }

  touchLastLogin(id: number): void {
    const db = getDatabase();
    db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(id);
  }
}

export const userRepository = new UserRepository();
