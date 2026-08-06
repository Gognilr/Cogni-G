'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'economic-expression-rules.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'economic-expression-rules 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'economic-expression-rules.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/economic-expression-rules')"), '主运行器必须加载 SMX2/SMT3/SME1 领域');
assert.ok(
  /await runEconomicExpressionRules\(\{[\s\S]*?R, path, dbMod, taskRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入经济/表达式领域依赖',
);

const orderedPrefixes = [
  "section('SMX2 ",
  "section('SMT3 ",
  "section('SME1 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 SMX2/SMT3/SME1 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取经济/表达式 section：' + prefix);
}
for (const injected of [
  'scaleupService',
  'actual_value',
  'expression_rules',
  'expressionRuleService',
  'unbound',
]) {
  assert.ok(domainSource.includes(injected), '经济/表达式领域必须保留关键契约：' + injected);
}
for (const forbidden of [
  "section('SME2 ",
  "section('SMT4 ",
  "section('SMU1 ",
  "section('S115 ",
  "section('SM2 ",
  'runSimulationFeedback',
]) {
  assert.ok(!domainSource.includes(forbidden), '经济/表达式领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 economic-expression-rules contract passed');
