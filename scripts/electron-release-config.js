'use strict';

const fs = require('fs');
const path = require('path');
const { verifyArtifactManifest } = require('./ml-artifact-manifest');

function releaseConfigError(message) {
  const error = new Error(message);
  error.code = 'ML_RELEASE_CONFIG_ERROR';
  throw error;
}

function assertAbsoluteDirectory(directory, label) {
  if (!directory || !path.isAbsolute(directory)) releaseConfigError(`${label} 必须是绝对路径`);
  let stat;
  try {
    stat = fs.lstatSync(directory);
  } catch (_) {
    releaseConfigError(`${label} 不存在：${directory}`);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) releaseConfigError(`${label} 必须是普通目录`);
  return path.resolve(directory);
}

function createReleaseConfig(options) {
  const root = path.resolve(options.root);
  const staging = assertAbsoluteDirectory(options.staging, 'ML staging');
  const manifest = path.resolve(options.manifest || path.join(staging, 'ml-artifact.manifest.json'));
  if (path.dirname(manifest) !== staging) releaseConfigError('ML manifest 必须位于 staging 根目录');
  const baseBuild = options.baseBuild;
  if (!baseBuild || typeof baseBuild !== 'object' || Array.isArray(baseBuild)) releaseConfigError('electron-builder 基础配置缺失');

  const verifySource = () => verifyArtifactManifest({ root, staging, manifest });
  verifySource();

  const retainedResources = (Array.isArray(baseBuild.extraResources) ? baseBuild.extraResources : [])
    .filter(resource => resource && resource.to !== 'ml_server/' && resource.to !== 'ml_models/');
  if (retainedResources.some(resource => /(?:^|[\\/])ml[\\/](?:dist|models)(?:[\\/]|$)/i.test(String(resource.from || '')))) {
    releaseConfigError('release 配置不得绕过 manifest 读取 ml/dist 或 ml/models');
  }
  // 功能测试包的随包演示语料（`resources/seed-db/` → `seed-db/`，约 190 MB 合成数据）
  // 必须只存在于 `electron-builder-fieldtest.cjs`。这里做对称拦截：本函数原样继承
  // package.json 的 extraResources，谁把那条顺手写进 package.json，正式包就会带着
  // SYNTHETIC_DEMO 数据发出去，而且装机首启会被 seedBundledDatabase() 真的植入。
  if (retainedResources.some(resource =>
    String(resource.to || '').replace(/\\/g, '/').replace(/\/+$/, '') === 'seed-db'
    || /(?:^|[\\/])seed-db(?:[\\/]|$)/i.test(String(resource.from || '')))) {
    releaseConfigError('release 配置不得携带随包演示语料库（seed-db）——它只属于功能测试包');
  }

  const verifyPackaged = context => {
    verifySource();
    const packaged = path.join(path.resolve(context.appOutDir), 'resources', 'cognig-ml-release');
    verifyArtifactManifest({ root, staging: packaged, manifest: path.join(packaged, 'ml-artifact.manifest.json') });
  };

  return {
    ...baseBuild,
    win: {
      ...baseBuild.win,
      // electron-builder decides whether to sign an extra resource using its source path.
      // The sidecar has already been signed and sealed in staging.
      signExts: [
        ...(baseBuild.win?.signExts || []),
        `!${path.join(staging, 'ml_server', 'ml_server.exe')}`
      ],
    },
    extraResources: [
      {
        from: staging,
        to: 'cognig-ml-release/',
        filter: ['**/*']
      },
      ...retainedResources
    ],
    beforePack: verifySource,
    afterPack: verifyPackaged,
    afterSign: verifyPackaged,
  };
}

module.exports = { createReleaseConfig, releaseConfigError };
