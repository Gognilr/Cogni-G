'use strict';

/*
 * V6.7 J20 · 工艺范围默认值门（TC67-J20-PROCESS-SCOPE-DEFAULT）
 *
 * ── 现场 ────────────────────────────────────────────────────────────────
 * 首客机器上只建了一个工艺（fcc）。数据接入页顶部的「工艺范围」下拉按
 * "单/零工艺无需选择"**不显示**，于是 `_dgProcess` 永远是空串。
 * 而空串在下游不等于"就这一个工艺"，等于"没有工艺范围"：
 * LIMS 化验文件预览直接回 `NO_PROCESS_SCOPE` —— 界面原话
 * 「尚未选择工艺，不能匹配受控来源档案或复用已审批规则」。
 * 结果是真机实测的那样：420 条化验记录能导进去，但 7 个化验项目**每份文件都要人工重选一遍**，
 * 永远形不成可复用的已审批映射规则；回执的 `process_code` 也落成 NULL。
 *
 * **界面上无从选择的东西，不能拿"用户没选"当理由 fail-closed。**
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * 不变式：**下拉不显示 ⇔ 系统已经替用户定好范围**（有工艺时必须非空）。
 * 两个判据必须成对，不能一边改了另一边没跟上——这正是缺陷的形态。
 * 门直接执行渲染层里那两个函数的**真身**（从源码抽出后在沙箱里跑），不另抄一份实现。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const pagePath = path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js');
const source = fs.readFileSync(pagePath, 'utf8');

let passed = 0;
const ok = () => { passed += 1; };

/** 从渲染层源码里抽出某个 window.<name> = function ... }; 的**原文**并在沙箱里求值。 */
function loadRendererFunction(name) {
  const marker = `window.${name} = function`;
  const start = source.indexOf(marker);
  assert(start >= 0, `渲染层必须定义 window.${name}`);
  const end = source.indexOf('\n};', start);
  assert(end > start, `window.${name} 的定义未正常闭合`);
  const code = source.slice(start, end + 3);
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  const fn = sandbox.window[name];
  assert.strictEqual(typeof fn, 'function', `window.${name} 求值后不是函数`);
  return fn;
}

const resolveScope = loadRendererFunction('dgResolveProcessScope');
const shouldShowSelector = loadRendererFunction('dgShouldShowProcessSelector');
ok();

// ── ① 单工艺：范围必须自动落到那唯一的工艺 ────────────────────────────────
assert.strictEqual(resolveScope([{ process_code: 'fcc', process_name: '催化裂化' }], ''), 'fcc',
  '只有一个工艺时，工艺范围必须自动生效——界面此时根本不给选择入口');
ok();

// ── ② 零工艺 / 多工艺：保持"未限定"，系统不替用户挑 ───────────────────────
assert.strictEqual(resolveScope([], ''), '', '没有工艺时不得凭空造一个范围');
assert.strictEqual(resolveScope([{ process_code: 'fcc' }, { process_code: 'alkylation' }], ''), '',
  '多工艺时必须让用户自己选，系统不得替他挑一个');
ok();

// ── ③ 用户已选的范围不被覆盖 ─────────────────────────────────────────────
assert.strictEqual(
  resolveScope([{ process_code: 'fcc' }, { process_code: 'alkylation' }], 'alkylation'),
  'alkylation', '已经生效的工艺范围不得被默认逻辑改写');
assert.strictEqual(resolveScope([{ process_code: 'fcc' }], 'alkylation'), 'alkylation',
  '已经生效的工艺范围不得被默认逻辑改写（单工艺同样）');
ok();

// ── ④ 不变式：下拉不显示 ⇒ 有工艺时范围必须非空 ──────────────────────────
// 这一条是 J20 的本体：缺陷不是"少写了一个 if"，而是**两个判据走散了**——
// 界面按"无需选择"隐藏入口，后端按"未选择"拒绝服务。
for (let size = 0; size <= 3; size++) {
  const list = [];
  for (let i = 0; i < size; i++) list.push({ process_code: `pc_${i}`, process_name: `工艺${i}` });
  const shown = shouldShowSelector(list);
  const scope = resolveScope(list, '');
  if (!shown && size > 0) {
    assert(scope, `工艺数=${size} 时下拉不显示，但工艺范围仍为空——用户既选不了、系统也不替他定`);
  }
  if (shown) {
    assert.strictEqual(scope, '', `工艺数=${size} 时下拉是显示的，系统不应预先替用户选定`);
  }
}
ok();

// ── ⑤ 接线：解析出来的范围必须真的赋回页面状态 ───────────────────────────
const wiring = /_dgProcess\s*=\s*window\.dgResolveProcessScope\(/.test(source);
assert(wiring, '工艺清单加载后必须把解析结果赋回 _dgProcess，否则纯函数写了也白写');
const selectorWiring = /if \(!window\.dgShouldShowProcessSelector\(list\)\) return '';/.test(source);
assert(selectorWiring, '下拉显示判据必须走同一个函数，否则两侧会再次走散');
ok();

// ⑥ 旧 lab 页签已退役。执行真实流水线 → 三步导入 → 化验预览，只替换 IPC 端点。
async function previewScopes(processes) {
  const seen = [], host = {}, content = {};
  const ctx = {
    currentUserInfo: { role:'operator', id:1 }, t: s => s, escapeHtml: String,
    document: { getElementById: id => id === 'dgTabContent' ? content : id === 'dgOperatorImportHost' ? host : null },
    gwAction: Object.assign(s => s, {on: (_,s) => s}), gwRegisterActions() {}, gwSelect: () => '',
    api: {
      graph: { listProcesses: async () => ({ok:true, data:processes}) },
      limsImport: {
        pickFile: async () => ({ok:true, data:'lab.csv'}),
        previewOperator: async input => {
          seen.push([input.file_path,input.process_code]);
          return {ok:true, data:{automaticMapping:{status:'BLOCKED', blockReason:'synthetic'}}};
        },
      },
    },
  };
  ctx.window = ctx;
  vm.runInNewContext(source,ctx);
  vm.runInNewContext(fs.readFileSync(path.resolve(path.dirname(pagePath),'data-gateway/operator-import-panel.js'),'utf8'),ctx);
  const render = ctx.GwOperatorImport.render;
  let rendered;
  ctx.GwOperatorImport.render = (el,opts) => {
    assert.strictEqual(el,host);
    assert.strictEqual(opts.processCode,ctx._dgProcess || undefined);
    return rendered = render(el,opts);
  };
  await ctx._dgEnsureProcesses();
  await ctx._dgRenderPipelineTab();
  assert(rendered && content.innerHTML.includes('dgOperatorImportHost'));
  await rendered;
  assert(host.innerHTML.includes('op.pickLimsFile'));
  await ctx.GwOperatorImport.pickFile('lims');
  return seen;
}
(async () => {
  assert.deepStrictEqual(await previewScopes([{process_code:'fcc'}]), [['lab.csv','fcc']]);
  assert.deepStrictEqual(await previewScopes([{process_code:'fcc'},{process_code:'other'}]), [], '未选工艺不预览');
  ok();
  console.log('v67-j20-process-scope-default: ' + passed + '/7 passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
