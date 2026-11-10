'use strict';
/**
 * TC64-GRAPH-HEADER（U1）+ TC64-PROC-DUP②（G2）—— 工艺组态页
 *
 * U1：页内重复标题必须删掉；视图说明不得单行省略截断；视图下拉每项要带功能后缀。
 * G2：「全部工艺」必须按工艺分区平移，**且偏移只作用于渲染配置，不回写库里的坐标**；
 *     分区要有工艺名标签；同位号要能分辨。
 *
 * 分区几何用真实函数算（把页面源码在受控上下文里求值后直接调用），
 * 不做"源码里出现了某个字符串就算过"的形状断言——那种门守的是实现不是能力。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const pagePath = path.join(root, 'src', 'renderer', 'pages', 'page-process-graph.js');
const viewPath = path.join(root, 'src', 'renderer', 'pages', 'process-graph-view.js');
const page = fs.readFileSync(pagePath, 'utf8');
const view = fs.readFileSync(viewPath, 'utf8');

const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

// ── U1 ─────────────────────────────────────────────────────────────────────
check('U1 页内重复标题已删除', () => {
  assert.ok(!page.includes("t('可视化工艺组态中心')"),
    '工具栏不得再重复页壳标题「工艺组态」；同一件事说两遍白占一行工具栏宽度');
});

check('U1 页壳标题仍在（删的是重复，不是把标题删没了）', () => {
  const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
  assert.ok(/'page-process-graph':\s*'工艺组态'/.test(app), '页壳标题必须保留');
});

check('U1 视图说明不再单行省略截断', () => {
  const m = page.match(/id="pgViewModeHint"[^>]*style="([^"]*)"/);
  assert.ok(m, '未找到 pgViewModeHint 的样式');
  const style = m[1];
  assert.ok(!/white-space:\s*nowrap/.test(style),
    '视图说明不得 nowrap——大字号档下会把唯一解释视图用途的文案裁成前几个字');
  assert.ok(/line-clamp:\s*2/.test(style), '应改为两行钳制');
  // V6.9：写死 max-width 会让一句说明在工具栏还有空位时被硬折成两行；宽度要随内容，两行钳制只作极窄兜底
  assert.ok(!/max-width\s*:/.test(style), '视图说明不得写死 max-width——会在有空位时被硬折成两行');
});

check('U1 视图说明挂 title 全文兜底', () => {
  assert.ok(/hint\.setAttribute\('title'/.test(page),
    '两行钳制仍可能放不下，必须挂 title 全文，钳制只能是视觉截断不能丢信息');
});

check('U1 视图下拉每项都带功能后缀', () => {
  // Z1 ㊽：视图清单从 VIEW_DEFINITIONS 源码里取（四视图已收成两个），不再在测试里写死
  const defs = view.slice(view.indexOf('var VIEW_DEFINITIONS = {'), view.indexOf('var ROLE_VIEWS'));
  const keys = [...defs.matchAll(/^ {4}([a-z]+): \{/gm)].map(m => m[1]);
  assert.ok(keys.length >= 2, `视图清单抽取失败：${keys}`);
  for (const key of keys) {
    const seg = view.slice(view.indexOf(`    ${key}: {`));
    const block = seg.slice(0, seg.indexOf('},'));
    assert.ok(/optionSuffixKey:\s*'[^']+'/.test(block), `${key} 视图缺少选项功能后缀`);
  }
  assert.ok(/optionSuffixKey/.test(page), '下拉构建必须真的把后缀拼进 option 文案');
});

// ── G2：用真实函数算分区几何 ────────────────────────────────────────────────
function loadPartitionApi(currentProcessCode) {
  // 只取分区相关的纯函数求值：它们不依赖 DOM，只依赖 _pgCurrentProcessCode。
  const start = page.indexOf('var _pgPartitionOffsets');
  const end = page.indexOf('function _pgBuildNodeConfig');
  assert.ok(start > 0 && end > start, '未找到 G2 分区实现段');
  const src = page.slice(start, end);
  const sandbox = { window: {}, _pgCurrentProcessCode: currentProcessCode, _pgGraph: null };
  vm.createContext(sandbox);
  vm.runInContext(src + '\n;({compute:_pgComputeProcessPartitions,offsetOf:_pgPartitionOffsetOf,'
    + 'boxes:function(){return _pgPartitionBoxes;},short:_pgProcessShortName});', sandbox);
  return vm.runInContext('({compute:_pgComputeProcessPartitions,offsetOf:_pgPartitionOffsetOf,'
    + 'boxes:function(){return _pgPartitionBoxes;},short:_pgProcessShortName})', sandbox);
}

// 两套工艺，坐标故意完全重叠——这正是实机「全部工艺」下叠成一团的成因。
const NODES = [
  { node_id: 'n1', node_code: 'C-101', process_code: 'needle_coke', x: 0,   y: 0 },
  { node_id: 'n2', node_code: 'F-01',  process_code: 'needle_coke', x: 200, y: 100 },
  { node_id: 'n3', node_code: 'C-101', process_code: 'alkylation',  x: 0,   y: 0 },
  { node_id: 'n4', node_code: 'F-01',  process_code: 'alkylation',  x: 200, y: 100 },
];

function boxOf(api, nodes, processCode) {
  const own = nodes.filter(n => n.process_code === processCode);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of own) {
    const off = api.offsetOf(n);
    const x = n.x + off.dx, y = n.y + off.dy;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x + 160);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y + 80);
  }
  return { minX, maxX, minY, maxY };
}

check('G2 未分区时两个工艺的包围盒确实相交（本门测得出旧缺陷）', () => {
  const api = loadPartitionApi('needle_coke');   // 单工艺视图 → 不分区
  api.compute(NODES);
  const a = boxOf(api, NODES, 'needle_coke');
  const b = boxOf(api, NODES, 'alkylation');
  const intersects = a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
  assert.ok(intersects, '夹具必须构造出真的会重叠的坐标，否则本门证明不了任何事');
});

check('G2「全部工艺」下两个工艺的包围盒不相交', () => {
  const api = loadPartitionApi('');
  api.compute(NODES);
  const a = boxOf(api, NODES, 'needle_coke');
  const b = boxOf(api, NODES, 'alkylation');
  const intersects = a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
  assert.ok(!intersects,
    `两个工艺的包围盒仍然相交：A=[${a.minX},${a.maxX}] B=[${b.minX},${b.maxX}]`);
});

check('G2 每个工艺都有分区标签', () => {
  const api = loadPartitionApi('');
  api.compute(NODES);
  const boxes = api.boxes();
  assert.strictEqual(boxes.length, 2, `应有 2 个分区，实际 ${boxes.length}`);
  const codes = boxes.map(b => b.process_code).sort();
  assert.strictEqual(codes.join(','), 'alkylation,needle_coke');
  for (const b of boxes) assert.ok(b.color, '分区必须有区分色');
  assert.ok(/__pg_partition_/.test(page), '必须真的把分区标签加进画布');
});

check('G2 单工艺视图不加任何偏移（不污染正常视图）', () => {
  const api = loadPartitionApi('needle_coke');
  api.compute(NODES);
  for (const n of NODES) {
    const off = api.offsetOf(n);
    assert.strictEqual(off.dx, 0, '单工艺视图不得平移');
    assert.strictEqual(off.dy, 0, '单工艺视图不得平移');
  }
});

check('G2 偏移只作用于渲染配置，不回写库里的坐标', () => {
  const before = JSON.stringify(NODES);
  const api = loadPartitionApi('');
  api.compute(NODES);
  NODES.forEach(n => api.offsetOf(n));
  assert.strictEqual(JSON.stringify(NODES), before,
    '分区计算不得改动节点对象自身的 x/y——库里的坐标是组态视图编辑的对象，不能被显示需求污染');
  assert.ok(!/nd\.x\s*=\s|node\.x\s*=\s/.test(page), '源码中不得出现对节点坐标的回写');
});

check('G2 跨工艺同位号可分辨', () => {
  assert.ok(/_pgProcessShortName/.test(page), '必须有工艺短名');
  const api = loadPartitionApi('');
  assert.strictEqual(api.short('needle_coke'), 'NC');
  assert.strictEqual(api.short('alkylation'), 'ALK');
  assert.ok(/prefix\s*=\s*'\['\s*\+\s*shortName/.test(page),
    '「全部工艺」下节点标签必须带工艺短名前缀，否则 C-101 与 C-101 无法区分');
});

console.log(`\n通过 ${passed.length} 项：`);
passed.forEach(n => console.log(`  ✓ ${n}`));
if (failed.length) {
  console.log(`\n失败 ${failed.length} 项：`);
  failed.forEach(n => console.log(`  ✗ ${n}`));
}
console.log(`\nTC64-GRAPH-HEADER + TC64-PROC-DUP②：${passed.length}/${passed.length + failed.length}`);
process.exit(failed.length ? 1 : 0);
