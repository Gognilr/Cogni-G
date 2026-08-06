'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'two-stage-dimensionless.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'two-stage-dimensionless 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'two-stage-dimensionless.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/two-stage-dimensionless'\)/, '主运行器必须加载 S41/S42 域');
assert.match(
  runnerSource,
  /const \{ db: restoredDb \} = await runTwoStageDimensionless\(\{[\s\S]*?R, path, testDir, db, dbMod, load, auditRepo, routingRepo, corpusRepo,[\s\S]*?graphRepo, taskRepo, section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);\s*db = restoredDb;/,
  '主运行器必须接回 S41 重建后的 db 单例',
);
assert.match(domainSource, /return \{ db \};/, 'S41/S42 域必须显式返回重建后的 db');

const orderedPrefixes = ["section('S41 ", "section('S42 "];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, `缺少或乱序 S41/S42 section：${prefix}`);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), `主运行器不得残留已抽取 section：${prefix}`);
}
for (const injected of ['routingRepo', 'corpusRepo', 'auditRepo', 'graphRepo', 'taskRepo', 'dbMod', 'load', 'desensitizationPipeline']) {
  assert.match(domainSource, new RegExp(`\\b${injected}\\b`), `S41/S42 域必须覆盖依赖或服务契约：${injected}`);
}
for (const forbidden of ['S40 G0', 'S43 P0-D4', 'S44 P0-D3', 'S54 #16', 'S55', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `S41/S42 域越界包含后续夹具：${forbidden}`);
}

console.log('V6.3 Q1 two-stage-dimensionless contract passed');
