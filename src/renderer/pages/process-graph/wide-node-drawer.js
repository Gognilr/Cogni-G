/**
 * Batch 3（P2）+ v1.1 B2-5（OPT-14）：工艺图谱宽屏 4-Tab 节点编辑抽屉。
 * 复用旧检查器已有的区域/工段级联下拉、设备类目下拉以及测点绑定/解绑动作（严守 field_code 全局唯一）。
 * 暴露：window.PgWideNodeDrawer = { open(node, opts), close(), refreshMetrics(nodeId) }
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
    areaCode: '',
    stageCode: '',
    equipClass: '',
    areas: [],
    stages: [],
    equipClasses: [],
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
    if (_state.opts && typeof _state.opts.getEditToken === 'function') {
      return _state.opts.getEditToken(reason);
    }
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

  function _scopedAreas() {
    var proc = (_state.opts && _state.opts.processCode) || (_state.node && _state.node.process_code) || '';
    var list = Array.isArray(_state.areas) ? _state.areas : [];
    if (!proc) return list;
    return list.filter(function (a) { return !a.process_code || a.process_code === proc; });
  }

  function _scopedStages() {
    var proc = (_state.opts && _state.opts.processCode) || (_state.node && _state.node.process_code) || '';
    var list = Array.isArray(_state.stages) ? _state.stages : [];
    return list.filter(function (s) {
      if (proc && s.process_code && s.process_code !== proc) return false;
      if (_state.areaCode && s.area_code && s.area_code !== _state.areaCode) return false;
      return true;
    });
  }

  function _renderAreaOptions() {
    var areas = _scopedAreas();
    var opts = '<option value="">' + _esc(_t('— 未指定 —')) + '</option>';
    areas.forEach(function (a) {
      opts += '<option value="' + _esc(a.area_code) + '"' + (a.area_code === _state.areaCode ? ' selected' : '') + '>' +
        _esc(a.area_name || a.area_code) + ' (' + _esc(a.area_code) + ')</option>';
    });
    if (_state.areaCode && !areas.some(function (a) { return a.area_code === _state.areaCode; })) {
      opts += '<option value="' + _esc(_state.areaCode) + '" selected>' + _esc(_state.areaCode) + ' ' + _esc(_t('(手填)')) + '</option>';
    }
    return opts;
  }

  function _renderStageOptions() {
    var stages = _scopedStages();
    var opts = '<option value="">' + _esc(_t('— 未指定 —')) + '</option>';
    stages.forEach(function (s) {
      opts += '<option value="' + _esc(s.stage_code) + '"' + (s.stage_code === _state.stageCode ? ' selected' : '') + '>' +
        _esc(s.stage_name || s.stage_code) + ' (' + _esc(s.stage_code) + ')</option>';
    });
    if (_state.stageCode && !stages.some(function (s) { return s.stage_code === _state.stageCode; })) {
      opts += '<option value="' + _esc(_state.stageCode) + '" selected>' + _esc(_state.stageCode) + ' ' + _esc(_t('(手填)')) + '</option>';
    }
    return opts;
  }

  function _renderEquipClassOptions() {
    var classes = Array.isArray(_state.equipClasses) ? _state.equipClasses : [];
    var opts = '<option value="">' + _esc(_t('— 未分类 —')) + '</option>';
    classes.forEach(function (c) {
      opts += '<option value="' + _esc(c.class_code) + '"' + (c.class_code === _state.equipClass ? ' selected' : '') + '>' +
        _esc(_t(c.class_name || c.class_code)) + ' (' + _esc(c.class_code) + ')</option>';
    });
    if (_state.equipClass && !classes.some(function (c) { return c.class_code === _state.equipClass; })) {
      opts += '<option value="' + _esc(_state.equipClass) + '" selected>' + _esc(_t('已停用的设备类目')) + ' (' + _esc(_state.equipClass) + ')</option>';
    }
    return opts;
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
      if (!token) {
        _state.error = _t('需要二次验证才能保存节点信息');
        return;
      }
      var nextName = String(_state.name || '').trim() || _state.node.display_name || _state.node.node_name || _state.node.node_id;
      var nextCode = String(_state.nodeCode || '').trim() || null;
      var nextArea = String(_state.areaCode || '').trim() || null;
      var nextStage = String(_state.stageCode || '').trim() || null;
      var nextEquip = String(_state.equipClass || '').trim() || null;
      var payload = {
        displayName: nextName,
        nodeCode: nextCode,
        parentAreaCode: nextArea,
        parentStageCode: nextStage,
        equipmentClass: nextEquip,
      };
      var res = await window.api.graph.updateNode(_state.node.node_id, payload, token);
      if (!res || res.ok === false) {
        _state.error = (res && (res.errorMsg || res.error)) || _t('保存节点信息失败');
      } else {
        _state.node = Object.assign({}, _state.node, {
          display_name: nextName,
          node_code: nextCode,
          parent_area_code: nextArea,
          parent_stage_code: nextStage,
          equipment_class: nextEquip,
        });
        _state.name = nextName;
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
      if (!token) {
        _state.error = _t('需要二次验证才能保存测点修改');
        return;
      }
      var processCode = (_state.opts && _state.opts.processCode) || (_state.node && _state.node.process_code) || undefined;
      var payload = processCode ? { process_code: processCode, items: items } : { items: items };
      var res = await window.api.graph.batchUpsertFields(payload, token);
      if (!res || res.ok === false) {
        _state.error = (res && (res.errorMsg || res.error)) || _t('批量保存失败');
      } else {
        _state.notice = _t('批量保存完成') + ' (' + ((res.data && res.data.savedCount) || items.length) + ')';
        await _loadMetrics();
        if (_state.opts && typeof _state.opts.onMetricsChanged === 'function') {
          _state.opts.onMetricsChanged(_state.node.node_id);
        }
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('批量保存失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  async function _unbindMetric(fieldCode) {
    if (!_state.node || !_state.node.node_id || !fieldCode) return;
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var token = await _getGraphToken(_t('解绑节点测点'));
      if (!token) {
        _state.error = _t('需要二次验证才能解绑测点');
        return;
      }
      var res = await window.api.graph.unbindMetric(_state.node.node_id, fieldCode, token);
      if (!res || res.ok === false) {
        _state.error = (res && (res.errorMsg || res.error)) || _t('解绑测点失败');
      } else {
        _state.notice = _t('已解绑 ') + fieldCode;
        await _loadMetrics();
        if (_state.opts && typeof _state.opts.onMetricsChanged === 'function') {
          _state.opts.onMetricsChanged(_state.node.node_id);
        }
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('解绑测点失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  function _openBindMetricPicker() {
    if (!_state.node || !_state.node.node_id) return;
    if (_state.opts && typeof _state.opts.onOpenMetricPicker === 'function') {
      _state.opts.onOpenMetricPicker(_state.node.node_id);
      return;
    }
    if (typeof window.pgInspectorOpenMetricPicker === 'function') {
      window.pgInspectorOpenMetricPicker(_state.node.node_id);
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
      if (!token) {
        _state.error = _t('需要二次验证才能保存物理约束');
        return;
      }
      var obj = {};
      if (String(_state.constraints.max_temp || '').trim()) obj.max_temp = String(_state.constraints.max_temp).trim();
      if (String(_state.constraints.max_pressure || '').trim()) obj.max_pressure = String(_state.constraints.max_pressure).trim();
      if (String(_state.constraints.capacity || '').trim()) obj.capacity = String(_state.constraints.capacity).trim();
      var jsonStr = JSON.stringify(obj);
      var res = await window.api.graph.updateNode(_state.node.node_id, {
        physicalConstraintsJson: jsonStr,
      }, token);
      if (!res || res.ok === false) {
        _state.error = (res && (res.errorMsg || res.error)) || _t('保存物理约束失败');
      } else {
        _state.node = Object.assign({}, _state.node, { physical_constraints_json: jsonStr });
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

  var _SELECT_STYLE = 'width:100%;box-sizing:border-box;margin-top:4px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background-color:var(--bg-card,#1C1F2A);color:var(--text-primary,#DDE3EC)';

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
            '<label style="font-size:12px">' + _esc(_t('所属区域')) +
              '<select class="form-select" data-wnd-area="1" style="' + _SELECT_STYLE + '">' + _renderAreaOptions() + '</select>' +
            '</label>' +
            '<label style="font-size:12px">' + _esc(_t('所属工段')) +
              '<select class="form-select" data-wnd-stage="1" style="' + _SELECT_STYLE + '">' + _renderStageOptions() + '</select>' +
            '</label>' +
          '</div>' +
          '<label style="font-size:12px">' + _esc(_t('设备类目')) +
            '<select class="form-select" data-wnd-equip="1" style="' + _SELECT_STYLE + '">' + _renderEquipClassOptions() + '</select>' +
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
            '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
              '<button type="button" class="gw-btn-outline" data-wnd-action="bind-metric"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('+ 绑定测点')) + '</button>' +
              '<button type="button" class="gw-btn primary" data-wnd-action="save-metrics"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('保存测点修改')) + (dirtyCount ? ' (' + dirtyCount + ')' : '') + '</button>' +
              '<button type="button" class="gw-btn-outline" data-wnd-action="open-dict">' + _esc(_t('打开字典宽表')) + '</button>' +
            '</div>' +
          '</div>' +
          (_state.metrics.length
            ? '<table class="gw-table" style="width:100%;font-size:12px"><thead><tr><th>' + _esc(_t('字段编码')) + '</th><th>' + _esc(_t('名称')) + '</th><th>' + _esc(_t('单位')) + '</th><th>' + _esc(_t('安全下限')) + '</th><th>' + _esc(_t('安全上限')) + '</th><th>' + _esc(_t('操作')) + '</th></tr></thead><tbody>' +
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
                    '<td><button type="button" class="gw-btn-outline" data-wnd-action="unbind-metric" data-wnd-mcode="' + _esc(code) + '"' + (_state.busy ? ' disabled' : '') + ' style="padding:2px 8px;font-size:11px;color:var(--danger,#dc2626);border-color:var(--danger,#dc2626)">' + _esc(_t('解绑')) + '</button></td>' +
                  '</tr>';
                }).join('') +
              '</tbody></table>'
            : '<div style="padding:14px;border:1px dashed var(--border);border-radius:8px;font-size:12px;color:var(--text-secondary)">' + _esc(_t('该节点尚未绑定测点，可点击上方「+ 绑定测点」绑定字典字段，或在字典宽表中批量维护')) + '</div>') +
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
    var ar = root.querySelector('[data-wnd-area]');
    if (ar) ar.addEventListener('change', function () {
      _state.areaCode = ar.value;
      // 区域切换时若原工段不属于新区域，清空工段并刷新级联下拉
      if (_state.stageCode && !_scopedStages().some(function (s) { return s.stage_code === _state.stageCode; })) {
        _state.stageCode = '';
      }
      _render();
    });
    var st = root.querySelector('[data-wnd-stage]'); if (st) st.addEventListener('change', function () { _state.stageCode = st.value; });
    var eq = root.querySelector('[data-wnd-equip]'); if (eq) eq.addEventListener('change', function () { _state.equipClass = eq.value; });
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
          var parsed = s === '' ? null : parseFloat(s);
          _state.metricDirty[code][key] = (parsed !== null && Number.isFinite(parsed)) ? parsed : null;
        }
      });
    });

    root.querySelectorAll('[data-wnd-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-wnd-action');
        if (act === 'close') window.PgWideNodeDrawer.close();
        else if (act === 'save-basic') _saveBasic();
        else if (act === 'save-metrics') _saveMetricEdits();
        else if (act === 'bind-metric') _openBindMetricPicker();
        else if (act === 'unbind-metric') _unbindMetric(btn.getAttribute('data-wnd-mcode') || '');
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
      _state.areaCode = (node && (node.parent_area_code || node.area_code)) || '';
      _state.stageCode = (node && (node.parent_stage_code || node.stage_code)) || '';
      _state.equipClass = (node && node.equipment_class) || '';
      _state.areas = Array.isArray(_state.opts.areas) ? _state.opts.areas : [];
      _state.stages = Array.isArray(_state.opts.stages) ? _state.opts.stages : [];
      _state.equipClasses = Array.isArray(_state.opts.equipClasses) ? _state.opts.equipClasses : [];
      _state.constraints = _parseConstraints(node && node.physical_constraints_json);
      _state.edges = Array.isArray(_state.opts.edges) ? _state.opts.edges : [];
      _state.error = '';
      _state.notice = '';
      await _loadMetrics();
      _render();
    },
    refreshMetrics: async function (nodeId) {
      if (!_state.node || !_state.node.node_id) return;
      if (nodeId && _state.node.node_id !== nodeId) return;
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
