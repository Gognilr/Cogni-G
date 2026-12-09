'use strict';

/**
 * V7.0 W3-3 · 随包行业包「出厂加固」统一规则（Q-205 / R50 / R55）。
 *
 * ── 为什么放在 scripts/lib ────────────────────────────────────────────────
 * 19 个 `.cgpack` 由两个生成器产出（build-industry-packs.js 产 18 个、build-needle-coke-demo-pack.js 产针状焦演示包），
 * 之前这些加固是「生成之后再手工改包」的后处理——任何一次重新生成都会把修复冲掉。
 * 现在两个生成器在序列化前都调用 `hardenPackPayload`，**同一份规则、同一条路径**；
 * `scripts/apply-pack-hardening.js` 只是把同一函数对现有 `.cgpack` 原地再跑一遍（幂等），用于验证「重新生成 = 现包」。
 *
 * ── 规则（都可从包自身数据推出，不杜撰工艺数值）──────────────────────────
 *  1. 每个字段都必须有外发分级：缺的按字段类别补（工艺参数 A、质量/原料 B）；
 *  2. C 类（核心机密）字段在测点绑定里一律 is_external_send=0；
 *  3. 17 个包的预置表达式原先是跨量纲比较（空速 > 冷凝温度 …）→ 换成同量纲同单位的一对字段；
 *  4. 无上下限、没有任何绑定的「空壳」energy_constraint 规则整条移除（没有能耗定额数据，不能杜撰上下限）；
 *  5. 字段安全区间两端相等/倒置（如类别码字段 0~0）没有物理意义 → 清成「无安全区间」；
 *  6. 带单位且缺 standard_field_type 的字段，仅当其单位在平台单位表里有对应量纲族时才补类型（否则补了反而会让量纲入口抛「未登记单位」）；
 *  7. 产品/中间体化验指标缺化验方法重复性 r 的，按「安全区间宽度的 0.5%」给**参考值**并写明「未经化验室确认」
 *     ——引擎精度门据此把该目标标成「待化验室确认」，而不是空着让目标永远上不了岗；
 *  8. R50 语义列：量类 / 规范单位 / 值语义 / 仪表角色 / 决策角色齐备，映射状态默认已确认；
 *  9. R55 仪表类别默认精度：流量 ±1%、称重 ±0.5%。
 */

// 17 个包的同量纲表达式：[较大量字段, 较小量字段]（同 standard_field_type 与同单位，已逐个核对）
const EXPR_PAIRS = {
  'air-separation': ['asu_mac_discharge_press', 'asu_upper_col_pressure'],
  'alkylation': ['alk_deiso_top_temp', 'alk_reactor_temp'],
  'ammonia-synthesis': ['nh3_synth_temp', 'nh3_condenser_temp'],
  'aromatics-extraction': ['arx_stripper_bottom_temp', 'arx_extract_temp'],
  'catalytic-reforming': ['crf_reactor_inlet_temp', 'crf_stab_top_temp'],
  'chlor-alkali': ['ca_evap_naoh', 'ca_catholyte_naoh'],
  'coal-gasification': ['cg_gasifier_temp', 'cg_shift_outlet_temp'],
  'fcc': ['fcc_regen_dense_temp', 'fcc_riser_outlet_temp'],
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

// 平台单位表里「单位 → 量纲族」确有登记的单位（unit_conversions + units，2026-11 实测）。
// 只有这些单位补 standard_field_type 之后，industrialQuantityService.fromField 才不会抛 UNKNOWN_UNIT / 无可证明量纲。
const STD_TYPE_BY_UNIT = {
  'nm³/h': 'volume_flow', 'nm3/h': 'volume_flow', 'm³/h': 'volume_flow', 'm3/h': 'volume_flow',
  'kwh': 'energy', 'mj': 'energy', 'gj': 'energy',
  't': 'mass', 'kg': 'mass',
  'kw': 'power', 'mw': 'power',
  'm³': 'volume', 'm3': 'volume',
  't/h': 'flow_rate', 'kg/h': 'flow_rate',
  '℃': 'temperature', 'mm': 'length',
};

const REPEATABILITY_FRACTION = 0.005;
const REPEATABILITY_NOTE = '行业包参考值（取安全区间宽度的 0.5%），未经化验室确认，请以化验室实测重复性替换';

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
  // 无单位字段是无量纲量：覆盖先前按标准类型推断的量类，保证「单位已声明」
  if (!String(f.unit || '').trim()) f.quantity_kind = 'DIMENSIONLESS';
  set('quantity_kind', kind);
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
  set('mapping_confidence', 1);
}

function standardTypeForField(f) {
  const unit = String(f.unit || '').trim().toLowerCase();
  if (!unit) return null;
  if (STD_TYPE_BY_UNIT[unit]) return STD_TYPE_BY_UNIT[unit];
  if (unit === '%') return ['raw_material', 'product', 'intermediate'].includes(f.field_category) ? 'concentration' : 'ratio';
  return null;
}

/**
 * 对一份包 payload 原地加固（幂等）。返回本次改动的说明数组（供生成器 / 应用脚本打印）。
 * @param {string} name        包文件名去扩展名（如 'fcc'），用于取 17 个包的同量纲表达式对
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

  // 3. 跨量纲表达式 → 同量纲一对
  if (EXPR_PAIRS[name]) {
    const [a, b] = EXPR_PAIRS[name];
    const fa = byCode.get(a), fb = byCode.get(b);
    if (!fa || !fb) throw new Error(name + ' 字段缺失 ' + a + '/' + b);
    if (fa.unit !== fb.unit || fa.standard_field_type !== fb.standard_field_type) throw new Error(name + ' 两侧量纲不一致');
    const proc = processCode || ((p.expression_rules || [])[0] || {}).process_code || fa.process_code;
    p.expression_rules = [{
      name: '演示·' + fa.field_name + '应高于' + fb.field_name,
      process_code: proc, severity: 'soft', enabled: 0,
      expr_json: { t: 'bin', op: '>', l: { t: 'field', code: a }, r: { t: 'field', code: b } },
    }];
    notes.push('表达式→' + a + ' > ' + b);
  }

  // 4. 空壳 energy_constraint 规则整条移除
  if (Array.isArray(p.constraint_rules)) {
    const before = p.constraint_rules.length;
    p.constraint_rules = p.constraint_rules.filter(r => !(r.rule_type === 'energy_constraint' && r.lower_bound == null && r.upper_bound == null));
    if (before !== p.constraint_rules.length) notes.push('移除空壳能耗规则 ' + (before - p.constraint_rules.length));
  }

  // 5. 无意义的安全区间（两端相等或倒置）清空
  let badRange = 0;
  for (const d of dict) {
    if (typeof d.safe_range_min === 'number' && typeof d.safe_range_max === 'number' && !(d.safe_range_min < d.safe_range_max)) {
      d.safe_range_min = null; d.safe_range_max = null; badRange++;
    }
  }
  if (badRange) notes.push('清无意义安全区间 ' + badRange);

  // 6. standard_field_type 补齐（仅限平台单位表有量纲族的单位）
  let typed = 0;
  for (const d of dict) {
    if (d.standard_field_type) continue;
    const t = standardTypeForField(d);
    if (t) { d.standard_field_type = t; typed++; }
  }
  if (typed) notes.push('补量纲类型 ' + typed);

  // 7. 化验指标重复性 r 参考值（产量类累计字段不是化验结果，不补）
  let rep = 0;
  for (const d of dict) {
    if (!['product', 'intermediate'].includes(d.field_category)) continue;
    if (d.repeatability_r != null || /_amount$/.test(d.field_code)) continue;
    if (typeof d.safe_range_min !== 'number' || typeof d.safe_range_max !== 'number') continue;
    const span = d.safe_range_max - d.safe_range_min;
    if (!(span > 0)) continue;
    const r = Number((span * REPEATABILITY_FRACTION).toPrecision(3));
    if (!(r > 0)) continue;
    d.repeatability_r = r;
    d.repeatability_note = REPEATABILITY_NOTE;
    rep++;
  }
  if (rep) notes.push('补重复性参考值 ' + rep);

  // 8. R50 语义列
  for (const d of dict) enrichField(d);

  // 9. R55 仪表类别默认精度
  p.instrument_precision_defaults = [
    { instrument_class: 'FLOW', relative_precision: 0.01, note: '流量计类默认相对精度 ±1%' },
    { instrument_class: 'WEIGHING', relative_precision: 0.005, note: '称重/计量类默认相对精度 ±0.5%' },
  ];
  return notes;
}

module.exports = { hardenPackPayload, EXPR_PAIRS, STD_TYPE_BY_UNIT, REPEATABILITY_NOTE, REPEATABILITY_FRACTION };
