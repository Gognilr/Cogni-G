'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'n01-sandbox-alias.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'n01-sandbox-alias 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'n01-sandbox-alias.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/n01-sandbox-alias')"), '主运行器必须加载 N-01 沙箱别名领域');
assert.ok(
  /await runN01SandboxAlias\(\{[\s\S]*?R, path, dbMod, auditRepo, graphRepo, taskRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 N-01 沙箱别名领域依赖',
);
assert.ok(domainSource.includes("section('S122 "), 'N-01 沙箱别名领域缺少 S122 section');
assert.ok(!runnerSource.includes("section('S122 "), '主运行器不得残留 S122 section');
for (const injected of [
  'desensitization-pipeline',
  'FIELD_ALIAS',
  'P2_AFFINE',
  'safe_range_min',
  'safe_range_max',
  'CRITICAL_RECOVERY_OVERFLOW',
  'F_9001',
  'restore',
]) {
  assert.ok(domainSource.includes(injected), 'N-01 沙箱别名领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SG3c ", "section('SN1 ", 'runG3cConfigurationChangeSet']) {
  assert.ok(!domainSource.includes(forbidden), 'N-01 沙箱别名领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 n01-sandbox-alias contract passed');
