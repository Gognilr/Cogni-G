'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'g1-file-adapters.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'g1-file-adapters 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'g1-file-adapters.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/g1-file-adapters')"), '主运行器必须加载 G1 文件适配器领域');
assert.ok(
  /const g1Result = await runG1FileAdapters\(\{[\s\S]*?R, testDir, path, fs, crypto, db, dbMod, graphRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);[\s\S]*?db = g1Result\.db;/.test(runnerSource),
  '主运行器必须注入并接回 G1 文件适配器领域数据库句柄',
);
assert.ok(domainSource.includes("section('SG1 "), 'G1 文件适配器领域缺少 SG1 section');
assert.ok(!runnerSource.includes("section('SG1 "), '主运行器不得残留 SG1 section');
for (const injected of [
  'file-adapters',
  'import-receipt-service',
  'historian-import-service',
  'FILE_ADAPTER_SIGNATURES',
  'V48_REVERSE_SQL',
  'source_declared_by',
  'source_declared_at',
  'sha256',
  'return { db };',
]) {
  assert.ok(domainSource.includes(injected), 'G1 文件适配器领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SA3S ", "section('SK1 ", 'runK1V50Migration']) {
  assert.ok(!domainSource.includes(forbidden), 'G1 文件适配器领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 g1-file-adapters contract passed');
