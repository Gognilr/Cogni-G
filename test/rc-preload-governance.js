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
  // batchLineage.card 已于 V6.1 P4 接线：生产批次组装面板真实消费批次卡（来源证据/置信度/
  // 阻断项），因此它不再是 backend-only 豁免项，已从 BACKEND_ONLY_ALLOWLIST 摘除。
  ['econ.registerConversionFormula', 'econ:registerConversionFormula'],
  ['econ.approveConversionFormula', 'econ:approveConversionFormula'],
  ['econ.evaluateConversionFormula', 'econ:evaluateConversionFormula'],
  ['provenance.get', 'provenance:get'],
]);

const current = analyzeProject({ root: ROOT, today: '2026-07-28' });
assert.strictEqual(current.ok, true, JSON.stringify(current.errors, null, 2));
// 130：仍悬空的两项是 V6.1 B2 的 handoverTemplate.previewFacts / commitFacts（受控事实导入），
// 其渲染层消费者是 P6「操作员三步导入面板」，尚未开工。
// P4 已于 2026-07-30 接线 batchAssembly:* 与 batchLineage:card，这五个 channel 同时从
// BACKEND_ONLY_ALLOWLIST 摘除并获得真实消费者，故本计数未因 P4 上升。
// 这条基线"只降不升"：P6 接线后必须降回 128，不允许上抬掩盖新的悬空暴露。
assert.strictEqual(current.summary.exposedWithoutRenderer, 130);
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
