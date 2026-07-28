const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  analyzeProject,
  BACKEND_ONLY_ALLOWLIST,
} = require('../scripts/ipc-contract-check');

const ROOT = path.resolve(__dirname, '..');
const removed = new Map([
  ['plantCalendar.get', 'plantCalendar:get'],
  ['reconciliation.getModel', 'reconciliation:getModel'],
  ['batchLineage.card', 'batchLineage:card'],
  ['econ.registerConversionFormula', 'econ:registerConversionFormula'],
  ['econ.approveConversionFormula', 'econ:approveConversionFormula'],
  ['econ.evaluateConversionFormula', 'econ:evaluateConversionFormula'],
  ['provenance.get', 'provenance:get'],
]);

const current = analyzeProject({ root: ROOT, today: '2026-07-28' });
assert.strictEqual(current.ok, true, JSON.stringify(current.errors, null, 2));
assert.strictEqual(current.summary.exposedWithoutRenderer, 122);
for (const warning of current.warnings) {
  assert(Array.isArray(warning.classifications) && warning.classifications.length > 0);
  assert(Array.isArray(warning.references) && warning.references.length > 0);
}

const exposedApis = new Set(current.contracts.preload.map(entry => entry.api));
const backendChannels = new Set(BACKEND_ONLY_ALLOWLIST.map(entry => entry.channel));
for (const [api, channel] of removed) {
  assert(!exposedApis.has(api), `${api} 不应继续暴露到 renderer`);
  assert(backendChannels.has(channel), `${channel} 必须保留有 owner/reviewDate 的 backend-only 例外`);
}

// 门禁必须把新出现且没有源码、测试、文档、工具引用的 preload 暴露转红。
const preloadPath = path.join(ROOT, 'src', 'main', 'preload.ts');
const fakeMethod = ['rc', 'Unclassified'].join('');
const fakeChannel = ['rc', 'unclassified'].join(':');
const preload = fs.readFileSync(preloadPath, 'utf8').replace(
  /task:\s*\{/,
  `task: {\n    ${fakeMethod}: () => ipcRenderer.invoke('${fakeChannel}'),`,
);
const drift = analyzeProject({
  root: ROOT,
  today: '2026-07-28',
  sourceOverrides: { 'src/main/preload.ts': preload },
});
assert(drift.errors.some(error =>
  error.code === 'UNCLASSIFIED_PRELOAD_EXPOSURE' && error.api === `task.${fakeMethod}`
));

console.log('[R-C] preload source-call classification / shrink / drift gate PASS');
