'use strict';

/**
 * V6.7 J16 · 稳态判定关键字段（`is_steady_key`）的统一选取规则。
 *
 * ── 为什么需要它 ─────────────────────────────────────────────────────────
 * 首客验收实测：导完数据走到导入流水线第 5 步「稳态与对齐」，被一句
 * 「尚未指定任何稳态判定关键字段」挡住——**19 个随包工艺包一个都没预设**。
 * 提示本身写得很好（给了三级路径和字段名），但客户每装一次都要自己去勾一遍，
 * 而"哪几个参数稳了才算稳态"恰恰是工艺包最该替他回答的问题。
 *
 * ⚠ 这个问题**早在 V6.5 就被记录过**（见 `seed-data.ts` 的 `initializeSteadyPairingDemo`
 * 注释：「针状焦行业包对所有字段 is_steady_key 都为 0 → 识别稳态窗直接报错」），
 * 但当时的处理是**绕过**——种子直接插一个已确认稳态窗，不走识别步骤。
 * 而那段种子只在 DEMO/DEVELOPMENT 模式植入，**生产模式下会被
 * `PRODUCTION_DEMO_SEED_BLOCKED` 跳过**：真实客户永远享受不到那个绕过，
 * 只会撞上原始问题。本模块是根治——在包里预设，所有模式、所有包都有效。
 *
 * ── 选取规则（三重收敛，逐条有依据、可自动推导）─────────────────────────
 *   ① **登记了工业限值** —— 工艺上被认为需要盯住的关键参数；
 *   ② `field_category === 'process'` —— 操作条件，而不是原料/产品的质量指标
 *      （结果指标稳定是"稳态的表现"，不该拿来当"稳态的判据"）；
 *   ③ `sensitivity_level === 'high'` —— 包作者自己标注的核心变量。
 *
 * 实测 19/19 个包都能选出 3–7 个，且逐个在工艺上说得通
 * （FCC → 反应温度 / ROT / 再生器密相温度，正是反应-再生系统的主控三件套）。
 *
 * ── 方向上的取舍 ─────────────────────────────────────────────────────────
 * **偏保守是对的**：选多了只会让稳态窗更少，用户会去调容差或取消勾选；
 * 选漏了却会把非稳态误判成稳态，而那会一路污染到训练样本。
 */

/** 判定单个字段是否应作为稳态判定关键字段。 */
function isSteadyStateKey(field, limitedFieldCodes) {
  if (!field || !field.field_code) return false;
  return limitedFieldCodes.has(field.field_code)
    && field.field_category === 'process'
    && field.sensitivity_level === 'high';
}

/**
 * 按规则就地设置 payload.field_dictionary 的 `is_steady_key`。
 *
 * @param {object} payload 工艺包 payload（含 field_dictionary 与 industrial_limits）
 * @param {string} label   出错信息里用于指名的包标识
 * @returns {string[]} 被选中的 field_code 列表
 */
function applySteadyStateKeys(payload, label) {
  const limited = new Set((payload.industrial_limits || []).map(l => l.param_code));
  const dict = payload.field_dictionary || [];
  const picked = [];
  for (const field of dict) {
    const isKey = isSteadyStateKey(field, limited);
    field.is_steady_key = isKey ? 1 : 0;
    if (isKey) picked.push(field.field_code);
  }
  // 一个都选不出说明规则或包内容出了问题，必须当场炸——
  // 交付一个"走到第 5 步必然卡住"的包，比生成失败更糟。
  if (dict.length && picked.length === 0) {
    throw new Error(
      `[${label}] 未能选出任何稳态判定关键字段——请检查该包的工业限值与字段敏感度标注`);
  }
  return picked;
}

module.exports = { isSteadyStateKey, applySteadyStateKeys };
