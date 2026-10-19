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

const current = analyzeProject({ root: ROOT, today: '2026-07-14' });
assert.strictEqual(current.ok, true, current.errors.map(error => `${error.code}: ${error.message}`).join('\n'));
const feedbackPreload = current.contracts.preload.find(item => item.api === 'workflow.submitExecutionFeedback');
const feedbackHandler = current.contracts.handlers.find(item => item.channel === 'workflow:submitExecutionFeedback');
const feedbackConsumers = current.contracts.rendererCalls.filter(item => item.api === 'workflow.submitExecutionFeedback');
assert.deepStrictEqual(feedbackPreload.params.map(parameter => parameter.name), ['params']);
assert.deepStrictEqual(feedbackPreload.invokeArgs, ['params']);
assert.strictEqual(feedbackHandler.returnMode, 'ipc_result');
assert.ok(feedbackConsumers.some(consumer => consumer.resultMode === 'ipc_result'), 'decision center must inspect or unwrap IpcResult');

const brokenPreload = preloadSource.replace(/^\s*submitExecutionFeedback:.*\r?\n/m, '');
assert.notStrictEqual(brokenPreload, preloadSource, 'fixture must remove submitExecutionFeedback');
const missingFeedback = analyzeProject({
  root: ROOT,
  today: '2026-07-14',
  sourceOverrides: { 'src/main/preload.ts': brokenPreload },
});
assert.ok(errorCodes(missingFeedback).includes('RENDERER_WITHOUT_PRELOAD'));
assert.ok(errorCodes(missingFeedback).includes('HANDLER_WITHOUT_PRELOAD'));

// orphanReport remains a guarded renderer entry; scanOrphans is a retired handler
// kept only for direct main-process compatibility tests with a dated exception.
for (const channel of ['integrity:scanOrphans', 'integrity:orphanReport']) {
  const isRetiredHandler = channel === 'integrity:scanOrphans';
  assert.strictEqual(
    BACKEND_ONLY_ALLOWLIST.some(item => item.channel === channel),
    isRetiredHandler,
    isRetiredHandler
      ? 'scanOrphans retired handler must have a dated exception'
      : 'orphanReport must not remain a backend-only exception',
  );
  assert.ok(!current.errors.some(error => error.channel === channel));
}

const archiveException = BACKEND_ONLY_ALLOWLIST.find(item => item.channel === 'task:listArchived');
assert.ok(archiveException && archiveException.reason.length >= 24 && archiveException.owner && archiveException.reviewDate);
assert.ok(!current.errors.some(error => error.channel === 'task:listArchived'));

const missingArchiveException = analyzeProject({
  root: ROOT,
  today: '2026-07-14',
  backendOnlyAllowlist: BACKEND_ONLY_ALLOWLIST.filter(item => item.channel !== 'task:listArchived'),
});
assert.ok(missingArchiveException.errors.some(error => error.code === 'HANDLER_WITHOUT_PRELOAD' && error.channel === 'task:listArchived'));

const expiredArchiveException = analyzeProject({
  root: ROOT,
  today: '2026-07-14',
  backendOnlyAllowlist: BACKEND_ONLY_ALLOWLIST.map(item => item.channel === 'task:listArchived' ? { ...item, reviewDate: '2026-07-13' } : item),
});
assert.ok(expiredArchiveException.errors.some(error => error.code === 'INVALID_BACKEND_EXCEPTION' && /task:listArchived/.test(error.message)));

console.log('V5.7 W1/W2 IPC contract tests passed');
