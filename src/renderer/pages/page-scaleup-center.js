// ============================================================
// 研发放大推演中心 — V4.0 B1/B2 外壳
// 依赖: app.js 核心工具（t / escapeHtml / icon / showToast / showModal / closeModal）
// ============================================================

var _scaleupProjectId = null;
var _scaleupTab = 'levels';
var _scaleupToken = null;
var _scaleupTokenAt = 0;
var _SCALEUP_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;

var SCALEUP_LEVELS = [
  { key: 'lab', label: '小试' },
  { key: 'pilot', label: '中试' },
  { key: 'prod', label: '生产' }
];

function _scaleupUnwrap(res) {
  if (res && typeof res === 'object' && 'ok' in res) return res.ok ? (res.data != null ? res.data : true) : null;
  return res;
}

function _scaleupErr(res, fallback) {
  if (res && typeof res === 'object' && res.ok === false) return res.errorMsg || res.error || fallback;
  return fallback;
}

async function ensureScaleupToken() {
  var now = Date.now();
  if (_scaleupToken && (now - _scaleupTokenAt) < _SCALEUP_TOKEN_TTL_MS) return _scaleupToken;
  try {
    var tok = await requestCapabilityToken('scaleup.edit', t('编辑放大项目为高危操作，请再次输入密码（本次会话内仅需验证一次）'));
    if (tok) { _scaleupToken = tok; _scaleupTokenAt = Date.now(); }
    return tok;
  } catch (e) {
    _scaleupToken = null;
    return null;
  }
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
      (detail ? _scaleupRenderDetail(detail, canManage) : '<div class="p-4">' + gwEmpty({ icon: 'layers', title: t('暂无放大项目'), desc: t('先创建一个放大项目，再维护小试/中试/生产三级档案') }) + '</div>') +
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
    { id: 'runs', label: t('推演记录') }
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
      (_scaleupTab === 'runs' ? _scaleupRenderRuns(detail, canManage) : _scaleupRenderLevels(detail, canManage)) +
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
