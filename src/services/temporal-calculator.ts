/**
 * temporal-calculator.ts
 * Phase 8-T3（V3.0）：四维时空微积分中间件
 *
 * 职责：
 *   1. 由 T-2/T-1/T₀ 三时刻值计算一阶导数（速率）和二阶导数（加速度）
 *   2. 生成自然语言趋势描述（供 GraphRAG YAML Prompt 的 Spatio-Temporal Dynamics 段使用）
 *   3. 校验趋势标签（operator_trend_tag）的有效枚举值
 *
 * 设计原则：
 *   - 纯函数，无副作用，不访问数据库
 *   - 宽容输入：任意时刻值缺失时退化为单点描述
 *   - 输出结构供 GraphRAG 直接序列化为 YAML
 */

// ─── 类型定义 ─────────────────────────────────────────────────────────────────

export type TrendTag =
  | 'RAPID_UP'    // 快速上升（|速率| 大，加速度正）
  | 'SLOW_UP'     // 缓慢上升
  | 'STABLE'      // 稳定（速率接近零）
  | 'SLOW_DOWN'   // 缓慢下降
  | 'RAPID_DOWN'; // 快速下降

export type DivergenceStatus =
  | 'DIVERGING'   // 加速发散（同向加速）
  | 'CONVERGING'  // 收敛（减速）
  | 'OSCILLATING' // 可能振荡（方向反转）
  | 'STABLE';     // 平稳

export interface TemporalDerivatives {
  /** 一阶导数：速率 Δv/Δt（单位/小时），正数=上升，负数=下降 */
  rate_per_hour: number | null;
  /** 二阶导数：加速度 Δ²v/Δt²（单位/小时²） */
  acceleration: number | null;
  /** 发散状态 */
  divergence: DivergenceStatus;
  /** 自然语言趋势描述（供 LLM Prompt 直接使用） */
  natural_language: string;
  /** 是否存在有效的三点时序数据 */
  has_temporal_data: boolean;
}

/** 单个节点指标的时空状态（包含归一化偏离度 + 微积分输出） */
export interface NodeMetricTemporalState {
  field_code: string;
  current_value: number | null;
  /** 归一化偏离度：(current_value - mid) / (max - min)，范围约 [-1, 1] */
  normalized_deviation: number | null;
  derivatives: TemporalDerivatives;
  /** 操作员趋势标签（来自数据库，人工录入） */
  operator_trend_tag: TrendTag | null;
}

// ─── 核心计算函数 ─────────────────────────────────────────────────────────────

/**
 * 计算三点时序的一阶和二阶导数。
 *
 * 时刻定义：
 *   t0 = 当前（current_value / T₀）
 *   t1 = T₀ - intervalMins 分钟前（value_t_minus_1 / T-1）
 *   t2 = T₀ - 2×intervalMins 分钟前（value_t_minus_2 / T-2）
 *
 * 导数公式（有限差分）：
 *   rate      = (v0 - v1) / Δt        （中心差分退化为前向差分，时间轴正向=未来）
 *   accel     = (v0 - 2v1 + v2) / Δt² （二阶中心差分）
 *
 * @param v0            T₀ 当前值（若为 null，退化为无数据模式）
 * @param v1            T-1 值（可选）
 * @param v2            T-2 值（可选）
 * @param intervalMins  采样间隔（分钟，默认 120）
 * @param fieldUnit     物理单位，用于拼接自然语言（如 '°C'、'MPa'）
 */
export function computeTemporalDerivatives(
  v0: number | null | undefined,
  v1: number | null | undefined,
  v2: number | null | undefined,
  intervalMins: number = 120,
  fieldUnit: string = '',
): TemporalDerivatives {
  // 无当前值 → 完全无数据
  if (v0 == null) {
    return {
      rate_per_hour: null,
      acceleration: null,
      divergence: 'STABLE',
      natural_language: '（无当前值，时序特征不可用）',
      has_temporal_data: false,
    };
  }

  const dt_hours = (intervalMins > 0 ? intervalMins : 120) / 60; // Δt（小时）；0 或负值时兜底 120 min，防除零

  let rate: number | null = null;
  let accel: number | null = null;
  let divergence: DivergenceStatus = 'STABLE';

  // 计算一阶导数（需要 T-1）
  if (v1 != null) {
    rate = (v0 - v1) / dt_hours;
  }

  // 计算二阶导数（需要 T-2 和 T-1）
  if (v1 != null && v2 != null) {
    accel = (v0 - 2 * v1 + v2) / (dt_hours * dt_hours);
  }

  // 判断发散状态
  if (rate != null && accel != null) {
    const sameSign = (rate >= 0 && accel >= 0) || (rate < 0 && accel < 0);
    const oppSign  = (rate > 0 && accel < 0) || (rate < 0 && accel > 0);
    const accelSmall = Math.abs(accel) < 0.01;
    if (accelSmall || Math.abs(rate) < 0.001) {
      divergence = 'STABLE';
    } else if (sameSign) {
      divergence = 'DIVERGING';
    } else if (oppSign) {
      // rate 和 accel 符号相反 → 减速（趋向收敛）
      divergence = 'CONVERGING';
    }
  } else if (rate != null && accel == null) {
    // 只有一阶导数
    divergence = Math.abs(rate) < 0.001 ? 'STABLE' : 'STABLE'; // 单点无法判断二阶
  }

  const natural_language = _buildNaturalLanguage(v0, rate, accel, divergence, fieldUnit);

  return {
    rate_per_hour: rate != null ? parseFloat(rate.toFixed(4)) : null,
    acceleration: accel != null ? parseFloat(accel.toFixed(4)) : null,
    divergence,
    natural_language,
    has_temporal_data: v1 != null,
  };
}

/**
 * 将归一化偏离度范围转换为 LLM 友好的归一化值。
 * 公式：deviation = (current - midpoint) / (max - min)
 * 若 min/max 缺失则返回 null（不传给 LLM）。
 */
export function computeNormalizedDeviation(
  currentValue: number,
  minValue: number | null,
  maxValue: number | null,
): number | null {
  if (minValue == null || maxValue == null) return null;
  const range = maxValue - minValue;
  if (range <= 0) return null;
  const mid = (minValue + maxValue) / 2;
  return parseFloat(((currentValue - mid) / range).toFixed(4));
}

/**
 * 验证操作员趋势标签是否合法。
 */
export function isValidTrendTag(tag: string): tag is TrendTag {
  return ['RAPID_UP', 'SLOW_UP', 'STABLE', 'SLOW_DOWN', 'RAPID_DOWN'].includes(tag);
}

/**
 * 将 TrendTag 转换为中文描述。
 */
export function trendTagToLabel(tag: TrendTag | null): string {
  const map: Record<TrendTag, string> = {
    RAPID_UP:   '快速上升',
    SLOW_UP:    '缓慢上升',
    STABLE:     '稳定',
    SLOW_DOWN:  '缓慢下降',
    RAPID_DOWN: '快速下降',
  };
  return tag ? (map[tag] ?? tag) : '未标注';
}

// ─── 私有辅助 ─────────────────────────────────────────────────────────────────

function _buildNaturalLanguage(
  v0: number,
  rate: number | null,
  accel: number | null,
  divergence: DivergenceStatus,
  unit: string,
): string {
  const u = unit ? ` ${unit}` : '';

  if (rate == null) {
    return `当前值 ${v0.toFixed(2)}${u}，无历史时序，趋势未知`;
  }

  const rateStr = rate >= 0
    ? `+${rate.toFixed(3)}${u}/h`
    : `${rate.toFixed(3)}${u}/h`;

  const accelPart = accel != null
    ? `，加速度 ${accel >= 0 ? '+' : ''}${accel.toFixed(3)}${u}/h²`
    : '';

  let divStr = '';
  switch (divergence) {
    case 'DIVERGING':   divStr = '，呈【加速发散】状态'; break;
    case 'CONVERGING':  divStr = '，正在【趋于收敛】'; break;
    case 'OSCILLATING': divStr = '，存在【振荡】迹象'; break;
    case 'STABLE':      divStr = '，处于【平稳】状态'; break;
  }

  return `当前速率 ${rateStr}${accelPart}${divStr}`;
}
