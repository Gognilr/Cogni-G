/**
 * desens-uuid-map-repository.ts
 * 跨任务持久 FPE UUID 锚点映射表的数据访问层
 *
 * 规范来源：工智策 V2.0 落地规划与系统优化规范书（深度执行版）§二.A
 * "FPE 格式保留加密映射表（最高机密，仅内部只读）"
 *
 * 与 task_field_mappings 的区别：
 *   - task_field_mappings：按任务隔离，用于单次分析任务内的 restore 关联
 *   - desens_uuid_map：全局共享，保证同一原始值在不同任务中始终生成相同 FPE 密文
 *
 * 访问控制：Repository 本身不对外暴露 IPC 接口（仅内部 Service 层调用），
 * 防止前端直接读取原始值与密文的对照关系。
 */
import { getDatabase } from '../main/database';

export interface DesensFpeMapping {
  uuid_anchor: string;
  raw_value: string;
  fpe_cipher: string;
  created_at: string;
}

export class DesensFpeMapRepository {
  /**
   * 按原始值查询已存在的 FPE uuid_anchor。
   * 若找到则直接复用，避免为同一原始值生成多个不同密文。
   * @param rawValue 原始明文值，如 'R-102A'
   * @returns uuid_anchor（FPE 密文），找不到返回 null
   */
  lookupByRaw(rawValue: string): string | null {
    const db = getDatabase();
    const row = db.prepare(
      'SELECT uuid_anchor FROM desens_uuid_map WHERE raw_value = ? LIMIT 1'
    ).get(rawValue) as { uuid_anchor: string } | undefined;
    return row ? row.uuid_anchor : null;
  }

  /**
   * 按 uuid_anchor（FPE 密文）查询原始值，用于 restore 流程。
   * @param anchor FPE 密文，如 'X-AB-4819-Y'
   * @returns 原始明文值，找不到返回 null
   */
  lookupByAnchor(anchor: string): string | null {
    const db = getDatabase();
    const row = db.prepare(
      'SELECT raw_value FROM desens_uuid_map WHERE uuid_anchor = ? LIMIT 1'
    ).get(anchor) as { raw_value: string } | undefined;
    return row ? row.raw_value : null;
  }

  /**
   * 插入或幂等更新一条 FPE 映射记录。
   * 若 uuid_anchor 已存在则不修改（保持首次生成时的一致性）。
   * @param rawValue  原始明文值
   * @param fpeAnchor FPE 密文（同时作为 uuid_anchor 和 fpe_cipher 写入）
   */
  upsertMapping(rawValue: string, fpeAnchor: string): void {
    const db = getDatabase();
    db.prepare(`
      INSERT INTO desens_uuid_map (uuid_anchor, raw_value, fpe_cipher, created_at)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(uuid_anchor) DO NOTHING
    `).run(fpeAnchor, rawValue, fpeAnchor);
  }

  /**
   * 查询映射表中的全部记录（供内部审计，不对前端暴露）。
   * @param limit 最多返回条数，默认 200
   */
  listAll(limit = 200): DesensFpeMapping[] {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM desens_uuid_map ORDER BY created_at DESC LIMIT ?'
    ).all(limit) as DesensFpeMapping[];
  }

  /**
   * 按原始值精确删除一条映射记录（仅供管理维护使用，需谨慎）。
   */
  deleteByRaw(rawValue: string): void {
    const db = getDatabase();
    db.prepare('DELETE FROM desens_uuid_map WHERE raw_value = ?').run(rawValue);
  }
}

export const desensFpeMapRepository = new DesensFpeMapRepository();
