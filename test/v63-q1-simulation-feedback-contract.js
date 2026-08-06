'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'simulation-feedback.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'simulation-feedback 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'simulation-feedback.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/simulation-feedback')"), '主运行器必须加载 SMT1/SMT2 领域');
assert.ok(
  /await runSimulationFeedback\(\{[\s\S]*?R, path, fs, dbMod, taskRepo, mlBridge,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入推演/实测反馈领域依赖',
);

const orderedPrefixes = [
  "section('SMT1 ",
  "section('SMT1-UI ",
  "section('SMT2 ",
  "section('SMT2-UI ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 SMT1/SMT2 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取推演 section：' + prefix);
}
for (const injected of [
  'listBasisTasks',
  'basis_task_id',
  'recordActuals',
  'actual_json',
  'hit_rate',
  'ci_k_hint',
  'scaleupShowActualsModal',
  'gwFieldLabel',
  'mlBridge',
]) {
  assert.ok(domainSource.includes(injected), '推演/实测领域必须保留关键契约：' + injected);
}
for (const forbidden of [
  "section('SMX2 ",
  "section('SMT3 ",
  "section('SMU1 ",
  "section('S115 ",
  "section('SM2 ",
  'runWhatifScaleupUi',
]) {
  assert.ok(!domainSource.includes(forbidden), '推演/实测领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 simulation-feedback contract passed');

