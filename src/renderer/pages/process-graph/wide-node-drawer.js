/**
 * Batch 3（P2）：工艺图谱宽屏 4-Tab 节点抽屉（替代 280px 窄框编辑）。
 * 暴露：window.PgWideNodeDrawer = { open(node, opts), close() }
 */
(function () {
  'use strict';

  function _t(key) { return (typeof window.t === 'function') ? window.t(key) : key; }
  function _esc(val) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(val == null ? '' : val));
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var _rootEl = null;
  var _state = {
    node: null,
    opts: {},
    tab: 'basic',
    metrics: [],
    name: '',
    stageCode: '',
    equipClass: '',
    note: '',
    busy: false,
    error: '',
    notice: '',
  };

  function _ensureRoot() {
    if (_rootEl && document.body.contains(_rootEl)) return _rootEl;
    _rootEl = document.createElement('div');
    _rootEl.id = 'pgWideNodeDrawerRoot';
    document.body.appendChild(_rootEl);
    return _rootEl;
  }

  async function _loadMetrics() {
    if (!_state.node || !_state.node.node_id) { _state.metrics = []; return; }
    try {
      var res = await window.api.graph.listNodeMetrics(_state.node.node_id);
      _state.metrics = (res && res.ok && Array.isArray(res.data)) ? res.data : (Array.isArray(res) ? res : []);
    } catch {
      _state.metrics = [];
    }
  }

  async function _saveBasic() {
    if (!_state.node || !_state.node.node_id) return;
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var payload = {
        node_name: String(_state.name || '').trim() || _state.node.node_name,
        stage_code: String(_state.stageCode || '').trim() || null,
        equipment_class_code: String(_state.equipClass || '').trim() || null,
        description: String(_state.note || '').trim() || null,
      };
      var token = (_state.opts && _state.opts.capabilityToken) || undefined;
      var res = await window.api.graph.updateNode(_state.node.node_id, payload, token);
      if (res && res.ok === false) {
        _state.error = res.errorMsg || _t('保存节点失败');
      } else {
        _state.notice = _t('节点基本信息已保存');
        if (_state.opts && typeof _state.opts.onSaved === 'function') _state.opts.onSaved(payload);
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('保存节点失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  function _renderTabBody() {
    if (_state.tab === 'basic') {
      return (
        '<div style="display:flex;flex-direction:column;gap:10px">' +
          '<label style="font-size:12px">' + _esc(_t('节点名称')) +
            '<input type="text" data-wnd-name="1" value="' + _esc(_state.name) + '" style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)" />' +
          '</label>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">' +
            '<label style="font-size:12px">' + _esc(_t('工段编码')) +
              '<input type="text" data-wnd-stage="1" value="' + _esc(_state.stageCode) + '" style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)" />' +
            '</label>' +
            '<label style="font-size:12px">' + _esc(_t('设备类目')) +
              '<input type="text" data-wnd-equip="1" value="' + _esc(_state.equipClass) + '" style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)" />' +
            '</label>' +
          '</div>' +
          '<label style="font-size:12px">' + _esc(_t('工艺说明')) +
            '<textarea data-wnd-note="1" rows="3" style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)">' + _esc(_state.note) + '</textarea>' +
          '</label>' +
          '<div><button type="button" class="gw-btn primary" data-wnd-action="save-basic"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('保存基本信息')) + '</button></div>' +
        '</div>'
      );
    }
    if (_state.tab === 'metrics') {
      return (
        '<div>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
            '<span style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('已绑定测点')) + ' (' + _state.metrics.length + ')</span>' +
            '<button type="button" class="gw-btn-outline" data-wnd-action="open-dict">' + _esc(_t('打开字典宽表')) + '</button>' +
          '</div>' +
          (_state.metrics.length
            ? '<table class="gw-table" style="width:100%;font-size:12px"><thead><tr><th>' + _esc(_t('字段编码')) + '</th><th>' + _esc(_t('名称')) + '</th><th>' + _esc(_t('单位')) + '</th></tr></thead><tbody>' +
                _state.metrics.map(function (m) {
                  return '<tr><td>' + _esc(m.field_code || m.tag || '') + '</td><td>' + _esc(m.field_name || m.label || '—') + '</td><td>' + _esc(m.unit || _t('缺')) + '</td></tr>';
                }).join('') +
              '</tbody></table>'
            : '<div style="padding:14px;border:1px dashed var(--border);border-radius:8px;font-size:12px;color:var(--text-secondary)">' + _esc(_t('该节点尚未绑定测点，可在字典宽表中批量维护参数元数据')) + '</div>') +
        '</div>'
      );
    }
    if (_state.tab === 'safety') {
      return (
        '<div style="padding:12px;border:1px solid var(--border);border-radius:8px;font-size:12px">' +
          '<div style="margin-bottom:8px;color:var(--text-secondary)">' + _esc(_t('安全红线与工业极值支持在“规则与约束”原地红线台中一键修改并试检最近 5 个任务。')) + '</div>' +
          '<button type="button" class="gw-btn-outline" data-wnd-action="open-rules">' + _esc(_t('前往红线总表')) + '</button>' +
        '</div>'
      );
    }
    return (
      '<div style="padding:12px;border:1px dashed var(--border);border-radius:8px;font-size:12px;color:var(--text-secondary)">' +
        _esc(_t('节点 ID')) + '：' + _esc((_state.node && _state.node.node_id) || '—') + ' · ' + _esc(_t('宽屏抽屉已取代 280px 窄框编辑，避免多字段横向挤压。')) +
      '</div>'
    );
  }

  function _render() {
    var root = _ensureRoot();
    if (!_state.node) { root.innerHTML = ''; return; }
    var tabs = [
      { key: 'basic', label: _t('基本信息') },
      { key: 'metrics', label: _t('测点与参数') },
      { key: 'safety', label: _t('约束与红线') },
      { key: 'history', label: _t('变更与说明') },
    ];
    var msgHtml = _state.error
      ? '<div style="margin-bottom:10px;padding:7px 10px;border:1px solid var(--danger,#dc2626);border-radius:8px;color:var(--danger,#dc2626);font-size:12px">' + _esc(_state.error) + '</div>'
      : (_state.notice ? '<div style="margin-bottom:10px;padding:7px 10px;border:1px solid var(--accent);border-radius:8px;color:var(--accent);font-size:12px">' + _esc(_state.notice) + '</div>' : '');

    root.innerHTML =
      '<div data-wnd-backdrop="1" style="position:fixed;inset:0;background:rgba(0,0,0,0.42);z-index:1200;display:flex;justify-content:flex-end">' +
        '<div style="width:min(720px,92vw);height:100%;background:var(--bg-surface,var(--bg-card,#181c24));border-left:1px solid var(--border);display:flex;flex-direction:column;box-shadow:-8px 0 28px rgba(0,0,0,0.3)">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid var(--border)">' +
            '<div>' +
              '<strong style="font-size:15px">' + _esc(_state.name || _state.node.node_id) + '</strong>' +
              '<span style="font-size:11px;color:var(--text-secondary);margin-left:8px">' + _esc(_t('宽屏 4-Tab 节点抽屉')) + '</span>' +
            '</div>' +
            '<button type="button" class="gw-btn-outline" data-wnd-action="close">' + _esc(_t('关闭')) + '</button>' +
          '</div>' +
          '<div style="display:flex;gap:4px;padding:0 18px;border-bottom:1px solid var(--border)">' +
            tabs.map(function (tb) {
              var active = _state.tab === tb.key;
              return '<button type="button" data-wnd-tab="' + tb.key + '" style="padding:10px 12px;border:none;border-bottom:2px solid ' + (active ? 'var(--accent)' : 'transparent') + ';background:transparent;color:' + (active ? 'var(--accent)' : 'var(--text-secondary)') + ';cursor:pointer;font-size:12px;font-weight:' + (active ? '600' : '400') + '">' + _esc(tb.label) + '</button>';
            }).join('') +
          '</div>' +
          '<div style="flex:1;overflow:auto;padding:16px 18px">' +
            msgHtml +
            _renderTabBody() +
          '</div>' +
        '</div>' +
      '</div>';

    var bd = root.querySelector('[data-wnd-backdrop]');
    if (bd) bd.addEventListener('click', function (e) { if (e.target === bd) window.PgWideNodeDrawer.close(); });
    root.querySelectorAll('[data-wnd-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        _state.tab = btn.getAttribute('data-wnd-tab');
        _render();
      });
    });
    var n = root.querySelector('[data-wnd-name]'); if (n) n.addEventListener('input', function () { _state.name = n.value; });
    var st = root.querySelector('[data-wnd-stage]'); if (st) st.addEventListener('input', function () { _state.stageCode = st.value; });
    var eq = root.querySelector('[data-wnd-equip]'); if (eq) eq.addEventListener('input', function () { _state.equipClass = eq.value; });
    var nt = root.querySelector('[data-wnd-note]'); if (nt) nt.addEventListener('input', function () { _state.note = nt.value; });

    root.querySelectorAll('[data-wnd-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-wnd-action');
        if (act === 'close') window.PgWideNodeDrawer.close();
        else if (act === 'save-basic') _saveBasic();
        else if (act === 'open-dict') {
          window.PgWideNodeDrawer.close();
          if (_state.opts && typeof _state.opts.onOpenDict === 'function') _state.opts.onOpenDict();
        } else if (act === 'open-rules') {
          window.PgWideNodeDrawer.close();
          if (typeof window.switchPage === 'function') window.switchPage('page-rules-center');
        }
      });
    });
  }

  window.PgWideNodeDrawer = {
    open: async function (node, opts) {
      _state.node = node || null;
      _state.opts = opts || {};
      _state.tab = 'basic';
      _state.name = (node && (node.node_name || node.label)) || '';
      _state.stageCode = (node && node.stage_code) || '';
      _state.equipClass = (node && node.equipment_class_code) || '';
      _state.note = (node && node.description) || '';
      _state.error = '';
      _state.notice = '';
      await _loadMetrics();
      _render();
    },
    close: function () {
      _state.node = null;
      if (_rootEl) _rootEl.innerHTML = '';
    },
  };
})();
