// ============================================================
// 专家经验中心 — 依赖: app.js 核心工具函数
// ============================================================

var _expPage = 1;
var _expPageSize = 20;
var _expProcesses = [];
var _expRenderSeq = 0;

async function _experienceRequestAdminWriteToken(reason) {
  if (!currentUserInfo || currentUserInfo.role !== 'admin') {
    showToast(t('此操作仅限管理员'), 'error');
    return null;
  }
  return requestCapabilityToken('rule:deleteExpertExperience', reason);
}

function _experienceWriteFailed(res, prefix) {
  if (!res || res.ok !== false) return false;
  showToast(prefix + gwApiErr(res, t('未知错误')), 'error');
  return true;
}

async function renderExperienceCenter() {
  var hostEl = getPageContentEl();
  if (!hostEl) return;
  var _khubTab = window.KnowledgeHub ? window.KnowledgeHub.getTab() : 'experience';
  var el = window.KnowledgeHub ? window.KnowledgeHub.renderShell(hostEl, _khubTab) : hostEl;
  if (!el) return;
  if (_khubTab === 'cases') {
    if (typeof window.renderCaseReviewInto === 'function') {
      return window.renderCaseReviewInto(el);
    }
    el.innerHTML = gwEmpty({ icon: 'alert', title: t('案例复盘模块未加载') });
    return;
  }
  if (_khubTab === 'local-docs') {
    if (window.KnowledgeHub && typeof window.KnowledgeHub.renderLocalDocsInto === 'function') {
      window.KnowledgeHub.renderLocalDocsInto(el);
    }
    return;
  }
  var seq = ++_expRenderSeq;
  var actor = currentUserInfo;
  // 动态计算：让内容行填满可视区域
  _expPageSize = window.calcPageSize ? window.calcPageSize(40, 0) : 16;
  if (!el.querySelector('#expKeyword')) showSkeleton(el, 5);
  if (!_expFilter) _expFilter = { keyword: '', experience_type: '', enabled: '' };
  var allExp = [];
  try { allExp = await window.api.rule.listExpertExperiences(); } catch (e) { /* ignore */ }
  try {
    var _processResult = await window.api.graph.listProcesses();
    _expProcesses = (_processResult && _processResult.ok && Array.isArray(_processResult.data)) ? _processResult.data : (Array.isArray(_processResult) ? _processResult : []);
  } catch (e) { _expProcesses = []; }
  if (seq !== _expRenderSeq || actor !== currentUserInfo || currentPage !== 'page-experience-center' || (window.KnowledgeHub && window.KnowledgeHub.getTab() !== 'experience')) return;
  var _unscopedCount = allExp.filter(function(e) { return !e.source_task_id && !e.applicability_scope; }).length;

  var experiences = allExp.filter(function(e) {
    if (_expFilter.keyword) {
      var kw = _expFilter.keyword.toLowerCase();
      if (e.experience_title.toLowerCase().indexOf(kw) < 0 && e.owner_expert_name.toLowerCase().indexOf(kw) < 0) return false;
    }
    if (_expFilter.experience_type && e.experience_type !== _expFilter.experience_type) return false;
    if (_expFilter.enabled === 'true' && !e.enabled) return false;
    if (_expFilter.enabled === 'false' && e.enabled) return false;
    return true;
  });

  var totalExp = experiences.length;
  var totalExpPages = Math.max(1, Math.ceil(totalExp / _expPageSize));
  if (_expPage > totalExpPages) _expPage = 1;
  var expOffset = (_expPage - 1) * _expPageSize;
  var expDisplay = experiences.slice(expOffset, expOffset + _expPageSize);

  var filterBar = '<div class="filters">' +
    '<input class="gw-input" style="width:180px" placeholder="' + escapeHtml(t('搜索标题/专家...')) + '" ' +
      'id="expKeyword" value="' + escapeHtml(_expFilter.keyword) + '" ' +
      gwAction.on('input', 'exp.filterKeywordInput') + '>' +
    '<select class="gw-select" style="width:130px" ' + gwAction.on('change', 'exp.filterTypeChange') + '>' +
      '<option value="">' + t('全部类型') + '</option>' +
      Object.keys(experienceTypeLabels).map(function(k) {
        return '<option value="' + k + '"' + (_expFilter.experience_type === k ? ' selected' : '') + '>' + t(experienceTypeLabels[k]) + '</option>';
      }).join('') +
    '</select>' +
    '<select class="gw-select" style="width:120px" ' + gwAction.on('change', 'exp.filterEnabledChange') + '>' +
      '<option value="">' + t('全部状态') + '</option>' +
      '<option value="true"' + (_expFilter.enabled === 'true' ? ' selected' : '') + '>' + t('启用') + '</option>' +
      '<option value="false"' + (_expFilter.enabled === 'false' ? ' selected' : '') + '>' + t('禁用') + '</option>' +
    '</select>' +
    '<span class="text-sm text-gray-400">' + t('共 {n} / {total} 条', { n: totalExp, total: allExp.length }) + '</span>' +
    '<button class="gw-btn-outline" style="padding:6px 12px;font-size:calc(12px * var(--font-scale))" ' +
      gwAction('exp.resetFilter') + '>' + t('重置') + '</button>' +
  '</div>';

  var html = '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' +
    '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;justify-content:space-between">' +
    filterBar +
    '<button class="gw-btn primary" ' + gwAction('exp.showCreateModal') + '>+ ' + t('创建经验') + '</button>' +
  '</div>';
  if (_unscopedCount) html += '<div class="p-3" style="border-bottom:1px solid var(--border);color:var(--warning);font-size:calc(12px * var(--font-scale))">' +
    escapeHtml(t('未指定适用工艺，暂不参与分析：{n} 条', { n: _unscopedCount })) + '</div>';
  if (totalExp === 0) {
    html += '<div class="table-wrapper flex-1 overflow-auto">' + gwEmpty({ icon: 'bulb', title: allExp.length > 0 ? t('无匹配经验，请调整过滤条件') : t('暂无专家经验') }) + '</div>';
  } else {
    html += '<div class="table-wrapper flex-1 overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr><th>' + t('编码') + '</th><th>' + t('标题') + '</th><th>' + t('类型') + '</th><th>' + t('专家') + '</th><th>' + t('状态') + '</th><th>' + t('日期') + '</th><th>' + t('操作') + '</th></tr></thead><tbody>';
    expDisplay.forEach(function(e) {
      var expDisabled = (e.enabled === 0 || e.enabled === false);
      html += '<tr' + (expDisabled ? ' style="opacity:0.5"' : '') + '>' +
        '<td class="mono text-xs">' + escapeHtml(e.experience_code) + '</td>' +
        '<td>' + escapeHtml(e.experience_title) + (expDisabled ? ' <span class="gw-tag" style="background:rgba(148,163,184,0.15);color:var(--text-muted)">' + t('已停用') + '</span>' : '') +
          ((!e.source_task_id && !e.applicability_scope) ? ' <span class="gw-tag" style="color:var(--warning)">' + t('未指定适用工艺，暂不参与分析') + '</span>' : '') + '</td>' +
        '<td><span class="gw-tag tag-calling">' + escapeHtml(t(experienceTypeLabels[e.experience_type] || e.experience_type)) + '</span></td>' +
        '<td>' + escapeHtml(e.owner_expert_name) + '</td>' +
        '<td><span class="tag ' + (expDisabled ? 'tag-draft' : 'tag-success') + '">' + (expDisabled ? t('禁用') : t('启用')) + '</span></td>' +
        '<td style="color:var(--text-muted);font-size:calc(11px * var(--font-scale));white-space:nowrap">' + (e.created_at ? formatUtcDate(e.created_at) : '—') + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + gwAction('exp.viewDetail', e.id) + '>' + t('详情') + '</button> ' +
          '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + gwAction('exp.editScope', e.id, e.source_task_id ? 'SOURCE' : (e.applicability_scope || ''), e.applicable_process_code || '') + '>' + ((!e.source_task_id && !e.applicability_scope) ? t('指定适用范围') : t('编辑适用范围')) + '</button> ' +
          '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + gwAction('exp.toggleEnabled', e.id, expDisabled ? 0 : 1) + '>' + (expDisabled ? t('启用') : t('禁用')) + '</button> ' +
          '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale));color:var(--danger);border-color:rgba(239,68,68,0.4)" ' + gwAction('exp.delete', e.id) + '>' + t('删除') + '</button>' +
        '</td>' +
      '</tr>';
    });
    html += '</tbody></table></div>';
    {
      html += '<div class="pagination p-4 border-t" style="display:flex;align-items:center;justify-content:flex-end;gap:8px">' +
        '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('第 {p} / {n} 页，共 {total} 条', { p: _expPage, n: totalExpPages, total: totalExp }) + '</span>' +
        (_expPage > 1 ? '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + gwAction('exp.pagePrev') + '>' + t('上一页') + '</button>' : '') +
        (_expPage < totalExpPages ? '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + gwAction('exp.pageNext') + '>' + t('下一页') + '</button>' : '') +
      '</div>';
    }
  }
  html += '</div></div>';
  el.innerHTML = html;
}

// 过滤栏关键词输入防抖 handler 独立成具名函数（而非内联进 gwRegisterActions 的对象字面量）：
// 其内部 Promise.resolve(...).then(function(){...}) 若直接写在注册表里，嵌套的 `});` 会被
// test/v57-p14-action-delegation.js 的非贪婪正则误判为 gwRegisterActions({...}) 的提前收尾，
// 导致其后所有 action 注册被"看丢"（静态契约误报）。抽成具名函数从根上避免这个嵌套收尾。
// 原 oninput 防抖闭包行为原样保留：300ms 防抖 + 回填 keyword + page 归零 + 重渲染 + 光标复位。
function _expFilterKeywordInputHandler() {
  clearTimeout(_expFilterTimer);
  _expFilterTimer = setTimeout(function () {
    _expFilter.keyword = document.getElementById('expKeyword').value;
    _expPage = 1;
    Promise.resolve(renderExperienceCenter()).then(function () {
      var e = document.getElementById('expKeyword');
      if (e) { e.focus(); e.setSelectionRange(e.value.length, e.value.length); }
    });
  }, 300);
}

// B6: 分步创建专家经验（Step 1 基础信息 / Step 2 条件动作 / Step 3 正文）
window._expStep = 1;
window._expData = {};

function _expStepBar(current) {
  var steps = [t('基础信息'), t('条件与动作'), t('经验正文')];
  return '<div style="display:flex;align-items:center;gap:0;margin-bottom:20px">' +
    steps.map(function(label, i) {
      var n = i + 1;
      var done = n < current, active = n === current;
      var circleStyle = 'width:22px;height:22px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:calc(11px * var(--font-scale));font-weight:700;flex-shrink:0;';
      circleStyle += done ? 'background:var(--accent);color:var(--color-legacy-fff);' : (active ? 'background:var(--accent);color:var(--color-legacy-fff);' : 'background:var(--border);color:var(--text-muted);');
      var lineStyle = 'flex:1;height:2px;background:' + (done ? 'var(--accent)' : 'var(--border)') + ';';
      return (i > 0 ? '<div style="' + lineStyle + '"></div>' : '') +
        '<div style="display:flex;flex-direction:column;align-items:center;gap:3px">' +
          '<div style="' + circleStyle + '">' + (done ? '✓' : n) + '</div>' +
          '<span style="font-size:calc(9px * var(--font-scale));color:' + (active ? 'var(--accent)' : 'var(--text-muted)') + ';white-space:nowrap">' + label + '</span>' +
        '</div>';
    }).join('') +
  '</div>';
}

function _expRenderStep() {
  var s = window._expStep;
  var d = window._expData;
  var bar = _expStepBar(s);
  var body = '', footer = '';
  if (s === 1) {
    body = bar +
      '<div class="form-group"><label class="form-label">' + t('经验标题') + ' <span style="color:var(--danger)">*</span></label><input class="form-input" id="ceTitle" placeholder="' + escapeHtml(t('如 反应温度偏高时的调优策略')) + '" value="' + escapeHtml(d.experience_title || '') + '"></div>' +
      '<div class="form-row">' +
        '<div class="form-group"><label class="form-label">' + t('经验类型') + '</label><select class="form-select" id="ceType">' +
          Object.keys(experienceTypeLabels).map(function(k) { return '<option value="' + k + '"' + (d.experience_type === k ? ' selected' : '') + '>' + t(experienceTypeLabels[k]) + '</option>'; }).join('') +
        '</select></div>' +
        '<div class="form-group"><label class="form-label">' + t('专家姓名') + ' <span style="color:var(--danger)">*</span></label><input class="form-input" id="ceOwner" placeholder="' + escapeHtml(t('输入专家姓名')) + '" value="' + escapeHtml(d.owner_expert_name || '') + '"></div>' +
      '</div>';
    body += '<div class="form-group"><label class="form-label">' + t('适用范围') + ' <span style="color:var(--danger)">*</span></label>' +
      '<select class="form-select" id="ceApplicability"><option value=""' + (!d.applicability_scope ? ' selected' : '') + '>' + t('请选择适用范围') + '</option>' +
      '<option value="ALL"' + (d.applicability_scope === 'ALL' ? ' selected' : '') + '>' + t('所有工艺（通用）') + '</option>' +
      _expProcesses.map(function(p) { return '<option value="PROCESS:' + escapeHtml(p.process_code) + '"' + (d.applicability_scope === 'PROCESS' && d.applicable_process_code === p.process_code ? ' selected' : '') + '>' + escapeHtml((p.process_name || p.process_code) + ' · ' + p.process_code) + '</option>'; }).join('') +
      '</select></div>';
    footer = '<button class="btn btn-outline" ' + gwAction('exp.closeDrawer') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('exp.stepNext') + '>' + t('下一步 →') + '</button>';
  } else if (s === 2) {
    body = bar +
      '<div class="form-group"><label class="form-label">' + t('触发条件') + '</label><input class="form-input" id="ceTrigger" placeholder="' + escapeHtml(t('如 温度超过85℃')) + '" value="' + escapeHtml(d.trigger_condition || '') + '"></div>' +
      '<div class="form-group"><label class="form-label">' + t('推荐动作') + ' <span style="color:var(--danger)">*</span></label><textarea class="form-textarea" id="ceAction" style="min-height:80px;resize:vertical" placeholder="' + escapeHtml(t('描述推荐的操作步骤')) + '">' + escapeHtml(d.recommended_action || '') + '</textarea></div>' +
      '<div class="form-group"><label class="form-label">' + t('禁止动作') + '</label><textarea class="form-textarea" id="ceForbidden" style="min-height:60px;resize:vertical" placeholder="' + escapeHtml(t('描述应避免的操作（可选）')) + '">' + escapeHtml(d.forbidden_action || '') + '</textarea></div>' +
      '<div class="form-row">' +
        '<div class="form-group"><label class="form-label">' + t('成功信号') + '</label><input class="form-input" id="ceSuccess" placeholder="' + escapeHtml(t('如 温度回落至正常范围')) + '" value="' + escapeHtml(d.success_signal || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">' + t('风险信号') + '</label><input class="form-input" id="ceRisk" placeholder="' + escapeHtml(t('如 温度持续上升（可选）')) + '" value="' + escapeHtml(d.risk_signal || '') + '"></div>' +
      '</div>';
    footer = '<button class="btn btn-outline" ' + gwAction('exp.stepPrev') + '>' + t('← 上一步') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('exp.stepNext') + '>' + t('下一步 →') + '</button>';
  } else {
    body = bar +
      '<div class="form-group"><label class="form-label">' + t('经验正文') + ' <span style="color:var(--danger)">*</span></label>' +
        '<p style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:6px">' + t('详细描述经验内容、背景、适用场景等') + '</p>' +
        '<textarea class="form-textarea" id="ceBody" style="min-height:220px;resize:vertical" placeholder="' + escapeHtml(t('详细描述经验内容')) + '">' + escapeHtml(d.experience_body || '') + '</textarea>' +
      '</div>';
    footer = '<button class="btn btn-outline" ' + gwAction('exp.stepPrev') + '>' + t('← 上一步') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('exp.submitForm') + '>' + t('创建经验') + '</button>';
  }
  showDrawer(t('创建专家经验'), body, footer);
}

function _expSaveStep() {
  var s = window._expStep;
  var d = window._expData;
  var g = function(id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; };
  if (s === 1) {
    d.experience_title = g('ceTitle');
    d.experience_type = (document.getElementById('ceType') || {}).value || Object.keys(experienceTypeLabels)[0];
    d.owner_expert_name = g('ceOwner');
    var applicability = (document.getElementById('ceApplicability') || {}).value || '';
    d.applicability_scope = applicability === 'ALL' ? 'ALL' : (applicability.indexOf('PROCESS:') === 0 ? 'PROCESS' : '');
    d.applicable_process_code = applicability.indexOf('PROCESS:') === 0 ? applicability.slice(8) : null;
  } else if (s === 2) {
    d.trigger_condition = g('ceTrigger');
    d.recommended_action = g('ceAction');
    d.forbidden_action = g('ceForbidden');
    d.success_signal = g('ceSuccess');
    d.risk_signal = g('ceRisk');
  } else {
    d.experience_body = g('ceBody');
  }
}

window.showCreateExperienceModal = function() {
  window._expStep = 1;
  window._expData = {};
  _expRenderStep();
};

window.expStepNext = function() {
  _expSaveStep();
  var d = window._expData;
  if (window._expStep === 1) {
    if (!d.experience_title) { showToast(t('请填写经验标题'), 'error'); return; }
    if (!d.owner_expert_name) { showToast(t('请填写专家姓名'), 'error'); return; }
    if (!d.applicability_scope || (d.applicability_scope === 'PROCESS' && !d.applicable_process_code)) { showToast(t('请选择适用范围'), 'error'); return; }
  } else if (window._expStep === 2) {
    if (!d.recommended_action) { showToast(t('请填写推荐动作'), 'error'); return; }
  }
  window._expStep++;
  _expRenderStep();
};

window.expStepPrev = function() {
  _expSaveStep();
  window._expStep--;
  _expRenderStep();
};

window.submitExpForm = async function() {
  _expSaveStep();
  var d = window._expData;
  if (!d.experience_body) { showToast(t('请填写经验正文'), 'error'); return; }
  // 自动生成经验编码（B1修复：覆盖所有类型）
  var _typePrefix = {
    raw_material:'RM', stage:'ST', equipment:'EQ', tuning:'TU', abnormal:'AB', strategy:'SR',
    operating_experience:'OE', process_optimization:'PO', fault_diagnosis:'FD', safety_warning:'SW',
    quality_control:'QC', energy_saving:'ES'
  };
  var _prefix = _typePrefix[d.experience_type] || 'EX';
  var _code = 'EXP_' + _prefix + '_' + Date.now().toString().slice(-8);
  if (!_code || typeof _code !== 'string') { showToast(t('无法生成经验编码，请刷新后重试'), 'error'); return; }
  var data = {
    experience_code: _code,
    experience_title: d.experience_title,
    experience_type: d.experience_type,
    applicability_scope: d.applicability_scope,
    applicable_process_code: d.applicable_process_code,
    owner_expert_name: d.owner_expert_name,
    trigger_condition: d.trigger_condition || null,
    recommended_action: d.recommended_action,
    forbidden_action: d.forbidden_action || null,
    success_signal: d.success_signal || null,
    risk_signal: d.risk_signal || null,
    experience_body: d.experience_body,
    enabled: true
  };
  var token = await _experienceRequestAdminWriteToken(t('修改专家经验库会影响后续建议生成，请二次验证'));
  if (!token) return;
  try {
    var res = await window.api.rule.createExpertExperience(data, token);
    if (_experienceWriteFailed(res, t('创建失败: '))) return;
    closeDrawer();
    showToast(t('专家经验创建成功'), 'success');
    renderExperienceCenter();
  } catch (e) { showToast(t('创建失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.createExperience = window.submitExpForm;

window.toggleAccordion = function(id) {
  var body = document.getElementById(id);
  var icon = document.getElementById(id + '_icon');
  if (!body) return;
  var open = body.style.display !== 'none';
  body.style.display = open ? 'none' : 'block';
  if (icon) icon.style.transform = open ? 'rotate(-90deg)' : 'rotate(0deg)';
};

function _expAccordion(label, contentHtml, defaultOpen, color) {
  var id = 'acc_' + Math.random().toString(36).slice(2);
  var headerStyle = 'display:flex;align-items:center;justify-content:space-between;padding:8px 12px;cursor:pointer;background:var(--bg-hover);border-radius:var(--radius-sm);margin-top:8px;user-select:none';
  var iconStyle = 'font-size:calc(11px * var(--font-scale));color:var(--text-muted);transition:transform 0.2s;transform:' + (defaultOpen ? 'rotate(0deg)' : 'rotate(-90deg)');
  return '<div>' +
    '<div style="' + headerStyle + '" ' + gwAction('exp.toggleAccordion', id) + '>' +
      '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;' + (color ? 'color:' + color + ';' : '') + '">' + label + '</span>' +
      '<span id="' + id + '_icon" style="' + iconStyle + '">▾</span>' +
    '</div>' +
    '<div id="' + id + '" style="padding:8px 12px 4px;font-size:calc(12px * var(--font-scale));display:' + (defaultOpen ? 'block' : 'none') + '">' + contentHtml + '</div>' +
  '</div>';
}

/* 详情弹窗正文块（专家经验 #27 / 案例复盘 #28 共用）。
   isPrimary=true 时作为主体块（更大最小高度，置顶展示）。contentHtml 须已转义。 */
function _detailBodyBlock(title, contentHtml, isPrimary) {
  return '<div class="detail-body-block' + (isPrimary ? ' is-primary' : '') + '">' +
    '<div class="block-title">' + title + '</div>' +
    '<div class="block-content">' + contentHtml + '</div>' +
  '</div>';
}
window._detailBodyBlock = _detailBodyBlock;

window.viewExperienceDetail = async function(expId) {
  try {
    var exp = await window.api.rule.getExpertExperienceDetail(expId);
    // 元信息紧凑横排（小字号）
    var body = '<div class="detail-meta-row">' +
      '<div class="meta-item"><span class="label">' + t('经验编码') + '</span><span class="value">' + escapeHtml(exp.experience_code) + '</span></div>' +
      '<div class="meta-item"><span class="label">' + t('经验类型') + '</span><span class="value">' + escapeHtml(t(experienceTypeLabels[exp.experience_type] || exp.experience_type)) + '</span></div>' +
      '<div class="meta-item"><span class="label">' + t('专家') + '</span><span class="value">' + escapeHtml(exp.owner_expert_name) + '</span></div>' +
      '<div class="meta-item"><span class="label">' + t('状态') + '</span><span class="value"><span class="tag ' + (exp.enabled ? 'tag-success' : 'tag-draft') + '">' + (exp.enabled ? t('启用') : t('禁用')) + '</span></span></div>' +
    '</div>';
    // 经验正文为主体，置顶且直接可见
    if (exp.experience_body) body += _detailBodyBlock(t('经验正文'), escapeHtml(exp.experience_body), true);
    if (exp.trigger_condition) body += _detailBodyBlock(t('触发条件'), escapeHtml(exp.trigger_condition));
    if (exp.recommended_action) body += _detailBodyBlock(t('推荐动作'), escapeHtml(exp.recommended_action));
    if (exp.forbidden_action) body += _detailBodyBlock(t('禁止动作'), '<span style="color:var(--danger)">' + escapeHtml(exp.forbidden_action) + '</span>');
    if (exp.success_signal) body += _detailBodyBlock(t('成功信号'), '<span style="color:var(--success)">' + escapeHtml(exp.success_signal) + '</span>');
    if (exp.risk_signal) body += _detailBodyBlock(t('风险信号'), '<span style="color:var(--warning)">' + escapeHtml(exp.risk_signal) + '</span>');
    showModal(t('专家经验详情 — ') + escapeHtml(exp.experience_title), body, '<button class="btn btn-outline" ' + gwAction('exp.closeModal') + '>' + t('关闭') + '</button>', true);
  } catch (e) { showToast(t('获取经验详情失败'), 'error'); }
};

// F8 修复：专家经验启用/禁用状态切换
window.toggleExperienceEnabled = async function(expId, currentEnabled) {
  var newEnabled = currentEnabled ? 0 : 1;
  var token = await _experienceRequestAdminWriteToken(t('启用或禁用专家经验会影响后续建议生成，请二次验证'));
  if (!token) return;
  try {
    var res = await window.api.rule.updateExpertExperience(expId, { enabled: newEnabled }, token);
    if (_experienceWriteFailed(res, t('操作失败: '))) return;
    showToast(newEnabled ? t('经验已启用') : t('经验已禁用'), 'success');
    renderExperienceCenter();
  } catch (e) { showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.editExperienceScope = async function(expId, currentScope, currentProcessCode) {
  if (currentScope === 'SOURCE') { showToast(t('来源任务派生经验的适用工艺由来源任务确定'), 'error'); return; }
  var processes = _expProcesses || [];
  var body = '<div class="form-group"><label class="form-label">' + t('适用范围') + '</label><select class="form-select" id="editExpScope">' +
    '<option value=""' + (!currentScope ? ' selected' : '') + '>' + t('请选择适用范围') + '</option>' +
    '<option value="ALL"' + (currentScope === 'ALL' ? ' selected' : '') + '>' + t('所有工艺（通用）') + '</option>' +
    processes.map(function(p) { return '<option value="PROCESS:' + escapeHtml(p.process_code) + '"' + (currentScope === 'PROCESS' && currentProcessCode === p.process_code ? ' selected' : '') + '>' + escapeHtml((p.process_name || p.process_code) + ' · ' + p.process_code) + '</option>'; }).join('') +
    '</select></div>';
  showModal(t('指定适用范围'), body, '<button class="btn btn-outline" ' + gwAction('exp.closeModal') + '>' + t('取消') + '</button> <button class="btn btn-primary" ' + gwAction('exp.saveScope', expId) + '>' + t('保存') + '</button>');
};

window.saveExperienceScope = async function(expId) {
  var selected = (document.getElementById('editExpScope') || {}).value || '';
  var data = selected === 'ALL' ? { applicability_scope: 'ALL', applicable_process_code: null } :
    (selected.indexOf('PROCESS:') === 0 ? { applicability_scope: 'PROCESS', applicable_process_code: selected.slice(8) } : null);
  if (!data) { showToast(t('请选择适用范围'), 'error'); return; }
  var token = await _experienceRequestAdminWriteToken(t('修改专家经验库会影响后续建议生成，请二次验证'));
  if (!token) return;
  try {
    var res = await window.api.rule.updateExpertExperience(expId, data, token);
    if (_experienceWriteFailed(res, t('保存失败: '))) return;
    closeModal(); showToast(t('适用范围已保存'), 'success'); renderExperienceCenter();
  } catch (e) { showToast(t('保存失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// #12: 删除专家经验（Capability Token 二次确认）
window.deleteExpertExperience = function(expId) {
  showConfirmModal(t('确定删除该专家经验？此操作不可撤销。'), async function() {
    var token = await requestCapabilityToken('rule:deleteExpertExperience', t('删除专家经验会影响经验复用与建议生成，请二次验证'));
    if (!token) return;
    try {
      var res = await window.api.rule.deleteExpertExperience(expId, token);
      if (res && res.ok === false) { showToast(t('删除失败: ') + gwApiErr(res, t('未知错误')), 'error'); return; }
      showToast(t('专家经验已删除'), 'success');
      renderExperienceCenter();
    } catch (e) { showToast(t('删除失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

// B4: 状态记忆
window['leave_page-experience-center'] = function() {
  if (typeof window['leave_page-case-review'] === 'function') {
    window['leave_page-case-review']();
  }
};
window['getPageState_page-experience-center'] = function() {
  var kdState = window.KnowledgeHub ? window.KnowledgeHub.getLocalDocsState() : null;
  return {
    knowledgeTab: window.KnowledgeHub ? window.KnowledgeHub.getTab() : 'experience',
    page: _expPage,
    filter: _expFilter ? { keyword: _expFilter.keyword, experience_type: _expFilter.experience_type, enabled: _expFilter.enabled } : null,
    kdPage: kdState ? kdState.page : 1,
    kdKeyword: kdState ? kdState.keyword : '',
    kdType: kdState ? kdState.docType : ''
  };
};
window['applyPageState_page-experience-center'] = function(s) {
  if (!s) return;
  if (s.knowledgeTab && window.KnowledgeHub) window.KnowledgeHub.setTab(s.knowledgeTab);
  if (window.KnowledgeHub) window.KnowledgeHub.applyLocalDocsState(s);
  if (s.page > 1) _expPage = s.page;
  if (s.filter && _expFilter) {
    if (s.filter.keyword) _expFilter.keyword = s.filter.keyword;
    if (s.filter.experience_type) _expFilter.experience_type = s.filter.experience_type;
    if (s.filter.enabled) _expFilter.enabled = s.filter.enabled;
  }
  renderExperienceCenter();
};

// ── P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）───────────────
// 迁移纪律：handler 只转调本文件已有的全局函数/业务逻辑，不重写行为；el === 触发元素。
gwRegisterActions({
  // 过滤栏（原 oninput 防抖闭包已抽成具名函数 _expFilterKeywordInputHandler，理由见其上方注释）
  'exp.filterKeywordInput': _expFilterKeywordInputHandler,
  // 原多语句内联：回填 experience_type + page 归零 + 重渲染
  'exp.filterTypeChange': function (el) { _expFilter.experience_type = el.value; _expPage = 1; renderExperienceCenter(); },
  // 原多语句内联：回填 enabled + page 归零 + 重渲染
  'exp.filterEnabledChange': function (el) { _expFilter.enabled = el.value; _expPage = 1; renderExperienceCenter(); },
  // 原多语句内联：重置过滤对象 + page 归零 + 重渲染
  'exp.resetFilter': function () { _expFilter = { keyword: '', experience_type: '', enabled: '' }; _expPage = 1; renderExperienceCenter(); },

  'exp.showCreateModal': function () { showCreateExperienceModal(); },
  'exp.viewDetail': function (expId) { viewExperienceDetail(expId); },
  'exp.toggleEnabled': function (expId, currentEnabled) { toggleExperienceEnabled(expId, currentEnabled); },
  'exp.editScope': function (expId, currentScope, currentProcessCode) { editExperienceScope(expId, currentScope, currentProcessCode); },
  'exp.saveScope': function (expId) { saveExperienceScope(expId); },
  'exp.delete': function (expId) { deleteExpertExperience(expId); },
  // 原多语句内联：_expPage--/++ 紧跟整页重渲染
  'exp.pagePrev': function () { _expPage--; renderExperienceCenter(); },
  'exp.pageNext': function () { _expPage++; renderExperienceCenter(); },

  // 分步创建抽屉
  'exp.closeDrawer': function () { closeDrawer(); },
  'exp.stepNext': function () { expStepNext(); },
  'exp.stepPrev': function () { expStepPrev(); },
  'exp.submitForm': function () { submitExpForm(); },

  // 手风琴折叠（原 onclick 用 gwOnArg 包裹 id；gwAction 自带属性转义，无需再套）
  'exp.toggleAccordion': function (id) { toggleAccordion(id); },

  'exp.closeModal': function () { closeModal(); },
});
