// ============================================================
// 反馈结果中心 — 依赖: app.js 核心工具函数
// 显示「决策完成 → 待反馈 → 反馈完成 → 复盘中 → 复盘完成 → 已归档」阶段的任务
// 注：软归档任务（移入回收站）已迁出本页，独立为左侧「任务回收站」（page-recycle-bin.js）。
// ============================================================

// 反馈结果中心默认活跃列表的状态范围（决策完成之后、结案之前的阶段）。
// 2026-06-22 拆分：默认【剔除】archived，避免结案任务混在待反馈里；
// 想看结案任务时选「已归档」筛选项（单独查询 task_status='archived'）。
var FEEDBACK_TASK_STATUSES = [
  'decision_finalized',
  'awaiting_feedback', 'feedback_completed',
  'reviewing', 'review_completed',
];

// 反馈中心过滤状态
var _feedbackFilter = { keyword: '', task_type: '', task_status: '', process_code: '', page: 1, pageSize: 20, total: 0 };
var _feedbackFilterTimer = null;
// Tab 切换（'active' = 反馈任务活跃阶段 | 'archived' = 已归档/结案任务）。
// 注：回收站（is_archived=1，软删除）是独立左侧菜单 page-recycle-bin，与此处「已归档」(task_status='archived') 是两回事。
var _feedbackCenterTab = 'active';

window.fbResetFilter = function() {
  _feedbackFilter = { keyword: '', task_type: '', task_status: '', process_code: '', page: 1, pageSize: 20, total: 0 };
  renderFeedbackCenter();
};

var _feedbackListVersion = 0;
// 定稿只定位本次任务，原来的筛选与分页仍由 B4 管理。离开、返回列表或导航失败即释放。
var _feedbackLanding = null;

window.openFeedbackForDecision = function(taskId) {
  var actor = currentUserInfo;
  if (!Number.isSafeInteger(taskId) || taskId <= 0 || !actor || !Number.isSafeInteger(actor.id) || actor.id <= 0) return;
  var request = {taskId:taskId, actor:actor, actorId:actor.id};
  _feedbackLanding = request;
  try { switchPage('page-feedback-center'); }
  finally {
    if (currentPage !== 'page-feedback-center' && _feedbackLanding === request) _feedbackLanding = null;
  }
};

function _currentFeedbackLanding(request, version) {
  return request && request === _feedbackLanding && version === _feedbackListVersion &&
    request.actor === currentUserInfo && request.actor.id === request.actorId &&
    currentPage === 'page-feedback-center' && request.root === getPageContentEl() && !document.getElementById('globalModal');
}

function _feedbackLandingHasReport(status) {
  return status === 'feedback_completed' || status === 'reviewing' || status === 'review_completed';
}

async function _renderFeedbackLanding(request, version, root) {
  request.root = root;
  request.status = null;
  if (!_currentFeedbackLanding(request, version)) return;
  var back = '<button class="btn btn-outline" ' + gwAction('fb.landingBack', version) + '>' + t('返回反馈列表') + '</button>';
  root.innerHTML = '<div class="gw-card p-4"><p role="status">' + t('正在核对本次决策任务…') + '</p>' + back + '</div>';
  var row;
  try { row = await window.api.task.getById(request.taskId); } catch (_) { row = null; }
  if (!_currentFeedbackLanding(request, version)) return;
  if (!row || typeof row !== 'object' || Array.isArray(row) || 'ok' in row || row.id !== request.taskId ||
      (row.is_archived !== 0 && row.is_archived !== null) || FEEDBACK_TASK_STATUSES.indexOf(row.task_status) < 0 ||
      typeof row.task_name !== 'string' || typeof row.task_code !== 'string' || !row.task_code.trim()) {
    root.innerHTML = '<div class="gw-card p-4"><p role="alert">' + t('未能核实本次任务或反馈阶段，请重试或返回列表。') +
      '</p><div class="flex gap-2"><button class="btn btn-primary" ' + gwAction('fb.landingRetry', version) + '>' +
      t('重试') + '</button>' + back + '</div></div>';
    return;
  }
  request.status = row.task_status;
  var primary = '';
  if (row.task_status === 'decision_finalized' || row.task_status === 'awaiting_feedback') {
    primary = '<button class="btn btn-primary" ' + gwAction('fb.landingFeedback', version) + '>' +
      (row.task_status === 'decision_finalized' ? t('填写反馈') : t('完成反馈')) + '</button>';
  } else if (_feedbackLandingHasReport(row.task_status)) {
    primary = '<button class="btn btn-primary" ' + gwAction('fb.landingReport', version) + '>' +
      t('查看报告') + '</button>';
  }
  root.innerHTML = '<section class="gw-card p-4"><div class="text-sm">' + t('本次决策任务') + '</div><h2>' +
    escapeHtml(row.task_name) + '</h2><p>' + escapeHtml(row.task_code) + ' · ' +
    escapeHtml(t(taskStatusLabels[row.task_status] || row.task_status)) + '</p><p class="text-sm">' +
    t('反馈完成仅表示流程已办结。可在报告中核对原记录，不能据此认定效果。') +
    '</p><div class="flex gap-2">' + primary + '<button class="btn btn-outline" ' + gwAction('fb.landingDetail', version) +
    '>' + t('详情') + '</button>' + back + '</div></section>';
}

async function renderFeedbackCenter() {
  // 已打开反馈弹窗时，延迟刷新不得使原有定位卡上的按钮全部失效。
  if (_feedbackLanding && document.getElementById('globalModal')) return;
  var version = ++_feedbackListVersion;
  // B6修复：如果全局模态框正在显示，跳过本次渲染（防止 debounce timer 在填写反馈时刷新页面内容）
  if (document.getElementById('globalModal')) return;
  if (_feedbackLanding) {
    var root = getPageContentEl();
    if (root) return _renderFeedbackLanding(_feedbackLanding, version, root);
    return;
  }
  // 动态计算：让内容行填满可视区域
  // #3：仅在用户未手动选「条/页」时按视口自适应；手动选过则尊重选择（否则下拉每次渲染被 calcPageSize 覆盖→永远失效）
  if (!_feedbackFilter._pageSizeManual) _feedbackFilter.pageSize = window.calcPageSize ? window.calcPageSize(40, 0) : 16;
  var el = getPageContentEl();
  if (!el) return;
  var tab = _feedbackCenterTab;
  var actor = typeof currentUserInfo === 'undefined' ? null : currentUserInfo;
  var actorId = actor && actor.id;
  var page = typeof currentPage === 'undefined' ? null : currentPage;
  function matchesList() {
    return version === _feedbackListVersion && tab === _feedbackCenterTab && el === getPageContentEl() &&
      actor === (typeof currentUserInfo === 'undefined' ? null : currentUserInfo) && (!actor || actor.id === actorId) &&
      page === (typeof currentPage === 'undefined' ? null : currentPage) && !document.getElementById('globalModal');
  }

  // ── 工艺名映射（process_code → process_name），容错空映射 ──
  var _processMap = {};
  try {
    var _pr = await window.api.graph.listProcesses();
    var _procs = (_pr && _pr.ok && Array.isArray(_pr.data)) ? _pr.data : (Array.isArray(_pr) ? _pr : []);
    _procs.forEach(function(p) { if (p.process_code) _processMap[p.process_code] = p.process_name || p.process_code; });
  } catch (e) { /* 工艺列表加载失败，工艺列显示 process_code */ }

  if (!matchesList()) return;
  // ── 反馈任务列表 ──
  if (!el.querySelector('#fbKeyword')) showSkeleton(el, 6);
  var offset = (_feedbackFilter.page - 1) * _feedbackFilter.pageSize;
  var isArchivedTab = _feedbackCenterTab === 'archived';

  try {
    var listParams = {
      keyword: _feedbackFilter.keyword || undefined,
      task_type: _feedbackFilter.task_type || undefined,
      process_code: _feedbackFilter.process_code || undefined,
      limit: _feedbackFilter.pageSize,
      offset: offset,
    };
    if (isArchivedTab) {
      // 已归档 Tab：固定查结案任务（task_status='archived'，is_archived=0 已留在主表）
      listParams.task_status = 'archived';
    } else if (_feedbackFilter.task_status) {
      listParams.task_status = _feedbackFilter.task_status;
    } else {
      listParams.task_statuses = FEEDBACK_TASK_STATUSES;
    }
    var result = await window.api.task.list(listParams);
    if (!matchesList()) return;
    var tasks = Array.isArray(result) ? result : result && result.tasks;
    var total = Array.isArray(result) ? result.length : result && result.total;
    var scopes = listParams.task_status ? [listParams.task_status] : FEEDBACK_TASK_STATUSES;
    if (!Array.isArray(tasks) || result.ok === false || !Number.isSafeInteger(total) || total < tasks.length ||
        tasks.some(function(row) {
          return !row || !Number.isSafeInteger(row.id) || row.id <= 0 || scopes.indexOf(row.task_status) < 0;
        })) throw new Error(t('反馈任务列表未能核实，请刷新重试。'));

    // P1-3：黄金批次标记映射（task_id -> golden_batches.id），用于"…"菜单显示设为/取消黄金批次
    var goldenMap = {};
    try {
      var glRes = await window.api.goldenBatch.list();
      if (glRes && glRes.ok && Array.isArray(glRes.data)) {
        glRes.data.forEach(function(gb) { goldenMap[gb.task_id] = gb.id; });
      }
    } catch (e) { /* 黄金批次加载失败不阻断主列表渲染 */ }

    if (!matchesList()) return;
    _feedbackFilter.total = total;
    // ── Tab 切换头（反馈任务 / 已归档）──
    var _tabBtn = function(key, label) {
      var on = _feedbackCenterTab === key;
      return '<button ' + gwAction('fb.switchTab', key) + ' style="' +
        'height:36px;box-sizing:border-box;padding:0 20px;font-size:calc(12px * var(--font-scale));font-weight:' + (on ? '500' : '400') + ';cursor:pointer;border:none;background:none;' +
        'border-bottom:2px solid ' + (on ? 'var(--accent)' : 'transparent') + ';color:' + (on ? 'var(--accent)' : 'var(--text-secondary)') + ';transition:color 0.15s">' + label + '</button>';
    };
    var tabHtml = '<div style="display:flex;gap:0;align-items:center">' + _tabBtn('active', t('反馈任务')) + _tabBtn('archived', t('已归档')) + '</div>';

    // 状态筛选下拉仅在「反馈任务」Tab 显示（已归档 Tab 状态固定，无需筛）
    var statusSelect = isArchivedTab ? '' :
      '<select class="gw-select" style="width:185px;height:36px;box-sizing:border-box" id="fbStatus" ' +
        gwAction.on('change', 'fb.filterStatus') + '>' +
        '<option value="">' + t('全部反馈阶段') + '</option>' +
        '<option value="decision_finalized"' + (_feedbackFilter.task_status==='decision_finalized'?' selected':'') + '>' + t('决策完成') + '</option>' +
        '<option value="awaiting_feedback"' + (_feedbackFilter.task_status==='awaiting_feedback'?' selected':'') + '>' + t('待反馈') + '</option>' +
        '<option value="feedback_completed"' + (_feedbackFilter.task_status==='feedback_completed'?' selected':'') + '>' + t('反馈完成') + '</option>' +
        '<option value="reviewing"' + (_feedbackFilter.task_status==='reviewing'?' selected':'') + '>' + t('复盘中') + '</option>' +
        '<option value="review_completed"' + (_feedbackFilter.task_status==='review_completed'?' selected':'') + '>' + t('复盘完成') + '</option>' +
      '</select>';

    var processSelectOpts = '<option value="">' + t('全部工艺') + '</option>' +
      Object.keys(_processMap).map(function(code) {
        return '<option value="' + escapeHtml(code) + '"' + (_feedbackFilter.process_code === code ? ' selected' : '') + '>' + escapeHtml(_processMap[code]) + '</option>';
      }).join('');
    var filterBar = '<div class="filters" style="margin-left:16px">' +
      '<input class="gw-input" style="width:180px;height:36px;box-sizing:border-box" placeholder="' + t('搜索任务名/编码...') + '" ' +
        'id="fbKeyword" value="' + escapeHtml(_feedbackFilter.keyword) + '" ' +
        gwAction.on('input', 'fb.filterKeywordInput') + ' />' +
      '<select class="gw-select" style="width:150px;height:36px;box-sizing:border-box" id="fbType" ' +
        gwAction.on('change', 'fb.filterType') + '>' +
        '<option value="">' + t('全部类型') + '</option>' +
        '<option value="target_achievement"' + (_feedbackFilter.task_type==='target_achievement'?' selected':'') + '>' + t('目标达成') + '</option>' +
        '<option value="current_optimization"' + (_feedbackFilter.task_type==='current_optimization'?' selected':'') + '>' + t('当前优化') + '</option>' +
        '<option value="raw_material_reverse"' + (_feedbackFilter.task_type==='raw_material_reverse'?' selected':'') + '>' + t('原料反推') + '</option>' +
        '<option value="process_reverse"' + (_feedbackFilter.task_type==='process_reverse'?' selected':'') + '>' + t('工艺反推') + '</option>' +
        '<option value="review_diagnosis"' + (_feedbackFilter.task_type==='review_diagnosis'?' selected':'') + '>' + t('复盘诊断') + '</option>' +
      '</select>' +
      '<select class="gw-select" style="width:140px;height:36px;box-sizing:border-box" id="fbProcess" ' +
        gwAction.on('change', 'fb.filterProcess') + '>' +
        processSelectOpts +
      '</select>' +
      statusSelect +
      '<span class="text-sm text-gray-400">' + t('共 {n} 条', { n: _feedbackFilter.total }) + '</span>' +
      '<button class="gw-btn-outline" style="height:36px;box-sizing:border-box;padding:0 14px;font-size:calc(12px * var(--font-scale))" ' + gwAction('fb.resetFilter') + '>' + t('重置') + '</button>' +
    '</div>';

    var stageBar = (typeof window.cgRenderStageBar === 'function') ? window.cgRenderStageBar('feedback') : '';
    var html = '<div class="page-container flex-col h-full">' +
      stageBar +
      '<div class="gw-card flex-1 flex flex-col overflow-hidden">' +
      '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px">' + tabHtml + filterBar + '</div>';

    if (tasks.length === 0) {
      var hasFilters = !!(_feedbackFilter.keyword || _feedbackFilter.task_type || _feedbackFilter.task_status || _feedbackFilter.process_code);
      var emptyActions = isArchivedTab ? [] : (hasFilters
        ? [{ label: '清除筛选', onclick: 'fbResetFilter()', variant: 'outline', icon: 'refresh-cw' }]
        : [{ label: '去任务中心', onclick: "switchPage('page-task-center')", variant: 'outline', icon: 'list' }]);
      html += '<div class="table-wrapper flex-1 overflow-auto">' +
        gwEmptyState({
          icon: isArchivedTab ? 'archive' : 'list',
          title: isArchivedTab ? '暂无已归档（结案）任务' : '暂无处于反馈/复盘阶段的任务',
          reason: isArchivedTab ? '任务复盘完成后点击「归档」结案，归档任务将出现在此处' : '任务在决策分析中心完成决策后将出现在此处',
          actions: emptyActions,
        }) + '</div>';
    } else {
      html += '<div class="text-sm" style="padding:6px 16px;color:var(--text-secondary)">' +
        escapeHtml(t('反馈完成仅表示流程已办结。可在报告中核对原记录，不能据此认定效果。')) + '</div>';
      html += '<div class="table-wrapper flex-1 overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
        '<th>' + t('任务编码') + '</th><th>' + t('任务名称') + '</th><th>' + t('类型') + '</th><th>' + t('所属工艺') + '</th><th>' + t('状态') + '</th><th>' + t('运行模式') + '</th><th>' + t('创建人') + '</th><th>' + t('更新时间') + '</th><th>' + t('操作') + '</th>' +
        '</tr></thead><tbody>';

      tasks.forEach(function(t) {
        var statusTag = taskStatusTags[t.task_status] || 'tag-draft';
        var statusLabel = window.t(taskStatusLabels[t.task_status] || t.task_status);
        var typeLabel = window.t(taskTypeLabels[t.task_type] || t.task_type);
        var tid = t.id; var st = t.task_status; var tcode = t.task_code;

        var primary = '';
        if (st === 'decision_finalized') {
          primary = '<button class="btn btn-primary btn-sm" ' + gwAction('fb.showFeedbackModal', tid) + '>' + window.t('填写反馈') + '</button>';
        } else if (st === 'awaiting_feedback') {
          primary = '<button class="btn btn-warning btn-sm" ' + gwAction('fb.completeFeedback', tid) + '>' + window.t('完成反馈') + '</button>';
        } else if (st === 'feedback_completed') {
          // 2026-06-09 问题#2：反馈完成后主操作改为「查看报告」（高频诉求），
          // 「直接归档」降级移入"…"菜单（归档中心定位为误删缓冲，非高频操作）。
          primary = '<button class="btn btn-outline btn-sm" ' + gwAction('fb.openTaskReport', tid) + '>' + window.t('查看报告') + '</button>';
        } else if (st === 'reviewing') {
          primary = '<button class="btn btn-warning btn-sm" ' + gwAction('fb.openReviewModal', tid) + '>' + window.t('生成复盘报告') + '</button>';
        } else if (st === 'review_completed') {
          primary = '<button class="btn btn-outline btn-sm" ' + gwAction('fb.openTaskReport', tid) + '>' + window.t('查看报告') + '</button>';
        } else if (st === 'archived') {
          primary = '<button class="btn btn-outline btn-sm" ' + gwAction('fb.openTaskReport', tid) + '>' + window.t('查看报告') + '</button>';
        }

        // P1-3：黄金批次对照——已固定的可取消，符合状态条件的可设为黄金批次
        var goldenId = goldenMap[tid];
        var goldenItem = '';
        if (goldenId) {
          goldenItem = '<div class="task-dropdown-item" ' + gwAction('fb.goldenUnpin', goldenId, tcode) + '>' + window.t('取消黄金批次') + '</div>';
        } else if (['feedback_completed', 'reviewing', 'review_completed', 'archived'].indexOf(st) !== -1) {
          goldenItem = '<div class="task-dropdown-item" ' + gwAction('fb.goldenPin', tid, tcode) + ' title="' + window.t('标记为标杆批次，供后续任务上下文做对照参考') + '">' + window.t('设为黄金批次') + '</div>';
        }

        var menuItems =
          goldenItem +
          '<div class="task-dropdown-item" ' + gwAction('fb.viewDetail', tid) + '>' + window.t('详情') + '</div>' +
          '<div class="task-dropdown-item" ' + gwAction('fb.openContext', tid) + '>' + window.t('上下文预览') + '</div>' +
          (t.process_code ? '<div class="task-dropdown-item" ' + gwAction('fb.openScaleup', t.process_code) + ' style="display:flex;align-items:center;gap:6px">' + icon('trending-up', { size: 14 }) + window.t('放大对照') + '</div>' : '') +
          (st === 'reviewing' || st === 'archived' ? '<div class="task-dropdown-item" ' + gwAction('fb.openReportMenu', tid) + ' style="display:flex;align-items:center;gap:6px">' + icon('chart', { size: 14 }) + window.t('查看报告') + '</div>' : '') +
          (['feedback_completed','reviewing','review_completed','archived'].indexOf(st) !== -1 ? '<div class="task-dropdown-item" ' + gwAction('fb.recordEffectiveness', tid) + '>' + window.t('记录建议兑现') + '</div>' : '') +
          (st === 'feedback_completed' ? '<div class="task-dropdown-item" ' + gwAction('fb.archive', tid) + ' title="' + window.t('直接归档：数据完整保留，进入归档缓冲区') + '">' + window.t('直接归档') + '</div>' : '') +
          (st === 'feedback_completed' ? '<div class="task-dropdown-item" ' + gwAction('fb.startReview', tid) + ' title="' + window.t('案例复盘为可选项，建议仅对值得记录/复用的典型案例发起') + '">' + window.t('发起复盘（可选）') + '</div>' : '') +
          (st === 'review_completed' ? '<div class="task-dropdown-item" ' + gwAction('fb.archive', tid) + '>' + window.t('归档') + '</div>' : '') +
          (t.task_type === 'scale_up_deduction' ? '' : '<div class="task-dropdown-item" ' + gwAction('fb.cloneTask', tid) + '>' + window.t('复制任务设置') + '</div>') +
          // V6.7 J54：**不再按 task_status 藏这一项**。本页上面第 20 行自己就写清楚了
          // 「已归档(task_status='archived') 与回收站(is_archived=1) 是两回事」，
          // 可这里又按 task_status 把回收站入口藏掉了 ⇒ 结案任务在**整个产品里**
          // 没有任何界面入口能进回收站（任务中心只列分析阶段 5 状态，压根渲染不出结案行；
          // 本页「已归档」Tab 是唯一看得到它们的地方）。
          // 服务层 `softArchiveTask` 只看 `is_archived`，从来允许结案任务进回收站——藏它的只有这里。
          '<div class="task-dropdown-item" ' + gwAction('fb.softArchive', tid, tcode) + ' title="' + window.t('移入回收站，数据完整保留，可随时恢复') + '">' + window.t('移入回收站') + '</div>' +
          '<div class="task-dropdown-item danger" ' + gwAction('fb.confirmDelete', tid, tcode, t.task_name) + ' style="display:flex;align-items:center;gap:6px">' + icon('trash', { size: 14 }) + window.t('彻底删除') + '</div>';

        html += '<tr>' +
          '<td class="mono text-xs">' + (window.unreadDotHtml ? window.unreadDotHtml(t) : '') + escapeHtml(t.task_code) + (window.gwDemoBadge ? ' ' + window.gwDemoBadge(t) : '') + '</td>' +
          '<td>' + escapeHtml(t.task_name) + '</td>' +
          '<td><span class="tag tag-ready">' + escapeHtml(typeLabel) + '</span></td>' +
          '<td>' + escapeHtml(_processMap[t.process_code] || t.process_code || '—') + '</td>' +
          '<td><span class="tag ' + statusTag + '">' + escapeHtml(statusLabel) + '</span></td>' +
          '<td>' + (window.routingModeTagHtml ? window.routingModeTagHtml(t) : '—') + '</td>' +
          '<td>' + escapeHtml(t.creator_name || '') + '</td>' +
          '<td class="mono text-xs">' + formatUtcDate(t.updated_at || t.created_at) + '</td>' +
          '<td style="white-space:nowrap">' +
            (primary ? primary + ' ' : '') +
            '<div class="task-action-menu">' +
              '<button class="btn-more" ' + gwAction('fb.toggleMenu', tid) + ' title="' + window.t('更多操作') + '">⋯</button>' +
              '<div class="task-dropdown" id="tm-' + tid + '" style="display:none">' + menuItems + '</div>' +
            '</div>' +
          '</td></tr>';
      });

      html += '</tbody></table></div>';

      var totalPages = Math.max(1, Math.ceil(_feedbackFilter.total / _feedbackFilter.pageSize));
      html += '<div class="pagination p-4 border-t" style="justify-content:flex-end">' +
        '<span class="text-sm text-gray-400">' + t('第 {p} / {n} 页', { p: _feedbackFilter.page, n: totalPages }) + '</span>' +
        '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_feedbackFilter.page <= 1 ? 'disabled' : gwAction('fb.prevPage')) + '>' + t('上一页') + '</button>' +
        '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_feedbackFilter.page >= totalPages ? 'disabled' : gwAction('fb.nextPage')) + '>' + t('下一页') + '</button>' +
        '<select class="gw-select" style="width:96px;height:34px;font-size:calc(11px * var(--font-scale))" ' + gwAction.on('change', 'fb.pageSize') + '>' +
          [10, 20, 50].map(function(n) { return '<option value="' + n + '"' + (_feedbackFilter.pageSize===n?' selected':'') + '>' + t('{n} 条/页', { n: n }) + '</option>'; }).join('') +
        '</select>' +
      '</div>';
    }

    html += '</div></div>';
    el.innerHTML = html;

  } catch (e) {
    if (matchesList()) el.innerHTML = gwEmpty({ icon: 'alert', title: t('加载失败'), desc: t('反馈任务列表未能核实，请刷新重试。') });
  }
}

// ============================================================
// P1-3：黄金批次对照 — 设为/取消黄金批次（标杆批次，供后续任务上下文构建做差异对照）
// ============================================================

window.goldenBatchPin = function(taskId, taskCode) {
  showPromptModal(t('为黄金批次「{code}」添加备注标签（可留空）：', { code: taskCode }), t('例如：高纯度典型批次'), async function(label) {
    try {
      var r = await window.api.goldenBatch.pin(taskId, label || undefined);
      if (r && r.ok) {
        var msg = window.t('已设为黄金批次');
        if (r.data && r.data.warning) msg += '（' + r.data.warning + '）';
        showToast(msg, 'success');
      } else {
        showToast(window.t('设置失败：') + gwApiErr(r, window.t('未知错误')), 'error');
      }
    } catch (e) {
      showToast(window.t('设置失败：') + gwApiErr(e, t('未知错误')), 'error');
    }
    setTimeout(function() { renderFeedbackCenter(); }, 220);
  });
};

window.goldenBatchUnpin = function(goldenBatchId, taskCode) {
  showConfirmModal(t('确定取消「{code}」的黄金批次标记吗？后续任务将不再以此批次作为对照参考。', { code: taskCode }), async function() {
    try {
      var r = await window.api.goldenBatch.unpin(goldenBatchId);
      if (r && r.ok) {
        showToast(window.t('已取消黄金批次标记'), 'success');
      } else {
        showToast(t('取消失败：') + gwApiErr(r, t('未知错误')), 'error');
      }
    } catch (e) {
      showToast(t('取消失败：') + gwApiErr(e, t('未知错误')), 'error');
    }
    setTimeout(function() { renderFeedbackCenter(); }, 220);
  });
};

// B4: 状态记忆
window['getPageState_page-feedback-center'] = function() {
  return {
    keyword: _feedbackFilter.keyword,
    task_type: _feedbackFilter.task_type,
    task_status: _feedbackFilter.task_status,
    process_code: _feedbackFilter.process_code,
    page: _feedbackFilter.page,
    pageSize: _feedbackFilter.pageSize,
    tab: _feedbackCenterTab
  };
};
window['applyPageState_page-feedback-center'] = function(s) {
  if (!s) return;
  if (s.keyword) _feedbackFilter.keyword = s.keyword;
  if (s.task_type) _feedbackFilter.task_type = s.task_type;
  if (s.task_status) _feedbackFilter.task_status = s.task_status;
  if (s.process_code) _feedbackFilter.process_code = s.process_code;
  if (s.page > 1) _feedbackFilter.page = s.page;
  if (s.pageSize) _feedbackFilter.pageSize = s.pageSize;
  if (s.tab) _feedbackCenterTab = s.tab;
  if (!_feedbackLanding && (typeof currentPage === 'undefined' || currentPage === 'page-feedback-center')) renderFeedbackCenter();
};

/* ──────────────────────────────────────────────────────────────────────────
 * P1-4 事件委托（fb.* 命名空间）
 * 筛选/分页 handler 直接改本页模块变量 _feedbackFilter/_feedbackCenterTab 再重渲染
 * （等价原多语句内联）；行操作薄转调跨页全局函数（showFeedbackModal/archiveTask 等，
 * 各页脚本已全量加载，bare 调用解析到 window，同原内联口径）。菜单项严格保持
 * 原 closeTaskMenu 与业务函数的先后顺序。
 * ────────────────────────────────────────────────────────────────────────── */
var _effectivenessTaskId = null;
var _effectivenessSession = null;
var _effectivenessVersion = 0;
var _effectivenessPrefillVerified = false;
window['leave_page-feedback-center'] = function() {
  _feedbackLanding = null;
  ++_feedbackListVersion;
  clearTimeout(_feedbackFilterTimer);
  ++_effectivenessVersion;
  if (_effectivenessSession && _effectivenessSession.dialog === _capOpenModal()) closeModal();
  _effectivenessSession = null;
  _effectivenessTaskId = null;
  _effectivenessRecommendations = [];
  _effectivenessByRecommendation = {};
  _effectivenessPrefillByRecommendation = {};
};
var _effectivenessRecommendations = [];
var _effectivenessByRecommendation = {};
var _effectivenessPrefillByRecommendation = {};

function effectivenessRecommendedValue(rec) {
  var min = rec.suggested_range_min;
  var max = rec.suggested_range_max;
  if (min != null && max != null) return (parseFloat(min) + parseFloat(max)) / 2;
  if (min != null) return parseFloat(min);
  if (max != null) return parseFloat(max);
  return null;
}

function effectivenessNumber(value) {
  if (value == null || String(value).trim() === '') return null;
  var raw = String(value).trim();
  var parsed = Number(raw);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ||
      !Number.isFinite(parsed) || (parsed === 0 && /[1-9]/.test(raw.split(/e/i)[0]))) throw new Error(t('请输入有效数值'));
  return parsed;
}

function effectivenessJsonArray(value) {
  if (Array.isArray(value)) return value;
  try {
    var parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (_e) {
    return [];
  }
}

function effectivenessDisplayValue(value, unit) {
  if (value == null || !Number.isFinite(parseFloat(value))) return '<span class="text-gray-400">' + t('待记录') + '</span>';
  return '<span class="mono-num">' + escapeHtml(String(value)) + (unit ? ' ' + escapeHtml(unit) : '') + '</span>';
}

function effectivenessMissingLabels(missing) {
  var labels = {
    Before: t('执行前值'),
    Recommended: t('建议值'),
    Approved: t('批准值'),
    Executed: t('实际执行值'),
    Observed: t('观察结果')
  };
  return effectivenessJsonArray(missing).map(function(key) { return labels[key] || String(key); });
}

// 缺项清单是回执的一部分，不把解析失败、未知项或与实际五个字段冲突当成“齐全”。
function effectivenessState(row, rec) {
  if (row.recommendation_id !== rec.id || row.task_id !== rec.task_id ||
      row.recommended_value !== effectivenessRecommendedValue(rec) ||
      row.approved_value !== (rec.final_execution_value == null ? null : rec.final_execution_value)) return null;
  var keys = ['Before','Recommended','Approved','Executed','Observed'];
  var values = [row.before_value,row.recommended_value,row.approved_value,row.executed_value,row.observed_value];
  var missing;
  try { missing = typeof row.missing_json === 'string' ? JSON.parse(row.missing_json) : row.missing_json; }
  catch (_e) { return null; }
  if (!Array.isArray(missing) || missing.some(function(key) { return !keys.includes(key); }) ||
      new Set(missing).size !== missing.length || values.some(function(n,i) {
        return (n !== null && !Number.isFinite(n)) || (n === null) !== missing.includes(keys[i]);
      })) return null;
  var candidate = row.training_candidate_id;
  if (candidate != null && (!Number.isSafeInteger(candidate) || candidate <= 0 || missing.length > 0)) return null;
  return { missing:effectivenessMissingLabels(missing), candidate:candidate };
}

function effectivenessSummary(state) {
  if (!state) return t('记录不一致，请重新核对。');
  if (state.missing.length) return t('待补录：{fields}', { fields:state.missing.join('/') });
  return state.candidate == null ? t('五值已填，未确认有训练候选。') :
    t('五值已填，关联候选 #{id}，未核实审核状态。', { id:state.candidate });
}

function renderRecommendationEffectivenessCards() {
  return _effectivenessRecommendations.map(function(rec) {
    var effect = _effectivenessByRecommendation[String(rec.id)] || null;
    var prefill = _effectivenessPrefillByRecommendation[String(rec.id)] || null;
    var recommended = effect && effect.recommended_value != null ? effect.recommended_value : effectivenessRecommendedValue(rec);
    var approved = effect && effect.approved_value != null ? effect.approved_value : rec.final_execution_value;
    var before = effect ? effect.before_value : null;
    var executedSource = effect && effect.executed_value != null ? null : (prefill && prefill.executed ? prefill.executed : null);
    var observedSource = effect && effect.observed_value != null ? null : (prefill && prefill.observed ? prefill.observed : null);
    var executed = effect && effect.executed_value != null ? String(effect.executed_value) : (executedSource ? String(executedSource.value) : '');
    var observed = effect && effect.observed_value != null ? String(effect.observed_value) : (observedSource ? String(observedSource.value) : '');
    var sideEffects = effect ? effectivenessJsonArray(effect.side_effects_json).join('; ') : '';
    var state = effect ? effectivenessState(effect, rec) : null;
    var statusHtml = effect
      ? '<span class="tag' + (!state || state.missing.length ? ' tag-warning' : '') + '">' +
          escapeHtml(effectivenessSummary(state)) + '</span>'
      : '<span class="tag">' + t('尚未记录') + '</span>';
    var unit = rec.unit || '';
    var windowHtml = prefill
      ? '<div class="text-xs text-gray-400" style="margin-top:6px">' + t('自动查询范围：{from} 至 {to}', { from: prefill.decision_at, to: prefill.window_end }) + '</div>'
      : '';
    var executedSourceHtml = executedSource
      ? '<div class="text-xs text-gray-400" style="margin-top:4px">' + t('实际执行值来源：时序文件 {file} · {time}', { file: executedSource.file_name, time: executedSource.sampled_at }) + '</div>'
      : '';
    var observedSourceHtml = observedSource
      ? '<div class="text-xs text-gray-400" style="margin-top:4px">' + t('观察结果来源：LIMS 化验 {file} · {time}（{status}）', { file: observedSource.file_name, time: observedSource.sampled_at, status: observedSource.verification_status }) + '</div>'
      : !_effectivenessPrefillVerified && (!effect || effect.observed_value == null)
        ? '<div class="text-xs" role="status">' + t('导入数据预填暂不可用') + '</div>'
        : (!effect || effect.observed_value == null)
        ? '<div class="text-xs text-gray-400" style="margin-top:4px">' + t('未预填化验值，观察结果保持待补。') + '</div>'
        : '';
    return '<section class="card" style="padding:var(--space-4);margin-bottom:var(--space-3)">' +
      '<div style="display:flex;justify-content:space-between;gap:var(--space-3);align-items:flex-start">' +
        '<div><div style="font-weight:600">' + escapeHtml(rec.action_target_name || rec.action_target_code || t('未命名建议')) + '</div>' +
        '<div class="text-xs text-gray-400">' + escapeHtml(rec.recommendation_code || ('#' + rec.id)) + ' · ' + escapeHtml(window.HumanLabels.enumLabel('decision', rec.expert_decision_status || 'pending')) + '</div></div>' +
        '<span id="effectStatus-' + rec.id + '" role="status">' + statusHtml + '</span>' +
      '</div>' + windowHtml +
      '<div class="form-grid" style="margin-top:var(--space-3)">' +
        '<div><label>' + t('执行前值') + '</label><div class="form-input" aria-readonly="true">' + effectivenessDisplayValue(before, unit) + '</div></div>' +
        '<div><label>' + t('建议值') + '</label><div class="form-input" aria-readonly="true">' + effectivenessDisplayValue(recommended, unit) + '</div></div>' +
        '<div><label>' + t('批准值') + '</label><div class="form-input" aria-readonly="true">' + effectivenessDisplayValue(approved, unit) + '</div></div>' +
        '<div><label for="effectExecuted-' + rec.id + '">' + t('实际执行值') + '</label><input class="form-input mono-num" id="effectExecuted-' + rec.id + '" inputmode="decimal" value="' + escapeHtml(executed) + '" placeholder="' + escapeHtml(t('可留空，后续补录')) + '">' + executedSourceHtml + '</div>' +
        '<div><label for="effectObserved-' + rec.id + '">' + t('观察结果') + '</label><input class="form-input mono-num" id="effectObserved-' + rec.id + '" inputmode="decimal" value="' + escapeHtml(observed) + '" placeholder="' + escapeHtml(t('可留空，后续补录')) + '">' + observedSourceHtml + '</div>' +
      '</div>' +
      '<div style="margin-top:var(--space-3)"><label for="effectSideEffects-' + rec.id + '">' + t('副作用（用分号分隔）') + '</label>' +
        '<input class="form-input" id="effectSideEffects-' + rec.id + '" value="' + escapeHtml(sideEffects) + '" maxlength="4000" placeholder="' + escapeHtml(t('无副作用可留空')) + '"></div>' +
      '<div style="display:flex;justify-content:flex-end;margin-top:var(--space-3)">' +
        '<button class="btn btn-primary" ' + gwAction('fb.saveEffectiveness', rec.id) + '>' + (effect ? t('保存补录') : t('保存此建议')) + '</button>' +
      '</div>' +
    '</section>';
  }).join('');
}

async function recordRecommendationEffectiveness(taskId) {
  if (!Number.isSafeInteger(taskId) || taskId <= 0 || !currentUserInfo) return;
  var version = ++_effectivenessVersion, actor = currentUserInfo, actorId = actor.id;
  var modalVersion = _capModalVersion;
  function current() {
    return version === _effectivenessVersion && actor === currentUserInfo && actor.id === actorId &&
      currentPage === 'page-feedback-center' && modalVersion === _capModalVersion;
  }
  var invalid = t('无法核实建议或已有记录，请重新打开。');
  try {
    var recs = await window.api.recommendation.listByTask(taskId);
    if (!current()) return;
    if (!Array.isArray(recs)) throw new Error(invalid);
    if (!recs.length) { showToast(t('该任务没有可核验的建议'), 'warning'); return; }
    var ids = new Set();
    recs.forEach(function(rec) {
      if (!rec || rec.task_id !== taskId || !Number.isSafeInteger(rec.id) || rec.id <= 0 || ids.has(rec.id))
        throw new Error(invalid);
      ids.add(rec.id);
    });
    var listed = await window.api.recommendationEffectiveness.list(taskId);
    if (!current()) return;
    if (!listed || listed.ok !== true || !Array.isArray(listed.data)) throw new Error(invalid);
    var byId = Object.create(null);
    listed.data.forEach(function(row) {
      if (!row || !ids.has(row.recommendation_id) || row.task_id !== taskId || byId[row.recommendation_id])
        throw new Error(invalid);
      byId[row.recommendation_id] = row;
    });
    var prefills = Object.create(null), verified = false;
    try {
      var result = await window.api.recommendationEffectiveness.prefillImported(taskId);
      if (!current()) return;
      if (!result || result.ok !== true || !Array.isArray(result.data)) throw new Error(invalid);
      result.data.forEach(function(entry) {
        if (!entry || !ids.has(entry.recommendation_id) || prefills[entry.recommendation_id])
          throw new Error(invalid);
        prefills[entry.recommendation_id] = entry;
      });
      verified = true;
    } catch (_e) {
      if (!current()) return;
      prefills = Object.create(null);
      showToast(t('导入数据预填暂不可用'), 'warning');
    }
    _effectivenessTaskId = taskId;
    _effectivenessRecommendations = recs;
    _effectivenessByRecommendation = byId;
    _effectivenessPrefillByRecommendation = prefills;
    _effectivenessPrefillVerified = verified;
    var body = '<p class="text-sm" style="margin-top:0">' +
      t('预填值需核对来源和批次。五值填齐可能生成训练候选，不证明已按建议执行或取得效果。') + '</p>' +
      '<div id="effectivenessCards">' + renderRecommendationEffectivenessCards() + '</div>';
    var footer = '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>';
    showModal(t('建议兑现与效果证据'), body, footer, true);
    _effectivenessSession = { version:version, actor:actor, actorId:actorId, task:taskId, dialog:_capOpenModal() };
  } catch (e) {
    if (current()) showToast(gwApiErr(e, invalid), 'error');
  }
}

async function saveRecommendationEffectiveness(recommendationId) {
  var session = _effectivenessSession;
  function current() {
    return session && session === _effectivenessSession && session.version === _effectivenessVersion &&
      session.actor === currentUserInfo && session.actorId === currentUserInfo.id &&
      session.task === _effectivenessTaskId && currentPage === 'page-feedback-center';
  }
  if (!current() || session.busy || !session.dialog || session.dialog !== _capOpenModal()) return;
  var rec = _effectivenessRecommendations.find(function(item) { return item.id === recommendationId; });
  if (!rec || rec.task_id !== session.task) return;
  var invalid = t('未确认保存结果，请重新打开核对后再操作。');
  var modal = session.dialog, version = _capModalVersion;
  session.busy = true;
  try {
    var executedEl = modal.querySelector('#effectExecuted-' + recommendationId);
    var observedEl = modal.querySelector('#effectObserved-' + recommendationId);
    var sideEffectsEl = modal.querySelector('#effectSideEffects-' + recommendationId);
    if (!executedEl || !observedEl || !sideEffectsEl) throw new Error(invalid);
    var executed = effectivenessNumber(executedEl.value), observed = effectivenessNumber(observedEl.value);
    var side = sideEffectsEl.value.split(';').map(function(value) { return value.trim(); }).filter(Boolean);
    var token = await requestCapabilityToken('recommendation.effectiveness.edit', t('记录建议兑现会影响训练候选口径，请输入密码确认'));
    if (!token || !current()) return;
    // 原验证框会替换编辑框。仅接受未切窗的免密签发或原一次密码验证成功关闭。
    modal = _capOpenModal();
    if (modal !== session.dialog && (modal || _capModalVersion !== version + 1)) return;
    version = _capModalVersion;
    if (effectivenessNumber(executedEl.value) !== executed || effectivenessNumber(observedEl.value) !== observed ||
        JSON.stringify(sideEffectsEl.value.split(';').map(function(value) { return value.trim(); }).filter(Boolean)) !== JSON.stringify(side))
      throw new Error(invalid);
    var result = await window.api.recommendationEffectiveness.upsert({
      recommendation_id: recommendationId,
      executed_value: executed,
      observed_value: observed,
      execution_source: _effectivenessByRecommendation[String(recommendationId)]?.executed_value == null
        ? (_effectivenessPrefillByRecommendation[String(recommendationId)]?.executed ? {reading_key:_effectivenessPrefillByRecommendation[String(recommendationId)].executed.reading_key,receipt_id:_effectivenessPrefillByRecommendation[String(recommendationId)].executed.batch_id} : null) : null,
      observation_source: _effectivenessByRecommendation[String(recommendationId)]?.observed_value == null
        ? (_effectivenessPrefillByRecommendation[String(recommendationId)]?.observed ? {reading_key:_effectivenessPrefillByRecommendation[String(recommendationId)].observed.reading_key,receipt_id:_effectivenessPrefillByRecommendation[String(recommendationId)].observed.batch_id} : null) : null,
      side_effects: side,
      capabilityToken: token
    });
    if (!current() || _capModalVersion !== version || _capOpenModal() !== modal) return;
    if (!result || result.ok !== true) throw new Error(gwApiErr(result, invalid));
    var row = result.data, state = row && effectivenessState(row, rec);
    if (!state || row.recommendation_id !== recommendationId || row.task_id !== session.task ||
        row.executed_value !== executed || row.observed_value !== observed ||
        JSON.stringify(JSON.parse(row.side_effects_json)) !== JSON.stringify(side)) throw new Error(invalid);
    _effectivenessByRecommendation[String(recommendationId)] = row;
    // 不重绘其它建议，避免抹掉其他尚未保存的值；新输入不能被旧请求标成已保存。
    if (modal) {
      if (effectivenessNumber(executedEl.value) !== executed || effectivenessNumber(observedEl.value) !== observed ||
          JSON.stringify(sideEffectsEl.value.split(';').map(function(value) { return value.trim(); }).filter(Boolean)) !== JSON.stringify(side)) {
        showToast(t('刚才的记录已保存，当前输入尚未保存。'), 'warning');
        return;
      }
      var status = modal.querySelector('#effectStatus-' + recommendationId);
      if (status) {
        status.textContent = effectivenessSummary(state);
        status.className = state.missing.length ? 'tag tag-warning' : 'tag';
      }
    }
    showToast(t('已保存记录。') + ' ' + effectivenessSummary(state), state.missing.length || !state.candidate ? 'warning' : 'success');
  } catch (e) {
    if (current() && _capModalVersion === version && _capOpenModal() === modal)
      showToast(e instanceof SyntaxError ? invalid : gwApiErr(e, invalid), 'error');
  } finally { session.busy = false; }
}

gwRegisterActions({
  'fb.landingBack': function (version) {
    if (!_currentFeedbackLanding(_feedbackLanding, version)) return;
    _feedbackLanding = null;
    renderFeedbackCenter();
  },
  'fb.landingRetry': function (version) {
    if (_currentFeedbackLanding(_feedbackLanding, version)) renderFeedbackCenter();
  },
  'fb.landingDetail': function (version) {
    if (_currentFeedbackLanding(_feedbackLanding, version) && _feedbackLanding.status) viewTaskDetail(_feedbackLanding.taskId);
  },
  'fb.landingReport': function (version) {
    if (_currentFeedbackLanding(_feedbackLanding, version) && _feedbackLandingHasReport(_feedbackLanding.status)) {
      openTaskReport(_feedbackLanding.taskId);
    }
  },
  'fb.landingFeedback': function (version) {
    if (!_currentFeedbackLanding(_feedbackLanding, version)) return;
    if (_feedbackLanding.status === 'decision_finalized') showFeedbackModal(_feedbackLanding.taskId);
    else if (_feedbackLanding.status === 'awaiting_feedback') completeFeedback(_feedbackLanding.taskId);
  },
  // 筛选 / 分页 / Tab（改模块变量后重渲染）
  'fb.switchTab': function (key) {
    _feedbackCenterTab = key; _feedbackFilter.task_status = ''; _feedbackFilter.page = 1; renderFeedbackCenter();
  },
  'fb.filterStatus': function (el) {
    _feedbackFilter.task_status = el.value; _feedbackFilter.page = 1; renderFeedbackCenter();
  },
  'fb.filterType': function (el) {
    _feedbackFilter.task_type = el.value; _feedbackFilter.page = 1; renderFeedbackCenter();
  },
  'fb.filterProcess': function (el) {
    _feedbackFilter.process_code = el.value; _feedbackFilter.page = 1; renderFeedbackCenter();
  },
  'fb.filterKeywordInput': function () {
    clearTimeout(_feedbackFilterTimer);
    _feedbackFilterTimer = setTimeout(function () {
      _feedbackFilter.keyword = document.getElementById('fbKeyword').value;
      _feedbackFilter.page = 1;
      Promise.resolve(renderFeedbackCenter()).then(function () {
        var e = document.getElementById('fbKeyword');
        if (e) { e.focus(); e.setSelectionRange(e.value.length, e.value.length); }
      });
    }, 300);
  },
  'fb.resetFilter': function () {
    window.fbResetFilter();
  },
  'fb.prevPage': function () { _feedbackFilter.page--; renderFeedbackCenter(); },
  'fb.nextPage': function () { _feedbackFilter.page++; renderFeedbackCenter(); },
  'fb.pageSize': function (el) {
    _feedbackFilter.pageSize = parseInt(el.value, 10); _feedbackFilter._pageSizeManual = true; _feedbackFilter.page = 1; renderFeedbackCenter();
  },
  // 行主操作按钮
  'fb.showFeedbackModal': function (tid) { showFeedbackModal(tid); },
  'fb.completeFeedback':  function (tid) { completeFeedback(tid); },
  'fb.openTaskReport':    function (tid) { openTaskReport(tid); },
  'fb.openReviewModal':   function (tid) { openReviewModal(tid); },
  // 「⋯」菜单项（严格保持原语句顺序）
  'fb.goldenUnpin':   function (goldenId, tcode) { closeTaskMenu(); goldenBatchUnpin(goldenId, tcode); },
  'fb.goldenPin':     function (tid, tcode) { closeTaskMenu(); goldenBatchPin(tid, tcode); },
  'fb.viewDetail':    function (tid) { viewTaskDetail(tid); closeTaskMenu(); },
  'fb.openContext':   function (tid) { openContextView(tid); closeTaskMenu(); },
  'fb.openScaleup':   function (processCode) { closeTaskMenu(); window.openScaleupWithProcess(processCode); },
  'fb.openReportMenu': function (tid) { openTaskReport(tid); closeTaskMenu(); },
  'fb.recordEffectiveness': function (tid) { closeTaskMenu(); recordRecommendationEffectiveness(tid); },
  'fb.saveEffectiveness': function (recommendationId) { saveRecommendationEffectiveness(recommendationId); },
  'fb.archive':       function (tid) { closeTaskMenu(); archiveTask(tid); },
  'fb.startReview':   function (tid) { closeTaskMenu(); startReview(tid); },
  'fb.cloneTask':     function (tid) { cloneTask(tid); closeTaskMenu(); },
  'fb.softArchive':   function (tid, tcode) { closeTaskMenu(); softArchiveTask(tid, tcode); },
  'fb.confirmDelete': function (tid, tcode, taskName) { closeTaskMenu(); confirmDeleteTask(tid, tcode, taskName); },
  'fb.toggleMenu':    function (tid, el, ev) { toggleTaskMenu(tid, ev); },
});
