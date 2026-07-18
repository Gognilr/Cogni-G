// 主题预判脚本（head，CSS 加载后 / JS 初始化前同步执行）——消除 system 主题冷启动闪烁。
// 由 index.html 以 <script src>（无 defer/async）在 <head> 内同步阻塞加载，行为等价原内联脚本。
// P1-4：从 index.html 内联 <script> 外置，配合摘除 CSP script-src 'unsafe-inline'。
(function () {
  try {
    // 只能用 localStorage 做同步预读（IPC 异步不可用）
    // 注意：app_settings 存在 SQLite，这里只做最轻量的预判
    var theme = null;
    // Electron 渲染进程没有 localStorage 持久化问题，用它做一次性主题提示
    try { theme = localStorage.getItem('__theme_hint'); } catch (_e) { /* localStorage 不可用则维持深色默认 */ }
    if (theme === 'light') {
      document.documentElement.classList.add('light-theme-pre');
      document.body && document.body.classList.add('light-theme');
    } else if (theme === 'system') {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
        document.documentElement.classList.add('light-theme-pre');
        document.body && document.body.classList.add('light-theme');
      }
    }
    // 若 body 尚未存在（脚本在 head 运行），用 DOMContentLoaded 补一次
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', function () {
        try {
          var t = localStorage.getItem('__theme_hint');
          if (t === 'light' || (t === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches)) {
            document.body.classList.add('light-theme');
          }
        } catch (_e) { /* 读取失败则维持深色默认 */ }
      }, { once: true });
    }
  } catch (_e) { /* 失败时静默降级为深色，不影响功能 */ }
})();
