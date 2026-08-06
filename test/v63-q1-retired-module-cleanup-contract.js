'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'retired-module-cleanup.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'retired-module-cleanup 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'retired-module-cleanup.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/retired-module-cleanup')"), '主运行器必须加载退役模块清理领域');
assert.ok(
  /await runRetiredModuleCleanup\(\{[\s\S]*?R, testDir, path, fs, db, dbMod, C,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入退役模块清理领域依赖',
);
assert.ok(domainSource.includes("section('SDBR "), '退役模块清理领域缺少 SDBR section');
assert.ok(!runnerSource.includes("section('SDBR "), '主运行器不得残留 SDBR section');
for (const injected of ['db-retire-noncore.js', 'collectRetiredNonCoreRows', 'purgeRetiredNonCoreRows', 'retire_noncore_fixture.db', 'db-migrations']) {
  assert.ok(domainSource.includes(injected), '退役模块清理领域必须保留关键契约：' + injected);
}
for (const forbidden of ["section('SV45 ", "section('SDF1 ", "section('SME2 ", 'runAuditChainQw1']) {
  assert.ok(!domainSource.includes(forbidden), '退役模块清理领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 retired-module-cleanup contract passed');

