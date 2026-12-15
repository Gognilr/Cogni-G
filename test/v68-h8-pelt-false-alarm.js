'use strict';

/*
 * V6.8 H8 · 判稳器 PELT 白噪声误报变点门（TC68-H8-PELT-FALSE-ALARM）
 *
 * 现场：S3-6 夹具调试发现纯噪声 6 小时段被 PELT 报 1 个变点，选窗退一档。
 * 量化（docs/V6.8/取证/运行产物/H8-20261009/before.json）：改前白噪声假变点率 1%–9%（n 越小越高）。
 * 守什么：① 纯白噪声假变点率受控；② 同时钉住已知变点检出力（防止靠"罚死"换低误报）；
 * ③ 恒值序列零变点。种子确定性（自带 PRNG），结果可复现。
 */

const assert = require('assert');
const SSD = require('../dist/services/steady-state-detector.js');

function rng(seed) {
  let s = seed >>> 0;
  const u = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { normal() { return Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u()); } };
}

let n = 0;
let failed = 0;
function t(name, fn) {
  try { fn(); n++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name); console.log('    ' + String(e && e.message).split(String.fromCharCode(10))[0]); }
}

t('H8-1 纯白噪声（n=120/300/600/720 × σ=0.01/1/100，各 300 次）假变点发生率 ≤1%', () => {
  let any = 0, tot = 0;
  for (const len of [120, 300, 600, 720]) for (const sd of [0.01, 1, 100]) {
    for (let k = 0; k < 300; k++) {
      const r = rng(k * 7919 + len * 13 + Math.round(sd * 100));
      const a = Array.from({ length: len }, () => 50 + sd * r.normal());
      tot++;
      if (SSD.peltChangePoints(a).length) any++;
    }
  }
  assert(any / tot <= 0.01, `白噪声假变点率应 ≤1%，实际 ${any}/${tot} = ${(any / tot * 100).toFixed(2)}%`);
});

t('H8-2 短序列白噪声（n=30，1000 次）假变点发生率 ≤4%', () => {
  let any = 0;
  for (let k = 0; k < 1000; k++) {
    const r = rng(k * 31 + 5);
    const a = Array.from({ length: 30 }, () => r.normal());
    if (SSD.peltChangePoints(a).length) any++;
  }
  assert(any / 1000 <= 0.04, `n=30 白噪声假变点率应 ≤4%，实际 ${any}/1000`);
});

t('H8-3 已知单变点检出：3σ 台阶（n=60/120/300/720）检出率均 ≥97%，2σ 台阶（n=120/300/720）≥97%', () => {
  const rate = (len, mag) => {
    let hit = 0; const REP = 200;
    for (let k = 0; k < REP; k++) {
      const r = rng(k * 104729 + len + mag * 31);
      const h = len >> 1;
      const a = Array.from({ length: len }, (_, i) => (i < h ? 50 : 50 + mag) + r.normal());
      if (SSD.peltChangePoints(a).some(c => Math.abs(c - h) <= 5)) hit++;
    }
    return hit / REP;
  };
  for (const len of [60, 120, 300, 720]) assert(rate(len, 3) >= 0.97, `n=${len} 3σ 台阶检出率应 ≥97%，实际 ${rate(len, 3)}`);
  for (const len of [120, 300, 720]) assert(rate(len, 2) >= 0.97, `n=${len} 2σ 台阶检出率应 ≥97%，实际 ${rate(len, 2)}`);
});

t('H8-4 恒值序列零变点（卡死仪表不得被切碎）', () => {
  assert.deepStrictEqual(SSD.peltChangePoints(new Array(120).fill(42)), []);
  // 非整数常值：Σ 的浮点残差给出 var≈1e-25，去掉噪声地板退出时会被切成十几段（整数 42 因求和精确而掩盖了这一点）
  for (const c of [0.1, 0.3, 3.14159, 1234.5678, -7.77, 0.001, 98.6, 100.1]) {
    assert.deepStrictEqual(SSD.peltChangePoints(new Array(120).fill(c)), [], '非整数常值序列 ' + c + ' 不得出现变点');
  }
});

function smallWindowNoise(seed) {
  let state = seed >>> 0;
  const uniform = () => { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return (state + 1) / 4294967297; };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

t('Q001 单点台阶不能推高自相关并逃过变点检测', () => {
  const next = smallWindowNoise(10);
  const base = Array.from({ length: 24 }, next);
  const stepped = base.map((value, i) => value + (i < 12 ? 0 : 40));
  assert(SSD.estimateLag1Rho(stepped) < 0.75);
  assert(SSD.peltChangePoints(stepped).some(index => Math.abs(index - 12) <= 1));
});

t('Q004 仅 6 点的爬坡仍是数据不足，不可判为稳态', () => {
  const next = smallWindowNoise(1);
  const ramp = Array.from({ length: 6 }, (_, i) => i + next());
  assert.strictEqual(SSD.isSteadySeries(ramp).steady, false);
  assert.strictEqual(SSD.isSteadySeries(ramp).n_used, 0);
});

t('S-05① 高频小噪声加上大基数不会产生假变点', () => {
  const next = smallWindowNoise(1);
  const values = Array.from({ length: 100 }, () => 0.2 * next());
  assert.deepStrictEqual(SSD.peltChangePoints(values), []);
  assert.deepStrictEqual(SSD.peltChangePoints(values.map(value => value + 1e9)), []);
});

t('Q002 4 万点平稳序列不退化为全量平方级比较，明显切换仍能定位', () => {
  const noise = rng(8191);
  const values = Array.from({ length: 40_000 }, () => 200 + noise.normal());
  const start = performance.now();
  assert.deepStrictEqual(SSD.peltChangePoints(values), []);
  assert.ok(performance.now() - start < 3000, '单次 4 万点无变点检测应在 3 秒内完成');
  const stepped = values.map((value, i) => value + (i < 20_000 ? 0 : 12));
  assert.ok(SSD.peltChangePoints(stepped).some(index => Math.abs(index - 20_000) <= 20));
});

// 与历史窗扫描相同：只拦严格内部变点，再检查窗级 R 判据。不要把拒稳冒充定位到变点。
function combinedSteady(values) {
  const points = values.map((v, tMs) => ({ tMs, v }));
  const changes = SSD.steadyChangeTimesByField(new Map([['x', points]])).get('x') || [];
  return !changes.some(c => c > 0 && c < values.length - 1) && SSD.isSteadySeries(values).steady;
}

t('P01 三点短平台：PELT 无切点仍须拒绝稳态，保留原始 R 证据', () => {
  const x = [-0.646, 0.3522, 0.2286, 50.3629, 51.3243, 49.9044, 48.8492, 48.7584, 49.7947, 51.3235, 49.9472, 47.0822];
  assert.deepStrictEqual(SSD.peltChangePoints(x), []);
  assert.strictEqual(SSD.isSteadySeries(x).steady_ratio, 1);
  for (const a of [x, x.slice().reverse(), x.map(v => -v), x.map(v => 1e9 + v * 1e-5)]) {
    assert.strictEqual(SSD.isSteadySeries(a).steady, false);
    assert.strictEqual(combinedSteady(a), false);
  }
});

t('P01 采样边界、常值与长窗不按样本数绕过双平台否决', () => {
  assert.strictEqual(combinedSteady(Array(7).fill(12)), false);
  for (const size of [8, 12, 24, 48, 49, 300]) {
    assert.strictEqual(combinedSteady(Array(size).fill(12)), true);
    const steady = Array.from({length:size}, (_,i) => 1e9 + [1,-1,0,1,-1][i%5] * 0.001);
    assert.strictEqual(combinedSteady(steady), true, 'stable ' + size);
    for (const cut of [3, Math.floor(size/2), size-3]) {
      const stepped = steady.map((v,i) => i < cut ? v : v + 0.05);
      assert.strictEqual(SSD.isSteadySeries(stepped).steady, false, 'step ' + size + '/' + cut);
      assert.strictEqual(combinedSteady(stepped), false);
    }
  }
});

t('P01 同噪声配对：12/24/48 点、四分之一/中点、5/10/20/50σ 台阶', () => {
  const r = rng(42);
  for (const size of [12, 24, 48]) for (const pos of [0.25, 0.5]) {
    const misses = [0,0,0,0];
    for (let trial = 0; trial < 32; trial++) {
      const noise = Array.from({length:size}, () => r.normal());
      [5,10,20,50].forEach((jump,j) => {
        if (combinedSteady(noise.map((v,i) => i < size * pos ? v : v + jump))) misses[j]++;
      });
    }
    // 固定合成样本的退化上限，不是现场错误率或跨装置保证。
    console.log('P01 grid',size,pos,misses.join(','));
    assert(misses.every((m,i) => m <= [4,0,0,0][i] && (!i || m <= misses[i-1])));
  }
});


t('P01 独立复测：每批每格 1000 个同背景台阶，并列白噪声、相关噪声及漂移', () => {
  // 18ae3a12 冻结样本观测值，只守住当前合成基线，不代表业务已接受这些误差。
  // 逐窗配对：同一背景叠加两位置×四幅值，且同源生成平稳 AR(1) 与总漂移 8σ。
  // 误拒是联合判据拒稳，不等同于 H8-1/H8-2 的 PELT 假变点。
  const controls = new Map([
    [12, [29 + 32, 4 + 6, 34 + 39, 269 + 259, 67 + 69]],
    [24, [0 + 1, 0, 36 + 37, 232 + 235, 19 + 13]],
    [48, [0, 0, 20 + 28, 160 + 162, 1 + 3]],
  ]);
  for (const [size, limits] of controls) {
    const totals = [0,0,0,0,0];
    for (const seed of [0x7a01cafe, 0x13579bdf]) {
      const grid = [[0,0,0,0],[0,0,0,0]];
      let whiteReject = 0, arReject = 0, trendMiss = 0;
      for (let trial = 0; trial < 1000; trial++) {
        const r = rng(seed + size * 1000 + trial);
        const noise = Array.from({length:size}, () => r.normal());
        // 从平稳边缘分布出发，创新标准差 sqrt(1 - 0.8²)，边缘方差仍为 1。
        let prev = noise[0];
        const ar = noise.map((v,i) => i ? (prev = 0.8 * prev + 0.6 * v) : prev);
        if (!combinedSteady(noise)) whiteReject++;
        if (!combinedSteady(ar)) arReject++;
        if (combinedSteady(noise.map((v,i) => v + 8*i/(size-1)))) trendMiss++;
        [0.25,0.5].forEach((pos,p) => {
          [5,10,20,50].forEach((jump,j) => {
            if (combinedSteady(noise.map((v,i) => i < size * pos ? v : v + jump))) grid[p][j]++;
          });
        });
      }
      console.log('P01 paired',seed.toString(16),size,JSON.stringify({grid,whiteReject,arReject,trendMiss}));
      for (const row of grid) {
        assert(row.every((v,j) => !j || (v === 0 && v <= row[j-1])), '10/20/50σ 退化或误稳非单调');
      }
      [grid[0][0],grid[1][0],whiteReject,arReject,trendMiss].forEach((v,i) => { totals[i] += v; });
    }
    totals.forEach((v,i) => assert(v <= limits[i], 'P01 n=' + size + ' metric=' + i + ': ' + v + ' > ' + limits[i]));
  }
});

console.log(`H8 PELT 白噪声误报门：${n}/${n + failed} 通过`);
if (failed) process.exit(1);
