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
// V6.6 R55 顺带修复：原断言是一条整段正则，`[\s\S]*?` 允许它从 runRuntimeModeA1 的
// 调用头一路匹配到**别的调用点**的依赖行——runtime-mode-a1 自己的调用从 2026-08-06 起就
// 带着 `dbMod`，本断言却一直靠另一处 `R, testDir, path, fs, C,` 蒙混通过，即它从未真正检查
// 过被点名的那个调用点。R50 把那处唯一剩下的同形字符串改掉后，本门当场转红（红得对，
// 但原因不是 R50 破坏了什么）。改为**先切出这个调用点、再逐个断言依赖在场**：
// 领域按需增删依赖不再误伤，缺依赖仍然当场红。
const runtimeModeCall = runnerSource.match(/await runRuntimeModeA1\(\{[\s\S]*?\}\);/);
assert.ok(runtimeModeCall, '主运行器必须调用运行模式领域');
for (const dep of ['R', 'testDir', 'path', 'fs', 'C', 'section', 't', 'skip',
  'assert', 'assertEq', 'assertGt', 'assertNotNull', 'assertArr']) {
  assert.ok(new RegExp(`(^|[{,\\s])${dep}\\s*[,}]`).test(runtimeModeCall[0]),
    `主运行器必须给运行模式领域注入依赖：${dep}`);
}
assert.ok(domainSource.includes("section('SA1 "), '运行模式领域缺少 SA1 section');
assert.ok(!runnerSource.includes("section('SA1 "), '主运行器不得残留 SA1 section');
for (const injected of ['runtime-mode-service', 'db-migrations', 'PRODUCTION', 'demo-data-service', 'ipc-capabilities']) {
  assert.ok(domainSource.includes(injected), '运行模式领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SA2 ", "section('SDF1 ", "section('SME2 ", 'runDataFactoryVersioning']) {
  assert.ok(!domainSource.includes(forbidden), '运行模式领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 runtime-mode-a1 contract passed');

