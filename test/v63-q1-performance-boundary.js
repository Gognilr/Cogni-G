'use strict';

/**
 * V6.3 Q1 performance boundary.
 *
 * This is intentionally a small, real dynamic gate rather than a static
 * inventory: it exercises the shipped virtual-list renderer with 100k rows,
 * the existing main-thread worker/recycle gate, the ML HTTP service under
 * concurrent health probes and a real service restart, and the production
 * reverse-inference cancellation state machine.
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const evidencePath = path.resolve(
  ROOT,
  process.env.COGNIG_Q1_PERFORMANCE_EVIDENCE || '.ci-evidence/q1-performance-boundary.json',
);
const startedAt = new Date();
const startedNs = process.hrtime.bigint();
let phase = 'preflight';

function writeEvidence(status, decision, reasonCode, detail, checks) {
  const evidence = {
    schema: 'cognig-q1-performance-boundary-v1',
    gate: 'q1_performance_boundary',
    gate_status: status,
    decision,
    reason_code: reasonCode,
    phase,
    started_at: startedAt.toISOString(),
    finished_at: new Date().toISOString(),
    duration_ms: Number((process.hrtime.bigint() - startedNs) / 1000000n),
    git_commit: process.env.GITHUB_SHA || null,
    runner: { os: process.platform, arch: process.arch, node: process.version },
    detail,
    checks,
  };
  fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
  fs.writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  console.log(`[Q1_PERF_GATE] ${JSON.stringify(evidence)}`);
  return evidence;
}

function allocatePort() {
  return new Promise((resolve, reject) => {
    const server = require('net').createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('无法分配临时端口'));
      server.close(error => (error ? reject(error) : resolve(address.port)));
    });
  });
}

function httpJson(port, route, { method = 'GET', token = '', body = null, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const request = http.request({
      host: '127.0.0.1', port, path: route, method,
      headers: {
        ...(token ? { 'X-ML-Token': token } : {}),
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
      },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch (_) { /* evidence below */ }
        resolve({ status: response.statusCode || 0, body: parsed, raw });
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error(`HTTP ${route} timeout`)));
    request.on('error', reject);
    if (payload) request.write(payload);
    request.end();
  });
}

function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function waitHealthy(child, port, token, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'health 未返回';
  while (Date.now() < deadline) {
    if (child.spawnError) throw child.spawnError;
    if (child.exitCode !== null) throw new Error(`ML 服务提前退出 exit=${child.exitCode}`);
    try {
      const result = await httpJson(port, '/health', { token, timeoutMs: 2000 });
      if (result.status === 200 && result.body && result.body.status === 'ok') return result.body;
      lastError = `status=${result.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await wait(250);
  }
  throw new Error(`ML 健康检查超时：${lastError}`);
}

async function terminate(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
  } else {
    child.kill('SIGTERM');
  }
  const deadline = Date.now() + 10000;
  while (child.exitCode === null && Date.now() < deadline) await wait(50);
}

function startMl(python, port, modelDir, token) {
  const child = spawn(python, [path.join(ROOT, 'ml', 'server.py')], {
    cwd: path.join(ROOT, 'ml'),
    env: { ...process.env, ML_PORT: String(port), ML_MODEL_DIR: modelDir, ML_AUTH_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.resume();
  child.stderr.resume();
  child.spawnError = null;
  child.once('error', error => { child.spawnError = error; });
  return child;
}

async function rendererLongSequence() {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(String(error && error.message || error)));
    // The renderer source is loaded outside Electron for this isolated timing
    // probe.  Supply a fail-closed, promise-returning API shim so unrelated
    // startup status polls do not become page errors and contaminate the
    // renderer timing measurement; the production renderer code itself is
    // still the code under test.
    await page.addInitScript(() => {
      const makeApi = () => {
        const callable = () => Promise.resolve({ ok: true, data: [], items: [], status: 'offline' });
        return new Proxy(callable, {
          get(target, property) {
            if (property === 'then') return undefined;
            return makeApi();
          },
          apply() { return Promise.resolve({ ok: true, data: [], items: [], status: 'offline' }); },
        });
      };
      window.api = makeApi();
    });
    await page.goto(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'index.html')).href, {
      waitUntil: 'domcontentloaded', timeout: 30000,
    });
    const result = await page.evaluate(async () => {
      if (typeof window.renderVirtualList !== 'function') throw new Error('renderer virtual-list API 未加载');
      const container = document.createElement('div');
      container.style.cssText = 'height:400px;width:760px;overflow:auto;position:fixed;left:-10000px;top:-10000px';
      document.body.appendChild(container);
      const data = Array.from({ length: 100000 }, (_, index) => ({ index }));
      const started = performance.now();
      window.renderVirtualList(container, data, 24, (item, index) => `<span>${item.index}:${index}</span>`);
      await new Promise(resolve => requestAnimationFrame(resolve));
      const inner = container.firstElementChild;
      const initialCount = inner ? inner.childElementCount : 0;
      const totalHeight = inner ? inner.style.height : '';
      let heartbeat = 0;
      const timer = setInterval(() => { heartbeat += 1; }, 1);
      const scrollStarted = performance.now();
      for (let i = 0; i < 200; i += 1) {
        container.scrollTop = i * 24;
        container.dispatchEvent(new Event('scroll'));
      }
      await new Promise(resolve => setTimeout(resolve, 20));
      clearInterval(timer);
      return {
        initialCount,
        totalHeight,
        scrollMs: Number((performance.now() - scrollStarted).toFixed(2)),
        heartbeat,
        setupMs: Number((performance.now() - started).toFixed(2)),
      };
    });
    assert(result.initialCount > 0 && result.initialCount < 100, `虚拟列表必须窗口化，实际节点=${result.initialCount}`);
    const totalHeight = Number.parseFloat(result.totalHeight);
    assert(Number.isFinite(totalHeight) && totalHeight === 2_400_000, `100k 行总高度不正确：${result.totalHeight}`);
    assert(result.heartbeat > 0, '长序列滚动期间主线程 heartbeat 未恢复');
    assert(result.scrollMs < 2000, `200 次长序列滚动超时：${result.scrollMs}ms`);
    assert.strictEqual(pageErrors.length, 0, `renderer 长序列页面启动出现错误：${pageErrors.slice(0, 5).join('；')}`);
    return { ...result, pageErrors: pageErrors.slice(0, 5) };
  } finally {
    await browser.close();
  }
}

async function main() {
  const checks = {};
  let mlChild = null;
  let secondMlChild = null;
  let tempDir = null;
  try {
    phase = 'preflight';
    const python = process.env.COGNIG_TEST_ML_PYTHON
      ? path.resolve(process.env.COGNIG_TEST_ML_PYTHON)
      : path.join(ROOT, 'ml', '.venv', 'Scripts', 'python.exe');
    const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
    if (!fs.existsSync(python)) throw Object.assign(new Error(`Python 运行时不存在：${python}`), { blocked: true });
    if (!fs.existsSync(electron)) throw Object.assign(new Error(`Electron 运行时不存在：${electron}`), { blocked: true });
    const playwright = require.resolve('playwright');
    if (!playwright) throw Object.assign(new Error('Playwright 运行时不存在'), { blocked: true });

    phase = 'renderer_long_sequence';
    checks.renderer = await rendererLongSequence();

    phase = 'main_thread_boundary';
    const mainThread = spawnSync(electron, ['--no-sandbox', path.join(ROOT, 'test', 'rc-main-thread-boundary.js')], {
      cwd: ROOT, encoding: 'utf8', timeout: 120000, windowsHide: true,
    });
    checks.main_thread = { exit: mainThread.status, signal: mainThread.signal, tail: `${mainThread.stdout || ''}`.slice(-1200) };
    if (mainThread.error) throw mainThread.error;
    if (mainThread.status !== 0) throw new Error(`主线程边界门失败 exit=${mainThread.status}`);

    phase = 'ml_concurrency_cancel_recovery';
    const pythonFixture = spawnSync(python, [path.join(ROOT, 'test', 'v63-q1-ml-concurrency.py')], {
      cwd: path.join(ROOT, 'ml'), encoding: 'utf8', timeout: 30000, windowsHide: true,
    });
    checks.ml_state_machine = { exit: pythonFixture.status, stdout: `${pythonFixture.stdout || ''}`.slice(-1200) };
    if (pythonFixture.error) throw pythonFixture.error;
    if (pythonFixture.status !== 0) throw new Error(`ML 并发/取消/恢复状态机失败 exit=${pythonFixture.status}`);

    const port = await allocatePort();
    const token = `q1-perf-${Date.now()}`;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-q1-perf-'));
    mlChild = startMl(python, port, tempDir, token);
    await waitHealthy(mlChild, port, token);
    const started = performance.now();
    const concurrent = await Promise.all(Array.from({ length: 24 }, () => httpJson(port, '/health', { token })));
    const elapsed = Number((performance.now() - started).toFixed(2));
    assert(concurrent.every(item => item.status === 200 && item.body && item.body.status === 'ok'), '并发健康检查必须全部成功');
    checks.ml_concurrency = { requests: concurrent.length, elapsed_ms: elapsed };
    await terminate(mlChild);
    mlChild = null;
    await wait(150);

    secondMlChild = startMl(python, port, tempDir, token);
    const recoveredHealth = await waitHealthy(secondMlChild, port, token);
    checks.ml_recovery = { status: recoveredHealth.status, service_state: recoveredHealth.service_state || null };
    await terminate(secondMlChild);
    secondMlChild = null;

    phase = 'complete';
    writeEvidence('PASSED', 'GO', 'Q1_PERFORMANCE_BOUNDARY_VERIFIED', null, checks);
    return 0;
  } catch (error) {
    const blocked = Boolean(error && error.blocked);
    const message = error && error.stack ? error.stack : String(error);
    writeEvidence(blocked ? 'BLOCKED' : 'FAILED', 'NO_GO', blocked ? 'Q1_PERFORMANCE_BOUNDARY_BLOCKED' : 'Q1_PERFORMANCE_BOUNDARY_FAILED', message, checks);
    return blocked ? 2 : 1;
  } finally {
    await terminate(mlChild);
    await terminate(secondMlChild);
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().then(code => { process.exitCode = code; }).catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
