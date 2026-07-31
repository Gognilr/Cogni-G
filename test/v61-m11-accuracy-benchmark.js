'use strict';

/* V6.1 M11 · 自动任务准确性对照验收专项（TC61-ACCURACY-001～010）。
 *
 * 本专项测的不是"能不能算出准确率"，而是**能不能拒绝乱宣称**：
 *   - 批次泄漏必须不可能发生（同一物理批次不得跨训练/留出两侧）；
 *   - 样本或批次不足时结论必须是"当前无结论"，而不是把一个更小的 MAE 端上去；
 *   - 差异必须过配对显著性检验；置信区间跨 0 就是"无显著提升"；
 *   - 字段缺失率差太多的两个变体不可比——特征多但缺失率也高，等于拿填充值在比。
 *
 * 判别力设计：003/005/007/009 分别锁住分组留出、无结论门、显著性判定与不可比标记，
 * 任一改坏必红；010 用固定种子跑两遍，锁住"结论可复现"。
 */
const assert = require('assert');
const path = require('path');

const root = path.resolve(__dirname, '..');
const svc = require(path.join(root, 'dist', 'services', 'accuracy-benchmark-service'));

let failed = 0;
const check = (name, fn) => {
  try { fn(); console.log(`${name} 通过`); }
  catch (e) { failed++; console.error(`${name} 失败: ${e && e.message ? e.message : e}`); }
};

/** 造样本：nBatches 个批次 × perBatch 条，actual = 2*x + 批次偏置。 */
function makeSamples(nBatches, perBatch, opts = {}) {
  const out = [];
  for (let b = 0; b < nBatches; b++) {
    for (let i = 0; i < perBatch; i++) {
      const x = 10 + b * 3 + i;
      out.push({
        productionBatchId: `PB-${b}`,
        actual: 2 * x + (opts.batchBias ? b * 5 : 0),
        features: { x, x__std: opts.noStd ? null : 0.5 + i * 0.1 },
      });
    }
  }
  return out;
}

/** 确定性预测桩：误差固定，便于精确断言判定逻辑本身。 */
function stubVariant(name, cols, errFn, extra) {
  return {
    name, featureCols: cols,
    predict: (holdout) => holdout.map((s, i) => Object.assign(
      { value: s.actual + errFn(s, i) }, extra ? extra(s, i) : {})),
  };
}

// ── TC61-ACCURACY-001：分组留出按真实批次切分，同批不跨侧 ────────────────────
check('TC61-ACCURACY-001', () => {
  const samples = makeSamples(6, 4);
  const folds = svc.buildGroupedFolds(samples, 3);
  assert.strictEqual(folds.length, 3, '001: 6 个批次必须能切出 3 折');
  for (const f of folds) {
    const overlap = f.holdoutBatches.filter(b => f.trainBatches.includes(b));
    assert.deepStrictEqual(overlap, [],
      '001: 同一生产批次绝不能同时出现在训练与留出两侧（批次泄漏会把"记住了这批"冒充成"学会了规律"）');
    const holdoutIds = new Set(f.holdout.map(s => s.productionBatchId));
    const trainIds = new Set(f.train.map(s => s.productionBatchId));
    for (const id of holdoutIds) assert.ok(!trainIds.has(id), `001: 批次 ${id} 泄漏到训练侧`);
  }
  const covered = new Set(folds.flatMap(f => f.holdoutBatches));
  assert.strictEqual(covered.size, 6, '001: 每个批次都必须恰好被留出一次');
});

// ── TC61-ACCURACY-002：无批次身份的样本一律排除且如实披露 ────────────────────
check('TC61-ACCURACY-002', () => {
  const samples = makeSamples(4, 3).concat([
    { productionBatchId: null, actual: 10, features: { x: 5 } },
    { productionBatchId: '  ', actual: 12, features: { x: 6 } },
  ]);
  const folds = svc.buildGroupedFolds(samples, 2);
  const all = folds.flatMap(f => f.train.concat(f.holdout));
  assert.ok(all.every(s => typeof s.productionBatchId === 'string' && s.productionBatchId.trim()),
    '002: 无批次身份的样本不得以 null 身份混进对照');
  const rep = svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    baseline: stubVariant('manual', ['x'], () => 1),
    candidates: [stubVariant('auto', ['x'], () => 0.5)],
  }, { folds: 2, minBatches: 2 });
  assert.strictEqual(rep.excludedNoBatch, 2, '002: 被排除的样本数必须如实披露，不静默丢弃');
  assert.strictEqual(rep.usedSamples, 12, '002: 实际参与对照的样本数必须准确');
});

// ── TC61-ACCURACY-003：批次不足 → 当前无结论（即便 MAE 差一倍） ──────────────
check('TC61-ACCURACY-003', () => {
  const samples = makeSamples(2, 10); // 只有 2 个批次
  const rep = svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    baseline: stubVariant('manual', ['x'], () => 10),   // MAE 10
    candidates: [stubVariant('auto', ['x'], () => 1)],  // MAE 1，差一个数量级
  }, { folds: 3, minBatches: 3 });
  assert.strictEqual(rep.overallVerdict, 'no_conclusion',
    '003: 批次不足时即便 MAE 差一个数量级也不得宣称提升');
  assert.match(rep.overallReason, /独立生产批次/, '003: 必须说明为什么无结论');
  assert.strictEqual(rep.comparisons.length, 0, '003: 不够格下结论时不得给出比较项');
});

// ── TC61-ACCURACY-004：度量口径——MAE/RMSE/覆盖率/OOD/规则命中/缺失率 ────────
check('TC61-ACCURACY-004', () => {
  const samples = makeSamples(6, 3);
  const rep = svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    // 预测值 = 真值 + 2，区间围绕**预测值**（±1）→ 真值落在区间外 → 覆盖率 0。
    baseline: stubVariant('manual', ['x'], () => 2,
      (s) => ({ lower: s.actual + 1, upper: s.actual + 3, outOfDomain: false, ruleHit: true })),
    candidates: [stubVariant('auto', ['x', 'x__std'], () => 1)],
  }, { folds: 3, minBatches: 3 });
  const m = rep.metrics.find(x => x.name === 'manual');
  assert.strictEqual(m.mae, 2, '004: MAE 必须精确');
  assert.strictEqual(m.rmse, 2, '004: 恒定误差下 RMSE 等于 MAE');
  assert.strictEqual(m.intervalCoverage, 0, '004: 真值落在 ±1 区间外 → 覆盖率 0（有区间信息才给数）');
  assert.strictEqual(m.oodRate, 0, '004: OOD 率必须来自真实标记');
  assert.strictEqual(m.ruleHitRate, 1, '004: 规则命中率必须来自真实标记');
  const a = rep.metrics.find(x => x.name === 'auto');
  assert.strictEqual(a.intervalCoverage, null,
    '004: 没有区间信息就是 null，不得用 0 冒充"覆盖率为零"');
  assert.strictEqual(a.oodRate, null, '004: 未提供 OOD 标记时必须 null');
  assert.strictEqual(a.fieldMissingRate, 0, '004: 特征齐备时缺失率为 0');
  // 覆盖率不是写死的 0：区间真的罩住真值时必须给 1。
  const rep2 = svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    baseline: stubVariant('manual', ['x'], () => 2,
      (s) => ({ lower: s.actual - 5, upper: s.actual + 5 })),
    candidates: [stubVariant('auto', ['x'], () => 1)],
  }, { folds: 3, minBatches: 3 });
  assert.strictEqual(rep2.metrics.find(x => x.name === 'manual').intervalCoverage, 1,
    '004: 区间罩住真值时覆盖率必须是 1（证明它不是写死的 0）');
});

// ── TC61-ACCURACY-005：显著提升必须置信区间整体大于 0 ────────────────────────
check('TC61-ACCURACY-005', () => {
  const samples = makeSamples(6, 8);
  const rep = svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    baseline: stubVariant('manual', ['x'], () => 5),
    candidates: [stubVariant('auto', ['x'], () => 1)],
  }, { folds: 3, minBatches: 3, seed: 42 });
  const c = rep.comparisons[0];
  assert.strictEqual(c.verdict, 'significant_improvement', `005: 稳定领先必须判显著提升（实际 ${c.verdict}）`);
  assert.ok(c.ci95[0] > 0, '005: 置信区间下界必须大于 0');
  assert.strictEqual(rep.overallVerdict, 'significant_improvement');
  assert.match(c.reason, /显著提升/, '005: 结论必须人语可读');
});

// ── TC61-ACCURACY-006：差异不稳定 → 无显著提升（区间跨 0） ───────────────────
check('TC61-ACCURACY-006', () => {
  const samples = makeSamples(6, 8);
  // 候选一半样本更好、一半更差，均值几乎持平 → 区间必然跨 0
  const rep = svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    baseline: stubVariant('manual', ['x'], () => 3),
    candidates: [stubVariant('auto', ['x'], (s, i) => (i % 2 === 0 ? 1 : 5))],
  }, { folds: 3, minBatches: 3, seed: 7 });
  const c = rep.comparisons[0];
  assert.strictEqual(c.verdict, 'no_significant_difference',
    `006: 忽好忽坏不得宣称提升（实际 ${c.verdict}，区间 ${JSON.stringify(c.ci95)}）`);
  assert.ok(c.ci95[0] <= 0 && c.ci95[1] >= 0, '006: 区间必须跨 0');

  // 关键情形：**均值上候选更好，但方差大到不显著**。
  // 只比 MAE 大小的判定器会在这里说"有提升"——这正是置信区间存在的理由。
  const rep2 = svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    baseline: stubVariant('manual', ['x'], () => 3),
    candidates: [stubVariant('auto', ['x'], (s, i) => (i % 16 === 0 ? 25 : 0.5))],
  }, { folds: 3, minBatches: 3, seed: 7 });
  const c2 = rep2.comparisons[0];
  assert.ok(c2.maeDelta > 0, '006: 该情形下候选的平均 MAE 确实更小（均值口径会误判为提升）');
  assert.strictEqual(c2.verdict, 'no_significant_difference',
    `006: 均值更好但区间跨 0 时必须判"无显著提升"——只比 MAE 大小会在这里说有提升（实际 ${c2.verdict}，区间 ${JSON.stringify(c2.ci95)}）`);
});

// ── TC61-ACCURACY-007：退化必须被明确判为退化，不得含糊成"无差异" ────────────
check('TC61-ACCURACY-007', () => {
  const samples = makeSamples(6, 8);
  const rep = svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    baseline: stubVariant('manual', ['x'], () => 1),
    candidates: [stubVariant('auto', ['x'], () => 6)],
  }, { folds: 3, minBatches: 3, seed: 42 });
  assert.strictEqual(rep.comparisons[0].verdict, 'regression', '007: 稳定变差必须判退化');
  assert.strictEqual(rep.overallVerdict, 'regression', '007: 全局结论必须如实为退化');
  assert.match(rep.overallReason, /退化/, '007: 必须把"退化"说出口');
});

// ── TC61-ACCURACY-008：四种结论都必须可达（不存在只会说好话的判定器） ────────
check('TC61-ACCURACY-008', () => {
  const seen = new Set();
  const samples = makeSamples(6, 8);
  const run = (errFn, opts) => svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    baseline: stubVariant('manual', ['x'], () => 3),
    candidates: [stubVariant('auto', ['x'], errFn)],
  }, Object.assign({ folds: 3, minBatches: 3, seed: 42 }, opts || {})).overallVerdict;
  seen.add(run(() => 1));
  seen.add(run(() => 9));
  seen.add(run((s, i) => (i % 2 === 0 ? 1 : 5)));
  seen.add(svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples: makeSamples(2, 5),
    baseline: stubVariant('manual', ['x'], () => 3),
    candidates: [stubVariant('auto', ['x'], () => 1)],
  }, { folds: 3, minBatches: 3 }).overallVerdict);
  assert.deepStrictEqual([...seen].sort(),
    ['no_conclusion', 'no_significant_difference', 'regression', 'significant_improvement'],
    '008: 四种结论必须都真实可达（PLAN §13.3：当前无结论/有显著提升/无显著提升/退化）');
});

// ── TC61-ACCURACY-009：字段缺失率差太多 → 不可比，不得宣称提升 ───────────────
check('TC61-ACCURACY-009', () => {
  const samples = makeSamples(6, 8, { noStd: true }); // x__std 全缺失
  const rep = svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    baseline: stubVariant('manual', ['x'], () => 5),
    // 候选声称用了 x + x__std，但 x__std 全是 null → 缺失率 50%
    candidates: [stubVariant('auto', ['x', 'x__std'], () => 1)],
  }, { folds: 3, minBatches: 3, seed: 42, missingRateGap: 0.2 });
  const c = rep.comparisons[0];
  assert.strictEqual(c.incomparable, true, '009: 缺失率差 50% 必须标记不可比');
  assert.strictEqual(c.verdict, 'no_conclusion',
    '009: 特征多但缺失率也高 = 拿中位数填充值在比，不得宣称提升');
  assert.match(c.reason, /缺失率/, '009: 必须说明不可比的原因');
  const a = rep.metrics.find(x => x.name === 'auto');
  assert.strictEqual(a.fieldMissingRate, 0.5, '009: 缺失率必须如实计算');
});

// ── TC61-ACCURACY-010：结论可复现（固定种子 → 逐字节相同） ───────────────────
check('TC61-ACCURACY-010', () => {
  const samples = makeSamples(6, 8);
  const mk = () => svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    baseline: stubVariant('manual', ['x'], () => 3),
    candidates: [stubVariant('auto', ['x'], (s, i) => (i % 3 === 0 ? 1 : 4))],
  }, { folds: 3, minBatches: 3, seed: 12345, bootstrapRounds: 500 });
  const a = JSON.stringify(mk()), b = JSON.stringify(mk());
  assert.strictEqual(a, b,
    '010: 同一份数据同一种子必须给出逐字节相同的结论——用 Math.random 会让今天显著明天不显著');
  const other = svc.runAccuracyBenchmark({
    processCode: 'PC', targetField: 'Y', samples,
    baseline: stubVariant('manual', ['x'], () => 3),
    candidates: [stubVariant('auto', ['x'], (s, i) => (i % 3 === 0 ? 1 : 4))],
  }, { folds: 3, minBatches: 3, seed: 999, bootstrapRounds: 500 });
  assert.ok(typeof other.comparisons[0].ci95[0] === 'number', '010: 换种子仍必须给出有效区间');
});

if (failed === 0) {
  console.log('\nV6.1 M11 专项全部通过（TC61-ACCURACY-001～010）');
  process.exit(0);
} else {
  console.error(`\nV6.1 M11 专项失败 ${failed} 项`);
  process.exit(1);
}
