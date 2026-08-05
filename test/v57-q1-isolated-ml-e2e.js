'use strict';
/**
 * Q1：隔离 ML 在线矩阵运行器。
 *
 * - 不探测、不停止、不连接既有 17765 服务；
 * - 新建临时 ML_MODEL_DIR 与随机本机端口；
 * - 通过 NODE_ENV=test + COGNIPLANT_TEST_ML_SERVICE_URL 仅让本次 Electron
 *   子进程指向该临时服务；
 * - 无论矩阵成功与否，均终止自己启动的子进程并删除临时目录。
 *
 * 运行前需先 npm run build；运行：node test/v57-q1-isolated-ml-e2e.js
 */
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const repoRoot = path.resolve(__dirname, '..');
const mlRoot = path.join(repoRoot, 'ml');
const python = process.env.COGNIG_TEST_ML_PYTHON
  ? path.resolve(process.env.COGNIG_TEST_ML_PYTHON)
  : path.join(mlRoot, '.venv', 'Scripts', 'python.exe');
const electron = path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
const evidencePath = (process.env.COGNIG_ONLINE_ML_GATE_EVIDENCE || '').trim();
const gateStartedAt = new Date();
const gateStartedNs = process.hrtime.bigint();
let gatePhase = 'preflight';

function writeGateEvidence(gateStatus, decision, reasonCode, detail = null) {
  const evidence = {
    schema: 'cognig-online-ml-gate-v1',
    gate: 'online_ml',
    gate_status: gateStatus,
    decision,
    reason_code: reasonCode,
    phase: gatePhase,
    started_at: gateStartedAt.toISOString(),
    finished_at: new Date().toISOString(),
    duration_ms: Number((process.hrtime.bigint() - gateStartedNs) / 1000000n),
    git_commit: process.env.GITHUB_SHA || null,
    runner: { os: process.platform, arch: process.arch, node: process.version },
    detail,
  };
  const serialized = `${JSON.stringify(evidence, null, 2)}\n`;
  if (evidencePath) {
    const resolved = path.resolve(repoRoot, evidencePath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, serialized, 'utf8');
  }
  console.log(`[Q1_GATE] ${JSON.stringify(evidence)}`);
}

function requireFile(filePath, label) {
  if (!fs.existsSync(filePath)) throw new Error(`${label}不存在：${filePath}`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('无法分配本机临时端口'));
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function waitForHealth(child, url) {
  const deadline = Date.now() + 45000;
  let lastError = '服务未响应';
  while (Date.now() < deadline) {
    if (child.spawnError) throw new Error(`隔离 ML 服务无法启动：${child.spawnError.message}`);
    if (child.exitCode !== null) throw new Error(`隔离 ML 服务提前退出，exit=${child.exitCode}`);
    try {
      const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
      const body = await response.json();
      if (response.ok && body.status === 'ok') return body;
      lastError = `health=${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(250);
  }
  throw new Error(`隔离 ML 服务 45 秒内未就绪：${lastError}`);
}

function runElectronTest(script, environment) {
  return new Promise((resolve, reject) => {
    const child = spawn(electron, ['--disable-gpu', '--no-sandbox', script], {
      cwd: repoRoot,
      env: environment,
      stdio: 'inherit'
    });
    child.once('error', reject);
    child.once('exit', code => resolve(code));
  });
}

async function waitForSettledReadiness(child, url) {
  const deadline = Date.now() + 240000;
  let last = null;
  while (Date.now() < deadline) {
    if (child.spawnError) throw new Error(`隔离 ML 服务无法启动：${child.spawnError.message}`);
    if (child.exitCode !== null) throw new Error(`隔离 ML 服务提前退出，exit=${child.exitCode}`);
    try {
      const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
      last = await response.json();
      if (response.ok && (last.service_state === 'ready' || last.service_state === 'degraded' || last.service_state === 'failed')) {
        return last;
      }
    } catch (error) {
      last = { error: error instanceof Error ? error.message : String(error) };
    }
    await sleep(1000);
  }
  throw new Error(`隔离 ML 服务 240 秒内未完成预热：${JSON.stringify(last)}`);
}

function waitForExit(child, timeoutMs) {
  return new Promise(resolve => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    const timer = setTimeout(() => resolve(null), timeoutMs);
    child.once('exit', code => { clearTimeout(timer); resolve(code); });
  });
}

async function stopOwnedProcess(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  if (await waitForExit(child, 8000) === null) {
    child.kill('SIGKILL');
    await waitForExit(child, 8000);
  }
}

async function runColdStartProbe(attempt) {
  const temporaryDir = fs.mkdtempSync(path.join(os.tmpdir(), `cogni-g-q1-cold-${attempt}-`));
  const modelDir = path.join(temporaryDir, 'models');
  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}`;
  const environment = {
    ...process.env,
    ML_MODEL_DIR: modelDir,
    ML_PORT: String(port),
    ML_AUTH_TOKEN: '',
  };
  delete environment.ML_PARENT_PID;

  let child;
  try {
    gatePhase = `cold_start_${attempt}_spawn`;
    child = spawn(python, ['server.py'], { cwd: mlRoot, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    child.once('error', error => { child.spawnError = error; });
    child.stdout.on('data', chunk => process.stdout.write(`[Q1 cold ${attempt}] ${chunk}`));
    child.stderr.on('data', chunk => process.stderr.write(`[Q1 cold ${attempt}] ${chunk}`));
    gatePhase = `cold_start_${attempt}_health`;
    await waitForHealth(child, url);

    // warming 查询并发门：即使预热恰好已经完成，24 个状态查询也必须快速返回，
    // 不得排队等待某个持锁重型 import。
    const queryStarted = Date.now();
    const responses = await Promise.all(Array.from({ length: 24 }, () => fetch(`${url}/train_status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(2000),
    }).then(response => response.json())));
    const queryElapsed = Date.now() - queryStarted;
    if (queryElapsed >= 2000) throw new Error(`并发 train_status 查询耗时过长：${queryElapsed}ms`);
    for (const response of responses) {
      if (!['alive', 'warming', 'ready', 'degraded'].includes(response.service_state)) {
        throw new Error(`非法冷启动状态：${JSON.stringify(response)}`);
      }
    }

    gatePhase = `cold_start_${attempt}_readiness`;
    const settled = await waitForSettledReadiness(child, url);
    if (settled.service_state === 'failed') {
      throw new Error(`冷启动预热失败：${settled.readiness_code} ${settled.readiness_message}`);
    }
    if (settled.ml_available !== true) {
      throw new Error(`冷启动依赖未就绪：${JSON.stringify(settled)}`);
    }
    if (settled.model_loaded !== false || settled.readiness_code !== 'MODEL_NOT_LOADED') {
      throw new Error(`空模型目录应稳定降级为 MODEL_NOT_LOADED：${JSON.stringify(settled)}`);
    }
    console.log(`[Q1] 冷启动 ${attempt}/3 通过（并发状态查询 ${queryElapsed}ms，state=${settled.service_state}）`);
  } finally {
    await stopOwnedProcess(child);
    fs.rmSync(temporaryDir, { recursive: true, force: true });
    if (fs.existsSync(temporaryDir)) throw new Error(`冷启动临时目录清理失败：${temporaryDir}`);
  }
}

async function main() {
  gatePhase = 'preflight';
  requireFile(python, 'Python 虚拟环境');
  requireFile(electron, 'Electron 测试运行器');
  requireFile(path.join(repoRoot, 'dist', 'services', 'ml-bridge-service.js'), '构建产物（请先 npm run build）');

  // 发布门固定做三次全新 Python 进程/空模型目录冷启动；前两次只验预热与清理，
  // 第三次继续执行完整 train → predict 在线矩阵，避免把训练成本无意义放大三倍。
  await runColdStartProbe(1);
  await runColdStartProbe(2);

  const temporaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-g-q1-online-'));
  const modelDir = path.join(temporaryDir, 'models');
  const userDataDir = path.join(temporaryDir, 'electron-user-data');
  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}`;
  const environment = {
    ...process.env,
    ML_MODEL_DIR: modelDir,
    ML_PORT: String(port),
    ML_AUTH_TOKEN: '',
  };
  delete environment.ML_PARENT_PID;

  let mlProcess;
  try {
    console.log(`[Q1] 启动隔离 ML 服务：${url}`);
    console.log(`[Q1] 隔离模型目录：${modelDir}`);
    gatePhase = 'online_service_spawn';
    mlProcess = spawn(python, ['server.py'], { cwd: mlRoot, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    mlProcess.once('error', error => { mlProcess.spawnError = error; });
    mlProcess.stdout.on('data', chunk => process.stdout.write(`[Q1 ML] ${chunk}`));
    mlProcess.stderr.on('data', chunk => process.stderr.write(`[Q1 ML] ${chunk}`));

    gatePhase = 'online_service_health';
    const health = await waitForHealth(mlProcess, url);
    if (health.model_loaded !== false) throw new Error('空隔离目录意外加载了既有模型');
    if (!fs.existsSync(modelDir)) throw new Error('隔离服务未初始化 ML_MODEL_DIR');
    gatePhase = 'online_service_readiness';
    const settled = await waitForSettledReadiness(mlProcess, url);
    if (settled.service_state === 'failed' || settled.ml_available !== true) {
      throw new Error(`第三次冷启动预热失败：${JSON.stringify(settled)}`);
    }
    if (settled.readiness_code !== 'MODEL_NOT_LOADED') {
      throw new Error(`第三次空模型冷启动状态异常：${JSON.stringify(settled)}`);
    }
    console.log(`[Q1] 冷启动 3/3 通过（port=${port}，state=${settled.service_state}）`);

    const e2eEnvironment = {
      ...process.env,
      NODE_ENV: 'test',
      COGNIPLANT_TEST_ML_SERVICE_URL: url,
      COGNIPLANT_TEST_CLEANUP: '1',
      COGNIPLANT_TEST_USER_DATA_DIR: userDataDir,
    };
    // Windows 远程/无头会话可能无法创建 Chromium GPU 进程；参数只用于测试子进程。
    gatePhase = 'isolated_ml_matrix';
    const result = await runElectronTest('test/ml-e2e.js', e2eEnvironment);
    if (result !== 0) throw new Error(`隔离在线矩阵失败，Electron exit=${result}`);
    console.log(`[Q1] 隔离在线矩阵通过（port=${port}）`);

    // 默认 verify 的离线 skip 保持兼容；只有本显式在线门把主回归中的
    // "ml_server 离线"升级为失败，证明原 19 个 ML 段没有被 warning/skip 吞掉。
    gatePhase = 'strict_online_main_regression';
    const regressionResult = await runElectronTest('test/run-tests.js', {
      ...e2eEnvironment,
      COGNIG_REQUIRE_ONLINE_ML: '1',
    });
    if (regressionResult !== 0) {
      throw new Error(`显式在线主回归失败，Electron exit=${regressionResult}`);
    }
    console.log('[Q1] 显式在线主回归通过（ML 离线 skip 严格模式）');
  } finally {
    await stopOwnedProcess(mlProcess);
    fs.rmSync(temporaryDir, { recursive: true, force: true });
    if (fs.existsSync(temporaryDir)) throw new Error(`临时目录清理失败：${temporaryDir}`);
    console.log(`[Q1] 已停止本次启动的隔离服务并删除临时目录（port=${port}）`);
  }
  gatePhase = 'complete';
  writeGateEvidence('PASSED', 'GO', 'ONLINE_ML_VERIFIED');
}

main().catch(error => {
  const detail = error instanceof Error ? error.message : String(error);
  const blockedPhase = gatePhase === 'preflight' || /(?:^|_)(?:spawn|health|readiness)$/.test(gatePhase);
  if (blockedPhase) {
    writeGateEvidence('BLOCKED', 'NO_GO', 'ONLINE_ML_GATE_BLOCKED', detail);
  } else {
    writeGateEvidence('FAILED', 'NO_GO', 'ONLINE_ML_GATE_FAILED', detail);
  }
  console.error(`[Q1] FAIL: ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
