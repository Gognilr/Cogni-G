/* ══════════════════════════════════════════════════════════════════════════
 * 工艺组态页 · 字典管理「单位」与「物性关联式」两个 Tab
 *
 * 同 dict-equipment-class-tab.js：V6.4 O64-4 的补偿性重构，函数体未改，
 * 仍为全局顶层声明，随懒加载清单一起加载。
 * ══════════════════════════════════════════════════════════════════════════ */

// ── 方案B：单位库管理（字典管理「单位」Tab）─────────────────────────────────
var _pgUnitList = [];
async function _pgDictLoadUnits() {
  try { var r = await window.api.unit.listAll(); _pgUnitList = (r && r.ok && r.data) ? r.data : []; }
  catch (e) { _pgUnitList = []; }
  _pgDictRenderUnitPanel();
}
function _pgDictRenderUnitPanel() {
  var el = document.getElementById('pgDictPanel_unit');
  if (!el) return;
  var groupsOrder = [], byGroup = {};
  _pgUnitList.forEach(function(u) {
    if (!byGroup[u.group_label]) { byGroup[u.group_label] = []; groupsOrder.push(u.group_label); }
    byGroup[u.group_label].push(u);
  });
  var listHtml = groupsOrder.length ? groupsOrder.map(function(g) {
    var chips = byGroup[g].map(function(u) {
      var isUser = u.pack_id === 'user';
      var conv = u.convertible ? (' · ' + t('可换算') + (u.dimension ? ('(' + escapeHtml(u.dimension) + ')') : '')) : '';
      var srcTag = isUser
        ? ('<span style="font-size:calc(9px * var(--font-scale));color:var(--primary,#6366F1);margin-left:4px">' + t('本厂') + '</span>')
        : (u.pack_id && u.pack_id !== 'builtin' ? '<span style="font-size:calc(9px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-left:4px">' + escapeHtml(u.pack_id) + '</span>' : '');
      var del = isUser
        ? '<span ' + gwAction('pg.unitDelete', String(u.unit_code)) + ' title="' + t('删除此单位') + '" style="cursor:pointer;color:var(--danger,#E11D48);margin-left:6px;font-weight:600">✕</span>'
        : '';
      return '<span data-search="' + escapeHtml(((u.unit_code || '') + ' ' + (u.display_label || '')).toLowerCase()) + '" style="display:inline-flex;align-items:center;padding:3px 8px;margin:3px;border:1px solid var(--color-border-base,rgba(255,255,255,0.08));border-radius:12px;font-size:calc(11px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)" title="' + escapeHtml(String(u.unit_code)) + conv + '">' + escapeHtml(u.display_label) + srcTag + del + '</span>';
    }).join('');
    return '<div data-unit-group="' + escapeHtml(g) + '" style="margin-bottom:10px"><div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-bottom:2px">' + escapeHtml(t(g)) + '</div><div>' + chips + '</div></div>';
  }).join('') : _pgDictEmptyMsg(t('暂无单位'));
  el.innerHTML = _pgDictPanelShell({
    title: t('单位库'), count: _pgUnitList.length,
    search: '<input class="form-input" ' + gwAction.on('input', 'pg.dictUnitSearch') + ' placeholder="' + escapeHtml(t('检索单位（符号 / 代码）')) + '" style="width:140px;font-size:calc(11px * var(--font-scale))">',
    actions: _pgDictAddBtn('openUnit', t('新增单位')),
    bodyPad: true,
    body: listHtml
  }) +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:6px;line-height:1.6;flex-shrink:0">' +
      t('录入单位库（全系统下拉共用）。带「本厂」标记的为新增单位、可删除；带换算因子的同时参与单位换算。') + '</div>';
}
window._pgUnitOpenAddModal = function() {
  // 量纲下拉对齐 unit_conversions 的换算族；选「无」则仅作录入单位不参与换算
  var dims = [['', '（无换算关系 / 无量纲）'], ['pressure', '压力'], ['temperature', '温度'], ['flow', '流量'], ['mass', '质量'], ['length', '长度'], ['volume', '体积']];
  var groups = (window.UNIT_OPTIONS || []).map(function(g) { return g.group; });
  if (!groups.length) groups = [t('其他')];
  var body =
    '<div class="form-group"><label class="form-label">' + t('单位显示符 *') + '</label><input class="form-input" id="pgUnitDisplay" placeholder="' + t('如 kgf/cm²、μS/cm') + '"></div>' +
    '<div class="form-group"><label class="form-label">' + t('归类 *') + '</label><select class="form-select" id="pgUnitGroup">' + groups.map(function(g) { return '<option value="' + escapeHtml(g) + '">' + escapeHtml(g) + '</option>'; }).join('') + '</select></div>' +
    '<div class="form-group"><label class="form-label">' + t('量纲（可换算时必填）') + '</label><select class="form-select" id="pgUnitDim" ' + gwAction.on('change', 'pg.unitToggleFactor') + '>' + dims.map(function(d) { return '<option value="' + d[0] + '">' + escapeHtml(t(d[1])) + '</option>'; }).join('') + '</select></div>' +
    '<div class="form-group" id="pgUnitFactorWrap" style="display:none">' +
      '<label class="form-label">' + t('换算因子（基准值 = 本单位值 × 因子 + 偏移）') + '</label>' +
      '<div style="display:flex;gap:8px"><input class="form-input" id="pgUnitFactor" type="number" step="any" placeholder="' + t('因子') + '" style="flex:1"><input class="form-input" id="pgUnitOffset" type="number" step="any" placeholder="' + t('偏移(默认0)') + '" style="flex:1"></div>' +
      '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:4px">' + t('例：kgf/cm²→压力(基准 Pa) 因子=98066.5；不填则仅作录入单位、不参与换算。') + '</div>' +
    '</div>';
  showModal(t('新增单位'), body, '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button><button class="btn btn-primary" ' + gwAction('pg.unitSubmitAdd') + '>' + t('确认新增') + '</button>');
};
window._pgUnitToggleFactor = function() {
  var dim = document.getElementById('pgUnitDim'), wrap = document.getElementById('pgUnitFactorWrap');
  if (wrap) wrap.style.display = (dim && dim.value) ? 'block' : 'none';
};
window._pgUnitSubmitAdd = async function() {
  var display = (document.getElementById('pgUnitDisplay') || {}).value || '';
  var group = (document.getElementById('pgUnitGroup') || {}).value || '';
  var dim = (document.getElementById('pgUnitDim') || {}).value || '';
  var factor = (document.getElementById('pgUnitFactor') || {}).value || '';
  var offset = (document.getElementById('pgUnitOffset') || {}).value || '';
  if (!display.trim()) { showToast(t('请填写单位显示符'), 'error'); return; }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var params = { display_label: display.trim(), group_label: group, dimension: dim || null };
  if (dim && String(factor).trim() !== '') { params.factor = parseFloat(factor); params.offset = offset === '' ? 0 : parseFloat(offset); }
  var r = await window.api.unit.add(params, token);
  if (!r || r.ok === false) { showToast(gwApiErr(r, t('新增失败')), 'error'); return; }
  closeModal();
  showToast(t('单位已新增'), 'success');
  await _pgDictLoadUnits();
  if (typeof window._hydrateUnitOptions === 'function') await window._hydrateUnitOptions(); // 刷新全局下拉缓存
};
window._pgUnitDelete = async function(code) {
  var token = await _pgRequestEditToken();
  if (!token) return;
  var r = await window.api.unit.delete(code, token);
  if (!r || r.ok === false) { showToast(gwApiErr(r, t('删除失败')), 'error'); return; }
  showToast(t('单位已删除'), 'success');
  await _pgDictLoadUnits();
  if (typeof window._hydrateUnitOptions === 'function') await window._hydrateUnitOptions();
};

function _pgDictRenderPropCorrPanel() {
  var el = document.getElementById('pgDictPanel_propCorr');
  if (!el) return;

  var typeLabel = { antoine: 'Antoine 方程', polynomial: '多项式', vogel: 'Vogel 粘度' };
  var rows = _pgPropCorrList.length ? _pgPropCorrList.map(function(c, idx) {
    var style = c.enabled ? '' : 'opacity:0.4';
    return '<tr data-search="' + escapeHtml(((c.name || '') + ' ' + (c.fluid || '') + ' ' + (c.output_property || '')).toLowerCase()) + '" style="border-bottom:1px solid var(--color-border-subtle,rgba(255,255,255,0.04));' + style + '">' +
      '<td style="padding:4px 5px;font-size:calc(11px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(c.name) + '</td>' +
      '<td style="padding:4px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#6B7280)">' + escapeHtml(c.fluid) + '</td>' +
      '<td style="padding:4px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#6B7280)">' + escapeHtml(c.output_property) + '</td>' +
      '<td style="padding:4px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#6B7280)">' + escapeHtml(t(typeLabel[c.formula_type] || c.formula_type)) + '</td>' +
      '<td style="padding:4px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + escapeHtml(c.unit || '—') + '</td>' +
      '<td style="padding:4px 5px;text-align:right;white-space:nowrap">' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.propCorrEdit', idx) + ' style="margin-right:4px">' + t('编辑') + '</button>' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.propCorrDelete', c.id) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('删除') + '</button>' +
      '</td>' +
    '</tr>';
  }).join('') : _pgDictEmptyMsg(t('暂无物性关联式，点击右上角「＋ 新增关联式」添加。CoolProp 不可用时回退此处配置。'));

  el.innerHTML = _pgDictPanelShell({
    title: t('物性关联式'), count: _pgPropCorrList.length,
    search: '<input class="form-input" ' + gwAction.on('input', 'pg.dictTabSearch', 'pgDictPanel_propCorr') + ' placeholder="' + escapeHtml(t('检索关联式（名称 / 流体 / 物性）')) + '" style="width:180px;font-size:calc(11px * var(--font-scale))">',
    actions: _pgDictAddBtn('openPropCorr', t('新增关联式')),
    body:
      '<table style="width:100%;border-collapse:collapse">' +
        '<thead style="' + _PG_DICT_THEAD_STICKY + '">' +
          '<tr style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' +
            '<th style="text-align:left;padding:6px 5px">' + t('名称') + '</th>' +
            '<th style="text-align:left;padding:6px 5px">' + t('流体') + '</th>' +
            '<th style="text-align:left;padding:6px 5px">' + t('目标物性') + '</th>' +
            '<th style="text-align:left;padding:6px 5px">' + t('公式类型') + '</th>' +
            '<th style="text-align:left;padding:6px 5px">' + t('单位') + '</th>' +
            '<th class="col-num"></th>' +
          '</tr>' +
        '</thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table>'
  }) +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:6px;line-height:1.6;flex-shrink:0">' +
      t('物性查询优先使用 CoolProp（ML 服务 /prop_lookup）；CoolProp 不可用时回退此处配置的 Antoine 方程或多项式关联式。用于：相态合理性校验 Tsat 计算、compute_expr 派生字段和 prop_lookup 工具调用。') +
    '</div>';
}

// #一致性：物性关联式「新增」也走弹窗（编辑早已是弹窗）。表单与原内联段一致，含常用预设。
function _pgPropCorrAddFormHtml() {
  return '' +
    // ⑧ 常用 Antoine 预设：选一项自动带入名称/流体/目标物性/参数 JSON，无需手算系数
    _pgDictLabel(t('常用预设（选一项自动填充下方所有参数，可再微调）')) +
    '<select class="form-select" ' + gwAction.on('change', 'pg.propCorrApplyPreset') + ' style="font-size:calc(11px * var(--font-scale));margin-bottom:6px;width:100%">' +
      '<option value="">' + t('— 从常用预设选择 —') + '</option>' +
      _PG_PROPCORR_PRESETS.map(function(p, i) { return '<option value="' + i + '">' + escapeHtml(t(p.name)) + '</option>'; }).join('') +
    '</select>' +
    '<div style="display:flex;gap:6px;margin-bottom:6px;align-items:flex-end">' +
      '<div style="flex:2">' + _pgDictLabel(t('名称 *')) +
        '<input class="form-input" id="pgPropCorrName" placeholder="' + t('水蒸气压 Antoine') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
      '<div style="flex:1">' + _pgDictLabel(t('流体名 *（CoolProp 风格）')) +
        '<input class="form-input" id="pgPropCorrFluid" list="pgPropCorrFluidList" placeholder="Water" style="font-size:calc(11px * var(--font-scale))">' +
        _pgFluidDatalistHtml('pgPropCorrFluidList') + '</div>' +
    '</div>' +
    '<div style="display:flex;gap:6px;margin-bottom:6px;align-items:flex-end">' +
      '<div style="flex:1">' + _pgDictLabel(t('目标物性 *（psat/tsat/rho/mu/cp/h）')) +
        '<input class="form-input" id="pgPropCorrOutput" placeholder="psat" style="font-size:calc(11px * var(--font-scale))"></div>' +
      '<div style="flex:1">' + _pgDictLabel(t('公式类型 *')) +
        '<select class="form-select" id="pgPropCorrType" style="font-size:calc(11px * var(--font-scale))" ' + gwAction.on('change', 'pg.propCorrTypeHint') + '>' +
          '<option value="antoine">' + t('Antoine 方程（log10(P_mmHg)=A-B/(C+T_°C)）') + '</option>' +
          '<option value="polynomial">' + t('多项式（y=Σ aᵢ·xⁱ）') + '</option>' +
          '<option value="vogel">' + t('Vogel 粘度（ln μ=A+B/(C+T_°C)）') + '</option>' +
        '</select></div>' +
      '<div style="flex:1">' + _pgDictLabel(t('结果单位')) +
        '<input class="form-input" id="pgPropCorrUnit" placeholder="MPa / kg/m³ ..." style="font-size:calc(11px * var(--font-scale))"></div>' +
    '</div>' +
    '<div id="pgPropCorrTypeHint" style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-bottom:6px">' +
      t('Antoine 参数 JSON 示例：') + '<code>{"A":8.07131,"B":1730.63,"C":233.426}</code>' + t('（水，T 适用范围 1–100°C，P_mmHg）') +
    '</div>' +
    '<div style="margin-bottom:6px">' + _pgDictLabel(t('参数 JSON *')) +
      '<input class="form-input" id="pgPropCorrParams" placeholder=\'{"A":8.07131,"B":1730.63,"C":233.426}\' style="font-size:calc(11px * var(--font-scale));width:100%;box-sizing:border-box"></div>' +
    '<div style="margin-bottom:6px">' + _pgDictLabel(t('有效范围 JSON（可选）')) +
      '<input class="form-input" id="pgPropCorrRange" placeholder=\'{"T_min":1,"T_max":100}\' style="font-size:calc(11px * var(--font-scale));width:100%;box-sizing:border-box"></div>';
}

window.pgPropCorrOpenAddModal = function() {
  showModal(t('新增物性关联式'), _pgPropCorrAddFormHtml(),
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('pg.propCorrAdd') + '>＋ ' + t('添加关联式') + '</button>', false);
  // 首屏预填类型提示：弹窗刚 showModal 出来，节点可能还没进 DOM（reduced-motion 下时序会变）。
  try { _pgPropCorrTypeHint(); } catch (_e) { /* 提示是锦上添花：取不到就等用户切换类型时再渲染，不打断新增流程 */ }
};

function _pgPropCorrTypeHint() {
  var sel = (document.getElementById('pgPropCorrType') || {}).value || 'antoine';
  var hint = document.getElementById('pgPropCorrTypeHint');
  if (!hint) return;
  if (sel === 'antoine') {
    hint.innerHTML = t('Antoine 参数 JSON 示例：') + '<code>{"A":8.07131,"B":1730.63,"C":233.426}</code>' + t('（水，1–100°C，P_mmHg）');
  } else if (sel === 'vogel') {
    hint.innerHTML = t('Vogel 粘度参数 JSON 示例：') + '<code>{"A":-3.7188,"B":578.919,"C":137.546,"T_min":0,"T_max":100}</code>' + t('（水，0–100°C，mPa·s）');
  } else {
    hint.innerHTML = t('多项式参数 JSON 示例：') + '<code>{"coeffs":[1000,−0.5,0.002],"x_min":0,"x_max":90}</code>' + t('（y=1000−0.5x+0.002x²，x=温度°C）');
  }
}

window._pgPropCorrAdd = async function() {
  var name    = ((document.getElementById('pgPropCorrName')   || {}).value || '').trim();
  var fluid   = ((document.getElementById('pgPropCorrFluid')  || {}).value || '').trim();
  var output  = ((document.getElementById('pgPropCorrOutput') || {}).value || '').trim();
  var type    = ((document.getElementById('pgPropCorrType')   || {}).value || 'antoine');
  var unit    = ((document.getElementById('pgPropCorrUnit')   || {}).value || '').trim() || null;
  var params  = ((document.getElementById('pgPropCorrParams') || {}).value || '').trim();
  var range   = ((document.getElementById('pgPropCorrRange')  || {}).value || '').trim() || null;
  if (!name || !fluid || !output || !params) { showToast(t('名称、流体、目标物性和参数 JSON 不能为空'), 'error'); return; }
  try { JSON.parse(params); } catch (e) { showToast(t('参数 JSON 格式错误: ') + gwApiErr(e, t('未知错误')), 'error'); return; }
  if (range) { try { JSON.parse(range); } catch (e) { showToast(t('有效范围 JSON 格式错误: ') + gwApiErr(e, t('未知错误')), 'error'); return; } }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.prop.upsertCorrelation({
    name: name, fluid: fluid, output_property: output, formula_type: type,
    unit: unit, params_json: params, valid_range_json: range,
  }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal(); // 新增走弹窗：成功后关闭
  showToast(t('关联式已添加'), 'success');
  await _pgDictLoadPropCorr();
};

window._pgPropCorrEdit = function(idx) {
  var c = _pgPropCorrList[idx];
  if (!c) return;
  var typeLabel = { antoine: 'Antoine 方程', polynomial: '多项式', vogel: 'Vogel 粘度' };
  var body =
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#6B7280);margin-bottom:10px">' +
      t('关联式：') + '<strong>' + escapeHtml(c.name) + '</strong>（' + escapeHtml(t(typeLabel[c.formula_type] || c.formula_type)) + '）<br>' +
      t('流体：') + escapeHtml(c.fluid) + '  ' + t('目标物性：') + escapeHtml(c.output_property) + (c.unit ? '  ' + t('单位：') + escapeHtml(c.unit) : '') +
    '</div>' +
    '<div>' + _pgDictLabel(t('参数 JSON')) +
      '<textarea id="pgPropCorrEditParams" style="width:100%;box-sizing:border-box;height:80px;font-family:monospace;font-size:calc(11px * var(--font-scale));padding:6px;background:var(--color-bg-base,#0F1117);border:1px solid var(--color-border-base);border-radius:4px;color:var(--color-text-primary)">' +
        escapeHtml(c.params_json || '{}') +
      '</textarea></div>' +
    '<div>' + _pgDictLabel(t('有效范围 JSON（可选）')) +
      '<input class="form-input" id="pgPropCorrEditRange" value="' + escapeHtml(c.valid_range_json || '') + '" style="font-size:calc(11px * var(--font-scale));width:100%;box-sizing:border-box"></div>';
  showModal(t('编辑物性关联式'), body,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('pg.propCorrSaveEdit', c.id) + '>' + t('保存') + '</button>'
  );
};

window._pgPropCorrSaveEdit = async function(id) {
  var params = ((document.getElementById('pgPropCorrEditParams') || {}).value || '').trim();
  var range  = ((document.getElementById('pgPropCorrEditRange')  || {}).value || '').trim() || null;
  if (!params) { showToast(t('参数 JSON 不能为空'), 'error'); return; }
  try { JSON.parse(params); } catch (e) { showToast(t('参数 JSON 格式错误: ') + gwApiErr(e, t('未知错误')), 'error'); return; }
  if (range) { try { JSON.parse(range); } catch (e) { showToast(t('有效范围 JSON 格式错误: ') + gwApiErr(e, t('未知错误')), 'error'); return; } }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var c = _pgPropCorrList.find(function(x){ return x.id === id; });
  if (!c) { showToast(t('关联式不存在'), 'error'); return; }
  var res = await window.api.prop.upsertCorrelation({
    id: id, name: c.name, fluid: c.fluid, output_property: c.output_property,
    formula_type: c.formula_type, unit: c.unit, params_json: params, valid_range_json: range,
  }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal();
  showToast(t('关联式已更新'), 'success');
  await _pgDictLoadPropCorr();
};

window._pgPropCorrDelete = function(id) {
  showModal(t('确认删除'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认删除该物性关联式？此操作不可恢复。') + '</div>',
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('pg.confirmPropCorrDelete', id) + '>' + t('确认删除') + '</button>'
  );
};

window._pgDoPropCorrDelete = async function(id) {
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.prop.deleteCorrelation(id, token);
  if (!res || res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(t('关联式已删除'), 'success');
  await _pgDictLoadPropCorr();
};
