'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'phase8-regression.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'phase8-regression 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'phase8-regression.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/phase8-regression'\)/, '主运行器必须加载 Phase 8 域模块');
assert.match(runnerSource, /const \{ routingRepo, corpusRepo \} = await runPhase8Regression\(\{[\s\S]*?db, existingTables,[\s\S]*?\}\);/, '主运行器必须接收后续阶段使用的 Phase 8 repository');
assert.match(domainSource, /return \{ routingRepo, corpusRepo \};/, 'Phase 8 域必须返回后续测试使用的 repository');

const orderedSections = [
  'S25 Phase 8 Stage 2 回归（编排器决策 + 模式A不变性 + T3/T5 写入）',
  'S26 Phase 8 Stage 3（语料全保真 + RAG 规则蒸馏 + Few-Shot 银行）',
  'S27 Phase 8 Stage 4（GD-7热插拔 · DPO偏好 · 语料导出）',
];
let cursor = -1;
for (const name of orderedSections) {
  const next = domainSource.indexOf(`section('${name}')`);
  assert.ok(next > cursor, `缺少或乱序 Phase 8 section：${name}`);
  cursor = next;
  assert.ok(!runnerSource.includes(`section('${name}')`), `主运行器不得残留已抽取 section：${name}`);
}

assert.match(domainSource, /Phase 8 全链路：5张表 \+ 5个 repository 全部可加载/, 'Phase 8 域必须保留全链路完整性断言');
for (const forbidden of ['S28 CogniGraph Builder', 'S55 ML 隔离', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `Phase 8 域越界包含后续夹具：${forbidden}`);
}

console.log('V6.3 Q1 phase8-regression contract passed');
