'use strict';
/**
 * TC64-PIPELINE-ENTRY / TC64-FAMILY-FILTER —— V6.4 U6/U7 反例门
 *
 * 静态源码断言，风格对齐 test/v63-q1-whatif-scaleup-ui-contract.js：不起 Electron，直接读取
 * 渲染层源文件文本，断言"修复前必然为假、修复后必然为真"的关键片段是否存在/消失。
 *
 * U5（报告时间语义）未纳入本文件：根因排查确认 `_buildReportHtml` / `_buildReportEvidenceHtml`
 * 及打印/导出/验证报告的全部逻辑唯一定位于 src/renderer/pages/page-task-center.js，该文件在本任务
 * 的文件所有权表中明确排除（由并行执行者持有），越界修改会与其冲突，因此本轮未实现 U5，
 * 也就没有"改后应变绿"的断言可写。详见任务报告。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const dgSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js'), 'utf8');
const shellSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'pipeline-shell.js'), 'utf8');
const scaleupSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');
const cssSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8');

const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

function extractFunction(source, fnNamePattern) {
  const m = source.match(fnNamePattern);
  if (!m) return '';
  const start = m.index;
  // 简单的花括号计数取函数体，足以覆盖本文件内无字符串花括号干扰的场景。
  let depth = 0, i = start, seenOpen = false;
  for (; i < source.length; i++) {
    if (source[i] === '{') { depth++; seenOpen = true; }
    else if (source[i] === '}') { depth--; if (seenOpen && depth === 0) { i++; break; } }
  }
  return source.slice(start, i);
}

// ── U6 · 导入流水线首屏可操作性（TC64-PIPELINE-ENTRY）──────────────────────

check('U6-1：admin 默认视图已改为三步导入（不再硬编码 pipeline），且持久化用户上次选择', () => {
  const fn = extractFunction(dgSource, /function _dgDefaultPipelineView\(\)/);
  assert.ok(fn, '找不到 _dgDefaultPipelineView 函数体');
  assert.ok(!/return role === 'admin' \? 'pipeline' : 'operator';/.test(fn),
    '仍是旧实现：admin 默认直接返回 pipeline，未改为三步导入');
  assert.ok(/localStorage\.getItem/.test(fn), '默认视图函数未读取 localStorage，不构成"持久化用户上次选择"');
  assert.ok(/: 'operator';/.test(fn), '无历史选择时的兜底默认值必须是 operator（三步导入）');
});

check('U6-2：视图切换会把用户选择写入 localStorage（下次进页沿用）', () => {
  const fn = extractFunction(dgSource, /window\.dgPipelineSwitchView = function/);
  assert.ok(fn, '找不到 dgPipelineSwitchView 函数体');
  assert.ok(/localStorage\.setItem/.test(fn), '切换视图时未写入 localStorage，不构成持久化');
});

check('U6-3：两个主导入操作已提升到视图切换同一行、且为主按钮样式', () => {
  const fn = extractFunction(dgSource, /function _dgPipelineViewSwitchHtml\(\)/);
  assert.ok(fn, '找不到 _dgPipelineViewSwitchHtml 函数体');
  assert.ok(/dg\.pipelineStartImport/.test(fn) && /dg\.pipelinePickLims/.test(fn),
    '视图切换行内未包含"导入时序文件"/"导入 LIMS 化验文件"两个主操作');
  // Z1 界面普查：原断言认的是 gw-btn-primary——样式表里根本没有这个类，门绿着、按钮却是次要样式。
  // 改为认组件真实生效的主按钮写法 `gw-btn primary`，并核对该样式确实存在。
  const importBtnMatches = fn.match(/class="gw-btn primary"[^>]*dg\.pipeline(StartImport|PickLims)/g)
    || fn.match(/gw-btn primary[\s\S]{0,80}?dg\.pipeline(StartImport|PickLims)/g);
  assert.ok(importBtnMatches && importBtnMatches.length >= 2, '两个主导入操作未使用主按钮样式（gw-btn primary）');
  assert.ok(/\.gw-btn\.primary\s*\{/.test(fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8')), '样式表缺少 .gw-btn.primary');
});

check('U6-4：第 1 步「文件与来源」面板内已补导入按钮（此前只有只读信息）', () => {
  const fn = extractFunction(shellSource, /function _sourcePanelHtml\(\)/);
  assert.ok(fn, '找不到 _sourcePanelHtml 函数体（导入流水线第 1 步面板）');
  assert.ok(/dg\.pipelineStartImport/.test(fn), '第 1 步面板内未出现导入时序文件按钮');
  assert.ok(/dg\.pipelinePickLims/.test(fn), '第 1 步面板内未出现导入 LIMS 化验文件按钮');
});

check('U6-5：步骤卡片补了 hover/focus 可点提示（CSS 类 + 伪类）', () => {
  const fn = extractFunction(shellSource, /function _conveyorHtml\(\)/);
  assert.ok(fn, '找不到 _conveyorHtml 函数体（六步传送带）');
  assert.ok(/ps-step-card/.test(fn), '传送带卡片未挂 ps-step-card 类');
  assert.ok(/\.ps-step-card:hover/.test(cssSource), 'styles.css 缺 .ps-step-card:hover 规则');
  assert.ok(/\.ps-step-card:focus-visible/.test(cssSource), 'styles.css 缺 .ps-step-card:focus-visible 规则');
});

// ── U7 · 推演族速览筛选与下钻（TC64-FAMILY-FILTER）──────────────────────────

check('U7-1：补了级别对 + 族标签筛选下拉，且族标签下拉复用已缓存的 window._scaleupFamilyTagOptions', () => {
  assert.ok(/'scaleup\.familyFilterLevel'/.test(scaleupSource), '未注册 scaleup.familyFilterLevel action');
  assert.ok(/'scaleup\.familyFilterTag'/.test(scaleupSource), '未注册 scaleup.familyFilterTag action');
  const fn = extractFunction(scaleupSource, /window\.scaleupRenderFamilySummaryBox = async function/);
  assert.ok(fn, '找不到 scaleupRenderFamilySummaryBox 函数体');
  assert.ok(/window\._scaleupFamilyTagOptions/.test(fn) && /tagOptions\.map/.test(fn),
    '族标签下拉未消费缓存的 window._scaleupFamilyTagOptions（此前写了从未读）');
  assert.ok(/_scaleupFamilyFilterLevel/.test(fn) && /_scaleupFamilyFilterTag/.test(fn),
    '族列表渲染未按筛选状态过滤');
});

check('U7-2：族行可点击下钻，推演记录列表按该族过滤', () => {
  const fn = extractFunction(scaleupSource, /window\.scaleupRenderFamilySummaryBox = async function/);
  assert.ok(/gwAction\('scaleup\.familyRowClick'/.test(fn), '族行未绑定点击下钻 action');
  const runsFn = extractFunction(scaleupSource, /window\.scaleupRenderRunsBox = async function/);
  assert.ok(runsFn, '找不到 scaleupRenderRunsBox 函数体');
  assert.ok(/_scaleupFamilyRunFilter/.test(runsFn) && /runs\.filter/.test(runsFn),
    '推演记录列表渲染未按 _scaleupFamilyRunFilter 过滤（族下钻未联动列表）');
});

check('U7-3：空态区分「0 条推演」与「同级别对不足 2 条」两种情形，并给开始推演入口', () => {
  const fn = extractFunction(scaleupSource, /window\.scaleupRenderFamilySummaryBox = async function/);
  assert.ok(fn, '找不到 scaleupRenderFamilySummaryBox 函数体');
  assert.ok(/totalRunCount === 0/.test(fn), '空态未按项目总推演数区分"0 条推演"情形');
  assert.ok(/scaleup\.focusRunWizard/.test(fn), '空态未提供「开始推演」入口');
});

// ── 汇总 ─────────────────────────────────────────────────────────────────
console.log(`V6.4 U5/U6/U7 UI 反例门：通过 ${passed.length} / 失败 ${failed.length}`);
passed.forEach(name => console.log('  ✓ ' + name));
if (failed.length) {
  failed.forEach(msg => console.error('  ✗ ' + msg));
  process.exit(1);
}
