/**
 * V6.9 I2 / R30 · 工厂位号表（DCS 点表）导入弹窗。首启向导与数据导入页共用。
 *
 * 流程：选文件 → 系统识别位号 / 描述 / 单位列并逐行给出对应 → 只有「描述相近但不完全一致」的行需要人选
 * （题目带着描述，答得出来），其余或已对应、或不在本工艺（不导入）、或被拦下（量纲冲突、与报表此前确认冲突）
 * → 确认后发布为本工艺位号表的正式映射版本。之后报表里遇到这些位号，对应与单位都已预先填好。
 */
(function () {
  'use strict';

  var _tl = null;

  function _fresh(opts) {
    opts = opts || {};
    var processCode = String(opts.processCode || '').trim();
    var processName = String(opts.processName || '').trim();
    var mode = opts.initialMode === 'draft' ? 'draft' : 'map';
    return {
      processCode: processCode,
      processName: processName,
      mode: mode,
      allowDraftBootstrap: opts.allowDraftBootstrap !== false,
      onDone: opts.onDone || null,
      onCancel: opts.onCancel || null,
      filePath: '',
      preview: null,
      draftPreview: null,
      draftSelected: Object.create(null),
      choices: Object.create(null),
      busy: false,
      error: '',
    };
  }

  function _statusLabel(status) {
    if (status === 'RESOLVED') return t('已对应');
    if (status === 'NEEDS_CHOICE') return t('请选择');
    if (status === 'BLOCKED') return t('已拦下');
    return t('不在本工艺');
  }

  /** 描述相近度明显领先时预先选好（仍可改）；分不开就留给人选。 */
  function _defaultChoice(row) {
    var c = row.candidates || [];
    if (c.length && c[0].score >= 0.8 && (!c[1] || c[1].score <= c[0].score - 0.15)) return c[0].field_code;
    return '';
  }

  function _pendingRows() {
    if (!_tl || !_tl.preview) return [];
    return _tl.preview.rows.filter(function (row) {
      return row.status === 'NEEDS_CHOICE' && !_tl.choices[row.row];
    });
  }

  function _rowHtml(row) {
    var field;
    if (row.status === 'NEEDS_CHOICE') {
      var options = [{ value: '', label: t('请选择对应参数') }].concat((row.candidates || []).map(function (c) {
        return { value: c.field_code, label: c.field_name + (c.field_unit ? ' · ' + c.field_unit : '') };
      })).concat([{ value: 'SKIP', label: t('不导入此位号') }]);
      field = gwSelect({ id: 'tlChoice_' + row.row, value: _tl.choices[row.row] || '', options: options,
        attrs: gwAction.on('change', 'tl.choose', String(row.row)) });
    } else if (row.field_name) {
      field = escapeHtml(row.field_name + (row.field_unit ? ' · ' + row.field_unit : ''));
    } else {
      field = '<span style="color:var(--text-muted)">—</span>';
    }
    var color = row.status === 'BLOCKED' ? 'var(--danger,var(--color-legacy-dc2626))'
      : row.status === 'NEEDS_CHOICE' ? 'var(--warning,var(--color-legacy-d97706))'
        : row.status === 'RESOLVED' ? 'var(--success,var(--color-legacy-16a34a))' : 'var(--text-muted)';
    return '<tr>' +
      '<td class="mono">' + escapeHtml(row.tag) + '</td>' +
      '<td>' + escapeHtml(row.description || '') + '</td>' +
      '<td>' + escapeHtml(row.unit || '') + '</td>' +
      '<td>' + field + '</td>' +
      '<td style="color:' + color + '">' + escapeHtml(_statusLabel(row.status)) +
        (row.note ? '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(row.note) + '</div>' : '') +
      '</td></tr>';
  }

  function _draftStatusLabel(status) {
    if (status === 'READY') return t('待新建草稿');
    if (status === 'EXISTING_IN_PROCESS') return t('本工艺已存在');
    if (status === 'DUPLICATE_IN_FILE') return t('点表内重复');
    return t('编码冲突已阻断');
  }

  function _selectedDraftRows() {
    if (!_tl || !_tl.draftPreview) return [];
    return _tl.draftPreview.rows.filter(function (row) {
      return row.status === 'READY' && _tl.draftSelected[row.row] === true;
    });
  }

  function _draftRowHtml(row) {
    var ready = row.status === 'READY';
    var checked = ready && _tl.draftSelected[row.row] === true;
    var color = row.status === 'CONFLICT_GLOBAL' ? 'var(--danger,var(--color-legacy-dc2626))'
      : row.status === 'READY' ? 'var(--success,var(--color-legacy-16a34a))'
        : 'var(--text-muted)';
    var checkCell = ready
      ? '<input type="checkbox"' + (checked ? ' checked' : '') + ' ' + gwAction.on('change', 'tl.toggleDraftRow', String(row.row)) + ' />'
      : '<span style="color:var(--text-muted)">—</span>';
    return '<tr>' +
      '<td style="text-align:center">' + checkCell + '</td>' +
      '<td class="mono">' + escapeHtml(row.tag) + '</td>' +
      '<td class="mono">' + escapeHtml(row.proposed_field_code) +
        (row.namespaced ? ' <span class="gw-tag tag-warning">' + escapeHtml(t('已命名空间化')) + '</span>' : '') +
      '</td>' +
      '<td>' + escapeHtml(row.field_name) + '</td>' +
      '<td>' + escapeHtml(row.unit || '—') + '</td>' +
      '<td><span class="gw-tag tag-draft">' + escapeHtml(t('本机草稿 · 待分类')) + '</span>' +
        '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('分区：{area}', { area: row.area_label || t('未分组') })) + '</div>' +
      '</td>' +
      '<td style="color:' + color + '">' + escapeHtml(_draftStatusLabel(row.status)) +
        (row.note ? '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(row.note) + '</div>' : '') +
      '</td></tr>';
  }

  function _renderDraftMode() {
    var body;
    var footer = '<button type="button" class="gw-btn" ' + gwAction('tl.cancel') + '>' + escapeHtml(t('取消')) + '</button>';
    if (!_tl.draftPreview) {
      var processInputs = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px">' +
        '<div><label style="display:block;font-size:calc(12px*var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + escapeHtml(t('目标工艺编码')) + '</label>' +
          '<input id="tlDraftProcessCode" class="gw-input" style="width:100%;box-sizing:border-box" value="' + escapeHtml(_tl.processCode) + '" ' +
            'placeholder="' + escapeHtml(t('如 CUSTOM_UNIT_01')) + '" ' + gwAction.on('input', 'tl.draftProcessCodeInput') + ' /></div>' +
        '<div><label style="display:block;font-size:calc(12px*var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + escapeHtml(t('目标工艺名称（选填）')) + '</label>' +
          '<input id="tlDraftProcessName" class="gw-input" style="width:100%;box-sizing:border-box" value="' + escapeHtml(_tl.processName) + '" ' +
            'placeholder="' + escapeHtml(t('如 一期反应装置')) + '" ' + gwAction.on('input', 'tl.draftProcessNameInput') + ' /></div>' +
      '</div>';
      body = '<div style="line-height:1.8;font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
        escapeHtml(t('当前工艺尚无字段字典时，可直接读取工厂 DCS 点表生成字典草稿预览。确认后仅建立本机字典草稿（默认「本机草稿 · 待分类」，不可直接外发；无流程拓扑关系时绝不自动生成有向边）。')) +
        '</div>' + processInputs +
        (_tl.error ? '<div role="alert" style="margin-top:8px;color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(_tl.error) + '</div>' : '');
      footer = '<button type="button" class="gw-btn primary" ' + (_tl.busy ? 'disabled ' : '') + gwAction('tl.pickDraft') + '>' +
        escapeHtml(_tl.busy ? t('正在解析点表…') : t('选择点表并生成字典草稿预览')) + '</button>' + footer;
    } else {
      var dp = _tl.draftPreview;
      var ds = dp.summary;
      var selected = _selectedDraftRows();
      body = '<div style="font-size:calc(12px*var(--font-scale));line-height:1.8;margin-bottom:8px">' +
          escapeHtml(t('目标工艺：{code} · 点表文件：{file}', { code: dp.process_code, file: dp.file_name })) + '<br>' +
          escapeHtml(t('共 {total} 行：可新建草稿 {ready}、本工艺已存在 {exist}、文件内重复 {dup}、编码冲突 {conflict}', {
            total: ds.total, ready: ds.ready, exist: ds.existing_in_process, dup: ds.duplicate_in_file, conflict: ds.conflict_global,
          })) +
        '</div>' +
        '<div role="status" style="margin-bottom:8px;padding:8px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-secondary);font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
          escapeHtml(t('安全边界提示：新建字段默认标记「本机草稿 · 待分类」（不可直接外发），不按单位推断控制/观测角色，缺分区标「未分组」，且无流程拓扑关系时绝不自动生成任何有向边。')) +
        '</div>' +
        '<div class="table-wrapper" style="max-height:360px;overflow:auto"><table class="gw-table"><thead><tr>' +
          '<th style="width:42px;text-align:center">' + escapeHtml(t('选中')) + '</th>' +
          '<th>' + escapeHtml(t('位号')) + '</th><th>' + escapeHtml(t('待建字段编码')) + '</th><th>' + escapeHtml(t('待建字段名称')) + '</th>' +
          '<th>' + escapeHtml(t('单位')) + '</th><th>' + escapeHtml(t('默认安全状态')) + '</th><th>' + escapeHtml(t('预览结论')) + '</th>' +
        '</tr></thead><tbody>' + dp.rows.map(_draftRowHtml).join('') + '</tbody></table></div>' +
        (_tl.error ? '<div role="alert" style="margin-top:8px;color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(_tl.error) + '</div>' : '');
      footer = '<button type="button" class="gw-btn primary" ' + (_tl.busy || selected.length === 0 ? 'disabled ' : '') + gwAction('tl.commitDraft') + '>' +
        escapeHtml(_tl.busy ? t('正在落库字典草稿…') : t('确认建立这 {n} 个字典草稿字段', { n: selected.length })) + '</button>' +
        '<button type="button" class="gw-btn" ' + gwAction('tl.pickDraft') + '>' + escapeHtml(t('换一个文件')) + '</button>' + footer;
    }
    showModal(t('从点表建立字典草稿'), '<div style="min-width:520px;max-width:860px">' + body + '</div>', footer, true);
  }

  function _render() {
    if (_tl && _tl.mode === 'draft') {
      _renderDraftMode();
      return;
    }
    var body;
    var footer = '<button type="button" class="gw-btn" ' + gwAction('tl.cancel') + '>' + escapeHtml(t('取消')) + '</button>';
    if (!_tl.preview) {
      body = '<div style="line-height:1.8;font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
        escapeHtml(t('位号表就是工厂的 DCS 点表或仪表索引（Excel / CSV），至少要有「位号」一列，最好还有「描述」和「单位」。导入一次后，报表里的这些位号就不用再逐列选了。')) + '</div>' +
        (_tl.error ? '<div role="alert" style="margin-top:8px;color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(_tl.error) + '</div>' : '');
      footer = '<button type="button" class="gw-btn primary" ' + (_tl.busy ? 'disabled ' : '') + gwAction('tl.pick') + '>' +
        escapeHtml(_tl.busy ? t('正在读取…') : t('选择位号表文件')) + '</button>' +
        (_tl.allowDraftBootstrap ? '<button type="button" class="gw-btn" ' + (_tl.busy ? 'disabled ' : '') + gwAction('tl.switchToDraft') + '>' + escapeHtml(t('从点表建立字典草稿')) + '</button>' : '') +
        footer;
    } else {
      var pv = _tl.preview;
      var s = pv.summary;
      var cols = pv.columns;
      var order = { NEEDS_CHOICE: 0, BLOCKED: 1, RESOLVED: 2, NOT_IN_PROCESS: 3 };
      var rows = pv.rows.slice().sort(function (a, b) { return order[a.status] - order[b.status] || a.row - b.row; });
      var pending = _pendingRows();
      var publishable = s.resolved + pv.rows.filter(function (row) {
        return row.status === 'NEEDS_CHOICE' && _tl.choices[row.row] && _tl.choices[row.row] !== 'SKIP';
      }).length;
      body = '<div style="font-size:calc(12px*var(--font-scale));line-height:1.8;margin-bottom:6px">' +
          escapeHtml(t('识别到：位号列「{a}」{b}{c}', {
            a: cols.tag,
            b: cols.description ? t('、描述列「{x}」', { x: cols.description }) : t('（没有描述列）'),
            c: cols.unit ? t('、单位列「{x}」', { x: cols.unit }) : t('（没有单位列，按参数规范单位）'),
          })) + '<br>' +
          escapeHtml(t('共 {n} 个位号：已对应 {a}、需要你选 {b}、不在本工艺 {c}、被拦下 {d}', {
            n: s.total, a: s.resolved, b: s.needs_choice, c: s.not_in_process, d: s.blocked })) +
          (pv.current ? '<br>' + escapeHtml(t('将替换当前位号表（第 {v} 版，{n} 个位号）', { v: pv.current.mapping_revision, n: pv.current.count })) : '') +
        '</div>' +
        '<div class="table-wrapper" style="max-height:360px;overflow:auto"><table class="gw-table"><thead><tr>' +
          '<th>' + escapeHtml(t('位号')) + '</th><th>' + escapeHtml(t('描述')) + '</th><th>' + escapeHtml(t('单位')) + '</th>' +
          '<th>' + escapeHtml(t('对应参数')) + '</th><th>' + escapeHtml(t('状态')) + '</th>' +
        '</tr></thead><tbody>' + rows.map(_rowHtml).join('') + '</tbody></table></div>' +
        (pending.length ? '<div style="margin-top:6px;color:var(--warning,var(--color-legacy-d97706));font-size:calc(12px*var(--font-scale))">' +
          escapeHtml(t('还有 {n} 个位号没选对应参数（或选不导入）', { n: pending.length })) + '</div>' : '') +
        (_tl.error ? '<div role="alert" style="margin-top:8px;color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(_tl.error) + '</div>' : '');
      footer = '<button type="button" class="gw-btn primary" ' + (_tl.busy || pending.length || publishable === 0 ? 'disabled ' : '') + gwAction('tl.publish') + '>' +
        escapeHtml(_tl.busy ? t('正在导入…') : t('导入这 {n} 个位号', { n: publishable })) + '</button>' +
        '<button type="button" class="gw-btn" ' + gwAction('tl.pick') + '>' + escapeHtml(t('换一个文件')) + '</button>' + footer;
    }
    showModal(t('导入工厂位号表'), '<div style="min-width:420px;max-width:760px">' + body + '</div>', footer, false);
  }

  async function _loadDraftPreview(filePath) {
    if (!_tl) return;
    if (!_tl.processCode) {
      _tl.error = t('请先填写目标工艺编码');
      _render();
      return;
    }
    _tl.filePath = filePath;
    _tl.mode = 'draft';
    _tl.busy = true;
    _tl.error = '';
    _render();
    var r = null;
    try {
      r = await window.api.tagList.previewDraft({ file_path: filePath, process_code: _tl.processCode });
    } catch (e) { r = null; }
    _tl.busy = false;
    if (!r || !r.ok || !r.data) {
      _tl.draftPreview = null;
      _tl.error = gwApiErr(r, t('解析点表草稿预览失败'));
      _render();
      return;
    }
    _tl.draftPreview = r.data;
    _tl.draftSelected = Object.create(null);
    (r.data.rows || []).forEach(function (row) {
      if (row.status === 'READY') _tl.draftSelected[row.row] = true;
    });
    _render();
  }

  async function _pickDraft() {
    if (!_tl || _tl.busy) return;
    if (!_tl.processCode) {
      _tl.error = t('请先填写目标工艺编码');
      _render();
      return;
    }
    var picked = null;
    try { picked = await window.api.tagList.pickFile(); } catch (e) { picked = null; }
    if (!picked || !picked.ok || !picked.data) return;
    await _loadDraftPreview(picked.data);
  }

  async function _commitDraft() {
    if (!_tl || !_tl.draftPreview || _tl.busy) return;
    var selected = _selectedDraftRows();
    if (!selected.length) return;
    var token = null;
    try {
      token = await requestCapabilityToken('historian.import', t('确认将点表草稿写入本工艺字段字典（默认本机草稿 · 待分类，不可直接外发），请输入密码确认'));
    } catch (e) { token = null; }
    if (!token) { _render(); return; }
    _tl.busy = true;
    _tl.error = '';
    _render();
    var r = null;
    try {
      r = await window.api.tagList.commitDraft({
        file_path: _tl.filePath,
        process_code: _tl.processCode,
        process_name: _tl.processName || _tl.processCode,
        selected_rows: selected.map(function (row) { return row.row; }),
        publish_tag_mappings: true,
      }, token);
    } catch (e) { r = null; }
    _tl.busy = false;
    if (!r || !r.ok || !r.data) {
      _tl.error = gwApiErr(r, t('建立字典草稿失败'));
      _render();
      return;
    }
    if (typeof window.invalidateAllFieldCaches === 'function') window.invalidateAllFieldCaches();
    var done = _tl.onDone;
    closeModal();
    showToast(t('已从点表建立 {n} 个字典草稿字段（默认本机草稿 · 待分类，未生成有向边）', { n: r.data.created_fields }), 'success');
    _tl = null;
    if (typeof done === 'function') done(r.data);
  }

  async function _pick() {
    if (!_tl || _tl.busy) return;
    if (!_tl.processCode) {
      if (_tl.allowDraftBootstrap) {
        _tl.mode = 'draft';
        _tl.error = '';
        _render();
        return;
      }
      _tl.error = t('请先选择工艺（向导里先装配工艺包）');
      _render();
      return;
    }
    var picked = null;
    try { picked = await window.api.tagList.pickFile(); } catch (e) { picked = null; }
    if (!picked || !picked.ok || !picked.data) return;
    _tl.filePath = picked.data;
    _tl.busy = true; _tl.error = ''; _render();
    var r = null;
    try { r = await window.api.tagList.preview({ file_path: _tl.filePath, process_code: _tl.processCode }); } catch (e) { r = null; }
    _tl.busy = false;
    if (!r || !r.ok) {
      // OPT-13：目标工艺尚无字段字典时，自动切入「从点表建立字典草稿」预览分支，不再卡死在 TAG_LIST_NO_FIELDS
      if (_tl.allowDraftBootstrap && r && r.errorCode === 'TAG_LIST_NO_FIELDS' && window.api.tagList && typeof window.api.tagList.previewDraft === 'function') {
        await _loadDraftPreview(_tl.filePath);
        return;
      }
      _tl.preview = null; _tl.error = gwApiErr(r, t('读取位号表失败')); _render(); return;
    }
    _tl.preview = r.data;
    _tl.choices = Object.create(null);
    r.data.rows.forEach(function (row) {
      if (row.status === 'NEEDS_CHOICE') { var d = _defaultChoice(row); if (d) _tl.choices[row.row] = d; }
    });
    _render();
  }

  async function _publish() {
    if (!_tl || !_tl.preview || _tl.busy || _pendingRows().length) return;
    var token = null;
    try { token = await requestCapabilityToken('historian.import', t('导入位号表会成为本工艺报表表头对应的正式依据，请输入密码确认')); } catch (e) { token = null; }
    if (!token) { _render(); return; }
    var choices = _tl.preview.rows.filter(function (row) { return row.status === 'NEEDS_CHOICE'; }).map(function (row) {
      var v = _tl.choices[row.row];
      return v === 'SKIP' ? { row: row.row, skip: true } : { row: row.row, field_code: v };
    });
    _tl.busy = true; _tl.error = ''; _render();
    var r = null;
    try { r = await window.api.tagList.publish({ file_path: _tl.filePath, process_code: _tl.processCode, choices: choices }, token); } catch (e) { r = null; }
    _tl.busy = false;
    if (!r || !r.ok) { _tl.error = gwApiErr(r, t('导入位号表失败')); _render(); return; }
    var done = _tl.onDone;
    closeModal();
    showToast(t('位号表已导入：{n} 个位号（第 {v} 版）', { n: r.data.published, v: r.data.mapping_revision }), 'success');
    _tl = null;
    if (typeof done === 'function') done(r.data);
  }

  gwRegisterActions({
    'tl.pick': function () { _pick(); },
    'tl.publish': function () { _publish(); },
    'tl.switchToDraft': function () { if (!_tl) return; _tl.mode = 'draft'; _tl.error = ''; _render(); },
    'tl.pickDraft': function () { _pickDraft(); },
    'tl.commitDraft': function () { _commitDraft(); },
    'tl.draftProcessCodeInput': function (el) { if (!_tl) return; _tl.processCode = String((el && el.value) || '').trim(); },
    'tl.draftProcessNameInput': function (el) { if (!_tl) return; _tl.processName = String((el && el.value) || '').trim(); },
    'tl.toggleDraftRow': function (row, el) {
      if (!_tl) return;
      _tl.draftSelected[row] = !!(el && el.checked);
      _render();
    },
    'tl.cancel': function () { var done = _tl && _tl.onCancel; closeModal(); _tl = null; if (typeof done === 'function') done(); },
    'tl.choose': function (row, el) {
      if (!_tl) return;
      var v = el && el.value;
      if (v) _tl.choices[row] = v; else delete _tl.choices[row];
      _render();
    },
  });

  window.GwTagListImport = {
    /** opts: { processCode, processName, initialMode, allowDraftBootstrap, onDone(result), onCancel() } */
    open: function (opts) {
      _tl = _fresh(opts);
      _render();
    },
  };
})();
