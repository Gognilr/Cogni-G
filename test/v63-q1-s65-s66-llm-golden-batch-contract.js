'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const runnerSource = fs.readFileSync(path.join(root, 'test', 'run-tests.js'), 'utf8');
const domainPath = path.join(root, 'test', 'domains', 's65-s66-llm-golden-batch.js');
const domainSource = fs.readFileSync(domainPath, 'utf8');
const domain = require(domainPath);

assert.strictEqual(typeof domain.run, 'function', 's65-s66-llm-golden-batch 必须导出 run(ctx)');
assert.strictEqual(domain.run.constructor.name, 'AsyncFunction', 's65-s66-llm-golden-batch.run 必须是 async function');
assert.ok(runnerSource.includes("require('./domains/s65-s66-llm-golden-batch')"), '主运行器必须加载 S65-S66 域');
assert.ok(
  /await runS65S66LlmGoldenBatch\(\{[\s\S]*?R, path, dbMod, taskRepo, graphRepo, TaskStatus, promptRepo, section, t, skip, assert, assertEq, assertNotNull,[\s\S]*?\}\);/.test(runnerSource),
  '主运行器必须注入 S65-S66 域的原有依赖',
);
const orderedPrefixes = ["section('S65 LLM 桩端到端", "section('S66 黄金批次 getFieldValues"];
let cursor=-1;
for (const prefix of orderedPrefixes) {
  const next=domainSource.indexOf(prefix);
  assert.ok(next>cursor, '缺少或乱序 S65-S66 section：'+prefix);
  cursor=next;
  assert.ok(!runnerSource.includes(prefix), '主运行器不得残留已抽取 section：'+prefix);
}
for (const injected of ['startLlmStub', 'ML_PREDICT_SKIPPED_NO_PROCESS', 'TaskStatus.CALLING_MODEL', 'getFieldValues', 'value_number', 'actual_value_number']) {
  assert.ok(domainSource.includes(injected), 'S65-S66 域必须保留关键契约：'+injected);
}
for (const forbidden of ["section('S64 ", "section('S70 ", 'S76', 'S81', 'SMT1', 'SGX6']) {
  assert.ok(!domainSource.includes(forbidden), 'S65-S66 域越界包含其它夹具：'+forbidden);
}
console.log('V6.3 Q1 s65-s66-llm-golden-batch contract passed');

