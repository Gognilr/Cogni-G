'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'trace-compliance.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'trace-compliance 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'trace-compliance.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/trace-compliance')"), '主运行器必须加载 S89/S90/S91/S93 域');
assert.ok(
  /await runTraceCompliance\(\{[\s\S]*?R, path, fs, dbMod, taskRepo,[\s\S]*?section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入合规/谱系域原有依赖',
);
const orderedPrefixes = [
  "section('S89 任务中心",
  "section('S90 V5.0 数据出境合规报告",
  "section('S91 V5.0 导入映射模板记忆",
  "section('S93 V5.0 批次谱系追溯",
];
let cursor=-1;
for(const prefix of orderedPrefixes){
  const next=domainSource.indexOf(prefix);
  assert.ok(next>cursor,'缺少或乱序 S89/S90/S91/S93 section：'+prefix);
  cursor=next;
  assert.ok(!runnerSource.includes(prefix),'主运行器不得残留已抽取 section：'+prefix);
}
for(const injected of ['page-task-center', 'outbound', 'mapping', 'traceUp', 'traceDown', 'header_sig', 'canary']) {
  assert.ok(domainSource.includes(injected),'合规/谱系域必须保留关键契约：'+injected);
}
for(const forbidden of ["section('S86 ", "section('S96 ", "section('S98 ", 'S76-4', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden),'合规/谱系域越界包含其它夹具：'+forbidden);
}
console.log('V6.3 Q1 trace-compliance contract passed');
