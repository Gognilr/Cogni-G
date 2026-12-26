
function renderTaskFileConflicts(summary) {
  if (!summary || !summary.count) return '';
  var rows = (summary.details || []).map(function (row) {
    return '<tr><td>' + escapeHtml(row.field_name || window.t('未命名参数')) + '</td><td>' + escapeHtml(row.sampled_at) + '</td>' +
      '<td>' + escapeHtml(formatQuantity(row.field_code, row.existing_value, { appendUnit: true })) + '<br>' + escapeHtml(row.existing_file_name) + '</td>' +
      '<td>' + escapeHtml(formatQuantity(row.field_code, row.incoming_value, { appendUnit: true })) + '<br>' + escapeHtml(row.incoming_file_name) + '</td></tr>';
  }).join('');
  return '<div class="gw-card" role="status" style="border-color:var(--warning);margin-bottom:12px">' +
    '<strong>' + escapeHtml(window.t('本任务用到 {n} 个有冲突的读数。', { n: summary.count })) + '</strong>' +
    '<p>' + escapeHtml(window.t('冲突读数采用已确定的规范值，双方原值与来源保存在证据中。')) + '</p>' +
    '<details><summary>' + escapeHtml(window.t('查看冲突读数和来源')) + '</summary><div class="table-wrap"><table class="data-table"><thead><tr>' +
    '<th>' + escapeHtml(window.t('参数')) + '</th><th>' + escapeHtml(window.t('采样时间')) + '</th><th>' + escapeHtml(window.t('采用值及来源')) + '</th><th>' + escapeHtml(window.t('另一值及来源')) + '</th></tr></thead><tbody>' + rows + '</tbody></table></div></details></div>';
}
// ============================================================
// 分析任务中心 — 依赖: app.js 核心工具函数
// ============================================================

// 分析任务中心只显示「分析阶段」状态的任务
// D3：result_generated 移出本列表——结果一生成即归「决策分析中心」（DECISION_TASK_STATUSES），
// 避免同一任务在分析任务中心与决策中心双现（#10）。result_generated 仍由决策中心收口处置。
var ANALYSIS_TASK_STATUSES = [
  'draft', 'ready_for_review', 'calling_model',
  'awaiting_offline_result', 'analysis_failed',
];

// S1-5：状态筛选里的「全部阶段」哨兵值（不限状态；默认「全部分析阶段」仍只列分析阶段）
var TASK_FILTER_ALL_STAGES = '__all_stages__';

// S1-5：任务当前在哪一页处理（列表里显示并可点击跳转）。分析阶段就在本页；结果生成后归决策分析，
// 决策定稿以后归反馈与验证。
var _taskMiniLoopExpanded = true; // 默认展开最小闭环 / 本地报告引导台
function taskStagePage(status) {
  if (ANALYSIS_TASK_STATUSES.indexOf(status) >= 0) return { key: 'analysis', label: '分析任务', pageId: 'page-task-center' };
  if (status === 'result_generated' || status === 'awaiting_expert_decision') return { key: 'decision', label: '决策分析', pageId: 'page-decision-center' };
  return { key: 'feedback', label: '反馈与验证', pageId: 'page-feedback-center' };
}
window.taskStagePage = taskStagePage;

var _taskReadSeq = 0;
function _taskFilterBar() {
  // ── 过滤栏 ──
  return '<div class="filters">' +
    '<input class="gw-input" style="width:180px" placeholder="' + t('搜索任务名/编码...') + '" ' +
      'id="tlKeyword" value="' + escapeHtml(taskListFilter.keyword) + '" ' +
      gwAction.on('input', 'task.filterKeywordInput') + ' />' +
    '<select class="gw-select" style="width:130px" id="tlType" ' +
      gwAction.on('change', 'task.filterTypeChange') + '>' +
      '<option value="">' + t('全部类型') + '</option>' +
      // 任务类型选项由 app.js 权威 taskTypeLabels 生成（单一事实来源），不再本地硬编码，杜绝漂移
      Object.keys(taskTypeLabels).map(function(k){
        return '<option value="' + k + '"' + (taskListFilter.task_type===k?' selected':'') + '>' + t(taskTypeLabels[k]) + '</option>';
      }).join('') +
    '</select>' +
    '<select class="gw-select" style="width:150px" id="tlStatus" ' +
      gwAction.on('change', 'task.filterStatusChange') + '>' +
      '<option value="">' + t('全部分析阶段') + '</option>' +
      '<option value="' + TASK_FILTER_ALL_STAGES + '"' + (taskListFilter.task_status===TASK_FILTER_ALL_STAGES?' selected':'') + '>' + t('全部阶段') + '</option>' +
      '<option value="draft"' + (taskListFilter.task_status==='draft'?' selected':'') + '>' + t('草稿') + '</option>' +
      '<option value="ready_for_review"' + (taskListFilter.task_status==='ready_for_review'?' selected':'') + '>' + t('待分析') + '</option>' +
      '<option value="calling_model"' + (taskListFilter.task_status==='calling_model'?' selected':'') + '>' + t('调用中') + '</option>' +
      '<option value="awaiting_offline_result"' + (taskListFilter.task_status==='awaiting_offline_result'?' selected':'') + '>' + t('等待离线结果') + '</option>' +
      '<option value="analysis_failed"' + (taskListFilter.task_status==='analysis_failed'?' selected':'') + '>' + t('分析失败') + '</option>' +
    '</select>' +
    // 驾驶舱阶段跳入时的当前阶段标签（可点 ✕ 清除，回到默认分析阶段视图）
    (taskListFilter.stageLabel
      ? '<span class="gw-tag tag-draft" style="display:inline-flex;align-items:center;gap:6px">' +
          t('阶段：') + escapeHtml(taskListFilter.stageLabel) +
          '<span style="cursor:pointer;font-weight:700" title="' + t('清除阶段筛选') + '" ' +
          gwAction('task.clearStageFilter') + '>✕</span>' +
        '</span>'
      : '') +
    '<span class="text-sm text-gray-400">' + t('共 {n} 条', { n: taskListFilter.total }) + '</span>' +
    '<button class="gw-btn-outline" style="padding:6px 12px;font-size:calc(12px * var(--font-scale))" ' + gwAction('task.resetFilter') + '>' + t('重置') + '</button>' +
  '</div>';
}

function _showTaskFilterShell() {
  var el = getPageContentEl();
  if (el) el.insertAdjacentHTML('afterbegin', _taskFilterBar());
}

async function renderTaskCenter() {
  if (currentPage !== 'page-task-center') return;
  var visit = _pageVisit;
  var request = ++_taskReadSeq;
  function current() {
    return request === _taskReadSeq && _isPageVisit(visit) && el === getPageContentEl();
  }
  if (!_isPageVisit(visit) || !visit.ready) return;
  clearTimeout(_taskFilterTimer);
  var el = getPageContentEl();
  if (!el) return;

  // ── 工艺名映射（process_code → process_name），容错空映射 ──
  var _processMap = {};
  try {
    var _pr = await window.api.graph.listProcesses();
    var _procs = (_pr && _pr.ok && Array.isArray(_pr.data)) ? _pr.data : (Array.isArray(_pr) ? _pr : []);
    _procs.forEach(function(p) { if (p.process_code) _processMap[p.process_code] = p.process_name || p.process_code; });
  } catch (e) { /* 工艺列表加载失败，工艺列显示 process_code */ }

  if (!current()) return;
  // ── 活跃任务 ──
  if (!el.querySelector('.filters')) showSkeleton(el, 6);
  var offset = (taskListFilter.page - 1) * taskListFilter.pageSize;
  try {
    var listParams = {
      keyword: taskListFilter.keyword || undefined,
      task_type: taskListFilter.task_type || undefined,
      limit: taskListFilter.pageSize,
      offset: offset,
    };
    // 优先级：阶段多状态过滤（驾驶舱跳入，如「分析中」=调用中+分析失败）> 单状态下拉 > 默认分析阶段。
    if (taskListFilter.task_statuses && taskListFilter.task_statuses.length) {
      listParams.task_statuses = taskListFilter.task_statuses;
    } else if (taskListFilter.task_status === TASK_FILTER_ALL_STAGES) {
      // S1-5：「全部阶段」——不限状态（回收站里的任务本来就不在活跃列表内）
    } else if (taskListFilter.task_status) {
      listParams.task_status = taskListFilter.task_status;
    } else {
      listParams.task_statuses = ANALYSIS_TASK_STATUSES;
    }
    var result = await window.api.task.list(listParams);
    if (!current()) return;
    taskListData = result && result.tasks ? result.tasks : (Array.isArray(result) ? result : []);
    taskListFilter.total = result && result.total != null ? result.total : taskListData.length;
  } catch (e) {
    if (!current()) return;
    taskListData = [];
    taskListFilter.total = 0;
  }

  var filterBar = _taskFilterBar();
  var stageBar = (typeof window.cgRenderStageBar === 'function') ? window.cgRenderStageBar('analysis') : '';
  var html = '<div class="page-container flex-col h-full">' +
    stageBar +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' +
    '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;justify-content:space-between">' +
    filterBar +
    '<div style="display:flex;align-items:center;gap:8px">' +
    '<button class="gw-btn-outline" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('task.goRecycleBin') + '>' +
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/></svg>' +
    t('任务回收站') + '</button>' +
    '<button class="gw-btn-outline cg-btn-spotlight" ' + gwAction('task.toggleMiniLoop') + '>' + t('最小闭环 / 本地报告') + '</button>' +
    '<button class="gw-btn primary" ' + gwAction('task.showCreateModal') + '>' + t('+ 创建任务') + '</button>' +
    '</div>' +
  '</div>' +
  '<div id="taskMiniLoopHost" style="display:none;max-height:48vh;overflow:auto;flex-shrink:0;border-bottom:1px solid var(--border)"></div>';

  if (taskListData.length === 0) {
    html += '<div class="table-wrapper flex-1 overflow-auto">' + gwEmpty({ icon: 'list', title: t('暂无匹配的分析任务') }) + '</div>';
  } else {
    html += '<div class="table-wrapper flex-1 overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>' + t('任务编码') + '</th><th>' + t('任务名称') + '</th><th>' + t('类型') + '</th><th>' + t('所属工艺') + '</th><th>' + t('状态') + '</th><th>' + t('所在页面') + '</th><th>' + t('运行模式') + '</th><th>' + t('保密级别') + '</th><th>' + t('创建人') + '</th><th>' + t('创建时间') + '</th><th>' + t('操作') + '</th>' +
      '</tr></thead><tbody>';
    taskListData.forEach(function(t) {
      var statusTag = taskStatusTags[t.task_status] || 'tag-draft';
      var statusLabel = window.t(taskStatusLabels[t.task_status] || t.task_status);
      var typeLabel = window.t(taskTypeLabels[t.task_type] || t.task_type);
      var confTag = t.confidentiality_level === 'core' ? 'tag-core' : (t.confidentiality_level === 'sensitive' ? 'tag-sensitive' : 'tag-normal');
      var confLabel = t.confidentiality_level === 'core' ? window.t('核心') : (t.confidentiality_level === 'sensitive' ? window.t('敏感') : window.t('普通'));
      var confTagClass = t.confidentiality_level === 'core' ? 'tag-danger' : (t.confidentiality_level === 'sensitive' ? 'tag-warning' : 'tag-draft');

      // 运行模式标签
      var routingMode = t.forced_routing_policy || t.routing_mode || 'cloud_only';
      var routingLabel = routingMode === 'cloud_only' ? icon('upload',{size:12}) + ' ' + window.t('云端脱敏') : (routingMode === 'local_only' ? icon('settings',{size:12}) + ' ' + window.t('本地原始') : icon('refresh',{size:12}) + ' ' + window.t('混合路由'));
      var routingTagClass = routingMode === 'cloud_only' ? 'tag-cloud' : (routingMode === 'local_only' ? 'tag-local' : 'tag-hybrid');
      // 2026-06-09：任务级锁定标记——锁定的策略不受全局开关影响
      var routingLockTitle = escapeHtml(routingMode) + (t.forced_routing_policy ? window.t('（已锁定为 {policy}，不受全局设置影响）', { policy: escapeHtml(t.forced_routing_policy) }) : window.t('（跟随全局默认）'));
      var routingLockBadge = t.forced_routing_policy ? ' ' + icon('lock',{size:11}) : '';

      html += '<tr>' +
        '<td class="mono text-xs">' + escapeHtml(t.task_code) + '</td>' +
        '<td>' + escapeHtml(t.task_name) + (window.gwDemoBadge ? ' ' + window.gwDemoBadge(t) : '') + '</td>' +
        '<td><span class="gw-tag tag-success"><span class="dot"></span>' + escapeHtml(typeLabel) + '</span></td>' +
        '<td>' + escapeHtml(_processMap[t.process_code] || t.process_code || '—') + '</td>' +
        '<td><span class="gw-tag ' + statusTag + '"><span class="dot"></span>' + escapeHtml(statusLabel) + '</span></td>' +
        '<td>' + (function() {
          var stage = taskStagePage(t.task_status);
          // 本页内的任务只显示所在页面名；其余可点击直达
          return stage.key === 'analysis'
            ? '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(window.t(stage.label)) + '</span>'
            : '<a href="#" style="font-size:calc(12px * var(--font-scale))" ' + gwAction('task.gotoStagePage', t.id, stage.key) + '>' + escapeHtml(window.t(stage.label)) + ' →</a>';
        })() + '</td>' +
        '<td><span class="gw-tag ' + routingTagClass + '" title="' + routingLockTitle + '"><span class="dot"></span>' + routingLabel + routingLockBadge + '</span></td>' +
        '<td><span class="gw-tag ' + confTagClass + '"><span class="dot"></span>' + escapeHtml(confLabel) + '</span></td>' +
        '<td>' + escapeHtml(t.creator_name) + '</td>' +
        '<td class="mono text-xs">' + formatUtcDate(t.created_at) + '</td>' +
        '<td style="white-space:nowrap">' + (function(){
          var tid = t.id; var st = t.task_status; var tcode = t.task_code;
          var primary = '';
          // S1-2：草稿行主按钮是「开始分析」——未就绪时它自己会带人去编辑器并列出缺项；录入/修改数据放进「⋯」菜单
          if (st === 'draft') primary = '<button class="gw-btn primary" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.startAnalysis', tid) + '>' + window.t('开始分析') + '</button>';
          else if (st === 'ready_for_review') {
            // S1-2：与草稿行同一个「开始分析」入口（本地路由时它会转到本地分析确认；需要选模型/离线导出的走「⋯」菜单）
            primary = '<button class="gw-btn primary" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.startAnalysis', tid) + '>' + window.t('开始分析') + '</button>';
          }
          else if (st === 'calling_model') primary = '<span class="gw-tag tag-calling"><span class="dot"></span>' + window.t('调用中…') + '</span>';
          else if (st === 'awaiting_offline_result') primary = '<button class="gw-btn primary" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.showReceiveOfflineResultModal', tid) + '>' + window.t('导入结果') + '</button>';
          else if (st === 'analysis_failed') {
            const reason = t.interruption_reason === 'PREVIOUS_RUN_INTERRUPTED' ? window.t('上次运行中断，请重新分析。')
              : t.interruption_reason === 'MODEL_CALL_STALLED' ? window.t('分析长时间没有进展，请重新分析。') : '';
            primary = (reason ? '<span class="text-xs">' + escapeHtml(reason) + '</span> ' : '') + '<button class="gw-btn danger" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction(t.forced_routing_policy === 'local_only' ? 'task.startAnalysis' : 'task.retryCallModel', tid) + '>' + window.t('重新分析') + '</button>';
          }
          else if (st === 'result_generated' || st === 'awaiting_expert_decision') primary = '<button class="gw-btn primary" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.openExpertDecision', tid) + '>' + window.t('专家决策') + '</button>';
          else if (st === 'decision_finalized') primary = '<button class="gw-btn" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.showFeedbackModal', tid) + '>' + window.t('填写反馈') + '</button>';
          else if (st === 'awaiting_feedback') primary = '<button class="gw-btn" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.showFeedbackModal', tid) + '>' + window.t('填写反馈') + '</button>';
          else if (st === 'feedback_completed') primary = '<button class="gw-btn primary" style="font-size:calc(12px * var(--font-scale));padding:5px 10px;display:inline-flex;align-items:center;gap:6px" ' + gwAction('task.archiveTask', tid) + '>' + icon('archive',{size:12}) + window.t('直接归档') + '</button>';
          else if (st === 'reviewing') primary = '<button class="gw-btn" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.openReviewModal', tid) + '>' + window.t('生成复盘报告') + '</button>';
          else if (st === 'review_completed') primary = '<button class="gw-btn" style="font-size:calc(12px * var(--font-scale));padding:5px 10px;display:inline-flex;align-items:center;gap:6px" ' + gwAction('task.archiveTask', tid) + '>' + icon('archive',{size:12}) + window.t('归档') + '</button>';
          var menuItems = '<div class="task-dropdown-item" ' + gwAction('task.menuViewDetail', tid) + '>' + window.t('详情') + '</div>' +
            (st === 'analysis_failed' && t.forced_routing_policy === 'local_only' ? '<div class="task-dropdown-item" tabindex="0" role="menuitem" ' + gwAction('task.resetToReviewConfirm', tid) + '>' + window.t('重新审核') + '</div>' : '') +
            (st === 'draft' || st === 'ready_for_review' ? '<div class="task-dropdown-item" tabindex="0" role="menuitem" ' + gwAction('task.openDataEditor', tid) + '>' + window.t('录入/修改数据') + '</div>' : '') +
            (st === 'ready_for_review' ? '<div class="task-dropdown-item" tabindex="0" role="menuitem" ' + gwAction('task.openDesensPreview', tid) + '>' + window.t('调整脱敏策略') + '</div>' +
              '<div class="task-dropdown-item" tabindex="0" role="menuitem" ' + gwAction('task.chooseOutboundMethod', tid) + '>' + window.t('选择模型与发送方式') + '</div>' : '') +
            (t.task_type === 'scale_up_deduction' ? '' : '<div class="task-dropdown-item" ' + gwAction('task.menuCloneTask', tid) + '>' + window.t('复制任务设置') + '</div>') +
            ((typeof window.moduleEnabled !== 'function' || window.moduleEnabled('economics'))
              ? '<div class="task-dropdown-item" ' + gwAction('task.menuOpenEconCalc', tid) + '>' + window.t('经济核算') + '</div>' : '') +
            (st !== 'draft' ? '<div class="task-dropdown-item" ' + gwAction('task.menuOpenContextView', tid) + '>' + window.t('上下文预览') + '</div>' : '') +
            (st === 'feedback_completed' ? '<div class="task-dropdown-item" id="tsr-' + tid + '" style="display:flex;align-items:center;gap:6px" ' + gwAction('task.menuStartReview', tid) + ' title="' + window.t('案例复盘为可选项，建议仅对值得记录/复用的典型案例发起') + '">' + icon('search',{size:12}) + window.t('发起复盘（可选）') + '</div>' : '') +
            (['review_completed','archived'].indexOf(st) >= 0 ? '<div class="task-dropdown-item" style="display:flex;align-items:center;gap:6px" ' + gwAction('task.menuOpenTaskReport', tid) + '>' + icon('chart',{size:12}) + window.t('查看报告') + '</div>' : '') +
            (st !== 'archived' ? '<div class="task-dropdown-item" ' + gwAction('task.menuSoftArchive', tid, tcode) + ' title="' + window.t('移入回收站，数据完整保留，可随时恢复') + '">' + window.t('移入回收站') + '</div>' : '') +
            '<div class="task-dropdown-item danger" style="display:flex;align-items:center;gap:6px" ' + gwAction('task.menuConfirmDelete', tid, tcode, t.task_name) + '>' + icon('trash',{size:12}) + window.t('彻底删除') + '</div>';
          return (primary ? primary + ' ' : '') +
            '<div class="task-action-menu">' +
              '<button class="btn-more" ' + gwAction('task.toggleMenu', tid) + ' title="' + window.t('更多操作') + '">⋯</button>' +
              '<div class="task-dropdown" id="tm-' + tid + '" style="display:none">' + menuItems + '</div>' +
            '</div>';
        })() +
        '</td></tr>';
    });
    html += '</tbody></table></div>';

    // ── 分页控件 ──
    var totalPages = Math.max(1, Math.ceil(taskListFilter.total / taskListFilter.pageSize));
    var paginationHtml = '<div class="pagination p-4 border-t" style="justify-content:flex-end">' +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('第 {p} / {n} 页', { p: taskListFilter.page, n: totalPages }) + '</span>' +
      '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (taskListFilter.page <= 1 ? 'disabled' : gwAction('task.pagePrev')) + '>' + t('上一页') + '</button>' +
      '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (taskListFilter.page >= totalPages ? 'disabled' : gwAction('task.pageNext')) + '>' + t('下一页') + '</button>' +
      '<select class="gw-select" style="width:auto;min-width:120px;height:34px;font-size:calc(11px * var(--font-scale))" ' + gwAction.on('change', 'task.pageSizeChange') + '>' +
        [10, 20, 50].map(function(n) { return '<option value="' + n + '"' + (taskListFilter.pageSize===n?' selected':'') + '>' + t('{n} 条/页', { n: n }) + '</option>'; }).join('') +
      '</select>' +
    '</div>';
    html += paginationHtml;
  }

  html += '</div></div>';
  el.innerHTML = html;
  if (_taskMiniLoopExpanded && window.TaskMiniLoopPanel) {
    var mlHost = document.getElementById('taskMiniLoopHost');
    if (mlHost) {
      mlHost.style.display = 'block';
      window.TaskMiniLoopPanel.mount(mlHost, {
        onClose: function () { _taskMiniLoopExpanded = false; mlHost.style.display = 'none'; },
      });
    }
  }
}

// 各任务类型的说明与字段提示
var _taskTypeGuide = {
  target_achievement: {
    desc: '已知当前工况，目标是让某项产品指标达到设定值，AI给出操作建议。',
    targetLabel: '达成目标 ★',
    targetPlaceholder: '要达成什么？如：将产品收率从当前85%提升至90%以上',
    constraintLabel: '当前状态与瓶颈',
    constraintPlaceholder: '当前工况、限制条件，如：催化剂已运行2000小时，反应温度偏高，受装置约束不能超185℃'
  },
  current_optimization: {
    desc: '当前生产运行正常，希望在满足约束前提下进一步挖潜降耗、提质增效。',
    targetLabel: '优化方向 ★',
    targetPlaceholder: '想优化什么？如：在保证纯度≥99%的前提下降低原料A的单耗',
    constraintLabel: '固定约束（不可调整的条件）',
    constraintPlaceholder: '哪些参数绝对不能动？如：3号反应器温度不超180℃；日产量不低于当前值'
  },
  raw_material_reverse: {
    desc: '工艺条件已确定，目标产品质量已知，反推需要什么规格的原料。',
    targetLabel: '目标产品规格 ★',
    targetPlaceholder: '要生产什么质量的产品？如：纯度≥99.5%，水分≤0.05%，色度≤10',
    constraintLabel: '已固定的工艺条件',
    constraintPlaceholder: '不变的工艺参数，如：反应温度160℃，停留时间4h，催化剂用量0.3%'
  },
  process_reverse: {
    desc: '原料规格已确定，目标产品质量已知，反推应该采用什么工艺参数。',
    targetLabel: '目标产品规格 ★',
    targetPlaceholder: '要生产什么质量的产品？如：纯度≥99.5%，黏度18-22 mPa·s',
    constraintLabel: '固定原料条件',
    constraintPlaceholder: '原料已知规格，如：A料纯度99.2%，B料含水0.08%，配比固定3:1'
  },
  review_diagnosis: {
    desc: '针对某次异常或生产波动，输入历史数据让AI诊断原因并给出改进建议。',
    targetLabel: '问题描述 ★',
    targetPlaceholder: '出现了什么问题？如：2026-05-20下午产品出现黄变，收率下降约3%，持续约4小时',
    constraintLabel: '背景与时间范围',
    constraintPlaceholder: '相关背景，如：事发前2天换了一批新原料；该班次进行了设备清洗；气温骤降'
  },
};
// E2/T2-3：经济模块已下线（默认关）时这三类元数据条件化——枚举定义/CHECK 约束原样未动
// （§2.9 ①⑨）；未命中时 _buildTaskTypeFields 回退 target_achievement 引导文案。
if (typeof window === 'undefined' || typeof window.moduleEnabled !== 'function' || window.moduleEnabled('economics')) {
  // V4.0 C2 · 价值优化三类（经济目标，落在经济效益推演中心做定量核算/寻优；此处仅收集意图）
  _taskTypeGuide.profit_max = {
    desc: '在满足质量与安全约束前提下，以毛利最大化为目标寻找操作方案（经济定量核算在经济效益推演中心）。',
    targetLabel: '利润目标 ★',
    targetPlaceholder: '想提升什么？如：在保证纯度≥99%前提下最大化本装置综合毛利',
    constraintLabel: '固定约束（不可调整的条件）',
    constraintPlaceholder: '哪些参数绝对不能动？如：产品纯度≥99%；日产量不低于当前值；温度不超185℃'
  };
  _taskTypeGuide.energy_min = {
    desc: '在保证产量与质量前提下，以综合能耗最小化为目标寻找操作方案。',
    targetLabel: '降耗目标 ★',
    targetPlaceholder: '想降低哪类能耗？如：在维持收率的前提下降低蒸汽与电力综合单耗',
    constraintLabel: '固定约束（不可调整的条件）',
    constraintPlaceholder: '不可牺牲的指标，如：收率不低于88%；产品合格率100%'
  };
  _taskTypeGuide.cost_min = {
    desc: '在满足质量与产量约束前提下，以单位成本最低为目标寻找操作方案。',
    targetLabel: '降本目标 ★',
    targetPlaceholder: '想降低哪部分成本？如：在保证质量前提下降低单位产品的原料+能耗成本',
    constraintLabel: '固定约束（不可调整的条件）',
    constraintPlaceholder: '不可突破的边界，如：产品指标须达标；关键原料替代须经审批'
  };
}

function _buildTaskTypeFields(type) {
  var g = _taskTypeGuide[type] || _taskTypeGuide.target_achievement;
  return '<div class="form-group" style="margin-bottom:8px;padding:8px 10px;background:var(--bg-secondary);border-radius:6px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' +
    icon('bulb',{size:13}) + ' ' + t(g.desc) +
  '</div>' +
  '<div class="form-group"><label class="form-label">' + t(g.targetLabel) + '</label>' +
    '<textarea class="form-textarea" id="ctTarget" rows="2" placeholder="' + escapeHtml(t(g.targetPlaceholder)) + '"></textarea>' +
  '</div>' +
  '<div class="form-group"><label class="form-label">' + t(g.constraintLabel) + ' <span style="color:var(--text-secondary);font-size:calc(11px * var(--font-scale))">（' + t('选填') + '）</span></label>' +
    '<textarea class="form-textarea" id="ctConstraint" rows="2" placeholder="' + escapeHtml(t(g.constraintPlaceholder)) + '"></textarea>' +
  '</div>';
}

function _ctReadPathDraft(draft) {
  ['ctTarget', 'ctConstraint'].forEach(function(id) {
    var field = document.getElementById(id);
    if (field) draft[id] = field.value;
  });
  return draft;
}

function _ctRestorePathDraft(draft) {
  ['ctTarget', 'ctConstraint'].forEach(function(id) {
    var field = document.getElementById(id);
    if (field) field.value = draft[id] || '';
  });
}

window.updateCreateTaskTypeFields = function(type) {
  var el = document.getElementById('ctTypeFields');
  if (!el || !_ctForm()) return;
  var draft = _ctReadPathDraft(Object.create(null));
  el.innerHTML = _buildTaskTypeFields(type);
  _ctRestorePathDraft(draft);
};

// 保密级别与运行模式两个字段完全独立，不互相联动（用户自主决策路由策略）
// _ctSyncRoutingHint 已移除

// 草稿只属于这次弹窗，关闭即随 DOM 释放；不把周期、人员或输入放进全局缓存。
var _ctOpenRequest = 0;

function _ctContext() {
  var user = typeof currentUserInfo !== 'undefined' ? currentUserInfo : null;
  return { user: user, id: user && user.id, page: typeof currentPage !== 'undefined' ? currentPage : null };
}

function _ctIsCurrent(ctx) {
  var now = _ctContext();
  return ctx.user === now.user && ctx.id === now.id && ctx.page === now.page;
}

function _ctForm() {
  var section = document.getElementById('ctPathSection');
  var draft = section && section._ctDraft;
  if (!draft) return null;
  var dialog = document.getElementById('globalModal');
  if (dialog && dialog.classList.contains('closing')) return null;
  if (!_ctIsCurrent(draft.context)) {
    delete section._ctDraft;
    closeModal();
    return null;
  }
  return draft;
}

function _ctAttach(section, mode, path, batches, context) {
  section._ctDraft = {
    context: context, mode: mode, path: path, batches: batches,
    fields: Object.create(null), scope: '', revision: 0, ready: true,
    submitting: false, cycleRequest: 0, assigneeRequest: 0
  };
  return section._ctDraft;
}

function _ctSameForm(draft) {
  var section = document.getElementById('ctPathSection');
  return section && section._ctDraft === draft && _ctForm() === draft;
}

function _ctFields(draft) {
  if (!draft.fields[draft.scope]) draft.fields[draft.scope] = Object.create(null);
  return draft.fields[draft.scope];
}

// 绑定过工艺的内容不跨工艺回填。手工模式尚未指定工艺的内容只在第一次选工艺时随表单绑定。
function _ctMoveScope(draft, code) {
  if (draft.scope === code) return;
  _ctReadPathDraft(_ctFields(draft));
  if (!draft.scope && code && !draft.fields[code]) {
    draft.fields[code] = draft.fields[''];
    delete draft.fields[''];
  }
  draft.scope = code;
  _ctRestorePathDraft(_ctFields(draft));
}

function _ctBatchScope(draft, batchId) {
  var batch = draft.batches.find(function(row) { return String(row.id) === batchId; });
  return batch && batch.process_code || ('@batch:' + batchId);
}

function _ctAssigneeOptions(users, placeholder) {
  return '<option value="">' + escapeHtml(t(placeholder)) + '</option>' +
    (Array.isArray(users) ? users : []).map(function(user) {
      var label = [
        user.display_name || user.username || ('#' + user.id),
        user.username && user.display_name ? [' (', user.username, ')'].join('') : ''
      ].join('');
      return '<option value="' + escapeHtml(String(user.id)) + '">' + escapeHtml(label) + '</option>';
    }).join('');
}

window.updateProductionBatchAssignees = async function(selectEl) {
  var draft = _ctForm();
  var responsible = document.getElementById('ctResponsibleUser');
  var executor = document.getElementById('ctExecutorUser');
  if (!draft || draft.submitting || !selectEl || selectEl !== document.getElementById('ctProductionBatch') ||
      !responsible || !executor) return;
  var batchId = selectEl.value;
  var request = ++draft.assigneeRequest;
  _ctMoveScope(draft, _ctBatchScope(draft, batchId));
  var currentBatch = function() {
    return _ctSameForm(draft) && request === draft.assigneeRequest &&
      document.getElementById('ctProductionBatch') === selectEl && selectEl.value === batchId;
  };
  responsible.disabled = executor.disabled = true;
  responsible.innerHTML = _ctAssigneeOptions([], '请选择责任人');
  executor.innerHTML = _ctAssigneeOptions([], '请选择执行人');
  if (!batchId) return;
  try {
    var result = await window.api.batchLineage.listAssignableUsers(batchId);
    if (!currentBatch()) return;
    if (!result || result.ok !== true || !Array.isArray(result.data)) throw new Error();
    responsible.innerHTML = _ctAssigneeOptions(result.data, '请选择责任人');
    executor.innerHTML = _ctAssigneeOptions(result.data, '请选择执行人');
    responsible.disabled = executor.disabled = false;
  } catch (e) {
    if (!currentBatch()) return;
    responsible.innerHTML = executor.innerHTML = _ctAssigneeOptions([], '读取可分派人员失败');
  }
};

// U4（TC64-TASK-CREATE）：两条创建路径此前是两个不同弹窗——标题不同、字段顺序不同、
// 生产批次路径缺任务类型/保密级别/运行模式三项（production-batch-task-service.ts 硬编码写死），
// 且切换路径会触发 showModal→closeModal 整体销毁重建 <dialog>，已填字段全部丢失。
// 现改为单一骨架：公共字段（创建方式/任务名称/任务类型/保密级别/运行模式）与路径专属区
// （#ctPathSection）分离，切换路径只重渲染专属区，不销毁重建、不丢公共字段已填值。
function _ctSetCreateBusy(draft) {
  var button = document.getElementById('ctCreateSubmit');
  if (button) button.disabled = draft.submitting || !draft.ready || !!draft.loadingCycle;
}

async function _ctFetchConfirmedBatches() {
  try {
    var res = await window.api.batchLineage.list();
    var batches = res && res.ok && Array.isArray(res.data) ? res.data : [];
    return batches.filter(function(batch) { return batch && batch.status === 'confirmed'; });
  } catch (e) { return []; }
}

function _ctBuildCommonFieldsHtml(path, runtimeMode, defaults, batches) {
  defaults = defaults || {};
  var type = defaults.type || 'target_achievement';
  var conf = defaults.conf || 'normal';
  var routing = defaults.routing || '';
  var unavailableProductionBatch = runtimeMode === 'PRODUCTION' && Array.isArray(batches) && batches.length === 0;
  var pathSwitchHtml = runtimeMode === 'DEVELOPMENT'
    ? '<div class="form-group"><label class="form-label">' + t('创建方式') + '</label>' +
      '<select class="form-select" id="ctCreationPath" ' + gwAction.on('change', 'task.creationPathChange') + '>' +
        '<option value="research"' + (path === 'research' ? ' selected' : '') + '>' + t('创建研发任务') + '</option>' +
        '<option value="production_batch"' + (path === 'production_batch' ? ' selected' : '') + '>' + t('从生产批次创建') + '</option>' +
      '</select>' +
      '<div style="margin-top:4px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('研发任务未绑定生产批次，属于非生产证据，不能作为正式生产批次事实使用；生产批次路径的过程窗、字段和来源血缘由批次事实自动灌入。')) + '</div>' +
    '</div>'
    : runtimeMode === 'PRODUCTION'
      ? '<div class="form-group"><label class="form-label">' + t('创建方式') + '</label>' +
        '<select class="form-select" id="ctCreationPath" ' + gwAction.on('change', 'task.creationPathChange') + '>' +
        '<option value="file_source"' + (path === 'file_source' ? ' selected' : '') + '>' + t('新建任务（导入或录入数据）') + '</option>' +
          '<option value="production_batch"' + (path === 'production_batch' ? ' selected' : '') + (unavailableProductionBatch ? ' disabled' : '') + '>' + t('从生产批次创建') + '</option>' +
        '</select>' +
        '<div style="margin-top:4px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('创建空任务后，可选择工艺并导入文件或手工录入；导入文件会记录文件级血缘。已确认批次路径仍会自动装配批次上下文。')) + '</div>' +
      '</div>'
      : '';
  return pathSwitchHtml +
    '<div class="form-group"><label class="form-label">' + t('任务名称 ★') + '</label><input class="form-input" id="ctName" maxlength="200" placeholder="' + escapeHtml(t('简洁描述本次分析的主题，如：5月反应炉收率异常诊断')) + '"></div>' +
    '<div class="form-row">' +
      '<div class="form-group">' +
        '<label class="form-label">' + t('任务类型 ★') + '</label>' +
        '<select class="form-select" id="ctType" ' + gwAction.on('change', 'task.typeSelectChange') + '>' +
          '<option value="target_achievement"' + (type === 'target_achievement' ? ' selected' : '') + '>' + t('目标达成 — 已知现状，求操作方案') + '</option>' +
          '<option value="current_optimization"' + (type === 'current_optimization' ? ' selected' : '') + '>' + t('当前优化 — 满足约束前提下挖潜') + '</option>' +
          '<option value="raw_material_reverse"' + (type === 'raw_material_reverse' ? ' selected' : '') + '>' + t('原料反推 — 已知工艺，求原料规格') + '</option>' +
          '<option value="process_reverse"' + (type === 'process_reverse' ? ' selected' : '') + '>' + t('工艺反推 — 已知原料，求工艺参数') + '</option>' +
          '<option value="review_diagnosis"' + (type === 'review_diagnosis' ? ' selected' : '') + '>' + t('复盘诊断 — 历史异常原因分析') + '</option>' +
          // E2/T2-3：经济模块已下线（默认关）时任务创建下拉不再提供这三个价值优化类型（主入口）
          ((typeof window.moduleEnabled !== 'function' || window.moduleEnabled('economics'))
            ? '<option value="profit_max"' + (type === 'profit_max' ? ' selected' : '') + '>' + t('利润最大化 — 满足约束下毛利最优') + '</option>' +
              '<option value="energy_min"' + (type === 'energy_min' ? ' selected' : '') + '>' + t('能耗最小化 — 保产保质下降耗') + '</option>' +
              '<option value="cost_min"' + (type === 'cost_min' ? ' selected' : '') + '>' + t('成本最低化 — 达标前提下降本') + '</option>'
            : '') +
        '</select>' +
      '</div>' +
      '<div class="form-group">' +
        '<label class="form-label">' + t('保密级别') + '</label>' +
        '<select class="form-select" id="ctConf">' +
          '<option value="normal"' + (conf === 'normal' ? ' selected' : '') + '>' + t('普通') + '</option>' +
          '<option value="sensitive"' + (conf === 'sensitive' ? ' selected' : '') + '>' + t('敏感') + '</option>' +
          '<option value="core"' + (conf === 'core' ? ' selected' : '') + '>' + t('核心') + '</option>' +
        '</select>' +
      '</div>' +
    '</div>' +
    '<div class="form-group">' +
      '<label class="form-label">' + t('运行模式（数据外发路径）') + '</label>' +
      '<select class="form-select" id="ctRouting">' +
        '<option value=""' + (!routing ? ' selected' : '') + '>' + t('跟随全局默认（设置中心可调）') + '</option>' +
        '<option value="cloud_only"' + (routing === 'cloud_only' ? ' selected' : '') + '>' + t('锁定为纯云端') + '</option>' +
        '<option value="local_only"' + (routing === 'local_only' ? ' selected' : '') + '>' + t('锁定为纯本地（断网可用，数据不出网）') + '</option>' +
        '<option value="hybrid"' + (routing === 'hybrid' ? ' selected' : '') + '>' + t('锁定为混合路由（本地优先，必要时升级云端）') + '</option>' +
      '</select>' +
      '<div style="margin-top:4px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' +
        t('不锁定则跟随「系统设置」的全局路由配置；锁定后此任务的外发路径不受全局开关影响。') +
      '</div>' +
    '</div>';
}

// 生产批次路径专属区：批次/责任人/执行人/目标摘要。
async function _ctBuildProductionSectionHtml(confirmedBatches, savedId) {
  var selected = confirmedBatches.find(function(row) { return String(row.id) === savedId; }) || confirmedBatches[0];
  var users = [];
  if (selected) {
    try {
      var result = await window.api.batchLineage.listAssignableUsers(String(selected.id));
      if (result && result.ok === true && Array.isArray(result.data)) users = result.data;
    } catch (e) { /* 不沿用旧批次的人员。 */ }
  }
  var batchOptions = confirmedBatches.map(function(batch) {
    var label = (batch.batch_no || batch.id) + ' · ' + (batch.process_code || t('未标注工艺'));
    return '<option value="' + escapeHtml(String(batch.id)) + '"' + (batch === selected ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
  }).join('');
  return '<div class="form-group"><label class="form-label">' + t('已确认生产批次 ★') + '</label><select class="form-select" id="ctProductionBatch" ' + gwAction.on('change', 'task.productionBatchChange') + '>' + batchOptions + '</select></div>' +
    '<div class="form-row"><div class="form-group"><label class="form-label">' + t('责任人 ★') + '</label><select class="form-select" id="ctResponsibleUser">' + _ctAssigneeOptions(users, '请选择责任人') + '</select></div>' +
    '<div class="form-group"><label class="form-label">' + t('执行人 ★') + '</label><select class="form-select" id="ctExecutorUser">' + _ctAssigneeOptions(users, '请选择执行人') + '</select></div></div>' +
    '<div class="form-group"><label class="form-label">' + t('目标摘要') + '（' + t('选填，留空按批次生成') + '）</label><textarea class="form-textarea" id="ctTarget" rows="3" placeholder="' + escapeHtml(t('可补充本次分析目标；过程窗、字段和来源血缘将由批次事实自动灌入。')) + '"></textarea></div>' +
    '<div class="form-group" style="margin-bottom:0;padding:8px 10px;background:var(--bg-secondary);border-radius:6px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' +
      escapeHtml(t('将按所选已确认生产批次创建任务，任务类型/保密级别/运行模式默认沿用上方设置，可按需调整；过程窗、字段和来源血缘由批次事实自动灌入。')) + '</div>';
}

// 研发任务尚未选择工艺：不展示全库周期，也不从周期反推任务工艺。
function _ctBuildResearchSectionHtml(defaultType) {
  return '<div id="ctTypeFields">' + _buildTaskTypeFields(defaultType) + '</div>';
}

function _ctTaskCycleSelectorHtml() {
  return '<div class="form-row">' +
    '<div class="form-group"><label class="form-label" for="ctCycle">' + t('关联周期（可选）') + '</label>' +
    '<select class="form-select" id="ctCycle" disabled ' + gwAction.on('change', 'task.cycleSelectChange') + '>' +
    '<option value="">' + t('不关联') + '</option></select>' +
    '<div id="ctCycleStatus" class="text-muted ui-mt-4" role="status">' + t('请先选择工艺') + '</div></div>' +
    '<div class="form-group"><label class="form-label" for="ctCyclePhaseHours">' + t('周期内时长 (h)') + '</label>' +
    '<input class="form-input" id="ctCyclePhaseHours" type="number" min="0" step="0.01" disabled placeholder="' +
    escapeHtml(t('选择周期后自动计算，可编辑')) + '"></div></div>';
}

async function _ctRefreshTaskCycleOptions(saved) {
  var draft = _ctForm();
  var process = document.getElementById('ctProcessCode');
  var select = document.getElementById('ctCycle');
  var phase = document.getElementById('ctCyclePhaseHours');
  var status = document.getElementById('ctCycleStatus');
  if (!draft || draft.submitting || !process || !select || !phase || !status) return;
  var processCode = process.value.trim();
  _ctMoveScope(draft, processCode);
  var request = ++draft.cycleRequest;
  draft.cycleIds = new Set();
  draft.loadingCycle = !!processCode;
  _ctSetCreateBusy(draft);
  var current = function() {
    return _ctSameForm(draft) && request === draft.cycleRequest && processCode === process.value.trim() &&
      document.getElementById('ctProcessCode') === process && document.getElementById('ctCycle') === select;
  };
  select.disabled = true;
  select.innerHTML = '<option value="">' + t('不关联') + '</option>';
  phase.value = '';
  phase.disabled = true;
  status.textContent = processCode ? t('正在加载…') : t('请先选择工艺');
  if (!processCode) return;
  try {
    var r = await window.api.cycle.listInProgress(processCode);
    if (!current()) return;
    if (!r || r.ok !== true || !Array.isArray(r.data)) throw new Error(t('无法读取所选工艺的操作周期'));
    var options = r.data.filter(function(c) {
      return c && Number.isSafeInteger(c.cycle_id) && c.cycle_id > 0 &&
        (c.process_code == null || c.process_code === processCode) && c.ended_at == null;
    });
    if (options.length !== r.data.length) throw new Error();
    options.forEach(function(c) {
      var opt = document.createElement('option');
      opt.value = String(c.cycle_id);
      opt.setAttribute('data-started', c.started_at || '');
      var nodeLabel = (c.node_name || c.node_id) + (c.node_code ? ' (' + c.node_code + ')' : '');
      var hours = isoHoursDiff(c.started_at, null);
      var hoursLabel = hours != null ? (' · ' + t('已运行 {h} 小时', { h: hours })) : '';
      opt.textContent = nodeLabel + ' · ' + cycleTypeLabel(c.cycle_type) + ' #' + (c.cycle_no == null ? '—' : c.cycle_no) + hoursLabel;
      select.appendChild(opt);
      draft.cycleIds.add(opt.value);
    });
    select.disabled = !options.length;
    status.textContent = options.length ? '' : t('所选工艺暂无可关联的进行中周期');
    if (saved && saved.processCode === processCode && saved.id) {
      if (draft.cycleIds.has(saved.id)) {
        select.value = saved.id;
        updateCreateTaskCycleHours(select);
        phase.value = saved.hours;
      } else {
        status.textContent = t('所选周期不可用，请按工艺重新选择或不关联');
      }
    }
  } catch (e) {
    if (!current()) return;
    status.textContent = t('无法读取所选工艺的操作周期');
  } finally {
    if (current()) {
      draft.loadingCycle = false;
      _ctSetCreateBusy(draft);
    }
  }
}

// 正式模式文件来源路径：工艺必须从当前账号可见的注册工艺中选择，其他字段沿用普通任务表单。
async function _ctBuildFileSourceSectionHtml(defaultType) {
  var processes = [];
  try {
    var processRes = await window.api.graph.listProcesses();
    if (processRes && processRes.ok && Array.isArray(processRes.data)) processes = processRes.data;
  } catch (e) { /* 后端仍会校验工艺与授权；读取失败时保留空选择并阻止提交。 */ }
  var processOptions = processes.map(function(process) {
    var label = (process.process_name || process.process_code) + ' · ' + process.process_code;
    return '<option value="' + escapeHtml(process.process_code) + '">' + escapeHtml(label) + '</option>';
  }).join('');
  var processHtml = '<div class="form-group"><label class="form-label">' + t('工艺 ★') + '</label>' +
    '<select class="form-select" id="ctProcessCode" ' + gwAction.on('change', 'task.processCycleScopeChange') + '><option value="">' + escapeHtml(t('请选择工艺')) + '</option>' + processOptions + '</select>' +
    (processes.length ? '' : '<div style="margin-top:4px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('当前账号没有可用工艺，请联系管理员配置工艺或访问范围。')) + '</div>') +
    '</div>';
  return processHtml + _ctTaskCycleSelectorHtml() + _ctBuildResearchSectionHtml(defaultType);
}

window.showCreateTaskModal = async function(requestedPath) {
  var request = ++_ctOpenRequest;
  var context = _ctContext();
  var modal = document.getElementById('globalModal');
  var current = function() {
    var active = document.getElementById('globalModal');
    return request === _ctOpenRequest && _ctIsCurrent(context) && (!active || active === modal);
  };
  // T2：这里的运行模式只决定表单分流；服务端 taskRepository 仍会按真实运行模式
  // fail-closed，不能把 renderer 的状态当作生产权限依据。
  var runtimeMode = null;
  try {
    var runtimeRes = await window.api.runtime.getMode();
    var resolvedMode = runtimeRes && runtimeRes.ok && runtimeRes.data && runtimeRes.data.mode;
    if (resolvedMode === 'DEVELOPMENT' || resolvedMode === 'PRODUCTION') runtimeMode = resolvedMode;
  } catch (e) { /* 下方统一按无法确认模式处理。 */ }
  // 模式读取失败或返回未知值时，renderer 也必须 fail-closed：不能假定 DEVELOPMENT
  // 而展示研发任务入口，否则生产部署会短暂暴露一条最终才由后端拒绝的误导路径。
  if (!current()) return;
  if (!runtimeMode) {
    var modeBlockedBody = '<div class="empty-state"><div class="empty-state-title">' + escapeHtml(t('无法确认当前数据模式')) + '</div>' +
      '<div class="empty-state-desc">' + escapeHtml(t('为避免把研发任务误作生产证据，当前已暂停新建任务。请重试读取运行模式。')) + '</div></div>';
    var modeBlockedFooter = '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('task.retryCreateModal') + '>' + t('重试') + '</button>';
    showModal(t('创建分析任务'), modeBlockedBody, modeBlockedFooter);
    return;
  }
  var batches = null;
  var creationPath = runtimeMode === 'PRODUCTION'
    ? (requestedPath === 'production_batch' ? 'production_batch' : 'file_source')
    : (requestedPath === 'production_batch' ? 'production_batch' : 'research');
  if (runtimeMode === 'PRODUCTION' || creationPath === 'production_batch') {
    batches = await _ctFetchConfirmedBatches();
    if (!current()) return;
    if (creationPath === 'production_batch' && runtimeMode === 'PRODUCTION' && !batches.length) {
      var blockedBody = '<div class="empty-state"><div class="empty-state-title">' + escapeHtml(t('当前授权范围内暂无可用的已确认生产批次')) + '</div>' +
        '<div class="empty-state-desc">' + escapeHtml(t('你仍可先新建空任务，选择工艺后导入文件或手工录入；如需使用已确认批次，请联系管理员核对工艺授权或任务分派。')) + '</div></div>';
      var blockedFooter = '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
        '<button class="btn btn-primary" ' + gwAction('task.createFileSourceTask') + '>' + t('新建任务（导入或录入数据）') + '</button>';
      showModal(t('创建分析任务'), blockedBody, blockedFooter);
      return;
    }
  }
  var defaults = creationPath === 'production_batch'
    ? { type: 'current_optimization', conf: 'normal', routing: '' }
    : { type: 'target_achievement', conf: 'normal', routing: '' };
  var commonHtml = _ctBuildCommonFieldsHtml(creationPath, runtimeMode, defaults, batches);
  var sectionHtml = creationPath === 'production_batch'
    ? await _ctBuildProductionSectionHtml(batches)
    : creationPath === 'file_source'
      ? await _ctBuildFileSourceSectionHtml(defaults.type)
      : await _ctBuildResearchSectionHtml(defaults.type);
  if (!current()) return;
  var footer = '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" id="ctCreateSubmit" ' + gwAction('task.createTask') + '>' + t('创建并进入录入') + '</button>';
  // modal-form-compact：创建任务表单字号比全局表单小一档（用户反馈窄弹窗里偏大）
  // 问题#13：任务类型下拉项文案较长（如「目标达成 — 已知现状，求操作方案」），
  // 700px 窄弹窗里两列布局会把下拉文字截断，故用 wide=true（960px）让任务类型完整显示。
  // #ctPathSection 固定 min-height：两条路径字段行数不同，切换时高度骤变会「消抖」为闪烁感。
  showModal(t('创建分析任务'), '<div class="modal-form-compact">' + commonHtml + '<div id="ctPathSection" style="min-height:260px">' + sectionHtml + '</div></div>', footer, true);
  var section = document.getElementById('ctPathSection');
  if (section) {
    var draft = _ctAttach(section, runtimeMode, creationPath, batches, context);
    var batch = document.getElementById('ctProductionBatch');
    if (batch) draft.scope = _ctBatchScope(draft, batch.value);
  }
};

// U4：切换创建方式时只重渲染 #ctPathSection，不调用 showModal/closeModal——
// 不销毁重建 <dialog>，公共字段（任务名称/任务类型/保密级别/运行模式）原样保留。
window.switchCreateTaskPath = async function(path) {
  var section = document.getElementById('ctPathSection');
  var draft = _ctForm();
  if (!draft || draft.submitting) return;
  var manual = draft.mode === 'PRODUCTION' ? 'file_source' : 'research';
  if (path !== manual && path !== 'production_batch') return;
  _ctReadPathDraft(_ctFields(draft));
  var priorBatch = document.getElementById('ctProductionBatch');
  if (priorBatch) {
    draft.batchId = priorBatch.value;
    draft.people = ['ctResponsibleUser', 'ctExecutorUser'].map(function(id) {
      var user = document.getElementById(id);
      return user && !user.disabled ? user.value : '';
    });
  }
  var priorProcess = document.getElementById('ctProcessCode');
  var priorCycle = document.getElementById('ctCycle');
  var priorHours = document.getElementById('ctCyclePhaseHours');
  if (priorProcess && priorCycle && priorHours) {
    draft.fileCycle = { processCode: priorProcess.value, id: priorCycle.value, hours: priorHours.value };
  }
  var revision = ++draft.revision;
  draft.cycleRequest++;
  draft.loadingCycle = false;
  draft.path = path;
  draft.ready = false;
  var showingThisPath = function() {
    var pathSelect = document.getElementById('ctCreationPath');
    return draft.revision === revision && _ctSameForm(draft) &&
      (!pathSelect || pathSelect.value === path);
  };
  var typeEl = document.getElementById('ctType');
  var currentType = typeEl ? typeEl.value : 'target_achievement';
  section.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + t('正在加载…') + '</p></div>';
  _ctSetCreateBusy(draft);
  try {
    var html;
    if (path === 'production_batch') {
      var batches = draft.batches || await _ctFetchConfirmedBatches();
      if (!showingThisPath()) return;
      draft.batches = batches;
      html = draft.mode === 'PRODUCTION' && !batches.length
        ? '<div class="empty-state"><div class="empty-state-title">' + escapeHtml(t('当前授权范围内暂无可用的已确认生产批次')) + '</div>' +
          '<div class="empty-state-desc">' + escapeHtml(t('你仍可先新建空任务，选择工艺后导入文件或手工录入；如需使用已确认批次，请联系管理员核对工艺授权或任务分派。')) + '</div>' +
          '<button class="btn btn-primary" ' + gwAction('task.returnToFileDraft') + '>' + t('新建任务（导入或录入数据）') + '</button></div>'
        : await _ctBuildProductionSectionHtml(batches, draft.batchId);
    } else if (path === 'file_source') {
      html = await _ctBuildFileSourceSectionHtml(currentType);
    } else {
      html = await _ctBuildResearchSectionHtml(currentType);
    }
    if (!showingThisPath()) return;
    section.innerHTML = html;
    // 等待数据期间可能切换任务类型；按当前类型展示标签，随后恢复同一草稿内容。
    if (path !== 'production_batch' && typeEl && typeEl.value !== currentType) updateCreateTaskTypeFields(typeEl.value);
    var batch = document.getElementById('ctProductionBatch');
    var fileProcess = document.getElementById('ctProcessCode');
    if (batch) {
      draft.scope = _ctBatchScope(draft, batch.value);
      if (draft.batchId === batch.value && draft.people) {
        ['ctResponsibleUser', 'ctExecutorUser'].forEach(function(id, i) {
          var control = document.getElementById(id);
          if (control && Array.from(control.options).some(function(o) { return o.value === draft.people[i]; })) {
            control.value = draft.people[i];
          }
        });
      }
    } else if (fileProcess) {
      if (draft.fileCycle) fileProcess.value = draft.fileCycle.processCode;
      draft.scope = fileProcess.value.trim();
    } else if (path === 'research') {
      draft.scope = '';
    }
    _ctRestorePathDraft(_ctFields(draft));
    draft.ready = !!document.getElementById('ctTarget');
    if (fileProcess && draft.fileCycle) await _ctRefreshTaskCycleOptions(draft.fileCycle);
  } catch (e) {
    if (!showingThisPath()) return;
    section.innerHTML = '<div class="empty-state"><div class="empty-state-desc">' + escapeHtml(t('加载失败：') + (e.message || '')) + '</div></div>';
  } finally {
    if (showingThisPath()) {
      _ctSetCreateBusy(draft);
    }
  }
};

// P0-A3：选择关联周期后自动估算"周期内时长"（按周期 started_at 到当前时刻），用户可编辑覆盖
window.updateCreateTaskCycleHours = function(selectEl) {
  var hoursInput = document.getElementById('ctCyclePhaseHours');
  if (!hoursInput || !selectEl || !_ctForm()) return;
  var opt = selectEl.options[selectEl.selectedIndex];
  var startedAt = opt ? opt.getAttribute('data-started') : '';
  hoursInput.disabled = !selectEl.value;
  if (!startedAt) { hoursInput.value = ''; return; }
  var hours = isoHoursDiff(startedAt, null);
  hoursInput.value = (hours != null) ? hours : '';
};

function _ctPositiveId(raw) {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return null;
  var id = parseInt(raw, 10);
  return Number.isSafeInteger(id) ? id : null;
}

window.createTask = async function() {
  var nameEl = document.getElementById('ctName');
  var draft = _ctForm();
  if (!nameEl || !draft || draft.submitting || !draft.ready || draft.loadingCycle) return false;
  draft.submitting = true;
  _ctSetCreateBusy(draft);
  var locked = ['ctName', 'ctCreationPath', 'ctType', 'ctProductionBatch', 'ctProcessCode', 'ctConf', 'ctRouting',
    'ctResponsibleUser', 'ctExecutorUser', 'ctTarget', 'ctConstraint', 'ctCycle', 'ctCyclePhaseHours']
    .map(function(id) { return document.getElementById(id); })
    .filter(function(el) { return el && !el.disabled; });
  try {
    // 先同步取数校验（含人员/周期是否可选），再锁住控件，直至收到创建回执。
    var pending = _ctSubmitCreateTask(nameEl, draft);
    locked.forEach(function(el) { el.disabled = true; });
    return await pending;
  } finally {
    draft.submitting = false;
    if (_ctSameForm(draft)) {
      locked.forEach(function(el) { el.disabled = false; });
      _ctSetCreateBusy(draft);
      if (draft.refreshCycle) {
        draft.refreshCycle = false;
        await _ctRefreshTaskCycleOptions();
      }
    }
  }
};

async function _ctSubmitCreateTask(nameEl, draft) {
  var name = nameEl.value.trim();
  var creationPathEl = document.getElementById('ctCreationPath');
  var creationPath = creationPathEl && creationPathEl.value;
  var productionBatchEl = document.getElementById('ctProductionBatch');
  var isProductionBatchTask = creationPath === 'production_batch';
  if (creationPath !== draft.path || isProductionBatchTask !== !!productionBatchEl ||
      (!isProductionBatchTask && creationPath !== (draft.mode === 'PRODUCTION' ? 'file_source' : 'research'))) {
    showToast(t('创建方式已变化，请重新选择'), 'error'); return;
  }
  var targetEl = document.getElementById('ctTarget');
  var target = targetEl ? targetEl.value.trim() : '';
  // U4：任务类型/保密级别/运行模式此前只在研发路径读取——生产批次路径的这三项服务端
  // 一律硬编码写死（当前优化/普通/跟随全局）。三项现已在两条路径共用同一组字段，
  // 这里提前统一读取，让生产批次路径也能把用户的选择真正带到 IPC 入参里。
  var commonTypeEl = document.getElementById('ctType');
  var commonConfEl = document.getElementById('ctConf');
  var commonRoutingEl = document.getElementById('ctRouting');
  var processCodeEl = document.getElementById('ctProcessCode');
  var processCode = processCodeEl ? processCodeEl.value.trim() : '';
  var commonType = commonTypeEl ? commonTypeEl.value : '';
  var commonConf = commonConfEl ? commonConfEl.value : '';
  var commonForcedRoutingPolicy = (commonRoutingEl && commonRoutingEl.value) ? commonRoutingEl.value : null;
  if (!name) {
    showToast(t('请填写任务名称'), 'error');
    return;
  }
  if (name.length > 200) {
    showToast(t('任务名称不超过 200 个字符（当前 {n}）', { n: name.length }), 'error');
    return;
  }
  if (isProductionBatchTask) {
    var productionBatchId = productionBatchEl ? productionBatchEl.value : '';
    if (!productionBatchId || !draft.batches || !draft.batches.some(function(b) { return String(b.id) === productionBatchId; }) ||
        draft.scope !== _ctBatchScope(draft, productionBatchId)) { showToast(t('请选择已确认生产批次'), 'error'); return; }
    if (target.length > 4000) {
      showToast(t('目标摘要不超过 4000 个字符（当前 {n}）', { n: target.length }), 'error'); return;
    }
    var responsibility = document.getElementById('ctResponsibleUser');
    var execution = document.getElementById('ctExecutorUser');
    var responsibleUserId = _ctPositiveId(responsibility && responsibility.value);
    var executorUserId = _ctPositiveId(execution && execution.value);
    if (!responsibleUserId || !executorUserId || responsibility.disabled || execution.disabled) {
      showToast(t('请选择有效的责任人和执行人'), 'error'); return;
    }
    try {
      var batchCreated = await window.api.task.createFromProductionBatch({
        batch_id: productionBatchId,
        task_name: name,
        target_summary: target || undefined,
        responsible_user_id: responsibleUserId,
        executor_user_id: executorUserId,
        task_type: commonType || undefined,
        confidentiality_level: commonConf || undefined,
        forced_routing_policy: commonForcedRoutingPolicy,
        idempotency_key: 'task-center-batch-' + Date.now() + '-' + Math.random().toString(36).slice(2)
      });
      if (!_ctSameForm(draft)) return;
      if (!batchCreated || batchCreated.ok !== true || !batchCreated.data ||
          !Number.isSafeInteger(batchCreated.data.task_id) || batchCreated.data.task_id <= 0) {
        showToast(t('从生产批次创建任务失败') + ': ' + gwApiErr(batchCreated, t('未知错误')), 'error');
        return;
      }
    } catch (e) {
      if (_ctSameForm(draft)) showToast(t('从生产批次创建任务失败') + ': ' + gwApiErr(e, t('未知错误')), 'error');
      return;
    }
    _ctCreated(draft, batchCreated.data.task_id, batchCreated.data.reused);
    return;
  }
  // U4：任务类型/保密级别/运行模式已在上方统一读取（两路径共用同一组字段）。
  var type = commonType;
  var conf = commonConf;
  var forcedRoutingPolicy = commonForcedRoutingPolicy;
  var constraint = document.getElementById('ctConstraint') ? document.getElementById('ctConstraint').value.trim() : '';
  // P0-A3：关联周期（可选区块不存在时两元素均为 null，cycle_id/cycle_phase_hours 落 NULL）
  var cycleEl = document.getElementById('ctCycle');
  var cycleId = null;
  var cyclePhaseHours = null;
  if (creationPath === 'file_source' && cycleEl && cycleEl.value) {
    cycleId = _ctPositiveId(cycleEl.value);
    if (!cycleId || cycleEl.disabled || !draft.cycleIds || !draft.cycleIds.has(cycleEl.value) || draft.scope !== processCode) {
      showToast(t('所选周期不可用，请按工艺重新选择或不关联'), 'error');
      return;
    }
    var hours = document.getElementById('ctCyclePhaseHours');
    var raw = hours && hours.value;
    if (!hours || hours.disabled || (hours.validity && hours.validity.badInput)) {
      showToast(t('周期内时长必须是非负数'), 'error');
      return;
    }
    if (raw !== '') {
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
        showToast(t('周期内时长必须是非负数'), 'error');
        return;
      }
      cyclePhaseHours = parseFloat(raw);
      if (cyclePhaseHours === 0 && /[1-9]/.test(raw.split(/[eE]/)[0])) {
        showToast(t('周期内时长过小，无法准确记录'), 'error');
        return;
      }
    }
  }
  if (cyclePhaseHours != null && (!Number.isFinite(cyclePhaseHours) || cyclePhaseHours < 0)) {
    showToast(t('周期内时长必须是非负数'), 'error');
    return;
  }
  if (!target) {
    showToast(t('请填写目标/描述'), 'error');
    return;
  }
  if (creationPath === 'file_source' && !processCode) {
    showToast(t('请选择工艺'), 'error');
    return;
  }
  if (creationPath === 'file_source' && processCode !== draft.scope) {
    showToast(t('请选择工艺'), 'error');
    return;
  }
  if (target.length > 1000) {
    showToast(t('目标摘要不超过 1000 个字符（当前 {n}）', { n: target.length }), 'error');
    return;
  }
  if (constraint && constraint.length > 500) {
    showToast(t('约束摘要不超过 500 个字符（当前 {n}）', { n: constraint.length }), 'error');
    return;
  }
  try {
    var created = await window.api.task.create({
      task_name: name,
      task_type: type,
      confidentiality_level: conf,
      creator_name: currentOperatorName,
      plant_code: null,
      target_summary: target,
      constraint_summary: constraint || null,
      task_source: 'manual_create',
      process_code: creationPath === 'file_source' ? processCode : undefined,
      forced_routing_policy: forcedRoutingPolicy,
      cycle_id: cycleId,
      cycle_phase_hours: cyclePhaseHours
    });
    if (!_ctSameForm(draft)) return;
    if (creationPath === 'file_source' && created &&
        (created.errorCode === 'ENTITY_ACCESS_DENIED' || created.errorCode === 'UNAUTHORIZED')) {
      // 权限已变：同步清空原候选并作废整个旧表单，不再向已拒绝的工艺发起读取。
      draft.ready = false;
      processCodeEl.value = '';
      if (cycleEl) {
        cycleEl.innerHTML = '<option value="">' + t('不关联') + '</option>';
        cycleEl.disabled = true;
      }
      var phase = document.getElementById('ctCyclePhaseHours');
      if (phase) { phase.value = ''; phase.disabled = true; }
      delete document.getElementById('ctPathSection')._ctDraft;
      showToast(gwApiErr(created, t('工艺权限已变更，请重新打开创建窗口')), 'error');
      closeModal();
      return;
    }
    if (created && created.errorCode === 'TASK_CYCLE_UNAVAILABLE') {
      showToast(t('所选周期不可用，请按工艺重新选择或不关联'), 'error');
      draft.refreshCycle = true;
      return;
    }
    if (!created || created.ok === false || created.errorCode || !Number.isSafeInteger(created.id) || created.id <= 0) {
      showToast(t('创建失败: ') + gwApiErr(created, t('未收到任务创建回执，请刷新任务列表核实后再试。')), 'error');
      return;
    }
  } catch (e) {
    if (_ctSameForm(draft)) showToast(t('创建失败: ') + gwApiErr(e, t('未知错误')), 'error');
    return;
  }
  _ctCreated(draft, created.id, false);
}

function _ctCreated(draft, taskId, reused) {
  draft.ready = false;
  closeModal();
  showToast(reused ? t('已打开同批次此前创建的任务') : t('任务创建成功，请录入数据'), 'success');
  currentEditTaskId = taskId;
  switchPage('page-task-data-editor');
}

function _ctTaskPredictionReceipt(r,taskId,processCode) {
  function tr(key){return escapeHtml(window.t(key));}
  function msg(key){return '<p class="meta-row">'+tr(key)+'</p>';}
  function value(n,code){
    if(typeof n!=='number'||!Number.isFinite(n))return '—';
    var shown=code&&typeof window.formatQuantity==='function'?window.formatQuantity(code,n,{fallbackDecimals:4,loadingPlaceholder:String(n)}):String(Number(n.toPrecision(6)));
    if(n!==0&&Number(shown)===0)shown=String(Number(n.toPrecision(6)));
    return escapeHtml(shown);
  }
  function range(a,code){return Array.isArray(a)&&a.length===2?value(a[0],code)+' … '+value(a[1],code):'—';}
  var html='<section class="five-part-section" data-ml-receipt><h4>'+tr('本任务留存的模型结果')+'</h4>';
  if(!r||r._reportUnavailable||r.ok===false)html+=msg('模型回执读取失败，不能据此判断有无结果。')+'<button class="btn btn-outline btn-sm" '+gwAction('task.menuViewDetail',taskId)+'>'+tr('重试')+'</button>';
  else if(r.schema!=='task_prediction_detail.v1'||r.task_id!==taskId)html+=msg('记录来源无法核实，不显示数值。');
  else if(r.state==='absent')html+=msg('本任务没有留存模型结果。');
  else if(r.state==='obsolete')html+=msg('此记录已失效，不作为本次任务的证据。');
  else if(r.state==='abstained')html+=msg('该次计算未提供可用的模型预测。');
  else if(r.state!=='recorded'||r.process_code!==processCode||!Array.isArray(r.targets)||!r.targets.length)html+=msg('记录来源无法核实，不显示数值。');
  else {
    html+='<p class="meta-row">'+tr('预测记录')+' #'+escapeHtml(r.receipt_id)+' · '+tr('模型训练版本')+' '+escapeHtml(r.training_run_id)+' · '+escapeHtml(formatUtcDate(r.computed_at))+'</p>'+msg('以下为该次计算，不代表某次决策已经采纳。')+
      '<table class="data-table metric-table"><thead><tr><th>'+tr('预测目标')+'</th><th class="col-num">'+tr('预测值')+'</th><th>'+tr('原始分位数（q10 / q90）')+'</th><th>'+tr('留存校准区间（覆盖率未核实）')+'</th></tr></thead><tbody>';
    r.targets.forEach(function(a){html+='<tr><td>'+escapeHtml(a.label)+'</td><td class="mono-num">'+value(a.point,a.code)+(a.unit?' '+escapeHtml(a.unit):'')+'</td><td>'+range(a.quantile,a.code)+'</td><td>'+range(a.calibrated,a.code)+'</td></tr>';});
    html+='</tbody></table>';
    var comparison=r.feedback_comparison;
    if(comparison && Number.isSafeInteger(comparison.feedback_id) && comparison.feedback_id>0 && Array.isArray(comparison.observations)){
      var evidence='';
      r.targets.forEach(function(a){
        var found=comparison.observations.filter(function(x){return x && x.code===a.code;});
        if(found.length!==1 || !Number.isFinite(found[0].actual) || !Number.isFinite(found[0].delta) || found[0].actual-a.point!==found[0].delta)return;
        var unit=a.unit?' '+escapeHtml(a.unit):'';
        evidence+='<tr><td>'+escapeHtml(a.label)+'</td><td>'+value(found[0].actual,a.code)+unit+'</td><td>'+value(found[0].delta,a.code)+unit+'</td></tr>';
      });
      if(evidence)html+='<p class="meta-row">'+tr('本次反馈对照（仅监测，不改写原预测）')+' #'+escapeHtml(comparison.feedback_id)+'</p>'+
        '<table class="data-table metric-table"><thead><tr><th>'+tr('预测目标')+'</th><th class="col-num">'+tr('反馈实绩')+'</th><th class="col-num">'+tr('偏差（实绩减原预测）')+'</th></tr></thead><tbody>'+evidence+'</tbody></table>';
    }
    r.targets.forEach(function(a){
      var exp=a.attribution||{},rows=exp.features||[],local=exp.kind==='local_shap';
      html+='<details><summary>'+tr('模型解释')+' · '+escapeHtml(a.label)+'</summary>';
      if(!rows.length||(!local&&exp.kind!=='permutation')){html+=msg('本次记录没有可核实的逐特征解释。')+'</details>';return;}
      var hasObserved=rows.some(function(x){return typeof x.observed==='number';});
      html+=msg(local?'逐特征局部贡献；不是因果或操作建议。':'全局置换重要性；不能解释单次预测的方向。')+
        '<table class="data-table metric-table"><thead><tr><th>'+tr('特征字段')+'</th><th>'+tr(local?'贡献值':'重要性分数')+'</th>'+
        (hasObserved?'<th>'+tr('特征值')+'</th>':'')+(local?'<th>'+tr('影响方向')+'</th>':'')+'</tr></thead><tbody>';
      rows.forEach(function(x){html+='<tr><td>'+escapeHtml(x.code)+'</td><td>'+value(x.contribution)+'</td>'+
        (hasObserved?'<td>'+value(x.observed,x.code)+'</td>':'')+(local?'<td>'+tr(x.contribution>0?'正向':x.contribution<0?'负向':'零贡献')+'</td>':'')+'</tr>';});
      html+='</tbody></table></details>';
    });
    if(Array.isArray(r.anomalies)&&r.anomalies.length)html+='<p class="meta-row">'+tr('异常标记：')+r.anomalies.map(function(a){return escapeHtml(a.label);}).join('、')+'</p>';
  }
  return html+'</section>';
}

// Two disjoint sources: task detail uses local field labels with no values;
// preview accepts wire aliases and transformed endpoints only.
function taskBackgroundEvidenceHtml(evidence, wire) {
  if (!evidence || typeof evidence !== 'object') return '';
  var lines = [];
  function name(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 100 &&
      (!wire || /^F_[0-9A-F]{20}$/i.test(value)) ? value : '';
  }
  function add(kind, row) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return;
    var field = name(row.field);
    if (!field && kind !== 'similar_batches') return;
    if (kind === 'sampling_gap') {
      var high = wire ? row.summary === '高端工况样本稀疏' : row.band === 'HIGH';
      var low = wire ? row.summary === '低端工况样本稀疏' : row.band === 'LOW';
      if (high || low) lines.push(high ? window.t('{field} 的高端工况样本较少', { field: field }) : window.t('{field} 的低端工况样本较少', { field: field }));
    } else if (kind === 'similar_batches' && Number.isInteger(row.count) && row.count >= 1 && row.count <= 5) {
      lines.push(window.t('同工艺相似批次：{count} 个', { count: row.count }));
    } else if (kind === 'reverse_range') {
      if (!wire) lines.push(window.t('{field} 存在可达目标的参考工况', { field: field }));
      else if (row.status === 'REACHABLE' && Number.isFinite(row.low) && Number.isFinite(row.high) && row.low <= row.high) {
        lines.push(window.t('{field} 参考区间（已变换）：{low} 至 {high}', { field: field, low: row.low, high: row.high }));
      }
    } else if (kind === 'local_gain' && name(row.target) && (row.direction === 'POSITIVE' || row.direction === 'NEGATIVE')) {
      var level = row.level === 'HIGH' ? window.t('高') : row.level === 'LOW' ? window.t('低') : row.level === 'MEDIUM' ? window.t('中') : '';
      if (level) lines.push(window.t('{field} → {target}，局部灵敏度：{sign}{level}', {
        field: field, target: row.target, level: level, sign: row.direction === 'POSITIVE' ? '+' : '−' }));
    } else if (kind === 'root_cause' && typeof row.weak === 'boolean' && (!wire || row.claim === 'HYPOTHESIS')) {
      var symptom = name(wire ? row.symptom : row.target);
      if (symptom) lines.push(window.t('待核实的关联：{field} → {symptom}', { field: field, symptom: symptom }) +
        (row.weak ? window.t('（证据较弱）') : ''));
    }
  }
  if (wire) {
    ['local_gain','reverse_range','sampling_gap','root_cause','similar_batches'].forEach(function(kind) {
      if (Array.isArray(evidence[kind])) evidence[kind].slice(0,64).forEach(function(row) { add(kind, row); });
    });
  } else if (Array.isArray(evidence)) evidence.slice(0,25).forEach(function(row) { if (row) add(row.kind, row); });
  if (!lines.length) return '';
  return '<details class="five-part-section"><summary>' +
    escapeHtml(wire ? window.t('本次外发的分析证据') : window.t('本任务分析线索（仅供复核）')) +
    '</summary><ul>' + lines.map(function(line){ return '<li>' + escapeHtml(line) + '</li>'; }).join('') + '</ul></details>';
}

window.viewTaskDetail = async function(taskId) {
  var detailActor = currentUserInfo;
  // #12：点开任务详情即清未读（每次流转到新中心会重新置位，故任意点开清零是安全的）
  try { if (window.api.task.setUnread) window.api.task.setUnread(taskId, false); } catch (e) { /* 忽略 */ }
  try {
    await ensureFieldMeta();
    // B-Perf：并行发起任务详情 / ML 结果 / k-匿名性 / 决策审计四个独立请求，消除串行等待
    var _parallel = await Promise.all([
      window.api.task.getDetail(taskId),
      (window.api.ml && window.api.ml.getPrediction ? window.api.ml.getPrediction(taskId, 'task_detail_v1').catch(function(){return {_reportUnavailable:true};}) : Promise.resolve(null)),
      _ctReportRead(function(){ return window.api.audit.computeKAnonymity(taskId); }),
      _ctReportRead(function(){ return window.api.audit.listAuditLogsByTask(taskId); }, true),
    ]);
    var detail = _parallel[0];
    var _prefetchedMl = _parallel[1];
    var _prefetchedKa = _parallel[2];
    var _decisionAuditLogs = Array.isArray(_parallel[3]) ? _parallel[3] : null;
    var t = detail.task;
    if (detailActor !== currentUserInfo || !t || t.id !== Number(taskId)) return;
    var body = '<div class="detail-grid">' +
      '<div class="detail-item"><div class="label">' + window.t('任务编码') + '</div><div class="value">' + escapeHtml(t.task_code) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + window.t('任务名称') + '</div><div class="value">' + escapeHtml(t.task_name) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + window.t('任务类型') + '</div><div class="value">' + escapeHtml(window.t(taskTypeLabels[t.task_type] || t.task_type)) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + window.t('任务状态') + '</div><div class="value"><span class="gw-tag ' + (taskStatusTags[t.task_status] || 'tag-draft') + '"><span class="dot"></span>' + escapeHtml(window.t(taskStatusLabels[t.task_status] || t.task_status)) + '</span></div></div>' +
      '<div class="detail-item"><div class="label">' + window.t('证据依据') + '</div><div class="value">' + (function(){
        var basis = t.value_evidence_basis || {};
        var labels = { empty: '尚未录入值', file_source: '文件来源', batch_confirmed: '批次确认来源', manual_entry: '手工录入', scaleup_basis: '放大基准值（非目标装置读数）', mixed: '混合来源', unclassified: '来源未识别' };
        var label = window.t(labels[basis.basis] || '来源未识别');
        if (basis.basis === 'mixed') {
          label += '（' + window.t('文件') + ' ' + Number(basis.file || 0) + ' · ' + window.t('批次') + ' ' + Number(basis.batch || 0) +
            ' · ' + window.t('手工') + ' ' + Number(basis.manual || 0) + ' · ' + window.t('放大基准') + ' ' + Number(basis.scaleup_basis || 0) +
            ' · ' + window.t('未识别') + ' ' + Number(basis.unclassified || 0) + '，' + window.t('个值') + '）';
        } else if (basis.total > 0) {
          label += '（' + Number(basis.total) + ' ' + window.t('个值') + '）';
        }
        return escapeHtml(label);
      })() + '</div></div>' +
      '<div class="detail-item"><div class="label">' + window.t('保密级别') + '</div><div class="value">' + escapeHtml(t.confidentiality_level === 'core' ? window.t('核心') : (t.confidentiality_level === 'sensitive' ? window.t('敏感') : window.t('普通'))) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + window.t('运行模式') + '</div><div class="value">' + (function(){
        var fp = t.forced_routing_policy;
        var labels = { cloud_only: window.t('纯云端'), local_only: window.t('纯本地'), hybrid: window.t('混合路由') };
        if (fp && labels[fp]) return escapeHtml(labels[fp]) + ' <span title="' + escapeHtml(window.t('任务创建时锁定，不受全局设置变动影响')) + '" style="opacity:.7;display:inline-flex;align-items:center;gap:3px">' + icon('lock',{size:11}) + ' ' + window.t('已锁定') + '</span>';
        return window.t('跟随全局默认') + ' <span style="color:var(--text-secondary);font-size:calc(11px * var(--font-scale))">' + window.t('（未锁定，会随「系统设置」全局路由切换而变化）') + '</span>';
      })() + '</div></div>' +
      '<div class="detail-item"><div class="label">' + window.t('创建人') + '</div><div class="value">' + escapeHtml(t.creator_name) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + window.t('创建时间') + '</div><div class="value">' + formatUtcDate(t.created_at) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + window.t('更新时间') + '</div><div class="value">' + formatUtcDate(t.updated_at) + '</div></div>' +
      '</div>';
    body += taskBackgroundEvidenceHtml(detail.background_summary, false);
    body = renderTaskFileConflicts(detail.file_conflicts) + body;
    if (window.GwBindingCorrection) body = window.GwBindingCorrection.taskBanner(detail.binding_corrections || []) + body;
    if (!_decisionAuditLogs) body += _ctReportProblem(window.t('关键审计摘要'));
    else if (window.ThreeTierDisclosure && typeof window.ThreeTierDisclosure.renderMlNotUsedDisclosure === 'function') {
      var _mlNotUsedDisclosure = window.ThreeTierDisclosure.renderMlNotUsedDisclosure(_decisionAuditLogs, { taskId: taskId });
      if (_mlNotUsedDisclosure) {
        body += '<div class="five-part-section" style="margin-top:12px"><h4>' + window.t('本次模型参考') + '</h4>' + _mlNotUsedDisclosure + '</div>';
      }
    }
    if (t.target_summary) {
      body += '<div class="five-part-section" style="margin-top:16px"><h4>' + window.t('目标摘要') + '</h4><p style="font-size:calc(12px * var(--font-scale));color:var(--text-primary)">' + escapeHtml(t.target_summary) + '</p></div>';
    }
    if (t.constraint_summary) {
      body += '<div class="five-part-section" style="margin-top:12px"><h4>' + window.t('约束摘要') + '</h4><p style="font-size:calc(12px * var(--font-scale));color:var(--text-primary)">' + escapeHtml(t.constraint_summary) + '</p></div>';
    }
    if (detail.raw_materials && detail.raw_materials.length > 0) {
      body += '<div class="five-part-section" style="margin-top:16px"><h4>' + window.t('原料条件') + '</h4>';
      detail.raw_materials.forEach(function(rm) {
        body += '<div class="five-part-card" style="margin-bottom:8px"><div class="five-part-header">' + escapeHtml(rm.material_type_name) + ' (' + escapeHtml(rm.material_type_code) + ')</div><div class="five-part-body">';
        var rmMetrics = (detail.raw_material_metrics || []).filter(function(m) { return m.task_raw_material_id === rm.id; });
        if (rmMetrics.length > 0) {
          body += '<table class="data-table metric-table"><thead><tr><th>' + window.t('字段') + '</th><th>' + window.t('数值') + '</th><th>' + window.t('单位') + '</th><th>' + window.t('外发') + '</th></tr></thead><tbody>';
          rmMetrics.forEach(function(m) {
            body += '<tr><td>' + escapeHtml(m.field_name) + '</td><td>' + escapeHtml(m.value_number !== null ? m.value_number : (m.value_text || '-')) + '</td><td>' + escapeHtml(m.unit || '-') + '</td><td>' + (m.is_external_send ? window.t('是') : window.t('否')) + '</td></tr>';
          });
          body += '</tbody></table>';
        }
        body += '</div></div>';
      });
      body += '</div>';
    }
    if (detail.device_areas && detail.device_areas.length > 0) {
      body += '<div class="five-part-section" style="margin-top:16px"><h4>' + window.t('装置区域（图谱结构）') + '</h4>';
      detail.device_areas.forEach(function(area) {
        body += '<div class="five-part-card" style="margin-bottom:8px">' +
          '<div class="five-part-header">' + escapeHtml(area.area_name) + ' <span style="font-size:calc(11px * var(--font-scale));opacity:.6">(' + escapeHtml(area.area_code) + ')</span></div>' +
          '<div class="five-part-body">';
        var areaStages = (detail.process_stages || []).filter(function(s) { return s.task_device_area_id === area.id; });
        areaStages.forEach(function(stage) {
          var stageUnits = (detail.process_units || []).filter(function(u) { return u.task_process_stage_id === stage.id; });
          var stageResults = (detail.stage_result_values || []).filter(function(r) { return r.task_process_stage_id === stage.id; });
          body += '<div style="margin-bottom:8px;padding:8px;background:var(--bg-tertiary);border-radius:4px">' +
            '<div style="font-weight:600;font-size:calc(12px * var(--font-scale));margin-bottom:4px">' + escapeHtml(stage.stage_name) + '</div>';
          if (stageUnits.length > 0) {
            body += '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px">';
            stageUnits.forEach(function(u) {
              var unitSym = window.pidMiniSymbol(u.unit_type, { size: 13 });
              var metrics = (detail.process_metric_values || []).filter(function(m) { return m.task_process_unit_id === u.id; });
              body += '<span style="display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:10px;' +
                'font-size:calc(11px * var(--font-scale));border:1px solid var(--border);background:var(--bg-secondary)" ' +
                'title="' + window.t('{n} 个测点', { n: metrics.length }) + '">' +
                unitSym + escapeHtml(u.unit_name) +
                (metrics.length > 0 ? '<span style="opacity:.5;font-size:calc(10px * var(--font-scale))">×' + metrics.length + '</span>' : '') +
                '</span>';
            });
            body += '</div>';
          }
          if (stageResults.length > 0) {
            body += '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + icon('activity',{size:12}) + ' ' + window.t('中间产出：');
            body += stageResults.map(function(r) { return escapeHtml(r.result_name); }).join('、');
            body += '</div>';
          }
          body += '</div>';
        });
        // 展示本区域的原料（source 节点）
        var areaMaterials = (detail.raw_materials || []);
        if (areaMaterials.length > 0 && area === detail.device_areas[0]) {
          body += '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-top:4px">⬇ ' + window.t('原料：') +
            areaMaterials.map(function(m) { return escapeHtml(m.material_type_name); }).join('、') + '</div>';
        }
        body += '</div></div>';
      });
      // 产品质量概览（所有区域共用）
      var products = detail.product_result_values || [];
      if (products.length > 0) {
        body += '<div style="margin-top:6px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">⬆ ' + window.t('产品口：') +
          products.map(function(p) { return escapeHtml(p.field_name); }).slice(0, 6).join('、') +
          (products.length > 6 ? window.t('…等{n}项', { n: products.length }) : '') +
          '</div>';
      }
      body += '</div>';
    }
    // 单独读取已授权任务回执：来源不明、拒答、失效、没有记录与读取失败不混用。
    body += _ctTaskPredictionReceipt(_prefetchedMl,taskId,t.process_code);

    // ── k-匿名性隐私度量（自动计算，无需手动输入 ID）──
    try {
      var kaRes = _prefetchedKa;
      if (kaRes && kaRes._reportUnavailable) body += _ctReportProblem(window.t('脱敏隐私度量（k-匿名性）'));
      else if (kaRes && kaRes.available !== false && kaRes.total_fields > 0) {
        var k = kaRes.k;
        var kColor = k >= 5 ? 'var(--success)' : (k >= 2 ? 'var(--warning)' : 'var(--danger)');
        var kLabel = k >= 5 ? window.t('达标（高隐私）') : (k >= 2 ? window.t('可接受') : window.t('风险'));
        body += '<div class="five-part-section" style="margin-top:16px">' +
          '<h4 style="display:flex;align-items:center;gap:6px">' + icon('lock') + window.t('脱敏隐私度量（k-匿名性）') + '</h4>' +
          '<div class="detail-grid" style="margin-bottom:8px">' +
            '<div class="detail-item"><div class="label">' + window.t('k 值') + '</div><div class="value" style="font-size:calc(15px * var(--font-scale));font-weight:700;color:' + kColor + '">' + k + '</div></div>' +
            '<div class="detail-item"><div class="label">' + window.t('隐私等级') + '</div><div class="value" style="font-weight:600;color:' + kColor + '">' + kLabel + '</div></div>' +
            '<div class="detail-item"><div class="label">' + window.t('脱敏字段总数') + '</div><div class="value">' + escapeHtml(kaRes.total_fields) + '</div></div>' +
            '<div class="detail-item"><div class="label">' + window.t('高风险字段') + '</div><div class="value" style="color:' + (kaRes.vulnerable_fields.length > 0 ? 'var(--danger)' : 'var(--success)') + '">' + window.t('{n} 个', { n: kaRes.vulnerable_fields.length }) + '</div></div>' +
          '</div>' +
          (kaRes.vulnerable_fields.length > 0
            ? '<div style="padding:7px 10px;background:rgba(220,38,38,0.08);border-left:3px solid var(--danger);border-radius:4px;font-size:calc(11px * var(--font-scale))">' +
              '<span style="font-weight:600;color:var(--danger);display:inline-flex;align-items:center;gap:4px">' + icon('alert',{color:'var(--danger)'}) + window.t('唯一可识别字段：') + '</span>' +
              kaRes.vulnerable_fields.map(function(fc) { return fieldText(fc, { unit: false }); }).map(escapeHtml).join('、') +
              '</div>'
            : '') +
          '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:6px">' + window.t('k ≥ 5 为推荐达标。该指标基于脱敏映射表自动计算。') + '</div>' +
        '</div>';
      }
    } catch (kaErr) { body += _ctReportProblem(window.t('脱敏隐私度量（k-匿名性）')); }

    // ── 分析快照版本（决策可追溯）──
    try {
      var snaps = await _ctReportRead(function(){ return window.api.audit.listDecisionSnapshots(taskId); }, true);
      if (!Array.isArray(snaps)) body += _ctReportProblem(window.t('分析快照版本'));
      if (snaps && snaps.length > 0) {
        var snap = snaps[0]; // 最近一次
        body += '<div class="five-part-section" style="margin-top:16px">' +
          '<h4 style="display:flex;align-items:center;gap:8px">' + icon('activity') + ' ' + window.t('分析快照版本') +
            (snaps.length > 1 ? '<span style="font-size:calc(11px * var(--font-scale));font-weight:400;color:var(--text-secondary)">' + window.t('共 {n} 次分析，下方为最近一次', { n: snaps.length }) + '</span>' : '') +
            (snap.created_at ? '<span style="font-size:calc(11px * var(--font-scale));font-weight:400;color:var(--text-secondary)">' + formatUtcDate(snap.created_at) + '</span>' : '') +
          '</h4>' +
          '<div class="detail-grid">' +
            '<div class="detail-item"><div class="label">' + window.t('脱敏版本') + '</div><div class="value" style="font-family:var(--font-mono);font-size:calc(12px * var(--font-scale))">' + escapeHtml(snap.desens_version || '—') + '</div></div>' +
            '<div class="detail-item"><div class="label">' + window.t('提示词模板') + '</div><div class="value" style="font-family:var(--font-mono);font-size:calc(12px * var(--font-scale))">' + escapeHtml((snap.prompt_template_code || '—') + (snap.prompt_version_no != null ? ' v' + snap.prompt_version_no : '')) + '</div></div>' +
            '<div class="detail-item"><div class="label">' + window.t('规则版本') + '</div><div class="value" style="font-family:var(--font-mono);font-size:calc(12px * var(--font-scale))">' + escapeHtml(snap.rule_version || '—') + '</div></div>' +
            '<div class="detail-item"><div class="label">' + window.t('ML 模型版本') + '</div><div class="value" style="font-family:var(--font-mono);font-size:calc(12px * var(--font-scale))">' + escapeHtml(snap.ml_model_version || '—') + '</div></div>' +
            (snap.ood_status ? '<div class="detail-item"><div class="label">' + window.t('OOD 工况') + '</div><div class="value">' + escapeHtml(_ctReportOod(snap.ood_status)) + '</div></div>' : '') +
            (snap.confidence_score != null ? '<div class="detail-item"><div class="label">' + window.t('综合可信度') + '</div><div class="value" style="font-weight:600">' + escapeHtml(_ctReportConfidence(snap.confidence_score)) + '</div></div>' : '') +
          '</div>' +
          '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:6px">' + window.t('快照锁定本次分析所用的脱敏/提示词/规则/模型版本，确保结论可复现、可追溯。') + '</div>' +
        '</div>';
      }
    } catch (snapErr) { body += _ctReportProblem(window.t('分析快照版本')); }

    // ── 审计报告导出按钮 ──
    var footerBtns = '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + window.t('关闭') + '</button>' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('task.exportAuditPdf', taskId) + ' style="margin-left:8px;display:inline-flex;align-items:center;gap:6px">' + icon('list',{size:12}) + window.t('导出审计PDF') + '</button>' +
      // Z1 ㊽：某次任务的数据改为从任务进入流程图查看（工艺组态工具栏不再放证据快照下拉）
      // 操作员没有工艺组态页权限（OPERATOR_VISIBLE_PAGES），不给一个点了只会弹「需要管理员权限」的按钮
      ((typeof isPageAllowedForCurrentRole !== 'function' || isPageAllowedForCurrentRole('page-process-graph'))
        ? '<button class="btn btn-outline btn-sm" ' + gwAction('task.openOnGraph', taskId) + ' style="margin-left:8px">' + window.t('在流程图上查看本任务数据') + '</button>'
        : '');

    if (detailActor !== currentUserInfo) return;
    var canCheckLab = typeof currentPage !== 'undefined' && currentPage === 'page-task-center' && detailActor && t.id === taskId &&
      typeof t.production_batch_id === 'string' && t.production_batch_id.trim() && !t.is_archived &&
      ['draft','ready_for_review','result_generated','awaiting_expert_decision'].indexOf(t.task_status) >= 0;
    if (canCheckLab) {
      body += '<section class="gw-card p-3" id="taskLabReview"><button type="button" class="btn btn-outline btn-sm" ' +
        gwAction('task.labRead') + '>' + window.t('核对 LIMS 实测回执') + '</button><div role="status"></div></section>';
    }
    showModal(window.t('任务详情 - ') + escapeHtml(t.task_name), body, footerBtns);
    if (canCheckLab) _ctAttachLabReview(taskId, detailActor, _capOpenModal());
  } catch (e) {
    showToast(window.t('获取任务详情失败: ') + gwApiErr(e, window.t('未知错误')), 'error');
  }
};

// 审计 PDF 导出处理
window.exportAuditPdf = async function(taskId) {
  showProgress(t('正在生成审计报告'));
  updateProgress(15, t('收集审计数据...'));
  try {
    updateProgress(45, t('渲染 PDF 文档...'));
    var result = await window.api.audit.exportPdf(taskId, '', currentOperatorName, window.getLang ? window.getLang() : 'zh');
    updateProgress(95, t('写入文件...'));
    if (result && result.success) {
      hideProgress();
      showToast(t('审计报告已导出：') + (result.filePath || ''), 'success');
    } else if (result && result.canceled) {
      hideProgress();
    } else {
      hideProgress();
      showToast(t('导出失败：') + gwApiErr(result, t('未知错误')), 'error');
    }
  } catch (e) {
    hideProgress();
    showToast(t('导出失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// opts.goToTaskCenter：从决策分析页克隆时，成功后跳到任务中心看到新草稿（不在当前页里重绘任务列表）
var _taskCloneFlight = new Set();
// The repository creates a new definition, not a copy of the original measurements.
window.cloneTask = async function(taskId, opts) {
  var actor = currentUserInfo;
  if (!actor || !Number.isSafeInteger(actor.id) || actor.id <= 0 || !Number.isSafeInteger(taskId) || taskId <= 0) return false;
  var actorId = actor.id, page = currentPage, decision = window._currentDecisionTaskId;
  var key = actorId + ':' + taskId;
  if (_taskCloneFlight.has(key)) return false;
  function here() {
    return currentUserInfo === actor && actor.id === actorId && currentPage === page &&
      (!(opts && opts.goToTaskCenter) || window._currentDecisionTaskId === decision);
  }
  _taskCloneFlight.add(key);
  try {
    var draft = await window.api.task.clone(taskId, currentOperatorName);
    if (!here()) return false;
    if (!draft || !Number.isSafeInteger(draft.id) || draft.id <= 0 || draft.id === taskId ||
        typeof draft.task_code !== 'string' || !draft.task_code.trim() ||
        draft.task_source !== 'history_copy' || draft.task_status !== 'draft' ||
        draft.creator_user_id !== actorId || draft.outbound_permission !== false) {
      showToast(t('未能确认新草稿，请先在任务中心核对，避免重复创建。'), 'error');
      return false;
    }
    showToast(t('已创建草稿 {code}，未复制输入数据，请重新核对。', { code: draft.task_code }), 'success');
  } catch (_) {
    if (here()) showToast(t('未能确认新草稿，请先在任务中心核对，避免重复创建。'), 'error');
    return false;
  } finally {
    _taskCloneFlight.delete(key);
  }
  // Refresh failures do not negate the creation receipt. Never resubmit the clone.
  try {
    if ((opts && opts.goToTaskCenter) || page === 'page-feedback-center') await switchPage('page-task-center');
    else await renderTaskCenter();
  } catch (_) {
    if (here()) showToast(t('草稿已创建，请到任务中心查看。'), 'warning');
  }
  return true;
};

window.transitionTask = async function(taskId, toStatus, expectedStatus, decisionCurrent) {
  var finalizing = toStatus === 'decision_finalized';
  if (finalizing && (expectedStatus !== 'awaiting_expert_decision' ||
      typeof decisionCurrent !== 'function' || !decisionCurrent())) return false;
  try {
    // D1：task:transition 返回裸布尔（false=状态机拒绝该流转）。必须校验——
    // 否则非法流转返回 false 时旧代码照样 toast「成功」并跳页，库里状态没变（#4 死局）。
    var taskBefore = expectedStatus ? null : await window.api.task.getById(taskId);
    var expected = expectedStatus || (taskBefore && taskBefore.task_status);
    var ok = await window.api.task.transition(taskId, toStatus, currentOperatorName, {
      expected_status: expected,
      idempotency_key: 'task-transition:' + taskId + ':' + expected + ':' + toStatus
    });
    if (finalizing) {
      if (!decisionCurrent()) return false;
      if (ok !== true) {
        showToast(t('未能确认状态变更，请刷新任务后核对。'), 'error');
        return false;
      }
    }
    if (!ok) {
      showToast(t('状态变更失败：当前任务状态不允许此操作（可能已被他处改动），请刷新后重试'), 'error');
      return false;
    }
    showToast(t('状态变更成功'), 'success');
    if (finalizing) {
      if (typeof window.openFeedbackForDecision === 'function') window.openFeedbackForDecision(taskId);
      else switchPage('page-feedback-center');
    } else {
      renderTaskCenter();
    }
    return true;
  } catch (e) {
    if (!finalizing || decisionCurrent()) showToast(t('状态变更失败: ') + gwApiErr(e, t('未知错误')), 'error');
    return false;
  }
};

// ── 一键存档（软归档）——从活跃列表隐藏，数据完整保留可随时恢复 ──
var _softArchiveDialogs = new WeakMap();
var _softArchivePending = new Set();

window.softArchiveTask = async function(taskId, taskCode) {
  var owner = _taskReviewOwner(taskId), page = currentPage, root = getPageContentEl();
  if (!owner || !root || _softArchivePending.has(owner.key)) return;
  var content = root.firstElementChild;
  var body =
    '<div style="display:flex;flex-direction:column;gap:12px">' +
      '<div style="padding:12px;background:var(--bg-secondary);border-radius:8px;border-left:4px solid var(--accent);font-size:calc(13px * var(--font-scale));line-height:1.7">' +
        t('<b>移入回收站</b>将把任务从活跃列表中隐藏，但<b>完整保留所有数据</b>（工艺参数、AI建议、审计日志均不删除）。') + '<br>' +
        t('之后可在左侧「任务回收站」中查看，并随时恢复到移入前的状态。') + '<br>' +
        '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('任务编码：') + escapeHtml(taskCode) + '</span>' +
      '</div>' +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('提示：回收站里的任务【不】参与 ML 模型训练。若任务已完成反馈、希望它继续用于模型训练，请勿移入回收站。彻底删除才不可恢复。') + '</div>' +
    '</div>';
  showModal(t('移入回收站'), body,
    '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('task.doSoftArchive', taskId) + '>' + t('确认移入回收站') + '</button>'
  );
  var dialog = _capOpenModal(), version = _capModalVersion;
  if (!dialog) return;
  _softArchiveDialogs.set(dialog, {
    taskId:taskId, key:owner.key, page:page, button:dialog.querySelector('.modal-footer .btn-primary'),
    same:function() {
      return owner.same() && version === _capModalVersion && root === getPageContentEl() &&
        content === root.firstElementChild;
    }
  });
};

window._doSoftArchive = async function(taskId, button) {
  var dialog = _capOpenModal(), request = _softArchiveDialogs.get(dialog);
  if (!request || request.taskId !== taskId || !button || request.button !== button ||
      !dialog.contains(button) || !request.same() || _softArchivePending.has(request.key)) return;
  _softArchivePending.add(request.key);
  button.disabled = true;
  try {
    var r = await window.api.task.softArchive(taskId);
    if (!request.same() || dialog !== _capOpenModal()) return;
    if (!r || typeof r !== 'object' || Array.isArray(r) ||
        r.success !== true || Object.keys(r).length !== 1 || Object.keys(r)[0] !== 'success') {
      showToast(t('移入回收站失败：') + gwApiErr(r, t('未知错误')), 'error');
      return;
    }
    _softArchiveDialogs.delete(dialog);
    // closeModal 先播放动画。过早刷新会被反馈页的 globalModal 检查跳过。
    dialog.addEventListener('close', function() {
      if (!request.same() || document.getElementById('globalModal')) return;
      if (request.page === 'page-feedback-center') renderFeedbackCenter();
      else if (request.page === 'page-recycle-bin') _renderRecycleBinList();
      else if (request.page === 'page-task-center') renderTaskCenter();
    }, {once:true});
    closeModal();
    showToast(t('任务已移入回收站，可在左侧「任务回收站」查看和恢复'), 'success');
  } catch (e) {
    if (request.same() && dialog === _capOpenModal())
      showToast(t('移入回收站失败：') + gwApiErr(e, t('未知错误')), 'error');
  } finally {
    _softArchivePending.delete(request.key);
    if (request.same() && dialog === _capOpenModal()) button.disabled = false;
  }
};

// ── 彻底删除（需复制粘贴任务编码验证） ──
window.confirmDeleteTask = function(taskId, taskCode, taskName) {
  var body =
    '<div style="display:flex;flex-direction:column;gap:14px">' +
      '<div style="padding:12px;background:rgba(220,38,38,0.08);border-radius:8px;border-left:4px solid var(--danger,#E24B4A);font-size:calc(13px * var(--font-scale));color:var(--danger,#c0392b);line-height:1.7">' +
        icon('alert',{color:'var(--danger)'}) + ' <b>' + t('此操作不可恢复！') + '</b><br>' +
        t('将永久删除任务「{name}」及其<b>全部关联数据</b>（工艺数据、AI建议、审计日志、ML预测等）。', { name: escapeHtml(taskName) }) +
      '</div>' +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);padding:8px 12px;background:var(--bg-secondary);border-radius:6px">' +
        t('建议改用<b>「移入回收站」</b>代替删除，回收站可随时恢复且保留数据链。') +
      '</div>' +
      // V6.7 J76：连带范围预检的落点。**在按下按钮之前**把「将连带永久删除：N 行…」摆出来，
      // 而不是等删失败之后再说——那时这个弹层（连同「改为移入回收站」按钮）已经关掉了。
      '<div id="deleteImpactList" style="font-size:calc(12px * var(--font-scale));line-height:1.8"></div>' +
      '<div>' +
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:6px">' + t('请复制并粘贴以下任务编码以确认删除：') + '</div>' +
        '<div style="font-family:var(--font-mono);font-size:calc(14px * var(--font-scale));font-weight:700;color:var(--accent);' +
          'padding:8px 12px;background:var(--bg-secondary);border-radius:6px;letter-spacing:0.05em;user-select:all;cursor:text">' +
          escapeHtml(taskCode) +
        '</div>' +
      '</div>' +
      '<div>' +
        '<label style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);display:block;margin-bottom:4px">' + t('在此输入任务编码确认：') + '</label>' +
        '<input class="form-input" id="deleteConfirmCode" placeholder="' + escapeHtml(t('粘贴任务编码...')) + '" style="width:100%;font-family:var(--font-mono);font-size:calc(13px * var(--font-scale))" ' +
          gwAction.on('input', 'task.deleteConfirmInput', taskCode) + ' />' +
      '</div>' +
    '</div>';
  showModal(t('彻底删除任务'),
    body,
    '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-outline btn-sm" ' + gwAction('task.switchToSoftArchive', taskId, taskCode) + '>' + t('改为移入回收站') + '</button>' +
    '<button class="btn btn-danger" id="btnDoDelete" disabled ' + gwAction('task.doDeleteCascade', taskId) + ' style="display:inline-flex;align-items:center;gap:6px">' + icon('trash') + t('确认永久删除') + '</button>'
  );
  _fillDeleteImpact(taskId);
};

/**
 * V6.7 J76：填充「这次删除会连带动到什么」。
 *
 * 分两类，因为它们对使用者的意义完全不同：
 *  - **连带永久删除**：这些行的外键列是 `NOT NULL`，父行没了它们在 schema 上就不可能存在。
 *  - **解除关联后保留**：外键列可空，建表时就声明了"可以脱离任务独立存在"
 *    ——预测台账、批次血缘事件属于这一类，删任务**不会**毁掉它们。
 *
 * 预检失败不阻断弹层（用户仍可删），只是这一段不显示；真删时服务端仍会 fail-closed。
 */
window._fillDeleteImpact = async function(taskId) {
  var host = document.getElementById('deleteImpactList');
  if (!host) return;
  host.textContent = t('正在核对关联数据…');
  var impact = null;
  try { impact = gwUnwrap(await window.api.task.previewDeleteImpact(taskId), null); }
  catch (e) { impact = null; }
  if (!host.isConnected) return;                              // 弹层已关闭：句柄已死，别往上写
  if (!impact) { host.textContent = ''; return; }

  var line = function(rows) {
    return rows.map(function(r) {
      return '<span style="white-space:nowrap">' + escapeHtml(r.label) + ' <b>' + String(r.count) + '</b></span>';
    }).join('　');
  };
  var html = '';
  // 挂着不可篡改记录（准入证据快照 / 决策证明收据 / 候选准入记录）的任务在**结构上**就删不掉
  // ——那是产品早就立好的规则，由数据库触发器执行。与其让用户按下按钮再收一条失败提示，
  // 不如在这里就说清楚，并把他引到同一个弹层里的「改为移入回收站」。
  if (impact.blocked && impact.blocked.length) {
    var certain = impact.blocked.some(function(r) { return r.certain; });
    html += '<div class="gw-impact-block gw-impact-danger">' +
      '<b>' + escapeHtml(certain ? t('这个任务不能彻底删除：') : t('这个任务可能无法彻底删除：')) + '</b><br>' +
      line(impact.blocked) + '<br>' +
      escapeHtml(t('这些记录按不可篡改规则必须保留。请改用下方的「改为移入回收站」——同样会移出活跃列表，且随时可恢复。')) +
      '</div>';
    var btn = document.getElementById('btnDoDelete');
    if (btn && certain) { btn.dataset.blocked = '1'; btn.disabled = true; btn.title = t('这个任务挂着不可篡改的记录，不允许彻底删除'); }
  }
  if (impact.deletes && impact.deletes.length) {
    html += '<div class="gw-impact-block gw-impact-delete">' +
      '<b>' + escapeHtml(t('将连带永久删除：')) + '</b><br>' + line(impact.deletes) + '</div>';
  }
  if (impact.detaches && impact.detaches.length) {
    html += '<div class="gw-impact-block gw-impact-keep">' +
      '<b>' + escapeHtml(t('将解除关联但保留：')) + '</b><br>' + line(impact.detaches) + '</div>';
  }
  if (impact.unlabeled && impact.unlabeled.length) {
    html += '<div class="gw-impact-block gw-impact-danger">' +
      escapeHtml(t('有关联数据表尚未登记名称，删除将被拒绝：')) + escapeHtml(impact.unlabeled.join('、')) + '</div>';
  }
  host.innerHTML = html;
};

window._doDeleteWithCascade = async function(taskId) {
  var capToken = await requestCapabilityToken('task:deleteWithCascade', t('永久删除任务将同时移除所有关联数据且不可恢复'));
  if (!capToken) return;
  try {
    var r = await window.api.task.deleteWithCascade(taskId, capToken);
    if (r && (r.ok === true || r.success === true)) {
      showToast(t('任务已永久删除'), 'success');
      // 延迟 220ms 让关闭动画结束后再刷新列表：
      //   ① 避免 toast-container 仍在关闭中的 dialog 内时被随 dialog 移位
      //   ② 避免 renderFeedbackCenter() 的 B6 防抖保护（globalModal 仍在 DOM 中）拦截本次刷新
      // 彻底删除可从分析任务中心或反馈结果中心发起，按当前所在页面刷新对应列表：
      //   - 分析任务中心：刷新 renderTaskCenter()
      //   - 反馈结果中心（及其他页面）：刷新 renderFeedbackCenter()
      setTimeout(function() {
        // 彻底删除可从分析任务中心 / 反馈结果中心 / 回收站发起，按当前页刷新对应列表：
        if (typeof currentPage !== 'undefined' && currentPage === 'page-recycle-bin' && typeof _renderRecycleBinList === 'function') {
          _renderRecycleBinList();
        } else if (typeof currentPage !== 'undefined' && currentPage === 'page-task-center') {
          renderTaskCenter();
        } else if (typeof renderFeedbackCenter === 'function') {
          renderFeedbackCenter();
        } else {
          renderTaskCenter();
        }
      }, 220);
    } else {
      // ⚠ V6.7 J76：`gwApiErr` 现在是唯一读取器的字符串外壳——两种信封都认，
      // 原因码翻成人话并带出下一步入口。裸 `SqliteError` 不再可能独占整条 toast。
      showToast(t('删除失败：') + gwApiErr(r, t('未知错误')), 'error');
    }
  } catch (e) {
    // 原实现是 `(e.message || '')`，于是真机上屏的是
    //   `删除失败：Error invoking remote method 'task:deleteWithCascade': SqliteError: FOREIGN KEY constraint failed`
    // ——通道外壳 + 异常类名 + SQL 术语，三层都不是人话，也不说下一步。
    showToast(t('删除失败：') + gwFailure(e, t('未知错误')).text, 'error');
  }
};

// ── 恢复软归档任务 ──
window.restoreArchivedTask = async function(taskId, taskCode) {
  var ctx = _ctContext();
  var r;
  try {
    r = await window.api.task.restoreArchived(taskId);
    if (!_ctIsCurrent(ctx)) return;
  } catch (e) {
    if (_ctIsCurrent(ctx)) showToast(t('恢复失败：') + gwApiErr(e, t('未知错误')), 'error');
    return;
  }
  if (!r || r.success !== true || r.ok === false) {
    showToast(t('恢复失败：') + gwApiErr(r, t('未知错误')), 'error');
    return;
  }
  showToast(t('任务「{code}」已恢复到活跃列表', { code: escapeHtml(taskCode) }), 'success');
  try {
    // 非当前页可保留 DOM；只刷新实际当前的业务页，不覆盖导航后的其他模块。
    if (currentPage === 'page-recycle-bin' && typeof _renderRecycleBinList === 'function') {
      await _renderRecycleBinList();
    } else if (currentPage === 'page-task-center') {
      await renderTaskCenter();
    }
  } catch (_error) {
    showToast(t('任务已恢复，列表暂时无法刷新。'), 'warning');
  }
};

// ── 大模型调用中：全屏遮罩 + 旋转动画 + 计时器 ──
function showModelCallingOverlay() {
  if (document.getElementById('mcOverlay')) return;

  // 注入 spin 关键帧（只注一次）
  if (!document.getElementById('mcSpinStyle')) {
    var style = document.createElement('style');
    style.id = 'mcSpinStyle';
    style.textContent = '@keyframes mcSpin{to{transform:rotate(360deg)}}';
    document.head.appendChild(style);
  }

  var overlay = document.createElement('div');
  overlay.id = 'mcOverlay';
  overlay.style.cssText = [
    'position:fixed;inset:0;z-index:9000',
    'background:rgba(0,0,0,0.55)',
    'backdrop-filter:blur(4px)',
    'display:flex;align-items:center;justify-content:center',
  ].join(';');

  overlay.innerHTML =
    '<div style="background:var(--bg-secondary);border-radius:16px;padding:44px 52px;' +
      'text-align:center;max-width:380px;width:88%;box-shadow:0 24px 64px rgba(0,0,0,0.35)">' +
      // 旋转环
      '<div style="width:60px;height:60px;margin:0 auto 22px;' +
        'border:5px solid var(--border);border-top-color:var(--accent);' +
        'border-radius:50%;animation:mcSpin 0.9s linear infinite"></div>' +
      // 标题
      '<div style="font-size:calc(17px * var(--font-scale));font-weight:700;color:var(--text-primary);margin-bottom:10px">' +
        t('大模型分析中…') +
      '</div>' +
      // 说明
      '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        t('正在将脱敏数据包发送至大模型进行分析') + '<br>' +
        t('通常需要 <b>15 ~ 60 秒</b>，请耐心等候') +
      '</div>' +
      // 计时器
      '<div id="mcElapsed" style="margin-top:18px;font-size:calc(12px * var(--font-scale));color:var(--text-muted);' +
        'font-family:var(--font-mono);letter-spacing:0.05em">' + t('已等待 00:00') + '</div>' +
    '</div>';

  document.body.appendChild(overlay);

  // 启动秒表
  var started = Date.now();
  var timer = setInterval(function() {
    var el = document.getElementById('mcElapsed');
    if (!el) { clearInterval(timer); return; }
    var sec = Math.floor((Date.now() - started) / 1000);
    var mm = String(Math.floor(sec / 60)).padStart(2, '0');
    var ss = String(sec % 60).padStart(2, '0');
    el.textContent = t('已等待 ') + mm + ':' + ss;
  }, 1000);

  overlay._mcTimer = timer;
}

function hideModelCallingOverlay() {
  var overlay = document.getElementById('mcOverlay');
  if (!overlay) return;
  if (overlay._mcTimer) clearInterval(overlay._mcTimer);
  // 淡出后移除
  overlay.style.transition = 'opacity 0.25s';
  overlay.style.opacity = '0';
  setTimeout(function() { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 280);
}

// B5：发起分析前显示路由预告（Phase 8 编排器）
async function _showRoutePreview(taskId) {
  if (!window.api.orchestrator) return null;
  try {
    var r = await window.api.orchestrator.preview(taskId, true).catch(function() { return null; });
    var d = gwUnwrap(r, null);
    if (!d) return null;
    // 五.3：本返回值会被拼进安全验证弹窗的 hint 纯文本（弹窗按文本转义渲染），
    // 故此处只能给纯文字标签——若拼 icon() 的 SVG 串会被原样当文本显示（"<svg…>纯云端"）。
    var modeLabels = { cloud_only: t('纯云端'), local_only: t('纯本地'), hybrid: t('混合') };
    return modeLabels[d.routing_mode] || d.routing_mode;
  } catch (e) { return null; }
}

// 加入异步队列（立即返回，后台处理，完成后主进程推送通知）
window.callModel = async function(taskId, providerIds, confirmedLoopback) {
  // 保留每个显式选择；单个走单发链路，多个走并行分发。
  var isMulti = Array.isArray(providerIds) && providerIds.length >= 2;
  // B5 路由预告：向用户展示本次分析将走哪条路径
  var routeHint = confirmedLoopback ? null : await _showRoutePreview(taskId);
  var hint = confirmedLoopback ? t('确认使用所选本机模型，本次不允许外发。') : isMulti
    ? t('将并行调用所选 {n} 个大模型分析（各走完整安全链路），完成后在决策中心按模型分组对比', { n: providerIds.length })
    : t('将开始分析；首个云端请求构造后会显示完整出境清单，确认前不会发送') + (routeHint ? t('（路由：{r}）', { r: routeHint }) : '');
  var capToken = await requestCapabilityToken('model:enqueue', hint);
  if (!capToken) return;
  try {
    var res = await window.api.model.enqueue(taskId, currentOperatorName, capToken, Array.isArray(providerIds) && providerIds.length ? providerIds : undefined);
    if (!res || !res.success) {
      showToast(gwApiErr(res, t('加入队列失败')), 'warning');
      return;
    }
    // 主进程在入队时统一推进状态；快速失败完成后前端不得再回推「调用中」。
    if (res.position === 0) {
      showToast(t('分析任务已开始，可在工作台继续其他工作'), 'info');
    } else {
      showToast(t('已加入队列，当前排第 {n} 位，完成后自动通知', { n: res.position }), 'info');
    }
    renderTaskCenter();
  } catch (e) {
    showToast(t('加入队列失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// 直接重新调用（不重置数据），供失败后"重试"按钮使用。重试作为新的分析运行，
// 选择阶段不构成外发确认；首个云端请求仍会显示完整实际请求供操作员确认。
window.retryCallModelDirect = async function(taskId) {
  await chooseOutboundMethod(taskId);
};

// ── GD-3 本地分析：local_only 模式直接走本地推理，无脱敏预览、无外发确认 ──
window.startLocalAnalysis = function(taskId, loopbackProvider) {
  var body = '<div style="font-size:calc(13px * var(--font-scale));line-height:1.8;color:var(--text-secondary)">' +
    '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">' +
      icon('settings',{size:22}) +
      '<b style="color:var(--text-primary);font-size:calc(14px * var(--font-scale))">' + t('本地模型分析（纯本地模式）') + '</b>' +
    '</div>' +
    '<div style="background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);border-radius:8px;padding:12px;margin-bottom:8px">' +
      icon('lock',{size:13}) + ' ' + (loopbackProvider
        ? t('仅送至本机回环模型，不开放外发：') + escapeHtml(loopbackProvider.name || loopbackProvider.id)
        : t('原始工艺数据将直接送往已配置的本地模型（本机或内网），不经云端脱敏。')) +
    '</div>' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('分析将加入后台队列，完成后自动通知。') + '</div>' +
  '</div>';
  showModal(icon('settings',{size:16}) + ' ' + t('本地分析确认'), body,
    '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('task.startLocalAnalysisConfirm', taskId, loopbackProvider ? loopbackProvider.id : '') + '>' + t('开始本地分析') + '</button>');
};

// ── 脱敏预览确认弹窗（大窗口，双Tab） ──
var _desensPreviewGeneration = 0;
function _previewFieldsVerified(preview) {
  if (!preview || preview.source !== 'pipeline' || preview.ok === false || preview.errorCode ||
      !Array.isArray(preview.fields)) return false;
  var counts = { P0:0, P1:0, P2:0, P3:0, DIMLESS:0, AFFINE:0, DEVIATION:0, PSEUDONYM:0, UNCOVERED:0 };
  function value(v) { return v === null || typeof v === 'string' || Number.isFinite(v); }
  for (var f of preview.fields) {
    if (!f || typeof f.level !== 'string' || !Object.prototype.hasOwnProperty.call(counts, f.level) ||
        ['raw_material','metric','result','product'].indexOf(f.category) < 0 ||
        typeof f.field_code !== 'string' || !f.field_code.trim() ||
        !value(f.original_value) || !value(f.desensitized_value)) return false;
    counts[f.level]++;
  }
  return Object.keys(counts).every(function(key) {
    return preview[key.toLowerCase() + '_count'] === counts[key];
  });
}

function _previewFidelityVerified(fi) {
  function score(v) { return Number.isFinite(v) && v >= 0 && v <= 1; }
  var loss = fi && fi.loss_details;
  return !!loss && Number.isSafeInteger(fi.n_fields) && fi.n_fields > 0 &&
    [fi.score, fi.rank_score, fi.ratio_score, fi.trend_score].every(score) &&
    Array.isArray(loss.rank_losses) && loss.rank_losses.every(function(r) { return r && score(r.concordance_rate); }) &&
    Array.isArray(loss.trend_losses) && loss.trend_losses.every(function(r) { return r && typeof r.field_code === 'string'; });
}

window.openDesensPreview = async function(taskId) {
  var actor = currentUserInfo, actorId = actor && actor.id, page = currentPage;
  if (!Number.isSafeInteger(actorId) || actorId <= 0 || !page || !Number.isSafeInteger(taskId) || taskId <= 0) return;
  var editing = page === 'page-task-data-editor';
  var editor = editing ? document.getElementById('editorScrollContainer') : null;
  if (editing && (!editor || currentEditTaskId !== taskId)) return;
  var loginRole = actor.role, modal = _capOpenModal(), version = _capModalVersion;
  var generation = ++_desensPreviewGeneration, analysis = _analysisGeneration;
  function current() {
    return generation === _desensPreviewGeneration && currentUserInfo === actor && actor.id === actorId &&
      actor.role === loginRole && page === currentPage && analysis === _analysisGeneration &&
      _capModalVersion === version && modal === _capOpenModal() &&
      (!editing || (currentEditTaskId === taskId && editor === document.getElementById('editorScrollContainer')));
  }
  // 重叠请求共享原按钮快照；旧请求不能抢先解锁新请求，也不把已禁用入口恢复为启用。
  var previewBtns = document.querySelectorAll('[data-action="task.openDesensPreview"]');
  previewBtns.forEach(function(btn) {
    if (!btn._previewButton) {
      btn._previewButton = { disabled:btn.disabled, html:btn.innerHTML, minWidth:btn.style.minWidth,
        height:btn.style.height, boxSizing:btn.style.boxSizing };
      btn.style.minWidth = btn.offsetWidth + 'px';
      btn.style.height = btn.offsetHeight + 'px';
      btn.style.boxSizing = 'border-box';
      btn.disabled = true;
      btn.innerHTML = '<span style="display:inline-block;width:12px;height:12px;border:2px solid rgba(255,255,255,0.4);border-top-color:var(--color-legacy-fff);border-radius:50%;animation:mcSpin 0.8s linear infinite;vertical-align:middle;margin-right:4px"></span>' + t('加载中…');
    }
    btn._previewButton.generation = generation;
  });
  var preview;
  try {
    preview = await window.api.desensitization.previewFull(taskId);
  } catch (e) {
    if (current()) showToast(t('脱敏预览失败: ') + gwApiErr(e, t('未知错误')), 'error');
    return;
  } finally {
    previewBtns.forEach(function(btn) {
      var initial = btn._previewButton;
      if (!initial || initial.generation !== generation) return;
      delete btn._previewButton;
      btn.disabled = initial.disabled;
      btn.innerHTML = initial.html;
      btn.style.minWidth = initial.minWidth;
      btn.style.height = initial.height;
      btn.style.boxSizing = initial.boxSizing;
    });
  }
  if (!current()) return;
  if (!_previewFieldsVerified(preview)) {
    showToast(t('未能核对脱敏预览，请刷新任务后重试。'), 'error');
    return;
  }
  if (preview.fields.length === 0) {
    showToast(t('暂无可外发字段，请先录入工艺数据并勾选允许外发'), 'warning');
    return;
  }
  var hasDraft = preview.preview_error == null && typeof preview.prompt_text === 'string' && !!preview.prompt_text.trim();
  var previewNote = hasDraft
    ? t('本次预览值不是最终发送内容。实际请求将在发送或导出前逐项确认。')
    : t('仅展示本机规则处理结果，未能生成完整请求草稿。');

  // P3-1：读取调用模式，两段式时在预览窗顶部注明（共 2 次外发，内容相同脱敏口径）
  var _twoStageNote = '';
  try {
    var _rc = hasDraft ? await window.api.routing.getConfig() : null;
    var _rcData = gwUnwrap(_rc, null);
    if (hasDraft && _rcData && _rcData.call_mode === 'two_stage') {
      _twoStageNote = '<div style="margin-bottom:10px;padding:8px 12px;background:rgba(46,117,182,0.10);border-left:3px solid var(--color-status-info,#2E75B6);border-radius:4px;font-size:calc(12px * var(--font-scale));color:var(--text-primary)">' +
        icon('refresh', { size: 13 }) + ' ' + t('两段式调用：将分两次外发（① 工况诊断 ② 据诊断开方），两次内容相同脱敏口径，差分隐私预算计 2 次。') +
      '</div>';
    }
  } catch (_rcErr) { /* 未核实时不推断调用方式 */ }
  if (!current()) return;

  var levelColors = { P0: 'var(--color-legacy-e24b4a)', P1: 'var(--color-legacy-ef9f27)', P2: 'var(--color-legacy-2e75b6)', P3: 'var(--color-legacy-6c757d)', DIMLESS: 'var(--color-legacy-7c5cbf)',
    AFFINE: 'var(--color-legacy-2e75b6)', DEVIATION: 'var(--color-legacy-2e75b6)', PSEUDONYM: 'var(--color-legacy-7c5cbf)', UNCOVERED: 'var(--color-legacy-e24b4a)' };
  var levelLabels = { P0: t('已屏蔽'), P1: t('扰动处理'), P2: t('区间裁剪'), P3: t('原值直传'), DIMLESS: t('无量纲化'),
    AFFINE: t('系统默认：仿射变换+噪声'), DEVIATION: t('系统默认：相对目标偏差率'), PSEUDONYM: t('伪名'), UNCOVERED: t('未应用策略（发送会被阻断）') };
  var levelBg    = { P0: '#fdecea', P1: '#fef9ec', P2: '#eaf2fb', P3: '#f5f5f5', DIMLESS: '#f1ecfa', AFFINE: '#eaf2fb', DEVIATION: '#eaf2fb', PSEUDONYM: '#f1ecfa', UNCOVERED: '#fdecea' };
  var categoryLabels = { raw_material: t('原料指标'), metric: t('工艺指标'), result: t('阶段结果'), product: t('产品指标') };

  // ── Tab 1：字段脱敏明细 ──
  var statsBar = '<div style="display:flex;gap:16px;padding:8px 12px;background:var(--bg-tertiary);border-radius:6px;font-size:calc(12px * var(--font-scale));margin-bottom:10px;flex-wrap:wrap;align-items:center">' +
    '<span>' + t('共 <b>{n}</b> 个外发字段', { n: preview.fields.length }) + '</span>' +
    '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--danger,#E24B4A)"><span class="status-light is-off"></span>' + t('屏蔽 {n}', { n: (preview.p0_count || 0) }) + '</span>' +
    '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--warning,#EF9F27)"><span class="status-light is-warn"></span>' + t('扰动 {n}', { n: (preview.p1_count || 0) }) + '</span>' +
    '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--color-status-info,#2E75B6)"><span class="status-light is-idle"></span>' + t('变换 {n}', { n: (preview.p2_count || 0) }) + '</span>' +
    ((preview.dimless_count || 0) > 0 ? '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--color-legacy-7c5cbf)"><span class="status-light" style="background:var(--color-legacy-7c5cbf)"></span>' + t('无量纲化 {n}', { n: preview.dimless_count }) + '</span>' : '') +
    '<span style="color:var(--text-muted,#6c757d)">⚪ ' + t('直传 {n}', { n: (preview.p3_count || 0) }) + '</span>' +
    ((preview.affine_count || 0) > 0 ? '<span style="color:var(--color-status-info,#2E75B6)">' + t('仿射 {n}', { n: preview.affine_count }) + '</span>' : '') +
    ((preview.deviation_count || 0) > 0 ? '<span style="color:var(--color-status-info,#2E75B6)">' + t('偏差率 {n}', { n: preview.deviation_count }) + '</span>' : '') +
    ((preview.pseudonym_count || 0) > 0 ? '<span style="color:var(--color-legacy-7c5cbf)">' + t('伪名 {n}', { n: preview.pseudonym_count }) + '</span>' : '') +
    ((preview.uncovered_count || 0) > 0 ? '<span style="color:var(--danger,#E24B4A);font-weight:600">' + t('未覆盖 {n}', { n: preview.uncovered_count }) + '</span>' : '') +
    '<span style="margin-left:auto">' +
      '<button ' + gwAction('task.showDesensStrategyExplain') + ' ' +
        'style="background:none;border:1px solid var(--border);color:var(--text-secondary);padding:2px 10px;border-radius:10px;cursor:pointer;font-size:calc(11px * var(--font-scale))">ⓘ ' + t('策略说明') + '</button>' +
    '</span>' +
  '</div>';

  var canEditGlobalPolicy = typeof currentUserInfo !== 'undefined' && currentUserInfo?.role === 'admin';
  var fieldRows = preview.fields.map(function(f) {
    var lv = f.level;
    var clr = levelColors[lv] || 'var(--color-legacy-6c757d)';
    var bg  = levelBg[lv] || '#f5f5f5';
    var origStr = f.original_value != null ? String(f.original_value) : '—';
    var desStr  = f.desensitized_value != null ? String(f.desensitized_value) : '—';
    // 策略下拉选择器 — 用于交互修改字段脱敏级别（gwAction 参数走 JSON 序列化，无需手动转义单引号）
    var selectHtml = !canEditGlobalPolicy
      ? escapeHtml(t(levelLabels[lv] || lv))
      :
      '<select class="form-select" ' + gwAction.on('change', 'task.changeFieldDesensLevel', f.category || '', f.field_code || '', taskId) + ' ' +
        'style="width:auto;font-size:calc(11px * var(--font-scale));padding:2px 22px 2px 6px;background-position:right 6px center;border-radius:4px;border:1px solid ' + clr + ';' +
               'background-color:transparent;color:' + clr + ';cursor:pointer;outline:none">' +
        // V6.8 Z1：系统默认策略（仿射/偏差率）、伪名与未覆盖是管线真实结果，只能展示、不能在此选回。
        (['AFFINE', 'DEVIATION', 'PSEUDONYM', 'UNCOVERED'].indexOf(lv) >= 0
          ? '<option value="" selected disabled>' + escapeHtml(levelLabels[lv]) + '</option>' : '') +
        '<option value="P0"' + (lv === 'P0' ? ' selected' : '') + '>' + t('不外发 (P0)') + '</option>' +
        // V6.8 F2：工艺参数是调整建议的对象，统计扰动的建议值还原不回真实坐标——主进程回落仿射，此处置灰说明。
        (f.category === 'metric'
          ? '<option value="P1" disabled' + (lv === 'P1' ? ' selected' : '') + '>' + t('统计扰动 (P1)：工艺参数不可用') + '</option>'
          : '<option value="P1"' + (lv === 'P1' ? ' selected' : '') + '>' + t('统计扰动 (P1)') + '</option>') +
        '<option value="P2"' + (lv === 'P2' ? ' selected' : '') + '>' + t('区间裁剪 (P2)') + '</option>' +
        '<option value="DIMLESS"' + (lv === 'DIMLESS' ? ' selected' : '') + '>' + t('无量纲化（比值）') + '</option>' +
        '<option value="P3"' + (lv === 'P3' ? ' selected' : '') + '>' + t('原值直传 (P3)') + '</option>' +
      '</select>';
    return '<tr style="background:' + bg + '">' +
      '<td>' + escapeHtml(f.field_name || f.field_code || '') + '</td>' +
      '<td style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(categoryLabels[f.category] || f.category || '') + '</td>' +
      '<td style="font-family:var(--font-mono);font-size:calc(12px * var(--font-scale))">' + escapeHtml(origStr) + '</td>' +
      '<td style="font-family:var(--font-mono);font-size:calc(12px * var(--font-scale));color:' + clr + '">' + escapeHtml(desStr) + '</td>' +
      '<td>' + selectHtml + '</td>' +
    '</tr>';
  }).join('');

  // 三个页签统一容器尺寸（与"发送给AI的完整文本"页签对齐）：固定 height + 单层滚动，
  // 避免各页签因内部小标题/统计条等额外元素导致 max-height 计算基准不一致、切换页签时画面跳动/大小不一。
  var _DESENS_TAB_BODY_H = 'calc(70vh - 120px)';
  var _desensTabBodyOpen = 'height:' + _DESENS_TAB_BODY_H + ';overflow-y:auto';

  // P4-2: 保真度评分徽章
  var fidelityBadge = '';
  if (_previewFidelityVerified(preview.fidelity)) {
    var fi = preview.fidelity;
    var fiPct = Math.round(fi.score * 100);
    var fiColor = fiPct >= 80 ? 'var(--success,#34A853)' : fiPct >= 70 ? 'var(--warning,#EF9F27)' : 'var(--danger,#E24B4A)';
    var fiLossHtml = '';
    if (fi.loss_details.rank_losses.length > 0) {
      fiLossHtml += '<div style="margin-top:6px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('排序损失单位：') +
        fi.loss_details.rank_losses.map(function(r) { return escapeHtml(r.unit||t('无单位')) + t('（一致率 {pct}%）', { pct: Math.round(r.concordance_rate * 100) }); }).join('、') + '</div>';
    }
    if (fi.loss_details.trend_losses.length > 0) {
      fiLossHtml += '<div style="margin-top:4px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('趋势反转字段：') +
        fi.loss_details.trend_losses.slice(0,5).map(function(r) { return fieldText(r.field_code, { unit: false }); }).map(escapeHtml).join('、') + '</div>';
    }
    var fiWarning = fiPct < 70 ?
      '<div style="margin-top:8px;padding:8px 12px;background:rgba(226,75,74,0.12);border-left:3px solid var(--danger,#E24B4A);border-radius:4px;font-size:calc(11px * var(--font-scale));color:var(--danger,#E24B4A)">' +
        icon('alert',{color:'var(--warning)'}) + ' ' + t('保真度较低，大模型推理证据可能受损。建议对关键字段在脱敏规则中改用更高精度策略（如直传 P3 或无量纲化）。') +
      '</div>' : '';
    fidelityBadge =
      '<div style="margin-bottom:10px;padding:10px 14px;border:1px solid var(--border);border-radius:6px;background:var(--bg-tertiary)">' +
        '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">' +
          '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;color:' + fiColor + ';display:inline-flex;align-items:center;gap:4px">' + icon('chart',{size:13}) + t('脱敏保真度 {pct}%', { pct: fiPct }) + '</span>' +
          '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
            t('排序 {pct}%', { pct: Math.round(fi.rank_score * 100) }) + ' &nbsp;·&nbsp; ' +
            t('比值 {pct}%', { pct: Math.round(fi.ratio_score * 100) }) + ' &nbsp;·&nbsp; ' +
            t('趋势 {pct}%', { pct: Math.round(fi.trend_score * 100) }) +
          '</span>' +
          '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('{n} 个字段参与评分', { n: fi.n_fields }) + '</span>' +
        '</div>' +
        fiLossHtml +
        fiWarning +
      '</div>';
  }

  var tab1Html =
    '<div style="' + _desensTabBodyOpen + '">' +
      fidelityBadge +
      statsBar +
      ((preview.uncovered_count || 0) > 0
        ? '<div role="alert" style="margin-bottom:8px;padding:8px 12px;background:color-mix(in srgb, var(--danger) 10%, transparent);border-left:3px solid var(--danger,#E24B4A);border-radius:4px;font-size:calc(12px * var(--font-scale));color:var(--text-primary)">' +
            t('{n} 项缺少有效脱敏策略。请联系管理员补齐策略，或选择本地模型。', { n: preview.uncovered_count }) +
          '</div>'
        : '') +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:6px;padding:0 2px">' +
        icon('bulb',{size:12}) + ' ' + (canEditGlobalPolicy
          ? t('修改会更新全局字段脱敏规则，并影响使用该字段的其他任务。')
          : t('全局字段脱敏规则由管理员维护。')) +
        (hasDraft ? '<br>' + t('「发送给AI的值」取自本次真实脱敏运行；含随机噪声的策略每次重算数值会变，发送前还会逐请求展示最终正文供确认。') : '') +
      '</div>' +
      '<table class="data-table" style="font-size:calc(12px * var(--font-scale))">' +
        '<thead><tr><th>' + t('字段名称') + '</th><th>' + t('类别') + '</th><th>' + t('原始值') + '</th><th>' + t('本次预览值') + '</th><th>' + t('处理策略（可调整）') + '</th></tr></thead>' +
        '<tbody>' + fieldRows + '</tbody>' +
      '</table>' +
    '</div>';

  // ── Tab 2：完整发送文本 ──
  var tab2Html;
  if (hasDraft) {
    var templateInfo = preview.template_name ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:8px">' + t('模板：') + escapeHtml(preview.template_name) + '</div>' : '';
    tab2Html =
      '<div style="' + _desensTabBodyOpen + '">' +
        templateInfo +
        '<pre style="white-space:pre-wrap;word-break:break-word;font-size:calc(12px * var(--font-scale));font-family:var(--font-mono);background:var(--bg-tertiary);padding:16px;border-radius:6px;line-height:1.6;margin:0">' +
          escapeHtml(preview.prompt_text) +
        '</pre>' +
      '</div>';
  } else {
    tab2Html = '<div style="' + _desensTabBodyOpen + '">' + gwEmpty({ icon: 'list', title: t('无法生成脱敏请求草稿'), desc: preview.preview_error || t('请先在「提示词中心」配置并启用适合此任务类型的模板') }) + '</div>';
  }

  // ── Tab 3：易读摘要视图 ──
  var p0Fields = preview.fields.filter(function(f) { return f.level === 'P0'; });
  var grouped = { raw_material: [], metric: [], result: [], product: [] };
  preview.fields.filter(function(f) { return f.level !== 'P0'; }).forEach(function(f) {
    (grouped[f.category] || grouped['metric']).push(f);
  });
  var tab3Parts = [];
  var catOrder = ['raw_material', 'metric', 'result', 'product'];
  catOrder.forEach(function(cat) {
    var fields = grouped[cat] || [];
    if (!fields.length) return;
    var catLabel = categoryLabels[cat] || t(cat);
    var rows = fields.map(function(f) {
      var lv = f.level;
      var clr = levelColors[lv] || 'var(--color-legacy-6c757d)';
      var origStr = f.original_value != null ? String(f.original_value) : '—';
      var desStr  = f.desensitized_value != null ? String(f.desensitized_value) : '—';
      var arrow = lv !== 'P3' ? ' → <span style="color:' + clr + ';font-weight:600">' + escapeHtml(desStr) + '</span>' : '';
      return '<div style="padding:4px 0;display:flex;gap:8px;align-items:baseline;border-bottom:1px solid var(--border)">' +
        '<span style="flex:0 0 140px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(f.field_name || f.field_code) + '</span>' +
        '<span style="font-family:var(--font-mono);font-size:calc(12px * var(--font-scale))">' + escapeHtml(origStr) + arrow + '</span>' +
        '<span style="margin-left:auto;font-size:calc(11px * var(--font-scale));color:' + clr + '">[' + (levelLabels[lv] || lv) + ']</span>' +
      '</div>';
    }).join('');
    tab3Parts.push('<div style="margin-bottom:16px">' +
      '<div style="font-weight:600;font-size:calc(13px * var(--font-scale));margin-bottom:6px;color:var(--accent)">' + escapeHtml(catLabel) + '</div>' +
      rows +
    '</div>');
  });
  var tab3BlockedNote = '';
  if (p0Fields.length > 0) {
    tab3BlockedNote = '<div style="margin-bottom:16px;padding:10px 14px;background:rgba(220,38,38,0.08);border-left:3px solid var(--danger,#E24B4A);border-radius:4px;font-size:calc(12px * var(--font-scale))">' +
      '<div style="font-weight:600;color:var(--danger,#E24B4A);margin-bottom:4px;display:flex;align-items:center;gap:4px"><span class="status-light is-off"></span>' + t('本次预览已屏蔽 {n} 个字段：', { n: p0Fields.length }) + '</div>' +
      '<div style="color:var(--text-secondary)">' + p0Fields.map(function(f) { return escapeHtml(f.field_name || f.field_code); }).join('　|　') + '</div>' +
    '</div>';
  }
  var tab3Html = '<div style="' + _desensTabBodyOpen + ';padding:4px 2px">' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin-bottom:12px;line-height:1.6">' +
      previewNote +
    '</div>' +
    tab3BlockedNote +
    tab3Parts.join('') +
  '</div>';

  // ── 三 Tab 容器 ──
  var tabBtnStyle = 'padding:8px 20px;cursor:pointer;font-size:calc(12px * var(--font-scale));border:none;background:none;';
  var tabBtnActive = tabBtnStyle + 'font-weight:500;color:var(--accent);border-bottom:2px solid var(--accent);margin-bottom:-2px';
  var tabBtnInactive = tabBtnStyle + 'font-weight:400;color:var(--text-secondary)';
  // #15a：给整个预览体设固定宽度容器，避免「统计扰动 ↔ 无量纲化」等策略切换导致
  //        统计条多/少一个色块、保真度徽章出现/消失时内容宽度变化 → 弹窗尺寸抖动。
  var bodyHtml =
    '<div class="desens-preview-wrap">' +
    '<p role="status">' + escapeHtml(previewNote) + '</p>' + _twoStageNote +
    '<div style="display:flex;gap:0;border-bottom:2px solid var(--border);margin-bottom:12px">' +
      '<div id="dpTab1Btn" ' + gwAction('task.switchDesensTab', 1) + ' style="' + tabBtnActive + ';display:inline-flex;align-items:center;gap:5px">' + icon('chart') + t('字段脱敏明细') + '</div>' +
      '<div id="dpTab2Btn" ' + gwAction('task.switchDesensTab', 2) + ' style="' + tabBtnInactive + ';display:inline-flex;align-items:center;gap:5px">' + icon('list') + t('脱敏请求草稿') + '</div>' +
      '<div id="dpTab3Btn" ' + gwAction('task.switchDesensTab', 3) + ' style="' + tabBtnInactive + ';display:inline-flex;align-items:center;gap:5px">' + icon('eye',{size:13}) + ' ' + t('数据摘要（易读）') + '</div>' +
    '</div>' +
    '<div id="dpTab1Content">' + tab1Html + '</div>' +
    '<div id="dpTab2Content" style="display:none"><p style="color:var(--text-muted)">' + t('草稿按当前默认模型和任务类型生成。实际出境内容将在发送或导出前逐项确认。') + '</p>' + tab2Html + '</div>' +
    '<div id="dpTab3Content" style="display:none">' + tab3Html + '</div>' +
    '</div>';

  var footer =
    '<button class="btn btn-outline" ' + gwAction('task.desensGoBackToEdit', taskId) + '>← ' + t('返回修改') + '</button>' +
    '<div style="flex:1"></div>' +
    '<button class="btn btn-primary" ' + gwAction('task.confirmOutboundAndSend', taskId) + ' style="display:inline-flex;align-items:center;gap:6px">' + icon('check',{size:14,color:'var(--success)'}) + t('下一步：选择模型与方式 →') + '</button>';

  showModal(t('脱敏策略预览'), bodyHtml, footer, true);
};

// ── Tab 切换（3个Tab）──
window.switchDesensTab = function(n) {
  var tabs = [
    { c: document.getElementById('dpTab1Content'), b: document.getElementById('dpTab1Btn') },
    { c: document.getElementById('dpTab2Content'), b: document.getElementById('dpTab2Btn') },
    { c: document.getElementById('dpTab3Content'), b: document.getElementById('dpTab3Btn') },
  ];
  tabs.forEach(function(t, i) {
    var isActive = (i + 1) === n;
    if (t.c) t.c.style.display = isActive ? '' : 'none';
    if (t.b) {
      t.b.style.color = isActive ? 'var(--accent)' : 'var(--text-secondary)';
      t.b.style.fontWeight = isActive ? '600' : 'normal';
      t.b.style.borderBottom = isActive ? '2px solid var(--accent)' : 'none';
      t.b.style.marginBottom = isActive ? '-2px' : '';
    }
  });
};

// ── 脱敏策略说明弹窗 ──
window.showDesensStrategyExplain = function() {
  var body =
    '<div style="font-size:calc(12px * var(--font-scale));line-height:1.8">' +
      '<div style="margin-bottom:10px;color:var(--text-secondary)">' + t('本系统将字段保护分为四个等级，控制哪些数据发送给AI及如何处理：') + '</div>' +
      '<table style="width:100%;border-collapse:collapse">' +
        '<thead><tr style="background:var(--bg-tertiary)">' +
          '<th style="padding:7px 10px;text-align:left;font-size:calc(11px * var(--font-scale));border-bottom:2px solid var(--border)">' + t('级别') + '</th>' +
          '<th style="padding:7px 10px;text-align:left;font-size:calc(11px * var(--font-scale));border-bottom:2px solid var(--border)">' + t('名称') + '</th>' +
          '<th style="padding:7px 10px;text-align:left;font-size:calc(11px * var(--font-scale));border-bottom:2px solid var(--border)">' + t('行为说明') + '</th>' +
          '<th style="padding:7px 10px;text-align:left;font-size:calc(11px * var(--font-scale));border-bottom:2px solid var(--border)">' + t('适用场景') + '</th>' +
        '</tr></thead>' +
        '<tbody>' +
          '<tr style="border-bottom:1px solid var(--border)">' +
            '<td style="padding:8px 10px"><span style="color:var(--danger,#E24B4A);font-weight:700;font-size:calc(14px * var(--font-scale))">P0</span></td>' +
            '<td style="padding:8px 10px;white-space:nowrap">' + t('完全屏蔽') + '</td>' +
            '<td style="padding:8px 10px">' + t('字段完全不发送给AI，在内容中以 <code style="background:var(--bg-tertiary);padding:1px 4px">***</code> 替代') + '</td>' +
            '<td style="padding:8px 10px;color:var(--text-secondary)">' + t('价格、供应商、批次号、客户编码等商业机密') + '</td>' +
          '</tr>' +
          '<tr style="border-bottom:1px solid var(--border)">' +
            '<td style="padding:8px 10px"><span style="color:var(--warning,#EF9F27);font-weight:700;font-size:calc(14px * var(--font-scale))">P1</span></td>' +
            '<td style="padding:8px 10px;white-space:nowrap">' + t('统计扰动') + '</td>' +
            '<td style="padding:8px 10px">' + t('在原值基础上叠加 ±X% 随机噪声（如 200°C → 197.4°C），数量级/趋势不变，精确值被模糊') + '</td>' +
            '<td style="padding:8px 10px;color:var(--text-secondary)">' + t('原料性质、产品质量等非调节指标（工艺参数不可用：调整建议须能精确还原）') + '</td>' +
          '</tr>' +
          '<tr style="border-bottom:1px solid var(--border)">' +
            '<td style="padding:8px 10px"><span style="color:var(--color-status-info,#2E75B6);font-weight:700;font-size:calc(14px * var(--font-scale))">P2</span></td>' +
            '<td style="padding:8px 10px;white-space:nowrap">' + t('区间裁剪') + '</td>' +
            '<td style="padding:8px 10px">' + t('将精确数值替换为历史范围字符串 [最小值, 最大值]，隐藏真实数值同时保留工艺区间信息') + '</td>' +
            '<td style="padding:8px 10px;color:var(--text-secondary)">' + t('收率、转化率、催化剂比例等关键比例指标') + '</td>' +
          '</tr>' +
          '<tr>' +
            '<td style="padding:8px 10px"><span style="color:var(--text-muted,#6c757d);font-weight:700;font-size:calc(14px * var(--font-scale))">P3</span></td>' +
            '<td style="padding:8px 10px;white-space:nowrap">' + t('原值直传') + '</td>' +
            '<td style="padding:8px 10px">' + t('不做任何处理，原始值直接发送给AI') + '</td>' +
            '<td style="padding:8px 10px;color:var(--text-secondary)">' + t('颜色、外观、气味等非敏感描述性字段') + '</td>' +
          '</tr>' +
        '</tbody>' +
      '</table>' +
      '<div style="margin-top:12px;padding:8px 12px;background:var(--bg-tertiary);border-radius:4px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
        icon('bulb',{size:12}) + ' ' + t('预览中"发送给AI的值"取自本次真实脱敏运行；扰动与仿射的噪声每次重新抽样，以发送前完整外发预览里的值为准。') +
        '&nbsp;&nbsp;' + t('可在预览界面通过下拉菜单随时调整字段的处理级别。') +
      '</div>' +
    '</div>';
  // 策略说明是脱敏预览的辅助信息，使用 Drawer 不覆盖/销毁父预览 Modal。
  if (window.gwDrawer) {
    window.gwDrawer({ title: t('脱敏策略说明'), icon: 'info', body: body, width: '760px', parent: document.getElementById('globalModal') || undefined });
  } else {
    showModal(t('脱敏策略说明'), body, '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('关闭') + '</button>');
  }
};

// ── 返回修改：撤回 ready_for_review → draft，跳回编辑器 ──
// 状态变更走 task:transition（ready_for_review → draft 为状态机合法流转）；
// 不再用 task:update 直改 task_status——后者已在服务端被剥离（状态机是唯一状态源）。
// 退回审核/修改只接受裸 true；失败或新窗口不能借旧请求进入编辑。
var _taskReturnPending = new Set();
async function _returnTask(taskId, kind) {
  var actor = currentUserInfo, page = currentPage;
  if (!actor || !Number.isSafeInteger(actor.id) || actor.id <= 0 ||
      !Number.isSafeInteger(taskId) || taskId <= 0) return false;
  var userId = actor.id, dialog = _capOpenModal(), version = _capModalVersion;
  var editing = kind === 'edit', offline = kind === 'offline';
  if ((editing && !dialog) || (offline && dialog)) return false;
  var key = userId + ':' + taskId;
  if (_taskReturnPending.has(key)) return false;
  function current() {
    return currentUserInfo === actor && actor.id === userId && page === currentPage &&
      version === _capModalVersion && dialog === _capOpenModal();
  }
  _taskReturnPending.add(key);
  try {
    var result = await window.api.task.transition(taskId, editing ? 'draft' : 'ready_for_review', currentOperatorName);
    if (!current()) return false;
    if (result !== true) {
      showToast(t('未能确认状态变更，请刷新任务后核对。'), 'error');
      return false;
    }
  } catch (e) {
    if (current()) showToast(t('操作失败：') + gwApiErr(e, t('未能确认状态变更，请刷新任务后核对。')), 'error');
    return false;
  } finally {
    _taskReturnPending.delete(key);
  }
  if (dialog) closeModal();
  try {
    if (editing) {
      await openTaskDataEditor(taskId);
    } else {
      showToast(offline ? t('已退回待审核阶段') : t('已重置为待审核，请重新走脱敏预览流程'), 'info');
      await renderTaskCenter();
    }
  } catch (_) {
    if (currentUserInfo === actor && actor.id === userId && page === currentPage && version === _capModalVersion) {
      showToast(t('状态已变更，请刷新任务后查看。'), 'warning');
    }
  }
  return true;
}

window.desensGoBackToEdit = function(taskId) {
  return _returnTask(taskId, 'edit');
};

// ── 交互调整字段脱敏策略 ──
window.changeFieldDesensLevel = async function(category, fieldCode, newLevel, taskId) {
  if (typeof currentUserInfo === 'undefined' || currentUserInfo?.role !== 'admin') {
    showToast(t('全局字段脱敏规则由管理员维护。'), 'warning');
    return;
  }
  var strategyMap = {
    P0: { allow: false, strategy: 'mask' },
    P1: { allow: true,  strategy: 'statistical_perturbation' },
    P2: { allow: true,  strategy: 'range_clipping' },
    DIMLESS: { allow: true, strategy: 'dimensionless' }, // P4-1：无量纲化（基准来源默认 auto 级联）
    P3: { allow: true,  strategy: 'no_change' }
  };
  var cfg = strategyMap[newLevel];
  if (!cfg) return;
  try {
    var token = await requestCapabilityToken('audit:upsertRuleForField', t('修改会更新全局字段脱敏规则，并影响使用该字段的其他任务。'));
    if (!token) { await window.openDesensPreview(taskId); return; }
    var res = await window.api.audit.upsertRuleForField(category, fieldCode, cfg.strategy, cfg.allow, undefined, token);
    if (!res || res.ok === false) {
      showToast(t('更新脱敏策略失败: ') + gwApiErr(res, t('未知错误')), 'error');
      await window.openDesensPreview(taskId);
      return;
    }
    // 刷新预览 Modal（重新打开即刷新内容）
    await window.openDesensPreview(taskId);
  } catch (e) {
    showToast(t('更新脱敏策略失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// ── 选择模型与发送方式；不在此处确认出境内容 ──
window.chooseOutboundMethod = async function(taskId) {
  closeModal();
  var providers = [];
  try { providers = await window.api.model.listProviders(); } catch(e) { /* 忽略非关键回退异常 */ }
  var enabledProviders = (providers || []).filter(function(p) { return p.enabled; });
  var hasProviders = enabledProviders.length > 0;
  // 仅本地锁：沙箱或本任务锁定 local_only 时云端模型不可选（主进程入队与服务层另有同判据拦截）
  var _localOnlyReason = '';
  if (window._sandboxActive) _localOnlyReason = t('沙箱模式仅限本地模型');
  else {
    try {
      var _lockTask = await window.api.task.getById(taskId);
      if (_lockTask && _lockTask.forced_routing_policy === 'local_only') _localOnlyReason = t('本任务锁定为仅本地分析');
    } catch (e) { /* 读不到任务时由主进程按同一判据拒绝 */ }
  }
  var _cloudBlocked = function(p) { return p.provider_type !== 'local' && (!!_localOnlyReason || p.api_key_configured !== true); };
  var onlineProviders = enabledProviders.filter(function(p) { return !_cloudBlocked(p); });
  var hasOnlineProviders = onlineProviders.length > 0;
  // S1-3：默认只勾默认模型（没有默认时勾第一项）；要多模型并行分发，由使用者自己再勾
  var defaultProvider = onlineProviders.filter(function(p) { return p.is_default; })[0] || onlineProviders[0] || null;

  // ── 在线直发：模型列表子区域 ──
  var modelListHtml;
  if (hasProviders) {
    modelListHtml =
      '<div id="sendOnlineModelList" style="margin-top:8px;border:1px solid var(--border);border-radius:6px;overflow:hidden">' +
      enabledProviders.map(function(p, i) {
        var borderTop = i > 0 ? 'border-top:1px solid var(--border);' : '';
        var unavailable = _cloudBlocked(p);
        return '<label style="display:flex;align-items:center;gap:10px;padding:8px 12px;cursor:pointer;' + borderTop + '">' +
          '<input type="checkbox" class="provider-cb" value="' + escapeHtml(p.id) + '"' + (unavailable ? ' disabled' : '') + (defaultProvider && p.id === defaultProvider.id ? ' data-default="1" checked' : '') + '>' +
          '<span style="flex:1;font-size:calc(12px * var(--font-scale));font-weight:500">' + escapeHtml(p.name || t('未命名')) + '</span>' +
          '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);font-family:var(--font-mono)">' + escapeHtml(p.model_name || '') + '</span>' +
          (unavailable ? '<span class="gw-tag tag-warning">' + escapeHtml(_localOnlyReason || t('未配置凭据，在线不可用')) + '</span>' : '') +
          (p.is_default ? '<span class="gw-tag tag-success" style="font-size:calc(10px * var(--font-scale))"><span class="dot"></span>' + t('默认') + '</span>' : '') +
        '</label>';
      }).join('') +
      '</div>';
  } else {
    modelListHtml =
      '<div id="sendOnlineModelList" style="margin-top:8px;padding:10px 12px;background:var(--bg-secondary);border-radius:6px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);display:flex;align-items:center;gap:10px">' +
        '<span style="display:inline-flex;align-items:center;gap:4px">' + icon('alert', { size: 14, color: 'var(--warning)' }) + t('暂无已启用的大模型') + '</span>' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('task.goToModelConfig') + '>' + t('前往模型配置 →') + '</button>' +
      '</div>';
  }

  var _pol = (typeof currentRoutingPolicy !== 'undefined') ? currentRoutingPolicy : 'cloud_only';

  // ── 方式一：在线直发 ──
  var onlineDisabled = !hasOnlineProviders;
  var onlineDisabledReason = !hasOnlineProviders ? '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + escapeHtml(_localOnlyReason || t('在线模型不可用')) + '</span>' : '';
  if (hasProviders && !hasOnlineProviders && !_localOnlyReason) modelListHtml += '<button class="btn btn-outline btn-sm" ' + gwAction('task.goToModelConfig') + '>' + t('前往模型配置 →') + '</button>';
  var onlineBoxStyle = 'border:1px solid var(--border);border-radius:8px;padding:14px;margin-bottom:12px';

  // H6：沙箱模式——禁止数据外发（离线导出灰掉；在线直发由后端强制 local_only 本地分析）
  var _sandboxOn = !!window._sandboxActive;
  var sandboxBanner = _sandboxOn
    ? '<div style="display:flex;align-items:flex-start;gap:7px;padding:8px 12px;background:rgba(245,158,11,0.12);border:1px solid var(--warning,#f59e0b);border-radius:6px;margin-bottom:12px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
        icon('shield', { size: 14, color: 'var(--warning,#f59e0b)' }) + '<span>' + t('沙箱模式：已禁止数据外发——离线导出不可用，「在线直发」只能选择本地模型（不消耗云端额度、不污染反哺语料）。') + '</span>' +
      '</div>'
    : '';

  // ── 路由模式提示（混合模式说明本地优先 / 升级才外发）──
  var routeBanner = _pol === 'hybrid'
    ? '<div style="padding:8px 12px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);border-radius:6px;margin-bottom:12px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
        icon('shuffle',{size:13}) + ' ' + t('<strong>混合模式</strong> — 本地模型优先分析；仅当 ML 信号触发升级时，才将<strong>脱敏后</strong>数据外发云端。下方"在线直发"用于升级路径。') +
      '</div>'
    : '';

  var body = sandboxBanner + routeBanner +
    '<div style="padding:9px 12px;margin-bottom:12px;border:1px solid var(--border);border-radius:6px;background:var(--bg-secondary);font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
      t('模型和路由是选择项。首个云端请求构造后会显示完整实际出境内容；确认前不会发送。分析中的后续请求会检查标识、字段和策略，再按本次确认自动沿用或重新预览。') +
    '</div>' +
    // ── 方式一：在线直发 ──
    '<div style="' + onlineBoxStyle + '">' +
      '<label style="display:flex;align-items:center;gap:10px;cursor:pointer;margin-bottom:4px">' +
        // 问题#20：改为单选（radio），与方式二互斥——两者对应不同的状态机分支，不可同时选择
        '<input type="radio" name="sendMethod" id="chkDoOnline" value="online"' +
          (onlineDisabled ? ' disabled' : (hasProviders ? ' checked' : '')) +
          ' ' + gwAction.on('change', 'task.toggleSendMethod') + ' style="width:16px;height:16px;flex-shrink:0">' +
        '<div style="flex:1">' +
          '<div style="font-weight:600;font-size:calc(13px * var(--font-scale))">' + t('方式一：在线直发') + '</div>' +
          '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + t('通过已配置的大模型 API 直接发送脱敏数据包 → 任务进入「调用中 → 已生成」，由大模型自动产出建议') + '</div>' +
        '</div>' +
        onlineDisabledReason +
      '</label>' +
      modelListHtml +
    '</div>' +

    // ── 方式二：离线导出（与方式一互斥；H6 沙箱模式下灰掉禁用）──
    '<div style="border:1px solid var(--border);border-radius:8px;padding:14px' + (_sandboxOn ? ';opacity:0.5' : '') + '">' +
      '<label style="display:flex;align-items:center;gap:10px;cursor:' + (_sandboxOn ? 'not-allowed' : 'pointer') + ';margin-bottom:4px">' +
        '<input type="radio" name="sendMethod" id="chkExportCDP" value="offline"' + ((hasOnlineProviders || _sandboxOn) ? '' : ' checked') + (_sandboxOn ? ' disabled' : '') + ' ' + gwAction.on('change', 'task.toggleSendMethod') + ' style="width:16px;height:16px;flex-shrink:0">' +
        '<div>' +
          '<div style="font-weight:600;font-size:calc(13px * var(--font-scale))">' + t('方式二：导出 .cdp 离线文件') + (_sandboxOn ? ' <span style="color:var(--text-muted);font-weight:400;font-size:calc(11px * var(--font-scale))">' + t('（沙箱模式禁用）') + '</span>' : '') + '</div>' +
          '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + t('生成带完整性校验的最小化 CDP 数据包（不含原始测量值；文件本身不加密），通过独立外发网关联网分析 → 任务进入「等待离线结果」，需稍后回到任务中心导入处理结果文件') + '</div>' +
        '</div>' +
      '</label>' +
    '</div>' +

    '<div style="margin-top:10px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('两种外发方式二选一：分别对应「大模型自动处理」与「离线导入处理结果」两条状态机路径') + '</div>' +
    '<div style="margin-top:8px"><a href="#" ' + gwAction('task.openDesensPreview', taskId) + ' style="font-size:calc(12px * var(--font-scale))">' + t('调整脱敏策略') + '</a></div>';

  var footer =
    '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('task.executeSubmitTask', taskId) + '>' + t('继续分析') + '</button>';

  showModal(t('选择模型与外发方式'), body, footer);
};

// 兼容旧委托入口；选择阶段不代表批准具体出境正文。
window.confirmOutboundAndSend = window.chooseOutboundMethod;

// 问题#20：两种外发方式互斥（radio）——切换时联动模型列表可用性
window.toggleSendMethod = function() {
  var online = document.getElementById('chkDoOnline');
  var isOnline = !!(online && online.checked);
  var list = document.getElementById('sendOnlineModelList');
  if (list) list.style.opacity = isOnline ? '1' : '0.4';
  // 切回在线直发时恢复「只勾默认模型」；切到离线导出时全部取消
  document.querySelectorAll('.provider-cb').forEach(function(cb) { cb.checked = isOnline && !cb.disabled && cb.getAttribute('data-default') === '1'; });
};

// ── 执行提交（在线 / 离线 二选一） ──
window.executeSubmitTask = async function(taskId) {
  var chkOnline = document.getElementById('chkDoOnline');
  var chkExport = document.getElementById('chkExportCDP');
  var doOnline = chkOnline && chkOnline.checked;
  var doExport = chkExport && chkExport.checked;

  if (!doOnline && !doExport) {
    showToast(t('请选择一种外发方式（二选一）'), 'warning');
    return;
  }

  // F 多模型：在线直发时读取勾选的 provider id 列表（0 拦截 / 1 单发 / ≥2 并行分发）
  var selectedProviderIds = [];
  if (doOnline) {
    document.querySelectorAll('.provider-cb:checked').forEach(function(cb) {
      if (cb.value && !cb.disabled) selectedProviderIds.push(cb.value);
    });
    if (selectedProviderIds.length === 0) {
      showToast(t('请至少勾选一个大模型'), 'warning');
      return;
    }
  }

  closeModal();

  if (doExport) {
    var cdpCapToken = await requestCapabilityToken('cdp:export', t('导出 CDP 数据包将发送最小化任务结构与允许回写字段；不含原始测量值，文件本身不加密'));
    if (!cdpCapToken) { doExport = false; }
    if (cdpCapToken) {
      try {
        var exportResult = await window.api.cdp.export(taskId, '', {
          includeStrategyJson: true, includeMetrics: true,
          includeStageResults: true, includeProductResults: true
        }, cdpCapToken);
        if (exportResult && exportResult.canceled) {
          showToast(t('已取消导出'), 'info');
          doExport = false; // 取消时不推进状态
        } else if (exportResult && exportResult.ok) {
          showToast(t('.cdp 文件已导出：') + exportResult.filePath, 'success');
          if (!doOnline) {
            // 主进程先推进状态、再写文件；渲染层不能在文件落地后补一次可能失败的迁移。
            renderTaskCenter();
          }
        } else {
          var errMsg = (exportResult && exportResult.error) ? exportResult.error : t('未知错误');
          showToast(t('导出失败: ') + errMsg, 'error');
          doExport = false;
        }
      } catch (e) { showToast(t('导出失败: ') + gwApiErr(e, t('未知错误')), 'error'); doExport = false; }
    }
  }

  if (doOnline) {
    // 单选编号同样传入，不能退回到另一默认模型。
    await callModel(taskId, selectedProviderIds);
  }
};

// ── 重试失败任务 ──
window.retryCallModel = async function(taskId) {
  showModal(
    t('选择重试方式'),
    '<div style="font-size:calc(13px * var(--font-scale));line-height:1.8;color:var(--text-secondary)">' +
      '<div style="margin-bottom:8px"><b style="color:var(--text-primary)">' + t('直接重调') + '</b>' + t('：保持现有数据不变，直接选择模型重新外发') + '</div>' +
      '<div><b style="color:var(--text-primary)">' + t('重新审核') + '</b>' + t('：将任务退回至脱敏预览阶段，可检查/修改数据后重新外发') + '</div>' +
    '</div>',
    '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-warning" style="margin-left:8px" ' + gwAction('task.retryDirectConfirm', taskId) + '>' + t('直接重调') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('task.resetToReviewConfirm', taskId) + '>' + t('重新审核') + '</button>'
  );
};

// 重置任务回脱敏预览阶段（analysis_failed → ready_for_review）
window.resetTaskToReview = function(taskId) {
  return _returnTask(taskId, 'retry');
};

// ── 完成反馈 ──
window.completeFeedback = async function(taskId) {
  // 兼容旧的 inline 调用：不能再仅流转状态而跳过执行反馈、偏差修正与审计事务。
  if (typeof showFeedbackModal === 'function') return showFeedbackModal(taskId);
  showToast(t('请在决策中心填写执行反馈后再完成闭环'), 'warning');
};

// ── 开始复盘 ──
// 用户反馈"开始复盘→生成复盘报告"是两次连续点击且中间一步（开始复盘）只是
// 纯状态流转、无任何数据产出，体感重复。这里合并为一次点击：
// 状态流转 feedback_completed→reviewing 成功后立即直接打开复盘报告生成弹窗
// （状态变更后读取本次决策汇总和实际待办，不在复盘页重新生成经验）。
// 仍保留 reviewing 中间态本身（审计日志 REVIEW_STARTED 照常写入），只是不再需要用户
// 单独点开它——这样既消除了多余点击，又不破坏状态机/审计链路的完整性。
var _taskReviewRequests = new Set();
function _taskReviewOwner(taskId) {
  var actor = currentUserInfo, userId = actor && actor.id, page = currentPage;
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(taskId) || taskId <= 0 || !page) return null;
  return { key:userId + ':' + taskId, same:function() {
    return currentUserInfo === actor && actor.id === userId && currentPage === page;
  } };
}

function _taskReviewCounts(summary) {
  if (summary === null) return true; // 没有建议的任务允许照常复盘。
  if (!summary || !Number.isSafeInteger(summary.total_recommendations) || summary.total_recommendations <= 0 ||
      !Array.isArray(summary.deviations) || summary.deviations.length !== summary.total_recommendations ||
      typeof summary.overall_conclusion !== 'string') return false;
  var counts = [summary.accepted_count, summary.partially_accepted_count, summary.rejected_count, summary.pending_count];
  return counts.every(function(n){ return Number.isSafeInteger(n) && n >= 0; }) &&
    counts.reduce(function(sum,n){ return sum+n; },0) === summary.total_recommendations;
}

window.startReview = async function(taskId) {
  var owner = _taskReviewOwner(taskId), version = _capModalVersion;
  if (!owner || _taskReviewRequests.has(owner.key) || _capOpenModal()) return false;
  function current() { return owner.same() && version === _capModalVersion && !_capOpenModal(); }
  var btn = document.getElementById('tsr-' + taskId);
  var previous = btn && btn.textContent;
  if (btn) { btn.style.pointerEvents = 'none'; btn.style.opacity = '0.6'; btn.textContent = t('处理中…'); }
  _taskReviewRequests.add(owner.key);
  try {
    var ok = await window.api.task.transition(taskId, 'reviewing', currentOperatorName);
    if (!current()) return false;
    if (ok !== true) {
      showToast(t('操作失败：当前任务状态不允许开始复盘，请刷新后重试'), 'error');
      return false;
    }
    await openReviewModal(taskId);
    return true;
  } catch (e) {
    if (current()) showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error');
    return false;
  } finally {
    _taskReviewRequests.delete(owner.key);
    if (btn) { btn.style.pointerEvents = ''; btn.style.opacity = ''; btn.textContent = previous; }
  }
};

// ── 复盘报告 Modal ──
var _taskReviewSession = null;

function _taskReviewIsActive(session) {
  return !!(session && _taskReviewSession === session && session.owner.same() && session.version === _capModalVersion &&
    document.getElementById('globalModal') === session.dialog && !session.dialog.classList.contains('closing'));
}

function _taskReviewFooter(session, focusAction) {
  var footer = session.dialog.querySelector('.modal-footer');
  if (!footer) return;
  if (session.confirming) {
    footer.innerHTML = '<span role="status">' + t('保存本次决策复盘？采纳不代表已经执行或有效。') + '</span>' +
      '<button class="btn btn-outline" ' + gwAction('task.cancelCompleteReview', session.taskId) + (session.busy ? ' disabled' : '') + '>' + t('返回复盘') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('task.confirmCompleteReview', session.taskId) + (session.busy ? ' disabled' : '') + '>' +
        t(session.busy ? '提交中…' : '确认完成') + '</button>';
  } else {
    footer.innerHTML = '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('关闭') + '</button>' +
      (session.canComplete ? '<button class="btn btn-primary" ' + gwAction('task.doCompleteReview', session.taskId) + '>' +
        icon('check', { size: 14 }) + t('完成复盘') + '</button>' : '');
  }
  var focus = focusAction && footer.querySelector('[data-action="' + focusAction + '"]');
  if (focus) focus.focus();
}

function _taskReviewCancelCompletion(taskId) {
  var session = _taskReviewSession;
  if (!_taskReviewIsActive(session) || session.taskId !== taskId || !session.confirming || session.busy) return;
  session.confirming = false;
  _taskReviewFooter(session, 'task.doCompleteReview');
}

function _taskReviewDraftHtml(draft) {
  var id = draft.draft_id;
  var negative = draft.polarity === 'negative';
  var action = negative ? draft.forbidden_action : draft.recommended_action;
  var signal = negative ? draft.risk_signal : draft.success_signal;
  return '<div class="gw-card" data-review-draft="' + id + '">' +
    '<p><strong>' + escapeHtml(draft.experience_title) + '</strong></p>' +
    '<p>' + escapeHtml(draft.basis_text || '') + '</p>' +
    '<details><summary>' + t('查看并编辑草稿') + '</summary>' +
    '<label>' + t('标题') + '<input class="form-input" data-draft-field="title" maxlength="200" value="' + escapeHtml(draft.experience_title) + '"></label>' +
    '<label>' + t(negative ? '禁止动作' : '推荐动作') +
      '<textarea class="form-textarea" data-draft-field="action" maxlength="2000" rows="2">' + escapeHtml(action || '') + '</textarea></label>' +
    '<label>' + t(negative ? '风险信号' : '成功信号') +
      '<input class="form-input" data-draft-field="signal" maxlength="1000" value="' + escapeHtml(signal || '') + '"></label>' +
    '</details>' +
    '<button class="btn btn-primary btn-xs" ' + gwAction('task.decideReviewDraft', id, 'confirm') + '>' + t('确认入库') + '</button> ' +
    '<button class="btn btn-outline btn-xs" ' + gwAction('task.decideReviewDraft', id, 'ignore') + '>' + t('忽略草稿') + '</button>' +
  '</div>';
}

window.openReviewModal = async function(taskId) {
  var owner = _taskReviewOwner(taskId);
  if (!owner) return;
  var body = '<div class="loading" style="padding:24px"><div class="spinner"></div></div>';
  showModal(t('任务 #{id} — 复盘报告', { id: taskId }), body,
    '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('关闭') + '</button>');
  var dialog = document.getElementById('globalModal');
  if (!dialog) return;
  var session = { owner:owner, version:_capModalVersion, taskId: taskId, dialog: dialog, drafts: new Map(), pending: new Set(), confirming: false, canComplete: false, busy: false };
  _taskReviewSession = session;
  // 确认在同一弹层内切换。返回、Esc 和点关闭都先取消确认，不丢复盘内容或编辑中的草稿。
  var cancelWhenConfirming = function(ev) {
    if (!session.confirming || !_taskReviewIsActive(session)) return;
    if (ev.type === 'keydown' && ev.key !== 'Escape') return;
    if (ev.type === 'click' && ev.target !== dialog && (!ev.target.closest || !ev.target.closest('.modal-close'))) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    _taskReviewCancelCompletion(taskId);
  };
  dialog.addEventListener('keydown', cancelWhenConfirming, true);
  dialog.addEventListener('cancel', cancelWhenConfirming, true);
  dialog.addEventListener('click', cancelWhenConfirming, true);

  try {
    var values = await Promise.all([
      window.api.loop.generateDeviationSummary(taskId),
      window.api.experienceDraft.list({ task_id: taskId }),
      window.api.task.getById(taskId),
      (window.api.audit && window.api.audit.listAuditLogsByTask)
        ? window.api.audit.listAuditLogsByTask(taskId).catch(function() { return []; }) : [],
    ]);
    if (!_taskReviewIsActive(session)) return;
    var summary = values[0];
    var draftResult = values[1];
    var task = values[2];
    var _reviewAuditLogs = values[3];
    if (!task || task.id !== taskId || !_taskReviewCounts(summary) ||
        !draftResult || draftResult.ok !== true || !draftResult.data || !Array.isArray(draftResult.data.items) ||
        draftResult.data.count !== draftResult.data.items.length) {
      throw new Error(t('无法读取当前任务或经验草稿，请重试。'));
    }
    var drafts = draftResult.data.items.filter(function(draft) {
      return draft && draft.source_task_id === taskId && draft.status === 'pending' &&
        Number.isSafeInteger(draft.draft_id) && draft.draft_id > 0;
    });
    if (drafts.length !== draftResult.data.items.length) throw new Error(t('无法读取当前任务或经验草稿，请重试。'));
    if (new Set(drafts.map(function(draft){ return draft.draft_id; })).size !== drafts.length) {
      throw new Error(t('无法读取当前任务或经验草稿，请重试。'));
    }
    drafts.forEach(function(draft) { session.drafts.set(draft.draft_id, draft); });

    var html = '';
    if (window.ThreeTierDisclosure && typeof window.ThreeTierDisclosure.renderMlNotUsedDisclosure === 'function') {
      var _reviewMlNotUsedDisclosure = window.ThreeTierDisclosure.renderMlNotUsedDisclosure(_reviewAuditLogs, { taskId: taskId });
      if (_reviewMlNotUsedDisclosure) {
        html += '<div class="five-part-section" style="margin-bottom:16px"><h4>' + t('本次模型参考') + '</h4>' + _reviewMlNotUsedDisclosure + '</div>';
      }
    }
    // 偏差摘要
    if (summary) {
      var resultColor = summary.rejected_count === summary.total_recommendations ? 'var(--danger)' :
        (summary.rejected_count > 0 || summary.partially_accepted_count > 0 || summary.pending_count > 0)
          ? 'var(--warning)' : 'var(--text-secondary)';
      html += '<div style="padding:12px;background:var(--bg-secondary);border-radius:6px;margin-bottom:16px">' +
        '<div style="font-weight:700;margin-bottom:8px;display:flex;align-items:center;gap:6px">' + icon('chart', { size: 15 }) + t('决策汇总') + '</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:16px;font-size:calc(12px * var(--font-scale));margin-bottom:8px">' +
          '<span>' + t('总建议：') + '<b>' + escapeHtml(summary.total_recommendations) + '</b></span>' +
          '<span style="color:var(--success)">' + t('采纳：') + '<b>' + escapeHtml(summary.accepted_count) + '</b></span>' +
          '<span style="color:var(--warning)">' + t('部分：') + '<b>' + escapeHtml(summary.partially_accepted_count) + '</b></span>' +
          '<span style="color:var(--danger)">' + t('驳回：') + '<b>' + escapeHtml(summary.rejected_count) + '</b></span>' +
          '<span>' + t('待决：') + '<b>' + escapeHtml(summary.pending_count) + '</b></span>' +
        '</div>' +
        '<p style="font-size:calc(12px * var(--font-scale));color:' + resultColor + '">' + escapeHtml(summary.overall_conclusion) + '</p>' +
        (summary.deviations.length > 0 ?
          '<details style="margin-top:8px"><summary style="font-size:calc(11px * var(--font-scale));cursor:pointer;color:var(--text-secondary)">' + t('查看偏差明细（{n}条）', { n: summary.deviations.length }) + '</summary>' +
          '<table class="data-table" style="margin-top:6px;font-size:calc(11px * var(--font-scale))"><thead><tr><th>' + t('推荐编码') + '</th><th>' + t('目标') + '</th><th>' + t('建议范围') + '</th><th>' + t('决策记录') + '</th></tr></thead><tbody>' +
          summary.deviations.map(function(d) {
            return '<tr>' +
              '<td style="font-family:var(--font-mono)">' + escapeHtml(d.recommendation_code) + '</td>' +
              '<td>' + escapeHtml((d.goal_text || '').substring(0, 40)) + '</td>' +
              '<td>' + escapeHtml(d.suggested_range) + '</td>' +
              '<td style="white-space:normal;overflow-wrap:anywhere">' + escapeHtml(d.deviation_description) + '</td>' +
            '</tr>';
          }).join('') +
          '</tbody></table></details>' : '') +
      '</div>';
    } else {
      html += '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale));margin-bottom:12px">' + t('暂无偏差摘要数据（可能没有已决策的建议）') + '</div>';
    }

    html += '<h4>' + t('待确认经验草稿') + '</h4>' +
      '<div class="review-drafts">' + (drafts.length ? drafts.map(_taskReviewDraftHtml).join('') :
        '<p>' + t('本任务没有待确认的经验草稿。') + '</p>') + '</div>';
    var modalBody = dialog.querySelector('.modal-body');
    if (modalBody) modalBody.innerHTML = html;
    if (summary && summary.pending_count > 0 && modalBody) modalBody.innerHTML += '<p role="status">' + t('还有建议待决，请先核对。') + '</p>';
    session.canComplete = task.task_status === 'reviewing' && !task.is_archived && (!summary || !(summary.pending_count > 0));
    _taskReviewFooter(session);
  } catch (e) {
    if (!_taskReviewIsActive(session)) return;
    var modalBody = dialog.querySelector('.modal-body');
    if (modalBody) modalBody.innerHTML = '<div role="alert">' + t('生成报告失败: ') + escapeHtml(e.message || '') + '</div>' +
      '<button class="btn btn-outline" ' + gwAction('task.openReviewModal', taskId) + '>' + t('重试') + '</button>';
  }
};

window.doCompleteReview = function(taskId) {
  var session = _taskReviewSession;
  if (!_taskReviewIsActive(session) || session.taskId !== taskId || !session.canComplete || session.busy || session.pending.size) return;
  session.confirming = true;
  _taskReviewFooter(session, 'task.cancelCompleteReview');
};

async function _taskConfirmCompleteReview(taskId) {
  var session = _taskReviewSession;
  if (!_taskReviewIsActive(session) || session.taskId !== taskId || !session.confirming || !session.canComplete ||
      session.busy || session.pending.size) return false;
  session.busy = true;
  _taskReviewFooter(session);
  try {
    var res = await window.api.loop.completeReview(taskId, currentOperatorName);
    if (!_taskReviewIsActive(session)) return false;
    // 03-B 的原子复盘返回 ReviewResult；不能把空对象或错误包当成成功。
    var summary = res && res.deviation_summary;
    var difference = summary && (summary.partially_accepted_count > 0 ||
      (summary.accepted_count > 0 && summary.rejected_count > 0));
    if (!res || res.ok !== undefined || res.errorCode || !_taskReviewCounts(summary) ||
        (summary && summary.pending_count > 0) || !Array.isArray(res.experience_drafts) ||
        !res.experience_drafts.every(function(d){ return d && d.source_task_id === taskId; }) ||
        !(res.case_review_id === null || (difference && Number.isSafeInteger(res.case_review_id) && res.case_review_id > 0))) {
      showToast(t('未收到复盘完成回执，请重新打开任务核实。'), 'error');
      return false;
    }
    var active = _taskReviewIsActive(session);
    if (active) closeModal();
    showToast(t('复盘完成！') + (res.case_review_id ? t('案例复盘 #{id} 已创建。', { id: res.case_review_id }) : ''), 'success');
    if (active) setTimeout(function() {
      if (!session.owner.same() || session.version !== _capModalVersion) return;
      if (currentPage === 'page-feedback-center' && typeof renderFeedbackCenter === 'function') renderFeedbackCenter();
      else if (currentPage === 'page-task-center') renderTaskCenter();
    }, 420);
    return true;
  } catch (_error) {
    if (_taskReviewIsActive(session)) showToast(t('未收到复盘完成回执，请重新打开任务核实。'), 'error');
    return false;
  } finally {
    session.busy = false;
    if (_taskReviewIsActive(session)) {
      session.confirming = false;
      _taskReviewFooter(session, 'task.doCompleteReview');
    }
  }
};

async function _taskDecideReviewDraft(draftId, decision) {
  var session = _taskReviewSession;
  if (!_taskReviewIsActive(session) || !session.drafts.has(draftId) || session.pending.has(draftId) ||
      session.confirming || session.busy || (decision !== 'confirm' && decision !== 'ignore')) return false;
  var row = session.dialog.querySelector('[data-review-draft="' + draftId + '"]');
  if (!row) return false;
  var controls = row.querySelectorAll('button,input,textarea');
  session.pending.add(draftId);
  controls.forEach(function(control) { control.disabled = true; });
  try {
    var receipt;
    if (decision === 'confirm') {
      var read = function(field) {
        var input = row.querySelector('[data-draft-field="' + field + '"]');
        return input ? input.value.trim() || null : null;
      };
      receipt = await window.api.experienceDraft.confirm({
        draft_id: draftId, experience_title: read('title'), action_text: read('action'), signal_text: read('signal'),
      });
    } else {
      receipt = await window.api.experienceDraft.ignore({ draft_id: draftId });
    }
    if (!_taskReviewIsActive(session)) return false;
    var done = receipt && receipt.ok === true && receipt.data &&
      (decision === 'confirm' ? Number.isSafeInteger(receipt.data.experience_id) && receipt.data.experience_id > 0 :
        receipt.data.ignored === true);
    if (!done) {
      showToast(t('操作失败: ') + gwApiErr(receipt, t('未知错误')), 'error');
      if (!(receipt && receipt.errorCode === 'DRAFT_NOT_PENDING')) return false;
    } else {
      showToast(decision === 'confirm' ? t('经验已确认入库') : t('已忽略该草稿'), 'success');
    }
    if (_taskReviewIsActive(session)) {
      session.drafts.delete(draftId);
      row.remove();
      var list = session.dialog.querySelector('.review-drafts');
      if (list && !session.drafts.size) list.innerHTML = '<p>' + t('本任务没有待确认的经验草稿。') + '</p>';
    }
    return !!done;
  } catch (e) {
    if (_taskReviewIsActive(session)) showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error');
    return false;
  } finally {
    session.pending.delete(draftId);
    controls.forEach(function(control) { control.disabled = false; });
  }
}

// ── 归档（feedback_completed/review_completed → archived，状态机终态）──────────
// 架构说明（2026-06-22 拆分后）：
//   「归档」= task_status → 'archived'（状态机终态/结案，不可逆，作为 ML 训练数据源①）
//   「移入回收站」= is_archived=1（软隐藏标记，可恢复）——与结案彻底解耦，互不写入。
// 结案任务【不再】软归档：留在反馈结果中心，默认活跃列表剔除 archived（不混在待反馈里），
// 选「已归档」筛选项即可查看，报告/ML 记录照常从行菜单看。回收站只装手动「移入回收站」的任务。
window.archiveTask = function(taskId) {
  var owner = _taskReviewOwner(taskId), version, consumed = false;
  if (!owner || _taskReviewRequests.has(owner.key) || _capOpenModal()) return;
  function current() { return owner.same() && version === _capModalVersion && !_capOpenModal(); }
  showConfirmModal(
    t('确认将此任务归档（结案）？归档后任务进入终态（不可逆）。之后可在「反馈结果中心 → 已归档」页签查看，并从行菜单查看报告/ML 归档记录。'),
    async function() {
      if (consumed || !current() || _taskReviewRequests.has(owner.key)) return false;
      consumed = true;
      _taskReviewRequests.add(owner.key);
      try {
        var task = await window.api.task.getById(taskId);
        if (!current()) return false;
        var expected = task && task.task_status;
        if (!task || task.id !== taskId || task.is_archived ||
            (expected !== 'feedback_completed' && expected !== 'review_completed')) {
          showToast(t('归档失败：当前任务状态不允许归档，请刷新后重试'), 'error');
          return false;
        }
        var ok = await window.api.task.transition(taskId, 'archived', currentOperatorName, {
          expected_status: expected,
          idempotency_key: 'task-archive:' + taskId + ':' + expected
        });
        if (!current()) return false;
        if (ok !== true) {
          showToast(t('未能确认状态变更，请刷新任务后核对。'), 'error');
          return false;
        }
        showToast(t('任务已归档（结案），可在「反馈结果中心 → 已归档」查看'), 'success');
        setTimeout(function() {
          if (!current()) return;
          if (currentPage === 'page-task-center') renderTaskCenter();
          else if (currentPage === 'page-feedback-center' && typeof renderFeedbackCenter === 'function') renderFeedbackCenter();
        }, 220);
        return true;
      } catch (e) {
        if (current()) showToast(t('归档失败: ') + gwApiErr(e, t('未知错误')), 'error');
        return false;
      } finally { _taskReviewRequests.delete(owner.key); }
    }
  );
  version = _capModalVersion;
};

// ── 专家决策入口 ──
window.openExpertDecision = function(taskId) {
  return window.openDecisionForTask(taskId);
};

// ── 离线结果接收 Modal（多文件选择版）───────────────────────────────────────
window.showReceiveOfflineResultModal = function(taskId) {
  var body =
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:14px">' +
      t('选择网关程序返回的结果文件（支持 <code>.cdpr</code> / <code>.json</code>，<strong>可同时选择多个</strong>对应不同模型的返回文件）。') +
      t('系统将合并全部推荐记录，每条建议自动标注来源模型。') +
    '</div>' +
    // ⚠ 一个元素只能挂一个 data-action（委托层单属性设计，重复属性会被 HTML 静默丢弃）。
    //   hover 高亮改由 CSS .gw-filepick-area:hover 承担，勿再往此标签加 gwAction.on。
    '<div id="offlineFilePickArea" class="gw-filepick-area" ' +
      gwAction('task.pickOfflineResultFile', taskId) + '>' +
      '<div style="margin-bottom:8px;color:var(--text-muted)">' + icon('folder',{size:30}) + '</div>' +
      '<div style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + t('点击选择结果文件（可多选）') + '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:4px">' + t('支持 .cdpr（网关结果）和 .json（标准结果）· 按住 Ctrl/Shift 多选') + '</div>' +
    '</div>' +
    '<div id="offlineFileStatus" style="margin-top:10px;display:none"></div>';

  var footer =
    '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-warning" style="margin-left:8px" ' + gwAction('task.cancelOfflineExport', taskId) + '>' + t('退回待审核') + '</button>' +
    '<button id="offlineSubmitBtn" class="btn btn-primary" style="margin-left:8px;display:none" ' +
      gwAction('task.submitOfflineResult', taskId) + '>' + t('导入结果') + '</button>';

  showModal(t('导入离线分析结果 — 任务 #{id}', { id: taskId }), body, footer);
  window._offlineResultFiles = []; // 存储 [{fileName, jsonText}, ...]
};

window.pickOfflineResultFile = async function(taskId) {
  var pickArea = document.getElementById('offlineFilePickArea');
  var statusEl = document.getElementById('offlineFileStatus');
  var submitBtn = document.getElementById('offlineSubmitBtn');
  if (pickArea) { pickArea.style.pointerEvents = 'none'; pickArea.style.borderColor = 'var(--accent-color,var(--accent))'; }
  try {
    var res = await window.api.cdp.pickResultFile();
    if (!res || res.canceled) {
      if (pickArea) { pickArea.style.pointerEvents = ''; pickArea.style.borderColor = ''; }
      return;
    }

    if (res.ok && res.files && res.files.length > 0) {
      // 合并新选文件（避免重复文件名）
      var existing = window._offlineResultFiles || [];
      res.files.forEach(function(f) {
        if (!existing.find(function(e) { return e.fileName === f.fileName; })) {
          existing.push(f);
        }
      });
      window._offlineResultFiles = existing;

      // 构建文件列表展示
      var listHtml = '';
      existing.forEach(function(f) {
        listHtml += '<div style="display:flex;align-items:center;gap:8px;padding:6px 10px;' +
          'border-bottom:1px solid var(--border);font-size:calc(12px * var(--font-scale))">' +
          icon('check', { size: 14, color: 'var(--success,#27ae60)' }) +
          '<span style="flex:1;color:var(--text-primary);font-weight:500">' + escapeHtml(f.fileName) + '</span>' +
          '</div>';
      });
      // 若有解析失败的文件也展示
      if (res.errors && res.errors.length > 0) {
        res.errors.forEach(function(e) {
          listHtml += '<div style="display:flex;align-items:center;gap:8px;padding:6px 10px;' +
            'border-bottom:1px solid var(--border);font-size:calc(12px * var(--font-scale))">' +
            icon('alert', { size: 14, color: 'var(--danger,#e74c3c)' }) +
            '<span style="flex:1;color:var(--text-primary)">' + escapeHtml(e.fileName) + '</span>' +
            '<span style="color:var(--danger,#e74c3c);font-size:calc(11px * var(--font-scale))">' + escapeHtml(e.error) + '</span>' +
            '</div>';
        });
      }

      if (statusEl) {
        statusEl.style.display = 'block';
        statusEl.innerHTML =
          '<div style="border:1px solid var(--border);border-radius:6px;overflow:hidden">' +
            '<div style="padding:8px 10px;background:var(--bg-secondary);font-size:calc(11px * var(--font-scale));font-weight:600;color:var(--text-secondary);' +
              'display:flex;justify-content:space-between;align-items:center">' +
              '<span>' + t('已选 {n} 个文件', { n: existing.length }) + '</span>' +
              '<span style="cursor:pointer;color:var(--accent);font-size:calc(11px * var(--font-scale))" ' +
                gwAction('task.clearOfflineFiles') + '>' + t('清空重选') + '</span>' +
            '</div>' +
            listHtml +
          '</div>' +
          '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-top:6px;text-align:center">' +
            t('再次点击上方区域可继续追加文件 · 确认无误后点击「导入结果」') +
          '</div>';
      }
      if (pickArea) { pickArea.style.borderColor = 'var(--color-legacy-27ae60)'; pickArea.style.pointerEvents = ''; }
      if (submitBtn) submitBtn.style.display = '';

    } else {
      // 所有文件都解析失败
      if (statusEl) {
        statusEl.style.display = 'block';
        var errMsg = res.errors && res.errors.length > 0
          ? res.errors.map(function(e) { return escapeHtml(e.fileName) + '：' + escapeHtml(e.error); }).join('<br>')
          : escapeHtml(res.error || t('文件读取失败'));
        statusEl.innerHTML =
          '<div style="padding:10px 14px;background:rgba(220,38,38,0.08);border:1px solid var(--danger,#e74c3c);border-radius:6px;font-size:calc(12px * var(--font-scale));color:var(--danger,#e74c3c)">' +
            '<strong style="display:inline-flex;align-items:center;gap:4px">' + icon('alert', { size: 14, color: 'var(--danger,#e74c3c)' }) + t('以下文件解析失败：') + '</strong><br>' + errMsg +
          '</div>';
      }
      if (pickArea) { pickArea.style.borderColor = 'var(--color-legacy-e74c3c)'; pickArea.style.pointerEvents = ''; }
    }
  } catch (e) {
    if (statusEl) {
      statusEl.style.display = 'block';
      statusEl.innerHTML = '<div style="font-size:calc(12px * var(--font-scale));color:var(--danger,#e74c3c);padding:8px">' + t('操作失败：') + escapeHtml(e.message || '') + '</div>';
    }
    if (pickArea) { pickArea.style.pointerEvents = ''; pickArea.style.borderColor = ''; }
  }
};

window.submitOfflineResult = async function(taskId) {
  var files = window._offlineResultFiles || [];
  if (!files.length) { showToast(t('请先选择结果文件'), 'error'); return; }
  var btn = document.getElementById('offlineSubmitBtn');
  if (btn) { btn.disabled = true; btn.textContent = t('导入中…'); }
  try {
    var jsonTexts = files.map(function(f) { return f.jsonText; });
    var res = await window.api.task.receiveOfflineResult(taskId, jsonTexts, currentOperatorName);
    if (res && res.ok) {
      closeModal();
      window._offlineResultFiles = [];
      showToast(
        t('已合并 {fc} 个模型文件，共导入 {rc} 条推荐，任务进入专家决策阶段', { fc: res.file_count, rc: res.rec_count }),
        'success'
      );
      renderTaskCenter();
    } else {
      showToast(t('导入失败：') + gwApiErr(res, t('格式错误')), 'error');
      if (btn) { btn.disabled = false; btn.textContent = t('导入结果'); }
    }
  } catch (e) {
    showToast(t('导入失败：') + gwApiErr(e, t('未知错误')), 'error');
    if (btn) { btn.disabled = false; btn.textContent = t('导入结果'); }
  }
};

window.cancelOfflineExport = function(taskId) {
  var actor = currentUserInfo, page = currentPage, version;
  if (!actor || !_capOpenModal()) return;
  var userId = actor.id;
  showConfirmModal(t('将任务退回待审核？这只改变任务状态，不能收回已导出的文件。'), function() {
    // _executeConfirm closes the confirmation before invoking this callback.
    if (actor !== currentUserInfo || actor.id !== userId || page !== currentPage || version !== _capModalVersion) return false;
    return _returnTask(taskId, 'offline');
  }, false);
  version = _capModalVersion;
};

// ── 分析报告 ────────────────────────────────────────────────────────────────
var _taskReportExportBusy = false;
var _taskReportTaskId = null;
var _ctReportRequest = 0;
var _ctVerificationRequest = 0;
var _ctReportOwner = null;
var _ctReportPreview = null;
// 临时版本标记，不是分析时的全量输入快照。只带已有标识，不传正文、原因或日志。
function _ctPreviewMarker(task, snapshots, gate, digest) {
  if (!snapshots || !gate || gate.ok !== true || !_ctTaskRows(gate.data, task.id) || gate.data.length > 1) return null;
  var d = snapshots[0], g = gate.data[0];
  if ((d && !d.snapshot_id) || (g && !g.id)) return null;
  var marker = [task.id, task.task_code, task.process_code, task.production_batch_id,
    d ? [d.snapshot_id, d.raw_input_hash] : null,
    g ? [g.id, g.snapshot_sha256, g.snapshot_status, g.invalidated_at] : null];
  if (digest !== undefined) marker.push(digest);
  return JSON.stringify(marker);
}
function _ctExportRequest() {
  return { entity_type: 'task', entity_id: _taskReportTaskId, report_type: 'formal_task_analysis', preview: _ctReportPreview };
}
function _ctReportStillOpen() {
  if (_ctReportOwner && _ctReportOwner()) return true;
  if (document.getElementById('taskReportOverlay')) window.closeTaskReport();
  return false;
}
function _ctTaskRows(rows, taskId) {
  return Array.isArray(rows) && rows.every(function(row) {
    return row && !Array.isArray(row) && row.task_id === taskId;
  });
}
function _ctSameReportTask(task, detail) {
  // Both reads project getTaskById; getDetail may return after a state or batch change.
  // Do not compare the unread marker; viewing the task can clear it.
  var fields = ['task_code','task_name','task_type','creator_name','created_at','updated_at',
    'confidentiality_level','target_summary','constraint_summary','process_code','cycle_id',
    'linked_batch_code','production_batch_id','task_status','review_status','feedback_status',
    'analysis_completed_at','is_archived','data_origin'];
  if (!fields.every(function(key) { return task[key] === detail.task[key]; })) return false;
  return ['raw_materials','raw_material_metrics','process_stages','process_units',
    'process_metric_values','stage_result_values','product_result_values'].every(function(key) {
    return !(key in detail) || _ctTaskRows(detail[key],task.id);
  });
}
function _ctReceiptView() {
  var token = _ctReportRequest, task = _taskReportTaskId;
  var actor = currentUserInfo, id = actor && actor.id;
  var page = typeof currentPage === 'undefined' ? null : currentPage;
  var overlay = document.getElementById('taskReportOverlay');
  return function() {
    return actor && id === actor.id && actor === currentUserInfo && Number.isSafeInteger(id) && id > 0 &&
      token === _ctReportRequest && task === _taskReportTaskId &&
      page === (typeof currentPage === 'undefined' ? null : currentPage) &&
      overlay === document.getElementById('taskReportOverlay');
  };
}
function _ctReportHash(value) { return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value); }
function _ctFileReceipt(res) {
  return res && typeof res === 'object' && !Array.isArray(res) && res.ok === true &&
    !('error' in res) && !('errorCode' in res) && !('errorMsg' in res) && !('canceled' in res) &&
    Number.isSafeInteger(res.reportId) && res.reportId > 0 &&
    typeof res.filePath === 'string' && !!res.filePath.trim() && _ctReportHash(res.artifactSha256);
}
function _ctCanceled(res) {
  return res && typeof res === 'object' && !Array.isArray(res) &&
    res.canceled === true && Object.keys(res).length === 1;
}

async function _ctReportRead(read, isList) {
  try {
    var data = await read();
    if (isList ? Array.isArray(data) && data.every(function(row) { return row && typeof row === 'object'; })
      : data === null || (data && typeof data === 'object' && !Array.isArray(data) && data.ok !== false)) return data;
  } catch (e) { /* 显式显示失败，不输出服务端细节。 */ }
  return { _reportUnavailable: true };
}
function _ctReportProblem(label) {
  return '<div class="meta-row" role="status">' + escapeHtml(label) + '：' + escapeHtml(window.t('读取失败')) + '</div>';
}

window.openTaskReport = async function(taskId) {
  if (typeof taskId === 'string' && /^[1-9]\d*$/.test(taskId)) taskId = Number(taskId);
  if (!Number.isSafeInteger(taskId) || taskId <= 0 || _taskReportExportBusy) return;
  // Do not leave an older task's report behind when a new read fails.
  if (document.getElementById('taskReportOverlay')) window.closeTaskReport();
  var token = ++_ctReportRequest;
  var actor = currentUserInfo;
  if (!actor) return;
  var actorId = actor.id;
  var page = typeof currentPage === 'undefined' ? null : currentPage;
  function active() {
    return token === _ctReportRequest && actor === currentUserInfo && actor.id === actorId &&
      (typeof currentPage === 'undefined' ? null : currentPage) === page;
  }
  // #12：查看报告即清未读
  try { if (window.api.task.setUnread) window.api.task.setUnread(taskId, false); } catch (e) { /* 忽略 */ }
  // 显示加载提示
  showToast(t('正在生成报告…'), 'info');
  try {
    var mode = window.getLang && window.getLang() === 'en' ? 'report-en' : 'report-zh';
    var pair = await Promise.all([window.api.task.getById(taskId), window.api.task.getDetail(taskId, mode)]);
    if (!active()) return;
    var task = pair[0], detail = pair[1];
    if (!task || task.id !== taskId || !detail || !detail.task || detail.task.id !== taskId) {
      showToast(t('任务不存在'), 'error'); return;
    }
    var closed = detail.closed_report;
    var recs = [], feedbacks = [], reportEvidence = {}, preview;
    if (task.task_status === 'archived' || closed) {
      if (task.task_status !== 'archived' || detail.task.task_status !== 'archived' ||
          task.task_code !== detail.task.task_code || !closed || typeof closed.html !== 'string' ||
          !closed.html || (closed.marker !== null && !/^closed:(?:zh|en):[0-9a-f]{64}$/.test(closed.marker))) {
        showToast(t('状态已变更，请刷新任务后查看。'), 'error'); return;
      }
      // 唯一来源为主进程核验的结案件，水印只作为当前查看人的安全覆盖层。
      task = detail.task;
      reportEvidence.closedHtml = closed.html;
      preview = closed.marker;
    } else {
      await ensureFieldMeta();
      if (!active()) return;
      var _reportData = await Promise.all([
        task, detail,
        window.api.recommendation.listByTask(taskId),
        window.api.recommendation.getFeedbacks(taskId),
        _ctReportRead(function(){ return window.api.ml.getPrediction(taskId); }),
        _ctReportRead(function(){ return window.api.audit.computeKAnonymity(taskId); }),
        _ctReportRead(function(){ return window.api.audit.listDecisionSnapshots(taskId); }, true),
        _ctReportRead(function(){ return window.api.audit.listAuditLogsByTask(taskId); }, true),
        _ctReportRead(function(){ return window.api.productionEvidence.listByTask(taskId, 1); })
      ]);
      if (!active()) return;
      recs = _reportData[2];
      feedbacks = _reportData[3];
      if (!_ctSameReportTask(task,detail)) {
        showToast(t('状态已变更，请刷新任务后查看。'), 'error'); return;
      }
      if (!_ctTaskRows(recs,taskId) || !_ctTaskRows(feedbacks,taskId)) {
        showToast(t('读取失败'), 'error'); return;
      }
      var validSnapshots = _ctTaskRows(_reportData[6],taskId);
      var validAudit = Array.isArray(_reportData[7]) && _reportData[7].every(function(row) {
        return row.action_target_type === 'analysis_task' && row.action_target_id === taskId;
      });
      reportEvidence = {
        ml: _reportData[4] && _reportData[4].task_id !== taskId
          ? { _reportUnavailable: true } : _reportData[4],
        kAnonymity: _reportData[5] && _reportData[5].task_id != null && _reportData[5].task_id !== taskId
          ? { _reportUnavailable: true } : _reportData[5],
        snapshots: validSnapshots ? _reportData[6] : [],
        auditLogs: validAudit ? _reportData[7] : [],
        snapshotsUnavailable: !validSnapshots,
        auditUnavailable: !validAudit
      };
      preview = _ctPreviewMarker(task, validSnapshots ? reportEvidence.snapshots : null, _reportData[8], detail.report_evidence_sha256);
    }
    var wmSettingResult = await window.api.settingsControl.getPreference('watermark_text');
    if (!active()) return;
    var wmDateFmtResult  = await window.api.settingsControl.getPreference('watermark_date_format');
    if (!active() || _taskReportExportBusy) return;
    var wmSetting = wmSettingResult && wmSettingResult.ok ? wmSettingResult.data : wmSettingResult;
    var wmDateFmt = wmDateFmtResult && wmDateFmtResult.ok ? wmDateFmtResult.data : wmDateFmtResult;
    var operatorName = currentOperatorName || '—';
    // F9：按选定格式生成日期字符串
    var _d = new Date();
    var _pad = function(n) { return String(n).padStart(2, '0'); };
    var _y = _d.getFullYear(), _m = _d.getMonth()+1, _dd = _d.getDate();
    var _dateFmtMap = {
      cn_short: _pad(_m) + t('月') + _pad(_dd) + t('日'),
      iso:      _y + '-' + _pad(_m) + '-' + _pad(_dd),
      slash:    _y + '/' + _pad(_m) + '/' + _pad(_dd),
      compact:  '' + _y + _pad(_m) + _pad(_dd),
      full_cn:  _y + t('年') + _pad(_m) + t('月') + _pad(_dd) + t('日'),
    };
    var today = _dateFmtMap[wmDateFmt] || _dateFmtMap['cn_short'];
    // 解析水印文字
    var wmRaw = wmSetting || t('内部资料·{operator}·{date}');
    var wmText = wmRaw.replace(/\{operator\}/g, operatorName).replace(/\{date\}/g, today);

    // 创建全屏覆盖层
    var overlay = document.createElement('div');
    overlay.id = 'taskReportOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:white;overflow-y:auto;font-family:Microsoft YaHei,sans-serif';
    // 构建报告内容 HTML
    overlay.innerHTML = _buildReportHtml(task, detail, recs, feedbacks, wmText, operatorName, today, reportEvidence);
    var previous = document.getElementById('taskReportOverlay');
    if (previous) previous.remove();
    _ctReportPreview = preview;
    if (closed && !preview) {
      overlay.querySelectorAll('#reportPdfBtn,#reportDocBtn').forEach(function(btn){ btn.disabled = true; });
    }
    _taskReportTaskId = taskId;
    document.body.appendChild(overlay);
    _ctReportOwner = _ctReceiptView();
  } catch (e) {
    if (!active()) return;
    showToast(t('报告生成失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
};

window.closeTaskReport = function() {
  ++_ctReportRequest;
  var overlay = document.getElementById('taskReportOverlay');
  if (overlay) overlay.remove();
  _taskReportTaskId = null;
  _ctReportOwner = null;
  _ctReportPreview = null;
};

window.verifyExportedReport = async function() {
  if (document.getElementById('taskReportOverlay') && !_ctReportStillOpen()) return;
  var token = ++_ctVerificationRequest, active = _ctReceiptView();
  if (!active()) return;
  try {
    var result = await window.api.report.pickAndVerify(typeof currentLang !== 'undefined' ? currentLang : 'zh');
    if (!active() || token !== _ctVerificationRequest) return;
    if (!result || result.ok !== true || 'errorCode' in result || 'error' in result || 'errorMsg' in result || 'canceled' in result)
      throw new Error((result && result.errorMsg) || t('未知错误'));
    var verification = result.data;
    if (_ctCanceled(verification)) return;
    if (!verification || typeof verification !== 'object' || Array.isArray(verification) ||
        'canceled' in verification || 'error' in verification || 'errorCode' in verification || 'errorMsg' in verification || !_ctReportHash(verification.sha256) ||
        typeof verification.filePath !== 'string' || !verification.filePath.trim())
      throw new Error(t('报告登记回执不完整，请重新核对。'));
    if (verification.registered === false && verification.report === null) {
      showToast(t('报告文件未匹配本机登记的文件 SHA-256；不能据此确认其为系统导出件。'), 'warning');
      return;
    }
    var reg = verification.report;
    var exportedAt = reg && Number.isFinite(_ctReportFeedbackInstant(reg.generated_at)) ? _ctReportFmtTime(reg.generated_at) : '—';
    if (verification.registered !== true || !reg || !Number.isSafeInteger(reg.id) || reg.id <= 0 ||
        !_ctReportHash(reg.content_sha256) || exportedAt === '—')
      throw new Error(t('报告登记回执不完整，请重新核对。'));
    // 文件指纹匹配不等于任何任务现值已冻结，也不代表当前资格有效。
    showToast(t('报告文件校验通过：已匹配本机登记（导出时间 {at}）。', { at: exportedAt }) +
      t('仅核对文件指纹，不证明与当前任务或分析时输入一致。'), 'success');
  } catch (e) {
    if (!active() || token !== _ctVerificationRequest) return;
    var prefix = t('报告验证失败：');
    var detail = String(gwApiErr(e, t('未知错误')));
    showToast(detail.indexOf(prefix) === 0 ? detail : prefix + detail, 'error');
  }
};

window.printTaskReport = function() {
  if (_ctReportStillOpen()) window.print();
};

window.exportReportPdf = async function(taskCode) {
  if (_taskReportExportBusy || !_ctReportStillOpen()) return;
  if (!_ctReportPreview) { showToast(t('读取失败'), 'error'); return; }
  var active = _ctReceiptView();
  if (!active()) return;
  var overlay = document.getElementById('taskReportOverlay');
  if (!overlay) return;
  // 提取报告内容区的纯 HTML（不含工具栏和遮罩）
  var contentDiv = overlay.querySelector('.report-content-wrap');
  var html = _buildPrintableHtml(contentDiv ? contentDiv.innerHTML : overlay.innerHTML, taskCode);
  var btn = document.getElementById('reportPdfBtn');
  var otherBtn = document.getElementById('reportDocBtn');
  _taskReportExportBusy = true;
  if (btn) { btn.disabled = true; btn.textContent = t('导出中…'); }
  if (otherBtn) otherBtn.disabled = true;
  try {
    var res = _ctReportPreview.indexOf('closed:') === 0
      ? await window.api.report.exportPdfRegistered('', taskCode, _ctExportRequest(), _ctReportPreview.split(':')[1])
      : await window.api.report.exportPdfRegistered(html, taskCode, _ctExportRequest());
    if (!active()) return;
    if (res && res.ok === false && res.errorCode === 'REPORT_PREVIEW_CHANGED') {
      showToast(t('状态已变更，请刷新任务后查看。'), 'error');
    } else if (_ctFileReceipt(res)) {
      showToast(t('PDF 已保存至：') + res.filePath, 'success');
    } else if (_ctCanceled(res)) {
      showToast(t('已取消导出'), 'info');
    } else if (res && res.ok === false) {
      showToast(t('PDF 导出失败：') + gwApiErr(res, t('未知错误')) + ' ' +
        t('未确认文件和登记均已完成，请先检查目标位置。'), 'error');
    } else {
      showToast(t('未确认文件和登记均已完成，请先检查目标位置。'), 'warning');
    }
  } catch (e) {
    if (active()) showToast(t('未确认文件和登记均已完成，请先检查目标位置。'), 'warning');
  }
  finally {
    _taskReportExportBusy = false;
    if (btn) { btn.disabled = false; btn.innerHTML = icon('file',{size:13}) + ' ' + t('导出 PDF'); }
    if (otherBtn) otherBtn.disabled = false;
  }
};

window.exportReportDoc = async function(taskCode) {
  if (_taskReportExportBusy || !_ctReportStillOpen()) return;
  if (!_ctReportPreview) { showToast(t('读取失败'), 'error'); return; }
  var active = _ctReceiptView();
  if (!active()) return;
  var overlay = document.getElementById('taskReportOverlay');
  if (!overlay) return;
  var contentDiv = overlay.querySelector('.report-content-wrap');
  var html = _buildPrintableHtml(contentDiv ? contentDiv.innerHTML : overlay.innerHTML, taskCode);
  var btn = document.getElementById('reportDocBtn');
  var otherBtn = document.getElementById('reportPdfBtn');
  _taskReportExportBusy = true;
  if (btn) { btn.disabled = true; btn.textContent = t('导出中…'); }
  if (otherBtn) otherBtn.disabled = true;
  try {
    var res = _ctReportPreview.indexOf('closed:') === 0
      ? await window.api.report.exportDocRegistered('', taskCode, _ctExportRequest(), _ctReportPreview.split(':')[1])
      : await window.api.report.exportDocRegistered(html, taskCode, _ctExportRequest());
    if (!active()) return;
    if (res && res.ok === false && res.errorCode === 'REPORT_PREVIEW_CHANGED') {
      showToast(t('状态已变更，请刷新任务后查看。'), 'error');
    } else if (_ctFileReceipt(res)) {
      showToast(t('Word 文档已保存至：') + res.filePath, 'success');
    } else if (_ctCanceled(res)) {
      showToast(t('已取消导出'), 'info');
    } else if (res && res.ok === false) {
      showToast(t('Word 导出失败：') + gwApiErr(res, t('未知错误')) + ' ' +
        t('未确认文件和登记均已完成，请先检查目标位置。'), 'error');
    } else {
      showToast(t('未确认文件和登记均已完成，请先检查目标位置。'), 'warning');
    }
  } catch (e) {
    if (active()) showToast(t('未确认文件和登记均已完成，请先检查目标位置。'), 'warning');
  }
  finally {
    _taskReportExportBusy = false;
    if (btn) { btn.disabled = false; btn.innerHTML = icon('edit',{size:13}) + ' ' + t('导出 Word'); }
    if (otherBtn) otherBtn.disabled = false;
  }
};

function _buildPrintableHtml(bodyHtml, taskCode) {
  return '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<title>' + t('分析报告 — ') + escapeHtml(taskCode || '') + '</title>' +
    '<style>' +
      '@page{size:A4;}' +
      ':root{--font-scale:1;--color-legacy-1a1a1a:black;--color-legacy-27ae60:seagreen;--color-legacy-333:black;' +
        '--color-legacy-3498db:royalblue;--color-legacy-666:dimgray;--color-legacy-888:gray;--color-legacy-8b5cf6:rebeccapurple;' +
        '--color-legacy-999:gray;--color-legacy-ccc:silver;--color-legacy-ddd:gainsboro;--color-legacy-e0e0e0:gainsboro;' +
        '--color-legacy-f5f5f5:whitesmoke;--color-legacy-f8f8f8:whitesmoke;--color-legacy-f9f9f9:whitesmoke;--text-muted:gray;}' +
      '*{box-sizing:border-box;}html,body{width:100%;max-width:100%;}' +
      'body{font-family:"Microsoft YaHei","微软雅黑",SimSun,sans-serif;font-size:10.5pt;line-height:1.55;margin:0;padding:0;color:black;background:white;overflow:visible;}' +
      'h1{font-size:18pt;margin:0 0 8px}h2{font-size:14pt;margin:20px 0 8px;border-bottom:1px solid silver;padding-bottom:4px;break-after:avoid-page;page-break-after:avoid;}' +
      'h3{font-size:12pt;margin:12px 0 6px}' +
      'table{border-collapse:collapse;width:100%;max-width:100%;table-layout:fixed;margin:8px 0;font-size:9.5pt;}' +
      'thead{display:table-header-group;}tfoot{display:table-footer-group;}tr,.rec-card,.report-block{break-inside:avoid;page-break-inside:avoid;}' +
      'td,th{border:1px solid silver;padding:5px 7px;vertical-align:top;overflow-wrap:anywhere;word-break:break-word;}th{background:whitesmoke;font-weight:600;}' +
      '.rec-card{border:1px solid silver;border-radius:4px;padding:10px;margin:8px 0;}' +
      '.tag{display:inline-block;padding:1px 6px;border-radius:3px;font-size:10pt;}' +
      '.meta-row{color:dimgray;font-size:9.5pt;margin-bottom:4px;overflow-wrap:anywhere;}' +
      '.report-content-wrap{max-width:none!important;margin:0!important;padding:0!important;}' +
      '.report-scroll{overflow:visible!important;max-width:100%;}' +
    '</style>' +
    '</head><body>' + bodyHtml + '</body></html>';
}

function _reportText(value) {
  return value === null || value === undefined || value === '' ? '—' : String(value);
}

function _reportFieldText(code, fallbackName) {
  var raw = String(code || '');
  var name = fallbackName || (raw ? fieldText(raw, { unit: false }) : '');
  if (!raw) return name || '—';
  return name && name !== raw ? name + ' (' + raw + ')' : raw;
}

function _reportTable(title, columns, rows) {
  if (!rows || !rows.length) return '';
  return '<div class="report-block"><h3>' + escapeHtml(title) + '</h3>' +
    '<div class="report-scroll"><table><thead><tr>' + columns.map(function(col) {
      return '<th>' + escapeHtml(col.label) + '</th>';
    }).join('') + '</tr></thead><tbody>' + rows.map(function(row) {
      return '<tr>' + columns.map(function(col) {
        return '<td>' + escapeHtml(_reportText(col.value(row))) + '</td>';
      }).join('') + '</tr>';
    }).join('') + '</tbody></table></div></div>';
}

function _buildReportDataHtml(detail) {
  detail = detail || {};
  var materials = detail.raw_materials || [];
  var units = detail.process_units || [];
  var stages = detail.process_stages || [];
  var materialNames = {}, unitNames = {}, stageNames = {};
  materials.forEach(function(row) { materialNames[row.id] = row.material_type_name || row.material_type_code; });
  units.forEach(function(row) { unitNames[row.id] = row.unit_name || row.unit_code; });
  stages.forEach(function(row) { stageNames[row.id] = row.stage_name || row.stage_code; });

  var rawHtml = _reportTable(t('原料条件'), [
    { label: t('原料'), value: function(r) { return materialNames[r.task_raw_material_id] || '—'; } },
    { label: t('字段名称'), value: function(r) { return _reportFieldText(r.field_code, r.field_name); } },
    { label: t('数值'), value: function(r) { return r.value_number != null ? r.value_number : r.value_text; } },
    { label: t('单位'), value: function(r) { return r.unit; } }
  ], detail.raw_material_metrics || []);

  var processHtml = _reportTable(t('工艺参数'), [
    { label: t('工艺段'), value: function(r) { return stageNames[r.task_process_stage_id] || '—'; } },
    { label: t('操作单元'), value: function(r) { return unitNames[r.task_process_unit_id] || '—'; } },
    { label: t('字段名称'), value: function(r) { return _reportFieldText(r.field_code, r.field_name); } },
    { label: t('设定值'), value: function(r) { return r.setpoint_value; } },
    { label: t('实际值'), value: function(r) { return r.actual_value; } },
    { label: t('单位'), value: function(r) { return r.unit; } }
  ], detail.process_metric_values || []);

  var stageHtml = _reportTable(t('中间产出'), [
    { label: t('工艺段'), value: function(r) { return stageNames[r.task_process_stage_id] || '—'; } },
    { label: t('字段名称'), value: function(r) { return _reportFieldText(r.result_code, r.result_name); } },
    { label: t('当前值'), value: function(r) { return r.current_value_number != null ? r.current_value_number : r.current_value_text; } },
    { label: t('目标值'), value: function(r) { return r.target_value_number != null ? r.target_value_number : r.target_value_text; } },
    { label: t('单位'), value: function(r) { return r.unit; } }
  ], detail.stage_result_values || []);

  var productHtml = _reportTable(t('产品质量'), [
    { label: t('字段名称'), value: function(r) { return _reportFieldText(r.field_code, r.field_name); } },
    { label: t('当前值'), value: function(r) { return r.current_value_number != null ? r.current_value_number : r.current_value_text; } },
    { label: t('目标值'), value: function(r) { return r.target_value_number != null ? r.target_value_number : r.target_value_text; } },
    { label: t('实际值'), value: function(r) { return r.actual_value_number != null ? r.actual_value_number : r.actual_value_text; } },
    { label: t('单位'), value: function(r) { return r.unit; } }
  ], detail.product_result_values || []);

  return rawHtml + processHtml + stageHtml + productHtml ||
    '<div class="meta-row">' + escapeHtml(t('暂无任务数据')) + '</div>';
}

// 旧报告保留原始资料，不把两个不同来源的端点拼成一个区间。
function _ctRecordedRange(low, high) {
  return Number.isFinite(low) && Number.isFinite(high) && low <= high
    ? '[' + _reportText(low) + ', ' + _reportText(high) + ']' : '—';
}

function _buildReportEvidenceHtml(evidence) {
  evidence = evidence || {};
  var html = '';
  var ml = evidence.ml;
  if (ml && typeof ml.prediction_json === 'string') {
    var parsed;
    try { parsed = JSON.parse(ml.prediction_json); } catch (_e) { parsed = null; }
    if (!parsed || (!Array.isArray(parsed) && (!parsed.predictions || typeof parsed.predictions !== 'object'))
        || (Array.isArray(parsed) && parsed.some(function(item){ return !item || typeof item !== 'object'; }))
        || (Array.isArray(parsed.predictions) && parsed.predictions.some(function(item){ return !item || typeof item !== 'object'; }))) {
      html += _ctReportProblem(t('ML 预测结果'));
    } else {
      var predictions = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.predictions) ? parsed.predictions : Object.keys(parsed.predictions || {}).map(function(code) {
        var item = parsed.predictions[code];
        return typeof item === 'object' ? Object.assign({ field_code: code }, item) : { field_code: code, predicted_value: item };
      }));
      var predictionHtml = _reportTable(t('ML 预测结果'), [
        { label: t('字段名称'), value: function(r) { return _reportFieldText(r.field_code || r.target); } },
        { label: t('预测值'), value: function(r) { return r.predicted_value != null ? r.predicted_value : r.value; } },
        { label: t('当前值'), value: function(r) { return r.current_value; } },
        { label: t('原始分位数（q10 / q90）'), value: function(r) { return _ctRecordedRange(r.q10, r.q90); } },
        { label: t('旧记录范围（未核实校准）'), value: function(r) {
          return _ctRecordedRange(r.confidence_interval_low, r.confidence_interval_high);
        } },
        { label: t('单位'), value: function(r) { return typeof r.unit === 'string' ? r.unit.trim() : null; } }
      ], predictions);
      html += predictionHtml || '<div class="meta-row">' + escapeHtml(t('该任务暂无 ML 预测结果')) + '</div>';
    }
  } else if (ml) {
    html += _ctReportProblem(t('ML 预测结果'));
  } else {
    html += '<div class="meta-row">' + escapeHtml(t('该任务暂无 ML 预测结果')) + '</div>';
  }

  var ka = evidence.kAnonymity;
  if (ka && ka._reportUnavailable) html += _ctReportProblem(t('脱敏隐私度量（k-匿名性）'));
  else if (ka && ka.available !== false && ka.total_fields > 0) {
    var vulnerable = Array.isArray(ka.vulnerable_fields) ? ka.vulnerable_fields : [];
    html += '<div class="report-block"><h3>' + escapeHtml(t('脱敏隐私度量（k-匿名性）')) + '</h3>' +
      '<table><tbody><tr><th>' + escapeHtml(t('k 值')) + '</th><td>' + escapeHtml(_reportText(ka.k)) + '</td>' +
      '<th>' + escapeHtml(t('脱敏字段总数')) + '</th><td>' + escapeHtml(_reportText(ka.total_fields)) + '</td></tr>' +
      '<tr><th>' + escapeHtml(t('唯一可识别字段')) + '</th><td colspan="3">' + escapeHtml(vulnerable.length ? vulnerable.map(function(code) { return _reportFieldText(code); }).join('、') : t('无')) + '</td></tr></tbody></table></div>';
  }

  var snapshots = evidence.snapshots || [];
  if (evidence.snapshotsUnavailable) html += _ctReportProblem(t('分析快照版本'));
  else if (snapshots.length) {
    html += _reportTable(t('分析快照版本'), [
      { label: t('分析快照时间'), value: function(r) { return _ctReportFmtTime(r.created_at); } },
      { label: t('脱敏版本'), value: function(r) { return r.desens_version; } },
      { label: t('提示词模板'), value: function(r) { return (r.prompt_template_code || '—') + (r.prompt_version_no != null ? ' v' + r.prompt_version_no : ''); } },
      { label: t('规则版本'), value: function(r) { return r.rule_version; } },
      { label: t('ML 模型版本'), value: function(r) { return r.ml_model_version; } }
    ], snapshots);
  }

  var auditLogs = (evidence.auditLogs || []).slice(0, 20);
  if (evidence.auditUnavailable) html += _ctReportProblem(t('关键审计摘要'));
  else if (auditLogs.length) {
    html += _reportTable(t('关键审计摘要'), [
      { label: t('操作时间'), value: function(r) { return _ctReportFmtTime(r.created_at); } },
      // V6.7 D1：原样返回 action_code 会在报告里印出 REVIEW_COMPLETED 这类裸英文码，
      // 而中文名当时就在 page-audit-center.js 里躺着——现已收口到 HumanLabels 唯一注册表。
      { label: t('审计动作'), value: function(r) { return window.HumanLabels.audit(r.action_code); } },
      { label: t('操作人'), value: function(r) { return r.operator_name; } }
    ], auditLogs);
  }
  return html;
}

/**
 * U5：报告头的三个**业务时间**。
 *
 * 打印/导出时间回答的是"这张纸是什么时候打出来的"，而读者真正要判断的是
 * "这份分析对应的是什么时候的生产"——那要看建任务、分析完成、反馈确认三个时刻。
 * 取不到的一律显示"—"并保留标签：**缺失本身也是信息**，把整项藏起来会让人以为
 * 这份报告天然就没有这个环节。
 */
/**
 * V6.7 D2：报告里的「操作对象」。
 * 建议行存了两列：`action_target_code`（真实 field_code）与 `action_target_name`（自由文本）。
 * 演示语料把后者写成了英文（`H101 outlet temperature`），而 `field_dictionary` 里
 * `h101_outlet_temp` 的中文名「加热炉出口温度」一直都在——**不是没有人语，是没去取**。
 * 所以优先查字典；查不到再退回存的名字，最后才退回代号。
 */
function _ctReportActionTarget(r) {
  var code = r && r.action_target_code;
  if (code && typeof fieldText === 'function') {
    var resolved = fieldText(code, { unit: false });
    if (resolved && resolved !== String(code)) return resolved;   // 字典命中才用
  }
  return (r && r.action_target_name) || code || '—';
}

function _ctReportFmtTime(value) {
  var ms = _ctReportInstant(value);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString('zh-CN') : '—';
}

function _ctReportInstant(value) {
  if (typeof value !== 'string') return NaN;
  // SQLite datetime('now') 按 UTC 存储；带 Z 或偏移量的 ISO 时间不重复转换。
  var iso = value.trim().replace(' ', 'T');
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(iso)) iso += 'Z';
  return Date.parse(iso);
}

function _ctReportOod(value) {
  var key = String(value || '').toUpperCase();
  if (['IN_DOMAIN', 'IN_DISTRIBUTION', 'IN_DIST'].includes(key)) return window.t('适用域内');
  if (key === 'NEAR_BOUNDARY') return window.t('接近适用域边界');
  if (['OUT_OF_DOMAIN', 'OUT_OF_DISTRIBUTION', 'OUT_DIST'].includes(key)) return window.t('超出适用域');
  return window.t('未知');
}

function _ctReportConfidence(value) {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString(undefined, { maximumSignificantDigits: 4 });
}

function _ctReportDecisionColor(status) {
  return status === 'accepted' ? 'var(--success,#166534)'
    : status === 'partially_accepted' ? 'var(--warning,#92400e)'
      : status === 'rejected' ? 'var(--danger,#991b1b)' : 'var(--text-secondary,#475569)';
}

// Only the stored feedback instant, never the row creation time. Reject
// calendar rollovers before Date.parse normalizes them into a different day.
function _ctReportFeedbackInstant(raw) {
  if (typeof raw !== 'string') return NaN;
  var value = raw.trim();
  if (!/^\d{4}-\d\d-\d\d[ T](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?$/.test(value)) return NaN;
  var datePart = value.slice(0,10), midnight = Date.parse(datePart+'T00:00:00Z');
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0,10) !== datePart) return NaN;
  return _ctReportInstant(value);
}

function _ctReportBusinessTimesHtml(task, feedbacks) {
  // 反馈确认时间取最新一条已确认反馈的时间；没有反馈就是"—"，不拿建议生成时间冒充。
  var latestFeedback = null;
  (feedbacks || []).forEach(function(f) {
    if (!f || (f.feedback_status !== 'completed' && f.feedback_status !== 'validated')) return;
    var at = f.feedback_time;
    var instant = _ctReportFeedbackInstant(at);
    if (Number.isFinite(instant) && (!latestFeedback || instant > _ctReportInstant(latestFeedback))) latestFeedback = at;
  });
  return escapeHtml(t('任务创建：')) + escapeHtml(_ctReportFmtTime(task && task.created_at))
    + ' · ' + escapeHtml(t('分析完成：')) + escapeHtml(_ctReportFmtTime(task && task.analysis_completed_at))
    + ' · ' + escapeHtml(t('反馈确认：')) + escapeHtml(_ctReportFmtTime(latestFeedback));
}

function _buildReportHtml(task, detail, recs, feedbacks, wmText, operatorName, today, evidence) {
  var typeLabel = t(taskTypeLabels[task.task_type] || task.task_type);  // 复用权威 taskTypeLabels（单一事实来源）
  var confLabel = t({'core':'核心','sensitive':'敏感','normal':'普通'}[task.task_confidentiality_level || task.confidentiality_level] || t('普通'));
  var statusLabel = t(taskStatusLabels[task.task_status] || '未知');
  var truncatedRows = (recs || []).filter(function(rec) { return rec.completion_truncated === 1; });
  var partialRuns = (evidence && evidence.snapshots || []).flatMap(function(snapshot) {
    try { var status = JSON.parse(snapshot.completion_json || '{}'); return status && status.truncated === true ? [status] : []; }
    catch (error) { return []; }
  });
  var partialCount = truncatedRows.length || partialRuns.reduce(function(sum, row) { return sum + (Number(row.salvaged_count) || 0); }, 0);

  // 推荐建议区
  var recsHtml = '';
  if (recs && recs.length > 0) {
    recs.forEach(function(r, i) {
      var decisionLabel = window.HumanLabels.enumLabel('decision', r.expert_decision_status);
      var decisionColor = _ctReportDecisionColor(r.expert_decision_status);
      var rangeStr = '';
      if (r.suggested_range_min != null && r.suggested_range_max != null) {
        rangeStr = r.suggested_range_min + ' ~ ' + r.suggested_range_max + (r.unit ? ' ' + r.unit : '');
      } else if (r.suggested_range_min != null) {
        rangeStr = '≥ ' + r.suggested_range_min + (r.unit ? ' ' + r.unit : '');
      } else if (r.suggested_range_max != null) {
        rangeStr = '≤ ' + r.suggested_range_max + (r.unit ? ' ' + r.unit : '');
      }
      recsHtml +=
        '<div class="rec-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:6px">' +
            '<strong style="font-size:calc(13px * var(--font-scale))">' + (i+1) + '. ' + escapeHtml(r.goal_text || '—') + '</strong>' +
            '<span style="color:' + decisionColor + ';font-size:calc(11px * var(--font-scale));font-weight:600">' + escapeHtml(decisionLabel) + '</span>' +
          '</div>' +
          '<div class="meta-row">' + t('操作对象：') + escapeHtml(_ctReportActionTarget(r)) + (r.action_direction ? '（' + escapeHtml(actionDirectionLabel(r.action_direction)) + '）' : '') + (rangeStr ? t('，建议范围：') + escapeHtml(rangeStr) : '') + '</div>' +
          (r.model_reasoning_summary ? '<div class="meta-row">' + t('推理依据：') + escapeHtml(r.model_reasoning_summary) + '</div>' : '') +
          (r.expert_feedback_note ? '<div class="meta-row">' + t('专家备注：') + escapeHtml(r.expert_feedback_note) + '</div>' : '') +
          (r.final_execution_value != null ? '<div class="meta-row">' + t('批准值：') + escapeHtml(String(r.final_execution_value)) + (r.unit ? ' ' + escapeHtml(r.unit) : '') + '</div>' : '') +
        '</div>';
    });
  } else {
    recsHtml = '<div style="color:var(--text-muted,#999);font-size:calc(12px * var(--font-scale))">' + t('暂无推荐建议记录') + '</div>';
  }

  // 反馈区
  var fbHtml = '';
  if (feedbacks && feedbacks.length > 0) {
    // 反馈为任务级记录（execution_feedbacks 列：actual_execution_note / actual_result_summary /
    // deviation_reason / feedback_time）。旧版误读 recommendation_code / execution_result 两个
    // 不存在的列，导致整列恒为"—"（看似无信息）。此处改用真实列名。
    fbHtml = '<table><thead><tr><th>#</th><th>' + t('实际执行情况') + '</th><th>' + t('实际结果摘要') + '</th><th>' + t('偏差原因') + '</th><th>' + t('反馈时间') + '</th></tr></thead><tbody>';
    feedbacks.forEach(function(fb, i) {
      var fbTime = _ctReportFeedbackInstant(fb.feedback_time);
      fbHtml += '<tr><td>' + (i+1) + '</td>' +
        '<td>' + escapeHtml(fb.actual_execution_note || '—') + '</td>' +
        '<td>' + escapeHtml(fb.actual_result_summary || '—') + '</td>' +
        '<td>' + escapeHtml(fb.deviation_reason || '—') + '</td>' +
        '<td style="font-size:calc(11px * var(--font-scale))">' + (Number.isFinite(fbTime) ? escapeHtml(new Date(fbTime).toLocaleDateString('zh-CN')) : '—') + '</td></tr>';
    });
    fbHtml += '</tbody></table><p>' + escapeHtml(t('反馈办结不代表建议已执行或效果已核实。')) + '</p>';
  } else {
    fbHtml = '<div style="color:var(--text-muted,#999);font-size:calc(12px * var(--font-scale))">' + t('暂无反馈记录') + '</div>';
  }

  // 水印 SVG
  var wmSvg = encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="260" height="180">' +
    '<text x="10" y="80" font-family="Microsoft YaHei,sans-serif" font-size="18" fill="rgba(180,180,180,0.55)" ' +
    'transform="rotate(-30 130 90)">' + wmText + '</text></svg>'
  );

  return '' +
    // 水印层（position:fixed，打印时也生效）
    '<div style="position:fixed;inset:0;pointer-events:none;z-index:1;' +
         'background-image:url(\'data:image/svg+xml,' + wmSvg + '\');' +
         'background-repeat:repeat;background-size:260px 180px"></div>' +
    // 工具栏
    '<div class="report-toolbar" style="position:sticky;top:0;z-index:10;background:rgba(255,255,255,0.95);' +
         'border-bottom:1px solid var(--color-legacy-e0e0e0);padding:10px 24px;display:flex;align-items:center;gap:10px;' +
         'backdrop-filter:blur(4px);box-shadow:0 1px 4px rgba(0,0,0,0.08)">' +
      '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--color-legacy-333);flex:1;display:inline-flex;align-items:center;gap:6px">' + icon('chart', { size: 14 }) + t('分析报告 — ') + escapeHtml(task.task_name || '') + '</span>' +
      '<button ' + gwAction('task.printReport') + ' style="padding:5px 12px;border:1px solid var(--color-legacy-ccc);border-radius:4px;background:var(--color-legacy-f8f8f8);cursor:pointer;font-size:calc(12px * var(--font-scale))">' + t('打印') + '</button>' +
      '<button id="reportPdfBtn" ' + gwAction('task.exportReportPdf', task.task_code || '') + ' style="padding:5px 12px;border:1px solid var(--color-legacy-3498db);border-radius:4px;background:var(--color-legacy-3498db);color:white;cursor:pointer;font-size:calc(12px * var(--font-scale))">' + t('导出 PDF') + '</button>' +
      '<button id="reportDocBtn" ' + gwAction('task.exportReportDoc', task.task_code || '') + ' style="padding:5px 12px;border:1px solid var(--color-legacy-27ae60);border-radius:4px;background:var(--color-legacy-27ae60);color:white;cursor:pointer;font-size:calc(12px * var(--font-scale))">' + t('导出 Word') + '</button>' +
      '<button ' + gwAction('task.verifyExportedReport') + ' style="padding:5px 12px;border:1px solid var(--color-legacy-ccc);border-radius:4px;background:var(--color-legacy-f8f8f8);cursor:pointer;font-size:calc(12px * var(--font-scale))">' + t('验证报告') + '</button>' +
      '<button ' + gwAction('task.closeReport') + ' style="padding:5px 12px;border:1px solid var(--color-legacy-ccc);border-radius:4px;background:var(--color-legacy-f8f8f8);cursor:pointer;font-size:calc(12px * var(--font-scale))">✕ ' + t('关闭') + '</button>' +
    '</div>' +
    // 报告正文
    '<div class="report-content-wrap" style="position:relative;z-index:2;max-width:900px;margin:0 auto;padding:32px 40px 60px">' +
      (evidence && evidence.closedHtml ? evidence.closedHtml :
      // 报告标题
      '<div style="text-align:center;margin-bottom:32px;padding-bottom:20px;border-bottom:2px solid var(--color-legacy-1a1a1a)">' +
        '<h1 style="font-size:calc(22px * var(--font-scale));font-weight:700;margin:0 0 6px;color:var(--color-legacy-1a1a1a)">' + t('工艺分析报告') + '</h1>' +
        '<div style="font-size:calc(13px * var(--font-scale));color:var(--color-legacy-666)">' + escapeHtml(task.task_name || '') + '</div>' +
        // U5：这里的 today 是**渲染这一刻**，不是任务发生的时间。原来标成"生成时间"，
        // 读者会当成"这份分析是那天做的"，而真实的业务时间（建任务、分析完成、反馈确认）
        // 三个都不在报告头上。标签改为如实的"打印/导出时间"，业务时间另起一行列全。
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--color-legacy-999);margin-top:4px">' + t('打印/导出时间：') + today + ' · ' + t('导出人：') + escapeHtml(operatorName) + '</div>' +
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--color-legacy-999);margin-top:2px">' + _ctReportBusinessTimesHtml(task, feedbacks) + '</div>' +
      '</div>' +
      // 任务基本信息
      '<h2 style="font-size:calc(15px * var(--font-scale));font-weight:700;border-left:4px solid var(--color-legacy-3498db);padding-left:10px;margin:20px 0 10px">' + t('一、任务基本信息') + '</h2>' +
      '<table style="border-collapse:collapse;width:100%;font-size:calc(12px * var(--font-scale))">' +
        '<tr><th style="background:var(--color-legacy-f5f5f5);border:1px solid var(--color-legacy-ddd);padding:6px 10px;width:20%;text-align:left">' + t('任务编码') + '</th>' +
          '<td style="border:1px solid var(--color-legacy-ddd);padding:6px 10px;font-family:monospace">' + escapeHtml(task.task_code || '—') + '</td>' +
          '<th style="background:var(--color-legacy-f5f5f5);border:1px solid var(--color-legacy-ddd);padding:6px 10px;width:20%;text-align:left">' + t('任务类型') + '</th>' +
          '<td style="border:1px solid var(--color-legacy-ddd);padding:6px 10px">' + escapeHtml(typeLabel) + '</td></tr>' +
        '<tr><th style="background:var(--color-legacy-f5f5f5);border:1px solid var(--color-legacy-ddd);padding:6px 10px;text-align:left">' + t('任务状态') + '</th>' +
          '<td style="border:1px solid var(--color-legacy-ddd);padding:6px 10px">' + escapeHtml(statusLabel) + '</td>' +
          '<th style="background:var(--color-legacy-f5f5f5);border:1px solid var(--color-legacy-ddd);padding:6px 10px;text-align:left">' + t('保密级别') + '</th>' +
          '<td style="border:1px solid var(--color-legacy-ddd);padding:6px 10px">' + escapeHtml(confLabel) + '</td></tr>' +
        '<tr><th style="background:var(--color-legacy-f5f5f5);border:1px solid var(--color-legacy-ddd);padding:6px 10px;text-align:left">' + t('创建人') + '</th>' +
          '<td style="border:1px solid var(--color-legacy-ddd);padding:6px 10px">' + escapeHtml(task.creator_name || '—') + '</td>' +
          '<th style="background:var(--color-legacy-f5f5f5);border:1px solid var(--color-legacy-ddd);padding:6px 10px;text-align:left">' + t('创建时间') + '</th>' +
          '<td style="border:1px solid var(--color-legacy-ddd);padding:6px 10px;font-size:calc(11px * var(--font-scale))">' + escapeHtml(_ctReportFmtTime(task.created_at)) + '</td></tr>' +
        '<tr><th style="background:var(--color-legacy-f5f5f5);border:1px solid var(--color-legacy-ddd);padding:6px 10px;text-align:left">' + t('分析目标') + '</th>' +
          '<td colspan="3" style="border:1px solid var(--color-legacy-ddd);padding:6px 10px">' + escapeHtml(task.target_summary || '—') + '</td></tr>' +
        (task.constraint_summary ? '<tr><th style="background:var(--color-legacy-f5f5f5);border:1px solid var(--color-legacy-ddd);padding:6px 10px;text-align:left">' + t('约束条件') + '</th>' +
          '<td colspan="3" style="border:1px solid var(--color-legacy-ddd);padding:6px 10px">' + escapeHtml(task.constraint_summary) + '</td></tr>' : '') +
      '</table>' +
      // 任务六层数据（完整报告必须覆盖原料/工艺/中间产出/产品质量）
      '<h2 style="font-size:calc(15px * var(--font-scale));font-weight:700;border-left:4px solid var(--color-legacy-3498db);padding-left:10px;margin:28px 0 10px">' + t('二、任务六层数据') + '</h2>' +
      _buildReportDataHtml(detail) +
      // ML、隐私、快照和审计证据
      '<h2 style="font-size:calc(15px * var(--font-scale));font-weight:700;border-left:4px solid var(--color-legacy-8b5cf6);padding-left:10px;margin:28px 0 10px">' + t('三、模型与可追溯证据') + '</h2>' +
      _buildReportEvidenceHtml(evidence) +
      // 推荐建议
      '<h2 style="font-size:calc(15px * var(--font-scale));font-weight:700;border-left:4px solid var(--color-legacy-3498db);padding-left:10px;margin:28px 0 10px">' + t('四、AI 推荐建议') + '</h2>' +
      (truncatedRows.length || partialRuns.length ? '<p role="alert"><strong>' + escapeHtml(t('本次模型输出被截断，只收到 {n} 条完整建议，可能不全', { n: partialCount })) + '</strong></p>' : '') +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--color-legacy-888);margin-bottom:8px">' + t('共 {n} 条推荐', { n: (recs ? recs.length : 0) }) + '</div>' +
      recsHtml +
      // 执行反馈
      '<h2 style="font-size:calc(15px * var(--font-scale));font-weight:700;border-left:4px solid var(--color-legacy-27ae60);padding-left:10px;margin:28px 0 10px">' + t('五、执行反馈记录') + '</h2>' +
      fbHtml +
      // 声明
      '<div style="margin-top:40px;padding:12px 16px;background:var(--color-legacy-f9f9f9);border:1px solid var(--color-legacy-e0e0e0);border-radius:4px;font-size:calc(11px * var(--font-scale));color:var(--color-legacy-999);text-align:center">' +
        t('本报告由工智策系统自动生成 · 内部资料 · 请勿外传') +
      '</div>') +
    '</div>';
}

// UI-5: leave_ 生命周期钩子 — 离开任务中心时取消搜索防抖定时器
window['leave_page-task-center'] = function() {
  if (typeof _taskFilterTimer !== 'undefined' && _taskFilterTimer) {
    clearTimeout(_taskFilterTimer);
    _taskFilterTimer = null;
  }
};

// B4: 状态记忆
window['getPageState_page-task-center'] = function() {
  return {
    keyword: taskListFilter.keyword,
    task_type: taskListFilter.task_type,
    task_status: taskListFilter.task_status,
    page: taskListFilter.page,
    pageSize: taskListFilter.pageSize
  };
};
window['applyPageState_page-task-center'] = function(s) {
  if (!s) return;
  if (s.keyword) taskListFilter.keyword = s.keyword;
  if (s.task_type) taskListFilter.task_type = s.task_type;
  if (s.task_status) taskListFilter.task_status = s.task_status;
  if (s.page > 1) taskListFilter.page = s.page;
  if (s.pageSize) taskListFilter.pageSize = s.pageSize;
  renderTaskCenter();
};

// 过滤栏关键词输入防抖 handler 独立成具名函数（而非内联进 gwRegisterActions 的对象字面量）：
// 其内部 Promise.resolve(...).then(function(){...}) 若直接写在注册表里，嵌套的 `});` 会被
// test/v57-p14-action-delegation.js 的非贪婪正则误判为 gwRegisterActions({...}) 的提前收尾，
// 导致其后所有 action 注册被"看丢"（静态契约误报）。抽成具名函数从根上避免这个嵌套收尾。
// 输入立即成为本次导航的最新意图；仅列表查询防抖，异步完成不得抢走新页焦点。
function _taskFilterKeywordInputHandler(el) {
  var visit = _pageVisit;
  if (!_isPageVisit(visit) || !getPageContentEl().contains(el)) return;
  _markPageEdit();
  ++_taskReadSeq;
  taskListFilter.keyword = el.value;
  taskListFilter.page = 1;
  clearTimeout(_taskFilterTimer);
  _taskFilterTimer = setTimeout(function () {
    if (!_isPageVisit(visit)) return;
    var pending = renderTaskCenter();
    var request = _taskReadSeq;
    pending.then(function () {
      if (!_isPageVisit(visit) || request !== _taskReadSeq || document.activeElement !== document.body) return;
      var input = document.getElementById('tlKeyword');
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    });
  }, 300);
}

// ── P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）───────────────
// 迁移纪律：handler 只转调本文件已有的全局函数/业务逻辑，不重写行为；el === 触发元素。
gwRegisterActions({
  'task.filterKeywordInput': _taskFilterKeywordInputHandler,
  'task.filterTypeChange': function (el) {
    _markPageEdit();
    taskListFilter.task_type = el.value; taskListFilter.page = 1; renderTaskCenter();
  },
  // 原多语句内联：切单状态筛选时同时清空「阶段多状态筛选」与其标签
  'task.filterStatusChange': function (el) {
    _markPageEdit();
    taskListFilter.task_statuses = null; taskListFilter.stageLabel = '';
    taskListFilter.task_status = el.value; taskListFilter.page = 1; renderTaskCenter();
  },
  // 驾驶舱阶段标签「✕」清除：同上清空阶段筛选，但不改单状态下拉值
  'task.clearStageFilter': function () {
    _markPageEdit();
    taskListFilter.task_statuses = null; taskListFilter.stageLabel = ''; taskListFilter.page = 1; renderTaskCenter();
  },
  // 原多语句内联：整个 taskListFilter 对象字面量原样重建（含 currentPageSize||20 兜底）
  'task.resetFilter': function () {
    _markPageEdit();
    taskListFilter = { keyword: '', task_type: '', task_status: '', task_statuses: null, stageLabel: '', page: 1, pageSize: currentPageSize || 20, total: 0 };
    renderTaskCenter();
  },
  'task.goRecycleBin': function () { switchPage('page-recycle-bin'); },
  'task.toggleMiniLoop': function () {
    var host = document.getElementById('taskMiniLoopHost');
    if (!host || !window.TaskMiniLoopPanel) return;
    var show = host.style.display === 'none';
    _taskMiniLoopExpanded = show;
    host.style.display = show ? 'block' : 'none';
    if (show) window.TaskMiniLoopPanel.mount(host, { onClose: function () { _taskMiniLoopExpanded = false; host.style.display = 'none'; } });
  },
  // S1-5：跳到任务当前所在的页面（决策分析页直接打开该任务）
  'task.gotoStagePage': function (tid, key) {
    if (key === 'decision') openExpertDecision(tid);
    else if (key === 'feedback') switchPage('page-feedback-center');
    else switchPage('page-task-center');
  },
  'task.showCreateModal': function () { showCreateTaskModal(); },

  // 行内主操作按钮（按状态分支，逐一转调原全局函数）
  'task.openDataEditor': function (tid) { openTaskDataEditor(tid); },
  // S1-2：「开始分析」统一入口（task-readiness.js）
  'task.startAnalysis': function (tid) { return window.startTaskAnalysis(tid); },
  'task.startLocalAnalysis': function (tid) { startLocalAnalysis(tid); },
  // S1-2：「调整脱敏策略」= 主动打开脱敏策略预览（此前这个 action 名实际转到了选模型）
  'task.openDesensPreview': function (tid) { openDesensPreview(tid); },
  'task.chooseOutboundMethod': function (tid) { chooseOutboundMethod(tid); },
  'task.showReceiveOfflineResultModal': function (tid) { showReceiveOfflineResultModal(tid); },
  'task.retryCallModel': function (tid) { retryCallModel(tid); },
  'task.openExpertDecision': function (tid) { openExpertDecision(tid); },
  'task.showFeedbackModal': function (tid) { showFeedbackModal(tid); },
  'task.archiveTask': function (tid) { archiveTask(tid); },
  'task.openReviewModal': function (tid) { openReviewModal(tid); },

  // "…"下拉菜单项（原多语句内联，注意原顺序：多数「动作在前，closeTaskMenu 在后」，
  // 仅「发起复盘」「移入回收站」「彻底删除」三项原顺序相反——closeTaskMenu 在前）
  'task.labRead': function (el) { if (el._labRead) return el._labRead(); },
  'task.labChecked': function (el) { if (el._labCheck) return el._labCheck(); },
  'task.labVerify': function (el) { if (el._labVerify) return el._labVerify(); },
  'task.menuViewDetail': function (tid) { viewTaskDetail(tid); closeTaskMenu(); },
  'task.menuCloneTask': function (tid) { cloneTask(tid); closeTaskMenu(); },
  'task.menuOpenEconCalc': function (tid) { openEconCalc(tid); closeTaskMenu(); },
  'task.menuOpenContextView': function (tid) { openContextView(tid); closeTaskMenu(); },
  'task.menuStartReview': function (tid) { closeTaskMenu(); startReview(tid); },
  'task.menuOpenTaskReport': function (tid) { openTaskReport(tid); closeTaskMenu(); },
  'task.menuSoftArchive': function (tid, tcode) { closeTaskMenu(); softArchiveTask(tid, tcode); },
  'task.menuConfirmDelete': function (tid, tcode, tname) { closeTaskMenu(); confirmDeleteTask(tid, tcode, tname); },
  // 原 toggleTaskMenu(tid, event) 依赖内联传入的裸 event 对象；gwAction 分发时 ev 由基建自动追加
  'task.toggleMenu': function (tid, el, ev) { toggleTaskMenu(tid, ev); },

  // 分页
  'task.pagePrev': function () { taskListFilter.page--; renderTaskCenter(); },
  'task.pageNext': function () { taskListFilter.page++; renderTaskCenter(); },
  'task.pageSizeChange': function (el) { taskListFilter.pageSize = parseInt(el.value); taskListFilter.page = 1; renderTaskCenter(); },

  // 创建任务弹窗
  'task.cycleSelectChange': function (el) { updateCreateTaskCycleHours(el); },
  'task.processCycleScopeChange': function () { return _ctRefreshTaskCycleOptions(); },
  'task.typeSelectChange': function (el) { updateCreateTaskTypeFields(el.value); },
  'task.creationPathChange': function (el) { return switchCreateTaskPath(el && el.value); },
  'task.productionBatchChange': function (el) { return updateProductionBatchAssignees(el); },
  'task.retryCreateModal': function () { showCreateTaskModal(); },
  'task.createFileSourceTask': function () { closeModal(); showCreateTaskModal('file_source'); },
  'task.returnToFileDraft': function () {
    var path = document.getElementById('ctCreationPath');
    if (path) path.value = 'file_source';
    return switchCreateTaskPath('file_source');
  },
  'task.createTask': function () { return createTask(); },
  'task.goToImportPipeline': function () { closeModal(); switchPage('page-data-gateway'); },

  // 任务详情 / 审计导出
  'task.exportAuditPdf': function (taskId) { exportAuditPdf(taskId); },

  // 移入回收站
  'task.doSoftArchive': function (taskId, el) { return _doSoftArchive(taskId, el); },

  // 彻底删除确认弹窗
  'task.deleteConfirmInput': function (taskCode, el) {
    var btn = document.getElementById('btnDoDelete');
    // V6.7 J76：预检判定"删不掉"时会打上 data-blocked，这里不得把它解禁——
    // 否则用户照样能按下去，然后收到一条失败提示，等于没预检。
    if (btn) btn.disabled = (el.value !== taskCode) || btn.dataset.blocked === '1';
  },
  'task.switchToSoftArchive': function (taskId, taskCode) { closeModal(); softArchiveTask(taskId, taskCode); },
  'task.doDeleteCascade': function (taskId) { closeModal(); _doDeleteWithCascade(taskId); },

  // 本地分析确认
  'task.startLocalAnalysisConfirm': function (taskId, providerId) {
    closeModal();
    return providerId ? callModel(taskId, [String(providerId)], true) : callModel(taskId);
  },

  // 脱敏预览弹窗
  'task.showDesensStrategyExplain': function () { showDesensStrategyExplain(); },
  'task.changeFieldDesensLevel': function (cat, code, taskId, el) { changeFieldDesensLevel(cat, code, el.value, taskId); },
  'task.switchDesensTab': function (n) { switchDesensTab(n); },
  'task.desensGoBackToEdit': function (taskId) { return desensGoBackToEdit(taskId); },
  'task.confirmOutboundAndSend': function (taskId) { confirmOutboundAndSend(taskId); },

  // 外发方式选择弹窗
  'task.goToModelConfig': function () {
    closeModal();
    switchPage('page-settings', { settingsTab: 'model_config' });
  },
  'task.toggleSendMethod': function () { toggleSendMethod(); },
  'task.executeSubmitTask': function (taskId) { executeSubmitTask(taskId); },

  // 重试失败任务
  'task.retryDirectConfirm': function (taskId) { closeModal(); retryCallModelDirect(taskId); },
  'task.resetToReviewConfirm': function (taskId) { return resetTaskToReview(taskId); },

  // 复盘报告弹窗
  'task.decideReviewDraft': function (id, decision) { return _taskDecideReviewDraft(id, decision); },
  'task.doCompleteReview': function (taskId) { return doCompleteReview(taskId); },
  'task.cancelCompleteReview': function (taskId) { return _taskReviewCancelCompletion(taskId); },
  'task.confirmCompleteReview': function (taskId) { return _taskConfirmCompleteReview(taskId); },

  // 离线结果接收弹窗
  'task.pickOfflineResultFile': function (taskId) { pickOfflineResultFile(taskId); },
  'task.cancelOfflineExport': function (taskId) { return cancelOfflineExport(taskId); },
  'task.submitOfflineResult': function (taskId) { submitOfflineResult(taskId); },
  // 原多语句内联：清空已选文件 + 隐藏状态区 + 隐藏提交按钮 + 重置拾取区边框色
  'task.clearOfflineFiles': function () {
    window._offlineResultFiles = [];
    var statusEl = document.getElementById('offlineFileStatus');
    if (statusEl) statusEl.style.display = 'none';
    var submitBtn = document.getElementById('offlineSubmitBtn');
    if (submitBtn) submitBtn.style.display = 'none';
    var pickArea = document.getElementById('offlineFilePickArea');
    if (pickArea) pickArea.style.borderColor = '';
  },

  // 分析报告工具栏
  'task.printReport': function () { printTaskReport(); },
  'task.exportReportPdf': function (taskCode) { exportReportPdf(taskCode); },
  'task.exportReportDoc': function (taskCode) { exportReportDoc(taskCode); },
  'task.verifyExportedReport': function () { verifyExportedReport(); },
  'task.closeReport': function () { closeTaskReport(); },

  // 通用
  'task.closeModal': function () { closeModal(); },
  'task.openOnGraph': function (tid) { closeModal(); openTaskOnGraph(tid); },
});

// V6.8 S1-4：C2 完整外发预览的确认倒计时。到期时间由主进程给出（expires_at / max_expires_at），
// 界面只负责显示与「延长 10 分钟」；超时一律视为未确认、零发送，延长不等于批准。
window.outboundPreviewCountdown = function(expiresAtMs, nowMs, maxExpiresAtMs) {
  var remaining = Math.max(0, expiresAtMs - nowMs);
  var seconds = Math.ceil(remaining / 1000);
  var pad = function(n) { return (n < 10 ? '0' : '') + n; };
  return {
    remainingMs: remaining,
    expired: remaining <= 0,
    warn: remaining <= 2 * 60 * 1000,
    text: pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60),
    canExtend: expiresAtMs + 10 * 60 * 1000 <= maxExpiresAtMs,
  };
};

// V6.8 C2：每个云端 HTTP 请求在发送前展示最终序列化正文，并绑定主进程计算的指纹。
(function registerOutboundPreviewApproval() {
  if (window.__outboundPreviewApprovalRegistered || !window.api || !window.api.onOutboundPreviewRequired) return;
  window.__outboundPreviewApprovalRegistered = true;
  var queue = [];
  var active = false;

  function stageLabel(stage) {
    if (stage === 'two_stage_diagnosis') return t('两段式诊断');
    if (stage === 'two_stage_solution') return t('两段式开方');
    if (stage === 'final_solution') return t('最终分析');
    if (stage === 'cdp') return t('离线导出确认');
    var tool = /^tool_round_(\d+)$/.exec(String(stage || ''));
    if (tool) return t('工具轮 {n}', { n: tool[1] });
    var correction = /^graph_correction_retry_(\d+)$/.exec(String(stage || ''));
    if (correction) return t('图谱纠正重试 {n}', { n: correction[1] });
    return t('外发阶段：{stage}', { stage: String(stage || '—') });
  }

  function strategyLabel(strategy) {
    var labels = {
      FIELD_ALIAS: t('字段代号映射'), C1_TASK_SCOPED_HMAC_FIELD_ALIAS: t('任务级字段代号'),
      C1_TASK_SCOPED_HMAC_IDENTITY_ALIAS: t('任务级身份代号'), P0_BLOCK: t('屏蔽'),
      P1_DEVIATION: t('统计扰动'), P2_AFFINE: t('仿射变换'), P3_PASS: t('原值直传'),
      DIMENSIONLESS: t('无量纲化'), BUCKINGHAM_PI: t('无量纲化'),
      FPE_PSEUDONYM: t('可逆伪名'), HMAC_PSEUDONYM: t('不可逆伪名'),
    };
    return (labels[strategy] || String(strategy || '—')) + ' [' + String(strategy || '—') + ']';
  }

  function tableRows(rows, columns, emptyText) {
    if (!Array.isArray(rows) || rows.length === 0) {
      return '<tr><td colspan="' + columns.length + '" style="color:var(--text-muted)">' + escapeHtml(emptyText) + '</td></tr>';
    }
    return rows.map(function(row) {
      return '<tr>' + columns.map(function(column) {
        var value = row[column.key];
        if (column.key === 'policy') value = strategyLabel(value);
        return '<td style="vertical-align:top;overflow-wrap:anywhere">' + escapeHtml(value == null || value === '' ? '—' : String(value)) + '</td>';
      }).join('') + '</tr>';
    }).join('');
  }

  // 只读主进程对本次最终出境内容提供的结构化证据，不从提示词、映射表或本地上下文反推。
  function materialBalanceEvidenceHtml(evidence, canSend) {
    var start = '<details open data-outbound-material-balance style="margin-bottom:8px">' +
      '<summary style="cursor:pointer;font-weight:600">' + escapeHtml(t('出境物料衡算证据')) + '</summary>';
    var end = '</details>';
    function note(message) {
      return start + '<p style="color:var(--text-muted)">' + escapeHtml(message) + '</p>' + end;
    }
    if (!canSend) return note(t('外发已阻断，未展示物料衡算证据'));
    if (evidence === undefined) return note(t('当前请求不含物料衡算证据'));

    var conclusions = {
      PASSED: t('物料衡算通过'),
      INSTRUMENT_SUSPECT: t('发现疑似仪表粗差'),
      PROCESS_IMBALANCE: t('工艺失衡'),
      NOT_OBSERVABLE: t('不可观测，无法判定是否平衡'),
    };
    var allowedKeys = ['conclusion', 'suspect_points', 'precision_basis', 'imbalance_ratio_pct'];
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) ||
        Object.keys(evidence).some(function(key) { return !allowedKeys.includes(key); }) ||
        !Object.hasOwn(evidence, 'conclusion') || typeof evidence.conclusion !== 'string' ||
        !Object.hasOwn(conclusions, evidence.conclusion) ||
        !Object.hasOwn(evidence, 'precision_basis') ||
        (evidence.precision_basis !== 'DECLARED' && evidence.precision_basis !== 'DEFAULT_ADVISORY') ||
        !Object.hasOwn(evidence, 'suspect_points') || !Array.isArray(evidence.suspect_points)) {
      return note(t('物料衡算证据格式无效，无法预览'));
    }
    for (var alias of evidence.suspect_points) {
      if (typeof alias !== 'string' || alias.length !== 22 || !/^F_[0-9A-Fa-f]{20}$/.test(alias)) {
        return note(t('物料衡算证据格式无效，无法预览'));
      }
    }
    var hasRatio = Object.hasOwn(evidence, 'imbalance_ratio_pct');
    var ratio = evidence.imbalance_ratio_pct;
    if (hasRatio && (!Number.isFinite(ratio) || ratio < 0 || ratio > 100)) {
      return note(t('物料衡算证据格式无效，无法预览'));
    }

    function row(label, value) {
      return '<tr><th scope="row">' + escapeHtml(label) + '</th>' +
        '<td style="overflow-wrap:anywhere">' + escapeHtml(value) + '</td></tr>';
    }
    return start + '<table class="data-table"><tbody>' +
      row(t('衡算结论'), conclusions[evidence.conclusion]) +
      row(t('疑似测点代号'), evidence.suspect_points.length ? evidence.suspect_points.join(', ') : t('未包含疑似测点代号')) +
      row(t('失衡率'), hasRatio ? String(ratio) + '%' : t('未提供')) +
      row(t('精度依据'), evidence.precision_basis === 'DEFAULT_ADVISORY'
        ? t('部分测点按默认精度，结论仅作提示') : t('已声明的测点精度')) +
      '</tbody></table>' + end;
  }

  function isUnclassifiedCoverageIssue(issue) {
    if (!issue || !issue.field_code) return false;
    if (issue.issue_kind === 'UNCLASSIFIED') return true;
    return !issue.issue_kind && /尚未登记有效的\s*A\/B\/C\s*分级/.test(String(issue.reason || ''));
  }

  function extractUnclassifiedIssues(issues) {
    var list = Array.isArray(issues) ? issues : [];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!isUnclassifiedCoverageIssue(item)) continue;
      if (seen[item.field_code]) continue;
      seen[item.field_code] = true;
      out.push(item);
    }
    return out;
  }

  function render(request) {
    var requestId = String(request.preview_id || '');
    var taskId = Number(request.task_id);
    if (!requestId || !Number.isInteger(taskId) || typeof request.request_sha256 !== 'string'
      || typeof request.content_sha256 !== 'string' || typeof request.outbound_body !== 'string') {
      active = false;
      if (requestId) window.api.model.resolveOutboundPreview(requestId, null).catch(function() { /* 忽略非关键回退异常 */ });
      showToast(t('完整外发预览数据无效，已阻断发送'), 'error');
      setTimeout(next, 0);
      return;
    }

    var state = Object.assign({}, request);
    var settled = false;
    var reRendering = false;
    var countdownTimer = null;
    var expiresAtMs = Date.parse(state.expires_at);
    var maxExpiresAtMs = Date.parse(state.max_expires_at);
    // 主进程没给到期时间（旧版本）时按 10 分钟兜底显示；真正的超时仍由主进程定时器执行
    if (!isFinite(expiresAtMs)) expiresAtMs = Date.now() + 10 * 60 * 1000;
    if (!isFinite(maxExpiresAtMs)) maxExpiresAtMs = expiresAtMs;
    var extendNote = '';
    var quickClassifyOpen = false;
    var quickClassifyBusy = false;
    var quickClassifyError = '';
    var quickClassifySuccessNote = '';

    function stopCountdown() { if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; } }

    function mountDialog() {
      stopCountdown();
      var identityMappings = Array.isArray(state.identity_mappings) ? state.identity_mappings : [];
      var fieldMappings = Array.isArray(state.field_mappings) ? state.field_mappings : [];
      var newIdentityIndexes = new Set(Array.isArray(state.new_identity_mapping_indexes) ? state.new_identity_mapping_indexes : []);
      var newFieldIndexes = new Set(Array.isArray(state.new_field_mapping_indexes) ? state.new_field_mapping_indexes : []);
      var headerSummary = Array.isArray(state.header_summary) ? state.header_summary : [];
      var coverageIssues = Array.isArray(state.coverage_issues) ? state.coverage_issues : [];
      var unclassifiedIssues = extractUnclassifiedIssues(coverageIssues);
      var isAdmin = typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role === 'admin';
      var canQuickClassify = isAdmin
        && unclassifiedIssues.length > 0
        && window.api && window.api.field && typeof window.api.field.quickClassifyOutboundB === 'function'
        && window.api.auth && typeof window.api.auth.requestCapability === 'function';

      var quickClassifyHtml = '';
      if (unclassifiedIssues.length > 0) {
        if (canQuickClassify) {
          var codePreview = unclassifiedIssues.slice(0, 6).map(function(it) {
            return escapeHtml((it.field_name || it.field_code) + ' [' + it.field_code + ']');
          }).join('、') + (unclassifiedIssues.length > 6 ? t(' 等 {n} 项', { n: unclassifiedIssues.length }) : '');
          quickClassifyHtml = '<div data-outbound-quick-b-panel style="margin-top:8px;padding:8px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-secondary)">' +
            '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-primary);margin-bottom:6px">' +
              escapeHtml(t('以下 {n} 个新建/待分类字段默认处于「本机草稿 · 待分类」且禁止直接外发：', { n: unclassifiedIssues.length })) + codePreview +
            '</div>' +
            (!quickClassifyOpen
              ? '<button type="button" class="btn btn-primary" data-outbound-quick-b-open>' +
                  escapeHtml(t('一键将本次未分级字段批量设为 B 类脱敏外发（需二次验密确认）')) +
                '</button>'
              : '<div style="margin-top:6px">' +
                  '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:6px">' +
                    escapeHtml(t('B 类脱敏外发：允许脱敏后出境、不进入原文还原白名单，并写入链式审计日志。请输入管理员密码完成二次验密：')) +
                  '</div>' +
                  '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
                    '<input type="password" class="form-input" data-outbound-quick-b-password autocomplete="current-password" ' +
                      'placeholder="' + escapeHtml(t('请输入管理员密码确认')) + '" style="flex:1;min-width:180px" ' + (quickClassifyBusy ? 'disabled' : '') + ' />' +
                    '<button type="button" class="btn btn-primary" data-outbound-quick-b-submit' + (quickClassifyBusy ? ' disabled' : '') + '>' +
                      escapeHtml(quickClassifyBusy ? t('正在验密并刷新…') : t('验证密码并批量设为 B 类')) +
                    '</button>' +
                    '<button type="button" class="btn btn-outline" data-outbound-quick-b-cancel' + (quickClassifyBusy ? ' disabled' : '') + '>' +
                      escapeHtml(t('取消')) +
                    '</button>' +
                  '</div>' +
                  (quickClassifyError
                    ? '<div role="alert" data-outbound-quick-b-error style="margin-top:6px;color:var(--danger,#E24B4A);font-size:calc(12px * var(--font-scale))">' + escapeHtml(quickClassifyError) + '</div>'
                    : '') +
                '</div>') +
          '</div>';
        } else {
          quickClassifyHtml = '<div style="margin-top:6px;color:var(--text-secondary)">' +
            escapeHtml(t('未分级字段默认处于「本机草稿 · 待分类」，需要系统管理员完成二次验密分级后方可外发。')) +
          '</div>';
        }
      }

      var coverageHtml = coverageIssues.length
        ? '<div role="alert" style="padding:10px 12px;margin-bottom:10px;border:1px solid var(--danger,#E24B4A);border-radius:8px;background:rgba(226,75,74,.08);color:var(--text-primary)">' +
            '<b>' + t('策略未覆盖，已阻断发送') + '</b><ul style="margin:6px 0 0;padding-left:22px">' +
            coverageIssues.map(function(issue) {
              return '<li>' + escapeHtml((issue.field_name || issue.field_code || '') + ' [' + (issue.field_code || '') + ']：' + (issue.reason || '策略覆盖待补齐')) +
                '<br><b>' + t('处理岗位：{role}', { role: escapeHtml(issue.required_role || t('系统管理员（维护字段分级与脱敏策略）')) }) + '</b></li>';
            }).join('') + '</ul>' + quickClassifyHtml +
            (unclassifiedIssues.length === 0 ? '<div style="margin-top:6px">' + t('完成分级和策略配置后，请重新发起分析。') + '</div>' : '') +
          '</div>'
        : (quickClassifySuccessNote
          ? '<div role="status" data-outbound-quick-b-success style="padding:9px 12px;margin-bottom:10px;border:1px solid var(--success,#198754);border-radius:8px;background:rgba(25,135,84,.08);color:var(--text-primary)">' +
              '<b>' + escapeHtml(t('就地分级已完成，覆盖率复检通过')) + '</b> · ' + escapeHtml(quickClassifySuccessNote) +
            '</div>'
          : '');
      var requiresNewScopeReview = state.binding_reason === 'new_destination' || state.binding_reason === 'new_aliases';
      var previewDetailsOpen = state.previously_confirmed && !requiresNewScopeReview && coverageIssues.length === 0 ? '' : ' open';
      var bindingNotice = state.binding_reason === 'new_destination'
        ? '<div role="status" style="padding:9px 12px;margin-bottom:10px;border:1px solid var(--warning,#EF9F27);border-radius:6px;background:color-mix(in srgb, var(--warning) 8%, transparent)">' + t('目的地址发生变化，本次请求需重新确认；新地址下的标识和字段别名已全部标出。') + '</div>'
        : state.binding_reason === 'new_aliases'
          ? '<div role="status" style="padding:9px 12px;margin-bottom:10px;border:1px solid var(--warning,#EF9F27);border-radius:6px;background:color-mix(in srgb, var(--warning) 8%, transparent)">' + t('本次请求包含尚未批准的标识或字段别名，已在清单中标出；确认后才会发送。') + '</div>'
          : '';
      var body = '<div style="font-size:calc(12px * var(--font-scale));line-height:1.65;color:var(--text-secondary)">' +
        '<div style="padding:10px 12px;margin-bottom:10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-secondary)">' +
          (state.previously_confirmed && !requiresNewScopeReview && coverageIssues.length === 0
            ? '<b style="color:var(--success,#198754)">' + t('与上次确认的预览一致') + '</b>'
            : '<b style="color:var(--warning,#b7791f)">' + t('请核对本次即将发送的完整请求') + '</b>') +
          '<div>' + t('任务 #{id} · {stage}', { id: taskId, stage: stageLabel(state.call_stage) }) + '</div>' +
          '<div data-outbound-preview-countdown style="font-weight:600"></div>' +
          '<div style="overflow-wrap:anywhere">' + t('发送目标：{url}', { url: escapeHtml(String(state.destination_url || '—')) }) + '</div>' +
          '<div>' + t('请求编号：{id}', { id: escapeHtml(String(state.request_id || '—')) }) + '</div>' +
          '<div style="font-family:var(--font-mono);overflow-wrap:anywhere">' + t('正文 SHA-256：{hash}', { hash: escapeHtml(String(state.content_sha256)) }) + '</div>' +
          '<div style="font-family:var(--font-mono);overflow-wrap:anywhere">' + t('请求 SHA-256：{hash}', { hash: escapeHtml(String(state.request_sha256)) }) + '</div>' +
          '<div style="font-family:var(--font-mono);overflow-wrap:anywhere">' + t('策略版本指纹：{hash}', { hash: escapeHtml(String(state.policy_version || '—')) }) + '</div>' +
          '<p style="margin:6px 0 0">' + t('本地原文和映射只在本机窗口展示；确认后，主进程仅发送上述请求并在发送前复核指纹。') + '</p>' +
        '</div>' +
        '<div role="status" data-experience-scope-exclusions style="margin-bottom:10px">' + escapeHtml(t('因未指定适用范围排除了 {n} 条手工经验。', { n: Number.isSafeInteger(state.excluded_unscoped_experience_count) && state.excluded_unscoped_experience_count >= 0 ? state.excluded_unscoped_experience_count : 0 })) + '</div>' +
        bindingNotice + coverageHtml +
        materialBalanceEvidenceHtml(state.material_balance_evidence, state.can_send === true && coverageIssues.length === 0) +
        (state.can_send === true && coverageIssues.length === 0 ? taskBackgroundEvidenceHtml(state.analysis_evidence, true) : '') +
        '<details' + previewDetailsOpen + ' style="margin-bottom:8px"><summary style="cursor:pointer;font-weight:600">' + t('完整出境请求体') + '</summary>' +
          '<pre style="max-height:42vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;background:var(--bg-tertiary);border-radius:6px;color:var(--text-primary)">' + escapeHtml(state.outbound_body) + '</pre></details>' +
        '<details' + previewDetailsOpen + ' style="margin-bottom:8px"><summary style="cursor:pointer;font-weight:600">' + t('发送头（凭据值已隐藏）') + '</summary>' +
          '<table class="data-table"><thead><tr><th>' + t('名称') + '</th><th>' + t('发送值') + '</th></tr></thead><tbody>' +
          (headerSummary.length ? headerSummary.map(function(row) {
            return '<tr><td>' + escapeHtml(row.name == null || row.name === '' ? '—' : String(row.name)) + '</td>' +
              '<td>' + escapeHtml(row.value == null || row.value === '' ? '—' : String(row.value)) + '</td></tr>';
          }).join('') : '') +
          '</tbody></table>' + (!headerSummary.length ? '<div style="color:var(--text-muted)">' + escapeHtml(t('无额外请求头')) + '</div>' : '') + '</details>' +
        '<details' + previewDetailsOpen + ' style="margin-bottom:8px"><summary style="cursor:pointer;font-weight:600">' + t('标识映射：本地原文 → 出境代号 → 策略（{n} 项）', { n: identityMappings.length }) + '</summary>' +
          '<div style="max-height:32vh;overflow:auto"><table class="data-table"><thead><tr><th>' + t('类别') + '</th><th>' + t('本地原文') + '</th><th>' + t('出境形态') + '</th><th>' + t('依据策略') + '</th></tr></thead><tbody>' +
          (identityMappings.length ? identityMappings.map(function(row, index) {
            return '<tr' + (newIdentityIndexes.has(index) ? ' style="background:color-mix(in srgb, var(--warning) 12%, transparent)"' : '') + '><td>' + escapeHtml(row.label == null || row.label === '' ? '—' : String(row.label)) +
              (newIdentityIndexes.has(index) ? ' <span class="gw-tag tag-warning">' + t('本次新增') + '</span>' : '') + '</td>' +
              '<td>' + escapeHtml(row.local_value == null || row.local_value === '' ? '—' : String(row.local_value)) + '</td>' +
              '<td>' + escapeHtml(row.outbound_value == null || row.outbound_value === '' ? '—' : String(row.outbound_value)) + '</td>' +
              '<td>' + escapeHtml(strategyLabel(row.policy)) + '</td></tr>';
          }).join('') : '') +
          '</tbody></table>' + (!identityMappings.length ? '<div style="color:var(--text-muted)">' + escapeHtml(t('本次请求没有身份标识映射')) + '</div>' : '') + '</div></details>' +
        '<details' + previewDetailsOpen + ' style="margin-bottom:8px"><summary style="cursor:pointer;font-weight:600">' + t('字段映射：本地值 → 出境值 → 策略（{n} 项）', { n: fieldMappings.length }) + '</summary>' +
          '<div style="max-height:32vh;overflow:auto"><table class="data-table"><thead><tr><th>' + t('类别 / 字段') + '</th><th>' + t('本地原文和值') + '</th><th>' + t('出境形态') + '</th><th>' + t('依据策略') + '</th></tr></thead><tbody>' +
          (fieldMappings.length ? fieldMappings.map(function(row, index) {
            return '<tr' + (newFieldIndexes.has(index) ? ' style="background:color-mix(in srgb, var(--warning) 12%, transparent)"' : '') + '><td>' + escapeHtml((row.category || '') + ' / ' + (row.field_name || row.field_code || '—')) +
              (newFieldIndexes.has(index) ? ' <span class="gw-tag tag-warning">' + t('本次新增') + '</span>' : '') + '</td>' +
              '<td>' + escapeHtml((row.field_code || '') + ' · ' + (row.local_value == null ? '—' : String(row.local_value))) + '</td>' +
              '<td>' + escapeHtml((row.field_code || '') + ' · ' + String(row.outbound_value == null ? '—' : row.outbound_value)) + '</td>' +
              '<td>' + escapeHtml(strategyLabel(row.policy)) + '</td></tr>';
          }).join('') : '') +
          '</tbody></table>' + (!fieldMappings.length ? '<div style="color:var(--text-muted)">' + escapeHtml(t('本次请求没有数值字段映射')) + '</div>' : '') + '</div></details>' +
        '<details' + previewDetailsOpen + ' style="margin-bottom:8px"><summary style="cursor:pointer;font-weight:600">' + t('本地完整任务上下文（仅本机）') + '</summary>' +
          '<pre style="max-height:34vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;background:var(--bg-tertiary);border-radius:6px;color:var(--text-primary)">' + escapeHtml(String(state.local_context_json || '')) + '</pre></details>' +
        '</div>';
      var footer = '<button type="button" class="btn btn-outline" data-outbound-preview-extend style="display:none">' + t('延长 10 分钟') + '</button>' +
        '<button type="button" class="btn btn-outline" data-outbound-preview-cancel>' + t('取消并阻断本次发送') + '</button>' +
        '<button type="button" class="btn btn-primary" data-outbound-preview-approve' + (coverageIssues.length ? ' disabled' : '') + '>' +
          (coverageIssues.length ? t('发送已阻断，请先处理未覆盖项') : t('确认并发送此完整请求')) + '</button>';
      // ⑲：只能用底部两个显式按钮结束；点遮罩/按 Esc 不再等于「拒绝并取消整次分析」。
      reRendering = true;
      showModal(icon('shield-check', { size: 16 }) + ' ' + t('完整外发预览'), body, footer, true, { dismissible: false });
      reRendering = false;
      var dialog = document.getElementById('globalModal');
      if (!dialog) {
        active = false;
        window.api.model.resolveOutboundPreview(requestId, null).catch(function() { /* 忽略非关键回退异常 */ });
        setTimeout(next, 0);
        return;
      }
      var buttons = dialog.querySelectorAll('[data-outbound-preview-approve], [data-outbound-preview-cancel]');
      var countdownEl = dialog.querySelector('[data-outbound-preview-countdown]');
      var extendBtn = dialog.querySelector('[data-outbound-preview-extend]');

      function expirePreview() {
        if (settled) return;
        settled = true;
        stopCountdown();
        // 主进程的定时器同时到期并按「未确认」处理；这里只负责收起窗口并如实告知，什么都没发送
        window.api.model.resolveOutboundPreview(requestId, null).catch(function() { /* 主进程定时器同样会到期并按未确认处理，这里失败无需处理 */ });
        active = false;
        closeModal();
        showToast(t('完整外发预览已超时，本次未发送任何内容，请重新发起分析'), 'warning');
        setTimeout(next, 0);
      }
      function tick() {
        var cState = window.outboundPreviewCountdown(expiresAtMs, Date.now(), maxExpiresAtMs);
        if (cState.expired) { expirePreview(); return; }
        if (countdownEl) {
          countdownEl.textContent = t('剩余 {time}', { time: cState.text }) + (extendNote ? ' · ' + extendNote : '');
          countdownEl.style.color = cState.warn ? 'var(--warning,#b7791f)' : 'var(--text-secondary)';
        }
        if (extendBtn) extendBtn.style.display = (cState.warn && cState.canExtend && !settled) ? '' : 'none';
      }
      if (extendBtn) extendBtn.addEventListener('click', function() {
        if (settled) return;
        extendBtn.disabled = true;
        window.api.model.extendOutboundPreview(requestId).then(function(result) {
          var data = result && result.ok ? result.data : null;
          if (data && data.ok) {
            expiresAtMs = Date.parse(data.expires_at);
          } else if (data && data.reason === 'MAX_REACHED') {
            extendNote = t('已达延长上限（累计 60 分钟）');
            maxExpiresAtMs = expiresAtMs;
          } else {
            showToast(t('延长失败：预览已失效，请重新发起分析'), 'error');
          }
        }).catch(function(error) {
          showToast(t('延长失败：{error}', { error: gwApiErr(error, t('未知错误')) }), 'error');
        }).then(function() { extendBtn.disabled = false; tick(); });
      });
      tick();
      countdownTimer = setInterval(tick, 1000);

      function resolvePreview(approvedHash) {
        if (settled) return;
        settled = true;
        stopCountdown();
        buttons.forEach(function(button) { button.disabled = true; });
        window.api.model.resolveOutboundPreview(requestId, approvedHash).then(function(result) {
          if (!result || !result.ok || !result.data) {
            active = false;
            closeModal();
            showToast(t('预览审批已失效，请重新发起分析'), 'error');
            setTimeout(next, 0);
            return;
          }
          active = false;
          closeModal();
          setTimeout(next, 0);
        }).catch(function(error) {
          settled = false;
          buttons.forEach(function(button) { button.disabled = false; });
          showToast(t('提交预览确认失败：{error}', { error: gwApiErr(error, t('未知错误')) }), 'error');
        });
      }

      var openQuickBtn = dialog.querySelector('[data-outbound-quick-b-open]');
      if (openQuickBtn) {
        openQuickBtn.addEventListener('click', function() {
          if (settled || quickClassifyBusy) return;
          quickClassifyOpen = true;
          quickClassifyError = '';
          mountDialog();
          var pwInput = document.querySelector('#globalModal [data-outbound-quick-b-password]');
          if (pwInput) pwInput.focus();
        });
      }
      var cancelQuickBtn = dialog.querySelector('[data-outbound-quick-b-cancel]');
      if (cancelQuickBtn) {
        cancelQuickBtn.addEventListener('click', function() {
          if (settled || quickClassifyBusy) return;
          quickClassifyOpen = false;
          quickClassifyError = '';
          mountDialog();
        });
      }
      var submitQuickBtn = dialog.querySelector('[data-outbound-quick-b-submit]');
      var quickPwEl = dialog.querySelector('[data-outbound-quick-b-password]');
      async function runQuickClassify() {
        if (settled || quickClassifyBusy) return;
        var pwd = quickPwEl ? String(quickPwEl.value || '') : '';
        if (quickPwEl) quickPwEl.value = '';
        if (!pwd.trim()) {
          quickClassifyError = t('请输入管理员密码');
          mountDialog();
          return;
        }
        var codes = unclassifiedIssues.map(function(it) { return it.field_code; });
        quickClassifyBusy = true;
        quickClassifyError = '';
        mountDialog();
        try {
          var capRes = await window.api.auth.requestCapability(pwd, 'field:quickClassifyOutboundB');
          if (settled) return;
          if (!capRes || !capRes.ok || !capRes.data || typeof capRes.data.token !== 'string' || !capRes.data.token) {
            quickClassifyBusy = false;
            quickClassifyError = t((capRes && (capRes.errorMsg || capRes.error)) || '密码错误或无管理员权限，请重试');
            mountDialog();
            return;
          }
          var res = await window.api.field.quickClassifyOutboundB({
            task_id: taskId,
            preview_id: requestId,
            field_codes: codes,
          }, capRes.data.token);
          if (settled) return;
          quickClassifyBusy = false;
          if (!res || !res.ok || !res.data) {
            quickClassifyError = gwApiErr(res, t('批量设为 B 类脱敏外发失败'));
            mountDialog();
            return;
          }
          var data = res.data;
          quickClassifyOpen = false;
          quickClassifyError = '';
          if (data.preview_refreshed) {
            if (typeof data.policy_version === 'string') state.policy_version = data.policy_version;
            if (Array.isArray(data.coverage_issues)) state.coverage_issues = data.coverage_issues;
            state.can_send = data.can_send === true && (!Array.isArray(data.coverage_issues) || data.coverage_issues.length === 0);
            if (Object.prototype.hasOwnProperty.call(data, 'material_balance_evidence')) {
              state.material_balance_evidence = data.material_balance_evidence;
            }
            if (Object.prototype.hasOwnProperty.call(data, 'analysis_evidence')) {
              state.analysis_evidence = data.analysis_evidence;
            }
          }
          quickClassifySuccessNote = t('已将 {n} 个未分级字段批量设为 B 类脱敏外发并记录审计日志', { n: data.updated_count || codes.length });
          showToast(quickClassifySuccessNote, 'success');
          mountDialog();
        } catch (err) {
          if (settled) return;
          quickClassifyBusy = false;
          quickClassifyError = t('批量设为 B 类失败：{error}', { error: gwApiErr(err, t('未知错误')) });
          mountDialog();
        }
      }
      if (submitQuickBtn) submitQuickBtn.addEventListener('click', runQuickClassify);
      if (quickPwEl) {
        quickPwEl.addEventListener('keydown', function(e) {
          if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); runQuickClassify(); }
        });
      }

      var approve = dialog.querySelector('[data-outbound-preview-approve]');
      var cancel = dialog.querySelector('[data-outbound-preview-cancel]');
      if (approve) approve.addEventListener('click', function() { resolvePreview(String(state.request_sha256)); });
      if (cancel) cancel.addEventListener('click', function() { resolvePreview(null); });
      dialog.addEventListener('close', function() {
        if (!settled && !reRendering) resolvePreview(null);
      }, { once: true });
    }

    mountDialog();
  }

  function next() {
    if (active || queue.length === 0) return;
    active = true;
    render(queue.shift());
  }

  window.api.onOutboundPreviewRequired(function(request) {
    queue.push(request || {});
    next();
  });
})();

// Q209：只在当前任务查看可独立核验的实测格。版本票仅留在本次窗口的闭包中。
function _ctAttachLabReview(taskId, actor, dialog) {
  var root = dialog && dialog.querySelector('#taskLabReview');
  var load = root && root.querySelector('button');
  if (!load) return;
  var content = root.querySelector('[role=status]'), busy = false;
  function current() {
    return actor && currentUserInfo === actor && currentPage === 'page-task-center' &&
      dialog === _capOpenModal() && root.isConnected;
  }
  function failure() {
    busy = false;
    content.textContent = t('无法确认实测值或核验权限，请重新读取。');
    load.disabled = false;
  }
  function valid(row) {
    return row && typeof row.fieldCode === 'string' && row.fieldCode.trim() &&
      Number.isSafeInteger(row.receiptId) && row.receiptId > 0 && Number.isSafeInteger(row.sourceRow) && row.sourceRow > 0 &&
      typeof row.batchNo === 'string' && row.batchNo.trim() && Number.isFinite(row.value) &&
      typeof row.unit === 'string' && row.unit.trim() && typeof row.ticket === 'string' &&
      /^[0-9a-f]{64}$/.test(row.ticket) && typeof row.sampledAtUtc === 'string' &&
      Number.isFinite(Date.parse(row.sampledAtUtc)) && new Date(row.sampledAtUtc).toISOString() === row.sampledAtUtc;
  }
  load._labRead = async function () {
    if (!current() || busy) return;
    busy = true; load.disabled = true;
    content.textContent = t('加载中…');
    try {
      var res = await window.api.labCellReview.listReceipts({ taskId:taskId });
      if (!current()) return;
      var rows = res && res.ok === true && res.data;
      if (!Array.isArray(rows) || !rows.every(valid) || new Set(rows.map(function(r) { return r.ticket; })).size !== rows.length) {
        failure(); return;
      }
      content.textContent = rows.length ? t('请逐项核对原始回执。仅追加独立实测凭证，不修改分析结果或模型资格。') : t('当前没有您可核验的实测值。');
      rows.forEach(function(row) {
        var isSelf = row.verificationStatus === 'SELF_VERIFIED';
        var modeBadge = isSelf
          ? ' <span class="badge badge-warn">' + escapeHtml(t('单人自核（仅单机档，非独立异人核验）')) + '</span>'
          : '';
        var line = document.createElement('div');
        line.className = 'gw-card p-3';
        line.innerHTML = '<strong>' + escapeHtml(row.fieldCode) + ' · ' + escapeHtml(String(row.value)) + ' ' + escapeHtml(row.unit) +
          '</strong>' + modeBadge + '<p>' + t('回执编号') + ' ' + escapeHtml(row.receiptId) + ' · ' + t('来源行') + ' ' + escapeHtml(row.sourceRow) +
          ' · ' + t('批号') + ' ' + escapeHtml(row.batchNo) + '</p><p>' + t('采样时间（UTC）') + ' ' + escapeHtml(row.sampledAtUtc) +
          '</p><label><input type="checkbox" ' + gwAction.on('change', 'task.labChecked') + '> ' +
          t('我已核对回执、批号、字段、采样时间、数值和单位') + '</label> ' +
          '<button type="button" class="btn btn-outline btn-sm" disabled ' + gwAction('task.labVerify') + '>' +
          escapeHtml(isSelf ? t('确认单人自核') : t('确认核验')) + '</button>';
        content.appendChild(line);
        var button = line.querySelector('button'), checked = line.querySelector('input');
        checked._labCheck = function () { if (current() && !busy) button.disabled = !checked.checked; };
        button._labVerify = async function () {
          if (!current() || busy || !line.isConnected || !checked.checked || button.disabled) return;
          busy = true; load.disabled = true;
          content.querySelectorAll('input,button').forEach(function(el) { el.disabled = true; });
          try {
            var receipt = await window.api.labCellReview.verifyReceipt({ taskId:taskId, ticket:row.ticket });
            if (!current()) return;
            if (!receipt || receipt.ok !== true || !receipt.data || receipt.data.verified !== true) { failure(); return; }
            content.textContent = receipt.data.verificationStatus === 'SELF_VERIFIED'
              ? t('本项单人自核（SELF_VERIFIED）已记录，不作为独立异人核验凭证。请重新读取其余待核验项。')
              : t('本项核验已记录。请重新读取其余待核验项。');
            busy = false; load.disabled = false;
          } catch (_) { if (current()) failure(); }
        };
      });
      busy = false; load.disabled = false;
    } catch (_) { if (current()) failure(); }
  };
}
