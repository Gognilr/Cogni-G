'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'core-foundation.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'core-foundation 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'core-foundation.run 必须是 async function');
assert.match(runnerSource, /require\('\.\/domains\/core-foundation'\)/, '主运行器必须加载基础域模块');
assert.match(runnerSource, /await runCoreFoundation\(\{[\s\S]*?db, dbMod,[\s\S]*?archiveSvc,[\s\S]*?\}\);/, '主运行器必须在模块加载和数据库初始化后注入基础域上下文');
assert.match(runnerSource, /const \{ existingTables, taskIds, tid0 \} = await runCoreFoundation/, '主运行器必须接收基础域后续状态');
assert.match(domainSource, /return \{ existingTables, taskIds, tid0 \};/, '基础域必须返回后续状态');

const orderedSections = [
  'S0  日志目录韧性',
  'S1  数据库初始化 & Schema',
  'S1-R1 V5.6 R1 运行清单内容快照',
  'S2  系统设置 Repository',
  'S3  分析任务 CRUD（5 种类型）',
  'S4  工艺建模（使用 processRepo 真实 API）',
  'S5  推荐建议 Repository',
  'S6  规则引擎 ConstraintRule',
  'S7  审计日志',
  'S8  字段分级矩阵',
  'S9  字段恢复审计',
  'S10 决策快照',
  'S11 工艺图谱 CogniGraph + 物理验证',
  'S12 反馈样本分层统计',
  'S13 SQLite 冷热分离运维状态',
];
let cursor = -1;
for (const name of orderedSections) {
  const next = domainSource.indexOf(`section('${name}')`);
  assert.ok(next > cursor, `缺少或乱序基础域 section：${name}`);
  cursor = next;
}

for (const forbidden of ['S14 任务状态机', 'S55 ML 隔离', 'S64', 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), `基础域越界包含后续夹具：${forbidden}`);
}

console.log('V6.3 Q1 core-foundation contract passed');
