'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'task-lifecycle.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'task-lifecycle 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'task-lifecycle.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/task-lifecycle'\)/, '主运行器必须加载任务生命周期域模块');
assert.match(runnerSource, /await runTaskLifecycle\(\{[\s\S]*?db, taskRepo, processRepo, recommendRepo,[\s\S]*?promptRepo, limitsRepo,[\s\S]*?\}\);/, '主运行器必须注入任务生命周期域所需上下文');

const orderedSections = [
  'S14 任务状态机 12 状态验证',
  'S15 完整业务闭环（草稿 → 归档 17步）',
  'S16 许可证服务 Ed25519 验签',
  'S17 提示词模板 Repository',
  'S18 工业物理极值 Industrial Limits',
  'S19 批量写入压力（事务200条）',
];
let cursor = -1;
for (const name of orderedSections) {
  const next = domainSource.indexOf(`section('${name}')`);
  assert.ok(next > cursor, `缺少或乱序任务生命周期 section：${name}`);
  cursor = next;
  assert.ok(!runnerSource.includes(`section('${name}')`), `主运行器不得残留已抽取 section：${name}`);
}

for (const forbidden of ['S20 ML 服务', 'S21 上下文增强', 'S55 ML 隔离', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `任务生命周期域越界包含后续夹具：${forbidden}`);
}

for (const injected of ['stateMachine', 'licenseSvc', 'promptRepo', 'limitsRepo']) {
  assert.match(domainSource, new RegExp(`\\b${injected}\\b`), `任务生命周期域必须使用注入依赖：${injected}`);
}

console.log('V6.3 Q1 task-lifecycle contract passed');
