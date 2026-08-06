'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'quality-aggregation.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'quality-aggregation 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'quality-aggregation.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/quality-aggregation')"), '主运行器必须加载质量聚合领域');
assert.ok(
  /await runQualityAggregation\(\{[\s\S]*?R, path, fs, db, dbMod, taskRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入质量聚合领域依赖',
);

const orderedPrefixes = [
  "section('SMF1 ",
  "section('SMD1 ",
  "section('SMF2 ",
  "section('SMD1-UI ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序质量聚合 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取质量聚合 section：' + prefix);
}

for (const injected of [
  'distillation-corpus-repository',
  'quality_score',
  'minScore',
  'familySummary',
  'latest_actual_run_id',
  'ci_width_ratio',
  'gwAction',
]) {
  assert.ok(domainSource.includes(injected), '质量聚合领域必须保留关键契约：' + injected);
}

for (const forbidden of [
  "section('S58 ",
  "section('SME2 ",
  "section('SMX2 ",
  "section('SMU1 ",
  'runMechanismGovernance',
]) {
  assert.ok(!domainSource.includes(forbidden), '质量聚合领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 quality-aggregation contract passed');

