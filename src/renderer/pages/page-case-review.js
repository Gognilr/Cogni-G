// ============================================================
// 案例复盘中心 — 依赖: app.js 核心工具函数
// ============================================================

// 问题3：案例复盘分页
var _casePage = 1;
var _casePageSize = 20;
var _caseKeyword = '';
var _caseFilterTimer = null;
var _caseGoldenSort = 'score_desc';
var _caseGoldenMinScore = '';
var _caseGoldenBookId = '';
var _caseV5Token = { trace: null, sop: null };
var _caseTraceKind = 'production';
var _caseTraceCode = '';
var _caseTraceCodes = [];
var _caseTraceCodesLoading = false;
var _caseTraceTree = null;
var _caseSopRows = [];

function _caseUnwrap(res) {
  if (res && typeof res === 'object' && 'ok' in res) return res.ok ? (res.data != null ? res.data : true) : null;
  return res;
}

async function _caseRequestAdminKnowledgeToken(reason) {
  if (!currentUserInfo || currentUserInfo.role !== 'admin') {
    showToast(t('此操作仅限管理员'), 'error');
    return null;
  }
  return requestCapabilityToken('rule:deleteExpertExperience', reason);
}

function _caseKnowledgeWriteFailed(res, prefix) {
  if (!res || res.ok !== false) return false;
  showToast(prefix + gwApiErr(res, t('未知错误')), 'error');
  return true;
}

// _caseNum → 已下沉为 gwParseNum（ui-components.js R2）
var _caseNum = gwParseNum;

function _caseFmtMoney(v, currency) {
  var n = gwParseNum(v);
  if (n === null) return '-';
  return escapeHtml((currency || 'CNY') + ' ' + n.toLocaleString(undefined, { maximumFractionDigits: 2 }));
}

function _caseFmtScore(v) {
  var n = _caseNum(v);
  if (n === null) return '-';
  return escapeHtml(n.toFixed(2));
}

function _caseSortGoldenRows(rows) {
  rows.sort(function(a, b) {
    var aEligible = a && a.formal_eligible !== false;
    var bEligible = b && b.formal_eligible !== false;
    if (aEligible !== bEligible) return aEligible ? -1 : 1;
    function val(row, key, fallback) {
      var n = _caseNum(row[key]);
      return n === null ? fallback : n;
    }
    if (_caseGoldenSort === 'margin_desc') return val(b, 'gross_margin', -Infinity) - val(a, 'gross_margin', -Infinity);
    if (_caseGoldenSort === 'unit_raw_asc') return val(a, 'unit_raw_cost', Infinity) - val(b, 'unit_raw_cost', Infinity);
    if (_caseGoldenSort === 'unit_energy_asc') return val(a, 'unit_energy_cost', Infinity) - val(b, 'unit_energy_cost', Infinity);
    return val(b, 'economic_score', -Infinity) - val(a, 'economic_score', -Infinity);
  });
  return rows;
}

function _renderGoldenEconPanel(goldenRows, econBooks) {
  var rows = Array.isArray(goldenRows) ? goldenRows.slice() : [];
  var minScore = _caseNum(_caseGoldenMinScore);
  if (minScore !== null) {
    rows = rows.filter(function(row) {
      var score = _caseNum(row.economic_score);
      return score !== null && score >= minScore;
    });
  }
  _caseSortGoldenRows(rows);

  var bookOptions = '<option value="">' + t('当前激活账套') + '</option>';
  (econBooks || []).forEach(function(book) {
    var id = String(book.id);
    bookOptions += '<option value="' + escapeHtml(id) + '"' + (_caseGoldenBookId === id ? ' selected' : '') + '>' +
      escapeHtml((book.name || ('#' + id)) + (book.is_active ? ' · ' + t('当前') : '')) +
      '</option>';
  });

  var html = '<div class="gw-card" style="flex:0 0 auto;overflow:hidden">' +
    '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
      '<div style="font-weight:700">' + escapeHtml(t('黄金批次经济')) + '</div>' +
      '<select class="gw-select" style="min-width:180px;flex:1" ' + gwAction.on('change', 'case.goldenSetBook') + '>' + bookOptions + '</select>' +
      '<select class="gw-select" style="min-width:190px;flex:1" ' + gwAction.on('change', 'case.goldenSetSort') + '>' +
        '<option value="score_desc"' + (_caseGoldenSort === 'score_desc' ? ' selected' : '') + '>' + t('经济评分高到低') + '</option>' +
        '<option value="margin_desc"' + (_caseGoldenSort === 'margin_desc' ? ' selected' : '') + '>' + t('毛利高到低') + '</option>' +
        '<option value="unit_raw_asc"' + (_caseGoldenSort === 'unit_raw_asc' ? ' selected' : '') + '>' + t('单位原料成本低到高') + '</option>' +
        '<option value="unit_energy_asc"' + (_caseGoldenSort === 'unit_energy_asc' ? ' selected' : '') + '>' + t('单位能耗成本低到高') + '</option>' +
      '</select>' +
      '<input class="gw-input" style="width:120px" type="number" step="0.01" placeholder="' + escapeHtml(t('最低评分')) + '" value="' + escapeHtml(_caseGoldenMinScore) + '" ' + gwAction.on('change', 'case.goldenSetMinScore') + '>' +
      '<button class="gw-btn-outline" ' + gwAction('case.goldenRefresh') + '>' + icon('refresh-cw', { size: 14 }) + ' ' + t('刷新经济列') + '</button>' +
      '<span style="flex:1"></span>' +
      '<span class="gw-tag">' + escapeHtml(t('经济值动态计算，不写入黄金批次表')) + '</span>' +
    '</div>';

  if (rows.length === 0) {
    html += '<div style="padding:14px">' + gwEmpty({
      icon: 'star',
      title: t('暂无黄金批次经济数据'),
      desc: t('在反馈结果中心将完成任务设为黄金批次后，这里会按当前账套动态计算经济指标')
    }) + '</div>';
  } else {
    html += '<div class="table-wrapper" style="max-height:260px;overflow:auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>' + t('任务编码') + '</th><th>' + t('标签') + '</th><th class="col-num">' + t('毛利') + '</th><th class="col-num">' + t('单位原料成本') + '</th>' +
      '<th class="col-num">' + t('单位能耗成本') + '</th><th class="col-num">' + t('经济评分') + '</th><th>' + t('账套') + '</th><th>' + t('提示') + '</th><th>' + t('操作') + '</th>' +
    '</tr></thead><tbody>';
    rows.forEach(function(row) {
      var warnings = Array.isArray(row.warnings) ? row.warnings : [];
      var formalEligible = row.formal_eligible !== false;
      var formalHint = formalEligible ? '' : '<span class="gw-tag tag-warning" style="margin-left:6px">' + escapeHtml(t('草稿，不参与经济比较')) + '</span>';
      html += '<tr>' +
        '<td class="mono text-xs">' + escapeHtml(row.task_code || ('#' + row.task_id)) + '</td>' +
        '<td>' + escapeHtml(row.label || row.task_name || '-') + formalHint + '</td>' +
        '<td class="mono-num">' + (formalEligible ? _caseFmtMoney(row.gross_margin, row.currency) : '-') + '</td>' +
        '<td class="mono-num">' + _caseFmtMoney(row.unit_raw_cost, row.currency) + '</td>' +
        '<td class="mono-num">' + _caseFmtMoney(row.unit_energy_cost, row.currency) + '</td>' +
        '<td class="mono-num">' + _caseFmtScore(row.economic_score) + '</td>' +
        '<td class="mono">' + (row.book_id ? ('#' + parseInt(String(row.book_id), 10)) : '-') + '</td>' +
        '<td>' + (warnings.length ? '<span class="gw-tag tag-warning gw-overflow-cell" tabindex="0" title="' + escapeHtml(warnings.join('；')) + '">' + icon('alert-triangle', { size: 12 }) + ' ' + escapeHtml(warnings.slice(0, 2).join('；')) + '</span>' : '<span class="text-gray-500">' + t('无') + '</span>') + '</td>' +
        '<td>' +
          (!formalEligible ? '<div role="status" style="font-size:calc(11px * var(--font-scale));color:var(--warning,var(--color-legacy-d97706));margin-bottom:4px">' + escapeHtml(t('经济输入不完整，补齐该任务的经济数据后才能生成 SOP。')) + '</div>' : '') +
          '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))"' + (formalEligible ? '' : ' disabled title="' + escapeHtml(t('请先完善经济输入后再以该批次生成 SOP')) + '"') + ' ' + gwAction('case.generateSop', parseInt(String(row.task_id), 10)) + '>' + icon('file-text', { size: 12 }) + ' ' + t('生成 SOP') + '</button>' +
          (window._sandboxActive && row.task_id ? ' <button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + gwAction('case.trainingStart', 0, parseInt(String(row.task_id), 10)) + '>' + icon('play', { size: 12 }) + ' ' + t('进入沙盘') + '</button>' : '') +
        '</td>' +
      '</tr>';
    });
    html += '</tbody></table></div>';
    html += '<div style="padding:8px 14px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
      escapeHtml(t('本结果为工艺优化边际测算，不替代 ERP/财务正式利润核算')) +
    '</div>';
  }
  html += '</div>';
  return html;
}

async function renderCaseReview() {
  // 动态计算：让内容行填满可视区域
  _casePageSize = window.calcPageSize ? window.calcPageSize(40, 0) : 16;
  var el = getPageContentEl();
  if (!el) return;

  // ── 工艺名映射（process_code → process_name），容错空映射 ──
  var _processMap = {};
  try {
    var _pr = await window.api.graph.listProcesses();
    var _procs = (_pr && _pr.ok && Array.isArray(_pr.data)) ? _pr.data : (Array.isArray(_pr) ? _pr : []);
    _procs.forEach(function(p) { if (p.process_code) _processMap[p.process_code] = p.process_name || p.process_code; });
  } catch (e) { /* 工艺列表加载失败，工艺列显示 process_code */ }

  // ── 任务 process_code 映射（taskId → process_code），供案例关联任务查工艺 ──
  var _taskProcessMap = {};
  try {
    var _tr = await window.api.task.list({ limit: 9999 });
    var _tlist = (_tr && _tr.tasks) ? _tr.tasks : (Array.isArray(_tr) ? _tr : []);
    _tlist.forEach(function(tk) { if (tk.id && tk.process_code) _taskProcessMap[tk.id] = tk.process_code; });
  } catch (e) { /* 任务列表加载失败，工艺列显示 — */ }

  if (!el.querySelector('.toolbar')) showSkeleton(el, 4);
  var cases = [];
  try { cases = await window.api.rule.listCaseReviews(); } catch (e) { /* ignore */ }
  var goldenRows = [];
  var econBooks = [];
  // E2/T2-2：经济模块已下线（默认关）时黄金批次经济面板整块不渲染，不只是空数据态
  var _econModuleOn = (typeof window.moduleEnabled !== 'function') || window.moduleEnabled('economics');
  if (_econModuleOn) {
    try {
      var selectedBookId = _caseGoldenBookId ? parseInt(String(_caseGoldenBookId), 10) : undefined;
      goldenRows = _caseUnwrap(await window.api.econ.goldenEconRows(isFinite(selectedBookId) ? selectedBookId : undefined)) || [];
    } catch (e) { goldenRows = []; }
    try { econBooks = _caseUnwrap(await window.api.econ.listBooks()) || []; } catch (e) { econBooks = []; }
  }

  // 关键字过滤（前端；listCaseReviews 全量加载）
  var filteredCases = _caseKeyword
    ? cases.filter(function(c) {
        var kw = _caseKeyword.toLowerCase();
        return (c.case_name || '').toLowerCase().indexOf(kw) >= 0 ||
               (c.case_code || '').toLowerCase().indexOf(kw) >= 0;
      })
    : cases;

  // 分页
  var caseTotalPages = Math.max(1, Math.ceil(filteredCases.length / _casePageSize));
  if (_casePage > caseTotalPages) _casePage = 1;
  var caseOffset = (_casePage - 1) * _casePageSize;
  var casesPage = filteredCases.slice(caseOffset, caseOffset + _casePageSize);
  var html = '<div class="page-container flex-col h-full" style="gap:12px">' +
    (_econModuleOn ? _renderGoldenEconPanel(goldenRows, econBooks) : '') +
    _renderV5CaseToolsPanel() +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' +
    '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">' +
      '<input id="caseKeywordInput" class="gw-input" style="width:200px" placeholder="' + escapeHtml(t('搜索案例名称/编码…')) + '" value="' + escapeHtml(_caseKeyword) + '" ' +
        gwAction.on('input', 'case.keywordInput') + '>' +
      '<button class="gw-btn primary" ' + gwAction('case.showCreateCaseFromTaskModal') + '>+ ' + t('从任务创建') + '</button>' +
    '</div>';
  if (filteredCases.length === 0) {
    var emptyTitle = (cases.length > 0 && _caseKeyword) ? t('无匹配案例，请调整搜索关键字') : t('暂无案例复盘');
    html += '<div class="table-wrapper flex-1 overflow-auto">' + gwEmpty({ icon: 'chart', title: emptyTitle }) + '</div>';
  } else {
    html += '<div class="table-wrapper flex-1 overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr><th>' + t('案例编码') + '</th><th>' + t('案例名称') + '</th><th>' + t('类型') + '</th><th>' + t('所属工艺') + '</th><th>' + t('黄金案例') + '</th><th>' + t('状态') + '</th><th>' + t('结果摘要') + '</th><th>' + t('操作') + '</th></tr></thead><tbody>';
    casesPage.forEach(function(c) {
      var disabled = (c.enabled === 0 || c.enabled === false);
      var _cProcCode = _taskProcessMap[c.linked_task_id] || '';
      html += '<tr' + (disabled ? ' style="opacity:0.5"' : '') + '>' +
        '<td class="mono text-xs">' + escapeHtml(c.case_code) + '</td>' +
        '<td>' + escapeHtml(c.case_name) + (disabled ? ' <span class="gw-tag" style="background:rgba(148,163,184,0.15);color:var(--text-muted)">' + t('已停用') + '</span>' : '') + '</td>' +
        '<td><span class="gw-tag tag-calling">' + escapeHtml(t(caseTypeLabels[c.case_type] || c.case_type)) + '</span></td>' +
        '<td>' + escapeHtml(_processMap[_cProcCode] || _cProcCode || '—') + '</td>' +
        '<td>' + (c.golden_flag ? '<span class="gw-tag tag-warning">' + t('黄金') + '</span>' : '<span class="text-gray-500">-</span>') + '</td>' +
        '<td><span class="tag ' + (disabled ? 'tag-draft' : 'tag-success') + '">' + (disabled ? t('禁用') : t('启用')) + '</span></td>' +
        '<td style="max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(c.result_summary) + '</td>' +
        '<td style="white-space:nowrap"><button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + gwAction('case.viewCaseDetail', c.id) + '>' + t('详情') + '</button>' +
          (!c.golden_flag ? ' <button class="gw-btn" style="padding:4px 10px;font-size:calc(12px * var(--font-scale));background:rgba(245,158,11,0.15);color:var(--color-legacy-fbbf24);border:1px solid rgba(245,158,11,0.3)" ' + gwAction('case.markGolden', c.id) + '>' + t('标为黄金') + '</button>' : ' <button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + gwAction('case.cancelGolden', c.id) + '>' + t('取消黄金') + '</button>') +
          ' <button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + gwAction('case.toggleCaseEnabled', c.id, disabled) + '>' + (disabled ? t('启用') : t('停用')) + '</button>' +
          (window._sandboxActive && c.linked_task_id ? ' <button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + gwAction('case.trainingStart', parseInt(String(c.id), 10), parseInt(String(c.linked_task_id), 10)) + '>' + icon('play', { size: 12 }) + ' ' + t('进入沙盘') + '</button>' : '') +
          ' <button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale));color:var(--danger);border-color:rgba(239,68,68,0.4)" ' + gwAction('case.deleteCaseReview', c.id) + '>' + t('删除') + '</button>' +
        '</td>' +
      '</tr>';
    });
    html += '</tbody></table></div>';
    // 分页控件
    {
      html += '<div class="pagination p-4 border-t" style="display:flex;justify-content:flex-end;align-items:center;gap:8px">' +
        '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('第 {p} / {n} 页，共 {total} 条', { p: _casePage, n: caseTotalPages, total: cases.length }) + '</span>' +
        '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_casePage <= 1 ? 'disabled' : gwAction('case.pagePrev')) + '>' + t('上一页') + '</button>' +
        '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_casePage >= caseTotalPages ? 'disabled' : gwAction('case.pageNext')) + '>' + t('下一页') + '</button>' +
      '</div>';
    }
  }
  html += '</div></div>';
  el.innerHTML = html;
  _caseLoadSops();
  _caseLoadTraceCodes();
}

function _renderV5CaseToolsPanel() {
  return '<div class="gw-card" style="padding:12px;flex:0 0 auto">' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
      '<div>' +
        '<div style="font-weight:700;margin-bottom:8px">' + t('批次谱系') + '</div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">' +
          '<select class="gw-select" style="width:130px" ' + gwAction.on('change', 'case.setTraceKind') + '>' +
            '<option value="production"' + (_caseTraceKind === 'production' ? ' selected' : '') + '>' + t('生产批次') + '</option>' +
            '<option value="material"' + (_caseTraceKind === 'material' ? ' selected' : '') + '>' + t('原料批次') + '</option>' +
            '<option value="product"' + (_caseTraceKind === 'product' ? ' selected' : '') + '>' + t('产品批次') + '</option>' +
          '</select>' +
          '<span id="caseTraceCodeBox">' + _renderTraceCodeSelect() + '</span>' +
          '<button class="gw-btn" ' + gwAction('case.trace', 'down') + '>' + t('向下追溯') + '</button>' +
          '<button class="gw-btn" ' + gwAction('case.trace', 'up') + '>' + t('向上追溯') + '</button>' +
          '<button class="gw-btn" ' + gwAction('case.seedGenealogy') + '>' + t('回填任务批次边') + '</button>' +
        '</div>' +
        '<div id="caseTraceTree" style="font-size:calc(12px * var(--font-scale));max-height:180px;overflow:auto">' + (_caseTraceTree ? _renderTraceNode(_caseTraceTree) : '<span style="color:var(--text-muted)">' + t('选择批次码后查看上下游关系') + '</span>') + '</div>' +
      '</div>' +
      '<div>' +
        '<div style="font-weight:700;margin-bottom:8px">' + t('SOP 文档') + '</div>' +
        '<div id="caseSopList" style="font-size:calc(12px * var(--font-scale));max-height:220px;overflow:auto">' + _renderSopList() + '</div>' +
      '</div>' +
    '</div>' +
  '</div>';
}

// B3：批次码改为「从库里已有的批次中选择」，不再手输。手输的失败态（打错一个字符）与
// 「这个批次真的没有上下游」在界面上完全同形，用户无从分辨，这正是问题 6 的第二半。
// 选项来自 trace:listBatchCodes；尚未成边的批次也列出（标注「未成边」），否则新库里
// 选择器恒空，「回填任务批次边」也就无从下手。
function _renderTraceCodeSelect() {
  if (_caseTraceCodesLoading) {
    return '<select class="gw-select" style="width:220px" disabled><option>' + t('加载批次…') + '</option></select>';
  }
  if (!_caseTraceCodes.length) {
    return '<select class="gw-select" style="width:220px" disabled><option>' + t('该种类下暂无批次') + '</option></select>';
  }
  return '<select id="caseTraceCode" class="gw-select" style="width:220px" ' + gwAction.on('change', 'case.setTraceCode') + '>' +
    '<option value=""' + (_caseTraceCode ? '' : ' selected') + '>' + t('请选择批次码') + '</option>' +
    _caseTraceCodes.map(function (row) {
      var suffix = row.edge_count > 0 ? '' : '（' + t('未成边') + '）';
      return '<option value="' + escapeHtml(row.code) + '"' + (row.code === _caseTraceCode ? ' selected' : '') + '>' + escapeHtml(row.code) + suffix + '</option>';
    }).join('') +
  '</select>';
}

async function _caseLoadTraceCodes() {
  _caseTraceCodesLoading = true;
  var box = document.getElementById('caseTraceCodeBox');
  if (box) box.innerHTML = _renderTraceCodeSelect();
  var r = await window.api.trace.listCodes(_caseTraceKind);
  _caseTraceCodesLoading = false;
  if (!r || !r.ok) {
    _caseTraceCodes = [];
    showToast(gwApiErr(r, t('批次列表加载失败')), 'error');
  } else {
    _caseTraceCodes = Array.isArray(r.data) ? r.data : [];
  }
  // 换了种类之后旧选中的码通常已不在候选里，必须清掉，否则按钮会拿着一个界面上看不见的值去追溯。
  if (!_caseTraceCodes.some(function (row) { return row.code === _caseTraceCode; })) _caseTraceCode = '';
  box = document.getElementById('caseTraceCodeBox');
  if (box) box.innerHTML = _renderTraceCodeSelect();
}

function _renderTraceNode(node) {
  if (!node) return '';
  var tasks = (node.tasks || []).map(function(tk) { return '<span class="gw-tag tag-calling mono-num">' + escapeHtml(tk.task_code || ('#' + tk.id)) + '</span>'; }).join(' ');
  var children = (node.children || []).map(function(c) { return _renderTraceNode(c); }).join('');
  return '<div style="margin-left:' + (parseInt(String(node.depth || 0), 10) * 14) + 'px;padding:4px 0;border-left:1px solid var(--border)">' +
    '<span class="gw-tag">' + escapeHtml(node.kind) + '</span> <span class="mono-num">' + escapeHtml(node.code) + '</span> ' + tasks +
    children +
  '</div>';
}

function _renderSopList() {
  if (!_caseSopRows.length) return '<span style="color:var(--text-muted)">' + t('暂无 SOP 文档') + '</span>';
  return '<table class="gw-table w-full text-left"><thead><tr><th>' + t('标题') + '</th><th>' + t('状态') + '</th><th>' + t('复核类型') + '</th><th>' + t('版本') + '</th><th>' + t('操作') + '</th></tr></thead><tbody>' +
    _caseSopRows.map(function(s) {
      var reviewLabel = s.status === 'issued' ? (s.review_mode === 'independent_review' ? t('独立复核') : t('专家自复核')) : t('待签发');
      return '<tr><td>' + escapeHtml(s.title) + '</td><td><span class="gw-tag ' + (s.status === 'issued' ? 'success' : 'info') + '">' + escapeHtml(s.status === 'issued' ? t('已签发') : t('草稿')) + '</span></td>' +
        '<td>' + escapeHtml(reviewLabel) + '</td><td class="mono">' + escapeHtml(s.version) + '</td><td style="white-space:nowrap">' +
        '<button class="gw-btn" data-case-sop-action="export" data-sop-id="' + parseInt(String(s.id), 10) + '">' + t('导出 Word') + '</button> ' +
        (s.status === 'draft' ? '<button class="gw-btn" data-case-sop-action="issue" data-sop-id="' + parseInt(String(s.id), 10) + '">' + t('签发') + '</button> ' : '') +
        (s.status === 'issued' ? '<button class="gw-btn" data-case-sop-action="revision" data-sop-id="' + parseInt(String(s.id), 10) + '">' + t('创建修订版本') + '</button> ' : '') +
        '<button class="gw-btn" data-case-sop-action="envelope" data-sop-id="' + parseInt(String(s.id), 10) + '">' + t('包络带') + '</button>' +
        '</td></tr>' +
        '<tr id="sopEnvRow-' + s.id + '" style="display:none"><td colspan="5" style="padding:0"><div id="sopEnvBody-' + s.id + '" style="padding:8px 12px;background:var(--surface-hover)"></div></td></tr>';
    }).join('') + '</tbody></table>';
}

async function _caseRequestToken(op, reason) {
  var key = op === 'trace.edit' ? 'trace' : 'sop';
  if (_caseV5Token[key]) return _caseV5Token[key];
  var token = await requestCapabilityToken(op, reason);
  if (token) _caseV5Token[key] = token;
  return token;
}

window.caseTrace = async function(direction) {
  var picker = document.getElementById('caseTraceCode');
  if (picker) _caseTraceCode = String(picker.value || '').trim();
  if (!_caseTraceCode) { showToast(t('请先选择批次码'), 'error'); return; }
  var r = direction === 'up' ? await window.api.trace.up(_caseTraceKind, _caseTraceCode) : await window.api.trace.down(_caseTraceKind, _caseTraceCode);
  if (!r || !r.ok) { showToast(gwApiErr(r, t('追溯失败')), 'error'); return; }
  _caseTraceTree = r.data;
  var el = document.getElementById('caseTraceTree');
  if (el) el.innerHTML = _renderTraceNode(_caseTraceTree);
};

window.caseSeedGenealogy = async function() {
  var token = await _caseRequestToken('trace.edit', t('批次谱系回填会写入批次关系表，请输入密码确认'));
  if (!token) return;
  var r = await window.api.trace.seedAll(token);
  if (!r || !r.ok) { showToast(gwApiErr(r, t('批次边回填失败')), 'error'); return; }
  showToast(t('批次边回填完成：新增 {n} 条', { n: r.data.inserted }), 'success');
  _caseLoadTraceCodes();
};

async function _caseLoadSops() {
  if (!window.api.sop) return;
  var r = await window.api.sop.list();
  _caseSopRows = (r && r.ok && Array.isArray(r.data)) ? r.data : [];
  var el = document.getElementById('caseSopList');
  if (el) el.innerHTML = _renderSopList();
}

window.caseGenerateSop = async function(taskId) {
  try {
    var econRes = _caseUnwrap(await window.api.econ.calcTask(parseInt(String(taskId), 10)));
    if (!econRes || econRes.status !== 'complete') {
      showToast(t('经济输入不完整，不能以该批次生成 SOP'), 'error');
      return;
    }
  } catch (e) {
    showToast(t('无法核验该批次的经济输入，已阻止生成 SOP'), 'error');
    return;
  }
  var token = await _caseRequestToken('sop.edit', t('生成 SOP 会写入 SOP 文档表，请输入密码确认'));
  if (!token) return;
  var r = await window.api.sop.generate(parseInt(String(taskId), 10), token);
  if (!r || !r.ok) { showToast(gwApiErr(r, t('SOP 生成失败')), 'error'); return; }
  showToast(t('SOP 草稿已生成'), 'success');
  _caseLoadSops();
};

window.caseExportSop = async function(id) {
  var r = await window.api.sop.reportHtml(parseInt(String(id), 10), (typeof currentLang !== 'undefined' ? currentLang : 'zh'));
  if (!r || !r.ok) { showToast(gwApiErr(r, t('SOP 报告生成失败')), 'error'); return; }
  var out = await window.api.report.exportDocRegistered(r.data, 'SOP_' + id, { entity_type: 'sop_document', entity_id: parseInt(String(id), 10), report_type: 'sop_document' }, (typeof currentLang !== 'undefined' ? currentLang : 'zh'));
  if (out && out.ok === false) showToast(gwApiErr(out, t('导出失败')), 'error');
  else showToast(t('SOP 已导出'), 'success');
};

window.caseIssueSop = async function(id) {
  var token = await _caseRequestToken('sop.edit', t('签发 SOP 后不可修改，请输入密码确认'));
  if (!token) return;
  var r = await window.api.sop.issue(parseInt(String(id), 10), token);
  if (!r || !r.ok) { showToast(gwApiErr(r, t('SOP 签发失败')), 'error'); return; }
  showToast(t('SOP 已签发'), 'success');
  _caseLoadSops();
};

// R4：已签发 SOP 只读；编辑必须先派生新的草稿修订，绝不原地覆盖签发事实。
window.caseCreateSopRevision = async function(id) {
  var token = await _caseRequestToken('sop.edit', t('创建 SOP 修订版本会派生新的草稿，请输入密码确认'));
  if (!token) return;
  var r = await window.api.sop.createRevision(parseInt(String(id), 10), token);
  if (!r || !r.ok) { showToast(gwApiErr(r, t('创建 SOP 修订版本失败')), 'error'); return; }
  showToast(t('已创建 SOP 修订草稿，原签发版本保持只读'), 'success');
  _caseLoadSops();
};

// G3：SOP 列表是高风险签发/修订入口，改由固定 data-action 委托；业务 id 仅作为数值 data 属性读取。
if (!window.__caseSopDelegationBound) {
  window.__caseSopDelegationBound = true;
  document.addEventListener('click', function(event) {
    var target = event.target && event.target.closest ? event.target.closest('[data-case-sop-action]') : null;
    if (!target) return;
    var id = parseInt(String(target.getAttribute('data-sop-id') || ''), 10);
    if (!Number.isFinite(id) || id <= 0) return;
    var action = target.getAttribute('data-case-sop-action');
    if (action === 'export') window.caseExportSop(id);
    else if (action === 'issue') window.caseIssueSop(id);
    else if (action === 'revision') window.caseCreateSopRevision(id);
    else if (action === 'envelope') window.caseSopToggleEnvelope(id);
  });
}

// ── R1-① SOP 操作包络带展开（V5.1）────────────────────────────────────────────
window.caseSopToggleEnvelope = async function(id) {
  var row = document.getElementById('sopEnvRow-' + id);
  var body = document.getElementById('sopEnvBody-' + id);
  if (!row || !body) return;
  if (row.style.display !== 'none') { row.style.display = 'none'; return; }
  body.innerHTML = '<span style="color:var(--text-muted)">' + t('加载中…') + '</span>';
  row.style.display = '';
  try {
    var r = await window.api.sop.get(parseInt(String(id), 10));
    if (!r || !r.ok || !r.data) { body.innerHTML = '<span style="color:var(--danger)">' + t('加载失败') + '</span>'; return; }
    var content;
    try { content = typeof r.data.content_json === 'string' ? JSON.parse(r.data.content_json) : (r.data.content_json || {}); } catch (e) { content = {}; }
    body.innerHTML = _renderSopEnvelope(content);
  } catch (e) { body.innerHTML = '<span style="color:var(--danger)">' + t('加载失败') + '</span>'; }
};

function _renderSopEnvelope(content) {
  var sections = Array.isArray(content.sections) ? content.sections : [];
  var hasEnv = false;
  var html = sections.map(function(sec) {
    var rows = (sec.param_rows || []).filter(function(p) { return p.operation_envelope; });
    if (!rows.length) return '';
    hasEnv = true;
    return '<div style="margin-bottom:8px">' +
      '<div style="font-weight:600;font-size:calc(11px * var(--font-scale));margin-bottom:4px">' + escapeHtml(sec.heading) + '</div>' +
      '<table class="gw-table w-full text-left" style="font-size:calc(11px * var(--font-scale))">' +
        '<thead><tr><th>' + t('参数') + '</th><th class="col-num">P10</th><th class="col-num">P90</th><th class="col-num">' + t('取样数') + '</th><th>' + t('来源') + '</th></tr></thead>' +
        '<tbody>' + rows.map(function(p) {
          var e = p.operation_envelope;
          var unitSuffix = p.unit ? ' ' + escapeHtml(p.unit) : '';
          return '<tr>' +
            '<td>' + escapeHtml(p.field_name || p.field_code) + '</td>' +
            '<td class="mono-num">' + (e.p10 != null ? escapeHtml(String(e.p10)) + unitSuffix : '—') + '</td>' +
            '<td class="mono-num">' + (e.p90 != null ? escapeHtml(String(e.p90)) + unitSuffix : '—') + '</td>' +
            '<td class="mono-num">' + escapeHtml(String(e.sample_count || 0)) + '</td>' +
            '<td class="text-xs">' + escapeHtml(e.source || '—') + '</td>' +
          '</tr>';
        }).join('') + '</tbody>' +
      '</table>' +
    '</div>';
  }).join('');
  if (!hasEnv) return '<span style="color:var(--text-muted)">' + t('无包络带数据') + '</span>';
  return '<div style="font-weight:600;font-size:calc(11px * var(--font-scale));margin-bottom:6px">' + t('操作包络带（P10–P90）') + '</div>' + html;
}

// 候选任务缓存：供「预览确认」步骤展示所选任务信息（避免再发一次请求）
var _ccTaskCache = [];

window.showCreateCaseFromTaskModal = async function() {
  var tasks = [];
  try {
    // 问题#4：完成反馈即可复盘——候选任务从「仅复盘完成」放宽到「反馈完成及之后」的全部状态
    var result = await window.api.task.list({ task_statuses: ['feedback_completed', 'reviewing', 'review_completed', 'archived'], limit: 200, offset: 0 });
    tasks = result && result.tasks ? result.tasks : (Array.isArray(result) ? result : []);
  } catch(e) { tasks = []; }
  // 已复盘任务过滤：已经创建过案例复盘的任务（linked_task_id）从候选中剔除，
  // 避免对同一任务重复复盘（修复"复盘完成的任务仍可继续复盘"）。
  try {
    var existingCases = await window.api.rule.listCaseReviews();
    var reviewedIds = {};
    (existingCases || []).forEach(function(c) { if (c.linked_task_id != null) reviewedIds[c.linked_task_id] = true; });
    tasks = tasks.filter(function(t) { return !reviewedIds[t.id]; });
  } catch (e) { /* 列举失败时不过滤，保持可用 */ }
  _ccTaskCache = tasks;
  var taskOpts = tasks.length === 0
    ? '<option value="">' + t('暂无可复盘任务（反馈已完成且尚未复盘）') + '</option>'
    : '<option value="">' + t('请选择任务...') + '</option>' + tasks.map(function(t) {
        return '<option value="' + t.id + '">[' + escapeHtml(t.task_code) + '] ' + escapeHtml(t.task_name) + '（' + escapeHtml(window.t(taskStatusLabels[t.task_status] || t.task_status)) + '）</option>';
      }).join('');
  var body = '<div class="form-group">' +
    '<label class="form-label">' + t('关联任务（完成反馈即可复盘）') + '</label>' +
    '<select class="form-select" id="ccTaskId">' + taskOpts + '</select>' +
  '</div>' +
  (tasks.length === 0 ? '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin-top:8px">' + t('所有已完成反馈的任务均已复盘，或暂无已完成反馈的任务。') + '</p>' : '');
  // 4.2：创建前增加「预览确认」一步，避免选完即建少了一层互动
  var footer = '<button class="btn btn-outline" ' + gwAction('case.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('case.previewCaseFromTask') + (tasks.length === 0 ? ' disabled' : '') + '>' + t('下一步：预览') + '</button>';
  showModal(t('从任务创建案例复盘'), body, footer);
};

// 4.2：第二步——展示将生成的案例复盘概要，确认后再真正创建
window.previewCaseFromTask = function() {
  var sel = document.getElementById('ccTaskId');
  var taskId = sel ? parseInt(sel.value, 10) : 0;
  if (!taskId) { showToast(t('请选择关联任务'), 'error'); return; }
  var task = null;
  for (var i = 0; i < _ccTaskCache.length; i++) { if (_ccTaskCache[i].id === taskId) { task = _ccTaskCache[i]; break; } }
  if (!task) { showToast(t('未找到该任务，请重新选择'), 'error'); return; }
  function row(label, value) {
    return '<div class="detail-item"><div class="label">' + label + '</div><div class="value">' + value + '</div></div>';
  }
  var body = '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:12px">' +
      t('将基于下列任务创建一条案例复盘，请确认：') + '</div>' +
    '<div class="detail-grid">' +
      row(t('任务编码'), escapeHtml(task.task_code)) +
      row(t('任务名称'), escapeHtml(task.task_name)) +
      row(t('任务类型'), escapeHtml(window.t(taskTypeLabels[task.task_type] || task.task_type))) +
      row(t('任务状态'), escapeHtml(window.t(taskStatusLabels[task.task_status] || task.task_status))) +
      row(t('案例名称'), escapeHtml(task.task_name) + ' ' + t('案例')) +
      row(t('案例类型'), t('成功案例') + '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">（' + t('可在创建后于详情中调整') + '）</span>') +
    '</div>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:10px;line-height:1.6">' +
      t('结果摘要将取自任务的目标摘要；创建后可标记黄金案例、补充复盘摘要、或启用/停用/删除。') + '</div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('case.showCreateCaseFromTaskModal') + '>' + t('← 返回') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('case.createCaseFromTask', taskId) + '>' + t('确认创建') + '</button>';
  showModal(t('确认创建案例复盘'), body, footer);
};

window.createCaseFromTask = async function(taskId) {
  taskId = parseInt(taskId, 10);
  if (!taskId) { showToast(t('请选择关联任务'), 'error'); return; }
  try {
    await window.api.rule.createCaseReviewFromTask(taskId);
    closeModal();
    showToast(t('案例复盘创建成功'), 'success');
    renderCaseReview();
  } catch (e) { showToast(t('创建失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.viewCaseDetail = async function(caseId) {
  try {
    var c = await window.api.rule.getCaseReviewDetail(caseId);
    // 元信息紧凑横排（小字号），与专家经验详情 #27 保持一致的规格
    var body = '<div class="detail-meta-row">' +
      '<div class="meta-item"><span class="label">' + t('案例编码') + '</span><span class="value">' + escapeHtml(c.case_code) + '</span></div>' +
      '<div class="meta-item"><span class="label">' + t('案例名称') + '</span><span class="value">' + escapeHtml(c.case_name) + '</span></div>' +
      '<div class="meta-item"><span class="label">' + t('案例类型') + '</span><span class="value">' + escapeHtml(t(caseTypeLabels[c.case_type] || c.case_type)) + '</span></div>' +
      '<div class="meta-item"><span class="label">' + t('黄金案例') + '</span><span class="value">' + (c.golden_flag ? t('是') : t('否')) + '</span></div>' +
      '<div class="meta-item"><span class="label">' + t('关联任务ID') + '</span><span class="value">' + escapeHtml(c.linked_task_id) + '</span></div>' +
      '<div class="meta-item"><span class="label">' + t('已生成经验') + '</span><span class="value">' + (c.generated_experience_flag ? t('是') : t('否')) + '</span></div>' +
    '</div>';
    // 正文区为主体：复盘摘要置顶作为主体块；旧数据/手动创建数据缺失时给出明确说明，避免详情页留白。
    body += '<div class="detail-body-block is-primary"><div class="block-title">' + t('复盘摘要') + '</div><div class="block-content">' + _renderReviewSummary(c.review_summary, c.deviation_summary) + '</div></div>';
    if (c.result_summary) body += window._detailBodyBlock(t('结果摘要'), escapeHtml(c.result_summary));
    if (c.deviation_summary) body += window._detailBodyBlock(t('偏差摘要'), escapeHtml(c.deviation_summary));
    if (c.linked_task_id && window.api.econ && window.api.econ.equipmentLoss) {
      try {
        var lossRows = _caseUnwrap(await window.api.econ.equipmentLoss(parseInt(String(c.linked_task_id), 10))) || [];
        body += window._detailBodyBlock(t('设备健康经济损失'), _renderCaseEquipmentLoss(lossRows));
      } catch (_lossErr) {
        body += window._detailBodyBlock(t('设备健康经济损失'), '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('损失估算暂不可用') + '</p>');
      }
    }
    showModal(t('案例复盘详情'), body, '<button class="btn btn-outline" ' + gwAction('case.closeModal') + '>' + t('关闭') + '</button>', true);
  } catch (e) { showToast(t('获取案例详情失败'), 'error'); }
};

function _renderCaseEquipmentLoss(rows) {
  var list = Array.isArray(rows) ? rows.slice() : [];
  if (list.length === 0) {
    return '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('暂无已绑定设备测点可估算') + '</p>';
  }
  list.sort(function(a, b) {
    var av = parseFloat(String(a.dailyLossCny));
    var bv = parseFloat(String(b.dailyLossCny));
    return (isFinite(bv) ? bv : -1) - (isFinite(av) ? av : -1);
  });
  var html = '<div class="table-wrapper" style="margin-top:4px;max-width:100%;overflow-x:auto"><table class="data-table" style="min-width:680px;margin:0;font-size:calc(11px * var(--font-scale))"><thead><tr>' +
    '<th>' + t('设备') + '</th><th>' + t('退化代理') + '</th><th>' + t('估计损失/天') + '</th><th>' + t('依据') + '</th></tr></thead><tbody>';
  list.slice(0, 5).forEach(function(row) {
    var loss = parseFloat(String(row.dailyLossCny));
    var basis = (row.basis || []).slice(0, 2).join('；');
    html += '<tr>' +
      '<td style="font-family:var(--font-mono)">' + escapeHtml(row.node_code || '-') + '</td>' +
      '<td>' + escapeHtml(t(row.degradationKind || '健康偏移')) + '</td>' +
      '<td style="font-family:var(--font-mono)">' + (isFinite(loss) ? escapeHtml(_caseFmtMoney(loss, 'CNY')) : '<span class="text-gray-500">' + t('数据不足') + '</span>') + '</td>' +
      '<td style="min-width:260px;white-space:normal">' + escapeHtml(basis || '-') + '</td>' +
    '</tr>';
  });
  html += '</tbody></table></div>' +
    '<p style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:6px">' +
      t('本结果为设备退化代理量折算的本地估算，仅供复盘排序。') +
    '</p>';
  return html;
}

// 问题#13：复盘摘要落库时存的是 deviationSummary 的 JSON 字符串（closed-loop-service
// completeReview: review_summary = JSON.stringify(deviationSummary)），旧代码直接 escapeHtml
// 整段 JSON 展示，导致"既有字符串又有文字"的难读混排。这里解析为结构化可读视图，
// 解析失败（历史纯文本数据）时回退为原文展示，保证零回归。
function _renderReviewSummary(raw, fallbackText) {
  if (raw == null || String(raw).trim() === '') {
    if (fallbackText && String(fallbackText).trim() !== '') {
      return '<p style="font-size:calc(12px * var(--font-scale));white-space:pre-wrap">' + escapeHtml(String(fallbackText)) + '</p>';
    }
    return '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' +
      t('该案例暂无结构化复盘摘要；请从已完成反馈的任务创建，或在任务中心完成复盘闭环后自动生成。') +
      '</p>';
  }
  var s = null;
  try { s = JSON.parse(raw); } catch (e) { s = null; }
  if (!s || typeof s !== 'object') {
    return '<p style="font-size:calc(12px * var(--font-scale));white-space:pre-wrap">' + escapeHtml(String(raw)) + '</p>';
  }
  var html = '';
  if (s.overall_conclusion) {
    html += '<p style="font-size:calc(12px * var(--font-scale));margin-bottom:8px">' + escapeHtml(s.overall_conclusion) + '</p>';
  }
  if (s.total_recommendations != null) {
    html += '<div style="display:flex;gap:18px;flex-wrap:wrap;font-size:calc(12px * var(--font-scale));margin-bottom:8px">' +
      '<span>' + t('总建议：') + '<b>' + (s.total_recommendations || 0) + '</b></span>' +
      '<span style="color:var(--success)">' + t('采纳：') + '<b>' + (s.accepted_count || 0) + '</b></span>' +
      '<span style="color:var(--warning)">' + t('部分采纳：') + '<b>' + (s.partially_accepted_count || 0) + '</b></span>' +
      '<span style="color:var(--danger)">' + t('驳回：') + '<b>' + (s.rejected_count || 0) + '</b></span>' +
    '</div>';
  }
  if (Array.isArray(s.deviations) && s.deviations.length > 0) {
    html += '<div class="table-wrapper" style="margin-top:4px;max-width:100%;overflow-x:auto"><table class="data-table" style="min-width:680px;margin:0;font-size:calc(11px * var(--font-scale))"><thead><tr>' +
      '<th>' + t('推荐编码') + '</th><th>' + t('目标') + '</th><th>' + t('建议范围') + '</th><th>' + t('执行结果') + '</th></tr></thead><tbody>' +
      s.deviations.map(function(d) {
        return '<tr>' +
          '<td style="font-family:var(--font-mono)">' + escapeHtml(d.recommendation_code || '-') + '</td>' +
          '<td>' + escapeHtml(String(d.goal_text || '').substring(0, 40)) + '</td>' +
          '<td>' + escapeHtml(String(d.suggested_range || '')) + '</td>' +
          '<td>' + escapeHtml(String(d.deviation_description || '').substring(0, 80)) + '</td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div>';
  }
  return html || '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('（无摘要内容）') + '</p>';
}

window.markGolden = async function(caseId) {
  var token = await requestCapabilityToken('rule:markCaseAsGoldenTask', t('标记黄金案例会影响知识复用，请二次验证'));
  if (!token) return;
  try {
    var res = await window.api.rule.markCaseAsGoldenTask(caseId, token);
    if (_caseKnowledgeWriteFailed(res, t('标记失败: '))) return;
    showToast(t('已标记为黄金案例'), 'success');
    renderCaseReview();
  } catch (e) { showToast(t('标记失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.cancelGolden = async function(caseId) {
  showConfirmModal(t('确定取消黄金案例标记？'), async function() {
    var token = await _caseRequestAdminKnowledgeToken(t('修改案例复盘会影响知识复用，请二次验证'));
    if (!token) return;
    try {
      var res = await window.api.rule.updateCaseReview(caseId, { golden_flag: false }, token);
      if (_caseKnowledgeWriteFailed(res, t('操作失败: '))) return;
      showToast(t('已取消黄金案例标记'), 'success');
      renderCaseReview();
    } catch (e) { showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

// 4.2：启用/停用案例复盘（停用后仍可查看，但从复盘语料/黄金引用中排除）
window.toggleCaseEnabled = async function(caseId, currentlyDisabled) {
  var token = await _caseRequestAdminKnowledgeToken(t('启用或停用案例复盘会影响知识复用，请二次验证'));
  if (!token) return;
  try {
    var res = await window.api.rule.updateCaseReview(caseId, { enabled: !!currentlyDisabled }, token);
    if (_caseKnowledgeWriteFailed(res, t('操作失败: '))) return;
    showToast(currentlyDisabled ? t('已启用') : t('已停用'), 'success');
    renderCaseReview();
  } catch (e) { showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// 4.2：删除案例复盘（带二次确认；案例为派生数据，删除不影响来源任务与已沉淀经验）
window.deleteCaseReview = function(caseId) {
  showConfirmModal(t('确定删除该案例复盘？此操作不可撤销（不影响来源任务与已沉淀经验）。'), async function() {
    var token = await _caseRequestAdminKnowledgeToken(t('删除案例复盘会影响知识复用，请二次验证'));
    if (!token) return;
    try {
      var res = await window.api.rule.deleteCaseReview(caseId, token);
      if (_caseKnowledgeWriteFailed(res, t('删除失败: '))) return;
      showToast(t('案例复盘已删除'), 'success');
      renderCaseReview();
    } catch (e) { showToast(t('删除失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

window.caseGoldenSetBook = function(value) {
  var id = parseInt(String(value), 10);
  _caseGoldenBookId = isFinite(id) ? String(id) : '';
  renderCaseReview();
};

window.caseGoldenSetSort = function(value) {
  _caseGoldenSort = String(value || 'score_desc');
  renderCaseReview();
};

window.caseGoldenSetMinScore = function(value) {
  var n = parseFloat(String(value));
  _caseGoldenMinScore = isFinite(n) ? String(n) : '';
  renderCaseReview();
};

window.caseGoldenRefresh = function() {
  renderCaseReview();
};

// B4: 状态记忆
window['getPageState_page-case-review'] = function() {
  return { page: _casePage, keyword: _caseKeyword, goldenSort: _caseGoldenSort, goldenMinScore: _caseGoldenMinScore, goldenBookId: _caseGoldenBookId };
};
window['applyPageState_page-case-review'] = function(s) {
  if (!s) return;
  if (s.page > 1) _casePage = s.page;
  if (s.keyword) _caseKeyword = s.keyword;
  if (s.goldenSort) _caseGoldenSort = s.goldenSort;
  if (s.goldenMinScore) _caseGoldenMinScore = s.goldenMinScore;
  if (s.goldenBookId) _caseGoldenBookId = s.goldenBookId;
  renderCaseReview();
};

// P1-4：原 oninput 防抖闭包行为原样保留：300ms 防抖 + 回填 keyword + page 归零 + 重渲染 + 光标复位。
// 抽成具名函数是为了避开 test/v57-p14-action-delegation.js 非贪婪正则对嵌套 "});" 收尾的误判
// （与 page-task-center.js 的 _taskFilterKeywordInputHandler 同理）。
function _caseKeywordInputHandler() {
  clearTimeout(_caseFilterTimer);
  _caseFilterTimer = setTimeout(function () {
    var el = document.getElementById('caseKeywordInput');
    if (el) { _caseKeyword = el.value; }
    _casePage = 1;
    Promise.resolve(renderCaseReview()).then(function () {
      var e = document.getElementById('caseKeywordInput');
      if (e) { e.focus(); e.setSelectionRange(e.value.length, e.value.length); }
    });
  }, 300);
}

// ── P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）───────────────
// 迁移纪律：handler 只转调本文件已有的全局函数/业务逻辑，不重写行为；el === 触发元素。
// 命名空间统一用 case.（不用 sop.，避免与既有 data-case-sop-action 委托机制混淆）。
gwRegisterActions({
  'case.goldenSetBook': function (el) { caseGoldenSetBook(el.value); },
  'case.goldenSetSort': function (el) { caseGoldenSetSort(el.value); },
  'case.goldenSetMinScore': function (el) { caseGoldenSetMinScore(el.value); },
  'case.goldenRefresh': function () { caseGoldenRefresh(); },
  'case.generateSop': function (taskId) { caseGenerateSop(taskId); },
  // 原两处内联共用同一全局函数，仅参数不同（0/沙盘入口 vs c.id/行内入口），合并为一个 action
  'case.trainingStart': function (caseId, taskId) { trainingStartFromCase(caseId, taskId); },
  'case.keywordInput': _caseKeywordInputHandler,
  // 原两处内联（工具栏 + 预览返回）共用同一全局函数
  'case.showCreateCaseFromTaskModal': function () { showCreateCaseFromTaskModal(); },
  'case.viewCaseDetail': function (id) { viewCaseDetail(id); },
  'case.markGolden': function (id) { markGolden(id); },
  'case.cancelGolden': function (id) { cancelGolden(id); },
  'case.toggleCaseEnabled': function (id, disabled) { toggleCaseEnabled(id, disabled); },
  'case.deleteCaseReview': function (id) { deleteCaseReview(id); },
  // 原多语句内联：分页 +-1 紧跟重渲染
  'case.pagePrev': function () { _casePage--; renderCaseReview(); },
  'case.pageNext': function () { _casePage++; renderCaseReview(); },
  'case.setTraceKind': function (el) { _caseTraceKind = el.value; _caseLoadTraceCodes(); },
  'case.setTraceCode': function (el) { _caseTraceCode = el.value; },
  'case.trace': function (direction) { caseTrace(direction); },
  'case.seedGenealogy': function () { caseSeedGenealogy(); },
  // 原两处内联（关联任务预览取消 + 详情弹窗关闭）共用同一全局函数
  'case.closeModal': function () { closeModal(); },
  'case.previewCaseFromTask': function () { previewCaseFromTask(); },
  'case.createCaseFromTask': function (taskId) { createCaseFromTask(taskId); }
});
