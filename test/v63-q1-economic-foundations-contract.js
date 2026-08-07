'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 'economic-foundations.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 'economic-foundations 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 'economic-foundations.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/economic-foundations')"), '主运行器必须加载 S70/S71/S72/S73/S74/S75 域');
assert.ok(
  /await runEconomicFoundations\(\{[\s\S]*?R, path, crypto, dbMod, taskRepo, auditRepo, recommendRepo, graphRepo, promptRepo,[\s\S]*?section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入经济域原有依赖',
);
const orderedPrefixes = [
  "section('S70 V4.0 A3 经济账套",
  "section('S74 V4.0 C2 价值优化任务类型",
  "section('S71 V4.0 A2 经济核算底座",
  "section('S72 V4.0 A1 经济核算总览",
  "section('S73 V4.0 C1 经济脱敏",
  "section('S75 V4.0 C3 AI 建议经济影响评估",
];
let cursor=-1;
for (const prefix of orderedPrefixes) {
  const next=domainSource.indexOf(prefix);
  assert.ok(next>cursor, '缺少或乱序经济域 section：'+prefix);
  cursor=next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留经济域 section：'+prefix);
}
// 'semanticHashRef'：经济快照封签校验能力的当前入口。V6.3 O-6 收口前这里是
// 'crypto.createHash'——守的是同一件事（经济域夹具必须真的验封签），换实现就得换令牌，
// 否则这条契约要么恒红、要么退化成守着一个没人用的字符串。
for (const injected of ['econ_price_books', 'calcForTask', 'listSnapshots', 'semanticHashRef', 'classification', 'desensitizationPipeline', 'marginalImpact', 'promptRepo']) {
  assert.ok(domainSource.includes(injected), '经济域必须保留关键契约：'+injected);
}
for (const forbidden of ["section('S64 ", "section('S65 ", "section('S66 ", "section('S76 ", "section('S77 ", 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), '经济域越界包含其它夹具：'+forbidden);
}
console.log('V6.3 Q1 economic-foundations contract passed');
