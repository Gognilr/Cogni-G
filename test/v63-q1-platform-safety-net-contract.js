'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'platform-safety-net.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'platform-safety-net 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'platform-safety-net.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/platform-safety-net')"), '主运行器必须加载 S58-S59 域');
assert.ok(
  /await runPlatformSafetyNet\(\{[\s\S]*?R, path, dbMod, taskRepo, graphRepo, section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 S58-S59 域的原有依赖',
);

const orderedPrefixes = ["section('S58 平台安全网·阶段一", "section('S59 平台安全网扩展"];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 S58-S59 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取 section：' + prefix);
}
for (const injected of ['dbMod', 'taskRepo', 'graphRepo', 'rule-engine-service', 'prop-correlation-service', 'dimension-registry-repository', 'local-context-builder', 'llm-tool-registry', 'GLOBAL-FLAMMABILITY-MARGIN', 'S59-11']) {
  assert.ok(domainSource.includes(injected), 'S58-S59 域必须覆盖依赖或关键契约：' + injected);
}
for (const forbidden of ["section('S60 ", "section('S61 ", "section('S62 ", "section('S63 ", "section('S64 ", 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), 'S58-S59 域越界包含后续夹具：' + forbidden);
}

console.log('V6.3 Q1 platform-safety-net contract passed');

