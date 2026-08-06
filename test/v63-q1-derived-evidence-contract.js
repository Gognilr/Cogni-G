'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'derived-evidence.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'derived-evidence 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'derived-evidence.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/derived-evidence'\)/, '主运行器必须加载 S36-S39 派生证据域');
assert.match(
  runnerSource,
  /await runS36ToS39\(\{[\s\S]*?R, path, dbMod, processRepo, taskRepo, graphRepo, promptRepo,[\s\S]*?section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/,
  '主运行器必须注入 S36-S39 派生证据域的原有依赖',
);

const orderedPrefixes = [
  "section('S36 ",
  "section('S37 ",
  "section('S38 ",
  "section('S39 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, `缺少或乱序派生证据 section：${prefix}`);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), `主运行器不得残留已抽取 section：${prefix}`);
}

for (const injected of ['dbMod', 'processRepo', 'taskRepo', 'graphRepo', 'promptRepo', 'desensitizationPipeline', 'recommendationVerifier', 'taskContextBuilder']) {
  assert.match(domainSource, new RegExp(`\\b${injected}\\b`), `派生证据域必须覆盖依赖或服务契约：${injected}`);
}
for (const forbidden of ['S40 G0', 'S41 P3-1', 'S42 P4-1', 'S43 P0-D4', 'S54 #16', 'S55', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `派生证据域越界包含后续夹具：${forbidden}`);
}

console.log('V6.3 Q1 derived-evidence contract passed');
