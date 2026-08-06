'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'service-authorization-ipc.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'service-authorization-ipc 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'service-authorization-ipc.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/service-authorization-ipc')"), '主运行器必须加载 SMC/SMI 领域');
assert.ok(
  /await runServiceAuthorizationIpc\(\{[\s\S]*?R, path, fs, C, section, t, skip, assert, assertEq, licenseSvc,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入授权/IPC 领域依赖',
);

const orderedPrefixes = [
  "section('SMC2 ",
  "section('SMC3 ",
  "section('SMI2 ",
  "section('SMI3 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 SMC/SMI section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取授权 section：' + prefix);
}

for (const injected of [
  'requireFeatureIfLicensed',
  'requireScaleupLicense',
  'requireScaleupToken',
  'promptManagementService',
  'ipcMain.handle',
  'requireAdmin',
  'model:callExternalModel',
  'ml:setPythonPath',
]) {
  assert.ok(domainSource.includes(injected), '授权/IPC 领域必须保留关键契约：' + injected);
}
for (const forbidden of [
  "section('SMS1 ",
  "section('SMS2 ",
  "section('S115 ",
  "section('SM2 ",
  'runMigrationReliability',
]) {
  assert.ok(!domainSource.includes(forbidden), '授权/IPC 领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 service-authorization-ipc contract passed');

