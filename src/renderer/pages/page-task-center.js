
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
function taskStagePage(status) {
  if (ANALYSIS_TASK_STATUSES.indexOf(status) >= 0) return { key: 'analysis', label: '分析任务', pageId: 'page-task-center' };
  if (status === 'result_generated' || status === 'awaiting_expert_decision') return { key: 'decision', label: '决策分析', pageId: 'page-decision-center' };
  return { key: 'feedback', label: '反馈与验证', pageId: 'page-feedback-center' };
}
window.taskStagePage = taskStagePage;

async function renderTaskCenter() {
  var el = getPageContentEl();
  if (!el) return;

  // ── 工艺名映射（process_code → process_name），容错空映射 ──
  var _processMap = {};
  try {
    var _pr = await window.api.graph.listProcesses();
    var _procs = (_pr && _pr.ok && Array.isArray(_pr.data)) ? _pr.data : (Array.isArray(_pr) ? _pr : []);
    _procs.forEach(function(p) { if (p.process_code) _processMap[p.process_code] = p.process_name || p.process_code; });
  } catch (e) { /* 工艺列表加载失败，工艺列显示 process_code */ }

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
    taskListData = result && result.tasks ? result.tasks : (Array.isArray(result) ? result : []);
    taskListFilter.total = result && result.total != null ? result.total : taskListData.length;
  } catch (e) {
    taskListData = [];
    taskListFilter.total = 0;
  }

  // ── 过滤栏 ──
  var filterBar = '<div class="filters">' +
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

  var html = '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' +
    '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;justify-content:space-between">' +
    filterBar +
    '<div style="display:flex;align-items:center;gap:8px">' +
    '<button class="gw-btn-outline" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('task.goRecycleBin') + '>' +
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/></svg>' +
    t('任务回收站') + '</button>' +
    '<button class="gw-btn primary" ' + gwAction('task.showCreateModal') + '>' + t('+ 创建任务') + '</button>' +
    '</div>' +
  '</div>';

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
      var routingMode = t.routing_mode || 'cloud_only';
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
            primary = (reason ? '<span class="text-xs">' + escapeHtml(reason) + '</span> ' : '') + '<button class="gw-btn danger" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.retryCallModel', tid) + '>' + window.t('重新分析') + '</button>';
          }
          else if (st === 'result_generated' || st === 'awaiting_expert_decision') primary = '<button class="gw-btn primary" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.openExpertDecision', tid) + '>' + window.t('专家决策') + '</button>';
          else if (st === 'decision_finalized') primary = '<button class="gw-btn" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.showFeedbackModal', tid) + '>' + window.t('填写反馈') + '</button>';
          else if (st === 'awaiting_feedback') primary = '<button class="gw-btn" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.showFeedbackModal', tid) + '>' + window.t('填写反馈') + '</button>';
          else if (st === 'feedback_completed') primary = '<button class="gw-btn primary" style="font-size:calc(12px * var(--font-scale));padding:5px 10px;display:inline-flex;align-items:center;gap:6px" ' + gwAction('task.archiveTask', tid) + '>' + icon('archive',{size:12}) + window.t('直接归档') + '</button>';
          else if (st === 'reviewing') primary = '<button class="gw-btn" style="font-size:calc(12px * var(--font-scale));padding:5px 10px" ' + gwAction('task.openReviewModal', tid) + '>' + window.t('生成复盘报告') + '</button>';
          else if (st === 'review_completed') primary = '<button class="gw-btn" style="font-size:calc(12px * var(--font-scale));padding:5px 10px;display:inline-flex;align-items:center;gap:6px" ' + gwAction('task.archiveTask', tid) + '>' + icon('archive',{size:12}) + window.t('归档') + '</button>';
          var menuItems = '<div class="task-dropdown-item" ' + gwAction('task.menuViewDetail', tid) + '>' + window.t('详情') + '</div>' +
            (st === 'draft' || st === 'ready_for_review' ? '<div class="task-dropdown-item" tabindex="0" role="menuitem" ' + gwAction('task.openDataEditor', tid) + '>' + window.t('录入/修改数据') + '</div>' : '') +
            (st === 'ready_for_review' ? '<div class="task-dropdown-item" tabindex="0" role="menuitem" ' + gwAction('task.openDesensPreview', tid) + '>' + window.t('调整脱敏策略') + '</div>' +
              '<div class="task-dropdown-item" tabindex="0" role="menuitem" ' + gwAction('task.chooseOutboundMethod', tid) + '>' + window.t('选择模型与发送方式') + '</div>' : '') +
            '<div class="task-dropdown-item" ' + gwAction('task.menuCloneTask', tid) + '>' + window.t('克隆') + '</div>' +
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

window.updateCreateTaskTypeFields = function(type) {
  var el = document.getElementById('ctTypeFields');
  if (el) el.innerHTML = _buildTaskTypeFields(type);
};

// 保密级别与运行模式两个字段完全独立，不互相联动（用户自主决策路由策略）
// _ctSyncRoutingHint 已移除

var _ctBatchAssignableUsers = Object.create(null);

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
  var batchId = selectEl && selectEl.value ? String(selectEl.value) : '';
  var responsible = document.getElementById('ctResponsibleUser');
  var executor = document.getElementById('ctExecutorUser');
  if (!batchId || !responsible || !executor) return;
  responsible.disabled = true;
  executor.disabled = true;
  try {
    if (!_ctBatchAssignableUsers[batchId]) {
      var result = await window.api.batchLineage.listAssignableUsers(batchId);
      _ctBatchAssignableUsers[batchId] = result && result.ok && Array.isArray(result.data) ? result.data : [];
    }
    responsible.innerHTML = _ctAssigneeOptions(_ctBatchAssignableUsers[batchId], '请选择责任人');
    executor.innerHTML = _ctAssigneeOptions(_ctBatchAssignableUsers[batchId], '请选择执行人');
  } catch (e) {
    responsible.innerHTML = _ctAssigneeOptions([], '读取可分派人员失败');
    executor.innerHTML = _ctAssigneeOptions([], '读取可分派人员失败');
  }
  responsible.disabled = false;
  executor.disabled = false;
};

// U4（TC64-TASK-CREATE）：两条创建路径此前是两个不同弹窗——标题不同、字段顺序不同、
// 生产批次路径缺任务类型/保密级别/运行模式三项（production-batch-task-service.ts 硬编码写死），
// 且切换路径会触发 showModal→closeModal 整体销毁重建 <dialog>，已填字段全部丢失。
// 现改为单一骨架：公共字段（创建方式/任务名称/任务类型/保密级别/运行模式）与路径专属区
// （#ctPathSection）分离，切换路径只重渲染专属区，不销毁重建、不丢公共字段已填值。
var _ctRuntimeMode = null;
var _ctConfirmedBatchesCache = null;

async function _ctFetchConfirmedBatches() {
  try {
    var res = await window.api.batchLineage.list();
    var batches = res && res.ok && Array.isArray(res.data) ? res.data : [];
    return batches.filter(function(batch) { return batch && batch.status === 'confirmed'; });
  } catch (e) { return []; }
}

function _ctBuildCommonFieldsHtml(path, runtimeMode, defaults) {
  defaults = defaults || {};
  var type = defaults.type || 'target_achievement';
  var conf = defaults.conf || 'normal';
  var routing = defaults.routing || '';
  var unavailableProductionBatch = runtimeMode === 'PRODUCTION' && Array.isArray(_ctConfirmedBatchesCache) && _ctConfirmedBatchesCache.length === 0;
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
async function _ctBuildProductionSectionHtml() {
  var confirmedBatches = _ctConfirmedBatchesCache || (_ctConfirmedBatchesCache = await _ctFetchConfirmedBatches());
  _ctBatchAssignableUsers = Object.create(null);
  var firstBatchId = confirmedBatches.length ? String(confirmedBatches[0].id) : '';
  if (firstBatchId) {
    try {
      var assigneeRes = await window.api.batchLineage.listAssignableUsers(firstBatchId);
      _ctBatchAssignableUsers[firstBatchId] = assigneeRes && assigneeRes.ok && Array.isArray(assigneeRes.data)
        ? assigneeRes.data : [];
    } catch (e) { _ctBatchAssignableUsers[firstBatchId] = []; }
  }
  var batchOptions = confirmedBatches.map(function(batch) {
    var label = (batch.batch_no || batch.id) + ' · ' + (batch.process_code || t('未标注工艺'));
    return '<option value="' + escapeHtml(String(batch.id)) + '">' + escapeHtml(label) + '</option>';
  }).join('');
  return '<div class="form-group"><label class="form-label">' + t('已确认生产批次 ★') + '</label><select class="form-select" id="ctProductionBatch" ' + gwAction.on('change', 'task.productionBatchChange') + '>' + batchOptions + '</select></div>' +
    '<div class="form-row"><div class="form-group"><label class="form-label">' + t('责任人 ★') + '</label><select class="form-select" id="ctResponsibleUser">' + _ctAssigneeOptions(_ctBatchAssignableUsers[firstBatchId], '请选择责任人') + '</select></div>' +
    '<div class="form-group"><label class="form-label">' + t('执行人 ★') + '</label><select class="form-select" id="ctExecutorUser">' + _ctAssigneeOptions(_ctBatchAssignableUsers[firstBatchId], '请选择执行人') + '</select></div></div>' +
    '<div class="form-group"><label class="form-label">' + t('目标摘要') + '</label><textarea class="form-textarea" id="ctTarget" maxlength="4000" rows="3" placeholder="' + escapeHtml(t('可补充本次分析目标；过程窗、字段和来源血缘将由批次事实自动灌入。')) + '"></textarea></div>' +
    '<div class="form-group" style="margin-bottom:0;padding:8px 10px;background:var(--bg-secondary);border-radius:6px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' +
      escapeHtml(t('将按所选已确认生产批次创建任务，任务类型/保密级别/运行模式默认沿用上方设置，可按需调整；过程窗、字段和来源血缘由批次事实自动灌入。')) + '</div>';
}

// 研发路径专属区：关联周期（可选）+ 按任务类型变化的目标/约束引导字段。
async function _ctBuildResearchSectionHtml(defaultType) {
  var cycleSectionHtml = '';
  // P0-A3：关联周期（可选）—— 仅当存在进行中周期时才显示该区块，避免无周期图谱的用户被打扰
  try {
    var cyclesRes = await window.api.cycle.listInProgress();
    if (cyclesRes && cyclesRes.ok && Array.isArray(cyclesRes.data) && cyclesRes.data.length > 0) {
      var graphRes = await window.api.graph.listAll();
      var nodeMap = {};
      if (graphRes && graphRes.ok && graphRes.data && Array.isArray(graphRes.data.nodes)) {
        graphRes.data.nodes.forEach(function(n) { nodeMap[n.node_id] = n; });
      }
      var cycleOptions = cyclesRes.data.map(function(c) {
        var nd = nodeMap[c.node_id] || {};
        var nodeLabel = (nd.display_name || c.node_id) + (nd.node_code ? ' (' + nd.node_code + ')' : '');
        var hours = isoHoursDiff(c.started_at, null);
        var hoursLabel = hours != null ? (' · ' + t('已运行 {h} 小时', { h: hours })) : '';
        var optLabel = nodeLabel + ' · ' + cycleTypeLabel(c.cycle_type) + ' #' + (c.cycle_no != null ? c.cycle_no : '—') + hoursLabel;
        return '<option value="' + escapeHtml(c.cycle_id) + '" data-started="' + escapeHtml(c.started_at) + '">' + escapeHtml(optLabel) + '</option>';
      }).join('');
      cycleSectionHtml =
        '<div class="form-row">' +
          '<div class="form-group">' +
            '<label class="form-label">' + t('关联周期（可选）') + '</label>' +
            '<select class="form-select" id="ctCycle" ' + gwAction.on('change', 'task.cycleSelectChange') + '>' +
              '<option value="">' + t('不关联') + '</option>' +
              cycleOptions +
            '</select>' +
          '</div>' +
          '<div class="form-group">' +
            '<label class="form-label">' + t('周期内时长 (h)') + '</label>' +
            '<input class="form-input" id="ctCyclePhaseHours" type="number" min="0" step="0.01" placeholder="' + escapeHtml(t('选择周期后自动计算，可编辑')) + '">' +
          '</div>' +
        '</div>';
    }
  } catch (e) {
    // 周期数据获取失败不阻断建任务（降级哲学：不显示该可选区块）
  }
  return cycleSectionHtml + '<div id="ctTypeFields">' + _buildTaskTypeFields(defaultType) + '</div>';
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
    '<select class="form-select" id="ctProcessCode"><option value="">' + escapeHtml(t('请选择工艺')) + '</option>' + processOptions + '</select>' +
    (processes.length ? '' : '<div style="margin-top:4px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('当前账号没有可用工艺，请联系管理员配置工艺或访问范围。')) + '</div>') +
    '</div>';
  return processHtml + await _ctBuildResearchSectionHtml(defaultType);
}

window.showCreateTaskModal = async function(requestedPath) {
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
  if (!runtimeMode) {
    var modeBlockedBody = '<div class="empty-state"><div class="empty-state-title">' + escapeHtml(t('无法确认当前数据模式')) + '</div>' +
      '<div class="empty-state-desc">' + escapeHtml(t('为避免把研发任务误作生产证据，当前已暂停新建任务。请重试读取运行模式。')) + '</div></div>';
    var modeBlockedFooter = '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('task.retryCreateModal') + '>' + t('重试') + '</button>';
    showModal(t('创建分析任务'), modeBlockedBody, modeBlockedFooter);
    return;
  }
  _ctRuntimeMode = runtimeMode;
  _ctConfirmedBatchesCache = null; // 每次全新打开都重新取数，避免沿用上一次打开时的陈旧批次列表
  var creationPath = runtimeMode === 'PRODUCTION'
    ? (requestedPath === 'production_batch' ? 'production_batch' : 'file_source')
    : (requestedPath === 'production_batch' ? 'production_batch' : 'research');
  if (runtimeMode === 'PRODUCTION') _ctConfirmedBatchesCache = await _ctFetchConfirmedBatches();
  if (creationPath === 'production_batch') {
    if (!_ctConfirmedBatchesCache) _ctConfirmedBatchesCache = await _ctFetchConfirmedBatches();
    // 用户明确选择批次路径但当前没有可见批次时，给出空任务入口。
    if (runtimeMode === 'PRODUCTION' && !_ctConfirmedBatchesCache.length) {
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
  var commonHtml = _ctBuildCommonFieldsHtml(creationPath, runtimeMode, defaults);
  var sectionHtml = creationPath === 'production_batch'
    ? await _ctBuildProductionSectionHtml()
    : creationPath === 'file_source'
      ? await _ctBuildFileSourceSectionHtml(defaults.type)
      : await _ctBuildResearchSectionHtml(defaults.type);
  var footer = '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('task.createTask') + '>' + t('创建并进入录入') + '</button>';
  // modal-form-compact：创建任务表单字号比全局表单小一档（用户反馈窄弹窗里偏大）
  // 问题#13：任务类型下拉项文案较长（如「目标达成 — 已知现状，求操作方案」），
  // 700px 窄弹窗里两列布局会把下拉文字截断，故用 wide=true（960px）让任务类型完整显示。
  // #ctPathSection 固定 min-height：两条路径字段行数不同，切换时高度骤变会「消抖」为闪烁感。
  showModal(t('创建分析任务'), '<div class="modal-form-compact">' + commonHtml + '<div id="ctPathSection" style="min-height:260px">' + sectionHtml + '</div></div>', footer, true);
};

// U4：切换创建方式时只重渲染 #ctPathSection，不调用 showModal/closeModal——
// 不销毁重建 <dialog>，公共字段（任务名称/任务类型/保密级别/运行模式）原样保留。
window.switchCreateTaskPath = async function(path) {
  var section = document.getElementById('ctPathSection');
  if (!section) return; // 弹窗已不在，异常兜底
  var validProductionPath = path === 'production_batch' || path === 'file_source';
  path = _ctRuntimeMode === 'PRODUCTION'
    ? (validProductionPath ? path : 'file_source')
    : (path === 'production_batch' ? 'production_batch' : 'research');
  var typeEl = document.getElementById('ctType');
  var currentType = typeEl ? typeEl.value : 'target_achievement';
  section.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + t('正在加载…') + '</p></div>';
  try {
    var html;
    if (path === 'production_batch') {
      var batches = _ctConfirmedBatchesCache || (_ctConfirmedBatchesCache = await _ctFetchConfirmedBatches());
      html = _ctRuntimeMode === 'PRODUCTION' && !batches.length
        ? '<div class="empty-state"><div class="empty-state-title">' + escapeHtml(t('当前授权范围内暂无可用的已确认生产批次')) + '</div>' +
          '<div class="empty-state-desc">' + escapeHtml(t('你仍可先新建空任务，选择工艺后导入文件或手工录入；如需使用已确认批次，请联系管理员核对工艺授权或任务分派。')) + '</div>' +
          '<button class="btn btn-primary" ' + gwAction('task.createFileSourceTask') + '>' + t('新建任务（导入或录入数据）') + '</button></div>'
        : await _ctBuildProductionSectionHtml();
    } else if (path === 'file_source') {
      html = await _ctBuildFileSourceSectionHtml(currentType);
    } else {
      html = await _ctBuildResearchSectionHtml(currentType);
    }
    // 异步取数期间用户可能已再次切换或关闭弹窗；重新取一次容器与当前选项，只在仍处于本次目标路径时落地。
    var sectionNow = document.getElementById('ctPathSection');
    var pathSelectNow = document.getElementById('ctCreationPath');
    if (sectionNow && (!pathSelectNow || pathSelectNow.value === path)) {
      sectionNow.innerHTML = html;
    }
  } catch (e) {
    var sectionErr = document.getElementById('ctPathSection');
    if (sectionErr) {
      sectionErr.innerHTML = '<div class="empty-state"><div class="empty-state-desc">' + escapeHtml(t('加载失败：') + (e.message || '')) + '</div></div>';
    }
  }
};

// P0-A3：选择关联周期后自动估算"周期内时长"（按周期 started_at 到当前时刻），用户可编辑覆盖
window.updateCreateTaskCycleHours = function(selectEl) {
  var hoursInput = document.getElementById('ctCyclePhaseHours');
  if (!hoursInput || !selectEl) return;
  var opt = selectEl.options[selectEl.selectedIndex];
  var startedAt = opt ? opt.getAttribute('data-started') : '';
  if (!startedAt) { hoursInput.value = ''; return; }
  var hours = isoHoursDiff(startedAt, null);
  hoursInput.value = (hours != null) ? hours : '';
};

window.createTask = async function() {
  var nameEl = document.getElementById('ctName');
  var name = nameEl ? nameEl.value.trim() : '';
  var creationPathEl = document.getElementById('ctCreationPath');
  var creationPath = creationPathEl ? creationPathEl.value : (_ctRuntimeMode === 'PRODUCTION' ? 'file_source' : 'research');
  var productionBatchEl = document.getElementById('ctProductionBatch');
  var isProductionBatchTask = !!productionBatchEl || creationPath === 'production_batch';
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
  if (isProductionBatchTask) {
    var productionBatchId = productionBatchEl ? productionBatchEl.value : '';
    if (!productionBatchId) { showToast(t('请选择已确认生产批次'), 'error'); return; }
    if (!name || name.length > 200 || target.length > 4000) {
      showToast(t('任务名称或目标摘要不符合长度要求'), 'error'); return;
    }
    var responsibleUserId = parseInt(String((document.getElementById('ctResponsibleUser') || {}).value || ''), 10);
    var executorUserId = parseInt(String((document.getElementById('ctExecutorUser') || {}).value || ''), 10);
    if (!Number.isInteger(responsibleUserId) || responsibleUserId <= 0 ||
        !Number.isInteger(executorUserId) || executorUserId <= 0) {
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
      if (!batchCreated || !batchCreated.ok || !batchCreated.data) {
        throw new Error((batchCreated && batchCreated.error && batchCreated.error.message) || t('从生产批次创建任务失败'));
      }
      closeModal();
      showToast(batchCreated.data.reused ? t('已打开同批次此前创建的任务') : t('任务创建成功，请录入数据'), 'success');
      currentEditTaskId = batchCreated.data.task_id;
      switchPage('page-task-data-editor');
    } catch (e) {
      showToast(t('从生产批次创建任务失败') + ': ' + gwApiErr(e, t('未知错误')), 'error');
    }
    return;
  }
  // U4：任务类型/保密级别/运行模式已在上方统一读取（两路径共用同一组字段）。
  var type = commonType;
  var conf = commonConf;
  var forcedRoutingPolicy = commonForcedRoutingPolicy;
  var constraint = document.getElementById('ctConstraint') ? document.getElementById('ctConstraint').value.trim() : '';
  // P0-A3：关联周期（可选区块不存在时两元素均为 null，cycle_id/cycle_phase_hours 落 NULL）
  var cycleEl = document.getElementById('ctCycle');
  var cycleId = (cycleEl && cycleEl.value) ? parseInt(cycleEl.value, 10) : null;
  var cycleHoursEl = document.getElementById('ctCyclePhaseHours');
  var cyclePhaseHours = (cycleId != null && cycleHoursEl && cycleHoursEl.value !== '') ? parseFloat(cycleHoursEl.value) : null;
  if (!name) {
    showToast(t('请填写任务名称'), 'error');
    return;
  }
  // 输入长度校验：防止超长文本冲击数据层和渲染链
  if (name.length > 100) {
    showToast(t('任务名称不超过 100 个字符（当前 {n}）', { n: name.length }), 'error');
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
    closeModal();
    showToast(t('任务创建成功，请录入数据'), 'success');
    // 创建后自动跳转到数据编辑器
    if (created && created.id) {
      currentEditTaskId = created.id;
      switchPage('page-task-data-editor');
    } else {
      // 若返回值无id，刷新任务列表
      renderTaskCenter();
    }
  } catch (e) {
    showToast(t('创建失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

window.viewTaskDetail = async function(taskId) {
  // #12：点开任务详情即清未读（每次流转到新中心会重新置位，故任意点开清零是安全的）
  try { if (window.api.task.setUnread) window.api.task.setUnread(taskId, false); } catch (e) { /* 忽略 */ }
  try {
    await ensureFieldMeta();
    // B-Perf：并行发起任务详情 / ML 结果 / k-匿名性 / 决策审计四个独立请求，消除串行等待
    var _parallel = await Promise.all([
      window.api.task.getDetail(taskId),
      (window.api.ml && window.api.ml.getPrediction ? window.api.ml.getPrediction(taskId).catch(function(){return null;}) : Promise.resolve(null)),
      (window.api.audit && window.api.audit.computeKAnonymity ? window.api.audit.computeKAnonymity(taskId).catch(function(){return null;}) : Promise.resolve(null)),
      (window.api.audit && window.api.audit.listAuditLogsByTask ? window.api.audit.listAuditLogsByTask(taskId).catch(function(){return [];}) : Promise.resolve([])),
    ]);
    var detail = _parallel[0];
    var _prefetchedMl = _parallel[1];
    var _prefetchedKa = _parallel[2];
    var _decisionAuditLogs = Array.isArray(_parallel[3]) ? _parallel[3] : [];
    var t = detail.task;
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
    body = renderTaskFileConflicts(detail.file_conflicts) + body;
    if (window.GwBindingCorrection) body = window.GwBindingCorrection.taskBanner(detail.binding_corrections || []) + body;
    if (window.ThreeTierDisclosure && typeof window.ThreeTierDisclosure.renderMlNotUsedDisclosure === 'function') {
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
    // ── ML 预测结果展示（使用并行预取结果）──
    try {
      var mlResult = _prefetchedMl;
      if (mlResult) {
        var mlHtml = '<div class="five-part-section" style="margin-top:16px">' +
          '<h4 style="display:flex;align-items:center;gap:8px">' + icon('activity') + ' ' + window.t('ML 预测结果') +
          (mlResult.model_version ? '<span style="font-size:calc(11px * var(--font-scale));font-weight:400;color:var(--text-secondary)">' + window.t('模型版本: ') + escapeHtml(mlResult.model_version) + '</span>' : '') +
          '<span style="font-size:calc(11px * var(--font-scale));font-weight:400;color:var(--text-secondary)">' + formatDate(mlResult.computed_at) + '</span>' +
          '</h4>';

        // 预测值表格
        var predictions = [];
        try { predictions = (JSON.parse(mlResult.prediction_json || '{}').predictions) || []; } catch(e2) {}
        if (predictions.length > 0) {
          mlHtml += '<div style="margin-bottom:12px"><div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary);margin-bottom:4px">' + window.t('预测值') + '</div>' +
            '<table class="data-table metric-table"><thead><tr>' +
            '<th>' + window.t('字段编码') + '</th><th class="col-num">' + window.t('预测值') + '</th><th class="col-num">' + window.t('当前值') + '</th><th>' + window.t('置信区间') + '</th>' +
            '</tr></thead><tbody>';
          predictions.forEach(function(p) {
            var confLow = p.confidence_interval_low != null ? p.confidence_interval_low.toFixed(3) : '-';
            var confHigh = p.confidence_interval_high != null ? p.confidence_interval_high.toFixed(3) : '-';
            mlHtml += '<tr>' +
              '<td style="text-align:left">' + (p.field_code ? fieldLabel(p.field_code) : '-') + '</td>' +
              '<td class="mono-num" style="font-weight:600">' + (p.predicted_value != null ? Number(p.predicted_value).toFixed(4) : '-') + '</td>' +
              '<td class="mono-num">' + (p.current_value != null ? Number(p.current_value).toFixed(4) : '-') + '</td>' +
              '<td class="mono" style="color:var(--text-secondary)">[' + confLow + ', ' + confHigh + ']</td>' +
            '</tr>';
          });
          mlHtml += '</tbody></table></div>';
        }

        // SHAP 贡献度表格
        var shapData = null;
        try { shapData = mlResult.shap_json ? JSON.parse(mlResult.shap_json) : null; } catch(e3) {}
        var shapRows = shapData && shapData.shap_values ? shapData.shap_values : (Array.isArray(shapData) ? shapData : []);
        if (shapRows.length > 0) {
          // 按 |shap_value| 降序排序，只展示前 10 个
          shapRows = shapRows.slice().sort(function(a, b) { return Math.abs(b.shap_value || 0) - Math.abs(a.shap_value || 0); }).slice(0, 10);
          mlHtml += '<div><div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary);margin-bottom:4px">' + window.t('SHAP 特征贡献度（Top 10）') + '</div>' +
            '<table class="data-table metric-table"><thead><tr>' +
            '<th>' + window.t('特征字段') + '</th><th>' + window.t('贡献值') + '</th><th>' + window.t('特征值') + '</th><th>' + window.t('影响方向') + '</th>' +
            '</tr></thead><tbody>';
          shapRows.forEach(function(s) {
            var sv = s.shap_value != null ? Number(s.shap_value) : 0;
            var direction = sv > 0 ? '<span style="color:var(--success,#4CAF50)">↑ ' + window.t('正向') + '</span>' : '<span style="color:var(--danger,#E24B4A)">↓ ' + window.t('负向') + '</span>';
            mlHtml += '<tr>' +
              '<td style="font-size:calc(11px * var(--font-scale))">' + ((s.feature || s.field_code) ? fieldLabel(s.feature || s.field_code) : '-') + '</td>' +
              '<td style="font-weight:600;font-family:var(--font-mono)">' + sv.toFixed(4) + '</td>' +
              '<td style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale))">' + (s.feature_value != null ? Number(s.feature_value).toFixed(3) : '-') + '</td>' +
              '<td>' + direction + '</td>' +
            '</tr>';
          });
          mlHtml += '</tbody></table></div>';
        }

        // 异常标记
        var anomalies = [];
        try { anomalies = mlResult.anomaly_flags_json ? JSON.parse(mlResult.anomaly_flags_json) : []; } catch(e4) {}
        if (anomalies.length > 0) {
          mlHtml += '<div style="margin-top:8px;padding:8px;background:rgba(239,159,39,0.1);border-left:3px solid var(--warning);border-radius:4px">' +
            '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--warning);display:inline-flex;align-items:center;gap:4px">' + icon('alert',{color:'var(--warning)'}) + window.t('异常标记：') + '</span>' +
            anomalies.map(function(a) { return '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-left:8px">' + escapeHtml(typeof a === 'string' ? a : JSON.stringify(a)) + '</span>'; }).join('') +
          '</div>';
        }

        mlHtml += '</div>';
        body += mlHtml;
      }
    } catch(mlErr) { /* ML 数据加载失败不影响整体详情展示 */ }

    // ── k-匿名性隐私度量（自动计算，无需手动输入 ID）──
    try {
      var kaRes = _prefetchedKa;
      if (kaRes && kaRes.available !== false && kaRes.total_fields > 0) {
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
    } catch (kaErr) { /* k-匿名性计算失败不影响整体详情展示 */ }

    // ── 分析快照版本（决策可追溯）──
    try {
      var snaps = await window.api.audit.listDecisionSnapshots(taskId);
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
            (snap.ood_status ? '<div class="detail-item"><div class="label">' + window.t('OOD 工况') + '</div><div class="value">' + escapeHtml(snap.ood_status) + '</div></div>' : '') +
            (snap.confidence_score != null ? '<div class="detail-item"><div class="label">' + window.t('综合可信度') + '</div><div class="value" style="font-weight:600">' + Number(snap.confidence_score).toFixed(3) + '</div></div>' : '') +
          '</div>' +
          '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:6px">' + window.t('快照锁定本次分析所用的脱敏/提示词/规则/模型版本，确保结论可复现、可追溯。') + '</div>' +
        '</div>';
      }
    } catch (snapErr) { /* 快照加载失败不影响整体详情展示 */ }

    // ── 审计报告导出按钮 ──
    var footerBtns = '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + window.t('关闭') + '</button>' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('task.exportAuditPdf', taskId) + ' style="margin-left:8px;display:inline-flex;align-items:center;gap:6px">' + icon('list',{size:12}) + window.t('导出审计PDF') + '</button>' +
      // Z1 ㊽：某次任务的数据改为从任务进入流程图查看（工艺组态工具栏不再放证据快照下拉）
      // 操作员没有工艺组态页权限（OPERATOR_VISIBLE_PAGES），不给一个点了只会弹「需要管理员权限」的按钮
      ((typeof isPageAllowedForCurrentRole !== 'function' || isPageAllowedForCurrentRole('page-process-graph'))
        ? '<button class="btn btn-outline btn-sm" ' + gwAction('task.openOnGraph', taskId) + ' style="margin-left:8px">' + window.t('在流程图上查看本任务数据') + '</button>'
        : '');

    showModal(window.t('任务详情 - ') + escapeHtml(t.task_name), body, footerBtns);
  } catch (e) {
    showToast(window.t('获取任务详情失败: ') + gwApiErr(e, t('未知错误')), 'error');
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
window.cloneTask = async function(taskId, opts) {
  try {
    await window.api.task.clone(taskId, currentOperatorName);
    showToast(t('任务克隆成功'), 'success');
    if (opts && opts.goToTaskCenter) switchPage('page-task-center');
    else renderTaskCenter();
  } catch (e) {
    showToast(t('克隆失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

window.transitionTask = async function(taskId, toStatus, expectedStatus) {
  try {
    // D1：task:transition 返回裸布尔（false=状态机拒绝该流转）。必须校验——
    // 否则非法流转返回 false 时旧代码照样 toast「成功」并跳页，库里状态没变（#4 死局）。
    var taskBefore = expectedStatus ? null : await window.api.task.getById(taskId);
    var expected = expectedStatus || (taskBefore && taskBefore.task_status);
    var ok = await window.api.task.transition(taskId, toStatus, currentOperatorName, {
      expected_status: expected,
      idempotency_key: 'task-transition:' + taskId + ':' + expected + ':' + toStatus
    });
    if (!ok) {
      showToast(t('状态变更失败：当前任务状态不允许此操作（可能已被他处改动），请刷新后重试'), 'error');
      return false;
    }
    showToast(t('状态变更成功'), 'success');
    if (toStatus === 'decision_finalized') {
      closeModal(); // 先关闭决策弹窗，再跳转
      switchPage('page-feedback-center');
    } else {
      renderTaskCenter();
    }
    return true;
  } catch (e) {
    showToast(t('状态变更失败: ') + gwApiErr(e, t('未知错误')), 'error');
    return false;
  }
};

// ── 一键存档（软归档）——从活跃列表隐藏，数据完整保留可随时恢复 ──
window.softArchiveTask = async function(taskId, taskCode) {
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
};

window._doSoftArchive = async function(taskId) {
  try {
    var r = await window.api.task.softArchive(taskId);
    if (r && r.success) {
      showToast(t('任务已移入回收站，可在左侧「任务回收站」查看和恢复'), 'success');
      // 按当前所在页面刷新对应列表，停留在原页（不跳转回分析任务中心）：
      //   - 任务回收站：刷新回收站列表（被移入的任务会出现在这里）
      //   - 反馈结果中心：刷新反馈列表
      //   - 分析任务中心（及其他）：刷新任务中心列表
      if (typeof currentPage !== 'undefined' && currentPage === 'page-recycle-bin' && typeof _renderRecycleBinList === 'function') {
        _renderRecycleBinList();
      } else if (typeof currentPage !== 'undefined' && currentPage === 'page-feedback-center' && typeof renderFeedbackCenter === 'function') {
        renderFeedbackCenter();
      } else {
        renderTaskCenter();
      }
    } else {
      showToast(t('移入回收站失败：') + gwApiErr(r, t('未知错误')), 'error');
    }
  } catch (e) {
    showToast(t('移入回收站失败：') + gwApiErr(e, t('未知错误')), 'error');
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
  try {
    var r = await window.api.task.restoreArchived(taskId);
    if (r && r.success) {
      showToast(t('任务「{code}」已恢复到活跃列表', { code: escapeHtml(taskCode) }), 'success');
      // 若当前在「任务回收站」页（_renderRecycleBinList 存在且容器可见），则刷新回收站列表；
      // 否则刷新任务中心主列表（从任务中心调用的场景）。
      if (document.getElementById('recycleBinContent') && typeof _renderRecycleBinList === 'function') {
        _renderRecycleBinList();
      } else {
        renderTaskCenter();
      }
    } else {
      showToast(t('恢复失败：') + gwApiErr(r, t('未知错误')), 'error');
    }
  } catch (e) {
    showToast(t('恢复失败：') + gwApiErr(e, t('未知错误')), 'error');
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
window.callModel = async function(taskId, providerIds) {
  // 保留每个显式选择；单个走单发链路，多个走并行分发。
  var isMulti = Array.isArray(providerIds) && providerIds.length >= 2;
  // B5 路由预告：向用户展示本次分析将走哪条路径
  var routeHint = await _showRoutePreview(taskId);
  var hint = isMulti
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
window.startLocalAnalysis = function(taskId) {
  var body = '<div style="font-size:calc(13px * var(--font-scale));line-height:1.8;color:var(--text-secondary)">' +
    '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">' +
      icon('settings',{size:22}) +
      '<b style="color:var(--text-primary);font-size:calc(14px * var(--font-scale))">' + t('本地模型分析（纯本地模式）') + '</b>' +
    '</div>' +
    '<div style="background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);border-radius:8px;padding:12px;margin-bottom:8px">' +
      icon('lock',{size:13}) + ' ' + t('原始工艺数据<strong>直接送入本地大模型</strong>，全程<strong>不脱敏、不出本机</strong>，无需外发确认。') +
    '</div>' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('分析将加入后台队列，完成后自动通知。如需改用云端或混合模式，请点击顶栏路由切换。') + '</div>' +
  '</div>';
  showModal(icon('settings',{size:16}) + ' ' + t('本地分析确认'), body,
    '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('task.startLocalAnalysisConfirm', taskId) + '>' + t('开始本地分析') + '</button>');
};

// ── 脱敏预览确认弹窗（大窗口，双Tab） ──
window.openDesensPreview = async function(taskId) {
  // 把所有"脱敏预览"按钮改成加载态，防止重复点击
  // #B3-5b：spinner 内容会让按钮略微变高、行高随之增大，致 .table-wrapper 纵向滚动条出现/消失，
  // 表现为任务列表「往左收缩晃一下」。根治在 CSS（.table-wrapper { scrollbar-gutter: stable }，
  // 预留滚动槽使内容宽度恒定）。此处仅锁按钮尺寸，进一步避免行高跳动。
  // 迁移纪律：迁移前用 onclick 前缀匹配所有"脱敏预览/分析预览"按钮；委托化后按 data-action 匹配，
  // 覆盖面同原逻辑（cloud_only/hybrid 分支均落到同一 action 名）。
  var previewBtns = document.querySelectorAll('[data-action="task.openDesensPreview"]');
  previewBtns.forEach(function(btn) {
    btn.style.minWidth = btn.offsetWidth + 'px';
    btn.style.height = btn.offsetHeight + 'px';
    btn.style.boxSizing = 'border-box';
    btn.disabled = true;
    btn.dataset.origText = btn.textContent;
    btn.innerHTML = '<span style="display:inline-block;width:12px;height:12px;border:2px solid rgba(255,255,255,0.4);border-top-color:var(--color-legacy-fff);border-radius:50%;animation:mcSpin 0.8s linear infinite;vertical-align:middle;margin-right:4px"></span>' + t('加载中…');
  });
  var restoreBtns = function() {
    previewBtns.forEach(function(btn) {
      btn.disabled = false;
      btn.textContent = btn.dataset.origText || t('脱敏预览');
      btn.style.minWidth = '';
      btn.style.height = '';
      btn.style.boxSizing = '';
    });
  };
  var preview;
  try {
    preview = await window.api.desensitization.previewFull(taskId);
  } catch (e) {
    restoreBtns();
    showToast(t('脱敏预览失败: ') + gwApiErr(e, t('未知错误')), 'error');
    return;
  }
  // 恢复按钮（弹窗打开后自然不需要再点了，但还是恢复以防弹窗关闭后继续使用）
  restoreBtns();
  if (!preview || !preview.fields || preview.fields.length === 0) {
    showToast(t('暂无可外发字段，请先录入工艺数据并勾选允许外发'), 'warning');
    return;
  }

  // P3-1：读取调用模式，两段式时在预览窗顶部注明（共 2 次外发，内容相同脱敏口径）
  var _twoStageNote = '';
  try {
    var _rc = await window.api.routing.getConfig();
    var _rcData = gwUnwrap(_rc, null);
    if (_rcData && _rcData.call_mode === 'two_stage') {
      _twoStageNote = '<div style="margin-bottom:10px;padding:8px 12px;background:rgba(46,117,182,0.10);border-left:3px solid var(--color-status-info,#2E75B6);border-radius:4px;font-size:calc(12px * var(--font-scale));color:var(--text-primary)">' +
        icon('refresh', { size: 13 }) + ' ' + t('两段式调用：将分两次外发（① 工况诊断 ② 据诊断开方），两次内容相同脱敏口径，差分隐私预算计 2 次。') +
      '</div>';
    }
  } catch (_rcErr) { /* 读取失败按单段展示 */ }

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
    var lv = f.level || 'P3';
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
          ? '<option value="P1" disabled>' + t('统计扰动 (P1)：工艺参数不可用') + '</option>'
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
  if (preview.fidelity && preview.fidelity.n_fields > 0) {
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
        (preview.source === 'pipeline' ? '<br>' + t('「发送给AI的值」取自本次真实脱敏运行；含随机噪声的策略每次重算数值会变，发送前还会逐请求展示最终正文供确认。') : '') +
      '</div>' +
      '<table class="data-table" style="font-size:calc(12px * var(--font-scale))">' +
        '<thead><tr><th>' + t('字段名称') + '</th><th>' + t('类别') + '</th><th>' + t('原始值') + '</th><th>' + t('发送给AI的值') + '</th><th>' + t('处理策略（可调整）') + '</th></tr></thead>' +
        '<tbody>' + fieldRows + '</tbody>' +
      '</table>' +
    '</div>';

  // ── Tab 2：完整发送文本 ──
  var tab2Html;
  if (preview.prompt_text) {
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
      var lv = f.level || 'P3';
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
      '<div style="font-weight:600;color:var(--danger,#E24B4A);margin-bottom:4px;display:flex;align-items:center;gap:4px"><span class="status-light is-off"></span>' + t('以下 {n} 个字段已屏蔽，AI 看不到：', { n: p0Fields.length }) + '</div>' +
      '<div style="color:var(--text-secondary)">' + p0Fields.map(function(f) { return escapeHtml(f.field_name || f.field_code); }).join('　|　') + '</div>' +
    '</div>';
  }
  var tab3Html = '<div style="' + _desensTabBodyOpen + ';padding:4px 2px">' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin-bottom:12px;line-height:1.6">' +
      t('以下是 AI 实际将收到的字段数据（P1扰动值为示例，P0字段不在此列）：') +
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
    _twoStageNote +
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
window.desensGoBackToEdit = async function(taskId) {
  closeModal();
  try {
    await window.api.task.transition(taskId, 'draft', currentOperatorName);
  } catch (e) { /* ignore, 尝试继续打开编辑器 */ }
  openTaskDataEditor(taskId);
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
  try { providers = await window.api.model.listProviders(); } catch(e) {}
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
window.resetTaskToReview = async function(taskId) {
  try {
    var ok = await window.api.task.transition(taskId, 'ready_for_review', currentOperatorName);
    if (ok) {
      showToast(t('已重置为待审核，请重新走脱敏预览流程'), 'info');
    } else {
      showToast(t('重置失败，请刷新页面后重试'), 'error');
    }
    renderTaskCenter();
  } catch (e) {
    showToast(t('重置失败: ') + gwApiErr(e, t('未知错误')), 'error');
    renderTaskCenter();
  }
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
// （generateDeviationSummary/generateExperienceDrafts 不依赖 task_status，合并安全）。
// 仍保留 reviewing 中间态本身（审计日志 REVIEW_STARTED 照常写入），只是不再需要用户
// 单独点开它——这样既消除了多余点击，又不破坏状态机/审计链路的完整性。
window.startReview = async function(taskId) {
  // 2026-06-09：触发入口已从主操作按钮移入"…"下拉菜单（task.menuStartReview 委托 action）。
  // 委托化后 onclick 子串匹配已失效（属性变成 data-action + data-action-args），改用渲染时打上的
  // 稳定 id="tsr-<taskId>" 精确定位同一行菜单项——比拼接 data-action-args 的 JSON 串更不脆弱
  // （不依赖 JSON.stringify 的序列化细节，找不到也不影响主流程）。
  var _btn = document.getElementById('tsr-' + taskId);
  var _btnOriginalText = _btn ? _btn.textContent : '';
  if (_btn) { _btn.style.pointerEvents = 'none'; _btn.style.opacity = '0.6'; _btn.textContent = t('处理中…'); }
  try {
    // D4：校验返回值，非法流转（false）不再静默开复盘弹窗
    var ok = await window.api.task.transition(taskId, 'reviewing', currentOperatorName);
    if (!ok) {
      if (_btn) { _btn.style.pointerEvents = ''; _btn.style.opacity = ''; _btn.textContent = _btnOriginalText; }
      showToast(t('操作失败：当前任务状态不允许开始复盘，请刷新后重试'), 'error');
      return;
    }
    openReviewModal(taskId);
  } catch (e) {
    if (_btn) { _btn.style.pointerEvents = ''; _btn.style.opacity = ''; _btn.textContent = _btnOriginalText; }
    showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// ── 复盘报告 Modal ──
window.openReviewModal = async function(taskId) {
  var body = '<div class="loading" style="padding:24px"><div class="spinner"></div></div>';
  showModal(t('任务 #{id} — 复盘报告', { id: taskId }), body,
    '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('关闭') + '</button>');
  try {
    var summary = await window.api.loop.generateDeviationSummary(taskId);
    var drafts = await window.api.loop.generateExperienceDrafts(taskId);
    var _reviewAuditLogs = (window.api.audit && window.api.audit.listAuditLogsByTask)
      ? await window.api.audit.listAuditLogsByTask(taskId).catch(function() { return []; })
      : [];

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
        summary.rejected_count > 0 ? 'var(--warning)' : 'var(--success)';
      html += '<div style="padding:12px;background:var(--bg-secondary);border-radius:6px;margin-bottom:16px">' +
        '<div style="font-weight:700;margin-bottom:8px;display:flex;align-items:center;gap:6px">' + icon('chart', { size: 15 }) + t('偏差摘要') + '</div>' +
        '<div style="display:flex;gap:24px;font-size:calc(12px * var(--font-scale));margin-bottom:8px">' +
          '<span>' + t('总建议：') + '<b>' + escapeHtml(summary.total_recommendations) + '</b></span>' +
          '<span style="color:var(--success)">' + t('采纳：') + '<b>' + escapeHtml(summary.accepted_count) + '</b></span>' +
          '<span style="color:var(--warning)">' + t('部分：') + '<b>' + escapeHtml(summary.partially_accepted_count) + '</b></span>' +
          '<span style="color:var(--danger)">' + t('驳回：') + '<b>' + escapeHtml(summary.rejected_count) + '</b></span>' +
        '</div>' +
        '<p style="font-size:calc(12px * var(--font-scale));color:' + resultColor + '">' + escapeHtml(summary.overall_conclusion) + '</p>' +
        (summary.deviations.length > 0 ?
          '<details style="margin-top:8px"><summary style="font-size:calc(11px * var(--font-scale));cursor:pointer;color:var(--text-secondary)">' + t('查看偏差明细（{n}条）', { n: summary.deviations.length }) + '</summary>' +
          '<table class="data-table" style="margin-top:6px;font-size:calc(11px * var(--font-scale))"><thead><tr><th>' + t('推荐编码') + '</th><th>' + t('目标') + '</th><th>' + t('建议范围') + '</th><th>' + t('执行结果') + '</th></tr></thead><tbody>' +
          summary.deviations.map(function(d) {
            return '<tr>' +
              '<td style="font-family:var(--font-mono)">' + escapeHtml(d.recommendation_code) + '</td>' +
              '<td>' + escapeHtml((d.goal_text || '').substring(0, 40)) + '</td>' +
              '<td>' + escapeHtml(d.suggested_range) + '</td>' +
              '<td>' + escapeHtml(d.deviation_description.substring(0, 60)) + '</td>' +
            '</tr>';
          }).join('') +
          '</tbody></table></details>' : '') +
      '</div>';
    } else {
      html += '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale));margin-bottom:12px">' + t('暂无偏差摘要数据（可能没有已决策的建议）') + '</div>';
    }

    // 经验草稿
    if (drafts && drafts.length > 0) {
      html += '<div style="font-weight:700;margin-bottom:8px;display:flex;align-items:center;gap:6px">' + icon('bulb', { size: 15 }) + t('经验草稿（{n}条，可一键转为专家经验）', { n: drafts.length }) + '</div>';
      drafts.forEach(function(d, idx) {
        html += '<div style="border:1px solid var(--border);border-radius:6px;padding:10px;margin-bottom:8px">' +
          '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">' +
            '<span style="font-weight:600;font-size:calc(12px * var(--font-scale))">' + escapeHtml(d.experience_title) + '</span>' +
            '<button class="btn btn-primary btn-xs" ' + gwAction('task.convertDraftToExp', idx, taskId) + '>' + t('转为专家经验') + '</button>' +
          '</div>' +
          '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' +
            '<b>' + t('推荐动作：') + '</b>' + escapeHtml(d.recommended_action || '-') + '<br>' +
            (d.risk_signal ? '<b>' + t('风险信号：') + '</b><span style="color:var(--danger)">' + escapeHtml(d.risk_signal) + '</span><br>' : '') +
            '<b>' + t('来源：') + '</b>' + escapeHtml(d.experience_code) +
          '</div>' +
        '</div>';
      });
    } else {
      html += '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + t('暂无可转化的经验草稿（需有已采纳建议）') + '</div>';
    }

    // 保存草稿到全局以供 convertDraftToExp 使用
    window._reviewDrafts = drafts || [];
    window._reviewTaskId = taskId;

    // 更新 modal body
    var modalBody = document.querySelector('.modal-body');
    if (modalBody) modalBody.innerHTML = html;
    // 更新 footer
    var modalFooter = document.querySelector('.modal-footer');
    if (modalFooter) {
      modalFooter.innerHTML = '<button class="btn btn-outline" ' + gwAction('task.closeModal') + '>' + t('关闭') + '</button>' +
        '<button class="btn btn-primary" ' + gwAction('task.doCompleteReview', taskId) + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('check', { size: 14 }) + t('完成复盘（进入review_completed）') + '</button>';
    }
  } catch (e) {
    var modalBody2 = document.querySelector('.modal-body');
    if (modalBody2) modalBody2.innerHTML = '<div style="color:var(--danger)">' + t('生成报告失败: ') + escapeHtml(e.message || '') + '</div>';
  }
};

window.doCompleteReview = async function(taskId) {
  showConfirmModal(t('确认完成复盘？此操作将把任务状态变更为「复盘完成」，并自动创建案例复盘记录。'), async function() {
    try {
      var result = await window.api.loop.completeReview(taskId, currentOperatorName);
      closeModal();
      showToast(t('复盘完成！') + (result && result.case_review_id ? t('案例复盘 #{id} 已创建。', { id: result.case_review_id }) : ''), 'success');
      // W-?修复：closeModal() 播放 0.18s 关闭动画后才会把 #globalModal 从 DOM 移除，
      // renderFeedbackCenter() 顶部有「全局模态框显示中则跳过渲染」的防抖保护（B6），
      // 若在动画结束前同步调用会被该保护拦截 → 页面停留在旧状态，造成"复盘完成后状态不更新/晚更新"的错觉。
      // 延迟 220ms（> 0.18s 动画时长）再渲染，确保 dialog 已从 DOM 移除。
      setTimeout(function() {
        if (typeof renderFeedbackCenter === 'function') renderFeedbackCenter();
        else switchPage('page-feedback-center');
      }, 220);
    } catch (e) { showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

// ── 归档（feedback_completed/review_completed → archived，状态机终态）──────────
// 架构说明（2026-06-22 拆分后）：
//   「归档」= task_status → 'archived'（状态机终态/结案，不可逆，作为 ML 训练数据源①）
//   「移入回收站」= is_archived=1（软隐藏标记，可恢复）——与结案彻底解耦，互不写入。
// 结案任务【不再】软归档：留在反馈结果中心，默认活跃列表剔除 archived（不混在待反馈里），
// 选「已归档」筛选项即可查看，报告/ML 记录照常从行菜单看。回收站只装手动「移入回收站」的任务。
window.archiveTask = function(taskId) {
  showConfirmModal(
    t('确认将此任务归档（结案）？归档后任务进入终态（不可逆）。之后可在「反馈结果中心 → 已归档」页签查看，并从行菜单查看报告/ML 归档记录。'),
    async function() {
      try {
        // D1/D4 同口径：校验流转返回值，非法流转（false）不再静默当成功
        var current = await window.api.task.getById(taskId);
        var expected = current && current.task_status;
        var ok = await window.api.task.transition(taskId, 'archived', currentOperatorName, {
          expected_status: expected,
          idempotency_key: 'task-archive:' + taskId + ':' + expected
        });
        if (!ok) {
          showToast(t('归档失败：当前任务状态不允许归档，请刷新后重试'), 'error');
          return;
        }
        showToast(t('任务已归档（结案），可在「反馈结果中心 → 已归档」查看'), 'success');
        // 延迟渲染以避开 closeModal() 0.18s 关闭动画期间 #globalModal 仍在 DOM 中
        // 导致 renderFeedbackCenter() 的 B6 防抖保护误判为"模态框显示中"而跳过渲染的竞态。
        // 归档从分析任务中心 / 反馈结果中心均可发起，按当前页刷新对应列表（任务已从活跃列表隐藏）。
        setTimeout(function() {
          if (typeof currentPage !== 'undefined' && currentPage === 'page-task-center') {
            renderTaskCenter();
          } else if (typeof renderFeedbackCenter === 'function') {
            renderFeedbackCenter();
          } else {
            renderTaskCenter();
          }
        }, 220);
      } catch (e) { showToast(t('归档失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
    }
  );
};

window.convertDraftToExp = async function(draftIdx, taskId) {
  var draft = (window._reviewDrafts || [])[draftIdx];
  if (!draft) { showToast(t('找不到草稿数据'), 'error'); return; }
  try {
    var ok = await window.api.loop.convertDraftToExperience(draft, currentOperatorName);
    if (ok) {
      showToast(t('已转为专家经验：') + escapeHtml(draft.experience_title), 'success');
    } else {
      showToast(t('转化失败（可能编码重复）'), 'error');
    }
  } catch (e) { showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// ── 专家决策入口 ──
window.openExpertDecision = function(taskId) {
  currentDecisionTaskId = taskId;
  switchPage('page-decision-center');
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
    '<button class="btn btn-warning" style="margin-left:8px" ' + gwAction('task.cancelOfflineExport', taskId) + '>' + t('撤销导出（退回审核）') + '</button>' +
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

window.cancelOfflineExport = async function(taskId) {
  showConfirmModal(t('确定撤销离线导出，将任务退回至"待审核"状态重新处理？'), async function() {
    try {
      await window.api.task.transition(taskId, 'ready_for_review', currentOperatorName);
      closeModal();
      showToast(t('已退回待审核阶段'), 'info');
      renderTaskCenter();
    } catch (e) { showToast(t('操作失败：') + gwApiErr(e, t('未知错误')), 'error'); }
  }, false);
};

// ── 分析报告 ────────────────────────────────────────────────────────────────
var _taskReportExportBusy = false;
var _taskReportTaskId = null;

window.openTaskReport = async function(taskId) {
  // #12：查看报告即清未读
  try { if (window.api.task.setUnread) window.api.task.setUnread(taskId, false); } catch (e) { /* 忽略 */ }
  // 显示加载提示
  showToast(t('正在生成报告…'), 'info');
  try {
    _taskReportTaskId = parseInt(String(taskId), 10);
    await ensureFieldMeta();
    var _reportData = await Promise.all([
      window.api.task.getById(taskId),
      window.api.task.getDetail(taskId),
      window.api.recommendation.listByTask(taskId),
      window.api.recommendation.getFeedbacks(taskId),
      (window.api.ml && window.api.ml.getPrediction ? window.api.ml.getPrediction(taskId).catch(function(){ return null; }) : Promise.resolve(null)),
      (window.api.audit && window.api.audit.computeKAnonymity ? window.api.audit.computeKAnonymity(taskId).catch(function(){ return null; }) : Promise.resolve(null)),
      (window.api.audit && window.api.audit.listDecisionSnapshots ? window.api.audit.listDecisionSnapshots(taskId).catch(function(){ return []; }) : Promise.resolve([])),
      (window.api.audit && window.api.audit.listAuditLogsByTask ? window.api.audit.listAuditLogsByTask(taskId).catch(function(){ return []; }) : Promise.resolve([]))
    ]);
    var task = _reportData[0];
    if (!task) { showToast(t('任务不存在'), 'error'); return; }
    var detail = _reportData[1] || {};
    var recs = _reportData[2] || [];
    var feedbacks = _reportData[3] || [];
    var reportEvidence = {
      ml: _reportData[4],
      kAnonymity: _reportData[5],
      snapshots: Array.isArray(_reportData[6]) ? _reportData[6] : [],
      auditLogs: Array.isArray(_reportData[7]) ? _reportData[7] : []
    };
    var wmSettingResult = await window.api.settingsControl.getPreference('watermark_text');
    var wmDateFmtResult  = await window.api.settingsControl.getPreference('watermark_date_format');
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
    document.body.appendChild(overlay);
  } catch (e) {
    showToast(t('报告生成失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
};

window.closeTaskReport = function() {
  var overlay = document.getElementById('taskReportOverlay');
  if (overlay) overlay.remove();
  _taskReportTaskId = null;
};

window.verifyExportedReport = async function() {
  try {
    var result = await window.api.report.pickAndVerify(typeof currentLang !== 'undefined' ? currentLang : 'zh');
    if (!result || !result.ok) throw new Error((result && result.errorMsg) || t('报告验证失败：'));
    var verification = result.data || {};
    if (verification.canceled) return;
    // U5：只回一句"通过/不通过"，用户拿到的信息不足以判断"这份文件是哪一次导出的"。
    // 匹配上时把登记里的导出时间与报告类型回显出来——这正是登记存在的意义。
    if (!verification.registered) {
      showToast(t('报告文件未匹配本机登记的文件 SHA-256；不能据此确认其为系统导出件。'), 'warning');
      return;
    }
    var reg = verification.report || {};
    var exportedAt = reg.generated_at ? _ctReportFmtTime(reg.generated_at) : '—';
    showToast(t('报告文件校验通过：已匹配本机登记（导出时间 {at}）。', { at: exportedAt }), 'success');
  } catch (e) { showToast(t('报告验证失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.printTaskReport = function() {
  window.print();
};

window.exportReportPdf = async function(taskCode) {
  if (_taskReportExportBusy) return;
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
    var res = await window.api.report.exportPdfRegistered(html, taskCode, { entity_type: 'task', entity_id: _taskReportTaskId, report_type: 'formal_task_analysis' });
    if (res && res.ok) {
      showToast(t('PDF 已保存至：') + res.filePath, 'success');
    } else if (res && res.canceled) {
      showToast(t('已取消导出'), 'info');
    } else if (res && !res.canceled) {
      showToast(t('PDF 导出失败：') + gwApiErr(res, t('未知错误')), 'error');
    }
  } catch (e) { showToast(t('PDF 导出失败：') + gwApiErr(e, t('未知错误')), 'error'); }
  finally {
    _taskReportExportBusy = false;
    if (btn) { btn.disabled = false; btn.innerHTML = icon('file',{size:13}) + ' ' + t('导出 PDF'); }
    if (otherBtn) otherBtn.disabled = false;
  }
};

window.exportReportDoc = async function(taskCode) {
  if (_taskReportExportBusy) return;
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
    var res = await window.api.report.exportDocRegistered(html, taskCode, { entity_type: 'task', entity_id: _taskReportTaskId, report_type: 'formal_task_analysis' });
    if (res && res.ok) {
      showToast(t('Word 文档已保存至：') + res.filePath, 'success');
    } else if (res && res.canceled) {
      showToast(t('已取消导出'), 'info');
    } else if (res && !res.canceled) {
      showToast(t('Word 导出失败：') + gwApiErr(res, t('未知错误')), 'error');
    }
  } catch (e) { showToast(t('Word 导出失败：') + gwApiErr(e, t('未知错误')), 'error'); }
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

function _buildReportEvidenceHtml(evidence) {
  evidence = evidence || {};
  var html = '';
  var ml = evidence.ml;
  if (ml) {
    var parsed = {};
    try { parsed = JSON.parse(ml.prediction_json || '{}') || {}; } catch (_e) { parsed = {}; }
    var predictions = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.predictions) ? parsed.predictions : Object.keys(parsed.predictions || {}).map(function(code) {
      var item = parsed.predictions[code];
      return typeof item === 'object' ? Object.assign({ field_code: code }, item) : { field_code: code, predicted_value: item };
    }));
    var predictionHtml = _reportTable(t('ML 预测结果'), [
      { label: t('字段名称'), value: function(r) { return _reportFieldText(r.field_code || r.target); } },
      { label: t('预测值'), value: function(r) { return r.predicted_value != null ? r.predicted_value : r.value; } },
      { label: t('当前值'), value: function(r) { return r.current_value; } },
      { label: t('置信区间'), value: function(r) {
        var low = r.confidence_interval_low != null ? r.confidence_interval_low : r.q10;
        var high = r.confidence_interval_high != null ? r.confidence_interval_high : r.q90;
        return low != null || high != null ? '[' + _reportText(low) + ', ' + _reportText(high) + ']' : '—';
      } }
    ], predictions);
    html += predictionHtml || '<div class="meta-row">' + escapeHtml(t('该任务暂无 ML 预测结果')) + '</div>';
  } else {
    html += '<div class="meta-row">' + escapeHtml(t('该任务暂无 ML 预测结果')) + '</div>';
  }

  var ka = evidence.kAnonymity;
  if (ka && ka.available !== false && ka.total_fields > 0) {
    var vulnerable = Array.isArray(ka.vulnerable_fields) ? ka.vulnerable_fields : [];
    html += '<div class="report-block"><h3>' + escapeHtml(t('脱敏隐私度量（k-匿名性）')) + '</h3>' +
      '<table><tbody><tr><th>' + escapeHtml(t('k 值')) + '</th><td>' + escapeHtml(_reportText(ka.k)) + '</td>' +
      '<th>' + escapeHtml(t('脱敏字段总数')) + '</th><td>' + escapeHtml(_reportText(ka.total_fields)) + '</td></tr>' +
      '<tr><th>' + escapeHtml(t('唯一可识别字段')) + '</th><td colspan="3">' + escapeHtml(vulnerable.length ? vulnerable.map(function(code) { return _reportFieldText(code); }).join('、') : t('无')) + '</td></tr></tbody></table></div>';
  }

  var snapshots = evidence.snapshots || [];
  if (snapshots.length) {
    html += _reportTable(t('分析快照版本'), [
      // U5：登记表里的 created_at 是"这份导出件登记的时刻"，即导出时间。
      { label: t('导出时间'), value: function(r) { return r.created_at; } },
      { label: t('脱敏版本'), value: function(r) { return r.desens_version; } },
      { label: t('提示词模板'), value: function(r) { return (r.prompt_template_code || '—') + (r.prompt_version_no != null ? ' v' + r.prompt_version_no : ''); } },
      { label: t('规则版本'), value: function(r) { return r.rule_version; } },
      { label: t('ML 模型版本'), value: function(r) { return r.ml_model_version; } }
    ], snapshots);
  }

  var auditLogs = (evidence.auditLogs || []).slice(0, 20);
  if (auditLogs.length) {
    html += _reportTable(t('关键审计摘要'), [
      { label: t('操作时间'), value: function(r) { return r.created_at; } },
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
  if (!value) return '—';
  try { return new Date(value).toLocaleString('zh-CN'); } catch (e) { return String(value); }
}

function _ctReportBusinessTimesHtml(task, feedbacks) {
  // 反馈确认时间取最新一条已确认反馈的时间；没有反馈就是"—"，不拿建议生成时间冒充。
  var latestFeedback = null;
  (feedbacks || []).forEach(function(f) {
    var at = f && (f.feedback_time || f.created_at);
    if (!at) return;
    if (!latestFeedback || String(at) > String(latestFeedback)) latestFeedback = at;
  });
  return escapeHtml(t('任务创建：')) + escapeHtml(_ctReportFmtTime(task && task.created_at))
    + ' · ' + escapeHtml(t('分析完成：')) + escapeHtml(_ctReportFmtTime(task && task.analysis_completed_at))
    + ' · ' + escapeHtml(t('反馈确认：')) + escapeHtml(_ctReportFmtTime(latestFeedback));
}

function _buildReportHtml(task, detail, recs, feedbacks, wmText, operatorName, today, evidence) {
  var typeLabel = t(taskTypeLabels[task.task_type] || task.task_type);  // 复用权威 taskTypeLabels（单一事实来源）
  var confLabel = t({'core':'核心','sensitive':'敏感','normal':'普通'}[task.task_confidentiality_level || task.confidentiality_level] || t('普通'));
  var statusLabel = t({'archived':'已归档','review_completed':'复盘完成','reviewing':'复盘中','feedback_completed':'反馈完成','awaiting_feedback':'待反馈','decision_finalized':'决策完成'}[task.task_status] || task.task_status);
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
      var confColor = r.confidence_level === 'high' ? 'var(--color-legacy-27ae60)' : (r.confidence_level === 'medium' ? 'var(--color-legacy-f39c12)' : 'var(--color-legacy-e74c3c)');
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
            '<span style="color:' + confColor + ';font-size:calc(11px * var(--font-scale));font-weight:600">' + escapeHtml(decisionLabel) + '</span>' +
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
      var fbTime = fb.feedback_time || fb.created_at;
      fbHtml += '<tr><td>' + (i+1) + '</td>' +
        '<td>' + escapeHtml(fb.actual_execution_note || '—') + '</td>' +
        '<td>' + escapeHtml(fb.actual_result_summary || '—') + '</td>' +
        '<td>' + escapeHtml(fb.deviation_reason || '—') + '</td>' +
        '<td style="font-size:calc(11px * var(--font-scale))">' + (fbTime ? new Date(fbTime).toLocaleDateString('zh-CN') : '—') + '</td></tr>';
    });
    fbHtml += '</tbody></table>';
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
          '<td style="border:1px solid var(--color-legacy-ddd);padding:6px 10px;font-size:calc(11px * var(--font-scale))">' + (task.created_at ? new Date(task.created_at).toLocaleString('zh-CN') : '—') + '</td></tr>' +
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
      '</div>' +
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
// 原 oninput 防抖闭包行为原样保留：300ms 防抖 + 回填 keyword + page 归零 + 重渲染 + 光标复位。
function _taskFilterKeywordInputHandler() {
  clearTimeout(_taskFilterTimer);
  _taskFilterTimer = setTimeout(function () {
    taskListFilter.keyword = document.getElementById('tlKeyword').value;
    taskListFilter.page = 1;
    Promise.resolve(renderTaskCenter()).then(function () {
      var e = document.getElementById('tlKeyword');
      if (e) { e.focus(); e.setSelectionRange(e.value.length, e.value.length); }
    });
  }, 300);
}

// ── P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）───────────────
// 迁移纪律：handler 只转调本文件已有的全局函数/业务逻辑，不重写行为；el === 触发元素。
gwRegisterActions({
  'task.filterKeywordInput': _taskFilterKeywordInputHandler,
  'task.filterTypeChange': function (el) {
    taskListFilter.task_type = el.value; taskListFilter.page = 1; renderTaskCenter();
  },
  // 原多语句内联：切单状态筛选时同时清空「阶段多状态筛选」与其标签
  'task.filterStatusChange': function (el) {
    taskListFilter.task_statuses = null; taskListFilter.stageLabel = '';
    taskListFilter.task_status = el.value; taskListFilter.page = 1; renderTaskCenter();
  },
  // 驾驶舱阶段标签「✕」清除：同上清空阶段筛选，但不改单状态下拉值
  'task.clearStageFilter': function () {
    taskListFilter.task_statuses = null; taskListFilter.stageLabel = ''; taskListFilter.page = 1; renderTaskCenter();
  },
  // 原多语句内联：整个 taskListFilter 对象字面量原样重建（含 currentPageSize||20 兜底）
  'task.resetFilter': function () {
    taskListFilter = { keyword: '', task_type: '', task_status: '', task_statuses: null, stageLabel: '', page: 1, pageSize: currentPageSize || 20, total: 0 };
    renderTaskCenter();
  },
  'task.goRecycleBin': function () { switchPage('page-recycle-bin'); },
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
  'task.typeSelectChange': function (el) { updateCreateTaskTypeFields(el.value); },
  'task.creationPathChange': function (el) { switchCreateTaskPath(el && el.value); },
  'task.productionBatchChange': function (el) { updateProductionBatchAssignees(el); },
  'task.retryCreateModal': function () { showCreateTaskModal(); },
  'task.createFileSourceTask': function () { closeModal(); showCreateTaskModal('file_source'); },
  'task.createTask': function () { createTask(); },
  'task.goToImportPipeline': function () { closeModal(); switchPage('page-data-gateway'); },

  // 任务详情 / 审计导出
  'task.exportAuditPdf': function (taskId) { exportAuditPdf(taskId); },

  // 移入回收站
  'task.doSoftArchive': function (taskId) { _doSoftArchive(taskId); },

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
  'task.startLocalAnalysisConfirm': function (taskId) { closeModal(); callModel(taskId); },

  // 脱敏预览弹窗
  'task.showDesensStrategyExplain': function () { showDesensStrategyExplain(); },
  'task.changeFieldDesensLevel': function (cat, code, taskId, el) { changeFieldDesensLevel(cat, code, el.value, taskId); },
  'task.switchDesensTab': function (n) { switchDesensTab(n); },
  'task.desensGoBackToEdit': function (taskId) { desensGoBackToEdit(taskId); },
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
  'task.resetToReviewConfirm': function (taskId) { closeModal(); resetTaskToReview(taskId); },

  // 复盘报告弹窗
  'task.convertDraftToExp': function (idx, taskId) { convertDraftToExp(idx, taskId); },
  'task.doCompleteReview': function (taskId) { doCompleteReview(taskId); },

  // 离线结果接收弹窗
  'task.pickOfflineResultFile': function (taskId) { pickOfflineResultFile(taskId); },
  'task.cancelOfflineExport': function (taskId) { cancelOfflineExport(taskId); },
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

  function render(request) {
    var requestId = String(request.preview_id || '');
    var taskId = Number(request.task_id);
    if (!requestId || !Number.isInteger(taskId) || typeof request.request_sha256 !== 'string'
      || typeof request.content_sha256 !== 'string' || typeof request.outbound_body !== 'string') {
      active = false;
      if (requestId) window.api.model.resolveOutboundPreview(requestId, null).catch(function() {});
      showToast(t('完整外发预览数据无效，已阻断发送'), 'error');
      setTimeout(next, 0);
      return;
    }

    var identityMappings = Array.isArray(request.identity_mappings) ? request.identity_mappings : [];
    var fieldMappings = Array.isArray(request.field_mappings) ? request.field_mappings : [];
    var newIdentityIndexes = new Set(Array.isArray(request.new_identity_mapping_indexes) ? request.new_identity_mapping_indexes : []);
    var newFieldIndexes = new Set(Array.isArray(request.new_field_mapping_indexes) ? request.new_field_mapping_indexes : []);
    var headerSummary = Array.isArray(request.header_summary) ? request.header_summary : [];
    var coverageIssues = Array.isArray(request.coverage_issues) ? request.coverage_issues : [];
    var coverageHtml = coverageIssues.length
      ? '<div role="alert" style="padding:10px 12px;margin-bottom:10px;border:1px solid var(--danger,#E24B4A);border-radius:8px;background:rgba(226,75,74,.08);color:var(--text-primary)">' +
          '<b>' + t('策略未覆盖，已阻断发送') + '</b><ul style="margin:6px 0 0;padding-left:22px">' +
          coverageIssues.map(function(issue) {
            return '<li>' + escapeHtml((issue.field_name || issue.field_code || '') + ' [' + (issue.field_code || '') + ']：' + (issue.reason || '策略覆盖待补齐')) +
              '<br><b>' + t('处理岗位：{role}', { role: escapeHtml(issue.required_role || t('系统管理员（维护字段分级与脱敏策略）')) }) + '</b></li>';
          }).join('') + '</ul><div style="margin-top:6px">' + t('完成分级和策略配置后，请重新发起分析。') + '</div></div>'
      : '';
    var requiresNewScopeReview = request.binding_reason === 'new_destination' || request.binding_reason === 'new_aliases';
    var previewDetailsOpen = request.previously_confirmed && !requiresNewScopeReview && coverageIssues.length === 0 ? '' : ' open';
    var bindingNotice = request.binding_reason === 'new_destination'
      ? '<div role="status" style="padding:9px 12px;margin-bottom:10px;border:1px solid var(--warning,#EF9F27);border-radius:6px;background:color-mix(in srgb, var(--warning) 8%, transparent)">' + t('目的地址发生变化，本次请求需重新确认；新地址下的标识和字段别名已全部标出。') + '</div>'
      : request.binding_reason === 'new_aliases'
        ? '<div role="status" style="padding:9px 12px;margin-bottom:10px;border:1px solid var(--warning,#EF9F27);border-radius:6px;background:color-mix(in srgb, var(--warning) 8%, transparent)">' + t('本次请求包含尚未批准的标识或字段别名，已在清单中标出；确认后才会发送。') + '</div>'
        : '';
    var body = '<div style="font-size:calc(12px * var(--font-scale));line-height:1.65;color:var(--text-secondary)">' +
      '<div style="padding:10px 12px;margin-bottom:10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-secondary)">' +
        (request.previously_confirmed && !requiresNewScopeReview && coverageIssues.length === 0
          ? '<b style="color:var(--success,#198754)">' + t('与上次确认的预览一致') + '</b>'
          : '<b style="color:var(--warning,#b7791f)">' + t('请核对本次即将发送的完整请求') + '</b>') +
        '<div>' + t('任务 #{id} · {stage}', { id: taskId, stage: stageLabel(request.call_stage) }) + '</div>' +
        '<div data-outbound-preview-countdown style="font-weight:600"></div>' +
        '<div style="overflow-wrap:anywhere">' + t('发送目标：{url}', { url: escapeHtml(String(request.destination_url || '—')) }) + '</div>' +
        '<div>' + t('请求编号：{id}', { id: escapeHtml(String(request.request_id || '—')) }) + '</div>' +
        '<div style="font-family:var(--font-mono);overflow-wrap:anywhere">' + t('正文 SHA-256：{hash}', { hash: escapeHtml(String(request.content_sha256)) }) + '</div>' +
        '<div style="font-family:var(--font-mono);overflow-wrap:anywhere">' + t('请求 SHA-256：{hash}', { hash: escapeHtml(String(request.request_sha256)) }) + '</div>' +
        '<div style="font-family:var(--font-mono);overflow-wrap:anywhere">' + t('策略版本指纹：{hash}', { hash: escapeHtml(String(request.policy_version || '—')) }) + '</div>' +
        '<p style="margin:6px 0 0">' + t('本地原文和映射只在本机窗口展示；确认后，主进程仅发送上述请求并在发送前复核指纹。') + '</p>' +
      '</div>' +
      '<div role="status" data-experience-scope-exclusions style="margin-bottom:10px">' + escapeHtml(t('因未指定适用范围排除了 {n} 条手工经验。', { n: Number.isSafeInteger(request.excluded_unscoped_experience_count) && request.excluded_unscoped_experience_count >= 0 ? request.excluded_unscoped_experience_count : 0 })) + '</div>' +
      bindingNotice + coverageHtml +
      materialBalanceEvidenceHtml(request.material_balance_evidence, request.can_send === true && coverageIssues.length === 0) +
      '<details' + previewDetailsOpen + ' style="margin-bottom:8px"><summary style="cursor:pointer;font-weight:600">' + t('完整出境请求体') + '</summary>' +
        '<pre style="max-height:42vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;background:var(--bg-tertiary);border-radius:6px;color:var(--text-primary)">' + escapeHtml(request.outbound_body) + '</pre></details>' +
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
        '<pre style="max-height:34vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;background:var(--bg-tertiary);border-radius:6px;color:var(--text-primary)">' + escapeHtml(String(request.local_context_json || '')) + '</pre></details>' +
      '</div>';
    var footer = '<button type="button" class="btn btn-outline" data-outbound-preview-extend style="display:none">' + t('延长 10 分钟') + '</button>' +
      '<button type="button" class="btn btn-outline" data-outbound-preview-cancel>' + t('取消并阻断本次发送') + '</button>' +
      '<button type="button" class="btn btn-primary" data-outbound-preview-approve' + (coverageIssues.length ? ' disabled' : '') + '>' +
        (coverageIssues.length ? t('发送已阻断，请先处理未覆盖项') : t('确认并发送此完整请求')) + '</button>';
    // ⑲：只能用底部两个显式按钮结束；点遮罩/按 Esc 不再等于「拒绝并取消整次分析」。
    showModal(icon('shield-check', { size: 16 }) + ' ' + t('完整外发预览'), body, footer, true, { dismissible: false });
    var dialog = document.getElementById('globalModal');
    if (!dialog) {
      active = false;
      window.api.model.resolveOutboundPreview(requestId, null).catch(function() {});
      setTimeout(next, 0);
      return;
    }
    var buttons = dialog.querySelectorAll('[data-outbound-preview-approve], [data-outbound-preview-cancel]');
    var settled = false;
    var countdownTimer = null;
    var expiresAtMs = Date.parse(request.expires_at);
    var maxExpiresAtMs = Date.parse(request.max_expires_at);
    // 主进程没给到期时间（旧版本）时按 10 分钟兜底显示；真正的超时仍由主进程定时器执行
    if (!isFinite(expiresAtMs)) expiresAtMs = Date.now() + 10 * 60 * 1000;
    if (!isFinite(maxExpiresAtMs)) maxExpiresAtMs = expiresAtMs;
    var countdownEl = dialog.querySelector('[data-outbound-preview-countdown]');
    var extendBtn = dialog.querySelector('[data-outbound-preview-extend]');
    var extendNote = '';
    function stopCountdown() { if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; } }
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
      var state = window.outboundPreviewCountdown(expiresAtMs, Date.now(), maxExpiresAtMs);
      if (state.expired) { expirePreview(); return; }
      if (countdownEl) {
        countdownEl.textContent = t('剩余 {time}', { time: state.text }) + (extendNote ? ' · ' + extendNote : '');
        countdownEl.style.color = state.warn ? 'var(--warning,#b7791f)' : 'var(--text-secondary)';
      }
      if (extendBtn) extendBtn.style.display = (state.warn && state.canExtend && !settled) ? '' : 'none';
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
    var approve = dialog.querySelector('[data-outbound-preview-approve]');
    var cancel = dialog.querySelector('[data-outbound-preview-cancel]');
    if (approve) approve.addEventListener('click', function() { resolvePreview(String(request.request_sha256)); });
    if (cancel) cancel.addEventListener('click', function() { resolvePreview(null); });
    dialog.addEventListener('close', function() {
      if (!settled) resolvePreview(null);
    }, { once: true });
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
