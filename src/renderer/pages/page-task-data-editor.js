// ============================================================
// 任务数据编辑 — 依赖: app.js 核心工具函数
// ============================================================

// ── 字段分级 + 图谱节点映射（录入页全局缓存，每次进入编辑器刷新）──────────────
// _editorFieldClassMap: field_code → { classification: 'A'|'B'|'C', external_send_allowed }
// _editorGraphNodeMap:  field_code → 完整节点对象
// _editorGraphNodeById: node_id    → 完整节点对象（解析边对端用）
// _editorGraphEdges:    全部边数组（计算节点上下游用）
var _editorFieldClassMap = {};
var _editorGraphNodeMap = {};
var _editorGraphNodeById = {};
var _editorGraphEdges = [];
// _editorAreaDefMap / _editorStageDefMap: area_code/stage_code → 中文名称（图谱字典管理种子数据）
var _editorAreaDefMap = {};
var _editorStageDefMap = {};
// P0-A3：操作周期关联（_editorCycleContext = cycle:getContext 派生展示信息；_editorCyclesInProgress = 当前工艺进行中周期，供关联选择器）
var _editorCycleContext = window.GwFeatureModules.taskDataEditorState.get('cycleContext');
var _editorCyclesInProgress = [];

// ── 任务向导模式（第 2 步：操作员瘦身）──────────────────────────────────────────
// 把"一屏全摊开"的专家式录入改造为操作员可用的「① 导入装置 → ② 录入数据 → ③ 提交分析」三步向导。
// _editorWizardMode: null=默认开（V6.8 S2-1：对所有角色，不再只给操作员）；true/false=用户手动覆盖（顶栏切换）。
var _editorWizardMode = null;
var _wizardStep = window.GwFeatureModules.taskDataEditorState.get('wizardStep');     // 当前步（1/2/3）
var _wizardTaskId = window.GwFeatureModules.taskDataEditorState.get('wizardTaskId'); // 步状态归属任务（切任务时重置步）
var _wizardActive = false; // 本次渲染是否启用了三步向导（供 renderTaskDataEditor 决定是否应用步态）
function _isEditorWizardMode() {
  if (_editorWizardMode !== null) return _editorWizardMode;
  return true;
}
// 各步的标题 + 大白话引导（操作员一眼知道现在该干什么）
var _WIZARD_STEPS = [
  { key: 1, label: '导入装置', guide: '先从工艺图谱选择本次要分析的装置范围，系统会自动把进料口/设备/采样点/产品口归类成待填项。' },
  { key: 2, label: '录入数据', guide: '把各测点的实际数值填进去（可从历史库取数、拍照识别或粘贴日志）。填得越全，分析越准。' },
  { key: 3, label: '提交分析', guide: '确认必填项已齐全，点「提交分析」。之后到「分析任务中心」即可看到 AI 的红/绿决策卡。' }
];

// 区域/工段代码 → 中文名称（找不到则原样返回代码，保证零回归）
function _editorAreaLabel(code) {
  if (!code) return code;
  return _editorAreaDefMap[code] ? (_editorAreaDefMap[code] + '（' + code + '）') : code;
}
function _editorStageLabel(code) {
  if (!code) return code;
  return _editorStageDefMap[code] ? (_editorStageDefMap[code] + '（' + code + '）') : code;
}
// ⑦ 装置区域/工段在任务里展示用名称：优先图谱字典中文名（修复历史导入把编码当名称存的旧数据），
// 其次用存储的名称（且与编码不同时才用），最后回退编码。
function _editorAreaDisplayName(area) {
  if (!area) return '';
  if (_editorAreaDefMap[area.area_code]) return _editorAreaDefMap[area.area_code];
  if (area.area_name && area.area_name !== area.area_code) return area.area_name;
  return area.area_code || area.area_name || '';
}
function _editorStageDisplayName(stage) {
  if (!stage) return '';
  if (_editorStageDefMap[stage.stage_code]) return _editorStageDefMap[stage.stage_code];
  if (stage.stage_name && stage.stage_name !== stage.stage_code) return stage.stage_name;
  return stage.stage_code || stage.stage_name || '';
}

// 节点类型 → emoji 图标 + 中文名（与「工艺图谱」页保持一致）
// 设备类型 → 标签（图标改由 window.pidMiniSymbol(node_type) 按 P&ID 符号渲染，不再存 emoji）
var _EDITOR_NODE_TYPE_META = {
  'reactor':        { label: t('反应器') },
  'tank':           { label: t('储罐') },
  'heat-exchanger': { label: t('换热器') },
  'pump':           { label: t('泵') },
  'valve':          { label: t('阀门') },
  'sensor':         { label: t('传感器/仪表') },
  'unit':           { label: t('操作单元') },
};
function _editorNodeTypeMeta(nt) {
  return _EDITOR_NODE_TYPE_META[nt] || { label: nt || t('节点') };
}
var _EDITOR_EDGE_TYPE_LABEL = { material: '物料流', energy: '能量流', signal: '信号流' };
var _EDITOR_EDGE_TYPE_COLOR = { material: 'var(--color-legacy-10b981)', energy: 'var(--color-legacy-f59e0b)', signal: 'var(--color-legacy-3b82f6)' };

// 字段分级徽章（无分级时返回空串，默认按 B 类处理但不强标注）
function _fieldClsBadge(fieldCode) {
  if (!fieldCode) return '';
  var info = _editorFieldClassMap[fieldCode];
  if (!info || !info.classification) return '';
  var cls = String(info.classification).toUpperCase();
  if (cls !== 'A' && cls !== 'B' && cls !== 'C') return '';
  var titles = {
    A: 'A 类 · 可逆脱敏（经 Capability 验证可还原原值）',
    B: 'B 类 · 不可逆脱敏（保留脱敏代号，不还原）',
    C: 'C 类 · 强制屏蔽（不外发，不参与模型分析）',
  };
  return ' <span class="field-cls-badge cls-' + cls + '" title="' + t(titles[cls]) + '" ' +
    'style="font-size:calc(9px * var(--font-scale));padding:0 5px;line-height:15px;vertical-align:middle">' + cls + '</span>';
}

// 图谱节点绑定标签（字段未绑定到全厂图谱节点时返回空串；可点击查看拓扑详情）
function _graphNodeTag(fieldCode) {
  if (!fieldCode) return '';
  var node = _editorGraphNodeMap[fieldCode];
  if (!node) return '';
  var meta = _editorNodeTypeMeta(node.node_type);
  var shown = node.node_code || node.display_name || '';
  var fullLabel = (node.node_code ? node.node_code + ' ' : '') + (node.display_name || '') + ' · ' + meta.label;
  return ' <span ' + gwAction('tde.showEditorGraphNode', fieldCode) + ' ' +
    'title="' + t('已绑定全厂工艺图谱节点：' + escapeHtml(fullLabel) + t('（点击查看上下游拓扑）')) + '" ' +
    'style="font-size:calc(9px * var(--font-scale));padding:0 6px;line-height:16px;border-radius:8px;vertical-align:middle;cursor:pointer;' +
    'background:rgba(0,180,216,0.14);color:var(--color-status-info,#00B4D8);white-space:nowrap;border:1px solid rgba(0,180,216,0.3)">' +
    window.pidMiniSymbol(node.node_type, { size: 11 }) + ' ' + escapeHtml(shown) + '</span>';
}

// S-16：inline 提示自动淡出（N ms 后 opacity→0 再 display:none，不影响 showToast）
function _autoFadeHint(el, ms) {
  if (!el) return;
  var t0 = setTimeout(function() {
    el.style.transition = 'opacity 0.5s';
    el.style.opacity = '0';
    setTimeout(function() { if (el.parentNode) el.style.display = 'none'; }, 500);
  }, ms);
  el._autoFadeTimer = t0;
}

// S-5d：数值型输入框校验——非法文本值给出红框（.input-error），合法或空则移除。
function _validateNumericInput(input) {
  var v = input.value.trim();
  if (v === '') { input.classList.remove('input-error'); return; }
  var n = parseFloat(v);
  if (isNaN(n)) { input.classList.add('input-error'); } else { input.classList.remove('input-error'); }
}

// 数值+单位合体输入控件：单位作为框内后缀，校验态（绿/红）由 checkInputRange 给框上色。
// inputHtml 为已构造好的 <input>（其 data-tde-* 委托的 input 事件经 checkInputRange 负责着色）。
function _valueUnitBox(inputHtml, unit) {
  return '<div class="value-unit-box">' + inputHtml +
    (unit ? '<span class="vu-unit">' + escapeHtml(unit) + '</span>' : '') +
  '</div>';
}

// 指标字段卡统一外壳：取代原料/中间/产品三区的宽表。卡内恒为三段竖排——
//   ① .mfc-name  指标名（恒两行高、超长省略，长短都对齐）
//   ② .mfc-meta  元信息行（分级徽章 / 上下限 / 图谱标签 / 外发 / 时序等，单行定高）
//   ③ bodyHtml   值区（单值 .mfc-body / 双值 .mfc-dual）
// 由 .metric-grid（auto-fill）让大屏自动多列、窄屏单列。
// 【#B3-6】此前名+徽章+极值全挤在单行 .mfc-label（min-height 仅 2.8em、可继续撑高），名称长短
//   导致换行行数 1~3 不一、下方值区起始高度漂移→同行卡片值框错位。现拆「名称行/元信息行」两段
//   各自定高，所有卡片内部结构等高，值框严格对齐。metaHtml 可为空（无元信息时不渲染该行）。
// needsFill：未填时打 data-needs-fill，使「只看未填」过滤同样作用于本区。
// nameTitle：名称纯文本，恒单行省略后供悬停看全名（可选）。
function _metricFieldCard(nameHtml, metaHtml, bodyHtml, needsFill, nameTitle) {
  return '<div class="metric-field-card"' + (needsFill ? ' data-needs-fill="1"' : '') + '>' +
    '<div class="mfc-name"' + (nameTitle ? ' title="' + escapeHtml(nameTitle) + '"' : '') + '>' + nameHtml + '</div>' +
    (metaHtml ? '<div class="mfc-meta">' + metaHtml + '</div>' : '') +
    bodyHtml +
  '</div>';
}

// 加载分级矩阵 + 图谱节点/边映射（失败静默，徽章直接不显示，零回归）
async function _loadEditorOverlayMaps() {
  try {
    var fields = await window.api.field.listAll();
    var clsMap = {};
    (fields || []).forEach(function(f) {
      if (f && f.field_code) clsMap[f.field_code] = { classification: f.classification, external_send_allowed: f.external_send_allowed };
    });
    _editorFieldClassMap = clsMap;
  } catch (e) { _editorFieldClassMap = {}; }
  try {
    // graph:listNodes 经 ipcOk 包裹为 { ok, data }，需解包；兼容裸数组
    var nodesRes = await window.api.graph.listNodes();
    var nodes = (nodesRes && nodesRes.data) ? nodesRes.data : (Array.isArray(nodesRes) ? nodesRes : []);
    var nodeMap = {};
    var byId = {};
    nodes.forEach(function(n) {
      if (!n) return;
      if (n.node_id) byId[n.node_id] = n;
      if (n.linked_field_code) nodeMap[n.linked_field_code] = n;
    });
    _editorGraphNodeMap = nodeMap;
    _editorGraphNodeById = byId;
  } catch (e) { _editorGraphNodeMap = {}; _editorGraphNodeById = {}; }
  try {
    var edgesRes = await window.api.graph.listEdges();
    _editorGraphEdges = (edgesRes && edgesRes.data) ? edgesRes.data : (Array.isArray(edgesRes) ? edgesRes : []);
  } catch (e) { _editorGraphEdges = []; }
  try {
    // 区域/工段字典（中文名称），用于「从工艺图谱导入」面板与节点详情面板把 PREP/COKE 等代码翻译为中文
    var areaRes = await window.api.graph.listAreaDefs();
    var areaDefs = (areaRes && areaRes.data) ? areaRes.data : (Array.isArray(areaRes) ? areaRes : []);
    var areaMap2 = {};
    areaDefs.forEach(function(a) { if (a && a.area_code) areaMap2[a.area_code] = a.area_name || a.area_code; });
    _editorAreaDefMap = areaMap2;
  } catch (e) { _editorAreaDefMap = {}; }
  try {
    var stageRes = await window.api.graph.listStageDefs();
    var stageDefs = (stageRes && stageRes.data) ? stageRes.data : (Array.isArray(stageRes) ? stageRes : []);
    var stageMap2 = {};
    stageDefs.forEach(function(s) { if (s && s.stage_code) stageMap2[s.stage_code] = s.stage_name || s.stage_code; });
    _editorStageDefMap = stageMap2;
  } catch (e) { _editorStageDefMap = {}; }
}

// 本页的周期选择始终使用和创建页相同的具名工艺读口，不能退回全局列表。
var _editorCycleSession = null;
async function _taskCycleChoices(code) {
  if (!code) return [];
  var r = await window.api.cycle.listInProgress(code);
  if (!r || r.ok !== true || !Array.isArray(r.data)) throw new Error();
  var seen = new Set();
  r.data.forEach(function(c) {
    if (!c || !Number.isSafeInteger(c.cycle_id) || c.cycle_id <= 0 || seen.has(c.cycle_id) ||
        c.ended_at != null || (c.process_code != null && c.process_code !== code)) throw new Error();
    seen.add(c.cycle_id);
  });
  return r.data;
}

async function _loadEditorCycleData(detail) {
  var task = detail.task, actor = currentUserInfo, uid = actor && actor.id;
  var view = _editorCycleSession = {
    id: task.id, code: (task.process_code || '').trim(), status: task.task_status,
    current: function() {
      return view === _editorCycleSession && currentEditTaskId === task.id &&
        currentPage === 'page-task-data-editor' && !!actor && actor === currentUserInfo && actor.id === uid;
    }
  };
  var context = null, choices = [], failed = false;
  try {
    if (task.cycle_id != null) {
      var cc = await window.api.cycle.getContext(task.cycle_id, task.cycle_phase_hours);
      if (!view.current()) return false;
      if (!cc || cc.ok !== true || !cc.data || !cc.data.node_id) throw new Error();
      context = cc.data;
    }
    choices = await _taskCycleChoices(view.code);
  } catch (_) { failed = true; }
  if (!view.current()) return false;
  view.failed = failed;
  _editorCycleContext = context;
  _editorCyclesInProgress = choices;
  return !failed;
}

// ── 弹出某字段绑定节点的拓扑详情（节点信息 + 上下游边）──────────────────────────
window.showEditorGraphNode = function(fieldCode) {
  var node = _editorGraphNodeMap[fieldCode];
  if (!node) { showToast(t('该字段未绑定图谱节点'), 'info'); return; }
  var meta = _editorNodeTypeMeta(node.node_type);

  // 计算上下游边
  var outEdges = _editorGraphEdges.filter(function(e) { return e.from_node === node.node_id; });
  var inEdges  = _editorGraphEdges.filter(function(e) { return e.to_node === node.node_id; });

  function edgeRow(e, dir) {
    var otherId = dir === 'out' ? e.to_node : e.from_node;
    var other = _editorGraphNodeById[otherId] || {};
    var otherName = (other.node_code ? other.node_code + ' ' : '') + (other.display_name || otherId);
    var typeLabel = t(_EDITOR_EDGE_TYPE_LABEL[e.edge_type]) || e.edge_type || t('流');
    var color = e.is_feedback_loop ? 'var(--color-legacy-f43f5e)' : (_EDITOR_EDGE_TYPE_COLOR[e.edge_type] || 'var(--color-legacy-10b981)');
    var arrow = dir === 'out' ? t('→ 输出至') : t('← 输入自');
    var extra = [];
    if (e.flow_quantity != null) extra.push(e.flow_quantity + (e.flow_unit ? ' ' + e.flow_unit : ''));
    if (e.medium) extra.push(t('介质:') + e.medium);
    if (e.is_feedback_loop) extra.push(t('反馈回路'));
    return '<div style="display:flex;flex-direction:column;gap:2px;padding:6px 0;border-bottom:1px solid var(--border)">' +
      '<div style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale))">' +
        '<span style="color:' + color + ';white-space:nowrap">' + arrow + '</span>' +
        '<span style="color:var(--text-primary);font-weight:500">' + escapeHtml(otherName) + '</span>' +
        '<span style="color:var(--text-muted);font-size:calc(10px * var(--font-scale))">[' + escapeHtml(typeLabel) + ']</span>' +
      '</div>' +
      (extra.length ? '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);padding-left:4px">' + escapeHtml(extra.join(' · ')) + '</div>' : '') +
    '</div>';
  }

  function infoRow(label, val) {
    return '<div style="display:flex;gap:8px;font-size:calc(12px * var(--font-scale));padding:3px 0">' +
      '<span style="color:var(--text-muted);width:72px;flex-shrink:0">' + label + '</span>' +
      '<span style="color:var(--text-primary);word-break:break-all">' + val + '</span></div>';
  }

  var constraints = null;
  if (node.physical_constraints_json) {
    try { constraints = JSON.parse(node.physical_constraints_json); } catch (e) { /* ignore */ }
  }

  var html = '<div style="font-size:calc(13px * var(--font-scale))">' +
    // 节点头部
    '<div style="display:flex;align-items:center;gap:10px;padding-bottom:10px;margin-bottom:10px;border-bottom:1px solid var(--border)">' +
      '<span style="display:inline-flex;align-items:center;color:var(--text-secondary)">' + window.pidMiniSymbol(node.node_type, { size: 22 }) + '</span>' +
      '<div>' +
        '<div style="font-weight:600;font-size:calc(14px * var(--font-scale));color:var(--text-primary)">' + escapeHtml(node.display_name || node.node_id) + '</div>' +
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(meta.label) + (node.node_code ? ' · ' + escapeHtml(node.node_code) : '') + '</div>' +
      '</div>' +
    '</div>' +
    // 基本信息
    infoRow(t('关联字段'), '<code style="font-size:calc(12px * var(--font-scale));color:var(--color-status-info,#00B4D8)">' + escapeHtml(fieldCode) + '</code>') +
    (node.parent_area_code ? infoRow(t('所属区域'), escapeHtml(_editorAreaLabel(node.parent_area_code))) : '') +
    (node.z != null ? infoRow(t('高程 Z'), node.z + ' m') : '') +
    (node.unit ? infoRow(t('单位'), escapeHtml(node.unit)) : '') +
    (constraints ? infoRow(t('物理约束'), '<span style="font-size:calc(12px * var(--font-scale))">' + escapeHtml(Object.keys(constraints).map(function(k){return k + '=' + constraints[k];}).join('，')) + '</span>') : '') +
    // 上下游
    '<div style="margin-top:14px;font-weight:600;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + t('上下游连接（') + (inEdges.length + outEdges.length) + '）</div>' +
    (inEdges.length + outEdges.length === 0
      ? '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);padding:6px 0">' + t('该节点暂无连接的物流/能流/信号边') + '</div>'
      : (inEdges.map(function(e){ return edgeRow(e, 'in'); }).join('') + outEdges.map(function(e){ return edgeRow(e, 'out'); }).join(''))) +
  '</div>';

  // ⚠ showModal 第三参是 footer HTML 字符串（app.js:498），传对象数组会渲染成
  //   "[object Object]" 且按钮无事件。按钮一律走 gwAction 委托。
  var footer =
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('关闭') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('tde.jumpToGraphNode', node.node_id) + '>' + t('在工艺图谱中查看') + '</button>';
  showModal(icon('git-network', {size:16}) + ' ' + t('工艺图谱节点：') + escapeHtml(node.display_name || node.node_id), html, footer);
};

// 跳转到「工艺图谱」页并自动选中该节点（图谱页加载完成后消费 pending）
window.editorJumpToGraphNode = function(nodeId) {
  window._pgPendingSelectNodeId = nodeId || null;
  window._pgReturnToEditor = true;  // Q4：标记从数据编辑器跳入，图谱页显示「返回编辑器」按钮
  if (typeof switchPage === 'function') switchPage('page-process-graph');
};

// 构建「图谱绑定概览」横幅：统计本任务字段中已绑定图谱节点的覆盖情况
function _buildGraphBindingOverview(detail) {
  // 收集本任务出现的全部字段编码
  var codes = [];
  (detail.raw_material_metrics || []).forEach(function(m) { if (m.field_code) codes.push(m.field_code); });
  (detail.process_metric_values || []).forEach(function(m) { if (m.field_code) codes.push(m.field_code); });
  (detail.stage_result_values || []).forEach(function(r) { if (r.result_code) codes.push(r.result_code); });
  (detail.product_result_values || []).forEach(function(p) { if (p.field_code) codes.push(p.field_code); });

  var total = codes.length;
  // 去重后取已绑定节点的字段
  var seen = {};
  var boundNodes = [];
  codes.forEach(function(c) {
    if (seen[c]) return;
    seen[c] = true;
    var node = _editorGraphNodeMap[c];
    if (node) boundNodes.push({ fieldCode: c, node: node });
  });

  // 无任何绑定 → 不显示横幅（零干扰）
  if (boundNodes.length === 0) return '';

  var uniqueTotal = Object.keys(seen).length;
  var pct = uniqueTotal > 0 ? Math.round(boundNodes.length / uniqueTotal * 100) : 0;

  var chips = boundNodes.map(function(b) {
    var meta = _editorNodeTypeMeta(b.node.node_type);
    var shown = b.node.node_code || b.node.display_name || '';
    return '<span ' + gwAction('tde.showEditorGraphNode', b.fieldCode) + ' ' +
      'title="' + t('点击查看「' + escapeHtml(b.node.display_name || '') + t('」的上下游拓扑')) + '" ' +
      'style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:12px;cursor:pointer;font-size:calc(12px * var(--font-scale));' +
      'background:rgba(0,180,216,0.12);color:var(--color-status-info,#00B4D8);border:1px solid rgba(0,180,216,0.3);white-space:nowrap">' +
      window.pidMiniSymbol(b.node.node_type, { size: 12 }) + ' ' + escapeHtml(shown) + '</span>';
  }).join('');

  return '<div style="margin-bottom:14px;padding:12px 16px;background:linear-gradient(135deg,rgba(0,180,216,0.08),rgba(0,180,216,0.02));' +
    'border:1px solid rgba(0,180,216,0.25);border-radius:8px">' +
    '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">' +
      '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--text-primary);display:inline-flex;align-items:center;gap:5px">' + icon('link',{size:13}) + ' ' + t('工艺图谱绑定概览') + '</span>' +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--color-status-info,#00B4D8);font-weight:600">' + boundNodes.length + ' / ' + uniqueTotal + t(' 个指标已挂接全厂拓扑（') + pct + '%）</span>' +
      '<div style="flex:1"></div>' +
      ((typeof isPageAllowedForCurrentRole === 'function' && !isPageAllowedForCurrentRole('page-process-graph')) ? '' : '<button class="btn btn-outline btn-sm" ' + gwAction('tde.openTaskOnGraph') + ' style="white-space:nowrap;font-size:calc(12px * var(--font-scale))" title="' + t('把这次任务的数据画到流程图上，可按时间回放') + '">' + t('在流程图上查看本任务数据') + '</button>') +
      '<button class="btn btn-outline btn-sm" ' + gwAction('tde.editorJumpToGraphNode') + ' style="white-space:nowrap;font-size:calc(12px * var(--font-scale))">' + t('打开工艺图谱 →') + '</button>' +
    '</div>' +
    '<div style="display:flex;gap:6px;flex-wrap:wrap">' + chips + '</div>' +
    '<div style="margin-top:8px;font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('分析时这些节点的上下游子图将自动注入大模型上下文（{{process_graph}}）。点击任意节点查看其物流/能流连接。') + '</div>' +
  '</div>';
}

// 构建「关联操作周期」卡片：展示/编辑本任务关联的周期（注入 cycle_phase_hours / run_length_days 上下文）
// 已关联 → 显示周期标识 + 所属节点 + 周期内时长/运行天数 + 修改/解除按钮
// 未关联但存在进行中周期 → 轻量提示可选关联
// 均无 → 不显示（零干扰）
function _buildCycleAssociationCard(detail) {
  var task = detail.task;
  if (_editorCycleSession && _editorCycleSession.failed) {
    return '<div class="data-panel" id="editorCycleCard" role="alert">' +
      escapeHtml(t('无法读取所选工艺的操作周期')) + ' <button class="btn btn-outline btn-sm" ' +
      gwAction('tde.retryCycleRead', task.id) + '>' + t('重试') + '</button></div>';
  }
  if (task.cycle_id != null && _editorCycleContext && Object.keys(_editorCycleContext).length > 0) {
    var cc = _editorCycleContext;
    var node = cc.node_id ? _editorGraphNodeById[cc.node_id] : null;
    var nodeLabel = node ? ((node.node_code ? node.node_code + ' ' : '') + (node.display_name || cc.node_id)) : (cc.node_id || '');
    var parts = [];
    if (cc.cycle_phase_hours != null) parts.push(t('周期内 {h} 小时', { h: cc.cycle_phase_hours }));
    if (cc.run_length_days != null) parts.push(t('自检修已运行 {d} 天', { d: cc.run_length_days }));
    return '<div id="editorCycleCard" style="margin-bottom:14px;padding:10px 16px;background:linear-gradient(135deg,rgba(245,158,11,0.08),rgba(245,158,11,0.02));' +
      'border:1px solid rgba(245,158,11,0.25);border-radius:8px">' +
      '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
        '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--text-primary);display:inline-flex;align-items:center;gap:6px">' + icon('clock',{size:13}) + t('关联操作周期') + '</span>' +
        '<span style="font-size:calc(12px * var(--font-scale));color:var(--color-legacy-f59e0b);font-weight:600">' + escapeHtml(cycleTypeLabel(cc.cycle_type)) + ' #' + (cc.cycle_no != null ? cc.cycle_no : '—') + '</span>' +
        (nodeLabel ? '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">@ ' + escapeHtml(nodeLabel) + '</span>' : '') +
        (parts.length ? '<span class="mono" style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(parts.join(' · ')) + '</span>' : '') +
        '<div style="flex:1"></div>' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('tde.editorOpenCycleAssocModal', task.id) + ' style="white-space:nowrap;font-size:calc(11px * var(--font-scale))">' + t('✎ 修改关联') + '</button>' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('tde.editorClearCycleAssoc', task.id) + ' style="white-space:nowrap;font-size:calc(11px * var(--font-scale))">' + t('✕ 解除关联') + '</button>' +
      '</div>' +
    '</div>';
  }
  if (_editorCyclesInProgress.length > 0) {
    return '<div id="editorCycleCard" style="margin-bottom:14px;padding:8px 16px;background:var(--bg-secondary);border:1px dashed var(--border);border-radius:8px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);display:inline-flex;align-items:center;gap:4px">' + icon('clock',{size:12}) + t('当前有 {n} 个进行中操作周期，可选择关联以注入周期内时长/运行天数等上下文', { n: _editorCyclesInProgress.length }) + '</span>' +
      '<div style="flex:1"></div>' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('tde.editorOpenCycleAssocModal', task.id) + ' style="white-space:nowrap;font-size:calc(11px * var(--font-scale))">' + t('+ 关联周期') + '</button>' +
    '</div>';
  }
  return '<div id="editorCycleCard" style="display:none"></div>';
}

// 「关联操作周期」编辑弹窗：下拉选择进行中周期 + 周期内时长（自动计算/可编辑），保存经 task:update（无需 Capability Token）
window.editorOpenCycleAssocModal = async function(taskId) {
  var view = _editorCycleSession, card = document.getElementById('editorCycleCard');
  if (!view || !view.current() || view.id !== taskId || !card || view.busy) return;
  var state = _tdeWritesForTask(taskId);
  if (!state.current() || state.refreshNeeded) return showToast(t('请刷新重试'), 'warning');
  var request = view.request = {}, version = _capModalVersion;
  function current() {
    return view.current() && view.request === request && _capModalVersion === version &&
      card === document.getElementById('editorCycleCard');
  }
  var task, cycles;
  try {
    var detail = await window.api.task.getDetail(taskId);
    if (!current()) return;
    task = detail && detail.task;
    if (!detail || detail.ok === false || detail.errorCode || !task || task.id !== taskId ||
        (task.process_code || '').trim() !== view.code) throw new Error();
    if (_editorCycleStatusChanged(view, task)) {
      state.refreshNeeded = true;
      if (_tdeTaskInputsLocked(task)) _tdeApplyTaskInputsReadOnly();
      return showToast(t('状态已变更，请刷新任务后查看。'), 'warning');
    }
    if (!view.code) return showToast(t('请先选择工艺'), 'warning');
    cycles = await _taskCycleChoices(view.code);
  } catch (_) {
    if (current()) showToast(t('无法读取所选工艺的操作周期'), 'error');
    return;
  }
  if (!current() || !state.current() || state.refreshNeeded) return;
  if (!cycles.length) return showToast(t('所选工艺暂无可关联的进行中周期'), 'info');

  var options = '<option value="">' + escapeHtml(t('不关联')) + '</option>' +
    cycles.map(function(c) {
      var nodeLabel = (c.node_name || c.node_id) + (c.node_code ? ' (' + c.node_code + ')' : '');
      var hours = isoHoursDiff(c.started_at, null);
      var hoursLabel = hours != null ? (' · ' + t('已运行 {h} 小时', { h: hours })) : '';
      var optLabel = nodeLabel + ' · ' + cycleTypeLabel(c.cycle_type) + ' #' + (c.cycle_no != null ? c.cycle_no : '—') + hoursLabel;
      var sel = (task.cycle_id === c.cycle_id) ? ' selected' : '';
      return '<option value="' + escapeHtml(c.cycle_id) + '" data-started="' + escapeHtml(c.started_at) + '"' + sel + '>' + escapeHtml(optLabel) + '</option>';
    }).join('');

  // 历史周期不在活动候选中时，不能把默认空选项当成主动解绑。
  var historical = task.cycle_id != null && !cycles.some(function(c) { return c.cycle_id === task.cycle_id; });
  if (historical) options = '<option value="history" disabled selected>' +
    escapeHtml(t('所选周期不可用，请按工艺重新选择或不关联')) + '</option>' + options;
  var currentHours = (task.cycle_phase_hours != null) ? task.cycle_phase_hours : '';

  var html = '<div class="form-group">' +
      '<label class="form-label">' + t('关联周期') + '</label>' +
      '<select class="form-select" id="editorCycleAssocSelect" ' + gwAction.on('change', 'tde.editorUpdateCycleAssocHours') + '>' + options + '</select>' +
    '</div>' +
    '<div class="form-group">' +
      '<label class="form-label">' + t('周期内时长 (h)') + '</label>' +
      '<input class="form-input" id="editorCycleAssocHours" type="number" min="0" step="0.01" value="' + escapeHtml(String(currentHours)) + '" placeholder="' + escapeHtml(t('选择周期后自动计算，可编辑')) + '">' +
    '</div>';

  var footerHtml =
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('tde.editorSaveCycleAssoc', task.id) + '>' + t('保存') + '</button>';

  showModal(icon('clock',{size:16}) + ' ' + t('关联操作周期'), html, footerHtml);
  view.form = { select: document.getElementById('editorCycleAssocSelect'), card: card,
    ids: new Set(cycles.map(function(c) { return String(c.cycle_id); })) };
};

window._editorSaveCycleAssoc = function(taskId) {
  var view = _editorCycleSession, form = view && view.form;
  var sel = document.getElementById('editorCycleAssocSelect');
  var hours = document.getElementById('editorCycleAssocHours');
  if (!form || !sel || !hours || form.select !== sel || form.card !== document.getElementById('editorCycleCard')) return;
  if (sel.selectedIndex < 0 || (sel.value && !form.ids.has(sel.value))) {
    return showToast(t('所选周期不可用，请按工艺重新选择或不关联'), 'error');
  }
  var id = sel.value ? parseInt(sel.value, 10) : null;
  var phase = id !== null && hours.value !== '' ? parseFloat(hours.value) : null;
  if (id !== null && (hours.validity.badInput || (phase !== null && (!Number.isFinite(phase) || phase < 0)))) {
    return showToast(t('周期内时长必须是非负数'), 'error');
  }
  return _writeEditorCycle(taskId, id, phase, sel);
};

// 选择周期后自动估算"周期内时长"（按周期 started_at 到当前时刻），用户可编辑覆盖
window.editorUpdateCycleAssocHours = function(selectEl) {
  var hoursInput = document.getElementById('editorCycleAssocHours');
  if (!hoursInput || !selectEl) return;
  var opt = selectEl.options[selectEl.selectedIndex];
  var startedAt = opt ? opt.getAttribute('data-started') : '';
  if (!startedAt) { hoursInput.value = ''; return; }
  var hours = isoHoursDiff(startedAt, null);
  hoursInput.value = (hours != null) ? hours : '';
};

window.editorClearCycleAssoc = function(taskId) {
  return _writeEditorCycle(taskId, null, null, null);
};

// task:update 成功返回原任务行，失败也可能正常 resolve 为 ipcErr。
async function _writeEditorCycle(taskId, cycleId, phase, select) {
  var view = _editorCycleSession, card = document.getElementById('editorCycleCard');
  if (!view || !view.current() || view.id !== taskId || !card || view.busy) return;
  var dialog = select && select.closest('dialog');
  function current() {
    return view.current() && card === document.getElementById('editorCycleCard') &&
      (!select || (dialog && dialog.open && !dialog.classList.contains('closing') &&
        document.getElementById('editorCycleAssocSelect') === select));
  }
  if (!current()) return;
  var state = _tdeWritesForTask(taskId);
  if (!state.current() || state.refreshNeeded || _tdeOutstandingByTask.has(taskId)) return showToast(t('请刷新重试'), 'warning');
  view.busy = true;
  view.request = null;
  state.revision++;
  _tdeOutstandingByTask.set(taskId, 1);
  if (dialog) dialog.inert = true;
  try {
    var row = await window.api.task.update(taskId, { cycle_id: cycleId, cycle_phase_hours: phase });
    if (!current()) return;
    if (row && row.ok === false) {
      if (row.errorCode === 'TASK_INPUTS_FROZEN') {
        state.refreshNeeded = true;
        _tdeApplyTaskInputsReadOnly();
        var save = dialog && dialog.querySelector('[data-action="tde.editorSaveCycleAssoc"]');
        if (save) save.disabled = true;
        return showToast(t('分析输入当前只读。已有结果或已结案的任务，请返回任务中心并克隆为新任务后修改。'), 'warning');
      }
      showToast(row.errorCode === 'TASK_CYCLE_UNAVAILABLE' ?
        t('所选周期不可用，请按工艺重新选择或不关联') : t('更新失败'), 'error');
      return;
    }
    if (!row || typeof row !== 'object' || Array.isArray(row) || 'ok' in row || 'error' in row ||
        'errorCode' in row || row.id !== taskId || row.cycle_id !== cycleId || row.cycle_phase_hours !== phase ||
        (row.process_code || '').trim() !== view.code) throw new Error();
    if (select) closeModal();
    await _refreshEditorCycleCard(taskId, row);
  } catch (_) {
    if (current()) showToast(t('未能确认状态变更，请刷新任务后核对。'), 'warning');
  } finally {
    view.busy = false;
    if (dialog) dialog.inert = false;
    var count = _tdeOutstandingByTask.get(taskId) - 1;
    if (count) _tdeOutstandingByTask.set(taskId, count);
    else _tdeOutstandingByTask.delete(taskId);
  }
}

// 局部读回不能把已结案的输入重新开放，也不能用旧回执替当前关联报成功。
function _editorCycleStatusChanged(view, task) {
  return task.task_status !== view.status || !!task.is_archived || task.analysis_completed_at != null;
}

async function _refreshEditorCycleCard(taskId, saved) {
  var view = _editorCycleSession, container = document.getElementById('editorCycleCard');
  if (!view || !view.current() || view.id !== taskId || !container) return;
  var loaded = false;
  try {
    var detail = await window.api.task.getDetail(taskId);
    if (!view.current() || document.getElementById('editorCycleCard') !== container) return;
    if (!detail || detail.ok === false || detail.errorCode || !detail.task || detail.task.id !== taskId) throw new Error();
    var task = detail.task, changed = _editorCycleStatusChanged(view, task);
    if (changed && _tdeTaskInputsLocked(task)) _tdeApplyTaskInputsReadOnly();
    if ((task.process_code || '').trim() !== view.code ||
        (saved && (changed || task.cycle_id !== saved.cycle_id || task.cycle_phase_hours !== saved.cycle_phase_hours))) {
      _tdeWritesForTask(taskId).refreshNeeded = true;
      return showToast(t('状态已变更，请刷新任务后查看。'), 'warning');
    }
    var reading = _loadEditorCycleData(detail);
    view = _editorCycleSession;
    loaded = await reading;
    if (!view.current() || document.getElementById('editorCycleCard') !== container) return;
    var temp = document.createElement('div');
    temp.innerHTML = _buildCycleAssociationCard(detail);
    container.replaceWith(temp.firstElementChild);
    if (document.getElementById('editorScrollContainer').dataset.taskInputsLocked === '1') _tdeApplyTaskInputsReadOnly();
    else scheduleStepperRefresh(taskId);
  } catch (_) {
    if (!view.current() || document.getElementById('editorCycleCard') !== container) return;
    loaded = false;
  }
  if (!loaded) showToast(saved ? t('状态已变更，请刷新任务后查看。') : t('读取任务数据失败'), 'warning');
  else if (saved) showToast(saved.cycle_id === null ? t('已解除周期关联') : t('已更新关联周期'), 'success');
}

async function renderTaskDataEditor(removalCurrent) {
  var renderUser = currentUserInfo, renderUserId = renderUser && renderUser.id, renderTask = currentEditTaskId;
  function staleRemoval() {
    return currentUserInfo !== renderUser || (renderUser && renderUser.id !== renderUserId) ||
      currentEditTaskId !== renderTask || currentPage !== 'page-task-data-editor' ||
      (typeof removalCurrent === 'function' && !removalCurrent());
  }
  var el = getPageContentEl();
  if (!el) return;
  await _loadEditorFlowAnim();   // Q10：渲染前刷新介质流向动画开关
  if (staleRemoval()) return;
  _sanityReset();
  _invalidateRecognition();
  var taskId = currentEditTaskId;
  if (!taskId) {
    window._currentEditorTaskId = null;
    // V6.8 Z1 ㉓：本页是全屏模式（侧栏隐藏），空状态必须自带出口——登录后恢复到本页而没有任务时，
    // 此前页面上没有任何可点的东西，操作员被困住（装机实测靠「分析发现汇聚」才绕出去）。
    el.innerHTML = '<div class="gw-card p-8"><div class="ui-empty"><div class="ui-empty-icon">' + icon('list') + '</div><div class="ui-empty-title">' + t('请从分析任务中心选择一个任务进入编辑') + '</div>' +
      '<div style="margin-top:12px"><button class="btn btn-primary btn-sm" ' + gwAction('tde.exitEditorFullscreen') + '>' + t('返回分析任务') + '</button></div>' +
      '</div></div>';
    return;
  }
  // 供 OCR / LLM 文本抽取等工具读取当前编辑器任务（这两处历史上只在云端确认流程里赋值）
  window._currentEditorTaskId = taskId;
  if (window._sourceTaskId !== taskId) {
    window._sourceTaskId = taskId;
    window._sourceItems = [];
  }
  var detail;
  try { detail = await window.api.task.getDetail(taskId); } catch (e) {
    if (staleRemoval()) return;
    el.innerHTML = '<div class="gw-card p-8"><div class="empty-state" style="color:var(--danger)"><p>' + t('加载失败: ') + escapeHtml(e.message || '') + '</p></div></div>';
    return;
  }

  if (staleRemoval()) return;
  if (!detail || !detail.task || detail.task.id !== taskId) {
    el.innerHTML = '<p class="ui-empty" role="alert">' + escapeHtml(t('状态已变更，请刷新任务后查看。')) + '</p>';
    return false;
  }
  // 进入编辑器时刷新分级 + 图谱映射，供各表格行内徽章使用
  await _loadEditorOverlayMaps();
  if (staleRemoval()) return;
  // P0-A3：加载本任务关联周期信息 + 当前工艺进行中周期列表
  await _loadEditorCycleData(detail);
  if (staleRemoval()) return;

  var hasAreas = (detail.device_areas || []).length > 0;
  var hasRaw   = (detail.raw_materials || []).length > 0;
  var hasImported = hasAreas || hasRaw;

  // 整表重建显示全部字段；切换按钮和筛选状态恢复到同一初值。
  _emptyFilterActive = false;
  _temporalModeActive = false;
  // 新容器不得沿用旧格的排队写入或错误状态。
  el.innerHTML = '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 overflow-y-auto p-4" id="editorScrollContainer">' +
    renderEditorLayout(taskId, detail) +
    '</div></div>';

  // V6.8 S4-2c：放大推演任务的值行是基准任务换算来的，编辑器里只读（服务端同样拒写，这里只是不给假入口）
  var inputsLocked = _tdeTaskInputsLocked(detail.task);
  if (inputsLocked) _tdeApplyTaskInputsReadOnly();
  else if (detail.task && detail.task.task_type === 'scale_up_deduction') _tdeApplyDeductionReadOnly();

  // P0-B4：矩形粘贴——在 editorScrollContainer 上注册委托，渲染完即生效
  var _scrollEl = document.getElementById('editorScrollContainer');
  if (_scrollEl) {
    _tdeWritesForTask(taskId);
    // removeEventListener 需同一函数引用；用具名函数 _editorPasteHandler 可幂等重绑
    _scrollEl.removeEventListener('paste', window._editorPasteHandler, true);
    _scrollEl.addEventListener('paste', window._editorPasteHandler, true);
    // P6-9：罕见值检测——blur 委托（capture 捕获 input 的 blur 冒泡至此）
    _scrollEl.removeEventListener('blur', window._editorSanityBlurHandler, true);
    _scrollEl.addEventListener('blur', window._editorSanityBlurHandler, true);
    // P1-4：网格/表单多事件输入委托（input/change/keydown/blur），容器每次重建故用标志防重复挂
    _tdeAttachGridDelegation(_scrollEl);
  }

  // P1：初始化 ScrollSpy（异步 microtask 后运行，确保 DOM 已稳定）
  setTimeout(initEditorScrollSpy, 80);

  // 首次渲染对已有值跑一遍校验着色（绿/红边框 + 越界提示），无需用户先聚焦
  setTimeout(_initEditorValidation, 90);

  // 单区聚焦：渲染了顶部进度轨时，应用初始聚焦 pane（沿用上次或取第一个）+ 置顶固定对齐
  setTimeout(function() {
    if (document.querySelector('.editor-area-rail')) { _applyInitialFocus(); _pinEditorRail(); }
    // 顶部导航区同步（专家态在此；向导态由 _applyEditorWizardStep 0ms 处理，此处不重复）
    if (!_wizardActive) _editorSyncTopNav(_editorTopNavShouldShow());
  }, 95);

  // P1：首次未导入时自动弹出抽屉（仅未导入状态；重渲后不重复弹）
  if (!hasImported && !inputsLocked && !(detail.task && detail.task.task_type === 'scale_up_deduction')) {
    var autoDrawer = document.getElementById('editorImportDrawer');
    setTimeout(function() {
      if (autoDrawer && document.getElementById('editorImportDrawer') === autoDrawer &&
          _graphImportView && _graphImportView.current()) openImportDrawer();
    }, 120);
  }

  loadEditorGraphImportPanel(taskId, (detail.task && detail.task.task_type) || '', (detail.task && detail.task.process_code) || '', detail);
  loadEditorEvents(taskId, (detail.task && detail.task.process_code) || '');
  loadEditorDataQualityFlags(taskId, detail);
  loadLocalDocsNote(taskId);

  // 任务向导：渲染后应用当前步态（显隐三大块 + 头/底同步）
  if (_wizardActive) setTimeout(function() { _applyEditorWizardStep(_wizardStep); }, 0);
  return true;
}

// V6.8 S4-2c（S4-2a 复核移交③）：放大推演任务的数值全部只读。
// 放大基准值来自基准任务，在这里手改会让数值和它的来源标记对不上；允许调整的只有「是否外发」开关（外发清单由使用者决定）。
// 服务端（process-repository）对这类任务的值行写入同样拒绝，这里只是不给一个点了没用的假入口。
var TDE_DEDUCTION_HIDDEN_ACTIONS = [
  'tde.openImportDrawer', 'tde.importTaskDataTemplate', 'tde.saveTaskDataEditor', 'tde.showOcrPickModal',
  'tde.showLlmExtractModal', 'tde.showHistorianBackfillModal', 'tde.clearTaskSection', 'tde.onDrawerImport'
];
function _tdeApplyDeductionReadOnly() {
  var root = document.getElementById('editorScrollContainer');
  if (!root) return;
  root.querySelectorAll('.editor-pane').forEach(function(pane) {
    pane.querySelectorAll('input, select, textarea').forEach(function(ctrl) {
      if (ctrl.type === 'checkbox' && ctrl.closest('.mfc-send')) return;
      ctrl.disabled = true;
    });
    pane.querySelectorAll('button').forEach(function(btn) { btn.disabled = true; });
  });
  document.querySelectorAll('[data-action]').forEach(function(node) {
    if (TDE_DEDUCTION_HIDDEN_ACTIONS.indexOf(node.getAttribute('data-action')) >= 0) node.style.display = 'none';
  });
  if (!document.getElementById('tdeDeductionReadonlyBanner')) {
    var banner = document.createElement('div');
    banner.id = 'tdeDeductionReadonlyBanner';
    banner.className = 'gw-card';
    banner.style.cssText = 'padding:10px 14px;margin-bottom:10px;border:1px solid var(--warning);color:var(--text-secondary);font-size:calc(12px * var(--font-scale));line-height:1.6';
    banner.textContent = t('放大基准值来自基准任务，如需调整请改基准任务后重新发起');
    root.insertBefore(banner, root.firstChild);
  }
}

// 前端只展示服务端已给出的状态；输入写入是否成功最终以主进程响应为准。
function _tdeTaskInputsLocked(task) {
  return !task || ['draft', 'ready_for_review'].indexOf(task.task_status) < 0 ||
    !!task.is_archived || task.analysis_completed_at != null;
}

function _tdeApplyTaskInputsReadOnly() {
  var root = document.getElementById('editorScrollContainer');
  if (!root) return;
  var first = root.dataset.taskInputsLocked !== '1';
  root.dataset.taskInputsLocked = '1';
  root.querySelectorAll('#localDocsText,#localDocsKbType,#chkAddToKnowledge,#chkTaskModelReference,#localDocsSave').forEach(function(control) {
    if (control.id === 'localDocsText') control.readOnly = true;
    else control.disabled = true;
  });
  root.querySelectorAll('input[data-tde-in], select[data-tde-in], .mfc-send input, #editorDataQuality input, #editorDataQuality select').forEach(function(control) {
    if (control.type === 'checkbox' || control.tagName === 'SELECT') control.disabled = true;
    else control.readOnly = true;
  });
  var writeActions = TDE_DEDUCTION_HIDDEN_ACTIONS.concat([
    'tde.editorOpenCycleAssocModal', 'tde.editorClearCycleAssoc',
    'tde.submitTaskForReview', 'tde.deleteRawMaterial', 'tde.deleteRawMaterialMetric', 'tde.deleteDeviceArea',
    'tde.removeProductResultField', 'tde.syncSetpointToActual', 'tde.addEditorDataQualityFlag', 'tde.revokeFlag',
  ]);
  root.querySelectorAll('[data-action]').forEach(function(node) {
    if (writeActions.indexOf(node.getAttribute('data-action')) < 0) return;
    node.hidden = true;
    node.style.display = 'none';
    if (node.tagName === 'BUTTON') node.disabled = true;
  });
  if (!first) return;
  var banner = document.createElement('div');
  banner.className = 'gw-card';
  banner.setAttribute('role', 'status');
  banner.style.cssText = 'padding:10px 14px;margin-bottom:10px;border:1px solid var(--warning);color:var(--text-secondary);font-size:calc(12px * var(--font-scale));line-height:1.6';
  banner.textContent = t('分析输入当前只读。已有结果或已结案的任务，请返回任务中心并克隆为新任务后修改。');
  root.insertBefore(banner, root.firstChild);
}

// #37：回填上次保存的本地补充笔记（存于审计日志 LOCAL_TASK_NOTES_SAVED），重进编辑页不丢失
async function loadLocalDocsNote(taskId) {
  var ta = document.getElementById('localDocsText');
  var user = currentUserInfo;
  if (!ta || !user) return;
  var reference = document.getElementById('chkTaskModelReference');
  var share = document.getElementById('chkAddToKnowledge');
  // A restored audit note never carries consent. A fresh edit and check are both required.
  var ready = false;
  function updateReference() {
    var container = document.getElementById('editorScrollContainer');
    if (!reference || !active()) return;
    reference.disabled = !ready || !container || container.dataset.taskInputsLocked === '1' ||
      ta.readOnly || !ta.value.trim() || ta.value.trim() === ta.defaultValue.trim();
    if (reference.disabled) reference.checked = false;
  }
  if (reference) {
    reference.checked = false;
    reference.disabled = true;
    ta.addEventListener('input', function() { reference.checked = false; updateReference(); });
    reference.addEventListener('change', function() {
      if (reference.checked && share) share.checked = false;
    });
    if (share) share.addEventListener('change', function() { if (share.checked) reference.checked = false; });
  }
  function active() {
    return user === currentUserInfo && currentEditTaskId === taskId && document.getElementById('localDocsText') === ta;
  }
  try {
    var logs = await window.api.audit.listAuditLogsByTask(taskId);
    if (!active()) return;
    if (!Array.isArray(logs) && !(logs && logs.ok === true && Array.isArray(logs.data))) throw new Error('TASK_NOTE_READ_FAILED');
    var rows = (logs && logs.data) ? logs.data : (Array.isArray(logs) ? logs : []);
    // listAuditLogsByTask 已按 created_at DESC 排序，取最近一条笔记
    var latest = null;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i] && rows[i].action_target_id === taskId && rows[i].action_target_type === 'analysis_task' && rows[i].action_code === 'LOCAL_TASK_NOTES_SAVED') { latest = rows[i]; break; }
    }
    if (!latest) { ready = true; updateReference(); return; }
    if (!latest.detail_json) return;
    var parsed = null;
    try { parsed = JSON.parse(latest.detail_json); } catch (_e) { return; }
    if (parsed && typeof parsed.notes === 'string') {
      var empty = !ta.value;
      ta.defaultValue = parsed.notes;
      if (empty) {
        ta.value = parsed.notes;
        var sel = document.getElementById('localDocsKbType');
        if (sel && parsed.note_type) { sel.value = parsed.note_type; }
      }
      ready = true;
      updateReference();
    }
  } catch (_) { if (active()) showToast(t('任务笔记暂时无法读取。'), 'warning'); }
}

function calcEditorCompletion(detail) {
  var rawMaterials = detail.raw_materials || [];
  var rawMetrics = detail.raw_material_metrics || [];
  var rawFilled = rawMetrics.filter(function(m) { return m.value_number != null || (m.value_text && m.value_text.trim()); }).length;
  var rawPct;
  if (rawMetrics.length > 0) {
    rawPct = Math.round(rawFilled / rawMetrics.length * 100);
  } else if (rawMaterials.length > 0) {
    // 已添加原料但无指标定义，视为满足原料条件（50%）
    rawPct = 50;
  } else {
    rawPct = 0;
  }

  var procMetrics = detail.process_metric_values || [];
  var procFilled = procMetrics.filter(function(m) { return m.actual_value != null || m.setpoint_value != null; }).length;
  var procPct = procMetrics.length > 0 ? Math.round(procFilled / procMetrics.length * 100) : (detail.device_areas && detail.device_areas.length > 0 ? 10 : 0);

  var products = detail.product_result_values || [];
  var prodFilled = products.filter(function(p) { return p.current_value_number != null || p.target_value_number != null; }).length;
  var prodPct = products.length > 0 ? Math.round(prodFilled / products.length * 100) : 0;

  return { rawPct: rawPct, procPct: procPct, prodPct: prodPct };
}

// 每个装置区域的填写进度（metric→unit→stage→area 链路归集），供左侧 TOC 进度轨显示。
// 返回 { areaId: { filled, total, pct } }。仅统计工艺测点值（设定值/实际值任一非空视为已填）。
function _calcAreaCompletionMap(detail) {
  var stages = detail.process_stages || [];
  var units = detail.process_units || [];
  var metrics = detail.process_metric_values || [];
  var stageArea = {};
  stages.forEach(function(s) { stageArea[s.id] = s.task_device_area_id; });
  var unitArea = {};
  units.forEach(function(u) { unitArea[u.id] = stageArea[u.task_process_stage_id]; });
  var map = {};
  metrics.forEach(function(m) {
    var aid = unitArea[m.task_process_unit_id];
    if (aid == null) return;
    if (!map[aid]) map[aid] = { filled: 0, total: 0 };
    map[aid].total++;
    if (m.actual_value != null || m.setpoint_value != null) map[aid].filled++;
  });
  Object.keys(map).forEach(function(k) {
    var e = map[k];
    e.pct = e.total > 0 ? Math.round(e.filled / e.total * 100) : 0;
  });
  return map;
}

// 提交就绪度判定（_computeSubmissionReadiness）已移到 task-readiness.js（V6.8 S1-2）：
// 交接结果卡、任务列表与本编辑器共用同一份，逻辑一字未改。

function renderEditorStepper(detail, readiness) {
  var c = calcEditorCompletion(detail);
  readiness = readiness || _computeSubmissionReadiness(detail);
  var readyForReview = readiness.ready;
  var taskStatus = detail.task.task_status;
  var isDraft = taskStatus === 'draft';
  var taskId = detail.task.id;
  var taskType = (detail.task && detail.task.task_type) || '';

  // 按任务类型决定显示哪些进度段（与 _TASK_TYPE_RELEVANT_IMPORT_CATS 保持单一事实来源）
  // source=原料 / device=工艺 / sink=产品
  var _RIBBON_SHOW = {
    target_achievement:   { raw: true,  proc: true,  prod: true  },
    current_optimization: { raw: false, proc: true,  prod: false },
    raw_material_reverse: { raw: false, proc: true,  prod: true  },
    process_reverse:      { raw: true,  proc: false, prod: true  },
    review_diagnosis:     { raw: false, proc: true,  prod: true  },
    scale_up_deduction:   { raw: true,  proc: true,  prod: true  },
  };
  var ribbonShow = _RIBBON_SHOW[taskType] || { raw: true, proc: true, prod: true };

  // 颜色映射：pct → fill class
  function fillCls(pct) {
    if (pct >= 100) return 'ribbon-fill-done';
    if (pct >= 50)  return 'ribbon-fill-good';
    if (pct > 0)    return 'ribbon-fill-partial';
    return 'ribbon-fill-empty';
  }

  // 进度段生成（点击聚焦对应 pane；非聚焦态回退为滚动定位）
  function seg(label, pct, anchor) {
    var pctStr = pct > 0 ? pct + '%' : t('空');
    return '<div class="ribbon-seg" ' + gwAction('tde.editorRibbonNav', anchor) + ' title="' + t('' + label + '：' + pct + t('% 已填写')) + '">' +
      '<span class="ribbon-seg-label">' + label + '</span>' +
      '<div class="ribbon-seg-track"><div class="ribbon-seg-fill ' + fillCls(pct) + '" style="width:' + pct + '%"></div></div>' +
      '<span class="ribbon-seg-pct">' + pctStr + '</span>' +
    '</div>';
  }

  // 提交按钮段
  var submitSeg;
  if (!isDraft) {
    submitSeg = '<div class="ribbon-submit">' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--success)">' + t('✓ 已提交') + '</span>' +
      '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-left:4px">' + escapeHtml(taskStatusLabels[taskStatus] || taskStatus) + '</span>' +
    '</div>';
  } else if (readyForReview) {
    submitSeg = '<div class="ribbon-submit">' +
      '<button class="ribbon-submit-btn active" ' + gwAction('tde.submitTaskForReview', taskId) + ' title="' + t('本任务类型所需的必填项均已录入，可提交分析') + '" style="display:inline-flex;align-items:center;gap:5px">' + icon('rocket',{size:14}) + ' ' + t('提交分析') + '</button>' +
    '</div>';
  } else {
    var _missingTip = readiness.missing.length ? (t('尚缺：') + readiness.missing.join('、')) : t('数据尚未满足提交条件');
    submitSeg = '<div class="ribbon-submit" title="' + escapeHtml(_missingTip) + '">' +
      '<button class="ribbon-submit-btn inactive" disabled>' + t('提交分析') + '</button>' +
      '<span style="font-size:calc(9px * var(--font-scale));color:var(--text-muted);margin-left:4px">' + t('必填项未齐全') + '</span>' +
    '</div>';
  }

  return '<div class="editor-ribbon">' +
    (ribbonShow.raw  ? seg(t('原料'), c.rawPct,  'editorRawMaterials')  : '') +
    (ribbonShow.proc ? seg(t('工艺'), c.procPct, 'editorDeviceAreas')   : '') +
    (ribbonShow.prod ? seg(t('产品'), c.prodPct, 'editorProductResults') : '') +
    submitSeg +
  '</div>';
}

function renderEditorBanner(taskId, detail) {
  // 草稿态下"是否满足提交条件"已由顶栏 Stepper 的「提交审核」按钮承载（含 tooltip 列出尚缺项），
  // 此处不再重复渲染大幅横幅 + 重复的"立即提交审核"按钮（用户反馈两处提示重复，保留顶栏即可）。
  if (detail.task.task_status === 'draft') {
    return '';
  } else {
    var nextStepHint = {
      ready_for_review: t('请返回「分析任务中心」，点击「') + '<b>' + t('脱敏预览') + '</b>' + t('」确认脱敏结果后发送 AI 分析。'),
      calling_model: t('AI 模型正在分析中，请耐心等待，完成后状态自动更新。'),
      result_generated: t('分析已完成，请返回「分析任务中心」点击「') + '<b>' + t('专家决策') + '</b>」。',
      awaiting_expert_decision: t('请返回「分析任务中心」点击「') + '<b>' + t('专家决策') + '</b>' + t('」查看建议并作出决策。'),
      decision_finalized: t('决策已完成，请返回「分析任务中心」填写执行反馈。'),
      awaiting_feedback: t('请返回「分析任务中心」点击「') + '<b>' + t('完成反馈') + '</b>」。',
      feedback_completed: t('请返回「分析任务中心」点击「') + '<b>' + t('开始复盘') + '</b>」。',
      reviewing: t('正在复盘中，请返回「分析任务中心」生成复盘报告。'),
    };
    var hint = nextStepHint[detail.task.task_status] || t('当前状态：') + escapeHtml(taskStatusLabels[detail.task.task_status] || detail.task.task_status);
    return '<div style="background:var(--bg-secondary);border:1px solid var(--border);padding:12px 20px;border-radius:8px;margin-bottom:14px;display:flex;align-items:center;gap:16px;flex-wrap:wrap">' +
      '<div style="flex:1;font-size:calc(12px * var(--font-scale))">' +
        '<span style="color:var(--text-secondary);display:inline-flex;align-items:center;gap:4px">' + icon('info',{size:13}) + ' ' + t('任务已提交，当前状态：') + '</span>' +
        '<span class="tag ' + (taskStatusTags[detail.task.task_status] || '') + '" style="margin:0 8px">' + escapeHtml(taskStatusLabels[detail.task.task_status] || detail.task.task_status) + '</span>' +
        '<span style="color:var(--text-secondary)">' + hint + '</span>' +
      '</div>' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('tde.gotoTaskCenter') + ' style="white-space:nowrap">' + t('返回任务中心 →') + '</button>' +
    '</div>';
  }
  return '';
}

// ── 防抖刷新 Stepper + Banner（数值改变后轻量刷新，不重渲染整页）──
// 逐格写回后，向导与顶栏只接收同一次、同一编辑器的回读。清定时器不能取消已发的读取。
function scheduleStepperRefresh(taskId) {
  var state = _tdeInputWriteState;
  if (!state || state.taskId !== taskId || !state.current()) return;
  clearTimeout(state.stepperTimer);
  var request = {};
  state.stepperRequest = request;
  function current() { return state.current() && state.stepperRequest === request; }
  function display(ribbon, message, enabled) {
    var ri = document.getElementById('editorRibbonInline');
    var sw = document.getElementById('editorStepperWrap');
    var note = document.getElementById('editorWizardReadiness');
    var submit = document.getElementById('editorWizardSubmit');
    // 等待回读时保留各段宽度与现有按钮位置，不让顶栏在每次失焦时跳动。
    [ri, sw].forEach(function(el) {
      if (!el) return;
      if (ribbon != null) el.innerHTML = ribbon;
      else {
        var button = el.querySelector('.ribbon-submit-btn');
        if (button) button.disabled = true;
      }
    });
    if (note) note.innerHTML = message;
    if (submit) submit.disabled = !enabled;
  }
  function notice(message, retry) {
    var html = escapeHtml(message) + (retry ? ' <button class="btn btn-outline btn-sm" ' +
      gwAction('tde.retryReadiness', taskId) + '>' + t('重试') + '</button>' : '');
    display('<div class="editor-ribbon" role="status">' + html + '</div>', html, false);
  }
  if (state.invalid.size || state.failed.size || state.refreshNeeded) {
    notice(t('有输入未保存，请检查提示并重新录入。'), false);
    return;
  }
  display(null, escapeHtml(t('正在核对发起条件…')), false);
  state.stepperTimer = setTimeout(async function() {
    if (!current() || state.pending.size) return;
    var detail;
    try { detail = await window.api.task.getDetail(taskId); }
    catch (_e) { /* 仅重查当前任务，不重放格值写入。 */ }
    if (!current() || state.pending.size) return;
    if (!detail || !detail.task || detail.task.id !== taskId || !detail.task.task_status ||
        detail.ok === false || detail.errorCode) {
      notice(t('读取任务数据失败'), true);
      return;
    }
    if (_tdeTaskInputsLocked(detail.task)) {
      notice(t('状态已变更，请刷新任务后查看。'), false);
      return;
    }
    var draft = detail.task.task_status === 'draft';
    var rd, ribbon;
    try {
      rd = _computeSubmissionReadiness(detail);
      ribbon = renderEditorStepper(detail, rd);
    } catch (_invalid) {
      notice(t('读取任务数据失败'), true);
      return;
    }
    display(ribbon, draft ? _wizardReadinessHtml(rd) :
      escapeHtml(t('状态已变更，请刷新任务后查看。')), draft && rd.ready);
    var bw = document.getElementById('editorBannerWrap');
    if (bw) bw.innerHTML = renderEditorBanner(taskId, detail);
  }, 600);
}

function renderEditorLayout(taskId, detail) {
  var html = '';

  var hasAreas = (detail.device_areas || []).length > 0;
  var hasRaw   = (detail.raw_materials || []).length > 0;
  var hasImported = hasAreas || hasRaw;
  window._editorHasImported = hasImported;

  // 向导模式：仅草稿态启用三步引导（非草稿态即便操作员也只隐藏专家组件、不分步）
  var isDraftTask = detail.task.task_status === 'draft';
  var wizard = _isEditorWizardMode();
  // 工况图录入视图默认值：向导（操作员）默认开启工况图、专家默认进度轨；用户切换后此选择保持。
  if (typeof window._editorGraphView === 'undefined') window._editorGraphView = wizard;
  var wizardSteps = wizard && isDraftTask;
  _wizardActive = wizardSteps;
  if (wizardSteps && _wizardTaskId !== taskId) { _wizardStep = hasImported ? 2 : 1; _wizardTaskId = taskId; }

  // ── 顶部任务信息条（sticky，内嵌进度色段带）──
  var ribbonContent = renderEditorStepper(detail);
  html += '<div id="editorRibbonBar" style="position:sticky;top:0;z-index:20;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;padding:0;margin-bottom:10px;box-shadow:0 2px 8px rgba(0,0,0,0.12);overflow:hidden">' +
    '<div style="display:flex;align-items:center;gap:8px;padding:6px 12px;flex-wrap:nowrap;min-width:0">' +
      // 左侧：任务标识（不参与缩放）
      '<div style="font-weight:600;font-size:calc(12px * var(--font-scale));white-space:nowrap;flex-shrink:0">#' + taskId + '</div>' +
      '<div style="color:var(--text-secondary);font-size:calc(11px * var(--font-scale));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:160px;flex-shrink:1">' + escapeHtml(detail.task.task_name || detail.task.task_code || '') + '</div>' +
      '<span class="tag ' + (taskStatusTags[detail.task.task_status] || '') + '" style="flex-shrink:0;font-size:calc(10px * var(--font-scale))">'+escapeHtml(taskStatusLabels[detail.task.task_status] || detail.task.task_status)+'</span>' +
      '<span class="tag tag-draft" style="flex-shrink:0;font-size:calc(10px * var(--font-scale))">'+escapeHtml(taskTypeLabels[detail.task.task_type] || detail.task.task_type)+'</span>' +
      // 中间：进度色段带（flex:1，随窗口缩放）
      '<div id="editorRibbonInline" style="flex:1;min-width:0;display:contents">' + ribbonContent + '</div>' +
      // 右侧：操作按钮（不参与缩放）
      '<span class="ewz-expert-only" style="display:contents">' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('tde.openImportDrawer') + ' style="white-space:nowrap;flex-shrink:0;font-size:calc(11px * var(--font-scale));display:inline-flex;align-items:center;gap:4px" title="' + t('从工艺图谱导入装置结构') + '">' + icon('maximize',{size:12}) + ' ' + t('图谱导入') + '</button>' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('tde.exportTaskDataTemplate', taskId) + ' style="white-space:nowrap;flex-shrink:0;font-size:calc(11px * var(--font-scale));display:inline-flex;align-items:center;justify-content:center" title="' + t('导出 Excel 模板') + '">' + icon('upload',{size:14}) + '</button>' +
        '<button class="btn btn-outline btn-sm" id="tdeImportTplBtn-' + taskId + '" ' + gwAction('tde.importTaskDataTemplate', taskId) + ' style="white-space:nowrap;flex-shrink:0;font-size:calc(11px * var(--font-scale));display:inline-flex;align-items:center;justify-content:center" title="' + t('从 Excel 模板导入') + '">' + icon('download',{size:14}) + '</button>' +
      '</span>' +
      '<button class="btn btn-outline btn-sm" id="editorSaveAllBtn" ' + gwAction('tde.saveTaskDataEditor', taskId) + ' style="white-space:nowrap;flex-shrink:0;font-size:calc(11px * var(--font-scale))">' + t('保存') + '</button>' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('tde.toggleEditorWizardMode') + ' style="white-space:nowrap;flex-shrink:0;font-size:calc(11px * var(--font-scale))" title="' + t('在向导模式与专家模式之间切换') + '">' + (wizard ? t('专家模式') : t('向导模式')) + '</button>' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('tde.exitEditorFullscreen') + ' style="white-space:nowrap;flex-shrink:0;font-size:calc(11px * var(--font-scale))">' + t('← 返回') + '</button>' +
    '</div>' +
  '</div>';

  // 隐藏的 stepper 容器：仅供 scheduleStepperRefresh 刷新后同步到内嵌 ribbon
  html += '<div id="editorStepperWrap" style="display:none"></div>';

  // ── 行动引导横幅 ──
  html += '<div id="editorBannerWrap">' + renderEditorBanner(taskId, detail) + '</div>';

  // ── 向导步骤头（仅向导+草稿态）──
  if (wizardSteps) html += _renderWizardHeader();

  // ── 主区：单列内容 + 右侧来源对照停靠列（旧左侧竖排 TOC 改为顶部横向进度轨）──
  html += '<div class="editor-main-row">';
  html += '<div class="editor-main-col">';

  // 顶部导航区：工况图切换条 + 进度轨 + 只读 P&ID 画布（三者由 _editorSyncTopNav 协调显隐）。
  // 进度轨/画布二选一（_editorGraphView 决定）；专家态常显；向导态归入第 2 步（见 _applyEditorWizardStep）。
  if (hasImported) {
    html += _buildEditorGraphViewBar();
    html += _buildEditorAreaRail(detail);
    html += _buildEditorGraphViewCanvas();
    // 同步构建工况图数据模型（detail 在此可用；切换/初始化时读取此 stash，避免再取数）
    try { window._editorGraphModel = _editorBuildGraphModel(detail); }
    catch (e) { window._editorGraphModel = null; }
  }

  // 导入状态条（替代原 editorTemplateCard）
  if (hasImported) {
    var areaCount = (detail.device_areas || []).length;
    var rawCount  = (detail.raw_materials || []).length;
    var importSummary = [];
    if (areaCount) importSummary.push(areaCount + t(' 个区域'));
    if (rawCount)  importSummary.push(rawCount  + t(' 种原料'));
    html += '<div id="editorImportBar" style="display:flex;align-items:center;gap:10px;padding:5px 12px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;margin-bottom:10px">' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--success)">' + t('✓ 已导入') + '</span>' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + importSummary.join(' · ') + '</span>' +
      '<div style="flex:1"></div>' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('tde.openImportDrawer') + ' style="font-size:calc(11px * var(--font-scale));padding:2px 10px;display:inline-flex;align-items:center;gap:4px">' + icon('maximize',{size:12}) + ' ' + t('补充/重新导入') + '</button>' +
    '</div>';
  } else {
    // 首次未导入：蓝色虚线提示块
    html += '<div id="editorImportBar" style="display:flex;align-items:center;gap:12px;padding:10px 14px;background:rgba(59,130,246,0.06);border:1px dashed var(--primary,#3B82F6);border-radius:8px;margin-bottom:12px;cursor:pointer" ' + gwAction('tde.openImportDrawer') + '>' +
      icon('maximize',{size:20}) +
      '<div style="flex:1">' +
        '<div style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--primary,#3B82F6)">' + t('从工艺图谱导入装置结构') + '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + t('进料口→原料 · 设备→工艺参数 · 采样点→中间产物 · 产品口→产品质量') + '</div>' +
      '</div>' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--primary,#3B82F6);white-space:nowrap;flex-shrink:0">' + t('点击导入 →') + '</span>' +
    '</div>';
  }

  // P0-A3：关联操作周期卡片（专家功能，向导模式隐藏）
  html += '<div class="ewz-expert-only">' + _buildCycleAssociationCard(detail) + '</div>';

  // 数据卡片（字段标识图例 + P2 工具栏 + 数据内容）
  var unfilledCount = (detail.process_metric_values || []).filter(function(m) {
    return m.actual_value == null;
  }).length;
  var totalMetricCount = (detail.process_metric_values || []).length;

  html += '<div class="card editor-focus-mode" id="editorDataCard">' +
    // 合并行：工具按钮（时序模式/只看未填）在前，字段标识图例放在其后（同一行，用户要求）
    '<div class="editor-data-toolbar">' +
      // 组① 录入辅助（帮你把数据填进来：拍照 / 文本 / 历史库）
      '<button class="editor-tool-btn" ' + gwAction('tde.showOcrPickModal') + ' title="' + t('从图片提取读数，核对原文后逐项确认') + '">' + t('拍照识别') + '</button>' +
      '<button class="editor-tool-btn" ' + gwAction('tde.showLlmExtractModal') + ' title="' + t('粘贴交接班/维修日志，AI 自动提取工况事件和数值，确认后写入系统') + '">' + t('从文本抽取') + '</button>' +
      '<button class="editor-tool-btn" ' + gwAction('tde.showHistorianBackfillModal') + ' title="' + t('从数据导入中心的历史库按锚点时刻自动回填 T-2/T-1/T₀ 三列（最近邻 ±15 分钟）') + '" style="display:inline-flex;align-items:center;gap:4px">' + icon('download', { size: 13 }) + t('从历史库取时序') + '</button>' +
      '<span class="editor-tool-sep"></span>' +
      // 组② 视图开关（切换看法：时序展开 / 只看未填）
      '<span class="ewz-expert-only" style="display:contents"><button id="temporalModeBtn" class="editor-tool-btn" ' + gwAction('tde.toggleTemporalMode') + ' title="' + t('一键展开/收起全部时序历史（T-2/T-1/T₀）') + '" style="display:inline-flex;align-items:center;gap:4px">' + icon('clock',{size:12}) + ' ' + t('时序模式') + '</button></span>' +
      (totalMetricCount === 0
        ? '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('暂无工艺字段') + '</span>'
        : unfilledCount > 0
          ? '<button id="emptyFilterBtn" class="editor-tool-btn" ' + gwAction('tde.toggleEmptyFilter') + ' title="' + t('只显示设定值和实际值均为空的行，快速找出遗漏项') + '" style="display:inline-flex;align-items:center;gap:4px">' + icon('search',{size:12}) + ' ' + t('只看未填') + '</button>' +
            '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + unfilledCount + ' / ' + totalMetricCount + t(' 项待填写') + '</span>'
          : '<span style="font-size:calc(11px * var(--font-scale));color:var(--success)">' + t('✓ 工艺参数已全部录入') + '</span>') +
      // 组③ 校验（填完才点：衡算检查）— 专家信息，向导模式隐藏
      '<span class="ewz-expert-only" style="display:contents">' +
        '<span class="editor-tool-sep"></span>' +
        '<button class="editor-tool-btn" style="display:inline-flex;align-items:center;gap:4px" ' + gwAction('tde.runTaskBalanceCheck', (detail.task && detail.task.id)) + ' title="' + t('按工艺图谱入/出边绑定的流量字段核算各节点物料平衡，残差超阈值则提示（仅警告不阻断；周期设备豁免）') + '">' + icon('scale',{size:13}) + ' ' + t('衡算检查') + '</button>' +
      '</span>' +
      // 字段标识图例（专家信息，向导模式隐藏）
      '<span class="ewz-expert-only" style="display:contents">' +
        '<span class="editor-tool-sep"></span>' +
        '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('字段标识：') + '</span>' +
        '<span title="' + t('可逆脱敏') + '"><span class="field-cls-badge cls-A" style="font-size:calc(9px * var(--font-scale));padding:0 5px;line-height:15px">A</span></span>' +
        '<span title="' + t('不可逆脱敏') + '"><span class="field-cls-badge cls-B" style="font-size:calc(9px * var(--font-scale));padding:0 5px;line-height:15px">B</span></span>' +
        '<span title="' + t('强制屏蔽不外发') + '"><span class="field-cls-badge cls-C" style="font-size:calc(9px * var(--font-scale));padding:0 5px;line-height:15px">C</span></span>' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--color-status-info,#00B4D8);display:inline-flex;align-items:center;gap:4px">' + icon('git-network',{size:11}) + t('已绑定图谱节点') + '</span>' +
        '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-left:auto" title="' + t('实际值与设定值偏差 >5% 时单元格染色提示') + '">' + t('偏差染色开启 · 分级在「保密与审计中心」配置') + '</span>' +
      '</span>' +
    '</div>' +
    '<div id="editorBalanceBanner"></div>' + // P0-D4：物料衡算校正结果横幅（手动检查/提交前自动填充）
    _buildGraphBindingOverview(detail) +
    renderEditorDataContent(detail) +
  '</div>';

  // ── 向导第 3 步：提交面板（仅向导+草稿渲染，默认隐藏，由步态切换显隐）──
  if (wizardSteps) html += _renderWizardStep3(taskId, detail);

  html += '</div>'; // end editor-main-col

  // ── 右侧来源对照停靠列（拍照/文本识别结果常驻并排，点击回填；无来源时收起）──
  html += _buildSourcePanel(taskId);

  html += '</div>'; // end editor-main-row

  // ── 向导底部导航（上一步 / 下一步）──
  if (wizardSteps) html += _renderWizardFooter(taskId);

  // ── 图谱导入右侧抽屉（fixed，初始隐藏）──
  html += _buildImportDrawer(taskId);

  // 向导/专家模式：套一层根类，驱动 CSS 隐藏专家组件（TOC/工具栏/事件/数据质量/本地文档…）
  if (wizard) html = '<div class="editor-wizard-root">' + html + '</div>';

  return html;
}

// ── 任务向导：头部 / 第3步面板 / 底部 / 步态切换 ──────────────────────────────
function _renderWizardHeader() {
  var segs = _WIZARD_STEPS.map(function(s) {
    var state = s.key < _wizardStep ? 'done' : (s.key === _wizardStep ? 'active' : 'todo');
    return '<div class="ewz-step ewz-' + state + '" ' + gwAction('tde.editorWizardGoStep', s.key) + '>' +
      '<span class="ewz-step-no">' + (state === 'done' ? '✓' : s.key) + '</span>' +
      '<span class="ewz-step-label">' + t(s.label) + '</span>' +
    '</div>';
  }).join('<span class="ewz-arrow">→</span>');
  return '<div class="editor-wizard-bar">' +
    '<div class="ewz-steps">' + segs + '</div>' +
    '<div class="ewz-guide" id="ewzGuide"></div>' +
  '</div>';
}

function _wizardReadinessHtml(rd) {
  return rd.ready
    ? '<div style="color:var(--success);font-size:calc(13px * var(--font-scale));font-weight:600">✓ ' + t('必填项已齐全，可以提交分析') + '</div>'
    : '<div style="color:var(--warning);font-size:calc(12px * var(--font-scale));display:flex;align-items:flex-start;gap:4px">' + icon('alert',{size:12,color:'var(--warning)'}) + '<div>' + t('尚缺：') + escapeHtml(rd.missing.join('、')) +
        '<div style="color:var(--text-muted);margin-top:4px">' + t('可返回第 2 步补填；若已在别处填好请先点「保存」。') + '</div></div></div>';
}

function _renderWizardStep3(taskId, detail) {
  var rd = _computeSubmissionReadiness(detail);
  return '<div id="editorWizardStep3" class="data-panel" style="display:none;padding:20px">' +
    '<div style="font-size:calc(15px * var(--font-scale));font-weight:600;margin-bottom:10px">' + t('提交分析') + '</div>' +
    '<div id="editorWizardReadiness" role="status">' + _wizardReadinessHtml(rd) + '</div>' +
    '<div style="margin:14px 0;padding:12px 14px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.8">' +
      '<div style="font-weight:600;color:var(--text-primary);margin-bottom:4px">' + t('接下来会发生什么') + '</div>' +
      t('① 系统先对数据脱敏，再交给 AI 分析；') + '<br>' +
      t('② 分析完成后，到「分析任务中心」点开本任务即可看到红卡（拦截）/绿卡（通过）建议；') + '<br>' +
      t('③ 你只需照建议执行，并回填执行结果即可。') +
    '</div>' +
    '<button id="editorWizardSubmit" class="btn btn-primary" ' + (rd.ready ? '' : 'disabled ') + 'style="font-size:calc(14px * var(--font-scale));padding:10px 28px" ' + gwAction('tde.submitTaskForReview', taskId) + '>' + t('提交分析') + '</button>' +
  '</div>';
}

function _renderWizardFooter(taskId) {
  return '<div class="editor-wizard-foot">' +
    '<button class="btn btn-outline" id="ewzBack" ' + gwAction('tde.editorWizardBack') + '>← ' + t('上一步') + '</button>' +
    '<div style="flex:1"></div>' +
    '<button class="btn btn-primary" id="ewzNext" ' + gwAction('tde.editorWizardNext', taskId) + '>' + t('下一步') + ' →</button>' +
  '</div>';
}

// 应用当前步：显隐 import/data/step3 三大块 + 同步头部步态、引导文案、底部按钮
function _applyEditorWizardStep(n) {
  _wizardStep = Math.max(1, Math.min(3, n));
  var importBar = document.getElementById('editorImportBar');
  var dataCard = document.getElementById('editorDataCard');
  var step3 = document.getElementById('editorWizardStep3');
  if (importBar) importBar.style.display = (_wizardStep === 1) ? '' : 'none';
  if (dataCard) dataCard.style.display = (_wizardStep === 2) ? '' : 'none';
  if (step3) step3.style.display = (_wizardStep === 3) ? '' : 'none';
  // 顶部导航区（进度轨/工况图/切换条）随第 2 步显隐（步1=导入、步3=提交时不显示）
  _editorSyncTopNav(_wizardStep === 2);
  var steps = document.querySelectorAll('.editor-wizard-bar .ewz-step');
  steps.forEach(function(el, i) {
    var key = i + 1;
    el.classList.remove('ewz-done', 'ewz-active', 'ewz-todo');
    el.classList.add(key < _wizardStep ? 'ewz-done' : (key === _wizardStep ? 'ewz-active' : 'ewz-todo'));
    var no = el.querySelector('.ewz-step-no');
    if (no) no.textContent = (key < _wizardStep) ? '✓' : String(key);
  });
  var guide = document.getElementById('ewzGuide');
  if (guide) guide.textContent = t(_WIZARD_STEPS[_wizardStep - 1].guide);
  var back = document.getElementById('ewzBack');
  var next = document.getElementById('ewzNext');
  if (back) back.style.visibility = (_wizardStep === 1) ? 'hidden' : 'visible';
  if (next) next.style.display = (_wizardStep === 3) ? 'none' : '';
  // 进入第 2 步：应用单区聚焦（沿用上次/取首个 pane）+ 进度轨置顶对齐
  if (_wizardStep === 2 && document.querySelector('.editor-area-rail')) {
    _applyInitialFocus();
    _pinEditorRail();
  }
}

window.editorWizardGoStep = function(n) { _applyEditorWizardStep(n); };
window.editorWizardBack = function() { _applyEditorWizardStep(_wizardStep - 1); };
window.editorWizardNext = function(taskId) {
  if (_wizardStep === 1 && !window._editorHasImported) {
    showToast(t('请先在第 1 步导入装置结构'), 'info');
    if (typeof openImportDrawer === 'function') openImportDrawer();
    return;
  }
  _applyEditorWizardStep(_wizardStep + 1);
};
window.toggleEditorWizardMode = function() {
  _editorWizardMode = !_isEditorWizardMode();
  renderTaskDataEditor();
};

// ── P1：左侧 TOC 导航 ────────────────────────────────────────────────────────

function _buildEditorTOC(detail) {
  var areas = detail.device_areas || [];
  var taskType = (detail.task && detail.task.task_type) || '';
  var c = calcEditorCompletion(detail);
  var areaMap = _calcAreaCompletionMap(detail);

  // warnEmpty=true（区域有字段但一项未填）时，标题前缀一个红点提示"尚未开始"
  function tocItem(label, anchor, icon, pct, sub, warnEmpty) {
    var dot = warnEmpty
      ? '<span class="editor-toc-dot" title="' + t('尚未开始填写') + '"></span>'
      : '';
    return '<div class="editor-toc-item' + (sub ? ' editor-toc-sub' : '') + '" data-anchor="' + anchor + '" ' + gwAction('tde.editorTocNav', anchor) + '>' +
      '<span>' + icon + '</span>' +
      dot +
      '<span style="overflow:hidden;text-overflow:ellipsis;flex:1">' + label + '</span>' +
      (pct >= 0 ? '<span style="font-size:calc(9px * var(--font-scale));font-family:var(--font-mono);color:' + (pct >= 100 ? 'var(--success)' : pct >= 50 ? 'var(--primary)' : 'var(--text-muted)') + '">' + pct + '%</span>' : '') +
    '</div>';
  }

  var html = '<nav class="editor-toc" id="editorTOC">';
  html += '<div style="padding:6px 12px 4px;font-size:calc(10px * var(--font-scale));color:var(--text-muted);font-weight:600;letter-spacing:0.06em">' + t('数据录入导航') + '</div>';
  var rawWarn = (detail.raw_material_metrics || []).length > 0 && c.rawPct === 0;
  html += tocItem(t('原料条件'), 'editorRawMaterials', '', c.rawPct, false, rawWarn);

  // 工艺反推任务：装置区域整区隐藏，TOC 同步不显示
  if (taskType !== 'process_reverse') {
    html += '<div class="editor-toc-sep">' + t('装置区域') + '</div>';
    if (areas.length === 0) {
      html += '<div style="padding:4px 12px;font-size:calc(11px * var(--font-scale));color:var(--text-disabled)">' + t('暂无（先导入图谱）') + '</div>';
    } else {
      areas.forEach(function(area) {
        var am = areaMap[area.id];
        var areaPct = am ? am.pct : -1;
        var warnEmpty = !!(am && am.total > 0 && am.filled === 0);
        html += tocItem(escapeHtml(_editorAreaDisplayName(area)), 'editorArea_' + area.id, '', areaPct, true, warnEmpty);
      });
    }
  }

  if (taskType !== 'raw_material_reverse' && taskType !== 'process_reverse') {
    html += tocItem(t('中间产物'), 'editorStageResults', '', -1, false);
  }
  var prodWarn = (detail.product_result_values || []).length > 0 && c.prodPct === 0;
  html += tocItem(t('产品质量'), 'editorProductResults', '', c.prodPct, false, prodWarn);
  html += tocItem(t('工况事件'), 'editorEventsAnchor', '', -1, false);
  html += '</nav>';
  return html;
}

window.editorTocNav = function(anchor) {
  var el = document.getElementById(anchor);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

// ── 顶部横向进度轨 + 单区聚焦 ────────────────────────────────────────────────
// pane 规格：与 renderEditorDataContent 里的 data-pane 一一对应（顺序即轨道卡片顺序）
function _buildEditorPaneSpec(detail) {
  var taskType = (detail.task && detail.task.task_type) || '';
  var secReq = _EDITOR_SECTION_REQUIREMENT[taskType] || {};
  var procReqLevel = _EDITOR_PROC_REQUIREMENT[taskType] || 'required';
  var spec = [];
  // 原料
  var rawMetrics = detail.raw_material_metrics || [];
  var rawFilled = rawMetrics.filter(function(m) { return m.value_number != null || (m.value_text && String(m.value_text).trim()); }).length;
  spec.push({ key: 'raw', label: '原料条件', filled: rawFilled, total: rawMetrics.length, req: secReq.source || 'required' });
  // 装置区域（每区一卡）
  if (taskType !== 'process_reverse') {
    var areas = detail.device_areas || [];
    if (areas.length === 0) {
      spec.push({ key: 'device', label: '工艺参数', filled: 0, total: 0, info: true, req: procReqLevel });
    } else {
      var amap = _calcAreaCompletionMap(detail);
      areas.forEach(function(area) {
        var am = amap[area.id] || { filled: 0, total: 0 };
        spec.push({ key: 'area_' + area.id, label: _editorAreaDisplayName(area), filled: am.filled, total: am.total, req: procReqLevel });
      });
    }
  } else {
    spec.push({ key: 'device', label: '工艺参数', filled: 0, total: 0, info: true, req: 'na' });
  }
  // 中间产物
  if (taskType !== 'raw_material_reverse' && taskType !== 'process_reverse') {
    var stageR = detail.stage_result_values || [];
    var stageFilled = stageR.filter(function(r) { return r.current_value_number != null || r.target_value_number != null; }).length;
    spec.push({ key: 'stage', label: '中间产物', filled: stageFilled, total: stageR.length, req: secReq.sample || 'optional' });
  }
  // 产品质量
  var prod = detail.product_result_values || [];
  var prodFilled = prod.filter(function(p) { return p.current_value_number != null || p.target_value_number != null; }).length;
  spec.push({ key: 'product', label: '产品质量', filled: prodFilled, total: prod.length, req: secReq.sink || 'required' });
  // 工况事件（无填写要求徽章）
  spec.push({ key: 'events', label: '工况事件', filled: 0, total: 0, info: true });
  return spec;
}

// 进度轨柔和填写要求徽章（不用刺眼红，用 warning 或中性描边）
function _editorRailReqBadge(level) {
  if (!level || level === 'na' || level === 'info') return '';
  var styleMap = {
    required:  'color:var(--warning,#F59E0B);border-color:color-mix(in srgb,var(--warning,#F59E0B) 45%,transparent)',
    suggested: 'color:var(--text-secondary);border-color:var(--border)',
    optional:  'color:var(--text-muted);border-color:var(--border);opacity:0.7',
    reverse:   'color:var(--text-muted);border-color:var(--border)'
  };
  var labelMap = { required: '★必填', suggested: '建议填', optional: '选填', reverse: '反推专用' };
  var s = styleMap[level] || styleMap.optional;
  var l = labelMap[level] || labelMap.optional;
  return '<span class="gw-tag" style="font-size:calc(9px * var(--font-scale));margin-left:4px;' + s + '">' + t(l) + '</span>';
}

function _buildEditorAreaRail(detail) {
  var spec = _buildEditorPaneSpec(detail);
  // 工况事件（开停车/异常/维修）是操作员核心上下文，向导态保留该 pane 可填可聚焦；
  // 同 pane 内的专家项（数据可信度/本地资料）由 ewz-expert-only / CSS 隐藏，pane 非空壳。
  window._editorPaneKeys = spec.map(function(s) { return s.key; });
  var cards = spec.map(function(s) {
    var state, stat;
    if (s.info) { state = 'info'; stat = ''; }
    else if (s.total === 0) { state = 'empty'; stat = '0/0'; }
    else if (s.filled >= s.total) { state = 'done'; stat = s.filled + '/' + s.total + t(' 完成'); }
    else if (s.filled === 0) { state = 'todo'; stat = s.filled + '/' + s.total + t(' 未填'); }
    else { state = 'partial'; stat = s.filled + '/' + s.total + t(' 填写中'); }
    return '<div class="ed-rail-card ed-rail-' + state + '" data-pane="' + s.key + '" ' + gwAction('tde.editorFocusPane', s.key) + ' title="' + escapeHtml(s.label) + '">' +
      '<div class="ed-rail-label">' + escapeHtml(s.label) + (state === 'todo' ? ' <span class="ed-rail-dot"></span>' : '') + _editorRailReqBadge(s.req) + '</div>' +
      (stat ? '<div class="ed-rail-stat">' + stat + '</div>' : '<div class="ed-rail-stat ed-rail-muted">' + t('可选') + '</div>') +
    '</div>';
  }).join('');
  return '<div class="editor-area-rail" id="editorAreaRail">' + cards + '</div>';
}

// 顶部进度条段点击：聚焦态→聚焦对应 pane；否则回退滚动定位
window.editorRibbonNav = function(anchor) {
  var map = { editorRawMaterials: 'raw', editorProductResults: 'product', editorStageResults: 'stage', editorEventsAnchor: 'events' };
  var key = map[anchor];
  if (anchor === 'editorDeviceAreas') {
    key = (window._editorPaneKeys || []).filter(function(k) { return k.indexOf('area_') === 0; })[0] || 'device';
  }
  var keys = window._editorPaneKeys || [];
  if (document.querySelector('.editor-area-rail') && key && keys.indexOf(key) >= 0) {
    editorFocusPane(key);
  } else {
    var el = document.getElementById(anchor);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
};

// 单区聚焦：仅显示选中 pane，顶部轨卡片同步高亮
window.editorFocusPane = function(key) {
  window._editorFocusPane = key;
  document.querySelectorAll('.editor-pane').forEach(function(p) {
    p.classList.toggle('is-active', p.getAttribute('data-pane') === key);
  });
  document.querySelectorAll('.ed-rail-card').forEach(function(c) {
    c.classList.toggle('active', c.getAttribute('data-pane') === key);
  });
  var sc = document.getElementById('editorScrollContainer');
  if (sc) sc.scrollTop = 0;
  // 新可见 pane 的已填值跑一遍校验着色
  setTimeout(_initEditorValidation, 0);
};

// 顶部进度轨置顶：把 sticky 轨道的 top 对齐到任务条实际高度（随字号缩放自适应）
function _pinEditorRail() {
  var rail = document.querySelector('.editor-area-rail');
  var ribbon = document.getElementById('editorRibbonBar');
  if (!rail || !ribbon) return;
  var ribbonH = ribbon.offsetHeight;
  rail.style.setProperty('--editor-rail-top', ribbonH + 'px');
  // 表格表头吸顶到「任务条 + 进度轨」下沿，避免被置顶轨道遮住
  var card = document.getElementById('editorDataCard');
  if (card) card.style.setProperty('--editor-thead-top', (ribbonH + rail.offsetHeight) + 'px');
}

// 首次/重渲后应用初始聚焦：沿用上次选中的 pane（若仍存在），否则取第一个
function _applyInitialFocus() {
  var keys = window._editorPaneKeys || [];
  if (!keys.length) return;
  var key = (window._editorFocusPane && keys.indexOf(window._editorFocusPane) >= 0) ? window._editorFocusPane : keys[0];
  editorFocusPane(key);
}

// ── 工况图录入视图（Phase 3）：只读 P&ID 画布，节点按填写进度着色，点节点→聚焦对应录入区 ──
// 设计：纯渲染 + 读取，不新增 IPC/不改导入数据。拓扑来自已加载的 _editorGraphNodeById/
// _editorGraphEdges（含 x/y），填写状态来自 detail（与进度轨同源）。点节点复用 editorFocusPane。

var _editorGraph = null; // 编辑器内只读 X6 实例
// Q10：介质流向动画开关（默认开；setting=graph_flow_animation，'0'=关；系统「减少动态」强制关）。
// 由 renderTaskDataEditor 在渲染前异步刷新；_editorBuildGraphViewEdge 读它。
var _editorFlowAnim = true;
async function _loadEditorFlowAnim() {
  var rm = false;
  try { rm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { /* 忽略非关键回退异常 */ }
  try { var vResult = await window.api.settingsControl.getPreference('graph_flow_animation'); var v = vResult && vResult.ok ? vResult.data : vResult; _editorFlowAnim = (v !== '0') && !rm; }
  catch (e) { _editorFlowAnim = !rm; }
}

// 与 importSubgraph 同源：除三个特殊 IO 类型外，设备由任务已导入单元决定。
function _editorGraphDevice(n) {
  return n.node_type !== 'source' && n.node_type !== 'sink' && n.node_type !== 'sample';
}
// 填写状态 → 描边色（与顶部进度轨 ed-rail 配色一致；此处颜色编码「填写进度」而非设备类型）
var _EDITOR_STATE_COLOR = {
  done:    'var(--success, #22C55E)',
  partial: 'var(--primary, #3B82F6)',
  todo:    'var(--warning, #F59E0B)',
  empty:   'var(--text-muted, #5C6A7F)',
  info:    'var(--text-muted, #5C6A7F)',
};

function _editorNodeState(filled, total, info) {
  if (info) return 'info';
  if (!total) return 'empty';
  if (filled >= total) return 'done';
  if (filled === 0) return 'todo';
  return 'partial';
}

// 把本任务导入的子图（节点+边+逐节点填写状态+所属 pane）构建为渲染模型。
function _editorBuildGraphModel(detail) {
  var nodesById = _editorGraphNodeById || {};
  var edges = _editorGraphEdges || [];

  var stages = detail.process_stages || [];
  var units  = detail.process_units || [];
  var stageArea = {}; stages.forEach(function(s) { stageArea[s.id] = s.task_device_area_id; });
  var unitByCode = Object.create(null), unitArea = {};
  units.forEach(function(u) { if (u.unit_code) unitByCode[u.unit_code] = u; unitArea[u.id] = stageArea[u.task_process_stage_id]; });

  // 逐 unit 的工艺测点填写
  var metricsByUnit = {};
  (detail.process_metric_values || []).forEach(function(m) {
    var k = m.task_process_unit_id;
    if (!metricsByUnit[k]) metricsByUnit[k] = { filled: 0, total: 0 };
    metricsByUnit[k].total++;
    if (m.actual_value != null || m.setpoint_value != null) metricsByUnit[k].filled++;
  });
  // 已导入原料 node_code 集
  var matCodes = Object.create(null); (detail.raw_materials || []).forEach(function(r) { if (r.material_type_code) matCodes[r.material_type_code] = 1; });
  // 原料/中间/产品 pane 聚合状态（与进度轨同源）
  var paneState = {};
  _buildEditorPaneSpec(detail).forEach(function(s) { paneState[s.key] = _editorNodeState(s.filled, s.total, s.info); });

  // 1) 种子：node_code 命中 unit 的设备 + 命中原料的进料口
  var included = Object.create(null);
  var pc = detail.task && detail.task.process_code;
  function inScope(n) { return n && (n.process_code === null || (pc && n.process_code === pc)); }
  Object.keys(nodesById).forEach(function(id) {
    var n = nodesById[id]; if (!inScope(n)) return;
    if (_editorGraphDevice(n) && n.node_code && unitByCode[n.node_code]) included[id] = true;
    else if (n.node_type === 'source' && n.node_code && matCodes[n.node_code]) included[id] = true;
  });
  // 2) 沿边扩展一跳：把与种子相连的 IO 口（source/sink/sample）与命中设备纳入，还原导入子图
  edges.forEach(function(e) {
    [[e.from_node, e.to_node], [e.to_node, e.from_node]].forEach(function(pair) {
      var seed = pair[0], other = pair[1];
      if (included[seed] && inScope(nodesById[other]) && !included[other]) {
        var nt = nodesById[other].node_type;
        if (nt === 'source' || nt === 'sink' || nt === 'sample') included[other] = true;
        else if (nodesById[other].node_code && unitByCode[nodesById[other].node_code]) included[other] = true;
      }
    });
  });

  function paneKeyFor(n) {
    if (n.node_type === 'source') return 'raw';
    if (n.node_type === 'sample') return 'stage';
    if (n.node_type === 'sink')   return 'product';
    var u = unitByCode[n.node_code];
    if (u) { var aid = unitArea[u.id]; if (aid != null) return 'area_' + aid; }
    return null;
  }
  function stateFor(n) {
    if (n.node_type === 'source') return paneState['raw'] || 'empty';
    if (n.node_type === 'sample') return paneState['stage'] || 'empty';
    if (n.node_type === 'sink')   return paneState['product'] || 'empty';
    var u = unitByCode[n.node_code];
    if (u) { var mm = metricsByUnit[u.id]; return mm ? _editorNodeState(mm.filled, mm.total) : 'empty'; }
    return 'empty';
  }

  var outNodes = [];
  Object.keys(included).forEach(function(id) {
    var n = nodesById[id];
    outNodes.push({
      id: id, node_type: n.node_type,
      x: typeof n.x === 'number' ? n.x : 0,
      y: typeof n.y === 'number' ? n.y : 0,
      label: n.display_name || n.node_code || id,
      node_code: n.node_code || id,
      display_name: n.display_name || n.node_code || id,
      medium: n.medium || '',
      paneKey: paneKeyFor(n), state: stateFor(n),
    });
  });
  var outEdges = [];
  edges.forEach(function(e) {
    if (included[e.from_node] && included[e.to_node]) {
      outEdges.push({ source: e.from_node, target: e.to_node, edge_type: e.edge_type, feedback: !!e.is_feedback_loop });
    }
  });
  return { nodes: outNodes, edges: outEdges };
}

// X6 渲染成 SVG，fill 写 var(--css) 浏览器不解析→回退黑色（节点黑底看不清字根因）。解析成具体色值。
function _editorCssColor(name, fallback) {
  try { var v = (getComputedStyle(document.body).getPropertyValue(name) || '').trim(); return v || fallback; }
  catch (e) { return fallback; }
}

function _editorBuildGraphViewNode(nd) {
  var color = _EDITOR_STATE_COLOR[nd.state] || _EDITOR_STATE_COLOR.empty;
  var sym = (typeof pidSymbolFor === 'function') ? pidSymbolFor(nd.node_type) : null;
  var bodyFill  = _editorCssColor('--bg-secondary', 'var(--color-legacy-1c1f2a)');
  var labelFill = _editorCssColor('--text-primary', 'var(--color-legacy-dde3ec)');
  var base = { id: nd.id, x: nd.x, y: nd.y, zIndex: 10, label: nd.label, data: { paneKey: nd.paneKey, state: nd.state, node_code: nd.node_code, display_name: nd.display_name, medium: nd.medium } };
  if (sym) {
    base.width = sym.w; base.height = sym.h; base.shape = 'pid';
    base.attrs = {
      body:  { d: sym.d, fill: bodyFill, stroke: color, strokeWidth: 1.6, cursor: 'pointer' },
      label: { fill: labelFill, fontSize: 11, textWrap: { width: Math.max(sym.w, 72), ellipsis: true }, cursor: 'pointer' },
    };
  } else {
    // 回退：圆角矩形（仅当 pidSymbolFor 既未精确命中、也未关键字就近匹配到符号的未知自定义类型）
    base.width = 86; base.height = 44; base.shape = 'rect';
    base.attrs = {
      body:  { fill: bodyFill, stroke: color, strokeWidth: 1.6, rx: 8, ry: 8, cursor: 'pointer' },
      label: { fill: labelFill, fontSize: 11, textWrap: { width: 76, ellipsis: true }, cursor: 'pointer' },
    };
  }
  return base;
}

function _editorBuildGraphViewEdge(ed) {
  var color = ed.feedback ? 'var(--color-legacy-f43f5e)' : ((ed.edge_type === 'energy' || ed.edge_type === 'signal') ? 'var(--color-legacy-94a1b5)' : 'var(--color-legacy-10b981)');
  var dash  = ed.edge_type === 'energy' ? '6 4' : ed.edge_type === 'signal' ? '2 4' : null;
  var line  = { stroke: color, strokeWidth: 1.4, targetMarker: { name: 'block', width: 9, height: 7, fill: color } };
  if (dash) line.strokeDasharray = dash;
  // Q10：物料流边（非能量/信号）介质流向动画——虚线沿 source→target 流动。
  if (_editorFlowAnim && ed.edge_type !== 'energy' && ed.edge_type !== 'signal') {
    line.strokeDasharray = '6 4';
    line.style = { animation: 'pgFlowDash 0.6s linear infinite' };
  }
  return {
    source: ed.source, target: ed.target, zIndex: 5,
    router: { name: 'manhattan', args: { padding: 10 } },
    connector: { name: 'jumpover', args: { type: 'arc', size: 4 } },
    attrs: { line: line },
  };
}

// 依赖和容器在当前任务下就绪后才绘图。
function _editorInitGraphView(container, model) {
  if (typeof registerPidSymbols === 'function') registerPidSymbols();
  var wrap = document.getElementById('editorGraphCanvasWrap');
  var w = wrap ? wrap.clientWidth : 600;
  var h = wrap ? wrap.clientHeight : 280;
  _editorGraph = new window.X6.Graph({
    container: container, width: w, height: h, autoResize: true,
    background: { color: _editorCssColor('--bg-primary', 'var(--color-legacy-12151c)') },
    grid: { visible: false },
    interacting: { nodeMovable: false, edgeMovable: false, edgeLabelMovable: false, arrowheadMovable: false, vertexMovable: false, vertexAddable: false, vertexDeletable: false },
    panning: { enabled: true, eventTypes: ['leftMouseDown'] },
    mousewheel: { enabled: true, zoomAtMousePosition: true, modifiers: null, minScale: 0.3, maxScale: 3 },
    connecting: { enabled: false }, selecting: { enabled: false },
  });
  model.nodes.forEach(function(nd) { _editorGraph.addNode(_editorBuildGraphViewNode(nd)); });
  model.edges.forEach(function(ed) { _editorGraph.addEdge(_editorBuildGraphViewEdge(ed)); });
  _editorGraph.centerContent();
  _editorGraph.zoomToFit({ padding: 24, maxScale: 1.4 });
  _editorGraph.on('node:click', function(params) {
    var cell = params.node; if (!cell) return;
    var d = cell.getData() || {};
    if (d.paneKey && window._editorPaneKeys && window._editorPaneKeys.indexOf(d.paneKey) >= 0) editorFocusPane(d.paneKey);
    _editorHighlightGraphNode(cell.id);
  });
  _editorGraph.on('node:mouseenter', function(params) {
    var d = (params.node && params.node.getData()) || {};
    if (typeof window.gwShowNodeTooltip === 'function') window.gwShowNodeTooltip(d, params.e);
  });
  _editorGraph.on('node:mousemove', function(params) {
    if (typeof window.gwMoveNodeTooltip === 'function') window.gwMoveNodeTooltip(params.e);
  });
  _editorGraph.on('node:mouseleave', function() {
    if (typeof window.gwHideNodeTooltip === 'function') window.gwHideNodeTooltip();
  });
}

function _editorHighlightGraphNode(id) {
  if (!_editorGraph) return;
  _editorGraph.getNodes().forEach(function(n) { n.attr('body/strokeWidth', n.id === id ? 3 : 1.6); });
}

function _editorDestroyGraphView() {
  if (_editorGraph) { try { _editorGraph.dispose(); } catch (e) { /* ignore */ } _editorGraph = null; }
  if (typeof window.gwHideNodeTooltip === 'function') window.gwHideNodeTooltip();
}

// 顶部导航区当前是否应可见（专家态：已导入即显；向导态：仅第 2 步）
function _editorTopNavShouldShow() {
  if (!window._editorHasImported) return false;
  if (_wizardActive) return _wizardStep === 2;
  return true;
}

// 协调进度轨 / 工况图画布 / 切换条三者显隐 + 按需初始化/销毁 X6。
var _editorGraphGeneration = 0;
function _editorSyncTopNav(show) {
  var generation = ++_editorGraphGeneration;
  var rail = document.getElementById('editorAreaRail');
  var canvasWrap = document.getElementById('editorGraphCanvasWrap');
  var bar = document.getElementById('editorGraphViewBar');
  var btn = document.getElementById('editorGraphViewToggle');
  var graphOn = !!window._editorGraphView;
  if (bar) bar.style.display = show ? 'flex' : 'none';
  if (rail) rail.style.display = (show && !graphOn) ? '' : 'none';
  if (canvasWrap) canvasWrap.style.display = (show && graphOn) ? '' : 'none';
  if (btn) btn.innerHTML = graphOn ? (icon('list',{size:12}) + ' ' + t('表格视图')) : (icon('maximize',{size:12}) + ' ' + t('工况图'));
  if (show && graphOn) {
    var container = document.getElementById('editorGraphCanvas');
    var model = window._editorGraphModel;
    var task = currentEditTaskId;
    if (!container || !model || !model.nodes || !model.nodes.length) {
      window._editorGraphView = false;
      _editorSyncTopNav(show);
      if (container) showToast(t('本任务暂无可呈现的工艺图节点'), 'info');
      return;
    }
    _editorDestroyGraphView();
    return mountReadOnlyX6(container, {
      current: function() {
        return currentPage === 'page-task-data-editor' && generation === _editorGraphGeneration &&
          window._editorGraphView && model === window._editorGraphModel && task === currentEditTaskId &&
          task === window._currentEditorTaskId;
      },
      draw: function() { _editorInitGraphView(container, model); if (rail) _pinEditorRail(); },
      dispose: _editorDestroyGraphView
    });
  } else {
    _editorDestroyGraphView();
  }
}

window.toggleEditorGraphView = function() {
  window._editorGraphView = !window._editorGraphView;
  _editorSyncTopNav(_editorTopNavShouldShow());
};

function _buildEditorGraphViewBar() {
  var on = !!window._editorGraphView;
  return '<div id="editorGraphViewBar" style="display:none;align-items:center;gap:8px;margin-bottom:8px">' +
    '<button id="editorGraphViewToggle" class="btn btn-outline btn-sm" ' + gwAction('tde.toggleEditorGraphView') + ' ' +
      'style="font-size:calc(11px * var(--font-scale));white-space:nowrap;display:inline-flex;align-items:center;gap:4px" title="' + t('在工艺图（点设备就地填）与进度轨/表格之间切换') + '">' +
      (on ? (icon('list',{size:12}) + ' ' + t('表格视图')) : (icon('maximize',{size:12}) + ' ' + t('工况图'))) + '</button>' +
    '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('点工艺图上的设备 → 跳到它的录入区') + '</span>' +
  '</div>';
}

function _buildEditorGraphViewCanvas() {
  function legend(c, l) { return '<span style="display:inline-flex;align-items:center;gap:4px"><span style="width:9px;height:9px;border-radius:2px;border:2px solid ' + c + '"></span>' + l + '</span>'; }
  return '<div id="editorGraphCanvasWrap" style="display:none;position:relative;height:280px;margin-bottom:12px;' +
      'border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--bg-primary)">' +
      '<div id="editorGraphCanvas" style="width:100%;height:100%"></div>' +
      '<div style="position:absolute;left:8px;bottom:8px;pointer-events:none;display:flex;gap:10px;' +
        'font-size:calc(10px * var(--font-scale));background:var(--bg-secondary);border:1px solid var(--border);' +
        'border-radius:6px;padding:3px 8px;color:var(--text-muted)">' +
        legend('var(--success,#22C55E)', t('已填')) + legend('var(--primary,#3B82F6)', t('部分')) +
        legend('var(--warning,#F59E0B)', t('未填')) + legend('var(--text-muted,#5C6A7F)', t('空')) +
      '</div>' +
    '</div>';
}

// ── P1：图谱导入抽屉 ─────────────────────────────────────────────────────────

function _buildImportDrawer(taskId) {
  return '' +
    '<div id="editorImportDrawer" style="position:fixed;top:0;right:0;bottom:0;width:400px;z-index:300;' +
      'background:var(--bg-card,#1C2333);border-left:1px solid var(--border);' +
      'box-shadow:-6px 0 24px rgba(0,0,0,0.35);transform:translateX(100%);' +
      'transition:transform 0.22s cubic-bezier(0.4,0,0.2,1);display:flex;flex-direction:column">' +
      // 抽屉头
      '<div style="padding:12px 16px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:10px;flex-shrink:0">' +
        '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;display:inline-flex;align-items:center;gap:6px">' + icon('maximize',{size:14}) + t('从工艺图谱导入') + '</span>' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);flex:1">' + t('按节点类型自动归类到录入区') + '</span>' +
        '<button ' + gwAction('tde.closeImportDrawer') + ' style="background:none;border:none;cursor:pointer;font-size:calc(18px * var(--font-scale));color:var(--text-muted);padding:0 4px;line-height:1" title="' + t('关闭') + '">✕</button>' +
      '</div>' +
      // 抽屉体（可滚动）
      '<div style="flex:1;overflow-y:auto;padding:12px 14px">' +
        '<div id="editorGraphImportPanel" style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('正在加载工艺图谱节点…') + '</div>' +
      '</div>' +
      // 抽屉底部操作
      '<div style="padding:10px 14px;border-top:1px solid var(--border);display:flex;gap:8px;flex-shrink:0">' +
        '<button class="btn btn-primary" ' + gwAction('tde.onDrawerImport', taskId) + ' style="flex:1;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;gap:6px">' + icon('download', { size: 13 }) + t('导入选中节点') + '</button>' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('tde.selectAllGraphImportNodes', true) + '>' + t('全选') + '</button>' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('tde.selectAllGraphImportNodes', false) + '>' + t('全不选') + '</button>' +
      '</div>' +
    '</div>' +
    '<div id="editorImportBackdrop" style="position:fixed;inset:0;z-index:299;background:rgba(0,0,0,0.28);opacity:0;pointer-events:none;transition:opacity 0.22s" ' + gwAction('tde.closeImportDrawer') + '></div>';
}

window.openImportDrawer = function() {
  var drawer = document.getElementById('editorImportDrawer');
  var backdrop = document.getElementById('editorImportBackdrop');
  if (drawer) drawer.style.transform = 'translateX(0)';
  if (backdrop) { backdrop.style.opacity = '1'; backdrop.style.pointerEvents = 'auto'; }
};

window.closeImportDrawer = function() {
  if (_graphImportView) _graphImportView.epoch = {};
  var drawer = document.getElementById('editorImportDrawer');
  var backdrop = document.getElementById('editorImportBackdrop');
  if (drawer) drawer.style.transform = 'translateX(100%)';
  if (backdrop) { backdrop.style.opacity = '0'; backdrop.style.pointerEvents = 'none'; }
};

// 确认回执才关闭，失败保留勾选。
window._onDrawerImport = async function(taskId) {
  return importFromGraphSubgraph(taskId);
};

// ── 来源对照面板：拍照/截图识别结果常驻右侧，逐项点击回填 ──────────────────────
// 设计：复用图谱导入抽屉同款 fixed 右侧滑出，但「无遮罩」——主录入区始终可交互，
// 实现"边看右侧来源、边在左侧填数"的誊抄台。每条来源的识别值是一颗可点芯片，
// 点击即写入对应字段输入框（走现有 input/change 验证保存流程），并把字段滚到视野中央。

// 停靠列（editor-main-row 内右侧；无来源时收起，主区占满；有来源时并排常驻）
function _buildSourcePanel(taskId) {
  return '' +
    // 收起时露在右缘的竖向重开标签（有来源时才显示）
    '<div id="sourcePanelTab" ' + gwAction('tde.openSourcePanel') + ' style="position:fixed;top:50%;right:0;transform:translateY(-50%);z-index:248;' +
      'display:none;writing-mode:vertical-rl;background:var(--primary,#3B82F6);color:var(--color-legacy-fff);' +
      'padding:12px 6px;border-radius:6px 0 0 6px;cursor:pointer;font-size:calc(12px * var(--font-scale));' +
      'box-shadow:-2px 0 8px rgba(0,0,0,0.25);letter-spacing:0.1em" title="' + t('重新打开来源对照面板') + '">' + t('来源对照') + '</div>' +
    '<div id="sourcePanel" class="editor-source-dock" style="display:none">' +
      '<div style="padding:12px 14px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:8px;flex-shrink:0">' +
        '<span style="font-size:calc(13px * var(--font-scale));font-weight:600">' + t('来源对照') + '</span>' +
        '<span id="sourcePanelMeta" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);flex:1">' + t('识别结果仅供核对，确认后逐项保存') + '</span>' +
        '<button ' + gwAction('tde.closeSourcePanel') + ' style="background:none;border:none;cursor:pointer;font-size:calc(18px * var(--font-scale));color:var(--text-muted);padding:0 4px;line-height:1" title="' + t('收起') + '">✕</button>' +
      '</div>' +
      '<div id="sourcePanelBody" style="flex:1;overflow-y:auto;padding:10px 12px;font-size:calc(12px * var(--font-scale))"></div>' +
      '<div style="padding:10px 12px;border-top:1px solid var(--border);display:flex;gap:8px;flex-shrink:0">' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('tde.showOcrPickModal') + ' style="white-space:nowrap" title="' + t('再拍一张/换一张图') + '">' + t('重新识别') + '</button>' +
      '</div>' +
    '</div>';
}

// 来源证据只在本任务本次编辑会话存在，不落模型日志或重用到其他任务。
window._sourceItems = window._sourceItems || [];
var _sourceCurrent = null;

function _recognitionBlockedLabel(reason) {
  switch (reason) {
    case 'NO_TASK_SCOPE': return t('任务未绑定可核对的工艺');
    case 'AMBIGUOUS_FIELD': return t('有多个对应字段，请手工核对');
    case 'NO_FIELD': return t('未精确匹配本任务的字段');
    case 'MISSING_UNIT': return t('原文或目标缺少单位，请手工核对');
    case 'UNIT_MISMATCH': return t('原文与目标单位不同，本次不直接换算');
    case 'UNVERIFIED_UNIT': return t('单位或量纲未登记，请手工核对');
    case 'LOW_OCR_CONFIDENCE': return t('文字识别置信度不足，请手工核对');
    case 'NO_SOURCE_EVIDENCE': return t('原文中找不到这条完整数值证据');
    case 'CONFLICTING_READINGS': return t('同一字段出现冲突读数，请手工核对');
    case 'NON_EXACT_VALUE': return t('原文为半定量、坏点或歧义数字，不可冒充精确读数');
    case 'NEGATED_CONTEXT': return t('原文为否定或未执行语境，已拦截并请人工核对');
    case 'NON_ACTUAL_CONTEXT': return t('原文为历史值、目标值、计划值或限值，不可冒充当前实测值');
    case 'CROSS_PARAMETER_VALUE': return t('原文该数值归属其他参数，已拦截防同值串用');
    default: return t('无法按明确读数解析原文');
  }
}

function _renderRecognitionSourceHtml(item) {
  if (!item) return '';
  var anchor = item.highlight_anchor;
  if (anchor && typeof anchor.clause_text === 'string' && anchor.clause_text.length > 0) {
    var relStart = typeof anchor.start === 'number' && typeof anchor.clause_start === 'number'
      ? Math.max(0, Math.min(anchor.clause_text.length, anchor.start - anchor.clause_start)) : -1;
    var relEnd = typeof anchor.end === 'number' && typeof anchor.clause_start === 'number'
      ? Math.max(0, Math.min(anchor.clause_text.length, anchor.end - anchor.clause_start)) : -1;
    var snippetHtml = (relStart >= 0 && relEnd > relStart)
      ? escapeHtml(anchor.clause_text.slice(0, relStart)) +
        '<mark style="background:var(--warning-10);color:var(--text-primary);padding:0 2px;border-radius:2px">' +
          escapeHtml(anchor.clause_text.slice(relStart, relEnd)) +
        '</mark>' +
        escapeHtml(anchor.clause_text.slice(relEnd))
      : escapeHtml(anchor.clause_text);
    var lineBadge = Number.isInteger(anchor.line_number) && anchor.line_number > 0
      ? '<span style="color:var(--text-muted);margin-right:4px">[' + t('第 {n} 行', { n: anchor.line_number }) + ']</span>' : '';
    return '<div class="source-item-raw">' + lineBadge + snippetHtml + '</div>';
  }
  return item.source_text ? '<div class="source-item-raw">' + escapeHtml(item.source_text) + '</div>' : '';
}

function _recognitionCanUse(item, taskId) {
  return !!(item && item.task_id === taskId && !item.block_reason && Number.isFinite(item.value) &&
    item.source_unit && item.target && item.target.unit && Number.isSafeInteger(item.target.row_id) &&
    item.target.row_id > 0 && item.source_text);
}

window.openSourcePanel = function(items) {
  var taskId = currentEditTaskId;
  if (!taskId) return;
  if (Array.isArray(items)) {
    var current = _recognitionOwner(taskId);
    if (!current()) return;
    _sourceCurrent = current;
    window._sourceTaskId = taskId;
    window._sourceItems = items.filter(function(item) { return item && item.task_id === taskId; })
      .map(function(item) { return Object.assign({}, item, { saved: false, pending: false }); });
  }
  if (window._sourceTaskId !== taskId || !_sourceCurrent || !_sourceCurrent()) return;
  _renderSourcePanelBody();
  var panel = document.getElementById('sourcePanel');
  var tab = document.getElementById('sourcePanelTab');
  if (panel) panel.style.display = 'flex';
  if (tab) tab.style.display = 'none';
};

window.closeSourcePanel = function() {
  var panel = document.getElementById('sourcePanel');
  var tab = document.getElementById('sourcePanelTab');
  if (panel) panel.style.display = 'none';
  if (tab) tab.style.display = (window._sourceTaskId === currentEditTaskId && window._sourceItems.length) ? 'block' : 'none';
};

function _renderSourcePanelBody() {
  var el = document.getElementById('sourcePanelBody');
  if (!el) return;
  var items = window._sourceTaskId === currentEditTaskId ? window._sourceItems : [];
  var meta = document.getElementById('sourcePanelMeta');
  if (!items.length) {
    if (meta) meta.textContent = t('尚无识别来源');
    el.innerHTML = '<p>' + t('没有可显示的识别预览。') + '</p>';
    return;
  }
  if (meta) meta.textContent = t('已保存 {n} 项，先核对原文与目标字段', { n: items.filter(function(item) { return item.saved; }).length });
  el.innerHTML = items.map(function(item, index) {
    var ready = _recognitionCanUse(item, currentEditTaskId);
    var target = item.target;
    var conf = Number.isFinite(item.confidence) ? Math.round(item.confidence * 100) + '%' : '';
    return '<div class="source-item' + (item.saved ? ' source-item-done' : '') + '">' +
      '<div class="source-item-name">' + escapeHtml(item.raw_label || t('原文')) + '</div>' +
      '<div>' + t('来源读数：') + escapeHtml(item.value != null ? String(item.value) : '—') + ' ' + escapeHtml(item.source_unit || '—') + '</div>' +
      (target ? '<div>' + t('目标测点与单位：') + escapeHtml(target.field_name || target.field_code) + ' · ' + escapeHtml(target.unit || '—') + '</div>' : '') +
      (item.match_mode === 'row_cluster' && Array.isArray(item.source_boxes) && item.source_boxes.length > 1
        ? '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + t('同行多框重组（{n} 框）', { n: item.source_boxes.length }) + '</div>' : '') +
      (conf ? '<div>' + t('文字识别置信度：') + escapeHtml(conf) + '</div>' : '') +
      _renderRecognitionSourceHtml(item) +
      (item.saved ? '<span role="status">' + t('已保存到实际观察值') + '</span>' :
        (ready ? '<button class="btn btn-outline btn-xs" ' + gwAction('tde.fillSourceItem', index) + (item.pending ? ' disabled' : '') +
          '>' + t('核对并保存') + '</button>' : '<div role="status">' + _recognitionBlockedLabel(item.block_reason) + '</div>')) +
    '</div>';
  }).join('');
}

function _recognitionDestination(item, root) {
  if (!root || root.dataset.taskInputsLocked === '1' || !_recognitionCanUse(item, currentEditTaskId)) return null;
  var target = item.target;
  var column = { metric: 'actual', product: 'prod-current', stage: 'stage-current', raw: null }[target.kind];
  if (column === undefined) return null;
  var editorKind = target.kind === 'product' ? 'prod' : target.kind;
  var fields = Array.from(root.querySelectorAll('input[data-field-code][data-tde-unit]')).filter(function(input) {
    return !input.disabled && !input.readOnly && input.offsetParent !== null &&
      input.dataset.fieldCode === target.field_code && input.dataset.tdeIn === editorKind &&
      String(input.dataset.tdeId) === String(target.row_id) && input.dataset.tdeUnit === target.unit &&
      (!column || input.dataset.col === column);
  });
  return fields.length === 1 ? fields[0] : null;
}

window.fillSourceItem = function(index) {
  var item = (window._sourceItems || [])[index];
  var root = document.getElementById('editorScrollContainer');
  if (!_sourceCurrent || !_sourceCurrent() || !item || window._sourceTaskId !== currentEditTaskId || item.saved || item.pending) return false;
  var field = _recognitionDestination(item, root);
  if (!field) {
    showToast(t('目标行、单位或任务状态已改变，请重新核对来源。'), 'warning');
    return false;
  }
  var valueBeforeConfirm = field.value;
  var revision = field._sourceRevision || 0;
  showConfirmModal(t('将来源值 {value} {unit} 保存为「{field}」的实际观察值。当前值：{before}。请核对原文后确认。', {
    value: item.value, unit: item.source_unit, field: item.target.field_name || item.target.field_code,
    before: valueBeforeConfirm || '—',
  }), function() { return _saveRecognitionObservation(item, root, field, valueBeforeConfirm, revision); });
  return true;
};

async function _saveRecognitionObservation(item, root, field, valueBeforeConfirm, revision) {
  var current = _sourceCurrent;
  function active() {
    return current && current === _sourceCurrent && current() && window._sourceItems.indexOf(item) >= 0;
  }
  if (!active()) return false;
  if (item.pending || item.saved || (field._sourceRevision || 0) !== revision ||
      document.getElementById('editorScrollContainer') !== root ||
      _recognitionDestination(item, root) !== field || field.value !== valueBeforeConfirm) {
    showToast(t('目标行、单位或任务状态已改变，请重新核对来源。'), 'warning');
    return false;
  }
  item.pending = true;
  try {
    var target = item.target;
    var value = String(item.value);
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    var writtenRevision = field._sourceRevision;
    var saved = target.kind === 'metric' ? await window.updateMetricNumeric(target.row_id, 'actual', value) :
      target.kind === 'stage' ? await window.updateResultNumeric(target.row_id, 'current', value) :
      target.kind === 'product' ? await window.updateProductNumeric(target.row_id, 'current', value) :
      await window.updateMetricValue(target.row_id, value);
    // 同一单元格已被改写时，迟到的成功回执不能再给当前内容背书。
    item.saved = saved === true && active() && field.value === value &&
      field._sourceRevision === writtenRevision && _recognitionDestination(item, root) === field;
    if (item.saved) item.savedField = field;
    return item.saved;
  } catch (e) {
    if (active()) showToast(t('当前输入未保存：') + gwApiErr(e, t('未知错误')), 'error');
    return false;
  } finally {
    item.pending = false;
    if (active()) _renderSourcePanelBody();
  }
}

// ── P1：ScrollSpy（IntersectionObserver 联动 TOC 高亮）────────────────────────

function initEditorScrollSpy() {
  if (typeof IntersectionObserver === 'undefined') return;
  var anchors = ['editorRawMaterials', 'editorDeviceAreas', 'editorStageResults',
                 'editorProductResults', 'editorEventsAnchor'];
  // 追加装置区域子锚点
  document.querySelectorAll('[id^="editorArea_"]').forEach(function(el) {
    anchors.push(el.id);
  });

  var observer = new IntersectionObserver(function(entries) {
    entries.forEach(function(entry) {
      if (entry.isIntersecting) {
        // 取消所有 TOC active
        document.querySelectorAll('.editor-toc-item').forEach(function(item) {
          item.classList.remove('active');
        });
        // 高亮对应项
        var anchor = entry.target.id;
        var tocItem = document.querySelector('.editor-toc-item[data-anchor="' + anchor + '"]');
        if (tocItem) {
          tocItem.classList.add('active');
          // 确保 TOC 项滚入可见区
          tocItem.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }
    });
  }, {
    rootMargin: '-10% 0px -75% 0px', // 进入视口顶部 10%~25% 区间时触发
    threshold: 0,
  });

  anchors.forEach(function(id) {
    var el = document.getElementById(id);
    if (el) observer.observe(el);
  });
}

// scrollToTemplateCard 兼容桩（原来的调用改为打开导入抽屉）
window.scrollToTemplateCard = function() {
  openImportDrawer();
};

function renderEditorLayout_UNUSED() {}

function renderEditorDataContent(detail) {
  var taskType = detail.task.task_type;
  var _taskId = detail.task.id; // #14②：区级删除按钮用
  var typeGuide = {
    target_achievement:   { raw: '★必填', proc: '★必填', stage: '建议填', prod: '★必填（目标值）' },
    current_optimization: { raw: '选填',  proc: '★必填（重点填偏差）', stage: '建议填', prod: '选填' },
    raw_material_reverse: { raw: '填采购约束（品质指标由AI推算）', proc: '★必填（固定工艺）', stage: '不需要', prod: '★必填（目标质量）' },
    process_reverse:      { raw: '★必填（固定原料）', proc: '选填', stage: '不需要', prod: '★必填（目标质量）' },
    review_diagnosis:     { raw: '参考填', proc: '★必填（含实测值）', stage: '★建议填', prod: '★必填（含实测值）' },
    scale_up_deduction:   { raw: '来自放大基准（只读参考）', proc: '★放大基准换算值（不要手改）', stage: '放大基准换算值', prod: '放大基准换算值' }
  };
  var guide = typeGuide[taskType] || typeGuide.target_achievement;
  var _srcReq   = (_EDITOR_SECTION_REQUIREMENT[taskType] || {}).source || 'required';
  var _sampleReq = (_EDITOR_SECTION_REQUIREMENT[taskType] || {}).sample || 'optional';
  var _sinkReq  = (_EDITOR_SECTION_REQUIREMENT[taskType] || {}).sink || 'required';
  var _procReq  = _EDITOR_PROC_REQUIREMENT[taskType] || 'required';
  var html = '';

  // 原料条件（pane：单区聚焦容器，data-pane 与顶部进度轨「原料条件」卡片对应）
  html += '<div class="editor-pane" data-pane="raw">';
  html += '<div id="editorRawMaterials" class="five-part-card editor-section-card"><div class="five-part-header"><span>' + t('原料条件') + '</span>' +
    ((detail.raw_materials || []).length > 0 ? '<button class="btn btn-outline btn-sm" style="float:right" ' + gwAction('tde.clearTaskSection', _taskId, 'raw') + '>' + t('删除') + '</button>' : '') +
    '</div><div class="five-part-body">';
  if (taskType === 'raw_material_reverse') {
    html += '<div style="margin-bottom:8px;padding:8px 12px;background:var(--bg-secondary);border-left:3px solid var(--accent);border-radius:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
      icon('alert',{color:'var(--warning)'}) + ' <b>' + t('原料反推模式') + '</b>' + t('：此处填写原料的') + '<b>' + t('采购约束条件') + '</b>' + t('，即质量指标的可接受边界（如：纯度 ≥ 95%、水分 ≤ 0.1%）。') +
      t('AI 将据此推算最优原料规格，指标数值代表约束下限或上限，而非实际投料值。如无特殊约束可留空。') +
    '</div>';
  }
  html += '<div class="editor-section-body">' + renderEditorRawMaterials(detail, taskType) + '</div>';
  // F-5：原料品种由图谱 source 节点统一定义，不再支持任务内手动添加
  // （如需添加新原料品种，请在工艺图谱页新建 source 节点并绑定测点，再重新导入）
  if ((detail.raw_materials || []).length > 0) {
    html += '<div style="margin-top:6px;font-size:calc(11px * var(--font-scale));color:var(--text-muted);display:flex;align-items:flex-start;gap:4px">' + icon('bulb',{size:12}) + t('如需调整原料品种或检验指标，请在「工艺图谱」页维护 source 节点，然后重新导入') + '</div>';
  }
  html += '</div></div>'; // end five-part-body, editor-section-card
  html += '</div>'; // end raw pane

  // 工艺参数（工艺反推任务：工艺参数是 AI 推算目标，无需录入，整区隐藏；其余任务类型正常显示）
  // 每个装置区域已在 renderEditorDeviceAreas 内包成独立 .editor-pane（data-pane="area_N"）
  if (taskType !== 'process_reverse') {
    html += '<div id="editorDeviceAreas" style="display:none"></div>'; // ribbon scrollIntoView 兼容锚点
    html += renderEditorDeviceAreas(detail, taskType);
    if (!(detail.device_areas || []).length) {
      html += '<div class="editor-pane" data-pane="device"><div class="section-title" style="margin-top:8px;font-size:calc(14px * var(--font-scale));font-weight:600">' + t('装置区域与工艺数据') + '</div>' +
        '<div style="margin-top:8px"><button class="btn btn-outline btn-sm" ' + gwAction('tde.openImportDrawer') + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('maximize',{size:12}) + ' ' + t('打开图谱导入面板') + '</button></div></div>';
    }
  } else {
    html += '<div id="editorDeviceAreas" style="display:none"></div>';
    html += '<div class="editor-pane" data-pane="device"><div style="margin:10px 0 20px;padding:10px 14px;background:var(--bg-secondary);border-left:3px solid var(--primary);border-radius:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
      icon('bulb',{size:12}) + ' <b>' + t('工艺反推模式') + '</b>' + t('：工艺参数（装置区域/操作单元/测点值）是本次 AI 分析的') + '<b>' + t('推算目标') + '</b>' + t('，无需录入——只需填写原料条件（固定输入）和产品质量目标值（约束目标），AI 将据此反推最优工艺操作窗口。') +
    '</div></div>';
  }

  // 中间检测（原料反推/工艺反推不需要）
  if (taskType !== 'raw_material_reverse' && taskType !== 'process_reverse') {
    html += '<div class="editor-pane" data-pane="stage">';
    html += '<div id="editorStageResults" class="five-part-card editor-section-card"><div class="five-part-header"><span>' + t('中间产物结果') + '</span>' +
      ((detail.stage_result_values || []).length > 0 ? '<button class="btn btn-outline btn-sm" style="float:right" ' + gwAction('tde.clearTaskSection', _taskId, 'stage') + '>' + t('删除') + '</button>' : '') +
      '</div><div class="five-part-body">';
    html += '<div class="editor-section-body">' + renderEditorStageResults(detail, taskType) + '</div>';
    html += '</div></div>';
    html += '</div>';
  }

  // 产品质量（pane）
  html += '<div class="editor-pane" data-pane="product">';
  html += '<div id="editorProductResults" class="five-part-card editor-section-card"><div class="five-part-header"><span>' + t('产品质量结果') + '</span>' +
    ((detail.product_result_values || []).length > 0 ? '<button class="btn btn-outline btn-sm" style="float:right" ' + gwAction('tde.clearTaskSection', _taskId, 'product') + '>' + t('删除') + '</button>' : '') +
    '</div><div class="five-part-body">';
  html += '<div class="editor-section-body">' + renderEditorProductResults(detail, taskType) + '</div>';
  html += '</div></div>'; // end five-part-body, editor-section-card
  html += '</div>'; // end product pane

  // 工况事件 + 数据可信度 + 本地资料（合并为一个 pane）
  html += '<div class="editor-pane" data-pane="events">';
  html += '<div id="editorEventsAnchor" class="five-part-header editor-section-card" style="margin-top:8px;border-radius:var(--radius) var(--radius) 0 0;border:1px solid var(--border)">' +
    '<span>' + t('工况事件 ') + '<span class="section-guide" style="font-weight:400;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('（记录开停车/异常/维修等事件，纳入 AI 上下文）') + '</span></span>' +
  '</div>';
  html += '<div id="editorEvents" style="border:1px solid var(--border);border-top:none;border-radius:0 0 var(--radius) var(--radius);padding:8px 12px;margin-bottom:12px"><div style="padding:8px;color:var(--text-secondary);font-size:calc(12px * var(--font-scale))">' + t('加载中…') + '</div></div>';

  // 数据可信度标记（异步加载，默认折叠；专家项，向导态隐藏标题）
  html += '<div class="five-part-header ewz-expert-only" style="margin-top:12px;border-radius:var(--radius) var(--radius) 0 0;border:1px solid var(--border);cursor:pointer;user-select:none" ' + gwAction('tde.toggleDataQualitySection') + '>' +
    '<span>' + t('数据可信度标记 ') + '<span id="dqToggleArrow" style="font-size:calc(12px * var(--font-scale))">▶</span>' +
    ' <span style="font-weight:400;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('（可选 — 标记估算值/读数不稳/缺失数据，帮助AI降低该字段权重）') + '</span></span>' +
  '</div>';
  html += '<div id="editorDataQualityWrapper" style="display:none"><div id="editorDataQuality"><div style="padding:8px;color:var(--text-secondary);font-size:calc(12px * var(--font-scale))">' + t('加载中…') + '</div></div></div>';

  // ── Q2：任务笔记（本机审计留存，本机参考须单独勾选）──
  html += '<div class="five-part-header ewz-expert-only" style="margin-top:12px;border-radius:var(--radius) var(--radius) 0 0;border:1px solid var(--border);cursor:pointer;user-select:none" ' + gwAction('tde.toggleLocalDocsSection') + '>' +
    '<span>' + t('任务笔记') + '<span id="localDocsArrow" style="font-size:calc(12px * var(--font-scale))">▶</span>' +
    ' <span style="font-weight:400;font-size:calc(12px * var(--font-scale));color:var(--primary,#10B981)">' + t('（保存不等于已纳入模型分析）') + '</span></span>' +
  '</div>' +
  '<div id="localDocsSectionWrapper" style="display:none">' +
    '<div style="background:rgba(16,185,129,0.06);border:1px solid rgba(16,185,129,0.2);border-radius:8px;padding:14px;margin-bottom:12px">' +
      '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:10px">' +
        t('正文保存在本机任务审计中，有权人员可查。另存到共享知识库后，其他流程可能检索。') +
      '</p>' +
      // 新建笔记面板
      '<div id="ldPanelNew">' +
        '<textarea id="localDocsText" aria-label="' + t('任务笔记') + '" rows="5" class="form-textarea" style="font-size:calc(12px * var(--font-scale));line-height:1.6;width:100%;resize:vertical" ' +
          'placeholder="' + t('如：今日 H-101 炉管结焦较重，实际出口温度比设定值低约 3℃…') + '"></textarea>' +
        '<div style="margin-top:8px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
          '<label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:calc(12px * var(--font-scale))">' +
            '<input type="checkbox" id="chkAddToKnowledge" style="cursor:pointer">' +
            '<span>' + t('另存一份到本地共享知识库') + '</span>' +
          '</label>' +
          '<label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:calc(12px * var(--font-scale))">' +
            '<input type="checkbox" id="chkTaskModelReference" disabled autocomplete="off" aria-describedby="taskModelReferenceHint">' +
            '<span>' + t('仅供本任务的本机模型参考') + '</span>' +
          '</label>' +
          '<select class="form-select" id="localDocsKbType" aria-label="' + t('笔记类型') + '" style="width:140px;min-height:32px;height:auto;padding-top:5px;padding-bottom:5px;font-size:calc(11px * var(--font-scale))">' +
            '<option value="sop">' + t('SOP操作规程') + '</option>' +
            '<option value="incident_review">' + t('事故复盘') + '</option>' +
            '<option value="maintenance_log">' + t('维修日志') + '</option>' +
            '<option value="other" selected>' + t('其他补充') + '</option>' +
          '</select>' +
          '<button id="localDocsSave" class="btn btn-outline btn-sm" ' + gwAction('tde.saveLocalDocs', detail.task.id) + '>' + t('保存笔记') + '</button>' +
        '</div>' +
        '<p id="taskModelReferenceHint" style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin:8px 0 0;line-height:1.6">' +
          t('输入新内容后可勾选。只供本任务生成建议时参考，模型地址须为本机回环 IP（如 127.0.0.1），不发往局域网或云端，不用于训练。与共享二选一；下次不勾选保存即取消。') +
        '</p>' +
      '</div>' +
    '</div>' +
  '</div>';

  html += '</div>'; // end events pane

  return html;
}

window.toggleDataQualitySection = function() {
  var wrapper = document.getElementById('editorDataQualityWrapper');
  var arrow = document.getElementById('dqToggleArrow');
  if (!wrapper) return;
  var isHidden = wrapper.style.display === 'none';
  wrapper.style.display = isHidden ? '' : 'none';
  if (arrow) arrow.textContent = isHidden ? '▼' : '▶';
};

// Q2：本地专属资料区块展开/收起
window.toggleLocalDocsSection = function() {
  var wrapper = document.getElementById('localDocsSectionWrapper');
  var arrow = document.getElementById('localDocsArrow');
  if (!wrapper) return;
  var isHidden = wrapper.style.display === 'none';
  wrapper.style.display = isHidden ? '' : 'none';
  if (arrow) arrow.textContent = isHidden ? '▼' : '▶';
};

// 笔记和主动加入本地知识库有两个独立回执；本页不把正文交给模型。
window.saveLocalDocs = async function(taskId) {
  var root = document.getElementById('editorScrollContainer');
  var ta = document.getElementById('localDocsText');
  var button = document.getElementById('localDocsSave');
  var user = currentUserInfo;
  function sameEditor() {
    return !!user && user === currentUserInfo && currentEditTaskId === taskId &&
      document.getElementById('editorScrollContainer') === root && document.getElementById('localDocsText') === ta &&
      !!root && root.dataset.taskInputsLocked !== '1' && !!ta && !ta.readOnly;
  }
  if (!sameEditor() || !button || button.disabled) return false;
  var raw = ta.value || '';
  var text = raw.trim();
  var addToKb = (document.getElementById('chkAddToKnowledge') || {}).checked;
  var reference = document.getElementById('chkTaskModelReference');
  var allow = !!(reference && reference.checked);
  if (allow && (addToKb || reference.disabled || text === ta.defaultValue.trim())) {
    showToast(t('请先修改笔记内容，再单独勾选本机模型参考。'), 'warning');
    return false;
  }
  var kbType = (document.getElementById('localDocsKbType') || {}).value || 'other';
  if (!text) { showToast(t('内容为空，无需保存'), 'warning'); return false; }
  if (raw.length > 20000) { showToast(t('笔记超过 20000 个字符，未保存。'), 'warning'); return false; }
  button.disabled = true;
  try {
    var receipt = await window.api.task.saveLocalNotes(taskId, text, kbType, allow ? true : undefined);
    if (!sameEditor()) return false;
    if (!receipt || receipt.ok !== true || receipt.data !== true ||
        !Number.isSafeInteger(receipt.auditId) || receipt.auditId <= 0) {
      showToast(t('未收到任务笔记保存确认，请核对权限和任务状态。'), 'warning');
      return false;
    }
    if (reference) {
      reference.checked = false;
      ta.defaultValue = text;
      reference.disabled = !ta.value.trim() || ta.value.trim() === text;
    }
    if (allow) {
      if (receipt.taskModelAllowed !== true) {
        showToast(t('笔记已保存，未确认本机模型参考权限。'), 'warning');
        return false;
      }
      if (ta.value !== raw) {
        showToast(t('提交时的笔记已允许本机模型参考，后续修改尚未保存。'), 'warning');
        return false;
      }
      showToast(t('已允许本任务的本机模型参考此笔记，尚未调用模型。'), 'success');
      return true;
    }
    if (ta.value !== raw) {
      showToast(t('已保存提交时的笔记，后续修改尚未保存。'), 'warning');
      return false;
    }
    if (!addToKb) {
      showToast(t('已保存任务笔记，未提交给模型。'), 'success');
      return true;
    }
    var check = document.getElementById('chkAddToKnowledge');
    var type = document.getElementById('localDocsKbType');
    var added;
    if (check && check.checked && type && type.value === kbType && window.api.knowledge) {
      try {
        added = await window.api.knowledge.addDoc({
          doc_type: kbType,
          title: t('任务 #') + taskId + t(' 补充笔记（') + new Date().toLocaleDateString('zh-CN') + '）',
          content_full: text,
        });
      } catch (_) { /* 笔记已成功；知识库写入未获确认。 */ }
    }
    if (!sameEditor()) return false;
    if (!added || added.ok !== true || !added.data || typeof added.data.doc_uuid !== 'string' || !added.data.doc_uuid.trim()) {
      showToast(t('任务笔记已保存，加入知识库未获确认。'), 'warning');
      return false;
    }
    check.checked = false;
    if (ta.value !== raw) {
      showToast(t('已将提交时的笔记加入知识库，后续修改尚未保存。'), 'warning');
      return false;
    }
    showToast(t('任务笔记已保存并加入本地知识库，未提交给模型。'), 'success');
    return true;
  } catch (_) {
    if (sameEditor()) showToast(t('未收到任务笔记保存确认，请核对权限和任务状态。'), 'warning');
    return false;
  } finally {
    if (sameEditor()) button.disabled = false;
  }
};

window.scrollToTemplateCard = function() {
  var card = document.getElementById('editorTemplateCard');
  if (card) card.scrollIntoView({ behavior: 'smooth' });
};

// CogniGraph Phase 4：加载图谱节点到导入面板（按区域/工段/类型分组展示）
var _graphImportView = null;
var _graphImportNodes = [];          // 当前工艺过滤后的 active 节点（全选/区域全选等基于此 DOM 渲染）
var _graphImportAllNodes = [];        // #9：全量 active 节点（按工艺过滤前的原始集合）
var _graphImportProcesses = [];       // #9：工艺定义列表（graph.listProcesses）
var _graphImportProcessCode = '';     // #9：当前选中工艺（''=仅未分类）
var _graphImportProcessLocked = false;// #9：任务已落定工艺时锁定选择器（1 任务=1 工艺）
var _graphImportedMatCodes = {};      // 防重：本任务已导入的原料 material_type_code（=source 节点 node_code）
var _graphImportedUnitCodes = {};     // 防重：本任务已导入的设备 unit_code（=device 节点 node_code）
var _graphImportTaskType = '';        // #9：缓存当前任务类型，供切换工艺时重渲面板
var _graphImportCatFilter = '';       // #10：按节点入口类型过滤（''=全部）

// 图标改由 window.pidMiniSymbol(node_type) 按 P&ID 符号渲染（含 source/sink/sample），此处只存标签/分组/色
var _GRAPH_IMPORT_TYPE_META = {
  source:           { label: t('进料口'), group: t('物料口'), color: 'var(--color-legacy-10b981)' },
  sink:             { label: t('产品口'), group: t('物料口'), color: 'var(--color-legacy-3b82f6)' },
  sample:           { label: t('采样点'), group: t('物料口'), color: 'var(--color-legacy-8b5cf6)' },
  reactor:          { label: t('反应器'), group: t('设备'), color: 'var(--color-legacy-f59e0b)' },
  tower:            { label: t('塔'),     group: t('设备'), color: 'var(--color-legacy-f59e0b)' },
  tank:             { label: t('储罐'),   group: t('设备'), color: 'var(--color-legacy-f59e0b)' },
  pump:             { label: t('泵'),     group: t('设备'), color: 'var(--color-legacy-f59e0b)' },
  'heat-exchanger': { label: t('换热器'), group: t('设备'), color: 'var(--color-legacy-f59e0b)' },
  valve:            { label: t('阀门'),   group: t('设备'), color: 'var(--color-legacy-6b7280)' },
  sensor:           { label: t('传感器'),  group: t('设备'), color: 'var(--color-legacy-6b7280)' },
  unit:             { label: t('操作单元'), group: t('设备'), color: 'var(--color-legacy-6b7280)' },
};

// 节点类型 → 导入分类（与 process:importSubgraph 主进程分类口径一致）
var _GRAPH_IMPORT_DEVICE_TYPES = { reactor: 1, tower: 1, tank: 1, pump: 1, 'heat-exchanger': 1, valve: 1, sensor: 1, unit: 1 };
function _graphImportNodeCategory(nodeType) {
  if (nodeType === 'source') return 'source';
  if (nodeType === 'sink') return 'sink';
  if (nodeType === 'sample') return 'sample';
  if (_GRAPH_IMPORT_DEVICE_TYPES[nodeType]) return 'device';
  return 'device';
}

// 按任务类型 → 导入抽屉「只看本任务所需」默认显示+勾选的分类。
// 口径＝该任务类型在编辑器中**实际渲染的区块**（而非 task-state-machine 的最小必填集），
// 否则会出现"编辑器显示了原料/中间产物/产品质量区，但导入抽屉把对应节点藏起来导不进去"的矛盾。
// 区块渲染口径（见 renderEditorDataContent）：
//   原料(source)：全部任务类型都渲染 → 全 true
//   工艺(device)：除 process_reverse（工艺参数是反推目标，整区隐藏）外都渲染
//   中间产物(sample)：仅前向模式（target/current/review）渲染，两种反推模式隐藏
//   产品质量(sink)：全部任务类型都渲染 → 全 true
// 注：选填/建议填的区块也设为 true，使其节点默认可导（用户可不填，提交不阻断）；关闭开关仍可查看更多。
var _TASK_TYPE_RELEVANT_IMPORT_CATS = {
  target_achievement:   { source: true,  device: true,  sample: true,  sink: true  }, // 原料 + 工艺 + 中间(建议) + 成品质量目标
  current_optimization: { source: true,  device: true,  sample: true,  sink: true  }, // 工艺(重点) + 原料/中间/产品(选填，默认可导以便补充)
  raw_material_reverse: { source: true,  device: true,  sample: false, sink: true  }, // 固定工艺 + 进料口采购约束(#35) + 目标产品质量（中间产物整区隐藏）
  process_reverse:      { source: true,  device: false, sample: false, sink: true  }, // 固定原料 + 目标产品质量（工艺参数待反推、中间产物均整区隐藏）
  review_diagnosis:     { source: true,  device: true,  sample: true,  sink: true  },  // 工艺实测 + 成品实测 + 中间检测 + 原料(参考)
  scale_up_deduction:   { source: true,  device: true,  sample: true,  sink: true  }  // 放大基准换算值：各层都可能有
};
var _GRAPH_IMPORT_CAT_LABEL = { source: '原料口', device: '工艺设备', sample: '采样点', sink: '产品口' };

function _graphImportRelevantCats(taskType) {
  return _TASK_TYPE_RELEVANT_IMPORT_CATS[taskType] || { source: true, device: true, sample: true, sink: true };
}

async function loadEditorGraphImportPanel(taskId, taskType, taskProcessCode, detail) {
  var panel = document.getElementById('editorGraphImportPanel');
  if (!panel) return;
  var state = _tdeInputWriteState;
  var view = {taskId:taskId, panel:panel, ready:false, current:function() {
    return view === _graphImportView && state && state.taskId === taskId && state.current() &&
      window._currentEditorTaskId === taskId && document.getElementById('editorGraphImportPanel') === panel &&
      !document.getElementById('tdeDeductionReadonlyBanner');
  }};
  _graphImportView = view;
  _graphImportAllNodes = [];
  _graphImportNodes = [];
  _graphImportProcesses = [];
  _graphImportProcessCode = '';
  _graphImportProcessLocked = false;
  if (!view.current() || !detail || !detail.task || detail.task.id !== taskId || (detail.task.process_code || '') !== taskProcessCode ||
      _tdeTaskInputsLocked(detail.task) || detail.task.task_type === 'scale_up_deduction') return;
  function rows(result) {
    if (result && result.ok === true) result = result.data;
    if (!Array.isArray(result)) throw new Error(t('无法校验任务数据，请稍后重试'));
    return result;
  }
  _graphImportTaskType = taskType || '';
  _graphImportCatFilter = ''; // 重载面板时重置分类过滤
  // 防重：记录本任务已导入的设备 / 原料标识，渲染时把对应图谱节点标灰禁选
  _graphImportedMatCodes = {};
  _graphImportedUnitCodes = {};
  if (detail) {
    (detail.raw_materials || []).forEach(function(m) { if (m.material_type_code) _graphImportedMatCodes[m.material_type_code] = 1; });
    (detail.process_units || []).forEach(function(u) { if (u.unit_code) _graphImportedUnitCodes[u.unit_code] = 1; });
  }
  try {
    var res = await window.api.graph.listNodes();
    if (!view.current()) return;
    var nodes = rows(res);
    var candidates = nodes.filter(function(n) { return n && n.is_active === 1 && typeof n.node_id === 'string' && n.node_id.trim(); });
    if (candidates.length === 0) {
      panel.innerHTML = '<span style="color:var(--text-secondary)">' + t('工艺图谱暂无节点，请先在「工艺图谱」页面建模，再回来导入。') + '</span>';
      return;
    }

    // #9：载入工艺定义并确定默认选中工艺
    var pr = await window.api.graph.listProcesses();
    if (!view.current()) return;
    var processes = rows(pr).filter(function(p) { return p && typeof p.process_code === 'string' && p.process_code.trim(); });
    var allowed = new Set(processes.map(function(p) { return p.process_code; }));
    if (taskProcessCode && !allowed.has(taskProcessCode)) throw new Error(t('无法校验任务数据，请稍后重试'));
    _graphImportAllNodes = candidates.filter(function(n) {
      return n.process_code == null || allowed.has(n.process_code);
    });
    var active = new Set(_graphImportAllNodes.map(function(n) { return n.process_code; }));
    _graphImportProcesses = processes.filter(function(p) { return active.has(p.process_code) || p.process_code === taskProcessCode; });
    _graphImportProcessLocked = !!taskProcessCode;
    _graphImportProcessCode = taskProcessCode || '';
    if (!taskProcessCode && _graphImportProcesses.length === 1) {
      _graphImportProcessCode = _graphImportProcesses[0].process_code;
    } else if (!taskProcessCode && _graphImportProcesses.length > 1) {
      var pref;
      try { pref = await window.api.settingsControl.getPreference('graph_default_process_code'); } catch (_) { /* 忽略非关键回退异常 */ }
      if (!view.current()) return;
      var code = pref && pref.ok === true ? pref.data : pref;
      if (typeof code === 'string' && allowed.has(code) && active.has(code)) _graphImportProcessCode = code;
    }
    view.ready = true;
    _renderGraphImportPanel();
  } catch (e) {
    if (!view.current()) return;
    panel.innerHTML = '<span style="color:var(--danger)">' + t('加载图谱失败: ') + escapeHtml((e && e.message) || '') + '</span>';
  }
}

// #9：按所选工艺过滤节点 —— 选中具体工艺时同时纳入未分类(NULL)节点
// （后端 importSubgraph 允许「单一工艺 + 未分类节点」混合导入，不会触发跨工艺阻断）。
function _graphImportFilterByProcess(nodes, pc) {
  if (!pc) return nodes.filter(function(n) { return n.process_code == null; });
  return nodes.filter(function(n) { return n.process_code === pc || n.process_code == null; });
}

// #9：切换工艺范围 → 重新过滤并重渲面板
window._onGraphImportProcessChange = function(val) {
  if (!_graphImportView || !_graphImportView.current() || !_graphImportView.ready || _graphImportView.busy || _graphImportProcessLocked) return; // 锁定态忽略
  _graphImportProcessCode = val || '';
  _graphImportCatFilter = ''; // 切工艺时重置分类过滤
  _renderGraphImportPanel();
};

// #10：切换入口类型过滤芯片
window._onGraphImportCatFilterChange = function(cat) {
  if (!_graphImportView || !_graphImportView.current() || !_graphImportView.ready || _graphImportView.busy) return;
  _graphImportCatFilter = cat || '';
  _renderGraphImportPanel();
};

function _renderGraphImportPanel() {
  if (!_graphImportView || !_graphImportView.ready || !_graphImportView.current()) return;
  var panel = document.getElementById('editorGraphImportPanel');
  if (!panel) return;
  var taskType = _graphImportTaskType;
  try {
    _graphImportNodes = _graphImportFilterByProcess(_graphImportAllNodes, _graphImportProcessCode);

    // #9：工艺范围选择器（任务已落定工艺时锁定）
    var procOptions = '<option value="">' + t('未分类') + '</option>';
    _graphImportProcesses.forEach(function(p) {
      var sel = (_graphImportProcessCode === p.process_code) ? ' selected' : '';
      procOptions += '<option value="' + escapeHtml(p.process_code) + '"' + sel + '>' + escapeHtml(p.process_name) + '</option>';
    });
    var procSelectorHtml = '<div style="margin-bottom:8px;display:flex;align-items:center;gap:8px;font-size:calc(11px * var(--font-scale))">' +
      '<span style="color:var(--text-secondary);white-space:nowrap">' + t('工艺范围') + '</span>' +
      '<select id="graphImportProcessSelect" class="form-select" ' + gwAction.on('change', 'tde.onGraphImportProcessChange') + (_graphImportProcessLocked ? ' disabled' : '') +
        ' style="flex:1;min-width:0;padding:3px 24px 3px 6px;border:1px solid var(--border);border-radius:5px;background-color:var(--bg-secondary);color:var(--text-primary);font-size:calc(11px * var(--font-scale))">' +
        procOptions + '</select>' +
      (_graphImportProcessLocked ? '<span style="color:var(--text-muted);white-space:nowrap;display:inline-flex;align-items:center" title="' + t('本任务已绑定工艺，一个任务只能导入单一工艺的子图') + '">' + icon('lock',{size:12}) + '</span>' : '') +
      '</div>';

    if (_graphImportNodes.length === 0) {
      panel.innerHTML = procSelectorHtml +
        '<span style="color:var(--text-secondary)">' + (_graphImportProcessLocked ? t('当前工艺范围下暂无可导入节点。') : t('当前工艺范围下暂无可导入节点，请切换工艺范围或先在「工艺图谱」页面建模。')) + '</span>';
      return;
    }

    // 按任务类型计算"本任务实际需要导入哪些分类"（与 task-state-machine 提交校验口径一致）
    var relevantCats = _graphImportRelevantCats(taskType);
    var relevantLabels = Object.keys(relevantCats).filter(function(c) { return relevantCats[c]; })
      .map(function(c) { return t(_GRAPH_IMPORT_CAT_LABEL[c]); });
    var taskTypeLabel = (typeof taskTypeLabels !== 'undefined' && taskTypeLabels[taskType]) || taskType || t('未知任务类型');

    var toggleHtml = '<div style="margin-bottom:8px;padding:6px 10px;background:var(--bg-secondary);border-radius:6px;' +
      'display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:calc(11px * var(--font-scale))">' +
      '<label style="display:flex;align-items:center;gap:5px;cursor:pointer;user-select:none">' +
      '<input type="checkbox" id="graphImportRelevanceToggle" checked ' + gwAction.on('change', 'tde.applyGraphImportRelevanceFilter') + '>' +
      '<span>' + t('只看「') + escapeHtml(taskTypeLabel) + t('」所需节点（') + escapeHtml(relevantLabels.join('、') || t('无')) + '）</span>' +
      '</label>' +
      '<span style="opacity:.55">' + t('关闭开关可查看并勾选其他类型节点（不影响本任务，但会写入多余数据）') + '</span>' +
      '</div>';

    // #10：按入口类型分类统计（决定哪些芯片可点击）
    var catCountMap = {};
    _graphImportNodes.forEach(function(n) {
      var cat = _graphImportNodeCategory(n.node_type);
      catCountMap[cat] = (catCountMap[cat] || 0) + 1;
    });
    var catFilterItems = [
      { cat: '',       label: t('全部') },
      { cat: 'source', label: t('原料口') },
      { cat: 'device', label: t('工艺设备') },
      { cat: 'sample', label: t('采样点') },
      { cat: 'sink',   label: t('产品口') },
    ];
    var catChipsHtml = '<div style="margin-bottom:8px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:calc(11px * var(--font-scale))">' +
      '<span style="color:var(--text-secondary);white-space:nowrap">' + t('快速筛选：') + '</span>';
    catFilterItems.forEach(function(item) {
      var count = item.cat ? (catCountMap[item.cat] || 0) : _graphImportNodes.length;
      var isActive = _graphImportCatFilter === item.cat;
      var disabled = !item.cat ? false : count === 0;
      catChipsHtml += '<button ' + gwAction('tde.onGraphImportCatFilterChange', item.cat) +
        (disabled ? ' disabled' : '') +
        ' style="padding:2px 10px;border-radius:10px;border:1px solid ' +
        (isActive ? 'var(--accent)' : 'var(--border)') +
        ';background:' + (isActive ? 'var(--accent-translucent,rgba(0,180,216,0.15))' : 'var(--bg-secondary)') +
        ';color:' + (isActive ? 'var(--accent)' : (disabled ? 'var(--text-muted)' : 'var(--text-primary)')) +
        ';cursor:' + (disabled ? 'not-allowed' : 'pointer') + ';font-size:inherit;white-space:nowrap">' +
        escapeHtml(item.label) + (count > 0 ? '<span style="margin-left:4px;opacity:.65">(' + count + ')</span>' : '') +
        '</button>';
    });
    catChipsHtml += '</div>';

    // 按区域分组渲染
    var areaMap = {};
    _graphImportNodes.forEach(function(n) {
      var ac = n.parent_area_code || t('（未分区）');
      if (!areaMap[ac]) areaMap[ac] = { stages: {} };
      var sc = n.parent_stage_code || t('（未分段）');
      if (!areaMap[ac].stages[sc]) areaMap[ac].stages[sc] = [];
      areaMap[ac].stages[sc].push(n);
    });
    var html = procSelectorHtml + toggleHtml + catChipsHtml + '<div style="display:flex;flex-direction:column;gap:8px">';
    Object.keys(areaMap).forEach(function(ac, areaIdx) {
      html += '<div data-graph-import-area="' + areaIdx + '" style="border:1px solid var(--border);border-radius:6px;overflow:hidden">' +
        '<div style="padding:6px 10px;background:var(--bg-secondary);font-weight:600;font-size:calc(12px * var(--font-scale));display:flex;align-items:center;justify-content:space-between;gap:8px">' +
        '<span>' + escapeHtml(_editorAreaLabel(ac)) + '</span>' +
        '<label style="display:flex;align-items:center;gap:4px;font-weight:400;font-size:calc(11px * var(--font-scale));cursor:pointer;user-select:none;white-space:nowrap">' +
        '<input type="checkbox" class="graph-import-area-toggle" ' + gwAction.on('change', 'tde.toggleGraphImportAreaSelection') + '> ' + t('全选本区域') +
        '</label>' +
        '</div>';
      Object.keys(areaMap[ac].stages).forEach(function(sc) {
        html += '<div style="padding:6px 12px">';
        if (sc !== '（未分段）') html += '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + t('工段：') + escapeHtml(_editorStageLabel(sc)) + '</div>';
        html += '<div style="display:flex;flex-wrap:wrap;gap:6px">';
        areaMap[ac].stages[sc].forEach(function(n) {
          var meta = _GRAPH_IMPORT_TYPE_META[n.node_type] || { label: n.node_type, color: 'var(--color-legacy-6b7280)' };
          var cat = _graphImportNodeCategory(n.node_type);
          var isRelevant = !!relevantCats[cat];
          // 防重：node_code 已作为原料/设备导入过 → 标灰禁选（sink/sample 由后端按 field_code 幂等去重）
          var alreadyImported = !!n.node_code && (
            (cat === 'source' && _graphImportedMatCodes[n.node_code]) ||
            (cat === 'device' && _graphImportedUnitCodes[n.node_code])
          );
          var dim = !isRelevant || alreadyImported;
          var shown = (n.node_code ? escapeHtml(n.node_code) + ' ' : '') + escapeHtml(n.display_name);
          html += '<label class="graph-import-node-label" data-relevant="' + (isRelevant ? '1' : '0') + '" data-imported="' + (alreadyImported ? '1' : '0') + '" data-cat="' + cat + '" style="display:flex;align-items:center;gap:4px;' +
            (alreadyImported ? 'cursor:not-allowed' : 'cursor:pointer') + ';padding:3px 8px;border-radius:12px;' +
            'border:1px solid var(--border);font-size:calc(11px * var(--font-scale));white-space:nowrap;user-select:none' +
            (dim ? ';opacity:.4' : '') + '">' +
            '<input type="checkbox" class="graph-import-node-chk" data-node-id="' + escapeHtml(n.node_id) + '" data-relevant="' + (isRelevant ? '1' : '0') + '" data-imported="' + (alreadyImported ? '1' : '0') + '" ' +
            (alreadyImported ? 'disabled ' : (isRelevant ? 'checked ' : '')) +
            'style="accent-color:' + meta.color + '">' +
            '<span style="display:inline-flex;align-items:center;color:' + meta.color + '">' + window.pidMiniSymbol(n.node_type, { size: 13, color: meta.color }) + '</span>' +
            '<span>' + shown + '</span>' +
            '<span style="opacity:.55">(' + escapeHtml(meta.label) + (alreadyImported ? t(' · 已导入') : (isRelevant ? '' : t(' · 本任务类型通常不需要'))) + ')</span>' +
            '</label>';
        });
        html += '</div></div>';
      });
      html += '</div>';
    });
    html += '</div>';
    panel.innerHTML = html;
    _applyGraphImportRelevanceFilter(true);
  } catch (e) {
    panel.innerHTML = '<span style="color:var(--danger)">' + t('加载图谱失败: ') + escapeHtml((e && e.message) || '') + '</span>';
  }
}

// 区域级"全选本区域"——只对当前可见（受"只看本任务所需节点"过滤影响）的节点生效
window._toggleGraphImportAreaSelection = function(toggleEl) {
  var areaBox = toggleEl.closest('[data-graph-import-area]');
  if (!areaBox) return;
  var checked = toggleEl.checked;
  var onlyRelevant = document.getElementById('graphImportRelevanceToggle');
  var restrictToRelevant = !onlyRelevant || onlyRelevant.checked;
  areaBox.querySelectorAll('.graph-import-node-chk').forEach(function(chk) {
    if (chk.disabled || chk.dataset.imported === '1') return; // 已导入节点禁选
    if (chk.closest('.graph-import-node-label').style.display === 'none') return;
    if (restrictToRelevant && chk.dataset.relevant === '0') return;
    chk.checked = checked;
  });
};

window.selectAllGraphImportNodes = function(checked) {
  if (!_graphImportView || !_graphImportView.current() || _graphImportView.busy) return;
  // 「全选/全不选」尊重当前的"只看本任务所需"过滤：开关开启时只对可见（相关）节点生效
  var onlyRelevant = document.getElementById('graphImportRelevanceToggle');
  var restrictToRelevant = !onlyRelevant || onlyRelevant.checked;
  document.querySelectorAll('.graph-import-node-chk').forEach(function(chk) {
    if (chk.disabled || chk.dataset.imported === '1') return; // 已导入节点禁选
    if (chk.closest('.graph-import-node-label').style.display === 'none') return;
    if (restrictToRelevant && chk.dataset.relevant === '0') return;
    chk.checked = checked;
  });
};

// CogniGraph 导入面板：按"本任务类型是否需要该节点分类"过滤显示 + 联动勾选状态
// 开启（默认）：隐藏不相关分类的节点，避免导入与任务类型无关的冗余数据；
// 关闭：显示全部节点供用户自行决定（例如确实需要额外补充数据时）。
// #10 同时应用 _graphImportCatFilter 入口类型过滤（''=全部，否则仅显示对应分类）。
window._applyGraphImportRelevanceFilter = function(onlyRelevant) {
  document.querySelectorAll('.graph-import-node-label').forEach(function(label) {
    var relevant = label.dataset.relevant === '1';
    var cat = label.dataset.cat || '';
    var chk = label.querySelector('.graph-import-node-chk');
    var catMatch = !_graphImportCatFilter || cat === _graphImportCatFilter;
    var visible = catMatch && (onlyRelevant ? relevant : true);
    label.style.display = visible ? '' : 'none';
    // 隐藏的节点自动取消勾选，防止"看不见却被导入"
    if (chk && !visible) chk.checked = false;
  });
};

window.importFromGraphSubgraph = async function(taskId) {
  var view = _graphImportView, state = _tdeInputWriteState;
  if (!view || view.taskId !== taskId || !view.current() || !view.ready || view.busy) return;
  if (!window.taskEditorAllowsAnalysis(taskId)) { showToast(t('有输入未保存，请检查提示并重新录入。'), 'warning'); return; }
  var panel = view.panel, ids = new Set(_graphImportNodes.map(function(n) { return n.node_id; }));
  var nodeIds = Array.from(panel.querySelectorAll('.graph-import-node-chk:checked')).filter(function(c) {
    return !c.disabled && c.dataset.imported !== '1' && c.closest('.graph-import-node-label').style.display !== 'none';
  }).map(function(c) { return c.dataset.nodeId; });
  if (!nodeIds.length) { showToast(t('请至少勾选一个节点'), 'warning'); return; }
  if (new Set(nodeIds).size !== nodeIds.length || nodeIds.some(function(id) { return !id || !ids.has(id); })) {
    showToast(t('状态已变更，请刷新任务后查看。'), 'warning'); return;
  }
  var revision = ++state.revision, drawer = document.getElementById('editorImportDrawer'), epoch = view.epoch;
  view.busy = true;
  panel.inert = true;
  _tdeOutstandingByTask.set(taskId, 1);
  function current() {
    return view.current() && view.epoch === epoch && state.revision === revision && drawer === document.getElementById('editorImportDrawer');
  }
  function unknown() {
    state.refreshNeeded = true;
    if (view.current() && view.epoch === epoch) showToast(t('图谱导入结果未核实，请刷新并核对任务数据。'), 'warning');
  }
  try {
    showToast(t('正在从图谱导入节点数据（') + nodeIds.length + t(' 个节点）…'), 'info');
    var result = await window.api.process.importSubgraph(taskId, nodeIds);
    if (!current()) return unknown();
    if (result && result.success === false) {
      showToast(t('导入失败: ') + gwApiErr(result, t('未知错误')), 'error'); return;
    }
    var c = result && result.counts;
    var keys = ['areas','stages','units','raw_materials','products','metrics','stage_results','skipped_nodes'];
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.success !== true || 'ok' in result || 'error' in result ||
        !c || Array.isArray(c) || keys.some(function(k) { return !Number.isSafeInteger(c[k]) || c[k] < 0; }) ||
        c.skipped_nodes + c.units + c.raw_materials > nodeIds.length) return unknown();
    var summary = [];
    if (c.areas) summary.push(c.areas + t(' 个区域'));
    if (c.stages) summary.push(t('工段：') + c.stages);
    if (c.units) summary.push(c.units + t(' 个工艺单元'));
    if (c.raw_materials) summary.push(c.raw_materials + t(' 种原料'));
    if (c.products) summary.push(c.products + t(' 项产品指标'));
    if (c.metrics) summary.push(c.metrics + t(' 个测点'));
    if (c.stage_results) summary.push(t('中间产物结果') + ' ' + c.stage_results);
    var skippedNote = (c.skipped_nodes ? t('（') + c.skipped_nodes + t(' 个节点已导入，已跳过）') : '');
    if (!summary.length) showToast(t('无新增数据') + skippedNote, 'info');
    else showToast(t('图谱导入完成：') + summary.join('、') + skippedNote, 'success');
    closeImportDrawer();
    epoch = view.epoch;
    if (summary.length && _wizardActive && (c.areas || c.raw_materials || window._editorHasImported)) _wizardStep = 2;
    await renderTaskDataEditor(current);
  } catch (_) { unknown(); }
  finally {
    var count = _tdeOutstandingByTask.get(taskId) - 1;
    if (count) _tdeOutstandingByTask.set(taskId, count);
    else _tdeOutstandingByTask.delete(taskId);
    panel.inert = false;
    view.busy = false;
  }
};

// P0-A4 工况事件：9 种类型枚举 + 严重度
var _EVT_TYPES = {
  drum_switch: '切鼓', feed_change: '进料调整', steam_adjust: '蒸汽调节',
  quench: '急冷', power_dip: '电网波动', shutdown: '停车',
  startup: '开车', instrument_fault: '仪表故障', other: '其他',
};
var _EVT_SEV = { info: '一般', warning: '警告', critical: '严重' };
var _EVT_SEV_CLS = { info: 'tag-success', warning: 'tag-warning', critical: 'tag-danger' };

// 仅在本任务工艺中选择节点；不缓存全库节点，也不会因图谱读取失败而丢失已有事件。
async function _loadEvtNodes(processCode) {
  if (!processCode) return { nodes: [], notice: t('请先为任务关联工艺，再选择影响节点') };
  try {
    var res = await window.api.graph.listNodes();
    var nodes = Array.isArray(res) ? res : (res && res.ok && res.data);
    if (!Array.isArray(nodes)) throw new Error('graph:listNodes');
    return { nodes: nodes.filter(function(n) { return n && n.process_code === processCode; }), notice: '' };
  } catch (e) {
    return { nodes: [], notice: t('影响节点加载失败，重新打开任务可重试') };
  }
}

async function loadEditorEvents(taskId, processCode, stillCurrent) {
  var el = document.getElementById('editorEvents');
  if (!el || currentEditTaskId !== taskId) return;
  if (processCode !== undefined) el.dataset.eventProcessCode = processCode;
  var renderId = (el._eventRenderId || 0) + 1;
  el._eventRenderId = renderId;
  function isCurrent() {
    return currentEditTaskId === taskId && document.getElementById('editorEvents') === el && el._eventRenderId === renderId &&
      (!stillCurrent || stillCurrent());
  }
  try {
    var r = await window.api.event.list({ taskId: taskId, includeDeviceLevel: true });
    var events = Array.isArray(r) ? r : (r && r.ok && r.data);
    if (!Array.isArray(events)) throw new Error(gwApiErr(r, t('未知错误')));
    if (!isCurrent()) return;
    var result = await _loadEvtNodes(el.dataset.eventProcessCode || '');
    if (isCurrent()) el.innerHTML = renderEditorEventsList(taskId, events, result.nodes, result.notice);
  } catch (e) {
    if (isCurrent()) el.innerHTML = '<div role="status" style="color:var(--danger);font-size:calc(12px * var(--font-scale))">' + t('加载失败: ') + escapeHtml((e && e.message) || '') + '</div>';
  }
}

function _evtNodeSelectHtml(nodes, notice) {
  var selectable = (nodes || []).filter(function(n) { return n.is_active === 1 || n.is_active === true; });
  if (selectable.length === 0) return '<span role="status" style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(notice || t('当前工艺没有启用的图谱节点')) + '</span>';
  var html = '<select id="evtAffectedNodes" multiple class="form-select" style="height:64px;font-size:calc(11px * var(--font-scale));width:200px">';
  selectable.forEach(function(n) {
    html += '<option value="' + escapeHtml(n.node_id || n.id) + '">' + escapeHtml(n.display_name || n.node_code || n.node_id) + '</option>';
  });
  return html + '</select>';
}

function renderEditorEventsList(taskId, events, nodes, nodeNotice) {
  var typeOptions = Object.keys(_EVT_TYPES).map(function(k) {
    return '<option value="' + k + '">' + t(_EVT_TYPES[k]) + '</option>';
  }).join('');
  var nowStr = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0,16);
  var addForm = '<div style="padding:10px;background:var(--bg-secondary);border-radius:6px;margin-bottom:10px">' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">' +
      '<div class="form-group" style="margin:0;flex:0 0 130px">' +
        '<label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('事件类型') + '</label>' +
        '<select class="form-select form-input-sm" id="evtType" style="height:30px;font-size:calc(11px * var(--font-scale))">' + typeOptions + '</select>' +
      '</div>' +
      '<div class="form-group" style="margin:0;flex:1;min-width:150px">' +
        '<label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('事件描述') + '</label>' +
        '<input class="form-input form-input-sm" id="evtDesc" placeholder="' + escapeHtml(t('简述事件内容')) + '" style="height:30px;font-size:calc(11px * var(--font-scale))">' +
      '</div>' +
      '<div class="form-group" style="margin:0;width:155px">' +
        '<label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('开始时间') + '</label>' +
        '<input class="form-input form-input-sm" id="evtStartedAt" type="datetime-local" value="' + nowStr + '" style="height:30px;font-size:calc(11px * var(--font-scale))">' +
      '</div>' +
      '<div class="form-group" style="margin:0;width:155px">' +
        '<label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('结束时间（可选）') + '</label>' +
        '<input class="form-input form-input-sm" id="evtEndedAt" type="datetime-local" style="height:30px;font-size:calc(11px * var(--font-scale))">' +
      '</div>' +
      '<div class="form-group" style="margin:0;width:80px">' +
        '<label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('严重程度') + '</label>' +
        '<select class="form-select form-input-sm" id="evtSeverity" style="height:30px;font-size:calc(11px * var(--font-scale))">' +
          '<option value="info">' + t('一般') + '</option><option value="warning" selected>' + t('警告') + '</option><option value="critical">' + t('严重') + '</option>' +
        '</select>' +
      '</div>' +
    '</div>' +
    '<div style="margin-top:8px;display:flex;gap:12px;align-items:flex-end">' +
      '<div class="form-group" style="margin:0">' +
        '<label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('影响节点（多选，Ctrl+点击）') + '</label>' +
        _evtNodeSelectHtml(nodes, nodeNotice) +
      '</div>' +
      '<div class="form-group" style="margin:0;align-self:flex-end">' +
        '<button class="btn btn-primary btn-sm" id="evtAddBtn" style="height:30px" ' + gwAction('tde.addEditorEvent', taskId) + '>+ ' + t('添加') + '</button>' +
      '</div>' +
    '</div>' +
  '</div>';

  if (!events || events.length === 0) {
    return addForm + '<div class="empty-state" style="padding:16px"><p style="font-size:calc(12px * var(--font-scale))">' + t('暂无工况事件记录') + '</p></div>';
  }

  // 节点 id → 名称映射
  var nodeMap = {};
  (nodes || []).forEach(function(n) { nodeMap[n.node_id || n.id] = n.display_name || n.node_code || n.node_id; });

  var table = '<table class="gw-table w-full text-left" style="font-size:calc(11px * var(--font-scale))"><thead><tr>' +
    '<th>' + t('事件类型') + '</th><th>' + t('描述') + '</th><th>' + t('开始时间') + '</th><th>' + t('结束时间') + '</th><th>' + t('严重程度') + '</th><th>' + t('影响节点') + '</th><th>' + t('操作') + '</th>' +
  '</tr></thead><tbody>';
  events.forEach(function(ev) {
    var affNodes = '';
    try {
      var ids = ev.affected_node_ids_json ? JSON.parse(ev.affected_node_ids_json) : (ev.affected_nodes || []);
      if (Array.isArray(ids) && ids.length > 0) {
        affNodes = ids.map(function(nid) { return escapeHtml(nodeMap[nid] || nid); }).join('、');
      }
    } catch { affNodes = ''; }
    var isDevice = ev.task_id == null;
    table += '<tr>' +
      '<td><span class="tag tag-draft">' + escapeHtml(t(_EVT_TYPES[ev.event_type] || ev.event_type)) + '</span>' +
        (isDevice ? ' <span class="tag" style="background:var(--accent-blue-dim);color:var(--accent-blue);font-size:calc(10px * var(--font-scale))">' + t('装置级') + '</span>' : '') +
      '</td>' +
      '<td>' + escapeHtml(ev.description || '-') + '</td>' +
      '<td class="mono">' + escapeHtml((ev.started_at || '').slice(0, 16)) + '</td>' +
      '<td class="mono">' + (ev.ended_at ? escapeHtml(ev.ended_at.slice(0, 16)) : '-') + '</td>' +
      '<td><span class="tag ' + (_EVT_SEV_CLS[ev.severity] || 'tag-draft') + '">' + t(_EVT_SEV[ev.severity] || ev.severity) + '</span></td>' +
      '<td style="font-size:calc(10px * var(--font-scale))">' + (affNodes || '-') + '</td>' +
      '<td><button class="btn btn-danger btn-xs" ' + gwAction('tde.deleteEditorEvent', ev.event_id, taskId) + '>' + t('删除') + '</button></td>' +
    '</tr>';
  });
  table += '</tbody></table>';
  return addForm + table;
}

window.addEditorEvent = async function(taskId) {
  var actor = currentUserInfo, actorId = actor && actor.id;
  var root = document.getElementById('editorScrollContainer'), panel = document.getElementById('editorEvents');
  var btn = document.getElementById('evtAddBtn');
  if (!actor || !root || !panel || !btn || btn.disabled || !Number.isSafeInteger(taskId) || taskId <= 0) return false;
  var ids = ['evtType', 'evtDesc', 'evtStartedAt', 'evtEndedAt', 'evtSeverity', 'evtAffectedNodes'];
  var fields = ids.map(function(id) { return document.getElementById(id); });
  var processCode = panel.dataset.eventProcessCode, locked = root.dataset.taskInputsLocked;
  function here() {
    return currentUserInfo === actor && actor.id === actorId && currentPage === 'page-task-data-editor' &&
      currentEditTaskId === taskId && window._currentEditorTaskId === taskId &&
      root === document.getElementById('editorScrollContainer') && root.dataset.taskInputsLocked === locked &&
      panel === document.getElementById('editorEvents') && panel.dataset.eventProcessCode === processCode &&
      btn === document.getElementById('evtAddBtn') && panel.contains(btn) &&
      fields.every(function(el,i) { return document.getElementById(ids[i]) === el &&
        (el ? panel.contains(el) : i === 5); });
  }
  if (!here()) return false;
  function values() {
    var nodes = fields[5] ? Array.from(fields[5].options).filter(function(o) { return o.selected; })
      .map(function(o) { return o.value; }) : [];
    function time(v) { return v ? v.replace('T', ' ') + ':00' : null; }
    return {
      task_id: taskId, event_type: fields[0].value, description: fields[1].value.trim() || null,
      started_at: time(fields[2].value), ended_at: time(fields[3].value.trim()), severity: fields[4].value,
      affected_node_ids_json: nodes.length ? JSON.stringify(nodes) : null
    };
  }
  var input = values();
  if (!input.started_at) { showToast(t('请填写开始时间'), 'error'); return false; }
  function matches(row) {
    return !!row && Object.keys(input).every(function(k) { return row[k] === input[k]; });
  }
  function unchanged() { return here() && matches(values()); }
  btn.disabled = true;
  var sent = false;
  try {
    var token = await requestEventEditToken();
    if (!token || !here()) return false;
    if (!unchanged()) { showToast(t('事件内容已变更，请重新确认。'), 'warning'); return false; }
    sent = true;
    var r = await window.api.event.create(input, token);
    if (!here()) return false;
    if (r && r.ok === false) {
      if (r.errorCode === 'CAPABILITY_REQUIRED' || r.errorCode === 'CAPABILITY_EXPIRED') clearEventEditTokenCache();
      showToast(t('添加失败: ') + gwApiErr(r, t('添加失败')), 'error');
      return false;
    }
    var row = r && r.ok === true && !r.errorCode && r.data;
    if (!matches(row) || !Number.isSafeInteger(row.event_id) || row.event_id <= 0 ||
        row.source !== 'manual' || row.confirmation_status !== 'UNCONFIRMED') {
      showToast(t('未能确认事件是否已添加，请刷新核对，避免重复录入。'), 'warning');
      return false;
    }
    if (!unchanged()) { showToast(t('已添加上一条事件，当前改动尚未保存。'), 'warning'); return false; }
    showToast(t('事件已添加'), 'success');
    await loadEditorEvents(taskId, undefined, unchanged);
    return true;
  } catch (e) {
    if (here()) showToast(sent ? t('未能确认事件是否已添加，请刷新核对，避免重复录入。')
      : t('添加失败: ') + gwApiErr(e, t('未知错误')), 'error');
    return false;
  } finally {
    if (here()) btn.disabled = false;
  }
};

// Q185: 标识绑定在本次确认按钮上；密码、令牌不写入 DOM 或回执。
var _tdeRemovalEpoch = 0;
var _tdeRemovalDialogs;
function _tdeOpenRemoval(kind, id, taskId, title, body, footer, flagView) {
  var state = {
    taskId: taskId, user: currentUserInfo, root: document.getElementById('editorScrollContainer'),
    kind: kind, id: id, flagView: flagView, epoch: ++_tdeRemovalEpoch, busy: false
  };
  state.current = function() {
    return (!flagView || _tdeFlagWritable(flagView)) && state.epoch === _tdeRemovalEpoch && state.user && currentUserInfo === state.user &&
      currentPage === 'page-task-data-editor' && taskId && currentEditTaskId === taskId &&
      window._currentEditorTaskId === taskId && state.root && state.root === document.getElementById('editorScrollContainer') &&
      state.root.dataset.taskInputsLocked !== '1' && !document.getElementById('tdeDeductionReadonlyBanner');
  };
  state.open = function() {
    if (!state.current()) return;
    showModal(title, body, footer);
    state.dialog = document.getElementById('globalModal');
    state.button = state.dialog.querySelector('.modal-footer .btn-danger');
    state.button.disabled = state.busy;
    if (!_tdeRemovalDialogs) _tdeRemovalDialogs = new WeakMap();
    _tdeRemovalDialogs.set(state.button, state);
  };
  state.active = function() {
    return state.current() && state.dialog === document.getElementById('globalModal') &&
      state.dialog.open && !state.dialog.classList.contains('closing') &&
      state.dialog.querySelector('.modal-footer .btn-danger') === state.button;
  };
  state.open();
}

async function _tdeConfirmRemoval(kind, id, taskId, button) {
  var state = button && _tdeRemovalDialogs && _tdeRemovalDialogs.get(button);
  if (!state || state.busy || state.button !== button || state.kind !== kind ||
      state.id !== id || state.taskId !== taskId || !state.active()) return;
  state.busy = button.disabled = true;
  var result, message;
  try {
    if (kind === 'event') {
      // 用户点击确认后才按原 event.edit 合同取令牌。密码验证会替换原对话框；
      // 仅在密码框验证成功正退出时恢复本次操作，绝不覆盖其他窗口。
      var token = await requestEventEditToken();
      if (!token) {
        if (state.active()) showToast(t('删除失败'), 'error');
        return;
      }
      var dialog = document.getElementById('globalModal');
      if (dialog && dialog !== state.dialog && dialog.classList.contains('closing') &&
          dialog.querySelector('#capabilityPasswordInput')) {
        // 旧窗口已销毁，重新确认；下次点击沿用原会话缓存，不把令牌交给新窗口。
        state.open();
        return;
      }
      if (!state.active()) return;
      result = await window.api.event.delete(id, token);
      if (!state.active()) return;
      if (result && (result.errorCode === 'CAPABILITY_REQUIRED' || result.errorCode === 'CAPABILITY_EXPIRED')) clearEventEditTokenCache();
      if (!result || result.ok !== true || !result.data || result.data.deleted !== true || result.data.event_id !== id) {
        showToast(gwApiErr(result, t('删除失败')), 'error');
        return;
      }
      message = t('事件已删除');
    } else if (kind === 'flag') {
      if (!_tdeRemovableFlag(state.flagView, id)) return;
      result = await window.api.process.deleteDataQualityFlag(taskId, id);
      if (!state.active()) return;
      if (!result || result.ok !== true || !result.data || result.data.deleted !== true ||
          result.data.task_id !== taskId || result.data.flag_id !== id) {
        showToast(t('撤销未确认，请刷新后核对。'), 'error');
        return;
      }
      message = t('标记已撤销');
    } else {
      switch (kind) {
        case 'raw': result = await window.api.process.deleteRawMaterial(id); message = t('原料已删除'); break;
        case 'area': result = await window.api.process.deleteDeviceArea(id); message = t('装置区域已删除'); break;
        case 'field': result = await window.api.process.deleteProductResultValue(id); message = t('指标已从本任务移除'); break;
        case 'section':
          result = await window.api.process.clearTaskSection(taskId, id);
          message = t('{label}区数据已清空', { label: t(_SECTION_LABELS[id] || id) });
          break;
        default: return;
      }
      if (!state.active()) return;
      if (result !== true) {
        showToast(gwApiErr(result, t('删除失败')), 'error');
        return;
      }
    }
    closeModal();
  } catch (e) {
    if (state.active()) showToast(kind === 'flag' ? t('撤销未确认，请刷新后核对。') : t('删除失败'), 'error');
    return;
  } finally {
    if (state.active()) state.busy = state.button.disabled = false;
  }
  showToast(message, 'success');
  if (kind === 'flag') await loadEditorDataQualityFlags(taskId, state.flagView.detail);
  else if (kind === 'event') loadEditorEvents(taskId);
  else renderTaskDataEditor(state.current);
}

window.deleteEditorEvent = function(eventId, taskId) {
  _tdeOpenRemoval('event', eventId, taskId, t('确认删除事件'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认删除该工况事件记录？此操作不可恢复。') + '</div>',
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('tde.confirmDeleteEditorEvent', eventId, taskId) + '>' + t('确认删除') + '</button>'
  );
};

// 每次读取单独绑定当前面板。旧回包、旧按钮和失效标记均不能触发写入。
function _tdeFlagCurrent(view) {
  return !!view && !!view.user && currentUserInfo === view.user && currentEditTaskId === view.taskId &&
    window._currentEditorTaskId === view.taskId && currentPage === 'page-task-data-editor' &&
    view.root && document.getElementById('editorScrollContainer') === view.root &&
    document.getElementById('editorDataQuality') === view.panel && view.panel._flagView === view;
}

function _tdeFlagWritable(view) {
  if (!_tdeFlagCurrent(view) || !view.flags) return false;
  var task = view.detail.task;
  return task.id === view.taskId && !_tdeTaskInputsLocked(task) && task.task_type !== 'scale_up_deduction' &&
    task.task_source !== 'system_demo_seed' && !/demo/i.test(task.data_origin || '') &&
    view.root.dataset.taskInputsLocked !== '1' && !document.getElementById('tdeDeductionReadonlyBanner');
}

function _tdeFlagFields(taskId, detail) {
  var fields = new Map();
  function add(rows, cat, codeKey, nameKey) {
    (rows || []).forEach(function(row) {
      var code = row[codeKey];
      if (row.task_id === taskId && typeof code === 'string' && code.length > 0 && code.trim() === code && !fields.has(code)) {
        fields.set(code, { code: code, name: row[nameKey] || code, cat: cat });
      }
    });
  }
  add(detail.raw_material_metrics, 'raw_material', 'field_code', 'field_name');
  add(detail.process_metric_values, 'metric', 'field_code', 'field_name');
  add(detail.stage_result_values, 'result', 'result_code', 'result_name');
  add(detail.product_result_values, 'product', 'field_code', 'field_name');
  return fields;
}

function _tdeRemovableFlag(view, id) {
  if (!_tdeFlagWritable(view) || view.saving || !Number.isSafeInteger(id) || id <= 0 ||
      typeof window.api.process.deleteDataQualityFlag !== 'function') return null;
  var flag = view.rows.get(id);
  return flag && flag.can_remove === true && flag.task_id === view.taskId &&
    view.fields.has(flag.field_code) ? flag : null;
}

async function loadEditorDataQualityFlags(taskId, detail) {
  var el = document.getElementById('editorDataQuality');
  if (!el || !Number.isSafeInteger(taskId) || taskId <= 0 || taskId !== currentEditTaskId ||
      !detail || !detail.task || detail.task.id !== taskId) return;
  var view = { panel: el, taskId: taskId, user: currentUserInfo, detail: detail,
    root: document.getElementById('editorScrollContainer'), rows: new Map() };
  el._flagView = view;
  el.textContent = t('加载中…');
  try {
    var flags = await window.api.process.listDataQualityFlags(taskId);
    if (!_tdeFlagCurrent(view)) return;
    if (!Array.isArray(flags) || flags.some(function(f) { return !f || f.task_id !== taskId; })) {
      throw new Error('INVALID_FLAG_LIST');
    }
    view.fields = _tdeFlagFields(taskId, detail);
    flags.forEach(function(f) { view.rows.set(f.id, view.rows.has(f.id) ? null : f); });
    view.flags = flags;
    el.innerHTML = renderEditorDataQualityList(taskId, flags, detail, view);
    if (_tdeTaskInputsLocked(detail.task)) _tdeApplyTaskInputsReadOnly();
  } catch (e) {
    if (!_tdeFlagCurrent(view)) return;
    view.flags = null;
    el.innerHTML = '<div role="alert" style="color:var(--danger)">' + t('标记读取失败，请刷新后重试。') + '</div>';
  }
}

function renderEditorDataQualityList(taskId, flags, detail, view) {
  var fieldOptions = '<option value="">' + t('— 选择字段 —') + '</option>';
  var catLabels = { raw_material: '原料', metric: '工艺', result: '结果', product: '产品' };
  var fields = view ? view.fields : _tdeFlagFields(taskId, detail || {});
  var editable = _tdeFlagWritable(view);
  fields.forEach(function(f) {
    fieldOptions += '<option value="' + escapeHtml(f.code) + '">[' + t(catLabels[f.cat]) + '] ' + escapeHtml(f.name) + ' (' + escapeHtml(f.code) + ')</option>';
  });

  // #12：无任何可选字段时（任务尚未从工艺图谱导入装置结构），下拉为空会被误判为 bug。
  //      给出明确指引——先导入图谱再回来标记字段，而非甩一个空下拉。
  var hint = '';
  if (!fields.size && editable) {
    hint = '<div class="empty-state" style="padding:16px;background:var(--bg-secondary);border-radius:6px">' +
      '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin:0">' +
        t('暂无可标记的字段。请先在上方「装置区域与工艺数据」从工艺图谱导入装置结构（或填写原料/产品指标），再回到此处标记数据可信度。') +
      '</p></div>';
  }

  var addForm = '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:10px;padding:10px;background:var(--bg-secondary);border-radius:6px">' +
    '<div class="form-group" style="margin:0;flex:1;min-width:200px">' +
      '<label class="form-label" style="font-size:calc(12px * var(--font-scale))">' + t('选择字段') + '</label>' +
      '<select class="form-select form-input-sm" id="dqFieldCode" style="height:30px;font-size:calc(12px * var(--font-scale))">' + fieldOptions + '</select>' +
    '</div>' +
    '<div class="form-group" style="margin:0;flex:0 0 130px">' +
      '<label class="form-label" style="font-size:calc(12px * var(--font-scale))">' + t('可信度类型') + '</label>' +
      '<select class="form-select form-input-sm" id="dqType" style="height:30px;font-size:calc(12px * var(--font-scale))">' +
        '<option value="sensor_drift">' + t('读数不稳/估算') + '</option>' +
        '<option value="missing">' + t('数据缺失') + '</option>' +
        '<option value="outlier">' + t('疑似异常值') + '</option>' +
        '<option value="calibration_error">' + t('仪器偏差') + '</option>' +
        '<option value="other">' + t('其他') + '</option>' +
      '</select>' +
    '</div>' +
    '<div class="form-group" style="margin:0;flex:1;min-width:140px">' +
      '<label class="form-label" style="font-size:calc(12px * var(--font-scale))">' + t('说明') + '</label>' +
      '<input class="form-input form-input-sm" id="dqNote" maxlength="2000" placeholder="' + t('描述质量问题') + '" style="height:30px;font-size:calc(12px * var(--font-scale))">' +
    '</div>' +
    '<div class="form-group" style="margin:0;width:100px">' +
      '<label class="form-label" style="font-size:calc(12px * var(--font-scale))">' + t('受影响时长(分)') + '</label>' +
      '<input class="form-input form-input-sm" id="dqDuration" type="number" min="0" step="any" placeholder="' + t('可选') + '" style="height:30px;font-size:calc(12px * var(--font-scale))">' +
    '</div>' +
    '<div class="form-group" style="margin:0">' +
      '<label class="form-label" style="font-size:calc(12px * var(--font-scale))">&nbsp;</label>' +
      '<button class="btn btn-primary btn-sm" style="height:30px" ' + gwAction('tde.addEditorDataQualityFlag', taskId) + '>' + t('+ 标记') + '</button>' +
    '</div>' +
  '</div>';

  if (!editable || !fields.size) addForm = hint;
  else if (typeof window.api.process.deleteDataQualityFlag === 'function') {
    addForm += '<p class="text-muted">' + escapeHtml(t('仅本次登录期间新加的标记可撤销。提交分析后，标记与测量值一起锁定。')) + '</p>';
  }
  if (!flags || flags.length === 0) {
    return addForm + '<div class="empty-state" style="padding:16px"><p style="font-size:calc(12px * var(--font-scale))">' + t('暂无数据质量标记') + '</p></div>';
  }

  var typeLabel = { sensor_drift: '读数不稳/估算', missing: '数据缺失', outlier: '疑似异常值', calibration_error: '仪器偏差', other: '其他' };

  var actions = flags.some(function(f) { return !!_tdeRemovableFlag(view, f.id); });
  var table = '<table class="data-table" style="font-size:calc(12px * var(--font-scale))"><thead><tr>' +
    '<th>' + t('字段名称') + '</th><th>' + t('字段编码') + '</th><th>' + t('质量类型') + '</th><th>' + t('说明') + '</th><th class="col-num">' + t('受影响时长(分)') + '</th>' +
    (actions ? '<th>' + t('操作') + '</th>' : '') +
  '</tr></thead><tbody>';
  flags.forEach(function(f) {
    var fName = fields.has(f.field_code) ? fields.get(f.field_code).name : '-';
    var revoke = _tdeRemovableFlag(view, f.id) ?
      '<button class="btn btn-outline btn-xs" ' + gwAction('tde.revokeFlag', taskId, f.id) + '>' + t('撤销标记') + '</button>' : '';
    table += '<tr>' +
      '<td style="text-align:left">' + escapeHtml(fName) + '</td>' +
      '<td class="mono" style="text-align:left">' + escapeHtml(f.field_code) + '</td>' +
      '<td><span class="tag tag-warning">' + escapeHtml(Object.prototype.hasOwnProperty.call(typeLabel, f.quality_type) ? t(typeLabel[f.quality_type]) : f.quality_type) + '</span></td>' +
      '<td>' + escapeHtml(f.quality_note || '-') + '</td>' +
      '<td class="mono-num">' + (f.affected_duration_minutes != null ? escapeHtml(String(f.affected_duration_minutes)) : '-') + '</td>' +
      (actions ? '<td>' + revoke + '</td>' : '') +
    '</tr>';
  });
  table += '</tbody></table>';
  return addForm + table;
}

function _tdeFlagAction(taskId, button) {
  var panel = document.getElementById('editorDataQuality');
  var view = panel && panel._flagView;
  return _tdeFlagWritable(view) && view.taskId === taskId && !view.saving &&
    button && panel.contains(button) && !button.disabled ? view : null;
}

function _tdeRevokeFlag(taskId, flagId, button) {
  var view = _tdeFlagAction(taskId, button);
  var flag = _tdeRemovableFlag(view, flagId);
  if (!flag) return;
  _tdeOpenRemoval('flag', flagId, taskId, t('撤销标记'),
    escapeHtml(t('确认撤销字段「{code}」的标记 #{id}？原始测量值不变。', { code: flag.field_code, id: flagId })),
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" ' + gwAction('tde.confirmRevokeFlag', taskId, flagId) + '>' + t('撤销标记') + '</button>', view);
}

window.addEditorDataQualityFlag = async function(taskId, button) {
  var view = _tdeFlagAction(taskId, button);
  if (!view) return;
  var fieldCode = view.panel.querySelector('#dqFieldCode').value;
  var qualType = view.panel.querySelector('#dqType').value;
  var note = view.panel.querySelector('#dqNote').value.trim();
  var input = view.panel.querySelector('#dqDuration');
  var duration = input.value.trim() === '' ? null : Number(input.value);
  if (!view.fields.has(fieldCode)) { showToast(t('请先选择字段'), 'error'); return; }
  if ((input.validity && input.validity.badInput) ||
      (duration !== null && (!Number.isFinite(duration) || duration < 0)) || note.length > 2000 ||
      ['sensor_drift', 'missing', 'outlier', 'calibration_error', 'other'].indexOf(qualType) < 0) {
    showToast(t('请核对标记类型、说明（最多 2000 字）和时长（非负分钟）。'), 'error');
    return;
  }
  var modal = document.getElementById('globalModal');
  function current() {
    return _tdeFlagWritable(view) && view.panel.contains(button) && document.getElementById('globalModal') === modal;
  }
  view.saving = button.disabled = true;
  try {
    var saved = await window.api.process.saveDataQualityFlag(taskId, {
      field_code: fieldCode, quality_type: qualType, quality_note: note || null, affected_duration_minutes: duration
    });
    if (!current()) return;
    if (!saved || saved.ok !== undefined || !Number.isSafeInteger(saved.id) || saved.id <= 0 ||
        saved.task_id !== taskId || saved.field_code !== fieldCode || saved.quality_type !== qualType ||
        saved.quality_note !== (note || null) || saved.affected_duration_minutes !== duration) {
      showToast(t('标记保存未确认，请刷新后核对。'), 'error');
      return;
    }
    showToast(t('质量标记已添加'), 'success');
    await loadEditorDataQualityFlags(taskId, view.detail);
  } catch (e) {
    if (current()) showToast(t('标记保存未确认，请刷新后核对。'), 'error');
  } finally {
    view.saving = button.disabled = false;
  }
};

// previewEditorTemplate — 已由图谱导入面板（loadEditorGraphImportPanel）替代（CogniGraph Phase 4）

// applyEditorTemplate — 已由 importFromGraphSubgraph 替代（CogniGraph Phase 4）

// 任务类型 × 区块（原料/中间产物/产品质量）的填写要求级别，用于空态文案口径
// required=必填可操作引导 · suggested=建议/参考填 · optional=选填 · reverse=反推专用空态（各区自行处理）· na=该类型不渲染本区
var _EDITOR_SECTION_REQUIREMENT = {
  target_achievement:   { source: 'required',  sample: 'suggested', sink: 'required' },
  current_optimization: { source: 'optional',  sample: 'suggested', sink: 'optional' },
  raw_material_reverse: { source: 'reverse',   sample: 'na',        sink: 'reverse'  },
  process_reverse:      { source: 'required',  sample: 'na',        sink: 'reverse'  },
  review_diagnosis:     { source: 'suggested', sample: 'suggested', sink: 'required' },
  scale_up_deduction:   { source: 'suggested', sample: 'suggested', sink: 'required' }
};
// 工艺区（proc）填写要求按任务类型
var _EDITOR_PROC_REQUIREMENT = {
  target_achievement:   'required',
  current_optimization: 'required',
  raw_material_reverse: 'required',
  process_reverse:      'na',
  review_diagnosis:     'required',
  scale_up_deduction:   'required'
};
// 常驻填写要求徽标（挂在区块标题右侧）
function _editorReqBadge(level) {
  if (!level || level === 'na') return '';
  if (level === 'reverse') {
    return '<span class="gw-tag" style="font-size:calc(9px * var(--font-scale));margin-left:6px;vertical-align:middle;color:var(--text-muted);border-color:var(--border)">' + t('反推专用') + '</span>';
  }
  var map = {
    required:  { style: 'color:var(--danger,#F43F5E);border-color:var(--danger,#F43F5E);', label: '★必填' },
    suggested: { style: 'color:var(--text-secondary);border-color:var(--border);',          label: '建议填' },
    optional:  { style: 'color:var(--text-muted);border-color:var(--border);opacity:0.7;',  label: '选填'   }
  };
  var d = map[level] || map.optional;
  return '<span class="gw-tag" style="font-size:calc(9px * var(--font-scale));margin-left:6px;vertical-align:middle;' + d.style + '">' + t(d.label) + '</span>';
}

// 区块空态统一渲染：按任务类型给出「必填可操作引导」或「选填/建议平和提示」
// 兼顾「已导入装置但所选范围不含该类节点」的真实情形，不再一律提示"请先去图谱建节点"
function _editorSectionEmptyState(section, taskType) {
  var req = (_EDITOR_SECTION_REQUIREMENT[taskType] || {})[section] || 'required';
  var nodeLabel = section === 'source' ? t('进料口 (source)') : (section === 'sample' ? t('采样点 (sample)') : t('产品口 (sink)'));
  var dataLabel = section === 'source' ? t('原料') : (section === 'sample' ? t('中间产物') : t('产品质量'));
  if (req === 'optional' || req === 'suggested') {
    var lead = req === 'optional' ? t('本任务类型中此项为选填') : t('本任务类型建议填写此项');
    return '<div class="empty-state" style="padding:10px 4px">' +
      '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin-bottom:8px">' +
        lead + t('，当前所选装置范围未包含「') + nodeLabel + t('」节点。') + '<br>' +
        t('如需补充可从图谱导入对应节点；不补充也可直接提交。') +
      '</p>' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('tde.openImportDrawer') + ' style="font-size:calc(11px * var(--font-scale));display:inline-flex;align-items:center;gap:4px">' + icon('maximize', { size: 13 }) + t('图谱导入') + '</button>' +
    '</div>';
  }
  return '<div class="empty-state" style="padding:12px 4px">' +
    '<p style="font-size:calc(12px * var(--font-scale));margin-bottom:8px">' + t('暂无') + dataLabel + t('数据（本任务类型为必填）。') + '<br>' +
    '<span style="color:var(--text-muted)">' + t('请通过右上角图谱导入按钮选入含「') + nodeLabel + t('」的装置范围；') + '<br>' + t('若已导入装置仍为空，说明所选范围未绑定该类测点，请到工艺图谱页为节点补绑测点后重新导入。') + '</span></p>' +
    '<button class="btn btn-outline btn-sm" ' + gwAction('tde.openImportDrawer') + ' style="font-size:calc(11px * var(--font-scale));display:inline-flex;align-items:center;gap:4px">' + icon('maximize', { size: 13 }) + t('打开图谱导入') + '</button>' +
  '</div>';
}

function renderEditorRawMaterials(detail, taskType) {
  var html = '';
  var materials = detail.raw_materials || [];
  var metrics = detail.raw_material_metrics || [];
  var isReverse = taskType === 'raw_material_reverse';
  if (materials.length === 0) {
    if (isReverse) {
      // #35：原料反推模式——本区用于填写采购约束（质量指标上下限），不显示"请先建进料口节点"空态
      html += '<div style="padding:12px;background:rgba(16,185,129,0.06);border:1px solid rgba(16,185,129,0.2);border-radius:8px">' +
        '<p style="font-size:calc(12px * var(--font-scale));margin-bottom:8px;color:var(--text-secondary)">' +
          t('反推模式下，请在此设定原料的') + '<b>' + t('采购约束条件') + '</b>' + t('（质量指标的可接受上下限），AI 将据此推算最优原料规格。') +
        '</p>' +
        '<p style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:10px">' +
          t('约束指标项由工艺图谱「进料口 (source)」节点的绑定测点提供。请从图谱导入进料口，导入后即可逐项填写约束边界。') +
        '</p>' +
        '<button class="btn btn-primary btn-sm" ' + gwAction('tde.openImportDrawer') + ' style="font-size:calc(11px * var(--font-scale));display:inline-flex;align-items:center;gap:4px">' + icon('maximize', { size: 13 }) + t('导入进料口以设定约束') + '</button>' +
      '</div>';
      return html;
    }
    return _editorSectionEmptyState('source', taskType);
  }
  materials.forEach(function(rm) {
    var rmMetrics = metrics.filter(function(m) { return m.task_raw_material_id === rm.id; });
    // 进料口分组标题：与工艺流程区的工段标题（.dmc-stage-head）同一套字体样式（淡蓝副标题），
    // 取代原来的灰色重头条，使四个区分组标题视觉统一。删除/图谱来源提示右对齐。
    html += '<div class="dmc-stage-head dmc-group-head">' +
      escapeHtml(rm.material_type_name) + ' <span class="msr-code">（' + escapeHtml(rm.material_type_code) + '）</span>' +
      '<span class="dmc-head-right">' +
        '<span class="dmc-head-hint" title="' + t('检验指标由工艺图谱 source 节点测点定义，在工艺图谱页维护') + '">' + t('指标由图谱定义') + '</span>' +
        '<button class="btn btn-danger btn-xs" ' + gwAction('tde.deleteRawMaterial', rm.id) + '>' + t('删除') + '</button>' +
      '</span>' +
    '</div>';
    if (rmMetrics.length > 0) {
      html += '<div class="metric-grid">';
      rmMetrics.forEach(function(m) {
        var rmInput = '<input class="form-input form-input-sm" inputmode="decimal" value="' + escapeHtml(m.value_number !== null ? String(m.value_number) : (m.value_text || '')) + '" data-metric-id="' + m.id + '" data-field-code="' + (m.field_code || '') + '" data-tde-in="raw" data-tde-id="' + m.id + '" data-tde-unit="' + escapeHtml(m.unit || '') + '" data-tde-focussel="1" placeholder="' + t('' + (isReverse ? '可选，填约束边界' : '') + '') + '">';
        var _srm = fieldSafeRange(m.field_code);
        var _srmSpan = (_srm.min != null || _srm.max != null) ? '<span style="font-size:calc(10px*var(--font-scale));color:var(--text-muted)">[' + (_srm.min != null ? _srm.min : '') + '–' + (_srm.max != null ? _srm.max : '') + ']</span>' : '';
        var nameHtml = escapeHtml(m.field_name);
        var metaHtml = _fieldClsBadge(m.field_code) + _graphNodeTag(m.field_code) + _srmSpan + window.TaskFieldEvidenceBadges.render(detail && detail.task && detail.task.id, 'task_raw_material_metric_value', m.id, m.field_code, m.field_name, m) +
          '<span class="mfc-meta-right">' +
            '<label class="mfc-send" title="' + t('允许脱敏后发送给AI') + '"><input type="checkbox"' + (m.is_external_send ? ' checked' : '') + ' ' + gwAction.on('change', 'tde.updateRawMaterialMetricExternalSend', m.id) + '>' + t('外发') + '</label>' +
            '<button class="btn btn-danger btn-xs mfc-del" ' + gwAction('tde.deleteRawMaterialMetric', m.id) + ' title="' + t('移除该指标') + '">×</button>' +
          '</span>';
        var body = '<div class="mfc-body">' + _valueUnitBox(rmInput, m.unit) + '</div>';
        var needsFill = (m.value_number == null && !m.value_text);
        html += _metricFieldCard(nameHtml, metaHtml, body, needsFill, m.field_name);
      });
      html += '</div>';
    } else {
      html += '<div class="dmc-empty">' + t('暂无指标 — 检验指标由「工艺图谱」中对应 source 节点的绑定测点定义，请到工艺图谱页为该节点绑定测点后重新导入') + '</div>';
    }
  });
  return html;
}

function renderEditorDeviceAreas(detail, taskType) {
  var html = '';
  var areas = detail.device_areas || [];
  var stages = detail.process_stages || [];
  var units = detail.process_units || [];
  var metricValues = detail.process_metric_values || [];
  var _procReq2 = _EDITOR_PROC_REQUIREMENT[taskType] || 'required';
  if (areas.length === 0) {
    html += '<div class="empty-state" style="padding:12px"><p style="font-size:calc(12px * var(--font-scale))">' + t('暂无装置数据，点击下方按钮从模板导入') + '</p></div>';
    return html;
  }
  areas.forEach(function(area) {
    // 每个装置区域包一层 .editor-pane（单区聚焦），data-pane 与顶部进度轨卡片对应
    html += '<div class="editor-pane device-pane" data-pane="area_' + area.id + '">' +
      '<div id="editorArea_' + area.id + '" class="five-part-card" style="margin-bottom:8px"><div class="five-part-header">' +
      escapeHtml(_editorAreaDisplayName(area)) + ' (' + escapeHtml(area.area_code) + ')' +
      '<button class="btn btn-outline btn-sm" style="float:right" ' + gwAction('tde.deleteDeviceArea', area.id) + '>' + t('删除') + '</button>' +
    '</div><div class="five-part-body">';
    var areaStages = stages.filter(function(s) { return s.task_device_area_id === area.id; });
    // 装置区改字段卡网格（取代矩阵宽表）——彻底消除表格 sticky thead 在分组行上叠加漂移的
    // 顽疾。工段(stage)作分组小标题，工段下所有设备测点卡片汇入同一张网格横向多列铺开
    // （设备多为单测点，逐设备各建网格会塌成单列，故按工段合并）；设备身份以卡内 unit 标签携带。
    // 设定/实际/均值三值同卡、单位标一次、时序就地展开。与原料/中间/产品三区同一套卡范式。
    areaStages.forEach(function(stage) {
      var stageUnits = units.filter(function(u) { return u.task_process_stage_id === stage.id; });
      if (stageUnits.length === 0) return;
      html += '<div class="dmc-stage-head">' + escapeHtml(_editorStageDisplayName(stage)) + ' <span class="msr-code">(' + escapeHtml(stage.stage_code) + ')</span></div>';
      var stageCardsHtml = '';   // 本工段全部测点卡片（跨设备汇入同一网格）
      var stageEmptyHtml = '';   // 无测点设备的单列提示
      stageUnits.forEach(function(unit) {
        var unitMetrics = metricValues.filter(function(m) { return m.task_process_unit_id === unit.id; });
        if (unitMetrics.length === 0) {
          stageEmptyHtml += '<div class="dmc-empty">' + escapeHtml(unit.unit_name) + ' (' + escapeHtml(unit.unit_code) + ')' + t('：该设备未绑定测点（可在「工艺图谱」为其绑定字段后再来填写）') + '</div>';
          return;
        }
        // 设备身份标签（卡内携带，取代独立的单元分组标题行）
        var unitTag = '<span class="dmc-unit-tag" title="' + escapeHtml(unit.unit_name) + '">' + escapeHtml(unit.unit_code || unit.unit_name) + '</span>' +
          (unit.is_key_unit ? '<span class="tag tag-core" style="margin-left:4px">' + t('关键单元') + '</span>' : '');
        unitMetrics.forEach(function(m) {
            var minAttr = m.min_value != null ? ' data-min="' + m.min_value + '"' : '';
            var maxAttr = m.max_value != null ? ' data-max="' + m.max_value + '"' : '';
            var rangeHint = (m.min_value != null || m.max_value != null)
              ? ' title="' + t('范围: ' + (m.min_value != null ? m.min_value : '-∞') + ' ~ ' + (m.max_value != null ? m.max_value : '+∞') + '') + '"' : '';
            // 时序数据是否已填写（用于指示灯）
            var hasTemporalData = m.value_t_minus_1 != null || m.value_t_minus_2 != null || m.operator_trend_tag;
            var temporalDotStyle = hasTemporalData
              ? 'width:7px;height:7px;border-radius:50%;background:var(--color-status-info,#3B82F6);display:inline-block;margin-right:4px'
              : 'width:7px;height:7px;border-radius:50%;background:var(--color-border-base,rgba(255,255,255,0.08));display:inline-block;margin-right:4px';
            var trendTagOptions = [
              ['', t('未标注')],
              ['RAPID_UP', t('快速上升 ↑↑')],
              ['SLOW_UP', t('缓慢上升 ↑')],
              ['STABLE', t('稳定 →')],
              ['SLOW_DOWN', t('缓慢下降 ↓')],
              ['RAPID_DOWN', t('快速下降 ↓↓')],
            ];
            var trendOpts = trendTagOptions.map(function(opt) {
              var sel = (m.operator_trend_tag || '') === opt[0] ? ' selected' : '';
              return '<option value="' + opt[0] + '"' + sel + '>' + opt[1] + '</option>';
            }).join('');
            var intervalVal = m.sample_interval_mins != null ? m.sample_interval_mins : 120;
            // 时序展开区 HTML（卡内就地展开，div 取代旧的 table-row）
            var temporalRowHtml =
              '<div class="dmc-temporal" id="temporalRow_' + m.id + '" style="display:none">' +
                  '<div style="display:flex;flex-wrap:nowrap;gap:8px;align-items:flex-end;overflow-x:auto">' +
                    '<div>' +
                      '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-bottom:3px">' + t('T-2（最早）') + escapeHtml(m.unit ? ' ' + m.unit : '') + '</div>' +
                      '<input class="form-input form-input-sm" style="width:80px" type="number"' +
                        ' value="' + (m.value_t_minus_2 != null ? m.value_t_minus_2 : '') + '"' +
                        ' placeholder="—" data-tde-in="temporal" data-tde-id="' + m.id + '" data-tde-arg="value_t_minus_2">' +
                    '</div>' +
                    '<div>' +
                      '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-bottom:3px">' + t('T-1（中间）') + escapeHtml(m.unit ? ' ' + m.unit : '') + '</div>' +
                      '<input class="form-input form-input-sm" style="width:80px" type="number"' +
                        ' value="' + (m.value_t_minus_1 != null ? m.value_t_minus_1 : '') + '"' +
                        ' placeholder="—" data-tde-in="temporal" data-tde-id="' + m.id + '" data-tde-arg="value_t_minus_1">' +
                    '</div>' +
                    '<div>' +
                      '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-bottom:3px">' + t('T₀（当前快照）') + escapeHtml(m.unit ? ' ' + m.unit : '') + '</div>' +
                      '<input class="form-input form-input-sm" style="width:80px" type="number"' +
                        ' value="' + (m.current_value != null ? m.current_value : '') + '"' +
                        ' placeholder="—" data-tde-in="temporal" data-tde-id="' + m.id + '" data-tde-arg="current_value">' +
                    '</div>' +
                    '<div>' +
                      '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-bottom:3px">' + t('采样间隔（分钟）') + '</div>' +
                      '<input class="form-input form-input-sm" style="width:70px" type="number" min="1" max="1440"' +
                        ' value="' + intervalVal + '"' +
                        ' data-tde-in="temporal" data-tde-id="' + m.id + '" data-tde-arg="sample_interval_mins">' +
                    '</div>' +
                    '<div style="flex:1;min-width:130px">' +
                      '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-bottom:3px">' + t('操作员趋势判断') + '</div>' +
                      '<select class="form-select form-input-sm" style="width:140px"' +
                        ' data-tde-in="temporal" data-tde-id="' + m.id + '" data-tde-arg="operator_trend_tag">' +
                        trendOpts +
                      '</select>' +
                    '</div>' +
                  '</div>' +
                  // 提示文字独占一行（不再混入上面的 nowrap 输入行）：否则在窄卡内会被 flex 压成
                  // 「一字一行」的竖排文字柱，把时序面板撑高数百像素，导致整张卡严重错位。
                  '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:6px;line-height:1.5">' +
                    icon('bulb',{size:12}) + ' ' + t('时序数据用于关联工艺段四维时空分析（T₀ 可同步自实际值）') +
                  '</div>' +
              '</div>';
            // 极值 span id，供越界双通道提示使用
            var rangeSpanId = 'range_' + m.id;
            var rangeText = (m.min_value != null || m.max_value != null)
              ? '[' + (m.min_value != null ? m.min_value : '') + '~' + (m.max_value != null ? m.max_value : '') + ']'
              : '';
            var rangeSpan = rangeText
              ? ' <span id="' + rangeSpanId + '" style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + rangeText + '</span>'
              : '';

            // P2 "只看未填" 过滤标记（设定值和实际值均为空时标记）
            var needsFillAttr = (m.setpoint_value == null && m.actual_value == null) ? ' data-needs-fill="1"' : '';

            // P2 同步按钮：有设定值但无实际值时默认显示
            var showSyncBtn = (m.setpoint_value != null && m.actual_value == null);
            var syncBtn = '<button class="metric-sync-btn" ' + gwAction('tde.syncSetpointToActual', m.id) + ' title="' + t('从设定值复制到实际值') + '" style="display:' + (showSyncBtn ? 'inline-flex' : 'none') + '">↹</button>';

            // 【#B3-6】拆三段：①名称行（设备标签+字段名，恒两行高省略）②元信息行（分级徽章/图谱标签/
            // 上下限 + 右侧 单位/外发/时序）③值行。各段定高 → 同网格内卡片值框严格对齐，杜绝错行。
            stageCardsHtml += '<div class="metric-field-card device-metric-card" id="metricCard_' + m.id + '" data-unit="' + escapeHtml(m.unit || '') + '"' + needsFillAttr + '>' +
              '<div class="mfc-name" title="' + escapeHtml(m.field_name) + '">' + unitTag + escapeHtml(m.field_name) + '</div>' +
              '<div class="mfc-meta">' +
                _fieldClsBadge(m.field_code) + _graphNodeTag(m.field_code) + rangeSpan +
                window.TaskFieldEvidenceBadges.render(detail && detail.task && detail.task.id, 'task_process_metric_value', m.id, m.field_code, m.field_name, m) +
                '<span class="mfc-meta-right">' +
                  (m.unit ? '<span class="dmc-unit">' + escapeHtml(m.unit) + '</span>' : '') +
                  '<label class="mfc-send" title="' + t('允许脱敏后发送给AI') + '"><input type="checkbox"' + (m.is_external_send ? ' checked' : '') + ' ' + gwAction.on('change', 'tde.updateMetricExternalSend', m.id) + '>' + t('外发') + '</label>' +
                  '<button class="dmc-temporal-btn" id="tdeTemporalBtn-' + m.id + '" ' + gwAction('tde.toggleTemporalRow', m.id) + ' title="' + t('展开/收起时序历史') + '" style="display:inline-flex;align-items:center;gap:2px"><span style="' + temporalDotStyle + '"></span>' + icon('clock',{size:12}) + '</button>' +
                '</span>' +
              '</div>' +
              '<div class="dmc-values">' +
                // 设定值：oninput 加 checkDeviation（变动时重算偏差）
                '<div class="dmc-field"><span class="mfc-cap">' + t('设定值') + '</span>' +
                  '<input class="form-input form-input-sm grid-input" style="width:100%" data-col="setpoint" data-rid="' + m.id + '" data-field-code="' + m.field_code + '"' + minAttr + maxAttr + rangeHint + ' value="' + (m.setpoint_value != null ? m.setpoint_value : '') + '" data-tde-in="metric" data-tde-id="' + m.id + '" data-tde-arg="setpoint" data-tde-focussel="1"></div>' +
                // 实际值：加同步按钮 + checkDeviation
                '<div class="dmc-field dmc-field-actual"><span class="mfc-cap">' + t('实际值') + '</span>' +
                  '<div class="dmc-input-wrap">' +
                    '<input class="form-input form-input-sm grid-input" style="width:100%" data-col="actual" data-rid="' + m.id + '" data-field-code="' + escapeHtml(m.field_code || '') + '"' + minAttr + maxAttr + rangeHint + ' value="' + (m.actual_value != null ? m.actual_value : '') + '" data-tde-in="metric" data-tde-id="' + m.id + '" data-tde-arg="actual" data-tde-process="' + escapeHtml(detail.task && detail.task.process_code || '') + '" data-tde-stage="' + escapeHtml(stage.stage_code || '') + '" data-tde-device="' + escapeHtml(unit.unit_code || '') + '" data-tde-unit="' + escapeHtml(m.unit || '') + '" data-tde-focussel="1">' +
                    syncBtn +
                  '</div><div class="tde-sanity-status text-xs" role="status" hidden></div></div>' +
                '<div class="dmc-field"><span class="mfc-cap">' + t('均值') + '</span>' +
                  '<input class="form-input form-input-sm grid-input" style="width:100%" data-col="average" data-rid="' + m.id + '" data-field-code="' + m.field_code + '"' + minAttr + maxAttr + rangeHint + ' value="' + (m.average_value != null ? m.average_value : '') + '" data-tde-in="metric" data-tde-id="' + m.id + '" data-tde-arg="average" data-tde-focussel="1"></div>' +
              '</div>' +
              // 越界提示句（默认隐藏，checkInputRange 越界时填文案并显示）
              '<div class="mfc-range-msg" id="rangeMsgRow_' + m.id + '" style="display:none"><span class="mrm-text"></span></div>' +
              temporalRowHtml +
            '</div>';
          });
      });
      // 本工段全部设备测点汇入同一网格 → 横向多列铺开；无测点设备单列提示置于其后
      if (stageCardsHtml) html += '<div class="metric-grid device-grid">' + stageCardsHtml + '</div>';
      if (stageEmptyHtml) html += stageEmptyHtml;
    });
    html += '</div></div></div>';
  });
  return html;
}

function renderEditorStageResults(detail, taskType) {
  var html = '';
  var results = detail.stage_result_values || [];
  if (results.length === 0) {
    return _editorSectionEmptyState('sample', taskType);
  }
  html += '<div class="metric-grid">';
  results.forEach(function(r) {
    var sc = '<input class="form-input form-input-sm grid-input" data-col="stage-current" data-field-code="' + (r.result_code || '') + '" value="' + (r.current_value_number != null ? r.current_value_number : '') + '" data-tde-in="stage" data-tde-id="' + r.id + '" data-tde-arg="current" data-tde-unit="' + escapeHtml(r.unit || '') + '" data-tde-focussel="1">';
    var stg = '<input class="form-input form-input-sm grid-input" data-col="stage-target" data-field-code="' + (r.result_code || '') + '" value="' + (r.target_value_number != null ? r.target_value_number : '') + '" data-tde-in="stage" data-tde-id="' + r.id + '" data-tde-arg="target" data-tde-focussel="1">';
    var nameHtml = escapeHtml(r.result_name);
    var metaHtml = _fieldClsBadge(r.result_code) + _graphNodeTag(r.result_code) + window.TaskFieldEvidenceBadges.render(detail && detail.task && detail.task.id, 'task_stage_result_value', r.id, r.result_code, r.result_name, r);
    var body = '<div class="mfc-dual">' +
        '<div class="mfc-field"><span class="mfc-cap">' + t('当前值') + '</span>' + _valueUnitBox(sc, r.unit) + '</div>' +
        '<div class="mfc-field"><span class="mfc-cap">' + t('目标值') + '</span>' + _valueUnitBox(stg, r.unit) + '</div>' +
      '</div>' +
      '<div class="mfc-dev">' + t('偏差') + ' <span class="mono">' + (r.deviation_value != null ? r.deviation_value : '—') + '</span></div>';
    var needsFill = (r.current_value_number == null && r.target_value_number == null);
    html += _metricFieldCard(nameHtml, metaHtml, body, needsFill, r.result_name);
  });
  html += '</div>';
  return html;
}

function renderEditorProductResults(detail, taskType) {
  var html = '';
  var products = detail.product_result_values || [];
  var isReverse = taskType === 'raw_material_reverse' || taskType === 'process_reverse';
  if (products.length === 0) {
    if (isReverse) {
      // 反推模式：产品质量是 AI 反推的「目标/约束」，导入产品口节点后逐项填写目标值（而非实测值）
      html += '<div style="padding:12px;background:rgba(16,185,129,0.06);border:1px solid rgba(16,185,129,0.2);border-radius:8px">' +
        '<p style="font-size:calc(12px * var(--font-scale));margin-bottom:8px;color:var(--text-secondary)">' +
          t('反推模式下，请在此设定') + '<b>' + t('目标产品质量') + '</b>' + t('（作为反推的约束目标），AI 将据此推算最优') + (taskType === 'raw_material_reverse' ? t('原料规格') : t('工艺操作窗口')) + t('。') +
        '</p>' +
        '<p style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:10px">' +
          t('质量指标项由工艺图谱「产品口 (sink)」节点的绑定测点提供。请从图谱导入产品口，导入后即可逐项填写目标质量值。') +
        '</p>' +
        '<button class="btn btn-primary btn-sm" ' + gwAction('tde.openImportDrawer') + ' style="font-size:calc(11px * var(--font-scale));display:inline-flex;align-items:center;gap:4px">' + icon('maximize',{size:12}) + ' ' + t('导入产品口以设定目标') + '</button>' +
      '</div>';
      return html;
    }
    return _editorSectionEmptyState('sink', taskType);
  }
  html += '<div class="metric-grid">';
  products.forEach(function(p) {
    var pc = '<input class="form-input form-input-sm grid-input" data-col="prod-current" data-field-code="' + (p.field_code || '') + '" value="' + (p.current_value_number != null ? p.current_value_number : '') + '" data-tde-in="prod" data-tde-id="' + p.id + '" data-tde-arg="current" data-tde-unit="' + escapeHtml(p.unit || '') + '" data-tde-focussel="1">';
    var ptg = '<input class="form-input form-input-sm grid-input" data-col="prod-target" data-field-code="' + (p.field_code || '') + '" value="' + (p.target_value_number != null ? p.target_value_number : '') + '" data-tde-in="prod" data-tde-id="' + p.id + '" data-tde-arg="target" data-tde-focussel="1">';
    var _srp = fieldSafeRange(p.field_code);
    var _srpSpan = (_srp.min != null || _srp.max != null) ? '<span style="font-size:calc(10px*var(--font-scale));color:var(--text-muted)">[' + (_srp.min != null ? _srp.min : '') + '–' + (_srp.max != null ? _srp.max : '') + ']</span>' : '';
    var nameHtml = escapeHtml(p.field_name);
    var metaHtml = _fieldClsBadge(p.field_code) + _graphNodeTag(p.field_code) + _srpSpan + window.TaskFieldEvidenceBadges.render(detail && detail.task && detail.task.id, 'task_product_result_value', p.id, p.field_code, p.field_name, p) +
      '<span class="mfc-meta-right">' +
        '<button class="btn btn-danger btn-xs mfc-del" ' + gwAction('tde.removeProductResultField', p.id, (p.field_name || p.field_code || '')) + ' title="' + t('从本任务移除该指标（不影响工艺图谱字段绑定）') + '">×</button>' +
      '</span>';
    var body = '<div class="mfc-dual">' +
        '<div class="mfc-field"><span class="mfc-cap">' + t('当前值') + '</span>' + _valueUnitBox(pc, p.unit) + '</div>' +
        '<div class="mfc-field"><span class="mfc-cap">' + t('目标值') + '</span>' + _valueUnitBox(ptg, p.unit) + '</div>' +
      '</div>' +
      '<div class="mfc-dev">' + t('偏差') + ' <span class="mono">' + (p.deviation_value != null ? p.deviation_value : '—') + '</span></div>';
    var needsFill = (p.current_value_number == null && p.target_value_number == null);
    html += _metricFieldCard(nameHtml, metaHtml, body, needsFill, p.field_name);
  });
  html += '</div>';
  return html;
}

// #14：从本任务实例移除单个产品质量指标（仅删除任务级行，绝不影响工艺图谱字段绑定）
window.removeProductResultField = function(id, fieldName) {
  _tdeOpenRemoval('field', id, currentEditTaskId, t('从本任务移除指标'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认从本任务移除指标「') + escapeHtml(fieldName) + t('」？') + '<br>' +
    '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('移除后本任务不再要求填写该指标、不纳入提交。此操作仅影响当前任务实例，不会删除或解绑工艺图谱中的字段绑定。') + '</span></div>',
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('tde.confirmRemoveProductResultField', id) + '>' + t('确认移除') + '</button>'
  );
};

// importDeviceAreasFromTemplates / importAllDeviceAreasFromTemplates — 已由 importFromGraphSubgraph 替代（CogniGraph Phase 4）

// importFullTemplate / importStageResultsFromTemplates / importProductResultsFromTemplates
// — 已由 importFromGraphSubgraph 整合替代（CogniGraph Phase 4），保留桩函数防旧引用报错
window.importFullTemplate = async function(taskId) {
  showToast(t('请使用「从工艺图谱导入」入口'), 'info');
};
window.importStageResultsFromTemplates = async function() {};
window.importProductResultsFromTemplates = async function() {};

// ── P0-D4：物料衡算校正（DVR）──────────────────────────────────────────────
// 把校验结果渲染进 #editorBalanceBanner。manual=true 为手动「衡算检查」按钮触发
// （无可衡算节点时给出引导），false 为提交前自动校验（无节点时静默不打扰）。
function _renderBalanceBanner(res, manual) {
  var el = document.getElementById('editorBalanceBanner');
  if (!el) return;
  if (!res) { el.innerHTML = ''; return; }
  var tolPct = Math.round((res.tol || 0.05) * 1000) / 10;
  if (!res.violations || res.violations.length === 0) {
    if (res.checked_nodes > 0) {
      el.innerHTML = '<div style="background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.3);border-radius:6px;padding:8px 12px;margin:10px 0;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
        '✓ ' + t('物料衡算通过') + '（' + res.checked_nodes + ' ' + t('个节点，残差均 < {p}%', { p: tolPct }) + '）' +
        (res.skipped_cyclic && res.skipped_cyclic.length ? ' · ' + t('{n} 个周期设备已豁免', { n: res.skipped_cyclic.length }) : '') +
        '</div>';
    } else if (manual) {
      el.innerHTML = '<div class="balance-info-hint" style="background:color-mix(in srgb,var(--primary,#3B82F6) 8%,var(--bg-secondary));border:1px solid color-mix(in srgb,var(--primary,#3B82F6) 30%,var(--border));border-radius:6px;padding:8px 12px;margin:10px 0;font-size:calc(12px * var(--font-scale));color:var(--text-primary);display:flex;align-items:flex-start;gap:6px">' +
        icon('info',{color:'var(--primary,#3B82F6)'}) + '<span>' + t('未发现可衡算节点。需在「工艺图谱」为入/出边绑定流量字段（standard_field_type=流量），且该字段在本任务有实际值。') + '</span>' +
        '</div>';
      _autoFadeHint(el.querySelector('.balance-info-hint'), 6000);
    } else {
      el.innerHTML = '';
    }
    return;
  }
  // 有违规：黄色警告，逐节点列出残差与参与字段
  var rows = res.violations.map(function(v) {
    var fieldStr = (v.fields || []).map(function(f) {
      return escapeHtml(f.field_name) + '(' + (f.direction === 'in' ? t('进') : t('出')) + ' ' + f.value + ')';
    }).join('、');
    return '<li style="margin:3px 0">' +
      '<b>' + escapeHtml(v.display_name) + '</b>：' +
      t('物料不平衡 {p}%（进 {i} / 出 {o}）', { p: (Math.round(v.residual * 1000) / 10), i: v.f_in, o: v.f_out }) +
      '<div style="color:var(--text-muted);font-size:calc(11px * var(--font-scale));margin-top:1px">' + t('参与字段：') + fieldStr + '</div>' +
    '</li>';
  }).join('');
  el.innerHTML = '<div style="background:rgba(245,158,11,0.10);border:1px solid var(--warning,#f59e0b);border-radius:6px;padding:10px 14px;margin:10px 0;font-size:calc(12px * var(--font-scale))">' +
    '<div style="font-weight:600;color:var(--warning,#f59e0b);margin-bottom:4px;display:flex;align-items:center;gap:4px">' + icon('alert',{color:'var(--warning)'}) + ' ' + t('物料衡算发现 {n} 处不平衡（仅供复核，不阻断提交）', { n: res.violations.length }) + '</div>' +
    '<ul style="margin:4px 0 0;padding-left:20px">' + rows + '</ul>' +
    '<div style="color:var(--text-muted);font-size:calc(11px * var(--font-scale));margin-top:6px">' + t('残差阈值 {p}%。请复核标黄字段的流量数据是否录入有误。', { p: tolPct }) + '</div>' +
  '</div>';
}

// 运行衡算校验：写 gross_error_balance 标记并渲染横幅。返回结果对象（供提交前自动校验复用）。
window.runTaskBalanceCheck = async function(taskId, manual) {
  try {
    var r = await window.api.graph.validateTaskBalance(taskId, true);
    var res = (r && r.ok) ? r.data : (r && r.data ? r.data : r);
    _renderBalanceBanner(res, manual);
    if (manual) {
      var el = document.getElementById('editorBalanceBanner');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    return res;
  } catch (e) {
    if (manual) showToast(t('衡算检查失败: ') + gwApiErr(e, t('未知错误')), 'error');
    return null;
  }
};

// ── 提交分析（V6.8 S1-2：与交接结果卡、任务列表共用 startTaskAnalysis 一个入口）──
// 就绪判定、衡算确认、状态流转、是否弹脱敏策略预览、选模型都在 task-readiness.js 里，这里只负责
// 把编辑器里还在输入的内容先落库，再交给统一入口。
window.submitTaskForReview = async function(taskId) {
  var gate = await _tdeFlushInputWrites(taskId);
  if (!gate || !gate.current() || !window.taskEditorAllowsAnalysis(taskId)) return false;
  return window.startTaskAnalysis(taskId);
};

window.saveTaskDataEditor = async function(taskId) {
  var btn = document.getElementById('editorSaveAllBtn');
  if (btn) { btn.disabled = true; btn.textContent = t('保存中…'); }
  try {
    var gate = await _tdeFlushInputWrites(taskId);
    if (!gate || !gate.current() || !window.taskEditorAllowsAnalysis(taskId)) return false;
    // 读取期间若又编辑过，丢弃旧刷新，保留此刻尚未提交的新输入。
    if (!await renderTaskDataEditor(gate.current) || !gate.sameSession()) return false;
    showToast(t('数据已保存'), 'success');
  } finally {
    if (btn && document.getElementById('editorSaveAllBtn') === btn) {
      btn.disabled = false;
      btn.textContent = t('保存');
    }
  }
  // 保存后滚动到「立即提交审核」横幅，确保按钮可见
  setTimeout(function() {
    if (!gate.sameSession()) return;
    var bw = document.getElementById('editorBannerWrap');
    if (bw) bw.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else {
      var pageEl = getPageContentEl();
      if (pageEl) pageEl.scrollTop = 0;
    }
  }, 300);
};

// 从原料目录选取原料（不再支持手动创建，统一在工艺建模中心维护目录）
window.addNewRawMaterial = async function(taskId) {
  var catalog = [];
  try {
    catalog = await window.api.process.listRawMaterialCatalog(true);
  } catch (e) { /* ignore */ }

  if (catalog.length === 0) {
    showModal(t('添加原料'),
      '<div style="text-align:center;padding:20px 8px">' +
        '<div style="margin-bottom:12px;color:var(--text-muted);opacity:0.6">' + icon('flask', { size: 36 }) + '</div>' +
        '<div style="font-size:calc(14px * var(--font-scale));font-weight:600;margin-bottom:8px">' + t('原料目录为空') + '</div>' +
        '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);line-height:1.6">' + t('请先在原料目录中录入原料品种，之后即可在此处选取。') + '</div>' +
      '</div>',
      '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('tde.closeModalThenCatalogManager', taskId) + '>' + t('管理原料目录 →') + '</button>'
    );
    return;
  }

  var opts = catalog.map(function(item) {
    return '<option value="' + item.id + '" ' +
      'data-code="' + escapeHtml(item.material_code) + '" ' +
      'data-name="' + escapeHtml(item.material_name) + '">' +
      escapeHtml(item.material_name) +
      (item.material_category ? '（' + escapeHtml(item.material_category) + '）' : '') +
    '</option>';
  }).join('');

  var body =
    '<div class="form-group">' +
      '<label class="form-label">' + t('选择原料 ') + '<span style="color:var(--danger)">*</span></label>' +
      '<select class="form-select" id="newRmCatalogSel" size="6" style="height:auto">' +
        opts +
      '</select>' +
    '</div>' +
    '<div class="form-group" style="margin-top:4px">' +
      '<label class="form-label"><input type="checkbox" id="newRmReplace" checked style="margin-right:4px">' + t('可替换原料') + '</label>' +
    '</div>';

  showModal(t('从目录选择原料'), body,
    '<button class="btn btn-outline btn-sm" ' + gwAction('tde.closeModalThenCatalogManager', taskId) + ' style="margin-right:auto;display:inline-flex;align-items:center;gap:4px">' + icon('settings', { size: 13 }) + t('管理目录') + '</button>' +
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('tde.createNewRawMaterial', taskId) + '>' + t('添加所选原料') + '</button>'
  );
};

window.createNewRawMaterial = async function(taskId) {
  var sel = document.getElementById('newRmCatalogSel');
  if (!sel || !sel.value) { showToast(t('请先选择一种原料'), 'error'); return; }
  var catalogId = parseInt(sel.value, 10);
  var opt = sel.options[sel.selectedIndex];
  var code = opt.getAttribute('data-code') || '';
  var name = opt.getAttribute('data-name') || opt.text;
  var replaceable = document.getElementById('newRmReplace').checked;
  try {
    var saved = await window.api.process.saveRawMaterial(taskId, {
      material_type_code: code,
      material_type_name: name,
      material_batch_code: null,
      is_replaceable: replaceable,
      is_external_send: true
    });
    // 自动从目录指标定义导入指标
    var catalogMetrics = [];
    try { catalogMetrics = await window.api.process.listCatalogMetrics(catalogId); } catch (e) { /* ignore */ }
    if (catalogMetrics.length > 0 && saved && saved.id) {
      var metricsToSave = catalogMetrics.map(function(m) {
        return {
          field_code: m.field_code,
          field_name: m.field_name,
          value_number: null,
          value_text: null,
          unit: m.unit || null,
          is_external_send: true
        };
      });
      try { await window.api.process.saveRawMaterialMetrics(taskId, saved.id, metricsToSave); } catch (e) { /* ignore */ }
    }
    closeModal();
    showToast(t('原料「') + escapeHtml(name) + t('」已添加') + (catalogMetrics.length > 0 ? t('（已导入 ') + catalogMetrics.length + t(' 项指标定义）') : ''), 'success');
    renderTaskDataEditor();
  } catch (e) { showToast(t('添加失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.deleteRawMaterial = function(id) {
  _tdeOpenRemoval('raw', id, currentEditTaskId, t('确认删除原料'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认删除该条原料及其所有检验指标数据？') + '<br>' +
    '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('删除后不可恢复。') + '</span></div>',
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('tde.confirmDeleteRawMaterial', id) + '>' + t('确认删除') + '</button>'
  );
};

// ── 原料指标添加 / 删除 ──────────────────────────────────────────────────

window.deleteRawMaterialMetric = async function(id) {
  try {
    await window.api.process.deleteRawMaterialMetricValue(id);
    showToast(t('指标已删除'), 'success');
    renderTaskDataEditor();
  } catch (e) { showToast(t('删除失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.deleteDeviceArea = function(id) {
  _tdeOpenRemoval('area', id, currentEditTaskId, t('确认删除装置区域'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认删除该装置区域及其下所有工段、操作单元和指标数据？') + '<br>' +
    '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('删除后不可恢复。') + '</span></div>',
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('tde.confirmDeleteDeviceArea', id) + '>' + t('确认删除') + '</button>'
  );
};

// #14②：区级删除——原料/中间产物/产品质量三区清空该任务下对应数据（与装置区域删除一致）。
var _SECTION_LABELS = { raw: '原料条件', stage: '中间产物', product: '产品质量' };
window.clearTaskSection = function(taskId, section) {
  var label = t(_SECTION_LABELS[section] || section);
  _tdeOpenRemoval('section', section, taskId, t('确认删除'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认清空本任务「{label}」区的全部数据？', { label: label }) + '<br>' +
    '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('删除后不可恢复，如需重新录入可从「工艺图谱」重新导入。') + '</span></div>',
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('tde.confirmClearTaskSection', taskId, section) + '>' + t('确认删除') + '</button>'
  );
};

// ── 原料目录管理 Modal（A-1 修复：补回 Phase 5 clean-cut 时丢失的管理入口）──────
// F-2 修复：存储调用方 taskId，完成后自动返回添加原料界面
var _catalogMgrReturnTaskId = null;

window.showRawMaterialCatalogManager = async function(returnTaskId) {
  _catalogMgrReturnTaskId = returnTaskId || null;
  var catalog = [];
  try { catalog = await window.api.process.listRawMaterialCatalog(false); } catch (e) { /* ignore */ }
  _renderCatalogManagerModal(catalog);
};

function _renderCatalogManagerModal(catalog) {
  var rows = catalog.map(function(item) {
    return '<tr>' +
      '<td style="padding:4px 8px;font-size:calc(12px * var(--font-scale));font-family:var(--font-mono)">' + escapeHtml(item.material_code || '') + '</td>' +
      '<td style="padding:4px 8px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(item.material_name || '') + '</td>' +
      '<td style="padding:4px 8px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(item.material_category || '—') + '</td>' +
      '<td style="padding:4px 8px;text-align:center">' +
        '<span style="font-size:calc(11px * var(--font-scale));color:' + (item.is_active ? 'var(--success,#10B981)' : 'var(--text-muted)') + '">' +
          (item.is_active ? t('启用') : t('停用')) + '</span>' +
      '</td>' +
      '<td style="padding:4px 8px;text-align:center;display:flex;gap:4px;justify-content:center">' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('tde.toggleCatalogItem', item.id, (item.is_active ? 0 : 1)) + '>' +
          (item.is_active ? t('停用') : t('启用')) + '</button>' +
        '<button class="btn btn-outline btn-xs" style="color:var(--danger);border-color:var(--danger)" ' +
          gwAction('tde.deleteCatalogItem', item.id, (item.material_name || '')) + '>' + t('删除') + '</button>' +
      '</td>' +
    '</tr>';
  }).join('');

  var body =
    '<div style="margin-bottom:12px">' +
      '<table style="width:100%;border-collapse:collapse">' +
        '<thead><tr style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' +
          '<th style="text-align:left;padding:4px 8px">' + t('编码') + '</th>' +
          '<th style="text-align:left;padding:4px 8px">' + t('名称') + '</th>' +
          '<th style="text-align:left;padding:4px 8px">' + t('分类') + '</th>' +
          '<th style="text-align:center;padding:4px 8px">' + t('状态') + '</th>' +
          '<th style="padding:4px 8px"></th>' +
        '</tr></thead>' +
        '<tbody>' + (rows || '<tr><td colspan="5" style="text-align:center;padding:16px;font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('暂无原料，请在下方添加') + '</td></tr>') + '</tbody>' +
      '</table>' +
    '</div>' +
    '<div style="border-top:1px solid var(--border);padding-top:12px">' +
      '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;margin-bottom:8px;color:var(--text-primary)">' + t('新增原料') + '</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<div style="flex:1;min-width:100px"><label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('编码 *') + '</label>' +
          '<input class="form-input" id="catNewCode" placeholder="' + t('如 RM-001') + '" style="margin-top:2px;font-family:var(--font-mono);font-size:calc(11px * var(--font-scale))"></div>' +
        '<div style="flex:2;min-width:120px"><label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('名称 *') + '</label>' +
          '<input class="form-input" id="catNewName" placeholder="' + t('如 延迟焦化原料油') + '" style="margin-top:2px;font-size:calc(11px * var(--font-scale))"></div>' +
        '<div style="flex:1;min-width:100px"><label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('分类') + '</label>' +
          '<input class="form-input" id="catNewCategory" placeholder="' + t('如 减压渣油') + '" style="margin-top:2px;font-size:calc(11px * var(--font-scale))"></div>' +
        '<div style="display:flex;align-items:flex-end">' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('tde.addCatalogItem') + '>' + t('+ 添加') + '</button>' +
        '</div>' +
      '</div>' +
    '</div>';

  showModal(t('原料目录管理'), body,
    '<button class="btn btn-primary" ' + gwAction('tde.catalogMgrDone') + '>' + t('完成') + '</button>',
    false
  );
}

window._addCatalogItem = async function() {
  var code = ((document.getElementById('catNewCode') || {}).value || '').trim();
  var name = ((document.getElementById('catNewName') || {}).value || '').trim();
  var category = ((document.getElementById('catNewCategory') || {}).value || '').trim() || null;
  if (!code || !name) { showToast(t('编码和名称不能为空'), 'error'); return; }
  try {
    await window.api.process.createRawMaterialCatalog({ material_code: code, material_name: name, material_category: category });
    showToast(t('原料已添加'), 'success');
    var catalog = await window.api.process.listRawMaterialCatalog(false);
    _renderCatalogManagerModal(catalog);
  } catch (e) { showToast(t('添加失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

window._toggleCatalogItem = async function(id, active) {
  try {
    await window.api.process.updateRawMaterialCatalog(id, { is_active: active === 1 ? 1 : 0 });
    var catalog = await window.api.process.listRawMaterialCatalog(false);
    _renderCatalogManagerModal(catalog);
  } catch (e) { showToast(t('操作失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

window._deleteCatalogItem = function(id, name) {
  showModal(window.t('确认删除原料'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认从目录中删除 ') + '<b>' + escapeHtml(name) + '</b>？<br>' +
    '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('已关联到任务的原料数据不受影响。') + '</span></div>',
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('tde.confirmDeleteCatalogItem', id) + '>' + t('确认删除') + '</button>'
  );
};

window._doDeleteCatalogItem = async function(id) {
  try {
    await window.api.process.deleteRawMaterialCatalog(id);
    showToast(t('已删除'), 'success');
    var catalog = await window.api.process.listRawMaterialCatalog(false);
    _renderCatalogManagerModal(catalog);
  } catch (e) { showToast(t('删除失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

// 同一格只在原编辑会话内串行；换账号、换任务或重建表格不能代发旧队列。
var _tdeInputWriteState = null;
// 跨到任务列表时只保留未结算计数，不复制输入，不触发写入。重开任务从库中核对。
var _tdeOutstandingByTask = new Map();
var _tdePendingBackfill = new Set();
var _tdePendingTemplate = new Set();
window.taskEditorAnalysisRevision = function(taskId) {
  var state = _tdeInputWriteState;
  return state && state.taskId === taskId && state.sameActor() ? state.revision : null;
};
window.taskEditorAllowsAnalysis = function(taskId) {
  if (_tdeOutstandingByTask.has(taskId) || _tdePendingBackfill.has(taskId) || _tdePendingTemplate.has(taskId)) return false;
  var state = _tdeInputWriteState;
  if (!state || state.taskId !== taskId || !state.sameActor()) return true;
  return !state.pending.size && !state.invalid.size && !state.failed.size && !state.refreshNeeded;
};
function _tdeWritesForTask(taskId) {
  var root = document.getElementById('editorScrollContainer');
  if (!_tdeInputWriteState || _tdeInputWriteState.root !== root) {
    var user = currentUserInfo, userId = user && user.id;
    function sameActor() {
      return !!user && user === currentUserInfo && user.id === userId && Number.isSafeInteger(userId) && userId > 0;
    }
    function sameSession() {
      return sameActor() && currentPage === 'page-task-data-editor' && taskId === currentEditTaskId;
    }
    var state = {
      taskId: taskId, root: root, revision: 0, sameActor: sameActor, sameSession: sameSession,
      pending: new Map(), failed: new Set(), invalid: new Set(), refreshNeeded: false,
      current: function() {
        return state === _tdeInputWriteState && sameSession() && !!root &&
          document.getElementById('editorScrollContainer') === root && root.dataset.taskInputsLocked !== '1';
      }
    };
    _tdeInputWriteState = state;
  }
  return _tdeInputWriteState;
}

function _tdeQueueInputWrite(key, update) {
  var taskId = currentEditTaskId;
  var state = _tdeWritesForTask(taskId);
  if (!taskId || !state.current()) return Promise.resolve(false);
  state.revision++;
  _tdeOutstandingByTask.set(taskId, (_tdeOutstandingByTask.get(taskId) || 0) + 1);
  async function send() {
    if (!state.current() || state.refreshNeeded) { state.failed.add(key); return false; }
    try {
      var result = await update();
      // 四个更新通道成功均返回裸 true，不接受结构不明的包装。
      if (result !== true) throw result;
      state.failed.delete(key);
      if (!state.current()) return false;
      return true;
    } catch (e) {
      state.failed.add(key);
      if (!state.current()) return false;
      showToast(t('当前输入未保存：') + gwApiErr(e, t('未知错误')), 'error');
      var code = e && e.errorCode;
      if (code === 'TASK_INPUTS_FROZEN' || code === 'STATE_CONFLICT') state.refreshNeeded = true;
      else {
        try {
          var detail = await window.api.task.getDetail(taskId);
          if (detail && detail.task && _tdeTaskInputsLocked(detail.task)) state.refreshNeeded = true;
        } catch (_ignored) { /* 普通保存错误保留未提交的输入。 */ }
      }
      return false;
    }
  }
  // leave_ 在换页前触发 blur。首个请求同步发出，后续等待上一格真实回执。
  var previous = state.pending.get(key);
  var next = previous ? previous.then(send) : send();
  state.pending.set(key, next);
  next.then(async function() {
    var count = _tdeOutstandingByTask.get(taskId) - 1;
    if (count) _tdeOutstandingByTask.set(taskId, count);
    else _tdeOutstandingByTask.delete(taskId);
    if (state.pending.get(key) === next) state.pending.delete(key);
    if (!state.refreshNeeded && !state.pending.size && state.current()) scheduleStepperRefresh(taskId);
    if (state.refreshNeeded && state.pending.size === 0 && state.current()) {
      try { await renderTaskDataEditor(state.current); }
      catch (err) { if (state.current()) showToast(t('加载失败: ') + gwApiErr(err, t('未知错误')), 'error'); }
    }
  });
  return next;
}

async function _tdeFlushInputWrites(taskId) {
  if (!taskId || currentEditTaskId !== taskId) return false;
  var state = _tdeWritesForTask(taskId);
  if (!state.current()) return false;
  var focused = document.activeElement;
  if (focused && state.root.contains(focused) && (focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA')) focused.blur();
  var revision = state.revision;
  function current() { return state.current() && revision === state.revision && !state.refreshNeeded; }
  while (state.pending.size > 0 && current()) await Promise.all(Array.from(state.pending.values()));
  if (!current()) return false;
  if (state.failed.size > 0 || state.invalid.size > 0) {
    showToast(t('有输入未保存，请检查提示并重新录入。'), 'warning');
    return false;
  }
  return { current: current, sameSession: state.sameSession };
}

// 数值输入、粘贴及回填共用严格语法：允许小数点/科学记数，不猜千分号或逗号小数。
function _tdeParseNumeric(raw) {
  var text = raw == null ? '' : String(raw).trim();
  if (text === '') return null;
  text = text.replace(/[０-９]/g, function(ch) { return String(ch.charCodeAt(0) - 0xff10); })
    .replace(/[－−]/g, '-').replace(/＋/g, '+').replace(/[。．]/g, '.');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return Number.NaN;
  var value = Number(text);
  // 过小的非零数下溢不能冒作真实零；指数位里的数字不属于尾数。
  if (value === 0 && /[1-9]/.test(text.split(/[eE]/)[0])) return Number.NaN;
  return Number.isFinite(value) ? value : Number.NaN;
}

function _tdeQueueNumericWrite(key, raw, update) {
  var taskId = currentEditTaskId;
  var root = document.getElementById('editorScrollContainer');
  if (!taskId || (root && root.dataset.taskInputsLocked === '1')) return Promise.resolve(false);
  var value = _tdeParseNumeric(raw);
  var state = _tdeWritesForTask(taskId);
  if (Number.isNaN(value)) {
    // 即使前一次合法请求较晚结算，也不能让当前无效输入变成「已保存」。
    state.invalid.add(key);
    state.revision++;
    scheduleStepperRefresh(taskId);
    showToast(t('请输入有效数字，使用小数点，不要使用千分隔符。'), 'warning');
    return Promise.resolve(false);
  }
  state.invalid.delete(key);
  return _tdeQueueInputWrite(key, function() { return update(value); });
}

window.updateMetricValue = function(id, val) {
  var numVal = _tdeParseNumeric(val);
  // 原料允许文字化验结果；不能把类似「1,5」的文字截成数值 1。
  var payload = numVal !== null && Number.isFinite(numVal)
    ? { value_number: numVal, value_text: null }
    : { value_number: null, value_text: val || null };
  return _tdeQueueInputWrite('raw-' + id, function() { return window.api.process.updateRawMaterialMetricValue(id, payload); });
};

window.updateMetricNumeric = function(id, field, val) {
  return _tdeQueueNumericWrite('metric-' + id + '-' + field, val, function(value) {
    return window.api.process.updateMetricValue(id, { [field + '_value']: value });
  });
};

window.updateMetricExternalSend = function(id, checked) {
  return _tdeQueueInputWrite('metric-send-' + id, function() {
    return window.api.process.updateMetricValue(id, { is_external_send: checked ? 1 : 0 });
  });
};

window.updateTemporalMetric = function(id, field, val) {
  var key = 'temporal-' + id + '-' + field;
  if (field === 'operator_trend_tag') return _tdeQueueInputWrite(key, function() {
    return window.api.process.updateMetricValue(id, { operator_trend_tag: val === '' ? null : val });
  });
  if (field === 'sample_interval_mins') {
    // 与原输入控件的整数区间一致；这不是允许小数分钟的历史库回填间隔。
    var taskId = currentEditTaskId;
    var root = document.getElementById('editorScrollContainer');
    if (!taskId || (root && root.dataset.taskInputsLocked === '1')) return Promise.resolve(false);
    var minutes = _tdeParseNumeric(val);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      var state = _tdeWritesForTask(taskId);
      state.invalid.add(key);
      state.revision++;
      scheduleStepperRefresh(taskId);
      showToast(t('采样间隔须为 1 至 1440 之间的整数（分钟）。'), 'warning');
      return Promise.resolve(false);
    }
  }
  return _tdeQueueNumericWrite(key, val, function(value) {
    return window.api.process.updateMetricValue(id, { [field]: value });
  });
};

/** 展开/收起时序历史子行 */
window.toggleTemporalRow = function(id) {
  var row = document.getElementById('temporalRow_' + id);
  if (!row) return;
  row.style.display = row.style.display === 'none' ? '' : 'none';
};

// ── P0-B1：从历史库（数据导入中心）回填 T-2/T-1/T₀ ──────────────────────────

window.showHistorianBackfillModal = function() {
  if (!currentEditTaskId) return;
  var state = _tdeWritesForTask(currentEditTaskId);
  if (!state.current()) return;
  // 默认锚点 = 当前本地时刻（datetime-local 格式）
  var now = new Date();
  var p = function(n) { return String(n).padStart(2, '0'); };
  var nowLocal = now.getFullYear() + '-' + p(now.getMonth() + 1) + '-' + p(now.getDate()) + 'T' + p(now.getHours()) + ':' + p(now.getMinutes());
  showModal(
    t('从历史库取时序'),
    '<div style="display:flex;flex-direction:column;gap:10px">' +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
        t('按锚点时刻 T₀ 与间隔从历史库最近邻取值（容差 ±15 分钟）：工艺参数填入 T₀ / T-1 / T-2 三列，实际值为空时补 T₀；原料、中间产物、产品指标的空格补 T₀ 值，已有的数不覆盖。查不到的字段留空。历史库数据来自「数据导入中心」。') +
      '</div>' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + t('锚点时刻 T₀') + '</label>' +
        '<input id="histBackfillT0" type="datetime-local" class="gw-input mono" value="' + nowLocal + '" style="width:200px"></div>' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + t('采样间隔（分钟）') + '</label>' +
        '<input id="histBackfillInterval" class="gw-input mono" value="120" style="width:100px" data-tde-focussel="1"></div>' +
    '</div>',
    '<button class="gw-btn" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="gw-btn primary" ' + gwAction('tde.doHistorianBackfill') + '>' + t('回填') + '</button>'
  );
  var anchor = document.getElementById('histBackfillT0');
  if (anchor) anchor._backfillOwner = state;
};

window.doHistorianBackfill = async function() {
  var taskId = currentEditTaskId;
  var anchor = document.getElementById('histBackfillT0');
  var state = anchor && anchor._backfillOwner;
  if (!taskId || !state || !state.current() || state.taskId !== taskId) return false;
  var t0 = anchor.value;
  var interval = _tdeParseNumeric((document.getElementById('histBackfillInterval') || {}).value);
  if (!t0) { showToast(t('请选择锚点时刻'), 'error'); return false; }
  if (!Number.isFinite(interval) || interval <= 0 || interval > 7 * 24 * 60) {
    showToast(t('请输入大于 0 且不超过 10080 的采样间隔（分钟）。'), 'warning');
    return false;
  }
  if (!window.taskEditorAllowsAnalysis(taskId)) {
    showToast(t('有输入未保存，请检查提示并重新录入。'), 'warning'); return false;
  }
  anchor._backfillOwner = null;
  closeModal();
  var revision = ++state.revision;
  function current() { return state.current() && state.revision === revision; }
  function count(n) { return Number.isSafeInteger(n) && n >= 0; }
  function unknown() {
    state.failed.add('historian-backfill');
    if (state.current()) showToast(t('回填结果未核实，请刷新并检查已写入的值。'), 'warning');
    return false;
  }
  _tdePendingBackfill.add(taskId);
  try {
    // 服务端统一取样、写值、记录来源。行数不等于互异字段数，更不代表证据获准。
    var r = await window.api.process.backfillFromHistorian({ task_id: taskId, t0: t0 + ':00', interval_mins: interval });
    if (!current()) return unknown();
    if (r && r.ok === false) { showToast(gwApiErr(r, t('历史库查询失败')), 'error'); return false; }
    var res = r && r.ok === true && !r.errorCode && r.data;
    if (!res || !count(res.filled) || !count(res.no_data) ||
        !Array.isArray(res.filled_codes) || res.filled_codes.length !== res.filled ||
        !Array.isArray(res.no_data_codes) || res.no_data_codes.length !== res.no_data) return unknown();
    if (!res.filled) {
      if (res.lineage_recorded !== 0 || res.unlinked_cells !== 0) return unknown();
      showToast(res.no_data ? t('本次未写入，{m} 行无匹配样本。', {m:res.no_data}) :
        t('没有需要回填的空格，本次未写入。'), 'info');
      return false;
    }
    var snapshots = res.evidence_snapshots;
    var issue = !count(res.lineage_recorded) || res.lineage_recorded < res.filled ||
      res.unlinked_cells !== 0 || !snapshots || snapshots.excluded_cells !== 0 ||
      !Array.isArray(snapshots.failures) || snapshots.failures.length !== 0 ||
      !Array.isArray(snapshots.published) || !snapshots.published.length ||
      !snapshots.published.every(function(item) {
        return item && typeof item.snapshot_id === 'string' && item.snapshot_id.trim() &&
          count(item.import_batch_id) && item.import_batch_id > 0 && count(item.fact_count) && item.fact_count > 0;
      });
    var message = t('已回填 {n} 行，另有 {m} 行无匹配样本。', {n:res.filled,m:res.no_data});
    if (issue) message += ' ' + t('部分来源或证据快照未核实。');
    if (!Number.isInteger(interval)) message += ' ' + t('工艺时序按所填间隔取样，但任务格的分钟数会取整。');
    var refreshed = await renderTaskDataEditor(current);
    if (!state.sameSession()) return false;
    if (!refreshed) {
      state.failed.add('historian-backfill');
      showToast(t('回填值已写入，页面未刷新，请核对。'), 'warning'); return false;
    }
    showToast(message, issue || res.no_data || !Number.isInteger(interval) ? 'warning' : 'success');
    return true;
  } catch (_e) { return unknown(); }
  finally { _tdePendingBackfill.delete(taskId); }
};

window.updateRawMaterialMetricExternalSend = function(id, checked) {
  return _tdeQueueInputWrite('raw-send-' + id, function() {
    return window.api.process.updateRawMaterialMetricValue(id, { is_external_send: checked ? 1 : 0 });
  });
};

window.checkInputRange = function(input) {
  var box = input.closest ? input.closest('.value-unit-box') : null;
  var val = _tdeParseNumeric(input.value);
  var empty = val === null;
  var invalid = Number.isNaN(val);
  var minAttr = input.getAttribute('data-min');
  var maxAttr = input.getAttribute('data-max');
  var outOfRange = !empty && !invalid && (
    (minAttr !== null && minAttr !== '' && val < parseFloat(minAttr)) ||
    (maxAttr !== null && maxAttr !== '' && val > parseFloat(maxAttr))
  );
  // 旧类（联动行背景/极值文字），保留以不破坏既有双通道
  input.classList.toggle('input-out-of-range', outOfRange);
  // 红绿校验态：空=中性 / 有效=绿 / 越界=红（输入框 + 合体盒子同步）
  input.classList.remove('vu-valid', 'vu-invalid');
  if (box) box.classList.remove('vu-valid', 'vu-invalid');
  if (!empty) {
    var cls = outOfRange || invalid ? 'vu-invalid' : 'vu-valid';
    input.classList.add(cls);
    if (box) box.classList.add(cls);
  }
  // P0 越界双通道：联动行背景 + 极值文字
  if (outOfRange) {
    var row = input.closest('tr');
    if (row) row.classList.add('metric-row-out-of-range');
    var rid = input.getAttribute('data-rid');
    if (rid) {
      var rangeSpan = document.getElementById('range_' + rid);
      if (rangeSpan) rangeSpan.classList.add('range-hint-danger');
    }
  } else {
    _clearRangeHighlight(input);
  }
  _updateRowRangeMsg(input.closest ? (input.closest('tr') || input.closest('.metric-field-card')) : null);
};

// 装置网格越界行下方提示句：取本行第一个越界输入的范围 + 单位拼成文案；无越界则隐藏。
// 首次渲染/重渲后，对所有数值输入跑一遍校验着色，使已填值立刻显示绿/红边框
function _initEditorValidation() {
  var inputs = document.querySelectorAll('.value-unit-box input, .grid-input');
  inputs.forEach(function(inp) {
    if (inp && inp.value !== '') {
      try { window.checkInputRange(inp); } catch (e) { /* 忽略非关键回退异常 */ }
    }
  });
}

function _updateRowRangeMsg(container) {
  if (!container) return;
  // 装置区已改字段卡：容器可能是表格行(metricRow_)或字段卡(.metric-field-card)，两种都支持。
  var msgEl = null, unit = '';
  if (container.classList && container.classList.contains('metric-field-card')) {
    msgEl = container.querySelector('.mfc-range-msg');
    unit = container.getAttribute('data-unit') || '';
  } else if (container.id && container.id.indexOf('metricRow_') === 0) {
    msgEl = document.getElementById('rangeMsgRow_' + container.id.slice('metricRow_'.length));
    var unitEl = container.querySelector('.metric-unit-cell');
    unit = unitEl ? unitEl.textContent.trim() : '';
  }
  if (!msgEl) return;
  var bad = container.querySelector('.grid-input.input-out-of-range');
  if (!bad) { msgEl.style.display = 'none'; return; }
  var minA = bad.getAttribute('data-min');
  var maxA = bad.getAttribute('data-max');
  var lo = (minA !== null && minA !== '') ? minA : '';
  var hi = (maxA !== null && maxA !== '') ? maxA : '';
  var msg = t('超出正常区间 ') + lo + '–' + hi + (unit ? ' ' + unit : '');
  var maxN = parseFloat(maxA);
  var val = parseFloat(bad.value);
  if (!isNaN(maxN) && maxN > 0 && !isNaN(val) && val >= maxN * 5) msg += t('，是否漏点小数？');
  var span = msgEl.querySelector('.mrm-text');
  if (span) span.textContent = msg;
  msgEl.style.display = '';
}

function _clearRangeHighlight(input) {
  var row = input.closest('tr');
  if (row) {
    // 只有该行所有输入框都不越界时才移除行背景
    var anyOut = Array.from(row.querySelectorAll('.grid-input')).some(function(inp) {
      return inp.classList.contains('input-out-of-range');
    });
    if (!anyOut) row.classList.remove('metric-row-out-of-range');
  }
  var rid = input.getAttribute('data-rid');
  if (rid) {
    var rangeSpan = document.getElementById('range_' + rid);
    if (rangeSpan) rangeSpan.classList.remove('range-hint-danger');
  }
}

/**
 * P0 四向键盘漫游（Enter/↓ 向下，↑ 向上，跨 Section 穿透）
 * data-col 相同的所有 .grid-input 在全页面范围内构成同列导航链。
 */
// 列顺序定义：同一行内 Enter/→ 按此顺序向右跳转
var _GRID_COL_ORDER = ['setpoint', 'actual', 'average', 'stage-current', 'stage-target', 'prod-current', 'prod-target'];

// ── P0-B4 矩形粘贴 ─────────────────────────────────────────────────────────────
// Excel 框选复制 → 粘贴进 .grid-input，锚点输入框为左上角
// 调用方：renderTaskDataEditor 在 editorScrollContainer 上注册委托监听

var _GRID_PASTE_COLUMNS = [
  ['setpoint', 'actual', 'average'],
  ['stage-current', 'stage-target'],
  ['prod-current', 'prod-target'],
];

// 输入框是否真实可见（未被 pane 单区聚焦或 display:none 隐藏）；键盘漫游据此跳过隐藏框
function _isEditorInputVisible(el) {
  return !!(el && el.offsetParent !== null);
}

function _tdePlanGridPaste(anchor, grid) {
  var scope = anchor.closest('.metric-grid');
  var card = anchor.closest('.metric-field-card');
  var col = anchor.getAttribute('data-col');
  var columns = _GRID_PASTE_COLUMNS.find(function(items) { return items.indexOf(col) !== -1; });
  if (!scope || !card || !columns) return null;
  var cards = Array.from(scope.querySelectorAll('.metric-field-card'));
  var rowIndex = cards.indexOf(card);
  var colIndex = columns.indexOf(col);
  if (rowIndex < 0) return null;
  var writes = [], overwrite = 0;
  for (var dr = 0; dr < grid.length; dr++) {
    for (var dc = 0; dc < grid[dr].length; dc++) {
      var value = _tdeParseNumeric(grid[dr][dc]);
      if (value === null) continue;  // 空单元格占位，不写入、不清空目的值。
      if (Number.isNaN(value)) return { invalid: true };
      var dstCard = cards[rowIndex + dr];
      var dstCol = columns[colIndex + dc];
      var input = dstCard && dstCol ? dstCard.querySelector('.grid-input[data-col="' + dstCol + '"]') : null;
      // 取一组内的真实目标卡片；隐藏行不前移、不跨设备区/工段或数值类别。
      if (!_isEditorInputVisible(input) || input.readOnly || input.disabled) return null;
      if (_tdeParseNumeric(input.value) === value) continue;
      if (input.value.trim() !== '') overwrite++;
      writes.push({ input: input, before: input.value, value: value });
    }
  }
  return { writes: writes, overwrite: overwrite };
}

async function _tdeApplyGridPaste(anchor, grid, planned, taskId, root, state, revision) {
  if (!state.current() || state.revision !== revision) return false;
  var now = _tdePlanGridPaste(anchor, grid);
  if (currentEditTaskId !== taskId || document.getElementById('editorScrollContainer') !== root ||
      root.dataset.taskInputsLocked === '1' || !now || now.invalid || now.writes.length !== planned.writes.length ||
      now.writes.some(function(w, i) { return w.input !== planned.writes[i].input || w.before !== planned.writes[i].before; })) {
    showToast(t('粘贴位置或任务状态已改变，请重新选择起始格。'), 'warning');
    return false;
  }
  var writes = now.writes.map(function(w) {
    w.input.value = String(w.value);
    w.input.dispatchEvent(new Event('input', { bubbles: true }));
    return _tdeGridChange({ target: w.input });
  });
  var revisionAfterDispatch = state.revision;
  var receipts = await Promise.all(writes);
  if (!state.current() || state.revision !== revisionAfterDispatch) return false;
  var saved = receipts.filter(function(result) { return result === true; }).length;
  if (currentEditTaskId === taskId && document.getElementById('editorScrollContainer') === root) {
    if (saved === now.writes.length) showToast(t('已粘贴并保存 {n} 个值。', { n: saved }), 'success');
    else showToast(t('粘贴写入未全部完成：已保存 {n} 个，未保存 {m} 个。', { n: saved, m: now.writes.length - saved }), 'warning');
  }
  return saved === now.writes.length;
}

window._editorPasteHandler = function(e) {
  var anchor = e.target;
  if (!anchor || anchor.readOnly || anchor.disabled || !anchor.classList || !anchor.classList.contains('grid-input')) return;
  var clipboard = e.clipboardData || window.clipboardData;
  var clipText = clipboard && clipboard.getData('text/plain');
  if (!clipText || !/[\t\r\n]/.test(clipText)) return; // 单格由手工输入语法处理。
  e.preventDefault();
  var taskId = currentEditTaskId;
  var root = document.getElementById('editorScrollContainer');
  if (!taskId || !root || root.dataset.taskInputsLocked === '1' || !root.contains(anchor)) return;

  var rows = clipText.replace(/\r\n?/g, '\n').split('\n');
  while (rows.length > 0 && rows[rows.length - 1].trim() === '') rows.pop();
  var grid = rows.map(function(row) { return row.split('\t'); });
  var planned = _tdePlanGridPaste(anchor, grid);
  if (!planned) {
    showToast(t('粘贴范围包含隐藏或不可编辑的单元格，或超出当前数据区。本次没有写入。'), 'warning');
    return false;
  }
  if (planned.invalid) {
    showToast(t('粘贴内容含无效数字，请检查小数点与分隔符。本次没有写入。'), 'warning');
    return false;
  }
  if (planned.writes.length === 0) return;
  var state = _tdeWritesForTask(taskId);
  if (!state.current()) return false;
  var revision = state.revision;
  var apply = function() { return _tdeApplyGridPaste(anchor, grid, planned, taskId, root, state, revision); };
  if (planned.overwrite > 0 || planned.writes.length > 10) {
    showConfirmModal(t('将写入 {n} 个数值，其中覆盖 {m} 个已有值。是否继续？', {
      n: planned.writes.length, m: planned.overwrite,
    }), apply);
    return;
  }
  return apply();
};

window.gridKeyNav = function(e, input) {
  var key = e.key;
  if (key !== 'Enter' && key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'ArrowRight' && key !== 'ArrowLeft') return;
  e.preventDefault();

  var col = input.getAttribute('data-col');
  var rid = input.getAttribute('data-rid');
  if (!col) return;

  // 仅在「可见」输入框间漫游——单区聚焦下其余 pane 被隐藏（offsetParent 为 null），
  // 不过滤会把焦点送进看不见的格子。
  function visCol(c) {
    return Array.from(document.querySelectorAll('.grid-input[data-col="' + c + '"]')).filter(_isEditorInputVisible);
  }
  function sameRowVis(c) {
    if (!rid) return null;
    var el = document.querySelector('.grid-input[data-col="' + c + '"][data-rid="' + rid + '"]');
    return (el && _isEditorInputVisible(el)) ? el : null;
  }

  var target = null;

  if (key === 'Enter' || key === 'ArrowRight') {
    var colIdx = _GRID_COL_ORDER.indexOf(col);
    if (colIdx >= 0 && colIdx < _GRID_COL_ORDER.length - 1) {
      var nextCol = _GRID_COL_ORDER[colIdx + 1];
      target = sameRowVis(nextCol);
      if (!target) { var vc = visCol(nextCol); target = vc[0] || null; }
    }
    // 已是最后一列：跳到下一行起点（按当前列可见序列对齐到 setpoint 列）
    if (!target) {
      var colVis = visCol(col);
      var rowIdx = colVis.indexOf(input);
      var firstVis = visCol('setpoint');
      if (rowIdx >= 0 && rowIdx + 1 < firstVis.length) target = firstVis[rowIdx + 1] || null;
    }
  } else if (key === 'ArrowLeft') {
    var colIdx2 = _GRID_COL_ORDER.indexOf(col);
    if (colIdx2 > 0) {
      var prevCol = _GRID_COL_ORDER[colIdx2 - 1];
      target = sameRowVis(prevCol);
      if (!target) { var vp = visCol(prevCol); target = vp[0] || null; }
    }
  } else if (key === 'ArrowDown') {
    var allDown = visCol(col);
    var idxDown = allDown.indexOf(input);
    target = allDown[idxDown + 1] || null;
  } else if (key === 'ArrowUp') {
    var allUp = visCol(col);
    var idxUp = allUp.indexOf(input);
    target = idxUp > 0 ? allUp[idxUp - 1] : null;
  }

  if (target) target.focus();
};

// ── P2.1 偏差染色（三档渐进式，非阻断）───────────────────────────────────────
// 偏差 5~15% → 极淡琥珀；15~30% → 琥珀；>30% → 橙红
// 调用时机：设定值或实际值的 oninput
function checkDeviation(input) {
  var rid = input.getAttribute('data-rid');
  if (!rid) return;
  var spInput  = document.querySelector('.grid-input[data-col="setpoint"][data-rid="' + rid + '"]');
  var actInput = document.querySelector('.grid-input[data-col="actual"][data-rid="' + rid + '"]');
  if (!spInput || !actInput) return;

  var spVal  = _tdeParseNumeric(spInput.value);
  var actVal = _tdeParseNumeric(actInput.value);
  // 装置区已改字段卡：偏差染色/同步按钮容器在卡内为 .dmc-field-actual（旧表格为 td）
  var actTd  = actInput.closest('td') || actInput.closest('.dmc-field-actual');
  if (!actTd) return;

  // 清除旧染色
  actTd.classList.remove('metric-deviation-low', 'metric-deviation-med', 'metric-deviation-high');

  // P2 同步按钮：有设定值无实际值时显示
  var syncBtn = actTd.querySelector('.metric-sync-btn');
  if (syncBtn) {
    var showSync = (!actInput.readOnly && !actInput.disabled && Number.isFinite(spVal) && actVal === null);
    syncBtn.style.display = showSync ? 'inline-flex' : 'none';
  }

  // 只有两者均为有效数字时才计算偏差
  if (!Number.isFinite(spVal) || !Number.isFinite(actVal) || spVal === 0) return;
  var deviationPct = Math.abs((actVal - spVal) / spVal) * 100;

  if      (deviationPct >= 30) actTd.classList.add('metric-deviation-high');
  else if (deviationPct >= 15) actTd.classList.add('metric-deviation-med');
  else if (deviationPct >=  5) actTd.classList.add('metric-deviation-low');
}

// ── P2.2 设定值→实际值快速同步 ──────────────────────────────────────────────
window.syncSetpointToActual = function(rid) {
  var spInput  = document.querySelector('.grid-input[data-col="setpoint"][data-rid="' + rid + '"]');
  var actInput = document.querySelector('.grid-input[data-col="actual"][data-rid="' + rid + '"]');
  if (!spInput || !actInput || actInput.readOnly || actInput.disabled) return;
  if (!Number.isFinite(_tdeParseNumeric(spInput.value))) return;
  actInput.value = spInput.value;
  // 触发 change 使数据保存
  actInput.dispatchEvent(new Event('change', { bubbles: true }));
  // 立即做范围检查和偏差检查（偏差为0，会清除同步按钮）
  checkInputRange(actInput);
  checkDeviation(actInput);
};

// ── P2.3 时序模式全局开关 ────────────────────────────────────────────────────
var _temporalModeActive = false;
window.toggleTemporalMode = function() {
  _temporalModeActive = !_temporalModeActive;
  var btn = document.getElementById('temporalModeBtn');
  if (btn) btn.classList.toggle('active', _temporalModeActive);
  // 展开/收起所有时序子行
  document.querySelectorAll('[id^="temporalRow_"]').forEach(function(row) {
    row.style.display = _temporalModeActive ? '' : 'none';
  });
};

// ── P2.4 只看未填项过滤 ──────────────────────────────────────────────────────
var _emptyFilterActive = false;
window.toggleEmptyFilter = function() {
  _emptyFilterActive = !_emptyFilterActive;
  var btn = document.getElementById('emptyFilterBtn');
  if (btn) btn.classList.toggle('active', _emptyFilterActive);
  // 在 editorDataCard 上切换 CSS 过滤类（CSS 规则隐藏已填行）
  var card = document.getElementById('editorDataCard');
  if (card) card.classList.toggle('editor-filter-empty', _emptyFilterActive);
  if (btn) btn.innerHTML = _emptyFilterActive ? (icon('search', { size: 13 }) + ' ' + t('显示全部')) : (icon('search', { size: 13 }) + ' ' + t('只看未填'));
};

window.updateResultNumeric = function(id, field, val) {
  var key = field === 'current' ? 'current_value_number' : 'target_value_number';
  return _tdeQueueNumericWrite('stage-' + id + '-' + field, val, function(value) {
    return window.api.process.updateStageResultValue(id, { [key]: value });
  });
};

window.updateProductNumeric = function(id, field, val) {
  var key = field === 'current' ? 'current_value_number' : 'target_value_number';
  return _tdeQueueNumericWrite('product-' + id + '-' + field, val, function(value) {
    return window.api.process.updateProductMetricValue(id, { [key]: value });
  });
};

// ── 模板导出 ─────────────────────────────────────────────────────────────────
window.exportTaskDataTemplate = async function(taskId) {
  var btn = (typeof event !== 'undefined' && event) ? event.currentTarget : null;
  // #31：导出前检查是否已从工艺图谱导入结构（未导入则禁止导出，防止导出空/不准模板）。
  // 服务端亦有硬守卫，此处仅为更友好的前端拦截与引导。
  try {
    var detail = await window.api.task.getDetail(taskId);
    var hasImported = detail && (
      (detail.device_areas || []).length > 0 ||
      (detail.raw_materials || []).length > 0 ||
      (detail.process_metric_values || []).length > 0 ||
      (detail.stage_result_values || []).length > 0 ||
      (detail.product_result_values || []).length > 0
    );
    if (!hasImported) {
      showToast(t('任务尚未从工艺图谱导入数据，无法导出模板。请先从图谱导入。'), 'warning');
      openImportDrawer();
      return;
    }
  } catch (_e) {
    // 检查失败时不再放行——交由服务端硬守卫兜底，避免空模板被导出
    showToast(t('无法校验任务数据，请稍后重试'), 'warning');
    return;
  }

  if (btn) { btn.disabled = true; btn.textContent = t('导出中…'); }
  try {
    var res = await window.api.template.exportTaskData(taskId);
    if (res.ok) {
      showToast(t('模板已导出（当前任务图谱数据）：') + res.filePath, 'success');
    } else if (!res.canceled) {
      showToast(t('导出失败：') + gwApiErr(res, t('未知错误')), 'error');
    }
  } catch (e) {
    showToast(t('导出异常：') + gwApiErr(e, t('未知错误')), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('upload', { size: 14 }); }
  }
};

// ── 模板导入 ─────────────────────────────────────────────────────────────────
window.importTaskDataTemplate = async function(taskId) {
  if (taskId !== currentEditTaskId || !Number.isSafeInteger(taskId) || taskId <= 0) return false;
  var state = _tdeWritesForTask(taskId);
  if (!state.current() || state.checkingTemplate) return false;
  if (!window.taskEditorAllowsAnalysis(taskId)) {
    showToast(t('有输入未保存，请检查提示并重新录入。'), 'warning'); return false;
  }
  var ticket = {}, revision = state.revision, dialog = document.getElementById('globalModal');
  state.templateTicket = ticket;
  function current() {
    return state.current() && state.templateTicket === ticket && state.revision === revision;
  }
  var detail;
  state.checkingTemplate = true;
  try { detail = await window.api.task.getDetail(taskId); }
  catch (_e) { detail = null; }
  finally { state.checkingTemplate = false; }
  if (!current() || document.getElementById('globalModal') !== dialog) return false;
  var task = detail && detail.task;
  if (!task || task.id !== taskId || _tdeTaskInputsLocked(task) || task.task_type === 'scale_up_deduction' ||
      !Array.isArray(detail.device_areas) || !Array.isArray(detail.raw_materials)) {
    showToast(t('无法校验任务数据，请稍后重试'), 'warning'); return false;
  }
  if (!detail.device_areas.length && !detail.raw_materials.length) {
    showToast(t('请先从工艺图谱导入装置结构，再导入模板数据'), 'warning');
    openImportDrawer(); return false;
  }

  // 与本机核对无关：这是会覆盖任务数据的正式模板入口，每次只接受一次明确确认。
  var consumed = false;
  showConfirmModal(t('导入模板将用 Excel 中的值覆盖当前任务数据，是否继续？'), async function() {
    if (consumed) return false;
    consumed = true;
    if (!current() || !window.taskEditorAllowsAnalysis(taskId)) {
      if (state.current()) showToast(t('状态已变更，请刷新任务后查看。'), 'warning');
      return false;
    }
    revision = ++state.revision;
    _tdePendingTemplate.add(taskId);
    var btn = document.getElementById('tdeImportTplBtn-' + taskId), previous = btn && btn.innerHTML;
    function unknown() {
      state.failed.add('template-import');
      if (state.current()) showToast(t('模板导入结果未核实，请刷新并核对任务数据。'), 'warning');
      return false;
    }
    try {
      if (btn) { btn.disabled = true; btn.textContent = t('导入中…'); }
      var res = await window.api.template.importTaskData(taskId);
      if (res && res.canceled === true && res.ok == null) return false;
      if (res && res.ok === false) {
        if (current()) showToast(t('导入失败：') + gwApiErr(res, t('未知错误')), 'error');
        return false;
      }
      if (!current() || !res || res.ok !== true || res.canceled || res.errorCode ||
          typeof res.summary !== 'string' || !res.summary.trim()) return unknown();
      if (res.evidence_status === null && res.evidence_snapshot_id === null) {
        showToast(t('模板没有可导入的数值，本次未写入。'), 'info'); return false;
      }
      if (res.evidence_status !== 'BLOCKED' || typeof res.evidence_snapshot_id !== 'string' ||
          !res.evidence_snapshot_id.trim()) return unknown();
      var refreshed = await renderTaskDataEditor(current);
      if (!state.sameSession()) return false;
      if (!refreshed) return unknown();
      showToast(t('导入成功：') + res.summary, 'success');
      return true;
    } catch (_e) { return unknown(); }
    finally {
      _tdePendingTemplate.delete(taskId);
      if (btn && state.current()) { btn.disabled = false; btn.innerHTML = previous; }
    }
  }, false);
};

// P6-9：只比较装置实际观察，不拿设定/目标/均值代替实测。
var _pendingSanity = null;
var _sanityEpoch = 0;
var _sanitySequence = 0;

function _sanityCancel(input) {
  if (!_pendingSanity || (input && _pendingSanity.input !== input)) return;
  _pendingSanity = null;
  if (document.querySelector('#globalModal[open] [data-tde-sanity]')) closeModal();
}
function _sanityReset() {
  _sanityEpoch++;
  _sanityCancel();
  var root = document.getElementById('editorScrollContainer');
  if (root && root.querySelectorAll) root.querySelectorAll('.tde-sanity-status').forEach(function(status) {
    status.textContent = ''; status.hidden = true;
  });
}
function _sanityEdit(input) {
  input._sanityRequest = null;
  input._sanityKept = null;
  _sanityCancel(input);
  _sanityStatus(input, '', false);
}
function _sanityContext(input) {
  var d = input.dataset;
  return JSON.stringify([d.tdeIn, d.col, d.tdeId, d.fieldCode, d.tdeUnit, d.tdeProcess, d.tdeStage, d.tdeDevice]);
}
function _sanityIsCurrent(check) {
  var input = check.input, root = check.root;
  return check.epoch === _sanityEpoch && check.taskId === currentEditTaskId &&
    check.actor === (typeof currentUserInfo === 'undefined' ? null : currentUserInfo) &&
    (typeof currentPage === 'undefined' || currentPage === 'page-task-data-editor') &&
    document.getElementById('editorScrollContainer') === root && root.contains(input) &&
    root.dataset.taskInputsLocked !== '1' && !input.disabled && !input.readOnly &&
    input._sanityRequest === check && _sanityContext(input) === check.context && input.value.trim() === check.raw;
}
function _sanityMatches(scope, request) {
  return scope && scope.task_id === request.task_id && scope.row_id === request.row_id &&
    scope.field_code === request.field_code && scope.unit === request.unit && scope.value === request.value;
}
function _sanityStatus(input, message, warning) {
  var group = input.closest && input.closest('.dmc-field-actual');
  var status = group && group.querySelector && group.querySelector('.tde-sanity-status');
  if (status) {
    status.textContent = message;
    status.style.color = warning ? 'var(--warning)' : 'var(--text-secondary)';
    status.hidden = !message;
  }
}
function _sanityUnchecked(reason) {
  if (reason === 'SCOPE_UNAVAILABLE') return t('历史比较口径无法核实，未作统计判断。');
  if (reason === 'INSUFFICIENT_HISTORY') return t('历史实际样本不足，未作统计判断。');
  if (reason === 'DEGENERATE_HISTORY') return t('历史数据不足以估计波动，未作统计判断。');
  if (reason === 'PHYSICAL_LIMIT_HANDLED_ELSEWHERE') return t('已超出物理限值，历史检查不重复判定。');
  return t('历史合理性检查未完成。');
}

window._editorSanityBlurHandler = async function(e) {
  var input = e.target;
  if (!input || !input.dataset || input.dataset.tdeIn !== 'metric' || input.dataset.col !== 'actual') return;
  var root = document.getElementById('editorScrollContainer');
  if (!root || !root.contains(input)) return;
  if (input._sanityKept && _sanityIsCurrent(input._sanityKept)) return;
  _sanityEdit(input);
  var raw = input.value.trim();
  if (!raw) return;
  var check = { input: input, root: root, raw: raw, epoch: _sanityEpoch, token: ++_sanitySequence,
    actor: typeof currentUserInfo === 'undefined' ? null : currentUserInfo,
    taskId: currentEditTaskId, context: _sanityContext(input) };
  input._sanityRequest = check;
  if (!_sanityIsCurrent(check)) return;
  var d = input.dataset;
  var rowId = Number(d.tdeId), value = Number.parseFloat(raw);
  if (!Number.isSafeInteger(check.taskId) || check.taskId <= 0 ||
      !Number.isSafeInteger(rowId) || rowId <= 0 || String(rowId) !== d.tdeId ||
      !d.fieldCode || d.fieldCode.trim() !== d.fieldCode || !d.tdeUnit || d.tdeUnit.trim() !== d.tdeUnit) {
    _sanityStatus(input, _sanityUnchecked('SCOPE_UNAVAILABLE'), false); return;
  }
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) || !Number.isFinite(value) ||
      (value === 0 && /[1-9]/.test(raw.split(/[eE]/)[0]))) {
    _sanityStatus(input, _sanityUnchecked(null), false); return;
  }
  var request = { task_id: check.taskId, row_id: rowId, field_code: d.fieldCode, unit: d.tdeUnit, value: value };
  var timer;
  try {
    var api = window.api && window.api.process && window.api.process.valueSanityCheck;
    var response = api ? await Promise.race([
      window.api.process.valueSanityCheck(request),
      new Promise(function(resolve) { timer = setTimeout(function() { resolve(null); }, 15000); }),
    ]) : null;
    if (!_sanityIsCurrent(check)) return;
    var result = response && response.ok === true && response.data;
    if (!result || !_sanityMatches(result.scope, request)) {
      _sanityStatus(input, _sanityUnchecked(null), false); return;
    }
    // 统计与物性独立；缺少物性回执不等于液相安全。
    var phaseNote = result.phaseState === 'warning' && result.phaseWarning
      ? t('相态提示基于估算，请按实际工况复核。')
      : (result.phaseState === 'checked' || result.phaseState === 'not_applicable') && !result.phaseWarning
        ? '' : t('相态未核实，请按实际工况复核。');
    var suffix = phaseNote ? ' ' + phaseNote : '';
    if (result.level === 'not_evaluated') {
      _sanityStatus(input, _sanityUnchecked(result.reason) + suffix, !!phaseNote); return;
    }
    if (result.level === 'ok' && !result.reason && result.detail === null) {
      _sanityStatus(input, phaseNote, !!phaseNote); return;
    }
    var candidate = result.detail && result.detail.candidate;
    if (!result.detail || !Number.isFinite(result.detail.median) || !Number.isFinite(result.detail.mad) ||
        result.detail.mad <= 0 || !Number.isFinite(result.detail.k) || result.detail.k <= 0 ||
        result.reason || (result.level !== 'rare' && result.level !== 'suspect_transposition') ||
        (result.level === 'suspect_transposition' && (!Number.isFinite(candidate) || candidate === value))) {
      _sanityStatus(input, _sanityUnchecked(null) + suffix, !!phaseNote); return;
    }
    _sanityStatus(input, t('该实际值在历史中少见，请核对原始记录。') + suffix, true);
    if (result.level !== 'suspect_transposition' || document.querySelector('#globalModal[open]')) return;
    check.candidate = candidate;
    check.phaseNote = phaseNote;
    _pendingSanity = check;
    showModal(
      t('疑似数字换位'),
      '<p data-tde-sanity>' + t('原值 {before}，仅换相邻数字的备选值 {after}。请依据原始记录选择，不要只按历史分布修改。', { before: raw, after: candidate }) + '</p>',
      '<button class="btn btn-outline btn-sm" ' + gwAction('tde.doSanityConfirm', check.token) + '>' + t('保留原值') + '</button>' +
      '<button class="btn btn-primary btn-sm" ' + gwAction('tde.doSanityReplace', candidate, check.token) + '>' + t('按原始记录确认替换') + '</button>'
    );
  } catch (_error) {
    if (_sanityIsCurrent(check)) _sanityStatus(input, _sanityUnchecked(null), false);
  } finally {
    clearTimeout(timer);
  }
};

window._doSanityReplace = function(candidate, token) {
  var pending = _pendingSanity;
  if (!pending || token !== pending.token) return false;
  _pendingSanity = null;
  if (candidate !== pending.candidate || !_sanityIsCurrent(pending)) {
    if (pending.input._sanityRequest === pending) _sanityStatus(pending.input, '', false);
    closeModal();
    showToast(t('目标行、单位或任务状态已改变，请重新核对来源。'), 'warning');
    return false;
  }
  pending.input.value = String(candidate);
  _sanityStatus(pending.input, '', false);
  pending.input.dispatchEvent(new Event('input', { bubbles: true }));
  pending.input.dispatchEvent(new Event('change', { bubbles: true }));
  closeModal();
  return true;
};

window._doSanityConfirm = function(token) {
  var pending = _pendingSanity;
  if (!pending || token !== pending.token) return;
  _pendingSanity = null;
  if (_sanityIsCurrent(pending)) {
    pending.input._sanityKept = pending;
    _sanityStatus(pending.input, t('已人工核对并保留原值。') + (pending.phaseNote ? ' ' + pending.phaseNote : ''), !!pending.phaseNote);
  }
  closeModal();
};

// UI-5: leave_ 生命周期钩子 — 离开任务数据编辑页时 flush 焦点输入（A1）+ 清理粘贴监听
window['leave_page-task-data-editor'] = function() {
  _editorDestroyGraphView();
  _editorCycleSession = null;
  _graphImportView = null;
  _graphImportAllNodes = [];
  _graphImportNodes = [];
  _graphImportProcesses = [];
  var el = document.activeElement;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) el.blur();
  var scrollEl = document.getElementById('editorScrollContainer');
  if (scrollEl) {
    // P0-B4：清除委托粘贴监听
    scrollEl.removeEventListener('paste', window._editorPasteHandler, true);
    // P6-9：清除罕见值 blur 监听，清除待确认状态
    scrollEl.removeEventListener('blur', window._editorSanityBlurHandler, true);
  }
  _sanityReset();
  _invalidateRecognition();
};

// ── P0-B2 OCR 录入 ─────────────────────────────────────────────────────────

var _recognitionEpoch = 0;
var _ocrRecognitionPending = null;

function _invalidateRecognition() {
  _recognitionEpoch++;
  _ocrRecognitionPending = null;
  _sourceCurrent = null;
  window._sourceItems = [];
  window._sourceTaskId = null;
}

function _recognitionOwner(taskId) {
  var root = document.getElementById('editorScrollContainer');
  var user = currentUserInfo;
  var epoch = _recognitionEpoch;
  return function() {
    return !!user && user === currentUserInfo && epoch === _recognitionEpoch &&
      currentPage === 'page-task-data-editor' && taskId === currentEditTaskId &&
      taskId === window._currentEditorTaskId && root && root === document.getElementById('editorScrollContainer') &&
      root.dataset.taskInputsLocked !== '1' && !document.getElementById('tdeDeductionReadonlyBanner');
  };
}

function _recognitionDialogActive(dialog) {
  return dialog && dialog === document.getElementById('globalModal') && dialog.open &&
    !dialog.classList.contains('closing');
}

window.showOcrPickModal = async function() {
  var taskId = currentEditTaskId;
  var current = _recognitionOwner(taskId);
  if (!taskId || !current() || _ocrRecognitionPending) return;
  var version = typeof _capModalVersion === 'number' ? _capModalVersion : null;
  _ocrRecognitionPending = current;
  function active() {
    return current() && _ocrRecognitionPending === current &&
      (version === null || version === _capModalVersion);
  }
  try {
    var selected = await window.api.ocr.selectImage();
    if (!active() || (selected && selected.ok === true && selected.data && selected.data.canceled)) return;
    if (!selected || selected.ok !== true || !selected.data || !selected.data.imagePath) {
      showToast(t('没有收到图片选择回执。'), 'warning');
      return;
    }
    showToast(t('正在本机识别，请稍候。'), 'info');
    var res = await window.api.ocr.extractFromImage(selected.data.imagePath, taskId);
    if (!active()) return;
    if (!res || res.ok !== true || !res.data) {
      showToast(gwApiErr(res, t('OCR 识别失败')), 'error');
      return;
    }
    if (!res.data.available) {
      showToast(res.data.reason === 'SIDE_CAR_OFFLINE'
        ? t('本机识别服务离线，请检查服务状态后重试。')
        : t('本机图片识别暂不可用，可改用手工录入。'), 'warning');
      return;
    }
    var candidates = res.data.candidates;
    if (!Array.isArray(candidates) || candidates.length === 0) {
      showToast(t('未收到可显示的图片识别结果。'), 'warning');
      return;
    }
    openSourcePanel(candidates);
  } catch (e) {
    if (active()) showToast(t('OCR 调用失败: ') + gwApiErr(e, t('未知错误')), 'error');
  } finally { if (_ocrRecognitionPending === current) _ocrRecognitionPending = null; }
};

// ─── P0-B5 LLM 文本抽取 ───────────────────────────────────────────────────────

/**
 * 打开 LLM 文本抽取 Modal
 * 触发入口：编辑器工具栏「✨ 从文本抽取」按钮
 *
 * 安全约束（永久；V6.8 S0-3）：
 *   - 只使用本地模型：原始文本不脱敏、不经外发闸，服务端一律拒绝云端路径，前端也不再提供「改用云端」
 *   - 无本地模型时提示「粘贴日志识别需要本地模型；也可直接手工录入或导入文件」
 *   - 审计日志仅记录元数据（char_count/event_count/value_count）
 */
window.showLlmExtractModal = function() {
  var taskId = window._currentEditorTaskId;
  if (!taskId) {
    showToast(t('请先打开一个任务再使用文本抽取'), 'warning');
    return;
  }
  var current = _recognitionOwner(taskId);
  if (!current()) return;
  var body =
    '<div style="margin-bottom:8px;font-size:calc(12px*var(--font-scale));color:var(--text-muted)">' +
      t('粘贴交接班记录、维修日志或操作记录，AI 将自动提取工况事件和工艺数值。') + '<br>' +
      '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--warning)">' + icon('alert', { size: 13, color: 'var(--warning)' }) + t('原始文本只交给本机的本地模型处理，不会发往云端。') + '</span>' +
    '</div>' +
    '<textarea id="llmExtractText" rows="10" ' +
      'style="width:100%;box-sizing:border-box;padding:8px;border:1px solid var(--border);border-radius:4px;' +
             'background:var(--surface-2);color:var(--text-primary);font-size:calc(12px*var(--font-scale));' +
             'font-family:var(--font-mono);resize:vertical" ' +
      'placeholder="' + t('在此粘贴文本内容，最多 20000 字符…') + '"></textarea>' +
    '<div id="llmExtractStatus" style="margin-top:6px;min-height:20px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)"></div>';

  showModal(t('LLM 文本抽取'),
    body,
    '<button class="gw-btn btn-primary" id="llmExtractStartBtn" ' + gwAction('tde.llmExtractStart') + '>' + t('开始抽取') + '</button>' +
    '<button class="gw-btn" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>'
  );
  var dialog = document.getElementById('globalModal');
  if (dialog) dialog._recognitionInput = current;
};

/**
 * 执行 LLM 抽取调用（只用本地模型；服务端拒绝云端路径，这里不再传 allowCloud）。
 */
window._llmExtractStart = async function() {
  var taskId = currentEditTaskId;
  var textEl = document.getElementById('llmExtractText');
  var statusEl = document.getElementById('llmExtractStatus');
  var button = document.getElementById('llmExtractStartBtn');
  var dialog = document.getElementById('globalModal');
  if (!taskId || !textEl || !statusEl || !button || button.disabled || !_recognitionDialogActive(dialog) ||
      !dialog._recognitionInput || !dialog._recognitionInput()) return;
  var original = textEl.value;
  var text = original.trim();
  if (!text) {
    statusEl.textContent = t('文本不能为空');
    statusEl.style.color = 'var(--danger)';
    return;
  }
  if (text.length > 20000) {
    statusEl.textContent = t('文本超过 20000 字符，请缩短后重试');
    statusEl.style.color = 'var(--danger)';
    return;
  }

  statusEl.textContent = t('本地') + t('模型分析中，请稍候…');
  statusEl.style.color = 'var(--text-muted)';

  var res;
  var edited = false;
  function changed() { edited = true; }
  function active() {
    return _recognitionDialogActive(dialog) && dialog._recognitionInput() &&
      document.getElementById('llmExtractText') === textEl && document.getElementById('llmExtractStartBtn') === button;
  }
  textEl.addEventListener('input', changed);
  button.disabled = true;
  try {
    res = await window.api.llmExtract.fromText(text, taskId);
  } catch (e) {
    if (active() && !edited && textEl.value === original) {
      statusEl.textContent = t('调用失败: ') + gwApiErr(e, t('未知错误'));
      statusEl.style.color = 'var(--danger)';
    }
    return;
  } finally {
    textEl.removeEventListener('input', changed);
    button.disabled = false;
    if (active() && (edited || textEl.value !== original)) {
      statusEl.textContent = t('原文已改动，请重新抽取。');
      statusEl.style.color = 'var(--warning)';
    }
  }
  if (!active() || edited || textEl.value !== original) return;

  if (!res || res.ok !== true || !res.data) {
    // 没有本地模型 / 旧调用方要求云端：给固定的人话，不外露错误码
    var code = res && res.errorCode;
    statusEl.textContent = (code === 'NO_MODEL_AVAILABLE' || code === 'CLOUD_EXTRACT_NOT_ALLOWED')
      ? t('粘贴日志识别需要本地模型；也可直接手工录入或导入文件。')
      : gwApiErr(res, t('抽取失败'));
    statusEl.style.color = 'var(--danger)';
    return;
  }

  var data = res.data;

  // Zod 解析失败 — 展示原始输出供手动摘录
  if (data && !data.parse_ok) {
    closeModal();
    showModal(t('AI 输出解析失败'),
      '<div style="margin-bottom:8px;font-size:calc(12px*var(--font-scale));color:var(--text-muted)">' +
        t('模型返回了非预期格式，无法自动结构化。请参考下方原始输出手动录入。') +
      '</div>' +
      '<textarea rows="12" readonly ' +
        'style="width:100%;box-sizing:border-box;padding:8px;border:1px solid var(--border);border-radius:4px;' +
               'background:var(--surface-2);color:var(--text-primary);font-size:calc(11px*var(--font-scale));' +
               'font-family:var(--font-mono);resize:vertical">' +
        escapeHtml(data.raw_text || '') +
      '</textarea>',
      '<button class="gw-btn" ' + gwAction('tde.closeModal') + '>' + t('关闭') + '</button>'
    );
    return;
  }

  // 解析成功 — 展示确认 Modal
  closeModal();
  _showLlmExtractResultModal(data, taskId);
};

/**
 * 显示抽取结果确认 Modal
 * 分两区：工况事件列表 + 工艺数值表
 */
function _showLlmExtractResultModal(data, taskId) {
  var events = data.events || [];
  var values = data.values || [];
  var sourceLabel = icon('monitor',{size:13}) + ' ' + t('本地模型');

  // ── 事件列表 ──
  var eventTypeLabels = {
    drum_switch: '切鼓', feed_change: '进料变化', steam_adjust: '蒸汽调节',
    quench: '急冷', power_dip: '瞬停', shutdown: '停机',
    startup: '开机', instrument_fault: '仪表故障', other: '其他'
  };

  var eventRows = events.map(function(e, i) {
    var nodeHtml = e.node_matches.map(function(nm) {
      if (nm.match) {
        return '<span style="background:var(--success-10);color:var(--success);padding:1px 5px;border-radius:3px;font-size:calc(10px*var(--font-scale))">' +
          escapeHtml(nm.match.node_name) + '</span>';
      }
      return '<span style="background:var(--warning-10);color:var(--warning);padding:1px 5px;border-radius:3px;font-size:calc(10px*var(--font-scale))" title="' + t('未匹配到图谱节点') + '">' +
        escapeHtml(nm.raw_name) + ' ' + icon('alert', { size: 11, color: 'var(--warning)' }) + '</span>';
    }).join(' ');

    var startStr = e.started_at ? e.started_at.replace('T', ' ') : '—';
    return '<tr>' +
      '<td style="padding:6px 8px"><input type="checkbox" id="llm-evt-' + i + '" ' + (e.can_apply ? '' : 'disabled ') + 'style="accent-color:var(--primary)">' +
        (!e.can_apply ? '<span>' + t('请手工核对事件原文、时间与节点') + '</span>' : '') + '</td>' +
      '<td style="padding:6px 8px;font-size:calc(11px*var(--font-scale))">' + escapeHtml(t(eventTypeLabels[e.event_type] || e.event_type)) + '</td>' +
      '<td style="padding:6px 8px;font-size:calc(11px*var(--font-scale));max-width:200px">' + escapeHtml(e.description) +
        (e.source_line ? '<div class="source-item-raw">' + escapeHtml(e.source_line) + '</div>' : '') + '</td>' +
      '<td style="padding:6px 8px;font-size:calc(11px*var(--font-scale));font-family:var(--font-mono)">' + escapeHtml(startStr) + '</td>' +
      '<td style="padding:6px 8px">' + (nodeHtml || '<span style="color:var(--text-muted)">—</span>') + '</td>' +
    '</tr>';
  }).join('');

  var eventsHtml = events.length === 0
    ? '<p style="color:var(--text-muted);font-size:calc(12px*var(--font-scale));padding:8px 0">' + t('未识别出工况事件') + '</p>'
    : '<table style="width:100%;border-collapse:collapse;margin-bottom:4px">' +
        '<thead><tr style="background:var(--surface-2);font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
          '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('写入') + '</th>' +
          '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('类型') + '</th>' +
          '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('描述') + '</th>' +
          '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('开始时间') + '</th>' +
          '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('关联节点') + '</th>' +
        '</tr></thead>' +
        '<tbody>' + eventRows + '</tbody>' +
      '</table>';

  // ── 数值列表 ──
  var valueRows = values.map(function(v, i) {
    var evidence = v.evidence;
    var ready = _recognitionCanUse(evidence, taskId);
    var target = evidence && evidence.target;
    return '<tr id="llm-val-row-' + i + '">' +
      '<td style="padding:6px 8px"><input type="checkbox" id="llm-val-' + i + '" ' + (ready ? '' : 'disabled ') + 'style="accent-color:var(--primary)"></td>' +
      '<td style="padding:6px 8px">' + escapeHtml(v.raw_field_name) + '</td>' +
      '<td style="padding:6px 8px">' +
        (target ? '<div>' + escapeHtml(target.field_name || target.field_code) + ' · ' + escapeHtml(target.unit || '—') + '</div>' : '') +
        (!ready ? _recognitionBlockedLabel(evidence && evidence.block_reason) : t('原文与目标单位一致')) +
      '</td>' +
      '<td style="padding:6px 8px;text-align:right">' + escapeHtml(String(v.value)) + ' ' + escapeHtml(v.unit || '—') +
        _renderRecognitionSourceHtml(evidence) +
      '</td></tr>';
  }).join('');

  var valuesHtml = values.length === 0
    ? '<p style="color:var(--text-muted);font-size:calc(12px*var(--font-scale));padding:8px 0">' + t('未识别出工艺数值') + '</p>'
    : '<table style="width:100%;border-collapse:collapse">' +
        '<thead><tr style="background:var(--surface-2);font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
          '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('预填') + '</th>' +
          '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('识别字段名') + '</th>' +
          '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('字典匹配') + '</th>' +
          '<th style="padding:6px 8px;text-align:right;font-weight:500">' + t('数值') + '</th>' +
        '</tr></thead>' +
        '<tbody>' + valueRows + '</tbody>' +
      '</table>';

  var body =
    '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-muted);margin-bottom:10px">' +
      sourceLabel + t(' · 识别到 ') + events.length + t(' 个事件 / ') + values.length + t(' 个数值') +
    '</div>' +
    '<div style="font-weight:500;font-size:calc(12px*var(--font-scale));margin-bottom:6px;color:var(--text-primary)">' + t('工况事件') + '</div>' +
    '<div style="overflow-x:auto;margin-bottom:14px">' + eventsHtml + '</div>' +
    '<div style="font-weight:500;font-size:calc(12px*var(--font-scale));margin-bottom:6px;color:var(--text-primary)">' + t('工艺数值') + '</div>' +
    '<div style="overflow-x:auto">' + valuesHtml + '</div>' +
    '<div style="margin-top:10px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
      t('勾选的事件将写入工况事件表；勾选的数值只进入「来源对照」，核对确认后才保存。') + '<br>' +
      '<span style="display:inline-flex;align-items:center;gap:3px">' + icon('alert', { size: 12, color: 'var(--warning)' }) + t('节点标黄/字段标黄 = 未匹配到系统记录，请人工核对。') + '</span>' +
    '</div>';

  var current = _recognitionOwner(taskId);
  if (!current()) return;

  showModal(t('LLM 抽取结果 · 确认写入'),
    body,
    '<button class="gw-btn btn-primary" id="llmApplyBtn" ' + gwAction('tde.applyLlmExtractResult') + '>' + t('确认选择') + '</button>' +
    '<button class="gw-btn" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>'
  );
  var dialog = document.getElementById('globalModal');
  if (dialog) dialog._recognitionResult = { data: data, taskId: taskId, current: current };
}

/**
 * 写入勾选的事件；数值只进来源对照，逐项核对后才能保存。
 */
window.applyLlmExtractResult = async function() {
  var dialog = document.getElementById('globalModal');
  var view = dialog && dialog._recognitionResult;
  var applyButton = document.getElementById('llmApplyBtn');
  function isCurrent() {
    return _recognitionDialogActive(dialog) && view && view.current() &&
      applyButton && document.getElementById('llmApplyBtn') === applyButton;
  }
  if (!isCurrent() || applyButton.disabled) return false;
  var data = view.data;
  var taskId = view.taskId;
  var selected = function(items, prefix, predicate) {
    return items.map(function(item, index) {
      var chk = document.getElementById(prefix + index);
      return chk && chk.checked && predicate(item) ? { item: item, number: index + 1 } : null;
    }).filter(Boolean);
  };
  var events = selected(data.events || [], 'llm-evt-', function(item) { return item.can_apply === true; });
  var values = selected(data.values || [], 'llm-val-', function(item) { return _recognitionCanUse(item.evidence, taskId); });
  if (!events.length && !values.length) {
    showToast(t('未选择可应用的事件或数值。'), 'info');
    return false;
  }
  var eventsWritten = 0;
  var errors = [];
  applyButton.disabled = true;
  try {
    var token = events.length ? await requestEventEditToken() : null;
    if (!isCurrent()) {
      // 与事件删除相同：验证成功的密码框会替换原对话框，须重新勾选确认，取消或换窗不重开。
      var next = document.getElementById('globalModal');
      if (token && view.current() && next && next !== dialog && next.classList.contains('closing') &&
          next.querySelector('#capabilityPasswordInput')) _showLlmExtractResultModal(data, taskId);
      return false;
    }
    if (events.length && !token) return false;
    for (var i = 0; i < events.length && isCurrent(); i++) {
      var ev = events[i].item;
      try {
        var res = await window.api.event.create({
          task_id: taskId, event_type: ev.event_type, started_at: ev.started_at, ended_at: ev.ended_at || null,
          description: ev.description, process_code: ev.process_code,
          affected_node_ids_json: JSON.stringify(ev.node_matches.map(function(node) { return node.match.node_id; })),
          reviewed_recognition: { source_line: ev.source_line, node_names: ev.raw_node_names },
        }, token);
        if (res && res.ok === true && res.data && res.data.task_id === taskId &&
            Number.isSafeInteger(res.data.event_id) && res.data.event_id > 0) eventsWritten++;
        else {
          if (res && (res.errorCode === 'CAPABILITY_REQUIRED' || res.errorCode === 'CAPABILITY_EXPIRED')) clearEventEditTokenCache();
          errors.push(t('事件 #{n}', { n: events[i].number }) + ': ' + gwApiErr(res, t('写入失败')));
        }
      } catch (e) {
        errors.push(t('事件 #{n}', { n: events[i].number }) + ': ' + gwApiErr(e, t('写入失败')));
      }
    }
    if (!isCurrent()) return false;
    dialog._recognitionResult = null;
    closeModal();
    if (values.length) openSourcePanel(values.map(function(item) { return item.item.evidence; }));
    if (eventsWritten > 0) loadEditorEvents(taskId);
    if (errors.length) {
      showModal(t('部分事件未保存'), '<div role="alert">' + errors.map(function(message) {
        return '<p>' + escapeHtml(message.slice(0, 200)) + '</p>';
      }).join('') + '</div>', '<button class="gw-btn" ' + gwAction('tde.closeModal') + '>' + t('关闭') + '</button>');
      return false;
    }
    if (eventsWritten) showToast(t('已保存 {n} 个工况事件。', { n: eventsWritten }), 'success');
    if (values.length) showToast(t('已列出 {n} 项数值供核对，尚未保存。', { n: values.length }), 'info');
    return true;
  } catch (e) {
    if (isCurrent()) showToast(gwApiErr(e, t('写入失败')), 'error');
    return false;
  } finally {
    applyButton.disabled = false;
  }
};
/* ══════════════════════════════════════════════════════════════════════════
 * P1-4 事件委托（本页 tde.* 命名空间）
 *
 * 单事件元素（纯 onclick 按钮、单个 onchange 下拉/复选）→ gwAction / gwAction.on 委托。
 * 多事件网格/表单输入（同一 <input> 上原挤 onfocus+onkeydown+oninput+onchange+onblur，
 * 每元素只能挂一个 data-action，装不下）→ 走 addEventListener 容器委托：
 *   · input/keydown/change 冒泡 → 挂在 #editorScrollContainer 上（每次渲染重建，用标志防重复挂）
 *   · focus（this.select()，非冒泡）→ 全文档一个捕获监听，命中 [data-tde-focussel] 即 select()
 *   · blur（原料输入的 _validateNumericInput，非冒泡）→ 捕获挂在 #editorScrollContainer 上
 * 各输入携带稳定属性 data-tde-in（kind）/ data-tde-id（行 id）/ data-tde-arg（列/字段名）派发到
 * 原全局函数；既有的 data-col/data-rid/data-field-code 供导航/粘贴/偏差逻辑读取，一律未动。
 * ══════════════════════════════════════════════════════════════════════════ */

// 网格/表单输入的 input 事件：着色 + 偏差/合法性校验（按 kind/arg 分流，等价于原 oninline）
function _tdeGridInput(ev) {
  var el = ev.target;
  if (!el || !el.getAttribute) return;
  if (_sourceCurrent && _sourceCurrent()) {
    el._sourceRevision = (el._sourceRevision || 0) + 1;
    var changed = false;
    window._sourceItems.forEach(function(item) {
      if (item.savedField !== el) return;
      item.saved = false;
      item.savedField = null;
      changed = true;
    });
    if (changed) _renderSourcePanelBody();
  }
  var kind = el.getAttribute('data-tde-in');
  if (kind && _tdeInputWriteState && _tdeInputWriteState.current()) _tdeInputWriteState.revision++;
  if (kind === 'metric' && el.getAttribute('data-tde-arg') === 'actual') _sanityEdit(el);
  if (!kind || kind === 'temporal') return;   // 时序输入原无 oninput
  checkInputRange(el);
  if (kind === 'metric') {
    var arg = el.getAttribute('data-tde-arg');
    if (arg === 'setpoint' || arg === 'actual') checkDeviation(el);   // 均值无偏差
  } else if (kind === 'raw') {
    _validateNumericInput(el);
  }
}

// 网格/表单输入的 change 事件：写回对应值表（三值表函数各异，逐 kind 精确派发）
function _tdeGridChange(ev) {
  var el = ev.target;
  if (!el || el.readOnly || el.disabled || !el.getAttribute) return;
  var kind = el.getAttribute('data-tde-in');
  if (!kind) return;
  var id = parseInt(el.getAttribute('data-tde-id'), 10);
  var arg = el.getAttribute('data-tde-arg');
  var v = el.value;
  if (kind === 'raw') return updateMetricValue(id, v);
  if (kind === 'metric' && arg === 'actual') _sanityEdit(el);
  if (kind === 'metric') return updateMetricNumeric(id, arg, v);
  if (kind === 'stage') return updateResultNumeric(id, arg, v);
  if (kind === 'prod') return updateProductNumeric(id, arg, v);
  if (kind === 'temporal') return updateTemporalMetric(id, arg, v);
}

// 网格输入键盘导航（仅 .grid-input 承载；原 onkeydown="gridKeyNav(event,this)"）
function _tdeGridKeydown(ev) {
  var el = ev.target;
  if (el && el.getAttribute && el.getAttribute('data-tde-in') &&
      el.classList && el.classList.contains('grid-input')) {
    gridKeyNav(ev, el);
  }
}

// 原料输入失焦校验（原 onblur="_validateNumericInput(this)"；blur 不冒泡，走捕获）
function _tdeGridBlur(ev) {
  var el = ev.target;
  if (el && el.getAttribute && el.getAttribute('data-tde-in') === 'raw') {
    _validateNumericInput(el);
  }
}

// 每次编辑器渲染后调用：把网格/表单多事件委托挂到（重建的）滚动容器上
function _tdeAttachGridDelegation(scrollEl) {
  if (!scrollEl || scrollEl._tdeGridDelegated) return;
  scrollEl._tdeGridDelegated = true;
  scrollEl.addEventListener('input', _tdeGridInput);
  scrollEl.addEventListener('change', _tdeGridChange);
  scrollEl.addEventListener('keydown', _tdeGridKeydown);
  scrollEl.addEventListener('blur', _tdeGridBlur, true);   // blur 非冒泡：捕获
}

// 全文档一次性：聚焦即全选（原 onfocus="this.select()"，覆盖网格输入与回填弹窗输入）
if (!window._tdeFocusSelBound) {
  window._tdeFocusSelBound = true;
  document.addEventListener('focus', function (ev) {
    var el = ev.target;
    if (el && el.matches && el.matches('[data-tde-focussel]') && typeof el.select === 'function') {
      el.select();
    }
  }, true);
}

gwRegisterActions({
  // ── 图谱节点标签 / 周期关联 ──
  'tde.showEditorGraphNode':       function (fieldCode) { showEditorGraphNode(fieldCode); },
  'tde.editorJumpToGraphNode':     function () { editorJumpToGraphNode(null); },
  'tde.openTaskOnGraph':           function () { openTaskOnGraph(window._currentEditorTaskId, { returnToEditor: true }); },
  'tde.retryCycleRead':            function (taskId) { _refreshEditorCycleCard(taskId); },
  'tde.editorOpenCycleAssocModal': function (taskId) { editorOpenCycleAssocModal(taskId); },
  'tde.editorClearCycleAssoc':     function (taskId) { editorClearCycleAssoc(taskId); },
  'tde.editorUpdateCycleAssocHours': function (el) { editorUpdateCycleAssocHours(el); },
  'tde.editorSaveCycleAssoc':      function (taskId) { window._editorSaveCycleAssoc(taskId); },
  // ── 通用 ──
  'tde.closeModal':                function () { closeModal(); },
  // 图谱节点弹窗跳转（原 showModal 对象数组内联 onClick，因 footer 只接受 HTML 字符串失效）
  'tde.jumpToGraphNode':           function (nodeId) { editorJumpToGraphNode(nodeId); },
  'tde.gotoTaskCenter':            function () { switchPage('page-task-center'); },
  // ── 顶栏 / 工具栏 ──
  'tde.editorRibbonNav':           function (anchor) { editorRibbonNav(anchor); },
  'tde.retryReadiness':            function (taskId) { scheduleStepperRefresh(taskId); },
  'tde.submitTaskForReview':       function (taskId) { submitTaskForReview(taskId); },
  'tde.openImportDrawer':          function () { openImportDrawer(); },
  'tde.exportTaskDataTemplate':    function (taskId) { exportTaskDataTemplate(taskId); },
  'tde.importTaskDataTemplate':    function (taskId) { importTaskDataTemplate(taskId); },
  'tde.saveTaskDataEditor':        function (taskId) { saveTaskDataEditor(taskId); },
  'tde.toggleEditorWizardMode':    function () { toggleEditorWizardMode(); },
  'tde.exitEditorFullscreen':      function () { exitEditorFullscreen(); },
  'tde.showOcrPickModal':          function () { showOcrPickModal(); },
  'tde.showLlmExtractModal':       function () { showLlmExtractModal(); },
  'tde.showHistorianBackfillModal': function () { showHistorianBackfillModal(); },
  'tde.toggleTemporalMode':        function () { toggleTemporalMode(); },
  'tde.toggleEmptyFilter':         function () { toggleEmptyFilter(); },
  'tde.runTaskBalanceCheck':       function (taskId) { runTaskBalanceCheck(taskId, true); },
  // ── 向导 ──
  'tde.editorWizardGoStep':        function (n) { editorWizardGoStep(n); },
  'tde.editorWizardBack':          function () { editorWizardBack(); },
  'tde.editorWizardNext':          function (taskId) { editorWizardNext(taskId); },
  // ── TOC / 区聚焦 / 工况图视图 ──
  'tde.editorTocNav':              function (anchor) { editorTocNav(anchor); },
  'tde.editorFocusPane':           function (key) { editorFocusPane(key); },
  'tde.toggleEditorGraphView':     function () { toggleEditorGraphView(); },
  // ── 图谱导入抽屉 ──
  'tde.closeImportDrawer':         function () { closeImportDrawer(); },
  'tde.onDrawerImport':            function (taskId) { window._onDrawerImport(taskId); },
  'tde.selectAllGraphImportNodes': function (checked) { selectAllGraphImportNodes(checked); },
  'tde.onGraphImportProcessChange':   function (el) { window._onGraphImportProcessChange(el.value); },
  'tde.applyGraphImportRelevanceFilter': function (el) { window._applyGraphImportRelevanceFilter(el.checked); },
  'tde.onGraphImportCatFilterChange': function (cat) { window._onGraphImportCatFilterChange(cat); },
  'tde.toggleGraphImportAreaSelection': function (el) { window._toggleGraphImportAreaSelection(el); },
  // ── 来源对照面板 ──
  'tde.openSourcePanel':           function () { window.openSourcePanel(); },
  'tde.closeSourcePanel':          function () { closeSourcePanel(); },
  'tde.fillSourceItem':            function (i) { fillSourceItem(i); },
  // ── 区删除 / 折叠区 / 本地资料 ──
  'tde.clearTaskSection':          function (taskId, section) { clearTaskSection(taskId, section); },
  'tde.toggleDataQualitySection':  function () { toggleDataQualitySection(); },
  'tde.toggleLocalDocsSection':    function () { toggleLocalDocsSection(); },
  'tde.saveLocalDocs':             function (taskId) { saveLocalDocs(taskId); },
  // ── 工况事件 ──
  'tde.addEditorEvent':            function (taskId) { return window.addEditorEvent(taskId); },
  'tde.deleteEditorEvent':         function (eventId, taskId) { deleteEditorEvent(eventId, taskId); },
  'tde.confirmDeleteEditorEvent':  function (eventId, taskId, el) { return _tdeConfirmRemoval('event', eventId, taskId, el); },
  'tde.addEditorDataQualityFlag':  function (taskId, el) { return window.addEditorDataQualityFlag(taskId, el); },
  'tde.revokeFlag':                function (taskId, flagId, el) { _tdeRevokeFlag(taskId, flagId, el); },
  'tde.confirmRevokeFlag':         function (taskId, flagId, el) { return _tdeConfirmRemoval('flag', flagId, taskId, el); },
  // ── 原料 / 指标 / 设备区 ──
  'tde.deleteRawMaterial':         function (id) { deleteRawMaterial(id); },
  'tde.updateRawMaterialMetricExternalSend': function (id, el) { updateRawMaterialMetricExternalSend(id, el.checked); },
  'tde.deleteRawMaterialMetric':   function (id) { deleteRawMaterialMetric(id); },
  'tde.deleteDeviceArea':          function (id) { deleteDeviceArea(id); },
  'tde.syncSetpointToActual':      function (id) { syncSetpointToActual(id); },
  'tde.updateMetricExternalSend':  function (id, el) { updateMetricExternalSend(id, el.checked); },
  'tde.toggleTemporalRow':         function (id) { toggleTemporalRow(id); },
  // ── 产品结果 ──
  'tde.removeProductResultField':  function (id, fieldName) { removeProductResultField(id, fieldName); },
  'tde.confirmRemoveProductResultField': function (id, el) { return _tdeConfirmRemoval('field', id, currentEditTaskId, el); },
  // ── 原料目录管理 ──
  'tde.closeModalThenCatalogManager': function (taskId) { closeModal(); showRawMaterialCatalogManager(taskId); },
  'tde.createNewRawMaterial':      function (taskId) { createNewRawMaterial(taskId); },
  'tde.confirmDeleteRawMaterial':  function (id, el) { return _tdeConfirmRemoval('raw', id, currentEditTaskId, el); },
  'tde.confirmDeleteDeviceArea':   function (id, el) { return _tdeConfirmRemoval('area', id, currentEditTaskId, el); },
  'tde.confirmClearTaskSection':   function (taskId, section, el) { return _tdeConfirmRemoval('section', section, taskId, el); },
  'tde.toggleCatalogItem':         function (id, active) { window._toggleCatalogItem(id, active); },
  'tde.deleteCatalogItem':         function (id, name) { window._deleteCatalogItem(id, name); },
  'tde.addCatalogItem':            function () { window._addCatalogItem(); },
  'tde.catalogMgrDone':            function () {
    closeModal();
    if (_catalogMgrReturnTaskId) {
      var rid = _catalogMgrReturnTaskId;
      _catalogMgrReturnTaskId = null;
      addNewRawMaterial(rid);
    }
  },
  'tde.confirmDeleteCatalogItem':  function (id) { closeModal(); window._doDeleteCatalogItem(id); },
  // ── 历史回填 / 罕见值 / OCR / LLM ──
  'tde.doHistorianBackfill':       function () { doHistorianBackfill(); },
  'tde.doSanityReplace':           function (cand, token) { window._doSanityReplace(cand, token); },
  'tde.doSanityConfirm':           function (token) { window._doSanityConfirm(token); },
  'tde.applyOcrCandidates':        function () { applyOcrCandidates(); },
  'tde.llmExtractStart':           function () { window._llmExtractStart(); },
  'tde.applyLlmExtractResult':     function () { window.applyLlmExtractResult(); },
});
