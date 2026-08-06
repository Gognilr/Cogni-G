'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'scaleup-risk-topology.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'scaleup-risk-topology 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'scaleup-risk-topology.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/scaleup-risk-topology')"), '主运行器必须加载 S80/S81/S82/S83/S84 域');
assert.ok(
  /await runScaleupRiskTopology\(\{[\s\S]*?R, path, dbMod, taskRepo, mlBridge,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入放大域原有依赖',
);
const orderedPrefixes = [
  "section('S80 V4.0 B1 研发放大三级数据管理",
  "section('S81 V4.0 B2 放大推演",
  "section('S83 V4.0 B4 放大经济性评估",
  "section('S82 放大风险筛查",
  "section('S84 V4.0 B5 三级图谱拓扑差异对比",
];
let cursor=-1;
for (const prefix of orderedPrefixes) {
  const next=domainSource.indexOf(prefix);
  assert.ok(next>cursor, '缺少或乱序放大域 section：'+prefix);
  cursor=next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取 section：'+prefix);
}
for (const injected of ['scaleup-service', 'runScaleup', 'ood', 'assessEcon', 'risk', 'node_code', 'mlBridge']) {
  assert.ok(domainSource.includes(injected), '放大域必须保留关键契约：'+injected);
}
for (const forbidden of ["section('S76 ", "section('S86 ", "section('S88 ", 'S76-4', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), '放大域越界包含其它夹具：'+forbidden);
}
console.log('V6.3 Q1 scaleup-risk-topology contract passed');
