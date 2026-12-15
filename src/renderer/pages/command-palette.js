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
  var _generation = 0;
  var _composing = false;
  var _owner = null;
  var _visit = null;

  function _current(ticket) {
    return _open && ticket === _generation && !_composing && _isLoggedIn() &&
      _owner === currentUserInfo && _visit === window._pageVisit &&
      (!_visit || _isPageVisit(_visit));
  }

  function _visible(pid) {
    if (!_isLoggedIn() || !isPageAllowedForCurrentRole(pid)) return false;
    // 已撤入口、依赖具体编辑上下文的页面不能从命令面板复活。
    if (pid === 'page-task-data-editor' || pid === 'page-attention-center') return false;
    if (pid === 'page-training-center' && (!window._sandboxActive || window._runtimeMode === 'PRODUCTION')) return false;
    if (pid === 'page-design-gallery' && !(window.isDesignGalleryAvailable && window.isDesignGalleryAvailable())) return false;
    if (pid === 'page-ml-monitor' && window.__securityProfile !== 'controlled') return false;
    if (pid === 'page-economics-center' && !(window.moduleEnabled && window.moduleEnabled('economics'))) return false;
    var feature = window.PAGE_FEATURE_KEYS && window.PAGE_FEATURE_KEYS[pid];
    if (feature && !(window.featureVisible && window.featureVisible(feature))) return false;
    var nav = document.querySelector('.nav-item[data-page="' + pid + '"]');
    return !nav || (!nav.hidden && nav.style.display !== 'none' &&
      nav.getAttribute('aria-hidden') !== 'true' && isNavItemProfileVisible(nav));
  }

  function _invalidate() {
    ++_generation;
    clearTimeout(_debounce);
    _items = [];
    _sel = 0;
    var list = document.getElementById('cmdkList');
    if (list) list.innerHTML = '';
  }

  function _isLoggedIn() {
    var ov = document.getElementById('authOverlay');
    return !!currentUserInfo && (!ov || ov.style.display === 'none');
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
    function queue(e) {
      _invalidate();
      if (!_open || _composing || (e && e.isComposing)) return;
      var ticket = _generation;
      _debounce = setTimeout(function () { if (_current(ticket)) _build(input.value.trim(), ticket); }, 140);
    }
    input.addEventListener('compositionstart', function () { _composing = true; _invalidate(); });
    input.addEventListener('compositionend', function () { _composing = false; queue(); });
    input.addEventListener('input', queue);
    input.addEventListener('keydown', _onKey);
  }

  function _onKey(e) {
    if (_composing || e.isComposing || e.keyCode === 229) return;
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
    if (!_current(it.ticket) || !_visible(it.pageId)) { closeCommandPalette(); return; }
    closeCommandPalette();
    try { it.run(); } catch (e) { /* ignore */ }
  }

  // V6.8 S5-3（R25）：搜到任务后按任务【当前状态】直接跳到它所在的页面（而不是一律落在分析任务页）。
  // 状态 → 页面口径与任务列表的「所在页面」链接一致（taskStagePage）：分析阶段 → 分析任务；
  // 结果已生成 / 待专家决策 → 决策分析；决策定稿及之后（含已归档）→ 反馈与验证。
  var _ANALYSIS_STATUSES = ['draft', 'ready_for_review', 'calling_model', 'awaiting_offline_result', 'analysis_failed'];
  function _taskTarget(task) {
    var st = task && task.task_status;
    if (typeof window.taskStagePage === 'function') {
      var stage = window.taskStagePage(st);
      if (stage && stage.pageId) return { pageId: stage.pageId, archived: st === 'archived' };
    }
    if (_ANALYSIS_STATUSES.indexOf(st) >= 0) return { pageId: 'page-task-center', archived: false };
    if (st === 'result_generated' || st === 'awaiting_expert_decision') return { pageId: 'page-decision-center', archived: false };
    return { pageId: 'page-feedback-center', archived: st === 'archived' };
  }
  // 决策任务直达详情，其余沿用任务/反馈页的编号筛选。
  function _jumpToTask(task) {
    var target = _taskTarget(task);
    if (!_visible(target.pageId) || !task || !Number.isSafeInteger(task.id) || task.id < 1) return;
    if (target.pageId === 'page-decision-center') {
      window.openDecisionForTask(task.id);
      return target.pageId;
    }
    var kw = (task && (task.task_code || task.task_name)) || '';
    try {
      if (target.pageId === 'page-task-center' && typeof taskListFilter !== 'undefined') {
        taskListFilter.keyword = kw; taskListFilter.task_type = ''; taskListFilter.task_status = '';
        taskListFilter.task_statuses = null; taskListFilter.stageLabel = ''; taskListFilter.page = 1;
      } else if (target.pageId === 'page-feedback-center' && typeof _feedbackFilter !== 'undefined') {
        _feedbackFilter.keyword = kw; _feedbackFilter.task_type = ''; _feedbackFilter.task_status = ''; _feedbackFilter.page = 1;
        // 顶层 var 即 window 属性：用 window. 读写，跨脚本修改页签状态不依赖裸标识符解析
        if (typeof window._feedbackCenterTab !== 'undefined') window._feedbackCenterTab = target.archived ? 'archived' : 'active';
      }
    } catch (e) { /* 筛选复位失败不影响跳页 */ }
    switchPage(target.pageId);
    return target.pageId;
  }
  window.cmdkTaskTarget = _taskTarget;
  window.cmdkJumpToTask = _jumpToTask;

  // 页面跳转与搜索结果同样遵守菜单、许可和主动操作守卫。
  function _pageMatches(q) {
    var titles = (typeof pageTitles !== 'undefined') ? pageTitles : {};
    var out = [];
    Object.keys(titles).forEach(function (pid) {
      if (!_visible(pid)) return;
      var zh = titles[pid] || pid;
      var label = _t(zh);
      var hay = (zh + ' ' + label + ' ' + pid).toLowerCase();
      if (!q || hay.indexOf(q.toLowerCase()) !== -1) {
        out.push({ pageId: pid, icon: 'arrow-right', label: label, sub: _t('页面'), run: function () { switchPage(pid); } });
      }
    });
    return out;
  }

  async function _build(q, ticket) {
    if (!_current(ticket)) return;
    var results = [];
    // ① 页面（同步，最常用）
    results = results.concat(_pageMatches(q).slice(0, q ? 8 : 12));

    if (q && q.length >= 1) {
      // ② 任务（主进程先做任务访问过滤）
      if (_visible('page-task-center')) try {
        var tr = await window.api.task.list({ limit: 200, offset: 0 });
        if (!_current(ticket)) return;
        var tasks = (tr && tr.tasks) ? tr.tasks : (Array.isArray(tr) ? tr : []);
        var ql = q.toLowerCase();
        tasks.filter(function (t2) {
          return ((t2.task_code || '') + ' ' + (t2.task_name || '')).toLowerCase().indexOf(ql) !== -1;
        }).slice(0, 6).forEach(function (t2) {
          results.push({
            pageId: _taskTarget(t2).pageId, icon: 'list', label: (t2.task_code ? t2.task_code + ' · ' : '') + (t2.task_name || ''),
            sub: _t('任务'),
            run: function () { _jumpToTask(t2); },
          });
        });
      } catch (e) { /* ignore */ }
      // ③ 规则
      if (!_current(ticket)) return;
      if (_visible('page-rules-center')) try {
        var rr = await window.api.rule.listConstraintRules({});
        var rules = (rr && rr.rules) ? rr.rules : (Array.isArray(rr) ? rr : []);
        var ql2 = q.toLowerCase();
        rules.filter(function (r) {
          return ((r.rule_code || '') + ' ' + (r.rule_name || '')).toLowerCase().indexOf(ql2) !== -1;
        }).slice(0, 5).forEach(function (r) {
          results.push({
            pageId: 'page-rules-center', icon: 'shield', label: (r.rule_code ? r.rule_code + ' · ' : '') + (r.rule_name || ''),
            sub: _t('规则'), run: function () { switchPage('page-rules-center', { searchCode: r.rule_code || r.rule_name }); },
          });
        });
      } catch (e) { /* ignore */ }
      // ④ 字段分级
      if (!_current(ticket)) return;
      if (_visible('page-audit-center')) try {
        var fr = await window.api.field.listAll();
        var fields = Array.isArray(fr) ? fr : ((fr && fr.fields) ? fr.fields : []);
        var ql3 = q.toLowerCase();
        fields.filter(function (f) {
          return ((f.field_code || '') + ' ' + (f.field_name || '')).toLowerCase().indexOf(ql3) !== -1;
        }).slice(0, 5).forEach(function (f) {
          results.push({
            pageId: 'page-audit-center', icon: 'field', label: (f.field_name || f.field_code || ''),
            sub: _t('字段'), run: function () { switchPage('page-audit-center', { searchCode: f.field_code }); },
          });
        });
      } catch (e) { /* ignore */ }
    }

    if (!_current(ticket)) return;
    _items = results.filter(function (it) {
      it.ticket = ticket;
      return _visible(it.pageId);
    });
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
    var shown = _items;
    list.innerHTML = _items.map(function (it, i) {
      return '<div class="cmdk-item' + (i === _sel ? ' is-active' : '') + '" data-i="' + i + '">' +
        '<span class="cmdk-item-icon">' + _icon(it.icon || 'arrow-right', { size: 15 }) + '</span>' +
        '<span class="cmdk-item-label txt-1line">' + _esc(it.label) + '</span>' +
        '<span class="cmdk-item-sub">' + _esc(it.sub || '') + '</span>' +
      '</div>';
    }).join('');
    Array.prototype.forEach.call(list.querySelectorAll('.cmdk-item'), function (el) {
      el.addEventListener('mousemove', function () {
        if (shown !== _items) return;
        var i = parseInt(el.getAttribute('data-i'), 10);
        if (i !== _sel) { _sel = i; _renderList(); }
      });
      el.addEventListener('click', function () { if (shown === _items) _run(parseInt(el.getAttribute('data-i'), 10)); });
    });
  }

  window.openCommandPalette = function () {
    if (!_isLoggedIn()) return;
    _ensureDom();
    _invalidate();
    _open = true;
    _owner = currentUserInfo;
    _visit = window._pageVisit;
    _composing = false;
    var ov = document.getElementById('cmdkOverlay');
    ov.style.display = 'flex';
    var input = document.getElementById('cmdkInput');
    input.value = '';
    var ticket = _generation;
    _build('', ticket);
    setTimeout(function () { if (_current(ticket)) input.focus(); }, 20);
  };
  window.closeCommandPalette = function () {
    if (!_open) return;
    _open = false;
    _owner = _visit = null;
    _composing = false;
    _invalidate();
    var input = document.getElementById('cmdkInput');
    if (input) input.value = '';
    var ov = document.getElementById('cmdkOverlay');
    if (ov) ov.style.display = 'none';
  };
  window.toggleCommandPalette = function () { _open ? closeCommandPalette() : openCommandPalette(); };

  // 全局快捷键：Cmd/Ctrl+K 唤起（捕获阶段，先于页面输入框）
  document.addEventListener('keydown', function (e) {
    if (_composing || e.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      window.toggleCommandPalette();
    }
  });
})();
