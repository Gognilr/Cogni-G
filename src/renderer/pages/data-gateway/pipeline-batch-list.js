// ============================================================
// V6.1 P5：流水线末步生产批次列表（GwBatchList）
//
// 只读依赖（务必先读）：
//  · docs/V6.1/PLAN-导入流水线与生产批次闭环.md 6.2、6.4 小节；
//  · src/services/batch-lineage-service.ts（list()/card() 的真实返回列与排序/上限）；
//  · src/services/batch-assembly-service.ts 顶部注释（production_batches.status 的真实取值：
//    draft / ready_for_confirmation / confirmed，服务端只写这三种，渲染层不得再造第四种）；
//  · pipeline-batch-assembly.js（GwBatchAssembly.render，"继续处理"直接挂它，不重写组装逻辑）。
//
// 设计边界：
//  · window.api.batchLineage.list(processCode?) 按 start_time DESC, created_at DESC 排序，
//    服务端硬 LIMIT 500；本模块必须原样呈现"最多显示最近 500 条"，不得假装是全量；
//  · status 分组覆盖三个已知取值 + 一个"其他"兜底组（未知值原样显示，不吞掉、不报错）；
//  · 状态、工艺范围、批号关键字筛选一律是对已拉取列表的纯前端过滤，不新增 IPC；
//  · 两种空态严格区分：①当前工艺范围内数据库里确实一条生产批次都没有；
//    ②数据库里有批次，但当前筛选条件下暂无匹配——后者必须提供"清除筛选"动作，
//    不得与①共用同一句文案（这是本任务点名要改的老毛病）；
//  · 详情用 window.api.batchLineage.card(batchId) 的六个字段渲染证据摘要，不出现
//    JSON.stringify/裸对象上屏；
//  · 已确认（status==='confirmed'）批次不显示"继续处理"入口；未确认批次点击后原地挂载
//    GwBatchAssembly.render(...)，写操作成功后由该组装台自行调用 GwPipelineShell.notifyMutation()，
//    本模块只需在关闭继续处理面板后重新拉取列表；
//  · 事件一律走 gwAction/data-action，不写内联 onclick；动态内容一律 escapeHtml；
//    数值一律显式 parseFloat/Number + isFinite 校验；格式化数值一律走
//    window.formatQuantityValue(...)，禁止硬编码 toFixed(n)。
//
// 用法：GwBatchList.render(container, { processCode?: string })
// ============================================================

(function () {
  'use strict';

  var STATUS_ORDER = ['draft', 'ready_for_confirmation', 'confirmed'];
  var STATUS_OTHER = 'OTHER';
  var LIST_LIMIT = 500;

  function _statusLabel(status) {
    switch (status) {
      case 'draft': return t('草稿');
      case 'ready_for_confirmation': return t('待确认');
      case 'confirmed': return t('已确认');
      default: return t('其他（{status}）', { status: status == null ? '-' : String(status) });
    }
  }

  function _statusGroup(status) {
    return STATUS_ORDER.indexOf(status) !== -1 ? status : STATUS_OTHER;
  }

  // 筛选下拉里的分组标签：已知三态用真实文案；"其他"组只是分组名，不重复拼未知值本身
  // （未知值原样显示的地方是行内 _statusLabel(row.status)，这里只是导航用的分组名）。
  function _statusGroupLabel(group) {
    if (group === STATUS_OTHER) return t('其他');
    return _statusLabel(group);
  }

  function _statusColor(status) {
    if (status === 'confirmed') return 'var(--success,var(--color-legacy-16a34a))';
    if (status === 'ready_for_confirmation') return 'var(--warning,var(--color-legacy-d97706))';
    if (status === 'draft') return 'var(--text-muted)';
    return 'var(--danger,var(--color-legacy-dc2626))'; // 未知取值：显眼标出，不静默归类
  }

  // ── 模块内部状态 ─────────────────────────────────────────────────────────
  var _container = null;
  var _initialProcessCode = null; // opts.processCode：挂载时的初始工艺范围（决定首次 IPC 调用范围）
  var _rawRows = [];              // batchLineage.list() 原始行（已按初始工艺范围拉取）
  var _loadFailed = false;
  var _filterStatus = 'ALL';      // 'ALL' | 'draft' | 'ready_for_confirmation' | 'confirmed' | OTHER
  var _filterProcess = 'ALL';     // 'ALL' | 具体 process_code（选项来自已拉取行，不新增 IPC）
  var _filterKeyword = '';        // 批号关键字，纯前端 includes 匹配
  var _expandedId = null;         // 当前展开详情的批次 id
  var _cardCache = Object.create(null); // batchId -> card() 结果缓存，避免重复展开时反复请求
  var _cardLoading = null;        // 正在加载详情的批次 id
  var _continueId = null;         // 当前挂载"继续处理"组装台的批次 id
  // T1：只保存当前界面状态；字段数、来源回执和过程窗均由服务端 preview 派生。
  var _taskComposer = null;
  var _hasMounted = false;        // Q-129：是否挂载过（决定重挂载时是否保留界面状态）

  function isEmbedded() { return !!_container; }

  // ── 入口 ─────────────────────────────────────────────────────────────────
  async function render(container, opts) {
    _container = container;
    if (!container) return;
    opts = opts || {};
    var nextProcess = opts.processCode || null;
    // Q-129：流水线每次写入后都会重新挂载本列表；同一工艺范围内保留筛选、展开行、组装台与建任务表单，
    // 只有切换工艺范围才清零（否则组装一个批次的四五次写入每次都要重新筛选、展开、点继续处理）。
    var keepState = _hasMounted && _initialProcessCode === nextProcess;
    _initialProcessCode = nextProcess;
    _hasMounted = true;
    if (!keepState) {
      _filterStatus = 'ALL';
      _filterProcess = 'ALL';
      _filterKeyword = '';
      _expandedId = null;
      _cardCache = Object.create(null);
      _continueId = null;
      _taskComposer = null;
    } else if (_expandedId != null) {
      delete _cardCache[_expandedId]; // 写入后批次卡已变，旧缓存不可信
    }
    container.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + escapeHtml(t('正在读取生产批次列表…')) + '</p></div>';
    await _reload();
  }

  async function _reload() {
    if (!_container) return;
    await window.GwProcessName.ensure();
    var r = null;
    try { r = await window.api.batchLineage.list(_initialProcessCode || undefined); } catch (e) { r = null; }
    if (!r || !r.ok || !Array.isArray(r.data)) {
      _loadFailed = true;
      _rawRows = [];
    } else {
      _loadFailed = false;
      _rawRows = r.data;
    }
    // 保留的展开/组装台状态指向的批次已不在列表里（被删除或超出范围）时清掉，避免悬空
    if (_expandedId != null && !_rawRows.some(function (row) { return row.id === _expandedId; })) {
      _expandedId = null; _continueId = null; _taskComposer = null;
    }
    _paint();
    if (_expandedId != null && !_cardCache[_expandedId]) _ensureCard(_expandedId);
  }

  // ── 派生数据 ─────────────────────────────────────────────────────────────
  function _distinctProcesses() {
    var seen = Object.create(null);
    var out = [];
    _rawRows.forEach(function (row) {
      var pc = row.process_code;
      if (pc == null || seen[pc]) return;
      seen[pc] = true;
      out.push(pc);
    });
    out.sort();
    return out;
  }

  function _distinctStatusGroups() {
    var seen = Object.create(null);
    _rawRows.forEach(function (row) { seen[_statusGroup(row.status)] = true; });
    var out = STATUS_ORDER.filter(function (s) { return seen[s]; });
    if (seen[STATUS_OTHER]) out.push(STATUS_OTHER);
    return out;
  }

  function _hasActiveFilter() {
    return _filterStatus !== 'ALL' || _filterProcess !== 'ALL' || _filterKeyword.trim() !== '';
  }

  function _filteredRows() {
    var kw = _filterKeyword.trim().toLowerCase();
    return _rawRows.filter(function (row) {
      if (_filterStatus !== 'ALL' && _statusGroup(row.status) !== _filterStatus) return false;
      if (_filterProcess !== 'ALL' && row.process_code !== _filterProcess) return false;
      if (kw && String(row.batch_no || '').toLowerCase().indexOf(kw) === -1) return false;
      return true;
    });
  }

  // ── 空态 ─────────────────────────────────────────────────────────────────
  // ①「工艺范围内确实没有任何生产批次」：数据库层面为空，不是筛选造成的。
  function _emptyNoDataHtml() {
    return gwEmpty({
      icon: 'upload',
      title: t('该工艺范围内尚无生产批次'),
      desc: t('生产批次草稿只能来自已识别的批号文件或在稳态与对齐步骤显式生成，系统不会自动猜一个批次。请先完成导入与稳态识别。'),
    });
  }

  // ②「有批次，但当前筛选条件下为空」：必须给"清除筛选"，且文案与①明显不同。
  function _emptyFilteredHtml() {
    return gwEmpty({
      icon: 'info',
      title: t('当前筛选条件下没有匹配的生产批次'),
      desc: t('共 {n} 条生产批次，但状态/工艺/批号关键字筛选条件下暂无匹配，可清除筛选查看全部。', { n: _rawRows.length }),
      action: '<button class="gw-btn primary" ' + gwAction('bl.clearFilters') + '>' + escapeHtml(t('清除筛选')) + '</button>',
    });
  }

  function _loadFailedHtml() {
    return '<div class="data-panel" style="padding:12px 14px;color:var(--danger,var(--color-legacy-dc2626))">' +
      escapeHtml(t('读取生产批次列表失败，请刷新重试。')) +
      ' <button class="gw-btn" ' + gwAction('bl.reload') + '>' + escapeHtml(t('重试')) + '</button></div>';
  }

  // ── 筛选条 ───────────────────────────────────────────────────────────────
  function _filterBarHtml() {
    var statusGroups = _distinctStatusGroups();
    var statusOptions = [{ value: 'ALL', label: t('全部状态') }].concat(statusGroups.map(function (g) {
      return { value: g, label: _statusGroupLabel(g) };
    }));
    var processOptions = [{ value: 'ALL', label: t('全部工艺') }].concat(_distinctProcesses().map(function (pc) {
      return { value: pc, label: window.GwProcessName.name(pc) };
    }));
    return '<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:10px">' +
      gwSelect({ id: 'blStatusFilter', value: _filterStatus, options: statusOptions, attrs: gwAction.on('change', 'bl.setStatusFilter') }) +
      gwSelect({ id: 'blProcessFilter', value: _filterProcess, options: processOptions, attrs: gwAction.on('change', 'bl.setProcessFilter') }) +
      gwInput({ id: 'blKeywordFilter', type: 'text', value: _filterKeyword, placeholder: t('按生产批号筛选'), attrs: gwAction.on('input', 'bl.setKeyword') }) +
      (_hasActiveFilter() ? '<button class="gw-btn" ' + gwAction('bl.clearFilters') + '>' + escapeHtml(t('清除筛选')) + '</button>' : '') +
    '</div>';
  }

  function _limitNoticeHtml() {
    return '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-muted);margin-bottom:8px">' +
      escapeHtml(t('按最近开始时间排序，最多显示最近 {limit} 条生产批次；超出部分请缩小工艺范围或使用批号关键字筛选。', { limit: LIST_LIMIT })) +
    '</div>';
  }

  // ── 数值/时间格式化：数量走 formatQuantityValue，杜绝硬编码 toFixed(n) ────────
  function _countText(value) {
    var n = Number(value);
    if (!isFinite(n)) return t('未知');
    if (typeof window.formatQuantityValue === 'function') {
      return window.formatQuantityValue(n, null, { fallbackDecimals: 0, placeholder: t('未知') });
    }
    return String(Math.round(n));
  }

  function _timeRangeText(row) {
    var from = row.start_time || t('未设置');
    var to = row.end_time || t('进行中');
    return escapeHtml(String(from)) + ' ~ ' + escapeHtml(String(to));
  }

  function _lockText(row) {
    if (!row.locked_at) return t('未锁定');
    return t('{time} · {who}', { time: row.locked_at, who: row.locked_by || t('未知') });
  }

  // ── 行渲染 ───────────────────────────────────────────────────────────────
  function _rowHtml(row) {
    var expanded = _expandedId === row.id;
    var color = _statusColor(row.status);
    var head = '<tr' + (expanded ? ' style="background:var(--bg-secondary)"' : '') + '>' +
      '<td class="mono">' + escapeHtml(row.batch_no || row.id) + '</td>' +
      '<td class="mono">' + escapeHtml(window.GwProcessName.name(row.process_code) || '-') + '</td>' +
      '<td><span class="gw-tag" style="color:' + color + ';border-color:' + color + '">' + escapeHtml(_statusLabel(row.status)) + '</span></td>' +
      '<td class="mono">' + _timeRangeText(row) + '</td>' +
      '<td class="mono-num">' + escapeHtml(_countText(row.material_count)) + '</td>' +
      '<td class="mono-num">' + escapeHtml(_countText(row.window_count)) + '</td>' +
      '<td>' + escapeHtml(row.data_quality_grade || t('尚无评估')) + '</td>' +
      '<td class="mono">' + escapeHtml(_lockText(row)) + '</td>' +
      '<td><button class="gw-btn" ' + gwAction('bl.toggleDetail', row.id) + '>' + escapeHtml(expanded ? t('收起') : t('详情')) + '</button></td>' +
    '</tr>';
    if (!expanded) return head;
    return head + '<tr><td colspan="9" style="background:var(--bg-secondary);padding:10px 12px">' + _detailPanelHtml(row) + '</td></tr>';
  }

  // ── 详情面板：card() 六区证据摘要，无裸 JSON ─────────────────────────────
  /** 取批次卡并缓存；展开详情与创建任务两条入口都必须经它（J46）。 */
  function _ensureCard(batchId) {
    if (_cardCache[batchId]) return;
    _cardLoading = batchId;
    window.api.batchLineage.card(batchId).then(function (r) {
      _cardLoading = null;
      if (r && r.ok && r.data) _cardCache[batchId] = r.data;
      if (_expandedId === batchId) _paint();
    }).catch(function () {
      _cardLoading = null;
      if (_expandedId === batchId) _paint();
    });
  }

  function _detailPanelHtml(row) {
    if (_cardLoading === row.id) {
      return '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('正在读取批次证据…')) + '</div>';
    }
    var card = _cardCache[row.id];
    if (!card) {
      return '<div style="font-size:calc(12px*var(--font-scale));color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(t('读取批次证据失败，请重新展开重试。')) + '</div>';
    }
    var materials = card.materials || [];
    var windows = card.process_windows || [];
    var labs = card.lab_evidence || [];
    var events = (card.quality_events || []);
    var unresolvedEvents = events.filter(function (e) { return !e.resolved; });
    var quality = card.quality;

    var summary = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:6px;font-size:calc(12px*var(--font-scale));margin-bottom:8px">' +
      _detailRow(t('原料批'), t('{n} 条', { n: materials.length })) +
      _detailRow(t('过程时间窗'), t('{n} 个', { n: windows.length })) +
      _detailRow(t('化验血缘'), t('{n} 条', { n: labs.length })) +
      _detailRow(t('质量等级'), quality ? (quality.grade || t('尚无评估')) : t('尚无评估')) +
      _detailRow(t('质量门结论'), quality ? (quality.gate_status || t('未知')) : t('未知')) +
      _detailRow(t('未解决质量事件'), t('{n} 条', { n: unresolvedEvents.length })) +
    '</div>';

    var canContinue = row.status !== 'confirmed';
    var continueSlot = '';
    if (canContinue) {
      var isOpen = _continueId === row.id;
      continueSlot = '<div style="margin-top:8px">' +
        '<button class="gw-btn primary" ' + gwAction('bl.continue', row.id) + '>' + escapeHtml(isOpen ? t('收起继续处理') : t('继续处理')) + '</button>' +
        '</div>' +
        (isOpen ? '<div id="blContinueSlot-' + escapeHtml(String(row.id)) + '" data-bl-continue-slot="1" style="margin-top:8px"></div>' : '');
    }

    var taskSlot = '';
    if (row.status === 'confirmed') {
      var taskOpen = _taskComposer && _taskComposer.batchId === row.id;
      taskSlot = '<div style="margin-top:8px"><button class="gw-btn primary" ' +
        gwAction('bl.createTask', row.id) + ((taskOpen && _taskComposer.busy) ? ' disabled' : '') + '>' +
        escapeHtml(taskOpen ? t('收起任务创建') : t('创建分析任务')) + '</button></div>' +
        (taskOpen ? _taskComposerHtml() : '');
    }
    return summary + continueSlot + taskSlot;
  }

  function _taskComposerHtml() {
    var state = _taskComposer;
    if (!state) return '';
    if (state.loading) return '<div style="margin-top:8px;font-size:calc(12px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('正在生成任务创建摘要…')) + '</div>';
    if (state.error) return '<div style="margin-top:8px;color:var(--danger,var(--color-legacy-dc2626));font-size:calc(12px*var(--font-scale))">' + escapeHtml(state.error) + '</div>';
    if (state.result) {
      var r = state.result;
      return '<div class="data-panel" style="margin-top:8px;padding:10px 12px"><div style="font-weight:600;margin-bottom:6px">' +
        escapeHtml(t('任务已创建：{code}', { code: r.task_code || ('#' + r.task_id) })) + '</div><div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);margin-bottom:8px">' +
        escapeHtml(r.reused ? t('已复用该生产批次此前创建的同用途任务，未重复写入上下文或血缘。') : t('任务上下文和来源血缘已按所选生产批次写入。')) +
        '</div><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="gw-btn primary" ' + gwAction('bl.openCreatedTask', r.task_id) + '>' + escapeHtml(t('打开任务')) + '</button><button class="gw-btn" ' + gwAction('bl.stayPipeline') + '>' + escapeHtml(t('留在流水线')) + '</button><button class="gw-btn" ' + gwAction('bl.viewBatchCard', state.batchId) + '>' + escapeHtml(t('查看批次卡')) + '</button></div></div>';
    }
    var p = state.preview;
    if (!p) return '';
    // Q-129：提交失败后重画时回填已选责任人、执行人与已填内容，不回到初值
    var form = state.form || null;
    var userOptions = function(placeholder, selectedId) {
      return '<option value="">' + escapeHtml(t(placeholder)) + '</option>' +
        (state.users || []).map(function(user) {
          var label = [
            user.display_name || user.username || ('#' + user.id),
            user.username && user.display_name ? [' (', user.username, ')'].join('') : ''
          ].join('');
          return '<option value="' + escapeHtml(String(user.id)) + '"' + (selectedId && String(user.id) === selectedId ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
        }).join('');
    };
    return '<div class="data-panel" style="margin-top:8px;padding:10px 12px"><div style="font-weight:600;margin-bottom:8px">' + escapeHtml(t('创建前摘要')) + '</div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:6px;margin-bottom:10px;font-size:calc(12px*var(--font-scale))">' +
      _detailRow(t('生产批号'), p.batch_no || p.production_batch_id) + _detailRow(t('工艺'), window.GwProcessName.name(p.process_code)) + _detailRow(t('数据质量等级'), p.data_quality_grade || t('尚无评估')) +
      _detailRow(t('选定过程时间窗'), String(p.window_start) + ' ~ ' + String(p.window_end)) + _detailRow(t('字段数'), t('{n} 个', { n: p.field_count })) + _detailRow(t('来源文件回执数'), t('{n} 个', { n: (p.source_import_batches || []).length })) +
      '</div><div style="display:grid;grid-template-columns:repeat(2,minmax(180px,1fr));gap:8px;margin-bottom:8px"><label style="font-size:calc(12px*var(--font-scale))">' + escapeHtml(t('责任人 ★')) + '<select id="blTaskResponsible" class="gw-select" style="display:block;width:100%;margin-top:4px">' + userOptions('请选择责任人', form && form.responsible) + '</select></label><label style="font-size:calc(12px*var(--font-scale))">' + escapeHtml(t('执行人 ★')) + '<select id="blTaskExecutor" class="gw-select" style="display:block;width:100%;margin-top:4px">' + userOptions('请选择执行人', form && form.executor) + '</select></label></div><label style="display:block;margin-bottom:6px;font-size:calc(12px*var(--font-scale))">' + escapeHtml(t('任务名称')) + '<input id="blTaskName" class="gw-input" maxlength="200" value="' + escapeHtml(form ? form.name : (p.default_task_name || '')) + '" style="display:block;width:100%;margin-top:4px"></label><label style="display:block;margin-bottom:8px;font-size:calc(12px*var(--font-scale))">' + escapeHtml(t('目标摘要')) + '<textarea id="blTaskTarget" class="gw-input" maxlength="4000" style="display:block;width:100%;min-height:64px;margin-top:4px">' + escapeHtml(form ? form.target : (p.default_target_summary || '')) + '</textarea></label><button class="gw-btn primary" ' + gwAction('bl.submitTask', state.batchId) + (state.busy ? ' disabled' : '') + '>' + escapeHtml(state.busy ? t('正在创建任务…') : t('确认创建任务')) + '</button></div>';
  }

  function _openTaskComposer(batchId) {
    if (_taskComposer && _taskComposer.batchId === batchId) { _taskComposer = null; _paint(); return; }
    // Q-130：任务表单画在列表对应行里；批次不在当前列表（只取最近一批）时点了会毫无反应，必须明说
    if (!_rawRows.some(function (row) { return row.id === batchId; })) {
      showToast(t('该生产批次不在当前列表范围内（列表只显示最近的一批），请缩小工艺范围或清除筛选后再试。'), 'warning');
      return;
    }
    _expandedId = batchId;
    _taskComposer = { batchId: batchId, loading: true, preview: null, users: [], error: '', result: null, busy: false };
    _paint();
    // V6.7 J46：任务创建表单画在**批次详情面板内部**，而详情面板拿不到批次卡就整段
    // 早退成「读取批次证据失败，请重新展开重试。」。此前只有 bl.toggleDetail 会去取卡，
    // 从流水线「创建分析任务」（ps.openTaskComposer → 本函数）进来的那条路径没取，
    // 于是点完只看到那句错误，表单根本不出现——**首客建不出任何分析任务**。
    _ensureCard(batchId);
    Promise.all([
      window.api.task.previewFromProductionBatch({ batch_id: batchId }),
      window.api.batchLineage.listAssignableUsers(batchId)
    ]).then(function (results) {
      if (!_taskComposer || _taskComposer.batchId !== batchId) return;
      _taskComposer.loading = false;
      var preview = results[0];
      var users = results[1];
      if (!preview || !preview.ok || !preview.data) _taskComposer.error = gwApiErr(preview, t('读取任务创建摘要失败'));
      else if (!users || !users.ok || !Array.isArray(users.data) || !users.data.length) _taskComposer.error = gwApiErr(users, t('读取可分派人员失败'));
      else {
        _taskComposer.preview = preview.data;
        _taskComposer.users = users.data;
      }
      _paint();
    }).catch(function () {
      if (!_taskComposer || _taskComposer.batchId !== batchId) return;
      _taskComposer.loading = false;
      _taskComposer.error = t('读取任务创建摘要失败');
      _paint();
    });
  }

  function _detailRow(k, v) {
    return '<div style="display:flex;gap:6px;min-width:0"><span style="color:var(--text-muted);flex-shrink:0">' + escapeHtml(k) + '</span>' +
      '<span class="mono" style="color:var(--text-secondary)">' + escapeHtml(v == null || v === '' ? '-' : String(v)) + '</span></div>';
  }

  // ── 绘制 ─────────────────────────────────────────────────────────────────
  function _paint() {
    if (!_container) return;
    if (_loadFailed) { _container.innerHTML = _loadFailedHtml(); return; }
    if (!_rawRows.length) { _container.innerHTML = _limitNoticeHtml() + _emptyNoDataHtml(); return; }
    var filtered = _filteredRows();
    var body = _filterBarHtml() + _limitNoticeHtml();
    if (!filtered.length) {
      body += _emptyFilteredHtml();
      _container.innerHTML = '<div class="data-panel" style="padding:12px 14px">' + body + '</div>';
      return;
    }
    var rows = filtered.map(_rowHtml).join('');
    body += '<div class="table-wrapper"><table class="gw-table"><thead><tr>' +
      '<th>' + escapeHtml(t('生产批号')) + '</th>' +
      '<th>' + escapeHtml(t('工艺')) + '</th>' +
      '<th>' + escapeHtml(t('状态')) + '</th>' +
      '<th>' + escapeHtml(t('时间范围')) + '</th>' +
      '<th>' + escapeHtml(t('原料批数')) + '</th>' +
      '<th>' + escapeHtml(t('过程窗数')) + '</th>' +
      '<th>' + escapeHtml(t('质量等级')) + '</th>' +
      '<th>' + escapeHtml(t('锁定信息')) + '</th>' +
      '<th></th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>';
    _container.innerHTML = '<div class="data-panel" style="padding:12px 14px">' + body + '</div>';
    if (_expandedId != null && _continueId === _expandedId) _mountContinue(_expandedId);
  }

  function _mountContinue(batchId) {
    var slot = document.getElementById('blContinueSlot-' + String(batchId));
    if (!slot || !window.GwBatchAssembly || typeof window.GwBatchAssembly.render !== 'function') return;
    window.GwBatchAssembly.render(slot, { batchId: batchId });
  }

  // ── 动作 ─────────────────────────────────────────────────────────────────
  gwRegisterActions({
    'bl.reload': function () { _reload(); },

    'bl.setStatusFilter': function (el) {
      _filterStatus = el && el.value ? el.value : 'ALL';
      _paint();
    },

    'bl.setProcessFilter': function (el) {
      _filterProcess = el && el.value ? el.value : 'ALL';
      _paint();
    },

    'bl.setKeyword': function (el) {
      _filterKeyword = el ? String(el.value || '') : '';
      // 输入法组合输入中不重画（重画会换掉输入框、打断组合）；组合结束的 input 事件会再次进来
      var ev = window.event;
      if (ev && ev.isComposing) return;
      var caret = el && typeof el.selectionStart === 'number' ? el.selectionStart : null;
      _paint();
      // Q-129：整表重画会换掉输入框，必须把焦点和光标放回去
      var again = document.getElementById('blKeywordFilter');
      if (again) {
        again.focus();
        if (caret !== null && typeof again.setSelectionRange === 'function') again.setSelectionRange(caret, caret);
      }
    },

    'bl.clearFilters': function () {
      _filterStatus = 'ALL';
      _filterProcess = 'ALL';
      _filterKeyword = '';
      _paint();
    },

    'bl.toggleDetail': function (batchId) {
      if (_expandedId === batchId) {
        _expandedId = null;
        _continueId = null;
        _paint();
        return;
      }
      _expandedId = batchId;
      _continueId = null;
      _paint();
      _ensureCard(batchId);
    },

    'bl.continue': function (batchId) {
      _continueId = (_continueId === batchId) ? null : batchId;
      _paint();
    },

    'bl.createTask': function (batchId) { _openTaskComposer(batchId); },

    'bl.submitTask': function (batchId) {
      if (!_taskComposer || _taskComposer.batchId !== batchId || !_taskComposer.preview || _taskComposer.busy) return;
      var nameEl = document.getElementById('blTaskName');
      var targetEl = document.getElementById('blTaskTarget');
      var responsibleUserId = parseInt(String((document.getElementById('blTaskResponsible') || {}).value || ''), 10);
      var executorUserId = parseInt(String((document.getElementById('blTaskExecutor') || {}).value || ''), 10);
      var taskName = nameEl ? String(nameEl.value || '').trim() : '';
      var targetSummary = targetEl ? String(targetEl.value || '').trim() : '';
      if (!taskName || taskName.length > 200 || targetSummary.length > 4000) { showToast(t('任务名称或目标摘要不符合长度要求'), 'error'); return; }
      if (!Number.isInteger(responsibleUserId) || responsibleUserId <= 0 ||
          !Number.isInteger(executorUserId) || executorUserId <= 0) {
        showToast(t('请选择有效的责任人和执行人'), 'error'); return;
      }
      _taskComposer.form = { responsible: String(responsibleUserId), executor: String(executorUserId), name: taskName, target: targetSummary };
      _taskComposer.busy = true;
      _paint();
      var idempotencyKey = 'pipeline-task-' + String(batchId) + '-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      window.api.task.createFromProductionBatch({ batch_id: batchId, task_name: taskName, target_summary: targetSummary, responsible_user_id: responsibleUserId, executor_user_id: executorUserId, idempotency_key: idempotencyKey }).then(function (r) {
        if (!_taskComposer || _taskComposer.batchId !== batchId) return;
        _taskComposer.busy = false;
        if (!r || !r.ok || !r.data) { showToast(gwApiErr(r, t('从生产批次创建任务失败')), 'error'); _paint(); return; }
        _taskComposer.result = r.data;
        _paint();
      }).catch(function () {
        if (!_taskComposer || _taskComposer.batchId !== batchId) return;
        _taskComposer.busy = false;
        showToast(t('从生产批次创建任务失败'), 'error');
        _paint();
      });
    },

    'bl.openCreatedTask': function (taskId) { currentEditTaskId = Number(taskId); switchPage('page-task-data-editor'); },
    'bl.stayPipeline': function () { _taskComposer = null; _paint(); },
    'bl.viewBatchCard': function (batchId) { _taskComposer = null; _expandedId = batchId; _paint(); },
  });

  window.GwBatchList = {
    render: render,
    isEmbedded: isEmbedded,
    openTaskComposer: _openTaskComposer,
  };
})();
