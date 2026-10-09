// index-actions.js — index.html 静态外壳（侧栏/顶栏/状态栏/登录框）的 P1-4 事件委托。
//
// index.html 的这些元素是**静态 HTML**（非 JS 渲染）。本文件在 ui-components.js 之后加载：
//   ① click 类交互 → 元素上写 data-action="idx.*"，此处 gwRegisterActions 注册（薄转调 app.js
//      / i18n.js / preload 既有全局函数）。
//   ② 登录框的 input（过滤非 ASCII）与 keydown（回车提交/跳焦）——其中 authPassword /
//      initPasswordConfirm 是「同一元素 input+keydown 多事件」，单个 data-action 装不下，故这 4
//      个静态输入统一用 addEventListener 直连（CSP 安全，无内联）。
// handler 内业务函数在触发时（运行期）才解析，届时各页脚本已全量加载。
(function () {
  'use strict';
  if (typeof window.gwRegisterActions !== 'function') {
    console.error('[index-actions] gwRegisterActions 未就绪：index-actions.js 必须在 ui-components.js 之后加载');
    return;
  }

  // ① click 类 idx.* handler
  window.gwRegisterActions({
    // 侧栏 / 顶栏 / 状态栏
    'idx.toggleSidebar':     function () { toggleSidebar(); },
    'idx.toggleUserBar':     function (el, ev) { toggleUserBarPopover(ev); },
    'idx.gotoPage':          function (page) { switchPage(page); },
    'idx.openAttention':     function () { if (typeof window.dashOpenTodo === 'function') window.dashOpenTodo(); else switchPage('page-dashboard'); },
    'idx.showQueueStatus':   function () { showQueueStatus(); },
    'idx.toggleDisplayMenu': function (el, ev) { toggleDisplayMenu(ev); },
    'idx.winMinimize':       function () { window.api.window.minimize(); },
    'idx.winMaximize':       function () { window.api.window.maximize(); },
    'idx.winClose':          function () { window.api.window.close(); },
    // 登录 / 初始化表单（click）
    'idx.toggleAuthPassword': function () { toggleAuthPassword(); },
    'idx.togglePwd':          function (id) { togglePwdVisibility(id); },
    'idx.submitAuth':         function () { submitAuth(); },
    'idx.toggleLang':         function () { setLang(getLang() === 'en' ? 'zh' : 'en'); },
  });

  // ② 登录框 input/keydown（含多事件元素）——静态输入直连监听
  function _sanitizeAscii(e) { e.target.value = e.target.value.replace(/[^\x20-\x7E]/g, ''); }
  function _wireAuthInputs() {
    var u = document.getElementById('authUsername');
    if (u) u.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { var p = document.getElementById('authPassword'); if (p) p.focus(); }
    });
    var p = document.getElementById('authPassword');
    if (p) {
      p.addEventListener('input', _sanitizeAscii);
      p.addEventListener('keydown', function (e) { if (e.key === 'Enter') submitAuth(); });
    }
    var ip = document.getElementById('initPassword');
    if (ip) ip.addEventListener('input', _sanitizeAscii);
    var ipc = document.getElementById('initPasswordConfirm');
    if (ipc) {
      ipc.addEventListener('input', _sanitizeAscii);
      ipc.addEventListener('keydown', function (e) { if (e.key === 'Enter') submitAuth(); });
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _wireAuthInputs, { once: true });
  } else {
    _wireAuthInputs();
  }
})();
