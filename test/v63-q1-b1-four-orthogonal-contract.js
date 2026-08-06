'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'b1-four-orthogonal.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'b1-four-orthogonal 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'b1-four-orthogonal.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/b1-four-orthogonal')"), '主运行器必须加载 B1 四正交维度领域');
assert.ok(
  /await runB1FourOrthogonal\(\{[\s\S]*?R, testDir, path, fs, dbMod, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 B1 四正交维度领域依赖',
);
assert.ok(domainSource.includes("section('SB1 "), 'B1 四正交维度领域缺少 SB1 section');
assert.ok(!runnerSource.includes("section('SB1 "), '主运行器不得残留 SB1 section');
for (const injected of [
  'industrial-data-point',
  'data-point-repository',
  'runtime-mode-service',
  'sb1_b1_fixture.db',
  'assertNoAssumedValues',
  'PRODUCTION_ASSUMED_VALUE_BLOCKED',
  'READY_FOR_REVIEW',
]) {
  assert.ok(domainSource.includes(injected), 'B1 四正交维度领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SH1 ", "section('SDF1 ", 'runV45Migration']) {
  assert.ok(!domainSource.includes(forbidden), 'B1 四正交维度领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 b1-four-orthogonal contract passed');
