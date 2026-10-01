'use strict';

/**
 * V6.8 S2-3 · 研究类功能前端入口移除（R18，⚠）。
 *
 * 客户界面不再放「预测查询 / 调整收益矩阵 / 指标 Schema / 分析工具 / 目标反算 / 因果关系分析 / 数据来源链路 /
 * RAG 向量库 / 实际效果对照 / 敏感性分析 / 异常诊断」这些研究页签与「高级分析」开关，就绪度也不再列「机理发现 / 工况自动分群」。
 * 2026-09-30（负责人裁定 S2 待裁定 ③「不接受留到 S3-4」）：研究页签的渲染代码与 42 个动作注册一并删除，
 * dag-causal-tab.js / diagnosis-tab.js 两个模块整体删除，失去消费者的 28 个 preload 出口撤下；
 * 后端服务与 IPC handler 保留（S3 后台化要调用），通道登记为 backend-only 例外。
 * 本门在 vm 沙盘里加载真实的 page-ml-monitor.js（含其拆出的子文件）：
 *   ① 页签条恰为 模型门 / 服务状态 / 训练历史，没有「高级分析」开关；
 *   ② 三个保留页签照常渲染（模型门有登记入口，服务状态有训练入口，训练历史有版本刷新）；
 *   ③ 就绪度只发起 ml_train 一项能力查询，不再发 mechanism / clustering；
 *   该挡的仍挡（研究页签不可达，且没有被后门绕回）：
 *   ④ mlSwitchTab 传任一研究页签（含控制台直调）→ 回到模型门，不渲染研究面板；
 *   ⑤ 旧页面状态里存着研究页签 / advanced=true → 恢复后仍回到模型门，且不再有高级开关；
 *   ⑥ 页签条里没有任何研究页签的动作；
 *   ⑦ 后端能力没被拿掉：研究相关 IPC handler 仍注册；preload 已撤、通道登记为 backend-only 例外；
 *   ⑧ 保留页签的动作注册没丢（服务起停 / 模型门 / 训练 / 版本 / Python 路径），42 个研究动作一个不剩、研究渲染函数不复存在。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

const FILES = [
  'src/renderer/pages/page-ml-monitor.js',
  'src/renderer/pages/ml-monitor/qualification-form.js',
  'src/renderer/pages/ml-monitor/readiness-thresholds.js',
];
const RETIRED = [["ml.modelCardEvidence", "ml:modelCardEvidence"], ["ml.setSchema", "ml:setSchema"], ["ml.reverseInferSubmit", "ml:reverseInferSubmit"], ["ml.reverseInferCancel", "ml:reverseInferCancel"], ["ml.getPerformanceReport", "ml:getPerformanceReport"], ["ml.getTrustScoreCalibrationReport", "ml:getTrustScoreCalibrationReport"], ["ml.suggestSampling", "ml:suggestSampling"], ["ml.exportExperimentPlanCsv", "ml:exportExperimentPlanCsv"], ["ml.discoverCorrelations", "ml:discoverCorrelations"], ["ml.dataPoolColumns", "ml:dataPoolColumns"], ["ml.handleDiscoveredFormula", "ml:handleDiscoveredFormula"], ["ml.clusterInfo", "ml:clusterInfo"], ["ml.getFeatureLineage", "ml:getFeatureLineage"], ["ml.dagStatus", "ml:dagStatus"], ["ml.dagAnalysis", "ml:dagAnalysis"], ["ml.getCausalEdges", "ml:getCausalEdges"], ["ml.computeGainMatrix", "ml:computeGainMatrix"], ["ml.whatIfSweep", "ml:whatIfSweep"], ["ml.whatIfPoint", "ml:whatIfPoint"], ["ml.getBiasState", "ml:getBiasState"], ["ml.clearBiasState", "ml:clearBiasState"], ["settingsControl.getDagFusionEnabled", "settingsControl:getDagFusionEnabled"], ["settingsControl.setDagFusionEnabled", "settingsControl:setDagFusionEnabled"], ["diag.symptoms", "diag:symptoms"], ["diag.run", "diag:run"], ["diag.alignmentSuggestions", "diag:alignmentSuggestions"], ["rag.rebuild", "rag:rebuild"], ["rag.status", "rag:status"]];
const R18_REMOVED = ["ml.updateValidationMode", "ml.configBaselines", "ml.applySchemaFromPicker", "ml.clearSchema", "ml.loadSchemaMetrics", "ml.saveBaselineConfig", "ml.jumpToSchemaConfig", "ml.loadClusterInfo", "ml.suggestSampling", "ml.discoverInit", "ml.discoverRun", "ml.discoverHandle", "ml.samplingCreateTask", "ml.samplingExportPlan", "ml.addReverseTarget", "ml.addReverseConstraint", "ml.runEconOptimize", "ml.runReverseInferForm", "ml.runParetoInfer", "ml.clearReverseForm", "ml.cancelReverseJob", "ml.revTargetRemove", "ml.revConstrRemove", "ml.queryMLResult", "ml.runDagAnalysis", "ml.toggleDagFusion", "ml.loadFeatureLineage", "ml.rebuildRagIndex", "ml.loadRagStatus", "ml.whatIfSelectTask", "ml.whatIfToggleMode", "ml.whatIfActivateField", "ml.whatIfSliderInput", "ml.g2ClearBias", "ml.gainMatrixCompute", "ml.gainMatrixExportCsv", "ml.gainMatrixTaskChange", "ml.diagRun", "ml.diagClearSelection", "ml.diagShowAlignmentSuggestions", "ml.diagToggle", "ml.diagToggleDetail"];
const RESEARCH_TABS = ['predict', 'gainmatrix', 'schema', 'analysis', 'reverse', 'dag', 'lineage', 'rag', 'performance', 'whatif', 'diagnosis'];

function boot(over) {
  over = over || {};
  const page = { innerHTML: '' };
  const tab = { innerHTML: '' };
  const readinessQueries = [];
  // window.api：任何 ml.* / 其它调用都返回「未就绪」，页面脚本对失败分支本来就有兜底
  const stub = (name) => new Proxy({}, { get: (_t, fn) => (name === 'ml' && fn === 'readinessGet'
    ? async (params) => { readinessQueries.push(params); return { ok: false, error: { message: 'stub' } }; }
    : async () => ({ ok: false, error: { message: 'stub' } })) });
  const api = new Proxy({}, { get: (_t, ns) => stub(String(ns)) });
  const env = loadRenderer(FILES, {
    mlMonitorTab: over.tab || 'status',
    getPageContentEl: () => page,
    gwPanel: (o) => '<section>' + (o.title || '') + (o.actions || '') + (o.body || '') + '</section>',
    gwEmpty: (o) => '<div>' + ((o && (o.title || '')) || '') + '</div>',
    gwButton: (o) => '<button>' + ((o && o.label) || '') + '</button>',
    showSkeleton: () => {},
    ensureFieldMeta: async () => {},
    document: {
      getElementById: (id) => (id === 'mlTabContent' ? tab : (id === 'mlReadinessPanel' ? readinessPanel : null)),
      querySelectorAll: () => [],
    },
    window: { api },
  });
  const readinessPanel = { innerHTML: '' };
  return { env, page, tab, readinessPanel, readinessQueries, tabOf: () => env.context.mlMonitorTab };
}
const tabsIn = (html) => [...html.matchAll(/data-act="ml\.switchTab" data-arg="([^"]*)"/g)].map((m) => m[1]);

(async () => {
  await test('① 页签条恰为 模型门 / 服务状态 / 训练历史，没有「高级分析」开关', async () => {
    const s = boot();
    await s.env.call('renderMLMonitor');
    await settle();
    assert.deepStrictEqual(tabsIn(s.page.innerHTML), ['governance', 'status', 'history']);
    assert.ok(!s.page.innerHTML.includes('ml.toggleAdvanced'), '不应再有「高级分析」开关');
    for (const label of ['模型门', '服务状态', '训练历史']) assert.ok(s.page.innerHTML.includes(label), label);
    for (const label of ['预测查询', '调整收益矩阵', '指标 Schema', '分析工具', '目标反算', '因果关系分析', '数据来源链路', 'RAG 向量库', '实际效果对照', '敏感性分析', '异常诊断']) {
      assert.ok(!s.page.innerHTML.includes(label), `不应再出现研究页签「${label}」`);
    }
  });

  await test('② 三个保留页签照常渲染', async () => {
    const s = boot();
    await s.env.window.mlSwitchTab('governance'); await settle();
    assert.ok(s.tab.innerHTML.length > 200, '模型门应有内容');
    await s.env.window.mlSwitchTab('status'); await settle();
    assert.ok(s.tab.innerHTML.includes('ml.trainFromArchived'), '服务状态页签应保留训练入口');
    assert.ok(s.tab.innerHTML.includes('ml.pickAndTrainExcel'), '服务状态页签应保留 Excel 训练入口');
    assert.strictEqual(s.tabOf(), 'status');
    await s.env.window.mlSwitchTab('history'); await settle();
    assert.strictEqual(s.tabOf(), 'history');
    assert.ok(s.tab.innerHTML.length > 50, '训练历史应有内容');
  });

  await test('③ 就绪度只查 ml_train，不再查 mechanism / clustering', async () => {
    const s = boot();
    s.env.window._mlReadinessGetFn = async (params) => { s.readinessQueries.push(params); return { ok: false, error: { message: 'stub' } }; };
    await s.env.window.mlRefreshReadiness(); await settle();
    const caps = s.readinessQueries.map((q) => q && q.capability);
    assert.deepStrictEqual(caps.filter(Boolean), ['ml_train'], `实际查询 ${JSON.stringify(caps)}`);
    assert.ok(!/机理发现|工况自动分群|SINDy/.test(s.readinessPanel.innerHTML), '就绪度面板不应再出现研究能力');
    assert.strictEqual((s.readinessPanel.innerHTML.match(/ml-readiness-card/g) || []).length, 1, '就绪度应只剩一张卡');
  });

  await test('④ 该挡的仍挡：mlSwitchTab 传研究页签一律回到模型门，且不渲染研究面板', async () => {
    for (const tab of RESEARCH_TABS) {
      const s = boot();
      await s.env.window.mlSwitchTab(tab); await settle();
      assert.strictEqual(s.tabOf(), 'governance', `${tab} 应回到模型门，实际 ${s.tabOf()}`);
      for (const id of ['gmTaskSelect', 'mlRevTargetField', 'ragStatusPanel', 'perfReportPanel', 'diagSymptomPanel', 'mlDiscTarget', 'wiTaskSelect', 'mlSchemaPickerArea', 'mlLineageContent', 'dagStatusCard']) {
        assert.ok(!s.tab.innerHTML.includes(`id="${id}"`), `${tab} 不应渲染研究面板 ${id}`);
      }
    }
  });

  await test('⑤ 该挡的仍挡：旧页面状态里的研究页签 / advanced=true 恢复后回到模型门', async () => {
    const s = boot();
    const saved = s.env.window['getPageState_page-ml-monitor']();
    assert.deepStrictEqual(Object.keys(saved), ['tab'], '页面状态里不应再存 advanced');
    await s.env.window['applyPageState_page-ml-monitor']({ tab: 'reverse', advanced: true }); await settle();
    assert.strictEqual(s.tabOf(), 'governance');
    assert.deepStrictEqual(tabsIn(s.page.innerHTML), ['governance', 'status', 'history']);
    assert.ok(!s.page.innerHTML.includes('ml.toggleAdvanced'));
    // app.js 里的初值若被改成研究页签，整页渲染也回到模型门
    const t2 = boot({ tab: 'schema' });
    await t2.env.call('renderMLMonitor'); await settle();
    assert.strictEqual(t2.tabOf(), 'governance');
  });

  await test('⑥ 页签条与三个页签的渲染里没有任何研究页签的动作', async () => {
    const s = boot();
    await s.env.call('renderMLMonitor'); await settle();
    let html = s.page.innerHTML;
    for (const tab of ['governance', 'status', 'history']) { await s.env.window.mlSwitchTab(tab); await settle(); html += s.tab.innerHTML; }
    for (const action of ['ml.discoverRun', 'ml.runParetoInfer', 'ml.runReverseInferForm', 'ml.gainMatrixCompute', 'ml.whatIfSelectTask', 'ml.diagRun', 'ml.runDagAnalysis', 'ml.rebuildRagIndex', 'ml.applySchemaFromPicker', 'ml.queryMLResult', 'ml.suggestSampling']) {
      assert.ok(!html.includes(`data-act="${action}"`), `保留页签不应渲染 ${action}`);
    }
  });

  await test('⑦ 后端能力没被拿掉：研究 IPC handler 仍注册；preload 已撤、登记为 backend-only 例外', async () => {
    const ipcDir = path.join(root, 'src/main/ipc');
    const ipcSrc = fs.readdirSync(ipcDir).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(ipcDir, f), 'utf8')).join('\n');
    const preload = read('src/main/preload.ts');
    const contract = read('scripts/ipc-contract-check.js');
    for (const [api, channel] of RETIRED) {
      assert.ok(ipcSrc.includes(`ipcMain.handle('${channel}'`), `后端 ${channel} handler 应保留`);
      assert.ok(!preload.includes(`'${channel}'`), `preload 不应再暴露 ${api}`);
      assert.ok(contract.includes(`channel: '${channel}'`), `${channel} 应登记为 backend-only 例外`);
    }
    assert.ok(!/\bdiag:\s*\{/.test(preload) && !/\brag:\s*\{/.test(preload), 'diag / rag 命名空间应整体撤下');
  });

  await test('⑧ 保留页签的动作注册没丢', async () => {
    const s = boot();
    for (const action of ['ml.checkHealth', 'ml.startService', 'ml.restartService', 'ml.stopService', 'ml.switchTab', 'ml.refreshModelGovernance',
      'ml.registerCandidate', 'ml.registryValidate', 'ml.registryApprove', 'ml.registryActivate', 'ml.trainFromArchived', 'ml.pickAndTrainExcel',
      'ml.refreshVersions', 'ml.viewVersionSnapshot', 'ml.savePythonPath', 'ml.clearData']) {
      assert.strictEqual(typeof s.env.actions[action], 'function', `${action} 未注册`);
    }
    assert.strictEqual(s.env.actions['ml.toggleAdvanced'], undefined, 'ml.toggleAdvanced 应已移除注册');
    const left = R18_REMOVED.filter((a) => s.env.actions[a] !== undefined);
    assert.deepStrictEqual(left, [], '研究页签的动作注册应已全部删除');
    const pageSrc = FILES.map(read).join('\n');
    for (const fn of ['_buildPredictTabHtml', '_buildReverseTabHtml', '_buildSchemaTabHtml', '_buildAnalysisToolsTabHtml', '_buildLineageTabHtml', '_buildWhatIfTabHtml', '_buildGainMatrixTabHtml', 'queryMLResult', 'mlLoadRagStatus', 'mlLoadPerformanceReport', '_buildDagTabHtml', '_buildDiagnosisTabHtml']) {
      assert.ok(!new RegExp('(function ' + fn + '\\b|window\\.' + fn + '\\s*=)').test(pageSrc), `研究渲染函数 ${fn} 应已删除`);
    }
    for (const f of ['dag-causal-tab.js', 'diagnosis-tab.js']) {
      assert.ok(!fs.existsSync(path.join(root, 'src/renderer/pages/ml-monitor', f)), `${f} 应已删除`);
    }
  });

  console.log(`[V68-S2-ML-RESEARCH-ENTRY] ${passed}/${passed + failed} 通过`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
