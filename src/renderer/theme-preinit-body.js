// 冷启动防闪（body 顶部同步执行）：body 已存在，同步补加 light-theme 类，确保亮色在首帧前生效
// （head 脚本运行时 body 尚不存在）。由 index.html 以 <script src>（无 defer/async）在 <body> 顶部
// 同步阻塞加载，行为等价原内联脚本。P1-4：从内联 <script> 外置。
(function () {
  try {
    var t = localStorage.getItem('__theme_hint');
    var light = t === 'light' ||
      (t === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
    if (light) document.body.classList.add('light-theme');
  } catch (_e) { /* 静默降级为深色 */ }
})();
