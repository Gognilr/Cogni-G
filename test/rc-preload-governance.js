const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  analyzeProject,
  BACKEND_ONLY_ALLOWLIST,
} = require('../scripts/ipc-contract-check');

const ROOT = path.resolve(__dirname, '..');
const removed = new Map([
  // batchLineage.card 已于 V6.1 P4 接线：生产批次组装面板真实消费批次卡（来源证据/置信度/
  // 阻断项），因此它不再是 backend-only 豁免项，已从 BACKEND_ONLY_ALLOWLIST 摘除。
  ['econ.registerConversionFormula', 'econ:registerConversionFormula'],
  ['econ.approveConversionFormula', 'econ:approveConversionFormula'],
  ['econ.evaluateConversionFormula', 'econ:evaluateConversionFormula'],
  // V6.8 S2-3（R18）：研究页签渲染代码于 2026-09-30 删除，这些出口失去唯一消费者，摘除并保留 handler 为 backend-only 例外（供 S3 数据引擎调用）
  ['ml.modelCardEvidence', 'ml:modelCardEvidence'],
  ['ml.setSchema', 'ml:setSchema'],
  ['ml.reverseInferSubmit', 'ml:reverseInferSubmit'],
  ['ml.reverseInferCancel', 'ml:reverseInferCancel'],
  ['ml.getPerformanceReport', 'ml:getPerformanceReport'],
  ['ml.getTrustScoreCalibrationReport', 'ml:getTrustScoreCalibrationReport'],
  ['ml.suggestSampling', 'ml:suggestSampling'],
  ['ml.exportExperimentPlanCsv', 'ml:exportExperimentPlanCsv'],
  ['ml.discoverCorrelations', 'ml:discoverCorrelations'],
  ['ml.dataPoolColumns', 'ml:dataPoolColumns'],
  ['ml.handleDiscoveredFormula', 'ml:handleDiscoveredFormula'],
  ['ml.clusterInfo', 'ml:clusterInfo'],
  ['ml.getFeatureLineage', 'ml:getFeatureLineage'],
  ['ml.dagStatus', 'ml:dagStatus'],
  ['ml.dagAnalysis', 'ml:dagAnalysis'],
  ['ml.getCausalEdges', 'ml:getCausalEdges'],
  ['ml.computeGainMatrix', 'ml:computeGainMatrix'],
  ['ml.whatIfSweep', 'ml:whatIfSweep'],
  ['ml.whatIfPoint', 'ml:whatIfPoint'],
  ['ml.getBiasState', 'ml:getBiasState'],
  ['ml.clearBiasState', 'ml:clearBiasState'],
  ['settingsControl.getDagFusionEnabled', 'settingsControl:getDagFusionEnabled'],
  ['settingsControl.setDagFusionEnabled', 'settingsControl:setDagFusionEnabled'],
  ['diag.symptoms', 'diag:symptoms'],
  ['diag.run', 'diag:run'],
  ['diag.alignmentSuggestions', 'diag:alignmentSuggestions'],
  ['rag.rebuild', 'rag:rebuild'],
  ['rag.status', 'rag:status'],
]);
// V6.8：出口先于 S1-6/S1-7 撤出 preload，主进程 handler 再于 2026-09-30 负责人裁定一并删除——
// 整条通道不复存在：不暴露、不留 backend-only 例外、主进程不再注册。
const deleted = new Map([
  ['graph.getRetirementStatus', 'graph:getRetirementStatus'],
  ['graph.retireOldTables', 'graph:retireOldTables'],
  ['demo.install', 'demo:install'],
  ['plantCalendar.get', 'plantCalendar:get'],
  ['plantCalendar.coordinate', 'plantCalendar:coordinate'],
  ['provenance.get', 'provenance:get'],
  ['reconciliation.getModel', 'reconciliation:getModel'],
]);

const current = analyzeProject({ root: ROOT });
assert.strictEqual(current.ok, true, JSON.stringify(current.errors, null, 2));
// 123：2026-08-01 I2/C1 保留主进程批准入口后的当前事实。此前基线为 122，变化如下，保留以备后续追溯：
//  · B2 的 handoverTemplate.previewFacts / commitFacts 后端先行落地时曾把该数抬到 130；
//  · P4 接线 batchAssembly:* 与 batchLineage:card，五个 channel 同时从 BACKEND_ONLY_ALLOWLIST
//    摘除并获得真实消费者，故未再上抬；
//  · P6「操作员三步导入面板」消费了 previewFacts/commitFacts，两项悬空清零，回到 128。
//  · P7「管理员数据源接入配置台」被 index.html 正式加载并消费 sourceProfile 的
//    list/saveDraft/publish/disable/listLegacyExactMappings 与 fieldMapping.publishRevision，
//    六项悬空暴露清零；新增的 revision 历史/快照出口在同一波已有真实消费者，净值降至 122；
//  · I2/C1 保留 reconciliation.approveModel 作为主进程批准入口，当前由服务/IPC 契约与状态文档覆盖，净值为 123。
// 这条基线仍要求精确计数：后端先行的新暴露必须有明确 owner、引用和后续消费者计划，
// 不允许用宽松断言掩盖真正无人消费的悬空出口。
//  · V6.3 S4/S5/S6 一波（2026-08-03）把该数从 137 降至 133，四处变化逐条如下，
//    全部是"接上真实消费者"或"删除不可达出口"，没有一处是放宽断言换来的：
//     - S6 审批卡消费 outbound.approve / outbound.reject（−2）；
//     - S6 收尾把 outbound.getPending 接入审批单详情弹窗、outbound.listAudits
//       接入任务审批轨迹弹窗（−2），四个 outbound IPC 至此全部具备页面旅程；
//     - S4 的 accessScope.listAll 因全仓零消费者，已连同 handler 一并删除，
//       未计入本数（新增出口若无消费者，正确做法是不新增，而不是抬基线）；
//     - S4 的 listDictionary/listForUser/grant/revoke 与 S5 的 modelValidation.record/list
//       均在同波接入用户管理页与模型治理卡，故不抬升本数。
// Current source audit: zero live preload APIs without a direct renderer call;
// all 136 historical bridges were retired from preload in the R2 cleanup batches.
// V6.3 S1 settings-control namespace adds three test/source contract-only admin
// operations; R1 added four backend control methods and R2 now consumes those
// four from the existing decision center. Keep this exact so new unclassified
// or abandoned APIs cannot pass silently.
assert.strictEqual(current.summary.exposedWithoutRenderer, 0);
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
const mainIpcSource = fs.readdirSync(path.join(ROOT, 'src', 'main', 'ipc'))
  .filter(name => name.endsWith('.ts'))
  .map(name => fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc', name), 'utf8'))
  .join('\n');
for (const [api, channel] of deleted) {
  assert(!exposedApis.has(api), `${api} 不应继续暴露到 renderer`);
  assert(!backendChannels.has(channel), `${channel} 已删除，不应再留 backend-only 例外`);
  assert(!mainIpcSource.includes(`ipcMain.handle('${channel}'`), `${channel} 的主进程 handler 应已删除`);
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
  sourceOverrides: { 'src/main/preload.ts': preload },
});
assert(drift.errors.some(error =>
  error.code === 'UNCLASSIFIED_PRELOAD_EXPOSURE' && error.api === `task.${fakeMethod}`
));

console.log('[R-C] preload source-call classification / shrink / drift gate PASS');
