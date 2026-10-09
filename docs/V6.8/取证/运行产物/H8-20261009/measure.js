// H8 误报率/检出率量化脚本：node measure.js <dist 路径>（读 dist/services/steady-state-detector.js）
const path = require('path');
const SSD = require(path.resolve(process.argv[2] || 'dist/services/steady-state-detector.js'));
function rng(seed) { let s = seed >>> 0; const u = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; return { u, normal() { return Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u()); } }; }
const lens = [20, 30, 60, 120, 300, 720];
const sds = [0.01, 1, 100];
const REP = 400;
const out = { fp: [], power: [] };
for (const n of lens) for (const sd of sds) {
  let any = 0, tot = 0;
  for (let k = 0; k < REP; k++) {
    const r = rng(k * 7919 + n * 13 + Math.round(sd * 100));
    const a = Array.from({ length: n }, () => 50 + sd * r.normal());
    const c = SSD.peltChangePoints(a); if (c.length) any++; tot += c.length;
  }
  out.fp.push({ n, sd, fp_rate: +(any / REP).toFixed(4), mean_cps: +(tot / REP).toFixed(4) });
}
for (const n of [60, 120, 300, 720]) for (const mag of [2, 3, 4, 5, 10]) {
  let hit = 0, extra = 0;
  for (let k = 0; k < 200; k++) {
    const r = rng(k * 104729 + n + mag * 31);
    const h = n >> 1;
    const a = Array.from({ length: n }, (_, i) => (i < h ? 50 : 50 + mag) + r.normal());
    const c = SSD.peltChangePoints(a);
    if (c.some(x => Math.abs(x - h) <= 5)) hit++;
    extra += c.filter(x => Math.abs(x - h) > 5).length;
  }
  out.power.push({ n, step_sigma: mag, detect_rate: +(hit / 200).toFixed(4), extra_cps_mean: +(extra / 200).toFixed(4) });
}
console.log(JSON.stringify(out, null, 1));
