'use strict';
// 离线合成夹具：真实 PELT Worker 入口 + W2-2 扰动策略及映射记录。两条算法分别取证。
const assert = require('node:assert/strict');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { performance } = require('node:perf_hooks');

function noise(seed) {
  let s = seed >>> 0;
  const uniform = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s; t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(uniform() + 1e-12)) * Math.cos(2 * Math.PI * uniform());
}

async function runWorker(workerFile, series) {
  const start = performance.now();
  let previous = start, ticks = 0, maxGap = 0;
  const heartbeat = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - previous);
    previous = now;
    ticks++;
  }, 5);
  let worker, timeout;
  try {
    const result = await new Promise((resolve, reject) => {
      worker = new Worker(workerFile, { workerData: series });
      timeout = setTimeout(() => reject(new Error('Worker exceeded the synthetic probe time limit')), 10_000);
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error('Worker exited without result: ' + code)));
    });
    const now = performance.now();
    return { result, totalMs: now - start, ticks, maxGapMs: Math.max(maxGap, now - previous) };
  } finally {
    clearTimeout(timeout);
    clearInterval(heartbeat);
    if (worker) await worker.terminate();
  }
}

async function probeSteady(workerFile, segmentOperatingRegimes) {
  const n = 40_000, early = 100, late = n - 100, sampleMs = 60_000;
  const rand = noise(271);
  const quiet = Array.from({ length: n }, () => 200 + rand());
  const series = values => values.map((v, i) => ({ tMs: 1_800_000_000_000 + i * sampleMs, v }));
  const stable = new Map([['quiet', series(quiet)]]);
  const trace = await runWorker(workerFile, stable);
  assert.deepEqual(trace.result.get('quiet'), [], '40,000 平稳点不应产生假变点');
  assert.ok(trace.totalMs < 5000, '40,000 平稳点 Worker 不应回到旧的长时间复杂度');
  assert.ok(trace.ticks > 0 && trace.maxGapMs < 250,
    `计算途中父线程心跳必须继续 (heartbeats=${trace.ticks}, max_gap_ms=${trace.maxGapMs}, elapsed_ms=${trace.totalMs})`);
  console.log(JSON.stringify({ case: 'Q002_WORKER_40000', points: n, elapsed_ms: trace.totalMs, heartbeats: trace.ticks, max_heartbeat_gap_ms: trace.maxGapMs }));

  const edgeSeries = new Map([
    ['large', series(quiet.map(v => v + 1e9))],
    ['constant', series(quiet.map(() => 1e9 + 0.1))],
    ['early', series(quiet.map((v, i) => i < early ? v - 30 : v))],
    ['late', series(quiet.map((v, i) => i >= late ? v + 30 : v))],
  ]);
  const edges = await runWorker(workerFile, edgeSeries);
  assert.deepEqual(edges.result.get('large'), []);
  assert.deepEqual(edges.result.get('constant'), []);
  for (const [key, index] of [['early', early], ['late', late]]) {
    const points = edgeSeries.get(key), changes = edges.result.get(key);
    assert.equal(changes.length, 1, key + ': one boundary expected');
    assert.ok(Math.abs(changes[0] - points[index].tMs) <= 10 * sampleMs, key + ': within one long-series bucket');
    const regimes = segmentOperatingRegimes(new Map([[key, points]]), { changesByField: edges.result });
    assert.equal(regimes.length, 2);
    assert.equal(regimes[0].start_ms, points[0].tMs, '保留首样本');
    assert.equal(regimes[1].end_ms, points[n - 1].tMs, '保留末样本');
    assert.equal(regimes[0].end_ms, regimes[1].start_ms, '首尾段以真实变点相接');
    assert.deepEqual(regimes[1].drivers, [key], '首尾边界可定位该字段');
  }
  console.log(JSON.stringify({ case: 'Q002_EDGE_AND_NEGATIVES', early_index: edgeSeries.get('early').findIndex(p => p.tMs === edges.result.get('early')[0]), late_index: edgeSeries.get('late').findIndex(p => p.tMs === edges.result.get('late')[0]), false_positives: 0 }));
}

function probeSeed(service) {
  const config = { perturbation_ratio: 0.13, preserve_mean: true, preserve_std: true, precision: 10,
    range_min: null, range_max: null, random_seed: null };
  const { DesensitizationStrategyType, TargetFieldCategory } = require('../dist/shared/enums');
  const configuredType = DesensitizationStrategyType.STATISTICAL_PERTURBATION;
  assert.equal(configuredType, 'statistical_perturbation', 'Use the persisted strategy, not its UI shorthand');
  const apply = seed => service.applyStrategyToValue('fixture', TargetFieldCategory.METRIC, 'synthetic_field', '合成字段', '301.25',
    { strategy_type: configuredType, strategy_config_json: JSON.stringify({ perturbation: { ...config, random_seed: seed } }) },
    [270, 300, 330], 71, null);
  const first = apply(null);
  assert.equal(first.mapping.strategy_type, configuredType);
  const receipt = JSON.parse(first.mapping.strategy_params_json);
  assert.ok(Number.isFinite(receipt.noise) && !Object.hasOwn(receipt, 'no_change'), 'A no-op fallback is not perturbation evidence');
  assert.ok(Number.isInteger(receipt.random_seed) && receipt.random_seed >= 0 && receipt.random_seed < 2 ** 32);
  const replay = apply(receipt.random_seed);
  assert.deepEqual(JSON.parse(replay.mapping.strategy_params_json), receipt, '真实扰动消费审计登记的同一 seed');
  assert.equal(replay.mapping.desensitized_value, first.mapping.desensitized_value);
  assert.notEqual(apply((receipt.random_seed + 1) % 2 ** 32).mapping.desensitized_value, first.mapping.desensitized_value);
  console.log('PASS W2-2 Q002 registered seed replays the exact noise and mapped value (not PELT)');
}

// Electron's default app launcher need not mark the user file as require.main.
const electronEntry = process.type === 'browser' && Boolean(process.versions.electron)
  && (process.env.COGNIG_Q002_FIXTURE === '1'
    || process.argv.slice(1).some(arg => !arg.startsWith('-') && path.resolve(arg) === __filename));
if (!process.versions.electron && require.main === module && process.argv.includes('--electron')) {
  const { spawnSync } = require('node:child_process');
  const { mkdtempSync, rmSync } = require('node:fs');
  const scratch = mkdtempSync(path.join(require('node:os').tmpdir(), 'cogni-q002-'));
  try {
    const child = spawnSync(require('electron'), ['--no-sandbox', '--user-data-dir=' + scratch, __filename], {
      env: { ...process.env, COGNIG_Q002_FIXTURE: '1', ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' },
      windowsHide: true, timeout: 60000, encoding: 'utf8',
    });
    const stdout = child.stdout || '';
    process.stdout.write(stdout);
    if (child.stderr) process.stderr.write(child.stderr);
    if (child.error) throw child.error;
    assert.equal(child.status, 0, 'Electron Worker process failed');
    assert.ok(stdout.includes('BEGIN Q002 Worker Electron main') && stdout.includes('Q002_WORKER_40000')
      && stdout.includes('Q002_EDGE_AND_NEGATIVES') && stdout.includes('PASS W2-2 Q002'),
    'All Worker and seed probes must actually execute, not just exit cleanly');
  } finally { rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }); }
} else if (require.main === module || electronEntry) (async () => {
  console.log('BEGIN Q002 Worker ' + (electronEntry ? 'Electron main' : 'Node'));
  // Production opens the historian UI after app.whenReady(). At module load on
  // Windows, Worker messages can arrive before Electron starts servicing timers.
  if (electronEntry) await require('electron').app.whenReady();
  const dist = path.resolve(__dirname, '../dist');
  const detector = require(path.join(dist, 'services/steady-state-detector.js'));
  await probeSteady(path.join(dist, 'services/steady-change-worker.js'), detector.segmentOperatingRegimes);
  probeSeed(require(path.join(dist, 'services/desensitization-service.js')).desensitizationService);
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });

module.exports = { probeSteady, probeSeed };
