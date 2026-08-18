// ============================================================
// V6.1 P4：生产批次组装面板（GwBatchAssembly）
//
// 只读依赖（务必先读）：
//  · docs/V6.1/PLAN-导入流水线与生产批次闭环.md 6.3、6.4 小节；
//  · src/main/ipc/batch-assembly.ts（写操作鉴权：requireAdmin + graph.edit capability token；
//    updateDraft 乐观并发 expectedUpdatedAt；confirm 阻断返回 { code:'BATCH_CONFIRM_BLOCKED', missing[] }）；
//  · src/services/batch-assembly-service.ts（computeMissing 6.3 必要事实清单、字段语义）；
//  · src/services/batch-lineage-service.ts（card() 六区数据来源）；
//  · pipeline-shell.js 的 #psBatchAssemblySlot 容器位与 GwPipelineShell.notifyMutation()。
//
// 设计边界：
//  · 只展示/受控修正既有批次事实，不在本模块编造缺失批次事实；缺事实一律走 preflightConfirm
//    的结构化 missing[] 阻断，逐条渲染人语（字段+原因+去哪一步补），不得整段 JSON.stringify；
//  · 写操作（createDraft/updateDraft/confirm）一律要求 graph.edit capability token，且服务端
//    要求管理员；非管理员在提交前就隐藏/禁用全部写入口，只保留只读视图与预检说明；
//  · updateDraft 必须带上次读取到的 batch.updated_at 作为 expectedUpdatedAt；冲突（STALE）
//    时只提示“该草稿已被他人修改，请刷新后重试”，不静默重试、不覆盖；
//  · 任一写操作进行中，全部写入口一律禁用（请求中锁），防止重复点击；
//  · 事件一律走 gwAction/data-action，不写内联 onclick；动态内容一律 escapeHtml；
//    数值一律显式 parseFloat + isFinite 校验。
//
// 用法：GwBatchAssembly.render(container, state)
//   state = {
//     batchId?: string,            // 已存在的生产批次 id：直接加载批次卡与预检
//     suggestion?: {...},          // 无 batchId 时，调用方（如稳态/对齐面板）显式传入的
//                                   // 对齐建议事实，用于 createDraft 生成/收敛草稿；
//                                   // 本模块不会凭空构造 suggestion 的任何字段。
//     idempotencyKey?: string,     // 配合 suggestion 使用；缺省时本模块生成一个会话内幂等键。
//   }
// ============================================================

(function () {
  'use strict';

  var _container = null;
  var _batchId = null;
  var _card = null;          // batchLineage.card() 结果
  var _preflight = null;     // batchAssembly.preflightConfirm() 结果 { batchId, ok, missing[] }
  var _selectedWindowId = null; // 多过程窗时，人工选择用于确认的窗口；不做程序猜测
  var _busy = false;         // 请求中锁：任一写操作进行中，全部写入口禁用
  var _cachedToken = null;
  var _cachedTokenAt = 0;
  var _TOKEN_TTL_MS = 8 * 60 * 60 * 1000; // 与 graph.edit 后端 TTL 对齐（工艺组态中心同语义）

  function isEmbedded() { return !!_container; }

  // 角色判定沿用 app.js 既有约定（page-decision-center.js 同款写法），避免新造判定口径。
  function isAdminRole() {
    return (typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role === 'admin');
  }

  async function _requestToken() {
    if (_cachedToken && (Date.now() - _cachedTokenAt) < _TOKEN_TTL_MS) return _cachedToken;
    var token = null;
    try {
      token = await requestCapabilityToken('graph.edit', t('修改或确认生产批次事实为高危操作，请再次输入密码'));
    } catch (e) { /* 用户取消 */ }
    if (token) { _cachedToken = token; _cachedTokenAt = Date.now(); }
    return token;
  }

  function _idemKey() {
    return 'bat-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  }

  // ── 入口 ─────────────────────────────────────────────────────────────────
  async function render(container, state) {
    _container = container;
    if (!container) return;
    state = state || {};
    _busy = false;
    _selectedWindowId = null;
    container.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + escapeHtml(t('正在读取批次组装信息…')) + '</p></div>';

    var batchId = state.batchId || null;
    if (!batchId && state.suggestion) {
      if (!isAdminRole()) {
        container.innerHTML = _adminOnlyHtml(t('生成生产批次草稿需要管理员权限；请联系管理员在对齐建议上确认生成。'));
        return;
      }
      var token = await _requestToken();
      if (!token) {
        container.innerHTML = _adminOnlyHtml(t('未完成身份确认，无法生成批次草稿。'));
        return;
      }
      var cr = null;
      try {
        cr = await window.api.batchAssembly.createDraft({
          suggestion: state.suggestion,
          idempotencyKey: state.idempotencyKey || _idemKey(),
        }, token);
      } catch (e) { cr = null; }
      if (!cr || !cr.ok) {
        container.innerHTML = _errorHtml(gwApiErr(cr, t('生成批次草稿失败')));
        return;
      }
      batchId = cr.data.batchId;
      if (typeof window.GwPipelineShell === 'object' && typeof window.GwPipelineShell.notifyMutation === 'function') {
        window.GwPipelineShell.notifyMutation();
      }
    }

    if (!batchId) {
      container.innerHTML = gwEmpty({
        icon: 'upload',
        title: t('尚无待组装的生产批次草稿'),
        desc: t('请先在稳态与对齐步骤确认过程时间窗并生成批次草稿，系统不会在此凭空推定批次事实。'),
      });
      return;
    }
    _batchId = batchId;
    await _reload();
  }

  async function _reload() {
    if (!_batchId || !_container) return;
    var cardRes = null;
    var pfRes = null;
    try { cardRes = await window.api.batchLineage.card(_batchId); } catch (e) { cardRes = null; }
    if (!cardRes || !cardRes.ok || !cardRes.data) {
      _container.innerHTML = _errorHtml(gwApiErr(cardRes, t('读取生产批次卡失败')));
      return;
    }
    try { pfRes = await window.api.batchAssembly.preflightConfirm(_batchId); } catch (e) { pfRes = null; }
    _card = cardRes.data;
    _preflight = (pfRes && pfRes.ok) ? pfRes.data : null;
    var windows = (_card.process_windows || []);
    if (_selectedWindowId == null || !windows.some(function (w) { return w.id === _selectedWindowId; })) {
      _selectedWindowId = windows.length ? windows[0].id : null;
    }
    _paint();
  }

  function _adminOnlyHtml(reason) {
    return gwEmpty({
      icon: 'locked',
      title: t('该操作仅管理员可执行'),
      desc: reason,
    });
  }

  function _errorHtml(msg) {
    return '<div class="data-panel" style="padding:12px 14px;color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(msg) + '</div>';
  }

  // ── 请求中锁：包裹所有写操作，避免重复点击并集中处理常见错误码 ──────────────
  async function _withLock(run) {
    if (_busy) return;
    _busy = true;
    _paint();
    try {
      await run();
    } finally {
      _busy = false;
    }
  }

  // 对齐置信度是 0~1 的内部评分，不是 field_dictionary 里的物理量，因此走
  // formatQuantityValue 的纯函数分支（precisionAbs=null → fallbackDecimals），
  // 不用 formatQuantity(fieldCode, ...) 假造一个字段码，也不硬编码 toFixed(n)
  // （硬编码会被 scripts/design-lint.js 的 QW2/G1 门判为"冒充精度"）。
  function _confidenceText(value) {
    var num = Number(value);
    if (value == null || value === '' || !isFinite(num)) return t('未设置');
    if (typeof window.formatQuantityValue === 'function') {
      return window.formatQuantityValue(num, null, { fallbackDecimals: 2, placeholder: t('未设置') });
    }
    return String(Math.round(num * 100) / 100);
  }

  function _row(k, v) {
    return '<div style="display:flex;gap:8px;margin-bottom:4px"><span style="flex-shrink:0;width:120px;color:var(--text-muted);font-size:calc(11px*var(--font-scale))">' +
      escapeHtml(k) + '</span><span class="mono" style="color:var(--text-secondary);font-size:calc(12px*var(--font-scale));word-break:break-all">' +
      escapeHtml(v == null || v === '' ? '-' : String(v)) + '</span></div>';
  }

  function _sectionHtml(title, body) {
    return '<div style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:10px">' +
      '<div style="font-weight:600;font-size:calc(12px*var(--font-scale));margin-bottom:8px;color:var(--text-primary)">' + escapeHtml(title) + '</div>' +
      body + '</div>';
  }

  // ── §1 批号 / 工艺 / 起止时间 ────────────────────────────────────────────
  function _identitySectionHtml() {
    var b = _card.batch;
    var lockedBadge = b.locked_at
      ? '<span class="gw-tag tag-done">' + escapeHtml(t('已确认锁定')) + '</span>'
      : '<span class="gw-tag tag-warning">' + escapeHtml(t('草稿待确认')) + '</span>';
    return _sectionHtml(t('批号与工艺'),
      '<div style="margin-bottom:6px">' + lockedBadge + '</div>' +
      _row(t('生产批号'), b.batch_no) +
      _row(t('工艺'), b.process_code) +
      _row(t('批次类型'), b.batch_type) +
      _row(t('起始时间'), b.start_time) +
      _row(t('结束时间'), b.end_time) +
      _row(t('状态'), b.status));
  }

  // ── §2 原料批 ────────────────────────────────────────────────────────────
  function _materialsSectionHtml() {
    var rows = (_card.materials || []).map(function (m) {
      var removeBtn = isAdminRole() && !_card.batch.locked_at
        ? '<button class="gw-btn" ' + gwAction('ba.removeMaterial', m.id) + (_busy ? ' disabled' : '') + '>' + escapeHtml(t('移除')) + '</button>'
        : '';
      return '<tr><td class="mono">' + escapeHtml(m.material_code || m.id) + '</td>' +
        '<td>' + escapeHtml(m.material_name || '-') + '</td>' +
        '<td>' + escapeHtml(m.relation_type || '-') + '</td>' +
        '<td>' + escapeHtml(m.quantity != null ? (m.quantity + (m.unit ? ' ' + m.unit : '')) : '-') + '</td>' +
        '<td>' + removeBtn + '</td></tr>';
    }).join('');
    var table = rows
      ? '<div class="table-wrapper"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('物料批号')) + '</th><th>' + escapeHtml(t('物料名称')) + '</th><th>' + escapeHtml(t('关系')) + '</th><th>' + escapeHtml(t('数量')) + '</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
      : '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('尚未关联任何原料批。')) + '</div>';
    var addForm = (isAdminRole() && !_card.batch.locked_at)
      ? '<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">' +
        '<input class="gw-input" id="baAddLotId" placeholder="' + escapeHtml(t('已知原料批ID')) + '" style="width:220px" title="' + escapeHtml(t('必须是系统内已存在的原料批ID，本面板不会新建原料批实体')) + '">' +
        gwSelect({ id: 'baAddLotRelation', value: 'INPUT', options: [{ value: 'INPUT', label: t('投入') }, { value: 'OUTPUT', label: t('产出') }] }) +
        '<button class="gw-btn gw-btn-primary" ' + gwAction('ba.addMaterial') + (_busy ? ' disabled' : '') + '>' + escapeHtml(t('关联原料批')) + '</button>' +
        '</div>'
      : '';
    return _sectionHtml(t('原料批'), table + addForm);
  }

  // ── §3 过程时间窗 ────────────────────────────────────────────────────────
  function _windowsSectionHtml() {
    var windows = _card.process_windows || [];
    var rows = windows.map(function (w) {
      var picker = windows.length > 1
        ? '<input type="radio" name="baWindowPick" ' + (w.id === _selectedWindowId ? 'checked' : '') + ' ' + gwAction.on('change', 'ba.selectWindow', w.id) + '>'
        : '';
      return '<tr><td>' + picker + '</td><td class="mono">' + escapeHtml(w.window_start) + ' ~ ' + escapeHtml(w.window_end) + '</td>' +
        '<td>' + escapeHtml(_confidenceText(w.confidence)) + '</td>' +
        '<td>' + escapeHtml(w.alignment_method || t('未设置')) + '</td></tr>';
    }).join('');
    var table = rows
      ? '<div class="table-wrapper"><table class="gw-table"><thead><tr><th></th><th>' + escapeHtml(t('时间窗')) + '</th><th>' + escapeHtml(t('置信度')) + '</th><th>' + escapeHtml(t('对齐方法')) + '</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
      : '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('尚未关联已确认的过程时间窗。')) + '</div>';
    var selected = windows.filter(function (w) { return w.id === _selectedWindowId; })[0] || null;
    var editForm = '';
    if (isAdminRole() && !_card.batch.locked_at && selected) {
      editForm = '<div style="margin-top:8px;display:flex;gap:6px;align-items:center;flex-wrap:wrap">' +
        '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('修正所选窗口的置信度')) + '</span>' +
        gwInput({ id: 'baConfidenceInput', type: 'number', min: 0, max: 1, step: '0.01', value: selected.confidence != null ? selected.confidence : '' }) +
        '<button class="gw-btn gw-btn-primary" ' + gwAction('ba.submitConfidence') + (_busy ? ' disabled' : '') + '>' + escapeHtml(t('保存置信度')) + '</button>' +
        '</div>';
    }
    return _sectionHtml(t('过程时间窗'), table + editForm);
  }

  // ── §4 化验与产品批 ──────────────────────────────────────────────────────
  function _labProductSectionHtml() {
    var labs = _card.lab_evidence || [];
    var labRows = labs.map(function (l) {
      return '<tr><td class="mono">' + escapeHtml(l.id) + '</td><td>' + escapeHtml(l.field_code || '-') + '</td>' +
        '<td>' + escapeHtml(l.quality_grade || '-') + '</td><td>' + escapeHtml(l.verification_status || '-') + '</td>' +
        '<td class="mono">' + escapeHtml(l.timestamp || '-') + '</td></tr>';
    }).join('');
    var labTable = labRows
      ? '<div class="table-wrapper"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('记录ID')) + '</th><th>' + escapeHtml(t('字段')) + '</th><th>' + escapeHtml(t('质量等级')) + '</th><th>' + escapeHtml(t('核验状态')) + '</th><th>' + escapeHtml(t('时间')) + '</th></tr></thead><tbody>' + labRows + '</tbody></table></div>'
      : '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('尚未绑定化验血缘记录。')) + '</div>';
    var products = _card.product_batches || [];
    var productText = products.length
      ? products.map(function (p) { return p.batch_no || p.id; }).join('、')
      : t('尚未关联产品批');
    var bindForm = (isAdminRole() && !_card.batch.locked_at)
      ? '<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">' +
        '<input class="gw-input" id="baBindLabIds" placeholder="' + escapeHtml(t('已知化验血缘记录ID，逗号分隔')) + '" style="width:260px">' +
        '<button class="gw-btn" ' + gwAction('ba.bindLab') + (_busy ? ' disabled' : '') + '>' + escapeHtml(t('绑定化验血缘')) + '</button>' +
        '<input class="gw-input" id="baBindProductId" placeholder="' + escapeHtml(t('已知产品批次ID')) + '" style="width:220px">' +
        '<button class="gw-btn" ' + gwAction('ba.bindProduct') + (_busy ? ' disabled' : '') + '>' + escapeHtml(t('关联产品批')) + '</button>' +
        '</div>'
      : '';
    return _sectionHtml(t('化验与产品批'), labTable + '<div style="margin-top:6px">' + _row(t('关联产品批'), productText) + '</div>' + bindForm);
  }

  // ── §5 质量等级、对齐置信度和例外 ───────────────────────────────────────
  function _qualitySectionHtml() {
    var q = _card.quality;
    var events = (_card.quality_events || []).filter(function (e) { return !e.resolved; });
    var selected = (_card.process_windows || []).filter(function (w) { return w.id === _selectedWindowId; })[0] || null;
    var body = _row(t('质量等级'), q ? q.grade : t('尚无评估')) +
      _row(t('质量门结论'), q ? q.gate_status : t('尚无评估')) +
      _row(t('对齐置信度'), _confidenceText(selected && selected.confidence)) +
      _row(t('对齐方法'), selected ? (selected.alignment_method || t('未设置')) : t('未设置'));
    // R30：例外此前只能看不能处理（resolved 三列全仓库无写入点），于是"未解决例外"
    // 永远等于全部例外。这里给出勾选 + 处理结论的写入口；处理说明按 UX 公约以选择
    // 为主，只有"其他"才要求补充文字。
    var resolved = (_card.quality_events || []).filter(function (e) { return !!e.resolved; });
    var eventRows = events.map(function (e) {
      return '<li style="font-size:calc(11px*var(--font-scale));color:var(--warning,var(--color-legacy-d97706))">' +
        '<label style="display:flex;gap:6px;align-items:flex-start;cursor:pointer">' +
        '<input type="checkbox" data-ba-qe-id="' + escapeHtml(String(e.id)) + '"' + (_busy ? ' disabled' : '') + '>' +
        '<span>' + escapeHtml(t('[{sev}] {msg}', { sev: e.severity, msg: e.message || e.event_type })) + '</span>' +
        '</label></li>';
    }).join('');
    var eventsHtml = eventRows
      ? '<ul style="margin:6px 0 0;padding-left:18px;list-style:none">' + eventRows + '</ul>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px">' +
        '<select class="gw-input" id="baResolveReason" style="width:260px"' + (_busy ? ' disabled' : '') + '>' +
        '<option value="' + escapeHtml(t('已复核原始数据，判定为可接受偏差')) + '">' + escapeHtml(t('已复核原始数据，判定为可接受偏差')) + '</option>' +
        '<option value="' + escapeHtml(t('已重新采集并覆盖异常数据')) + '">' + escapeHtml(t('已重新采集并覆盖异常数据')) + '</option>' +
        '<option value="' + escapeHtml(t('已按偏差处理流程闭环')) + '">' + escapeHtml(t('已按偏差处理流程闭环')) + '</option>' +
        '<option value="__other__">' + escapeHtml(t('其他（请补充说明）')) + '</option>' +
        '</select>' +
        '<input class="gw-input" id="baResolveNote" placeholder="' + escapeHtml(t('选择"其他"时填写处理说明')) + '" style="width:260px"' + (_busy ? ' disabled' : '') + '>' +
        '<button class="gw-btn gw-btn-primary" ' + gwAction('ba.resolveQualityEvents') + (_busy ? ' disabled' : '') + '>' + escapeHtml(t('标记已处理')) + '</button>' +
        '</div>'
      : '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('暂无未解决质量例外。')) + '</div>';
    var resolvedHtml = resolved.length
      ? '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
        escapeHtml(t('已处理 {n} 条质量例外。', { n: resolved.length })) + '</div>'
      : '';
    return _sectionHtml(t('质量与例外'), body + eventsHtml + resolvedHtml);
  }

  // ── §6 来源与审计证据 ───────────────────────────────────────────────────
  function _provenanceSectionHtml() {
    var b = _card.batch;
    return _sectionHtml(t('来源与审计证据'),
      _row(t('来源系统'), b.source_system) +
      _row(t('来源记录ID'), b.source_record_id) +
      _row(t('创建时间'), b.created_at) +
      _row(t('最近更新'), b.updated_at) +
      _row(t('锁定时间'), b.locked_at) +
      _row(t('锁定人'), b.locked_by));
  }

  // ── 预检与确认 ───────────────────────────────────────────────────────────
  function _preflightAndConfirmHtml() {
    var pf = _preflight;
    var locked = !!_card.batch.locked_at;
    if (locked) {
      return _sectionHtml(t('确认状态'),
        '<div style="color:var(--success,var(--color-legacy-16a34a));font-size:calc(12px*var(--font-scale))">' +
        escapeHtml(t('该生产批次已确认并锁定，面板保持只读。')) + '</div>');
    }
    var missingHtml = '';
    if (pf && Array.isArray(pf.missing) && pf.missing.length) {
      missingHtml = '<ul style="margin:8px 0;padding-left:18px">' + pf.missing.map(function (m) {
        return '<li style="font-size:calc(12px*var(--font-scale));color:var(--danger,var(--color-legacy-dc2626));margin-bottom:4px">' +
          escapeHtml(m.reason) + '<span style="color:var(--text-muted)"> — ' + escapeHtml(m.action) + '</span></li>';
      }).join('') + '</ul>';
    } else if (pf && pf.ok) {
      missingHtml = '<div style="color:var(--success,var(--color-legacy-16a34a));font-size:calc(12px*var(--font-scale));margin-bottom:8px">' +
        escapeHtml(t('必要事实已齐全，可以确认该生产批次。')) + '</div>';
    } else {
      missingHtml = '<div style="color:var(--text-muted);font-size:calc(12px*var(--font-scale));margin-bottom:8px">' +
        escapeHtml(t('尚未读取到确认前检查结果。')) + '</div>';
    }
    var refreshBtn = '<button class="gw-btn" ' + gwAction('ba.runPreflight') + (_busy ? ' disabled' : '') + '>' + escapeHtml(t('重新检查')) + '</button>';
    var canConfirm = isAdminRole() && pf && pf.ok && !_busy;
    var confirmBtn = isAdminRole()
      ? '<button class="gw-btn gw-btn-primary" ' + gwAction('ba.confirm') + (canConfirm ? '' : ' disabled') + ' title="' +
        escapeHtml(canConfirm ? t('确认生产批次为高危操作，需再次输入密码') : t('必要事实不齐全或无管理员权限时不允许确认')) + '">' +
        escapeHtml(t('确认生产批次')) + '</button>'
      : '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('确认生产批次需要管理员权限，请联系管理员处理。')) + '</span>';
    return _sectionHtml(t('确认前必要事实检查'), missingHtml + '<div style="display:flex;gap:8px;align-items:center">' + refreshBtn + confirmBtn + '</div>');
  }

  // ── 绘制 ─────────────────────────────────────────────────────────────────
  function _paint() {
    if (!_container || !_card) return;
    _container.innerHTML = '<div class="data-panel" style="padding:12px 14px">' +
      _identitySectionHtml() +
      _materialsSectionHtml() +
      _windowsSectionHtml() +
      _labProductSectionHtml() +
      _qualitySectionHtml() +
      _provenanceSectionHtml() +
      _preflightAndConfirmHtml() +
      '</div>';
  }

  // ── 动作 ─────────────────────────────────────────────────────────────────
  gwRegisterActions({
    'ba.selectWindow': function (windowId) {
      _selectedWindowId = windowId;
      _paint();
    },

    'ba.runPreflight': function () {
      _withLock(async function () {
        var pfRes = null;
        try { pfRes = await window.api.batchAssembly.preflightConfirm(_batchId); } catch (e) { pfRes = null; }
        if (!pfRes || !pfRes.ok) { showToast(gwApiErr(pfRes, t('确认前检查失败')), 'error'); return; }
        _preflight = pfRes.data;
        _paint();
      });
    },

    'ba.addMaterial': function () {
      _withLock(async function () {
        if (!isAdminRole()) return;
        var idInput = document.getElementById('baAddLotId');
        var relSelect = document.getElementById('baAddLotRelation');
        var lotId = idInput ? String(idInput.value || '').trim() : '';
        if (!lotId) { showToast(t('请输入已知原料批ID'), 'error'); return; }
        var token = await _requestToken();
        if (!token) return;
        var r = null;
        try {
          r = await window.api.batchAssembly.updateDraft({
            batchId: _batchId,
            expectedUpdatedAt: _card.batch.updated_at,
            patch: { addMaterialLots: [{ materialLotId: lotId, relationType: relSelect ? relSelect.value : 'INPUT' }] },
          }, token);
        } catch (e) { r = null; }
        if (!_handleDraftResult(r, t('关联原料批失败'))) return;
        if (typeof window.GwPipelineShell === 'object' && typeof window.GwPipelineShell.notifyMutation === 'function') window.GwPipelineShell.notifyMutation();
        await _reload();
      });
    },

    'ba.removeMaterial': function (lotId) {
      _withLock(async function () {
        if (!isAdminRole()) return;
        var token = await _requestToken();
        if (!token) return;
        var r = null;
        try {
          r = await window.api.batchAssembly.updateDraft({
            batchId: _batchId,
            expectedUpdatedAt: _card.batch.updated_at,
            patch: { removeMaterialLotIds: [lotId] },
          }, token);
        } catch (e) { r = null; }
        if (!_handleDraftResult(r, t('移除原料批失败'))) return;
        if (typeof window.GwPipelineShell === 'object' && typeof window.GwPipelineShell.notifyMutation === 'function') window.GwPipelineShell.notifyMutation();
        await _reload();
      });
    },

    'ba.submitConfidence': function () {
      _withLock(async function () {
        if (!isAdminRole()) return;
        var selected = (_card.process_windows || []).filter(function (w) { return w.id === _selectedWindowId; })[0];
        if (!selected) { showToast(t('请先选择一个过程时间窗'), 'error'); return; }
        var input = document.getElementById('baConfidenceInput');
        var v = input ? parseFloat(input.value) : NaN;
        if (!isFinite(v) || v < 0 || v > 1) { showToast(t('置信度必须是 0 到 1 之间的数值'), 'error'); return; }
        var method = selected.alignment_method || t('人工修正');
        var token = await _requestToken();
        if (!token) return;
        var r = null;
        try {
          r = await window.api.batchAssembly.updateDraft({
            batchId: _batchId,
            expectedUpdatedAt: _card.batch.updated_at,
            patch: { processWindowId: selected.id, confidence: v, alignmentMethod: method },
          }, token);
        } catch (e) { r = null; }
        if (!_handleDraftResult(r, t('更新置信度失败'))) return;
        if (typeof window.GwPipelineShell === 'object' && typeof window.GwPipelineShell.notifyMutation === 'function') window.GwPipelineShell.notifyMutation();
        await _reload();
      });
    },

    'ba.bindLab': function () {
      _withLock(async function () {
        if (!isAdminRole()) return;
        var input = document.getElementById('baBindLabIds');
        var raw = input ? String(input.value || '') : '';
        var ids = raw.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        if (!ids.length) { showToast(t('请输入至少一个化验血缘记录ID'), 'error'); return; }
        var token = await _requestToken();
        if (!token) return;
        var r = null;
        try {
          r = await window.api.batchAssembly.updateDraft({
            batchId: _batchId,
            expectedUpdatedAt: _card.batch.updated_at,
            patch: { labLineageIds: ids },
          }, token);
        } catch (e) { r = null; }
        if (!_handleDraftResult(r, t('绑定化验血缘失败'))) return;
        if (typeof window.GwPipelineShell === 'object' && typeof window.GwPipelineShell.notifyMutation === 'function') window.GwPipelineShell.notifyMutation();
        await _reload();
      });
    },

    'ba.bindProduct': function () {
      _withLock(async function () {
        if (!isAdminRole()) return;
        var input = document.getElementById('baBindProductId');
        var pid = input ? String(input.value || '').trim() : '';
        if (!pid) { showToast(t('请输入已知产品批次ID'), 'error'); return; }
        var token = await _requestToken();
        if (!token) return;
        var r = null;
        try {
          r = await window.api.batchAssembly.updateDraft({
            batchId: _batchId,
            expectedUpdatedAt: _card.batch.updated_at,
            patch: { productBatchId: pid },
          }, token);
        } catch (e) { r = null; }
        if (!_handleDraftResult(r, t('关联产品批失败'))) return;
        if (typeof window.GwPipelineShell === 'object' && typeof window.GwPipelineShell.notifyMutation === 'function') window.GwPipelineShell.notifyMutation();
        await _reload();
      });
    },

    // R30：质量例外处理。与本页其余写操作同一鉴权口径（管理员 + graph.edit 令牌），
    // 服务端另有"例外必须已绑定到本批次"和"处理时刻不得早于例外产生时刻"两道校验。
    'ba.resolveQualityEvents': function () {
      _withLock(async function () {
        if (!isAdminRole()) return;
        var boxes = _container ? _container.querySelectorAll('input[data-ba-qe-id]') : [];
        var ids = [];
        for (var i = 0; i < boxes.length; i++) {
          if (boxes[i].checked) ids.push(String(boxes[i].getAttribute('data-ba-qe-id')));
        }
        if (!ids.length) { showToast(t('请先勾选要处理的质量例外'), 'error'); return; }
        var reasonEl = document.getElementById('baResolveReason');
        var reason = reasonEl ? String(reasonEl.value || '') : '';
        var noteEl = document.getElementById('baResolveNote');
        var note = noteEl ? String(noteEl.value || '').trim() : '';
        if (reason === '__other__') {
          if (!note) { showToast(t('选择"其他"时必须填写处理说明'), 'error'); return; }
          reason = note;
        } else if (note) {
          reason = reason + '：' + note;
        }
        if (!reason) { showToast(t('请选择处理结论'), 'error'); return; }
        var token = await _requestToken();
        if (!token) return;
        var r = null;
        try {
          r = await window.api.batchLineage.resolveQualityEvents(_batchId, ids, reason, token);
        } catch (e) { r = null; }
        if (!r || !r.ok) { showToast(gwApiErr(r, t('处理质量例外失败')), 'error'); return; }
        showToast(t('已处理 {n} 条质量例外。', { n: r.data.resolved }), 'success');
        if (typeof window.GwPipelineShell === 'object' && typeof window.GwPipelineShell.notifyMutation === 'function') window.GwPipelineShell.notifyMutation();
        await _reload();
      });
    },

    'ba.confirm': function () {
      _withLock(async function () {
        if (!isAdminRole()) return;
        if (!_preflight || !_preflight.ok) { showToast(t('确认前必要事实不齐全，请先解决阻断项'), 'error'); return; }
        var selected = (_card.process_windows || []).filter(function (w) { return w.id === _selectedWindowId; })[0];
        if (!selected) { showToast(t('请先选择一个过程时间窗'), 'error'); return; }
        var materialLotIds = (_card.materials || []).map(function (m) { return m.id; });
        var labLineageIds = (_card.lab_evidence || []).map(function (l) { return l.id; });
        var productBatchId = (_card.product_batches || [])[0] ? (_card.product_batches || [])[0].id : null;
        var token = await _requestToken();
        if (!token) return;
        var r = null;
        try {
          r = await window.api.batchAssembly.confirm({
            batchId: _batchId,
            processWindowId: selected.id,
            materialLotIds: materialLotIds,
            labLineageIds: labLineageIds,
            productBatchId: productBatchId,
            confidence: selected.confidence,
          }, token);
        } catch (e) { r = null; }
        if (!r || !r.ok) {
          if (r && r.errorCode === 'BATCH_CONFIRM_BLOCKED' && Array.isArray(r.missing)) {
            _preflight = { batchId: _batchId, ok: false, missing: r.missing };
            showToast(t('确认前必要事实不齐全，已按最新检查结果展示阻断项'), 'error');
            _paint();
            return;
          }
          showToast(gwApiErr(r, t('确认生产批次失败')), 'error');
          return;
        }
        showToast(t('生产批次已确认并锁定'), 'success');
        if (typeof window.GwPipelineShell === 'object' && typeof window.GwPipelineShell.notifyMutation === 'function') window.GwPipelineShell.notifyMutation();
        await _reload();
      });
    },
  });

  // updateDraft 统一结果处理：STALE 冲突只提示刷新，不静默重试/覆盖；其余失败照常提示。
  function _handleDraftResult(r, fallback) {
    if (r && r.ok) return true;
    if (r && r.errorCode === 'BATCH_ASSEMBLY_STALE') {
      showToast(t('该草稿已被他人修改，请刷新后重试'), 'error');
      _reload();
      return false;
    }
    showToast(gwApiErr(r, fallback), 'error');
    return false;
  }

  window.GwBatchAssembly = {
    render: render,
    isEmbedded: isEmbedded,
  };
})();
