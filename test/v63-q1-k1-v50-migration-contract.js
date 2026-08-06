'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'k1-v50-migration.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'k1-v50-migration 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'k1-v50-migration.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/k1-v50-migration')"), '主运行器必须加载 K1 v50 迁移领域');
assert.ok(
  /const k1Result = await runK1V50Migration\(\{[\s\S]*?R, testDir, path, fs, db, dbMod, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);[\s\S]*?db = k1Result\.db;/.test(runnerSource),
  '主运行器必须注入并接回 K1 迁移领域数据库句柄',
);
assert.ok(domainSource.includes("section('SK1 "), 'K1 v50 迁移领域缺少 SK1 section');
assert.ok(!runnerSource.includes("section('SK1 "), '主运行器不得残留 SK1 section');
for (const injected of [
  'db-migrations',
  'model_qualifications',
  'model_validation_runs',
  'production_evidence_snapshots',
  'configuration_change_sets',
  'configuration_change_items',
  'V50_REVERSE_SQL',
  'MigrationError',
  'return { db };',
]) {
  assert.ok(domainSource.includes(injected), 'K1 v50 迁移领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SG1 ", "section('SJ1 ", 'runJ1V52EconomicMigration']) {
  assert.ok(!domainSource.includes(forbidden), 'K1 v50 迁移领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 k1-v50-migration contract passed');
