// ============================================================
// F 真·多模型主流程 — 3 维仲裁纯函数
// ------------------------------------------------------------
// 从历史 multi-model-dispatch-service._computeArbitration 抽出，喂【真实主链路】
// 落库的建议向量（callMultiModel：N 个 provider 各走完整安全链路后的 recommendations）。
//
// 综合分 = D1 向量相似度 × 0.35 + D2 安全合规 × 0.40 + D3 可信度 × 0.25
//   D1：各模型推荐值向量到质心的欧氏距离（越近越高）
//   D2：推荐值落在 industrial_limits 绝对物理极值内的比例
//   D3：该模型本次的综合可信度（confidence_score）
//
// 许可证守卫：feature=multi.model.dispatch。未授权 / 模型 < 2 → 全部返回 null
// （不影响各模型自身的 confidence_score 展示）。
// ============================================================

export interface ModelArbitrationInput {
  /** 模型唯一键（model_name 或 provider id），用于结果回查 */
  model_key: string;
  /** 该模型本次落库的建议（仅取 action_target_code + 建议区间用于构造推荐值向量） */
  recommendations: Array<{
    action_target_code?: string | null;
    suggested_range_min?: number | null;
    suggested_range_max?: number | null;
  }>;
  /** 该模型本次的综合可信度 [0,1]（D3 维度），缺失按 0.5 中立 */
  confidence_score: number | null;
}

export interface ArbitrationBreakdown {
  d1_similarity: number;
  d2_safety: number;
  d3_trust: number;
}

export interface ArbitrationOutcome {
  arbitration_score: number | null;
  breakdown: ArbitrationBreakdown | null;
}

interface IndustrialLimit {
  param_code: string;
  min_value: number | null;
  max_value: number | null;
  enabled?: number;
}

/**
 * 为多模型结果计算 3 维仲裁评分。
 * @returns model_key → { arbitration_score, breakdown }；未启用/模型不足时所有值为 null。
 */
export function computeArbitration(
  inputs: ModelArbitrationInput[],
  opts?: { requireLicense?: boolean },
): Map<string, ArbitrationOutcome> {
  const out = new Map<string, ArbitrationOutcome>();
  for (const m of inputs) out.set(m.model_key, { arbitration_score: null, breakdown: null });

  // 许可证守卫（默认要求）
  if (opts?.requireLicense !== false) {
    try {
      const { licenseService } = require('./license-service') as typeof import('./license-service');
      licenseService.requireFeature('multi.model.dispatch');
    } catch {
      return out;
    }
  }

  if (inputs.length < 2) return out;

  // ── D1：推荐值向量（action_target_code → midpoint(min,max)）─────────────────
  const vectors = new Map<string, Map<string, number>>();
  for (const m of inputs) {
    const vec = new Map<string, number>();
    for (const r of m.recommendations) {
      const code = r.action_target_code;
      const min = r.suggested_range_min;
      const max = r.suggested_range_max;
      if (code && min !== null && min !== undefined && max !== null && max !== undefined
        && !isNaN(min) && !isNaN(max)) {
        vec.set(code, (min + max) / 2);
      }
    }
    vectors.set(m.model_key, vec);
  }

  // 质心
  const allCodes = new Set<string>();
  for (const vec of vectors.values()) for (const code of vec.keys()) allCodes.add(code);
  const centroid = new Map<string, number>();
  for (const code of allCodes) {
    const vals = inputs
      .map(m => vectors.get(m.model_key)?.get(code))
      .filter((v): v is number => v !== undefined);
    if (vals.length > 0) centroid.set(code, vals.reduce((a, b) => a + b, 0) / vals.length);
  }

  // 到质心的欧氏距离（按维度数归一化）
  const distances = new Map<string, number>();
  let maxDist = 0;
  for (const m of inputs) {
    const vec = vectors.get(m.model_key)!;
    let sumSq = 0, n = 0;
    for (const code of allCodes) {
      const v = vec.get(code);
      const c = centroid.get(code)!;
      if (v !== undefined) { sumSq += (v - c) * (v - c); n++; }
    }
    const dist = n > 0 ? Math.sqrt(sumSq / n) : 0;
    distances.set(m.model_key, dist);
    if (dist > maxDist) maxDist = dist;
  }

  // ── D2：industrial_limits 绝对物理极值 ────────────────────────────────────
  const limitsMap = new Map<string, IndustrialLimit>();
  try {
    const { industrialLimitsRepository } = require('../repositories/industrial-limits-repository') as typeof import('../repositories/industrial-limits-repository');
    const limits = industrialLimitsRepository.listAllLimits() as IndustrialLimit[];
    for (const lim of limits) { if (lim.enabled !== 0) limitsMap.set(lim.param_code, lim); }
  } catch { /* 表缺失 → D2 降级为中立值 0.7 */ }

  // ── 汇总 ──────────────────────────────────────────────────────────────────
  for (const m of inputs) {
    const vec = vectors.get(m.model_key)!;

    const dist = distances.get(m.model_key) || 0;
    const d1 = maxDist > 1e-9 ? 1 - dist / maxDist : 1.0;

    let compliant = 0, total = 0;
    for (const [code, val] of vec.entries()) {
      const lim = limitsMap.get(code);
      if (lim && lim.min_value !== null && lim.max_value !== null) {
        total++;
        if (val >= lim.min_value && val <= lim.max_value) compliant++;
      }
    }
    const d2 = total > 0 ? compliant / total : 0.7;

    const d3 = Math.max(0, Math.min(1, m.confidence_score ?? 0.5));

    const arb = Math.round((d1 * 0.35 + d2 * 0.40 + d3 * 0.25) * 1000) / 1000;
    out.set(m.model_key, {
      arbitration_score: arb,
      breakdown: {
        d1_similarity: Math.round(d1 * 1000) / 1000,
        d2_safety: Math.round(d2 * 1000) / 1000,
        d3_trust: Math.round(d3 * 1000) / 1000,
      },
    });
  }

  return out;
}
