/**
 * Batch 2（P1）+ v1.1 B1-3：数据洞察 4 场景工作台（探索轨 EXPLORATORY_ONLY）。
 * 1. 线性权重排行（解耦视觉最小条宽与真实百分比标签）
 * 2. What-if 滑块反推（样本内线性外推参考）
 * 3. 相似批次检索
 * 4. 生产上岗阶梯与就地补 r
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
    targetName: '',
    includeNullProcess: false,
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

  /** 解耦视觉最小条宽（4%）与真实文字百分比标签（0.01 -> labelPct=1, barPct=4）。 */
  function _computeWeightDisplay(importance) {
    var num = Number(importance);
    var safe = Number.isFinite(num) ? num : 0;
    var labelPct = Math.max(0, Math.min(100, Math.round(safe * 100)));
    var barPct = labelPct > 0 ? Math.max(4, labelPct) : 0;
    return { labelPct: labelPct, barPct: barPct };
  }

  function _isVerifiedShapDecomp(decomp) {
    if (!decomp || decomp.verified !== true) return false;
    var baseVal = Number(decomp.baseValue);
    var pred = Number(decomp.predicted);
    var list = Array.isArray(decomp.contributions) ? decomp.contributions : [];
    if (!Number.isFinite(baseVal) || !Number.isFinite(pred) || !list.length) return false;
    var sum = 0;
    for (var i = 0; i < list.length; i++) {
      var sv = Number(list[i] && list[i].shapValue);
      if (!Number.isFinite(sv)) return false;
      sum += sv;
    }
    var err = Math.abs((baseVal + sum) - pred);
    var tol = Math.max(1e-3, 1e-3 * Math.max(1, Math.abs(pred)));
    return Number.isFinite(err) && err <= tol;
  }

  function _methodBadgeText(ov) {
    if (!ov) return _t('单变量相关性排名（离线近似）');
    if (ov.method === 'tree_shap_verified' && _isVerifiedShapDecomp(ov.shapDecomposition)) {
      return _t('非线性树模型 · 真实逐样本 SHAP（侧车）');
    }
    if (ov.source === 'python_sidecar' || ov.method === 'ridge_standardized_coef') {
      return _t('线性模型权重（侧车）');
    }
    return _t('单变量相关性排名（离线近似）');
  }

  function _methodNoteText(ov) {
    if (ov && ov.method === 'tree_shap_verified' && _isVerifiedShapDecomp(ov.shapDecomposition)) {
      return _t('非线性树模型经跨批/时间顺序留出验证胜出线性基线 · 逐样本 SHAP 贡献分解已通过恒等校验 · 仅供特征归因参考，不代表物理机制或控制效果');
    }
    if (ov && (ov.source === 'python_sidecar' || ov.method === 'ridge_standardized_coef')) {
      return _t('标准化岭回归权重占比 · 样本内拟合（非外部验证） · 仅反映历史线性关联，不代表物理机制或控制效果');
    }
    return _t('离线单变量相关系数占比 · 样本内拟合（非外部验证） · 仅反映历史线性关联，不代表物理机制或控制效果');
  }

  function _fallbackReasonText(reason) {
    if (reason === 'insufficient_samples') return _t('有效样本不足门槛，已诚实回退线性基线');
    if (reason === 'insufficient_holdout_samples') return _t('留出验证样本不足，已诚实回退线性基线');
    if (reason === 'no_significant_gain_over_linear') return _t('非线性树模型在跨批/时间留出验证上未显著优于线性基线，已诚实回退线性路径');
    if (reason === 'nonlinear_runtime_unavailable') return _t('非线性评估组件未就绪，已诚实回退线性基线');
    if (reason === 'shap_identity_check_failed' || reason === 'shap_computation_failed' || reason === 'shap_shape_mismatch') {
      return _t('逐样本贡献恒等校验未通过，已诚实回退线性基线');
    }
    return _t('已保持线性基线路径');
  }

  function _renderShapDecompositionBlock(decomp, titleText) {
    if (!_isVerifiedShapDecomp(decomp)) return '';
    var list = decomp.contributions || [];
    var maxAbs = list.reduce(function (m, it) { return Math.max(m, Math.abs(Number(it.shapValue) || 0)); }, 0) || 1;
    var rowsHtml = list.slice(0, 6).map(function (it) {
      var sv = Number(it.shapValue) || 0;
      var pct = Math.max(4, Math.min(100, Math.round((Math.abs(sv) / maxAbs) * 100)));
      var sign = sv >= 0 ? '+' : '';
      var color = sv >= 0 ? 'var(--accent, #2563eb)' : 'var(--warning, #d97706)';
      return (
        '<div style="margin-bottom:5px" data-ins-shap-item="' + _esc(it.feature) + '">' +
          '<div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:2px">' +
            '<span>' + _esc(it.feature) + ' <span style="color:var(--text-secondary)">(' + _esc(it.value) + ')</span></span>' +
            '<strong style="color:' + color + '">' + _esc(sign + sv.toFixed(4)) + '</strong>' +
          '</div>' +
          '<div style="height:5px;border-radius:999px;background:var(--border);overflow:hidden">' +
            '<div style="height:100%;width:' + pct + '%;background:' + color + '"></div>' +
          '</div>' +
        '</div>'
      );
    }).join('');
    return (
      '<div data-ins-shap-decomp="1" style="margin-top:10px;padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:rgba(37,99,235,0.04)">' +
        '<div style="font-size:11px;font-weight:600;margin-bottom:6px">' + _esc(titleText) + '</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:10px;font-size:11px;color:var(--text-secondary);margin-bottom:6px">' +
          '<span>' + _esc(_t('基线值')) + '：<strong>' + _esc(Number(decomp.baseValue).toFixed(4)) + '</strong></span>' +
          '<span>' + _esc(_t('预测值')) + '：<strong>' + _esc(Number(decomp.predicted).toFixed(4)) + '</strong></span>' +
          '<span>' + _esc(_t('恒等校验闭合')) + ' (|Δ|=' + _esc(Number(decomp.identityError || 0).toFixed(6)) + ')</span>' +
        '</div>' +
        rowsHtml +
      '</div>'
    );
  }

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

  function _buildQueryPayload() {
    var payload = {
      processCode: _state.processCode || 'default',
      includeNullProcess: _state.includeNullProcess === true,
    };
    if (_state.targetName) payload.targetName = _state.targetName;
    return payload;
  }

  async function _loadOverview() {
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var res = await window.api.ml.exploratoryOverview(_buildQueryPayload());
      if (!res || !res.ok || !res.data) {
        _state.error = (res && res.errorMsg) || _t('加载探索洞察失败');
        _state.overview = null;
      } else {
        _state.overview = res.data;
        if (res.data.processCode) _state.processCode = res.data.processCode;
        var targets = res.data.availableTargets || [];
        if (res.data.targetName && (!targets.length || targets.indexOf(res.data.targetName) !== -1)) {
          _state.targetName = res.data.targetName;
        } else if (targets.length && targets.indexOf(_state.targetName) === -1) {
          _state.targetName = targets[0];
        }
        var nextInputs = {};
        (res.data.shapRanking || []).forEach(function (item) {
          nextInputs[item.feature] = (_state.inputs[item.feature] != null) ? _state.inputs[item.feature] : item.mean;
        });
        _state.inputs = nextInputs;
        var rCandidates = _getRFieldCandidates(res.data);
        if (!_state.rField || (rCandidates.length && rCandidates.indexOf(_state.rField) === -1)) {
          _state.rField = res.data.targetName || (rCandidates[0] || '');
        }
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('加载探索洞察失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  function _getRFieldCandidates(ov) {
    var list = [];
    var seen = {};
    function push(name) {
      var s = String(name || '').trim();
      if (s && !seen[s]) { seen[s] = true; list.push(s); }
    }
    if (ov) {
      push(ov.targetName);
      (ov.availableTargets || []).forEach(push);
      (ov.featureNames || []).forEach(push);
      (ov.repeatabilityRecords || []).forEach(function (r) { push(r.fieldCode); });
    }
    return list;
  }

  async function _runWhatIf() {
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var payload = {
        processCode: _state.processCode || 'default',
        inputs: _state.inputs,
        includeNullProcess: _state.includeNullProcess === true,
      };
      if (_state.targetName) payload.targetName = _state.targetName;
      var tvStr = String(_state.targetValue || '').trim();
      var tv = parseFloat(tvStr);
      if (tvStr !== '' && Number.isFinite(tv)) {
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
      var payload = {
        processCode: _state.processCode || 'default',
        inputs: _state.inputs,
        topK: 5,
        includeNullProcess: _state.includeNullProcess === true,
      };
      if (_state.targetName) payload.targetName = _state.targetName;
      var res = await window.api.ml.exploratorySimilar(payload);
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
    var numR = parseFloat(String(_state.rValue || '').trim());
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

  function _renderSampleSummaryBar(ov) {
    if (!ov) return '';
    var sampleCount = Number(ov.sampleCount || 0);
    var droppedCount = Number(ov.droppedCount || 0);
    var totalRows = Number(ov.totalRowCount || sampleCount + droppedCount);
    var dropReasons = ov.dropReasons || { missingTarget: 0, missingFeature: 0 };
    var nullCount = Number(ov.nullProcessRowCount || 0);
    var r2Text = (typeof ov.r2 === 'number' && Number.isFinite(ov.r2)) ? ov.r2.toFixed(4) : '—';

    var dropDetail = '';
    if (droppedCount > 0) {
      var parts = [];
      if (dropReasons.missingTarget > 0) parts.push(_t('缺目标列') + ' ' + dropReasons.missingTarget);
      if (dropReasons.missingFeature > 0) parts.push(_t('缺特征值') + ' ' + dropReasons.missingFeature);
      if (parts.length) dropDetail = ' (' + parts.join(' / ') + ')';
    }

    var nullBanner = '';
    if (_state.includeNullProcess || ov.includedNullProcess === true) {
      nullBanner = '<div style="margin-top:6px;font-size:11px;color:var(--warning,#d97706)">' +
        _esc(_t('风险提示：当前已显式合并未标注工艺样本')) + ' (' + nullCount + ')，' +
        _esc(_t('可能混入其他装置数据，仅供探索核查')) +
      '</div>';
    } else if (nullCount > 0) {
      nullBanner = '<div style="margin-top:6px;font-size:11px;color:var(--text-secondary)">' +
        _esc(_t('已默认隔离未标注工艺样本')) + '：' + nullCount + ' ' + _esc(_t('条（如需合并请勾选上方选项）')) +
      '</div>';
    }

    var isHoldout = ov.evaluationScope === 'temporal_or_batch_holdout' && ov.method === 'tree_shap_verified' && _isVerifiedShapDecomp(ov.shapDecomposition);
    var r2Label = isHoldout ? _t('留出验证 R²') : _t('样本内拟合 R²');
    var scopeLabel = isHoldout ? _t('跨批/时间顺序留出验证') : _t('样本内拟合（非外部验证）');

    var evalBanner = '';
    if (ov.modelEvaluation) {
      var me = ov.modelEvaluation;
      if (isHoldout) {
        var splitText = me.splitStrategy === 'cross_batch_holdout' ? _t('跨批留出') : _t('时间顺序留出');
        evalBanner = '<div data-ins-model-eval="1" style="margin-top:6px;font-size:11px;color:var(--accent,#2563eb)">' +
          _esc(_t('模型评估')) + '：' + _esc(splitText) + ' (' + _esc(_t('训练')) + ' ' + Number(me.trainCount || 0) + ' / ' + _esc(_t('验证')) + ' ' + Number(me.valCount || 0) + ') · ' +
          _esc(_t('线性基线 RMSE')) + ' ' + _esc(me.linearValRmse != null ? me.linearValRmse : '—') + ' → ' +
          _esc(_t('树模型 RMSE')) + ' ' + _esc(me.treeValRmse != null ? me.treeValRmse : '—') +
        '</div>';
      } else if (me.fallbackReason) {
        evalBanner = '<div data-ins-model-eval="1" style="margin-top:6px;font-size:11px;color:var(--text-secondary)">' +
          _esc(_t('非线性评估回退说明')) + '：' + _esc(_fallbackReasonText(me.fallbackReason)) +
        '</div>';
      }
    }

    return (
      '<div class="gw-card" data-ins-sample-summary="1" style="padding:10px 14px;border:1px solid var(--border);border-radius:10px;margin-bottom:12px;font-size:12px">' +
        '<div style="display:flex;flex-wrap:wrap;gap:14px;align-items:center">' +
          '<span>' + _esc(_t('原始命中行数')) + '：<strong>' + totalRows + '</strong></span>' +
          '<span>' + _esc(_t('可用样本数')) + '：<strong>' + sampleCount + '</strong></span>' +
          '<span>' + _esc(_t('被剔除样本数')) + '：<strong>' + droppedCount + '</strong>' + _esc(dropDetail) + '</span>' +
          '<span>' + _esc(r2Label) + '：<strong>' + _esc(r2Text) + '</strong></span>' +
          '<span style="color:var(--text-secondary)">' + _esc(scopeLabel) + '</span>' +
        '</div>' +
        evalBanner +
        nullBanner +
      '</div>'
    );
  }

  function _renderWeightRankingCard(ov) {
    var ranking = (ov && ov.shapRanking) || [];
    var methodBadge = _methodBadgeText(ov);
    var methodNote = _methodNoteText(ov);
    var headerHtml =
      '<div style="margin-bottom:10px">' +
        '<span data-ins-method-badge="1" style="display:inline-block;font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--accent,#2563eb);color:var(--accent,#2563eb);font-weight:600">' +
          _esc(methodBadge) +
        '</span>' +
        '<div style="margin-top:4px;font-size:11px;color:var(--text-secondary)">' + _esc(methodNote) + '</div>' +
      '</div>';

    if (!ranking.length) {
      return headerHtml + '<div style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('暂无足够自由汇总样本（至少 3 条带输入与结果的数据）')) + '</div>';
    }
    var decompHtml = (ov && ov.method === 'tree_shap_verified')
      ? _renderShapDecompositionBlock(ov.shapDecomposition, _t('最新样本真实 SHAP 贡献分解（基线值 + 贡献 = 预测值）'))
      : '';
    return headerHtml + ranking.map(function (it) {
      var wd = _computeWeightDisplay(it.importance);
      var barColor = it.direction === 'positive' ? 'var(--accent, #2563eb)' : 'var(--warning, #d97706)';
      var dirText = it.direction === 'positive' ? _t('正相关') : _t('负相关');
      return (
        '<div style="margin-bottom:8px" data-ins-weight-item="' + _esc(it.feature) + '">' +
          '<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px">' +
            '<span><strong>' + _esc(it.feature) + '</strong> <span style="color:var(--text-secondary);font-size:11px">(' + _esc(dirText) + ')</span></span>' +
            '<span data-ins-weight-label="1">' + wd.labelPct + '%</span>' +
          '</div>' +
          '<div style="height:6px;border-radius:999px;background:var(--border);overflow:hidden">' +
            '<div data-ins-weight-bar="1" style="height:100%;width:' + wd.barPct + '%;background:' + barColor + '"></div>' +
          '</div>' +
        '</div>'
      );
    }).join('') + decompHtml;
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
      var resMethod = _methodBadgeText(_state.whatIfResult);
      var resScope = (_state.whatIfResult.method === 'tree_shap_verified' && _isVerifiedShapDecomp(_state.whatIfResult.shapDecomposition))
        ? _t('跨批/时间顺序留出验证')
        : _t('样本内拟合（非外部验证）');
      var resShapHtml = (_state.whatIfResult.method === 'tree_shap_verified')
        ? _renderShapDecompositionBlock(_state.whatIfResult.shapDecomposition, _t('当前工况逐样本 SHAP 贡献分解'))
        : '';
      outHtml = '<div style="margin-top:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--accent);background:rgba(37,99,235,0.06);font-size:12px">' +
        '<div>' + _esc(_t('探索预估值')) + '：<strong>' + _esc(_state.whatIfResult.predicted) + '</strong>' + (ov.targetName ? (' (' + _esc(ov.targetName) + ')') : '') + '</div>' +
        '<div style="margin-top:2px;font-size:11px;color:var(--text-secondary)">' + _esc(resMethod) + ' · ' + _esc(resScope) + '</div>' +
        (rh
          ? '<div style="margin-top:4px;color:var(--text-secondary)">' + _esc(_t('反推建议')) + '：' + _esc(rh.feature) + ' ' + _esc(rh.current) + ' → <strong>' + _esc(rh.suggested) + '</strong>' + (rh.clampedToHistory ? (' (' + _esc(_t('已限幅到历史范围')) + ')') : '') + '</div>'
          : '') +
        resShapHtml +
      '</div>';
    } else if (_state.whatIfResult && _state.whatIfResult.message) {
      outHtml = '<div style="margin-top:8px;font-size:12px;color:var(--text-secondary)">' + _esc(_state.whatIfResult.message) + '</div>';
    }

    return (
      '<div style="font-size:11px;color:var(--text-secondary);margin-bottom:8px">' + _esc(_t('基于样本内线性拟合推演，仅供趋势参考')) + '</div>' +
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

    var rCandidates = _getRFieldCandidates(ov);
    var rFieldControl = '';
    if (rCandidates.length) {
      rFieldControl =
        '<select data-ins-rfield="1" style="padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card,#fff);color:var(--text-primary);font-size:12px">' +
          rCandidates.map(function (fc) {
            return '<option value="' + _esc(fc) + '"' + (fc === _state.rField ? ' selected' : '') + '>' + _esc(fc) + '</option>';
          }).join('') +
        '</select>';
    } else {
      rFieldControl =
        '<select data-ins-rfield="1" disabled style="padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card,#fff);color:var(--text-secondary);font-size:12px">' +
          '<option value="">' + _esc(_t('暂无可选指标')) + '</option>' +
        '</select>';
    }

    return (
      stepsHtml +
      '<div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border)">' +
        '<div style="font-size:12px;font-weight:600;margin-bottom:6px">' + _esc(_t('就地补填重复性限 r')) + '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 90px 70px;gap:6px;margin-bottom:6px">' +
          rFieldControl +
          '<input type="number" step="any" data-ins-rval="1" value="' + _esc(_state.rValue) + '" placeholder="r" style="padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
          '<input type="text" data-ins-runit="1" value="' + _esc(_state.rUnit) + '" placeholder="' + _esc(_t('单位')) + '" style="padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
        '</div>' +
        '<div style="display:flex;gap:6px">' +
          '<input type="text" data-ins-rnote="1" value="' + _esc(_state.rNote) + '" placeholder="' + _esc(_t('备注来源（可选）')) + '" style="flex:1;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
          '<button type="button" class="gw-btn primary" data-ins-action="save-r"' + (_state.busy || !rCandidates.length ? ' disabled' : '') + '>' + _esc(_t('保存 r')) + '</button>' +
        '</div>' +
      '</div>'
    );
  }

  function _renderProcessSelect(ov) {
    var opts = (ov && ov.availableProcesses && ov.availableProcesses.length)
      ? ov.availableProcesses.slice()
      : [{ code: _state.processCode || 'default', name: (_state.processCode === 'default' || !_state.processCode) ? _t('默认工艺') : _state.processCode, sampleCount: 0 }];
    var hasActive = opts.some(function (o) { return o.code === _state.processCode; });
    if (!hasActive && _state.processCode) {
      opts.unshift({ code: _state.processCode, name: _state.processCode, sampleCount: 0 });
    }
    return (
      '<select data-ins-pc="1" aria-label="' + _esc(_t('选择工艺')) + '" style="min-width:140px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card,#fff);color:var(--text-primary);font-size:12px">' +
        opts.map(function (o) {
          var label = o.name && o.name !== o.code ? (o.name + ' (' + o.code + ')') : o.code;
          if (o.sampleCount > 0) label += ' · ' + o.sampleCount + _t('条');
          return '<option value="' + _esc(o.code) + '"' + (o.code === _state.processCode ? ' selected' : '') + '>' + _esc(label) + '</option>';
        }).join('') +
      '</select>'
    );
  }

  function _renderTargetSelect(ov) {
    var targets = (ov && ov.availableTargets) || [];
    if (!targets.length) {
      return (
        '<select data-ins-target-col="1" aria-label="' + _esc(_t('选择目标列')) + '" disabled style="min-width:120px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card,#fff);color:var(--text-secondary);font-size:12px">' +
          '<option value="">' + _esc(_t('暂无可用目标列')) + '</option>' +
        '</select>'
      );
    }
    return (
      '<select data-ins-target-col="1" aria-label="' + _esc(_t('选择目标列')) + '" style="min-width:120px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card,#fff);color:var(--text-primary);font-size:12px">' +
        targets.map(function (tg) {
          return '<option value="' + _esc(tg) + '"' + (tg === _state.targetName ? ' selected' : '') + '>' + _esc(tg) + '</option>';
        }).join('') +
      '</select>'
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

    var nullCount = ov ? Number(ov.nullProcessRowCount || 0) : 0;
    var includeNullLabel = _t('合并未标注工艺样本');
    if (nullCount > 0) includeNullLabel += ' (' + nullCount + ')';

    el.innerHTML =
      '<div style="padding:14px">' +
        '<div class="gw-card" style="padding:12px 14px;border:1px solid var(--border);border-radius:10px;margin-bottom:12px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
            '<span style="font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--warning,#d97706);color:var(--warning,#d97706);font-weight:600">' + _esc(_t('探索轨 · EXPLORATORY_ONLY · 物理隔离')) + '</span>' +
            '<span style="font-size:12px;color:var(--text-secondary)">' + _esc(_t('仅作工程探索参考，未经正式审批不可进入生产控制')) + '</span>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
            _renderProcessSelect(ov) +
            _renderTargetSelect(ov) +
            '<label style="display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--text-secondary);cursor:pointer">' +
              '<input type="checkbox" data-ins-include-null="1"' + (_state.includeNullProcess ? ' checked' : '') + ' />' +
              '<span>' + _esc(includeNullLabel) + '</span>' +
            '</label>' +
            '<button type="button" class="gw-btn-outline" data-ins-action="refresh"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('刷新洞察')) + '</button>' +
          '</div>' +
        '</div>' +
        _renderSampleSummaryBar(ov) +
        statusBar +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px">' +
          '<div class="gw-card" style="padding:14px;border:1px solid var(--border);border-radius:10px">' +
            '<div style="font-size:13px;font-weight:600;margin-bottom:8px">' + _esc(_t('1. 关键因素权重排行（探索参考）')) + '</div>' +
            _renderWeightRankingCard(ov) +
          '</div>' +
          '<div class="gw-card" style="padding:14px;border:1px solid var(--border);border-radius:10px">' +
            '<div style="font-size:13px;font-weight:600;margin-bottom:8px">' + _esc(_t('2. What-if 滑块反推')) + '</div>' +
            _renderWhatIfCard(ov) +
          '</div>' +
          '<div class="gw-card" style="padding:14px;border:1px solid var(--border);border-radius:10px">' +
            '<div style="font-size:13px;font-weight:600;margin-bottom:8px">' + _esc(_t('3. 相似历史批次')) + '</div>' +
            _renderSimilarCard() +
          '</div>' +
          '<div class="gw-card" style="padding:14px;border:1px solid var(--border);border-radius:10px">' +
            '<div style="font-size:13px;font-weight:600;margin-bottom:8px">' + _esc(_t('4. 生产上岗阶梯与就地补 r')) + '</div>' +
            _renderLadderCard(ov) +
          '</div>' +
        '</div>' +
      '</div>';

    _bindEvents(el);
  }

  function _bindEvents(el) {
    var pcSel = el.querySelector('[data-ins-pc]');
    if (pcSel) {
      pcSel.addEventListener('change', function () {
        _state.processCode = pcSel.value || 'default';
        _state.targetName = '';
        _state.whatIfResult = null;
        _state.similarResult = null;
        _loadOverview();
      });
    }
    var targetSel = el.querySelector('[data-ins-target-col]');
    if (targetSel) {
      targetSel.addEventListener('change', function () {
        _state.targetName = targetSel.value || '';
        _state.whatIfResult = null;
        _state.similarResult = null;
        _loadOverview();
      });
    }
    var includeNull = el.querySelector('[data-ins-include-null]');
    if (includeNull) {
      includeNull.addEventListener('change', function () {
        _state.includeNullProcess = includeNull.checked === true;
        _state.whatIfResult = null;
        _state.similarResult = null;
        _loadOverview();
      });
    }
    var tvInput = el.querySelector('[data-ins-target]');
    if (tvInput) tvInput.addEventListener('input', function () { _state.targetValue = tvInput.value; });
    var rf = el.querySelector('[data-ins-rfield]');
    if (rf) rf.addEventListener('change', function () { _state.rField = rf.value; });
    var rv = el.querySelector('[data-ins-rval]');
    if (rv) rv.addEventListener('input', function () { _state.rValue = rv.value; });
    var ru = el.querySelector('[data-ins-runit]');
    if (ru) ru.addEventListener('input', function () { _state.rUnit = ru.value; });
    var rn = el.querySelector('[data-ins-rnote]');
    if (rn) rn.addEventListener('input', function () { _state.rNote = rn.value; });

    el.querySelectorAll('[data-ins-slider]').forEach(function (sl) {
      sl.addEventListener('input', function () {
        var f = sl.getAttribute('data-ins-slider');
        var v = parseFloat(sl.value);
        if (Number.isFinite(v)) _state.inputs[f] = v;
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
  window._insightsWeightDisplay = _computeWeightDisplay;
})();
