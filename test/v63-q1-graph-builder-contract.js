'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'graph-builder.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'graph-builder 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'graph-builder.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/graph-builder'\)/, '主运行器必须加载图谱构建域模块');
assert.match(runnerSource, /await runGraphBuilder\(\{[\s\S]*?graphRepo, taskRepo, processRepo, ctxBuilder,[\s\S]*?\}\);/, '主运行器必须注入图谱构建域所需上下文');

const orderedSections = [
  'S28 CogniGraph Builder P0（字段字典 · 节点测点绑定 · 批量坐标）',
  'S29 CogniGraph Builder P3（buildSixLayerPack 图谱→六层包正向断言）',
  'S30 CogniGraph Builder P4（importSubgraph 图谱子图→任务实例正向断言）',
];
let cursor = -1;
for (const name of orderedSections) {
  const next = domainSource.indexOf(`section('${name}')`);
  assert.ok(next > cursor, `缺少或乱序图谱构建 section：${name}`);
  cursor = next;
  assert.ok(!runnerSource.includes(`section('${name}')`), `主运行器不得残留已抽取 section：${name}`);
}

for (const injected of ['graphRepo', 'taskRepo', 'processRepo', 'ctxBuilder']) {
  assert.match(domainSource, new RegExp(`\\b${injected}\\b`), `图谱构建域必须使用注入依赖：${injected}`);
}
for (const forbidden of ['S33 P0-B1', 'S35 H1', 'S55 ML 隔离', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `图谱构建域越界包含后续夹具：${forbidden}`);
}

console.log('V6.3 Q1 graph-builder contract passed');
