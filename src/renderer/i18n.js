/**
 * 轻量 i18n 运行时（Vanilla JS，无框架依赖）。
 *
 * 设计（gettext 风格）：
 *  - 中文原文即 key：t('创建任务')。zh 模式或查不到英文时回退原文，绝不暴露 key。
 *  - 仅维护 en.js 一份英文字典（window.__I18N_EN）。
 *  - 占位符插值：t('已采纳 {n} 条建议', { n: 5 })。
 *
 * 加载顺序（见 index.html）：locales/en.js → i18n.js → app.js → 各页面模块。
 * 当前语言用 localStorage.__lang_hint 同步冷启动预读（与主题/字号 hint 一致），
 * 权威值存 app_settings.ui_language（setLang 同时写两处）。
 */
(function () {
  var hint = 'zh';
  try { hint = localStorage.getItem('__lang_hint') || 'zh'; } catch (e) { /* ignore */ }
  window.__lang = (hint === 'en') ? 'en' : 'zh';

  function dict() { return window.__I18N_EN || {}; }

  /** 翻译：中文原文 key + 可选占位符参数。 */
  window.t = function (key, params) {
    if (key == null) return '';
    var s = key;
    if (window.__lang === 'en') {
      var d = dict();
      if (Object.prototype.hasOwnProperty.call(d, key) && d[key]) s = d[key];
    }
    if (params) {
      for (var k in params) {
        if (Object.prototype.hasOwnProperty.call(params, k)) {
          s = s.replace(new RegExp('\\{' + k + '\\}', 'g'), String(params[k]));
        }
      }
    }
    return s;
  };

  /**
   * 扫描静态 DOM 的 i18n 标记并替换：
   *  - [data-i18n]        → textContent
   *  - [data-i18n-ph]     → placeholder
   *  - [data-i18n-title]  → title
   *  - [data-i18n-aria-label] → aria-label
   */
  window.applyStaticI18n = function (root) {
    document.documentElement.lang = window.__lang || 'zh';
    var scope = root || document;
    try {
      scope.querySelectorAll('[data-i18n]').forEach(function (el) {
        var key = el.getAttribute('data-i18n');
        if (key) el.textContent = window.t(key);
      });
      scope.querySelectorAll('[data-i18n-ph]').forEach(function (el) {
        var key = el.getAttribute('data-i18n-ph');
        if (key) el.setAttribute('placeholder', window.t(key));
      });
      scope.querySelectorAll('[data-i18n-title]').forEach(function (el) {
        var key = el.getAttribute('data-i18n-title');
        if (key) el.setAttribute('title', window.t(key));
      });
      scope.querySelectorAll('[data-i18n-aria-label]').forEach(function (el) {
        var key = el.getAttribute('data-i18n-aria-label');
        if (key) el.setAttribute('aria-label', window.t(key));
      });
      var primaryNav = scope.querySelector('.nav-menu');
      if (primaryNav) primaryNav.setAttribute('aria-label', window.t('主要功能'));
    } catch (e) { /* ignore */ }
  };

  /** 当前语言。 */
  window.getLang = function () { return window.__lang; };

  /** 切换语言：写持久化 + 重应用静态标记 + 重渲染当前页。 */
  window.setLang = async function (lang) {
    lang = (lang === 'en') ? 'en' : 'zh';
    window.__lang = lang;
    try { localStorage.setItem('__lang_hint', lang); } catch (e) { /* ignore */ }
    try { if (window.api && window.api.settingsControl) await window.api.settingsControl.setPreference('ui_language', lang); } catch (e) { /* ignore */ }
    // 顶栏副标题/标题等由 navigateTo 渲染时走 t()，这里重应用静态标记 + 重渲染当前页
    window.applyStaticI18n();
    try {
      if (typeof window.refreshTopbarTitles === 'function') window.refreshTopbarTitles();
      if (typeof renderCurrentPage === 'function') renderCurrentPage();
    } catch (e) { /* ignore */ }
    try { if (typeof window.updateLangToggleLabel === 'function') window.updateLangToggleLabel(); } catch (e) { /* ignore */ }
    try { if (typeof window.refreshStatusBar === 'function') window.refreshStatusBar(); } catch (e) { /* ignore */ }
    // 登录遮罩可见时（登录前），动态标题/描述/按钮由 initAuth 设置，需重跑以刷新语言
    try {
      var ov = document.getElementById('authOverlay');
      if (ov && ov.style.display !== 'none' && typeof initAuth === 'function') initAuth();
    } catch (e) { /* ignore */ }
  };

  /** 顶栏快捷切换：zh ↔ en。 */
  window.cycleLang = function () {
    window.setLang(window.__lang === 'en' ? 'zh' : 'en');
  };

  /** 更新顶栏语言按钮显示的"目标语言"标签（兼容旧按钮，现由 updateDisplayMenuState 接管）。 */
  window.updateLangToggleLabel = function () {
    if (typeof window.updateDisplayMenuState === 'function') {
      window.updateDisplayMenuState();
    }
  };
})();
