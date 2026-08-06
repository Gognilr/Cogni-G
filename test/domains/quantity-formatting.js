'use strict';

/**
 * V6.3 Q1：计量学格式化工具测试域（SQW2）。
 */
async function runQuantityFormatting({
  R, path, C, graphRepo,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  // ── QW2：formatQuantity 计量学格式化工具（规则 #17 / V6.0 §G1） ─────────────
  section('SQW2 formatQuantity 计量学格式化（precision_abs 定位数，非浮点结果位数）');
  {
    const qf = require(path.join(R, 'dist/services/quantity-format'));

    await t('SQW2-1 decimalsFromPrecisionAbs：常见精度换算', () => {
      assertEq(qf.decimalsFromPrecisionAbs(0.5), 1);   // 仪表精度 ±0.5℃ → 1 位小数
      assertEq(qf.decimalsFromPrecisionAbs(1), 0);      // ±1 → 整数
      assertEq(qf.decimalsFromPrecisionAbs(0.01), 2);   // ±0.01 → 2 位小数
      assertEq(qf.decimalsFromPrecisionAbs(0.05), 2);   // ±0.05 → 2 位小数
    });

    await t('SQW2-2 decimalsFromPrecisionAbs：缺失/非法值返回 null（未台账化）', () => {
      assertEq(qf.decimalsFromPrecisionAbs(null), null);
      assertEq(qf.decimalsFromPrecisionAbs(undefined), null);
      assertEq(qf.decimalsFromPrecisionAbs(0), null);
      assertEq(qf.decimalsFromPrecisionAbs(-0.5), null);
      assertEq(qf.decimalsFromPrecisionAbs(NaN), null);
    });

    await t('SQW2-3 formatQuantityValue：按 precision_abs 定位数，不由浮点结果位数决定', () => {
      assertEq(qf.formatQuantityValue(23.456789, 0.5), '23.5');
      assertEq(qf.formatQuantityValue(23.456789, 1), '23');
      assertEq(qf.formatQuantityValue(0.4273856, 0.01), '0.43');
    });

    await t('SQW2-4 formatQuantityValue：precision_abs 缺失退化 fallbackDecimals（默认 2）', () => {
      assertEq(qf.formatQuantityValue(23.456789, null), '23.46');
      assertEq(qf.formatQuantityValue(23.456789, null, { fallbackDecimals: 0 }), '23');
    });

    await t('SQW2-5 formatQuantityValue：缺失值走占位符，不抛错', () => {
      assertEq(qf.formatQuantityValue(null, 0.5), '--');
      assertEq(qf.formatQuantityValue(undefined, 0.5), '--');
      assertEq(qf.formatQuantityValue(NaN, 0.5), '--');
      assertEq(qf.formatQuantityValue(null, 0.5, { placeholder: 'N/A' }), 'N/A');
    });

    await t('SQW2-6 formatQuantityValue：协调/推算值带 ±不确定度', () => {
      assertEq(qf.formatQuantityValue(100.2, 0.1, { uncertainty: 0.34 }), '100.2 ± 0.3');
    });

    await t('SQW2-7 formatQuantity：按 field_code 同步查 field_dictionary.precision_abs', () => {
      graphRepo.upsertField({ field_code: 'SQW2_TEMP_PROBE', field_name: 'SQW2温度探针', unit: '℃', precision_abs: 0.5 });
      assertEq(qf.formatQuantity('SQW2_TEMP_PROBE', 88.849), '88.8');
      assertEq(qf.formatQuantity('SQW2_TEMP_PROBE', 88.849, { appendUnit: true }), '88.8 ℃');
    });

    await t('SQW2-8 formatQuantity：field_code 未在字典中登记 → 兜底位数，不抛错', () => {
      const out = qf.formatQuantity('SQW2_NONEXISTENT_XYZ', 12.3456);
      assertEq(out, '12.35');
    });
  }

}

module.exports = { run: runQuantityFormatting };
