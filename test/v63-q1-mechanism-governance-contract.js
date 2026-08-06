'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'mechanism-governance.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'mechanism-governance 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'mechanism-governance.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/mechanism-governance')"), '主运行器必须加载机理治理领域');
assert.ok(
  /await runMechanismGovernance\(\{[\s\S]*?R, path, fs, db, dbMod, taskRepo, ruleRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入机理治理领域依赖',
);

const orderedPrefixes = [
  "section('SMM1 ",
  "section('SMM2 ",
  "section('SMM4 ",
  "section('SMM5-UI ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序机理治理 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取机理治理 section：' + prefix);
}

for (const injected of [
  'evaluateExprNumeric',
  'ExprEvalSkip',
  'mechanism-correlation-service',
  'seedBuiltinMechanismCorrelations',
  'assertScaleupResultJson',
  'mechanismSave',
  'ensureScaleupToken',
]) {
  assert.ok(domainSource.includes(injected), '机理治理领域必须保留关键契约：' + injected);
}

for (const forbidden of [
  "section('SMF1 ",
  "section('SME2 ",
  "section('SMX2 ",
  "section('SMU1 ",
  'runDashboardDiagnostics',
]) {
  assert.ok(!domainSource.includes(forbidden), '机理治理领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 mechanism-governance contract passed');

