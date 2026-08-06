'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'e2-economic-dimension.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'e2-economic-dimension 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'e2-economic-dimension.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/e2-economic-dimension')"), '主运行器必须加载 E2 经济量纲领域');
assert.ok(
  /await runE2EconomicDimension\(\{[\s\S]*?R, testDir, path, fs, dbMod, taskRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 E2 经济量纲领域依赖',
);
assert.ok(domainSource.includes("section('SE2 "), 'E2 经济量纲领域缺少 SE2 section');
assert.ok(!runnerSource.includes("section('SE2 "), '主运行器不得残留 SE2 section');
for (const injected of [
  'economic-calc-service',
  'industrial-quantity-service',
  'se2_econ_dimension_fixture.db',
  'ECON_CALC_BLOCKED',
  'economicCalcService',
  'dimensionOfField',
  'assertDim',
  'qMul',
]) {
  assert.ok(domainSource.includes(injected), 'E2 经济量纲领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SG5C ", "section('SE1 ", 'runC2EvidenceDrawer']) {
  assert.ok(!domainSource.includes(forbidden), 'E2 经济量纲领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 e2-economic-dimension contract passed');
