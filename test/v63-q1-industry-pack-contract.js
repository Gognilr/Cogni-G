'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'industry-pack.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'industry-pack 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'industry-pack.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/industry-pack'\)/, '主运行器必须加载行业包域');
assert.match(
  runnerSource,
  /await runIndustryPack\(\{[\s\S]*?path, testDir, dbMod, packSvc, section, t, skip, assert, assertEq,[\s\S]*?\}\);/,
  '主运行器必须注入行业包域的原有依赖',
);
assert.ok(domainSource.includes("section('S40 "), '行业包域必须保留 S40 section');
assert.ok(!runnerSource.includes("section('S40 "), '主运行器不得残留已抽取 S40 section');
for (const injected of ['testDir', 'dbMod', 'packSvc', 'BUILTIN_NEEDLE_COKE_PACK', 'importPack', 'exportPack', 'serializePack', 'parsePackFile']) {
  assert.match(domainSource, new RegExp(`\\b${injected}\\b`), `行业包域必须覆盖依赖或关键契约：${injected}`);
}
for (const forbidden of ['S41 P3-1', 'S42 P4-1', 'S43 P0-D4', 'S54 #16', 'S55', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `行业包域越界包含后续夹具：${forbidden}`);
}

console.log('V6.3 Q1 industry-pack contract passed');
