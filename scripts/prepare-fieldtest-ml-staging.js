#!/usr/bin/env node
'use strict';

/**
 * 为**现场功能测试包**准备 ML staging——不是发布产物，配套 `electron-builder-fieldtest.cjs`。
 *
 * 做的事与正式 `ml-release-build.js artifact` 的最后一段同构：把本机冻结出来的侧车摆成打包态布局。
 * R14（2026-09-29）起**不再带模型**：ml_models 保留为空目录，见 scripts/bundled-models-policy.js。
 *
 * 用法：node scripts/prepare-fieldtest-ml-staging.js <staging 绝对路径>
 */

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { assertNoBundledModels } = require('./bundled-models-policy');

const ROOT = path.resolve(__dirname, '..');

function fail(message) {
  console.error(`[fieldtest-ml-staging] ${message}`);
  process.exit(1);
}

const staging = process.argv[2];
if (!staging || !path.isAbsolute(staging)) fail('必须给出 staging 的绝对路径');
if (fs.existsSync(staging)) fail(`staging 目录必须不存在，拒绝混入历史产物：${staging}`);

const sidecarDir = path.join(ROOT, 'ml', 'dist', 'ml_server');
const exeName = process.platform === 'win32' ? 'ml_server.exe' : 'ml_server';
const sidecarExe = path.join(sidecarDir, exeName);
if (!fs.existsSync(sidecarExe)) fail(`未找到冻结产物：${sidecarExe}`);

// 冻结产物比**任何一份 Python 源码**旧 = 打进去的是过时的 ML 服务，而打包态没有源码回退。
//
// V6.7 J39 实测：原来这道闸只比 `ml/server.py`，而训练逻辑住在 `ml/engines/training.py`。
// J36 改的是后者（版本条目回传工件清单），server.py 一个字没动 ⇒ 闸门放行，
// 装机跑出来的训练收据**没有工件清单**，注册闸如实报「训练收据缺少可验证的目标指标」——
// 症状指向收据，根因是侧车过时，中间隔着一整条链，极难归因。
// 改为扫 `ml/` 下全部 .py（跳过 dist/、venv/、__pycache__），取最新 mtime 比。
function newestPythonSource(dir, acc = { path: null, mtimeMs: 0 }) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'dist' || entry.name === '__pycache__' || entry.name.startsWith('.')) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (fs.existsSync(path.join(abs, 'pyvenv.cfg'))) continue;   // venv 不是源码
      newestPythonSource(abs, acc);
    } else if (entry.name.endsWith('.py')) {
      const { mtimeMs } = fs.statSync(abs);
      if (mtimeMs > acc.mtimeMs) { acc.mtimeMs = mtimeMs; acc.path = abs; }
    }
  }
  return acc;
}
const newestPy = newestPythonSource(path.join(ROOT, 'ml'));
const sidecarMtime = fs.statSync(sidecarExe).mtimeMs;
if (newestPy.path && newestPy.mtimeMs > sidecarMtime) {
  fail(`${sidecarExe} 比 ${path.relative(ROOT, newestPy.path)} 旧，先重新冻结（ml_server.spec）再打包`
    + '——打包态没有源码回退，过时侧车会让训练收据缺工件清单，注册闸只会报"收据缺指标"，看不出真因');
}

const stagedSidecar = path.join(staging, 'ml_server');
const stagedModels = path.join(staging, 'ml_models');
fs.mkdirSync(staging, { recursive: true });
fs.cpSync(sidecarDir, stagedSidecar, { recursive: true });
// R14（2026-09-29 负责人裁定）：安装包不带随包模型与数据池——仓库 ml/models 里全是种子合成数据训练的，
// 按 R6/R1 永不上岗、契约已停用，随包的 data_pool 还会被机理发现当成历史数据。
// 打包态布局保留空的 ml_models（bootstrap 植入逻辑与目录约定不变，空目录 = 没有可植入的工艺）。
fs.mkdirSync(stagedModels);
assertNoBundledModels(stagedModels, fail);

// source_date_epoch 仍打印：electron-builder-fieldtest.cjs 以 COGNIG_FIELD_TEST_EPOCH 读它做可复现构建标记。
const sourceDateEpoch = Number.parseInt(
  childProcess.execFileSync('git', ['show', '-s', '--format=%ct', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
  10,
);
if (!Number.isInteger(sourceDateEpoch) || sourceDateEpoch < 0) fail('无法从 git 读到 HEAD 的提交时间');

console.log(`[fieldtest-ml-staging] staging=${staging}`);
console.log('[fieldtest-ml-staging] ml_models 为空：R14 安装包不带随包模型与数据池，装机为零数据态，模型须用本厂数据训练');
console.log(`[fieldtest-ml-staging] source_date_epoch=${sourceDateEpoch}`);
