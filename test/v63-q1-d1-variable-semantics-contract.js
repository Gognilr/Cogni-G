'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'd1-variable-semantics.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'd1-variable-semantics 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'd1-variable-semantics.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/d1-variable-semantics')"), '主运行器必须加载 D1 变量语义领域');
assert.ok(
  /const d1Result = await runD1VariableSemantics\(\{[\s\S]*?R, testDir, path, fs, db, dbMod, graphRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);[\s\S]*?db = d1Result\.db;/.test(runnerSource),
  '主运行器必须注入并接回 D1 变量语义领域数据库句柄',
);
assert.ok(domainSource.includes("section('SD1 "), 'D1 变量语义领域缺少 SD1 section');
assert.ok(!runnerSource.includes("section('SD1 "), '主运行器不得残留 SD1 section');
for (const injected of [
  'upsertField',
  'metadata_version',
  'variable_type',
  'variable_role',
  'page-process-graph.js',
  'dict:upsertField',
  'graph.edit',
  'return { db };',
]) {
  assert.ok(domainSource.includes(injected), 'D1 变量语义领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SE1 ", "section('SC1 ", 'runC1Provenance']) {
  assert.ok(!domainSource.includes(forbidden), 'D1 变量语义领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 d1-variable-semantics contract passed');
