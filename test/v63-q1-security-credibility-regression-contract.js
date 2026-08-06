'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'security-credibility-regression.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'security-credibility-regression 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'security-credibility-regression.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/security-credibility-regression')"), '主运行器必须加载安全可信度回归领域');
assert.ok(
  /await runSecurityCredibilityRegression\(\{[\s\S]*?R, path, fs, db, dbMod, taskRepo, processRepo, recommendRepo, TaskStatus, graphRepo, mlBridge, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入安全可信度回归依赖',
);

const orderedPrefixes = [
  "section('S58 ",
  "section('SGX ",
  "section('SHB ",
  "section('SGX6 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序安全可信度 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取安全可信度 section：' + prefix);
}

for (const injected of [
  'OcrFileApprovalRegistry',
  'BoundedKeyedRateLimiter',
  'DESENSITIZATION_CONFIG_INVALID',
  'evaluateComputeExpr',
  'formal_status',
  'ML_UQ_ABSTAIN',
  'input_coverage',
]) {
  assert.ok(domainSource.includes(injected), '安全可信度领域必须保留关键契约：' + injected);
}

for (const forbidden of [
  "section('SP101 ",
  "section('SME2 ",
  "section('SMX2 ",
  "section('SMU1 ",
  'runQualityAggregation',
]) {
  assert.ok(!domainSource.includes(forbidden), '安全可信度领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 security-credibility-regression contract passed');

