#!/usr/bin/env node
'use strict';
/**
 * V6.5 R33 · TC65-ML-ARTIFACT-WINDOW
 *
 * 守的能力（不是守某一行实现）：
 *   ① 产品自身不得再制造「数据池已写盘、工件清单未重签」的窗口——
 *      训练失败之后冷启动仍必须起得来；
 *   ② 已经处在该坏状态的模型目录必须能自愈，且自愈只对 data_pool.json 生效，
 *      **任何 pickle 与 model_meta.json 一律保持 fail-closed**（隔离目录必须不存在）；
 *   ③ 预热失败时 /health 不得再报 status:"ok"，必须给出结构化 readiness_code；
 *   ④ 任何请求都必须收到响应——不得再出现 0 字节断连（Electron 侧的
 *      net::ERR_EMPTY_RESPONSE / curl 000，无任何原因码）。
 *
 * 夹具是自建的最小可信目录（model_meta.json + data_pool.json + ood_detector.pkl，
 * 故意不放 feature_scaler.pkl），因此校验路径必然被执行、却不需要真实模型反序列化；
 * 不依赖开发机 ml/models 下的存量工件。
 *
 * 用法：
 *   node test/v65-r33-ml-artifact-window.js [--ml-root <含 server.py 的目录>]
 *                                           [--python <解释器>]
 *                                           [--evidence-dir <收据目录>]
 *   --ml-root 用于把同一把尺子指向修复前的源码副本取红态（见完成记录）。
 */

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) { out[name] = true; continue; }
    out[name] = value;
    i += 1;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const ML_ROOT = path.resolve(args['ml-root'] || path.join(REPO_ROOT, 'ml'));
const PYTHON = path.resolve(args.python || path.join(REPO_ROOT, 'ml', '.venv', 'Scripts',
  process.platform === 'win32' ? 'python.exe' : 'python'));
const TOKEN = 'v65-r33-' + crypto.randomBytes(8).toString('hex');

const checks = [];
function record(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + detail}`);
}
function assert(name, ok, detail) {
  record(name, ok, detail);
  return !!ok;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// ── ML 侧车进程管理 ────────────────────────────────────────────────────────

const spawned = [];

function startServer(modelRoot, port, logFile) {
  const env = { ...process.env };
  delete env.ML_AUTH_TOKEN;
  env.ML_MODEL_DIR = modelRoot;
  env.ML_PORT = String(port);
  env.ML_AUTH_TOKEN = TOKEN;
  env.ML_PARENT_PID = '0';
  env.PYTHONIOENCODING = 'utf-8';
  env.PYTHONUTF8 = '1';
  const out = fs.openSync(logFile, 'w');
  const child = spawn(PYTHON, [path.join(ML_ROOT, 'server.py')], {
    cwd: ML_ROOT, env, stdio: ['ignore', out, out], windowsHide: true,
  });
  child.__logFd = out;
  child.__logFile = logFile;
  spawned.push(child);
  return child;
}

async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode) {
    try { fs.closeSync(child.__logFd); } catch { /* 已关闭 */ }
    return;
  }
  const done = new Promise((resolve) => child.once('exit', resolve));
  try { child.kill(); } catch { /* 已退出 */ }
  const timer = setTimeout(() => {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
    }
  }, 4000);
  await done;
  clearTimeout(timer);
  try { fs.closeSync(child.__logFd); } catch { /* 已关闭 */ }
}

function request(port, method, urlPath, body, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1', port, path: urlPath, method,
      headers: Object.assign({ 'X-ML-Token': TOKEN },
        payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* 非 JSON 原样返回 */ }
        resolve({ kind: 'http', status: res.statusCode, text, json });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (err) => resolve({ kind: 'transport', error: `${err.code || err.name}: ${err.message}` }));
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitListening(port, deadlineMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < deadlineMs) {
    const ok = await new Promise((resolve) => {
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.destroy(); resolve(true); });
      s.once('error', () => { s.destroy(); resolve(false); });
    });
    if (ok) return true;
    await sleep(250);
  }
  return false;
}

/** 等预热定型（ready / degraded / failed），返回最后一次 /health。 */
async function waitSettled(port, deadlineMs = 240000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < deadlineMs) {
    const res = await request(port, 'GET', '/health', undefined, 10000);
    if (res.kind === 'http' && res.json) {
      last = res.json;
      if (['ready', 'degraded', 'failed'].includes(last.service_state)) return last;
    }
    await sleep(500);
  }
  return last;
}

/** 原始 socket：用于构造服务端在写响应之前就抛异常的请求。 */
function rawExchange(port, requestBytes, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const chunks = [];
    const sock = net.connect(port, '127.0.0.1');
    let settled = false;
    const finish = (note) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch { /* 已销毁 */ }
      resolve({ bytes: Buffer.concat(chunks), note });
    };
    sock.setTimeout(timeoutMs, () => finish('timeout'));
    sock.on('connect', () => sock.write(requestBytes));
    sock.on('data', (c) => chunks.push(c));
    sock.on('end', () => finish('end'));
    sock.on('close', () => finish('close'));
    sock.on('error', (e) => finish('error:' + e.message));
  });
}

// ── 夹具 ──────────────────────────────────────────────────────────────────

const SAMPLES = Array.from({ length: 6 }, (_, i) => ({
  density_20: 1.0 + i * 0.01, sulfur_content: 0.2 + i * 0.01, true_density: 2.1 + i * 0.01,
}));

/**
 * 最小可信模型目录：
 *  - model_meta.json 必须存在，否则 _restore_persisted_model 直接返回、清单校验
 *    根本不会执行，本门的所有断言都会变成恒真；
 *  - 故意不放 feature_scaler.pkl，使校验通过后立即返回，不触发任何反序列化；
 *  - ood_detector.pkl 只作为「清单内的 pickle」参与哈希校验，用于证明 pickle
 *    不会被自愈放行（其内容永远不会被反序列化）。
 */
function buildFixture(baseDir, processCode = 'needle_coke') {
  const modelRoot = path.join(baseDir, 'models');
  const dir = path.join(modelRoot, processCode);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'model_meta.json'),
    JSON.stringify({ feature_cols: [], target_cols: [], trained_at: '2026-08-18T00:00:00+00:00' }), 'utf8');
  fs.writeFileSync(path.join(dir, 'data_pool.json'), JSON.stringify(SAMPLES), 'utf8');
  fs.writeFileSync(path.join(dir, 'ood_detector.pkl'), Buffer.from('cognig-r33-not-a-real-pickle'));
  signManifest(dir);
  return { modelRoot, dir };
}

function signManifest(dir) {
  const code = [
    'import sys',
    `sys.path.insert(0, r"${ML_ROOT}")`,
    'from engines.safe_artifact_loader import write_trust_manifest',
    `write_trust_manifest(r"${dir}")`,
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', code], { cwd: ML_ROOT, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`夹具签名失败 exit=${res.status}: ${res.stderr || res.stdout}`);
  }
}

function manifestEntry(dir, rel) {
  const manifest = readJson(path.join(dir, 'cognig-ml-trust-manifest.v1.json'));
  return (manifest.files || []).find((f) => f.rel_path === rel) || null;
}

// ── 场景 ──────────────────────────────────────────────────────────────────

/**
 * 场景 1（回归本体）：走产品自己的 /train 入口写数据池，让训练必然失败，
 * 然后冷启动。修复前这里必然红——池写盘与清单重签之间有窗口。
 */
async function scenarioTrainFailureThenColdStart(workDir, evidence) {
  const { modelRoot, dir } = buildFixture(path.join(workDir, 's1'));
  const port = await freePort();
  let child = startServer(modelRoot, port, path.join(workDir, 's1-server-a.log'));
  let poolFile = path.join(dir, 'data_pool.json');
  let trainStatus = null;
  try {
    if (!assert('S1.0 侧车监听', await waitListening(port), `port=${port}`)) return;
    const first = await waitSettled(port);
    assert('S1.1 首次冷启动未失败', first && first.service_state !== 'failed',
      JSON.stringify(first && { service_state: first.service_state, readiness_code: first.readiness_code }));
    // 前置：ML 依赖必须真的可用，否则 _restore_persisted_model 根本不会被调用，
    // 「冷启动没失败」这条断言就是恒真的。
    assert('S1.2 ML 依赖可用（否则本门所有校验路径都不会执行）',
      first && first.ml_available === true, `ml_available=${first && first.ml_available}`);

    const train = await request(port, 'POST', '/train', { samples: SAMPLES }, 60000);
    assert('S1.3 /train 已受理并写入数据池',
      train.kind === 'http' && train.json && train.json.ok === true,
      JSON.stringify(train.json || train));

    const t0 = Date.now();
    while (Date.now() - t0 < 120000) {
      const st = await request(port, 'GET', '/train_status', undefined, 10000);
      if (st.kind === 'http' && st.json && ['failed', 'done', 'idle'].includes(st.json.status)) {
        trainStatus = st.json; break;
      }
      await sleep(500);
    }
    assert('S1.4 训练确实失败（本场景的前提，不是碰巧成功）',
      trainStatus && trainStatus.status === 'failed',
      trainStatus && `${trainStatus.status} / ${trainStatus.message}`);
  } finally {
    await stopServer(child);
  }

  const entry = manifestEntry(dir, 'data_pool.json');
  const onDisk = fs.existsSync(poolFile) ? sha256File(poolFile) : null;
  assert('S1.5 训练失败后数据池仍与清单登记的 sha256 一致（签名窗口已消除）',
    !!entry && entry.sha256 === onDisk,
    `manifest=${entry && entry.sha256} disk=${onDisk}`);
  assert('S1.6 数据池确实被这次训练写过（否则 S1.5 无意义）',
    onDisk !== null && readJson(poolFile).length === SAMPLES.length * 2,
    `pool_len=${onDisk === null ? 'missing' : readJson(poolFile).length}`);

  const port2 = await freePort();
  child = startServer(modelRoot, port2, path.join(workDir, 's1-server-b.log'));
  let second = null;
  try {
    if (!assert('S1.7 二次冷启动侧车监听', await waitListening(port2), `port=${port2}`)) return;
    second = await waitSettled(port2);
    assert('S1.8 训练失败后的冷启动不再预热失败',
      second && second.service_state !== 'failed',
      JSON.stringify(second && { service_state: second.service_state, readiness_code: second.readiness_code }));
    assert('S1.9 冷启动后 /health 未被降级为 error',
      second && second.status === 'ok', second && second.status);
  } finally {
    await stopServer(child);
  }
  evidence.s1 = { train_status: trainStatus && trainStatus.status, manifest_entry: entry, pool_sha256: onDisk, second_health: second };
}

/**
 * 场景 2（自愈）：外部把 data_pool.json 改坏（等价于修复前遗留的坏目录、
 * 或写盘中途被杀），冷启动必须隔离该缓存后继续，而不是永远起不来。
 */
async function scenarioDataPoolSelfHeal(workDir, evidence) {
  const { modelRoot, dir } = buildFixture(path.join(workDir, 's2'));
  const poolFile = path.join(dir, 'data_pool.json');
  const tampered = JSON.stringify(SAMPLES.concat([{ density_20: 9.99, injected_by: 'r33-red' }]));
  fs.writeFileSync(poolFile, tampered, 'utf8');
  const entryBefore = manifestEntry(dir, 'data_pool.json');
  assert('S2.0 夹具确已构造出「池与清单对不上」的状态',
    !!entryBefore && entryBefore.sha256 !== sha256File(poolFile),
    `manifest=${entryBefore && entryBefore.sha256} disk=${sha256File(poolFile)}`);

  const port = await freePort();
  const child = startServer(modelRoot, port, path.join(workDir, 's2-server.log'));
  let health = null;
  try {
    if (!assert('S2.1 侧车监听', await waitListening(port), `port=${port}`)) return;
    health = await waitSettled(port);
    assert('S2.2 ML 依赖可用（否则不会走到清单校验，本场景恒真）',
      health && health.ml_available === true, `ml_available=${health && health.ml_available}`);
    assert('S2.3 冷启动没有卡死在完整性失败上',
      health && health.service_state !== 'failed',
      JSON.stringify(health && { service_state: health.service_state, readiness_code: health.readiness_code }));
    assert('S2.4 /health 报出结构化自愈收据',
      health && health.artifact_recovery && health.artifact_recovery.code === 'ML_DATA_POOL_QUARANTINED'
        && health.artifact_recovery.rel_path === 'data_pool.json',
      JSON.stringify(health && health.artifact_recovery));
    assert('S2.5 自愈是「丢弃」不是「采信」：内存池已清空',
      health && health.sample_count === 0, `sample_count=${health && health.sample_count}`);
  } finally {
    await stopServer(child);
  }

  const quarantineDir = dir + '.quarantine';
  const quarantined = fs.existsSync(quarantineDir) ? fs.readdirSync(quarantineDir) : [];
  assert('S2.6 可疑文件被移出信任根并保留原文（可取证，不是删除）',
    quarantined.length === 1 && fs.readFileSync(path.join(quarantineDir, quarantined[0]), 'utf8') === tampered,
    JSON.stringify(quarantined));
  assert('S2.7 信任根内已无该文件，且清单不再登记它',
    !fs.existsSync(poolFile) && manifestEntry(dir, 'data_pool.json') === null);
  assert('S2.8 未被牵连的工件仍在清单内',
    !!manifestEntry(dir, 'model_meta.json') && !!manifestEntry(dir, 'ood_detector.pkl'));

  // 自愈必须是幂等的：再起一次仍然健康，而不是「第一次好了第二次又坏」。
  const port2 = await freePort();
  const child2 = startServer(modelRoot, port2, path.join(workDir, 's2-server-b.log'));
  let again = null;
  try {
    if (!assert('S2.9 再次冷启动侧车监听', await waitListening(port2), `port=${port2}`)) return;
    again = await waitSettled(port2);
    assert('S2.10 自愈后重启依然不失败', again && again.service_state !== 'failed',
      JSON.stringify(again && { service_state: again.service_state, readiness_code: again.readiness_code }));
  } finally {
    await stopServer(child2);
  }
  evidence.s2 = { health, quarantined, again_state: again && again.service_state };
}

/**
 * 场景 3（安全边界，必须保持 fail-closed）：pickle 与 model_meta.json 被改动后
 * 一律不得自愈；同时 /health 必须停止谎报 ok，并给出结构化 readiness_code。
 */
async function scenarioFailClosed(workDir, evidence, label, relPath, mutate) {
  const { modelRoot, dir } = buildFixture(path.join(workDir, label));
  mutate(path.join(dir, relPath));
  const port = await freePort();
  const child = startServer(modelRoot, port, path.join(workDir, `${label}-server.log`));
  let health = null;
  try {
    if (!assert(`${label}.1 侧车监听`, await waitListening(port), `port=${port}`)) return;
    health = await waitSettled(port);
    assert(`${label}.2 ${relPath} 被改动后预热 fail-closed`,
      health && health.service_state === 'failed',
      JSON.stringify(health && { service_state: health.service_state, readiness_code: health.readiness_code }));
    assert(`${label}.3 /health 不得再报 status:"ok"`,
      health && health.status === 'error', `status=${health && health.status}`);
    assert(`${label}.4 给出结构化 readiness_code 与出错文件`,
      health && health.readiness_code === 'ML_ARTIFACT_INTEGRITY_FAILED'
        && health.artifact_integrity && health.artifact_integrity.rel_path === relPath,
      JSON.stringify(health && { readiness_code: health.readiness_code, artifact_integrity: health.artifact_integrity }));
    assert(`${label}.5 原因是人可读的，而不是空响应`,
      !!(health && typeof health.readiness_message === 'string' && health.readiness_message.includes(relPath)),
      health && health.readiness_message);
    assert(`${label}.6 未对该文件做任何自愈`,
      health && !health.artifact_recovery && !fs.existsSync(dir + '.quarantine'),
      JSON.stringify(health && health.artifact_recovery));
  } finally {
    await stopServer(child);
  }
  evidence[label] = { rel_path: relPath, health };
}

/**
 * 场景 4：任何请求都必须收到响应。触发点选在服务端「写响应之前」就会抛异常的
 * 位置（Content-Length 非法 → int() ValueError），修复前实测响应体为 0 字节。
 */
async function scenarioNoEmptyResponse(workDir, evidence) {
  const { modelRoot } = buildFixture(path.join(workDir, 's4'));
  const port = await freePort();
  const child = startServer(modelRoot, port, path.join(workDir, 's4-server.log'));
  let raw = null;
  let health = null;
  try {
    if (!assert('S4.1 侧车监听', await waitListening(port), `port=${port}`)) return;
    const req = Buffer.from(
      `POST /predict HTTP/1.1\r\nHost: 127.0.0.1\r\nX-ML-Token: ${TOKEN}\r\n` +
      'Content-Length: not-a-number\r\nConnection: close\r\n\r\n', 'utf8');
    raw = await rawExchange(port, req);
    const text = raw.bytes.toString('utf8');
    assert('S4.2 服务端没有 0 字节断连', raw.bytes.length > 0, `bytes=${raw.bytes.length} note=${raw.note}`);
    assert('S4.3 回的是结构化 HTTP 响应而不是裸断开',
      /^HTTP\/1\.[01] 500 /.test(text), text.slice(0, 80));
    const body = text.slice(text.indexOf('\r\n\r\n') + 4);
    let parsed = null;
    try { parsed = JSON.parse(body); } catch { /* 保持 null */ }
    assert('S4.4 响应体是带原因的 JSON', !!(parsed && typeof parsed.error === 'string'), body.slice(0, 200));
    assert('S4.5 错误响应带 readiness_code，调用方无需再猜',
      !!(parsed && typeof parsed.readiness_code === 'string'), parsed && parsed.readiness_code);
    // 出错后进程必须还活着，否则「不断连」只是把问题换了个位置。
    health = (await request(port, 'GET', '/health', undefined, 10000)).json;
    assert('S4.6 兜底之后服务仍存活', !!(health && health.version), JSON.stringify(health && health.status));
  } finally {
    await stopServer(child);
  }
  evidence.s4 = { bytes: raw && raw.bytes.length, preview: raw && raw.bytes.toString('utf8').slice(0, 160) };
}

// ── 主流程 ────────────────────────────────────────────────────────────────

async function main() {
  if (!fs.existsSync(PYTHON)) {
    console.error(`[TC65-ML-ARTIFACT-WINDOW] 找不到 Python 解释器: ${PYTHON}`);
    return 1;
  }
  if (!fs.existsSync(path.join(ML_ROOT, 'server.py'))) {
    console.error(`[TC65-ML-ARTIFACT-WINDOW] 找不到 ML 源码根: ${ML_ROOT}`);
    return 1;
  }
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r33-'));
  console.log(`[TC65-ML-ARTIFACT-WINDOW] ml_root=${ML_ROOT}`);
  console.log(`[TC65-ML-ARTIFACT-WINDOW] work_dir=${workDir}`);
  const evidence = { ml_root: ML_ROOT, work_dir: workDir, generated_at: new Date().toISOString() };

  try {
    await scenarioTrainFailureThenColdStart(workDir, evidence);
    await scenarioDataPoolSelfHeal(workDir, evidence);
    await scenarioFailClosed(workDir, evidence, 'S3A', 'ood_detector.pkl',
      (file) => fs.writeFileSync(file, Buffer.from('cognig-r33-tampered-pickle-bytes')));
    await scenarioFailClosed(workDir, evidence, 'S3B', 'model_meta.json',
      (file) => fs.writeFileSync(file, JSON.stringify({ feature_cols: [], target_cols: ['injected'] }), 'utf8'));
    await scenarioNoEmptyResponse(workDir, evidence);
  } finally {
    for (const child of spawned) await stopServer(child);
  }

  const failed = checks.filter((c) => !c.ok);
  const receipt = {
    gate: 'TC65-ML-ARTIFACT-WINDOW',
    result: failed.length === 0 ? 'GREEN' : 'RED',
    total: checks.length,
    failed: failed.length,
    checks,
    evidence,
  };
  const evidenceDir = args['evidence-dir'];
  if (typeof evidenceDir === 'string') {
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.writeFileSync(path.join(evidenceDir, 'v65-r33-ml-artifact-window.json'),
      JSON.stringify(receipt, null, 2), 'utf8');
  }
  console.log(`[TC65-ML-ARTIFACT-WINDOW] ${receipt.result} 通过 ${checks.length - failed.length} / ${checks.length}`);
  if (failed.length) {
    for (const c of failed) console.error(`  · ${c.name} :: ${c.detail}`);
  }
  return failed.length === 0 ? 0 : 1;
}

// 纯 node 脚本也可能被 electron spawn（R6 用 process.execPath）：顶层未捕获异常在
// Electron 下不会结束进程，必须显式落退出码，否则断言失败会挂死整条链而不是落红。
main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error('[TC65-ML-ARTIFACT-WINDOW] 未捕获异常:', err && err.stack ? err.stack : err);
    process.exit(1);
  });
