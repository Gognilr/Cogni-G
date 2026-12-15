'use strict';

const path = require('path');
const packageJson = require('../package.json');
const { createReleaseConfig } = require('./electron-release-config');

const root = path.resolve(__dirname, '..');
const staging = process.env.COGNIG_ML_ARTIFACT_STAGING;
const manifest = process.env.COGNIG_ML_ARTIFACT_MANIFEST;
const output = process.env.COGNIG_RELEASE_OUTPUT;

if (!staging || !manifest || !output || !path.isAbsolute(output)) {
  throw new Error('正式 electron-builder 只能由 ml-release-build.js 注入已验证的 ML staging');
}

const config = createReleaseConfig({
  root,
  staging,
  manifest,
  baseBuild: {
    ...packageJson.build,
    directories: {
      ...(packageJson.build.directories || {}),
      output
    }
  }
});

// A missing approval pin leaves this optional, restricted reader out of the release entirely.
module.exports = require('./workbook-review-pack.cjs').withWorkbookReview(
  config, packageJson.version, process.env.COGNIG_REVIEW_STAGING,
);
