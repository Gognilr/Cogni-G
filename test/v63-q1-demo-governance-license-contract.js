'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'demo-governance-license.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'demo-governance-license 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'demo-governance-license.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/demo-governance-license')"), '主运行器必须加载 S113-S120 域');
assert.ok(
  /await runDemoGovernanceLicense\(\{[\s\S]*?R, path, fs, dbMod, taskRepo, graphRepo, packSvc, mlBridge,[\s\S]*?section, t, skip, assert, assertEq, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入演示/治理/许可证域原有依赖',
);
const orderedPrefixes = [
  "section('S113 O6 演示工艺包",
  "section('S114 O2 演示数据门禁",
  "section('S116 U1/U2 首启向导双 token",
  "section('S118 G3 边际系数自动推导",
  "section('S121 H5 G3 推导口径修正",
  "section('S119 H3 许可证授权闭环",
  "section('S120 H4 内联事件 XSS",
];
let cursor=-1;
for(const prefix of orderedPrefixes){
  const next=domainSource.indexOf(prefix);
  assert.ok(next>cursor,'缺少或乱序 S113-S120 section：'+prefix);
  cursor=next;
  assert.ok(!runnerSource.includes(prefix),'主运行器不得残留已抽取 section：'+prefix);
}
for(const injected of ['cgpack', 'HIGH_RISK_OPS', 'deriveCoefficients', 'mlBridge', 'gwOnArg', 'license', 'token']) {
  assert.ok(domainSource.includes(injected),'演示/治理/许可证域必须保留关键契约：'+injected);
}
for(const forbidden of ["section('S96 ", "section('S98 ", "section('S113 V5", 'S76-4', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden),'演示/治理/许可证域越界包含其它夹具：'+forbidden);
}
console.log('V6.3 Q1 demo-governance-license contract passed');
