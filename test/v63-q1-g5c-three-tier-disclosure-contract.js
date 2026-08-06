'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'g5c-three-tier-disclosure.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'g5c-three-tier-disclosure 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'g5c-three-tier-disclosure.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/g5c-three-tier-disclosure')"), '主运行器必须加载 G5c 三层披露领域');
assert.ok(
  /await runG5cThreeTierDisclosure\(\{[\s\S]*?R, path, fs, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 G5c 三层披露领域依赖',
);
assert.ok(domainSource.includes("section('SG5C "), 'G5c 三层披露领域缺少 SG5C section');
assert.ok(!runnerSource.includes("section('SG5C "), '主运行器不得残留 SG5C section');
for (const injected of [
  'three-tier-disclosure.js',
  'ThreeTierDisclosure',
  'buildDisclosureModel',
  'CELL_KEYS',
  'CELL_LABELS',
  '决策中心',
  'JSON.stringify',
  'L1',
  'L2',
  'L3',
]) {
  assert.ok(domainSource.includes(injected), 'G5c 三层披露领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SF1 ", "section('SC2 ", 'runC2EvidenceDrawer']) {
  assert.ok(!domainSource.includes(forbidden), 'G5c 三层披露领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 g5c-three-tier-disclosure contract passed');
