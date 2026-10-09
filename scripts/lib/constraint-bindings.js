'use strict';
/**
 * V6.8 H18：工艺包里「禁调」类约束规则的结构化绑定。
 *
 * 此前这些规则只有文字描述与一对 ±幅度，编译器与第二道规则只能标「不可编译」。这里按规则文字原意写出结构化形态：
 * 「禁止在无安全确认流程下单次调整 X 超过 ±N」＝ 禁调形态（字段 X、允许单次调整量 N、双向）。
 * 每条绑定的字段必须在本包字段字典里、允许调整量必须等于规则自带的幅度上限——对不上就抛错，不凭空写。
 *
 * 没有绑定的：工段负荷（equipment_load，上限 110% 的「设计负荷占比」）与区域能耗（energy_constraint）规则。
 * 它们要么没有对应的「负荷占比」字段、要么上下界本就为空，硬凑字段集合等于编造语义——保持纯文本，
 * 仍如实标不可编译、计未判定；待现场把负荷类量登记进字段字典后，在「规则与约束」页给它们选字段即可（编辑器已支持）。
 */
const forbidden = (field, maxChange, direction = 'both') => ({
  binding_form: 'forbidden',
  binding: { form: 'forbidden', fields: [field], max_change: maxChange, direction },
});

const CONSTRAINT_BINDINGS = {
  'fcc.cgpack': { 'FCC-RULE-FORBIDDEN-ROT-STEP': forbidden('fcc_riser_outlet_temp', 10) },
  'ethylene-cracking.cgpack': { 'EC-RULE-FORBIDDEN-COT-STEP': forbidden('ec_col_outlet_temp', 15) },
  'catalytic-reforming.cgpack': { 'CRF-RULE-FORBIDDEN-INLET-STEP': forbidden('crf_reactor_inlet_temp', 8) },
  // 规则文字是「单次提高……超过 +5℃」，只限上调。
  'hydrocracking.cgpack': { 'HC-RULE-FORBIDDEN-TEMP-STEP': forbidden('hc_reactor_temp', 5, 'increase') },
  'ammonia-synthesis.cgpack': { 'NH3-RULE-FORBIDDEN-TEMP-STEP': forbidden('nh3_synth_temp', 10) },
  'methanol-to-olefins.cgpack': { 'MTO-RULE-FORBIDDEN-TEMP-STEP': forbidden('mto_reactor_temp', 10) },
  'coal-gasification.cgpack': { 'CG-RULE-FORBIDDEN-O2-STEP': forbidden('cg_o2_coal_ratio', 0.05) },
  'needle-coke-demo.cgpack': { 'RULE-FORBIDDEN-CALC-TEMP-STEP': forbidden('calcination_temp', 20) },
  'air-separation.cgpack': { 'ASU-RULE-FORBIDDEN-LOWER-COL-STEP': forbidden('asu_lower_col_pressure', 0.05) },
  'fermentation.cgpack': { 'FERM-RULE-FORBIDDEN-TEMP-STEP': forbidden('ferm_temp', 2) },
  'polyolefin-grade.cgpack': { 'POLY-RULE-FORBIDDEN-H2-STEP': forbidden('poly_h2_c2_ratio', 0.005) },
  'silicone-monomer.cgpack': { 'SI-RULE-FORBIDDEN-TEMP-STEP': forbidden('si_reactor_temp', 5) },
  'styrene-butadiene.cgpack': { 'SBX-RULE-FORBIDDEN-TEMP-STEP': forbidden('sbx_eb_dehydro_temp', 10) },
  'sulfur-recovery.cgpack': { 'SRU-RULE-FORBIDDEN-RATIO-STEP': forbidden('sru_h2s_so2_ratio', 0.2) },
};

/** 把绑定写进包的 constraint_rules。返回写入条数；对不上（规则缺失 / 字段不在字典 / 幅度不一致）直接抛错。 */
function applyConstraintBindings(file, payload) {
  const table = CONSTRAINT_BINDINGS[file];
  if (!table) return 0;
  const fields = new Set((payload.field_dictionary || []).map(f => f.field_code));
  let changed = 0;
  for (const [ruleCode, spec] of Object.entries(table)) {
    const rule = (payload.constraint_rules || []).find(r => r.rule_code === ruleCode);
    if (!rule) throw new Error(`${file} 缺少规则 ${ruleCode}`);
    for (const code of spec.binding.fields) {
      if (!fields.has(code)) throw new Error(`${file}:${ruleCode} 绑定的字段 ${code} 不在本包字段字典里`);
    }
    if (Math.abs(rule.upper_bound) !== spec.binding.max_change) {
      throw new Error(`${file}:${ruleCode} 允许调整量 ${spec.binding.max_change} 与规则自带幅度 ${rule.upper_bound} 不一致`);
    }
    rule.binding_form = spec.binding_form;
    rule.binding = JSON.parse(JSON.stringify(spec.binding));
    changed++;
  }
  return changed;
}

module.exports = { CONSTRAINT_BINDINGS, applyConstraintBindings };
