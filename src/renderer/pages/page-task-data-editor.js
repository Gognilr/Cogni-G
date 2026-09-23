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
// P0-A3：操作周期关联（_editorCycleContext = cycle:getContext 派生展示信息；_editorCyclesInProgress = 全局进行中周期，供关联选择器）
var _editorCycleContext = window.GwFeatureModules.taskDataEditorState.get('cycleContext');
var _editorCyclesInProgress = [];

// ── 任务向导模式（第 2 步：操作员瘦身）──────────────────────────────────────────
// 把"一屏全摊开"的专家式录入改造为操作员可用的「① 导入装置 → ② 录入数据 → ③ 提交分析」三步向导。
// _editorWizardMode: null=按角色自动（操作员开/管理员关）；true/false=用户手动覆盖（顶栏切换）。
var _editorWizardMode = null;
var _wizardStep = window.GwFeatureModules.taskDataEditorState.get('wizardStep');     // 当前步（1/2/3）
var _wizardTaskId = window.GwFeatureModules.taskDataEditorState.get('wizardTaskId'); // 步状态归属任务（切任务时重置步）
var _wizardActive = false; // 本次渲染是否启用了三步向导（供 renderTaskDataEditor 决定是否应用步态）
function _isEditorWizardMode() {
  if (_editorWizardMode !== null) return _editorWizardMode;
  return (typeof window.isOperatorRole === 'function') ? window.isOperatorRole() : false;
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

// P0-A3：加载本任务关联周期的派生展示信息 + 全局进行中周期列表（供关联/修改选择器）
async function _loadEditorCycleData(detail) {
  _editorCycleContext = null;
  try {
    var task = detail && detail.task;
    if (task && task.cycle_id != null) {
      var ccRes = await window.api.cycle.getContext(task.cycle_id, task.cycle_phase_hours);
      if (ccRes && ccRes.ok && ccRes.data && Object.keys(ccRes.data).length > 0) {
        _editorCycleContext = ccRes.data;
      }
    }
  } catch (e) { _editorCycleContext = null; }
  try {
    var ipRes = await window.api.cycle.listInProgress();
    _editorCyclesInProgress = (ipRes && ipRes.ok && Array.isArray(ipRes.data)) ? ipRes.data : [];
  } catch (e) { _editorCyclesInProgress = []; }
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
  var cycles = [];
  try {
    var ipRes = await window.api.cycle.listInProgress();
    cycles = (ipRes && ipRes.ok && Array.isArray(ipRes.data)) ? ipRes.data : [];
  } catch (e) { cycles = []; }
  _editorCyclesInProgress = cycles;

  if (cycles.length === 0) {
    showToast(t('当前无进行中的操作周期，请先到「工艺组态中心」开始一个周期'), 'info');
    return;
  }

  var detail;
  try { detail = await window.api.task.getDetail(taskId); } catch (e) { showToast(t('读取任务数据失败'), 'error'); return; }
  var task = detail.task;

  var options = '<option value="">' + escapeHtml(t('不关联')) + '</option>' +
    cycles.map(function(c) {
      var nd = _editorGraphNodeById[c.node_id] || {};
      var nodeLabel = (nd.display_name || c.node_id) + (nd.node_code ? ' (' + nd.node_code + ')' : '');
      var hours = isoHoursDiff(c.started_at, null);
      var hoursLabel = hours != null ? (' · ' + t('已运行 {h} 小时', { h: hours })) : '';
      var optLabel = nodeLabel + ' · ' + cycleTypeLabel(c.cycle_type) + ' #' + (c.cycle_no != null ? c.cycle_no : '—') + hoursLabel;
      var sel = (task.cycle_id === c.cycle_id) ? ' selected' : '';
      return '<option value="' + escapeHtml(c.cycle_id) + '" data-started="' + escapeHtml(c.started_at) + '"' + sel + '>' + escapeHtml(optLabel) + '</option>';
    }).join('');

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
};

// 「关联操作周期」保存：写回 task:update 后关闭弹窗并局部刷新卡片
window._editorSaveCycleAssoc = async function(taskId) {
  var sel = document.getElementById('editorCycleAssocSelect');
  var hoursEl = document.getElementById('editorCycleAssocHours');
  var cycleId = (sel && sel.value) ? parseInt(sel.value, 10) : null;
  var cyclePhaseHours = (cycleId != null && hoursEl && hoursEl.value !== '') ? parseFloat(hoursEl.value) : null;
  try {
    await window.api.task.update(taskId, { cycle_id: cycleId, cycle_phase_hours: cyclePhaseHours });
    closeModal();
    showToast(t('已更新关联周期'), 'success');
    await _refreshEditorCycleCard(taskId);
  } catch (e) {
    showToast(t('更新失败'), 'error');
  }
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

window.editorClearCycleAssoc = async function(taskId) {
  try {
    await window.api.task.update(taskId, { cycle_id: null, cycle_phase_hours: null });
    showToast(t('已解除周期关联'), 'success');
    await _refreshEditorCycleCard(taskId);
  } catch (e) {
    showToast(t('操作失败'), 'error');
  }
};

// 局部刷新「关联操作周期」卡片 + 联动顶栏 Stepper（cycle_phase_hours 改变可能影响特征但不影响进度百分比，仍统一刷新保持一致）
async function _refreshEditorCycleCard(taskId) {
  var detail;
  try { detail = await window.api.task.getDetail(taskId); } catch (e) { return; }
  await _loadEditorCycleData(detail);
  var container = document.getElementById('editorCycleCard');
  if (container && container.parentNode) {
    var temp = document.createElement('div');
    temp.innerHTML = _buildCycleAssociationCard(detail);
    container.parentNode.replaceChild(temp.firstElementChild, container);
  }
  scheduleStepperRefresh(taskId);
}

async function renderTaskDataEditor() {
  var el = getPageContentEl();
  if (!el) return;
  await _loadEditorFlowAnim();   // Q10：渲染前刷新介质流向动画开关
  var taskId = currentEditTaskId;
  if (!taskId) {
    window._currentEditorTaskId = null;
    el.innerHTML = '<div class="gw-card p-8"><div class="ui-empty"><div class="ui-empty-icon">' + icon('list') + '</div><div class="ui-empty-title">' + t('请从分析任务中心选择一个任务进入编辑') + '</div></div></div>';
    return;
  }
  // 供 OCR / LLM 文本抽取等工具读取当前编辑器任务（这两处历史上只在云端确认流程里赋值）
  window._currentEditorTaskId = taskId;
  var detail;
  try { detail = await window.api.task.getDetail(taskId); } catch (e) {
    el.innerHTML = '<div class="gw-card p-8"><div class="empty-state" style="color:var(--danger)"><p>' + t('加载失败: ') + escapeHtml(e.message || '') + '</p></div></div>';
    return;
  }

  // 进入编辑器时刷新分级 + 图谱映射，供各表格行内徽章使用
  await _loadEditorOverlayMaps();
  // P0-A3：加载本任务关联周期信息 + 全局进行中周期列表
  await _loadEditorCycleData(detail);

  var hasAreas = (detail.device_areas || []).length > 0;
  var hasRaw   = (detail.raw_materials || []).length > 0;
  var hasImported = hasAreas || hasRaw;

  el.innerHTML = '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 overflow-y-auto p-4" id="editorScrollContainer">' +
    renderEditorLayout(taskId, detail) +
    '</div></div>';

  // P0-B4：矩形粘贴——在 editorScrollContainer 上注册委托，渲染完即生效
  var _scrollEl = document.getElementById('editorScrollContainer');
  if (_scrollEl) {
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
  if (!hasImported) {
    setTimeout(openImportDrawer, 120);
  }

  loadEditorGraphImportPanel(taskId, (detail.task && detail.task.task_type) || '', (detail.task && detail.task.process_code) || '', detail);
  loadEditorEvents(taskId);
  loadEditorDataQualityFlags(taskId, detail);
  loadLocalDocsNote(taskId);

  // 任务向导：渲染后应用当前步态（显隐三大块 + 头/底同步）
  if (_wizardActive) setTimeout(function() { _applyEditorWizardStep(_wizardStep); }, 0);
}

// #37：回填上次保存的本地补充笔记（存于审计日志 LOCAL_TASK_NOTES_SAVED），重进编辑页不丢失
async function loadLocalDocsNote(taskId) {
  var ta = document.getElementById('localDocsText');
  if (!ta) return;
  try {
    var logs = await window.api.audit.listAuditLogsByTask(taskId);
    var rows = (logs && logs.data) ? logs.data : (Array.isArray(logs) ? logs : []);
    // listAuditLogsByTask 已按 created_at DESC 排序，取最近一条笔记
    var latest = null;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i] && rows[i].action_code === 'LOCAL_TASK_NOTES_SAVED') { latest = rows[i]; break; }
    }
    if (!latest || !latest.detail_json) return;
    var parsed = null;
    try { parsed = JSON.parse(latest.detail_json); } catch (_e) { return; }
    if (parsed && typeof parsed.notes === 'string' && !ta.value) {
      ta.value = parsed.notes;
      var sel = document.getElementById('localDocsKbType');
      if (sel && parsed.note_type) { sel.value = parsed.note_type; }
    }
  } catch (_e) { /* 回填失败不阻断 */ }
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

// 与后端 task-state-machine.validateTaskForSubmission() 严格对齐的提交就绪度判定
// （单一事实来源：按任务类型判断各层"是否已有合法数据"，而非笼统的填写百分比阈值——
//  原 c.rawPct>=50 && c.procPct>=50 的笼统口径存在两个问题：
//  ①未考虑任务类型——如"当前优化"根本不需要原料数据，却会被 rawPct 卡住；
//  ②即便原料/工艺各自过半，仍可能在产品目标值/中间检测结果缺失时被后端拒绝，
//    导致按钮"可点"但提交必然失败。现改为与后端完全一致的必填项判定）
function _computeSubmissionReadiness(detail) {
  var taskType = (detail.task && detail.task.task_type) || '';
  var hasRaw = (detail.raw_materials || []).length > 0;
  var procMetrics = detail.process_metric_values || [];
  var hasProcess = (detail.device_areas || []).length > 0 &&
    procMetrics.filter(function(v) { return v.actual_value != null; }).length > 0;
  var hasStage = (detail.stage_result_values || []).filter(function(v) { return v.current_value_number != null; }).length > 0;
  // 产品质量按任务类型校验不同列：达标攻关/反推类要「目标值」，复盘诊断要「实测值(当前值)」。
  // 原先统一只看 target_value_number，导致复盘诊断填了实测值仍判「必填项未齐全」、提交按钮不激活。
  var prodList = detail.product_result_values || [];
  var hasProductTarget = prodList.some(function(p) { return p.target_value_number != null; });
  var hasProductActual = prodList.some(function(p) { return p.current_value_number != null; });
  // 工艺反推等任务 process_metric_values 可能为空；同时检查原料检验指标的外发标记，
  // 确保 source 节点的 is_external_send 也能满足"至少一个字段允许外发"的通用校验
  var rawMetrics = detail.raw_material_metrics || [];
  var hasExternalSend = procMetrics.some(function(v) { return v.is_external_send === 1; }) ||
                        rawMetrics.some(function(v) { return v.is_external_send === 1; });

  var missing = [];
  switch (taskType) {
    case 'target_achievement':
      if (!hasRaw) missing.push(t('原料条件'));
      if (!hasProcess) missing.push(t('工艺参数'));
      if (!hasProductTarget) missing.push(t('成品质量目标值'));
      break;
    case 'current_optimization':
      if (!hasProcess) missing.push(t('工艺参数（需含实际值）'));
      break;
    case 'raw_material_reverse':
      if (!hasProcess) missing.push(t('工艺参数（固定工艺条件）'));
      if (!hasProductTarget) missing.push(t('目标产品质量'));
      break;
    case 'process_reverse':
      if (!hasRaw) missing.push(t('原料条件（固定原料）'));
      if (!hasProductTarget) missing.push(t('目标产品质量'));
      break;
    case 'review_diagnosis':
      if (!hasProcess) missing.push(t('工艺参数（需含实测值）'));
      if (!hasProductActual) missing.push(t('成品质量（需含实测值）'));
      if (!hasStage) missing.push(t('中间检测结果'));
      break;
    default:
      // 未知任务类型兜底：沿用最基本口径（原料 + 工艺均需有数据）
      if (!hasRaw) missing.push(t('原料条件'));
      if (!hasProcess) missing.push(t('工艺参数'));
  }
  if (!hasExternalSend) missing.push(t('至少一个字段勾选"允许外发"'));

  return { ready: missing.length === 0, missing: missing };
}

function renderEditorStepper(detail) {
  var c = calcEditorCompletion(detail);
  var readiness = _computeSubmissionReadiness(detail);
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
      '<button class="ribbon-submit-btn active" ' + gwAction('tde.submitTaskForReview', taskId) + ' title="' + t('本任务类型所需的必填项均已录入，可提交审核') + '" style="display:inline-flex;align-items:center;gap:5px">' + icon('rocket',{size:14}) + ' ' + t('提交审核') + '</button>' +
    '</div>';
  } else {
    var _missingTip = readiness.missing.length ? (t('尚缺：') + readiness.missing.join('、')) : t('数据尚未满足提交条件');
    submitSeg = '<div class="ribbon-submit" title="' + escapeHtml(_missingTip) + '">' +
      '<button class="ribbon-submit-btn inactive" disabled>' + t('提交审核') + '</button>' +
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
var _stepperRefreshTimer = null;
function scheduleStepperRefresh(taskId) {
  clearTimeout(_stepperRefreshTimer);
  _stepperRefreshTimer = setTimeout(async function() {
    try {
      var detail = await window.api.task.getDetail(taskId);
      if (!detail) return;
      // 同步更新顶栏内嵌进度色段带
      var ribbonNew = renderEditorStepper(detail);
      var ri = document.getElementById('editorRibbonInline');
      if (ri) ri.innerHTML = ribbonNew;
      var sw = document.getElementById('editorStepperWrap');
      if (sw) sw.innerHTML = ribbonNew;
      var bw = document.getElementById('editorBannerWrap');
      if (bw) bw.innerHTML = renderEditorBanner(taskId, detail);
    } catch (e) { /* ignore */ }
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
      '<button class="editor-tool-btn" ' + gwAction('tde.showOcrPickModal') + ' title="' + t('从拍照/截图图像自动识别字段数值，候选列表供确认后批量填入') + '">' + t('拍照识别') + '</button>' +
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

function _renderWizardStep3(taskId, detail) {
  var rd = _computeSubmissionReadiness(detail);
  var readyHtml = rd.ready
    ? '<div style="color:var(--success);font-size:calc(13px * var(--font-scale));font-weight:600">✓ ' + t('必填项已齐全，可以提交分析') + '</div>'
    : '<div style="color:var(--warning,#eab308);font-size:calc(12px * var(--font-scale));display:flex;align-items:flex-start;gap:4px">' + icon('alert',{size:12,color:'var(--warning)'}) + '<div>' + t('尚缺：') + escapeHtml(rd.missing.join('、')) +
        '<div style="color:var(--text-muted);margin-top:4px">' + t('可返回第 2 步补填；若已在别处填好请先点「保存」。') + '</div></div></div>';
  return '<div id="editorWizardStep3" class="data-panel" style="display:none;padding:20px">' +
    '<div style="font-size:calc(15px * var(--font-scale));font-weight:600;margin-bottom:10px">' + t('提交分析') + '</div>' +
    readyHtml +
    '<div style="margin:14px 0;padding:12px 14px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.8">' +
      '<div style="font-weight:600;color:var(--text-primary);margin-bottom:4px">' + t('接下来会发生什么') + '</div>' +
      t('① 系统先对数据脱敏，再交给 AI 分析；') + '<br>' +
      t('② 分析完成后，到「分析任务中心」点开本任务即可看到红卡（拦截）/绿卡（通过）建议；') + '<br>' +
      t('③ 你只需照建议执行，并回填执行结果即可。') +
    '</div>' +
    '<button class="btn btn-primary" style="font-size:calc(14px * var(--font-scale));padding:10px 28px" ' + gwAction('tde.submitTaskForReview', taskId) + '>' + t('提交分析') + '</button>' +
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
  try { rm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
  try { var vResult = await window.api.settingsControl.getPreference('graph_flow_animation'); var v = vResult && vResult.ok ? vResult.data : vResult; _editorFlowAnim = (v !== '0') && !rm; }
  catch (e) { _editorFlowAnim = !rm; }
}

// 设备类节点集（其余 source/sink/sample/自定义类型走回退）
var _EDITOR_DEVICE_TYPES = { reactor:1, tower:1, tank:1, pump:1, 'heat-exchanger':1, valve:1, sensor:1, unit:1, furnace:1, 'coke-drum':1, fractionator:1, condenser:1 };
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
  var unitByCode = {}, unitArea = {};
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
  var matCodes = {}; (detail.raw_materials || []).forEach(function(r) { if (r.material_type_code) matCodes[r.material_type_code] = 1; });
  // 原料/中间/产品 pane 聚合状态（与进度轨同源）
  var paneState = {};
  _buildEditorPaneSpec(detail).forEach(function(s) { paneState[s.key] = _editorNodeState(s.filled, s.total, s.info); });

  // 1) 种子：node_code 命中 unit 的设备 + 命中原料的进料口
  var included = {};
  Object.keys(nodesById).forEach(function(id) {
    var n = nodesById[id]; if (!n) return;
    if (_EDITOR_DEVICE_TYPES[n.node_type] && n.node_code && unitByCode[n.node_code]) included[id] = true;
    else if (n.node_type === 'source' && n.node_code && matCodes[n.node_code]) included[id] = true;
  });
  // 2) 沿边扩展一跳：把与种子相连的 IO 口（source/sink/sample）与命中设备纳入，还原导入子图
  edges.forEach(function(e) {
    [[e.from_node, e.to_node], [e.to_node, e.from_node]].forEach(function(pair) {
      var seed = pair[0], other = pair[1];
      if (included[seed] && nodesById[other] && !included[other]) {
        var nt = nodesById[other].node_type;
        if (nt === 'source' || nt === 'sink' || nt === 'sample') included[other] = true;
        else if (_EDITOR_DEVICE_TYPES[nt] && nodesById[other].node_code && unitByCode[nodesById[other].node_code]) included[other] = true;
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

// 构建只读 X6 实例并渲染模型。返回 false 表示无法构建（X6 缺失/无节点）→ 调用方回退进度轨。
function _editorInitGraphView() {
  var container = document.getElementById('editorGraphCanvas');
  if (!container) return false;
  if (typeof window.X6 === 'undefined' || !window.X6.Graph) return false;
  var model = window._editorGraphModel;
  if (!model || !model.nodes || model.nodes.length === 0) {
    container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--text-muted);' +
      'font-size:calc(12px * var(--font-scale));text-align:center;padding:12px">' + t('本任务暂无可呈现的工艺图节点') + '</div>';
    return false;
  }
  if (typeof registerPidSymbols === 'function') registerPidSymbols();
  _editorDestroyGraphView();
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
  try {
    model.nodes.forEach(function(nd) { _editorGraph.addNode(_editorBuildGraphViewNode(nd)); });
    model.edges.forEach(function(ed) { _editorGraph.addEdge(_editorBuildGraphViewEdge(ed)); });
    _editorGraph.centerContent();
    _editorGraph.zoomToFit({ padding: 24, maxScale: 1.4 });
  } catch (e) { _editorDestroyGraphView(); return false; }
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
  return true;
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
function _editorSyncTopNav(show) {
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
    var ok = _editorInitGraphView();
    if (!ok) {
      // 构建失败 → 回退进度轨，避免操作员卡在空画布
      window._editorGraphView = false;
      if (rail) rail.style.display = show ? '' : 'none';
      if (canvasWrap) canvasWrap.style.display = 'none';
      if (btn) btn.innerHTML = icon('maximize',{size:12}) + ' ' + t('工况图');
    } else if (rail) {
      _pinEditorRail();
    }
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
  var drawer = document.getElementById('editorImportDrawer');
  var backdrop = document.getElementById('editorImportBackdrop');
  if (drawer) drawer.style.transform = 'translateX(100%)';
  if (backdrop) { backdrop.style.opacity = '0'; backdrop.style.pointerEvents = 'none'; }
};

// 抽屉内导入按钮：先关闭抽屉再执行导入（导入后会整页重渲染）
window._onDrawerImport = async function(taskId) {
  closeImportDrawer();
  await importFromGraphSubgraph(taskId);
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
        '<span id="sourcePanelMeta" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);flex:1">' + t('点识别值即填入对应字段') + '</span>' +
        '<button ' + gwAction('tde.closeSourcePanel') + ' style="background:none;border:none;cursor:pointer;font-size:calc(18px * var(--font-scale));color:var(--text-muted);padding:0 4px;line-height:1" title="' + t('收起') + '">✕</button>' +
      '</div>' +
      '<div id="sourcePanelBody" style="flex:1;overflow-y:auto;padding:10px 12px;font-size:calc(12px * var(--font-scale))"></div>' +
      '<div style="padding:10px 12px;border-top:1px solid var(--border);display:flex;gap:8px;flex-shrink:0">' +
        '<button class="btn btn-primary btn-sm" ' + gwAction('tde.fillAllSourceItems') + ' style="flex:1;white-space:nowrap">' + t('全部填入') + '</button>' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('tde.showOcrPickModal') + ' style="white-space:nowrap" title="' + t('再拍一张/换一张图') + '">' + t('重新识别') + '</button>' +
      '</div>' +
    '</div>';
}

// 当前来源条目：[{ field_code, field_name, value, confidence, low_confidence, raw_text, unit, filled }]
window._sourceItems = window._sourceItems || [];

// 打开停靠列：传 items 则刷新内容；不传则仅重新展开当前内容（重开标签用）
window.openSourcePanel = function(items) {
  if (Array.isArray(items)) {
    window._sourceItems = items.map(function(c) {
      return {
        field_code: c.field_code,
        field_name: c.field_name,
        value: c.value != null ? c.value : c.extracted_value,
        unit: c.unit || '',
        confidence: c.confidence,
        low_confidence: !!c.low_confidence,
        raw_text: c.raw_text || '',
        filled: false,
      };
    });
  }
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
  // 仍有来源时，露出右缘重开标签
  if (tab) tab.style.display = (window._sourceItems && window._sourceItems.length) ? 'block' : 'none';
};

function _renderSourcePanelBody() {
  var el = document.getElementById('sourcePanelBody');
  if (!el) return;
  var items = window._sourceItems || [];
  var meta = document.getElementById('sourcePanelMeta');
  if (!items.length) {
    if (meta) meta.textContent = t('尚无识别来源');
    el.innerHTML = '<div style="color:var(--text-muted);padding:16px 4px;line-height:1.7">' + t('尚无识别来源。点底部「重新识别」拍照或选择截图，识别结果会钉在这里供逐项点击回填。') + '</div>';
    return;
  }
  var filledN = items.filter(function(it) { return it.filled; }).length;
  if (meta) meta.textContent = t('已填 ') + filledN + ' / ' + items.length + t(' · 点识别值即填入');
  el.innerHTML = items.map(function(it, i) {
    var confPct = (it.confidence != null) ? Math.round(it.confidence * 100) + '%' : '';
    var confColor = it.low_confidence ? 'var(--warning)' : 'var(--text-muted)';
    var doneCls = it.filled ? ' source-item-done' : '';
    var valChip = '<button class="source-val-chip" ' + gwAction('tde.fillSourceItem', i) + ' title="' + t('点击填入对应字段') + '">' +
      escapeHtml(String(it.value)) + (it.unit ? ' <span style="color:var(--text-muted);font-size:0.85em">' + escapeHtml(it.unit) + '</span>' : '') +
      '</button>';
    return '<div class="source-item' + doneCls + '" id="sourceItem_' + i + '">' +
      '<div class="source-item-name">' + escapeHtml(it.field_name || it.field_code || '') +
        (it.low_confidence ? ' <span style="color:var(--warning);font-size:0.85em" title="' + t('识别置信度低，请核对') + '">' + t('低') + '</span>' : '') +
      '</div>' +
      '<div class="source-item-row">' + valChip +
        (confPct ? '<span style="color:' + confColor + ';font-size:calc(10px * var(--font-scale))">' + confPct + '</span>' : '') +
        (it.filled ? '<span class="source-item-check" title="' + t('已填入') + '">✓</span>' : '') +
      '</div>' +
      (it.raw_text ? '<div class="source-item-raw" title="' + escapeHtml(it.raw_text) + '">' + escapeHtml(it.raw_text) + '</div>' : '') +
    '</div>';
  }).join('');
}

// 按 field_code 把识别值写入屏上对应输入框，优先实测/当前列；找不到返回 false
function _fillFieldByCode(fieldCode, rawValue) {
  if (!fieldCode) return false;
  var sel = ['actual', 'current', 'prod-current', 'stage-current', 'average', 'setpoint']
    .map(function(col) { return '.grid-input[data-field-code="' + fieldCode + '"][data-col="' + col + '"]'; })
    .join(',') + ',[data-field-code="' + fieldCode + '"]';
  var inp = document.querySelector(sel);
  if (!inp || inp.tagName !== 'INPUT') return false;
  inp.value = String(rawValue).replace(/，/g, ',').replace(/－/g, '-');
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.dispatchEvent(new Event('change', { bubbles: true }));
  try { inp.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
  inp.classList.add('source-fill-flash');
  setTimeout(function() { inp.classList.remove('source-fill-flash'); }, 1200);
  return true;
}

window.fillSourceItem = function(i) {
  var it = (window._sourceItems || [])[i];
  if (!it) return;
  var ok = _fillFieldByCode(it.field_code, it.value);
  if (!ok) {
    showToast(t('未找到「') + (it.field_name || it.field_code) + t('」对应的输入框（可能未导入或被「只看未填」过滤）'), 'warning');
    return;
  }
  it.filled = true;
  _renderSourcePanelBody();
};

window.fillAllSourceItems = function() {
  var items = window._sourceItems || [];
  var filled = 0, missed = 0;
  items.forEach(function(it) {
    if (it.filled) return;
    if (_fillFieldByCode(it.field_code, it.value)) { it.filled = true; filled++; }
    else missed++;
  });
  _renderSourcePanelBody();
  if (filled > 0) {
    showToast(t('已填入 ') + filled + t(' 个识别值') + (missed ? '，' + missed + t(' 项未找到输入框') : '') + t('（来源标记，请核实后提交）'), missed ? 'warning' : 'success');
  } else if (missed > 0) {
    showToast(t('这些识别值都没找到对应输入框（可能未导入或被过滤）'), 'warning');
  } else {
    showToast(t('已无待填项'), 'info');
  }
};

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
    review_diagnosis:     { raw: '参考填', proc: '★必填（含实测值）', stage: '★建议填', prod: '★必填（含实测值）' }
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

  // ── Q2：本地专属补充资料（仅本地大模型可见，不脱敏、不外发；专家项，向导态隐藏标题）──
  html += '<div class="five-part-header ewz-expert-only" style="margin-top:12px;border-radius:var(--radius) var(--radius) 0 0;border:1px solid var(--border);cursor:pointer;user-select:none" ' + gwAction('tde.toggleLocalDocsSection') + '>' +
    '<span>' + t('本地专属补充资料 ') + '<span id="localDocsArrow" style="font-size:calc(12px * var(--font-scale))">▶</span>' +
    ' <span style="font-weight:400;font-size:calc(12px * var(--font-scale));color:var(--primary,#10B981)">' + t('（仅本地大模型可见 · 绝不外发云端）') + '</span></span>' +
  '</div>' +
  '<div id="localDocsSectionWrapper" style="display:none">' +
    '<div style="background:rgba(16,185,129,0.06);border:1px solid rgba(16,185,129,0.2);border-radius:8px;padding:14px;margin-bottom:12px">' +
      '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:10px">' +
        t('在此补充针对本次工况的额外背景资料，仅注入') + '<strong>' + t('本地大模型') + '</strong>' + t('上下文，云端不可见。') +
      '</p>' +
      // Q3：模式切换 Tab：新建笔记 / 选用知识库
      '<div style="display:flex;border-bottom:1px solid rgba(16,185,129,0.25);margin-bottom:10px;gap:0">' +
        '<button id="ldTabNew" class="btn btn-sm" style="border-radius:4px 4px 0 0;background:rgba(16,185,129,0.15);color:var(--primary);border:none;font-size:calc(12px * var(--font-scale));padding:5px 14px;display:inline-flex;align-items:center;gap:4px" ' + gwAction('tde.ldSwitchTab', 'new') + '>' + icon('edit',{size:13}) + ' ' + t('新建笔记') + '</button>' +
        '<button id="ldTabExist" class="btn btn-sm" style="border-radius:4px 4px 0 0;background:transparent;color:var(--text-muted);border:none;font-size:calc(12px * var(--font-scale));padding:5px 14px;display:inline-flex;align-items:center;gap:4px" ' + gwAction('tde.ldSwitchTab', 'exist') + '>' + icon('folder',{size:13}) + ' ' + t('引用知识库') + '</button>' +
      '</div>' +
      // 新建笔记面板
      '<div id="ldPanelNew">' +
        '<textarea id="localDocsText" rows="5" class="form-textarea" style="font-size:calc(12px * var(--font-scale));line-height:1.6;width:100%;resize:vertical" ' +
          'placeholder="' + t('如：今日 H-101 炉管结焦较重，实际出口温度比设定值低约 3℃…') + '"></textarea>' +
        '<div style="margin-top:8px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
          '<label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:calc(12px * var(--font-scale))">' +
            '<input type="checkbox" id="chkAddToKnowledge" style="cursor:pointer">' +
            '<span>' + t('同时加入全局知识库（下次可检索范例调用）') + '</span>' +
          '</label>' +
          '<select class="form-select" id="localDocsKbType" style="width:140px;min-height:32px;height:auto;padding-top:5px;padding-bottom:5px;font-size:calc(11px * var(--font-scale))">' +
            '<option value="sop">' + t('SOP操作规程') + '</option>' +
            '<option value="incident_review">' + t('事故复盘') + '</option>' +
            '<option value="maintenance_log">' + t('维修日志') + '</option>' +
            '<option value="other" selected>' + t('其他补充') + '</option>' +
          '</select>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('tde.saveLocalDocs', detail.task.id) + '>' + t('保存笔记') + '</button>' +
        '</div>' +
      '</div>' +
      // 引用知识库面板
      '<div id="ldPanelExist" style="display:none">' +
        '<div id="ldKbList" style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('加载中…') + '</div>' +
        '<div style="margin-top:8px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('勾选后，本次分析将把这些文档片段注入本地大模型上下文') + '</div>' +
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

// Q3：本地资料 Tab 切换（新建笔记 ↔ 引用知识库）
window.ldSwitchTab = function(tab) {
  var panelNew = document.getElementById('ldPanelNew');
  var panelExist = document.getElementById('ldPanelExist');
  var btnNew = document.getElementById('ldTabNew');
  var btnExist = document.getElementById('ldTabExist');
  if (!panelNew || !panelExist) return;
  if (tab === 'new') {
    panelNew.style.display = ''; panelExist.style.display = 'none';
    if (btnNew) { btnNew.style.background = 'rgba(16,185,129,0.15)'; btnNew.style.color = 'var(--primary)'; }
    if (btnExist) { btnExist.style.background = 'transparent'; btnExist.style.color = 'var(--text-muted)'; }
  } else {
    panelNew.style.display = 'none'; panelExist.style.display = '';
    if (btnNew) { btnNew.style.background = 'transparent'; btnNew.style.color = 'var(--text-muted)'; }
    if (btnExist) { btnExist.style.background = 'rgba(16,185,129,0.15)'; btnExist.style.color = 'var(--primary)'; }
    // 异步加载知识库文档列表
    ldLoadKbList();
  }
};

async function ldLoadKbList() {
  var el = document.getElementById('ldKbList');
  if (!el) return;
  el.innerHTML = '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + t('加载中…') + '</div>';
  try {
    var r = await window.api.knowledge.listDocs();
    var docs = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
    if (!docs.length) {
      el.innerHTML = '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + t('知识库暂无文档。请在「保密与审计中心→本地知识库」上传 SOP/HAZOP 文档。') + '</div>';
      return;
    }
    el.innerHTML = docs.map(function(d) {
      return '<label style="display:flex;align-items:flex-start;gap:8px;padding:6px 0;cursor:pointer;border-bottom:1px solid var(--border-light)">' +
        '<input type="checkbox" class="ldKbChk" value="' + escapeHtml(d.doc_uuid) + '" style="margin-top:2px;cursor:pointer">' +
        '<div>' +
          '<div style="font-size:calc(12px * var(--font-scale));font-weight:600">' + escapeHtml(d.title) + '</div>' +
          '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + escapeHtml((d.doc_type||'').toUpperCase()) +
            (d.related_device_codes ? ' · ' + escapeHtml(d.related_device_codes) : '') + '</div>' +
        '</div>' +
      '</label>';
    }).join('');
  } catch(e) {
    el.innerHTML = '<div style="color:var(--danger);font-size:calc(12px * var(--font-scale))">' + t('加载失败: ') + escapeHtml(e.message||'') + '</div>';
  }
}

// Q2：保存本地笔记（可选同时加入全局知识库）
window.saveLocalDocs = async function(taskId) {
  var text = ((document.getElementById('localDocsText') || {}).value || '').trim();
  var addToKb = (document.getElementById('chkAddToKnowledge') || {}).checked;
  var kbType = (document.getElementById('localDocsKbType') || {}).value || 'other';
  if (!text) { showToast(t('内容为空，无需保存'), 'warning'); return; }

  // 存为审计日志（关联任务），供分析时检索。
  // M-7 修复（2026-07-11）：改走窄用途 IPC task:saveLocalNotes（操作者由主进程取当前登录用户）；
  // 此前直调 audit 命名空间下并不存在的 writeAuditLog 方法，TypeError 被吞，审计从未写成功。
  try {
    await window.api.task.saveLocalNotes(taskId, text, kbType);
  } catch (_e) { console.warn('[saveLocalDocs] 笔记审计写入失败', _e); /* 不阻断 */ }

  // 若勾选，同时加入全局知识库
  if (addToKb && window.api.knowledge) {
    try {
      var task = { task_code: 'TASK-' + taskId };
      await window.api.knowledge.addDoc({
        doc_type: kbType,
        title: t('任务 #') + taskId + t(' 补充笔记（') + new Date().toLocaleDateString('zh-CN') + '）',
        content_full: text,
      });
      showToast(t('笔记已保存，并加入本地知识库 ✓'), 'success');
    } catch (_e) {
      showToast(t('笔记已保存（加入知识库失败：') + gwApiErr(_e, t('未知错误')) + '）', 'warning');
    }
  } else {
    showToast(t('本次笔记已保存（仅用于本次分析）'), 'success');
  }
};

window.scrollToTemplateCard = function() {
  var card = document.getElementById('editorTemplateCard');
  if (card) card.scrollIntoView({ behavior: 'smooth' });
};

// CogniGraph Phase 4：加载图谱节点到导入面板（按区域/工段/类型分组展示）
var _graphImportNodes = [];          // 当前工艺过滤后的 active 节点（全选/区域全选等基于此 DOM 渲染）
var _graphImportAllNodes = [];        // #9：全量 active 节点（按工艺过滤前的原始集合）
var _graphImportProcesses = [];       // #9：工艺定义列表（graph.listProcesses）
var _graphImportProcessCode = '';     // #9：当前选中工艺（''=全部工艺）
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
  review_diagnosis:     { source: true,  device: true,  sample: true,  sink: true  }  // 工艺实测 + 成品实测 + 中间检测 + 原料(参考)
};
var _GRAPH_IMPORT_CAT_LABEL = { source: '原料口', device: '工艺设备', sample: '采样点', sink: '产品口' };

function _graphImportRelevantCats(taskType) {
  return _TASK_TYPE_RELEVANT_IMPORT_CATS[taskType] || { source: true, device: true, sample: true, sink: true };
}

async function loadEditorGraphImportPanel(taskId, taskType, taskProcessCode, detail) {
  var panel = document.getElementById('editorGraphImportPanel');
  if (!panel) return;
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
    var nodes = (res && res.data) ? res.data : (Array.isArray(res) ? res : []);
    _graphImportAllNodes = nodes.filter(function(n) { return n && n.is_active; });
    if (_graphImportAllNodes.length === 0) {
      panel.innerHTML = '<span style="color:var(--text-secondary)">' + t('工艺图谱暂无节点，请先在「工艺图谱」页面建模，再回来导入。') + '</span>';
      return;
    }

    // #9：载入工艺定义并确定默认选中工艺
    try {
      var pr = await window.api.graph.listProcesses();
      _graphImportProcesses = (pr && pr.data) ? pr.data : (Array.isArray(pr) ? pr : []);
    } catch (_e) { _graphImportProcesses = []; }

    // 仅保留实际拥有 active 节点的工艺（避免选了空工艺看不到任何节点）
    var nodeProcSet = {};
    _graphImportAllNodes.forEach(function(n) { if (n.process_code) nodeProcSet[n.process_code] = 1; });
    _graphImportProcesses = _graphImportProcesses.filter(function(p) { return nodeProcSet[p.process_code]; });
    var distinctProcs = Object.keys(nodeProcSet);

    // 默认工艺：任务已落定工艺 → 锁定该工艺（1 任务=1 工艺，杜绝跨工艺串味）；
    // 否则若全图仅 1 个工艺有节点 → 默认该工艺；多工艺 → 默认「全部工艺」由用户自选。
    _graphImportProcessLocked = !!taskProcessCode && nodeProcSet[taskProcessCode] === 1;
    if (_graphImportProcessLocked) {
      _graphImportProcessCode = taskProcessCode;
    } else if (distinctProcs.length === 1) {
      _graphImportProcessCode = distinctProcs[0];
    } else {
      // 多工艺：优先采用「工艺图谱」页配置的默认工艺（若其确有节点），
      // 否则回退第一个工艺（按 sort_order，_graphImportProcesses 已排序）。
      // 不用「全部工艺」——否则跨工艺节点会一并默认勾选，导入时触发「单一工艺」阻断报错。
      var _defImportProc = '';
      try { var _defImportProcResult = await window.api.settingsControl.getPreference('graph_default_process_code'); _defImportProc = _defImportProcResult && _defImportProcResult.ok ? _defImportProcResult.data : _defImportProcResult; } catch (_e) { /* 读取失败回退 */ }
      if (_defImportProc && nodeProcSet[_defImportProc]) {
        _graphImportProcessCode = _defImportProc;
      } else {
        _graphImportProcessCode = (_graphImportProcesses[0] && _graphImportProcesses[0].process_code) || distinctProcs[0] || '';
      }
    }

    _renderGraphImportPanel();
  } catch (e) {
    panel.innerHTML = '<span style="color:var(--danger)">' + t('加载图谱失败: ') + escapeHtml((e && e.message) || '') + '</span>';
  }
}

// #9：按所选工艺过滤节点 —— 选中具体工艺时同时纳入未分类(NULL)节点
// （后端 importSubgraph 允许「单一工艺 + 未分类节点」混合导入，不会触发跨工艺阻断）。
function _graphImportFilterByProcess(nodes, pc) {
  if (!pc) return nodes; // 全部工艺
  return nodes.filter(function(n) { return n.process_code === pc || n.process_code == null; });
}

// #9：切换工艺范围 → 重新过滤并重渲面板
window._onGraphImportProcessChange = function(val) {
  if (_graphImportProcessLocked) return; // 锁定态忽略
  _graphImportProcessCode = val || '';
  _graphImportCatFilter = ''; // 切工艺时重置分类过滤
  _renderGraphImportPanel();
};

// #10：切换入口类型过滤芯片
window._onGraphImportCatFilterChange = function(cat) {
  _graphImportCatFilter = cat || '';
  _renderGraphImportPanel();
};

function _renderGraphImportPanel() {
  var panel = document.getElementById('editorGraphImportPanel');
  if (!panel) return;
  var taskType = _graphImportTaskType;
  try {
    _graphImportNodes = _graphImportFilterByProcess(_graphImportAllNodes, _graphImportProcessCode);

    // #9：工艺范围选择器（任务已落定工艺时锁定）
    var procOptions = '<option value="">' + t('全部工艺') + '</option>';
    _graphImportProcesses.forEach(function(p) {
      var sel = (_graphImportProcessCode === p.process_code) ? ' selected' : '';
      procOptions += '<option value="' + escapeHtml(p.process_code) + '"' + sel + '>' + escapeHtml(p.process_name) + '</option>';
    });
    var procSelectorHtml = '<div style="margin-bottom:8px;display:flex;align-items:center;gap:8px;font-size:calc(11px * var(--font-scale))">' +
      '<span style="color:var(--text-secondary);white-space:nowrap">' + t('工艺范围') + '</span>' +
      '<select id="graphImportProcessSelect" ' + gwAction.on('change', 'tde.onGraphImportProcessChange') + (_graphImportProcessLocked ? ' disabled' : '') +
        ' style="flex:1;min-width:0;padding:3px 6px;border:1px solid var(--border);border-radius:5px;background:var(--bg-secondary);color:var(--text-primary);font-size:calc(11px * var(--font-scale))">' +
        procOptions + '</select>' +
      (_graphImportProcessLocked ? '<span style="color:var(--text-muted);white-space:nowrap;display:inline-flex;align-items:center" title="' + t('本任务已绑定工艺，一个任务只能导入单一工艺的子图') + '">' + icon('lock',{size:12}) + '</span>' : '') +
      '</div>';

    if (_graphImportNodes.length === 0) {
      panel.innerHTML = procSelectorHtml +
        '<span style="color:var(--text-secondary)">' + t('当前工艺范围下暂无可导入节点，请切换工艺范围或先在「工艺图谱」页面建模。') + '</span>';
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
          var shown = (n.node_code ? n.node_code + ' ' : '') + escapeHtml(n.display_name);
          html += '<label class="graph-import-node-label" data-relevant="' + (isRelevant ? '1' : '0') + '" data-imported="' + (alreadyImported ? '1' : '0') + '" data-cat="' + cat + '" style="display:flex;align-items:center;gap:4px;' +
            (alreadyImported ? 'cursor:not-allowed' : 'cursor:pointer') + ';padding:3px 8px;border-radius:12px;' +
            'border:1px solid var(--border);font-size:calc(11px * var(--font-scale));white-space:nowrap;user-select:none' +
            (dim ? ';opacity:.4' : '') + '">' +
            '<input type="checkbox" class="graph-import-node-chk" data-node-id="' + n.node_id + '" data-relevant="' + (isRelevant ? '1' : '0') + '" data-imported="' + (alreadyImported ? '1' : '0') + '" ' +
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
    if (restrictToRelevant && chk.dataset.relevant === '0') return;
    chk.checked = checked;
  });
};

window.selectAllGraphImportNodes = function(checked) {
  // 「全选/全不选」尊重当前的"只看本任务所需"过滤：开关开启时只对可见（相关）节点生效
  var onlyRelevant = document.getElementById('graphImportRelevanceToggle');
  var restrictToRelevant = !onlyRelevant || onlyRelevant.checked;
  document.querySelectorAll('.graph-import-node-chk').forEach(function(chk) {
    if (chk.disabled || chk.dataset.imported === '1') return; // 已导入节点禁选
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
  var checks = document.querySelectorAll('.graph-import-node-chk:checked');
  if (checks.length === 0) { showToast(t('请至少勾选一个节点'), 'warning'); return; }
  var nodeIds = Array.from(checks).map(function(c) { return c.dataset.nodeId; });
  showToast(t('正在从图谱导入节点数据（') + nodeIds.length + t(' 个节点）…'), 'info');
  try {
    var result = await window.api.process.importSubgraph(taskId, nodeIds);
    if (result && result.success) {
      var c = result.counts || {};
      var summary = [];
      if (c.areas) summary.push(c.areas + t(' 个区域'));
      if (c.units) summary.push(c.units + t(' 个工艺单元'));
      if (c.raw_materials) summary.push(c.raw_materials + t(' 种原料'));
      if (c.products) summary.push(c.products + t(' 项产品指标'));
      if (c.metrics) summary.push(c.metrics + t(' 个测点'));
      var skippedNote = (c.skipped_nodes ? t('（') + c.skipped_nodes + t(' 个节点已导入，已跳过）') : '');
      showToast(t('图谱导入完成：') + (summary.join('、') || t('无新增数据')) + skippedNote, 'success');
      if (_wizardActive) _wizardStep = 2; // 向导：导入完成后自动进入「录入数据」步
      await renderTaskDataEditor();
    } else {
      showToast(t('导入失败: ') + gwApiErr(result, t('未知错误')), 'error');
    }
  } catch (e) { showToast(t('导入失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// P0-A4 工况事件：9 种类型枚举 + 严重度
var _EVT_TYPES = {
  drum_switch: '切鼓', feed_change: '进料调整', steam_adjust: '蒸汽调节',
  quench: '急冷', power_dip: '电网波动', shutdown: '停车',
  startup: '开车', instrument_fault: '仪表故障', other: '其他',
};
var _EVT_SEV = { info: '一般', warning: '警告', critical: '严重' };
var _EVT_SEV_CLS = { info: 'tag-success', warning: 'tag-warning', critical: 'tag-danger' };

// 图谱节点缓存（供受影响节点多选）
var _evtNodeCache = null;

async function _loadEvtNodes() {
  if (_evtNodeCache) return _evtNodeCache;
  try {
    var nodes = await window.api.graph.listNodes();
    _evtNodeCache = (nodes || []).filter(function(n) { return !n.is_active === false || n.is_active !== 0; });
    return _evtNodeCache;
  } catch { return []; }
}

async function loadEditorEvents(taskId) {
  var el = document.getElementById('editorEvents');
  if (!el) return;
  try {
    var r = await window.api.event.list({ taskId: taskId, includeDeviceLevel: true });
    var events = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
    var nodes = await _loadEvtNodes();
    el.innerHTML = renderEditorEventsList(taskId, events, nodes);
  } catch (e) {
    el.innerHTML = '<div style="color:var(--danger);font-size:calc(12px * var(--font-scale))">' + t('加载失败: ') + escapeHtml((e && e.message) || '') + '</div>';
  }
}

function _evtNodeSelectHtml(nodes) {
  if (!nodes || nodes.length === 0) return '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('（无图谱节点，请先在工艺组态建图）') + '</span>';
  var html = '<select id="evtAffectedNodes" multiple class="form-select" style="height:64px;font-size:calc(11px * var(--font-scale));width:200px">';
  nodes.forEach(function(n) {
    html += '<option value="' + escapeHtml(n.node_id || n.id) + '">' + escapeHtml(n.display_name || n.node_code || n.node_id) + '</option>';
  });
  return html + '</select>';
}

function renderEditorEventsList(taskId, events, nodes) {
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
        _evtNodeSelectHtml(nodes) +
      '</div>' +
      '<div class="form-group" style="margin:0;align-self:flex-end">' +
        '<button class="btn btn-primary btn-sm" style="height:30px" ' + gwAction('tde.addEditorEvent', taskId) + '>+ ' + t('添加') + '</button>' +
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
  var evtType    = document.getElementById('evtType').value;
  var evtDesc    = (document.getElementById('evtDesc').value || '').trim();
  var startedAt  = document.getElementById('evtStartedAt').value;
  var endedAt    = (document.getElementById('evtEndedAt').value || '').trim();
  var severity   = document.getElementById('evtSeverity').value;
  if (!startedAt) { showToast(t('请填写开始时间'), 'error'); return; }

  // 收集受影响节点
  var affectedIds = [];
  var nodesEl = document.getElementById('evtAffectedNodes');
  if (nodesEl) {
    for (var i = 0; i < nodesEl.options.length; i++) {
      if (nodesEl.options[i].selected) affectedIds.push(nodesEl.options[i].value);
    }
  }

  // datetime-local → ISO（加 :00 秒）
  var toISO = function(v) { return v ? v.replace('T', ' ') + ':00' : null; };

  var _tok = await requestEventEditToken();
  if (!_tok) return; // 用户取消验证
  try {
    var r = await window.api.event.create({
      task_id:                taskId,
      event_type:             evtType,
      description:            evtDesc || null,
      started_at:             toISO(startedAt),
      ended_at:               endedAt ? toISO(endedAt) : null,
      severity:               severity,
      affected_node_ids_json: affectedIds.length > 0 ? JSON.stringify(affectedIds) : null,
    }, _tok);
    if (r && r.ok === false) {
      if (r.errorCode === 'CAPABILITY_REQUIRED' || r.errorCode === 'CAPABILITY_EXPIRED') clearEventEditTokenCache();
      throw new Error(gwApiErr(r, t('添加失败')));
    }
    showToast(t('事件已添加'), 'success');
    loadEditorEvents(taskId);
  } catch (e) { showToast(t('添加失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.deleteEditorEvent = function(eventId, taskId) {
  showModal(t('确认删除事件'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认删除该工况事件记录？此操作不可恢复。') + '</div>',
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('tde.confirmDeleteEditorEvent', eventId, taskId) + '>' + t('确认删除') + '</button>'
  );
};

window._doDeleteEditorEvent = async function(eventId, taskId) {
  var _tok = await requestEventEditToken();
  if (!_tok) return; // 用户取消验证
  try {
    var r = await window.api.event.delete(eventId, _tok);
    if (r && r.ok === false) {
      if (r.errorCode === 'CAPABILITY_REQUIRED' || r.errorCode === 'CAPABILITY_EXPIRED') clearEventEditTokenCache();
      throw new Error(gwApiErr(r, t('删除失败')));
    }
    showToast(t('事件已删除'), 'success');
    loadEditorEvents(taskId);
  } catch (e) { showToast(t('删除失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

async function loadEditorDataQualityFlags(taskId, detail) {
  var el = document.getElementById('editorDataQuality');
  if (!el) return;
  try {
    var flags = await window.api.process.listDataQualityFlags(taskId);
    el.innerHTML = renderEditorDataQualityList(taskId, flags, detail);
  } catch (e) {
    el.innerHTML = '<div style="color:var(--danger);font-size:calc(12px * var(--font-scale))">' + t('加载失败: ') + escapeHtml(e.message || '') + '</div>';
  }
}

function renderEditorDataQualityList(taskId, flags, detail) {
  // 从 detail 收集当前任务所有可选字段
  var fieldOptions = '<option value="">' + t('— 选择字段 —') + '</option>';
  var catLabels = { raw_material: '原料', metric: '工艺', result: '结果', product: '产品' };
  var allFields = [];
  if (detail) {
    (detail.raw_material_metrics || []).forEach(function(m) { allFields.push({ code: m.field_code, name: m.field_name, cat: 'raw_material' }); });
    (detail.process_metric_values || []).forEach(function(m) { allFields.push({ code: m.field_code, name: m.field_name, cat: 'metric' }); });
    (detail.stage_result_values || []).forEach(function(r) { allFields.push({ code: r.result_code, name: r.result_name, cat: 'result' }); });
    (detail.product_result_values || []).forEach(function(p) { allFields.push({ code: p.field_code, name: p.field_name, cat: 'product' }); });
    allFields.forEach(function(f) {
      fieldOptions += '<option value="' + escapeHtml(f.code) + '">[' + t(catLabels[f.cat] || f.cat) + '] ' + escapeHtml(f.name) + ' (' + escapeHtml(f.code) + ')</option>';
    });
  }

  // #12：无任何可选字段时（任务尚未从工艺图谱导入装置结构），下拉为空会被误判为 bug。
  //      给出明确指引——先导入图谱再回来标记字段，而非甩一个空下拉。
  if (allFields.length === 0) {
    return '<div class="empty-state" style="padding:16px;background:var(--bg-secondary);border-radius:6px">' +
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
      '<input class="form-input form-input-sm" id="dqNote" placeholder="' + t('描述质量问题') + '" style="height:30px;font-size:calc(12px * var(--font-scale))">' +
    '</div>' +
    '<div class="form-group" style="margin:0;width:100px">' +
      '<label class="form-label" style="font-size:calc(12px * var(--font-scale))">' + t('受影响时长(分)') + '</label>' +
      '<input class="form-input form-input-sm" id="dqDuration" type="number" placeholder="' + t('可选') + '" style="height:30px;font-size:calc(12px * var(--font-scale))">' +
    '</div>' +
    '<div class="form-group" style="margin:0">' +
      '<label class="form-label" style="font-size:calc(12px * var(--font-scale))">&nbsp;</label>' +
      '<button class="btn btn-primary btn-sm" style="height:30px" ' + gwAction('tde.addEditorDataQualityFlag', taskId) + '>' + t('+ 标记') + '</button>' +
    '</div>' +
  '</div>';

  if (!flags || flags.length === 0) {
    return addForm + '<div class="empty-state" style="padding:16px"><p style="font-size:calc(12px * var(--font-scale))">' + t('暂无数据质量标记') + '</p></div>';
  }

  var typeLabel = { sensor_drift: '读数不稳/估算', missing: '数据缺失', outlier: '疑似异常值', calibration_error: '仪器偏差', other: '其他' };

  // #36：构建 field_code → field_name 映射，标记表同时展示中文名称
  var fieldNameMap = {};
  if (detail) {
    (detail.raw_material_metrics || []).forEach(function(m) { if (m.field_code) fieldNameMap[m.field_code] = m.field_name; });
    (detail.process_metric_values || []).forEach(function(m) { if (m.field_code) fieldNameMap[m.field_code] = m.field_name; });
    (detail.stage_result_values || []).forEach(function(r) { if (r.result_code) fieldNameMap[r.result_code] = r.result_name; });
    (detail.product_result_values || []).forEach(function(p) { if (p.field_code) fieldNameMap[p.field_code] = p.field_name; });
  }

  var table = '<table class="data-table" style="font-size:calc(12px * var(--font-scale))"><thead><tr>' +
    '<th>' + t('字段名称') + '</th><th>' + t('字段编码') + '</th><th>' + t('质量类型') + '</th><th>' + t('说明') + '</th><th class="col-num">' + t('受影响时长(分)') + '</th>' +
  '</tr></thead><tbody>';
  flags.forEach(function(f) {
    var fName = fieldNameMap[f.field_code] || '-';
    table += '<tr>' +
      '<td style="text-align:left">' + escapeHtml(fName) + '</td>' +
      '<td class="mono" style="text-align:left">' + escapeHtml(f.field_code) + '</td>' +
      '<td><span class="tag tag-warning">' + escapeHtml(t(typeLabel[f.quality_type]) || f.quality_type) + '</span></td>' +
      '<td>' + escapeHtml(f.quality_note || '-') + '</td>' +
      '<td class="mono-num">' + (f.affected_duration_minutes != null ? f.affected_duration_minutes : '-') + '</td>' +
    '</tr>';
  });
  table += '</tbody></table>';
  return addForm + table;
}

window.addEditorDataQualityFlag = async function(taskId) {
  var fieldCode = document.getElementById('dqFieldCode').value.trim();
  var qualType = document.getElementById('dqType').value;
  var note = document.getElementById('dqNote').value.trim();
  var duration = document.getElementById('dqDuration').value;
  if (!fieldCode) { showToast(t('请先选择字段'), 'error'); return; }
  try {
    await window.api.process.saveDataQualityFlag(taskId, {
      field_code: fieldCode, quality_type: qualType,
      quality_note: note || null,
      affected_duration_minutes: safeParseFloat(duration)
    });
    showToast(t('质量标记已添加'), 'success');
    // 保留 detail 引用重新渲染（从全局 currentEditTaskId 重新获取 detail）
    var detailForReload = null;
    try { detailForReload = await window.api.task.getDetail(taskId); } catch (e) {}
    loadEditorDataQualityFlags(taskId, detailForReload);
  } catch (e) { showToast(t('添加失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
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
  review_diagnosis:     { source: 'suggested', sample: 'suggested', sink: 'required' }
};
// 工艺区（proc）填写要求按任务类型
var _EDITOR_PROC_REQUIREMENT = {
  target_achievement:   'required',
  current_optimization: 'required',
  raw_material_reverse: 'required',
  process_reverse:      'na',
  review_diagnosis:     'required'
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
        var rmInput = '<input class="form-input form-input-sm" inputmode="decimal" value="' + escapeHtml(m.value_number !== null ? String(m.value_number) : (m.value_text || '')) + '" data-metric-id="' + m.id + '" data-field-code="' + (m.field_code || '') + '" data-tde-in="raw" data-tde-id="' + m.id + '" data-tde-focussel="1" placeholder="' + t('' + (isReverse ? '可选，填约束边界' : '') + '') + '">';
        var _srm = fieldSafeRange(m.field_code);
        var _srmSpan = (_srm.min != null || _srm.max != null) ? '<span style="font-size:calc(10px*var(--font-scale));color:var(--text-muted)">[' + (_srm.min != null ? _srm.min : '') + '–' + (_srm.max != null ? _srm.max : '') + ']</span>' : '';
        var nameHtml = escapeHtml(m.field_name);
        var metaHtml = _fieldClsBadge(m.field_code) + _graphNodeTag(m.field_code) + _srmSpan + window.TaskFieldEvidenceBadges.render(detail && detail.task && detail.task.id, 'task_raw_material_metric_value', m.id, m.field_code, m.field_name) +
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
                      '<select class="form-input form-input-sm" style="width:140px"' +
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
                window.TaskFieldEvidenceBadges.render(detail && detail.task && detail.task.id, 'task_process_metric_value', m.id, m.field_code, m.field_name) +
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
                    '<input class="form-input form-input-sm grid-input" style="width:100%" data-col="actual" data-rid="' + m.id + '" data-field-code="' + m.field_code + '"' + minAttr + maxAttr + rangeHint + ' value="' + (m.actual_value != null ? m.actual_value : '') + '" data-tde-in="metric" data-tde-id="' + m.id + '" data-tde-arg="actual" data-tde-focussel="1">' +
                    syncBtn +
                  '</div></div>' +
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
    var sc = '<input class="form-input form-input-sm grid-input" data-col="stage-current" data-field-code="' + (r.result_code || '') + '" value="' + (r.current_value_number != null ? r.current_value_number : '') + '" data-tde-in="stage" data-tde-id="' + r.id + '" data-tde-arg="current" data-tde-focussel="1">';
    var stg = '<input class="form-input form-input-sm grid-input" data-col="stage-target" data-field-code="' + (r.result_code || '') + '" value="' + (r.target_value_number != null ? r.target_value_number : '') + '" data-tde-in="stage" data-tde-id="' + r.id + '" data-tde-arg="target" data-tde-focussel="1">';
    var nameHtml = escapeHtml(r.result_name);
    var metaHtml = _fieldClsBadge(r.result_code) + _graphNodeTag(r.result_code) + window.TaskFieldEvidenceBadges.render(detail && detail.task && detail.task.id, 'task_stage_result_value', r.id, r.result_code, r.result_name);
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
    var pc = '<input class="form-input form-input-sm grid-input" data-col="prod-current" data-field-code="' + (p.field_code || '') + '" value="' + (p.current_value_number != null ? p.current_value_number : '') + '" data-tde-in="prod" data-tde-id="' + p.id + '" data-tde-arg="current" data-tde-focussel="1">';
    var ptg = '<input class="form-input form-input-sm grid-input" data-col="prod-target" data-field-code="' + (p.field_code || '') + '" value="' + (p.target_value_number != null ? p.target_value_number : '') + '" data-tde-in="prod" data-tde-id="' + p.id + '" data-tde-arg="target" data-tde-focussel="1">';
    var _srp = fieldSafeRange(p.field_code);
    var _srpSpan = (_srp.min != null || _srp.max != null) ? '<span style="font-size:calc(10px*var(--font-scale));color:var(--text-muted)">[' + (_srp.min != null ? _srp.min : '') + '–' + (_srp.max != null ? _srp.max : '') + ']</span>' : '';
    var nameHtml = escapeHtml(p.field_name);
    var metaHtml = _fieldClsBadge(p.field_code) + _graphNodeTag(p.field_code) + _srpSpan + window.TaskFieldEvidenceBadges.render(detail && detail.task && detail.task.id, 'task_product_result_value', p.id, p.field_code, p.field_name) +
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
  showModal(t('从本任务移除指标'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认从本任务移除指标「') + escapeHtml(fieldName) + t('」？') + '<br>' +
    '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('移除后本任务不再要求填写该指标、不纳入提交。此操作仅影响当前任务实例，不会删除或解绑工艺图谱中的字段绑定。') + '</span></div>',
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('tde.confirmRemoveProductResultField', id) + '>' + t('确认移除') + '</button>'
  );
};

window._doRemoveProductResultField = async function(id) {
  try {
    await window.api.process.deleteProductResultValue(id);
    showToast(t('指标已从本任务移除'), 'success');
    renderTaskDataEditor();
  } catch (e) { showToast(t('移除失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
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

// ── 提交审核：草稿 → ready_for_review ──
window.submitTaskForReview = async function(taskId) {
  // blur 当前焦点确保 onchange 触发（数据落库后再做衡算校验）
  var focused = document.activeElement;
  if (focused && (focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA')) {
    focused.blur();
    await new Promise(function(resolve) { setTimeout(resolve, 80); });
  }
  // P0-D4：提交前自动跑一次物料衡算校正（只警告不阻断）。有不平衡则二次确认后再提交。
  try {
    var bal = await window.runTaskBalanceCheck(taskId, false);
    if (bal && bal.violations && bal.violations.length > 0) {
      showConfirmModal(
        t('物料衡算发现 {n} 处不平衡（仅供复核，不阻断提交）。是否仍提交审核？', { n: bal.violations.length }),
        function() { _doSubmitTaskForReview(taskId); }
      );
      return; // 等用户确认；取消则停留在编辑器复核
    }
  } catch (_e) { /* 衡算校验异常不阻断提交 */ }
  await _doSubmitTaskForReview(taskId);
};

async function _doSubmitTaskForReview(taskId) {
  try {
    await window.api.task.transition(taskId, 'ready_for_review', currentOperatorName);
    showToast(t('任务已提交审核！'), 'success');
    // 先退出编辑器全屏（恢复侧边栏，避免脱敏预览/外发流程结束后用户被锁在
    // editor-fullscreen 页面、侧边栏隐藏无法返回其他页面 —— issue #2），
    // 再弹出脱敏预览。脱敏预览是模态框，切到任务中心后照常弹出。
    if (typeof switchPage === 'function') switchPage('page-task-center');
    setTimeout(function() { openDesensPreview(taskId); }, 300);
  } catch (e) {
    showToast(t('提交失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
}

window.saveTaskDataEditor = async function(taskId) {
  var btn = document.getElementById('editorSaveAllBtn');
  if (btn) { btn.disabled = true; btn.textContent = t('保存中…'); }
  // 触发当前焦点输入框的 blur，确保 onchange 已执行
  var focused = document.activeElement;
  if (focused && (focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA')) {
    focused.blur();
    await new Promise(function(resolve) { setTimeout(resolve, 150); });
  }
  // 重新渲染整页（会重拉数据库最新数据，刷新 Stepper & 横幅，显示提交按钮）
  await renderTaskDataEditor();
  showToast(t('数据已保存'), 'success');
  // 保存后滚动到「立即提交审核」横幅，确保按钮可见
  setTimeout(function() {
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
  showModal(t('确认删除原料'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认删除该条原料及其所有检验指标数据？') + '<br>' +
    '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('删除后不可恢复。') + '</span></div>',
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('tde.confirmDeleteRawMaterial', id) + '>' + t('确认删除') + '</button>'
  );
};

window._doDeleteRawMaterial = async function(id) {
  try {
    await window.api.process.deleteRawMaterial(id);
    showToast(t('原料已删除'), 'success');
    renderTaskDataEditor();
  } catch (e) { showToast(t('删除失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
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
  showModal(t('确认删除装置区域'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认删除该装置区域及其下所有工段、操作单元和指标数据？') + '<br>' +
    '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('删除后不可恢复。') + '</span></div>',
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('tde.confirmDeleteDeviceArea', id) + '>' + t('确认删除') + '</button>'
  );
};

window._doDeleteDeviceArea = async function(id) {
  try {
    await window.api.process.deleteDeviceArea(id);
    showToast(t('装置区域已删除'), 'success');
    renderTaskDataEditor();
  } catch (e) { showToast(t('删除失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// #14②：区级删除——原料/中间产物/产品质量三区清空该任务下对应数据（与装置区域删除一致）。
var _SECTION_LABELS = { raw: '原料条件', stage: '中间产物', product: '产品质量' };
window.clearTaskSection = function(taskId, section) {
  var label = t(_SECTION_LABELS[section] || section);
  showModal(t('确认删除'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认清空本任务「{label}」区的全部数据？', { label: label }) + '<br>' +
    '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('删除后不可恢复，如需重新录入可从「工艺图谱」重新导入。') + '</span></div>',
    '<button class="btn btn-outline" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('tde.confirmClearTaskSection', taskId, section) + '>' + t('确认删除') + '</button>'
  );
};

window._doClearTaskSection = async function(taskId, section) {
  try {
    await window.api.process.clearTaskSection(taskId, section);
    showToast(t('{label}区数据已清空', { label: t(_SECTION_LABELS[section] || section) }), 'success');
    renderTaskDataEditor();
  } catch (e) { showToast(t('删除失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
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

window.updateMetricValue = async function(id, val) {
  try {
    var numVal = val === '' ? null : parseFloat(val);
    var isNum = val !== '' && !isNaN(numVal);
    if (isNum) {
      await window.api.process.updateRawMaterialMetricValue(id, { value_number: numVal, value_text: null });
    } else {
      await window.api.process.updateRawMaterialMetricValue(id, { value_number: null, value_text: val || null });
    }
    if (currentEditTaskId) scheduleStepperRefresh(currentEditTaskId);
  } catch (e) { /* silently fail */ }
};

window.updateMetricNumeric = async function(id, field, val) {
  try {
    var numVal = val === '' ? null : parseFloat(val);
    await window.api.process.updateMetricValue(id, { [field + '_value']: numVal });
    if (currentEditTaskId) scheduleStepperRefresh(currentEditTaskId);
  } catch (e) { /* silently fail */ }
};

window.updateMetricExternalSend = async function(id, checked) {
  try {
    await window.api.process.updateMetricValue(id, { is_external_send: checked ? 1 : 0 });
    // 五.2：外发标记决定提交就绪度的「至少一个字段允许外发」必填项，需即时重算 stepper
    if (currentEditTaskId) scheduleStepperRefresh(currentEditTaskId);
  } catch (e) { showToast(t('保存外发设置失败'), 'error'); }
};

/**
 * 保存单个时序字段（value_t_minus_1 / value_t_minus_2 / current_value /
 * sample_interval_mins / operator_trend_tag）。
 * 复用现有 process:updateMetricValue IPC（动态字段 UPDATE）。
 */
window.updateTemporalMetric = async function(id, field, val) {
  try {
    var payload;
    if (field === 'operator_trend_tag') {
      payload = { operator_trend_tag: val === '' ? null : val };
    } else if (field === 'sample_interval_mins') {
      var intVal = parseInt(val, 10);
      payload = { sample_interval_mins: isNaN(intVal) || intVal <= 0 ? 120 : intVal };
    } else {
      var numVal = val === '' ? null : parseFloat(val);
      payload = {};
      payload[field] = numVal;
    }
    await window.api.process.updateMetricValue(id, payload);
    // 更新时序指示灯颜色
    var btn = document.getElementById('tdeTemporalBtn-' + id);
    if (btn) {
      var dot = btn.querySelector('span');
      if (dot) dot.style.background = 'var(--color-status-info,#3B82F6)';
    }
    // 五.2：T₀ 当前值等时序录入也影响完成度，即时重算 stepper
    if (currentEditTaskId) scheduleStepperRefresh(currentEditTaskId);
  } catch (e) { /* silently fail */ }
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
  // 默认锚点 = 当前本地时刻（datetime-local 格式）
  var now = new Date();
  var p = function(n) { return String(n).padStart(2, '0'); };
  var nowLocal = now.getFullYear() + '-' + p(now.getMonth() + 1) + '-' + p(now.getDate()) + 'T' + p(now.getHours()) + ':' + p(now.getMinutes());
  showModal(
    t('从历史库取时序'),
    '<div style="display:flex;flex-direction:column;gap:10px">' +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
        t('对每个工艺参数字段，按锚点时刻 T₀ 与间隔从历史库最近邻取值（容差 ±15 分钟），自动填入 T₀ / T-1 / T-2 三列。查不到的字段留空。历史库数据来自「数据导入中心」。') +
      '</div>' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + t('锚点时刻 T₀') + '</label>' +
        '<input id="histBackfillT0" type="datetime-local" class="gw-input mono" value="' + nowLocal + '" style="width:200px"></div>' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + t('采样间隔（分钟）') + '</label>' +
        '<input id="histBackfillInterval" class="gw-input mono" value="120" style="width:100px" data-tde-focussel="1"></div>' +
    '</div>',
    '<button class="gw-btn" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="gw-btn gw-btn-primary" ' + gwAction('tde.doHistorianBackfill') + '>' + t('回填') + '</button>'
  );
};

window.doHistorianBackfill = async function() {
  var taskId = currentEditTaskId;
  if (!taskId) return;
  var t0 = (document.getElementById('histBackfillT0') || {}).value || '';
  var interval = parseFloat((document.getElementById('histBackfillInterval') || {}).value || '120') || 120;
  if (!t0) { showToast(t('请选择锚点时刻'), 'error'); return; }
  closeModal();
  var detail;
  try { detail = await window.api.task.getDetail(taskId); } catch (e) { showToast(t('读取任务数据失败'), 'error'); return; }
  var metrics = (detail && detail.process_metric_values) || [];
  var codes = [];
  metrics.forEach(function(m) { if (m.field_code && codes.indexOf(m.field_code) < 0) codes.push(m.field_code); });
  if (codes.length === 0) { showToast(t('本任务没有任何工艺参数字段'), 'error'); return; }
  var r = await window.api.historian.queryTemporal(codes, t0 + ':00', interval);
  if (!r.ok) { showToast(gwApiErr(r, t('历史库查询失败')), 'error'); return; }
  var data = r.data || {};
  // ⚠ 三个计数必须分开：写库失败与「历史库无数据」是两回事，合并计数会把写入失败
  // 伪装成「历史库没这个时刻」上报给用户（2026-07-18 修复，勿再合并）。
  var filled = 0, noData = 0, failed = 0;
  var failedCodes = [];
  for (var i = 0; i < metrics.length; i++) {
    var m = metrics[i];
    var hit = data[m.field_code];
    if (!hit) { noData++; continue; }   // 历史库整字段无返回，同样属「无数据」，此前漏计导致提示少报
    // 只写查到的列，查不到的保留原值（不覆盖为 null）
    var payload = {};
    if (hit.t0 != null) payload.current_value = hit.t0;
    if (hit.t_minus_1 != null) payload.value_t_minus_1 = hit.t_minus_1;
    if (hit.t_minus_2 != null) payload.value_t_minus_2 = hit.t_minus_2;
    payload.sample_interval_mins = Math.round(interval);
    if (hit.t0 == null && hit.t_minus_1 == null && hit.t_minus_2 == null) { noData++; continue; }
    try {
      await window.api.process.updateMetricValue(m.id, payload);
      filled++;
    } catch (e) {
      failed++;
      failedCodes.push(m.field_code);
      console.error('[historianBackfill] 字段写入失败', m.field_code, e);
    }
  }
  if (filled > 0) {
    renderTaskDataEditor(); // 重新渲染显示回填值
    if (failed > 0) {
      // 有成功也有失败：必须显式告知失败数，不能只报成功
      showToast(t('已回填 {n} 个字段，但 {f} 个字段写入失败（{m} 个字段历史库无数据）', { n: filled, f: failed, m: noData }), 'error');
    } else {
      showToast(t('已回填 {n} 个字段的时序数据（{m} 个字段历史库无对应时刻数据）', { n: filled, m: noData }), 'success');
    }
  } else if (failed > 0) {
    // 一个都没写进去且有写库失败——绝不能报成「历史库没数据」
    showToast(t('回填失败：{f} 个字段写入数据库时出错，请查看日志后重试', { f: failed }), 'error');
  } else {
    showToast(t('历史库中没有任何字段在该时刻附近（±15 分钟）有数据，请确认已在「数据导入中心」导入对应时间段'), 'error');
  }
};

window.updateRawMaterialMetricExternalSend = async function(id, checked) {
  try {
    await window.api.process.updateRawMaterialMetricValue(id, { is_external_send: checked ? 1 : 0 });
    // 五.2：原料检验字段的外发标记同样计入提交就绪度，需即时重算 stepper
    if (currentEditTaskId) scheduleStepperRefresh(currentEditTaskId);
  } catch (e) { showToast(t('保存外发设置失败'), 'error'); }
};

window.checkInputRange = function(input) {
  var box = input.closest ? input.closest('.value-unit-box') : null;
  var val = parseFloat(input.value);
  var empty = (input.value === '' || isNaN(val));
  var minAttr = input.getAttribute('data-min');
  var maxAttr = input.getAttribute('data-max');
  var outOfRange = !empty && (
    (minAttr !== null && minAttr !== '' && val < parseFloat(minAttr)) ||
    (maxAttr !== null && maxAttr !== '' && val > parseFloat(maxAttr))
  );
  // 旧类（联动行背景/极值文字），保留以不破坏既有双通道
  input.classList.toggle('input-out-of-range', outOfRange);
  // 红绿校验态：空=中性 / 有效=绿 / 越界=红（输入框 + 合体盒子同步）
  input.classList.remove('vu-valid', 'vu-invalid');
  if (box) box.classList.remove('vu-valid', 'vu-invalid');
  if (!empty) {
    var cls = outOfRange ? 'vu-invalid' : 'vu-valid';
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
      try { window.checkInputRange(inp); } catch (e) {}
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
  var bad = container.querySelector('.grid-input.vu-invalid');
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
function _getVisibleColInputs(colName) {
  return Array.from(document.querySelectorAll('.grid-input[data-col="' + colName + '"]')).filter(function(inp) {
    // 卡片/表格结构通用：offsetParent 为 null 即被单区聚焦 pane / 「只看未填」/ 时序折叠隐藏，
    // 一律排除（装置区已改字段卡，不再有 tr 可依赖）。
    return inp.offsetParent !== null;
  });
}

// 输入框是否真实可见（未被 pane 单区聚焦或 display:none 隐藏）；键盘漫游据此跳过隐藏框
function _isEditorInputVisible(el) {
  return !!(el && el.offsetParent !== null);
}

function _doGridPaste(anchor, grid) {
  var anchorCol = anchor.getAttribute('data-col');
  var anchorColIdx = _GRID_COL_ORDER.indexOf(anchorCol);
  if (anchorColIdx === -1) return;

  var anchorColInputs = _getVisibleColInputs(anchorCol);
  var anchorRowIdx = anchorColInputs.indexOf(anchor);
  if (anchorRowIdx === -1) return;

  var filled = 0, skipped = 0;
  for (var dr = 0; dr < grid.length; dr++) {
    var clipRow = grid[dr];
    for (var dc = 0; dc < clipRow.length; dc++) {
      var targetColName = _GRID_COL_ORDER[anchorColIdx + dc];
      if (!targetColName) continue;
      var colInputs = _getVisibleColInputs(targetColName);
      var target = colInputs[anchorRowIdx + dr];
      if (!target) continue;

      var raw = clipRow[dc].trim();
      // 替换中文全角数字标点（逗号/负号/小数点）
      raw = raw.replace(/，/g, ',').replace(/－/g, '-').replace(/。/g, '.').replace(/,/g, '');
      var num = parseFloat(raw);
      if (isNaN(num)) { skipped++; continue; }

      target.value = String(num);
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
      filled++;
    }
  }
  showToast(t('已粘贴 {n} 个值（跳过 {m} 个非数值）', { n: filled, m: skipped }), filled > 0 ? 'success' : 'warning');
}

window._editorPasteHandler = function(e) {
  var anchor = e.target;
  if (!anchor || !anchor.classList || !anchor.classList.contains('grid-input')) return;
  var clipText = (e.clipboardData || window.clipboardData).getData('text/plain');
  if (!clipText) return;
  // 只含单值（无 tab 且无换行）→ 允许默认粘贴行为（填入单格）
  if (clipText.indexOf('\t') === -1 && clipText.indexOf('\n') === -1 && clipText.indexOf('\r') === -1) return;

  e.preventDefault();
  // 解析 2D grid
  var rows = clipText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  // 去掉末尾空行（Excel 复制通常末尾带空行）
  while (rows.length > 0 && rows[rows.length - 1].trim() === '') rows.pop();
  var grid = rows.map(function(r) { return r.split('\t'); });
  if (grid.length === 0) return;

  var numRows = grid.length;
  var numCols = Math.max.apply(null, grid.map(function(r) { return r.length; }));
  var totalCells = numRows * numCols;

  if (totalCells > 10) {
    // 超过 10 格弹确认预览
    var previewLines = grid.slice(0, 3).map(function(r) { return r.join('\t'); });
    var previewText = previewLines.join('\n') + (numRows > 3 ? t('\n…（共 ') + numRows + ' 行）' : '');
    showConfirmModal(
      numRows + t(' 行 × ') + numCols + t(' 列数据待粘贴，确认填充？') + '<pre style="margin-top:8px;font-size:calc(11px * var(--font-scale));max-height:80px;overflow:auto;white-space:pre-wrap">' + escapeHtml(previewText) + '</pre>',
      function() { _doGridPaste(anchor, grid); }
    );
  } else {
    _doGridPaste(anchor, grid);
  }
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

  var spVal  = parseFloat(spInput.value);
  var actVal = parseFloat(actInput.value);
  // 装置区已改字段卡：偏差染色/同步按钮容器在卡内为 .dmc-field-actual（旧表格为 td）
  var actTd  = actInput.closest('td') || actInput.closest('.dmc-field-actual');
  if (!actTd) return;

  // 清除旧染色
  actTd.classList.remove('metric-deviation-low', 'metric-deviation-med', 'metric-deviation-high');

  // P2 同步按钮：有设定值无实际值时显示
  var syncBtn = actTd.querySelector('.metric-sync-btn');
  if (syncBtn) {
    var showSync = (spInput.value.trim() !== '' && actInput.value.trim() === '');
    syncBtn.style.display = showSync ? 'inline-flex' : 'none';
  }

  // 只有两者均为有效数字时才计算偏差
  if (!isFinite(spVal) || !isFinite(actVal) || spVal === 0) return;
  var deviationPct = Math.abs((actVal - spVal) / spVal) * 100;

  if      (deviationPct >= 30) actTd.classList.add('metric-deviation-high');
  else if (deviationPct >= 15) actTd.classList.add('metric-deviation-med');
  else if (deviationPct >=  5) actTd.classList.add('metric-deviation-low');
}

// ── P2.2 设定值→实际值快速同步 ──────────────────────────────────────────────
window.syncSetpointToActual = function(rid) {
  var spInput  = document.querySelector('.grid-input[data-col="setpoint"][data-rid="' + rid + '"]');
  var actInput = document.querySelector('.grid-input[data-col="actual"][data-rid="' + rid + '"]');
  if (!spInput || !actInput) return;
  if (!spInput.value.trim()) return;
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

window.updateResultNumeric = async function(id, field, val) {
  try {
    var numVal = val === '' ? null : parseFloat(val);
    var key = field === 'current' ? 'current_value_number' : 'target_value_number';
    await window.api.process.updateStageResultValue(id, { [key]: numVal });
    if (currentEditTaskId) scheduleStepperRefresh(currentEditTaskId);
  } catch (e) { /* silently fail */ }
};

window.updateProductNumeric = async function(id, field, val) {
  try {
    var numVal = val === '' ? null : parseFloat(val);
    var key = field === 'current' ? 'current_value_number' : 'target_value_number';
    await window.api.process.updateProductMetricValue(id, { [key]: numVal });
    if (currentEditTaskId) scheduleStepperRefresh(currentEditTaskId);
  } catch (e) { /* silently fail */ }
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
  // F-4：导入前检查是否已导入图谱结构
  try {
    var detail = await window.api.task.getDetail(taskId);
    var hasAreas = detail && ((detail.device_areas || []).length > 0 || (detail.raw_materials || []).length > 0);
    if (!hasAreas) {
      showToast(t('请先从工艺图谱导入装置结构，再导入模板数据'), 'warning');
      openImportDrawer();
      return;
    }
  } catch (_e) { /* 检查失败不阻断导入 */ }

  // 二次确认（覆盖当前值）
  showConfirmModal(
    t('导入模板将用 Excel 中的值覆盖当前任务数据，是否继续？'),
    async function() {
      var btn = document.getElementById('tdeImportTplBtn-' + taskId);
      if (btn) { btn.disabled = true; btn.textContent = t('导入中…'); }
      try {
        var res = await window.api.template.importTaskData(taskId);
        if (res.ok) {
          showToast(t('导入成功：') + res.summary, 'success');
          // 刷新页面以展示新值
          await renderTaskDataEditor();
        } else if (!res.canceled) {
          showToast(t('导入失败：') + gwApiErr(res, t('未知错误')), 'error');
        }
      } catch (e) {
        showToast(t('导入异常：') + gwApiErr(e, t('未知错误')), 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = icon('download', { size: 13 }) + ' ' + t('导入模板'); }
      }
    },
    false
  );
};

// P6-9：MAD 罕见值拦截 + 数字换位检测（只提示不阻断）
// 会话级已确认字段集：key = "field_code|value"，确认后本会话不再对该值弹窗
var _sanityConfirmedFields = new Set();

window._editorSanityBlurHandler = function(e) {
  var inp = e.target;
  if (!inp || !inp.getAttribute) return;
  var fc = inp.getAttribute('data-field-code');
  if (!fc) return;
  var valStr = (inp.value || '').trim();
  var val = parseFloat(valStr);
  if (!valStr || isNaN(val) || !isFinite(val)) return;
  var confirmKey = fc + '|' + val;
  if (_sanityConfirmedFields.has(confirmKey)) return;

  if (!window.api || !window.api.process || !window.api.process.valueSanityCheck) return;
  window.api.process.valueSanityCheck({ field_code: fc, value: val }).then(function(res) {
    if (!res || !res.ok || !res.data) return;
    var r = res.data;
    if (r.level === 'ok') {
      inp.style.outline = '';
      inp.title = '';
      return;
    }
    var det = r.detail || {};
    var medStr = det.median !== undefined ? parseFloat(det.median).toFixed(2) : '?';
    if (r.level === 'rare') {
      inp.style.outline = '2px solid var(--warning, #f59e0b)';
      inp.title = t('该值在历史上极罕见（中位数 ') + medStr + t('，本值 ') + val + t('），请确认');
      return;
    }
    if (r.level === 'suspect_transposition') {
      var cand = det.candidate;
      if (cand === undefined || cand === null) return;
      // 标记输入框边框
      inp.style.outline = '2px solid var(--warning, #f59e0b)';
      inp.title = t('疑似数字换位（中位数 ') + medStr + t('），见弹窗');
      // 保存待确认上下文
      window._pendingSanityInp = inp;
      window._pendingSanityConfirmKey = confirmKey;
      showModal(
        t('疑似数字换位'),
        '<p style="font-size:calc(13px * var(--font-scale));line-height:1.7">' +
          t('录入值 ') + '<strong class="mono">' + val + '</strong>' + t(' 在历史数据中极罕见。') + '<br>' +
          t('相邻数字换位后的值 ') + '<strong class="mono">' + escapeHtml(String(cand)) + '</strong>' + t(' 处于正常区间（历史中位数 ') + escapeHtml(medStr) + '）。<br>' +
          '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('若记录的是真实异常工况，点"确认无误"即可；本次会话不再提示。') + '</span>' +
        '</p>',
        '<button class="btn btn-primary btn-sm" ' + gwAction('tde.doSanityReplace', cand) + '>' + t('替换为 ') + escapeHtml(String(cand)) + '</button>&nbsp;' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('tde.doSanityConfirm') + '>' + t('确认 ') + val + t(' 无误') + '</button>'
      );
    }
  }).catch(function() {});
};

window._doSanityReplace = function(candidateVal) {
  var inp = window._pendingSanityInp;
  if (inp) {
    inp.value = candidateVal;
    inp.style.outline = '';
    inp.title = '';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }
  closeModal();
  window._pendingSanityInp = null;
  window._pendingSanityConfirmKey = null;
};

window._doSanityConfirm = function() {
  if (window._pendingSanityConfirmKey) {
    _sanityConfirmedFields.add(window._pendingSanityConfirmKey);
  }
  var inp = window._pendingSanityInp;
  if (inp) {
    inp.style.outline = '';
    inp.title = '';
  }
  closeModal();
  window._pendingSanityInp = null;
  window._pendingSanityConfirmKey = null;
};

// UI-5: leave_ 生命周期钩子 — 离开任务数据编辑页时 flush 焦点输入（A1）+ 清理粘贴监听
window['leave_page-task-data-editor'] = function() {
  var el = document.activeElement;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) el.blur();
  var scrollEl = document.getElementById('editorScrollContainer');
  if (scrollEl) {
    // P0-B4：清除委托粘贴监听
    scrollEl.removeEventListener('paste', window._editorPasteHandler, true);
    // P6-9：清除罕见值 blur 监听，清除待确认状态
    scrollEl.removeEventListener('blur', window._editorSanityBlurHandler, true);
  }
  window._pendingSanityInp = null;
  window._pendingSanityConfirmKey = null;
};

// ── P0-B2 OCR 录入 ─────────────────────────────────────────────────────────

/**
 * 打开图像文件选择器 → OCR 识别 → 候选确认 Modal
 * 触发入口：编辑器工具栏「📷 拍照识别」按钮
 */
window.showOcrPickModal = async function() {
  var res;
  try {
    // R2：由主进程选择文件，避免 renderer 把任意绝对路径送入 OCR 外发链路。
    var selected = await window.api.ocr.selectImage();
    if (!selected || selected.ok === false || !selected.data || selected.data.canceled || !selected.data.imagePath) return;
    showToast(t('OCR 识别中，请稍候…首次使用需加载识别模型，可能耗时 1~2 分钟，请勿重复点击。'), 'info', 12000);
    res = await window.api.ocr.extractFromImage(selected.data.imagePath);
  } catch (e) {
    showToast(t('OCR 调用失败: ') + gwApiErr(e, t('未知错误')), 'error');
    return;
  }

  if (!res || !res.ok) {
    showToast(gwApiErr(res, t('OCR 识别失败')), 'error');
    return;
  }

  if (!res.data.available) {
    showModal(t('OCR 组件未安装'),
      '<div style="padding:16px 0;line-height:1.7">' +
        '<p style="color:var(--text-primary)">' + t('PaddleOCR 尚未安装，无法使用拍照识别功能。') + '</p>' +
        '<p style="color:var(--text-muted);font-size:calc(12px*var(--font-scale))">' + t('可在 ML 服务所用 Python 环境中执行：') + '</p>' +
        '<code style="display:block;background:var(--surface-2);padding:8px;border-radius:4px;font-size:calc(12px*var(--font-scale))">pip install paddlepaddle paddleocr</code>' +
        (res.data.error ? '<p style="color:var(--text-muted);margin-top:8px;font-size:calc(11px*var(--font-scale))">' + t('详情：') + escapeHtml(res.data.error) + '</p>' : '') +
      '</div>',
      '<button class="gw-btn" ' + gwAction('tde.closeModal') + '>' + t('知道了') + '</button>'
    );
    return;
  }

  var candidates = res.data.candidates || [];
  if (candidates.length === 0) {
    showToast(t('OCR 未识别出可匹配的字段数值，请确认图像清晰度或手动录入'), 'warning');
    return;
  }

  // 识别结果钉入常驻「来源对照」面板，逐项点击回填（替代原一次性确认 Modal）
  closeModal();
  openSourcePanel(candidates);
};

/**
 * 显示 OCR 候选确认 Modal
 * 每行候选：字段名 / 识别值 / OCR 置信度 / 勾选框
 * 置信度 < 0.85 的行默认不勾选（低置信度警告）
 */
function _showOcrCandidateModal(candidates) {
  var rows = candidates.map(function(c, i) {
    var checked = !c.low_confidence ? 'checked' : '';
    var confColor = c.low_confidence ? 'var(--warning)' : 'var(--success)';
    var confLabel = (c.confidence * 100).toFixed(0) + '%';
    return '<tr id="ocr-row-' + i + '" style="' + (c.low_confidence ? 'opacity:0.7' : '') + '">' +
      '<td style="padding:6px 8px"><input type="checkbox" id="ocr-chk-' + i + '" ' + checked + ' style="accent-color:var(--primary)"></td>' +
      '<td style="padding:6px 8px;font-size:calc(12px*var(--font-scale))">' + escapeHtml(c.field_name) + '<br>' +
        '<span style="font-size:calc(10px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(c.field_code) + '</span></td>' +
      '<td style="padding:6px 8px;font-family:var(--font-mono);text-align:right">' + escapeHtml(String(c.extracted_value)) + '</td>' +
      '<td style="padding:6px 8px;color:' + confColor + ';font-size:calc(11px*var(--font-scale))">' + confLabel +
        (c.low_confidence ? ' <span style="display:inline-flex;align-items:center;gap:2px;color:var(--warning)">' + icon('alert', { size: 11, color: 'var(--warning)' }) + t('低') + '</span>' : '') + '</td>' +
      '<td style="padding:6px 8px;font-size:calc(11px*var(--font-scale));color:var(--text-muted);max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
        escapeHtml(c.raw_text) + '</td>' +
    '</tr>';
  }).join('');

  var body =
    '<div style="margin-bottom:10px;font-size:calc(12px*var(--font-scale));color:var(--text-muted)">' +
      t('识别到 ') + '<strong>' + candidates.length + '</strong>' + t(' 个候选字段。') +
      '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--warning)">' + icon('alert', { size: 13, color: 'var(--warning)' }) + t('置信度低于 85% 的项默认未勾选，请人工核对后勾选填入。') + '</span>' +
    '</div>' +
    '<div style="overflow-x:auto">' +
    '<table style="width:100%;border-collapse:collapse">' +
      '<thead><tr style="background:var(--surface-2);font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
        '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('填入') + '</th>' +
        '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('字段') + '</th>' +
        '<th style="padding:6px 8px;text-align:right;font-weight:500">' + t('识别值') + '</th>' +
        '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('置信度') + '</th>' +
        '<th style="padding:6px 8px;text-align:left;font-weight:500">' + t('原始文本') + '</th>' +
      '</tr></thead>' +
      '<tbody>' + rows + '</tbody>' +
    '</table>' +
    '</div>';

  window._ocrCandidates = candidates;

  showModal(t('OCR 识别结果 · 确认填入'), body,
    '<button class="gw-btn btn-primary" ' + gwAction('tde.applyOcrCandidates') + '>' + t('填入已勾选项') + '</button>' +
    '<button class="gw-btn" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>'
  );
}

/**
 * 把勾选的候选项预填入编辑器对应输入框（仅 pre-fill，不直接写 DB）
 * 通过触发 input + change 事件走现有验证+保存流程
 */
window.applyOcrCandidates = function() {
  var candidates = window._ocrCandidates || [];
  var filled = 0;
  candidates.forEach(function(c, i) {
    var chk = document.getElementById('ocr-chk-' + i);
    if (!chk || !chk.checked) return;
    // 在 editorScrollContainer 中查找 data-field-code 匹配的 actual/current 输入框
    var inp = document.querySelector(
      '[data-field-code="' + c.field_code + '"][data-col="actual"],' +
      '[data-field-code="' + c.field_code + '"][data-col="current"],' +
      '[data-field-code="' + c.field_code + '"]'
    );
    if (!inp) return;
    // 中文全角 → 半角（与 P0-B4 粘贴逻辑一致）
    inp.value = String(c.extracted_value).replace(/，/g, ',').replace(/－/g, '-');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    filled++;
  });
  closeModal();
  if (filled > 0) {
    showToast(t('已填入 ') + filled + t(' 个 OCR 识别值（来源标记 ocr，请核实后提交）'), 'success');
  } else {
    showToast(t('未选中任何候选项'), 'warning');
  }
  window._ocrCandidates = null;
};

// ─── P0-B5 LLM 文本抽取 ───────────────────────────────────────────────────────

/**
 * 打开 LLM 文本抽取 Modal
 * 触发入口：编辑器工具栏「✨ 从文本抽取」按钮
 *
 * 安全约束（永久）：
 *   - 默认 local_only；无本地模型时弹二次确认框后方可走云端（allowCloud=true）
 *   - 原始文本不脱敏，审计日志仅记录元数据（char_count/event_count/value_count）
 */
window.showLlmExtractModal = function() {
  var taskId = window._currentEditorTaskId;
  if (!taskId) {
    showToast(t('请先打开一个任务再使用文本抽取'), 'warning');
    return;
  }

  var body =
    '<div style="margin-bottom:8px;font-size:calc(12px*var(--font-scale));color:var(--text-muted)">' +
      t('粘贴交接班记录、维修日志或操作记录，AI 将自动提取工况事件和工艺数值。') + '<br>' +
      '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--warning)">' + icon('alert', { size: 13, color: 'var(--warning)' }) + t('原始文本默认使用本地模型处理（不外发）。若无本地模型将弹确认框后走云端。') + '</span>' +
    '</div>' +
    '<textarea id="llmExtractText" rows="10" ' +
      'style="width:100%;box-sizing:border-box;padding:8px;border:1px solid var(--border);border-radius:4px;' +
             'background:var(--surface-2);color:var(--text-primary);font-size:calc(12px*var(--font-scale));' +
             'font-family:var(--font-mono);resize:vertical" ' +
      'placeholder="' + t('在此粘贴文本内容，最多 20000 字符…') + '"></textarea>' +
    '<div id="llmExtractStatus" style="margin-top:6px;min-height:20px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)"></div>';

  showModal(t('LLM 文本抽取'),
    body,
    '<button class="gw-btn btn-primary" ' + gwAction('tde.llmExtractStart') + '>' + t('开始抽取') + '</button>' +
    '<button class="gw-btn" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>'
  );
};

/**
 * 执行 LLM 抽取调用，allowCloud=false 为首次调用；
 * 若后端返回 requireCloudConfirm=true，则弹二次确认框后以 allowCloud=true 再调用。
 */
window._llmExtractStart = async function(allowCloud) {
  var taskId = window._currentEditorTaskId;
  var textEl = document.getElementById('llmExtractText');
  var statusEl = document.getElementById('llmExtractStatus');
  if (!textEl) return;

  var text = textEl.value.trim();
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

  statusEl.textContent = (allowCloud ? t('云端') : t('本地')) + t('模型分析中，请稍候…');
  statusEl.style.color = 'var(--text-muted)';

  var res;
  try {
    res = await window.api.llmExtract.fromText(text, taskId, allowCloud);
  } catch (e) {
    statusEl.textContent = t('调用失败: ') + (e.message || String(e));
    statusEl.style.color = 'var(--danger)';
    return;
  }

  if (!res || !res.ok) {
    statusEl.textContent = gwApiErr(res, t('抽取失败'));
    statusEl.style.color = 'var(--danger)';
    return;
  }

  var data = res.data;

  // 无本地模型 — 弹云端使用确认框
  if (data && data.requireCloudConfirm) {
    closeModal();
    showModal(t('云端模型确认'),
      '<div style="padding:16px 0;line-height:1.7;font-size:calc(12px*var(--font-scale))">' +
        '<p style="color:var(--text-primary)">' + t('未找到可用的本地模型。') + '</p>' +
        '<p style="color:var(--text-primary)">' + t('如果继续，') + '<strong>' + t('原始文本将被发送至云端模型') + '</strong>' + t('进行处理。') + '</p>' +
        '<p style="color:var(--warning);display:flex;align-items:center;gap:4px">' + icon('alert', { size: 14, color: 'var(--warning)' }) + t('原始文本未经脱敏，请确认文本不含敏感生产数据，或已在「模型配置中心」配置本地模型。') + '</p>' +
      '</div>',
      '<button class="gw-btn btn-primary" ' + gwAction('tde.llmExtractCloudConfirmed') + '>' + t('确认使用云端模型') + '</button>' +
      '<button class="gw-btn" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>'
    );
    window._llmExtractPendingText = text;
    window._llmExtractPendingTaskId = taskId;
    return;
  }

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
 * 用户确认使用云端模型后，以 allowCloud=true 重新发起抽取。
 */
window._llmExtractCloudConfirmed = async function() {
  var text = window._llmExtractPendingText;
  var taskId = window._llmExtractPendingTaskId;
  window._llmExtractPendingText = null;
  window._llmExtractPendingTaskId = null;
  if (!text || !taskId) return;

  closeModal();

  // 重新打开输入 Modal（预填文本）并自动触发云端调用
  var body =
    '<div style="margin-bottom:8px;font-size:calc(12px*var(--font-scale));color:var(--warning)">' +
      t('正在使用云端模型处理（已确认）…') +
    '</div>' +
    '<textarea id="llmExtractText" rows="10" ' +
      'style="width:100%;box-sizing:border-box;padding:8px;border:1px solid var(--border);border-radius:4px;' +
             'background:var(--surface-2);color:var(--text-primary);font-size:calc(12px*var(--font-scale));' +
             'font-family:var(--font-mono);resize:vertical">' +
      escapeHtml(text) +
    '</textarea>' +
    '<div id="llmExtractStatus" style="margin-top:6px;min-height:20px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + t('云端模型分析中，请稍候…') + '</div>';

  showModal(t('LLM 文本抽取（云端）'),
    body,
    '<button class="gw-btn" ' + gwAction('tde.closeModal') + ' disabled>' + t('取消') + '</button>'
  );

  window._currentEditorTaskId = taskId;
  await window._llmExtractStart(true);
};

/**
 * 显示抽取结果确认 Modal
 * 分两区：工况事件列表 + 工艺数值表
 */
function _showLlmExtractResultModal(data, taskId) {
  var events = data.events || [];
  var values = data.values || [];
  var sourceLabel = data.source === 'cloud' ? (icon('cloud',{size:13}) + ' ' + t('云端模型')) : (icon('monitor',{size:13}) + ' ' + t('本地模型'));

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
      '<td style="padding:6px 8px"><input type="checkbox" id="llm-evt-' + i + '" checked style="accent-color:var(--primary)"></td>' +
      '<td style="padding:6px 8px;font-size:calc(11px*var(--font-scale))">' + escapeHtml(t(eventTypeLabels[e.event_type] || e.event_type)) + '</td>' +
      '<td style="padding:6px 8px;font-size:calc(11px*var(--font-scale));max-width:200px">' + escapeHtml(e.description) + '</td>' +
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
    var matchHtml = v.field_match
      ? '<span style="color:var(--success)">' + escapeHtml(v.field_match.field_name || v.field_match.field_code) + '</span>' +
        '<br><span style="font-size:calc(10px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(v.field_match.field_code) + '</span>'
      : '<span style="color:var(--warning);display:inline-flex;align-items:center;gap:3px" title="' + t('未匹配到字段字典') + '">' + t('未匹配') + ' ' + icon('alert', { size: 11, color: 'var(--warning)' }) + '</span>';

    var checked = v.field_match ? 'checked' : '';
    return '<tr id="llm-val-row-' + i + '" style="' + (!v.field_match ? 'opacity:0.65' : '') + '">' +
      '<td style="padding:6px 8px"><input type="checkbox" id="llm-val-' + i + '" ' + checked + ' ' +
        (!v.field_match ? 'disabled title="无字段匹配，无法预填"' : '') +
        ' style="accent-color:var(--primary)"></td>' +
      '<td style="padding:6px 8px;font-size:calc(11px*var(--font-scale))">' + escapeHtml(v.raw_field_name) + '</td>' +
      '<td style="padding:6px 8px">' + matchHtml + '</td>' +
      '<td style="padding:6px 8px;font-family:var(--font-mono);text-align:right">' + v.value +
        (v.unit ? ' <span style="color:var(--text-muted);font-size:calc(10px*var(--font-scale))">' + escapeHtml(v.unit) + '</span>' : '') +
      '</td>' +
    '</tr>';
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
      t('事件将写入工况事件表；勾选的数值会钉入右侧「来源对照」面板，逐项点击即填（仍需保存提交）。') + '<br>' +
      '<span style="display:inline-flex;align-items:center;gap:3px">' + icon('alert', { size: 12, color: 'var(--warning)' }) + t('节点标黄/字段标黄 = 未匹配到系统记录，请人工核对。') + '</span>' +
    '</div>';

  window._llmExtractData = data;
  window._llmExtractTaskId = taskId;

  showModal(t('LLM 抽取结果 · 确认写入'),
    body,
    '<button class="gw-btn btn-primary" ' + gwAction('tde.applyLlmExtractResult') + '>' + t('写入系统') + '</button>' +
    '<button class="gw-btn" ' + gwAction('tde.closeModal') + '>' + t('取消') + '</button>'
  );
}

/**
 * 把确认的事件写入 event 表，把确认的数值预填入编辑器输入框。
 */
window.applyLlmExtractResult = async function() {
  var data = window._llmExtractData;
  var taskId = window._llmExtractTaskId;
  if (!data || !taskId) return;

  var events = data.events || [];
  var values = data.values || [];
  var eventsWritten = 0;
  var valuesFilled = 0;
  var errors = [];

  // 若有待写事件，先取一次工况事件写 token（会话内复用，仅验证一次）
  var _evtTok = null;
  var _hasCheckedEvent = events.some(function(_e, _i) { var c = document.getElementById('llm-evt-' + _i); return c && c.checked; });
  if (_hasCheckedEvent) {
    _evtTok = await requestEventEditToken();
    if (!_evtTok) return; // 用户取消验证
  }

  // 写事件
  for (var i = 0; i < events.length; i++) {
    var chk = document.getElementById('llm-evt-' + i);
    if (!chk || !chk.checked) continue;
    var ev = events[i];

    // 收集已匹配的 node_id 列表
    var nodeIds = ev.node_matches
      .filter(function(nm) { return nm.match && nm.match.node_id; })
      .map(function(nm) { return nm.match.node_id; });

    try {
      var eRes = await window.api.event.create({
        task_id: taskId,
        event_type: ev.event_type,
        started_at: ev.started_at || null,
        ended_at: ev.ended_at || null,
        description: ev.description,
        severity: 'info',
        affected_node_ids: nodeIds,
      }, _evtTok);
      if (eRes && eRes.ok) {
        eventsWritten++;
      } else {
        if (eRes && (eRes.errorCode === 'CAPABILITY_REQUIRED' || eRes.errorCode === 'CAPABILITY_EXPIRED')) clearEventEditTokenCache();
        errors.push(t('事件') + (i + 1) + ': ' + gwApiErr(eRes, t('写入失败')));
      }
    } catch (e) {
      errors.push(t('事件') + (i + 1) + ': ' + e.message);
    }
  }

  // 数值：勾选且已匹配字典的，钉入常驻「来源对照」面板供逐项点击回填
  // （与拍照识别统一同一面板，不再在弹窗里静默直填；事件仍即时写入上方）
  var panelItems = [];
  for (var j = 0; j < values.length; j++) {
    var vChk = document.getElementById('llm-val-' + j);
    if (!vChk || !vChk.checked) continue;
    var val = values[j];
    if (!val.field_match) continue;
    panelItems.push({
      field_code: val.field_match.field_code,
      field_name: val.field_match.field_name || val.field_match.field_code,
      value: val.value,
      unit: val.unit || '',
      confidence: null,
      low_confidence: false,
      raw_text: val.raw_field_name || '',
    });
  }
  valuesFilled = panelItems.length;

  closeModal();
  window._llmExtractData = null;
  window._llmExtractTaskId = null;

  if (panelItems.length) openSourcePanel(panelItems);

  if (errors.length > 0) {
    showToast(t('已写入 ') + eventsWritten + t(' 个工况事件，但有 ') + errors.length + t(' 项出错，请查看控制台'), 'warning');
    console.warn('[LLM Extract] 写入错误:', errors);
  } else {
    showToast(t('已写入 ') + eventsWritten + t(' 个工况事件；') + valuesFilled + t(' 个数值已钉入右侧「来源对照」，点击即填'), 'success');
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
  var kind = el.getAttribute('data-tde-in');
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
  if (!el || !el.getAttribute) return;
  var kind = el.getAttribute('data-tde-in');
  if (!kind) return;
  var id = parseInt(el.getAttribute('data-tde-id'), 10);
  var arg = el.getAttribute('data-tde-arg');
  var v = el.value;
  if (kind === 'raw') updateMetricValue(id, v);
  else if (kind === 'metric') updateMetricNumeric(id, arg, v);
  else if (kind === 'stage') updateResultNumeric(id, arg, v);
  else if (kind === 'prod') updateProductNumeric(id, arg, v);
  else if (kind === 'temporal') updateTemporalMetric(id, arg, v);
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
  'tde.fillAllSourceItems':        function () { fillAllSourceItems(); },
  'tde.fillSourceItem':            function (i) { fillSourceItem(i); },
  // ── 区删除 / 折叠区 / 本地资料 ──
  'tde.clearTaskSection':          function (taskId, section) { clearTaskSection(taskId, section); },
  'tde.toggleDataQualitySection':  function () { toggleDataQualitySection(); },
  'tde.toggleLocalDocsSection':    function () { toggleLocalDocsSection(); },
  'tde.ldSwitchTab':               function (tab) { ldSwitchTab(tab); },
  'tde.saveLocalDocs':             function (taskId) { saveLocalDocs(taskId); },
  // ── 工况事件 ──
  'tde.addEditorEvent':            function (taskId) { addEditorEvent(taskId); },
  'tde.deleteEditorEvent':         function (eventId, taskId) { deleteEditorEvent(eventId, taskId); },
  'tde.confirmDeleteEditorEvent':  function (eventId, taskId) { closeModal(); window._doDeleteEditorEvent(eventId, taskId); },
  'tde.addEditorDataQualityFlag':  function (taskId) { addEditorDataQualityFlag(taskId); },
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
  'tde.confirmRemoveProductResultField': function (id) { closeModal(); window._doRemoveProductResultField(id); },
  // ── 原料目录管理 ──
  'tde.closeModalThenCatalogManager': function (taskId) { closeModal(); showRawMaterialCatalogManager(taskId); },
  'tde.createNewRawMaterial':      function (taskId) { createNewRawMaterial(taskId); },
  'tde.confirmDeleteRawMaterial':  function (id) { closeModal(); window._doDeleteRawMaterial(id); },
  'tde.confirmDeleteDeviceArea':   function (id) { closeModal(); window._doDeleteDeviceArea(id); },
  'tde.confirmClearTaskSection':   function (taskId, section) { closeModal(); window._doClearTaskSection(taskId, section); },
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
  'tde.doSanityReplace':           function (cand) { window._doSanityReplace(cand); },
  'tde.doSanityConfirm':           function () { window._doSanityConfirm(); },
  'tde.applyOcrCandidates':        function () { applyOcrCandidates(); },
  'tde.llmExtractStart':           function () { window._llmExtractStart(false); },
  'tde.llmExtractCloudConfirmed':  function () { window._llmExtractCloudConfirmed(); },
  'tde.applyLlmExtractResult':     function () { window.applyLlmExtractResult(); },
});
