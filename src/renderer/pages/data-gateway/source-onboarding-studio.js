// ============================================================
// V6.1 · 管理员数据源接入配置台（GwSourceOnboarding）
//
// 只读依赖（务必先读）：
//  · docs/V6.1/PLAN-导入流水线与生产批次闭环.md 对应小节（数据源接入配置台）；
//  · src/services/source-profile-service.ts（SaveSourceProfileDraftSchema /
//    SourceProfileRefSchema / PublishSourceMappingRevisionSchema /
//    ResolveExactMappingsSchema 的真实字段名与状态机）；
//  · src/services/mapping-revision-service.ts（PreviewMappingRevisionImpactSchema /
//    BackfillSelectedReceiptsSchema，两者均 .strict()）；
//  · src/main/ipc/source-profile.ts、src/main/ipc/mapping-revision.ts（鉴权与 token 约定）。
//
// 裁定对齐：
//  · 裁定24：新来源一次配置（来源档案首配向导），后续同来源自动复用；
//  · 裁定25：映射必须有来源作用域（来源档案 + 工艺 + 原始位号共同确定规则）；
//  · 裁定26：只自动应用确定性规则，歧义/冲突必须人工确认（本台不做任何"猜测式"自动归属）；
//  · 裁定29：改规则前必须显示影响（previewImpact 强制前置，见 _confirmPublishMappingRevision），
//    改后只安全回灌明确选择的回执（见 _confirmBackfill，禁止"全选所有回执"式默认全勾）。
//
// 权限边界：全部入口仅管理员可见；非管理员整个模块只渲染一行权限说明，不发起任何写请求、
// 不渲染任何写按钮（角色判定沿用既有约定：currentUserInfo.role === 'admin'）。
//
// 映射 revision 不允许原地改写。回退通过“读取旧快照→影响预览→审批→发布新 revision”
// 完成，旧版本和治理事实保持不可变；发布时后端再次校验影响范围 hash，防止预览后竞态。
//
// 用法：GwSourceOnboarding.render(container, opts)
// ============================================================

(function () {
  'use strict';

  // ── 模块内部状态 ─────────────────────────────────────────────────────────
  var _container = null;
  var _section = 'profiles'; // profiles | legacy | publish | backfill

  var _profiles = [];
  var _profilesLoaded = false;
  var _legacyList = [];
  var _legacyLoaded = false;
  // V6.7 B1：旧映射批量归属的勾选态，键为 legacy_mapping_id。
  // 首客验收实测：29 条映射逐条「引用」，每条都跳一次区④再跳回来 = 58 次往返。
  var _legacySelected = Object.create(null);
  var _processOptions = null;
  var _dictFieldsByProcess = Object.create(null);

  // 首配向导
  var _wizardOpen = false;
  var _wizardMode = null; // 'create' | 'edit' | 'revise'
  var _wizardBase = null; // { profile_id, version?, base_version?, expected_revision }
  var _wizardPrefill = null; // 标量字段初值（仅用于渲染 value=）
  var _wizardQualityKv = [{ key: '', value: '' }];
  var _wizardUnitKv = [{ key: '', value: '' }];
  var _wizardSaving = false;

  // 映射规则发布
  var _pubProfileKey = ''; // profile_id + '@' + version
  var _pubProfile = null;  // 当前选中的已审批来源档案（SourceProfileView）
  var _pubRows = [_emptyPubRow()];
  var _pubPreview = null;            // previewRevisionImpact() 返回
  var _pubPreviewSignature = '';     // 生成 _pubPreview 时的入参快照（JSON），用于判定是否失效
  var _pubPreviewing = false;
  var _pubPublishing = false;
  var _pubChangeSummary = '';
  var _pubApprovalReason = '';
  var _pubHistory = [];
  var _pubHistoryLoaded = false;
  var _pubHistoryLoading = false;
  var _pubRevocations = [];
  var _pubRevoking = false;

  // 安全回灌
  var _bfScope = 'SCOPED';
  var _bfReceipts = [];
  var _bfLoaded = false;
  var _bfLoading = false;
  var _bfSelected = Object.create(null); // batch_id(string) -> true，仅显式勾选写入
  var _bfProfileKey = '';
  var _bfProfile = null;
  var _bfMappingRevision = null;
  var _bfRunning = false;
  var _bfResult = null;

  var _cachedToken = null;
  var _cachedTokenAt = 0;
  var _TOKEN_TTL_MS = 8 * 60 * 60 * 1000; // 与后端 historian.import 8h TTL 对齐

  function isEmbedded() { return !!_container; }

  function _isAdminRole() {
    return (typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role === 'admin');
  }

  function _emptyPubRow() {
    return { raw_tag: '', field_code: '', scale_factor: 1, offset_value: 0, source_unit: '', target_unit: '', legacy_mapping_id: null };
  }

  async function _requestToken() {
    if (_cachedToken && (Date.now() - _cachedTokenAt) < _TOKEN_TTL_MS) return _cachedToken;
    var token = null;
    try {
      token = await requestCapabilityToken('historian.import', t('修改数据源接入规则、发布映射版本或回灌历史数据均为高危操作，请再次输入密码'));
    } catch (e) { /* 用户取消 */ }
    if (token) { _cachedToken = token; _cachedTokenAt = Date.now(); }
    return token;
  }

  // ── 入口 ─────────────────────────────────────────────────────────────────
  async function render(container, opts) {
    _container = container;
    if (!container) return;
    if (!_isAdminRole()) {
      container.innerHTML = gwEmpty({
        icon: 'locked',
        title: t('数据源接入配置台仅管理员可用'),
        desc: t('普通账号无法查看或修改来源档案、映射规则与安全回灌；如需处理未知来源，请联系管理员。'),
      });
      return;
    }
    container.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + escapeHtml(t('正在加载数据源接入配置台…')) + '</p></div>';
    await _ensureProcesses();
    await _ensureProfiles(true);
    _paint();
  }

  async function _ensureProcesses() {
    if (_processOptions !== null) return;
    try {
      var r = await window.api.graph.listProcesses();
      _processOptions = (r && r.ok && r.data) ? r.data : [];
    } catch (e) { _processOptions = []; }
  }

  async function _ensureDictFields(processCode) {
    var key = processCode || '';
    if (_dictFieldsByProcess[key]) return _dictFieldsByProcess[key];
    var list = [];
    try {
      var r = await window.api.dict.listFields(undefined, processCode || undefined);
      list = (r && r.ok && r.data) ? r.data : [];
    } catch (e) { list = []; }
    _dictFieldsByProcess[key] = list;
    return list;
  }

  async function _ensureProfiles(force) {
    if (_profilesLoaded && !force) return;
    try {
      var r = await window.api.sourceProfile.list();
      _profiles = (r && r.ok && r.data) ? r.data : [];
    } catch (e) { _profiles = []; }
    _profilesLoaded = true;
  }

  async function _ensureLegacy(force) {
    if (_legacyLoaded && !force) return;
    try {
      var r = await window.api.sourceProfile.listLegacyExactMappings();
      _legacyList = (r && r.ok && r.data) ? r.data : [];
    } catch (e) { _legacyList = []; }
    _legacyLoaded = true;
  }

  function _idemKey(prefix) {
    return prefix + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  }

  function _profileByKey(key) {
    for (var i = 0; i < _profiles.length; i++) {
      var p = _profiles[i];
      if ((p.profile_id + '@' + p.version) === key) return p;
    }
    return null;
  }

  function _numOrDefault(str, def) {
    var s = String(str == null ? '' : str).trim();
    if (!s) return def;
    var n = parseFloat(s);
    return isFinite(n) ? n : NaN;
  }

  function _intOrNull(str) {
    var s = String(str == null ? '' : str).trim();
    if (!s) return null;
    var n = parseInt(s, 10);
    return (isFinite(n) && String(n) === s.replace(/^0+(?=\d)/, '')) || isFinite(n) ? n : NaN;
  }

  // ── 绘制 ─────────────────────────────────────────────────────────────────
  function _paint() {
    if (!_container) return;
    _container.innerHTML =
      _navHtml() +
      (_section === 'profiles' ? _profilesSectionHtml() :
        _section === 'legacy' ? _legacySectionHtml() :
        _section === 'publish' ? _publishSectionHtml() :
        _backfillSectionHtml());
  }

  function _navHtml() {
    var tabs = [
      ['profiles', t('来源档案')],
      ['legacy', t('旧映射待归属')],
      ['publish', t('映射规则发布')],
      ['backfill', t('安全回灌')],
    ];
    var body = tabs.map(function (tb) {
      var active = _section === tb[0];
      return '<div class="audit-tab' + (active ? ' active' : '') + '" tabindex="0" role="tab" ' + gwAction('src.switchSection', tb[0]) + '>' + escapeHtml(tb[1]) + '</div>';
    }).join('');
    return '<div class="audit-tabs" style="display:flex;align-items:center;flex-wrap:wrap;margin-bottom:10px">' + body + '</div>';
  }

  // ══════════════════════════════════════════════════════════════════════
  // 区①：来源档案列表 + 区②：首配向导
  // ══════════════════════════════════════════════════════════════════════

  function _statusLabel(status) {
    if (status === 'draft') return t('草稿');
    if (status === 'approved') return t('已发布');
    if (status === 'disabled') return t('已停用');
    return status;
  }

  function _statusColor(status) {
    if (status === 'approved') return 'var(--success,var(--color-legacy-16a34a))';
    if (status === 'disabled') return 'var(--text-muted)';
    return 'var(--warning,var(--color-legacy-d97706))';
  }

  function _profilesSectionHtml() {
    var head = '<div class="data-panel" style="padding:12px 14px;margin-bottom:10px">' +
      '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        escapeHtml(t('每个来源系统首次接入时在此登记一次（来源、厂区/装置、工艺、文件命名规则、表结构、时区、质量码与单位约定）；发布后同来源的后续文件将自动复用，无需重复配置。')) +
      '</div>' +
      '<div style="margin-top:8px"><button class="gw-btn gw-btn-primary" ' + gwAction('src.openWizardCreate') + '>' + escapeHtml(t('登记新来源')) + '</button></div>' +
    '</div>';

    // ⚠ 空态分支**必须**也接向导（V6.7 J6）。原实现在这里直接 return 空态，
    //   `_wizardOpen` 根本不被检查——而本向导的唯一用途就是创建**第一条**来源档案，
    //   于是"一条档案都没有"时点「登记新来源」永远没反应：action 正常触发、
    //   无抛错、`_paint()` 也正常，只是渲染分支里压根没有向导。
    //   **恰恰在唯一需要它的时刻失效**，有了任意一条档案后反而正常，
    //   所以带语料的库永远复现不出来（首客验收从空库走才撞上）。
    //   向导打开时用向导取代空态提示：空态是"引导去做"，向导是"正在做"，二者不必同屏。
    if (!_profiles.length) {
      return head + (_wizardOpen ? _wizardHtml() : gwEmpty({
        icon: 'info',
        title: t('尚未登记任何来源档案'),
        desc: t('点击上方"登记新来源"开始首次配置；配置发布后，匹配的导入文件会自动复用规则。'),
      }));
    }

    var rows = _profiles.map(function (p) {
      var actions = '';
      if (p.status === 'draft') {
        actions =
          '<button class="gw-btn gw-btn-sm" ' + gwAction('src.openWizardEdit', p.profile_id, p.version) + '>' + escapeHtml(t('编辑草稿')) + '</button> ' +
          '<button class="gw-btn gw-btn-sm gw-btn-primary" ' + gwAction('src.publishProfile', p.profile_id, p.version, p.revision) + '>' + escapeHtml(t('发布')) + '</button>';
      } else if (p.status === 'approved') {
        actions =
          '<button class="gw-btn gw-btn-sm" ' + gwAction('src.openWizardRevise', p.profile_id, p.version) + '>' + escapeHtml(t('基于此建新版本')) + '</button> ' +
          '<button class="gw-btn gw-btn-sm" ' + gwAction('src.disableProfile', p.profile_id, p.version, p.revision) + '>' + escapeHtml(t('停用')) + '</button>';
      }
      return '<tr>' +
        '<td>' + escapeHtml(p.source_system_name) + '<div class="mono" style="font-size:calc(10px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(p.source_system_code) + '</div></td>' +
        '<td class="mono">' + escapeHtml(p.process_code) + (p.plant_code ? ' / ' + escapeHtml(p.plant_code) : '') + (p.unit_code ? ' / ' + escapeHtml(p.unit_code) : '') + '</td>' +
        '<td class="mono">v' + escapeHtml(String(p.version)) + '</td>' +
        '<td><span style="color:' + _statusColor(p.status) + '">' + escapeHtml(_statusLabel(p.status)) + '</span></td>' +
        '<td class="mono">' + escapeHtml(String(p.current_mapping_revision)) + '</td>' +
        '<td class="mono" style="font-size:calc(11px*var(--font-scale))">' + escapeHtml(p.updated_at || '-') + '</td>' +
        '<td>' + actions + '</td>' +
      '</tr>';
    }).join('');

    var table = '<div class="table-wrapper"><table class="gw-table w-full text-left"><thead><tr>' +
      '<th>' + escapeHtml(t('来源系统')) + '</th>' +
      '<th>' + escapeHtml(t('工艺 / 厂区 / 装置')) + '</th>' +
      '<th>' + escapeHtml(t('版本')) + '</th>' +
      '<th>' + escapeHtml(t('状态')) + '</th>' +
      '<th>' + escapeHtml(t('当前映射版本')) + '</th>' +
      '<th>' + escapeHtml(t('更新时间')) + '</th>' +
      '<th></th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>';

    return head + table + (_wizardOpen ? _wizardHtml() : '');
  }

  function _timezoneOptions() {
    return ['Asia/Shanghai', 'Asia/Tokyo', 'UTC'].map(function (z) { return { value: z, label: z }; });
  }
  function _adapterKindOptions() {
    return [
      { value: 'csv', label: t('CSV 文件') },
      { value: 'excel', label: t('Excel 文件') },
      { value: 'json', label: t('JSON 文件') },
      { value: 'lims', label: t('LIMS 化验导出') },
    ];
  }
  function _layoutOptions() {
    return [
      { value: 'wide', label: t('宽表（首列时间，其余列为位号）') },
      { value: 'long', label: t('长表（时间/位号/数值三列）') },
      { value: 'table', label: t('其他结构化表格') },
    ];
  }
  function _processSelectOptions() {
    return (_processOptions || []).map(function (p) { return { value: p.process_code, label: p.process_name || p.process_code }; });
  }

  function _kvRowsHtml(kind, rows) {
    var body = rows.map(function (row, i) {
      return '<div style="display:flex;gap:6px;align-items:center;margin-bottom:6px">' +
        gwInput({ id: 'src' + kind + 'Key-' + i, value: row.key, placeholder: t('源文件中的原始编码'), cls: 'gw-input-sm', attrs: 'style="width:160px"' }) +
        '<span style="color:var(--text-muted)">→</span>' +
        gwInput({ id: 'src' + kind + 'Value-' + i, value: row.value, placeholder: t('系统统一编码'), cls: 'gw-input-sm', attrs: 'style="width:160px"' }) +
        '<button class="gw-btn gw-btn-sm" ' + gwAction('src.kvRemoveRow', kind, String(i)) + ' title="' + escapeHtml(t('删除此行')) + '">✕</button>' +
      '</div>';
    }).join('');
    return '<div id="src' + kind + 'Rows">' + body + '</div>' +
      '<button class="gw-btn gw-btn-sm" ' + gwAction('src.kvAddRow', kind) + '>' + escapeHtml(t('新增一行')) + '</button>';
  }

  function _wizardHtml() {
    var pf = _wizardPrefill || {};
    var title = _wizardMode === 'create' ? t('登记新来源') : (_wizardMode === 'edit' ? t('编辑来源草稿') : t('基于已发布版本创建新版本'));
    return '<div class="data-panel" style="margin-top:12px;padding:14px 16px">' +
      '<div style="font-weight:600;font-size:calc(13px*var(--font-scale));margin-bottom:10px">' + escapeHtml(title) + '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px">' +
        gwField({ label: t('来源系统编码'), control: gwInput({ id: 'srcSourceSystemCode', value: pf.source_system_code, placeholder: 'DCS-A' }) }) +
        gwField({ label: t('来源系统名称'), control: gwInput({ id: 'srcSourceSystemName', value: pf.source_system_name, placeholder: t('如：一号装置 DCS 历史站') }) }) +
        gwField({ label: t('所属工艺'), control: gwSelect({ id: 'srcProcessCode', value: pf.process_code, options: _processSelectOptions(), placeholder: t('请选择工艺') }) }) +
        gwField({ label: t('厂区编码（可选）'), control: gwInput({ id: 'srcPlantCode', value: pf.plant_code }) }) +
        gwField({ label: t('装置编码（可选）'), control: gwInput({ id: 'srcUnitCode', value: pf.unit_code }) }) +
        gwField({ label: t('设备报表编码（可选）'), control: gwInput({ id: 'srcEquipmentReportId', value: pf.equipment_report_id }) }) +
        gwField({ label: t('文件名匹配规则'), hint: t('安全正则：不支持前瞻/反向引用/嵌套量词'), control: gwInput({ id: 'srcFileNameRegex', value: pf.file_name_regex, placeholder: '^DCS_.*\\.csv$' }) }) +
        gwField({ label: t('工作表名（可选）'), control: gwInput({ id: 'srcSheetName', value: pf.sheet_name }) }) +
        gwField({ label: t('文件类型'), control: gwSelect({ id: 'srcAdapterKind', value: pf.adapter_kind || 'csv', options: _adapterKindOptions() }) }) +
        gwField({ label: t('表结构布局'), control: gwSelect({ id: 'srcLayout', value: pf.layout || 'wide', options: _layoutOptions() }) }) +
        gwField({ label: t('表头行号'), control: gwInput({ id: 'srcHeaderRow', type: 'number', value: pf.header_row != null ? pf.header_row : 1, min: 1 }) }) +
        gwField({ label: t('单位行号（可选）'), control: gwInput({ id: 'srcUnitRow', type: 'number', value: pf.unit_row, min: 1 }) }) +
        gwField({ label: t('默认时区'), control: gwSelect({ id: 'srcTimezone', value: pf.default_timezone || 'Asia/Shanghai', options: _timezoneOptions() }) }) +
      '</div>' +
      '<div style="margin-top:12px">' + gwField({ label: t('适用范围说明（可选）'), control: '<textarea id="srcApplicableScope" class="form-input" rows="2" style="width:100%">' + escapeHtml(pf.applicable_scope || '') + '</textarea>' }) + '</div>' +
      '<div style="margin-top:12px"><div style="font-size:calc(12px*var(--font-scale));font-weight:600;margin-bottom:6px">' + escapeHtml(t('质量码约定（源文件编码 → 系统统一编码）')) + '</div>' + _kvRowsHtml('Quality', _wizardQualityKv) + '</div>' +
      '<div style="margin-top:12px"><div style="font-size:calc(12px*var(--font-scale));font-weight:600;margin-bottom:6px">' + escapeHtml(t('单位换算约定（源单位 → 目标单位）')) + '</div>' + _kvRowsHtml('Unit', _wizardUnitKv) + '</div>' +
      '<div style="margin-top:14px;display:flex;gap:8px">' +
        '<button class="gw-btn gw-btn-primary" ' + (_wizardSaving ? 'disabled' : '') + ' ' + gwAction('src.saveDraft') + '>' + escapeHtml(_wizardSaving ? t('保存中…') : t('保存草稿')) + '</button>' +
        '<button class="gw-btn" ' + gwAction('src.closeWizard') + '>' + escapeHtml(t('取消')) + '</button>' +
      '</div>' +
    '</div>';
  }

  function _syncKvFromDom(kind, arr) {
    for (var i = 0; i < arr.length; i++) {
      var keyEl = document.getElementById('src' + kind + 'Key-' + i);
      var valEl = document.getElementById('src' + kind + 'Value-' + i);
      if (keyEl) arr[i].key = String(keyEl.value || '');
      if (valEl) arr[i].value = String(valEl.value || '');
    }
  }

  function _readKvObject(kind, arr) {
    var out = {};
    for (var i = 0; i < arr.length; i++) {
      var keyEl = document.getElementById('src' + kind + 'Key-' + i);
      var valEl = document.getElementById('src' + kind + 'Value-' + i);
      var k = keyEl ? String(keyEl.value || '').trim() : '';
      var v = valEl ? String(valEl.value || '').trim() : '';
      if (k) out[k] = v;
    }
    return out;
  }

  function _readWizardProfileForm() {
    var val = function (id) { var el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; };
    var numVal = function (id) {
      var el = document.getElementById(id);
      if (!el) return null;
      var s = String(el.value || '').trim();
      if (!s) return null;
      var n = parseInt(s, 10);
      return isFinite(n) ? n : NaN;
    };
    var headerRow = numVal('srcHeaderRow');
    var unitRow = numVal('srcUnitRow');
    return {
      errors: (function () {
        var errs = [];
        if (!val('srcSourceSystemCode')) errs.push(t('来源系统编码必填'));
        if (!val('srcSourceSystemName')) errs.push(t('来源系统名称必填'));
        if (!val('srcProcessCode')) errs.push(t('请选择所属工艺'));
        if (!val('srcFileNameRegex')) errs.push(t('文件名匹配规则必填'));
        if (headerRow == null || !isFinite(headerRow) || headerRow < 1) errs.push(t('表头行号必须是正整数'));
        if (unitRow !== null && (!isFinite(unitRow) || unitRow < 1)) errs.push(t('单位行号必须是正整数'));
        return errs;
      })(),
      profile: {
        source_system_code: val('srcSourceSystemCode'),
        source_system_name: val('srcSourceSystemName'),
        plant_code: val('srcPlantCode') || null,
        unit_code: val('srcUnitCode') || null,
        process_code: val('srcProcessCode'),
        equipment_report_id: val('srcEquipmentReportId') || null,
        file_name_regex: val('srcFileNameRegex'),
        sheet_name: val('srcSheetName') || null,
        adapter_kind: val('srcAdapterKind') || 'csv',
        layout: val('srcLayout') || 'wide',
        header_row: headerRow == null ? 1 : headerRow,
        unit_row: unitRow,
        default_timezone: val('srcTimezone') || 'Asia/Shanghai',
        quality_code_convention: _readKvObject('Quality', _wizardQualityKv),
        unit_convention: _readKvObject('Unit', _wizardUnitKv),
        applicable_scope: val('srcApplicableScope') || null,
      },
    };
  }

  // ── 动作 ─────────────────────────────────────────────────────────────────
  gwRegisterActions({
    'src.switchSection': function (key) {
      if (['profiles', 'legacy', 'publish', 'backfill'].indexOf(key) === -1) return;
      _section = key;
      // V6.7 J9：进入「旧映射待归属」一律**强制重拉**。
      // 归属状态是服务端实时 JOIN 现算的事实，缓存它几乎没有收益（首客规模 29 行），
      // 却制造了「数据对、显示旧」这一整类问题：只要有任何一条改变归属的路径忘了失效缓存，
      // 用户看到的就是旧值，而且界面上没有任何迹象说明它是旧的。
      // 靠「谁记得失效」是守不住的——所以判据改成「每次进入都重新取数」。
      if (key === 'legacy') { _ensureLegacy(true).then(_paint); return; }
      _paint();
    },

    'src.openWizardCreate': function () {
      _wizardMode = 'create';
      _wizardBase = null;
      _wizardPrefill = { adapter_kind: 'csv', layout: 'wide', header_row: 1, default_timezone: 'Asia/Shanghai' };
      _wizardQualityKv = [{ key: '', value: '' }];
      _wizardUnitKv = [{ key: '', value: '' }];
      _wizardOpen = true;
      _paint();
    },

    'src.openWizardEdit': function (profileId, version) {
      var p = null;
      for (var i = 0; i < _profiles.length; i++) {
        if (_profiles[i].profile_id === profileId && _profiles[i].version === version) { p = _profiles[i]; break; }
      }
      if (!p) return;
      _wizardMode = 'edit';
      _wizardBase = { profile_id: p.profile_id, version: p.version, expected_revision: p.revision };
      _wizardPrefill = p;
      _wizardQualityKv = Object.keys(p.quality_code_convention || {}).map(function (k) { return { key: k, value: p.quality_code_convention[k] }; });
      if (!_wizardQualityKv.length) _wizardQualityKv = [{ key: '', value: '' }];
      _wizardUnitKv = Object.keys(p.unit_convention || {}).map(function (k) { return { key: k, value: p.unit_convention[k] }; });
      if (!_wizardUnitKv.length) _wizardUnitKv = [{ key: '', value: '' }];
      _wizardOpen = true;
      _paint();
    },

    'src.openWizardRevise': function (profileId, version) {
      var p = null;
      for (var i = 0; i < _profiles.length; i++) {
        if (_profiles[i].profile_id === profileId && _profiles[i].version === version) { p = _profiles[i]; break; }
      }
      if (!p) return;
      _wizardMode = 'revise';
      _wizardBase = { profile_id: p.profile_id, base_version: p.version, expected_revision: p.revision };
      _wizardPrefill = p;
      _wizardQualityKv = Object.keys(p.quality_code_convention || {}).map(function (k) { return { key: k, value: p.quality_code_convention[k] }; });
      if (!_wizardQualityKv.length) _wizardQualityKv = [{ key: '', value: '' }];
      _wizardUnitKv = Object.keys(p.unit_convention || {}).map(function (k) { return { key: k, value: p.unit_convention[k] }; });
      if (!_wizardUnitKv.length) _wizardUnitKv = [{ key: '', value: '' }];
      _wizardOpen = true;
      _paint();
    },

    'src.closeWizard': function () {
      _wizardOpen = false;
      _wizardMode = null;
      _wizardBase = null;
      _paint();
    },

    'src.kvAddRow': function (kind) {
      var arr = kind === 'Quality' ? _wizardQualityKv : _wizardUnitKv;
      _syncKvFromDom(kind, arr);
      arr.push({ key: '', value: '' });
      _paint();
    },

    'src.kvRemoveRow': function (kind, idxStr) {
      var arr = kind === 'Quality' ? _wizardQualityKv : _wizardUnitKv;
      _syncKvFromDom(kind, arr);
      var idx = parseInt(idxStr, 10);
      if (isFinite(idx) && idx >= 0 && idx < arr.length) arr.splice(idx, 1);
      if (!arr.length) arr.push({ key: '', value: '' });
      _paint();
    },

    'src.saveDraft': function () { _saveDraft(); },
    'src.publishProfile': function (profileId, version, revision) { _publishProfile(profileId, version, revision); },
    'src.disableProfile': function (profileId, version, revision) { _disableProfile(profileId, version, revision); },

    'src.legacyUseInPublish': function (legacyIdStr) { _useLegacyInPublish(legacyIdStr); },
    'src.legacyToggle': function (legacyIdStr, el) {
      var legacyId = parseInt(legacyIdStr, 10);
      if (el && el.checked) { _legacySelected[legacyId] = true; } else { delete _legacySelected[legacyId]; }
      _paint();
    },
    'src.legacyToggleAll': function (el) {
      _legacySelected = Object.create(null);
      if (el && el.checked) {
        _legacyList.forEach(function (row) {
          if (row.assignment_status === 'PENDING_ASSIGNMENT' && row.enabled) _legacySelected[row.legacy_mapping_id] = true;
        });
      }
      _paint();
    },
    'src.legacyUseSelected': function () { _useSelectedLegacyInPublish(); },

    'src.pubSelectProfile': function (el) { _pubSelectProfile(el && el.value ? el.value : ''); },
    'src.pubUseHistory': function (revision) { _useHistoricalRevision(revision); },
    'src.revokeMappingRevision': function (revision) { _revokeMappingRevision(revision); },
    'src.pubAddRow': function () { _syncPubRowsFromDom(); _pubRows.push(_emptyPubRow()); _pubPreview = null; _paint(); },
    'src.pubFillTargetUnits': function () { _pubFillTargetUnits(); },
    'src.pubCopyTargetUnit': function () { _pubCopyTargetUnit(); },
    'src.pubRemoveRow': function (idxStr) {
      _syncPubRowsFromDom();
      var idx = parseInt(idxStr, 10);
      if (isFinite(idx) && idx >= 0 && idx < _pubRows.length) _pubRows.splice(idx, 1);
      if (!_pubRows.length) _pubRows.push(_emptyPubRow());
      _pubPreview = null;
      _paint();
    },
    'src.previewMappingImpact': function () { _loadPubBaselineTags().then(_previewMappingImpact); },
    'src.confirmPublishMappingRevision': function () { _confirmPublishMappingRevision(); },

    'src.bfSwitchScope': function (el) { _bfSwitchScope(el && el.value ? el.value : 'SCOPED'); },
    'src.bfSelectProfile': function (el) { _bfSelectProfile(el && el.value ? el.value : ''); },
    'src.bfLoadReceipts': function () { _bfLoadReceipts(); },
    'src.bfToggleReceipt': function (batchIdStr, el) { _bfToggleReceipt(batchIdStr, el); },
    'src.confirmBackfill': function () { _confirmBackfill(); },
  });

  async function _saveDraft() {
    if (_wizardSaving) return;
    var form = _readWizardProfileForm();
    if (form.errors.length) { showToast(form.errors.join('；'), 'error'); return; }
    var token = await _requestToken();
    if (!token) return;
    _wizardSaving = true;
    _paint();
    var input = { idempotency_key: _idemKey('srcdraft'), profile: form.profile };
    if (_wizardMode === 'edit') {
      input.profile_id = _wizardBase.profile_id;
      input.version = _wizardBase.version;
      input.expected_revision = _wizardBase.expected_revision;
    } else if (_wizardMode === 'revise') {
      input.profile_id = _wizardBase.profile_id;
      input.base_version = _wizardBase.base_version;
      input.expected_revision = _wizardBase.expected_revision;
    }
    var r = null;
    try { r = await window.api.sourceProfile.saveDraft(input, token); } catch (e) { r = null; }
    _wizardSaving = false;
    if (!r || !r.ok) { showToast(gwApiErr(r, t('保存草稿失败')), 'error'); _paint(); return; }
    // V6.7 J10：派生新版本会把上一版本的映射整批继承过来。这件事必须当场说出来——
    // 在此之前，用户改一个字段就会让该档案下全部映射静默失效，而界面一个字都不提。
    var carried = r.data && r.data.carried_mapping_count;
    showToast(carried
      ? t('草稿已保存；已从版本 {v} 继承 {n} 条位号映射，发布后继续生效', {
        v: r.data.carried_from_version, n: carried,
      })
      : t('草稿已保存'), 'success');
    _wizardOpen = false;
    _wizardMode = null;
    _wizardBase = null;
    await _ensureProfiles(true);
    _paint();
  }

  async function _publishProfile(profileId, version, revision) {
    var token = await _requestToken();
    if (!token) return;
    var r = null;
    try {
      r = await window.api.sourceProfile.publish({
        idempotency_key: _idemKey('srcpub'),
        profile_id: profileId,
        version: version,
        expected_revision: revision,
      }, token);
    } catch (e) { r = null; }
    if (!r || !r.ok) { showToast(gwApiErr(r, t('发布来源档案失败')), 'error'); return; }
    showToast(t('来源档案已发布，后续匹配文件将自动复用该规则'), 'success');
    await _ensureProfiles(true);
    _paint();
  }

  async function _disableProfile(profileId, version, revision) {
    var token = await _requestToken();
    if (!token) return;
    var r = null;
    try {
      r = await window.api.sourceProfile.disable({
        idempotency_key: _idemKey('srcdis'),
        profile_id: profileId,
        version: version,
        expected_revision: revision,
      }, token);
    } catch (e) { r = null; }
    if (!r || !r.ok) { showToast(gwApiErr(r, t('停用来源档案失败')), 'error'); return; }
    showToast(t('已停用该版本；如需恢复生效，请发布新版本'), 'success');
    await _ensureProfiles(true);
    _paint();
  }

  // ══════════════════════════════════════════════════════════════════════
  // 区③：旧映射待归属（只读检索 + 复核，实际归属仍通过区④正式发布完成）
  // ══════════════════════════════════════════════════════════════════════

  function _legacySectionHtml() {
    var head = '<div class="data-panel" style="padding:12px 14px;margin-bottom:10px">' +
      '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        escapeHtml(t('这些是旧版本全局位号映射，不会在正式导入路径中自动生效。复核后勾选仍适用的条目，一次性带入某个来源档案的新映射版本；正式归属到来源作用域后才会生效。单条也可以直接点右侧按钮带入。')) +
      '</div>' +
    '</div>';
    if (!_legacyList.length) {
      return head + gwEmpty({
        icon: 'success',
        title: t('没有待归属的旧映射'),
        desc: t('所有旧版本全局位号映射均已归属到某个来源档案的作用域，或本系统尚无历史遗留映射。'),
      });
    }
    var selectable = _legacyList.filter(function (row) {
      return row.assignment_status === 'PENDING_ASSIGNMENT' && row.enabled;
    });
    var selectedCount = selectable.filter(function (row) { return !!_legacySelected[row.legacy_mapping_id]; }).length;
    var allSelected = selectable.length > 0 && selectedCount === selectable.length;
    var bulk = selectable.length
      ? '<div class="data-panel" style="padding:10px 12px;margin-bottom:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
          '<label style="display:inline-flex;align-items:center;gap:6px;font-size:calc(12px*var(--font-scale))">' +
            '<input type="checkbox" ' + (allSelected ? 'checked' : '') + ' ' + gwAction.on('change', 'src.legacyToggleAll') + '> ' +
            escapeHtml(t('全选可引用的 {n} 条', { n: selectable.length })) +
          '</label>' +
          '<button class="gw-btn gw-btn-primary gw-btn-sm" ' + (selectedCount ? '' : 'disabled') + ' ' +
            gwAction('src.legacyUseSelected') + '>' +
            escapeHtml(t('把所选 {n} 条一起带入映射规则发布', { n: selectedCount })) + '</button>' +
          '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
            escapeHtml(t('带入后仍需在「映射规则发布」中选择目标来源档案、填写变更摘要并预览影响，才会正式归属。')) + '</span>' +
        '</div>'
      : '';
    var rows = _legacyList.map(function (row) {
      var pending = row.assignment_status === 'PENDING_ASSIGNMENT';
      var status = pending
        ? '<span style="color:var(--warning,var(--color-legacy-d97706))">' + escapeHtml(t('待归属')) + '</span>'
        : '<span style="color:var(--success,var(--color-legacy-16a34a))">' + escapeHtml(t('已归属')) + '</span>';
      var scope = row.assignment_status === 'ASSIGNED'
        ? '<span class="mono" style="font-size:calc(10px*var(--font-scale));color:var(--text-muted)">' +
          escapeHtml(row.assigned_process_code || '-') + ' · rev ' + escapeHtml(String(row.assigned_mapping_revision != null ? row.assigned_mapping_revision : '-')) + '</span>'
        : '-';
      var pickable = pending && row.enabled;
      return '<tr>' +
        '<td>' + (pickable
          ? '<input type="checkbox" ' + (_legacySelected[row.legacy_mapping_id] ? 'checked' : '') + ' ' +
            gwAction.on('change', 'src.legacyToggle', String(row.legacy_mapping_id)) + '>'
          : '') + '</td>' +
        '<td class="mono">' + escapeHtml(row.tag_name) + '</td>' +
        '<td class="mono">' + escapeHtml(row.field_code) + '</td>' +
        '<td class="mono-num">' + escapeHtml(String(row.scale_factor)) + ' / ' + escapeHtml(String(row.offset_value)) + '</td>' +
        '<td>' + escapeHtml(row.enabled ? t('是') : t('否')) + '</td>' +
        '<td>' + status + '</td>' +
        '<td>' + scope + '</td>' +
        '<td>' + (pickable
          ? '<button class="gw-btn gw-btn-sm" ' + gwAction('src.legacyUseInPublish', String(row.legacy_mapping_id)) + '>' + escapeHtml(t('在映射规则发布中引用')) + '</button>'
          : '') + '</td>' +
      '</tr>';
    }).join('');
    var table = '<div class="table-wrapper"><table class="gw-table w-full text-left"><thead><tr>' +
      '<th></th>' +
      '<th>' + escapeHtml(t('原始位号')) + '</th>' +
      '<th>' + escapeHtml(t('目标字段')) + '</th>' +
      '<th class="col-num">' + escapeHtml(t('缩放/偏移')) + '</th>' +
      '<th>' + escapeHtml(t('启用')) + '</th>' +
      '<th>' + escapeHtml(t('归属状态')) + '</th>' +
      '<th>' + escapeHtml(t('归属作用域')) + '</th>' +
      '<th></th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>';
    return head + bulk + table;
  }

  /**
   * 把一条旧映射转成映射规则发布的待发布行。
   *
   * V6.7 K7：目标单位**自动带出**字段字典里登记的单位——那是目标字段自己的属性，
   * 系统本就知道，不该让人逐条重打一遍。源单位**刻意留空**：它是对"来源系统导出的
   * 是什么单位"的断言，系统没有依据，替用户填就是伪造出处（见 `src.pubCopyTargetUnit`）。
   */
  function _legacyToPubRow(row) {
    var fields = _dictFieldsByProcess[(_pubProfile && _pubProfile.process_code) || ''] || [];
    var matched = null;
    for (var i = 0; i < fields.length; i++) {
      if (fields[i].field_code === row.field_code) { matched = fields[i]; break; }
    }
    return {
      raw_tag: row.tag_name,
      field_code: row.field_code,
      scale_factor: row.scale_factor,
      offset_value: row.offset_value,
      source_unit: '',
      target_unit: (matched && matched.unit) || '',
      legacy_mapping_id: row.legacy_mapping_id,
    };
  }

  function _legacyRowById(legacyId) {
    for (var i = 0; i < _legacyList.length; i++) {
      if (_legacyList[i].legacy_mapping_id === legacyId) return _legacyList[i];
    }
    return null;
  }

  /** 区④首行若仍是空白模板，第一条直接顶掉它，避免留一条空行。 */
  function _appendPubRows(prefilled) {
    _syncPubRowsFromDom();
    prefilled.forEach(function (item) {
      var blank = _pubRows.length === 1 && !_pubRows[0].raw_tag && !_pubRows[0].field_code;
      if (blank) { _pubRows[0] = item; } else { _pubRows.push(item); }
    });
    _pubPreview = null;
    _section = 'publish';
  }

  /**
   * V6.7 B1：批量带入。
   *
   * 逐条引用时每次都会切到区④再切回来；29 条就是 58 次往返，且中途任何一次刷新
   * 都会把前面填的内容丢掉。这里一次带入全部所选，**只跳一次**。
   * 归属本身的治理不变：仍要选目标档案、填变更摘要与审批理由、预览影响后才发布。
   */
  /**
   * K7：按字段字典补齐**目标**单位。客观事实的搬运，不需要用户承担判断。
   */
  /** 只改数据不出提示，供选档案后自动补用；返回 {filled, missing}。 */
  function _pubFillTargetUnitsSilently() {
    var fields = _dictFieldsByProcess[(_pubProfile && _pubProfile.process_code) || ''] || [];
    var byCode = Object.create(null);
    fields.forEach(function (f) { byCode[f.field_code] = f; });
    var filled = 0;
    var missing = 0;
    _pubRows.forEach(function (row) {
      if (!row.field_code) return;
      var unit = byCode[row.field_code] && byCode[row.field_code].unit;
      if (!unit) { missing += 1; return; }
      if (row.target_unit !== unit) { row.target_unit = unit; filled += 1; }
    });
    _pubPreview = null;
    return { filled: filled, missing: missing };
  }

  function _pubFillTargetUnits() {
    _syncPubRowsFromDom();
    var result = _pubFillTargetUnitsSilently();
    var filled = result.filled;
    var missing = result.missing;
    if (missing) {
      showToast(t('已补齐 {n} 行目标单位；另有 {m} 行的字段在字典里没有登记单位，需要人工确认', { n: filled, m: missing }), 'info');
    } else {
      showToast(t('已补齐 {n} 行目标单位', { n: filled }), 'success');
    }
    _paint();
  }

  /**
   * K7：把目标单位整列复制到源单位。
   *
   * 这是**用户的一次显式声明**——"这份导出的单位与字段字典一致"——而不是系统的推断，
   * 所以做成按钮而不是自动填充：系统没有任何依据知道来源系统导出的是什么单位，
   * 替用户填就是伪造出处。但让人为同一句话敲 29 遍也不是严谨，是摩擦。
   * 声明一次，剩下不一致的行逐条改。
   */
  function _pubCopyTargetUnit() {
    _syncPubRowsFromDom();
    var copied = 0;
    var blank = 0;
    _pubRows.forEach(function (row) {
      if (!row.target_unit) { blank += 1; return; }
      if (row.source_unit !== row.target_unit) { row.source_unit = row.target_unit; copied += 1; }
    });
    _pubPreview = null;
    if (blank) {
      showToast(t('已声明 {n} 行源单位；另有 {m} 行目标单位为空，请先补齐目标单位', { n: copied, m: blank }), 'info');
    } else {
      showToast(t('已声明 {n} 行源单位与目标单位一致', { n: copied }), 'success');
    }
    _paint();
  }

  function _useSelectedLegacyInPublish() {
    var picked = _legacyList.filter(function (row) {
      return row.assignment_status === 'PENDING_ASSIGNMENT' && row.enabled && _legacySelected[row.legacy_mapping_id];
    });
    if (!picked.length) return;
    _appendPubRows(picked.map(_legacyToPubRow));
    _legacySelected = Object.create(null);
    showToast(t('已带入 {n} 条旧映射，请选择目标来源档案后继续', { n: picked.length }), 'info');
    _paint();
  }

  function _useLegacyInPublish(legacyIdStr) {
    var row = _legacyRowById(parseInt(legacyIdStr, 10));
    if (!row) return;
    _appendPubRows([_legacyToPubRow(row)]);
    showToast(t('已将该旧映射带入映射规则发布，请选择目标来源档案后继续'), 'info');
    _paint();
  }

  // ══════════════════════════════════════════════════════════════════════
  // 区④：映射规则发布（previewImpact 强制前置，见 _confirmPublishMappingRevision）
  // ══════════════════════════════════════════════════════════════════════

  function _approvedProfileOptions() {
    return _profiles.filter(function (p) { return p.status === 'approved'; }).map(function (p) {
      return { value: p.profile_id + '@' + p.version, label: p.source_system_name + ' v' + p.version + ' (' + p.process_code + ')' };
    });
  }

  function _publishSectionHtml() {
    var head = '<div class="data-panel" style="padding:12px 14px;margin-bottom:10px">' +
      '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        escapeHtml(t('为某个已发布来源档案编辑精确位号映射规则。发布前必须先成功预览一次本次改动的影响；预览之后如果又修改了映射内容，必须重新预览才能发布。')) +
      '</div>' +
      '<div style="margin-top:8px">' + gwSelect({ id: 'srcPubProfileSelect', value: _pubProfileKey, options: _approvedProfileOptions(), placeholder: t('请选择已发布的来源档案'), attrs: gwAction.on('change', 'src.pubSelectProfile') }) + '</div>' +
    '</div>';

    if (!_pubProfile) {
      return head + gwEmpty({
        icon: 'info',
        title: t('请先选择一个来源档案'),
        desc: t('只有状态为"已发布"的来源档案才能编辑映射规则；如尚无已发布档案，请先在"来源档案"区完成首配并发布。'),
      });
    }

    var infoCard = '<div class="data-panel" style="padding:10px 14px;margin-bottom:10px;display:flex;gap:16px;flex-wrap:wrap;font-size:calc(12px*var(--font-scale))">' +
      '<span>' + escapeHtml(t('工艺')) + ': <span class="mono">' + escapeHtml(_pubProfile.process_code) + '</span></span>' +
      '<span>' + escapeHtml(t('版本')) + ': <span class="mono">v' + escapeHtml(String(_pubProfile.version)) + '</span></span>' +
      '<span>' + escapeHtml(t('当前映射版本')) + ': <span class="mono">' + escapeHtml(String(_pubProfile.current_mapping_revision)) + '</span></span>' +
    '</div>';

    var fields = _dictFieldsByProcess[_pubProfile.process_code || ''] || [];
    var fieldOptions = fields.map(function (f) { return { value: f.field_code, label: (f.field_name || f.field_code) + ' (' + f.field_code + ')' }; });

    var rowsHtml = _pubRows.map(function (row, i) {
      return '<tr>' +
        '<td>' + gwInput({ id: 'pubRawTag-' + i, value: row.raw_tag, placeholder: 'TIC-1101.PV', attrs: 'style="width:140px"' }) + '</td>' +
        '<td>' + gwSelect({ id: 'pubFieldCode-' + i, value: row.field_code, options: fieldOptions, placeholder: t('选择字段'), attrs: 'style="width:180px"' }) + '</td>' +
        '<td>' + gwInput({ id: 'pubScaleFactor-' + i, type: 'number', value: row.scale_factor, step: 'any', attrs: 'style="width:90px"' }) + '</td>' +
        '<td>' + gwInput({ id: 'pubOffsetValue-' + i, type: 'number', value: row.offset_value, step: 'any', attrs: 'style="width:90px"' }) + '</td>' +
        '<td>' + gwInput({ id: 'pubSourceUnit-' + i, value: row.source_unit, attrs: 'style="width:80px"' }) + '</td>' +
        '<td>' + gwInput({ id: 'pubTargetUnit-' + i, value: row.target_unit, attrs: 'style="width:80px"' }) + '</td>' +
        '<td>' + gwInput({ id: 'pubLegacyMappingId-' + i, type: 'number', value: row.legacy_mapping_id, attrs: 'style="width:80px"' }) + '</td>' +
        '<td><button class="gw-btn gw-btn-sm" ' + gwAction('src.pubRemoveRow', String(i)) + '>✕</button></td>' +
      '</tr>';
    }).join('');

    var table = '<div class="table-wrapper"><table class="gw-table w-full text-left"><thead><tr>' +
      '<th>' + escapeHtml(t('原始位号')) + '</th>' +
      '<th>' + escapeHtml(t('目标字段')) + '</th>' +
      '<th>' + escapeHtml(t('缩放系数')) + '</th>' +
      '<th>' + escapeHtml(t('偏移量')) + '</th>' +
      '<th>' + escapeHtml(t('源单位')) + '</th>' +
      '<th>' + escapeHtml(t('目标单位')) + '</th>' +
      '<th>' + escapeHtml(t('归属旧映射ID')) + '</th>' +
      '<th></th>' +
    '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>' +
    '<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">' +
      '<button class="gw-btn gw-btn-sm" ' + gwAction('src.pubAddRow') + '>' + escapeHtml(t('新增一行')) + '</button>' +
      '<button class="gw-btn gw-btn-sm" ' + gwAction('src.pubFillTargetUnits') + '>' + escapeHtml(t('按字段字典补齐目标单位')) + '</button>' +
      '<button class="gw-btn gw-btn-sm" ' + gwAction('src.pubCopyTargetUnit') + '>' + escapeHtml(t('声明源单位与目标单位一致')) + '</button>' +
    '</div>' +
    '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
      escapeHtml(t('源单位必须由你声明：导入会用它证明数值与目标字段量纲一致，缺了就整份文件阻断。若这份导出的单位与字段字典完全一致，用上面的按钮一次声明；不一致的行逐条改。')) +
    '</div>';

    var governance = '<div class="data-panel" style="padding:12px 14px;margin-top:12px">' +
      '<div style="font-size:calc(12px*var(--font-scale));font-weight:600;margin-bottom:8px">' + escapeHtml(t('发布审批说明')) + '</div>' +
      '<label style="display:block;font-size:calc(11px*var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + escapeHtml(t('变更摘要')) + '</label>' +
      gwInput({ id: 'srcPubChangeSummary', value: _pubChangeSummary, placeholder: t('说明本次新增、纠正或回退的映射范围') }) +
      '<label style="display:block;font-size:calc(11px*var(--font-scale));color:var(--text-secondary);margin:8px 0 4px">' + escapeHtml(t('审批理由')) + '</label>' +
      gwInput({ id: 'srcPubApprovalReason', value: _pubApprovalReason, placeholder: t('说明证据来源、核验结论和发布理由') }) +
      '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' +
        escapeHtml(t('发布时会把审批说明与最新影响范围哈希在同一事务内写入治理记录；影响范围变化会阻断发布。')) +
      '</div></div>';

    var previewBtn = '<button class="gw-btn gw-btn-primary" ' + (_pubPreviewing ? 'disabled' : '') + ' ' + gwAction('src.previewMappingImpact') + '>' +
      escapeHtml(_pubPreviewing ? t('预览中…') : t('预览影响')) + '</button>';
    var publishBtn = '<button class="gw-btn" ' + (_pubPublishing ? 'disabled' : '') + ' ' + gwAction('src.confirmPublishMappingRevision') + '>' +
      escapeHtml(_pubPublishing ? t('发布中…') : t('确认发布映射版本')) + '</button>';

    return head + infoCard + _pubHistoryHtml() + table + governance +
      '<div style="margin-top:14px;display:flex;gap:8px;align-items:center">' + previewBtn + publishBtn + '</div>' +
      '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('必须先成功预览影响，且预览之后未再改动映射内容，才能发布；否则发布会被拒绝并提示重新预览。')) + '</div>' +
      '<div style="margin-top:4px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('已发布的映射版本不可原地改写；如需纠正，可选择历史快照，经影响预览和审批后发布新的映射版本。')) + '</div>' +
      _pubPreviewHtml();
  }

  /**
   * V6.7 K11：把服务端的 `changed_raw_tags` 拆成新增 / 移除 / 修改三档**用于显示**。
   *
   * 服务端把三者合并成一个扁平列表，界面原样显示为「变化的原始位号：N 个」。
   * 于是"本次会删掉 14 条已发布映射"和"本次新增 14 条"在界面上**长得一模一样**，
   * 而前者是不可逆的数据治理动作。
   *
   * 这里**只做显示层的差集**，不碰 `impact_scope` 本身，也不碰
   * `impact_scope_sha256`——那是发布时服务端要逐位复核的契约，动它就是动证据链。
   * 基线映射集来自 `getSnapshot`（读接口），与发布走的是同一份权威数据。
   */
  var _pubBaselineTags = null; // 基线版本的位号集合（规范化后），仅供预览显示用

  function _normTag(tag) { return String(tag || '').normalize('NFKC').trim().toUpperCase(); }

  async function _loadPubBaselineTags() {
    _pubBaselineTags = null;
    if (!_pubProfile || !_pubProfile.current_mapping_revision) return;
    try {
      var r = await window.api.mappingRevision.getSnapshot({
        profile_id: _pubProfile.profile_id,
        profile_version: _pubProfile.version,
        mapping_revision: _pubProfile.current_mapping_revision,
      });
      if (r && r.ok && r.data && Array.isArray(r.data.mappings)) {
        _pubBaselineTags = r.data.mappings.map(function (m) { return _normTag(m.raw_tag); });
      }
    } catch (e) { _pubBaselineTags = null; }
  }

  function _pubPreviewHtml() {
    if (!_pubPreview) return '';
    var scope = _pubPreview.impact_scope;
    var changed = scope.changed_raw_tags || [];
    var affected = scope.affected_receipt_ids || [];
    return '<div class="data-panel" style="margin-top:12px;padding:12px 14px;border-left:3px solid var(--accent,var(--color-legacy-2563eb))">' +
      '<div style="font-weight:600;font-size:calc(12px*var(--font-scale));margin-bottom:6px">' + escapeHtml(t('影响预览（发布前必读）')) + '</div>' +
      '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.8">' +
        escapeHtml(t('本次将从映射版本 {base} 变为 {next}', { base: scope.base_mapping_revision, next: scope.proposed_mapping_revision })) + '<br>' +
        escapeHtml(t('变化的原始位号：{n} 个', { n: changed.length })) + (changed.length ? '<span class="mono">（' + escapeHtml(changed.slice(0, 20).join(', ')) + (changed.length > 20 ? ' …' : '') + '）</span>' : '') + '<br>' +
        _pubChangeBreakdownHtml(changed) +
        escapeHtml(t('已核对的历史导入回执：{n} 份，其中受影响 {m} 份', { n: scope.receipt_count_examined, m: affected.length })) +
        (affected.length ? '<span class="mono">（' + escapeHtml(affected.slice(0, 20).join(', ')) + (affected.length > 20 ? ' …' : '') + '）</span>' : '') +
      '</div>' +
      (affected.length ? '<div style="margin-top:8px;font-size:calc(11px*var(--font-scale));color:var(--warning,var(--color-legacy-d97706))">' +
        escapeHtml(t('发布后请到"安全回灌"区对这些回执重新回灌，历史数据不会自动更新。')) + '</div>' : '') +
    '</div>';
  }

  /** K11：新增 / 移除 / 修改三档，**移除必须被单独、显著地讲出来**。 */
  function _pubChangeBreakdownHtml(changed) {
    if (!changed.length) return '';
    if (!_pubBaselineTags) {
      // 读不到基线就如实说读不到，绝不猜——猜错的方向恰好是"少报删除"。
      return '<span style="color:var(--warning,var(--color-legacy-d97706))">' +
        escapeHtml(t('（未能读取当前版本用于比对，无法区分新增与移除，请自行核对）')) + '</span><br>';
    }
    var baseline = {};
    _pubBaselineTags.forEach(function (tag) { baseline[tag] = true; });
    var proposed = {};
    _pubRows.forEach(function (row) { if (row && row.raw_tag) proposed[_normTag(row.raw_tag)] = true; });
    var added = [];
    var removed = [];
    var modified = [];
    changed.forEach(function (tag) {
      var key = _normTag(tag);
      if (!baseline[key]) { added.push(tag); return; }
      if (!proposed[key]) { removed.push(tag); return; }
      modified.push(tag);
    });
    var line = function (label, list, color) {
      if (!list.length) return '';
      return '<span style="color:' + color + '">' + escapeHtml(label + '：' + list.length + ' 个') + '</span>' +
        '<span class="mono">（' + escapeHtml(list.slice(0, 12).join(', ')) + (list.length > 12 ? ' …' : '') + '）</span><br>';
    };
    return line(t('新增'), added, 'var(--success,var(--color-legacy-16a34a))') +
      line(t('修改'), modified, 'var(--text-secondary)') +
      line(t('移除'), removed, 'var(--danger,var(--color-legacy-dc2626))') +
      (removed.length
        ? '<span style="color:var(--danger,var(--color-legacy-dc2626));font-weight:600">' +
          escapeHtml(t('发布后这 {n} 个位号将不再有映射规则，后续导入会按未映射处理。若只是想新增，请先用「以当前版本为基础继续编辑」把现有规则带进来。', { n: removed.length })) +
          '</span><br>'
        : '');
  }

  function _pubHistoryHtml() {
    if (_pubHistoryLoading) {
      return '<div class="data-panel" style="padding:10px 14px;margin-bottom:10px;color:var(--text-secondary)">' +
        escapeHtml(t('正在读取映射版本历史…')) + '</div>';
    }
    if (!_pubHistoryLoaded || !_pubHistory.length) return '';
    var rows = _pubHistory.map(function (item) {
      var governance = item.governance;
      var revoked = (_pubRevocations || []).find(function (entry) { return entry.mapping_revision === item.mapping_revision; });
      // V6.7 K10：当前版本原先只有一个「当前版本」标签、**没有任何带入按钮**。
      // 而发布是**整集替换**：想给现有映射加一条，必须把已有的全部重新录一遍，
      // 否则直接发布就会把它们整批删掉——而且预览把新增与移除混在同一个
      // 「变化的原始位号」列表里（见 K11），用户很难看出来。
      // 几百个位号的真实装置上，这条路等于不存在。
      var action = item.is_current
        ? '<span class="gw-tag">' + escapeHtml(t('当前版本')) + '</span> ' +
          '<button class="gw-btn gw-btn-sm" ' + gwAction('src.pubUseHistory', String(item.mapping_revision)) + '>' +
          escapeHtml(t('以当前版本为基础继续编辑')) + '</button>'
        : '<button class="gw-btn gw-btn-sm" ' + gwAction('src.pubUseHistory', String(item.mapping_revision)) + '>' +
          escapeHtml(t('以此快照创建回退版本')) + '</button>';
      if (item.status === 'approved' && !revoked) {
        action += ' <button class="gw-btn gw-btn-sm" ' + (_pubRevoking ? 'disabled ' : '') +
          gwAction('src.revokeMappingRevision', String(item.mapping_revision)) + '>' +
          escapeHtml(_pubRevoking ? t('撤销中…') : t('撤销此映射版本')) + '</button>';
      }
      var statusText = revoked
        ? t('已撤销：回执 {receipts} 份，任务 {tasks} 个；原因：{reason}', {
          receipts: revoked.affected_receipt_count,
          tasks: revoked.affected_task_count,
          reason: revoked.reason,
        })
        : (item.status === 'disabled' ? t('已停用') : '');
      return '<tr>' +
        '<td class="mono">' + escapeHtml(String(item.mapping_revision)) + '</td>' +
        '<td>' + escapeHtml(String(item.mapping_count)) + '</td>' +
        '<td>' + escapeHtml(governance ? governance.change_summary : t('历史兼容版本')) +
          (statusText ? '<div style="margin-top:4px;color:var(--warning,var(--color-legacy-d97706));font-size:calc(11px*var(--font-scale))">' + escapeHtml(statusText) + '</div>' : '') + '</td>' +
        '<td>' + escapeHtml(item.approved_by_name || '-') + '</td>' +
        '<td class="mono">' + escapeHtml(item.approved_at || item.created_at || '-') + '</td>' +
        '<td>' + action + '</td>' +
      '</tr>';
    }).join('');
    return '<div class="data-panel" style="padding:10px 14px;margin-bottom:10px">' +
      '<div style="font-size:calc(12px*var(--font-scale));font-weight:600;margin-bottom:8px">' + escapeHtml(t('映射版本历史')) + '</div>' +
      '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);margin-bottom:8px">' +
        escapeHtml(t('回退不会改写旧版本；系统会把所选快照带入编辑区，经影响预览和审批后发布为新的映射版本。')) +
      '</div><div class="table-wrapper"><table class="gw-table w-full text-left"><thead><tr>' +
      '<th>' + escapeHtml(t('映射版本')) + '</th><th>' + escapeHtml(t('规则数')) + '</th>' +
      '<th>' + escapeHtml(t('变更摘要')) + '</th><th>' + escapeHtml(t('审批人')) + '</th>' +
      '<th>' + escapeHtml(t('审批时间')) + '</th><th></th></tr></thead><tbody>' + rows +
      '</tbody></table></div></div>';
  }

  function _syncPubRowsFromDom() {
    for (var i = 0; i < _pubRows.length; i++) {
      var get = function (id) { var el = document.getElementById(id); return el ? el.value : undefined; };
      var rawTag = get('pubRawTag-' + i);
      var fieldCode = get('pubFieldCode-' + i);
      var scale = get('pubScaleFactor-' + i);
      var offset = get('pubOffsetValue-' + i);
      var srcUnit = get('pubSourceUnit-' + i);
      var tgtUnit = get('pubTargetUnit-' + i);
      var legacyId = get('pubLegacyMappingId-' + i);
      if (rawTag !== undefined) _pubRows[i].raw_tag = rawTag;
      if (fieldCode !== undefined) _pubRows[i].field_code = fieldCode;
      if (scale !== undefined) _pubRows[i].scale_factor = scale;
      if (offset !== undefined) _pubRows[i].offset_value = offset;
      if (srcUnit !== undefined) _pubRows[i].source_unit = srcUnit;
      if (tgtUnit !== undefined) _pubRows[i].target_unit = tgtUnit;
      if (legacyId !== undefined) _pubRows[i].legacy_mapping_id = legacyId;
    }
    var changeSummary = document.getElementById('srcPubChangeSummary');
    var approvalReason = document.getElementById('srcPubApprovalReason');
    if (changeSummary) _pubChangeSummary = String(changeSummary.value || '');
    if (approvalReason) _pubApprovalReason = String(approvalReason.value || '');
  }

  // 读取并校验当前映射行；返回 { errors:[], rows:[规范化后的 proposed mapping] }
  function _readPubRowsNormalized() {
    _syncPubRowsFromDom();
    var errors = [];
    var rows = [];
    for (var i = 0; i < _pubRows.length; i++) {
      var raw = _pubRows[i];
      var rawTag = String(raw.raw_tag || '').trim();
      var fieldCode = String(raw.field_code || '').trim();
      if (!rawTag || !fieldCode) { errors.push(t('第 {n} 行：原始位号与目标字段均必填', { n: i + 1 })); continue; }
      var scale = _numOrDefault(raw.scale_factor, 1);
      var offset = _numOrDefault(raw.offset_value, 0);
      if (!isFinite(scale) || !isFinite(offset)) { errors.push(t('第 {n} 行：缩放系数/偏移量必须是有效数值', { n: i + 1 })); continue; }
      var legacyId = _intOrNull(raw.legacy_mapping_id);
      if (legacyId !== null && (!isFinite(legacyId) || legacyId <= 0)) { errors.push(t('第 {n} 行：归属旧映射 ID 必须是正整数', { n: i + 1 })); continue; }
      rows.push({
        raw_tag: rawTag,
        field_code: fieldCode,
        scale_factor: scale,
        offset_value: offset,
        source_unit: String(raw.source_unit || '').trim() || null,
        target_unit: String(raw.target_unit || '').trim() || null,
        legacy_mapping_id: legacyId,
      });
    }
    if (!rows.length && !errors.length) errors.push(t('至少需要一行有效映射'));
    return { errors: errors, rows: rows };
  }

  function _pubSignature(rows) {
    if (!_pubProfile) return '';
    return JSON.stringify({
      p: _pubProfile.profile_id, v: _pubProfile.version, r: _pubProfile.current_mapping_revision, rows: rows,
    });
  }

  /** 待发布行里是否有真内容（空白模板行不算）。 */
  function _pubHasContent() {
    return _pubRows.some(function (row) { return row && (row.raw_tag || row.field_code); });
  }

  /**
   * V6.7 K8：切换来源档案会重置待发布行——这本身是对的（换了档案就换了工艺与字段域），
   * 但原先是**无条件、无提示**地重置。
   *
   * 现场实测出的后果：从「旧映射待归属」把 N 条带进来时，页面会自动切到本区；
   * 此时若还没选目标档案（多数人的自然顺序就是"先带进来，再选给谁"），
   * 一选档案，刚带进来的 N 行**当场消失且毫无提示**，人只会以为"带入没成功"。
   * K4 把 29 条从 58 次往返压到 1 次，如果这一步把结果静默抹掉，那 1 次也是白做的。
   *
   * 改法：选同一个档案时不重置；要丢内容时先问一句。**不改变"换档案要清空"这条规则本身**。
   */
  function _pubSelectProfile(key) {
    if (key === _pubProfileKey) return;
    _syncPubRowsFromDom();
    if (_pubHasContent() && _pubProfileKey) {
      var count = _pubRows.filter(function (row) { return row && (row.raw_tag || row.field_code); }).length;
      if (!confirm(t('切换来源档案会清空当前 {n} 行待发布映射（不同档案的工艺与字段域不同）。确定切换吗？', { n: count }))) {
        _paint();
        return;
      }
    }
    var carried = (!_pubProfileKey && _pubHasContent()) ? _pubRows.slice() : null;
    _pubProfileKey = key;
    _pubProfile = _profileByKey(key);
    _pubRows = carried || [_emptyPubRow()];
    _pubPreview = null;
    _pubPreviewSignature = '';
    _pubChangeSummary = '';
    _pubApprovalReason = '';
    _pubHistory = [];
    _pubHistoryLoaded = false;
    _pubRevocations = [];
    _paint();
    if (_pubProfile) {
      _ensureDictFields(_pubProfile.process_code).then(function () {
        // K7 + K8：带入发生在选档案之前时，`_legacyToPubRow` 还拿不到字段字典，
        // 目标单位只能等到这里补。补的是目标字段自己登记的单位，仍不碰源单位。
        if (carried) _pubFillTargetUnitsSilently();
        _paint();
      });
      _loadPubHistory();
    }
  }

  async function _loadPubHistory() {
    if (!_pubProfile || _pubHistoryLoading) return;
    _pubHistoryLoading = true;
    _paint();
    var r = null;
    var revocationResult = null;
    try {
      var historyInput = {
        profile_id: _pubProfile.profile_id,
        profile_version: _pubProfile.version,
        limit: 200,
      };
      var results = await Promise.all([
        window.api.mappingRevision.listHistory(historyInput),
        window.api.sourceProfile.listMappingRevocations({
          profile_id: _pubProfile.profile_id,
          profile_version: _pubProfile.version,
        }),
      ]);
      r = results[0];
      revocationResult = results[1];
    } catch (e) { r = null; }
    _pubHistoryLoading = false;
    _pubHistoryLoaded = true;
    if (!r || !r.ok) {
      _pubHistory = [];
      showToast(gwApiErr(r, t('读取映射版本历史失败')), 'error');
      _paint();
      return;
    }
    _pubHistory = r.data || [];
    _pubRevocations = revocationResult && revocationResult.ok && Array.isArray(revocationResult.data)
      ? revocationResult.data : [];
    if (!revocationResult || !revocationResult.ok) showToast(gwApiErr(revocationResult, t('读取映射撤销记录失败')), 'error');
    _paint();
  }

  async function _revokeMappingRevision(revisionValue) {
    if (_pubRevoking || !_pubProfile || !_isAdminRole()) return;
    var mappingRevision = parseInt(String(revisionValue), 10);
    if (!isFinite(mappingRevision) || mappingRevision <= 0) return;
    var prior = (_pubRevocations || []).find(function (item) { return item.mapping_revision === mappingRevision; });
    if (prior) return;
    var reason = window.prompt(t('请说明撤销该映射版本的原因'), t('发现映射需要停止继续使用'));
    if (!reason || String(reason).trim().length < 4) {
      if (reason !== null) showToast(t('撤销原因至少需要 4 个字符'), 'error');
      return;
    }
    if (!window.confirm(t('撤销后该映射版本将停止自动应用，并标记使用它的历史回执和关联任务。继续吗？'))) return;
    var token = await _requestToken();
    if (!token) return;
    _pubRevoking = true;
    _paint();
    var r = null;
    try {
      r = await window.api.sourceProfile.revokeMappingRevision({
        profile_id: _pubProfile.profile_id,
        profile_version: _pubProfile.version,
        mapping_revision: mappingRevision,
        reason: String(reason).trim(),
      }, token);
    } catch (e) { r = null; }
    _pubRevoking = false;
    if (!r || !r.ok) {
      showToast(gwApiErr(r, t('撤销映射版本失败')), 'error');
      _paint();
      return;
    }
    showToast(t('映射版本已撤销：受影响回执 {receipts} 份，任务 {tasks} 个', {
      receipts: r.data.affected_receipt_count,
      tasks: r.data.affected_task_count,
    }), 'success');
    await _loadPubHistory();
  }

  async function _useHistoricalRevision(revisionValue) {
    if (!_pubProfile) return;
    var mappingRevision = parseInt(String(revisionValue), 10);
    if (!isFinite(mappingRevision) || mappingRevision <= 0) return;
    var r = null;
    try {
      r = await window.api.mappingRevision.getSnapshot({
        profile_id: _pubProfile.profile_id,
        profile_version: _pubProfile.version,
        mapping_revision: mappingRevision,
      });
    } catch (e) { r = null; }
    if (!r || !r.ok) {
      showToast(gwApiErr(r, t('读取映射版本快照失败')), 'error');
      return;
    }
    var mappings = r.data && Array.isArray(r.data.mappings) ? r.data.mappings : [];
    if (!mappings.length) {
      showToast(t('该映射版本没有可恢复的规则'), 'error');
      return;
    }
    _pubRows = mappings.map(function (mapping) {
      return {
        raw_tag: mapping.raw_tag,
        field_code: mapping.field_code,
        scale_factor: mapping.scale_factor,
        offset_value: mapping.offset_value,
        source_unit: mapping.source_unit || '',
        target_unit: mapping.target_unit || '',
        legacy_mapping_id: mapping.legacy_mapping_id,
      };
    });
    _pubPreview = null;
    _pubPreviewSignature = '';
    _pubChangeSummary = t('恢复映射版本 {r} 的规则快照', { r: mappingRevision });
    _pubApprovalReason = '';
    showToast(t('旧版本快照已带入编辑区；请核对、预览影响并填写审批理由后发布新版本。'), 'info');
    _paint();
  }

  async function _previewMappingImpact() {
    if (_pubPreviewing || !_pubProfile) return;
    var parsed = _readPubRowsNormalized();
    if (parsed.errors.length) { showToast(parsed.errors.join('；'), 'error'); return; }
    _pubPreviewing = true;
    _paint();
    var r = null;
    try {
      r = await window.api.mappingRevision.previewImpact({
        profile_id: _pubProfile.profile_id,
        profile_version: _pubProfile.version,
        expected_mapping_revision: _pubProfile.current_mapping_revision,
        proposed_mappings: parsed.rows,
      });
    } catch (e) { r = null; }
    _pubPreviewing = false;
    if (!r || !r.ok) {
      showToast(gwApiErr(r, t('预览影响失败')), 'error');
      _pubPreview = null;
      _pubPreviewSignature = '';
      _paint();
      return;
    }
    _pubPreview = r.data;
    _pubPreviewSignature = _pubSignature(parsed.rows);
    _paint();
  }

  // previewImpact 是发布的强制前置：本函数是发布映射版本的唯一入口，
  // 发布前必须已有一次与当前映射内容逐字节一致（同一 profile/revision/rows 签名）的成功预览，
  // 否则直接拒绝并提示重新预览——没有第二条能跳过这一检查的调用路径。
  async function _confirmPublishMappingRevision() {
    if (_pubPublishing || !_pubProfile) return;
    var parsed = _readPubRowsNormalized();
    if (parsed.errors.length) { showToast(parsed.errors.join('；'), 'error'); return; }
    var currentSignature = _pubSignature(parsed.rows);
    if (!_pubPreview || currentSignature !== _pubPreviewSignature) {
      showToast(t('映射内容尚未预览或已发生变化，请先点击"预览影响"确认无误后再发布'), 'error');
      return;
    }
    var changeSummary = String(_pubChangeSummary || '').trim();
    var approvalReason = String(_pubApprovalReason || '').trim();
    if (!changeSummary || !approvalReason) {
      showToast(t('请填写变更摘要和审批理由'), 'error');
      return;
    }
    var token = await _requestToken();
    if (!token) return;
    _pubPublishing = true;
    _paint();
    var r = null;
    try {
      r = await window.api.fieldMapping.publishRevision({
        idempotency_key: _idemKey('srcmap'),
        profile_id: _pubProfile.profile_id,
        profile_version: _pubProfile.version,
        process_code: _pubProfile.process_code,
        expected_mapping_revision: _pubProfile.current_mapping_revision,
        mappings: parsed.rows,
        governance: {
          change_summary: changeSummary,
          approval_reason: approvalReason,
          expected_impact_scope_sha256: _pubPreview.impact_scope_sha256,
        },
      }, token);
    } catch (e) { r = null; }
    _pubPublishing = false;
    if (!r || !r.ok) { showToast(gwApiErr(r, t('发布映射版本失败')), 'error'); _paint(); return; }
    showToast(t('映射版本已发布，共 {n} 条规则；如有受影响的历史回执，请到"安全回灌"区处理', { n: r.data.mapping_count }), 'success');
    _pubRows = [_emptyPubRow()];
    _pubPreview = null;
    _pubPreviewSignature = '';
    _pubChangeSummary = '';
    _pubApprovalReason = '';
    await _ensureProfiles(true);
    // V6.7 J9：发布映射版本会把「旧映射待归属」里的行归属到本作用域（服务端
    // `listLegacyExactMappings()` 是实时 JOIN 现算的，库里当场就对）。但这里只重拉了
    // profiles，legacy 列表还挂着发布前的缓存 ⇒ 用户切回去看到的仍是「待归属」「-」，
    // 于是无法确认这批映射到底归属成功没有，容易重复引用或误判失败。**数据对、显示旧**。
    await _ensureLegacy(true);
    _pubProfile = _profileByKey(_pubProfileKey);
    await _loadPubHistory();
    _paint();
  }

  // ══════════════════════════════════════════════════════════════════════
  // 区⑤：安全回灌（LEGACY_UNSCOPED 独立检索入口；仅回灌用户显式勾选的回执）
  // ══════════════════════════════════════════════════════════════════════

  function _scopeOptions() {
    return [
      { value: 'SCOPED', label: t('按来源档案作用域') },
      { value: 'LEGACY_UNSCOPED', label: t('旧全局映射（无作用域，仅检索追溯）') },
    ];
  }

  function _backfillSectionHtml() {
    var head = '<div class="data-panel" style="padding:12px 14px;margin-bottom:10px">' +
      '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        escapeHtml(t('映射规则变化后，历史导入回执不会自动重算。请在这里检索受影响的回执，明确勾选需要回灌的具体回执后再执行——不支持一键全选所有回执。')) +
      '</div>' +
      '<div style="margin-top:8px">' + gwSelect({ id: 'srcBfScopeSelect', value: _bfScope, options: _scopeOptions(), attrs: gwAction.on('change', 'src.bfSwitchScope') }) + '</div>' +
    '</div>';

    if (_bfScope === 'LEGACY_UNSCOPED') {
      return head +
        '<div class="data-panel" style="padding:10px 14px;margin-bottom:10px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' +
          escapeHtml(t('这些回执在冻结时没有来源档案归属，无法参与安全回灌；此处仅供检索追溯。若需要处理，请先在"映射规则发布"区为对应来源建立作用域规则。')) +
        '</div>' +
        '<button class="gw-btn" ' + (_bfLoading ? 'disabled' : '') + ' ' + gwAction('src.bfLoadReceipts') + '>' + escapeHtml(_bfLoading ? t('检索中…') : t('检索无作用域回执')) + '</button>' +
        _bfReceiptsReadonlyTableHtml();
    }

    var body = '<div class="data-panel" style="padding:10px 14px;margin-bottom:10px">' +
      gwSelect({ id: 'srcBfProfileSelect', value: _bfProfileKey, options: _approvedProfileOptions(), placeholder: t('请选择目标来源档案'), attrs: gwAction.on('change', 'src.bfSelectProfile') }) +
    '</div>';
    if (!_bfProfile) {
      return head + body + gwEmpty({ icon: 'info', title: t('请先选择目标来源档案'), desc: t('安全回灌只能针对某个已发布来源档案的已审批映射版本执行。') });
    }
    var info = '<div class="data-panel" style="padding:10px 14px;margin-bottom:10px;font-size:calc(12px*var(--font-scale))">' +
      escapeHtml(t('目标映射版本：{r}（该来源档案的当前审批版本）', { r: _bfMappingRevision })) +
    '</div>';
    var loadBtn = '<button class="gw-btn" ' + (_bfLoading ? 'disabled' : '') + ' ' + gwAction('src.bfLoadReceipts') + '>' + escapeHtml(_bfLoading ? t('检索中…') : t('检索待回灌回执')) + '</button>';
    return head + body + info + loadBtn + _bfReceiptsTableHtml() + _bfResultHtml();
  }

  function _bfMatchesTarget(receipt) {
    return receipt.mapping_scope === 'SCOPED' && _bfProfile
      && receipt.profile_id === _bfProfile.profile_id && receipt.profile_version === _bfProfile.version;
  }

  function _bfReceiptsTableHtml() {
    if (!_bfLoaded) return '';
    var visible = _bfReceipts.filter(_bfMatchesTarget);
    if (!visible.length) {
      return gwEmpty({ icon: 'success', title: t('没有属于该来源档案的待回灌回执'), desc: t('可能所有回执都已回灌，或该来源尚无冻结的导入回执。') });
    }
    var rows = visible.map(function (r) {
      var checked = !!_bfSelected[String(r.batch_id)];
      return '<tr>' +
        '<td><input type="checkbox" ' + (checked ? 'checked' : '') + ' ' + gwAction.on('change', 'src.bfToggleReceipt', String(r.batch_id)) + '></td>' +
        '<td class="mono">#' + escapeHtml(String(r.batch_id)) + '</td>' +
        '<td class="mono-num">' + escapeHtml(String(r.auto_apply_count)) + ' / ' + escapeHtml(String(r.needs_confirmation_count)) + ' / ' + escapeHtml(String(r.blocked_count)) + '</td>' +
        '<td>' + escapeHtml(r.operator_name || '-') + '</td>' +
        '<td class="mono" style="font-size:calc(11px*var(--font-scale))">' + escapeHtml(r.frozen_at || '-') + '</td>' +
      '</tr>';
    }).join('');
    var selectedCount = Object.keys(_bfSelected).filter(function (k) { return _bfSelected[k]; }).length;
    return '<div class="table-wrapper" style="margin-top:8px"><table class="gw-table w-full text-left"><thead><tr>' +
      '<th>' + escapeHtml(t('勾选')) + '</th>' +
      '<th>' + escapeHtml(t('回执')) + '</th>' +
      '<th class="col-num">' + escapeHtml(t('自动/需确认/阻断')) + '</th>' +
      '<th>' + escapeHtml(t('操作人')) + '</th>' +
      '<th>' + escapeHtml(t('冻结时间')) + '</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<div style="margin-top:10px;display:flex;align-items:center;gap:10px">' +
      '<span style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('已勾选 {n} 份', { n: selectedCount })) + '</span>' +
      '<button class="gw-btn gw-btn-primary" ' + (_bfRunning || !selectedCount ? 'disabled' : '') + ' ' + gwAction('src.confirmBackfill') + '>' +
        escapeHtml(_bfRunning ? t('回灌中…') : t('确认安全回灌所选回执')) + '</button>' +
    '</div>';
  }

  function _bfReceiptsReadonlyTableHtml() {
    if (!_bfLoaded) return '';
    if (!_bfReceipts.length) return gwEmpty({ icon: 'success', title: t('没有无作用域的旧回执'), desc: t('本系统当前没有未归属来源档案的冻结导入回执。') });
    var rows = _bfReceipts.map(function (r) {
      return '<tr>' +
        '<td class="mono">#' + escapeHtml(String(r.batch_id)) + '</td>' +
        '<td class="mono-num">' + escapeHtml(String(r.auto_apply_count)) + ' / ' + escapeHtml(String(r.needs_confirmation_count)) + ' / ' + escapeHtml(String(r.blocked_count)) + '</td>' +
        '<td>' + escapeHtml(r.operator_name || '-') + '</td>' +
        '<td class="mono" style="font-size:calc(11px*var(--font-scale))">' + escapeHtml(r.frozen_at || '-') + '</td>' +
      '</tr>';
    }).join('');
    return '<div class="table-wrapper" style="margin-top:8px"><table class="gw-table w-full text-left"><thead><tr>' +
      '<th>' + escapeHtml(t('回执')) + '</th>' +
      '<th class="col-num">' + escapeHtml(t('自动/需确认/阻断')) + '</th>' +
      '<th>' + escapeHtml(t('操作人')) + '</th>' +
      '<th>' + escapeHtml(t('冻结时间')) + '</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function _bfResultHtml() {
    if (!_bfResult) return '';
    var res = _bfResult;
    return '<div class="data-panel" style="margin-top:12px;padding:12px 14px;border-left:3px solid var(--success,var(--color-legacy-16a34a))">' +
      '<div style="font-weight:600;font-size:calc(12px*var(--font-scale));margin-bottom:6px">' + escapeHtml(t('回灌完成')) + '</div>' +
      '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.8">' +
        escapeHtml(t('检查 {n} 行，匹配 {m} 行，写入 {i} 行，剩余未映射 {r} 行，例外 {e} 个', {
          n: res.rows_examined, m: res.matched_rows, i: res.inserted_rows, r: res.remaining_rows, e: res.exceptions.total,
        })) +
      '</div>' +
    '</div>';
  }

  function _bfSwitchScope(scope) {
    if (scope !== 'SCOPED' && scope !== 'LEGACY_UNSCOPED') return;
    _bfScope = scope;
    _bfReceipts = [];
    _bfLoaded = false;
    _bfSelected = Object.create(null);
    _bfResult = null;
    _paint();
  }

  function _bfSelectProfile(key) {
    _bfProfileKey = key;
    _bfProfile = _profileByKey(key);
    _bfMappingRevision = _bfProfile ? _bfProfile.current_mapping_revision : null;
    _bfReceipts = [];
    _bfLoaded = false;
    _bfSelected = Object.create(null);
    _bfResult = null;
    _paint();
  }

  // listReceiptsByScope 是 LEGACY_UNSCOPED 回执唯一的检索入口：这类回执没有 profile 三元组，
  // previewImpact 按 profile 定位查询，天然查不到它们；SCOPED 分支同样走这条只读出口，
  // 但检索结果会在渲染层按目标来源档案过滤后才允许勾选回灌。
  async function _bfLoadReceipts() {
    if (_bfLoading) return;
    if (_bfScope === 'SCOPED' && !_bfProfile) { showToast(t('请先选择目标来源档案'), 'error'); return; }
    _bfLoading = true;
    _paint();
    var r = null;
    try { r = await window.api.mappingRevision.listReceiptsByScope(_bfScope, 500); } catch (e) { r = null; }
    _bfLoading = false;
    if (!r || !r.ok) { showToast(gwApiErr(r, t('检索回执失败')), 'error'); _paint(); return; }
    _bfReceipts = r.data || [];
    _bfLoaded = true;
    _bfSelected = Object.create(null); // 每次重新检索都清空勾选，禁止沿用旧勾选造成误回灌
    _bfResult = null;
    _paint();
  }

  // 唯一的勾选写入点：只在用户主动点击某一行复选框时才把该 batch_id 记为 true/false，
  // 初始状态、检索刷新、切换作用域都会清空该集合而不是预置为全选。
  function _bfToggleReceipt(batchIdStr, el) {
    var key = String(batchIdStr);
    var checked = !!(el && el.checked);
    if (checked) _bfSelected[key] = true;
    else delete _bfSelected[key];
  }

  async function _confirmBackfill() {
    if (_bfRunning || !_bfProfile) return;
    var selectedIds = Object.keys(_bfSelected).filter(function (k) { return _bfSelected[k]; }).map(function (k) { return parseInt(k, 10); });
    // 去重（Set 天然去重）+ 拒绝空集合：不存在"默认全选"路径，selected_receipt_ids 只能来自本函数上面这行对用户勾选状态的读取。
    var unique = Array.from(new Set(selectedIds));
    if (!unique.length) { showToast(t('请至少勾选一份回执后再回灌'), 'error'); return; }
    var token = await _requestToken();
    if (!token) return;
    _bfRunning = true;
    _paint();
    var r = null;
    try {
      r = await window.api.mappingRevision.backfillSelectedReceipts({
        idempotency_key: _idemKey('srcbf'),
        profile_id: _bfProfile.profile_id,
        profile_version: _bfProfile.version,
        mapping_revision: _bfMappingRevision,
        selected_receipt_ids: unique,
      }, token);
    } catch (e) { r = null; }
    _bfRunning = false;
    if (!r || !r.ok) { showToast(gwApiErr(r, t('安全回灌失败')), 'error'); _paint(); return; }
    _bfResult = r.data;
    _bfSelected = Object.create(null);
    showToast(t('安全回灌完成'), 'success');
    await _bfLoadReceipts();
  }

  window.GwSourceOnboarding = {
    render: render,
    isEmbedded: isEmbedded,
  };
})();
