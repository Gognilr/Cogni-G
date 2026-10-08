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
  // V6.7 J70：改为**按名取值**。原来是 `val(0)…val(14)` 的位置索引——
  // 增删任何一项都要手工重排后面全部下标，错一位是静默的（拿到别人的数据，界面照样渲染）。
  // 同轮去掉了 `_fetchLicenseStatus()`：它的结果只传给 `_riskCard` 的一个**从没用过的形参**，
  // 许可证状态由状态栏自己拉自己显示 ⇒ 这是首屏热路径上白打的一次 IPC。
  var FETCHES = [
    ['tasks', _fetchTasks], ['mlHealth', _fetchMlHealth], ['driftSt', _fetchDriftStatus],
    ['modeStats', _fetchModeStats], ['dpBudget', _fetchDpBudget],
    ['pendingDec', _fetchPendingDecisions], ['pendingFb', _fetchPendingFeedbacks],
    ['draftRules', _fetchDraftRules], ['graphStats', _fetchGraphStats],
    ['corpusSt', _fetchCorpusStats], ['sampleSt', _fetchSampleStats],
    ['dictCount', _fetchFieldDictCount], ['ruleCount', _fetchRuleCount],
    ['sceneRaw', function () { return window.api.dashboard.sceneSummary(); }],
    ['startup', _fetchStartupState],
    ['graphReady', _fetchGraphReadiness],
    ['engine', _fetchEngineStatus],
  ];
  var results = await Promise.allSettled(FETCHES.map(function (entry) { return entry[1](); }));
  var d = {};
  FETCHES.forEach(function (entry, i) {
    d[entry[0]] = results[i].status === 'fulfilled' ? results[i].value : null;
  });

  var tasks = d.tasks, mlHealth = d.mlHealth, driftSt = d.driftSt, modeStats = d.modeStats,
      dpBudget = d.dpBudget, pendingDec = d.pendingDec, pendingFb = d.pendingFb,
      draftRules = d.draftRules, graphStats = d.graphStats, corpusSt = d.corpusSt,
      sampleSt = d.sampleSt, dictCount = d.dictCount, ruleCount = d.ruleCount, graphReady = d.graphReady;
  var sceneRaw = d.sceneRaw;
  var scene = (sceneRaw && sceneRaw.ok) ? sceneRaw.data : null;

  var isOperator = typeof isOperatorRole === 'function' && isOperatorRole();

  // D3：工艺一张图插槽（异步填充，进页拉一次不轮询）
  var firstTask = tasks && tasks.length ? tasks[0] : null;

  // V6.7 J70：知识底座详情抽屉要用这五项，缓存下来供抽屉复用（抽屉不再自己发一遍 IPC）。
  // ⚠ 其中 corpusSt / sampleSt / ruleCount **只有** `_assetsCard` 消费——
  //   它失去调用方那段时间里，这三次 IPC 每次进驾驶舱都照打、结果直接丢掉。
  _dashAssetsCache = { graphStats: graphStats, corpusSt: corpusSt, sampleSt: sampleSt, dictCount: dictCount, ruleCount: ruleCount };

  // F1 四行一屏网格布局
  body.innerHTML =
    '<div class="dash-grid">' +
      _startupChecklistCard(d.startup, isOperator) +
      // 两张一行式卡片收进同一个网格子项：.dash-grid 的行模板按固定子项数设计（minmax(0,1fr) 落在第 3 行），
      // 多出一个并列子项会把引擎卡挤进 1fr 行而被压成 0 高度、压在 KPI 条底下。
      _dashTopLines(_graphReadinessLine(graphReady) + _engineCard(d.engine)) +
      _kpiStrip(tasks, pendingDec, pendingFb, mlHealth, driftSt, dpBudget) +
      _pipelineCard(tasks) +
      '<div class="dash-main-area">' +
        '<div class="dash-main-left" id="dashGraphSlot"><div class="dash-graph-loading">' + escapeHtml(t('工艺图谱加载中…')) + '</div></div>' +
        '<div class="dash-main-right">' + _riskCard(pendingDec, pendingFb, draftRules, driftSt, modeStats) + '</div>' +
      '</div>' +
      _bottomMiniRow(scene, graphStats, dictCount, isOperator) +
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

/**
 * V6.7 J64：能力进度最近一次拉到的数据，供详情抽屉复用（抽屉不再自己发一次 IPC）。
 * 只读缓存，`_loadCapabilityCardAsync` 每次刷新时覆盖。
 */
var _dashCapDataCache = null;

/** V6.7 J70：知识底座五项资产统计的最近一次取值，供详情抽屉复用。渲染主流程每次覆盖。 */
var _dashAssetsCache = null;

async function _loadCapabilityCardAsync() {
  // F1：优先填充迷你卡（#dashCapMini），fallback 旧 slot（#dashCapCard）
  var slot = document.getElementById('dashCapMini') || document.getElementById('dashCapCard');
  if (!slot) return;
  var capData = null;
  try { capData = await _fetchCapabilityProgress(); } catch (_e) { /* 离线静默 */ }
  _dashCapDataCache = capData;
  slot = document.getElementById('dashCapMini') || document.getElementById('dashCapCard');
  if (!slot) return;
  if (slot.id === 'dashCapMini') {
    slot.innerHTML = _capabilityMiniContent(capData);
  } else {
    slot.innerHTML = _capabilityCard(capData);
  }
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
 * V6.7 J70：知识底座详情抽屉。
 *
 * 缺陷背景：`_assetsCard()` 渲染五行资产统计（精炼语料 / 训练样本 A·B·C / 图谱节点·边 /
 * 字段字典 / 约束规则库），原本挂在 `_splitLayout()` 的第二栏；F1 四行网格启用后
 * `_splitLayout` 零调用方，J64 删掉它时 `_assetsCard` 随之彻底失去调用方。
 *
 * 比"渲染函数死掉"更难看的是：`corpusSt` / `sampleSt` / `ruleCount` **只有它消费**，
 * 于是 `_fetchCorpusStats` / `_fetchSampleStats` / `_fetchRuleCount` 这三次 IPC
 * **每次进驾驶舱都照打、结果直接丢掉**——首屏热路径上白付的成本。
 *
 * 修法沿用 J64 立的那条模式（迷你卡 → 详情抽屉）：数据已经在拉，接上即可；
 * 不动 F1 四行布局——要不要给这五行一个常驻位置是产品决策，抽屉绕开了它。
 * ⚠ 迷你卡原来点了跳工艺图谱，改成开抽屉会拿掉那条导航，故在抽屉里补一个「完整图谱 →」；
 *   同页 `page-process-graph` 另有两个入口（工艺一张图卡本体 + 完整图谱按钮），不丢东西。
 */
window.dashOpenKnowledgeBaseDetail = function () {
  if (typeof window.gwDrawer !== 'function') return;
  var c = _dashAssetsCache;
  var handle = window.gwDrawer({
    title: t('知识与系统底座'),
    subtitle: t('语料 / 训练样本 / 图谱 / 字典 / 规则'),
    icon: 'database',
    width: '480px',
    body: c
      ? (_assetsCard(c.graphStats, c.corpusSt, c.sampleSt, c.dictCount, c.ruleCount) +
        '<div style="margin-top:12px;text-align:right">' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('dash.switchPage', 'page-process-graph') + '>' +
            escapeHtml(t('完整图谱')) + ' →</button>' +
        '</div>')
      : '<div class="gw-card" style="padding:20px;color:var(--text-muted)">' +
          escapeHtml(t('资产统计尚未加载，请刷新驾驶舱后重试')) + '</div>',
  });
  return handle;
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
  var items = (_dashCapDataCache && _dashCapDataCache.items) || [];
  var item = items.filter(function (i) { return i && i.key === capabilityKey; })[0];
  if (!item) { showToast(t('读不到该能力的就绪度，请先刷新驾驶舱'), 'error'); return; }
  // 门槛按模型版本隔离，先拿该工艺当前 active 模型。
  var processCode = item.process_code || (_dashCapDataCache && _dashCapDataCache.process_code);
  if (!processCode) { showToast(t('读不到当前工艺，无法冻结门槛'), 'error'); return; }
  var registry = null;
  try { registry = await window.api.modelRegistry.list(processCode); } catch (_e) { registry = null; }
  var rows = (registry && registry.ok && Array.isArray(registry.data)) ? registry.data : null;
  if (!rows) { showToast(t('读不到模型登记，无法冻结门槛（请重试或联系管理员）'), 'error'); return; }
  var active = rows.filter(function (r) { return r && r.status === 'active'; })[0];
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
  var titleHtml = '<div class="dash-bottom-mini-title">' + escapeHtml(t('能力进度')) + '</div>';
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
  if (taskId && (typeof window.moduleEnabled !== 'function' || window.moduleEnabled('economics'))) {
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
      '', '') +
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
  else if (!mlHealth.healthy) { aiState = t('离线'); aiColor = 'var(--text-muted)'; aiSub = t('服务离线'); }
  else {
    var highNovelty = driftSt && driftSt.ok && driftSt.overall_novelty === 'high';
    if (highNovelty) { aiState = 'WARN'; aiColor = 'var(--warning)'; aiSub = t('当前输入相对训练分布新颖度较高'); }
    else { aiState = 'OK'; aiColor = 'var(--success)'; aiSub = t('引擎运行正常'); }
  }
  var c3 = _kpiCard(
    t('AI 分析引擎健康度'),
    '<span style="color:' + aiColor + '">' + escapeHtml(aiState) + '</span>', '',
    '<span class="dash-kpi-sub" style="color:' + aiColor + '">' + escapeHtml(aiSub) + '</span>'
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
      'economics'
    ),
    _sceneMiniCard('研发放大',
      scene.scaleup && scene.scaleup.available
        ? _fmt((scene.scaleup.projects || []).length) + ' ' + t('个项目')
        : null,
      scene.scaleup && scene.scaleup.available ? (function() {
        var oodCnt = (scene.scaleup.projects || []).filter(function(p) { return p.latest_run && p.latest_run.ood; }).length;
        return oodCnt > 0 ? '<span style="color:var(--warning)">' + t('{n} 项超训练域', { n: oodCnt }) + '</span>' : null;
      })() : null,
      'scaleup'
    )
  ];
  return '<div class="dash-kpi-grid" style="margin-bottom:0">' + cards.join('') + '</div>';
}

// V6.7 J70：`page` 形参收了从没用过——本卡的跳转走的是 `dash.switchScene`，不是按页跳。
// 形参照收不用会让调用方误以为"这个值有人用"，已去掉。
function _sceneMiniCard(titleKey, valueHtml, subHtml, sceneKey) {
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
// ⚠ V6.7 J70：这里**曾经**收 `corpusSt` / `sampleSt` / `ruleCount` 三个形参却一个都没用过。
// 那三项数据因此看着"有人接"、实则谁也没显示——`_assetsCard` 失去调用方之后，
// 它们每次进驾驶舱被拉一次就丢一次。形参照收不用是这类浪费的遮蔽物，已去掉：
// 现在它们只经 `_dashAssetsCache` 流向知识底座详情抽屉，链路一眼可查。
function _bottomMiniRow(scene, graphStats, dictCount, isOperator) {
  var econ = scene && scene.economics;
  var scaleup = scene && scene.scaleup;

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

  var cards = [
    _domainMini('economics',   '经营',     econ && econ.available,         econVal,         econSub),
    _domainMini('scaleup',     '研发放大', scaleup && scaleup.available,    scaleupVal,      null),
  ];

  if (!isOperator) {
    // 知识底座迷你卡
    // V6.7 J70：点击改为打开**五行资产统计**详情抽屉，而不是跳去工艺图谱。
    // 迷你卡只显示「节点 / 字段」两个数，而 `_assetsCard` 那五行（语料 / 训练样本 A·B·C /
    // 图谱节点·边 / 字典 / 规则）此前**没有任何地方显示**，拉回来的数据被直接丢掉。
    // 工艺图谱的入口同页另有两个，改这条不丢导航；抽屉里也补了「完整图谱 →」。
    var nodeCount = graphStats ? graphStats.nodeCount : null;
    var knowledgeVal = nodeCount != null ? escapeHtml(_fmt(nodeCount) + ' / ' + _fmt(dictCount || 0)) : '—';
    cards.push(
      '<div id="dashAssetsMini" class="gw-card dash-bottom-mini" ' + gwAction('dash.openKnowledgeBaseDetail') + '>' +
        '<div class="dash-bottom-mini-title">' + escapeHtml(t('知识底座')) + '</div>' +
        '<div class="dash-bottom-mini-value">' + knowledgeVal + '</div>' +
        '<div class="dash-bottom-mini-sub">' + escapeHtml(t('节点 / 字段')) + '</div>' +
      '</div>'
    );
    // 能力进度迷你卡（异步填充）
    // V6.7 J64：点击改为打开**8 项三态详情抽屉**，而不是跳去 ML 监控页
    //（那一页的就绪度面板只列 3 项，且同样没有 production_ready 的整体口径）。
    cards.push(
      '<div id="dashCapMini" class="gw-card dash-bottom-mini" ' + gwAction('dash.openCapabilityDetail') + '>' +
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
  if (!scaleup || !scaleup.available) {
    return '<div class="gw-card" style="padding:18px">' + gwEmptyState({ icon: 'flask', title: t('暂无放大项目'), reason: t('在放大中心创建第一个项目开始小→中→生产推演'), actions: [{ label: t('进入放大中心'), onclick: 'switchPage(\'page-scaleup-center\')', variant: 'primary' }] }) + '</div>';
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

// ⚠ V6.7 J64：这里原本是 `_splitLayout()`（下部三栏：风险与待办 / 知识与系统底座 /
// 能力解锁进度），F1 改成四行网格布局之后它**零调用方**，于是它产出的 `#dashCapCard`
// 永不进 DOM，挂在那个 slot 上的 `_capabilityCard()`（8 项三态卡）也就成了死代码——
// 用户唯一看得到的是迷你卡那句「N / 8 项已解锁」，而那个 N 是 `runnable`。
// 死函数已删；三态卡改由迷你卡点击打开的详情抽屉承载（见 `dashOpenCapabilityDetail`）。
// ⚠ `_assetsCard()`（知识与系统底座：语料 / 训练样本 / 图谱 / 字典 / 规则）随之也没有调用方了。
//   **没有一并删**：它呈现的是迷你卡没覆盖的信息，要不要在新布局里给它一个位置是产品决策，
//   已单独登记待拍板，不在这里替产品做主，也不留一句"以后再说"就当没看见。

// V6.7 J70：`license` 形参收了从没用过。许可证状态由状态栏自己拉自己显示，
// 驾驶舱这一份 `_fetchLicenseStatus()` 因此是**白打的 IPC**——已连同该拉取一并去掉。
function _riskCard(pendingDec, pendingFb, draftRules, driftSt, modeStats) {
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
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--danger);font-weight:600">' + t('建议复核近期数据') + '</span>' +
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

  // V6.7 J70：**「确实没有」和「取不到」不能画成同一个 `—`**。
  // 旧写法是三层任一为 undefined 就整行 `—`；而 `_fetchSampleStats` 只把**有 sample_class 的行**
  // 放进 map，所以"库里一条分类样本都没有"（T14 实测：`execution_feedbacks.sample_class` 全为 NULL）
  // 会和"这次调用失败"长得一模一样，看的人无从判断该不该去排查。
  // 现在：拉取失败（sampleSt 为 null）才是 `—`；拉到了就逐层显示，没有就是 0。
  html += _assetRow(t('训练样本（A / B / C 层）'),
    sampleSt
      ? (_fmt(sampleSt.A || 0) + ' / ' + _fmt(sampleSt.B || 0) + ' / ' + _fmt(sampleSt.C || 0))
      : '—');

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
    case 'ML_ENGINE_FREEZE_REFUSED': return t('候选模型的验证门槛未能锁定');
    case 'ML_ENGINE_ABS_ERROR_P95_MISSING': return t('样本量不足，评估不出预测误差');
    case 'ML_ENGINE_NO_FROZEN_THRESHOLDS': return t('候选模型缺少验证门槛');
    case 'ENGINE_UNEXPECTED_ERROR': return t('引擎遇到意外情况，数据更新后会自动重试');
    case 'SHADOW_ACCUMULATING': return t('真实任务的比对观测还不够');
    case 'SHADOW_NO_OOD_JUDGEMENT': return t('比对观测里还缺少「是否超出应用范围」的判定');
    case 'QUALIFICATION_NOT_MET': return t('验证指标暂未达到上岗门槛，会继续观察');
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
    try {
      var r = await window.api.ml.engineStatus(code);
      if (r && r.ok && r.data) out.push({ process_code: code, process_name: (typeof p === 'object' && (p.process_name || p.name)) || code, data: r.data });
    } catch (e) { /* 单个工艺读不到：不显示该行 */ }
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
  var phase = st.phase || 'NOT_STARTED';
  var lines = [];
  var tagClass = 'tag-draft';
  var headline;
  var prog = st.progress && st.progress.required > 0 ? st.progress : null;
  // V6.8 S3-4 复核 R1：档位缺省按受控档（与服务端同口径 fail-closed）
  var controlled = st.security_profile !== 'single_user';
  var reasonCode = st.reason_code || (st.last_run && st.last_run.reason_code) || null;
  var reasonText = (reasonCode && !_ENGINE_PLAIN_CODES[reasonCode]) ? _engineReasonText(reasonCode) : '';

  if (phase === 'QUALIFIED') {
    tagClass = 'tag-success';
    headline = t('已上岗');
    var am = st.active_model || {};
    lines.push(t('正式分析正在引用本厂模型 {v}', { v: am.model_version || '' }) + (am.activated_at ? t('，{d} 起生效', { d: _engineTime(am.activated_at) }) : ''));
    if (st.candidate_in_shadow) lines.push(t('新版本模型正在影子期验证，通过后会自动替换，期间不影响正式分析'));
  } else if (phase === 'TRAINING') {
    tagClass = 'tag-calling';
    headline = t('训练中');
    lines.push(t('引擎正在整理本厂样本并训练，完成后结果会显示在这里，无需操作'));
  } else if (phase === 'SHADOW') {
    tagClass = 'tag-warning';
    headline = t('影子期验证中');
    lines.push(t('候选模型已训练完成，正在用真实任务悄悄比对，不影响正式分析'));
    if (prog) lines.push(t('已验证 {cur} / {req} 条', { cur: prog.current, req: prog.required }));
    if (reasonText) lines.push(t('还差：{r}', { r: reasonText }));
  } else if (phase === 'ACCUMULATING') {
    headline = t('积累数据中');
    if (prog) lines.push(t('已有 {cur} / {req} 条可配对样本，数据够了会自动开始训练', { cur: prog.current, req: prog.required }));
    else lines.push(t('本厂数据还在积累，够了会自动开始训练'));
    if (reasonText) lines.push(t('还差：{r}', { r: reasonText }));
  } else if (phase === 'FAILED') {
    tagClass = 'tag-danger';
    headline = t('上一轮未通过');
    lines.push(t('本厂模型暂时没有上岗，分析按「本次无本厂历史数据支撑」披露'));
    lines.push(reasonText ? t('原因：{r}', { r: reasonText }) : t('原因已记入审计日志'));
  } else if (phase === 'RETIRED') {
    tagClass = 'tag-danger';
    headline = t('已退回');
    lines.push(t('原先上岗的本厂模型已自动退回，分析暂时回到「本次无本厂历史数据支撑」；数据够了会自动重新训练'));
    if (reasonText) lines.push(t('原因：{r}', { r: reasonText }));
  } else {
    headline = t('未开始');
    if (controlled) lines.push(t('受控档不自动训练，模型由管理员在「模型治理」里人工治理'));
    else lines.push(st.engine_enabled === false
      ? t('当前使用方式下，数据引擎不会自动运行')
      : t('还没有可用于训练的本厂数据；导入历史数据和化验结果后，引擎会自动开始'));
  }
  if (controlled && phase !== 'NOT_STARTED') lines.push(t('受控档不自动训练，模型由管理员在「模型治理」里人工治理'));

  if (st.paired_sample_count != null && phase !== 'QUALIFIED') {
    lines.push(t('已配对样本 {n} 条', { n: st.paired_sample_count }) + (st.paired_batch_count != null ? t('，覆盖 {b} 个批次', { b: st.paired_batch_count }) : ''));
  }
  var last = st.last_run;
  if (last && last.status && phase !== 'TRAINING') {
    var resultText = last.status === 'SUCCEEDED' ? t('正常完成')
      : last.status === 'INTERRUPTED' ? t('中途被打断，下次会自动重来')
      : last.status === 'SKIPPED' ? t('本环境未运行')
      : t('未完成');
    var when = _engineTime(last.finished_at || st.updated_at);
    lines.push(t('上一轮：{r}', { r: resultText }) + (when ? ' · ' + when : ''));
  }
  return { tagClass: tagClass, headline: headline, lines: lines, controlled: controlled };
};

function _dashTopLines(innerHtml) {
  return innerHtml ? '<div id="dashTopLines">' + innerHtml + '</div>' : '';
}

function _engineCard(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  var rows = entries.map(function (entry) {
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
  var anyControlled = entries.some(function (entry) { return window.dashEngineCardModel(entry.data).controlled; });
  var govButton = anyControlled
    ? '<div style="margin-bottom:4px"><button class="btn btn-outline btn-sm" ' + gwAction('dash.openModelGovernance') + '>' + escapeHtml(t('打开模型治理')) + ' →</button></div>'
    : '';
  return '<div class="gw-card" id="dashEngineCard" style="padding:10px 14px;margin-bottom:10px;font-size:calc(13px * var(--font-scale))">' +
    '<div style="font-weight:600;margin-bottom:4px">' + escapeHtml(t('本厂数据引擎')) + '</div>' +
    '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale));margin-bottom:4px">' +
      escapeHtml(t('引擎在后台用本厂真实数据自动训练、验证并上岗模型，这里只显示进展，不需要操作')) + '</div>' +
    govButton + rows + '</div>';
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
  return '<div class="gw-card" id="dashGraphReadiness" style="padding:8px 14px;margin-bottom:10px;display:flex;align-items:center;flex-wrap:wrap;gap:4px;font-size:calc(13px * var(--font-scale))">' +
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
  return '<div class="gw-card" id="dashStartupChecklist" style="padding:12px 14px;margin-bottom:10px">' +
    '<div style="font-weight:600;margin-bottom:6px">' + escapeHtml(t('开工清单')) + '</div>' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + escapeHtml(t('完成下面几项，就可以开始分析了；全部完成后这张卡会自动隐藏。')) + '</div>' +
    rows + '</div>';
}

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
  // S1-6 开工清单直达按钮
  'dash.startup.license': function () { switchPage('page-license-center'); },
  'dash.graphReadinessCheck': function (processCode) {
    window._pgPendingConfigCheck = { processCode: String(processCode || '') };
    switchPage('page-process-graph');
  },
  'dash.startup.pack': function () { if (typeof window.onboardingOpen === 'function') window.onboardingOpen({ sourcePage: 'page-dashboard' }); },
  'dash.startup.model': function () {
    switchPage('page-settings');
    setTimeout(function () { if (typeof switchSettingsTab === 'function') switchSettingsTab('model_config'); }, 80);
  },
  'dash.startup.data': function () { window._dgPipelineView = 'operator'; switchPage('page-data-gateway'); },
  'dash.startup.task': function () {
    switchPage('page-task-center');
    setTimeout(function () { if (typeof showCreateTaskModal === 'function') showCreateTaskModal(); }, 80);
  },

  'dash.switchPage':          function (page) { switchPage(page); },
  // V6.8 S3-4 复核 R1：受控档引擎卡上唯一的导航按钮
  'dash.openModelGovernance': function () { switchPage('page-ml-monitor'); },
  // V6.7 J64：能力就绪度详情（8 项三态）。此前那张卡是死代码，进不了 DOM。
  'dash.openCapabilityDetail': function () { window.dashOpenCapabilityDetail(); },
  // V6.7 J69：就地冻结该能力的生产门槛（8 项全部可冻，不再只有 model_qualification）。
  'dash.freezeCapabilityThreshold': function (capabilityKey) { window.dashFreezeCapabilityThreshold(capabilityKey); },
  // V6.7 J70：知识底座五行资产统计详情（此前 `_assetsCard` 零调用方，数据白拉）。
  'dash.openKnowledgeBaseDetail': function () { window.dashOpenKnowledgeBaseDetail(); },
  'dash.switchScene':         function (sceneKey) { dashSwitchScene(sceneKey); },
  'dash.gotoStageByKey':      function (id) { dashGotoStageByKey(id); },
  'dash.openKpi':             function (el) { dashboardOpenKpi(el); },
  'dash.openScaleupProject':  function (pid) { openScaleupProject(pid); },
});
