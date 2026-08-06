'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'ml-safety-offline.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'ml-safety-offline 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'ml-safety-offline.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/ml-safety-offline')"), '主运行器必须加载 ML 安全离线领域');
assert.ok(
  /await runMlSafetyOffline\(\{[\s\S]*?R, path, fs, db, dbMod, taskRepo, graphRepo, mlBridge, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 ML 安全离线领域依赖',
);

const orderedPrefixes = [
  "section('SP101 ",
  "section('SP102 ",
  "section('SQ6 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 ML 安全离线 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取 ML 安全离线 section：' + prefix);
}

for (const injected of [
  'P1-01',
  'predictEphemeral',
  'getMlModelsDir',
  'resourcesPath',
  'ML_MODEL_DIR',
  'offline-guard.js',
  'spawnSync',
]) {
  assert.ok(domainSource.includes(injected), 'ML 安全离线领域必须保留关键契约：' + injected);
}

for (const forbidden of [
  "section('FEAT01 ",
  "section('SME2 ",
  "section('SMX2 ",
  "section('SMU1 ",
  'runSecurityCredibilityRegression',
]) {
  assert.ok(!domainSource.includes(forbidden), 'ML 安全离线领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 ml-safety-offline contract passed');
