/**
 * equipment-health.ts
 * P0-A3（核心能力提升方案）：设备健康/周期相位派生计算
 *
 * 职责：
 *   1. 由节点 health_baseline_at 计算设备运行时长（距上次烧焦/检修）
 *   2. 由周期 started_at 计算周期内相位（第几小时）
 *
 * 设计原则：
 *   - 纯函数，无副作用，不访问数据库（DB 读由调用方完成后传入）
 *   - 宽容输入：时间缺失/非法时返回 null，绝不抛错
 *   - 时间一律按 ISO 字符串解析为本地 Date（与 P0-B1 queryTemporal 的时区处理一致：
 *     用 JS Date 直接相减，不做 UTC 假设）
 */

/** 解析 ISO 时间字符串为毫秒时间戳；失败返回 null。 */
function _parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * 计算设备运行时长（天）。
 * @param healthBaselineAt 上次烧焦/检修完成时刻（节点 health_baseline_at）
 * @param atTime           参考时刻（默认现在），通常传任务数据采样时刻
 * @returns 运行天数（保留 2 位小数）；基准缺失或参考早于基准时返回 null
 */
export function getRunLengthDays(
  healthBaselineAt: string | null | undefined,
  atTime?: string | null,
): number | null {
  const base = _parseMs(healthBaselineAt);
  if (base == null) return null;
  const at = atTime ? _parseMs(atTime) : Date.now();
  if (at == null) return null;
  const days = (at - base) / (1000 * 60 * 60 * 24);
  if (days < 0) return null; // 参考时刻早于基准 → 数据异常，不臆测
  return parseFloat(days.toFixed(2));
}

/**
 * 计算周期内相位（小时）。
 * @param cycleStartedAt 周期开始时刻（operation_cycles.started_at）
 * @param atTime         参考时刻（默认现在）
 * @returns 周期内第几小时（保留 2 位小数）；开始时刻缺失或参考早于开始时返回 null
 */
export function getCyclePhaseHours(
  cycleStartedAt: string | null | undefined,
  atTime?: string | null,
): number | null {
  const start = _parseMs(cycleStartedAt);
  if (start == null) return null;
  const at = atTime ? _parseMs(atTime) : Date.now();
  if (at == null) return null;
  const hours = (at - start) / (1000 * 60 * 60);
  if (hours < 0) return null;
  return parseFloat(hours.toFixed(2));
}

/** 周期类型枚举（P0-A3；G0 行业包将通用化为可配置枚举表）。 */
export const CYCLE_TYPES = [
  'coking',       // 生焦
  'decoking',     // 除焦/烧焦
  'steam_strip',  // 汽提
  'cooldown',     // 冷却
  'maintenance',  // 检修
  'campaign',     // 运行周期（连续装置）
] as const;

export type CycleType = (typeof CYCLE_TYPES)[number];

/** 校验周期类型是否合法（IPC 写入白名单用）。 */
export function isValidCycleType(t: string): t is CycleType {
  return (CYCLE_TYPES as readonly string[]).includes(t);
}

/**
 * 周期类型 → 中文标签（供六层包自然语言）。
 * 注：此标签用于 LLM prompt 主体（按 i18n 约定保持中文），非 UI 文案。
 * UI 展示用的同名映射在前端 app.js 维护并经 t() 翻译。
 */
export function cycleTypeToLabel(t: string): string {
  const map: Record<string, string> = {
    coking: '生焦',
    decoking: '除焦/烧焦',
    steam_strip: '汽提',
    cooldown: '冷却',
    maintenance: '检修',
    campaign: '运行',
  };
  return map[t] || t;
}
