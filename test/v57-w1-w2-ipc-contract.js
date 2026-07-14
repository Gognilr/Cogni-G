#!/usr/bin/env node
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  BACKEND_ONLY_ALLOWLIST,
  analyzeProject,
} = require('../scripts/ipc-contract-check');

const ROOT = path.resolve(__dirname, '..');
const PRELOAD_PATH = path.join(ROOT, 'src', 'main', 'preload.ts');
const preloadSource = fs.readFileSync(PRELOAD_PATH, 'utf8');

function errorCodes(result) {
  return result.errors.map(error => error.code);
}

// 正例：当前 DOE 页面、preload 和 handler 完整，且页面消费 IpcResult。
const current = analyzeProject({ root: ROOT, today: '2026-07-14' });
assert.strictEqual(current.ok, true, current.errors.map(error => `${error.code}: ${error.message}`).join('\n'));
const doePreload = current.contracts.preload.find(item => item.api === 'doe.configureFactors');
const doeHandler = current.contracts.handlers.find(item => item.channel === 'doe:configureFactors');
const doeConsumers = current.contracts.rendererCalls.filter(item => item.api === 'doe.configureFactors');
assert.deepStrictEqual(doePreload.params.map(parameter => parameter.name), ['campaignId', 'factors', 'token']);
assert.deepStrictEqual(doePreload.invokeArgs, ['campaignId', 'factors', 'token']);
assert.strictEqual(doeHandler.returnMode, 'ipc_result');
assert.ok(doeConsumers.some(consumer => consumer.resultMode === 'ipc_result'), 'DOE 页面必须检查或解包 IpcResult');

// 反例：复现审查发现的 W1 缺口——页面和 handler 存在，但 preload 漏暴露。
const brokenPreload = preloadSource.replace(/^\s*configureFactors:.*\r?\n/m, '');
assert.notStrictEqual(brokenPreload, preloadSource, '测试夹具必须能移除 configureFactors');
const missingDoe = analyzeProject({
  root: ROOT,
  today: '2026-07-14',
  sourceOverrides: { 'src/main/preload.ts': brokenPreload },
});
assert.ok(errorCodes(missingDoe).includes('RENDERER_WITHOUT_PRELOAD'));
assert.ok(errorCodes(missingDoe).includes('HANDLER_WITHOUT_PRELOAD'));

// 正例：W6 修复态入口已暴露给受认证/修复态闸保护的 renderer，不得继续留在 backend-only allowlist。
for (const channel of ['integrity:scanOrphans', 'integrity:orphanReport']) {
  assert.ok(!BACKEND_ONLY_ALLOWLIST.some(item => item.channel === channel), `${channel} 不得保留过期 backend-only 例外`);
  assert.ok(!current.errors.some(error => error.channel === channel));
}

// 正例：旧 task:archive 只保留稳定拒绝，必须有到期复核的 owned exception。
const archiveException = BACKEND_ONLY_ALLOWLIST.find(item => item.channel === 'task:archive');
assert.ok(archiveException && archiveException.reason.length >= 24 && archiveException.owner && archiveException.reviewDate);
assert.ok(!current.errors.some(error => error.channel === 'task:archive'));

// 反例：删掉 owned exception 后，backend-only handler 必须让门禁失败。
const missingArchiveException = analyzeProject({
  root: ROOT,
  today: '2026-07-14',
  backendOnlyAllowlist: BACKEND_ONLY_ALLOWLIST.filter(item => item.channel !== 'task:archive'),
});
assert.ok(missingArchiveException.errors.some(error => error.code === 'HANDLER_WITHOUT_PRELOAD' && error.channel === 'task:archive'));

// 反例：过期复核日期不能长期静默留在 allowlist。
const expiredArchiveException = analyzeProject({
  root: ROOT,
  today: '2026-07-14',
  backendOnlyAllowlist: BACKEND_ONLY_ALLOWLIST.map(item => item.channel === 'task:archive' ? { ...item, reviewDate: '2026-07-13' } : item),
});
assert.ok(expiredArchiveException.errors.some(error => error.code === 'INVALID_BACKEND_EXCEPTION' && /task:archive/.test(error.message)));

console.log('V5.7 W1/W2 IPC contract tests passed');
