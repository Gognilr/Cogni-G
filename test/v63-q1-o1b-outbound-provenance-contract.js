'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'o1b-outbound-provenance.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'o1b-outbound-provenance 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'o1b-outbound-provenance.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/o1b-outbound-provenance')"), '主运行器必须加载 O1b 外发来源白名单领域');
assert.ok(
  /const o1bResult = await runO1bOutboundProvenance\(\{[\s\S]*?R, testDir, path, db, dbMod, processRepo, taskRepo, graphRepo, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);[\s\S]*?db = o1bResult\.db;/.test(runnerSource),
  '主运行器必须注入并接回 O1b 外发领域数据库句柄',
);
assert.ok(domainSource.includes("section('SO1B "), 'O1b 外发来源领域缺少 SO1B section');
assert.ok(!runnerSource.includes("section('SO1B "), '主运行器不得残留 SO1B section');
for (const injected of [
  'task-context-builder',
  'desensitization-pipeline',
  'projectOutboundProvenance',
  'toSourceClass',
  'field_classification',
  'external_send_allowed',
  'O1B_BLOCKED',
  'SENTINEL_',
  'return { db };',
]) {
  assert.ok(domainSource.includes(injected), 'O1b 外发来源领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SC2 ", "section('SB3 ", 'runB3SixLayerProvenance']) {
  assert.ok(!domainSource.includes(forbidden), 'O1b 外发来源领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 o1b-outbound-provenance contract passed');
