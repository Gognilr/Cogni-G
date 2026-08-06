'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'i1-reconciliation-precision.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'i1-reconciliation-precision 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'i1-reconciliation-precision.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/i1-reconciliation-precision')"), '主运行器必须加载 I1 协调精度领域');
assert.ok(
  /await runI1ReconciliationPrecision\(\{[\s\S]*?R, path, fs, db, mlBridge, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 I1 协调精度领域依赖',
);
assert.ok(domainSource.includes("section('SI1 "), 'I1 协调精度领域缺少 SI1 section');
assert.ok(!runnerSource.includes("section('SI1 "), '主运行器不得残留 SI1 section');
for (const injected of [
  'engines.reconciliation',
  'spawnSync',
  'precision_abs',
  'measured_mask',
  'chi2',
  'UNOBSERVABLE',
  'excluded_missing_precision',
  'Math.sqrt(3)',
  'reconciliation-service',
]) {
  assert.ok(domainSource.includes(injected), 'I1 协调精度领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SN1 ", "section('SG2 ", 'runG2LimsAdapter']) {
  assert.ok(!domainSource.includes(forbidden), 'I1 协调精度领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 i1-reconciliation-precision contract passed');
