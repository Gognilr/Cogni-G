'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'audit-chain-qw1.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'audit-chain-qw1 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'audit-chain-qw1.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/audit-chain-qw1')"), '主运行器必须加载 SQW1 审计链领域');
assert.ok(
  /const auditChainResult = await runAuditChainQw1\(\{[\s\S]*?R, testDir, path, fs, db, dbMod, auditRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);[\s\S]*?db = auditChainResult\.db;/.test(runnerSource),
  '主运行器必须注入 SQW1 依赖并接回 db 句柄',
);
assert.ok(domainSource.includes("section('SQW1 "), 'SQW1 领域缺少 section');
assert.ok(!runnerSource.includes("section('SQW1 "), '主运行器不得残留 SQW1 section');
for (const injected of ['audit-chain-verify.js', 'verifyChain', 'computeAuditEntryHash', 'audit_archive_anchors', 'BACKUP_HISTORY_CLEARED', 'return { db }']) {
  assert.ok(domainSource.includes(injected), 'SQW1 领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SDBR ", "section('SME2 ", "section('SMX2 ", 'runShellNavigationUi']) {
  assert.ok(!domainSource.includes(forbidden), 'SQW1 领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 audit-chain-qw1 contract passed');

