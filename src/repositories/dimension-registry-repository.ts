/**
 * dimension-registry-repository.ts
 * 量纲注册表（field_type_dimensions）数据访问层
 *
 * standard_field_type → M(质量)/L(长度)/T(时间)/Θ(温度) 维度指数（定义性数据）。
 * 支撑 Buckingham π 无量纲化的量纲齐性判断与同量纲字段分组（见 desensitization-pipeline
 * 的 computeBuckinghamPi）。纯无量纲量（百分比/比率/收率/pH）dimensionless=1、各指数 0。
 *
 * 种子见 database.ts:seedFieldTypeDimensions（平台级，pack_id='builtin'，幂等）。
 */
import { getDatabase } from '../main/database';

export interface FieldDimension {
  standard_field_type: string;
  m_exp: number;
  l_exp: number;
  t_exp: number;
  theta_exp: number;
  dimensionless: number; // 1=纯无量纲量
}

export class DimensionRegistryRepository {
  /** 按 standard_field_type 查维度指数；找不到返回 null。 */
  getDimension(standardFieldType: string | null | undefined): FieldDimension | null {
    if (!standardFieldType) return null;
    try {
      const db = getDatabase();
      return (db.prepare(
        `SELECT standard_field_type, m_exp, l_exp, t_exp, theta_exp, dimensionless
         FROM field_type_dimensions WHERE standard_field_type = ? LIMIT 1`
      ).get(standardFieldType) as FieldDimension | undefined) ?? null;
    } catch { return null; }
  }

  /**
   * 按 field_code 解析维度（经 field_dictionary.standard_field_type）。
   * 字段无 standard_field_type 或未在注册表中登记 → 返回 null（量纲未知）。
   */
  getDimensionByFieldCode(fieldCode: string): FieldDimension | null {
    try {
      const db = getDatabase();
      const row = db.prepare(
        `SELECT standard_field_type FROM field_dictionary WHERE field_code = ? LIMIT 1`
      ).get(fieldCode) as { standard_field_type: string | null } | undefined;
      return this.getDimension(row?.standard_field_type ?? null);
    } catch { return null; }
  }

  /** 两个 standard_field_type 是否量纲齐性（M/L/T/Θ 指数逐位相等且非无量纲混无量纲）。 */
  isHomogeneous(typeA: string, typeB: string): boolean {
    const a = this.getDimension(typeA), b = this.getDimension(typeB);
    if (!a || !b) return false;
    return a.m_exp === b.m_exp && a.l_exp === b.l_exp &&
           a.t_exp === b.t_exp && a.theta_exp === b.theta_exp &&
           a.dimensionless === b.dimensionless;
  }

  /** 列出全部维度登记（按 standard_field_type 升序）。 */
  listAll(): FieldDimension[] {
    try {
      const db = getDatabase();
      return db.prepare(
        `SELECT standard_field_type, m_exp, l_exp, t_exp, theta_exp, dimensionless
         FROM field_type_dimensions ORDER BY standard_field_type ASC`
      ).all() as FieldDimension[];
    } catch { return []; }
  }
}

export const dimensionRegistryRepository = new DimensionRegistryRepository();
