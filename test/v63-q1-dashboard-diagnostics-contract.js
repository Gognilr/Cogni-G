'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'dashboard-diagnostics.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'dashboard-diagnostics 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'dashboard-diagnostics.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/dashboard-diagnostics')"), '主运行器必须加载诊断领域');
assert.ok(
  /await runDashboardDiagnostics\(\{[\s\S]*?R, path, fs, dbMod, taskRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入诊断领域依赖',
);

const orderedPrefixes = [
  "section('SMX3 ",
  "section('SMX5 ",
  "section('SMX1 ",
  "section('SMX1-UI ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序诊断 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取诊断 section：' + prefix);
}

for (const injected of [
  'openScaleupWithProcess',
  'scaleup-json-schemas',
  'diagnosisService',
  'causal_edges',
  'alignmentSuggestions',
  'escapeHtml',
]) {
  assert.ok(domainSource.includes(injected), '诊断领域必须保留关键契约：' + injected);
}

for (const forbidden of [
  "section('SMM1 ",
  "section('SME2 ",
  "section('SMX2 ",
  "section('SMU1 ",
  'runExpressionScaleupParsing',
]) {
  assert.ok(!domainSource.includes(forbidden), '诊断领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 dashboard-diagnostics contract passed');

