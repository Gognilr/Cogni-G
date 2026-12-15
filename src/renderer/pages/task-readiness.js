// ============================================================
// 任务就绪判定与「开始分析」统一入口（V6.8 S1-2）
//
// 为什么单列一个文件：交接结果卡（导入面板）、任务列表、任务编辑器三处都要能「一步开始分析」，
// 此前只有编辑器里有就绪判定，其余两处只能带人去编辑器再逐个弹窗。本文件必须先于这三页加载。
//
// 边界（负责人裁定，方案 §4 S1-2）：
//   · 就绪判定（_computeSubmissionReadiness）与后端 validateTaskForSubmission 严格对齐，逻辑从编辑器原样搬来、一字不改；
//   · 「脱敏策略预览」不再是每次分析都必经的一步：只有（a）预览里有未覆盖项、（b）该工艺从未有过人工确认的出境、
//     （c）使用者主动点了「调整脱敏策略」、或任何一项检查失败时才弹（失败一律按「弹」处理）；
//   · 选模型：路由为 cloud_only 且只启用了一个云端模型时直接用它；多个或混合路由才弹选择框；
//   · C2「完整外发预览」仍是唯一必经的人工确认（由 callModel 触发，本文件不碰它）；
//   · 不把任何付费大模型调用改成自动触发：每一次调用都是使用者点了「开始分析」并在 C2 里确认之后才发生。
// ============================================================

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
  // 达标攻关/反推类需要目标；复盘只接收当前观察（编辑器）或明确实测值（文件交接）。
  var prodList = detail.product_result_values || [];
  var hasProductTarget = prodList.some(function(p) { return p.target_value_number != null; });
  var hasProductObservation = prodList.some(function(p) {
    return Number.isFinite(p.current_value_number) || Number.isFinite(p.actual_value_number);
  });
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
    case 'scale_up_deduction':
      // V6.8 S4-2a：放大推演任务由放大页建出，数值来自放大基准。四层里至少要有一个数值（与后端同口径）。
      var hasScaleBasis =
        procMetrics.some(function(v) { return v.actual_value != null; }) ||
        rawMetrics.some(function(v) { return v.value_number != null; }) ||
        prodList.some(function(p) { return p.actual_value_number != null; }) ||
        hasStage;
      if (!hasScaleBasis) missing.push(t('放大基准数值（请回到放大推演页重新发起）'));
      break;
    case 'review_diagnosis':
      if (!hasProcess) missing.push(t('工艺参数（需含实测值）'));
      if (!hasProductObservation) missing.push(t('成品质量（需含实测值）'));
      if (!hasStage) missing.push(t('中间检测结果'));
      break;
    default:
      // 未知任务类型兜底：沿用最基本口径（原料 + 工艺均需有数据）
      if (!hasRaw) missing.push(t('原料条件'));
      if (!hasProcess) missing.push(t('工艺参数'));
  }
  var localLock = !!detail.task && detail.task.forced_routing_policy === 'local_only';
  if (!hasExternalSend && !localLock) {
    missing.push(typeof currentRoutingPolicy !== 'undefined' && currentRoutingPolicy === 'local_only'
      ? t('如需不外发分析，请使用锁定纯本地的任务和本机模型')
      : t('至少一个字段勾选"允许外发"'));
  }

  return { ready: missing.length === 0, missing: missing, loopbackOnly: localLock && !hasExternalSend };
}

window.computeSubmissionReadiness = _computeSubmissionReadiness;

// 旧交接、衡算确认或预览回包不得替另一位用户/另一条任务继续。只读编辑器门不代替主进程鉴权。
var _analysisGeneration = 0;
function _analysisContext(taskId) {
  var actor = currentUserInfo, id = actor && actor.id, page = currentPage;
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(taskId) || taskId <= 0 || !page) return null;
  var generation = ++_analysisGeneration;
  var editor = page === 'page-task-data-editor' && document.getElementById('editorScrollContainer');
  function revision() {
    return editor && typeof window.taskEditorAnalysisRevision === 'function'
      ? window.taskEditorAnalysisRevision(taskId) : null;
  }
  var initialRevision = revision();
  function current() {
    return generation === _analysisGeneration && currentUserInfo === actor && actor.id === id &&
      currentPage === page && (page !== 'page-task-data-editor' ||
        (currentEditTaskId === taskId && editor && editor === document.getElementById('editorScrollContainer')));
  }
  function allowed() {
    if (!current()) return false;
    try {
      if (revision() === initialRevision &&
          (typeof window.taskEditorAllowsAnalysis === 'undefined' || window.taskEditorAllowsAnalysis(taskId) === true)) return true;
    } catch (_ignored) { /* 写回状态不明，不替用户继续 */ }
    showToast(t('有输入未保存，请检查提示并重新录入。'), 'warning');
    return false;
  }
  return {
    current: current, allowed: allowed,
    toCenter: function() {
      if (!allowed()) return false;
      if (typeof switchPage === 'function') switchPage('page-task-center');
      page = 'page-task-center';
      return allowed();
    }
  };
}

/**
 * 「开始分析」统一入口。
 * @param {number} taskId
 * @param {{adjustPolicy?: boolean}} [opts]  adjustPolicy=true：使用者主动要调整脱敏策略，无条件先弹预览
 * @returns {Promise<{ok: boolean, step: string, missing?: string[]}>}
 */
window.startTaskAnalysis = async function(taskId, opts) {
  opts = opts || {};
  var context = _analysisContext(taskId);
  if (!context || !context.allowed()) return { ok:false, step:'context' };
  var detail = null;
  try { detail = await window.api.task.getDetail(taskId); }
  catch (e) { detail = null; }
  if (!context.allowed()) return { ok:false, step:'context' };
  if (!detail || !detail.task || detail.task.id !== taskId) {
    showToast(t('读取任务数据失败'), 'error');
    return { ok: false, step: 'load' };
  }
  var status = detail.task.task_status;
  var retryLocal = status === 'analysis_failed' && detail.task.forced_routing_policy === 'local_only';
  if (!retryLocal && status !== 'draft' && status !== 'ready_for_review') {
    showToast(t('当前任务状态不能开始分析，请刷新后重试'), 'warning');
    return { ok: false, step: 'status' };
  }

  // ① 就绪：不满足 → 打开编辑器，并把缺项列出来
  var readiness = _computeSubmissionReadiness(detail);
  if (!readiness.ready) {
    if (typeof openTaskDataEditor === 'function') openTaskDataEditor(taskId);
    showToast(t('还不能开始分析，还缺：{items}', { items: readiness.missing.join('、') }), 'warning');
    return { ok: false, step: 'readiness', missing: readiness.missing };
  }

  // 任务锁优先于切页时的全局偏好。仅信本次受控读取返回的任务与服务端模型标识。
  var route = { policy: detail.task.forced_routing_policy || null, provider: null };
  if (readiness.loopbackOnly) {
    var candidates;
    try {
      var providers = await window.api.model.listProviders();
      var byId = new Map();
      for (var item of providers) {
        if (item && typeof item.id === 'string') byId.set(item.id, (byId.get(item.id) || 0) + 1);
      }
      candidates = providers.filter(function(p) {
        return p && p.enabled === true && p.provider_type === 'local' && p.local_loopback === true &&
          typeof p.id === 'string' && p.id && p.id.trim() === p.id && byId.get(p.id) === 1 &&
          (p.is_default === undefined || typeof p.is_default === 'boolean');
      });
    } catch (e) {
      if (!context.current()) return { ok:false, step:'context' };
      showToast(t('无法核对本机模型，请重试。'), 'error');
      return { ok:false, step:'local-unavailable' };
    }
    if (!context.allowed()) return { ok:false, step:'context' };
    var defaults = candidates.filter(function(p) { return p.is_default === true; });
    route.provider = defaults.length === 1 ? defaults[0] : (candidates.length === 1 ? candidates[0] : null);
    if (!route.provider) {
      showToast(t('请先启用本机回环模型（127.0.0.1 或 [::1]）；有多个时请指定默认模型。无需开放外发。'), 'warning');
      return { ok:false, step:'local-provider' };
    }
  }

  // ② 物料衡算：有不平衡时照旧确认一次（只警告不阻断，仍由使用者决定）
  if (status === 'draft' && typeof window.runTaskBalanceCheck === 'function') {
    try {
      var bal = await window.runTaskBalanceCheck(taskId, false);
      if (!context.allowed()) return { ok:false, step:'context' };
      if (bal && bal.violations && bal.violations.length > 0) {
        showConfirmModal(
          t('物料衡算发现 {n} 处不平衡（仅供复核，不阻断提交）。是否仍提交分析？', { n: bal.violations.length }),
          function() { return window._continueTaskAnalysis(taskId, status, opts, route, context); }
        );
        return { ok: false, step: 'balance-confirm' };
      }
    } catch (_e) { /* 衡算校验异常不阻断 */ }
  }
  return window._continueTaskAnalysis(taskId, status, opts, route, context);
};

/** 是否需要先弹「脱敏策略预览」：宁可多弹，不可漏弹——任何一项检查失败都按「需要」处理。 */
window.taskNeedsPolicyPreview = async function(taskId, opts, context) {
  if (opts && opts.adjustPolicy) return { need: true, reason: 'user_requested' };
  var preview = null;
  try { preview = await window.api.desensitization.previewFull(taskId); }
  catch (e) { return { need: true, reason: 'preview_failed' }; }
  if (context && !context.current()) return { need:true, reason:'stale' };
  if (!preview || !Array.isArray(preview.fields) || preview.fields.length === 0) return { need: true, reason: 'no_fields' };
  if (Number.isSafeInteger(preview.uncovered_count) && preview.uncovered_count > 0) return { need: true, reason: 'uncovered' };
  // previewFull can legitimately return a rule-only fallback even when all fields have rules.
  // Such a result is for inspection; it cannot justify skipping the policy screen.
  if (preview.uncovered_count !== 0 || preview.preview_error != null || preview.source !== 'pipeline' ||
      typeof preview.prompt_text !== 'string' || !preview.prompt_text.trim() || preview.ok === false || preview.errorCode) {
    return { need: true, reason: 'preview_failed' };
  }
  var known = ['P0','P1','P2','P3','DIMLESS','AFFINE','DEVIATION','PSEUDONYM'];
  for (var field of preview.fields) {
    if (!field || typeof field.field_code !== 'string' || !field.field_code.trim() ||
        known.indexOf(field.level) < 0) return { need: true, reason: 'uncovered' };
  }
  var history = null;
  try { history = await window.api.desensitization.outboundHistory(taskId); }
  catch (e) { return { need: true, reason: 'history_failed' }; }
  var data = history && history.ok === true && !history.errorCode ? history.data : null;
  if (!data || data.confirmed_before !== true) return { need: true, reason: 'first_outbound' };
  return { need: false, reason: 'covered_and_confirmed_before' };
};

window._continueTaskAnalysis = async function(taskId, status, opts, route, context) {
  if (!context || context.used || !context.allowed()) return { ok:false, step:'context' };
  context.used = true;
  // ③ 草稿 → 待分析（状态机唯一入口）
  if (status === 'draft') {
    var moved = false;
    try {
      moved = await window.api.task.transition(taskId, 'ready_for_review', currentOperatorName);
    } catch (e) {
      if (!context.current()) return { ok:false, step:'context' };
      showToast(t('提交失败: ') + gwApiErr(e, t('未知错误')), 'error');
      return { ok: false, step: 'transition' };
    }
    if (!context.current()) return { ok:false, step:'context' };
    if (moved !== true) {
      showToast(t('未能确认状态变更，请刷新任务后核对。'), 'error');
      return { ok: false, step: 'transition' };
    }
  }
  if (!context.toCenter()) return { ok:false, step:'context' };

  // 本地路由：旧路径可含内网；锁定且零可外发的增量仅允许本机回环，沿用既有的本地分析确认
  var policy = (route && route.policy) || ((typeof currentRoutingPolicy !== 'undefined') ? currentRoutingPolicy : 'cloud_only');
  if (policy === 'local_only') {
    startLocalAnalysis(taskId, route && route.provider);
    return { ok: true, step: 'local' };
  }

  // ④ 脱敏策略预览：只在需要时弹
  var gate = await window.taskNeedsPolicyPreview(taskId, opts, context);
  if (!context.allowed()) return { ok:false, step:'context' };
  if (gate.need) {
    setTimeout(function() { if (context.allowed()) openDesensPreview(taskId); }, 0);
    return { ok: true, step: 'policy-preview', reason: gate.reason };
  }

  // ⑤ 选择模型：cloud_only 且只启用了一个云端模型时直接用它
  var providers = [];
  try { providers = await window.api.model.listProviders(); } catch (e) { providers = []; }
  if (!context.allowed()) return { ok:false, step:'context' };
  var seenIds = new Set();
  if (!Array.isArray(providers) || !Array.from(providers).every(function(p) {
    if (!p || typeof p.enabled !== 'boolean' || typeof p.id !== 'string' || !p.id || p.id.trim() !== p.id ||
        seenIds.has(p.id) || (p.provider_type !== 'local' && p.provider_type !== 'cloud')) return false;
    seenIds.add(p.id);
    return true;
  })) {
    showToast(t('未能预览，请刷新并核对当前模型配置。'), 'warning');
    return { ok:false, step:'providers-unavailable' };
  }
  var enabled = providers.filter(function(p) { return p.enabled === true; });
  var offlineLicensed;
  try { if (typeof window.featureVisible === 'function') offlineLicensed = window.featureVisible('offline.cdp'); }
  catch (_e) { /* 未知状态保留手选 */ }
  if (offlineLicensed === false && policy === 'cloud_only' && window._sandboxActive === false &&
      enabled.length === 1 && enabled[0].provider_type === 'cloud' && enabled[0].api_key_configured === true) {
    // 之后是既有主链路：callModel → C2 完整外发预览（唯一必经的人工确认）
    await callModel(taskId);
    return { ok: true, step: 'call-model' };
  }
  chooseOutboundMethod(taskId);
  return { ok: true, step: 'choose-model' };
};
