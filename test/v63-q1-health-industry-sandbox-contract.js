'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'health-industry-sandbox.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'health-industry-sandbox 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'health-industry-sandbox.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/health-industry-sandbox')"), '主运行器必须加载 S86/S88/S87 域');
assert.ok(
  /await runHealthIndustrySandbox\(\{[\s\S]*?R, path, dbMod, taskRepo, graphRepo,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入健康/行业包/沙盘域原有依赖',
);
const orderedPrefixes = [
  "section('S86 V4.0 C5 设备健康经济损失诊断",
  "section('S88 V4.0 D2 行业包经济/放大模板段",
  "section('S87 V4.0 D1 沙盘培训",
];
let cursor=-1;
for(const prefix of orderedPrefixes){
  const next=domainSource.indexOf(prefix);
  assert.ok(next>cursor,'缺少或乱序 S86/S88/S87 section：'+prefix);
  cursor=next;
  assert.ok(!runnerSource.includes(prefix),'主运行器不得残留已抽取 section：'+prefix);
}
for(const injected of ['equipment-loss-service', 'industry-pack-service', 'training-service', 'SANDBOX_ONLY', 'startSession', 'score', 'unit_price']) {
  assert.ok(domainSource.includes(injected),'健康/行业包/沙盘域必须保留关键契约：'+injected);
}
for(const forbidden of ["section('S80 ", "section('S89 ", "section('S90 ", "section('S98 ", 'S76-4', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden),'健康/行业包/沙盘域越界包含其它夹具：'+forbidden);
}
console.log('V6.3 Q1 health-industry-sandbox contract passed');
