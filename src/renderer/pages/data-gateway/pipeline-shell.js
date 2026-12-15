// ============================================================
// V6.1 P2：导入流水线原地步骤面板（GwPipelineShell）
//
// 只读依赖（务必先读）：
//  · docs/V6.1/PLAN-导入流水线与生产批次闭环.md 4.2、4.3 小节；
//  · src/shared/types/pipeline-state.ts（pipeline:getState 返回结构）。
//
// 设计边界：
//  · 六步状态一律来自 window.api.pipeline.getState(batchId)，禁止用
//    unmapped.length / _dgPipelineAlignmentResult 等会话态变量推导 done/attention；
//  · 点击某步骤在传送带下方原地展开面板，一次只展开一个，传送带始终可见；
//  · 普通流程不调用 dg.switchTab(...)；专家工具页签本身保留，可见性由 R1 处理，本模块不碰；
//  · 映射走回执例外与更正入口，质量与稳态可在回执内打开对应工具；
//  · P3 例外抽屉、P4 批次组装面板本轮不做，容器位见 _psExceptionDrawerSlotHtml /
//    _psBatchAssemblySlotHtml 注释，回调位见 GwPipelineShell.refresh / notifyMutation。
//  · 所有动态内容一律经 escapeHtml；事件一律走 gwAction/data-action，不写内联 onclick。
// ============================================================

(function () {
  'use strict';

  var STEP_ORDER = ['source', 'template', 'mapping', 'quality', 'steady_state', 'batch_assembly'];

  function stepLabel(step) {
    switch (step) {
      case 'source': return t('文件与来源');
      case 'template': return t('识别与模板');
      case 'mapping': return t('位号映射');
      case 'quality': return t('质量检查');
      case 'steady_state': return t('稳态与对齐');
      case 'batch_assembly': return t('批次组装');
      default: return step;
    }
  }

  // 四态人语状态：英文枚举 → 中文文案，映射穷尽 PipelineStepStatus 的全部取值。
  function statusLabel(status) {
    switch (status) {
      case 'NOT_STARTED': return t('未开始');
      case 'IN_PROGRESS': return t('处理中');
      case 'NEEDS_ACTION': return t('需处理');
      case 'COMPLETED': return t('已完成');
      default: return t('未知状态');
    }
  }

  function statusColor(status) {
    if (status === 'COMPLETED') return 'var(--success,var(--color-legacy-16a34a))';
    if (status === 'NEEDS_ACTION') return 'var(--warning,var(--color-legacy-d97706))';
    if (status === 'IN_PROGRESS') return 'var(--accent,var(--color-legacy-2563eb))';
    return 'var(--text-muted)';
  }

  // ── 模块内部状态 ─────────────────────────────────────────────────────────
  var _container = null;    // 当前挂载容器（renderDataGateway 里的 dgTabContent）
  var _receipts = [];       // historian.listBatches() 原始行，供回执选择器使用
  var _receiptListGeneration = 0;
  var _stateGeneration = 0;
  var _batchId = null;      // 当前选中回执
  var _state = null;        // 当前回执的 pipeline.getState() 缓存
  var _expandedStep = null; // 当前原地展开的步骤 code；null = 全部收起
  var _assemblyBatchId = null;  // 批次组装台当前选中的草稿批次 id（P4）

  function isEmbedded() { return !!_container; }

  function _findStep(code) {
    var steps = (_state && _state.steps) || [];
    for (var i = 0; i < steps.length; i++) { if (steps[i].step === code) return steps[i]; }
    return null;
  }

  function _notApplicable(step) {
    return step.status !== 'COMPLETED' && (step.step === 'source' || step.step === 'template');
  }

  function _waitingForBatch(step) {
    return step.step === 'quality' && step.detail && step.detail.linkedBatchCount === 0;
  }

  function _needsWork(step) {
    return step && step.status !== 'COMPLETED' && !_notApplicable(step) && !_waitingForBatch(step);
  }

  function _stepStatusLabel(step) {
    return _notApplicable(step) ? t('不适用') : _waitingForBatch(step) ? t('等待关联批次') : statusLabel(step.status);
  }

  function _nextIncompleteStep(after) {
    for (var i = (after ? STEP_ORDER.indexOf(after) + 1 : 0); i < STEP_ORDER.length; i++) {
      var s = _findStep(STEP_ORDER[i]);
      if (_needsWork(s)) return s.step;
    }
    return null;
  }

  // ── 入口：渲染整个流水线壳（回执选择器 + 传送带 + 原地面板容器）──────────────
  async function render(container) {
    _container = container;
    var generation = ++_receiptListGeneration;
    ++_stateGeneration;
    if (!container) return;
    container.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + escapeHtml(t('正在读取导入流水线状态…')) + '</p></div>';
    // Q-130：可用时先取工艺显示名；字典失败不冒充回执列表失败。
    try { await window.GwProcessName.ensure(); } catch (e) { /* 回退工艺编码 */ }
    var receipts = await _ensureReceipts();
    if (generation !== _receiptListGeneration || _container !== container) return;
    _receipts = receipts || [];
    if (receipts === null) {
      _state = null;
      container.innerHTML = gwEmpty({ icon: 'alert', title: t('导入回执列表读取失败'),
        action: '<button class="gw-btn" ' + gwAction('ps.reloadReceipts') + '>' + escapeHtml(t('重试')) + '</button>' });
      return;
    }
    if (!_receipts.length) {
      _batchId = _state = _expandedStep = null;
      container.innerHTML = _emptyReceiptsHtml();
      return;
    }
    if (_batchId == null || !_receipts.some(function (b) { return b.batch_id === _batchId; })) {
      await _pickDefaultReceipt();
    } else {
      await _reloadState();
    }
    if (generation === _receiptListGeneration && _container === container) _paint();
  }

  // 供 dg.switchTab 在离开导入流水线 Tab 时调用：清空选中回执，下次进入本 Tab 重新按
  // 4.1「默认选择最近一个未完成回执」规则挑选，不沿用上次手动切换的回执。
  function forceReselect() {
    _batchId = null;
    _state = null;
    ++_receiptListGeneration;
    ++_stateGeneration;
  }

  async function _ensureReceipts() {
    try {
      var r = await window.api.historian.listBatches();
      if (!r || !r.ok || !Array.isArray(r.data)) return null;
      return r.data;
    } catch (e) { return null; }
  }

  function _emptyReceiptsHtml() {
    var isOperator = typeof isOperatorRole === 'function' && isOperatorRole();
    return gwEmpty({
      icon: 'upload',
      title: isOperator ? t('当前授权范围内暂无可见的文件导入回执') : t('尚无导入回执'),
      desc: isOperator
        ? t('可能尚未导入数据，或当前账号尚未获得目标工艺授权。请先使用三步导入，仍无数据时联系管理员核对授权范围。')
        : t('请使用上方入口导入 DCS/PLC 历史文件或 LIMS 化验文件；系统生成文件导入回执后，可在此原地推进六个步骤。'),
      action: '<button class="gw-btn primary" ' + gwAction('dg.pipelineStartImport') + '>' + escapeHtml(t('导入时序文件')) + '</button> ' +
        '<button class="gw-btn" ' + gwAction('dg.pipelinePickLims') + '>' + escapeHtml(t('导入 LIMS 化验文件')) + '</button>'
    });
  }

  // 4.1：默认选择最近一个未完成回执；全部完成则选择最近回执。
  // historian.listBatches() 已按 batch_id DESC 排序，故按原顺序遍历即“最近优先”。
  // ⚠ 这里是 N 次 IPC 往返：每条候选回执都要单独聚合一次状态。必须设上界，
  // 否则回执累积到几百条后，每次进入本页都会串行打几百次 getState。
  // 20 条足以覆盖"最近未完成"的现实场景；超出上界仍会回落到最近一条回执，不会卡死。
  var DEFAULT_SCAN_LIMIT = 20;

  async function _pickDefaultReceipt() {
    var generation = ++_stateGeneration;
    var receipts = _receipts;
    _expandedStep = null;
    var scanCount = Math.min(receipts.length, DEFAULT_SCAN_LIMIT);
    for (var i = 0; i < scanCount; i++) {
      var id = receipts[i].batch_id;
      var data = await _fetchState(id);
      if (generation !== _stateGeneration) return;
      if (data && data.steps.some(_needsWork)) {
        _batchId = id; _state = data;
        _expandedStep = _nextIncompleteStep();
        return;
      }
    }
    _batchId = receipts[0].batch_id;
    var latest = await _fetchState(_batchId);
    if (generation !== _stateGeneration) return;
    _state = latest;
    _expandedStep = _nextIncompleteStep();
  }

  async function _fetchState(batchId) {
    try {
      var r = await window.api.pipeline.getState(batchId);
      var data = (r && r.ok) ? r.data : null;
      return data && data.receipt && Array.isArray(data.steps) && Array.isArray(data.linkedProductionBatches) ? data : null;
    } catch (e) { return null; }
  }

  async function _reloadState() {
    var generation = ++_stateGeneration;
    if (_batchId == null) { _state = null; return false; }
    var data = await _fetchState(_batchId);
    if (generation !== _stateGeneration) return false;
    if (!data) { showToast(t('读取流水线状态失败'), 'error'); }
    _state = data;
    // Q1：刷新/重启后 _expandedStep 丢失时，从 DB 事实自动恢复到第一个未完成步骤。
    if (!_expandedStep && _state) {
      _expandedStep = _nextIncompleteStep();
    }
    return true;
  }

  // 供既有 dg.pipelineXxx 系列动作（识别交接模板、导入 LIMS、运行批次对齐、从批次创建任务……）
  // 在完成后调用；这些函数已各自调用 _dgRenderPipelineTab()，本函数只需保持展开步骤与选中回执。
  async function refresh() {
    if (!isEmbedded() || !_receipts.length) return;
    if (await _reloadState()) _paint();
  }

  // 供映射/质量/稳态三个内嵌工具在保存成功后调用：重取聚合状态；若当前展开步骤已不再阻断，
  // 按 4.3 自动展开下一个未完成步骤，全部完成则收起面板。
  async function notifyMutation() {
    if (!isEmbedded() || !_receipts.length) return;
    if (!(await _reloadState())) return;
    if (_expandedStep) {
      var cur = _findStep(_expandedStep);
      if (!cur || cur.status === 'COMPLETED') {
        _expandedStep = _nextIncompleteStep(_expandedStep) || _expandedStep;
      }
    }
    _paint();
  }

  window.dgSwitchReceipt = async function (batchId) {
    var id = parseInt(String(batchId), 10);
    if (!id || id === _batchId) return;
    _batchId = id;
    _expandedStep = null;
    if (await _reloadState()) _paint();
  };

  window.dgPipelineToggleStep = function (step) {
    _expandedStep = (_expandedStep === step) ? null : step;
    _paint();
  };

  // ── 绘制 ─────────────────────────────────────────────────────────────────
  function _paint() {
    if (!_container || _container.isConnected === false) return;
    if (!_state) {
      _container.innerHTML = gwEmpty({
        icon: 'alert',
        title: t('无法读取该回执的流水线状态'),
        desc: t('请刷新页面重试，或改选其他回执。'),
        action: '<button class="gw-btn" ' + gwAction('ps.reloadReceipts') + '>' + escapeHtml(t('重试')) + '</button> ' + _receiptSelectHtml()
      });
      return;
    }
    _container.innerHTML =
      _receiptCardHtml() +
      _conveyorHtml() +
      '<div id="psPanelHost">' + (_expandedStep ? _panelShellHtml(_expandedStep) : '') + '</div>';
    if (_expandedStep) _mountPanelBody(_expandedStep);
  }

  function _completionText() {
    var steps = (_state && _state.steps) || [];
    var done = steps.filter(function (s) { return s.status === 'COMPLETED' || _notApplicable(s); }).length;
    return t('已完成 {done}/{total} 步', { done: done, total: steps.length || STEP_ORDER.length });
  }

  function _receiptSelectHtml() {
    var opts = _receipts.map(function (b) {
      var label = (b.file_name || ('#' + b.batch_id)) + ' · #' + b.batch_id;
      return '<option value="' + escapeHtml(String(b.batch_id)) + '"' + (b.batch_id === _batchId ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
    }).join('');
    return '<select class="gw-select" style="min-width:260px" ' + gwAction.on('change', 'ps.switchReceipt') + ' title="' + escapeHtml(t('切换到其他导入回执，六个步骤状态会重新从数据库聚合')) + '">' + opts + '</select>';
  }

  // 4.1 顶部回执选择器：文件名、回执号、来源声明人、导入时间、工艺范围、时间范围、当前完成度、未解决例外数。
  function _receiptCardHtml() {
    var r = _state.receipt;
    var row = function (k, v) {
      return '<div style="display:flex;gap:6px;min-width:0"><span style="color:var(--text-muted);flex-shrink:0">' + escapeHtml(k) + '</span><span class="mono" style="color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(v == null || v === '' ? '-' : String(v)) + '</span></div>';
    };
    return '<div class="data-panel" style="margin-bottom:10px;padding:12px 14px">' +
      '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">' +
        '<strong style="font-size:calc(13px*var(--font-scale))">' + escapeHtml(t('当前回执')) + '</strong>' +
        (_receipts.length > 1 ? _receiptSelectHtml() : '<span class="mono" style="font-size:calc(12px*var(--font-scale))">#' + escapeHtml(String(r.batchId)) + '</span>') +
        '<span class="gw-tag ' + (r.unresolvedExceptionCount > 0 ? 'tag-warning' : 'tag-done') + '">' + escapeHtml(_completionText()) + '</span>' +
        (r.unresolvedExceptionCount > 0 ? '<span class="gw-tag tag-warning">' + escapeHtml(t('{n} 项未解决例外', { n: r.unresolvedExceptionCount })) + '</span>' : '') +
      '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:6px;font-size:calc(11px*var(--font-scale))">' +
        row(t('文件名'), r.fileName) +
        row(t('来源声明人'), r.sourceDeclaredBy || t('未声明')) +
        row(t('导入时间'), r.importedAt) +
        row(t('工艺范围'), r.processCode ? window.GwProcessName.name(r.processCode) : t('未指定')) +
        row(t('时间范围'), (r.timeFrom || '-') + ' ~ ' + (r.timeTo || '-')) +
        row(t('行数'), r.rowCount) +
      '</div>' +
    '</div>';
  }

  // 4.2 六步传送带：人语四态徽标，来自 pipeline.getState 的 steps[].status，不做任何本地推导。
  function _conveyorHtml() {
    var cards = STEP_ORDER.map(function (code, idx) {
      var s = _findStep(code) || { step: code, status: 'NOT_STARTED', blockedCount: 0, pendingCount: 0, detail: {} };
      var active = _expandedStep === code;
      var color = statusColor(s.status);
      // U6：步骤卡片补 hover/focus 可点提示（ps-step-card 定义于 styles.css），
      // 与既有内联样式并存——内联只管布局与激活态边框，交互态反馈交给 CSS 伪类。
      return '<div class="ps-step-card" style="flex:1;min-width:140px;position:relative;padding:10px 12px;border:1px solid ' + (active ? 'var(--accent,var(--color-legacy-2563eb))' : 'var(--border)') + ';border-radius:8px;background:var(--bg-primary);cursor:pointer" tabindex="0" role="button" aria-expanded="' + (active ? 'true' : 'false') + '" ' +
        gwAction('ps.toggleStep', code) + '>' +
        '<div style="display:flex;align-items:center;gap:7px"><span class="mono" style="display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:' + color + ';color:var(--bg-primary);font-size:calc(11px*var(--font-scale))">' + escapeHtml(String(idx + 1)) + '</span>' +
          '<strong style="font-size:calc(12px*var(--font-scale));color:var(--text-primary)">' + escapeHtml(stepLabel(code)) + '</strong></div>' +
        '<div style="margin-top:7px;font-size:calc(11px*var(--font-scale));color:' + color + ';font-weight:600">' + escapeHtml(_stepStatusLabel(s)) + '</div>' +
        (s.blockedCount ? '<div style="margin-top:4px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('阻断 {n} 项', { n: s.blockedCount })) + '</div>' : '') +
        (s.pendingCount ? '<div style="margin-top:2px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('待确认 {n} 项', { n: s.pendingCount })) + '</div>' : '') +
      '</div>';
    }).join('');
    return '<div style="display:flex;gap:8px;align-items:stretch;flex-wrap:wrap;padding:4px 0 10px">' + cards + '</div>';
  }

  function _panelShellHtml(step) {
    return '<div class="data-panel" style="margin-top:2px;padding:12px 14px">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">' +
        '<strong style="font-size:calc(13px*var(--font-scale))">' + escapeHtml(stepLabel(step)) + '</strong>' +
        '<span class="gw-tag" style="color:' + statusColor((_findStep(step) || {}).status) + '">' + escapeHtml(_stepStatusLabel(_findStep(step) || {})) + '</span>' +
        '<span style="flex:1"></span>' +
        '<button class="gw-btn" ' + gwAction('ps.closeStep') + '>' + escapeHtml(t('收起')) + '</button>' +
      '</div>' +
      '<div id="psPanelBody"></div>' +
    '</div>';
  }

  // 面板内容异步挂载：DOM 插入后才能拿到 #psPanelBody 引用，部分步骤复用既有 Tab 渲染函数。
  function _mountPanelBody(step) {
    var body = document.getElementById('psPanelBody');
    if (!body) return;
    if (step === 'source') { body.innerHTML = _sourcePanelHtml(); return; }
    if (step === 'template') { body.innerHTML = _templatePanelHtml(); return; }
    if (step === 'batch_assembly') {
      body.innerHTML = _batchAssemblyPanelHtml();
      _mountBatchAssembly();
      _mountBatchList();
      return;
    }
    if (step === 'mapping') { body.innerHTML = _summarySentenceHtml(step); return; }
    // 映射 / 质量 / 稳态：原地摘要 + 复用既有专家工具渲染函数（容器换成本面板，行为不变）。
    var hasAlignmentSlot = step === 'steady_state' && typeof _dgPipelineAlignmentPanelHtml === 'function';
    body.innerHTML = _summarySentenceHtml(step) +
      '<div id="psPanelTool" style="margin-top:10px;border-top:1px solid var(--border);padding-top:10px"></div>' +
      (hasAlignmentSlot ? '<div id="psAlignmentExtra"></div>' : '');
    var tool = document.getElementById('psPanelTool');
    if (!tool) return;
    if (step === 'quality' && typeof _dgRenderQualityTab === 'function') { _dgRenderQualityTab(tool); return; }
    if (step === 'steady_state' && typeof _dgRenderSteadyTab === 'function') {
      window._dgSteadyBatchId = _batchId; // 预选当前回执对应批次，用户仍可在工具内切换其他批次
      _dgRenderSteadyTab(tool);
      _refreshLimsAlignmentCandidates();
      return;
    }
  }

  // 批次对齐面板（_dgPipelineAlignmentPanelHtml）依赖的可用 LIMS 候选记录，原先由旧
  // _dgRenderPipelineTab 每次并行拉取；现在只在稳态与对齐步骤展开时按需拉取，避免非必要请求。
  // 只更新 #psAlignmentExtra 自身，不重挂 psPanelTool，避免与稳态工具互相触发无限刷新。
  async function _refreshLimsAlignmentCandidates() {
    if (!window.api || !window.api.limsImport) return;
    try {
      var r = await window.api.limsImport.listForAlignment({ process_code: window._dgProcess || null, limit: 100 });
      window._dgPipelineLimsCandidates = (r && r.ok) ? (r.data || []) : [];
    } catch (e) { window._dgPipelineLimsCandidates = []; }
    var extra = document.getElementById('psAlignmentExtra');
    if (extra && _expandedStep === 'steady_state') extra.innerHTML = _dgPipelineAlignmentPanelHtml();
  }

  function _summarySentenceHtml(step) {
    var s = _findStep(step);
    if (!s) return '';
    var text = '';
    if (step === 'mapping') {
      text = s.detail.unmappedRowCount > 0
        ? t('有 {n} 个未映射位号，原始行已暂存，补全映射后会自动重新入库。', { n: s.detail.unmappedTagCount != null ? s.detail.unmappedTagCount : s.detail.unmappedRowCount })
        : t('该回执已无未映射位号；已入库样本 {n} 条。', { n: s.detail.mappedSampleCount });
    } else if (step === 'quality') {
      if (s.detail.linkedBatchCount === 0) {
        text = t('该回执尚未生成关联生产批次，暂无法开展质量评估；请先完成稳态与批次组装。');
      } else {
        text = s.detail.unresolvedEventCount > 0
          ? t('关联 {b} 个生产批次，{n} 条质量事件未解决，需要核查。', { b: s.detail.linkedBatchCount, n: s.detail.unresolvedEventCount })
          : t('关联 {b} 个生产批次，已评估 {a} 个，暂无未解决质量事件。', { b: s.detail.linkedBatchCount, a: s.detail.assessedBatchCount });
      }
    } else if (step === 'steady_state') {
      text = s.detail.candidateWindowCount > 0
        ? t('{n} 个稳态候选窗等待确认。', { n: s.detail.candidateWindowCount })
        : (s.detail.confirmedWindowCount > 0
          ? t('已确认 {n} 个稳态窗。', { n: s.detail.confirmedWindowCount })
          : t('尚未识别出稳态窗，可在下方选择批次并识别。'));
    }
    return '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.6">' + escapeHtml(text) + '</div>' + _psExceptionDrawerSlotHtml(step);
  }

  // P3 例外抽屉入口：该步骤确有阻断/待确认事实时，由 GwExceptionDrawer 生成"处理 N 项例外"
  // 按钮；无例外时返回空串。数量来自 pipeline:getState 的 steps[]，本模块不做本地推导。
  function _psExceptionDrawerSlotHtml(step) {
    var entry = (window.GwExceptionDrawer && typeof window.GwExceptionDrawer.slotHtml === 'function')
      ? window.GwExceptionDrawer.slotHtml(step, _findStep(step))
      : '';
    return '<div id="psExceptionDrawerSlot-' + step + '" data-ps-exception-slot="' + step + '">' + entry + '</div>';
  }

  function _sourcePanelHtml() {
    var r = _state.receipt;
    var s = _findStep('source');
    var row = function (k, v) {
      return '<div style="display:flex;gap:8px;margin-bottom:4px"><span style="flex-shrink:0;width:110px;color:var(--text-muted);font-size:calc(11px*var(--font-scale))">' + escapeHtml(k) + '</span><span class="mono" style="color:var(--text-secondary);font-size:calc(12px*var(--font-scale))">' + escapeHtml(v == null || v === '' ? '-' : String(v)) + '</span></div>';
    };
    var notice = (s && s.status === 'NEEDS_ACTION')
      ? '<div style="margin-top:8px;font-size:calc(11px*var(--font-scale));color:var(--warning,var(--color-legacy-d97706))">' + escapeHtml(t('来源声明不完整；来源声明人与声明时间须在导入文件时填写，本页暂不支持追溯补录。')) + '</div>'
      : '';
    // U6：第 1 步「文件与来源」此前只有只读信息，看得见摸不着；补齐导入按钮，
    // 复用 page-data-gateway.js 已注册的 dg.pipelineStartImport / dg.pipelinePickLims。
    var actions = '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">' +
      '<button class="gw-btn primary" ' + gwAction('dg.pipelineStartImport') + '>' + escapeHtml(t('导入时序文件')) + '</button>' +
      '<button class="gw-btn" ' + gwAction('dg.pipelinePickLims') + '>' + escapeHtml(t('导入 LIMS 化验文件')) + '</button>' +
    '</div>';
    return row(t('文件名'), r.fileName) + row(t('来源声明人'), r.sourceDeclaredBy) + row(t('来源声明时间'), r.sourceDeclaredAt) +
      row(t('导入人'), r.importedBy) + row(t('导入时间'), r.importedAt) + notice + actions + _psExceptionDrawerSlotHtml('source');
  }

  function _templatePanelHtml() {
    var r = _state.receipt;
    var s = _findStep('template');
    var recognized = s && s.status === 'COMPLETED';
    var summary = recognized
      ? t('该回执已绑定模板 {name}（#{id}），工艺 {process}。', { name: r.templateName, id: r.templateId, process: r.processCode ? window.GwProcessName.name(r.processCode) : t('未指定') })
      : t('该回执尚未绑定交接模板。下方入口用于识别下一次导入文件的模板，不会追溯修改本回执。');
    var extras = typeof _dgPipelineNoticeHtml === 'function' ? _dgPipelineNoticeHtml() : '';
    return '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.6;margin-bottom:10px">' + escapeHtml(summary) + '</div>' +
      '<button class="gw-btn" ' + gwAction('dg.pipelineRecognizeHandover') + '>' + escapeHtml(t('识别交接模板')) + '</button>' +
      extras + _psExceptionDrawerSlotHtml('template');
  }

  // P4 批次组装台：草稿行可打开原地组装台（GwBatchAssembly），已确认行保留一键建任务。
  // 默认打开第一个未确认草稿，避免用户还要先点一次才知道能在这里继续。
  function _batchAssemblyPanelHtml() {
    var linked = _state.linkedProductionBatches || [];
    var s = _findStep('batch_assembly');
    if (!linked.length) {
      return gwEmpty({
        icon: 'upload',
        title: t('该回执尚无关联生产批次'),
        desc: t('先在稳态与对齐步骤确认稳态窗，系统会据此派生生产批次草稿。')
      });
    }
    var unconfirmed = linked.filter(function (b) { return b.status !== 'confirmed'; });
    var summary = unconfirmed.length
      ? t('关联 {n} 个生产批次，其中 {u} 个仍是草稿，待确认。', { n: linked.length, u: unconfirmed.length })
      : t('关联 {n} 个生产批次，均已确认。', { n: linked.length });
    var rows = linked.map(function (b) {
      var actionCell = b.status === 'confirmed'
        ? '<button class="gw-btn primary" ' + gwAction('ps.openTaskComposer', b.id) + '>' + escapeHtml(t('创建分析任务')) + '</button>'
        // ⚠ 面向用户的文案禁止出现 P4/G4 这类阶段开发代号（见 scripts/user-facing-task-code-check.js）。
        : '<button class="gw-btn' + (_assemblyBatchId === b.id ? ' gw-btn-primary' : '') + '" ' +
          gwAction('ps.openAssembly', b.id) + '>' + escapeHtml(t('继续组装')) + '</button>';
      return '<tr><td class="mono">' + escapeHtml(b.batchNo || b.id) + '</td><td class="mono">' + escapeHtml(window.GwProcessName.name(b.processCode) || '-') + '</td><td>' + escapeHtml(window.HumanLabels.enumLabel('batchStatus', b.status)) + '</td><td>' + actionCell + '</td></tr>';
    }).join('');
    return '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);margin-bottom:10px">' + escapeHtml(summary) + '</div>' +
      '<div class="table-wrapper"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('生产批号')) + '</th><th>' + escapeHtml(t('工艺')) + '</th><th>' + escapeHtml(t('状态')) + '</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div id="psBatchAssemblySlot" data-ps-batch-assembly-slot="1" style="margin-top:10px"></div>' +
      // P5 批次列表：只挂在末步面板内，不放到 _paint() 全局位置——否则前五步展开时
      // 页面底部会长期挂着一份三态全量列表，与本步的"本回执关联批次"表重复。
      '<div id="psBatchListSlot" data-ps-batch-list-slot="1" style="margin-top:12px"></div>' +
      _psExceptionDrawerSlotHtml('batch_assembly');
  }

  // P4 原地组装台挂载：默认选中第一个未确认草稿；已全部确认时不挂载（只留一键建任务）。
  // 组装台内部的写操作成功后会调用 notifyMutation()，本模块据此重取事实并重绘。
  function _mountBatchAssembly() {
    var slot = document.getElementById('psBatchAssemblySlot');
    if (!slot || !window.GwBatchAssembly || typeof window.GwBatchAssembly.render !== 'function') return;
    var linked = (_state && _state.linkedProductionBatches) || [];
    var unconfirmed = linked.filter(function (b) { return b.status !== 'confirmed'; });
    if (!unconfirmed.length) { slot.innerHTML = ''; return; }
    var target = null;
    for (var i = 0; i < unconfirmed.length; i++) {
      if (unconfirmed[i].id === _assemblyBatchId) { target = unconfirmed[i]; break; }
    }
    if (!target) { target = unconfirmed[0]; _assemblyBatchId = target.id; }
    window.GwBatchAssembly.render(slot, { batchId: target.id });
  }

  // P5 三态批次列表（草稿/待确认/已确认 + 筛选 + 详情 + 继续处理）。模块每次 render()
  // 自行重新拉取列表，因此重挂即刷新，不需要额外的 refresh 接口。
  function _mountBatchList() {
    var slot = document.getElementById('psBatchListSlot');
    if (!slot || !window.GwBatchList || typeof window.GwBatchList.render !== 'function') return;
    window.GwBatchList.render(slot, { processCode: window._dgProcess || undefined });
  }

  window.dgPipelineOpenAssembly = function (batchId) {
    if (!batchId || batchId === _assemblyBatchId) return;
    _assemblyBatchId = String(batchId);
    _paint();
  };

  gwRegisterActions({
    'ps.reloadReceipts': function () { return render(_container); },
    'ps.openAssembly': function (batchId) { window.dgPipelineOpenAssembly(batchId); },
    'ps.openTaskComposer': function (batchId) {
      if (window.GwBatchList && typeof window.GwBatchList.openTaskComposer === 'function') {
        window.GwBatchList.openTaskComposer(batchId);
      }
    },
    'ps.switchReceipt': function (el) { window.dgSwitchReceipt(el.value); },
    'ps.toggleStep': function (step) { window.dgPipelineToggleStep(step); },
    'ps.closeStep': function () { window.dgPipelineToggleStep(_expandedStep); },
  });

  // P3 例外抽屉用：打开前快照当前上下文，关闭后据此还原。
  // 抽屉内的操作可能触发过 notifyMutation 的自动推进，因此还原不是"什么都不做"，
  // 而是把回执与展开步骤显式拨回打开抽屉那一刻的样子，再由调用方还原滚动位置。
  function currentBatchId() { return _batchId; }
  function currentStep() { return _expandedStep; }
  // Q-125：当前回执关联的生产批次 id；质量例外抽屉据此只列本回执的事件。无状态时返回 null（调用方退回按工艺范围）。
  function linkedProductionBatchIds() {
    if (!_state || !Array.isArray(_state.linkedProductionBatches)) return null;
    return _state.linkedProductionBatches.map(function (b) { return String(b.id); });
  }

  async function restoreContext(batchId, step) {
    if (!isEmbedded()) return;
    if (batchId != null) _batchId = batchId;
    _expandedStep = step;
    // 抽屉里可能已经改变了数据库事实，无论上下文是否变化都要重取一次聚合状态，
    // 否则关闭抽屉后传送带仍显示处理前的旧计数。
    if (await _reloadState()) _paint();
  }

  window.GwPipelineShell = {
    render: render,
    refresh: refresh,
    notifyMutation: notifyMutation,
    isEmbedded: isEmbedded,
    forceReselect: forceReselect,
    currentBatchId: currentBatchId,
    linkedProductionBatchIds: linkedProductionBatchIds,
    currentStep: currentStep,
    restoreContext: restoreContext,
  };
})();
