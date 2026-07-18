// ============================================================
// page-dashboard.js — 驾驶舱总览首页（Q8 · 现代工业指挥舱版）
// 所有数据来自现有 IPC，不新建后端/IPC/数据库表。
// 每张卡片独立 try/catch（Promise.allSettled），任一 IPC 失败只让该卡显示「—/暂不可用」。
// 无轮询、无实时，进入页面拉一次 + 右上角手动刷新按钮。
// 配色一律走 styles.css CSS 变量，自动适配深/浅主题。
// ============================================================

'use strict';

// ── 阶段聚合口径（与 12 状态机对齐）。id=ascii 用于跳转；page=正确落地页 ─────────
// 待录入/待脱敏/分析中 → 任务中心（带多状态阶段筛选）；待决策 → 决策中心；
// 待反馈/已结案 → 反馈结果中心（已结案在「已归档」页签）。
var _DASHBOARD_STAGES = [
  { id: 'intake',    key: '待录入',  statuses: ['draft'],                                          page: 'page-task-center' },
  { id: 'desens',    key: '待脱敏',  statuses: ['ready_for_review', 'awaiting_offline_result'],     page: 'page-task-center' },
  { id: 'analyzing', key: '分析中',  statuses: ['calling_model', 'analysis_failed'],                page: 'page-task-center' },
  { id: 'decision',  key: '待决策',  statuses: ['result_generated', 'awaiting_expert_decision'],    page: 'page-decision-center' },
  { id: 'feedback',  key: '待反馈',  statuses: ['decision_finalized', 'awaiting_feedback'],         page: 'page-feedback-center' },
  { id: 'closed',    key: '已结案',  statuses: ['feedback_completed', 'reviewing', 'review_completed', 'archived'], page: 'page-feedback-center' }
];
var _CLOSED_STATUSES = ['feedback_completed', 'reviewing', 'review_completed', 'archived'];
var _WEEK_MS = 7 * 24 * 60 * 60 * 1000;

var _LICENSE_LABELS = { standard: '标准版', enterprise: '企业版', flagship: '旗舰版' };
var _ROUTING_LABELS = { cloud_only: '纯云端', local_only: '纯本地', hybrid: '混合' };

// ── D2：场景切换状态 ──────────────────────────────────────────────────────────
var _dashScene = 'global'; // 'global'|'economics'|'scaleup'|'experiments'|'safety'
var _DASH_SCENE_TABS = [
  { key: 'global',      label: '全局总览' },
  { key: 'economics',   label: '经营' },
  { key: 'scaleup',     label: '研发放大' },
  { key: 'experiments', label: '实验' },
  { key: 'safety',      label: '安全合规' }
];

// H3：场景 → 许可证功能键映射（缺权场景整块隐藏；未列出的场景恒可见）
var _DASH_SCENE_FEATURE = { scaleup: 'scaleup', experiments: 'doe' };
function _dashSceneLicensed(sceneKey) {
  var fk = _DASH_SCENE_FEATURE[sceneKey];
  if (!fk) return true;
  return (typeof window.featureVisible !== 'function') || window.featureVisible(fk);
}
function _visibleSceneTabs() {
  return _DASH_SCENE_TABS.filter(function(tb) { return _dashSceneLicensed(tb.key); });
}

window.dashSwitchScene = function(scene) {
  // H3：切换到未授权场景时回退全局（不进空白受限视图）
  _dashScene = _dashSceneLicensed(scene) ? scene : 'global';
  renderDashboard();
};

function _fmt(n) { try { return Number(n).toLocaleString(); } catch (e) { return String(n); } }

// ── 阶段跳转：带正确筛选落地（核心——「分析中」点击后任务列表只显示分析中那批）──
window.dashGotoStageByKey = function(id) {
  var stage = _DASHBOARD_STAGES.filter(function(s) { return s.id === id; })[0];
  if (!stage) return;
  if (stage.page === 'page-task-center' && typeof taskListFilter !== 'undefined' && taskListFilter) {
    taskListFilter.task_status = '';
    taskListFilter.task_statuses = stage.statuses.slice();   // 多状态阶段筛选
    taskListFilter.stageLabel = t(stage.key);
    taskListFilter.keyword = '';
    taskListFilter.task_type = '';
    taskListFilter.page = 1;
  }
  switchPage(stage.page);
};

// ── 主入口 ──────────────────────────────────────────────────────────────────
window.renderDashboard = async function() {
  var el = document.getElementById('page-dashboard');
  if (!el) return;
  var content = el.querySelector('.content');
  if (!content) return;
  // H3：当前场景若因授权变化而不可见（如吊销许可证后停留在放大场景），回退全局
  if (!_dashSceneLicensed(_dashScene)) _dashScene = 'global';
  content.innerHTML = _dashboardShell();
  _bindRefreshBtn();
  await _loadDashboard();
};

function _dashboardShell() {
  var tabsHtml = gwTabs({ tabs: _visibleSceneTabs(), active: _dashScene, onSelect: 'dashSwitchScene' });
  return (
    '<div class="dash-root">' +
      '<div class="dash-header">' +
        '<div style="flex:1">' + tabsHtml + '</div>' +
        '<button class="btn btn-primary btn-sm" id="dashRefreshBtn" style="display:inline-flex;align-items:center;gap:6px">' + icon('refresh', { size: 14 }) + t('刷新视图') + '</button>' +
      '</div>' +
      '<div id="dashBody">' +
        '<div class="dash-kpi-grid">' + _skeletonCard() + _skeletonCard() + _skeletonCard() + _skeletonCard() + '</div>' +
      '</div>' +
    '</div>'
  );
}

function _skeletonCard() {
  return '<div class="gw-card dash-kpi-card"><div class="skeleton h-3" style="width:90px;margin-bottom:10px"></div><div class="skeleton h-8" style="width:60px"></div></div>';
}

function _sectionTitle(label) {
  return '<div class="dash-sec-title"><span class="bar"></span><span class="txt">' + t(label) + '</span></div>';
}

function _bindRefreshBtn() {
  var btn = document.getElementById('dashRefreshBtn');
  if (!btn) return;
  btn.onclick = async function() {
    btn.disabled = true;
    var prev = btn.innerHTML;   // 保留含图标的内容
    btn.innerHTML = icon('refresh', { size: 14 }) + t('刷新中…');
    await _loadDashboard();
    btn.disabled = false;
    btn.innerHTML = prev;
  };
}

// ── 驱动：按 scene 分路渲染 ──────────────────────────────────────────────────
async function _loadDashboard() {
  var body = document.getElementById('dashBody');
  if (!body) return;

  if (_dashScene !== 'global') {
    // 域场景：只拉 D1 sceneSummary
    body.innerHTML = '<div class="dash-kpi-grid">' + _skeletonCard() + _skeletonCard() + '</div>';
    var scRes = null;
    try { var _r = await window.api.dashboard.sceneSummary(); scRes = (_r && _r.ok) ? _r.data : null; } catch (_e) { scRes = null; }
    body.innerHTML = _sceneDomainView(_dashScene, scRes);
    return;
  }

  // 全局场景：主批次不含能力进度卡（_fetchCapabilityProgress 走 ML /train_status，
  // ML 离线时最长等 5s timeout，会阻塞整个驾驶舱渲染）
  var results = await Promise.allSettled([
    _fetchTasks(), _fetchMlHealth(), _fetchDriftStatus(), _fetchModeStats(),
    _fetchDpBudget(), _fetchLicenseStatus(), _fetchPendingDecisions(), _fetchPendingFeedbacks(),
    _fetchDraftRules(), _fetchGraphStats(), _fetchCorpusStats(), _fetchSampleStats(),
    _fetchFieldDictCount(), _fetchRuleCount(),
    window.api.dashboard.sceneSummary()   // index 14
  ]);
  function val(i) { var r = results[i]; return r.status === 'fulfilled' ? r.value : null; }

  var tasks = val(0), mlHealth = val(1), driftSt = val(2), modeStats = val(3),
      dpBudget = val(4), license = val(5), pendingDec = val(6), pendingFb = val(7),
      draftRules = val(8), graphStats = val(9), corpusSt = val(10), sampleSt = val(11),
      dictCount = val(12), ruleCount = val(13);
  var sceneRaw = val(14);
  var scene = (sceneRaw && sceneRaw.ok) ? sceneRaw.data : null;

  var isOperator = typeof isOperatorRole === 'function' && isOperatorRole();

  // D3：工艺一张图插槽（异步填充，进页拉一次不轮询）
  var firstTask = tasks && tasks.length ? tasks[0] : null;

  // F1 四行一屏网格布局
  body.innerHTML =
    '<div class="dash-grid">' +
      _kpiStrip(tasks, pendingDec, pendingFb, mlHealth, driftSt, dpBudget) +
      _pipelineCard(tasks) +
      '<div class="dash-main-area">' +
        '<div class="dash-main-left" id="dashGraphSlot"><div class="dash-graph-loading">' + escapeHtml(t('工艺图谱加载中…')) + '</div></div>' +
        '<div class="dash-main-right">' + _riskCard(pendingDec, pendingFb, draftRules, driftSt, license, modeStats) + '</div>' +
      '</div>' +
      _bottomMiniRow(scene, graphStats, corpusSt, sampleSt, dictCount, ruleCount, isOperator) +
    '</div>';

  // 工艺一张图异步加载（不阻塞主体渲染）
  _loadProcessGraphAsync(firstTask ? firstTask.id : null, firstTask ? (firstTask.process_code || null) : null);

  // 能力进度迷你卡异步填充（#dashCapMini 由 _bottomMiniRow 置入）
  if (!isOperator) _loadCapabilityCardAsync();
}

// 骨架/正卡均返回「内层」HTML（不含 .gw-card 外壳——外壳由 #dashCapCard slot 充当）
function _capabilityCardSkeleton() {
  return '<div class="skeleton h-3" style="width:140px;margin-bottom:12px"></div>' +
    '<div class="skeleton h-2" style="width:100%;margin-bottom:8px"></div>' +
    '<div class="skeleton h-2" style="width:100%;margin-bottom:8px"></div>' +
    '<div class="skeleton h-2" style="width:80%"></div>';
}

async function _loadCapabilityCardAsync() {
  // F1：优先填充迷你卡（#dashCapMini），fallback 旧 slot（#dashCapCard）
  var slot = document.getElementById('dashCapMini') || document.getElementById('dashCapCard');
  if (!slot) return;
  var capData = null;
  try { capData = await _fetchCapabilityProgress(); } catch (_e) { /* 离线静默 */ }
  slot = document.getElementById('dashCapMini') || document.getElementById('dashCapCard');
  if (!slot) return;
  if (slot.id === 'dashCapMini') {
    slot.innerHTML = _capabilityMiniContent(capData);
  } else {
    slot.innerHTML = _capabilityCard(capData);
  }
}

// F1：能力进度迷你卡内层（填入 #dashCapMini）
function _capabilityMiniContent(capData) {
  var titleHtml = '<div class="dash-bottom-mini-title">' + escapeHtml(t('能力进度')) + '</div>';
  if (!capData || !capData.items || !capData.items.length) {
    return titleHtml + '<div class="dash-bottom-mini-value" style="color:var(--text-muted)">—</div>';
  }
  var items = capData.items;
  var unlocked = items.filter(function(i) { return i.unlocked; }).length;
  var total = items.length;
  var pct = Math.round(unlocked / total * 100);
  return titleHtml +
    '<div class="dash-bottom-mini-value">' + escapeHtml(String(unlocked)) +
      '<span style="font-size:0.65em;color:var(--text-muted);font-weight:400"> / ' + escapeHtml(String(total)) + '</span>' +
    '</div>' +
    '<div class="dash-bottom-mini-sub">' + escapeHtml(t('项已解锁（{pct}%）', { pct: pct })) + '</div>';
}

// ── D3：工艺一张图（轻量只读 SVG，进页拉一次，无轮询）──────────────────────────
async function _loadProcessGraphAsync(taskId, processCode) {
  var slot = document.getElementById('dashGraphSlot');
  if (!slot) return;
  var nodes = [], edges = [], lossMap = {};
  try {
    var nr = await window.api.graph.listNodes();
    nodes = (nr && nr.ok && Array.isArray(nr.data)) ? nr.data.filter(function(n) {
      return n.is_active && isFinite(parseFloat(String(n.x))) && isFinite(parseFloat(String(n.y)));
    }) : [];
    if (processCode) nodes = nodes.filter(function(n) { return n.process_code === processCode; });
  } catch (e) { nodes = []; }
  if (!nodes.length) { slot.innerHTML = '<div class="dash-graph-empty">' + escapeHtml(t('暂无工艺图谱数据')) + '</div>'; return; }
  try {
    var er = await window.api.graph.listEdges();
    var allEdges = (er && er.ok && Array.isArray(er.data)) ? er.data : [];
    var nodeIds = new Set(nodes.map(function(n) { return n.node_id; }));
    edges = allEdges.filter(function(e) { return nodeIds.has(e.from_node) && nodeIds.has(e.to_node); });
  } catch (e) { edges = []; }
  if (taskId) {
    try {
      var lr = await window.api.econ.equipmentLoss(taskId);
      var losses = (lr && lr.ok && Array.isArray(lr.data)) ? lr.data : [];
      losses.forEach(function(l) { if (l.node_code && l.dailyLossCny != null) lossMap[l.node_code] = l.dailyLossCny; });
    } catch (e) { /* 无损失数据时静默 */ }
  }
  slot = document.getElementById('dashGraphSlot');
  if (!slot) return;
  slot.innerHTML = _processGraphSvg(nodes, edges, lossMap);
}

function _processGraphSvg(nodes, edges, lossMap) {
  var W = 560, H = 220, PAD = 14, R = 7;
  var xs = nodes.map(function(n) { return parseFloat(String(n.x || 0)); });
  var ys = nodes.map(function(n) { return parseFloat(String(n.y || 0)); });
  var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
  var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
  var rangeX = maxX - minX || 1, rangeY = maxY - minY || 1;
  function mapX(x) { return PAD + (parseFloat(String(x)) - minX) / rangeX * (W - PAD * 2); }
  function mapY(y) { return PAD + (parseFloat(String(y)) - minY) / rangeY * (H - PAD * 2); }

  // 节点坐标 map
  var posMap = {};
  nodes.forEach(function(n) { posMap[n.node_id] = { x: mapX(n.x), y: mapY(n.y) }; });

  // 经济损失色阶（无损失=灰，损失越大越红）
  var allLoss = Object.values(lossMap).filter(function(v) { return v > 0; });
  var maxLoss = allLoss.length ? Math.max.apply(null, allLoss) : 0;
  function lossColor(nodeCode) {
    var v = lossMap[nodeCode];
    if (!v || v <= 0) return 'var(--text-muted)';
    var ratio = maxLoss > 0 ? Math.min(v / maxLoss, 1) : 0;
    if (ratio > 0.7) return 'var(--color-legacy-ef4444)';
    if (ratio > 0.3) return 'var(--color-legacy-f59e0b)';
    return 'var(--color-legacy-22c55e)';
  }
  function lossOpacity(nodeCode) {
    return lossMap[nodeCode] ? '0.9' : '0.35';
  }

  // 绘制边
  var edgesSvg = edges.map(function(e) {
    var a = posMap[e.from_node], b = posMap[e.to_node];
    if (!a || !b) return '';
    return '<line x1="' + a.x.toFixed(1) + '" y1="' + a.y.toFixed(1) + '" x2="' + b.x.toFixed(1) + '" y2="' + b.y.toFixed(1) + '"' +
      ' stroke="var(--border)" stroke-width="1.2" stroke-opacity="0.5"/>';
  }).join('');

  // 绘制节点
  var nodesSvg = nodes.map(function(n) {
    var p = posMap[n.node_id];
    if (!p) return '';
    var code = n.node_code || '';
    var title = escapeHtml(code + (n.display_name ? ' ' + n.display_name : '') +
      (lossMap[code] ? ' | ' + t('损失') + ' ¥' + parseFloat(String(lossMap[code])).toFixed(0) + t('/天') : ''));
    return '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="' + R + '"' +
      ' fill="' + lossColor(code) + '" opacity="' + lossOpacity(code) + '"' +
      ' style="cursor:pointer" ' + gwAction('dash.switchPage', 'page-process-graph') + '>' +
      '<title>' + title + '</title>' +
    '</circle>';
  }).join('');

  var hasLoss = Object.keys(lossMap).length > 0;
  var legend = hasLoss
    ? '<circle cx="8" cy="8" r="5" fill="var(--color-legacy-22c55e)"/><text x="16" y="12" font-size="10" fill="currentColor">' + escapeHtml(t('低损')) + '</text>' +
      '<circle cx="60" cy="8" r="5" fill="var(--color-legacy-f59e0b)"/><text x="68" y="12" font-size="10" fill="currentColor">' + escapeHtml(t('中损')) + '</text>' +
      '<circle cx="112" cy="8" r="5" fill="var(--color-legacy-ef4444)"/><text x="120" y="12" font-size="10" fill="currentColor">' + escapeHtml(t('高损')) + '</text>'
    : '';

  // F1：dash-main-left 本身已是带边框的卡片容器，SVG 填满剩余高度
  return '<div style="display:flex;flex-direction:column;height:100%;padding:10px 12px">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;flex-shrink:0">' +
      '<div style="font-weight:600;font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('工艺一张图')) + '</div>' +
      '<div style="display:flex;gap:5px;align-items:center">' +
        '<span class="gw-tag tag-draft" style="font-size:calc(10px*var(--font-scale))">' + escapeHtml(t('静态快照 · 非实时')) + '</span>' +
        '<button class="gw-btn" ' + gwAction('dash.switchPage', 'page-process-graph') + ' style="padding:2px 8px;font-size:calc(11px*var(--font-scale))">' + icon('maximize-2', { size: 11 }) + ' ' + t('完整图谱') + '</button>' +
      '</div>' +
    '</div>' +
    '<div style="flex:1;min-height:0;overflow:hidden">' +
    '<svg viewBox="0 -20 ' + W + ' ' + (H + 20) + '" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" style="background:var(--bg-secondary);border-radius:4px;display:block">' +
      (legend ? '<g transform="translate(4,14)">' + legend + '</g>' : '') +
      '<g transform="translate(0,' + (legend ? 20 : 0) + ')">' + edgesSvg + nodesSvg + '</g>' +
    '</svg>' +
    '</div>' +
  '</div>';
}

// ── F1：紧凑 KPI 横条（行1，高约 72px，取代原四张大 KPI 卡）────────────────────
function _kpiStrip(tasks, pendingDec, pendingFb, mlHealth, driftSt, dpBudget) {
  // 在办任务
  var inProgress = '—', weekNew = null;
  if (tasks) {
    var weekAgo = new Date(Date.now() - _WEEK_MS).toISOString();
    inProgress = _fmt(tasks.filter(function(x) { return x.task_status && _CLOSED_STATUSES.indexOf(x.task_status) === -1; }).length);
    weekNew = tasks.filter(function(x) { return x.created_at && x.created_at >= weekAgo; }).length;
  }
  // 积压待办
  var backlog = (pendingDec !== null || pendingFb !== null) ? (pendingDec || 0) + (pendingFb || 0) : null;
  var backlogColor = (backlog !== null && backlog > 0) ? 'var(--danger)' : 'var(--text-primary)';
  // AI 健康
  var aiState, aiColor;
  if (!mlHealth) { aiState = '—'; aiColor = 'var(--text-muted)'; }
  else if (!mlHealth.healthy) { aiState = t('离线'); aiColor = 'var(--text-muted)'; }
  else {
    var highNovelty = driftSt && driftSt.ok && driftSt.overall_novelty === 'high';
    aiState = highNovelty ? 'WARN' : 'OK';
    aiColor = highNovelty ? 'var(--warning)' : 'var(--success)';
  }
  // 外发算力
  var budVal = '—', budColor = 'var(--text-muted)';
  if (dpBudget && typeof dpBudget.used === 'number' && dpBudget.limit > 0) {
    var usedPct = Math.min(100, Math.round(dpBudget.used / dpBudget.limit * 100));
    budColor = usedPct >= 90 ? 'var(--danger)' : (usedPct >= 70 ? 'var(--warning)' : 'var(--success)');
    budVal = (100 - usedPct) + '%';
  }

  function _si(labelKey, valueHtml, subHtml, gotoExpr) {
    var page = gotoExpr === "switchPage('page-task-center')" ? 'page-task-center'
      : gotoExpr === "switchPage('page-decision-center')" ? 'page-decision-center' : '';
    return '<div class="dash-kpi-strip-item"' + (page ? ' data-dashboard-page="' + page + '" ' + gwAction('dash.openKpi') : '') + '>' +
      '<div class="dash-kpi-strip-label">' + escapeHtml(t(labelKey)) + '</div>' +
      '<div class="dash-kpi-strip-value">' + valueHtml + '</div>' +
      (subHtml ? '<div class="dash-kpi-strip-sub">' + subHtml + '</div>' : '') +
      '</div>';
  }

  window.dashboardOpenKpi = function(item) {
    var page = item && item.dataset ? item.dataset.dashboardPage : '';
    if (page === 'page-task-center' || page === 'page-decision-center') switchPage(page);
  };

  return '<div class="dash-kpi-strip">' +
    _si('在办任务', escapeHtml(inProgress),
      weekNew !== null ? '<span style="color:var(--success)">▲ ' + escapeHtml(t('本周新建 {n}', { n: weekNew })) + '</span>' : '',
      'switchPage(\'page-task-center\')') +
    _si('核心行动焦点',
      '<span style="color:' + backlogColor + '">' + escapeHtml(backlog !== null ? _fmt(backlog) : '—') + '</span>',
      backlog !== null && backlog > 0
        ? '<span style="color:var(--danger)">' + escapeHtml(t('需人工介入')) + '</span>'
        : '<span>' + escapeHtml(t('暂无积压')) + '</span>',
      'switchPage(\'page-decision-center\')') +
    _si('AI 引擎健康度',
      '<span style="color:' + aiColor + '">' + escapeHtml(aiState) + '</span>',
      '', 'switchPage(\'page-ml-monitor\')') +
    _si('外发算力额度',
      '<span style="color:' + budColor + '">' + escapeHtml(budVal) + '</span>',
      '', '') +
    '</div>';
}

// ── 顶部 KPI 阵列 ─────────────────────────────────────────────────────────────
function _kpiRow(tasks, pendingDec, pendingFb, mlHealth, driftSt, dpBudget) {
  // 1) 在办任务总数 + 本周新建
  var inProgress = '—', weekNew = null;
  if (tasks) {
    var weekAgo = new Date(Date.now() - _WEEK_MS).toISOString();
    inProgress = _fmt(tasks.filter(function(x) { return x.task_status && _CLOSED_STATUSES.indexOf(x.task_status) === -1; }).length);
    weekNew = tasks.filter(function(x) { return x.created_at && x.created_at >= weekAgo; }).length;
  }
  var c1 = _kpiCard(
    t('在办任务总数'), inProgress, '',
    (weekNew !== null
      ? '<span class="dash-kpi-sub" style="color:var(--success)">▲ ' + t('本周新建 {n}', { n: weekNew }) + '</span>'
      : '')
  );

  // 2) 核心行动焦点（积压待办）= 待决策 + 待反馈
  var backlog = null;
  if (pendingDec !== null || pendingFb !== null) backlog = (pendingDec || 0) + (pendingFb || 0);
  var c2 = _kpiCard(
    t('核心行动焦点（积压待办）'),
    backlog !== null ? _fmt(backlog) : '—',
    backlog !== null && backlog > 0 ? 'danger' : '',
    backlog !== null && backlog > 0
      ? '<span class="dash-kpi-sub" style="color:var(--danger)">' + t('需人工决策与反馈介入') + '</span>'
      : '<span class="dash-kpi-sub" style="color:var(--text-muted)">' + t('暂无积压') + '</span>',
    'page-decision-center'
  );

  // 3) AI 引擎健康度
  var aiState, aiColor, aiSub;
  if (!mlHealth) { aiState = '—'; aiColor = 'var(--text-muted)'; aiSub = t('服务离线'); }
  else if (!mlHealth.healthy) { aiState = t('离线'); aiColor = 'var(--text-muted)'; aiSub = t('点击查看 ML 监控'); }
  else {
    var highNovelty = driftSt && driftSt.ok && driftSt.overall_novelty === 'high';
    if (highNovelty) { aiState = 'WARN'; aiColor = 'var(--warning)'; aiSub = t('当前输入相对训练分布新颖度较高'); }
    else { aiState = 'OK'; aiColor = 'var(--success)'; aiSub = t('引擎运行正常'); }
  }
  var c3 = _kpiCard(
    t('AI 分析引擎健康度'),
    '<span style="color:' + aiColor + '">' + escapeHtml(aiState) + '</span>', '',
    '<span class="dash-kpi-sub" style="color:' + aiColor + '">' + escapeHtml(aiSub) + '</span>',
    'page-ml-monitor'
  );

  // 4) 外发算力额度
  var budVal = '—', budColor = 'var(--text-muted)', budSub = '';
  if (dpBudget && typeof dpBudget.used === 'number' && dpBudget.limit > 0) {
    var usedPct = Math.min(100, Math.round(dpBudget.used / dpBudget.limit * 100));
    var freePct = 100 - usedPct;
    budColor = usedPct >= 90 ? 'var(--danger)' : (usedPct >= 70 ? 'var(--warning)' : 'var(--success)');
    budVal = '<span style="color:' + budColor + '">' + freePct + '%</span>';
    budSub = (usedPct >= 70 ? t('额度偏紧，注意外发频次') : t('资源充沛，运行平稳'));
  }
  var c4 = _kpiCard(
    t('外发算力额度（每日）'), budVal, '',
    budSub ? '<span class="dash-kpi-sub" style="color:' + budColor + '">' + escapeHtml(budSub) + '</span>' : ''
  );

  return '<div class="dash-kpi-grid">' + c1 + c2 + c3 + c4 + '</div>';
}

function _kpiCard(title, valueHtml, variant, subHtml, gotoPage) {
  var cls = 'gw-card dash-kpi-card' + (variant === 'danger' ? ' is-danger' : '');
  var click = gotoPage ? ' ' + gwAction('dash.switchPage', gotoPage) + ' style="cursor:pointer"' : '';
  return '<div class="' + cls + '"' + click + '>' +
    '<div class="dash-kpi-title">' + title + '</div>' +
    '<div class="dash-kpi-value">' + valueHtml + '</div>' +
    (subHtml || '') +
  '</div>';
}

// ── 业务流程全景管道（漏斗，自动高亮拥堵阶段）─────────────────────────────────
function _pipelineCard(tasks) {
  var html = '<div class="gw-card dash-pipe-card">' + _sectionTitle('业务流程全景管道');
  if (!tasks) {
    return html + '<div class="dash-na">' + t('暂不可用') + '</div></div>';
  }
  // 各阶段计数
  var counts = _DASHBOARD_STAGES.map(function(stage) {
    return tasks.filter(function(x) { return x.task_status && stage.statuses.indexOf(x.task_status) !== -1; }).length;
  });
  // 拥堵：在前 5 个活跃阶段中取计数最大者（>0）
  var congIdx = -1, congMax = 0;
  for (var i = 0; i < 5; i++) { if (counts[i] > congMax) { congMax = counts[i]; congIdx = i; } }

  html += '<div class="dash-pipe">';
  _DASHBOARD_STAGES.forEach(function(stage, idx) {
    var congested = (idx === congIdx && congMax > 0);
    var isClosed = (stage.id === 'closed');
    var numColor = congested ? 'var(--danger)' : (isClosed ? 'var(--success)' : 'var(--primary)');
    html += '<div class="dash-step' + (congested ? ' is-congested' : '') + '" ' +
      gwAction('dash.gotoStageByKey', stage.id) + ' title="' + t('点击查看该阶段任务') + '">' +
      '<div class="dash-step-num" style="color:' + numColor + '">' + counts[idx] + '</div>' +
      '<div class="dash-step-label' + (congested ? ' is-congested' : '') + '">' + t(stage.key) +
        (congested ? ' · ' + t('拥堵') : '') + '</div>' +
    '</div>';
  });
  html += '</div></div>';
  return html;
}

// ── D2：全局场景四域摘要行 ────────────────────────────────────────────────────
function _sceneSummaryRow(scene) {
  if (!scene) return '';
  var cards = [
    _sceneMiniCard('经营',
      scene.economics && scene.economics.available ? (
        scene.economics.latest_snapshot
          ? _numRoll(_fmt(scene.economics.latest_snapshot.gross_margin || 0))
          : '<span style="color:var(--text-muted)">—</span>'
      ) : null,
      scene.economics && scene.economics.available && (scene.economics.missing_price_count > 0 || scene.economics.missing_binding_count > 0)
        ? '<span style="color:var(--warning)">' + t('缺价/绑定 {n}', { n: (scene.economics.missing_price_count || 0) + (scene.economics.missing_binding_count || 0) }) + '</span>'
        : null,
      'economics', 'page-economics-center'
    ),
    _sceneMiniCard('研发放大',
      scene.scaleup && scene.scaleup.available
        ? _fmt((scene.scaleup.projects || []).length) + ' ' + t('个项目')
        : null,
      scene.scaleup && scene.scaleup.available ? (function() {
        var oodCnt = (scene.scaleup.projects || []).filter(function(p) { return p.latest_run && p.latest_run.ood; }).length;
        return oodCnt > 0 ? '<span style="color:var(--warning)">' + t('{n} 项超训练域', { n: oodCnt }) + '</span>' : null;
      })() : null,
      'scaleup', 'page-scaleup-center'
    ),
    _sceneMiniCard('实验',
      scene.experiments && scene.experiments.available
        ? _fmt((scene.experiments.campaigns || []).length) + ' ' + t('个战役')
        : null,
      scene.experiments && scene.experiments.available ? (function() {
        var stopped = (scene.experiments.campaigns || []).filter(function(c) { return c.convergence && c.convergence.should_stop; }).length;
        return stopped > 0 ? '<span style="color:var(--success)">' + t('{n} 个已收官', { n: stopped }) + '</span>' : null;
      })() : null,
      'experiments', 'page-doe-center'
    ),
    _sceneMiniCard('安全合规',
      scene.safety && scene.safety.available
        ? (scene.safety.unreviewed_hazop_rows || 0) + ' ' + t('行待复核')
        : null,
      scene.safety && scene.safety.available && scene.safety.open_moc_requests > 0
        ? '<span style="color:var(--warning)">' + t('MOC {n} 单未关', { n: scene.safety.open_moc_requests }) + '</span>'
        : null,
      'safety', 'page-safety-center'
    )
  ];
  return '<div class="dash-kpi-grid" style="margin-bottom:0">' + cards.join('') + '</div>';
}

function _sceneMiniCard(titleKey, valueHtml, subHtml, sceneKey, page) {
  if (!_dashSceneLicensed(sceneKey)) return '';  // H3：未授权域不出卡
  return '<div class="gw-card dash-kpi-card" style="cursor:pointer" ' + gwAction('dash.switchScene', sceneKey) + '>' +
    '<div class="dash-kpi-title">' + escapeHtml(t(titleKey)) + ' ' + icon('chevron-right', { size: 11 }) + '</div>' +
    '<div class="dash-kpi-value">' + (valueHtml !== null && valueHtml !== undefined ? valueHtml : '<span style="color:var(--text-muted)">—</span>') + '</div>' +
    (subHtml ? '<div class="dash-kpi-sub">' + subHtml + '</div>' : '') +
  '</div>';
}

// ── D2：数字滚动动画（CSS/rAF）─────────────────────────────────────────────────
function _numRoll(displayText) {
  // 纯 CSS 自带 tabular-nums，实际数字直接输出即可。
  // 动画通过初始 opacity:0 + transition 实现淡入滚动效果（无库）。
  return '<span class="dash-num-roll">' + escapeHtml(String(displayText)) + '</span>';
}

// ── F1：四行底部迷你卡（行4）= 四域结论 + 知识底座 + 能力进度 ──────────────────
function _bottomMiniRow(scene, graphStats, corpusSt, sampleSt, dictCount, ruleCount, isOperator) {
  var econ = scene && scene.economics;
  var scaleup = scene && scene.scaleup;
  var experiments = scene && scene.experiments;
  var safety = scene && scene.safety;

  function _domainMini(sceneKey, labelKey, available, valueHtml, subHtml) {
    if (!_dashSceneLicensed(sceneKey)) return '';  // H3：未授权域不出卡
    var val = (available && valueHtml) ? valueHtml : '<span style="color:var(--text-muted)">—</span>';
    return '<div class="gw-card dash-bottom-mini" ' + gwAction('dash.switchScene', sceneKey) + '>' +
      '<div class="dash-bottom-mini-title">' + escapeHtml(t(labelKey)) + ' ' + icon('chevron-right', { size: 10 }) + '</div>' +
      '<div class="dash-bottom-mini-value">' + val + '</div>' +
      (available && subHtml ? '<div class="dash-bottom-mini-sub">' + subHtml + '</div>' : '') +
    '</div>';
  }

  var econVal = (econ && econ.available && econ.latest_snapshot)
    ? _numRoll(_fmt(econ.latest_snapshot.gross_margin || 0)) : null;
  var econSub = (econ && econ.available && (econ.missing_price_count > 0 || econ.missing_binding_count > 0))
    ? '<span style="color:var(--warning)">' + escapeHtml(t('缺价/绑定')) + '</span>' : null;

  var scaleupVal = (scaleup && scaleup.available)
    ? escapeHtml(_fmt((scaleup.projects || []).length) + ' ' + t('个项目')) : null;

  var experimentsVal = (experiments && experiments.available)
    ? escapeHtml(_fmt((experiments.campaigns || []).length) + ' ' + t('个战役')) : null;
  var experimentsSub = (experiments && experiments.available) ? (function() {
    var stopped = (experiments.campaigns || []).filter(function(c) { return c.convergence && c.convergence.should_stop; }).length;
    return stopped > 0 ? '<span style="color:var(--success)">' + escapeHtml(t('{n} 个已收官', { n: stopped })) + '</span>' : null;
  })() : null;

  var safetyVal = (safety && safety.available)
    ? escapeHtml(_fmt(safety.unreviewed_hazop_rows || 0) + ' ' + t('行待复核')) : null;
  var safetySub = (safety && safety.available && safety.open_moc_requests > 0)
    ? '<span style="color:var(--warning)">MOC ' + escapeHtml(_fmt(safety.open_moc_requests)) + ' ' + escapeHtml(t('单')) + '</span>' : null;

  var cards = [
    _domainMini('economics',   '经营',     econ && econ.available,         econVal,         econSub),
    _domainMini('scaleup',     '研发放大', scaleup && scaleup.available,    scaleupVal,      null),
    _domainMini('experiments', '实验',     experiments && experiments.available, experimentsVal, experimentsSub),
    _domainMini('safety',      '安全合规', safety && safety.available,     safetyVal,       safetySub),
  ];

  if (!isOperator) {
    // 知识底座迷你卡
    var nodeCount = graphStats ? graphStats.nodeCount : null;
    var knowledgeVal = nodeCount != null ? escapeHtml(_fmt(nodeCount) + ' / ' + _fmt(dictCount || 0)) : '—';
    cards.push(
      '<div class="gw-card dash-bottom-mini" ' + gwAction('dash.switchPage', 'page-process-graph') + '>' +
        '<div class="dash-bottom-mini-title">' + escapeHtml(t('知识底座')) + '</div>' +
        '<div class="dash-bottom-mini-value">' + knowledgeVal + '</div>' +
        '<div class="dash-bottom-mini-sub">' + escapeHtml(t('节点 / 字段')) + '</div>' +
      '</div>'
    );
    // 能力进度迷你卡（异步填充）
    cards.push(
      '<div id="dashCapMini" class="gw-card dash-bottom-mini" ' + gwAction('dash.switchPage', 'page-ml-monitor') + '>' +
        '<div class="dash-bottom-mini-title">' + escapeHtml(t('能力进度')) + '</div>' +
        '<div class="skeleton h-3" style="width:55%;margin-top:6px"></div>' +
      '</div>'
    );
  }

  return '<div class="dash-row-bottom">' + cards.join('') + '</div>';
}

// ── D2：域场景展开视图 ──────────────────────────────────────────────────────────
function _sceneDomainView(scene, data) {
  var back = '<div style="margin-bottom:14px">' +
    '<button class="gw-btn-outline" ' + gwAction('dash.switchScene', 'global') + '>' + icon('arrow-left', { size: 13 }) + ' ' + t('返回总览') + '</button>' +
  '</div>';
  if (scene === 'economics') return back + _sceneDomainEconomics(data && data.economics);
  if (scene === 'scaleup')   return back + _sceneDomainScaleup(data && data.scaleup);
  if (scene === 'experiments') return back + _sceneDomainExperiments(data && data.experiments);
  if (scene === 'safety')    return back + _sceneDomainSafety(data && data.safety);
  return back + '<div class="dash-na">' + t('暂不可用') + '</div>';
}

function _sceneDomainEconomics(econ) {
  var enterBtn = '<button class="gw-btn primary" ' + gwAction('dash.switchPage', 'page-economics-center') + '>' + icon('external-link', { size: 13 }) + ' ' + t('进入经济中心') + '</button>';
  if (!econ || !econ.available) {
    return '<div class="gw-card" style="padding:18px">' + gwEmptyState({ icon: 'dollar-sign', title: t('经济核算数据暂不可用'), reason: t('未安装演示数据或无价格账套，进入经济中心开始配置'), actions: [{ label: t('进入经济中心'), onclick: 'switchPage(\'page-economics-center\')', variant: 'primary' }] }) + '</div>';
  }
  var snap = econ.latest_snapshot;
  var book = econ.active_book;
  return '<div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">' +
    '<div class="gw-card" style="padding:14px">' +
      '<div style="font-weight:700;margin-bottom:8px">' + t('最新任务毛利快照') + '</div>' +
      (snap ? (
        '<div class="dash-kpi-value" style="font-size:2em;margin-bottom:6px">' + _numRoll(_fmt(snap.gross_margin)) + '</div>' +
        '<div class="text-xs text-gray-500">' + escapeHtml(snap.task_code || snap.task_name || '') + ' · ' + escapeHtml(snap.created_at || '') + '</div>'
      ) : '<div class="dash-na">' + t('暂无核算记录') + '</div>') +
    '</div>' +
    '<div class="gw-card" style="padding:14px">' +
      '<div style="font-weight:700;margin-bottom:8px">' + t('当前价格账套') + '</div>' +
      (book ? '<div>' + escapeHtml(book.name) + '</div>' : '<div class="dash-na" style="color:var(--warning)">' + t('无激活账套，毛利核算为 0') + '</div>') +
      '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">' +
        (econ.missing_price_count > 0 ? '<span class="gw-tag tag-warning">' + t('缺价 {n}', { n: econ.missing_price_count }) + '</span>' : '') +
        (econ.missing_binding_count > 0 ? '<span class="gw-tag tag-warning">' + t('缺绑定 {n}', { n: econ.missing_binding_count }) + '</span>' : '') +
      '</div>' +
    '</div>' +
  '</div>' +
  '<div style="margin-top:12px;text-align:right">' + enterBtn + '</div>';
}

function _sceneDomainScaleup(scaleup) {
  var enterBtn = '<button class="gw-btn primary" ' + gwAction('dash.switchPage', 'page-scaleup-center') + '>' + icon('external-link', { size: 13 }) + ' ' + t('进入放大中心') + '</button>';
  // X3：推演族互链——放大与实验设计同属推演族，补一条去实验中心的入口
  var doeBtn = '<button class="gw-btn-outline" style="margin-left:8px" ' + gwAction('dash.switchPage', 'page-doe-center') + '>' + icon('external-link', { size: 13 }) + ' ' + t('进入实验中心') + '</button>';
  if (!scaleup || !scaleup.available) {
    return '<div class="gw-card" style="padding:18px">' + gwEmptyState({ icon: 'flask', title: t('暂无放大项目'), reason: t('在放大中心创建第一个项目开始小→中→生产推演'), actions: [{ label: t('进入放大中心'), onclick: 'switchPage(\'page-scaleup-center\')', variant: 'primary' }, { label: t('进入实验中心'), onclick: 'switchPage(\'page-doe-center\')', variant: 'outline' }] }) + '</div>';
  }
  var rows = (scaleup.projects || []).map(function(p) {
    var run = p.latest_run;
    var oodTag = run && run.ood ? '<span class="gw-tag tag-danger">' + t('超训练域') + '</span>' : '';
    var fp = run && run.risk_screening_index != null ? '<span class="mono-num">' + escapeHtml(parseFloat(run.risk_screening_index).toFixed(2)) + ' / 1.00</span>' : '—';
    var roi = run && run.roi != null ? '<span class="mono-num">' + escapeHtml(String(parseFloat(run.roi).toFixed(2))) + '</span>' : '—';
    return '<tr><td>' + escapeHtml(p.name || '') + '</td><td>' + oodTag + '</td><td>' + fp + '</td><td>' + roi + '</td></tr>';
  }).join('');
  setTimeout(function() { window._dashLoadFamilyBox(); }, 0);
  return '<div class="gw-card" style="padding:14px">' +
    '<div style="font-weight:700;margin-bottom:10px">' + t('项目列表') + '</div>' +
    '<div class="table-wrap"><table class="data-table"><thead><tr><th>' + t('项目名') + '</th><th>OOD</th><th>' + t('风险筛查指数') + '</th><th>ROI</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
  '</div>' +
  '<div class="gw-card data-panel" style="padding:14px;margin-top:12px">' +
    '<div style="font-weight:700;margin-bottom:10px">' + t('推演族速览') + '</div>' +
    '<div id="dashFamilyBox">' + t('加载中…') + '</div>' +
  '</div>' +
  '<div style="margin-top:12px;text-align:right">' + enterBtn + doeBtn + '</div>';
}

// ── D1-UI：驾驶舱「推演族速览」——命中率趋势迷你折线 + CI 收窄 + 最近偏差 Top1 ──
function _dashFamilySparkline(canvas, series) {
  if (!canvas || !canvas.getContext) return;
  var pts = (series || []).filter(function(p) { return p && p.rate != null; });
  if (!pts.length) return;
  var dpr = window.devicePixelRatio || 1;
  var cssW = canvas.clientWidth || 90, cssH = canvas.clientHeight || 28;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  var ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  var lineColor = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
  ctx.strokeStyle = lineColor || 'currentColor';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  pts.forEach(function(p, i) {
    var x = pts.length > 1 ? (i / (pts.length - 1)) * (cssW - 4) + 2 : cssW / 2;
    var y = cssH - 2 - (p.rate * (cssH - 4));
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function _dashFamilyRowsHtml(families) {
  var eligible = (families || []).filter(function(f) { return f && f.run_count >= 2; }).slice(0, 5);
  if (!eligible.length) {
    return gwEmptyState({ icon: 'activity', title: t('暂无可聚合的推演族'), reason: t('同一项目 + 级别对累计 2 条以上推演后自动聚合展示'), actions: [{ label: t('进入放大中心'), onclick: 'switchPage(\'page-scaleup-center\')', variant: 'outline' }] });
  }
  var rows = eligible.map(function(f, idx) {
    var tagLabel = f.family_tag ? escapeHtml(String(f.family_tag)) : t('未标记');
    var nameLabel = escapeHtml(String(f.from_level || '') + ' → ' + String(f.to_level || '')) + ' · ' + tagLabel;
    var hasSeries = f.hit_rate_series && f.hit_rate_series.some(function(p) { return p && p.rate != null; });
    var sparkHtml = hasSeries
      ? '<canvas id="dashFamSpark_' + idx + '" width="90" height="28" style="width:90px;height:28px"></canvas>'
      : '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('未回录') + '</span>';
    var ratioText = f.ci_width_ratio == null ? t('未收窄') : (Math.round((1 - f.ci_width_ratio) * 100)) + '%';
    var top1 = f.deviation_top3 && f.deviation_top3[0];
    var devText = top1 ? escapeHtml(String(top1.field_name)) + ' ' + (parseFloat(top1.deviation_rate) * 100).toFixed(1) + '%' : t('未回录');
    var pid = parseInt(String(f.project_id), 10) || 0;
    return '<tr class="dash-family-row" style="cursor:pointer" ' + gwAction('dash.openScaleupProject', pid) + '>' +
      '<td>' + nameLabel + '</td>' +
      '<td>' + sparkHtml + '</td>' +
      '<td class="mono-num">' + escapeHtml(ratioText) + '</td>' +
      '<td>' + devText + '</td>' +
    '</tr>';
  }).join('');
  return '<div class="table-wrap"><table class="data-table"><thead><tr><th>' + t('推演族') + '</th><th>' + t('命中率趋势') + '</th><th>' + t('CI 收窄') + '</th><th>' + t('最近偏差') + '</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
}

window._dashLoadFamilyBox = async function() {
  var box = document.getElementById('dashFamilyBox');
  if (!box) return;
  var families = [];
  try {
    var res = await window.api.scaleup.familySummary();
    families = (res && typeof res === 'object' && 'ok' in res) ? (res.ok ? (res.data || []) : []) : (Array.isArray(res) ? res : []);
  } catch (e) { families = []; }
  box.innerHTML = _dashFamilyRowsHtml(families);
  var eligible = (families || []).filter(function(f) { return f && f.run_count >= 2; }).slice(0, 5);
  eligible.forEach(function(f, idx) {
    var canvas = document.getElementById('dashFamSpark_' + idx);
    if (canvas) _dashFamilySparkline(canvas, f.hit_rate_series);
  });
};

function _sceneDomainExperiments(experiments) {
  var enterBtn = '<button class="gw-btn primary" ' + gwAction('dash.switchPage', 'page-doe-center') + '>' + icon('external-link', { size: 13 }) + ' ' + t('进入实验中心') + '</button>';
  // X3：推演族互链——实验设计与放大同属推演族，补一条去放大中心的入口
  var scaleupBtn = '<button class="gw-btn-outline" style="margin-left:8px" ' + gwAction('dash.switchPage', 'page-scaleup-center') + '>' + icon('external-link', { size: 13 }) + ' ' + t('进入放大中心') + '</button>';
  if (!experiments || !experiments.available) {
    return '<div class="gw-card" style="padding:18px">' + gwEmptyState({ icon: 'flask', title: t('暂无 DOE 战役'), reason: t('在实验设计中心创建第一个战役'), actions: [{ label: t('进入实验中心'), onclick: 'switchPage(\'page-doe-center\')', variant: 'primary' }, { label: t('进入放大中心'), onclick: 'switchPage(\'page-scaleup-center\')', variant: 'outline' }] }) + '</div>';
  }
  var rows = (experiments.campaigns || []).map(function(c) {
    var conv = c.convergence;
    var stopped = conv && conv.should_stop;
    var rounds = conv && Array.isArray(conv.rounds) ? conv.rounds.length : '—';
    return '<tr><td>' + escapeHtml(c.name || '') + '</td>' +
      '<td><span class="gw-tag ' + (c.status === 'completed' ? 'tag-success' : '') + '">' + escapeHtml(t(c.status === 'completed' ? '已完成' : '进行中')) + '</span></td>' +
      '<td class="mono-num">' + escapeHtml(String(rounds)) + '</td>' +
      '<td>' + (stopped ? '<span class="gw-tag tag-success">' + t('已收官') + '</span>' : '<span class="gw-tag">' + t('推进中') + '</span>') + '</td></tr>';
  }).join('');
  return '<div class="gw-card" style="padding:14px">' +
    '<div style="font-weight:700;margin-bottom:10px">' + t('战役列表') + '</div>' +
    '<div class="table-wrap"><table class="data-table"><thead><tr><th>' + t('战役') + '</th><th>' + t('状态') + '</th><th>' + t('轮次') + '</th><th>' + t('收官') + '</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
  '</div>' +
  '<div style="margin-top:12px;text-align:right">' + enterBtn + scaleupBtn + '</div>';
}

function _sceneDomainSafety(safety) {
  var enterBtn = '<button class="gw-btn primary" ' + gwAction('dash.switchPage', 'page-safety-center') + '>' + icon('external-link', { size: 13 }) + ' ' + t('进入安全中心') + '</button>';
  if (!safety || !safety.available) {
    return '<div class="gw-card" style="padding:18px">' + gwEmptyState({ icon: 'shield', title: t('安全合规数据暂不可用'), reason: t('在安全合规中心创建 HAZOP 研究开始分析'), actions: [{ label: t('进入安全中心'), onclick: 'switchPage(\'page-safety-center\')', variant: 'primary' }] }) + '</div>';
  }
  var hazopColor = safety.unreviewed_hazop_rows > 0 ? 'var(--warning)' : 'var(--success)';
  var mocColor = safety.open_moc_requests > 0 ? 'var(--warning)' : 'var(--success)';
  return '<div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">' +
    '<div class="gw-card" style="padding:14px">' +
      '<div style="font-weight:700;margin-bottom:8px">' + t('HAZOP 分析行') + '</div>' +
      '<div class="dash-kpi-value" style="font-size:2em;color:' + hazopColor + '">' + _numRoll(_fmt(safety.unreviewed_hazop_rows || 0)) + '</div>' +
      '<div class="dash-kpi-sub">' + t('条 AI 预填待专家复核') + '</div>' +
    '</div>' +
    '<div class="gw-card" style="padding:14px">' +
      '<div style="font-weight:700;margin-bottom:8px">' + t('MOC 变更单') + '</div>' +
      '<div class="dash-kpi-value" style="font-size:2em;color:' + mocColor + '">' + _numRoll(_fmt(safety.open_moc_requests || 0)) + '</div>' +
      '<div class="dash-kpi-sub">' + t('单未关闭') + '</div>' +
    '</div>' +
  '</div>' +
  '<div style="margin-top:12px;text-align:right">' + enterBtn + '</div>';
}

// ── 下部三栏：风险与待办 / 知识与系统底座 / 能力解锁进度（各栏内部自滚，整页一屏不滚）─
function _splitLayout(pendingDec, pendingFb, draftRules, driftSt, isOperator,
                      graphStats, corpusSt, sampleSt, dictCount, ruleCount, license, modeStats) {
  var left = _riskCard(pendingDec, pendingFb, draftRules, driftSt, license, modeStats);
  if (isOperator) {
    // 工人角色：仅风险与待办，整宽
    return '<div class="dash-split dash-split--single">' + left + '</div>';
  }
  var right = _assetsCard(graphStats, corpusSt, sampleSt, dictCount, ruleCount);
  // 第三栏：能力解锁进度（slot 本身即 gw-card 列，异步填充内层）
  // #B3-7：三栏统一横向内边距由 CSS（.dash-split > .data-panel）负责，标题用负边距拉回满宽贴边，此处不再内联。
  var cap = '<div id="dashCapCard" class="data-panel">' + _capabilityCardSkeleton() + '</div>';
  return '<div class="dash-split dash-split--3">' + left + right + cap + '</div>';
}

function _riskCard(pendingDec, pendingFb, draftRules, driftSt, license, modeStats) {
  var html = '<div class="data-panel">' +
    '<div class="dash-sec-title is-danger"><span class="dot-glow"></span><span class="txt">' + t('风险预警与待办行动') + '</span></div>';

  // 待专家决策
  html += _riskRow('danger', t('待专家人工决策'),
    _actionBtn('danger', t('去处理'), pendingDec, 'page-decision-center'),
    pendingDec === null);
  // 待填业务反馈
  html += _riskRow('warning', t('待填报执行反馈'),
    _actionBtn('warning', t('去填报'), pendingFb, 'page-feedback-center'),
    pendingFb === null);
  // 待确认草稿规则
  html += _riskRow('warning', t('待确认草稿规则（驳回沉淀）'),
    _actionBtn('warning', t('去确认'), draftRules, 'page-rules-center'),
    draftRules === null);

  // 单点标准化新颖度告警（不把单点距离误称为 PSI 或模型漂移）
  if (driftSt && driftSt.ok && driftSt.overall_novelty === 'high') {
    html += '<div class="dash-risk-row" style="border-left-color:var(--danger)">' +
      '<span class="dash-risk-label">' + t('数据质量告警：当前输入相对训练分布新颖度较高') + '</span>' +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--danger);font-weight:600;cursor:pointer" ' + gwAction('dash.switchPage', 'page-ml-monitor') + '>' + t('建议复核近期数据') + '</span>' +
    '</div>';
  }

  // 路由模式分布（小条）
  if (modeStats && modeStats.length) {
    var total = modeStats.reduce(function(a, s) { return a + (s.count || 0); }, 0);
    if (total > 0) {
      html += '<div style="margin-top:10px">' +
        '<div class="dash-risk-label" style="margin-bottom:6px">' + t('近期外发路由分布') + '</div>';
      modeStats.forEach(function(s) {
        var pct = Math.round((s.count || 0) / total * 100);
        var lab = t(_ROUTING_LABELS[s.routing_mode] || s.routing_mode || '');
        html += '<div class="dash-bar-row">' +
          '<span class="dash-bar-label">' + escapeHtml(lab) + '</span>' +
          '<div class="dash-bar-track"><div class="dash-bar-fill" style="width:' + pct + '%"></div></div>' +
          '<span class="dash-bar-pct">' + pct + '%</span>' +
        '</div>';
      });
      html += '</div>';
    }
  }

  html += '</div>';
  return html;
}

// 风险行：彩色左边框 + 标签 + 右侧动作/数值
function _riskRow(sev, label, rightHtml, na) {
  var color = sev === 'danger' ? 'var(--danger)' : 'var(--warning)';
  return '<div class="dash-risk-row" style="border-left-color:' + color + '">' +
    '<span class="dash-risk-label">' + escapeHtml(label) + '</span>' +
    (na ? '<span class="dash-na-inline">' + t('暂不可用') + '</span>' : rightHtml) +
  '</div>';
}

function _actionBtn(sev, label, count, page) {
  var bg = sev === 'danger' ? 'var(--danger)' : 'var(--warning)';
  var n = (count === null || count === undefined) ? 0 : count;
  // 数值嵌在按钮里（参考稿手法），0 时弱化为只读
  if (!n) {
    return '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('无') + '</span>';
  }
  return '<button class="dash-action-btn" style="background:' + bg + '" ' + gwAction('dash.switchPage', page) + '>' +
    escapeHtml(label) + ' <span class="dash-action-badge">' + _fmt(n) + '</span></button>';
}

function _assetsCard(graphStats, corpusSt, sampleSt, dictCount, ruleCount) {
  var html = '<div class="data-panel">' + _sectionTitle('知识与系统底座');

  var corpusTotal = (corpusSt && corpusSt.total != null) ? corpusSt.total : null;
  var corpusValidated = (corpusSt && corpusSt.sft_validated != null) ? corpusSt.sft_validated : null;
  html += _assetRow(t('精炼语料资产'),
    corpusTotal !== null ? _fmt(corpusTotal) : '—',
    corpusValidated !== null ? ('(' + t('已验证') + ' ' + _fmt(corpusValidated) + ')') : '');

  var sA = sampleSt ? sampleSt.A : null, sB = sampleSt ? sampleSt.B : null, sC = sampleSt ? sampleSt.C : null;
  html += _assetRow(t('训练样本（A / B / C 层）'),
    (sA != null && sB != null && sC != null) ? (_fmt(sA) + ' / ' + _fmt(sB) + ' / ' + _fmt(sC)) : '—');

  var nodeCount = graphStats ? graphStats.nodeCount : null;
  var edgeCount = graphStats ? graphStats.edgeCount : null;
  html += _assetRow(t('工艺图谱（节点 / 边）'),
    (nodeCount !== null && edgeCount !== null) ? (_fmt(nodeCount) + ' / ' + _fmt(edgeCount)) : '—');

  html += _assetRow(t('业务字段字典'), dictCount !== null ? _fmt(dictCount) : '—');
  html += _assetRow(t('系统约束规则库'), ruleCount !== null ? _fmt(ruleCount) : '—');

  html += '</div>';
  return html;
}

function _assetRow(label, value, sub) {
  return '<div class="dash-asset-row">' +
    '<span class="dash-asset-label">' + escapeHtml(label) + '</span>' +
    '<span class="dash-asset-val">' + escapeHtml(value) +
      (sub ? '<span class="dash-asset-sub">' + escapeHtml(sub) + '</span>' : '') +
    '</span>' +
  '</div>';
}

// ── 数据拉取函数（沿用原版，逐项独立失败安全）─────────────────────────────────
async function _fetchTasks() {
  var r = await window.api.task.list({ limit: 500, offset: 0 });
  return (r && r.tasks) ? r.tasks : (Array.isArray(r) ? r : []);
}
async function _fetchMlHealth() { return await window.api.ml.health(); }
async function _fetchDriftStatus() {
  try { return await window.api.ml.driftStatus({}); } catch (e) { return null; }
}
async function _fetchModeStats() {
  var r = await window.api.lineage.getModeStats();
  return (r && r.data) ? r.data : (Array.isArray(r) ? r : null);
}
async function _fetchDpBudget() { return await window.api.audit.getDpBudget(); }
async function _fetchLicenseStatus() { return await window.api.license.getStatus(); }
async function _fetchPendingDecisions() {
  var r = await window.api.task.list({ task_statuses: ['result_generated', 'awaiting_expert_decision'], limit: 500 });
  var arr = (r && r.tasks) ? r.tasks : (Array.isArray(r) ? r : []);
  return arr.length;
}
async function _fetchPendingFeedbacks() {
  var r = await window.api.task.list({ task_statuses: ['decision_finalized', 'awaiting_feedback'], limit: 500 });
  var arr = (r && r.tasks) ? r.tasks : (Array.isArray(r) ? r : []);
  return arr.length;
}
async function _fetchDraftRules() {
  var r = await window.api.rule.countDraftRules();
  if (r && r.data && typeof r.data.count === 'number') return r.data.count;
  if (typeof r === 'number') return r;
  if (r && typeof r.count === 'number') return r.count;
  if (r && typeof r.data === 'number') return r.data;
  return 0;
}
async function _fetchGraphStats() {
  var r = await window.api.graph.getStats();
  return (r && r.data) ? r.data : null;
}
async function _fetchCorpusStats() {
  var r = await window.api.corpus.getStats();
  return (r && r.data) ? r.data : null;
}
async function _fetchSampleStats() {
  var r = await window.api.ml.sampleClassStats();
  if (!Array.isArray(r)) return null;
  var map = {};
  r.forEach(function(row) { if (row && row.sample_class) map[row.sample_class] = row.sample_count || 0; });
  return map;
}
async function _fetchFieldDictCount() {
  var r = await window.api.dict.listFields();
  var arr = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
  return arr.length;
}
async function _fetchRuleCount() {
  var r = await window.api.rule.listConstraintRules({ limit: 9999 });
  if (Array.isArray(r)) return r.length;
  if (r && Array.isArray(r.rules)) return r.rules.length;
  if (r && Array.isArray(r.data)) return r.data.length;
  return 0;
}
async function _fetchCapabilityProgress() {
  var r = await window.api.dashboard.getCapabilityProgress();
  return (r && r.ok && r.data) ? r.data : null;
}

// ── §B 能力解锁进度卡（W3 §B1）——返回内层 HTML，外壳由 #dashCapCard slot 充当 ───
function _capabilityCard(capData) {
  var html = '<div class="dash-sec-title" style="align-items:baseline"><span class="bar"></span><span class="txt">' + t('能力解锁进度') + '</span><span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted);margin-left:8px;font-weight:400">' + t('系统能力随数据积累逐步解锁，当前进度如下') + '</span></div>';

  if (!capData) {
    return html + '<div class="dash-na">' + t('暂不可用') + '</div>';
  }

  var items = capData.items || [];
  if (!items.length) {
    return html + '<div class="dash-na">' + t('暂无能力项数据') + '</div>';
  }

  var mlOffline = !capData.mlAvailable;

  html += '<div class="dash-cap-grid">';
  items.forEach(function(item) {
    var isNull = item.current === null || item.current === undefined;
    var current = isNull ? 0 : item.current;
    var pct = Math.min(100, Math.round(current / item.threshold * 100));
    var unlocked = item.unlocked;
    var mlBlocked = item.mlDependent && mlOffline;

    var barColor = unlocked ? 'var(--success)' : 'var(--primary)';
    var statusHtml;
    if (mlBlocked) {
      statusHtml = '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + t('ML 离线') + '</span>';
    } else if (unlocked) {
      statusHtml = '<span style="font-size:calc(11px*var(--font-scale));color:var(--success);font-weight:600">' + icon('check-circle', { size: 12 }) + ' ' + t('已解锁') + '</span>';
    } else {
      var diff = item.threshold - current;
      statusHtml = '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + t('还差 {n} 条', { n: diff }) + '</span>';
    }

    html +=
      '<div style="display:flex;align-items:flex-start;gap:10px;padding:7px 0;border-bottom:1px solid var(--border-color)">' +
        '<div style="flex-shrink:0;padding-top:2px;color:' + (unlocked ? 'var(--success)' : 'var(--text-muted)') + '">' +
          icon('cpu', { size: 16 }) +
        '</div>' +
        '<div style="flex:1;min-width:0">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">' +
            '<span style="font-size:calc(13px*var(--font-scale));font-weight:500;color:var(--text-secondary)">' + escapeHtml(t(item.label)) + '</span>' +
            statusHtml +
          '</div>' +
          '<div style="height:4px;background:var(--border-color);border-radius:2px;margin-bottom:4px">' +
            '<div style="height:100%;width:' + pct + '%;background:' + barColor + ';border-radius:2px;transition:width .4s"></div>' +
          '</div>' +
          '<div style="display:flex;align-items:center;justify-content:space-between">' +
            '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
              (mlBlocked ? t('ML 离线，进度暂不可用') : (escapeHtml(t('解锁后可：')) + escapeHtml(t(item.unlockedDesc)))) +
            '</span>' +
            (!unlocked
              ? '<button class="btn btn-outline btn-sm" style="padding:2px 8px;font-size:calc(11px*var(--font-scale))" ' + gwAction('dash.switchPage', item.gotoPage) + '>' + t('去补数据') + ' →</button>'
              : '') +
          '</div>' +
        '</div>' +
      '</div>';
  });
  html += '</div>';   // .dash-cap-grid
  return html;
}

/* ──────────────────────────────────────────────────────────────────────────
 * P1-4 事件委托（dash.* 命名空间）——单事件（页面跳转/场景切换/KPI 展开）薄转调。
 * dash.switchPage 收敛所有 switchPage(常量/变量) 跳转；openScaleupProject 为跨页
 * 全局函数（page-scaleup-center.js 定义），bare 调用解析到 window，同原内联口径。
 * ────────────────────────────────────────────────────────────────────────── */
gwRegisterActions({
  'dash.switchPage':          function (page) { switchPage(page); },
  'dash.switchScene':         function (sceneKey) { dashSwitchScene(sceneKey); },
  'dash.gotoStageByKey':      function (id) { dashGotoStageByKey(id); },
  'dash.openKpi':             function (el) { dashboardOpenKpi(el); },
  'dash.openScaleupProject':  function (pid) { openScaleupProject(pid); },
});
