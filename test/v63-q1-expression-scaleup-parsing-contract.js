'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'expression-scaleup-parsing.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'expression-scaleup-parsing 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'expression-scaleup-parsing.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/expression-scaleup-parsing')"), '主运行器必须加载表达式/放大解析领域');
assert.ok(
  /await runExpressionScaleupParsing\(\{[\s\S]*?R, path, fs, dbMod, taskRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入表达式/放大解析领域依赖',
);

const orderedPrefixes = [
  "section('SME2 ",
  "section('SME3 ",
  "section('SMT4 ",
  "section('SMT4-UI ",
  "section('SMW2 ",
  "section('SMW3 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序表达式/放大解析 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取 section：' + prefix);
}

for (const injected of [
  'prcE2',
  'expressionRuleService',
  'buildFeasibilityReport',
  'scaleupShowExportReportModal',
  'deriveSobolSampleSize',
  'parseExprFreeText',
  'MAX_TOKENS',
]) {
  assert.ok(domainSource.includes(injected), '表达式/放大解析领域必须保留关键契约：' + injected);
}

for (const forbidden of [
  "section('SMX3 ",
  "section('SMX5 ",
  "section('SMX1 ",
  "section('SMM1 ",
  "section('SMU1 ",
  'runEconomicExpressionRules',
]) {
  assert.ok(!domainSource.includes(forbidden), '表达式/放大解析领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 expression-scaleup-parsing contract passed');

