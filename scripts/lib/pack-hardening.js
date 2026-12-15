'use strict';

/**
 * V7.0 W3-3 · 随包行业包「出厂加固」统一规则（Q-205 / R50 / R55）。
 *
 * ── 为什么放在 scripts/lib ────────────────────────────────────────────────
 * 19 个 `.cgpack` 由两个生成器产出（build-industry-packs.js 产 18 个、build-needle-coke-demo-pack.js 产针状焦演示包），
 * 两个生成器在序列化前调用同一套加固。本模块只处理随应用发布的源码模板，
 * 不能用于现场导入，不把预置定义等同于真实位号、标定或化验方法已核实。
 *
 * ── 规则（都可从包自身数据推出，不杜撰工艺数值）──────────────────────────
 *  1. 每个字段都必须有外发分级：缺的按字段类别补（工艺参数 A、质量/原料 B）；
 *  2. C 类（核心机密）字段在测点绑定里一律 is_external_send=0；
 *  3. 18 个预制包的示例比较显式选同单位、同标准类型的一对字段，默认停用；
 *  4. 无上下限、无结构化绑定的能耗规则保留原文，但不能作为有效约束启用；
 *  5. 只补确定注册的量纲族，不以安全区间推算化验重复性，也不覆盖已审核字段和规则；
 *  6. R50 补随包的字段语义和模板映射；R55 缺省仪表精度不代替实测标定。
 */

// 18 个预制包的同量纲表达式：[较大量字段, 较小量字段]（同 standard_field_type 与同单位，已逐个核对）
const EXPR_PAIRS = {
  'air-separation': ['asu_mac_discharge_press', 'asu_upper_col_pressure'],
  'alkylation': ['alk_deiso_top_temp', 'alk_reactor_temp'],
  'ammonia-synthesis': ['nh3_synth_temp', 'nh3_condenser_temp'],
  'aromatics-extraction': ['arx_stripper_bottom_temp', 'arx_extract_temp'],
  'catalytic-reforming': ['crf_reactor_inlet_temp', 'crf_stab_top_temp'],
  'chlor-alkali': ['ca_evap_naoh', 'ca_catholyte_naoh'],
  'coal-gasification': ['cg_gasifier_temp', 'cg_shift_outlet_temp'],
  'fcc': ['fcc_regen_dense_temp', 'fcc_riser_outlet_temp'],
  'ethylene-cracking': ['ec_col_outlet_temp', 'ec_demethanizer_temp'],
  'fermentation': ['ferm_rm_glucose_conc', 'ferm_rm_nitrogen_source'],
  'hydrocracking': ['hc_reactor_pressure', 'hc_h2_partial_press'],
  'li-battery-precursor': ['lbp_calcination_temp', 'lbp_coprecip_temp'],
  'methanol-to-olefins': ['mto_regen_temp', 'mto_reactor_temp'],
  'polyolefin-grade': ['poly_rm_ethylene_purity', 'poly_rm_comonomer_purity'],
  'pta-oxidation': ['pta_hyd_temp', 'pta_oxi_temp'],
  'silicone-monomer': ['si_reactor_temp', 'si_distill_top_temp'],
  'styrene-butadiene': ['sbx_prod_sm_purity', 'sbx_sm_selectivity'],
  'sulfur-recovery': ['sru_furnace_temp', 'sru_converter1_temp'],
};

const TEMP_UNITS = new Set(['℃', '°c', 'c', 'k', '℉']);
const PRESS_UNITS = new Set(['mpa', 'kpa', 'kpa(a)', 'kpa(g)', 'bar', 'pa', 'barg', 'bara']);
const COMP_UNITS = new Set(['%', 'mol%', 'wt%', 'vol%', 'ppm', 'μg/g', 'mg/nm³', 'mg/nm3', 'g/l', 'mol/l', 'mg/l', 'mg/m³']);
const RATIO_UNITS = new Set(['h⁻¹', 'vvm', 'g/g', 'nm³/m³', 'nm3/m3', 'm³/m³', 'kg/kg']);

// 从 db-seeds-platform.ts 的内置换算行及其 field_type_dimensions 取确定交集。
// 特意排除 Nm³/Nm³/h：标况不是几何体积；带 % 和纯录入单位也不能凭字符猜物理口径。
const STD_TYPE_BY_UNIT = new Map([
  ['c', 'temperature'], ['k', 'temperature'], ['f', 'temperature'],
  ['mpa', 'pressure'], ['kpa', 'pressure'], ['pa', 'pressure'],
  ['bar', 'pressure'], ['atm', 'pressure'], ['psi', 'pressure'],
  ['t', 'mass'], ['kg', 'mass'], ['g', 'mass'],
  ['m', 'length'], ['cm', 'length'], ['mm', 'length'], ['km', 'length'],
  ['l', 'volume'], ['m3', 'volume'], ['ml', 'volume'],
  ['t/h', 'flow_rate'], ['kg/h', 'flow_rate'], ['kg/s', 'flow_rate'], ['g/s', 'flow_rate'],
]);

function standardTypeForUnit(unit) {
  const code = String(unit || '').trim().toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f')
    .replace(/°/g, '').replace(/³/g, '3');
  return STD_TYPE_BY_UNIT.get(code);
}

function quantityKind(f) {
  const u = String(f.unit || '').trim().toLowerCase();
  const t = f.standard_field_type;
  if (t === 'temperature' || TEMP_UNITS.has(u)) return 'TEMPERATURE';
  if (t === 'pressure' || PRESS_UNITS.has(u)) return 'PRESSURE';
  if (u === 'kg/h' || u === 't/h') return 'MASS_FLOW';
  if (u === 'kmol/h') return 'MOLAR_FLOW';
  if (['m³/h', 'm3/h', 'nm³/h', 'nm3/h'].includes(u)) return 'VOLUME_FLOW';
  if (u === 't' || u === 'kg') return 'MASS';
  if (['nm³', 'nm3', 'm³', 'm3'].includes(u)) return 'VOLUME';
  if (t === 'density' || u === 'g/cm³' || u === 'kg/m³') return 'DENSITY';
  if (t === 'concentration' || COMP_UNITS.has(u)) return 'COMPOSITION';
  if (['kwh', 'gj', 'mj'].includes(u)) return 'ENERGY';
  if (['kw', 'mw', 'w/m³'].includes(u)) return 'POWER';
  if (['h', 'min', 's'].includes(u)) return 'DURATION';
  if (RATIO_UNITS.has(u)) return 'RATIO';
  return 'DIMENSIONLESS';
}

function enrichField(f) {
  const set = (k, v) => { if (f[k] === undefined) f[k] = v; };
  const kind = quantityKind(f);
  set('quantity_kind', String(f.unit || '').trim() ? kind : 'DIMENSIONLESS');
  set('canonical_unit', f.unit ? f.unit : '1');
  const lab = ['raw_material', 'product', 'intermediate'].includes(f.field_category);
  let sem = 'INSTANT';
  if (/_amount$/.test(f.field_code)) sem = 'TOTAL';
  else if (lab) sem = 'LAB_RESULT';
  else if (kind === 'MASS_FLOW' || kind === 'VOLUME_FLOW' || kind === 'MOLAR_FLOW') sem = 'RATE';
  set('value_semantics', sem);
  set('instrument_role', 'PV');
  let role = 'STATE';
  if (f.field_category === 'raw_material') role = 'DV';
  else if (f.field_category === 'product' || f.field_category === 'intermediate') role = 'QV';
  else if (/_amount$/.test(f.field_code)) role = 'DV';
  set('decision_role', role);
  set('mapping_status', 'APPROVED');
  set('mapping_confidence', f.mapping_status === 'APPROVED' ? 1 : 0);
}

/**
 * 对一份包 payload 原地加固（幂等）。返回本次改动的说明数组（供生成器 / 应用脚本打印）。
 * @param {string} name        包文件名去扩展名（如 'fcc'），用于确定模板示例字段
 * @param {object} p           payload
 * @param {string} [processCode] 表达式规则的工艺码（缺省取包内已有规则或字段的 process_code）
 */
function hardenPackPayload(name, p, processCode) {
  const notes = [];
  const dict = p.field_dictionary || [];
  const byCode = new Map(dict.map(d => [d.field_code, d]));

  // 1. 漏分级补齐
  p.field_classification = p.field_classification || [];
  const have = new Set(p.field_classification.map(c => c.field_code));
  let added = 0;
  for (const d of dict) {
    if (have.has(d.field_code)) continue;
    const proc = d.field_category === 'process';
    p.field_classification.push({
      field_code: d.field_code, field_category: d.field_category,
      classification: proc ? 'A' : 'B',
      notes: proc ? '工艺操作参数——可逆脱敏' : '检验/质量指标——可脱敏外发',
    });
    added++;
  }
  if (added) notes.push('补分级 ' + added);

  // 2. C 类字段 is_external_send = 0
  const cls = new Map(p.field_classification.map(c => [c.field_code, c.classification]));
  let fixedC = 0;
  for (const m of (p.node_metrics || [])) {
    if (cls.get(m.field_code) === 'C' && m.is_external_send !== 0) { m.is_external_send = 0; fixedC++; }
  }
  if (fixedC) notes.push('C 类禁外发 ' + fixedC);

  // 3. 只补明确定义的模板示例；保留种子/源码已有内容及启停状态。
  if (Object.hasOwn(EXPR_PAIRS, name) && !(p.expression_rules || []).length) {
    const [a, b] = EXPR_PAIRS[name];
    const fa = byCode.get(a), fb = byCode.get(b);
    if (!fa || !fb) throw new Error(name + ' 字段缺失 ' + a + '/' + b);
    if (!fa.unit || fa.unit !== fb.unit || !fa.standard_field_type || fa.standard_field_type !== fb.standard_field_type) {
      throw new Error(name + ' 示例两侧未证明同型同单位');
    }
    const proc = processCode || ((p.expression_rules || [])[0] || {}).process_code || fa.process_code;
    p.expression_rules = [{
      name: '演示·' + fa.field_name + '应高于' + fb.field_name,
      process_code: proc, severity: 'soft', enabled: 0,
      expr_json: { t: 'bin', op: '>', l: { t: 'field', code: a }, r: { t: 'field', code: b } },
    }];
    notes.push('表达式→' + a + ' > ' + b);
  }

  // 4. 保留空壳规则给专家补定额，禁用而非删除；已有绑定/单边界的规则保留。
  let disabled = 0;
  for (const rule of p.constraint_rules || []) {
    if (rule.rule_type === 'energy_constraint' && rule.lower_bound == null && rule.upper_bound == null
        && !rule.binding && !rule.binding_json && !rule.binding_form && rule.enabled !== 0) {
      rule.enabled = 0;
      disabled++;
    }
  }
  if (disabled) notes.push('停用空壳能耗规则 ' + disabled);

  // 5. 仅补平台确定的类型。标定、安全区间、实验室重复性原样保留。
  let typed = 0;
  for (const d of dict) {
    // 权威种子明确 UNKNOWN（如馏程温度区间）时，不得仅凭单位把它当标量。
    const t = d.standard_field_type == null && d.quantity_kind !== 'UNKNOWN' ? standardTypeForUnit(d.unit) : undefined;
    if (t) { d.standard_field_type = t; typed++; }
  }
  if (typed) notes.push('补已登记单位的量纲类型 ' + typed);

  // 6. R50 语义列
  for (const d of dict) enrichField(d);

  // 7. R55 仪表类别默认精度。保留提供者显式配置。
  p.instrument_precision_defaults ??= [
    { instrument_class: 'FLOW', relative_precision: 0.01, note: '流量计类默认相对精度 ±1%' },
    { instrument_class: 'WEIGHING', relative_precision: 0.005, note: '称重/计量类默认相对精度 ±0.5%' },
  ];
  return notes;
}

// 生成器默认路径保持原样；校验时可明确指向隔离目录，错误参数不回退覆写仓库。
function generatedPackOutputDir(argv, defaultDir) {
  if (argv.length === 0) return defaultDir;
  if (argv.length === 2 && argv[0] === '--out-dir' && argv[1] && !argv[1].startsWith('--')) return argv[1];
  throw new Error('用法：生成器 [--out-dir <目录>]');
}

module.exports = { hardenPackPayload, generatedPackOutputDir };
