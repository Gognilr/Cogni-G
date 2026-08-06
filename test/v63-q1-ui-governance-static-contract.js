'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'ui-governance-static.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'ui-governance-static 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'ui-governance-static.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/ui-governance-static')"), '主运行器必须加载 UI 治理静态领域');
assert.ok(
  /await runUiGovernanceStatic\(\{[\s\S]*?R, path, fs, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 UI 治理静态领域依赖',
);

const orderedPrefixes = [
  "section('FEAT01 ",
  "section('PG01 ",
  "section('ACT01 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 UI 治理静态 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取 UI 治理静态 section：' + prefix);
}

for (const injected of [
  'LICENSE_CONFIG.features',
  'featureVisible',
  '_renderCurrentPageInner',
  'ensurePageRuntime',
  'gwAction',
  'data-action',
]) {
  assert.ok(domainSource.includes(injected), 'UI 治理静态领域必须保留关键契约：' + injected);
}

for (const forbidden of [
  "section('MDL01 ",
  "section('SME2 ",
  "section('SMX2 ",
  "section('SMU1 ",
  'runMlSafetyOffline',
]) {
  assert.ok(!domainSource.includes(forbidden), 'UI 治理静态领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 ui-governance-static contract passed');

