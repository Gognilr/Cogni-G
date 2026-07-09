// ============================================================
// 研发放大推演中心 — V4.0 B1/B2 外壳
// 依赖: app.js 核心工具（t / escapeHtml / icon / showToast / showModal / closeModal）
// ============================================================

var _scaleupProjectId = null;
var _scaleupTab = 'levels';
var _scaleupEconRunId = null;
var _scaleupRiskRunId = null;
var _scaleupDiffA = 'lab';
var _scaleupDiffB = 'prod';
var _scaleupDiffData = null;
// O4：scaleup.edit token 走 app.js 共享会话缓存；前端不再自算 TTL。
var SCALEUP_LEVELS = [
  { key: 'lab', label: '小试' },
  { key: 'pilot', label: '中试' },
  { key: 'prod', label: '生产' }
];

function _scaleupUnwrap(res) {
  // O4：token 失效 → 清 scaleup.edit 缓存，下次操作重新验证
  if (res && typeof res === 'object' && (res.errorCode === 'CAPABILITY_REQUIRED' || res.errorCode === 'CAPABILITY_EXPIRED')) clearCapabilityTokenCache('scaleup.edit');
  if (res && typeof res === 'object' && 'ok' in res) return res.ok ? (res.data != null ? res.data : true) : null;
  return res;
}

function _scaleupErr(res, fallback) {
  if (res && typeof res === 'object' && res.ok === false) return res.errorMsg || res.error || fallback;
  return fallback;
}

async function ensureScaleupToken() {
  // O4：复用 app.js 共享会话缓存；TTL 唯一真相源在后端
  return acquireCapabilityToken('scaleup.edit', t('编辑放大项目为高危操作，请再次输入密码（本次会话内仅需验证一次）'));
}

function _scaleupParseJsonObject(raw, label) {
  if (!raw || !String(raw).trim()) return {};
  var obj = null;
  try { obj = JSON.parse(String(raw)); } catch (e) { throw new Error(label + t('必须是合法 JSON')); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(label + t('必须是 JSON 对象'));
  var out = {};
  Object.keys(obj).forEach(function(key) {
    var n = parseFloat(String(obj[key]));
    if (isFinite(n)) out[key] = n;
  });
  return out;
}

function _scaleupBasisText(json) {
  if (!json) return '-';
  try {
    var o = JSON.parse(json);
    var parts = [];
    if (o.volume_m3 != null) parts.push(t('容积') + '=' + escapeHtml(String(o.volume_m3)) + ' m3');
    if (o.throughput_tph != null) parts.push(t('处理量') + '=' + escapeHtml(String(o.throughput_tph)) + ' t/h');
    if (o.geom_ratio != null) parts.push(t('几何比') + '=' + escapeHtml(String(o.geom_ratio)));
    if (o.batch_size_kg != null) parts.push(t('批量') + '=' + escapeHtml(String(o.batch_size_kg)) + ' kg');
    return parts.length ? parts.join('<br>') : escapeHtml(JSON.stringify(o));
  } catch (e) {
    return escapeHtml(String(json));
  }
}

function _scaleupFmtMoney(v, currency) {
  var n = parseFloat(String(v));
  if (!isFinite(n)) return '-';
  return (currency || 'CNY') + ' ' + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function _scaleupFmtRatio(v) {
  var n = parseFloat(String(v));
  if (!isFinite(n)) return '-';
  return (n * 100).toFixed(2) + '%';
}

async function renderScaleupCenter() {
  var el = getPageContentEl();
  if (!el) return;
  var canManage = !window.isOperatorRole || !window.isOperatorRole();
  var projects = [];
  var detail = null;
  try { projects = _scaleupUnwrap(await window.api.scaleup.listProjects()) || []; } catch (e) { projects = []; }
  if (!_scaleupProjectId && projects.length > 0) _scaleupProjectId = projects[0].id;
  if (_scaleupProjectId) {
    try { detail = _scaleupUnwrap(await window.api.scaleup.getProject(_scaleupProjectId)); } catch (e) { detail = null; }
  }

  var html = '<div class="page-container h-full" style="display:grid;grid-template-columns:300px 1fr;gap:12px">' +
    '<div class="gw-card flex-col overflow-hidden">' +
      '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px">' +
        '<div style="font-weight:700">' + escapeHtml(t('放大项目')) + '</div>' +
        '<span style="flex:1"></span>' +
        (canManage ? '<button class="gw-btn primary" onclick="scaleupShowProjectModal()">' + icon('plus', { size: 14 }) + ' ' + t('新建') + '</button>' : '') +
      '</div>' +
      '<div class="flex-1 overflow-auto">' + _scaleupRenderProjectList(projects) + '</div>' +
    '</div>' +
    '<div class="gw-card flex-col overflow-hidden">' +
      (detail ? _scaleupRenderDetail(detail, canManage) : '<div class="p-4">' + gwEmptyState({
        icon: 'layers',
        title: '暂无放大项目',
        reason: '先创建一个放大项目，再维护小试/中试/生产三级档案',
        actions: [
          { label: '一键载入演示', onclick: 'onboardingOpenFromEmpty()', variant: 'primary', icon: 'zap' },
        ].concat(canManage ? [{ label: '去新建项目', onclick: 'scaleupShowProjectModal()', variant: 'outline' }] : []),
      }) + '</div>') +
    '</div>' +
  '</div>';
  el.innerHTML = html;
}

function _scaleupRenderProjectList(projects) {
  if (!projects.length) return '<div class="p-4">' + gwEmpty({ icon: 'folder', title: t('暂无放大项目') }) + '</div>';
  return projects.map(function(p) {
    var active = String(p.id) === String(_scaleupProjectId);
    return '<div onclick="scaleupSelectProject(' + p.id + ')" style="padding:12px 14px;border-bottom:1px solid var(--border);cursor:pointer;' + (active ? 'background:var(--surface-hover)' : '') + '">' +
      '<div style="display:flex;align-items:center;gap:8px">' +
        '<span style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(p.name) + '</span>' +
        '<span class="gw-tag">' + escapeHtml(String(p.level_count || 0)) + '/3</span>' +
      '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:6px">' +
        escapeHtml(p.description || t('无描述')) +
      '</div>' +
    '</div>';
  }).join('');
}

function _scaleupRenderDetail(detail, canManage) {
  var tabs = [
    { id: 'levels', label: t('三级档案') },
    { id: 'runs', label: t('推演记录') },
    { id: 'risk', label: t('风险') },
    { id: 'topo', label: t('拓扑差异') },
    { id: 'economy', label: t('经济性') }
  ];
  var tabHtml = tabs.map(function(tb) {
    return '<button class="gw-btn' + (_scaleupTab === tb.id ? ' primary' : '') + '" onclick="scaleupSwitchTab(\'' + tb.id + '\')">' + escapeHtml(tb.label) + '</button>';
  }).join('');
  return '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
      '<div style="font-weight:800">' + escapeHtml(detail.name) + '</div>' +
      '<span class="gw-tag">' + escapeHtml(t('单机·非实时')) + '</span>' +
      '<span style="flex:1"></span>' +
      tabHtml +
      (canManage ? '<button class="gw-btn-outline" onclick="scaleupDeleteProject(' + detail.id + ')">' + icon('trash', { size: 14 }) + ' ' + t('删除') + '</button>' : '') +
    '</div>' +
    '<div class="flex-1 overflow-auto p-4">' +
      (_scaleupTab === 'economy' ? _scaleupRenderEconomy(detail, canManage)
        : (_scaleupTab === 'topo' ? _scaleupRenderTopo(detail)
        : (_scaleupTab === 'risk' ? _scaleupRenderRisk(detail, canManage)
        : (_scaleupTab === 'runs' ? _scaleupRenderRuns(detail, canManage)
        : _scaleupRenderLevels(detail, canManage))))) +
    '</div>';
}

function _scaleupRenderLevels(detail, canManage) {
  return '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px">' +
    SCALEUP_LEVELS.map(function(lv) {
      var row = detail.levels ? detail.levels[lv.key] : null;
      return '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
        '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' +
          '<div style="font-weight:800">' + escapeHtml(t(lv.label)) + '</div>' +
          '<span class="gw-tag ' + (row && row.process_code ? 'success' : '') + '">' + (row && row.process_code ? t('已绑定') : t('未绑定')) + '</span>' +
          '<span style="flex:1"></span>' +
          (canManage ? '<button class="gw-btn-outline" onclick="scaleupShowLevelModal(\'' + lv.key + '\')">' + icon('link', { size: 14 }) + ' ' + t('绑定图谱') + '</button>' : '') +
        '</div>' +
        '<div class="detail-grid" style="grid-template-columns:1fr">' +
          '<div class="detail-item"><div class="label">' + t('绑定工艺') + '</div><div class="value">' + escapeHtml(row ? (row.process_name || row.process_code || '-') : '-') + '</div></div>' +
          '<div class="detail-item"><div class="label">' + t('规模基准') + '</div><div class="value mono-num">' + _scaleupBasisText(row ? row.scale_basis_json : null) + '</div></div>' +
          '<div class="detail-item"><div class="label">' + t('数据状态') + '</div><div class="value">' + escapeHtml(row && row.dataset_note ? row.dataset_note : t('未填写')) + '</div></div>' +
        '</div>' +
      '</div>';
    }).join('') +
  '</div>';
}

function _scaleupRenderRuns(detail, canManage) {
  var levelOptions = SCALEUP_LEVELS.map(function(lv) { return '<option value="' + lv.key + '">' + t(lv.label) + '</option>'; }).join('');
  var html = '<div style="display:grid;grid-template-columns:360px 1fr;gap:12px">' +
    '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
      '<div style="font-weight:700;margin-bottom:10px">' + t('发起放大推演') + '</div>' +
      '<div class="form-group"><label class="form-label">' + t('从级别') + '</label><select id="suFrom" class="gw-select" style="width:100%">' + levelOptions + '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('到级别') + '</label><select id="suTo" class="gw-select" style="width:100%"><option value="pilot">' + t('中试') + '</option><option value="prod">' + t('生产') + '</option></select></div>' +
      '<div class="form-group"><label class="form-label">' + t('目标工况 JSON') + '</label><textarea id="suPoint" class="form-textarea" style="height:110px" placeholder="{&quot;temp&quot;: 120}"></textarea></div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6;margin-bottom:10px">' + t('推演结果必须显示置信区间；超训练域会以 OOD 警示展示。') + '</div>' +
      (canManage ? '<button class="gw-btn primary" onclick="scaleupRun()">' + icon('play', { size: 14 }) + ' ' + t('开始推演') + '</button>' : '') +
    '</div>' +
    '<div id="scaleupRunsBox">' + t('加载中…') + '</div>' +
  '</div>';
  setTimeout(function() { scaleupRenderRunsBox(detail.id); }, 0);
  return html;
}

window.scaleupRenderRunsBox = async function(projectId) {
  var box = document.getElementById('scaleupRunsBox');
  if (!box) return;
  var runs = [];
  try { runs = _scaleupUnwrap(await window.api.scaleup.listRuns(projectId)) || []; } catch (e) { runs = []; }
  if (!runs.length) {
    box.innerHTML = '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'activity', title: t('暂无推演记录') }) + '</div>';
    return;
  }
  box.innerHTML = runs.map(function(run) {
    var pred = {};
    try { pred = run.predict_json ? JSON.parse(run.predict_json) : {}; } catch (e) { pred = {}; }
    var cards = Object.keys(pred).map(function(fc) {
      var p = pred[fc] || {};
      return '<div class="detail-item"><div class="label mono-num">' + escapeHtml(fc) + '</div><div class="value mono-num">' +
        escapeHtml(String(p.mean)) + ' ± [' + escapeHtml(String(p.ci_low)) + ', ' + escapeHtml(String(p.ci_high)) + ']</div></div>';
    }).join('');
    return '<div class="gw-card" style="padding:14px;border:1px solid var(--border);margin-bottom:10px">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">' +
        '<b>#' + run.id + '</b><span class="gw-tag">' + escapeHtml(run.from_level + ' → ' + run.to_level) + '</span>' +
        (run.ood ? '<span class="gw-tag danger">' + t('超训练域，仅供参考') + '</span>' : '<span class="gw-tag success">' + t('训练域内') + '</span>') +
        '<span style="flex:1"></span><span class="mono-num text-gray-500">' + escapeHtml(run.created_at || '') + '</span>' +
      '</div>' +
      '<div class="detail-grid">' + (cards || '<div class="text-gray-500">' + t('无预测目标') + '</div>') + '</div>' +
    '</div>';
  }).join('');
};

function _scaleupStatusTag(status) {
  var map = { added: { cls: 'success', label: t('新增') }, removed: { cls: 'danger', label: t('缺失') }, changed: { cls: 'warning', label: t('变化') } };
  var m = map[status] || { cls: '', label: status };
  return '<span class="gw-tag ' + m.cls + '">' + escapeHtml(m.label) + '</span>';
}

function _scaleupDiffVal(v) {
  if (v === null || v === undefined || v === '') return t('空');
  if (typeof v === 'object') { try { return escapeHtml(JSON.stringify(v)); } catch (e) { return escapeHtml(String(v)); } }
  return escapeHtml(String(v));
}

function _scaleupRenderChanges(changes) {
  return (changes || []).map(function(c) {
    return '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6">' +
      '<span class="mono-num">' + escapeHtml(c.field) + '</span>: ' + _scaleupDiffVal(c.from) + ' → ' + _scaleupDiffVal(c.to) + '</div>';
  }).join('');
}

function _scaleupRenderTopo(detail) {
  function levelOpts(sel) {
    return SCALEUP_LEVELS.map(function(lv) {
      return '<option value="' + lv.key + '"' + (sel === lv.key ? ' selected' : '') + '>' + t(lv.label) + '</option>';
    }).join('');
  }
  var result = (_scaleupDiffData && String(_scaleupDiffData.__project) === String(detail.id))
    ? scaleupRenderTopoResult(_scaleupDiffData)
    : '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'git-compare', title: t('暂无拓扑差异'), desc: t('选择两个级别并点击对比') }) + '</div>';
  return '<div style="display:grid;grid-template-columns:320px 1fr;gap:12px">' +
    '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
      '<div style="font-weight:700;margin-bottom:10px">' + t('三级图谱拓扑差异') + '</div>' +
      '<div class="form-group"><label class="form-label">' + t('基准级别') + '</label><select id="suDiffA" class="gw-select" style="width:100%">' + levelOpts(_scaleupDiffA) + '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('对比级别') + '</label><select id="suDiffB" class="gw-select" style="width:100%">' + levelOpts(_scaleupDiffB) + '</select></div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6;margin-bottom:10px">' + t('按位号（node_code）对比节点，按 起点→终点·介质 对比管线；新增绿 / 缺失红 / 变化黄。') + '</div>' +
      '<button class="gw-btn primary" onclick="scaleupRunDiff()">' + icon('git-compare', { size: 14 }) + ' ' + t('对比拓扑') + '</button>' +
    '</div>' +
    '<div id="scaleupTopoBox">' + result + '</div>' +
  '</div>';
}

window.scaleupRenderTopoResult = function(data) {
  var s = data.summary || {};
  var warnings = (data.warnings || []).map(function(w) {
    return '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6">' + escapeHtml(w) + '</div>';
  }).join('');

  var nodeRows = (data.nodes || []).map(function(n) {
    var name = (n.b && n.b.display_name) || (n.a && n.a.display_name) || n.node_code;
    return '<div style="padding:8px 0;border-bottom:1px solid var(--border)">' +
      '<div style="display:flex;align-items:center;gap:8px">' + _scaleupStatusTag(n.status) +
        '<span class="mono-num">' + escapeHtml(n.node_code) + '</span>' +
        '<span style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(name) + '</span></div>' +
      (n.changes && n.changes.length ? '<div style="margin-top:4px">' + _scaleupRenderChanges(n.changes) + '</div>' : '') +
    '</div>';
  }).join('');

  var edgeRows = (data.edges || []).map(function(e) {
    var label = e.from_code + ' → ' + e.to_code + (e.medium ? ' · ' + e.medium : '');
    return '<div style="padding:8px 0;border-bottom:1px solid var(--border)">' +
      '<div style="display:flex;align-items:center;gap:8px">' + _scaleupStatusTag(e.status) +
        '<span class="mono-num">' + escapeHtml(label) + '</span></div>' +
      (e.changes && e.changes.length ? '<div style="margin-top:4px">' + _scaleupRenderChanges(e.changes) + '</div>' : '') +
    '</div>';
  }).join('');

  var noDiff = !(data.nodes && data.nodes.length) && !(data.edges && data.edges.length);

  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
    '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px">' +
      '<div style="font-weight:800">' + escapeHtml(t(_scaleupLevelLabel(data.level_a)) + ' → ' + t(_scaleupLevelLabel(data.level_b))) + '</div>' +
      '<span class="gw-tag">' + t('节点') + ' +' + (s.node_added || 0) + ' / -' + (s.node_removed || 0) + ' / ~' + (s.node_changed || 0) + '</span>' +
      '<span class="gw-tag">' + t('管线') + ' +' + (s.edge_added || 0) + ' / -' + (s.edge_removed || 0) + ' / ~' + (s.edge_changed || 0) + '</span>' +
    '</div>' +
    (warnings ? '<div style="margin-bottom:12px">' + warnings + '</div>' : '') +
    (noDiff ? '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('两级拓扑一致（在位号可对比范围内）') + '</div>' :
      ('<div style="font-weight:700;margin:8px 0">' + t('节点差异') + '</div>' +
        (nodeRows || '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('无节点差异') + '</div>') +
      '<div style="font-weight:700;margin:12px 0 4px">' + t('管线差异') + '</div>' +
        (edgeRows || '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('无管线差异') + '</div>'))) +
  '</div>';
};

function _scaleupLevelLabel(key) {
  var lv = SCALEUP_LEVELS.find(function(x) { return x.key === key; });
  return lv ? lv.label : key;
}

window.scaleupRunDiff = async function() {
  var a = (document.getElementById('suDiffA') || {}).value || 'lab';
  var b = (document.getElementById('suDiffB') || {}).value || 'prod';
  if (a === b) { showToast(t('请选择两个不同级别'), 'error'); return; }
  _scaleupDiffA = a; _scaleupDiffB = b;
  var res = await window.api.scaleup.diffTopology(_scaleupProjectId, a, b);
  var data = _scaleupUnwrap(res);
  if (!data) { showToast(_scaleupErr(res, t('拓扑对比失败')), 'error'); return; }
  data.__project = _scaleupProjectId;
  _scaleupDiffData = data;
  var box = document.getElementById('scaleupTopoBox');
  if (box) box.innerHTML = scaleupRenderTopoResult(data);
};

function _scaleupRenderRisk(detail, canManage) {
  setTimeout(function() { scaleupRenderRiskBox(detail.id, canManage); }, 0);
  return '<div id="scaleupRiskBox">' + t('加载中…') + '</div>';
}

function _scaleupRiskFmtPct(v) {
  var n = parseFloat(String(v));
  if (!isFinite(n)) return '-';
  return (n * 100).toFixed(1) + '%';
}

window.scaleupRenderRiskBox = async function(projectId, canManage) {
  var box = document.getElementById('scaleupRiskBox');
  if (!box) return;
  var runs = [];
  try { runs = _scaleupUnwrap(await window.api.scaleup.listRuns(projectId)) || []; } catch (e) { runs = []; }
  if (!runs.length) {
    box.innerHTML = '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'shield-alert', title: t('暂无可评估推演记录'), desc: t('先在推演记录中完成一次放大推演') }) + '</div>';
    return;
  }
  if (!_scaleupRiskRunId || !runs.some(function(r) { return String(r.id) === String(_scaleupRiskRunId); })) _scaleupRiskRunId = runs[0].id;
  var selectedRun = runs.find(function(r) { return String(r.id) === String(_scaleupRiskRunId); }) || runs[0];
  var risk = null;
  try { risk = selectedRun.risk_json ? JSON.parse(selectedRun.risk_json) : null; } catch (e) { risk = null; }
  var point = {};
  try { point = selectedRun.operating_point_json ? JSON.parse(selectedRun.operating_point_json) : {}; } catch (e) { point = {}; }
  var pointFields = Object.keys(point);

  var runOptions = runs.map(function(r) {
    var text = '#' + r.id + ' · ' + r.from_level + ' → ' + r.to_level + ' · ' + (r.created_at || '');
    return '<option value="' + r.id + '"' + (String(r.id) === String(selectedRun.id) ? ' selected' : '') + '>' + escapeHtml(text) + '</option>';
  }).join('');

  var sensBox = pointFields.length
    ? pointFields.map(function(fc) {
        return '<label style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale))">' +
          '<input type="checkbox" class="su-sens-fc" value="' + escapeHtml(fc) + '"> ' +
          '<span class="mono-num">' + escapeHtml(fc) + '</span></label>';
      }).join('')
    : '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('该推演无工况点字段，无法做敏感度') + '</div>';

  box.innerHTML = '<div style="display:grid;grid-template-columns:380px 1fr;gap:12px">' +
    '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
      '<div style="font-weight:700;margin-bottom:10px">' + t('放大风险量化评估') + '</div>' +
      '<div class="form-group"><label class="form-label">' + t('推演记录') + '</label><select id="suRiskRun" class="gw-select" style="width:100%" onchange="scaleupSelectRiskRun()">' + runOptions + '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('单次放大试验成本（CNY，可空）') + '</label><input id="suTrialCost" class="form-input" type="number" step="0.01" placeholder="50000"></div>' +
      '<div class="form-group"><label class="form-label">' + t('参数敏感度字段（勾选 ≤20，需 ML 在线）') + '</label>' +
        '<div style="max-height:150px;overflow:auto;border:1px solid var(--border);border-radius:6px;padding:8px;display:flex;flex-direction:column;gap:6px">' + sensBox + '</div></div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6;margin-bottom:10px">' + t('失败概率为不确定性合成估计，设备越限为筛查提示，均非确定判定；请结合物理复核。') + '</div>' +
      (canManage ? '<button class="gw-btn primary" onclick="scaleupAssessRisk()">' + icon('shield-alert', { size: 14 }) + ' ' + t('评估风险') + '</button>' : '') +
    '</div>' +
    '<div>' + (risk ? scaleupRenderRiskResult(risk) : '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'activity', title: t('暂无风险评估'), desc: t('选择推演记录并点击评估风险') }) + '</div>') + '</div>' +
  '</div>';
};

window.scaleupRenderRiskResult = function(risk) {
  var fp = parseFloat(String(risk.failure_probability));
  var fpCls = fp >= 0.5 ? 'danger' : (fp >= 0.2 ? 'warning' : 'success');
  var basis = (risk.failure_basis || []).map(function(b) { return escapeHtml(b); }).join(' · ');

  var boundaryRows = (risk.target_boundary_risks || []).map(function(r) {
    var ciBadge = window.renderCIBadge ? window.renderCIBadge(r.mean, r.ci_low, r.ci_high, { decimals: 4 }) :
      ('<span class="mono-num">' + escapeHtml(String(r.mean)) + '</span>');
    var lim = (r.limit_min == null && r.limit_max == null) ? t('未配置极值')
      : ('[' + escapeHtml(String(r.limit_min)) + ', ' + escapeHtml(String(r.limit_max)) + ']');
    return '<tr>' +
      '<td class="mono-num">' + escapeHtml(r.field_code) + '</td>' +
      '<td>' + ciBadge + '</td>' +
      '<td class="mono-num">' + lim + '</td>' +
      '<td class="mono-num"><span class="gw-tag ' + (r.tail_prob >= 0.2 ? 'danger' : '') + '">' + _scaleupRiskFmtPct(r.tail_prob) + '</span>' + (r.exceeded ? ' <span class="gw-tag danger">' + t('已越限') + '</span>' : '') + '</td>' +
    '</tr>';
  }).join('');

  var eqRows = (risk.equipment_risks || []).map(function(f) {
    return '<div style="display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid var(--border)">' +
      '<span class="gw-tag ' + (f.severity === 'critical' ? 'danger' : 'warning') + '">' + escapeHtml(f.severity === 'critical' ? t('越限') : t('临界')) + '</span>' +
      '<span class="mono-num">' + escapeHtml(f.field_code) + '</span>' +
      '<span style="flex:1;font-size:calc(12px * var(--font-scale))">' + escapeHtml(f.note) + '</span>' +
    '</div>';
  }).join('');

  var sensRows = (risk.sensitivity || []).map(function(s) {
    return '<tr><td class="mono-num">#' + s.rank + '</td><td class="mono-num">' + escapeHtml(s.field_code) + '</td>' +
      '<td class="mono-num">' + escapeHtml(String(s.base_value)) + '</td><td class="mono-num">' + _scaleupRiskFmtPct(s.swing) + '</td></tr>';
  }).join('');

  var warnings = (risk.warnings || []).map(function(w) {
    return '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6">' + escapeHtml(w) + '</div>';
  }).join('');

  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
    (window.renderOODBanner ? window.renderOODBanner(risk.ml_ood ? 'out_of_dist' : 'in_dist') : '') +
    '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' +
      '<div style="font-weight:800">' + t('风险评估结果') + '</div>' +
      '<span class="gw-tag ' + fpCls + '">' + t('失败概率') + ' ' + _scaleupRiskFmtPct(risk.failure_probability) + '</span>' +
      '<span style="flex:1"></span>' +
      '<span class="mono-num text-gray-500">#' + escapeHtml(String(risk.run_id || '-')) + '</span>' +
    '</div>' +
    (basis ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:12px">' + t('依据') + '：' + basis + '</div>' : '') +
    '<div class="detail-grid" style="margin-bottom:12px">' +
      '<div class="detail-item"><div class="label">' + t('单次试验成本') + '</div><div class="value mono-num">' + (risk.trial_cost_cny == null ? '-' : _scaleupFmtMoney(risk.trial_cost_cny, 'CNY')) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('预期损失') + '</div><div class="value mono-num">' + (risk.expected_loss_cny == null ? '-' : _scaleupFmtMoney(risk.expected_loss_cny, 'CNY')) + '</div></div>' +
    '</div>' +
    '<div style="font-weight:700;margin:8px 0">' + t('目标越界风险') + '</div>' +
    '<table class="data-table" style="width:100%"><thead><tr><th>' + t('目标字段') + '</th><th>' + t('预测（均值·CI）') + '</th><th>' + t('物理极值') + '</th><th>' + t('越界尾概率') + '</th></tr></thead><tbody>' +
      (boundaryRows || '<tr><td colspan="4" class="text-gray-500">' + t('无目标') + '</td></tr>') + '</tbody></table>' +
    '<div style="font-weight:700;margin:12px 0 4px">' + t('设备越限筛查') + '</div>' +
      (eqRows || '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('未发现设备/管线/物质安全越限') + '</div>') +
    '<div style="font-weight:700;margin:12px 0 4px">' + t('参数敏感度') + (risk.sensitivity_available ? '' : ' <span class="gw-tag">' + t('未运行') + '</span>') + '</div>' +
      (sensRows ? '<table class="data-table" style="width:100%"><thead><tr><th>' + t('排名') + '</th><th>' + t('字段') + '</th><th>' + t('基准值') + '</th><th>' + t('最大摆幅') + '</th></tr></thead><tbody>' + sensRows + '</tbody></table>'
        : '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('未勾选敏感度字段或 ML 离线') + '</div>') +
    (warnings ? '<div style="margin-top:12px">' + warnings + '</div>' : '') +
  '</div>';
};

window.scaleupSelectRiskRun = function() {
  _scaleupRiskRunId = parseInt(String((document.getElementById('suRiskRun') || {}).value || ''), 10);
  var id = _scaleupProjectId;
  if (id) scaleupRenderRiskBox(id, !window.isOperatorRole || !window.isOperatorRole());
};

window.scaleupAssessRisk = async function() {
  var runId = parseInt(String((document.getElementById('suRiskRun') || {}).value || ''), 10);
  if (!isFinite(runId)) { showToast(t('请选择推演记录'), 'error'); return; }
  var payload = { run_id: runId };
  var costRaw = (document.getElementById('suTrialCost') || {}).value || '';
  if (costRaw !== '') {
    var cost = parseFloat(String(costRaw));
    if (!isFinite(cost) || cost < 0) { showToast(t('单次放大试验成本必须是非负数字'), 'error'); return; }
    payload.trial_cost_cny = cost;
  }
  var fields = [];
  var boxes = document.querySelectorAll('.su-sens-fc:checked');
  for (var i = 0; i < boxes.length; i++) fields.push(boxes[i].value);
  if (fields.length > 20) { showToast(t('敏感度字段过多（>20），请勾选 ≤20 个'), 'error'); return; }
  if (fields.length) payload.sensitivity_fields = fields;
  var tok = await ensureScaleupToken();
  if (!tok) return;
  var res = await window.api.scaleup.assessRisk(payload, tok);
  var data = _scaleupUnwrap(res);
  if (!data) { showToast(_scaleupErr(res, t('风险评估失败')), 'error'); return; }
  _scaleupRiskRunId = data.run_id;
  showToast(t('风险评估完成'), 'success');
  scaleupRenderRiskBox(_scaleupProjectId, !window.isOperatorRole || !window.isOperatorRole());
};

function _scaleupRenderEconomy(detail, canManage) {
  setTimeout(function() { scaleupRenderEconomyBox(detail.id, canManage); }, 0);
  return '<div id="scaleupEconomyBox">' + t('加载中…') + '</div>';
}

window.scaleupRenderEconomyBox = async function(projectId, canManage) {
  var box = document.getElementById('scaleupEconomyBox');
  if (!box) return;
  var runs = [];
  var books = [];
  try { runs = _scaleupUnwrap(await window.api.scaleup.listRuns(projectId)) || []; } catch (e) { runs = []; }
  try { books = _scaleupUnwrap(await window.api.econ.listBooks()) || []; } catch (e) { books = []; }
  if (!runs.length) {
    box.innerHTML = '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'calculator', title: t('暂无可评估推演记录'), desc: t('先在推演记录中完成一次放大推演') }) + '</div>';
    return;
  }
  if (!_scaleupEconRunId || !runs.some(function(r) { return String(r.id) === String(_scaleupEconRunId); })) _scaleupEconRunId = runs[0].id;
  var selectedRun = runs.find(function(r) { return String(r.id) === String(_scaleupEconRunId); }) || runs[0];
  var econ = null;
  try { econ = selectedRun.econ_json ? JSON.parse(selectedRun.econ_json) : null; } catch (e) { econ = null; }
  var runOptions = runs.map(function(r) {
    var text = '#' + r.id + ' · ' + r.from_level + ' → ' + r.to_level + ' · ' + (r.created_at || '');
    return '<option value="' + r.id + '"' + (String(r.id) === String(selectedRun.id) ? ' selected' : '') + '>' + escapeHtml(text) + '</option>';
  }).join('');
  var bookOptions = '<option value="">' + t('当前激活账套') + '</option>' + books.map(function(b) {
    return '<option value="' + b.id + '"' + (b.is_active ? ' selected' : '') + '>' + escapeHtml((b.name || ('#' + b.id)) + ' · ' + (b.currency || 'CNY')) + '</option>';
  }).join('');
  box.innerHTML = '<div style="display:grid;grid-template-columns:380px 1fr;gap:12px">' +
    '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
      '<div style="font-weight:700;margin-bottom:10px">' + t('放大经济性评估') + '</div>' +
      '<div class="form-group"><label class="form-label">' + t('推演记录') + '</label><select id="suEconRun" class="gw-select" style="width:100%" onchange="scaleupSelectEconRun()">' + runOptions + '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('价格账套') + '</label><select id="suEconBook" class="gw-select" style="width:100%">' + bookOptions + '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('改造投资（CNY，可空）') + '</label><input id="suInvestment" class="form-input" type="number" step="0.01" placeholder="1000000"></div>' +
      '<div class="form-group"><label class="form-label">' + t('年化系数') + '</label><input id="suAnnualFactor" class="form-input" type="number" step="0.0001" value="1"></div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6;margin-bottom:10px">' + t('边际估算，不替代财务核算；价格、成本和毛利仅本地留存。') + '</div>' +
      (canManage ? '<button class="gw-btn primary" onclick="scaleupAssessEcon()">' + icon('calculator', { size: 14 }) + ' ' + t('评估经济性') + '</button>' : '') +
    '</div>' +
    '<div>' + (econ ? scaleupRenderEconResult(econ) : '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'bar-chart-3', title: t('暂无经济性评估'), desc: t('选择推演记录并点击评估经济性') }) + '</div>') + '</div>' +
  '</div>';
};

window.scaleupRenderEconResult = function(econ) {
  var calc = econ.calc || {};
  var currency = calc.currency || 'CNY';
  var deltaCls = parseFloat(String(econ.vsCurrentMargin)) >= 0 ? 'success' : 'danger';
  var warnings = (econ.warnings || []).map(function(w) {
    return '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6">' + escapeHtml(w) + '</div>';
  }).join('');
  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
    '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' +
      '<div style="font-weight:800">' + t('放大级经济结果') + '</div>' +
      '<span class="gw-tag">' + escapeHtml(currency) + '</span>' +
      '<span style="flex:1"></span>' +
      '<span class="mono-num text-gray-500">#' + escapeHtml(String(econ.run_id || '-')) + '</span>' +
    '</div>' +
    '<div class="detail-grid">' +
      '<div class="detail-item"><div class="label">' + t('放大级毛利') + '</div><div class="value mono-num">' + _scaleupFmtMoney(calc.gross_margin, currency) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('产品收入') + '</div><div class="value mono-num">' + _scaleupFmtMoney(calc.product_revenue, currency) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('原料成本') + '</div><div class="value mono-num">' + _scaleupFmtMoney(calc.raw_cost, currency) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('能耗成本') + '</div><div class="value mono-num">' + _scaleupFmtMoney(calc.energy_cost, currency) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('现产对照毛利') + '</div><div class="value mono-num">' + _scaleupFmtMoney(econ.current_margin, currency) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('对照差额') + '</div><div class="value mono-num"><span class="gw-tag ' + deltaCls + '">' + _scaleupFmtMoney(econ.vsCurrentMargin, currency) + '</span></div></div>' +
      '<div class="detail-item"><div class="label">ROI</div><div class="value mono-num">' + _scaleupFmtRatio(econ.roi) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('回收期提示') + '</div><div class="value">' + escapeHtml(econ.paybackHint || '-') + '</div></div>' +
    '</div>' +
    (warnings ? '<div style="margin-top:12px">' + warnings + '</div>' : '') +
  '</div>';
};

window.scaleupSelectEconRun = function() {
  _scaleupEconRunId = parseInt(String((document.getElementById('suEconRun') || {}).value || ''), 10);
  var id = _scaleupProjectId;
  if (id) scaleupRenderEconomyBox(id, !window.isOperatorRole || !window.isOperatorRole());
};

window.scaleupSelectProject = function(id) {
  _scaleupProjectId = parseInt(String(id), 10);
  renderScaleupCenter();
};

window.scaleupSwitchTab = function(tab) {
  _scaleupTab = tab;
  renderScaleupCenter();
};

window.scaleupShowProjectModal = function() {
  var body = '<div class="form-group"><label class="form-label">' + t('项目名称') + '</label><input id="suName" class="form-input"></div>' +
    '<div class="form-group"><label class="form-label">' + t('描述') + '</label><textarea id="suDesc" class="form-textarea"></textarea></div>';
  var footer = '<button class="btn btn-outline" onclick="closeModal()">' + t('取消') + '</button>' +
    '<button class="btn btn-primary" onclick="scaleupCreateProject()">' + t('创建') + '</button>';
  showModal(t('新建放大项目'), body, footer);
};

window.scaleupCreateProject = async function() {
  var name = (document.getElementById('suName') || {}).value || '';
  if (!name.trim()) { showToast(t('项目名称不能为空'), 'error'); return; }
  var tok = await ensureScaleupToken();
  if (!tok) return;
  var res = await window.api.scaleup.createProject({ name: name.trim(), description: (document.getElementById('suDesc') || {}).value || '' }, tok);
  var data = _scaleupUnwrap(res);
  if (!data) { showToast(_scaleupErr(res, t('创建失败')), 'error'); return; }
  _scaleupProjectId = data.id;
  closeModal();
  showToast(t('创建成功'), 'success');
  renderScaleupCenter();
};

window.scaleupShowLevelModal = async function(level) {
  var processes = [];
  try { processes = _scaleupUnwrap(await window.api.graph.listProcesses()) || []; } catch (e) { processes = []; }
  var opts = '<option value="">' + t('不绑定') + '</option>' + processes.map(function(p) {
    return '<option value="' + escapeHtml(p.process_code) + '">' + escapeHtml((p.process_name || p.process_code) + ' · ' + p.process_code) + '</option>';
  }).join('');
  var label = SCALEUP_LEVELS.find(function(x) { return x.key === level; });
  var body = '<div class="form-group"><label class="form-label">' + t('绑定工艺') + '</label><select id="suProcess" class="gw-select" style="width:100%">' + opts + '</select></div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">' +
      '<div class="form-group"><label class="form-label">' + t('容积') + ' m3</label><input id="suVolume" class="form-input" type="number" step="0.0001"></div>' +
      '<div class="form-group"><label class="form-label">' + t('处理量') + ' t/h</label><input id="suThroughput" class="form-input" type="number" step="0.0001"></div>' +
      '<div class="form-group"><label class="form-label">' + t('几何比') + '</label><input id="suGeom" class="form-input" type="number" step="0.0001"></div>' +
      '<div class="form-group"><label class="form-label">' + t('批量') + ' kg</label><input id="suBatch" class="form-input" type="number" step="0.0001"></div>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('数据状态') + '</label><textarea id="suNote" class="form-textarea" placeholder="' + escapeHtml(t('例如：已导入 2026Q2 稳态样本')) + '"></textarea></div>';
  var footer = '<button class="btn btn-outline" onclick="closeModal()">' + t('取消') + '</button>' +
    '<button class="btn btn-primary" onclick="scaleupSaveLevel(\'' + level + '\')">' + t('保存') + '</button>';
  showModal(t('维护') + ' ' + t(label ? label.label : level) + ' ' + t('档案'), body, footer);
};

window.scaleupSaveLevel = async function(level) {
  var basis = {};
  function put(id, key) {
    var raw = (document.getElementById(id) || {}).value;
    var n = parseFloat(String(raw));
    if (raw !== '' && isFinite(n)) basis[key] = n;
  }
  put('suVolume', 'volume_m3');
  put('suThroughput', 'throughput_tph');
  put('suGeom', 'geom_ratio');
  put('suBatch', 'batch_size_kg');
  var tok = await ensureScaleupToken();
  if (!tok) return;
  var res = await window.api.scaleup.upsertLevel({
    project_id: _scaleupProjectId,
    level: level,
    process_code: (document.getElementById('suProcess') || {}).value || null,
    scale_basis: basis,
    dataset_note: (document.getElementById('suNote') || {}).value || ''
  }, tok);
  if (!_scaleupUnwrap(res)) { showToast(_scaleupErr(res, t('保存失败')), 'error'); return; }
  closeModal();
  showToast(t('保存成功'), 'success');
  renderScaleupCenter();
};

window.scaleupRun = async function() {
  var fromLevel = (document.getElementById('suFrom') || {}).value || '';
  var toLevel = (document.getElementById('suTo') || {}).value || '';
  var point = {};
  try { point = _scaleupParseJsonObject((document.getElementById('suPoint') || {}).value || '{}', t('目标工况')); }
  catch (e) { showToast(e.message, 'error'); return; }
  var tok = await ensureScaleupToken();
  if (!tok) return;
  var res = await window.api.scaleup.run({ project_id: _scaleupProjectId, from_level: fromLevel, to_level: toLevel, operating_point: point }, tok);
  if (!_scaleupUnwrap(res)) { showToast(_scaleupErr(res, t('推演失败')), 'error'); return; }
  showToast(t('推演完成'), 'success');
  renderScaleupCenter();
};

window.scaleupAssessEcon = async function() {
  var runId = parseInt(String((document.getElementById('suEconRun') || {}).value || ''), 10);
  if (!isFinite(runId)) { showToast(t('请选择推演记录'), 'error'); return; }
  var bookRaw = (document.getElementById('suEconBook') || {}).value || '';
  var investRaw = (document.getElementById('suInvestment') || {}).value || '';
  var annualRaw = (document.getElementById('suAnnualFactor') || {}).value || '1';
  var payload = { run_id: runId };
  if (bookRaw !== '') {
    var bookId = parseInt(String(bookRaw), 10);
    if (!isFinite(bookId)) { showToast(t('价格账套不合法'), 'error'); return; }
    payload.book_id = bookId;
  }
  if (investRaw !== '') {
    var investment = parseFloat(String(investRaw));
    if (!isFinite(investment) || investment < 0) { showToast(t('改造投资必须是非负数字'), 'error'); return; }
    payload.investment_cny = investment;
  }
  var annualFactor = parseFloat(String(annualRaw));
  if (!isFinite(annualFactor) || annualFactor <= 0) { showToast(t('年化系数必须是正数'), 'error'); return; }
  payload.annual_factor = annualFactor;
  var tok = await ensureScaleupToken();
  if (!tok) return;
  var res = await window.api.scaleup.assessEcon(payload, tok);
  var data = _scaleupUnwrap(res);
  if (!data) { showToast(_scaleupErr(res, t('经济性评估失败')), 'error'); return; }
  _scaleupEconRunId = data.run_id;
  showToast(t('经济性评估完成'), 'success');
  scaleupRenderEconomyBox(_scaleupProjectId, !window.isOperatorRole || !window.isOperatorRole());
};

window.scaleupDeleteProject = function(id) {
  showConfirmModal(t('确定删除该放大项目吗？其三级档案和推演记录会一并删除。'), async function() {
    var tok = await ensureScaleupToken();
    if (!tok) return;
    var res = await window.api.scaleup.deleteProject(id, tok);
    if (!_scaleupUnwrap(res)) { showToast(_scaleupErr(res, t('删除失败')), 'error'); return; }
    _scaleupProjectId = null;
    closeModal();
    showToast(t('删除成功'), 'success');
    renderScaleupCenter();
  });
};
