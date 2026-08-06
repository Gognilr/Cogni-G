'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'ml-namespace-capability.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'ml-namespace-capability 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'ml-namespace-capability.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/ml-namespace-capability'\)/, '主运行器必须加载 S55-S57 域');
assert.match(
  runnerSource,
  /await runMlNamespaceCapability\(\{[\s\S]*?R, path, db, mlBridge, taskRepo, graphRepo, section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/,
  '主运行器必须注入 S55-S57 域的原有依赖',
);

const orderedPrefixes = ["section('S55 ", "section('S56 ", "section('S57 "];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, `缺少或乱序 S55-S57 section：${prefix}`);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), `主运行器不得残留已抽取 section：${prefix}`);
}
for (const injected of ['mlBridge', 'taskRepo', 'graphRepo', 'HIGH_RISK_OPS', 'graph.reset', 'ns_iso_a', 'clearMLData']) {
  assert.match(domainSource, new RegExp(`\\b${injected.replace(/[.]/g, '\\.') }\\b`), `S55-S57 域必须覆盖依赖或关键契约：${injected}`);
}
for (const forbidden of ['S58 平台安全网', 'S59 平台安全网', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `S55-S57 域越界包含后续夹具：${forbidden}`);
}

console.log('V6.3 Q1 ml-namespace-capability contract passed');
