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

console.log(`H8 PELT 白噪声误报门：${n}/4 通过`);
if (failed) process.exit(1);
