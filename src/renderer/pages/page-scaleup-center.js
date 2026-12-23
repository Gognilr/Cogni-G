// ============================================================
// 研发放大推演中心 — V4.0 B1/B2 外壳
// 依赖: app.js 核心工具（t / escapeHtml / icon / showToast / showModal / closeModal）
// ============================================================

var _scaleupProjectId = window.GwFeatureModules.scaleupState.get('projectId');
var _scaleupTab = window.GwFeatureModules.scaleupState.get('tab');
var _scaleupEconRunId = null;
var _scaleupRiskRunId = null;
var _scaleupDiffA = 'lab';
var _scaleupDiffB = 'prod';
var _scaleupDiffData = null;
var _scaleupBasisTasksMap = {}; // taskId -> {task_name, created_at}（T1 UI：run 卡溯源兜底展示，不逐 run 发请求）
var _scaleupRunsCache = {}; // run_id -> run row（T2 UI：回录实测弹窗直接用缓存，不重复拉取）
var _scaleupDetailCache = null; // 最近一次 getProject 详情（按 level 取绑定工艺，不重复发请求）
var _scaleupSobolResult = {}; // run_id -> GlobalSensitivityReport（W2：Sobol 一阶指数结果，随风险结果面板渲染）
var _scaleupFamilyPage = 1;
var _scaleupFamilyPageSize = 5;
// U7：推演族速览筛选（级别对 + 族标签）与族下钻——点某族行后下方推演记录列表按该族过滤。
var _scaleupFamilyFilterLevel = '';   // "from|to" 组合，'' = 不筛选
var _scaleupFamilyFilterTag = '';     // family_tag，'' = 不筛选
var _scaleupFamilyRunFilter = null;   // 族下钻后对推演记录列表生效：{from_level, to_level, family_tag}
// O4：scaleup.edit token 走 app.js 共享会话缓存；前端不再自算 TTL。
var SCALEUP_LEVELS = [
  { key: 'lab', label: '小试' },
  { key: 'pilot', label: '中试' },
  { key: 'prod', label: '生产' }
];

var _scaleupUnwrap = window.GwFeatureModules.scaleupApi.unwrap;

// _scaleupErr → 已下沉为 gwApiErr（ui-components.js R2）
var _scaleupErr = gwApiErr;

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

function _scaleupNormalizeBasisForDisplay(raw) {
  var src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  var out = {};
  ['volume_m3', 'throughput_tph', 'geom_ratio', 'batch_size_kg'].forEach(function(key) {
    if (src[key] != null && String(src[key]).trim() !== '') out[key] = src[key];
  });
  // 演示档案历史键：只在显示与编辑预填时兼容，保存后由服务层落为现行契约。
  if (out.volume_m3 == null && src.reactor_volume_l != null) {
    var liters = parseFloat(String(src.reactor_volume_l));
    if (isFinite(liters)) out.volume_m3 = liters / 1000;
  }
  if (out.batch_size_kg == null && src.batch_kg != null) {
    var batchKg = parseFloat(String(src.batch_kg));
    if (isFinite(batchKg)) out.batch_size_kg = batchKg;
  }
  return out;
}

function _scaleupBasisText(json) {
  if (!json) return '-';
  try {
    var o = _scaleupNormalizeBasisForDisplay(JSON.parse(json));
    var parts = [];
    if (o.volume_m3 != null) parts.push(t('容积') + '=' + escapeHtml(String(o.volume_m3)) + ' m3');
    if (o.throughput_tph != null) parts.push(t('处理量') + '=' + escapeHtml(String(o.throughput_tph)) + ' t/h');
    if (o.geom_ratio != null) parts.push(t('几何比') + '=' + escapeHtml(String(o.geom_ratio)));
    if (o.batch_size_kg != null) parts.push(t('批量') + '=' + escapeHtml(String(o.batch_size_kg)) + ' kg');
    return parts.length ? parts.join('<br>') : '-';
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

// ── Q1：跨装置口径披露 + 两级字段口径 + to 级可实现性判定 ─────────────────────
// 这一段是"结果看着正常但 to 级压根没参与计算"这个静默陷阱的唯一出口，因此：
//   · 披露句原样展示，不做摘要、不折叠隐藏；
//   · 未建映射的字段照样列出来并标「无映射」——省略会让人以为每个字段都有 to 级口径；
//   · 可实现性否定判定用 danger 标签，不用中性色。
function _scaleupCrossScopeHtml(run) {
  var scope = null;
  try { scope = run && run.cross_scope_json ? JSON.parse(run.cross_scope_json) : null; } catch (e) { scope = null; }
  if (!scope) return '';
  var f = scope.feasibility || {};
  var verdictTag = f.verdict === 'INFEASIBLE'
    ? '<span class="gw-tag tag-danger">' + t('可实现性：在目标装置上不可实现') + '</span>'
    : f.verdict === 'FEASIBLE'
      ? '<span class="gw-tag tag-success">' + t('可实现性：在已判定范围内可实现') + '</span>'
      : '<span class="gw-tag tag-draft">' + t('可实现性：未判定') + '</span>';
  var scopeTag = scope.cross_process
    ? '<span class="gw-tag tag-warning">' + t('跨装置推演') + '</span>'
    : '<span class="gw-tag">' + t('同工艺推演') + '</span>';
  var disclosureHtml = (scope.disclosure || []).map(function(line) {
    return '<li>' + escapeHtml(String(line)) + '</li>';
  }).join('');
  var statusLabel = function(status) {
    if (status === 'CONFIRMED') return t('已确认映射');
    if (status === 'IDENTITY') return t('同工艺，天然对齐');
    return t('无映射');
  };
  var mapRows = ((scope.field_mapping || {}).entries || []).map(function(entry) {
    var cls = entry.mapping_status === 'UNMAPPED' ? 'tag-warning' : (entry.mapping_status === 'CONFIRMED' ? 'tag-success' : '');
    return '<tr style="border-top:1px solid var(--border)">' +
      '<td style="padding:4px 8px">' + escapeHtml(window.gwFieldLabel(entry.from_field_code)) + '</td>' +
      '<td style="padding:4px 8px;text-align:right" class="mono-num">' + escapeHtml(entry.from_value == null ? '-' : String(entry.from_value)) + '</td>' +
      '<td style="padding:4px 8px">' + escapeHtml(entry.to_field_name || entry.to_field_code || t('无映射')) + '</td>' +
      '<td style="padding:4px 8px"><span class="gw-tag ' + cls + '">' + escapeHtml(statusLabel(entry.mapping_status)) + '</span></td>' +
      '<td style="padding:4px 8px;color:var(--text-muted)">' + escapeHtml(entry.note || '') + '</td>' +
    '</tr>';
  }).join('');
  var violationHtml = (f.violations || []).length
    ? '<ul style="margin:6px 0 0 18px;color:var(--danger)">' + (f.violations || []).map(function(v) {
      return '<li>' + escapeHtml(String(v.note || '')) + '</li>';
    }).join('') + '</ul>'
    : '';
  return '<div class="data-panel" style="margin-top:10px;padding:10px;border:1px solid var(--border);border-radius:6px">' +
    '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">' +
      '<b style="font-size:calc(12px * var(--font-scale))">' + t('跨装置口径与可实现性') + '</b>' + scopeTag + verdictTag +
      // 披露被改动过在界面上也必须看得见，不能只有导出报告才说——用户是在这里读结论的。
      '<span id="suScopeHash' + escapeHtml(String(run.id)) + '"></span>' +
    '</div>' +
    (disclosureHtml ? '<ul style="margin:0 0 8px 18px;font-size:calc(11px * var(--font-scale));line-height:1.7;color:var(--text-muted)">' + disclosureHtml + '</ul>' : '') +
    (mapRows
      ? '<table style="width:100%;border-collapse:collapse;font-size:calc(11px * var(--font-scale))">' +
        '<thead><tr style="background:var(--surface-hover)">' +
          '<th style="padding:4px 8px;text-align:left;font-weight:600">' + t('from 级字段') + '</th>' +
          '<th style="padding:4px 8px;text-align:right;font-weight:600">' + t('取值') + '</th>' +
          '<th style="padding:4px 8px;text-align:left;font-weight:600">' + t('to 级字段') + '</th>' +
          '<th style="padding:4px 8px;text-align:left;font-weight:600">' + t('映射状态') + '</th>' +
          '<th style="padding:4px 8px;text-align:left;font-weight:600">' + t('说明') + '</th>' +
        '</tr></thead><tbody>' + mapRows + '</tbody></table>'
      : '') +
    violationHtml +
  '</div>';
}

// M4：放大推演 What-if 结果中的机理校核，仅标色提示，不影响推演状态。
function _scaleupWhatIfMechanismCheckHtml(items) {
  if (!Array.isArray(items) || !items.length) return '';
  var format = function(value) {
    var num = parseFloat(String(value));
    return isFinite(num) ? String(Math.round(num * 10000) / 10000) : t('未提供');
  };
  var rows = items.map(function(item) {
    item = item || {};
    var skipped = item.passed === null || item.skipped === true;
    var passed = item.passed === true;
    var hard = item.severity === 'hard';
    var tagCls = skipped ? 'tag-draft' : (passed ? 'tag-success' : (hard ? 'tag-danger' : 'tag-warning'));
    var conclusion = skipped
      ? t('跳过') + '：' + String(item.warning || t('缺少可用值'))
      : (passed ? t('通过') : (t('超限') + ' · ' + (hard ? t('硬约束') : t('软约束警告'))));
    var deviation = item.deviation_pct === undefined || item.deviation_pct === null ? t('不适用') : format(item.deviation_pct) + '%';
    return '<div style="display:grid;grid-template-columns:minmax(120px,1.4fr) repeat(3,minmax(72px,0.6fr)) minmax(110px,1fr);gap:8px;align-items:center;padding:7px 0;border-top:1px solid var(--border);font-size:calc(12px * var(--font-scale))">' +
      '<span style="font-weight:600">' + escapeHtml(String(item.name || t('未命名关联式'))) + '</span>' +
      '<span class="mono-num">' + escapeHtml(format(item.basis_value)) + '</span>' +
      '<span class="mono-num">' + escapeHtml(format(item.target_value)) + '</span>' +
      '<span class="mono-num">' + escapeHtml(deviation) + '</span>' +
      '<span><span class="gw-tag ' + tagCls + '">' + escapeHtml(conclusion) + '</span></span>' +
    '</div>';
  }).join('');
  return '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary);margin-top:12px">' +
    '<div style="font-weight:600;margin-bottom:6px">' + escapeHtml(t('机理校核')) + '</div>' +
    '<div style="display:grid;grid-template-columns:minmax(120px,1.4fr) repeat(3,minmax(72px,0.6fr)) minmax(110px,1fr);gap:8px;color:var(--text-muted);font-size:calc(11px * var(--font-scale));padding-bottom:5px">' +
      '<span>' + escapeHtml(t('关联式')) + '</span><span>' + escapeHtml(t('基准值')) + '</span><span>' + escapeHtml(t('目标值')) + '</span><span>' + escapeHtml(t('偏差%')) + '</span><span>' + escapeHtml(t('结论')) + '</span>' +
    '</div>' + rows +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:8px">' + escapeHtml(t('证据等级：启发式；仅适用于已绑定关联式及当前字段映射。结果为一致性提示，不可替代设计校核或人工结论。')) + '</div>' +
  '</div>';
}

var _scaleupProjectListRead = 0;
async function renderScaleupCenter() {
  var el = getPageContentEl();
  var actor = currentUserInfo;
  if (!el || !actor) return;
  var readId = ++_scaleupProjectListRead;
  function current() {
    return readId === _scaleupProjectListRead && actor === currentUserInfo && currentPage === 'page-scaleup-center' && getPageContentEl() === el;
  }
  var canManage = !window.isOperatorRole || !window.isOperatorRole();
  var projects = null;
  var detail = null;
  try {
    var result = await window.api.scaleup.listProjects();
    if (!current()) return;
    var rows = _scaleupUnwrap(result);
    if (result && result.ok === true && !result.errorCode && Array.isArray(rows) &&
        rows.every(function (p) { return p && Number.isSafeInteger(p.id) && p.id > 0 && typeof p.name === 'string'; })) {
      projects = rows;
    }
  } catch (_error) { /* 读取失败不展示内部异常，也不当作首次建项。 */ }
  if (!current()) return;
  if (!projects) {
    _scaleupDetailCache = null;
    el.innerHTML = gwEmpty({
      icon: 'info', title: t('放大项目列表读取失败'),
      action: '<button type="button" class="gw-btn-outline" ' + gwAction('scaleup.retryProjectList') + '>' + t('重试') + '</button>'
    });
    return;
  }
  if (!projects.some(function(p) { return p.id === _scaleupProjectId; })) {
    _scaleupProjectId = projects.length ? projects[0].id : null;
  }
  if (projects.length && _scaleupProjectId) {
    try {
      var response = await window.api.scaleup.getProject(_scaleupProjectId);
      detail = _scaleupReadData(response);
      if (!detail || detail.id !== _scaleupProjectId || typeof detail.name !== 'string') detail = null;
    } catch (e) { detail = null; }
    if (!current()) return;
  }
  _scaleupDetailCache = detail;

  var html = '<div class="page-container h-full" style="display:grid;grid-template-columns:300px 1fr;gap:12px">' +
    '<div class="gw-card flex-col overflow-hidden" style="display:flex;flex-direction:column;min-height:0">' +
      '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px">' +
        '<div style="font-weight:700">' + escapeHtml(t('放大项目')) + '</div>' +
        '<span style="flex:1"></span>' +
        (canManage ? '<button class="gw-btn primary" ' + gwAction('scaleup.showProjectModal') + '>' + icon('plus', { size: 14 }) + ' ' + t('新建') + '</button>' : '') +
      '</div>' +
      '<div class="flex-1 overflow-auto">' + _scaleupRenderProjectList(projects) + '</div>' +
    '</div>' +
    '<div class="gw-card flex-col overflow-hidden" style="display:flex;flex-direction:column;min-height:0">' +
      (detail ? _scaleupRenderDetail(detail, canManage)
        : projects.length ? _scaleupReadError(t('读取失败'), 'scaleup.retryProjectList', _scaleupProjectId) : '<div class="p-4">' + gwEmptyState({
        icon: 'layers',
        title: '暂无放大项目',
        reason: '先创建一个放大项目，再维护小试/中试/生产三级档案',
        actions: (window._runtimeMode === 'PRODUCTION' ? [] : [
          { label: t('打开演示数据向导'), onclick: "onboardingOpenFromEmpty('page-scaleup-center','scaleup')", variant: 'primary', icon: 'zap' },
        ]).concat(canManage ? [{ label: t('去新建项目'), onclick: 'scaleupShowProjectModal()', variant: 'outline' }] : []),
      }) + '</div>') +
    '</div>' +
  '</div>';
  el.innerHTML = html;
}

function _scaleupRenderProjectList(projects) {
  if (!projects.length) return '<div class="p-4">' + gwEmpty({ icon: 'folder', title: t('暂无放大项目') }) + '</div>';
  return projects.map(function(p) {
    var active = String(p.id) === String(_scaleupProjectId);
    return '<div ' + gwAction('scaleup.selectProject', p.id) + ' style="padding:12px 14px;border-bottom:1px solid var(--border);cursor:pointer;' + (active ? 'background:var(--surface-hover)' : '') + '">' +
      '<div style="display:flex;align-items:center;gap:8px">' +
        '<span style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(p.name) + '</span>' +
        _scaleupArchivedTag(p) +
        '<span class="gw-tag">' + escapeHtml(String(p.level_count || 0)) + '/3</span>' +
      '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:6px">' +
        escapeHtml(p.description || t('无描述')) +
      '</div>' +
    '</div>';
  }).join('');
}

// ── S1 驾驶舱 Tab（V5.1）────────────────────────────────────────────────────
function _scaleupRenderDashboard(detail) {
  setTimeout(function() { window.scaleupRenderDashboardBox(detail.id); }, 0);
  return '<div id="scaleupDashBox" style="padding:8px"><div class="text-gray-500">' + t('加载中…') + '</div></div>';
}

function _scaleupReadData(response) {
  return response && response.ok === true && !response.errorCode ? _scaleupUnwrap(response) : null;
}

function _scaleupReadError(title, action, id) {
  return gwEmpty({ icon: 'info', title: title, action: '<button type="button" class="gw-btn-outline" ' +
    gwAction(action, id) + '>' + escapeHtml(t('重试')) + '</button>' });
}

function _scaleupArchivedTag(project) {
  return project.status === 'archived' ? '<span class="gw-tag">' + escapeHtml(t('已归档')) + '</span>' : '';
}

function _scaleupArchived() {
  return !!_scaleupDetailCache && _scaleupDetailCache.status === 'archived';
}

// 请求归属跟随实际容器；切项目、重登、切页或同容器重试后旧响应均作废。
function _scaleupViewRead(box, projectId) {
  var actor = currentUserInfo, selected = _scaleupProjectId, revision = _scaleupProjectListRead, seq = ++_scaleupViewSerial;
  box._scaleupRead = seq;
  return function() {
    return actor && actor === currentUserInfo && currentPage === 'page-scaleup-center' &&
      revision === _scaleupProjectListRead && selected === _scaleupProjectId && (selected == null || selected === projectId) &&
      document.getElementById(box.id) === box && box._scaleupRead === seq;
  };
}
var _scaleupViewSerial = 0;

function _scaleupValidReport(rep, projectId) {
  if (!rep || !Number.isSafeInteger(rep.task_id) || rep.task_id < 1 ||
      (rep.project_id != null && rep.project_id !== projectId) ||
      typeof rep.task_name !== 'string' || typeof rep.task_status !== 'string' ||
      !Array.isArray(rep.rows) || !rep.counts || !rep.prior || !Array.isArray(rep.prior.entries)) return false;
  var c = rep.counts;
  var values = [c.hit, c.miss, c.pending, c.no_range == null ? 0 : c.no_range];
  return values.every(function(n) { return Number.isSafeInteger(n) && n >= 0; }) &&
    c.total === rep.rows.length && values.reduce(function(a,b) { return a+b; }, 0) === c.total;
}

function _scaleupCountText(c) {
  var measured = c.hit + c.miss;
  return escapeHtml(t('命中 {h} 项 · 偏离 {m} 项 · 待实测 {p} 项', {
    h: String(c.hit), m: String(c.miss), p: String(c.pending)
  })) + (c.no_range ? ' · ' + escapeHtml(t('无区间')) + ' ' + escapeHtml(String(c.no_range)) : '') +
    (measured ? ' · ' + escapeHtml(t('预测命中率')) + ' ' +
      escapeHtml((c.hit / measured).toLocaleString(undefined, {style:'percent',maximumFractionDigits:1})) : '');
}

window.scaleupRenderDashboardBox = async function(projectId) {
  var box = document.getElementById('scaleupDashBox');
  if (!box || _scaleupProjectId !== projectId) return;
  var current = _scaleupViewRead(box, projectId);
  box.innerHTML = escapeHtml(t('加载中…'));
  try {
    var reads = await Promise.all([window.api.scaleup.projectSummary(projectId),
      window.GwFeatureModules.scaleupApi.deductionList({project_id: projectId})]);
    if (!current()) return;
    var data = _scaleupReadData(reads[0]);
    var tasks = _scaleupProjectTasks(reads[1], projectId);
    if (data && data.project && data.project.id === projectId && data.level_completion && tasks) {
      // listByProject 与 listDeductionReports 共用 created_at DESC, task_id DESC；
      // 只取第一条的任务授权报告，拒绝不得回退到其他任务或旧 run。
      var latest = null;
      if (tasks.length) {
        latest = _scaleupReadData(await window.GwFeatureModules.scaleupApi.deductionReport({task_id: tasks[0].task_id}));
        if (!current()) return;
        if (!_scaleupValidReport(latest, projectId) || latest.task_id !== tasks[0].task_id) {
          box.innerHTML = _scaleupReadError(t('报告加载失败'), 'scaleup.retrySummary', projectId);
          return;
        }
      }
      box.innerHTML = _scaleupRenderDashboardContent(data, latest);
      return;
    }
  } catch (_) { /* 不暴露内部错误，也不把权限/读取失败当作没有新任务。 */ }
  if (current()) box.innerHTML = _scaleupReadError(t('项目摘要加载失败'), 'scaleup.retrySummary', projectId);
};

function _scaleupRenderDashboardContent(data, latest) {
  data = window.ScaleupDashboardContract.normalizeSummary(data);
  var lc = data.level_completion || {};
  var run = data.latest_run || null;
  var pi = data.pi_similarity || null;
  var riskMatches = run && run.risk && run.risk.run_id === run.id && data.project && run.risk.project_id === data.project.id;
  if (run && !riskMatches) run = Object.assign({}, run, {risk:null});
  var top3 = riskMatches && Array.isArray(run.risk.sensitivity) ? run.risk.sensitivity.filter(function(r) {
    return r && (r.run_id == null || r.run_id === run.id);
  }) : [];
  var available = data.available !== false;
  var th = _scaleupRiskThresholds(data);
  var verdict = _scaleupCalcVerdict(available, run, pi, th);
  var currentTask = latest ? '<div class="gw-card p-4"><strong>' + escapeHtml(t('放大推演任务')) +
    ' · ' + escapeHtml(latest.task_name) + ' #' + escapeHtml(String(latest.task_id)) + '</strong> <span class="gw-tag">' +
    escapeHtml(t(taskStatusLabels[latest.task_status] || latest.task_status)) + '</span>' +
    '<div class="mt-2">' + _scaleupCountText(latest.counts) + '</div>' +
    _scaleupMorrisEvidence(latest) +
    '<button type="button" class="gw-btn-outline mt-2" ' + gwAction('scaleup.dedOpen', latest.task_id) + '>' +
      escapeHtml(t('打开任务')) + '</button></div>' :
    gwEmpty({icon:'file', title:t('还没有放大推演任务')});
  return currentTask + _scaleupRenderLevelStrip(lc) +
    (run ? '<details><summary>' + escapeHtml(t('历史推演（旧）')) + ' #' + escapeHtml(String(run.id)) + '</summary>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px">' +
      _scaleupRenderVerdictCard(verdict, run, th) +
      _scaleupRenderSensTop3(top3) +
    '</div>' +
    '<div style="margin-top:12px">' + _scaleupRenderHitRateCard(data.hit_rate) + '</div></details>' : '') +
    '<div style="margin-top:12px">' + window.renderPiSimilarityCard(pi) + '</div>';
}

// ── T2：预测命中率卡（消费 projectSummary.hit_rate，samples<3 → 数据不足；仅提示，不自动改设置）──
function _scaleupRenderHitRateCard(hr) {
  hr = hr || {};
  var samples = gwParseNum(hr.samples) || 0;
  var rate = gwParseNum(hr.rate);
  var insufficient = samples < 3 || rate === null;
  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
    '<div style="font-weight:700;margin-bottom:12px">' + t('预测命中率') + '</div>' +
    (insufficient
      ? '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('数据不足（需至少 3 个回录样本）') + '</div>'
      : ('<div style="display:flex;align-items:baseline;gap:10px;margin-bottom:8px">' +
          '<span class="mono-num" style="font-size:1.8em;font-weight:800;color:' + (rate >= 0.8 ? 'var(--success)' : 'var(--warning)') + '">' + escapeHtml((rate * 100).toFixed(1)) + '%</span>' +
          '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(String(hr.hits || 0)) + ' / ' + escapeHtml(String(samples)) + '</span>' +
        '</div>' +
        (hr.ci_k_hint ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(window.gwSvcMsg(hr.ci_k_hint_item, String(hr.ci_k_hint))) + '</div>' : ''))) +
  '</div>';
}

// ── 风险筛查阈值（settings 可调；历史设置键保持兼容）─────────────────────────
function _scaleupRiskThresholds(summaryData) {
  var th = summaryData && summaryData.verdict_thresholds;
  var caution = gwParseNum(th && th.caution);
  var hold = gwParseNum(th && th.hold);
  if (caution === null || hold === null || !(caution < hold)) { caution = 0.1; hold = 0.3; }
  return { caution: caution, hold: hold };
}

function _scaleupFpLevel(fp, th) {
  if (fp === null || fp === undefined || !isFinite(fp)) return null;
  th = th || { caution: 0.1, hold: 0.3 };
  if (fp > th.hold) return 'hold';
  if (fp > th.caution) return 'caution';
  return 'ok';
}

function _scaleupCalcVerdict(available, run, pi, th) {
  if (!available || !run) return { key: 'insufficient', label: t('数据不足'), cls: '', desc: t('需要至少一次推演记录才能生成综合判定') };
  var fp = window.ScaleupDashboardContract.latestMetrics(run).risk_screening_index;
  if (fp === null) return { key: 'insufficient', label: t('数据不足'), cls: '', desc: t('风险筛查指数未计算，补充推演数据后重试') };
  var piWarn = pi && pi.conclusion === 'warn';
  var level = _scaleupFpLevel(fp, th);
  if (level === 'hold') {
    return { key: 'hold', label: t('建议暂缓'), cls: 'danger', desc: t('风险筛查指数较高（{score}/1.00），建议补充实验数据后再评估', { score: escapeHtml(fp.toFixed(2)) }) };
  }
  if (level === 'caution' || piWarn) {
    return { key: 'caution', label: t('谨慎中试'), cls: 'warning', desc: t('风险筛查指数中等（{score}/1.00），建议控制实验规模并加强过程监控', { score: escapeHtml(fp.toFixed(2)) }) };
  }
  return { key: 'proceed', label: t('建议推进'), cls: 'success', desc: t('风险筛查指数较低（{score}/1.00），π 相似性良好；仍需专家复核后决定推进', { score: escapeHtml(fp.toFixed(2)) }) };
}

function _scaleupRenderLevelStrip(lc) {
  var cells = SCALEUP_LEVELS.map(function(lv) {
    var lvData = lc[lv.key] || {};
    var pct = gwParseNum(lvData.completion_pct);
    var bound = lvData.process_code;
    var barColor = pct !== null ? (pct >= 80 ? 'var(--success)' : pct >= 40 ? 'var(--warning)' : 'var(--danger)') : 'var(--text-muted)';
    return '<div class="gw-card" style="padding:14px;border:1px solid var(--border);flex:1;min-width:0">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">' +
        '<b>' + escapeHtml(t(lv.label)) + '</b>' +
        '<span class="gw-tag ' + (bound ? 'tag-success' : '') + '">' + (bound ? t('已绑定') : t('未绑定')) + '</span>' +
      '</div>' +
      (pct !== null
        ? '<div>' +
            '<div style="display:flex;justify-content:space-between;font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:4px">' +
              '<span>' + t('完整度') + '</span><span class="mono-num">' + escapeHtml(pct.toFixed(0)) + '%</span>' +
            '</div>' +
            '<div style="height:6px;border-radius:3px;background:var(--surface-hover);overflow:hidden">' +
              '<div style="height:100%;width:' + Math.min(100, pct).toFixed(0) + '%;border-radius:3px;background:' + barColor + '"></div>' +
            '</div>' +
          '</div>'
        : '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('未绑定工艺图谱') + '</div>') +
      (bound ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(bound) + '</div>' : '') +
    '</div>';
  });
  return '<div style="display:flex;align-items:stretch;gap:0">' +
    cells[0] +
    '<div style="display:flex;align-items:center;padding:0 6px;color:var(--text-muted)">' + icon('arrow-right', { size: 16 }) + '</div>' +
    cells[1] +
    '<div style="display:flex;align-items:center;padding:0 6px;color:var(--text-muted)">' + icon('arrow-right', { size: 16 }) + '</div>' +
    cells[2] +
  '</div>';
}

function _scaleupRenderVerdictCard(verdict, run, th) {
  var metrics = window.ScaleupDashboardContract.latestMetrics(run);
  var fp = metrics.risk_screening_index;
  var roi = metrics.roi;
  var fpLevel = _scaleupFpLevel(fp, th);
  var fpCls = fpLevel === 'hold' ? 'var(--danger)' : fpLevel === 'caution' ? 'var(--warning)' : (fpLevel === 'ok' ? 'var(--success)' : '');
  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
    '<div style="font-weight:700;margin-bottom:12px">' + t('综合判定') + '</div>' +
    '<div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">' +
      '<span class="gw-tag ' + escapeHtml(verdict.cls) + '" style="font-size:1.05em;padding:4px 10px">' + escapeHtml(verdict.label) + '</span>' +
    '</div>' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);line-height:1.6;margin-bottom:12px">' + escapeHtml(verdict.desc) + '</div>' +
    '<div class="detail-grid" style="grid-template-columns:1fr 1fr">' +
      (fp !== null ? '<div class="detail-item"><div class="label">' + t('风险筛查指数') + '</div><div class="value mono-num" style="color:' + fpCls + '">' + escapeHtml(fp.toFixed(2)) + ' / 1.00</div></div>' : '') +
      (roi !== null ? '<div class="detail-item"><div class="label">ROI</div><div class="value mono-num">' + escapeHtml((roi * 100).toFixed(1)) + '%</div></div>' : '') +
    '</div>' +
    '<div style="margin-top:10px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('不替代正式财务核算与工程评估') + '</div>' +
  '</div>';
}

function _scaleupRenderSensTop3(top3) {
  // projectSummary 的 sensitivity_top3 是一维摆幅，不是 Morris 的 μ*。
  top3 = (top3 || []).filter(function(row) { return row && Number.isFinite(row.swing); });
  if (!top3.length) {
    return '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
      gwEmpty({ icon: 'bar-chart-2', title: t('暂无敏感度数据'), desc: t('未勾选敏感度字段或 ML 离线') }) +
    '</div>';
  }
  var maxVal = 0;
  top3.forEach(function(s) { var v = s.swing; if (v > maxVal) maxVal = v; });
  if (!maxVal) maxVal = 1;
  var barColors = ['var(--danger)', 'var(--warning)', 'var(--text-muted)'];
  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
    '<div style="font-weight:700;margin-bottom:12px">' + t('敏感度 Top3') + ' · ' + t('最大摆幅') + '</div>' +
    top3.slice(0, 3).map(function(s, i) {
      var mu = s.swing;
      var pct = Math.min(100, (mu / maxVal) * 100);
      return '<div style="margin-bottom:10px">' +
        '<div style="display:flex;justify-content:space-between;font-size:calc(12px * var(--font-scale));margin-bottom:3px">' +
          '<span>' + escapeHtml(s.field_name || window.gwFieldLabel(s.field_code || '')) + '</span>' +
          '<span class="mono-num">' + _scaleupRiskFmtPct(mu) + '</span>' +
        '</div>' +
        '<div style="height:8px;border-radius:4px;background:var(--surface-hover);overflow:hidden">' +
          '<div style="height:100%;width:' + pct.toFixed(1) + '%;border-radius:4px;background:' + barColors[i] + '"></div>' +
        '</div>' +
      '</div>';
    }).join('') +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:4px">' + t('参数敏感度') + ' (±5%)' + '</div>' +
  '</div>';
}

// ── R1-② π 准数结论卡（V5.1，可被 S1 驾驶舱 Tab 复用） ──────────────────────
window.renderPiSimilarityCard = function(pi) {
  if (!pi) {
    return '<div class="gw-card" style="padding:14px">' + gwEmpty({ icon: 'info', title: t('π 数据不可用'), desc: t('需要小试/中试/生产三级均有绑定工艺才能计算 π 准数相似性') }) + '</div>';
  }
  var conclusionMap = { pass: { cls: 'success', label: t('通过') }, warn: { cls: 'warning', label: t('偏差告警') }, insufficient: { cls: '', label: t('数据不足') } };
  var cm = conclusionMap[pi.conclusion] || { cls: '', label: pi.conclusion };
  var entries = Array.isArray(pi.entries) ? pi.entries : [];
  var violated = entries.filter(function(e) { return e.judged && !e.conserved; });
  var conserved = entries.filter(function(e) { return e.judged && e.conserved; });
  var ratioOnly = entries.filter(function(e) { return !e.judged; });
  return '<div class="gw-card" style="padding:14px">' +
    '<div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">' +
      '<div style="font-weight:800">' + t('π 准数相似性（{from}→{to}）', { from: escapeHtml(pi.from_level || ''), to: escapeHtml(pi.to_level || '') }) + '</div>' +
      '<span class="gw-tag ' + escapeHtml(cm.cls) + '">' + escapeHtml(cm.label) + '</span>' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('容差 ±{tol}%', { tol: escapeHtml(String(((pi.tolerance || 0.1) * 100).toFixed(0))) }) + '</span>' +
    '</div>' +
    '<div style="display:flex;gap:20px;margin-bottom:12px">' +
      '<div><div class="text-xs text-gray-500">' + t('守恒量纲') + '</div><div class="mono-num" style="font-size:1.2em;color:var(--success)">' + escapeHtml(String(pi.conserved_count || 0)) + '</div></div>' +
      '<div><div class="text-xs text-gray-500">' + t('违例量纲') + '</div><div class="mono-num" style="font-size:1.2em;color:var(--danger)">' + escapeHtml(String(pi.violated_count || 0)) + '</div></div>' +
    '</div>' +
    (violated.length ? '<div style="margin-bottom:10px"><div style="font-weight:600;font-size:calc(12px * var(--font-scale));color:var(--danger);margin-bottom:6px">' + t('违例量纲清单') + '</div>' +
      '<table class="gw-table w-full text-left" style="font-size:calc(11px * var(--font-scale))"><thead><tr><th>' + t('基准') + '</th><th>' + t('量纲') + '</th><th class="col-num">' + t('小试值') + '</th><th class="col-num">' + t('放大值') + '</th><th class="col-num">' + t('比率') + '</th></tr></thead><tbody>' +
      violated.map(function(e) {
        return '<tr style="color:var(--danger)">' +
          '<td class="mono">' + escapeHtml(e.basis_key || '-') + '</td>' +
          '<td class="mono">' + escapeHtml(e.dimension_key || '-') + '</td>' +
          '<td class="mono-num">' + escapeHtml(String(e.from_value)) + '</td>' +
          '<td class="mono-num">' + escapeHtml(String(e.to_value)) + '</td>' +
          '<td class="mono-num">' + escapeHtml(String((e.ratio || 0).toFixed(3))) + '</td>' +
        '</tr>';
      }).join('') + '</tbody></table></div>' : '') +
    (conserved.length ? '<details style="font-size:calc(11px * var(--font-scale))"><summary style="cursor:pointer;color:var(--text-muted)">' + t('守恒量纲（{n}）', { n: conserved.length }) + '</summary>' +
      '<table class="gw-table w-full text-left" style="margin-top:4px"><thead><tr><th>' + t('基准') + '</th><th>' + t('量纲') + '</th><th class="col-num">' + t('比率') + '</th></tr></thead><tbody>' +
      conserved.map(function(e) {
        return '<tr style="color:var(--success)">' +
          '<td class="mono">' + escapeHtml(e.basis_key || '-') + '</td>' +
          '<td class="mono">' + escapeHtml(e.dimension_key || '-') + '</td>' +
          '<td class="mono-num">' + escapeHtml(String((e.ratio || 0).toFixed(3))) + '</td>' +
        '</tr>';
      }).join('') + '</tbody></table></details>' : '') +
    (ratioOnly.length ? '<details style="font-size:calc(11px * var(--font-scale));margin-top:8px"><summary style="cursor:pointer;color:var(--text-muted)">' + t('规模比率（{n}，不参与守恒判定）', { n: ratioOnly.length }) + '</summary>' +
      '<table class="gw-table w-full text-left" style="margin-top:4px"><thead><tr><th>' + t('基准') + '</th><th>' + t('量纲') + '</th><th class="col-num">' + t('小试值') + '</th><th class="col-num">' + t('放大值') + '</th><th class="col-num">' + t('比率') + '</th></tr></thead><tbody>' +
      ratioOnly.map(function(e) {
        return '<tr style="color:var(--text-muted)">' +
          '<td class="mono">' + escapeHtml(e.basis_key || '-') + '</td>' +
          '<td class="mono">' + escapeHtml(e.dimension_key || '-') + '</td>' +
          '<td class="mono-num">' + escapeHtml(String(e.from_value)) + '</td>' +
          '<td class="mono-num">' + escapeHtml(String(e.to_value)) + '</td>' +
          '<td class="mono-num">' + escapeHtml(String((e.ratio || 0).toFixed(3))) + '</td>' +
        '</tr>';
      }).join('') + '</tbody></table></details>' : '') +
    // V5.9-U5：优先用服务层下发的结构化提示翻译（英文态），旧数据回退中文串
    (function() {
      var _piW = window.gwSvcMsgList(pi.warning_items, pi.warnings || []);
      return _piW.length ? '<div style="margin-top:8px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + _piW.map(function(w) { return escapeHtml(w); }).join('<br>') + '</div>' : '';
    })() +
  '</div>';
};

function _scaleupRenderPiTab(detail) {
  setTimeout(function() { window.scaleupRenderPiBox(detail.id); }, 0);
  return '<div id="scaleupPiBox" style="padding:8px"><div class="text-gray-500">' + t('加载中…') + '</div></div>';
}

window.scaleupRenderPiBox = async function(projectId) {
  var box = document.getElementById('scaleupPiBox');
  if (!box) return;
  try {
    var res = await window.api.scaleup.projectSummary(projectId);
    var pi = (res && res.ok && res.data) ? res.data.pi_similarity : null;
    box.innerHTML = window.renderPiSimilarityCard(pi);
  } catch (e) {
    box.innerHTML = '<div class="gw-card" style="padding:14px">' + gwEmpty({ icon: 'info', title: t('π 数据加载失败') }) + '</div>';
  }
};

// ── V6.8 S4-2c（R24 / S4 方案 §5）：7 页签 → 3 个 ────────────────────────────────
//   项目与规模：原「驾驶舱」只读摘要 + 「三级档案」+「π 相似」+ 级别间字段映射入口
//   推演：放大推演任务（新建 + 列表）；下方折叠区「历史推演（旧）」保留旧推演向导、族速览、推演记录与风险 / 拓扑差异 / 机理校核
//   报告与实测：放大推演的建议区间对照中试实测，可导出
// 被合并的旧页签键（dashboard / levels / pi / runs / risk / topo / mechanism）不再是页签：任何旧键一律落回新页签，
// 旧动作只能从折叠区进入。经济页签只在经济开关开启时出现（本批不动它）。
var SCALEUP_MAIN_TABS = ['project', 'deduce', 'report'];
var _scaleupLegacyOpen = false;     // 「历史推演（旧）」折叠区是否展开（展开才渲染，避免折叠时空跑旧接口）
var _scaleupLegacyPanel = 'runs';   // 折叠区当前面板：runs / risk / topo / mechanism
var _scaleupDed = { from: 'lab', to: 'pilot', base: '' };   // 新建放大推演的当前选择
var _scaleupDedRev = 0;             // 就绪判定的请求序号：只认最后一次，防止慢响应覆盖新选择
var _scaleupBasisRead = 0;
var _scaleupDedListRead = 0;

function _scaleupEconOn() {
  return (typeof window.moduleEnabled !== 'function') || window.moduleEnabled('economics');
}

function _scaleupNormalizeTab(tab) {
  if (tab === 'economy' && _scaleupEconOn()) return 'economy';
  if (SCALEUP_MAIN_TABS.indexOf(tab) >= 0) return tab;
  return tab === 'runs' ? 'deduce' : 'project';
}

function _scaleupSectionTitle(text, hint) {
  return '<div style="font-weight:700;margin-bottom:' + (hint ? '4px' : '10px') + '">' + escapeHtml(text) + '</div>' +
    (hint ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6;margin-bottom:10px">' + escapeHtml(hint) + '</div>' : '');
}

function _scaleupLevelOptions(selected) {
  return SCALEUP_LEVELS.map(function(lv) {
    return '<option value="' + escapeHtml(lv.key) + '"' + (lv.key === selected ? ' selected' : '') + '>' + escapeHtml(t(lv.label)) + '</option>';
  }).join('');
}

// 级别间字段映射入口卡（项目与规模页）：建议 → 确认，有疑问的排在前面，已确认的折叠
function _scaleupRenderMappingCard() {
  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border);margin-top:12px">' +
    _scaleupSectionTitle(t('级别间字段对应'), t('跨装置放大时，起始级的字段要先确认对应到目标级的哪个字段，推演才会使用它。弹层里先列出有疑问的（待确认、需人工换算），已确认的折叠在下面。')) +
    '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
      '<select id="suMapFromLevel" class="gw-select">' + _scaleupLevelOptions('lab') + '</select>' +
      '<span style="color:var(--text-muted)">' + icon('arrow-right', { size: 14 }) + '</span>' +
      '<select id="suMapToLevel" class="gw-select">' + _scaleupLevelOptions('pilot') + '</select>' +
      '<button class="gw-btn-outline" ' + gwAction('scaleup.showFieldMappingModal', 'project') + '>' + icon('link', { size: 13 }) + ' ' + t('查看与确认字段对应') + '</button>' +
    '</div>' +
  '</div>';
}

function _scaleupRenderProjectTab(detail, canManage) {
  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border);margin-bottom:12px">' +
      _scaleupSectionTitle(t('项目摘要'), t('报告与实测') + ' · ' + t('三级档案')) +
      _scaleupRenderDashboard(detail) +
    '</div>' +
    '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
      _scaleupSectionTitle(t('三级档案'), t('每一级绑定一个工艺并填写放大依据（容积 / 处理量等），放大倍数由相邻两级的依据算出。')) +
      _scaleupRenderLevels(detail, canManage) +
    '</div>' +
    (detail.status === 'archived' ? '' : _scaleupRenderMappingCard());
}

function _scaleupRenderDeduceTab(detail, canManage) {
  var wizard = detail.status === 'archived' ? '' : '<div class="gw-card" style="padding:14px;border:1px solid var(--border);display:flex;flex-direction:column">' +
    _scaleupSectionTitle(t('新建放大推演'), t('每次推演按已确认的字段映射带入起始级原值，不按规模折算。这些值不是目标装置的实测值。')) +
    '<div class="form-group"><label class="form-label">' + t('起始级') + '</label>' +
      '<select id="suDedFrom" class="gw-select" style="width:100%" ' + gwAction.on('change', 'scaleup.dedFromChange') + '>' + _scaleupLevelOptions(_scaleupDed.from) + '</select></div>' +
    '<div class="form-group"><label class="form-label">' + t('基准任务') + '</label>' +
      '<select id="suDedBase" class="gw-select" style="width:100%" ' + gwAction.on('change', 'scaleup.dedAssess') + ' disabled><option value="">' + escapeHtml(t('加载中…')) + '</option></select></div>' +
    '<div class="form-group"><label class="form-label">' + t('目标级') + '</label>' +
      '<select id="suDedTo" class="gw-select" style="width:100%" ' + gwAction.on('change', 'scaleup.dedAssess') + '>' + _scaleupLevelOptions(_scaleupDed.to) + '</select></div>' +
    '<div id="suDedReadiness" style="margin-bottom:10px;font-size:calc(12px * var(--font-scale));line-height:1.7"></div>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
      '<button class="gw-btn-outline" ' + gwAction('scaleup.showFieldMappingModal', 'deduce') + '>' + icon('link', { size: 13 }) + ' ' + t('级别间字段对应') + '</button>' +
      (canManage ? '<button id="suDedStartBtn" class="gw-btn primary" disabled ' + gwAction('scaleup.dedStart') + '>' + icon('play', { size: 14 }) + ' ' + t('开始推演') + '</button>' : '') +
    '</div>' +
  '</div>';
  var list = '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
    _scaleupSectionTitle(t('放大推演任务')) +
    '<div id="suDedList">' + escapeHtml(t('加载中…')) + '</div>' +
  '</div>';
  setTimeout(function() {
    if (detail.id !== _scaleupProjectId) return;
    if (detail.status !== 'archived') window.scaleupDedLoadBasis();
    window.scaleupRenderDeductionList(detail.id);
  }, 0);
  return '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:12px">' + wizard + list + '</div>' +
    _scaleupRenderLegacySection(detail, canManage);
}

function _scaleupRenderLegacySection(detail, canManage) {
  var panels = [
    { key: 'runs', label: t('推演向导与记录') },
    { key: 'risk', label: t('风险') },
    { key: 'topo', label: t('拓扑差异') },
    { key: 'mechanism', label: t('机理校核') }
  ];
  var head = '<button class="gw-btn-outline" style="width:100%;justify-content:flex-start;flex-wrap:wrap;gap:8px;text-align:left" aria-expanded="' + (_scaleupLegacyOpen ? 'true' : 'false') + '" ' + gwAction('scaleup.toggleLegacy') + '>' +
    icon('folder', { size: 14 }) + '<span style="white-space:nowrap">' + escapeHtml(t('历史推演（旧）')) + '</span>' +
    '<span style="white-space:nowrap;font-weight:400">' + escapeHtml(_scaleupLegacyOpen ? t('点击收起') : t('点击展开')) + '</span>' +
    '<span style="color:var(--text-muted);font-weight:400;white-space:normal;flex:1;min-width:240px">' + escapeHtml(t('推演向导与记录') + ' · ' + t('推演族速览') + ' · ' + t('风险')) + '</span></button>';
  var body = '';
  if (_scaleupLegacyOpen) {
    var switcher = '<div style="display:flex;gap:6px;flex-wrap:wrap;margin:10px 0">' + panels.map(function(p) {
      return '<button class="gw-btn-outline' + (p.key === _scaleupLegacyPanel ? ' active' : '') + '" ' + gwAction('scaleup.legacyPanel', p.key) + '>' + escapeHtml(p.label) + '</button>';
    }).join('') + '</div>';
    var panel = _scaleupLegacyPanel === 'risk' ? _scaleupRenderRisk(detail, canManage)
      : (_scaleupLegacyPanel === 'topo' ? _scaleupRenderTopo(detail)
      : (_scaleupLegacyPanel === 'mechanism' ? _scaleupRenderMechanismTab(detail, canManage)
      : _scaleupRenderRuns(detail, canManage)));
    body = switcher + '<div id="scaleupLegacyPanel">' + panel + '</div>';
  }
  return '<div class="gw-card" id="scaleupLegacySection" style="padding:10px;border:1px solid var(--border);margin-top:12px">' + head + body + '</div>';
}

function _scaleupRenderReportTab(detail) {
  setTimeout(function() { window.scaleupRenderReportBox(detail.id); }, 0);
  return '<div id="scaleupReportBox"><div class="text-gray-500">' + escapeHtml(t('加载中…')) + '</div></div>';
}

function _scaleupRenderDetail(detail, canManage) {
  canManage = canManage && detail.status !== 'archived';
  var tabs = [
    { key: 'project', label: t('项目与规模') },
    { key: 'deduce', label: t('推演') },
    { key: 'report', label: t('报告与实测') }
  ];
  if (_scaleupEconOn()) tabs.push({ key: 'economy', label: t('经济性') });
  _scaleupTab = _scaleupNormalizeTab(_scaleupTab);
  if (canManage) setTimeout(function() { window.scaleupRenderLifecycleMenu(detail.id); }, 0);
  return '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
      '<div style="font-weight:800">' + escapeHtml(detail.name) + '</div>' + _scaleupArchivedTag(detail) +
      '<span class="gw-tag">' + escapeHtml(t('单机·非实时')) + '</span>' +
      '<span style="flex:1"></span>' +
      gwTabs({ tabs: tabs, active: _scaleupTab, onSelect: 'scaleupSwitchTab' }) +
      (canManage ? '<div id="scaleupLifecycleMenu" style="position:relative;min-width:34px"></div>' : '') +
    '</div>' +
    '<div class="flex-1 overflow-auto p-4">' +
      (_scaleupTab === 'deduce' ? _scaleupRenderDeduceTab(detail, canManage)
        : (_scaleupTab === 'report' ? _scaleupRenderReportTab(detail)
        : (_scaleupTab === 'economy' ? _scaleupRenderEconomy(detail, canManage)
        : _scaleupRenderProjectTab(detail, canManage)))) +
    '</div>';
}

// ── 推演页签：新建放大推演（就绪清单 → 建任务 → 走统一的「开始分析」入口）──────────────
function _scaleupDedSelection() {
  var fromSel = document.getElementById('suDedFrom');
  var toSel = document.getElementById('suDedTo');
  var baseSel = document.getElementById('suDedBase');
  var base = baseSel && baseSel.value ? parseInt(baseSel.value, 10) : NaN;
  return {
    from: fromSel ? fromSel.value : _scaleupDed.from,
    to: toSel ? toSel.value : _scaleupDed.to,
    base: isFinite(base) && base > 0 ? base : null
  };
}

// 两个列表各自重试。只有当前项目下完整的成功回执可显示为空。
function _scaleupTaskRows(result, valid) {
  var rows = _scaleupUnwrap(result);
  if (!result || result.ok !== true || result.errorCode || !Array.isArray(rows)) return null;
  return rows.every(function (row) {
    return row && typeof row.task_name === 'string' && typeof row.task_status === 'string' &&
      row.task_status && valid(row);
  }) ? rows : null;
}

function _scaleupProjectTasks(result, projectId) {
  return _scaleupTaskRows(result, function (row) {
    return row.project_id === projectId && Number.isSafeInteger(row.task_id) && row.task_id > 0 &&
      typeof row.from_level === 'string' && typeof row.to_level === 'string' &&
      Number.isFinite(row.scale_ratio) && (row.extrapolation_exceeded === 0 || row.extrapolation_exceeded === 1);
  });
}

function _scaleupDedReadCurrent(user, projectId, node) {
  return user && user === currentUserInfo && currentPage === 'page-scaleup-center' &&
    projectId === _scaleupProjectId && document.getElementById(node.id) === node;
}

// 起始级变化 → 重载该级绑定工艺下可选的基准任务（草稿也可），再做就绪判定
window.scaleupDedLoadBasis = async function() {
  var sel = document.getElementById('suDedBase');
  var actor = currentUserInfo, projectId = _scaleupProjectId;
  if (!sel || !projectId || !_scaleupDedReadCurrent(actor, projectId, sel)) return;
  var read = ++_scaleupBasisRead;
  var box = document.getElementById('suDedReadiness');
  var btn = document.getElementById('suDedStartBtn');
  ++_scaleupDedRev; // 换级时让上一轮条件核对立即失效，而非等到新列表读完。
  if (btn) btn.disabled = true;
  if (box) box.innerHTML = '';
  var cur = _scaleupDedSelection();
  _scaleupDed.from = cur.from;
  _scaleupDed.to = cur.to;
  _scaleupDed.base = '';
  sel.disabled = true;
  sel.value = '';
  sel.innerHTML = '<option value="">' + escapeHtml(t('加载中…')) + '</option>';
  var tasks = null;
  try {
    var res = await window.GwFeatureModules.scaleupApi.deductionBasisTasks({ project_id: projectId, from_level: cur.from });
    tasks = _scaleupTaskRows(res, function (row) { return Number.isSafeInteger(row.id) && row.id > 0; });
  } catch (_error) { /* 保留未知状态 */ }
  if (read !== _scaleupBasisRead || !_scaleupDedReadCurrent(actor, projectId, sel) ||
      cur.from !== _scaleupDedSelection().from) return;
  if (!tasks) {
    sel.innerHTML = '<option value="">' + escapeHtml(t('基准任务读取失败')) + '</option>';
    if (box) box.innerHTML = '<button type="button" class="gw-btn-outline" ' +
      gwAction('scaleup.retryDedBasis', projectId) + '>' + escapeHtml(t('重试')) + '</button>';
    return;
  }
  if (!tasks.length) {
    sel.innerHTML = '<option value="">' + escapeHtml(t('该级别暂无可用任务')) + '</option>';
    return;
  } else {
    sel.innerHTML = tasks.map(function(tsk) {
      var dateStr = formatUtcDate(tsk.created_at).replace(/\s+\d{2}:\d{2}$/, '');
      var label = (tsk.task_name || ('#' + tsk.id)) + (dateStr ? ' · ' + dateStr : '') + ' · ' + t(taskStatusLabels[tsk.task_status] || tsk.task_status);
      return '<option value="' + escapeHtml(String(tsk.id)) + '">' + escapeHtml(label) + '</option>';
    }).join('');
    sel.disabled = false;
    sel.value = String(tasks[0].id);
    _scaleupDed.base = String(tasks[0].id);
  }
  window.scaleupDedAssess();
};

window.scaleupDedAssess = async function() {
  var box = document.getElementById('suDedReadiness');
  var btn = document.getElementById('suDedStartBtn');
  var sel = document.getElementById('suDedBase');
  if (!box || (sel && sel.disabled)) return;
  var rev = ++_scaleupDedRev;
  var actor = currentUserInfo, projectId = _scaleupProjectId;
  var cur = _scaleupDedSelection();
  _scaleupDed.from = cur.from;
  _scaleupDed.to = cur.to;
  if (btn) btn.disabled = true;
  if (!cur.base) {
    box.innerHTML = '<div style="color:var(--text-muted)">' + escapeHtml(t('请先选一个基准任务（起始级工艺下、已有数值的任务）。')) + '</div>';
    return;
  }
  box.innerHTML = '<div style="color:var(--text-muted)">' + escapeHtml(t('正在核对发起条件…')) + '</div>';
  var data = null;
  try {
    data = _scaleupReadData(await window.GwFeatureModules.scaleupApi.deductionAssess({
      project_id: _scaleupProjectId, from_level: cur.from, to_level: cur.to, base_task_id: cur.base
    }));
  } catch (e) { data = null; }
  if (rev !== _scaleupDedRev || !_scaleupDedReadCurrent(actor, projectId, box)) return;
  if (!data || typeof data.ready !== 'boolean') { box.innerHTML = _scaleupReadError(t('发起条件核对失败，请重试'), 'scaleup.dedAssess', projectId); return; }
  var html = '';
  if (data.ready) {
    var carried = data.plan && data.plan.carried ? data.plan.carried.length : 0;
    html += '<span class="gw-tag tag-success">' + escapeHtml(t('条件已满足')) + '</span> ' +
      '<span>' + escapeHtml(t('放大倍数 {r}，可带入 {n} 个字段', { r: _scaleupRatioText(data.scale_ratio), n: String(carried) })) + '</span>';
    if (data.extrapolation_exceeded) html += ' <span class="gw-tag tag-warning">' + escapeHtml(t('超出可信外推范围')) + '</span>';
  } else {
    html += '<span class="gw-tag tag-warning">' + escapeHtml(t('还差以下几项')) + '</span>' +
      '<ul style="margin:6px 0 0 18px">' + (data.blocks || []).map(function(b) { return '<li>' + escapeHtml(String(b.message || '')) + '</li>'; }).join('') + '</ul>';
  }
  if ((data.notes || []).length) {
    html += '<ul style="margin:6px 0 0 18px;color:var(--text-muted)">' + data.notes.map(function(n) { return '<li>' + escapeHtml(String(n)) + '</li>'; }).join('') + '</ul>';
  }
  box.innerHTML = html;
  if (btn) btn.disabled = !data.ready;
};

window.scaleupDedStart = async function() {
  var cur = _scaleupDedSelection();
  if (!cur.base) { showToast(t('请先选一个基准任务'), 'error'); return; }
  var btn = document.getElementById('suDedStartBtn');
  if (btn) btn.disabled = true;
  try {
    var tok = await ensureScaleupToken();
    if (!tok) return;
    var res = await window.GwFeatureModules.scaleupApi.deductionCreate({
      project_id: _scaleupProjectId, from_level: cur.from, to_level: cur.to, base_task_id: cur.base
    }, tok);
    var data = _scaleupUnwrap(res);
    if (!data) { showToast(_scaleupErr(res, t('发起放大推演失败')), 'error'); return; }
    window.scaleupRenderDeductionList(_scaleupProjectId);
    if (data.reused) {
      showToast(t('已有相同的放大推演任务，已为你打开'), 'info');
      if (typeof window.viewTaskDetail === 'function') window.viewTaskDetail(data.task_id);
    } else {
      showToast(t('放大推演任务已建立'), 'success');
      if (typeof window.startTaskAnalysis === 'function') window.startTaskAnalysis(data.task_id);
    }
  } finally {
    if (btn) btn.disabled = false;
  }
};

function _scaleupDedPriorTag(status) {
  if (status === 'available') return '<span class="gw-tag tag-success">' + escapeHtml(t('有模型先验')) + '</span>';
  if (status === 'ood') return '<span class="gw-tag tag-warning">' + escapeHtml(t('先验不可用（超出适用域）')) + '</span>';
  if (status === 'failed') return '<span class="gw-tag tag-warning">' + escapeHtml(t('先验暂不可用')) + '</span>';
  return '<span class="gw-tag tag-draft">' + escapeHtml(t('本次无本厂历史数据支撑')) + '</span>';
}

window.scaleupRenderDeductionList = async function(projectId) {
  var box = document.getElementById('suDedList');
  var actor = currentUserInfo;
  if (!box || !projectId || !_scaleupDedReadCurrent(actor, projectId, box)) return;
  var read = ++_scaleupDedListRead;
  box.innerHTML = escapeHtml(t('加载中…'));
  var rows = null;
  try {
    var res = await window.GwFeatureModules.scaleupApi.deductionList({ project_id: projectId });
    rows = _scaleupProjectTasks(res, projectId);
  } catch (_error) { /* 保留未知状态 */ }
  if (read !== _scaleupDedListRead || !_scaleupDedReadCurrent(actor, projectId, box)) return;
  if (!rows) {
    box.innerHTML = gwEmpty({ icon: 'info', title: t('放大推演任务读取失败'),
      action: '<button type="button" class="gw-btn-outline" ' +
        gwAction('scaleup.retryDedList', projectId) + '>' + escapeHtml(t('重试')) + '</button>' });
    return;
  }
  var canManage = !_scaleupArchived() && (!window.isOperatorRole || !window.isOperatorRole());
  if (!rows.length) {
    box.innerHTML = gwEmpty({ icon: 'folder', title: t('还没有放大推演任务'), desc: _scaleupArchived() ? t('已归档') : t('在左侧选好起始级、基准任务和目标级，条件满足后点「开始推演」。') });
    return;
  }
  var levelName = function(key) { return t((SCALEUP_LEVELS.filter(function(lv) { return lv.key === key; })[0] || { label: key }).label); };
  box.innerHTML = rows.map(function(row) {
    var startable = canManage && (row.task_status === 'draft' || row.task_status === 'ready_for_review');
    return '<div style="border:1px solid var(--border);border-radius:6px;padding:10px 12px;margin-bottom:8px">' +
      '<div style="font-weight:600;margin-bottom:6px;word-break:break-all">' + escapeHtml(row.task_name || '') + '</div>' +
      '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:calc(12px * var(--font-scale))">' +
        '<span class="gw-tag">' + escapeHtml(levelName(row.from_level)) + ' → ' + escapeHtml(levelName(row.to_level)) + '</span>' +
        '<span class="gw-tag mono-num">' + escapeHtml(t('倍数')) + ' ' + escapeHtml(_scaleupRatioText(row.scale_ratio)) + '</span>' +
        (Number(row.extrapolation_exceeded) === 1 ? '<span class="gw-tag tag-warning">' + escapeHtml(t('外推')) + '</span>' : '') +
        '<span class="gw-tag">' + escapeHtml(t(taskStatusLabels[row.task_status] || row.task_status)) + '</span>' +
        _scaleupDedPriorTag(row.ml_prior_status) +
      '</div>' +
      '<div style="display:flex;gap:8px;margin-top:8px">' +
        '<button class="gw-btn-outline" ' + gwAction('scaleup.dedOpen', row.task_id) + '>' + t('查看') + '</button>' +
        (startable ? '<button class="gw-btn primary" ' + gwAction('scaleup.dedStartRow', row.task_id) + '>' + t('开始分析') + '</button>' : '') +
      '</div>' +
    '</div>';
  }).join('');
};

// ── 报告与实测：建议区间对照中试实测（只读）+ 导出 ─────────────────────────────────────
function _scaleupVerdictTag(r) {
  var map = {
    hit: { cls: 'tag-success', label: t('命中区间') },
    above: { cls: 'tag-warning', label: t('高于区间') },
    below: { cls: 'tag-warning', label: t('低于区间') },
    no_actual: { cls: 'tag-draft', label: t('待实测') },
    no_range: { cls: 'tag-draft', label: t('无区间') }
  };
  var m = map[r.verdict] || map.no_actual;
  return '<span class="gw-tag ' + escapeHtml(m.cls) + '">' + escapeHtml(m.label) + '</span>';
}

function _scaleupReportQty(code, v) {
  if (v == null || !isFinite(Number(v))) return '—';
  return typeof window.formatQuantity === 'function' && code ? window.formatQuantity(code, Number(v)) : String(Number(Number(v).toPrecision(6)));
}

function _scaleupReportRange(r) {
  var lo = _scaleupReportQty(r.target_code, r.range_min), hi = _scaleupReportQty(r.target_code, r.range_max);
  if (r.range_min == null) return r.range_max == null ? '—' : '≤ ' + hi;
  return r.range_max == null ? '≥ ' + lo : lo + ' ~ ' + hi;
}

function _scaleupRatioText(value) {
  return Number.isFinite(value) && value > 0 ? String(Number(value.toPrecision(6))) : '—';
}

// 不使用旧 run、±5% 摆幅或上一次页面缓存。页面和导出都指向同一份本机运行结果。
function _scaleupMorrisEvidence(rep) {
  var m = rep.morris;
  if (!m || m.task_id !== rep.task_id || !m.run_id || !m.model_version ||
      !Array.isArray(m.targets) || !m.targets.length || !m.targets.every(function(target) {
        return target && Array.isArray(target.effects) && target.effects.length && target.effects.every(function(row) {
          return row && Number.isFinite(row.mu_star) && row.mu_star >= 0 && Number.isFinite(row.sigma) && row.sigma >= 0;
        });
      })) return '<div class="mt-2 text-gray-500">' + escapeHtml(t('本次无可用的模型敏感度证据')) + '</div>';
  return '<details class="mt-2"><summary>' + escapeHtml(t('参数敏感度')) + ' · Morris · ' +
    escapeHtml(t('模型版本')) + ' ' + escapeHtml(m.model_version) + '</summary>' +
    '<p class="text-gray-500">' + escapeHtml(t('起始级模型的敏感度仅供筛查，不是目标装置的预测。')) + '</p>' +
    m.targets.map(function(target) {
      return '<div class="mt-2"><strong>' + escapeHtml(target.name) + '</strong></div>' +
        '<table class="w-full"><thead><tr><th>' + escapeHtml(t('参数')) + '</th><th class="col-num">μ*</th><th class="col-num">σ</th></tr></thead><tbody>' +
        target.effects.map(function(row) {
          return '<tr><td>' + escapeHtml(row.name) + '</td><td class="mono-num">' +
            escapeHtml(_scaleupReportQty(null, row.mu_star)) + '</td><td class="mono-num">' +
            escapeHtml(_scaleupReportQty(null, row.sigma)) + '</td></tr>';
        }).join('') + '</tbody></table>';
    }).join('') + '<small class="text-gray-500">' + escapeHtml(m.run_id) + '</small></details>';
}

function _scaleupReportCard(rep, canManage) {
  var canFeedback = canManage && (rep.task_status === 'decision_finalized' || rep.task_status === 'awaiting_feedback');
  var rows = rep.rows.length ? rep.rows.map(function(r) {
    var unit = r.unit ? ' ' + escapeHtml(r.unit) : '';
    return '<tr style="border-top:1px solid var(--border)">' +
      '<td style="padding:5px 8px">' + escapeHtml(r.target_name) + '</td>' +
      '<td style="padding:5px 8px" class="mono-num">' + escapeHtml(_scaleupReportRange(r)) + unit + '</td>' +
      '<td style="padding:5px 8px" class="mono-num">' + (r.actual_value == null ? '—' : escapeHtml(_scaleupReportQty(r.target_code, r.actual_value)) + unit) + '</td>' +
      '<td style="padding:5px 8px">' + _scaleupVerdictTag(r) +
        (r.deviation ? ' <span style="color:var(--text-muted)">' + escapeHtml(t('偏离 {d}', { d: _scaleupReportQty(r.target_code, r.deviation) })) + '</span>' : '') + '</td>' +
    '</tr>';
  }).join('') : '<tr><td colspan="4" style="padding:8px;color:var(--text-muted)">' + escapeHtml(t('本任务还没有建议条目（分析完成后出现）')) + '</td></tr>';
  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border);margin-bottom:12px">' +
    '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">' +
      '<div style="font-weight:700">' + escapeHtml(rep.task_name) + '</div>' +
      '<span class="gw-tag">' + escapeHtml(rep.from_label) + ' → ' + escapeHtml(rep.to_label) + '</span>' +
      '<span class="gw-tag mono-num">' + escapeHtml(t('倍数')) + ' ' + escapeHtml(_scaleupRatioText(rep.scale_ratio)) + '</span>' +
      (rep.extrapolation_exceeded ? '<span class="gw-tag tag-warning">' + escapeHtml(t('超出可信外推范围')) + '</span>' : '') +
      '<span class="gw-tag">' + escapeHtml(t(taskStatusLabels[rep.task_status] || rep.task_status)) + '</span>' +
      '<span style="flex:1"></span>' +
      '<button class="gw-btn-outline" ' + gwAction('scaleup.dedOpen', rep.task_id) + '>' + t('打开任务') + '</button>' +
      (canFeedback ? '<button class="gw-btn primary" ' + gwAction('scaleup.dedFeedback', rep.task_id) + '>' + icon('edit', { size: 13 }) + ' ' + t('录入中试实测') + '</button>' : '') +
      '<button class="gw-btn-outline" ' + gwAction('scaleup.dedExport', rep.task_id, 'pdf', rep.morris ? rep.morris.run_id : '') + '>' + icon('file', { size: 13 }) + ' ' + t('导出 PDF') + '</button>' +
      '<button class="gw-btn-outline" ' + gwAction('scaleup.dedExport', rep.task_id, 'doc', rep.morris ? rep.morris.run_id : '') + '>' + icon('edit', { size: 13 }) + ' ' + t('导出 Word') + '</button>' +
    '</div>' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin-bottom:6px">' +
      _scaleupCountText(rep.counts) + '</div>' +
    '<table style="width:100%;border-collapse:collapse;font-size:calc(12px * var(--font-scale))"><thead><tr style="background:var(--surface-hover)">' +
      '<th style="padding:5px 8px;text-align:left">' + t('参数') + '</th><th style="padding:5px 8px" class="col-num">' + t('建议区间') + '</th>' +
      '<th style="padding:5px 8px" class="col-num">' + t('中试实测') + '</th><th style="padding:5px 8px;text-align:left">' + t('对比') + '</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table>' +
    '<div style="margin-top:10px;font-size:calc(12px * var(--font-scale))"><span style="font-weight:600">' + escapeHtml(t('先验证据')) + '：</span>' + _scaleupDedPriorTag(rep.prior.status) +
      (rep.prior.status === 'unavailable' ? '' : ' <span style="color:var(--text-muted)">' + escapeHtml(rep.prior.disclosure) + '</span>') + '</div>' +
    ((rep.prior.entries || []).length ? '<table style="width:100%;border-collapse:collapse;font-size:calc(11px * var(--font-scale));margin-top:6px"><thead><tr style="background:var(--surface-hover)">' +
      '<th style="padding:4px 8px;text-align:left">' + t('字段') + '</th><th style="padding:4px 8px" class="col-num">' + t('起始级基准工况预测') + '</th><th style="padding:4px 8px" class="col-num">' + t('放宽区间') + '</th></tr></thead><tbody>' +
      (rep.prior.entries || []).map(function(e) {
        return '<tr style="border-top:1px solid var(--border)"><td style="padding:4px 8px">' + escapeHtml(e.field_name) + '</td>' +
          '<td style="padding:4px 8px" class="mono-num">' + escapeHtml(_scaleupReportQty(e.field_code, e.mean)) + (e.unit ? ' ' + escapeHtml(e.unit) : '') + '</td>' +
          '<td style="padding:4px 8px" class="mono-num">' + escapeHtml(_scaleupReportQty(e.field_code, e.ci_low)) + ' ~ ' + escapeHtml(_scaleupReportQty(e.field_code, e.ci_high)) + '</td></tr>';
      }).join('') + '</tbody></table>' : '') +
    _scaleupMorrisEvidence(rep) +
    '<ul style="margin:10px 0 0 18px;font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.7">' +
      (rep.disclosures || []).map(function(d) { return '<li>' + escapeHtml(d) + '</li>'; }).join('') + '</ul>' +
  '</div>';
}

window.scaleupRenderReportBox = async function(projectId) {
  var box = document.getElementById('scaleupReportBox');
  if (!box || (_scaleupProjectId != null && _scaleupProjectId !== projectId)) return;
  var current = _scaleupViewRead(box, projectId);
  box.innerHTML = escapeHtml(t('加载中…'));
  try {
    var reports = _scaleupReadData(await window.GwFeatureModules.scaleupApi.deductionReport({ project_id: projectId }));
    if (!current()) return;
    var ids = new Set();
    if (Array.isArray(reports) && reports.every(function(rep) {
      if (!_scaleupValidReport(rep, projectId) || ids.has(rep.task_id)) return false;
      ids.add(rep.task_id);
      return true;
    })) {
      if (typeof window.ensureQuantityDictLoaded === 'function') { try { await window.ensureQuantityDictLoaded(); } catch (_) { /* 兜底位数生效 */ } }
      if (!current()) return;
      var canManage = !_scaleupArchived() && (!window.isOperatorRole || !window.isOperatorRole());
      var legacyNote = '<div class="text-gray-500">' + escapeHtml(_scaleupArchived() ? t('历史推演（旧）') :
        t('旧推演的回录实测与可行性报告导出，在「推演」页签下方的「历史推演（旧）」里。')) + '</div>';
      box.innerHTML = (reports.length ? reports.map(function(rep) { return _scaleupReportCard(rep, canManage); }).join('') :
        gwEmpty({icon: 'file', title: t('还没有放大推演报告'), desc: _scaleupArchived() ? t('已归档') :
          t('先在「推演」页签发起一个放大推演，分析完成后这里会列出建议区间，中试实测录入后自动对照。')})) + legacyNote;
      return;
    }
  } catch (_) { /* 非法回执或读取失败可重试 */ }
  if (current()) box.innerHTML = _scaleupReadError(t('报告加载失败'), 'scaleup.retryReport', projectId);
};

window.scaleupDedExport = async function(taskId, kind, runId) {
  try {
    var res = await window.GwFeatureModules.scaleupApi.deductionExportReport({ task_id: taskId, expected_run_id: runId || null });
    var data = _scaleupUnwrap(res);
    if (!data) { showToast(_scaleupErr(res, t('报告生成失败')), 'error'); return; }
    var out = kind === 'pdf'
      ? await window.api.report.exportPdf(data.html, data.file_name)
      : await window.api.report.exportDoc(data.html, data.file_name);
    if (out && out.ok) {
      showToast((kind === 'pdf' ? t('PDF 已保存至：') : t('Word 文档已保存至：')) + out.filePath, 'success');
    } else if (out && !out.canceled) {
      showToast(_scaleupErr(out, t('导出失败')), 'error');
    }
  } catch (e) {
    showToast(t('导出失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
};

window.scaleupRenderLifecycleMenu = async function(projectId) {
  var host = document.getElementById('scaleupLifecycleMenu');
  if (!host) return;
  try {
    var disposition = _scaleupUnwrap(await window.api.scaleup.getDeletionDisposition(projectId));
    if (!disposition || disposition.action === 'none') { host.innerHTML = ''; return; }
    var isDelete = disposition.action === 'delete';
    var label = isDelete ? t('删除空草稿') : t('归档项目');
    host.innerHTML = '<button class="gw-btn-outline" ' + gwAction('scaleup.toggleLifecycleMenu') +
      ' title="' + escapeHtml(t('项目生命周期操作')) + '">' + icon('settings', { size: 16 }) + '</button>' +
      '<div id="scaleupLifecycleMenuItems" style="display:none;position:absolute;right:0;top:calc(100% + 4px);z-index:50;min-width:156px;padding:4px;background:var(--color-bg-surface);border:1px solid var(--border);border-radius:6px;box-shadow:var(--shadow-base)">' +
        '<button class="gw-btn-outline" style="width:100%;justify-content:flex-start;' + (isDelete ? 'color:var(--danger);border-color:color-mix(in srgb,var(--danger) 36%,transparent)' : '') + '" ' +
          gwAction('scaleup.lifecycleAction', projectId, disposition.action) + '>' + icon(isDelete ? 'trash-2' : 'archive', { size: 14 }) + ' ' + label + '</button>' +
      '</div>';
  } catch (e) {
    host.innerHTML = '';
  }
};

window.scaleupToggleLifecycleMenu = function() {
  var menu = document.getElementById('scaleupLifecycleMenuItems');
  if (menu) menu.style.display = menu.style.display === 'block' ? 'none' : 'block';
};

window.scaleupLifecycleAction = function(id, action) {
  var isDelete = action === 'delete';
  var message = isDelete
    ? t('确认永久删除此空草稿？此操作不可恢复。')
    : t('确认归档项目？推演与事实证据将保留为只读记录。');
  showConfirmModal(message, async function() {
    var tok = await ensureScaleupToken();
    if (!tok) return;
    var res = await window.api.scaleup.deleteProject(id, tok);
    var data = _scaleupUnwrap(res);
    if (!data) { showToast(_scaleupErr(res, isDelete ? t('删除失败') : t('归档失败')), 'error'); return; }
    _scaleupProjectId = null;
    showToast(data.archived ? t('项目已归档，事实证据已保留') : t('空草稿已删除'), 'success');
    renderScaleupCenter();
  });
};

function _scaleupLevelCompletePct(row) {
  if (!row) return 0;
  var pts = 0;
  if (row.process_code) pts++;
  var basis = null;
  try { basis = row.scale_basis_json ? JSON.parse(row.scale_basis_json) : null; } catch (e) { /* 忽略非关键回退异常 */ }
  if (basis && Object.keys(basis).length > 0) pts++;
  if (row.dataset_note) pts++;
  return Math.round(pts / 3 * 100);
}

function _scaleupRenderLevels(detail, canManage) {
  var cells = SCALEUP_LEVELS.map(function(lv, i) {
    var row = detail.levels ? detail.levels[lv.key] : null;
    var pct = _scaleupLevelCompletePct(row);
    var barColor = pct >= 80 ? 'var(--success)' : pct >= 40 ? 'var(--warning)' : 'var(--danger)';
    var basisHtml = _scaleupBasisText(row ? row.scale_basis_json : null);
    return '<div class="gw-card" style="padding:14px;border:1px solid var(--border);flex:1;min-width:0">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' +
        '<div style="width:22px;height:22px;border-radius:50%;background:var(--surface-hover);display:flex;align-items:center;justify-content:center;font-size:calc(11px * var(--font-scale));font-weight:700;flex-shrink:0">' + (i + 1) + '</div>' +
        '<div style="font-weight:800">' + escapeHtml(t(lv.label)) + '</div>' +
        '<span class="gw-tag ' + (row && row.process_code ? 'tag-success' : '') + '">' + (row && row.process_code ? t('已绑定') : t('未绑定')) + '</span>' +
        '<span style="flex:1"></span>' +
        (canManage ? '<button class="gw-btn-outline" ' + gwAction('scaleup.showLevelModal', lv.key) + '>' + icon('edit-2', { size: 13 }) + ' ' + t('编辑') + '</button>' : '') +
      '</div>' +
      '<div style="display:flex;justify-content:space-between;font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:4px">' +
        '<span>' + t('完整度') + '</span><span class="mono-num">' + pct + '%</span>' +
      '</div>' +
      '<div style="height:5px;border-radius:3px;background:var(--surface-hover);overflow:hidden;margin-bottom:12px">' +
        '<div style="height:100%;width:' + pct + '%;border-radius:3px;background:' + barColor + '"></div>' +
      '</div>' +
      '<div class="detail-grid" style="grid-template-columns:1fr">' +
        '<div class="detail-item"><div class="label">' + t('绑定工艺') + '</div><div class="value">' + escapeHtml(row ? (row.process_name || row.process_code || '-') : '-') + '</div></div>' +
        '<div class="detail-item"><div class="label">' + t('规模基准') + '</div><div class="value mono-num" style="line-height:1.8">' + basisHtml + '</div></div>' +
        '<div class="detail-item"><div class="label">' + t('数据状态') + '</div><div class="value">' + escapeHtml(row && row.dataset_note ? row.dataset_note : t('未填写')) + '</div></div>' +
      '</div>' +
    '</div>';
  });
  return '<div style="display:flex;align-items:stretch;gap:0">' +
    cells[0] +
    '<div style="display:flex;align-items:center;padding:0 6px;color:var(--text-muted)">' + icon('arrow-right', { size: 16 }) + '</div>' +
    cells[1] +
    '<div style="display:flex;align-items:center;padding:0 6px;color:var(--text-muted)">' + icon('arrow-right', { size: 16 }) + '</div>' +
    cells[2] +
  '</div>';
}

function _scaleupRenderRuns(detail, canManage) {
  if (detail.status === 'archived') {
    setTimeout(function() { if (detail.id === _scaleupProjectId) scaleupRenderRunsBox(detail.id); }, 0);
    return '<div id="scaleupRunsBox">' + escapeHtml(t('加载中…')) + '</div>';
  }
  var levelOptions = SCALEUP_LEVELS.map(function(lv) { return '<option value="' + escapeHtml(lv.key) + '">' + t(lv.label) + '</option>'; }).join('');
  var html = '<div style="display:grid;grid-template-columns:400px 1fr;gap:12px">' +
    '<div class="gw-card" style="padding:14px;border:1px solid var(--border);display:flex;flex-direction:column">' +
      '<div style="font-weight:700;margin-bottom:10px">' + t('放大推演向导') + '</div>' +
      '<div class="form-group"><label class="form-label">' + t('从级别') + '</label>' +
        '<select id="suFrom" class="gw-select" style="width:100%" ' + gwAction.on('change', 'scaleup.loadTargetFields') + '>' + levelOptions + '</select>' +
      '</div>' +
      '<div class="form-group"><label class="form-label">' + t('基准任务') + '</label>' +
        '<select id="suBasisTask" class="gw-select" style="width:100%" ' + gwAction.on('change', 'scaleup.onBasisTaskChange') + ' disabled>' +
          '<option value="">' + t('加载中…') + '</option>' +
        '</select>' +
      '</div>' +
      '<div class="form-group"><label class="form-label">' + t('到级别') + '</label>' +
        '<select id="suTo" class="gw-select" style="width:100%"><option value="pilot">' + t('中试') + '</option><option value="prod">' + t('生产') + '</option></select>' +
      '</div>' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">' +
        '<label class="form-label" style="margin:0">' + t('目标工况') + '</label>' +
        '<button class="gw-btn-outline" style="font-size:calc(11px * var(--font-scale))" ' + gwAction('scaleup.fillCurrentValues') + '>' + icon('copy', { size: 12 }) + ' ' + t('使用当前值填充') + '</button>' +
      '</div>' +
      '<div id="suPointTable" style="flex:1;overflow-y:auto;max-height:240px;margin-bottom:10px;border:1px solid var(--border);border-radius:6px">' +
        '<div class="text-gray-500" style="padding:12px;font-size:calc(12px * var(--font-scale))">' + t('选择从级别后自动加载字段') + '</div>' +
      '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6;margin-bottom:10px">' + t('推演结果必须显示置信区间；超训练域会以 OOD 警示展示。') + '</div>' +
      // Q1-B：两级绑定不同工艺时，字段口径必须先建映射再解读结果。入口就放在推演按钮旁边，
      // 而不是藏在别的页面——用户是在这里发现"两级不是一个装置"的。
      '<button class="gw-btn-outline" style="margin-bottom:8px" ' + gwAction('scaleup.showFieldMappingModal', 'legacy') + '>' +
        icon('link', { size: 13 }) + ' ' + t('级别间字段映射') + '</button>' +
      (canManage ? '<button id="suRunBtn" class="gw-btn primary" ' + gwAction('scaleup.run') + '>' + icon('play', { size: 14 }) + ' ' + t('开始推演') + '</button>' : '') +
    '</div>' +
    '<div>' +
      '<div class="gw-card data-panel" style="padding:14px;border:1px solid var(--border);margin-bottom:12px">' +
        '<div style="font-weight:700;margin-bottom:8px">' + t('推演族速览') + '</div>' +
        '<div id="scaleupFamilySummaryBox">' + t('加载中…') + '</div>' +
      '</div>' +
      '<div id="scaleupRunsBox">' + t('加载中…') + '</div>' +
    '</div>' +
  '</div>';
  setTimeout(function() {
    scaleupRenderRunsBox(detail.id);
    window.scaleupRenderFamilySummaryBox(detail.id);
    scaleupLoadTargetFields();
  }, 0);
  return html;
}

async function _scaleupLoadFieldsTable(fromLevel, taskId) {
  var box = document.getElementById('suPointTable');
  if (!box || !_scaleupProjectId) return;
  box.innerHTML = '<div class="text-gray-500" style="padding:12px;font-size:calc(12px * var(--font-scale))">' + t('加载中…') + '</div>';
  try {
    var res = await window.api.scaleup.getLevelCurrentValues(_scaleupProjectId, fromLevel, taskId);
    var data = _scaleupUnwrap(res);
    if (!data || !Array.isArray(data.fields) || !data.fields.length) {
      box.innerHTML = '<div style="padding:12px;font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('该级别暂无历史任务数据，可跳过字段直接推演') + '</div>';
      return;
    }
    box.innerHTML = _scaleupRenderTargetTable(data.fields);
  } catch (e) {
    box.innerHTML = '<div style="padding:12px;font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('字段加载失败，可手动输入') + '</div>';
  }
}

// 「从级别」变化时的总入口：先刷新基准任务下拉，再按当前选中任务加载工况字段表
window.scaleupLoadTargetFields = async function() {
  var fromSel = document.getElementById('suFrom');
  if (!fromSel) return;
  var fromLevel = fromSel.value;
  await window.scaleupLoadBasisTasks(fromLevel);
  var taskSel = document.getElementById('suBasisTask');
  var taskId = (taskSel && taskSel.value) ? parseInt(taskSel.value, 10) : NaN;
  await _scaleupLoadFieldsTable(fromLevel, isFinite(taskId) ? taskId : undefined);
};

// 加载「从级别」绑定工艺的最近基准任务列表，人语显示 task_name · 日期，默认选最近一条
window.scaleupLoadBasisTasks = async function(fromLevel) {
  var sel = document.getElementById('suBasisTask');
  if (!sel) return;
  if (!fromLevel) { var fs = document.getElementById('suFrom'); fromLevel = fs ? fs.value : ''; }
  sel.disabled = true;
  sel.innerHTML = '<option value="">' + escapeHtml(t('加载中…')) + '</option>';
  if (!_scaleupProjectId || !fromLevel) return;
  try {
    var res = await window.api.scaleup.listBasisTasks(_scaleupProjectId, fromLevel);
    var tasks = _scaleupUnwrap(res) || [];
    tasks.forEach(function(tsk) { if (tsk && tsk.id != null) _scaleupBasisTasksMap[tsk.id] = tsk; });
    if (!tasks.length) {
      sel.innerHTML = '<option value="">' + escapeHtml(t('该级别暂无任务')) + '</option>';
      sel.disabled = true;
      return;
    }
    sel.innerHTML = tasks.map(function(tsk) {
      var dateStr = formatUtcDate(tsk.created_at).replace(/\s+\d{2}:\d{2}$/, '');
      var name = tsk.task_name || tsk.task_code || ('#' + tsk.id);
      var label = name + (dateStr ? ' · ' + dateStr : '');
      return '<option value="' + escapeHtml(String(tsk.id)) + '">' + escapeHtml(label) + '</option>';
    }).join('');
    sel.disabled = false;
  } catch (e) {
    sel.innerHTML = '<option value="">' + escapeHtml(t('加载失败')) + '</option>';
    sel.disabled = true;
  }
};

// 基准任务下拉变化：仅重载工况字段表，不重新拉任务列表
window.scaleupOnBasisTaskChange = async function() {
  var fromSel = document.getElementById('suFrom');
  var taskSel = document.getElementById('suBasisTask');
  if (!fromSel || !taskSel) return;
  var taskId = taskSel.value ? parseInt(taskSel.value, 10) : NaN;
  await _scaleupLoadFieldsTable(fromSel.value, isFinite(taskId) ? taskId : undefined);
};

function _scaleupRenderTargetTable(fields) {
  return '<table style="width:100%;border-collapse:collapse;font-size:calc(11px * var(--font-scale))">' +
    '<thead><tr style="background:var(--surface-hover)">' +
      '<th style="padding:6px 8px;text-align:left;font-weight:600;white-space:nowrap">' + t('字段') + '</th>' +
      '<th style="padding:6px 8px;text-align:right;font-weight:600;white-space:nowrap">' + t('当前值') + '</th>' +
      '<th style="padding:6px 8px;text-align:center;font-weight:600;white-space:nowrap">' + t('推演值') + '</th>' +
      '<th style="padding:6px 8px;text-align:left;font-weight:600;white-space:nowrap">' + t('单位') + '</th>' +
    '</tr></thead><tbody>' +
    fields.map(function(f) {
      var minMax = '';
      var hasMin = f.min_value !== null && f.min_value !== undefined;
      var hasMax = f.max_value !== null && f.max_value !== undefined;
      if (hasMin || hasMax) {
        minMax = ' <span style="color:var(--text-muted)">(' + (hasMin ? escapeHtml(String(f.min_value)) : '') + '~' + (hasMax ? escapeHtml(String(f.max_value)) : '') + ')</span>';
      }
      return '<tr style="border-top:1px solid var(--border)">' +
        '<td style="padding:5px 8px;white-space:nowrap">' + escapeHtml(f.field_name || f.field_code) + minMax + '</td>' +
        '<td style="padding:5px 8px;text-align:right;color:var(--text-muted)" class="mono-num" data-current="' + escapeHtml(String(f.value != null ? f.value : '')) + '">' + (f.value != null ? escapeHtml(String(f.value)) : '-') + '</td>' +
        '<td style="padding:3px 6px">' +
          '<input type="number" class="form-input" data-fc="' + escapeHtml(f.field_code) + '"' +
            (hasMin ? ' min="' + escapeHtml(String(f.min_value)) + '"' : '') +
            (hasMax ? ' max="' + escapeHtml(String(f.max_value)) + '"' : '') +
            ' style="width:90px;padding:3px 6px">' +
        '</td>' +
        '<td style="padding:5px 8px;color:var(--text-muted)">' + escapeHtml(f.unit || '') + '</td>' +
      '</tr>';
    }).join('') +
  '</tbody></table>';
}

window.scaleupFillCurrentValues = function() {
  var box = document.getElementById('suPointTable');
  if (!box) return;
  box.querySelectorAll('td[data-current]').forEach(function(td) {
    var cur = td.getAttribute('data-current');
    var row = td.parentElement;
    var input = row ? row.querySelector('input[data-fc]') : null;
    if (input && cur !== '') input.value = cur;
  });
};

async function _scaleupHistory(projectId, current) {
  var runs = null, summaryData = null;
  try {
    await window.gwFieldLabelInit();
    if (!current()) return;
    var results = await Promise.all([
      window.api.scaleup.listRuns(projectId),
      window.api.scaleup.projectSummary(projectId)
    ]);
    if (!current()) return;
    runs = _scaleupReadData(results[0]);
    summaryData = _scaleupReadData(results[1]);
  } catch (_) { /* 失败不能伪装为空记录 */ }
  if (!current()) return;
  if (!Array.isArray(runs) || !runs.every(function(r) {
    return r && Number.isSafeInteger(r.id) && r.id > 0 && r.project_id === projectId;
  }) || !summaryData || !summaryData.project || summaryData.project.id !== projectId) {
    return null;
  }
  return {runs:runs, summary:summaryData};
}

window.scaleupRenderRunsBox = async function(projectId) {
  var box = document.getElementById('scaleupRunsBox');
  if (!box || projectId !== _scaleupProjectId) return;
  var current = _scaleupViewRead(box, projectId);
  box.innerHTML = escapeHtml(t('加载中…'));
  var read = await _scaleupHistory(projectId, current);
  if (!current()) return;
  if (!read) {
    box.innerHTML = _scaleupReadError(t('读取失败'), 'scaleup.retryRuns', projectId);
    return;
  }
  var canManage = !_scaleupArchived() && (!window.isOperatorRole || !window.isOperatorRole());
  var runs = read.runs, pi = read.summary.pi_similarity;
  runs.forEach(function(r) { if (r && r.id != null) _scaleupRunsCache[r.id] = r; });
  var piBanner = '';
  if (pi && pi.conclusion !== 'pass') {
    var bannerCls = pi.conclusion === 'warn' ? 'warning' : '';
    var bannerMsg = pi.conclusion === 'warn'
      ? t('π 准数相似性告警：{n} 个量纲违例，建议切换到"π 相似"标签查看详情', { n: escapeHtml(String(pi.violated_count || 0)) })
      : t('π 准数数据不足，无法判断相似性');
    piBanner = '<div class="gw-tag ' + bannerCls + '" style="display:block;padding:8px 12px;margin-bottom:10px;border-radius:6px">' +
      window.icon('triangle-alert', { size: 14 }) + ' ' + bannerMsg + '</div>';
  }
  if (!runs.length) {
    box.innerHTML = piBanner + '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'activity', title: t('暂无推演记录') }) + '</div>';
    return;
  }
  // U7：族下钻——点击推演族速览中的某行后，本列表只展示该族（级别对 + 族标签）的推演记录。
  if (_scaleupFamilyRunFilter) {
    var fFrom = _scaleupFamilyRunFilter.from_level, fTo = _scaleupFamilyRunFilter.to_level, fTag = _scaleupFamilyRunFilter.family_tag || '';
    runs = runs.filter(function(r) { return r.from_level === fFrom && r.to_level === fTo && (r.family_tag || '') === fTag; });
    var filterLabel = t('族过滤：{from} → {to}', { from: t(_scaleupLevelLabel(fFrom)), to: t(_scaleupLevelLabel(fTo)) }) + (fTag ? ' · ' + escapeHtml(fTag) : '');
    piBanner += '<div class="gw-tag tag-success" style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;margin-bottom:10px;border-radius:6px">' +
      escapeHtml(filterLabel) + '<button class="gw-btn-outline" style="padding:0 6px;font-size:calc(10px * var(--font-scale))" ' + gwAction('scaleup.familyRowClear') + '>✕ ' + t('清除') + '</button></div>';
  }
  if (!runs.length) {
    box.innerHTML = piBanner + '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'activity', title: t('该族筛选下暂无推演记录') }) + '</div>';
    return;
  }
  box.innerHTML = piBanner + runs.map(function(run) {
    var pred = {};
    try { pred = run.predict_json ? JSON.parse(run.predict_json) : {}; } catch (e) { pred = {}; }
    var actualObj = {};
    try { actualObj = run.actual_json ? JSON.parse(run.actual_json) : {}; } catch (e) { actualObj = {}; }
    var mechanism = [];
    try { mechanism = run.mechanism_json ? JSON.parse(run.mechanism_json) : []; } catch (e) { mechanism = []; }
    var hasActual = Object.keys(actualObj).length > 0;
    var cards = Object.keys(pred).map(function(fc) {
      var p = pred[fc] || {};
      var a = actualObj[fc];
      var actualHtml = '';
      if (a && a.value != null) {
        var ciLow = gwParseNum(p.ci_low), ciHigh = gwParseNum(p.ci_high), av = gwParseNum(a.value);
        var hit = (ciLow !== null && ciHigh !== null && av !== null) ? (av >= ciLow && av <= ciHigh) : null;
        var tagCls = hit === true ? 'tag-success' : (hit === false ? 'tag-danger' : '');
        actualHtml = '<div style="margin-top:4px"><span class="gw-tag ' + tagCls + '">' + t('实测') + ' ' + escapeHtml(String(a.value)) + '</span></div>';
      }
      return '<div class="detail-item"><div class="label" title="' + escapeHtml(fc) + '">' + escapeHtml(window.gwFieldLabel(fc)) + '</div><div class="value mono-num">' +
        escapeHtml(String(p.mean)) + ' ± [' + escapeHtml(String(p.ci_low)) + ', ' + escapeHtml(String(p.ci_high)) + ']' + actualHtml + '</div></div>';
    }).join('');
    var basisTaskTag = '';
    if (run.basis_task_id != null) {
      var bTask = _scaleupBasisTasksMap[run.basis_task_id];
      var bLabel = bTask ? (bTask.task_name || bTask.task_code || ('#' + run.basis_task_id)) : ('#' + run.basis_task_id);
      basisTaskTag = '<span class="gw-tag" title="' + escapeHtml(t('基准任务')) + '">' + escapeHtml(t('基准任务')) + ' ' + escapeHtml(bLabel) + '</span>';
    }
    var modelVerTag = run.model_version ? '<span class="gw-tag">' + escapeHtml(t('模型版本')) + ' ' + escapeHtml(String(run.model_version)) + '</span>' : '';
    var verifiedTag = hasActual
      ? '<span class="gw-tag tag-success">' + t('已回录') + (run.verified_at ? ' ' + escapeHtml(String(run.verified_at).slice(0, 10)) : '') + '</span>'
      : '';
    // D1-UI：推演族标签展示 + 设置入口
    var familyTagTag = run.family_tag ? '<span class="gw-tag tag-success" title="' + escapeHtml(t('推演族标签')) + '">' + escapeHtml(t('族：')) + escapeHtml(String(run.family_tag)) + '</span>' : '';
    var familyTagBtn = canManage
      ? '<button class="gw-btn-outline" style="font-size:calc(11px * var(--font-scale))" ' + gwAction('scaleup.showFamilyTagModal', run.id) + '>' + icon('edit', { size: 12 }) + ' ' + t('设置族标签') + '</button>'
      : '';
    var ciExtraParts = [];
    if (run.ci_k_used != null) ciExtraParts.push('k=' + escapeHtml(String(run.ci_k_used)));
    if (run.extrapolation_limit_used != null) ciExtraParts.push(escapeHtml(t('外推上限')) + '=' + escapeHtml(String(run.extrapolation_limit_used)) + '×');
    var ciExtraLine = ciExtraParts.length
      ? '<div class="mono-num text-gray-500" style="font-size:calc(11px * var(--font-scale));margin-top:4px">' + ciExtraParts.join(' · ') + '</div>'
      : '';
    var actualsBtn = (canManage && Object.keys(pred).length)
      ? '<button class="gw-btn-outline" style="font-size:calc(11px * var(--font-scale))" ' + gwAction('scaleup.showActualsModal', run.id) + '>' + icon('check', { size: 12 }) + ' ' + t('回录实测') + '</button>'
      : '';
    var exportReportBtn = Object.keys(pred).length
      ? '<button class="gw-btn-outline" style="font-size:calc(11px * var(--font-scale))" ' + gwAction('scaleup.showExportReportModal', run.id) + '>' + icon('download', { size: 12 }) + ' ' + t('导出报告') + '</button>'
      : '';
    return '<div class="gw-card" style="padding:14px;border:1px solid var(--border);margin-bottom:10px">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;flex-wrap:wrap">' +
        '<b>#' + run.id + '</b><span class="gw-tag">' + escapeHtml(run.from_level + ' → ' + run.to_level) + '</span>' +
        (run.ood ? '<span class="gw-tag tag-danger">' + t('超训练域，仅供参考') + '</span>' : '<span class="gw-tag tag-success">' + t('训练域内') + '</span>') +
        basisTaskTag + modelVerTag + verifiedTag + familyTagTag +
        '<span style="flex:1"></span><span class="mono-num text-gray-500">' + escapeHtml(formatUtcDate(run.created_at)) + '</span>' + familyTagBtn + actualsBtn + exportReportBtn +
      '</div>' +
      ciExtraLine +
      '<div class="detail-grid" style="margin-top:10px">' + (cards || '<div class="text-gray-500">' + t('无预测目标') + '</div>') + '</div>' +
      _scaleupWhatIfMechanismCheckHtml(mechanism) +
      _scaleupCrossScopeHtml(run) +
    '</div>';
  }).join('');
  // Q1：逐条核验跨装置披露的内容哈希。校验由主进程独立复算，前端只呈现结论——
  // 让渲染层自己算等于把"能否发现篡改"交给可被篡改的那一层。
  await window.scaleupStampCrossScopeVerification(runs);
};

window.scaleupStampCrossScopeVerification = async function(runs) {
  for (const run of (runs || [])) {
    if (!run || !run.cross_scope_json) continue;
    var slot = document.getElementById('suScopeHash' + run.id);
    if (!slot) continue;
    var verified = null;
    try {
      var data = _scaleupUnwrap(await window.api.scaleup.crossScope(run.id));
      verified = data && data.verification ? !!data.verification.matches : null;
    } catch (e) { verified = null; }
    if (verified === true) {
      slot.innerHTML = '<span class="gw-tag tag-success" title="' + escapeHtml(t('披露内容哈希校验通过')) + '">' + t('披露可信') + '</span>';
    } else if (verified === false) {
      slot.innerHTML = '<span class="gw-tag tag-danger">' + t('披露内容哈希校验未通过，该段披露可能已被改动') + '</span>';
    } else {
      slot.innerHTML = '<span class="gw-tag tag-draft">' + t('披露校验状态未知') + '</span>';
    }
  }
};

// Q3（V6.0 退役）：放大推演 ↔ 实验记录关联入口已随实验设计中心退役整体移除。

// ── D1-UI：设置推演族标签（下拉选已有 + 可输入新建）──────────────────────────
window.scaleupShowFamilyTagModal = function(runId) {
  var run = _scaleupRunsCache[runId];
  if (!run) { showToast(t('推演记录不存在，请刷新后重试'), 'error'); return; }
  var current = run.family_tag || '';
  var options = window._scaleupFamilyTagOptions || [];
  var body = '<div class="form-group"><label class="form-label">' + t('选择已有标签') + '</label>' +
      '<select class="gw-select" id="suFamilyTagSelect" style="width:100%" ' + gwAction.on('change', 'scaleup.familyTagSelectChange') + '>' +
        '<option value="">' + t('（不选，下方手填新标签）') + '</option>' +
        options.map(function(tag) { return '<option value="' + escapeHtml(tag) + '"' + (tag === current ? ' selected' : '') + '>' + escapeHtml(tag) + '</option>'; }).join('') +
      '</select>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('族标签（可新建，留空则清除标签）') + '</label>' +
      '<input class="form-input" id="suFamilyTagInput" value="' + escapeHtml(current) + '" placeholder="' + t('如 批次甲') + '"></div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('scaleup.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('scaleup.saveFamilyTag', runId) + '>' + t('保存') + '</button>';
  showModal(t('设置推演族标签') + ' #' + runId, body, footer);
};

window.scaleupSaveFamilyTag = async function(runId) {
  var input = document.getElementById('suFamilyTagInput');
  var tag = input ? input.value.trim() : '';
  try {
    var tok = await ensureScaleupToken();
    if (!tok) return;
    var res = await window.api.scaleup.setFamilyTag(runId, tag || null, tok);
    var data = _scaleupUnwrap(res);
    if (!data) { showToast(_scaleupErr(res, t('族标签保存失败')), 'error'); return; }
    closeModal();
    showToast(t('族标签已更新'), 'success');
    scaleupRenderRunsBox(_scaleupProjectId);
    window.scaleupRenderFamilySummaryBox(_scaleupProjectId);
  } catch (e) { showToast(t('保存失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

// ── D1-UI / U7：项目族汇总小面板（消费 familySummary，按当前项目过滤）──────
// U7 三处修复：① 补级别对 + 族标签筛选下拉（族标签复用已缓存的 window._scaleupFamilyTagOptions，
// 此前该缓存写了从未读）；② 族行可点击、下方推演记录列表按该族过滤（下钻）；
// ③ 空态区分"项目内 0 条推演"与"有推演但同级别对不足 2 条聚合门槛"，并给「开始推演」入口。
window.scaleupRenderFamilySummaryBox = async function(projectId) {
  var box = document.getElementById('scaleupFamilySummaryBox');
  if (!box) return;
  var familiesRaw = [];
  var totalRunCount = 0;
  try {
    var results = await Promise.all([
      window.api.scaleup.familySummary(projectId),
      window.api.scaleup.listRuns(projectId)
    ]);
    familiesRaw = _scaleupUnwrap(results[0]) || [];
    totalRunCount = (_scaleupUnwrap(results[1]) || []).length;
  } catch (e) { familiesRaw = []; }
  try { window._scaleupFamilyTagOptions = _scaleupUnwrap(await window.api.scaleup.listFamilyTags(projectId)) || []; } catch (e) { window._scaleupFamilyTagOptions = []; }

  if (!familiesRaw.length) {
    var emptyDesc = totalRunCount === 0
      ? t('该项目尚无任何推演记录，请先在左侧向导发起一次放大推演。')
      : t('已有 {n} 条推演记录，但暂无同一级别对达到聚合所需的至少 2 条；再补充一次同级别对推演即可聚合展示。', { n: totalRunCount });
    box.innerHTML = gwEmpty({
      icon: 'activity',
      title: totalRunCount === 0 ? t('暂无推演记录') : t('暂无可聚合的推演族'),
      desc: emptyDesc,
      action: '<button class="gw-btn primary" ' + gwAction('scaleup.focusRunWizard') + '>' + t('开始推演') + '</button>'
    });
    return;
  }

  // 级别对候选来自未筛选的全量族列表，保证筛选后下拉选项不随结果收缩而消失。
  var levelPairs = [];
  var seenLevel = {};
  familiesRaw.forEach(function(f) {
    var key = String(f.from_level) + '|' + String(f.to_level);
    if (!seenLevel[key]) { seenLevel[key] = true; levelPairs.push({ key: key, from: f.from_level, to: f.to_level }); }
  });
  var tagOptions = window._scaleupFamilyTagOptions || [];

  var families = familiesRaw.filter(function(f) {
    if (_scaleupFamilyFilterLevel && (String(f.from_level) + '|' + String(f.to_level)) !== _scaleupFamilyFilterLevel) return false;
    if (_scaleupFamilyFilterTag && String(f.family_tag || '') !== _scaleupFamilyFilterTag) return false;
    return true;
  });

  var filterHtml = '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px">' +
    '<select class="gw-select" style="width:160px;height:30px;font-size:calc(11px * var(--font-scale))" ' + gwAction.on('change', 'scaleup.familyFilterLevel') + ' title="' + escapeHtml(t('按级别对筛选推演族')) + '">' +
      '<option value="">' + escapeHtml(t('全部级别对')) + '</option>' +
      levelPairs.map(function(p) { return '<option value="' + escapeHtml(p.key) + '"' + (p.key === _scaleupFamilyFilterLevel ? ' selected' : '') + '>' + escapeHtml(t(_scaleupLevelLabel(p.from)) + ' → ' + t(_scaleupLevelLabel(p.to))) + '</option>'; }).join('') +
    '</select>' +
    '<select class="gw-select" style="width:160px;height:30px;font-size:calc(11px * var(--font-scale))" ' + gwAction.on('change', 'scaleup.familyFilterTag') + ' title="' + escapeHtml(t('按族标签筛选推演族')) + '">' +
      '<option value="">' + escapeHtml(t('全部族标签')) + '</option>' +
      tagOptions.map(function(tag) { return '<option value="' + escapeHtml(tag) + '"' + (tag === _scaleupFamilyFilterTag ? ' selected' : '') + '>' + escapeHtml(tag) + '</option>'; }).join('') +
    '</select>' +
    (_scaleupFamilyRunFilter ? '<span class="gw-tag tag-success">' + escapeHtml(t('已按族过滤推演记录')) + ' <button class="gw-btn-outline" style="margin-left:4px;padding:0 6px;font-size:calc(10px * var(--font-scale))" ' + gwAction('scaleup.familyRowClear') + '>✕</button></span>' : '') +
  '</div>';

  if (!families.length) {
    box.innerHTML = filterHtml + gwEmpty({ icon: 'activity', title: t('筛选条件下暂无推演族'), desc: t('调整级别对或族标签筛选试试。') });
    return;
  }

  var totalPages = Math.max(1, Math.ceil(families.length / _scaleupFamilyPageSize));
  if (_scaleupFamilyPage > totalPages) _scaleupFamilyPage = totalPages;
  var start = (_scaleupFamilyPage - 1) * _scaleupFamilyPageSize;
  var pageFamilies = families.slice(start, start + _scaleupFamilyPageSize);
  box.innerHTML = filterHtml + '<div style="display:flex;flex-direction:column;gap:6px">' + pageFamilies.map(function(f) {
    var tagChip = f.family_tag ? '<span class="gw-tag tag-success">' + escapeHtml(String(f.family_tag)) + '</span>' : '<span class="gw-tag">' + t('未标记') + '</span>';
    var ratioText = (f.ci_width_ratio == null) ? t('未收窄') : (Math.round((1 - f.ci_width_ratio) * 100)) + '%';
    var top1 = (f.deviation_top3 && f.deviation_top3[0]) ? f.deviation_top3[0] : null;
    var devText = top1 ? escapeHtml(String(top1.field_name)) + ' ' + (top1.deviation_rate * 100).toFixed(1) + '%' : t('未回录');
    var isActive = !!(_scaleupFamilyRunFilter && _scaleupFamilyRunFilter.from_level === f.from_level && _scaleupFamilyRunFilter.to_level === f.to_level && (_scaleupFamilyRunFilter.family_tag || '') === (f.family_tag || ''));
    // U7：族行可点击、下方推演记录按该族过滤（下钻）；ps-step-card 复用导入流水线卡片的 hover/focus 样式。
    return '<div class="gw-card ps-step-card" tabindex="0" role="button" aria-pressed="' + (isActive ? 'true' : 'false') + '" ' +
      'style="padding:10px 12px;border:1px solid ' + (isActive ? 'var(--accent)' : 'var(--border)') + ';display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:calc(12px * var(--font-scale));cursor:pointer" ' +
      gwAction('scaleup.familyRowClick', f.from_level, f.to_level, f.family_tag || '') + '>' +
      '<span class="gw-tag">' + escapeHtml(String(f.from_level) + ' → ' + String(f.to_level)) + '</span>' +
      tagChip +
      '<span style="color:var(--text-muted)">' + t('推演次数') + ' ' + fmtInt(f.run_count) + '</span>' +
      '<span style="color:var(--text-muted)">' + t('CI 收窄') + ' ' + ratioText + '</span>' +
      '<span style="color:var(--text-muted)">' + t('最近偏差') + ' ' + devText + '</span>' +
    '</div>';
  }).join('') + '</div>' +
    '<div class="pagination" style="display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-top:10px">' +
      '<span class="text-sm text-gray-400">' + t('第 {p} / {n} 页', { p: _scaleupFamilyPage, n: totalPages }) + '</span>' +
      '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_scaleupFamilyPage <= 1 ? 'disabled' : gwAction('scaleup.familyPrev')) + '>' + t('上一页') + '</button>' +
      '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_scaleupFamilyPage >= totalPages ? 'disabled' : gwAction('scaleup.familyNext')) + '>' + t('下一页') + '</button>' +
      '<select class="gw-select" style="width:92px;height:30px;font-size:calc(11px * var(--font-scale))" ' + gwAction.on('change', 'scaleup.familyPageSize') + '>' +
        [5, 10, 20].map(function(n) { return '<option value="' + n + '"' + (_scaleupFamilyPageSize === n ? ' selected' : '') + '>' + t('{n} 条/页', { n: n }) + '</option>'; }).join('') +
      '</select>' +
    '</div>';
};

// ── T2：回录实测值弹窗（结构化行编辑，禁裸 JSON）─────────────────────────────
window.scaleupShowActualsModal = function(runId) {
  var run = _scaleupRunsCache[runId];
  if (!run) { showToast(t('推演记录不存在，请刷新后重试'), 'error'); return; }
  var pred = {};
  try { pred = run.predict_json ? JSON.parse(run.predict_json) : {}; } catch (e) { pred = {}; }
  var actual = {};
  try { actual = run.actual_json ? JSON.parse(run.actual_json) : {}; } catch (e) { actual = {}; }
  var fcs = Object.keys(pred);
  if (!fcs.length) { showToast(t('该推演记录无预测目标，无法回录实测'), 'error'); return; }
  var rows = fcs.map(function(fc) {
    var p = pred[fc] || {};
    var a = actual[fc] || {};
    var valAttr = (a.value != null) ? ' value="' + escapeHtml(String(a.value)) + '"' : '';
    var dateAttr = a.measured_at ? ' value="' + escapeHtml(String(a.measured_at).slice(0, 10)) + '"' : '';
    return '<tr>' +
      '<td title="' + escapeHtml(fc) + '">' + escapeHtml(window.gwFieldLabel(fc)) + '</td>' +
      '<td class="mono-num text-gray-500">' + escapeHtml(String(p.mean)) + ' ± [' + escapeHtml(String(p.ci_low)) + ', ' + escapeHtml(String(p.ci_high)) + ']</td>' +
      '<td><input type="number" class="form-input su-actual-val" data-fc="' + escapeHtml(fc) + '" step="any"' + valAttr + ' style="width:110px"></td>' +
      '<td><input type="date" class="form-input su-actual-date" data-fc="' + escapeHtml(fc) + '"' + dateAttr + ' style="width:140px"></td>' +
    '</tr>';
  }).join('');
  var body = '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap">' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('填写实测值后保存，将与预测区间比对判定命中率') + '</div>' +
      '<button class="gw-btn-outline" id="suActualsFillBtn" ' + gwAction('scaleup.fillActualCandidates', runId) + '>' + icon('download', { size: 12 }) + ' ' + t('从任务带入') + '</button>' +
    '</div>' +
    '<div class="gw-card" style="padding:0;border:1px solid var(--border);overflow:auto;max-height:360px">' +
      '<table class="data-table" style="width:100%"><thead><tr>' +
        '<th>' + t('目标字段') + '</th><th class="col-num">' + t('预测均值±CI') + '</th><th>' + t('实测值') + '</th><th>' + t('测定日期') + '</th>' +
      '</tr></thead><tbody id="suActualsBody">' + rows + '</tbody></table>' +
    '</div><div class="form-group" style="margin-top:10px"><label class="form-label">' + t('回录来源') + '</label><select id="suActualSource" class="gw-select"><option value="manual_entry">' + t('手工录入') + '</option></select><textarea id="suActualReason" class="form-textarea" placeholder="' + escapeHtml(t('手工录入原因（必填）')) + '"></textarea></div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('scaleup.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" id="suActualsSaveBtn" ' + gwAction('scaleup.saveActuals', runId) + '>' + t('保存') + '</button>';
  showModal(t('回录实测值') + ' #' + runId, body, footer);
};

window.scaleupFillActualCandidates = async function(runId) {
  var btn = document.getElementById('suActualsFillBtn');
  if (btn) { btn.disabled = true; }
  try {
    var res = await window.api.scaleup.getActualCandidates(runId);
    var data = _scaleupUnwrap(res);
    if (!data) { showToast(_scaleupErr(res, t('候选实测值获取失败')), 'error'); return; }
    var cands = data.candidates || {};
    var n = 0;
    document.querySelectorAll('#suActualsBody .su-actual-val').forEach(function(inp) {
      var fc = inp.getAttribute('data-fc');
      if (fc && Object.prototype.hasOwnProperty.call(cands, fc)) { inp.value = cands[fc]; n++; }
    });
    var taskLabel = data.task ? (data.task.task_name || data.task.task_code || ('#' + data.task.id)) : '';
    showToast(n ? t('已从任务「{name}」带入 {n} 个候选值', { name: taskLabel, n: n }) : t('该任务无可带入候选值'), n ? 'success' : 'info');
  } catch (e) {
    showToast(t('候选实测值获取失败'), 'error');
  } finally {
    if (btn) { btn.disabled = false; }
  }
};

window.scaleupSaveActuals = async function(runId) {
  var actuals = {};
  document.querySelectorAll('#suActualsBody tr').forEach(function(tr) {
    var valInp = tr.querySelector('.su-actual-val');
    var dateInp = tr.querySelector('.su-actual-date');
    if (!valInp) return;
    var fc = valInp.getAttribute('data-fc');
    var raw = valInp.value;
    if (!fc || raw === '' || raw == null) return;
    var n = parseFloat(String(raw));
    if (!isFinite(n)) return;
    var entry = { value: n };
    if (dateInp && dateInp.value) entry.measured_at = dateInp.value;
    entry.source_type = (document.getElementById('suActualSource') || {}).value || 'manual_entry';
    entry.source_reason = (document.getElementById('suActualReason') || {}).value || '';
    actuals[fc] = entry;
  });
  if (!Object.keys(actuals).length) { showToast(t('请至少填写 1 个目标的实测值'), 'error'); return; }
  var btn = document.getElementById('suActualsSaveBtn');
  if (btn) { btn.disabled = true; btn.textContent = t('保存中…'); }
  try {
    var tok = await ensureScaleupToken();
    if (!tok) return;
    var res = await window.api.scaleup.recordActuals({ run_id: runId, actuals: actuals }, tok);
    var data = _scaleupUnwrap(res);
    if (!data) { showToast(_scaleupErr(res, t('实测回录失败')), 'error'); return; }
    closeModal();
    showToast(t('实测回录成功'), 'success');
    scaleupRenderRunsBox(_scaleupProjectId);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = t('保存'); }
  }
};

// ── T4：放大可行性报告导出（复用通用 PDF/Word 导出通道）────────────────────
window.scaleupShowExportReportModal = function(runId) {
  var body = '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin-bottom:12px">' +
      // 经济下线时报告后端已不出「经济估算」章（scaleup-service isEconomicsEnabled），说明文案同口径
      ((typeof window.moduleEnabled !== 'function' || window.moduleEnabled('economics'))
        ? t('报告包含基本信息、预测结果、设备风险、经济性估算、π 相似性、实测对比与结论七个章节，选择导出格式')
        : t('报告包含基本信息、预测结果、设备风险、π 相似性、实测对比与结论六个章节，选择导出格式')) +
    '</div>' +
    '<div style="display:flex;gap:10px">' +
      '<button class="btn btn-outline" id="suExportPdfBtn" ' + gwAction('scaleup.exportFeasibilityReport', runId, 'pdf') + '>' + icon('file', { size: 14 }) + ' ' + t('导出 PDF') + '</button>' +
      '<button class="btn btn-outline" id="suExportDocBtn" ' + gwAction('scaleup.exportFeasibilityReport', runId, 'doc') + '>' + icon('edit', { size: 14 }) + ' ' + t('导出 Word') + '</button>' +
    '</div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('scaleup.closeModal') + '>' + t('取消') + '</button>';
  showModal(t('导出放大可行性报告') + ' #' + runId, body, footer);
};

window.scaleupExportFeasibilityReport = async function(runId, kind) {
  var btnId = kind === 'pdf' ? 'suExportPdfBtn' : 'suExportDocBtn';
  var btn = document.getElementById(btnId);
  var idleHtml = kind === 'pdf' ? (icon('file', { size: 14 }) + ' ' + t('导出 PDF')) : (icon('edit', { size: 14 }) + ' ' + t('导出 Word'));
  if (btn) { btn.disabled = true; btn.innerHTML = t('导出中…'); }
  try {
    var res = await window.api.scaleup.exportFeasibilityReport(runId);
    var data = _scaleupUnwrap(res);
    if (!data) { showToast(_scaleupErr(res, t('报告生成失败')), 'error'); return; }
    var fileName = data.file_name || ('scaleup-feasibility-' + runId);
    var out = kind === 'pdf'
      ? await window.api.report.exportPdf(data.html, fileName)
      : await window.api.report.exportDoc(data.html, fileName);
    if (out && out.ok) {
      closeModal();
      showToast((kind === 'pdf' ? t('PDF 已保存至：') : t('Word 文档已保存至：')) + out.filePath, 'success');
    } else if (out && !out.canceled) {
      showToast(_scaleupErr(out, t('导出失败')), 'error');
    }
  } catch (e) {
    showToast(t('导出失败：') + gwApiErr(e, t('未知错误')), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = idleHtml; }
  }
};

function _scaleupStatusTag(status) {
  var map = { added: { cls: 'success', label: t('新增') }, removed: { cls: 'danger', label: t('缺失') }, changed: { cls: 'warning', label: t('变化') } };
  var m = map[status] || { cls: '', label: status };
  return '<span class="gw-tag ' + escapeHtml(m.cls) + '">' + escapeHtml(m.label) + '</span>';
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
      return '<option value="' + escapeHtml(lv.key) + '"' + (sel === lv.key ? ' selected' : '') + '>' + t(lv.label) + '</option>';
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
      '<button id="suDiffBtn" class="gw-btn primary" ' + gwAction('scaleup.runDiff') + '>' + icon('git-compare', { size: 14 }) + ' ' + t('对比拓扑') + '</button>' +
    '</div>' +
    '<div id="scaleupTopoBox">' + result + '</div>' +
  '</div>';
}

window.scaleupRenderTopoResult = function(data) {
  var s = data.summary || {};
  var warnings = window.gwSvcMsgList(data.warning_items, data.warnings || []).map(function(w) {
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
  var svgHtml = _scaleupTopoSvg(data);

  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
    '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px">' +
      '<div style="font-weight:800">' + escapeHtml(t(_scaleupLevelLabel(data.level_a)) + ' → ' + t(_scaleupLevelLabel(data.level_b))) + '</div>' +
      '<span class="gw-tag">' + t('节点') + ' +' + (s.node_added || 0) + ' / -' + (s.node_removed || 0) + ' / ~' + (s.node_changed || 0) + '</span>' +
      '<span class="gw-tag">' + t('管线') + ' +' + (s.edge_added || 0) + ' / -' + (s.edge_removed || 0) + ' / ~' + (s.edge_changed || 0) + '</span>' +
    '</div>' +
    (warnings ? '<div style="margin-bottom:12px">' + warnings + '</div>' : '') +
    svgHtml +
    (noDiff ? '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('两级拓扑一致（在位号可对比范围内）') + '</div>' :
      ('<div style="font-weight:700;margin:8px 0">' + t('节点差异') + '</div>' +
        (nodeRows || '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('无节点差异') + '</div>') +
      '<div style="font-weight:700;margin:12px 0 4px">' + t('管线差异') + '</div>' +
        (edgeRows || '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('无管线差异') + '</div>'))) +
  '</div>';
};

function _scaleupTopoSvg(data) {
  var allNodes = data.__allNodes || [];
  if (!allNodes.length) return '';
  var pcA = data.process_a || '';
  var pcB = data.process_b || '';
  if (!pcA && !pcB) return '';

  // 过滤出两个工艺的节点（含 node_code）
  var nodesA = allNodes.filter(function(n) { return n.process_code === pcA && n.node_code; });
  var nodesB = allNodes.filter(function(n) { return n.process_code === pcB && n.node_code; });
  var allPosNodes = nodesA.concat(nodesB);
  if (!allPosNodes.length) return '';

  // 构建 diff status map：node_code → 'added'|'removed'|'changed'|null
  var diffMap = {};
  (data.nodes || []).forEach(function(nd) { diffMap[nd.node_code] = nd.status; });

  // SVG 坐标归一化（[0..W] × [0..H]）
  var W = 480, H = 180, PAD = 18, R = 6;
  var xs = allPosNodes.map(function(n) { return parseFloat(String(n.x || 0)); });
  var ys = allPosNodes.map(function(n) { return parseFloat(String(n.y || 0)); });
  var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
  var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
  var rangeX = maxX - minX || 1, rangeY = maxY - minY || 1;
  function mapX(x) { return PAD + (parseFloat(String(x)) - minX) / rangeX * (W - PAD * 2); }
  function mapY(y) { return PAD + (parseFloat(String(y)) - minY) / rangeY * (H - PAD * 2); }

  var colorMap = { added: 'var(--success)', removed: 'var(--danger)', changed: 'var(--warning)' };
  var circles = '';
  var seenCodes = {};

  // 先画 A 节点（较浅）
  nodesA.forEach(function(n) {
    if (seenCodes[n.node_code]) return;
    seenCodes[n.node_code] = 1;
    var st = diffMap[n.node_code];
    var fill = st ? colorMap[st] : 'var(--text-muted)';
    var opacity = st ? '1' : '0.3';
    circles += '<circle cx="' + mapX(n.x).toFixed(1) + '" cy="' + mapY(n.y).toFixed(1) + '" r="' + R + '" fill="' + fill + '" opacity="' + opacity + '">' +
      '<title>' + escapeHtml(n.node_code + (n.display_name ? ' ' + n.display_name : '') + (st ? ' [' + st + ']' : '')) + '</title></circle>';
  });
  // B 节点中仅 added 的（removed 已在 A 中画）
  nodesB.forEach(function(n) {
    if (seenCodes[n.node_code]) return;
    seenCodes[n.node_code] = 1;
    var st = diffMap[n.node_code];
    var fill = st ? colorMap[st] : 'var(--text-muted)';
    var opacity = st ? '1' : '0.3';
    circles += '<circle cx="' + mapX(n.x).toFixed(1) + '" cy="' + mapY(n.y).toFixed(1) + '" r="' + R + '" fill="' + fill + '" opacity="' + opacity + '">' +
      '<title>' + escapeHtml(n.node_code + (n.display_name ? ' ' + n.display_name : '') + (st ? ' [' + st + ']' : '')) + '</title></circle>';
  });

  var legend =
    '<circle cx="8" cy="8" r="5" fill="var(--success)"/><text x="16" y="12" font-size="10" fill="currentColor">' + escapeHtml(t('新增')) + '</text>' +
    '<circle cx="60" cy="8" r="5" fill="var(--danger)"/><text x="68" y="12" font-size="10" fill="currentColor">' + escapeHtml(t('缺失')) + '</text>' +
    '<circle cx="112" cy="8" r="5" fill="var(--warning)"/><text x="120" y="12" font-size="10" fill="currentColor">' + escapeHtml(t('变化')) + '</text>' +
    '<circle cx="160" cy="8" r="5" fill="var(--text-muted)" opacity="0.4"/><text x="168" y="12" font-size="10" fill="currentColor">' + escapeHtml(t('无差异')) + '</text>';

  return '<div style="margin-bottom:12px;overflow-x:auto">' +
    '<svg viewBox="0 -20 ' + W + ' ' + (H + 20) + '" width="100%" style="max-height:220px;border:1px solid var(--border);border-radius:4px;background:var(--bg-secondary)">' +
      '<g transform="translate(0,16)">' + legend + '</g>' +
      '<g transform="translate(0,20)">' + circles + '</g>' +
    '</svg>' +
  '</div>';
}

function _scaleupLevelLabel(key) {
  var lv = SCALEUP_LEVELS.find(function(x) { return x.key === key; });
  return lv ? lv.label : key;
}

window.scaleupRunDiff = async function() {
  var a = (document.getElementById('suDiffA') || {}).value || 'lab';
  var b = (document.getElementById('suDiffB') || {}).value || 'prod';
  if (a === b) { showToast(t('请选择两个不同级别'), 'error'); return; }
  var btn = document.getElementById('suDiffBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = icon('git-compare', { size: 14 }) + ' ' + t('对比中…'); }
  try {
    _scaleupDiffA = a; _scaleupDiffB = b;
    var diffRes = window.api.scaleup.diffTopology(_scaleupProjectId, a, b);
    var nodesRes = window.api.graph.listNodes();
    var results = await Promise.all([diffRes, nodesRes]);
    var data = _scaleupUnwrap(results[0]);
    if (!data) { showToast(_scaleupErr(results[0], t('拓扑对比失败')), 'error'); return; }
    var allNodes = (results[1] && results[1].ok && Array.isArray(results[1].data)) ? results[1].data : [];
    data.__project = _scaleupProjectId;
    data.__allNodes = allNodes;
    _scaleupDiffData = data;
    var box = document.getElementById('scaleupTopoBox');
    if (box) box.innerHTML = scaleupRenderTopoResult(data);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('git-compare', { size: 14 }) + ' ' + t('对比拓扑'); }
  }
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
  if (!box || projectId !== _scaleupProjectId) return;
  var current = _scaleupViewRead(box, projectId);
  box.innerHTML = escapeHtml(t('加载中…'));
  var read = await _scaleupHistory(projectId, current);
  if (!current()) return;
  if (!read) {
    box.innerHTML = _scaleupReadError(t('读取失败'), 'scaleup.retryRisk', projectId);
    return;
  }
  canManage = canManage && !_scaleupArchived() && (!window.isOperatorRole || !window.isOperatorRole());
  var runs = read.runs, th = _scaleupRiskThresholds(read.summary);
  if (!runs.length) {
    box.innerHTML = '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'shield-alert', title: t('暂无可评估推演记录'), desc: t('先在推演记录中完成一次放大推演') }) + '</div>';
    return;
  }
  if (!_scaleupRiskRunId || !runs.some(function(r) { return String(r.id) === String(_scaleupRiskRunId); })) _scaleupRiskRunId = runs[0].id;
  var selectedRun = runs.find(function(r) { return String(r.id) === String(_scaleupRiskRunId); }) || runs[0];
  var risk = null;
  try { risk = selectedRun.risk_json ? JSON.parse(selectedRun.risk_json) : null; } catch (e) { risk = null; }
  if (selectedRun.risk_json && (!risk || risk.run_id !== selectedRun.id || String(risk.project_id) !== String(projectId))) {
    box.innerHTML = _scaleupReadError(t('读取失败'), 'scaleup.retryRisk', projectId);
    return;
  }
  var point = {};
  try { point = selectedRun.operating_point_json ? JSON.parse(selectedRun.operating_point_json) : {}; } catch (e) { point = {}; }
  var pointFields = Object.keys(point);
  var predForRelay = {};
  try { predForRelay = selectedRun.predict_json ? JSON.parse(selectedRun.predict_json) : {}; } catch (e) { predForRelay = {}; }

  var runOptions = runs.map(function(r) {
    var text = '#' + r.id + ' · ' + r.from_level + ' → ' + r.to_level + ' · ' + formatUtcDate(r.created_at);
    return '<option value="' + r.id + '"' + (String(r.id) === String(selectedRun.id) ? ' selected' : '') + '>' + escapeHtml(text) + '</option>';
  }).join('');

  var sensBox = pointFields.length
    ? pointFields.map(function(fc) {
        return '<label style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale))">' +
          '<input type="checkbox" class="su-sens-fc" value="' + escapeHtml(fc) + '"> ' +
          '<span title="' + escapeHtml(fc) + '">' + escapeHtml(window.gwFieldLabel(fc)) + '</span></label>';
      }).join('')
    : '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('该推演无工况点字段，无法做敏感度') + '</div>';

  box.innerHTML = '<div style="display:grid;grid-template-columns:380px 1fr;gap:12px">' +
    '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
      '<div style="font-weight:700;margin-bottom:10px">' + t('放大风险量化评估') + '</div>' +
      '<div class="form-group"><label class="form-label">' + t('推演记录') + '</label><select id="suRiskRun" class="gw-select" style="width:100%" ' + gwAction.on('change', 'scaleup.selectRiskRun') + '>' + runOptions + '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('参数敏感度') + '</label>' +
        '<select id="suSensMethod" class="gw-select" style="width:100%" ' + gwAction.on('change', 'scaleup.updateSensHint') + '>' +
          '<option value="morris" selected>' + escapeHtml(t('最大摆幅')) + ' (±5%, ≤20)' + '</option>' +
          '<option value="sobol">' + escapeHtml(t('Sobol 一阶（≤4 字段）')) + '</option>' +
        '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('参数敏感度字段（勾选 ≤20，需 ML 在线）') + '</label>' +
        '<div id="suSensFcBox" style="max-height:150px;overflow:auto;border:1px solid var(--border);border-radius:6px;padding:8px;display:flex;flex-direction:column;gap:6px">' + sensBox + '</div>' +
        '<div id="suSensHint" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:4px">' + _scaleupSensHintText(0) + '</div></div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6;margin-bottom:10px">' + t('风险筛查指数是未校准的启发式指标，不是失败概率；设备越限为筛查提示，均非确定判定；请结合物理复核。') + '</div>' +
      (canManage ? '<button id="suAssessRiskBtn" class="gw-btn primary" ' + gwAction('scaleup.assessRisk') + '>' + icon('shield-alert', { size: 14 }) + ' ' + t('评估风险') + '</button>' : '') +
    '</div>' +
    '<div>' + (risk ? scaleupRenderRiskResult(risk, [], th, { canManage: canManage, fromLevel: selectedRun.from_level, objective: Object.keys(predForRelay)[0] || null }) : '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'activity', title: t('暂无风险评估'), desc: t('选择推演记录并点击评估风险') }) + '</div>') + '</div>' +
  '</div>';
  var sensFcBox = document.getElementById('suSensFcBox');
  if (sensFcBox) sensFcBox.addEventListener('change', function(e) {
    if (e.target && e.target.classList && e.target.classList.contains('su-sens-fc')) scaleupUpdateSensHint();
  });
};

function _scaleupSensHintText(checkedCount, method) {
  if (method === 'sobol') {
    if (checkedCount < 1) return t('Sobol 一阶法需勾选 1–4 个字段');
    if (checkedCount > 4) return t('Sobol 一阶法字段过多（>4），请改用 Morris 法或减少字段');
    // Saltelli 总调用 = N×(k+2)，N 由后端按 ≤300 预算反推
    var calls = Math.floor(300 / (checkedCount + 2)) * (checkedCount + 2);
    return t('Sobol 预计约 {n} 次 ML 调用（Saltelli N×(k+2)，硬上限 300）', { n: calls });
  }
  return t('预计 {n} 次 ML 调用', { n: checkedCount ? checkedCount * 2 + 1 : 0 });
}

window.scaleupUpdateSensHint = function() {
  var hint = document.getElementById('suSensHint');
  if (!hint) return;
  var checked = document.querySelectorAll('.su-sens-fc:checked').length;
  var method = (document.getElementById('suSensMethod') || {}).value || 'morris';
  hint.textContent = _scaleupSensHintText(checked, method);
};

function _scaleupFpGauge(fp, th) {
  var pct = isFinite(fp) ? Math.max(0, Math.min(1, fp)) : 0;
  var r = 40, arc = Math.PI * r;
  var filled = arc * pct;
  var level = _scaleupFpLevel(fp, th);
  var color = level === 'hold' ? 'var(--danger)' : level === 'caution' ? 'var(--warning)' : 'var(--success)';
  return '<svg width="120" height="70" viewBox="0 0 120 70" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M20,55 A40,40 0 0,1 100,55" stroke="var(--surface-hover)" stroke-width="8" stroke-linecap="round" fill="none"/>' +
    '<path d="M20,55 A40,40 0 0,1 100,55" stroke="' + color + '" stroke-width="8" stroke-linecap="round" fill="none"' +
      ' stroke-dasharray="' + filled.toFixed(1) + ' ' + arc.toFixed(1) + '"/>' +
    '<text x="60" y="50" text-anchor="middle" font-size="14" font-weight="700" fill="currentColor">' + pct.toFixed(2) + '</text>' +
    '<text x="60" y="65" text-anchor="middle" font-size="9" fill="var(--text-muted)">' + escapeHtml(t('风险筛查指数')) + '</text>' +
  '</svg>';
}

// T5：敏感度 Top≤5 字段（Morris 优先按 mu_star 降序，否则 1D sensitivity 按 rank 升序），去重取 field_code。
function _scaleupRelayFactors(top3, risk) {
  var arr = [];
  if (Array.isArray(top3) && top3.length) {
    arr = top3.slice().sort(function(a, b) { return (gwParseNum(b.mu_star) || 0) - (gwParseNum(a.mu_star) || 0); });
  } else if (risk && Array.isArray(risk.sensitivity) && risk.sensitivity.length) {
    arr = risk.sensitivity.slice().sort(function(a, b) { return (gwParseNum(a.rank) || 999) - (gwParseNum(b.rank) || 999); });
  }
  var codes = [];
  arr.forEach(function(s) {
    var fc = s && s.field_code;
    if (fc && codes.indexOf(fc) < 0) codes.push(fc);
  });
  return codes.slice(0, 5);
}

window.scaleupRenderRiskResult = function(risk, morrisTop3, th, opts) {
  opts = opts || {};
  var fp = parseFloat(String(risk.risk_screening_index != null ? risk.risk_screening_index : risk.failure_probability));
  var fpValid = isFinite(fp);
  var basis = (risk.risk_basis || risk.failure_basis || []).map(function(b) { return escapeHtml(b); }).join(' · ');
  // 现有项目摘要和风险记录均无合格模型的 Morris 证据，不能凭同号的 μ* 或一维摆幅认定。

  // 目标越界风险表
  var boundaryRows = (risk.target_boundary_risks || []).map(function(r) {
    var ciBadge = window.renderCIBadge ? window.renderCIBadge(r.mean, r.ci_low, r.ci_high, { decimals: 4 }) :
      ('<span class="mono-num">' + escapeHtml(String(r.mean)) + '</span>');
    var lim = (r.limit_min == null && r.limit_max == null) ? t('未配置极值')
      : r.limit_min == null ? '≤ ' + escapeHtml(String(r.limit_max))
      : r.limit_max == null ? '≥ ' + escapeHtml(String(r.limit_min))
      : '[' + escapeHtml(String(r.limit_min)) + ', ' + escapeHtml(String(r.limit_max)) + ']';
    return '<tr>' +
      '<td><span title="' + escapeHtml(r.field_code) + '">' + escapeHtml(window.gwFieldLabel(r.field_code)) + '</span></td>' +
      '<td>' + ciBadge + '</td>' +
      '<td class="mono-num">' + lim + '</td>' +
      '<td class="mono-num"><span class="gw-tag ' + (r.tail_prob >= 0.2 ? 'tag-danger' : '') + '">' + _scaleupRiskFmtPct(r.tail_prob) + '</span>' + (r.exceeded ? ' <span class="gw-tag tag-danger">' + t('已越限') + '</span>' : '') + '</td>' +
    '</tr>';
  }).join('');

  // 设备越限交通灯表
  var eqRows = (risk.equipment_risks || []).map(function(f) {
    var isCrit = f.severity === 'critical';
    var noteText = window.getLang && window.getLang() === 'en' && f.note_en ? f.note_en : f.note;
    var lightIcon = isCrit
      ? '<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--danger);margin-right:4px"></span>'
      : '<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--warning);margin-right:4px"></span>';
    return '<div style="display:flex;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid var(--border)">' +
      lightIcon +
      '<span class="gw-tag ' + (isCrit ? 'tag-danger' : 'tag-warning') + '">' + escapeHtml(isCrit ? t('越限') : t('临界')) + '</span>' +
      '<span title="' + escapeHtml(f.field_code) + '">' + escapeHtml(window.gwFieldLabel(f.field_code)) + '</span>' +
      '<span style="flex:1;font-size:calc(12px * var(--font-scale))">' + escapeHtml(noteText) + '</span>' +
    '</div>';
  }).join('');

  // W2：Sobol 一阶指数面板（选 Sobol 且有结果时优先展示，复用条形图样式）
  var sobol = _scaleupSobolResult[parseInt(String(risk.run_id), 10)];
  var sobolHtml = '';
  if (sobol && sobol.method === 'sobol' && sobol.run_id === risk.run_id) {
    if (sobol.available && Array.isArray(sobol.entries) && sobol.entries.length) {
      var maxS1 = 0;
      sobol.entries.forEach(function(e) { var v = gwParseNum(e.s1) || 0; if (v > maxS1) maxS1 = v; });
      if (!maxS1) maxS1 = 1;
      var s1Colors = ['var(--danger)', 'var(--warning)', 'var(--text-muted)'];
      sobolHtml = '<div style="font-weight:700;margin:14px 0 8px">Sobol ' + t('一阶指数') + ' <span class="gw-tag">' + t('全局') + '</span>' +
          (sobol.estimate_noise ? ' <span class="gw-tag tag-warning">' + t('含估计噪声') + '</span>' : '') + '</div>' +
        sobol.entries.slice(0, 4).map(function(e, i) {
          var s1 = gwParseNum(e.s1) || 0;
          var pct = Math.min(100, (s1 / maxS1) * 100);
          return '<div style="margin-bottom:8px">' +
            '<div style="display:flex;justify-content:space-between;font-size:calc(12px * var(--font-scale));margin-bottom:3px">' +
              '<span title="' + escapeHtml(e.field_code || '') + '">' + escapeHtml(window.gwFieldLabel(e.field_code || '')) + '</span>' +
              '<span class="mono-num">S1=' + escapeHtml(s1.toFixed(4)) + '</span>' +
            '</div>' +
            '<div style="height:8px;border-radius:4px;background:var(--surface-hover);overflow:hidden">' +
              '<div style="height:100%;width:' + pct.toFixed(1) + '%;border-radius:4px;background:' + s1Colors[Math.min(i, 2)] + '"></div>' +
            '</div>' +
          '</div>';
        }).join('') +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('S1 为一阶主效应占比（越大越主导，Saltelli 采样 N={n}）', { n: sobol.sample_size || sobol.trajectories || 0 }) + '</div>';
    } else {
      sobolHtml = '<div style="font-weight:700;margin:14px 0 6px">Sobol ' + t('一阶指数') + ' <span class="gw-tag">' + t('未运行') + '</span></div>' +
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' +
          escapeHtml((window.gwSvcMsgList(sobol.warning_items, sobol.warnings || [])[0]) || t('ML 离线或无有效目标，Sobol 全局敏感度不可用')) + '</div>';
    }
  }

  // 真全局敏感度需另行接入资格与任务证据；旧记录只回看一维摆幅。
  var tornadoHtml = '';
  if (!sobolHtml) {
    var sensRows = (risk.sensitivity || []).filter(function(s) {
      return s && Number.isFinite(s.swing) && (s.run_id == null || s.run_id === risk.run_id);
    }).map(function(s) {
      return '<tr><td class="mono-num">#' + escapeHtml(s.rank) + '</td><td title="' + escapeHtml(s.field_code) + '">' + escapeHtml(window.gwFieldLabel(s.field_code)) + '</td>' +
        '<td class="mono-num">' + escapeHtml(String(s.base_value)) + '</td><td class="mono-num">' + _scaleupRiskFmtPct(s.swing) + '</td></tr>';
    }).join('');
    tornadoHtml = '<div style="font-weight:700;margin:14px 0 4px">' + t('参数敏感度') + (risk.sensitivity_available ? '' : ' <span class="gw-tag">' + t('未运行') + '</span>') + '</div>' +
      (sensRows ? '<table class="data-table" style="width:100%"><thead><tr><th class="col-num">' + t('排名') + '</th><th>' + t('字段') + '</th><th class="col-num">' + t('基准值') + '</th><th class="col-num">' + t('最大摆幅') + '</th></tr></thead><tbody>' + sensRows + '</tbody></table>'
        : '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('未勾选敏感度字段或 ML 离线') + '</div>');
  }

  var warnings = window.gwSvcMsgList(risk.warning_items, risk.warnings || []).map(function(w) {
    return '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6">' + escapeHtml(w) + '</div>';
  }).join('');
  var evidence = risk.evidence || {};
  var evidenceHtml = '<div style="margin-top:10px;padding:8px;border-left:3px solid var(--warning);background:var(--surface-hover);font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
    escapeHtml(t('证据等级：{level}；样本：{n}。适用范围：{scope}。敏感度/风险/机理结果仅供筛查与排序，不可替代试验、设计校核或人工结论。', { level: evidence.evidence_level || 'heuristic', n: evidence.sample_count == null ? 0 : evidence.sample_count, scope: evidence.applicability ? t(String(evidence.applicability)) : t('当前放大推演') })) + '</div>';

  // Q3（V6.0 退役）：scaleup → DOE 接力入口已随实验设计中心退役移除。
  var relayHtml = '';

  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
    (window.renderOODBanner ? window.renderOODBanner(risk.ml_ood ? 'out_of_dist' : 'in_dist') : '') +
    // 顶部：仪表盘 + 关键指标
    '<div style="display:flex;align-items:flex-start;gap:16px;margin-bottom:12px">' +
      (fpValid ? _scaleupFpGauge(fp, th) : '') +
      '<div style="flex:1">' +
        '<div style="font-weight:800;margin-bottom:6px">' + t('风险评估结果') + ' <span class="mono-num text-gray-500" style="font-weight:400">#' + escapeHtml(String(risk.run_id || '-')) + '</span></div>' +
        (basis ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:6px">' + t('依据') + '：' + basis + '</div>' : '') +
        '<div class="detail-grid" style="grid-template-columns:1fr 1fr">' +
          '<div class="detail-item"><div class="label">' + t('单次试验成本') + '</div><div class="value mono-num">' + (risk.trial_cost_cny == null ? '-' : _scaleupFmtMoney(risk.trial_cost_cny, 'CNY')) + '</div></div>' +
        '</div>' +
      '</div>' +
    '</div>' +
    // 目标越界风险
    '<div style="font-weight:700;margin:8px 0">' + t('目标越界风险') + '</div>' +
    '<table class="data-table" style="width:100%"><thead><tr><th>' + t('目标字段') + '</th><th>' + t('预测（均值·CI）') + '</th><th>' + t('物理极值') + '</th><th>' + t('越界尾概率') + '</th></tr></thead><tbody>' +
      (boundaryRows || '<tr><td colspan="4" class="text-gray-500">' + t('无目标') + '</td></tr>') + '</tbody></table>' +
    // 设备越限交通灯
    '<div style="font-weight:700;margin:14px 0 6px">' + t('设备越限筛查') + '</div>' +
      (eqRows || '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('未发现设备/管线/物质安全越限') + '</div>') +
    // 旧结果并未绑定 Morris 的模型资格；只展示已有 Sobol 或一维摆幅。
    (sobolHtml || tornadoHtml) +
    '<div class="text-gray-500">Morris · ' + escapeHtml(t('暂不可用')) + '</div>' +
    evidenceHtml +
    (warnings ? '<div style="margin-top:12px">' + warnings + '</div>' : '') +
    relayHtml +
  '</div>';
};

window.scaleupSelectRiskRun = function() {
  _scaleupRiskRunId = parseInt(String((document.getElementById('suRiskRun') || {}).value || ''), 10);
  var id = _scaleupProjectId;
  if (id) scaleupRenderRiskBox(id, !_scaleupArchived() && (!window.isOperatorRole || !window.isOperatorRole()));
};

window.scaleupAssessRisk = async function() {
  var runId = parseInt(String((document.getElementById('suRiskRun') || {}).value || ''), 10);
  if (!isFinite(runId)) { showToast(t('请选择推演记录'), 'error'); return; }
  var projectId = _scaleupProjectId;
  var actor = currentUserInfo, runSelect = document.getElementById('suRiskRun');
  var current = function() {
    return actor === currentUserInfo && runSelect === document.getElementById('suRiskRun') &&
      projectId === _scaleupProjectId && String((document.getElementById('suRiskRun') || {}).value) === String(runId);
  };
  var payload = { run_id: runId };
  var fields = [];
  var boxes = document.querySelectorAll('.su-sens-fc:checked');
  for (var i = 0; i < boxes.length; i++) fields.push(boxes[i].value);
  var method = (document.getElementById('suSensMethod') || {}).value || 'morris';
  // W2：Sobol 一阶法客户端预检（≤4 字段），超限直接引导 Morris，不发无谓请求
  if (method === 'sobol') {
    if (!fields.length) { showToast(t('Sobol 一阶法需勾选 1–4 个字段'), 'error'); return; }
    if (fields.length > 4) { showToast(t('Sobol 一阶法字段过多（>4），请改用 Morris 法或减少字段'), 'error'); return; }
  } else if (fields.length > 20) {
    showToast(t('敏感度字段过多（>20），请勾选 ≤20 个'), 'error'); return;
  }
  // 历史选项值 morris 仅对应 assessRisk 的一维摆幅。真实 Morris 的资格与自动接线独立验收。
  if (method !== 'sobol' && fields.length) payload.sensitivity_fields = fields;
  var btn = document.getElementById('suAssessRiskBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = icon('shield-alert', { size: 14 }) + ' ' + t('评估中…'); }
  try {
    var tok = await ensureScaleupToken();
    if (!tok || !current()) return;
    var res = await window.api.scaleup.assessRisk(payload, tok);
    if (!current()) return;
    var data = _scaleupUnwrap(res);
    if (!data) { showToast(_scaleupErr(res, t('风险评估失败')), 'error'); return; }
    if (data.run_id !== runId || String(data.project_id) !== String(projectId)) { showToast(t('风险评估失败'), 'error'); return; }
    _scaleupRiskRunId = data.run_id;
    // W2：Sobol 选中时追加一次全局敏感度（复用既有 globalSensitivity 通道 + method 参数）
    if (method === 'sobol') {
      var sobolRes = await window.api.scaleup.globalSensitivity({ run_id: data.run_id, fields: fields, method: 'sobol' });
      if (!current()) return;
      var sobol = _scaleupUnwrap(sobolRes);
      if (!sobol || sobol.run_id !== runId) {
        // 后端预算/错误消息原样 toast（含「请改用 Morris 法」中文引导）
        showToast(_scaleupErr(sobolRes, t('Sobol 全局敏感度失败')), 'error');
        delete _scaleupSobolResult[data.run_id];
      } else {
        _scaleupSobolResult[data.run_id] = sobol;
        var sobolWarnings = window.gwSvcMsgList(sobol.warning_items, sobol.warnings || []);
        if (!sobol.available && sobolWarnings.length) showToast(sobolWarnings[0], 'warning');
      }
    } else {
      delete _scaleupSobolResult[data.run_id];
    }
    showToast(t('风险评估完成'), 'success');
    scaleupRenderRiskBox(_scaleupProjectId, !window.isOperatorRole || !window.isOperatorRole());
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('shield-alert', { size: 14 }) + ' ' + t('评估风险'); }
  }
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
  var summaryData = null;
  try {
    var results = await Promise.all([
      window.api.scaleup.listRuns(projectId),
      window.api.econ.listBooks(),
      window.api.scaleup.projectSummary(projectId)
    ]);
    runs = _scaleupUnwrap(results[0]) || [];
    books = _scaleupUnwrap(results[1]) || [];
    summaryData = (results[2] && results[2].ok && results[2].data) ? results[2].data : null;
  } catch (e) { runs = []; books = []; }
  var th = _scaleupRiskThresholds(summaryData);
  if (!runs.length) {
    box.innerHTML = '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'calculator', title: t('暂无可评估推演记录'), desc: t('先在推演记录中完成一次放大推演') }) + '</div>';
    return;
  }
  if (!_scaleupEconRunId || !runs.some(function(r) { return String(r.id) === String(_scaleupEconRunId); })) _scaleupEconRunId = runs[0].id;
  var selectedRun = runs.find(function(r) { return String(r.id) === String(_scaleupEconRunId); }) || runs[0];
  var econ = null;
  try { econ = selectedRun.econ_json ? JSON.parse(selectedRun.econ_json) : null; } catch (e) { econ = null; }
  var runOptions = runs.map(function(r) {
    var text = '#' + r.id + ' · ' + r.from_level + ' → ' + r.to_level + ' · ' + formatUtcDate(r.created_at);
    return '<option value="' + r.id + '"' + (String(r.id) === String(selectedRun.id) ? ' selected' : '') + '>' + escapeHtml(text) + '</option>';
  }).join('');
  var bookOptions = '<option value="">' + t('当前激活账套') + '</option>' + books.map(function(b) {
    return '<option value="' + b.id + '"' + (b.is_active ? ' selected' : '') + '>' + escapeHtml((b.name || ('#' + b.id)) + ' · ' + (b.currency || 'CNY')) + '</option>';
  }).join('');
  box.innerHTML = '<div style="display:grid;grid-template-columns:380px 1fr;gap:12px">' +
    '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
      '<div style="font-weight:700;margin-bottom:10px">' + t('放大经济性评估') + '</div>' +
      '<div class="form-group"><label class="form-label">' + t('推演记录') + '</label><select id="suEconRun" class="gw-select" style="width:100%" ' + gwAction.on('change', 'scaleup.selectEconRun') + '>' + runOptions + '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('价格账套') + '</label><select id="suEconBook" class="gw-select" style="width:100%">' + bookOptions + '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('改造投资（CNY，可空）') + '</label><input id="suInvestment" class="form-input" type="number" step="0.01" placeholder="1000000"></div>' +
      '<div class="form-group"><label class="form-label">' + t('年化系数') + '</label><input id="suAnnualFactor" class="form-input" type="number" step="0.0001" value="1"></div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6;margin-bottom:10px">' + t('边际估算，不替代财务核算；价格、成本和毛利仅本地留存。') + '</div>' +
      (canManage ? '<button id="suAssessEconBtn" class="gw-btn primary" ' + gwAction('scaleup.assessEcon') + '>' + icon('calculator', { size: 14 }) + ' ' + t('评估经济性') + '</button>' : '') +
    '</div>' +
    (function() {
      var risk = null;
      try { risk = selectedRun.risk_json ? JSON.parse(selectedRun.risk_json) : null; } catch (e) { /* 忽略非关键回退异常 */ }
      var fp = risk ? gwParseNum(risk.risk_screening_index != null ? risk.risk_screening_index : risk.failure_probability) : null;
      return '<div>' + (econ ? scaleupRenderEconResult(econ, fp, th) : '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + gwEmpty({ icon: 'bar-chart-3', title: t('暂无经济性评估'), desc: t('选择推演记录并点击评估经济性') }) + '</div>') + '</div>';
    }())+
  '</div>';
};

window.scaleupRenderEconResult = function(econ, fp, th) {
  var calc = econ.calc || {};
  var currency = calc.currency || 'CNY';
  var vsMargin = gwParseNum(econ.vsCurrentMargin);
  var deltaCls = (vsMargin !== null && vsMargin >= 0) ? 'success' : 'danger';
  var roi = gwParseNum(econ.roi);
  // GX-4：放大级经济输入不完整（草稿口径）时，禁止渲染任何正式结论徽标——
  //   草稿毛利/差额/ROI 不可判定，统一显示「草稿估算（不可判定）」黄标，避免误导投资决策。
  var isDraftEcon = (econ.formal_status === 'draft_incomplete') || (calc.status === 'draft_incomplete');
  // 结论徽标
  var verdict = null;
  if (isDraftEcon) {
    verdict = { cls: 'warning', label: t('草稿估算（不可判定）') };
  } else if (roi !== null && fp !== null) {
    var fpLevel = _scaleupFpLevel(fp, th);
    if (fpLevel === 'hold' || (vsMargin !== null && vsMargin < 0)) verdict = { cls: 'danger', label: t('建议暂缓') };
    else if (fpLevel === 'caution') verdict = { cls: 'warning', label: t('谨慎评估') };
    else verdict = { cls: 'success', label: t('经济性良好') };
  }
  var warnings = window.gwSvcMsgList(econ.warning_items, econ.warnings || []).map(function(w) {
    return '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6">' + escapeHtml(w) + '</div>';
  }).join('');
  return '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
    '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' +
      '<div style="font-weight:800">' + t('放大级经济结果') + '</div>' +
      '<span class="gw-tag">' + escapeHtml(currency) + '</span>' +
      (verdict ? '<span class="gw-tag ' + escapeHtml(verdict.cls) + '">' + escapeHtml(verdict.label) + '</span>' : '') +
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
      '<div class="detail-item"><div class="label">' + t('回收期提示') + '</div><div class="value">' + escapeHtml(window.gwSvcMsg(econ.payback_hint_item, econ.paybackHint) || '-') + '</div></div>' +
    '</div>' +
    '<div style="margin-top:12px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('不替代正式财务核算与工程评估') + '</div>' +
    (warnings ? '<div style="margin-top:8px">' + warnings + '</div>' : '') +
  '</div>';
};

window.scaleupSelectEconRun = function() {
  _scaleupEconRunId = parseInt(String((document.getElementById('suEconRun') || {}).value || ''), 10);
  var id = _scaleupProjectId;
  if (id) scaleupRenderEconomyBox(id, !window.isOperatorRole || !window.isOperatorRole());
};

window.scaleupSelectProject = function(id) {
  _scaleupProjectId = parseInt(String(id), 10);
  _scaleupFamilyPage = 1;
  renderScaleupCenter();
};

window.scaleupSwitchTab = function(tab) {
  // S4-2c：只认三个主页签（经济开关开启时多一个经济页签）；已被合并的旧键一律落回新页签
  _scaleupTab = _scaleupNormalizeTab(tab);
  renderScaleupCenter();
};

window.scaleupShowProjectModal = function() {
  var body = '<div class="form-group"><label class="form-label">' + t('项目名称') + '</label><input id="suName" class="form-input"></div>' +
    '<div class="form-group"><label class="form-label">' + t('描述') + '</label><textarea id="suDesc" class="form-textarea"></textarea></div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('scaleup.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('scaleup.createProject') + '>' + t('创建') + '</button>';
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
  // P3：编辑不是新建空表单。读取当前档案并预填，避免用户无意清空工艺、规模或工况说明。
  var existing = ((_scaleupDetailCache || {}).levels || {})[level] || null;
  var oldBasis = {};
  try { oldBasis = _scaleupNormalizeBasisForDisplay(existing && existing.scale_basis_json ? JSON.parse(existing.scale_basis_json) : {}); } catch (e) { oldBasis = {}; }
  var oldProcess = existing && existing.process_code ? String(existing.process_code) : '';
  var oldNote = existing && existing.dataset_note ? String(existing.dataset_note) : '';
  var processes = [];
  try { processes = _scaleupUnwrap(await window.api.graph.listProcesses()) || []; } catch (e) { processes = []; }
  var opts = '<option value="">' + t('不绑定') + '</option>' + processes.map(function(p) {
    var code = String(p.process_code || '');
    return '<option value="' + escapeHtml(code) + '"' + (code === oldProcess ? ' selected' : '') + '>' + escapeHtml((p.process_name || code) + ' · ' + code) + '</option>';
  }).join('');
  var label = SCALEUP_LEVELS.find(function(x) { return x.key === level; });
  var body = '<div class="form-group"><label class="form-label">' + t('工艺搜索') + '</label><input id="suProcessSearch" class="form-input" type="text" placeholder="' + escapeHtml(t('输入关键词过滤')) + '" ' + gwAction.on('input', 'scaleup.filterProcessInput') + '></div>' +
    '<div class="form-group"><label class="form-label">' + t('绑定工艺') + '</label><select id="suProcess" class="gw-select" style="width:100%">' + opts + '</select></div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">' +
      // Q1：规模基准键在此统一为现行契约（volume_m3 / throughput_tph）并**在标签上标出单位**。
      // 旧档案的 reactor_volume_l 已在预填时换算为 m³，保存后落现行键，不再两套键并存。
      '<div class="form-group"><label class="form-label">' + t('容积') + '（m³）</label><input id="suVolume" class="form-input" type="number" step="0.0001" value="' + escapeHtml(oldBasis.volume_m3 == null ? '' : String(oldBasis.volume_m3)) + '"></div>' +
      '<div class="form-group"><label class="form-label">' + t('处理量') + '（t/h）</label><input id="suThroughput" class="form-input" type="number" step="0.0001" value="' + escapeHtml(oldBasis.throughput_tph == null ? '' : String(oldBasis.throughput_tph)) + '"></div>' +
      '<div class="form-group"><label class="form-label">' + t('几何比') + '（' + t('无量纲') + '）</label><input id="suGeom" class="form-input" type="number" step="0.0001" value="' + escapeHtml(oldBasis.geom_ratio == null ? '' : String(oldBasis.geom_ratio)) + '"></div>' +
      '<div class="form-group"><label class="form-label">' + t('批量') + '（kg）</label><input id="suBatch" class="form-input" type="number" step="0.0001" value="' + escapeHtml(oldBasis.batch_size_kg == null ? '' : String(oldBasis.batch_size_kg)) + '"></div>' +
    '</div>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6;margin-bottom:10px">' +
      t('容积与处理量至少填一项：放大倍数由这两级的规模基准之比算出。两项都不填时推演会被阻断，不会按 1 倍估算。') +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('数据状态') + '</label><textarea id="suNote" class="form-textarea" placeholder="' + escapeHtml(t('例如：已导入 2026Q2 稳态样本')) + '">' + escapeHtml(oldNote) + '</textarea></div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('scaleup.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('scaleup.saveLevel', level) + '>' + t('保存') + '</button>';
  showModal(t('维护') + ' ' + t(label ? label.label : level) + ' ' + t('档案'), body, footer);
};

window.scaleupFilterProcess = function(q) {
  var sel = document.getElementById('suProcess');
  if (!sel) return;
  var lq = (q || '').toLowerCase();
  Array.from(sel.options).forEach(function(opt) {
    opt.hidden = lq ? !opt.text.toLowerCase().includes(lq) : false;
  });
};

window.scaleupSaveLevel = async function(level) {
  if (_scaleupArchived()) return;
  var projectId = _scaleupProjectId, actor = currentUserInfo;
  var basis = {}, invalidBasis = false;
  function put(id, key) {
    var raw = (document.getElementById(id) || {}).value;
    if (raw == null || String(raw).trim() === '') return;
    var n = parseFloat(String(raw));
    if (!Number.isFinite(n) || n <= 0 || n !== Number(raw)) { invalidBasis = true; return; }
    basis[key] = n;
  }
  put('suVolume', 'volume_m3');
  put('suThroughput', 'throughput_tph');
  put('suGeom', 'geom_ratio');
  put('suBatch', 'batch_size_kg');
  // Q1：规模基准两个现行键都空即**响亮失败**，不放行到"推演时按 1 倍静默估算"。
  // 服务层同样会拒（scaleBasisMissingError），这里只是把话说在用户还看着表单的时候。
  if (invalidBasis) {
    showToast(t('请输入有效数字，使用小数点，不要使用千分隔符。') + ' (> 0)', 'error');
    return;
  }
  if (basis.volume_m3 == null && basis.throughput_tph == null) {
    showToast(t('请至少填写容积（m³）或处理量（t/h）：两者都为空时无法计算放大倍数，推演会被阻断'), 'error');
    return;
  }
  var tok = await ensureScaleupToken();
  if (!tok || projectId !== _scaleupProjectId || actor !== currentUserInfo || _scaleupArchived()) return;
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

// ── Q1-B：级别间字段映射（建议 → 人工确认/否决）──────────────────────────────
// 纪律：建议只是候选，绝不参与计算。界面必须让"建议"和"已确认"一眼可分，
// 否则用户会以为系统已经替他把两个装置的参数对上了——而那正是本项要根治的病。
function _scaleupMappingLevelPair(origin) {
  // 新旧向导可同时出现，明确从触发按钮取级别对。
  var pairIds = origin === 'legacy' ? [['suFrom', 'suTo']] : origin === 'project'
    ? [['suMapFromLevel', 'suMapToLevel']] : [['suDedFrom', 'suDedTo'], ['suMapFromLevel', 'suMapToLevel']];
  var fromEl = null, toEl = null;
  for (var pi = 0; pi < pairIds.length && !fromEl; pi++) {
    fromEl = document.getElementById(pairIds[pi][0]);
    toEl = document.getElementById(pairIds[pi][1]);
  }
  var fromLevel = (fromEl || {}).value || 'lab';
  var toLevel = (toEl || {}).value || 'pilot';
  var levels = (_scaleupDetailCache || {}).levels || {};
  return {
    fromLevel: fromLevel, toLevel: toLevel,
    fromPc: (levels[fromLevel] || {}).process_code || '',
    toPc: (levels[toLevel] || {}).process_code || ''
  };
}

window.scaleupShowFieldMappingModal = async function(origin) {
  if (_scaleupArchived()) return;
  var pair = _scaleupMappingLevelPair(origin);
  var title = t('级别间字段映射') + ' · ' + t(_scaleupLevelLabel(pair.fromLevel)) + ' → ' + t(_scaleupLevelLabel(pair.toLevel));
  if (!pair.fromPc || !pair.toPc) {
    showModal(title, '<div style="padding:8px;line-height:1.7">' +
      escapeHtml(t('两级都必须先绑定工艺，才能建立字段映射。请先在三级数据管理中补全绑定。')) + '</div>',
      '<button class="btn btn-outline" ' + gwAction('scaleup.closeModal') + '>' + t('关闭') + '</button>');
    return;
  }
  if (pair.fromPc === pair.toPc) {
    showModal(title, '<div style="padding:8px;line-height:1.7">' +
      escapeHtml(t('两级绑定同一工艺，字段口径天然对齐，无需也不允许建立跨装置映射。')) + '</div>',
      '<button class="btn btn-outline" ' + gwAction('scaleup.closeModal') + '>' + t('关闭') + '</button>');
    return;
  }
  showModal(title, '<div id="suMapBody" style="padding:8px">' + t('加载中…') + '</div>',
    '<button class="btn btn-outline" ' + gwAction('scaleup.closeModal') + '>' + t('关闭') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('scaleup.suggestFieldMappings') + '>' + t('按语义生成建议') + '</button>');
  var body = document.getElementById('suMapBody');
  if (!body) return;
  body._scaleupMapping = { pair: pair, projectId: _scaleupProjectId, actor: currentUserInfo };
  await window.scaleupRenderFieldMappingBody();
};

function _scaleupMappingContext() {
  var ctx = (document.getElementById('suMapBody') || {})._scaleupMapping;
  return ctx && !_scaleupArchived() && currentPage === 'page-scaleup-center' &&
    ctx.actor && ctx.actor === currentUserInfo && ctx.projectId === _scaleupProjectId ? ctx : null;
}

// 不等弹层关闭（包括 Esc），写入成功后立即让旧就绪回执失效并重读。
async function _scaleupMappingSaved(ctx) {
  if (ctx.actor !== currentUserInfo || ctx.projectId !== _scaleupProjectId || currentPage !== 'page-scaleup-center') return;
  if (document.getElementById('suDedReadiness')) await window.scaleupDedAssess();
  if (_scaleupMappingContext() === ctx) await window.scaleupRenderFieldMappingBody();
}

window.scaleupRenderFieldMappingBody = async function() {
  var box = document.getElementById('suMapBody');
  if (!box) return;
  var pair = box._scaleupMapping ? box._scaleupMapping.pair : _scaleupMappingLevelPair();
  var read = ++_scaleupViewSerial;
  box._scaleupRead = read;
  var data = null;
  try {
    data = _scaleupUnwrap(await window.api.scaleup.listFieldMappings({
      from_process_code: pair.fromPc, to_process_code: pair.toPc
    }));
  } catch (e) { data = null; }
  if (box._scaleupRead !== read || document.getElementById('suMapBody') !== box ||
      (box._scaleupMapping && !_scaleupMappingContext())) return;
  if (!data || !Array.isArray(data.mappings)) { box.innerHTML = _scaleupReadError(t('映射列表加载失败'), 'scaleup.retryMapping', _scaleupProjectId); return; }
  var rows = data.mappings || [];
  var statusTag = function(status) {
    if (status === 'CONFIRMED') return '<span class="gw-tag tag-success">' + t('已确认（参与推演口径）') + '</span>';
    if (status === 'REJECTED') return '<span class="gw-tag tag-draft">' + t('已否决') + '</span>';
    return '<span class="gw-tag tag-warning">' + t('待确认（不参与计算）') + '</span>';
  };
  var buildMappingTable = function(list) {
    return '<table style="width:100%;border-collapse:collapse;font-size:calc(11px * var(--font-scale))">' +
      '<thead><tr style="background:var(--surface-hover)">' +
        '<th style="padding:5px 8px;text-align:left;font-weight:600">' + t('from 级字段') + '</th>' +
        '<th style="padding:5px 8px;text-align:left;font-weight:600">' + t('to 级字段') + '</th>' +
        '<th style="padding:5px 8px;text-align:left;font-weight:600">' + t('量类') + '</th>' +
        '<th style="padding:5px 8px;text-align:left;font-weight:600">' + t('状态') + '</th>' +
        '<th style="padding:5px 8px;text-align:left;font-weight:600">' + t('判定依据') + '</th>' +
        '<th style="padding:5px 8px;text-align:left;font-weight:600">' + t('操作') + '</th>' +
      '</tr></thead><tbody>' +
      list.map(function(row) {
        var confirmedBy = row.confirmed_by_name ? (t('确认人') + '：' + escapeHtml(String(row.confirmed_by_name))) : '';
        return '<tr style="border-top:1px solid var(--border)">' +
          '<td style="padding:5px 8px">' + escapeHtml(window.gwFieldLabel(row.from_field_code)) + '</td>' +
          '<td style="padding:5px 8px">' + escapeHtml(window.gwFieldLabel(row.to_field_code)) + '</td>' +
          '<td style="padding:5px 8px">' + escapeHtml(String(row.quantity_kind || '-')) + '</td>' +
          '<td style="padding:5px 8px">' + statusTag(row.mapping_status) + '<div style="color:var(--text-muted)">' + confirmedBy + '</div></td>' +
          '<td style="padding:5px 8px;color:var(--text-muted)">' + escapeHtml(String(row.suggestion_reason || '')) +
            (row.unit_conversion_note ? '<div style="color:var(--warning)">' + escapeHtml(String(row.unit_conversion_note)) + '</div>' : '') + '</td>' +
          '<td style="padding:5px 8px;white-space:nowrap">' +
            (row.mapping_status !== 'CONFIRMED'
              ? '<button class="gw-btn-outline" style="font-size:calc(10px * var(--font-scale))" ' + gwAction('scaleup.confirmFieldMapping', row.id) + '>' + t('确认') + '</button> '
              : '') +
            (row.mapping_status !== 'REJECTED'
              ? '<button class="gw-btn-outline" style="font-size:calc(10px * var(--font-scale))" ' + gwAction('scaleup.rejectFieldMapping', row.id) + '>' + t('否决') + '</button>'
              : '') +
          '</td>' +
        '</tr>';
      }).join('') + '</tbody></table>';
  };
  // S4-2c：只先摆有疑问的（待确认 / 已否决 / 需人工换算单位），已确认的折叠在下面
  var doubtfulRows = rows.filter(function(r) { return r.mapping_status !== 'CONFIRMED' || !!r.unit_conversion_note; });
  var settledRows = rows.filter(function(r) { return r.mapping_status === 'CONFIRMED' && !r.unit_conversion_note; });
  var body = rows.length
    ? (doubtfulRows.length ? buildMappingTable(doubtfulRows) : '<div style="color:var(--text-muted);line-height:1.7">' + escapeHtml(t('没有需要处理的疑问项。')) + '</div>') +
      (settledRows.length ? '<details style="margin-top:10px"><summary style="cursor:pointer;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('已确认 {n} 条（点开查看）', { n: String(settledRows.length) })) + '</summary>' + buildMappingTable(settledRows) + '</details>' : '')
    : '<div style="color:var(--text-muted);line-height:1.7">' + escapeHtml(t('尚无任何映射。点「按语义生成建议」后，系统会按字段字典的量类、值语义与基准口径给出候选；候选须逐条人工确认后才会进入推演口径。')) + '</div>';
  // 人工指定：自动建议在"语义未标注"和"多个同分候选"两种情形下按纪律不给答案，
  // 若不给人工出口，这两种字段就永远没有 to 级口径——那等于把死胡同留给用户。
  // 两端都是下拉（选择优于输入），不让业务用户手打 field_code。
  var fieldOpts = function(codes, placeholder) {
    return '<option value="">' + escapeHtml(placeholder) + '</option>' + (codes || []).map(function(code) {
      return '<option value="' + escapeHtml(code) + '">' + escapeHtml(window.gwFieldLabel(code)) + '</option>';
    }).join('');
  };
  var manual = '<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border)">' +
    '<div style="font-weight:600;margin-bottom:6px;font-size:calc(11px * var(--font-scale))">' + t('人工指定映射') + '</div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
      '<select id="suMapFrom" class="gw-select">' + fieldOpts(data.from_field_codes, t('选择 from 级字段')) + '</select>' +
      '<select id="suMapTo" class="gw-select">' + fieldOpts(data.to_field_codes, t('选择 to 级字段')) + '</select>' +
    '</div>' +
    '<input id="suMapNote" class="form-input" style="margin-top:6px" type="text" placeholder="' + escapeHtml(t('指定理由（建议填写，便于他人复核这条断言）')) + '">' +
    '<button class="gw-btn-outline" style="margin-top:6px" ' + gwAction('scaleup.setFieldMapping') + '>' + t('保存并确认该映射') + '</button>' +
  '</div>';
  box.innerHTML =
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.7;margin-bottom:8px">' +
      escapeHtml(t('已确认 {c} 条 · 待确认 {s} 条 · 已否决 {r} 条。推演只按已确认的映射带入原值，不按规模折算；待确认的建议不参与计算。', {
        c: String((data.counts || {}).CONFIRMED || 0), s: String((data.counts || {}).SUGGESTED || 0), r: String((data.counts || {}).REJECTED || 0)
      })) +
    '</div>' + body + manual;
};

window.scaleupSetFieldMapping = async function() {
  var ctx = _scaleupMappingContext();
  if (!ctx) return;
  var pair = ctx.pair;
  var fromFc = (document.getElementById('suMapFrom') || {}).value || '';
  var toFc = (document.getElementById('suMapTo') || {}).value || '';
  if (!fromFc || !toFc) { showToast(t('请同时选择 from 级与 to 级字段'), 'error'); return; }
  var tok = await ensureScaleupToken();
  if (!tok || _scaleupMappingContext() !== ctx) return;
  var res = await window.api.scaleup.setFieldMapping({
    project_id: _scaleupProjectId,
    from_process_code: pair.fromPc, to_process_code: pair.toPc,
    from_field_code: fromFc, to_field_code: toFc,
    note: (document.getElementById('suMapNote') || {}).value || null
  }, tok);
  if (!_scaleupUnwrap(res)) { showToast(_scaleupErr(res, t('保存映射失败')), 'error'); return; }
  showToast(t('已保存并确认该映射'), 'success');
  await _scaleupMappingSaved(ctx);
};

window.scaleupSuggestFieldMappings = async function() {
  var ctx = _scaleupMappingContext();
  if (!ctx) return;
  var pair = ctx.pair;
  var tok = await ensureScaleupToken();
  if (!tok || _scaleupMappingContext() !== ctx) return;
  var res = await window.api.scaleup.suggestFieldMappings({
    project_id: _scaleupProjectId, from_process_code: pair.fromPc, to_process_code: pair.toPc
  }, tok);
  var data = _scaleupUnwrap(res);
  if (!data) { showToast(_scaleupErr(res, t('生成建议失败')), 'error'); return; }
  var extra = [];
  if (data.unresolved_semantics && data.unresolved_semantics.length) {
    extra.push(t('{n} 个字段语义未标注，无法判定同量', { n: String(data.unresolved_semantics.length) }));
  }
  if (data.ambiguous && data.ambiguous.length) {
    extra.push(t('{n} 个字段有多个同分候选，需人工指定', { n: String(data.ambiguous.length) }));
  }
  showToast(t('新增 {n} 条建议（待人工确认）', { n: String(data.inserted) }) + (extra.length ? '；' + extra.join('；') : ''), 'success');
  await _scaleupMappingSaved(ctx);
};

window.scaleupConfirmFieldMapping = async function(mappingId) {
  var ctx = _scaleupMappingContext();
  if (!ctx) return;
  var id = parseInt(String(mappingId), 10);
  if (!isFinite(id)) { showToast(t('映射 id 不合法'), 'error'); return; }
  var tok = await ensureScaleupToken();
  if (!tok || _scaleupMappingContext() !== ctx) return;
  var res = await window.api.scaleup.confirmFieldMapping({ project_id: _scaleupProjectId, mapping_id: id }, tok);
  if (!_scaleupUnwrap(res)) { showToast(_scaleupErr(res, t('确认失败')), 'error'); return; }
  showToast(t('已确认，该映射将进入推演口径'), 'success');
  await _scaleupMappingSaved(ctx);
};

window.scaleupRejectFieldMapping = async function(mappingId) {
  var ctx = _scaleupMappingContext();
  if (!ctx) return;
  var id = parseInt(String(mappingId), 10);
  if (!isFinite(id)) { showToast(t('映射 id 不合法'), 'error'); return; }
  var tok = await ensureScaleupToken();
  if (!tok || _scaleupMappingContext() !== ctx) return;
  var res = await window.api.scaleup.rejectFieldMapping({ project_id: _scaleupProjectId, mapping_id: id }, tok);
  if (!_scaleupUnwrap(res)) { showToast(_scaleupErr(res, t('否决失败')), 'error'); return; }
  showToast(t('已否决，不再重复建议'), 'success');
  await _scaleupMappingSaved(ctx);
};

window.scaleupRun = async function() {
  var fromLevel = (document.getElementById('suFrom') || {}).value || '';
  var toLevel = (document.getElementById('suTo') || {}).value || '';
  var point = {};
  // 从结构化字段表收集目标工况（S3：替代原 JSON textarea）
  var box = document.getElementById('suPointTable');
  if (box) {
    box.querySelectorAll('input[data-fc]').forEach(function(inp) {
      var fc = inp.getAttribute('data-fc');
      var n = parseFloat(String(inp.value));
      if (fc && isFinite(n)) point[fc] = n;
    });
  }
  var basisTaskSel = document.getElementById('suBasisTask');
  var basisTaskId = (basisTaskSel && basisTaskSel.value) ? parseInt(basisTaskSel.value, 10) : NaN;
  var runParams = { project_id: _scaleupProjectId, from_level: fromLevel, to_level: toLevel, operating_point: point };
  if (isFinite(basisTaskId)) runParams.basis_task_id = basisTaskId;
  var btn = document.getElementById('suRunBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = icon('play', { size: 14 }) + ' ' + t('推演中…'); }
  try {
    var tok = await ensureScaleupToken();
    if (!tok) return;
    var res = await window.api.scaleup.run(runParams, tok);
    if (!_scaleupUnwrap(res)) { showToast(_scaleupErr(res, t('推演失败')), 'error'); return; }
    showToast(t('推演完成'), 'success');
    renderScaleupCenter();
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('play', { size: 14 }) + ' ' + t('开始推演'); }
  }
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
  var btn = document.getElementById('suAssessEconBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = icon('calculator', { size: 14 }) + ' ' + t('评估中…'); }
  try {
    var tok = await ensureScaleupToken();
    if (!tok) return;
    var res = await window.api.scaleup.assessEcon(payload, tok);
    var data = _scaleupUnwrap(res);
    if (!data) { showToast(_scaleupErr(res, t('经济性评估失败')), 'error'); return; }
    _scaleupEconRunId = data.run_id;
    showToast(t('经济性评估完成'), 'success');
    scaleupRenderEconomyBox(_scaleupProjectId, !window.isOperatorRole || !window.isOperatorRole());
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('calculator', { size: 14 }) + ' ' + t('评估经济性'); }
  }
};

// D1-UI：驾驶舱「推演族速览」点击行跳入放大中心并直接定位对应项目的推演记录 Tab
window.openScaleupProject = function(projectId) {
  var id = parseInt(String(projectId), 10);
  if (isFinite(id) && id > 0) { _scaleupProjectId = id; _scaleupTab = 'deduce'; _scaleupLegacyOpen = true; _scaleupLegacyPanel = 'runs'; }
  switchPage('page-scaleup-center');
};

// F5②：从反馈中心/复盘跳入放大中心，携带 process_code 上下文（仅导航，项目选择由用户完成）
window.openScaleupWithProcess = function(processCode) {
  if (processCode) showToast(window.t('已进入放大中心，可选择绑定了「') + escapeHtml(processCode) + window.t('」的放大项目'), 'info');
  switchPage('page-scaleup-center');
};

window.scaleupDeleteProject = async function(id) {
  // 兼容遗留 action：先取处置类型，再复用新的单语义确认与单次 Toast 流程。
  var disposition = _scaleupUnwrap(await window.api.scaleup.getDeletionDisposition(id));
  if (!disposition || disposition.action === 'none') return;
  window.scaleupLifecycleAction(id, disposition.action);
};

// ============================================================
// V5.4 M5 — 机理关联式库管理（「机理校核」Tab）
// 依赖：M2/M3 后端 mechanismCorrelationService + mechanism:* IPC（写走 scaleup.edit token）。
// 设计取舍（完工记录已注明）：E2（page-rules-center.js）结构化编辑器面向「布尔比较条件行」，
// 机理关联式是数值根公式（无比较符），架构本质不兼容，故全面采用 W3 自由文本录入 +
// 人语只读预览作为唯一编辑通道（而非仅 fn 节点回退）；builtin 预设的公式结构固定，
// 编辑仅开放占位符绑定 + 判据阈值 + 级别/启停，不允许改公式本体。
// ============================================================

var _mechRowsCache = [];        // 最近一次 mechanism:list 结果
var _mechFieldOpts = null;      // 字段下拉数据源缓存（dict.listFields → [{code,name,unit}]）
var _mechProcessList = null;    // 工艺下拉数据源缓存（graph.listProcesses）
var _mechEditorAst = null;      // 当前弹窗编辑中的公式 AST（自由文本解析产物，或既有行原样保留）
var _mechFreeTextOverrides = {}; // 自由文本解析中，已选定的多义字段名 → code 覆盖
var _mechFreeTextPending = null; // 当前待用户选择的多义字段候选 { name, candidates }

// 判据人语化：ratio→「偏差 ≤ ±X%」、range→「范围 lo~hi」（可单边）、boolean→「布尔判真」
function _mechCriterionLabel(row) {
  row = row || {};
  if (row.criterion_type === 'range') {
    var lo = row.range_lo, hi = row.range_hi;
    if (lo != null && hi != null) return t('范围') + ' ' + lo + ' ~ ' + hi;
    if (lo != null) return t('范围') + ' ≥ ' + lo;
    if (hi != null) return t('范围') + ' ≤ ' + hi;
    return t('范围未设置');
  }
  if (row.criterion_type === 'boolean') return t('布尔判真');
  var pct = row.deviation_pct;
  return t('偏差') + ' ≤ ±' + (pct == null ? '?' : pct) + '%';
}

// 占位符键集合以 placeholder_labels_json 为准（与后端 M2 服务口径一致）
function _mechPlaceholderKeys(row) {
  var labels = {};
  try { labels = row && row.placeholder_labels_json ? JSON.parse(row.placeholder_labels_json) : {}; } catch (e) { labels = {}; }
  return Object.keys(labels || {});
}

function _mechBindingStatus(row) {
  var keys = _mechPlaceholderKeys(row);
  var binding = {};
  try { binding = row && row.binding_json ? JSON.parse(row.binding_json) : {}; } catch (e) { binding = {}; }
  var missing = keys.filter(function(k) { return !binding[k] || !String(binding[k]).trim(); });
  return { total: keys.length, bound: keys.length - missing.length, missing: missing };
}

// 与后端 save() 的「未绑齐不得 enabled=1」闸门保持一致的前端预判（后端仍是最终事实源）
function _mechCanEnable(row) {
  return _mechBindingStatus(row).missing.length === 0;
}

function _mechScopeLabel(processCode) {
  if (!processCode) return t('全局');
  var p = (_mechProcessList || []).filter(function(x) { return x.process_code === processCode; })[0];
  return p ? p.process_name : processCode;
}

function _mechSanitizeKey(key) {
  return String(key).replace(/[^a-zA-Z0-9_]/g, '_');
}

async function _mechEnsureFieldOpts() {
  if (_mechFieldOpts) return;
  try {
    var r = await window.api.dict.listFields();
    var arr = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
    _mechFieldOpts = arr.map(function(f) { return { code: f.field_code, name: f.field_name || f.field_code, unit: f.unit || '' }; });
  } catch (e) { _mechFieldOpts = []; }
}

async function _mechEnsureProcessList() {
  if (_mechProcessList) return;
  try {
    var pr = await window.api.graph.listProcesses();
    _mechProcessList = (pr && pr.data) ? pr.data : (Array.isArray(pr) ? pr : []);
  } catch (e) { _mechProcessList = []; }
}

function _mechFieldName(code) {
  var f = (_mechFieldOpts || []).filter(function(x) { return x.code === code; })[0];
  return f ? f.name : (code || '');
}

// 下拉选项：中文名主 + 编码/单位次要标注（公约①②：人语优先、选择不输入）
function _mechFieldSelectHtml(selectedCode) {
  var opts = '<option value="">' + t('— 选择字段 —') + '</option>';
  (_mechFieldOpts || []).forEach(function(f) {
    var label = f.name + '（' + f.code + '）' + (f.unit ? '·' + f.unit : '');
    opts += '<option value="' + escapeHtml(f.code) + '"' + (f.code === selectedCode ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
  });
  return opts;
}

// 人语化公式描述：measurements 走 labelFn（占位符行用 placeholder_labels，普通行用字段字典名）
function _mechDescribeAst(node, labelFn) {
  if (!node) return '';
  if (node.t === 'field') return labelFn ? labelFn(node.code) : node.code;
  if (node.t === 'const') return String(node.v);
  if (node.t === 'bin') {
    var isArith = EXPR_ARITH_OPS.indexOf(node.op) >= 0;
    var label = _EXPR_OP_CN[node.op] || node.op;
    if (isArith) return '（' + _mechDescribeAst(node.l, labelFn) + ' ' + label + ' ' + _mechDescribeAst(node.r, labelFn) + '）';
    return _mechDescribeAst(node.l, labelFn) + ' ' + label + ' ' + _mechDescribeAst(node.r, labelFn);
  }
  if (node.t === 'fn') {
    var args = (node.args || []).map(function(a) { return _mechDescribeAst(a, labelFn); });
    if (node.name === 'pow') return '（' + args[0] + '）的（' + args[1] + '）次幂';
    if (node.name === 'exp') return 'e 的（' + args[0] + '）次方';
    if (node.name === 'ln') return '（' + args[0] + '）的自然对数';
    if (node.name === 'sqrt') return '（' + args[0] + '）的平方根';
    if (node.name === 'abs') return '（' + args[0] + '）的绝对值';
    if (node.name === 'min') return '（' + args[0] + ' 与 ' + args[1] + ' 的较小值）';
    if (node.name === 'max') return '（' + args[0] + ' 与 ' + args[1] + ' 的较大值）';
  }
  return '';
}

function _scaleupRenderMechanismTab(detail) {
  setTimeout(function() { window.scaleupRenderMechanismBox(detail); }, 0);
  return '<div id="scaleupMechBox" style="padding:4px"><div class="text-gray-500">' + t('加载中…') + '</div></div>';
}

window.scaleupRenderMechanismBox = async function(detail) {
  var box = document.getElementById('scaleupMechBox');
  if (!box) return;
  var canManage = !_scaleupArchived() && (!window.isOperatorRole || !window.isOperatorRole());
  try {
    var rows = [];
    try { rows = _scaleupUnwrap(await window.api.scaleup.mechanismList()) || []; } catch (e) { rows = []; }
    _mechRowsCache = rows;
    await _mechEnsureFieldOpts();
    await _mechEnsureProcessList();
    box.innerHTML = _mechRenderListHtml(rows, canManage);
  } catch (e) {
    box.innerHTML = '<div class="gw-card" style="padding:14px">' + gwEmpty({ icon: 'info', title: t('机理关联式加载失败') }) + '</div>';
  }
};

function _mechRenderListHtml(rows, canManage) {
  var actions = canManage ? [
    '<button class="gw-btn primary" ' + gwAction('scaleup.showMechanismModal', 0) + '>+ ' + t('新建关联式') + '</button>',
    '<button class="gw-btn-outline" ' + gwAction('scaleup.resetMechanismBuiltins') + '>' + t('重置内置预设') + '</button>'
  ] : [];
  var toolbarHtml = gwToolbar({ filters: [], actions: actions, count: rows.length + ' ' + t('条') });
  var html = '<div class="gw-card" style="padding:0;overflow:hidden">' +
    '<div class="p-3 border-b"><span class="card-subtitle" style="margin-top:0">' + escapeHtml(t('机理关联式用于放大推演的物理一致性校核（如单位体积功率、雷诺数保持），命中硬约束会在结果卡标红，软约束标黄提示。')) + '</span></div>' +
    '<div class="p-4 border-b">' + toolbarHtml + '</div>';
  if (!rows.length) {
    html += '<div class="p-4">' + gwEmpty({
      icon: 'flask',
      title: t('暂无机理关联式'),
      desc: t('点击右上角「新建关联式」或「重置内置预设」开始'),
      action: canManage ? '<button class="gw-btn primary" ' + gwAction('scaleup.showMechanismModal', 0) + '>+ ' + t('新建关联式') + '</button>' : ''
    }) + '</div>';
  } else {
    html += gwDataTable({
      columns: [
        { key: 'name', label: t('名称'), render: function(r) {
          return '<span class="txt-1line" title="' + escapeHtml(r.name) + '">' + escapeHtml(r.name) + '</span>' +
            (r.builtin ? ' <span class="gw-tag tag-draft">' + escapeHtml(t('内置')) + '</span>' : '');
        } },
        { key: 'criterion', label: t('判据'), render: function(r) { return escapeHtml(_mechCriterionLabel(r)); } },
        { key: 'scope', label: t('作用域'), render: function(r) { return escapeHtml(_mechScopeLabel(r.process_code)); } },
        { key: 'severity', label: t('级别'), align: 'center', render: function(r) {
          return '<span class="gw-tag ' + (r.severity === 'hard' ? 'tag-danger' : 'tag-warning') + '"><span class="dot"></span>' + escapeHtml(r.severity === 'hard' ? t('硬约束') : t('软约束')) + '</span>';
        } },
        { key: 'binding', label: t('绑定状态'), render: function(r) {
          var st = _mechBindingStatus(r);
          if (st.total === 0) return '<span class="gw-tag tag-success">' + escapeHtml(t('无需绑定')) + '</span>';
          if (st.missing.length === 0) return '<span class="gw-tag tag-success">' + escapeHtml(t('已绑定 {n}/{m}', { n: st.bound, m: st.total })) + '</span>';
          return '<span class="gw-tag tag-warning" title="' + escapeHtml(st.missing.join('、')) + '">' + escapeHtml(t('待绑定 {n}/{m}', { n: st.bound, m: st.total })) + '</span>' +
            '<div role="status" style="font-size:calc(11px * var(--font-scale));color:var(--warning,var(--color-legacy-d97706));margin-top:3px">' +
              escapeHtml(t('还缺少以下占位符对应：{fields}', { fields: st.missing.join('、') })) +
            '</div>';
        } },
        { key: 'enabled', label: t('启停'), align: 'center', render: function(r) {
          if (!canManage) return '<span class="gw-tag ' + (r.enabled ? 'tag-success' : 'tag-draft') + '">' + escapeHtml(r.enabled ? t('启用') : t('禁用')) + '</span>';
          var can = _mechCanEnable(r);
          if (!r.enabled) {
            return '<button class="btn btn-outline btn-sm" ' + (can ? '' : ('disabled title="' + escapeHtml(t('占位符未绑齐，无法启用')) + '"')) + ' ' + gwAction('scaleup.toggleMechanismEnabled', r.id, 0) + '>' + escapeHtml(t('启用')) + '</button>';
          }
          return '<button class="btn btn-warning btn-sm" ' + gwAction('scaleup.toggleMechanismEnabled', r.id, 1) + '>' + escapeHtml(t('停用')) + '</button>';
        } },
        { key: 'ops', label: t('操作'), align: 'right', render: function(r) {
          return '<button class="btn btn-outline btn-sm" ' + gwAction('scaleup.showMechanismModal', r.id) + '>' + escapeHtml(t('编辑')) + '</button>' +
            (canManage ? ' <button class="btn btn-danger btn-sm" ' + gwAction('scaleup.deleteMechanism', r.id, String(r.name || '')) + '>' + escapeHtml(t('删除')) + '</button>' : '');
        } }
      ],
      rows: rows,
      opts: { minWidth: 900, wrapCls: '', wrapStyle: '' }
    });
  }
  html += '</div>';
  return html;
}

// 新建/编辑共用弹窗；id=0 表示新建
window.scaleupShowMechanismModal = async function(id) {
  await _mechEnsureFieldOpts();
  await _mechEnsureProcessList();
  var editing = id ? (_mechRowsCache || []).filter(function(r) { return r.id === id; })[0] : null;
  if (id && !editing) { showToast(t('关联式已失效，请刷新后重试'), 'error'); return; }
  var hasPlaceholders = editing && _mechPlaceholderKeys(editing).length > 0;
  _mechEditorAst = (editing && !hasPlaceholders) ? (function() { try { return JSON.parse(editing.expr_json); } catch (e) { return null; } })() : null;
  _mechFreeTextOverrides = {};
  _mechFreeTextPending = null;

  var scopeOpts = '<option value="">' + t('全局') + '</option>' +
    (_mechProcessList || []).map(function(p) {
      return '<option value="' + escapeHtml(p.process_code) + '"' + (editing && editing.process_code === p.process_code ? ' selected' : '') + '>' + escapeHtml(p.process_name) + '</option>';
    }).join('');

  var criterion = editing ? editing.criterion_type : 'ratio';
  var exprSectionHtml;
  if (hasPlaceholders) {
    var labels = JSON.parse(editing.placeholder_labels_json || '{}');
    var binding = JSON.parse(editing.binding_json || '{}');
    var ast = JSON.parse(editing.expr_json);
    var labelFn = function(code) { return String(code).indexOf('$') === 0 ? (labels[code] || code) : _mechFieldName(code); };
    var previewText = _mechDescribeAst(ast, labelFn);
    var bindRows = Object.keys(labels).map(function(key) {
      return '<div class="form-row" style="align-items:center;gap:8px;margin-bottom:6px">' +
        '<div style="min-width:180px">' + escapeHtml(labels[key]) + '</div>' +
        '<select class="gw-select" id="mechBind_' + _mechSanitizeKey(key) + '" style="flex:1" ' + gwAction.on('change', 'scaleup.mechBindChange') + '>' + _mechFieldSelectHtml(binding[key]) + '</select>' +
      '</div>';
    }).join('');
    exprSectionHtml =
      '<div class="form-group"><label class="form-label">' + t('公式（内置结构，不可改动，仅可绑定占位符）') + '</label>' +
        '<div class="gw-card" style="padding:8px 10px">' + escapeHtml(previewText) + '</div>' +
      '</div>' +
      '<div class="form-group"><label class="form-label">' + t('占位符绑定') + '</label>' + bindRows + '</div>';
  } else {
    var refText = editing ? _mechDescribeAst(_mechEditorAst, _mechFieldName) : '';
    exprSectionHtml =
      (editing ? '<div class="form-group"><label class="form-label">' + t('当前公式') + '</label><div class="gw-card" style="padding:8px 10px">' + escapeHtml(refText) + '</div></div>' : '') +
      '<div class="form-group"><label class="form-label">' + t('公式（自由文本录入，编辑时留空表示不修改）') + '</label>' +
        '<div style="display:flex;gap:8px;align-items:flex-start">' +
          '<input class="gw-input" id="mechExprText" style="flex:1" placeholder="' + escapeHtml(t('如：搅拌功率 / 有效体积；支持 + - * / ^ 与 pow/exp/ln/sqrt/abs/min/max')) + '">' +
          '<button type="button" class="btn btn-outline" ' + gwAction('scaleup.mechFreeTextParse') + '>' + t('解析') + '</button>' +
        '</div>' +
        '<div id="mechExprMsg" style="margin-top:4px;font-size:calc(12px * var(--font-scale))"></div>' +
        '<div class="card-subtitle" style="margin-top:4px">' + t('字段名需与字段字典一致，禁止手打编码；解析成功后下方会显示人语预览，确认无误再点击保存。') + '</div>' +
        '<div class="card-subtitle" style="margin-top:2px">' + t('乘方请用 ^ 或函数写法，如「转速 ^ 2」「pow(转速, 2)」「sqrt(体积)」；不支持自然语序「X 的 3 次方」，请改写为 X ^ 3。') + '</div>' +
      '</div>' +
      '<div class="form-group"><label class="form-label">' + t('公式人语预览') + '</label><div id="mechExprPreview" class="gw-card" style="padding:8px 10px">' + escapeHtml(refText || t('（请先解析公式）')) + '</div></div>';
  }

  var bindingMissing = hasPlaceholders && _mechBindingStatus(editing).missing.length > 0;
  var body =
    '<div class="form-group"><label class="form-label">' + t('名称') + '</label><input class="gw-input" id="mechName" value="' + escapeHtml(editing ? editing.name : '') + '" placeholder="' + t('如 单位体积功率 P/V 恒定') + '"></div>' +
    '<div class="form-group"><label class="form-label">' + t('说明') + '</label><textarea class="gw-input" id="mechDesc" style="width:100%;height:56px">' + escapeHtml(editing ? (editing.description || '') : '') + '</textarea></div>' +
    '<div class="form-row" style="gap:12px">' +
      '<div class="form-group" style="flex:1"><label class="form-label">' + t('作用域') + '</label><select class="gw-select" id="mechScope">' + scopeOpts + '</select></div>' +
      '<div class="form-group" style="flex:1"><label class="form-label">' + t('约束级别') + '</label><select class="gw-select" id="mechSeverity">' +
        '<option value="soft"' + (!editing || editing.severity !== 'hard' ? ' selected' : '') + '>' + t('软约束（提示）') + '</option>' +
        '<option value="hard"' + (editing && editing.severity === 'hard' ? ' selected' : '') + '>' + t('硬约束（标红）') + '</option>' +
      '</select></div>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('判据类型') + '</label><select class="gw-select" id="mechCriterion" ' + gwAction.on('change', 'scaleup.mechCriterionChange') + '>' +
      '<option value="ratio"' + (criterion === 'ratio' ? ' selected' : '') + '>' + t('偏差百分比（ratio）') + '</option>' +
      '<option value="range"' + (criterion === 'range' ? ' selected' : '') + '>' + t('数值区间（range）') + '</option>' +
      '<option value="boolean"' + (criterion === 'boolean' ? ' selected' : '') + '>' + t('布尔判真（boolean）') + '</option>' +
    '</select></div>' +
    '<div id="mechRatioWrap" class="form-group" style="display:' + (criterion === 'ratio' ? '' : 'none') + '">' +
      '<label class="form-label">' + t('允许偏差（%）') + '</label><input class="gw-input" type="number" step="any" min="0" id="mechDeviationPct" value="' + (editing && editing.deviation_pct != null ? escapeHtml(String(editing.deviation_pct)) : '20') + '"></div>' +
    '<div id="mechRangeWrap" class="form-row" style="display:' + (criterion === 'range' ? 'flex' : 'none') + ';gap:12px">' +
      '<div class="form-group" style="flex:1"><label class="form-label">' + t('下限（可空）') + '</label><input class="gw-input" type="number" step="any" id="mechRangeLo" value="' + (editing && editing.range_lo != null ? escapeHtml(String(editing.range_lo)) : '') + '"></div>' +
      '<div class="form-group" style="flex:1"><label class="form-label">' + t('上限（可空）') + '</label><input class="gw-input" type="number" step="any" id="mechRangeHi" value="' + (editing && editing.range_hi != null ? escapeHtml(String(editing.range_hi)) : '') + '"></div>' +
    '</div>' +
    exprSectionHtml +
    '<div class="form-group"><div class="form-check"><input type="checkbox" id="mechEnabled" ' + (editing ? (editing.enabled ? 'checked' : '') : 'checked') + (bindingMissing ? ' disabled' : '') + '><label>' + t('启用') + '</label></div>' +
      '<div id="mechEnabledHint" class="card-subtitle" style="margin-top:2px">' + (bindingMissing ? escapeHtml(t('占位符未绑齐，绑定完成后可启用')) : '') + '</div>' +
    '</div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('scaleup.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('scaleup.saveMechanismFromEditor', editing ? editing.id : 0) + '>' + t('保存') + '</button>';
  showModal(editing ? (t('编辑机理关联式 — ') + escapeHtml(editing.name)) : t('新建机理关联式'), body, footer, true);
};

window._mechOnCriterionChange = function() {
  var sel = document.getElementById('mechCriterion');
  var v = sel ? sel.value : 'ratio';
  var ratioWrap = document.getElementById('mechRatioWrap');
  var rangeWrap = document.getElementById('mechRangeWrap');
  if (ratioWrap) ratioWrap.style.display = v === 'ratio' ? '' : 'none';
  if (rangeWrap) rangeWrap.style.display = v === 'range' ? 'flex' : 'none';
};

// 占位符绑定下拉全部选定后才解锁「启用」勾选框（前端预判，后端 save() 仍是最终闸门）
window._mechUpdateEnabledState = function() {
  var enabledEl = document.getElementById('mechEnabled');
  if (!enabledEl) return;
  var selects = document.querySelectorAll('[id^="mechBind_"]');
  var allBound = true;
  selects.forEach(function(s) { if (!s.value) allBound = false; });
  enabledEl.disabled = !allBound;
  var hint = document.getElementById('mechEnabledHint');
  if (hint) hint.textContent = allBound ? '' : t('占位符未绑齐，绑定完成后可启用');
};

function _mechFreeTextShowMsg(html) {
  var el = document.getElementById('mechExprMsg');
  if (el) el.innerHTML = html;
}

function _mechFreeTextShowAmbiguous(name, candidates) {
  var html = '<div style="color:var(--warning)">' + escapeHtml(t('字段名「{name}」匹配到多个字段，请选择：', { name: name })) + '</div>' +
    '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px">' +
    candidates.map(function(c, idx) {
      return '<button type="button" class="btn btn-outline btn-xs" ' + gwAction('scaleup.mechChooseCandidate', idx) + '>' +
        escapeHtml(c.name) + ' <span style="opacity:.6">(' + escapeHtml(c.code) + ')</span></button>';
    }).join('') + '</div>';
  _mechFreeTextShowMsg(html);
}

// 自由文本解析：全权委托 expr-free-text-parser.js（纯 tokenizer/递归下降 parser，无 eval/Function）；
// 解析成功仅更新内存中的 _mechEditorAst 与只读人语预览，用户仍需点击底部「保存」才会调用
// mechanismSave 落库，不构成裸表达式直存，符合表达式安全红线。
window._mechFreeTextParse = function() {
  var input = document.getElementById('mechExprText');
  var text = input ? input.value : '';
  _mechFreeTextPending = null;
  if (!text || !text.trim()) {
    _mechFreeTextShowMsg('<span style="color:var(--text-muted)">' + escapeHtml(t('未输入新公式，保存时将沿用当前公式')) + '</span>');
    return;
  }
  if (typeof window.ExprFreeTextParser === 'undefined' || !window.ExprFreeTextParser) {
    _mechFreeTextShowMsg('<span style="color:var(--danger)">' + escapeHtml(t('快捷解析模块未加载，请刷新页面重试')) + '</span>');
    return;
  }
  var criterionEl = document.getElementById('mechCriterion');
  var criterion = criterionEl ? criterionEl.value : 'ratio';
  var result = window.ExprFreeTextParser.parseExprFreeText(text, _mechFieldOpts || [], _mechFreeTextOverrides, { root: criterion === 'boolean' ? 'boolean' : 'number' });
  if (result.ok) {
    _mechEditorAst = result.ast;
    _mechFreeTextOverrides = {};
    var previewEl = document.getElementById('mechExprPreview');
    if (previewEl) previewEl.textContent = _mechDescribeAst(result.ast, _mechFieldName);
    _mechFreeTextShowMsg('<span style="color:var(--success)">' + escapeHtml(t('解析成功，已生成人语预览，确认无误后点击底部保存')) + '</span>');
    return;
  }
  if (result.stage === 'ambiguous') {
    _mechFreeTextPending = { name: result.name, candidates: result.candidates };
    _mechFreeTextShowAmbiguous(result.name, result.candidates);
    return;
  }
  _mechFreeTextShowMsg('<span style="color:var(--danger)">' + escapeHtml(result.error || t('解析失败')) + '</span>');
};

window._mechFreeTextChooseCandidate = function(idx) {
  if (!_mechFreeTextPending) return;
  var c = _mechFreeTextPending.candidates[idx];
  if (!c) return;
  _mechFreeTextOverrides[_mechFreeTextPending.name] = c.code;
  _mechFreeTextPending = null;
  window._mechFreeTextParse();
};

window.saveMechanismFromEditor = async function(id) {
  var editing = id ? (_mechRowsCache || []).filter(function(r) { return r.id === id; })[0] : null;
  var name = (document.getElementById('mechName') || {}).value || '';
  if (!name.trim()) { showToast(t('关联式名称不能为空'), 'error'); return; }
  var desc = (document.getElementById('mechDesc') || {}).value || '';
  var scopeEl = document.getElementById('mechScope');
  var processCode = scopeEl && scopeEl.value ? scopeEl.value : null;
  var criterion = (document.getElementById('mechCriterion') || {}).value || 'ratio';
  var severity = (document.getElementById('mechSeverity') || {}).value === 'hard' ? 'hard' : 'soft';
  var enabledEl = document.getElementById('mechEnabled');
  var enabled = enabledEl ? (enabledEl.checked ? 1 : 0) : 1;

  var devPct = null, rangeLo = null, rangeHi = null;
  if (criterion === 'ratio') {
    devPct = parseFloat((document.getElementById('mechDeviationPct') || {}).value);
    if (!isFinite(devPct) || devPct < 0) { showToast(t('偏差百分比必须是非负数值'), 'error'); return; }
  } else if (criterion === 'range') {
    var loRaw = (document.getElementById('mechRangeLo') || {}).value;
    var hiRaw = (document.getElementById('mechRangeHi') || {}).value;
    rangeLo = loRaw === '' ? null : parseFloat(loRaw);
    rangeHi = hiRaw === '' ? null : parseFloat(hiRaw);
    if ((loRaw !== '' && !isFinite(rangeLo)) || (hiRaw !== '' && !isFinite(rangeHi))) { showToast(t('范围上下限必须是数值'), 'error'); return; }
    if (rangeLo === null && rangeHi === null) { showToast(t('范围判据至少填写上限或下限之一'), 'error'); return; }
  }

  var hasPlaceholders = editing && _mechPlaceholderKeys(editing).length > 0;
  var expr, binding = {}, labels = {};
  if (hasPlaceholders) {
    expr = JSON.parse(editing.expr_json);
    labels = JSON.parse(editing.placeholder_labels_json || '{}');
    Object.keys(labels).forEach(function(key) {
      var sel = document.getElementById('mechBind_' + _mechSanitizeKey(key));
      binding[key] = sel ? sel.value : '';
    });
  } else {
    if (!_mechEditorAst) { showToast(t('请先在表达式输入框中解析出合法公式'), 'error'); return; }
    expr = _mechEditorAst;
  }

  if (enabled) {
    var missing = Object.keys(labels).filter(function(k) { return !binding[k] || !String(binding[k]).trim(); });
    if (missing.length) { showToast(t('启用前请先完成占位符绑定：') + missing.join('、'), 'error'); return; }
  }

  var tok = await ensureScaleupToken();
  if (!tok) return;
  var payload = {
    id: editing ? editing.id : undefined,
    name: name.trim(), description: desc,
    process_code: processCode,
    expr: expr,
    binding_json: binding,
    placeholder_labels_json: labels,
    criterion_type: criterion,
    deviation_pct: devPct,
    range_lo: rangeLo, range_hi: rangeHi,
    severity: severity,
    builtin: editing ? editing.builtin : 0,
    pack_id: editing ? editing.pack_id : null,
    enabled: enabled
  };
  var res = await window.api.scaleup.mechanismSave(payload, tok);
  var data = _scaleupUnwrap(res);
  if (!data) { showToast(_scaleupErr(res, t('保存失败')), 'error'); return; }
  showToast(t('保存成功'), 'success');
  closeModal();
  window.scaleupRenderMechanismBox(_scaleupDetailCache);
};

window.scaleupToggleMechanismEnabled = async function(id, currentEnabled) {
  var row = (_mechRowsCache || []).filter(function(r) { return r.id === id; })[0];
  if (!row) { showToast(t('关联式已失效，请刷新后重试'), 'error'); return; }
  var nextEnabled = currentEnabled ? 0 : 1;
  if (nextEnabled && !_mechCanEnable(row)) { showToast(t('占位符未绑齐，无法启用，请先编辑绑定'), 'error'); return; }
  var tok = await ensureScaleupToken();
  if (!tok) return;
  var payload = {
    id: row.id, name: row.name, description: row.description, process_code: row.process_code,
    expr: JSON.parse(row.expr_json), binding_json: row.binding_json ? JSON.parse(row.binding_json) : {},
    placeholder_labels_json: row.placeholder_labels_json ? JSON.parse(row.placeholder_labels_json) : {},
    criterion_type: row.criterion_type, deviation_pct: row.deviation_pct, range_lo: row.range_lo, range_hi: row.range_hi,
    severity: row.severity, builtin: row.builtin, pack_id: row.pack_id, enabled: nextEnabled
  };
  var res = await window.api.scaleup.mechanismSave(payload, tok);
  var data = _scaleupUnwrap(res);
  if (!data) { showToast(_scaleupErr(res, t('操作失败')), 'error'); return; }
  showToast(nextEnabled ? t('已启用') : t('已停用'), 'success');
  window.scaleupRenderMechanismBox(_scaleupDetailCache);
};

window.scaleupDeleteMechanism = function(id, name) {
  showConfirmModal(t('确定删除机理关联式「{name}」？若为内置预设，可通过「重置内置预设」恢复；用户自建关联式删除后不可恢复。', { name: name }), async function() {
    var tok = await ensureScaleupToken();
    if (!tok) return;
    var res = await window.api.scaleup.mechanismDelete(id, tok);
    if (!_scaleupUnwrap(res)) { showToast(_scaleupErr(res, t('删除失败')), 'error'); return; }
    showToast(t('已删除'), 'success');
    window.scaleupRenderMechanismBox(_scaleupDetailCache);
  });
};

window.scaleupResetMechanismBuiltins = function() {
  showConfirmModal(t('确定重置内置机理关联式预设？将恢复出厂 7 条预设的公式与默认判据（不影响你自建的关联式）。'), async function() {
    var tok = await ensureScaleupToken();
    if (!tok) return;
    var res = await window.api.scaleup.mechanismResetBuiltins(tok);
    if (!_scaleupUnwrap(res)) { showToast(_scaleupErr(res, t('重置失败')), 'error'); return; }
    showToast(t('内置预设已重置'), 'success');
    window.scaleupRenderMechanismBox(_scaleupDetailCache);
  });
};

// ── P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）───────────────
// 迁移纪律：handler 只转调本文件已有的全局函数/业务逻辑，不重写行为；el === 触发元素。
gwRegisterActions({
  'scaleup.retryProjectList': renderScaleupCenter,
  'scaleup.retrySummary': function(id) { return scaleupRenderDashboardBox(id); },
  'scaleup.retryReport': function(id) { return scaleupRenderReportBox(id); },
  'scaleup.retryRisk': function(id) { return scaleupRenderRiskBox(id, !_scaleupArchived() && (!window.isOperatorRole || !window.isOperatorRole())); },
  'scaleup.retryRuns': function(id) { return scaleupRenderRunsBox(id); },
  'scaleup.retryMapping': function() { if (_scaleupMappingContext()) return scaleupRenderFieldMappingBody(); },
  'scaleup.showProjectModal': function () { scaleupShowProjectModal(); },
  'scaleup.selectProject': function (id) { scaleupSelectProject(id); },
  'scaleup.deleteProject': function (id) { scaleupDeleteProject(id); },
  'scaleup.toggleLifecycleMenu': function () { scaleupToggleLifecycleMenu(); },
  'scaleup.lifecycleAction': function (id, action) { scaleupLifecycleAction(id, action); },
  'scaleup.familyPrev': function () { _scaleupFamilyPage = Math.max(1, _scaleupFamilyPage - 1); scaleupRenderFamilySummaryBox(_scaleupProjectId); },
  'scaleup.familyNext': function () { _scaleupFamilyPage++; scaleupRenderFamilySummaryBox(_scaleupProjectId); },
  'scaleup.familyPageSize': function (el) { _scaleupFamilyPageSize = parseInt(el.value, 10); _scaleupFamilyPage = 1; scaleupRenderFamilySummaryBox(_scaleupProjectId); },
  // U7：级别对 + 族标签筛选下拉；族行下钻/清除会联动重渲染下方推演记录列表。
  'scaleup.familyFilterLevel': function (el) { _scaleupFamilyFilterLevel = el.value || ''; _scaleupFamilyPage = 1; scaleupRenderFamilySummaryBox(_scaleupProjectId); },
  'scaleup.familyFilterTag': function (el) { _scaleupFamilyFilterTag = el.value || ''; _scaleupFamilyPage = 1; scaleupRenderFamilySummaryBox(_scaleupProjectId); },
  'scaleup.familyRowClick': function (fromLevel, toLevel, familyTag) {
    var same = _scaleupFamilyRunFilter && _scaleupFamilyRunFilter.from_level === fromLevel && _scaleupFamilyRunFilter.to_level === toLevel && (_scaleupFamilyRunFilter.family_tag || '') === (familyTag || '');
    _scaleupFamilyRunFilter = same ? null : { from_level: fromLevel, to_level: toLevel, family_tag: familyTag || '' };
    scaleupRenderFamilySummaryBox(_scaleupProjectId);
    scaleupRenderRunsBox(_scaleupProjectId);
  },
  'scaleup.familyRowClear': function () {
    _scaleupFamilyRunFilter = null;
    scaleupRenderFamilySummaryBox(_scaleupProjectId);
    scaleupRenderRunsBox(_scaleupProjectId);
  },
  // S4-2c：三页签与放大推演任务
  'scaleup.toggleLegacy': function () { _scaleupLegacyOpen = !_scaleupLegacyOpen; renderScaleupCenter(); },
  'scaleup.legacyPanel': function (key) { _scaleupLegacyPanel = key; renderScaleupCenter(); },
  'scaleup.dedFromChange': function () { scaleupDedLoadBasis(); },
  'scaleup.retryDedBasis': function (id) { if (id === _scaleupProjectId) return scaleupDedLoadBasis(); },
  'scaleup.retryDedList': function (id) { return scaleupRenderDeductionList(id); },
  'scaleup.dedAssess': function () { scaleupDedAssess(); },
  'scaleup.dedStart': function () { scaleupDedStart(); },
  'scaleup.dedOpen': function (taskId) { if (typeof window.viewTaskDetail === 'function') window.viewTaskDetail(taskId); },
  'scaleup.dedStartRow': function (taskId) { if (typeof window.startTaskAnalysis === 'function') window.startTaskAnalysis(taskId); },
  'scaleup.dedFeedback': function (taskId) { if (typeof window.showFeedbackModal === 'function') window.showFeedbackModal(taskId); },
  'scaleup.dedExport': function (taskId, kind, runId) { scaleupDedExport(taskId, kind, runId); },
  'scaleup.focusRunWizard': function () {
    var el = document.getElementById('suFrom');
    if (el && el.scrollIntoView) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    if (el && el.focus) { el.focus(); }
  },
  'scaleup.showLevelModal': function (level) { scaleupShowLevelModal(level); },
  // Q1-B：级别间字段映射（建议 → 人工确认/否决）。写操作各自取一次 scaleup.edit token。
  'scaleup.showFieldMappingModal': function (origin) { return scaleupShowFieldMappingModal(origin); },
  'scaleup.suggestFieldMappings': function () { scaleupSuggestFieldMappings(); },
  'scaleup.confirmFieldMapping': function (mappingId) { scaleupConfirmFieldMapping(mappingId); },
  'scaleup.rejectFieldMapping': function (mappingId) { scaleupRejectFieldMapping(mappingId); },
  'scaleup.setFieldMapping': function () { scaleupSetFieldMapping(); },
  'scaleup.loadTargetFields': function () { scaleupLoadTargetFields(); },
  'scaleup.onBasisTaskChange': function () { scaleupOnBasisTaskChange(); },
  'scaleup.fillCurrentValues': function () { scaleupFillCurrentValues(); },
  'scaleup.run': function () { scaleupRun(); },
  'scaleup.showFamilyTagModal': function (runId) { scaleupShowFamilyTagModal(runId); },
  'scaleup.showActualsModal': function (runId) { scaleupShowActualsModal(runId); },
  'scaleup.showExportReportModal': function (runId) { scaleupShowExportReportModal(runId); },
  // 原内联：document.getElementById('suFamilyTagInput').value = this.value
  'scaleup.familyTagSelectChange': function (el) {
    document.getElementById('suFamilyTagInput').value = el.value;
  },
  'scaleup.closeModal': function () { closeModal(); },
  'scaleup.saveFamilyTag': function (runId) { scaleupSaveFamilyTag(runId); },
  'scaleup.fillActualCandidates': function (runId) { scaleupFillActualCandidates(runId); },
  'scaleup.saveActuals': function (runId) { scaleupSaveActuals(runId); },
  'scaleup.exportFeasibilityReport': function (runId, kind) { scaleupExportFeasibilityReport(runId, kind); },
  'scaleup.runDiff': function () { scaleupRunDiff(); },
  'scaleup.selectRiskRun': function () { scaleupSelectRiskRun(); },
  'scaleup.updateSensHint': function () { scaleupUpdateSensHint(); },
  'scaleup.assessRisk': function () { scaleupAssessRisk(); },
  'scaleup.selectEconRun': function () { scaleupSelectEconRun(); },
  'scaleup.assessEcon': function () { scaleupAssessEcon(); },
  'scaleup.createProject': function () { scaleupCreateProject(); },
  // 原内联：oninput="scaleupFilterProcess(this.value)"
  'scaleup.filterProcessInput': function (el) { scaleupFilterProcess(el.value); },
  'scaleup.saveLevel': function (level) { scaleupSaveLevel(level); },
  'scaleup.showMechanismModal': function (id) { scaleupShowMechanismModal(id); },
  'scaleup.resetMechanismBuiltins': function () { scaleupResetMechanismBuiltins(); },
  'scaleup.toggleMechanismEnabled': function (id, currentEnabled) { scaleupToggleMechanismEnabled(id, currentEnabled); },
  'scaleup.deleteMechanism': function (id, name) { scaleupDeleteMechanism(id, name); },
  'scaleup.mechBindChange': function () { window._mechUpdateEnabledState(); },
  'scaleup.mechFreeTextParse': function () { window._mechFreeTextParse(); },
  'scaleup.mechCriterionChange': function () { window._mechOnCriterionChange(); },
  'scaleup.saveMechanismFromEditor': function (id) { saveMechanismFromEditor(id); },
  'scaleup.mechChooseCandidate': function (idx) { window._mechFreeTextChooseCandidate(idx); },
});
