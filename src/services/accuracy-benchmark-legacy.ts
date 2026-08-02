/**
 * V6.1 M11 compatibility surface.
 *
 * The current accuracy contract reports production evidence records.  M11
 * still exercises the earlier injectable benchmark harness, so keep that
 * harness as a pure, deterministic adapter instead of weakening the current
 * contract service.
 */

export interface BenchmarkSample {
  productionBatchId: string | null;
  actual: number;
  features: Record<string, number | null | undefined>;
}

export interface BenchmarkPrediction {
  value: number;
  lower?: number;
  upper?: number;
  outOfDomain?: boolean;
  ruleHit?: boolean;
}

export interface BenchmarkVariant {
  name: string;
  featureCols: string[];
  predict: (holdout: BenchmarkSample[], train: BenchmarkSample[]) => BenchmarkPrediction[];
}

export interface GroupedFold {
  foldIndex: number;
  trainBatches: string[];
  holdoutBatches: string[];
  train: BenchmarkSample[];
  holdout: BenchmarkSample[];
}

export type AccuracyVerdict =
  | 'no_conclusion'
  | 'significant_improvement'
  | 'no_significant_difference'
  | 'regression';

export interface VariantMetrics {
  name: string;
  n: number;
  mae: number;
  rmse: number;
  intervalCoverage: number | null;
  oodRate: number | null;
  ruleHitRate: number | null;
  fieldMissingRate: number;
}

export interface BenchmarkComparison {
  baseline: string;
  candidate: string;
  maeDelta: number;
  ci95: [number, number];
  verdict: AccuracyVerdict;
  reason: string;
  incomparable: boolean;
}

export interface BenchmarkReport {
  processCode: string;
  targetField: string;
  independentBatches: number;
  usedSamples: number;
  excludedNoBatch: number;
  folds: number;
  metrics: VariantMetrics[];
  comparisons: BenchmarkComparison[];
  overallVerdict: AccuracyVerdict;
  overallReason: string;
}

export interface BenchmarkOptions {
  folds?: number;
  bootstrapRounds?: number;
  seed?: number;
  missingRateGap?: number;
  minBatches?: number;
}

function makeRng(seed: number): () => number {
  let state = (seed | 0) || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state |= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state |= 0;
    return (state >>> 0) / 0x100000000;
  };
}

export function buildGroupedFolds(samples: BenchmarkSample[], folds: number): GroupedFold[] {
  const byBatch = new Map<string, BenchmarkSample[]>();
  for (const sample of samples) {
    const batchId = typeof sample.productionBatchId === 'string' ? sample.productionBatchId.trim() : '';
    if (!batchId) continue;
    const batch = byBatch.get(batchId);
    if (batch) batch.push(sample);
    else byBatch.set(batchId, [sample]);
  }

  const batches = [...byBatch.keys()].sort();
  if (batches.length < folds) return [];
  const result: GroupedFold[] = [];
  for (let foldIndex = 0; foldIndex < folds; foldIndex++) {
    const holdoutBatches = batches.filter((_, index) => index % folds === foldIndex);
    const trainBatches = batches.filter((_, index) => index % folds !== foldIndex);
    if (holdoutBatches.length === 0 || trainBatches.length === 0) continue;
    result.push({
      foldIndex,
      trainBatches,
      holdoutBatches,
      train: trainBatches.flatMap(batch => byBatch.get(batch) as BenchmarkSample[]),
      holdout: holdoutBatches.flatMap(batch => byBatch.get(batch) as BenchmarkSample[]),
    });
  }
  return result;
}

function missingRateOf(samples: BenchmarkSample[], columns: string[]): number {
  if (samples.length === 0 || columns.length === 0) return 0;
  let missing = 0;
  for (const sample of samples) {
    for (const column of columns) {
      const value = sample.features[column];
      if (typeof value !== 'number' || !Number.isFinite(value)) missing++;
    }
  }
  return Number((missing / (samples.length * columns.length)).toFixed(6));
}

function metricsFrom(
  name: string,
  columns: string[],
  pairs: Array<{ sample: BenchmarkSample; prediction: BenchmarkPrediction }>,
): VariantMetrics {
  const n = pairs.length;
  let absoluteErrorSum = 0;
  let squaredErrorSum = 0;
  let intervalCount = 0;
  let intervalHitCount = 0;
  let oodCount = 0;
  let oodHitCount = 0;
  let ruleCount = 0;
  let ruleHitCount = 0;

  for (const { sample, prediction } of pairs) {
    const error = prediction.value - sample.actual;
    absoluteErrorSum += Math.abs(error);
    squaredErrorSum += error * error;
    if (typeof prediction.lower === 'number' && typeof prediction.upper === 'number') {
      intervalCount++;
      if (sample.actual >= prediction.lower && sample.actual <= prediction.upper) intervalHitCount++;
    }
    if (typeof prediction.outOfDomain === 'boolean') {
      oodCount++;
      if (prediction.outOfDomain) oodHitCount++;
    }
    if (typeof prediction.ruleHit === 'boolean') {
      ruleCount++;
      if (prediction.ruleHit) ruleHitCount++;
    }
  }

  const rounded = (value: number) => Number(value.toFixed(6));
  return {
    name,
    n,
    mae: n ? rounded(absoluteErrorSum / n) : 0,
    rmse: n ? rounded(Math.sqrt(squaredErrorSum / n)) : 0,
    intervalCoverage: intervalCount ? rounded(intervalHitCount / intervalCount) : null,
    oodRate: oodCount ? rounded(oodHitCount / oodCount) : null,
    ruleHitRate: ruleCount ? rounded(ruleHitCount / ruleCount) : null,
    fieldMissingRate: missingRateOf(pairs.map(pair => pair.sample), columns),
  };
}

export function pairedBootstrapCi(
  baselineErrors: number[],
  candidateErrors: number[],
  rounds: number,
  seed: number,
): { delta: number; ci95: [number, number] } {
  const count = Math.min(baselineErrors.length, candidateErrors.length);
  if (count === 0) return { delta: 0, ci95: [0, 0] };
  const differences = new Array<number>(count);
  for (let index = 0; index < count; index++) {
    differences[index] = baselineErrors[index] - candidateErrors[index];
  }
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const delta = mean(differences);
  const random = makeRng(seed);
  const bootstrapMeans: number[] = [];
  for (let round = 0; round < rounds; round++) {
    let sum = 0;
    for (let index = 0; index < count; index++) {
      sum += differences[Math.floor(random() * count) % count];
    }
    bootstrapMeans.push(sum / count);
  }
  bootstrapMeans.sort((a, b) => a - b);
  const lower = bootstrapMeans[Math.floor(0.025 * (bootstrapMeans.length - 1))];
  const upper = bootstrapMeans[Math.ceil(0.975 * (bootstrapMeans.length - 1))];
  const rounded = (value: number) => Number(value.toFixed(6));
  return { delta: rounded(delta), ci95: [rounded(lower), rounded(upper)] };
}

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
  const excludedNoBatch = input.samples.filter(sample => !(
    typeof sample.productionBatchId === 'string' && sample.productionBatchId.trim()
  )).length;
  const usable = input.samples.filter(sample =>
    typeof sample.productionBatchId === 'string'
      && sample.productionBatchId.trim()
      && typeof sample.actual === 'number'
      && Number.isFinite(sample.actual));
  const independentBatches = new Set(usable.map(sample => (sample.productionBatchId as string).trim())).size;
  const variants = [input.baseline, ...input.candidates];
  const emptyReport = (reason: string): BenchmarkReport => ({
    processCode: input.processCode,
    targetField: input.targetField,
    independentBatches,
    usedSamples: usable.length,
    excludedNoBatch,
    folds,
    metrics: [],
    comparisons: [],
    overallVerdict: 'no_conclusion',
    overallReason: reason,
  });

  if (independentBatches < minBatches || independentBatches < folds) {
    return emptyReport(`独立生产批次仅 ${independentBatches} 个（需 ≥ ${Math.max(minBatches, folds)} 个才能按批次分组留出），当前无结论`);
  }
  const foldList = buildGroupedFolds(usable, folds);
  if (foldList.length < folds) return emptyReport(`按真实批次只切出 ${foldList.length} 折（需 ${folds} 折），当前无结论`);

  const perVariantPairs = new Map<string, Array<{ sample: BenchmarkSample; prediction: BenchmarkPrediction }>>();
  const perVariantErrors = new Map<string, number[]>();
  for (const variant of variants) {
    perVariantPairs.set(variant.name, []);
    perVariantErrors.set(variant.name, []);
  }

  for (const fold of foldList) {
    const leak = fold.holdoutBatches.filter(batch => fold.trainBatches.includes(batch));
    if (leak.length > 0) return emptyReport(`第 ${fold.foldIndex} 折出现批次泄漏（${leak.join(',')}），报告作废`);
    for (const variant of variants) {
      const predictions = variant.predict(fold.holdout, fold.train);
      if (!Array.isArray(predictions) || predictions.length !== fold.holdout.length) {
        return emptyReport(`变体「${variant.name}」在第 ${fold.foldIndex} 折返回的预测数与留出样本数不一致，无法对照`);
      }
      const pairs = perVariantPairs.get(variant.name) as Array<{ sample: BenchmarkSample; prediction: BenchmarkPrediction }>;
      const errors = perVariantErrors.get(variant.name) as number[];
      for (let index = 0; index < predictions.length; index++) {
        pairs.push({ sample: fold.holdout[index], prediction: predictions[index] });
        errors.push(Math.abs(predictions[index].value - fold.holdout[index].actual));
      }
    }
  }

  const metrics = variants.map(variant => metricsFrom(
    variant.name,
    variant.featureCols,
    perVariantPairs.get(variant.name) as Array<{ sample: BenchmarkSample; prediction: BenchmarkPrediction }>,
  ));
  const metricByName = new Map(metrics.map(metric => [metric.name, metric]));
  const comparisons: BenchmarkComparison[] = [];
  for (const candidate of input.candidates) {
    const baselineErrors = perVariantErrors.get(input.baseline.name) as number[];
    const candidateErrors = perVariantErrors.get(candidate.name) as number[];
    const { delta, ci95 } = pairedBootstrapCi(baselineErrors, candidateErrors, rounds, seed);
    const baselineMetric = metricByName.get(input.baseline.name) as VariantMetrics;
    const candidateMetric = metricByName.get(candidate.name) as VariantMetrics;
    const gap = Math.abs(candidateMetric.fieldMissingRate - baselineMetric.fieldMissingRate);
    const incomparable = gap > missingRateGap;
    let verdict: AccuracyVerdict;
    let reason: string;
    if (incomparable) {
      verdict = 'no_conclusion';
      reason = `两侧字段缺失率相差 ${(gap * 100).toFixed(1)}%（阈值 ${(missingRateGap * 100).toFixed(0)}%），差异可能来自中位数填充而非模型能力，当前无结论`;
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
    comparisons.push({
      baseline: input.baseline.name,
      candidate: candidate.name,
      maeDelta: delta,
      ci95,
      verdict,
      reason,
      incomparable,
    });
  }

  let overallVerdict: AccuracyVerdict = 'no_significant_difference';
  let overallReason = '各候选特征集与基线相比无显著差异';
  if (comparisons.some(comparison => comparison.verdict === 'significant_improvement')) {
    overallVerdict = 'significant_improvement';
    overallReason = comparisons
      .filter(comparison => comparison.verdict === 'significant_improvement')
      .map(comparison => `「${comparison.candidate}」${comparison.reason}`)
      .join('；');
  } else if (comparisons.length > 0 && comparisons.every(comparison => comparison.verdict === 'no_conclusion')) {
    overallVerdict = 'no_conclusion';
    overallReason = comparisons[0].reason;
  } else if (comparisons.some(comparison => comparison.verdict === 'regression')) {
    overallVerdict = 'regression';
    overallReason = comparisons
      .filter(comparison => comparison.verdict === 'regression')
      .map(comparison => `「${comparison.candidate}」${comparison.reason}`)
      .join('；');
  }

  return {
    processCode: input.processCode,
    targetField: input.targetField,
    independentBatches,
    usedSamples: usable.length,
    excludedNoBatch,
    folds,
    metrics,
    comparisons,
    overallVerdict,
    overallReason,
  };
}
