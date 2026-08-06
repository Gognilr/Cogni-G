'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'ownership-process-isolation.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'ownership-process-isolation 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'ownership-process-isolation.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/ownership-process-isolation'\)/, '主运行器必须加载 S47-S50 域');
assert.match(
  runnerSource,
  /await runOwnershipProcessIsolation\(\{[\s\S]*?R, path, db, dbMod, packSvc, processRepo, taskRepo, graphRepo, corpusRepo, auditRepo,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull,[\s\S]*?\}\);/,
  '主运行器必须注入 S47-S50 域的原有依赖',
);

const orderedPrefixes = ["section('S47 ", "section('S48 ", "section('S49 ", "section('S50 "];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, `缺少或乱序 S47-S50 section：${prefix}`);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), `主运行器不得残留已抽取 section：${prefix}`);
}
for (const injected of ['user-repository', 'ipc-context', 'packSvc', 'processRepo', 'taskRepo', 'graphRepo', 'corpusRepo', 'auditRepo', 'creator_user_id']) {
  assert.match(domainSource, new RegExp(injected.replace(/[-]/g, '\\-')), `S47-S50 域必须覆盖依赖或关键契约：${injected}`);
}
for (const forbidden of ['S51 ', 'S52 ', 'S53 ', 'S54 #16', 'S55', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `S47-S50 域越界包含后续夹具：${forbidden}`);
}

console.log('V6.3 Q1 ownership-process-isolation contract passed');
