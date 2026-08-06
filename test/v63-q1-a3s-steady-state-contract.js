'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'a3s-steady-state.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'a3s-steady-state 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'a3s-steady-state.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/a3s-steady-state')"), '主运行器必须加载 A3s 稳态检测领域');
assert.ok(
  /await runA3sSteadyState\(\{[\s\S]*?R, path, fs, dbMod, graphRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 A3s 稳态检测领域依赖',
);
assert.ok(domainSource.includes("section('SA3S "), 'A3s 稳态检测领域缺少 SA3S section');
assert.ok(!runnerSource.includes("section('SA3S "), '主运行器不得残留 SA3S section');
for (const injected of [
  'steady-state-detector',
  'historian-import-service',
  'data-factory/prng',
  'data-factory/pipeline',
  'caoRhinehartRSeries',
  'peltChangePoints',
  'segmentOperatingRegimes',
  'parseWindowStats',
  '__meta',
  'is_steady_key',
]) {
  assert.ok(domainSource.includes(injected), 'A3s 稳态检测领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SG2 ", "section('SG1 ", 'runG1FileAdapters']) {
  assert.ok(!domainSource.includes(forbidden), 'A3s 稳态检测领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 a3s-steady-state contract passed');
