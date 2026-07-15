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
const python = path.join(mlRoot, '.venv', 'Scripts', 'python.exe');
const electron = path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe');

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

async function main() {
  requireFile(python, 'Python 虚拟环境');
  requireFile(electron, 'Electron 测试运行器');
  requireFile(path.join(repoRoot, 'dist', 'services', 'ml-bridge-service.js'), '构建产物（请先 npm run build）');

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
    mlProcess = spawn(python, ['server.py'], { cwd: mlRoot, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    mlProcess.stdout.on('data', chunk => process.stdout.write(`[Q1 ML] ${chunk}`));
    mlProcess.stderr.on('data', chunk => process.stderr.write(`[Q1 ML] ${chunk}`));

    const health = await waitForHealth(mlProcess, url);
    if (health.model_loaded !== false) throw new Error('空隔离目录意外加载了既有模型');
    if (!fs.existsSync(modelDir)) throw new Error('隔离服务未初始化 ML_MODEL_DIR');
    console.log(`[Q1] 隔离服务健康检查通过（port=${port}，model_loaded=false）`);

    const e2eEnvironment = {
      ...process.env,
      NODE_ENV: 'test',
      COGNIPLANT_TEST_ML_SERVICE_URL: url,
      COGNIPLANT_TEST_CLEANUP: '1',
      COGNIPLANT_TEST_USER_DATA_DIR: userDataDir,
    };
    const result = await new Promise((resolve, reject) => {
      const child = spawn(electron, ['test/ml-e2e.js'], { cwd: repoRoot, env: e2eEnvironment, stdio: 'inherit' });
      child.once('error', reject);
      child.once('exit', code => resolve(code));
    });
    if (result !== 0) throw new Error(`隔离在线矩阵失败，Electron exit=${result}`);
    console.log(`[Q1] 隔离在线矩阵通过（port=${port}）`);
  } finally {
    await stopOwnedProcess(mlProcess);
    fs.rmSync(temporaryDir, { recursive: true, force: true });
    if (fs.existsSync(temporaryDir)) throw new Error(`临时目录清理失败：${temporaryDir}`);
    console.log(`[Q1] 已停止本次启动的隔离服务并删除临时目录（port=${port}）`);
  }
}

main().catch(error => {
  console.error(`[Q1] FAIL: ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
