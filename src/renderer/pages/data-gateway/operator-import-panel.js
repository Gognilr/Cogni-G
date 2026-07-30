// ============================================================
// V6.1 P6：普通操作员三步导入面板（GwOperatorImport）
//
// 只读依赖（务必先读）：
//  · docs/V6.1/PLAN-导入流水线与生产批次闭环.md 4.5、5 节（裁定 23/27）；
//  · src/shared/types/automatic-mapping.ts（AutomaticMappingPlan 的真实字段名）；
//  · src/main/ipc/historian.ts（historian:previewFile 的 automaticMapping 入参 schema）；
//  · src/main/ipc/handover-templates.ts（handoverTemplate:previewFacts/commitFacts 的 zod 定义）；
//  · src/services/handover-batch-ingestion-service.ts / -types.ts（ControlledFactPreview 返回结构）。
//
// 设计边界（裁定 23/27，逐条落地）：
//  · 目标固定流程：选文件 → 看系统识别摘要 → 只处理少数例外 → 确认生成任务；
//  · 三类计数（自动处理/需确认/已阻断）一律取自服务端 plan.summary，本模块不自行计数；
//  · 禁止渲染字段内部编码、缩放/偏移换算系数、手工表头签名哈希、
//    来源档案内部编号、图节点内部编号、稳态算法参数、阶段开发代号；
//  · 候选（decisions[].candidates）只做只读展示（字段人语名称/单位/样例值/推荐原因），
//    不提供“采纳候选并写映射”的按钮——那会越权创建系统真相；
//  · 未映射/单位冲突/跨工艺/图谱未绑定统一只给“提交管理员处理”入口（本地标记，不写库、
//    不新增 IPC、不创建 field_dictionary/绑图）；
//  · 整体状态 BLOCKED（表头/布局等结构性问题）时禁止继续到确认步；
//  · 导入成功且仍有未映射位号时，跳转到既有 P3 例外抽屉（GwExceptionDrawer），
//    不重复发明处理未映射位号的 UI；
//  · 受控事实文件（模板 02/05/06）走 handoverTemplate.previewFacts/commitFacts，
//    入参逐字段对齐 FactPreviewSchema/FactCommitSchema（historian-templates.ts 头部 zod 定义）；
//  · 写操作（historian.importFile / handoverTemplate.commitFacts）一律先取 Capability Token，
//    且用进行中标志防止重复提交（“请求中锁”）。
//
// 用法：GwOperatorImport.render(container, opts)
//   opts.processCode?: string  可选：预置工艺（缺省取 window._dgProcess，仍为空则要求现选）。
// ============================================================

(function () {
  'use strict';

  // ── 模块内部状态 ─────────────────────────────────────────────────────────
  var _container = null;
  var _process = '';
  var _processOptions = null; // [{process_code, process_name}]
  var _cachedToken = null;

  var _filePath = null;
  var _fileName = '';
  var _mode = null;           // null | 'TIMESERIES' | 'FACTS' | 'UNSUPPORTED'
  var _classifying = false;
  var _classifyError = '';

  // TIMESERIES 分支
  var _tsPreview = null;      // historian.previewFile() 返回的 PreviewResult
  var _tsTimezone = 'Asia/Shanghai';
  var _tsUnitsConfirmed = false;
  var _tsImporting = false;
  var _tsReport = null;       // importFile() 成功后的 ImportReport

  // FACTS 分支
  var _factsSourceSystem = '现场人工整理';
  var _factsDeclaredAt = null;   // 本次 preview 时固定的 ISO 时间，commit 必须原样复用
  var _factsPreview = null;      // handoverTemplate.previewFacts() 返回
  var _factsCommitting = false;
  var _factsResult = null;       // commitFacts() 成功后的结果

  // 本地“提交管理员处理”标记：仅 UI 展示用，进程内不持久化，不写库
  var _escalated = Object.create(null);

  function isEmbedded() { return !!_container; }

  var FACT_SOURCE_OPTIONS = ['现场人工整理', 'MES导出', 'ERP导出', '化验室LIMS导出'];
  var FACT_TEMPLATE_IDS = { 'material-lots': 1, 'operation-cycles': 1, 'batch-links': 1 };

  // ── 入口 ─────────────────────────────────────────────────────────────────
  async function render(container, opts) {
    _container = container;
    if (!container) return;
    opts = opts || {};
    _process = opts.processCode || (typeof window !== 'undefined' && window._dgProcess) || '';
    _processOptions = null;
    _resetFile();
    container.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + escapeHtml(t('正在准备导入面板…')) + '</p></div>';
    await _ensureProcesses();
    _paint();
  }

  function _resetFile() {
    _filePath = null;
    _fileName = '';
    _mode = null;
    _classifying = false;
    _classifyError = '';
    _tsPreview = null;
    _tsTimezone = 'Asia/Shanghai';
    _tsUnitsConfirmed = false;
    _tsImporting = false;
    _tsReport = null;
    _factsSourceSystem = '现场人工整理';
    _factsDeclaredAt = null;
    _factsPreview = null;
    _factsCommitting = false;
    _factsResult = null;
    _escalated = Object.create(null);
  }

  async function _ensureProcesses() {
    if (_processOptions !== null) return;
    try {
      var r = await window.api.graph.listProcesses();
      _processOptions = (r && r.ok && r.data) ? r.data : [];
    } catch (e) { _processOptions = []; }
  }

  async function _requestToken(hint) {
    if (_cachedToken) return _cachedToken;
    var token = null;
    try { token = await requestCapabilityToken('historian.import', hint || t('本操作会写入生产数据库，请输入密码确认')); }
    catch (e) { /* 用户取消 */ }
    return token; // 不长期缓存：每次写操作前重新验证，避免离开面板后仍可静默复用
  }

  // ── 绘制 ─────────────────────────────────────────────────────────────────
  function _paint() {
    if (!_container) return;
    _container.innerHTML =
      _processGateHtml() +
      _step1Html() +
      (_mode ? _step2Html() : '') +
      (_canShowStep3() ? _step3Html() : '');
  }

  function _processLabel(code) {
    var list = _processOptions || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].process_code === code) return list[i].process_name || code;
    }
    return code;
  }

  function _processGateHtml() {
    var list = _processOptions || [];
    if (_process) {
      return '<div class="data-panel" style="padding:10px 14px;margin-bottom:10px;display:flex;align-items:center;gap:8px">' +
        '<span style="color:var(--text-muted);font-size:calc(12px*var(--font-scale))">' + escapeHtml(t('本次导入工艺范围')) + '</span>' +
        '<span class="gw-tag">' + escapeHtml(_processLabel(_process)) + '</span>' +
      '</div>';
    }
    if (!list.length) {
      return '<div class="data-panel" style="padding:10px 14px;margin-bottom:10px;color:var(--warning,var(--color-legacy-d97706))">' +
        escapeHtml(t('当前账号没有可用的工艺范围。请联系管理员分配工艺授权，或确认目标工艺已经配置。')) + '</div>';
    }
    var options = [{ value: '', label: t('请选择工艺') }].concat(list.map(function (p) {
      return { value: p.process_code, label: p.process_name || p.process_code };
    }));
    return '<div class="data-panel" style="padding:10px 14px;margin-bottom:10px">' +
      '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);margin-bottom:6px">' +
        escapeHtml(t('请先选择本次文件所属工艺，系统据此匹配来源与字段。')) + '</div>' +
      gwSelect({ id: 'opProcessSelect', value: _process, options: options, attrs: gwAction.on('change', 'op.setProcess') }) +
    '</div>';
  }

  // ── 步骤 1：选文件 ───────────────────────────────────────────────────────
  function _step1Html() {
    var disabled = !_process;
    var body = '<button class="gw-btn gw-btn-primary" ' + (disabled ? 'disabled' : '') + ' ' + gwAction('op.pickFile') + '>' +
      escapeHtml(t('选择文件')) + '</button>';
    if (_fileName) {
      body += ' <span class="mono" style="margin-left:8px;font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
        escapeHtml(_fileName) + '</span>';
    }
    if (_classifying) {
      body += '<div style="margin-top:8px;font-size:calc(12px*var(--font-scale));color:var(--text-muted)">' +
        escapeHtml(t('正在识别来源、模板与工艺…')) + '</div>';
    }
    if (_classifyError) {
      body += '<div style="margin-top:8px;font-size:calc(12px*var(--font-scale));color:var(--danger,var(--color-legacy-dc2626))">' +
        escapeHtml(_classifyError) + '</div>';
    }
    return _stepShellHtml(1, t('选择文件'), body);
  }

  function _stepShellHtml(idx, title, body) {
    return '<div class="data-panel" style="margin-bottom:10px;padding:12px 14px">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">' +
        '<span class="mono" style="display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:var(--accent,var(--color-legacy-2563eb));color:var(--bg-primary);font-size:calc(11px*var(--font-scale))">' + escapeHtml(String(idx)) + '</span>' +
        '<strong style="font-size:calc(13px*var(--font-scale))">' + escapeHtml(title) + '</strong>' +
      '</div>' + body + '</div>';
  }

  // ── 步骤 2：系统识别摘要 ─────────────────────────────────────────────────
  function _step2Html() {
    if (_mode === 'UNSUPPORTED') {
      return _stepShellHtml(2, t('系统处理摘要'), gwEmpty({
        icon: 'alert',
        title: t('该文件当前不在本面板支持范围内'),
        desc: t('请到高级数据工具中处理该文件，或联系管理员确认文件类型。'),
      }));
    }
    if (_mode === 'TIMESERIES') return _stepShellHtml(2, t('系统处理摘要'), _tsSummaryHtml());
    if (_mode === 'FACTS') return _stepShellHtml(2, t('系统处理摘要'), _factsSummaryHtml());
    return '';
  }

  function _countCardsHtml(auto, confirm, blocked) {
    function cell(n, label, color) {
      return '<div style="flex:1;min-width:100px;text-align:center;padding:8px;border:1px solid var(--border);border-radius:8px">' +
        '<div class="mono" style="font-size:calc(18px*var(--font-scale));font-weight:700;color:' + color + '">' + escapeHtml(String(n)) + '</div>' +
        '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(label) + '</div></div>';
    }
    return '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">' +
      cell(auto, t('自动处理'), 'var(--success,var(--color-legacy-16a34a))') +
      cell(confirm, t('需确认'), 'var(--warning,var(--color-legacy-d97706))') +
      cell(blocked, t('已阻断'), 'var(--danger,var(--color-legacy-dc2626))') +
    '</div>';
  }

  function _tsSummaryHtml() {
    var pv = _tsPreview;
    if (!pv) return '';
    var am = pv.automaticMapping;
    if (!am) {
      return '<div style="color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(t('系统未能生成映射决策，请重新选择文件。')) + '</div>';
    }
    if (am.status === 'BLOCKED') {
      return '<div style="color:var(--danger,var(--color-legacy-dc2626));line-height:1.6">' +
        escapeHtml(t('本次文件暂无法自动处理：{r}', { r: am.blockReason || t('未知原因') })) +
      '</div>';
    }
    var plan = am.plan;
    if (!plan) return '';
    var s = plan.summary;
    var profileText = plan.source_profile
      ? t('已匹配来源档案：{name}', { name: plan.source_profile.source_system_name || plan.source_profile.source_system_code })
      : (plan.source_profile_candidates && plan.source_profile_candidates.length
        ? t('有 {n} 个候选来源档案，尚未唯一确定', { n: plan.source_profile_candidates.length })
        : t('未匹配到已发布的来源档案'));
    var templateText = plan.controlled_template ? t('已识别可复用的历史字段匹配规则') : t('本次未使用历史模板，按字段名称/别名重新匹配');
    var head = '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7;margin-bottom:8px">' +
      escapeHtml(profileText) + '<br>' + escapeHtml(templateText) + '<br>' +
      escapeHtml(t('文件布局：{l}', { l: am.layout === 'wide' ? t('宽表（首列时间，其余列为位号）') : t('长表（时间/位号/数值三列）') })) +
    '</div>';

    var needsConfirm = plan.decisions.filter(function (d) { return d.disposition === 'NEEDS_CONFIRMATION'; });
    var blocked = plan.decisions.filter(function (d) { return d.disposition === 'BLOCKED'; });

    var body = head + _countCardsHtml(s.auto_apply, s.needs_confirmation, s.blocked);
    if (needsConfirm.length) body += _decisionListHtml(t('以下位号需要确认（不会自动写入，仅供核对）'), needsConfirm, true);
    if (blocked.length) body += _decisionListHtml(t('以下位号已被阻断，无法自动处理'), blocked, false);

    return body;
  }

  function _sampleText(values) {
    if (!Array.isArray(values) || !values.length) return t('暂无样例值');
    return values.slice(0, 3).map(function (v) { return v == null ? '-' : String(v); }).join(' / ');
  }

  function _decisionListHtml(title, decisions, showCandidates) {
    var rows = decisions.map(function (d, idx) {
      var key = 'ts:' + d.raw_tag + ':' + idx;
      var reasonText = (d.reason && d.reason.message) || t('无更多说明');
      var candHtml = '';
      if (showCandidates && d.candidates && d.candidates.length) {
        var opts = d.candidates.slice(0, 3).map(function (c, ci) {
          return { value: String(ci), label: (c.field_name || t('未命名字段')) + (c.field_unit ? ' (' + c.field_unit + ')' : '') };
        });
        candHtml = '<div style="margin-top:4px">' +
          '<span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('候选字段（仅供参考，不会自动写入）')) + '</span> ' +
          gwSelect({ id: 'opCand-' + idx, options: opts, attrs: 'data-op-decision="' + escapeHtml(key) + '"' }) +
        '</div>';
      }
      var escalated = !!_escalated[key];
      var btn = escalated
        ? '<span class="gw-tag tag-done">' + escapeHtml(t('已记录，等待管理员处理')) + '</span>'
        : '<button class="gw-btn" ' + gwAction('op.escalate', key) + '>' + escapeHtml(t('提交管理员处理')) + '</button>';
      return '<div style="padding:8px 0;border-top:1px solid var(--border)">' +
        '<div class="mono" style="font-size:calc(12px*var(--font-scale))">' + escapeHtml(d.raw_tag) + '</div>' +
        '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(reasonText) + '</div>' +
        (showCandidates ? '' : '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('样例值：{v}', { v: _sampleText(d.candidates && d.candidates[0] ? d.candidates[0].sample_values : null) })) + '</div>') +
        candHtml +
        '<div style="margin-top:6px">' + btn + '</div>' +
      '</div>';
    }).join('');
    return '<div style="margin-top:6px">' +
      '<div style="font-size:calc(12px*var(--font-scale));font-weight:600;margin-bottom:2px">' + escapeHtml(title) + '</div>' +
      rows +
    '</div>';
  }

  function _factsSummaryHtml() {
    var pv = _factsPreview;
    if (!pv) return '';
    var s = pv.summary;
    var auto = pv.canCommit ? (s.creates + s.reuses + s.updates) : 0;
    var blockedCount = pv.canCommit ? 0 : (s.conflicts || pv.issues.length || 1);
    var head = '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7;margin-bottom:8px">' +
      escapeHtml(t('已识别模板：{name}', { name: pv.templateName || t('未知模板') })) +
      (pv.idempotent ? '<br>' + escapeHtml(t('该文件此前已导入（回执 #{id}），本次会直接复用已有事实，不会重复创建', { id: pv.existingReceiptId })) : '') +
    '</div>';
    var body = head + _countCardsHtml(auto, 0, blockedCount);
    if (pv.issues && pv.issues.length) {
      var rows = pv.issues.slice(0, 20).map(function (it) {
        return '<div style="padding:6px 0;border-top:1px solid var(--border);font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' +
          (it.rowNumber != null ? escapeHtml(t('第 {n} 行：', { n: it.rowNumber })) : '') + escapeHtml(it.message) + '</div>';
      }).join('');
      var escalated = !!_escalated.facts;
      var btn = escalated
        ? '<span class="gw-tag tag-done">' + escapeHtml(t('已记录，等待管理员处理')) + '</span>'
        : '<button class="gw-btn" ' + gwAction('op.escalateFacts') + '>' + escapeHtml(t('提交管理员处理')) + '</button>';
      body += '<div style="margin-top:6px">' +
        '<div style="font-size:calc(12px*var(--font-scale));font-weight:600">' + escapeHtml(t('以下问题导致本次文件无法整体导入')) + '</div>' +
        rows + '<div style="margin-top:6px">' + btn + '</div>' +
      '</div>';
    }
    return body;
  }

  // ── 步骤 3：只处理例外后确认 ─────────────────────────────────────────────
  function _canShowStep3() {
    if (_mode === 'TIMESERIES') return !!(_tsPreview && _tsPreview.automaticMapping && _tsPreview.automaticMapping.status === 'READY');
    if (_mode === 'FACTS') return !!(_factsPreview && _factsPreview.canCommit);
    return false;
  }

  function _step3Html() {
    if (_mode === 'TIMESERIES') return _stepShellHtml(3, t('确认生成任务'), _tsConfirmHtml());
    if (_mode === 'FACTS') return _stepShellHtml(3, t('确认生成任务'), _factsConfirmHtml());
    return '';
  }

  function _tsConfirmHtml() {
    if (_tsReport) return _tsReceiptHtml();
    var tzOptions = ['Asia/Shanghai', 'Asia/Tokyo', 'UTC'].map(function (z) { return { value: z, label: z }; });
    return '<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:8px">' +
      '<label style="font-size:calc(12px*var(--font-scale));display:flex;align-items:center;gap:4px">' + escapeHtml(t('源文件时区')) +
        gwSelect({ id: 'opTz', value: _tsTimezone, options: tzOptions, attrs: gwAction.on('change', 'op.setTimezone') }) +
      '</label>' +
      '<label style="font-size:calc(12px*var(--font-scale));display:flex;align-items:center;gap:4px">' +
        '<input type="checkbox" id="opUnitsConfirmed" ' + (_tsUnitsConfirmed ? 'checked' : '') + ' ' + gwAction.on('change', 'op.toggleUnitsConfirmed') + '> ' +
        escapeHtml(t('已核对源文件数值单位无误')) +
      '</label>' +
    '</div>' +
    '<button class="gw-btn gw-btn-primary" ' + (_tsImporting ? 'disabled' : '') + ' ' + gwAction('op.confirmImport') + '>' +
      escapeHtml(_tsImporting ? t('导入中…') : t('确认生成任务')) +
    '</button>';
  }

  function _tsReceiptHtml() {
    var rep = _tsReport;
    var unmapped = rep.unmappedTags ? rep.unmappedTags.length : 0;
    return '<div style="border:1px solid var(--success,var(--color-legacy-16a34a));border-radius:8px;padding:10px 12px">' +
      '<div style="font-weight:600;color:var(--success,var(--color-legacy-16a34a));margin-bottom:6px">' +
        escapeHtml(t('导入完成（回执 #{id}）', { id: rep.batchId })) + '</div>' +
      '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        escapeHtml(t('入库样本点 {n} 个', { n: rep.insertedSamples })) + '<br>' +
        escapeHtml(t('未映射位号 {n} 个', { n: unmapped })) +
      '</div>' +
      (unmapped > 0
        ? '<div style="margin-top:8px"><button class="gw-btn" ' + gwAction('op.openUnmappedException', rep.batchId) + '>' +
            escapeHtml(t('处理未映射位号')) + '</button></div>'
        : '') +
      '<div style="margin-top:8px"><button class="gw-btn" ' + gwAction('op.startOver') + '>' + escapeHtml(t('继续导入下一份文件')) + '</button></div>' +
    '</div>';
  }

  function _factsConfirmHtml() {
    if (_factsResult) return _factsReceiptHtml();
    var opts = FACT_SOURCE_OPTIONS.map(function (s) { return { value: s, label: s }; });
    return '<div style="margin-bottom:8px">' +
      '<label style="font-size:calc(12px*var(--font-scale));display:flex;align-items:center;gap:4px">' + escapeHtml(t('本次数据来源')) +
        gwSelect({ id: 'opFactSource', value: _factsSourceSystem, options: opts, attrs: gwAction.on('change', 'op.setFactSource') }) +
      '</label>' +
    '</div>' +
    '<button class="gw-btn gw-btn-primary" ' + (_factsCommitting ? 'disabled' : '') + ' ' + gwAction('op.confirmFacts') + '>' +
      escapeHtml(_factsCommitting ? t('导入中…') : t('确认生成任务')) +
    '</button>';
  }

  function _factsReceiptHtml() {
    var res = _factsResult;
    return '<div style="border:1px solid var(--success,var(--color-legacy-16a34a));border-radius:8px;padding:10px 12px">' +
      '<div style="font-weight:600;color:var(--success,var(--color-legacy-16a34a));margin-bottom:6px">' +
        escapeHtml(t('导入完成（回执 #{id}）', { id: res.receiptId })) + '</div>' +
      '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        escapeHtml(t('新增 {c} 条，复用 {r} 条，更新 {u} 条', { c: res.created, r: res.reused, u: res.updated })) +
      '</div>' +
      '<div style="margin-top:8px"><button class="gw-btn" ' + gwAction('op.startOver') + '>' + escapeHtml(t('继续导入下一份文件')) + '</button></div>' +
    '</div>';
  }

  // ── 动作 ─────────────────────────────────────────────────────────────────
  gwRegisterActions({
    'op.setProcess': function (el) {
      _process = (el && el.value) ? el.value : '';
      _resetFile();
      _paint();
    },

    'op.setTimezone': function (el) { _tsTimezone = (el && el.value) || 'Asia/Shanghai'; },
    'op.toggleUnitsConfirmed': function (el) { _tsUnitsConfirmed = !!(el && el.checked); },
    'op.setFactSource': function (el) { _factsSourceSystem = (el && el.value) || FACT_SOURCE_OPTIONS[0]; },

    'op.escalate': function (key) {
      _escalated[key] = true;
      showToast(t('已记录，需要管理员在高级数据工具中处理后再重新导入本文件；本面板不会自动创建字段定义或单位换算。'), 'info');
      _paint();
    },

    'op.escalateFacts': function () {
      _escalated.facts = true;
      showToast(t('已记录，需要管理员核实该文件后再重新导入；本面板不会跳过坏行强行导入。'), 'info');
      _paint();
    },

    'op.startOver': function () {
      _resetFile();
      _paint();
    },

    'op.openUnmappedException': function (batchId) {
      if (window.GwExceptionDrawer && typeof window.GwExceptionDrawer.open === 'function') {
        window.GwExceptionDrawer.open('UNMAPPED_TAG', { batchId: parseInt(String(batchId), 10) });
      }
    },

    'op.pickFile': function () { _pickFile(); },
    'op.confirmImport': function () { _confirmImport(); },
    'op.confirmFacts': function () { _confirmFacts(); },
  });

  async function _pickFile() {
    if (!_process || _classifying) return;
    var r = null;
    try { r = await window.api.historian.pickFile(); } catch (e) { r = null; }
    if (!r || !r.ok || !r.data) return;
    _resetFile();
    _filePath = r.data;
    _fileName = String(_filePath).split(/[\\/]/).pop();
    _classifying = true;
    _paint();
    await _classifyFile();
    _classifying = false;
    _paint();
  }

  async function _classifyFile() {
    var recognized = null;
    try { recognized = await window.api.handoverTemplate.recognize(_filePath); } catch (e) { recognized = null; }
    var factTemplateId = (recognized && recognized.ok && recognized.data && recognized.data.recognized)
      ? recognized.data.templateId : null;

    if (factTemplateId && FACT_TEMPLATE_IDS[factTemplateId]) {
      await _runFactsPreview();
      return;
    }
    if (recognized && recognized.ok && recognized.data && recognized.data.recognized && !FACT_TEMPLATE_IDS[factTemplateId]) {
      // 识别为交接模板包成员，但不是本面板支持的受控事实模板（02/05/06）。
      _mode = 'UNSUPPORTED';
      return;
    }
    await _runTimeseriesPreview();
  }

  async function _runTimeseriesPreview() {
    var r = null;
    try {
      r = await window.api.historian.previewFile(_filePath, { automaticMapping: { processCode: _process } });
    } catch (e) { r = null; }
    if (!r || !r.ok) {
      _classifyError = gwApiErr(r, t('预览失败，请重新选择文件。'));
      return;
    }
    _tsPreview = r.data;
    _mode = 'TIMESERIES';
  }

  async function _runFactsPreview() {
    _factsDeclaredAt = new Date().toISOString();
    var input = {
      filePath: _filePath,
      processCode: _process || null,
      sourceSystem: _factsSourceSystem,
      sourceDeclaredAt: _factsDeclaredAt,
    };
    var r = null;
    try { r = await window.api.handoverTemplate.previewFacts(input); } catch (e) { r = null; }
    if (!r || !r.ok) {
      _classifyError = gwApiErr(r, t('预览失败，请重新选择文件。'));
      return;
    }
    _factsPreview = r.data;
    _mode = 'FACTS';
  }

  async function _confirmImport() {
    if (_tsImporting || !_tsPreview || !_tsPreview.automaticMapping || _tsPreview.automaticMapping.status !== 'READY') return;
    if (!_tsUnitsConfirmed) { showToast(t('请先核对源文件数值单位无误'), 'error'); return; }
    var token = await _requestToken();
    if (!token) return;
    _tsImporting = true;
    _paint();
    var operator = (typeof currentOperatorName !== 'undefined' && currentOperatorName) || '';
    var plan = _tsPreview.automaticMapping.plan;
    var layout = (_tsPreview.automaticMapping.layout === 'long') ? 'long' : 'wide';
    var r = null;
    try {
      r = await window.api.historian.importFile({
        filePath: _filePath,
        layout: layout,
        operatorName: operator,
        dataContract: {
          sourceSystem: 'historian_export',
          sourceRecord: _filePath,
          sourceTimezone: _tsTimezone,
          qualityCode: 'good',
          unitsConfirmed: true,
        },
        mappingPlan: plan,
        processCode: _process,
      }, token);
    } catch (e) { r = null; }
    _tsImporting = false;
    if (!r || !r.ok) {
      showToast(gwApiErr(r, t('导入失败')), 'error');
      _paint();
      return;
    }
    _tsReport = r.data;
    showToast(t('导入完成：入库 {n} 个样本点', { n: _tsReport.insertedSamples }), 'success');
    if (window.GwPipelineShell && typeof window.GwPipelineShell.refresh === 'function') window.GwPipelineShell.refresh();
    _paint();
  }

  async function _confirmFacts() {
    if (_factsCommitting || !_factsPreview || !_factsPreview.canCommit) return;
    var token = await _requestToken();
    if (!token) return;
    _factsCommitting = true;
    _paint();
    var input = {
      filePath: _filePath,
      processCode: _process || null,
      sourceSystem: _factsSourceSystem,
      sourceDeclaredAt: _factsDeclaredAt,
      expectedSha256: _factsPreview.fileSha256,
      expectedPlanHash: _factsPreview.planHash,
      acceptedRows: _factsPreview.acceptedRows,
    };
    var r = null;
    try { r = await window.api.handoverTemplate.commitFacts(input, token); } catch (e) { r = null; }
    _factsCommitting = false;
    if (!r || !r.ok) {
      showToast(gwApiErr(r, t('导入失败')), 'error');
      _paint();
      return;
    }
    _factsResult = r.data;
    showToast(t('导入完成'), 'success');
    if (window.GwPipelineShell && typeof window.GwPipelineShell.refresh === 'function') window.GwPipelineShell.refresh();
    _paint();
  }

  window.GwOperatorImport = {
    render: render,
    isEmbedded: isEmbedded,
  };
})();
