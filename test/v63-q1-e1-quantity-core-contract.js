'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'e1-quantity-core.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'e1-quantity-core 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'e1-quantity-core.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/e1-quantity-core')"), '主运行器必须加载 E1 量纲内核领域');
assert.ok(
  /await runE1QuantityCore\(\{[\s\S]*?R, testDir, path, fs, dbMod, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 E1 量纲内核领域依赖',
);
assert.ok(domainSource.includes("section('SE1 "), 'E1 量纲内核领域缺少 SE1 section');
assert.ok(!runnerSource.includes("section('SE1 "), '主运行器不得残留 SE1 section');
for (const injected of [
  'industrial-quantity',
  'industrial-quantity-service',
  'dimensionKey',
  'parseDimensionKey',
  'DimensionError',
  'se1_quantity_fixture.db',
  'fast-check',
  'compile-assertions',
]) {
  assert.ok(domainSource.includes(injected), 'E1 量纲内核领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SB3 ", "section('SD1 ", 'runD1VariableSemantics']) {
  assert.ok(!domainSource.includes(forbidden), 'E1 量纲内核领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 e1-quantity-core contract passed');
