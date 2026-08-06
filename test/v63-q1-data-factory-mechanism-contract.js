'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'data-factory-mechanism.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'data-factory-mechanism 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'data-factory-mechanism.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/data-factory-mechanism')"), '主运行器必须加载数据工厂机理领域');
assert.ok(
  /await runDataFactoryMechanism\(\{[\s\S]*?R, testDir, path, fs, graphRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入数据工厂机理领域依赖',
);
assert.ok(domainSource.includes("section('SDF1 "), '数据工厂机理领域缺少 SDF1 section');
assert.ok(!runnerSource.includes("section('SDF1 "), '主运行器不得残留 SDF1 section');
for (const injected of ['data-factory/generate', 'needle-coke.json', 'TruthLedger', 'historian-import-service', 'eval']) {
  assert.ok(domainSource.includes(injected), '数据工厂机理领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SDF2 ", "section('SME2 ", "section('SMX2 ", 'runQuantityFormatting']) {
  assert.ok(!domainSource.includes(forbidden), '数据工厂机理领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 data-factory-mechanism contract passed');

