/**
 * Batch 3（P2）：类 Excel 参数字典宽表 + 缺项筛选 + 行内批量原子保存。
 * 暴露：window.PgDictWorkbench = { mount(containerEl, opts), dispose() }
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
    container: null,
    opts: {},
    rows: [],
    dirty: {},
    keyword: '',
    filterMode: 'all', // all | no_unit | no_range | no_r
    busy: false,
    error: '',
    notice: '',
  };

  async function _loadRows() {
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var res = await window.api.dict.listFields(undefined, (_state.opts && _state.opts.processCode) || null);
      var list = (res && res.ok && Array.isArray(res.data)) ? res.data : (Array.isArray(res) ? res : []);
      _state.rows = list;
      _state.dirty = {};
    } catch (e) {
      _state.error = (e && e.message) || _t('加载参数字典失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  function _currentValue(row, key) {
    var d = _state.dirty[row.field_code];
    if (d && key in d) return d[key];
    return row[key];
  }

  function _markDirty(fieldCode, key, rawVal, isNum) {
    if (!_state.dirty[fieldCode]) _state.dirty[fieldCode] = {};
    if (isNum) {
      var t = String(rawVal || '').trim();
      _state.dirty[fieldCode][key] = t === '' ? null : Number(t);
    } else {
      _state.dirty[fieldCode][key] = String(rawVal || '').trim() || null;
    }
    var countEl = _state.container && _state.container.querySelector('[data-dw-dirty-count]');
    if (countEl) countEl.textContent = String(Object.keys(_state.dirty).length);
  }

  function _filteredRows() {
    var kw = String(_state.keyword || '').trim().toLowerCase();
    return _state.rows.filter(function (r) {
      if (kw) {
        var hay = (String(r.field_code || '') + ' ' + String(r.field_name || '')).toLowerCase();
        if (hay.indexOf(kw) < 0) return false;
      }
      if (_state.filterMode === 'no_unit') return !r.unit;
      if (_state.filterMode === 'no_range') return r.safe_range_min == null || r.safe_range_max == null;
      if (_state.filterMode === 'no_r') return r.repeatability_r == null;
      return true;
    });
  }

  async function _batchSave() {
    var codes = Object.keys(_state.dirty);
    if (!codes.length) {
      _state.notice = _t('当前没有需要保存的修改');
      return _render();
    }
    var items = codes.map(function (code) {
      var orig = _state.rows.find(function (r) { return r.field_code === code; }) || { field_code: code, field_name: code };
      var patch = _state.dirty[code];
      return {
        field_code: orig.field_code,
        field_name: orig.field_name || orig.field_code,
        unit: 'unit' in patch ? patch.unit : (orig.unit ?? null),
        safe_range_min: 'safe_range_min' in patch ? patch.safe_range_min : (orig.safe_range_min ?? null),
        safe_range_max: 'safe_range_max' in patch ? patch.safe_range_max : (orig.safe_range_max ?? null),
        repeatability_r: 'repeatability_r' in patch ? patch.repeatability_r : (orig.repeatability_r ?? null),
        test_method: 'test_method' in patch ? patch.test_method : (orig.test_method ?? null),
      };
    });

    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var token = (_state.opts && _state.opts.capabilityToken) || undefined;
      if (!token && typeof window.acquireCapabilityToken === 'function') {
        token = await window.acquireCapabilityToken('graph.edit', _t('批量保存参数字典变更'));
      } else if (!token && typeof window.requestCapabilityToken === 'function') {
        token = await window.requestCapabilityToken('graph.edit', _t('批量保存参数字典变更'));
      }
      var res = await window.api.graph.batchUpsertFields({ items: items }, token);
      if (!res || !res.ok) {
        _state.error = (res && res.errorMsg) || _t('批量保存失败');
      } else {
        _state.notice = _t('批量保存完成') + ' (' + ((res.data && res.data.savedCount) || items.length) + ')';
        await _loadRows();
        return;
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('批量保存失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  function _exportCsv() {
    var rows = _filteredRows();
    if (!rows.length) {
      _state.notice = _t('无匹配字典字段');
      return _render();
    }
    var csvCell = function (v) {
      var s = String(v == null ? '' : v);
      return /[",\r\n]/.test(s) ? ('"' + s.replace(/"/g, '""') + '"') : s;
    };
    var header = ['field_code', 'field_name', 'unit', 'safe_range_min', 'safe_range_max', 'repeatability_r', 'test_method'];
    var lines = [header.join(',')].concat(rows.map(function (r) {
      return [
        r.field_code,
        r.field_name || '',
        _currentValue(r, 'unit') ?? '',
        _currentValue(r, 'safe_range_min') ?? '',
        _currentValue(r, 'safe_range_max') ?? '',
        _currentValue(r, 'repeatability_r') ?? '',
        _currentValue(r, 'test_method') ?? '',
      ].map(csvCell).join(',');
    }));
    var blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'parameter-dictionary.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    _state.notice = _t('已导出参数台账 CSV');
    _render();
  }

  function _render() {
    var el = _state.container;
    if (!el) return;
    var rows = _filteredRows();
    var dirtyCount = Object.keys(_state.dirty).length;
    var msgHtml = _state.error
      ? '<div style="margin-bottom:8px;padding:7px 10px;border:1px solid var(--danger,#dc2626);border-radius:8px;color:var(--danger,#dc2626);font-size:12px">' + _esc(_state.error) + '</div>'
      : (_state.notice ? '<div style="margin-bottom:8px;padding:7px 10px;border:1px solid var(--accent);border-radius:8px;color:var(--accent);font-size:12px">' + _esc(_state.notice) + '</div>' : '');

    el.innerHTML =
      '<div class="gw-card" style="padding:12px;border:1px solid var(--border);border-radius:10px;margin:8px 12px">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px">' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
            '<strong style="font-size:13px">' + _esc(_t('参数字典宽表（类 Excel）')) + '</strong>' +
            '<input type="text" data-dw-kw="1" value="' + _esc(_state.keyword) + '" placeholder="' + _esc(_t('筛选编码或名称…')) + '" style="width:170px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
            '<select data-dw-filter="1" style="padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary);font-size:12px">' +
              '<option value="all"' + (_state.filterMode === 'all' ? ' selected' : '') + '>' + _esc(_t('全部字段')) + '</option>' +
              '<option value="no_unit"' + (_state.filterMode === 'no_unit' ? ' selected' : '') + '>' + _esc(_t('缺单位')) + '</option>' +
              '<option value="no_range"' + (_state.filterMode === 'no_range' ? ' selected' : '') + '>' + _esc(_t('缺安全上下限')) + '</option>' +
              '<option value="no_r"' + (_state.filterMode === 'no_r' ? ' selected' : '') + '>' + _esc(_t('缺重复性 r')) + '</option>' +
            '</select>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px">' +
            '<span style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('待保存')) + ' <strong data-dw-dirty-count="1">' + dirtyCount + '</strong></span>' +
            '<button type="button" class="gw-btn primary" data-dw-action="save"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('批量保存')) + '</button>' +
            '<button type="button" class="gw-btn-outline" data-dw-action="export-csv">' + _esc(_t('导出 CSV')) + '</button>' +
            (_state.opts && typeof _state.opts.onAutoLayout === 'function' ? '<button type="button" class="gw-btn-outline" data-dw-action="auto-layout">' + _esc(_t('适配画布视图')) + '</button>' : '') +
            '<button type="button" class="gw-btn-outline" data-dw-action="refresh">' + _esc(_t('刷新')) + '</button>' +
            (_state.opts && _state.opts.onClose ? '<button type="button" class="gw-btn-outline" data-dw-action="close">' + _esc(_t('收起')) + '</button>' : '') +
          '</div>' +
        '</div>' +
        msgHtml +
        '<div style="overflow:auto;max-height:360px;border:1px solid var(--border);border-radius:8px">' +
          '<table class="gw-table" style="width:100%;font-size:12px;border-collapse:collapse">' +
            '<thead><tr>' +
              '<th>' + _esc(_t('字段编码')) + '</th>' +
              '<th>' + _esc(_t('字段名称')) + '</th>' +
              '<th>' + _esc(_t('单位')) + '</th>' +
              '<th>' + _esc(_t('安全下限')) + '</th>' +
              '<th>' + _esc(_t('安全上限')) + '</th>' +
              '<th>' + _esc(_t('重复性 r')) + '</th>' +
              '<th>' + _esc(_t('检测方法')) + '</th>' +
            '</tr></thead>' +
            '<tbody>' +
              (rows.length ? rows.map(function (r) {
                var isDirty = Boolean(_state.dirty[r.field_code]);
                var u = _currentValue(r, 'unit');
                var lo = _currentValue(r, 'safe_range_min');
                var hi = _currentValue(r, 'safe_range_max');
                var rv = _currentValue(r, 'repeatability_r');
                var tm = _currentValue(r, 'test_method');
                return '<tr style="' + (isDirty ? 'background:rgba(37,99,235,0.08)' : '') + '">' +
                  '<td style="font-family:monospace">' + _esc(r.field_code) + '</td>' +
                  '<td>' + _esc(r.field_name || '—') + '</td>' +
                  '<td><input type="text" data-dw-cell="unit" data-dw-code="' + _esc(r.field_code) + '" value="' + _esc(u == null ? '' : u) + '" style="width:72px;padding:2px 6px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--text-primary)" /></td>' +
                  '<td><input type="number" step="any" data-dw-cell="safe_range_min" data-dw-code="' + _esc(r.field_code) + '" value="' + _esc(lo == null ? '' : lo) + '" style="width:80px;padding:2px 6px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--text-primary)" /></td>' +
                  '<td><input type="number" step="any" data-dw-cell="safe_range_max" data-dw-code="' + _esc(r.field_code) + '" value="' + _esc(hi == null ? '' : hi) + '" style="width:80px;padding:2px 6px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--text-primary)" /></td>' +
                  '<td><input type="number" step="any" data-dw-cell="repeatability_r" data-dw-code="' + _esc(r.field_code) + '" value="' + _esc(rv == null ? '' : rv) + '" style="width:76px;padding:2px 6px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--text-primary)" /></td>' +
                  '<td><input type="text" data-dw-cell="test_method" data-dw-code="' + _esc(r.field_code) + '" value="' + _esc(tm == null ? '' : tm) + '" style="width:120px;padding:2px 6px;border:1px solid var(--border);border-radius:4px;background:transparent;color:var(--text-primary)" /></td>' +
                '</tr>';
              }).join('') : '<tr><td colspan="7" style="text-align:center;color:var(--text-secondary);padding:16px">' + _esc(_t('无匹配字典字段')) + '</td></tr>') +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>';

    var kwEl = el.querySelector('[data-dw-kw]');
    if (kwEl) kwEl.addEventListener('input', function () { _state.keyword = kwEl.value; _render(); });
    var flEl = el.querySelector('[data-dw-filter]');
    if (flEl) flEl.addEventListener('change', function () { _state.filterMode = flEl.value; _render(); });

    el.querySelectorAll('[data-dw-cell]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var code = inp.getAttribute('data-dw-code');
        var field = inp.getAttribute('data-dw-cell');
        var isNum = field === 'safe_range_min' || field === 'safe_range_max' || field === 'repeatability_r';
        _markDirty(code, field, inp.value, isNum);
      });
    });

    el.querySelectorAll('[data-dw-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-dw-action');
        if (act === 'save') _batchSave();
        else if (act === 'export-csv') _exportCsv();
        else if (act === 'auto-layout' && _state.opts && typeof _state.opts.onAutoLayout === 'function') _state.opts.onAutoLayout();
        else if (act === 'refresh') _loadRows();
        else if (act === 'close' && _state.opts && typeof _state.opts.onClose === 'function') _state.opts.onClose();
      });
    });
  }

  window.PgDictWorkbench = {
    mount: async function (containerEl, opts) {
      _state.container = containerEl || null;
      _state.opts = opts || {};
      await _loadRows();
    },
    dispose: function () {
      _state.container = null;
      _state.opts = {};
    },
  };
})();
