'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'installation-license-repository.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'installation-license-repository 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'installation-license-repository.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/installation-license-repository')"), '主运行器必须加载 SMS/SMB3 领域');
assert.ok(
  /await runInstallationLicenseRepository\(\{[\s\S]*?R, path, testDir, fs, db, dbMod, C, licenseSvc, taskRepo, recommendRepo,[\s\S]*?section, t, skip, assert, assertEq,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入首装/许可证/Repository 领域依赖',
);

const orderedPrefixes = [
  "section('SMS1 ",
  "section('SMS2 ",
  "section('SMB3 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 SMS/SMB3 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取首装 section：' + prefix);
}

for (const injected of [
  'runV52S1FirstInstallChecks',
  'window.api.demo.status',
  "licenseSvc.getLicenseStatus",
  "requireFeatureIfLicensed('scaleup')",
  'golden-batch-repository',
  'goldenBatchComparisonService.buildDeltaBlock',
  'getFieldValues',
  'getFieldNames',
]) {
  assert.ok(domainSource.includes(injected), '首装/许可证/Repository 领域必须保留关键契约：' + injected);
}
for (const forbidden of [
  "section('SMR2 ",
  "section('SMC2 ",
  "section('SM2 ",
  "section('S115 ",
  'runServiceAuthorizationIpc',
]) {
  assert.ok(!domainSource.includes(forbidden), '首装/许可证/Repository 领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 installation-license-repository contract passed');
