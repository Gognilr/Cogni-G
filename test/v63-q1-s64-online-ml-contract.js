'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 's64-online-ml.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 's64-online-ml 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 's64-online-ml.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/s64-online-ml')"), '主运行器必须加载 S64 域');
assert.ok(
  /await runS64OnlineMl\(\{[\s\S]*?R, path, fs, testDir, dbMod, taskRepo, graphRepo, mlBridge, section, t, skip, assert, assertEq,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 S64 域的原有依赖',
);
assert.ok(domainSource.includes("section('S64 审查修复 ML 在线端到端"), 'S64 section 必须位于领域文件');
assert.ok(!runnerSource.includes("section('S64 审查修复 ML 在线端到端"), '主运行器不得残留 S64 section');
for (const injected of ['mlBridge', 'historian-import-service', 'data-quality-gate-service', 'mlOnline', 'clearMLData', 'ML_UQ_ABSTAIN', 'S64_NOMODEL_PC', 'warning_item']) {
  assert.ok(domainSource.includes(injected), 'S64 域必须保留在线/拒答关键契约：' + injected);
}
for (const forbidden of ["section('S65 ", "section('S66 ", 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), 'S64 域越界包含后续夹具：' + forbidden);
}

console.log('V6.3 Q1 s64-online-ml contract passed');

