/**
 * industrial-limits-repository.ts
 * 绝对物理极值沙箱表（industrial_limits）的数据访问层
 *
 * 规范来源：工智策 V2.0 落地规划与系统优化规范书（深度执行版）
 *   §一.B.2 "逆向恢复物理极值沙箱表（Double-Gatekeeper 强依赖）"
 *   §三.1 DimensionlessTransformer — encode/decode 公式依赖此表
 *
 * 与 process_metric_definitions 的关键区别：
 *   - process_metric_definitions：存储工艺设计值（工程师可调节的目标区间）
 *   - industrial_limits：存储设备/物质的【绝对物理安全极限】，不可超越
 *     例：某反应器最高耐压 8 MPa（物理极限）vs 操作压力设计目标 2-4 MPa（设计值）
 *
 * 用途：
 *   1. Double-Gatekeeper restore 拦截：LLM 建议值还原后若越界，强制截断并告警
 *   2. Buckingham π 公式 encode/decode：以极值中点和半程作为归一化基准
 */
import { getDatabase } from '../main/database';

export interface IndustrialLimit {
  param_code: string;
  param_name: string;
  min_value: number;
  max_value: number;
  unit: string | null;
  enabled?: number; // 1=启用（默认），0=禁用（脱敏网关视同未配置）
  updated_at: string;
}

export class IndustrialLimitsRepository {
  /**
   * 按 param_code 查询单个物理极值记录。
   * @param paramCode 参数编码，与 field_code 对应，如 'TEMP_REACT_01'
   * @returns 极值记录，找不到返回 null
   */
  getLimit(paramCode: string): IndustrialLimit | null {
    const db = getDatabase();
    // 问题#9：脱敏网关（Double-Gatekeeper / π 归一化）只看启用的极值；
    // 禁用记录视同未配置 → 自动回退历史统计模式（与"删除"行为一致）。
    return db.prepare(
      'SELECT * FROM industrial_limits WHERE param_code = ? AND enabled = 1'
    ).get(paramCode) as IndustrialLimit | null;
  }

  /**
   * 查询全部物理极值记录，按 param_code 升序。
   */
  listAllLimits(): IndustrialLimit[] {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM industrial_limits ORDER BY param_code ASC'
    ).all() as IndustrialLimit[];
  }

  /**
   * 新增或更新一条物理极值记录（UPSERT）。
   * 调用方必须确保 minValue < maxValue，否则拒绝写入。
   * @param paramCode  参数编码（主键）
   * @param paramName  可读名称
   * @param minValue   物理极限下界
   * @param maxValue   物理极限上界
   * @param unit       物理单位（可选，如 '℃'、'MPa'、'kg/h'）
   * @throws 若 minValue >= maxValue 抛出参数错误
   */
  upsertLimit(
    paramCode: string,
    paramName: string,
    minValue: number,
    maxValue: number,
    unit?: string
  ): IndustrialLimit {
    if (minValue >= maxValue) {
      throw new Error(`物理极值参数错误：min_value(${minValue}) 必须小于 max_value(${maxValue})`);
    }
    const db = getDatabase();
    db.prepare(`
      INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, unit, updated_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(param_code) DO UPDATE SET
        param_name  = excluded.param_name,
        min_value   = excluded.min_value,
        max_value   = excluded.max_value,
        unit        = excluded.unit,
        updated_at  = datetime('now')
    `).run(paramCode, paramName, minValue, maxValue, unit ?? null);
    return this.getLimit(paramCode) as IndustrialLimit;
  }

  /**
   * 删除一条物理极值记录。
   * 调用方应在 IPC handler 层写审计日志（此处不重复写）。
   * @param paramCode 参数编码（主键）
   * @returns 是否成功删除（找不到记录时返回 false）
   */
  deleteLimit(paramCode: string): boolean {
    const db = getDatabase();
    const result = db.prepare(
      'DELETE FROM industrial_limits WHERE param_code = ?'
    ).run(paramCode);
    return result.changes > 0;
  }

  /**
   * 问题#9：启用/禁用一条物理极值记录（软删除语义）。
   * 禁用后该极值对脱敏网关不可见，但仍保留在管理列表中可随时重新启用。
   * @returns 是否命中记录
   */
  setEnabled(paramCode: string, enabled: boolean): boolean {
    const db = getDatabase();
    const result = db.prepare(
      `UPDATE industrial_limits SET enabled = ?, updated_at = datetime('now') WHERE param_code = ?`
    ).run(enabled ? 1 : 0, paramCode);
    return result.changes > 0;
  }

  /**
   * 批量导入物理极值（事务写入，原子性保证）。
   * 重复 param_code 使用 UPSERT 策略。
   */
  batchUpsert(
    records: Array<{ paramCode: string; paramName: string; minValue: number; maxValue: number; unit?: string }>
  ): number {
    const db = getDatabase();
    const stmt = db.prepare(`
      INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, unit, updated_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(param_code) DO UPDATE SET
        param_name = excluded.param_name,
        min_value  = excluded.min_value,
        max_value  = excluded.max_value,
        unit       = excluded.unit,
        updated_at = datetime('now')
    `);
    let count = 0;
    const batch = db.transaction(() => {
      for (const r of records) {
        if (r.minValue >= r.maxValue) continue; // 非法数据跳过
        stmt.run(r.paramCode, r.paramName, r.minValue, r.maxValue, r.unit ?? null);
        count++;
      }
    });
    batch();
    return count;
  }
}

export const industrialLimitsRepository = new IndustrialLimitsRepository();
