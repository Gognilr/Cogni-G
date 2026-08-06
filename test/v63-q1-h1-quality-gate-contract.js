'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'h1-quality-gate.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'h1-quality-gate 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'h1-quality-gate.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/h1-quality-gate')"), '主运行器必须加载 H1 质量门领域');
assert.ok(
  /await runH1QualityGate\(\{[\s\S]*?R, testDir, path, fs, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 H1 质量门领域依赖',
);
assert.ok(domainSource.includes("section('SH1 "), 'H1 质量门领域缺少 SH1 section');
assert.ok(!runnerSource.includes("section('SH1 "), '主运行器不得残留 SH1 section');
for (const injected of [
  'data-quality-gate-service',
  'assessQuality',
  'completeness_null',
  'timing_out_of_order',
  'range_hard_violation',
  'rate_step_exceeded',
  'dfGenH',
  'minimal-3node',
]) {
  assert.ok(domainSource.includes(injected), 'H1 质量门领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SH2 ", "section('SB1 ", 'runB1FourOrthogonal']) {
  assert.ok(!domainSource.includes(forbidden), 'H1 质量门领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 h1-quality-gate contract passed');
