'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'h2-training-admission.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'h2-training-admission 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'h2-training-admission.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/h2-training-admission')"), '主运行器必须加载 H2 训练准入领域');
assert.ok(
  /await runH2TrainingAdmission\(\{[\s\S]*?R, testDir, path, fs, dbMod, graphRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 H2 训练准入领域依赖',
);
assert.ok(domainSource.includes("section('SH2 "), 'H2 训练准入领域缺少 SH2 section');
assert.ok(!runnerSource.includes("section('SH2 "), '主运行器不得残留 SH2 section');
for (const injected of [
  'training-admission-service',
  'decideAdmission',
  'worstGrade',
  'getQualityDashboard',
  'sh2_admission_fixture.db',
  'completenessRate',
  'batchGradeDistribution',
]) {
  assert.ok(domainSource.includes(injected), 'H2 训练准入领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SH1 ", "section('SB1 ", 'runH1QualityGate']) {
  assert.ok(!domainSource.includes(forbidden), 'H2 训练准入领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 h2-training-admission contract passed');
