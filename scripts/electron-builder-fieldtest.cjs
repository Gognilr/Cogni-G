'use strict';

/**
 * **现场功能测试包**的 electron-builder 配置——**不是发布配置，永远不要用它出正式包**。
 *
 * 与 `electron-builder-release.cjs` 的区别，以及为什么要单独存在：
 *
 * - 正式配置只消费 `ml-release-build.js` 注入的、经 `ml-artifact.manifest.json` 逐文件
 *   验证过的 staging，并**明令禁止**任何 `extraResources` 直接读 `ml/dist` / `ml/models`
 *   （见 `electron-release-config.js` 的 `releaseConfigError('release 配置不得绕过 manifest…')`）。
 *   那道闸是为了防止正式包混进未经验证的本地产物，**本文件不碰它、也不放宽它**。
 * - 但正式路径还要求「完全 clean 的 commit」+「受控离线 wheelhouse」，这在需要拿一个包
 *   去另一台无 Python 的机器做功能验证时并不成立——而那件事本身是正当的。
 *
 * 本配置只消费 `prepare-fieldtest-ml-staging.js` 摆好的 staging（侧车 + 模型 + **重新生成
 * 并复验过的**信任清单），产出一个**未签名、无 provenance、无 SBOM 绑定**的功能测试包。
 * 对应的四轴事实：可用于验证功能，**发布轴仍为 No-Go**。
 *
 * 必须显式设 `COGNIG_FIELD_TEST_BUILD=1` 才生效——防的不是攻击者，是三个月后
 * 有人顺手 `--config scripts/electron-builder-fieldtest.cjs` 就把产物当发布包发出去。
 */

const fs = require('fs');
const path = require('path');
const packageJson = require('../package.json');
const { assertNoBundledModels } = require('./bundled-models-policy');
const { validateFieldTestSeedDb } = require('./validate-fieldtest-seed-db.cjs');

if (process.env.COGNIG_FIELD_TEST_BUILD !== '1') {
  throw new Error(
    '拒绝构建：本配置只产出**未签名的现场功能测试包**，不是发布产物。'
    + '确认用途后设 COGNIG_FIELD_TEST_BUILD=1 再运行；正式发布请走 npm run verify:release。',
  );
}

const staging = process.env.COGNIG_FIELD_TEST_STAGING;
if (!staging || !path.isAbsolute(staging)) {
  throw new Error('COGNIG_FIELD_TEST_STAGING 必须是 prepare-fieldtest-ml-staging.js 产出的绝对路径');
}

const exeName = process.platform === 'win32' ? 'ml_server.exe' : 'ml_server';
const sidecarExe = path.join(staging, 'ml_server', exeName);
const stagedModels = path.join(staging, 'ml_models');
if (!fs.existsSync(sidecarExe)) throw new Error(`staging 里没有 ML 侧车：${sidecarExe}`);
if (!fs.existsSync(stagedModels)) throw new Error(`staging 里没有模型目录：${stagedModels}`);

// R14（2026-09-29）：安装包不带随包模型与数据池。staging 是外部传进来的目录，配置不信任调用方，
// 打包前再验一次 ml_models 为空（与 prepare 脚本共用 scripts/bundled-models-policy.js 的唯一判据）。
assertNoBundledModels(stagedModels);
// COGNIG_FIELD_TEST_EPOCH 仍须提供：它是 prepare 脚本打印的 HEAD 提交时间，用作可复现构建标记。
const sourceDateEpoch = Number.parseInt(process.env.COGNIG_FIELD_TEST_EPOCH || '', 10);
if (!Number.isInteger(sourceDateEpoch) || sourceDateEpoch < 0) {
  throw new Error('COGNIG_FIELD_TEST_EPOCH 必须与 prepare 脚本打印的 source_date_epoch 一致');
}

// 随包演示语料库（可选）：给出 COGNIG_FIELD_TEST_SEED_DB 时把它打进 `resources/seed-db/`，
// 由 `bootstrap.ts` 的 `seedBundledDatabase()` 在目标机**首次**启动时植入。
//
// ⚠ 这条**只能**长在本文件里，绝不可写进 `package.json` 的 `build.extraResources`：
//   `electron-release-config.js` 会原样继承 package.json 的 extraResources（它只过滤
//   ml_server/ml_models 两项），一旦写进去，**正式发布包会连同 189 MB 合成演示数据一起发出去**。
//   `electron-release-config.js` 侧另有一道对称的 fail-closed 闸挡住这种回归。
const seedDbEntries = [];
const seedDbDir = process.env.COGNIG_FIELD_TEST_SEED_DB;
if (seedDbDir) {
  if (!path.isAbsolute(seedDbDir)) throw new Error('COGNIG_FIELD_TEST_SEED_DB 必须是绝对路径');
  const mainDb = path.join(seedDbDir, 'chemical-decision.db');
  if (!fs.existsSync(mainDb)) throw new Error(`随包语料目录里没有主库：${mainDb}`);
  // J84：field-test seed DB 是一次性安装态基线，不能携带旧库的 active runtime
  // profile，也不能把内置演示样本落成 LEGACY_EXISTING。验证必须在出包配置阶段
  // fail-closed，不能等安装后再由 Stage9 才发现。
  validateFieldTestSeedDb(mainDb);
  seedDbEntries.push({ from: seedDbDir, to: 'seed-db/', filter: ['**/*.db'] });
}

module.exports = {
  ...packageJson.build,
  extraResources: [
    // 与 `getMlBundlePath()` / `seedBundledMlModels()` 期望的打包态布局逐字对齐：
    //   resources/cognig-ml-release/ml_server/ml_server.exe（+ _internal/）
    //   resources/cognig-ml-release/ml_models/<process_code>/…
    { from: staging, to: 'cognig-ml-release/', filter: ['**/*'] },
    ...seedDbEntries,
    ...(Array.isArray(packageJson.build.extraResources) ? packageJson.build.extraResources : []),
  ],
};
