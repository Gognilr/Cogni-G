// ============================================================
// S1（V7）命令面板 — Cmd/Ctrl+K 快速跳页 / 搜任务·规则·字段。
// 纯本地、键盘优先；无网络、无遥测。自注册快捷键，不改 app.js 路由核心。
// 键位：Cmd/Ctrl+K 唤起 · Esc 关闭 · ↑↓ 选择 · Enter 执行。
// ============================================================
(function () {
  'use strict';
  var _t = function (s, p) { return (typeof window.t === 'function') ? window.t(s, p) : s; };
  var _esc = function (s) { return (typeof window.escapeHtml === 'function') ? window.escapeHtml(String(s == null ? '' : s)) : String(s == null ? '' : s); };
  var _icon = function (n, o) { return (typeof window.icon === 'function') ? window.icon(n, o) : ''; };

  var _open = false;
  var _items = [];      // 当前结果项 [{icon,label,sub,run}]
  var _sel = 0;
  var _debounce = null;

  function _isLoggedIn() {
    var ov = document.getElementById('authOverlay');
    return !ov || ov.style.display === 'none';
  }

  function _ensureDom() {
    if (document.getElementById('cmdkOverlay')) return;
    var ov = document.createElement('div');
    ov.id = 'cmdkOverlay';
    ov.className = 'cmdk-overlay';
    ov.style.display = 'none';
    ov.innerHTML =
      '<div class="cmdk-box" role="dialog" aria-modal="true" aria-label="' + _esc(_t('命令面板')) + '">' +
        '<div class="cmdk-input-row">' + _icon('search', { size: 16, cls: 'cmdk-input-icon' }) +
          '<input id="cmdkInput" class="cmdk-input" type="text" autocomplete="off" spellcheck="false" ' +
            'placeholder="' + _esc(_t('跳转页面，或搜索任务编号 / 规则 / 字段…')) + '">' +
          '<span class="cmdk-esc-hint">Esc</span>' +
        '</div>' +
        '<div id="cmdkList" class="cmdk-list"></div>' +
      '</div>';
    document.body.appendChild(ov);
    ov.addEventListener('mousedown', function (e) { if (e.target === ov) closeCommandPalette(); });
    var input = document.getElementById('cmdkInput');
    input.addEventListener('input', function () {
      clearTimeout(_debounce);
      _debounce = setTimeout(function () { _build(input.value.trim()); }, 140);
    });
    input.addEventListener('keydown', _onKey);
  }

  function _onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); closeCommandPalette(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); _move(1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); _move(-1); return; }
    if (e.key === 'Enter') { e.preventDefault(); _run(_sel); return; }
  }

  function _move(d) {
    if (!_items.length) return;
    _sel = (_sel + d + _items.length) % _items.length;
    _renderList();
    var act = document.querySelector('#cmdkList .cmdk-item.is-active');
    if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest' });
  }

  function _run(i) {
    var it = _items[i];
    if (!it || typeof it.run !== 'function') return;
    closeCommandPalette();
    try { it.run(); } catch (e) { /* ignore */ }
  }

  // 页面跳转源（复用全局 pageTitles；中英双语匹配，操作员不可见的管理页由 switchPage 自身把关）
  function _pageMatches(q) {
    var titles = (typeof pageTitles !== 'undefined') ? pageTitles : {};
    var out = [];
    Object.keys(titles).forEach(function (pid) {
      var zh = titles[pid] || pid;
      var label = _t(zh);
      var hay = (zh + ' ' + label + ' ' + pid).toLowerCase();
      if (!q || hay.indexOf(q.toLowerCase()) !== -1) {
        out.push({ icon: 'arrow-right', label: label, sub: _t('页面'), run: function () { switchPage(pid); } });
      }
    });
    return out;
  }

  async function _build(q) {
    var results = [];
    // ① 页面（同步，最常用）
    results = results.concat(_pageMatches(q).slice(0, q ? 8 : 12));

    if (q && q.length >= 1) {
      // ② 任务（前端过滤，单机本地不会海量）
      try {
        var tr = await window.api.task.list({ limit: 200, offset: 0 });
        var tasks = (tr && tr.tasks) ? tr.tasks : (Array.isArray(tr) ? tr : []);
        var ql = q.toLowerCase();
        tasks.filter(function (t2) {
          return ((t2.task_code || '') + ' ' + (t2.task_name || '')).toLowerCase().indexOf(ql) !== -1;
        }).slice(0, 6).forEach(function (t2) {
          results.push({
            icon: 'list', label: (t2.task_code ? t2.task_code + ' · ' : '') + (t2.task_name || ''),
            sub: _t('任务'),
            run: function () { window._cmdFocusTaskId = t2.id; switchPage('page-task-center'); },
          });
        });
      } catch (e) { /* ignore */ }
      // ③ 规则
      try {
        var rr = await window.api.rule.listConstraintRules({});
        var rules = (rr && rr.rules) ? rr.rules : (Array.isArray(rr) ? rr : []);
        var ql2 = q.toLowerCase();
        rules.filter(function (r) {
          return ((r.rule_code || '') + ' ' + (r.rule_name || '')).toLowerCase().indexOf(ql2) !== -1;
        }).slice(0, 5).forEach(function (r) {
          results.push({
            icon: 'shield', label: (r.rule_code ? r.rule_code + ' · ' : '') + (r.rule_name || ''),
            sub: _t('规则'), run: function () { switchPage('page-rules-center'); },
          });
        });
      } catch (e) { /* ignore */ }
      // ④ 字段分级
      try {
        var fr = await window.api.field.listAll();
        var fields = Array.isArray(fr) ? fr : ((fr && fr.fields) ? fr.fields : []);
        var ql3 = q.toLowerCase();
        fields.filter(function (f) {
          return ((f.field_code || '') + ' ' + (f.field_name || '')).toLowerCase().indexOf(ql3) !== -1;
        }).slice(0, 5).forEach(function (f) {
          results.push({
            icon: 'field', label: (f.field_name || f.field_code || ''),
            sub: _t('字段'), run: function () { switchPage('page-audit-center'); },
          });
        });
      } catch (e) { /* ignore */ }
    }

    _items = results;
    _sel = 0;
    _renderList();
  }

  function _renderList() {
    var list = document.getElementById('cmdkList');
    if (!list) return;
    if (!_items.length) {
      list.innerHTML = '<div class="cmdk-empty">' + _esc(_t('无匹配结果')) + '</div>';
      return;
    }
    list.innerHTML = _items.map(function (it, i) {
      return '<div class="cmdk-item' + (i === _sel ? ' is-active' : '') + '" data-i="' + i + '">' +
        '<span class="cmdk-item-icon">' + _icon(it.icon || 'arrow-right', { size: 15 }) + '</span>' +
        '<span class="cmdk-item-label txt-1line">' + _esc(it.label) + '</span>' +
        '<span class="cmdk-item-sub">' + _esc(it.sub || '') + '</span>' +
      '</div>';
    }).join('');
    Array.prototype.forEach.call(list.querySelectorAll('.cmdk-item'), function (el) {
      el.addEventListener('mousemove', function () {
        var i = parseInt(el.getAttribute('data-i'), 10);
        if (i !== _sel) { _sel = i; _renderList(); }
      });
      el.addEventListener('click', function () { _run(parseInt(el.getAttribute('data-i'), 10)); });
    });
  }

  window.openCommandPalette = function () {
    if (!_isLoggedIn()) return;
    _ensureDom();
    _open = true;
    var ov = document.getElementById('cmdkOverlay');
    ov.style.display = 'flex';
    var input = document.getElementById('cmdkInput');
    input.value = '';
    _build('');
    setTimeout(function () { input.focus(); }, 20);
  };
  window.closeCommandPalette = function () {
    _open = false;
    var ov = document.getElementById('cmdkOverlay');
    if (ov) ov.style.display = 'none';
  };
  window.toggleCommandPalette = function () { _open ? closeCommandPalette() : openCommandPalette(); };

  // 全局快捷键：Cmd/Ctrl+K 唤起（捕获阶段，先于页面输入框）
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      window.toggleCommandPalette();
    }
  });
})();
