'use strict';
/*
 * V6.7 J51：抽屉底部的按钮必须真的点得到。
 *
 * 缺陷原状（2026-09-18 装机实测，专家决策链）：
 *   驳回原因抽屉里勾了标签、「确认驳回」也从禁用变成可点，但一点**什么都不发生**——
 *   库里 `expert_decision_status` 纹丝不动，连一句 toast 都没有。
 *   真因不在提交逻辑（绕过委托直调 `_submitRejectionDrawer` 立刻成功，落 rejected +
 *   rejection_tags_json）。真因是 `openRejectionDrawer` 的 body 多了一个 `</div>`：
 *   浏览器解析 innerHTML 时提前闭合 `.gw-drawer`，把 `.gw-drawer-foot` 挤成 overlay
 *   的直接子节点；而抽屉的事件委托守卫是 `if (!handle.el.contains(actionEl)) return;`
 *   ⇒ footer 里的每一次点击（确认**和取消**）都被静默吞掉。
 *   于是「专家决策 → 执行反馈 → 归档」整条链卡死在第一步，且界面上没有任何线索。
 *
 * 门守的是能力，不守某一个抽屉的 HTML：
 *   ① 不管 body 的标签怎么写，`gwDrawer` 返回的 `el` **必须**包含 head/body/foot 三件；
 *   ② body 不平衡时必须**响亮报错**（console.error），不许悄悄错位；
 *   ③ 平衡的 body 不得误报；
 *   ④ 真实的驳回抽屉（产品源码里的那一段）解析后 foot 必须在 drawer 内——
 *      这一条直接守住本次修复，body 再被写坏就红。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
const TOTAL = 3;
const ok = (name) => { passed += 1; console.log(`  ✓ ${name}`); };

app.whenReady().then(main).then(() => {
  console.log(`
V6.7 J51 通过 ${passed}/${TOTAL}`);
  app.quit();
}).catch(error => {
  console.error('J51 门失败：', (error && error.stack) || error);
  app.exit(1);
});

async function main() {
  console.log('V6.7 J51：抽屉底部按钮必须点得到');

  // ④ 先守住本次修复：真实驳回抽屉的 body 必须标签平衡
  {
    const src = fs.readFileSync(
      path.join(root, 'src', 'renderer', 'pages', 'page-decision-center.js'), 'utf8');
    const i = src.indexOf('window.openRejectionDrawer = function');
    assert(i > 0, '找不到 openRejectionDrawer');
    const j = src.indexOf('var body =', i);
    const k = src.indexOf('var actions =', j);
    assert(j > 0 && k > j, '找不到驳回抽屉的 body 段');
    const seg = src.slice(j, k);
    const open = (seg.match(/<div[ >]/g) || []).length;
    const close = (seg.match(/<\/div>/g) || []).length;
    assert.strictEqual(open, close,
      `驳回抽屉 body 的 <div> 开合不平衡（开 ${open} 闭 ${close}）：`
      + '多余的闭合标签会提前关掉 .gw-drawer，把底部按钮挤出委托作用域，'
      + '表现为「点确认没反应且零提示」');
    ok('驳回抽屉 body 标签平衡（守住 J51 的修复）');
  }

  // ①②③ 在真实渲染进程里加载真实的 ui-components.js
  const win = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: false, sandbox: false },
  });
  await win.loadURL('about:blank');
  const run = js => win.webContents.executeJavaScript(js, true);

  const uiSrc = fs.readFileSync(
    path.join(root, 'src', 'renderer', 'pages', 'ui-components.js'), 'utf8');
  await run(`
    window.__errs = [];
    console.error = function () { window.__errs.push(Array.prototype.join.call(arguments, ' ')); };
    window.t = function (s) { return s; };
    window.escapeHtml = function (s) { return String(s == null ? '' : s); };
    true;
  `);
  await run(`(function(){ ${uiSrc} })(); typeof window.gwDrawer;`);
  const hasDrawer = await run('typeof window.gwDrawer');
  assert.strictEqual(hasDrawer, 'function', 'ui-components.js 必须挂出 window.gwDrawer');

  // 平衡的 body
  {
    const r = await run(`(function () {
      var before = window.__errs.length;
      var h = window.gwDrawer({ title: 'T', body: '<div>正常</div>', actions: '<button id="ok-btn">确认</button>' });
      var btn = document.getElementById('ok-btn');
      var out = {
        footInDrawer: !!h.el.querySelector('.gw-drawer-foot'),
        btnInDrawer: !!(btn && h.el.contains(btn)),
        newErrs: window.__errs.length - before,
      };
      h.close();
      return out;
    })()`);
    assert.strictEqual(r.footInDrawer, true, '平衡的 body：foot 必须在 drawer 内');
    assert.strictEqual(r.btnInDrawer, true,
      '平衡的 body：底部按钮必须在 drawer 子树里，否则以 drawer 为根的委托收不到它');
    assert.strictEqual(r.newErrs, 0, '平衡的 body 不得误报');
    ok('平衡 body：foot 在抽屉内且不误报');
  }

  // 不平衡的 body（与线上那一版逐字同型）
  {
    const r = await run(`(function () {
      var before = window.__errs.length;
      var h = window.gwDrawer({ title: 'T', body: '<div>坏的</div></div>', actions: '<button id="bad-btn">确认驳回</button>' });
      var btn = document.getElementById('bad-btn');
      var out = {
        btnExists: !!btn,
        btnInDrawer: !!(btn && h.el.contains(btn)),
        newErrs: window.__errs.length - before,
        lastErr: window.__errs[window.__errs.length - 1] || '',
      };
      h.close();
      return out;
    })()`);
    assert.strictEqual(r.btnExists, true, '按钮总该存在');
    assert.strictEqual(r.btnInDrawer, true,
      'body 标签不平衡时，底部按钮仍必须落在 drawer 子树内——'
      + '否则 `handle.el.contains(target)` 这类委托守卫会把点击静默吞掉');
    assert(r.newErrs > 0, 'body 不平衡必须响亮报错，不许悄悄错位');
    assert(/标签不平衡/.test(r.lastErr), '报错要说清是标签不平衡，实际：' + r.lastErr);
    ok('不平衡 body：按钮被搬回抽屉内，且响亮报错');
  }

  win.destroy();
}
