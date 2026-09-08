'use strict';

/*
 * V6.6 G1 · TC66-GRAPH-VIZ-1-UI：渲染层静态契约。
 *
 * 这里守的是三条红线在**源码结构**上成立，而不是"跑起来看着对"：
 *
 *  · 红线二（动画必须有静态回退）：不确定性整段**零动画**。开了
 *    prefers-reduced-motion 的机器会通杀全部动画，若区间条靠动画表达，
 *    那台机器上等于什么都没发生。本门断言该段不含任何动画/定时器 API——
 *    这是结构性证明，比"再跑一遍看看"更强。
 *  · 红线三（CSP 禁内联）：该段不得拼任何 on* 内联事件属性。
 *  · 方案 §4「只改边绘制，不动节点位置」的同构要求：徽标必须走 X6 node tools，
 *    不得在叠加时改节点 x/y/width/height。
 *
 * 另加两条"不许编"：无区间时不得画条；六态的颜色、文案、英文词条必须齐全——
 * 缺一条就会在界面上退化成静默的灰色，用户分不出"没数据"和"坏了"。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const pagePath = path.join(root, 'src', 'renderer', 'pages', 'page-process-graph.js');
const source = fs.readFileSync(pagePath, 'utf8');
// V6.6：G1/G2 渲染层已按可维护性门搬进独立模块；段落断言读模块，接线断言仍读主文件。
const modulePath = path.join(root, 'src', 'renderer', 'pages', 'process-graph', 'uncertainty-propagation.js');
const moduleSource = fs.readFileSync(modulePath, 'utf8');
const enSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'locales', 'en.js'), 'utf8');

let passed = 0;
const tc = (id, description, fn) => { fn(); passed += 1; console.log(`${id} PASS ${description}`); };

/** 不确定性段：从 `_PG_UQ_TONE` 定义起到 `_pgOverlaySummary` 之前。 */
const startIndex = moduleSource.indexOf('var _PG_UQ_TONE');
assert(startIndex > 0, '渲染层缺少 G1 不确定性段');
const endIndex = moduleSource.indexOf('// ── G2 · 影响传播点亮', startIndex);
assert(endIndex > startIndex, '不确定性段边界解析失败');
const segment = moduleSource.slice(startIndex, endIndex);

const STATES = [
  'INTERVAL_NARROW', 'INTERVAL_WIDE', 'INTERVAL_WIDER_THAN_RANGE',
  'POINT_ESTIMATE_ONLY', 'NOT_NORMALIZABLE', 'NO_PREDICTION',
];

tc('TC66-G1-UI-1', '六态在渲染层的色与人语映射齐全，且与服务端状态字面量一一对应', () => {
  for (const state of STATES) {
    assert(new RegExp(state + '\\s*:').test(segment), `_PG_UQ_TONE/_PG_UQ_STATE_LABEL 缺少 ${state}`);
  }
  const toneBlock = segment.slice(segment.indexOf('var _PG_UQ_TONE'), segment.indexOf('var _PG_UQ_STATE_LABEL'));
  const labelBlock = segment.slice(segment.indexOf('var _PG_UQ_STATE_LABEL'), segment.indexOf('var _PG_UQ_NORMALIZATION_LABEL'));
  for (const state of STATES) {
    assert(toneBlock.includes(state), `色令牌缺 ${state}`);
    assert(labelBlock.includes(state), `人语缺 ${state}`);
  }
});

tc('TC66-G1-UI-2', '红线二：不确定性整段零动画，静态形态独立成立', () => {
  const banned = [
    /requestAnimationFrame/, /setInterval\s*\(/, /setTimeout\s*\(/,
    /animation\s*:/, /transition\s*:/, /@keyframes/, /\.animate\s*\(/,
  ];
  for (const pattern of banned) {
    assert(!pattern.test(segment), `不确定性段出现动画/定时器 API：${pattern}`);
  }
});

tc('TC66-G1-UI-3', '红线三：该段不拼任何内联事件属性，插值一律经 escapeHtml', () => {
  assert(!/\son[a-z]+\s*=\s*["']/i.test(segment), '出现内联事件属性');
  // 颜色令牌是进入 HTML 的动态值，同样必须包一层 escapeHtml。
  assert(!/style="color:'\s*\+\s*visual\.tone/.test(segment), '颜色令牌未经 escapeHtml 直接插值');
  assert(segment.includes('escapeHtml(visual.tone)'), '状态色必须经 escapeHtml');
});

tc('TC66-G1-UI-4', '徽标走 X6 node tools，叠加时不改节点坐标或尺寸', () => {
  assert(segment.includes('addTools'), '徽标未走 X6 node tools');
  assert(segment.includes('removeTools'), '缺少徽标清理');
  for (const pattern of [/\.position\s*\(/, /\.resize\s*\(/, /\bsetProp\s*\(\s*['"](x|y|width|height)/]) {
    assert(!pattern.test(segment), `不确定性段改动了节点几何：${pattern}`);
  }
  // 守能力不守实现：只要求 pgClearDataOverlay **确实调用**了摘徽标，不钉死它与
  // 哪条语句相邻——G2 往这里插了一行传播点亮的复位，钉相邻文本会假红。
  const clearStart = source.indexOf('window.pgClearDataOverlay = function () {');
  assert(clearStart > 0, '缺少 pgClearDataOverlay');
  const clearBody = source.slice(clearStart, source.indexOf('\n', clearStart));
  assert(/_pgClearUncertaintyBadges\(\)/.test(clearBody),
    '清除叠加时必须同步摘掉徽标，否则旧快照的区间条会留在新图上');
});

tc('TC66-G1-UI-5', '无区间/不可比时不画条——只画空轨道与叉号', () => {
  const badge = segment.slice(segment.indexOf('function _pgApplyUncertaintyBadges'), segment.indexOf('function _pgUncertaintyLegendHtml'));
  assert(/if\s*\(visual\.ratio\s*!=\s*null\)/.test(badge), '必须按 ratio 是否可用分支');
  const elseBranch = badge.slice(badge.indexOf('} else {'));
  assert(elseBranch.includes('uqNone'), '无区间分支必须画空轨道叉号');
  assert(!elseBranch.includes('uqFill'), '无区间分支不得画填充条——那会看成一个很窄的区间');
  // ratio 只在三个"有区间且可归一化"的状态里才被赋值，其余一律保持不可用。
  const visualFn = segment.slice(segment.indexOf('function _pgUncertaintyVisual'), segment.indexOf('/** 归一化宽度的人语百分比'));
  assert(visualFn.includes('var ratio = null;'), 'ratio 默认必须是不可用');
  assert(/state === 'INTERVAL_NARROW' \|\| state === 'INTERVAL_WIDE' \|\| state === 'INTERVAL_WIDER_THAN_RANGE'/.test(visualFn),
    'ratio 只允许在三个可归一化状态下被赋值');
});

tc('TC66-G1-UI-6', 'OOD 超域/近边界一律不给绿色，且只作用于真有预测的槽位', () => {
  const visual = segment.slice(segment.indexOf('function _pgUncertaintyVisual'), segment.indexOf('/** 归一化宽度的人语百分比'));
  assert(visual.includes("u.ood_applies"), 'OOD 必须以 ood_applies 为闸门');
  assert(/OUT_OF_DOMAIN'\s*\?\s*'var\(--color-danger\)'\s*:\s*'var\(--color-warning\)'/.test(visual),
    '超域/近边界必须改写为危险/警告色，不得沿用区间窄的绿色');
  assert(visual.includes('oodDegraded'), '缺少 OOD 降级判定');
});

tc('TC66-G1-UI-7', '六态与全部枚举文案在 en.js 有对应条目，不会在英文下退化成静默灰', () => {
  const literals = new Set();
  for (const rawLine of segment.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue;   // 注释不是界面文案
    const code = line.split('//')[0];
    for (const match of code.matchAll(/'([^'\n]*[一-龥][^'\n]*)'/g)) literals.add(match[1]);
  }
  const missing = [...literals].filter(text => !enSource.includes("'" + text + "'") && !enSource.includes('"' + text + '"'));
  assert.deepStrictEqual(missing, [], `en.js 缺少词条：${missing.join(' / ')}`);
  assert(literals.size >= 20, `不确定性段的中文文案只有 ${literals.size} 条，疑似被裁剪`);
});

tc('TC66-G1-UI-8', '不确定性表把来源、归一化口径与血缘逐列摊开，不只给一个颜色', () => {
  const panel = segment.slice(segment.indexOf('function _pgUncertaintyPanelHtml'));
  for (const column of ['量程占比', '区间来源', '归一化', '血缘']) {
    assert(panel.includes(column), `不确定性表缺列：${column}`);
  }
  assert(panel.includes('不是覆盖率保证'), '必须当场声明窄/宽只是视觉分档');
  assert(panel.includes('不是本工况判定'), '资格期 OOD 率必须与本工况判定分开说');
  assert(panel.includes('不臆造点估计'), 'ML 无预测时必须显式声明不臆造');
});

console.log(`TC66-GRAPH-VIZ-1-UI ${passed}/8 passed`);
if (passed !== 8) { console.error(`期望 8 项，实到 ${passed}`); process.exit(1); }
