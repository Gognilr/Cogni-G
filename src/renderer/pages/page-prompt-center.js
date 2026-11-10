// ============================================================
// 提示词中心 — 依赖: app.js 核心工具函数
// ============================================================

// 加载模板数据到 promptCenterState（供独立页面与审计中心 Tab 复用）
async function loadPromptTemplates() {
  try {
    var result = await window.api.prompt.listTemplates();
    promptCenterState.templates = Array.isArray(result) ? result : (result && result.templates ? result.templates : []);
  } catch (e) {
    promptCenterState.templates = [];
  }
  promptCenterState.selectedTemplate = null;
  promptCenterState.versions = [];
}

// 构建提示词中心双栏面板 HTML（嵌入式：不含 page-container 外壳，自带高度，供审计中心 Tab 复用）
function buildPromptCenterPaneHtml() {
  return '<div class="data-panel flex overflow-hidden" style="height:calc(100vh - 220px);min-height:420px">' +
    '<div style="width:260px;flex-shrink:0;border-right:1px solid var(--color-border-base);overflow-y:auto;padding:12px;font-size:calc(12px * var(--font-scale))" id="pcLeft">' + renderPromptTemplateList() + '</div>' +
    '<div style="flex:1;overflow-y:auto;padding:20px" id="pcRight">' +
      gwEmpty({ icon: 'list', title: t('请选择左侧模板查看详情') }) +
    '</div>' +
  '</div>';
}

var _pcActiveTab = 'templates';

async function renderPromptCenter() {
  var el = getPageContentEl();
  if (!el) return;
  showSkeleton(el, 4);
  await loadPromptTemplates();
  // #18: 首次进入若无选中模板，自动选第一条，避免右侧空荡
  var _tpls = promptCenterState.templates;
  if (_pcActiveTab === 'templates' && _tpls.length > 0 && !promptCenterState.selectedTemplate) {
    try {
      var _d = await window.api.prompt.getTemplateDetail(_tpls[0].template_code);
      promptCenterState.selectedTemplate = _d;
      var _vs = await window.api.prompt.listVersions(_tpls[0].template_code);
      promptCenterState.versions = Array.isArray(_vs) ? _vs : [];
    } catch (e) { /* 预选失败不阻断 */ }
  }
  // V6.8 S1-9（R23）：软件升级带来新的出厂版本、而某个模板当前用的是客户自建版本时，顶部提示，不自动覆盖
  var _factoryNotices = [];
  try {
    var _fnRes = await window.api.prompt.getFactoryNotices();
    _factoryNotices = (_fnRes && _fnRes.ok && Array.isArray(_fnRes.data)) ? _fnRes.data : [];
  } catch (e) { _factoryNotices = []; }
  el.innerHTML =
    '<div class="page-container flex-col h-full">' +
    _factoryNoticeBannerHtml(_factoryNotices) +
    // V6.7 I1：这两个页签原本自己用内联三元拼「主色 + 下划线」，是全仓库第四套页签写法，
    // 改 CSS 时改不到它（`.tab-btn` 这个类在 styles.css 里根本没有规则）。现改用与
    // 模型治理/备份中心同一套 `pm-tab-bar` / `pm-tab-btn`，选中态由 CSS 统一给。
    '<div class="pm-tab-bar">' +
      '<button class="pm-tab-btn' + (_pcActiveTab === 'templates' ? ' pm-tab-active' : '') + '" ' + gwAction('prompt.switchTab', 'templates') + '>' + t('骨架模板') + '</button>' +
      '<button class="pm-tab-btn' + (_pcActiveTab === 'domain' ? ' pm-tab-active' : '') + '" ' + gwAction('prompt.switchTab', 'domain') + '>' + t('工艺领域提示词') + '</button>' +
    '</div>' +
    '<div id="pcTabContent" style="flex:1;overflow:hidden;display:flex;flex-direction:column">' +
      (_pcActiveTab === 'templates' ? _buildPromptTemplatesTab() : '') +
      (_pcActiveTab === 'domain' ? '<div id="pcDomainWrap" style="flex:1;overflow-y:auto"></div>' : '') +
    '</div>' +
    '</div>';
  if (_pcActiveTab === 'domain') {
    renderDomainBlockPanel();
  }
}

function _factoryNoticeBannerHtml(notices) {
  if (!notices || !notices.length) return '';
  var names = notices.map(function(n) { return escapeHtml(n.template_name || n.template_code); }).join('、');
  return '<div role="status" style="display:flex;align-items:center;gap:10px;padding:9px 12px;margin-bottom:10px;border:1px solid var(--warning,#EF9F27);border-radius:6px;background:color-mix(in srgb, var(--warning) 8%, transparent);font-size:calc(12px * var(--font-scale))">' +
    '<span style="flex:1">' + window.t('有新的出厂版本，可对比后决定：') + names + '。' +
      window.t('你正在使用的是本厂版本，系统不会自动替换；可在版本列表里对比出厂版本，或点「恢复出厂」。') + '</span>' +
    '<button class="btn btn-outline btn-sm" ' + gwAction('prompt.ackFactoryNotices') + '>' + window.t('知道了') + '</button>' +
  '</div>';
}

// 最新出厂版本号：出厂版本里「出厂版本 rN」最大者（历史首版视为 r1）
function _pcLatestFactoryVersionNo(versions) {
  var best = null, bestRev = -1;
  (versions || []).forEach(function(v) {
    if (!v.is_system_seed) return;
    var m = /^出厂版本 r(\d+)/.exec(String(v.version_note || ''));
    var rev = m ? parseInt(m[1], 10) : 1;
    var no = parseInt(String(v.version_no).replace(/^v/i, ''), 10) || 0;
    if (rev > bestRev || (rev === bestRev && no > (parseInt(String(best).replace(/^v/i, ''), 10) || 0))) { bestRev = rev; best = v.version_no; }
  });
  return best;
}

function _buildPromptTemplatesTab() {
  return '<div class="data-panel flex-1 flex overflow-hidden" style="height:calc(100vh - 180px)">' +
    '<div style="width:260px;flex-shrink:0;border-right:1px solid var(--color-border-base);overflow-y:auto;padding:12px;font-size:calc(12px * var(--font-scale))" id="pcLeft">' + renderPromptTemplateList() + '</div>' +
    '<div style="flex:1;overflow-y:auto;padding:20px" id="pcRight">' +
      gwEmpty({ icon: 'list', title: t('请选择左侧模板查看详情') }) +
    '</div>' +
    '</div>';
}

window.pcSwitchTab = function(tab) {
  _pcActiveTab = tab;
  renderPromptCenter();
};

function renderPromptTemplateList() {
  var templates = promptCenterState.templates;
  var html = '<div class="section-title">' + t('提示词模板') + '</div>';
  if (templates.length === 0) {
    html += '<div style="padding:20px;text-align:center;color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + t('暂无模板') + '</div>';
  } else {
    templates.forEach(function(t) {
      var isSelected = promptCenterState.selectedTemplate && promptCenterState.selectedTemplate.template_code === t.template_code;
      html += '<div class="tree-item' + (isSelected ? ' selected' : '') + '" ' + gwAction('prompt.selectTemplate', t.template_code) + '>' +
        '<span class="tree-icon">' + window.icon('edit', { size: 14 }) + '</span>' +
        '<span>' + escapeHtml(window.t(t.template_name)) + '</span>' +
        (t.is_default ? '<span class="seed-badge">' + window.t('默认') + '</span>' : '') +
      '</div>';
    });
  }
  return html;
}

window.selectPromptTemplate = async function(templateCode) {
  promptCenterState.diffVersions = [];
  try {
    var detail = await window.api.prompt.getTemplateDetail(templateCode);
    promptCenterState.selectedTemplate = detail;
    var versions = await window.api.prompt.listVersions(templateCode);
    promptCenterState.versions = Array.isArray(versions) ? versions : [];
    // P5-1：胜率统计（可选加载，失败不影响主流程）
    try {
      var winRates = await window.api.prompt.getVersionWinRates(templateCode);
      promptCenterState.winRates = {};
      if (Array.isArray(winRates)) {
        winRates.forEach(function(wr) { promptCenterState.winRates[wr.version_no] = wr; });
      }
    } catch (e2) { promptCenterState.winRates = {}; }
  } catch (e) {
    promptCenterState.selectedTemplate = null;
    promptCenterState.versions = [];
    promptCenterState.winRates = {};
  }
  var leftEl = document.getElementById('pcLeft');
  var rightEl = document.getElementById('pcRight');
  if (leftEl) leftEl.innerHTML = renderPromptTemplateList();
  if (rightEl) rightEl.innerHTML = renderPromptTemplateDetail();
};

var _promptVersionPage = 1, _promptVersionPageSize = 12;
function renderPromptTemplateDetail() {
  var t = promptCenterState.selectedTemplate;
  if (!t) return gwEmpty({ icon: 'list', title: window.t('请选择模板') });
  var html = '<div class="data-panel">' +
    '<div class="data-panel-head">' +
      '<div class="data-panel-title">' + escapeHtml(window.t(t.template_name)) + ' <span style="font-weight:400;font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-left:6px">' + escapeHtml(t.template_code) + ' · ' + escapeHtml(window.t(taskTypeLabels[t.task_type] || t.task_type)) + '</span></div>' +
    '</div>';
  if (t.description) {
    html += '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:16px">' + escapeHtml(window.t(t.description)) + '</p>';
  }
  html += '<div class="detail-grid" style="margin-bottom:16px">' +
    '<div class="detail-item"><div class="label">' + window.t('活跃版本') + '</div><div class="value">' + escapeHtml(t.active_version_no || '-') + '</div></div>' +
    '<div class="detail-item"><div class="label">' + window.t('状态') + '</div><div class="value"><span class="tag ' + (t.enabled ? 'tag-success' : 'tag-draft') + '">' + (t.enabled ? window.t('启用') : window.t('禁用')) + '</span></div></div>' +
  '</div>';
  var diffSel = promptCenterState.diffVersions || [];
  html += '<div class="section-title" style="display:flex;align-items:center;gap:8px">' + window.t('版本列表') +
    (diffSel.length === 2 ?
      '<button class="btn btn-primary btn-xs" ' + gwAction('prompt.showVersionDiff', t.template_code, diffSel[0], diffSel[1]) + '>' + window.t('对比') + ' v' + escapeHtml(diffSel[0]) + ' vs v' + escapeHtml(diffSel[1]) + '</button>' :
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);font-weight:400">' + window.t('勾选 2 个版本可对比差异') + '</span>') +
  '</div>';
  var versions = promptCenterState.versions;
  if (versions.length === 0) {
    html += '<div class="empty-state" style="padding:20px"><p>' + window.t('暂无版本') + '</p></div>';
  } else {
    var pvTotal = versions.length;
    var pvTotalPages = Math.max(1, Math.ceil(pvTotal / _promptVersionPageSize));
    if (_promptVersionPage > pvTotalPages) _promptVersionPage = 1;
    var pvPaged = versions.slice((_promptVersionPage - 1) * _promptVersionPageSize, _promptVersionPage * _promptVersionPageSize);
    var winRates = promptCenterState.winRates || {};
    pvPaged.forEach(function(v) {
      var checked = diffSel.indexOf(v.version_no) >= 0;
      var wr = winRates[v.version_no];
      var winRateHtml = '';
      if (wr) {
        if (wr.call_count === 0) {
          winRateHtml = '<span style="color:var(--text-muted);font-size:calc(10px * var(--font-scale))">' + window.t('暂无调用') + '</span>';
        } else if (wr.win_rate === null) {
          winRateHtml = '<span style="color:var(--text-muted);font-size:calc(10px * var(--font-scale))">' + window.t('样本不足（') + escapeHtml(wr.call_count) + '）</span>';
        } else {
          var wrColor = wr.win_rate >= 70 ? 'var(--success)' : (wr.win_rate >= 40 ? 'var(--warning)' : 'var(--danger)');
          winRateHtml = '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + window.t('采纳率 ') + '</span>' +
            '<b style="color:' + wrColor + ';font-size:calc(11px * var(--font-scale))">' + escapeHtml(wr.win_rate) + '%</b>' +
            '<span style="color:var(--text-muted);font-size:calc(10px * var(--font-scale))"> · ' + wr.call_count + window.t('条') +
            (wr.avg_confidence !== null ? window.t(' · 置信度 ') + escapeHtml(wr.avg_confidence) + '%' : '') + '</span>';
        }
      }
      html += '<div class="version-list-item' + (v.is_system_seed ? ' seed' : '') + '">' +
        '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin-right:4px" title="' + window.t('勾选以对比') + '">' +
          '<input type="checkbox"' + (checked ? ' checked' : '') + ' ' + gwAction.on('change', 'prompt.toggleDiffVersion', v.version_no) + ' style="cursor:pointer">' +
        '</label>' +
        '<div class="version-info" style="flex:1;min-width:0">' +
          '<span class="version-no">v' + escapeHtml(v.version_no) + '</span>' +
          (v.is_system_seed ? '<span class="seed-badge">' + window.t('出厂') + '</span>' : '') +
          '<div class="version-meta">' + escapeHtml(v.version_note || window.t('无备注')) + ' · ' + formatUtcDate(v.created_at) + '</div>' +
          (winRateHtml ? '<div style="margin-top:2px">' + winRateHtml + '</div>' : '') +
        '</div>' +
        '<div class="version-actions">' +
          (t.active_version_no !== v.version_no ? '<button class="btn btn-outline btn-xs" ' + gwAction('prompt.activateVersion', t.template_code, v.version_no) + '>' + window.t('激活') + '</button>' : '<span class="tag tag-success" style="font-size:calc(9px * var(--font-scale))">' + window.t('当前') + '</span>') +
          '<button class="btn btn-outline btn-xs" ' + gwAction('prompt.viewVersionDetail', t.template_code, v.version_no) + '>' + window.t('查看') + '</button>' +
        '</div>' +
      '</div>';
    });
    if (pvTotal > _promptVersionPageSize) {
      html += '<div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 0;font-size:calc(12px * var(--font-scale))">' +
        '<span style="color:var(--text-muted)">' + window.t('第 {p} / {n} 页，共 {total} 个版本', { p: _promptVersionPage, n: pvTotalPages, total: pvTotal }) + '</span>' +
        (_promptVersionPage > 1 ? '<button class="btn btn-outline btn-xs" ' + gwAction('prompt.versionPagePrev') + '>' + window.t('上一页') + '</button>' : '<button class="btn btn-outline btn-xs" disabled>' + window.t('上一页') + '</button>') +
        (_promptVersionPage < pvTotalPages ? '<button class="btn btn-outline btn-xs" ' + gwAction('prompt.versionPageNext') + '>' + window.t('下一页') + '</button>' : '<button class="btn btn-outline btn-xs" disabled>' + window.t('下一页') + '</button>') +
        '</div>';
    }
  }
  var _latestFactoryNo = _pcLatestFactoryVersionNo(promptCenterState.versions);
  html += '<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-primary btn-sm" ' + gwAction('prompt.showCreateVersionModal', t.template_code) + '>+ ' + window.t('新建版本') + '</button>' +
    (_latestFactoryNo && t.active_version_no !== _latestFactoryNo
      ? '<button class="btn btn-outline btn-sm" ' + gwAction('prompt.restoreFactory', t.template_code) + ' title="' + escapeHtml(window.t('切回最新出厂版本；你自己的版本都保留')) + '">' + window.t('恢复出厂') + '</button>'
      : '') +
    '</div>';
  html += '</div>';
  return html;
}

window.activatePromptVersion = async function(templateCode, versionNo) {
  // V6.4 B1：`prompt.activate` 是 single_use 能力，handler 一直在 consumeCapabilityOrErr，
  // 而 preload 从未透传 token —— 与「设为默认模型」同一个缺陷，激活 Prompt 版本此前
  // 100% 失败；这里连返回值都没检查，所以同样只会看到「版本已激活」的假成功。
  var token = await requestCapabilityToken('prompt.activate', t('激活 Prompt 版本会改变后续所有模型调用使用的提示词，请输入密码确认'));
  if (!token) return;
  try {
    var res = await window.api.prompt.activateVersion(templateCode, versionNo, token);
    if (res && res.ok === false) { showToast(t('激活失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    showToast(t('版本已激活'), 'success');
    selectPromptTemplate(templateCode);
  } catch (e) { showToast(t('激活失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// V6.8 S1-9：恢复出厂 = 激活最新出厂版本（与「激活」同一道一次性令牌门槛）；客户自己的版本全部保留
window.restorePromptFactory = async function(templateCode) {
  var token = await requestCapabilityToken('prompt.activate', t('恢复出厂会切换到最新出厂版本，改变后续所有模型调用使用的提示词（你自己的版本都会保留），请输入密码确认'));
  if (!token) return;
  try {
    var res = await window.api.prompt.restoreFactory(templateCode, token);
    if (res && res.ok === false) { showToast(t('恢复出厂失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    showToast(t('已恢复到最新出厂版本'), 'success');
    renderPromptCenter();
  } catch (e) { showToast(t('恢复出厂失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.ackPromptFactoryNotices = async function() {
  try { await window.api.prompt.ackFactoryNotices(); } catch (e) { /* 提示是次要信息，失败不打扰 */ }
  renderPromptCenter();
};

window.viewPromptVersionDetail = async function(templateCode, versionNo) {
  try {
    var v = await window.api.prompt.getVersionDetail(templateCode, versionNo);
    var body = '<div class="detail-grid" style="margin-bottom:16px">' +
      '<div class="detail-item"><div class="label">' + t('版本号') + '</div><div class="value">v' + escapeHtml(v.version_no) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('创建者') + '</div><div class="value">' + escapeHtml(v.created_by) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('创建时间') + '</div><div class="value">' + formatUtcDate(v.created_at) + '</div></div>' +
      (v.is_system_seed ? '<div class="detail-item"><div class="label">' + t('类型') + '</div><div class="value"><span class="seed-badge">' + t('种子版本') + '</span></div></div>' : '') +
    '</div>';
    var sections = [
      { key: 'role_prompt', label: t('角色提示词'), locked: false },
      { key: 'task_prompt', label: t('任务提示词'), locked: false },
      { key: 'data_prompt', label: t('数据提示词'), locked: false },
      { key: 'reasoning_prompt', label: t('推理提示词'), locked: false },
      { key: 'output_prompt', label: t('输出提示词'), locked: true }
    ];
    sections.forEach(function(s) {
      if (v[s.key]) {
        var labelHtml = s.label + (s.locked ? ' <span class="tag tag-warning" style="font-size:calc(10px * var(--font-scale));font-weight:400;vertical-align:middle">' + t('系统锁定') + '</span>' : '');
        body += '<div class="five-part-section" style="margin-bottom:12px"><h4>' + labelHtml + '</h4>' + codeBlockWithCopy(v[s.key]) + '</div>';
      }
    });
    if (v.extra_prompt) {
      body += '<div class="five-part-section"><h4>' + t('附加提示词') + '</h4>' + codeBlockWithCopy(v.extra_prompt) + '</div>';
    }
    showModal(t('版本详情 v') + escapeHtml(v.version_no), body, '<button class="btn btn-outline" ' + gwAction('prompt.closeModal') + '>' + t('关闭') + '</button>');
  } catch (e) { showToast(t('获取版本详情失败'), 'error'); }
};

// B22: 版本对比 Diff
window.toggleDiffVersion = function(versionNo) {
  var sel = promptCenterState.diffVersions;
  var idx = sel.indexOf(versionNo);
  if (idx >= 0) {
    sel.splice(idx, 1);
  } else if (sel.length < 2) {
    sel.push(versionNo);
  } else {
    sel.shift();
    sel.push(versionNo);
  }
  var rightEl = document.getElementById('pcRight');
  if (rightEl) rightEl.innerHTML = renderPromptTemplateDetail();
};

window.showPromptVersionDiff = async function(templateCode, vA, vB) {
  try {
    var results = await Promise.all([
      window.api.prompt.getVersionDetail(templateCode, vA),
      window.api.prompt.getVersionDetail(templateCode, vB)
    ]);
    var dataA = results[0], dataB = results[1];
    var sections = [
      { key: 'role_prompt', label: t('角色提示词'), locked: false },
      { key: 'task_prompt', label: t('任务提示词'), locked: false },
      { key: 'data_prompt', label: t('数据提示词'), locked: false },
      { key: 'reasoning_prompt', label: t('推理提示词'), locked: false },
      { key: 'output_prompt', label: t('输出提示词（系统锁定）'), locked: true },
      { key: 'extra_prompt', label: t('附加提示词'), locked: false }
    ];
    var body = '<div style="display:grid;grid-template-columns:1fr 1fr;border:1px solid var(--border);border-radius:var(--radius-sm);overflow:hidden;margin-bottom:12px">' +
      '<div style="padding:8px 12px;background:var(--bg-hover);font-weight:600;border-right:1px solid var(--border);font-size:calc(12px * var(--font-scale))">v' + escapeHtml(vA) + '</div>' +
      '<div style="padding:8px 12px;background:var(--bg-hover);font-weight:600;font-size:calc(12px * var(--font-scale))">v' + escapeHtml(vB) + '</div>' +
    '</div>';
    var anyDiff = false;
    sections.forEach(function(s) {
      var textA = dataA[s.key] || '';
      var textB = dataB[s.key] || '';
      if (!textA && !textB) return;
      anyDiff = true;
      body += '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary);padding:8px 0 4px">' + escapeHtml(s.label) + '</div>';
      body += renderLineDiff(textA, textB);
    });
    if (!anyDiff) body += '<div class="empty-state"><p>' + t('两版本内容完全相同') + '</p></div>';
    showDrawer(t('版本对比 v') + vA + ' vs v' + vB, body, '<button class="btn btn-outline" ' + gwAction('prompt.closeDrawer') + '>' + t('关闭') + '</button>');
  } catch (e) { showToast(t('获取版本数据失败'), 'error'); }
};

function renderLineDiff(textA, textB) {
  var linesA = textA ? textA.split('\n') : [];
  var linesB = textB ? textB.split('\n') : [];
  var diff = computeLineDiff(linesA, linesB);
  var colA = '', colB = '';
  diff.forEach(function(d) {
    var base = 'padding:1px 6px;font-size:calc(11px * var(--font-scale));font-family:var(--font-mono);white-space:pre-wrap;word-break:break-all;min-height:16px';
    if (d.type === 'equal') {
      colA += '<div style="' + base + '">' + escapeHtml(d.line) + '</div>';
      colB += '<div style="' + base + '">' + escapeHtml(d.line) + '</div>';
    } else if (d.type === 'remove') {
      colA += '<div style="' + base + ';background:rgba(220,38,38,0.18)">' + escapeHtml(d.line) + '</div>';
      colB += '<div style="' + base + ';background:rgba(220,38,38,0.05)">&nbsp;</div>';
    } else {
      colA += '<div style="' + base + ';background:rgba(22,163,74,0.05)">&nbsp;</div>';
      colB += '<div style="' + base + ';background:rgba(22,163,74,0.18)">' + escapeHtml(d.line) + '</div>';
    }
  });
  return '<div style="display:grid;grid-template-columns:1fr 1fr;border:1px solid var(--border);border-radius:var(--radius-sm);overflow:hidden;margin-bottom:8px">' +
    '<div style="border-right:1px solid var(--border)">' + (colA || '<div style="padding:6px;color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('（空）') + '</div>') + '</div>' +
    '<div>' + (colB || '<div style="padding:6px;color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('（空）') + '</div>') + '</div>' +
  '</div>';
}

function computeLineDiff(linesA, linesB) {
  var n = linesA.length, m = linesB.length;
  if (n === 0 && m === 0) return [];
  if (n > 150 || m > 150) {
    var out = [];
    var max = Math.max(n, m);
    for (var k = 0; k < max; k++) {
      if (k < n && k < m) {
        if (linesA[k] === linesB[k]) out.push({ type: 'equal', line: linesA[k] });
        else { out.push({ type: 'remove', line: linesA[k] }); out.push({ type: 'add', line: linesB[k] }); }
      } else if (k < n) { out.push({ type: 'remove', line: linesA[k] }); }
      else { out.push({ type: 'add', line: linesB[k] }); }
    }
    return out;
  }
  var dp = [];
  for (var i = 0; i <= n; i++) { dp[i] = []; for (var j = 0; j <= m; j++) dp[i][j] = 0; }
  for (var i = 1; i <= n; i++) {
    for (var j = 1; j <= m; j++) {
      dp[i][j] = linesA[i-1] === linesB[j-1] ? dp[i-1][j-1] + 1 : Math.max(dp[i-1][j], dp[i][j-1]);
    }
  }
  var result = [];
  var i = n, j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && linesA[i-1] === linesB[j-1]) {
      result.unshift({ type: 'equal', line: linesA[i-1] }); i--; j--;
    } else if (j > 0 && (i === 0 || dp[i][j-1] >= dp[i-1][j])) {
      result.unshift({ type: 'add', line: linesB[j-1] }); j--;
    } else {
      result.unshift({ type: 'remove', line: linesA[i-1] }); i--;
    }
  }
  return result;
}

window.showCreateVersionModal = async function(templateCode) {
  // 预填：从当前激活版本读取内容，用户只需修改需要变更的段落
  var prefill = { role_prompt: '', task_prompt: '', data_prompt: '', reasoning_prompt: '', output_prompt: '' };
  try {
    // 不能用 var t（会函数级遮蔽全局翻译函数 t()，导致下方 t('…') 崩溃）
    var tpl = promptCenterState.selectedTemplate;
    if (tpl && tpl.active_version_no) {
      var activeVer = await window.api.prompt.getVersionDetail(templateCode, tpl.active_version_no);
      if (activeVer) {
        prefill.role_prompt = activeVer.role_prompt || '';
        prefill.task_prompt = activeVer.task_prompt || '';
        prefill.data_prompt = activeVer.data_prompt || '';
        prefill.reasoning_prompt = activeVer.reasoning_prompt || '';
        prefill.output_prompt = activeVer.output_prompt || '';
      }
    }
  } catch (e) { /* 预填失败不阻断流程 */ }

  var body = '<div class="form-row">' +
    '<div class="form-group"><label class="form-label">' + t('版本备注') + '</label><input class="form-input" id="cvNote" placeholder="' + escapeHtml(t('描述此版本的变更内容')) + '"></div>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('角色提示词') + '</label><textarea class="form-textarea" id="cvRole" style="min-height:80px;resize:vertical">' + escapeHtml(prefill.role_prompt) + '</textarea></div>' +
    '<div class="form-group"><label class="form-label">' + t('任务提示词') + '</label><textarea class="form-textarea" id="cvTask" style="min-height:120px;resize:vertical">' + escapeHtml(prefill.task_prompt) + '</textarea></div>' +
    '<div class="form-group"><label class="form-label">' + t('数据提示词') + '</label><textarea class="form-textarea" id="cvData" style="min-height:80px;resize:vertical">' + escapeHtml(prefill.data_prompt) + '</textarea></div>' +
    '<div class="form-group"><label class="form-label">' + t('推理提示词') + '</label><textarea class="form-textarea" id="cvReasoning" style="min-height:80px;resize:vertical">' + escapeHtml(prefill.reasoning_prompt) + '</textarea></div>' +
    '<div class="form-group">' +
      '<label class="form-label" style="display:flex;align-items:center;gap:8px">' + t('输出提示词') + ' <span class="tag tag-warning" style="font-size:calc(10px * var(--font-scale));font-weight:400">' + t('系统锁定') + '</span></label>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:6px">' + t('输出格式由系统固定（V2 JSON Schema），修改会导致响应解析失败，不可编辑。') + '</div>' +
      '<textarea class="form-textarea" id="cvOutput" readonly style="min-height:80px;resize:vertical;opacity:1;color:var(--text-secondary);cursor:not-allowed;background:var(--bg-hover)">' + escapeHtml(prefill.output_prompt) + '</textarea>' +
    '</div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('prompt.closeDrawer') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('prompt.createVersion', templateCode) + '>' + t('创建版本') + '</button>';
  showDrawer(t('新建版本 — ') + escapeHtml(templateCode), body, footer);
};

window.createPromptVersion = async function(templateCode) {
  var data = {
    template_code: templateCode,
    version_note: document.getElementById('cvNote').value.trim() || null,
    role_prompt: document.getElementById('cvRole').value.trim() || '',
    task_prompt: document.getElementById('cvTask').value.trim() || '',
    data_prompt: document.getElementById('cvData').value.trim() || '',
    reasoning_prompt: document.getElementById('cvReasoning').value.trim() || '',
    // output_prompt 字段只读，直接读取当前值（内容不允许用户修改）
    output_prompt: document.getElementById('cvOutput').value || '',
    created_by: currentOperatorName
  };
  if (!data.role_prompt && !data.task_prompt && !data.reasoning_prompt) {
    showToast(t('请至少填写角色提示词、任务提示词或推理提示词之一'), 'error');
    return;
  }
  try {
    // 服务端对未鉴权、超长段与未知占位符返回 IpcResult 错误而不是抛异常；
    // 不显式判 ok 就会走到下面的成功分支——V6.4 B1 修过的同型缺陷，别再犯。
    var res = await window.api.prompt.createVersion(data);
    if (res && res.ok === false) { showToast(t('创建失败: ') + gwApiErr(res, t('未知错误')), 'error'); return; }
    closeDrawer();
    showToast(t('版本创建成功'), 'success');
    selectPromptTemplate(templateCode);
  } catch (e) { showToast(t('创建失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// ── 工艺领域提示词块 ─────────────────────────────────────────────────────────

var _domainProcessList = [];
var _domainSelectedCode = null;

async function renderDomainBlockPanel() {
  var wrap = document.getElementById('pcDomainWrap');
  if (!wrap) return;
  wrap.innerHTML = '<div style="padding:20px;color:var(--text-muted)">' + t('加载中…') + '</div>';
  try {
    var result = await window.api.prompt.getProcessDomainBlock();
    if (!result || !result.ok) throw new Error((result && result.error) || t('加载失败'));
    _domainProcessList = result.data || [];
  } catch (e) {
    wrap.innerHTML = '<div class="empty-state"><p>' + t('加载工艺列表失败：') + escapeHtml(e.message || '') + '</p></div>';
    return;
  }
  if (_domainProcessList.length === 0) {
    wrap.innerHTML = '<div class="empty-state"><p>' + t('暂无工艺，请先导入工艺包') + '</p></div>';
    return;
  }
  if (!_domainSelectedCode) {
    _domainSelectedCode = _domainProcessList[0].process_code;
  }
  _renderDomainBlockContent(wrap);
}

function _renderDomainBlockContent(wrap) {
  var selectedProcess = null;
  for (var i = 0; i < _domainProcessList.length; i++) {
    if (_domainProcessList[i].process_code === _domainSelectedCode) {
      selectedProcess = _domainProcessList[i];
      break;
    }
  }
  if (!selectedProcess) {
    _domainSelectedCode = _domainProcessList[0].process_code;
    selectedProcess = _domainProcessList[0];
  }

  var selectOptions = '';
  for (var j = 0; j < _domainProcessList.length; j++) {
    var p = _domainProcessList[j];
    selectOptions += '<option value="' + escapeHtml(p.process_code) + '"' + (p.process_code === _domainSelectedCode ? ' selected' : '') + '>' +
      escapeHtml(p.process_name) + '</option>';
  }

  var blockText = selectedProcess.prompt_domain_block || '';

  wrap.innerHTML =
    '<div class="data-panel" style="max-width:900px;margin:0 auto">' +
      '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-muted);margin-bottom:16px">' +
        t('此处编辑的文本会拼接在大模型提示词最前，仅对所选工艺的分析任务生效。') +
      '</div>' +
      '<div class="form-row" style="margin-bottom:16px">' +
        '<div class="form-group" style="max-width:320px">' +
          '<label class="form-label">' + t('工艺') + '</label>' +
          '<select class="form-select" id="domainProcessSelect" ' + gwAction.on('change', 'prompt.domainSelectProcess') + '>' +
            selectOptions +
          '</select>' +
        '</div>' +
      '</div>' +
      '<div class="form-group">' +
        '<label class="form-label" style="display:flex;align-items:center;justify-content:space-between">' +
          '<span>' + t('领域知识块') + '</span>' +
          '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);font-weight:400">' + t('当前工艺：') + escapeHtml(selectedProcess.process_name) + '</span>' +
        '</label>' +
        '<textarea class="form-textarea" id="domainBlockTextarea" style="min-height:360px;resize:vertical;font-family:var(--font-mono);font-size:calc(12px * var(--font-scale))">' + escapeHtml(blockText) + '</textarea>' +
      '</div>' +
      '<div style="display:flex;gap:8px;margin-top:12px">' +
        '<button class="btn btn-primary" ' + gwAction('prompt.domainBlockSave') + '>' + t('保存') + '</button>' +
        '<button class="btn btn-outline" ' + gwAction('prompt.domainBlockClear') + '>' + t('清空领域块') + '</button>' +
      '</div>' +
    '</div>';
}

window.domainSelectProcess = function(code) {
  _domainSelectedCode = code;
  var wrap = document.getElementById('pcDomainWrap');
  if (wrap) _renderDomainBlockContent(wrap);
};

window.domainBlockSave = async function() {
  var ta = document.getElementById('domainBlockTextarea');
  if (!ta) return;
  var text = ta.value;
  try {
    var result = await window.api.prompt.setProcessDomainBlock(_domainSelectedCode, text);
    if (!result || !result.ok) throw new Error((result && result.error) || t('保存失败'));
    for (var i = 0; i < _domainProcessList.length; i++) {
      if (_domainProcessList[i].process_code === _domainSelectedCode) {
        _domainProcessList[i].prompt_domain_block = text;
        break;
      }
    }
    showToast(t('领域块已保存'), 'success');
  } catch (e) {
    showToast(t('保存失败：') + escapeHtml(gwApiErr(e, t('未知错误'))), 'error');
  }
};

window.domainBlockClear = async function() {
  var ta = document.getElementById('domainBlockTextarea');
  if (!ta) return;
  ta.value = '';
};

// ── P1-4 事件委托注册（只在模块加载时执行一次）───────────────────────────────
gwRegisterActions({
  'prompt.switchTab': function (tab) { pcSwitchTab(tab); },
  'prompt.selectTemplate': function (templateCode) { selectPromptTemplate(templateCode); },
  'prompt.showVersionDiff': function (templateCode, vA, vB) { showPromptVersionDiff(templateCode, vA, vB); },
  'prompt.toggleDiffVersion': function (versionNo) { toggleDiffVersion(versionNo); },
  'prompt.activateVersion': function (templateCode, versionNo) { activatePromptVersion(templateCode, versionNo); },
  'prompt.viewVersionDetail': function (templateCode, versionNo) { viewPromptVersionDetail(templateCode, versionNo); },
  'prompt.restoreFactory': function (templateCode) { restorePromptFactory(templateCode); },
  'prompt.ackFactoryNotices': function () { ackPromptFactoryNotices(); },
  'prompt.versionPagePrev': function () { _promptVersionPage--; renderPromptCenter(); },
  'prompt.versionPageNext': function () { _promptVersionPage++; renderPromptCenter(); },
  'prompt.showCreateVersionModal': function (templateCode) { showCreateVersionModal(templateCode); },
  'prompt.closeModal': function () { closeModal(); },
  'prompt.closeDrawer': function () { closeDrawer(); },
  'prompt.createVersion': function (templateCode) { createPromptVersion(templateCode); },
  'prompt.domainSelectProcess': function (el) { domainSelectProcess(el.value); },
  'prompt.domainBlockSave': function () { domainBlockSave(); },
  'prompt.domainBlockClear': function () { domainBlockClear(); },
});
