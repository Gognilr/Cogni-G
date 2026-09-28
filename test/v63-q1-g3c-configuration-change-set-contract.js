'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'g3c-configuration-change-set.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'g3c-configuration-change-set 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'g3c-configuration-change-set.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/g3c-configuration-change-set')"), '主运行器必须加载 G3c 配置变更集领域');
assert.ok(
  /await runG3cConfigurationChangeSet\(\{[\s\S]*?R, path, db, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 G3c 配置变更集领域依赖',
);
assert.ok(domainSource.includes("section('SG3c "), 'G3c 配置变更集领域缺少 SG3c section');
assert.ok(!runnerSource.includes("section('SG3c "), '主运行器不得残留 SG3c section');
// R14（2026-09-29）：审核流程下线，领域改守「流程三层下线 + 直改补记 + 只读查询 + 配置版本闭环」。
for (const injected of [
  'configuration-change-set-service',
  'run-manifest-service',
  'submitForReview',
  'PENDING_REVIEW',
  'requires_four_eyes',
  'listRecords',
  'getRecord',
  'configuration_version',
  'registerAutoApplied',
  'config_version',
]) {
  assert.ok(domainSource.includes(injected), 'G3c 配置变更集领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('S122 ", "section('SN1 ", 'runN1ProductionEvidence']) {
  assert.ok(!domainSource.includes(forbidden), 'G3c 配置变更集领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 g3c-configuration-change-set contract passed');
