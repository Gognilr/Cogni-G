'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'data-factory-defects.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'data-factory-defects 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'data-factory-defects.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/data-factory-defects')"), '主运行器必须加载数据工厂缺陷领域');
assert.ok(
  /await runDataFactoryDefects\(\{[\s\S]*?R, testDir, path, fs, graphRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入数据工厂缺陷领域依赖',
);
assert.ok(domainSource.includes("section('SDF2 "), '数据工厂缺陷领域缺少 SDF2 section');
assert.ok(!runnerSource.includes("section('SDF2 "), '主运行器不得残留 SDF2 section');
for (const injected of ['defects-showcase.json', 'validateScenario', 'validateDefectSpec', 'export_gap', 'manifest.json', 'truth/ledger.json']) {
  assert.ok(domainSource.includes(injected), '数据工厂缺陷领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SDF3 ", "section('SDF1 ", "section('SME2 ", 'runDataFactoryMechanism']) {
  assert.ok(!domainSource.includes(forbidden), '数据工厂缺陷领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 data-factory-defects contract passed');

