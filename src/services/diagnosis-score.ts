/**
 * 诊断候选的稳定归一工具。
 *
 * 它返回的是同一次诊断候选内的相对怀疑度，不是经独立标签校准的概率；单独放在
 * 无数据库/Electron 依赖的模块中，使算法口径可以被纯 Node 回归直接验证。
 */
export function normalizeRelativeSuspicion(logLikelihoods: Map<string, number>): Map<string, number> {
  const normalized = new Map<string, number>();
  if (logLikelihoods.size === 0) return normalized;
  const finite = Array.from(logLikelihoods.values()).filter(Number.isFinite);
  if (finite.length === 0) return normalized;
  const maxLog = Math.max(...finite);
  let denominator = 0;
  const weights = new Map<string, number>();
  for (const [name, value] of logLikelihoods.entries()) {
    const weight = Number.isFinite(value) ? Math.exp(value - maxLog) : 0;
    weights.set(name, weight);
    denominator += weight;
  }
  for (const [name, weight] of weights.entries()) {
    normalized.set(name, denominator > 0 ? Math.round((weight / denominator) * 10000) / 10000 : 0);
  }
  return normalized;
}
