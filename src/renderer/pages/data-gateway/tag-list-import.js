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
    return { processCode: (opts && opts.processCode) || '', onDone: (opts && opts.onDone) || null,
      filePath: '', preview: null, choices: Object.create(null), busy: false, error: '' };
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

  function _render() {
    var body;
    var footer = '<button class="gw-btn" ' + gwAction('tl.cancel') + '>' + escapeHtml(t('取消')) + '</button>';
    if (!_tl.preview) {
      body = '<div style="line-height:1.8;font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
        escapeHtml(t('位号表就是工厂的 DCS 点表或仪表索引（Excel / CSV），至少要有「位号」一列，最好还有「描述」和「单位」。导入一次后，报表里的这些位号就不用再逐列选了。')) + '</div>' +
        (_tl.error ? '<div role="alert" style="margin-top:8px;color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(_tl.error) + '</div>' : '');
      footer = '<button class="gw-btn primary" ' + (_tl.busy ? 'disabled ' : '') + gwAction('tl.pick') + '>' +
        escapeHtml(_tl.busy ? t('正在读取…') : t('选择位号表文件')) + '</button>' + footer;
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
      footer = '<button class="gw-btn primary" ' + (_tl.busy || pending.length || publishable === 0 ? 'disabled ' : '') + gwAction('tl.publish') + '>' +
        escapeHtml(_tl.busy ? t('正在导入…') : t('导入这 {n} 个位号', { n: publishable })) + '</button>' +
        '<button class="gw-btn" ' + gwAction('tl.pick') + '>' + escapeHtml(t('换一个文件')) + '</button>' + footer;
    }
    showModal(t('导入工厂位号表'), '<div style="min-width:420px;max-width:760px">' + body + '</div>', footer, false);
  }

  async function _pick() {
    if (!_tl || _tl.busy) return;
    if (!_tl.processCode) { _tl.error = t('请先选择工艺（向导里先装配工艺包）'); _render(); return; }
    var picked = null;
    try { picked = await window.api.tagList.pickFile(); } catch (e) { picked = null; }
    if (!picked || !picked.ok || !picked.data) return;
    _tl.filePath = picked.data;
    _tl.busy = true; _tl.error = ''; _render();
    var r = null;
    try { r = await window.api.tagList.preview({ file_path: _tl.filePath, process_code: _tl.processCode }); } catch (e) { r = null; }
    _tl.busy = false;
    if (!r || !r.ok) { _tl.preview = null; _tl.error = gwApiErr(r, t('读取位号表失败')); _render(); return; }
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
    'tl.cancel': function () { var done = _tl && _tl.onCancel; closeModal(); _tl = null; if (typeof done === 'function') done(); },
    'tl.choose': function (row, el) {
      if (!_tl) return;
      var v = el && el.value;
      if (v) _tl.choices[row] = v; else delete _tl.choices[row];
      _render();
    },
  });

  window.GwTagListImport = {
    /** opts: { processCode, onDone(result), onCancel() } */
    open: function (opts) {
      _tl = _fresh(opts);
      _tl.onCancel = opts && opts.onCancel;
      _render();
    },
  };
})();
