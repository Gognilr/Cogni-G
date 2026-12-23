// ============================================================
// Batch 4A（P4-1）：工艺知识库三合一外挂外壳 + 本地知识库面板
// 复用原 page-experience-center.js（专家经验）与 page-case-review.js（案例复盘与 SOP）
// 并承接原 page-audit-center.js 中的本地知识库逻辑（保留全部上下文/权限/防重入校验）
// ============================================================

window._knowledgeHubTab = window._knowledgeHubTab || 'experience';

function _khubTabs() {
  return [
    { key: 'experience', label: t('专家经验') },
    { key: 'cases', label: t('案例复盘与 SOP') },
    { key: 'local-docs', label: t('本地知识库') },
  ];
}

// ── 本地知识库状态（自 page-audit-center.js 迁入，安全口径原样保留） ─────────────
var DOC_TYPE_LABELS = {
  sop: 'SOP操作规程',
  hazop: 'HAZOP分析',
  incident_review: '事故复盘',
  maintenance_log: '维修日志',
  coa: '原料质检报告',
  other: '其他',
};

// List metadata belongs to the current view only. It never grants access to document bodies.
var _kdDocCache = Object.create(null);
var _kdVisit = null, _kdSeq = 0, _kdOpeners = new WeakMap();
var _kdPage = 1, _kdPageSize = 15;
var _kdSearchKeyword = '';
var _kdFilterType = '';
var _kdSearchTimer = null;

function _khubNormalizeTab(tab) {
  if (tab === 'cases' || tab === 'local-docs' || tab === 'experience') return tab;
  if (tab === 'knowledge') return 'local-docs';
  return 'experience';
}

function _khubRenderTabBar(activeTab) {
  var current = _khubNormalizeTab(activeTab);
  return '<div class="khub-tabs" role="tablist" aria-label="' + escapeHtml(t('工艺知识库')) + '">' +
    _khubTabs().map(function (item) {
      var active = item.key === current;
      return '<button type="button" role="tab" aria-selected="' + (active ? 'true' : 'false') + '" ' +
        'class="khub-tab' + (active ? ' active' : '') + '" data-khub-tab="' + item.key + '" ' +
        gwAction('khub.switchTab', item.key) + '>' + escapeHtml(item.label) + '</button>';
    }).join('') +
  '</div>';
}

function _khubRenderShell(containerEl, activeTab) {
  if (!containerEl) return null;
  var current = _khubNormalizeTab(activeTab);
  window._knowledgeHubTab = current;
  containerEl.innerHTML =
    '<div class="page-container flex-col h-full khub-shell">' +
      '<div class="khub-header">' +
        _khubRenderTabBar(current) +
      '</div>' +
      '<div id="khubPaneContent" class="khub-pane flex-1 min-h-0 flex flex-col"></div>' +
    '</div>';
  return containerEl.querySelector('#khubPaneContent');
}

function _khubOpenTab(tab) {
  var target = _khubNormalizeTab(tab);
  window._knowledgeHubTab = target;
  if (typeof currentPage !== 'undefined' && currentPage !== 'page-experience-center') {
    if (typeof switchPage === 'function') {
      switchPage('page-experience-center', { knowledgeTab: target });
    }
    return;
  }
  if (typeof renderExperienceCenter === 'function') {
    renderExperienceCenter();
  }
}

// ── 本地知识库上下文校验（兼容三合一宿主与旧弹窗操作） ─────────────────────────
function _kdContext() {
  return {
    owner: typeof currentUserInfo === 'undefined' ? null : currentUserInfo,
    visit: window._pageVisit,
    element: document.getElementById('knowledgeDocsTableWrapper'),
  };
}

function _kdInKnowledgeView() {
  if (typeof currentPage !== 'undefined' && currentPage === 'page-experience-center' &&
      window._knowledgeHubTab === 'local-docs') {
    return true;
  }
  if (typeof currentPage !== 'undefined' && currentPage === 'page-audit-center' &&
      typeof auditCenterTab !== 'undefined' && auditCenterTab === 'knowledge') {
    return true;
  }
  return false;
}

function _kdHere(ctx) {
  var now = _kdContext();
  return !!(ctx && ctx.element && ctx.owner && ctx.owner === now.owner &&
    ctx.element === now.element && ctx.visit === now.visit && _kdInKnowledgeView());
}

function _kdKey(id) {
  return typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
}

function _khubBuildLocalDocsShell() {
  var typeOpts = Object.keys(DOC_TYPE_LABELS).map(function (k) {
    return '<option value="' + escapeHtml(k) + '"' + (_kdFilterType === k ? ' selected' : '') + '>' +
      escapeHtml(t(DOC_TYPE_LABELS[k])) + '</option>';
  }).join('');
  return '<div class="gw-card flex-1 flex flex-col overflow-hidden">' +
    '<div class="toolbar p-4 border-b khub-local-toolbar">' +
      '<div class="khub-local-filters">' +
        '<input id="kdSearchKeyword" class="gw-input" style="width:200px" placeholder="' + escapeHtml(t('搜索标题/设备/引用标注…')) + '" ' +
          'value="' + escapeHtml(_kdSearchKeyword) + '" ' + gwAction.on('input', 'khub.searchInput') + '>' +
        '<select id="kdTypeFilter" class="gw-select" style="width:150px" ' + gwAction.on('change', 'khub.typeFilterChange') + '>' +
          '<option value="">' + escapeHtml(t('全部类型')) + '</option>' + typeOpts +
        '</select>' +
        '<button type="button" class="gw-btn-outline" style="padding:6px 12px;font-size:calc(12px * var(--font-scale))" ' +
          gwAction('khub.resetFilter') + '>' + escapeHtml(t('重置')) + '</button>' +
        '<span id="kdCountLabel" class="text-sm text-gray-400"></span>' +
      '</div>' +
      '<button type="button" class="gw-btn primary" ' + gwAction('khub.showAddDoc') + '>' + escapeHtml(t('+ 新增文档')) + '</button>' +
    '</div>' +
    '<div class="p-3" style="border-bottom:1px solid var(--border);font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' +
      escapeHtml(t('这里管理本机共享文档。保存文档不代表已建立索引或允许模型读取。')) +
    '</div>' +
    '<div id="knowledgeDocsTableWrapper" class="table-wrapper flex-1 overflow-auto">' +
      '<div class="loading"><div class="spinner"></div></div>' +
    '</div>' +
  '</div>';
}

function _khubRenderLocalDocsInto(paneEl) {
  if (!paneEl) return;
  paneEl.innerHTML = _khubBuildLocalDocsShell();
  _loadKnowledgeDocs();
}

function _kdApplyFilters(docs) {
  var kw = String(_kdSearchKeyword || '').trim().toLowerCase();
  var tp = String(_kdFilterType || '');
  return docs.filter(function (d) {
    if (tp && d.doc_type !== tp) return false;
    if (!kw) return true;
    var title = String(d.title || '').toLowerCase();
    var dev = String(d.related_device_codes || '').toLowerCase();
    var cite = String(d.citation_label || '').toLowerCase();
    var typeLabel = String(t(DOC_TYPE_LABELS[d.doc_type] || d.doc_type)).toLowerCase();
    return title.indexOf(kw) >= 0 || dev.indexOf(kw) >= 0 || cite.indexOf(kw) >= 0 || typeLabel.indexOf(kw) >= 0;
  });
}

async function _loadKnowledgeDocs() {
  var ctx = _kdContext(), el = ctx.element;
  if (!_kdHere(ctx)) return;
  var seq = ++_kdSeq;
  _kdDocCache = Object.create(null);
  _kdVisit = null;
  el.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  var docs, cache = Object.create(null);
  try {
    var r = await window.api.knowledge.listDocs();
    if (!_kdHere(ctx) || seq !== _kdSeq) return;
    docs = r && r.ok === true && r.data;
    if (!Array.isArray(docs)) throw new Error('KNOWLEDGE_LIST_INVALID');
    docs.forEach(function (d) {
      if (!d || !_kdKey(d.doc_uuid) || cache[d.doc_uuid] || typeof d.title !== 'string' ||
          typeof d.doc_type !== 'string' || !Object.prototype.hasOwnProperty.call(DOC_TYPE_LABELS, d.doc_type)) {
        throw new Error('KNOWLEDGE_ROW_INVALID');
      }
      cache[d.doc_uuid] = {
        doc_uuid: d.doc_uuid,
        doc_type: d.doc_type,
        title: d.title,
        vector_id: d.vector_id,
        related_device_codes: d.related_device_codes,
        citation_label: d.citation_label,
      };
    });
  } catch (_e) {
    if (_kdHere(ctx) && seq === _kdSeq) {
      var cntFail = document.getElementById('kdCountLabel');
      if (cntFail) cntFail.textContent = '';
      el.innerHTML = '<div role="alert" class="p-3">' + escapeHtml(t('文档列表读取失败。')) +
        ' <button type="button" class="btn btn-outline btn-sm" ' + gwAction('khub.kdRetry') + '>' + escapeHtml(t('重试')) + '</button></div>';
    }
    return;
  }
  _kdDocCache = cache;
  _kdVisit = ctx;

  var filtered = _kdApplyFilters(docs);
  var cntEl = document.getElementById('kdCountLabel');
  if (cntEl) cntEl.textContent = t('共 {n} / {total} 条', { n: filtered.length, total: docs.length });

  var kdTotal = filtered.length;
  var kdTotalPages = Math.max(1, Math.ceil(kdTotal / _kdPageSize));
  if (_kdPage > kdTotalPages) _kdPage = 1;
  var kdPaged = filtered.slice((_kdPage - 1) * _kdPageSize, _kdPage * _kdPageSize);
  if (!docs.length) {
    el.innerHTML = gwEmpty({ icon: 'folder', title: t('暂无文档'), desc: t('可新增本机共享文档。') });
    return;
  }
  if (!filtered.length) {
    el.innerHTML = gwEmpty({ icon: 'folder', title: t('无匹配文档，请调整筛选条件') });
    return;
  }
  el.innerHTML = '<table class="data-table" style="font-size:calc(12px * var(--font-scale))"><thead class="sticky-head"><tr>' +
      '<th>' + escapeHtml(t('类型')) + '</th><th>' + escapeHtml(t('来源分类')) + '</th><th>' + escapeHtml(t('标题')) + '</th>' +
      '<th>' + escapeHtml(t('关联设备')) + '</th>' +
      '<th title="' + escapeHtml(t('把文档转成向量索引，供 RAG 语义检索；待处理=尚未建索引')) + '" style="cursor:help">' +
        escapeHtml(t('向量化')) + ' <span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">(?)</span></th>' +
      '<th>' + escapeHtml(t('操作')) + '</th>' +
    '</tr></thead><tbody>' +
    kdPaged.map(function (d) {
      var _dcLabel = d.doc_class === 'industry_ref' ? t('行业参考') : t('本厂资料');
      var _dcColor = d.doc_class === 'industry_ref' ? 'var(--primary,var(--color-legacy-3b82f6))' : 'var(--success,var(--color-legacy-10b981))';
      return '<tr>' +
        '<td><span class="tag tag-draft" style="font-size:calc(10px * var(--font-scale))">' + escapeHtml(t(DOC_TYPE_LABELS[d.doc_type] || d.doc_type)) + '</span></td>' +
        '<td><span style="font-size:calc(10px * var(--font-scale));padding:1px 6px;border-radius:3px;border:1px solid ' + _dcColor + ';color:' + _dcColor + '">' + escapeHtml(_dcLabel) + '</span></td>' +
        '<td style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(d.title) + '</td>' +
        '<td style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(d.related_device_codes || '—') + '</td>' +
        '<td style="text-align:center">' + (d.vector_id ? '<span style="color:var(--success)">✓</span>' : '<span style="color:var(--text-muted)">' + escapeHtml(t('待处理')) + '</span>') + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button type="button" class="btn btn-outline btn-xs" style="margin-right:4px" ' + gwAction('khub.previewDoc', d.doc_uuid) + '>' + escapeHtml(t('预览')) + '</button>' +
          '<button type="button" class="btn btn-danger btn-xs" ' + gwAction('khub.deleteDoc', d.doc_uuid) + '>' + escapeHtml(t('删除')) + '</button>' +
        '</td>' +
      '</tr>';
    }).join('') + '</tbody></table>' +
    (kdTotalPages > 1
      ? '<div class="pagination p-3 border-t" style="display:flex;justify-content:flex-end;align-items:center;gap:8px">' +
          '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('第 {p} / {n} 页，共 {total} 条', { p: _kdPage, n: kdTotalPages, total: kdTotal })) + '</span>' +
          '<button type="button" class="btn btn-outline btn-sm" style="padding:4px 10px" ' + (_kdPage <= 1 ? 'disabled' : gwAction('khub.kdNav', -1)) + '>' + escapeHtml(t('上一页')) + '</button>' +
          '<button type="button" class="btn btn-outline btn-sm" style="padding:4px 10px" ' + (_kdPage >= kdTotalPages ? 'disabled' : gwAction('khub.kdNav', 1)) + '>' + escapeHtml(t('下一页')) + '</button>' +
        '</div>'
      : '');
}

function _kdSearchInputHandler() {
  clearTimeout(_kdSearchTimer);
  _kdSearchTimer = setTimeout(function () {
    var input = document.getElementById('kdSearchKeyword');
    _kdSearchKeyword = input ? input.value : '';
    _kdPage = 1;
    _loadKnowledgeDocs();
  }, 200);
}

window._kdNavKnowledgeDocs = function (delta) {
  _kdPage += delta;
  if (_kdPage < 1) _kdPage = 1;
  _loadKnowledgeDocs();
};

// Shared list permission supplies metadata, not a document body.
window.previewKnowledgeDoc = function (docUuid) {
  var d = _kdHere(_kdVisit) && _kdDocCache[docUuid];
  if (!d) { showToast(t('文档未找到，请刷新后重试'), 'error'); return; }
  var typeLabel = t(DOC_TYPE_LABELS[d.doc_type] || d.doc_type);
  var metaHtml =
    '<div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border)">' +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('类型：') + '<strong>' + escapeHtml(typeLabel) + '</strong></span>' +
      (d.related_device_codes ? '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('关联设备：') + '<strong>' + escapeHtml(d.related_device_codes) + '</strong></span>' : '') +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)" title="' + escapeHtml(t('把文档转成向量索引，供 RAG 语义检索；待处理=尚未建索引')) + '">' + t('向量化：') + '<strong>' + (d.vector_id ? '<span style="color:var(--success)">' + t('已完成') + '</span>' : '<span style="color:var(--text-muted)">' + t('待处理') + '</span>') + '</strong></span>' +
      (d.citation_label ? '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('引用标注：') + '<strong style="font-family:var(--font-mono)">' + escapeHtml(d.citation_label) + '</strong></span>' : '') +
    '</div>';
  var body = metaHtml + '<p class="text-muted" role="status">' +
    escapeHtml(t('此入口仅显示文档信息，未授权预览正文。')) + '</p>';
  showModal(escapeHtml(d.title), body, '<button type="button" class="btn btn-outline" ' + gwAction('khub.closeModal') + '>' + t('关闭') + '</button>', true);
};

window.showAddKnowledgeDocModal = async function () {
  var types = Object.keys(DOC_TYPE_LABELS);
  var body = '<div class="form-group"><label class="form-label">' + t('文档类型 *') + '</label><select class="form-select" id="kdDocType">' + types.map(function (k) { return '<option value="' + escapeHtml(k) + '">' + window.t(DOC_TYPE_LABELS[k]) + '</option>'; }).join('') + '</select></div>' +
    '<div class="form-group"><label class="form-label">' + t('文档标题 *') + '</label><input class="form-input" id="kdTitle" placeholder="' + escapeHtml(t('如：H-101 加热炉操作规程 v3.2')) + '"></div>' +
    '<div class="form-group"><label class="form-label">' + t('文档分类 *') + '</label>' +
    '<select class="form-select" id="kdDocClass">' +
    '<option value="plant_doc">' + t('本厂资料（SOP / HAZOP / 事故复盘）') + '</option>' +
    '<option value="industry_ref">' + t('行业参考（手册 / 设计规范 / 标准）') + '</option>' +
    '</select>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:3px">' + t('分类决定 AI 分析时注入 prompt 的区块位置（本厂资料 / 行业参考双块）') + '</div></div>' +
    '<div class="form-group"><label class="form-label">' + t('引用标注（可选）') + '</label>' +
    '<input class="form-input" id="kdCitationLabel" placeholder="' + escapeHtml(t('如 [1] GB/T 1234—2020 或 [SOP-001]，AI 引用时作为脚注显示')) + '" style="font-size:calc(12px * var(--font-scale))"></div>' +
    '<div class="form-group"><label class="form-label">' + t('关联设备（可选，可多选）') + '</label>' +
    '<select class="form-select" id="kdDevices" multiple style="height:160px;font-size:calc(12px * var(--font-scale))" title="' + escapeHtml(t('按住 Ctrl/Cmd 多选')) + '"><option value="" disabled>' + t('加载设备列表中…') + '</option></select>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:3px">' + t('按住 Ctrl（Windows）或 Cmd（Mac）多选') + '</div></div>' +
    '<div class="form-group"><label class="form-label">' + t('文档内容 *') + '</label>' +
    '<textarea class="form-textarea" id="kdContent" rows="8" placeholder="' + escapeHtml(t('粘贴操作规程、HAZOP报告、事故分析等正文内容')) + '" style="font-size:calc(12px * var(--font-scale));line-height:1.6"></textarea>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:4px">' + t('这里管理本机共享文档。保存文档不代表已建立索引或允许模型读取。') + '</div></div>';
  showModal(window.t('新增本地知识文档'), body, '<button type="button" class="btn btn-outline" ' + gwAction('khub.closeModal') + '>' + t('取消') + '</button><button type="button" class="btn btn-primary" ' + gwAction('khub.saveDoc') + '>' + t('保存到知识库') + '</button>', true);
  var modalCtx = _kdContext(), deviceControl = document.getElementById('kdDevices');
  var opened = document.getElementById('kdContent');
  if (opened) _kdOpeners.set(opened, modalCtx);
  try {
    var _nres = await window.api.graph.listNodes();
    var nodes = (_nres && _nres.ok && Array.isArray(_nres.data)) ? _nres.data
      : (Array.isArray(_nres) ? _nres : []);
    var sel = document.getElementById('kdDevices');
    if (!_kdHere(modalCtx) || sel !== deviceControl) return;
    if (sel && nodes && nodes.length) {
      sel.innerHTML = nodes.map(function (n) {
        return '<option value="' + escapeHtml(n.display_name || n.node_id) + '">' + escapeHtml(n.display_name || n.node_id) + '</option>';
      }).join('');
    } else if (sel) {
      sel.innerHTML = '<option disabled>' + t('（暂无图谱节点）') + '</option>';
    }
  } catch (_e) { /* 设备清单加载失败时保留下拉占位，不阻断手动录入 */ }
};

window.saveKnowledgeDoc = async function () {
  var docType = (document.getElementById('kdDocType') || {}).value;
  var title = ((document.getElementById('kdTitle') || {}).value || '').trim();
  var content = ((document.getElementById('kdContent') || {}).value || '').trim();
  var docClass = (document.getElementById('kdDocClass') || {}).value || 'plant_doc';
  var citationLabel = ((document.getElementById('kdCitationLabel') || {}).value || '').trim() || null;
  var deviceSel = document.getElementById('kdDevices');
  var devices = deviceSel ? Array.from(deviceSel.selectedOptions).map(function (o) { return o.value; }).filter(Boolean) : [];
  if (!title || !content) { showToast(t('请填写标题和内容'), 'error'); return; }
  var input = document.getElementById('kdContent'), ctx = input && _kdOpeners.get(input);
  if (!_kdHere(ctx) || !input || input.dataset.saving === 'true') return;
  var controls = ['kdDocType', 'kdTitle', 'kdContent', 'kdDocClass', 'kdCitationLabel', 'kdDevices'].map(function (key) {
    return document.getElementById(key);
  }).filter(function (control) { return control && !control.disabled; });
  input.dataset.saving = 'true';
  controls.forEach(function (control) { control.disabled = true; });
  function current() { return _kdHere(ctx) && input === document.getElementById('kdContent'); }
  try {
    var saved = await window.api.knowledge.addDoc({
      doc_type: docType,
      title: title,
      content_full: content,
      related_device_codes: devices,
      doc_class: docClass,
      citation_label: citationLabel,
    });
    if (!current()) return;
    if (!saved || saved.ok !== true || !saved.data || !_kdKey(saved.data.doc_uuid)) {
      showToast(t('未确认保存成功，请先刷新列表核对。'), 'error');
      return;
    }
    closeModal();
    showToast(t('文档已加入本地知识库'), 'success');
    _loadKnowledgeDocs();
  } catch (_e) {
    if (current()) showToast(t('未确认保存成功，请先刷新列表核对。'), 'error');
  } finally {
    delete input.dataset.saving;
    controls.forEach(function (control) { control.disabled = false; });
  }
};

window.deleteKnowledgeDoc = function (docUuid) {
  var ctx = _kdVisit;
  if (!_kdHere(ctx) || !_kdDocCache[docUuid]) return;
  showConfirmModal(t('确定删除此文档？'), async function () {
    if (ctx !== _kdVisit || !_kdHere(ctx) || !_kdDocCache[docUuid]) return;
    var result;
    try { result = await window.api.knowledge.deleteDoc(docUuid, currentOperatorName || window.t('操作员')); }
    catch (_e) { result = null; }
    if (ctx !== _kdVisit || !_kdHere(ctx)) return;
    if (result && result.ok === true) showToast(t('文档已删除'), 'success');
    else showToast(t('未确认删除成功，请核对列表。'), 'error');
    _loadKnowledgeDocs();
  });
};

window._loadKnowledgeDocs = _loadKnowledgeDocs;

window.KnowledgeHub = {
  normalizeTab: _khubNormalizeTab,
  getTab: function () { return _khubNormalizeTab(window._knowledgeHubTab); },
  setTab: function (tab) { window._knowledgeHubTab = _khubNormalizeTab(tab); return window._knowledgeHubTab; },
  openTab: _khubOpenTab,
  renderShell: _khubRenderShell,
  renderLocalDocsInto: _khubRenderLocalDocsInto,
  loadLocalDocs: _loadKnowledgeDocs,
  getLocalDocsState: function () {
    return { page: _kdPage, keyword: _kdSearchKeyword, docType: _kdFilterType };
  },
  applyLocalDocsState: function (s) {
    if (!s) return;
    if (s.kdPage > 1) _kdPage = s.kdPage;
    if (typeof s.kdKeyword === 'string') _kdSearchKeyword = s.kdKeyword;
    if (typeof s.kdType === 'string') _kdFilterType = s.kdType;
  },
};

function _khubTypeFilterChange(el) {
  _kdFilterType = el ? el.value : '';
  _kdPage = 1;
  _loadKnowledgeDocs();
}

function _khubResetFilter() {
  _kdSearchKeyword = '';
  _kdFilterType = '';
  _kdPage = 1;
  var kw = document.getElementById('kdSearchKeyword');
  var tp = document.getElementById('kdTypeFilter');
  if (kw) kw.value = '';
  if (tp) tp.value = '';
  _loadKnowledgeDocs();
}

gwRegisterActions({
  'khub.switchTab': function (tab) { _khubOpenTab(tab); },
  'khub.openLocalDocs': function () { _khubOpenTab('local-docs'); },
  'khub.showAddDoc': function () { showAddKnowledgeDocModal(); },
  'khub.searchInput': _kdSearchInputHandler,
  'khub.typeFilterChange': _khubTypeFilterChange,
  'khub.resetFilter': _khubResetFilter,
  'khub.previewDoc': function (docUuid) { previewKnowledgeDoc(docUuid); },
  'khub.deleteDoc': function (docUuid) { deleteKnowledgeDoc(docUuid); },
  'khub.saveDoc': function () { saveKnowledgeDoc(); },
  'khub.kdRetry': function () { _loadKnowledgeDocs(); },
  'khub.kdNav': function (delta) { _kdNavKnowledgeDocs(parseInt(delta, 10) || 0); },
  'khub.closeModal': function () { closeModal(); },
});
