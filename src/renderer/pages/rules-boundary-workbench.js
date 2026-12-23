/**
 * Batch 3（P2）：红线总表原地编辑 + 边界标尺 + 冲突一键对齐 + 4 场景人话向导 + 最近 5 任务试检。
 * 暴露：window.RulesBoundaryWorkbench = { mount(containerEl, opts), dispose() }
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
    processCode: '*',
    targetKind: 'dict',
    fieldCode: '',
    minVal: '',
    maxVal: '',
    unit: '',
    note: '',
    cards: [],
    conflicts: [],
    dryRun: null,
    busy: false,
    error: '',
    notice: '',
  };

  function _wizardPresets() {
    return [
      { key: 'temp', title: _t('防超温超压'), fieldCode: 'TEMP_REACTOR', min: '160', max: '205', unit: '℃', note: _t('超出安全温区立即提醒值班长复核') },
      { key: 'quality', title: _t('守质量红线'), fieldCode: 'PURITY', min: '98.5', max: '100', unit: '%', note: _t('产品纯度不得低于出厂红线') },
      { key: 'energy', title: _t('控能耗上限'), fieldCode: 'ENERGY_PER_TON', min: '', max: '350', unit: 'kWh/t', note: _t('单耗超标触发工艺排查') },
      { key: 'ratio', title: _t('限加料比例'), fieldCode: 'FEED_RATIO', min: '0.8', max: '1.5', unit: 'kg/kg', note: _t('配比失衡易引起副反应或飞温') },
    ];
  }

  async function _loadData() {
    try {
      var pc = _state.processCode || '*';
      var cardRes = await window.api.rule.getParameterBoundaryCards(pc);
      var list = (cardRes && cardRes.ok && cardRes.data && cardRes.data.cards) || (cardRes && Array.isArray(cardRes.cards) ? cardRes.cards : []);
      _state.cards = list.slice(0, 12);
      var cfRes = await window.api.rule.getBoundaryConflicts(pc);
      var cfs = (cfRes && cfRes.ok && cfRes.data && cfRes.data.conflicts) || (cfRes && Array.isArray(cfRes.conflicts) ? cfRes.conflicts : []);
      _state.conflicts = cfs.slice(0, 6);
    } catch {
      _state.cards = [];
      _state.conflicts = [];
    }
    _render();
  }

  function _parseOptNum(val) {
    var s = String(val == null ? '' : val).trim();
    if (!s) return null;
    var n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }

  async function _dryRun() {
    var fc = String(_state.fieldCode || '').trim();
    var lo = _parseOptNum(_state.minVal);
    var hi = _parseOptNum(_state.maxVal);
    if (!fc) { _state.error = _t('请先填写字段编码或点击上方场景模板'); return _render(); }
    if (Number.isNaN(lo) || Number.isNaN(hi)) { _state.error = _t('上下限必须是有效数值'); return _render(); }
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var res = await window.api.rule.dryRunBoundaryOnRecentTasks({
        fieldCode: fc,
        processCode: _state.processCode === '*' ? null : _state.processCode,
        min: lo,
        max: hi,
      });
      if (!res || !res.ok || !res.data) {
        _state.error = (res && res.errorMsg) || _t('试检失败');
      } else {
        _state.dryRun = res.data;
        _state.notice = _t('已完成最近 5 任务试检');
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('试检失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  async function _applyInline() {
    var fc = String(_state.fieldCode || '').trim();
    var lo = _parseOptNum(_state.minVal);
    var hi = _parseOptNum(_state.maxVal);
    if (!fc) { _state.error = _t('请先填写字段编码'); return _render(); }
    if (Number.isNaN(lo) || Number.isNaN(hi)) { _state.error = _t('上下限必须是有效数值'); return _render(); }
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var capToken = typeof requestCapabilityToken === 'function'
        ? await requestCapabilityToken('rule.expression.edit', _t('修改安全边界会影响规则引擎拦截，请二次验证'))
        : undefined;
      if (typeof requestCapabilityToken === 'function' && !capToken) {
        return;
      }
      var res = await window.api.rule.applyInlineBoundaryUpdate({
        targetKind: _state.targetKind,
        fieldCode: fc,
        processCode: _state.processCode === '*' ? null : _state.processCode,
        min: lo,
        max: hi,
        unit: String(_state.unit || '').trim() || null,
        note: String(_state.note || '').trim() || null,
      }, capToken);
      if (!res || !res.ok || !res.data) {
        _state.error = (res && res.errorMsg) || _t('原地保存失败');
      } else {
        _state.notice = res.data.summary || _t('已原地保存并失效旧快照');
        await _loadData();
        return;
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('原地保存失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  async function _autoAlignConflict(fieldCode) {
    var fc = String(fieldCode || '').trim();
    if (!fc) return;
    var card = _state.cards.find(function (c) { return c && c.field_code === fc; });
    var eff = (card && (card.effective_bounds || card.effective || card.bounds)) || null;
    var min = eff && typeof eff.min === 'number' && Number.isFinite(eff.min) ? eff.min
      : (card && typeof card.safe_range_min === 'number' && Number.isFinite(card.safe_range_min) ? card.safe_range_min : null);
    var max = eff && typeof eff.max === 'number' && Number.isFinite(eff.max) ? eff.max
      : (card && typeof card.safe_range_max === 'number' && Number.isFinite(card.safe_range_max) ? card.safe_range_max : null);
    if (min == null && max == null) {
      _state.fieldCode = fc;
      _state.notice = _t('已载入冲突字段，请手动输入目标边界后保存对齐');
      return _render();
    }
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var capToken = typeof requestCapabilityToken === 'function'
        ? await requestCapabilityToken('rule.expression.edit', _t('修改安全边界会影响规则引擎拦截，请二次验证'))
        : undefined;
      if (typeof requestCapabilityToken === 'function' && !capToken) {
        return;
      }
      var res = await window.api.rule.applyInlineBoundaryUpdate({
        targetKind: 'dict',
        fieldCode: fc,
        processCode: _state.processCode === '*' ? null : _state.processCode,
        min: min,
        max: max,
        unit: (card && card.unit) || null,
        note: _t('一键对齐参数边界冲突'),
      }, capToken);
      if (!res || !res.ok || !res.data) {
        _state.error = (res && (res.errorMsg || res.error)) || _t('一键对齐失败');
      } else {
        _state.fieldCode = fc;
        _state.minVal = min == null ? '' : String(min);
        _state.maxVal = max == null ? '' : String(max);
        _state.notice = res.data.summary || _t('已一键对齐并保存参数边界');
        await _loadData();
        return;
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('一键对齐失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  function _renderRuler() {
    var lo = _parseOptNum(_state.minVal);
    var hi = _parseOptNum(_state.maxVal);
    var valid = !Number.isNaN(lo) && !Number.isNaN(hi) && (lo == null || hi == null || lo <= hi);
    return (
      '<div style="margin-top:8px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-card)">' +
        '<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-secondary);margin-bottom:4px">' +
          '<span>' + _esc(_t('红线标尺预览')) + '</span>' +
          '<span>' + _esc(valid ? ('[' + (lo == null ? '−∞' : lo) + ', ' + (hi == null ? '+∞' : hi) + '] ' + (_state.unit || '')) : _t('区间无效（下限大于上限）')) + '</span>' +
        '</div>' +
        '<div style="height:8px;border-radius:999px;background:rgba(220,38,38,0.22);position:relative;overflow:hidden">' +
          '<div style="position:absolute;top:0;bottom:0;left:22%;right:22%;border-radius:999px;background:' + (valid ? 'var(--success,#16a34a)' : 'var(--danger,#dc2626)') + '"></div>' +
        '</div>' +
      '</div>'
    );
  }

  function _renderDryRun() {
    var dr = _state.dryRun;
    if (!dr) return '';
    return (
      '<div style="margin-top:10px;padding:10px;border:1px solid var(--accent);border-radius:8px;background:rgba(37,99,235,0.05);font-size:12px">' +
        '<div style="font-weight:600;margin-bottom:6px">' +
          _esc(_t('试检摘要')) + '：' + _esc(_t('检查')) + ' ' + dr.checkedCount + ' · ' +
          _esc(_t('通过')) + ' ' + dr.passCount + ' · ' +
          _esc(_t('越限')) + ' ' + dr.violationCount + ' · ' +
          _esc(_t('无数据')) + ' ' + dr.noDataCount +
        '</div>' +
        (dr.tasks || []).map(function (tk) {
          var color = tk.status === 'violation' ? 'var(--danger,#dc2626)' : (tk.status === 'pass' ? 'var(--success,#16a34a)' : 'var(--text-secondary)');
          return '<div style="display:flex;justify-content:space-between;padding:2px 0">' +
            '<span>' + _esc(tk.taskCode) + ' · ' + _esc(tk.taskName) + '</span>' +
            '<span style="color:' + color + '">' + _esc(tk.reason) + '</span>' +
          '</div>';
        }).join('') +
      '</div>'
    );
  }

  function _render() {
    var el = _state.container;
    if (!el) return;
    var presets = _wizardPresets();
    var msgHtml = _state.error
      ? '<div style="margin-bottom:8px;padding:7px 10px;border:1px solid var(--danger,#dc2626);border-radius:8px;color:var(--danger,#dc2626);font-size:12px">' + _esc(_state.error) + '</div>'
      : (_state.notice ? '<div style="margin-bottom:8px;padding:7px 10px;border:1px solid var(--accent);border-radius:8px;color:var(--accent);font-size:12px">' + _esc(_state.notice) + '</div>' : '');

    el.innerHTML =
      '<div class="gw-card" style="padding:14px;border:1px solid var(--border);border-radius:10px;margin:8px 14px 12px">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px">' +
          '<div>' +
            '<strong style="font-size:14px">' + _esc(_t('原地红线台与 4 场景人话向导')) + '</strong>' +
            '<span style="font-size:12px;color:var(--text-secondary);margin-left:8px">' + _esc(_t('同事务回写字典/极值/规则，并试检最近 5 个任务')) + '</span>' +
          '</div>' +
          (_state.opts && _state.opts.onClose ? '<button type="button" class="gw-btn-outline" data-rbw-action="close">' + _esc(_t('收起')) + '</button>' : '') +
        '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:10px">' +
          presets.map(function (p) {
            return '<button type="button" class="gw-btn-outline" data-rbw-preset="' + p.key + '" style="text-align:left;padding:8px 10px;border-radius:8px">' +
              '<div style="font-size:12px;font-weight:600">' + _esc(p.title) + '</div>' +
              '<div style="font-size:11px;color:var(--text-secondary)">' + _esc(p.fieldCode) + '</div>' +
            '</button>';
          }).join('') +
        '</div>' +
        msgHtml +
        '<div style="display:grid;grid-template-columns:130px 1fr 90px 90px 70px;gap:8px;align-items:center">' +
          '<select data-rbw-kind="1" style="padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary);font-size:12px">' +
            '<option value="dict"' + (_state.targetKind === 'dict' ? ' selected' : '') + '>' + _esc(_t('字段字典')) + '</option>' +
            '<option value="industrial_limit"' + (_state.targetKind === 'industrial_limit' ? ' selected' : '') + '>' + _esc(_t('工业极值')) + '</option>' +
            '<option value="constraint_rule"' + (_state.targetKind === 'constraint_rule' ? ' selected' : '') + '>' + _esc(_t('约束规则')) + '</option>' +
          '</select>' +
          '<input type="text" data-rbw-fc="1" value="' + _esc(_state.fieldCode) + '" placeholder="' + _esc(_t('字段编码，如 TEMP_REACTOR')) + '" style="padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
          '<input type="number" step="any" data-rbw-min="1" value="' + _esc(_state.minVal) + '" placeholder="' + _esc(_t('下限')) + '" style="padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
          '<input type="number" step="any" data-rbw-max="1" value="' + _esc(_state.maxVal) + '" placeholder="' + _esc(_t('上限')) + '" style="padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
          '<input type="text" data-rbw-unit="1" value="' + _esc(_state.unit) + '" placeholder="' + _esc(_t('单位')) + '" style="padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
        '</div>' +
        '<div style="display:flex;gap:8px;margin-top:8px;align-items:center">' +
          '<input type="text" data-rbw-note="1" value="' + _esc(_state.note) + '" placeholder="' + _esc(_t('人话说明（可选）')) + '" style="flex:1;padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
          '<button type="button" class="gw-btn-outline" data-rbw-action="dry-run"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('试检最近 5 任务')) + '</button>' +
          '<button type="button" class="gw-btn primary" data-rbw-action="apply"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('保存并生效')) + '</button>' +
        '</div>' +
        _renderRuler() +
        _renderDryRun() +
        (_state.conflicts.length
          ? '<div style="margin-top:10px;font-size:12px;color:var(--warning,#d97706)">' +
              '<strong>' + _esc(_t('待对齐冲突')) + ' (' + _state.conflicts.length + ')</strong>：' +
              _state.conflicts.map(function (c) {
                var fc = c.field_code || '';
                return '<span style="display:inline-flex;align-items:center;gap:4px;margin-left:8px">' +
                  '<button type="button" class="gw-btn-outline" style="font-size:11px;padding:1px 6px" data-rbw-align="' + _esc(fc) + '">' + _esc(fc || _t('冲突项')) + '</button>' +
                  '<button type="button" class="gw-btn primary" style="font-size:11px;padding:1px 6px" data-rbw-auto-align="' + _esc(fc) + '"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('一键对齐')) + '</button>' +
                '</span>';
              }).join('') +
            '</div>'
          : '') +
      '</div>';

    el.querySelectorAll('[data-rbw-preset]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var key = btn.getAttribute('data-rbw-preset');
        var found = presets.find(function (p) { return p.key === key; });
        if (!found) return;
        _state.fieldCode = found.fieldCode;
        _state.minVal = found.min;
        _state.maxVal = found.max;
        _state.unit = found.unit;
        _state.note = found.note;
        _state.dryRun = null;
        _render();
      });
    });
    el.querySelectorAll('[data-rbw-align]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        _state.fieldCode = btn.getAttribute('data-rbw-align') || '';
        _state.notice = _t('已载入冲突字段，可直接修改后保存对齐');
        _render();
      });
    });
    el.querySelectorAll('[data-rbw-auto-align]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        _autoAlignConflict(btn.getAttribute('data-rbw-auto-align') || '');
      });
    });
    var kEl = el.querySelector('[data-rbw-kind]'); if (kEl) kEl.addEventListener('change', function () { _state.targetKind = kEl.value; });
    var fcEl = el.querySelector('[data-rbw-fc]'); if (fcEl) fcEl.addEventListener('input', function () { _state.fieldCode = fcEl.value; });
    var minEl = el.querySelector('[data-rbw-min]'); if (minEl) minEl.addEventListener('input', function () { _state.minVal = minEl.value; });
    var maxEl = el.querySelector('[data-rbw-max]'); if (maxEl) maxEl.addEventListener('input', function () { _state.maxVal = maxEl.value; });
    var uEl = el.querySelector('[data-rbw-unit]'); if (uEl) uEl.addEventListener('input', function () { _state.unit = uEl.value; });
    var nEl = el.querySelector('[data-rbw-note]'); if (nEl) nEl.addEventListener('input', function () { _state.note = nEl.value; });

    el.querySelectorAll('[data-rbw-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-rbw-action');
        if (act === 'close' && _state.opts && typeof _state.opts.onClose === 'function') _state.opts.onClose();
        else if (act === 'dry-run') _dryRun();
        else if (act === 'apply') _applyInline();
      });
    });
  }

  window.RulesBoundaryWorkbench = {
    mount: async function (containerEl, opts) {
      _state.container = containerEl || null;
      _state.opts = opts || {};
      if (opts && opts.processCode) _state.processCode = opts.processCode;
      await _loadData();
    },
    dispose: function () {
      _state.container = null;
      _state.opts = {};
    },
  };
})();
