/**
 * Batch 3（P2）：工艺图谱宽屏 4-Tab 节点编辑抽屉（替代 280px 窄框编辑）。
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

  var _state = {
    node: null,
    opts: {},
    tab: 'basic', // basic | metrics | safety | edges
    name: '',
    nodeCode: '',
    stageCode: '',
    equipClass: '',
    note: '',
    constraints: { max_temp: '', max_pressure: '', capacity: '' },
    metrics: [],
    metricDirty: {},
    edges: [],
    busy: false,
    error: '',
    notice: '',
  };

  function _ensureRoot() {
    var root = document.getElementById('pgWideNodeDrawerRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'pgWideNodeDrawerRoot';
      document.body.appendChild(root);
    }
    return root;
  }

  async function _getGraphToken(reason) {
    if (_state.opts && _state.opts.capabilityToken) return _state.opts.capabilityToken;
    if (typeof window.acquireCapabilityToken === 'function') {
      return window.acquireCapabilityToken('graph.edit', reason);
    }
    if (typeof window.requestCapabilityToken === 'function') {
      return window.requestCapabilityToken('graph.edit', reason);
    }
    return undefined;
  }

  function _parseConstraints(raw) {
    var obj = {};
    if (raw && typeof raw === 'object') obj = raw;
    else if (typeof raw === 'string' && raw.trim()) {
      try { obj = JSON.parse(raw); } catch (e) { obj = {}; }
    }
    return {
      max_temp: obj.max_temp != null ? String(obj.max_temp) : '',
      max_pressure: obj.max_pressure != null ? String(obj.max_pressure) : '',
      capacity: obj.capacity != null ? String(obj.capacity) : '',
    };
  }

  async function _loadMetrics() {
    if (!_state.node || !_state.node.node_id) { _state.metrics = []; _state.metricDirty = {}; return; }
    try {
      var res = await window.api.graph.listNodeMetrics(_state.node.node_id);
      _state.metrics = (res && res.ok && Array.isArray(res.data)) ? res.data : (Array.isArray(res) ? res : []);
      _state.metricDirty = {};
    } catch (e) {
      _state.metrics = [];
      _state.metricDirty = {};
    }
  }

  async function _saveBasic() {
    if (!_state.node || !_state.node.node_id) return;
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var token = await _getGraphToken(_t('保存工艺节点信息'));
      var payload = {
        display_name: String(_state.name || '').trim() || _state.node.display_name || _state.node.node_name || _state.node.node_id,
        node_code: String(_state.nodeCode || '').trim() || undefined,
        parent_stage_code: String(_state.stageCode || '').trim() || undefined,
        equipment_class: String(_state.equipClass || '').trim() || undefined,
        description: String(_state.note || '').trim() || undefined,
      };
      var res = await window.api.graph.updateNode(_state.node.node_id, payload, token);
      if (!res || res.ok === false) {
        _state.error = (res && (res.errorMsg || res.error)) || _t('保存节点信息失败');
      } else {
        _state.notice = _t('节点基本信息已保存');
        if (_state.opts && typeof _state.opts.onSaved === 'function') _state.opts.onSaved(payload);
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('保存节点信息失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  async function _saveMetricEdits() {
    var codes = Object.keys(_state.metricDirty);
    if (!codes.length) {
      _state.notice = _t('当前没有需要保存的修改');
      return _render();
    }
    var items = codes.map(function (code) {
      var orig = _state.metrics.find(function (m) { return (m.field_code || m.tag) === code; }) || { field_code: code };
      var patch = _state.metricDirty[code];
      return {
        field_code: code,
        field_name: orig.field_name || orig.label || code,
        unit: 'unit' in patch ? patch.unit : (orig.unit ?? null),
        safe_range_min: 'safe_range_min' in patch ? patch.safe_range_min : (orig.safe_range_min ?? null),
        safe_range_max: 'safe_range_max' in patch ? patch.safe_range_max : (orig.safe_range_max ?? null),
      };
    });
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var token = await _getGraphToken(_t('批量保存节点测点配置'));
      var res = await window.api.graph.batchUpsertFields({ items: items }, token);
      if (!res || res.ok === false) {
        _state.error = (res && (res.errorMsg || res.error)) || _t('批量保存失败');
      } else {
        _state.notice = _t('批量保存完成') + ' (' + ((res.data && res.data.savedCount) || items.length) + ')';
        await _loadMetrics();
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('批量保存失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  async function _saveConstraints() {
    if (!_state.node || !_state.node.node_id) return;
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var token = await _getGraphToken(_t('保存设备物理约束'));
      var obj = {};
      if (String(_state.constraints.max_temp || '').trim()) obj.max_temp = String(_state.constraints.max_temp).trim();
      if (String(_state.constraints.max_pressure || '').trim()) obj.max_pressure = String(_state.constraints.max_pressure).trim();
      if (String(_state.constraints.capacity || '').trim()) obj.capacity = String(_state.constraints.capacity).trim();
      var res = await window.api.graph.updateNode(_state.node.node_id, {
        physical_constraints_json: JSON.stringify(obj),
      }, token);
      if (!res || res.ok === false) {
        _state.error = (res && (res.errorMsg || res.error)) || _t('保存物理约束失败');
      } else {
        _state.notice = _t('设备物理约束已保存');
        if (_state.opts && typeof _state.opts.onSaved === 'function') _state.opts.onSaved();
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('保存物理约束失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  function _metricVal(m, key) {
    var code = m.field_code || m.tag || '';
    var d = _state.metricDirty[code];
    if (d && key in d) return d[key];
    return m[key];
  }

  function _renderTabBody() {
    if (_state.tab === 'basic') {
      return (
        '<div style="display:flex;flex-direction:column;gap:10px">' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">' +
            '<label style="font-size:12px">' + _esc(_t('节点名称')) +
              '<input type="text" data-wnd-name="1" value="' + _esc(_state.name) + '" style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)" />' +
            '</label>' +
            '<label style="font-size:12px">' + _esc(_t('物理位号')) +
              '<input type="text" data-wnd-code="1" value="' + _esc(_state.nodeCode) + '" style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)" />' +
            '</label>' +
          '</div>' +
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
      var dirtyCount = Object.keys(_state.metricDirty).length;
      return (
        '<div>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap">' +
            '<span style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('已绑定测点')) + ' (' + _state.metrics.length + ')</span>' +
            '<div style="display:flex;gap:8px">' +
              '<button type="button" class="gw-btn primary" data-wnd-action="save-metrics"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('保存测点修改')) + (dirtyCount ? ' (' + dirtyCount + ')' : '') + '</button>' +
              '<button type="button" class="gw-btn-outline" data-wnd-action="open-dict">' + _esc(_t('打开字典宽表')) + '</button>' +
            '</div>' +
          '</div>' +
          (_state.metrics.length
            ? '<table class="gw-table" style="width:100%;font-size:12px"><thead><tr><th>' + _esc(_t('字段编码')) + '</th><th>' + _esc(_t('名称')) + '</th><th>' + _esc(_t('单位')) + '</th><th>' + _esc(_t('安全下限')) + '</th><th>' + _esc(_t('安全上限')) + '</th></tr></thead><tbody>' +
                _state.metrics.map(function (m) {
                  var code = m.field_code || m.tag || '';
                  var u = _metricVal(m, 'unit');
                  var lo = _metricVal(m, 'safe_range_min');
                  var hi = _metricVal(m, 'safe_range_max');
                  return '<tr>' +
                    '<td style="font-family:monospace">' + _esc(code) + '</td>' +
                    '<td>' + _esc(m.field_name || m.label || '—') + '</td>' +
                    '<td><input type="text" data-wnd-mcell="unit" data-wnd-mcode="' + _esc(code) + '" value="' + _esc(u == null ? '' : u) + '" style="width:68px;padding:2px 6px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--text-primary)" /></td>' +
                    '<td><input type="number" step="any" data-wnd-mcell="safe_range_min" data-wnd-mcode="' + _esc(code) + '" value="' + _esc(lo == null ? '' : lo) + '" style="width:76px;padding:2px 6px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--text-primary)" /></td>' +
                    '<td><input type="number" step="any" data-wnd-mcell="safe_range_max" data-wnd-mcode="' + _esc(code) + '" value="' + _esc(hi == null ? '' : hi) + '" style="width:76px;padding:2px 6px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--text-primary)" /></td>' +
                  '</tr>';
                }).join('') +
              '</tbody></table>'
            : '<div style="padding:14px;border:1px dashed var(--border);border-radius:8px;font-size:12px;color:var(--text-secondary)">' + _esc(_t('该节点尚未绑定测点，可在字典宽表中批量维护参数元数据')) + '</div>') +
        '</div>'
      );
    }
    if (_state.tab === 'safety') {
      return (
        '<div style="display:flex;flex-direction:column;gap:10px">' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">' +
            '<label style="font-size:12px">' + _esc(_t('最高允许温度')) +
              '<input type="text" data-wnd-ctemp="1" value="' + _esc(_state.constraints.max_temp) + '" placeholder="505 ℃" style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)" />' +
            '</label>' +
            '<label style="font-size:12px">' + _esc(_t('最高设计压力')) +
              '<input type="text" data-wnd-cpress="1" value="' + _esc(_state.constraints.max_pressure) + '" placeholder="1.60 MPa" style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)" />' +
            '</label>' +
          '</div>' +
          '<label style="font-size:12px">' + _esc(_t('设计处理能力 / 负荷上限')) +
            '<input type="text" data-wnd-ccap="1" value="' + _esc(_state.constraints.capacity) + '" placeholder="80 t/h" style="width:100%;box-sizing:border-box;margin-top:4px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)" />' +
          '</label>' +
          '<div style="display:flex;gap:8px;align-items:center">' +
            '<button type="button" class="gw-btn primary" data-wnd-action="save-constraints"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('保存物理约束')) + '</button>' +
            '<button type="button" class="gw-btn-outline" data-wnd-action="open-rules">' + _esc(_t('前往红线总表')) + '</button>' +
          '</div>' +
        '</div>'
      );
    }
    return (
      '<div>' +
        '<div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px">' + _esc(_t('关联管线')) + ' (' + _state.edges.length + ')</div>' +
        (_state.edges.length
          ? '<table class="gw-table" style="width:100%;font-size:12px"><thead><tr><th>' + _esc(_t('方向')) + '</th><th>' + _esc(_t('连接设备')) + '</th><th>' + _esc(_t('介质')) + '</th><th>' + _esc(_t('设计压力')) + '</th><th>' + _esc(_t('设计温度')) + '</th></tr></thead><tbody>' +
              _state.edges.map(function (ed) {
                return '<tr>' +
                  '<td>' + _esc(ed.direction === 'out' ? _t('流出 →') : _t('← 流入')) + '</td>' +
                  '<td>' + _esc(ed.peer_name || '—') + '</td>' +
                  '<td>' + _esc(ed.medium || '—') + '</td>' +
                  '<td>' + _esc(ed.design_pressure != null ? ed.design_pressure : '—') + '</td>' +
                  '<td>' + _esc(ed.design_temperature != null ? ed.design_temperature : '—') + '</td>' +
                '</tr>';
              }).join('') +
            '</tbody></table>'
          : '<div style="padding:14px;border:1px dashed var(--border);border-radius:8px;font-size:12px;color:var(--text-secondary)">' + _esc(_t('当前节点暂无关联物流管线')) + '</div>') +
      '</div>'
    );
  }

  function _render() {
    var root = _ensureRoot();
    if (!_state.node) { root.innerHTML = ''; return; }
    var tabs = [
      { key: 'basic', label: _t('基本信息') },
      { key: 'metrics', label: _t('绑定测点') },
      { key: 'safety', label: _t('物理约束') },
      { key: 'edges', label: _t('关联管线') },
    ];
    var msgHtml = _state.error
      ? '<div style="margin-bottom:10px;padding:8px 10px;border:1px solid var(--danger,#dc2626);border-radius:8px;color:var(--danger,#dc2626);font-size:12px">' + _esc(_state.error) + '</div>'
      : (_state.notice ? '<div style="margin-bottom:10px;padding:8px 10px;border:1px solid var(--accent);border-radius:8px;color:var(--accent);font-size:12px">' + _esc(_state.notice) + '</div>' : '');

    root.innerHTML =
      '<div data-wnd-backdrop="1" style="position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:1200;display:flex;justify-content:flex-end">' +
        '<div style="width:min(720px,92vw);height:100%;background:var(--bg-primary,#12151c);border-left:1px solid var(--border);padding:18px 20px;box-sizing:border-box;display:flex;flex-direction:column;overflow:auto">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">' +
            '<div>' +
              '<div style="font-size:15px;font-weight:700">' + _esc(_state.name || _state.node.node_id) + '</div>' +
              '<div style="font-size:11px;color:var(--text-secondary)">' + _esc(_t('宽屏 4-Tab 节点编辑抽屉')) + ' · ' + _esc(_state.node.node_id || '') + '</div>' +
            '</div>' +
            '<button type="button" class="gw-btn-outline" data-wnd-action="close">' + _esc(_t('关闭')) + '</button>' +
          '</div>' +
          '<div style="display:flex;gap:6px;border-bottom:1px solid var(--border);padding-bottom:8px;margin-bottom:12px">' +
            tabs.map(function (tb) {
              var active = tb.key === _state.tab;
              return '<button type="button" class="gw-btn-outline" data-wnd-tab="' + tb.key + '" style="' + (active ? 'border-color:var(--accent);color:var(--accent);font-weight:600' : '') + '">' + _esc(tb.label) + '</button>';
            }).join('') +
          '</div>' +
          msgHtml +
          '<div style="flex:1">' + _renderTabBody() + '</div>' +
        '</div>' +
      '</div>';

    var bd = root.querySelector('[data-wnd-backdrop]');
    if (bd) bd.addEventListener('click', function (e) { if (e.target === bd) window.PgWideNodeDrawer.close(); });
    root.querySelectorAll('[data-wnd-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        _state.tab = btn.getAttribute('data-wnd-tab') || 'basic';
        _render();
      });
    });
    var n = root.querySelector('[data-wnd-name]'); if (n) n.addEventListener('input', function () { _state.name = n.value; });
    var cd = root.querySelector('[data-wnd-code]'); if (cd) cd.addEventListener('input', function () { _state.nodeCode = cd.value; });
    var st = root.querySelector('[data-wnd-stage]'); if (st) st.addEventListener('input', function () { _state.stageCode = st.value; });
    var eq = root.querySelector('[data-wnd-equip]'); if (eq) eq.addEventListener('input', function () { _state.equipClass = eq.value; });
    var nt = root.querySelector('[data-wnd-note]'); if (nt) nt.addEventListener('input', function () { _state.note = nt.value; });
    var ct = root.querySelector('[data-wnd-ctemp]'); if (ct) ct.addEventListener('input', function () { _state.constraints.max_temp = ct.value; });
    var cp = root.querySelector('[data-wnd-cpress]'); if (cp) cp.addEventListener('input', function () { _state.constraints.max_pressure = cp.value; });
    var cc = root.querySelector('[data-wnd-ccap]'); if (cc) cc.addEventListener('input', function () { _state.constraints.capacity = cc.value; });

    root.querySelectorAll('[data-wnd-mcell]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var code = inp.getAttribute('data-wnd-mcode');
        var key = inp.getAttribute('data-wnd-mcell');
        if (!code || !key) return;
        if (!_state.metricDirty[code]) _state.metricDirty[code] = {};
        if (key === 'unit') _state.metricDirty[code][key] = String(inp.value || '').trim() || null;
        else {
          var s = String(inp.value || '').trim();
          _state.metricDirty[code][key] = s === '' ? null : Number(s);
        }
      });
    });

    root.querySelectorAll('[data-wnd-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-wnd-action');
        if (act === 'close') window.PgWideNodeDrawer.close();
        else if (act === 'save-basic') _saveBasic();
        else if (act === 'save-metrics') _saveMetricEdits();
        else if (act === 'save-constraints') _saveConstraints();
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
      _state.name = (node && (node.display_name || node.node_name || node.name)) || '';
      _state.nodeCode = (node && node.node_code) || '';
      _state.stageCode = (node && (node.parent_stage_code || node.stage_code)) || '';
      _state.equipClass = (node && node.equipment_class) || '';
      _state.note = (node && (node.description || node.note)) || '';
      _state.constraints = _parseConstraints(node && node.physical_constraints_json);
      _state.edges = Array.isArray(_state.opts.edges) ? _state.opts.edges : [];
      _state.error = '';
      _state.notice = '';
      await _loadMetrics();
      _render();
    },
    close: function () {
      _state.node = null;
      var root = document.getElementById('pgWideNodeDrawerRoot');
      if (root) root.innerHTML = '';
    },
  };
})();
