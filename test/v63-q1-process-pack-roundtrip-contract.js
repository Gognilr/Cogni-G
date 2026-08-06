'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'process-pack-roundtrip.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'process-pack-roundtrip 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'process-pack-roundtrip.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/process-pack-roundtrip'\)/, '主运行器必须加载 S51-S53 域');
assert.match(
  runnerSource,
  /await runProcessPackRoundtrip\(\{[\s\S]*?R, path, fs, db, dbMod, packSvc, graphRepo, taskRepo, processRepo, corpusRepo,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull,[\s\S]*?\}\);/,
  '主运行器必须注入 S51-S53 域的原有依赖',
);

const orderedPrefixes = ["section('S51 ", "section('S52 ", "section('S53 "];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, `缺少或乱序 S51-S53 section：${prefix}`);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), `主运行器不得残留已抽取 section：${prefix}`);
}
for (const injected of ['packSvc', 'graphRepo', 'resetBuiltinGraphTopology', 'PACK_DIR', 'processRepo', 'taskRepo', 'fs']) {
  assert.match(domainSource, new RegExp(`\\b${injected}\\b`), `S51-S53 域必须覆盖依赖或关键契约：${injected}`);
}
for (const forbidden of ['S55 ML', 'S56 ', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `S51-S53 域越界包含后续夹具：${forbidden}`);
}

console.log('V6.3 Q1 process-pack-roundtrip contract passed');
