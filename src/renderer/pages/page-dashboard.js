// ============================================================
// page-dashboard.js — 驾驶舱总览首页（Q8 · 现代工业指挥舱版；V6.8 S5-1 收拢为四块）
// 全局场景只有四块：开工清单、待办、本厂数据引擎只读卡（含能力进度）、图谱一行就绪。
// 所有数据来自现有 IPC，不新建后端/IPC/数据库表。
// 每张卡片独立 try/catch（Promise.allSettled），任一 IPC 失败只让该卡显示「—/暂不可用」。
// 无轮询、无实时，进入页面拉一次 + 右上角手动刷新按钮。
// 配色一律走 styles.css CSS 变量，自动适配深/浅主题。
// ============================================================

'use strict';

var _CLOSED_STATUSES = ['feedback_completed', 'reviewing', 'review_completed', 'archived'];
var _WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// ── D2：场景切换状态 ──────────────────────────────────────────────────────────
var _dashScene = 'global'; // 'global'|'economics'|'scaleup'
var _DASH_SCENE_TABS = [
  { key: 'global',      label: '全局总览' },
  { key: 'economics',   label: '经营' },
  { key: 'scaleup',     label: '研发放大' }
];

// H3：场景 → 许可证功能键映射（缺权场景整块隐藏；未列出的场景恒可见）
var _DASH_SCENE_FEATURE = { scaleup: 'scaleup' };
function _dashSceneLicensed(sceneKey) {
  // E2/T2-2：经济模块已下线（默认关）时，「经营」场景整块隐藏——与许可证判据分开，
  // moduleEnabled 语义是「读不到就关」，不占用 scaleup 走的 featureVisible 通道。
  if (sceneKey === 'economics' && typeof window.moduleEnabled === 'function' && !window.moduleEnabled('economics')) return false;
  if (sceneKey === 'scaleup' && typeof isPageAllowedForCurrentRole === 'function' &&
      !isPageAllowedForCurrentRole('page-scaleup-center')) return false;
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

function _dashTodoReadUnavailable() {
  return '<span class="dash-na-inline" role="status">' + escapeHtml(t('暂不可用')) + '</span>';
}

function _dashReadData(result) {
  if (!result || result.ok === false) return null;
  return result.ok === true ? result.data : result;
}

function _dashTaskRows(result) {
  var data = _dashReadData(result);
  return data && Array.isArray(data.tasks) ? data.tasks : (Array.isArray(data) ? data : null);
}

function _dashCount(value) { return Number.isInteger(value) && value >= 0 ? value : null; }

// ── 驱动：按 scene 分路渲染 ──────────────────────────────────────────────────
var _dashReadGeneration = 0;
async function _loadDashboard() {
  var body = document.getElementById('dashBody');
  if (!body) return;
  var generation = ++_dashReadGeneration;
  var scene = _dashScene;
  function isCurrent() {
    return generation === _dashReadGeneration && document.getElementById('dashBody') === body;
  }

  if (scene !== 'global') {
    // 域场景：只拉 D1 sceneSummary
    body.innerHTML = '<div class="dash-kpi-grid">' + _skeletonCard() + _skeletonCard() + '</div>';
    var scRes = null;
    try { scRes = _dashReadData(await window.api.dashboard.sceneSummary()); } catch (_e) { /* unknown */ }
    if (!isCurrent()) return;
    body.innerHTML = _sceneDomainView(scene, scRes);
    if (scene === 'scaleup' && document.getElementById('dashFamilyBox')) window._dashLoadFamilyBox();
    return;
  }

  // V6.8 S5-1（R25）：全局场景只留四块——开工清单、待办（待决策 / 待反馈 / 导入例外 / 待确认草稿规则，
  // 并入原「分析发现汇聚」）、本厂数据引擎只读卡（并入能力进度）、图谱一行就绪。
  // 原指标条里的 ML 健康度 / 漂移 / 差分隐私预算，以及流程管道、工艺一张图、知识底座、四域迷你卡一并撤出首页，
  // 对应的 IPC 拉取同步去掉（首屏不再为没有出口的数据白打请求，见 test/v67-j70）。
  // 能力进度卡走 ML /train_status，ML 离线时最长等 5s timeout，所以不在主批次里，渲染后异步填入引擎卡。
  // V6.7 J70：按**名字**取值，不用位置索引（增删一项错一位是静默的）。
  var FETCHES = [
    ['tasks', _fetchTasks],
    ['pendingDec', _fetchPendingDecisions], ['pendingFb', _fetchPendingFeedbacks],
    ['importExc', _fetchImportExceptions], ['draftRules', _fetchDraftRules], ['expDrafts', _fetchExperienceDrafts],
    ['findings', _fetchFindings],
    ['startup', _fetchStartupState],
    ['graphReady', _fetchGraphReadiness],
    ['engine', _fetchEngineStatus],
  ];
  var results = await Promise.allSettled(FETCHES.map(function (entry) { return entry[1](); }));
  if (!isCurrent()) return;
  var d = {};
  FETCHES.forEach(function (entry, i) {
    d[entry[0]] = results[i].status === 'fulfilled' ? results[i].value : null;
  });

  var tasks = d.tasks, pendingDec = d.pendingDec, pendingFb = d.pendingFb,
      importExc = d.importExc, draftRules = d.draftRules, expDrafts = d.expDrafts, findings = d.findings,
      startup = d.startup, graphReady = d.graphReady, engine = d.engine;
  var isOperator = typeof isOperatorRole === 'function' && isOperatorRole();

  // 四块并列；开工清单对操作员不出、全部完成后自动隐藏，其余三块有数据才出现（见各自的渲染函数）。
  var quickHubHtml = '<div class="cg-quick-hub">' +
    '<button type="button" class="cg-quick-card" ' + gwAction('dash.switchPage', 'page-data-gateway') + '>' +
      '<div class="cg-quick-card-title">' + icon('upload', { size: 15 }) + '<span>' + escapeHtml(t('一拖即喂数据')) + '</span></div>' +
      '<div class="cg-quick-card-desc">' + escapeHtml(t('拖入历史汇总表 / 时序 / 化验单 / .cdpr 自动分诊')) + '</div>' +
    '</button>' +
    '<button type="button" class="cg-quick-card" ' + gwAction('dash.switchPage', 'page-task-center') + '>' +
      '<div class="cg-quick-card-title">' + icon('play', { size: 15 }) + '<span>' + escapeHtml(t('跑通最小闭环')) + '</span></div>' +
      '<div class="cg-quick-card-desc">' + escapeHtml(t('无大模型也能生成离线 6 章核查报告与任务闭环')) + '</div>' +
    '</button>' +
    '<button type="button" class="cg-quick-card" ' + gwAction('dash.switchPage', 'page-insights') + '>' +
      '<div class="cg-quick-card-title">' + icon('activity', { size: 15 }) + '<span>' + escapeHtml(t('探索数据洞察')) + '</span></div>' +
      '<div class="cg-quick-card-desc">' + escapeHtml(t('SHAP 影响排行 · What-if 反推 · 相似批次')) + '</div>' +
    '</button>' +
    '<button type="button" class="cg-quick-card" ' + gwAction('dash.switchPage', 'page-process-graph') + '>' +
      '<div class="cg-quick-card-title">' + icon('link', { size: 15 }) + '<span>' + escapeHtml(t('建图与字典宽表')) + '</span></div>' +
      '<div class="cg-quick-card-desc">' + escapeHtml(t('宽屏 4-Tab 节点维护 · Excel 导入一键生图')) + '</div>' +
    '</button>' +
  '</div>';

  body.innerHTML =
    quickHubHtml +
    '<div class="dash-grid">' +
      _startupChecklistCard(startup, isOperator) +
      _todoCard({ tasks: tasks, pendingDec: pendingDec, pendingFb: pendingFb, importExc: importExc, draftRules: draftRules, expDrafts: expDrafts, findings: findings }, isOperator) +
      _engineCard(engine, !isOperator) +
      _graphReadinessLine(graphReady) +
    '</div>';

  // 能力进度异步填入引擎卡（#dashCapMini 由 _engineCard 置入）
  if (!isOperator) _loadCapabilityCardAsync();
  _focusTodoIfRequested();
}

// 骨架/正卡均返回「内层」HTML（不含外壳——外壳由引擎卡里的 #dashCapMini 或能力详情抽屉充当）
function _capabilityCardSkeleton() {
  return '<div class="skeleton h-3" style="width:140px;margin-bottom:12px"></div>' +
    '<div class="skeleton h-2" style="width:100%;margin-bottom:8px"></div>' +
    '<div class="skeleton h-2" style="width:100%;margin-bottom:8px"></div>' +
    '<div class="skeleton h-2" style="width:80%"></div>';
}

/**
 * V6.7 J64：能力进度最近一次拉到的数据，供详情抽屉复用（抽屉不再自己发一次 IPC）。
 * 只读缓存，`_loadCapabilityCardAsync` 每次刷新时覆盖。
 */
var _dashCapDataCache = null;
var _dashSelectedProcess = '';
var _dashEngineEntries = [];
var _dashEngineWithCapability = false;
var _dashCapabilityGeneration = 0;

async function _loadCapabilityCardAsync() {
  // V6.8 S5-1：能力进度并入本厂数据引擎卡，只有 #dashCapMini 这一个出口
  var slot = document.getElementById('dashCapMini');
  if (!slot) return;
  var generation = ++_dashCapabilityGeneration;
  var capData = null;
  try { capData = await _fetchCapabilityProgress(); } catch (_e) { /* 离线静默 */ }
  if (generation !== _dashCapabilityGeneration) return;
  _dashCapDataCache = capData;
  slot = document.getElementById('dashCapMini');
  if (!slot) return;
  slot.innerHTML = _capabilityMiniContent(capData);
}

/**
 * V6.7 J64：能力就绪度详情抽屉。
 *
 * 缺陷背景：`_capabilityCard()`（8 项逐条、带 blockers、带"补齐证据 →"、文案分
 * 「生产证据已就绪 / 仅技术可运行 / 未达到技术下限」三态）挂在 `#dashCapCard` 上，
 * 而那个 slot 只由 `_splitLayout()` 产出，**`_splitLayout` 零调用方** ⇒ 这张卡永不进 DOM。
 * 用户唯一看得到的是迷你卡那句「N / 8 项已解锁」，而那个 N 是 `runnable`，
 * **整句没有任何 `production_ready` 的表示**——服务层 ✅、IPC ✅、渲染函数 ✅，就是进不了 DOM。
 *
 * 修法不是把旧三栏布局塞回来（F1 四行网格是现行设计），而是给这张写好的卡一个**可达入口**：
 * 迷你卡可点击 → 抽屉显示全部 8 项。
 */
window.dashOpenCapabilityDetail = async function () {
  var handle = (typeof window.gwDrawer === 'function') ? window.gwDrawer({
    title: t('能力就绪度'),
    subtitle: t('技术可运行与生产证据充分分开判定'),
    icon: 'cpu',
    width: '560px',
    body: '<div class="gw-card" style="padding:20px">' + _capabilityCardSkeleton() + '</div>',
  }) : null;
  if (!handle) return;
  var capData = _dashCapDataCache;
  if (!capData) {
    try { capData = await _fetchCapabilityProgress(); } catch (_e) { capData = null; }
    _dashCapDataCache = capData;
  }
  var bodyEl = handle.el && handle.el.querySelector('.gw-drawer-body');
  if (bodyEl) bodyEl.innerHTML = _capabilityCard(capData);
};

/**
 * V6.7 J69：就地冻结某能力的生产门槛。
 *
 * 此前 8 项里只有 `model_qualification` 有冻结入口（`mlReadinessConfigService` 的
 * CAPABILITY 写死），另外 7 项的 `production_ready` 结构性恒 false，而界面还把用户
 * 指向「模型治理 → 预声明门槛」——那里根本没有它们的按钮。
 *
 * ⚠ 维度（要不要 target_fields / OOD）**从服务端下发的能力项里取**，不在渲染层另抄契约。
 */
window.dashFreezeCapabilityThreshold = async function (capabilityKey) {
  var visit = window._pageVisit, scope = _dashCapDataCache;
  function current() {
    return !!visit && _isPageVisit(visit) && visit.pageId === 'page-dashboard' && scope === _dashCapDataCache &&
      currentUserInfo && currentUserInfo.role === 'admin' && window.__securityProfile === 'controlled';
  }
  if (!current()) return;
  var items = (_dashCapDataCache && _dashCapDataCache.items) || [];
  var item = items.filter(function (i) { return i && i.key === capabilityKey; })[0];
  if (!item) { showToast(t('读不到该能力的就绪度，请先刷新驾驶舱'), 'error'); return; }
  // 门槛按模型版本隔离，先拿该工艺当前 active 模型。
  var processCode = item.process_code || (_dashCapDataCache && _dashCapDataCache.process_code);
  if (!processCode) { showToast(t('读不到当前工艺，无法冻结门槛'), 'error'); return; }
  var registry = null;
  try { registry = await window.api.modelRegistry.list(processCode); } catch (_e) { registry = null; }
  if (!current()) return;
  var rows = (registry && registry.ok && Array.isArray(registry.data)) ? registry.data : null;
  if (!rows) { showToast(t('读不到模型登记，无法冻结门槛（请重试或联系管理员）'), 'error'); return; }
  var activeRows = rows.filter(function (r) { return r && r.status === 'active'; });
  var active = activeRows.length === 1 ? activeRows[0] : null;
  if (!active) {
    // 「没有已发布模型」与「读不到登记」必须分开说——前者是业务状态，后者是故障。
    showToast(t('该工艺尚无已发布模型，生产门槛按模型版本隔离，请先激活正式模型'), 'error');
    return;
  }
  if (typeof window.mlFreezeThresholds !== 'function') {
    showToast(t('门槛冻结入口尚未加载，请刷新后重试'), 'error');
    return;
  }
  window.mlFreezeThresholds(active.id, capabilityKey, item.productionDimensions || null, item.runnableMinimum);
};

// F1：能力进度迷你卡内层（填入 #dashCapMini）
function _capabilityMiniContent(capData) {
  var selected = _dashEngineEntries.find(function (entry) { return entry.process_code === _dashSelectedProcess; });
  var titleHtml = '<div class="dash-bottom-mini-title">' + escapeHtml(t('能力进度')) +
    (selected ? ' · ' + escapeHtml(selected.process_name) : '') + '</div>';
  if (!capData || !capData.items || !capData.items.length) {
    return titleHtml + '<div class="dash-bottom-mini-value" style="color:var(--text-muted)">—</div>';
  }
  var items = capData.items;
  // V6.7 J64：**主数字给生产就绪数，不是 runnable**。
  // 此前主数字用的是 `unlocked = item.runnable`（技术可运行下限），文案还叫"已解锁"——
  // 首屏因此把"仅够跑通算法"说成了"能力可用"，而生产就绪口径当时是 0 / 8。
  // 两个口径都要露面，谁也不许顶替谁。
  var productionReady = items.filter(function(i) { return i.production_ready === true; }).length;
  var runnable = items.filter(function(i) { return i.runnable === true; }).length;
  var total = items.length;
  return titleHtml +
    '<div class="dash-bottom-mini-value">' + escapeHtml(String(productionReady)) +
      '<span style="font-size:0.65em;color:var(--text-muted);font-weight:400"> / ' + escapeHtml(String(total)) + '</span>' +
    '</div>' +
    '<div class="dash-bottom-mini-sub">' +
      escapeHtml(t('项生产证据已就绪')) +
      '<br><span style="color:var(--text-muted)">' +
        escapeHtml(t('技术可运行 {n} / {total}', { n: runnable, total: total })) +
      '</span>' +
    '</div>';
}

// ── D2：数字滚动动画（CSS/rAF）─────────────────────────────────────────────────
function _numRoll(displayText) {
  // 纯 CSS 自带 tabular-nums，实际数字直接输出即可。
  // 动画通过初始 opacity:0 + transition 实现淡入滚动效果（无库）。
  return '<span class="dash-num-roll">' + escapeHtml(String(displayText)) + '</span>';
}

// ── D2：域场景展开视图 ──────────────────────────────────────────────────────────
function _sceneDomainView(scene, data) {
  var back = '<div style="margin-bottom:14px">' +
    '<button class="gw-btn-outline" ' + gwAction('dash.switchScene', 'global') + '>' + icon('arrow-left', { size: 13 }) + ' ' + t('返回总览') + '</button>' +
  '</div>';
  if (scene === 'economics') return back + _sceneDomainEconomics(data && data.economics);
  if (scene === 'scaleup')   return back + _sceneDomainScaleup(data && data.scaleup);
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
        '<div class="text-xs text-gray-500">' + escapeHtml(snap.task_code || snap.task_name || '') + ' · ' + escapeHtml(formatUtcDate(snap.created_at)) + '</div>'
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

function _dashScaleupReadError(scope) {
  return '<div class="dash-na" role="status">' + escapeHtml(t('读取失败')) +
    ' <button type="button" class="btn btn-outline btn-sm" ' + gwAction('dash.retryScaleupRead', scope) + '>' +
    escapeHtml(t('重试')) + '</button></div>';
}

function _sceneDomainScaleup(scaleup) {
  var enterBtn = '<button class="gw-btn primary" ' + gwAction('dash.switchPage', 'page-scaleup-center') + '>' + icon('external-link', { size: 13 }) + ' ' + t('进入放大中心') + '</button>';
  // sceneSummary 的空项目是 { available: false, projects: [] }，查询异常也会返回 available: false。
  if (!scaleup || !Array.isArray(scaleup.projects) || 'reason' in scaleup ||
      scaleup.available !== (scaleup.projects.length > 0)) {
    return _dashScaleupReadError('projects');
  }
  if (!scaleup.projects.length) {
    return '<div class="gw-card" style="padding:18px">' + gwEmptyState({ icon: 'flask', title: t('暂无放大项目'), reason: t('在放大中心创建第一个项目开始小→中→生产推演'), actions: [{ label: t('进入放大中心'), onclick: 'switchPage(\'page-scaleup-center\')', variant: 'primary' }] }) + '</div>';
  }
  var rows = scaleup.projects.map(function(p) {
    var run = p.latest_run;
    var oodTag = run && run.ood ? '<span class="gw-tag tag-danger">' + t('超训练域') + '</span>' : '';
    var fp = run && run.risk_screening_index != null ? '<span class="mono-num">' + escapeHtml(parseFloat(run.risk_screening_index).toFixed(2)) + ' / 1.00</span>' : '—';
    var roi = run && run.roi != null ? '<span class="mono-num">' + escapeHtml(String(parseFloat(run.roi).toFixed(2))) + '</span>' : '—';
    return '<tr><td>' + escapeHtml(p.name || '') + '</td><td>' + oodTag + '</td><td>' + fp + '</td><td>' + roi + '</td></tr>';
  }).join('');
  // sceneSummary.latest_run 和 familySummary 都只聚合 scaleup_runs，并非新推演任务。
  var history = ' · ' + escapeHtml(t('历史推演（旧）'));
  return '<div class="gw-card" style="padding:14px">' +
    '<div style="font-weight:700;margin-bottom:10px">' + t('项目列表') + history + '</div>' +
    '<div class="table-wrap"><table class="data-table"><thead><tr><th>' + t('项目名') + '</th><th>OOD</th><th>' + t('风险筛查指数') + '</th><th>ROI</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
  '</div>' +
  '<div class="gw-card data-panel" style="padding:14px;margin-top:12px">' +
    '<div style="font-weight:700;margin-bottom:10px">' + t('推演族速览') + history + '</div>' +
    '<div id="dashFamilyBox">' + t('加载中…') + '</div>' +
  '</div>' +
  '<div style="margin-top:12px;text-align:right">' + enterBtn + '</div>';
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
  // V6.7 A2：--primary 当年从未定义，取空后回退 'currentColor'，而 Canvas 2D 不认该关键字，
  // 赋值被静默丢弃 → 迷你折线恒为默认黑（真机实测为纯黑）。
  ctx.strokeStyle = themeColor('--primary');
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
  return '<div class="table-wrap"><table class="data-table"><thead><tr><th>' + t('推演族') + '</th><th>' + t('命中率趋势') + '</th><th class="col-num">' + t('CI 收窄') + '</th><th>' + t('最近偏差') + '</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
}

window._dashLoadFamilyBox = async function() {
  var box = document.getElementById('dashFamilyBox');
  if (!box) return;
  box.innerHTML = escapeHtml(t('加载中…'));
  var families = null;
  try { families = _dashReadData(await window.api.scaleup.familySummary()); } catch (_e) { /* unknown */ }
  if (document.getElementById('dashFamilyBox') !== box) return;
  if (!Array.isArray(families)) {
    box.innerHTML = _dashScaleupReadError('family');
    return;
  }
  box.innerHTML = _dashFamilyRowsHtml(families);
  var eligible = (families || []).filter(function(f) { return f && f.run_count >= 2; }).slice(0, 5);
  eligible.forEach(function(f, idx) {
    var canvas = document.getElementById('dashFamSpark_' + idx);
    if (canvas) _dashFamilySparkline(canvas, f.hit_rate_series);
  });
};

// ── V6.8 S5-1（R25）：待办块 ────────────────────────────────────────────────────
// 把原来分散的「风险预警与待办行动」「顶栏分析发现汇聚页」收成驾驶舱里一块：
//   四类待办（待专家决策 / 待填报反馈 / 导入例外 / 待确认草稿规则）各一行，带数量与直达按钮；
//   下面一小节「分析发现」列出任务派生的最新几条发现（物理拦截 / 验证存疑 / 待决策），可就地确认。
// 顶栏角标点击回到这里（window.dashOpenTodo）；独立的汇聚页不再有任何入口。
function _todoCount(v) { return (typeof v === 'number' && isFinite(v) && v >= 0) ? v : null; }

/** 纯函数：五类待办的行模型（便于测试）。导入例外只有管理员能处理，操作员视图不出这一行。 */
window.dashTodoModel = function (d, isOperator) {
  d = d || {};
  var imp = d.importExc && typeof d.importExc === 'object' ? d.importExc : null;
  var rows = [
    { kind: 'decision', label: '待专家人工决策', button: '去处理', tone: 'danger', count: _todoCount(d.pendingDec), action: 'dash.switchPage', arg: 'page-decision-center' },
    { kind: 'feedback', label: '待填报执行反馈', button: '去填报', tone: 'warning', count: _todoCount(d.pendingFb), action: 'dash.switchPage', arg: 'page-feedback-center' },
  ];
  if (!isOperator) {
    rows.push({ kind: 'import_exception', label: '待处理导入例外（影响训练准入）', button: '去处理', tone: 'warning',
      count: _todoCount(imp ? imp.count : null), capped: !!(imp && imp.capped), action: 'dash.openImportExceptions', arg: '' });
  }
  rows.push({ kind: 'draft_rule', label: '待确认草稿规则（驳回沉淀）', button: '去确认', tone: 'warning', count: _todoCount(d.draftRules), action: 'dash.switchPage', arg: 'page-rules-center' });
  // V6.8 H14：执行反馈提交时由本地规则整理出的经验草稿，专家确认一次即入经验库（与决策页沉淀卡同一份数据）
  rows.push({ kind: 'experience_draft', label: '待确认经验草稿（执行反馈沉淀）', button: '去确认', tone: 'warning', count: _todoCount(d.expDrafts ? d.expDrafts.count : null), action: 'dash.openExperienceDrafts', arg: '' });
  var total = rows.some(function (r) { return r.count === null; }) ? null
    : rows.reduce(function (sum, r) { return sum + r.count; }, 0);
  return { rows: rows, total: total };
};

function _todoRow(row) {
  var color = row.tone === 'danger' ? 'var(--danger)' : 'var(--warning)';
  var right;
  if (row.count === null) {
    right = '<span>' + _dashTodoReadUnavailable() + '</span>';
  } else if (!row.count) {
    right = '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('无')) + '</span>';
  } else {
    right = '<button class="dash-action-btn" style="background:' + color + '" ' + gwAction(row.action, row.arg) + '>' +
      escapeHtml(t(row.button)) + ' <span class="dash-action-badge">' + escapeHtml(_fmt(row.count) + (row.capped ? '+' : '')) + '</span></button>';
  }
  return '<div class="dash-risk-row" data-todo-kind="' + escapeHtml(row.kind) + '" data-todo-count="' + (row.count === null ? '' : escapeHtml(String(row.count))) + '" style="border-left-color:' + color + '">' +
    '<span class="dash-risk-label">' + escapeHtml(t(row.label)) + '</span>' + right + '</div>';
}

/** 在办任务与本周新建（原指标条里留下的两个数，并进待办块标题行）。 */
function _todoStats(tasks) {
  if (!Array.isArray(tasks)) return '<span class="dash-todo-stat">' + _dashTodoReadUnavailable() + '</span>';
  var weekAgo = new Date(Date.now() - _WEEK_MS).toISOString();
  var open = tasks.filter(function (x) { return x.task_status && _CLOSED_STATUSES.indexOf(x.task_status) === -1; }).length;
  var fresh = tasks.filter(function (x) { return x.created_at && x.created_at >= weekAgo; }).length;
  return '<span class="dash-todo-stat" data-todo-stat="in_progress">' +
    escapeHtml(t('在办任务 {n}', { n: _fmt(open) })) + ' · ' + escapeHtml(t('本周新建 {n}', { n: fresh })) + '</span>';
}

var _DASH_FINDING_SEV = {
  critical: { tag: 'tag-high',   label: '物理拦截' },
  high:     { tag: 'tag-medium', label: '验证存疑' },
  medium:   { tag: 'tag-normal', label: '待决策' },
};

function _todoFindingRow(f) {
  var sev = _DASH_FINDING_SEV[f.severity] || _DASH_FINDING_SEV.medium;
  var taskId = parseInt(String(f.taskId), 10);
  return '<div class="dash-risk-row" data-todo-finding="' + escapeHtml(String(f.findingKey || '')) + '">' +
    '<span class="gw-tag ' + escapeHtml(sev.tag) + '">' + escapeHtml(t(sev.label)) + '</span>' +
    '<div style="flex:1;min-width:0">' +
      '<div class="txt-1line" style="font-weight:500">' + escapeHtml(t(f.title)) + '</div>' +
      '<div class="txt-1line" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
        escapeHtml(String(f.taskCode || '')) + (f.taskName ? ' · ' + escapeHtml(String(f.taskName)) : '') + '</div>' +
    '</div>' +
    '<button class="btn btn-outline btn-sm" ' + gwAction('dash.openFinding', taskId) + '>' + escapeHtml(t('前往决策')) + '</button>' +
    '<button class="btn btn-outline btn-sm" ' + gwAction('dash.ackFinding', String(f.findingKey || '')) + '>' + escapeHtml(t('确认')) + '</button>' +
  '</div>';
}

function _todoFindings(data) {
  var head = '<div class="dash-risk-label" style="margin:12px 0 6px;font-weight:600">' + escapeHtml(t('分析发现')) + '</div>';
  if (!data || typeof data !== 'object') {
    return '<div data-todo-section="findings">' + head + '<div class="dash-na">' + _dashTodoReadUnavailable() + '</div></div>';
  }
  var counts = data.counts || {};
  var active = (data.findings || []).filter(function (f) { return f && f.ackState !== 'muted' && f.ackState !== 'acknowledged'; }).slice(0, 6);
  // V6.8 S5-3（S5-1 复核移交）：汇聚页撤入口后，批量确认在这里补一个「全部确认」，只作用于下面列出的这些发现
  if (active.length) {
    head = '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin:12px 0 6px">' +
      '<div class="dash-risk-label" style="font-weight:600">' + escapeHtml(t('分析发现')) + '</div>' +
      '<button class="btn btn-outline btn-sm" data-todo-ack-all="1" ' +
        gwAction('dash.ackAllFindings', active.map(function (f) { return String(f.findingKey || ''); })) + '>' +
        escapeHtml(t('全部确认')) + '</button></div>';
  }
  var tags = '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">' +
    '<span class="gw-tag tag-high">' + escapeHtml(t('物理拦截')) + ' ' + (parseInt(String(counts.critical), 10) || 0) + '</span>' +
    '<span class="gw-tag tag-medium">' + escapeHtml(t('验证存疑')) + ' ' + (parseInt(String(counts.high), 10) || 0) + '</span>' +
    '<span class="gw-tag tag-normal">' + escapeHtml(t('待决策')) + ' ' + (parseInt(String(counts.medium), 10) || 0) + '</span>' +
  '</div>';
  var body = active.length
    ? active.map(_todoFindingRow).join('')
    : '<div class="dash-na">' + escapeHtml(t('当前无待办发现')) + '</div>';
  var more = (parseInt(String(counts.total), 10) || 0) > active.length
    ? '<div class="dash-na" style="margin-top:4px">' + escapeHtml(t('仅显示最近 {n} 条', { n: active.length })) + '</div>' : '';
  return '<div data-todo-section="findings">' + head + tags + body + more + '</div>';
}

function _todoCard(d, isOperator) {
  var model = window.dashTodoModel(d, isOperator);
  var retry = !d.findings || !Array.isArray(d.tasks) || model.total === null
    ? ' <button class="btn btn-outline btn-sm" ' + gwAction('dash.retryRead') + '>' + escapeHtml(t('重试')) + '</button>' : '';
  return '<div class="gw-card dash-block dash-block--todo" id="dashTodo" data-dash-block="todo" tabindex="-1">' +
    '<div class="dash-sec-title is-danger"><span class="dot-glow"></span><span class="txt">' + escapeHtml(t('待办')) + '</span>' + _todoStats(d.tasks) + retry + '</div>' +
    model.rows.map(_todoRow).join('') +
    _todoFindings(d.findings) +
  '</div>';
}

// 待办「分析发现」的「全部确认」。范围 = 当前列出的这几条：
//   · 确认时重新取一次未处理总数——总数恰好等于列出的条数（没有被截掉的、也没有新冒出来的），
//     才走汇聚页既有的批量确认通道（attention:bulkAck，单事务，逐条做权限检查，无权的如实计数）；
//   · 否则（列表被截断或有新发现）逐条确认列出的那几条（attention:setAck），绝不顺带确认没列出的。
window.dashAckAllFindings = function (findingKeys) {
  var keys = (Array.isArray(findingKeys) ? findingKeys : []).map(String).filter(function (k) { return /^rec:[1-9]\d*$/.test(k); });
  if (!keys.length) { showToast(t('当前没有可确认的发现'), 'info'); return; }
  showConfirmModal(t('将确认当前列出的 {n} 条未处理发现。此操作只标记已确认，不会自动采纳建议或改变任务状态。', { n: keys.length }), async function () {
    var acked = 0, denied = 0;
    try {
      var fresh = await window.api.attention.getOutstanding({ limit: 6, outstandingOnly: true });
      var fd = (fresh && fresh.ok !== false) ? (fresh.data || fresh) : null;
      var total = fd && fd.counts ? (parseInt(String(fd.counts.total), 10) || 0) : -1;
      if (total === keys.length) {
        var res = await window.api.attention.bulkAck({});
        if (!res || res.ok === false) { showToast(gwApiErr(res, t('批量确认失败')), 'error'); return; }
        acked = (res.data || {}).acked || 0; denied = (res.data || {}).denied || 0;
      } else {
        for (var i = 0; i < keys.length; i++) {
          var r = await window.api.attention.setAck({ findingKey: keys[i], state: 'acknowledged' });
          if (r && r.ok === false) denied++; else acked++;
        }
      }
    } catch (e) { showToast(gwApiErr(e, t('批量确认失败')), 'error'); return; }
    if (denied > 0) showToast(t('已确认 {n} 条；另有 {d} 条因无权限未处理', { n: acked, d: denied }), 'warning');
    else showToast(t('已确认 {n} 条发现', { n: acked }), 'success');
    if (window.refreshAttentionBadge) window.refreshAttentionBadge();
    renderDashboard();
  });
};

// 顶栏「分析发现」角标点击：回驾驶舱全局场景并定位到待办块（独立汇聚页已不再作为入口）
var _dashFocusTodoPending = false;
window.dashOpenTodo = function () {
  _dashScene = 'global';
  _dashFocusTodoPending = true;
  switchPage('page-dashboard');
};
function _focusTodoIfRequested() {
  if (!_dashFocusTodoPending) return;
  _dashFocusTodoPending = false;
  var el = document.getElementById('dashTodo');
  if (!el) return;
  if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start' });
  if (typeof el.focus === 'function') el.focus();
}

// 待办里「导入例外」的数据：未处理且阻断 / 严重（影响训练准入）的质量例外。与「处理质量例外」抽屉默认筛选同口径，
// 上限 500 条（服务端上限），达到上限时数字后加「+」。
async function _fetchImportExceptions() {
  var r = await window.api.dataQuality.listEvents({ resolved: false, severities: ['critical', 'major'], limit: 500 });
  if (!r || !r.ok || !Array.isArray(r.data)) return null;
  return { count: r.data.length, capped: r.data.length >= 500 };
}
// 待办里「分析发现」的数据：顶栏角标同一个来源（任务派生的静态快照），取最近几条。
async function _fetchFindings() {
  var data = _dashReadData(await window.api.attention.getOutstanding({ limit: 6, outstandingOnly: true }));
  return data && Array.isArray(data.findings) && data.counts && ['total', 'critical', 'high', 'medium'].every(function (key) {
    return _dashCount(data.counts[key]) !== null;
  }) ? data : null;
}

// ── 数据拉取函数（沿用原版，逐项独立失败安全）─────────────────────────────────
// ── S1-6：开工清单（管理员）────────────────────────────────────────────────────
// 装机后要做的五件事，按库状态自动打勾，每项一个直达按钮；全部完成后整张卡自动隐藏。
// 读不到某项状态时按「未完成」处理（宁可多提示一次，不虚报已就绪）。
async function _fetchStartupState() {
  var state = { license: null, processes: null, providers: null, batches: null, tasks: null };
  var jobs = [
    ['license', function () { return window.api.license.getStatus(); }, function (r) { return !!(r && r.valid); }],
    ['processes', function () { return window.api.graph.listProcesses(); }, function (r) {
      var list = (r && r.ok && Array.isArray(r.data)) ? r.data : (Array.isArray(r) ? r : []); return list.length > 0; }],
    ['providers', function () { return window.api.model.listProviders(); }, function (r) {
      return (Array.isArray(r) ? r : []).some(function (p) { return p && p.enabled; }); }],
    ['batches', function () { return window.api.historian.listBatches(); }, function (r) {
      var list = (r && r.ok && Array.isArray(r.data)) ? r.data : (Array.isArray(r) ? r : []); return list.length > 0; }],
    ['tasks', function () { return window.api.task.list({ limit: 1, offset: 0 }); }, function (r) {
      var list = (r && r.tasks) ? r.tasks : (Array.isArray(r) ? r : []); return list.length > 0; }],
  ];
  await Promise.all(jobs.map(function (job) {
    return Promise.resolve().then(job[1]).then(function (r) { state[job[0]] = job[2](r); }).catch(function () { state[job[0]] = false; });
  }));
  return state;
}

// ── V6.8 S3-4（R18）：「本厂数据引擎」只读卡 ──────────────────────────────────────
// 驾驶舱唯一的模型状态入口（模型治理页已撤出导航）。**无按钮**：引擎全自动，人只看不点。
// 数据来自主进程 mlEngine:status（S3-c 的 ml_engine_state / ml_engine_runs + 在岗模型 + 冷启动计数）。
// 文案只按 phase 与原因码映射成人话；引擎自己写的 reason_text 带窗口号、字段编码，属审计口径，不上卡片。
function _engineReasonText(code) {
  switch (code) {
    case 'ML_ENGINE_NO_REPEATABILITY': return t('化验室还没给出该工艺目标指标的重复性，无法确定精度门槛');
    case 'ML_ENGINE_TRAINING_BLOCKED': return t('样本没有通过训练前的准入检查');
    case 'ML_ENGINE_NO_TRAINING_RUN': return t('这一轮没有产生训练结果');
    case 'ML_ENGINE_TRAINING_FAILED': return t('训练没有成功');
    case 'ML_ENGINE_REGISTER_BLOCKED': return t('训练出的候选模型未能登记');
    case 'ML_ENGINE_TRAINING_SCOPE_MISMATCH': return t('训练收据不唯一或不属于当前工艺，请核对后重试');
    case 'ML_ENGINE_FREEZE_REFUSED': return t('候选模型的验证门槛未能锁定');
    case 'ML_ENGINE_ABS_ERROR_P95_MISSING': return t('样本量不足，评估不出预测误差');
    case 'ML_ENGINE_NO_FROZEN_THRESHOLDS': return t('候选模型缺少验证门槛');
    case 'ENGINE_UNEXPECTED_ERROR': return t('引擎遇到意外情况，请检查服务状态');
    case 'SHADOW_ACCUMULATING': return t('真实任务的比对观测还不够');
    case 'SHADOW_NO_OOD_JUDGEMENT': return t('比对观测里还缺少「是否超出应用范围」的判定');
    case 'QUALIFICATION_NOT_MET': return t('验证指标暂未达到上岗门槛');
    case 'ML_FEATURE_SCHEMA_DRIFT': return t('数据口径发生了变化');
    case 'COVERAGE_BELOW_THRESHOLD': return t('预测区间的实际覆盖率低于门槛');
    default: return '';
  }
}
// 这些原因码是正常推进，不当作「为什么还没上岗」的阻碍说明
var _ENGINE_PLAIN_CODES = { ACCUMULATING: 1, SHADOW_STARTED: 1, ACTIVATED: 1 };

async function _fetchEngineStatus() {
  var pr = await window.api.graph.listProcesses();
  var list = (pr && pr.ok && Array.isArray(pr.data)) ? pr.data : (Array.isArray(pr) ? pr : []);
  var out = [];
  for (var i = 0; i < list.length && i < 6; i++) {
    var p = list[i] || {};
    var code = typeof p === 'string' ? p : (p.process_code || '');
    if (!code) continue;
    var entry = { process_code: code, process_name: (typeof p === 'object' && (p.process_name || p.name)) || t('工艺'), data: { read_unavailable: true } };
    try {
      var r = await window.api.ml.engineStatus(code);
      if (r && r.ok && r.data) entry.data = r.data;
    } catch (e) { /* 工艺仍可选择，状态读不到保持未知 */ }
    out.push(entry);
  }
  return out;
}

function _engineTime(iso) {
  var s = String(iso || '');
  return s ? s.slice(0, 16).replace('T', ' ') : '';
}

// 一个工艺的卡片内容：{ tagClass, headline, lines[] }。纯函数，门直接断言它。
window.dashEngineCardModel = function (st) {
  st = st || {};
  if (st.read_unavailable) return { tagClass: 'tag-draft', headline: t('暂无法读取'),
    lines: [t('引擎状态暂无法读取，请稍后刷新')], controlled: true };
  var phase = st.phase || 'NOT_STARTED';
  var lines = [];
  var tagClass = 'tag-draft';
  var headline;
  var prog = st.progress && st.progress.required > 0 ? st.progress : null;
  // V6.8 S3-4 复核 R1：档位缺省按受控档（与服务端同口径 fail-closed）
  var controlled = st.security_profile !== 'single_user';
  var automatic = !controlled && st.engine_enabled === true;
  var reasonCode = st.reason_code || (st.last_run && st.last_run.reason_code) || null;
  var reasonText = (reasonCode && !_ENGINE_PLAIN_CODES[reasonCode]) ? _engineReasonText(reasonCode) : '';

  if (phase === 'QUALIFIED') {
    tagClass = 'tag-success';
    headline = t('已上岗');
    var am = st.active_model || {};
    lines.push(t('登记版本：{v}', { v: am.model_version || '' }) + (am.activated_at ? t('，{d} 起生效', { d: _engineTime(am.activated_at) }) : ''));
    lines.push(t('此处为登记状态；本次是否引用以分析记录为准。'));
    if (st.candidate_in_shadow) lines.push(automatic ? t('新版本模型正在影子期验证，不影响正式分析') : t('已登记影子期候选，未确认比对进度'));
  } else if (phase === 'TRAINING') {
    tagClass = 'tag-calling';
    headline = automatic ? t('训练中') : t('训练状态待核实');
    lines.push(automatic ? t('引擎正在整理本厂样本并训练，完成后结果会显示在这里，无需操作') : t('最近记录为训练中，请先核对服务状态。'));
  } else if (phase === 'SHADOW') {
    tagClass = 'tag-warning';
    headline = automatic ? t('影子期验证中') : t('影子期记录');
    lines.push(automatic ? t('候选模型已训练完成，正在用真实任务悄悄比对，不影响正式分析') : t('最近记录为影子期，未确认比对进度。'));
    if (prog) lines.push(automatic ? t('已验证 {cur} / {req} 条', { cur: prog.current, req: prog.required })
      : t('上次已验证 {cur} / {req} 条', { cur: prog.current, req: prog.required }));
    if (reasonText) lines.push(t('还差：{r}', { r: reasonText }));
  } else if (phase === 'ACCUMULATING') {
    headline = t('积累数据中');
    if (prog) lines.push(automatic ? t('已有 {cur} / {req} 条可配对样本，数据够了会自动开始训练', { cur: prog.current, req: prog.required })
      : t('已有 {cur} / {req} 条可配对样本', { cur: prog.current, req: prog.required }));
    else lines.push(automatic ? t('本厂数据还在积累，够了会自动开始训练') : t('当前记录：样本尚未积累完成'));
    if (reasonText) lines.push(t('还差：{r}', { r: reasonText }));
  } else if (phase === 'FAILED') {
    tagClass = 'tag-danger';
    headline = t('上一轮未通过');
    lines.push(t('本厂模型暂时没有上岗，分析按「本次无本厂历史数据支撑」披露'));
    lines.push(reasonText ? t('原因：{r}', { r: reasonText }) : t('原因已记入审计日志'));
  } else if (phase === 'RETIRED') {
    tagClass = 'tag-danger';
    headline = t('已退回');
    lines.push(automatic ? t('原先上岗的本厂模型已自动退回，分析暂时回到「本次无本厂历史数据支撑」；数据够了会自动重新训练')
      : t('原先上岗的本厂模型已退回；本次是否引用以分析记录为准。'));
    if (reasonText) lines.push(t('原因：{r}', { r: reasonText }));
  } else {
    headline = t('未开始');
    if (automatic) lines.push(t('还没有可用于训练的本厂数据；导入历史数据和化验结果后，引擎会自动开始'));
  }
  var hint = st.sampling_hint;
  if (automatic && hint && typeof hint.field === 'string' && hint.field && hint.field.length <= 100) {
    if (hint.band === 'HIGH') lines.push(t('{field} 的高端工况样本较少', { field: hint.field }));
    if (hint.band === 'LOW') lines.push(t('{field} 的低端工况样本较少', { field: hint.field }));
  }
  if (controlled) lines.push(t('受控档不自动训练，模型由管理员在「模型治理」里人工治理'));
  else if (!automatic) lines.push(st.engine_enabled === false
    ? t('当前使用方式下，数据引擎不会自动运行') : t('数据引擎运行状态未确认，请先检查服务。'));

  [ ['paired_label_record_count', '已配对标签记录 {n} 条'],
    ['paired_sample_count', '生产合格训练样本 {n} 条'],
    ['paired_batch_count', '合格样本覆盖生产批次 {n} 个'],
    ['confirmed_production_batch_count', '已确认生产批次 {n} 个'],
    ['import_data_group_count', '导入数据分组 {n} 个'] ].forEach(function (item) {
    lines.push(st[item[0]] == null ? t(item[1], { n: t('暂无法读取') }) : t(item[1], { n: st[item[0]] }));
  });
  var last = st.last_run;
  if (last && last.status && phase !== 'TRAINING') {
    var resultText = last.status === 'SUCCEEDED' ? t('正常完成')
      : last.status === 'INTERRUPTED' ? (automatic ? t('中途被打断，下次会自动重来') : t('中途被打断'))
      : last.status === 'SKIPPED' ? t('本环境未运行')
      : t('未完成');
    var when = _engineTime(last.finished_at || st.updated_at);
    lines.push(t('上一轮：{r}', { r: resultText }) + (when ? ' · ' + when : ''));
  }
  return { tagClass: tagClass, headline: headline, lines: lines, controlled: controlled };
};

function _engineCard(entries, withCapability) {
  var hasEntries = Array.isArray(entries) && entries.length > 0;
  if (!hasEntries && !withCapability) return '';
  _dashEngineEntries = hasEntries ? entries : [];
  _dashEngineWithCapability = !!withCapability;
  if (!_dashEngineEntries.some(function (entry) { return entry.process_code === _dashSelectedProcess; })) {
    _dashSelectedProcess = _dashEngineEntries.length ? _dashEngineEntries[0].process_code : '';
    _dashCapDataCache = null;
  }
  var list = _dashEngineEntries.filter(function (entry) { return entry.process_code === _dashSelectedProcess; });
  var selector = _dashEngineEntries.length > 1 ? '<label>' + escapeHtml(t('查看工艺')) + ' <select class="form-select" ' + gwAction.on('change', 'dash.selectEngineProcess') + '>' +
    _dashEngineEntries.map(function (entry) { return '<option value="' + escapeHtml(entry.process_code) + '"' +
      (entry.process_code === _dashSelectedProcess ? ' selected' : '') + '>' + escapeHtml(entry.process_name) + '</option>'; }).join('') + '</select></label>' : '';
  var rows = list.map(function (entry) {
    var m = window.dashEngineCardModel(entry.data);
    var name = escapeHtml(String(entry.process_name || entry.process_code || ''));
    return '<div style="padding:6px 0;border-top:1px solid var(--border)">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:2px">' +
        '<span style="font-weight:600">' + name + '</span>' +
        '<span class="gw-tag ' + escapeHtml(m.tagClass) + '">' + escapeHtml(m.headline) + '</span>' +
      '</div>' +
      m.lines.map(function (line) {
        return '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(line) + '</div>';
      }).join('') +
    '</div>';
  }).join('');
  // 受控档的卡上允许有且只有这一个导航按钮（受控档不跑引擎，模型只能去模型治理人工治理）；单机档的卡保持无按钮
  var anyControlled = list.some(function (entry) { return window.dashEngineCardModel(entry.data).controlled; });
  var govButton = anyControlled
    ? '<div style="margin-bottom:4px"><button class="btn btn-outline btn-sm" ' + gwAction('dash.openModelGovernance') + '>' + escapeHtml(t('打开模型治理')) + ' →</button></div>'
    : '';
  // V6.8 S5-1：能力进度并入本卡（异步填入 #dashCapMini）。单机档只读；受控档整段可点，打开能力就绪度详情
  //（详情里的「预声明门槛」「补齐证据」是受控档人工治理的入口，单机档引擎全自动，不向用户发这些入口）。
  var capSlot = withCapability
    ? '<div id="dashCapMini" style="padding:6px 0;border-top:1px solid var(--border)"' +
        (anyControlled ? ' ' + gwAction('dash.openCapabilityDetail') + ' title="' + escapeHtml(t('点击查看能力就绪度详情')) + '"' : '') + '>' +
        '<div class="skeleton h-3" style="width:55%;margin-top:6px"></div></div>'
    : '';
  return '<div class="gw-card dash-block dash-block--engine" id="dashEngineCard" data-dash-block="engine" style="padding:10px 14px;font-size:calc(13px * var(--font-scale))">' +
    '<div style="font-weight:600;margin-bottom:4px">' + escapeHtml(t('本厂数据引擎')) + '</div>' +
    '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale));margin-bottom:4px">' +
      escapeHtml(t('查看当前工艺的样本、模型登记状态和最近一次运行结果。')) + '</div>' +
    selector + govButton + rows + capSlot + '</div>';
}

// ── V6.8 S3-7：一行「图谱可用于分析」──────────────────────────────────────────
// 只看基础就绪（拓扑 / 边分类 / 测点 / 计量质量 / 外发治理，E4 的 base_readiness_status），不看模型覆盖等进阶项。
// 每个已登记工艺一行：就绪显示 ✓；否则「还缺 N 项」，点击直达该工艺的组态检查逐项清单。读不到就不显示（不虚报就绪）。
async function _fetchGraphReadiness() {
  var pr = await window.api.graph.listProcesses();
  var list = (pr && pr.ok && Array.isArray(pr.data)) ? pr.data : (Array.isArray(pr) ? pr : []);
  var out = [];
  for (var i = 0; i < list.length && i < 6; i++) {
    var p = list[i] || {};
    var code = typeof p === 'string' ? p : (p.process_code || '');
    if (!code) continue;
    try {
      var r = await window.api.graph.getReadiness(code);
      if (r && r.ok && r.data) out.push({ process_code: code, process_name: (typeof p === 'object' && (p.process_name || p.name)) || code, data: r.data });
    } catch (e) { /* 单个工艺读不到：不显示该行 */ }
  }
  return out;
}

/** 纯函数：由就绪度结果算出一行的显示（便于测试）。缺项 = 基础检查里状态为 BLOCKED 或 WARNING 的项。 */
window.dashGraphReadinessRow = function (entry) {
  var data = (entry && entry.data) || {};
  var baseKeys = { TOPOLOGY_SCOPE: true, EDGE_CLASSIFICATION: true, MEASUREMENT_BINDING: true, MEASUREMENT_QUALITY: true, EXTERNAL_GOVERNANCE: true };
  var checks = Array.isArray(data.checks) ? data.checks : [];
  var missing = checks.filter(function (c) { return baseKeys[c && c.key] && (c.status === 'BLOCKED' || c.status === 'WARNING'); }).length;
  var ready = data.base_readiness_status === 'READY' && missing === 0;
  return { process_code: entry && entry.process_code, process_name: entry && entry.process_name, ready: ready, missing: ready ? 0 : Math.max(missing, 1) };
};

function _graphReadinessLine(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  var rows = entries.map(function (entry) {
    var row = window.dashGraphReadinessRow(entry);
    var name = escapeHtml(String(row.process_name || row.process_code || ''));
    return row.ready
      ? '<span style="margin-right:14px"><span style="color:var(--success)">✓</span> ' + name + ' ' + escapeHtml(t('图谱可用于分析')) + '</span>'
      : '<button class="btn btn-outline btn-sm" style="margin-right:8px" ' + gwAction('dash.graphReadinessCheck', row.process_code) + '>' +
          name + ' ' + escapeHtml(t('图谱还缺 {n} 项', { n: row.missing })) + '</button>';
  }).join('');
  return '<div class="gw-card dash-block dash-block--graph" id="dashGraphReadiness" data-dash-block="graph" style="padding:8px 14px;display:flex;align-items:center;flex-wrap:wrap;gap:4px;font-size:calc(13px * var(--font-scale))">' +
    '<span style="font-weight:600;margin-right:10px">' + escapeHtml(t('图谱可用于分析')) + '</span>' + rows + '</div>';
}

/** 纯函数：由状态算出清单五项（便于测试）。 */
window.dashStartupChecklist = function (state) {
  state = state || {};
  var items = [
    { key: 'license',   label: '导入许可证', done: state.license === true,   action: 'dash.startup.license',   button: '去导入' },
    { key: 'processes', label: '载入工艺包', done: state.processes === true, action: 'dash.startup.pack',      button: '去载入' },
    { key: 'model',     label: '配置大模型', done: state.providers === true, action: 'dash.startup.model',     button: '去配置' },
    { key: 'data',      label: '导入第一份数据', done: state.batches === true, action: 'dash.startup.data',   button: '去导入' },
    { key: 'task',      label: '建第一个分析任务', done: state.tasks === true, action: 'dash.startup.task',   button: '去新建' },
  ];
  return { items: items, allDone: items.every(function (i) { return i.done; }) };
};

function _startupChecklistCard(state, isOperator) {
  if (isOperator || !state) return '';
  var list = window.dashStartupChecklist(state);
  if (list.allDone) return '';
  var rows = list.items.map(function (item) {
    return '<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid var(--border)">' +
      '<span style="width:18px;text-align:center;color:' + (item.done ? 'var(--success)' : 'var(--text-muted)') + '">' + (item.done ? '✓' : '○') + '</span>' +
      '<span style="flex:1;font-size:calc(13px * var(--font-scale));' + (item.done ? 'color:var(--text-muted);text-decoration:line-through' : 'font-weight:600') + '">' + escapeHtml(t(item.label)) + '</span>' +
      (item.done ? '' : '<button class="btn btn-outline btn-sm" ' + gwAction(item.action) + '>' + escapeHtml(t(item.button)) + '</button>') +
    '</div>';
  }).join('');
  return '<div class="gw-card dash-block dash-block--startup" id="dashStartupChecklist" data-dash-block="startup" style="padding:12px 14px">' +
    '<div style="font-weight:600;margin-bottom:6px">' + escapeHtml(t('开工清单')) + '</div>' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + escapeHtml(t('完成下面几项，就可以开始分析了；全部完成后这张卡会自动隐藏。')) + '</div>' +
    rows + '</div>';
}

async function _fetchTasks() {
  return _dashTaskRows(await window.api.task.list({ limit: 500, offset: 0 }));
}
async function _fetchPendingDecisions() {
  var r = await window.api.task.list({ task_statuses: ['result_generated', 'awaiting_expert_decision'], limit: 500 });
  var arr = _dashTaskRows(r);
  return arr ? arr.length : null;
}
async function _fetchPendingFeedbacks() {
  var r = await window.api.task.list({ task_statuses: ['decision_finalized', 'awaiting_feedback'], limit: 500 });
  var arr = _dashTaskRows(r);
  return arr ? arr.length : null;
}
async function _fetchDraftRules() {
  var data = _dashReadData(await window.api.rule.countDraftRules());
  return _dashCount(typeof data === 'number' ? data : data && data.count);
}
async function _fetchExperienceDrafts() {
  var r = await window.api.experienceDraft.list();
  if (r && r.ok && r.data && _dashCount(r.data.count) !== null && Array.isArray(r.data.items)) {
    return { count: r.data.count, items: r.data.items };
  }
  return null;
}

// V6.8 H14：待确认经验草稿弹窗。每条给出来源任务、生成依据与将要入库的内容，专家「确认入库」一次即生效，
// 「忽略」后不再出现。文字一律转义；不露经验编码、任务编码等内部标识。
function _expDraftRowHtml(d) {
  var neg = d.polarity === 'negative';
  var accent = neg ? 'var(--danger)' : 'var(--success)';
  var actionLabel = neg ? t('禁止动作') : t('推荐动作');
  var actionVal = neg ? (d.forbidden_action || '') : (d.recommended_action || '');
  var signalLabel = neg ? t('风险信号') : t('成功信号');
  var signalVal = neg ? (d.risk_signal || '') : (d.success_signal || '');
  return '<div class="dash-exp-draft" data-exp-draft-id="' + escapeHtml(String(d.draft_id)) + '" style="border-left-color:' + accent + '">' +
    '<div style="font-weight:600;margin-bottom:4px">' + escapeHtml(d.experience_title || '') + '</div>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:6px">' + escapeHtml(d.basis_text || '') + '</div>' +
    '<div style="font-size:calc(12px * var(--font-scale));line-height:1.6"><b>' + escapeHtml(actionLabel) + '</b>：' + escapeHtml(actionVal) + '</div>' +
    (signalVal ? '<div style="font-size:calc(12px * var(--font-scale));line-height:1.6"><b>' + escapeHtml(signalLabel) + '</b>：' + escapeHtml(signalVal) + '</div>' : '') +
    '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px">' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('dash.expDraftIgnore', String(d.draft_id)) + '>' + escapeHtml(t('忽略')) + '</button>' +
      '<button class="btn btn-primary btn-sm" ' + gwAction('dash.expDraftConfirm', String(d.draft_id)) + '>' + escapeHtml(t('确认入库')) + '</button>' +
    '</div></div>';
}
window.dashExpDraftModalBody = function (items) {
  if (!items || !items.length) return '<div class="dash-na">' + escapeHtml(t('当前没有待确认的经验草稿')) + '</div>';
  return '<div style="padding:10px 12px;background:var(--bg-secondary);border-radius:6px;margin-bottom:12px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.6">' +
    escapeHtml(t('以下经验由系统按本地规则根据执行反馈整理，未使用大模型。确认后存入专家经验库，今后同类分析会自动提示；不需要的点「忽略」，之后不再出现。')) +
    '</div>' + items.map(_expDraftRowHtml).join('');
};
window.dashOpenExperienceDrafts = async function () {
  var data = await _fetchExperienceDrafts().catch(function () { return null; });
  if (!data) { if (typeof showToast === 'function') showToast(t('经验草稿暂时读取不了'), 'error'); return; }
  showModal(t('待确认经验草稿'), window.dashExpDraftModalBody(data.items), '<button class="btn btn-outline" ' + gwAction('dash.expDraftClose') + '>' + escapeHtml(t('关闭')) + '</button>', true);
};
window.dashExpDraftDecide = async function (draftId, confirm) {
  var id = parseInt(draftId, 10);
  var res;
  try {
    res = confirm ? await window.api.experienceDraft.confirm({ draft_id: id }) : await window.api.experienceDraft.ignore({ draft_id: id });
  } catch (e) { res = { ok: false, errorMsg: (e && e.message) || '' }; }
  if (!res || res.ok !== true) {
    if (typeof showToast === 'function') showToast((confirm ? t('确认失败：') : t('忽略失败：')) + gwApiErr(res, t('未知错误')), 'error');
  } else if (typeof showToast === 'function') {
    showToast(confirm ? t('已存入专家经验库') : t('已忽略这条经验草稿'), 'success');
  }
  var data = await _fetchExperienceDrafts().catch(function () { return null; });
  if (data && data.items.length) {
    var body = document.querySelector('#globalModal .modal-body');
    if (body) body.innerHTML = window.dashExpDraftModalBody(data.items);
  } else if (typeof closeModal === 'function') { closeModal(); }
  renderDashboard();
};
async function _fetchCapabilityProgress() {
  var code = _dashSelectedProcess;
  if (!code) return null;
  var r = await window.api.dashboard.getCapabilityProgress(code);
  return (r && r.ok && r.data && r.data.process_code === code) ? r.data : null;
}

// ── §B 能力就绪度卡（V6.1 M1）——区分算法可运行与生产证据充分 ────────────
function _capabilityCard(capData) {
  var html = '<div class="dash-sec-title" style="align-items:baseline"><span class="bar"></span><span class="txt">' + t('能力就绪度') + '</span><span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted);margin-left:8px;font-weight:400">' + t('技术可运行与生产证据充分分开判定') + '</span></div>';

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
    var runnable = item.runnable === true;
    var productionReady = item.production_ready === true;
    var mlBlocked = item.mlDependent && mlOffline;
    var labelTotal = Object.keys(item.verified_labels_by_target || {}).reduce(function(sum, key) {
      return sum + (parseInt(String(item.verified_labels_by_target[key]), 10) || 0);
    }, 0);
    var readinessFacts = t('独立批次') + ' ' + (item.independent_batch_count || 0) +
      ' · ' + t('已核验标签') + ' ' + labelTotal +
      ' · ' + t('时间跨度') + ' ' + (item.time_span_days || 0) + ' ' + t('天') +
      ' · ' + t('原料域') + ' ' + (item.raw_material_domain_count || 0) +
      ' · ' + t('工况域') + ' ' + (item.operating_domain_count || 0);
    var blockerText = (item.quality_blockers || []).slice(0, 3).map(function(blocker) {
      return t(blocker.code) + ' ×' + blocker.count;
    }).join('；');
    var firstAction = item.next_actions && item.next_actions.length ? item.next_actions[0] : null;
    // V6.7 J69：缺的是**门槛**还是**证据**，下一步完全不同——按 blocker 分开。
    var needsThreshold = (item.quality_blockers || []).some(function (b) {
      return b && b.code === 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING';
    });

    var barColor = productionReady ? 'var(--success)' : (runnable ? 'var(--warning)' : 'var(--primary)');
    var statusHtml;
    if (mlBlocked) {
      statusHtml = '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + t('ML 离线') + '</span>';
    } else if (productionReady) {
      statusHtml = '<span style="font-size:calc(11px*var(--font-scale));color:var(--success);font-weight:600">' + icon('check-circle', { size: 12 }) + ' ' + t('生产证据已就绪') + '</span>';
    } else if (runnable) {
      statusHtml = '<span style="font-size:calc(11px*var(--font-scale));color:var(--warning);font-weight:600">' + t('仅技术可运行') + '</span>';
    } else {
      statusHtml = '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + t('未达到技术下限') + '</span>';
    }

    html +=
      '<div style="display:flex;align-items:flex-start;gap:10px;padding:7px 0;border-bottom:1px solid var(--border)">' +
        '<div style="flex-shrink:0;padding-top:2px;color:' + (productionReady ? 'var(--success)' : 'var(--text-muted)') + '">' +
          icon('cpu', { size: 16 }) +
        '</div>' +
        '<div style="flex:1;min-width:0">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">' +
            '<span style="font-size:calc(13px*var(--font-scale));font-weight:500;color:var(--text-secondary)">' + escapeHtml(t(item.label)) + '</span>' +
            statusHtml +
          '</div>' +
          '<div style="height:4px;background:var(--border);border-radius:2px;margin-bottom:4px">' +
            '<div style="height:100%;width:' + pct + '%;background:' + barColor + ';border-radius:2px;transition:width .4s"></div>' +
          '</div>' +
          '<div style="display:flex;align-items:center;justify-content:space-between">' +
            '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted);line-height:1.45">' +
              (mlBlocked
                ? t('ML 离线，技术运行状态暂不可判定')
                : escapeHtml(t(item.statisticalUnit || item.unlockedDesc || ''))) +
              '<br>' + escapeHtml(readinessFacts) +
              (blockerText ? '<br><span style="color:var(--warning)">' + escapeHtml(blockerText) + '</span>' : '') +
              (!productionReady && item.degradation ? '<br>' + escapeHtml(t(item.degradation)) : '') +
            '</span>' +
            // V6.7 J69：缺生产门槛时，**就地给冻结入口**，不要只丢一句"去配置吧"。
            // 8 项现在全部可冻（契约派生 FREEZABLE_CAPABILITIES），此前只有
            // model_qualification 有入口，另外 7 项被指向一个不存在的按钮。
            (!productionReady && needsThreshold
              ? '<button class="btn btn-outline btn-sm" style="padding:2px 8px;font-size:calc(11px*var(--font-scale))" ' + gwAction('dash.freezeCapabilityThreshold', item.key) + '>' + escapeHtml(t('预声明门槛')) + ' →</button>'
              : (!productionReady && (((firstAction && firstAction.page) || item.gotoPage) !== 'page-ml-monitor' || window.__securityProfile !== 'single_user')   // S3-4：单机档模型治理已撤出导航，不向它发跳转按钮；受控档仍给
                ? '<button class="btn btn-outline btn-sm" style="padding:2px 8px;font-size:calc(11px*var(--font-scale))" ' + gwAction('dash.switchPage', (firstAction && firstAction.page) || item.gotoPage) + '>' + escapeHtml(t((firstAction && firstAction.label) || '补齐证据')) + ' →</button>'
                : '')) +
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
  'dash.selectEngineProcess': function (element, event) {
    var el = element || (event && event.target);
    // 委托器也会把控件作为 this 传入；只接受已登记工艺。
    if (!el && this && this.value != null) el = this;
    var code = el && el.value;
    if (!_dashEngineEntries.some(function (entry) { return entry.process_code === code; })) return;
    _dashSelectedProcess = code;
    _dashCapDataCache = null;
    ++_dashCapabilityGeneration;
    var card = document.getElementById('dashEngineCard');
    if (card) card.outerHTML = _engineCard(_dashEngineEntries, _dashEngineWithCapability);
    _loadCapabilityCardAsync();
  },
  'dash.retryScaleupRead': function (scope) {
    if (_dashScene !== 'scaleup' || !_dashSceneLicensed('scaleup')) return;
    if (scope === 'family') return window._dashLoadFamilyBox();
    if (scope === 'projects') return _loadDashboard();
  },
  // V6.8 S5-1：待办块
  'dash.retryRead': function () {
    if (typeof window.refreshAttentionBadge === 'function') window.refreshAttentionBadge();
    return _loadDashboard();
  },
  'dash.openFinding': function (taskId) {
    return window.openDecisionForTask(taskId);
  },
  // 全部确认：先弹确认窗说明条数；只作用于当前列出的未处理发现（findingKeys 来自按钮渲染时的列表）
  'dash.ackAllFindings': function (findingKeys) { window.dashAckAllFindings(findingKeys); },
  'dash.ackFinding': async function (findingKey) {
    var visit = window._pageVisit, result;
    try { result = await window.api.attention.setAck({ findingKey: findingKey, state: 'acknowledged' }); }
    catch (_) { result = null; }
    if (visit !== window._pageVisit || (visit && !_isPageVisit(visit))) return;
    if (!result || result.ok !== true) { showToast(gwApiErr(result, t('操作失败')), 'error'); return; }
    if (window.refreshAttentionBadge) window.refreshAttentionBadge();
    renderDashboard();
  },
  // 导入例外：直接打开「处理质量例外」抽屉（数据接入页同一个抽屉，默认筛选阻断 + 严重）；抽屉脚本未加载时退回到数据接入页
  'dash.openImportExceptions': function () {
    if (typeof window.dgQOpenResolve === 'function') window.dgQOpenResolve();
    else switchPage('page-data-gateway');
  },
  // V6.8 H14：待确认经验草稿
  'dash.openExperienceDrafts': function () { window.dashOpenExperienceDrafts(); },
  'dash.expDraftConfirm': function (id) { window.dashExpDraftDecide(id, true); },
  'dash.expDraftIgnore': function (id) { window.dashExpDraftDecide(id, false); },
  'dash.expDraftClose': function () { if (typeof closeModal === 'function') closeModal(); },
  // S1-6 开工清单直达按钮
  'dash.startup.license': function () { switchPage('page-license-center'); },
  'dash.graphReadinessCheck': function (processCode) {
    window._pgPendingConfigCheck = { processCode: String(processCode || '') };
    switchPage('page-process-graph');
  },
  'dash.startup.pack': function () { if (typeof window.onboardingOpen === 'function') window.onboardingOpen({ sourcePage: 'page-dashboard' }); },
  'dash.startup.model': function () {
    switchPage('page-settings', { settingsTab: 'model_config' });
  },
  'dash.startup.data': function () { window._dgPipelineView = 'operator'; switchPage('page-data-gateway'); },
  'dash.startup.task': function () {
    switchPage('page-task-center');
    setTimeout(function () { if (typeof showCreateTaskModal === 'function') showCreateTaskModal(); }, 80);
  },

  'dash.switchPage':          function (page) {
    // V6.8 S6-1：规则与约束页默认开「参数边界」；待办里的「待确认草稿规则」要落在约束规则列表
    if (page === 'page-rules-center' && typeof window.openRulesCenterTab === 'function') { window.openRulesCenterTab('rules'); return; }
    switchPage(page);
  },
  // V6.8 S3-4 复核 R1：受控档引擎卡上唯一的导航按钮
  'dash.openModelGovernance': function () { switchPage('page-ml-monitor'); },
  // V6.7 J64：能力就绪度详情（8 项三态）。此前那张卡是死代码，进不了 DOM。
  'dash.openCapabilityDetail': function () { window.dashOpenCapabilityDetail(); },
  // V6.7 J69：就地冻结该能力的生产门槛（8 项全部可冻，不再只有 model_qualification）。
  'dash.freezeCapabilityThreshold': function (capabilityKey) { window.dashFreezeCapabilityThreshold(capabilityKey); },
  'dash.switchScene':         function (sceneKey) { dashSwitchScene(sceneKey); },
  'dash.openScaleupProject':  function (pid) { openScaleupProject(pid); },
});
