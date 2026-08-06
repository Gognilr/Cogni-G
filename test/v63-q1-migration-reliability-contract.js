'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'migration-reliability.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'migration-reliability 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'migration-reliability.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/migration-reliability')"), '主运行器必须加载 SM2-SQ4 迁移领域');
assert.ok(
  /const migrationResult = await runMigrationReliability\(\{[\s\S]*?R, path, testDir, fs, db, dbMod, crypto, C,[\s\S]*?V42_REVERSE_SQL,[\s\S]*?V57_REVERSE_SQL,[\s\S]*?\}\);[\s\S]*?db = migrationResult\.db;/.test(runnerSource),
  '主运行器必须注入迁移夹具依赖并接收迁移后的 db 单例',
);

const orderedPrefixes = [
  "section('SM2 ",
  "section('SM3 ",
  "section('SM4 ",
  "section('SQ1 ",
  "section('SQ4 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 SM2-SQ4 section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取迁移 section：' + prefix);
}

for (const injected of [
  'LATEST_PACK_ARTIFACTS',
  'MigrationError',
  'runMigrationDrill',
  'integrity_check',
  'foreign_key_check',
  'V42_REVERSE_SQL',
  'V43_RECREATE_RETIRED_SQL',
  'SQ4-4b',
  'pre-upgrade-v42-to-v',
]) {
  assert.ok(domainSource.includes(injected), '迁移领域必须保留关键契约：' + injected);
}

for (const forbidden of [
  "section('SMC2 ",
  "section('S115 ",
  "section('S117 ",
  'const V42_REVERSE_SQL',
  'test:v63-q1-productization',
]) {
  assert.ok(!domainSource.includes(forbidden), '迁移领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 migration-reliability contract passed');

