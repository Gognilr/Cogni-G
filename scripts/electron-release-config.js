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

  return {
    ...baseBuild,
    extraResources: [
      {
        from: staging,
        to: 'cognig-ml-release/',
        filter: ['**/*']
      },
      ...retainedResources
    ],
    beforePack: () => {
      verifySource();
    },
    afterPack: context => {
      verifySource();
      const packaged = path.join(path.resolve(context.appOutDir), 'resources', 'cognig-ml-release');
      verifyArtifactManifest({
        root,
        staging: packaged,
        manifest: path.join(packaged, 'ml-artifact.manifest.json')
      });
    }
  };
}

module.exports = { createReleaseConfig, releaseConfigError };
