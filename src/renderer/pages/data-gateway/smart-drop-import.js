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
    draftModalOpen: false,
    draftProcesses: [],
    draftSelectedRowNumber: null,
    draftProcessCode: '',
    draftSampleTime: '',
    draftSourceLabel: '',
    draftTaskName: '',
    draftColumns: [],
    draftSubmitting: false,
    draftError: '',
    draftResult: null,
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
    _state.draftModalOpen = false;
    _state.draftSelectedRowNumber = null;
    _state.draftProcessCode = '';
    _state.draftSampleTime = '';
    _state.draftSourceLabel = '';
    _state.draftTaskName = '';
    _state.draftColumns = [];
    _state.draftSubmitting = false;
    _state.draftError = '';
    _state.draftResult = null;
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

  async function _loadSummaryProfile(filePath, sheetName, headerRowIndex) {
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var req = { filePath: filePath, sheetName: sheetName };
      if (typeof headerRowIndex === 'number' && headerRowIndex >= 0) req.headerRowIndex = headerRowIndex;
      var res = await window.api.historian.profileSummaryTable(req);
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

  async function _recheckCdpr() {
    if (!_state.cdpr || !_state.cdpr.filePath) return;
    var parsedId = parseInt(String(_state.manualTaskId || '').trim(), 10);
    var req = { filePath: _state.cdpr.filePath, confirm: false };
    if (Number.isInteger(parsedId) && parsedId > 0) req.taskId = parsedId;
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var res = await window.api.task.autoRouteCdpr(req);
      if (!res || !res.ok || !res.data) {
        return _setError((res && res.errorMsg) || _t('结果包预检失败'));
      }
      _state.cdpr = res.data;
      _state.manualTaskId = res.data.matchedTaskId ? String(res.data.matchedTaskId) : _state.manualTaskId;
      _state.busy = false;
      _render();
    } catch (e) {
      _setError((e && e.message) || _t('结果包预检失败'));
    }
  }

  async function _confirmRouteCdpr() {
    if (!_state.cdpr) return;
    var parsedId = parseInt(String(_state.manualTaskId || '').trim(), 10);
    var req = { filePath: _state.cdpr.filePath, confirm: true };
    if (Number.isInteger(parsedId) && parsedId > 0) req.taskId = parsedId;
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var res = await window.api.task.autoRouteCdpr(req);
      if (!res || !res.ok || !res.data) {
        return _setError((res && res.errorMsg) || _t('入账失败'));
      }
      _state.cdpr = res.data;
      if (res.data.committedToTask) {
        _setNotice(res.data.message || _t('已完成验签并原地入账'));
      } else {
        _setError(res.data.message || _t('离线结果包验签未通过，已拒收'));
      }
    } catch (e) {
      _setError((e && e.message) || _t('入账失败'));
    }
  }

  async function _openDraftModal() {
    if (!_state.profile) return;
    var p = _state.profile;
    var procs = [];
    try {
      if (window.api && window.api.graph && typeof window.api.graph.listProcesses === 'function') {
        var r = await window.api.graph.listProcesses();
        if (r && r.ok && Array.isArray(r.data)) procs = r.data;
      }
    } catch (e) { procs = []; }
    _state.draftProcesses = procs;
    // 红线：绝不默认预选最后一行或任意数据行，必须由用户显式选行。
    _state.draftSelectedRowNumber = null;
    _state.draftProcessCode = (_state.opts && _state.opts.processCode) || (procs.length === 1 ? procs[0].process_code : '');
    _state.draftSampleTime = '';
    _state.draftSourceLabel = '';
    _state.draftTaskName = '';
    _state.draftError = '';
    _state.draftResult = null;
    _state.draftColumns = (p.columns || []).map(function (c) {
      var d = _state.decisions.find(function (x) { return x.index === c.index; });
      var zone = d ? d.zone : c.zone;
      return {
        index: c.index,
        header: c.header,
        zone: zone === 'outcome' ? 'outcome' : 'input',
        selected: zone === 'input' || zone === 'outcome',
        unit: (d && d.unit) || c.unitGuess || '',
      };
    });
    _state.draftModalOpen = true;
    _render();
  }

  function _closeDraftModal() {
    _state.draftModalOpen = false;
    _state.draftSubmitting = false;
    _state.draftError = '';
    _render();
  }

  function _draftMissingReasons() {
    var missing = [];
    if (!Number.isInteger(_state.draftSelectedRowNumber) || _state.draftSelectedRowNumber <= 0) {
      missing.push(_t('请显式选择一行数据（不默认取最后一行）'));
    }
    if (!String(_state.draftProcessCode || '').trim()) {
      missing.push(_t('请选择所属工艺'));
    }
    var ts = String(_state.draftSampleTime || '').trim();
    if (!ts || !Number.isFinite(Date.parse(ts))) {
      missing.push(_t('请填写有效的采样/业务时间'));
    }
    if (!String(_state.draftSourceLabel || '').trim()) {
      missing.push(_t('请填写或选择数据来源'));
    }
    var picked = _state.draftColumns.filter(function (c) { return c.selected; });
    if (!picked.length) {
      missing.push(_t('请至少勾选一列指标'));
    } else {
      var missingUnit = picked.filter(function (c) { return !String(c.unit || '').trim(); });
      if (missingUnit.length) {
        missing.push(_t('请补齐勾选列的单位（无单位可填“无量纲”）'));
      }
    }
    return missing;
  }

  async function _submitDraftTask() {
    if (_state.draftSubmitting || !_state.profile) return;
    var missing = _draftMissingReasons();
    if (missing.length) {
      _state.draftError = missing.join('；');
      _render();
      return;
    }
    var selectedCols = _state.draftColumns
      .filter(function (c) { return c.selected; })
      .map(function (c) {
        return {
          index: c.index,
          header: c.header,
          zone: c.zone === 'outcome' ? 'outcome' : 'input',
          unit: String(c.unit || '').trim(),
        };
      });
    _state.draftSubmitting = true;
    _state.draftError = '';
    _render();
    try {
      var res = await window.api.historian.createDraftTaskFromSummaryRow({
        filePath: _state.profile.filePath,
        sheetName: _state.profile.sheetName,
        headerRowIndex: _state.profile.headerRowIndex,
        selectedRowNumber: _state.draftSelectedRowNumber,
        processCode: String(_state.draftProcessCode).trim(),
        sampleTime: String(_state.draftSampleTime).trim(),
        sourceLabel: String(_state.draftSourceLabel).trim(),
        taskName: String(_state.draftTaskName || '').trim() || undefined,
        selectedColumns: selectedCols,
      });
      _state.draftSubmitting = false;
      if (!res || !res.ok || !res.data) {
        _state.draftError = (res && res.errorMsg) || _t('生成草稿任务失败');
        _render();
        return;
      }
      _state.draftResult = res.data;
      _state.draftModalOpen = false;
      _setNotice(_t('已按显式选行生成正式任务草稿'));
    } catch (e) {
      _state.draftSubmitting = false;
      _state.draftError = (e && e.message) || _t('生成草稿任务失败');
      _render();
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

  function _delimiterText(delimiter) {
    if (delimiter === '\t') return _t('制表符（Tab）');
    if (delimiter === ';') return _t('分号（;）');
    if (delimiter === ',') return _t('逗号（,）');
    return '';
  }

  function _renderPseudoXlsBanner(delimiter) {
    var dLabel = _delimiterText(delimiter);
    return (
      '<div style="margin-top:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--warning, #d97706);background:rgba(217,119,6,0.1);font-size:12px;color:var(--text-primary)">' +
        '<strong>' + _esc(_t('检测到纯文本伪 .xls 文件')) + '</strong>' +
        '<span style="margin-left:6px">' + _esc(_t('已按受限文本表格读取，请确认分列与内容后再导入。')) + '</span>' +
        (dLabel ? '<span style="margin-left:6px;color:var(--text-secondary)">' + _esc(_t('识别分隔符')) + '：' + _esc(dLabel) + '</span>' : '') +
      '</div>'
    );
  }

  function _renderHeaderCandidateBar(p) {
    if (!p.headerNeedsConfirmation || !p.headerCandidates || !p.headerCandidates.length) return '';
    var btns = p.headerCandidates.map(function (c) {
      var active = c.rowIndex === p.headerRowIndex;
      var preview = (c.preview || []).slice(0, 3).join(' / ');
      return (
        '<button type="button" class="' + (active ? 'gw-btn primary' : 'gw-btn-outline') + '" style="font-size:11px;padding:2px 8px" data-sdi-header-row="' + c.rowIndex + '" title="' + _esc(preview) + '">' +
          _esc(_t('源行号')) + ' ' + c.sourceRowNumber +
        '</button>'
      );
    }).join(' ');
    return (
      '<div style="margin-top:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--warning, #d97706);background:rgba(217,119,6,0.06);font-size:12px;display:flex;align-items:center;flex-wrap:wrap;gap:6px">' +
        '<span>' + _esc(_t('表头行置信度较低，请确认候选源行号')) + '：</span>' +
        btns +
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

    var pseudoBanner = (p.formatHint === 'pseudo_text_xls' || (_state.triage && _state.triage.formatHint === 'pseudo_text_xls'))
      ? _renderPseudoXlsBanner(p.detectedDelimiter || (_state.triage && _state.triage.detectedDelimiter))
      : '';
    var headerCandidateBar = _renderHeaderCandidateBar(p);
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

    var draftReceiptHtml = _state.draftResult
      ? '<div style="margin-top:10px;padding:10px 12px;border-radius:8px;border:1px solid var(--success,#16a34a);background:rgba(22,163,74,0.06);font-size:12px">' +
          '<strong>' + _esc(_t('已生成任务草稿')) + '：#' + _esc(_state.draftResult.taskId) + ' · ' + _esc(_state.draftResult.taskName) + '</strong>' +
          '<div style="margin-top:4px;color:var(--text-secondary)">' +
            _esc(_t('源行号')) + ' ' + _esc(_state.draftResult.selectedRowNumber) + ' · ' +
            _esc(_t('工艺')) + ' ' + _esc(_state.draftResult.processCode) + ' · ' +
            _esc(_t('输入')) + ' ' + _esc(_state.draftResult.inputCount) + ' · ' +
            _esc(_t('结果')) + ' ' + _esc(_state.draftResult.outcomeCount) +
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
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<button type="button" class="gw-btn-outline" data-sdi-action="reset">' + _esc(_t('重新拖入')) + '</button>' +
            '<button type="button" class="gw-btn" data-sdi-action="open-draft-modal"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('选行转为任务草稿')) + '</button>' +
            '<button type="button" class="gw-btn primary" data-sdi-action="confirm-import"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('一键确认导入')) + '</button>' +
          '</div>' +
        '</div>' +
        pseudoBanner +
        headerCandidateBar +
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
        draftReceiptHtml +
      '</div>'
    );
  }

  function _renderDraftModal() {
    if (!_state.draftModalOpen || !_state.profile) return '';
    var p = _state.profile;
    var rows = Array.isArray(p.sampleRows) ? p.sampleRows : [];
    var missing = _draftMissingReasons();
    var canSubmit = missing.length === 0 && !_state.draftSubmitting;

    var procOptions = '<option value="">' + _esc(_t('请选择所属工艺')) + '</option>' +
      (_state.draftProcesses || []).map(function (pr) {
        var code = pr.process_code || '';
        return '<option value="' + _esc(code) + '"' + (code === _state.draftProcessCode ? ' selected' : '') + '>' + _esc(pr.process_name || code) + '</option>';
      }).join('');
    // 若当前工艺不在列表内（精简测试环境），保留显式值输入选项
    if (_state.draftProcessCode && !(_state.draftProcesses || []).some(function (pr) { return pr.process_code === _state.draftProcessCode; })) {
      procOptions += '<option value="' + _esc(_state.draftProcessCode) + '" selected>' + _esc(_state.draftProcessCode) + '</option>';
    }

    var rowListHtml = rows.length
      ? '<table class="gw-table" style="width:100%;font-size:12px"><thead><tr><th style="width:60px">' + _esc(_t('选择')) + '</th><th style="width:72px">' + _esc(_t('源行号')) + '</th><th>' + _esc(_t('行数据预览')) + '</th></tr></thead><tbody>' +
        rows.map(function (r) {
          var checked = _state.draftSelectedRowNumber === r.sourceRowNumber;
          var previewText = (r.cells || []).slice(0, 6).map(function (cell, i) {
            var h = (p.columns[i] && p.columns[i].header) || ('C' + (i + 1));
            return h + '=' + (cell || '—');
          }).join(' | ');
          return '<tr' + (checked ? ' style="background:rgba(59,130,246,0.08)"' : '') + '>' +
            '<td><input type="radio" name="sdiDraftRow" data-sdi-draft-row="' + r.sourceRowNumber + '"' + (checked ? ' checked' : '') + ' /></td>' +
            '<td class="mono">' + r.sourceRowNumber + '</td>' +
            '<td style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + _esc(previewText) + '">' + _esc(previewText) + '</td>' +
          '</tr>';
        }).join('') +
        '</tbody></table>'
      : '<div style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('没有可选的数据体行')) + '</div>';

    var activeRow = rows.find(function (r) { return r.sourceRowNumber === _state.draftSelectedRowNumber; }) || null;
    var colListHtml = _state.draftColumns.map(function (c, i) {
      var valText = activeRow && activeRow.cells ? (activeRow.cells[c.index] || '—') : '—';
      return '<tr>' +
        '<td><input type="checkbox" data-sdi-draft-col="' + i + '"' + (c.selected ? ' checked' : '') + ' /></td>' +
        '<td>' + _esc(c.header) + '</td>' +
        '<td><select data-sdi-draft-col-zone="' + i + '" style="font-size:11px;padding:2px 4px;border:1px solid var(--border);border-radius:4px;background:var(--bg-card);color:var(--text-primary)">' +
          '<option value="input"' + (c.zone === 'input' ? ' selected' : '') + '>' + _esc(_t('输入条件')) + '</option>' +
          '<option value="outcome"' + (c.zone === 'outcome' ? ' selected' : '') + '>' + _esc(_t('结果指标')) + '</option>' +
        '</select></td>' +
        '<td class="mono">' + _esc(valText) + '</td>' +
        '<td><input type="text" data-sdi-draft-col-unit="' + i + '" value="' + _esc(c.unit) + '" placeholder="' + _esc(_t('必填，无则填无量纲')) + '" style="width:120px;padding:2px 6px;border:1px solid var(--border);border-radius:4px;font-size:11px;background:var(--bg-card);color:var(--text-primary)" /></td>' +
      '</tr>';
    }).join('');

    return (
      '<div data-sdi-draft-modal="1" style="position:fixed;inset:0;background:rgba(15,23,42,0.5);z-index:1200;display:flex;align-items:center;justify-content:center;padding:16px">' +
        '<div role="dialog" aria-modal="true" style="background:var(--bg-primary,#fff);border:1px solid var(--border);border-radius:12px;width:min(860px,96vw);max-height:90vh;overflow:auto;padding:16px 18px;box-shadow:0 20px 50px rgba(0,0,0,0.2)">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">' +
            '<strong style="font-size:15px;color:var(--text-primary)">' + _esc(_t('显式选行生成正式任务草稿')) + '</strong>' +
            '<button type="button" class="gw-btn-outline" data-sdi-action="close-draft-modal">' + _esc(_t('关闭')) + '</button>' +
          '</div>' +
          '<div style="font-size:12px;color:var(--text-secondary);margin-bottom:10px">' +
            _esc(_t('必须显式选定源行、列、时间、单位、工艺与数据来源；系统严禁静默取最后一行直接转正。')) +
          '</div>' +
          '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-bottom:12px">' +
            '<label style="font-size:12px;display:flex;flex-direction:column;gap:4px">' + _esc(_t('所属工艺（必填）')) +
              '<select data-sdi-draft-field="processCode" style="padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)">' + procOptions + '</select>' +
            '</label>' +
            '<label style="font-size:12px;display:flex;flex-direction:column;gap:4px">' + _esc(_t('采样/业务时间（必填）')) +
              '<input type="text" data-sdi-draft-field="sampleTime" value="' + _esc(_state.draftSampleTime) + '" placeholder="2026-12-26 08:00:00" style="padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)" />' +
            '</label>' +
            '<label style="font-size:12px;display:flex;flex-direction:column;gap:4px">' + _esc(_t('数据来源（必填）')) +
              '<input type="text" data-sdi-draft-field="sourceLabel" value="' + _esc(_state.draftSourceLabel) + '" placeholder="' + _esc(_t('如：班组日报表 / 化验汇总台账')) + '" style="padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)" />' +
            '</label>' +
            '<label style="font-size:12px;display:flex;flex-direction:column;gap:4px">' + _esc(_t('草稿名称（可选）')) +
              '<input type="text" data-sdi-draft-field="taskName" value="' + _esc(_state.draftTaskName) + '" placeholder="' + _esc(_t('默认按文件名与源行号命名')) + '" style="padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary)" />' +
            '</label>' +
          '</div>' +
          '<div style="font-size:12px;font-weight:600;margin-bottom:6px">' + _esc(_t('1. 显式选择源数据行（必选，不默认最后一行）')) + '</div>' +
          '<div style="max-height:190px;overflow:auto;border:1px solid var(--border);border-radius:8px;margin-bottom:12px">' + rowListHtml + '</div>' +
          '<div style="font-size:12px;font-weight:600;margin-bottom:6px">' + _esc(_t('2. 勾选列并确认单位（必填）')) + '</div>' +
          '<div style="max-height:200px;overflow:auto;border:1px solid var(--border);border-radius:8px;margin-bottom:10px">' +
            '<table class="gw-table" style="width:100%;font-size:12px"><thead><tr><th style="width:52px">' + _esc(_t('纳入')) + '</th><th>' + _esc(_t('列名')) + '</th><th style="width:110px">' + _esc(_t('归属')) + '</th><th style="width:110px">' + _esc(_t('所选行读数')) + '</th><th style="width:140px">' + _esc(_t('单位')) + '</th></tr></thead><tbody>' + colListHtml + '</tbody></table>' +
          '</div>' +
          (missing.length ? '<div style="font-size:11px;color:var(--warning,#d97706);margin-bottom:8px">' + _esc(_t('待补齐：')) + _esc(missing.join('；')) + '</div>' : '') +
          (_state.draftError ? '<div style="font-size:12px;color:var(--danger,#dc2626);margin-bottom:8px">' + _esc(_state.draftError) + '</div>' : '') +
          '<div style="display:flex;justify-content:flex-end;gap:8px">' +
            '<button type="button" class="gw-btn-outline" data-sdi-action="close-draft-modal">' + _esc(_t('取消')) + '</button>' +
            '<button type="button" class="gw-btn primary" data-sdi-action="submit-draft-modal"' + (canSubmit ? '' : ' disabled') + '>' + _esc(_state.draftSubmitting ? _t('正在生成…') : _t('生成正式任务草稿')) + '</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function _signatureBadge(status) {
    if (status === 'verified_envelope') {
      return { text: _t('信封预检通过（待确认入账）'), color: 'var(--success,#16a34a)' };
    }
    if (status === 'hash_mismatch') {
      return { text: _t('指纹不匹配（疑似篡改）'), color: 'var(--danger,#dc2626)' };
    }
    if (status === 'unsigned_or_legacy') {
      return { text: _t('未签名或旧版回包（严格拒收）'), color: 'var(--danger,#dc2626)' };
    }
    if (status === 'context_missing') {
      return { text: _t('缺少导出上下文（严格拒收）'), color: 'var(--danger,#dc2626)' };
    }
    if (status === 'invalid_state') {
      return { text: _t('任务状态不符（不可入账）'), color: 'var(--warning,#d97706)' };
    }
    if (status === 'task_not_found') {
      return { text: _t('未匹配到任务'), color: 'var(--warning,#d97706)' };
    }
    return { text: _t('格式未通过校验'), color: 'var(--danger,#dc2626)' };
  }

  function _renderCdprView() {
    var c = _state.cdpr;
    if (!c) return '';
    var badge = _signatureBadge(c.signatureStatus);
    var committed = !!c.committedToTask;
    var verifyText = c.verificationSummary || c.previewSummary || '';
    var recLabel = Number.isFinite(c.recCount) ? c.recCount : (c.recommendationCount || 0);
    var taskLabel = c.matchedTaskId
      ? ('#' + c.matchedTaskId + (c.matchedTaskCode ? (' · ' + c.matchedTaskCode) : '') + (c.taskStatus ? (' · ' + c.taskStatus) : ''))
      : _t('未匹配');
    return (
      '<div style="margin-top:12px;border:1px solid var(--border);border-radius:10px;padding:12px;background:var(--bg-card)">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">' +
          '<div>' +
            '<strong style="font-size:13px">' + _esc(c.fileName) + '</strong>' +
            '<span style="margin-left:8px;font-size:11px;font-weight:600;color:' + badge.color + '">' + _esc(committed ? _t('已完成验签并入账') : badge.text) + '</span>' +
          '</div>' +
          '<button type="button" class="gw-btn-outline" data-sdi-action="reset">' + _esc(_t('重新拖入')) + '</button>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-top:8px;font-size:12px;background:rgba(15,23,42,0.03);padding:8px 10px;border-radius:8px">' +
          '<div><span style="color:var(--text-secondary)">' + _esc(_t('匹配任务')) + '：</span><strong class="mono">' + _esc(taskLabel) + '</strong></div>' +
          '<div><span style="color:var(--text-secondary)">' + _esc(_t('建议条数')) + '：</span><strong>' + _esc(String(recLabel)) + '</strong></div>' +
          '<div><span style="color:var(--text-secondary)">' + _esc(_t('验签摘要')) + '：</span><span>' + _esc(verifyText) + '</span></div>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap">' +
          '<label style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('目标任务 ID')) + '</label>' +
          '<input type="number" min="1" data-sdi-task-id="1" value="' + _esc(_state.manualTaskId) + '" placeholder="' + _esc(_t('自动匹配或手动输入')) + '" style="width:140px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-body,transparent);color:var(--text-primary);font-size:12px"' + (committed ? ' disabled' : '') + ' />' +
          (!committed ? '<button type="button" class="gw-btn-outline" data-sdi-action="recheck-cdpr"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('重新验签预检')) + '</button>' : '') +
          '<button type="button" class="gw-btn primary" data-sdi-action="confirm-cdpr"' + ((_state.busy || committed || !c.canCommitInPlace) ? ' disabled' : '') + '>' + _esc(committed ? _t('已入账') : _t('确认入账')) + '</button>' +
          (committed && c.matchedTaskId ? '<button type="button" class="gw-btn primary" data-sdi-action="go-decision">' + _esc(_t('前往决策分析')) + '</button>' : '') +
        '</div>' +
        '<div style="font-size:12px;color:var(--text-secondary);margin-top:8px">' + _esc(c.message) + '</div>' +
      '</div>'
    );
  }

  function _renderOtherTriageView() {
    var tri = _state.triage;
    if (!tri || tri.category === 'summary_table' || tri.category === 'cdpr_result') return '';
    var isPipeline = tri.category === 'timeseries_historian' || tri.category === 'lab_report';
    var pseudoBanner = tri.formatHint === 'pseudo_text_xls'
      ? _renderPseudoXlsBanner(tri.detectedDelimiter)
      : '';
    return (
      '<div style="margin-top:12px;border:1px solid var(--border);border-radius:10px;padding:12px;background:var(--bg-card)">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">' +
          '<div>' +
            '<strong style="font-size:13px">' + _esc(tri.fileName) + '</strong>' +
            '<div style="font-size:12px;color:var(--text-secondary);margin-top:4px">' + _esc(tri.reason) + '</div>' +
          '</div>' +
          '<div style="display:flex;gap:8px">' +
            (isPipeline ? '<button type="button" class="gw-btn primary" data-sdi-action="go-pipeline">' + _esc(_t('前往导入流水线')) + '</button>' : '') +
            '<button type="button" class="gw-btn-outline" data-sdi-action="reset">' + _esc(_t('重新拖入')) + '</button>' +
          '</div>' +
        '</div>' +
        pseudoBanner +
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
      '</div>' +
      _renderDraftModal();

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
            var picked = typeof res === 'string'
              ? res
              : (res && (typeof res.data === 'string' ? res.data : (res.filePath || (res.data && res.data.filePath))));
            if (picked) _handleFilePath(picked);
          } catch (e) {
            _setError((e && e.message) || _t('选择文件失败'));
          }
        } else if (act === 'toggle-ignored') {
          _state.showIgnored = !_state.showIgnored;
          _render();
        } else if (act === 'confirm-import') {
          _confirmImportSummary();
        } else if (act === 'open-draft-modal') {
          _openDraftModal();
        } else if (act === 'close-draft-modal') {
          _closeDraftModal();
        } else if (act === 'submit-draft-modal') {
          _submitDraftTask();
        } else if (act === 'recheck-cdpr') {
          _recheckCdpr();
        } else if (act === 'confirm-cdpr') {
          _confirmRouteCdpr();
        } else if (act === 'go-decision') {
          var targetTaskId = _state.cdpr && parseInt(String(_state.cdpr.matchedTaskId), 10);
          if (Number.isInteger(targetTaskId) && targetTaskId > 0) {
            if (typeof window.openDecisionForTask === 'function') window.openDecisionForTask(targetTaskId);
            else if (typeof window.switchPage === 'function') window.switchPage('page-decision-center', { decisionTaskId: targetTaskId });
          }
        } else if (act === 'go-pipeline') {
          var tri = _state.triage;
          var handoff = tri && tri.filePath ? {
            filePath: tri.filePath,
            fileName: tri.fileName,
            category: tri.category,
            processCode: (_state.opts && _state.opts.processCode) || '',
          } : null;
          if (_state.opts && typeof _state.opts.onGoPipeline === 'function') _state.opts.onGoPipeline(handoff);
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

    el.querySelectorAll('[data-sdi-header-row]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!_state.profile) return;
        var nextRow = parseInt(btn.getAttribute('data-sdi-header-row'), 10);
        if (Number.isInteger(nextRow) && nextRow >= 0) {
          _loadSummaryProfile(_state.profile.filePath, _state.profile.sheetName, nextRow);
        }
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

    el.querySelectorAll('[data-sdi-draft-row]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        var rowNo = parseInt(radio.getAttribute('data-sdi-draft-row'), 10);
        if (Number.isInteger(rowNo) && rowNo > 0) {
          _state.draftSelectedRowNumber = rowNo;
          _state.draftError = '';
          _render();
        }
      });
    });

    el.querySelectorAll('[data-sdi-draft-field]').forEach(function (inp) {
      var field = inp.getAttribute('data-sdi-draft-field');
      var evtName = inp.tagName === 'SELECT' ? 'change' : 'input';
      inp.addEventListener(evtName, function () {
        if (field === 'processCode') _state.draftProcessCode = inp.value;
        else if (field === 'sampleTime') _state.draftSampleTime = inp.value;
        else if (field === 'sourceLabel') _state.draftSourceLabel = inp.value;
        else if (field === 'taskName') _state.draftTaskName = inp.value;
        // 仅在 select 切换或状态就绪变更时重绘，避免输入框失焦
        if (evtName === 'change') _render();
        else {
          var submitBtn = el.querySelector('[data-sdi-action="submit-draft-modal"]');
          if (submitBtn) submitBtn.disabled = _draftMissingReasons().length > 0 || _state.draftSubmitting;
        }
      });
    });

    el.querySelectorAll('[data-sdi-draft-col]').forEach(function (chk) {
      chk.addEventListener('change', function () {
        var idx = parseInt(chk.getAttribute('data-sdi-draft-col'), 10);
        if (Number.isInteger(idx) && _state.draftColumns[idx]) {
          _state.draftColumns[idx].selected = !!chk.checked;
          _render();
        }
      });
    });

    el.querySelectorAll('[data-sdi-draft-col-zone]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        var idx = parseInt(sel.getAttribute('data-sdi-draft-col-zone'), 10);
        if (Number.isInteger(idx) && _state.draftColumns[idx]) {
          _state.draftColumns[idx].zone = sel.value === 'outcome' ? 'outcome' : 'input';
          _render();
        }
      });
    });

    el.querySelectorAll('[data-sdi-draft-col-unit]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var idx = parseInt(inp.getAttribute('data-sdi-draft-col-unit'), 10);
        if (Number.isInteger(idx) && _state.draftColumns[idx]) {
          _state.draftColumns[idx].unit = inp.value;
          var submitBtn = el.querySelector('[data-sdi-action="submit-draft-modal"]');
          if (submitBtn) submitBtn.disabled = _draftMissingReasons().length > 0 || _state.draftSubmitting;
        }
      });
    });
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
    getState: function () {
      return {
        triage: _state.triage,
        cdpr: _state.cdpr,
        profile: _state.profile,
        draftModalOpen: _state.draftModalOpen,
        draftSelectedRowNumber: _state.draftSelectedRowNumber,
      };
    },
  };
})();
