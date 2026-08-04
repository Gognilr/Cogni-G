/**
 * access-scope-repository.ts  V6.3 S4
 * `user_access_scopes` 的唯一写入路径。表本身在 v63 建立，但仓库内此前没有任何
 * INSERT，导致每个非 admin 用户在生产批次闭环上恒被 fail-closed 拒绝（见
 * docs/V6.3/list.md S4）。本仓储只做数据读写；具名 admin IPC
 * （src/main/ipc/access-scope.ts）负责鉴权、事务与审计原子性。
 */
import { getDatabase } from '../main/database';

export interface AccessScope {
  scope_id: number;
  user_id: number;
  plant_code: string | null;
  unit_code: string | null;
  process_code: string | null;
  granted_by_user_id: number;
  created_at: string;
}

export interface AccessScopeWithNames extends AccessScope {
  username: string;
  display_name: string;
  granted_by_username: string;
  granted_by_display_name: string;
}

export interface GrantAccessScopeParams {
  user_id: number;
  plant_code: string | null;
  unit_code: string | null;
  process_code: string | null;
  granted_by_user_id: number;
}

export class AccessScopeAlreadyExistsError extends Error {
  readonly errorCode = 'ALREADY_EXISTS';
  constructor() {
    super('该授权范围已存在，无需重复授予');
    this.name = 'AccessScopeAlreadyExistsError';
  }
}

export class AccessScopeRepository {
  /** 管理员总览：全部授权记录，附授权对象与授权人姓名，便于人语展示。 */
  listAll(): AccessScopeWithNames[] {
    const db = getDatabase();
    return db.prepare(`SELECT
        s.scope_id, s.user_id, s.plant_code, s.unit_code, s.process_code,
        s.granted_by_user_id, s.created_at,
        u.username AS username, u.display_name AS display_name,
        g.username AS granted_by_username, g.display_name AS granted_by_display_name
      FROM user_access_scopes s
      JOIN users u ON u.id = s.user_id
      JOIN users g ON g.id = s.granted_by_user_id
      ORDER BY u.display_name ASC, s.created_at DESC`).all() as AccessScopeWithNames[];
  }

  listForUser(userId: number): AccessScope[] {
    const db = getDatabase();
    return db.prepare(`SELECT scope_id, user_id, plant_code, unit_code, process_code,
        granted_by_user_id, created_at
      FROM user_access_scopes WHERE user_id = ? ORDER BY created_at DESC`).all(userId) as AccessScope[];
  }

  findById(scopeId: number): AccessScope | null {
    const db = getDatabase();
    return (db.prepare(`SELECT scope_id, user_id, plant_code, unit_code, process_code,
        granted_by_user_id, created_at
      FROM user_access_scopes WHERE scope_id = ?`).get(scopeId) as AccessScope) ?? null;
  }

  /**
   * 插入一条授权。CHECK(plant_code IS NOT NULL OR unit_code IS NOT NULL OR
   * process_code IS NOT NULL) 由数据库兜底；唯一索引
   * ux_user_access_scopes_normalized 兜底重复授予，命中时抛
   * AccessScopeAlreadyExistsError 供上层转换为稳定 IPC 错误码。
   */
  grant(params: GrantAccessScopeParams): AccessScope {
    const db = getDatabase();
    const now = new Date().toISOString();
    try {
      const result = db.prepare(`INSERT INTO user_access_scopes
        (user_id, plant_code, unit_code, process_code, granted_by_user_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(
        params.user_id,
        params.plant_code,
        params.unit_code,
        params.process_code,
        params.granted_by_user_id,
        now,
      );
      return this.findById(Number(result.lastInsertRowid))!;
    } catch (error) {
      const code = String((error as { code?: unknown }).code ?? '');
      if (code.startsWith('SQLITE_CONSTRAINT_UNIQUE') || code.startsWith('SQLITE_CONSTRAINT') && /ux_user_access_scopes_normalized/.test(String((error as Error).message))) {
        throw new AccessScopeAlreadyExistsError();
      }
      throw error;
    }
  }

  /** 返回被删除的行数（0 表示目标不存在，供上层稳定 NOT_FOUND）。 */
  revoke(scopeId: number): boolean {
    const db = getDatabase();
    return db.prepare('DELETE FROM user_access_scopes WHERE scope_id = ?').run(scopeId).changes > 0;
  }
}

export const accessScopeRepository = new AccessScopeRepository();
