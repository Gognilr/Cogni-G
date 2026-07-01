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
  content.innerHTML = _dashboardShell();
  _bindRefreshBtn();
  await _loadDashboard();
};

function _dashboardShell() {
  return (
    '<div class="dash-root">' +
      // 标题/副标题由顶部应用标题栏统一展示（pageTitles），此处不再重复，仅保留刷新按钮
      '<div class="dash-header" style="justify-content:flex-end">' +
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

// ── 驱动：并行拉取所有数据，组装三段式布局 ──────────────────────────────────
async function _loadDashboard() {
  var body = document.getElementById('dashBody');
  if (!body) return;

  // 主批次不含能力进度卡（_fetchCapabilityProgress 内部走 ML /train_status，
  // ML 离线时最长等 5s timeout，会阻塞整个驾驶舱渲染）
  var results = await Promise.allSettled([
    _fetchTasks(), _fetchMlHealth(), _fetchDriftStatus(), _fetchModeStats(),
    _fetchDpBudget(), _fetchLicenseStatus(), _fetchPendingDecisions(), _fetchPendingFeedbacks(),
    _fetchDraftRules(), _fetchGraphStats(), _fetchCorpusStats(), _fetchSampleStats(),
    _fetchFieldDictCount(), _fetchRuleCount()
  ]);
  function val(i) { var r = results[i]; return r.status === 'fulfilled' ? r.value : null; }

  var tasks = val(0), mlHealth = val(1), driftSt = val(2), modeStats = val(3),
      dpBudget = val(4), license = val(5), pendingDec = val(6), pendingFb = val(7),
      draftRules = val(8), graphStats = val(9), corpusSt = val(10), sampleSt = val(11),
      dictCount = val(12), ruleCount = val(13);

  var isOperator = typeof isOperatorRole === 'function' && isOperatorRole();

  body.innerHTML =
    _kpiRow(tasks, pendingDec, pendingFb, mlHealth, driftSt, dpBudget) +
    _pipelineCard(tasks) +
    _splitLayout(pendingDec, pendingFb, draftRules, driftSt, isOperator,
                 graphStats, corpusSt, sampleSt, dictCount, ruleCount, license, modeStats);

  // 能力进度卡作为底部第三栏，异步填充（_fetchCapabilityProgress 走 ML /train_status，
  // ML 离线时最长等 5s timeout，故不阻塞主体；operator 角色无此栏，slot 不存在时静默返回）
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
  var slot = document.getElementById('dashCapCard');
  if (!slot) return;
  var capData = null;
  try { capData = await _fetchCapabilityProgress(); } catch (_e) { /* 离线静默 */ }
  // 再次确认节点仍在（用户可能已切页）
  slot = document.getElementById('dashCapCard');
  if (!slot) return;
  slot.innerHTML = _capabilityCard(capData);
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
    var drifted = driftSt && driftSt.ok && (driftSt.overall_drift === 'drift');
    if (drifted) { aiState = 'WARN'; aiColor = 'var(--warning)'; aiSub = t('检测到模型质量轻微漂移'); }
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
  var click = gotoPage ? ' onclick="switchPage(\'' + escapeHtml(gotoPage) + '\')" style="cursor:pointer"' : '';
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
      'onclick="dashGotoStageByKey(\'' + stage.id + '\')" title="' + t('点击查看该阶段任务') + '">' +
      '<div class="dash-step-num" style="color:' + numColor + '">' + counts[idx] + '</div>' +
      '<div class="dash-step-label' + (congested ? ' is-congested' : '') + '">' + t(stage.key) +
        (congested ? ' · ' + t('拥堵') : '') + '</div>' +
    '</div>';
  });
  html += '</div></div>';
  return html;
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

  // 模型漂移告警（仅漂移时出现）
  if (driftSt && driftSt.ok && driftSt.overall_drift === 'drift') {
    html += '<div class="dash-risk-row" style="border-left-color:var(--danger)">' +
      '<span class="dash-risk-label">' + t('数据质量告警：工艺模型发生指标漂移') + '</span>' +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--danger);font-weight:600;cursor:pointer" onclick="switchPage(\'page-ml-monitor\')">' + t('建议复核近期数据') + '</span>' +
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
  return '<button class="dash-action-btn" style="background:' + bg + '" onclick="switchPage(\'' + escapeHtml(page) + '\')">' +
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
              ? '<button class="btn btn-outline btn-sm" style="padding:2px 8px;font-size:calc(11px*var(--font-scale))" onclick="switchPage(\'' + escapeHtml(item.gotoPage) + '\')">' + t('去补数据') + ' →</button>'
              : '') +
          '</div>' +
        '</div>' +
      '</div>';
  });
  html += '</div>';   // .dash-cap-grid
  return html;
}
