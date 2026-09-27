/**
 * 图谱边介质文本 ↔ 物质别名的包含判定（规则引擎燃爆裕度与本地上下文安全参考共用）。
 *
 * V6.8 Z1 ㊲：纯字母数字别名（CO、H2、LPG…）必须按词边界命中。子串包含曾把
 * 「轻循环油 LCO」认成一氧化碳（CO），FCC 每次分析都报「再生器温度超过 CO 自燃点」，
 * 本地上下文包也因此给模型注入了与装置无关的 CO 安全参考。中文别名没有词边界概念，仍按子串。
 * 入参应是已归一（小写、去空白）的文本与别名。
 */
export function mediumContainsAlias(normalizedText: string, normalizedAlias: string): boolean {
  if (!normalizedAlias) return false;
  if (!/^[a-z0-9]+$/.test(normalizedAlias)) return normalizedText.includes(normalizedAlias);
  return new RegExp(`(?<![a-z0-9])${normalizedAlias}(?![a-z0-9])`).test(normalizedText);
}
