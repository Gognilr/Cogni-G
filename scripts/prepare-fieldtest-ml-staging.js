#!/usr/bin/env node
'use strict';

/**
 * 为**现场功能测试包**准备 ML staging——不是发布产物，配套 `electron-builder-fieldtest.cjs`。
 *
 * 做的事与正式 `ml-release-build.js artifact` 的最后一段同构：把本机冻结出来的侧车和模型
 * 摆成打包态布局，并**在 staging 上重新生成信任清单**。
 *
 * 为什么必须重新生成而不是照搬 `ml/models` 里现成的那几份：实测仓库里
 * `needle_coke` 的清单只登记了 2 个文件（目录里有十几个 `.pkl`），`fcc` / `alkylation`
 * 压根没有清单。而 `ml/engines/safe_artifact_loader.py` 是**按清单白名单 fail-closed**
 * 加载的——照搬的后果是"ML 服务起来了，但一加载模型就拒绝"，在目标机器上极难归因。
 *
 * 与正式路径的差别（必须如实知道）：正式路径的清单绑定 HEAD commit 的 `SOURCE_DATE_EPOCH`
 * 并由 `ml-artifact.manifest.json` 逐文件复验，用于**可复现构建与供应链证明**；这里生成的
 * 清单只保证"加载器能按哈希白名单校验这批文件"，**不构成 provenance**。
 *
 * 用法：node scripts/prepare-fieldtest-ml-staging.js <staging 绝对路径>
 */

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { generateTrustManifests, verifyTrustManifests } = require('./generate-ml-trust-manifests');
const { SYNTHETIC_PROCESS_DIR_RE, listSyntheticProcessDirs, purgeSyntheticProcessDirs } = require('./synthetic-model-dirs');

const ROOT = path.resolve(__dirname, '..');
const TRUST_MANIFEST_NAME = 'cognig-ml-trust-manifest.v1.json';

function fail(message) {
  console.error(`[fieldtest-ml-staging] ${message}`);
  process.exit(1);
}

const staging = process.argv[2];
if (!staging || !path.isAbsolute(staging)) fail('必须给出 staging 的绝对路径');
if (fs.existsSync(staging)) fail(`staging 目录必须不存在，拒绝混入历史产物：${staging}`);

const sidecarDir = path.join(ROOT, 'ml', 'dist', 'ml_server');
const modelsDir = path.join(ROOT, 'ml', 'models');
const exeName = process.platform === 'win32' ? 'ml_server.exe' : 'ml_server';
const sidecarExe = path.join(sidecarDir, exeName);
if (!fs.existsSync(sidecarExe)) fail(`未找到冻结产物：${sidecarExe}`);
if (!fs.existsSync(modelsDir)) fail(`未找到模型目录：${modelsDir}`);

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
fs.cpSync(modelsDir, stagedModels, { recursive: true });

// V6.6 R63：把测试残留工艺目录挡在包外。
// 在线 ML 的门（S64 / S120 / p6iso / SGX6 / SMT1 等）按 `<用例码>_<13 位时间戳>` 建合成工艺，
// 侧车会在 `ml/models/` 下给每个建目录；测试结束调的是 `clearMLData()`——它清数据不删目录，
// 于是目录连同 `version_snapshots/1.json` 一起留在开发机上。`.gitignore` 早已把这类目录
// 排除在版本控制外（见其 `ml/models/*_<13位>/` 规则），但**打包这一侧从来没有对应的过滤**，
// 于是 2026-09-10 那次出包实测把 252 个测试目录、其中两个**带真实模型资产**
// （`p6iso_a_…552796` / `p6iso_b_…552796`）一并打进了现场包，还登记进了信任清单。
// 判据与 `.gitignore` 同源（13 位毫秒时间戳后缀），剔除发生在 staging 副本上，不动仓库。
// 判据来自 scripts/synthetic-model-dirs.js（与 .gitignore 同一条约定），本文件不再写第二份。
const purged = purgeSyntheticProcessDirs(stagedModels);

// 生成器不覆盖既有清单（'wx'），而 staging 是从仓库拷来的、可能已带一份**覆盖不全**的旧清单。
// 先清掉再重新生成——否则会出现"生成成功但登记的还是那 2 个文件"的假绿。
let removed = 0;
for (const entry of fs.readdirSync(stagedModels, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const stale = path.join(stagedModels, entry.name, TRUST_MANIFEST_NAME);
  if (fs.existsSync(stale)) { fs.rmSync(stale); removed += 1; }
}

const sourceDateEpoch = Number.parseInt(
  childProcess.execFileSync('git', ['show', '-s', '--format=%ct', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
  10,
);
if (!Number.isInteger(sourceDateEpoch) || sourceDateEpoch < 0) fail('无法从 git 读到 HEAD 的提交时间');

generateTrustManifests({ modelsRoot: stagedModels, sourceDateEpoch });
verifyTrustManifests({ modelsRoot: stagedModels, sourceDateEpoch });

// 逐个工艺打印登记文件数：只说"生成成功"看不出"清单是不是又只登记了 2 个文件"。
// 判据与生成器同口径——只有真的带 `.pkl` / `.joblib` 的目录才该有清单，
// 空目录或只放了 `data_pool.json` 的目录**不得**携带清单（生成器会硬失败）。
const withModels = [];
const withoutModels = [];
for (const entry of fs.readdirSync(stagedModels, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = path.join(stagedModels, entry.name);
  const files = fs.readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(f => f.isFile() && f.name !== TRUST_MANIFEST_NAME);
  const hasModel = files.some(f => ['.pkl', '.joblib'].includes(path.extname(f.name).toLowerCase()));
  const manifestPath = path.join(dir, TRUST_MANIFEST_NAME);
  if (!hasModel) {
    if (fs.existsSync(manifestPath)) fail(`工艺 ${entry.name} 无模型资产却带着信任清单`);
    withoutModels.push(entry.name);
    continue;
  }
  if (!fs.existsSync(manifestPath)) fail(`工艺 ${entry.name} 有模型却未生成信任清单`);
  const listed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).files.length;
  if (listed !== files.length) {
    fail(`工艺 ${entry.name} 清单登记 ${listed} 个文件，磁盘上有 ${files.length} 个——未登记的文件加载时会被 fail-closed 拒绝`);
  }
  withModels.push(`${entry.name}=${listed}`);
}
if (withModels.length === 0) fail('staging 里没有任何带模型资产的工艺目录，打出来的包 ML 是空的');

console.log(`[fieldtest-ml-staging] staging=${staging}`);
if (purged.length > 0) {
  console.log(`[fieldtest-ml-staging] 已剔除 ${purged.length} 个测试残留工艺目录（未进包）：${purged.slice(0, 5).join('、')}${purged.length > 5 ? ` … 等 ${purged.length} 个` : ''}`);
}
// 剔除必须彻底：留一个都会带着自己的信任清单进包，被现场读成"随包支持这个工艺"。
const leftover = listSyntheticProcessDirs(stagedModels);
if (leftover.length > 0) fail(`测试残留工艺目录仍在 staging 里：${leftover.join('、')}`);
console.log(`[fieldtest-ml-staging] 清理旧清单 ${removed} 份，重新生成并复验通过：${withModels.join(' ')}`);
if (withoutModels.length > 0) {
  // 如实报出来，避免"包里有 fcc 目录"被误读成"fcc 模型已随包"。
  console.log(`[fieldtest-ml-staging] ⚠ 以下工艺目录里没有模型资产，随包但不可预测：${withoutModels.join('、')}`);
}
console.log(`[fieldtest-ml-staging] source_date_epoch=${sourceDateEpoch}（仅用于清单可复现，不构成 provenance）`);
