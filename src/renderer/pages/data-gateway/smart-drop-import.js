/**
 * Batch 1（P0）：一拖即喂智能分诊 + 自由历史汇总表三区一键确认 + .cdpr 自动归位外挂面板。
 * 暴露：window.SmartDropImport = { mount(containerEl, opts), dispose() }
 * 约束：零内联事件处理器、零 Node fs 直读、全部经 window.api.* 调用。
 */
(function () {
  'use strict';

  function _t(key) {
    return (typeof window.t === 'function') ? window.t(key) : key;
  }

  function _esc(val) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(val == null ? '' : val));
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  var _state = {
    container: null,
    opts: {},
    busy: false,
    error: '',
    notice: '',
    triage: null,
    cdpr: null,
    profile: null,
    decisions: [],
    importResult: null,
    showIgnored: false,
    manualTaskId: '',
  };

  function _sectionLabel(kind) {
    if (kind === 'header') return _t('表头');
    if (kind === 'body') return _t('数据体');
    if (kind === 'summary_footer') return _t('汇总尾行');
    if (kind === 'note') return _t('备注行');
    if (kind === 'blank') return _t('空行');
    return kind || '';
  }

  function _setError(msg) {
    _state.error = msg || '';
    _state.notice = '';
    _state.busy = false;
    _render();
  }

  function _setNotice(msg) {
    _state.notice = msg || '';
    _state.error = '';
    _state.busy = false;
    _render();
  }

  function _resetFlow() {
    _state.busy = false;
    _state.error = '';
    _state.notice = '';
    _state.triage = null;
    _state.cdpr = null;
    _state.profile = null;
    _state.decisions = [];
    _state.importResult = null;
    _state.manualTaskId = '';
    _render();
  }

  async function _handleFilePath(filePath) {
    if (!filePath) return;
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _state.triage = null;
    _state.cdpr = null;
    _state.profile = null;
    _state.decisions = [];
    _state.importResult = null;
    _render();

    try {
      var processCode = _state.opts && _state.opts.processCode ? _state.opts.processCode : undefined;
      var triRes = await window.api.historian.triageDroppedFile({ filePath: filePath, processCode: processCode });
      if (!triRes || !triRes.ok || !triRes.data) {
        return _setError((triRes && triRes.errorMsg) || _t('文件识别失败'));
      }
      var tri = triRes.data;
      _state.triage = tri;

      if (tri.category === 'cdpr_result') {
        var preRes = await window.api.task.autoRouteCdpr({ filePath: filePath, confirm: false });
        if (preRes && preRes.ok && preRes.data) {
          _state.cdpr = preRes.data;
          _state.manualTaskId = preRes.data.matchedTaskId ? String(preRes.data.matchedTaskId) : '';
        } else {
          _state.error = (preRes && preRes.errorMsg) || _t('结果包预检失败');
        }
        _state.busy = false;
        _render();
        return;
      }

      if (tri.category === 'summary_table') {
        await _loadSummaryProfile(filePath, undefined);
        return;
      }

      _state.busy = false;
      _render();
    } catch (e) {
      _setError((e && e.message) || _t('文件处理失败'));
    }
  }

  async function _loadSummaryProfile(filePath, sheetName) {
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var res = await window.api.historian.profileSummaryTable({ filePath: filePath, sheetName: sheetName });
      if (!res || !res.ok || !res.data) {
        return _setError((res && res.errorMsg) || _t('表格剖析失败'));
      }
      _state.profile = res.data;
      _state.decisions = (res.data.columns || []).map(function (c) {
        return {
          index: c.index,
          header: c.header,
          zone: c.zone,
          role: c.role,
          unit: c.unitGuess || null,
        };
      });
      _state.busy = false;
      _render();
    } catch (e) {
      _setError((e && e.message) || _t('表格剖析失败'));
    }
  }

  async function _confirmImportSummary() {
    if (!_state.profile) return;
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var payload = {
        filePath: _state.profile.filePath,
        sheetName: _state.profile.sheetName,
        headerRowIndex: _state.profile.headerRowIndex,
        processCode: (_state.opts && _state.opts.processCode) || undefined,
        columns: _state.decisions,
      };
      var res = await window.api.historian.importSummaryTable(payload);
      if (!res || !res.ok || !res.data) {
        return _setError((res && res.errorMsg) || _t('导入失败'));
      }
      _state.importResult = res.data;
      _setNotice(_t('自由汇总表导入完成'));
    } catch (e) {
      _setError((e && e.message) || _t('导入失败'));
    }
  }

  async function _confirmRouteCdpr() {
    if (!_state.cdpr) return;
    var parsedId = Number(String(_state.manualTaskId || '').trim());
    var req = { filePath: _state.cdpr.filePath, confirm: true };
    if (Number.isInteger(parsedId) && parsedId > 0) req.taskId = parsedId;
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var res = await window.api.task.autoRouteCdpr(req);
      if (!res || !res.ok || !res.data) {
        return _setError((res && res.errorMsg) || _t('归位失败'));
      }
      _state.cdpr = res.data;
      if (res.data.committed) {
        _setNotice(res.data.message || _t('已登记归位回执'));
      } else {
        _setError(res.data.message || _t('未能完成归位'));
      }
    } catch (e) {
      _setError((e && e.message) || _t('归位失败'));
    }
  }

  function _renderColumnCard(col) {
    var dec = _state.decisions.find(function (d) { return d.index === col.index; }) || { zone: col.zone };
    var missPct = Math.round((col.missingRate || 0) * 100);
    var statText = col.dataType === 'number' && col.mean != null
      ? (_t('均值') + ' ' + col.mean + ' · ' + _t('范围') + ' [' + col.min + ', ' + col.max + ']')
      : (col.sampleValues && col.sampleValues.length ? col.sampleValues.join(' / ') : '—');
    return (
      '<div class="sdi-col-card" style="border:1px solid var(--border);border-radius:8px;padding:8px 10px;background:var(--bg-card);display:flex;flex-direction:column;gap:4px">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">' +
          '<strong style="font-size:12px;color:var(--text-primary);word-break:break-all">' + _esc(col.header) + '</strong>' +
          '<select data-sdi-zone="' + col.index + '" style="font-size:11px;padding:2px 6px;border:1px solid var(--border);border-radius:6px;background:var(--bg-body,transparent);color:var(--text-primary)">' +
            '<option value="input"' + (dec.zone === 'input' ? ' selected' : '') + '>' + _esc(_t('输入条件')) + '</option>' +
            '<option value="outcome"' + (dec.zone === 'outcome' ? ' selected' : '') + '>' + _esc(_t('结果指标')) + '</option>' +
            '<option value="ignored"' + (dec.zone === 'ignored' ? ' selected' : '') + '>' + _esc(_t('无关暂存')) + '</option>' +
          '</select>' +
        '</div>' +
        '<div style="font-size:11px;color:var(--text-secondary)">' +
          _esc(col.dataType) +
          (col.unitGuess ? (' · ' + _esc(col.unitGuess)) : '') +
          ' · ' + _esc(_t('缺失')) + ' ' + missPct + '%' +
        '</div>' +
        '<div style="font-size:11px;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="' + _esc(statText) + '">' + _esc(statText) + '</div>' +
      '</div>'
    );
  }

  function _renderSummaryView() {
    var p = _state.profile;
    if (!p) return '';
    var inputCols = p.columns.filter(function (c) {
      var d = _state.decisions.find(function (x) { return x.index === c.index; });
      return (d ? d.zone : c.zone) === 'input';
    });
    var outcomeCols = p.columns.filter(function (c) {
      var d = _state.decisions.find(function (x) { return x.index === c.index; });
      return (d ? d.zone : c.zone) === 'outcome';
    });
    var ignoredCols = p.columns.filter(function (c) {
      var d = _state.decisions.find(function (x) { return x.index === c.index; });
      return (d ? d.zone : c.zone) === 'ignored';
    });

    var secBadges = (p.sections || []).map(function (s) {
      return '<span class="badge" style="font-size:11px;padding:2px 8px;border:1px solid var(--border);border-radius:999px;margin-right:6px">' +
        _esc(_sectionLabel(s.kind)) + ' · ' + s.rowCount + ' ' + _esc(_t('行')) +
      '</span>';
    }).join('');

    var sheetPicker = (p.availableSheets && p.availableSheets.length > 1)
      ? '<label style="font-size:12px;color:var(--text-secondary);margin-left:8px">' + _esc(_t('工作表')) + ' ' +
        '<select data-sdi-sheet="1" style="font-size:12px;padding:2px 6px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)">' +
        p.availableSheets.map(function (name) {
          return '<option value="' + _esc(name) + '"' + (name === p.sheetName ? ' selected' : '') + '>' + _esc(name) + '</option>';
        }).join('') +
        '</select></label>'
      : '';

    var warnHtml = (p.qualityWarnings && p.qualityWarnings.length)
      ? '<div style="padding:8px 10px;border-radius:8px;border:1px solid var(--warning, #d97706);background:rgba(217,119,6,0.08);font-size:12px;color:var(--text-primary);margin-top:8px">' +
        p.qualityWarnings.map(function (w) { return '<div>• ' + _esc(w) + '</div>'; }).join('') +
        '</div>'
      : '';

    var receiptHtml = _state.importResult
      ? '<div style="margin-top:10px;padding:10px 12px;border-radius:8px;border:1px solid var(--accent);background:rgba(37,99,235,0.06);font-size:12px">' +
          '<strong>' + _esc(_t('已导入批次')) + '：' + _esc(_state.importResult.batchId) + '</strong>' +
          '<div style="margin-top:4px;color:var(--text-secondary)">' +
            _esc(_t('数据行')) + ' ' + _state.importResult.importedRows + ' · ' +
            _esc(_t('输入条件')) + ' ' + _state.importResult.inputColumns + ' · ' +
            _esc(_t('结果指标')) + ' ' + _state.importResult.outcomeColumns + ' · ' +
            _esc(_t('无关暂存')) + ' ' + _state.importResult.ignoredColumns +
          '</div>' +
        '</div>'
      : '';

    return (
      '<div style="margin-top:12px;border-top:1px solid var(--border);padding-top:12px">' +
        '<div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px;justify-content:space-between">' +
          '<div style="display:flex;align-items:center;flex-wrap:wrap;gap:4px">' +
            '<strong style="font-size:13px">' + _esc(p.fileName) + '</strong>' +
            sheetPicker +
            '<div style="margin-left:8px">' + secBadges + '</div>' +
          '</div>' +
          '<div style="display:flex;gap:8px">' +
            '<button type="button" class="gw-btn-outline" data-sdi-action="reset">' + _esc(_t('重新拖入')) + '</button>' +
            '<button type="button" class="gw-btn primary" data-sdi-action="confirm-import"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('一键确认导入')) + '</button>' +
          '</div>' +
        '</div>' +
        warnHtml +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-top:12px">' +
          '<div>' +
            '<div style="font-size:12px;font-weight:600;margin-bottom:6px;color:var(--text-primary)">' + _esc(_t('输入条件')) + ' (' + inputCols.length + ')</div>' +
            '<div style="display:flex;flex-direction:column;gap:6px">' + (inputCols.length ? inputCols.map(_renderColumnCard).join('') : '<div style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('暂无列')) + '</div>') + '</div>' +
          '</div>' +
          '<div>' +
            '<div style="font-size:12px;font-weight:600;margin-bottom:6px;color:var(--text-primary)">' + _esc(_t('结果指标')) + ' (' + outcomeCols.length + ')</div>' +
            '<div style="display:flex;flex-direction:column;gap:6px">' + (outcomeCols.length ? outcomeCols.map(_renderColumnCard).join('') : '<div style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('暂无列')) + '</div>') + '</div>' +
          '</div>' +
          '<div style="opacity:0.9">' +
            '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">' +
              '<span style="font-size:12px;font-weight:600;color:var(--text-secondary)">' + _esc(_t('无关暂存')) + ' (' + ignoredCols.length + ')</span>' +
              '<button type="button" class="gw-btn-outline" style="font-size:11px;padding:1px 8px" data-sdi-action="toggle-ignored">' + _esc(_state.showIgnored ? _t('收起') : _t('展开')) + '</button>' +
            '</div>' +
            (_state.showIgnored
              ? '<div style="display:flex;flex-direction:column;gap:6px">' + ignoredCols.map(_renderColumnCard).join('') + '</div>'
              : '<div style="font-size:11px;color:var(--text-secondary);padding:8px;border:1px dashed var(--border);border-radius:8px">' + _esc(_t('默认暂存不参与建模，展开后可调整归属')) + '</div>') +
          '</div>' +
        '</div>' +
        receiptHtml +
      '</div>'
    );
  }

  function _renderCdprView() {
    var c = _state.cdpr;
    if (!c) return '';
    return (
      '<div style="margin-top:12px;border:1px solid var(--border);border-radius:10px;padding:12px;background:var(--bg-card)">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">' +
          '<div>' +
            '<strong style="font-size:13px">' + _esc(c.fileName) + '</strong>' +
            '<div style="font-size:12px;color:var(--text-secondary);margin-top:4px">' + _esc(c.previewSummary) + '</div>' +
          '</div>' +
          '<button type="button" class="gw-btn-outline" data-sdi-action="reset">' + _esc(_t('重新拖入')) + '</button>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap">' +
          '<label style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('目标任务 ID')) + '</label>' +
          '<input type="number" min="1" data-sdi-task-id="1" value="' + _esc(_state.manualTaskId) + '" placeholder="' + _esc(_t('自动匹配或手动输入')) + '" style="width:140px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-body,transparent);color:var(--text-primary);font-size:12px" />' +
          '<button type="button" class="gw-btn primary" data-sdi-action="confirm-cdpr"' + ((_state.busy || c.committed) ? ' disabled' : '') + '>' + _esc(c.committed ? _t('已归位') : _t('确认归位到该任务')) + '</button>' +
        '</div>' +
        '<div style="font-size:12px;color:var(--text-secondary);margin-top:8px">' + _esc(c.message) + '</div>' +
      '</div>'
    );
  }

  function _renderOtherTriageView() {
    var tri = _state.triage;
    if (!tri || tri.category === 'summary_table' || tri.category === 'cdpr_result') return '';
    var isPipeline = tri.category === 'timeseries_historian' || tri.category === 'lab_report';
    return (
      '<div style="margin-top:12px;border:1px solid var(--border);border-radius:10px;padding:12px;background:var(--bg-card);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">' +
        '<div>' +
          '<strong style="font-size:13px">' + _esc(tri.fileName) + '</strong>' +
          '<div style="font-size:12px;color:var(--text-secondary);margin-top:4px">' + _esc(tri.reason) + '</div>' +
        '</div>' +
        '<div style="display:flex;gap:8px">' +
          (isPipeline ? '<button type="button" class="gw-btn primary" data-sdi-action="go-pipeline">' + _esc(_t('前往导入流水线')) + '</button>' : '') +
          '<button type="button" class="gw-btn-outline" data-sdi-action="reset">' + _esc(_t('重新拖入')) + '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function _render() {
    var el = _state.container;
    if (!el) return;
    var statusBar = '';
    if (_state.error) {
      statusBar = '<div style="margin-top:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--danger,#dc2626);color:var(--danger,#dc2626);font-size:12px">' + _esc(_state.error) + '</div>';
    } else if (_state.notice) {
      statusBar = '<div style="margin-top:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--accent);color:var(--accent);font-size:12px">' + _esc(_state.notice) + '</div>';
    }

    el.innerHTML =
      '<div class="gw-card" style="padding:14px;border:1px solid var(--border);border-radius:10px;margin-bottom:12px">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">' +
          '<div>' +
            '<strong style="font-size:14px;color:var(--text-primary)">' + _esc(_t('一拖即喂')) + '</strong>' +
            '<span style="font-size:12px;color:var(--text-secondary);margin-left:8px">' + _esc(_t('自动识别自由历史汇总表、.cdpr 结果包、时序导出与化验单')) + '</span>' +
          '</div>' +
          (_state.opts && _state.opts.onClose
            ? '<button type="button" class="gw-btn-outline" style="font-size:12px;padding:3px 10px" data-sdi-action="close">' + _esc(_t('收起')) + '</button>'
            : '') +
        '</div>' +
        '<div data-sdi-dropzone="1" style="border:2px dashed var(--accent, var(--border));border-radius:12px;padding:28px 20px;text-align:center;cursor:pointer;background:rgba(59,130,246,0.04);transition:border-color .15s,background .15s">' +
          '<div style="font-size:15px;font-weight:600;color:var(--text-primary)">' +
            _esc(_state.busy ? _t('正在智能识别与剖析…') : _t('把 Excel / CSV / .cdpr 文件拖到这里')) +
          '</div>' +
          '<div class="cg-drop-pills">' +
            '<span class="cg-drop-pill">' + _esc(_t('历史汇总表')) + '</span>' +
            '<span class="cg-drop-pill">' + _esc(_t('.cdpr 结果包')) + '</span>' +
            '<span class="cg-drop-pill">' + _esc(_t('时序导出')) + '</span>' +
            '<span class="cg-drop-pill">' + _esc(_t('化验单')) + '</span>' +
          '</div>' +
          '<div style="margin-top:14px">' +
            '<button type="button" class="gw-btn primary" data-sdi-action="pick"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('选择本机文件')) + '</button>' +
          '</div>' +
        '</div>' +
        statusBar +
        _renderCdprView() +
        _renderSummaryView() +
        _renderOtherTriageView() +
      '</div>';

    _bindEvents(el);
  }

  function _bindEvents(el) {
    var dz = el.querySelector('[data-sdi-dropzone]');
    if (dz) {
      dz.addEventListener('dragenter', function (e) { e.preventDefault(); dz.style.borderColor = 'var(--accent)'; });
      dz.addEventListener('dragover', function (e) { e.preventDefault(); dz.style.borderColor = 'var(--accent)'; });
      dz.addEventListener('dragleave', function () { dz.style.borderColor = 'var(--border)'; });
      dz.addEventListener('drop', function (e) {
        e.preventDefault();
        dz.style.borderColor = 'var(--border)';
        var files = e.dataTransfer && e.dataTransfer.files;
        if (!files || !files.length) return;
        var fp = files[0].path;
        if (!fp) return _setError(_t('未能获取本机文件路径，请使用“选择本机文件”按钮'));
        _handleFilePath(fp);
      });
    }

    el.querySelectorAll('[data-sdi-action]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var act = btn.getAttribute('data-sdi-action');
        if (act === 'close' && _state.opts && typeof _state.opts.onClose === 'function') {
          _state.opts.onClose();
        } else if (act === 'reset') {
          _resetFlow();
        } else if (act === 'pick') {
          try {
            var res = await window.api.historian.pickFile();
            var picked = typeof res === 'string' ? res : (res && (res.filePath || (res.data && res.data.filePath)));
            if (picked) _handleFilePath(picked);
          } catch (e) {
            _setError((e && e.message) || _t('选择文件失败'));
          }
        } else if (act === 'toggle-ignored') {
          _state.showIgnored = !_state.showIgnored;
          _render();
        } else if (act === 'confirm-import') {
          _confirmImportSummary();
        } else if (act === 'confirm-cdpr') {
          _confirmRouteCdpr();
        } else if (act === 'go-pipeline') {
          if (_state.opts && typeof _state.opts.onGoPipeline === 'function') _state.opts.onGoPipeline();
          else if (typeof window.dgSwitchTab === 'function') window.dgSwitchTab('pipeline');
        }
      });
    });

    el.querySelectorAll('[data-sdi-zone]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        var idx = Number(sel.getAttribute('data-sdi-zone'));
        var nextZone = sel.value;
        var target = _state.decisions.find(function (d) { return d.index === idx; });
        if (target) target.zone = nextZone;
        _render();
      });
    });

    var sheetSel = el.querySelector('[data-sdi-sheet]');
    if (sheetSel) {
      sheetSel.addEventListener('change', function () {
        if (_state.profile) _loadSummaryProfile(_state.profile.filePath, sheetSel.value);
      });
    }

    var taskInput = el.querySelector('[data-sdi-task-id]');
    if (taskInput) {
      taskInput.addEventListener('input', function () {
        _state.manualTaskId = taskInput.value;
      });
    }
  }

  window.SmartDropImport = {
    mount: function (containerEl, opts) {
      _state.container = containerEl || null;
      _state.opts = opts || {};
      _render();
    },
    dispose: function () {
      _state.container = null;
      _state.opts = {};
    },
  };
})();
