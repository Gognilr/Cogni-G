'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'h1-quality-gate.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'h1-quality-gate 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'h1-quality-gate.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/h1-quality-gate')"), '主运行器必须加载 H1 质量门领域');
// V6.6 R55 顺带修复（与 v63-q1-runtime-mode-a1-contract.js 同型）：原断言把依赖列表
// 写成一条整段正则，`R, testDir, path, fs, C,` 一字不能多。R50 给该领域补注入 `dbMod`
// （SH1 落库往返此前整段被 catch 吞成 skip、从未真正执行过）与 `graphRepo` 之后，
// 能力更完整了，这条断言却因为**守的是依赖串的字面形状而不是"依赖在不在"**当场转红。
// 改为先切出该调用点、再逐个断言必需依赖在场：领域按需增删依赖不再误伤，缺依赖仍当场红。
const h1Call = runnerSource.match(/await runH1QualityGate\(\{[\s\S]*?\}\);/);
assert.ok(h1Call, '主运行器必须调用 H1 质量门领域');
for (const dep of ['R', 'testDir', 'path', 'fs', 'C', 'section', 't', 'skip',
  'assert', 'assertEq', 'assertGt', 'assertNotNull', 'assertArr']) {
  assert.ok(new RegExp(`(^|[{,\\s])${dep}\\s*[,}]`).test(h1Call[0]),
    `主运行器必须给 H1 质量门领域注入依赖：${dep}`);
}
// R50 的收口条件：SH1 落库往返需要真实的数据库模块，缺它整段会退回静默 skip。
assert.ok(/(^|[{,\s])dbMod\s*[,}]/.test(h1Call[0]),
  '主运行器必须给 H1 质量门领域注入 dbMod，否则 SH1 落库往返会被吞成 skip');
assert.ok(domainSource.includes("section('SH1 "), 'H1 质量门领域缺少 SH1 section');
assert.ok(!runnerSource.includes("section('SH1 "), '主运行器不得残留 SH1 section');
for (const injected of [
  'data-quality-gate-service',
  'assessQuality',
  'completeness_null',
  'timing_out_of_order',
  'range_hard_violation',
  'rate_step_exceeded',
  'dfGenH',
  'minimal-3node',
]) {
  assert.ok(domainSource.includes(injected), 'H1 质量门领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SH2 ", "section('SB1 ", 'runB1FourOrthogonal']) {
  assert.ok(!domainSource.includes(forbidden), 'H1 质量门领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 h1-quality-gate contract passed');
