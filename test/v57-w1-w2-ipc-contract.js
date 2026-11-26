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

const current = analyzeProject({ root: ROOT });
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
  sourceOverrides: { 'src/main/preload.ts': brokenPreload },
});
assert.ok(errorCodes(missingFeedback).includes('RENDERER_WITHOUT_PRELOAD'));
assert.ok(errorCodes(missingFeedback).includes('HANDLER_WITHOUT_PRELOAD'));

for (const channel of ['integrity:scanOrphans', 'task:listArchived']) {
  assert(!current.contracts.handlers.some(item => item.channel === channel), channel);
  assert(!BACKEND_ONLY_ALLOWLIST.some(item => item.channel === channel), channel);
}
assert(current.contracts.preload.some(item => item.channel === 'integrity:orphanReport'));

const datedChannel = 'graph:getStats';
const datedException = BACKEND_ONLY_ALLOWLIST.find(item => item.channel === datedChannel);
assert.ok(datedException && datedException.reason.length >= 24 && datedException.owner && datedException.reviewDate);

const missingException = analyzeProject({
  root: ROOT,
  backendOnlyAllowlist: BACKEND_ONLY_ALLOWLIST.filter(item => item.channel !== datedChannel),
});
assert.ok(missingException.errors.some(error => error.code === 'HANDLER_WITHOUT_PRELOAD' && error.channel === datedChannel));

const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
const expiredException = analyzeProject({
  root: ROOT,
  backendOnlyAllowlist: BACKEND_ONLY_ALLOWLIST.map(item => item.channel === datedChannel ? { ...item, reviewDate: yesterday } : item),
});
assert.ok(expiredException.errors.some(error => error.code === 'INVALID_BACKEND_EXCEPTION' && error.message.includes(datedChannel)));

const regressionChannel = 'audit:listTaskFieldMappings';
const regressionException = BACKEND_ONLY_ALLOWLIST.find(item => item.channel === regressionChannel);
assert.strictEqual(regressionException?.verifiedBy, 'test/v57-s2a-audit-access.js');
for (const verifiedBy of ['test/removed-contract-fixture.js', 'test/rc-main-thread-boundary.js']) {
  const missingEvidence = analyzeProject({
    root: ROOT,
    backendOnlyAllowlist: BACKEND_ONLY_ALLOWLIST.map(item => item.channel === regressionChannel ? { ...item, verifiedBy } : item),
  });
  assert.ok(missingEvidence.errors.some(error =>
    error.code === 'INVALID_BACKEND_EXCEPTION' && error.message.includes(regressionChannel)));
}

console.log('V5.7 W1/W2 IPC contract tests passed');
