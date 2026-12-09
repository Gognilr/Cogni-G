/**
 * V7.0 W3-4 后台增强证据：kind 与顶层块名的唯一约定表（纯常量，无依赖）。
 *
 * 构建侧（task-context-builder 经 analysis-enrichment-service）、出境投影注册
 * （outbound/context-projection）与出境顶层键白名单都读这里；单独成文件是为了让纯投影模块
 * 不必引入数据库依赖。新增 kind 只改这里；出境是否放行另由是否注册了投影函数决定。
 */

/** 增强证据类别（与 v122 `task_analysis_enrichments.kind` 同口径）。因果边沿用既有 causal_evidence，不进本表。 */
export type EnrichmentKind =
  | 'material_balance'   // W3-4 物料衡算与粗差定位
  | 'reverse_range'      // W4-4 目标反推参考区间
  | 'local_gain'         // W4-4 局部增益 / 灵敏度
  | 'sampling_gap'       // W4-4 GP-BO 样本盲区
  | 'root_cause'         // W4-4 BBN 根因链
  | 'similar_batches';   // W4-4 相似批次

/** kind → build() 装出的顶层块名。 */
export const ENRICHMENT_BLOCK_KEYS: Readonly<Record<EnrichmentKind, string>> = Object.freeze({
  material_balance: 'material_balance_evidence',
  reverse_range: 'ml_reverse_range',
  local_gain: 'ml_local_gain',
  sampling_gap: 'ml_sampling_gap',
  root_cause: 'root_cause_chain',
  similar_batches: 'similar_batches_summary',
});
