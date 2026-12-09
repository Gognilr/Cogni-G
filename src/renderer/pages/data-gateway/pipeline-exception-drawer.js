// ============================================================
// V6.1 P3：导入流水线例外抽屉（GwExceptionDrawer）
//
// 只读依赖（务必先读）：
//  · docs/V6.1/PLAN-导入流水线与生产批次闭环.md 4.3 小节；
//  · src/renderer/pages/data-gateway/pipeline-shell.js（本模块挂在它留的例外容器位上）。
//
// 设计边界：
//  · 四类例外原地处理，不整页跳转、不切页签：未映射位号、质量异常、稳态候选、对齐歧义；
//  · 抽屉壳复用 ui-components.js 的 gwDrawer()，它已提供 Esc 关闭、focus-trap、
//    关闭后焦点回到触发元素，本模块不重复实现这三件事；
//  · 关闭后必须恢复「原导入回执 + 原展开步骤 + 原滚动位置」三要素：前两者由
//    GwPipelineShell 持有（本模块打开前快照、关闭后校验并纠正），滚动位置由本模块记录；
//  · 抽屉内一律复用 page-data-gateway.js 既有工具函数，不新写后端、不新增 IPC；
//  · 处理完成后调用 GwPipelineShell.notifyMutation()，让状态从数据库重新聚合，
//    禁止本模块自行增减前端计数冒充进度。
// ============================================================

(function () {
  'use strict';

  var KINDS = ['UNMAPPED_TAG', 'QUALITY_EVENT', 'STEADY_CANDIDATE', 'ALIGNMENT_AMBIGUITY'];
  var MAPPING_KINDS = [
    'UNMAPPED_TAG', 'AMBIGUOUS_MATCH', 'UNIT_CONFLICT', 'PROCESS_CONFLICT',
    'UNBOUND_FIELD', 'TEMPLATE_DRIFT', 'DUPLICATE_CONFLICT',
  ];

  // 步骤 → 该步骤对应的例外类别。未列出的步骤（文件与来源、识别与模板）当前没有
  // 可原地处理的例外事实：来源声明须在导入时填写，模板识别不追溯改写既有回执。
  var STEP_TO_KIND = {
    mapping: 'UNMAPPED_TAG',
    quality: 'QUALITY_EVENT',
    steady_state: 'STEADY_CANDIDATE',
    batch_assembly: 'ALIGNMENT_AMBIGUITY',
  };

  function kindTitle(kind) {
    switch (kind) {
      case 'UNMAPPED_TAG': return t('未映射位号');
      case 'QUALITY_EVENT': return t('质量异常');
      case 'STEADY_CANDIDATE': return t('稳态候选窗');
      case 'ALIGNMENT_AMBIGUITY': return t('批次对齐歧义');
      default: return t('例外处理');
    }
  }

  function kindHint(kind) {
    switch (kind) {
      case 'UNMAPPED_TAG': return t('补全位号与字段的对应关系；原始行已暂存，补全后会自动重新入库。');
      case 'QUALITY_EVENT': return t('逐条核查未解决的质量事件；未解决事件会阻断该批次的确认。');
      case 'STEADY_CANDIDATE': return t('确认或驳回稳态候选窗；只有确认过的窗口才会进入批次组装。');
      case 'ALIGNMENT_AMBIGUITY': return t('对齐建议只读，歧义须人工判断；系统不会替你生成或猜测生产批次。');
      default: return '';
    }
  }

  // ── 打开前的上下文快照：关闭后据此还原 ───────────────────────────────────
  var _snapshot = null;
  var _handle = null;
  var _mappingBatchId = null;
  var _mappingItems = [];
  var _mappingImpacts = Object.create(null);
  var _mappingBusy = false;

  function _scroller() {
    // 数据接入页的滚动容器；取不到时回落到文档滚动元素，保证快照/还原始终有对象。
    return document.getElementById('dgTabContent') || document.scrollingElement || document.documentElement;
  }

  function _takeSnapshot() {
    var shell = window.GwPipelineShell;
    var el = _scroller();
    return {
      batchId: (shell && typeof shell.currentBatchId === 'function') ? shell.currentBatchId() : null,
      step: (shell && typeof shell.currentStep === 'function') ? shell.currentStep() : null,
      scrollTop: el ? el.scrollTop : 0,
      scroller: el,
    };
  }

  // 关闭后还原三要素。顺序重要：先把回执/步骤恢复成打开前的样子（抽屉内的操作
  // 可能触发过 notifyMutation 自动推进），重绘完成后再还原滚动位置，否则新 DOM
  // 高度还没就位，scrollTop 会被浏览器截断成 0。
  async function _restore() {
    var snap = _snapshot;
    _snapshot = null;
    _handle = null;
    if (!snap) return;
    var shell = window.GwPipelineShell;
    if (shell && typeof shell.restoreContext === 'function') {
      await shell.restoreContext(snap.batchId, snap.step);
    }
    var el = snap.scroller;
    if (el && typeof snap.scrollTop === 'number') {
      // 双 rAF：等本轮重绘与随后的异步面板挂载都落地后再回位。
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { el.scrollTop = snap.scrollTop; });
      });
    }
  }

  function isOpen() { return !!_handle; }

  function close() {
    if (_handle && typeof _handle.close === 'function') _handle.close();
  }

  /**
   * 打开例外抽屉。
   * @param {string} kind KINDS 之一
   * @param {{batchId?:number}} ctx 可选上下文；缺省时沿用 GwPipelineShell 当前回执
   */
  function open(kind, ctx) {
    if (KINDS.indexOf(kind) === -1) return;
    if (_handle) return; // 已打开时不重复叠加抽屉
    _snapshot = _takeSnapshot();
    var batchId = (ctx && ctx.batchId != null) ? ctx.batchId : _snapshot.batchId;

    _handle = gwDrawer({
      title: kindTitle(kind),
      subtitle: batchId != null ? t('文件导入回执 #{id}', { id: batchId }) : '',
      icon: 'alert',
      width: '640px',
      body: '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.6;margin-bottom:10px">' +
        escapeHtml(kindHint(kind)) + '</div>' +
        '<div id="psExcBody"></div>',
      onClose: function () { _restore(); },
    });

    _mountBody(kind, batchId);
  }

  // 抽屉正文：复用既有工具渲染函数，容器换成抽屉正文即可，行为与专家页签一致。
  // 这些函数内部已各自处理鉴权、请求中锁与错误提示，本模块不重复包一层。
  function _mountBody(kind, batchId) {
    var body = document.getElementById('psExcBody');
    if (!body) return;
    if (kind === 'UNMAPPED_TAG' && window.api && window.api.mappingException) {
      _mountMappingQueue(body, batchId);
      return;
    }
    if (kind === 'UNMAPPED_TAG' && typeof _dgRenderMappingTab === 'function') {
      _dgRenderMappingTab(body);
      return;
    }
    if (kind === 'QUALITY_EVENT' && typeof _dgRenderQualityTab === 'function') {
      _dgRenderQualityTab(body);
      return;
    }
    if (kind === 'STEADY_CANDIDATE' && typeof _dgRenderSteadyTab === 'function') {
      if (batchId != null) window._dgSteadyBatchId = batchId;
      _dgRenderSteadyTab(body);
      return;
    }
    if (kind === 'ALIGNMENT_AMBIGUITY' && typeof _dgPipelineAlignmentPanelHtml === 'function') {
      body.innerHTML = _dgPipelineAlignmentPanelHtml();
      return;
    }
    body.innerHTML = gwEmpty({
      icon: 'alert',
      title: t('该例外暂无可用的处理工具'),
      desc: t('请改用高级数据工具处理，或联系管理员确认该功能是否已启用。'),
    });
  }

  function _mappingTypeLabel(type) {
    var labels = {
      UNMAPPED_TAG: t('未找到映射'),
      AMBIGUOUS_MATCH: t('存在多个候选'),
      UNIT_CONFLICT: t('单位冲突'),
      PROCESS_CONFLICT: t('工艺冲突'),
      UNBOUND_FIELD: t('字段未绑定图谱'),
      TEMPLATE_DRIFT: t('模板发生漂移'),
      DUPLICATE_CONFLICT: t('重复或异值冲突'),
    };
    return labels[type] || type;
  }

  function _mappingStatusLabel(status) {
    var labels = {
      OPEN: t('待处理'),
      ASSIGNED: t('处理中'),
      PENDING_APPROVAL: t('待管理员审批'),
      RESOLVED: t('已解决'),
      REJECTED: t('已驳回'),
    };
    return labels[status] || status;
  }

  function _isAdmin() {
    return typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role === 'admin';
  }

  async function _mappingToken() {
    try {
      return await requestCapabilityToken(
        'historian.import',
        t('指派、审批或关闭映射例外会写入治理事实，请再次输入密码'),
      );
    } catch (e) {
      return null;
    }
  }

  var _materializeError = '';
  var _drafts = Object.create(null);   // Q-127：重画前保存的输入（变更摘要、审批理由、各条处理意见）

  function _captureDrafts() {
    var els = document.querySelectorAll('#psExcBody [id^="psExc"]');
    for (var i = 0; i < els.length; i += 1) {
      if (els[i].tagName === 'TEXTAREA' || els[i].tagName === 'INPUT') _drafts[els[i].id] = els[i].value;
    }
  }

  function _restoreDrafts() {
    Object.keys(_drafts).forEach(function (id) {
      var el = document.getElementById(id);
      if (el && !el.value) el.value = _drafts[id];
    });
  }

  async function _mountMappingQueue(body, batchId) {
    _drafts = Object.create(null);
    _mappingBatchId = batchId == null ? null : parseInt(String(batchId), 10);
    body.innerHTML = '<div class="loading"><div class="spinner"></div><p>' +
      escapeHtml(t('正在读取映射例外队列…')) + '</p></div>';
    if (_mappingBatchId && isFinite(_mappingBatchId)) {
      try {
        var mr = await window.api.mappingException.materializeReceipt({ import_batch_id: _mappingBatchId });
        // Q-127：落表失败不能被吞掉，否则随后列表为空会显示成「当前没有未解决的映射例外」
        _materializeError = mr && mr.ok === false ? gwApiErr(mr, t('整理本回执的映射例外失败')) : '';
      } catch (e) { _materializeError = String((e && e.message) || e) || t('整理本回执的映射例外失败'); }
    }
    await _reloadMappingQueue();
  }

  async function _reloadMappingQueue() {
    if (_mappingBusy) return;
    _mappingBusy = true;
    var r = null;
    try {
      r = await window.api.mappingException.list({
        import_batch_id: _mappingBatchId || undefined,
        unresolved_only: true,
        limit: 200,
      });
    } catch (e) { r = null; }
    _mappingBusy = false;
    _mappingItems = r && r.ok && Array.isArray(r.data) ? r.data : [];
    _paintMappingQueue(r);
  }

  function _candidateHtml(item, candidate, index) {
    var conflicts = Array.isArray(candidate.conflict_reasons) ? candidate.conflict_reasons : [];
    var disabled = conflicts.length > 0 || item.status === 'PENDING_APPROVAL';
    return '<div class="data-panel" style="margin-top:6px;padding:8px 10px">' +
      '<div style="font-weight:600">' + escapeHtml(candidate.field_name || t('未命名字段')) + '</div>' +
      '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' +
      escapeHtml([candidate.field_unit, candidate.field_process_code].filter(Boolean).join(' · ') || t('单位和工艺信息缺失')) +
      '</div><div style="margin-top:4px;font-size:calc(11px*var(--font-scale))">' +
      escapeHtml(candidate.recommended_reason || '') + '</div>' +
      (conflicts.length ? '<div style="margin-top:4px;color:var(--danger);font-size:calc(11px*var(--font-scale))">' +
        escapeHtml(conflicts.join('；')) + '</div>' : '') +
      (!disabled ? '<button class="gw-btn gw-btn-sm" style="margin-top:6px" ' +
        gwAction('ps.excProposeCandidate', item.exception_id, String(index)) + '>' +
        escapeHtml(t('选择此候选并提交审批')) + '</button>' : '') +
      '</div>';
  }

  function _mappingItemHtml(item) {
    var candidates = Array.isArray(item.candidates) ? item.candidates : [];
    var assignee = item.assigned_to_name
      ? t('负责人：{name}', { name: item.assigned_to_name })
      : t('尚未指派负责人');
    var noteId = 'psExcNote-' + item.exception_id;
    var governance = '';
    if (item.status === 'PENDING_APPROVAL' && _isAdmin()) {
      var impact = _mappingImpacts[item.exception_id];
      governance = '<div class="data-panel" style="margin-top:8px;padding:8px 10px">' +
        (impact ? '<div>' + escapeHtml(t('影响预览：变更 {tags} 个位号，涉及 {receipts} 个历史回执', {
          tags: impact.impact_scope.changed_raw_tags.length,
          receipts: impact.impact_scope.affected_receipt_ids.length,
        })) + '</div>' : '') +
        '<input class="gw-input" id="psExcSummary-' + escapeHtml(item.exception_id) +
        '" maxlength="1000" placeholder="' + escapeHtml(t('变更摘要')) + '" style="margin-top:6px">' +
        '<textarea class="form-textarea" id="psExcReason-' + escapeHtml(item.exception_id) +
        '" maxlength="2000" placeholder="' + escapeHtml(t('审批理由')) + '" style="margin-top:6px"></textarea>' +
        '<div style="margin-top:6px"><button class="gw-btn gw-btn-sm" ' +
        gwAction('ps.excPreviewRule', item.exception_id) + '>' + escapeHtml(t('预览发布影响')) + '</button>' +
        (impact ? '<button class="gw-btn gw-btn-sm primary" style="margin-left:6px" ' +
          gwAction('ps.excApproveRule', item.exception_id) + '>' + escapeHtml(t('审批并发布新映射版本')) + '</button>' : '') +
        '</div></div>';
    }
    var adminActions = _isAdmin() && item.status !== 'RESOLVED' && item.status !== 'REJECTED'
      ? '<div style="margin-top:8px"><button class="gw-btn gw-btn-sm" ' +
        gwAction('ps.excClaim', item.exception_id) + '>' + escapeHtml(t('由我负责')) + '</button>' +
        '<button class="gw-btn gw-btn-sm" style="margin-left:6px" ' +
        gwAction('ps.excFinish', item.exception_id, 'REJECTED') + '>' + escapeHtml(t('驳回并关闭')) + '</button>' +
        '</div>'
      : '';
    return '<div class="gw-card" style="margin-bottom:10px;padding:12px">' +
      '<div style="display:flex;justify-content:space-between;gap:10px">' +
      '<div><strong>' + escapeHtml(_mappingTypeLabel(item.exception_type)) + '</strong>' +
      '<span class="badge" style="margin-left:6px">' + escapeHtml(_mappingStatusLabel(item.status)) + '</span></div>' +
      '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
      escapeHtml(item.source_kind === 'DCS' ? t('DCS 历史数据') : item.source_kind === 'LIMS' ? t('化验数据') : item.source_kind === 'BACKFILL' ? t('历史回补') : t('其他来源')) + '</span></div>' +
      '<div style="margin-top:6px">' + escapeHtml(t('来源项目：{tag}', { tag: item.raw_tag })) + '</div>' +
      '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' +
      escapeHtml(assignee) + '</div>' +
      (candidates.length ? '<div style="margin-top:8px">' + candidates.map(function (candidate, index) {
        return _candidateHtml(item, candidate, index);
      }).join('') + '</div>' : '<div class="empty-hint" style="margin-top:8px">' +
        escapeHtml(t('暂无可安全选择的候选，请由管理员补全字段、单位或图谱绑定。')) + '</div>') +
      '<textarea class="form-textarea" id="' + escapeHtml(noteId) + '" maxlength="2000" ' +
      'placeholder="' + escapeHtml(t('填写处理意见')) + '" style="margin-top:8px"></textarea>' +
      adminActions + governance +
      '</div>';
  }

  function _paintMappingQueue(result) {
    var body = document.getElementById('psExcBody');
    if (!body) return;
    _captureDrafts();
    if (!result || !result.ok) {
      body.innerHTML = gwEmpty({
        icon: 'alert',
        title: t('读取映射例外失败'),
        desc: t('请刷新后重试；队列状态不会只保存在当前页面。'),
      });
      return;
    }
    if (!_mappingItems.length && _materializeError) {
      body.innerHTML = gwEmpty({ icon: 'alert', title: t('整理本回执的映射例外失败'), desc: _materializeError + '；' + t('列表为空不代表没有例外，请关闭后重新打开重试。') });
      return;
    }
    if (!_mappingItems.length) {
      body.innerHTML = gwEmpty({
        icon: 'check',
        title: t('当前没有未解决的映射例外'),
        desc: t('已解决和已驳回记录仍保留在数据库与审计中。'),
      });
      return;
    }
    body.innerHTML = '<div style="margin-bottom:8px;color:var(--text-secondary)">' +
      escapeHtml(t('共 {n} 项未解决例外；人工选择只形成待审批规则，管理员发布后才会用于后续文件。', {
        n: _mappingItems.length,
      })) + '</div>' + _mappingItems.map(_mappingItemHtml).join('');
    _restoreDrafts();
  }

  function _mappingItem(exceptionId) {
    return _mappingItems.find(function (item) { return item.exception_id === exceptionId; }) || null;
  }

  function _noteValue(exceptionId) {
    var el = document.getElementById('psExcNote-' + exceptionId);
    return el ? String(el.value || '').trim() : '';
  }

  async function _proposeCandidate(exceptionId, indexValue) {
    var item = _mappingItem(exceptionId);
    var index = parseInt(String(indexValue), 10);
    var candidate = item && isFinite(index) && item.candidates ? item.candidates[index] : null;
    var note = _noteValue(exceptionId);
    if (!item || !candidate || !note) {
      showToast(t('请选择候选并填写处理意见'), 'error');
      return;
    }
    var r = await window.api.mappingException.proposeRule({
      exception_id: item.exception_id,
      expected_row_revision: item.row_revision,
      field_code: candidate.field_code,
      scale_factor: 1,
      offset_value: 0,
      source_unit: item.source_unit,
      target_unit: candidate.field_unit,
      resolution_note: note,
    });
    if (!r || !r.ok) showToast(gwApiErr(r, t('提交待审批规则失败')), 'error');
    else showToast(t('已提交管理员审批；规则尚未生效。'), 'success');
    await _reloadMappingQueue();
  }

  async function _claim(exceptionId) {
    var item = _mappingItem(exceptionId);
    if (!item || !_isAdmin()) return;
    var token = await _mappingToken();
    if (!token) return;
    var userId = parseInt(String(currentUserInfo && currentUserInfo.id), 10);
    var userName = String((currentUserInfo && (currentUserInfo.display_name || currentUserInfo.username)) || '').trim();
    if (!isFinite(userId) || userId <= 0 || !userName) {
      showToast(t('当前管理员身份信息不完整，无法认领'), 'error');
      return;
    }
    var r = await window.api.mappingException.assign({
      exception_id: item.exception_id,
      expected_row_revision: item.row_revision,
      assigned_to_user_id: userId,
      assigned_to_name: userName,
      note: t('管理员主动认领'),
    }, token);
    if (!r || !r.ok) showToast(gwApiErr(r, t('认领例外失败')), 'error');
    await _reloadMappingQueue();
  }

  async function _previewRule(exceptionId) {
    var item = _mappingItem(exceptionId);
    if (!item || !_isAdmin()) return;
    var detail = await window.api.mappingException.get({ exception_id: item.exception_id });
    if (!detail || !detail.ok || !detail.data) {
      showToast(gwApiErr(detail, t('读取映射例外失败')), 'error');
      return;
    }
    item = detail.data;
    _mappingItems = _mappingItems.map(function (current) {
      return current.exception_id === item.exception_id ? item : current;
    });
    var r = await window.api.mappingException.previewRuleImpact({
      exception_id: item.exception_id,
      expected_row_revision: item.row_revision,
    });
    if (!r || !r.ok) showToast(gwApiErr(r, t('预览发布影响失败')), 'error');
    else _mappingImpacts[exceptionId] = r.data;
    _paintMappingQueue({ ok: true });
  }

  async function _approveRule(exceptionId) {
    var item = _mappingItem(exceptionId);
    var impact = _mappingImpacts[exceptionId];
    if (!item || !impact || !_isAdmin()) return;
    var summaryEl = document.getElementById('psExcSummary-' + exceptionId);
    var reasonEl = document.getElementById('psExcReason-' + exceptionId);
    var summary = summaryEl ? String(summaryEl.value || '').trim() : '';
    var reason = reasonEl ? String(reasonEl.value || '').trim() : '';
    if (!summary || !reason) {
      showToast(t('请填写变更摘要和审批理由'), 'error');
      return;
    }
    var token = await _mappingToken();
    if (!token) return;
    var r = await window.api.mappingException.approveRule({
      exception_id: item.exception_id,
      expected_row_revision: item.row_revision,
      idempotency_key: ['mapexc', item.exception_id, item.row_revision].join('-'),
      expected_mapping_revision: impact.impact_scope.base_mapping_revision,
      expected_impact_scope_sha256: impact.impact_scope_sha256,
      change_summary: summary,
      approval_reason: reason,
    }, token);
    if (!r || !r.ok) showToast(gwApiErr(r, t('审批映射规则失败')), 'error');
    else {
      showToast(t('新映射版本已发布，历史回执的补齐与重算已自动安排。'), 'success');
      delete _mappingImpacts[exceptionId];
      if (window.GwPipelineShell) await window.GwPipelineShell.notifyMutation();
    }
    await _reloadMappingQueue();
  }

  async function _finish(exceptionId, outcome) {
    var item = _mappingItem(exceptionId);
    var note = _noteValue(exceptionId);
    if (!item || !_isAdmin() || !note) {
      showToast(t('请填写处理意见'), 'error');
      return;
    }
    var token = await _mappingToken();
    if (!token) return;
    var r = await window.api.mappingException.finish({
      exception_id: item.exception_id,
      expected_row_revision: item.row_revision,
      resolution_note: note,
      outcome: outcome,
    }, token);
    if (!r || !r.ok) showToast(gwApiErr(r, t('关闭映射例外失败')), 'error');
    else if (window.GwPipelineShell) await window.GwPipelineShell.notifyMutation();
    await _reloadMappingQueue();
  }

  // 供 DCS/LIMS 预览面板提交持久化例外；调用方只传服务端 DTO，
  // 本模块不在前端创建“已处理”状态。协调者在对应预览入口接线。
  async function submitMappingException(input) {
    if (!window.api || !window.api.mappingException) return null;
    var r = await window.api.mappingException.submit(input);
    if (r && r.ok && _handle) await _reloadMappingQueue();
    return r;
  }

  // ── 步骤面板上的例外入口 ────────────────────────────────────────────────
  // 只有该步骤确实存在阻断/待确认事实时才显示入口；数量一律来自 pipeline:getState，
  // 不做本地推导。无例外时返回空串，由 gwEmpty/摘要句负责空状态。
  function slotHtml(step, stepState) {
    var kind = STEP_TO_KIND[step];
    if (!kind || !stepState) return '';
    var blocked = Number(stepState.blockedCount);
    var pending = Number(stepState.pendingCount);
    if (!isFinite(blocked) || blocked < 0) blocked = 0;
    if (!isFinite(pending) || pending < 0) pending = 0;
    var total = blocked + pending;
    if (total <= 0) return '';
    return '<div style="margin-top:8px">' +
      '<button class="gw-btn primary" ' + gwAction('ps.openException', kind) + '>' +
      escapeHtml(t('处理 {n} 项例外', { n: total })) + '</button>' +
      '<span style="margin-left:8px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
      escapeHtml(t('在此处直接处理，关闭后回到当前回执与当前步骤。')) + '</span>' +
    '</div>';
  }

  // Q-127：五个治理动作调用抛错时必须有提示并刷新列表，不能静默
  function _guarded(run) {
    return function () {
      var args = arguments;
      function fail(e) {
        showToast(gwApiErr(e, t('操作未完成，请稍后重试')), 'error');
        _mappingBusy = false;
        return _reloadMappingQueue();
      }
      try { return Promise.resolve(run.apply(null, args)).catch(fail); } catch (e) { return fail(e); }
    };
  }
  var _actExc = {
    propose: _guarded(_proposeCandidate), claim: _guarded(_claim), preview: _guarded(_previewRule),
    approve: _guarded(_approveRule), finish: _guarded(_finish),
  };

  gwRegisterActions({
    'ps.openException': function (kind) { open(kind, null); },
    'ps.excProposeCandidate': function (exceptionId, index) { _actExc.propose(exceptionId, index); },
    'ps.excClaim': function (exceptionId) { _actExc.claim(exceptionId); },
    'ps.excPreviewRule': function (exceptionId) { _actExc.preview(exceptionId); },
    'ps.excApproveRule': function (exceptionId) { _actExc.approve(exceptionId); },
    'ps.excFinish': function (exceptionId, outcome) { _actExc.finish(exceptionId, outcome); },
  });

  window.GwExceptionDrawer = {
    open: open,
    close: close,
    isOpen: isOpen,
    slotHtml: slotHtml,
    KINDS: KINDS,
    MAPPING_KINDS: MAPPING_KINDS,
    STEP_TO_KIND: STEP_TO_KIND,
    submitMappingException: submitMappingException,
  };
})();
