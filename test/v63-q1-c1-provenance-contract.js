'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'c1-provenance.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'c1-provenance 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'c1-provenance.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/c1-provenance')"), '主运行器必须加载 C1 数据血缘领域');
assert.ok(
  /await runC1Provenance\(\{[\s\S]*?R, testDir, path, fs, dbMod, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 C1 数据血缘领域依赖',
);
assert.ok(domainSource.includes("section('SC1 "), 'C1 数据血缘领域缺少 SC1 section');
assert.ok(!runnerSource.includes("section('SC1 "), '主运行器不得残留 SC1 section');
for (const injected of [
  'data-provenance-service',
  'resolveGranularity',
  'recordOrigin',
  'recordTransformation',
  'recordConsumption',
  'traceBack',
  'traceForward',
  'sc1_provenance_fixture.db',
  'provenance:recordTransformation',
]) {
  assert.ok(domainSource.includes(injected), 'C1 数据血缘领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SD1 ", "section('SH2 ", 'runH2TrainingAdmission']) {
  assert.ok(!domainSource.includes(forbidden), 'C1 数据血缘领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 c1-provenance contract passed');
