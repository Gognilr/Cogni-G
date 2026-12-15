/**
 * industrial-quantity-service.ts · V6.0 E1 量纲内核（DB 接线层）
 *
 * 设计源：docs/V6.0/E1_量纲内核类型设计.md §4｜规格源：跃迁建议书 §A1。
 *
 * 底座复用（全局裁定 5：**禁建平行元数据表**）：
 *   - `field_dictionary`（field_code → unit / standard_field_type）
 *   - `field_type_dimensions`（standard_field_type → M/L/T/Θ 指数，经 dimension-registry-repository）
 *   - `unit_conversions`（base = from × factor + offset，to_unit 恒为该 dimension 的 base 单位）
 *   - `substance_molar_mass`（摩尔↔质量桥）
 *
 * 纯类型/纯运算在 industrial-quantity.ts（零 DB 依赖），本文件只负责「查库 → 归一 → 造 Quantity」
 * 与「Quantity → 出口单位」两个边界，以及三查合一的进程内缓存。
 */
import type Database from 'better-sqlite3';
import {
  DimensionError,
  DIM_CURRENCY,
  DIM_DIMLESS,
  DIM_TEMPERATURE,
  DIM_TEMPERATURE_DELTA,
  dimensionKey,
  isDeltaDim,
  makeQuantity,
  parseDimensionKey,
  type DimensionKey,
  type Quantity,
} from './industrial-quantity';
import { currentQuantityMetadataEpoch } from './quantity-cache-epoch';

type DB = Database.Database;

interface DictRow {
  unit: string | null;
  standard_field_type: string | null;
}
interface DimRow {
  m_exp: number;
  l_exp: number;
  t_exp: number;
  theta_exp: number;
  n_exp?: number;
  dimensionless: number;
}
interface ConvRow {
  to_unit: string;
  factor: number;
  offset: number;
  dimension: string;
}

/**
 * Q-012：标准状态体积（nm3 系）与工况体积（m3 系）不是同一个量，不能用因子 1 互换。
 * 换算表（v073）把 nm3/h 登记为 m3/h 的同族因子 1，这里在换算入口把标准态单位保留为自己的 base，
 * 与工况体积换算（toDisplay 到 m3/h）时因 base 不同而抛 CROSS_DIMENSION_CONVERSION，必须经
 * convertStandardGasVolume 并提供参比温压，不得静默等价。
 */
const STANDARD_STATE_UNITS = new Set(['nm3', 'nm3/h', 'nm3/min', 'nm3/s', 'nm3/d']);
export function isStandardStateVolumeUnit(u: string | null | undefined): boolean {
  return STANDARD_STATE_UNITS.has(normalizeUnitCode(u));
}

/** 单位归一（与 db-seeds-platform.ts:normUnitCode / llm-tool-registry.ts:normUnit 同口径）。 */
export function normalizeUnitCode(u: string | null | undefined): string {
  if (!u) return '';
  return String(u).trim().toLowerCase()
    .replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '')
    .replace(/²/g, '2').replace(/³/g, '3');
}

export class IndustrialQuantityService {
  // 三查合一缓存（字典/量纲/换算），字典写操作后由 clearCache() 失效
  private dictCache = new Map<string, DictRow | null>();
  private dimCache = new Map<string, DimensionKey | null>();
  private convCache = new Map<string, ConvRow | null>();
  private registeredDims: Set<string> | null = null;
  private cacheDatabase: DB | null = null;
  private cacheEpoch = -1;

  /** 字典/量纲注册/单位换算发生写入后调用（dict.edit / pack.import 等写路径）。 */
  clearCache(): void {
    this.dictCache.clear();
    this.dimCache.clear();
    this.convCache.clear();
    this.registeredDims = null;
    this.cacheDatabase = null;
    this.cacheEpoch = currentQuantityMetadataEpoch();
  }

  private db(db?: DB): DB {
    return db ?? (require('../main/database') as typeof import('../main/database')).getDatabase();
  }

  private databaseForCache(db?: DB): DB {
    const database = this.db(db);
    const epoch = currentQuantityMetadataEpoch();
    if (this.cacheDatabase !== database || this.cacheEpoch !== epoch) {
      this.dictCache.clear();
      this.dimCache.clear();
      this.convCache.clear();
      this.registeredDims = null;
      this.cacheDatabase = database;
      this.cacheEpoch = epoch;
    }
    return database;
  }

  // ── 元数据查询 ────────────────────────────────────────────────────────────
  private getDictRow(fieldCode: string, db?: DB): DictRow | null {
    const database = this.databaseForCache(db);
    if (this.dictCache.has(fieldCode)) return this.dictCache.get(fieldCode) ?? null;
    let row: DictRow | null = null;
    try {
      row = (database.prepare(
        'SELECT unit, standard_field_type FROM field_dictionary WHERE field_code = ? LIMIT 1'
      ).get(fieldCode) as DictRow | undefined) ?? null;
    } catch {
      row = null; // 表缺失/库未初始化：按「未登记」处理，由调用点拿到 UNREGISTERED_DIMENSION
    }
    this.dictCache.set(fieldCode, row);
    return row;
  }

  /** standard_field_type → DimensionKey；未登记返回 null。 */
  dimensionOfStandardType(standardFieldType: string | null | undefined, db?: DB): DimensionKey | null {
    if (!standardFieldType) return null;
    const database = this.databaseForCache(db);
    if (this.dimCache.has(standardFieldType)) return this.dimCache.get(standardFieldType) ?? null;
    let key: DimensionKey | null = null;
    try {
      let row: DimRow | undefined;
      try {
        row = database.prepare(
          `SELECT m_exp, l_exp, t_exp, theta_exp, n_exp, dimensionless
             FROM field_type_dimensions WHERE standard_field_type = ?
            ORDER BY (pack_id='builtin') DESC LIMIT 1`
        ).get(standardFieldType) as DimRow | undefined;
      } catch {
        // v72 及更早的测试夹具没有 n_exp；它们仍按 N=0 的旧量纲契约读取。
        row = database.prepare(
          `SELECT m_exp, l_exp, t_exp, theta_exp, 0 AS n_exp, dimensionless
             FROM field_type_dimensions WHERE standard_field_type = ?
            ORDER BY (pack_id='builtin') DESC LIMIT 1`
        ).get(standardFieldType) as DimRow | undefined;
      }
      if (row) {
        key = row.dimensionless === 1
          ? DIM_DIMLESS
          : dimensionKey({
              m: row.m_exp, l: row.l_exp, t: row.t_exp, theta: row.theta_exp, n: row.n_exp ?? 0,
              // 温差类型在注册表里与温度同指数（Θ1），靠 standard_field_type 区分绝对/差值
              delta: standardFieldType === 'temperature_delta',
            });
      }
    } catch {
      key = null;
    }
    this.dimCache.set(standardFieldType, key);
    return key;
  }

  /**
   * field_code → DimensionKey（经 field_dictionary.standard_field_type）。
   * null = 量纲未知（E2 经济门按「未知即阻断」处理）。
   */
  dimensionOfField(fieldCode: string, db?: DB): DimensionKey | null {
    const dict = this.getDictRow(fieldCode, db);
    if (!dict) return null;
    return this.dimensionOfStandardType(dict.standard_field_type, db);
  }

  /**
   * 单位 → DimensionKey：`unit_conversions.dimension`（族名，如 mass/flow/temperature）
   * → `field_type_dimensions`（族名即 standard_field_type）。**零平行表**，两张既有表串起来。
   *
   * null = 该单位无换算行（%/ppm/pH 等纯录入单位）或族名未登记量纲——E2 经济门据此判定
   * 「跨单位计价无法证明量纲齐性」。
   */
  dimensionOfUnit(unitCode: string | null | undefined, db?: DB): DimensionKey | null {
    const code = normalizeUnitCode(unitCode);
    if (!code) return null;
    const conv = this.getConvRow(code, db);
    if (!conv || !conv.dimension) return null;
    return this.dimensionOfStandardType(conv.dimension, db);
  }

  /**
   * Graph metadata cannot turn a length/speed/unknown unit into a ratio by
   * declaring quantity_kind=DIMENSIONLESS. This is an eligibility check only:
   * no numeric conversion takes place, and pH is never a linear fraction.
   */
  provesDimensionlessPair(unit: string | null | undefined, canonical: string | null | undefined, db?: DB): boolean {
    const form = (s: string | null | undefined) => {
      const key = normalizeUnitCode(s);
      return !key || key === '1' || key === '-' || key === 'ratio' ? 'fraction' : key;
    };
    const a = form(unit), b = form(canonical);
    if (!String(canonical ?? '').trim()) return false;
    if (a === 'ph' || b === 'ph') return a === b;
    const prove = (code: string) => {
      if (code === 'fraction') return { family: 'fraction', factor: 1 };
      const row = this.getConvRow(code, db);
      if (!row || row.factor <= 0 || !Number.isFinite(row.factor) || row.offset !== 0 ||
          this.dimensionOfStandardType(row.dimension, db) !== DIM_DIMLESS) return null;
      return { family: form(row.to_unit), factor: row.factor };
    };
    const x = prove(a), y = prove(b);
    return !!x && !!y && x.family === y.family;
  }

  /** 该量纲是否已在 field_type_dimensions 登记（mul/div 派生量纲落库前的核验）。 */
  isRegisteredDim(dim: string, db?: DB): boolean {
    if (dim === DIM_DIMLESS || dim === DIM_CURRENCY) return true;
    const database = this.databaseForCache(db);
    if (!this.registeredDims) {
      const set = new Set<string>();
      try {
        let rows: Array<DimRow & { standard_field_type: string }>;
        try {
          rows = database.prepare(
            'SELECT standard_field_type, m_exp, l_exp, t_exp, theta_exp, n_exp, dimensionless FROM field_type_dimensions'
          ).all() as Array<DimRow & { standard_field_type: string }>;
        } catch {
          rows = database.prepare(
            'SELECT standard_field_type, m_exp, l_exp, t_exp, theta_exp, 0 AS n_exp, dimensionless FROM field_type_dimensions'
          ).all() as Array<DimRow & { standard_field_type: string }>;
        }
        for (const r of rows) {
          set.add(r.dimensionless === 1
            ? DIM_DIMLESS
            : dimensionKey({
                m: r.m_exp, l: r.l_exp, t: r.t_exp, theta: r.theta_exp, n: r.n_exp ?? 0,
                delta: r.standard_field_type === 'temperature_delta',
              }));
        }
      } catch { /* 表缺失 → 空集，全部按未登记处理 */ }
      this.registeredDims = set;
    }
    return this.registeredDims.has(dim);
  }

  private getConvRow(unitCode: string, db?: DB): ConvRow | null {
    const code = normalizeUnitCode(unitCode);
    if (!code) return null;
    const database = this.databaseForCache(db);
    if (this.convCache.has(code)) return this.convCache.get(code) ?? null;
    let row: ConvRow | null = null;
    try {
      row = (database.prepare(
        `SELECT to_unit, factor, offset, dimension FROM unit_conversions
          WHERE from_unit = ? ORDER BY (pack_id='builtin') DESC LIMIT 1`
      ).get(code) as ConvRow | undefined) ?? null;
    } catch {
      row = null;
    }
    this.convCache.set(code, row);
    return row;
  }

  private unitDimensionMatches(fieldDim: DimensionKey, unitDim: DimensionKey | null): boolean {
    return unitDim === fieldDim
      || (fieldDim === DIM_TEMPERATURE_DELTA && unitDim === DIM_TEMPERATURE);
  }

  // ── 入口：原始值 → base 单位 Quantity ───────────────────────────────────────
  /**
   * 把某字段的一个原始录入值归一成 base 单位下的 Quantity。
   *
   * @param rawUnit 录入单位（缺省取 field_dictionary.unit）。
   * @throws DimensionError('UNREGISTERED_DIMENSION') 字段无 standard_field_type 或未登记量纲。
   * @throws DimensionError('NON_FINITE_VALUE') 值非有限数。
   */
  fromField(fieldCode: string, rawValue: number, rawUnit?: string | null, db?: DB): Quantity {
    const database = this.databaseForCache(db);
    const dict = this.getDictRow(fieldCode, db);
    const dim = this.dimensionOfStandardType(dict ? dict.standard_field_type : null, db);
    if (!dim) {
      throw new DimensionError(
        'UNREGISTERED_DIMENSION',
        `字段 ${fieldCode} 未登记量纲（standard_field_type=${dict ? String(dict.standard_field_type) : 'null'}）`
      );
    }
    const unit = rawUnit != null && String(rawUnit) !== '' ? rawUnit : (dict ? dict.unit : null);
    const code = normalizeUnitCode(unit);
    if (!code) throw new DimensionError('UNKNOWN_UNIT', `字段 ${fieldCode} 缺少录入单位`);
    // Same physical dimension is not the same gas basis. An override must not
    // reinterpret a standard-state reading as an actual-volume field (or vice versa).
    if (dict?.unit && (isStandardStateVolumeUnit(dict.unit) !== isStandardStateVolumeUnit(code))) {
      throw new DimensionError('CROSS_DIMENSION_CONVERSION', `字段 ${fieldCode} 的标准态/工况与录入单位 ${unit} 不符，需要显式参比温压换算`);
    }
    const conv = this.getConvRow(code, database);
    if (conv) {
      const unitDim = this.dimensionOfStandardType(conv.dimension, database);
      if (!this.unitDimensionMatches(dim, unitDim)) {
        throw new DimensionError('CROSS_DIMENSION_CONVERSION', `字段 ${fieldCode} 量纲 ${dim} 与单位 ${unit} 的单位族 ${conv.dimension} 不一致`);
      }
    } else {
      const registered = database.prepare('SELECT dimension, convertible FROM units WHERE unit_code=? ORDER BY (pack_id=\'builtin\') DESC LIMIT 1')
        .get(code) as { dimension: string | null; convertible: number } | undefined;
      if (!registered || registered.convertible !== 0) {
        throw new DimensionError('UNKNOWN_UNIT', `字段 ${fieldCode} 的单位 ${unit} 未登记为可用单位`);
      }
      if (registered.dimension) {
        const unitDim = this.dimensionOfStandardType(registered.dimension, database);
        if (!this.unitDimensionMatches(dim, unitDim)) {
          throw new DimensionError('CROSS_DIMENSION_CONVERSION', `字段 ${fieldCode} 量纲 ${dim} 与单位 ${unit} 的单位族 ${registered.dimension} 不一致`);
        }
      } else if (dim !== DIM_DIMLESS) {
        throw new DimensionError('UNKNOWN_UNIT', `单位 ${unit} 没有可证明的量纲，不能用于字段 ${fieldCode}`);
      }
    }
    const { value, baseUnit } = this.convertToBase(rawValue, unit, dim, database);
    return makeQuantity(value, baseUnit, dim);
  }

  /**
   * 单位 → base 单位数值折算（base = value × factor + offset）。
   * 无换算行的单位（%/ppm/pH 等纯录入单位）视为自身即 base，不做折算。
   * 温差量纲（Θ1Δ）**不套 offset**（℃/K 下温差数值相等）。
   */
  convertToBase(
    rawValue: number,
    unit: string | null | undefined,
    dim: DimensionKey,
    db?: DB
  ): { value: number; baseUnit: string } {
    const code = normalizeUnitCode(unit);
    const conv = code ? this.getConvRow(code, db) : null;
    if (!conv) return { value: rawValue, baseUnit: code };
    const unitDim = this.dimensionOfStandardType(conv.dimension, db);
    if (!this.unitDimensionMatches(dim, unitDim)) {
      throw new DimensionError('CROSS_DIMENSION_CONVERSION', `单位 ${unit} 的单位族 ${conv.dimension} 与目标量纲 ${dim} 不一致`);
    }
    const offset = isDeltaDim(dim) ? 0 : conv.offset;
    // Q-012：标准态体积保持自己的 base（nm3/h），不并入工况体积 base（m3/h）
    if (STANDARD_STATE_UNITS.has(code)) {
      const representative = code.includes('/') ? 'nm3/h' : 'nm3';
      const root = this.getConvRow(representative, db);
      if (root && root.to_unit === conv.to_unit && root.factor > 0 && conv.factor > 0 && root.offset === 0 && offset === 0) {
        return { value: rawValue * conv.factor / root.factor, baseUnit: representative };
      }
      // No shared scale is registered: keeping the original value/unit is safe.
      return { value: rawValue, baseUnit: code };
    }
    return { value: rawValue * conv.factor + offset, baseUnit: conv.to_unit };
  }

  // ── 出口：Quantity → 展示单位 ───────────────────────────────────────────────
  /**
   * 出口转换（展示/导出边界）。跨量纲目标单位直接抛错
   * （复用 unit_conversions 既有「跨 dimension 不可换算」语义）。
   */
  toDisplay(q: Quantity, targetUnit: string, db?: DB): { value: number; unit: string } {
    const target = normalizeUnitCode(targetUnit);
    if (!target || target === normalizeUnitCode(q.baseUnit)) {
      return { value: q.value, unit: q.baseUnit };
    }
    const targetConv = this.getConvRow(target, db);
    if (!targetConv) {
      throw new DimensionError('UNKNOWN_UNIT', `目标单位 ${targetUnit} 不在 unit_conversions`);
    }
    // Q-012：标准态体积（nm3 系）只能换成标准态单位，工况体积（m3 系）只能换成工况单位，不得静默等价
    const baseIsStd = STANDARD_STATE_UNITS.has(normalizeUnitCode(q.baseUnit));
    const targetIsStd = STANDARD_STATE_UNITS.has(target);
    if (baseIsStd !== targetIsStd) {
      throw new DimensionError(
        'CROSS_DIMENSION_CONVERSION',
        `标准状态体积（${baseIsStd ? q.baseUnit : targetUnit}）与工况体积（${baseIsStd ? targetUnit : q.baseUnit}）不是同一个量，不能直接换算；需要参比温度和压力时请用标准气体体积换算`
      );
    }
    const sourceStandard = baseIsStd ? this.getConvRow(normalizeUnitCode(q.baseUnit), db) : null;
    const baseFamily = sourceStandard?.to_unit ?? q.baseUnit;
    if (normalizeUnitCode(targetConv.to_unit) !== normalizeUnitCode(baseFamily)) {
      throw new DimensionError(
        'CROSS_DIMENSION_CONVERSION',
        `目标单位 ${targetUnit}（族 base=${targetConv.to_unit}）与量值 base 单位 ${q.baseUnit} 不同族`
      );
    }
    const offset = isDeltaDim(q.dim) ? 0 : targetConv.offset;
    const baseValue = sourceStandard ? q.value * sourceStandard.factor + sourceStandard.offset : q.value;
    return { value: (baseValue - offset) / targetConv.factor, unit: target };
  }

  /**
   * Q-011：静态体积（l³ 量纲）的 base 单位是升（unit_conversions 体积族 base='l'），而体积流量族 base 是 m3/h，
   * 衡算归一一律按立方米使用。此处把任何体积量值显式折成 m3，避免 1000 倍偏差。
   * 非体积量纲、或 base 已是 m3 的量值原样返回。
   */
  toCubicMeters(q: Quantity, db?: DB): Quantity {
    const exp = parseDimensionKey(q.dim);
    if (!exp || exp.m !== 0 || exp.n !== 0 || exp.l !== 3 || exp.t !== 0) return q;
    const base = normalizeUnitCode(q.baseUnit);
    if (base === 'm3') return q;
    const { value } = this.toDisplay(q, 'm3', db);
    return makeQuantity(value, 'm3', q.dim);
  }

  // ── 摩尔桥（唯一允许改变量纲的「换算」）────────────────────────────────────────
  /**
   * 质量（M1，base=kg）↔ 物质的量（N1，base=mol）互桥，走 substance_molar_mass。
   * @param q 质量量值（M1）或摩尔量值（N1）
   * @param substance substance_molar_mass.fluid（大小写不敏感）
   */
  molarBridge(q: Quantity, substance: string, db?: DB): Quantity {
    let molarMass: number | null = null;
    try {
      const row = this.db(db).prepare(
        `SELECT molar_mass_g_mol FROM substance_molar_mass WHERE lower(fluid) = lower(?)
          ORDER BY (pack_id='builtin') DESC LIMIT 1`
      ).get(substance) as { molar_mass_g_mol: number } | undefined;
      molarMass = row ? row.molar_mass_g_mol : null;
    } catch {
      molarMass = null;
    }
    if (molarMass == null || !Number.isFinite(molarMass) || molarMass <= 0) {
      throw new DimensionError('UNKNOWN_SUBSTANCE', `substance_molar_mass 无 ${substance} 的分子量`);
    }
    const exp = parseDimensionKey(q.dim);
    if (!exp) {
      throw new DimensionError('DIMENSION_MISMATCH', `molarBridge: 无法解析量纲 ${q.dim}`);
    }
    if (exp.m === 1 && exp.n === 0) {
      // kg → mol：kg × 1000 / (g/mol)
      const dim = dimensionKey({ ...exp, m: 0, n: 1 });
      return makeQuantity(q.value * 1000 / molarMass, this.bridgeBaseUnit(q.baseUnit, 'kg', 'mol'), dim);
    }
    if (exp.n === 1 && exp.m === 0) {
      const dim = dimensionKey({ ...exp, n: 0, m: 1 });
      return makeQuantity(q.value * molarMass / 1000, this.bridgeBaseUnit(q.baseUnit, 'mol', 'kg'), dim);
    }
    throw new DimensionError(
      'DIMENSION_MISMATCH',
      `molarBridge 只桥接质量(M1)↔物质的量(N1)，实为 ${q.dim}`
    );
  }

  private bridgeBaseUnit(baseUnit: string, from: 'kg' | 'mol', to: 'kg' | 'mol'): string {
    const normalized = normalizeUnitCode(baseUnit);
    if (normalized === from) return to;
    if (normalized.startsWith(`${from}/`)) return `${to}${normalized.slice(from.length)}`;
    return to;
  }

  /**
   * 理想气体标准体积在两个**已批准参比状态**之间换算。
   * 实际工况体积不能调用本函数：实际温压不在运行 payload 中自报，缺权威事实时由 I2 阻断。
   */
  convertStandardGasVolume(
    value: number,
    fromTemperatureC: number,
    fromPressureKpa: number,
    toTemperatureC: number,
    toPressureKpa: number,
  ): number {
    for (const [label, input] of [
      ['体积', value], ['来源参比温度', fromTemperatureC], ['来源参比压力', fromPressureKpa],
      ['目标参比温度', toTemperatureC], ['目标参比压力', toPressureKpa],
    ] as Array<[string, number]>) {
      if (!Number.isFinite(input)) throw new DimensionError('NON_FINITE_VALUE', `${label}必须为有限数`);
    }
    const fromK = fromTemperatureC + 273.15;
    const toK = toTemperatureC + 273.15;
    if (fromK <= 0 || toK <= 0 || fromPressureKpa <= 0 || toPressureKpa <= 0) {
      throw new DimensionError('CROSS_DIMENSION_CONVERSION', '标准气体体积换算要求正绝对温度与正绝对压力');
    }
    const converted = value * (fromPressureKpa / toPressureKpa) * (toK / fromK);
    if (!Number.isFinite(converted)) throw new DimensionError('NON_FINITE_VALUE', '标准气体体积换算结果非有限');
    return converted;
  }
}

export const industrialQuantityService = new IndustrialQuantityService();

/** 导出温度两个常量，便于调用点无需再 import 纯函数模块。 */
export { DIM_TEMPERATURE, DIM_TEMPERATURE_DELTA };
