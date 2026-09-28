/* ══════════════════════════════════════════════════════════════════════════
 * 工艺组态页 · 字典管理「设备类目」Tab
 *
 * 从 page-process-graph.js 原样搬出（V6.4 O64-4 补偿性重构）。搬出的理由是
 * M1 可维护性门的「critical 文件严格只降不升」：U1 标题去重与 G2 按工艺分区布局
 * 使 page-process-graph.js 由 7574 行增至 7718 行，而门明令不得为过门调大基线，
 * 正确处置是拆成独立模块而不是回退这两项正当的功能改动。
 *
 * 搬迁纪律：函数体一个字节未改，仍为非模块脚本的顶层声明（因此仍是全局）。
 * 本页是全仓库唯一的懒加载页，故本文件必须登记在 app.js 的 _pageRuntimeScripts
 * 里、且排在 page-process-graph.js 之前——index.html 不加载本页任何脚本。
 * ══════════════════════════════════════════════════════════════════════════ */

// ── P0-A1 设备类目 Tab ───────────────────────────────────────────────────────

async function _pgDictLoadEquipClasses() {
  await _pgLoadEquipClasses();
  _pgDictRenderEquipClassPanel();
}

function _pgDictRenderEquipClassPanel() {
  var panel = document.getElementById('pgDictPanel_equipclass');
  if (!panel) return;

  var rows = _pgEquipClassList.length ? _pgEquipClassList.map(function(c) {
    var isBuiltin = c.is_builtin === 1;
    return '<tr data-search="' + escapeHtml(((c.class_code || '') + ' ' + (c.class_name || '')).toLowerCase()) + '">' +
      '<td style="padding:4px 6px;font-family:var(--font-mono,monospace);font-size:calc(11px * var(--font-scale))"><span style="display:inline-flex;align-items:center;gap:5px">' + window.pidMiniSymbol(c.class_code, { size: 14, color: 'var(--text-secondary)' }) + escapeHtml(c.class_code) + '</span></td>' +
      '<td style="padding:4px 6px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(t(c.class_name)) + '</td>' +
      '<td style="padding:4px 6px;font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + (isBuiltin ? t('内置') : t('自定义')) + '</td>' +
      '<td style="padding:4px 5px;text-align:right">' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictEditEquipClass', c.class_code) + ' style="margin-right:4px">' + t('编辑') + '</button>' +
        (!isBuiltin ? '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictDeleteEquipClass', c.class_code) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('删除') + '</button>' : '') +
      '</td>' +
    '</tr>';
  }).join('') : ('<tr><td colspan="4">' + _pgDictEmptyMsg(t('暂无设备类目')) + '</td></tr>');

  panel.innerHTML = _pgDictPanelShell({
    title: t('设备类目'), count: _pgEquipClassList.length,
    search: '<input class="form-input" ' + gwAction.on('input', 'pg.dictTabSearch', 'pgDictPanel_equipclass') + ' placeholder="' + escapeHtml(t('检索设备类目（编码 / 名称）')) + '" style="width:160px;font-size:calc(11px * var(--font-scale));height:28px;padding-top:3px;padding-bottom:3px">',
    actions: _pgDictAddBtn('openEquipClass', t('新增设备类目')),
    body:
      '<table class="gw-table w-full text-left" style="width:100%">' +
        '<thead style="' + _PG_DICT_THEAD_STICKY + '"><tr>' +
          '<th style="padding:6px 6px;font-size:calc(11px * var(--font-scale))">' + t('代码') + '</th>' +
          '<th style="padding:6px 6px;font-size:calc(11px * var(--font-scale))">' + t('名称') + '</th>' +
          '<th style="padding:6px 6px;font-size:calc(11px * var(--font-scale))">' + t('类型') + '</th>' +
          '<th style="padding:6px 6px"></th>' +
        '</tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table>'
  });
}

// #一致性：设备类目「新增」也走弹窗（编辑早已是弹窗，复用同一 _pgBuildEquipClassForm）。
window.pgDictOpenEquipClassEditor = function() {
  showModal(t('新增设备类目'), _pgBuildEquipClassForm(null),
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('pg.dictAddEquipClass') + '>' + t('添加') + '</button>', false);
};

// ⑨ 常见设备预设：选中后自动填充代码/端口/属性模板（设备图标统一由 P&ID 符号库渲染，无图标字段）。
// attr_template 字段格式与行业包一致（{key,label,unit,type,required}）。
var _PG_EQUIP_PRESETS = [
  { class_code: 'reactor',        class_name: '反应器',     ports: ['feed', 'product_out', 'vent'],
    attr_template: [ { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: true }, { key: 'design_temp_c', label: '设计温度', unit: '°C', type: 'number', required: true }, { key: 'design_pressure', label: '设计压力', unit: 'MPa', type: 'number', required: true } ] },
  { class_code: 'fractionator',   class_name: '分馏塔',     ports: ['feed', 'top_vapor', 'side_draw_1', 'bottoms', 'reflux'],
    attr_template: [ { key: 'tray_count', label: '理论板数', unit: '块', type: 'number', required: false }, { key: 'diameter_m', label: '塔径', unit: 'm', type: 'number', required: true } ] },
  { class_code: 'heat_exchanger', class_name: '换热器',     ports: ['hot_inlet', 'hot_outlet', 'cold_inlet', 'cold_outlet'],
    attr_template: [ { key: 'heat_area_m2', label: '换热面积', unit: 'm²', type: 'number', required: true }, { key: 'heat_duty_kw', label: '设计热负荷', unit: 'kW', type: 'number', required: true } ] },
  { class_code: 'furnace',        class_name: '加热炉',     ports: ['feed', 'outlet', 'flue_gas'],
    attr_template: [ { key: 'heat_duty_mw', label: '设计热负荷', unit: 'MW', type: 'number', required: true }, { key: 'outlet_temp_design', label: '设计出口温度', unit: '°C', type: 'number', required: true } ] },
  { class_code: 'pump',           class_name: '泵',         ports: ['inlet', 'outlet'],
    attr_template: [ { key: 'flow_m3h', label: '设计流量', unit: 'm³/h', type: 'number', required: true }, { key: 'head_m', label: '扬程', unit: 'm', type: 'number', required: true } ] },
  { class_code: 'drum_vessel',    class_name: '罐/缓冲罐',  ports: ['inlet', 'outlet', 'vent'],
    attr_template: [ { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: true } ] },
  { class_code: 'compressor',     class_name: '压缩机',     ports: ['suction', 'discharge'],
    attr_template: [ { key: 'flow_nm3h', label: '设计流量', unit: 'Nm³/h', type: 'number', required: true }, { key: 'pressure_ratio', label: '压比', unit: '', type: 'number', required: false } ] },
  { class_code: 'separator',      class_name: '分离器',     ports: ['feed', 'gas_out', 'liquid_out'],
    attr_template: [ { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: true } ] },
  { class_code: 'valve',          class_name: '阀门',       ports: ['inlet', 'outlet'],
    attr_template: [] },
  { class_code: 'tank',           class_name: '储罐',       ports: ['inlet', 'outlet'],
    attr_template: [ { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: true } ] },
  // —— #4① 补充：针状焦域核心单元 + 通用缺口（2026-06-25）——
  { class_code: 'coke_drum',     class_name: '焦炭塔',       ports: ['feed', 'vapor_out'],
    attr_template: [
      { key: 'diameter_m',         label: '塔径',         unit: 'm',   type: 'number', required: true },
      { key: 'height_m',           label: '切线高度',     unit: 'm',   type: 'number', required: true },
      { key: 'coking_temp_design', label: '设计焦化温度', unit: '°C',  type: 'number', required: true },
      { key: 'cycle_time_h',       label: '生焦周期',     unit: 'h',   type: 'number', required: false },
      { key: 'design_pressure',    label: '设计压力',     unit: 'MPa', type: 'number', required: false }
    ] },
  { class_code: 'rotary_kiln',   class_name: '回转窑(煅烧炉)', ports: ['feed', 'product_out', 'flue_gas'],
    attr_template: [
      { key: 'kiln_length_m',           label: '窑长',         unit: 'm',   type: 'number', required: true },
      { key: 'kiln_diameter_m',         label: '窑径',         unit: 'm',   type: 'number', required: true },
      { key: 'calcination_temp_design', label: '设计煅烧温度', unit: '°C',  type: 'number', required: true },
      { key: 'residence_time_h',        label: '物料停留时间', unit: 'h',   type: 'number', required: false }
    ] },
  { class_code: 'condenser',     class_name: '冷凝器',       ports: ['vapor_in', 'condensate_out', 'coolant_in', 'coolant_out'],
    attr_template: [
      { key: 'heat_area_m2', label: '换热面积',   unit: 'm²', type: 'number', required: true },
      { key: 'heat_duty_kw', label: '设计热负荷', unit: 'kW', type: 'number', required: true }
    ] },
  { class_code: 'reboiler',      class_name: '再沸器',       ports: ['liquid_in', 'vapor_return', 'heating_in', 'heating_out'],
    attr_template: [
      { key: 'heat_area_m2', label: '换热面积',   unit: 'm²', type: 'number', required: true },
      { key: 'heat_duty_kw', label: '设计热负荷', unit: 'kW', type: 'number', required: true }
    ] },
  { class_code: 'cyclone',       class_name: '旋风分离器',   ports: ['inlet', 'gas_out', 'solids_out'],
    attr_template: [
      { key: 'cut_size_um',       label: '分割粒径', unit: 'µm',  type: 'number', required: false },
      { key: 'pressure_drop_kpa', label: '设计压降', unit: 'kPa', type: 'number', required: false }
    ] },
  { class_code: 'mixer',         class_name: '混合器',       ports: ['inlet_a', 'inlet_b', 'outlet'],
    attr_template: [
      { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: false }
    ] },
];

/** ⑨ 选中预设 → 自动填充表单各字段（中文名/代码/端口/属性模板）。设备图标统一由 P&ID 符号库渲染，无图标字段。 */
window._pgEquipApplyPreset = function(idx) {
  var p = _PG_EQUIP_PRESETS[parseInt(idx, 10)];
  if (!p) return;
  function setVal(id, v) { var el = document.getElementById(id); if (el) el.value = v; }
  setVal('pgEqName', p.class_name);
  setVal('pgEqCode', p.class_code);
  setVal('pgEqPorts', (p.ports || []).join(', '));
  setVal('pgEqTpl', JSON.stringify(p.attr_template || [], null, 2));
};

function _pgBuildEquipClassForm(existing) {
  var code  = existing ? existing.class_code  : '';
  var name  = existing ? existing.class_name  : '';
  var tpl   = existing ? (existing.attr_template_json || '[]') : '[]';
  var ports = existing ? (existing.ports_json || '') : '';
  var sort  = existing ? String(existing.sort_order || 0) : '0';

  // 新增时提供"常见设备"预设下拉，一键带入代码/端口/属性模板（普通用户无需懂技术参数）。
  var presetSelect = existing ? '' :
    _pgDictLabel(t('常见设备（选一项自动填充，下方仍可微调）')) +
    '<select class="gw-select" ' + gwAction.on('change', 'pg.equipApplyPreset') + ' style="margin-bottom:4px">' +
      '<option value="">' + t('— 从常见设备选择 —') + '</option>' +
      _PG_EQUIP_PRESETS.map(function(p, i) {
        return '<option value="' + i + '">' + escapeHtml(t(p.class_name)) + '</option>';
      }).join('') +
    '</select>';

  return '<div style="display:flex;flex-direction:column;gap:6px">' +
    presetSelect +
    '<div style="display:flex;gap:6px">' +
      '<div style="flex:1">' + _pgDictLabel(t('中文名 *')) +
        '<input class="gw-input" id="pgEqName" value="' + escapeHtml(name) + '" placeholder="' + t('如 回转窑') + '"></div>' +
    '</div>' +
    // 高级设置：普通用户不必展开；代码/端口/排序/模板均可由预设自动填充
    '<details' + (existing ? ' open' : '') + ' style="margin-top:2px"><summary style="font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#6B7280);cursor:pointer;user-select:none">' + t('高级设置（代码 / 端口 / 属性模板，通常无需修改）') + '</summary>' +
    '<div style="padding:6px 0 2px;display:flex;flex-direction:column;gap:6px">' +
      '<div style="display:flex;gap:6px">' +
        '<div style="flex:1">' + _pgDictLabel(t('类目代码（唯一）')) +
          '<input class="gw-input" id="pgEqCode" value="' + escapeHtml(code) + '" placeholder="' + t('如 rotary_kiln') + '"' + (existing ? ' readonly' : '') + '></div>' +
        '<div style="flex:0 0 90px">' + _pgDictLabel(t('排序序号')) +
          '<input class="gw-input" id="pgEqSort" type="number" value="' + escapeHtml(sort) + '" min="0"></div>' +
      '</div>' +
      _pgDictLabel(t('可用端口（逗号分隔，如 inlet,outlet,feed）')) +
      '<input class="gw-input" id="pgEqPorts" value="' + escapeHtml(ports.replace(/[\[\]"]/g,'').replace(/,/g,', ')) + '" placeholder="inlet, outlet">' +
      _pgDictLabel(t('属性模板 JSON（留空则自动解析端口为空模板）')) +
      '<textarea class="gw-input" id="pgEqTpl" rows="3" style="font-family:var(--font-mono,monospace);font-size:calc(11px * var(--font-scale));resize:vertical">' + escapeHtml(tpl) + '</textarea>' +
    '</div></details>' +
  '</div>';
}

window.pgDictAddEquipClass = async function() {
  var code  = ((document.getElementById('pgEqCode') || {}).value || '').trim();
  var name  = ((document.getElementById('pgEqName') || {}).value || '').trim();
  var sort  = parseInt((document.getElementById('pgEqSort') || {}).value || '0', 10);
  var ports = (document.getElementById('pgEqPorts') || {}).value;
  var tpl   = (document.getElementById('pgEqTpl') || {}).value;

  if (!name) { showToast(t('名称不能为空'), 'error'); return; }
  // ⑨ 普通用户只填中文名时，自动从名称派生一个代码（小写英数下划线），无需手填技术代码
  if (!code) {
    code = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!code) code = 'equip_' + Date.now().toString(36);
  }
  var portsArr = ports ? ports.split(',').map(function(p) { return p.trim(); }).filter(Boolean) : [];
  var portsJson = portsArr.length ? JSON.stringify(portsArr) : null;
  var tplJson = '[]';
  if (tpl.trim()) {
    try { JSON.parse(tpl.trim()); tplJson = tpl.trim(); } catch (e) { showToast(t('属性模板 JSON 格式错误：') + gwApiErr(e, t('未知错误')), 'error'); return; }
  }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.graph.upsertEquipmentClass({ class_code: code, class_name: name, icon: null, attr_template_json: tplJson, ports_json: portsJson, sort_order: sort }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal(); // 新增走弹窗：成功后关闭
  showToast(t('设备类目已保存'), 'success');
  await _pgDictLoadEquipClasses();
  await _pgLoadEquipClasses();
};

window.pgDictEditEquipClass = async function(code) {
  var entry = _pgEquipClassList.find(function(c) { return c.class_code === code; });
  if (!entry) return;
  var token = await _pgRequestEditToken();
  if (!token) return;
  showModal(t('编辑设备类目：') + escapeHtml(code),
    _pgBuildEquipClassForm(entry),
    '<button class="btn btn-primary" ' + gwAction('pg.doSaveEquipClass', code, JSON.stringify(token)) + '>' + t('保存') + '</button>' +
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>',
    false
  );
};

window._pgDoSaveEquipClass = async function(code, tokenStr) {
  var token;
  try { token = JSON.parse(tokenStr); } catch (e) { token = tokenStr; }
  var name  = (document.getElementById('pgEqName') || {}).value;
  var sort  = parseInt((document.getElementById('pgEqSort') || {}).value || '0', 10);
  var ports = (document.getElementById('pgEqPorts') || {}).value;
  var tpl   = (document.getElementById('pgEqTpl') || {}).value;

  if (!name) { showToast(t('名称不能为空'), 'error'); return; }
  var portsArr = ports ? ports.split(',').map(function(p) { return p.trim(); }).filter(Boolean) : [];
  var portsJson = portsArr.length ? JSON.stringify(portsArr) : null;
  var tplJson = '[]';
  if (tpl.trim()) {
    try { JSON.parse(tpl.trim()); tplJson = tpl.trim(); } catch (e) { showToast(t('属性模板 JSON 格式错误：') + gwApiErr(e, t('未知错误')), 'error'); return; }
  }
  var res = await window.api.graph.upsertEquipmentClass({ class_code: code, class_name: name, icon: null, attr_template_json: tplJson, ports_json: portsJson, sort_order: sort }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal();
  showToast(t('设备类目已保存'), 'success');
  await _pgDictLoadEquipClasses();
  await _pgLoadEquipClasses();
};

window.pgDictDeleteEquipClass = function(code) {
  showConfirmModal(t('确认删除设备类目"') + code + t('"？此操作不可恢复。'), async function() {
    var token = await _pgRequestEditToken();
    if (!token) return;
    var res = await window.api.graph.deleteEquipmentClass(code, token);
    if (!res || res.ok === false) {
      showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error');
      return;
    }
    showToast(t('设备类目已删除'), 'success');
    await _pgDictLoadEquipClasses();
    await _pgLoadEquipClasses();
  }, true);
};
