'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'shell-navigation-ui.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'shell-navigation-ui 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'shell-navigation-ui.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/shell-navigation-ui')"), '主运行器必须加载 shell/navigation UI 领域');
assert.ok(
  /await runShellNavigationUi\(\{[\s\S]*?R, path, fs, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 shell/navigation UI 领域依赖',
);
for (const prefix of ["section('SA2 ", "section('SA3 ", "section('SE4A "]) {
  assert.ok(domainSource.includes(prefix), 'shell/navigation UI 领域缺少 section：' + prefix);
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取 section：' + prefix);
}
for (const injected of ['runtime.getMode', 'pageTitles', 'data-feature="scaleup"', 'page-process-graph', '正式数据模式下不可用']) {
  assert.ok(domainSource.includes(injected), 'shell/navigation UI 领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SQW1 ", "section('SDF1 ", "section('SME2 ", 'runRuntimeModeA1']) {
  assert.ok(!domainSource.includes(forbidden), 'shell/navigation UI 领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 shell-navigation-ui contract passed');
