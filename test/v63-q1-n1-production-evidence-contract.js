'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'n1-production-evidence.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'n1-production-evidence 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'n1-production-evidence.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/n1-production-evidence')"), '主运行器必须加载 N1 生产证据领域');
assert.ok(
  /await runN1ProductionEvidence\(\{[\s\S]*?R, path, db, dbMod, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 N1 生产证据领域依赖',
);
assert.ok(domainSource.includes("section('SN1 "), 'N1 生产证据领域缺少 SN1 section');
assert.ok(!runnerSource.includes("section('SN1 "), '主运行器不得残留 SN1 section');
for (const injected of [
  'production-evidence-gate-service',
  'EVIDENCE_GATE_VERSION',
  'QUALIFIED',
  'CONDITIONAL',
  'EXPERIMENTAL',
  'BLOCKED',
  'production_evidence_snapshots',
  'SERVER_DB_FACTS',
  'fail-closed',
  'normalizeDims',
]) {
  assert.ok(domainSource.includes(injected), 'N1 生产证据领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SG3c ", "section('SI1 ", 'runI1ReconciliationPrecision']) {
  assert.ok(!domainSource.includes(forbidden), 'N1 生产证据领域越界包含其他夹具：' + forbidden);
}

console.log('V6.3 Q1 n1-production-evidence contract passed');
