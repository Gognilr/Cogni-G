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

// A tiny synthetic project exercises the gate itself, without adding a full repo scan per case.
const fixture = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cogni-ipc-arity-'));
try {
  fs.mkdirSync(path.join(fixture, 'src/main/ipc'), { recursive: true });
  fs.mkdirSync(path.join(fixture, 'src/renderer'));
  fs.writeFileSync(path.join(fixture, 'src/main/ipc/sample.ts'),
    "ipcMain.handle('sample:read', (_event, id: number, detail?: string) => null);");
  fs.writeFileSync(path.join(fixture, 'src/renderer/sample.js'),
    "window.api.sample.read(1); window.api.sample.read(1, 'full');");
  const check = body => analyzeProject({
    root: fixture, backendOnlyAllowlist: [], channelAliasAllowlist: [], criticalContracts: [],
    sourceOverrides: { 'src/main/preload.ts':
      "contextBridge.exposeInMainWorld('api', { sample: { read: (id: number, detail?: string) => " + body + " } });" },
  });
  const short = "ipcRenderer.invoke('sample:read', id)";
  const full = "ipcRenderer.invoke('sample:read', id, detail)";
  const mapping = 'PRELOAD_PARAM_MAPPING_MISMATCH';
  for (const body of [`detail === undefined ? ${short} : ${full}`, `detail !== undefined ? ${full} : (${short})`]) {
    const result = check(body);
    assert.deepStrictEqual(result.errors, [], body);
    assert.strictEqual(result.summary.preloadMethods, 1, 'branches must not duplicate an API');
  }
  for (const [body, code] of [
    [short, mapping],
    [`detail === undefined ? ${short} : ${short}`, mapping],
    [`detail === undefined ? ${full} : ${short}`, mapping],
    [`detail === undefined ? ${short} : ipcRenderer.invoke('sample:read', detail, id)`, mapping],
    [`detail !== undefined ? ${full} : ipcRenderer.invoke('sample:read')`, 'HANDLER_ARITY_MISMATCH'],
    [`detail === undefined ? ${short} : ipcRenderer.invoke('sample:read', id, detail, id)`, 'HANDLER_ARITY_MISMATCH'],
    [`detail === undefined ? ${short} : ipcRenderer.invoke('sample:other', id, detail)`, 'PRELOAD_CHANNEL_MISMATCH'],
  ]) assert.ok(errorCodes(check(body)).includes(code), body + ' must fail: ' + code);
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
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
