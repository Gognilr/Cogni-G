'use strict';

/*
 * V7.0 W3-2 余项专项（TC70-W3-2-REMAINDER）
 *
 * 守的行为（回退对应修复后各断言转红）：
 *  ① Q-003 密采样漂移的 R 证据：同一总漂移，120 点窗只靠逐点 R 判稳（证据误导），
 *     与密度无关的 R 证据必须判非稳；白噪声仍判稳；不超过固定点数的窗与原判据一致。
 *  ② Q-077 任务取窗统计：均值按时间加权、斜率按最小二乘计算、单点或乱序窗不编造趋势。
 *  ③ Q-125 质量抽屉范围：按生产批次 / 工艺限定未处理事件，空批次集合不退回全库。
 */

const assert = require('assert');
const Module = require('module');
const os = require('os');

// dist 服务在 require 时会初始化日志的 Electron 门面；此存根只满足日志初始化，被测逻辑全部是真实构建产物。
const originalLoad = Module._load;
Module._load = function loadWithElectronStub(request) {
  if (request === 'electron') return { app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => process.cwd() } };
  return originalLoad.apply(this, arguments);
};
const SSD = require('../dist/services/steady-state-detector.js');
const WIN = require('../dist/services/task-import-field-window.js');

function rng(seed) {
  let s = seed >>> 0;
  const u = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { normal() { return Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u()); } };
}

let n = 0;
let failed = 0;
function t(name, fn) {
  try { fn(); n++; console.log('  ok ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name); console.log('    ' + String(e && e.message).split(String.fromCharCode(10))[0]); }
}

// ── ① R 证据与采样密度无关 ────────────────────────────────────────────────
function driftSeries(points, totalSigma, seed) {
  const r = rng(seed);
  const out = [];
  for (let i = 0; i < points; i++) out.push(r.normal() + (totalSigma * i) / (points - 1));
  return out;
}

// Q-003 的对照是“只用 R”。P01 还会否决双平台，最终 steady 不能反推原始 R 表决。
function rOnlySteady(verdict) {
  assert(Number.isFinite(verdict.r_norm) && verdict.n_used > 0, '本组有足量有限读数，不能以无证据代替拒稳');
  return verdict.r_norm <= SSD.CR_R_CRITICAL;
}

t('Q-003 密采样漂移窗：仅 R 先验与密度不变证据分别验收', () => {
  let rawSteady = 0;
  let invariantRSteady = 0;
  let invariantSteady = 0;
  const trials = 40;
  for (let k = 0; k < trials; k++) {
    const series = driftSeries(120, 12, 1000 + k);
    const raw = SSD.isSteadySeries(series);
    const invariant = SSD.isSteadySeriesDensityInvariant(series);
    if (rOnlySteady(raw)) rawSteady++;
    if (rOnlySteady(invariant)) invariantRSteady++;
    if (invariant.steady) invariantSteady++;
  }
  // 台账实测：仅 R 时 120 点 12σ 总漂移判稳 100%；回退修复后不变量判据同样大量判稳，本断言转红
  assert(rawSteady >= trials * 0.8, `前提失效：逐点 R 判稳 ${rawSteady}/${trials}，夹具已不能代表 Q-003`);
  assert(invariantRSteady <= trials * 0.05, `密度不变 R 仍把漂移窗判稳 ${invariantRSteady}/${trials}`);
  assert(invariantSteady <= trials * 0.05, `密度无关证据仍把漂移窗判稳 ${invariantSteady}/${trials}`);
});

t('Q-003 同一总漂移，采样越密判稳率不随密度升高', () => {
  const rate = (points) => {
    let steady = 0;
    for (let k = 0; k < 40; k++) if (SSD.isSteadySeriesDensityInvariant(driftSeries(points, 12, 2000 + k)).steady) steady++;
    return steady / 40;
  };
  assert(rate(240) <= rate(48) + 0.1, `240 点判稳率 ${rate(240)} 高于 48 点 ${rate(48)}`);
});

t('Q-003 白噪声密采样窗仍判稳；不超过固定点数的窗与原判据完全一致', () => {
  let steady = 0;
  for (let k = 0; k < 40; k++) {
    const r = rng(3000 + k);
    const series = Array.from({ length: 120 }, () => r.normal());
    if (SSD.isSteadySeriesDensityInvariant(series).steady) steady++;
  }
  assert(steady >= 36, `白噪声判稳只有 ${steady}/40`);
  const short = driftSeries(SSD.R_EVIDENCE_POINTS, 3, 4000);
  assert.deepStrictEqual(SSD.isSteadySeriesDensityInvariant(short), SSD.isSteadySeries(short));
});

// ── ② 取窗统计口径 ────────────────────────────────────────────────────────
const H = 3_600_000;
function feed(points) {
  const shapes = new Map();
  for (const [tMs, v] of points) WIN.accumulateWindowShape(shapes, 'f', tMs, v);
  return WIN.finishWindowShape(shapes.get('f'));
}

t('Q-077 均值按时间加权：不等间隔采样时点密处不占大权重', () => {
  // 0 到 1 小时只有 1 个高值点附近的采样密集：前 1 小时 10 个点值 100，随后 9 小时 2 个点值 0
  const pts = [];
  for (let i = 0; i < 10; i++) pts.push([i * 0.1 * H, 100]);
  pts.push([1 * H, 100]);
  pts.push([10 * H, 0]);
  const shape = feed(pts);
  const arithmetic = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  assert(arithmetic > 80, '前提：算术均值被密点拉高');
  assert(shape.timeWeightedMean < 60, `时间加权均值应远低于算术均值，实际 ${shape.timeWeightedMean}`);
});

t('Q-077 斜率按最小二乘计算（单位/小时），不再恒为 0', () => {
  const shape = feed([[0, 10], [1 * H, 12], [2 * H, 14], [3 * H, 16]]);
  assert(Math.abs(shape.slopePerHour - 2) < 1e-9, `斜率应为 2，实际 ${shape.slopePerHour}`);
});

t('Q-077 单点、无跨度或乱序窗不编造均值与趋势', () => {
  assert.strictEqual(feed([[0, 5]]), null);
  assert.strictEqual(feed([[0, 5], [0, 7]]), null);
  assert.strictEqual(feed([[2 * H, 1], [1 * H, 3], [3 * H, 2]]), null);
});

// ── ③ 质量抽屉范围 ────────────────────────────────────────────────────────
t('Q-125 质量例外按批次与工艺限定，空批次集合不退回全库', () => {
  let Database;
  try { Database = require('better-sqlite3'); } catch (e) { Database = null; }
  if (!Database) { console.log('    （better-sqlite3 不可用，跳过范围断言）'); return; }
  let db;
  try { db = new Database(':memory:'); } catch (e) { console.log('    （better-sqlite3 无法在 Node 下打开，跳过范围断言）'); return; }
  const QE = require('../dist/services/data-quality-event-service.js');
  db.exec(`CREATE TABLE production_batches (id TEXT PRIMARY KEY, process_code TEXT NOT NULL, batch_no TEXT NOT NULL);
    CREATE TABLE data_quality_events (id TEXT PRIMARY KEY, assessment_id TEXT, batch_id TEXT, field_code TEXT, event_type TEXT,
      severity TEXT, message TEXT, resolved INTEGER DEFAULT 0, resolved_by TEXT, resolved_at TEXT, created_at TEXT);
    INSERT INTO production_batches VALUES ('b1','P_A','A-001'),('b2','P_B','B-001');
    INSERT INTO data_quality_events (id,batch_id,field_code,event_type,severity,message,created_at) VALUES
      ('e1','b1','f1','x','critical','甲','2026-01-01'),('e2','b2','f2','x','critical','乙','2026-01-02'),('e3',NULL,'f3','x','major','无批次','2026-01-03');`);
  const ids = (opts) => QE.listQualityEvents(db, { resolved: false, ...opts }).map(e => e.id).sort();
  assert.deepStrictEqual(ids({}), ['e1', 'e2', 'e3']);
  assert.deepStrictEqual(ids({ batchIds: ['b1'] }), ['e1']);
  assert.deepStrictEqual(ids({ processCode: 'P_B' }), ['e2']);
  assert.deepStrictEqual(ids({ batchIds: [] }), [], '空批次集合必须是空范围，不能退回全库');
  const row = QE.listQualityEvents(db, { batchIds: ['b1'] })[0];
  assert.strictEqual(row.batch_no, 'A-001');
  assert.strictEqual(row.process_code, 'P_A');
  db.close();
});

console.log(`\nTC70-W3-2-REMAINDER ${failed ? '未通过' : '通过'}：${n} 项通过，${failed} 项失败`);
if (failed) process.exit(1);
