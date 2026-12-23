/**
 * Batch 2（P1）：数据洞察 4 场景工作台（探索轨 EXPLORATORY_ONLY）。
 * 1. SHAP 影响排行  2. What-if 滑块反推  3. 相似批次检索  4. 生产上岗阶梯与就地补 r
 * 暴露：window.renderInsightsPage()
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
    processCode: 'default',
    overview: null,
    inputs: {},
    targetValue: '',
    whatIfResult: null,
    similarResult: null,
    rField: '',
    rValue: '',
    rUnit: '',
    rNote: '',
    busy: false,
    error: '',
    notice: '',
  };

  function _statusColor(status) {
    if (status === 'done') return 'var(--success, #16a34a)';
    if (status === 'blocked') return 'var(--danger, #dc2626)';
    return 'var(--warning, #d97706)';
  }

  function _statusLabel(status) {
    if (status === 'done') return _t('已就绪');
    if (status === 'blocked') return _t('待审批');
    return _t('待补齐');
  }

  function _getContainer() {
    var page = document.getElementById('page-insights');
    return page ? page.querySelector('.content') : null;
  }

  async function _loadOverview() {
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var res = await window.api.ml.exploratoryOverview(_state.processCode || undefined);
      if (!res || !res.ok || !res.data) {
        _state.error = (res && res.errorMsg) || _t('加载探索洞察失败');
        _state.overview = null;
      } else {
        _state.overview = res.data;
        var nextInputs = {};
        (res.data.shapRanking || []).forEach(function (item) {
          nextInputs[item.feature] = (_state.inputs[item.feature] != null) ? _state.inputs[item.feature] : item.mean;
        });
        _state.inputs = nextInputs;
        if (!_state.rField && res.data.targetName) _state.rField = res.data.targetName;
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('加载探索洞察失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  async function _runWhatIf() {
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var payload = {
        processCode: _state.processCode || 'default',
        inputs: _state.inputs,
      };
      var tv = Number(String(_state.targetValue || '').trim());
      if (String(_state.targetValue || '').trim() !== '' && Number.isFinite(tv)) {
        payload.targetValue = tv;
      }
      var res = await window.api.ml.exploratoryWhatIf(payload);
      if (!res || !res.ok || !res.data) {
        _state.error = (res && res.errorMsg) || _t('模拟推演失败');
      } else {
        _state.whatIfResult = res.data;
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('模拟推演失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  async function _runSimilar() {
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var res = await window.api.ml.exploratorySimilar({
        processCode: _state.processCode || 'default',
        inputs: _state.inputs,
        topK: 5,
      });
      if (!res || !res.ok || !res.data) {
        _state.error = (res && res.errorMsg) || _t('相似批次检索失败');
      } else {
        _state.similarResult = res.data;
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('相似批次检索失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  async function _saveR() {
    var fieldCode = String(_state.rField || '').trim();
    var numR = Number(String(_state.rValue || '').trim());
    if (!fieldCode || !Number.isFinite(numR) || numR <= 0) {
      _state.error = _t('请填写有效的指标名称和大于 0 的重复性限 r');
      return _render();
    }
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var res = await window.api.ml.saveRepeatabilityR({
        processCode: _state.processCode || 'default',
        fieldCode: fieldCode,
        rValue: numR,
        unit: String(_state.rUnit || '').trim() || null,
        note: String(_state.rNote || '').trim() || null,
      });
      if (!res || !res.ok) {
        _state.error = (res && res.errorMsg) || _t('保存重复性限 r 失败');
      } else {
        _state.rValue = '';
        _state.rNote = '';
        _state.notice = _t('重复性限 r 已保存，上岗阶梯已刷新');
        await _loadOverview();
        return;
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('保存重复性限 r 失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  function _renderShapCard(ov) {
    var ranking = (ov && ov.shapRanking) || [];
    if (!ranking.length) {
      return '<div style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('暂无足够自由汇总样本（至少 3 条带输入与结果的数据）')) + '</div>';
    }
    return ranking.map(function (it) {
      var pct = Math.max(4, Math.min(100, Math.round((it.importance || 0) * 100)));
      var barColor = it.direction === 'positive' ? 'var(--accent, #2563eb)' : 'var(--warning, #d97706)';
      var dirText = it.direction === 'positive' ? _t('正相关') : _t('负相关');
      return (
        '<div style="margin-bottom:8px">' +
          '<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px">' +
            '<span><strong>' + _esc(it.feature) + '</strong> <span style="color:var(--text-secondary);font-size:11px">(' + _esc(dirText) + ')</span></span>' +
            '<span>' + pct + '%</span>' +
          '</div>' +
          '<div style="height:6px;border-radius:999px;background:var(--border);overflow:hidden">' +
            '<div style="height:100%;width:' + pct + '%;background:' + barColor + '"></div>' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }

  function _renderWhatIfCard(ov) {
    var ranking = (ov && ov.shapRanking) || [];
    if (!ranking.length) {
      return '<div style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('导入汇总样本后可使用滑块推演与目标反推')) + '</div>';
    }
    var sliders = ranking.slice(0, 6).map(function (it) {
      var min = Number(it.min);
      var max = Number(it.max);
      if (min === max) { min = min - 1; max = max + 1; }
      var step = Number(((max - min) / 40).toFixed(4)) || 0.1;
      var cur = _state.inputs[it.feature] != null ? _state.inputs[it.feature] : it.mean;
      return (
        '<div style="margin-bottom:8px">' +
          '<div style="display:flex;justify-content:space-between;font-size:12px">' +
            '<span>' + _esc(it.feature) + '</span>' +
            '<strong>' + _esc(cur) + '</strong>' +
          '</div>' +
          '<input type="range" data-ins-slider="' + _esc(it.feature) + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + cur + '" style="width:100%" />' +
        '</div>'
      );
    }).join('');

    var outHtml = '';
    if (_state.whatIfResult && _state.whatIfResult.predicted != null) {
      var rh = _state.whatIfResult.reverseHint;
      outHtml = '<div style="margin-top:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--accent);background:rgba(37,99,235,0.06);font-size:12px">' +
        '<div>' + _esc(_t('探索预估值')) + '：<strong>' + _esc(_state.whatIfResult.predicted) + '</strong>' + (ov.targetName ? (' (' + _esc(ov.targetName) + ')') : '') + '</div>' +
        (rh
          ? '<div style="margin-top:4px;color:var(--text-secondary)">' + _esc(_t('反推建议')) + '：' + _esc(rh.feature) + ' ' + _esc(rh.current) + ' → <strong>' + _esc(rh.suggested) + '</strong>' + (rh.clampedToHistory ? (' (' + _esc(_t('已限幅到历史范围')) + ')') : '') + '</div>'
          : '') +
      '</div>';
    } else if (_state.whatIfResult && _state.whatIfResult.message) {
      outHtml = '<div style="margin-top:8px;font-size:12px;color:var(--text-secondary)">' + _esc(_state.whatIfResult.message) + '</div>';
    }

    return (
      sliders +
      '<div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap">' +
        '<input type="number" step="any" data-ins-target="1" value="' + _esc(_state.targetValue) + '" placeholder="' + _esc(_t('期望目标值（可选）')) + '" style="width:150px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
        '<button type="button" class="gw-btn primary" data-ins-action="whatif"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('运行推演')) + '</button>' +
      '</div>' +
      outHtml
    );
  }

  function _renderSimilarCard() {
    var matches = (_state.similarResult && _state.similarResult.matches) || [];
    var body = matches.length
      ? matches.map(function (m) {
          return '<div style="padding:6px 8px;border:1px solid var(--border);border-radius:6px;margin-bottom:6px;font-size:12px;display:flex;justify-content:space-between;gap:8px">' +
            '<span>#' + m.rank + ' · ' + _esc(_t('样本')) + ' ' + m.sampleIndex + ' · ' + _esc(_t('相似度')) + ' ' + Math.round(m.similarity * 100) + '%</span>' +
            '<strong>' + _esc(_t('结果')) + ' ' + _esc(m.outcome) + '</strong>' +
          '</div>';
        }).join('')
      : '<div style="font-size:12px;color:var(--text-secondary)">' + _esc((_state.similarResult && _state.similarResult.message) || _t('点击“检索相似批次”按当前工况匹配历史记录')) + '</div>';

    return (
      '<div style="margin-bottom:8px">' +
        '<button type="button" class="gw-btn-outline" data-ins-action="similar"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('检索相似批次')) + '</button>' +
      '</div>' +
      body
    );
  }

  function _renderLadderCard(ov) {
    var ladder = (ov && ov.promotionLadder) || [];
    var stepsHtml = ladder.map(function (s) {
      return '<div style="padding:7px 9px;border:1px solid var(--border);border-radius:8px;margin-bottom:6px;font-size:12px">' +
        '<div style="display:flex;justify-content:space-between;gap:8px">' +
          '<strong>' + s.step + '. ' + _esc(s.title) + '</strong>' +
          '<span style="color:' + _statusColor(s.status) + ';font-weight:600">' + _esc(_statusLabel(s.status)) + (s.metric ? (' · ' + _esc(s.metric)) : '') + '</span>' +
        '</div>' +
        '<div style="font-size:11px;color:var(--text-secondary);margin-top:2px">' + _esc(s.detail) + '</div>' +
      '</div>';
    }).join('');

    return (
      stepsHtml +
      '<div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border)">' +
        '<div style="font-size:12px;font-weight:600;margin-bottom:6px">' + _esc(_t('就地补填重复性限 r')) + '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 90px 70px;gap:6px;margin-bottom:6px">' +
          '<input type="text" data-ins-rfield="1" value="' + _esc(_state.rField) + '" placeholder="' + _esc(_t('指标名')) + '" style="padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
          '<input type="number" step="any" data-ins-rval="1" value="' + _esc(_state.rValue) + '" placeholder="r" style="padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
          '<input type="text" data-ins-runit="1" value="' + _esc(_state.rUnit) + '" placeholder="' + _esc(_t('单位')) + '" style="padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
        '</div>' +
        '<div style="display:flex;gap:6px">' +
          '<input type="text" data-ins-rnote="1" value="' + _esc(_state.rNote) + '" placeholder="' + _esc(_t('备注来源（可选）')) + '" style="flex:1;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
          '<button type="button" class="gw-btn primary" data-ins-action="save-r"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('保存 r')) + '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function _render() {
    var el = _getContainer();
    if (!el) return;
    var ov = _state.overview;
    var statusBar = '';
    if (_state.error) {
      statusBar = '<div style="margin-bottom:10px;padding:8px 10px;border-radius:8px;border:1px solid var(--danger,#dc2626);color:var(--danger,#dc2626);font-size:12px">' + _esc(_state.error) + '</div>';
    } else if (_state.notice) {
      statusBar = '<div style="margin-bottom:10px;padding:8px 10px;border-radius:8px;border:1px solid var(--accent);color:var(--accent);font-size:12px">' + _esc(_state.notice) + '</div>';
    }

    el.innerHTML =
      '<div style="padding:14px">' +
        '<div class="gw-card" style="padding:12px 14px;border:1px solid var(--border);border-radius:10px;margin-bottom:12px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
            '<span style="font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--warning,#d97706);color:var(--warning,#d97706);font-weight:600">' + _esc(_t('探索轨 · EXPLORATORY_ONLY · 物理隔离')) + '</span>' +
            '<span style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('仅作工程探索参考，未经正式审批不可进入生产控制')) + '</span>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px">' +
            '<input type="text" data-ins-pc="1" value="' + _esc(_state.processCode) + '" placeholder="' + _esc(_t('工艺编码')) + '" style="width:130px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
            '<button type="button" class="gw-btn-outline" data-ins-action="refresh"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('刷新洞察')) + '</button>' +
          '</div>' +
        '</div>' +
        statusBar +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px">' +
          '<div class="gw-card" style="padding:14px;border:1px solid var(--border);border-radius:10px">' +
            '<div style="font-size:13px;font-weight:600;margin-bottom:10px">' + _esc(_t('1. 关键因素影响排行（SHAP）')) + '</div>' +
            _renderShapCard(ov) +
          '</div>' +
          '<div class="gw-card" style="padding:14px;border:1px solid var(--border);border-radius:10px">' +
            '<div style="font-size:13px;font-weight:600;margin-bottom:10px">' + _esc(_t('2. What-if 滑块反推')) + '</div>' +
            _renderWhatIfCard(ov) +
          '</div>' +
          '<div class="gw-card" style="padding:14px;border:1px solid var(--border);border-radius:10px">' +
            '<div style="font-size:13px;font-weight:600;margin-bottom:10px">' + _esc(_t('3. 相似历史批次')) + '</div>' +
            _renderSimilarCard() +
          '</div>' +
          '<div class="gw-card" style="padding:14px;border:1px solid var(--border);border-radius:10px">' +
            '<div style="font-size:13px;font-weight:600;margin-bottom:10px">' + _esc(_t('4. 生产上岗阶梯与就地补 r')) + '</div>' +
            _renderLadderCard(ov) +
          '</div>' +
        '</div>' +
      '</div>';

    _bindEvents(el);
  }

  function _bindEvents(el) {
    var pcInput = el.querySelector('[data-ins-pc]');
    if (pcInput) pcInput.addEventListener('input', function () { _state.processCode = pcInput.value; });
    var tvInput = el.querySelector('[data-ins-target]');
    if (tvInput) tvInput.addEventListener('input', function () { _state.targetValue = tvInput.value; });
    var rf = el.querySelector('[data-ins-rfield]');
    if (rf) rf.addEventListener('input', function () { _state.rField = rf.value; });
    var rv = el.querySelector('[data-ins-rval]');
    if (rv) rv.addEventListener('input', function () { _state.rValue = rv.value; });
    var ru = el.querySelector('[data-ins-runit]');
    if (ru) ru.addEventListener('input', function () { _state.rUnit = ru.value; });
    var rn = el.querySelector('[data-ins-rnote]');
    if (rn) rn.addEventListener('input', function () { _state.rNote = rn.value; });

    el.querySelectorAll('[data-ins-slider]').forEach(function (sl) {
      sl.addEventListener('input', function () {
        var f = sl.getAttribute('data-ins-slider');
        _state.inputs[f] = Number(sl.value);
        _render();
      });
    });

    el.querySelectorAll('[data-ins-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-ins-action');
        if (act === 'refresh') _loadOverview();
        else if (act === 'whatif') _runWhatIf();
        else if (act === 'similar') _runSimilar();
        else if (act === 'save-r') _saveR();
      });
    });
  }

  window.renderInsightsPage = function () {
    _loadOverview();
  };
})();
