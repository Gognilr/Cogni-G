'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'dvr-props-tools.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'dvr-props-tools 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'dvr-props-tools.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/dvr-props-tools'\)/, '主运行器必须加载 S43-S46 域');
assert.match(
  runnerSource,
  /await runDvrPropsTools\(\{[\s\S]*?R, path, db, dbMod, load, graphRag, graphRepo, taskRepo, settingsRepo,[\s\S]*?section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/,
  '主运行器必须注入 S43-S46 域的原有依赖',
);

const orderedPrefixes = ["section('S43 ", "section('S44 ", "section('S45 ", "section('S46 "];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, `缺少或乱序 S43-S46 section：${prefix}`);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), `主运行器不得残留已抽取 section：${prefix}`);
}
for (const injected of ['graphRag', 'graphRepo', 'taskRepo', 'settingsRepo', 'dbMod', 'prop-correlation-service', 'llm-tool-registry', 'external-model-call-service']) {
  assert.match(domainSource, new RegExp(`\\b${injected.replace(/[-]/g, '\\-')}\\b`), `S43-S46 域必须覆盖依赖或服务契约：${injected}`);
}
for (const forbidden of ['S47 C ', 'S48 P0-#2', 'S54 #16', 'S55', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `S43-S46 域越界包含后续夹具：${forbidden}`);
}

console.log('V6.3 Q1 dvr-props-tools contract passed');
