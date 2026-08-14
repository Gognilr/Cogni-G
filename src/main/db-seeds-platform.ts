/**
 * 平台级基准数据 seed（2026-07-01 自 database.ts 抽出）。
 *
 * 本模块聚合「装置无关的恒真基准数据」种子：物质燃爆/毒性安全属性、单位换算因子、
 * 录入单位主表、物质分子量、量纲注册表。每个函数**完全自包含**（只吃 database 参数、
 * 无跨模块闭包依赖），故整簇独立成文件——缩减 database.ts 体积、便于 AI 单文件编辑，
 * 并为后续行业包/经济·放大扩展提供 seed 落点范式。
 *
 * 兼容性：database.ts 顶部 import 后 re-export 这些函数，`import { seedX } from './database'`
 * 与其内部调用点（createAllTables 中）保持原样，行为完全等价（纯搬运，函数体逐字未改）。
 */
import Database from 'better-sqlite3';

function hasColumn(database: Database.Database, table: string, column: string): boolean {
  try {
    const cols = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some(c => c.name === column);
  } catch {
    return false;
  }
}

/**
 * 平台级安全网 · 阶段一：内置常见工业物质燃爆/毒性安全属性（substance_safety_props）。
 *
 * 装置无关的恒真物性（爆炸下/上限 LEL/UEL、闪点、自燃点、毒性 TLV/IDLH），与 23 个 Antoine
 * 式同构，作为「燃爆裕度元规则」(GLOBAL-FLAMMABILITY-MARGIN) 的安全数据底座。aliases_json 用于
 * 把 cp_graph_edges.medium 的中文/俗名 free-text（如"高压氢气"）归一到标准 fluid（'Hydrogen'）。
 *
 * 数值取自标准安全手册（NIOSH/NFPA 等，专家后续复核）；纯恒真平台数据，无须防复活护栏，
 * 按 (lower(fluid), pack_id='builtin') 去重无条件幂等补齐。LEL/UEL 单位=空气中体积%，
 * 闪点/自燃点单位=℃，TLV-TWA/IDLH 单位=ppm。惰性/无燃爆数据的项相应字段留 NULL。
 */
export function seedSubstanceSafetyProps(database: Database.Database): void {
  try {
    // [fluid, aliases, LEL%, UEL%, flash℃, autoign℃, TLV ppm, IDLH ppm, hazard_class]
    type SRow = [string, string[], number | null, number | null, number | null, number | null, number | null, number | null, string];
    const rows: SRow[] = [
      ['Hydrogen',  ['氢气', '高压氢气', '氢', 'H2'],            4.0,  75.0, null, 500,  null,   null,   'flammable_gas'],
      ['Methane',   ['甲烷', '天然气', 'CH4'],                   5.0,  15.0, -188, 537,  null,   null,   'flammable_gas'],
      ['Ethylene',  ['乙烯', '乙烯气', 'C2H4'],                  2.7,  36.0, -136, 490,  200,    null,   'flammable_gas'],
      ['Propane',   ['丙烷', 'C3H8'],                            2.1,  9.5,  -104, 450,  1000,   2100,   'flammable_gas'],
      ['n-Butane',  ['正丁烷', '丁烷', 'C4H10'],                 1.8,  8.4,  -60,  287,  1000,   1600,   'flammable_gas'],
      ['IsoButane', ['异丁烷', '异丁烷气', 'i-C4H10'],           1.8,  8.4,  -83,  460,  1000,   1600,   'flammable_gas'],
      ['Ethane',    ['乙烷', 'C2H6'],                            3.0,  12.5, -135, 472,  null,   null,   'flammable_gas'],
      ['Propylene', ['丙烯', 'C3H6'],                            2.0,  11.1, -108, 455,  500,    null,   'flammable_gas'],
      ['Benzene',   ['苯', '苯蒸汽'],                            1.2,  7.8,  -11,  498,  0.5,    500,    'both'],
      ['Toluene',   ['甲苯', '甲苯蒸汽'],                        1.1,  7.1,  4,    480,  20,     500,    'both'],
      ['o-Xylene',  ['二甲苯', '邻二甲苯', '混二甲苯'],          0.9,  6.7,  17,   463,  100,    900,    'both'],
      ['Methanol',  ['甲醇', '甲醇蒸汽'],                        6.0,  36.0, 11,   464,  200,    6000,   'both'],
      ['Ethanol',   ['乙醇', '酒精', '乙醇蒸汽'],                3.3,  19.0, 13,   363,  1000,   3300,   'flammable_gas'],
      ['Acetone',   ['丙酮'],                                    2.5,  12.8, -20,  465,  250,    2500,   'flammable_gas'],
      ['CarbonMonoxide', ['一氧化碳', 'CO'],                     12.5, 74.0, null, 609,  25,     1200,   'both'],
      ['HydrogenSulfide', ['硫化氢', 'H2S', '酸性气'],           4.0,  44.0, null, 260,  1,      100,    'both'],
      ['Ammonia',   ['氨', '氨气', '液氨', 'NH3'],               15.0, 28.0, null, 651,  25,     300,    'both'],
      ['Chlorine',  ['氯气', '氯', 'Cl2'],                       null, null, null, null, 0.5,    10,     'toxic'],
      ['SulfurDioxide', ['二氧化硫', 'SO2'],                     null, null, null, null, 2,      100,    'toxic'],
      ['HydrogenCyanide', ['氰化氢', 'HCN'],                     5.6,  40.0, -18,  538,  4.7,    50,     'both'],
    ];
    const exists = database.prepare(
      `SELECT 1 FROM substance_safety_props WHERE lower(fluid)=lower(?) AND pack_id='builtin' LIMIT 1`
    );
    const ins = database.prepare(
      `INSERT INTO substance_safety_props
        (fluid, aliases_json, lel_vol_pct, uel_vol_pct, flash_point_c, autoignition_c, tlv_ppm, idlh_ppm, hazard_class, pack_id, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'builtin', 1)`
    );
    const tx = database.transaction((list: SRow[]) => {
      for (const r of list) {
        if (exists.get(r[0])) continue;
        ins.run(r[0], JSON.stringify(r[1]), r[2], r[3], r[4], r[5], r[6], r[7], r[8]);
      }
    });
    tx(rows);
  } catch { /* 种子失败不阻断启动 */ }
}

/**
 * 平台级安全网 · 阶段三：内置单位换算因子（unit_conversions，pack_id='builtin'）。
 *
 * 归一约定：每行存「from_unit → 该 dimension 的 base 单位」的线性式 base = value*factor + offset。
 * unit_convert 取 from/to 两行，先把 from 折到 base，再从 base 反折到 to，**跨 dimension 报错**。
 * 温度族用 offset（base=℃：K→℃ offset=-273.15；°F→℃ factor=5/9 offset=-160/9），其余族 offset=0。
 * 纯恒真换算常数，无须护栏，按 (from_unit, dimension, pack_id) 幂等。base 单位自身 factor=1 offset=0。
 */
export function seedUnitConversions(database: Database.Database): void {
  try {
    // [from_unit, factor, offset, dimension]（to_unit = 各 dimension 的 base）
    type URow = [string, number, number, string];
    const rows: URow[] = [
      // 压力 base=pa
      ['pa', 1, 0, 'pressure'], ['kpa', 1e3, 0, 'pressure'], ['mpa', 1e6, 0, 'pressure'],
      ['bar', 1e5, 0, 'pressure'], ['psi', 6894.757, 0, 'pressure'], ['atm', 101325, 0, 'pressure'],
      // 流量 base=kg/h
      ['kg/h', 1, 0, 'flow'], ['t/h', 1000, 0, 'flow'], ['kg/s', 3600, 0, 'flow'], ['g/s', 3.6, 0, 'flow'],
      // 质量 base=kg
      ['kg', 1, 0, 'mass'], ['t', 1000, 0, 'mass'], ['g', 0.001, 0, 'mass'],
      // 长度 base=m
      ['m', 1, 0, 'length'], ['cm', 0.01, 0, 'length'], ['mm', 0.001, 0, 'length'], ['km', 1000, 0, 'length'],
      // 体积 base=l
      ['l', 1, 0, 'volume'], ['m3', 1000, 0, 'volume'], ['ml', 0.001, 0, 'volume'],
      // 温度 base=c（含偏移）
      ['c', 1, 0, 'temperature'], ['k', 1, -273.15, 'temperature'], ['f', 5 / 9, -160 / 9, 'temperature'],
    ];
    const baseOf: Record<string, string> = {
      pressure: 'pa', flow: 'kg/h', mass: 'kg', length: 'm', volume: 'l', temperature: 'c',
    };
    const exists = database.prepare(
      `SELECT 1 FROM unit_conversions WHERE from_unit=? AND dimension=? AND pack_id='builtin' LIMIT 1`
    );
    const ins = database.prepare(
      `INSERT INTO unit_conversions (from_unit, to_unit, factor, offset, dimension, pack_id)
       VALUES (?, ?, ?, ?, ?, 'builtin')`
    );
    const tx = database.transaction((list: URow[]) => {
      for (const r of list) {
        if (exists.get(r[0], r[3])) continue;
        ins.run(r[0], baseOf[r[3]], r[1], r[2], r[3]);
      }
    });
    tx(rows);
  } catch { /* 种子失败不阻断启动 */ }
}

/** 单位归一（与 llm-tool-registry.ts:normUnit 同口径）：小写 / ℃→c / ℉→f / 去 ° / ²→2 / ³→3。 */
function normUnitCode(u: string): string {
  return u.trim().toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '').replace(/²/g, '2').replace(/³/g, '3');
}

/**
 * 方案B：内置录入单位主表（units，pack_id='builtin'）—— 录入下拉的单一事实来源。
 *
 * 来源 = 前端 UNIT_OPTIONS 的 15 组 ~70 单位（含 %/ppm/pH 等无换算关系单位）。
 * 一致性契约（正向，强制）：每个 unit_conversions.from_unit 必在 units 有 convertible=1 且
 * dimension 一致的行（不允许孤儿换算行）。反向不强制：units 可含 convertible=0/dimension=NULL
 * 的纯录入单位（无换算行）。本函数先按显示符种子（convertible=0），再据 unit_conversions 回填
 * convertible/dimension，最后补齐换算表里有、录入组没有的单位（psi/g/s/km）以满足正向契约。
 * 按 (unit_code, pack_id) 幂等。
 */
export function seedUnits(database: Database.Database): void {
  try {
    // [group_label(中文), display_label[]]，与前端 UNIT_OPTIONS 对齐
    const groups: Array<[string, string[]]> = [
      ['温度', ['℃', 'K', '°F']],
      ['压力', ['MPa', 'kPa', 'Pa', 'bar', 'atm', 'mmHg']],
      ['流量', ['t/h', 'kg/h', 'kg/s', 'm³/h', 'L/min', 'Nm³/h']],
      ['质量/比例', ['%', 'ppm', 'ppb', 'wt%', 'mol%']],
      ['质量/重量', ['kg', 't', 'g', 'mg']],
      ['密度', ['kg/m³', 'g/cm³', 'g/mL']],
      ['长度/尺寸', ['m', 'cm', 'mm', 'μm', 'nm']],
      ['时间', ['h', 'min', 's', 'd']],
      ['黏度', ['mPa·s', 'cP']],
      ['能量', ['kJ', 'kJ/kg', 'kJ/mol', 'kcal', 'kcal/mol', 'MJ', 'GJ']],
      ['功率', ['kW', 'MW', 'kW·h', 'MWh']],
      ['电/信号', ['A', 'V', 'mA', 'mV']],
      ['体积', ['m³', 'L', 'mL', 'cm³']],
      ['面积', ['m²', 'cm²', 'mm²']],
      ['其他', ['pH', 'S/m', 'rpm', 'Hz', 'mol/L']],
    ];
    // 换算表里有、上面录入组里没有的单位（补齐以满足正向契约）：display + group
    const reconcile: Array<[string, string]> = [['psi', '压力'], ['g/s', '流量'], ['km', '长度/尺寸']];

    const extraReconcile: Array<[string, string]> = [
      ['mm/m', '璐ㄩ噺/姣斾緥'], ['10⁻⁶/℃', '璐ㄩ噺/姣斾緥'],
    ];
    const existsU = database.prepare(`SELECT 1 FROM units WHERE unit_code=? AND pack_id='builtin' LIMIT 1`);
    const insU = database.prepare(
      `INSERT INTO units (unit_code, display_label, group_label, dimension, convertible, sort_order, pack_id)
       VALUES (?, ?, ?, ?, ?, ?, 'builtin')`
    );
    // 可换算单位的 dimension 来自 unit_conversions（单一事实源）
    const dimOf = (code: string): string | null => {
      try {
        const r = database.prepare(
          `SELECT dimension FROM unit_conversions WHERE from_unit=? AND pack_id='builtin' LIMIT 1`
        ).get(code) as { dimension: string } | undefined;
        return r ? r.dimension : null;
      } catch { return null; }
    };

    const tx = database.transaction(() => {
      let order = 0;
      const put = (display: string, group: string) => {
        const code = normUnitCode(display);
        if (existsU.get(code)) return;
        const dim = dimOf(code);
        insU.run(code, display, group, dim, dim ? 1 : 0, order++);
      };
      for (const [group, units] of groups) for (const u of units) put(u, group);
      for (const [display, group] of reconcile) put(display, group);
      for (const [display, group] of extraReconcile) put(display, group);
    });
    tx();
  } catch { /* 种子失败不阻断启动 */ }
}

/**
 * 平台级安全网 · 阶段三：内置物质分子量（substance_molar_mass，pack_id='builtin'）。
 * fluid 与 substance_safety_props / property_correlations 对齐。摩尔↔质量换算基础数据。
 * 纯恒真物性，按 (fluid, pack_id) 幂等。
 */
export function seedSubstanceMolarMass(database: Database.Database): void {
  try {
    const rows: Array<[string, number]> = [
      ['Water', 18.015], ['Hydrogen', 2.016], ['Methane', 16.043], ['Ethane', 30.07],
      ['Ethylene', 28.054], ['Propane', 44.097], ['Propylene', 42.081], ['n-Butane', 58.122],
      ['IsoButane', 58.122], ['Benzene', 78.114], ['Toluene', 92.141], ['o-Xylene', 106.167],
      ['Methanol', 32.042], ['Ethanol', 46.069], ['Acetone', 58.080], ['CarbonMonoxide', 28.010],
      ['HydrogenSulfide', 34.081], ['Ammonia', 17.031], ['Chlorine', 70.906], ['SulfurDioxide', 64.066],
      ['HydrogenCyanide', 27.026], ['Nitrogen', 28.014], ['Oxygen', 31.998], ['CarbonDioxide', 44.009],
    ];
    const exists = database.prepare(
      `SELECT 1 FROM substance_molar_mass WHERE lower(fluid)=lower(?) AND pack_id='builtin' LIMIT 1`
    );
    const ins = database.prepare(
      `INSERT INTO substance_molar_mass (fluid, molar_mass_g_mol, pack_id) VALUES (?, ?, 'builtin')`
    );
    const tx = database.transaction((list: typeof rows) => {
      for (const r of list) { if (exists.get(r[0])) continue; ins.run(r[0], r[1]); }
    });
    tx(rows);
  } catch { /* 种子失败不阻断启动 */ }
}

/**
 * 平台级安全网 · 量纲注册表种子（field_type_dimensions，pack_id='builtin'）。
 *
 * standard_field_type → M(质量)/L(长度)/T(时间)/Θ(温度) 维度指数。**定义性数据**（非经验常数），
 * 支撑 Buckingham π 无量纲化的量纲齐性判断与同量纲字段分组。纯无量纲量（百分比/比率/收率/pH）
 * dimensionless=1、各指数 0。按 (standard_field_type, pack_id) 幂等。
 */
export function seedFieldTypeDimensions(database: Database.Database): void {
  try {
    // [type, m, l, t, theta, dimensionless]
    type DRow = [string, number, number, number, number, number];
    const rows: DRow[] = [
      ['temperature',        0,  0,  0, 1, 0],
      ['temperature_delta',  0,  0,  0, 1, 0],
      ['pressure',           1, -1, -2, 0, 0],   // M L⁻¹ T⁻²
      ['flow_rate',          1,  0, -1, 0, 0],   // 质量流量 M T⁻¹
      ['flow',               1,  0, -1, 0, 0],
      ['level',              0,  1,  0, 0, 0],   // 液位（高度）L
      ['length',             0,  1,  0, 0, 0],
      ['density',            1, -3,  0, 0, 0],   // M L⁻³
      ['viscosity',          1, -1, -1, 0, 0],   // 动力粘度 M L⁻¹ T⁻¹
      ['reaction_time',      0,  0,  1, 0, 0],   // T
      ['catalyst_amount',    1,  0,  0, 0, 0],   // 质量 M
      // E2（2026-07-25）：`unit_conversions.dimension` 的族名恒等于此表的 standard_field_type
      // （pressure/flow/length/volume/temperature 早已齐备），唯独质量族名 'mass' 缺登记，
      // 导致 kg/t 这类最常见计价单位解析不出量纲、经济量纲门无法证明 `t × 元/t → CUR1`。
      ['mass',               1,  0,  0, 0, 0],   // 质量族 M（unit_conversions.dimension='mass'）
      ['solvent_volume',     0,  3,  0, 0, 0],   // 体积 L³
      ['energy_consumption', 1,  2, -2, 0, 0],   // 能量 M L² T⁻²
      // U1b（2026-07-11）：补齐 scaleup 规模基准键经 inferStandardTypeFromBasisKey 推断的
      // 标准量纲（volume_m3→volume / geom_ratio→ratio / area→area / residence_time→time），
      // 否则 π 相似校核对 UI 四个标准键恒判"未登记量纲"→ 结论恒为数据不足。
      ['volume',             0,  3,  0, 0, 0],   // 体积 L³
      ['area',               0,  2,  0, 0, 0],   // 面积 L²
      ['time',               0,  0,  1, 0, 0],   // 时间 T
      ['ratio',              0,  0,  0, 0, 1],   // 几何比/无量纲比率
      // 纯无量纲量（百分比/比率/计数）
      ['concentration',      0,  0,  0, 0, 1],
      ['purity',             0,  0,  0, 0, 1],
      ['yield_rate',         0,  0,  0, 0, 1],
      ['conversion_rate',    0,  0,  0, 0, 1],
      ['selectivity',        0,  0,  0, 0, 1],
      ['oxygen_content',     0,  0,  0, 0, 1],
      ['moisture_content',   0,  0,  0, 0, 1],
      ['humidity',           0,  0,  0, 0, 1],
      ['ph_value',           0,  0,  0, 0, 1],
    ];
    const exists = database.prepare(
      `SELECT 1 FROM field_type_dimensions WHERE standard_field_type=? AND pack_id='builtin' LIMIT 1`
    );
    const ins = database.prepare(
      `INSERT INTO field_type_dimensions (standard_field_type, m_exp, l_exp, t_exp, theta_exp, dimensionless, pack_id)
       VALUES (?, ?, ?, ?, ?, ?, 'builtin')`
    );
    const tx = database.transaction((list: DRow[]) => {
      for (const r of list) { if (exists.get(r[0])) continue; ins.run(r[0], r[1], r[2], r[3], r[4], r[5]); }
    });
    tx(rows);
  } catch { /* 种子失败不阻断启动 */ }
}

/**
 * 平台级缺省碳排因子（econ_carbon_factors，pack_id='builtin'）。
 *
 * 这些行只提供开箱即用的公开参考口径，正式核算仍应由用户按地区、电力交易与企业边界维护。
 * 按 energy_type 幂等补缺，不覆盖用户编辑；source 统一标为「国标缺省」以便 UI 识别。
 */
export function seedBuiltinCarbonFactors(database: Database.Database): void {
  try {
    type CRow = [string, number, string, string];
    const rows: CRow[] = [
      // 生态环境部/国家统计局 2022 年全国电力平均二氧化碳排放因子：0.5366 kgCO2/kWh。
      ['electricity', 0.5366, 'kWh', '国标缺省'],
      ['grid_electricity', 0.5366, 'kWh', '国标缺省'],
      ['power', 0.5366, 'kWh', '国标缺省'],
      // 化石燃料按企业温室气体核算指南常用缺省参数折算为活动数据单位的参考因子。
      ['natural_gas', 2.184, 'Nm3', '国标缺省'],
      ['fuel_gas', 2.184, 'Nm3', '国标缺省'],
      ['coal', 1.9, 'kg', '国标缺省'],
      ['standard_coal', 2.7725, 'kgce', '国标缺省'],
      ['diesel', 3.0959, 'kg', '国标缺省'],
      ['fuel_oil', 3.1705, 'kg', '国标缺省'],
      // 外购热力/蒸汽差异较大，提供按热量与按吨蒸汽两种常见录入口径的保底参考。
      ['purchased_heat', 110, 'GJ', '国标缺省'],
      ['steam', 303.6, 't', '国标缺省'],
    ];
    const exists = database.prepare(`SELECT 1 FROM econ_carbon_factors WHERE energy_type=? LIMIT 1`);
    const withPackId = hasColumn(database, 'econ_carbon_factors', 'pack_id');
    const ins = withPackId
      ? database.prepare(
        `INSERT INTO econ_carbon_factors
          (energy_type, factor_kgco2_per_unit, unit, source, pack_id, updated_at)
         VALUES (?, ?, ?, ?, 'builtin', datetime('now'))`
      )
      : database.prepare(
        `INSERT INTO econ_carbon_factors
          (energy_type, factor_kgco2_per_unit, unit, source, updated_at)
         VALUES (?, ?, ?, ?, datetime('now'))`
      );
    const tx = database.transaction((list: CRow[]) => {
      for (const r of list) {
        if (exists.get(r[0])) continue;
        ins.run(r[0], r[1], r[2], r[3]);
      }
    });
    tx(rows);
  } catch { /* 种子失败不阻断启动 */ }
}

/**
 * 平台级通用周期类型保底枚举（cycle_type_defs，pack_id='builtin'）。
 *
 * 行业包可继续提供更贴合行业的周期类型；这里仅补通用开车/停车/再生/切换等，保证未导包前
 * 批处理与连续装置也有可选枚举。按 code 幂等补缺，不覆盖用户或行业包同名定义。
 */
export function seedBuiltinCycleTypeDefs(database: Database.Database): void {
  try {
    type TRow = [string, string, string | null, number];
    const rows: TRow[] = [
      ['startup', '开车周期', null, 10],
      ['shutdown', '停车周期', null, 20],
      ['production_campaign', '连续运行周期', null, 30],
      ['batch', '批次周期', null, 40],
      ['switch_over', '切换周期', null, 50],
      ['regeneration', '再生周期', null, 60],
      ['cleaning', '清洗周期', null, 70],
      ['maintenance', '维护周期', null, 80],
    ];
    const exists = database.prepare(`SELECT 1 FROM cycle_type_defs WHERE code=? LIMIT 1`);
    const ins = database.prepare(
      `INSERT INTO cycle_type_defs
        (code, label, applies_to_class, sort_order, is_builtin, is_active, pack_id)
       VALUES (?, ?, ?, ?, 1, 1, 'builtin')`
    );
    const tx = database.transaction((list: TRow[]) => {
      for (const r of list) {
        if (exists.get(r[0])) continue;
        ins.run(r[0], r[1], r[2], r[3]);
      }
    });
    tx(rows);
  } catch { /* 种子失败不阻断启动 */ }
}
