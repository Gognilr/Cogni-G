// ============================================================
// B1 分析发现汇聚 / 风险待办中心 — 依赖: app.js 核心工具 + ui-components.js
//
// 把散落在决策中心/任务/校正多页的「任务级发现」收口到一处：物理拦截 / ML 交叉验证
// 存疑 / 模型自检告警 / 待专家决策。按严重度排序 + 确认/静默/认领状态机（持久化）。
//
// ⚠ 单机·非实时红线（[[product-positioning-standalone-offline]]）：这里的每条发现都是
// 「任务派生的静态快照」（来自 recommendations 表，跑任务时落库），不是实时告警。
// 刷新时机 = 进入本页 / 处置后，绝无轮询、无 ticking、无活数。
// ============================================================

// 过滤态（本地，单页）
var _attnFilter = { severity: '', showMuted: false, page: 1, pageSize: 20 };
var _attnCache = null; // 最近一次聚合结果（findings + counts）

// 严重度 → 标签类/语义词/图标（语义图标系统，一概念=一词=一图标）
var _ATTN_SEV = {
  critical: { tag: 'tag-high',   label: '物理拦截', icon: 'alert' },
  high:     { tag: 'tag-medium', label: '验证存疑', icon: 'alert' },
  medium:   { tag: 'tag-normal', label: '待决策',   icon: 'clock' },
};

window.openAttentionPopup = async function(evt) {
  if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
  var data = { findings: [], counts: { total: 0, critical: 0, high: 0, medium: 0 } };
  try {
    var res = await window.api.attention.getOutstanding({ limit: 6 });
    data = (res && res.ok !== false) ? (res.data || res) : data;
    _attnCache = data;
  } catch (e) { /* 弹窗保持可用，失败时展示空态 */ }

  var findings = (data && data.findings) || [];
  var counts = (data && data.counts) || { total: 0, critical: 0, high: 0, medium: 0 };
  var active = findings.filter(function(f) {
    return f.ackState !== 'muted' && f.ackState !== 'acknowledged';
  }).slice(0, 6);
  var body =
    '<div class="attn-popup-summary">' +
      '<span class="gw-tag tag-high">' + escapeHtml(t('物理拦截')) + ' ' + (counts.critical || 0) + '</span>' +
      '<span class="gw-tag tag-medium">' + escapeHtml(t('验证存疑')) + ' ' + (counts.high || 0) + '</span>' +
      '<span class="gw-tag tag-normal">' + escapeHtml(t('待决策')) + ' ' + (counts.medium || 0) + '</span>' +
    '</div>';
  if (!active.length) {
    body += '<div class="attn-popup-empty">' +
      icon('check-circle', { size: 18 }) +
      '<div><div class="attn-popup-empty-title">' + escapeHtml(t('当前无待办发现')) + '</div>' +
      '<div class="attn-popup-empty-desc">' + escapeHtml(t('物理拦截、验证存疑与待决策建议都会汇聚到这里。')) + '</div></div>' +
    '</div>';
  } else {
    body += '<div class="attn-popup-list">' + active.map(_attnPopupRowHtml).join('') + '</div>';
    if ((data.total || findings.length) > active.length) {
      body += '<div class="attn-popup-more">' + escapeHtml(t('仅显示最近 {n} 条，更多请进入汇聚中心。', { n: active.length })) + '</div>';
    }
  }
  var footer =
    '<button class="btn btn-outline" ' + gwAction('attn.closeModal') + '>' + escapeHtml(t('关闭')) + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('attn.openCenter') + '>' + escapeHtml(t('打开汇聚中心')) + '</button>';
  showModal(t('分析发现汇聚'), body, footer, false);
};

function _attnPopupRowHtml(f) {
  var sev = _ATTN_SEV[f.severity] || _ATTN_SEV.medium;
  return '<div class="attn-popup-row" ' + gwAction('attn.popupGoto', parseInt(String(f.taskId), 10)) + '>' +
    '<span class="gw-tag ' + escapeHtml(sev.tag) + ' attn-sev-tag">' + icon(sev.icon, { size: 12 }) + escapeHtml(t(sev.label)) + '</span>' +
    '<div class="attn-popup-main">' +
      '<div class="attn-popup-title txt-1line">' + escapeHtml(t(f.title)) + '</div>' +
      '<div class="attn-popup-sub txt-1line"><span class="mono">' + escapeHtml(f.taskCode || '') + '</span> · ' +
        escapeHtml(f.taskName || '') + '</div>' +
    '</div>' +
  '</div>';
}

async function renderAttentionCenter() {
  var el = getPageContentEl();
  if (!el) return;
  el.innerHTML = '<div class="page-container flex-col h-full">' +
    '<div id="attnToolbarHost"></div>' +
    '<div class="data-panel flex-1 flex flex-col overflow-hidden">' +
      '<div class="data-table-wrapper flex-1 overflow-auto" id="attnContent">' +
        '<div class="loading"><div class="spinner"></div><p>' + t('加载中…') + '</p></div>' +
      '</div>' +
    '</div></div>';
  await _renderAttentionList();
}

async function _renderAttentionList() {
  var host = document.getElementById('attnContent');
  if (!host) return;
  try {
    var res = await window.api.attention.getOutstanding({
      limit: _attnFilter.pageSize,
      offset: (_attnFilter.page - 1) * _attnFilter.pageSize,
      severity: _attnFilter.severity,
      showMuted: _attnFilter.showMuted,
    });
    _attnCache = (res && res.ok !== false) ? (res.data || res) : { findings: [], counts: {} };
  } catch (e) {
    _attnCache = { findings: [], counts: {} };
  }
  var findings = (_attnCache && _attnCache.findings) || [];
  var filteredTotal = Number((_attnCache && _attnCache.total) || 0);
  var counts = (_attnCache && _attnCache.counts) || { total: 0, critical: 0, high: 0, medium: 0, muted: 0 };

  if (!findings.length && _attnFilter.page > 1 && filteredTotal <= (_attnFilter.page - 1) * _attnFilter.pageSize) {
    _attnFilter.page--;
    return _renderAttentionList();
  }

  // 工具条：标题 + 严重度筛选 chips + 显示静默开关 + 计数
  var host2 = document.getElementById('attnToolbarHost');
  if (host2) {
    function chip(val, label, n) {
      var on = _attnFilter.severity === val;
      return '<button class="btn ' + (on ? 'btn-primary' : 'btn-outline') + ' btn-sm" ' +
        gwAction('attn.setSeverity', val) + '>' + escapeHtml(t(label)) +
        (n != null ? ' <span class="num">' + n + '</span>' : '') + '</button>';
    }
    var filters = [
      chip('', '全部', counts.total),
      chip('critical', '物理拦截', counts.critical),
      chip('high', '验证存疑', counts.high),
      chip('medium', '待决策', counts.medium),
    ];
    var actions = [
      '<button class="btn btn-primary btn-sm" ' + gwAction('attn.bulkHandle') + '>' + escapeHtml(t('一键确认当前筛选')) + '</button>',
      '<button class="btn btn-outline btn-sm" ' + gwAction('attn.bulkHandlePage') + '>' + escapeHtml(t('仅确认本页')) + '</button>',
      '<label class="attn-muted-toggle" title="' + escapeHtml(t('显示已静默的发现')) + '">' +
        '<input type="checkbox"' + (_attnFilter.showMuted ? ' checked' : '') +
        ' ' + gwAction.on('change', 'attn.toggleMuted') + '> ' +
        escapeHtml(t('显示静默')) + (counts.muted ? ' (' + escapeHtml(String(counts.muted)) + ')' : '') + '</label>',
    ];
    host2.innerHTML = gwToolbar({
      subtitle: t('任务派生 · 按严重度排序 · 非实时快照'),
      filters: filters, actions: actions,
      count: counts.total, countLabel: t('待办'),
    });
  }

  // 严重度/静默筛选和分页均已在 IPC 完成，当前数组只是一页数据。
  var list = findings;

  if (!list.length) {
    host.innerHTML = gwEmpty({
      icon: 'check-circle',
      title: t('当前无待办发现'),
      desc: t('物理拦截、验证存疑与待决策建议都会汇聚到这里。跑一个分析任务后，发现会在此出现。'),
      action: '<button class="btn btn-primary" ' + gwAction('attn.gotoTaskCenter') + '>' + escapeHtml(t('前往任务中心')) + '</button>',
    });
    return;
  }

  var rows = list.map(_attnRowHtml).join('');
  var totalPages = Math.max(1, Math.ceil(filteredTotal / _attnFilter.pageSize));
  host.innerHTML = '<div class="attn-list">' + rows + '</div>' +
    '<div class="pagination p-4 border-t" style="display:flex;justify-content:flex-end;align-items:center;gap:8px">' +
      '<span class="text-sm text-gray-400">' + t('第 {p} / {n} 页', { p: _attnFilter.page, n: totalPages }) + '</span>' +
      '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_attnFilter.page <= 1 ? 'disabled' : gwAction('attn.prevPage')) + '>' + t('上一页') + '</button>' +
      '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_attnFilter.page >= totalPages ? 'disabled' : gwAction('attn.nextPage')) + '>' + t('下一页') + '</button>' +
      '<select class="gw-select" style="width:92px;height:30px;font-size:calc(11px * var(--font-scale))" ' + gwAction.on('change', 'attn.pageSize') + '>' +
        [10, 20, 50].map(function(n) { return '<option value="' + n + '"' + (_attnFilter.pageSize === n ? ' selected' : '') + '>' + t('{n} 条/页', { n: n }) + '</option>'; }).join('') +
      '</select>' +
    '</div>';
}

function _attnRowHtml(f) {
  var sev = _ATTN_SEV[f.severity] || _ATTN_SEV.medium;
  var muted = f.ackState === 'muted';
  var acked = f.ackState === 'acknowledged';
  var claimed = f.ackState === 'claimed';
  var key = f.findingKey;

  // 状态标记（认领人 / 已确认 / 已静默）——多通道：文字 + 形
  var stateBadge = '';
  if (claimed) stateBadge = '<span class="gw-tag tag-ready"><span class="dot"></span>' + escapeHtml(t('已认领') + (f.ackUserName ? '：' + f.ackUserName : '')) + '</span>'; // 名字在 t() 外拼，保 key 干净
  else if (acked) stateBadge = '<span class="gw-tag tag-success"><span class="dot"></span>' + escapeHtml(t('已确认')) + '</span>';
  else if (muted) stateBadge = '<span class="gw-tag tag-default"><span class="dot"></span>' + escapeHtml(t('已静默')) + '</span>';

  // 动作按钮（克制的色调按钮；一键前往为主操作）
  var btns = [];
  btns.push('<button class="btn btn-outline btn-sm" ' + gwAction('attn.goto', Number.parseInt(String(f.taskId), 10)) + '>' + escapeHtml(t('前往决策')) + '</button>');
  if (muted || acked) {
    btns.push('<button class="btn btn-outline btn-sm" ' + gwAction('attn.setAck', key, 'open') + '>' + escapeHtml(t('恢复')) + '</button>');
  } else {
    if (!claimed) btns.push('<button class="btn btn-outline btn-sm" ' + gwAction('attn.setAck', key, 'claimed') + '>' + escapeHtml(t('认领')) + '</button>');
    btns.push('<button class="btn btn-success btn-sm" ' + gwAction('attn.setAck', key, 'acknowledged') + '>' + escapeHtml(t('确认')) + '</button>');
    // B4：同一任务往往一次产出多条发现，逐条点是把噪音清理成本转嫁给用户。
    btns.push('<button class="btn btn-outline btn-sm" ' + gwAction('attn.bulkHandleTask', parseInt(String(f.taskId), 10)) + '>' + escapeHtml(t('确认该任务全部')) + '</button>');
    btns.push('<button class="btn btn-outline btn-sm" ' + gwAction('attn.setAck', key, 'muted') + '>' + escapeHtml(t('静默')) + '</button>');
  }

  return '<div class="attn-row attn-sev-' + escapeHtml(f.severity) + (muted || acked ? ' is-resolved' : '') + '">' +
    '<span class="gw-tag ' + escapeHtml(sev.tag) + ' attn-sev-tag">' + icon(sev.icon, { size: 12 }) + escapeHtml(t(sev.label)) + '</span>' +
    '<div class="attn-main" style="cursor:pointer" title="' + escapeHtml(t('查看详情')) + '" ' + gwAction('attn.openDrawer', key) + '>' +
      '<div class="attn-title txt-1line">' + escapeHtml(t(f.title)) + '</div>' +
      '<div class="attn-sub txt-1line"><span class="mono">' + escapeHtml(f.taskCode || '') + '</span> · ' +
        escapeHtml(f.taskName || '') + (f.detail ? ' · ' + escapeHtml(f.detail) : '') + '</div>' +
    '</div>' +
    (stateBadge ? '<div class="attn-state">' + stateBadge + '</div>' : '') +
    '<div class="attn-actions">' + btns.join('') + '</div>' +
    '</div>';
}

// B5 接入示范：点发现行打开统一右侧抽屉看详情 + 处置（保上下文不跳页）
function _attnOpenDrawer(findingKey) {
  var findings = (_attnCache && _attnCache.findings) || [];
  var f = findings.filter(function (x) { return x.findingKey === findingKey; })[0];
  if (!f || !window.gwDrawer) return;
  var sev = _ATTN_SEV[f.severity] || _ATTN_SEV.medium;
  var body =
    '<div class="attn-drawer-sev"><span class="gw-tag ' + escapeHtml(sev.tag) + '">' + icon(sev.icon, { size: 12 }) + escapeHtml(t(sev.label)) + '</span></div>' +
    '<p class="attn-drawer-title">' + escapeHtml(t(f.title)) + '</p>' +
    '<dl class="attn-drawer-meta">' +
      '<dt>' + escapeHtml(t('任务')) + '</dt><dd><span class="mono">' + escapeHtml(f.taskCode || '') + '</span> · ' + escapeHtml(f.taskName || '') + '</dd>' +
      (f.detail ? '<dt>' + escapeHtml(t('详情')) + '</dt><dd>' + escapeHtml(f.detail) + '</dd>' : '') +
      '<dt>' + escapeHtml(t('生成时间')) + '</dt><dd class="mono">' + escapeHtml((f.createdAt || '').slice(0, 19)) + '</dd>' +
      (f.ackUserName ? '<dt>' + escapeHtml(t('认领人')) + '</dt><dd>' + escapeHtml(f.ackUserName) + '</dd>' : '') +
    '</dl>';
  var actions =
    '<button class="btn btn-outline" ' + gwAction('attn.goto', Number.parseInt(String(f.taskId), 10)) + '>' + escapeHtml(t('前往决策')) + '</button>' +
    (f.ackState === 'muted' || f.ackState === 'acknowledged'
      ? '<button class="btn btn-outline" ' + gwAction('attn.drawerAck', findingKey, 'open') + '>' + escapeHtml(t('恢复')) + '</button>'
      : '<button class="btn btn-success" ' + gwAction('attn.drawerAck', findingKey, 'acknowledged') + '>' + escapeHtml(t('确认')) + '</button>' +
        '<button class="btn btn-outline" ' + gwAction('attn.drawerAck', findingKey, 'muted') + '>' + escapeHtml(t('静默')) + '</button>');
  window._attnDrawerHandle = window.gwDrawer({ title: t('发现详情'), subtitle: t('任务派生 · 静态快照'), icon: sev.icon, body: body, actions: actions, width: '440px' });
}

async function _attnDrawerAck(findingKey, state) {
  if (window._attnDrawerHandle) { try { window._attnDrawerHandle.close(); } catch (e) {} }
  await _attnSetAck(findingKey, state);
}

// 严重度 chip 切换
function _attnSetSeverity(val) {
  _attnFilter.severity = val;
  _attnFilter.page = 1;
  _renderAttentionList();
}

// B4：一键确认作用于**服务端认定的当前筛选全集**，不再遍历渲染层缓存里的当前页。
// 旧实现只处理已加载的一页（默认 20 条），提示却写"当前筛选"，待办超过一页时按几次都
// 降不到 0——功能名不副实。条数与范围现在都由服务端同一个 CTE 给出。
// 本操作只标记已确认，不采纳建议、不提交反馈、不改任务状态。
async function _attnBulkHandleCurrent() {
  var pending = (_attnCache && _attnCache.counts) ? _attnCache.counts.total : 0;
  if (!pending) { showToast(t('当前筛选没有可确认的发现'), 'info'); return; }
  showConfirmModal(t('将确认当前筛选的 {n} 条发现（含未加载的后续页）。此操作只标记已确认，不会自动采纳建议或改变任务状态。', { n: pending }), async function() {
    var res = await window.api.attention.bulkAck({
      severity: _attnFilter.severity || '',
      showMuted: !!_attnFilter.showMuted,
    });
    if (!res || res.ok === false) { showToast(gwApiErr(res, t('批量确认失败')), 'error'); return; }
    var d = res.data || {};
    // 如实回报：无权限的条数单独说，不混进"已确认"里。
    if (d.denied > 0) {
      showToast(t('已确认 {n} 条；另有 {d} 条因无权限未处理', { n: d.acked, d: d.denied }), 'warning');
    } else {
      showToast(t('已确认 {n} 条发现', { n: d.acked }), 'success');
    }
    await _renderAttentionList();
    if (window.refreshAttentionBadge) window.refreshAttentionBadge();
  });
}

// 次要操作：只确认当前这一页——保留是因为"先处理眼前这批"是真实需求，
// 但它必须自报是"本页"，不能再冒充"当前筛选"。
async function _attnBulkHandlePage() {
  var all = (_attnCache && _attnCache.findings) || [];
  var targets = all.filter(function(f) {
    return f.ackState !== 'muted' && f.ackState !== 'acknowledged';
  });
  if (!targets.length) { showToast(t('本页没有可确认的发现'), 'info'); return; }
  showConfirmModal(t('将确认本页的 {n} 条发现。', { n: targets.length }), async function() {
    var acked = 0;
    var failed = 0;
    for (var i = 0; i < targets.length; i++) {
      var r = await window.api.attention.setAck({ findingKey: targets[i].findingKey, state: 'acknowledged' });
      if (r && r.ok === false) failed++; else acked++;
    }
    if (failed) showToast(t('已确认 {n} 条；{d} 条失败', { n: acked, d: failed }), 'warning');
    else showToast(t('已确认 {n} 条发现', { n: acked }), 'success');
    await _renderAttentionList();
    if (window.refreshAttentionBadge) window.refreshAttentionBadge();
  });
}

// B4：按任务批量确认。范围仍由服务端裁定（当前筛选 ∩ 该任务），渲染层只传 taskId。
async function _attnBulkHandleTask(taskId) {
  var id = parseInt(String(taskId), 10);
  if (!Number.isFinite(id) || id <= 0) return;
  showConfirmModal(t('将确认该任务下当前筛选内所有未处理的发现。'), async function() {
    var res = await window.api.attention.bulkAck({
      severity: _attnFilter.severity || '',
      showMuted: !!_attnFilter.showMuted,
      taskId: id,
    });
    if (!res || res.ok === false) { showToast(gwApiErr(res, t('批量确认失败')), 'error'); return; }
    var d = res.data || {};
    if (d.denied > 0) showToast(t('已确认 {n} 条；另有 {d} 条因无权限未处理', { n: d.acked, d: d.denied }), 'warning');
    else showToast(t('已确认 {n} 条发现', { n: d.acked }), 'success');
    await _renderAttentionList();
    if (window.refreshAttentionBadge) window.refreshAttentionBadge();
  });
}

// 一键前往来源页（决策中心）。带任务上下文供决策中心定位（若其支持）。
function _attnGoto(taskId) {
  try { window._attnFocusTaskId = taskId; } catch (e) { /* ignore */ }
  switchPage('page-decision-center');
}

// 处置：确认 / 静默 / 认领 / 恢复
async function _attnSetAck(findingKey, state) {
  try {
    await window.api.attention.setAck({ findingKey: findingKey, state: state });
  } catch (e) { /* 失败静默：下次进页重算 */ }
  await _renderAttentionList();
  if (window.refreshAttentionBadge) window.refreshAttentionBadge();
}

// P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）
gwRegisterActions({
  'attn.closeModal': function () { closeModal(); },
  'attn.openCenter': function () { closeModal(); switchPage('page-attention-center'); },
  'attn.popupGoto': function (taskId) { closeModal(); _attnGoto(taskId); },
  'attn.setSeverity': function (val) { _attnSetSeverity(val); },
  'attn.bulkHandle': function () { _attnBulkHandleCurrent(); },
  'attn.bulkHandlePage': function () { _attnBulkHandlePage(); },
  'attn.bulkHandleTask': function (taskId) { _attnBulkHandleTask(taskId); },
  'attn.toggleMuted': function (el) { _attnFilter.showMuted = el.checked; _attnFilter.page = 1; _renderAttentionList(); },
  'attn.prevPage': function () { _attnFilter.page = Math.max(1, _attnFilter.page - 1); _renderAttentionList(); },
  'attn.nextPage': function () { _attnFilter.page++; _renderAttentionList(); },
  'attn.pageSize': function (el) { _attnFilter.pageSize = parseInt(el.value, 10); _attnFilter.page = 1; _renderAttentionList(); },
  'attn.gotoTaskCenter': function () { switchPage('page-task-center'); },
  'attn.goto': function (taskId) { _attnGoto(taskId); },
  'attn.setAck': function (findingKey, state) { _attnSetAck(findingKey, state); },
  'attn.openDrawer': function (findingKey, el, ev) { if (ev) ev.stopPropagation(); _attnOpenDrawer(findingKey); },
  'attn.drawerAck': function (findingKey, state) { _attnDrawerAck(findingKey, state); },
});
