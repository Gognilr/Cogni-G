'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'historian-outbound.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'historian-outbound 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'historian-outbound.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/historian-outbound'\)/, '主运行器必须加载历史导入/出境标识域');
assert.match(
  runnerSource,
  /await runHistorianOutbound\(\{[\s\S]*?R, path, fs, testDir, dbMod, graphRepo, taskRepo,[\s\S]*?section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/,
  '主运行器必须注入历史导入/出境标识域所需依赖',
);

const orderedPrefixes = [
  "section('S33 ",
  "section('S35 ",
  "section('S54 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, `缺少或乱序历史导入/出境标识 section：${prefix}`);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), `主运行器不得残留已抽取 section：${prefix}`);
}

for (const injected of ['histSvc', 'canarySvc', 'stripStructuralIdentifiers', 'dbMod', 'graphRepo', 'taskRepo']) {
  assert.match(domainSource, new RegExp(`\\b${injected}\\b`), `历史导入/出境标识域必须覆盖依赖或契约：${injected}`);
}
for (const forbidden of ['S36 ', 'S37 ', 'S38 ', 'S39 ', 'S55 ', 'S64 ', 'S76 ', 'S81 ', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `历史导入/出境标识域越界包含后续夹具：${forbidden}`);
}

console.log('V6.3 Q1 historian-outbound contract passed');
