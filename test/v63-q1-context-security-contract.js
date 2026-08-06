'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'context-security.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'context-security 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'context-security.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/context-security'\)/, '主运行器必须加载上下文与安全域模块');
assert.match(runnerSource, /await runContextSecurity\(\{[\s\S]*?R, path, fs, os,[\s\S]*?settingsRepo, mlBridge,[\s\S]*?\}\);/, '主运行器必须注入上下文与安全域所需上下文');
assert.match(runnerSource, /const \{ ctxBuilder \} = await runContextSecurity/, '主运行器必须接收后续图谱域使用的 ctxBuilder');
assert.match(domainSource, /return \{ ctxBuilder \};/, '上下文与安全域必须返回后续图谱域所需的 ctxBuilder');

const orderedSections = [
  'S20 ML 服务健康检查（需 ml_server 运行）',
  'S21 上下文增强（偏差比/数值时滞/语义摘要/因果拓扑）',
  'S22 归档快照持久化扁平特征 feature_context',
  'S23 causal_topology DAG 融合开关',
  'S24 安全修复回归（API Key / Backup / 密码规则 / CSS / Zip Slip / 静默保存）',
];
let cursor = -1;
for (const name of orderedSections) {
  const next = domainSource.indexOf(`section('${name}')`);
  assert.ok(next > cursor, `缺少或乱序上下文与安全域 section：${name}`);
  cursor = next;
  assert.ok(!runnerSource.includes(`section('${name}')`), `主运行器不得残留已抽取 section：${name}`);
}

for (const forbidden of ['S25 Phase 8', 'S26 Phase 8', 'S55 ML 隔离', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `上下文与安全域越界包含后续夹具：${forbidden}`);
}

for (const injected of ['load', 'mlBridge', 'ctxBuilder', 'graphRepo', 'settingsRepo']) {
  assert.match(domainSource, new RegExp(`\\b${injected}\\b`), `上下文与安全域必须使用注入依赖：${injected}`);
}

console.log('V6.3 Q1 context-security contract passed');
