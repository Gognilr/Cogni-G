/* V5.6 G4：首屏不加载 X6 图谱栈，首次路由进入才按依赖顺序加载。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const index = read('src/renderer/index.html');
const app = read('src/renderer/app.js');
const graph = read('src/renderer/pages/page-process-graph.js');

const deferred = [
  '../../node_modules/@antv/x6/dist/index.js',
  '../../node_modules/@antv/x6-plugin-export/dist/index.js',
  'pages/pg-node-types.js', 'pages/process-graph-api.js',
  'pages/process-graph-state.js', 'pages/process-graph-view.js', 'pages/page-process-graph.js'
];
for (const src of deferred) {
  assert(!index.includes('<script src="' + src + '"'), '图谱依赖不得在首屏静态加载：' + src);
  assert(app.includes("'" + src + "'"), '路由运行时必须声明完整图谱依赖：' + src);
}
// V6.8 Z1 ㉒：pid-symbols.js 不依赖 X6（registerPidSymbols 调用时才检查），但 window.pidMiniSymbol
// 被任务中心/任务数据编辑直接调用——必须常驻且先于这两页加载，且不得再进懒加载清单（重复执行会重置注册标记）。
{
  const pidAt = index.indexOf('<script src="pages/pid-symbols.js"');
  assert(pidAt >= 0, 'pid-symbols.js 必须首屏常驻加载（任务中心/数据编辑直接调用 pidMiniSymbol）');
  assert(pidAt < index.indexOf('<script src="pages/page-task-center.js"'), 'pid-symbols.js 必须先于任务中心加载');
  assert(pidAt < index.indexOf('<script src="pages/page-task-data-editor.js"'), 'pid-symbols.js 必须先于任务数据编辑加载');
  assert(!app.includes("'pages/pid-symbols.js'"), 'pid-symbols.js 不得再列入懒加载清单（会重复执行）');
}
assert(app.includes("'page-process-graph': ["), '必须为图谱页面声明按路由运行时');
assert(app.includes('function ensurePageRuntime(pageId)'), '路由须先确保页面运行时可用');
assert(app.includes('ensurePageRuntime(pageId).then'), '切页必须等待按需运行时后再渲染');
assert(graph.includes('leave_page-process-graph'), '离开图谱页必须释放其动画/画布资源');
console.log('V5.6 G4 static performance checks passed');
