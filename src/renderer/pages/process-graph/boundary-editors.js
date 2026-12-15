/* ══════════════════════════════════════════════════════════════════════════
 * 工艺组态页 · 设备物理约束与连线设计参数的结构化编辑器（V6.8 H16）
 *
 * 参数边界卡的「在哪里改」原先对这两类边界只能落到「选中节点」，节点面板里没有编辑器。
 * 这里补齐：
 *   - 节点属性面板的「物理约束」区：每项 = 一个参数（从本工艺参数里选，不手输）+ 下限 + 上限 + 单位（取单位字典）；
 *   - 连线的「设计参数」弹窗：介质 / 设计压力 / 设计温度 / 设计流量 + 流量单位（取单位字典）/ 其它设计参数。
 *
 * 写入仍走既有 graph:updateNode / graph:updateEdge 两条通道（令牌、修改记录、审计都在服务端同事务完成）；
 * 这里的校验只是体验，**权威校验在服务端**（上下限颠倒 / 单位不符 / 非数值一律被拒）。
 * 与 dict-unit-property-tab.js 同形：只声明函数与动作、加载时不渲染，随懒加载清单先于主文件加载。
 * ══════════════════════════════════════════════════════════════════════════ */

var _pgbState = null;
var _PGB_RANGE_KEYS = ['min', 'max', 'lower', 'upper', 'safe_range_min', 'safe_range_max'];

function _pgbIsObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function _pgbLooksLikeRange(v) {
  return _pgbIsObj(v) && _PGB_RANGE_KEYS.some(function (k) { return Object.prototype.hasOwnProperty.call(v, k); });
}
function _pgbNumText(v) { return (typeof v === 'number' && isFinite(v)) ? String(v) : ''; }
function _pgbParseObj(text) {
  if (typeof text !== 'string' || !text.trim()) return {};
  try { var o = JSON.parse(text); return _pgbIsObj(o) ? o : {}; } catch (e) { return {}; }
}
function _pgbParseNum(text) {
  var s = String(text == null ? '' : text).trim();
  if (s === '') return { empty: true, value: null };
  var n = Number(s);
  if (!isFinite(n)) return { empty: false, value: null, bad: true };
  return { empty: false, value: n };
}

async function _pgbLoadUnits() {
  try {
    var r = await window.api.unit.listAll();
    var list = (r && r.ok && r.data) ? r.data : (Array.isArray(r) ? r : []);
    // 单位字典里 unit_code 是归一后的内部码（如 mpa），界面与落库都用人看得懂的符号（display_label），服务端按归一口径比较
    var seen = {}; var out = [];
    list.forEach(function (u) { var label = String(u.display_label || u.unit_code); if (seen[label]) return; seen[label] = true; out.push({ unit_code: label, label: label }); });
    return out;
  } catch (e) { return []; }
}
async function _pgbLoadFields(processCode) {
  try {
    var r = await window.api.dict.listFields(undefined, processCode || undefined);
    return (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
  } catch (e) { return []; }
}
async function _pgbLoadGraph() {
  var r = await window.api.graph.listAll(_pgCurrentProcessCode || undefined);
  if (!r || !r.ok) throw new Error(gwApiErr(r, t('数据加载失败')));
  return { nodes: (r.data && r.data.nodes) || [], edges: (r.data && r.data.edges) || [] };
}
function _pgbField(fields, code) {
  for (var i = 0; i < fields.length; i += 1) { if (fields[i].field_code === code) return fields[i]; }
  return null;
}
function _pgbFieldName(fields, code) {
  var f = _pgbField(fields, code);
  return (f && f.field_name) ? String(f.field_name) : String(code);
}
function _pgbUnitOptions(units, selected, preferred) {
  var list = units.slice();
  [selected, preferred].forEach(function (u) {
    if (u && !list.some(function (x) { return x.unit_code === u; })) list.unshift({ unit_code: u, label: u });
  });
  var out = '<option value="">' + escapeHtml(t('— 不指定 —')) + '</option>';
  list.forEach(function (u) {
    out += '<option value="' + escapeHtml(u.unit_code) + '"' + (u.unit_code === selected ? ' selected' : '') + '>' + escapeHtml(u.label) + '</option>';
  });
  return out;
}

// ═══ 节点：物理约束 ═══════════════════════════════════════════════════════════

/** 把存储的 JSON 拆成「可编辑的上下限行」与「按原样保留的其它内容」。 */
function _pgbSplitNodeConstraints(text, fields) {
  var obj = _pgbParseObj(text);
  var rows = []; var other = {};
  Object.keys(obj).forEach(function (key) {
    var v = obj[key];
    if (_pgbLooksLikeRange(v) && _pgbField(fields, key)) {
      var lo = v.min != null ? v.min : (v.lower != null ? v.lower : v.safe_range_min);
      var hi = v.max != null ? v.max : (v.upper != null ? v.upper : v.safe_range_max);
      rows.push({ field: key, min: _pgbNumText(lo), max: _pgbNumText(hi), unit: typeof v.unit === 'string' ? v.unit : '' });
    } else {
      other[key] = v;
    }
  });
  return { rows: rows, other: other };
}

/** 面板里的只读摘要（人语：参数名 + 下限 ~ 上限 + 单位）。 */
function _pgbNodeSummaryHtml(text, fields) {
  var sp = _pgbSplitNodeConstraints(text, fields);
  var otherCount = Object.keys(sp.other).length;
  if (!sp.rows.length && !otherCount) {
    return '<div class="pgb-empty">' + escapeHtml(t('还没有设置物理约束。设备的工作范围写在这里，会作为决策时不可越过的硬边界。')) + '</div>';
  }
  var html = sp.rows.map(function (r) {
    return '<div class="pgb-sum-row"><span class="pgb-sum-name">' + escapeHtml(_pgbFieldName(fields, r.field)) + '</span>' +
      '<span class="pgb-sum-val">' + escapeHtml((r.min === '' ? '—' : r.min) + ' ~ ' + (r.max === '' ? '—' : r.max) + (r.unit ? ' ' + r.unit : '')) + '</span></div>';
  }).join('');
  if (otherCount) html += '<div class="pgb-empty">' + escapeHtml(t('另有 {n} 项设置按原样保留，这里不改动。', { n: otherCount })) + '</div>';
  return html;
}

/** 节点面板「物理约束」区：异步填充。 */
async function pgbLoadNodeConstraints(nodeId) {
  var host = document.getElementById('pgbNodeConstraints_' + nodeId);
  if (!host) return;
  try {
    var cell = _pgGraph && _pgGraph.getCellById(nodeId);
    var nd = cell ? (cell.getData() || {}) : {};
    var fields = await _pgbLoadFields(nd.process_code || _pgCurrentProcessCode || '');
    if (!document.getElementById('pgbNodeConstraints_' + nodeId)) return;
    host.innerHTML = _pgbNodeSummaryHtml(nd.physical_constraints_json, fields);
  } catch (e) {
    host.innerHTML = '<div class="pgb-empty">' + escapeHtml(t('物理约束读取失败：') + gwApiErr(e, t('未知错误'))) + '</div>';
  }
}

function _pgbNodeRowsHtml() {
  var st = _pgbState;
  if (!st.rows.length) return '<div class="pgb-empty">' + escapeHtml(t('还没有设置。点下方「添加一项」，从列表里选参数。')) + '</div>';
  return st.rows.map(function (r, i) {
    var opts = '<option value="">' + escapeHtml(t('— 选择参数 —')) + '</option>';
    st.groups.forEach(function (g) {
      if (!g.list.length) return;
      opts += '<optgroup label="' + escapeHtml(g.label) + '">';
      g.list.forEach(function (f) {
        opts += '<option value="' + escapeHtml(f.field_code) + '"' + (f.field_code === r.field ? ' selected' : '') + '>' +
          escapeHtml((f.field_name || f.field_code) + (f.unit ? '（' + f.unit + '）' : '')) + '</option>';
      });
      opts += '</optgroup>';
    });
    var f = _pgbField(st.fields, r.field);
    return '<div class="pgb-row" data-pgb-row="' + i + '">' +
      '<select class="form-select pgb-field" id="pgbF_' + i + '" ' + gwAction.on('change', 'pgb.nodeFieldChange', i) + ' aria-label="' + escapeHtml(t('参数')) + '">' + opts + '</select>' +
      '<input class="form-input pgb-num" id="pgbMin_' + i + '" type="text" inputmode="decimal" value="' + escapeHtml(r.min) + '" placeholder="' + escapeHtml(t('下限')) + '" aria-label="' + escapeHtml(t('下限')) + '">' +
      '<span class="pgb-sep">~</span>' +
      '<input class="form-input pgb-num" id="pgbMax_' + i + '" type="text" inputmode="decimal" value="' + escapeHtml(r.max) + '" placeholder="' + escapeHtml(t('上限')) + '" aria-label="' + escapeHtml(t('上限')) + '">' +
      '<select class="form-select pgb-unit" id="pgbU_' + i + '" aria-label="' + escapeHtml(t('单位')) + '">' + _pgbUnitOptions(st.units, r.unit, f && f.unit ? String(f.unit) : '') + '</select>' +
      '<button class="btn btn-outline btn-xs" ' + gwAction('pgb.nodeRemoveRow', i) + '>' + escapeHtml(t('删除')) + '</button>' +
    '</div>';
  }).join('');
}

function _pgbSyncNodeRows() {
  if (!_pgbState || _pgbState.kind !== 'node') return;
  _pgbState.rows = _pgbState.rows.map(function (r, i) {
    var f = document.getElementById('pgbF_' + i); var mn = document.getElementById('pgbMin_' + i);
    var mx = document.getElementById('pgbMax_' + i); var u = document.getElementById('pgbU_' + i);
    return { field: f ? f.value : r.field, min: mn ? mn.value : r.min, max: mx ? mx.value : r.max, unit: u ? u.value : r.unit };
  });
}
function _pgbRerenderNodeRows() {
  var host = document.getElementById('pgbRows');
  if (host) host.innerHTML = _pgbNodeRowsHtml();
}

/** 打开某节点的物理约束编辑器（弹窗）。「在哪里改」与面板「编辑」按钮共用。 */
async function pgbOpenNodeConstraints(nodeId) {
  try {
    var graph = await _pgbLoadGraph();
    var node = null;
    graph.nodes.forEach(function (n) { if (n.node_id === nodeId) node = n; });
    if (!node) { showToast(t('找不到这个设备，可能已被删除'), 'error'); return; }
    var processCode = node.process_code || _pgCurrentProcessCode || '';
    var fields = await _pgbLoadFields(processCode);
    var units = await _pgbLoadUnits();
    var bound = [];
    try {
      var mr = await window.api.graph.listNodeMetrics(nodeId);
      bound = (mr && mr.data) ? mr.data : (Array.isArray(mr) ? mr : []);
    } catch (e) { bound = []; }
    var boundSet = {};
    bound.forEach(function (m) { boundSet[m.field_code] = true; });
    var boundFields = fields.filter(function (f) { return boundSet[f.field_code]; });
    var otherFields = fields.filter(function (f) { return !boundSet[f.field_code]; });
    var sp = _pgbSplitNodeConstraints(node.physical_constraints_json, fields);
    _pgbState = {
      kind: 'node', nodeId: nodeId, processCode: processCode, fields: fields, units: units,
      groups: [{ label: t('该设备已绑定的测点'), list: boundFields }, { label: t('本工艺其它参数'), list: otherFields }],
      rows: sp.rows, other: sp.other, original: node.physical_constraints_json || null,
    };
    var otherCount = Object.keys(sp.other).length;
    showModal(t('设备物理约束 · {name}', { name: node.display_name || '' }),
      '<div class="pgb-form">' +
        '<div class="pgb-hint">' + escapeHtml(t('这是设备自身的工作范围，决策和放大推演不会越过它。每一项选一个参数、填下限和上限；单位要与该参数在字段字典里的单位一致。')) + '</div>' +
        '<div id="pgbRows">' + _pgbNodeRowsHtml() + '</div>' +
        '<div><button class="btn btn-outline btn-sm" ' + gwAction('pgb.nodeAddRow') + '>' + escapeHtml(t('添加一项')) + '</button></div>' +
        (otherCount ? '<div class="pgb-hint">' + escapeHtml(t('另有 {n} 项设置按原样保留，这里不改动。', { n: otherCount })) + '</div>' : '') +
      '</div>',
      '<button class="btn btn-primary" ' + gwAction('pgb.nodeSave') + '>' + escapeHtml(t('保存')) + '</button>' +
      '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + escapeHtml(t('取消')) + '</button>',
      false
    );
  } catch (e) {
    showToast(t('打开编辑器失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
}

async function pgbNodeSave() {
  var st = _pgbState;
  if (!st || st.kind !== 'node') return;
  _pgbSyncNodeRows();
  var obj = {}; var seen = {};
  for (var i = 0; i < st.rows.length; i += 1) {
    var r = st.rows[i];
    if (!r.field) { showToast(t('第 {n} 项还没有选择参数', { n: i + 1 }), 'error'); return; }
    var label = _pgbFieldName(st.fields, r.field);
    if (seen[r.field]) { showToast(t('「{name}」重复了，同一个参数只能设置一项', { name: label }), 'error'); return; }
    seen[r.field] = true;
    var lo = _pgbParseNum(r.min); var hi = _pgbParseNum(r.max);
    if (lo.bad || hi.bad) { showToast(t('「{name}」的上下限必须都是数值', { name: label }), 'error'); return; }
    if (lo.empty && hi.empty) { showToast(t('「{name}」的上下限至少要填一端', { name: label }), 'error'); return; }
    if (!lo.empty && !hi.empty && lo.value >= hi.value) { showToast(t('「{name}」的下限必须小于上限', { name: label }), 'error'); return; }
    var entry = {};
    if (!lo.empty) entry.min = lo.value;
    if (!hi.empty) entry.max = hi.value;
    if (r.unit) entry.unit = r.unit;
    obj[r.field] = entry;
  }
  Object.keys(st.other).forEach(function (k) { if (!Object.prototype.hasOwnProperty.call(obj, k)) obj[k] = st.other[k]; });
  var json = Object.keys(obj).length ? JSON.stringify(obj) : null;
  var token = await _pgRequestEditToken();
  if (!token) { showToast(t('需要二次验证才能保存设备物理约束'), 'error'); return; }
  try {
    var res = await window.api.graph.updateNode(st.nodeId, { physicalConstraintsJson: json }, token);
    if (!res || !res.ok) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    var cell = _pgGraph && _pgGraph.getCellById(st.nodeId);
    if (cell) cell.setData(Object.assign({}, cell.getData() || {}, { physical_constraints_json: json }));
    closeModal();
    showToast(t('设备物理约束已保存'), 'success');
    pgbLoadNodeConstraints(st.nodeId);
  } catch (e) {
    showToast(t('保存失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
}

// ═══ 连线：设计参数 ═══════════════════════════════════════════════════════════

function _pgbExtraRowsHtml() {
  var st = _pgbState;
  if (!st.extra.length) return '<div class="pgb-empty">' + escapeHtml(t('没有其它设计参数。')) + '</div>';
  return st.extra.map(function (r, i) {
    return '<div class="pgb-row" data-pgb-extra="' + i + '">' +
      '<input class="form-input pgb-name" id="pgbEN_' + i + '" type="text" maxlength="40" value="' + escapeHtml(r.name) + '" placeholder="' + escapeHtml(t('名称')) + '" aria-label="' + escapeHtml(t('名称')) + '">' +
      '<input class="form-input pgb-num" id="pgbEV_' + i + '" type="text" value="' + escapeHtml(r.value) + '" placeholder="' + escapeHtml(t('取值')) + '" aria-label="' + escapeHtml(t('取值')) + '">' +
      '<button class="btn btn-outline btn-xs" ' + gwAction('pgb.edgeRemoveExtra', i) + '>' + escapeHtml(t('删除')) + '</button>' +
    '</div>';
  }).join('');
}
function _pgbSyncExtra() {
  if (!_pgbState || _pgbState.kind !== 'edge') return;
  _pgbState.extra = _pgbState.extra.map(function (r, i) {
    var n = document.getElementById('pgbEN_' + i); var v = document.getElementById('pgbEV_' + i);
    return { name: n ? n.value : r.name, value: v ? v.value : r.value };
  });
}
function _pgbRerenderExtra() {
  var host = document.getElementById('pgbExtra');
  if (host) host.innerHTML = _pgbExtraRowsHtml();
}

/** 打开某条连线的设计参数编辑器（弹窗）。 */
async function pgbOpenEdgeDesign(edgeId) {
  try {
    var graph = await _pgbLoadGraph();
    var edge = null;
    graph.edges.forEach(function (e) { if (e.edge_id === edgeId) edge = e; });
    if (!edge) { showToast(t('找不到这条连线，可能已被删除'), 'error'); return; }
    var nameOf = {};
    graph.nodes.forEach(function (n) { nameOf[n.node_id] = n.display_name || ''; });
    var fields = await _pgbLoadFields('');
    var units = await _pgbLoadUnits();
    var boundField = edge.linked_flow_field_code ? _pgbField(fields, edge.linked_flow_field_code) : null;
    var extraObj = _pgbParseObj(edge.design_params_json);
    var extra = []; var extraKept = {};
    Object.keys(extraObj).forEach(function (k) {
      var v = extraObj[k];
      if (typeof v === 'number' || typeof v === 'string') extra.push({ name: k, value: String(v) });
      else extraKept[k] = v;
    });
    _pgbState = { kind: 'edge', edgeId: edgeId, units: units, extra: extra, extraKept: extraKept };
    var media = {};
    graph.edges.forEach(function (e) { if (e.medium) media[e.medium] = true; });
    var mediaOpts = Object.keys(media).map(function (m) { return '<option value="' + escapeHtml(m) + '"></option>'; }).join('');
    var flowUnit = edge.flow_unit || '';
    var preferred = boundField && boundField.unit ? String(boundField.unit) : '';
    var title = t('连线设计参数 · {name}', { name: [nameOf[edge.from_node], nameOf[edge.to_node]].filter(function (x) { return !!x; }).join(' → ') });
    var field = function (label, inner) { return '<label class="pgb-field-block"><span class="pgb-label">' + escapeHtml(label) + '</span>' + inner + '</label>'; };
    showModal(title,
      '<div class="pgb-form">' +
        '<div class="pgb-hint">' + escapeHtml(t('这是这条管线的设计值，留空表示没有设计值。设计流量的单位要与绑定的流量参数一致。')) + '</div>' +
        field(t('介质'), '<input class="form-input" id="pgbMedium" type="text" maxlength="64" list="pgbMediaList" value="' + escapeHtml(edge.medium || '') + '"><datalist id="pgbMediaList">' + mediaOpts + '</datalist>') +
        '<div class="pgb-pair">' +
          field(t('设计压力（MPa）'), '<input class="form-input" id="pgbPressure" type="text" inputmode="decimal" value="' + escapeHtml(_pgbNumText(edge.design_pressure)) + '">') +
          field(t('设计温度（°C）'), '<input class="form-input" id="pgbTemperature" type="text" inputmode="decimal" value="' + escapeHtml(_pgbNumText(edge.design_temperature)) + '">') +
        '</div>' +
        '<div class="pgb-pair">' +
          field(t('设计流量'), '<input class="form-input" id="pgbFlow" type="text" inputmode="decimal" value="' + escapeHtml(_pgbNumText(edge.flow_quantity)) + '">') +
          field(t('流量单位'), '<select class="form-select" id="pgbFlowUnit">' + _pgbUnitOptions(units, flowUnit, preferred) + '</select>') +
        '</div>' +
        (boundField ? '<div class="pgb-hint">' + escapeHtml(t('绑定的流量参数：{name}，单位 {unit}', { name: boundField.field_name || boundField.field_code, unit: preferred || t('未登记') })) + '</div>'
                    : '<div class="pgb-hint">' + escapeHtml(t('这条连线还没有绑定流量参数（在「编辑连线端口」里绑定）。')) + '</div>') +
        '<div class="pgb-label">' + escapeHtml(t('其它设计参数')) + '</div>' +
        '<div id="pgbExtra">' + _pgbExtraRowsHtml() + '</div>' +
        '<div><button class="btn btn-outline btn-sm" ' + gwAction('pgb.edgeAddExtra') + '>' + escapeHtml(t('添加一项')) + '</button></div>' +
        (Object.keys(extraKept).length ? '<div class="pgb-hint">' + escapeHtml(t('另有 {n} 项设置按原样保留，这里不改动。', { n: Object.keys(extraKept).length })) + '</div>' : '') +
      '</div>',
      '<button class="btn btn-primary" ' + gwAction('pgb.edgeSave') + '>' + escapeHtml(t('保存')) + '</button>' +
      '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + escapeHtml(t('取消')) + '</button>',
      false
    );
  } catch (e) {
    showToast(t('打开编辑器失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
}

async function pgbEdgeSave() {
  var st = _pgbState;
  if (!st || st.kind !== 'edge') return;
  _pgbSyncExtra();
  var val = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
  var num = function (id, label, min) {
    var p = _pgbParseNum(val(id));
    if (p.bad) { showToast(t('{name}必须是数值', { name: label }), 'error'); return { fail: true }; }
    if (!p.empty && min != null && p.value < min) { showToast(t('{name}不能小于 {min}', { name: label, min: min }), 'error'); return { fail: true }; }
    return { value: p.value };
  };
  var pressure = num('pgbPressure', t('设计压力'), 0); if (pressure.fail) return;
  var temperature = num('pgbTemperature', t('设计温度'), -273.15); if (temperature.fail) return;
  var flow = num('pgbFlow', t('设计流量'), 0); if (flow.fail) return;
  var flowUnit = val('pgbFlowUnit') || null;
  if (flow.value != null && !flowUnit) { showToast(t('填写了设计流量，请同时选择流量单位'), 'error'); return; }
  var extraObj = {}; var seen = {};
  for (var i = 0; i < st.extra.length; i += 1) {
    var name = String(st.extra[i].name || '').trim(); var raw = String(st.extra[i].value == null ? '' : st.extra[i].value).trim();
    if (!name && !raw) continue;
    if (!name) { showToast(t('第 {n} 项其它设计参数缺少名称', { n: i + 1 }), 'error'); return; }
    if (seen[name]) { showToast(t('其它设计参数「{name}」重复了', { name: name }), 'error'); return; }
    seen[name] = true;
    extraObj[name] = (raw !== '' && isFinite(Number(raw))) ? Number(raw) : raw;
  }
  Object.keys(st.extraKept).forEach(function (k) { if (!Object.prototype.hasOwnProperty.call(extraObj, k)) extraObj[k] = st.extraKept[k]; });
  var params = {
    medium: val('pgbMedium').trim() || null,
    designPressure: pressure.value, designTemperature: temperature.value,
    flowQuantity: flow.value, flowUnit: flowUnit,
    designParamsJson: Object.keys(extraObj).length ? JSON.stringify(extraObj) : null,
  };
  var token = await _pgRequestEditToken();
  if (!token) { showToast(t('需要二次验证才能保存连线设计参数'), 'error'); return; }
  try {
    var res = await window.api.graph.updateEdge(st.edgeId, params, token);
    if (!res || !res.ok) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    // 就地刷新这条连线的标签（介质 / 流量），不重绘整张图
    try {
      var fresh = await _pgbLoadGraph();
      var cell = _pgGraph && _pgGraph.getCellById(st.edgeId);
      fresh.edges.forEach(function (e) {
        if (e.edge_id === st.edgeId && cell) cell.setLabels(_pgBuildEdgeConfig(e).labels || []);
      });
    } catch (e2) { /* 标签刷新失败不影响已保存的结果 */ }
    closeModal();
    showToast(t('连线设计参数已保存'), 'success');
  } catch (e) {
    showToast(t('保存失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
}

// ═══ 「在哪里改」待办消费（参数边界卡 / 组态检查跳来）══════════════════════════════
async function _pgConsumePendingBoundaryEdit() {
  var pending = window._pgPendingBoundaryEdit;
  if (!pending) return;
  window._pgPendingBoundaryEdit = null;
  try {
    // 目标不在当前工艺视图里：先切到它所在的工艺
    var wantProcess = pending.processCode || '';
    if (wantProcess && wantProcess !== _pgCurrentProcessCode && !(pending.nodeId && _pgGraph && _pgGraph.getCellById(pending.nodeId))) {
      var sel = document.getElementById('pgProcessFilter');
      if (sel) sel.value = wantProcess;
      await pgOnProcessFilterChange(wantProcess);
    }
    if (pending.nodeId && _pgGraph && _pgGraph.getCellById(pending.nodeId)) await _pgSelectNode(pending.nodeId);
    if (pending.focus === 'edge_design' && pending.edgeId) await pgbOpenEdgeDesign(pending.edgeId);
    else if (pending.focus === 'node_constraints' && pending.nodeId) await pgbOpenNodeConstraints(pending.nodeId);
  } catch (e) {
    showToast(t('打开编辑器失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
}

gwRegisterActions({
  'pgb.nodeOpen': function (nodeId) { return pgbOpenNodeConstraints(nodeId); },
  'pgb.nodeAddRow': function () {
    _pgbSyncNodeRows();
    _pgbState.rows.push({ field: '', min: '', max: '', unit: '' });
    _pgbRerenderNodeRows();
  },
  'pgb.nodeRemoveRow': function (idx) {
    _pgbSyncNodeRows();
    _pgbState.rows.splice(Number(idx), 1);
    _pgbRerenderNodeRows();
  },
  'pgb.nodeFieldChange': function (idx) {
    _pgbSyncNodeRows();
    var row = _pgbState.rows[Number(idx)];
    var f = row ? _pgbField(_pgbState.fields, row.field) : null;
    if (row && f && f.unit) row.unit = String(f.unit); // 选中参数后，单位默认取该参数登记的单位
    _pgbRerenderNodeRows();
  },
  'pgb.nodeSave': function () { return pgbNodeSave(); },
  'pgb.edgeOpen': function (edgeId) { return pgbOpenEdgeDesign(edgeId); },
  'pgb.edgeAddExtra': function () {
    _pgbSyncExtra();
    _pgbState.extra.push({ name: '', value: '' });
    _pgbRerenderExtra();
  },
  'pgb.edgeRemoveExtra': function (idx) {
    _pgbSyncExtra();
    _pgbState.extra.splice(Number(idx), 1);
    _pgbRerenderExtra();
  },
  'pgb.edgeSave': function () { return pgbEdgeSave(); },
});
