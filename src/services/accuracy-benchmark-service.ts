/**
 * V6.1 M11 · 自动任务准确性对照验收。
 *
 * 这不是又一个"算准确率"的工具，而是一道**禁止乱宣称**的闸门：
 * 只有在按真实生产批次分组留出、样本与批次数达标、且配对显著性检验通过时，
 * 才允许说"自动任务比手工任务准"。任何其它情况一律给"当前无结论"，
 * 而不是把一个看起来更小的 MAE 端上去。
 *
 * 三条硬纪律（都由专项钉死）：
 *  1. **按真实 `production_batch_id` 分组留出**。同一物理批次的样本绝不能同时出现在
 *     训练侧与留出侧——那是批次泄漏，会把"记住了这批"冒充成"学会了规律"。
 *     无批次身份的样本直接排除，不允许以 null 身份凑数。
 *  2. **样本量/批次数不足即无结论**。批次数少于折数、或某折留出为空，结论一律
 *     `no_conclusion`；此时即便 MAE 差出一倍也不得称"有提升"。
 *  3. **必须配对显著性检验**。逐样本配对，用固定种子的配对自助法（paired bootstrap）
 *     估计差值的置信区间；区间跨 0 即"无显著差异"。变体之间字段缺失率差异过大时
 *     额外标记不可比——特征多但缺失率也高，等于拿中位数填充值在比。
 *
 * 预测来源是**可插拔**的：本模块只负责分组、度量、检验与判定，不自造第二套建模栈。
 * 真实验收时传入调用 ML 服务的预测函数；专项用确定性桩，保证判定逻辑本身可测。
 */

/** 一条参与对照的样本。 */
export interface BenchmarkSample {
  /** 真实生产批次身份；缺失者不得参与对照。 */
  productionBatchId: string | null;
  /** 真值（标签）。 */
  actual: number;
  /** 特征行（各变体自行取用）。 */
  features: Record<string, number | null | undefined>;
}

/** 一个特征集变体（手工快照 / 当前 mean / mean+std/min/max/slope / 安全轨迹…）。 */
export interface BenchmarkVariant {
  name: string;
  /** 本变体消费的特征列。缺失率按这些列统计。 */
  featureCols: string[];
  /**
   * 预测函数：给定留出样本与同折训练样本，返回逐样本预测值（可含区间）。
   * 由调用方注入——真实验收接 ML 服务，专项接确定性桩。
   */
  predict: (holdout: BenchmarkSample[], train: BenchmarkSample[]) => BenchmarkPrediction[];
}

export interface BenchmarkPrediction {
  value: number;
  /** 预测区间（可选）；给了才计入区间覆盖率。 */
  lower?: number;
  upper?: number;
  /** 是否被判定为超出应用域（可选）；给了才计入 OOD 率。 */
  outOfDomain?: boolean;
  /** 是否命中安全规则约束（可选）；给了才计入规则命中率。 */
  ruleHit?: boolean;
}

export interface VariantMetrics {
  name: string;
  n: number;
  mae: number;
  rmse: number;
  /** 区间覆盖率（有区间的样本占比中被覆盖的比例）；无区间信息时为 null，不填 0 冒充。 */
  intervalCoverage: number | null;
  /** OOD 比例；未提供时 null。 */
  oodRate: number | null;
  /** 规则命中比例；未提供时 null。 */
  ruleHitRate: number | null;
  /** 本变体特征列的缺失率（中位数填充面的真实规模）。 */
  fieldMissingRate: number;
}

export type AccuracyVerdict =
  | 'no_conclusion'             // 当前无结论（样本/批次不足，或不可比）
  | 'significant_improvement'   // 有显著提升
  | 'no_significant_difference' // 无显著提升
  | 'regression';               // 退化

export interface BenchmarkComparison {
  baseline: string;
  candidate: string;
  /** MAE 差（baseline - candidate），正数表示候选更准。 */
  maeDelta: number;
  /** 配对自助法 95% 置信区间（同上符号约定）。 */
  ci95: [number, number];
  verdict: AccuracyVerdict;
  /** 人语结论，可直接上屏。 */
  reason: string;
  /** 不可比标记（如字段缺失率差异过大）。 */
  incomparable: boolean;
}

export interface BenchmarkReport {
  processCode: string;
  targetField: string;
  /** 参与对照的独立生产批次数（分组留出的统计单位）。 */
  independentBatches: number;
  usedSamples: number;
  /** 因无批次身份被排除的样本数（如实披露，不静默丢弃）。 */
  excludedNoBatch: number;
  folds: number;
  metrics: VariantMetrics[];
  comparisons: BenchmarkComparison[];
  /** 全局结论：任一比较达显著提升才为 significant_improvement。 */
  overallVerdict: AccuracyVerdict;
  overallReason: string;
}

export interface BenchmarkOptions {
  /** 分组折数（默认 3）。批次数少于折数即无结论。 */
  folds?: number;
  /** 自助法重采样次数（默认 1000）。 */
  bootstrapRounds?: number;
  /** 固定随机种子——结论必须可复现，不能今天显著明天不显著。 */
  seed?: number;
  /** 变体间字段缺失率差异超过该阈值即判不可比（默认 0.2）。 */
  missingRateGap?: number;
  /** 最少独立批次数（默认 3）。 */
  minBatches?: number;
}

// ─── 确定性随机（结论可复现的前提） ──────────────────────────────────────────

/** xorshift32：固定种子 → 固定结论。用 Math.random 会让同一份数据今天显著明天不显著。 */
function makeRng(seed: number): () => number {
  let s = (seed | 0) || 0x9e3779b9;
  return () => {
    s ^= s << 13; s |= 0;
    s ^= s >>> 17;
    s ^= s << 5; s |= 0;
    return ((s >>> 0) / 0x100000000);
  };
}

// ─── 分组留出 ────────────────────────────────────────────────────────────────

export interface GroupedFold {
  foldIndex: number;
  trainBatches: string[];
  holdoutBatches: string[];
  train: BenchmarkSample[];
  holdout: BenchmarkSample[];
}

/**
 * 按真实生产批次做分组留出。**同一批次绝不跨侧**——批次泄漏会把"记住了这批"
 * 冒充成"学会了规律"，是本任务最需要防的伪提升来源。
 */
export function buildGroupedFolds(samples: BenchmarkSample[], folds: number): GroupedFold[] {
  const byBatch = new Map<string, BenchmarkSample[]>();
  for (const s of samples) {
    const id = typeof s.productionBatchId === 'string' ? s.productionBatchId.trim() : '';
    if (!id) continue; // 无批次身份不得以 null 凑数
    const arr = byBatch.get(id);
    if (arr) arr.push(s); else byBatch.set(id, [s]);
  }
  const batches = [...byBatch.keys()].sort(); // 排序保证折划分可复现
  if (batches.length < folds) return [];
  const out: GroupedFold[] = [];
  for (let f = 0; f < folds; f++) {
    const holdoutBatches = batches.filter((_, i) => i % folds === f);
    const trainBatches = batches.filter((_, i) => i % folds !== f);
    if (holdoutBatches.length === 0 || trainBatches.length === 0) continue;
    out.push({
      foldIndex: f, trainBatches, holdoutBatches,
      train: trainBatches.flatMap(b => byBatch.get(b) as BenchmarkSample[]),
      holdout: holdoutBatches.flatMap(b => byBatch.get(b) as BenchmarkSample[]),
    });
  }
  return out;
}

// ─── 度量 ────────────────────────────────────────────────────────────────────

function missingRateOf(samples: BenchmarkSample[], cols: string[]): number {
  if (samples.length === 0 || cols.length === 0) return 0;
  let missing = 0;
  for (const s of samples) {
    for (const c of cols) {
      const v = s.features[c];
      if (typeof v !== 'number' || !Number.isFinite(v)) missing++;
    }
  }
  return Number((missing / (samples.length * cols.length)).toFixed(6));
}

function metricsFrom(
  name: string, cols: string[],
  pairs: Array<{ sample: BenchmarkSample; pred: BenchmarkPrediction }>,
): VariantMetrics {
  const n = pairs.length;
  let absSum = 0, sqSum = 0;
  let covHave = 0, covHit = 0, oodHave = 0, oodHit = 0, ruleHave = 0, ruleHit = 0;
  for (const { sample, pred } of pairs) {
    const err = pred.value - sample.actual;
    absSum += Math.abs(err);
    sqSum += err * err;
    if (typeof pred.lower === 'number' && typeof pred.upper === 'number') {
      covHave++;
      if (sample.actual >= pred.lower && sample.actual <= pred.upper) covHit++;
    }
    if (typeof pred.outOfDomain === 'boolean') { oodHave++; if (pred.outOfDomain) oodHit++; }
    if (typeof pred.ruleHit === 'boolean') { ruleHave++; if (pred.ruleHit) ruleHit++; }
  }
  const r = (x: number) => Number(x.toFixed(6));
  return {
    name, n,
    mae: n ? r(absSum / n) : 0,
    rmse: n ? r(Math.sqrt(sqSum / n)) : 0,
    // 没有区间信息就是 null，不用 0 冒充"覆盖率为零"。
    intervalCoverage: covHave ? r(covHit / covHave) : null,
    oodRate: oodHave ? r(oodHit / oodHave) : null,
    ruleHitRate: ruleHave ? r(ruleHit / ruleHave) : null,
    fieldMissingRate: missingRateOf(pairs.map(p => p.sample), cols),
  };
}

// ─── 配对显著性 ──────────────────────────────────────────────────────────────

/**
 * 配对自助法：对"逐样本绝对误差之差"重采样，给出 95% 置信区间。
 * 配对是关键——两个变体跑在**同一批留出样本**上，逐样本相减能消掉样本难度带来的方差；
 * 各算各的均值再比大小，会把样本差异误判成模型差异。
 */
export function pairedBootstrapCi(
  baselineErrors: number[], candidateErrors: number[],
  rounds: number, seed: number,
): { delta: number; ci95: [number, number] } {
  const n = Math.min(baselineErrors.length, candidateErrors.length);
  if (n === 0) return { delta: 0, ci95: [0, 0] };
  const diffs = new Array<number>(n);
  for (let i = 0; i < n; i++) diffs[i] = baselineErrors[i] - candidateErrors[i]; // 正 = 候选更准
  const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const delta = mean(diffs);
  const rng = makeRng(seed);
  const boots: number[] = [];
  for (let b = 0; b < rounds; b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += diffs[Math.floor(rng() * n) % n];
    boots.push(sum / n);
  }
  boots.sort((a, b) => a - b);
  const lo = boots[Math.floor(0.025 * (boots.length - 1))];
  const hi = boots[Math.ceil(0.975 * (boots.length - 1))];
  const r = (x: number) => Number(x.toFixed(6));
  return { delta: r(delta), ci95: [r(lo), r(hi)] };
}

// ─── 主入口 ──────────────────────────────────────────────────────────────────

/**
 * 跑一次对照验收。
 *
 * 判定顺序刻意如此：**先判够不够格下结论，再判有没有差异**。
 * 反过来（先看 MAE 谁小再补一句样本少）就是在用一个数字诱导读者，
 * 而"当前无结论"本身就是一个合格的、必须能被说出口的结论。
 */
export function runAccuracyBenchmark(
  input: {
    processCode: string;
    targetField: string;
    samples: BenchmarkSample[];
    baseline: BenchmarkVariant;
    candidates: BenchmarkVariant[];
  },
  options: BenchmarkOptions = {},
): BenchmarkReport {
  const folds = Math.max(2, Math.min(10, options.folds ?? 3));
  const rounds = Math.max(100, Math.min(20000, options.bootstrapRounds ?? 1000));
  const seed = options.seed ?? 20260731;
  const missingRateGap = options.missingRateGap ?? 0.2;
  const minBatches = Math.max(2, options.minBatches ?? 3);

  const excludedNoBatch = input.samples.filter(
    s => !(typeof s.productionBatchId === 'string' && s.productionBatchId.trim())).length;
  const usable = input.samples.filter(
    s => typeof s.productionBatchId === 'string' && s.productionBatchId.trim()
      && typeof s.actual === 'number' && Number.isFinite(s.actual));
  const independentBatches = new Set(usable.map(s => (s.productionBatchId as string).trim())).size;

  const variants = [input.baseline, ...input.candidates];
  const base = (reason: string): BenchmarkReport => ({
    processCode: input.processCode, targetField: input.targetField,
    independentBatches, usedSamples: usable.length, excludedNoBatch, folds,
    metrics: [], comparisons: [], overallVerdict: 'no_conclusion', overallReason: reason,
  });

  if (independentBatches < minBatches || independentBatches < folds) {
    return base(`独立生产批次仅 ${independentBatches} 个（需 ≥ ${Math.max(minBatches, folds)} 个才能按批次分组留出），当前无结论`);
  }
  const foldList = buildGroupedFolds(usable, folds);
  if (foldList.length < folds) {
    return base(`按真实批次只切出 ${foldList.length} 折（需 ${folds} 折），当前无结论`);
  }

  // 逐折逐变体预测，收集"逐样本绝对误差"用于配对检验。
  const perVariantPairs = new Map<string, Array<{ sample: BenchmarkSample; pred: BenchmarkPrediction }>>();
  const perVariantErrors = new Map<string, number[]>();
  for (const v of variants) { perVariantPairs.set(v.name, []); perVariantErrors.set(v.name, []); }
  for (const fold of foldList) {
    // 批次泄漏自检：同一批次不得同时出现在两侧。这条不是断言测试的事，
    // 是运行期的不变式——一旦成立，整份报告就是伪证据，必须当场作废。
    const leak = fold.holdoutBatches.filter(b => fold.trainBatches.includes(b));
    if (leak.length > 0) {
      return base(`第 ${fold.foldIndex} 折出现批次泄漏（${leak.join(',')}），报告作废`);
    }
    for (const v of variants) {
      const preds = v.predict(fold.holdout, fold.train);
      if (!Array.isArray(preds) || preds.length !== fold.holdout.length) {
        return base(`变体「${v.name}」在第 ${fold.foldIndex} 折返回的预测数与留出样本数不一致，无法对照`);
      }
      const pairs = perVariantPairs.get(v.name) as Array<{ sample: BenchmarkSample; pred: BenchmarkPrediction }>;
      const errs = perVariantErrors.get(v.name) as number[];
      for (let i = 0; i < preds.length; i++) {
        pairs.push({ sample: fold.holdout[i], pred: preds[i] });
        errs.push(Math.abs(preds[i].value - fold.holdout[i].actual));
      }
    }
  }

  const metrics = variants.map(v => metricsFrom(
    v.name, v.featureCols,
    perVariantPairs.get(v.name) as Array<{ sample: BenchmarkSample; pred: BenchmarkPrediction }>));
  const metricByName = new Map(metrics.map(m => [m.name, m]));

  const comparisons: BenchmarkComparison[] = [];
  for (const cand of input.candidates) {
    const bErr = perVariantErrors.get(input.baseline.name) as number[];
    const cErr = perVariantErrors.get(cand.name) as number[];
    const { delta, ci95 } = pairedBootstrapCi(bErr, cErr, rounds, seed);
    const bm = metricByName.get(input.baseline.name) as VariantMetrics;
    const cm = metricByName.get(cand.name) as VariantMetrics;
    const gap = Math.abs(cm.fieldMissingRate - bm.fieldMissingRate);
    const incomparable = gap > missingRateGap;

    let verdict: AccuracyVerdict;
    let reason: string;
    if (incomparable) {
      verdict = 'no_conclusion';
      reason = `两侧字段缺失率相差 ${(gap * 100).toFixed(1)}%（阈值 ${(missingRateGap * 100).toFixed(0)}%），`
        + '差异可能来自中位数填充而非模型能力，当前无结论';
    } else if (ci95[0] > 0) {
      verdict = 'significant_improvement';
      reason = `MAE 降低 ${delta.toFixed(4)}，95% 置信区间 [${ci95[0]}, ${ci95[1]}] 全部大于 0，有显著提升`;
    } else if (ci95[1] < 0) {
      verdict = 'regression';
      reason = `MAE 升高 ${(-delta).toFixed(4)}，95% 置信区间 [${ci95[0]}, ${ci95[1]}] 全部小于 0，出现退化`;
    } else {
      verdict = 'no_significant_difference';
      reason = `MAE 差 ${delta.toFixed(4)}，95% 置信区间 [${ci95[0]}, ${ci95[1]}] 跨 0，无显著提升`;
    }
    comparisons.push({ baseline: input.baseline.name, candidate: cand.name, maeDelta: delta, ci95, verdict, reason, incomparable });
  }

  let overallVerdict: AccuracyVerdict = 'no_significant_difference';
  let overallReason = '各候选特征集与基线相比无显著差异';
  if (comparisons.some(c => c.verdict === 'significant_improvement')) {
    overallVerdict = 'significant_improvement';
    overallReason = comparisons.filter(c => c.verdict === 'significant_improvement')
      .map(c => `「${c.candidate}」${c.reason}`).join('；');
  } else if (comparisons.length > 0 && comparisons.every(c => c.verdict === 'no_conclusion')) {
    overallVerdict = 'no_conclusion';
    overallReason = comparisons[0].reason;
  } else if (comparisons.some(c => c.verdict === 'regression')) {
    overallVerdict = 'regression';
    overallReason = comparisons.filter(c => c.verdict === 'regression')
      .map(c => `「${c.candidate}」${c.reason}`).join('；');
  }

  return {
    processCode: input.processCode, targetField: input.targetField,
    independentBatches, usedSamples: usable.length, excludedNoBatch, folds,
    metrics, comparisons, overallVerdict, overallReason,
  };
}
