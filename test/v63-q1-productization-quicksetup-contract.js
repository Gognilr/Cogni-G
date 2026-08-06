'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'productization-quicksetup.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'productization-quicksetup 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'productization-quicksetup.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/productization-quicksetup')"), '主运行器必须加载 S115/S117 领域');
assert.ok(
  /await runProductizationQuicksetup\(\{[\s\S]*?R, path, fs, db, section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入产品化聚合领域原有依赖',
);

const orderedPrefixes = [
  "section('S115 V5.1 ",
  "section('S117 V5.1 G2 econ:quickSetup",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 S115/S117 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取 section：' + prefix);
}

for (const injected of [
  'demoDataService',
  'getProjectSummary',
  'normalizeSummary',
  "dashboard:sceneSummary",
  "scaleup:projectSummary",
  "econ:quickSetup",
  'CAPABILITY_REQUIRED',
  'five_price_product',
  'existing_default',
  'sourceMap',
]) {
  assert.ok(domainSource.includes(injected), '产品化领域必须保留关键契约：' + injected);
}

for (const forbidden of [
  "section('S96 ",
  "section('S98 ",
  "section('S113 ",
  "section('S118 ",
  'const V42_REVERSE_SQL',
  'SM2 迁移升级可靠性',
]) {
  assert.ok(!domainSource.includes(forbidden), '产品化领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 productization-quicksetup contract passed');

