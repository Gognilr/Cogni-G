/* V6.1 P2：导入流水线原地步骤面板——六步状态必须来自 pipeline.getState()，
 * 普通流程不再点按钮跳页签，新模块无内联 handler、动态内容均经 escapeHtml，四态文案齐全。
 * 规格：docs/V6.1/PLAN-导入流水线与生产批次闭环.md 4.2、4.3。node 静态契约测试，参照
 * test/v61-x1-dxf-entry.js 的写法：只做源码字符串断言，不依赖 DB/Electron 运行时。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const dgPath = path.join(__dirname, '..', 'src', 'renderer', 'pages', 'page-data-gateway.js');
const shellPath = path.join(__dirname, '..', 'src', 'renderer', 'pages', 'data-gateway', 'pipeline-shell.js');
const dg = fs.readFileSync(dgPath, 'utf8');
const shell = fs.readFileSync(shellPath, 'utf8');

// ── 定位 _dgRenderPipelineTab 函数体（下一个顶层函数/注释块之前）──────────────
const fnStart = dg.indexOf('async function _dgRenderPipelineTab()');
assert(fnStart !== -1, '应保留 _dgRenderPipelineTab 函数');
const fnEnd = dg.indexOf('function _dgPipelineBatchTaskCardHtml', fnStart);
assert(fnEnd !== -1 && fnEnd > fnStart, '应能定位 _dgRenderPipelineTab 函数体结束边界');
const fnBody = dg.slice(fnStart, fnEnd);

// ①普通流程不再调用 dg.switchTab(...)——原七段传送带的 4/5/6 步跳页签按钮已废掉。
assert(!/dg\.switchTab/.test(fnBody), '_dgRenderPipelineTab 函数体内不得再出现 dg.switchTab 的普通流程调用');
assert(/GwPipelineShell\.render/.test(fnBody), '_dgRenderPipelineTab 必须委托 GwPipelineShell.render 渲染六步面板');

// ②六步状态全部来自 pipeline.getState 返回值，不再用会话态变量推导 done/attention。
assert(!/unmapped\.length/.test(fnBody), '_dgRenderPipelineTab 不得再用 unmapped.length 推导步骤态');
assert(!/_dgPipelineAlignmentResult/.test(fnBody), '_dgRenderPipelineTab 不得再用 _dgPipelineAlignmentResult 推导步骤态');
assert(/window\.api\.pipeline\.getState/.test(shell), 'GwPipelineShell 必须调用 window.api.pipeline.getState 取六步状态');
// 允许模块顶部注释里提到这两个反面例子（说明设计边界），但不得出现在真正的可执行逻辑里。
const shellExecutable = shell.split('\n').filter(function (line) { return line.trim().indexOf('//') !== 0; }).join('\n');
assert(!/unmapped\.length/.test(shellExecutable), 'GwPipelineShell 不得用 unmapped.length 推导步骤态');
assert(!/_dgPipelineAlignmentResult/.test(shellExecutable), 'GwPipelineShell 不得用 _dgPipelineAlignmentResult 推导步骤态');
// 六步 code 必须与 src/shared/types/pipeline-state.ts 的 PipelineStepCode 一一对应，且渲染时按 steps[].status 取色/取文案。
['source', 'template', 'mapping', 'quality', 'steady_state', 'batch_assembly'].forEach(function (step) {
  assert(shell.indexOf("'" + step + "'") !== -1, 'GwPipelineShell 必须覆盖步骤 ' + step);
});
assert(/_findStep\(code\)/.test(shell) || /_findStep\(step\)/.test(shell), '传送带渲染必须按 pipeline.getState 返回的 steps 数组逐项取状态');

// ③新模块无内联 handler；动态内容均经 escapeHtml；事件走 gwAction/data-action。
assert(!/\bonclick\s*=/.test(shell), 'pipeline-shell.js 不得写内联 onclick');
assert(!/\bonchange\s*=/.test(shell), 'pipeline-shell.js 不得写内联 onchange');
assert(/gwAction\(/.test(shell) && /gwAction\.on\(/.test(shell), 'pipeline-shell.js 必须通过 gwAction/gwAction.on 走事件委托');
assert(/escapeHtml\(/.test(shell), 'pipeline-shell.js 必须使用 escapeHtml 转义动态内容');
// 抽查几处关键字段：回执字段经统一 row() 帮手（内部 escapeHtml(v)）渲染，批次组装批号直接 escapeHtml 包裹，不得裸拼接。
assert(/row\(t\('文件名'\), r\.fileName\)/.test(shell), '回执文件名必须经统一的 row() 转义帮手渲染');
assert(/escapeHtml\(v == null \|\| v === '' \? '-' : String\(v\)\)/.test(shell), 'row() 帮手内部必须对值调用 escapeHtml');
assert(/escapeHtml\(b\.batchNo \|\| b\.id\)/.test(shell), '批次组装批号必须经 escapeHtml');

// ④四态人语文案齐全：未开始/处理中/需处理/已完成 一一映射 NOT_STARTED/IN_PROGRESS/NEEDS_ACTION/COMPLETED。
const statusMap = { NOT_STARTED: '未开始', IN_PROGRESS: '处理中', NEEDS_ACTION: '需处理', COMPLETED: '已完成' };
Object.keys(statusMap).forEach(function (code) {
  var re = new RegExp("case '" + code + "':\\s*return t\\('" + statusMap[code] + "'\\)");
  assert(re.test(shell), 'statusLabel 必须把 ' + code + ' 映射为人语「' + statusMap[code] + '」');
});

// 新模块挂在受控命名空间，不新增散乱全局。
assert(/window\.GwPipelineShell\s*=\s*{/.test(shell), '模块必须挂在 window.GwPipelineShell 命名空间下');

console.log('V6.1 P2 pipeline in-place panel checks passed');
