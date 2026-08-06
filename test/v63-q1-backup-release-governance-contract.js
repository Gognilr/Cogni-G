'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'backup-release-governance.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'backup-release-governance 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'backup-release-governance.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/backup-release-governance')"), '主运行器必须加载 SMF4/F5/SMF6 领域');
assert.ok(
  /await runBackupReleaseGovernance\(\{[\s\S]*?R, path, fs, section, t, skip, assert, assertEq,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入备份/发布领域依赖',
);

const orderedPrefixes = [
  "section('SMF4/F5 ",
  "section('SMF6 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 SMF4/F5/SMF6 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取备份 section：' + prefix);
}
for (const injected of [
  'snapshotArchiveDatabase',
  'decryptBackupFile',
  'validateStagedSqlite',
  'prepareMlAssets',
  'restore-stage-quarantine-',
  'restore-rollback-',
  'bundle-restore-journal.v1',
  'config.license',
  'scripts/secret-scan.js',
]) {
  assert.ok(domainSource.includes(injected), '备份/发布领域必须保留关键契约：' + injected);
}
for (const forbidden of [
  "section('SMU1 ",
  "section('SMC2 ",
  "section('SMS1 ",
  "section('SM2 ",
  'runPageAuthSafety',
]) {
  assert.ok(!domainSource.includes(forbidden), '备份/发布领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 backup-release-governance contract passed');

