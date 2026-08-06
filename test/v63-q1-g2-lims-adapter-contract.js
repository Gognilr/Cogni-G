'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'g2-lims-adapter.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'g2-lims-adapter 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'g2-lims-adapter.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/g2-lims-adapter')"), '主运行器必须加载 G2 LIMS 适配器领域');
assert.ok(
  /await runG2LimsAdapter\(\{[\s\S]*?R, testDir, path, fs, db, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 G2 LIMS 适配器领域依赖',
);
assert.ok(domainSource.includes("section('SG2 "), 'G2 LIMS 适配器领域缺少 SG2 section');
assert.ok(!runnerSource.includes("section('SG2 "), '主运行器不得残留 SG2 section');
for (const injected of [
  'lab-report-service',
  'data-provenance-service',
  'LIMS_ADAPTER_SIGNATURES',
  'sampleNo',
  'sampledAt',
  'testedAt',
  'reviewStatus',
  'methodNo',
  'source_file_sha256',
  'SOURCE_DECLARATION_REQUIRED',
  'badRows',
]) {
  assert.ok(domainSource.includes(injected), 'G2 LIMS 适配器领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SI1 ", "section('SA3S ", 'runA3sSteadyState']) {
  assert.ok(!domainSource.includes(forbidden), 'G2 LIMS 适配器领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 g2-lims-adapter contract passed');
