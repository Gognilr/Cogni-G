'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'c2-evidence-drawer.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'c2-evidence-drawer 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'c2-evidence-drawer.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/c2-evidence-drawer')"), '主运行器必须加载 C2 证据抽屉领域');
assert.ok(
  /await runC2EvidenceDrawer\(\{[\s\S]*?R, path, fs, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 C2 证据抽屉领域依赖',
);
assert.ok(domainSource.includes("section('SC2 "), 'C2 证据抽屉领域缺少 SC2 section');
assert.ok(!runnerSource.includes("section('SC2 "), '主运行器不得残留 SC2 section');
for (const injected of [
  'evidence-drawer.js',
  'EvidenceDrawer',
  'buildEvidenceModel',
  'describeTransformation',
  'flattenParameters',
  'page-task-data-editor.js',
  'page-decision-center.js',
  'page-economics-center.js',
  'transformationSteps',
]) {
  assert.ok(domainSource.includes(injected), 'C2 证据抽屉领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SE2 ", "section('SO1B ", 'runO1bOutboundProvenance']) {
  assert.ok(!domainSource.includes(forbidden), 'C2 证据抽屉领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 c2-evidence-drawer contract passed');
