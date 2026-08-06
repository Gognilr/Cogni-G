'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'f1-v47-migration.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'f1-v47-migration 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'f1-v47-migration.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/f1-v47-migration')"), '主运行器必须加载 F1 v47 迁移领域');
assert.ok(
  /const f1Result = await runF1V47Migration\(\{[\s\S]*?R, testDir, path, fs, db, dbMod, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);[\s\S]*?db = f1Result\.db;/.test(runnerSource),
  '主运行器必须注入并接回 F1 迁移领域数据库句柄',
);
assert.ok(domainSource.includes("section('SF1 "), 'F1 v47 迁移领域缺少 SF1 section');
assert.ok(!runnerSource.includes("section('SF1 "), '主运行器不得残留 SF1 section');
for (const injected of [
  'db-migrations',
  'production_batches',
  'batch_material_links',
  'batch_process_windows',
  'data_lineage_records',
  'batch_id',
  'V47_REVERSE_SQL',
  'MigrationError',
  'return { db };',
]) {
  assert.ok(domainSource.includes(injected), 'F1 v47 迁移领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SJ1 ", "section('SG5C ", 'runG5cThreeTierDisclosure']) {
  assert.ok(!domainSource.includes(forbidden), 'F1 v47 迁移领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 f1-v47-migration contract passed');
