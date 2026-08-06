'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'page-auth-safety.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'page-auth-safety 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'page-auth-safety.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/page-auth-safety')"), '主运行器必须加载 SMR2/SMF1-SMF3 领域');
assert.ok(
  /await runPageAuthSafety\(\{[\s\S]*?R, path, fs, db, crypto, settingsRepo, taskRepo, recommendRepo,[\s\S]*?section, t, skip, assert, assertEq,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入页面/认证安全领域依赖',
);

const orderedPrefixes = [
  "section('SMR2 ",
  "section('SMF1-V52 ",
  "section('SMF2-V52 ",
  "section('SMF3 ",
];
let cursor = -1;
for (const prefix of orderedPrefixes) {
  const next = domainSource.indexOf(prefix);
  assert.ok(next > cursor, '缺少或乱序 SMR2/SMF section：' + prefix);
  cursor = next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取页面/认证 section：' + prefix);
}
for (const injected of [
  'page-process-graph',
  'settingsRepo',
  'recommendRepo',
  'ipc-auth-gate',
  'callExternalModel',
  'requireAdmin',
  'ADMIN_ONLY_CAPABILITY_OPS',
  'PBKDF2',
]) {
  assert.ok(domainSource.includes(injected), '页面/认证安全领域必须保留关键契约：' + injected);
}
for (const forbidden of [
  "section('SMF4/F5 ",
  "section('SMF6 ",
  "section('SMC2 ",
  "section('SMS1 ",
  "section('SM2 ",
]) {
  assert.ok(!domainSource.includes(forbidden), '页面/认证安全领域越界包含其它夹具：' + forbidden);
}

console.log('V6.3 Q1 page-auth-safety contract passed');
