'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'j1-v52-economic-migration.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'j1-v52-economic-migration 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'j1-v52-economic-migration.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/j1-v52-economic-migration')"), '主运行器必须加载 J1 v52 迁移领域');
assert.ok(
  /const j1Result = await runJ1V52EconomicMigration\(\{[\s\S]*?R, testDir, path, fs, db, dbMod, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);[\s\S]*?db = j1Result\.db;/.test(runnerSource),
  '主运行器必须注入并接回 J1 迁移领域数据库句柄',
);
assert.ok(domainSource.includes("section('SJ1 "), 'J1 v52 迁移领域缺少 SJ1 section');
assert.ok(!runnerSource.includes("section('SJ1 "), '主运行器不得残留 SJ1 section');
for (const injected of [
  'db-migrations',
  'conversion_formulas',
  'economic_calculation_runs',
  'economic_calculation_lines',
  'batch_economic_results',
  'V52_REVERSE_SQL',
  'MigrationError',
  'return { db };',
]) {
  assert.ok(domainSource.includes(injected), 'J1 v52 迁移领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SK1 ", "section('SF1 ", 'runF1V47Migration']) {
  assert.ok(!domainSource.includes(forbidden), 'J1 v52 迁移领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 j1-v52-economic-migration contract passed');
