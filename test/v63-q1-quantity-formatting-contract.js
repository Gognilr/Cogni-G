'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'quantity-formatting.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'quantity-formatting 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'quantity-formatting.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/quantity-formatting')"), '主运行器必须加载计量格式化领域');
assert.ok(
  /await runQuantityFormatting\(\{[\s\S]*?R, path, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入计量格式化领域依赖',
);
assert.ok(domainSource.includes("section('SQW2 "), '计量格式化领域缺少 SQW2 section');
assert.ok(!runnerSource.includes("section('SQW2 "), '主运行器不得残留 SQW2 section');
for (const injected of ['decimalsFromPrecisionAbs', 'formatQuantityValue', 'precision_abs', 'formatQuantity']) {
  assert.ok(domainSource.includes(injected), '计量格式化领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SDF1 ", "section('SME2 ", "section('SMX2 ", 'runPresentationSafetyRegression']) {
  assert.ok(!domainSource.includes(forbidden), '计量格式化领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 quantity-formatting contract passed');

