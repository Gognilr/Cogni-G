'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'runtime-mode-a1.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'runtime-mode-a1 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'runtime-mode-a1.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/runtime-mode-a1')"), '主运行器必须加载运行模式领域');
assert.ok(
  /await runRuntimeModeA1\(\{[\s\S]*?R, testDir, path, fs, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入运行模式领域依赖',
);
assert.ok(domainSource.includes("section('SA1 "), '运行模式领域缺少 SA1 section');
assert.ok(!runnerSource.includes("section('SA1 "), '主运行器不得残留 SA1 section');
for (const injected of ['runtime-mode-service', 'db-migrations', 'PRODUCTION', 'demo-data-service', 'ipc-capabilities']) {
  assert.ok(domainSource.includes(injected), '运行模式领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SA2 ", "section('SDF1 ", "section('SME2 ", 'runDataFactoryVersioning']) {
  assert.ok(!domainSource.includes(forbidden), '运行模式领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 runtime-mode-a1 contract passed');

