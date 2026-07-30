/* V6.1 P3：例外抽屉——四类例外原地处理，关闭后必须恢复「原回执 + 原步骤 + 原滚动位置」。
 * 规格：docs/V6.1/PLAN-导入流水线与生产批次闭环.md 4.3。node 静态契约测试，参照
 * test/v61-p2-pipeline-inplace.js：只做源码字符串断言，不依赖 DB/Electron 运行时。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const drawerPath = path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'pipeline-exception-drawer.js');
const shellPath = path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'pipeline-shell.js');
const htmlPath = path.join(root, 'src', 'renderer', 'index.html');
const drawer = fs.readFileSync(drawerPath, 'utf8');
const shell = fs.readFileSync(shellPath, 'utf8');
const html = fs.readFileSync(htmlPath, 'utf8');

// 可执行逻辑：剔除整行注释，避免"注释里提到了"被当成"代码里实现了"。
function executable(src) {
  return src.split('\n').filter(line => line.trim().indexOf('//') !== 0).join('\n');
}
const drawerCode = executable(drawer);
const shellCode = executable(shell);

// ── ① 四类例外齐全，且各有处理入口 ──────────────────────────────────────
const KINDS = ['UNMAPPED_TAG', 'QUALITY_EVENT', 'STEADY_CANDIDATE', 'ALIGNMENT_AMBIGUITY'];
for (const kind of KINDS) {
  assert(drawerCode.includes(kind), `例外类别 ${kind} 必须在抽屉模块中登记`);
}
assert(/_dgRenderMappingTab\(/.test(drawerCode), '未映射位号必须复用既有 _dgRenderMappingTab，不新写后端');
assert(/_dgRenderQualityTab\(/.test(drawerCode), '质量异常必须复用既有 _dgRenderQualityTab');
assert(/_dgRenderSteadyTab\(/.test(drawerCode), '稳态候选必须复用既有 _dgRenderSteadyTab');
assert(/_dgPipelineAlignmentPanelHtml\(/.test(drawerCode), '对齐歧义必须复用既有 _dgPipelineAlignmentPanelHtml');

// ── ② 关闭后恢复三要素：原回执、原步骤、原滚动位置 ───────────────────────
assert(/onClose\s*:/.test(drawerCode), '抽屉必须注册 onClose 回调，用于关闭后还原上下文');
assert(/scrollTop/.test(drawerCode), '必须记录并还原滚动位置');
assert(/restoreContext\s*\(/.test(drawerCode), '关闭后必须调用 GwPipelineShell.restoreContext 还原回执与步骤');
assert(/currentBatchId\s*\(/.test(drawerCode), '打开前必须快照当前回执');
assert(/currentStep\s*\(/.test(drawerCode), '打开前必须快照当前展开步骤');
// shell 侧必须真的导出这三个接口，否则抽屉调用的是不存在的方法（假绿防护）。
for (const api of ['currentBatchId', 'currentStep', 'restoreContext']) {
  assert(
    new RegExp(`${api}\\s*:\\s*${api}`).test(shellCode),
    `GwPipelineShell 必须导出 ${api}，否则例外抽屉的上下文还原调用不存在的方法`
  );
}
// 还原顺序：先恢复回执/步骤重绘，再还原滚动位置（新 DOM 未就位时 scrollTop 会被截断）。
assert(
  drawerCode.indexOf('restoreContext') < drawerCode.lastIndexOf('scrollTop'),
  '必须先还原回执/步骤并重绘，再还原滚动位置'
);

// ── ③ 键盘可达与焦点：复用 gwDrawer 已实现的 Esc + focus-trap + 焦点返还 ──
assert(/gwDrawer\s*\(/.test(drawerCode), '必须复用 ui-components.js 的 gwDrawer 抽屉壳');
const uiComponents = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'ui-components.js'), 'utf8');
assert(/e\.key === 'Escape'/.test(uiComponents), 'gwDrawer 必须实现 Esc 关闭（P3 依赖该行为）');
assert(/prevFocus\.focus\(\)/.test(uiComponents), 'gwDrawer 必须在关闭后把焦点还给触发元素（P3 依赖该行为）');

// ── ④ 例外入口只在确有例外时出现，且计数来自服务端聚合 ─────────────────────
assert(/blockedCount/.test(drawerCode) && /pendingCount/.test(drawerCode),
  '例外数量必须取自 pipeline:getState 的 blockedCount/pendingCount');
assert(/if\s*\(total\s*<=\s*0\)\s*return\s*''/.test(drawerCode),
  '没有例外时不得显示入口（应返回空串，由空状态负责）');
assert(/isFinite\(/.test(drawerCode), '数值必须显式校验有限值');
assert(/GwExceptionDrawer\.slotHtml/.test(shellCode),
  'pipeline-shell 必须把例外入口交给 GwExceptionDrawer.slotHtml 生成');

// ── ⑤ 渲染安全与事件规范 ────────────────────────────────────────────────
assert(!/onclick\s*=/i.test(drawer), '禁止内联 onclick，事件一律走 action registry');
assert(/gwRegisterActions\s*\(/.test(drawerCode), '必须通过 gwRegisterActions 注册动作');
assert(/gwAction\('ps\.openException'/.test(drawerCode), '例外入口必须用 gwAction 绑定');
// 所有插入抽屉的动态文本都必须过 escapeHtml。
const interpolations = drawer.match(/'\s*\+\s*(?!escapeHtml)[A-Za-z_$][\w$.]*\s*\+\s*'/g) || [];
assert.strictEqual(interpolations.length, 0,
  '动态内容必须经 escapeHtml 后再拼接，发现未转义插值：' + interpolations.join(' | '));

// ── ⑥ 不得自行增减前端计数冒充进度 ──────────────────────────────────────
assert(/notifyMutation|restoreContext/.test(drawerCode),
  '处理完成后必须让状态从数据库重新聚合，而不是本地改计数');
assert(!/\+\+|--\s*;/.test(drawerCode.replace(/for\s*\([^)]*\)/g, '')),
  '不得在抽屉内自增/自减计数冒充进度');

// ── ⑦ 脚本加载顺序：抽屉必须先于 shell 加载（shell 渲染时会调用它）───────────
const drawerIdx = html.indexOf('pipeline-exception-drawer.js');
const shellIdx = html.indexOf('pipeline-shell.js');
assert(drawerIdx !== -1, 'index.html 必须加载 pipeline-exception-drawer.js');
assert(shellIdx !== -1, 'index.html 必须加载 pipeline-shell.js');
assert(drawerIdx < shellIdx, '例外抽屉必须先于 pipeline-shell.js 加载');

console.log('V6.1 P3 exception drawer checks passed');
