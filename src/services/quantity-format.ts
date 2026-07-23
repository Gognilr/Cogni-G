/**
 * QW2·数字呈现计量学格式化工具（CLAUDE.md 永久规则 #17 / V6.0 §G1）。
 *
 * 核心裁定：数值上屏的有效位数由 `field_dictionary.precision_abs`（仪表精度/化验方法
 * 再现性）决定，不由浮点计算结果的位数决定。禁止新代码用裸 `toFixed(n)` 冒充精度——
 * 统一走本文件的 `formatQuantity(field_code, value)`。
 *
 * 算法：precision_abs 视为 GUM 意义下的半宽 a，取显示小数位数
 *   decimals = ceil(-log10(a))（下限 0）——即"精度到 0.5 → 显示 1 位小数"这类常识换算。
 * `precision_abs` 缺失（字段未台账化）时退化为 `fallbackDecimals`（默认 2），
 * 这是**兜底**显示位数，不代表真实计量精度，调用方需知悉（不阻断，见 list.md QW2）。
 *
 * 本文件是主进程/服务层（Node，可同步查库）与渲染层（Vanilla JS，见
 * src/renderer/format-quantity.js）共享同一套小数位算法的权威实现；渲染层因不能
 * import TS 模块，独立维护一份镜像实现，两者算法必须保持一致（改动请同步两处）。
 */
import { graphRepository } from '../repositories/graph-repository';

export interface QuantityFormatOptions {
  /** 显式覆写不确定度（协调值/推算值场景：GUM 传播 σ、误差传播半宽等）。 */
  uncertainty?: number | null;
  /** precision_abs 缺失时的兜底小数位数（默认 2；仅为兜底展示，不代表真实计量精度）。 */
  fallbackDecimals?: number;
  /** 数值缺失/非数字时的占位符（默认 '--'）。 */
  placeholder?: string;
  /** true 时在数值后附加 field_dictionary.unit（默认 false，多数调用点自行拼接单位标签）。 */
  appendUnit?: boolean;
}

/**
 * 由绝对精度（半宽 a）推算显示小数位数。
 * precision_abs 缺失/非正数/非有限数 → 返回 null（表示"未台账化，无法定位数"）。
 */
export function decimalsFromPrecisionAbs(precisionAbs: number | null | undefined): number | null {
  if (precisionAbs == null || !Number.isFinite(precisionAbs) || precisionAbs <= 0) return null;
  const raw = Math.ceil(-Math.log10(precisionAbs));
  return raw < 0 ? 0 : raw;
}

/**
 * 按已知 precision_abs 格式化数值（不查字典，纯函数）。
 * 供已持有 precision_abs 的调用点直接用（如批量渲染同字段的表格列，避免逐行查库）。
 */
export function formatQuantityValue(
  value: number | null | undefined,
  precisionAbs: number | null | undefined,
  opts: QuantityFormatOptions = {}
): string {
  if (value == null || !Number.isFinite(Number(value))) {
    return opts.placeholder ?? '--';
  }
  const num = Number(value);
  const decimals = decimalsFromPrecisionAbs(precisionAbs) ?? (opts.fallbackDecimals ?? 2);
  let text = num.toFixed(decimals);
  const unc = opts.uncertainty;
  if (unc != null && Number.isFinite(Number(unc))) {
    text += ' ± ' + Math.abs(Number(unc)).toFixed(decimals);
  }
  return text;
}

/**
 * 按 field_code 查 field_dictionary.precision_abs 后格式化数值（同步查库，
 * 主进程/服务层用；better-sqlite3 同步驱动，无需 await）。
 *
 * @param fieldCode 字段编码（field_dictionary.field_code）
 * @param value     待展示数值（协调值/推算值请用 opts.uncertainty 带上 ±不确定度）
 */
export function formatQuantity(
  fieldCode: string,
  value: number | null | undefined,
  opts: QuantityFormatOptions = {}
): string {
  const entry = graphRepository.getField(fieldCode);
  const precisionAbs = entry ? entry.precision_abs : null;
  let text = formatQuantityValue(value, precisionAbs, opts);
  if (opts.appendUnit && entry && entry.unit) {
    text += ' ' + entry.unit;
  }
  return text;
}
