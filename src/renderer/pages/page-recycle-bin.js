// ============================================================
// 任务回收站 — 依赖: app.js 核心工具函数
// 承载「软归档/移入回收站」的任务（is_archived=1，从活跃列表手动隐藏，可随时恢复）。
// 与「状态归档(结案)」（analysis_tasks_archive 表）是两回事：
//   · 回收站 = 不想要/误建的任务，可恢复到移入前状态，【不】参与 ML 训练；
//   · 状态归档 = 任务生命周期结案，参与 ML 训练。
// 任意状态的任务都可从分析任务中心 / 反馈结果中心移入回收站，恢复后按 pre_archive_status 回原位。
// ============================================================

// 回收站列表过滤状态
var _recycleFilter = { keyword: '', task_type: '', page: 1, pageSize: 20, total: 0 };
var _recycleFilterTimer = null;
var _recycleReadSeq = 0;

async function renderRecycleBin() {
  var el = getPageContentEl();
  if (!el) return;
  // #3：用户手动选过「条/页」后不再被 calcPageSize 覆盖（否则下拉永远失效）
  if (!_recycleFilter._pageSizeManual) _recycleFilter.pageSize = window.calcPageSize ? window.calcPageSize(40, 0) : 16;

  el.innerHTML = '<div class="page-container flex-col h-full">' +
    '<div class="data-panel flex-1 flex flex-col overflow-hidden">' +
    '<div class="data-table-wrapper flex-1 overflow-auto" id="recycleBinContent"><div class="loading"><div class="spinner"></div><p>' + t('加载中…') + '</p></div></div>' +
    '</div></div>';
  await _renderRecycleBinList();
}

async function _renderRecycleBinList() {
  var container = document.getElementById('recycleBinContent');
  var actor = currentUserInfo;
  if (!container || !actor || currentPage !== 'page-recycle-bin') return;
  var seq = ++_recycleReadSeq;
  function current() {
    return seq === _recycleReadSeq && actor === currentUserInfo && currentPage === 'page-recycle-bin' &&
      container === document.getElementById('recycleBinContent');
  }

  var page = _recycleFilter.page, limit = _recycleFilter.pageSize;
  var data = null;
  try {
    // 恢复末页最后一条后，只补读一次实际末页；不可用的回执不等于空列表。
    for (var attempt = 0; attempt < 2; attempt++) {
      var offset = (page - 1) * limit;
      var res = await window.api.task.listSoftArchived({
        keyword: _recycleFilter.keyword || undefined,
        task_type: _recycleFilter.task_type || undefined,
        limit: limit, offset: offset,
      });
      if (!current()) return;
      if (!res || res.ok === false || res.success === false || res.errorCode ||
          !Number.isSafeInteger(res.total) || res.total < 0 || !Array.isArray(res.tasks) ||
          res.tasks.length !== Math.min(limit, Math.max(0, res.total - offset)) ||
          res.tasks.some(function (row) { return !row || !Number.isSafeInteger(row.id) || row.id < 1; })) break;
      if (res.total > 0 && offset >= res.total) {
        page = Math.ceil(res.total / limit);
        continue;
      }
      data = res.tasks;
      _recycleFilter.page = res.total === 0 ? 1 : page;
      _recycleFilter.total = res.total;
      break;
    }
  } catch (_error) { /* 下方给出可重试状态，不展示异常原文。 */ }
  if (!current()) return;

  var _rbFilters = [
    '<input class="gw-input" style="width:200px;height:36px;box-sizing:border-box" placeholder="' + escapeHtml(t('搜索任务名/编码...')) + '" ' +
      'id="rbKw" value="' + escapeHtml(_recycleFilter.keyword) + '" ' +
      gwAction.on('input', 'recycle.filterKeywordInput') + ' />',
    '<select class="gw-select" style="width:140px;height:36px;box-sizing:border-box" ' +
      gwAction.on('change', 'recycle.filterTypeChange') + '>' +
      '<option value="">' + t('全部类型') + '</option>' +
      '<option value="target_achievement"' + (_recycleFilter.task_type==='target_achievement'?' selected':'') + '>' + t('目标达成') + '</option>' +
      '<option value="current_optimization"' + (_recycleFilter.task_type==='current_optimization'?' selected':'') + '>' + t('当前优化') + '</option>' +
      '<option value="raw_material_reverse"' + (_recycleFilter.task_type==='raw_material_reverse'?' selected':'') + '>' + t('原料反推') + '</option>' +
      '<option value="process_reverse"' + (_recycleFilter.task_type==='process_reverse'?' selected':'') + '>' + t('工艺反推') + '</option>' +
      '<option value="review_diagnosis"' + (_recycleFilter.task_type==='review_diagnosis'?' selected':'') + '>' + t('复盘诊断') + '</option>' +
    '</select>',
    '<button class="gw-btn-outline" style="height:36px;box-sizing:border-box;padding:0 14px;font-size:calc(12px * var(--font-scale))" ' + gwAction('recycle.resetFilter') + '>' + t('重置') + '</button>'
  ];
  // Z1 界面普查：工具栏外无内边距，右侧「共 N 条」贴边被截（任务中心 / 反馈页均有这层）
  var html = '<div style="padding:14px 16px 0">' + gwToolbar({ filters: _rbFilters, count: data ? _recycleFilter.total : null }) + '</div>';

  if (!data) {
    html += gwEmpty({ icon: 'info', title: t('回收站读取失败'),
      action: '<button class="gw-btn-outline" ' + gwAction('recycle.retry') + '>' + t('重试') + '</button>' });
  } else if (!data.length && (_recycleFilter.keyword || _recycleFilter.task_type)) {
    html += gwEmpty({ icon: 'info', title: t('暂无匹配的分析任务'),
      action: '<button class="gw-btn-outline" ' + gwAction('recycle.resetFilter') + '>' + t('清除筛选') + '</button>' });
  } else if (data.length === 0) {
    html += gwEmpty({ icon: 'trash', title: t('回收站为空'), desc: t('在任务列表「⋯」菜单中点击「移入回收站」可将任务隐藏至此处，随时可恢复') });
  } else {
    html += '<table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>' + t('任务编码') + '</th><th>' + t('任务名称') + '</th><th>' + t('类型') + '</th><th>' + t('移入前状态') + '</th><th>' + t('创建人') + '</th><th>' + t('移入时间') + '</th><th>' + t('操作') + '</th>' +
      '</tr></thead><tbody>';
    data.forEach(function(t) {
      var preStatus = t.pre_archive_status || t.task_status || '';
      var preLabel = window.t(taskStatusLabels[preStatus] || preStatus);
      var preTag = taskStatusTags[preStatus] || 'tag-draft';
      var typeLabel = window.t(taskTypeLabels[t.task_type] || t.task_type);
      html += '<tr>' +
        '<td class="mono text-xs">' + escapeHtml(t.task_code) + '</td>' +
        '<td>' + escapeHtml(t.task_name) + '</td>' +
        '<td><span class="tag tag-ready">' + escapeHtml(typeLabel) + '</span></td>' +
        '<td><span class="tag ' + preTag + '">' + escapeHtml(preLabel) + '</span></td>' +
        '<td>' + escapeHtml(t.creator_name || '') + '</td>' +
        '<td class="mono text-xs">' + formatUtcDate(t.archived_at || t.updated_at) + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('recycle.restore', t.id, t.task_code) + '>' + window.t('恢复') + '</button> ' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('recycle.viewDetail', t.id) + ' style="margin-left:4px">' + window.t('详情') + '</button> ' +
          '<button class="btn btn-danger btn-sm" style="margin-left:4px" ' +
            gwAction('recycle.confirmDelete', t.id, t.task_code, t.task_name) + '>' + window.t('删除') + '</button>' +
        '</td></tr>';
    });
    html += '</tbody></table>';

    var totalPages = Math.max(1, Math.ceil(_recycleFilter.total / _recycleFilter.pageSize));
    html += '<div class="pagination p-4 border-t" style="justify-content:flex-end">' +
      '<span class="text-sm text-gray-400">' + t('第 {p} / {n} 页', { p: _recycleFilter.page, n: totalPages }) + '</span>' +
      '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_recycleFilter.page <= 1 ? 'disabled' : gwAction('recycle.pagePrev')) + '>' + t('上一页') + '</button>' +
      '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_recycleFilter.page >= totalPages ? 'disabled' : gwAction('recycle.pageNext')) + '>' + t('下一页') + '</button>' +
      '<select class="gw-select" style="width:96px;height:34px;font-size:calc(11px * var(--font-scale))" ' + gwAction.on('change', 'recycle.pageSizeChange') + '>' +
        [10, 20, 50].map(function(n) { return '<option value="' + n + '"' + (_recycleFilter.pageSize===n?' selected':'') + '>' + t('{n} 条/页', { n: n }) + '</option>'; }).join('') +
      '</select>' +
    '</div>';
  }

  container.innerHTML = html;
}

window.renderRecycleBin = renderRecycleBin;
window._renderRecycleBinList = _renderRecycleBinList;

// B4: 状态记忆
window['getPageState_page-recycle-bin'] = function() {
  return { keyword: _recycleFilter.keyword, task_type: _recycleFilter.task_type, page: _recycleFilter.page, pageSize: _recycleFilter.pageSize };
};
window['applyPageState_page-recycle-bin'] = function(s) {
  if (!s) return;
  if (s.keyword) _recycleFilter.keyword = s.keyword;
  if (s.task_type) _recycleFilter.task_type = s.task_type;
  if (s.page > 1) _recycleFilter.page = s.page;
  if (s.pageSize) _recycleFilter.pageSize = s.pageSize;
  _renderRecycleBinList();
};

// 过滤栏关键词输入防抖 handler 独立成具名函数（原 oninput 内联行为原样保留：
// 300ms 防抖 + 回填 keyword + page 归零 + 重渲染 + 光标复位）。
function _recycleFilterKeywordInputHandler() {
  clearTimeout(_recycleFilterTimer);
  _recycleFilterTimer = setTimeout(function () {
    _recycleFilter.keyword = document.getElementById('rbKw').value;
    _recycleFilter.page = 1;
    Promise.resolve(_renderRecycleBinList()).then(function () {
      var e = document.getElementById('rbKw');
      if (e) { e.focus(); e.setSelectionRange(e.value.length, e.value.length); }
    });
  }, 300);
}

// ── P1-4 事件委托注册（只在模块加载时执行一次）───────────────────────────────
gwRegisterActions({
  'recycle.retry': _renderRecycleBinList,
  'recycle.filterKeywordInput': _recycleFilterKeywordInputHandler,
  'recycle.filterTypeChange': function (el) {
    _recycleFilter.task_type = el.value; _recycleFilter.page = 1; _renderRecycleBinList();
  },
  'recycle.resetFilter': function () {
    _recycleFilter = { keyword: '', task_type: '', page: 1, pageSize: 20, total: 0 };
    return _renderRecycleBinList();
  },
  'recycle.restore': function (id, taskCode) { restoreArchivedTask(id, taskCode); },
  'recycle.viewDetail': function (id) { viewTaskDetail(id); },
  'recycle.confirmDelete': function (id, taskCode, taskName) { confirmDeleteTask(id, taskCode, taskName); },
  'recycle.pagePrev': function () { _recycleFilter.page--; _renderRecycleBinList(); },
  'recycle.pageNext': function () { _recycleFilter.page++; _renderRecycleBinList(); },
  'recycle.pageSizeChange': function (el) {
    _recycleFilter.pageSize = parseInt(el.value); _recycleFilter._pageSizeManual = true; _recycleFilter.page = 1; _renderRecycleBinList();
  },
});
