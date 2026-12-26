/**
 * Batch 3（P2）+ Batch 4D（P4-6 / P4-7）：
 * 类 Excel 参数字典宽表 + 缺项筛选 + 行内批量原子保存 + Excel/CSV 台账导入预览 + 按台账一键自动排版生成流程图。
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
    // P4-6：Excel/CSV 导入预览态
    importPreview: null,
    // 最近一次有效台账条目（用于一键自动排版生成流程图）
    lastLedgerItems: null,
    // P4-7：按台账生成流程图确认条态
    autoGenOpen: false,
    autoGenMode: 'new_process', // 'new_process' | 'append'
    autoGenProcessCode: '',
    autoGenProcessName: '',
  };

  async function _acquireGraphEditToken(reason) {
    var token = (_state.opts && _state.opts.capabilityToken) || undefined;
    if (!token && typeof window.acquireCapabilityToken === 'function') {
      token = await window.acquireCapabilityToken('graph.edit', reason);
    } else if (!token && typeof window.requestCapabilityToken === 'function') {
      token = await window.requestCapabilityToken('graph.edit', reason);
    }
    return token;
  }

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
      if (t === '') {
        _state.dirty[fieldCode][key] = null;
      } else {
        var parsed = parseFloat(t);
        _state.dirty[fieldCode][key] = Number.isFinite(parsed) ? parsed : null;
      }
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

  function _currentProcessCode() {
    var raw = _state.opts && _state.opts.processCode;
    return (typeof raw === 'string' && raw.trim()) ? raw.trim() : null;
  }

  function _formatRenameHint(renamedCodes) {
    if (!Array.isArray(renamedCodes) || !renamedCodes.length) return '';
    return ' · ' + _t('已自动为同名字段保留命名空间编码') + ' (' + renamedCodes.length + ')';
  }

  async function _batchSave() {
    var codes = Object.keys(_state.dirty);
    if (!codes.length) {
      _state.notice = _t('当前没有需要保存的修改');
      return _render();
    }
    var targetProcessCode = _currentProcessCode();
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
        description: 'description' in patch ? patch.description : (orig.description ?? null),
      };
    });

    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var token = await _acquireGraphEditToken(_t('批量保存参数字典变更'));
      var res = await window.api.graph.batchUpsertFields({
        process_code: targetProcessCode,
        items: items,
      }, token);
      if (!res || !res.ok) {
        _state.error = (res && res.errorMsg) || _t('批量保存失败');
      } else {
        var saved = (res.data && res.data.savedCount) || items.length;
        var renameHint = _formatRenameHint(res.data && res.data.renamedCodes);
        _state.notice = _t('批量保存完成') + ' (' + saved + ')' + renameHint;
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

  /** P4-6：选择并解析 Excel/CSV 字典台账文件（只读预览） */
  async function _pickAndParseExcel() {
    if (!window.api || !window.api.graph || typeof window.api.graph.pickAndParseDictFile !== 'function') {
      _state.error = _t('当前环境暂不支持字典文件导入');
      return _render();
    }
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var res = await window.api.graph.pickAndParseDictFile({});
      if (!res || !res.ok) {
        _state.error = (res && res.errorMsg) || _t('解析字典文件失败');
      } else if (res.data && !res.data.canceled && res.data.preview) {
        _state.importPreview = res.data.preview;
        var validItems = (res.data.preview.items || []).filter(function (it) { return it.valid !== false; });
        if (validItems.length > 0) {
          _state.lastLedgerItems = validItems;
        }
        _state.notice = _t('已解析台账文件，请核对预览后确认导入');
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('解析字典文件失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  /** P4-6：确认将预览中的有效字典行批量写入字段字典 */
  async function _confirmImportExcel() {
    var pv = _state.importPreview;
    if (!pv || !Array.isArray(pv.items)) return;
    var validItems = pv.items.filter(function (it) { return it.valid !== false; });
    if (!validItems.length) {
      _state.error = _t('预览中没有可导入的有效字典记录');
      return _render();
    }
    var targetProcessCode = _currentProcessCode();
    var payloadItems = validItems.map(function (it) {
      return {
        field_code: it.field_code,
        field_name: it.field_name || it.field_code,
        unit: it.unit ?? null,
        safe_range_min: it.safe_range_min ?? null,
        safe_range_max: it.safe_range_max ?? null,
        repeatability_r: it.repeatability_r ?? null,
        test_method: it.test_method ?? null,
        description: it.description ?? null,
      };
    });
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var token = await _acquireGraphEditToken(_t('批量导入参数字典台账'));
      var res = await window.api.graph.batchUpsertFields({
        process_code: targetProcessCode,
        items: payloadItems,
      }, token);
      if (!res || !res.ok) {
        _state.error = (res && res.errorMsg) || _t('导入参数字典失败');
      } else {
        _state.lastLedgerItems = validItems;
        _state.importPreview = null;
        var saved = (res.data && res.data.savedCount) || payloadItems.length;
        var renameHint = _formatRenameHint(res.data && res.data.renamedCodes);
        _state.notice = _t('台账字典导入完成') + ' (' + saved + ')' + renameHint;
        await _loadRows();
        return;
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('导入参数字典失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  /** P4-7：汇总用于自动生成流程图的台账条目（优先使用刚导入的带设备/上游列的台账，否则使用当前宽表行） */
  function _resolveLedgerItemsForAutoGen() {
    if (Array.isArray(_state.lastLedgerItems) && _state.lastLedgerItems.length > 0) {
      return _state.lastLedgerItems;
    }
    return _filteredRows().map(function (r) {
      return {
        field_code: r.field_code,
        field_name: r.field_name || r.field_code,
        unit: _currentValue(r, 'unit') ?? null,
        safe_range_min: _currentValue(r, 'safe_range_min') ?? null,
        safe_range_max: _currentValue(r, 'safe_range_max') ?? null,
        repeatability_r: _currentValue(r, 'repeatability_r') ?? null,
        test_method: _currentValue(r, 'test_method') ?? null,
        equipment_tag: r.equipment_tag || null,
        node_type: r.node_type || null,
        upstream_tag: r.upstream_tag || null,
      };
    });
  }

  function _summarizeAutoGenLedger(items) {
    var eqSet = {};
    var edgeCount = 0;
    (items || []).forEach(function (it) {
      var tag = String(it.equipment_tag || '').trim() || _t('默认工艺单元');
      eqSet[tag] = true;
      if (it.upstream_tag) {
        String(it.upstream_tag).split(/[,，;；、]+/).forEach(function (u) {
          var ut = u.trim();
          if (ut && ut !== tag) {
            eqSet[ut] = true;
            edgeCount++;
          }
        });
      }
    });
    var nodeCount = Object.keys(eqSet).length;
    return {
      fieldCount: (items || []).length,
      nodeCount: nodeCount,
      edgeCount: edgeCount > 0 ? edgeCount : Math.max(0, nodeCount - 1),
    };
  }

  function _openAutoGenPanel() {
    var items = _resolveLedgerItemsForAutoGen();
    if (!items.length) {
      _state.error = _t('请先导入台账文件或加载字典字段后再生成流程图');
      return _render();
    }
    var curCode = (_state.opts && _state.opts.processCode) || '';
    _state.autoGenOpen = !_state.autoGenOpen;
    if (_state.autoGenOpen) {
      if (!_state.autoGenProcessCode) {
        _state.autoGenMode = curCode ? 'append' : 'new_process';
        _state.autoGenProcessCode = curCode || ('proc_' + new Date().toISOString().slice(0, 10).replace(/-/g, ''));
      }
      if (!_state.autoGenProcessName) {
        _state.autoGenProcessName = _state.autoGenMode === 'append' ? _state.autoGenProcessCode : _t('台账自动生成工艺');
      }
    }
    _state.error = '';
    _render();
  }

  /** P4-7：确认调用后端按台账自动排版生成流程图 */
  async function _confirmAutoGenerate() {
    if (!window.api || !window.api.graph || typeof window.api.graph.autoGenerateFromLedger !== 'function') {
      _state.error = _t('当前环境暂不支持按台账自动生成流程图');
      return _render();
    }
    var items = _resolveLedgerItemsForAutoGen();
    if (!items.length) {
      _state.error = _t('没有可用于生成流程图的台账数据');
      return _render();
    }
    var processCode = String(_state.autoGenProcessCode || '').trim();
    if (!processCode) {
      _state.error = _t('请输入目标工艺编码');
      return _render();
    }
    var payloadItems = items.slice(0, 500).map(function (it) {
      return {
        field_code: String(it.field_code || '').trim(),
        field_name: String(it.field_name || it.field_code || '').trim(),
        unit: it.unit ?? null,
        safe_range_min: it.safe_range_min ?? null,
        safe_range_max: it.safe_range_max ?? null,
        repeatability_r: it.repeatability_r ?? null,
        test_method: it.test_method ?? null,
        equipment_tag: it.equipment_tag ?? null,
        node_type: it.node_type ?? null,
        upstream_tag: it.upstream_tag ?? null,
      };
    }).filter(function (it) { return Boolean(it.field_code); });

    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var token = await _acquireGraphEditToken(_t('按台账自动排版生成工艺流程图'));
      var res = await window.api.graph.autoGenerateFromLedger({
        process_code: processCode,
        process_name: String(_state.autoGenProcessName || '').trim() || processCode,
        mode: _state.autoGenMode === 'append' ? 'append' : 'new_process',
        items: payloadItems,
      }, token);
      if (!res || !res.ok) {
        _state.error = (res && res.errorMsg) || _t('自动生成流程图失败');
      } else {
        var d = res.data || {};
        _state.autoGenOpen = false;
        _state.notice = _t('已自动生成流程图') + ' · ' + _t('节点') + ' ' + (d.created_nodes || 0) + ' / ' + _t('连线') + ' ' + (d.created_edges || 0) + ' / ' + _t('绑定测点') + ' ' + (d.bound_metrics || 0);
        if (_state.opts && typeof _state.opts.onGraphGenerated === 'function') {
          await _state.opts.onGraphGenerated(d);
        } else if (_state.opts && typeof _state.opts.onAutoLayout === 'function') {
          _state.opts.onAutoLayout();
        }
        await _loadRows();
        return;
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('自动生成流程图失败');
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

  function _renderImportPreviewBar() {
    var pv = _state.importPreview;
    if (!pv) return '';
    var mappedKeys = Object.keys(pv.mapped_columns || {});
    var warnList = Array.isArray(pv.warnings) ? pv.warnings.slice(0, 4) : [];
    var sampleItems = Array.isArray(pv.items) ? pv.items.slice(0, 5) : [];
    return (
      '<div style="margin-bottom:10px;padding:10px 12px;border:1px solid var(--accent);border-radius:8px;background:rgba(37,99,235,0.06);font-size:12px">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:6px">' +
          '<div>' +
            '<strong>' + _esc(_t('Excel/CSV 导入预览')) + '</strong> · ' + _esc(pv.file_name || '') +
            ' · ' + _esc(_t('识别列')) + ' ' + mappedKeys.length +
            ' · ' + _esc(_t('有效行')) + ' <strong>' + (pv.valid_count || 0) + '</strong>' +
            (pv.invalid_count ? (' / ' + _esc(_t('异常行')) + ' <span style="color:var(--danger,#dc2626)">' + pv.invalid_count + '</span>') : '') +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:6px">' +
            '<button type="button" class="gw-btn primary" data-dw-action="confirm-import"' + (_state.busy || !(pv.valid_count > 0) ? ' disabled' : '') + '>' + _esc(_t('确认导入字典')) + '</button>' +
            '<button type="button" class="gw-btn-outline" data-dw-action="cancel-import">' + _esc(_t('取消')) + '</button>' +
          '</div>' +
        '</div>' +
        (warnList.length
          ? '<div style="margin-bottom:6px;color:var(--warning,#d97706)">' + warnList.map(function (w) { return '<div>• ' + _esc(w) + '</div>'; }).join('') + '</div>'
          : '') +
        (sampleItems.length
          ? '<div style="color:var(--text-secondary)">' + _esc(_t('前几条预览：')) + sampleItems.map(function (it) {
              return _esc(it.field_code) + '(' + _esc(it.field_name) + (it.equipment_tag ? ' @ ' + _esc(it.equipment_tag) : '') + ')';
            }).join('，') + '</div>'
          : '') +
      '</div>'
    );
  }

  function _renderAutoGenBar() {
    if (!_state.autoGenOpen) return '';
    var items = _resolveLedgerItemsForAutoGen();
    var summary = _summarizeAutoGenLedger(items);
    return (
      '<div style="margin-bottom:10px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:rgba(16,185,129,0.06);font-size:12px">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px">' +
          '<div>' +
            '<strong>' + _esc(_t('按台账一键自动排版生成流程图')) + '</strong> · ' +
            _esc(_t('预计设备节点')) + ' <strong>' + summary.nodeCount + '</strong> · ' +
            _esc(_t('预计连线')) + ' <strong>' + summary.edgeCount + '</strong> · ' +
            _esc(_t('关联测点')) + ' <strong>' + summary.fieldCount + '</strong>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:6px">' +
            '<button type="button" class="gw-btn primary" data-dw-action="confirm-auto-gen"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('确认生成流程图')) + '</button>' +
            '<button type="button" class="gw-btn-outline" data-dw-action="cancel-auto-gen">' + _esc(_t('取消')) + '</button>' +
          '</div>' +
        '</div>' +
        '<div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px">' +
          '<select data-dw-autogen="mode" style="padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary);font-size:12px">' +
            '<option value="new_process"' + (_state.autoGenMode === 'new_process' ? ' selected' : '') + '>' + _esc(_t('生成独立新工艺')) + '</option>' +
            '<option value="append"' + (_state.autoGenMode === 'append' ? ' selected' : '') + '>' + _esc(_t('追加到当前工艺')) + '</option>' +
          '</select>' +
          '<input type="text" data-dw-autogen="process_code" value="' + _esc(_state.autoGenProcessCode) + '" placeholder="' + _esc(_t('目标工艺编码（如 unit_a_v1）')) + '" style="width:180px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
          '<input type="text" data-dw-autogen="process_name" value="' + _esc(_state.autoGenProcessName) + '" placeholder="' + _esc(_t('目标工艺名称（选填）')) + '" style="width:180px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
        '</div>' +
      '</div>'
    );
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
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
            '<span style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('待保存')) + ' <strong data-dw-dirty-count="1">' + dirtyCount + '</strong></span>' +
            '<button type="button" class="gw-btn primary" data-dw-action="save"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('批量保存')) + '</button>' +
            '<button type="button" class="gw-btn-outline" data-dw-action="import-excel"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('导入 Excel/CSV')) + '</button>' +
            '<button type="button" class="gw-btn-outline" data-dw-action="open-auto-gen"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('按台账生成流程图')) + '</button>' +
            '<button type="button" class="gw-btn-outline" data-dw-action="export-csv">' + _esc(_t('导出 CSV')) + '</button>' +
            (_state.opts && typeof _state.opts.onAutoLayout === 'function' ? '<button type="button" class="gw-btn-outline" data-dw-action="auto-layout">' + _esc(_t('适配画布视图')) + '</button>' : '') +
            '<button type="button" class="gw-btn-outline" data-dw-action="refresh">' + _esc(_t('刷新')) + '</button>' +
            (_state.opts && _state.opts.onClose ? '<button type="button" class="gw-btn-outline" data-dw-action="close">' + _esc(_t('收起')) + '</button>' : '') +
          '</div>' +
        '</div>' +
        msgHtml +
        _renderImportPreviewBar() +
        _renderAutoGenBar() +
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

    el.querySelectorAll('[data-dw-autogen]').forEach(function (ctrl) {
      var evt = ctrl.tagName === 'SELECT' ? 'change' : 'input';
      ctrl.addEventListener(evt, function () {
        var key = ctrl.getAttribute('data-dw-autogen');
        if (key === 'mode') {
          _state.autoGenMode = ctrl.value;
          if (_state.autoGenMode === 'append' && _state.opts && _state.opts.processCode) {
            _state.autoGenProcessCode = _state.opts.processCode;
          }
          _render();
        } else if (key === 'process_code') {
          _state.autoGenProcessCode = ctrl.value;
        } else if (key === 'process_name') {
          _state.autoGenProcessName = ctrl.value;
        }
      });
    });

    el.querySelectorAll('[data-dw-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-dw-action');
        if (act === 'save') _batchSave();
        else if (act === 'import-excel') _pickAndParseExcel();
        else if (act === 'confirm-import') _confirmImportExcel();
        else if (act === 'cancel-import') { _state.importPreview = null; _render(); }
        else if (act === 'open-auto-gen') _openAutoGenPanel();
        else if (act === 'confirm-auto-gen') _confirmAutoGenerate();
        else if (act === 'cancel-auto-gen') { _state.autoGenOpen = false; _render(); }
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
      _state.importPreview = null;
      _state.autoGenOpen = false;
    },
  };
})();
