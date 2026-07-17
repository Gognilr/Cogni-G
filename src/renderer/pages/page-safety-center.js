// ============================================================
// V5.0 · 安全合规中心（page-safety-center）
// Tab-1「HAZOP」（V5-1）；Tab-2「变更管理(MOC)」（V5-2 已实现，见 renderMocInto()）——两标签页均已落地
// 依赖: app.js 全局工具（t / escapeHtml / icon / showToast / requestCapabilityToken / showModal / closeModal / gwEmpty / getPageContentEl）
// ============================================================

var _safetyActiveTab = 'hazop';
var _hazopStudyId = null;
// O4：hazop.edit / moc.edit token 均走 app.js 共享会话缓存；前端不再自算 TTL。

var HAZOP_GUIDEWORD_LABEL = {
  no: '无', more: '过量', less: '过少', 'as well as': '伴随',
  'part of': '部分', reverse: '反向', 'other than': '异常替代'
};
var HAZOP_PARAM_KIND_LABEL = {
  temperature: '温度', pressure: '压力', differential_pressure: '压差',
  level: '液位', flow: '流量', composition: '组成/浓度'
};
var HAZOP_RISK_LABEL = { high: '高', medium: '中', low: '低' };

function _hazopParseRiskRank(risk_rank) {
  if (!risk_rank) return null;
  var m = /^S(\d)-L(\d)-(high|medium|low)$/.exec(risk_rank);
  if (!m) return null;
  return { severity: parseInt(m[1], 10), likelihood: parseInt(m[2], 10), rank: m[3] };
}

function _hazopRenderMatrix(rows) {
  var LEVELS = [5, 4, 3, 2, 1];
  // R4 阶段二修缮（P2）：语义色令牌替代硬编码 rgba()，双主题自动跟随
  var RANK_BG = {
    high: 'color-mix(in srgb, var(--danger) 15%, transparent)',
    medium: 'color-mix(in srgb, var(--warning) 15%, transparent)',
    low: 'color-mix(in srgb, var(--success) 15%, transparent)'
  };
  var hits = {};
  rows.forEach(function(r) {
    var p = _hazopParseRiskRank(r.risk_rank);
    if (!p) return;
    var key = 'S' + p.severity + '-L' + p.likelihood;
    if (!hits[key]) hits[key] = { rank: p.rank, count: 0 };
    hits[key].count += 1;
  });
  var gridStyle = 'display:grid;grid-template-columns:auto repeat(5,1fr);gap:2px;font-size:calc(10px * var(--font-scale))';
  var cells = '';
  cells += '<div style="display:flex;align-items:center;justify-content:center;padding:4px;color:var(--text-muted)">' + t('S\\L') + '</div>';
  [1, 2, 3, 4, 5].forEach(function(l) {
    cells += '<div style="text-align:center;padding:4px;background:var(--surface-hover);border-radius:4px;font-weight:600">L' + l + '</div>';
  });
  LEVELS.forEach(function(s) {
    cells += '<div style="display:flex;align-items:center;padding:4px;background:var(--surface-hover);border-radius:4px;font-weight:600">S' + s + '</div>';
    [1, 2, 3, 4, 5].forEach(function(l) {
      var key = 'S' + s + '-L' + l;
      var h = hits[key];
      var bg = h ? RANK_BG[h.rank] : 'var(--surface)';
      var txt = h ? ('<span style="font-weight:700">' + h.count + '</span>') : '<span style="color:var(--border)">·</span>';
      cells += '<div style="text-align:center;padding:6px 2px;border-radius:4px;background:' + bg + ';border:1px solid var(--border)">' + txt + '</div>';
    });
  });
  var legend = ['high', 'medium', 'low'].map(function(r) {
    return '<span style="display:inline-flex;align-items:center;gap:4px;margin-right:12px">' +
      '<span style="display:inline-block;width:12px;height:12px;border-radius:2px;background:' + RANK_BG[r] + ';border:1px solid var(--border)"></span>' +
      escapeHtml(t(HAZOP_RISK_LABEL[r] || r)) + '</span>';
  }).join('');
  var parsed = rows.filter(function(r) { return _hazopParseRiskRank(r.risk_rank); }).length;
  return '<div class="gw-card" style="padding:14px">' +
    '<div style="font-weight:800;margin-bottom:8px">' + t('风险矩阵（5×5）') +
      '<span style="font-weight:400;font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-left:8px">' +
        t('已评级 {n}/{total}', { n: parsed, total: rows.length }) + '</span></div>' +
    '<div style="' + gridStyle + '">' + cells + '</div>' +
    '<div style="margin-top:8px;font-size:calc(11px * var(--font-scale))">' + legend + '</div>' +
  '</div>';
}
var HAZOP_STATUS_LABEL = { draft: '草稿', generated: '已生成', reviewed: '已复核' };
var MOC_DIFF_STATUS_LABEL = { added: '新增', removed: '缺失', changed: '变化' };

function _hzUnwrap(res) {
  // O4：token 失效 → 清安全中心两个 op 缓存（共用本 unwrap，多清一个至多多验一次，安全）
  if (res && typeof res === 'object' && (res.errorCode === 'CAPABILITY_REQUIRED' || res.errorCode === 'CAPABILITY_EXPIRED')) {
    clearCapabilityTokenCache('hazop.edit'); clearCapabilityTokenCache('moc.edit');
  }
  if (res && typeof res === 'object' && 'ok' in res) return res.ok ? (res.data != null ? res.data : true) : null;
  return res;
}
// _hzErr → 已下沉为 gwApiErr（ui-components.js R2）
// （_hzJs/gwJsEsc 别名已随 P1-4 事件委托迁移移除：属性里不再有 JS，无需 JS 字符串转义）
var _hzErr = gwApiErr;

async function ensureHazopToken() {
  // O4：复用 app.js 共享会话缓存；TTL 唯一真相源在后端
  return acquireCapabilityToken('hazop.edit', t('编辑 HAZOP 研究会写入分析行表，请再次输入密码（本次会话内仅需验证一次）'));
}

// ── 页面外壳：Tab 骨架 ───────────────────────────────────────────────────────
async function renderSafetyCenter() {
  var el = getPageContentEl();
  if (!el) return;
  // SAFETY_TAB_2 接入点①（Tab 按钮）：V5-2 变更管理在此追加一个 tab 按钮，在 _SAFETY_TABS 数组里追加 { key:'moc', label:'变更管理' }
  var _SAFETY_TABS = [
    { key: 'hazop', label: t('HAZOP 辅助分析') },
    { key: 'moc',  label: t('变更管理') }
  ];
  var tabsHtml = '<div class="toolbar" style="padding:10px 14px;border-bottom:1px solid var(--border)">' +
    gwTabs({ tabs: _SAFETY_TABS, active: _safetyActiveTab, onSelect: 'safetySwitchTab' }) +
    '</div>';
  el.innerHTML = '<div class="page-container flex-col h-full">' + tabsHtml +
    '<div id="safetyTabBody" class="flex-1 overflow-hidden"></div></div>';
  await _safetyRenderActiveTab();
}

function safetySwitchTab(tab) {
  _safetyActiveTab = tab;
  renderSafetyCenter();
}

async function _safetyRenderActiveTab() {
  var body = document.getElementById('safetyTabBody');
  if (!body) return;
  if (_safetyActiveTab === 'hazop') return _hazopRenderInto(body);
  if (_safetyActiveTab === 'moc') return renderMocInto(body);
  body.innerHTML = '<div class="p-4">' + gwEmpty({ icon: 'construction', title: t('功能建设中') }) + '</div>';
}

var _SAFETY_SKELETON = '<div style="display:grid;grid-template-columns:300px 1fr;gap:12px;height:100%;padding:12px">' +
  '<div class="gw-card flex-col overflow-hidden"><div class="p-4" style="display:flex;flex-direction:column;gap:10px">' +
    '<div class="skeleton-line" style="width:60%;height:16px"></div>' +
    '<div class="skeleton-line" style="width:100%;height:40px"></div>' +
    '<div class="skeleton-line" style="width:100%;height:40px"></div>' +
    '<div class="skeleton-line" style="width:80%;height:40px"></div>' +
  '</div></div>' +
  '<div class="gw-card flex-col overflow-hidden"><div class="p-4" style="display:flex;flex-direction:column;gap:10px">' +
    '<div class="skeleton-line" style="width:40%;height:20px"></div>' +
    '<div class="skeleton-line" style="width:100%;height:60px"></div>' +
    '<div class="skeleton-line" style="width:100%;height:120px"></div>' +
  '</div></div></div>';

var _hazopStudiesCache = [];
var _mocListCache = [];

// ── Tab-1：HAZOP ─────────────────────────────────────────────────────────────
async function _hazopRenderInto(body) {
  body.innerHTML = _SAFETY_SKELETON;
  var canManage = !window.isOperatorRole || !window.isOperatorRole();
  var studies = [];
  var detail = null;
  try { studies = _hzUnwrap(await window.api.hazop.listStudies()) || []; } catch (e) { studies = []; }
  _hazopStudiesCache = studies;
  if (!_hazopStudyId && studies.length > 0) _hazopStudyId = studies[0].id;
  if (_hazopStudyId) {
    try { detail = _hzUnwrap(await window.api.hazop.getStudy(_hazopStudyId)); } catch (e) { detail = null; }
  }

  body.innerHTML = '<div style="display:grid;grid-template-columns:300px 1fr;gap:12px;height:100%;padding:12px">' +
    '<div class="gw-card flex-col overflow-hidden">' +
      '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px">' +
        '<div style="font-weight:700">' + escapeHtml(t('HAZOP 研究')) + '</div>' +
        '<span style="flex:1"></span>' +
        (canManage ? '<button class="gw-btn primary" ' + gwAction('safety.hazopShowGenerateModal') + '>' + icon('plus', { size: 14 }) + ' ' + escapeHtml(t('新建')) + '</button>' : '') +
      '</div>' +
      '<div class="flex-1 overflow-auto">' + _hazopRenderStudyList(studies) + '</div>' +
    '</div>' +
    '<div class="gw-card flex-col overflow-hidden">' +
      (detail ? _hazopRenderDetail(detail, canManage) : '<div class="p-4">' + gwEmptyState({
        icon: 'shield',
        title: '暂无 HAZOP 研究',
        reason: '选择工艺与装置区，系统自动生成分析底稿',
        actions: [
          { label: '一键载入演示', onclick: 'onboardingOpenFromEmpty()', variant: 'primary', icon: 'zap' },
        ].concat(canManage ? [{ label: '去新建研究', onclick: 'hazopShowGenerateModal()', variant: 'outline' }] : []),
      }) + '</div>') +
    '</div>' +
  '</div>';
}

function _hazopRenderStudyList(studies) {
  if (!studies.length) return '<div class="p-4">' + gwEmpty({ icon: 'folder', title: t('暂无 HAZOP 研究') }) + '</div>';
  return studies.map(function(s) {
    var active = String(s.id) === String(_hazopStudyId);
    return '<div ' + gwAction('safety.hazopSelectStudy', s.id) + ' style="padding:12px 14px;border-bottom:1px solid var(--border);cursor:pointer;' + (active ? 'background:var(--surface-hover)' : '') + '">' +
      '<div style="display:flex;align-items:center;gap:8px">' +
        '<span style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(s.title) + '</span>' +
        '<span class="gw-tag">' + escapeHtml(HAZOP_STATUS_LABEL[s.status] ? t(HAZOP_STATUS_LABEL[s.status]) : (s.status || '-')) + '</span>' +
      '</div>' +
      '<div class="text-xs text-gray-500" style="margin-top:6px">' + escapeHtml(s.process_code) + (s.area_code ? ' · ' + escapeHtml(s.area_code) : '') + '</div>' +
      '<div class="text-xs text-gray-500" style="margin-top:4px">' + escapeHtml(t('行数')) + ': <span class="mono-num">' + escapeHtml(String(s.row_count || 0)) + '</span> · ' + escapeHtml(t('已复核')) + ': <span class="mono-num">' + escapeHtml(String(s.reviewed_count || 0)) + '</span></div>' +
    '</div>';
  }).join('');
}

function _hazopRenderDetail(detail, canManage) {
  return '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
      '<div style="font-weight:800">' + escapeHtml(detail.title) + '</div>' +
      '<span class="gw-tag">' + escapeHtml(detail.process_code) + '</span>' +
      (detail.area_code ? '<span class="gw-tag">' + escapeHtml(detail.area_code) + '</span>' : '') +
      '<span style="flex:1"></span>' +
      '<button class="gw-btn-outline" ' + gwAction('safety.hazopExportReport') + '>' + icon('file-text', { size: 14 }) + ' ' + escapeHtml(t('导出报告')) + '</button>' +
      (canManage && detail.status === 'draft' ? '<button class="gw-btn-outline" ' + gwAction('safety.hazopTransitionStudy', 'submit_review') + '>' + icon('send', { size: 14 }) + ' ' + escapeHtml(t('提交评审')) + '</button>' : '') +
      (canManage && detail.status === 'in_review' ? '<button class="gw-btn-outline" ' + gwAction('safety.hazopTransitionStudy', 'complete_review') + '>' + icon('check-square', { size: 14 }) + ' ' + escapeHtml(t('完成复核')) + '</button>' : '') +
      (canManage && detail.status === 'reviewed' ? '<button class="gw-btn primary" ' + gwAction('safety.hazopTransitionStudy', 'approve') + '>' + icon('badge-check', { size: 14 }) + ' ' + escapeHtml(t('批准研究')) + '</button>' : '') +
      (canManage && detail.status === 'approved' ? '<button class="gw-btn-outline" ' + gwAction('safety.hazopCreateRevision') + '>' + icon('copy', { size: 14 }) + ' ' + escapeHtml(t('创建修订版本')) + '</button>' : '') +
      (canManage && (detail.status === 'in_review' || detail.status === 'reviewed') ? '<button class="gw-btn-outline" ' + gwAction('safety.hazopTransitionStudy', 'return_to_draft') + '>' + icon('undo-2', { size: 14 }) + ' ' + escapeHtml(t('退回草稿')) + '</button>' : '') +
      (canManage ? '<button class="gw-btn-outline" ' + gwAction('safety.hazopDeleteStudy') + '>' + icon('trash-2', { size: 14 }) + ' ' + escapeHtml(t('删除')) + '</button>' : '') +
    '</div>' +
    '<div class="flex-1 overflow-auto p-4" style="display:flex;flex-direction:column;gap:12px">' +
      '<div class="gw-card" style="padding:12px;border-left:3px solid var(--warning, #d97706)">' +
        '<div class="text-sm" style="color:var(--text-secondary)">' + icon('info', { size: 14 }) + ' ' + escapeHtml(t('证据等级：启发式；适用范围为当前工艺、区域和引导词覆盖。已复核 {n} 行；风险排序不可替代专家 HAZOP 结论。', { n: detail.evidence && detail.evidence.sample_count || 0 })) + '</div>' +
      '</div>' +
      _hazopRenderCoverage(detail.guideword_coverage_json) +
      _hazopRenderMatrix(detail.rows || []) +
      _hazopRenderRows(detail, canManage) +
    '</div>';
}

function _hazopRenderCoverage(raw) {
  var coverage = null;
  try { coverage = raw ? JSON.parse(raw) : null; } catch (e) { coverage = null; }
  if (!coverage || typeof coverage !== 'object') return '';
  var lines = Object.keys(HAZOP_PARAM_KIND_LABEL).filter(function(kind) {
    return Array.isArray(coverage[kind]) && coverage[kind].length > 0;
  }).map(function(kind) {
    var labels = coverage[kind].map(function(gw) { return t(HAZOP_GUIDEWORD_LABEL[gw] || gw); });
    return '<li><strong>' + escapeHtml(t(HAZOP_PARAM_KIND_LABEL[kind])) + '</strong>：' + escapeHtml(labels.join('、')) + '</li>';
  }).join('');
  if (!lines) return '';
  return '<div class="gw-card" style="padding:12px">' +
    '<div style="font-weight:800;margin-bottom:6px">' + icon('check-square', { size: 14 }) + ' ' + escapeHtml(t('本次引导词覆盖范围')) + '</div>' +
    '<ul style="margin:0;padding-left:18px;font-size:calc(12px * var(--font-scale));line-height:1.8">' + lines + '</ul>' +
  '</div>';
}

function _hazopRenderRows(detail, canManage) {
  var rows = detail.rows || [];
  if (!rows.length) {
    return '<div class="gw-card" style="padding:14px">' + gwEmpty({ icon: 'table', title: t('该研究没有分析行'), desc: t('可能所选装置区节点未绑定温度/压力/流量/液位测点') }) + '</div>';
  }
  // 按节点分组折叠
  var groups = {};
  var order = [];
  rows.forEach(function(r) {
    if (!groups[r.node_code]) { groups[r.node_code] = []; order.push(r.node_code); }
    groups[r.node_code].push(r);
  });
  return order.map(function(nodeCode) {
    var body = groups[nodeCode].map(function(r) { return _hazopRowTr(r, canManage); }).join('');
    return '<div class="gw-card" style="padding:0;overflow:hidden">' +
      '<div style="font-weight:800;padding:10px 14px;background:var(--surface-hover);border-bottom:1px solid var(--border)">' +
        icon('box', { size: 14 }) + ' ' + escapeHtml(nodeCode) + ' <span class="text-xs text-gray-500">(' + escapeHtml(String(groups[nodeCode].length)) + ' ' + escapeHtml(t('行')) + ')</span>' +
      '</div>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr>' +
        '<th>' + escapeHtml(t('参数')) + '</th><th>' + escapeHtml(t('引导词')) + '</th><th>' + escapeHtml(t('偏差')) + '</th>' +
        '<th>' + escapeHtml(t('原因')) + '</th><th>' + escapeHtml(t('后果')) + '</th><th>' + escapeHtml(t('保护措施')) + '</th>' +
        '<th>' + escapeHtml(t('建议')) + '</th><th>' + escapeHtml(t('风险')) + '</th><th></th>' +
      '</tr></thead><tbody>' + body + '</tbody></table></div>' +
    '</div>';
  }).join('');
}

function _hazopRowTr(r, canManage) {
  var gwLabel = HAZOP_GUIDEWORD_LABEL[r.guideword] ? t(HAZOP_GUIDEWORD_LABEL[r.guideword]) : r.guideword;
  var badge = r.ai_prefilled
    ? '<span class="gw-tag tag-calling">' + escapeHtml(t('AI 预填')) + '</span>'
    : '<span class="gw-tag tag-success">' + escapeHtml(t('已复核')) + '</span>';
  var _rp = _hazopParseRiskRank(r.risk_rank);
  var riskLabel = _rp ? (escapeHtml('S' + _rp.severity + '-L' + _rp.likelihood) + ' <span class="gw-tag ' + (_rp.rank === 'high' ? 'tag-danger' : _rp.rank === 'medium' ? 'tag-warning' : 'tag-success') + '">' + escapeHtml(t(HAZOP_RISK_LABEL[_rp.rank] || _rp.rank)) + '</span>')
    : (r.risk_rank && HAZOP_RISK_LABEL[r.risk_rank] ? t(HAZOP_RISK_LABEL[r.risk_rank]) : (r.risk_rank || '-'));
  return '<tr>' +
    '<td>' + escapeHtml(r.parameter) + '</td>' +
    '<td>' + escapeHtml(gwLabel) + '</td>' +
    '<td>' + escapeHtml(r.deviation || '-') + '</td>' +
    '<td class="text-xs">' + escapeHtml(r.causes || '-') + '</td>' +
    '<td class="text-xs">' + escapeHtml(r.consequences || '-') + '</td>' +
    '<td class="text-xs">' + escapeHtml(r.safeguards || '-') + '</td>' +
    '<td class="text-xs">' + escapeHtml(r.recommendation || '-') + '</td>' +
    '<td>' + riskLabel + '</td>' +
    '<td style="white-space:nowrap">' + badge +
      (canManage ? ' <button class="gw-btn-icon" title="' + escapeHtml(t('编辑')) + '" ' + gwAction('safety.hazopEditRow', r.id) + '>' + icon('pencil', { size: 13 }) + '</button>' : '') +
    '</td>' +
  '</tr>';
}

// ── 交互 ─────────────────────────────────────────────────────────────────────
async function hazopSelectStudy(id) {
  _hazopStudyId = id;
  var body = document.getElementById('safetyTabBody');
  if (!body) return renderSafetyCenter();
  var grid = body.querySelector('[style*="grid-template-columns"]');
  if (!grid || grid.children.length < 2) return _hazopRenderInto(body);
  var listContainer = grid.children[0].querySelector('.flex-1.overflow-auto');
  var savedScroll = listContainer ? listContainer.scrollTop : 0;
  var canManage = !window.isOperatorRole || !window.isOperatorRole();
  var detail = null;
  try { detail = _hzUnwrap(await window.api.hazop.getStudy(id)); } catch (e) {}
  if (listContainer) {
    listContainer.innerHTML = _hazopRenderStudyList(_hazopStudiesCache);
    listContainer.scrollTop = savedScroll;
  }
  grid.children[1].innerHTML = detail ? _hazopRenderDetail(detail, canManage)
    : '<div class="p-4">' + gwEmpty({ icon: 'shield-check', title: t('暂无 HAZOP 研究'), desc: t('选择工艺与装置区，系统自动生成分析底稿') }) + '</div>';
}

async function hazopTransitionStudy(action) {
  if (!_hazopStudyId) return;
  var token = await ensureHazopToken();
  if (!token) return;
  var res = await window.api.hazop.transitionStudy({ study_id: _hazopStudyId, action: action }, token);
  if (res && res.ok === false) return showToast(_hzErr(res, t('状态流转失败')), 'error');
  showToast(t('HAZOP 状态已更新'), 'success');
  _hazopRenderInto(document.getElementById('safetyTabBody'));
}

async function hazopCreateRevision() {
  if (!_hazopStudyId) return;
  var token = await ensureHazopToken();
  if (!token) return;
  var res = await window.api.hazop.createRevision(_hazopStudyId, token);
  if (res && res.ok === false) return showToast(_hzErr(res, t('创建修订版本失败')), 'error');
  var created = _hzUnwrap(res);
  if (created && created.id) _hazopStudyId = created.id;
  showToast(t('已创建 HAZOP 修订草稿'), 'success');
  _hazopRenderInto(document.getElementById('safetyTabBody'));
}

async function hazopShowGenerateModal() {
  var processes = [], nodes = [], areaDefs = [];
  try {
    var _pr = await window.api.graph.listProcesses();
    processes = (_pr && _pr.ok && Array.isArray(_pr.data)) ? _pr.data : (Array.isArray(_pr) ? _pr : []);
  } catch (e) { processes = []; }
  try {
    var _nr = await window.api.graph.listNodes();
    nodes = (_nr && _nr.ok && Array.isArray(_nr.data)) ? _nr.data : (Array.isArray(_nr) ? _nr : []);
  } catch (e) { nodes = []; }
  try {
    var _ar = await window.api.graph.listAreaDefs();
    areaDefs = (_ar && _ar.ok && Array.isArray(_ar.data)) ? _ar.data : (Array.isArray(_ar) ? _ar : []);
  } catch (e) { areaDefs = []; }
  window._hazopModalNodes = nodes;
  window._hazopModalAreaDefs = areaDefs;
  var procOpts = '<option value="">' + escapeHtml(t('请选择工艺')) + '</option>' +
    processes.map(function(p) {
      return '<option value="' + escapeHtml(p.process_code) + '">' + escapeHtml((p.process_name || p.process_code) + ' · ' + p.process_code) + '</option>';
    }).join('');
  var html = '<div style="display:grid;gap:10px">' +
    '<label>' + escapeHtml(t('研究标题')) + '<input id="hzTitle" class="gw-input" style="width:100%;margin-top:4px" placeholder="' + escapeHtml(t('例如：1#装置 HAZOP 初稿')) + '"></label>' +
    '<label>' + escapeHtml(t('工艺')) + '<select id="hzProcess" class="gw-select" style="width:100%;margin-top:4px" ' + gwAction.on('change', 'safety.hazopUpdateAreaOpts') + '>' + procOpts + '</select></label>' +
    '<label>' + escapeHtml(t('装置区（可空=整工艺）')) + '<select id="hzArea" class="gw-select" style="width:100%;margin-top:4px"><option value="">' + escapeHtml(t('全工艺（不限装置区）')) + '</option></select></label>' +
    '<div class="text-xs text-gray-500">' + escapeHtml(t('系统按节点绑定的温度/压力/流量/液位/组成测点与适用引导词生成分析行，并预填设计参数、介质危险性提示与既有保护措施。')) + '</div>' +
  '</div>';
  showModal(t('生成 HAZOP 底稿'), html,
    '<button class="btn btn-outline" ' + gwAction('safety.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('safety.hazopGenerate') + '>' + t('生成') + '</button>');
}

function hazopUpdateAreaOpts(processCode) {
  var sel = document.getElementById('hzArea');
  if (!sel) return;
  var nodes = window._hazopModalNodes || [];
  var filtered = processCode ? nodes.filter(function(n) { return n.process_code === processCode; }) : [];
  var seen = {};
  var areaDefs = Array.isArray(window._hazopModalAreaDefs) ? window._hazopModalAreaDefs : [];
  var areaOpts = filtered.filter(function(n) {
    if (!n.parent_area_code || seen[n.parent_area_code]) return false;
    seen[n.parent_area_code] = true;
    return true;
  }).map(function(n) {
    var area = areaDefs.filter(function(a) { return a.area_code === n.parent_area_code; })[0];
    var label = area && area.area_name ? (area.area_name + '（' + n.parent_area_code + '）') : n.parent_area_code;
    return '<option value="' + escapeHtml(n.parent_area_code) + '">' + escapeHtml(label) + '</option>';
  }).join('');
  sel.innerHTML = '<option value="">' + escapeHtml(t('全工艺（不限装置区）')) + '</option>' + areaOpts;
}

async function hazopGenerate() {
  var token = await ensureHazopToken();
  if (!token) return;
  var p = {
    title: document.getElementById('hzTitle').value.trim(),
    process_code: document.getElementById('hzProcess').value.trim(),
    area_code: document.getElementById('hzArea').value.trim() || null
  };
  if (!p.process_code) return showToast(t('请选择工艺'), 'error');
  var res = await window.api.hazop.generate(p, token);
  if (res && res.ok === false) return showToast(_hzErr(res, t('生成失败')), 'error');
  var data = _hzUnwrap(res);
  _hazopStudyId = data && data.studyId ? data.studyId : _hazopStudyId;
  var rowCount = (data && data.rowCount) || 0;
  closeModal();
  if (rowCount === 0) {
    showToast(t('已生成 0 行底稿，请确认工艺码正确且节点已绑定测点'), 'warning');
  } else {
    showToast(t('已生成 {n} 行 HAZOP 底稿', { n: rowCount }), 'success');
  }
  renderSafetyCenter();
}

function hazopEditRow(rowId) {
  var detail = null;
  window.api.hazop.getStudy(_hazopStudyId).then(function(res) {
    detail = _hzUnwrap(res);
    var row = (detail && detail.rows || []).filter(function(r) { return String(r.id) === String(rowId); })[0];
    if (!row) return showToast(t('行不存在'), 'error');
    var riskOpts = ['', 'high', 'medium', 'low'].map(function(v) {
      var label = v ? t(HAZOP_RISK_LABEL[v]) : t('未评');
      return '<option value="' + v + '"' + (row.risk_rank === v ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
    }).join('');
    var html = '<div style="display:grid;gap:10px">' +
      '<div class="text-xs text-gray-500">' + escapeHtml(row.parameter) + ' · ' + escapeHtml(row.deviation || '') + '</div>' +
      '<label>' + escapeHtml(t('原因')) + '<textarea id="hzCauses" class="gw-input" style="width:100%;height:56px;margin-top:4px">' + escapeHtml(row.causes || '') + '</textarea></label>' +
      '<label>' + escapeHtml(t('后果')) + '<textarea id="hzCons" class="gw-input" style="width:100%;height:56px;margin-top:4px">' + escapeHtml(row.consequences || '') + '</textarea></label>' +
      '<label>' + escapeHtml(t('保护措施')) + '<textarea id="hzSafe" class="gw-input" style="width:100%;height:56px;margin-top:4px">' + escapeHtml(row.safeguards || '') + '</textarea></label>' +
      '<label>' + escapeHtml(t('建议')) + '<textarea id="hzRec" class="gw-input" style="width:100%;height:56px;margin-top:4px">' + escapeHtml(row.recommendation || '') + '</textarea></label>' +
      '<label>' + escapeHtml(t('风险等级')) + '<select id="hzRisk" class="gw-select" style="width:100%;margin-top:4px">' + riskOpts + '</select></label>' +
    '</div>';
    showModal(t('编辑 HAZOP 分析行'), html,
      '<button class="btn btn-outline" ' + gwAction('safety.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('safety.hazopSaveRow', rowId) + '>' + t('保存') + '</button>');
  });
}

async function hazopSaveRow(rowId) {
  var token = await ensureHazopToken();
  if (!token) return;
  var patch = {
    causes: document.getElementById('hzCauses').value,
    consequences: document.getElementById('hzCons').value,
    safeguards: document.getElementById('hzSafe').value,
    recommendation: document.getElementById('hzRec').value,
    risk_rank: document.getElementById('hzRisk').value || null
  };
  var res = await window.api.hazop.updateRow({ row_id: rowId, patch: patch }, token);
  if (res && res.ok === false) return showToast(_hzErr(res, t('保存失败')), 'error');
  closeModal();
  showToast(t('已保存，本行转为「已复核」'), 'success');
  renderSafetyCenter();
}

function hazopDeleteStudy() {
  if (!_hazopStudyId) return;
  showConfirmModal(t('确认删除该 HAZOP 研究及其全部分析行？'), async function() {
    var token = await ensureHazopToken();
    if (!token) return;
    var res = await window.api.hazop.deleteStudy(_hazopStudyId, token);
    if (res && res.ok === false) return showToast(_hzErr(res, t('删除失败')), 'error');
    _hazopStudyId = null;
    showToast(t('已删除'), 'success');
    renderSafetyCenter();
  }, true);
}

async function hazopExportReport() {
  if (!_hazopStudyId) return;
  var lang = (typeof currentLang !== 'undefined' ? currentLang : 'zh') === 'en' ? 'en' : 'zh';
  var res = await window.api.hazop.reportHtml(_hazopStudyId, lang);
  if (res && res.ok === false) return showToast(_hzErr(res, t('生成报告失败')), 'error');
  var html = _hzUnwrap(res);
  if (!html) return showToast(t('报告内容为空'), 'error');
  var out = await window.api.report.exportDocRegistered(html, 'HAZOP-' + _hazopStudyId, { entity_type: 'hazop_study', entity_id: parseInt(String(_hazopStudyId), 10), report_type: 'hazop_report' });
  if (out && out.ok === false) return showToast(_hzErr(out, t('导出失败')), 'error');
  showToast(t('HAZOP 报告已导出'), 'success');
}

// ══ Tab-2：MOC 变更管理（V5-2）═══════════════════════════════════════════════
var _mocSelectedId = null;

var MOC_STATUS_LABEL = {
  draft: '草稿', assessed: '已分析', approved: '已批准', rejected: '已驳回', implemented: '已实施'
};
// 语义色类：草稿灰 / 已分析蓝 / 批准绿 / 驳回红 / 实施主色
var MOC_STATUS_CLASS = {
  draft:       'tag-draft',
  assessed:    'tag-calling',
  approved:    'tag-success',
  rejected:    'tag-danger',
  implemented: ''
};

async function ensureMocToken() {
  // O4：复用 app.js 共享会话缓存；TTL 唯一真相源在后端
  return acquireCapabilityToken('moc.edit', t('变更管理写操作会拍摄图谱快照并落库，请再次输入密码（本次会话内仅需验证一次）'));
}

async function renderMocInto(body) {
  body.innerHTML = _SAFETY_SKELETON;
  var canApprove = !window.isOperatorRole || !window.isOperatorRole();
  var list = [];
  var detail = null;
  try { list = _hzUnwrap(await window.api.moc.list()) || []; } catch (e) { list = []; }
  _mocListCache = list;
  if (!_mocSelectedId && list.length > 0) _mocSelectedId = list[0].id;
  if (_mocSelectedId) {
    try { detail = _hzUnwrap(await window.api.moc.get(_mocSelectedId)); } catch (e) { detail = null; }
  }

  body.innerHTML = '<div style="display:grid;grid-template-columns:320px 1fr;gap:12px;height:100%;padding:12px">' +
    '<div class="gw-card flex-col overflow-hidden">' +
      '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px">' +
        '<div style="font-weight:700">' + escapeHtml(t('变更单')) + '</div>' +
        '<span style="flex:1"></span>' +
        '<button class="gw-btn primary" ' + gwAction('safety.mocShowCreateModal') + '>' + icon('plus', { size: 14 }) + ' ' + escapeHtml(t('发起变更')) + '</button>' +
      '</div>' +
      '<div class="flex-1 overflow-auto">' + _mocRenderList(list) + '</div>' +
    '</div>' +
    '<div class="gw-card flex-col overflow-hidden">' +
      (detail ? _mocRenderDetail(detail, canApprove) : '<div class="p-4">' + gwEmpty({ icon: 'git-branch', title: t('暂无变更单'), desc: t('发起变更将自动锚定改前图谱快照') }) + '</div>') +
    '</div>' +
  '</div>';
}

function _mocStatusBadge(status) {
  var label = MOC_STATUS_LABEL[status] ? window.t(MOC_STATUS_LABEL[status]) : (status || '-');
  var cls = MOC_STATUS_CLASS.hasOwnProperty(status) ? MOC_STATUS_CLASS[status] : 'tag-draft';
  var extra = (status === 'implemented') ? ' style="background:var(--primary);color:var(--color-legacy-fff)"' : '';
  return '<span class="gw-tag' + (cls ? ' ' + cls : '') + '"' + extra + '>' + escapeHtml(label) + '</span>';
}

function _mocRenderList(list) {
  if (!list.length) return '<div class="p-4">' + gwEmpty({ icon: 'folder', title: t('暂无变更单') }) + '</div>';
  return list.map(function(m) {
    var active = String(m.id) === String(_mocSelectedId);
    return '<div ' + gwAction('safety.mocSelect', m.id) + ' style="padding:12px 14px;border-bottom:1px solid var(--border);cursor:pointer;' + (active ? 'background:var(--surface-hover)' : '') + '">' +
      '<div style="display:flex;align-items:center;gap:8px">' +
        '<span style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(m.title) + '</span>' +
        _mocStatusBadge(m.status) +
      '</div>' +
      '<div class="text-xs text-gray-500" style="margin-top:6px">' + escapeHtml(m.process_code) + ' · ' + escapeHtml(m.requester || '-') + '</div>' +
    '</div>';
  }).join('');
}

function _mocRenderDetail(m, canApprove) {
  var diff = null, ruleCheck = null;
  try { diff = m.diff_json ? JSON.parse(m.diff_json) : null; } catch (e) { diff = null; }
  try { ruleCheck = m.rule_check_json ? JSON.parse(m.rule_check_json) : null; } catch (e) { ruleCheck = null; }

  var canAssess = m.status === 'draft' || m.status === 'assessed';
  var actions = '<button class="gw-btn-outline" ' + gwAction('safety.mocExportReport') + '>' + icon('file-text', { size: 14 }) + ' ' + escapeHtml(t('导出记录单')) + '</button>';
  if (canAssess) actions += '<button class="gw-btn primary" ' + gwAction('safety.mocAssess') + '>' + icon('activity', { size: 14 }) + ' ' + escapeHtml(t('影响分析')) + '</button>';

  return '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
      '<div style="font-weight:800">' + escapeHtml(m.title) + '</div>' +
      '<span class="gw-tag">' + escapeHtml(m.process_code) + '</span>' +
      _mocStatusBadge(m.status) +
      '<span style="flex:1"></span>' +
      actions +
    '</div>' +
    '<div class="flex-1 overflow-auto p-4" style="display:flex;flex-direction:column;gap:12px">' +
      '<div class="gw-card" style="padding:12px">' +
        '<div class="text-xs text-gray-500">' + escapeHtml(t('发起人')) + ': ' + escapeHtml(m.requester || '-') + ' · ' + escapeHtml(m.created_at || '') + '</div>' +
        '<div class="text-sm" style="margin-top:6px">' + escapeHtml(t('变更原因')) + ': ' + escapeHtml(m.reason || '-') + '</div>' +
        '<div class="text-xs text-gray-500 mono-num" style="margin-top:6px">' + escapeHtml(t('改前快照')) + ' #' + escapeHtml(String(m.before_snapshot_id || '-')) + ' · ' + escapeHtml(t('改后快照')) + ' #' + escapeHtml(String(m.after_snapshot_id || '-')) + '</div>' +
      '</div>' +
      _mocRenderDiff(diff) +
      _mocRenderRuleCheck(ruleCheck) +
      _mocRenderEcon(m) +
      (canApprove ? _mocRenderApproval(m) : '') +
    '</div>';
}

function _mocRenderDiff(diff) {
  if (!diff) return '<div class="gw-card" style="padding:12px">' + gwEmpty({ icon: 'git-compare', title: t('尚未影响分析'), desc: t('点击「影响分析」拍摄改后快照并对比拓扑差异') }) + '</div>';
  var s = diff.summary || {};
  function stat(labelKey, added, removed, changed) {
    return '<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">' +
      '<span style="font-weight:700">' + escapeHtml(window.t(labelKey)) + '</span>' +
      '<span style="color:var(--success)">' + escapeHtml(window.t('新增')) + ' <span class="mono-num">' + escapeHtml(String(added || 0)) + '</span></span>' +
      '<span style="color:var(--danger)">' + escapeHtml(window.t('缺失')) + ' <span class="mono-num">' + escapeHtml(String(removed || 0)) + '</span></span>' +
      '<span style="color:var(--warning)">' + escapeHtml(window.t('变化')) + ' <span class="mono-num">' + escapeHtml(String(changed || 0)) + '</span></span>' +
    '</div>';
  }
  var nodesHtml = (diff.nodes || []).map(function(n) {
    var color = n.status === 'added' ? 'var(--success)' : (n.status === 'removed' ? 'var(--danger)' : 'var(--warning)');
    var chg = (n.changes || []).map(function(c) { return escapeHtml(c.field); }).join('、');
    return '<li style="color:' + color + '"><span class="mono-num">' + escapeHtml(n.node_code) + '</span> · ' + escapeHtml(window.t(MOC_DIFF_STATUS_LABEL[n.status] || n.status)) + (chg ? ' (' + chg + ')' : '') + '</li>';
  }).join('');
  var edgesHtml = (diff.edges || []).map(function(e) {
    var color = e.status === 'added' ? 'var(--success)' : (e.status === 'removed' ? 'var(--danger)' : 'var(--warning)');
    return '<li style="color:' + color + '"><span class="mono-num">' + escapeHtml(e.from_code + '→' + e.to_code) + '</span>' + (e.medium ? ' |' + escapeHtml(e.medium) : '') + ' · ' + escapeHtml(window.t(MOC_DIFF_STATUS_LABEL[e.status] || e.status)) + '</li>';
  }).join('');
  return '<div class="gw-card" style="padding:12px;display:flex;flex-direction:column;gap:8px">' +
    '<div style="font-weight:800">' + icon('git-compare', { size: 14 }) + ' ' + escapeHtml(t('拓扑差异')) + '</div>' +
    stat('节点', s.node_added, s.node_removed, s.node_changed) +
    stat('管线', s.edge_added, s.edge_removed, s.edge_changed) +
    (nodesHtml ? '<ul style="margin:4px 0 0 16px;font-size:calc(12px * var(--font-scale))">' + nodesHtml + '</ul>' : '') +
    (edgesHtml ? '<ul style="margin:4px 0 0 16px;font-size:calc(12px * var(--font-scale))">' + edgesHtml + '</ul>' : '') +
  '</div>';
}

function _mocRenderRuleCheck(rc) {
  if (!rc) return '';
  var hits = rc.hits || [];
  var head = '<div style="font-weight:800">' + icon('shield-alert', { size: 14 }) + ' ' + escapeHtml(t('规则重检')) + ' ' +
    '<span style="color:var(--danger)">' + escapeHtml(t('红灯')) + ' <span class="mono-num">' + escapeHtml(String(rc.red || 0)) + '</span></span> · ' +
    '<span style="color:var(--warning)">' + escapeHtml(t('黄灯')) + ' <span class="mono-num">' + escapeHtml(String(rc.yellow || 0)) + '</span></span></div>';
  var listHtml = hits.length ? '<ul style="margin:4px 0 0 16px;font-size:calc(12px * var(--font-scale))">' + hits.map(function(h) {
    var color = h.level === 'red' ? 'var(--danger)' : 'var(--warning)';
    return '<li style="color:' + color + '">' + escapeHtml(h.detail) + '</li>';
  }).join('') + '</ul>' : '<div class="text-xs text-gray-500" style="margin-top:4px">' + escapeHtml(t('无命中，变更未触及既有约束/极值/危险介质')) + '</div>';
  return '<div class="gw-card" style="padding:12px;display:flex;flex-direction:column;gap:6px">' + head + listHtml + '</div>';
}

function _mocFmtDelta(n) {
  if (!isFinite(n)) return '-';
  return (n >= 0 ? '+' : '') + n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function _mocRenderEcon(m) {
  var hasEcon = m.econ_impact_json && m.status !== 'draft';
  var bodyHtml;
  if (hasEcon) {
    var impact = null;
    try { impact = JSON.parse(m.econ_impact_json); } catch (e) { impact = null; }
    if (impact && impact.status === 'incomplete') {
      var missing = Array.isArray(impact.missing_inputs) ? impact.missing_inputs : [];
      bodyHtml = '<div class="text-xs text-gray-500">' + escapeHtml(t('经济影响数据不完整，未输出 0 值或正式收益结论')) +
        (missing.length ? '<div style="margin-top:4px">' + missing.map(function(item) { return escapeHtml(String(item.reason || item.code || '')); }).join('；') + '</div>' : '') + '</div>';
    } else if (impact && impact.deltaProfit !== undefined) {
      var profit = parseFloat(String(impact.deltaProfit));
      var cost = parseFloat(String(impact.deltaCost || 0));
      var profitColor = profit >= 0 ? 'var(--success)' : 'var(--danger)';
      var costColor = cost <= 0 ? 'var(--success)' : 'var(--danger)';
      var riskMap = { high: '高', mid: '中', low: '低' };
      var riskLabel = riskMap[impact.riskLevel] ? t(riskMap[impact.riskLevel]) : (impact.riskLevel || '-');
      bodyHtml = '<div style="display:flex;gap:14px;flex-wrap:wrap;font-size:calc(12px * var(--font-scale));margin-top:8px">' +
        '<span style="color:var(--text-secondary)">' + escapeHtml(t('预计收益')) + ' <span class="mono-num" style="font-weight:700;color:' + profitColor + '">' + escapeHtml(_mocFmtDelta(profit)) + escapeHtml(t('/批')) + '</span></span>' +
        '<span style="color:var(--text-secondary)">' + escapeHtml(t('成本 Δ')) + ' <span class="mono-num" style="font-weight:700;color:' + costColor + '">' + escapeHtml(_mocFmtDelta(cost)) + '</span></span>' +
        '<span style="color:var(--text-secondary)">' + escapeHtml(t('风险')) + ' ' + escapeHtml(riskLabel) + '</span>' +
        '<span class="text-xs text-gray-500">' + escapeHtml(t('边际估算，非财务核算')) + '</span>' +
      '</div>';
    } else {
      bodyHtml = '<div class="text-xs text-gray-500">' + escapeHtml(t('经济数据格式异常')) + '</div>';
    }
  } else {
    bodyHtml = '<div class="text-xs text-gray-500">' + escapeHtml(t('待经济模块')) + '</div>';
  }
  return '<div class="gw-card" style="padding:12px;' + (hasEcon ? '' : 'opacity:0.6') + '">' +
    '<div style="font-weight:800">' + icon('trending-up', { size: 14 }) + ' ' + escapeHtml(t('经济影响')) + '</div>' +
    bodyHtml +
  '</div>';
}

function _mocRenderApproval(m) {
  var canApprove = m.status === 'assessed';
  var canImplement = m.status === 'approved';
  var reviewLabel = m.review_mode === 'independent_review' ? t('独立复核') : t('专家自复核');
  var already = (m.status === 'approved' || m.status === 'rejected' || m.status === 'implemented')
    ? '<div class="text-xs text-gray-500" style="margin-top:6px">' + escapeHtml(t('审批人')) + ': ' + escapeHtml(m.approver || '-') + ' · ' + escapeHtml(m.approved_at || '') + ' · ' + escapeHtml(reviewLabel) + (m.approve_note ? ' · ' + escapeHtml(m.approve_note) : '') + '</div>'
    : '';
  var btns = '';
  if (canApprove) {
    btns = '<button class="gw-btn primary" ' + gwAction('safety.mocApprove', 'approve') + '>' + escapeHtml(t('批准')) + '</button>' +
           '<button class="gw-btn-outline" ' + gwAction('safety.mocApprove', 'reject') + '>' + escapeHtml(t('驳回')) + '</button>';
  } else if (canImplement) {
    btns = '<button class="gw-btn primary" ' + gwAction('safety.mocApprove', 'implement') + '>' + escapeHtml(t('确认实施')) + '</button>';
  }
  if (!btns && !already) return '';
  return '<div class="gw-card" style="padding:12px;border-left:3px solid var(--primary)">' +
    '<div style="font-weight:800">' + icon('check-circle', { size: 14 }) + ' ' + escapeHtml(t('审批区')) + '</div>' +
    (btns ? '<div style="display:flex;gap:8px;margin-top:8px">' + btns + '</div>' : '') +
    already +
  '</div>';
}

async function mocSelect(id) {
  _mocSelectedId = id;
  var body = document.getElementById('safetyTabBody');
  if (!body) return renderSafetyCenter();
  var grid = body.querySelector('[style*="grid-template-columns"]');
  if (!grid || grid.children.length < 2) return renderMocInto(body);
  var listContainer = grid.children[0].querySelector('.flex-1.overflow-auto');
  var savedScroll = listContainer ? listContainer.scrollTop : 0;
  var canApprove = !window.isOperatorRole || !window.isOperatorRole();
  var detail = null;
  try { detail = _hzUnwrap(await window.api.moc.get(id)); } catch (e) {}
  if (listContainer) {
    listContainer.innerHTML = _mocRenderList(_mocListCache);
    listContainer.scrollTop = savedScroll;
  }
  grid.children[1].innerHTML = detail ? _mocRenderDetail(detail, canApprove)
    : '<div class="p-4">' + gwEmpty({ icon: 'git-branch', title: t('暂无变更单'), desc: t('发起变更将自动锚定改前图谱快照') }) + '</div>';
}

async function mocShowCreateModal() {
  var processes = [];
  try {
    var _pr = await window.api.graph.listProcesses();
    processes = (_pr && _pr.ok && Array.isArray(_pr.data)) ? _pr.data : (Array.isArray(_pr) ? _pr : []);
  } catch (e) { processes = []; }
  var procOpts = processes.length
    ? '<option value="">' + escapeHtml(t('请选择工艺')) + '</option>' + processes.map(function(p) {
        return '<option value="' + escapeHtml(p.process_code) + '">' + escapeHtml((p.process_name || p.process_code) + ' · ' + p.process_code) + '</option>';
      }).join('')
    : '<option value="">' + escapeHtml(t('暂无工艺（请先在图谱配置中心注册）')) + '</option>';
  var html = '<div style="display:grid;gap:10px">' +
    '<label>' + escapeHtml(t('变更标题')) + '<input id="mocTitle" class="gw-input" style="width:100%;margin-top:4px" placeholder="' + escapeHtml(t('例如：R-101 设计温度上调')) + '"></label>' +
    '<label>' + escapeHtml(t('工艺')) + '<select id="mocProcess" class="gw-select" style="width:100%;margin-top:4px">' + procOpts + '</select></label>' +
    '<label>' + escapeHtml(t('变更原因')) + '<textarea id="mocReason" class="gw-input" style="width:100%;height:56px;margin-top:4px" placeholder="' + escapeHtml(t('工艺/设备/操作变更的背景与目的')) + '"></textarea></label>' +
    '<div class="text-xs text-gray-500">' + escapeHtml(t('发起时系统自动拍摄该工艺当前图谱作为改前快照（sha256 锚定）。')) + '</div>' +
  '</div>';
  showModal(t('发起变更单'), html,
    '<button class="btn btn-outline" ' + gwAction('safety.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('safety.mocCreate') + '>' + t('发起') + '</button>');
}

async function mocCreate() {
  var token = await ensureMocToken();
  if (!token) return;
  var p = {
    title: document.getElementById('mocTitle').value.trim(),
    process_code: document.getElementById('mocProcess').value.trim(),
    reason: document.getElementById('mocReason').value.trim() || null
  };
  var res = await window.api.moc.create(p, token);
  if (res && res.ok === false) return showToast(_hzErr(res, t('发起失败')), 'error');
  var data = _hzUnwrap(res);
  _mocSelectedId = data && data.id ? data.id : _mocSelectedId;
  closeModal();
  showToast(t('已发起变更单并锚定改前快照'), 'success');
  renderSafetyCenter();
}

async function mocAssess() {
  if (!_mocSelectedId) return;
  var token = await ensureMocToken();
  if (!token) return;
  var res = await window.api.moc.assess(_mocSelectedId, token);
  if (res && res.ok === false) return showToast(_hzErr(res, t('影响分析失败')), 'error');
  showToast(t('影响分析完成'), 'success');
  renderSafetyCenter();
}

function mocApprove(verdict) {
  if (!_mocSelectedId) return;
  var titleMap = { approve: t('批准变更'), reject: t('驳回变更'), implement: t('确认实施') };
  var html = '<div style="display:grid;gap:10px">' +
    '<label>' + escapeHtml(t('审批意见')) + '<textarea id="mocNote" class="gw-input" style="width:100%;height:64px;margin-top:4px" placeholder="' + escapeHtml(t('可选，留痕审批理由')) + '"></textarea></label>' +
  '</div>';
  showModal(titleMap[verdict] || t('审批'), html,
    '<button class="btn btn-outline" ' + gwAction('safety.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('safety.mocDoApprove', verdict) + '>' + t('确认') + '</button>');
}

async function mocDoApprove(verdict) {
  var token = await ensureMocToken();
  if (!token) return;
  var note = document.getElementById('mocNote') ? document.getElementById('mocNote').value.trim() : '';
  var res = await window.api.moc.approve(_mocSelectedId, verdict, note || null, token);
  if (res && res.ok === false) return showToast(_hzErr(res, t('审批失败')), 'error');
  closeModal();
  showToast(t('审批已留痕'), 'success');
  renderSafetyCenter();
}

async function mocExportReport() {
  if (!_mocSelectedId) return;
  var lang = (typeof currentLang !== 'undefined' ? currentLang : 'zh') === 'en' ? 'en' : 'zh';
  var res = await window.api.moc.reportHtml(_mocSelectedId, lang);
  if (res && res.ok === false) return showToast(_hzErr(res, t('生成记录单失败')), 'error');
  var html = _hzUnwrap(res);
  if (!html) return showToast(t('记录单内容为空'), 'error');
  var out = await window.api.report.exportDocRegistered(html, 'MOC-' + _mocSelectedId, { entity_type: 'moc_request', entity_id: parseInt(String(_mocSelectedId), 10), report_type: 'moc_record' });
  if (out && out.ok === false) return showToast(_hzErr(out, t('导出失败')), 'error');
  showToast(t('变更记录单已导出'), 'success');
}

// ── P1-4 事件委托注册（薄转调，业务逻辑一律留在上方原函数里）─────────────────────
gwRegisterActions({
  // HAZOP
  'safety.hazopShowGenerateModal': function () { hazopShowGenerateModal(); },
  'safety.hazopSelectStudy': function (id) { hazopSelectStudy(id); },
  'safety.hazopExportReport': function () { hazopExportReport(); },
  'safety.hazopTransitionStudy': function (action) { hazopTransitionStudy(action); },
  'safety.hazopCreateRevision': function () { hazopCreateRevision(); },
  'safety.hazopDeleteStudy': function () { hazopDeleteStudy(); },
  'safety.hazopEditRow': function (rowId) { hazopEditRow(rowId); },
  // 原内联：onchange="hazopUpdateAreaOpts(this.value)" → this.value 改读 el.value
  'safety.hazopUpdateAreaOpts': function (el) { hazopUpdateAreaOpts(el.value); },
  'safety.hazopGenerate': function () { hazopGenerate(); },
  'safety.hazopSaveRow': function (rowId) { hazopSaveRow(rowId); },
  'safety.closeModal': function () { closeModal(); },

  // MOC
  'safety.mocShowCreateModal': function () { mocShowCreateModal(); },
  'safety.mocSelect': function (id) { mocSelect(id); },
  'safety.mocExportReport': function () { mocExportReport(); },
  'safety.mocAssess': function () { mocAssess(); },
  'safety.mocApprove': function (verdict) { mocApprove(verdict); },
  'safety.mocCreate': function () { mocCreate(); },
  'safety.mocDoApprove': function (verdict) { mocDoApprove(verdict); }
});
