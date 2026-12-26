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
//  · 目标固定流程：选文件 → 看系统识别摘要 → 只处理少数例外 → 确认导入；
//  · 三类计数（自动处理/需确认/已阻断）一律取自服务端 plan.summary，本模块不自行计数；
//  · 禁止渲染字段内部编码、缩放/偏移换算系数、手工表头签名哈希、
//    来源档案内部编号、图节点内部编号、稳态算法参数、阶段开发代号；
//  · V6.8 B3：操作员只能确认服务端候选索引与已登记来源单位；字段编码和换算公式均由主进程核验、生成；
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
  var _handoffMeta = null;    // B1-4：{ filePath, fileName, category, fromSmartDrop }
  var _onBackToSmartDrop = null;

  // TIMESERIES 分支
  var _tsPreview = null;      // historian.previewFile() 返回的 PreviewResult
  var _tsTimezone = 'Asia/Shanghai';
  // V6.9 I1：操作员为有歧义的日期选的日月顺序（DMY / MDY），与 Excel 多工作表时选的表
  var _tsDateOrder = null;
  var _tsSheet = null;
  var _tsUnitsConfirmed = false;
  var _tsImporting = false;
  var _tsReport = null;       // importFile() 成功后的 ImportReport
  var _tsChoices = Object.create(null);
  var _tsMappingConfirming = false;
  var _tsMappingStopped = false;
  // V6.9 I0 / R31：本次会话里选了「以后再说」的列（规范化位号 → true）。这些列不对应、不忽略，
  // 原值随导入暂存；同格式文件上发布新对应后会自动补进字段数据。
  var _tsDeferred = Object.create(null);
  // V6.9 I2：按位号前缀只列同类参数时，操作员点了「显示全部参数」的列
  var _tsShowAll = Object.create(null);

  // FACTS 分支
  var _factsSourceSystem = 'field_manual';
  var _factsDeclaredAt = null;   // 本次 preview 时固定的 ISO 时间，commit 必须原样复用
  var _factsPreview = null;      // handoverTemplate.previewFacts() 返回
  var _factsCommitting = false;
  var _factsResult = null;       // commitFacts() 成功后的结果

  // LIMS 分支（V6.8 S3-5）：化验文件，沿用来源档案 + 映射版本口径（首次点选、确认后零询问、可撤销）
  var _limsPreview = null;       // limsImport.previewOperator() 返回：与时序预览同形的 automaticMapping + 文件概况
  var _limsImporting = false;
  var _limsTimezone = '';
  var _limsOwner = null;
  function _limsActor() { return typeof currentUserInfo === 'undefined' ? null : currentUserInfo; }
  function _currentLims(owner) {
    var actor = _limsActor();
    return owner && owner === _limsOwner && owner.process === _process &&
      owner.actor === actor && owner.id === (actor && actor.id);
  }
  var _limsReport = null;        // limsImport.importOperator() 成功后的结果

  /** 当前分支用来逐项确认的预览（时序 = 历史预览；化验 = 化验预览）。 */
  function _mappingPreview() { return _mode === 'LIMS' ? _limsPreview : _tsPreview; }

  // B5：只把回执编号和表单进度放本机 localStorage，不保存原始文件路径或样本内容。
  var _taskHandoff = _emptyTaskHandoff();
  var _recoveryNotice = '';

  // 本地“提交管理员处理”标记：仅 UI 展示用，进程内不持久化，不写库
  var _escalated = Object.create(null);
  var _bindingFingerprint = false;

  function isEmbedded() { return !!_container; }

  /**
   * V6.7 J18：受控事实导入的「本次数据来源」**必须送受控编码**，中文只作显示名。
   *
   * 这里原本是四个纯中文字符串，既当 label 又当 value 直送服务端；而服务端
   * `handover-batch-ingestion-service` 的 `IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/`
   * 只收 ASCII 编码 —— 于是**下拉里选哪一个都必然被拒**，模板 02/05/06 三张受控事实表
   * 在真机上 100% 导不进去。而模板 05 是全仓库唯一能建 `production_cycle` 窗的生产写入点，
   * 它不通 ⇒ 生产批次建不出来 ⇒ 稳态窗归属恒 NO_MATCH、化验配对恒 PRODUCTION_BATCH_SCOPE_REQUIRED、
   * 流水线第六步永远停在"未开始"。随包语料测不出来：合成语料直接 INSERT 生产批次，从不走这条通道。
   *
   * 取值口径与同文件既有的时序分支一致（`sourceSystem: 'historian_export'`）：小写蛇形 ASCII。
   * 显示名走人语注册表 `HumanLabels.enumLabel('factSourceSystem', code)`，中英文各一份。
   */
  var FACT_SOURCE_OPTIONS = ['field_manual', 'mes_export', 'erp_export', 'lims_export'];
  function factSourceLabel(code) {
    var labels = (typeof window !== 'undefined' && window.HumanLabels && window.HumanLabels.enumLabel)
      ? window.HumanLabels.enumLabel('factSourceSystem', code) : code;
    return t(labels);
  }
  var FACT_TEMPLATE_IDS = { 'material-lots': 1, 'operation-cycles': 1, 'batch-links': 1 };

  // ── 入口 ─────────────────────────────────────────────────────────────────
  async function render(container, opts) {
    _container = container;
    if (!container) return;
    opts = opts || {};
    _onBackToSmartDrop = typeof opts.onBackToSmartDrop === 'function' ? opts.onBackToSmartDrop : null;
    var nextProcess = opts.processCode || (typeof window !== 'undefined' && window._dgProcess) || '';
    var handoff = opts.handoff && opts.handoff.filePath ? opts.handoff : null;
    // V6.8 B3 补：数据接入页切换标签会重新调用 render()。只有工艺范围变了、
    // 或本来就没有进行中的文件时才重置；若携带分诊 handoff，则以新直通文件为准。
    var keepInProgress = !handoff && !!_filePath && nextProcess === _process && (!_limsOwner || _currentLims(_limsOwner));
    _process = nextProcess;
    _processOptions = null;
    if (handoff) {
      _clearReceiptRecovery();
      _resetFile();
      _handoffMeta = {
        filePath: String(handoff.filePath),
        fileName: handoff.fileName ? String(handoff.fileName) : String(handoff.filePath).split(/[\\/]/).pop(),
        category: handoff.category ? String(handoff.category) : '',
        fromSmartDrop: !!handoff.fromSmartDrop,
      };
      _filePath = _handoffMeta.filePath;
      _fileName = _handoffMeta.fileName;
    } else if (!keepInProgress) {
      _resetFile();
    }
    container.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + escapeHtml(t('正在准备导入面板…')) + '</p></div>';
    await _ensureProcesses();
    if (!_process && _processOptions && _processOptions.length === 1 && _processOptions[0].process_code) {
      _process = _processOptions[0].process_code;
    }
    if (handoff && _filePath && _process) {
      _classifying = true;
      _paint();
      await _startHandoffPreview();
      _classifying = false;
      _paint();
      return;
    }
    if (!handoff) await _restoreReceiptDraft();
    _paint();
  }

  async function _startHandoffPreview() {
    if (!_filePath || !_process) return;
    _classifyError = '';
    var category = _handoffMeta && _handoffMeta.category;
    if (category === 'lab_report') {
      var actor = _limsActor();
      var owner = _limsOwner = { actor: actor, id: actor && actor.id, process: _process };
      await _runLimsPreview(owner);
      return;
    }
    await _classifyFile();
  }

  function _emptyTaskHandoff() {
    // S3-6：windowMode = 证据时段（auto 末段稳态 / whole_file 整份文件）；preview = 服务端按同一口径选出的时段与趋势条
    return {
      mode: '', batchId: null, taskId: '', purpose: '', tasks: [], loading: false, saving: false, error: '', result: null,
      windowMode: 'auto', preview: null, previewLoading: false, previewError: '',
    };
  }

  var _recoveryKey = 'cognig.operator-import.b5.receipt.v1';
  function _clearReceiptRecovery() {
    try { if (window.localStorage) window.localStorage.removeItem(_recoveryKey); } catch (e) { /* unavailable */ }
    _taskHandoff = _emptyTaskHandoff();
    _recoveryNotice = '';
  }

  function _persistReceiptDraft() {
    var batchId = _mode === 'TIMESERIES' && _tsReport ? Number(_tsReport.batchId)
      : _mode === 'LIMS' && _limsReport ? Number(_limsReport.batchId)
      : _mode === 'FACTS' && _factsResult ? Number(_factsResult.receiptId) : 0;
    if (!batchId) return;
    var handoff = _taskHandoff || _emptyTaskHandoff();
    var summary = _mode === 'TIMESERIES'
      ? { insertedSamples: Number(_tsReport.insertedSamples) || 0, unmappedCount: (_tsReport.unmappedTags || []).length }
      : _mode === 'LIMS'
      ? { inserted: Number(_limsReport.inserted) || 0 }
      : { created: Number(_factsResult.created) || 0, reused: Number(_factsResult.reused) || 0, updated: Number(_factsResult.updated) || 0 };
    var draft = {
      version: 1,
      mode: _mode,
      batchId: batchId,
      processCode: _process,
      fileName: _fileName,
      summary: summary,
      handoff: {
        mode: handoff.mode,
        taskId: handoff.taskId,
        purpose: handoff.purpose,
        result: handoff.result,
        windowMode: handoff.windowMode,
      },
    };
    try { if (window.localStorage) window.localStorage.setItem(_recoveryKey, JSON.stringify(draft)); } catch (e) { /* quota/private mode */ }
  }

  async function _restoreReceiptDraft() {
    var draft = null;
    try { draft = JSON.parse(window.localStorage && window.localStorage.getItem(_recoveryKey) || 'null'); } catch (e) { draft = null; }
    if (!draft || draft.version !== 1 || !Number.isSafeInteger(Number(draft.batchId))
      || !['TIMESERIES', 'FACTS', 'LIMS'].includes(draft.mode) || !draft.processCode) return;
    var detail = null;
    try { detail = await window.api.historian.getBatchDetail(Number(draft.batchId)); } catch (e) { detail = null; }
    if (!detail || !detail.ok || !detail.data || !detail.data.batch) {
      _recoveryNotice = t('已保存未完成的任务交接。重新登录并进入本页后可继续。');
      return;
    }
    var batch = detail.data.batch;
    if (batch.process_code && String(batch.process_code) !== String(draft.processCode)) {
      _clearReceiptRecovery();
      return;
    }
    _process = String(draft.processCode);
    _fileName = String(batch.file_name || draft.fileName || '');
    _mode = draft.mode;
    if (draft.mode === 'TIMESERIES') {
      var fields = Array.isArray(detail.data.fields) ? detail.data.fields : [];
      var sampleCount = fields.reduce(function (sum, row) { return sum + (Number(row.sample_count) || 0); }, 0);
      var unmappedCount = Number(detail.data.unmapped_count) || Number(draft.summary && draft.summary.unmappedCount) || 0;
      _tsReport = {
        batchId: Number(batch.batch_id),
        insertedSamples: sampleCount || Number(draft.summary && draft.summary.insertedSamples) || 0,
        conflictSamples: Number(detail.data.conflict_samples) || 0,
        unmappedTags: Array.from({ length: Math.min(unmappedCount, 1000) }, function () { return {}; }),
      };
    } else if (draft.mode === 'LIMS') {
      var limsFields = Array.isArray(detail.data.fields) ? detail.data.fields : [];
      _limsReport = {
        batchId: Number(batch.batch_id),
        inserted: limsFields.reduce(function (sum, row) { return sum + (Number(row.sample_count) || 0); }, 0) || Number(draft.summary && draft.summary.inserted) || 0,
      };
    } else {
      var factSummary = draft.summary || {};
      _factsResult = {
        receiptId: Number(batch.batch_id),
        created: Number(factSummary.created) || 0,
        reused: Number(factSummary.reused) || 0,
        updated: Number(factSummary.updated) || 0,
      };
    }
    var savedHandoff = draft.handoff || {};
    _taskHandoff = Object.assign(_emptyTaskHandoff(), {
      mode: savedHandoff.mode || '',
      batchId: Number(batch.batch_id),
      taskId: savedHandoff.taskId || '',
      purpose: savedHandoff.purpose || '',
      result: savedHandoff.result || null,
      windowMode: savedHandoff.windowMode === 'whole_file' ? 'whole_file' : 'auto',
    });
    if (draft.mode === 'TIMESERIES' && _taskHandoff.mode && !_taskHandoff.result) await _fetchHandoffPreview(_taskHandoff);
    if (_taskHandoff.mode === 'attach' && !_taskHandoff.result) {
      _taskHandoff.loading = true;
      var listed = null;
      try { listed = await window.api.task.list({ process_code: _process, task_status: 'draft', limit: 200, offset: 0 }); }
      catch (e) { listed = null; }
      _taskHandoff.loading = false;
      _taskHandoff.tasks = listed && Array.isArray(listed.tasks) ? listed.tasks : [];
      if (!listed) _taskHandoff.error = t('读取草稿任务失败，请稍后重试。');
    }
    _recoveryNotice = '';
  }

  function _resetFile() {
    _filePath = null;
    _fileName = '';
    _mode = null;
    _classifying = false;
    _classifyError = '';
    _handoffMeta = null;
    _tsPreview = null;
    _tsTimezone = 'Asia/Shanghai';
    _tsDateOrder = null;
    _tsSheet = null;
    _tsUnitsConfirmed = false;
    _tsImporting = false;
    _tsReport = null;
    _tsChoices = Object.create(null);
    _tsMappingConfirming = false;
    _tsMappingStopped = false;
    _tsDeferred = Object.create(null);
    _tsShowAll = Object.create(null);
    _factsSourceSystem = FACT_SOURCE_OPTIONS[0];
    _factsDeclaredAt = null;
    _factsPreview = null;
    _factsCommitting = false;
    _factsResult = null;
    _limsOwner = null;
    _limsTimezone = '';
    _limsPreview = null;
    _limsImporting = false;
    _limsReport = null;
    _taskHandoff = _emptyTaskHandoff();
    _escalated = Object.create(null);
    _bindingFingerprint = false;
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
      (_recoveryNotice ? '<div class="data-panel" style="margin-bottom:10px;color:var(--warning,var(--color-legacy-d97706))">' + escapeHtml(_recoveryNotice) + '</div>' : '') +
      _step1Html() +
      (_mode && !_tsReport && !_factsResult && !_limsReport ? _step2Html() : '') +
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
    var body = '<button class="gw-btn primary" ' + (disabled ? 'disabled' : '') + ' ' + gwAction('op.pickFile') + '>' +
      escapeHtml(t('选择文件')) + '</button> ' +
      // V6.8 S3-5：化验文件是三步导入的第二种类型——同样先选文件、看摘要、只处理例外后确认
      '<button class="gw-btn" ' + (disabled ? 'disabled' : '') + ' ' + gwAction('op.pickLimsFile') + '>' +
      escapeHtml(t('选择化验文件')) + '</button>';
    if (_fileName) {
      body += ' <span class="mono" style="margin-left:8px;font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
        escapeHtml(_fileName) + '</span>';
    }
    if (_handoffMeta && _handoffMeta.fromSmartDrop) {
      body += '<div style="margin-top:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
        '<span>' + escapeHtml(t('已从「一拖即喂」携带文件直达预览（不会自动写库）。')) + '</span>' +
        (_onBackToSmartDrop
          ? '<button type="button" class="gw-btn" ' + gwAction('op.backToSmartDrop') + '>' + escapeHtml(t('返回一拖即喂 / 改选文件')) + '</button>'
          : '') +
      '</div>';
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
    if (_mode === 'LIMS') return _stepShellHtml(2, t('系统处理摘要'), _limsSummaryHtml());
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
      _encodingNoticeHtml(pv) +
    '</div>';

    var needsConfirm = plan.decisions.filter(function (d) { return d.disposition === 'NEEDS_CONFIRMATION' && !_isDeferred(d.raw_tag); });
    var deferredCount = plan.decisions.filter(function (d) { return d.disposition === 'NEEDS_CONFIRMATION' && _isDeferred(d.raw_tag); }).length;
    var blocked = plan.decisions.filter(function (d) { return d.disposition === 'BLOCKED'; });

    var body = head + _countCardsHtml(s.auto_apply, needsConfirm.length, s.blocked);
    var tagPrefilled = needsConfirm.filter(function(d) { return d.method === 'TAG_LIST_EXACT'; }).length;
    if (tagPrefilled) body += '<div class="text-xs">' + escapeHtml(t('已按位号表预填 {n} 列，确认一次即可；仍需选择 {m} 列', { n: tagPrefilled, m: needsConfirm.length - tagPrefilled })) + '</div>';
    if (deferredCount) {
      body += '<div style="margin:6px 0;font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
        escapeHtml(t('{n} 列的原值将暂存。同格式文件确认新对应后，系统自动补齐，可在回执列表查看进度。', { n: deferredCount })) + '</div>';
    }
    if (s.ignored) {
      body += '<div style="margin:6px 0;font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
        escapeHtml(t('已按此前确认忽略 {n} 列（不导入、不询问）', { n: s.ignored })) + '</div>';
    }
    // V6.9 I2：还没有位号表、又有列要逐个确认时，告诉管理员可以先导入工厂点表
    var hasTagList = plan.tag_list_active === true;
    var adminUser = (typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role === 'admin');
    if (needsConfirm.length && !hasTagList && adminUser && window.GwTagListImport) {
      body += '<div style="margin:6px 0;font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
        escapeHtml(t('这些位号如果在工厂的 DCS 点表里，先导入位号表，就不用逐列选了。')) + ' ' +
        '<button class="gw-btn gw-btn-sm" ' + gwAction('op.openTagList') + '>' + escapeHtml(t('导入位号表')) + '</button></div>';
    }
    if (needsConfirm.length) {
      // S1-1：需确认的列只在下面这一份确认表里出现一次（此前前面还有一份只读列表，同一位号出现两遍）
      body += _operatorConfirmationHtml(needsConfirm);
    }
    if (blocked.length) body += _decisionListHtml(t('以下位号已被阻断，无法自动处理'), blocked, false);

    return body;
  }

  function _operatorConfirmationHtml(decisions) {
    var rows = (decisions || []).map(function (decision, rowIndex) {
      var choice = _tsChoices[decision.raw_tag] || { candidate_index: -1, source_unit: '', unit_action: '' };
      var candidates = decision.candidates || [];
      var candidateIndex = (choice.skip || choice.defer) ? -1 : parseInt(String(choice.candidate_index), 10);
      // V6.9 I2：位号前缀（TI / PI / FI…）对得上物理量的候选先列出来；其余收在「显示全部参数」后面
      var narrowed = !_tsShowAll[decision.raw_tag] && candidates.some(function (c) { return c.prefix_match === true; });
      var listed = candidates.map(function (candidate, index) { return { candidate: candidate, index: index }; })
        .filter(function (item) { return !narrowed || item.candidate.prefix_match === true || item.index === candidateIndex; });
      var options = [{ value: '', label: t('请选择字段候选') }].concat(listed.map(function (item) {
        return { value: String(item.index), label: item.candidate.field_name + (item.candidate.field_unit ? ' · ' + item.candidate.field_unit : '') };
      })).concat(narrowed ? [{ value: 'ALL', label: t('以上都不是，显示全部 {n} 个参数…', { n: candidates.length }) }] : [])
        .concat([{ value: 'SKIP', label: t('不导入此列') }])
        .concat(_mode === 'LIMS' ? [] : [{ value: 'LATER', label: t('以后再说（原值先保存）') }]);
      var candidate = candidates[candidateIndex];
      var selectedUnit = choice.source_unit || decision.source_unit || '';
      var unitHtml = '';
      var actionHtml = '';
      if (_isDimensionlessCandidate(candidate)) {
        unitHtml = '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
          escapeHtml(t('无量纲字段，按原值导入')) + '</div>';
      } else if (candidate && candidate.requires_source_unit_confirmation) {
        var unitOptions = [{ value: '', label: t('请选择源文件单位') }].concat(_orderedUnitOptions(candidate).map(function (unit) {
          return { value: unit.unit_code, label: unit.display_label };
        }));
        unitHtml = '<div style="margin-top:6px"><span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
          escapeHtml(t('源单位')) + '</span> ' +
          gwSelect({ id: 'opSourceUnit_' + String(rowIndex), value: choice.source_unit || '', options: unitOptions, attrs: gwAction.on('change', 'op.setSourceUnit', decision.raw_tag) }) +
        '</div>';
      }
      if (candidate && selectedUnit && candidate.field_unit
        && _normalizeOperatorUnit(selectedUnit) !== _normalizeOperatorUnit(candidate.field_unit)) {
        var actionOptions = [
          { value: '', label: t('请选择处理方式') },
          { value: 'CONVERT', label: t('按已登记换算表换算') },
          { value: 'STOP', label: t('停止本次导入') },
        ];
        actionHtml = '<div style="margin-top:6px"><span style="font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
          escapeHtml(t('单位不一致')) + '</span> ' +
          gwSelect({ id: 'opUnitAction_' + String(rowIndex), value: choice.unit_action || '', options: actionOptions, attrs: gwAction.on('change', 'op.setUnitAction', decision.raw_tag) }) +
        '</div>';
      }
      return '<div id="opConfirmRow_' + String(rowIndex) + '" style="padding:8px 0;border-top:1px solid var(--border)">' +
        '<div style="font-size:calc(12px*var(--font-scale));font-weight:600">' + escapeHtml(decision.raw_tag) + '</div>' +
        _sampleTrendHtml(decision) +
        gwSelect({ id: 'opCandidate_' + String(rowIndex), value: choice.skip ? 'SKIP' : (choice.defer ? 'LATER' : (candidateIndex >= 0 ? String(candidateIndex) : '')), options: options, attrs: gwAction.on('change', 'op.setCandidate', decision.raw_tag) }) +
        (candidate && candidate.recommended_reason
          ? '<div style="margin-top:4px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(candidate.recommended_reason) + '</div>'
          : '') +
        (choice.skip
          ? '<div style="margin-top:4px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('该列不导入；确认后同格式文件不再询问')) + '</div>'
          : '') +
        (choice.defer
          ? '<div style="margin-top:4px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('这次先不对应，原值会保存；下次同格式文件还会再问这一列')) + '</div>'
          : '') +
        unitHtml + actionHtml +
      '</div>';
    }).join('');
    var activePreview = _mappingPreview();
    var hasProfile = !!(activePreview && activePreview.automaticMapping && activePreview.automaticMapping.plan
      && activePreview.automaticMapping.plan.source_profile);
    var isLims = _mode === 'LIMS';
    var timezoneOptions = ['Asia/Shanghai', 'Asia/Tokyo', 'UTC'].map(function (zone) { return { value: zone, label: zone }; });
    var timezoneHtml = (hasProfile || isLims) ? '' :
      '<div style="margin-top:8px"><label style="font-size:calc(12px*var(--font-scale));display:flex;align-items:center;gap:4px">' +
        escapeHtml(t('源文件时区')) +
        gwSelect({ id: 'opTzMapping', value: _tsTimezone, options: timezoneOptions, attrs: gwAction.on('change', 'op.setTimezone') }) +
      '</label></div>';
    var stopNote = _tsMappingStopped
      ? '<div style="margin-top:8px;color:var(--warning,var(--color-legacy-d97706))">' + escapeHtml(t('已选择停止，本次文件不会写入映射或导入。')) + '</div>'
      : '';
    return '<div class="data-panel" style="margin-top:8px;padding:10px 12px">' +
      '<div style="font-size:calc(12px*var(--font-scale));font-weight:600;margin-bottom:4px">' + escapeHtml(isLims ? t('确认化验项目对应的字段和单位') : t('确认表头和来源单位')) + '</div>' +
      '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);margin-bottom:6px">' + escapeHtml(isLims ? t('字段候选来自系统建议；确认后，同格式的化验文件会自动复用。') : t('字段候选来自系统建议；确认后，同一表头会自动复用。')) + '</div>' +
      '<div style="margin-bottom:6px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('数值范围相近不足以确定对应关系；陌生列请选择对应参数或不导入。')) + '</div>' +
      rows + timezoneHtml + stopNote +
      '<div style="margin-top:10px"><button class="gw-btn primary" ' + (_tsMappingConfirming || !activePreview || !activePreview.automaticMapping || !activePreview.automaticMapping.plan || activePreview.automaticMapping.plan.summary.blocked !== 0 || !_operatorChoicesReady(decisions) || _tsMappingStopped ? 'disabled ' : '') + gwAction('op.confirmOperatorMappings') + '>' +
        escapeHtml(_tsMappingConfirming ? t('正在保存确认…') : t('确认并复用映射')) + '</button>' +
        _confirmBlockersHtml(activePreview, decisions) + '</div>' +
    '</div>';
  }

  function _isDimensionlessCandidate(candidate) {
    return !!candidate && !candidate.field_unit && !candidate.requires_source_unit_confirmation;
  }

  // S1-1：字段有规范单位时，规范单位排在单位下拉的第一位（其余保持原有顺序）
  function _orderedUnitOptions(candidate) {
    var options = (candidate && candidate.unit_options || []).slice();
    if (!candidate || !candidate.field_unit) return options;
    var canonical = _normalizeOperatorUnit(candidate.field_unit);
    var lead = options.filter(function (unit) { return _normalizeOperatorUnit(unit.unit_code) === canonical; });
    var rest = options.filter(function (unit) { return _normalizeOperatorUnit(unit.unit_code) !== canonical; });
    return lead.concat(rest);
  }

  function _choiceForCandidate(decision, index) {
    var candidate = decision.candidates && decision.candidates[index];
    if (!candidate) return { candidate_index: -1, source_unit: '', unit_action: '' };
    if (_isDimensionlessCandidate(candidate)) return { candidate_index: index, source_unit: '', unit_action: 'DIRECT' };
    var unit = decision.source_unit || candidate.suggested_source_unit || '';
    // S1-1：候选只有一个可选单位时自动选中（只有这一个合法选项，不是猜测）；
    // 与字段规范单位不一致时，下面 action 仍为空——换算/停止仍须操作员显式选择。
    if (!unit && candidate.requires_source_unit_confirmation && candidate.unit_options && candidate.unit_options.length === 1) {
      unit = candidate.unit_options[0].unit_code || '';
    }
    var same = unit && candidate.field_unit && _normalizeOperatorUnit(unit) === _normalizeOperatorUnit(candidate.field_unit);
    // V6.9 I2：位号表登记的单位换算是已发布的正式依据（已按已登记换算核过），单位不同即按换算处理
    var action = unit && candidate.field_unit
      ? (same ? 'DIRECT' : (decision.method === 'TAG_LIST_EXACT' ? 'CONVERT' : ''))
      : '';
    return { candidate_index: index, source_unit: unit, unit_action: action };
  }

  // 预选规则：只在系统确有依据时预选，其余留给人判断——系统不瞎猜。
  // 名称 / 位号 / 登记别名必须唯一命中；数值范围排名只供人工参考。
  function _seedDefaultChoices() {
    var seedPreview = _mappingPreview();
    var plan = seedPreview && seedPreview.automaticMapping && seedPreview.automaticMapping.plan;
    if (!plan) return;
    plan.decisions.forEach(function (decision) {
      if (decision.disposition !== 'NEEDS_CONFIRMATION' || _tsChoices[decision.raw_tag]) return;
      var cands = decision.candidates || [];
      if (!cands.length) return;
      var named = ['NORMALIZED_TAG', 'FIELD_NAME', 'FIELD_ALIAS', 'TAG_LIST_EXACT'].indexOf(decision.method) >= 0;
      var leads = named && cands.length === 1;
      if (leads) _tsChoices[decision.raw_tag] = _choiceForCandidate(decision, 0);
    });
    // V6.9 I2 / R31：本工艺有位号表时，表里没有的列默认「以后再说」（原值保存、不挡导入，可以改）；
    // 没有位号表时不这样做——否则第一份文件会悄悄什么都不导。
    var tagListActive = _mode !== 'LIMS' && plan.tag_list_active === true;
    if (tagListActive) {
      plan.decisions.forEach(function (decision) {
        if (decision.disposition === 'NEEDS_CONFIRMATION' && !_tsChoices[decision.raw_tag]) _tsChoices[decision.raw_tag] = { defer: true };
      });
    }
  }

  /** V6.9 I2：样例值与走势（让人凭数值判断这一列是什么）。 */
  function _sampleTrendHtml(decision) {
    var first = (decision.candidates || [])[0];
    var values = (first && first.sample_values || []).map(function (v) { return parseFloat(v); }).filter(function (v) { return isFinite(v); });
    if (!values.length) return '';
    var min = Math.min.apply(null, values), max = Math.max.apply(null, values);
    var delta = values[values.length - 1] - values[0];
    var span = Math.max(Math.abs(max), Math.abs(min), 1e-9);
    var trend = Math.abs(delta) / span < 0.02 ? t('平稳') : (delta > 0 ? t('上升') : t('下降'));
    return '<div style="margin-top:2px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
      escapeHtml(t('样例值：{v}（最小 {min}，最大 {max}，{trend}）', {
        v: values.slice(0, 4).join(' / '), min: min, max: max, trend: trend,
      })) + '</div>';
  }

  function _operatorChoicesReady(decisions) {
    return (decisions || []).every(function (decision) {
      var choice = _tsChoices[decision.raw_tag];
      if (!choice) return false;
      if (choice.skip || choice.defer) return true;
      var candidate = decision.candidates && decision.candidates[choice.candidate_index];
      if (!candidate || candidate.conflicts.length) return false;
      if (_isDimensionlessCandidate(candidate)) return true;
      if (!candidate.field_unit) return false;
      var unit = choice.source_unit || decision.source_unit || '';
      if (!unit) return false;
      var same = _normalizeOperatorUnit(unit) === _normalizeOperatorUnit(candidate.field_unit);
      return same ? choice.unit_action === 'DIRECT' : choice.unit_action === 'CONVERT';
    });
  }

  function _deferKey(tag) { return String(tag || '').normalize('NFKC').trim().toUpperCase(); }
  function _isDeferred(tag) { return _mode !== 'LIMS' && !!_tsDeferred[_deferKey(tag)]; }

  /** 时序文件里除「以后再说」以外仍待确认的列数（以后再说的列不挡第三步导入）。 */
  function _pendingConfirmationCount(plan) {
    if (!plan) return 0;
    return plan.decisions.filter(function (d) { return d.disposition === 'NEEDS_CONFIRMATION' && !_isDeferred(d.raw_tag); }).length;
  }

  /**
   * V6.9 I0①：确认按钮为什么不能点——逐行说清楚还差什么。此前 5 个置灰条件一个都不显示，
   * 负责人「全选了按钮还是灰的」就是在 31 行里找不到那几个后冒出的单位下拉。
   * 与 _operatorChoicesReady 同口径；每一行原因可点击跳到那一行。
   */
  function _operatorRowBlocker(decision) {
    var choice = _tsChoices[decision.raw_tag];
    if (!choice) return t('还没选对应的参数');
    if (choice.skip || choice.defer) return '';
    var candidate = decision.candidates && decision.candidates[choice.candidate_index];
    if (!candidate) return t('还没选对应的参数');
    if (candidate.conflicts.length) return t('所选参数与这一列冲突，请换一个');
    if (_isDimensionlessCandidate(candidate)) return '';
    if (!candidate.field_unit) return t('所选参数没有登记单位，请换一个或选不导入');
    var unit = choice.source_unit || decision.source_unit || '';
    if (!unit) return t('还没选源文件里的单位');
    var same = _normalizeOperatorUnit(unit) === _normalizeOperatorUnit(candidate.field_unit);
    if (same) return choice.unit_action === 'DIRECT' ? '' : t('还没选单位处理方式');
    if (choice.unit_action === 'STOP') return t('选了停止本次导入');
    return choice.unit_action === 'CONVERT' ? '' : t('单位与参数不一致，还没选怎么处理');
  }

  function _confirmBlockersHtml(activePreview, decisions) {
    if (_tsMappingConfirming) return '';
    var items = [];
    var plan = activePreview && activePreview.automaticMapping && activePreview.automaticMapping.plan;
    if (!plan) items.push({ text: t('系统还没生成对应方案，请重新选择文件') });
    else if (plan.summary.blocked !== 0) items.push({ text: t('有 {n} 列被阻断，需要先按下方说明处理', { n: plan.summary.blocked }) });
    (decisions || []).forEach(function (decision, rowIndex) {
      var why = _operatorRowBlocker(decision);
      if (why) items.push({ text: decision.raw_tag + '：' + why, row: rowIndex });
    });
    if (!items.length) return '';
    var shown = items.slice(0, 8);
    return '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--warning,var(--color-legacy-d97706));line-height:1.7">' +
      escapeHtml(t('还差 {n} 项才能确认：', { n: items.length })) +
      shown.map(function (it) {
        return it.row == null
          ? '<div>' + escapeHtml(it.text) + '</div>'
          : '<div><button type="button" class="gw-btn gw-btn-sm" style="margin-top:2px" ' + gwAction('op.gotoConfirmRow', String(it.row)) + '>' + escapeHtml(it.text) + '</button></div>';
      }).join('') +
      (items.length > shown.length ? '<div>' + escapeHtml(t('…另有 {n} 项', { n: items.length - shown.length })) + '</div>' : '') +
    '</div>';
  }

  function _normalizeOperatorUnit(value) {
    return String(value || '').trim().toLowerCase()
      .replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, '')
      .replace(/²/g, '2').replace(/³/g, '3');
  }

  /**
   * V6.7 J15：文本编码告知。
   *
   * 国内 DCS/MES 导出的 CSV 绝大多数是 GBK。适配器会自动嗅探并改用 GBK 解码，
   * 但**必须把这件事说出来**：换了编码而不告诉人，和悄悄改了个单位是同一类危险，
   * 人得有机会核对中文位号是不是解对了。UTF-8 是常态，不占版面。
   */
  function _encodingNoticeHtml(pv) {
    if (!pv) return '';
    if (pv.encodingLossy) {
      return '<br><span style="color:var(--danger,var(--color-legacy-dc2626))">' +
        escapeHtml(t('文件编码无法识别，中文可能已经乱码。请用记事本或 Excel 另存为 UTF-8 后重新导入。')) + '</span>';
    }
    if (pv.encoding === 'gbk') {
      return '<br><span style="color:var(--warning,var(--color-legacy-d97706))">' +
        escapeHtml(t('文件编码：GBK（已自动按 GBK 解码）。请核对上方位号中的中文是否正确。')) + '</span>';
    }
    return _readRecipeHtml(pv);
  }

  /**
   * V6.9 I1：读法一行人话 + 需要人定的两件事（多工作表选哪张、有歧义的日期按什么顺序读）。
   * 读法与正式导入同一判定：这里显示什么，导入就按什么读。认不出的时间写法指名示例值，第三步不放行。
   */
  function _readRecipeHtml(pv) {
    if (!pv) return '';
    var html = '';
    if (Array.isArray(pv.sheetNames) && pv.sheetNames.length > 1) {
      html += '<br><label style="display:inline-flex;align-items:center;gap:6px">' + escapeHtml(t('工作表')) + ' ' +
        gwSelect({ id: 'opSheetSelect', value: pv.sheetName || pv.sheetNames[0],
          options: pv.sheetNames.map(function (name) { return { value: name, label: name }; }),
          attrs: gwAction.on('change', 'op.setSheet') }) + '</label>';
    }
    var rr = pv.readRecipe;
    if (!rr) return html;
    if (rr.summary) html += '<br>' + escapeHtml(t('读法：{s}', { s: rr.summary }));
    if (rr.time && rr.time.ambiguous) {
      html += '<br><label style="display:inline-flex;align-items:center;gap:6px;color:var(--warning,var(--color-legacy-d97706))">' +
        escapeHtml(t('日期写法有歧义，请选一次（同一来源以后会记住）')) + ' ' +
        gwSelect({ id: 'opDateOrder', value: _tsDateOrder || '', options: [
          { value: '', label: t('请选择日期写法') },
          { value: 'DMY', label: t('日/月/年（06/01/2026 = 2026年1月6日）') },
          { value: 'MDY', label: t('月/日/年（06/01/2026 = 2026年6月1日）') },
        ], attrs: gwAction.on('change', 'op.setDateOrder') }) + '</label>';
    } else if (rr.problem) {
      html += '<br><span style="color:var(--danger,var(--color-legacy-dc2626))">' + escapeHtml(rr.problem.message) + '</span>';
    }
    return html;
  }

  /** 读法有问题（认不出的时间写法、日期顺序未选）时第三步不放行。 */
  function _readRecipeBlocks(pv) {
    return !!(pv && pv.readRecipe && pv.readRecipe.problem);
  }
  function _sampleText(values) {
    if (!Array.isArray(values) || !values.length) return t('暂无样例值');
    return values.slice(0, 3).map(function (v) { return v == null ? '-' : String(v); }).join(' / ');
  }

  /**
   * V6.7 K3：阻断原因 → 一次性解除路径。
   *
   * 首客验收实测：同一份 DCS 文件反复导入，阻断原因三次演进（未命中来源档案 →
   * 候选不唯一 → 缺表头强指纹），每条文案都**精确说明了缺什么，却没有一条告诉用户去哪补**，
   * 而正确入口藏在默认收起的「高级数据工具」里。执行方首次也误判成"逐条点 31 次提交
   * 管理员处理"，真实用户更可能直接放弃。
   *
   * 判据走 `reason.code`（服务端 `AutomaticMappingReasonCode` 枚举）而不是中文文案匹配——
   * 文案随时会改，匹配中文的写法迟早悄悄失效。
   *
   * 这不违反本模块"不越权创建系统真相"的设计边界：跳过去之后该页自身仍有管理员校验，
   * 非管理员只会看到「仅管理员可用」。这里只负责**告诉人路在哪**，不代人做决定。
   */
  function _remedyHtml(decisions) {
    var codes = {};
    (decisions || []).forEach(function (d) {
      if (d && d.reason && d.reason.code) codes[d.reason.code] = true;
    });
    var isAdmin = (typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role === 'admin');
    var items = [];
    if (codes.SOURCE_PROFILE_NOT_MATCHED || codes.SOURCE_PROFILE_AMBIGUOUS) {
      items.push({
        text: t('这份文件还没有对应的已发布来源档案。登记并发布一次之后，同来源的后续文件会自动复用，不必重复配置。'),
        label: t('去登记来源档案'), tab: 'onboarding',
      });
    }
    if (codes.SOURCE_PROFILE_STRONG_FINGERPRINT_REQUIRED) {
      // B2：这一条不是"去别处补配置"，而是就地认领——指纹是本次文件的**客观事实**，
      // 不是需要人去想的政策，所以不该把人赶到另一个页面重填一遍。
      var remedyPreview = _mappingPreview();
      var cands = (remedyPreview && remedyPreview.automaticMapping && remedyPreview.automaticMapping.plan
        && remedyPreview.automaticMapping.plan.source_profile_candidates) || [];
      if (cands.length === 1) {
        items.push({
          text: t('来源档案「{name}」还没有记住这份表头的样子。认领一次之后，同结构的文件都会自动匹配到它。', {
            name: cands[0].source_system_name || cands[0].source_system_code,
          }),
          label: t('认领当前表头'), action: 'op.bindFingerprint',
        });
      } else {
        items.push({
          text: t('有 {n} 个来源档案都可能对应这份文件，系统不替你选。请先到数据源接入配置中停用不再使用的档案，或收窄它们的文件名规则。', { n: cands.length }),
          label: t('去数据源接入配置'), tab: 'onboarding',
        });
      }
    }
    if (codes.NO_CANDIDATE_FIELD) {
      // V6.8 B3 补：本工艺字段字典里没有任何可选字段——这是工艺资产缺口，不是来源档案问题。
      items.push({
        text: t('本工艺的字段字典里没有可选的候选字段，需要管理员先在工艺组态中补充字段定义；也可以在确认时把该列选为不导入。'),
        label: t('去工艺组态补字段'), action: 'op.gotoProcessGraph',
      });
    }
    if (codes.UNMAPPED_TAG || codes.TARGET_FIELD_NOT_FOUND) {
      items.push({
        // V6.9 I0：「位号映射」页签是旧全局表，新导入不读它；来源的映射规则在「数据源接入配置」里改。
        text: t('有位号还没有对应的字段，需要在该来源的映射规则里补上对应。'),
        label: t('去数据源接入配置补对应'), tab: 'onboarding',
      });
    }
    // V6.7 J8：**每一类会阻断的原因都必须给得出下一步**。
    // K3 那一轮只覆盖了来源档案与未映射三类，剩下七类阻断码依旧「精确说明缺什么、
    // 不说去哪补」——正是 J8 记的那个症结，只是换了几个码。这里按原因码逐类补齐。
    // ⚠ 判据在门里是**从服务端 `AutomaticMappingReasonCode` 枚举现算覆盖面**的：
    // 以后新增一个阻断码而没在这里给路径，门会指名是哪个码没有下一步。
    if (codes.DUPLICATE_RAW_TAG) {
      // 这一类不是"去别处补配置"：重复列是文件本身的问题，系统不能替人决定用哪一列。
      items.push({
        text: t('这份文件里有重复的位号或重复的列，系统无法确定该用哪一列。请在源文件中去重或改名后重新导入。'),
        label: t('重新选择文件'), action: 'op.startOver',
      });
    }
    if (codes.AMBIGUOUS_MATCH) {
      items.push({
        text: t('同一个来源列对应多个候选字段，系统不替你选。请在数据源接入配置里为这些位号指定唯一目标字段。'),
        label: t('去指定唯一字段'), tab: 'onboarding',
      });
    }
    if (codes.DETERMINISTIC_RULE_CONFLICT) {
      items.push({
        text: t('来源档案的精确映射与受控模板的精确映射对同一位号给出了不同答案。请在数据源接入配置里确认以哪一份为准。'),
        label: t('去确认映射规则'), tab: 'onboarding',
      });
    }
    if (codes.UNIT_CONFLICT || codes.DIMENSION_CONFLICT) {
      items.push({
        text: t('来源单位与目标字段的单位（或量纲）不兼容。请在数据源接入配置里改正该位号的对应与来源单位，或核对目标字段的单位是否登记正确。'),
        label: t('去核对单位与换算'), tab: 'onboarding',
      });
    }
    if (codes.PROCESS_CONFLICT) {
      items.push({
        text: t('候选字段属于其他工艺。请先把顶部的工艺范围切到该字段所属的工艺，或在数据源接入配置里改用本工艺的字段。'),
        label: t('去数据源接入配置核对工艺'), tab: 'onboarding',
      });
    }
    if (codes.TAG_LIST_CONFLICT) {
      // V6.9 I2：位号表与报表此前确认的对应不一致——系统不替人选，指出两边都在哪里改
      items.push({
        text: t('工厂位号表与这份报表此前确认的对应不一致，系统不替你选。请核对哪一边是对的，在数据源接入配置里撤销错的那一版（位号表或这份报表的映射）。'),
        label: t('去数据源接入配置核对'), tab: 'onboarding',
      });
    }
    if (codes.UNBOUND_FIELD) {
      items.push({
        text: t('候选字段还没有绑定到当前工艺的图谱节点上。绑定之后它才能参与自动映射。'),
        label: t('去工艺图谱绑定测点'), action: 'op.gotoProcessGraph',
      });
    }
    if (!items.length) return '';
    return '<div class="data-panel" style="margin-top:8px;padding:10px 12px;border-left:3px solid var(--accent)">' +
      '<div style="font-size:calc(12px*var(--font-scale));font-weight:600">' + escapeHtml(t('怎么解除这些阻断')) + '</div>' +
      items.map(function (it) {
        return '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
          escapeHtml(it.text) + ' ' +
          (isAdmin
            ? '<button class="gw-btn gw-btn-sm" ' + (it.action && _bindingFingerprint ? 'disabled ' : '') + (it.action ? gwAction(it.action) : gwAction('dg.switchTab', it.tab)) + '>' + escapeHtml(it.action && _bindingFingerprint ? t('正在保存来源表头…') : it.label) + '</button>'
            : '<span style="color:var(--text-muted)">' + escapeHtml(t('（需管理员配置）')) + '</span>') +
        '</div>';
      }).join('') +
    '</div>';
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
        ? '<span class="gw-tag tag-done">' + escapeHtml(t('已标记 · 请联系管理员处理')) + '</span>'
        : '<button class="gw-btn" ' + gwAction('op.escalate', key) + '>' + escapeHtml(t('标记待管理员处理')) + '</button>';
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
      // 解除路径只在「已阻断」这一段给出一次（showCandidates=true 是「需确认」，
      // 那批本来就能在原地处理，不需要跳出去）。
      (showCandidates ? '' : _remedyHtml(decisions)) +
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
        ? '<span class="gw-tag tag-done">' + escapeHtml(t('已标记 · 请联系管理员处理')) + '</span>'
        : '<button class="gw-btn" ' + gwAction('op.escalateFacts') + '>' + escapeHtml(t('标记待管理员处理')) + '</button>';
      body += '<div style="margin-top:6px">' +
        '<div style="font-size:calc(12px*var(--font-scale));font-weight:600">' + escapeHtml(t('以下问题导致本次文件无法整体导入')) + '</div>' +
        rows + '<div style="margin-top:6px">' + btn + '</div>' +
      '</div>';
    }
    return body;
  }

  // ── 步骤 3：只处理例外后确认 ─────────────────────────────────────────────
  function _canShowStep3() {
    if (_mode === 'TIMESERIES') {
      if (_tsReport) return true;
      var automatic = _tsPreview && _tsPreview.automaticMapping;
      var plan = automatic && automatic.plan;
      return !!(automatic && automatic.status === 'READY' && plan
        && plan.summary.blocked === 0 && _pendingConfirmationCount(plan) === 0 && !_readRecipeBlocks(_tsPreview));
    }
    if (_mode === 'LIMS') {
      if (_limsReport) return true;
      var limsAutomatic = _limsPreview && _limsPreview.automaticMapping;
      var limsPlan = limsAutomatic && limsAutomatic.plan;
      return !!(limsAutomatic && limsAutomatic.status === 'READY' && limsPlan
        && limsPlan.summary.blocked === 0 && limsPlan.summary.needs_confirmation === 0);
    }
    if (_mode === 'FACTS') return !!(_factsResult || (_factsPreview && _factsPreview.canCommit));
    return false;
  }

  function _step3Html() {
    if (_mode === 'TIMESERIES') return _stepShellHtml(3, t('确认导入'), _tsConfirmHtml());
    if (_mode === 'LIMS') return _stepShellHtml(3, t('确认导入'), _limsConfirmHtml());
    if (_mode === 'FACTS') return _stepShellHtml(3, t('确认导入'), _factsConfirmHtml());
    return '';
  }

  function _tsConfirmHtml() {
    if (_tsReport) return _tsReceiptHtml();
    return '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);margin-bottom:8px">' +
      escapeHtml(t('将按已确认的来源表头、单位和时区写入本次导入。')) + '</div>' +
    '<button class="gw-btn primary" ' + (_tsImporting ? 'disabled' : '') + ' ' + gwAction('op.confirmImport') + '>' +
      escapeHtml(_tsImporting ? t('导入中…') : t('确认导入')) +
    '</button>';
  }

  function _tsReceiptHtml() {
    var rep = _tsReport;
    var unmapped = Object.prototype.hasOwnProperty.call(rep, 'unmappedTagCount') ? rep.unmappedTagCount : rep.unmappedTags ? rep.unmappedTags.length : 0;
    return '<div style="border:1px solid var(--success,var(--color-legacy-16a34a));border-radius:8px;padding:10px 12px">' +
      '<div style="font-weight:600;color:var(--success,var(--color-legacy-16a34a));margin-bottom:6px">' +
        escapeHtml(rep.duplicateImportedAt
          ? t('该文件已导入过（回执 #{id}，{time}），以下操作基于这份已有回执', { id: rep.batchId, time: formatUtcDate(rep.duplicateImportedAt) })
          : t('导入完成（回执 #{id}）', { id: rep.batchId })) + '</div>' +
      '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        escapeHtml(t('入库样本点 {n} 个', { n: rep.insertedSamples == null ? t('未知') : rep.insertedSamples })) + '<br>' +
        escapeHtml(t('未映射位号 {n} 个', { n: unmapped == null ? t('未知') : unmapped })) +
      '</div>' +
      (rep.collapsedSamples > 0 ? '<div>' + escapeHtml(t('同位号同秒保留文件末值，合并 {n} 条原值。', { n: rep.collapsedSamples })) + '</div>' : '') +
      (rep.duplicateSamples > 0 ? '<div>' + escapeHtml(t('复用 {n} 条同值读数。', { n: rep.duplicateSamples })) + '</div>' : '') +
      (rep.badRows > 0 ? '<div style="color:var(--warning)">' + escapeHtml(t('已跳过 {n} 行无效数据。', { n: rep.badRows })) +
        ((rep.badRowExamples || []).length ? '<div>' + escapeHtml(rep.badRowExamples.join('；')) + '</div>' : '') + '</div>' : '') +
      (rep.conflictSamples > 0 ? '<div style="color:var(--warning)">' + escapeHtml(t('有 {n} 条读数冲突，任务按当前规范值读取。', { n: rep.conflictSamples })) + '</div>' : '') +
      (rep.qualityAssessmentError ? '<div style="color:var(--warning)">' + escapeHtml(t('导入后质量评估未完成：{reason}', { reason: rep.qualityAssessmentError })) + '</div>' : '') +
      (unmapped > 0
        ? '<div style="margin-top:8px"><button class="gw-btn" ' + gwAction('op.openUnmappedException', rep.batchId) + '>' +
            escapeHtml(t('处理未映射位号')) + '</button></div>'
        : '') +
      _taskHandoffHtml(Number(rep.batchId), 'TIMESERIES') +
      '<div style="margin-top:8px"><button class="gw-btn" ' + gwAction('op.startOver') + '>' + escapeHtml(t('继续导入下一份文件')) + '</button></div>' +
    '</div>';
  }

  // ── V6.8 S3-5：化验文件分支 ──────────────────────────────────────────────
  function _limsSummaryHtml() {
    var pv = _limsPreview;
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
    var overview = pv.summary || {};
    var range = overview.timeRange || {};
    var profileText = plan.source_profile
      ? t('已匹配来源档案：{name}', { name: plan.source_profile.source_system_name || plan.source_profile.source_system_code })
      : t('未匹配到已发布的来源档案');
    var head = '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7;margin-bottom:8px">' +
      escapeHtml(profileText) + '<br>' +
      escapeHtml(t('文件共 {records} 条化验记录，涉及 {items} 个化验项目、{samples} 个样品；采样时间 {from} 至 {to}', {
        records: Number(overview.recordCount) || 0, items: Number(overview.itemCount) || 0, samples: Number(overview.sampleCount) || 0,
        from: _handoffTime(range.from), to: _handoffTime(range.to),
      })) +
      (Array.isArray(pv.warnings) ? pv.warnings.map(function (w) {
        return '<br><span style="color:var(--warning,var(--color-legacy-d97706))">' + escapeHtml(w) + '</span>';
      }).join('') : '') +
    '</div>';
    var needsConfirm = plan.decisions.filter(function (d) { return d.disposition === 'NEEDS_CONFIRMATION'; });
    var blockedList = plan.decisions.filter(function (d) { return d.disposition === 'BLOCKED'; });
    var body = head + _countCardsHtml(s.auto_apply, s.needs_confirmation, s.blocked);
    if (s.ignored) {
      body += '<div style="margin:6px 0;font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' +
        escapeHtml(t('已按此前确认忽略 {n} 个化验项目（不导入、不询问）', { n: s.ignored })) + '</div>';
    }
    if (needsConfirm.length) body += _operatorConfirmationHtml(needsConfirm);
    if (blockedList.length) body += _decisionListHtml(t('以下化验项目已被阻断，无法自动处理'), blockedList, false);
    return body;
  }

  function _limsConfirmHtml() {
    if (_limsReport) return _limsReceiptHtml();
    var zone = !_limsPreview.previewNonce ? '' :
      '<label>' + escapeHtml(t('本文件的采样时区')) + ' ' +
      gwSelect({ id: 'opLimsTimezone', value: _limsTimezone,
        options: [{ value: '', label: t('未声明，仅采信文件内明确偏移') }].concat(
          ['Asia/Shanghai', 'Asia/Tokyo', 'UTC'].map(function (z) { return { value: z, label: z }; })),
        attrs: gwAction.on('change', 'op.setLimsTimezone') + (_limsImporting ? ' disabled' : '') }) +
      '</label><p>' + escapeHtml(t('仅在确认来源时选择。缺少可靠时区、时间冲突或原文丢失的记录可导入，但不能作为核验时间证据。')) + '</p>';
    return '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);margin-bottom:8px">' +
      escapeHtml(t('将按已确认的化验项目对应关系写入历史库；建任务时再按采样时间与时滞落到任务的产品层。')) + '</div>' +
    zone + '<button class="gw-btn primary" ' + (_limsImporting ? 'disabled' : '') + ' ' + gwAction('op.confirmLimsImport') + '>' +
      escapeHtml(_limsImporting ? t('导入中…') : t('确认导入')) +
    '</button>';
  }

  function _limsReceiptHtml() {
    var rep = _limsReport;
    return '<div style="border:1px solid var(--success,var(--color-legacy-16a34a));border-radius:8px;padding:10px 12px">' +
      '<div style="font-weight:600;color:var(--success,var(--color-legacy-16a34a));margin-bottom:6px">' +
        escapeHtml(rep.duplicateImportedAt
          ? t('该文件已导入过（回执 #{id}，{time}），以下操作基于这份已有回执', { id: rep.batchId, time: formatUtcDate(rep.duplicateImportedAt) })
          : t('导入完成（回执 #{id}）', { id: rep.batchId })) + '</div>' +
      '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        escapeHtml(t('入库化验记录 {n} 条', { n: rep.inserted == null ? t('未知') : Number(rep.inserted) })) +
      '</div>' +
      _taskHandoffHtml(Number(rep.batchId), 'LIMS') +
      '<div style="margin-top:8px"><button class="gw-btn" ' + gwAction('op.startOver') + '>' + escapeHtml(t('继续导入下一份文件')) + '</button></div>' +
    '</div>';
  }

  function _factsConfirmHtml() {
    if (_factsResult) return _factsReceiptHtml();
    var opts = FACT_SOURCE_OPTIONS.map(function (s) { return { value: s, label: factSourceLabel(s) }; });
    return '<div style="margin-bottom:8px">' +
      '<label style="font-size:calc(12px*var(--font-scale));display:flex;align-items:center;gap:4px">' + escapeHtml(t('本次数据来源')) +
        gwSelect({ id: 'opFactSource', value: _factsSourceSystem, options: opts, attrs: gwAction.on('change', 'op.setFactSource') }) +
      '</label>' +
    '</div>' +
    '<button class="gw-btn primary" ' + (_factsCommitting ? 'disabled' : '') + ' ' + gwAction('op.confirmFacts') + '>' +
      escapeHtml(_factsCommitting ? t('导入中…') : t('确认导入')) +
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
      _taskHandoffHtml(Number(res.receiptId), 'FACTS') +
      '<div style="margin-top:8px"><button class="gw-btn" ' + gwAction('op.startOver') + '>' + escapeHtml(t('继续导入下一份文件')) + '</button></div>' +
    '</div>';
  }

  function _handoffTime(value) {
    return typeof formatDate === 'function' ? formatDate(value) : String(value || '');
  }

  // S3-6：趋势条——一个关键字段的走势，所选证据时段用底色高亮。只是示意，不标数值。
  function _handoffTrendSvg(trend) {
    var points = trend && Array.isArray(trend.points) ? trend.points : [];
    if (points.length < 2) return '';
    var W = 300, H = 36, pad = 3;
    var values = points.map(function (p) { return Number(p.v); });
    var min = Math.min.apply(null, values), max = Math.max.apply(null, values);
    var range = max - min || 1;
    var xAt = function (i) { return Math.round((pad + i * (W - 2 * pad) / (points.length - 1)) * 10) / 10; };
    var yAt = function (v) { return Math.round((H - pad - (v - min) / range * (H - 2 * pad)) * 10) / 10; };
    var first = -1, last = -1;
    points.forEach(function (p, i) { if (p.in_window) { if (first < 0) first = i; last = i; } });
    var band = first >= 0
      ? '<rect x="' + escapeHtml(String(xAt(first))) + '" y="0" width="' + escapeHtml(String(Math.max(1, xAt(last) - xAt(first)))) +
        '" height="' + escapeHtml(String(H)) + '" style="fill:var(--accent-translucent)"/>'
      : '';
    var line = points.map(function (p, i) { return xAt(i) + ',' + yAt(Number(p.v)); }).join(' ');
    return '<svg viewBox="0 0 ' + escapeHtml(String(W)) + ' ' + escapeHtml(String(H)) + '" width="100%" height="' + escapeHtml(String(H)) +
      '" preserveAspectRatio="none" role="img" aria-label="' +
      escapeHtml(t('趋势条（关键测点走势），底色为所选证据时段')) + '" style="display:block;margin-top:4px;border:1px solid var(--border);border-radius:4px">' +
      band + '<polyline points="' + escapeHtml(line) + '" fill="none" style="stroke:var(--accent)" stroke-width="1.2" stroke-linejoin="round"/></svg>';
  }

  // S3-6 复核 R2：所选时段内没有样本的字段不会进任务——提交前、提交后都如实列出（只列人话名）。
  function _handoffOmittedHtml(names, beforeSubmit) {
    var list = Array.isArray(names) ? names.filter(function (n) { return String(n || '').trim(); }) : [];
    if (list.length === 0) return '';
    var text = beforeSubmit
      ? t('以下字段在所选时段内没有数据，不会补入任务：{names}。如需保留，请改为整份文件。', { names: list.join('、') })
      : t('未补入（所选时段内没有数据）：{names}', { names: list.join('、') });
    return '<div style="margin-top:4px;color:var(--warning,var(--color-legacy-d97706))">' + escapeHtml(text) + '</div>';
  }

  // S3-6：时序回执的证据时段——默认末段稳态时段，可改为整份文件；只是汇总用的时段，不是稳态窗。
  function _handoffWindowHtml(h) {
    var options = [
      { value: 'auto', label: t('末段稳态时段（推荐）') },
      { value: 'whole_file', label: t('整份文件') },
    ];
    var preview = h.preview;
    var detail;
    if (h.previewLoading) {
      detail = escapeHtml(t('正在确定证据时段…'));
    } else if (preview && preview.selection) {
      var sel = preview.selection;
      detail = escapeHtml(t('证据时段：{start} — {end}（约 {hours} 小时）', {
        start: _handoffTime(sel.start), end: _handoffTime(sel.end), hours: Math.round(Number(sel.hours) * 10) / 10,
      })) + '<br>' + escapeHtml(t(sel.hint || '')) + _handoffTrendSvg(preview.trend) +
        _handoffOmittedHtml(preview.omitted_field_names, true) +
        '<div>' + escapeHtml(t('所选时段覆盖 {n} 份来源回执（含冲突证据）。', { n: preview.source_receipt_count || 0 })) + '</div>' +
        (preview.conflict_count ? '<div style="color:var(--warning)">' + escapeHtml(t('本任务用到 {n} 个有冲突的读数。', { n: preview.conflict_count })) + '</div>' : '') +
        ((preview.excluded_counts && Object.keys(preview.excluded_counts).some(function (key) { return key.indexOf('excluded') === 0 && preview.excluded_counts[key] > 0; }))
          ? '<div>' + escapeHtml(t('有数据因来源范围或证据不完整被排除，未参与汇总。')) + '</div>' : '');
    } else {
      detail = escapeHtml(h.previewError || t('暂时读不到证据时段，请刷新后再提交。'));
    }
    return '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
      '<label style="display:flex;align-items:center;gap:6px;font-size:calc(12px*var(--font-scale));color:var(--text-primary)">' + escapeHtml(t('证据时段')) +
        gwSelect({ id: 'opHandoffWindow', value: h.windowMode || 'auto', options: options, attrs: gwAction.on('change', 'op.setHandoffWindowMode') }) +
      '</label>' +
      '<div style="margin-top:4px">' + detail + '</div>' +
      '<div style="margin-top:4px">' + escapeHtml(t('这只是汇总用的证据时段，不会创建或冒充稳态窗。')) + '</div>' +
      '<div>' + escapeHtml(t('自动选窗仍按入口文件识别，跨文件稳态段可能被切开。')) + '</div>' +
      '<button class="gw-btn" ' + gwAction('op.refreshHandoffPreview') + (h.previewLoading ? ' disabled' : '') + '>' + escapeHtml(t('刷新证据时段')) + '</button>' +
    '</div>';
  }

  function _taskHandoffHtml(batchId, kind) {
    var h = _taskHandoff || _emptyTaskHandoff();
    if (h.result) {
      return '<div style="margin-top:10px;padding:9px 10px;border-radius:6px;background:var(--bg-tertiary)">' +
        '<div style="font-weight:600">' + escapeHtml(t('已关联任务 #{id}', { id: h.result.task_id })) + '</div>' +
        '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);margin-top:4px">' + escapeHtml(h.result.task_name || '') + '</div>' +
        (h.result.linked_only
          ? '<div style="font-size:calc(11px*var(--font-scale));color:var(--warning,var(--color-legacy-d97706));margin-top:4px">' + escapeHtml(t('受控生产事实已关联回执；该类文件不含工况测点数值，分析前需有工况或化验数据。')) + '</div>'
          : '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);margin-top:4px">' + escapeHtml(t('已补入 {n} 个字段；文件来源证据仍标为未核验。', { n: h.result.added_field_count || 0 })) + '</div>') +
        (h.result.lab
          ? '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);margin-top:2px">' + escapeHtml(t('已按采样时间与时滞把 {n} 个化验项目落入任务产品层。', { n: h.result.lab.written || 0 })) + '</div>'
          : '') +
        (h.result.evidence_window
          ? '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);margin-top:2px">' + escapeHtml(t('证据时段：{start} — {end}', {
            start: _handoffTime(h.result.evidence_window.start), end: _handoffTime(h.result.evidence_window.end) })) + '</div>'
          : '') +
        _handoffOmittedHtml(h.result.omitted_field_names, false) +
      // S1-2：交接完成后直接给出口——一步「开始分析」（未就绪时会带去编辑器并列出缺项），或先看看数据
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' +
        '<button class="gw-btn primary" ' + gwAction('op.startAnalysis', h.result.task_id) + '>' + escapeHtml(t('开始分析')) + '</button>' +
        '<button class="gw-btn" ' + gwAction('op.viewTaskData', h.result.task_id) + '>' + escapeHtml(t('先看看数据')) + '</button>' +
      '</div>' +
      '</div>';
    }
    var buttons = !h.mode
      ? '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' +
        '<button class="gw-btn" ' + gwAction('bc.open', batchId) + '>' + escapeHtml(t('查看与修改对应')) + '</button>' +
        '<button class="gw-btn primary" ' + gwAction('op.openTaskHandoff', 'create', batchId, kind) + '>' + escapeHtml(t('用这份数据建任务')) + '</button>' +
        '<button class="gw-btn" ' + gwAction('op.openTaskHandoff', 'attach', batchId, kind) + '>' + escapeHtml(t('补进已有任务')) + '</button>' +
      '</div>'
      : '';
    if (!h.mode) return buttons;
    var taskName = _fileName.replace(/\.[^.]+$/, '').slice(0, 175) + ' · 文件分析';
    var taskOptions = (h.tasks || []).map(function (task) {
      return { value: String(task.id), label: `${task.task_name || task.task_code || ('任务 #' + task.id)} · ${task.task_code || task.id}` };
    });
    var body = '<div style="margin-top:10px;padding:10px;border:1px solid var(--border);border-radius:7px">' +
      '<div style="font-weight:600;margin-bottom:6px">' + escapeHtml(t(h.mode === 'create' ? '新任务会自动带入以下信息' : '补入已有任务')) + '</div>' +
      '<div style="font-size:calc(11px*var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        escapeHtml(t('工艺：{process}', { process: _processLabel(_process) })) + '<br>' +
        (h.mode === 'create'
          ? escapeHtml(t('任务名：{name}；默认负责人和执行人为当前登录人', { name: taskName }))
          : escapeHtml(t('只列出当前账号可编辑的草稿任务')) ) +
      '</div>' +
      (kind === 'FACTS'
        ? '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--warning,var(--color-legacy-d97706))">' + escapeHtml(t('受控生产事实会关联回执，不会伪装成工况测点数值。')) + '</div>'
        : kind === 'LIMS'
          ? '<div style="margin-top:6px;font-size:calc(11px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('化验值按采样时间与各项目的时滞落到任务的产品层；不取末段稳态时段，也不会创建稳态窗。')) + '</div>'
          : _handoffWindowHtml(h)) +
      (h.mode === 'attach'
        ? '<div style="margin-top:8px">' + (h.loading
          ? escapeHtml(t('正在读取可编辑的草稿任务…'))
          : gwSelect({ id: 'opHandoffTask', value: h.taskId, options: taskOptions, placeholder: t('请选择草稿任务'), attrs: gwAction.on('change', 'op.setHandoffTask') })) + '</div>'
        : '') +
      (h.mode === 'attach' && !h.loading && !h.taskId
        ? '<div role="status" data-handoff-missing-task style="margin-top:6px;color:var(--warning)">' +
          escapeHtml(taskOptions.length ? t('请先选择要补入的草稿任务。') : t('没有可编辑的草稿任务，请用这份数据创建新任务。')) + ' ' +
          (taskOptions.length
            ? '<button class="gw-btn" ' + gwAction('op.focusHandoffTask') + '>' + escapeHtml(t('选择草稿任务')) + '</button>'
            : '<button class="gw-btn" ' + gwAction('op.openTaskHandoff', 'create', batchId, kind) + '>' + escapeHtml(t('用这份数据建任务')) + '</button>') + '</div>'
        : '') +
      '<label style="display:block;margin-top:8px;font-size:calc(12px*var(--font-scale))">' + escapeHtml(t('分析目的')) +
        '<textarea class="gw-input" rows="2" maxlength="1000" style="display:block;width:100%;margin-top:4px;resize:vertical" ' + gwAction.on('input', 'op.setHandoffPurpose') + '>' + escapeHtml(h.purpose || '') + '</textarea>' +
      '</label>' +
      (h.error ? '<div style="margin-top:6px;color:var(--danger,var(--color-legacy-dc2626));font-size:calc(11px*var(--font-scale))">' + escapeHtml(h.error) + '</div>' : '') +
      '<div style="display:flex;gap:8px;margin-top:8px">' +
        '<button class="gw-btn primary" ' + ((h.saving || h.loading || h.previewLoading || (h.mode === 'attach' && !h.taskId)) ? 'disabled ' : '') + gwAction('op.submitTaskHandoff', batchId, kind) + '>' + escapeHtml(h.saving ? t('保存中…') : t(h.mode === 'create' ? '创建任务' : '补入任务')) + '</button>' +
        '<button class="gw-btn" ' + (h.saving ? 'disabled ' : '') + gwAction('op.cancelTaskHandoff') + '>' + escapeHtml(t('取消')) + '</button>' +
      '</div>' +
    '</div>';
    return body;
  }

  // ── 动作 ─────────────────────────────────────────────────────────────────
  gwRegisterActions({
    'op.focusHandoffTask': function () { var el = document.getElementById('opHandoffTask'); if (el) { if (el.scrollIntoView) el.scrollIntoView({ block: 'center' }); el.focus(); } },
    'op.refreshHandoffPreview': function () { return _loadHandoffPreview(); },
    'op.setProcess': async function (el) {
      var prevHandoff = (_handoffMeta && _filePath) ? {
        filePath: _filePath,
        fileName: _fileName,
        category: _handoffMeta.category,
        fromSmartDrop: _handoffMeta.fromSmartDrop,
      } : null;
      _process = (el && el.value) ? el.value : '';
      _clearReceiptRecovery();
      _resetFile();
      if (prevHandoff) {
        // B1-4：从一拖即喂携带文件进入时，切换/选择工艺不丢失已选文件路径，选定后自动拉起预览。
        _handoffMeta = prevHandoff;
        _filePath = prevHandoff.filePath;
        _fileName = prevHandoff.fileName;
        if (_process) {
          _classifying = true;
          _paint();
          await _startHandoffPreview();
          _classifying = false;
        }
      }
      _paint();
    },
    'op.backToSmartDrop': function () {
      var meta = _handoffMeta ? { filePath: _filePath, fileName: _fileName, category: _handoffMeta.category } : { filePath: _filePath, fileName: _fileName, category: '' };
      if (_onBackToSmartDrop) _onBackToSmartDrop(meta);
    },

    'op.setLimsTimezone': function (el) {
      if (!_limsImporting && _currentLims(_limsOwner) && _limsPreview && _limsPreview.previewNonce) {
        _limsTimezone = el && ['Asia/Shanghai', 'Asia/Tokyo', 'UTC'].indexOf(el.value) >= 0 ? el.value : '';
      }
    },
    'op.setTimezone': function (el) { _tsTimezone = (el && el.value) || 'Asia/Shanghai'; },
    'op.setSheet': async function (el) {
      _tsSheet = (el && el.value) || null;
      _tsChoices = Object.create(null);
      await _runTimeseriesPreview();
      _paint();
    },
    'op.setDateOrder': async function (el) {
      _tsDateOrder = (el && (el.value === 'DMY' || el.value === 'MDY')) ? el.value : null;
      await _runTimeseriesPreview();
      _paint();
    },
    'op.toggleUnitsConfirmed': function (el) { _tsUnitsConfirmed = !!(el && el.checked); },
    'op.setCandidate': function (rawTag, el) {
      var decision = _operatorDecision(rawTag);
      if (!decision) return;
      if (el && el.value === 'ALL') {
        _tsShowAll[rawTag] = true;
        _paint();
        return;
      }
      if (el && el.value === 'SKIP') {
        _tsChoices[rawTag] = { skip: true };
      } else if (el && el.value === 'LATER' && _mode !== 'LIMS') {
        _tsChoices[rawTag] = { defer: true };
      } else {
        var index = parseInt(el && el.value, 10);
        _tsChoices[rawTag] = isFinite(index) ? _choiceForCandidate(decision, index) : { candidate_index: -1, source_unit: '', unit_action: '' };
      }
      _refreshMappingStopped();
      _paint();
    },
    'op.setSourceUnit': function (rawTag, el) {
      var decision = _operatorDecision(rawTag);
      var choice = _tsChoices[rawTag];
      var candidate = decision && choice && decision.candidates && decision.candidates[choice.candidate_index];
      if (!decision || !choice || !candidate) return;
      var sourceUnit = (el && el.value) || '';
      var same = candidate.field_unit && _normalizeOperatorUnit(sourceUnit) === _normalizeOperatorUnit(candidate.field_unit);
      _tsChoices[rawTag] = { candidate_index: choice.candidate_index, source_unit: sourceUnit, unit_action: same ? 'DIRECT' : '' };
      _refreshMappingStopped();
      _paint();
    },
    'op.setUnitAction': function (rawTag, el) {
      var choice = _tsChoices[rawTag];
      if (!choice) return;
      choice.unit_action = (el && el.value) || '';
      _refreshMappingStopped();
      _paint();
    },
    'op.setFactSource': function (el) { _factsSourceSystem = (el && el.value) || FACT_SOURCE_OPTIONS[0]; },

    // V6.7 J7：这两条提示**不得**用「已记录 / 等待处理」这类系统完成态措辞。
    // 本面板刻意不写库（设计边界：操作员面板不得越权创建系统真相），标记只活在本次会话里，
    // 刷新页面即失、管理员侧永远不会出现这条。说成「已记录」用户会合理推断系统生成了待办。
    // 措辞必须同时表达**本地性**与**下一步该找谁**。
    'op.escalate': function (key) {
      _escalated[key] = true;
      showToast(t('已在本页标记（仅本次会话，不会生成系统待办）。请联系管理员在高级数据工具中处理后重新导入本文件；本面板不会自动创建字段定义或单位换算。'), 'info');
      _paint();
    },

    'op.escalateFacts': function () {
      _escalated.facts = true;
      showToast(t('已在本页标记（仅本次会话，不会生成系统待办）。请联系管理员核实该文件后重新导入；本面板不会跳过坏行强行导入。'), 'info');
      _paint();
    },

    'op.startOver': function () {
      _clearReceiptRecovery();
      _resetFile();
      _paint();
    },

    'op.openTaskHandoff': function (mode, batchId, kind) { _openTaskHandoff(mode, batchId, kind); },
    'op.setHandoffTask': function (el) {
      _taskHandoff.taskId = el && el.value ? String(el.value) : '';
      _persistReceiptDraft();
      _paint();
    },
    'op.setHandoffPurpose': function (el) {
      _taskHandoff.purpose = String(el && el.value || '');
      _persistReceiptDraft();
    },
    'op.setHandoffWindowMode': function (el) {
      _taskHandoff.windowMode = el && el.value === 'whole_file' ? 'whole_file' : 'auto';
      _persistReceiptDraft();
      return _loadHandoffPreview();
    },
    'op.submitTaskHandoff': function (batchId, kind) { _submitTaskHandoff(batchId, kind); },
    'op.cancelTaskHandoff': function () {
      _taskHandoff = _emptyTaskHandoff();
      _persistReceiptDraft();
      _paint();
    },

    // J8：UNBOUND_FIELD 的下一步在另一个页面（工艺图谱），不是本页的 tab。
    // 必须注册成真 action——按钮在 DOM 里却没有处理器，表现为"点了没反应"。
    'op.gotoProcessGraph': function () {
      if (typeof switchPage === 'function') switchPage('page-process-graph');
    },

    'op.openUnmappedException': function (batchId) {
      if (window.GwExceptionDrawer && typeof window.GwExceptionDrawer.open === 'function') {
        window.GwExceptionDrawer.open('UNMAPPED_TAG', { batchId: parseInt(String(batchId), 10) });
      }
    },

    'op.startAnalysis': function (taskId) {
      var id = parseInt(String(taskId), 10);
      if (isFinite(id) && typeof window.startTaskAnalysis === 'function') window.startTaskAnalysis(id);
    },
    'op.viewTaskData': function (taskId) {
      var id = parseInt(String(taskId), 10);
      if (isFinite(id) && typeof window.openTaskDataEditor === 'function') window.openTaskDataEditor(id);
    },
    'op.bindFingerprint': function () { _bindFingerprint(); },
    'op.pickFile': function () { _pickFile(); },
    'op.pickLimsFile': function () { _pickLimsFile(); },
    'op.confirmLimsImport': function () { _confirmLimsImport(); },
    'op.confirmOperatorMappings': function () { _confirmOperatorMappings(); },
    'op.openTagList': function () {
      if (!window.GwTagListImport) return;
      window.GwTagListImport.open({
        processCode: _process,
        onDone: async function () { _tsChoices = Object.create(null); await _runTimeseriesPreview(); _paint(); },
      });
    },
    'op.gotoConfirmRow': function (row) {
      var target = document.getElementById('opConfirmRow_' + String(row));
      if (target && target.scrollIntoView) target.scrollIntoView({ block: 'center' });
      var sel = document.getElementById('opCandidate_' + String(row));
      if (sel && sel.focus) sel.focus();
    },
    'op.confirmImport': function () { _confirmImport(); },
    'op.confirmFacts': function () { _confirmFacts(); },
  });

  async function _pickFile() {
    if (!_process || _classifying) return;
    var r = null;
    try { r = await window.api.historian.pickFile(); } catch (e) { r = null; }
    if (!r || !r.ok || !r.data) return;
    _clearReceiptRecovery();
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
      var previewOpts = { automaticMapping: { processCode: _process, operatorConfirmation: true } };
      if (_tsDateOrder) previewOpts.dateOrder = _tsDateOrder;
      if (_tsSheet !== null) previewOpts.sheet = _tsSheet;
      r = await window.api.historian.previewFile(_filePath, previewOpts);
    } catch (e) { r = null; }
    if (!r || !r.ok) {
      _classifyError = gwApiErr(r, t('预览失败，请重新选择文件。'));
      return;
    }
    _tsPreview = r.data;
    _mode = 'TIMESERIES';
    if (_tsPreview && _tsPreview.duplicate) {
      var duplicate = _tsPreview.duplicate;
      _tsReport = { batchId:duplicate.batchId, insertedSamples:duplicate.insertedSamples, unmappedTagCount:duplicate.unmappedTagCount, duplicateImportedAt:duplicate.importedAt };
      _persistReceiptDraft();
      return;
    }
    var automatic = _tsPreview && _tsPreview.automaticMapping;
    var plan = automatic && automatic.plan;
    if (plan && plan.source_profile && plan.source_profile.default_timezone) {
      _tsTimezone = plan.source_profile.default_timezone;
    }
    if (automatic && automatic.status === 'READY' && plan
      && plan.summary.blocked === 0 && plan.summary.needs_confirmation === 0) {
      _tsUnitsConfirmed = true;
    }
    _seedDefaultChoices();
  }

  function _operatorDecision(rawTag) {
    var decisionPreview = _mappingPreview();
    var plan = decisionPreview && decisionPreview.automaticMapping && decisionPreview.automaticMapping.plan;
    var items = plan && plan.decisions || [];
    for (var i = 0; i < items.length; i++) if (items[i].raw_tag === rawTag) return items[i];
    return null;
  }

  function _refreshMappingStopped() {
    _tsMappingStopped = Object.keys(_tsChoices).some(function (key) {
      return _tsChoices[key] && _tsChoices[key].unit_action === 'STOP';
    });
  }

  async function _confirmOperatorMappings() {
    var currentPreview = _mappingPreview();
    var owner = _limsOwner;
    var automatic = currentPreview && currentPreview.automaticMapping;
    var plan = automatic && automatic.plan;
    if (_tsMappingConfirming || !plan || automatic.status !== 'READY' || plan.summary.blocked > 0) return;
    var decisions = plan.decisions.filter(function (decision) { return decision.disposition === 'NEEDS_CONFIRMATION'; });
    if (!_operatorChoicesReady(decisions)) {
      showToast(t('请为每个待确认列选择字段、来源单位和处理方式'), 'error');
      return;
    }
    if (_tsMappingStopped) {
      showToast(t('已选择停止，本次文件不会写入映射或导入'), 'info');
      return;
    }
    var token = await _requestToken();
    if (!token) return;
    if ((owner || _mode === 'LIMS') && (!_currentLims(owner) || _mappingPreview() !== currentPreview || _tsMappingConfirming)) return;
    var choices = decisions.map(function (decision) {
      var choice = _tsChoices[decision.raw_tag];
      if (choice.skip) return { raw_tag: decision.raw_tag, skip: true };
      if (choice.defer) return { raw_tag: decision.raw_tag, defer: true };
      var candidate = decision.candidates && decision.candidates[choice.candidate_index];
      if (_isDimensionlessCandidate(candidate)) return { raw_tag: decision.raw_tag, candidate_index: choice.candidate_index };
      return {
        raw_tag: decision.raw_tag,
        candidate_index: choice.candidate_index,
        source_unit: choice.source_unit || decision.source_unit,
        unit_action: choice.unit_action,
      };
    });
    var hasAutoApply = plan.summary.auto_apply > 0;
    if (!hasAutoApply && choices.every(function (choice) { return choice.skip || choice.defer; })) {
      showToast(t('所有列都选择了不导入或以后再说，本次文件没有可导入的数据'), 'error');
      return;
    }
    _tsMappingConfirming = true;
    _paint();
    var r = null;
    var confirmPayload = {
      file_path: _filePath,
      sheet: (_mode !== 'LIMS' && _tsPreview && _tsPreview.sheetName) ? _tsPreview.sheetName : undefined,
      process_code: _process,
      default_timezone: _tsTimezone,
      choices: choices,
    };
    try {
      r = _mode === 'LIMS'
        ? await window.api.limsImport.confirmOperatorMappings(confirmPayload, token)
        : await window.api.sourceProfile.confirmOperatorMappings(confirmPayload, token);
    } catch (e) { r = null; }
    if ((owner || _mode === 'LIMS') && (!_currentLims(owner) || _mappingPreview() !== currentPreview)) return;
    _tsMappingConfirming = false;
    if (!r || !r.ok || !r.data || !r.data.preview) {
      showToast(gwApiErr(r, t('保存映射确认失败')), 'error');
      _paint();
      return;
    }
    if (_mode === 'LIMS') {
      _limsTimezone = '';
      _limsPreview = r.data.preview;
    } else _tsPreview = r.data.preview;
    if (_mode !== 'LIMS') choices.forEach(function (choice) { if (choice.defer) _tsDeferred[_deferKey(choice.raw_tag)] = true; });
    _tsChoices = Object.create(null);
    _seedDefaultChoices();
    var refreshedPreview = _mappingPreview();
    var updatedPlan = refreshedPreview.automaticMapping && refreshedPreview.automaticMapping.plan;
    if (_mode !== 'LIMS' && updatedPlan && updatedPlan.source_profile && updatedPlan.source_profile.default_timezone) {
      _tsTimezone = updatedPlan.source_profile.default_timezone;
    }
    if (updatedPlan && updatedPlan.summary.blocked === 0 && (_mode === 'LIMS' ? updatedPlan.summary.needs_confirmation : _pendingConfirmationCount(updatedPlan)) === 0) {
      _tsUnitsConfirmed = true;
      showToast(t('映射已确认。后续同结构文件将自动复用。'), 'success');
    }
    _paint();
  }

  // V6.8 S3-5：选化验文件——主进程文件选择器授权后，由主进程重新解析、生成逐项决策计划。
  async function _pickLimsFile() {
    if (!_process || _classifying || _limsImporting) return;
    if (_limsOwner) { _resetFile(); _paint(); }
    var actor = _limsActor();
    var owner = _limsOwner = { actor: actor, id: actor && actor.id, process: _process };
    var r = null;
    try { r = await window.api.limsImport.pickFile(); } catch (e) { r = null; }
    if (!_currentLims(owner)) return;
    if (!r || !r.ok || !r.data) { _limsOwner = null; return; }
    _clearReceiptRecovery();
    _resetFile();
    _limsOwner = owner;
    _filePath = r.data;
    _fileName = String(_filePath).split(/[\\/]/).pop();
    _classifying = true;
    _paint();
    await _runLimsPreview(owner);
    if (!_currentLims(owner)) return;
    _classifying = false;
    _paint();
  }

  async function _runLimsPreview(owner) {
    var r = null;
    try { r = await window.api.limsImport.previewOperator({ file_path: _filePath, process_code: _process }); } catch (e) { r = null; }
    if (!_currentLims(owner)) return;
    if (!r || !r.ok) {
      _classifyError = gwApiErr(r, t('预览失败，请重新选择文件。'));
      return;
    }
    _limsPreview = r.data;
    _mode = 'LIMS';
    if (_limsPreview && _limsPreview.duplicate) {
      var duplicate = _limsPreview.duplicate;
      _limsReport = { batchId:duplicate.batchId, inserted:duplicate.insertedSamples, duplicateImportedAt:duplicate.importedAt };
      _persistReceiptDraft();
      return;
    }
    _seedDefaultChoices();
  }

  async function _confirmLimsImport() {
    if (_limsImporting || !_limsPreview || !_limsPreview.automaticMapping || _limsPreview.automaticMapping.status !== 'READY') return;
    var owner = _limsOwner;
    var preview = _limsPreview;
    var zone = _limsTimezone;
    if (!_currentLims(owner) || _limsReport) return;
    var token = await _requestToken();
    if (!token || !_currentLims(owner) || _limsImporting || _limsReport || preview !== _limsPreview || zone !== _limsTimezone) return;
    var binding = {};
    if (preview.previewNonce || preview.fileSha256) {
      if (!preview.previewNonce || !preview.fileSha256) {
        showToast(t('化验预览已失效，请重新选择文件'), 'error');
        return;
      }
      binding.preview_nonce = preview.previewNonce;
      binding.expected_file_sha256 = preview.fileSha256;
      if (zone) binding.source_timezone = zone;
    }
    _limsImporting = true;
    _paint();
    var r = null;
    try {
      r = await window.api.limsImport.importOperator({
        ...binding,
        file_path: _filePath,
        process_code: _process,
        source_declared_at: new Date().toISOString(),
      }, token);
    } catch (e) { r = null; }
    if (!_currentLims(owner) || _limsPreview !== preview) return;
    _limsImporting = false;
    // 同一份化验文件已导入过：接回那份回执的完成页（建任务 / 补进已有任务），与时序文件同口径。
    if (r && !r.ok && r.errorCode === 'LIMS_FILE_ALREADY_IMPORTED' && r.duplicateBatchId) {
      var detail = null;
      try { detail = await window.api.historian.getBatchDetail(r.duplicateBatchId); } catch (e) { detail = null; }
      if (!_currentLims(owner) || _limsPreview !== preview) return;
      var data = detail && detail.ok ? detail.data : null;
      if (data) {
        var fields = Array.isArray(data.fields) ? data.fields : [];
        _limsReport = {
          batchId: Number(r.duplicateBatchId),
          inserted: fields.reduce(function (sum, f) { return sum + (Number(f.sample_count) || 0); }, 0),
          duplicateImportedAt: r.duplicateImportedAt || '',
        };
        _persistReceiptDraft();
        _paint();
        return;
      }
    }
    if (!r || !r.ok) {
      showToast(gwApiErr(r, t('导入失败')), 'error');
      _paint();
      return;
    }
    _limsReport = r.data;
    _persistReceiptDraft();
    // V6.9 R40：部分接收时如实说出有多少条没导入、为什么（逐条原因在回执的 excluded.examples 里）
    var limsExcluded = _limsReport.excluded || { badRows: 0, incompleteRecords: 0, examples: [] };
    var limsSkipped = (Number(limsExcluded.badRows) || 0) + (Number(limsExcluded.incompleteRecords) || 0);
    if (limsSkipped > 0) {
      showToast(t('导入完成：入库 {n} 条化验记录；另有 {m} 条无法解析或信息不全，未导入（例：{e}）', {
        n: Number(_limsReport.inserted) || 0, m: limsSkipped, e: (limsExcluded.examples || [])[0] || '',
      }), 'info');
    } else {
      showToast(t('导入完成：入库 {n} 条化验记录', { n: Number(_limsReport.inserted) || 0 }), 'success');
    }
    if (window.GwPipelineShell && typeof window.GwPipelineShell.refresh === 'function') window.GwPipelineShell.refresh();
    _paint();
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

  /**
   * B2：把本次文件的表头认领给唯一候选来源档案。
   *
   * 只传「文件 + 工艺 + 目标档案」，**不传指纹**——主进程会自己重新解析这份文件，
   * 用它自己算出的指纹落库，并再验一次该档案确实在本次候选里。渲染层无从伪造。
   */
  async function _bindFingerprint() {
    if (_bindingFingerprint || !_tsPreview || !_tsPreview.automaticMapping) return;
    var plan = _tsPreview.automaticMapping.plan;
    var cands = (plan && plan.source_profile_candidates) || [];
    if (cands.length !== 1) return;
    var token = await _requestToken();
    if (!token) return;
    _bindingFingerprint = true;
    _paint();
    var r = null;
    try {
      r = await window.api.sourceProfile.bindHeaderFingerprint({
        profile_id: cands[0].profile_id,
        version: cands[0].version,
        process_code: _process,
        file_path: _filePath,
      }, token);
    } catch (e) { r = null; }
    _bindingFingerprint = false;
    if (!r || !r.ok) {
      showToast(gwApiErr(r, t('认领表头失败')), 'error');
      _paint();
      return;
    }
    showToast(t('已认领。同结构的文件今后会自动匹配到该来源档案。'), 'success');
    await _runTimeseriesPreview();
    _paint();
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
        // V6.9 I1：按预览里的读法导入——同一张工作表、同一日月顺序
        sheet: _tsPreview.sheetName ? _tsPreview.sheetName : undefined,
        dateOrder: (_tsPreview.readRecipe && _tsPreview.readRecipe.time && _tsPreview.readRecipe.time.dateOrderSource === 'chosen')
          ? _tsPreview.readRecipe.time.dateOrder : undefined,
      }, token);
    } catch (e) { r = null; }
    _tsImporting = false;
    // V6.8 Z1 ㉑：同一文件已导入过——接回那份回执的完成页（建任务 / 补进已有任务），不再只闪一条提示。
    if (r && !r.ok && r.errorCode === 'IMPORT_DUPLICATE_FILE' && r.duplicateBatchId) {
      var detail = null;
      try { detail = await window.api.historian.getBatchDetail(r.duplicateBatchId); } catch (e) { detail = null; }
      var data = detail && detail.ok ? detail.data : null;
      if (data) {
        var fields = Array.isArray(data.fields) ? data.fields : [];
        _tsReport = {
          batchId: Number(r.duplicateBatchId),
          insertedSamples: fields.reduce(function (sum, f) { return sum + (Number(f.sample_count) || 0); }, 0),
          conflictSamples: Number(data.conflict_samples) || 0,
          unmappedTags: [],
          duplicateImportedAt: r.duplicateImportedAt || '',
        };
        _persistReceiptDraft();
        _paint();
        return;
      }
    }
    if (!r || !r.ok) {
      showToast(gwApiErr(r, t('导入失败')), 'error');
      _paint();
      return;
    }
    _tsReport = r.data;
    _persistReceiptDraft();
    // Q-083：有坏行 / 冲突 / 质量评估失败时不能报成纯绿色成功，提示改成提醒样式并说明排除了什么
    var excludedBits = [];
    if (Number(_tsReport.badRows) > 0) excludedBits.push(t('跳过 {n} 行无效数据', { n: Number(_tsReport.badRows) }));
    if (Number(_tsReport.conflictSamples) > 0) excludedBits.push(t('{n} 条读数冲突', { n: Number(_tsReport.conflictSamples) }));
    if (_tsReport.qualityAssessmentError) excludedBits.push(t('质量评估未完成'));
    if (excludedBits.length) showToast(t('导入完成：入库 {n} 个样本点；', { n: _tsReport.insertedSamples }) + excludedBits.join('；'), 'warning');
    else showToast(t('导入完成：入库 {n} 个样本点', { n: _tsReport.insertedSamples }), 'success');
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
    _persistReceiptDraft();
    showToast(t('导入完成'), 'success');
    if (window.GwPipelineShell && typeof window.GwPipelineShell.refresh === 'function') window.GwPipelineShell.refresh();
    _paint();
  }

  async function _openTaskHandoff(mode, batchId, kind) {
    if (mode !== 'create' && mode !== 'attach') return;
    _taskHandoff = Object.assign(_emptyTaskHandoff(), { mode: mode, batchId: Number(batchId) });
    if (mode === 'attach') {
      _taskHandoff.loading = true;
      _paint();
      var listed = null;
      try { listed = await window.api.task.list({ process_code: _process, task_status: 'draft', limit: 200, offset: 0 }); }
      catch (e) { listed = null; }
      _taskHandoff.loading = false;
      _taskHandoff.tasks = listed && Array.isArray(listed.tasks) ? listed.tasks : [];
      if (!listed) _taskHandoff.error = t('读取草稿任务失败，请稍后重试。');
    }
    _persistReceiptDraft();
    // S3-6：只有时序回执有证据时段；受控事实回执不预览、不显示时段
    if (kind === 'TIMESERIES') return _loadHandoffPreview();
    _paint();
  }

  /** S3-6：向主进程要默认证据时段与趋势条（只读）；结果只写进传入的这张卡。 */
  async function _fetchHandoffPreview(h) {
    // S3-6 复核 R3：连续切换时两次预览可能后发先至——只认最后一次请求的结果
    h.previewSeq = (h.previewSeq || 0) + 1;
    var seq = h.previewSeq;
    h.previewLoading = true;
    h.previewError = '';
    var res = null;
    try {
      res = await window.api.task.previewImportWindow({
        batch_id: Number(h.batchId), process_code: _process, window_mode: h.windowMode === 'whole_file' ? 'whole_file' : 'auto',
      });
    } catch (e) { res = null; }
    if (seq !== h.previewSeq) return;   // 已有更新的请求，丢弃这次（过期）结果
    h.previewLoading = false;
    h.preview = res && res.ok ? (res.data || null) : null;
    if (!res || !res.ok) h.previewError = gwApiErr(res, t('暂时读不到证据时段，请刷新后再提交。'));
  }

  async function _loadHandoffPreview() {
    var h = _taskHandoff;
    if (!h || !h.mode || h.result || !h.batchId) return;
    h.previewLoading = true;
    _paint();
    await _fetchHandoffPreview(h);
    if (_taskHandoff === h) _paint();   // 卡片期间被关闭 / 重开则丢弃这次结果
  }

  async function _submitTaskHandoff(batchId, kind) {
    if (_taskHandoff.saving || !_taskHandoff.mode) return;
    if (!_taskHandoff.purpose.trim()) {
      _taskHandoff.error = t('请填写分析目的。');
      _paint();
      return;
    }
    _taskHandoff.saving = true;
    _taskHandoff.error = '';
    _paint();
    var input = {
      batch_id: Number(batchId),
      process_code: _process,
      mode: _taskHandoff.mode,
      analysis_purpose: _taskHandoff.purpose.trim(),
    };
    if (_taskHandoff.mode === 'attach') input.task_id = Number(_taskHandoff.taskId);
    if (kind === 'TIMESERIES') {
      if (!_taskHandoff.preview || !_taskHandoff.preview.prepared_sha256) {
        _taskHandoff.saving = false;
        _taskHandoff.error = t('请先刷新证据时段，确认预览后再提交。');
        _paint(); return;
      }
      input.window_mode = _taskHandoff.windowMode === 'whole_file' ? 'whole_file' : 'auto';
      input.expected_prepared_sha256 = _taskHandoff.preview.prepared_sha256;
    }
    var result = null;
    try { result = await window.api.task.handoffImportedReceipt(input); } catch (e) { result = null; }
    _taskHandoff.saving = false;
    if (!result || !result.ok || !result.data) {
      _taskHandoff.error = gwApiErr(result, t('交接任务失败，请核对数据后重试。'));
      _paint();
      return;
    }
    _taskHandoff.result = result.data;
    _taskHandoff.batchId = Number(batchId);
    _persistReceiptDraft();
    if (window.GwPipelineShell && typeof window.GwPipelineShell.refresh === 'function') window.GwPipelineShell.refresh();
    showToast(t('已关联任务 #{id}', { id: result.data.task_id }), 'success');
    _paint();
  }

  window.GwOperatorImport = {
    render: render,
    isEmbedded: isEmbedded,
    // kind === 'lims' → 化验文件分支（S3-5）；缺省 = 时序 / 受控事实文件
    pickFile: function (kind) { return kind === 'lims' ? _pickLimsFile() : _pickFile(); },
    // B1-4：只读状态快照，供测试核实分诊直通未丢失文件路径。
    getHandoffState: function () {
      return {
        filePath: _filePath,
        fileName: _fileName,
        processCode: _process,
        mode: _mode,
        fromSmartDrop: !!(_handoffMeta && _handoffMeta.fromSmartDrop),
        category: (_handoffMeta && _handoffMeta.category) || '',
      };
    },
  };
})();
