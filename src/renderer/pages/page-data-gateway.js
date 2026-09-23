// ============================================================
// 数据导入中心（P0-B1 历史数据离线文件导入网关 + P0-B3 化验报告模板解析）
// 六个 Tab：文件导入 / 位号映射 / 稳态样本 / 数据浏览 / 越限回放 / 化验报告
// 鉴权：写操作 historian.import capability token（会话级缓存，
//       离开页面清除——与工艺组态中心 graph.edit 同语义）
// ============================================================

var _dgActiveTab = 'pipeline';      // pipeline | exceptions | onboarding | import | mapping | steady | browse | violation | lab | pairing | quality
var _dgCachedToken = null;
// ── 基础 / 高级 分层（降低门槛）：基础=导入/映射/浏览；高级=稳态/越限/化验/时滞 ──
var _dgAdvancedMode = false;
var DG_BASIC_TABS = ['pipeline', 'exceptions'];
function _dgIsAdmin() {
  return typeof currentUserInfo !== 'undefined' && !!currentUserInfo && currentUserInfo.role === 'admin';
}
window.dgToggleAdvanced = function() {
  if (!_dgIsAdmin()) {
    _dgAdvancedMode = false;
    if (DG_BASIC_TABS.indexOf(_dgActiveTab) === -1) _dgActiveTab = 'pipeline';
    renderDataGateway();
    return;
  }
  _dgAdvancedMode = !_dgAdvancedMode;
  if (!_dgAdvancedMode && DG_BASIC_TABS.indexOf(_dgActiveTab) === -1) _dgActiveTab = 'pipeline';
  renderDataGateway();
};
// 供受控流程（如冒烟/深链）确保专家工具可见；不以“切换”误收起已有状态。
window.dgShowAdvanced = function() {
  if (!_dgIsAdmin()) {
    _dgAdvancedMode = false;
    if (DG_BASIC_TABS.indexOf(_dgActiveTab) === -1) _dgActiveTab = 'pipeline';
    renderDataGateway();
    return;
  }
  if (_dgAdvancedMode) return;
  _dgAdvancedMode = true;
  renderDataGateway();
};
window.dgHideAdvanced = function() {
  if (!_dgAdvancedMode) return;
  _dgAdvancedMode = false;
  if (DG_BASIC_TABS.indexOf(_dgActiveTab) === -1) _dgActiveTab = 'pipeline';
  renderDataGateway();
};
var _dgCachedTokenAt = 0;
var _DG_TOKEN_TTL_MS = 8 * 60 * 60 * 1000; // 与后端 historian.import 8h TTL 对齐
// 工艺隔离根治：导入中心顶层「工艺范围」。''=全部工艺；否则限定该 process_code。
// 贯穿：映射字段下拉 / 稳态识别·列表 / 数据浏览字段 / 时滞配对展示，与任务中心分工艺对齐。
var _dgProcess = '';
var _dgProcessList = null;          // [{process_code, process_name}]，懒加载
async function _dgEnsureProcesses() {
  if (_dgProcessList !== null) return _dgProcessList;
  try { var r = await window.api.graph.listProcesses(); _dgProcessList = (r && r.ok && r.data) ? r.data : []; }
  catch (e) { _dgProcessList = []; }
  _dgProcess = window.dgResolveProcessScope(_dgProcessList, _dgProcess);
  return _dgProcessList;
}

/**
 * V6.7 J20：**单工艺装置上工艺范围要自动落到那唯一的工艺**，不能停在「未选择」。
 * 下拉本来就按"单/零工艺无需选择"隐藏（见 _dgProcessSelectorHtml），于是首客这种
 * 只建了一个工艺的现场，`_dgProcess` 永远是空串——而空串被下游当成"没有工艺范围"：
 * LIMS 预览直接回 `NO_PROCESS_SCOPE`「尚未选择工艺，不能匹配受控来源档案或复用已审批规则」，
 * 每份化验文件都得人工把化验项目重选一遍，永远形不成可复用的已审批映射规则。
 * **界面上无从选择的东西，不能拿"用户没选"当理由 fail-closed。**
 *
 * 多工艺时保持空（=全部工艺）：那时下拉是显示的，选哪个是用户的事，系统不替他挑。
 * 纯函数，无副作用，便于逐情形取证。
 *
 * @param {Array<{process_code?: string}>} list 已加载的工艺清单
 * @param {string} current 当前工艺范围（空串 = 未限定）
 * @returns {string} 生效的工艺范围
 */
window.dgResolveProcessScope = function (list, current) {
  if (current) return current;
  var items = Array.isArray(list) ? list : [];
  if (items.length !== 1) return '';
  var only = items[0] && items[0].process_code;
  return typeof only === 'string' && only ? only : '';
};
/**
 * 顶部工艺范围下拉是否需要显示。**与 `dgResolveProcessScope` 是一对**：
 * 界面不给选择的情形，系统必须已经替用户定好范围（V6.7 J20 的不变式）。
 */
window.dgShouldShowProcessSelector = function (list) {
  return (Array.isArray(list) ? list : []).length > 1;
};
function _dgProcessSelectorHtml() {
  var list = _dgProcessList || [];
  if (!window.dgShouldShowProcessSelector(list)) return '';
  var opts = '<option value="">' + escapeHtml(t('全部工艺')) + '</option>' +
    list.map(function (p) {
      return '<option value="' + escapeHtml(p.process_code) + '"' + (p.process_code === _dgProcess ? ' selected' : '') + '>' + escapeHtml(p.process_name || p.process_code) + '</option>';
    }).join('');
  return '<span style="margin-left:auto;display:inline-flex;align-items:center;gap:6px;flex-shrink:0">' +
    '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('工艺范围')) + '</span>' +
    '<select class="form-input" style="height:28px;padding:2px 8px;font-size:calc(12px * var(--font-scale))" ' + gwAction.on('change', 'dg.setProcess') + ' title="' + escapeHtml(t('限定本中心各功能只处理所选工艺的字段（与任务中心图谱分工艺一致）')) + '">' + opts + '</select>' +
  '</span>';
}
window.dgSetProcess = function (pc) {
  _dgProcess = pc || '';
  _dgDictFields = [];     // 工艺切换 → 失效字段缓存，按新范围重拉
  _dgPairResult = null; _dgPairSel = null; // 配对结果与范围相关，重置
  renderDataGateway();
};
var _dgPreview = null;              // 当前预览结果 {filePath, rows, inferredLayout, columnCount}
var _dgDictFields = [];             // 字段字典缓存（映射下拉用）
var _dgWindowCache = {};            // window_id -> window 对象（确认/详情用）
var _dgBrowseChartData = null;
var _dgMapPage = 1;
var _DG_MAP_PAGE_SIZE = 20;
var _dgTemplateHeaders = '';
var _dgPipelineHandoverPlan = null;
var _dgPipelineTemplateExport = null;
var _dgPipelineTemplateExporting = false;
var _dgPipelineMesErpPreview = null;
// G2 LIMS 预览是会话态：每次映射重跑均由后端重新解析本地文件，绝不在前端猜测字段或写库。
var _dgPipelineLimsPreview = null;
var _dgPipelineLimsCandidates = [];
// G4 只读建议是会话结果：F2 尚未提供确认成批/持久化入口，不能假装已入批次事实链。
var _dgPipelineAlignmentResult = null;

// 离开页面：清 token 缓存（重入需重新验证，安全语义与工艺组态中心一致）
window['leave_page-data-gateway'] = function () {
  _dgCachedToken = null;
  _dgCachedTokenAt = 0;
};

async function _dgRequestToken() {
  if (_dgCachedToken && (Date.now() - _dgCachedTokenAt) < _DG_TOKEN_TTL_MS) return _dgCachedToken;
  var token = null;
  try {
    token = await requestCapabilityToken('historian.import', t('历史数据导入会写入生产数据库，请输入密码确认'));
  } catch (e) { /* 用户取消 */ }
  if (token) { _dgCachedToken = token; _dgCachedTokenAt = Date.now(); }
  return token;
}

// ── §A 四段式首屏卡（每个 Tab 顶部常驻说明）────────────────────────────────
function _dgIntroCard(opts) {
  var row = function(k, v) {
    return '<div style="display:flex;gap:8px;margin-bottom:4px">' +
      '<span style="flex-shrink:0;width:64px;color:var(--text-muted);font-size:calc(11px*var(--font-scale))">' + k + '</span>' +
      '<span style="color:var(--text-secondary);font-size:calc(12px*var(--font-scale));line-height:1.5">' + escapeHtml(v) + '</span>' +
    '</div>';
  };
  var btns = (opts.next || []).map(function(b) {
    return '<button class="btn btn-outline btn-sm" data-dg-tab="' + escapeHtml(b.tab || '') + '" ' + gwAction('dg.introGo') + '>' + escapeHtml(b.label) + '</button>';
  }).join(' ');
  return '<div class="data-panel" style="margin-bottom:12px;padding:12px 14px">' +
    row(t('这是什么'), opts.what) +
    row(t('输入要求'), opts.input) +
    row(t('产出去向'), opts.output) +
    (btns ? '<div style="margin-top:8px">' + btns + '</div>' : '') +
  '</div>';
}

window.dgIntroGo = function(button) {
  var tab = button && button.dataset ? button.dataset.dgTab : '';
  var allowedTabs = ['pipeline', 'exceptions', 'onboarding', 'import', 'mapping', 'browse', 'quality', 'steady', 'pairing', 'lab'];
  if (allowedTabs.indexOf(tab) !== -1) dgSwitchTab(tab);
};

// ── 页面入口 ─────────────────────────────────────────────────────────────────

async function renderDataGateway() {
  var el = getPageContentEl();
  if (!el) return;
  var isAdmin = _dgIsAdmin();
  if (!isAdmin) {
    _dgAdvancedMode = false;
    if (DG_BASIC_TABS.indexOf(_dgActiveTab) === -1) _dgActiveTab = 'pipeline';
  }
  showSkeleton(el, 4);
  await ensureFieldMeta();
  await _dgEnsureProcesses();
  el.innerHTML =
    '<div class="data-panel" style="display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden">' +
      '<div class="audit-tabs" style="display:flex;align-items:center;flex-wrap:wrap;flex-shrink:0">' +
        _dgTabBtn('pipeline', t('导入流水线')) +
        _dgTabBtn('exceptions', t('例外队列')) +
        (isAdmin ? '<button class="btn btn-outline btn-sm" style="margin:0 6px;flex-shrink:0" ' + gwAction(_dgAdvancedMode ? 'dg.hideAdvanced' : 'dg.showAdvanced') + ' title="' + escapeHtml(t('展开或收起跨回执映射、质量诊断、稳态管理等管理员工具')) + '">' + escapeHtml(_dgAdvancedMode ? t('收起高级数据工具') : t('高级数据工具')) + '</button>' : '') +
        (isAdmin && _dgAdvancedMode ?
          _dgTabBtn('onboarding', t('数据源接入配置')) +
          _dgTabBtn('import', t('文件导入')) +
          _dgTabBtn('mapping', t('位号映射')) +
          _dgTabBtn('browse', t('数据浏览')) +
          _dgTabBtn('quality', t('数据质量')) +
          _dgTabBtn('steady', t('稳态样本')) +
          _dgTabBtn('violation', t('越限回放')) +
          _dgTabBtn('lab', t('化验报告')) +
          _dgTabBtn('pairing', t('时滞配对'))
          : '') +
        _dgProcessSelectorHtml() +
      '</div>' +
      '<div id="dgTabContent" style="flex:1;overflow:auto"></div>' +
    '</div>';
  _dgLoadTab(_dgActiveTab);
}

function _dgTabBtn(key, label) {
  var active = _dgActiveTab === key;
  // 与保密与审计中心一致：复用 .audit-tab / .active 样式（高亮 = var(--accent) 下划线 + 文字色）
  return '<div class="audit-tab' + (active ? ' active' : '') + '" tabindex="0" role="tab" ' + gwAction('dg.switchTab', key) + '>' +
    escapeHtml(label) + '</div>';
}

window.dgSwitchTab = function (key) {
  if (!_dgIsAdmin() && DG_BASIC_TABS.indexOf(key) === -1) key = 'pipeline';
  // V6.7 K3：切到高级 tab 时自动展开「高级数据工具」。
  // 高级 tab 的按钮条只在 `_dgAdvancedMode` 为真时渲染，而本函数原先只改 `_dgActiveTab`——
  // 于是跨 tab 跳转后「内容已经换了、顶部却没有对应的高亮项」，用户不知道自己在哪、
  // 也没法切回去。这条对所有跳转入口一并生效（含既有的「去补录映射」「去导入数据」，
  // 它们此前都有同样的问题），不是只为新加的解除路径打补丁。
  if (_dgIsAdmin() && DG_BASIC_TABS.indexOf(key) === -1) _dgAdvancedMode = true;
  // V6.1 P2 4.4：离开导入流水线 Tab 再回来时重新选择最近未完成回执，不沿用上次手动选中的回执。
  if (_dgActiveTab === 'pipeline' && key !== 'pipeline' && window.GwPipelineShell) {
    window.GwPipelineShell.forceReselect();
  }
  _dgActiveTab = key;
  renderDataGateway();
};

function _dgLoadTab(key) {
  if (key === 'pipeline') _dgRenderPipelineTab();
  else if (key === 'exceptions') _dgRenderExceptionsTab();
  else if (key === 'onboarding') _dgRenderOnboardingTab();
  else if (key === 'import') _dgRenderImportTab();
  else if (key === 'mapping') _dgRenderMappingTab();
  else if (key === 'steady') _dgRenderSteadyTab();
  else if (key === 'browse') _dgRenderBrowseTab();
  else if (key === 'violation') _dgRenderViolationTab();
  else if (key === 'lab') _dgRenderLabTab();
  else if (key === 'pairing') _dgRenderPairingTab();
  else if (key === 'quality') _dgRenderQualityTab();
}

function _dgContent() { return document.getElementById('dgTabContent'); }

function _dgRenderOnboardingTab() {
  var el = _dgContent();
  if (!el) return;
  if (!_dgIsAdmin() || !window.GwSourceOnboarding) {
    _dgActiveTab = 'pipeline';
    _dgRenderPipelineTab();
    return;
  }
  window.GwSourceOnboarding.render(el, { processCode: _dgProcess || undefined });
}

// ═══════════════════════════════════════════════════════════════════════════
// V6.1 P2：导入流水线原地步骤面板。六步状态一律来自 window.api.pipeline.getState()，
// 本文件不再自行推导 done/attention——聚合、回执选择器、传送带、原地面板均在
// src/renderer/pages/data-gateway/pipeline-shell.js（window.GwPipelineShell）实现；
// 本文件保留的 _dgPipeline* 辅助函数是该模块直接复用的既有会话态展示片段
// （交接模板识别结果 / 模板导出结果 / 已确认生产批次一键建任务），不新写后端。
// ═══════════════════════════════════════════════════════════════════════════
function _dgPipelineNoticeHtml() {
  if (!_dgPipelineHandoverPlan) return '';
  var p = _dgPipelineHandoverPlan;
  var text = p.recognized
    ? t('已识别交接模板：{name}；表头指纹严格匹配，已生成 {n} 项零映射计划。', { name: p.templateId || '-', n: (p.zeroMappings || []).length })
    : t('未识别为系统交接模板：{reason}', { reason: (p.errors || [t('未知原因')]).join(' ') });
  return '<div class="data-panel" style="margin-top:12px;padding:10px 12px;border-left:3px solid ' + (p.recognized ? 'var(--success,var(--color-legacy-16a34a))' : 'var(--warning,var(--color-legacy-d97706))') + '">' +
    '<div style="font-size:calc(12px*var(--font-scale));font-weight:600">' + escapeHtml(t('交接模板指纹识别')) + '</div>' +
    '<div style="margin-top:4px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(text) + '</div>' +
  '</div>';
}

function _dgPipelineTemplateExportDirectory(files) {
  var first = files && files.length ? String(files[0] || '') : '';
  var separator = Math.max(first.lastIndexOf('/'), first.lastIndexOf('\\'));
  return separator >= 0 ? first.slice(0, separator) : '';
}

function _dgPipelineTemplateExportNoticeHtml() {
  if (!_dgPipelineTemplateExport) return '';
  var result = _dgPipelineTemplateExport;
  var data = result.data || {};
  var files = Array.isArray(data.files) ? data.files : [];
  var directory = _dgPipelineTemplateExportDirectory(files);
  var message = result.ok
    ? t('交接模板包已导出：{count} 张 Excel，保存至 {directory}，动态字段参考 {fields} 项。', {
      count: files.length,
      directory: directory || t('所选目录'),
      fields: Number.isFinite(data.fieldReferenceCount) ? data.fieldReferenceCount : 0
    })
    : result.message;
  return '<div class="data-panel" style="margin-top:12px;padding:10px 12px;border-left:3px solid ' + (result.ok ? 'var(--success,var(--color-legacy-16a34a))' : 'var(--danger)') + '">' +
    '<div style="font-size:calc(12px*var(--font-scale));font-weight:600">' + escapeHtml(t('交接模板包')) + '</div>' +
    '<div style="margin-top:4px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(message) + '</div>' +
  '</div>';
}

// V6.1 P2：不再并行拉 6 个 API 自算 done/attention；六步状态、回执选择器、原地面板全部
// 委托给 GwPipelineShell，它只认 window.api.pipeline.getState(batchId) 的服务端事实。
// 普通流程内不出现 dg.switchTab(...)——这正是本轮要废掉的「点按钮跳页签」。
async function _dgRenderPipelineTab() {
  var el = _dgContent();
  if (!el) return;
  var isAdmin = _dgIsAdmin();
  // R4：operator 只能进入低干预连续流水线。即使通过控制台直接改了会话变量，
  // 也不能切入会嵌入映射/稳态高级工具的六步管理视图。
  if (!isAdmin) _dgPipelineView = 'operator';
  el.innerHTML =
    _dgIntroCard({
      what: t('按回执推进：每份导入回执从文件与来源、识别与模板、位号映射、质量检查、稳态与对齐到批次组装，六步状态实时从数据库聚合。'),
      input: t('DCS/PLC 历史导出、LIMS 化验文件、MES/ERP 人工导出，全部仅接受本地文件。'),
      output: t('时序与已导入 LIMS 数据进入历史库和质量门；批次对齐建议仍须在批次组装中人工确认。'),
      next: [{ tab: 'exceptions', label: t('查看例外队列') }]
    }) +
    '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px">' +
      '<button class="gw-btn gw-btn-primary" ' + (_dgPipelineTemplateExporting ? 'disabled aria-busy="true" ' : '') + gwAction('dg.pipelineExportTemplates') + '>' + escapeHtml(_dgPipelineTemplateExporting ? t('正在导出…') : t('下载数据模板包')) + '</button>' +
    '</div>' + _dgPipelineTemplateExportNoticeHtml() + _dgPipelineLimsHtml() +
    _dgPipelineViewSwitchHtml() +
    (_dgPipelineView === 'operator'
      ? '<div id="dgOperatorImportHost"></div>'
      : '<div id="dgPipelineShellHost"></div>');
  if (_dgPipelineView === 'operator') {
    if (window.GwOperatorImport) {
      window.GwOperatorImport.render(document.getElementById('dgOperatorImportHost'), { processCode: _dgProcess || undefined });
    }
    return;
  }
  if (window.GwPipelineShell) {
    window.GwPipelineShell.render(document.getElementById('dgPipelineShellHost'));
  }
}

// V6.1 P6：同一入口下的两个视图。
//  · 「三步导入」= 操作员低干预路径（选文件 → 识别摘要 → 只处理例外后确认）；
//  · 「流水线状态」= 六步事实推进视图（P2~P5）。
// 默认视图按角色选：operator 进来就该看到三步导入，admin 默认看流水线状态。
// ⚠ 这里只是默认值，不是权限：R1/R4 才负责真正的入口可见性与服务端鉴权，
// 本切换不得被当作访问控制手段。
var _dgPipelineView = null;
// U6：admin 默认视图改为「三步导入」，但记住用户上次的手动选择——下次进页直接沿用，
// 不强行拉回默认值。键名按既有 onboarding-wizard.js 的 localStorage 用法风格。
var _DG_PIPELINE_VIEW_LS_KEY = 'gw.dataGateway.pipelineView';

function _dgDefaultPipelineView() {
  var role = '';
  try { role = String((typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role) || ''); } catch (e) { role = ''; }
  if (role !== 'admin') return 'operator';
  var saved = null;
  try { saved = window.localStorage.getItem(_DG_PIPELINE_VIEW_LS_KEY); } catch (e) { saved = null; }
  return (saved === 'operator' || saved === 'pipeline') ? saved : 'operator';
}

function _dgPipelineViewSwitchHtml() {
  if (!_dgPipelineView) _dgPipelineView = _dgDefaultPipelineView();
  if (!_dgIsAdmin()) {
    _dgPipelineView = 'operator';
    return '';
  }
  var tab = function (key, label, desc) {
    var active = _dgPipelineView === key;
    return '<button class="gw-btn' + (active ? ' gw-btn-primary' : '') + '" ' +
      gwAction('dg.pipelineSwitchView', key) + ' title="' + escapeHtml(desc) + '"' +
      (active ? ' aria-current="true"' : '') + '>' + escapeHtml(label) + '</button>';
  };
  // U6：两个主导入操作提升到视图切换同一行、用主按钮样式，替代此前藏在上方独立工具行的弱样式按钮。
  return '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px">' +
    tab('operator', t('三步导入'), t('选文件、看系统识别摘要、只处理少数例外后确认。')) +
    tab('pipeline', t('流水线状态'), t('按导入回执查看六步事实推进与批次组装。')) +
    '<span style="flex:1"></span>' +
    '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.pipelineStartImport') + '>' + escapeHtml(t('导入时序文件')) + '</button>' +
    '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.pipelinePickLims') + '>' + escapeHtml(t('导入 LIMS 化验文件')) + '</button>' +
  '</div>';
}

window.dgPipelineSwitchView = function (view) {
  if (view !== 'operator' && view !== 'pipeline') return;
  if (!_dgIsAdmin() && view === 'pipeline') {
    _dgPipelineView = 'operator';
    _dgRenderPipelineTab();
    return;
  }
  if (_dgPipelineView === view) return;
  _dgPipelineView = view;
  try { window.localStorage.setItem(_DG_PIPELINE_VIEW_LS_KEY, view); } catch (e) { /* 隐私模式等：不持久化，仅本次会话生效 */ }
  _dgRenderPipelineTab();
};

window.dgPipelineExportTemplates = async function () {
  if (_dgPipelineTemplateExporting) return;
  _dgPipelineTemplateExporting = true;
  _dgRenderPipelineTab();
  try {
    var r = await window.api.handoverTemplate.exportAll();
    var succeeded = !!(r && (r.ok || r.success));
    if (!succeeded) {
      _dgPipelineTemplateExport = { ok: false, message: gwApiErr(r, t('导出交接模板包失败')) };
      showToast(_dgPipelineTemplateExport.message, 'error');
    } else if (!r.data || !Array.isArray(r.data.files)) {
      showToast(t('未选择保存位置，未导出模板包。'), 'info');
    } else {
      _dgPipelineTemplateExport = { ok: true, data: r.data };
      showToast(t('已导出 {count} 张数据模板。', { count: r.data.files.length }), 'success');
    }
  } catch (e) {
    _dgPipelineTemplateExport = { ok: false, message: t('导出交接模板包失败，请检查保存位置后重试。') };
    showToast(_dgPipelineTemplateExport.message, 'error');
  } finally {
    _dgPipelineTemplateExporting = false;
    _dgRenderPipelineTab();
  }
};

function _dgPipelineMesErpHtml() {
  if (!_dgPipelineMesErpPreview) return '';
  var p = _dgPipelineMesErpPreview;
  if (!p.ok) return '<div class="data-panel" style="margin-top:12px;padding:10px 12px;color:var(--danger)">' + escapeHtml(p.error || t('MES/ERP 预览失败')) + '</div>';
  var d = p.data || {};
  var valid = d.validation && d.validation.ok;
  var q = d.quality || {};
  return '<div class="data-panel" style="margin-top:12px;padding:10px 12px">' +
    '<div style="font-size:calc(12px*var(--font-scale));font-weight:600">' + escapeHtml(t('MES/ERP 只读预览')) + '</div>' +
    '<div style="margin-top:5px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(valid ? t('格式通过语义校验；当前仅预览，不写入价格账或批次事实。') : t('格式未通过语义校验：{reason}', { reason: ((d.validation && d.validation.errors) || []).join('；') || t('未知原因') })) + '</div>' +
    (valid ? '<div style="margin-top:5px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('有效记录 {n}；质量评分 {q}', { n: (d.mapped && d.mapped.rows ? d.mapped.rows.length : 0), q: q.score == null ? '-' : String(q.score) })) + '</div>' : '') +
  '</div>';
}

window.dgPipelineStartImport = function () { _dgActiveTab = 'import'; _dgAdvancedMode = true; renderDataGateway(); };
async function _dgEnsureLimsFields() {
  if (_dgDictFields && _dgDictFields.length) return;
  var r = await window.api.dict.listFields(undefined, _dgProcess || undefined);
  _dgDictFields = r && r.ok && r.data ? r.data : [];
}
function _dgPipelineLimsMappingsFromForm() {
  var mappings = {};
  Array.prototype.forEach.call(document.querySelectorAll('[data-dg-lims-item]'), function (el) {
    var item = String(el.getAttribute('data-dg-lims-item') || '').trim();
    var fieldCode = String(el.value || '').trim();
    if (item && fieldCode) mappings[item] = { field_code: fieldCode };
  });
  return mappings;
}
function _dgPipelineLimsHtml() {
  if (!_dgPipelineLimsPreview) return '';
  var session = _dgPipelineLimsPreview;
  var p = session.data || {};
  if (!session.ok) return '<div class="data-panel" style="margin-top:12px;padding:10px 12px;color:var(--danger)">' + escapeHtml(session.error || t('LIMS 预览失败')) + '</div>';
  var validation = p.validation || {};
  var mapped = p.mapped || {};
  var quality = p.quality || {};
  var resolution = p.mappingResolution || {};
  var selectedMappings = session.mappings || {};
  var unmappedRows = (mapped.unmappedItemCounts || []).map(function (item) {
    var selected = selectedMappings[item.itemName] && selectedMappings[item.itemName].field_code;
    var options = '<option value="">' + escapeHtml(t('— 选择字段 —')) + '</option>' + (_dgDictFields || []).map(function (f) {
      return '<option value="' + escapeHtml(f.field_code) + '"' + (selected === f.field_code ? ' selected' : '') + '>' + escapeHtml((f.field_name || f.field_code) + ' (' + f.field_code + ')') + '</option>';
    }).join('');
    return '<tr><td>' + escapeHtml(item.itemName) + '</td><td class="mono-num">' + escapeHtml(String(item.count)) + '</td><td><select class="gw-select" data-dg-lims-item="' + escapeHtml(item.itemName) + '" style="min-width:220px">' + options + '</select></td></tr>';
  }).join('');
  var errors = (validation.errors || []).concat(mapped.badRowExamples || []).join('；');
  var blocked = !validation.ok || (mapped.unmapped || []).length > 0 || (mapped.badRows || 0) > 0 || (mapped.incompleteRecords || 0) > 0 || !(mapped.records || []).length;
  var blockReason = !validation.ok ? t('结构校验未通过') : ((mapped.unmapped || []).length ? t('仍有未映射化验项目') : ((mapped.badRows || 0) ? t('存在无效记录') : ((mapped.incompleteRecords || 0) ? t('五项身份信息不完整') : (!(mapped.records || []).length ? t('没有可导入记录') : ''))));
  var mappingSummary = resolution.outcome === 'MATCHED'
    ? t('已匹配受控来源档案 {profile}@{version}，自动应用已审批映射 revision {revision} 共 {count} 项。', {
      profile: resolution.profileId || '-',
      version: resolution.profileVersion == null ? '-' : resolution.profileVersion,
      revision: resolution.mappingRevision == null ? '-' : resolution.mappingRevision,
      count: resolution.approvedMappingsApplied || 0,
    })
    : (resolution.outcome === 'NO_PROCESS_SCOPE'
      ? t('尚未选择工艺，不能匹配受控来源档案或复用已审批规则。')
      : t('当前文件未唯一命中受控来源档案，人工映射只能作为本次导入选择，不能形成可发布规则。'));
  return '<div class="data-panel" style="margin-top:12px;padding:12px 14px">' +
    '<div style="font-size:calc(13px*var(--font-scale));font-weight:600">' + escapeHtml(t('LIMS 化验文件预览')) + '</div>' +
    '<div style="margin-top:4px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('文件：{name}；SHA-256：{sha}。未映射、无效或五项身份信息不完整时导入保持阻断。', { name: p.fileName || session.filePath || '-', sha: p.fileSha256 || '-' })) + '</div>' +
    '<div style="margin-top:4px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(mappingSummary) + '</div>' +
    '<div style="margin-top:8px;font-size:calc(11px*var(--font-scale))">' + escapeHtml(validation.ok ? t('结构校验通过') : t('结构校验未通过：{reason}', { reason: errors || t('未知原因') })) + ' · ' + escapeHtml(t('可导入 {n} 条；未映射 {u} 条；无效 {b} 条；身份不完整 {i} 条；五项齐全度 {q}%', { n: (mapped.records || []).length, u: (mapped.unmapped || []).length, b: mapped.badRows || 0, i: mapped.incompleteRecords || 0, q: Math.round((quality.fiveFieldCompleteness || 0) * 100) })) + '</div>' +
    (unmappedRows ? '<div class="table-wrapper" style="margin-top:8px"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('化验项目原文')) + '</th><th class="col-num">' + escapeHtml(t('待映射记录')) + '</th><th>' + escapeHtml(t('人工选择字段')) + '</th></tr></thead><tbody>' + unmappedRows + '</tbody></table></div><div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('选择字段后可先提交为待审批规则，再按所选字段重新预览；只有审批发布后的规则才会被后续同来源文件自动复用。')) + '</div>' : '') +
    '<div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap;margin-top:10px">' +
      '<label style="font-size:calc(11px*var(--font-scale))">' + escapeHtml(t('来源声明时间')) + '<input id="dgLimsDeclaredAt" type="datetime-local" class="form-input" style="display:block;min-width:210px"></label>' +
      (unmappedRows ? '<button class="gw-btn" ' + gwAction('dg.pipelineSubmitLimsRules') + '>' + escapeHtml(t('提交选中映射待审批')) + '</button>' : '') +
      '<button class="gw-btn" ' + gwAction('dg.pipelineRefreshLimsPreview') + '>' + escapeHtml(t('按所选字段重新预览')) + '</button>' +
      '<button class="gw-btn gw-btn-primary"' + (blocked ? ' disabled title="' + escapeHtml(blockReason) + '"' : '') + ' ' + gwAction('dg.pipelineImportLims') + '>' + escapeHtml(t('确认导入 LIMS 化验')) + '</button>' +
    '</div>' + (blocked ? '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--warning,var(--color-legacy-d97706))">' + escapeHtml(t('当前不可导入：{reason}。请修复后重新预览。', { reason: blockReason })) + '</div>' : '') +
  '</div>';
}
window.dgPipelinePickLims = async function () {
  await _dgEnsureLimsFields();
  var picked = await window.api.limsImport.pickFile();
  if (!picked || !picked.ok || !picked.data) return;
  _dgPipelineLimsPreview = { filePath: picked.data, ok: true, data: null };
  await window.dgPipelineRefreshLimsPreview();
};
window.dgPipelineRefreshLimsPreview = async function () {
  if (!_dgPipelineLimsPreview || !_dgPipelineLimsPreview.filePath) return;
  await _dgEnsureLimsFields();
  var mappings = _dgPipelineLimsMappingsFromForm();
  var r = await window.api.limsImport.preview({ file_path: _dgPipelineLimsPreview.filePath, mappings: mappings, process_code: _dgProcess || null });
  _dgPipelineLimsPreview = { filePath: _dgPipelineLimsPreview.filePath, mappings: mappings, ok: !!(r && r.ok), data: r && r.ok ? r.data : null, error: r ? gwApiErr(r, t('LIMS 预览失败')) : t('LIMS 预览失败') };
  _dgRenderPipelineTab();
};
window.dgPipelineSubmitLimsRules = async function () {
  var session = _dgPipelineLimsPreview;
  var resolution = session && session.data && session.data.mappingResolution;
  if (!session || !resolution || resolution.outcome !== 'MATCHED' || !resolution.profileId || !resolution.profileVersion || !_dgProcess) {
    showToast(t('当前文件未唯一命中受控来源档案，不能形成可发布规则。'), 'error');
    return;
  }
  var mappings = _dgPipelineLimsMappingsFromForm();
  var unresolved = (resolution.unresolvedItems || []).filter(function (item) { return mappings[item]; });
  if (!unresolved.length) {
    showToast(t('请先为至少一个未映射化验项目选择字段。'), 'error');
    return;
  }
  var completed = 0;
  for (var i = 0; i < unresolved.length; i++) {
    var itemName = unresolved[i];
    var selected = mappings[itemName];
    var field = (_dgDictFields || []).find(function (candidate) { return candidate.field_code === selected.field_code; });
    if (!field) {
      showToast(t('所选字段已不存在，请刷新字段字典后重试。'), 'error');
      return;
    }
    var submitted = await window.GwExceptionDrawer.submitMappingException({
      source_kind: 'LIMS',
      source_reference: String(session.data.fileSha256 || session.filePath) + ':' + itemName,
      import_batch_id: null,
      profile_id: resolution.profileId,
      profile_version: resolution.profileVersion,
      process_code: _dgProcess,
      exception_type: 'UNMAPPED_TAG',
      conflict_kind: 'NO_APPROVED_MAPPING',
      raw_tag: itemName,
      sampled_at: null,
      candidate_value: null,
      source_unit: null,
      candidates: [{
        field_code: field.field_code,
        field_name: field.field_name || field.field_code,
        field_unit: field.unit || null,
        field_process_code: field.process_code || _dgProcess,
        recommended_reason: t('操作员在 LIMS 预览中明确选择'),
        conflict_reasons: [],
      }],
      reason: t('LIMS 会话人工确认，等待管理员审批后供同来源后续文件复用'),
    });
    if (!submitted || !submitted.ok || !submitted.data || !submitted.data.exception) {
      showToast(gwApiErr(submitted, t('提交映射例外失败')), 'error');
      return;
    }
    var exception = submitted.data.exception;
    if (exception.status === 'OPEN' || exception.status === 'ASSIGNED') {
      var proposed = await window.api.mappingException.proposeRule({
        exception_id: exception.exception_id,
        expected_row_revision: exception.row_revision,
        field_code: field.field_code,
        scale_factor: 1,
        offset_value: 0,
        source_unit: null,
        target_unit: field.unit || null,
        resolution_note: t('由 LIMS 预览人工选择形成的待审批规则'),
      });
      if (!proposed || !proposed.ok) {
        showToast(gwApiErr(proposed, t('形成待审批规则失败')), 'error');
        return;
      }
    }
    completed++;
  }
  showToast(t('已提交 {count} 条 LIMS 映射待审批规则。', { count: completed }), 'success');
  if (window.GwExceptionDrawer) window.GwExceptionDrawer.open('UNMAPPED_TAG', null);
};
window.dgPipelineImportLims = async function () {
  var session = _dgPipelineLimsPreview;
  if (!session || !session.ok || !session.data) return;
  var declaredAt = String((document.getElementById('dgLimsDeclaredAt') || {}).value || '').trim();
  if (!declaredAt) { showToast(t('请填写来源声明时间后再导入'), 'error'); return; }
  var token = await _dgRequestToken();
  if (!token) return;
  var r = await window.api.limsImport.importFile({ file_path: session.filePath, mappings: session.mappings || _dgPipelineLimsMappingsFromForm(), source_declared_at: new Date(declaredAt).toISOString(), process_code: _dgProcess || null }, token);
  if (!r || !r.ok) { showToast(gwApiErr(r, t('LIMS 导入失败')), 'error'); return; }
  showToast(t('LIMS 导入完成：写入 {n} 条化验记录，血缘 {l} 条。', { n: r.data.inserted, l: r.data.lineageRecorded }), 'success');
  _dgPipelineLimsPreview = null;
  _dgPipelineLimsCandidates = [];
  _dgRenderPipelineTab();
};
window.dgPipelineRecognizeHandover = async function () {
  var picked = await window.api.historian.pickFile();
  if (!picked || !picked.ok || !picked.data) return;
  var r = await window.api.handoverTemplate.recognize(picked.data);
  _dgPipelineHandoverPlan = r && r.ok ? r.data : { recognized: false, errors: [gwApiErr(r, t('识别失败'))] };
  _dgRenderPipelineTab();
};
window.dgPipelinePreviewMesErp = async function () {
  var kinds = ['material_lot', 'purchase_price', 'production_output', 'settlement_price'];
  var labels = [t('原料批次'), t('采购价'), t('产量'), t('结算价')];
  var selection = window.prompt(t('请输入文件类型序号：1 原料批次；2 采购价；3 产量；4 结算价'), '1');
  var i = parseInt(selection || '', 10) - 1;
  if (i < 0 || i >= kinds.length) return;
  var picked = await window.api.mesErp.pickFile();
  if (!picked || !picked.ok || !picked.data) return;
  _dgPipelineMesErpPreview = await window.api.mesErp.previewFile(picked.data, kinds[i]);
  _dgRenderPipelineTab();
};

function _dgPipelineAlignmentPanelHtml() {
  var r = _dgPipelineAlignmentResult;
  var limsCandidates = (_dgPipelineLimsCandidates || []).map(function (row, index) {
    return '<tr><td class="mono">' + escapeHtml(row.id) + '</td><td class="mono">' + escapeHtml(row.sampled_at) + '</td><td class="mono">' + escapeHtml(row.tested_at || '-') + '</td><td class="mono">' + escapeHtml(row.sample_no || row.source_record_id || '-') + '</td><td><button class="gw-btn" ' + gwAction('dg.pipelineUseLimsCandidate', String(index)) + '>' + escapeHtml(t('填入对齐')) + '</button></td></tr>';
  }).join('');
  var resultHtml = '';
  if (r) {
    var suggestions = (r.suggestions || []).map(function (s) {
      return '<tr><td class="mono">' + escapeHtml(s.lab_result_id) + '</td><td class="mono">' + escapeHtml(s.production_batch_id) + '</td><td class="mono">' + escapeHtml(s.process_window_id) + '</td><td class="mono">' + escapeHtml(String(Math.round((s.confidence || 0) * 100))) + '%</td></tr>';
    }).join('');
    var exceptions = (r.exceptions || []).map(function (e) {
      return '<tr><td class="mono">' + escapeHtml(e.lab_result_id) + '</td><td>' + escapeHtml(e.message) + '</td><td class="mono">' + escapeHtml((e.candidate_batch_ids || []).join(', ') || '-') + '</td></tr>';
    }).join('');
    resultHtml = '<div style="margin-top:10px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('本次建议为只读会话结果；确认成批、质量等级绑定和审计仍须在批次组装中完成。')) + '</div>' +
      (suggestions ? '<div class="table-wrapper" style="margin-top:8px"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('化验结果')) + '</th><th>' + escapeHtml(t('建议生产批')) + '</th><th>' + escapeHtml(t('过程窗')) + '</th><th>' + escapeHtml(t('置信度')) + '</th></tr></thead><tbody>' + suggestions + '</tbody></table></div>' : '') +
      (exceptions ? '<div class="table-wrapper" style="margin-top:8px"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('化验结果')) + '</th><th>' + escapeHtml(t('对齐例外')) + '</th><th>' + escapeHtml(t('候选批次')) + '</th></tr></thead><tbody>' + exceptions + '</tbody></table></div>' : '');
  }
  return '<div class="data-panel" style="margin-top:12px;padding:12px 14px">' +
    '<div style="font-size:calc(13px*var(--font-scale));font-weight:600">' + escapeHtml(t('批次对齐建议')) + '</div>' +
    '<div style="margin-top:4px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('输入一条已审核化验的标识与采样时间，按当前工艺的过程窗、物料批、生产日和时滞计算只读建议；时间歧义与检修期重叠会拒绝强配。')) + '</div>' +
    '<div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap;margin-top:10px">' +
      '<label style="font-size:calc(11px*var(--font-scale))">' + escapeHtml(t('化验结果标识')) + '<input id="dgAlignLabId" class="form-input" style="display:block;min-width:170px" placeholder="LAB-001"></label>' +
      '<label style="font-size:calc(11px*var(--font-scale))">' + escapeHtml(t('采样 ISO 时间')) + '<input id="dgAlignSampledAt" class="form-input" style="display:block;min-width:210px" placeholder="2026-07-26T08:00:00"></label>' +
      '<label style="font-size:calc(11px*var(--font-scale))">' + escapeHtml(t('检测 ISO 时间（可选）')) + '<input id="dgAlignTestedAt" class="form-input" style="display:block;min-width:210px" placeholder="2026-07-26T12:00:00"></label>' +
      '<button class="gw-btn" ' + gwAction('dg.pipelineRunAlignment') + '>' + escapeHtml(t('生成只读建议')) + '</button>' +
    '</div>' +
    (limsCandidates ? '<div class="table-wrapper" style="margin-top:10px"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('LIMS 化验记录')) + '</th><th>' + escapeHtml(t('采样时间')) + '</th><th>' + escapeHtml(t('检测时间')) + '</th><th>' + escapeHtml(t('样品号/来源记录')) + '</th><th></th></tr></thead><tbody>' + limsCandidates + '</tbody></table></div><div style="margin-top:5px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('仅列出已从 LIMS_FILE_EXPORT 写入且带逐值血缘的记录；点击后只是回填表单，仍需人工触发只读批次对齐。')) + '</div>' : '<div style="margin-top:8px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('当前工艺范围没有可用于对齐的已导入 LIMS 化验记录。')) + '</div>') +
    (!_dgProcess ? '<div style="margin-top:8px;font-size:calc(11px*var(--font-scale));color:var(--warning,var(--color-legacy-d97706))">' + escapeHtml(t('请先在页面顶部选择工艺范围；批次对齐不允许跨工艺猜测。')) + '</div>' : '') + resultHtml +
  '</div>';
}

window.dgPipelineRunAlignment = async function () {
  if (!_dgProcess) { showToast(t('请先选择工艺范围'), 'error'); return; }
  var idEl = document.getElementById('dgAlignLabId');
  var sampledEl = document.getElementById('dgAlignSampledAt');
  var testedEl = document.getElementById('dgAlignTestedAt');
  var id = String(idEl ? idEl.value : '').trim();
  var sampledAt = String(sampledEl ? sampledEl.value : '').trim();
  var testedAt = String(testedEl ? testedEl.value : '').trim();
  if (!id || !sampledAt) { showToast(t('请填写化验结果标识和采样 ISO 时间'), 'error'); return; }
  var r = await window.api.batchAlignment.suggest({ process_code: _dgProcess, lab_results: [{ id: id, sampled_at: sampledAt, tested_at: testedAt || null }] });
  if (!r || !r.ok) { showToast(gwApiErr(r, t('批次对齐失败')), 'error'); return; }
  _dgPipelineAlignmentResult = r.data;
  _dgRenderPipelineTab();
};
window.dgPipelineUseLimsCandidate = function (index) {
  var row = _dgPipelineLimsCandidates[parseInt(String(index), 10)];
  if (!row) return;
  var idEl = document.getElementById('dgAlignLabId');
  var sampledEl = document.getElementById('dgAlignSampledAt');
  var testedEl = document.getElementById('dgAlignTestedAt');
  if (idEl) idEl.value = row.id || '';
  if (sampledEl) sampledEl.value = row.sampled_at || '';
  if (testedEl) testedEl.value = row.tested_at || '';
};

async function _dgRenderExceptionsTab() {
  var el = _dgContent();
  if (!el) return;
  el.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + escapeHtml(t('正在汇总例外队列…')) + '</p></div>';
  var unmapped = [], windows = [], dash = null, taskBatchReviews = [];
  try {
    var results = await Promise.all([
      window.api.historian.listUnmappedTags(), window.api.historian.listWindows(undefined, 'candidate', _dgProcess || undefined),
      window.api.dataQuality.dashboard({ processCode: _dgProcess || null }),
      window.api.batchAlignment.listTaskReviews({ process_code: _dgProcess || undefined, limit: 200 })
    ]);
    unmapped = results[0] && results[0].ok ? (results[0].data || []) : [];
    windows = results[1] && results[1].ok ? (results[1].data || []) : [];
    dash = results[2] && results[2].ok ? results[2].data : null;
    taskBatchReviews = results[3] && results[3].ok ? (results[3].data || []) : [];
  } catch (e) { /* 保留空队列和工具入口 */ }
  var qualityCount = dash && dash.anomalies ? ((dash.anomalies.critical || 0) + (dash.anomalies.major || 0)) : 0;
  var alignmentExceptions = _dgPipelineAlignmentResult ? (_dgPipelineAlignmentResult.exceptions || []) : [];
  var taskReviewRows = taskBatchReviews.map(function (review) {
    return '<tr><td class="mono">' + escapeHtml(review.task_code || String(review.task_id)) + '</td><td>' + escapeHtml(review.task_name || '') + '</td><td class="mono">' + escapeHtml(review.process_code || '') + '</td><td class="mono">' + escapeHtml((review.window_start || '') + ' ~ ' + (review.window_end || '')) + '</td><td class="mono">' + escapeHtml((review.candidate_batch_ids || []).join(', ') || '-') + '</td></tr>';
  }).join('');
  var row = function(title, count, desc, tab, button) {
    return '<div class="data-panel" style="padding:12px 14px;margin-bottom:10px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:240px"><div style="font-weight:600;font-size:calc(13px*var(--font-scale))">' + escapeHtml(title) + ' <span class="mono" style="color:' + (count ? 'var(--warning,var(--color-legacy-d97706))' : 'var(--success,var(--color-legacy-16a34a))') + '">' + escapeHtml(String(count)) + '</span></div><div style="margin-top:4px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(desc) + '</div></div><button class="gw-btn" ' + gwAction('dg.switchTab', tab) + '>' + escapeHtml(button) + '</button></div>';
  };
  el.innerHTML = _dgIntroCard({ what: t('机器无法确定的数据统一在这里等待人工处理；处理后会回到导入流水线继续推进。'), input: t('未映射位号、待确认稳态窗，以及数据质量门已识别的阻断/严重质量事件。'), output: t('不在此处创建批次或绕过质量门；每项仍使用原有受控工具处理。'), next: [{ tab: 'pipeline', label: t('返回导入流水线') }] }) +
    row(t('未映射位号'), unmapped.length, unmapped.length ? t('导入行已暂存，完成映射后可重跑，不会丢失。') : t('当前没有待补录位号。'), 'mapping', t('处理映射')) +
    row(t('待确认稳态窗'), windows.length, windows.length ? t('稳态检测已给出候选，需要人工确认或拒绝。') : t('当前没有等待确认的稳态候选。'), 'steady', t('处理稳态窗')) +
    row(t('质量事件'), qualityCount, qualityCount ? t('仅统计当前范围内的阻断与严重质量事件；详情仍以质量看板为准。') : t('当前范围内没有阻断或严重质量事件。'), 'quality', t('查看质量事件')) +
    row(t('批次对齐歧义'), alignmentExceptions.length, alignmentExceptions.length ? t('本次只读批次对齐拒绝强配的化验结果，返回流水线可查看候选批次。') : t('尚未运行批次对齐，或本次对齐没有歧义。'), 'pipeline', t('查看对齐建议')) +
    row(t('文件来源任务批次待复核'), taskBatchReviews.length, taskBatchReviews.length ? t('系统没有替操作员选择候选批次；请由数据工程人员核对时间窗和批次装配链。') : t('当前没有需要人工复核的文件来源任务批次关联。'), 'pipeline', t('查看任务批次待复核')) +
    (taskReviewRows ? '<div class="table-wrapper" style="margin-top:8px"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('任务编码')) + '</th><th>' + escapeHtml(t('任务名称')) + '</th><th>' + escapeHtml(t('工艺')) + '</th><th>' + escapeHtml(t('时间窗')) + '</th><th>' + escapeHtml(t('候选批次')) + '</th></tr></thead><tbody>' + taskReviewRows + '</tbody></table></div>' : '');
}

// ═══════════════════════════════════════════════════════════════════════════
// Tab 1：文件导入
// ═══════════════════════════════════════════════════════════════════════════

// 文件格式说明卡片（按 historian-import-service 真实解析逻辑撰写，勿编造）
function _dgFormatHelpHtml() {
  var cell = 'padding:5px 8px;border:1px solid var(--border);text-align:left;white-space:nowrap';
  var thBase = cell + ';background:var(--bg-secondary);font-weight:600';
  var box = 'flex:1;min-width:300px;border:1px solid var(--border);border-radius:8px;padding:12px;background:var(--bg-primary);text-align:left;overflow-x:auto';
  var title = 'font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:4px';
  var hint = 'font-size:calc(11px * var(--font-scale));color:var(--text-secondary);line-height:1.5;margin-bottom:8px';
  var tableStyle = 'border-collapse:collapse;font-size:calc(11px * var(--font-scale));font-variant-numeric:tabular-nums';
  return '' +
    '<div style="display:flex;gap:12px;flex-wrap:wrap;max-width:960px;margin:0 auto 16px;text-align:left">' +
      // 宽表
      '<div style="' + box + '">' +
        '<div style="' + title + '">' + escapeHtml(t('宽表（推荐）')) + '</div>' +
        '<div style="' + hint + '">' + escapeHtml(t('第一列为时间戳，其余每一列为一个位号，表头即位号名。空单元格会自动跳过。')) + '</div>' +
        '<table style="' + tableStyle + '"><thead><tr>' +
          '<th style="' + thBase + '">' + escapeHtml(t('时间')) + '</th>' +
          '<th style="' + thBase + '">TIC-1101.PV</th>' +
          '<th style="' + thBase + '">FIC-2002.PV</th>' +
        '</tr></thead><tbody>' +
          '<tr><td style="' + cell + '">2026-06-01 08:00:00</td><td style="' + cell + '">512.3</td><td style="' + cell + '">87.6</td></tr>' +
          '<tr><td style="' + cell + '">2026-06-01 08:01:00</td><td style="' + cell + '">512.1</td><td style="' + cell + '">87.8</td></tr>' +
        '</tbody></table>' +
      '</div>' +
      // 长表
      '<div style="' + box + '">' +
        '<div style="' + title + '">' + escapeHtml(t('长表')) + '</div>' +
        '<div style="' + hint + '">' + escapeHtml(t('恰好三列，依次为：时间 / 位号 / 数值。适合按位号逐行导出的历史站。')) + '</div>' +
        '<table style="' + tableStyle + '"><thead><tr>' +
          '<th style="' + thBase + '">' + escapeHtml(t('时间')) + '</th>' +
          '<th style="' + thBase + '">' + escapeHtml(t('位号')) + '</th>' +
          '<th style="' + thBase + '">' + escapeHtml(t('数值')) + '</th>' +
        '</tr></thead><tbody>' +
          '<tr><td style="' + cell + '">2026-06-01 08:00:00</td><td style="' + cell + '">TIC-1101.PV</td><td style="' + cell + '">512.3</td></tr>' +
          '<tr><td style="' + cell + '">2026-06-01 08:00:00</td><td style="' + cell + '">FIC-2002.PV</td><td style="' + cell + '">87.6</td></tr>' +
        '</tbody></table>' +
      '</div>' +
    '</div>' +
    '<ul style="max-width:960px;margin:0 auto 16px;text-align:left;padding-left:18px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
      '<li>' + escapeHtml(t('首行均视为表头；时间戳支持 2026-06-01 08:00:00、2026/6/1 8:00、2026-06-01T08:00:00 等格式（按本地时间，不做时区换算）。')) + '</li>' +
      '<li>' + escapeHtml(t('位号需先在「位号映射」页签绑定到字段字典，未绑定的位号会作为「未映射」暂存、不会丢弃，可补录映射后重跑。')) + '</li>' +
      '<li>' + escapeHtml(t('同一字段同一时刻的重复点会自动去重；整份文件按内容防重，重复导入会被拦截。')) + '</li>' +
    '</ul>';
}

async function _dgRenderImportTab() {
  var el = _dgContent();
  if (!el) return;
  el.innerHTML =
    _dgIntroCard({
      what: t('批量导入 DCS/PLC 历史时序数据，积累训练样本'),
      input: t('CSV / Excel（.csv / .xlsx），DCS 历史站导出，单文件上限 50 万行'),
      output: t('写入历史训练库 → 供 ML 模型训练、相似工况检索'),
      next: [{ label: t('去位号映射'), tab: 'mapping' }]
    }) +
    // 问题#6：把朴素的文件选择行美化为带图标的上传卡片（虚线投放区样式，更直观）
    '<div style="border:2px dashed var(--border);border-radius:12px;padding:26px 20px;text-align:center;background:var(--bg-secondary);margin-bottom:16px">' +
      '<div style="font-size:calc(38px * var(--font-scale));line-height:1;margin-bottom:10px">' + icon('download', { size: 38 }) + '</div>' +
      '<div style="font-size:calc(15px * var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:6px">' + escapeHtml(t('导入 DCS 历史数据')) + '</div>' +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);max-width:560px;margin:0 auto 14px;line-height:1.6">' +
        escapeHtml(t('支持 CSV / Excel（.csv / .xlsx，DCS 历史站导出，单文件上限 50 万行）。下方为支持的两种表格结构，选择文件后系统会自动判断，导入前可手动改正。')) +
      '</div>' +
      _dgFormatHelpHtml() +
      '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.pickFile') + ' style="padding:10px 28px;font-size:calc(13px * var(--font-scale))">' + escapeHtml(t('选择文件')) + '</button>' +
    '</div>' +
    '<div id="dgPreviewArea"></div>' +
    '<div id="dgReportArea"></div>' +
    '<div style="margin-top:18px;font-weight:600;font-size:calc(13px * var(--font-scale))">' + escapeHtml(t('文件导入回执')) + '</div>' +
    '<div id="dgBatchList" style="margin-top:8px">' + escapeHtml(t('加载中…')) + '</div>';
  _dgLoadBatches();
}

var _dgPicking = false;
window.dgPickFile = async function () {
  if (_dgPicking) return;
  _dgPicking = true;
  try {
    var r = await window.api.historian.pickFile();
    if (!r || !r.ok || !r.data) return;
    var filePath = r.data;
    var pv = await window.api.historian.previewFile(filePath);
    if (!pv.ok) { showToast(gwApiErr(pv, t('预览失败')), 'error'); return; }
    _dgPreview = { filePath: filePath, rows: pv.data.rows, inferredLayout: pv.data.inferredLayout, columnCount: pv.data.columnCount };
    _dgRenderPreview();
  } finally {
    _dgPicking = false;
  }
};

function _dgRenderPreview() {
  var area = document.getElementById('dgPreviewArea');
  if (!area || !_dgPreview) return;
  var p = _dgPreview;
  var maxCols = Math.min(p.columnCount, 8);
  var headHtml = '';
  var bodyHtml = '';
  var showRows = p.rows.slice(0, 8);
  for (var ri = 0; ri < showRows.length; ri++) {
    var cells = '';
    for (var ci = 0; ci < maxCols; ci++) {
      var v = showRows[ri][ci];
      cells += (ri === 0 ? '<th>' : '<td class="mono">') + escapeHtml(v == null ? '' : String(v).slice(0, 24)) + (ri === 0 ? '</th>' : '</td>');
    }
    if (p.columnCount > maxCols) cells += (ri === 0 ? '<th>…</th>' : '<td>…</td>');
    if (ri === 0) headHtml = '<tr>' + cells + '</tr>';
    else bodyHtml += '<tr>' + cells + '</tr>';
  }
  area.innerHTML =
    '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;margin-bottom:12px">' +
      '<div style="display:flex;gap:16px;align-items:center;margin-bottom:10px;flex-wrap:wrap">' +
        '<span style="font-weight:600;font-size:calc(12px * var(--font-scale))">' + escapeHtml(p.filePath.split(/[\\/]/).pop()) + '</span>' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('共 {n} 列', { n: p.columnCount })) + '</span>' +
        '<label style="font-size:calc(12px * var(--font-scale));display:flex;align-items:center;gap:4px">' +
          '<input type="radio" name="dgLayout" value="wide" ' + (p.inferredLayout === 'wide' ? 'checked' : '') + '> ' + escapeHtml(t('宽表（首列时间，其余列=位号）')) +
        '</label>' +
        '<label style="font-size:calc(12px * var(--font-scale));display:flex;align-items:center;gap:4px">' +
          '<input type="radio" name="dgLayout" value="long" ' + (p.inferredLayout === 'long' ? 'checked' : '') + '> ' + escapeHtml(t('长表（时间/位号/数值三列）')) +
        '</label>' +
        '<label style="font-size:calc(12px * var(--font-scale));display:flex;align-items:center;gap:4px">' + escapeHtml(t('源时区')) +
          '<select id="dgSourceTimezone" class="form-input" style="width:auto"><option value="Asia/Shanghai">Asia/Shanghai</option><option value="Asia/Tokyo">Asia/Tokyo</option><option value="UTC">UTC</option></select>' +
        '</label>' +
        '<label style="font-size:calc(12px * var(--font-scale));display:flex;align-items:center;gap:4px">' + escapeHtml(t('质量码')) +
          '<select id="dgQualityCode" class="form-input" style="width:auto"><option value="good">good</option><option value="suspect">suspect</option><option value="bad">bad</option></select>' +
        '</label>' +
        '<label style="font-size:calc(12px * var(--font-scale));display:flex;align-items:center;gap:4px"><input id="dgUnitsConfirmed" type="checkbox"> ' + escapeHtml(t('已核验源文件单位与受控映射一致')) + '</label>' +
        '<button class="gw-btn gw-btn-primary" id="dgImportBtn" ' + gwAction('dg.doImport') + '>' + escapeHtml(t('开始导入')) + '</button>' +
      '</div>' +
      '<div class="table-wrapper" style="max-height:220px;overflow:auto;border:1px solid var(--border);border-radius:8px">' +
        '<table class="gw-table w-full text-left"><thead class="sticky-head">' + headHtml + '</thead><tbody>' + bodyHtml + '</tbody></table>' +
      '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-top:6px">' + escapeHtml(t('预览前 8 行。请确认布局判断正确后再导入。')) + '</div>' +
    '</div>';
}

window.dgDoImport = async function () {
  if (!_dgPreview) return;
  var token = await _dgRequestToken();
  if (!token) return;
  var layoutEl = document.querySelector('input[name="dgLayout"]:checked');
  var layout = layoutEl ? layoutEl.value : _dgPreview.inferredLayout;
  var tzEl = document.getElementById('dgSourceTimezone');
  var qualityEl = document.getElementById('dgQualityCode');
  var unitsEl = document.getElementById('dgUnitsConfirmed');
  if (!unitsEl || !unitsEl.checked) { showToast(t('请先核验源文件单位与受控映射一致'), 'error'); return; }
  var btn = document.getElementById('dgImportBtn');
  if (btn) { btn.disabled = true; btn.textContent = t('导入中…'); }
  var operator = (typeof currentOperatorName !== 'undefined' && currentOperatorName) || '';
  var r = await window.api.historian.importFile({ filePath: _dgPreview.filePath, layout: layout, operatorName: operator, dataContract: {
    sourceSystem: 'historian_export', sourceRecord: _dgPreview.filePath,
    sourceTimezone: tzEl ? tzEl.value : '', qualityCode: qualityEl ? qualityEl.value : '', unitsConfirmed: true
  } }, token);
  if (btn) { btn.disabled = false; btn.textContent = t('开始导入'); }
  if (!r.ok) { showToast(gwApiErr(r, t('导入失败')), 'error'); return; }
  var rep = r.data;
  _dgPreview = null;
  var area = document.getElementById('dgPreviewArea');
  if (area) area.innerHTML = '';
  _dgRenderReport(rep);
  _dgLoadBatches();
  showToast(t('导入完成：入库 {n} 个样本点', { n: rep.insertedSamples }), 'success');
};

function _dgRenderReport(rep) {
  var area = document.getElementById('dgReportArea');
  if (!area) return;
  var unmappedHtml = '';
  if (rep.unmappedTags.length > 0) {
    var tags = rep.unmappedTags.slice(0, 30).map(function (u) {
      return '<span class="gw-tag tag-draft" style="margin:2px">' + escapeHtml(u.tag) + ' ×' + u.count + '</span>';
    }).join('');
    unmappedHtml =
      '<div style="margin-top:8px;padding:8px;background:var(--bg-secondary);border-radius:4px">' +
        '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--warning,var(--color-legacy-d97706))">' +
          escapeHtml(t('未映射位号 {n} 个（行已暂存，不丢弃）', { n: rep.unmappedTags.length })) + '</div>' +
        '<div style="margin-top:4px">' + tags + (rep.unmappedTags.length > 30 ? ' …' : '') + '</div>' +
        '<button class="gw-btn" style="margin-top:6px" ' + gwAction('dg.switchTab', 'mapping') + '>' + escapeHtml(t('去补录映射')) + '</button>' +
        '<button class="gw-btn" style="margin-top:6px;margin-left:6px" ' + gwAction('dg.reprocessUnmapped', rep.batchId) + '>' + escapeHtml(t('仅重跑映射（补录后）')) + '</button>' +
      '</div>';
  }
  var badHtml = '';
  if (rep.badRows > 0) {
    badHtml =
      '<div style="margin-top:8px;font-size:calc(11px * var(--font-scale));color:var(--danger,var(--color-legacy-dc2626))">' +
        escapeHtml(t('解析失败 {n} 行（时间戳/数值无法识别）：', { n: rep.badRows })) +
        '<div class="mono" style="margin-top:2px;color:var(--text-secondary)">' + rep.badRowExamples.slice(0, 5).map(function (s) { return escapeHtml(s); }).join('<br>') + '</div>' +
      '</div>';
  }
  area.innerHTML =
    '<div style="border:1px solid var(--success,var(--color-legacy-16a34a));border-radius:6px;padding:12px;margin-bottom:12px">' +
      '<div style="font-weight:600;font-size:calc(13px * var(--font-scale));color:var(--success,var(--color-legacy-16a34a))">' + escapeHtml(t('导入完成（批次 #{id}）', { id: rep.batchId })) + '</div>' +
      '<div style="display:flex;gap:18px;margin-top:8px;font-size:calc(12px * var(--font-scale));flex-wrap:wrap">' +
        '<span>' + escapeHtml(t('数据行')) + ': <strong class="mono">' + escapeHtml(rep.totalDataRows) + '</strong></span>' +
        '<span>' + escapeHtml(t('入库样本点')) + ': <strong class="mono">' + escapeHtml(rep.insertedSamples) + '</strong></span>' +
        '<span>' + escapeHtml(t('重复跳过')) + ': <strong class="mono">' + escapeHtml(rep.duplicateSamples) + '</strong></span>' +
        '<span>' + escapeHtml(t('时间范围')) + ': <span class="mono">' + escapeHtml((rep.timeFrom || '-') + ' ~ ' + (rep.timeTo || '-')) + '</span></span>' +
        // P2-02：数据质量评分（映射覆盖率 × 行有效率），颜色随分高低
        (function () {
          var q = typeof rep.qualityScore === 'number' ? rep.qualityScore : null;
          if (q == null) return '';
          var col = q >= 0.9 ? 'var(--success,var(--color-legacy-16a34a))' : (q >= 0.7 ? 'var(--warning,var(--color-legacy-d97706))' : 'var(--danger,var(--color-legacy-dc2626))');
          var bd = rep.qualityBreakdown || {};
          var tip = t('映射覆盖率') + ' ' + Math.round((bd.mappingCoverage != null ? bd.mappingCoverage : 0) * 100) + '% × ' +
                    t('行有效率') + ' ' + Math.round((bd.rowValidity != null ? bd.rowValidity : 0) * 100) + '%';
          return '<span title="' + escapeHtml(tip) + '">' + escapeHtml(t('数据质量分')) + ': <strong class="mono" style="color:' + col + '">' + Math.round(q * 100) + '%</strong></span>';
        })() +
      '</div>' +
      unmappedHtml + badHtml +
    '</div>';
}

window.dgReprocessUnmapped = async function (batchId) {
  var token = await _dgRequestToken();
  if (!token) return;
  var r = await window.api.historian.reprocessUnmapped(batchId || undefined, token);
  if (!r.ok) { showToast(gwApiErr(r, t('重跑失败')), 'error'); return; }
  showToast(t('重跑映射完成：匹配 {m} 行，入库 {i} 个样本点，剩余未映射 {r} 行', { m: r.data.matched, i: r.data.inserted, r: r.data.remaining }), 'success');
  _dgLoadBatches();
};

async function _dgLoadBatches() {
  var el = document.getElementById('dgBatchList');
  if (!el) return;
  var r = await window.api.historian.listBatches();
  if (!r.ok) { el.innerHTML = '<span style="color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(gwApiErr(r, t('加载失败'))) + '</span>'; return; }
  var batches = r.data || [];
  if (batches.length === 0) {
    el.innerHTML = '<div style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale));padding:12px 0">' + escapeHtml(t('暂无文件导入回执。点击上方「选择文件」导入第一份 DCS 历史导出文件。')) + '</div>';
    return;
  }
  var rows = batches.map(function (b) {
    return '<tr>' +
      '<td class="mono">#' + escapeHtml(b.batch_id) + '</td>' +
      '<td>' + escapeHtml(b.file_name) + '</td>' +
      '<td class="mono-num">' + escapeHtml(b.sample_count) + '</td>' +
      '<td class="mono-num">' + escapeHtml(b.unmapped_count) + '</td>' +
      '<td class="mono" style="font-size:calc(11px * var(--font-scale))">' + escapeHtml((b.time_from || '-') + '<br>~ ' + (b.time_to || '-')).replace('&lt;br&gt;', '<br>') + '</td>' +
      '<td><span class="gw-tag ' + (b.status === 'processed' ? 'tag-done' : 'tag-draft') + '">' + escapeHtml(b.status === 'processed' ? t('已识别稳态') : t('已导入')) + '</span></td>' +
      '<td style="white-space:nowrap">' +
        '<button class="gw-btn" ' + gwAction('dg.gotoSteady', b.batch_id) + '>' + escapeHtml(t('识别稳态窗')) + '</button> ' +
        (b.unmapped_count > 0 ? '<button class="gw-btn" ' + gwAction('dg.reprocessUnmapped', b.batch_id) + '>' + escapeHtml(t('重跑映射')) + '</button> ' : '') +
        '<button class="gw-btn" ' + gwAction('dg.deleteBatch', b.batch_id) + ' style="color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(t('删除')) + '</button>' +
      '</td>' +
    '</tr>';
  }).join('');
  el.innerHTML =
    '<div class="table-wrapper" style="border:1px solid var(--border);border-radius:8px"><table class="gw-table w-full text-left">' +
      '<thead class="sticky-head"><tr>' +
        '<th>' + escapeHtml(t('批次')) + '</th><th>' + escapeHtml(t('文件名')) + '</th>' +
        '<th class="col-num">' + escapeHtml(t('样本点')) + '</th><th class="col-num">' + escapeHtml(t('未映射行')) + '</th>' +
        '<th>' + escapeHtml(t('时间范围')) + '</th><th>' + escapeHtml(t('状态')) + '</th><th>' + escapeHtml(t('操作')) + '</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>';
}

window.dgGotoSteady = function (batchId) {
  _dgActiveTab = 'steady';
  window._dgSteadyBatchId = batchId;
  renderDataGateway();
};

window.dgDeleteBatch = function (batchId) {
  showConfirmModal(
    t('将级联删除批次 #{id} 的全部样本点与未映射暂存行（已确认的稳态窗记录保留）。此操作不可恢复，确定删除？', { id: batchId }),
    async function () {
      var token = await _dgRequestToken();
      if (!token) return;
      var r = await window.api.historian.deleteBatch(batchId, token);
      if (!r.ok) { showToast(gwApiErr(r, t('删除失败')), 'error'); return; }
      showToast(t('批次已删除（清除 {n} 个样本点）', { n: r.data.deletedSamples }), 'success');
      _dgLoadBatches();
    },
    true
  );
};

// ═══════════════════════════════════════════════════════════════════════════
// Tab 2：位号映射
// ═══════════════════════════════════════════════════════════════════════════

// container 可选：V6.1 P2 原地步骤面板（GwPipelineShell）把本函数挂到面板容器而非整页 Tab 区域，
// 内部各子渲染仍按固定 ID（dgMappingList 等）操作，容器切换不影响其行为。
async function _dgRenderMappingTab(container) {
  var el = container || _dgContent();
  if (!el) return;
  // 字段字典（下拉）
  var fr = await window.api.dict.listFields(undefined, _dgProcess || undefined);
  _dgDictFields = (fr && fr.ok && fr.data) ? fr.data : [];
  var fieldOpts = '<option value="">' + escapeHtml(t('— 选择绑定字段 —')) + '</option>' +
    _dgDictFields.map(function (f) {
      return '<option value="' + escapeHtml(f.field_code) + '">' + escapeHtml(f.field_name + ' (' + f.field_code + ')' + (f.unit ? ' · ' + f.unit : '')) + '</option>';
    }).join('');
  // 未映射位号（来自已导入但尚未绑定的暂存行）供快速下拉选择，免逐字手敲
  var unmappedTags = [];
  try {
    var ur = await window.api.historian.listUnmappedTags();
    unmappedTags = (ur && ur.ok && ur.data) ? ur.data : [];
  } catch (e) { unmappedTags = []; }
  var tagDataList = unmappedTags.length
    ? '<datalist id="dgUnmappedTagList">' + unmappedTags.map(function (u) {
        return '<option value="' + escapeHtml(u.tag_name) + '">' + escapeHtml(t('已导入 ') + u.count + t(' 行未映射')) + '</option>';
      }).join('') + '</datalist>'
    : '';
  el.innerHTML =
    _dgIntroCard({
      what: t('把 DCS 位号与字段字典绑定，让导入数据落到正确字段'),
      input: t('文件导入回执（含位号列）+ 字段字典（已配置工艺图谱后自动填充）'),
      output: t('位号→字段映射关系 → 解锁历史数据进入 ML 特征矩阵'),
      next: [{ label: t('去数据浏览'), tab: 'browse' }]
    }) +
    '<div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;flex-wrap:wrap">' +
      '<input id="dgMapTag" class="gw-input" list="dgUnmappedTagList" placeholder="' + escapeHtml(unmappedTags.length ? t('选择/输入 DCS 位号（下拉为待映射位号）') : t('DCS 位号，如 TIC-1101.PV')) + '" style="width:240px" ' + gwAction.on('focus', 'dg.selectText') + ' ' +
        'title="' + escapeHtml(t('与导入文件表头/位号列中的文字逐字一致（区分大小写与符号）；下拉列出已导入但未映射的位号')) + '">' + tagDataList +
      '<select id="dgMapField" class="gw-select" style="width:280px" ' + gwAction.on('change', 'dg.locateMappingRow') + ' title="' + escapeHtml(t('该位号入库后归属的字段字典编码')) + '">' + fieldOpts + '</select>' +
      '<input id="dgMapScale" class="gw-input mono" placeholder="×1" style="width:80px" ' + gwAction.on('focus', 'dg.selectText') + ' ' +
        'title="' + escapeHtml(t('线性变换倍率：真实工程值 = 原始值 × 倍率 + 偏置。单位一致时填 1（默认）')) + '">' +
      '<input id="dgMapOffset" class="gw-input mono" placeholder="+0" style="width:80px" ' + gwAction.on('focus', 'dg.selectText') + ' ' +
        'title="' + escapeHtml(t('线性变换偏置：真实工程值 = 原始值 × 倍率 + 偏置。无需平移时填 0（默认）')) + '">' +
      '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.saveMapping') + '>' + escapeHtml(t('保存映射')) + '</button>' +
      '<button class="gw-btn" ' + gwAction('dg.importMappingCsv') + ' title="' + escapeHtml(t('上传 CSV 一次性建立大量映射，免去逐条手填')) + '">' + escapeHtml(t('CSV 批量导入')) + '</button>' +
    '</div>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:6px;line-height:1.6;background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;padding:8px 10px">' +
      '<div><strong>' + escapeHtml(t('倍率 / 偏置（scale / offset）')) + '</strong>：' +
        escapeHtml(t('用于把 DCS 原始值线性换算为入库的真实工程值，公式 入库值 = 原始值 × 倍率 + 偏置。单位与量纲一致时倍率填 1、偏置填 0（默认即可，留空等同默认）。')) + '</div>' +
      '<div style="margin-top:4px">' + escapeHtml(t('示例：原始 0–100% 开度换算为 0–1 → 倍率 0.01、偏置 0；摄氏度换算为开尔文 → 倍率 1、偏置 273.15。')) + '</div>' +
      '<div style="margin-top:4px">' + escapeHtml(t('位号很多时，建议用「CSV 批量导入」：每行 tag_name, field_code[, scale_factor, offset_value]，首行可为表头，一次性导入全部映射。')) + '</div>' +
    '</div>' +
    _dgMappingTemplatePanel() +
    '<div id="dgMappingList">' + escapeHtml(t('加载中…')) + '</div>';
  _dgLoadMappings();
  _dgLoadMappingTemplates();
}

function _dgMappingTemplatePanel() {
  return '<div class="gw-card" style="padding:12px;margin-bottom:12px;border-radius:8px">' +
    '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">' +
      '<div style="font-weight:700">' + escapeHtml(t('导入映射模板记忆')) + '</div>' +
      '<span class="gw-tag tag-calling">' + escapeHtml(t('按表头签名自动命中')) + '</span>' +
      '<span style="flex:1"></span>' +
      '<button class="gw-btn" ' + gwAction('dg.checkMappingTemplate') + '>' + icon('search', { size: 13 }) + ' ' + escapeHtml(t('检查命中')) + '</button>' +
      '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.saveMappingTemplate') + '>' + icon('save', { size: 13 }) + ' ' + escapeHtml(t('保存为模板')) + '</button>' +
    '</div>' +
    '<textarea id="dgTemplateHeaders" class="gw-input" style="width:100%;min-height:64px;font-family:monospace" placeholder="' + escapeHtml(t('粘贴 DCS 文件表头，逗号分隔或一行一个；系统会规范化后计算签名')) + '">' + escapeHtml(_dgTemplateHeaders) + '</textarea>' +
    '<div id="dgTemplateHit" style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-top:8px"></div>' +
    '<div id="dgTemplateList" style="margin-top:10px"></div>' +
  '</div>';
}

function _dgTemplateHeadersArray() {
  var el = document.getElementById('dgTemplateHeaders');
  _dgTemplateHeaders = el ? el.value : _dgTemplateHeaders;
  return _dgTemplateHeaders.split(/,|\n|\r/).map(function(s) { return s.trim(); }).filter(Boolean);
}

function _dgCurrentMappingForTemplate(headers) {
  var mapByTag = {};
  (window._dgMappingCache || []).forEach(function(m) { mapByTag[m.tag_name] = m; });
  return headers.map(function(h) {
    var m = mapByTag[h];
    return m ? { source_header: h, field_code: m.field_code, unit: null } : null;
  }).filter(Boolean);
}

async function _dgComputeTemplateSig(headers) {
  var r = await window.api.historian.computeHeaderSig(headers);
  if (!r || !r.ok) throw new Error(gwApiErr(r, t('表头签名计算失败')));
  return r.data.header_sig;
}

window.dgCheckMappingTemplate = async function() {
  var headers = _dgTemplateHeadersArray();
  if (!headers.length) { showToast(t('请先粘贴表头'), 'error'); return; }
  try {
    var sig = await _dgComputeTemplateSig(headers);
    var r = await window.api.historian.matchTemplate(sig, _dgProcess || null);
    var tpl = r && r.ok ? r.data : null;
    var hitEl = document.getElementById('dgTemplateHit');
    if (!hitEl) return;
    if (!tpl) {
      hitEl.innerHTML = '<span class="gw-tag tag-warning">' + escapeHtml(t('未命中模板')) + '</span> <span class="mono">' + escapeHtml(sig.slice(0, 12)) + '</span>';
      return;
    }
    var mapping = [];
    try { mapping = JSON.parse(tpl.mapping_json || '[]'); } catch (e) { mapping = []; }
    hitEl.innerHTML = '<span class="gw-tag tag-success">' + escapeHtml(t('已套用模板')) + ' ' + escapeHtml(tpl.template_name) + '</span> ' +
      '<span class="mono">' + escapeHtml(sig.slice(0, 12)) + '</span> ' +
      '<span style="color:var(--text-muted)">' + escapeHtml(t('可按模板补齐映射：{n} 项', { n: mapping.length })) + '</span>';
  } catch (e) {
    showToast(gwApiErr(e, t('模板检查失败')), 'error');
  }
};

window.dgSaveMappingTemplate = async function() {
  var headers = _dgTemplateHeadersArray();
  if (!headers.length) { showToast(t('请先粘贴表头'), 'error'); return; }
  var mapping = _dgCurrentMappingForTemplate(headers);
  if (!mapping.length) { showToast(t('当前表头没有命中已保存位号映射，无法保存模板'), 'error'); return; }
  var name = prompt(t('模板名称'), t('DCS 映射模板'));
  if (!name) return;
  var token = await _dgRequestToken();
  if (!token) return;
  try {
    var sig = await _dgComputeTemplateSig(headers);
    var r = await window.api.historian.saveMappingTemplate({
      template_name: name,
      header_sig: sig,
      mapping: mapping,
      process_code: _dgProcess || null,
      source_hint: headers.slice(0, 5).join(', ')
    }, token);
    if (!r || !r.ok) { showToast(gwApiErr(r, t('模板保存失败')), 'error'); return; }
    showToast(t('映射模板已保存'), 'success');
    _dgLoadMappingTemplates();
  } catch (e) {
    showToast(gwApiErr(e, t('模板保存失败')), 'error');
  }
};

async function _dgLoadMappingTemplates() {
  var el = document.getElementById('dgTemplateList');
  if (!el) return;
  var r = await window.api.historian.listMappingTemplates();
  if (!r || !r.ok) { el.innerHTML = '<span style="color:var(--danger)">' + escapeHtml(gwApiErr(r, t('模板加载失败'))) + '</span>'; return; }
  var rows = r.data || [];
  if (!rows.length) { el.innerHTML = '<span style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('暂无映射模板')) + '</span>'; return; }
  el.innerHTML = '<div class="table-wrapper" style="max-height:180px;overflow:auto"><table class="gw-table w-full text-left"><thead><tr>' +
    '<th>' + t('模板') + '</th><th>' + t('工艺') + '</th><th>' + t('签名') + '</th><th>' + t('状态') + '</th><th>' + t('操作') + '</th></tr></thead><tbody>' +
    rows.map(function(row) {
      return '<tr><td>' + escapeHtml(row.template_name) + '</td><td class="mono">' + escapeHtml(row.process_code || t('通用')) + '</td>' +
        '<td class="mono">' + escapeHtml(String(row.header_sig || '').slice(0, 12)) + '</td>' +
        '<td>' + (row.enabled ? '<span class="gw-tag tag-success">' + t('启用') + '</span>' : '<span class="gw-tag">' + t('停用') + '</span>') + '</td>' +
        '<td>' + (row.enabled ? '<button class="gw-btn" ' + gwAction('dg.disableMappingTemplate', row.template_id) + '>' + t('停用') + '</button>' : '-') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
}

window.dgDisableMappingTemplate = async function(id) {
  var token = await _dgRequestToken();
  if (!token) return;
  var r = await window.api.historian.deleteMappingTemplate(parseInt(String(id), 10), token);
  if (!r || !r.ok) { showToast(gwApiErr(r, t('模板停用失败')), 'error'); return; }
  showToast(t('模板已停用'), 'success');
  _dgLoadMappingTemplates();
};

async function _dgLoadMappings() {
  var el = document.getElementById('dgMappingList');
  if (!el) return;
  var r = await window.api.historian.listMappings();
  if (!r.ok) { el.innerHTML = escapeHtml(gwApiErr(r, t('加载失败'))); return; }
  var maps = r.data || [];
  window._dgMappingCache = maps;
  _dgRenderMappingList(el, maps);
}

window._dgRenderMappingList = function _dgRenderMappingList(el, maps) {
  if (!el) el = document.getElementById('dgMappingList');
  if (!el) return;
  if (!maps) maps = window._dgMappingCache || [];
  if (maps.length === 0) {
    el.innerHTML = '<div style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale));padding:12px 0">' + escapeHtml(t('暂无位号映射。请先添加映射（DCS 位号 → 字段字典编码），导入文件时位号才能落到对应字段。')) + '</div>';
    return;
  }
  var totalPages = Math.max(1, Math.ceil(maps.length / _DG_MAP_PAGE_SIZE));
  if (_dgMapPage > totalPages) _dgMapPage = totalPages;
  var pageItems = maps.slice((_dgMapPage - 1) * _DG_MAP_PAGE_SIZE, _dgMapPage * _DG_MAP_PAGE_SIZE);
  var dictByCode = {};
  _dgDictFields.forEach(function (f) { dictByCode[f.field_code] = f; });
  var rows = pageItems.map(function (m) {
    var fd = dictByCode[m.field_code];
    return '<tr data-fieldcode="' + escapeHtml(m.field_code) + '">' +
      '<td class="mono">' + escapeHtml(m.tag_name) + '</td>' +
      '<td>' + escapeHtml(fd ? fd.field_name : '') + ' <span class="mono" style="color:var(--text-secondary)">' + escapeHtml(m.field_code) + '</span></td>' +
      '<td class="mono-num">' + escapeHtml(m.scale_factor) + ' / ' + escapeHtml(m.offset_value) + '</td>' +
      '<td><span class="gw-tag ' + (m.enabled ? 'tag-done' : 'tag-draft') + '">' + escapeHtml(m.enabled ? t('启用') : t('禁用')) + '</span></td>' +
      '<td style="white-space:nowrap">' +
        '<button class="gw-btn" ' + gwAction('dg.toggleMapping', m.id) + '>' + escapeHtml(m.enabled ? t('禁用') : t('启用')) + '</button> ' +
        '<button class="gw-btn" ' + gwAction('dg.deleteMapping', m.id) + ' style="color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(t('删除')) + '</button>' +
      '</td>' +
    '</tr>';
  }).join('');
  var pagination = maps.length > _DG_MAP_PAGE_SIZE
    ? '<div class="pagination p-3 border-t" style="display:flex;justify-content:flex-end;align-items:center;gap:8px">' +
        '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('第 {p} / {n} 页，共 {total} 条', { p: _dgMapPage, n: totalPages, total: maps.length }) + '</span>' +
        '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_dgMapPage <= 1 ? 'disabled' : gwAction('dg.mapPageDelta', -1)) + '>' + t('上一页') + '</button>' +
        '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_dgMapPage >= totalPages ? 'disabled' : gwAction('dg.mapPageDelta', 1)) + '>' + t('下一页') + '</button>' +
      '</div>'
    : '';
  el.innerHTML =
    // max-height + overflow 让 .table-wrapper 成为限高滚动容器，sticky-head 才能真正吸顶（否则容器随内容长高、永不滚动）
    '<div class="table-wrapper" style="border:1px solid var(--border);border-radius:8px;max-height:52vh;overflow:auto"><table class="gw-table w-full text-left">' +
      '<thead class="sticky-head"><tr>' +
        '<th>' + escapeHtml(t('DCS 位号')) + '</th><th>' + escapeHtml(t('绑定字段')) + '</th>' +
        '<th class="col-num" title="' + escapeHtml(t('线性变换：入库值 = 原始值 × 倍率 + 偏置')) + '">' + escapeHtml(t('倍率 / 偏置')) + '</th><th>' + escapeHtml(t('状态')) + '</th><th>' + escapeHtml(t('操作')) + '</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>' + pagination;
};

// 二.1：在绑定字段下拉选中后，若该字段已有映射，自动翻到所在页并滚动定位+高亮对应行
window._dgLocateMappingRow = function (fieldCode) {
  if (!fieldCode) return;
  var maps = window._dgMappingCache || [];
  var idx = -1;
  for (var i = 0; i < maps.length; i++) { if (maps[i].field_code === fieldCode) { idx = i; break; } }
  if (idx < 0) return; // 该字段尚未映射，无行可定位
  var targetPage = Math.floor(idx / _DG_MAP_PAGE_SIZE) + 1;
  if (targetPage !== _dgMapPage) { _dgMapPage = targetPage; window._dgRenderMappingList(null, null); }
  // 等本次渲染落定后再定位
  setTimeout(function () {
    var listEl = document.getElementById('dgMappingList');
    if (!listEl) return;
    var row = listEl.querySelector('tr[data-fieldcode="' + (window.CSS && CSS.escape ? CSS.escape(fieldCode) : fieldCode) + '"]');
    if (!row) return;
    try { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { row.scrollIntoView(); }
    var prev = row.style.background;
    row.style.transition = 'background .3s';
    row.style.background = 'var(--accent-translucent, rgba(59,130,246,0.22))';
    setTimeout(function () { row.style.background = prev || ''; }, 1500);
  }, 30);
};

window.dgSaveMapping = async function () {
  var tag = (document.getElementById('dgMapTag') || {}).value || '';
  var fieldCode = (document.getElementById('dgMapField') || {}).value || '';
  if (!tag.trim() || !fieldCode) { showToast(t('请填写位号并选择绑定字段'), 'error'); return; }
  var scaleRaw = (document.getElementById('dgMapScale') || {}).value || '';
  var offsetRaw = (document.getElementById('dgMapOffset') || {}).value || '';
  var token = await _dgRequestToken();
  if (!token) return;
  var r = await window.api.historian.upsertMapping({
    tag_name: tag.trim(),
    field_code: fieldCode,
    scale_factor: scaleRaw !== '' ? parseFloat(scaleRaw) : 1,
    offset_value: offsetRaw !== '' ? parseFloat(offsetRaw) : 0,
  }, token);
  if (!r.ok) { showToast(gwApiErr(r, t('保存失败')), 'error'); return; }
  showToast(t('映射已保存'), 'success');
  var tagEl = document.getElementById('dgMapTag');
  if (tagEl) tagEl.value = '';
  _dgMapPage = 1;
  _dgLoadMappings();
  if (window.GwPipelineShell) window.GwPipelineShell.notifyMutation();
};

window.dgToggleMapping = async function (id) {
  var maps = window._dgMappingCache || [];
  var m = null;
  for (var i = 0; i < maps.length; i++) { if (maps[i].id === id) { m = maps[i]; break; } }
  if (!m) return;
  var token = await _dgRequestToken();
  if (!token) return;
  var r = await window.api.historian.upsertMapping({
    tag_name: m.tag_name, field_code: m.field_code,
    scale_factor: m.scale_factor, offset_value: m.offset_value,
    enabled: m.enabled ? 0 : 1,
  }, token);
  if (!r.ok) { showToast(gwApiErr(r, t('操作失败')), 'error'); return; }
  _dgLoadMappings();
  if (window.GwPipelineShell) window.GwPipelineShell.notifyMutation();
};

window.dgDeleteMapping = function (id) {
  showConfirmModal(t('删除后该位号的后续导入将进入未映射暂存。确定删除该映射？'), async function () {
    var token = await _dgRequestToken();
    if (!token) return;
    var r = await window.api.historian.deleteMapping(id, token);
    if (!r.ok) { showToast(gwApiErr(r, t('删除失败')), 'error'); return; }
    showToast(t('映射已删除'), 'success');
    _dgMapPage = 1;
    _dgLoadMappings();
    if (window.GwPipelineShell) window.GwPipelineShell.notifyMutation();
  }, true);
};

window.dgImportMappingCsv = async function () {
  var pick = await window.api.historian.pickMappingCsv();
  if (!pick || !pick.ok || !pick.data) return;
  var token = await _dgRequestToken();
  if (!token) return;
  var r = await window.api.historian.importMappingsCsv(pick.data, token);
  if (!r.ok) { showToast(gwApiErr(r, t('导入失败')), 'error'); return; }
  var msg = t('批量导入完成：成功 {n} 条', { n: r.data.imported });
  if (r.data.errors.length > 0) msg += t('，失败 {n} 条', { n: r.data.errors.length });
  showToast(msg, r.data.errors.length > 0 ? 'info' : 'success');
  if (r.data.errors.length > 0) console.warn('[映射CSV导入] 失败明细:', r.data.errors);
  _dgMapPage = 1;
  _dgLoadMappings();
  if (window.GwPipelineShell) window.GwPipelineShell.notifyMutation();
};

// ═══════════════════════════════════════════════════════════════════════════
// Tab 3：稳态样本
// ═══════════════════════════════════════════════════════════════════════════

// container 可选：见 _dgRenderMappingTab 顶部注释，原地稳态面板复用同一实现。
async function _dgRenderSteadyTab(container) {
  var el = container || _dgContent();
  if (!el) return;
  // 批次下拉
  var br = await window.api.historian.listBatches();
  var batches = (br && br.ok && br.data) ? br.data : [];
  var pre = window._dgSteadyBatchId || (batches.length > 0 ? batches[0].batch_id : null);
  var batchOpts = batches.map(function (b) {
    return '<option value="' + escapeHtml(b.batch_id) + '" ' + (b.batch_id === pre ? 'selected' : '') + '>#' + escapeHtml(b.batch_id) + ' · ' + escapeHtml(b.file_name) + ' (' + escapeHtml(b.sample_count) + ')</option>';
  }).join('');
  // 参数（读 app_settings 持久值）
  var sr = await window.api.settingsControl.listPreferences();
  var st = gwUnwrap(sr, {}) || {};
  var winH = st.steady_window_hours || '2';
  var stepM = st.steady_step_minutes || '30';
  var slopeT = st.steady_slope_tol || '0.5';
  var stdT = st.steady_std_tol || '1.0';

  el.innerHTML =
    _dgIntroCard({
      what: t('从历史时序中自动识别「稳态运行窗口」，提取高质量训练样本'),
      input: t('已导入并绑定的历史批次（建议 ≥1000 行）'),
      output: t('稳态窗口 → 写入历史训练库 → ML 训练样本质量大幅提升'),
      next: [{ label: t('去文件导入'), tab: 'import' }]
    }) +
    '<div class="data-panel" style="margin-bottom:12px">' +
      '<div class="data-panel-head"><span class="data-panel-title">' + icon('shield', { size: 14 }) + escapeHtml(t('数据去向与保密边界')) + '</span></div>' +
      '<div class="data-panel-body" style="display:grid;gap:8px;font-size:calc(11px * var(--font-scale));line-height:1.65;color:var(--text-secondary)">' +
        '<div><strong style="color:var(--text-primary)">' + escapeHtml(t('确认为训练样本')) + '：</strong>' +
          escapeHtml(t('原始样本行只写入本地 ML 数据池，不直接加入外部大模型提示；之后仅通过本地预测、SHAP、OOD 等摘要间接参与任务分析。')) + '</div>' +
        '<div><strong style="color:var(--text-primary)">' + escapeHtml(t('生成分析任务')) + '：</strong>' +
          escapeHtml(t('窗口统计值写入任务六层数据；提交分析时按当前路由和脱敏策略调用模型，本地模型可用原始字段，云端模型只接收允许外发的脱敏上下文。')) + '</div>' +
      '</div>' +
    '</div>' +
    '<div style="display:flex;gap:10px;align-items:flex-end;margin-bottom:12px;flex-wrap:wrap">' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(t('批次')) + '</label>' +
        // V6.7 J23：换批次要**立刻**换列表。原先这个下拉只在点「识别稳态窗」时才被读，
        // 于是导入任何新回执后，默认选中的是最新那份（往往是刚导的化验或交接文件、零稳态窗），
        // 已识别出来的候选窗就此从界面上消失；用户回头选回原批次，列表**还是空的**，
        // 只能重新识别一次（而重新识别会作废旧候选窗、重建新 ID）。
        '<select id="dgSteadyBatch" class="gw-select" style="min-width:260px" ' + gwAction.on('change', 'dg.setSteadyBatch') + '>' + (batchOpts || '<option value="">' + escapeHtml(t('暂无批次')) + '</option>') + '</select></div>' +
      _dgParamInput('dgWinHours', t('窗长(小时)'), winH) +
      _dgParamInput('dgStepMins', t('步进(分钟)'), stepM) +
      _dgParamInput('dgSlopeTol', t('斜率容差(×MAD/h)'), slopeT) +
      _dgParamInput('dgStdTol', t('波动容差(×MAD)'), stdT) +
      '<button class="gw-btn gw-btn-primary" id="dgDetectBtn" ' + gwAction('dg.detectWindows') + '>' + escapeHtml(t('识别稳态窗')) + '</button>' +
    '</div>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:10px">' +
      escapeHtml(t('判据：所有关键字段（字典管理中勾选「参与稳态判定」）窗内 |斜率| ≤ 容差×MAD 且标准差 ≤ 容差×MAD（MAD=全批次中位绝对偏差，量纲无关）。相邻稳态窗自动合并。')) +
    '</div>' +
    // 二.4：未识别出稳态窗候选前，三个操作按钮 + 全选默认锁定（_dgLoadWindows 按候选数解锁）
    '<div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap">' +
      '<label style="font-size:calc(12px * var(--font-scale))"><input type="checkbox" id="dgSelectAllWin" ' + gwAction('dg.toggleAllWindows') + ' disabled> ' + escapeHtml(t('全选')) + '</label>' +
      '<button class="gw-btn" id="dgConfirmMlBtn" ' + gwAction('dg.confirmSelected', 'ml_pool') + ' disabled>' + escapeHtml(t('确认为训练样本')) + '</button>' +
      '<button class="gw-btn" id="dgConfirmTaskBtn" ' + gwAction('dg.confirmSelected', 'task') + ' disabled>' + escapeHtml(t('生成分析任务')) + '</button>' +
      '<button class="gw-btn" id="dgConfirmFileTaskBtn" ' + gwAction('dg.confirmSelected', 'file_task') + ' disabled title="' + escapeHtml(t('文件来源证据待核验，不作为生产准入证据')) + '">' + escapeHtml(t('按文件来源窗建任务')) + '</button>' +
      '<button class="gw-btn" id="dgRejectBtn" ' + gwAction('dg.rejectSelected') + ' style="color:var(--danger,var(--color-legacy-dc2626))" disabled>' + escapeHtml(t('拒绝')) + '</button>' +
    '</div>' +
    '<div id="dgWindowList">' + escapeHtml(t('加载中…')) + '</div>';
  _dgLoadWindows();
}

/** field_code → 中文名（字典缓存未命中时原样返回，绝不显示空白）。 */
function _dgFieldLabel(fieldCode) {
  var hit = (_dgDictFields || []).find(function (f) { return f.field_code === fieldCode; });
  return (hit && hit.field_name) || fieldCode;
}

function _dgParamInput(id, label, val) {
  return '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(label) + '</label>' +
    '<input id="' + id + '" class="gw-input mono" value="' + escapeHtml(String(val)) + '" style="width:110px" ' + gwAction.on('focus', 'dg.selectText') + '></div>';
}

window.dgDetectWindows = async function () {
  var batchId = parseInt((document.getElementById('dgSteadyBatch') || {}).value || '0', 10);
  if (!batchId) { showToast(t('请先选择批次'), 'error'); return; }
  var opts = {
    windowHours: parseFloat((document.getElementById('dgWinHours') || {}).value || '2'),
    stepMinutes: parseFloat((document.getElementById('dgStepMins') || {}).value || '30'),
    slopeTol: parseFloat((document.getElementById('dgSlopeTol') || {}).value || '0.5'),
    stdTol: parseFloat((document.getElementById('dgStdTol') || {}).value || '1.0'),
  };
  if (!(opts.windowHours > 0) || !(opts.stepMinutes > 0)) { showToast(t('窗长/步进必须大于 0'), 'error'); return; }
  var token = await _dgRequestToken();
  if (!token) return;
  // 持久化参数
  try {
    await window.api.settingsControl.setPreferences({
      steady_window_hours: String(opts.windowHours),
      steady_step_minutes: String(opts.stepMinutes),
      steady_slope_tol: String(opts.slopeTol),
      steady_std_tol: String(opts.stdTol),
    });
  } catch (e) { /* 参数持久化失败不阻断 */ }
  var btn = document.getElementById('dgDetectBtn');
  if (btn) { btn.disabled = true; btn.textContent = t('识别中…'); }
  var r = await window.api.historian.detectWindows(batchId, opts, token, _dgProcess || undefined);
  if (btn) { btn.disabled = false; btn.textContent = t('识别稳态窗'); }
  if (!r.ok) { showToast(gwApiErr(r, t('识别失败')), 'error'); return; }
  var _wins = (r.data && r.data.windows) || [];
  if (_wins.length > 0) {
    // J25：关键字段上屏用中文名（人语优先），字典未命中时才退回 field_code。
    showToast(t('识别完成：{n} 个稳态窗候选（关键字段：{k}）', {
      n: _wins.length, k: (r.data.keyFields || []).map(_dgFieldLabel).join('、'),
    }), 'success');
    _dgSteadyDiagnostics = null; // 有候选了，旧诊断作废
    _dgLoadWindows();
  } else {
    // 0 候选不再让用户猜——把后端结构化诊断渲染成「瓶颈字段 + 可执行建议」
    showToast(t('识别完成：0 个稳态窗候选'), 'warning');
    // J17：先进状态再渲染。渲染可能因重渲染而落空，状态不会。
    _dgSteadyDiagnostics = (r.data && r.data.diagnostics) || null;
    _dgRenderNoWindowDiagnostics(_dgSteadyDiagnostics);
  }
  if (window.GwPipelineShell) window.GwPipelineShell.notifyMutation();
};

/**
 * V6.7 J17：0 候选诊断必须存进**状态**，不能只写进 DOM。
 *
 * 真机实测：同一个「识别稳态窗」按钮，在两条入口路径下行为不一致——
 *   · 高级数据工具 → 稳态样本 Tab：诊断完整显示（写得很好，逐字段指认瓶颈 + 可执行建议）；
 *   · 导入流水线 → 第 5 步「稳态与对齐」：**只剩一句「0 个稳态窗候选」**。
 * 原因是识别完成后会调 `GwPipelineShell.notifyMutation()` 触发整片重渲染，
 * `#dgWindowList` 这个容器被换掉，而渲染函数开头就是 `if (!el) return;` ——
 * 后端算好、前端也写好的那份诊断，就这么被丢进了一个已脱离文档的节点。
 *
 * 而流水线恰恰是**新用户最自然会走的那条路**（六步引导）。
 * 根因与 K8（选来源档案抹掉刚带入的行）同型：**状态只活在 DOM 里，重渲染即丢**。
 */
var _dgSteadyDiagnostics = null; // 最近一次识别的 0 候选诊断；有候选时置空

// 0 候选诊断面板：指认是哪个关键字段卡住、为何卡住（采样过稀 vs 波动超容差）、怎么改
function _dgRenderNoWindowDiagnostics(diag) {
  var el = document.getElementById('dgWindowList');
  if (!el) return;
  if (!diag) {
    el.innerHTML = '<div style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale));padding:12px 0">' + escapeHtml(t('暂无稳态窗。请先选择批次并点击「识别稳态窗」。')) + '</div>';
    return;
  }
  var M = diag.min_window_points;
  var _labels = diag.field_labels || {};
  var _diagDictByCode = {};
  (_dgDictFields || []).forEach(function (fd) { _diagDictByCode[fd.field_code] = fd; });
  // 提示前缀只显示人话名（中文显示名）：优先后端随诊断带来的 field_labels，其次前端字典缓存，
  // 都没有（字段字典未填中文名）才退回原始编码。不再拼接 (code)，免得机器码污染人语提示。
  var _fLabel = function (code) {
    var name = _labels[code];
    if (name && name !== code) return name;
    var fd = _diagDictByCode[code];
    if (fd && fd.field_name && fd.field_name !== code) return fd.field_name;
    return code;
  };
  var rows = [];
  (diag.missing_keys || []).forEach(function (k) {
    rows.push({ field: _fLabel(k), reason: t('该批次无任何数据'), action: t('确认该字段已导入并完成位号映射，或在字段字典取消其「参与稳态判定」勾选') });
  });
  (diag.fields || []).forEach(function (f) {
    if (!f.is_blocker) return;
    if (f.fail_insufficient >= f.fail_volatile) {
      rows.push({
        field: _fLabel(f.field_code),
        reason: t('数据点太少：{h} 小时内只采到 {p} 个点，平均每个稳态窗约 {e} 个点（每窗至少要 {m} 个才能判稳）', { p: f.points, h: f.span_hours, e: f.est_points_per_window, m: M }),
        action: t('如果它是化验值/产品指标（本来就采得稀），请在字段字典取消它的「参与稳态判定」；否则把窗长调大或提高采样密度')
      });
    } else {
      rows.push({
        field: _fLabel(f.field_code),
        reason: t('数值一直在波动：检查的 {wt} 个时间窗里有 {fv} 个没稳下来（数值忽高忽低或持续涨跌，超出容差）', { fv: f.fail_volatile, wt: diag.windows_total }),
        action: t('把波动容差放宽，或把窗长调短（窗越短越容易找到一段平稳）')
      });
    }
  });
  if (rows.length === 0) {
    rows.push({ field: t('（字段组合）'), reason: t('各关键字段各自都有稳态窗，但不存在所有字段同时稳态的同一时间窗'), action: t('缩短窗长以放宽对齐要求，或减少关键字段数量') });
  }
  var html = '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--warning,var(--color-legacy-ef9f27));padding:8px 0 4px">' + escapeHtml(t('未生成稳态窗候选，瓶颈如下：')) + '</div>';
  html += rows.map(function (r) {
    return '<div style="border-left:3px solid var(--warning,var(--color-legacy-ef9f27));background:var(--bg-tertiary);border-radius:4px;padding:8px 12px;margin-bottom:6px">' +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-primary)"><strong>' + escapeHtml(r.field) + '</strong> — ' + escapeHtml(r.reason) + '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-top:3px">' + escapeHtml(t('建议：')) + escapeHtml(r.action) + '</div>' +
    '</div>';
  }).join('');
  el.innerHTML = html;
}

// 二.4：按是否存在「候选」稳态窗联动锁定/解锁三操作按钮 + 全选
function _dgSetSteadyActionsEnabled(hasCandidates) {
  var lockTip = t('请先识别出稳态窗候选');
  ['dgConfirmMlBtn', 'dgConfirmTaskBtn', 'dgConfirmFileTaskBtn', 'dgRejectBtn'].forEach(function (id) {
    var b = document.getElementById(id);
    if (b) {
      b.disabled = !hasCandidates;
      b.title = hasCandidates
        ? (id === 'dgConfirmFileTaskBtn' ? t('文件来源证据待核验，不作为生产准入证据') : '')
        : lockTip;
    }
  });
  var sa = document.getElementById('dgSelectAllWin');
  if (sa) { sa.disabled = !hasCandidates; if (!hasCandidates) sa.checked = false; }
}

// 稳态窗 stats_json 里算法元数据的键（与 src/services/steady-state-detector.ts 的 STEADY_META_KEY 同值）。
var STEADY_META_KEY_UI = '__meta';

/** J23：换批次即刷新列表的公开入口（沿用同一份加载逻辑，不另写一份）。 */
window.dgReloadWindows = function () {
  _dgSteadyDiagnostics = null;   // 换批次后旧批次的 0 候选诊断不再适用
  _dgLoadWindows();
};

async function _dgLoadWindows() {
  var el = document.getElementById('dgWindowList');
  if (!el) return;
  // J17：容器每次重建后都要把上一次的诊断补回去，否则流水线路径下用户只看到一句
  // 「0 个稳态窗候选」，而真正有用的瓶颈说明停留在一个已经不存在的节点上。
  if (_dgSteadyDiagnostics) {
    _dgRenderNoWindowDiagnostics(_dgSteadyDiagnostics);
    _dgSetSteadyActionsEnabled(false);
    return;
  }
  // 字段均值摘要需把 field_code 映射成中文名；_dgDictFields 仅在映射 Tab 填充，
  // 用户直接进稳态样本 Tab 时缓存为空 → 摘要回退成机器码。此处兜底拉取（同 #B3-1 口径）。
  if (!_dgDictFields || _dgDictFields.length === 0) {
    try { var _fr0 = await window.api.dict.listFields(undefined, _dgProcess || undefined); _dgDictFields = (_fr0 && _fr0.ok && _fr0.data) ? _fr0.data : (_dgDictFields || []); } catch (e) { /* 离线留空 */ }
  }
  var batchId = parseInt((document.getElementById('dgSteadyBatch') || {}).value || '0', 10) || undefined;
  var r = await window.api.historian.listWindows(batchId, undefined, _dgProcess || undefined);
  if (!r.ok) { el.innerHTML = escapeHtml(gwApiErr(r, t('加载失败'))); _dgSetSteadyActionsEnabled(false); return; }
  var wins = r.data || [];
  _dgWindowCache = {};
  if (wins.length === 0) {
    el.innerHTML = '<div style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale));padding:12px 0">' + escapeHtml(t('暂无稳态窗。请先选择批次并点击「识别稳态窗」。')) + '</div>';
    _dgSetSteadyActionsEnabled(false);
    return;
  }
  // 仅当存在 status==='candidate' 的窗（带勾选框、可操作）时才解锁三按钮
  _dgSetSteadyActionsEnabled(wins.some(function (w) { return w.status === 'candidate'; }));
  var statusTag = function (s) {
    if (s === 'confirmed') return '<span class="gw-tag tag-done">' + escapeHtml(t('已确认')) + '</span>';
    if (s === 'rejected') return '<span class="gw-tag" style="opacity:.6">' + escapeHtml(t('已拒绝')) + '</span>';
    // M7：缺必需稳态键时探测会落 insufficient_data 状态窗（横跨整批时间、无字段统计）。
    // 没有这一分支它会掉进兜底被标成「候选」，把「这段数据不够判稳」显示成「可确认的候选窗」。
    if (s === 'insufficient_data') return '<span class="gw-tag tag-warning">' + escapeHtml(t('数据不足')) + '</span>';
    return '<span class="gw-tag tag-draft">' + escapeHtml(t('候选')) + '</span>';
  };
  var rows = wins.map(function (w) {
    _dgWindowCache[w.window_id] = w;
    var stats = {};
    try { stats = JSON.parse(w.stats_json) || {}; } catch (e) { /* 忽略坏 JSON */ }
    // A3s 在 stats_json 内写入 __meta（算法/工况段等窗口元数据），它不是字段统计；
    // 不过滤会在字段摘要里错误显示为“__meta=-”。
    var codes = Object.keys(stats).filter(function (c) { return !c.startsWith('__'); });
    var _dgDictByCode = {};
    (_dgDictFields || []).forEach(function (f) { _dgDictByCode[f.field_code] = f; });
    var summary = codes.slice(0, 4).map(function (c) {
      var fd = _dgDictByCode[c];
      var label = (fd && fd.field_name && fd.field_name !== c) ? fd.field_name : c;
      return label + '=' + (stats[c].mean != null ? Number(stats[c].mean).toPrecision(5) : '-');
    }).join('  ');
    if (codes.length > 4) summary += '  …(' + codes.length + ')';
    // M7：数据不足窗没有字段统计，摘要列会是空白。把「缺哪些必需稳态键」摆出来，
    // 那才是操作员据以行动的信息（去补这些位号的数据或调整字典勾选）。
    if (w.status === 'insufficient_data') {
      var missing = (stats[STEADY_META_KEY_UI] && stats[STEADY_META_KEY_UI].missing_required_keys) || [];
      summary = missing.length
        ? t('缺必需稳态键：{keys}', { keys: missing.map(function (c) {
            var fd = _dgDictByCode[c];
            return (fd && fd.field_name && fd.field_name !== c) ? fd.field_name : c;
          }).join('、') })
        : t('数据不足，未生成候选窗');
    }
    return '<tr>' +
      '<td>' + (w.status === 'candidate' ? '<input type="checkbox" class="dg-win-cb" value="' + escapeHtml(w.window_id) + '">' : '') + '</td>' +
      '<td class="mono">#' + escapeHtml(w.window_id) + '</td>' +
      '<td class="mono" style="font-size:calc(11px * var(--font-scale))">' + escapeHtml(w.win_start.replace('T', ' ') + '<br>~ ' + w.win_end.replace('T', ' ')).replace('&lt;br&gt;', '<br>') + '</td>' +
      '<td class="mono" style="font-size:calc(11px * var(--font-scale))">' + escapeHtml(summary) + '</td>' +
      '<td>' + statusTag(w.status) + (w.task_id ? ' <span class="mono" style="font-size:calc(11px * var(--font-scale))">task#' + escapeHtml(w.task_id) + '</span>' : '') + '</td>' +
    '</tr>';
  }).join('');
  el.innerHTML =
    '<div class="table-wrapper" style="border:1px solid var(--border);border-radius:8px"><table class="gw-table w-full text-left">' +
      '<thead class="sticky-head"><tr><th></th><th>ID</th><th>' + escapeHtml(t('时间段')) + '</th><th>' + escapeHtml(t('字段均值摘要')) + '</th><th>' + escapeHtml(t('状态')) + '</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
}

window.dgToggleAllWindows = function (checked) {
  var cbs = document.querySelectorAll('.dg-win-cb');
  for (var i = 0; i < cbs.length; i++) cbs[i].checked = checked;
};

function _dgSelectedWindowIds() {
  var cbs = document.querySelectorAll('.dg-win-cb:checked');
  var ids = [];
  for (var i = 0; i < cbs.length; i++) ids.push(parseInt(cbs[i].value, 10));
  return ids;
}

window.dgConfirmSelected = async function (mode) {
  var ids = _dgSelectedWindowIds();
  if (ids.length === 0) { showToast(t('请先勾选候选稳态窗'), 'error'); return; }
  var token = await _dgRequestToken();
  if (!token) return;
  var operator = (typeof currentOperatorName !== 'undefined' && currentOperatorName) || '';
  var r = await window.api.historian.confirmWindows(ids, mode, { operatorName: operator }, token);
  if (!r.ok) { showToast(gwApiErr(r, t('确认失败')), 'error'); return; }
  if (mode === 'ml_pool') {
    showToast(t('已确认 {n} 个窗为训练样本（数据池总量 {total}）。标签列待化验数据配对或在 ML 监控中心补录。', { n: r.data.confirmed, total: r.data.mlTotal != null ? r.data.mlTotal : '-' }), 'success');
    // P2-03：无标签时入池只有特征、训不出目标模型，醒目警示用户先做时滞配对
    if (r.data.warning) { showToast(window.gwSvcMsg(r.data.warning_item, r.data.warning), 'warning'); }
  } else if (mode === 'file_task') {
    showToast(t('已按文件来源窗生成 {n} 条任务；证据状态为待核验', { n: (r.data.taskIds || []).length }), 'success');
  } else {
    showToast(t('已生成 {n} 条草稿任务（任务中心可见）', { n: (r.data.taskIds || []).length }), 'success');
  }
  _dgLoadWindows();
  if (window.GwPipelineShell) window.GwPipelineShell.notifyMutation();
};

window.dgRejectSelected = async function () {
  var ids = _dgSelectedWindowIds();
  if (ids.length === 0) { showToast(t('请先勾选候选稳态窗'), 'error'); return; }
  var token = await _dgRequestToken();
  if (!token) return;
  for (var i = 0; i < ids.length; i++) {
    await window.api.historian.rejectWindow(ids[i], token);
  }
  showToast(t('已拒绝 {n} 个候选窗（记录保留可复核）', { n: ids.length }), 'success');
  _dgLoadWindows();
  if (window.GwPipelineShell) window.GwPipelineShell.notifyMutation();
};

// ═══════════════════════════════════════════════════════════════════════════
// Tab 4：数据浏览
// ═══════════════════════════════════════════════════════════════════════════

async function _dgRenderBrowseTab() {
  var el = _dgContent();
  if (!el) return;
  var fr = await window.api.historian.listSampleFields();
  var fields = (fr && fr.ok && fr.data) ? fr.data : [];
  if (fields.length === 0) {
    el.innerHTML = gwEmpty({ icon: 'upload', title: t('历史库暂无数据'), desc: t('请先切换到「文件导入」Tab，导入 DCS 历史导出文件，即可在此浏览或检索历史数据。') });
    return;
  }
  var opts = fields.map(function (f) {
    return '<option value="' + escapeHtml(f.field_code) + '" data-from="' + escapeHtml(f.time_from) + '" data-to="' + escapeHtml(f.time_to) + '">' +
      escapeHtml((f.field_name || f.field_code) + ' (' + escapeHtml(f.field_code) + ') · ' + escapeHtml(f.sample_count) + ' ' + t('点')) + '</option>';
  }).join('');
  el.innerHTML =
    _dgIntroCard({
      what: t('查看已导入的历史时序曲线，并检索形态相似的历史工况片段'),
      input: t('已导入并绑定的字段数据，可按时间段查询'),
      output: t('相似工况片段 → 可导入当前任务实测值，用于决策对照'),
      next: [{ label: t('去稳态样本'), tab: 'steady' }]
    }) +
    // #8：曲线包进独立 gw-card
    '<div class="data-panel" style="padding:12px 14px;margin-bottom:14px">' +
      '<div style="display:flex;gap:10px;align-items:flex-end;margin-bottom:8px;flex-wrap:wrap">' +
        '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(t('字段')) + '</label>' +
          '<select id="dgBrowseField" class="gw-select" style="min-width:300px" ' + gwAction.on('change', 'dg.browseResetWindow') + '>' + opts + '</select></div>' +
        '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(t('起始')) + '</label>' +
          '<input id="dgBrowseFrom" type="datetime-local" class="gw-input mono" style="width:185px"></div>' +
        '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(t('结束')) + '</label>' +
          '<input id="dgBrowseTo" type="datetime-local" class="gw-input mono" style="width:185px"></div>' +
        '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.browseQuery') + '>' + escapeHtml(t('查询')) + '</button>' +
      '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:8px">' + escapeHtml(t('默认显示近 30 天，可修改时段后点「查询」。')) + '</div>' +
      '<div id="dgBrowseStats" style="font-size:calc(12px * var(--font-scale));margin-bottom:8px"></div>' +
      '<canvas id="dgBrowseChart" width="900" height="260" style="width:100%;max-height:260px;border:1px solid var(--border);border-radius:6px"></canvas>' +
    '</div>' +
    // #8：相似工况片段单独成框、常驻；「找相似工况」按钮移入本框内
    '<div class="data-panel" style="padding:12px 14px">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:6px">' +
        '<div style="font-weight:600;font-size:calc(13px * var(--font-scale))">' + escapeHtml(t('相似工况片段')) + '</div>' +
        '<button class="gw-btn" ' + gwAction('dg.browseFindSimilar') + ' title="' + escapeHtml(t('以当前「起始~结束」为查询窗，在该字段全历史中检索最相似的历史片段（MASS z-规格化）')) + '" style="display:inline-flex;align-items:center;gap:6px">' + icon('search', { size: 14 }) + escapeHtml(t('找相似工况')) + '</button>' +
      '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:8px">' + escapeHtml(t('粗线=查询窗；彩色线=历史相似片段。z-规格化消除了幅度/偏置差异，只比形状。以上方「起始~结束」为查询窗，点「找相似工况」检索。')) + '</div>' +
      '<div id="dgSimilarArea"></div>' +
    '</div>';
  window.dgBrowseResetWindow();
}

// #8：选字段后默认按「近 30 天」预填时间窗（以该字段数据末点为锚，确保有数据），再查询
window.dgBrowseResetWindow = function () {
  var sel = document.getElementById('dgBrowseField');
  var fromEl = document.getElementById('dgBrowseFrom');
  var toEl = document.getElementById('dgBrowseTo');
  if (!sel || !fromEl || !toEl) return;
  var opt = sel.options[sel.selectedIndex];
  var dataTo = opt && opt.getAttribute('data-to');
  var dataFrom = opt && opt.getAttribute('data-from');
  // 锚点：字段数据末点（无则用当前时间）
  var anchor = dataTo ? new Date(dataTo.replace(' ', 'T')) : new Date();
  if (isNaN(anchor.getTime())) anchor = new Date();
  var start = new Date(anchor.getTime() - 30 * 24 * 3600 * 1000);
  // 不早于该字段数据起点
  if (dataFrom) {
    var df = new Date(dataFrom.replace(' ', 'T'));
    if (!isNaN(df.getTime()) && df.getTime() > start.getTime()) start = df;
  }
  var fmt = function (d) {
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  };
  fromEl.value = fmt(start);
  toEl.value = fmt(anchor);
  window.dgBrowseQuery();
};

// G8：历史相似工况检索（MASS）
window.dgBrowseFindSimilar = async function () {
  var sel = document.getElementById('dgBrowseField');
  var fromEl = document.getElementById('dgBrowseFrom');
  var toEl = document.getElementById('dgBrowseTo');
  var area = document.getElementById('dgSimilarArea');
  if (!sel || !sel.value) return;
  if (!fromEl || !fromEl.value || !toEl || !toEl.value) {
    showToast(t('请先设置「起始」和「结束」作为查询窗'), 'warning'); return;
  }
  if (area) area.innerHTML = '<div style="color:var(--text-muted);padding:12px 0">' + t('MASS 检索中…（需 ML 服务在线）') + '</div>';
  try {
    var r = await window.api.historian.findSimilarEpisodes(sel.value, fromEl.value + ':00', toEl.value + ':59', 3);
    var d = (r && r.ok) ? r.data : null;
    if (!d || !d.ok) { if (area) area.innerHTML = '<div style="color:var(--danger);padding:12px 0">' + escapeHtml(gwApiErr(d, gwApiErr(r, t('检索失败')))) + '</div>'; return; }
    _dgRenderSimilar(d);
  } catch (e) { if (area) area.innerHTML = '<div style="color:var(--danger);padding:12px 0">' + t('检索失败：') + escapeHtml(e.message || '') + '</div>'; }
};

function _dgRenderSimilar(d) {
  var area = document.getElementById('dgSimilarArea');
  if (!area) return;
  var EVT = { drum_switch: '切鼓', feed_change: '换料', steam_adjust: '蒸汽调节', quench: '激冷', power_dip: '掉电', shutdown: '停车', startup: '开车', instrument_fault: '仪表故障', other: '其他' };
  var palette = ['var(--color-legacy-3b82f6)', 'var(--color-legacy-10b981)', 'var(--color-legacy-f59e0b)'];
  var rows = (d.episodes || []).map(function (ep, i) {
    var evHtml = (ep.events && ep.events.length)
      ? ep.events.slice(0, 5).map(function (e) {
          var sev = e.severity === 'critical' ? 'var(--danger)' : (e.severity === 'warning' ? 'var(--warning,var(--color-legacy-f59e0b))' : 'var(--text-secondary)');
          return '<span style="color:' + sev + ';margin-right:10px">● ' + escapeHtml(t(EVT[e.event_type] || e.event_type)) + (e.description ? '（' + escapeHtml(e.description) + '）' : '') + '</span>';
        }).join('')
      : '<span style="color:var(--text-muted)">' + t('当期无登记事件') + '</span>';
    return '<div style="border:1px solid var(--border);border-radius:6px;padding:10px 12px;margin-bottom:8px">' +
      '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:4px">' +
        '<span style="display:inline-block;width:11px;height:11px;border-radius:2px;background:' + palette[i % 3] + '"></span>' +
        '<strong class="mono" style="font-size:calc(12px * var(--font-scale))">' + escapeHtml((ep.win_start || '').replace('T', ' ')) + ' ~ ' + escapeHtml((ep.win_end || '').slice(11, 16)) + '</strong>' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('z-规格化距离') + ' <strong class="mono">' + Number(ep.distance).toFixed(3) + '</strong></span>' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + (i === 0 ? t('最相似') : ('Top ' + (i + 1))) + '</span>' +
      '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale))">' + t('当期事件：') + evHtml + '</div>' +
    '</div>';
  }).join('');
  area.innerHTML =
    '<canvas id="dgSimChart" width="900" height="200" style="width:100%;max-height:200px;border:1px solid var(--border);border-radius:6px;margin-bottom:10px"></canvas>' +
    rows;
  _dgDrawSimilarOverlay(d);
}

// z-规格化叠加：查询窗（粗）+ 各相似片段（细彩）
// DPI 辅助：按 devicePixelRatio 放大位图尺寸，CSS 尺寸不变
function _dgSetupHiDpiCanvas(canvas) {
  var dpr = window.devicePixelRatio || 1;
  var cssW = canvas.clientWidth || canvas.offsetWidth || 900;
  var cssH = canvas.clientHeight || canvas.offsetHeight || parseInt(canvas.style.maxHeight) || 200;
  canvas.width  = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  var ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx: ctx, W: cssW, H: cssH, dpr: dpr };
}

function _dgDrawSimilarOverlay(d) {
  var canvas = document.getElementById('dgSimChart');
  if (!canvas) return;
  var setup = _dgSetupHiDpiCanvas(canvas);
  var ctx = setup.ctx, W = setup.W, H = setup.H;
  var padL = 36, padR = 8, padT = 28, padB = 24;
  ctx.clearRect(0, 0, W, H);
  function znorm(a) {
    if (!a || !a.length) return [];
    var mu = a.reduce(function (s, v) { return s + v; }, 0) / a.length;
    var sd = Math.sqrt(a.reduce(function (s, v) { return s + (v - mu) * (v - mu); }, 0) / a.length) || 1e-8;
    return a.map(function (v) { return (v - mu) / sd; });
  }
  // V6.7 A2：一律走 themeColor()——它读 body（主题挂在 .light-theme 上，读 documentElement
  // 永远只拿到 :root 的暗色值），且令牌缺失时响亮失败而不是回退成 Canvas 不认的 'var(...)'。
  var _chartToken = function(name) { return themeColor(['--chart', name].join('-')); };
  var _qColor = _chartToken('query');
  var textMuted = themeColor('--text-muted');
  var borderColor = themeColor('--border');
  var palette = [_chartToken('series-1'), _chartToken('series-2'), _chartToken('series-3')];
  var seriesList = [{ vals: znorm(d.query_values || []), color: _qColor, w: 2.4, query: true }];
  (d.episodes || []).forEach(function (ep, i) { seriesList.push({ vals: znorm(ep.values || []), color: palette[i % 3], w: 1.6 }); });
  var allv = []; seriesList.forEach(function (s) { allv = allv.concat(s.vals); });
  // 标题
  ctx.fillStyle = textMuted;
  ctx.font = 'bold ' + Math.round(11 * (setup.dpr > 1 ? 1 : 1)) + 'px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(t('相似工况波形（z-规格化叠加）'), W / 2, 15);
  ctx.textAlign = 'left';
  if (!allv.length) return;
  var mn = Math.min.apply(null, allv), mx = Math.max.apply(null, allv), rng = (mx - mn) || 1;
  // 坐标轴
  ctx.strokeStyle = borderColor; ctx.lineWidth = 0.7;
  ctx.beginPath(); ctx.moveTo(padL, padT); ctx.lineTo(padL, H - padB); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(padL, H - padB); ctx.lineTo(W - padR, H - padB); ctx.stroke();
  // Y 轴标注
  ctx.fillStyle = textMuted; ctx.font = '9px sans-serif'; ctx.textAlign = 'right';
  ctx.fillText('z', padL - 3, padT + 4);
  ctx.fillText(mx.toFixed(1), padL - 3, padT + 6);
  ctx.fillText(mn.toFixed(1), padL - 3, H - padB + 4);
  // X 轴标注
  ctx.textAlign = 'left'; ctx.fillText(t('时间序→'), padL + 2, H - padB + 13);
  ctx.textAlign = 'left';
  // 曲线
  seriesList.forEach(function (s) {
    if (!s.vals.length) return;
    ctx.beginPath(); ctx.strokeStyle = s.color; ctx.lineWidth = s.w; ctx.globalAlpha = s.query ? 1 : 0.9;
    s.vals.forEach(function (v, j) {
      var x = padL + (W - padL - padR) * (s.vals.length > 1 ? j / (s.vals.length - 1) : 0);
      var y = padT + (H - padT - padB) * (1 - (v - mn) / rng);
      if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
  });
  ctx.globalAlpha = 1;
  // 图例
  var legendX = padL + 4, legendY = padT + 6;
  var legendItems = [{ color: _qColor, w: 2.4, label: t('查询窗') }];
  (d.episodes || []).forEach(function(ep, i) { legendItems.push({ color: palette[i % 3], w: 1.6, label: 'Top' + (i + 1) }); });
  legendItems.forEach(function(item, i) {
    var lx = legendX + i * 68;
    if (lx + 60 > W) return;
    ctx.strokeStyle = item.color; ctx.lineWidth = item.w; ctx.globalAlpha = 0.9;
    ctx.beginPath(); ctx.moveTo(lx, legendY); ctx.lineTo(lx + 20, legendY); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = textMuted; ctx.font = '9px sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(item.label, lx + 23, legendY + 3);
  });
}

window.dgBrowseQuery = async function () {
  var sel = document.getElementById('dgBrowseField');
  if (!sel || !sel.value) return;
  var fromEl = document.getElementById('dgBrowseFrom');
  var toEl = document.getElementById('dgBrowseTo');
  var fromIso = fromEl && fromEl.value ? fromEl.value + ':00' : undefined;
  var toIso = toEl && toEl.value ? toEl.value + ':59' : undefined;
  var r = await window.api.historian.querySamples(sel.value, fromIso, toIso, 10000);
  if (!r.ok) { showToast(gwApiErr(r, t('查询失败')), 'error'); return; }
  var pts = r.data || [];
  var statsEl = document.getElementById('dgBrowseStats');
  if (pts.length === 0) {
    if (statsEl) statsEl.textContent = t('该时间范围内无数据');
    _dgDrawChart([]);
    return;
  }
  var vals = pts.map(function (p) { return p.value; });
  var mn = Math.min.apply(null, vals);
  var mx = Math.max.apply(null, vals);
  var avg = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
  if (statsEl) {
    statsEl.innerHTML =
      '<span>' + escapeHtml(t('样本数')) + ': <strong class="mono">' + pts.length + '</strong></span>' +
      '<span style="margin-left:16px">' + escapeHtml(t('均值')) + ': <strong class="mono">' + avg.toPrecision(6) + '</strong></span>' +
      '<span style="margin-left:16px">' + escapeHtml(t('最小')) + ': <strong class="mono">' + mn.toPrecision(6) + '</strong></span>' +
      '<span style="margin-left:16px">' + escapeHtml(t('最大')) + ': <strong class="mono">' + mx.toPrecision(6) + '</strong></span>' +
      '<span style="margin-left:16px;color:var(--text-secondary);font-size:calc(11px * var(--font-scale))">' + escapeHtml(pts[0].sampled_at.replace('T', ' ') + ' ~ ' + pts[pts.length - 1].sampled_at.replace('T', ' ')) + '</span>';
  }
  _dgDrawChart(pts);
};

function _dgDrawChart(pts) {
  var canvas = document.getElementById('dgBrowseChart');
  if (!canvas) return;
  var setup = _dgSetupHiDpiCanvas(canvas);
  var ctx = setup.ctx, W = setup.W, H = setup.H;
  ctx.clearRect(0, 0, W, H);
  if (pts.length === 0) return;
  // V6.7 A2：原先读 documentElement 且回退成字符串 'var(...)'，两个变量当时又都没定义，
  // 于是 strokeStyle 赋值被 Canvas 静默丢弃、整条曲线恒为默认黑（真机实测为纯黑）。
  var lineColor = themeColor('--accent-blue');
  var gridColor = themeColor('--border');
  var pad = 36;
  var vals = pts.map(function (p) { return p.value; });
  var mn = Math.min.apply(null, vals);
  var mx = Math.max.apply(null, vals);
  if (mx === mn) { mx += 1; mn -= 1; }
  var t0 = new Date(pts[0].sampled_at).getTime();
  var t1 = new Date(pts[pts.length - 1].sampled_at).getTime();
  if (t1 === t0) t1 = t0 + 1;
  // 网格
  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 0.5;
  for (var g = 0; g <= 4; g++) {
    var gy = pad + (H - 2 * pad) * g / 4;
    ctx.beginPath(); ctx.moveTo(pad, gy); ctx.lineTo(W - pad, gy); ctx.stroke();
  }
  // 曲线（二.2：加粗 1.2→1.9，消除"虚化"观感）
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 1.9;
  ctx.beginPath();
  for (var i = 0; i < pts.length; i++) {
    var x = pad + (W - 2 * pad) * (new Date(pts[i].sampled_at).getTime() - t0) / (t1 - t0);
    var y = H - pad - (H - 2 * pad) * (pts[i].value - mn) / (mx - mn);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
  // Y 轴标注（二.2：改用 --text-primary，原 --text-secondary 在浅色画布上太浅）
  var textColor = themeColor('--text-primary');
  ctx.fillStyle = textColor;
  ctx.font = 'bold 11px JetBrains Mono, monospace';
  ctx.fillText(mx.toPrecision(5), 2, pad + 4);
  ctx.fillText(mn.toPrecision(5), 2, H - pad + 4);
}

// ═══════════════════════════════════════════════════════════════════════════
// Tab 5：越限回放（H3，离线回放，禁止演化为实时推送）
// ═══════════════════════════════════════════════════════════════════════════

var _dgViolationReports = [];    // 当前回放结果
var _dgViolDetailField = null;   // 当前详情展开的 field_code

async function _dgRenderViolationTab() {
  var el = _dgContent();
  if (!el) return;

  // 先拉字段列表（判断是否有数据）
  var fr = await window.api.historian.listSampleFields();
  var fields = (fr && fr.ok && fr.data) ? fr.data : [];
  if (fields.length === 0) {
    el.innerHTML = gwEmpty({ icon: 'upload', title: t('历史库暂无数据'), desc: t('请先切换到「文件导入」Tab，导入 DCS 历史导出文件，即可在此检索和回放历史数据。') });
    return;
  }

  var fieldOpts = '<option value="">' + escapeHtml(t('全部字段（首次可先全量扫描）')) + '</option>' +
    fields.map(function (f) {
      return '<option value="' + escapeHtml(f.field_code) + '">' +
        escapeHtml((f.field_name || f.field_code) + ' (' + escapeHtml(f.field_code) + ')') + '</option>';
    }).join('');

  el.innerHTML =
    _dgIntroCard({
      what: t('按时间范围扫描历史数据中的越限事件，辅助分析偶发异常根因'),
      input: t('已导入并绑定的字段 + 规则中心配置的工艺限值（越限判定依据）'),
      output: t('越限事件列表 → 可结合决策中心案例复盘回顾操作记录'),
      next: []
    }) +
    '<div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;margin-bottom:14px">' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + t('字段（可选）') + '</label>' +
        '<select id="dgVioField" class="gw-select" style="min-width:280px">' + fieldOpts + '</select></div>' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + t('起始') + '</label>' +
        '<input id="dgVioFrom" type="datetime-local" class="gw-input mono" style="width:185px"></div>' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + t('结束') + '</label>' +
        '<input id="dgVioTo" type="datetime-local" class="gw-input mono" style="width:185px"></div>' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + t('段间隔 (min)') + '</label>' +
        '<input id="dgVioGap" type="number" class="gw-input mono" value="60" min="1" max="1440" style="width:80px"></div>' +
      '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.vioReplay') + '>' + t('回放越限') + '</button>' +
    '</div>' +
    '<div id="dgVioSummary"></div>' +
    '<div id="dgVioTable"></div>' +
    '<canvas id="dgVioChart" width="900" height="220" style="display:none;width:100%;max-height:220px;border:1px solid var(--border);border-radius:6px;margin-top:12px"></canvas>' +
    '<div id="dgVioSegments"></div>';
}

window.dgVioReplay = async function () {
  var fieldEl  = document.getElementById('dgVioField');
  var fromEl   = document.getElementById('dgVioFrom');
  var toEl     = document.getElementById('dgVioTo');
  var gapEl    = document.getElementById('dgVioGap');
  var summaryEl = document.getElementById('dgVioSummary');
  var tableEl  = document.getElementById('dgVioTable');
  if (!summaryEl || !tableEl) return;

  summaryEl.innerHTML = '<span style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale))">' + t('正在分析...') + '</span>';
  tableEl.innerHTML = '';
  _dgViolationReports = [];
  _dgViolDetailField = null;

  var opts = {};
  if (fieldEl && fieldEl.value) opts.fieldCodes = [fieldEl.value];
  if (fromEl && fromEl.value) opts.fromIso = fromEl.value + ':00';
  if (toEl && toEl.value) opts.toIso = toEl.value + ':59';
  if (gapEl && gapEl.value) opts.gapMins = parseInt(gapEl.value, 10) || 60;

  var r = await window.api.historian.replayViolations(opts);
  if (!r.ok) { showToast(gwApiErr(r, t('回放失败')), 'error'); summaryEl.innerHTML = ''; return; }

  _dgViolationReports = r.data || [];
  _dgRenderViolationResults();
};

function _dgRenderViolationResults() {
  var summaryEl = document.getElementById('dgVioSummary');
  var tableEl   = document.getElementById('dgVioTable');
  var chartEl   = document.getElementById('dgVioChart');
  var segsEl    = document.getElementById('dgVioSegments');
  if (!summaryEl || !tableEl) return;

  if (chartEl) chartEl.style.display = 'none';
  if (segsEl) segsEl.innerHTML = '';

  var reports = _dgViolationReports;
  if (reports.length === 0) {
    summaryEl.innerHTML =
      '<div style="color:var(--success-color,var(--color-legacy-22c55e));font-size:calc(13px * var(--font-scale));padding:8px 0">' +
      '✓ ' + t('未检测到越限。所选范围内全部样本均在设计操作区间（safe_range）与物理极值（industrial_limits）以内。') + '</div>';
    tableEl.innerHTML = '';
    return;
  }

  var hardFields = reports.filter(function (r) { return r.segments.some(function (s) { return s.type === 'hard'; }); });
  var softOnly   = reports.filter(function (r) { return !r.segments.some(function (s) { return s.type === 'hard'; }); });

  summaryEl.innerHTML =
    '<div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:12px;font-size:calc(12px * var(--font-scale))">' +
      '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--error-color,var(--color-legacy-ef4444))"><span class="status-light is-off"></span>' + t('硬越限字段: ') + '<strong>' + hardFields.length + '</strong> ' + t('个') + '</span>' +
      '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--warning-color,var(--color-legacy-f59e0b))"><span class="status-light is-warn"></span>' + t('软越限字段: ') + '<strong>' + softOnly.length + '</strong> ' + t('个') + '</span>' +
      '<span>' + t('越限字段合计: ') + '<strong>' + reports.length + '</strong> ' + t('个') + '</span>' +
      '<span style="color:var(--text-secondary);font-size:calc(11px * var(--font-scale))">' + t('（离线回放统计，非实时报警）') + '</span>' +
    '</div>';

  // 汇总表格
  var rows = reports.map(function (rep) {
    var hasHard = rep.segments.some(function (s) { return s.type === 'hard'; });
    var badgeColor = hasHard ? 'var(--error-color,var(--color-legacy-ef4444))' : 'var(--warning-color,var(--color-legacy-f59e0b))';
    var badge = hasHard ? t('硬越限') : t('软越限');
    return '<tr style="cursor:pointer" tabindex="0" role="button" ' + gwAction('dg.vioShowDetail', rep.field_code) + '>' +
      '<td>' + escapeHtml(rep.field_name || rep.field_code) + '<br>' +
        '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(rep.field_code) + '</span></td>' +
      '<td><span class="gw-tag" style="background:' + badgeColor + ';color:var(--color-legacy-fff)">' + escapeHtml(badge) + '</span></td>' +
      '<td class="mono-num">' + escapeHtml(rep.violation_count) + '</td>' +
      '<td class="mono-num">' + escapeHtml(rep.violation_duration_mins) + ' min</td>' +
      '<td class="mono">' + (rep.max_deviation > 0 ? '±' + rep.max_deviation : '—') + (rep.unit ? ' ' + escapeHtml(rep.unit) : '') + '</td>' +
      '<td>' + rep.segments.length + ' ' + t('段') + '</td>' +
    '</tr>';
  }).join('');

  tableEl.innerHTML =
    '<div class="table-wrapper" style="border:1px solid var(--border);border-radius:8px"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>' + t('字段') + '</th><th>' + t('类型') + '</th><th class="col-num">' + t('越限点数') + '</th><th class="col-num">' + t('累计时长') + '</th><th>' + t('最大偏离') + '</th><th>' + t('段数') + '</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<div style="margin-top:12px;display:flex;gap:8px">' +
      '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.vioCreateTask') + ' style="display:inline-flex;align-items:center;gap:6px">' + icon('alert', { size: 14, color: 'currentColor' }) + t('生成复盘诊断任务') + '</button>' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);align-self:center">' + t('将越限摘要自动写入任务目标摘要') + '</span>' +
    '</div>';
}

window.dgVioShowDetail = function (fieldCode) {
  var rep = _dgViolationReports.find(function (r) { return r.field_code === fieldCode; });
  if (!rep) return;
  _dgViolDetailField = fieldCode;

  var chartEl = document.getElementById('dgVioChart');
  var segsEl  = document.getElementById('dgVioSegments');
  if (!segsEl) return;

  // 绘制折线 + 越限区间高亮（需重新查样本数据）
  _dgVioDrawDetail(rep);

  // 越限段详情列表
  var segRows = rep.segments.map(function (seg) {
    var isHard = seg.type === 'hard';
    var color = isHard ? 'var(--error-color,var(--color-legacy-ef4444))' : 'var(--warning-color,var(--color-legacy-f59e0b))';
    var dirLabel = seg.direction === 'low' ? ('↓ ' + t('低越')) : ('↑ ' + t('高越'));
    var durMs = new Date(seg.end).getTime() - new Date(seg.start).getTime();
    var durMin = Math.round(durMs / 60000 * 10) / 10;
    return '<tr>' +
      '<td style="color:' + color + ';display:flex;align-items:center;gap:4px"><span class="status-light ' + (isHard ? 'is-off' : 'is-warn') + '"></span>' + escapeHtml((isHard ? t('硬') : t('软')) + dirLabel) + '</td>' +
      '<td class="mono" style="font-size:calc(11px * var(--font-scale))">' + escapeHtml(seg.start.replace('T', ' ').slice(0, 19)) + '</td>' +
      '<td class="mono" style="font-size:calc(11px * var(--font-scale))">' + escapeHtml(seg.end.replace('T', ' ').slice(0, 19)) + '</td>' +
      '<td class="mono-num">' + durMin + ' min</td>' +
      '<td class="mono-num">' + escapeHtml(seg.sample_count) + '</td>' +
      '<td class="mono">' + seg.max_val.toPrecision(5) + (rep.unit ? ' ' + escapeHtml(rep.unit) : '') + '</td>' +
      '<td class="mono" style="color:' + color + '">±' + seg.max_deviation.toPrecision(4) + '</td>' +
    '</tr>';
  }).join('');

  segsEl.innerHTML =
    '<div style="font-size:calc(13px * var(--font-scale));font-weight:600;margin:14px 0 6px">' +
      escapeHtml((rep.field_name || rep.field_code) + t(' 越限段明细')) +
      (rep.unit ? ' <span style="font-weight:400;color:var(--text-secondary)">[' + escapeHtml(rep.unit) + ']' +
        (rep.safe_min != null ? t('  安全区间: [') + rep.safe_min + ', ' + rep.safe_max + ']' : '') +
        (rep.hard_min != null ? t('  物理极值: [') + escapeHtml(rep.hard_min) + ', ' + escapeHtml(rep.hard_max) + ']' : '') + '</span>' : '') +
    '</div>' +
    '<div class="table-wrapper" style="border:1px solid var(--border);border-radius:8px"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>' + t('类型') + '</th><th>' + t('开始') + '</th><th>' + t('结束') + '</th><th class="col-num">' + t('时长') + '</th><th class="col-num">' + t('点数') + '</th><th>' + t('峰值') + '</th><th>' + t('最大偏离') + '</th>' +
    '</tr></thead><tbody>' + segRows + '</tbody></table></div>';
};

async function _dgVioDrawDetail(rep) {
  var chartEl = document.getElementById('dgVioChart');
  if (!chartEl) return;

  // 拉取该字段全量样本（限 20000 点，按时间范围自动限制）
  var fromIso, toIso;
  if (rep.segments.length > 0) {
    // 前后各扩展 1 小时展示上下文
    var pad = 60 * 60 * 1000;
    fromIso = new Date(new Date(rep.segments[0].start).getTime() - pad).toISOString().slice(0, 19);
    toIso   = new Date(new Date(rep.segments[rep.segments.length - 1].end).getTime() + pad).toISOString().slice(0, 19);
  }
  var qr = await window.api.historian.querySamples(rep.field_code, fromIso, toIso, 20000);
  if (!qr.ok || !qr.data || qr.data.length === 0) { chartEl.style.display = 'none'; return; }
  chartEl.style.display = 'block';

  var pts = qr.data;
  var ctx = chartEl.getContext('2d');
  var W = chartEl.width, H = chartEl.height;
  ctx.clearRect(0, 0, W, H);

  var pad = 40;
  var vals = pts.map(function (p) { return p.value; });
  var mn = Math.min.apply(null, vals);
  var mx = Math.max.apply(null, vals);
  // 把限制线也纳入 Y 轴范围
  if (rep.safe_min != null) mn = Math.min(mn, rep.safe_min);
  if (rep.safe_max != null) mx = Math.max(mx, rep.safe_max);
  if (rep.hard_min != null) mn = Math.min(mn, rep.hard_min);
  if (rep.hard_max != null) mx = Math.max(mx, rep.hard_max);
  var margin = (mx - mn) * 0.08 || 1;
  mn -= margin; mx += margin;

  var t0 = new Date(pts[0].sampled_at).getTime();
  var t1 = new Date(pts[pts.length - 1].sampled_at).getTime();
  if (t1 === t0) t1 = t0 + 1;

  function toX(iso) { return pad + (W - 2 * pad) * (new Date(iso).getTime() - t0) / (t1 - t0); }
  function toY(v) { return H - pad - (H - 2 * pad) * (v - mn) / (mx - mn); }

  // V6.7 A2：同数据浏览曲线，原先两个令牌都未定义 → 曲线与网格恒黑。
  var gridColor   = themeColor('--border');
  var lineColor   = themeColor('--accent-blue');
  var softColor   = 'rgba(245,158,11,0.15)';
  var hardColor   = 'rgba(239,68,68,0.20)';
  var textColor   = themeColor('--text-secondary');

  // 网格
  ctx.strokeStyle = gridColor; ctx.lineWidth = 0.5;
  for (var g = 0; g <= 4; g++) {
    var gy = pad + (H - 2 * pad) * g / 4;
    ctx.beginPath(); ctx.moveTo(pad, gy); ctx.lineTo(W - pad, gy); ctx.stroke();
  }

  // 越限区间底色
  for (var si = 0; si < rep.segments.length; si++) {
    var seg = rep.segments[si];
    var sx1 = toX(seg.start); var sx2 = toX(seg.end);
    if (sx2 <= sx1) sx2 = sx1 + 2;
    ctx.fillStyle = seg.type === 'hard' ? hardColor : softColor;
    ctx.fillRect(sx1, pad, sx2 - sx1, H - 2 * pad);
  }

  // 安全区间线（虚线，琥珀）
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(245,158,11,0.7)';
  if (rep.safe_min != null) { ctx.beginPath(); ctx.moveTo(pad, toY(rep.safe_min)); ctx.lineTo(W - pad, toY(rep.safe_min)); ctx.stroke(); }
  if (rep.safe_max != null) { ctx.beginPath(); ctx.moveTo(pad, toY(rep.safe_max)); ctx.lineTo(W - pad, toY(rep.safe_max)); ctx.stroke(); }

  // 物理极值线（实线，红）
  ctx.setLineDash([]);
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = 'rgba(239,68,68,0.85)';
  if (rep.hard_min != null) { ctx.beginPath(); ctx.moveTo(pad, toY(rep.hard_min)); ctx.lineTo(W - pad, toY(rep.hard_min)); ctx.stroke(); }
  if (rep.hard_max != null) { ctx.beginPath(); ctx.moveTo(pad, toY(rep.hard_max)); ctx.lineTo(W - pad, toY(rep.hard_max)); ctx.stroke(); }
  ctx.setLineDash([]);

  // 数据折线
  ctx.strokeStyle = lineColor; ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (var i = 0; i < pts.length; i++) {
    var px = toX(pts[i].sampled_at);
    var py = toY(pts[i].value);
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.stroke();

  // Y 轴标注
  ctx.fillStyle = textColor; ctx.font = '10px JetBrains Mono, monospace';
  ctx.fillText(mx.toPrecision(5), 2, pad + 4);
  ctx.fillText(mn.toPrecision(5), 2, H - pad + 4);
}

window.dgVioCreateTask = async function () {
  var reports = _dgViolationReports;
  if (!reports || reports.length === 0) { showToast(t('无越限数据可生成任务'), 'warn'); return; }

  var hardList = reports.filter(function (r) { return r.segments.some(function (s) { return s.type === 'hard'; }); });
  var softList = reports.filter(function (r) { return !r.segments.some(function (s) { return s.type === 'hard'; }); });

  var summaryLines = [t('【历史越限回放诊断】')];
  if (hardList.length > 0) {
    summaryLines.push(t('硬越限（物理极值）字段 ') + hardList.length + t(' 个：') +
      hardList.map(function (r) { return (r.field_name || r.field_code) + '（' + r.violation_count + t('点/') + r.violation_duration_mins + 'min）'; }).join('、'));
  }
  if (softList.length > 0) {
    summaryLines.push(t('软越限（安全操作区间）字段 ') + softList.length + t(' 个：') +
      softList.map(function (r) { return (r.field_name || r.field_code) + '（' + r.violation_count + t('点/') + r.violation_duration_mins + 'min）'; }).join('、'));
  }
  summaryLines.push(t('请诊断越限原因并给出优化建议。'));

  var today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  var taskName = t('历史越限诊断_') + today;

  var r = await window.api.historian.createViolationTask({
    task_name: taskName,
    target_summary: summaryLines.join('\n'),
    creator_name: (window._currentUser && window._currentUser.username) || 'system',
  });

  if (r.ok) {
    showToast(t('复盘诊断任务已创建，请到任务中心填写数据后分析'), 'success');
  } else {
    showToast(gwApiErr(r, t('创建任务失败')), 'error');
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// Tab 7：时滞配对（P0-D3 多速率时滞对齐）— 中文明文（延迟 i18n）
// ═══════════════════════════════════════════════════════════════════════════
var _dgPairResult = null;
var _dgPairedPage = 1;       // 时滞配对·可配对表当前页
var _dgUnpairedPage = 1;     // 时滞配对·未配对表当前页
var _DG_PAIR_PAGE_SIZE = 50;
var _dgPairSel = null;       // 入池勾选集（Set，键=field_code|sampled_at，跨页保持；null=未初始化）

// 可配对行稳定标识：field_code|sampled_at（与后端 selected 标识一致）
function _dgPairKey(p) { return p.field_code + '|' + p.label_sampled_at; }
// 当前勾选数量
function _dgPairSelCount() { return _dgPairSel ? _dgPairSel.size : 0; }
// 渲染后同步表头全选框的半选态（indeterminate 非 HTML 属性，须 JS 设）+ 提交按钮
function _dgPairAfterRender() {
  var all = document.getElementById('dgPairSelAll');
  if (all && _dgPairResult) {
    var total = (_dgPairResult.paired || []).length;
    var n = _dgPairSelCount();
    all.checked = n === total && total > 0;
    all.indeterminate = n > 0 && n < total;
  }
  _dgPairSyncCommitBtn();
}
// 同步「提交配对入池」按钮的可用态与计数文案
function _dgPairSyncCommitBtn() {
  var btn = document.getElementById('dgPairCommitBtn');
  if (!btn) return;
  var n = _dgPairSelCount();
  btn.disabled = n === 0;
  btn.textContent = n > 0 ? t('提交入池（{n} 条）', { n: n }) : t('提交配对入池');
}
// 勾选单条
window.dgPairToggleOne = function (key, checked) {
  if (!_dgPairSel) _dgPairSel = new Set();
  if (checked) _dgPairSel.add(key); else _dgPairSel.delete(key);
  _dgPairSyncCommitBtn();
  // 同步表头全选框态（全选/半选/全不选）
  var all = document.getElementById('dgPairSelAll');
  if (all && _dgPairResult) {
    var total = (_dgPairResult.paired || []).length;
    all.checked = _dgPairSelCount() === total && total > 0;
    all.indeterminate = _dgPairSelCount() > 0 && _dgPairSelCount() < total;
  }
};
// 全选 / 全不选（跨页对全部可配对生效）
window.dgPairToggleAll = function (checked) {
  if (!_dgPairResult) return;
  _dgPairSel = new Set(checked ? (_dgPairResult.paired || []).map(_dgPairKey) : []);
  var area = document.getElementById('dgPairArea');
  if (area) area.innerHTML = _dgPairResultHtml(_dgPairResult);
  _dgPairAfterRender();
};
// 时滞配对翻页：仅切页码并就地重渲染（数据已在 _dgPairResult 内存中，无需重算）
window._dgPairTurnPage = function (which, delta) {
  if (which === 'paired') _dgPairedPage = Math.max(1, _dgPairedPage + delta);
  else _dgUnpairedPage = Math.max(1, _dgUnpairedPage + delta);
  var area = document.getElementById('dgPairArea');
  if (area && _dgPairResult) { area.innerHTML = _dgPairResultHtml(_dgPairResult); _dgPairAfterRender(); }
};
// 分页脚（与位号映射同口径）：第 p/n 页，共 total 条 + 上/下一页
function _dgPairPagerHtml(which, page, total, totalPages) {
  if (total <= _DG_PAIR_PAGE_SIZE) return '';
  return '<div style="display:flex;justify-content:flex-end;align-items:center;gap:8px;padding:6px 2px;font-size:calc(12px * var(--font-scale))">' +
    '<span style="color:var(--text-muted)">' + t('第 {p} / {n} 页，共 {total} 条', { p: page, n: totalPages, total: total }) + '</span>' +
    '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (page <= 1 ? 'disabled' : gwAction('dg.pairTurnPage', which, -1)) + '>' + t('上一页') + '</button>' +
    '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (page >= totalPages ? 'disabled' : gwAction('dg.pairTurnPage', which, 1)) + '>' + t('下一页') + '</button>' +
  '</div>';
}

async function _dgRenderPairingTab() {
  var el = _dgContent();
  if (!el) return;
  el.innerHTML =
    _dgIntroCard({
      what: t('把化验值（稀疏标签）与过程值（致密特征）按时滞配对，生成完整训练样本'),
      input: t('已确认的稳态窗口 + 已导入的化验值（需 ML 服务在线）'),
      output: t('配对样本 → 写入数据池 → ML 训练飞轮'),
      next: [{ label: t('去化验报告'), tab: 'lab' }]
    }) +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.7;margin-bottom:12px">' +
      t('把<strong>化验值（稀疏标签）</strong>与<strong>过程值（致密特征）</strong>按滞留时间错位配对：对每条带采样时间的化验值，取 <code>t_feat = 采样时间 − 时滞(lag)</code>，在<strong>已确认稳态窗</strong>中找覆盖 t_feat 的窗 → 窗特征 + 此化验值 = 一条完整训练样本入数据池。时滞在「工艺组态中心 → 字典管理 → 字段字典」为产品/中间产物字段配置（可由图谱滞留时间估算）。') +
    '</div>' +
    '<div style="display:flex;gap:10px;align-items:center;margin-bottom:12px;flex-wrap:wrap">' +
      '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.pairPreview') + '>' + t('预览配对') + '</button>' +
      '<button class="gw-btn" ' + gwAction('dg.pairCommit') + ' id="dgPairCommitBtn" disabled title="' + t('先预览，确认有可配对样本后再入池') + '">' + t('提交配对入池') + '</button>' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('入池需 ML 服务在线（与稳态样本入池同口径）') + '</span>' +
    '</div>' +
    '<div id="dgPairArea">' + (_dgPairResult ? _dgPairResultHtml(_dgPairResult) : '<div style="color:var(--text-muted);padding:20px 0">' + t('点击「预览配对」查看可配对与未配对的化验值') + '</div>') + '</div>';
  if (_dgPairResult) _dgPairAfterRender();
}

function _dgPairResultHtml(r) {
  // 「对应工况时刻」列表头：t_feat = 化验采样时间 − 时滞，即该化验值真正对应的过程工况时刻，应落在某稳态窗内才可配对
  var tFeatHead = '<th title="' + escapeHtml(t('对应工况时刻 = 化验采样时间 − 时滞，即这条化验值真正对应的过程工况发生时刻；它需落在某个稳态窗内才能配对')) + '">' + escapeHtml(t('对应工况时刻')) + '</th>';
  var pairedAll = r.paired || [];
  var unpairedAll = r.unpaired || [];
  var pairedTotalPages = Math.max(1, Math.ceil(pairedAll.length / _DG_PAIR_PAGE_SIZE));
  if (_dgPairedPage > pairedTotalPages) _dgPairedPage = 1;
  var unpairedTotalPages = Math.max(1, Math.ceil(unpairedAll.length / _DG_PAIR_PAGE_SIZE));
  if (_dgUnpairedPage > unpairedTotalPages) _dgUnpairedPage = 1;
  // 入池勾选集：未初始化（刚预览）默认全选；后续保持用户跨页选择
  if (_dgPairSel === null) _dgPairSel = new Set(pairedAll.map(_dgPairKey));
  var pairedRows = pairedAll.slice((_dgPairedPage - 1) * _DG_PAIR_PAGE_SIZE, _dgPairedPage * _DG_PAIR_PAGE_SIZE).map(function (p) {
    var key = _dgPairKey(p);
    var ck = _dgPairSel.has(key) ? ' checked' : '';
    var cbAttr = ' data-k="' + escapeHtml(key) + '"';
    return '<tr>' +
      '<td><input type="checkbox" class="dg-pair-cb"' + cbAttr + ck + ' ' + gwAction('dg.pairToggleOne') + '></td>' +
      '<td class="mono">' + escapeHtml(p.field_code) + '</td><td>' + escapeHtml(p.field_name) + '</td>' +
      '<td class="mono">' + escapeHtml(String(p.label_value)) + '</td>' +
      '<td class="mono">' + escapeHtml((p.label_sampled_at || '').replace('T', ' ')) + '</td>' +
      '<td class="mono">' + escapeHtml(p.lag_minutes) + '</td>' +
      '<td class="mono">' + escapeHtml((p.win_start || '').replace('T', ' ').slice(5)) + ' ~ ' + escapeHtml((p.win_end || '').slice(11, 16)) + '</td></tr>';
  }).join('');
  var unpairedRows = unpairedAll.slice((_dgUnpairedPage - 1) * _DG_PAIR_PAGE_SIZE, _dgUnpairedPage * _DG_PAIR_PAGE_SIZE).map(function (u) {
    return '<tr><td class="mono">' + escapeHtml(u.field_code) + '</td><td>' + escapeHtml(u.field_name) + '</td>' +
      '<td class="mono">' + escapeHtml(String(u.label_value)) + '</td>' +
      '<td class="mono">' + escapeHtml((u.label_sampled_at || '').replace('T', ' ')) + '</td>' +
      '<td class="mono">' + escapeHtml(u.lag_minutes) + '</td>' +
      '<td class="mono">' + escapeHtml((u.t_feat || '').replace('T', ' ').slice(0, 16)) + '</td></tr>';
  }).join('');
  var html = '<div style="display:flex;gap:16px;margin-bottom:10px;font-size:calc(12px * var(--font-scale));flex-wrap:wrap">' +
    '<span style="color:var(--success)">✓ ' + t('可配对 {n}', { n: pairedAll.length }) + '</span>' +
    '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--warning,var(--color-legacy-f59e0b))">' + icon('alert', { size: 12, color: 'var(--warning,var(--color-legacy-f59e0b))' }) + t('未配对 {n}', { n: unpairedAll.length }) + '</span>' +
    '<span style="color:var(--text-muted)">' + t('已配对(跳过) {n}', { n: (r.already_paired || 0) }) + '</span>' +
    (r.committed ? '<span style="color:var(--accent-blue)">' + t('本次入池 {n}（池总 {total}）', { n: r.committed, total: (r.mlTotal != null ? r.mlTotal : '?') }) + '</span>' : '') +
    '</div>';
  if (pairedRows) {
    var selCount = _dgPairSelCount();
    var selAllCk = (selCount === pairedAll.length && pairedAll.length > 0) ? ' checked' : '';
    html += '<div style="display:flex;align-items:center;gap:8px;margin:8px 0 4px">' +
        '<span style="font-weight:600;font-size:calc(12px * var(--font-scale))">' + t('可配对化验值') + '</span>' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('（勾选要入池的，未勾选的本次不入、下次仍可配对）') + '</span>' +
      '</div>' +
      '<div class="table-wrapper" style="border:1px solid var(--border);border-radius:8px;max-height:38vh;overflow:auto"><table class="gw-table"><thead class="sticky-head"><tr>' +
      '<th style="width:34px"><input type="checkbox" id="dgPairSelAll"' + selAllCk + ' title="' + t('全选 / 全不选（对全部可配对生效）') + '" ' + gwAction('dg.pairToggleAll') + '></th>' +
      '<th>' + t('字段') + '</th><th>' + t('名称') + '</th><th>' + t('化验值') + '</th><th>' + t('采样时间') + '</th><th>' + t('时滞(min)') + '</th><th>' + t('命中稳态窗') + '</th></tr></thead><tbody>' + pairedRows + '</tbody></table></div>' +
      _dgPairPagerHtml('paired', _dgPairedPage, pairedAll.length, pairedTotalPages);
  }
  if (unpairedRows) {
    html += '<div style="font-weight:600;font-size:calc(12px * var(--font-scale));margin:12px 0 4px">' + t('未配对化验值（对应工况时刻无覆盖稳态窗——可补采过程数据/重识别稳态窗，或核对时滞）') + '</div>' +
      '<div class="table-wrapper" style="border:1px solid var(--border);border-radius:8px;max-height:38vh;overflow:auto"><table class="gw-table"><thead class="sticky-head"><tr>' +
      '<th>' + t('字段') + '</th><th>' + t('名称') + '</th><th>' + t('化验值') + '</th><th>' + t('采样时间') + '</th><th>' + t('时滞(min)') + '</th>' + tFeatHead + '</tr></thead><tbody>' + unpairedRows + '</tbody></table></div>' +
      _dgPairPagerHtml('unpaired', _dgUnpairedPage, unpairedAll.length, unpairedTotalPages);
  }
  if (!pairedRows && !unpairedRows) {
    html += '<div style="color:var(--text-muted);padding:16px 0">' + t('无化验值可配对。请先为产品/中间产物字段配置时滞，并经「化验报告」导入带采样时间的化验值。') + '</div>';
  }
  return html;
}

window.dgPairPreview = async function () {
  var area = document.getElementById('dgPairArea');
  if (area) area.innerHTML = '<div style="color:var(--text-muted);padding:16px 0">' + t('配对计算中…') + '</div>';
  try {
    var r = await window.api.historian.previewLabelPairing();
    _dgPairResult = (r && r.ok) ? r.data : null;
    if (!_dgPairResult) { showToast(gwApiErr(r, t('预览失败')), 'error'); return; }
    // 工艺范围过滤：仅展示所选工艺的化验字段（按字段字典 process_code 过滤；全部工艺则不过滤）。
    // 后端 commit 仍按字段工艺各自路由入对应池，前端过滤只是把视图收敛到当前工艺。
    if (_dgProcess) {
      try {
        if (!_dgDictFields || _dgDictFields.length === 0) {
          var _fp = await window.api.dict.listFields(undefined, _dgProcess); _dgDictFields = (_fp && _fp.ok && _fp.data) ? _fp.data : (_dgDictFields || []);
        }
        var inScope = {}; (_dgDictFields || []).forEach(function (f) { inScope[f.field_code] = true; });
        var keep = function (x) { return inScope[x.field_code]; };
        _dgPairResult = Object.assign({}, _dgPairResult, {
          paired: (_dgPairResult.paired || []).filter(keep),
          unpaired: (_dgPairResult.unpaired || []).filter(keep),
        });
      } catch (e) { /* 过滤失败则展示全量，不阻断 */ }
    }
    _dgPairedPage = 1; _dgUnpairedPage = 1;  // 新预览结果，页码归位
    _dgPairSel = null;                        // 勾选集重置 → 渲染时默认全选
    if (area) area.innerHTML = _dgPairResultHtml(_dgPairResult);
    _dgPairAfterRender();
  } catch (e) { showToast(t('预览失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.dgPairCommit = async function () {
  if (!_dgPairResult || !_dgPairResult.paired || _dgPairResult.paired.length === 0) {
    showToast(t('请先预览并确认有可配对样本'), 'warning'); return;
  }
  var n = _dgPairSelCount();
  if (n === 0) { showToast(t('请先勾选要入池的化验值'), 'warning'); return; }
  // 全选时传 null（= 入池全部，向后兼容）；部分选择时传具体子集
  var selected = (n === (_dgPairResult.paired || []).length)
    ? null
    : (_dgPairResult.paired || []).filter(function (p) { return _dgPairSel.has(_dgPairKey(p)); })
        .map(function (p) { return { field_code: p.field_code, sampled_at: p.label_sampled_at }; });
  var token = await requestCapabilityToken('historian.import', t('将 {n} 条配对样本写入 ML 数据池，请输入密码确认', { n: n }));
  if (!token) return;
  try {
    var r = await window.api.historian.commitLabelPairing(token, selected);
    var d = (r && r.ok) ? r.data : null;
    if (!d) { showToast(gwApiErr(r, t('入池失败')), 'error'); return; }
    showToast(t('已入池 ') + d.committed + t(' 条配对样本') + (d.mlTotal != null ? t('（数据池总 ') + d.mlTotal + '）' : ''), 'success');
    // V6.7 J30：特征契约升级后，按旧口径配过的化验值会被重新配对，且训练数据池整池重建
    //（旧口径样本必须逐出，不能与新口径混训）。这两件事都改变了池里有什么，必须让用户看见，
    // 不能只在日志里说——"提示成功但没生效"的反面同样要防：**生效了却不告诉人**。
    if (d.pool_replaced) {
      showToast(t('特征契约已升级：{n} 条按旧口径的配对已重做，训练数据池已整池重建（旧口径样本已移除）', {
        n: d.stale_contract_pairings || 0,
      }), 'warning');
    }
    // 入池后刷新：已入池者下次预览归入「已配对(跳过)」，未入选者仍留在可配对队列
    await window.dgPairPreview();
  } catch (e) { showToast(t('入池失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

// ═══════════════════════════════════════════════════════════════════════════
// Tab 6：化验报告（LIMS）模板解析 — P0-B3
// ═══════════════════════════════════════════════════════════════════════════
// 模块状态
var _labTemplates = [];           // 模板列表
var _labSelectedTemplateId = null;
var _labPreviewCells = [];        // 当前解析的单元格坐标（配置期预览用）
var _labPreviewRows = 0;
var _labPreviewCols = 0;
var _labSelectedFilePath = null;  // 当前已选化验文件路径

async function _dgRenderLabTab() {
  var el = _dgContent();
  if (!el) return;
  el.innerHTML = '<p style="color:var(--text-secondary);font-size:calc(12px*var(--font-scale))">' + t('加载中…') + '</p>';
  try {
    var r = await window.api.labReport.listTemplates();
    _labTemplates = (r.ok ? r.data : []) || [];
  } catch (e) {
    _labTemplates = [];
  }
  // 提前载入字段字典缓存，确保映射规则面板显示字段名称而非编码
  await ensureFieldMeta();
  _labRenderTabContent(el);
}

function _labRenderTabContent(el) {
  var html =
    // 外层 flex 列撑满 Tab 高度：说明区固定、两卡区 flex:1 拉伸到底部，左右卡各自内部滚动
    '<div style="display:flex;flex-direction:column;height:100%">' +
    '<div style="flex-shrink:0">' +
    _dgIntroCard({
      what: t('导入 Excel 化验分析报告，将指标值写入历史库或当前任务实测值'),
      input: t('Excel 化验报告（.xlsx）+ 预先配置的解析模板（声明指标与单元格对应关系）'),
      output: t('写入历史训练库（ML 飞轮）或当前任务实测值（决策中心对照）'),
      next: [{ label: t('去时滞配对'), tab: 'pairing' }]
    }) +
    '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.6;margin-bottom:14px;max-width:760px">' +
      escapeHtml(t('化验报告导入：先为某种化验单格式配置一个「模板」（声明每个指标取自哪个单元格或表头列），之后即可一键解析同格式的报告并写入历史库或当前任务。')) +
    '</div>' +
    '</div>' +
    '<div style="display:flex;gap:16px;align-items:stretch;flex:1;min-height:0">' +
      // 左侧：模板列表卡片（撑到底，列表区内部滚动）
      // 二.5：左卡加宽（260→320）避免「从预制模板」按钮折成两行；标题降一档为次级色（不再过深）
      '<div style="flex:0 0 320px;min-width:280px;border:1px solid var(--border);border-radius:8px;background:var(--bg-primary);overflow:hidden;display:flex;flex-direction:column;min-height:0">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-bottom:1px solid var(--border);background:var(--bg-secondary);flex-shrink:0">' +
          '<span style="font-weight:600;font-size:calc(13px*var(--font-scale));color:var(--text-secondary);white-space:nowrap">' + escapeHtml(t('化验模板')) + '</span>' +
          '<div style="display:flex;gap:6px;flex-shrink:0">' +
            '<button class="gw-btn gw-btn-sm" style="white-space:nowrap" ' + gwAction('dg.labOpenPresetMenu') + ' title="' + escapeHtml(t('从内置开箱模板复制一份再改')) + '">' + escapeHtml(t('从预制模板')) + '</button>' +
            '<button class="gw-btn gw-btn-primary gw-btn-sm" style="white-space:nowrap" ' + gwAction('dg.labOpenCreateModal') + '>+ ' + escapeHtml(t('新建')) + '</button>' +
          '</div>' +
        '</div>' +
        '<div style="padding:10px 12px;flex:1;overflow:auto;min-height:0">' + _labTemplateListHtml() + '</div>' +
      '</div>' +
      // 右侧：操作面板卡片（撑到底，内部滚动）
      '<div style="flex:1;min-width:320px;border:1px solid var(--border);border-radius:8px;background:var(--bg-primary);padding:14px 16px;overflow:auto;min-height:0" id="labDetailPanel">' +
        _labDetailPanelHtml() +
      '</div>' +
    '</div>' +
    '</div>';
  el.innerHTML = html;
  _labLoadImportHistory(_labSelectedTemplateId);  // #8：有选中模板时只显示该模板历史，否则显示全部
}

// #8：化验/历史数据导入历史（化验 writeToHistorian 与 DCS 导入写同一 historian_import_batches 表）。
// templateId 不为 null 时只显示该模板的导入记录
async function _labLoadImportHistory(templateId) {
  var box = document.getElementById('labImportHistory');
  if (!box) return;
  box.innerHTML = '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-muted)">' + t('加载导入历史…') + '</div>';
  var list = [];
  try {
    var r = await window.api.historian.listBatches();
    list = (r && r.ok && Array.isArray(r.data)) ? r.data : (Array.isArray(r) ? r : []);
  } catch (e) { box.innerHTML = '<div style="font-size:calc(12px*var(--font-scale));color:var(--danger)">' + t('导入历史加载失败') + '</div>'; return; }
  // 有选中模板时只显示属于该模板的导入记录
  var filtered = (templateId != null) ? list.filter(function(b) { return b.template_id === templateId; }) : list;
  var titleSuffix = templateId != null ? '' : '';
  var title = '<div style="font-size:calc(12px*var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:8px;display:flex;align-items:center;gap:6px">' + icon('clock', { size: 13 }) + t('导入历史') + ' <span style="color:var(--text-secondary);font-weight:400">(' + filtered.length + ')</span></div>';
  if (!filtered.length) {
    var emptyMsg = templateId != null
      ? t('该模板尚无导入记录。点击「选文件并导入」将化验报告写入历史库。')
      : t('暂无导入记录。用上方模板「选文件并导入」写入历史库后，记录将出现在此（与「文件导入」Tab 的 DCS 导入合并展示）。');
    box.innerHTML = title + '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);line-height:1.6">' + emptyMsg + '</div>';
    return;
  }
  // 无模板过滤时显示模板名称列
  var showTplCol = (templateId == null);
  var rows = filtered.slice(0, 30).map(function(b) {
    var n = (b.sample_count != null ? b.sample_count : b.row_count) || 0;
    var when = (b.imported_at || '').replace('T', ' ').slice(0, 16);
    var tplCell = showTplCol
      ? ('<td style="padding:4px 8px;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-secondary)" title="' + escapeHtml(b.template_name || '') + '">' + escapeHtml(b.template_name || t('无')) + '</td>')
      : '';
    return '<tr>' +
      '<td style="padding:4px 8px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + escapeHtml(b.file_name || '') + '">' + escapeHtml(b.file_name || '—') + '</td>' +
      tplCell +
      '<td class="mono" style="padding:4px 8px;text-align:right">' + n + '</td>' +
      '<td class="mono" style="padding:4px 8px;color:var(--text-secondary)">' + escapeHtml(when) + '</td>' +
      '<td style="padding:4px 8px"><button class="gw-btn gw-btn-xs" ' + gwAction('dg.labShowBatchDetail', b.batch_id || 0, b.file_name || '') + '>' + window.t('明细') + '</button></td>' +
    '</tr>';
  }).join('');
  var tplTh = showTplCol ? ('<th style="padding:4px 8px">' + t('模板') + '</th>') : '';
  box.innerHTML = title +
    '<div style="max-height:220px;overflow:auto"><table class="gw-table w-full text-left" style="font-size:calc(11px*var(--font-scale))">' +
      '<thead class="sticky-head"><tr>' +
        '<th style="padding:4px 8px">' + t('文件') + '</th>' +
        tplTh +
        '<th style="padding:4px 8px;text-align:right">' + t('样本数') + '</th>' +
        '<th style="padding:4px 8px">' + t('导入时间') + '</th>' +
        '<th style="padding:4px 8px"></th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>';
}

window.labShowBatchDetail = async function(batchId, fileName) {
  if (!batchId) return;
  var r;
  try {
    r = await window.api.historian.getBatchDetail(batchId);
  } catch (e) {
    showToast(t('加载失败：') + escapeHtml(gwApiErr(e, t('未知错误'))), 'error'); return;
  }
  if (!r || !r.ok) { showToast(t('加载失败'), 'error'); return; }
  var d = r.data;
  var batch = d.batch;
  var fields = d.fields || [];
  var unmapped = d.unmapped_count || 0;
  var infoHtml =
    '<div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:12px;font-size:calc(12px*var(--font-scale));color:var(--text-secondary);padding-bottom:10px;border-bottom:1px solid var(--border-light)">' +
      '<span>' + t('样本总数') + '：<strong style="color:var(--text-primary)">' + (batch.row_count || 0) + '</strong></span>' +
      (batch.time_from ? '<span>' + t('时间范围') + '：<strong style="color:var(--text-primary);font-family:var(--font-mono);font-size:calc(11px*var(--font-scale))">' + escapeHtml((batch.time_from || '').slice(0,16) + ' ~ ' + (batch.time_to || '').slice(0,16)) + '</strong></span>' : '') +
      (unmapped > 0 ? '<span style="color:var(--warning)">' + t('未映射行') + '：<strong>' + unmapped + '</strong></span>' : '') +
    '</div>';
  var fieldRows = fields.length === 0
    ? '<tr><td colspan="5" style="text-align:center;padding:12px;color:var(--text-muted)">' + t('暂无字段样本') + '</td></tr>'
    : fields.map(function(f) {
        return '<tr>' +
          '<td style="padding:5px 8px;font-size:calc(12px*var(--font-scale));font-weight:500">' + escapeHtml(f.field_name || '—') + '</td>' +
          '<td style="padding:5px 8px;font-family:var(--font-mono);font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(f.field_code) + '</td>' +
          '<td style="padding:5px 8px;text-align:right">' + escapeHtml(f.sample_count) + '</td>' +
          '<td style="padding:5px 8px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml((f.time_from || '').slice(0,16)) + '</td>' +
          '<td style="padding:5px 8px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml((f.time_to || '').slice(0,16)) + '</td>' +
        '</tr>';
      }).join('');
  var tableHtml =
    '<div style="max-height:420px;overflow:auto">' +
      '<table class="gw-table w-full text-left" style="font-size:calc(12px*var(--font-scale))">' +
        '<thead><tr>' +
          '<th style="padding:5px 8px">' + t('字段名称') + '</th>' +
          '<th style="padding:5px 8px">' + t('字段编码') + '</th>' +
          '<th style="padding:5px 8px;text-align:right">' + t('样本数') + '</th>' +
          '<th style="padding:5px 8px">' + t('最早采样') + '</th>' +
          '<th style="padding:5px 8px">' + t('最晚采样') + '</th>' +
        '</tr></thead>' +
        '<tbody>' + fieldRows + '</tbody>' +
      '</table>' +
    '</div>';
  showModal(t('导入明细') + '：' + escapeHtml(fileName), infoHtml + tableHtml, null, true);
};

function _labTemplateListHtml() {
  if (!_labTemplates.length) {
    return '<p style="color:var(--text-secondary);font-size:calc(11px*var(--font-scale));line-height:1.6;margin:4px 0">' + escapeHtml(t('暂无模板，点击「+ 新建」配置一个化验报告格式')) + '</p>';
  }
  var rows = '';
  for (var i = 0; i < _labTemplates.length; i++) {
    var tpl = _labTemplates[i];
    var active = _labSelectedTemplateId === tpl.template_id;
    rows +=
      '<div tabindex="0" role="button" ' + gwAction('dg.labSelectTemplate', tpl.template_id) + ' style="padding:9px 10px;border-radius:6px;cursor:pointer;margin-bottom:6px;transition:background .12s;' +
        'background:' + (active ? 'var(--bg-active,var(--bg-secondary))' : 'transparent') + ';' +
        'border:1px solid ' + (active ? 'var(--accent-color,var(--border))' : 'var(--border)') + '">' +
        '<div style="font-size:calc(12px*var(--font-scale));font-weight:' + (active ? '600' : '500') + ';color:var(--text-primary)">' + escapeHtml(tpl.template_name) + '</div>' +
        '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);margin-top:2px">' + escapeHtml(tpl.file_type) +
          (tpl.enabled ? '' : ' · <span style="color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(t('已禁用')) + '</span>') + '</div>' +
      '</div>';
  }
  return rows;
}

function _labDetailPanelHtml() {
  var historyDiv = '<div id="labImportHistory" style="margin-top:18px;border-top:1px solid var(--border);padding-top:14px"></div>';
  if (!_labSelectedTemplateId) {
    return '<div style="display:flex;align-items:center;justify-content:center;min-height:160px;color:var(--text-secondary);font-size:calc(12px*var(--font-scale))">' +
      escapeHtml(t('← 选择左侧模板查看详情，或点击「新建」配置一个模板')) + '</div>' + historyDiv;
  }
  var tpl = _labTemplates.find(function(t) { return t.template_id === _labSelectedTemplateId; });
  if (!tpl) return historyDiv;
  var mapping = [];
  try { mapping = JSON.parse(tpl.mapping_json); } catch(e) { /* ignore */ }
  var anchor = null;
  if (tpl.anchor_json) { try { anchor = JSON.parse(tpl.anchor_json); } catch(e) { /* ignore */ } }
  var timeCell = (anchor && anchor.sample_time && anchor.sample_time.cell) || '';
  var pointCell = (anchor && anchor.sample_point && anchor.sample_point.cell) || '';

  var anchorHtml = (timeCell || pointCell) ?
    ('<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);margin-bottom:12px">' +
      (timeCell ? escapeHtml(t('采样时间单元格')) + '：<span class="mono">' + escapeHtml(timeCell) + '</span>　' : '') +
      (pointCell ? escapeHtml(t('采样点单元格')) + '：<span class="mono">' + escapeHtml(pointCell) + '</span>' : '') +
    '</div>') : '';

  return (
    // 标题 + 操作按钮
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:12px">' +
      '<span style="font-weight:600;font-size:calc(14px*var(--font-scale));color:var(--text-primary)">' + escapeHtml(tpl.template_name) + '</span>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<button class="gw-btn gw-btn-primary gw-btn-sm" ' + gwAction('dg.labPickAndApply', tpl.template_id) + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('folder', { size: 13 }) + escapeHtml(t('选文件并导入')) + '</button>' +
        '<button class="gw-btn gw-btn-sm" ' + gwAction('dg.labOpenEditModal', tpl.template_id) + '>✎ ' + escapeHtml(t('编辑模板')) + '</button>' +
        '<button class="gw-btn gw-btn-sm" style="color:var(--danger,var(--color-legacy-dc2626))" ' + gwAction('dg.labDeleteTemplate', tpl.template_id) + '>' + escapeHtml(t('删除')) + '</button>' +
      '</div>' +
    '</div>' +
    anchorHtml +
    '<div style="font-size:calc(12px*var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:6px">' + escapeHtml(t('映射规则')) + ' <span style="color:var(--text-secondary);font-weight:400">(' + mapping.length + ')</span></div>' +
    _labMappingTableHtml(mapping) +
    historyDiv
  );
}

function _labMappingTableHtml(mapping) {
  if (!mapping.length) return '<p style="color:var(--text-secondary);font-size:calc(11px*var(--font-scale))">' + escapeHtml(t('尚未配置字段映射')) + '</p>';
  var rows = '';
  for (var i = 0; i < mapping.length; i++) {
    var m = mapping[i];
    var modeLabel = m.mode === 'cell' ? t('固定坐标') : t('表头定位');
    rows +=
      '<tr>' +
        '<td>' + fieldLabel(m.field_code) + '</td>' +
        '<td>' + escapeHtml(modeLabel) + '</td>' +
        '<td class="mono">' + escapeHtml(m.mode === 'cell' ? (m.cell || '') : (m.header || '')) + '</td>' +
      '</tr>';
  }
  return (
    '<div class="table-wrapper">' +
      '<table class="gw-table w-full text-left" style="font-size:calc(11px*var(--font-scale))">' +
        '<thead><tr><th>' + escapeHtml(t('绑定字段')) + '</th><th>' + escapeHtml(t('模式')) + '</th><th>' + escapeHtml(t('坐标 / 表头')) + '</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table>' +
    '</div>'
  );
}

window._labSelectTemplate = function(templateId) {
  _labSelectedTemplateId = templateId;
  // 刷新整个 Tab（左列高亮 + 右侧详情 + 该模板导入历史）
  var el = _dgContent();
  if (el) _labRenderTabContent(el);
};

// ── 新建/编辑模板 Modal ────────────────────────────────────────────────────

window._labOpenCreateModal = function() {
  _labOpenTemplateModal(null);
};

window._labOpenEditModal = function(templateId) {
  var tpl = _labTemplates.find(function(t) { return t.template_id === templateId; });
  _labOpenTemplateModal(tpl || null);
};

// #10 A4①：内置开箱化验模板（声明常见指标 + 单元格/表头映射）。用户「从预制模板」复制一份再按实际报告改。
// 映射坐标为常见示例，须按实际化验单调整；field_code 须已存在于字段字典。
var _LAB_PRESET_TEMPLATES = [
  {
    template_name: '针状焦原料化验报告（开箱模板）',
    file_type: 'xlsx',
    mapping_json: JSON.stringify([
      { field_code: 'feed_density_20', mode: 'cell', cell: 'B5' },
      { field_code: 'feed_sulfur_content', mode: 'cell', cell: 'B6' },
      { field_code: 'feed_ash_content', mode: 'cell', cell: 'B7' },
      { field_code: 'feed_asphaltene', mode: 'cell', cell: 'B8' }
    ]),
    anchor_json: JSON.stringify({ sample_time: { mode: 'cell', cell: 'C2' }, sample_point: { mode: 'cell', cell: 'C3' } })
  },
  {
    template_name: '成品质量报告（开箱模板）',
    file_type: 'xlsx',
    mapping_json: JSON.stringify([
      { field_code: 'CTE_value', mode: 'cell', cell: 'B5' },
      { field_code: 'true_density', mode: 'cell', cell: 'B6' },
      { field_code: 'sulfur_content_product', mode: 'cell', cell: 'B7' },
      { field_code: 'ash_content', mode: 'cell', cell: 'B8' }
    ]),
    anchor_json: JSON.stringify({ sample_time: { mode: 'cell', cell: 'C2' }, sample_point: { mode: 'cell', cell: 'C3' } })
  }
];

window._labOpenPresetMenu = function() {
  var rows = _LAB_PRESET_TEMPLATES.map(function(p, i) {
    var n = 0; try { n = JSON.parse(p.mapping_json).length; } catch (e) { /* ignore */ }
    return '<div class="dg-lab-preset-row" data-preset-idx="' + i + '" style="padding:10px 12px;border:1px solid var(--border);border-radius:6px;cursor:pointer;margin-bottom:8px">' +
      '<div style="font-size:calc(12px*var(--font-scale));font-weight:600;color:var(--text-primary)">' + escapeHtml(t(p.template_name)) + '</div>' +
      '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);margin-top:2px">' + escapeHtml(p.file_type) + ' · ' + t('{n} 个指标映射', { n: n }) + '</div>' +
    '</div>';
  }).join('');
  var body = '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-muted);line-height:1.6;margin-bottom:10px">' +
    escapeHtml(t('选择一个开箱模板复制为新模板，坐标为常见示例，请按实际化验单的单元格/表头调整后保存。')) + '</div>' + rows;
  showModal(t('从预制模板创建'), body, '<button class="gw-btn" ' + gwAction('dg.closeModal') + '>' + t('取消') + '</button>', true);
  // 多事件元素（click 选中 + hover 高亮）：data-action 每元素只支持单一绑定，这里改用
  // addEventListener（showModal 内部同步 appendChild，调用返回后 DOM 节点已就绪，不需等待）。
  var rowEls = document.querySelectorAll('.dg-lab-preset-row');
  for (var i = 0; i < rowEls.length; i++) {
    (function (el) {
      var idx = parseInt(el.getAttribute('data-preset-idx'), 10);
      el.addEventListener('click', function () { window._labCreateFromPreset(idx); });
      el.addEventListener('mouseenter', function () { el.style.background = 'var(--bg-secondary)'; });
      el.addEventListener('mouseleave', function () { el.style.background = 'transparent'; });
    })(rowEls[i]);
  }
};

window._labCreateFromPreset = function(idx) {
  var p = _LAB_PRESET_TEMPLATES[idx];
  if (!p) return;
  closeModal();
  // 传入伪 tpl（无 template_id → 走「创建」），预填映射后用户复核保存
  _labOpenTemplateModal({ template_name: t(p.template_name), mapping_json: p.mapping_json, anchor_json: p.anchor_json });
};

// #B3-1：字段编码下拉——从字段字典渲染「字段名 (field_code)·单位」选项，取代手填。
// 已存映射码若不在当前字典里则补一条保留项，编辑时不丢值。
function _labFieldCodeSelect(selectedCode) {
  var sel = selectedCode || '';
  var found = false;
  var opts = '<option value="">' + escapeHtml(t('— 选择字段 —')) + '</option>';
  (_dgDictFields || []).forEach(function (f) {
    if (f.field_code === sel) found = true;
    opts += '<option value="' + escapeHtml(f.field_code) + '"' + (f.field_code === sel ? ' selected' : '') + '>' +
      escapeHtml(f.field_name + ' (' + f.field_code + ')' + (f.unit ? ' · ' + f.unit : '')) + '</option>';
  });
  if (sel && !found) {
    opts += '<option value="' + escapeHtml(sel) + '" selected>' + escapeHtml(sel + ' ' + t('（未在字段字典）')) + '</option>';
  }
  return '<select class="form-input" data-lab-fc style="width:220px" title="' + escapeHtml(t('选择字段字典中的字段（须已存在）')) + '">' + opts + '</select>';
}

async function _labOpenTemplateModal(tpl) {
  var isEdit = !!(tpl && tpl.template_id);
  // #B3-1：确保字段字典缓存已载（化验 Tab 进入时已 ensureFieldMeta，但 _dgDictFields 仅在映射 Tab 填充），
  // 这里兜底拉取，保证下拉有选项。
  if (!_dgDictFields || _dgDictFields.length === 0) {
    try { var _fr = await window.api.dict.listFields(undefined, _dgProcess || undefined); _dgDictFields = (_fr && _fr.ok && _fr.data) ? _fr.data : (_dgDictFields || []); } catch (e) { /* 离线留空 */ }
  }
  var mapping = [];
  var anchor = { sample_time: { mode: 'cell', cell: '' }, sample_point: { mode: 'cell', cell: '' } };
  if (tpl) {
    try { mapping = JSON.parse(tpl.mapping_json); } catch(e) { /* ignore */ }
    if (tpl.anchor_json) { try { anchor = JSON.parse(tpl.anchor_json); } catch(e) { /* ignore */ } }
  }

  // 每行映射条目 HTML（列宽与下方表头图例对齐）
  function rowHtml(m, idx) {
    return (
      '<div style="display:flex;gap:8px;align-items:center;margin-bottom:6px" data-lab-row="' + idx + '">' +
        _labFieldCodeSelect(m && m.field_code) +
        '<select class="form-input" data-lab-mode style="width:104px">' +
          '<option value="cell"' + ((!m || m.mode === 'cell') ? ' selected' : '') + '>' + escapeHtml(t('固定坐标')) + '</option>' +
          '<option value="header"' + ((m && m.mode === 'header') ? ' selected' : '') + '>' + escapeHtml(t('表头定位')) + '</option>' +
        '</select>' +
        '<input class="form-input" placeholder="' + escapeHtml(t('如 B5 或 表头文字')) + '" value="' + escapeHtml((m && (m.cell || m.header)) || '') + '" data-lab-ref style="flex:1;min-width:120px">' +
        '<button class="gw-btn gw-btn-sm" style="color:var(--danger,var(--color-legacy-dc2626));padding:2px 8px" title="' + escapeHtml(t('删除此行')) + '" ' + gwAction('dg.labRemoveRow') + '>✕</button>' +
      '</div>'
    );
  }

  var rowsHtml = '';
  for (var i = 0; i < mapping.length; i++) rowsHtml += rowHtml(mapping[i], i);

  var labelStyle = 'display:block;font-size:calc(12px*var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:5px';
  var sectionStyle = 'margin-bottom:16px';
  var colHeadStyle = 'font-size:calc(11px*var(--font-scale));color:var(--text-secondary)';

  var bodyHtml =
    '<div style="' + sectionStyle + '">' +
      '<label style="' + labelStyle + '">' + escapeHtml(t('模板名称')) + '</label>' +
      '<input id="labTplName" class="form-input" value="' + escapeHtml((tpl && tpl.template_name) || '') + '" placeholder="' + escapeHtml(t('如：FCC 油浆原料化验报告')) + '" style="width:100%">' +
    '</div>' +
    '<div style="' + sectionStyle + '">' +
      '<label style="' + labelStyle + '">' + escapeHtml(t('字段映射')) + '</label>' +
      '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);line-height:1.6;margin-bottom:8px">' +
        escapeHtml(t('为每个化验指标声明取值位置：固定坐标＝按单元格如 B5 取值；表头定位＝按列标题文字匹配整列、取该列首个有效数值。')) +
      '</div>' +
      // 列头图例（与行内输入框列宽对齐）
      '<div style="display:flex;gap:8px;align-items:center;margin-bottom:4px;padding:0 2px">' +
        '<span style="width:220px;' + colHeadStyle + '">' + escapeHtml(t('字段编码')) + '</span>' +
        '<span style="width:104px;' + colHeadStyle + '">' + escapeHtml(t('模式')) + '</span>' +
        '<span style="flex:1;' + colHeadStyle + '">' + escapeHtml(t('坐标 / 表头文字')) + '</span>' +
        '<span style="width:30px"></span>' +
      '</div>' +
      '<div id="labMappingRows">' + rowsHtml + '</div>' +
      '<button class="gw-btn gw-btn-sm" style="margin-top:6px" ' + gwAction('dg.labAddMappingRow') + '>+ ' + escapeHtml(t('添加字段')) + '</button>' +
    '</div>' +
    '<div style="' + sectionStyle + ';margin-bottom:4px">' +
      '<label style="' + labelStyle + '">' + escapeHtml(t('锚点（可选）')) + '</label>' +
      '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);line-height:1.6;margin-bottom:8px">' +
        escapeHtml(t('指定记录采样时间 / 采样点的单元格，写入历史库时作为该批样本的时间与来源标识。')) +
      '</div>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap">' +
        '<div style="display:flex;align-items:center;gap:8px">' +
          '<span style="' + colHeadStyle + '">' + escapeHtml(t('采样时间单元格')) + '</span>' +
          '<input id="labAnchorTime" class="form-input" value="' + escapeHtml((anchor.sample_time && anchor.sample_time.cell) || '') + '" placeholder="' + escapeHtml(t('如 C2')) + '" style="width:90px">' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:8px">' +
          '<span style="' + colHeadStyle + '">' + escapeHtml(t('采样点单元格')) + '</span>' +
          '<input id="labAnchorPoint" class="form-input" value="' + escapeHtml((anchor.sample_point && anchor.sample_point.cell) || '') + '" placeholder="' + escapeHtml(t('如 C3')) + '" style="width:90px">' +
        '</div>' +
      '</div>' +
    '</div>';

  var footerHtml =
    '<button class="gw-btn" ' + gwAction('dg.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.labSaveTemplate', isEdit ? tpl.template_id : null) + '>' + (isEdit ? t('保存') : t('创建')) + '</button>';

  showModal((isEdit ? t('编辑化验模板') : t('新建化验模板')), bodyHtml, footerHtml, true);
}

window._labAddMappingRow = function() {
  var container = document.getElementById('labMappingRows');
  if (!container) return;
  var idx = container.children.length;
  var div = document.createElement('div');
  div.innerHTML = (
    '<div style="display:flex;gap:8px;align-items:center;margin-bottom:6px" data-lab-row="' + idx + '">' +
      _labFieldCodeSelect('') +
      '<select class="form-input" data-lab-mode style="width:104px">' +
        '<option value="cell" selected>' + escapeHtml(t('固定坐标')) + '</option>' +
        '<option value="header">' + escapeHtml(t('表头定位')) + '</option>' +
      '</select>' +
      '<input class="form-input" placeholder="' + escapeHtml(t('如 B5 或 表头文字')) + '" data-lab-ref style="flex:1;min-width:120px">' +
      '<button class="gw-btn gw-btn-sm" style="color:var(--danger,var(--color-legacy-dc2626));padding:2px 8px" title="' + escapeHtml(t('删除此行')) + '" ' + gwAction('dg.labRemoveRow') + '>✕</button>' +
    '</div>'
  );
  container.appendChild(div.firstChild);
};

window._labSaveTemplate = async function(templateId) {
  var nameEl = document.getElementById('labTplName');
  if (!nameEl || !nameEl.value.trim()) { showToast(t('请填写模板名称'), 'error'); return; }

  var rows = document.querySelectorAll('#labMappingRows [data-lab-row]');
  var mapping = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    var fc = row.querySelector('[data-lab-fc]').value.trim();
    var mode = row.querySelector('[data-lab-mode]').value;
    var ref = row.querySelector('[data-lab-ref]').value.trim();
    if (!fc || !ref) continue;
    var entry = { mode: mode, field_code: fc };
    if (mode === 'cell') { entry.cell = ref.toUpperCase(); } else { entry.header = ref; }
    mapping.push(entry);
  }

  var timeCell = (document.getElementById('labAnchorTime') || {}).value || '';
  var pointCell = (document.getElementById('labAnchorPoint') || {}).value || '';
  var anchor = {
    sample_time: { mode: 'cell', cell: timeCell.trim().toUpperCase() },
    sample_point: { mode: 'cell', cell: pointCell.trim().toUpperCase() },
  };

  var token = await _dgRequestToken();
  if (!token) return;

  var params = {
    template_name: nameEl.value.trim(),
    mapping_json: JSON.stringify(mapping),
    anchor_json: JSON.stringify(anchor),
    enabled: 1,
  };
  if (templateId) params.template_id = templateId;

  var r = await window.api.labReport.upsertTemplate(params, token);
  if (r.ok) {
    showToast(templateId ? t('模板已保存') : t('模板已创建'), 'success');
    closeModal();
    await _dgRenderLabTab();
  } else {
    showToast(gwApiErr(r, t('保存失败')), 'error');
  }
};

// ── 删除模板 ────────────────────────────────────────────────────────────────

window._labDeleteTemplate = async function(templateId) {
  var token = await _dgRequestToken();
  if (!token) return;
  showConfirmModal(
    t('删除该化验模板后无法恢复，确认删除？'),
    async function() {
      var r = await window.api.labReport.deleteTemplate(templateId, token);
      if (r.ok) {
        showToast(t('已删除'), 'success');
        if (_labSelectedTemplateId === templateId) _labSelectedTemplateId = null;
        await _dgRenderLabTab();
      } else {
        showToast(gwApiErr(r, t('删除失败')), 'error');
      }
    },
    true
  );
};

// ── 选文件并解析导入 ────────────────────────────────────────────────────────

window._labPickAndApply = async function(templateId) {
  var r = await window.api.labReport.pickFile();
  if (!r.ok || !r.data) return;
  var filePath = r.data;
  _labSelectedFilePath = filePath;

  // 先预览解析结果
  showToast(t('正在解析化验报告…'), 'info');
  var pr = await window.api.labReport.applyAndPreview(filePath, _labGetTemplateMappingById(templateId), _labGetTemplateAnchorById(templateId));
  if (!pr.ok) { showToast(gwApiErr(pr, t('解析失败')), 'error'); return; }

  var applied = pr.data;
  _labShowApplyPreviewModal(filePath, templateId, applied);
};

function _labGetTemplateMappingById(templateId) {
  var tpl = _labTemplates.find(function(t) { return t.template_id === templateId; });
  if (!tpl) return [];
  try { return JSON.parse(tpl.mapping_json); } catch(e) { return []; }
}

function _labGetTemplateAnchorById(templateId) {
  var tpl = _labTemplates.find(function(t) { return t.template_id === templateId; });
  if (!tpl || !tpl.anchor_json) return null;
  try { return JSON.parse(tpl.anchor_json); } catch(e) { return null; }
}

function _labShowApplyPreviewModal(filePath, templateId, applied) {
  var valRows = '';
  for (var i = 0; i < applied.fieldValues.length; i++) {
    var fv = applied.fieldValues[i];
    valRows += '<tr><td>' + fieldLabel(fv.field_code) + '</td><td class="mono">' + escapeHtml(fv.value) + '</td></tr>';
  }
  var failRows = '';
  for (var j = 0; j < applied.failures.length; j++) {
    var fl = applied.failures[j];
    failRows += '<tr><td>' + fieldLabel(fl.field_code) + '</td><td style="color:var(--error)">' + escapeHtml(fl.reason) + '</td></tr>';
  }

  var bodyHtml =
    '<div style="margin-bottom:8px;font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
      t('文件：') + escapeHtml(filePath) +
      (applied.sampledAt ? '　' + t('采样时间：') + escapeHtml(applied.sampledAt) : '') +
    '</div>' +
    '<div style="font-weight:600;font-size:calc(12px*var(--font-scale));margin-bottom:4px">' + t('成功解析 {n} 个字段', { n: applied.fieldValues.length }) + '</div>' +
    '<div style="max-height:200px;overflow-y:auto;margin-bottom:10px">' +
      '<table class="gw-table w-full text-left" style="font-size:calc(11px*var(--font-scale))">' +
        // 二.6：表头固定，仅数据区随容器滚动
        '<thead class="sticky-head"><tr><th>' + t('字段') + '</th><th>' + t('值') + '</th></tr></thead>' +
        '<tbody>' + valRows + '</tbody>' +
      '</table>' +
    '</div>' +
    (applied.failures.length ? (
      '<div style="font-weight:600;font-size:calc(12px*var(--font-scale));color:var(--warning);margin-bottom:4px;display:flex;align-items:center;gap:4px">' + icon('alert', { size: 13, color: 'var(--warning)' }) + t('解析失败 {n} 个字段', { n: applied.failures.length }) + '</div>' +
      '<div style="max-height:120px;overflow-y:auto;margin-bottom:10px">' +
        '<table class="gw-table w-full text-left" style="font-size:calc(11px*var(--font-scale))">' +
          '<thead class="sticky-head"><tr><th>' + t('字段') + '</th><th>' + t('原因') + '</th></tr></thead>' +
          '<tbody>' + failRows + '</tbody>' +
        '</table>' +
      '</div>'
    ) : '') +
    // #10 A4②：写入去向显式化 + 下游用途说明
    '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + t('选择写入目标：') + '</div>' +
    '<ul style="margin:0 0 4px;padding-left:18px;font-size:calc(11px*var(--font-scale));color:var(--text-muted);line-height:1.6">' +
      '<li>' + t('写入历史库 → 进入 ML 训练数据池，驱动模型训练飞轮与相似工况检索。') + '</li>' +
      '<li>' + t('写入当前任务 → 作为该任务的实测值，供决策中心与预测值对照。') + '</li>' +
    '</ul>';
  bodyHtml += '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:10px 0;font-size:calc(11px*var(--font-scale))">' +
    '<label>' + t('源时区') + ' <select id="labSourceTimezone" class="form-input" style="width:auto"><option value="Asia/Shanghai">Asia/Shanghai</option><option value="Asia/Tokyo">Asia/Tokyo</option><option value="UTC">UTC</option></select></label>' +
    '<label>' + t('质量码') + ' <select id="labQualityCode" class="form-input" style="width:auto"><option value="good">good</option><option value="suspect">suspect</option><option value="bad">bad</option></select></label>' +
    '<label><input id="labUnitsConfirmed" type="checkbox"> ' + t('已核验源文件单位与受控映射一致') + '</label></div>';

  var tpl = _labTemplates.find(function(t) { return t.template_id === templateId; });
  var footerHtml =
    '<button class="gw-btn" ' + gwAction('dg.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="gw-btn" ' + gwAction('dg.labDoWriteHistorian', filePath, templateId) + '>' + t('写入历史库') + '</button>' +
    '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.labDoWriteTaskModal', filePath, templateId) + '>' + t('写入当前任务') + '</button>';

  showModal(t('化验报告解析预览'), bodyHtml, footerHtml);
}

var _labPendingDataContract = null;

window._labDoWriteHistorian = async function(filePath, templateId) {
  var token = await _dgRequestToken();
  if (!token) return;
  var contract = _labDataContract(filePath, null);
  if (!contract) return;
  closeModal();
  var r = await window.api.labReport.writeToHistorian(filePath, templateId, contract, token);
  if (r.ok) {
    showToast(window.t('已写入历史库，batch_id=') + r.data.batchId + window.t('，共 ') + r.data.count + window.t(' 条'), 'success');
    _labLoadImportHistory(templateId);  // 刷新该模板的导入历史
  } else {
    showToast(gwApiErr(r, window.t('写入历史库失败')), 'error');
  }
};

window._labDoWriteTaskModal = function(filePath, templateId) {
  // 先关闭预览 modal，再弹任务选择
  _labPendingDataContract = _labDataContract(filePath, null);
  if (!_labPendingDataContract) return;
  closeModal();
  setTimeout(async function() {
    var taskRes = await window.api.task.list({ page: 1, pageSize: 20, status: 'draft' });
    var tasks = (taskRes.ok ? taskRes.data.items : []) || [];
    if (!tasks.length) {
      showToast(window.t('没有处于「草稿」状态的任务，请先创建任务'), 'error');
      return;
    }
    var opts = '<option value="">' + t('-- 请选择 --') + '</option>';
    for (var i = 0; i < tasks.length; i++) {
      opts += '<option value="' + escapeHtml(tasks[i].task_id) + '">[' + escapeHtml(tasks[i].task_code) + '] ' + escapeHtml(tasks[i].task_name) + '</option>';
    }
    showModal(
      t('写入任务'),
      '<div style="margin-bottom:8px;font-size:calc(12px*var(--font-scale))">' + t('选择要写入数据的任务（仅显示草稿任务）') + '</div>' +
      '<select id="labWriteTaskSel" class="form-input" style="width:100%">' + opts + '</select>',
      '<button class="gw-btn" ' + gwAction('dg.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.labDoWriteTask', filePath, templateId) + '>' + t('确认写入') + '</button>'
    );
  }, 220);
};

window._labDoWriteTask = async function(filePath, templateId) {
  var sel = document.getElementById('labWriteTaskSel');
  var taskId = sel && parseInt(sel.value, 10);
  if (!taskId) { showToast(window.t('请选择任务'), 'error'); return; }
  var token = await _dgRequestToken();
  if (!token) return;
  var contract = _labPendingDataContract;
  if (!contract) { showToast(t('请先核验源文件单位与受控映射一致'), 'error'); return; }
  contract.sourceBatchOrCycle = String(taskId);
  closeModal();
  var r = await window.api.labReport.writeToTask(taskId, filePath, templateId, contract, token);
  _labPendingDataContract = null;
  if (r.ok) {
    var msg = window.t('已写入 ') + r.data.written + window.t(' 个字段');
    if (r.data.notFound && r.data.notFound.length) msg += '；' + r.data.notFound.length + window.t(' 个字段在任务中未找到');
    if (r.data.failures && r.data.failures.length) msg += '；' + r.data.failures.length + window.t(' 个字段解析失败');
    showToast(msg, 'success');
  } else {
    showToast(gwApiErr(r, window.t('写入任务失败')), 'error');
  }
};

function _labDataContract(filePath, sourceBatchOrCycle) {
  var units = document.getElementById('labUnitsConfirmed');
  if (!units || !units.checked) { showToast(t('请先核验源文件单位与受控映射一致'), 'error'); return null; }
  var tz = document.getElementById('labSourceTimezone');
  var quality = document.getElementById('labQualityCode');
  return { sourceSystem: 'lab_report', sourceRecord: filePath, sourceTimezone: tz ? tz.value : '', qualityCode: quality ? quality.value : '', unitsConfirmed: true, sourceBatchOrCycle: sourceBatchOrCycle };
}

// ═══════════════════════════════════════════════════════════════════════════
// Tab 8：数据质量（V6.0 H2 —— H-04 质量看板 + H-03 训练准入门）
//
// 数据全部来自 H1 已落库的评估结果（data_quality_assessments/events），本 Tab
// **不重算质量**、不造新指标。三层披露（规则 #16）：
//   L1 = 准入结论一句话；L2 = 六格证据卡（完整率/综合分/异常点/失效仪表/缺失化验/等级分布）；
//   L3 = 右侧抽屉「逐实体等级与阻断原因」（一次点击可达，不主动打扰）。
// 人语优先（规则 #14①）：字段一律显中文名，field_code 作次要标注。
// ═══════════════════════════════════════════════════════════════════════════

var _dgQ = {
  dash: null,          // 看板聚合结果
  admission: null,     // 准入判定结果
  purpose: 'FORMAL',   // FORMAL | RESEARCH
  candidateId: '',     // '' = 不绑定训练候选（按当前范围自查）
  candidates: [],      // ready 训练候选清单
  loading: false,
};

var _DG_GRADE_TAGS = { A: 'tag-success', B: 'tag-calling', C: 'tag-warning', D: 'tag-danger', UNASSESSED: 'tag-draft' };
var _DG_GRADE_LABELS = {
  A: 'A（放行）', B: 'B（需专家批准）', C: 'C（禁正式训练）', D: 'D（全面禁止）', UNASSESSED: '未评估',
};

function _dgGradeTag(grade) {
  var g = String(grade || 'UNASSESSED').toUpperCase();
  var cls = _DG_GRADE_TAGS[g] || 'tag-draft';
  return '<span class="gw-tag ' + cls + '"><span class="dot"></span>' + escapeHtml(t(_DG_GRADE_LABELS[g] || g)) + '</span>';
}

// 比率上屏：分数是 0..1 无量纲评分（非仪表读数），按整百分比显示；无数据显“—”不用 0 冒充。
function _dgPct(x) {
  if (x === null || x === undefined || !isFinite(x)) return '—';
  return Math.round(parseFloat(x) * 100) + '%';
}

function _dgQStatCard(label, value, hint) {
  return '<div class="data-panel" style="flex:1;min-width:150px;padding:10px 12px">' +
    '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-muted);margin-bottom:4px">' + escapeHtml(label) + '</div>' +
    '<div style="font-size:calc(19px*var(--font-scale));font-weight:600;color:var(--text-primary)">' + value + '</div>' +
    (hint ? '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);margin-top:3px">' + escapeHtml(hint) + '</div>' : '') +
  '</div>';
}

// container 可选：见 _dgRenderMappingTab 顶部注释，原地质量面板复用同一实现。
async function _dgRenderQualityTab(container) {
  var el = container || _dgContent();
  if (!el) return;
  el.innerHTML =
    _dgIntroCard({
      what: t('数据质量看板 + 训练准入门：看清这批数据好不好，以及它能不能进模型训练'),
      input: t('数据质量门已评估落库的结果——完整性、时间一致性、数值范围、变化率、仪表质量码、校准状态、单位一致性和物料平衡'),
      output: t('A 放行 · B 专家批准后放行 · C 禁正式训练 · D 全面禁止；批准动作留痕入审计哈希链'),
      next: [{ tab: 'import', label: t('去导入数据') }]
    }) +
    '<div id="dgQBody">' + '<div class="loading"><div class="spinner"></div><p>' + escapeHtml(t('正在汇总数据质量…')) + '</p></div>' + '</div>';
  await _dgQualityReload();
}

async function _dgQualityReload() {
  var body = document.getElementById('dgQBody');
  if (!body) return;
  _dgQ.loading = true;
  try {
    var dr = await window.api.dataQuality.dashboard({ processCode: _dgProcess || null });
    if (!dr || !dr.ok) { body.innerHTML = gwEmpty({ icon: 'alert', title: t('读取数据质量失败'), desc: gwApiErr(dr, t('未知错误')) }); return; }
    _dgQ.dash = dr.data;

    var cr = await window.api.dataQuality.candidates({ processCode: _dgProcess || null, status: 'ready' });
    _dgQ.candidates = (cr && cr.ok && cr.data) ? cr.data : [];
    if (_dgQ.candidateId && !_dgQ.candidates.some(function (c) { return String(c.id) === String(_dgQ.candidateId); })) {
      _dgQ.candidateId = ''; // 候选已被消费/驳回 → 回落到范围自查
    }

    var ar = await window.api.dataQuality.admission({
      purpose: _dgQ.purpose,
      processCode: _dgProcess || null,
      candidateId: _dgQ.candidateId ? parseInt(_dgQ.candidateId, 10) : null,
      entities: _dgQ.dash.scopeEntities || [],
    });
    _dgQ.admission = (ar && ar.ok) ? ar.data : null;
    body.innerHTML = _dgQualityBodyHtml(ar && ar.ok ? null : gwApiErr(ar, t('准入判定失败')));
  } finally {
    _dgQ.loading = false;
  }
}

function _dgQualityBodyHtml(admissionError) {
  var d = _dgQ.dash;
  if (!d) return gwEmpty({ icon: 'alert', title: t('暂无数据质量结果') });
  if (d.assessedEntities === 0) {
    return _dgQualityAdmissionCard(admissionError) +
      gwEmpty({
        icon: 'upload',
        title: t('尚无数据质量评估记录'),
        desc: t('导入 DCS / 化验文件后，数据质量门会对各位号时序做八维检查并评级 A–D，结果在此汇总。'),
        action: '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.switchTab', 'import') + '>' + escapeHtml(t('去导入数据')) + '</button>'
      });
  }
  return _dgQualityAdmissionCard(admissionError) + _dgQualityStatsHtml(d) + _dgQualityListsHtml(d);
}

// ── L1：准入结论卡（含用途 / 候选选择 + 专家批准入口）─────────────────────────
function _dgQualityAdmissionCard(admissionError) {
  var a = _dgQ.admission;
  var purposeOpts =
    '<option value="FORMAL"' + (_dgQ.purpose === 'FORMAL' ? ' selected' : '') + '>' + escapeHtml(t('正式训练（产出可晋级模型）')) + '</option>' +
    '<option value="RESEARCH"' + (_dgQ.purpose === 'RESEARCH' ? ' selected' : '') + '>' + escapeHtml(t('研发训练（不得晋级）')) + '</option>';
  var candOpts = '<option value="">' + escapeHtml(t('不绑定候选（按当前范围自查）')) + '</option>' +
    _dgQ.candidates.map(function (c) {
      var label = '#' + c.id + ' · ' + (c.processCode || t('未标工艺')) + ' · ' + (c.createdAt || '').slice(0, 16) +
        (c.reviewedBy ? ' · ' + t('已批准') : '');
      return '<option value="' + escapeHtml(String(c.id)) + '"' + (String(_dgQ.candidateId) === String(c.id) ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
    }).join('');

  var l1 = admissionError
    ? '<div style="color:var(--danger);font-size:calc(13px*var(--font-scale))">' + escapeHtml(admissionError) + '</div>'
    : (a ? '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
        _dgGradeTag(a.grade) +
        '<span style="font-size:calc(14px*var(--font-scale));font-weight:600;color:var(--text-primary)">' + escapeHtml(t(a.reason)) + '</span>' +
      '</div>' +
      '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
        escapeHtml(t('判定依据：{n} 个实体的最新质量评估，取最差等级；未评估 {u} 个；规则版本 {v}', {
          n: (a.entities || []).length, u: a.unassessedCount, v: a.ruleVersion })) +
        ((_dgQ.dash && _dgQ.dash.scopeEntitiesTruncated) ? '　' + escapeHtml(t('（范围实体超过 500 条，仅取前 500 条判定）')) : '') +
      '</div>'
      : '');

  var actions = '';
  if (a && a.decision === 'PENDING_APPROVAL') {
    actions = _dgQ.candidateId
      ? '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.qApprove') + '>' + escapeHtml(t('专家批准进正式训练')) + '</button>'
      : '<span style="font-size:calc(11px*var(--font-scale));color:var(--warning)">' + escapeHtml(t('批准须绑定训练候选（留痕对象），请在上方选择候选后再批准')) + '</span>';
  } else if (a && a.approval && a.approval.approved) {
    actions = '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' +
      escapeHtml(t('已由 {who} 于 {when} 批准：{note}', {
        who: a.approval.approvedBy || '—', when: (a.approval.approvedAt || '').slice(0, 19), note: a.approval.note || '—' })) + '</span>';
  }

  return '<div class="data-panel" style="padding:12px 14px;margin-bottom:12px">' +
    '<div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;margin-bottom:10px">' +
      '<div><label style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(t('训练用途')) + '</label>' +
        '<select class="gw-select" style="min-width:220px" ' + gwAction.on('change', 'dg.qSetPurpose') + '>' + purposeOpts + '</select></div>' +
      '<div><label style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(t('训练候选（留痕对象）')) + '</label>' +
        '<select class="gw-select" style="min-width:280px" ' + gwAction.on('change', 'dg.qSetCandidate') + '>' + candOpts + '</select></div>' +
      '<button class="gw-btn" ' + gwAction('dg.qOpenDetail') + '>' + escapeHtml(t('技术全文')) + '</button>' +
      // R30：质量例外此前只能看不能处理。这里是它们的处理入口（管理员 + 二次验证）。
      '<button class="gw-btn" ' + gwAction('dg.qOpenResolve') + '>' + escapeHtml(t('处理质量例外')) + '</button>' +
    '</div>' +
    l1 +
    (actions ? '<div style="margin-top:10px">' + actions + '</div>' : '') +
  '</div>';
}

// ── L2：六格证据卡 ───────────────────────────────────────────────────────────
function _dgQualityStatsHtml(d) {
  var g = d.gradeDistribution || { A: 0, B: 0, C: 0, D: 0 };
  var gradeValue = ['A', 'B', 'C', 'D'].map(function (k) {
    return '<span style="margin-right:8px;font-size:calc(13px*var(--font-scale))">' + escapeHtml(k) + ' ' + (g[k] || 0) + '</span>';
  }).join('');
  var lab = d.missingLab || { labFieldsTotal: 0, neverAssessed: 0, withGaps: [] };
  return '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px">' +
    _dgQStatCard(t('数据完整率'), escapeHtml(_dgPct(d.completenessRate)), t('{n} 个实体的最新评估均值', { n: d.assessedEntities })) +
    _dgQStatCard(t('综合质量分'), escapeHtml(_dgPct(d.overallScore)), t('有效维度等权平均')) +
    _dgQStatCard(t('异常点'), escapeHtml(String((d.anomalies.critical || 0) + (d.anomalies.major || 0))),
      t('阻断级 {c} · 严重 {m} · 轻微 {n}', { c: d.anomalies.critical || 0, m: d.anomalies.major || 0, n: d.anomalies.minor || 0 })) +
    _dgQStatCard(t('失效仪表'), escapeHtml(String((d.failingInstruments || []).length)), t('卡死 / 质量码 bad / 校准过期 / 分辨率不足')) +
    _dgQStatCard(t('缺失化验'), escapeHtml(lab.neverAssessed + ' / ' + lab.labFieldsTotal),
      t('化验字段中尚无质量评估的个数（{n} 个字段有缺失事件）', { n: (lab.withGaps || []).length })) +
    _dgQStatCard(t('批次等级分布'), gradeValue, t('{n} 个批次分组（含未绑定批次）', { n: (d.batchGradeDistribution || []).length })) +
  '</div>';
}

// ── 明细：失效仪表 / 异常类型 / 批次等级分布 ─────────────────────────────────
function _dgQualityListsHtml(d) {
  var cellStyle = 'padding:6px 8px;border-bottom:1px solid var(--border)';
  var thStyle = cellStyle + ';color:var(--text-muted);font-size:calc(11px*var(--font-scale));text-align:left;font-weight:600';

  var instRows = (d.failingInstruments || []).map(function (r) {
    return '<tr>' +
      '<td style="' + cellStyle + '">' + escapeHtml(r.fieldName || r.fieldCode) +
        '<span style="color:var(--text-muted);margin-left:6px;font-size:calc(11px*var(--font-scale))">' + escapeHtml(r.fieldCode) + '</span></td>' +
      '<td style="' + cellStyle + '">' + escapeHtml((r.reasons || []).map(function (x) { return t(x); }).join('、')) + '</td>' +
      '<td style="' + cellStyle + '">' + escapeHtml(String(r.events)) + '</td>' +
      '<td style="' + cellStyle + '">' + escapeHtml((r.lastSeenAt || '').slice(0, 19)) + '</td>' +
    '</tr>';
  }).join('');

  var evtRows = ((d.anomalies && d.anomalies.topEventTypes) || []).map(function (r) {
    return '<tr>' +
      '<td style="' + cellStyle + '">' + escapeHtml(t(_dgQEventLabel(r.eventType))) + '</td>' +
      '<td style="' + cellStyle + '">' + escapeHtml(t(r.severity === 'critical' ? '阻断' : r.severity === 'major' ? '严重' : '轻微')) + '</td>' +
      '<td style="' + cellStyle + '">' + escapeHtml(String(r.count)) + '</td>' +
    '</tr>';
  }).join('');

  var batchRows = (d.batchGradeDistribution || []).map(function (r) {
    return '<tr>' +
      '<td style="' + cellStyle + '">' + escapeHtml(r.batchId || t('未绑定批次')) + '</td>' +
      '<td style="' + cellStyle + '">' + _dgGradeTag(r.worstGrade) + '</td>' +
      '<td style="' + cellStyle + '">' + escapeHtml('A ' + r.A + ' · B ' + r.B + ' · C ' + r.C + ' · D ' + r.D) + '</td>' +
    '</tr>';
  }).join('');

  var panel = function (title, subtitle, head, rows, emptyText) {
    return '<div class="data-panel" style="padding:12px 14px;margin-bottom:12px">' +
      '<div style="font-size:calc(13px*var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:2px">' + escapeHtml(title) + '</div>' +
      '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-muted);margin-bottom:8px">' + escapeHtml(subtitle) + '</div>' +
      (rows
        ? '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:calc(12px*var(--font-scale))">' +
            '<thead><tr>' + head.map(function (h) { return '<th style="' + thStyle + '">' + escapeHtml(h) + '</th>'; }).join('') + '</tr></thead>' +
            '<tbody>' + rows + '</tbody></table></div>'
        : '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(emptyText) + '</div>') +
    '</div>';
  };

  return panel(t('失效仪表'), t('按未解决的卡死/质量码/校准/分辨率事件聚合，指名到字段'),
      [t('字段'), t('原因'), t('事件数'), t('最近发生')], instRows, t('本范围未检出失效仪表迹象')) +
    panel(t('异常点类型分布'), t('最新评估下未解决的异常事件按类型排序'),
      [t('异常类型'), t('严重度'), t('条数')], evtRows, t('本范围无未解决异常事件')) +
    panel(t('批次等级分布'), t('按质量评估关联的生产批次分组；未绑定生产批次的评估单独列示'),
      [t('批次'), t('最差等级'), t('等级构成')], batchRows, t('暂无批次分组'));
}

// 事件类型 → 人语（规则 #14①：编码不直接上屏当主信息）。
var _DG_Q_EVENT_LABELS = {
  // V6.7 J24：取值域以 data-quality-gate-service 的 eventType 字面量为准，
  // 新增类型必须同批登记中文名（门会逐个比对，漏一个即红）。
  quality_no_data: '序列没有任何数据点',
  quality_insufficient_timestamps: '有效时间戳不足，无法评估',
  timing_invalid_timestamp: '时间戳无效',
  completeness_null: '数据缺失（空值占比）',
  completeness_gap: '时间轴断段缺失',
  timing_out_of_order: '时间戳乱序',
  timing_duplicate_ts: '重复时间戳',
  timing_clock_phase_offset: '采样时刻偏离栅格（疑时钟偏差）',
  range_hard_violation: '越绝对物理极值',
  range_soft_violation: '越正常区间（疑漂移/非典型工况）',
  rate_step_exceeded: '相邻点跳变超允许变化率',
  quality_code_bad: '仪表质量码 bad',
  quality_code_suspect: '仪表质量码 suspect',
  calibration_expired: '仪表校准过期',
  calibration_due: '仪表校准临近到期',
  // V6.7 J24：真机实测 262 条质量例外里 145 条是这一类（最多的一类），此前直接上屏英文码。
  calibration_unknown: '仪表校准状态未登记',
  unit_missing: '单位缺失',
  unit_mismatch: '单位不一致',
  unit_unregistered: '单位未登记',
  detector_flatline: '信号卡死（连续等值）',
  detector_quantization_integer: '分辨率不足（整数化）',
  detector_quantization_levels: '分辨率不足（档位过少）',
  detector_mad_outlier: '稳健突跳（MAD）',
  detector_missing_segmented: '成段缺失',
  detector_missing_random: '随机缺失',
};
function _dgQEventLabel(type) { return _DG_Q_EVENT_LABELS[type] || String(type || ''); }

// ── L3：技术全文抽屉（逐实体等级 + 阻断原因清单）──────────────────────────────
window.dgQOpenDetail = function () {
  var a = _dgQ.admission;
  if (!a) { showToast(t('暂无准入判定结果'), 'error'); return; }
  var cell = 'padding:5px 8px;border-bottom:1px solid var(--border)';
  var entRows = (a.entities || []).map(function (e) {
    return '<tr>' +
      '<td style="' + cell + '">' + escapeHtml(e.entityId) +
        '<span style="color:var(--text-muted);margin-left:6px;font-size:calc(11px*var(--font-scale))">' + escapeHtml(e.entityType) + '</span></td>' +
      '<td style="' + cell + '">' + _dgGradeTag(e.grade) + '</td>' +
      '<td style="' + cell + '">' + escapeHtml(_dgPct(e.overallScore)) + '</td>' +
      '<td style="' + cell + '">' + escapeHtml(String(e.blockingEvents)) + '</td>' +
      '<td style="' + cell + '">' + escapeHtml((e.assessedAt || '').slice(0, 19)) + '</td>' +
    '</tr>';
  }).join('');
  var blockRows = (a.blockers || []).map(function (b) {
    return '<li style="margin-bottom:6px;line-height:1.6">' +
      '<strong>' + escapeHtml(t(_dgQEventLabel(b.eventType))) + '</strong>' +
      '<span style="color:var(--text-muted);margin-left:6px">' + escapeHtml(b.fieldCode || b.entityId) + '</span>' +
      '<div style="color:var(--text-secondary);font-size:calc(11px*var(--font-scale))">' + escapeHtml(b.message) + '</div>' +
    '</li>';
  }).join('');
  gwDrawer({
    title: t('训练准入技术全文'),
    subtitle: t('规则版本 {v} · 用途 {p}', { v: a.ruleVersion, p: t(a.purpose === 'FORMAL' ? '正式训练' : '研发训练') }),
    width: '620px',
    body:
      '<div style="margin-bottom:12px">' + _dgGradeTag(a.grade) +
        '<span style="margin-left:8px;font-size:calc(13px*var(--font-scale))">' + escapeHtml(t(a.reason)) + '</span></div>' +
      '<div style="font-size:calc(12px*var(--font-scale));font-weight:600;margin-bottom:6px">' + escapeHtml(t('逐实体等级')) + '</div>' +
      (entRows
        ? '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:calc(12px*var(--font-scale))"><tbody>' + entRows + '</tbody></table></div>'
        : '<div style="color:var(--text-secondary);font-size:calc(12px*var(--font-scale))">' + escapeHtml(t('本次判定没有实体（范围内无评估记录）')) + '</div>') +
      '<div style="font-size:calc(12px*var(--font-scale));font-weight:600;margin:14px 0 6px">' + escapeHtml(t('阻断原因清单')) + '</div>' +
      (blockRows ? '<ul style="padding-left:18px;margin:0">' + blockRows + '</ul>'
        : '<div style="color:var(--text-secondary);font-size:calc(12px*var(--font-scale))">' + escapeHtml(t('无未解决的严重/阻断级事件')) + '</div>')
  });
};

window.dgQSetPurpose = function (value) {
  _dgQ.purpose = value === 'RESEARCH' ? 'RESEARCH' : 'FORMAL';
  _dgQualityReload();
};

window.dgQSetCandidate = function (value) {
  _dgQ.candidateId = value || '';
  _dgQualityReload();
};

// 专家批准：理由必填 + 二次验证（op=training.admission.approve，一次性消费）+ 审计入链。
window.dgQApprove = function () {
  if (!_dgQ.candidateId) { showToast(t('请先选择训练候选（批准需留痕对象）'), 'error'); return; }
  showModal(
    t('专家批准 B 级数据进正式训练'),
    '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7;margin-bottom:10px">' +
      escapeHtml(t('批准后该训练候选可用于正式训练。批准人、时间与理由会写入候选记录并入审计哈希链，事后不可篡改。仅 B 级数据可批准——C/D 级与未评估数据不能用批准放行。')) + '</div>' +
    '<label style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);display:block;margin-bottom:4px">' + escapeHtml(t('批准理由（必填）')) + '</label>' +
    '<textarea id="dgQApproveNote" class="form-input" rows="3" style="width:100%" placeholder="' + escapeHtml(t('例如：缺口集中在停车时段，不影响稳态样本；已与工艺确认可用')) + '"></textarea>',
    '<button class="gw-btn" ' + gwAction('dg.closeModal') + '>' + escapeHtml(t('取消')) + '</button>' +
    '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.qApproveConfirm') + '>' + escapeHtml(t('确认批准')) + '</button>'
  );
};

window.dgQApproveConfirm = async function () {
  var box = document.getElementById('dgQApproveNote');
  var note = box ? String(box.value || '').trim() : '';
  if (!note) { showToast(t('请填写批准理由'), 'error'); return; }
  var candidateId = parseInt(_dgQ.candidateId, 10);
  if (!candidateId) { showToast(t('请先选择训练候选（批准需留痕对象）'), 'error'); return; }
  var token = await requestCapabilityToken('training.admission.approve',
    t('批准 B 级数据进正式训练会放行数据质量门，请输入密码确认'));
  if (!token) return;
  closeModal();
  var r = await window.api.dataQuality.approveTraining(candidateId, note, token);
  if (r && r.ok) {
    showToast(t('已批准：候选 #{id} 可用于正式训练', { id: candidateId }), 'success');
    _dgQualityReload();
    if (window.GwPipelineShell) window.GwPipelineShell.notifyMutation();
  } else {
    showToast(gwApiErr(r, t('批准失败')), 'error');
  }
};

// ── R30：质量例外处理抽屉 ────────────────────────────────────────────────────
// 三年语料里 99% 的例外挂在导入回执/字段序列上、没有生产批次绑定，批次卡上的处理
// 入口够不着它们。这里按"未处理"列出并勾选处理；处理结论以选择为主，"其他"才填文字。
window.dgQOpenResolve = async function () {
  var r = null;
  try { r = await window.api.dataQuality.listEvents({ resolved: false, limit: 200 }); } catch (e) { r = null; }
  if (!r || !r.ok) { showToast(gwApiErr(r, t('读取质量例外失败')), 'error'); return; }
  var events = r.data || [];
  var cell = 'padding:5px 8px;border-bottom:1px solid var(--border)';
  var rows = events.map(function (e) {
    return '<tr>' +
      '<td style="' + cell + '"><input type="checkbox" data-dgq-id="' + escapeHtml(String(e.id)) + '"></td>' +
      '<td style="' + cell + '">' + escapeHtml(t(_dgQEventLabel(e.event_type))) + '</td>' +
      '<td style="' + cell + '">' + escapeHtml(window.HumanLabels.enumLabel('severity', e.severity)) + '</td>' +
      '<td style="' + cell + '">' + escapeHtml(e.field_code || '—') + '</td>' +
      '<td style="' + cell + '">' + escapeHtml((e.created_at || '').slice(0, 19)) + '</td>' +
    '</tr>';
  }).join('');
  gwDrawer({
    title: t('处理质量例外'),
    subtitle: t('只列出未处理的例外（最多 200 条）；处理会写入处理人、处理时刻与审计留痕'),
    width: '680px',
    body: (rows
      ? '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:calc(12px*var(--font-scale))">' +
        '<thead><tr>' +
        ['', t('例外类型'), t('严重度'), t('字段'), t('发生时间')].map(function (h) {
          return '<th style="text-align:left;padding:5px 8px;border-bottom:1px solid var(--border)">' + escapeHtml(h) + '</th>';
        }).join('') + '</tr></thead><tbody>' + rows + '</tbody></table></div>'
      : '<div style="color:var(--text-secondary);font-size:calc(12px*var(--font-scale))">' + escapeHtml(t('当前没有未处理的质量例外')) + '</div>') +
      (rows
        ? '<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
          '<select class="gw-select" id="dgQResolveReason" style="min-width:280px">' +
          '<option value="' + escapeHtml(t('已复核原始数据，判定为可接受偏差')) + '">' + escapeHtml(t('已复核原始数据，判定为可接受偏差')) + '</option>' +
          '<option value="' + escapeHtml(t('已重新采集并覆盖异常数据')) + '">' + escapeHtml(t('已重新采集并覆盖异常数据')) + '</option>' +
          '<option value="' + escapeHtml(t('已按偏差处理流程闭环')) + '">' + escapeHtml(t('已按偏差处理流程闭环')) + '</option>' +
          '<option value="__other__">' + escapeHtml(t('其他（请补充说明）')) + '</option>' +
          '</select>' +
          '<input class="form-input" id="dgQResolveNote" style="min-width:280px" placeholder="' + escapeHtml(t('选择"其他"时填写处理说明')) + '">' +
          '<button class="gw-btn gw-btn-primary" ' + gwAction('dg.qResolveConfirm') + '>' + escapeHtml(t('标记已处理')) + '</button>' +
          '</div>'
        : '')
  });
};

window.dgQResolveConfirm = async function () {
  var boxes = document.querySelectorAll('input[data-dgq-id]');
  var ids = [];
  for (var i = 0; i < boxes.length; i++) {
    if (boxes[i].checked) ids.push(String(boxes[i].getAttribute('data-dgq-id')));
  }
  if (!ids.length) { showToast(t('请先勾选要处理的质量例外'), 'error'); return; }
  var reasonEl = document.getElementById('dgQResolveReason');
  var reason = reasonEl ? String(reasonEl.value || '') : '';
  var noteEl = document.getElementById('dgQResolveNote');
  var note = noteEl ? String(noteEl.value || '').trim() : '';
  if (reason === '__other__') {
    if (!note) { showToast(t('选择"其他"时必须填写处理说明'), 'error'); return; }
    reason = note;
  } else if (note) {
    reason = reason + '：' + note;
  }
  if (!reason) { showToast(t('请选择处理结论'), 'error'); return; }
  var token = await requestCapabilityToken('data.quality.event.resolve',
    t('处理质量例外会改变未解决例外计数并影响训练准入口径，请输入密码确认'));
  if (!token) return;
  var r = await window.api.dataQuality.resolveEvents(ids, reason, token);
  if (r && r.ok) {
    showToast(t('已处理 {n} 条质量例外。', { n: r.data.resolved }), 'success');
    _dgQualityReload();
    if (window.GwPipelineShell) window.GwPipelineShell.notifyMutation();
  } else {
    showToast(gwApiErr(r, t('处理质量例外失败')), 'error');
  }
};

// B4: 状态记忆
window['getPageState_page-data-gateway'] = function() {
  return { tab: _dgActiveTab };
};
window['applyPageState_page-data-gateway'] = function(s) {
  if (!s) return;
  if (s.tab) { _dgActiveTab = s.tab; renderDataGateway(); }
};

// ═══════════════════════════════════════════════════════════════════════════
// P1-4 事件委托注册（CSP unsafe-inline 摘除）—— 全部转调本文件既有全局函数，
// 不在此处重写业务逻辑。用到原内联 `this` 的一律改用 handler 的 el 参数。
// ═══════════════════════════════════════════════════════════════════════════
gwRegisterActions({
  'dg.setProcess': function (el) { window.dgSetProcess(el.value); },
  'dg.introGo': function (el) { window.dgIntroGo(el); },
  'dg.toggleAdvanced': function () { window.dgToggleAdvanced(); },
  'dg.showAdvanced': function () { window.dgShowAdvanced(); },
  'dg.hideAdvanced': function () { window.dgHideAdvanced(); },
  'dg.pipelineStartImport': function () { window.dgPipelineStartImport(); },
  'dg.pipelineExportTemplates': function () { window.dgPipelineExportTemplates(); },
  'dg.pipelineSwitchView': function (view) { window.dgPipelineSwitchView(view); },
  'dg.pipelinePickLims': function () { window.dgPipelinePickLims(); },
  'dg.pipelineSubmitLimsRules': function () { window.dgPipelineSubmitLimsRules(); },
  'dg.pipelineRefreshLimsPreview': function () { window.dgPipelineRefreshLimsPreview(); },
  'dg.pipelineImportLims': function () { window.dgPipelineImportLims(); },
  'dg.pipelineRecognizeHandover': function () { window.dgPipelineRecognizeHandover(); },
  'dg.pipelinePreviewMesErp': function () { window.dgPipelinePreviewMesErp(); },
  'dg.pipelineRunAlignment': function () { window.dgPipelineRunAlignment(); },
  'dg.pipelineUseLimsCandidate': function (index) { window.dgPipelineUseLimsCandidate(index); },
  'dg.switchTab': function (key) { window.dgSwitchTab(key); },
  'dg.pickFile': function () { window.dgPickFile(); },
  'dg.doImport': function () { window.dgDoImport(); },
  'dg.reprocessUnmapped': function (batchId) { window.dgReprocessUnmapped(batchId); },
  'dg.gotoSteady': function (batchId) { window.dgGotoSteady(batchId); },
  'dg.deleteBatch': function (batchId) { window.dgDeleteBatch(batchId); },
  'dg.locateMappingRow': function (el) { window._dgLocateMappingRow(el.value); },
  'dg.saveMapping': function () { window.dgSaveMapping(); },
  'dg.importMappingCsv': function () { window.dgImportMappingCsv(); },
  'dg.checkMappingTemplate': function () { window.dgCheckMappingTemplate(); },
  'dg.saveMappingTemplate': function () { window.dgSaveMappingTemplate(); },
  'dg.disableMappingTemplate': function (id) { window.dgDisableMappingTemplate(id); },
  'dg.toggleMapping': function (id) { window.dgToggleMapping(id); },
  'dg.deleteMapping': function (id) { window.dgDeleteMapping(id); },
  'dg.mapPageDelta': function (delta) { _dgMapPage += delta; window._dgRenderMappingList(null, null); },
  'dg.setSteadyBatch': function () { window.dgReloadWindows(); },
  'dg.detectWindows': function () { window.dgDetectWindows(); },
  'dg.toggleAllWindows': function (el) { window.dgToggleAllWindows(el.checked); },
  'dg.confirmSelected': function (mode) { window.dgConfirmSelected(mode); },
  'dg.rejectSelected': function () { window.dgRejectSelected(); },
  'dg.selectText': function (el) { el.select(); },
  'dg.browseResetWindow': function () { window.dgBrowseResetWindow(); },
  'dg.browseQuery': function () { window.dgBrowseQuery(); },
  'dg.browseFindSimilar': function () { window.dgBrowseFindSimilar(); },
  'dg.vioReplay': function () { window.dgVioReplay(); },
  'dg.vioShowDetail': function (fieldCode) { window.dgVioShowDetail(fieldCode); },
  'dg.vioCreateTask': function () { window.dgVioCreateTask(); },
  'dg.pairTurnPage': function (which, delta) { window._dgPairTurnPage(which, delta); },
  'dg.pairPreview': function () { window.dgPairPreview(); },
  'dg.pairCommit': function () { window.dgPairCommit(); },
  'dg.pairToggleOne': function (el) { window.dgPairToggleOne(el.getAttribute('data-k'), el.checked); },
  'dg.pairToggleAll': function (el) { window.dgPairToggleAll(el.checked); },
  'dg.labOpenPresetMenu': function () { window._labOpenPresetMenu(); },
  'dg.labOpenCreateModal': function () { window._labOpenCreateModal(); },
  'dg.labShowBatchDetail': function (batchId, fileName) { window.labShowBatchDetail(batchId, fileName); },
  'dg.labSelectTemplate': function (templateId) { window._labSelectTemplate(templateId); },
  'dg.labPickAndApply': function (templateId) { window._labPickAndApply(templateId); },
  'dg.labOpenEditModal': function (templateId) { window._labOpenEditModal(templateId); },
  'dg.labDeleteTemplate': function (templateId) { window._labDeleteTemplate(templateId); },
  'dg.labRemoveRow': function (el) { el.closest('[data-lab-row]').remove(); },
  'dg.labAddMappingRow': function () { window._labAddMappingRow(); },
  'dg.closeModal': function () { closeModal(); },
  'dg.labSaveTemplate': function (templateId) { window._labSaveTemplate(templateId); },
  'dg.labDoWriteHistorian': function (filePath, templateId) { window._labDoWriteHistorian(filePath, templateId); },
  'dg.labDoWriteTaskModal': function (filePath, templateId) { window._labDoWriteTaskModal(filePath, templateId); },
  'dg.labDoWriteTask': function (filePath, templateId) { window._labDoWriteTask(filePath, templateId); },
  // V6.0 H2：数据质量看板 + 训练准入
  'dg.qSetPurpose': function (el) { window.dgQSetPurpose(el.value); },
  'dg.qSetCandidate': function (el) { window.dgQSetCandidate(el.value); },
  'dg.qOpenDetail': function () { window.dgQOpenDetail(); },
  'dg.qOpenResolve': function () { window.dgQOpenResolve(); },
  'dg.qResolveConfirm': function () { window.dgQResolveConfirm(); },
  'dg.qApprove': function () { window.dgQApprove(); },
  'dg.qApproveConfirm': function () { window.dgQApproveConfirm(); },
});
