/**
 * V5.9-U5：服务层提示消息的**结构化承载**。
 *
 * 背景：主进程（economic-calc-service / scaleup-service 等）过去把中文提示**拼成成品字符串**
 * 塞进 `warnings` / `missing_inputs.reason`，渲染层原样上屏 → `t()` 无从介入 → 英文模式下
 * 这些提示永远是中文（老板 2026-07-20 实测报告的第 3、4 条）。
 *
 * 方案：**模板即 key**（与项目 i18n 约定一致——中文原文即 key，`{x}` 占位由 `t(tpl, params)` 填充）。
 * 每次 push 同时产出两份：
 *   ① `warnings[]`  —— 中文成品串，**逐字与改造前一致**，既有消费方（报告导出、快照、测试断言）零改动；
 *   ② `warning_items[]` —— `{ tpl, params }`，渲染层优先消费，调 `t(tpl, params)` 得到当前语言文本。
 *
 * 因此中文界面**逐字不变**，只有英文界面从中文变成英文。渲染层拿不到 items（旧快照/旧数据）
 * 时回退 `warnings` 字符串，不会白屏。
 *
 * ⚠ 纪律：新增服务层提示一律走 `createWarnCollector()`，**不要再直接 `warnings.push('中文')`**——
 * 测试段 I18N-SRV01 会按文件基线拦截回潮。模板里的可变部分必须做成 `{占位符}`，
 * 不要把变量拼进模板（拼进去 = 每次调用都是新 key，en.js 永远补不全）。
 */

/** 结构化提示项：tpl 为中文模板（= i18n key），params 为占位符取值。 */
export interface ServiceMessageItem {
  tpl: string;
  params: Record<string, string | number>;
}

/** 用 params 填充模板中的 `{key}` 占位符；缺失的占位符原样保留（便于暴露漏传）。 */
export function interpolateMessage(tpl: string, params?: Record<string, string | number>): string {
  if (!params) return tpl;
  return tpl.replace(/\{(\w+)\}/g, (whole, key: string) =>
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : whole);
}

/**
 * 创建一个双写收集器。
 * @example
 *   const warnings: string[] = [];
 *   const warningItems: ServiceMessageItem[] = [];
 *   const warn = createWarnCollector(warnings, warningItems);
 *   warn('价格账套 #{id} 不存在，价格按 0 计', { id: bookId });
 */
export function createWarnCollector(
  warnings: string[],
  items: ServiceMessageItem[],
): (tpl: string, params?: Record<string, string | number>) => void {
  return (tpl, params) => {
    items.push({ tpl, params: params || {} });
    warnings.push(interpolateMessage(tpl, params));
  };
}
