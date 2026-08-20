/**
 * V6.4 D3：内置针状焦工艺的**字段语义身份**种子。
 *
 * V6.2 G2（迁移 v70）建齐了语义身份层的结构，但没有任何一处写过这些列：实机 30 行
 * `field_dictionary` 的 `quantity_kind` 全是 `UNKNOWN`、`mapping_status` 全是 `DRAFT`、
 * `canonical_unit` 与 `medium` 全为 NULL。R40 又追加了六条演示经济数量字段，当前运行态为
 * 36 行；它们也必须在同一语义入口登记。**结构齐备而数据全空，是一层死层**——任何依赖它
 * 做同量对齐、单位归一、跨级映射建议的功能今天都拿不到任何输入。
 *
 * ── 填写纪律（v70 的原话就是"不猜"）──
 *
 * 只按字段的**真实物理含义**填。填不准的一律保留 `UNKNOWN`，绝不为了凑覆盖率写猜测值：
 * 猜错的后果不是"少一点信息"，而是**不该合并的量被合并**（同量类会被当成可互换的量去对齐、
 * 换算、参与衡算），那比空着危险得多。
 *
 * 本文件明确保留 `UNKNOWN` 的 4 个字段及理由：
 *   · `prod_light_hc_distillation`（馏程**范围**）：它是一个温度区间而不是一个温度点，
 *     标成 TEMPERATURE 会让它和塔顶温度落进同一量类，从而被当作可比可换算的量；
 *   · `prod_needle_coke_crystallite_size`（晶粒尺寸 Lc，nm）：量类枚举里没有"长度"；
 *   · `prod_needle_coke_cte`（热膨胀系数，10⁻⁶/℃）：枚举里没有对应量类；
 *   · `rm_fuel_gas_heat_value`（低位发热值，MJ/Nm³）：这是"单位体积的能量"，
 *     `ENERGY` 表示的是能量本身，两者量纲不同，套上去就是错的。
 *
 * 这四个要么等量类枚举扩展，要么等派生量语义落地，不在本轮硬凑。
 *
 * 幂等：只写仍处于"未标注"状态的行（`quantity_kind IS NULL OR = 'UNKNOWN'`），
 * 绝不覆盖用户或行业包已经标注过的语义——语义是人做的判断，种子无权改写它。
 */
import Database from 'better-sqlite3';
import { industrialSemanticService } from '../services/industrial-semantic-service';

/** 与 v070 CHECK 约束同源的枚举（写枚举外的值会被 CHECK 拒绝，迁移期也会 loud 失败）。 */
export type QuantityKind =
  | 'TEMPERATURE' | 'PRESSURE' | 'MASS_FLOW' | 'MOLAR_FLOW' | 'VOLUME_FLOW' | 'MASS' | 'VOLUME'
  | 'LEVEL' | 'COMPOSITION' | 'DENSITY' | 'VISCOSITY' | 'ENERGY' | 'POWER' | 'DURATION'
  | 'RATIO' | 'COUNT' | 'CURRENCY' | 'DIMENSIONLESS' | 'UNKNOWN';

export interface FieldSemanticSeed {
  field_code: string;
  quantity_kind: QuantityKind;
  canonical_unit: string | null;
  value_semantics: 'INSTANT' | 'RATE' | 'TOTAL' | 'LAB_RESULT' | 'STATE' | 'SETPOINT';
  instrument_role: 'PV' | 'SP' | 'OP' | 'MODE' | 'NONE';
  decision_role: 'MV' | 'CV' | 'QV' | 'DV' | 'STATE' | 'DERIVED' | 'UNKNOWN';
  medium: string | null;
  phase: 'GAS' | 'LIQUID' | 'SOLID' | 'MULTIPHASE' | 'UNKNOWN';
  /** 只有确实声明 STANDARD 时才给参比温压——v70 不变式 3：声明标准态却缺参比温压会被拦。 */
  basis_actual_or_standard?: 'ACTUAL' | 'STANDARD' | null;
  basis_ref_temperature_c?: number | null;
  basis_ref_pressure_kpa?: number | null;
  basis_mass_or_molar?: 'MASS' | 'MOLAR' | null;
}

const STD_20C = { basis_actual_or_standard: 'STANDARD' as const, basis_ref_temperature_c: 20, basis_ref_pressure_kpa: 101.325 };
const STD_NORMAL = { basis_actual_or_standard: 'STANDARD' as const, basis_ref_temperature_c: 0, basis_ref_pressure_kpa: 101.325 };

export const NEEDLE_COKE_FIELD_SEMANTICS: FieldSemanticSeed[] = [
  // ── 温度 ────────────────────────────────────────────────────────────────
  { field_code: 'c101_top_temp', quantity_kind: 'TEMPERATURE', canonical_unit: '℃', value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'CV', medium: '焦化油气', phase: 'GAS' },
  { field_code: 'h101_outlet_temp', quantity_kind: 'TEMPERATURE', canonical_unit: '℃', value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'MV', medium: '焦化进料', phase: 'MULTIPHASE' },
  { field_code: 'h102_outlet_temp', quantity_kind: 'TEMPERATURE', canonical_unit: '℃', value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'MV', medium: '焦化进料', phase: 'MULTIPHASE' },
  { field_code: 'calcination_temp', quantity_kind: 'TEMPERATURE', canonical_unit: '℃', value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'MV', medium: '生针状焦', phase: 'SOLID' },
  { field_code: 't101_settling_temp', quantity_kind: 'TEMPERATURE', canonical_unit: '℃', value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'MV', medium: 'FCC 油浆', phase: 'LIQUID' },
  { field_code: 'v101_interstage_temp', quantity_kind: 'TEMPERATURE', canonical_unit: '℃', value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'CV', medium: '焦化富气', phase: 'GAS' },

  // ── 压力 ────────────────────────────────────────────────────────────────
  { field_code: 'dc101_top_pressure', quantity_kind: 'PRESSURE', canonical_unit: 'MPa', value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'MV', medium: '焦化油气', phase: 'GAS' },
  { field_code: 'dc102_top_pressure', quantity_kind: 'PRESSURE', canonical_unit: 'MPa', value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'MV', medium: '焦化油气', phase: 'GAS' },
  { field_code: 'dc103_top_pressure', quantity_kind: 'PRESSURE', canonical_unit: 'MPa', value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'MV', medium: '焦化油气', phase: 'GAS' },
  { field_code: 'v101_discharge_press', quantity_kind: 'PRESSURE', canonical_unit: 'MPa', value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'CV', medium: '焦化富气', phase: 'GAS' },

  // ── 密度（标注"20℃"的显式声明标准态 + 参比温压；未声明参比的一律不写 STANDARD）──
  { field_code: 'density_20', quantity_kind: 'DENSITY', canonical_unit: 'g/cm³', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'DV', medium: '调合原料', phase: 'LIQUID', ...STD_20C },
  { field_code: 'rm_fcc_slurry_density_20', quantity_kind: 'DENSITY', canonical_unit: 'g/cm³', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'DV', medium: 'FCC 油浆', phase: 'LIQUID', ...STD_20C },
  { field_code: 'prod_circ_oil_density_20', quantity_kind: 'DENSITY', canonical_unit: 'g/cm³', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'QV', medium: '焦化循环油', phase: 'LIQUID', ...STD_20C },
  { field_code: 'prod_light_hc_density_20', quantity_kind: 'DENSITY', canonical_unit: 'g/cm³', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'QV', medium: '焦化轻烃', phase: 'LIQUID', ...STD_20C },
  { field_code: 'prod_needle_coke_true_density', quantity_kind: 'DENSITY', canonical_unit: 'g/cm³', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'QV', medium: '煅烧针状焦', phase: 'SOLID' },
  { field_code: 'true_density', quantity_kind: 'DENSITY', canonical_unit: 'g/cm³', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'QV', medium: '针状焦', phase: 'SOLID' },

  // ── 组成/含量（化验值）─────────────────────────────────────────────────
  // basis_dry_or_wet 一律留空：干基/湿基是化验方法的属性，源数据里没有声明，猜它会直接改变数值口径。
  { field_code: 'rm_fcc_slurry_sulfur', quantity_kind: 'COMPOSITION', canonical_unit: '%', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'DV', medium: 'FCC 油浆', phase: 'LIQUID', basis_mass_or_molar: 'MASS' },
  { field_code: 'rm_fcc_slurry_ash', quantity_kind: 'COMPOSITION', canonical_unit: '%', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'DV', medium: 'FCC 油浆', phase: 'LIQUID', basis_mass_or_molar: 'MASS' },
  { field_code: 'rm_fcc_slurry_ccr', quantity_kind: 'COMPOSITION', canonical_unit: '%', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'DV', medium: 'FCC 油浆', phase: 'LIQUID', basis_mass_or_molar: 'MASS' },
  { field_code: 'prod_circ_oil_ccr', quantity_kind: 'COMPOSITION', canonical_unit: '%', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'QV', medium: '焦化循环油', phase: 'LIQUID', basis_mass_or_molar: 'MASS' },
  { field_code: 'prod_green_coke_moisture', quantity_kind: 'COMPOSITION', canonical_unit: '%', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'QV', medium: '生针状焦', phase: 'SOLID', basis_mass_or_molar: 'MASS' },
  { field_code: 'prod_green_coke_volatile', quantity_kind: 'COMPOSITION', canonical_unit: '%', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'QV', medium: '生针状焦', phase: 'SOLID', basis_mass_or_molar: 'MASS' },
  { field_code: 'prod_needle_coke_sulfur', quantity_kind: 'COMPOSITION', canonical_unit: '%', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'QV', medium: '煅烧针状焦', phase: 'SOLID', basis_mass_or_molar: 'MASS' },
  // Nm³ 明确指常态体积，故显式声明标准态与参比温压（0℃、101.325 kPa）。
  { field_code: 'rm_fuel_gas_h2s', quantity_kind: 'COMPOSITION', canonical_unit: 'mg/Nm³', value_semantics: 'LAB_RESULT', instrument_role: 'NONE', decision_role: 'DV', medium: '燃料气', phase: 'GAS', ...STD_NORMAL },

  // ── 液位 / 比值 ─────────────────────────────────────────────────────────
  { field_code: 't101_interface_level', quantity_kind: 'LEVEL', canonical_unit: '%', value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'CV', medium: '油渣界面', phase: 'LIQUID' },
  { field_code: 'recycle_ratio', quantity_kind: 'RATIO', canonical_unit: null, value_semantics: 'INSTANT', instrument_role: 'PV', decision_role: 'MV', medium: '焦化循环油', phase: 'LIQUID' },

  // ── R40 经济演示数量 ────────────────────────────────────────────────────
  { field_code: 'rm_fcc_slurry_feed_qty', quantity_kind: 'MASS', canonical_unit: 't', value_semantics: 'TOTAL', instrument_role: 'NONE', decision_role: 'DV', medium: 'FCC 油浆', phase: 'LIQUID', basis_mass_or_molar: 'MASS' },
  { field_code: 'rm_fuel_gas_consumption_qty', quantity_kind: 'VOLUME', canonical_unit: 'Nm3', value_semantics: 'TOTAL', instrument_role: 'NONE', decision_role: 'DV', medium: '燃料气', phase: 'GAS', ...STD_NORMAL },
  { field_code: 'util_grid_electricity_qty', quantity_kind: 'ENERGY', canonical_unit: 'kWh', value_semantics: 'TOTAL', instrument_role: 'NONE', decision_role: 'DV', medium: '外购电', phase: 'UNKNOWN' },
  { field_code: 'util_steam_consumption_qty', quantity_kind: 'MASS', canonical_unit: 't', value_semantics: 'TOTAL', instrument_role: 'NONE', decision_role: 'DV', medium: '外购蒸汽', phase: 'GAS', basis_mass_or_molar: 'MASS' },
  { field_code: 'prod_needle_coke_output_qty', quantity_kind: 'MASS', canonical_unit: 't', value_semantics: 'TOTAL', instrument_role: 'NONE', decision_role: 'QV', medium: '针状焦', phase: 'SOLID', basis_mass_or_molar: 'MASS' },
  { field_code: 'prod_light_hc_output_qty', quantity_kind: 'MASS', canonical_unit: 't', value_semantics: 'TOTAL', instrument_role: 'NONE', decision_role: 'QV', medium: '轻烃', phase: 'LIQUID', basis_mass_or_molar: 'MASS' },
];

/** 保留 UNKNOWN 的字段及理由——写在代码里，避免下次有人"顺手补齐"。 */
export const NEEDLE_COKE_SEMANTICS_DEFERRED: Array<{ field_code: string; reason: string }> = [
  { field_code: 'prod_light_hc_distillation', reason: '馏程是温度区间不是温度点，标成 TEMPERATURE 会被当作可与塔顶温度互换的量' },
  { field_code: 'prod_needle_coke_crystallite_size', reason: '量类枚举里没有「长度」' },
  { field_code: 'prod_needle_coke_cte', reason: '量类枚举里没有「热膨胀系数」这类派生量' },
  { field_code: 'rm_fuel_gas_heat_value', reason: 'MJ/Nm³ 是单位体积能量，与 ENERGY（能量本身）量纲不同' },
];

/**
 * 幂等回填内置针状焦工艺的字段语义身份。
 *
 * 只动仍未标注的行；`mapping_status` 从 `DRAFT` 推进到 `APPROVED`，并给出映射置信度。
 * 失败不阻断启动（与其余种子一致），但也不静默改写已有语义。
 */
export function seedNeedleCokeFieldSemantics(database: Database.Database): { filled: number; skipped: number } {
  const result = { filled: 0, skipped: 0 };
  try {
    const cols = new Set((database.prepare("SELECT name FROM pragma_table_info('field_dictionary')")
      .all() as Array<{ name: string }>).map(c => c.name));
    for (const needed of ['quantity_kind', 'canonical_unit', 'value_semantics', 'mapping_status']) {
      if (!cols.has(needed)) return result;   // 语义层未就位（老库尚未迁到 v70），本种子无意义
    }

    const update = database.prepare(`
      UPDATE field_dictionary SET
        quantity_kind = @quantity_kind,
        canonical_unit = @canonical_unit,
        value_semantics = @value_semantics,
        instrument_role = @instrument_role,
        decision_role = @decision_role,
        medium = @medium,
        phase = @phase,
        basis_actual_or_standard = @basis_actual_or_standard,
        basis_ref_temperature_c = @basis_ref_temperature_c,
        basis_ref_pressure_kpa = @basis_ref_pressure_kpa,
        basis_mass_or_molar = @basis_mass_or_molar,
        mapping_status = 'APPROVED',
        mapping_confidence = 1.0
      WHERE field_code = @field_code
        AND (quantity_kind IS NULL OR quantity_kind = 'UNKNOWN')`);

    const tx = database.transaction(() => {
      for (const seed of NEEDLE_COKE_FIELD_SEMANTICS) {
        const changes = update.run({
          field_code: seed.field_code,
          quantity_kind: seed.quantity_kind,
          canonical_unit: seed.canonical_unit,
          value_semantics: seed.value_semantics,
          instrument_role: seed.instrument_role,
          decision_role: seed.decision_role,
          medium: seed.medium,
          phase: seed.phase,
          basis_actual_or_standard: seed.basis_actual_or_standard ?? null,
          basis_ref_temperature_c: seed.basis_ref_temperature_c ?? null,
          basis_ref_pressure_kpa: seed.basis_ref_pressure_kpa ?? null,
          basis_mass_or_molar: seed.basis_mass_or_molar ?? null,
        }).changes;
        if (changes > 0) {
          result.filled += changes;
          // V6.4 O64 收口时补：语义台账（`semantic_revision` + `field_semantic_revisions`）是
          // "谁在何时把这个字段标成什么"的唯一记录。种子直接 UPDATE 却不登记修订，等于让这
          // 这些判断在台账里查无此事（`TC62-SEM-019` 据此判红）。走服务的唯一入口登记，
          // 与人工修订共用同一份规范化 JSON 与哈希，不另起一套算法。
          industrialSemanticService.recordSeedRevision(
            database, seed.field_code, '系统内置种子',
            '内置针状焦工艺字段语义身份种子（D3）：按字段真实物理含义标注，填不准的保留 UNKNOWN',
          );
        } else result.skipped += 1;
      }
    });
    tx();
  } catch {
    /* 语义种子失败不阻断启动；下次启动幂等重试 */
  }
  return result;
}
