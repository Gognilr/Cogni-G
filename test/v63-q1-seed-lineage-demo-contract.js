'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'seed-lineage-demo.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'seed-lineage-demo 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'seed-lineage-demo.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/seed-lineage-demo')"), '主运行器必须加载 S101-S110 域');
assert.ok(
  /await runSeedLineageDemo\(\{[\s\S]*?R, path, fs, testDir, db, dbMod, taskRepo, recommendRepo, processRepo,[\s\S]*?section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入预制种子/谱系域原有依赖',
);
const orderedPrefixes = [
  "section('S101 V5.0 整改 G2/G3",
  "section('S102 V5.0 整改 G4",
  "section('S103 V5.0 整改 G5",
  "section('S104 V5.0 整改 G1",
  "section('S105 V5.0 整改 G7",
  "section('S107 V5.0 整改 G10/G11",
  "section('S109 V5.0 整改 G13",
  "section('S110 V5.0 整改 G6",
];
let cursor=-1;
for(const prefix of orderedPrefixes){
  const next=domainSource.indexOf(prefix);
  assert.ok(next>cursor,'缺少或乱序 S101-S110 section：'+prefix);
  cursor=next;
  assert.ok(!runnerSource.includes(prefix),'主运行器不得残留已抽取 section：'+prefix);
}
for(const injected of ['econ_carbon_factors', 'builtin-needle-coke-demo', 'batch_genealogy', 'local_knowledge_docs', 'Ed25519', 'demoDataService', 'pack_id']) {
  assert.ok(domainSource.includes(injected),'预制种子/谱系域必须保留关键契约：'+injected);
}
for(const forbidden of ["section('S98 ", "section('S113 ", "section('S115 ", 'S76-4', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden),'预制种子/谱系域越界包含其它夹具：'+forbidden);
}
console.log('V6.3 Q1 seed-lineage-demo contract passed');

