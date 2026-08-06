'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'whatif-economic-scale.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'whatif-economic-scale 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'whatif-economic-scale.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/whatif-economic-scale')"), '主运行器必须加载 S76/S77/S85/S78/S79 域');
assert.ok(
  /await runWhatifEconomicScale\(\{[\s\S]*?R, path, dbMod, taskRepo, graphRepo, mlBridge,[\s\S]*?section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 What-if/经济寻优域原有依赖',
);
const orderedPrefixes = [
  "section('S76 V4.0 A4 What-if 利润推演",
  "section('S77 V4.0 A5 原料替代经济评估",
  "section('S85 V4.0 C4 黄金批次经济增强",
  "section('S78 V4.0 A6/A7 经济寻优",
  "section('S79 V4.0 A8 碳排核算",
];
let cursor=-1;
for (const prefix of orderedPrefixes) {
  const next=domainSource.indexOf(prefix);
  assert.ok(next>cursor, '缺少或乱序 What-if/经济寻优 section：'+prefix);
  cursor=next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取 section：'+prefix);
}
for (const injected of ['mlBridge', 'whatif', 'raw_material', 'pareto', 'carbon', 'CO2', 'predictEphemeral']) {
  assert.ok(domainSource.includes(injected), 'What-if/经济寻优域必须保留关键契约：'+injected);
}
for (const forbidden of ["section('S70 ", "section('S80 ", "section('S81 ", 'S81-1', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), 'What-if/经济寻优域越界包含其它夹具：'+forbidden);
}
console.log('V6.3 Q1 whatif-economic-scale contract passed');
