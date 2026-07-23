/**
 * 数据工厂 · 确定性伪随机数（V6.0 DF1）
 *
 * 铁律（DF1_数据工厂架构 §1）：同一 seed ⇒ 逐字节相同输出。
 * 禁 Math.random / Date.now；一切随机源来自本文件的带种子 PRNG（mulberry32）。
 * 高斯噪声用 Box–Muller，从同一 PRNG 抽两个均匀数得到——可复现。
 */

export interface Rng {
  /** [0,1) 均匀分布 */
  next(): number;
  /** 标准正态 N(0,1) */
  normal(): number;
  /** 派生一个子流（同一父种子 + 标签 ⇒ 确定的子种子），用于分区隔离随机性 */
  derive(label: string): Rng;
}

/** 32-bit 字符串哈希（FNV-1a 变体），把标签折进种子空间。 */
function hashLabel(seed: number, label: string): number {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32：轻量、快速、确定；足够合成数据的统计形态需要。 */
export function makeRng(seed: number): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng: Rng = {
    next,
    normal(): number {
      // Box–Muller；u1 避免 0 以防 ln(0)。
      let u1 = next();
      const u2 = next();
      if (u1 < 1e-12) u1 = 1e-12;
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    },
    derive(label: string): Rng {
      return makeRng(hashLabel(seed, label));
    },
  };
  return rng;
}

/** 抽一个截断正态样本（mean±sd，裁剪到 [min,max]）。sd<=0 时恒返回 mean。 */
export function sampleNormal(rng: Rng, mean: number, sd: number, min?: number, max?: number): number {
  let v = sd > 0 ? mean + sd * rng.normal() : mean;
  if (min !== undefined && v < min) v = min;
  if (max !== undefined && v > max) v = max;
  return v;
}

/** 按权重确定性抽取索引（权重非负；全零回退 0）。 */
export function weightedPick(rng: Rng, weights: number[]): number {
  const total = weights.reduce((s, w) => s + (w > 0 ? w : 0), 0);
  if (total <= 0) return 0;
  let r = rng.next() * total;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i] > 0 ? weights[i] : 0;
    if (r < w) return i;
    r -= w;
  }
  return weights.length - 1;
}
