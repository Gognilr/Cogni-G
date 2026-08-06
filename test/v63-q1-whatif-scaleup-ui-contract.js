'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'whatif-scaleup-ui.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'whatif-scaleup-ui 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'whatif-scaleup-ui.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/whatif-scaleup-ui')"), '主运行器必须加载 SMU1-SMU4 领域');
assert.ok(
  /await runWhatifScaleupUi\(\{[\s\S]*?R, path, fs, db, dbMod, settingsRepo, taskRepo,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 SMU 领域依赖',
);

const orderedPrefixes = [
  "section('SMU1 ",
  "section('SMU2 ",
  "section('SMU3 ",
  "section('SMU4 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 SMU section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取 SMU section：' + prefix);
}
for (const injected of [
  'assessPiSimilarity',
  'settingsRepo',
  'u2_bogus_field__x',
  'gwFieldLabel',
  'scaleupUpdateSensHint',
  'scaleup_ood_weight',
  'hold',
  'cleanupU4',
]) {
  assert.ok(domainSource.includes(injected), 'SMU 领域必须保留关键契约：' + injected);
}
for (const forbidden of [
  "section('SMT1 ",
  "section('SMS1 ",
  "section('SM2 ",
  "section('S115 ",
  'runBackupReleaseGovernance',
]) {
  assert.ok(!domainSource.includes(forbidden), 'SMU 领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 whatif-scaleup-ui contract passed');
