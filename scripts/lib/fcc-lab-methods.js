'use strict';
/**
 * V6.8 S3-1（R21 / R28-Q1）：FCC 化验类字段的标准方法与重复性 r 预置值。
 *
 * 来源：《S3 实现方案》§3 S3-1 与《单机傻瓜化改造方案》§6 S3-1 表（Opus 按常用标准方法给出）。
 * **全部是参考值，未经化验室确认**：装机后须由工艺 / 化验负责人对照标准文本与本厂实验室确认，
 * 在「字典管理」里改成本厂值；数据引擎只在 r 有值时才对该目标做工程精度门，没有值的目标不能上岗（fail-closed）。
 * 只给有明确数值的项填 r；随含量变化、按公式计算或待化验室给定的项只写方法与说明，r 留空。
 */
const REFERENCE = '参考值，未经化验室确认';

const FCC_LAB_METHODS = {
  fcc_prod_gasoline_ron: { test_method: 'GB/T 5487（研究法辛烷值）', repeatability_r: 0.2, note: `${REFERENCE}；GB/T 5487 重复性` },
  fcc_prod_gasoline_sulfur: { test_method: 'SH/T 0689（紫外荧光法）', repeatability_r: null, note: '重复性随含量变化：按 SH/T 0689 重复性公式取本厂常见含量水平，待化验室给定' },
  fcc_prod_lco_density: { test_method: 'GB/T 1884（密度计法）', repeatability_r: 0.0005, note: `${REFERENCE}；透明样 0.0005 g/cm³，不透明样 0.0006 g/cm³` },
  fcc_prod_slurry_density: { test_method: 'GB/T 1884（密度计法）', repeatability_r: 0.0006, note: `${REFERENCE}；不透明样` },
  fcc_rm_vgo_density: { test_method: 'GB/T 1884（密度计法，20℃）', repeatability_r: 0.0005, note: REFERENCE },
  fcc_prod_lco_cetane: { test_method: 'GB/T 11139（计算法十六烷指数）', repeatability_r: null, note: '由密度与馏程误差传递，待化验室给定' },
  fcc_prod_lpg_c3c4: { test_method: 'SH/T 0230（气相色谱法）', repeatability_r: null, note: '待化验室给定' },
  fcc_prod_slurry_ash: { test_method: 'GB/T 508（灰分）', repeatability_r: null, note: '重复性随含量分段，待化验室给定' },
  fcc_rm_vgo_ccr: { test_method: 'GB/T 17144（微量残炭法）', repeatability_r: null, note: '按标准重复性公式取本厂常见水平，待化验室给定' },
  fcc_rm_vgo_sulfur: { test_method: 'GB/T 17040（能量色散 X 射线荧光）', repeatability_r: null, note: '按标准重复性公式取本厂常见水平，待化验室给定' },
  fcc_rm_vgo_metal: { test_method: 'ICP 法（标准号待化验室确认）', repeatability_r: null, note: '待化验室给定' },
};

/** 把方法与重复性写进包的 field_dictionary（只改登记的字段；未登记字段不加键）。返回改动的字段数。 */
function applyFccLabMethods(payload) {
  let changed = 0;
  for (const f of payload.field_dictionary || []) {
    const m = FCC_LAB_METHODS[f.field_code];
    if (!m) continue;
    f.test_method = m.test_method;
    f.repeatability_r = m.repeatability_r;
    f.repeatability_note = m.note;
    changed++;
  }
  return changed;
}

module.exports = { FCC_LAB_METHODS, applyFccLabMethods, REFERENCE };
