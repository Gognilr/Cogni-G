'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'b3-six-layer-provenance.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'b3-six-layer-provenance 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'b3-six-layer-provenance.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/b3-six-layer-provenance')"), '主运行器必须加载 B3 六层包领域');
assert.ok(
  /await runB3SixLayerProvenance\(\{[\s\S]*?R, testDir, path, fs, dbMod, graphRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 B3 六层包领域依赖',
);
assert.ok(domainSource.includes("section('SB3 "), 'B3 六层包领域缺少 SB3 section');
assert.ok(!runnerSource.includes("section('SB3 "), '主运行器不得残留 SB3 section');
for (const injected of [
  'data-point-repository',
  'runtime-mode-service',
  'task-context-builder',
  'sb3_b3_fixture.db',
  'buildSixLayerPack',
  'provenance_summary',
  'ML 契约',
  'PRODUCTION',
]) {
  assert.ok(domainSource.includes(injected), 'B3 六层包领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SO1B ", "section('SB1 ", 'runB1FourOrthogonal']) {
  assert.ok(!domainSource.includes(forbidden), 'B3 六层包领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 b3-six-layer-provenance contract passed');
