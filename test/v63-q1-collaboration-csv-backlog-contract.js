'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'collaboration-csv-backlog.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'collaboration-csv-backlog 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'collaboration-csv-backlog.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/collaboration-csv-backlog')"), '主运行器必须加载 S98-S100 域');
assert.ok(
  /await runCollaborationCsvBacklog\(\{[\s\S]*?R, path, fs, testDir, crypto, dbMod, taskRepo, packSvc,[\s\S]*?section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入协作包/待测试域原有依赖',
);
const orderedPrefixes = [
  "section('S98 协作包",
  "section('S99 收尾补项",
  "section('S100 待测试追踪表离线收口",
];
let cursor=-1;
for(const prefix of orderedPrefixes){
  const next=domainSource.indexOf(prefix);
  assert.ok(next>cursor,'缺少或乱序 S98-S100 section：'+prefix);
  cursor=next;
  assert.ok(!runnerSource.includes(prefix),'主运行器不得残留已抽取 section：'+prefix);
}
for(const injected of ['collab-pack-service', 'hmac', 'cloneWithProcessPrefix', 'computeProcessDerivativeFeatures', 'EventRepository', 'exportPack']) {
  assert.ok(domainSource.includes(injected),'协作包/待测试域必须保留关键契约：'+injected);
}
for(const forbidden of ["section('S89 ", "section('S101 ", "section('S113 ", 'S76-4', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden),'协作包/待测试域越界包含其它夹具：'+forbidden);
}
console.log('V6.3 Q1 collaboration-csv-backlog contract passed');

