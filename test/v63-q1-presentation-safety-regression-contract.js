'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'presentation-safety-regression.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'presentation-safety-regression 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'presentation-safety-regression.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/presentation-safety-regression')"), '主运行器必须加载展示安全回归领域');
assert.ok(
  /await runPresentationSafetyRegression\(\{[\s\S]*?R, path, fs, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入展示安全回归领域依赖',
);

const orderedPrefixes = [
  "section('MDL01 ",
  "section('I18N-SRV01 ",
  "section('V59-UX02 ",
  "section('V59-SAFE ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序展示安全 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取展示安全 section：' + prefix);
}

for (const injected of [
  'showModal',
  'createWarnCollector',
  'warning_items',
  'normalizeProviderEndpoint',
  'sandbox-mode.ts',
  'provider protocol adapter',
  'COGNIPLANT_TEST_ML_SERVICE_URL',
]) {
  assert.ok(domainSource.includes(injected), '展示安全回归领域必须保留关键契约：' + injected);
}

for (const forbidden of [
  "section('SQW2 ",
  "section('SME2 ",
  "section('SMX2 ",
  "section('SMU1 ",
  'runUiGovernanceStatic',
]) {
  assert.ok(!domainSource.includes(forbidden), '展示安全回归领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 presentation-safety-regression contract passed');
