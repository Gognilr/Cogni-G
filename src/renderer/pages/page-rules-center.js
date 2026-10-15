// ============================================================
// 规则与约束中心 — 依赖: app.js 核心工具函数
// ============================================================

var _rulesPage = 1;
var _rulesPageSize = 20;
var _rulesCenterTab = 'boundary'; // 'boundary'（V6.8 S6-1 默认：按参数看边界）| 'rules' | 'expression_rules' | 'industrial_limits'（2026-06-09 物理极值管理从保密与审计中心迁入）
var _ilPage = 1, _ilPageSize = 20;
var _ilKeyword = ''; // #5① 物理极值检索关键词
var _rulesDraftCount = 0; // P5-3：待确认草稿规则数量（Tab 徽标）
var _rulesScopeMap = null; // scope_type+scope_code → display_name 缓存
var _rulesImportPreviewId = null; // P0-A：服务端预览快照 ID，确认后一次性消费

async function _rulesRequestAdminWriteToken(reason, operation) {
  if (!currentUserInfo || currentUserInfo.role !== 'admin') {
    showToast(t('此操作仅限管理员'), 'error');
    return null;
  }
  if (!operation) return requestCapabilityToken('rule.expression.edit', reason);
  return requestCapabilityToken(operation, reason);
}

function _rulesWriteFailed(res, prefix) {
  if (!res || res.ok !== false) return false;
  showToast(prefix + gwApiErr(res, t('未知错误')), 'error');
  return true;
}

async function _ensureRulesScopeMap() {
  if (_rulesScopeMap) return;
  _rulesScopeMap = {};
  try {
    var [ar, sr, fr, nr] = await Promise.all([
      window.api.graph.listAreaDefs().catch(function() { return []; }),
      window.api.graph.listStageDefs().catch(function() { return []; }),
      window.api.dict.listFields().catch(function() { return []; }),
      window.api.graph.listNodes().catch(function() { return []; })
    ]);
    var areaDefs = (ar && ar.data) ? ar.data : (Array.isArray(ar) ? ar : []);
    var stageDefs = (sr && sr.data) ? sr.data : (Array.isArray(sr) ? sr : []);
    var fields = (fr && fr.data) ? fr.data : (Array.isArray(fr) ? fr : []);
    var nodes = (nr && nr.data) ? nr.data : (Array.isArray(nr) ? nr : []);
    areaDefs.forEach(function(a) { _rulesScopeMap['area:' + a.area_code] = a.area_name; });
    stageDefs.forEach(function(s) { _rulesScopeMap['stage:' + s.stage_code] = s.stage_name; });
    fields.forEach(function(f) { _rulesScopeMap['metric:' + f.field_code] = f.field_name; });
    nodes.forEach(function(n) { _rulesScopeMap['unit:' + (n.node_code || n.node_id)] = n.display_name; });
  } catch (e) { /* ignore */ }
}

function _resolveScopeName(scopeType, scopeCode) {
  if (!scopeCode || scopeCode === '*' || scopeType === 'global') return '';
  var name = _rulesScopeMap && _rulesScopeMap[scopeType + ':' + scopeCode];
  return name || scopeCode;
}

function _rulesCenterTabBar() {
  function btn(key, label) {
    return '<div class="audit-tab' + (_rulesCenterTab === key ? ' active' : '') + '" ' + gwAction('rules.switchTab', key) + '>' + label + '</div>';
  }
  var rulesLabel = t('约束规则') + (_rulesDraftCount > 0 ? ' <span class="tag tag-warning" style="font-size:calc(10px * var(--font-scale));padding:1px 5px;vertical-align:middle">' + _rulesDraftCount + ' ' + t('待确认') + '</span>' : '');
  // V6.8 S6-1：默认页签「参数边界」；原三个页签原样保留在「按规则类型查看」下
  // S6-2：分组标题与 S5-3 审计页同一写法（同一类、role=presentation、不可聚焦、无悬停、小号）；页签条也用同一布局
  return '<div class="audit-tabs" style="display:flex;align-items:center;flex-wrap:wrap">' + btn('boundary', t('参数边界')) +
    '<span class="audit-tab-group-title" role="presentation" data-audit-group="config">' + t('按规则类型查看') + '</span>' +
    btn('rules', rulesLabel) + btn('expression_rules', t('表达式约束')) + btn('industrial_limits', t('物理极值管理')) + '</div>';
}

async function renderRulesCenter() {
  await _renderRulesCenterTab();
  // S6-2：从别的页面（组态检查里的矛盾提示）跳来要打开某个原编辑器时，等本页渲染完再开
  var pending = window._rcPendingEditor;
  if (pending) { window._rcPendingEditor = null; await _boundaryOpenEditor(pending); }
}

async function _renderRulesCenterTab() {
  if (_rulesCenterTab === 'boundary') {
    return _renderBoundaryTab();
  }
  if (_rulesCenterTab === 'industrial_limits') {
    return _renderIndustrialLimitsTab();
  }
  if (_rulesCenterTab === 'expression_rules') {
    return _renderExpressionRulesTab();
  }
  return _renderRulesListTab();
}

// R14：仍有依据的草稿 id（来自 rule:countDraftRules 的同一判据），驾驶舱徽标读的也是它。
var _rulesLiveDraftIds = null;

// 草稿规则判定（自动从驳回生成、未启用、且来源驳回仍在）—— 渲染与行样式共用单一事实来源。
// 光看 source+enabled 不够：来源驳回被删掉后，驾驶舱待办已经不再计它，规则中心却还
// 把它列成"待确认"并允许激活——同一个对象在两个面上说法不一致，待办从提醒面消失、
// 可操作对象却还在。故此处必须与 liveDraftRuleIds() 对齐。
function _ruleIsDraft(r) {
  if (!(r.source === 'auto_from_rejection' && !r.enabled)) return false;
  // 拿不到活跃集合（IPC 失败）时退回旧判据：宁可多列一条待确认，也不要把真实草稿藏起来。
  if (!_rulesLiveDraftIds) return true;
  return _rulesLiveDraftIds.indexOf(r.id) !== -1;
}

function _renderRejectionEvidenceCell(rule) {
  var evidence = rule && rule.rejection_evidence;
  if (!_ruleIsDraft(rule) || !evidence) return '<span class="cell-empty">—</span>';
  var rejected = Number(evidence.rejected_count || 0);
  var total = Number(evidence.total_count || 0);
  var rate = Math.round(Number(evidence.rejection_rate || 0) * 100);
  return '<span class="txt-1line" title="' + escapeHtml(t('实时聚合')) + '">' +
    escapeHtml(String(rejected) + '/' + String(total) + ' (' + String(rate) + '%)') + '</span>';
}

async function _renderRulesListTab() {
  // 动态计算：让内容行填满可视区域
  _rulesPageSize = window.calcPageSize ? window.calcPageSize(40, 0) : 16;
  var el = getPageContentEl();
  if (!el) return;
  if (!el.querySelector('#rlKeyword')) showSkeleton(el, 5);
  if (!_rulesFilter) _rulesFilter = { keyword: '', rule_type: '', priority_level: '', enabled: '' };
  var allRules = [];
  try {
    var [rulesRes, draftRes] = await Promise.all([
      window.api.rule.listConstraintRules(),
      window.api.rule.countDraftRules().catch(function() { return { ok: false }; }),
      _ensureRulesScopeMap()
    ]);
    allRules = rulesRes || [];
    // `ipcOk` 的形状是 {ok, data, auditId}——此处原先读 draftRes.count（少一层 data），
    // 恒为 undefined，Tab 徽标因此从来没亮过。驾驶舱那侧读的是 r.data.count，是对的。
    var draftData = (draftRes && draftRes.ok) ? (draftRes.data || {}) : null;
    _rulesDraftCount = draftData && typeof draftData.count === 'number' ? draftData.count : 0;
    _rulesLiveDraftIds = draftData && Array.isArray(draftData.live_draft_rule_ids)
      ? draftData.live_draft_rule_ids : null;
  } catch (e) { /* ignore */ }

  var rules = allRules.filter(function(r) {
    if (_rulesFilter.keyword) {
      var kw = _rulesFilter.keyword.toLowerCase();
      if (r.rule_name.toLowerCase().indexOf(kw) < 0 && r.rule_code.toLowerCase().indexOf(kw) < 0) return false;
    }
    if (_rulesFilter.rule_type && r.rule_type !== _rulesFilter.rule_type) return false;
    if (_rulesFilter.priority_level && r.priority_level !== _rulesFilter.priority_level) return false;
    if (_rulesFilter.enabled === 'true' && !r.enabled) return false;
    if (_rulesFilter.enabled === 'false' && r.enabled) return false;
    return true;
  });

  var totalRules = rules.length;
  var totalRulePages = Math.max(1, Math.ceil(totalRules / _rulesPageSize));
  if (_rulesPage > totalRulePages) _rulesPage = 1;
  var rulesPageOffset = (_rulesPage - 1) * _rulesPageSize;
  var rulesDisplay = rules.slice(rulesPageOffset, rulesPageOffset + _rulesPageSize);

  // P1 母本：过滤条 + 操作统一走 gwToolbar（filters 数组 / actions 仅一个实色主 CTA）
  var rlFilters = [
    '<input class="gw-input" style="width:180px" placeholder="' + t('搜索编码/名称...') + '" ' +
      'id="rlKeyword" value="' + escapeHtml(_rulesFilter.keyword) + '" ' +
      gwAction.on('input', 'rules.filterKeywordInput') + '>',
    '<select class="gw-select" style="width:130px" ' +
      gwAction.on('change', 'rules.filterTypeChange') + '>' +
      '<option value="">' + t('全部类型') + '</option>' +
      Object.keys(ruleTypeLabels).map(function(k) {
        return '<option value="' + k + '"' + (_rulesFilter.rule_type === k ? ' selected' : '') + '>' + t(ruleTypeLabels[k]) + '</option>';
      }).join('') +
    '</select>',
    '<select class="gw-select" style="width:130px" ' +
      gwAction.on('change', 'rules.filterPriorityChange') + '>' +
      '<option value="">' + t('全部优先级') + '</option>' +
      '<option value="high"' + (_rulesFilter.priority_level === 'high' ? ' selected' : '') + '>' + t('高') + '</option>' +
      '<option value="medium"' + (_rulesFilter.priority_level === 'medium' ? ' selected' : '') + '>' + t('中') + '</option>' +
      '<option value="low"' + (_rulesFilter.priority_level === 'low' ? ' selected' : '') + '>' + t('低') + '</option>' +
    '</select>',
    '<select class="gw-select" style="width:120px" ' +
      gwAction.on('change', 'rules.filterEnabledChange') + '>' +
      '<option value="">' + t('全部状态') + '</option>' +
      '<option value="true"' + (_rulesFilter.enabled === 'true' ? ' selected' : '') + '>' + t('启用') + '</option>' +
      '<option value="false"' + (_rulesFilter.enabled === 'false' ? ' selected' : '') + '>' + t('禁用') + '</option>' +
    '</select>',
    '<button class="gw-btn-outline" style="padding:6px 12px;font-size:calc(12px * var(--font-scale))" ' +
      gwAction('rules.resetFilter') + '>' + t('重置') + '</button>'
  ];
  var rlActions = [
    '<button class="gw-btn-outline" ' + gwAction('rules.exportRules') + ' title="' + t('导出全部规则为 Excel') + '">' + t('导出') + '</button>',
    '<button class="gw-btn-outline" ' + gwAction('rules.importRules') + ' title="' + t('从 Excel 批量导入规则') + '">' + t('导入') + '</button>',
    '<button class="gw-btn primary" ' + gwAction('rules.showCreateModal') + '>+ ' + t('创建规则') + '</button>'
  ];
  var toolbarHtml = gwToolbar({ filters: rlFilters, actions: rlActions, count: totalRules + ' / ' + allRules.length });

  var html = '<div class="page-container flex-col h-full">' +
    '<div class="data-panel flex-1 flex flex-col overflow-hidden">' +
    '<div class="toolbar p-3 border-b">' + _rulesCenterTabBar() + '</div>' +
    '<div class="p-3 border-b"><span class="card-subtitle" style="margin-top:0">' + t('可视化构建触发条件→动作规则，条件命中时自动拦截/告警；Draft 草稿需人工审核确认后生效。') + '</span></div>' +
    '<div class="p-4 border-b">' + toolbarHtml + '</div>';

  if (totalRules === 0) {
    html += '<div class="flex-1 overflow-auto" style="min-height:0">' + gwEmpty({
      icon: 'shield',
      title: allRules.length > 0 ? t('无匹配规则，请调整过滤条件') : t('暂无约束规则'),
      desc: allRules.length > 0 ? '' : t('点击右上角「创建规则」添加第一条触发条件→动作约束'),
      action: allRules.length > 0 ? '' : '<button class="gw-btn primary" ' + gwAction('rules.showCreateModal') + '>+ ' + t('创建规则') + '</button>'
    }) + '</div>';
  } else {
    // P1 母本：仪表表格（数字纪律：下限/上限右对齐 + tabular + 定 2 位小数对齐；优先级=告警纪律 gwTag）
    html += gwDataTable({
      columns: [
        { key: 'rule_code', label: t('规则编码'), mono: true, render: function(r) {
          return '<span class="mono-num" style="color:var(--accent);font-size:calc(12px * var(--font-scale))">' + escapeHtml(r.rule_code || '') + '</span>';
        } },
        { key: 'rule_name', label: t('规则名称'), render: function(r) {
          return '<span class="txt-1line" title="' + escapeHtml(r.rule_name) + '">' + escapeHtml(r.rule_name) + '</span>' +
            (_ruleIsDraft(r) ? ' <span class="gw-tag tag-warning">' + t('待确认草稿') + '</span>' : '');
        } },
        { key: 'rejection_evidence', label: t('当前驳回证据'), render: function(r) {
          return _renderRejectionEvidenceCell(r);
        } },
        { key: 'rule_type', label: t('规则类型'), align: 'center', render: function(r) {
          return '<span class="gw-tag tag-calling">' + escapeHtml(t(ruleTypeLabels[r.rule_type] || r.rule_type)) + '</span>';
        } },
        { key: 'scope', label: t('作用域'), render: function(r) {
          return '<span class="txt-1line">' + escapeHtml(t(window.scopeTypeLabels && window.scopeTypeLabels[r.target_scope_type] || r.target_scope_type || '—') + (r.target_scope_type === 'global' || r.target_scope_code === '*' || !r.target_scope_code ? '' : ' / ' + _resolveScopeName(r.target_scope_type, r.target_scope_code))) + '</span>';
        } },
        { key: 'lower_bound', label: t('下限'), numeric: true, decimals: 2 },
        { key: 'upper_bound', label: t('上限'), numeric: true, decimals: 2 },
        { key: 'priority', label: t('优先级'), align: 'center', render: function(r) {
          return gwTag('priority', r.priority_level || 'medium');
        } },
        { key: 'hit_action', label: t('触发动作'), align: 'center', render: function(r) {
          return escapeHtml(r.hit_action === 'block' ? t('阻断') : (r.hit_action === 'warn' ? t('警告') : t('通知')));
        } },
        { key: 'status', label: t('状态'), align: 'center', render: function(r) {
          return '<span class="gw-tag ' + (r.enabled ? 'tag-success' : (_ruleIsDraft(r) ? 'tag-warning' : 'tag-draft')) + '"><span class="dot"></span>' + (r.enabled ? t('启用') : (_ruleIsDraft(r) ? t('草稿') : t('禁用'))) + '</span>';
        } },
        { key: 'ops', label: t('操作'), align: 'right', render: function(r) {
          return _ruleIsDraft(r)
            ? '<button class="btn btn-outline btn-sm" ' + gwAction('rules.viewDetail', r.id) + '>' + t('详情') + '</button> ' +
              '<button class="btn btn-success btn-sm" ' + gwAction('rules.confirmDraft', r.id) + '>' + t('确认启用') + '</button> ' +
              '<button class="btn btn-outline btn-sm" ' + gwAction('rules.ignoreDraft', r.id) + '>' + t('忽略') + '</button>'
            : '<button class="btn btn-outline btn-sm" ' + gwAction('rules.viewDetail', r.id) + '>' + t('详情') + '</button> ' +
              '<button class="btn btn-' + (r.enabled ? 'warning' : 'outline') + ' btn-sm" ' + gwAction('rules.toggleEnabled', r.id, !!r.enabled) + '>' + (r.enabled ? t('禁用') : t('启用')) + '</button> ' +
              '<button class="btn btn-danger btn-sm" ' + gwAction('rules.deleteRule', r.id, String(r.rule_code || '')) + '>' + t('删除') + '</button>';
        } }
      ],
      rows: rulesDisplay,
      opts: {
        minWidth: 920,
        wrapCls: 'flex-1',
        wrapStyle: 'overflow:auto;min-height:0',
        rowAttr: function(r) {
          return _ruleIsDraft(r)
            ? 'style="background:color-mix(in srgb, var(--warning) 8%, transparent)"'
            : (!r.enabled ? 'style="opacity:0.5"' : '');
        }
      }
    });
    if (totalRulePages > 1) {
      html += '<div class="pagination p-4 border-t" style="justify-content:flex-end">' +
        '<span class="text-sm text-gray-400">' + t('第 {p} / {n} 页，共 {total} 条', { p: _rulesPage, n: totalRulePages, total: totalRules }) + '</span>' +
        '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_rulesPage <= 1 ? 'disabled' : gwAction('rules.pagePrev')) + '>' + t('上一页') + '</button>' +
        '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_rulesPage >= totalRulePages ? 'disabled' : gwAction('rules.pageNext')) + '>' + t('下一页') + '</button>' +
      '</div>';
    }
  }
  html += '</div></div>';
  el.innerHTML = html;
}

// 加载作用域来源（区域/工段/字段/单元节点）→ 填充 window._crScopeSources，创建/编辑弹窗共用
async function _loadScopeSources() {
  var areaDefs = [], stageDefs = [], fields = [], nodes = [];
  try { var ar = await window.api.graph.listAreaDefs(); areaDefs = (ar && ar.data) ? ar.data : (Array.isArray(ar) ? ar : []); } catch (e) {}
  try { var sr = await window.api.graph.listStageDefs(); stageDefs = (sr && sr.data) ? sr.data : (Array.isArray(sr) ? sr : []); } catch (e) {}
  try { var fr = await window.api.dict.listFields(); fields = (fr && fr.data) ? fr.data : (Array.isArray(fr) ? fr : []); } catch (e) {}
  try { var nr = await window.api.graph.listNodes(); nodes = (nr && nr.data) ? nr.data : (Array.isArray(nr) ? nr : []); } catch (e) {}
  window._crScopeSources = {
    area:   areaDefs.map(function(a){ return { code: a.area_code, name: a.area_name, process_code: a.process_code }; }),
    stage:  stageDefs.map(function(s){ return { code: s.stage_code, name: s.stage_name, process_code: s.process_code }; }),
    metric: fields.map(function(f){ return { code: f.field_code, name: f.field_name, unit: f.unit, process_code: f.process_code }; }),
    unit:   nodes.filter(function(n) { return n.is_active !== 0; }).map(function(n){ return { code: n.node_code || n.node_id, node_id: n.node_id, name: n.display_name, process_code: n.process_code, area: n.parent_area_code, stage: n.parent_stage_code }; }),
  };
  return window._crScopeSources;
}

// 通用：按作用域类型把「编码（名称）」下拉填进指定 select，并可预选当前值
window._populateScopeCodeSelect = function(scopeSelId, codeSelId, selectedCode, onChangeFn) {
  var typeEl = document.getElementById(scopeSelId);
  var sel = document.getElementById(codeSelId);
  if (!typeEl || !sel) return;
  var type = typeEl.value;
  var list = (window._crScopeSources && window._crScopeSources[type]) || [];
  var hasSelected = selectedCode && list.some(function(it){ return it.code === selectedCode; });
  sel.innerHTML = '<option value="">' + t('— 请选择 —') + '</option>' + list.map(function(it) {
    var sel2 = (it.code === selectedCode) ? ' selected' : '';
    return '<option value="' + escapeHtml(it.code) + '"' + sel2 + '>' + escapeHtml(it.code) + (it.name ? '（' + escapeHtml(it.name) + '）' : '') + '</option>';
  }).join('') +
  // 当前编码不在来源列表中（如历史/命名空间码），仍保留可选，避免编辑时丢值
  (selectedCode && !hasSelected ? '<option value="' + escapeHtml(selectedCode) + '" selected>' + escapeHtml(selectedCode) + '</option>' : '');
  if (typeof onChangeFn === 'function') onChangeFn();
  _crRefreshBindingCandidates(scopeSelId.replace(/Scope$/, ''));
};

// ══ V6.8 H18：结构化约束（禁止调整 / 合计上下限 / 偏差上限）编辑器 ══════════════════════════════
// 选择优于输入：参数一律从字段字典勾选 / 下拉选择，不让人手敲编码；校验以服务端为准（parseBinding）。
var _crBindingForms = [
  { v: '', label: '不设置（只有文字说明，系统无法自动校核）' },
  { v: 'forbidden', label: '禁止调整某些参数' },
  { v: 'aggregate', label: '一组参数的合计 / 平均有上下限' },
  { v: 'deviation', label: '设定值与实测值的偏差不得过大' },
];

var _crBindingContexts = {};
function _crBindingScope(prefix) {
  var ctx = _crBindingContexts[prefix] || {}, sources = window._crScopeSources || {};
  var typeEl = document.getElementById(prefix + 'Scope'), codeEl = document.getElementById(prefix + 'ScopeCode');
  var type = typeEl ? typeEl.value : (ctx.scope && ctx.scope.target_scope_type);
  var code = codeEl ? codeEl.value : (ctx.scope && ctx.scope.target_scope_code);
  if (!code || type === 'global') return { kind: 'unknown' };
  var owners = (sources[type] || []).filter(function(x) { return x.code === code || (type === 'unit' && x.node_id === code); });
  if (type === 'area' || type === 'stage') owners = owners.concat((sources.unit || []).filter(function(n) { return n[type] === code; }));
  var pcs = [];
  owners.forEach(function(x) { if (typeof x.process_code === 'string' && x.process_code.trim() && pcs.indexOf(x.process_code) < 0) pcs.push(x.process_code); });
  if (pcs.length === 1) return { kind: 'process', process_code: pcs[0] };
  if (owners.length && owners.every(function(x) { return x.process_code === null; })) return { kind: 'shared' };
  return { kind: 'unknown' };
}
function _crBindingAllowed(field, scope) {
  return scope.kind !== 'unknown' && (field.process_code === null || (scope.kind === 'process' && field.process_code === scope.process_code));
}
function _crBindingMetricList(prefix) {
  var fields = (window._crScopeSources && window._crScopeSources.metric) || [];
  if (!prefix) return fields;
  var scope = _crBindingScope(prefix), existing = (_crBindingContexts[prefix] || {}).existing || [];
  var list = fields.filter(function(f) { return _crBindingAllowed(f, scope) || existing.indexOf(f.code) >= 0; });
  existing.forEach(function(code) { if (!list.some(function(f) { return f.code === code; })) list.push({ code: code, name: t('已有参数（字典缺项）') }); });
  return list;
}
function _crBindingCandidateLabel(prefix, f) {
  return (f.name || t('某参数')) + (_crBindingAllowed(f, _crBindingScope(prefix)) ? '' : ' · ' + t('已有绑定，需核查范围'));
}
function _crBindingFieldName(code) {
  var hit = _crBindingMetricList().filter(function (f) { return f.code === code; })[0];
  return (hit && hit.name) ? hit.name : t('某参数');
}
function _crBindingUnitOptions(selected, prefix) {
  var units = [];
  _crBindingMetricList(prefix).forEach(function (f) { if (f.unit && units.indexOf(f.unit) < 0) units.push(f.unit); });
  if (selected && units.indexOf(selected) < 0) units.push(selected);
  return '<option value="">' + t('（无单位）') + '</option>' + units.map(function (u) {
    return '<option value="' + escapeHtml(u) + '"' + (u === selected ? ' selected' : '') + '>' + escapeHtml(u) + '</option>';
  }).join('');
}
function _crBindingFieldChecks(prefix, kind, selected) {
  var list = _crBindingMetricList(prefix);
  return '<div id="' + prefix + 'BindFields_' + kind + '" style="max-height:140px;overflow:auto;border:1px solid var(--border);border-radius:4px;padding:6px 8px">' +
    list.map(function (f) {
      var on = selected && selected.indexOf(f.code) >= 0;
      return '<label style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale));padding:2px 0">' +
        '<input type="checkbox" value="' + escapeHtml(f.code) + '"' + (on ? ' checked' : '') + '>' +
        '<span>' + escapeHtml(_crBindingCandidateLabel(prefix, f)) + (f.unit ? ' <span style="color:var(--text-muted)">(' + escapeHtml(f.unit) + ')</span>' : '') + '</span></label>';
    }).join('') + '</div>';
}
function _crBindingFieldSelect(id, selected) {
  var prefix = id.split('Bind')[0];
  return '<select class="form-select" id="' + id + '"><option value="">' + t('— 请选择 —') + '</option>' +
    _crBindingMetricList(prefix).map(function (f) {
      return '<option value="' + escapeHtml(f.code) + '"' + (f.code === selected ? ' selected' : '') + '>' + escapeHtml(_crBindingCandidateLabel(prefix, f)) + '</option>';
    }).join('') + '</select>';
}
function _crNumAttr(v) { return (typeof v === 'number' && isFinite(v)) ? ' value="' + v + '"' : ''; }

function _crRefreshBindingCandidates(prefix) {
  if (!_crBindingContexts[prefix]) return;
  ['forbidden', 'aggregate'].forEach(function(kind) {
    var box = document.getElementById(prefix + 'BindFields_' + kind);
    if (box) box.outerHTML = _crBindingFieldChecks(prefix, kind, _crBindingChecked(prefix, kind));
  });
  ['FieldA', 'FieldB'].forEach(function(suffix) {
    var el = document.getElementById(prefix + 'Bind' + suffix);
    if (el) el.outerHTML = _crBindingFieldSelect(prefix + 'Bind' + suffix, el.value);
  });
  ['AggUnit', 'DevUnit'].forEach(function(suffix) {
    var el = document.getElementById(prefix + 'Bind' + suffix);
    if (el) el.innerHTML = _crBindingUnitOptions(el.value, prefix);
  });
  var hint = document.getElementById(prefix + 'BindScopeHint');
  if (hint) hint.textContent = _crBindingScope(prefix).kind === 'unknown' ? t('先选择明确的规则范围') : '';
}

window._crBindingEditorHtml = function (prefix, binding, scope) {
  var b = binding || {};
  _crBindingContexts[prefix] = { scope: scope || null, existing: Array.isArray(b.fields) ? b.fields.slice() : [b.field_a, b.field_b].filter(Boolean) };
  var form = b.form || '';
  var forbidden = form === 'forbidden' ? b : {};
  var aggregate = form === 'aggregate' ? b : {};
  var deviation = form === 'deviation' ? b : {};
  var dir = forbidden.direction || 'both';
  return '<div class="form-group" id="' + prefix + 'BindBox"><label class="form-label">' + t('结构化约束（可选）') + '</label>' +
    '<div id="' + prefix + 'BindScopeHint" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + (_crBindingScope(prefix).kind === 'unknown' ? t('先选择明确的规则范围') : '') + '</div>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:4px">' + t('设置后，系统能在方案校核中自动判断这条规则是否被违反；不设置则只作文字说明，校核时会提示「无法自动校核」。') + '</div>' +
    '<select class="form-select" id="' + prefix + 'BindForm" ' + gwAction.on('change', 'rules.bindingFormChange', prefix) + '>' +
      _crBindingForms.map(function (o) { return '<option value="' + escapeHtml(o.v) + '"' + (o.v === form ? ' selected' : '') + '>' + escapeHtml(t(o.label)) + '</option>'; }).join('') +
    '</select>' +
    // 禁止调整
    '<div id="' + prefix + 'BindPanel_forbidden" style="display:none;margin-top:8px">' +
      '<div class="form-label">' + t('禁止调整的参数') + '</div>' + _crBindingFieldChecks(prefix, 'forbidden', forbidden.fields) +
      '<div class="form-row" style="margin-top:6px">' +
        '<div class="form-group"><label class="form-label">' + t('允许的单次调整量（留空 = 完全禁止调整）') + '</label><input class="form-input" id="' + prefix + 'BindMaxChange" type="number" min="0" step="any"' + _crNumAttr(forbidden.max_change) + '></div>' +
        '<div class="form-group"><label class="form-label">' + t('限制的方向') + '</label><select class="form-select" id="' + prefix + 'BindDirection">' +
          '<option value="both"' + (dir === 'both' ? ' selected' : '') + '>' + t('上调和下调都限制') + '</option>' +
          '<option value="increase"' + (dir === 'increase' ? ' selected' : '') + '>' + t('只限制上调') + '</option>' +
          '<option value="decrease"' + (dir === 'decrease' ? ' selected' : '') + '>' + t('只限制下调') + '</option>' +
        '</select></div>' +
      '</div>' +
    '</div>' +
    // 合计上下限
    '<div id="' + prefix + 'BindPanel_aggregate" style="display:none;margin-top:8px">' +
      '<div class="form-label">' + t('参与合计的参数') + '</div>' + _crBindingFieldChecks(prefix, 'aggregate', aggregate.fields) +
      '<div class="form-row" style="margin-top:6px">' +
        '<div class="form-group"><label class="form-label">' + t('合计方式') + '</label><select class="form-select" id="' + prefix + 'BindMethod">' +
          '<option value="sum"' + (aggregate.method !== 'mean' ? ' selected' : '') + '>' + t('求和') + '</option>' +
          '<option value="mean"' + (aggregate.method === 'mean' ? ' selected' : '') + '>' + t('求平均') + '</option></select></div>' +
          '<div class="form-group"><label class="form-label">' + t('单位') + '</label><select class="form-select" id="' + prefix + 'BindAggUnit">' + _crBindingUnitOptions(aggregate.unit, prefix) + '</select></div>' +
      '</div>' +
      '<div class="form-row">' +
        '<div class="form-group"><label class="form-label">' + t('合计下限（可选）') + '</label><input class="form-input" id="' + prefix + 'BindAggLower" type="number" step="any"' + _crNumAttr(aggregate.lower) + '></div>' +
        '<div class="form-group"><label class="form-label">' + t('合计上限（可选）') + '</label><input class="form-input" id="' + prefix + 'BindAggUpper" type="number" step="any"' + _crNumAttr(aggregate.upper) + '></div>' +
      '</div>' +
    '</div>' +
    // 偏差上限
    '<div id="' + prefix + 'BindPanel_deviation" style="display:none;margin-top:8px">' +
      '<div class="form-row">' +
        '<div class="form-group"><label class="form-label">' + t('设定值参数') + '</label>' + _crBindingFieldSelect(prefix + 'BindFieldA', deviation.field_a) + '</div>' +
        '<div class="form-group"><label class="form-label">' + t('实测值参数') + '</label>' + _crBindingFieldSelect(prefix + 'BindFieldB', deviation.field_b) + '</div>' +
      '</div>' +
      '<div class="form-row">' +
        '<div class="form-group"><label class="form-label">' + t('允许的最大偏差') + '</label><input class="form-input" id="' + prefix + 'BindMaxDev" type="number" min="0" step="any"' + _crNumAttr(deviation.max_deviation) + '></div>' +
        '<div class="form-group"><label class="form-label">' + t('单位') + '</label><select class="form-select" id="' + prefix + 'BindDevUnit">' + _crBindingUnitOptions(deviation.unit, prefix) + '</select></div>' +
      '</div>' +
    '</div>' +
  '</div>';
};

window._crBindingSyncPanels = function (prefix) {
  var sel = document.getElementById(prefix + 'BindForm');
  var form = sel ? sel.value : '';
  ['forbidden', 'aggregate', 'deviation'].forEach(function (kind) {
    var panel = document.getElementById(prefix + 'BindPanel_' + kind);
    if (panel) panel.style.display = (kind === form) ? '' : 'none';
  });
};

function _crBindingNum(id) {
  var el = document.getElementById(id);
  if (!el || el.value === '') return null;
  var n = Number(el.value);
  return isFinite(n) ? n : NaN;
}
function _crBindingChecked(prefix, kind) {
  var box = document.getElementById(prefix + 'BindFields_' + kind);
  if (!box) return [];
  return Array.prototype.slice.call(box.querySelectorAll('input[type=checkbox]:checked')).map(function (el) { return el.value; });
}

// 读取编辑器内容 → { binding_form, binding }（未设置为 null/null）；客户端只做必填提示，合法性以服务端校验为准。
window._crBindingRead = function (prefix) {
  var sel = document.getElementById(prefix + 'BindForm');
  var form = sel ? sel.value : '';
  if (!form) return { binding_form: null, binding: null };
  if (form === 'forbidden') {
    var fields = _crBindingChecked(prefix, 'forbidden');
    if (!fields.length) return { invalidMessage: t('请至少勾选一个禁止调整的参数') };
    var maxChange = _crBindingNum(prefix + 'BindMaxChange');
    if (maxChange !== null && !(maxChange > 0)) return { invalidMessage: t('允许的单次调整量必须大于 0，留空表示完全禁止调整') };
    var dirEl = document.getElementById(prefix + 'BindDirection');
    return { binding_form: 'forbidden', binding: { form: 'forbidden', fields: fields, max_change: maxChange, direction: maxChange === null ? 'both' : (dirEl ? dirEl.value : 'both') } };
  }
  if (form === 'aggregate') {
    var aggFields = _crBindingChecked(prefix, 'aggregate');
    if (!aggFields.length) return { invalidMessage: t('请至少勾选一个参与合计的参数') };
    var lower = _crBindingNum(prefix + 'BindAggLower');
    var upper = _crBindingNum(prefix + 'BindAggUpper');
    if (lower === null && upper === null) return { invalidMessage: t('合计的上下限至少填一个') };
    if (lower !== null && upper !== null && !(lower < upper)) return { invalidMessage: t('合计上限必须大于下限') };
    var methodEl = document.getElementById(prefix + 'BindMethod');
    var unitEl = document.getElementById(prefix + 'BindAggUnit');
    return { binding_form: 'aggregate', binding: { form: 'aggregate', fields: aggFields, method: methodEl ? methodEl.value : 'sum', lower: lower, upper: upper, unit: unitEl && unitEl.value ? unitEl.value : null } };
  }
  var a = (document.getElementById(prefix + 'BindFieldA') || {}).value;
  var b = (document.getElementById(prefix + 'BindFieldB') || {}).value;
  if (!a || !b) return { invalidMessage: t('请选择设定值参数和实测值参数') };
  if (a === b) return { invalidMessage: t('设定值参数和实测值参数不能是同一个') };
  var maxDev = _crBindingNum(prefix + 'BindMaxDev');
  if (maxDev === null || !(maxDev > 0)) return { invalidMessage: t('请填写大于 0 的最大偏差') };
  var devUnitEl = document.getElementById(prefix + 'BindDevUnit');
  return { binding_form: 'deviation', binding: { form: 'deviation', field_a: a, field_b: b, max_deviation: maxDev, unit: devUnitEl && devUnitEl.value ? devUnitEl.value : null } };
};

// 详情页：一句人话描述当前结构化约束（不露字段编码）
window._crBindingSummary = function (rule) {
  if (!rule || !rule.binding_form || !rule.binding_json) return '';
  var b;
  try { b = JSON.parse(rule.binding_json); } catch (e) { return ''; }
  if (!b) return '';
  var names = function (codes) { return (codes || []).map(_crBindingFieldName).join('、'); };
  if (b.form === 'forbidden') {
    if (b.max_change === null || b.max_change === undefined) return t('禁止调整：{names}', { names: names(b.fields) });
    var dirText = b.direction === 'increase' ? t('上调') : b.direction === 'decrease' ? t('下调') : t('调整');
    return t('{names} 单次{dir}不得超过 {n}', { names: names(b.fields), dir: dirText, n: b.max_change });
  }
  if (b.form === 'aggregate') {
    var unit = b.unit || '';
    var parts = [];
    if (b.lower !== null && b.lower !== undefined) parts.push(t('不低于 {n}', { n: b.lower + unit }));
    if (b.upper !== null && b.upper !== undefined) parts.push(t('不高于 {n}', { n: b.upper + unit }));
    return t('{names} 的{method}', { names: names(b.fields), method: b.method === 'mean' ? t('平均') : t('合计') }) + parts.join('，');
  }
  if (b.form === 'deviation') return t('{a} 与 {b} 的偏差不得超过 {n}', { a: _crBindingFieldName(b.field_a), b: _crBindingFieldName(b.field_b), n: b.max_deviation + (b.unit || '') });
  return '';
};

window.showCreateRuleModal = async function() {
  // 问题#11：加载作用域来源（区域/工段/字段/单元节点）+ 已有规则编码（自动生成用）
  var existingCodes = [];
  await _loadScopeSources();
  try { var rr = await window.api.rule.listConstraintRules(); var rules = (rr && rr.data) ? rr.data : (Array.isArray(rr) ? rr : []); existingCodes = rules.map(function(r){ return r.rule_code; }); } catch (e) {}

  var autoCode = window.genSequentialCode('RULE_', existingCodes);

  var body =
    '<div class="form-group"><label class="form-label">' + t('规则编码') + '</label>' +
      '<div style="display:flex;gap:8px;align-items:center">' +
        '<input class="form-input" id="crCode" value="' + escapeHtml(autoCode) + '" readonly style="flex:1;background:var(--bg-secondary)">' +
        '<label style="display:flex;align-items:center;gap:4px;white-space:nowrap;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);cursor:pointer"><input type="checkbox" id="crCodeCustom" ' + gwAction.on('change', 'rules.toggleCodeCustom') + '>' + t('自定义') + '</label>' +
      '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:3px">' + t('默认按序自动生成，如需手填请勾选「自定义」') + '</div>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('规则名称') + '</label><input class="form-input" id="crName" placeholder="' + t('如 反应温度上限') + '"></div>' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">' + t('规则类型') + '</label><select class="form-select" id="crType">' +
        Object.keys(ruleTypeLabels).map(function(k) { return '<option value="' + k + '">' + t(ruleTypeLabels[k]) + '</option>'; }).join('') +
      '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('优先级') + '</label><select class="form-select" id="crPriority"><option value="high">' + t('高') + '</option><option value="medium" selected>' + t('中') + '</option><option value="low">' + t('低') + '</option></select></div>' +
    '</div>' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">' + t('触发动作') + '</label><select class="form-select" id="crAction"><option value="block">' + t('阻断') + '</option><option value="warn">' + t('警告') + '</option><option value="notify">' + t('通知') + '</option></select></div>' +
      '<div class="form-group"><label class="form-label">' + t('作用域类型') + '</label><select class="form-select" id="crScope" ' + gwAction.on('change', 'rules.scopeTypeChange') + '><option value="area">' + t('区域') + '</option><option value="stage">' + t('阶段') + '</option><option value="unit">' + t('单元') + '</option><option value="metric">' + t('指标') + '</option></select></div>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('作用域编码（按类型自动拉取系统已有项）') + '</label><select class="form-select" id="crScopeCode" ' + gwAction.on('change', 'rules.scopeCodeChange') + '></select></div>' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">' + t('下限') + '</label><input class="form-input" id="crLower" type="number" placeholder="' + t('可选') + '" ' + gwAction.on('input', 'rules.lowerBoundInput') + '></div>' +
      '<div class="form-group"><label class="form-label">' + t('上限') + '</label><input class="form-input" id="crUpper" type="number" placeholder="' + t('可选') + '" ' + gwAction.on('input', 'rules.upperBoundInput') + '></div>' +
    '</div>' +
    // 问题#11③：触发表达式可视化构建器（运算符 + 数值），自动合成可读表达式
    '<div class="form-group"><label class="form-label">' + t('触发条件（可视化构建）') + '</label>' +
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
        '<span id="crExprField" style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('（选择作用域）') + '</span>' +
        '<select class="form-select" id="crExprOp" style="width:140px" ' + gwAction.on('change', 'rules.exprOpChange') + '>' +
          '<option value="gt">' + t('大于 >') + '</option>' +
          '<option value="lt">' + t('小于 <') + '</option>' +
          '<option value="gte">' + t('大于等于 ≥') + '</option>' +
          '<option value="lte">' + t('小于等于 ≤') + '</option>' +
          '<option value="eq">' + t('等于 =') + '</option>' +
          '<option value="between" selected>' + t('在区间内 [下限, 上限]') + '</option>' +
        '</select>' +
        '<input class="form-input" id="crExprValue" type="number" placeholder="' + t('阈值（非区间时）') + '" style="width:120px;display:none" ' + gwAction.on('input', 'rules.exprValueInput') + '>' +
        // #5②：「在区间内」时就地显示两个独立框（下限/上限），与下方「下限/上限」字段双向同步
        '<span id="crBetweenBox" style="display:inline-flex;gap:6px;align-items:center">' +
          '<input class="form-input" id="crExprLo" type="number" placeholder="' + t('下限') + '" style="width:96px" ' + gwAction.on('input', 'rules.betweenSync', 'lo') + '>' +
          '<span style="color:var(--text-secondary)">~</span>' +
          '<input class="form-input" id="crExprHi" type="number" placeholder="' + t('上限') + '" style="width:96px" ' + gwAction.on('input', 'rules.betweenSync', 'hi') + '>' +
        '</span>' +
      '</div>' +
      '<div style="margin-top:6px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('表达式预览：') + '<code id="crExprPreview" style="color:var(--text-primary)">—</code></div>' +
      '<input type="hidden" id="crExpr">' +
    '</div>' +
    _crBindingEditorHtml('cr', null) +
    '<div class="form-group"><label class="form-label">' + t('规则描述（可选）') + '</label><textarea class="form-textarea" id="crDesc" placeholder="' + t('描述规则含义') + '"></textarea></div>';
  showModal(t('创建约束规则'), body, '<button class="btn btn-outline" ' + gwAction('rules.closeModal') + '>' + t('取消') + '</button><button class="btn btn-primary" ' + gwAction('rules.createRule') + '>' + t('创建') + '</button>', true);
  _crUpdateScopeCodeOptions();
  _crToggleExprMode(); // #5②：按默认运算符（between）设置区间/单值框初始可见性
  _crBindingSyncPanels('cr');
};

// 问题#11②：按作用域类型刷新「作用域编码」下拉
window._crUpdateScopeCodeOptions = function() {
  var type = document.getElementById('crScope').value;
  var list = (window._crScopeSources && window._crScopeSources[type]) || [];
  var sel = document.getElementById('crScopeCode');
  sel.innerHTML = '<option value="">' + t('— 请选择 —') + '</option>' + list.map(function(it) {
    return '<option value="' + escapeHtml(it.code) + '">' + escapeHtml(it.code) + (it.name ? '（' + escapeHtml(it.name) + '）' : '') + '</option>';
  }).join('');
  _crSyncExprPreview();
  _crRefreshBindingCandidates('cr');
};

// #5②：运算符切换 → 区间用两个独立框、非区间用单阈值框
window._crToggleExprMode = function() {
  var op = document.getElementById('crExprOp').value;
  var between = (op === 'between');
  var single = document.getElementById('crExprValue');
  var box = document.getElementById('crBetweenBox');
  if (single) single.style.display = between ? 'none' : '';
  if (box) box.style.display = between ? 'inline-flex' : 'none';
  // 进入区间模式时，用下方「下限/上限」字段回填就地框
  if (between) {
    var lo = document.getElementById('crLower'), hi = document.getElementById('crUpper');
    var eLo = document.getElementById('crExprLo'), eHi = document.getElementById('crExprHi');
    if (eLo && lo) eLo.value = lo.value;
    if (eHi && hi) eHi.value = hi.value;
  }
  _crSyncExprPreview();
};

// #5②：就地区间框 ↔ 下方「下限/上限」字段双向同步（单一事实来源仍是 crLower/crUpper）
window._crBetweenSync = function(which) {
  if (which === 'lo') {
    var eLo = document.getElementById('crExprLo'), lo = document.getElementById('crLower');
    if (eLo && lo) lo.value = eLo.value;
  } else {
    var eHi = document.getElementById('crExprHi'), hi = document.getElementById('crUpper');
    if (eHi && hi) hi.value = eHi.value;
  }
  _crSyncExprPreview();
};

// 问题#11③：根据作用域 + 运算符 + 数值合成可读触发表达式（仅作描述/LLM 上下文，非机器解析）
window._crSyncExprPreview = function() {
  var scopeSel = document.getElementById('crScopeCode');
  var opt = scopeSel && scopeSel.selectedIndex >= 0 ? scopeSel.options[scopeSel.selectedIndex] : null;
  var label = (opt && opt.value) ? opt.text : t('指标值');
  var fieldEl = document.getElementById('crExprField'); if (fieldEl) fieldEl.textContent = label;
  var op = document.getElementById('crExprOp').value;
  var v = document.getElementById('crExprValue').value;
  var lo = document.getElementById('crLower').value;
  var hi = document.getElementById('crUpper').value;
  var opMap = { gt: '>', lt: '<', gte: '≥', lte: '≤', eq: '=' };
  var expr;
  if (op === 'between') {
    expr = t('{label} 应在区间 [{lo}, {hi}]', { label: label, lo: (lo !== '' ? lo : '?'), hi: (hi !== '' ? hi : '?') });
  } else {
    expr = label + ' ' + (opMap[op] || '>') + ' ' + (v !== '' ? v : '?');
  }
  var prev = document.getElementById('crExprPreview'); if (prev) prev.textContent = expr;
  var hidden = document.getElementById('crExpr'); if (hidden) hidden.value = expr;
};

window.createRule = async function() {
  var code = document.getElementById('crCode').value.trim();
  var name = document.getElementById('crName').value.trim();
  if (!code || !name) { showToast(t('请填写规则编码和名称'), 'error'); return; }
  var scopeCode = document.getElementById('crScopeCode').value.trim();
  if (!scopeCode) { showToast(t('请选择作用域编码'), 'error'); return; }
  var bindingRead = _crBindingRead('cr');
  if (bindingRead.invalidMessage) { showToast(bindingRead.invalidMessage, 'error'); return; }
  var data = {
    rule_code: code,
    rule_name: name,
    rule_type: document.getElementById('crType').value,
    target_scope_type: document.getElementById('crScope').value,
    target_scope_code: scopeCode,
    trigger_expression: document.getElementById('crExpr').value.trim(),
    lower_bound: safeParseFloat(document.getElementById('crLower').value),
    upper_bound: safeParseFloat(document.getElementById('crUpper').value),
    priority_level: document.getElementById('crPriority').value,
    hit_action: document.getElementById('crAction').value,
    rule_description: document.getElementById('crDesc').value.trim() || null,
    enabled: true,
    binding_form: bindingRead.binding_form,
    binding: bindingRead.binding
  };
  var token = await _rulesRequestAdminWriteToken(t('修改全局约束规则会影响规则引擎拦截，请二次验证'));
  if (!token) return;
  try {
    var res = await window.api.rule.createConstraintRule(data, token);
    if (_rulesWriteFailed(res, t('创建失败: '))) return;
    closeModal();
    showToast(t('规则创建成功'), 'success');
    renderRulesCenter();
  } catch (e) { showToast(t('创建失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.viewRuleDetail = async function(ruleId) {
  try {
    await _ensureRulesScopeMap();
    var rule = await window.api.rule.getConstraintRuleDetail(ruleId);
    var body = '<div class="detail-grid">' +
      '<div class="detail-item"><div class="label">' + t('规则编码') + '</div><div class="value">' + escapeHtml(rule.rule_code) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('规则名称') + '</div><div class="value">' + escapeHtml(rule.rule_name) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('规则类型') + '</div><div class="value">' + escapeHtml(t(ruleTypeLabels[rule.rule_type] || rule.rule_type)) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('优先级') + '</div><div class="value">' + escapeHtml(rule.priority_level === 'high' ? t('高') : rule.priority_level === 'low' ? t('低') : t('中')) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('触发动作') + '</div><div class="value">' + escapeHtml(rule.hit_action === 'block' ? t('阻断') : rule.hit_action === 'warn' ? t('警告') : t('通知')) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('作用域') + '</div><div class="value">' + escapeHtml(t(window.scopeTypeLabels && window.scopeTypeLabels[rule.target_scope_type] || rule.target_scope_type) + (rule.target_scope_type === 'global' || rule.target_scope_code === '*' ? '' : ' / ' + _resolveScopeName(rule.target_scope_type, rule.target_scope_code))) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('下限') + '</div><div class="value">' + (rule.lower_bound !== null ? rule.lower_bound : '-') + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('上限') + '</div><div class="value">' + (rule.upper_bound !== null ? rule.upper_bound : '-') + '</div></div>' +
    '</div>';
    await _loadScopeSources();
    var bindingText = _crBindingSummary(rule);
    body += '<div style="margin-top:12px;font-size:calc(12px * var(--font-scale))"><span style="color:var(--text-secondary)">' + t('结构化约束') + '：</span>' +
      (bindingText ? escapeHtml(bindingText) : '<span style="color:var(--text-muted)">' + t('未设置（只有文字说明，校核时无法自动判断）') + '</span>') + '</div>';
    if (rule.rule_description) {
      body += '<div style="margin-top:12px;padding:10px;background:var(--bg-tertiary);border-radius:4px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(rule.rule_description) + '</div>';
    }
    if (rule.rejection_evidence) {
      var evidence = rule.rejection_evidence;
      var evidenceRejected = Number(evidence.rejected_count || 0);
      var evidenceTotal = Number(evidence.total_count || 0);
      var evidenceRate = Math.round(Number(evidence.rejection_rate || 0) * 100);
      var evidenceScopeCode = rule.target_scope_code || evidence.action_target_code;
      var evidenceScopeName = _resolveScopeName(rule.target_scope_type || 'metric', evidenceScopeCode);
      // 详情面板不能把内部 field_code 当作人话名称；映射缺失时也不回退裸码。
      var evidenceTargetLabel = evidenceScopeName && evidenceScopeName !== evidenceScopeCode
        ? evidenceScopeName : t('未映射指标');
      var evidenceDirectionLabel = actionDirectionLabel(evidence.action_direction);
      var evidenceSourceCount = Number(evidence.source_recommendation_count || 0);
      body += '<div class="rejection-evidence-panel" style="margin-top:12px;padding:10px;background:color-mix(in srgb, var(--warning) 9%, transparent);border:1px solid color-mix(in srgb, var(--warning) 28%, transparent);border-radius:4px;font-size:calc(12px * var(--font-scale))">' +
        '<div style="font-weight:600;margin-bottom:6px">' + t('当前驳回证据') + ' · ' + t('实时聚合') + '</div>' +
        '<div>' + escapeHtml(t('目标')) + '：' + escapeHtml(evidenceTargetLabel) +
          '　' + escapeHtml(t('方向')) + '：' + escapeHtml(evidenceDirectionLabel) + '</div>' +
        '<div>' + escapeHtml(t('当前语料驳回')) + '：' + escapeHtml(String(evidenceRejected) + '/' + String(evidenceTotal) + ' (' + String(evidenceRate) + '%)') +
          '　' + escapeHtml(t('触发时锚定来源')) + '：' + escapeHtml(String(evidenceSourceCount)) + ' ' + escapeHtml(t('条建议')) + '</div>' +
      '</div>';
    }
    var footer = '<button class="btn btn-outline" ' + gwAction('rules.closeModal') + '>' + t('关闭') + '</button>' +
      '<button class="btn btn-primary btn-sm" ' + gwAction('rules.viewDetailEdit', rule.id) + '>' + t('编辑') + '</button>';
    showModal(t('规则详情'), body, footer);
  } catch (e) { showToast(t('获取规则详情失败'), 'error'); }
};

window.showEditRuleModal = async function(ruleId) {
  var rule;
  try { rule = await window.api.rule.getConstraintRuleDetail(ruleId); } catch(e) { showToast(t('获取规则失败'), 'error'); return; }
  await _loadScopeSources();
  var body = '<div class="form-group"><label class="form-label">' + t('规则编码') + '</label><input class="form-input" id="erCode" value="' + escapeHtml(rule.rule_code) + '"></div>' +
    '<div class="form-group"><label class="form-label">' + t('规则名称') + '</label><input class="form-input" id="erName" value="' + escapeHtml(rule.rule_name) + '"></div>' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">' + t('规则类型') + '</label><select class="form-select" id="erType">' +
        Object.keys(ruleTypeLabels).map(function(k) { return '<option value="' + k + '"' + (rule.rule_type === k ? ' selected' : '') + '>' + t(ruleTypeLabels[k]) + '</option>'; }).join('') +
      '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('优先级') + '</label><select class="form-select" id="erPriority">' +
        ['high','medium','low'].map(function(v) { return '<option value="' + v + '"' + (rule.priority_level === v ? ' selected' : '') + '>' + (v === 'high' ? t('高') : v === 'low' ? t('低') : t('中')) + '</option>'; }).join('') +
      '</select></div>' +
    '</div>' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">' + t('触发动作') + '</label><select class="form-select" id="erAction">' +
        ['block','warn','notify'].map(function(v) { return '<option value="' + v + '"' + (rule.hit_action === v ? ' selected' : '') + '>' + (v === 'block' ? t('阻断') : v === 'warn' ? t('警告') : t('通知')) + '</option>'; }).join('') +
      '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('作用域类型') + '</label><select class="form-select" id="erScope" ' + gwAction.on('change', 'rules.editScopeTypeChange') + '>' +
        ['area','stage','unit','metric'].map(function(v) { return '<option value="' + v + '"' + (rule.target_scope_type === v ? ' selected' : '') + '>' + (v === 'area' ? t('区域') : v === 'stage' ? t('阶段') : v === 'unit' ? t('单元') : t('指标')) + '</option>'; }).join('') +
      '</select></div>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('作用域编码（按类型自动拉取系统已有项）') + '</label><select class="form-select" id="erScopeCode" ' + gwAction.on('change', 'rules.editScopeCodeChange') + '></select></div>' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">' + t('下限') + '</label><input class="form-input" id="erLower" type="number" value="' + (rule.lower_bound !== null ? rule.lower_bound : '') + '"></div>' +
      '<div class="form-group"><label class="form-label">' + t('上限') + '</label><input class="form-input" id="erUpper" type="number" value="' + (rule.upper_bound !== null ? rule.upper_bound : '') + '"></div>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('触发表达式') + '</label><input class="form-input" id="erExpr" value="' + escapeHtml(rule.trigger_expression || '') + '"></div>' +
    (rule.target_scope_type === 'global' ? '' : _crBindingEditorHtml('er', _crParseBinding(rule), rule)) +
    '<div class="form-group"><label class="form-label">' + t('规则描述') + '</label><textarea class="form-textarea" id="erDesc">' + escapeHtml(rule.rule_description || '') + '</textarea></div>' +
    '<div class="form-group"><label class="form-label">' + t('状态') + '</label><div class="form-check"><input type="checkbox" id="erEnabled" ' + (rule.enabled ? 'checked' : '') + '><label>' + t('启用') + '</label></div></div>';
  showModal(t('编辑规则 — ') + escapeHtml(rule.rule_name), body,
    '<button class="btn btn-outline" ' + gwAction('rules.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('rules.saveEdit', ruleId) + '>' + t('保存') + '</button>');
  // 按当前作用域类型填充「编码（名称）」下拉并预选当前值
  _populateScopeCodeSelect('erScope', 'erScopeCode', rule.target_scope_code || '');
  _crBindingSyncPanels('er');
};

function _crParseBinding(rule) {
  if (!rule || !rule.binding_json) return null;
  try { return JSON.parse(rule.binding_json); } catch (e) { return null; }
}

window.saveEditRule = async function(ruleId) {
  var bindingRead = document.getElementById('erBindForm') ? _crBindingRead('er') : null;
  if (bindingRead && bindingRead.invalidMessage) { showToast(bindingRead.invalidMessage, 'error'); return; }
  var data = {
    rule_code: document.getElementById('erCode').value.trim(),
    rule_name: document.getElementById('erName').value.trim(),
    rule_type: document.getElementById('erType').value,
    target_scope_type: document.getElementById('erScope').value,
    target_scope_code: document.getElementById('erScopeCode').value.trim(),
    trigger_expression: document.getElementById('erExpr').value.trim(),
    lower_bound: safeParseFloat(document.getElementById('erLower').value),
    upper_bound: safeParseFloat(document.getElementById('erUpper').value),
    priority_level: document.getElementById('erPriority').value,
    hit_action: document.getElementById('erAction').value,
    rule_description: document.getElementById('erDesc').value.trim() || null,
    enabled: document.getElementById('erEnabled').checked
  };
  if (bindingRead) { data.binding_form = bindingRead.binding_form; data.binding = bindingRead.binding; }
  if (!data.rule_code || !data.rule_name) { showToast(t('请填写规则编码和名称'), 'error'); return; }
  var token = await _rulesRequestAdminWriteToken(t('修改全局约束规则会影响规则引擎拦截，请二次验证'));
  if (!token) return;
  try {
    var res = await window.api.rule.updateConstraintRule(ruleId, data, token);
    if (_rulesWriteFailed(res, t('保存失败: '))) return;
    closeModal();
    showToast(t('规则保存成功'), 'success');
    renderRulesCenter();
  } catch (e) { showToast(t('保存失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.toggleRuleEnabled = async function(ruleId, currentEnabled) {
  var token = await _rulesRequestAdminWriteToken(t('启用或禁用全局约束规则会影响规则引擎拦截，请二次验证'));
  if (!token) return;
  try {
    var res = await window.api.rule.updateConstraintRule(ruleId, { enabled: !currentEnabled }, token);
    if (_rulesWriteFailed(res, t('操作失败: '))) return;
    renderRulesCenter();
  } catch (e) { showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// 问题#9：删除约束规则（需 Capability Token 二次确认）
window.deleteConstraintRule = async function(ruleId, ruleCode) {
  showConfirmModal(t('确定删除约束规则「{code}」？\n\n删除后该规则将不再参与规则引擎的违规拦截，且不可恢复。', { code: ruleCode }), async function() {
    var token = await requestCapabilityToken('rule:deleteConstraintRule', t('删除约束规则会影响规则引擎的违规拦截，请二次验证'));
    if (!token) return; // 用户取消验证
    try {
      var res = await window.api.rule.deleteConstraintRule(ruleId, token);
      if (res && res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
      showToast(t('已删除规则：') + ruleCode, 'success');
      renderRulesCenter();
    } catch (e) { showToast(t('删除失败：') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

// P5-3 驳回沉淀：确认激活草稿规则（需 Capability Token）
window.confirmDraftRule = async function(ruleId) {
  showConfirmModal(t('确认启用此草稿规则？\n\n该规则由驳回沉淀机制自动生成，启用后将参与规则引擎的违规拦截，请确认工艺知识正确后再启用。'), async function() {
    var token = await _rulesRequestAdminWriteToken(t('启用草稿约束规则会影响规则引擎拦截，请二次验证'), 'rule:confirmDraftRule');
    if (!token) return;
    try {
      var res = await window.api.rule.confirmDraftRule(ruleId, token);
      if (res && res.ok === false) { showToast(t('确认失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
      showToast(t('草稿规则已确认启用'), 'success');
      renderRulesCenter();
    } catch (e) { showToast(t('确认失败：') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

// P5-3 驳回沉淀：忽略草稿规则（指纹入忽略表，不再重复生成）
window.ignoreDraftRule = async function(ruleId) {
  showConfirmModal(t('忽略此草稿规则？\n\n忽略后该驳回模式不会再自动生成规则草稿，你可以稍后在「创建规则」中手动添加。'), async function() {
    if (!currentUserInfo || currentUserInfo.role !== 'admin') {
      showToast(t('此操作仅限管理员'), 'error');
      return;
    }
    var token = await requestCapabilityToken('rule:ignoreDraftRule', t('忽略草稿约束规则会永久记录该模式，请二次验证'));
    if (!token) return;
    try {
      var res = await window.api.rule.ignoreDraftRule(ruleId, token);
      if (res && res.ok === false) { showToast(t('操作失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
      showToast(t('已忽略该草稿规则'), 'success');
      renderRulesCenter();
    } catch (e) { showToast(t('操作失败：') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

window.exportConstraintRules = async function() {
  try {
    var result = await window.api.rule.exportConstraintRules();
    if (result && result.ok) {
      showToast(t('已导出 {count} 条规则到 {path}', { count: result.count, path: result.filePath }), 'success');
    } else if (result && !result.canceled) {
      showToast(t('导出失败: ') + gwApiErr(result, t('未知错误')), 'error');
    }
  } catch (e) { showToast(t('导出失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.importConstraintRules = async function() {
  if (!currentUserInfo || currentUserInfo.role !== 'admin') {
    showToast(t('此操作仅限管理员'), 'error');
    return;
  }
  try {
    var result = await window.api.rule.previewConstraintRulesImport();
    if (!result || result.ok === false) {
      showToast(t('导入失败: ') + gwApiErr(result, t('未知错误')), 'error');
      return;
    }
    var preview = result.data || {};
    if (preview.canceled) return;
    var summary = '<div class="detail-grid">' +
      '<div class="detail-item"><div class="label">' + t('文件') + '</div><div class="value">' + escapeHtml(preview.file_name || '—') + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('数据行') + '</div><div class="value mono-num">' + escapeHtml(String(preview.total_rows || 0)) + '</div></div>' +
      '<div class="detail-item" style="grid-column:1/-1"><div class="label">' + t('文件 SHA-256') + '</div><div class="value mono-num" style="word-break:break-all">' + escapeHtml(preview.file_sha256 || '—') + '</div></div>' +
      '</div>';
    if (!preview.valid) {
      var errors = Array.isArray(preview.errors) ? preview.errors : [];
      var errorRows = errors.slice(0, 30).map(function(item) {
        return '<tr><td class="mono-num">' + escapeHtml(String(item.row || '—')) + '</td><td>' +
          escapeHtml(item.code || '—') + '</td><td>' + escapeHtml(item.message || item.errorCode || t('未知错误')) + '</td></tr>';
      }).join('');
      var errorBody = summary +
        '<div class="alert alert-error" style="margin-top:12px">' +
          escapeHtml(t('共 {total} 行，发现 {errors} 个错误，未写入任何规则。', { total: preview.total_rows || 0, errors: errors.length })) +
        '</div>' +
        '<div class="table-scroll" style="max-height:320px"><table class="data-table"><thead><tr><th class="col-num">' + t('行号') +
        '</th><th>' + t('规则编码') + '</th><th>' + t('错误原因') + '</th></tr></thead><tbody>' + errorRows + '</tbody></table></div>';
      showModal(t('导入校验未通过'), errorBody,
        '<button class="btn btn-primary" ' + gwAction('rules.closeModal') + '>' + t('关闭') + '</button>');
      return;
    }
    _rulesImportPreviewId = preview.preview_id;
    showModal(t('确认导入约束规则'), summary +
      '<div class="alert alert-warning" style="margin-top:12px">' +
      escapeHtml(t('已通过全量校验，将原子写入 {count} 条规则。', { count: preview.valid_rows || 0 })) +
      '</div>',
      '<button class="btn btn-outline" ' + gwAction('rules.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('rules.confirmImport') + '>' + t('确认导入') + '</button>');
  } catch (e) { showToast(t('导入失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.confirmConstraintRulesImport = async function() {
  if (!_rulesImportPreviewId) {
    showToast(t('导入预览已失效，请重新选择文件'), 'error');
    return;
  }
  var token = await requestCapabilityToken('rule:importConstraintRules', t('导入全局约束规则会影响规则引擎拦截，请二次验证'));
  if (!token) return;
  try {
    var result = await window.api.rule.importConstraintRules(_rulesImportPreviewId, token);
    if (!result || result.ok === false) {
      showToast(t('导入失败: ') + gwApiErr(result, t('未知错误')), 'error');
      return;
    }
    var imported = result.data ? result.data.imported : 0;
    _rulesImportPreviewId = null;
    closeModal();
    showToast(t('导入完成：成功 {imported} 条', { imported: imported }), 'success');
    _rulesPage = 1;
    renderRulesCenter();
  } catch (e) {
    showToast(t('导入失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// ============================================================
// V5.3 E2 — 表达式约束（跨字段关系）管理区
// 后端契约：src/services/expression-rule-service.ts（AST 校验/求值/人语化 + CRUD）。
// UX 公约：结构化拼装（条件行：左操作数 [可选算术] 比较符 右操作数），禁裸表达式文本框、禁手打字段编码；
// 字段一律下拉选择、上屏优先显示中文名（_exprFieldOpts 来自 dict.listFields）。
// ============================================================

var _exprRulesCache = [];       // 最近一次加载的表达式规则列表（供切换启用/编辑取整条数据）
var _exprProcessList = null;    // 工艺下拉数据源缓存（graph.listProcesses）
var _exprFieldOpts = null;      // 字段下拉数据源缓存（dict.listFields → [{code,name}]）
var _exprEditorRows = [];       // 当前弹窗编辑中的条件行模型
var _exprEditorConnector = 'and'; // 当前弹窗条件行之间的且/或连接符
var _exprFreeTextOverrides = {}; // V5.3 W3：快捷输入本次解析会话内，已选定的多义字段名 → code 覆盖
var _exprFreeTextPending = null; // V5.3 W3：当前待用户选择的多义字段候选 { name, candidates }

var EXPR_CMP_OPS = ['>', '>=', '<', '<=', '==', '!='];
var EXPR_ARITH_OPS = ['+', '-', '*', '/'];
var EXPR_LOGIC_OPS = ['and', 'or'];
// 人语化措辞对齐后端 describeExprAst（expression-rule-service.ts）
var _EXPR_OP_CN = {
  '+': '加', '-': '减', '*': '乘', '/': '除以',
  '>': '必须大于', '>=': '必须不小于', '<': '必须小于', '<=': '必须不大于',
  '==': '必须等于', '!=': '必须不等于',
  'and': '且', 'or': '或'
};

async function _renderExpressionRulesTab() {
  var el = getPageContentEl();
  if (!el) return;
  if (!el.querySelector('#exprListWrap')) showSkeleton(el, 5);
  var rules = [];
  try {
    var res = await window.api.rule.listExpressionRules();
    rules = (res && res.data) ? res.data : [];
  } catch (e) { /* ignore */ }
  if (!_exprProcessList) {
    try {
      var pr = await window.api.graph.listProcesses();
      _exprProcessList = (pr && pr.data) ? pr.data : [];
    } catch (e) { _exprProcessList = []; }
  }
  _exprRulesCache = rules;

  // 空态只保留中央主入口，避免与工具条“新建”重复；已有规则时再显示工具条入口。
  var actions = rules.length ? ['<button class="gw-btn primary" ' + gwAction('rules.exprShowModal', 0) + '>+ ' + t('新建表达式约束') + '</button>'] : [];
  var toolbarHtml = gwToolbar({ filters: [], actions: actions, count: rules.length + ' ' + t('条') });

  var html = '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' +
    '<div class="toolbar p-3 border-b">' + _rulesCenterTabBar() + '</div>' +
    '<div class="p-3 border-b"><span class="card-subtitle" style="margin-top:0">' + t('跨字段关系约束（如 反应温度 必须大于 夹套温度 加 5），条件命中失败即判违规；硬约束参与拦截，软约束仅告警。') + '</span></div>' +
    '<div class="p-4 border-b">' + toolbarHtml + '</div>' +
    '<div id="exprListWrap" class="flex-1 overflow-auto" style="min-height:0">';

  if (rules.length === 0) {
    html += gwEmpty({
      icon: 'shield',
      title: t('暂无表达式约束规则'),
      desc: t('可从常用模板开始，也可以新建一条完全自定义的跨字段关系约束。'),
      action: '<div style="display:flex;justify-content:center;flex-wrap:wrap;gap:8px"><button class="gw-btn primary" ' + gwAction('rules.exprShowModal', 0, 'compare') + '>' + t('字段比较模板') + '</button><button class="gw-btn" ' + gwAction('rules.exprShowModal', 0, 'upper_limit') + '>' + t('上限保护模板') + '</button><button class="gw-btn" ' + gwAction('rules.exprShowModal', 0) + '>+ ' + t('新建表达式约束') + '</button></div>'
    });
  } else {
    html += gwDataTable({
      columns: [
        { key: 'name', label: t('规则名称'), render: function(r) {
          return '<span class="txt-1line" title="' + escapeHtml(r.name) + '">' + escapeHtml(r.name) + '</span>';
        } },
        { key: 'scope', label: t('作用域'), render: function(r) {
          return escapeHtml(_exprScopeLabel(r.process_code));
        } },
        { key: 'description', label: t('规则描述'), render: function(r) {
          return '<span class="txt-1line" title="' + escapeHtml(r.description || '') + '">' + escapeHtml(r.description || '') + '</span>';
        } },
        { key: 'severity', label: t('级别'), align: 'center', render: function(r) {
          return '<span class="gw-tag ' + (r.severity === 'hard' ? 'tag-danger' : 'tag-warning') + '"><span class="dot"></span>' + (r.severity === 'hard' ? t('硬约束') : t('软约束')) + '</span>';
        } },
        { key: 'enabled', label: t('状态'), align: 'center', render: function(r) {
          return '<span class="gw-tag ' + (r.enabled ? 'tag-success' : 'tag-draft') + '"><span class="dot"></span>' + (r.enabled ? t('启用') : t('禁用')) + '</span>';
        } },
        { key: 'ops', label: t('操作'), align: 'right', render: function(r) {
          return '<button class="btn btn-outline btn-sm" ' + gwAction('rules.exprShowModal', r.id) + '>' + t('编辑') + '</button> ' +
            '<button class="btn btn-' + (r.enabled ? 'warning' : 'outline') + ' btn-sm" ' + gwAction('rules.exprToggleEnabled', r.id, (r.enabled ? 1 : 0)) + '>' + (r.enabled ? t('禁用') : t('启用')) + '</button> ' +
            '<button class="btn btn-danger btn-sm" ' + gwAction('rules.exprDeleteRule', r.id, String(r.name || '')) + '>' + t('删除') + '</button>';
        } }
      ],
      rows: rules,
      opts: { minWidth: 900, wrapCls: '', wrapStyle: '' }
    });
  }
  html += '</div></div></div>';
  el.innerHTML = html;
}

// 作用域展示名：null/未匹配 → 全局；否则回退工艺编码本身（工艺名缺失时）
function _exprScopeLabel(processCode) {
  if (!processCode) return t('全局');
  var p = (_exprProcessList || []).filter(function(x) { return x.process_code === processCode; })[0];
  return p ? p.process_name : processCode;
}

async function _exprLoadFieldOpts() {
  if (_exprFieldOpts) return;
  try {
    var r = await window.api.dict.listFields();
    var arr = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
    _exprFieldOpts = arr.map(function(f) { return { code: f.field_code, name: f.field_name || f.field_code }; });
  } catch (e) { _exprFieldOpts = []; }
}

function _exprFieldName(code) {
  var f = (_exprFieldOpts || []).filter(function(x) { return x.code === code; })[0];
  return f ? f.name : (code || '');
}

function _exprFieldSelectHtml(selectedCode) {
  var opts = '<option value="">' + t('— 选择字段 —') + '</option>';
  (_exprFieldOpts || []).forEach(function(f) {
    opts += '<option value="' + escapeHtml(f.code) + '"' + (f.code === selectedCode ? ' selected' : '') + '>' + escapeHtml(f.name) + '</option>';
  });
  return opts;
}

window.toggleExpressionRuleEnabled = async function(ruleId, currentEnabled) {
  var rule = (_exprRulesCache || []).filter(function(r) { return r.id === ruleId; })[0];
  if (!rule) { showToast(t('规则已失效，请刷新后重试'), 'error'); return; }
  // V6.4 B1：saveExpressionRule 需要 rule.expression.edit 二次验证（handler 一直在校验，
  // 此前 preload 把 token 丢了，所以启用/停用表达式约束是 100% 失败的）。
  var toggleToken = await _rulesRequestAdminWriteToken(t('启用或停用表达式约束会立即改变规则引擎的拦截行为，请输入密码确认'));
  if (!toggleToken) return;
  try {
    var res = await window.api.rule.saveExpressionRule({ id: rule.id, name: rule.name, process_code: rule.process_code, expr: rule.expr, severity: rule.severity, enabled: !currentEnabled }, toggleToken);
    if (res && res.ok === false) { showToast(t('操作失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    renderRulesCenter();
  } catch (e) { showToast(t('操作失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

// 表达式约束删除（需 Capability Token 二次确认，对齐 deleteConstraintRule）
window.deleteExpressionRule = async function(ruleId, ruleName) {
  showConfirmModal(t('确定删除表达式约束「{name}」？删除后该规则将不再参与规则引擎的违规拦截，且不可恢复。', { name: ruleName }), async function() {
    var token = await requestCapabilityToken('rule:deleteExpressionRule', t('删除表达式约束会影响规则引擎的违规拦截，请二次验证'));
    if (!token) return;
    try {
      var res = await window.api.rule.deleteExpressionRule(ruleId, token);
      if (res && res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
      showToast(t('已删除表达式约束：') + ruleName, 'success');
      renderRulesCenter();
    } catch (e) { showToast(t('删除失败：') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

// 新建/编辑共用弹窗；ruleId=0 表示新建
window.showExpressionRuleModal = async function(ruleId, template) {
  await _exprLoadFieldOpts();
  if (!_exprProcessList) {
    try { var pr = await window.api.graph.listProcesses(); _exprProcessList = (pr && pr.data) ? pr.data : []; } catch (e) { _exprProcessList = []; }
  }

  var editing = null;
  if (ruleId) {
    editing = (_exprRulesCache || []).filter(function(r) { return r.id === ruleId; })[0];
    if (!editing) { showToast(t('规则已失效，请刷新后重试'), 'error'); return; }
    var decompiled = _exprDecompile(editing.expr);
    if (!decompiled) {
      var fnHint = _exprContainsFn(editing.expr) ? t('含函数的表达式请用自由文本编辑') : t('该规则结构超出可视化编辑器支持范围，无法编辑，请删除后重建');
      showToast(fnHint + (_exprContainsFn(editing.expr) ? '：' + _exprDescribeNode(editing.expr) : ''), 'error');
      return;
    }
    _exprEditorRows = decompiled.rows;
    _exprEditorConnector = decompiled.connector;
  } else {
    _exprEditorRows = [_exprNewRow()];
    if (template === 'upper_limit') {
      _exprEditorRows[0].cmp = '<=';
      _exprEditorRows[0].rightType = 'const';
    }
    _exprEditorConnector = 'and';
  }
  // 每次开弹窗重置快捷输入解析状态（多义候选选择只在本次解析会话内有效）
  _exprFreeTextOverrides = {};
  _exprFreeTextPending = null;

  var scopeOpts = '<option value="">' + t('全局') + '</option>' +
    (_exprProcessList || []).map(function(p) {
      return '<option value="' + escapeHtml(p.process_code) + '"' + (editing && editing.process_code === p.process_code ? ' selected' : '') + '>' + escapeHtml(p.process_name) + '</option>';
    }).join('');

  var body =
    '<div class="form-group"><label class="form-label">' + t('规则名称') + '</label><input class="gw-input" id="exprName" value="' + escapeHtml(editing ? editing.name : (template === 'compare' ? t('字段关系约束') : template === 'upper_limit' ? t('字段上限保护') : '')) + '" placeholder="' + t('如 反应温度必须高于夹套温度') + '"></div>' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">' + t('作用域') + '</label><select class="gw-select" id="exprScope">' + scopeOpts + '</select></div>' +
      '<div class="form-group"><label class="form-label">' + t('约束级别') + '</label><select class="gw-select" id="exprSeverity">' +
        '<option value="hard"' + (!editing || editing.severity === 'hard' ? ' selected' : '') + '>' + t('硬约束（拦截）') + '</option>' +
        '<option value="soft"' + (editing && editing.severity === 'soft' ? ' selected' : '') + '>' + t('软约束（告警）') + '</option>' +
      '</select></div>' +
    '</div>' +
    '<div class="form-group"><div class="form-check"><input type="checkbox" id="exprEnabled" ' + (!editing || editing.enabled ? 'checked' : '') + '><label>' + t('启用') + '</label></div></div>' +
    // 快捷输入语法糖（V5.3 W3）：单行公式仅经解析 → 结构校验 → 回填下方结构化条件行，
    // 用户仍需确认结构化编辑器内容后点击底部「保存」才会真正落库——不是裸表达式直存，
    // 不违反 UX 公约③，见 expr-free-text-parser.js 头注释。
    '<div class="form-group"><label class="form-label">' + t('快捷输入（可选）') + '</label>' +
      '<div style="display:flex;gap:8px;align-items:flex-start">' +
        '<input class="gw-input" id="exprFreeText" style="flex:1" placeholder="' + escapeHtml(t('如：反应温度 > 夹套温度 + 5 且 压力 <= 2.5')) + '">' +
        '<button type="button" class="btn btn-outline" ' + gwAction('rules.exprFreeTextParse') + '>' + t('解析') + '</button>' +
      '</div>' +
      '<div id="exprFreeTextMsg" style="margin-top:4px;font-size:calc(12px * var(--font-scale))"></div>' +
      '<div class="card-subtitle" style="margin-top:4px">' + t('解析结果会自动回填到下方结构化条件行，仍需确认后再点击底部保存；此框内容本身不会被直接存库。') + '</div>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('条件（结构化拼装，跨字段比较）') + '</label>' +
      '<div id="exprRowsContainer"></div>' +
      '<button type="button" class="btn btn-outline btn-sm" ' + gwAction('rules.exprAddRow') + '>+ ' + t('添加条件行') + '</button>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('人语预览') + '</label>' +
      '<div id="exprPreview" class="gw-card" style="padding:8px 10px;font-size:calc(11px * var(--font-scale));line-height:1.6;color:var(--text-secondary)">—</div>' +
    '</div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('rules.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('rules.exprSaveFromEditor', (editing ? editing.id : 0)) + '>' + t('保存') + '</button>';
  showModal(editing ? (t('编辑表达式约束 — ') + escapeHtml(editing.name)) : t('新建表达式约束'), body, footer, true);
  _exprRenderRows();
};

// 单条件行默认模型：左/右操作数各为 字段|数值，且各自可选一层算术（±×÷ 另一字段或常量）
function _exprNewRow() {
  return {
    leftType: 'field', leftField: '', leftConst: '',
    leftArithOp: '', leftArithType: 'const', leftArithField: '', leftArithConst: '',
    cmp: '>',
    rightType: 'field', rightField: '', rightConst: '',
    rightArithOp: '', rightArithType: 'const', rightArithField: '', rightArithConst: ''
  };
}

// 渲染条件行容器（连接符选择器 + 每行操作数/比较符/算术子块），DOM 是编辑期间的事实来源
function _exprRenderRows() {
  var container = document.getElementById('exprRowsContainer');
  if (!container) return;
  var html = '';
  if (_exprEditorRows.length > 1) {
    html += '<div class="form-group"><label class="form-label">' + t('多条件之间的关系') + '</label><select class="gw-select" id="exprConnector" ' + gwAction.on('change', 'rules.exprUpdatePreview') + '>' +
      '<option value="and"' + (_exprEditorConnector === 'and' ? ' selected' : '') + '>' + t('且（AND）') + '</option>' +
      '<option value="or"' + (_exprEditorConnector === 'or' ? ' selected' : '') + '>' + t('或（OR）') + '</option>' +
    '</select></div>';
  }
  _exprEditorRows.forEach(function(row, i) {
    html += '<div class="gw-card expr-condition-row" style="padding:8px;margin-bottom:6px">' +
      _exprOperandHtml(i, 'left', row) +
      '<select class="gw-select" id="exprRow' + i + '_cmp" style="width:76px" ' + gwAction.on('change', 'rules.exprUpdatePreview') + '>' +
        EXPR_CMP_OPS.map(function(op) { return '<option value="' + op + '"' + (row.cmp === op ? ' selected' : '') + '>' + escapeHtml(op) + '</option>'; }).join('') +
      '</select>' +
      _exprOperandHtml(i, 'right', row) +
      (_exprEditorRows.length > 1 ? '<button type="button" class="btn btn-outline btn-xs" ' + gwAction('rules.exprRemoveRow', i) + '>' + t('删除') + '</button>' : '') +
    '</div>';
  });
  container.innerHTML = html;
  window._exprUpdatePreview();
}

// 单个操作数（字段|数值，可选一层算术）的 HTML；side ∈ 'left'|'right'
function _exprOperandHtml(i, side, row) {
  var pre = 'exprRow' + i + '_' + side;
  var isField = (row[side + 'Type'] || 'field') === 'field';
  var arithOp = row[side + 'ArithOp'] || '';
  var arithKey = side + 'Arith';
  var isArithField = (row[arithKey + 'Type'] || 'const') === 'field';
  var arithPre = 'exprRow' + i + '_' + arithKey;
  // U2（TC64-EXPR-LAYOUT）：操作数曾用固定像素宽（150px/140px 等），窄屏/高缩放下
  // 字段名被截断且整行推挤出容器造成横向滚动。字段下拉改弹性度量（flex:1 1 140px;min-width:0），
  // 让它在 .expr-condition-row 的 grid 列内随可用空间收缩，并补 title 承载被截断的全名。
  return '<span class="expr-operand" style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;min-width:0;width:100%">' +
    '<select class="gw-select" id="' + pre + 'Type" style="flex:0 0 auto;width:64px" ' + gwAction.on('change', 'rules.exprOperandTypeChange', i, side) + '>' +
      '<option value="field"' + (isField ? ' selected' : '') + '>' + t('字段') + '</option>' +
      '<option value="const"' + (!isField ? ' selected' : '') + '>' + t('数值') + '</option>' +
    '</select>' +
    '<select class="gw-select" id="' + pre + 'Field" title="' + escapeHtml(_exprFieldName(row[side + 'Field']) || t('— 选择字段 —')) + '" style="flex:1 1 140px;min-width:0;' + (isField ? '' : 'display:none') + '" ' + gwAction.on('change', 'rules.exprUpdatePreview') + '>' + _exprFieldSelectHtml(row[side + 'Field']) + '</select>' +
    '<input class="gw-input" id="' + pre + 'Const" type="number" step="any" style="flex:0 1 80px;min-width:0;' + (isField ? 'display:none' : '') + '" value="' + escapeHtml(row[side + 'Const'] !== '' && row[side + 'Const'] != null ? String(row[side + 'Const']) : '') + '" placeholder="' + t('数值') + '" ' + gwAction.on('input', 'rules.exprUpdatePreview') + '>' +
    '<select class="gw-select" id="' + pre + 'ArithOp" style="flex:0 0 auto;width:52px" ' + gwAction.on('change', 'rules.exprArithOpChange', i, side) + '>' +
      '<option value="">' + t('无') + '</option>' +
      '<option value="+"' + (arithOp === '+' ? ' selected' : '') + '>+</option>' +
      '<option value="-"' + (arithOp === '-' ? ' selected' : '') + '>-</option>' +
      '<option value="*"' + (arithOp === '*' ? ' selected' : '') + '>×</option>' +
      '<option value="/"' + (arithOp === '/' ? ' selected' : '') + '>÷</option>' +
    '</select>' +
    '<span id="' + pre + 'ArithWrap" style="display:' + (arithOp ? 'flex' : 'none') + ';gap:4px;align-items:center;flex-wrap:wrap;min-width:0">' +
      '<select class="gw-select" id="' + arithPre + 'Type" style="flex:0 0 auto;width:64px" ' + gwAction.on('change', 'rules.exprOperandTypeChange', i, arithKey) + '>' +
        '<option value="field"' + (isArithField ? ' selected' : '') + '>' + t('字段') + '</option>' +
        '<option value="const"' + (!isArithField ? ' selected' : '') + '>' + t('数值') + '</option>' +
      '</select>' +
      '<select class="gw-select" id="' + arithPre + 'Field" title="' + escapeHtml(_exprFieldName(row[arithKey + 'Field']) || t('— 选择字段 —')) + '" style="flex:1 1 120px;min-width:0;' + (isArithField ? '' : 'display:none') + '" ' + gwAction.on('change', 'rules.exprUpdatePreview') + '>' + _exprFieldSelectHtml(row[arithKey + 'Field']) + '</select>' +
      '<input class="gw-input" id="' + arithPre + 'Const" type="number" step="any" style="flex:0 1 70px;min-width:0;' + (isArithField ? 'display:none' : '') + '" value="' + escapeHtml(row[arithKey + 'Const'] !== '' && row[arithKey + 'Const'] != null ? String(row[arithKey + 'Const']) : '') + '" placeholder="' + t('数值') + '" ' + gwAction.on('input', 'rules.exprUpdatePreview') + '>' +
    '</span>' +
  '</span>';
}

window._exprOnOperandTypeChange = function(rowIdx, key) {
  var pre = 'exprRow' + rowIdx + '_' + key;
  var typeEl = document.getElementById(pre + 'Type');
  var isField = typeEl && typeEl.value === 'field';
  var fieldEl = document.getElementById(pre + 'Field');
  var constEl = document.getElementById(pre + 'Const');
  if (fieldEl) fieldEl.style.display = isField ? '' : 'none';
  if (constEl) constEl.style.display = isField ? 'none' : '';
  window._exprUpdatePreview();
};

window._exprOnArithOpChange = function(rowIdx, side) {
  var opEl = document.getElementById('exprRow' + rowIdx + '_' + side + 'ArithOp');
  var wrap = document.getElementById('exprRow' + rowIdx + '_' + side + 'ArithWrap');
  if (wrap) wrap.style.display = (opEl && opEl.value) ? 'inline-flex' : 'none';
  window._exprUpdatePreview();
};

// 添加/删除条件行前先把 DOM 当前值回写进 _exprEditorRows，避免整体重渲染丢失其它行的未保存编辑
function _exprSyncRowsFromDom() {
  for (var i = 0; i < _exprEditorRows.length; i++) {
    var r = _exprReadRowFromDom(i);
    if (r) _exprEditorRows[i] = r;
  }
  var connEl = document.getElementById('exprConnector');
  if (connEl) _exprEditorConnector = connEl.value;
}

window._exprAddRow = function() {
  _exprSyncRowsFromDom();
  _exprEditorRows.push(_exprNewRow());
  _exprRenderRows();
};

window._exprRemoveRow = function(idx) {
  _exprSyncRowsFromDom();
  if (_exprEditorRows.length <= 1) return;
  _exprEditorRows.splice(idx, 1);
  _exprRenderRows();
};

function _exprReadRowFromDom(i) {
  var get = function(suf) { var e = document.getElementById('exprRow' + i + '_' + suf); return e ? e.value : ''; };
  if (!document.getElementById('exprRow' + i + '_leftType')) return null;
  return {
    leftType: get('leftType'), leftField: get('leftField'), leftConst: get('leftConst'),
    leftArithOp: get('leftArithOp'), leftArithType: get('leftArithType'), leftArithField: get('leftArithField'), leftArithConst: get('leftArithConst'),
    cmp: get('cmp'),
    rightType: get('rightType'), rightField: get('rightField'), rightConst: get('rightConst'),
    rightArithOp: get('rightArithOp'), rightArithType: get('rightArithType'), rightArithField: get('rightArithField'), rightArithConst: get('rightArithConst')
  };
}

// 单操作数 → AST（field/const，可选一层算术包裹）；不完整（未选字段/非法数值）返回 null
function _exprBuildOperandAst(row, key) {
  var type = row[key + 'Type'];
  var base;
  if (type === 'field') {
    var code = row[key + 'Field'];
    if (!code) return null;
    base = { t: 'field', code: code };
  } else {
    var v = parseFloat(row[key + 'Const']);
    if (!isFinite(v)) return null;
    base = { t: 'const', v: v };
  }
  var arithOp = row[key + 'ArithOp'];
  if (arithOp) {
    var other = _exprBuildOperandAst(row, key + 'Arith');
    if (!other) return null;
    return { t: 'bin', op: arithOp, l: base, r: other };
  }
  return base;
}

function _exprBuildRowAst(row) {
  if (!row.cmp) return null;
  var l = _exprBuildOperandAst(row, 'left');
  var r = _exprBuildOperandAst(row, 'right');
  if (!l || !r) return null;
  return { t: 'bin', op: row.cmp, l: l, r: r };
}

function _exprBuildFullAst(rows, connector) {
  var nodes = [];
  for (var i = 0; i < rows.length; i++) {
    var n = _exprBuildRowAst(rows[i]);
    if (!n) return null;
    nodes.push(n);
  }
  if (nodes.length === 0) return null;
  var acc = nodes[0];
  for (var j = 1; j < nodes.length; j++) acc = { t: 'bin', op: connector, l: acc, r: nodes[j] };
  return acc;
}

// 前端人语描述（措辞对齐后端 describeExprAst），供保存前实时预览
function _exprDescribeNode(node) {
  if (!node) return '';
  if (node.t === 'field') return _exprFieldName(node.code);
  if (node.t === 'const') return String(node.v);
  if (node.t === 'bin') {
    var isArith = EXPR_ARITH_OPS.indexOf(node.op) >= 0;
    var label = _EXPR_OP_CN[node.op] || node.op;
    if (isArith) return '（' + _exprDescribeNode(node.l) + ' ' + label + ' ' + _exprDescribeNode(node.r) + '）';
    return _exprDescribeNode(node.l) + ' ' + label + ' ' + _exprDescribeNode(node.r);
  }
  if (node.t === 'fn') {
    var args = (node.args || []).map(_exprDescribeNode);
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

function _exprContainsFn(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.t === 'fn') return true;
  if (node.t === 'not') return _exprContainsFn(node.x);
  return node.t === 'bin' && (_exprContainsFn(node.l) || _exprContainsFn(node.r));
}

window._exprUpdatePreview = function() {
  // U2：字段下拉改弹性宽度后文本可能被裁切，title 需要跟随用户的选择实时刷新
  // （不止渲染时的初始值），否则切换字段后 title 仍停在上一次渲染时的旧字段名。
  var container = document.getElementById('exprRowsContainer');
  if (container) {
    Array.prototype.forEach.call(container.querySelectorAll('select[id$="Field"]'), function(sel) {
      var opt = sel.options[sel.selectedIndex];
      sel.title = (opt && opt.value) ? opt.text : t('— 选择字段 —');
    });
  }
  var previewEl = document.getElementById('exprPreview');
  if (!previewEl) return;
  var rows = [];
  for (var i = 0; i < _exprEditorRows.length; i++) {
    var r = _exprReadRowFromDom(i);
    if (r) rows.push(r);
  }
  var connEl = document.getElementById('exprConnector');
  var connector = connEl ? connEl.value : (_exprEditorConnector || 'and');
  var ast = _exprBuildFullAst(rows, connector);
  previewEl.textContent = ast ? _exprDescribeNode(ast) : t('（请完善所有条件行）');
};

// ── V5.3 W3 表达式自由文本语法糖：解析一行公式 → E1 AST → 回填结构化条件行 ─────
// 安全说明：解析全部委托给 expr-free-text-parser.js（纯 tokenizer/递归下降 parser，
// 无 eval/Function）；产物先过其内置结构校验，成功后再交 _exprDecompile 转成条件行，
// 用户仍需在结构化编辑器里确认、点击底部「保存」才会调用 saveExpressionRule 落库——
// 本函数本身绝不直接保存，不构成裸表达式直存。
function _exprFreeTextShowMsg(html) {
  var el = document.getElementById('exprFreeTextMsg');
  if (el) el.innerHTML = html;
}

function _exprFreeTextShowAmbiguous(name, candidates) {
  var html = '<div style="color:var(--warning)">' + escapeHtml(t('字段名「{name}」匹配到多个字段，请选择：', { name: name })) + '</div>' +
    '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px">' +
    candidates.map(function(c, idx) {
      return '<button type="button" class="btn btn-outline btn-xs" ' + gwAction('rules.exprChooseCandidate', idx) + '>' +
        escapeHtml(c.name) + ' <span style="opacity:.6">(' + escapeHtml(c.code) + ')</span></button>';
    }).join('') + '</div>';
  _exprFreeTextShowMsg(html);
}

window._exprFreeTextParse = function() {
  var input = document.getElementById('exprFreeText');
  var text = input ? input.value : '';
  _exprFreeTextPending = null;
  if (typeof window.ExprFreeTextParser === 'undefined' || !window.ExprFreeTextParser) {
    _exprFreeTextShowMsg('<span style="color:var(--danger)">' + escapeHtml(t('快捷解析模块未加载，请使用下方结构化编辑器逐行填写')) + '</span>');
    return;
  }
  var result = window.ExprFreeTextParser.parseExprFreeText(text, _exprFieldOpts || [], _exprFreeTextOverrides);
  if (result.ok) {
    var decompiled = _exprDecompile(result.ast);
    if (!decompiled) {
      var message = _exprContainsFn(result.ast)
        ? t('含函数的表达式请用自由文本编辑')
        : t('该公式结构超出结构化编辑器可视化能力（每侧最多一层算术运算），请简化后重试，或直接使用下方结构化编辑器逐行填写');
      _exprFreeTextShowMsg('<span style="color:var(--danger)">' + escapeHtml(message) + '</span>');
      return;
    }
    _exprEditorRows = decompiled.rows;
    _exprEditorConnector = decompiled.connector;
    _exprRenderRows();
    _exprFreeTextOverrides = {};
    _exprFreeTextShowMsg('<span style="color:var(--success)">' + escapeHtml(t('解析成功，已回填到下方结构化条件行，请确认后点击底部保存')) + '</span>');
    return;
  }
  if (result.stage === 'ambiguous') {
    _exprFreeTextPending = { name: result.name, candidates: result.candidates };
    _exprFreeTextShowAmbiguous(result.name, result.candidates);
    return;
  }
  _exprFreeTextShowMsg('<span style="color:var(--danger)">' + escapeHtml(result.error || t('解析失败')) + '</span>');
};

window._exprFreeTextChooseCandidate = function(idx) {
  if (!_exprFreeTextPending) return;
  var c = _exprFreeTextPending.candidates[idx];
  if (!c) return;
  _exprFreeTextOverrides[_exprFreeTextPending.name] = c.code;
  _exprFreeTextPending = null;
  window._exprFreeTextParse();
};

window.saveExpressionRuleFromEditor = async function(ruleId) {
  var nameEl = document.getElementById('exprName');
  var name = (nameEl ? nameEl.value : '').trim();
  if (!name) { showToast(t('请填写规则名称'), 'error'); return; }
  var scope = document.getElementById('exprScope').value || null;
  var severity = document.getElementById('exprSeverity').value === 'soft' ? 'soft' : 'hard';
  var enabled = document.getElementById('exprEnabled').checked;
  var rows = [];
  for (var i = 0; i < _exprEditorRows.length; i++) {
    var r = _exprReadRowFromDom(i);
    if (r) rows.push(r);
  }
  var connEl = document.getElementById('exprConnector');
  var connector = connEl ? connEl.value : (_exprEditorConnector || 'and');
  var ast = _exprBuildFullAst(rows, connector);
  if (!ast) { showToast(t('请完善所有条件行（字段/数值均需选择，比较符必填）'), 'error'); return; }
  var payload = { name: name, process_code: scope || null, expr: ast, severity: severity, enabled: enabled };
  if (ruleId) payload.id = ruleId;
  // V6.4 B1：同上——保存表达式约束需要 rule.expression.edit 二次验证。
  var saveToken = await _rulesRequestAdminWriteToken(t('保存表达式约束会改变规则引擎的拦截条件，请输入密码确认'));
  if (!saveToken) return;
  try {
    var res = await window.api.rule.saveExpressionRule(payload, saveToken);
    if (res && res.ok === false) { showToast(gwApiErr(res, t('保存失败')), 'error'); return; }
    closeModal();
    showToast(t('表达式约束已保存'), 'success');
    renderRulesCenter();
  } catch (e) { showToast(t('保存失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

// ── 编辑期反解析：AST → 条件行模型（仅支持本编辑器生成的形状：单一 and/or 链 + 比较行 + 单层算术）──
function _exprDecompileOperand(node) {
  if (!node) return null;
  if (node.t === 'field') return { type: 'field', field: node.code, constVal: '', arithOp: '', arithType: 'const', arithField: '', arithConst: '' };
  if (node.t === 'const') return { type: 'const', field: '', constVal: node.v, arithOp: '', arithType: 'const', arithField: '', arithConst: '' };
  if (node.t === 'bin' && EXPR_ARITH_OPS.indexOf(node.op) >= 0) {
    var lOk = node.l && (node.l.t === 'field' || node.l.t === 'const');
    var rOk = node.r && (node.r.t === 'field' || node.r.t === 'const');
    if (!lOk || !rOk) return null; // 更深嵌套超出编辑器可视化能力
    var base = node.l.t === 'field' ? { type: 'field', field: node.l.code, constVal: '' } : { type: 'const', field: '', constVal: node.l.v };
    var arith = node.r.t === 'field' ? { arithType: 'field', arithField: node.r.code, arithConst: '' } : { arithType: 'const', arithField: '', arithConst: node.r.v };
    return Object.assign({}, base, { arithOp: node.op }, arith);
  }
  return null;
}

function _exprDecompileRow(node) {
  if (!node || node.t !== 'bin' || EXPR_CMP_OPS.indexOf(node.op) < 0) return null;
  var l = _exprDecompileOperand(node.l);
  var r = _exprDecompileOperand(node.r);
  if (!l || !r) return null;
  var row = _exprNewRow();
  row.leftType = l.type; row.leftField = l.field; row.leftConst = l.constVal;
  row.leftArithOp = l.arithOp; row.leftArithType = l.arithType; row.leftArithField = l.arithField; row.leftArithConst = l.arithConst;
  row.cmp = node.op;
  row.rightType = r.type; row.rightField = r.field; row.rightConst = r.constVal;
  row.rightArithOp = r.arithOp; row.rightArithType = r.arithType; row.rightArithField = r.arithField; row.rightArithConst = r.arithConst;
  return row;
}

function _exprDecompile(ast) {
  if (!ast) return null;
  function flatten(node, connector) {
    if (node && node.t === 'bin' && EXPR_LOGIC_OPS.indexOf(node.op) >= 0) {
      if (connector && node.op !== connector) return null; // 混用 and/or，编辑器不支持
      var conn = node.op;
      var l = flatten(node.l, conn);
      if (!l) return null;
      var r = flatten(node.r, conn);
      if (!r) return null;
      return { rows: l.rows.concat(r.rows), connector: conn };
    }
    var row = _exprDecompileRow(node);
    if (!row) return null;
    return { rows: [row], connector: connector || 'and' };
  }
  return flatten(ast, null);
}

// ============================================================
// 物理极值管理（industrial_limits）— 2026-06-09 从「保密与审计中心」迁入
// 规范来源：深度执行版 §一.B.2 + §三.1 DimensionlessTransformer
// 与工艺设计值（field_dictionary.safe_range）区别：此处为设备/物质的绝对物理上下界，
// 用于 Double-Gatekeeper 拦截和标准化无量纲映射，本质上是物理约束表，与本中心的
// 约束规则（constraint_rules）同属"规则与约束"范畴，故并入本中心管理。
// ============================================================

async function _renderIndustrialLimitsTab() {
  var el = getPageContentEl();
  if (!el) return;
  if (!el.querySelector('#ilKeywordInput')) showSkeleton(el, 5);

  // 问题#12：加载字段字典，供「参数编码」下拉（与 field_code 对应，不再手填）
  try {
    var _dr = await window.api.dict.listFields();
    window._ilDictFields = (_dr && _dr.data) ? _dr.data : (Array.isArray(_dr) ? _dr : []);
  } catch (e) { window._ilDictFields = []; }
  var _ilFieldOpts = '<option value="">' + t('— 请选择字段 —') + '</option>' +
    (window._ilDictFields || []).map(function(f) {
      return '<option value="' + escapeHtml(f.field_code) + '" data-name="' + escapeHtml(f.field_name || '') + '" data-unit="' + escapeHtml(f.unit || '') + '">' +
        escapeHtml(f.field_code) + (f.field_name ? '（' + escapeHtml(f.field_name) + '）' : '') + '</option>';
    }).join('');

  el.innerHTML =
    '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' +
    '<div class="toolbar p-3 border-b">' + _rulesCenterTabBar() + '</div>' +
    '<div class="p-3 border-b"><span class="card-subtitle" style="margin-top:0">' + t('定义各字段的绝对物理安全极限，用于 Double-Gatekeeper 拦截和标准化无量纲映射。与工艺设计值区别：此处为设备/物质的绝对上下界，不可逾越。') + '</span></div>' +
    '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:10px">' +
      '<input class="gw-input" id="ilKeywordInput" style="width:200px" placeholder="' + t('搜索字段名/编码…') + '" value="' + escapeHtml(_ilKeyword) + '" ' +
        gwAction.on('input', 'rules.ilFilterKeywordInput') + '>' +
      '<span style="flex:1"></span>' +
      '<button class="gw-btn primary" style="flex-shrink:0" ' + gwAction('rules.ilOpenForm') + '>+ ' + t('新增极值记录') + '</button>' +
    '</div>' +
    '<div id="industrialLimitsTable" class="table-wrapper flex-1 overflow-auto">' +
      '<div class="loading"><div class="spinner"></div><p>' + t('正在加载物理极值数据…') + '</p></div>' +
    '</div>' +
    '</div></div>';

  _loadIndustrialLimitsTable();
}

async function _loadIndustrialLimitsTable() {
  var el = document.getElementById('industrialLimitsTable');
  if (!el) return;
  try {
    var allLimits = await window.api.industrialLimits.list();
    var kw = (_ilKeyword || '').trim().toLowerCase();
    var limits = kw
      ? (allLimits || []).filter(function(r) {
          return (r.param_code || '').toLowerCase().indexOf(kw) >= 0 ||
                 (r.param_name || '').toLowerCase().indexOf(kw) >= 0;
        })
      : (allLimits || []);
    if (!limits || limits.length === 0) {
      el.innerHTML = '<div class="empty-state" style="padding:32px;text-align:center;color:var(--text-secondary)">' +
        '<p style="margin-bottom:8px">' + t('暂无物理极值记录') + '</p>' +
        '<p style="font-size:calc(12px * var(--font-scale));opacity:0.7">' + t('点击右上角"+ 新增极值记录"录入各字段的绝对物理安全极限。') + '</p>' +
      '</div>';
      return;
    }
    var ilTotal = limits.length;
    var ilTotalPages = Math.max(1, Math.ceil(ilTotal / _ilPageSize));
    if (_ilPage > ilTotalPages) _ilPage = 1;
    var ilPaged = limits.slice((_ilPage - 1) * _ilPageSize, _ilPage * _ilPageSize);
    // 问题#10 修复：旧代码用 JSON.stringify(escapeHtml(...)) 把带双引号的值嵌入内联事件属性
    // 的双引号属性，首个引号会提前闭合属性 → 编辑/删除按钮事件失效（点不动）。
    // 改为缓存当前页行对象，触发动作仅传纯数字下标，彻底规避引号嵌套。
    window._ilRowCache = ilPaged;
    var rows = ilPaged.map(function(row, idx) {
      var halfRange = ((row.max_value - row.min_value) / 2).toFixed(4);
      var meanV = ((row.max_value + row.min_value) / 2).toFixed(4);
      var rowStyle = row.enabled === 0 ? ' style="opacity:0.5"' : '';
      return '<tr' + rowStyle + '>' +
        '<td class="mono text-xs" style="color:var(--accent)">' + escapeHtml(row.param_code) + '</td>' +
        '<td>' + escapeHtml(row.param_name) + '</td>' +
        '<td class="mono-num" style="text-align:right">' + escapeHtml(row.min_value) + '</td>' +
        '<td class="mono-num" style="text-align:right">' + escapeHtml(row.max_value) + '</td>' +
        '<td class="mono-num" style="text-align:right;color:var(--text-secondary)">' + meanV + '</td>' +
        '<td class="mono-num" style="text-align:right;color:var(--text-muted)">' + halfRange + '</td>' +
        '<td>' + escapeHtml(row.unit || '—') + '</td>' +
        '<td><span class="tag ' + (row.enabled === 0 ? 'tag-draft' : 'tag-success') + '">' + (row.enabled === 0 ? t('禁用') : t('启用')) + '</span></td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn btn-outline btn-xs" style="margin-right:4px" ' + gwAction('rules.ilEditByIdx', idx) + '>' + t('编辑') + '</button>' +
          '<button class="btn btn-xs btn-' + (row.enabled === 0 ? 'outline' : 'warning') + '" style="margin-right:4px" ' + gwAction('rules.ilToggleByIdx', idx) + '>' + (row.enabled === 0 ? t('启用') : t('禁用')) + '</button>' +
          '<button class="btn btn-xs btn-danger" ' + gwAction('rules.ilDeleteByIdx', idx) + '>' + t('删除') + '</button>' +
        '</td>' +
      '</tr>';
    }).join('');
    el.innerHTML = gwDataTable({
      columns: [
        { key: 'param_code', label: t('参数编码'), mono: true, render: function(r) {
          return '<span class="mono-num" style="color:var(--accent);font-size:calc(12px * var(--font-scale))">' + escapeHtml(r.param_code || '') + '</span>';
        } },
        { key: 'param_name', label: t('名称'), render: function(r) {
          return escapeHtml(r.param_name || '');
        } },
        { key: '_range', label: t('上 / 下限'), numeric: false, render: function(r) {
          return '<span class="mono-num" style="font-size:calc(12px * var(--font-scale))">' + escapeHtml(r.min_value) + '<span style="color:var(--text-muted);margin:0 4px">~</span>' + escapeHtml(r.max_value) + '</span>';
        } },
        { key: 'unit', label: t('单位'), render: function(r) { return escapeHtml(r.unit || '—'); } },
        { key: 'enabled', label: t('状态'), align: 'center', render: function(r) {
          return '<span class="tag ' + (r.enabled === 0 ? 'tag-draft' : 'tag-success') + '">' + (r.enabled === 0 ? t('禁用') : t('启用')) + '</span>';
        } },
        { key: 'ops', label: t('操作'), align: 'right', render: function(r) {
          var i = r._idx;
          return '<button class="btn btn-outline btn-xs" style="margin-right:4px" ' + gwAction('rules.ilEditByIdx', i) + '>' + t('编辑') + '</button>' +
            '<button class="btn btn-xs btn-' + (r.enabled === 0 ? 'outline' : 'warning') + '" style="margin-right:4px" ' + gwAction('rules.ilToggleByIdx', i) + '>' + (r.enabled === 0 ? t('启用') : t('禁用')) + '</button>' +
            '<button class="btn btn-xs btn-danger" ' + gwAction('rules.ilDeleteByIdx', i) + '>' + t('删除') + '</button>';
        } }
      ],
      rows: ilPaged.map(function(r, i) { return Object.assign({}, r, { _idx: i }); }),
      opts: {
        minWidth: 700,
        wrapCls: '',
        wrapStyle: '',
        rowAttr: function(r) { return r.enabled === 0 ? 'style="opacity:0.5"' : ''; }
      }
    }) +
    (ilTotal > _ilPageSize ?
      '<div class="pagination p-4 border-t" style="justify-content:flex-end">' +
      '<span class="text-sm text-gray-400">' + t('第 {p} / {n} 页，共 {total} 条', { p: _ilPage, n: ilTotalPages, total: ilTotal }) + '</span>' +
      '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_ilPage <= 1 ? 'disabled' : gwAction('rules.ilPagePrev')) + '>' + t('上一页') + '</button>' +
      '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_ilPage >= ilTotalPages ? 'disabled' : gwAction('rules.ilPageNext')) + '>' + t('下一页') + '</button>' +
      '</div>' : '') +
    '<p style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:8px">' + t('mean_v = (max+min)/2 · scale = (max-min)/2 — 标准化无量纲映射的归一化基准，由规范书公式自动推导，无需手动录入') + '</p>';
  } catch (e) {
    el.innerHTML = '<div class="error-state" style="padding:16px;color:var(--danger,#F43F5E)">' + t('加载失败：') + escapeHtml(e.message || '') + '</div>';
  }
}

window.openIndustrialLimitForm = function() {
  var _ilFieldOpts = '<option value="">' + t('— 请选择字段 —') + '</option>' +
    (window._ilDictFields || []).map(function(f) {
      return '<option value="' + escapeHtml(f.field_code) + '" data-name="' + escapeHtml(f.field_name || '') + '" data-unit="' + escapeHtml(f.unit || '') + '">' +
        escapeHtml(f.field_code) + (f.field_name ? '（' + escapeHtml(f.field_name) + '）' : '') + '</option>';
    }).join('');
  var body =
    '<div class="form-group">' +
      '<label class="form-label">' + t('参数编码（从字段字典选择）') + '<span style="color:var(--danger,#F43F5E)">*</span></label>' +
      '<select class="form-select" id="ilParamCode" ' + gwAction.on('change', 'rules.ilParamCodeChange') + '>' + _ilFieldOpts + '</select>' +
    '</div>' +
    '<div class="form-group">' +
      '<label class="form-label">' + t('可读名称') + '<span style="color:var(--danger,#F43F5E)">*</span></label>' +
      '<input class="form-input" id="ilParamName" placeholder="' + t('选择字段后自动带入，可修改') + '">' +
    '</div>' +
    '<div class="form-group">' +
      '<label class="form-label">' + t('单位（可选）') + '</label>' +
      window.unitSelectHtml('ilUnit', '', '') +
    '</div>' +
    '<div class="form-row">' +
      '<div class="form-group">' +
        '<label class="form-label">' + t('物理极限下界（绝对最低安全值）') + '<span style="color:var(--danger,#F43F5E)">*</span></label>' +
        '<input class="form-input" id="ilMinValue" type="number" step="any" placeholder="' + t('如 -50') + '" ' + gwAction.on('input', 'rules.ilValidateForm') + '>' +
      '</div>' +
      '<div class="form-group">' +
        '<label class="form-label">' + t('物理极限上界（绝对最高安全值）') + '<span style="color:var(--danger,#F43F5E)">*</span></label>' +
        '<input class="form-input" id="ilMaxValue" type="number" step="any" placeholder="' + t('如 500') + '" ' + gwAction.on('input', 'rules.ilValidateForm') + '>' +
      '</div>' +
    '</div>' +
    '<div id="ilFormError" style="color:var(--danger,#F43F5E);font-size:calc(12px * var(--font-scale));margin-bottom:4px;display:none"></div>';
  var footer =
    '<button class="btn btn-outline" ' + gwAction('rules.closeModal') + '>' + t('取消') + '</button>' +
    '<button id="ilSubmitBtn" class="btn btn-primary" ' + gwAction('rules.ilSubmit') + '>' + t('保存') + '</button>';
  showModal(t('新增极值记录'), body, footer, true);
};

// 问题#12：选择参数编码（字段）后，自动带入名称与单位
window._ilOnParamCodeChange = function() {
  var sel = document.getElementById('ilParamCode');
  if (!sel || !sel.value) return;
  var opt = sel.options[sel.selectedIndex];
  var name = opt ? (opt.getAttribute('data-name') || '') : '';
  var unit = opt ? (opt.getAttribute('data-unit') || '') : '';
  var nameEl = document.getElementById('ilParamName');
  if (nameEl && name && !nameEl.value) nameEl.value = name;
  var unitEl = document.getElementById('ilUnit');
  if (unitEl && unit) {
    // 若单位在下拉选项中则选中，否则忽略（保留当前）
    for (var i = 0; i < unitEl.options.length; i++) {
      if (unitEl.options[i].value === unit) { unitEl.selectedIndex = i; break; }
    }
  }
};

// 问题#10：从当前页缓存按下标取行，再委托给原有编辑/删除函数（避免 onclick 引号嵌套）
window.editIndustrialLimitByIdx = function(idx) {
  var row = (window._ilRowCache || [])[idx];
  if (!row) { showToast(t('记录已失效，请刷新后重试'), 'error'); return; }
  window.editIndustrialLimit(row.param_code, row.param_name, row.min_value, row.max_value, row.unit || '');
};
window.deleteIndustrialLimitByIdx = function(idx) {
  var row = (window._ilRowCache || [])[idx];
  if (!row) { showToast(t('记录已失效，请刷新后重试'), 'error'); return; }
  window.deleteIndustrialLimit(row.param_code);
};
// 问题#9：启用/禁用物理极值（禁用=脱敏网关视同未配置，回退历史统计）
window.toggleIndustrialLimitByIdx = async function(idx) {
  var row = (window._ilRowCache || [])[idx];
  if (!row) { showToast(t('记录已失效，请刷新后重试'), 'error'); return; }
  var next = row.enabled === 0; // 当前禁用→启用；当前启用→禁用
  var token = await _rulesRequestAdminWriteToken(t('修改物理极值会改变安全硬约束，请二次验证'), 'industrialLimits.edit');
  if (!token) return;
  try {
    var res = await window.api.industrialLimits.setEnabled(row.param_code, next, token);
    if (res && res.ok === false) { showToast(t('操作失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    showToast((next ? t('已启用：') : t('已禁用：')) + row.param_code, 'success');
    _loadIndustrialLimitsTable();
  } catch (e) { showToast(t('操作失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.editIndustrialLimit = function(paramCode, paramName, minVal, maxVal, unit) {
  // 编辑时参数编码为主键，只读显示；构建选项时确保历史 code（可能不在字典）也能选中
  var opts = '<option value="' + escapeHtml(paramCode) + '" selected>' + escapeHtml(paramCode) + '</option>';
  (window._ilDictFields || []).forEach(function(f) {
    if (f.field_code !== paramCode) {
      opts += '<option value="' + escapeHtml(f.field_code) + '" data-name="' + escapeHtml(f.field_name || '') + '" data-unit="' + escapeHtml(f.unit || '') + '">' +
        escapeHtml(f.field_code) + (f.field_name ? '（' + escapeHtml(f.field_name) + '）' : '') + '</option>';
    }
  });
  var body =
    '<div class="form-group">' +
      '<label class="form-label">' + t('参数编码') + '</label>' +
      '<select class="form-select" id="ilParamCode" disabled>' + opts + '</select>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:3px">' + t('编辑时参数编码（主键）不可修改') + '</div>' +
    '</div>' +
    '<div class="form-group">' +
      '<label class="form-label">' + t('可读名称') + '<span style="color:var(--danger,#F43F5E)">*</span></label>' +
      '<input class="form-input" id="ilParamName" value="' + escapeHtml(paramName) + '">' +
    '</div>' +
    '<div class="form-group">' +
      '<label class="form-label">' + t('单位（可选）') + '</label>' +
      window.unitSelectHtml('ilUnit', unit || '', '') +
    '</div>' +
    '<div class="form-row">' +
      '<div class="form-group">' +
        '<label class="form-label">' + t('物理极限下界（绝对最低安全值）') + '<span style="color:var(--danger,#F43F5E)">*</span></label>' +
        '<input class="form-input" id="ilMinValue" type="number" step="any" value="' + escapeHtml(String(minVal)) + '" ' + gwAction.on('input', 'rules.ilValidateForm') + '>' +
      '</div>' +
      '<div class="form-group">' +
        '<label class="form-label">' + t('物理极限上界（绝对最高安全值）') + '<span style="color:var(--danger,#F43F5E)">*</span></label>' +
        '<input class="form-input" id="ilMaxValue" type="number" step="any" value="' + escapeHtml(String(maxVal)) + '" ' + gwAction.on('input', 'rules.ilValidateForm') + '>' +
      '</div>' +
    '</div>' +
    '<div id="ilFormError" style="color:var(--danger,#F43F5E);font-size:calc(12px * var(--font-scale));margin-bottom:4px;display:none"></div>';
  var footer =
    '<button class="btn btn-outline" ' + gwAction('rules.closeModal') + '>' + t('取消') + '</button>' +
    '<button id="ilSubmitBtn" class="btn btn-primary" ' + gwAction('rules.ilSubmit') + '>' + t('保存') + '</button>';
  showModal(t('编辑极值记录 — ') + escapeHtml(paramCode), body, footer, true);
  // 若单位在下拉中不存在则追加（自定义单位兼容）
  setTimeout(function() {
    var unitEl = document.getElementById('ilUnit');
    if (!unitEl || !unit) return;
    var uFound = false;
    for (var j = 0; j < unitEl.options.length; j++) { if (unitEl.options[j].value === unit) { unitEl.selectedIndex = j; uFound = true; break; } }
    if (!uFound) { var uo = document.createElement('option'); uo.value = unit; uo.textContent = unit + t('（自定义）'); unitEl.appendChild(uo); unitEl.value = unit; }
  }, 0);
};

window.validateIndustrialLimitForm = function() {
  var minV = parseFloat(document.getElementById('ilMinValue').value);
  var maxV = parseFloat(document.getElementById('ilMaxValue').value);
  var errEl = document.getElementById('ilFormError');
  var submitBtn = document.getElementById('ilSubmitBtn');
  if (!isNaN(minV) && !isNaN(maxV) && minV >= maxV) {
    errEl.textContent = t('极限下界必须小于极限上界（min_value < max_value）');
    errEl.style.display = 'block';
    submitBtn.disabled = true;
  } else {
    errEl.style.display = 'none';
    submitBtn.disabled = false;
  }
};

window.submitIndustrialLimit = async function() {
  var paramCode = (document.getElementById('ilParamCode').value || '').trim();
  var paramName = (document.getElementById('ilParamName').value || '').trim();
  var minV = parseFloat(document.getElementById('ilMinValue').value);
  var maxV = parseFloat(document.getElementById('ilMaxValue').value);
  var unit = (document.getElementById('ilUnit').value || '').trim();
  var errEl = document.getElementById('ilFormError');
  if (!paramCode || !paramName) {
    errEl.textContent = t('参数编码和名称不能为空'); errEl.style.display = 'block'; return;
  }
  if (isNaN(minV) || isNaN(maxV)) {
    errEl.textContent = t('极限值必须为数字'); errEl.style.display = 'block'; return;
  }
  if (minV >= maxV) {
    errEl.textContent = t('极限下界必须小于极限上界'); errEl.style.display = 'block'; return;
  }
  try {
    var token = await _rulesRequestAdminWriteToken(t('修改物理极值会改变安全硬约束，请二次验证'), 'industrialLimits.edit');
    if (!token) return;
    var res = await window.api.industrialLimits.upsert({
      param_code: paramCode, param_name: paramName,
      min_value: minV, max_value: maxV,
      unit: unit || undefined
    }, token);
    if (res && res.ok === false) {
      errEl.textContent = gwApiErr(res, t('保存失败')); errEl.style.display = 'block'; return;
    }
    showToast(t('物理极值已保存：') + paramCode, 'success');
    closeModal();
    _loadIndustrialLimitsTable();
  } catch (e) {
    errEl.textContent = t('保存失败：') + (e.message || t('未知错误')); errEl.style.display = 'block';
  }
};

window.deleteIndustrialLimit = function(paramCode) {
  showConfirmModal(t('确定删除参数编码为 "{code}" 的物理极值记录？', { code: paramCode }) + '\n\n' + t('注意：删除后，依赖此记录的标准化无量纲映射将回退为历史统计模式。'), async function() {
    var token = await _rulesRequestAdminWriteToken(t('修改物理极值会改变安全硬约束，请二次验证'), 'industrialLimits.edit');
    if (!token) return;
    try {
      var res = await window.api.industrialLimits.delete(paramCode, token);
      if (res && res.ok === false) {
        showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return;
      }
      showToast(t('已删除：') + paramCode, 'success');
      _loadIndustrialLimitsTable();
    } catch (e) { showToast(t('删除失败：') + gwApiErr(e, t('未知错误')), 'error'); }
  }, true);
};

// ============================================================
// 参数边界（V6.8 S6-1，R26）— 默认页签
// 按工艺列出参数，每个参数一张卡，只读汇总六类边界来源（字段安全范围 / 物理极值 / 约束规则 /
// 表达式规则 / 节点物理约束 / 连线设计参数）与「是否可调」「单步最大调整量」；数据来自主进程
// rule:getParameterBoundaryCards（内部走 compileForProcess）。本页签**只读**：每一项旁的
// 「在哪里改」打开该来源现有的编辑器，编辑仍写回各自原表，规则引擎等读取方不受影响。
// ============================================================

var _rulesBoundaryProcess = '';       // 当前选中的工艺（下拉选择，不手输编码）
var _rulesBoundaryKeyword = '';       // 参数名检索
var _rulesBoundaryOnlyManipulable = false;
var _boundaryProcessList = null;      // graph.listProcesses 结果缓存
var _boundaryView = null;             // 最近一次读到的汇总
var _boundaryItemIndex = [];          // 扁平化的边界项：「在哪里改」按下标取，避免把对象塞进属性
var _boundaryConflicts = null;        // V6.8 S6-2：边界矛盾检查结果（读不到就为 null，不影响卡片）
var _bcConflictIndex = [];            // 矛盾提示的「在哪里改」：按下标取 { editor, process_code }

function _bcNum(v) {
  if (v === null || v === undefined || v === '' || !isFinite(Number(v))) return '';
  return String(parseFloat(Number(v).toPrecision(10)));
}

function _bcRangeText(item) {
  var lo = _bcNum(item.lower), hi = _bcNum(item.upper);
  var u = item.unit ? ' ' + item.unit : '';
  if (lo && hi) return lo + ' ~ ' + hi + u;
  if (lo) return '≥ ' + lo + u;
  if (hi) return '≤ ' + hi + u;
  return '';
}

function _bcTypeLabel(type) {
  switch (type) {
    case 'safe_range': return t('安全范围');
    case 'physical_limit': return t('物理极值');
    case 'step_limit': return t('单步最大调整量');
    case 'constraint_rule': return t('约束规则');
    case 'expression_rule': return t('表达式约束');
    case 'node_workspace': return t('设备工作区');
    case 'edge_design': return t('连线设计参数');
    default: return t('边界');
  }
}

function _bcProblemLabel(problem) {
  switch (problem) {
    case 'invalid_bounds': return t('上下界无效');
    case 'range_conflict': return t('与其他范围没有交集');
    case 'unverifiable': return t('条件无法验证');
    case 'unreadable': return t('设置无法读取');
    default: return '';
  }
}

function _bcEditHint(editor) {
  var kind = editor && editor.kind;
  if (kind === 'field_dictionary') return t('在字段字典里修改');
  if (kind === 'industrial_limit') return t('在物理极值管理里修改');
  if (kind === 'constraint_rule') return t('在约束规则里修改');
  if (kind === 'expression_rule') return t('在表达式约束里修改');
  if (kind === 'graph_node') return editor.focus === 'edge_design' ? t('在工艺组态里修改这条连线的设计参数') : t('在工艺组态里修改这台设备的物理约束');
  return '';
}

function _bcTags(item) {
  var out = '';
  if (item.type === 'constraint_rule') {
    var act = item.hit_action === 'block' ? [t('阻断'), 'tag-danger'] : (item.hit_action === 'warn' ? [t('警告'), 'tag-warning'] : [t('通知'), 'tag-draft']);
    out += '<span class="gw-tag ' + escapeHtml(act[1]) + '">' + escapeHtml(act[0]) + '</span>';
  } else if (item.type === 'safe_range' || item.type === 'expression_rule') {
    out += '<span class="gw-tag ' + (item.hard ? 'tag-danger' : 'tag-warning') + '">' + escapeHtml(item.hard ? t('硬约束') : t('软约束')) + '</span>';
  }
  if (item.problem) out += '<span class="gw-tag tag-danger">' + escapeHtml(_bcProblemLabel(item.problem)) + '</span>';
  return out;
}

function _bcValueText(item) {
  if (item.type === 'step_limit') return item.upper === null || item.upper === undefined ? '' : t('单次调整不超过') + ' ' + _bcNum(item.upper) + (item.unit ? ' ' + item.unit : '');
  if (item.type === 'edge_design' && item.edge) {
    var e = item.edge, parts = [];
    if (e.flow_quantity !== null && e.flow_quantity !== undefined) parts.push(t('设计流量') + ' ' + _bcNum(e.flow_quantity) + (e.flow_unit ? ' ' + e.flow_unit : ''));
    if (e.design_pressure !== null && e.design_pressure !== undefined) parts.push(t('设计压力') + ' ' + _bcNum(e.design_pressure) + ' MPa');
    if (e.design_temperature !== null && e.design_temperature !== undefined) parts.push(t('设计温度') + ' ' + _bcNum(e.design_temperature) + ' °C');
    if (e.extra_param_count > 0) parts.push(t('另有 {n} 项其他设计参数', { n: e.extra_param_count }));
    return parts.join(' · ');
  }
  if (item.type === 'expression_rule') return t('涉及多个参数之间的关系');
  return _bcRangeText(item);
}

// ── V6.8 S6-2 边界矛盾检查：只读、提示不阻断；文案全部在这里转人话 ───────────────────────────
function _bcConflictKindTitle(kind) {
  switch (kind) {
    case 'bounds_inverted': return t('上下限颠倒');
    case 'safe_beyond_physical': return t('安全范围超出物理极值');
    case 'rule_beyond_physical': return t('约束规则界值超出物理极值');
    case 'unit_mismatch': return t('单位与规范单位不一致');
    case 'manipulable_no_range': return t('可调参数缺少安全范围');
    case 'rule_uncheckable': return t('无法自动校核的规则');
    default: return t('边界矛盾');
  }
}

function _bcUncheckableReason(reason) {
  switch (reason) {
    case 'adjustment_semantics': return t('禁调类规则的上下界是调整幅度，不是取值边界');
    case 'scope_not_bindable': return t('规则的作用范围没有对应到某一个参数');
    case 'type_unsupported': return t('这类规则的上下界含义尚未约定');
    case 'no_bounds': return t('规则没有数值上下界，触发条件只是文字描述');
    case 'expression_invalid': return t('触发条件的表达式无法通过校验');
    default: return t('原因暂时无法判断');
  }
}

function _bcConflictText(c) {
  var name = c.field_name || '';
  var range = _bcRangeText({ lower: c.lower, upper: c.upper, unit: c.unit });
  var ref = _bcRangeText({ lower: c.ref_lower, upper: c.ref_upper, unit: c.unit });
  var rule = c.subject_name || '';
  switch (c.kind) {
    case 'bounds_inverted':
      if (c.subject === 'physical_limit') return t('「{name}」的物理极值上限 {hi} 不大于下限 {lo}，这个极值没有意义', { name: name, hi: _bcNum(c.upper), lo: _bcNum(c.lower) });
      if (c.subject === 'node_workspace') return t('设备「{rule}」给「{name}」设的工作范围上限 {hi} 不大于下限 {lo}', { rule: rule, name: name, hi: _bcNum(c.upper), lo: _bcNum(c.lower) });
      if (c.subject === 'constraint_rule') return name
        ? t('规则「{rule}」（作用于「{name}」）的上限 {hi} 不大于下限 {lo}', { rule: rule, name: name, hi: _bcNum(c.upper), lo: _bcNum(c.lower) })
        : t('规则「{rule}」的上限 {hi} 不大于下限 {lo}', { rule: rule, hi: _bcNum(c.upper), lo: _bcNum(c.lower) });
      return t('「{name}」的安全范围上限 {hi} 不大于下限 {lo}，这个范围没法用', { name: name, hi: _bcNum(c.upper), lo: _bcNum(c.lower) });
    case 'safe_beyond_physical':
      if (c.subject === 'node_workspace') return t('设备「{rule}」给「{name}」设的工作范围 {range} 超出了物理极值 {ref}', { rule: rule, name: name, range: range, ref: ref });
      return t('「{name}」的安全范围 {range} 超出了物理极值 {ref}', { name: name, range: range, ref: ref });
    case 'rule_beyond_physical':
      return t('规则「{rule}」给「{name}」定的界值 {range} 超出了物理极值 {ref}', { rule: rule, name: name, range: range, ref: ref });
    case 'unit_mismatch':
      if (c.subject === 'physical_limit') return t('「{name}」的物理极值单位 {unit} 与字段规范单位 {ref} 不一致', { name: name, unit: c.unit || '', ref: c.ref_unit || '' });
      if (c.subject === 'edge_flow_unit') return t('连线「{edge}」的设计流量单位 {unit} 与「{name}」的规范单位 {ref} 不一致', { edge: rule, name: name, unit: c.unit || '', ref: c.ref_unit || '' });
      return t('「{name}」填写的单位 {unit} 与字段规范单位 {ref} 不一致', { name: name, unit: c.unit || '', ref: c.ref_unit || '' });
    case 'manipulable_no_range':
      if (c.side === 'lower') return t('「{name}」是可调参数，但没有设置安全范围的下限', { name: name });
      if (c.side === 'upper') return t('「{name}」是可调参数，但没有设置安全范围的上限', { name: name });
      return t('「{name}」是可调参数，但没有设置安全范围', { name: name });
    case 'rule_uncheckable':
      return t('规则「{rule}」无法自动校核：{reason}。这类规则只能靠人工把关，不计为已通过', { rule: rule, reason: _bcUncheckableReason(c.reason) });
    default: return name;
  }
}

function _bcConflictRowHtml(c, processCode) {
  var idx = _bcConflictIndex.length;
  _bcConflictIndex.push({ editor: c.editor, process_code: processCode });
  return '<div class="bc-conflict" data-bc-conflict="' + escapeHtml(c.kind) + '">' +
    '<span class="bc-conflict-text">' + escapeHtml(_bcConflictText(c)) + '</span>' +
    '<button class="btn btn-outline btn-xs bc-edit" title="' + escapeHtml(_bcEditHint(c.editor)) + '" ' + gwAction('rules.boundaryConflictEdit', idx) + '>' + t('在哪里改') + '</button>' +
  '</div>';
}

// 矛盾提示区：参数边界页签与工艺组态的「组态检查」共用；view = rule:getBoundaryConflicts 的 data
window.boundaryConflictsHtml = function (view) {
  if (!view || !Array.isArray(view.conflicts)) return '';
  if (view.conflicts.length === 0) {
    return '<div class="bc-conflicts bc-conflicts--clear" data-bc-conflicts="0">' + escapeHtml(t('没有发现边界矛盾')) + '</div>';
  }
  var order = ['bounds_inverted', 'safe_beyond_physical', 'rule_beyond_physical', 'unit_mismatch', 'manipulable_no_range', 'rule_uncheckable'];
  var html = '<div class="bc-conflicts" data-bc-conflicts="' + view.conflicts.length + '">' +
    '<div class="bc-conflicts-note">' + escapeHtml(t('发现 {n} 处边界矛盾，仅作提示，不影响使用', { n: view.conflicts.length })) + '</div>';
  order.forEach(function (kind) {
    var list = view.conflicts.filter(function (c) { return c.kind === kind; });
    if (!list.length) return;
    html += '<div class="bc-conflict-group" data-bc-conflict-group="' + escapeHtml(kind) + '">' + escapeHtml(_bcConflictKindTitle(kind)) + '（' + list.length + '）</div>' +
      list.map(function (c) { return _bcConflictRowHtml(c, view.process_code); }).join('');
  });
  return html + '</div>';
};

function _bcRowHtml(item, extraLabel) {
  var idx = _boundaryItemIndex.length;
  _boundaryItemIndex.push(item);
  var source = item.source_name ? '<span class="bc-source txt-1line" title="' + escapeHtml(item.source_name) + '">' + escapeHtml(item.source_name) + '</span>' : '';
  var value = _bcValueText(item);
  return '<div class="bc-row' + (item.problem ? ' bc-row--problem' : '') + '" data-bc-type="' + escapeHtml(item.type) + '">' +
    '<span class="bc-kind">' + escapeHtml(extraLabel ? extraLabel + ' · ' + _bcTypeLabel(item.type) : _bcTypeLabel(item.type)) + '</span>' +
    '<span class="bc-val mono-num">' + (value ? escapeHtml(value) : '<span class="cell-empty">—</span>') + '</span>' +
    '<span class="bc-tags">' + _bcTags(item) + '</span>' +
    source +
    '<button class="btn btn-outline btn-xs bc-edit" title="' + escapeHtml(_bcEditHint(item.editor)) + '" ' + gwAction('rules.boundaryEdit', idx) + '>' + t('在哪里改') + '</button>' +
  '</div>';
}

function _bcCardHtml(card) {
  var rows = card.items.length
    ? card.items.map(function(it) { return _bcRowHtml(it); }).join('')
    : '<div class="bc-empty">' + t('尚未设置任何边界') + '</div>';
  return '<div class="bc-card" data-bc-card>' +
    '<div class="bc-head"><span class="bc-name txt-1line" title="' + escapeHtml(card.field_name) + '">' + escapeHtml(card.field_name) + '</span>' +
      (card.unit ? '<span class="bc-unit">' + escapeHtml(card.unit) + '</span>' : '') +
      '<span class="gw-tag ' + (card.manipulable ? 'tag-success' : 'tag-draft') + '" data-bc-manipulable="' + (card.manipulable ? '1' : '0') + '">' + escapeHtml(card.manipulable ? t('可调') : t('不可调')) + '</span>' +
      '<button class="btn btn-outline btn-xs bc-edit" title="' + escapeHtml(t('在字段字典里修改')) + '" ' + gwAction('rules.boundaryEditField', card.field_code) + '>' + t('是否可调在哪里改') + '</button>' +
    '</div>' + _bcCardConflictsHtml(card.field_code) + rows + '</div>';
}

// S6-2：与该参数有关的矛盾提示直接显示在它的卡上
function _bcCardConflictsHtml(fieldCode) {
  if (!_boundaryConflicts || !Array.isArray(_boundaryConflicts.conflicts)) return '';
  return _boundaryConflicts.conflicts.filter(function (c) { return c.field_code === fieldCode; })
    .map(function (c) { return _bcConflictRowHtml(c, _boundaryConflicts.process_code); }).join('');
}

function _bcScopeLabel(scope) {
  switch (scope) {
    case 'global': return t('全局');
    case 'area': return t('区域');
    case 'stage': return t('工段');
    case 'unit': case 'node': return t('设备');
    case 'edge': return t('连线');
    case 'expression': return t('跨参数');
    default: return t('整体');
  }
}

function _bcBodyHtml() {
  _boundaryItemIndex = [];
  _bcConflictIndex = [];
  var view = _boundaryView;
  if (!view) return '';
  var kw = (_rulesBoundaryKeyword || '').trim().toLowerCase();
  var cards = view.cards.filter(function(c) {
    if (_rulesBoundaryOnlyManipulable && !c.manipulable) return false;
    return !kw || String(c.field_name).toLowerCase().indexOf(kw) >= 0;
  });
  var html = '<div class="bc-summary">' + escapeHtml(t('共 {n} 个参数，其中 {m} 个可调', {
    n: view.cards.length,
    m: view.cards.filter(function(c) { return c.manipulable; }).length
  })) + '</div>' + window.boundaryConflictsHtml(_boundaryConflicts);
  if (cards.length === 0) {
    html += gwEmpty({
      icon: 'shield',
      title: view.cards.length ? t('无匹配参数，请调整检索条件') : t('该工艺还没有登记任何参数边界'),
      desc: view.cards.length ? '' : t('在字段字典里为参数设置安全范围，或在其他页签登记约束规则。')
    });
  } else {
    html += '<div class="bc-grid">' + cards.map(_bcCardHtml).join('') + '</div>';
  }
  if (view.process_items.length) {
    html += '<div class="bc-section-title">' + t('整体性边界（不针对某一个参数）') + '</div><div class="bc-card bc-card--wide" data-bc-process-items>' +
      view.process_items.map(function(p) {
        return _bcRowHtml(p.item, _bcScopeLabel(p.scope) + (p.target_name ? ' ' + p.target_name : ''));
      }).join('') + '</div>';
  }
  return html;
}

function _bcRenderBody() {
  var host = document.getElementById('bcBody');
  if (host) host.innerHTML = _bcBodyHtml();
}

async function _loadBoundaryProcesses() {
  if (_boundaryProcessList) return _boundaryProcessList;
  try {
    var pr = await window.api.graph.listProcesses();
    _boundaryProcessList = (pr && pr.data) ? pr.data : (Array.isArray(pr) ? pr : []);
  } catch (e) { _boundaryProcessList = []; }
  return _boundaryProcessList;
}

async function _renderBoundaryTab() {
  var el = getPageContentEl();
  if (!el) return;
  if (!el.querySelector('#bcBody')) showSkeleton(el, 5);
  var processes = await _loadBoundaryProcesses();
  if (!processes.some(function(p) { return p.process_code === _rulesBoundaryProcess; })) {
    _rulesBoundaryProcess = processes.length ? processes[0].process_code : '';
  }
  _boundaryView = null;
  _boundaryConflicts = null;
  var failure = '';
  if (_rulesBoundaryProcess) {
    try {
      var res = await window.api.rule.getParameterBoundaryCards(_rulesBoundaryProcess);
      if (res && res.ok) _boundaryView = res.data;
      else failure = gwApiErr(res, t('未知错误'));
    } catch (e) { failure = gwApiErr(e, t('未知错误')); }
    // S6-2：矛盾检查是附带的提示，读不到不影响卡片
    try {
      if (window.api.rule.getBoundaryConflicts) {
        var cres = await window.api.rule.getBoundaryConflicts(_rulesBoundaryProcess);
        if (cres && cres.ok) _boundaryConflicts = cres.data;
      }
    } catch (e) { _boundaryConflicts = null; }
  }
  var processSelect = '<select class="gw-select" style="width:200px" ' + gwAction.on('change', 'rules.boundaryProcessChange') + '>' +
    processes.map(function(p) {
      return '<option value="' + escapeHtml(p.process_code) + '"' + (p.process_code === _rulesBoundaryProcess ? ' selected' : '') + '>' + escapeHtml(p.process_name || p.process_code) + '</option>';
    }).join('') + '</select>';
  var filters = [
    processSelect,
    '<input class="gw-input" id="bcKeyword" style="width:180px" placeholder="' + escapeHtml(t('搜索参数名称...')) + '" value="' + escapeHtml(_rulesBoundaryKeyword) + '" ' + gwAction.on('input', 'rules.boundaryKeywordInput') + '>',
    '<label class="bc-check"><input type="checkbox"' + (_rulesBoundaryOnlyManipulable ? ' checked' : '') + ' ' + gwAction.on('change', 'rules.boundaryOnlyManipulable') + '> ' + t('只看可调参数') + '</label>'
  ];
  var body;
  if (!processes.length) {
    body = gwEmpty({ icon: 'shield', title: t('还没有工艺'), desc: t('先在工艺组态里建立工艺和参数，这里才会汇总它们的边界。') });
  } else if (failure) {
    body = gwEmpty({ icon: 'shield', title: t('参数边界读取失败'), desc: failure });
  } else {
    body = _bcBodyHtml();
  }
  el.innerHTML = '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' +
    '<div class="toolbar p-3 border-b">' + _rulesCenterTabBar() + '</div>' +
    '<div class="p-3 border-b"><span class="card-subtitle" style="margin-top:0">' + t('每个参数一张卡，汇总它的安全范围、物理极值、约束规则、表达式约束、设备工作区和连线设计参数；这里只读，点「在哪里改」去对应的编辑器修改。') + '</span></div>' +
    '<div class="p-4 border-b">' + gwToolbar({ filters: filters, actions: [], count: '' }) + '</div>' +
    '<div id="bcBody" class="flex-1 overflow-auto bc-body" style="min-height:0">' + body + '</div>' +
    '</div></div>';
}

// 外部入口：带着页签跳到规则与约束页（默认页签是「参数边界」；驾驶舱「待确认草稿规则」要落在约束规则列表，草稿在那里确认）
window.openRulesCenterTab = function (tab) {
  _rulesCenterTab = tab || 'boundary';
  window._rulesCenterTabForced = true; // 页面状态记忆（B4）恢复上次页签时，不得盖掉这次明确指定的页签
  switchPage('page-rules-center');
};

// 「在哪里改」：打开该来源**现有**的编辑器（不新建编辑能力，也不改写任何数据）
async function _boundaryOpenEditor(editor) {
  if (!editor) return;
  if (editor.kind === 'field_dictionary') {
    window._pgPendingFieldEdit = { processCode: _rulesBoundaryProcess, fieldCode: editor.field_code };
    switchPage('page-process-graph');
  } else if (editor.kind === 'graph_node') {
    window._pgPendingSelectNodeId = editor.node_id || null;
    // V6.8 H16：直达对应编辑区——设备物理约束（节点面板「物理约束」区展开）/ 连线设计参数（该连线的设计参数弹窗）
    window._pgPendingBoundaryEdit = editor.focus ? { processCode: _rulesBoundaryProcess, focus: editor.focus, nodeId: editor.node_id || null, edgeId: editor.edge_id || null } : null;
    switchPage('page-process-graph');
  } else if (editor.kind === 'industrial_limit') {
    _rulesCenterTab = 'industrial_limits';
    await renderRulesCenter();
    window.editIndustrialLimit(editor.param_code, editor.param_name, editor.min_value, editor.max_value, editor.unit || '');
  } else if (editor.kind === 'constraint_rule') {
    _rulesCenterTab = 'rules';
    await renderRulesCenter();
    window.showEditRuleModal(editor.rule_id);
  } else if (editor.kind === 'expression_rule') {
    _rulesCenterTab = 'expression_rules';
    await renderRulesCenter();
    window.showExpressionRuleModal(editor.rule_id);
  }
}

// B4: 状态记忆
window['getPageState_page-rules-center'] = function() {
  return {
    tab: _rulesCenterTab,
    boundaryProcess: _rulesBoundaryProcess,
    rulesPage: _rulesPage,
    rulesFilter: _rulesFilter ? { keyword: _rulesFilter.keyword, rule_type: _rulesFilter.rule_type, priority_level: _rulesFilter.priority_level, enabled: _rulesFilter.enabled } : null,
    ilPage: _ilPage, ilKeyword: _ilKeyword
  };
};
window['applyPageState_page-rules-center'] = function(s) {
  if (!s) return;
  var _tabForced = !!window._rulesCenterTabForced;
  window._rulesCenterTabForced = false;
  if (s.tab && !_tabForced) _rulesCenterTab = s.tab;
  if (s.boundaryProcess) _rulesBoundaryProcess = s.boundaryProcess;
  if (s.rulesPage > 1) _rulesPage = s.rulesPage;
  if (s.rulesFilter && _rulesFilter) {
    if (s.rulesFilter.keyword) _rulesFilter.keyword = s.rulesFilter.keyword;
    if (s.rulesFilter.rule_type) _rulesFilter.rule_type = s.rulesFilter.rule_type;
    if (s.rulesFilter.priority_level) _rulesFilter.priority_level = s.rulesFilter.priority_level;
    if (s.rulesFilter.enabled) _rulesFilter.enabled = s.rulesFilter.enabled;
  }
  if (s.ilPage > 1) _ilPage = s.ilPage;
  if (s.ilKeyword) _ilKeyword = s.ilKeyword;
  renderRulesCenter();
};

// 过滤栏关键词输入防抖 handler 独立成具名函数（与 page-task-center.js 同一纪律）：
// 原内联 oninput 防抖闭包行为原样保留：300ms 防抖 + 回填 keyword + page 归零 + 重渲染 + 光标复位。
function _rulesFilterKeywordInputHandler() {
  clearTimeout(_rulesFilterTimer);
  _rulesFilterTimer = setTimeout(function () {
    _rulesFilter.keyword = document.getElementById('rlKeyword').value;
    _rulesPage = 1;
    Promise.resolve(renderRulesCenter()).then(function () {
      var e = document.getElementById('rlKeyword');
      if (e) { e.focus(); e.setSelectionRange(e.value.length, e.value.length); }
    });
  }, 300);
}

// 物理极值检索关键词输入防抖 handler，同上原样保留行为。
function _ilFilterKeywordInputHandler() {
  clearTimeout(_ilFilterTimer);
  _ilFilterTimer = setTimeout(function () {
    _ilKeyword = document.getElementById('ilKeywordInput').value;
    _ilPage = 1;
    Promise.resolve(_loadIndustrialLimitsTable()).then(function () {
      var e = document.getElementById('ilKeywordInput');
      if (e) { e.focus(); e.setSelectionRange(e.value.length, e.value.length); }
    });
  }, 300);
}

// ── P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）───────────────
// 迁移纪律：handler 只转调本文件已有的全局函数/业务逻辑，不重写行为；el === 触发元素。
gwRegisterActions({
  // 规则列表 Tab 切换
  'rules.switchTab': function (key) { _rulesCenterTab = key; renderRulesCenter(); },

  // V6.8 S6-1 参数边界（只读汇总；「在哪里改」打开各来源现有编辑器）
  'rules.boundaryProcessChange': function (el) { _rulesBoundaryProcess = el.value; renderRulesCenter(); },
  'rules.boundaryKeywordInput': function (el) { _rulesBoundaryKeyword = el.value; _bcRenderBody(); },
  'rules.boundaryOnlyManipulable': function (el) { _rulesBoundaryOnlyManipulable = !!el.checked; _bcRenderBody(); },
  'rules.boundaryEdit': function (idx) {
    var item = _boundaryItemIndex[parseInt(idx, 10)];
    if (!item) { showToast(t('记录已失效，请刷新后重试'), 'error'); return; }
    _boundaryOpenEditor(item.editor);
  },
  'rules.boundaryConflictEdit': function (idx) {
    var rec = _bcConflictIndex[parseInt(idx, 10)];
    if (!rec) { showToast(t('记录已失效，请刷新后重试'), 'error'); return; }
    if (typeof closeModal === 'function') closeModal();
    if (rec.process_code) _rulesBoundaryProcess = rec.process_code;
    var host = document.getElementById('page-rules-center');
    var onRulesPage = !!(host && host.classList.contains('active'));
    var kind = rec.editor && rec.editor.kind;
    if (onRulesPage || kind === 'field_dictionary' || kind === 'graph_node') { _boundaryOpenEditor(rec.editor); return; }
    // 从组态检查里点来：先切到规则与约束页，等它渲染完再打开原编辑器
    window._rcPendingEditor = rec.editor;
    window.openRulesCenterTab('boundary');
  },
  'rules.boundaryEditField': function (fieldCode) { _boundaryOpenEditor({ kind: 'field_dictionary', field_code: String(fieldCode) }); },

  // 过滤条
  'rules.filterKeywordInput': _rulesFilterKeywordInputHandler,
  'rules.filterTypeChange': function (el) { _rulesFilter.rule_type = el.value; _rulesPage = 1; renderRulesCenter(); },
  'rules.filterPriorityChange': function (el) { _rulesFilter.priority_level = el.value; _rulesPage = 1; renderRulesCenter(); },
  'rules.filterEnabledChange': function (el) { _rulesFilter.enabled = el.value; _rulesPage = 1; renderRulesCenter(); },
  // 原多语句内联：整个 _rulesFilter 对象字面量原样重建
  'rules.resetFilter': function () {
    _rulesFilter = { keyword: '', rule_type: '', priority_level: '', enabled: '' };
    _rulesPage = 1;
    renderRulesCenter();
  },

  // 工具条
  'rules.exportRules': function () { exportConstraintRules(); },
  'rules.importRules': function () { importConstraintRules(); },
  'rules.confirmImport': function () { confirmConstraintRulesImport(); },
  'rules.showCreateModal': function () { showCreateRuleModal(); },

  // 规则列表行操作
  'rules.confirmDraft': function (id) { confirmDraftRule(id); },
  'rules.ignoreDraft': function (id) { ignoreDraftRule(id); },
  'rules.viewDetail': function (id) { viewRuleDetail(id); },
  'rules.toggleEnabled': function (id, enabled) { toggleRuleEnabled(id, enabled); },
  'rules.deleteRule': function (id, code) { deleteConstraintRule(id, code); },

  // 规则列表分页
  'rules.pagePrev': function () { _rulesPage--; renderRulesCenter(); },
  'rules.pageNext': function () { _rulesPage++; renderRulesCenter(); },

  // 创建规则弹窗
  'rules.toggleCodeCustom': function (el) {
    document.getElementById('crCode').readOnly = !el.checked;
    document.getElementById('crCode').style.background = el.checked ? '' : 'var(--bg-secondary)';
  },
  'rules.scopeTypeChange': function () { _crUpdateScopeCodeOptions(); },
  'rules.scopeCodeChange': function () { _crRefreshBindingCandidates('cr'); _crSyncExprPreview(); },
  'rules.lowerBoundInput': function (el) { (document.getElementById('crExprLo') || {}).value = el.value; _crSyncExprPreview(); },
  'rules.upperBoundInput': function (el) { (document.getElementById('crExprHi') || {}).value = el.value; _crSyncExprPreview(); },
  'rules.exprOpChange': function () { _crToggleExprMode(); },
  'rules.exprValueInput': function () { _crSyncExprPreview(); },
  'rules.betweenSync': function (which) { _crBetweenSync(which); },
  'rules.createRule': function () { createRule(); },

  // 规则详情弹窗
  'rules.viewDetailEdit': function (id) { closeModal(); showEditRuleModal(id); },

  // 编辑规则弹窗
  'rules.editScopeTypeChange': function () { _populateScopeCodeSelect('erScope', 'erScopeCode'); },
  'rules.editScopeCodeChange': function () { _crRefreshBindingCandidates('er'); },
  'rules.saveEdit': function (id) { saveEditRule(id); },
  'rules.bindingFormChange': function (prefix) { _crBindingSyncPanels(prefix); },

  // 表达式约束列表 + 弹窗
  'rules.exprShowModal': function (id, template) { showExpressionRuleModal(id, template); },
  'rules.exprToggleEnabled': function (id, enabled) { toggleExpressionRuleEnabled(id, enabled); },
  'rules.exprDeleteRule': function (id, name) { deleteExpressionRule(id, name); },
  'rules.exprFreeTextParse': function () { _exprFreeTextParse(); },
  'rules.exprAddRow': function () { _exprAddRow(); },
  'rules.exprSaveFromEditor': function (id) { saveExpressionRuleFromEditor(id); },
  'rules.exprUpdatePreview': function () { _exprUpdatePreview(); },
  'rules.exprRemoveRow': function (idx) { _exprRemoveRow(idx); },
  'rules.exprOperandTypeChange': function (i, key) { _exprOnOperandTypeChange(i, key); },
  'rules.exprArithOpChange': function (i, side) { _exprOnArithOpChange(i, side); },
  'rules.exprChooseCandidate': function (idx) { _exprFreeTextChooseCandidate(idx); },

  // 物理极值管理
  'rules.ilFilterKeywordInput': _ilFilterKeywordInputHandler,
  'rules.ilOpenForm': function () { openIndustrialLimitForm(); },
  'rules.ilEditByIdx': function (idx) { editIndustrialLimitByIdx(idx); },
  'rules.ilToggleByIdx': function (idx) { toggleIndustrialLimitByIdx(idx); },
  'rules.ilDeleteByIdx': function (idx) { deleteIndustrialLimitByIdx(idx); },
  'rules.ilPagePrev': function () { _ilPage--; _loadIndustrialLimitsTable(); },
  'rules.ilPageNext': function () { _ilPage++; _loadIndustrialLimitsTable(); },
  'rules.ilParamCodeChange': function () { _ilOnParamCodeChange(); },
  'rules.ilValidateForm': function () { validateIndustrialLimitForm(); },
  'rules.ilSubmit': function () { submitIndustrialLimit(); },

  // 通用
  'rules.closeModal': function () { closeModal(); },
});
