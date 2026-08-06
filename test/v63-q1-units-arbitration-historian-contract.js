'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'units-arbitration-historian.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'units-arbitration-historian 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'units-arbitration-historian.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/units-arbitration-historian')"), '主运行器必须加载 S60-S63 域');
assert.ok(
  /await runUnitsArbitrationHistorian\(\{[\s\S]*?R, path, fs, testDir, dbMod, taskRepo, recommendRepo, graphRepo, section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 S60-S63 域的原有依赖',
);

const orderedPrefixes = [
  "section('S60 方案B 单位录入主表",
  "section('S61 F 真·多模型主流程",
  "section('S62 工艺隔离根治",
  "section('S63 审查修复回归",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 S60-S63 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取 section：' + prefix);
}
for (const injected of ['dbMod', 'taskRepo', 'recommendRepo', 'graphRepo', 'historian-import-service', 'model-arbitration', 'units', 'process_code', 'qualityScore', 'findSimilarTasks']) {
  assert.ok(domainSource.includes(injected), 'S60-S63 域必须覆盖依赖或关键契约：' + injected);
}
for (const forbidden of ["section('S58 平台安全网·阶段一", "section('S59 平台安全网扩展", "section('S64 ", 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), 'S60-S63 域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 units-arbitration-historian contract passed');

