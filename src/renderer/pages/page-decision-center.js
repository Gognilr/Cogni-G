// ============================================================
// 决策分析中心 — 依赖: app.js 核心工具函数
// ============================================================

var _decisionPage = 1;
var _decisionPageSize = 20;
var _decisionManagementSummary = false;

// N2：管理层仅消费等级/状态/误差与覆盖率，不在渲染层拼接任何原始工艺值。
// 现有 RBAC 没有 manager，故由管理员在本页显式切换；数据来自最小聚合 IPC 投影，
// 不能把前端隐藏当授权边界。
function _isManagementEvidenceView() {
  var role = (typeof currentUserInfo !== 'undefined' && currentUserInfo) ? String(currentUserInfo.role || '').toLowerCase() : '';
  return role === 'admin' && _decisionManagementSummary;
}

function _n2Tone(value) {
  var v = String(value || '').toUpperCase();
  if (['A', 'QUALIFIED', 'IN_DOMAIN', 'CORROBORATED', 'WITHIN', 'ACTUAL_COMPLETE'].indexOf(v) >= 0) return 'success';
  if (['D', 'BLOCKED', 'OUT_OF_DOMAIN', 'EXCEEDED', 'CONTRADICTED'].indexOf(v) >= 0) return 'danger';
  if (['B', 'C', 'VALIDATED', 'NOT_USED', 'NEAR_BOUNDARY', 'MAGNITUDE_DOUBT', 'UNVERIFIABLE', 'NO_LIMIT_DEFINED', 'ESTIMATED', 'SCENARIO', 'DECLARED_MISSING'].indexOf(v) >= 0) return 'warning';
  return 'unknown';
}

function _n2ModelStatusLabel(value) {
  if (String(value || '').toUpperCase() === 'NOT_USED') return t('本次无本厂历史数据支撑');
  return value || t('未知');
}

function _buildN2Disclosure(snapshot, rec, taskId) {
  if (!window.ThreeTierDisclosure || !snapshot) return null;
  var evidence = snapshot.evidence || {};
  var dims = evidence.dims || {};
  var status = String(snapshot.evidence_status || evidence.status || '').toUpperCase();
  var reasons = Array.isArray(evidence.reasons) ? evidence.reasons : [];
  var conditions = Array.isArray(evidence.conditions) ? evidence.conditions : [];
  var modelStatus = snapshot.model_status || dims.modelStatus;
  var modelNotUsed = String(modelStatus || '').toUpperCase() === 'NOT_USED';
  var conclusion = status ? t('证据门状态：') + status
    + (reasons[0] && reasons[0].message ? ' — ' + reasons[0].message : '')
    + (modelNotUsed ? ' — ' + t('本次无本厂历史数据支撑') : '') : t('证据快照尚未生成');
  var interval = (rec && (rec.suggested_range_min != null || rec.suggested_range_max != null))
    ? { value: t('建议区间已核验'), tone: _n2Tone(status), detail: t('具体设定值仅向工艺操作角色展示') } : null;
  return window.ThreeTierDisclosure.buildDisclosureModel({
    conclusion: conclusion,
    dataGrade: { value: snapshot.data_grade || dims.dataGrade || t('未知'), tone: _n2Tone(snapshot.data_grade || dims.dataGrade) },
    modelQualification: { value: _n2ModelStatusLabel(modelStatus), tone: _n2Tone(modelStatus) },
    ood: { value: snapshot.ood_status || dims.ood || t('未知'), tone: _n2Tone(snapshot.ood_status || dims.ood) },
    rules: { value: snapshot.rule_status || dims.ruleVerdict || t('未知'), tone: _n2Tone(snapshot.rule_status || dims.ruleVerdict) },
    interval: interval,
    risk: { value: snapshot.safety_status || dims.safety || t('未知'), tone: _n2Tone(snapshot.safety_status || dims.safety), detail: conditions.map(function(code) {
      return code === 'MODEL_NOT_USED' ? t('本次无本厂历史数据支撑') : code;
    }).join('、') },
    technicalEvidence: { snapshotId: snapshot.id || snapshot.snapshot_id || null, status: status, dims: dims, reasons: reasons, conditions: conditions },
    evidence: rec && rec.action_target_code ? { entityType: 'task_field', entityId: taskId + '::' + rec.action_target_code, fieldCode: rec.action_target_code } : null,
  });
}

// P2-T7: 驳回原因树形结构常量（顶层分类 + 3-4 个子项）
var REJECTION_REASON_TREE = [
  {
    id: 'equipment', label: '设备限制', children: [
      { id: 'equipment.capacity',    label: '设备产能受限' },
      { id: 'equipment.maintenance', label: '设备维护/检修中' },
      { id: 'equipment.precision',   label: '控制精度不足' },
      { id: 'equipment.failure',     label: '设备临时故障' },
    ]
  },
  {
    id: 'scheduling', label: '排产计划', children: [
      { id: 'scheduling.conflict',  label: '排产计划冲突' },
      { id: 'scheduling.timeline',  label: '执行时间窗口不足' },
      { id: 'scheduling.priority',  label: '其他优先任务插队' },
    ]
  },
  {
    id: 'material', label: '原料供应', children: [
      { id: 'material.shortage',      label: '原料库存不足' },
      { id: 'material.quality',       label: '原料质量不达标' },
      { id: 'material.substitution',  label: '需切换原料批次' },
      { id: 'material.supplier',      label: '供应商交货延迟' },
    ]
  },
  {
    id: 'safety', label: t('安全合规'), children: [
      { id: 'safety.risk',        label: '操作安全风险过高' },
      { id: 'safety.regulation',  label: '违反安全规程' },
      { id: 'safety.environment', label: '环保排放超限' },
    ]
  },
  {
    id: 'other', label: t('其他原因'), children: [
      { id: 'other.experience', label: '专家经验判断不适用' },
      { id: 'other.data',       label: '数据质量存疑' },
    ]
  }
];

function _rejectionReasonLabel(reasonId) {
  for (var i = 0; i < REJECTION_REASON_TREE.length; i++) {
    var children = REJECTION_REASON_TREE[i].children || [];
    for (var j = 0; j < children.length; j++) {
      if (children[j].id === reasonId) return children[j].label;
    }
  }
  return reasonId || '';
}

// 决策分析中心只显示「待决策」的任务（待审结果、待专家决策）
// 2026-06-09 问题#1：移除 decision_finalized——决策完成后任务即流转到反馈结果中心，
// 不应再滞留在决策中心列表（否则会在两个中心同时出现）。
var DECISION_TASK_STATUSES = ['result_generated', 'awaiting_expert_decision'];

// R2：任务列表本身就是主进程按 actor/实体权限裁剪后的授权集合；把它显式暴露为
// 任务/批次选择器，避免用户只能依赖表格按钮或手填 task/批次标识。批次只展示
// 服务端已绑定在任务上的 production_batch_id，不接受 renderer 自报或跨任务拼接。
function _renderAuthorizedDecisionTaskSelector(tasks) {
  var rows = Array.isArray(tasks) ? tasks : [];
  var current = String(window._currentDecisionTaskId || '');
  var options = rows.map(function(task) {
    var taskId = String(task && task.id != null ? task.id : '');
    if (!taskId) return '';
    var batch = task && (task.production_batch_id || task.linked_batch_code);
    var label = (task.task_code || ('#' + taskId)) + ' · ' + (task.task_name || t('任务名称'));
    if (batch) label += ' · ' + t('授权批次') + ': ' + String(batch);
    return '<option value="' + escapeHtml(taskId) + '"' + (taskId === current ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
  }).join('');
  return '<div class="decision-authorized-selector" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 14px;border-bottom:1px solid var(--border)" data-testid="decision-authorized-selector">' +
    '<label for="decisionTaskSelector" style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);white-space:nowrap">' + t('授权批次') + ' / ' + t('任务名称') + '</label>' +
    '<select id="decisionTaskSelector" class="gw-select" style="min-width:280px;max-width:100%;flex:1" ' + (options ? gwAction.on('change', 'dec.selectTask') : 'disabled') + ' aria-label="' + escapeHtml(t('授权批次') + ' / ' + t('任务名称')) + '">' +
    (options || '<option value="">' + escapeHtml(t('暂无待决策任务，请先完成模型调用')) + '</option>') +
    '</select>' +
    '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('权限、版本、证据与安全结论由主进程重新核验；本页输入不构成授权。')) + '</span>' +
    '</div>';
}

async function renderDecisionCenter() {
  // 动态计算：让内容行填满可视区域
  _decisionPageSize = window.calcPageSize ? window.calcPageSize(40, 0) : 16;
  var el = getPageContentEl();
  if (!el) return;
  await ensureFieldMeta();

  // ── 工艺名映射（process_code → process_name），容错空映射 ──
  var _processMap = {};
  try {
    var _pr = await window.api.graph.listProcesses();
    var _procs = (_pr && _pr.ok && Array.isArray(_pr.data)) ? _pr.data : (Array.isArray(_pr) ? _pr : []);
    _procs.forEach(function(p) { if (p.process_code) _processMap[p.process_code] = p.process_name || p.process_code; });
  } catch (e) { /* 工艺列表加载失败，工艺列显示 process_code */ }

  showSkeleton(el, 4);
  var tasks = [];
  try {
    var result = await window.api.task.list({ task_statuses: DECISION_TASK_STATUSES, limit: 500 });
    tasks = result && result.tasks ? result.tasks : (Array.isArray(result) ? result : []);
  } catch (e) { tasks = []; }

  var totalDecision = tasks.length;
  var totalDecisionPages = Math.max(1, Math.ceil(totalDecision / _decisionPageSize));
  if (_decisionPage > totalDecisionPages) _decisionPage = 1;
  var decisionOffset = (_decisionPage - 1) * _decisionPageSize;
  var decisionDisplay = tasks.slice(decisionOffset, decisionOffset + _decisionPageSize);

  var html = '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">';
  html += _renderAuthorizedDecisionTaskSelector(tasks);
  if (totalDecision === 0) {
    html += '<div class="table-wrapper flex-1 overflow-auto"><div class="ui-empty"><div class="ui-empty-icon">' + icon('target') + '</div><div class="ui-empty-title">' + t('暂无待决策任务，请先完成模型调用') + '</div></div></div>';
  } else {
    html += '<div class="table-wrapper flex-1 overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr><th>' + t('任务编码') + '</th><th>' + t('任务名称') + '</th><th>' + t('任务类型') + '</th><th>' + t('所属工艺') + '</th><th>' + t('状态') + '</th><th>' + t('运行模式') + '</th><th class="col-num">' + t('分析完成时间') + '</th><th>' + t('操作') + '</th></tr></thead><tbody>';
    decisionDisplay.forEach(function(t) {
      var completedAt = t.analysis_completed_at ? formatDate(t.analysis_completed_at) : '<span class="text-gray-500">—</span>';
      html += '<tr>' +
        '<td class="mono text-xs">' + (window.unreadDotHtml ? window.unreadDotHtml(t) : '') + escapeHtml(t.task_code) + (window.gwDemoBadge ? ' ' + window.gwDemoBadge(t) : '') + '</td>' +
        '<td>' + escapeHtml(t.task_name) + '</td>' +
        '<td><span class="gw-tag tag-draft">' + escapeHtml(window.t(taskTypeLabels[t.task_type] || t.task_type || '—')) + '</span></td>' +
        '<td>' + escapeHtml(_processMap[t.process_code] || t.process_code || '—') + '</td>' +
        '<td><span class="gw-tag ' + (taskStatusTags[t.task_status] || 'tag-draft') + '"><span class="dot"></span>' + escapeHtml(window.t(taskStatusLabels[t.task_status] || t.task_status)) + '</span></td>' +
        '<td>' + (window.routingModeTagHtml ? window.routingModeTagHtml(t) : '—') + '</td>' +
        '<td class="mono-num text-xs">' + completedAt + '</td>' +
        '<td><button class="gw-btn primary" style="padding:5px 12px;font-size:calc(12px * var(--font-scale))" ' + gwAction('dec.viewDetail', t.id) + '>' + window.t('查看推荐') + '</button></td>' +
      '</tr>';
    });
    html += '</tbody></table></div>';
    if (totalDecisionPages > 1) {
      html += '<div class="pagination p-4 border-t" style="justify-content:flex-end">' +
        '<span class="text-sm text-gray-400">' + t('第 {p} / {n} 页，共 {total} 条', { p: _decisionPage, n: totalDecisionPages, total: totalDecision }) + '</span>' +
        '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_decisionPage <= 1 ? 'disabled' : gwAction('dec.pagePrev')) + '>' + t('上一页') + '</button>' +
        '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale))" ' + (_decisionPage >= totalDecisionPages ? 'disabled' : gwAction('dec.pageNext')) + '>' + t('下一页') + '</button>' +
      '</div>';
    }
  }
  html += '</div></div>';
  el.innerHTML = html;
}

// B-4: 规则检验结果渲染（两道检验：ML输出 + 还原结果）
function renderDecisionRuleCheckSection(ruleResult1, ruleResult2) {
  function renderOneBlock(label, result) {
    if (!result) {
      return '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">' +
        '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(label) + t('：未执行') + '</span>' +
      '</div>';
    }
    var determinate = result.determinate !== false;
    var passed = result.passed && determinate;
    var statusColor = passed ? 'var(--success)' : (determinate ? 'var(--danger)' : 'var(--warning)');
    var statusIcon = passed ? icon('check', { size: 12, color: 'var(--success)' }) : icon('alert', { size: 12, color: statusColor });
    var out = '<div style="margin-bottom:10px">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:5px">' +
        '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + escapeHtml(label) + '</span>' +
        '<span style="display:inline-flex;align-items:center;gap:3px;font-size:calc(11px * var(--font-scale));padding:1px 8px;border-radius:10px;background:' + statusColor + '22;color:' + statusColor + ';font-weight:600">' + statusIcon + ' ' + (passed ? t('通过') : (determinate ? t('未通过') : t('未形成结论'))) + '</span>' +
        (result.summary ? '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(result.summary) + '</span>' : '') +
      '</div>';
    var violations = (result.violations || []).filter(function(v) { return v.violation_level !== 'PASS'; });
    if (violations.length > 0) {
      out += '<table style="width:100%;font-size:calc(11px * var(--font-scale));border-collapse:collapse;margin-top:4px">' +
        '<thead><tr style="background:var(--bg-hover)">' +
          '<th style="padding:3px 8px;text-align:left;color:var(--text-secondary);font-weight:500">' + t('字段') + '</th>' +
          '<th style="padding:3px 8px;text-align:left;color:var(--text-secondary);font-weight:500">' + t('级别') + '</th>' +
          '<th style="padding:3px 8px;text-align:left;color:var(--text-secondary);font-weight:500">' + t('规则说明') + '</th>' +
          '<th style="padding:3px 8px;text-align:left;color:var(--text-secondary);font-weight:500">' + t('实际值') + '</th>' +
          '<th style="padding:3px 8px;text-align:left;color:var(--text-secondary);font-weight:500">' + t('限值') + '</th>' +
        '</tr></thead><tbody>';
      violations.forEach(function(v) {
        var vColor = v.violation_level === 'HARD_VIOLATION' ? 'var(--danger)' : 'var(--warning)';
        var vLabel = v.violation_level === 'HARD_VIOLATION' ? t('硬违规') : t('软警告');
        // C2：来源徽标——决策页只有 task_id+field_code（拿不到逐值行 id），用复合键 task_field
        // 约定查血缘（见 evidence-drawer.js 文件头说明）；无匹配记录时抽屉走空态，不阻断展示。
        var _taskIdForEvidence = window._currentDecisionTaskId;
        var _evidenceBadge = (window.EvidenceDrawer && v.field_code && _taskIdForEvidence)
          ? window.EvidenceDrawer.renderBadge({ entityType: 'task_field', entityId: _taskIdForEvidence + '::' + v.field_code, fieldCode: v.field_code })
          : '';
        out += '<tr style="border-bottom:1px solid var(--border)">' +
          '<td style="padding:3px 8px">' + (v.field_code ? fieldLabel(v.field_code) : '-') + ' ' + _evidenceBadge + '</td>' +
          '<td style="padding:3px 8px"><span style="color:' + vColor + ';font-weight:600">' + vLabel + '</span></td>' +
          '<td style="padding:3px 8px">' + escapeHtml(v.rule_description || '-') + '</td>' +
          '<td style="padding:3px 8px">' + (v.actual_value !== undefined && v.actual_value !== null ? escapeHtml(String(v.actual_value)) : '-') + '</td>' +
          '<td style="padding:3px 8px">' + (v.limit_value !== undefined && v.limit_value !== null ? escapeHtml(String(v.limit_value)) : '-') + '</td>' +
        '</tr>';
      });
      out += '</tbody></table>';
    }
    out += '</div>';
    return out;
  }
  return '<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border)">' +
    '<div style="font-size:calc(11px * var(--font-scale));font-weight:600;color:var(--text-secondary);text-transform:uppercase;letter-spacing:.6px;margin-bottom:10px;display:flex;align-items:center;gap:6px">' + icon('list', { size: 14 }) + t('规则检验结果') + '</div>' +
    renderOneBlock(t('ML 输出检验（第一道）'), ruleResult1) +
    renderOneBlock(t('还原结果检验（第二道）'), ruleResult2) +
  '</div>';
}

function _fmtEconMoneyDelta(value) {
  if (value === null || value === undefined || value === '') return '—';
  var n = parseFloat(String(value));
  if (!isFinite(n)) return '—';
  var sign = n > 0 ? '+' : (n < 0 ? '-' : '');
  return sign + '¥' + Math.abs(n).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function _renderRecommendationEconImpact(impact) {
  if (!impact) return '';
  var basis = Array.isArray(impact.basis) ? impact.basis.join('；') : '';
  var title = basis ? ' title="' + escapeHtml(basis) + '"' : '';
  if (impact.deltaProfit === null || impact.deltaProfit === undefined) {
    var missingCoeff = basis.indexOf('经济系数') >= 0 || basis.indexOf('未配置') >= 0;
    var pendingText = missingCoeff ? t('经济系数待配置') : t('经济影响待量化');
    return '<div' + title + ' style="padding:5px 12px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:7px;background:var(--bg-hover);color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' +
      icon('info', { size: 13 }) +
      '<span style="font-weight:600">' + escapeHtml(pendingText) + '</span>' +
      '<span style="margin-left:auto;opacity:.75">' + t('边际估算，非财务核算') + '</span>' +
    '</div>';
  }
  var profit = parseFloat(String(impact.deltaProfit));
  var cost = parseFloat(String(impact.deltaCost));
  var profitColor = profit >= 0 ? 'var(--success)' : 'var(--danger)';
  var costColor = cost <= 0 ? 'var(--success)' : 'var(--danger)';
  var riskMeta = {
    high: { label: t('高') },
    mid:  { label: t('中') },
    low:  { label: t('低') }
  };
  var risk = riskMeta[impact.riskLevel] || riskMeta.mid;
  // GX-8：收益仅覆盖部分调整字段时，标注覆盖率——避免专家把部分口径收益当全量用于排序。
  var coverageNote = (impact.coverage != null && impact.coverage < 1 && Array.isArray(impact.fieldImpacts))
    ? ' <span style="color:var(--warning);font-weight:600">' + escapeHtml(t('（{n} 项中 {m} 项已量化）', { n: impact.fieldImpacts.length, m: impact.fieldImpacts.filter(function(f){ return f && f.impact != null; }).length })) + '</span>'
    : '';
  return '<div' + title + ' style="padding:5px 12px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:color-mix(in srgb, var(--color-legacy-22c55e) 5%, transparent);font-size:calc(11px * var(--font-scale))">' +
    '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--text-secondary)">' + icon('trend', { size: 13 }) + t('预计收益') +
      ' <span style="font-family:var(--font-mono,monospace);font-weight:700;color:' + profitColor + '">' + escapeHtml(_fmtEconMoneyDelta(profit)) + t('/批') + '</span>' + coverageNote + '</span>' +
    '<span style="color:var(--text-muted)">·</span>' +
    '<span style="color:var(--text-secondary)">' + t('成本 Δ') + ' <span style="font-family:var(--font-mono,monospace);font-weight:700;color:' + costColor + '">' + escapeHtml(_fmtEconMoneyDelta(cost)) + '</span></span>' +
    '<span style="color:var(--text-muted)">·</span>' +
    '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--text-secondary)">' + icon('shield', { size: 13 }) + t('风险') + ' ' + escapeHtml(risk.label) + '</span>' +
    '<span style="margin-left:auto;color:var(--text-muted);opacity:.75">' + t('边际估算，非财务核算') + '</span>' +
  '</div>';
}

// V6.3 R2：R1 决策流水线的现有中心入口。renderer 仅组装用户意图与候选载荷；
// manifest、权限、版本、证据和 O1～O5 结论仍由主进程重算，表单校验不构成授权边界。
var _decisionPipelineUi = {};
var _DECISION_PIPELINE_STEPS = [
  ['O1_CONSTRAINTS', 'O1 · 约束编译'],
  ['O2_ADMISSION', 'O2 · 候选准入'],
  ['O3_ROBUST', 'O3 · 稳健筛选'],
  ['O4_STRESS', 'O4 · 压力测试'],
  ['O5_SHIELD', 'O5 · 安全盾'],
  ['C6_RECEIPT', 'C6 · 决策收据']
];

function _decisionPipelineApiError(result, fallback) {
  if (result && result.errorCode) return String(result.errorCode) + (result.errorMsg ? '：' + String(result.errorMsg) : '');
  if (result && result.errorMsg) return String(result.errorMsg);
  if (result && result.message) return String(result.message);
  return fallback;
}

function _decisionPipelineStep(state, code) {
  var steps = state && Array.isArray(state.steps) ? state.steps : [];
  return steps.filter(function(step) { return step && step.step === code; })[0] || null;
}

/**
 * V6.7 D2：ML 预测卡的字段显示名。
 * 顺序：字段字典（权威，中文 + 单位）→ ML 侧给的 field_name（可能仍是英文代号）→ 原始代号。
 */
function _mlPredFieldLabel(p) {
  var code = p && p.field_code;
  if (code && typeof fieldText === 'function') {
    var resolved = fieldText(code, { unit: false });
    if (resolved && resolved !== String(code)) return resolved;
  }
  return (p && p.field_name) || code || '-';
}

function _decisionPipelineReasons(state) {
  var reasons = [];
  function add(value) {
    (Array.isArray(value) ? value : []).forEach(function(item) {
      var text = String(item || '').trim();
      if (text && reasons.indexOf(text) < 0) reasons.push(text);
    });
  }
  var o2 = (_decisionPipelineStep(state, 'O2_ADMISSION') || {}).output || {};
  (Array.isArray(o2.decisions) ? o2.decisions : []).forEach(function(item) { add(item && item.reason_codes); });
  add(o2.no_feasible_reason_codes);
  var o3 = (_decisionPipelineStep(state, 'O3_ROBUST') || {}).output || {};
  (Array.isArray(o3.rejected) ? o3.rejected : []).forEach(function(item) { add(item && item.reason_codes); });
  var o4 = (_decisionPipelineStep(state, 'O4_STRESS') || {}).output || {};
  (Array.isArray(o4.candidate_results) ? o4.candidate_results : []).forEach(function(item) { add(item && item.abandonment_reasons); });
  var o5 = (_decisionPipelineStep(state, 'O5_SHIELD') || {}).output || {};
  add(o5.reason_codes);
  if (state && state.failure_code) add([state.failure_code]);
  return reasons;
}

/**
 * V6.7 H1：诊断原因码上屏。口径是**中文 + 代号双显**（见 src/renderer/human-labels.js 的 REASONS 注释）：
 * 操作员看中文知道被拦在哪、下一步做什么；工程师排障要原始码去 grep 日志与审计表。
 * 未登记的码原样显示代号并标注"未登记"，绝不隐藏——隐藏会让排障失去线索，
 * 登记与否由 `npm run human:label-check` 的普查看守。
 */
function _decisionReasonsHtml(reasons) {
  return (reasons || []).map(function (raw) {
    var r = window.HumanLabels.reason(raw);
    if (!r.known) {
      return '<span class="mono" title="' + escapeHtml(t('该诊断码尚未登记中文名')) + '">' + escapeHtml(r.code) + '</span>';
    }
    return escapeHtml(r.label) +
      '<span class="mono" style="color:var(--text-muted);margin-left:3px">（' + escapeHtml(r.code) + '）</span>';
  }).join('；');
}

function _decisionPipelineSummary(code, output) {
  output = output || {};
  if (code === 'O1_CONSTRAINTS') {
    return t('约束状态：{status}', { status: output.status ? window.HumanLabels.enumLabel('runState', output.status) : t('已通过') });
  }
  if (code === 'O2_ADMISSION') {
    var decisions = Array.isArray(output.decisions) ? output.decisions : [];
    var accepted = decisions.filter(function(item) { return item && item.status !== 'REJECTED'; }).length;
    return t('候选漏斗：{accepted}/{total} 进入下一步', { accepted: accepted, total: decisions.length });
  }
  if (code === 'O3_ROBUST') {
    return t('稳健候选：{retained}/{total}', { retained: output.retained_count || 0, total: output.considered_count || 0 });
  }
  if (code === 'O4_STRESS') {
    var stressMode = output.independent_ml_recalculation === false ? t('保守区间复用，非逐场景独立重算') : t('逐场景重算');
    return t('压力结论：{kept}/{total} 未放弃；{mode}', {
      kept: Math.max(0, Number(output.candidate_count || 0) - (Array.isArray(output.abandoned_candidate_ids) ? output.abandoned_candidate_ids.length : 0)),
      total: output.candidate_count || 0,
      mode: stressMode
    });
  }
  if (code === 'O5_SHIELD') {
    return t('安全盾：{status}；禁止直接控制：{blocked}', { status: output.status || t('未知'), blocked: output.direct_control_allowed === false ? t('是') : t('未确认') });
  }
  return t('收据标识：{id}', { id: output.receipt_id || t('尚未生成') });
}

function _setDecisionPipelineOptions(taskId, response) {
  var ui = _decisionPipelineUi[taskId] || (_decisionPipelineUi[taskId] = {});
  var data = response && response.ok === true ? response.data : null;
  ui.options = data && Array.isArray(data.manifests) && Array.isArray(data.models)
    ? { manifests: data.manifests, models: data.models }
    : { manifests: [], models: [] };
  // R2 页面恢复：options 由主进程按同一授权边界附带最近流水线状态。
  // 进入页面/刷新后，RUNNING 必须仍可取消，FAILED/CANCELLED 必须仍可重试；
  // 不从 renderer 自行拼接 run_id，也不把未授权审计记录带入页面。
  if (data && Object.prototype.hasOwnProperty.call(data, 'active_run')) {
    ui.state = data.active_run || null;
  }
  ui.optionsError = data ? null : _decisionPipelineApiError(response, t('授权清单或模型加载失败'));
}

function _decisionPipelineOptionHtml(rows, kind) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return '<option value="">' + escapeHtml(kind === 'manifest' ? t('暂无可执行运行清单') : t('暂无匹配的权威模型')) + '</option>';
  }
  return rows.map(function(row) {
    var id = Number(row && row.id);
    if (!Number.isSafeInteger(id) || id <= 0) return '';
    var label = kind === 'manifest'
      ? ('#' + id + ' · ' + String(row.model_version || '') + ' · ' + String(row.evidence_snapshot_id || ''))
      : ('#' + id + ' · ' + String(row.model_version || '') + ' · ' + String(row.status || ''));
    return '<option value="' + id + '">' + escapeHtml(label) + '</option>';
  }).join('');
}

function _renderDecisionPipelinePanel(taskId, taskObj, recs, mlPredRaw) {
  var ui = _decisionPipelineUi[taskId] || {};
  var state = ui.state || null;
  var firstRec = Array.isArray(recs) && recs.length ? recs[0] : {};
  var prediction = {};
  try {
    var parsed = mlPredRaw && mlPredRaw.prediction_json ? JSON.parse(mlPredRaw.prediction_json) : {};
    prediction = Array.isArray(parsed.predictions) && parsed.predictions.length ? parsed.predictions[0] : {};
  } catch (_e) { prediction = {}; }
  var variableCode = firstRec.action_target_code || prediction.field_code || '';
  // Z1 ㉟：建议行上没有 current_value 列，真实列是落库时冻结的 current_value_at_proposal（此前恒空）
  var fromValue = firstRec.current_value_at_proposal != null ? firstRec.current_value_at_proposal
    : (firstRec.current_value != null ? firstRec.current_value : (prediction.current_value != null ? prediction.current_value : ''));
  var toValue = firstRec.suggested_range_min != null && firstRec.suggested_range_max != null
    ? (Number(firstRec.suggested_range_min) + Number(firstRec.suggested_range_max)) / 2
    : (prediction.predicted_value != null ? prediction.predicted_value : '');
  var objectiveCode = prediction.field_code || firstRec.action_target_code || '';
  var objectivePoint = prediction.predicted_value != null ? prediction.predicted_value : toValue;
  var reasons = _decisionPipelineReasons(state);
  var options = ui.options || { manifests: [], models: [] };
  var optionsReady = !ui.optionsError && options.manifests.length > 0 && options.models.length > 0;
  // Z1 ㉟：既没有可执行清单/已上岗模型、也从没跑过时，整块只留一行可展开的说明。
  // V6.8 R1 起分析不依赖本地模型，这类任务占多数；把九个输入框和六个「等待主进程权威结果」
  // 摆在专家面前，读起来像系统坏了，实际是这条路在本任务上本就不开。
  if (!state && (ui.optionsError || !optionsReady)) {
    return '<details class="data-panel" id="decisionPipelinePanel" style="margin-bottom:12px;padding:8px 12px">' +
      '<summary style="cursor:pointer;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
        icon('shield', { size: 13 }) + ' ' + escapeHtml(t('决策流水线未启用：需要本工艺已上岗的本地模型和可执行运行清单，当前没有。不影响下方逐条采纳、部分采纳或驳回。')) +
      '</summary>' +
      '<div style="margin-top:8px;font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.7">' +
        escapeHtml(ui.optionsError || t('决策流水线会用已上岗模型对候选值做准入、稳健筛选、压力测试和安全盾，并出具决策收据；本任务是云端分析，没有可用的本地模型证据，所以不启动。')) +
      '</div>' +
    '</details>';
  }
  var status = state ? window.HumanLabels.enumLabel('runState', state.status || 'UNKNOWN') : t('尚未启动');
  var statusClass = state && state.status === 'COMPLETED' ? 'tag-success' : (state && (state.status === 'FAILED' || state.status === 'CANCELLED') ? 'tag-danger' : 'tag-draft');
  var fieldLabel = function(code) {
    if (!code) return '';
    var resolved = (typeof resolveField === 'function') ? resolveField(code) : null;
    return resolved && resolved.name && resolved.name !== code ? resolved.name : '';
  };
  var html = '<div class="data-panel" id="decisionPipelinePanel" style="margin-bottom:12px">' +
    '<div class="data-panel-head" style="align-items:flex-start;gap:8px;flex-wrap:wrap">' +
      '<div><div class="data-panel-title">' + icon('shield', { size: 14, cls: 'data-panel-title-icon' }) + t('决策流水线') + '</div>' +
      '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:3px">' + escapeHtml(t('权限、版本、证据与安全结论由主进程重新核验；本页输入不构成授权。')) + '</div></div>' +
      '<span id="decisionPipelineStatusTag" class="gw-tag ' + statusClass + '" style="margin-left:auto"><span class="dot"></span>' + escapeHtml(status) + '</span>' +
      (state && state.run_id ? '<button class="btn btn-outline btn-sm" ' + gwAction('dec.pipelineRefresh', taskId) + '>' + t('刷新状态') + '</button>' : '') +
      (state && state.status === 'RUNNING' ? '<button class="btn btn-danger btn-sm" ' + gwAction('dec.pipelineCancel', taskId) + '>' + t('取消流水线') + '</button>' : '') +
      (state && (state.status === 'FAILED' || state.status === 'CANCELLED') ? '<button class="btn btn-outline btn-sm" ' + gwAction('dec.pipelineRetry', taskId) + '>' + t('重试流水线') + '</button>' : '') +
    '</div><div class="data-panel-body">';
  if (ui.error) {
    html += '<div role="alert" style="padding:8px 10px;margin-bottom:10px;border:1px solid var(--danger);border-radius:6px;color:var(--danger);background:color-mix(in srgb,var(--danger) 7%,transparent)">' +
      '<strong>' + t('流水线已安全阻断') + '</strong><div style="margin-top:3px;font-size:calc(11px * var(--font-scale));word-break:break-word">' + escapeHtml(ui.error) + '</div></div>';
  }
  if (ui.optionsError || !optionsReady) {
    html += '<div role="alert" style="padding:8px 10px;margin-bottom:10px;border:1px solid var(--warning);border-radius:6px;color:var(--warning);background:color-mix(in srgb,var(--warning) 7%,transparent)">' +
      '<strong>' + t('清单与模型选择已安全阻断') + '</strong><div style="margin-top:3px;font-size:calc(11px * var(--font-scale))">' +
      escapeHtml(ui.optionsError || t('当前任务没有同时满足权限、VALID 证据与版本约束的清单和模型')) + '</div></div>';
  }
  html += '<div style="display:grid;grid-template-columns:repeat(3,minmax(150px,1fr));gap:8px;margin-bottom:10px">' +
    '<label style="font-size:calc(11px * var(--font-scale))">' + t('运行清单 ID') + '<select id="decisionPipelineManifest" class="form-select" style="margin-top:4px;width:100%"' + (options.manifests.length ? '' : ' disabled') + '>' + _decisionPipelineOptionHtml(options.manifests, 'manifest') + '</select></label>' +
    '<label style="font-size:calc(11px * var(--font-scale))">' + t('模型注册 ID') + '<select id="decisionPipelineModel" class="form-select" style="margin-top:4px;width:100%"' + (options.models.length ? '' : ' disabled') + '>' + _decisionPipelineOptionHtml(options.models, 'model') + '</select></label>' +
    '<label style="font-size:calc(11px * var(--font-scale))">' + t('策略偏好') + '<select id="decisionPipelineStrategy" class="form-select" style="margin-top:4px;width:100%"><option value="BALANCED">' + t('平衡') + '</option><option value="CONSERVATIVE">' + t('保守') + '</option><option value="AGGRESSIVE">' + t('积极') + '</option></select></label>' +
    '<label style="font-size:calc(11px * var(--font-scale))">' + t('可调字段') + (fieldLabel(variableCode) ? '（' + escapeHtml(fieldLabel(variableCode)) + '）' : '') + '<input id="decisionPipelineVariable" class="form-input" value="' + escapeHtml(String(variableCode)) + '" style="margin-top:4px;width:100%"></label>' +
    '<label style="font-size:calc(11px * var(--font-scale))">' + t('当前值') + '<input id="decisionPipelineFrom" class="form-input" type="number" step="any" value="' + escapeHtml(String(fromValue)) + '" style="margin-top:4px;width:100%"></label>' +
    '<label style="font-size:calc(11px * var(--font-scale))">' + t('候选值') + '<input id="decisionPipelineTo" class="form-input" type="number" step="any" value="' + escapeHtml(String(toValue)) + '" style="margin-top:4px;width:100%"></label>' +
    '<label style="font-size:calc(11px * var(--font-scale))">' + t('目标字段') + (fieldLabel(objectiveCode) ? '（' + escapeHtml(fieldLabel(objectiveCode)) + '）' : '') + '<input id="decisionPipelineObjective" class="form-input" value="' + escapeHtml(String(objectiveCode)) + '" style="margin-top:4px;width:100%"></label>' +
    '<label style="font-size:calc(11px * var(--font-scale))">' + t('目标预测值') + '<input id="decisionPipelinePoint" class="form-input" type="number" step="any" value="' + escapeHtml(String(objectivePoint)) + '" style="margin-top:4px;width:100%"></label>' +
    '<label style="font-size:calc(11px * var(--font-scale))">' + t('优化方向') + '<select id="decisionPipelineSense" class="form-select" style="margin-top:4px;width:100%"><option value="maximize">' + t('最大化') + '</option><option value="minimize">' + t('最小化') + '</option></select></label>' +
  '</div>' +
  '<label style="display:block;font-size:calc(11px * var(--font-scale));margin-bottom:8px">' + t('决策目标') + '<input id="decisionPipelineGoal" class="form-input" value="' + escapeHtml(String((taskObj && (taskObj.target_summary || taskObj.task_name)) || t('在安全边界内优化当前任务'))) + '" maxlength="1000" style="margin-top:4px;width:100%"></label>' +
  '<button class="btn btn-primary btn-sm" ' + (ui.busy || !optionsReady ? 'disabled' : gwAction('dec.pipelineStart', taskId)) + '>' + (ui.busy ? t('流水线运行中…') : t('启动决策流水线')) + '</button>' +
  '<div style="display:grid;grid-template-columns:repeat(3,minmax(180px,1fr));gap:8px;margin-top:12px">';
  _DECISION_PIPELINE_STEPS.forEach(function(item) {
    var step = _decisionPipelineStep(state, item[0]);
    var stepStatus = step ? window.HumanLabels.enumLabel('runState', step.status) : (state && state.status === 'FAILED' ? t('未执行') : (state ? t('等待') : t('未启动')));
    html += '<div style="border:1px solid var(--border);border-radius:6px;padding:8px;background:var(--bg-secondary)">' +
      '<div style="display:flex;gap:6px;align-items:center"><strong>' + escapeHtml(t(item[1])) + '</strong><span class="gw-tag ' + (step ? 'tag-success' : 'tag-draft') + '" style="margin-left:auto">' + escapeHtml(stepStatus) + '</span></div>' +
      '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:6px">' + escapeHtml(step ? _decisionPipelineSummary(item[0], step.output) : (state ? t('等待主进程权威结果') : t('流水线启动后显示本步结论'))) + '</div>' +
      (step && step.output_sha256 ? '<div class="mono-num" style="font-size:calc(9px * var(--font-scale));color:var(--text-muted);margin-top:4px" title="' + escapeHtml(step.output_sha256) + '">' + escapeHtml(step.output_sha256.slice(0, 16)) + '…</div>' : '') +
    '</div>';
  });
  html += '</div>' +
    '<div style="margin-top:10px;font-size:calc(11px * var(--font-scale))"><strong>' + t('拒绝原因') + '：</strong>' + (reasons.length ? _decisionReasonsHtml(reasons) : escapeHtml(t('暂无'))) + '</div>' +
    '<div style="margin-top:5px;font-size:calc(11px * var(--font-scale))"><strong>' + t('收据标识') + '：</strong><span class="mono-num">' + escapeHtml(state && state.receipt_id ? state.receipt_id : t('尚未生成')) + '</span></div>' +
  '</div></div>';
  return html;
}

function _decisionPipelineInputValue(id) {
  var el = document.getElementById(id);
  return el ? String(el.value || '').trim() : '';
}

// 候选包只需要字段单位；字段字典统一由 app.js 的 resolveField 提供。
// 保留安全回退，避免把不存在的 fieldUnit 全局函数当成页面依赖。
function _decisionPipelineFieldUnit(code) {
  try {
    var resolved = typeof resolveField === 'function' ? resolveField(code) : null;
    return resolved && resolved.unit ? resolved.unit : '';
  } catch (_) { return ''; }
}

async function _decisionPipelineHash(value) {
  var bytes = new TextEncoder().encode(value);
  var digest = await window.crypto.subtle.digest('SHA-256', bytes);
  return Array.prototype.map.call(new Uint8Array(digest), function(v) { return v.toString(16).padStart(2, '0'); }).join('');
}

async function _startDecisionPipeline(taskId) {
  var ui = _decisionPipelineUi[taskId] || (_decisionPipelineUi[taskId] = {});
  try {
    var manifestId = parseInt(_decisionPipelineInputValue('decisionPipelineManifest'), 10);
    var modelId = parseInt(_decisionPipelineInputValue('decisionPipelineModel'), 10);
    var fromValue = parseFloat(_decisionPipelineInputValue('decisionPipelineFrom'));
    var toValue = parseFloat(_decisionPipelineInputValue('decisionPipelineTo'));
    var point = parseFloat(_decisionPipelineInputValue('decisionPipelinePoint'));
    var variable = _decisionPipelineInputValue('decisionPipelineVariable');
    var objective = _decisionPipelineInputValue('decisionPipelineObjective');
    var goal = _decisionPipelineInputValue('decisionPipelineGoal');
    var strategy = _decisionPipelineInputValue('decisionPipelineStrategy') || 'BALANCED';
    var sense = _decisionPipelineInputValue('decisionPipelineSense') || 'maximize';
    var selectableManifests = ui.options && Array.isArray(ui.options.manifests) ? ui.options.manifests : [];
    var selectableModels = ui.options && Array.isArray(ui.options.models) ? ui.options.models : [];
    if (!selectableManifests.some(function(row) { return Number(row.id) === manifestId; }) ||
        !selectableModels.some(function(row) { return Number(row.id) === modelId; })) {
      throw new Error(t('所选清单或模型不在主进程授权选项中'));
    }
    if (!Number.isSafeInteger(manifestId) || manifestId <= 0 || !Number.isSafeInteger(modelId) || modelId <= 0 || !variable || !objective || !goal || !isFinite(fromValue) || !isFinite(toValue) || !isFinite(point)) {
      throw new Error(t('请填写有效的清单、模型、字段和有限数值'));
    }
    ui.busy = true; ui.error = null;
    await viewDecisionDetail(taskId);
    var now = Date.now();
    var candidateId = 'ui-' + taskId + '-' + now;
    var unit = _decisionPipelineFieldUnit(variable);
    var objectiveUnit = _decisionPipelineFieldUnit(objective);
    var featureHash = await _decisionPipelineHash(variable + ':' + objective);
    var request = {
      manifest_id: manifestId,
      idempotency_key: 'decision-ui-' + taskId + '-' + now,
      intent: { goal: goal, preferred_strategy: strategy },
      candidates: [{
        contract: 'decision_candidate_envelope.v1', candidate_id: candidateId, source: 'WHAT_IF', snapshot_id: 'renderer-untrusted',
        process_code: 'RENDERER_UNTRUSTED', model_registry_id: modelId, feature_schema_sha256: featureHash,
        constraint_set_sha256: featureHash, variables: [{ field_code: variable, from_value: fromValue, to_value: toValue, unit: unit }],
        predicted_outcomes: Object.fromEntries([[objective, { point: point, unit: objectiveUnit }]]), ood: 'UNKNOWN',
        cvar_status: 'UNAVAILABLE', objective_values: Object.fromEntries([[objective, point]])
      }],
      objective_senses: Object.fromEntries([[objective, sense]])
    };
    var result = await window.api.decisionPipeline.start(request);
    if (!result || result.ok !== true) throw new Error(_decisionPipelineApiError(result, t('主进程拒绝启动流水线')));
    ui.state = result.data; ui.error = null;
  } catch (error) {
    ui.error = error && error.message ? error.message : t('主进程拒绝启动流水线');
    showToast(t('流水线已安全阻断') + '：' + gwApiErr(ui, t('未知错误')), 'error');
  } finally {
    ui.busy = false;
    await viewDecisionDetail(taskId);
  }
}

async function _operateDecisionPipeline(taskId, operation) {
  var ui = _decisionPipelineUi[taskId] || (_decisionPipelineUi[taskId] = {});
  var runId = ui.state && ui.state.run_id;
  if (!runId) { ui.error = t('缺少可操作的流水线标识'); await viewDecisionDetail(taskId); return; }
  try {
    ui.busy = true; ui.error = null;
    var result;
    if (operation === 'get') result = await window.api.decisionPipeline.get(runId);
    else if (operation === 'cancel') result = await window.api.decisionPipeline.cancel(runId);
    else result = await window.api.decisionPipeline.retry(runId, 'decision-ui-retry-' + taskId + '-' + Date.now());
    if (!result || result.ok !== true) throw new Error(_decisionPipelineApiError(result, t('流水线操作失败')));
    ui.state = result.data;
  } catch (error) {
    ui.error = error && error.message ? error.message : t('流水线操作失败');
    showToast(t('流水线已安全阻断') + '：' + gwApiErr(ui, t('未知错误')), 'error');
  } finally {
    ui.busy = false;
    await viewDecisionDetail(taskId);
  }
}

window.viewDecisionDetail = async function(taskId) {
  window._currentDecisionTaskId = taskId;
  // #12：点开即清未读（决策中心落点）。fire-and-forget，列表返回时按新状态重渲。
  try { if (window.api.task.setUnread) window.api.task.setUnread(taskId, false); } catch (e) { /* 忽略 */ }
  await ensureFieldMeta();
  try {
    var _fetched = await Promise.all([
      window.api.recommendation.listByTask(taskId),
      window.api.task.getById(taskId),
      window.api.ml.getPrediction(taskId).catch(function() { return null; }),
      // H4：加载经济系数（C 级商业机密，仅本地展示，静默失败）
      (window.api.economics ? window.api.economics.list().catch(function() { return null; }) : Promise.resolve(null)),
      // P3-1：加载分析快照（取两段式诊断结论 diagnosis_json，静默失败）
      window.api.audit.listDecisionSnapshots(taskId).catch(function() { return null; }),
      // N2：N1 快照是六格的权威事实源，读取失败时显式降级为“未生成”，绝不沿用置信度伪装资格。
      (window.api.productionEvidence ? window.api.productionEvidence.listByTask(taskId, 10).catch(function() { return null; }) : Promise.resolve(null)),
      // 管理摘要仅取任务级聚合误差/覆盖率，不请求预测值或实绩原文。
      (window.api.predictionObservation ? window.api.predictionObservation.summaryForTask(taskId).catch(function() { return null; }) : Promise.resolve(null)),
      (window.api.decisionPipeline && window.api.decisionPipeline.options
        ? window.api.decisionPipeline.options(taskId).catch(function(error) { return { ok: false, errorMsg: error && error.message }; })
        : Promise.resolve({ ok: false, errorMsg: t('授权清单或模型加载失败') })),
      (window.api.audit && window.api.audit.listAuditLogsByTask
        ? window.api.audit.listAuditLogsByTask(taskId).catch(function() { return []; })
        : Promise.resolve([]))
    ]);
    var recs = _fetched[0];
    var taskObj = _fetched[1];
    var mlPredRaw = _fetched[2];
    var _econRaw = _fetched[3];
    var _snapshots = _fetched[4];
    var _n2PerformanceResp = _fetched[6];
    var _decisionAuditLogs = Array.isArray(_fetched[8]) ? _fetched[8] : [];
    _setDecisionPipelineOptions(taskId, _fetched[7]);
    var _n2Performance = gwUnwrap(_n2PerformanceResp, null);
    var _n2Snapshot = null;
    try {
      var _n2RowsResp = _fetched[5];
      var _n2Rows = gwUnwrap(_n2RowsResp, []);
      if (Array.isArray(_n2Rows) && _n2Rows.length > 0 && window.api.productionEvidence) {
        var _n2Get = await window.api.productionEvidence.get(_n2Rows[0].id);
        _n2Snapshot = gwUnwrap(_n2Get, null);
      }
    } catch (_n2EvidenceErr) { _n2Snapshot = null; }
    // 构建 field_code → economics 映射（本地展示用，绝不进任何外发路径）
    var _econMap = {};
    if (_econRaw) {
      var _econRows = (_econRaw.data || _econRaw);
      if (Array.isArray(_econRows)) _econRows.forEach(function(e) { _econMap[e.field_code] = e; });
    }
    var _econImpactMap = {};
    if (window.api.econ && window.api.econ.marginalImpact && recs && recs.length > 0) {
      try {
        var _impactRows = await Promise.all(recs.map(function(r) {
          return window.api.econ.marginalImpact(r.id).catch(function() { return null; });
        }));
        _impactRows.forEach(function(resp) {
          var data = resp && resp.ok ? resp.data : (resp && resp.recommendationId ? resp : null);
          if (data && data.recommendationId !== undefined) _econImpactMap[data.recommendationId] = data;
        });
      } catch (_eImpact) { _econImpactMap = {}; }
    }
    var taskStatus = taskObj ? taskObj.task_status : '';
    window._currentDecisionRecs = recs || [];
    var pendingRecs = window._currentDecisionRecs.filter(function(r) { return r.expert_decision_status === 'pending'; });
    var pendingCount = pendingRecs.length;

    // ── F 真·多模型主流程：加载每模型仲裁 meta，判定是否分组视图 ──────────────────
    var _arbRows = [];
    try { _arbRows = (await window.api.model.listArbitration(taskId)) || []; } catch (_ae) { _arbRows = []; }
    var _modelMeta = {};          // source_model_name → { arb, breakdown, status, recCount, error, rank, best }
    var _hasMulti = false;
    var _bestModel = null;
    (function() {
      var names = {};
      (recs || []).forEach(function(r) { if (r.source_model_name) names[r.source_model_name] = true; });
      _arbRows.forEach(function(a) { if (a.model_name) names[a.model_name] = true; });
      _hasMulti = Object.keys(names).length >= 2 || _arbRows.length >= 2;
      _arbRows.forEach(function(a, i) {
        var bd = null; try { bd = a.arb_breakdown_json ? JSON.parse(a.arb_breakdown_json) : null; } catch (_e) {}
        _modelMeta[a.model_name] = { arb: a.arbitration_score, breakdown: bd, status: a.status, recCount: a.recommendation_count, error: a.error_message, rank: i };
      });
      var bestArb = -1;
      _arbRows.forEach(function(a) {
        if ((a.recommendation_count || 0) > 0 && a.arbitration_score != null && a.arbitration_score > bestArb) { bestArb = a.arbitration_score; _bestModel = a.model_name; }
      });
      if (!_bestModel) { var f = _arbRows.filter(function(a) { return (a.recommendation_count || 0) > 0; })[0]; if (f) _bestModel = f.model_name; }
      if (_bestModel && _modelMeta[_bestModel]) _modelMeta[_bestModel].best = true;
    })();
    window._decisionBestModel = _bestModel;
    // 分组视图：把建议按模型仲裁排名重排（最佳模型在前），同模型内按 id
    if (_hasMulti) {
      recs = (recs || []).slice().sort(function(a, b) {
        var ra = _modelMeta[a.source_model_name] ? _modelMeta[a.source_model_name].rank : 999;
        var rb = _modelMeta[b.source_model_name] ? _modelMeta[b.source_model_name].rank : 999;
        if (ra !== rb) return ra - rb;
        return (a.id || 0) - (b.id || 0);
      });
      window._currentDecisionRecs = recs;
    }

    // 并行执行两道规则检验（不阻塞推荐渲染，失败时静默处理）
    var ruleResult1 = null, ruleResult2 = null;
    var _ruleChecks = await Promise.allSettled([
      (async function() {
        try {
          if (mlPredRaw && mlPredRaw.prediction_json) {
            var predData = JSON.parse(mlPredRaw.prediction_json);
            return await window.api.rulecheck.checkMLOutput(taskId, { predictions: predData.predictions || [] });
          }
        } catch (_e) { /* ML 预测不存在时跳过 */ }
        return null;
      })(),
      (recs && recs.length > 0 ?
        window.api.rulecheck.checkRestored(taskId, {
          recommendations: recs.map(function(r) {
            return { field_code: r.action_target_code, suggested_range_min: r.suggested_range_min, suggested_range_max: r.suggested_range_max };
          })
        }).catch(function() { return null; }) :
        Promise.resolve(null))
    ]);
    if (_ruleChecks[0].status === 'fulfilled') ruleResult1 = _ruleChecks[0].value;
    if (_ruleChecks[1].status === 'fulfilled') ruleResult2 = _ruleChecks[1].value;

    var body = '';

    // 分析完成时间信息行
    if (taskObj && taskObj.analysis_completed_at) {
      body += '<div style="display:flex;align-items:center;gap:6px;padding:6px 10px;background:var(--bg-hover);border-radius:6px;margin-bottom:12px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
        '<span style="display:inline-flex;align-items:center;gap:4px">' + icon('clock', { size: 13 }) + t('分析完成时间：') + '</span>' +
        '<strong style="color:var(--text-primary)">' + escapeHtml(formatDate(taskObj.analysis_completed_at)) + '</strong>' +
      '</div>';
    }

    // V6.3 R2：沿用现有决策详情，不创建平行中心；六步状态均来自 decisionPipeline IPC。
    body += _renderDecisionPipelinePanel(taskId, taskObj, recs, mlPredRaw);

    // V6.8 A5：无历史模型参考时用共享三层披露；L1/L2 只给人话，原因码留在 L3。
    if (window.ThreeTierDisclosure && typeof window.ThreeTierDisclosure.renderMlNotUsedDisclosure === 'function') {
      var _mlNotUsedDisclosure = window.ThreeTierDisclosure.renderMlNotUsedDisclosure(_decisionAuditLogs);
      if (_mlNotUsedDisclosure) {
        body += '<div class="data-panel" style="margin-bottom:12px"><div class="data-panel-title">' +
          icon('activity', { size: 14 }) + t('本次模型参考') + '</div>' + _mlNotUsedDisclosure + '</div>';
      }
    }

    // B2：推理血缘卡（Phase 8 GD-5）
    try {
      var lineageRows = null;
      if (window.api.lineage) {
        var lr = await window.api.lineage.getByTask(taskId).catch(function() { return null; });
        lineageRows = gwUnwrap(lr, []);
        if (Array.isArray(lineageRows) && lineageRows.length > 0) {
          var latest = lineageRows[0];
          var routeIcons = { cloud_only: t('纯云端'), local_only: t('纯本地'), hybrid: t('混合') };
          var brains = [];
          try { brains = JSON.parse(latest.brains_used_json || '[]'); } catch(_e){ /* ignore */ }
          body += '<div style="padding:8px 12px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;margin-bottom:10px;font-size:calc(11px * var(--font-scale))">' +
            '<span style="font-weight:600;color:var(--text-secondary)">' + t('推理血缘：') + '</span>' +
            '<span style="color:var(--text-primary)">' + escapeHtml(routeIcons[latest.routing_mode] || latest.routing_mode) + '</span>' +
            (latest.escalated ? ' <span style="color:var(--warning)">↑ ' + t('已升级') + '</span>' : '') +
            ' · ' + t('最终大脑：') + '<span style="color:var(--primary)">' + escapeHtml(latest.final_brain || '—') + '</span>' +
            (brains.length > 0 ? ' · ' + t('参与：') + brains.map(function(b) { return escapeHtml(String(b.model_id||b.kind||'')); }).join(', ') : '') +
            (latest.total_latency_ms ? ' · ' + t('耗时 {ms}ms', { ms: latest.total_latency_ms }) : '') +
          '</div>';
        }
      }
    } catch (_lineageErr) { /* 血缘查询失败不影响主流程 */ }

    // ML 量化预测卡（若该任务有 ML 预测结果）—— P1 母本：出处/可信度 = 一等视觉公民（§11.2）
    if (mlPredRaw && mlPredRaw.prediction_json) {
      try {
        var _mlPredData = JSON.parse(mlPredRaw.prediction_json || '{}');
        var _mlPreds = _mlPredData.predictions || [];
        if (_mlPreds.length > 0) {
          // 字段分级 → 脱敏档映射（A 核心=P0 屏蔽 / B 敏感=P1 扰动 / C 普通=P3 直传），真实数据源
          var _gradeMap = {};
          try {
            var _gradeRows = await window.api.field.listAll();
            var _gr = (_gradeRows && _gradeRows.data) ? _gradeRows.data : (Array.isArray(_gradeRows) ? _gradeRows : []);
            _gr.forEach(function(g) { if (g && g.field_code) _gradeMap[g.field_code] = g.classification; });
          } catch (_ge) { /* 离线：留空，逐条不显脱敏徽标 */ }
          var _gradeToP = { A: 'P0', B: 'P1', C: 'P3' };

          var _mlSrcBadge = _mlPredData.source === 'xgboost'
            ? '<span class="gw-tag tag-success">XGBoost</span>'
            : '<span class="gw-tag tag-draft">' + t('公式推算') + '</span>';
          body += '<div class="data-panel" style="margin-bottom:12px">' +
            '<div class="data-panel-head" style="flex-wrap:wrap;gap:6px">' +
              '<div class="data-panel-title">' + icon('activity', { size: 14, cls: 'data-panel-title-icon' }) + t('ML 量化预测') + '</div>' +
              '<div class="data-panel-actions" style="flex-wrap:wrap;gap:6px">' +
                _mlSrcBadge + provBadge('ml') + oodBadge(_mlPredData.ood_status) + freshness('T₀', t('本次预测时点')) +
                '<span style="font-size:var(--text-xs);color:var(--text-muted)">' + t('模型版本：') + escapeHtml(mlPredRaw.model_version || 'N/A') + '</span>' +
              '</div>' +
            '</div>' +
            '<div class="data-panel-body" style="display:flex;flex-wrap:wrap;gap:8px">';
          _mlPreds.slice(0, 8).forEach(function(p) {
            var hasCI = p.q10 != null && p.q90 != null;
            var grade = _gradeMap[p.field_code];
            var pBadge = grade ? desensBadge(_gradeToP[grade] || 'P3') : '';
            body += '<div style="background:var(--color-bg-base);border:1px solid var(--color-border-base);border-radius:var(--radius-sm);padding:8px 12px;min-width:160px;flex:1 0 160px">' +
              // V6.7 D2：原为 `p.field_name || p.field_code`，而 field_name 来自 Python 侧
              // ml/engines/training.py 的 CN_LABEL_NAMES——那张表的键还是 CTE_value / true_density
              // 这批**已作废的旧大写码**，与真实 prod_needle_coke_* 一个都对不上，于是恒回退成代号。
              // 字段字典里「煅烧针状焦热膨胀系数」一直都在，先查字典。
              '<div class="txt-1line" style="font-size:var(--text-xs);color:var(--text-muted);margin-bottom:4px" title="' + escapeHtml(String(p.field_code || '')) + '">' + escapeHtml(_mlPredFieldLabel(p)) + '</div>' +
              '<div style="font-size:calc(16px * var(--font-scale));font-weight:700;color:var(--accent)">' + fmtNum(p.predicted_value, { unit: p.unit }) + '</div>' +
              (p.current_value != null ? '<div style="font-size:var(--text-xs);color:var(--text-muted)">' + t('当前：') + fmtNum(p.current_value, { unit: p.unit }) + '</div>' : '') +
              (hasCI ? '<div style="margin-top:6px">' + confWhisker({ q10: p.q10, q50: p.predicted_value, q90: p.q90, unit: p.unit }) + '</div>' : '') +
              (pBadge ? '<div style="margin-top:6px">' + pBadge + '</div>' : '') +
            '</div>';
          });
          body += '</div></div>';
        }
      } catch (_e2) { /* ML预测解析失败时静默跳过 */ }
    }

    // P3-1：两段式诊断结论卡（在建议列表上方）。取最近一条含 diagnosis_json 的快照。
    try {
      var _snapRows = gwUnwrap(_snapshots, []);
      if (Array.isArray(_snapRows)) {
        var _diagSnap = _snapRows.filter(function(s) { return s && s.diagnosis_json; })[0];
        if (_diagSnap) {
          var _diag = null;
          try { _diag = JSON.parse(_diagSnap.diagnosis_json); } catch (_de) { _diag = null; }
          if (_diag) {
            // F8：复盘诊断允许零条“参数建议”，其正式产物是快照中的结构化诊断发现。
            if (_diag.review_diagnosis) {
              var _findings = Array.isArray(_diag.diagnostic_findings) ? _diag.diagnostic_findings : [];
              var _reviewRisk = _diag.risk_analysis && Array.isArray(_diag.risk_analysis.risk_items) ? _diag.risk_analysis.risk_items : [];
              var _reviewHtml = '<div style="padding:10px 14px;background:var(--bg-secondary);border:1px solid var(--border);border-left:3px solid var(--accent);border-radius:6px;margin-bottom:12px">' +
                '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:8px;display:flex;align-items:center;gap:6px">' + icon('search', { size: 14 }) + t('复盘诊断结论') +
                '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);font-weight:400;margin-left:8px">' + t('本次仅生成诊断，不包含参数调整建议') + '</span></div>';
              if (_diag.summary) _reviewHtml += '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-primary);margin-bottom:8px">' + escapeHtml(String(_diag.summary)) + '</div>';
              if (_findings.length > 0) {
                _reviewHtml += '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + t('关键发现：') + '</div><ul style="margin:0 0 8px 18px;padding:0">';
                _findings.slice(0, 8).forEach(function(f) {
                  var _fields = Array.isArray(f.related_fields) && f.related_fields.length ? ' — ' + f.related_fields.join('、') : '';
                  var _evidence = f.evidence ? '（' + f.evidence + '）' : '';
                  _reviewHtml += '<li style="font-size:calc(11px * var(--font-scale));color:var(--text-primary);margin-bottom:3px">' + escapeHtml(String(f.finding || '')) +
                    '<span style="color:var(--text-muted)">' + escapeHtml(_fields + _evidence) + '</span></li>';
                });
                _reviewHtml += '</ul>';
              }
              if (_reviewRisk.length > 0) {
                _reviewHtml += '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + t('风险提示：') + '</div><ul style="margin:0 0 0 18px;padding:0">';
                _reviewRisk.slice(0, 5).forEach(function(r) {
                  _reviewHtml += '<li style="font-size:calc(11px * var(--font-scale));color:var(--text-primary);margin-bottom:3px">' + escapeHtml(String(r.risk_description || r.risk_type || '')) + '</li>';
                });
                _reviewHtml += '</ul>';
              }
              _reviewHtml += '</div>';
              body += _reviewHtml;
            } else {
            var _anoms = Array.isArray(_diag.anomalies) ? _diag.anomalies : [];
            var _rcr = Array.isArray(_diag.root_cause_ranking) ? _diag.root_cause_ranking : [];
            var _sevColor = { high: 'var(--danger)', medium: 'var(--warning)', low: 'var(--text-secondary)' };
            var _diagHtml = '<div style="padding:10px 14px;background:var(--bg-secondary);border:1px solid var(--border);border-left:3px solid var(--accent);border-radius:6px;margin-bottom:12px">' +
              '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:8px;display:flex;align-items:center;gap:6px">' + icon('search', { size: 14 }) + t('两段式诊断结论') + '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);font-weight:400;margin-left:8px">' + t('第一阶段工况诊断（建议已据此生成）') + '</span></div>';
            if (_diag.summary) {
              _diagHtml += '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-primary);margin-bottom:8px">' + escapeHtml(String(_diag.summary)) + '</div>';
            }
            if (_rcr.length > 0) {
              _diagHtml += '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + t('根因排序（按置信度）：') + '</div><ol style="margin:0 0 8px 18px;padding:0">';
              _rcr.slice(0, 5).forEach(function(r) {
                var _rf = Array.isArray(r.related_fields) ? r.related_fields.join('、') : '';
                _diagHtml += '<li style="font-size:calc(11px * var(--font-scale));color:var(--text-primary);margin-bottom:2px">' + escapeHtml(String(r.cause || '')) +
                  (r.confidence != null ? ' <span style="color:var(--text-muted)">(' + escapeHtml(String(r.confidence)) + ')</span>' : '') +
                  (_rf ? ' <span style="color:var(--text-muted)">— ' + escapeHtml(_rf) + '</span>' : '') + '</li>';
              });
              _diagHtml += '</ol>';
            }
            if (_anoms.length > 0) {
              _diagHtml += '<div style="display:flex;flex-wrap:wrap;gap:6px">';
              _anoms.slice(0, 10).forEach(function(a) {
                var _c = _sevColor[a.severity] || 'var(--text-secondary)';
                _diagHtml += '<span style="font-size:calc(10px * var(--font-scale));padding:2px 8px;border-radius:8px;background:var(--bg-primary);border:1px solid ' + _c + ';color:' + _c + '" title="' + escapeHtml(String(a.field || '') + (a.observation ? '：' + a.observation : '')) + '">' + (a.field ? escapeHtml(fieldText(a.field, { unit: false })) : '?') + '</span>';
              });
              _diagHtml += '</div>';
            }
            _diagHtml += '</div>';
            body += _diagHtml;
            }
          }
        }
      }
    } catch (_diagErr) { /* 诊断卡渲染失败不影响主流程 */ }

    // G7：工具调用轨迹折叠区（模型作答前请求了哪些本地只读工具、回了什么——可信度证据）
    try {
      var _snapRows2 = gwUnwrap(_snapshots, []);
      if (Array.isArray(_snapRows2)) {
        var _toolSnap = _snapRows2.filter(function(s) { return s && s.tool_trace_json; })[0];
        if (_toolSnap) {
          var _trace = null;
          try { _trace = JSON.parse(_toolSnap.tool_trace_json); } catch (_te) { _trace = null; }
          if (Array.isArray(_trace) && _trace.length > 0) {
            var _toolHtml = '<details style="margin-bottom:12px;border:1px solid var(--border);border-left:3px solid var(--accent);border-radius:6px;background:var(--bg-secondary)">' +
              '<summary style="padding:8px 14px;cursor:pointer;font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + icon('wrench', { size: 12 }) + ' ' + t('工具调用轨迹') +
              '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);font-weight:400;margin-left:8px">' + t('模型作答前请求了 {n} 轮本地只读工具（结果已脱敏）', { n: _trace.length }) + '</span></summary>' +
              '<div style="padding:4px 14px 10px">';
            _trace.forEach(function(rd) {
              _toolHtml += '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin:6px 0 2px">' + t('第 {n} 轮：', { n: escapeHtml(String(rd.round)) }) + '</div>';
              var _results = Array.isArray(rd.results) ? rd.results : [];
              _results.forEach(function(rr) {
                var _payload = rr.ok ? JSON.stringify(rr.result) : (t('错误：') + (rr.error || ''));
                _toolHtml += '<div style="font-family:var(--font-mono);font-size:calc(10px * var(--font-scale));color:var(--text-primary);margin:2px 0;word-break:break-all">' +
                  '<span style="color:' + (rr.ok ? 'var(--success)' : 'var(--danger)') + '">' + escapeHtml(String(rr.tool || '?')) + '</span> → ' + escapeHtml(String(_payload)) + '</div>';
              });
            });
            _toolHtml += '</div></details>';
            body += _toolHtml;
          }
        }
      }
    } catch (_toolErr) { /* 工具轨迹渲染失败不影响主流程 */ }

    // 分析结论上图：把拦截/违规/动作目标/依据字段按严重度着色叠加到工艺图谱（只读）
    try { body += await _buildDecisionGraphOverlaySection(taskId, taskObj, recs, ruleResult1, ruleResult2, _snapshots, mlPredRaw); }
    catch (_ovErr) { /* 叠加图构建失败不影响主决策流程 */ }

    // ── F 多模型：仲裁排名总览（≥2 个模型参与时显示）────────────────────────────
    if (_hasMulti && _arbRows.length > 0) {
      var _hasArb = _arbRows.some(function(a) { return a.arbitration_score != null; });
      var _arbTbl = '<div class="data-panel" style="margin-bottom:12px">' +
        '<div class="data-panel-head" style="flex-wrap:wrap;gap:6px">' +
          '<div class="data-panel-title">' + icon('scale', { size: 14, cls: 'data-panel-title-icon' }) + t('多模型仲裁排名') +
            '<span style="font-size:calc(10px * var(--font-scale));font-weight:400;color:var(--text-muted);margin-left:8px">' + t('每个模型各走完整安全链路独立分析') + '</span>' +
          '</div>' +
          (_bestModel && pendingCount > 0
            ? '<button class="gw-btn-outline" style="padding:4px 10px;font-size:calc(12px * var(--font-scale));display:inline-flex;align-items:center;gap:4px" ' + gwAction('dec.adoptBestRejectRest', taskId) + ' title="' + escapeHtml(t('采纳仲裁最佳模型的全部待决建议，并驳回其余模型的待决建议')) + '">' + icon('check', { size: 13 }) + t('采纳最佳模型，驳回其余') + '</button>'
            : '') +
        '</div>' +
        '<div class="data-panel-body" style="overflow-x:auto">' +
        '<table class="gw-table w-full text-left" style="font-size:calc(12px * var(--font-scale))"><thead class="sticky-head"><tr>' +
          '<th class="col-num">#</th><th>' + t('模型') + '</th>' +
          (_hasArb ? '<th class="col-num">' + t('仲裁分') + '</th><th class="col-num">' + t('相似度') + '</th><th class="col-num">' + t('安全合规') + '</th><th class="col-num">' + t('可信度') + '</th>' : '') +
          '<th class="col-num">' + t('建议数') + '</th><th>' + t('状态') + '</th></tr></thead><tbody>';
      _arbRows.forEach(function(a, i) {
        var bd = _modelMeta[a.model_name] ? _modelMeta[a.model_name].breakdown : null;
        var isBest = a.model_name === _bestModel;
        var arbStr = a.arbitration_score != null ? (a.arbitration_score * 5).toFixed(2) + '/5' : '—';
        var arbColor = a.arbitration_score != null
          ? (a.arbitration_score >= 0.7 ? 'var(--success)' : (a.arbitration_score >= 0.4 ? 'var(--warning)' : 'var(--danger)'))
          : 'var(--text-muted)';
        var okFail = (a.status === 'success' && (a.recommendation_count || 0) > 0);
        _arbTbl += '<tr' + (isBest ? ' style="background:color-mix(in srgb, var(--success) 6%, transparent)"' : '') + '>' +
          '<td class="mono-num">' + (i + 1) + '</td>' +
          '<td>' + escapeHtml(a.model_name) + (isBest ? ' <span class="gw-tag tag-success" style="font-size:calc(10px * var(--font-scale))"><span class="dot"></span>' + t('最佳') + '</span>' : '') + '</td>' +
          (_hasArb
            ? '<td class="mono-num"><strong style="color:' + arbColor + '">' + arbStr + '</strong></td>' +
              '<td class="mono-num">' + (bd && bd.d1_similarity != null ? Math.round(bd.d1_similarity * 100) + '%' : '—') + '</td>' +
              '<td class="mono-num">' + (bd && bd.d2_safety != null ? Math.round(bd.d2_safety * 100) + '%' : '—') + '</td>' +
              '<td class="mono-num">' + (bd && bd.d3_trust != null ? Math.round(bd.d3_trust * 100) + '%' : '—') + '</td>'
            : '') +
          '<td class="mono-num">' + (a.recommendation_count || 0) + '</td>' +
          '<td>' + (okFail
            ? '<span class="gw-tag tag-success"><span class="dot"></span>' + t('成功') + '</span>'
            : '<span class="gw-tag tag-danger"><span class="dot"></span>' + t('失败') + '</span>' + (a.error_message ? ' <button type="button" class="gw-info-icon" aria-label="' + escapeHtml(t('查看失败原因')) + '" title="' + escapeHtml(gwApiErr({ ok: false, errorMsg: a.error_message }, t('未知错误'))) + '" ' + gwAction('dec.showErrorToast', gwApiErr({ ok: false, errorMsg: a.error_message }, t('未知错误'))) + '>' + icon('info',{size:13}) + '</button>' : '')) +
          '</td></tr>';
      });
      _arbTbl += '</tbody></table>';
      if (!_hasArb) {
        _arbTbl += '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:6px;display:flex;align-items:center;gap:4px">' + icon('info', { size: 12 }) + t('仅当 ≥2 个模型成功产出建议且 multi.model.dispatch 许可证有效时计算仲裁分') + '</div>';
      }
      _arbTbl += '</div></div>';
      body += _arbTbl;
    }

    // B18: batch buttons + B3 DPO 对比
    if (pendingCount > 0) {
      body += '<div style="display:flex;align-items:center;gap:8px;padding-bottom:12px;margin-bottom:12px;border-bottom:1px solid var(--border)">' +
        '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);flex:1">' + t('{n} 条待决策', { n: pendingCount }) + '</span>' +
        (recs && recs.length >= 2 && window.api.dpo
          ? '<button class="btn btn-outline btn-sm" style="display:inline-flex;align-items:center;gap:4px" title="' + escapeHtml(t('DPO 偏好对比：由本地大模型作为裁判，对两条候选建议做优劣评判，结果用于沉淀人工偏好语料（DPO 微调用），不影响你的采纳/驳回决策')) + '" ' + gwAction('dec.launchDpoJudge', taskId) + '>' + icon('scale',{size:13}) + ' ' + t('方案优选对比') + '</button>'
          : '') +
        '<button class="btn btn-primary btn-sm" ' + gwAction('dec.batchDecideAll', 'accepted', taskId) + '>' + t('全部采纳') + '</button>' +
        '<button class="btn btn-danger btn-sm" ' + gwAction('dec.batchDecideAll', 'rejected', taskId) + '>' + t('全部驳回') + '</button>' +
      '</div>';
    }

    if (!recs || recs.length === 0) {
      body += '<div class="empty-state"><p>' + t('暂无推荐结果') + '</p></div>';
    } else {
      // H4：经济性标注摘要栏（仅在有至少一条建议配置了系数时显示）
      var _econConfigCount = recs.filter(function(r) { return r.action_target_code && _econMap[r.action_target_code]; }).length;
      if (_econConfigCount > 0) {
        var _econNote = _econConfigCount < recs.length
          ? t('基于 ') + _econConfigCount + '/' + recs.length + t(' 个建议字段的系数（未配字段经济影响未计入）')
          : t('全部 ') + recs.length + t(' 个建议字段均已配置经济系数');
        body += '<div style="display:flex;align-items:center;gap:8px;padding:6px 10px;background:color-mix(in srgb, var(--info) 6%, transparent);border:1px solid color-mix(in srgb, var(--info) 18%, transparent);border-radius:6px;margin-bottom:10px">' +
          '<span style="font-size:calc(12px * var(--font-scale));color:var(--primary,var(--color-legacy-3b82f6));font-weight:600">¥ ' + t('经济性标注') + '</span>' +
          '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);flex:1">' + escapeHtml(_econNote) + '</span>' +
          '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);opacity:.7">' + t('系数仅本地可见，不出境') + '</span>' +
        '</div>';
      }
      var _lastGroupModel = null;
      recs.forEach(function(r) {
        // F 多模型：模型分组头（仲裁分 + 最佳标记 + 本模型批量决策）
        if (_hasMulti && r.source_model_name && r.source_model_name !== _lastGroupModel) {
          _lastGroupModel = r.source_model_name;
          var _gm = _modelMeta[r.source_model_name] || {};
          var _gArb = _gm.arb != null ? (_gm.arb * 5).toFixed(2) + '/5' : null;
          var _gIsBest = r.source_model_name === _bestModel;
          var _gPending = (window._currentDecisionRecs || []).filter(function(x) { return x.source_model_name === r.source_model_name && x.expert_decision_status === 'pending'; }).length;
          body += '<div style="display:flex;align-items:center;gap:8px;margin:14px 0 8px;padding:6px 10px;background:var(--bg-secondary);border-left:3px solid ' + (_gIsBest ? 'var(--success)' : 'var(--accent)') + ';border-radius:4px">' +
            '<span style="font-size:calc(13px * var(--font-scale));font-weight:700;color:var(--text-primary);display:inline-flex;align-items:center;gap:5px">' + icon('cpu', { size: 14 }) + escapeHtml(r.source_model_name) + '</span>' +
            (_gIsBest ? '<span class="gw-tag tag-success" style="font-size:calc(10px * var(--font-scale))"><span class="dot"></span>' + t('最佳') + '</span>' : '') +
            (_gArb ? '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('仲裁分 ') + _gArb + '</span>' : '') +
            '<span style="flex:1"></span>' +
            (_gPending > 0
              ? '<button class="btn btn-primary btn-sm" style="padding:3px 9px" ' + gwAction('dec.acceptModelGroup', taskId, r.source_model_name) + '>' + t('采纳本模型') + '</button>' +
                '<button class="btn btn-danger btn-sm" style="padding:3px 9px" ' + gwAction('dec.rejectModelGroup', taskId, r.source_model_name) + '>' + t('驳回本模型') + '</button>'
              : '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('已全部决策') + '</span>') +
          '</div>';
        }
        // V6.7 D2：同一个 rejected 曾有「已拒绝/已驳回/建议被驳回/裸 rejected」四种说法，
        // 统一走人语注册表。
        var statusLabel = window.HumanLabels.enumLabel('decision', r.expert_decision_status);
        var unitStr = r.unit ? ' (' + escapeHtml(r.unit) + ')' : '';
        // 动作方向枚举转中文（模型原样输出 increase/decrease/hold，直接上屏中文用户看不懂）；
        // 与规则中心详情共用 app.js 的领域标签 helper，未知值仍保留并转义，不吞信息。
        var _dirLabel = escapeHtml(actionDirectionLabel(r.action_direction));
        // B17: recommendation confidence bar；只接受有 ML 预测证据支撑的聚合分值。
        var confPct = r.confidence_level === 'high' ? 90 : (r.confidence_level === 'medium' ? 55 : 20);
        var confColor = r.confidence_level === 'high' ? 'var(--success)' : (r.confidence_level === 'medium' ? 'var(--warning)' : 'var(--danger)');
        var confLabel = r.confidence_level === 'high' ? t('高') : (r.confidence_level === 'medium' ? t('中') : t('低'));
        // 无 ML 预测的任务忽略历史派生聚合值，避免把未运行的验证当作可信度分量。
        var _hasMlConfidence = (r.confidence_score != null && Number.isFinite(r.confidence_score));
        var _aggConf = (_hasMlConfidence && r.aggregated_confidence != null && Number.isFinite(r.aggregated_confidence)) ? r.aggregated_confidence : null;
        if (_aggConf !== null) {
          confPct = Math.round(_aggConf * 100);
          confColor = confPct >= 70 ? 'var(--success)' : (confPct >= 40 ? 'var(--warning)' : 'var(--danger)');
          confLabel = confPct >= 70 ? t('高') : (confPct >= 40 ? t('中') : t('低'));
        }
        var _mlPct = (r.confidence_score != null && Number.isFinite(r.confidence_score)) ? Math.round(r.confidence_score * 100) + '%' : t('待更新');
        var _confTooltip = t('ML置信度') + ':' + _mlPct;
        var confBar = '<div style="display:flex;align-items:center;gap:8px;padding:5px 12px;background:var(--bg-hover);border-bottom:1px solid var(--border)">' +
          '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);white-space:nowrap" title="' + escapeHtml(_confTooltip) + '">' + t('置信度') + (_aggConf !== null ? ' ⊕' : '') + '</span>' +
          '<div style="flex:1;height:5px;background:var(--border);border-radius:3px;overflow:hidden">' +
            '<div style="height:100%;width:' + confPct + '%;background:' + confColor + ';border-radius:3px"></div>' +
          '</div>' +
          '<span style="font-size:calc(11px * var(--font-scale));color:' + confColor + ';font-weight:600;white-space:nowrap" title="' + escapeHtml(_confTooltip) + '">' + confLabel + ' ' + confPct + '%</span>' +
        '</div>';
        // 部分采纳内联表单：预填建议范围中间值
        var partialMidVal = '';
        if (r.suggested_range_min !== null && r.suggested_range_max !== null) {
          partialMidVal = ((r.suggested_range_min + r.suggested_range_max) / 2);
        } else if (r.suggested_range_min !== null) {
          partialMidVal = r.suggested_range_min;
        } else if (r.suggested_range_max !== null) {
          partialMidVal = r.suggested_range_max;
        }
        var partialRangeHint = (r.suggested_range_min !== null || r.suggested_range_max !== null)
          ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:8px">' + t('建议范围：') +
              (r.suggested_range_min !== null ? r.suggested_range_min : '?') + ' ~ ' +
              (r.suggested_range_max !== null ? r.suggested_range_max : '?') + escapeHtml(r.unit ? ' ' + r.unit : '') +
            '</div>'
          : '';
        // ── Phase 11-T2：ISA-101 P1/P4 双模态告警卡 ──────────────────────────
        // physics_check_passed 字段仅在 Phase 9 图谱模式路径下写入（旧记录为 null → 不显示告警）
        var _physicsChecked = (r.physics_check_passed !== null && r.physics_check_passed !== undefined);
        var _p1Blocked = _physicsChecked && (r.physics_check_passed === 0 || r.physics_check_passed === '0');
        var _p4Passed  = _physicsChecked && !_p1Blocked;
        // P1：红光边框；P4：蓝边灰卡；默认：原样式
        var _cardExtraStyle = _p1Blocked
          ? 'border:1px solid color-mix(in srgb, var(--danger) 40%, transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--danger) 30%, transparent),0 0 8px color-mix(in srgb, var(--danger) 12%, transparent);'
          : (_p4Passed ? 'border-left:4px solid var(--accent);' : '');
        // P1 拦截横幅（插在卡片最顶部）
        var _p1Banner = _p1Blocked
          ? '<div style="padding:6px 12px;background:color-mix(in srgb, var(--danger) 12%, transparent);border-bottom:1px solid color-mix(in srgb, var(--danger) 30%, transparent);display:flex;align-items:center;gap:6px">' +
              '<span style="font-size:calc(12px * var(--font-scale));font-weight:700;color:var(--danger,var(--color-legacy-e11d48));display:inline-flex;align-items:center;gap:4px">' + icon('alert', { size: 14, color: 'var(--danger,var(--color-legacy-e11d48))' }) + t('拦截警告') + '</span>' +
              '<span style="font-size:calc(11px * var(--font-scale));color:var(--danger,var(--color-legacy-e11d48));flex:1">' + escapeHtml(r.block_reason || 'PHYSICS_CONSTRAINT_VIOLATION') + '</span>' +
            '</div>'
          : '';
        // P4 通过角标（插在卡片最底部 body 之后，操作区之前）
        var _p4Footnote = _p4Passed
          ? '<div style="padding:5px 12px;border-top:1px solid var(--border);background:color-mix(in srgb, var(--color-legacy-4fc3f7) 4%, transparent)">' +
              '<span style="display:inline-flex;align-items:center;gap:4px;font-size:calc(10px * var(--font-scale));color:var(--accent)">' + icon('check', { size: 12, color: 'var(--accent)' }) + t('已通过图谱时序回溯与质量守恒校验') + '</span>' +
            '</div>'
          : '';
        // P2-1: 证据字段 chips（依据了哪些测点）
        var _efItems = null;
        try { _efItems = r.evidence_fields_json ? JSON.parse(r.evidence_fields_json) : null; } catch (_e) {}
        var _evidenceRow = '';
        if (_efItems && _efItems.length > 0) {
          var _efChips = _efItems.map(function(ef) {
            var _dirIcon = ef.direction === 'high' ? '↑' : (ef.direction === 'low' ? '↓' : '~');
            var _dirColor = ef.direction === 'high' ? 'var(--success,var(--color-legacy-22c55e))' : (ef.direction === 'low' ? 'var(--danger,var(--color-legacy-e11d48))' : 'var(--text-muted)');
            var _tipAttr = ' title="' + escapeHtml(String(ef.field_code || '') + (ef.note ? '：' + ef.note : '')) + '"';
            return '<span' + _tipAttr + ' style="display:inline-flex;align-items:center;gap:2px;padding:1px 6px;background:var(--bg-hover);border:1px solid var(--border);border-radius:10px;font-size:calc(10px * var(--font-scale));cursor:default;white-space:nowrap">' +
              escapeHtml(fieldText(ef.field_code, { unit: false })) +
              '<span style="color:' + _dirColor + ';font-weight:700">' + _dirIcon + '</span>' +
            '</span>';
          }).join(' ');
          _evidenceRow = '<div style="padding:4px 12px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
            '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);white-space:nowrap">' + t('依据字段') + '</span>' +
            '<div style="display:flex;flex-wrap:wrap;gap:4px">' + _efChips + '</div>' +
          '</div>';
        } else {
          _evidenceRow = '<div style="padding:3px 12px;border-bottom:1px solid var(--border)">' +
            '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);opacity:.5;font-style:italic">' + t('未声明依据') + '</span>' +
          '</div>';
        }
        // P3-2：模型自检警告行（非空 violations 时显示琥珀色提示，不自动驳回）
        var _selfCheckWarn = '';
        if (r.self_check_flag === 1 || r.self_check_flag === '1') {
          var _scViolDetail = r.self_check_violation ? '：' + r.self_check_violation : '';
          _selfCheckWarn = '<div style="padding:4px 12px;background:color-mix(in srgb, var(--warning) 10%, transparent);border-bottom:1px solid color-mix(in srgb, var(--warning) 30%, transparent);display:flex;align-items:center;gap:6px">' +
            '<span style="display:inline-flex;align-items:center;gap:4px;font-size:calc(11px * var(--font-scale));font-weight:600;color:var(--warning,var(--color-legacy-f59e0b))">' + icon('alert', { size: 13, color: 'var(--warning,var(--color-legacy-f59e0b))' }) + t('模型自检发现潜在违规') + '</span>' +
            '<span style="font-size:calc(10px * var(--font-scale));color:var(--warning,var(--color-legacy-f59e0b));opacity:.85">' + escapeHtml(_scViolDetail) + '</span>' +
          '</div>';
        }
        // H4 经济性标注芯片（C 级商业机密，仅本地展示，绝不出境）
        var _ec = r.action_target_code ? _econMap[r.action_target_code] : null;
        var _econChip = '';
        if (_ec) {
          var _ecSign = _ec.value >= 0 ? '+' : '';
          var _ecUnitLabel = r.unit ? '/' + r.unit : t('/单位变化');
          _econChip = '<div style="padding:4px 12px;background:color-mix(in srgb, var(--info) 6%, transparent);border-bottom:1px solid var(--border);display:flex;align-items:center;gap:6px">' +
            '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">¥ ' + t('经济影响系数') + '</span>' +
            '<span style="font-size:calc(12px * var(--font-scale));color:var(--primary,var(--color-legacy-3b82f6));font-weight:600;font-family:var(--font-mono,monospace)">' + escapeHtml(_ecSign + _ec.value + ' ' + (_ec.currency||'CNY') + _ecUnitLabel) + '</span>' +
            (_ec.note ? '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);opacity:.8">· ' + escapeHtml(_ec.note) + '</span>' : '') +
          '</div>';
        }
        var _econImpactRow = _renderRecommendationEconImpact(_econImpactMap[r.id]);
        // V6.0 G5c：三层披露组件样板接入（规则 #16）——L1 一句话结论 + L2 六格证据卡，L3 复用 EvidenceDrawer。
        // 六格数据来源：数据等级=暂无逐建议数据等级字段，显式留"未知"（缺项声明不阻断，永久规则 #15②）；
        // 模型资格=聚合置信度分级；OOD=本次 ML 预测的分布内/边界/外（任务级信号，逐条复用）；
        // 规则=物理约束/自检两道检验结果；区间=建议范围；风险=risk_notes 或高优先级提示。
        var _disclosureBlock = '';
        if (window.ThreeTierDisclosure) {
          // N2：优先消费 N1 已落库的正式证据快照；旧记录无快照时才保留 G5c 的兼容展示，
          // 并明确显示“未知”，不得用置信度替代模型资格或数据等级。
          var _n2Model = _buildN2Disclosure(_n2Snapshot, r, taskId);
          if (_n2Model) {
            _disclosureBlock = window.ThreeTierDisclosure.render(_n2Model);
          } else {
          var _ttdOodStatus = (typeof _mlPredData !== 'undefined' && _mlPredData) ? _mlPredData.ood_status : null;
          var _ttdOodMap = {
            in_dist: { value: t('域内'), tone: 'success' },
            near_boundary: { value: t('边界区域'), tone: 'warning' },
            out_of_dist: { value: t('域外'), tone: 'danger' },
          };
          var _ttdRules;
          if (_p1Blocked) _ttdRules = { value: t('硬违规'), tone: 'danger', detail: r.block_reason || '' };
          else if (r.self_check_flag === 1 || r.self_check_flag === '1') _ttdRules = { value: t('自检警告'), tone: 'warning', detail: r.self_check_violation || '' };
          else if (_p4Passed) _ttdRules = { value: t('已通过'), tone: 'success' };
          else if (ruleResult2 && ruleResult2.determinate !== false) {
            // Z1 ㉟：第二道（还原结果）规则检验在本页已真跑过；逐条按本建议字段取结论，不再因
            // physics_check_passed 未回写而恒显「未知」。
            var _ttdViol = (ruleResult2.violations || []).filter(function(v) { return v && v.field_code === r.action_target_code && v.violation_level !== 'PASS'; });
            var _ttdHard = _ttdViol.filter(function(v) { return v.violation_level === 'HARD_VIOLATION'; });
            _ttdRules = _ttdHard.length
              ? { value: t('硬违规'), tone: 'danger', detail: _ttdHard.map(function(v) { return v.rule_description || ''; }).join('；') }
              : (_ttdViol.length
                ? { value: t('软警告'), tone: 'warning', detail: _ttdViol.map(function(v) { return v.rule_description || ''; }).join('；') }
                : { value: t('已通过'), tone: 'success' });
          }
          else _ttdRules = null;
          var _ttdInterval = (r.suggested_range_min !== null || r.suggested_range_max !== null)
            ? { value: (r.suggested_range_min !== null ? r.suggested_range_min : '?') + ' ~ ' + (r.suggested_range_max !== null ? r.suggested_range_max : '?') + (r.unit || ''), tone: 'muted' }
            : null;
          var _ttdRisk = r.risk_notes
            ? { value: r.risk_notes, tone: 'warning' }
            : (r.priority_level === 'high' ? { value: t('高优先级'), tone: 'warning' } : null);
          // Z1 ㉟：本次没有本地模型参与（V6.8 R1 云端分析不依赖 ML）时，模型资格/OOD 是「不适用」，不是「未知」
          var _ttdNoLocalModel = !(mlPredRaw && mlPredRaw.prediction_json) && _aggConf === null;
          var _ttdNotUsed = { value: t('本次未使用本地模型'), tone: 'muted', detail: t('本次分析只用了云端大模型，没有本地模型的资格与工况外推判断') };
          var _ttdModelQual = (_aggConf !== null)
            ? { value: confLabel, tone: confPct >= 70 ? 'success' : (confPct >= 40 ? 'warning' : 'danger'), detail: _confTooltip }
            : (_ttdNoLocalModel ? _ttdNotUsed : null);
          var _ttdGradeTone = { A: 'success', B: 'success', C: 'warning', D: 'danger' };
          var _ttdDataGrade = r.input_quality_grade
            ? { value: t('{g} 级', { g: r.input_quality_grade }), tone: _ttdGradeTone[r.input_quality_grade] || 'muted', detail: t('本任务该字段输入数据的最差质量等级（取自导入/回填血缘）') }
            : { value: t('未评估'), tone: 'muted', detail: t('该字段的输入数据没有质量等级记录') };
          var _ttdDirPlain = actionDirectionLabel(r.action_direction);
          var _ttdModel = window.ThreeTierDisclosure.buildDisclosureModel({
            conclusion: (r.action_target_name || r.recommendation_code || '') + ' ' + _ttdDirPlain + (_ttdInterval ? ' ' + _ttdInterval.value : ''),
            dataGrade: _ttdDataGrade,
            modelQualification: _ttdModelQual,
            ood: _ttdOodStatus && _ttdOodMap[_ttdOodStatus] ? _ttdOodMap[_ttdOodStatus] : (_ttdNoLocalModel ? _ttdNotUsed : null),
            rules: _ttdRules,
            interval: _ttdInterval,
            risk: _ttdRisk,
            evidence: r.action_target_code ? { entityType: 'task_field', entityId: taskId + '::' + r.action_target_code, fieldCode: r.action_target_code } : null,
          });
          _disclosureBlock = window.ThreeTierDisclosure.render(_ttdModel);
          }
        }
        // G9 知识引用脚注
        var _citationsBlock = '';
        var _cits = null;
        try { _cits = r.citations_json ? JSON.parse(r.citations_json) : null; } catch (_e) {}
        if (_cits && _cits.length > 0) {
          var _citLines = _cits.map(function(c, idx) {
            return '<div style="display:flex;gap:6px;align-items:baseline">' +
              '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);min-width:1.4em;text-align:right">[' + (idx + 1) + ']</span>' +
              '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">《' + escapeHtml(c.doc||'') + '》' +
                (c.fragment ? '— <span style="font-style:italic">"' + escapeHtml(c.fragment) + '"</span>' : '') +
              '</span>' +
            '</div>';
          }).join('');
          _citationsBlock = '<div style="padding:5px 12px 6px;border-top:1px solid var(--border);background:color-mix(in srgb, var(--info) 3%, transparent)">' +
            '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);font-weight:600;margin-bottom:3px">' + t('知识引用：') + '</div>' +
            _citLines +
          '</div>';
        }
        body += '<div class="five-part-card" id="rec-card-' + r.id + '" style="margin-bottom:12px;' + _cardExtraStyle + '">' +
          _p1Banner +
          '<div class="five-part-header">' +
            '<span>' + escapeHtml(r.action_target_name || r.recommendation_code) + '</span>' +
            (window.gwDemoBadge ? window.gwDemoBadge(r) : '') +
            '<span class="gw-tag ' + (r.priority_level === 'high' ? 'tag-danger' : r.priority_level === 'low' ? 'tag-success' : 'tag-warning') + '"><span class="dot"></span>' + (r.priority_level === 'high' ? t('高优先') : (r.priority_level === 'low' ? t('低优先') : t('中优先'))) + '</span>' +
          '</div>' +
          _disclosureBlock +
          confBar +
          _selfCheckWarn +
          _evidenceRow +
          _econChip +
          _econImpactRow +
          _citationsBlock +
          '<div class="five-part-body">' +
            '<div class="five-part-section"><h4>' + t('目标') + '</h4><p style="font-size:calc(12px * var(--font-scale))">' + escapeHtml(r.goal_text || '-') + '</p></div>' +
            '<div class="five-part-section"><h4>' + t('动作方向') + '</h4><p style="font-size:calc(12px * var(--font-scale))">' + _dirLabel + unitStr + '</p></div>' +
            (r.suggested_range_min !== null || r.suggested_range_max !== null ? '<div class="five-part-section"><h4>' + t('建议范围') + '</h4><p style="font-size:calc(12px * var(--font-scale))">' + (r.suggested_range_min !== null ? r.suggested_range_min : '?') + ' ~ ' + (r.suggested_range_max !== null ? r.suggested_range_max : '?') + unitStr + '</p></div>' : '') +
            (r.constraint_notes ? '<div class="five-part-section"><h4>' + t('约束') + '</h4><p style="font-size:calc(12px * var(--font-scale));color:var(--warning)">' + escapeHtml(r.constraint_notes) + '</p></div>' : '') +
            (r.risk_notes ? '<div class="five-part-section"><h4>' + t('风险') + '</h4><p style="font-size:calc(12px * var(--font-scale));color:var(--danger)">' + escapeHtml(r.risk_notes) + '</p></div>' : '') +
            '<div class="five-part-section"><h4>' + t('决策状态') + '</h4><p style="font-size:calc(12px * var(--font-scale))">' + escapeHtml(statusLabel) +
              (r.final_execution_value !== null ? t('，批准值：') + r.final_execution_value + unitStr : '') +
            '</p></div>' +
            (r.expert_decision_status === 'rejected' && r.rejection_tags_json ? '<div class="five-part-section"><h4>' + t('驳回原因') + '</h4><p style="font-size:calc(12px * var(--font-scale))">' + _renderRejectionTagBadges(r.rejection_tags_json) + '</p></div>' : '') +
          '</div>' +
          _p4Footnote +
          // 经济下线（默认关）时整条入口不渲染：点进去只会被 switchPage 的 fail-closed 弹回驾驶舱
          ((typeof window.moduleEnabled !== 'function' || window.moduleEnabled('economics'))
            ? '<div style="padding:6px 12px;border-top:1px solid var(--border);display:flex;gap:6px;align-items:center;flex-wrap:wrap">' +
                '<button class="btn btn-outline btn-sm" ' + gwAction('dec.openEconWhatif', taskId) + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('trending-up', { size: 12 }) + ' ' + escapeHtml(t('经济推演')) + '</button>' +
              '</div>'
            : '') +
          (r.expert_decision_status === 'pending' ?
            // 三按钮区（默认显示）
            '<div id="rec-actions-' + r.id + '" style="padding:8px 12px;border-top:1px solid var(--border)">' +
              '<button class="btn btn-primary btn-sm" ' + gwAction('dec.decideRec', r.id, 'accepted') + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('check', { size: 13 }) + t('采纳') + '</button> ' +
              '<button class="btn btn-outline btn-sm" ' + gwAction('dec.showPartialInline', r.id) + '>' + t('部分采纳') + '</button> ' +
              '<button class="btn btn-danger btn-sm" ' + gwAction('dec.decideRec', r.id, 'rejected') + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('alert', { size: 13 }) + t('驳回') + '</button>' +
            '</div>' +
            // 部分采纳内联表单（默认隐藏，点「部分采纳」后展开）
            '<div id="rec-partial-' + r.id + '" style="display:none;padding:10px 12px;border-top:1px solid var(--border);background:var(--bg-hover)">' +
              partialRangeHint +
              '<div style="display:flex;align-items:center;gap:8px">' +
                '<input type="number" id="partial-val-' + r.id + '" class="form-input" style="flex:1;height:30px;font-size:calc(12px * var(--font-scale))" step="any" ' +
                  (partialMidVal !== '' ? 'value="' + partialMidVal + '"' : 'placeholder="' + escapeHtml(t('拟批准值（留空=采纳建议值）')) + '"') + '>' +
                '<button class="btn btn-primary btn-sm" ' + gwAction('dec.confirmPartialInline', r.id) + '>' + t('确认') + '</button>' +
                '<button class="btn btn-outline btn-sm" ' + gwAction('dec.cancelPartialInline', r.id) + '>' + t('取消') + '</button>' +
              '</div>' +
              '<textarea id="partial-note-' + r.id + '" class="form-textarea" rows="2" style="margin-top:8px;width:100%" placeholder="' + escapeHtml(t('部分采纳原因或执行要点（可选）')) + '"></textarea>' +
            '</div>'
            : '') +
        '</div>';
      });
    }
    body += renderDecisionRuleCheckSection(ruleResult1, ruleResult2);
    // 反馈按钮：已完成反馈后改为只读提示，不允许再次提交
    var _feedbackDone = ['feedback_completed', 'reviewing', 'review_completed', 'archived'].indexOf(taskStatus) >= 0;
    body += '<div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border)">' +
      (_feedbackDone
        ? '<span style="display:inline-flex;align-items:center;gap:4px;font-size:calc(12px * var(--font-scale));color:var(--success);font-weight:500">' + icon('check', { size: 13, color: 'var(--success)' }) + t('执行反馈已完成') + '</span>'
        : '<button class="btn btn-outline btn-sm" ' + gwAction('dec.showFeedbackModal', taskId) + '>' + t('提交反馈') + '</button>') +
    '</div>';
    var _decisionDone = ['decision_finalized', 'awaiting_feedback', 'feedback_completed', 'reviewing', 'review_completed', 'archived'].indexOf(taskStatus) >= 0;

    // ── UI-2：全页沉浸式决策视图（替代 showModal）──
    var el = getPageContentEl();
    if (!el) return;
    var _managementView = _isManagementEvidenceView();
    if (_managementView) {
      var _managementDisclosure = _buildN2Disclosure(_n2Snapshot, null, taskId);
      var _errorText = _n2Performance && typeof _n2Performance.error_percent === 'number'
        ? String(Math.round(Math.abs(_n2Performance.error_percent) * 100) / 100) + '%' : t('未知');
      var _coverageText = _n2Performance && typeof _n2Performance.coverage === 'number'
        ? String(Math.round(_n2Performance.coverage * 1000) / 10) + '%' : t('未知');
      // 管理层页刻意覆盖普通建议正文：不渲染目标设定值、当前值、区间、规则入参或操作按钮。
      // 可见信息限定为等级/状态及模型质量摘要；缺覆盖或误差证据时如实显示未知。
      body = '<div class="data-panel" style="max-width:760px;margin:0 auto">' +
        '<div class="data-panel-head"><div class="data-panel-title">' + icon('shield', { size: 15, cls: 'data-panel-title-icon' }) + t('管理层建议证据摘要') + '</div></div>' +
        '<div class="data-panel-body">' +
          (_managementDisclosure ? window.ThreeTierDisclosure.render(_managementDisclosure) : '<div style="padding:12px;color:var(--text-muted)">' + escapeHtml(t('证据快照尚未生成')) + '</div>') +
          '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-top:8px">' +
            '<div class="data-panel"><span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('预测误差')) + '</span><strong class="mono-num" style="display:block;margin-top:3px">' + escapeHtml(_errorText) + '</strong></div>' +
            '<div class="data-panel"><span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('区间覆盖率')) + '</span><strong class="mono-num" style="display:block;margin-top:3px">' + escapeHtml(_coverageText) + '</strong></div>' +
          '</div>' +
        '</div></div>';
    }
    var taskName = taskObj ? escapeHtml(taskObj.task_name || taskObj.task_code || '') : '';
    var taskStatusTag = taskObj ? '<span class="tag ' + (taskStatusTags[taskObj.task_status] || '') + '" style="flex-shrink:0">' + escapeHtml(t(taskStatusLabels[taskObj.task_status] || taskObj.task_status)) + '</span>' : '';

    el.innerHTML =
      '<div class="page-container flex-col h-full">' +
      // ── 沉浸式顶栏（sticky，含返回 + 任务信息 + 决策完成按钮）──
      '<div style="position:sticky;top:0;z-index:20;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;padding:8px 14px;margin-bottom:10px;box-shadow:0 2px 8px color-mix(in srgb, black 12%, transparent);flex-shrink:0">' +
        '<div style="display:flex;align-items:center;gap:10px;flex-wrap:nowrap;min-width:0">' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('dec.closeDetail') + ' style="flex-shrink:0;white-space:nowrap">← ' + t('返回决策列表') + '</button>' +
          '<div style="width:1px;height:16px;background:var(--border);flex-shrink:0"></div>' +
          '<div style="font-weight:600;font-size:calc(13px * var(--font-scale));white-space:nowrap;flex-shrink:0">' + t('专家决策') + '</div>' +
          '<div style="color:var(--text-secondary);font-size:calc(11px * var(--font-scale));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">' + taskName + '</div>' +
          taskStatusTag +
          // S1-5：任何决策阶段都能「用同样数据再分析」（复用任务中心的克隆，成功后跳到任务中心）
          (_managementView ? '' : '<button class="btn btn-outline btn-sm" ' + gwAction('dec.cloneTask', taskId) + ' title="' + escapeHtml(t('复制本任务的数据生成一个新草稿，重新走分析')) + '" style="flex-shrink:0;white-space:nowrap">' + t('克隆任务（用同样数据再分析）') + '</button>') +
          ((typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role === 'admin')
            ? '<button class="btn btn-outline btn-sm" ' + gwAction('dec.toggleManagementSummary') + ' style="flex-shrink:0">' + (_managementView ? t('返回操作视图') : t('管理摘要')) + '</button>' : '') +
          '<div style="flex-shrink:0;margin-left:auto">' +
            (_decisionDone
              ? '<span style="display:inline-flex;align-items:center;gap:4px;font-size:calc(11px * var(--font-scale));color:var(--success);font-weight:500">' + icon('check', { size: 13, color: 'var(--success)' }) + t('决策已完成') + '</span>'
              : (_managementView
                  ? '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('管理层视图仅供审阅') + '</span>'
                  : (pendingCount > 0
                  // 问题#24：必须对每条建议（采纳/部分采纳/驳回）都做出决策后才激活按钮
                  ? '<button class="btn btn-primary btn-sm" disabled style="opacity:.5;cursor:not-allowed" title="' + escapeHtml(t('还有 {n} 条建议未处理，请先逐条采纳或驳回', { n: pendingCount })) + '">' + t('完成决策（还剩 {n} 条）', { n: pendingCount }) + '</button>'
                  : '<button class="btn btn-primary btn-sm" ' + gwAction('dec.confirmCompleteDecision', taskId, pendingCount) + '>' + t('完成决策 →') + '</button>'))) +
          '</div>' +
        '</div>' +
      '</div>' +
      // ── 主内容区（可滚动）──
      '<div class="gw-card flex-1 overflow-y-auto p-4" id="decisionDetailContent">' +
        body +
      '</div>' +
      '</div>';

    // 内容落地后初始化结论叠加画布（X6 需容器已有尺寸）
    _initDecisionGraphOverlay();
  } catch (e) { showToast(t('获取推荐结果失败'), 'error'); }
};

/** UI-2：关闭决策详情页，返回决策列表 */
window.closeDecisionDetail = function() {
  window._currentDecisionTaskId = null;
  _destroyDecisionGraphOverlay();
  renderDecisionCenter();
};

// P2-T7: 增加第4参数 rejectionTagsJson（驳回时必须传入）
async function _doDecideRec(recId, decision, execVal, rejectionTagsJson, note) {
  try {
    await window.api.recommendation.decide({
      recommendation_id: recId,
      expert_decision_status: decision,
      final_execution_value: execVal,
      rejection_tags_json: rejectionTagsJson || null,
      // Z1 ㉗：决策备注随决策一起落库（反馈闭环与下次分析的历史上下文都读它）
      expert_feedback_note: note ? String(note).trim() || null : null,
      decided_by: currentOperatorName,
      expected_decision_status: 'pending',
      idempotency_key: 'single-decision:' + recId + ':' + decision + ':' + Date.now()
    });
    var labels = { accepted: t('已采纳'), rejected: t('已驳回'), partially_accepted: t('部分采纳') };
    showToast(t('决策已保存：') + (labels[decision] || decision), 'success');
    var taskId = window._currentDecisionTaskId;
    if (taskId) viewDecisionDetail(taskId);
  } catch(e) { showToast(t('保存失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
}

// ── 建议采纳/驳回决策 ──
// B19: 完成决策前检查 pending 数量（必须全部决策，不允许跳过）
window.confirmCompleteDecision = function(taskId, pendingCount) {
  if (pendingCount > 0) {
    // 改为阻止：强制要求每条建议都有明确决策（采纳/部分采纳/驳回）
    showModal(
      t('还有未决策的建议'),
      '<div style="line-height:1.8">' +
        '<p style="margin:0 0 10px;font-size:calc(14px * var(--font-scale))">' + t('仍有 <strong style="color:var(--warning)">{n} 条建议</strong>未做决策。', { n: pendingCount }) + '</p>' +
        '<p style="margin:0 0 8px;font-size:calc(13px * var(--font-scale));color:var(--text-secondary)">' + t('请对每条建议选择：') + '</p>' +
        '<ul style="margin:0;padding-left:20px;font-size:calc(13px * var(--font-scale));color:var(--text-secondary);line-height:2">' +
          '<li><strong>' + t('采纳') + '</strong> — ' + t('认可并计划执行') + '</li>' +
          '<li><strong>' + t('部分采纳') + '</strong> — ' + t('部分认可，执行有所调整') + '</li>' +
          '<li><strong>' + t('驳回') + '</strong> — ' + t('不适用，需填写驳回原因') + '</li>' +
        '</ul>' +
      '</div>',
      '<button class="btn btn-primary" ' + gwAction('dec.closeModal') + '>' + t('返回继续决策') + '</button>'
    );
    return;
  }
  _finalizeDecisionWithRecovery(taskId);
};

// D2：result_generated 死局恢复——状态机里 result_generated 不能直达 decision_finalized
// （只有 awaiting_expert_decision 能）。在线分析正常会 result_generated→awaiting_expert_decision
// 连跳，但崩溃/种子等可能把任务留在 result_generated。这里先幂等推进一步：
//   · result_generated → awaiting_expert_decision（true，前进）
//   · 已是 awaiting_expert_decision → 该流转非法返回 false，忽略即可
// 再交给 transitionTask 做 decision_finalized（含返回值校验 + 关弹窗 + 跳反馈中心）。
async function _finalizeDecisionWithRecovery(taskId) {
  try {
    var task = await window.api.task.getById(taskId);
    if (!task) throw new Error(t('任务不存在'));
    if (task.task_status === 'result_generated') {
      await window.api.task.transition(taskId, 'awaiting_expert_decision', currentOperatorName, {
        expected_status: 'result_generated', idempotency_key: 'decision-recovery:' + taskId
      });
      task.task_status = 'awaiting_expert_decision';
    }
    if (task.task_status !== 'awaiting_expert_decision') throw new Error(t('任务状态已变化，请刷新后重试'));
    await transitionTask(taskId, 'decision_finalized', 'awaiting_expert_decision');
  } catch (e) {
    showToast(t('完成决策失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
}

// B18: 批量采纳/驳回
// P2-T7: 批量驳回时改为先选择驳回原因（Drawer），采纳路径不变
async function _submitDecisionBatch(recs, decision, rejectionTagsJson, batchScope) {
  var batchKey = String(batchScope || 'batch') + ':' + Date.now();
  var inputs = recs.map(function(rec) {
    return {
      recommendation_id: rec.id,
      expert_decision_status: decision,
      final_execution_value: null,
      rejection_tags_json: rejectionTagsJson || null,
      expected_decision_status: 'pending',
      idempotency_key: batchKey + ':' + rec.id
    };
  });
  var response = await window.api.recommendation.decideBatch(inputs);
  if (!response || response.ok !== true) throw new Error(gwApiErr(response, t('批量决策请求失败')));
  var report = response.data;
  if (report.failed > 0) {
    var failedIds = report.results.filter(function(item) { return !item.ok; }).map(function(item) { return '#' + item.recommendation_id; }).join('、');
    showToast(t('批量决策部分完成：成功 {ok} 条，失败 {fail} 条。失败项：', { ok: report.succeeded, fail: report.failed }) + failedIds, 'warning');
    return report;
  }
  return report;
}

window.batchDecideAll = function(decision, taskId) {
  var pendingRecs = (window._currentDecisionRecs || []).filter(function(r) { return r.expert_decision_status === 'pending'; });
  if (pendingRecs.length === 0) { showToast(t('无待决策建议'), 'info'); return; }

  if (decision === 'rejected') {
    // 批量驳回：先打开 Drawer 选择原因，选完后统一提交
    window._batchRejectTaskId = taskId;
    window._batchRejectPendingRecs = pendingRecs;
    openRejectionDrawer(null, true);
    return;
  }

  var label = t('采纳');
  showConfirmModal(t('确定批量采纳 {n} 条建议吗？', { n: pendingRecs.length }), async function() {
    try {
      var report = await _submitDecisionBatch(pendingRecs, decision, null, 'all-' + taskId + '-' + decision);
      if (report.failed > 0) { if (typeof viewDecisionDetail === 'function') viewDecisionDetail(taskId); return; }
      // 采纳已在上方循环完成。不再弹"第二个确认框"（用户反馈易误认为重复确认，
      // 且点「返回查看明细」会看到全部已采纳、误以为是该操作触发的 —— issue #5）。
      // 改为：toast 告知 + 刷新明细视图。明细底部「完成决策」按钮在 pending=0 时
      // 自动启用，用户可自行点击进入下一流程，路径不丢失。
      showToast(t('已批量{label} {n} 条建议，可点击「完成决策」进入下一步', { label: label, n: pendingRecs.length }), 'success');
      if (typeof viewDecisionDetail === 'function') viewDecisionDetail(taskId);
    } catch (e) { showToast(t('批量操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

// ── F 多模型：按模型分组的批量决策 ──────────────────────────────────────────────
function _pendingRecsOfModel(modelName) {
  return (window._currentDecisionRecs || []).filter(function(r) {
    return r.source_model_name === modelName && r.expert_decision_status === 'pending';
  });
}

// 采纳某模型的全部待决建议
window.acceptModelGroup = function(taskId, modelName) {
  var group = _pendingRecsOfModel(modelName);
  if (group.length === 0) { showToast(t('该模型无待决策建议'), 'info'); return; }
  showConfirmModal(t('确定采纳模型「{m}」的 {n} 条建议吗？', { m: modelName, n: group.length }), async function() {
    try {
      var report = await _submitDecisionBatch(group, 'accepted', null, 'model-' + taskId + '-' + modelName);
      if (report.failed > 0) { if (typeof viewDecisionDetail === 'function') viewDecisionDetail(taskId); return; }
      showToast(t('已采纳模型「{m}」的 {n} 条建议', { m: modelName, n: group.length }), 'success');
      if (typeof viewDecisionDetail === 'function') viewDecisionDetail(taskId);
    } catch (e) { showToast(t('批量操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

// 驳回某模型的全部待决建议（复用驳回原因 Drawer 批量路径）
window.rejectModelGroup = function(taskId, modelName) {
  var group = _pendingRecsOfModel(modelName);
  if (group.length === 0) { showToast(t('该模型无待决策建议'), 'info'); return; }
  window._batchRejectTaskId = taskId;
  window._batchRejectPendingRecs = group;
  openRejectionDrawer(null, true);
};

// 采纳仲裁最佳模型，驳回其余模型（先采纳最佳，再对其余开驳回原因 Drawer）
window.adoptBestRejectRest = async function(taskId) {
  var best = window._decisionBestModel;
  if (!best) { showToast(t('无最佳模型可采纳'), 'info'); return; }
  var bestPending = _pendingRecsOfModel(best);
  var rest = (window._currentDecisionRecs || []).filter(function(r) {
    return r.expert_decision_status === 'pending' && r.source_model_name && r.source_model_name !== best;
  });
  showConfirmModal(
    t('将采纳最佳模型「{m}」的 {n} 条建议，并驳回其余 {k} 条建议。继续？', { m: best, n: bestPending.length, k: rest.length }),
    async function() {
      try {
        var report = await _submitDecisionBatch(bestPending, 'accepted', null, 'best-' + taskId + '-' + best);
        if (report.failed > 0) { if (typeof viewDecisionDetail === 'function') viewDecisionDetail(taskId); return; }
        if (rest.length > 0) {
          // 其余模型走驳回原因 Drawer（需填原因）
          window._batchRejectTaskId = taskId;
          window._batchRejectPendingRecs = rest;
          openRejectionDrawer(null, true);
        } else {
          showToast(t('已采纳最佳模型建议'), 'success');
          if (typeof viewDecisionDetail === 'function') viewDecisionDetail(taskId);
        }
      } catch (e) { showToast(t('批量操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
    }
  );
};

// 问题2：部分采纳内联展开/收起/确认
window.showPartialInline = function(recId) {
  var actionsEl = document.getElementById('rec-actions-' + recId);
  var partialEl = document.getElementById('rec-partial-' + recId);
  if (actionsEl) actionsEl.style.display = 'none';
  if (partialEl) partialEl.style.display = 'block';
  var input = document.getElementById('partial-val-' + recId);
  if (input) setTimeout(function() { input.focus(); input.select(); }, 50);
};

window.cancelPartialInline = function(recId) {
  var partialEl = document.getElementById('rec-partial-' + recId);
  var actionsEl = document.getElementById('rec-actions-' + recId);
  if (partialEl) partialEl.style.display = 'none';
  if (actionsEl) actionsEl.style.display = '';
};

window.confirmPartialInline = async function(recId) {
  var input = document.getElementById('partial-val-' + recId);
  var val = input ? input.value.trim() : '';
  var execVal = val !== '' ? parseFloat(val) : null;
  var noteEl = document.getElementById('partial-note-' + recId);
  var note = noteEl ? noteEl.value : '';
  cancelPartialInline(recId);
  await _doDecideRec(recId, 'partially_accepted', execVal, null, note);
};

// B10: 采纳时使用自定义 Modal（数值框 + 单位 + 备注）
// P2-T7: 驳回时改为打开驳回原因 Drawer
// P3-T4: 增加实时物理安全区间校验（越界时提交按钮 disabled）
window.decideRec = function(recId, decision) {
  if (decision === 'rejected') {
    openRejectionDrawer(recId, false);
    return;
  }
  var rec = (window._currentDecisionRecs || []).find(function(r) { return r.id === recId; });
  var unitLabel = rec && rec.unit ? ' (' + escapeHtml(rec.unit) + ')' : '';
  var titleLabel = decision === 'accepted' ? t('采纳建议') : t('部分采纳建议');

  // 可提交区间即建议范围 suggested_range_min/max（不是规则的物理安全槽位，文案按实说）
  var rangeMin = (rec && rec.suggested_range_min !== null && rec.suggested_range_min !== undefined)
    ? parseFloat(rec.suggested_range_min) : null;
  var rangeMax = (rec && rec.suggested_range_max !== null && rec.suggested_range_max !== undefined)
    ? parseFloat(rec.suggested_range_max) : null;
  var hasRange = rangeMin !== null && rangeMax !== null && !isNaN(rangeMin) && !isNaN(rangeMax);

  var rangeHintHtml = hasRange
    ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:8px;padding:5px 8px;' +
        'background:var(--bg-tertiary);border-radius:4px;border-left:3px solid var(--accent)">' +
        t('建议范围：') + '<strong style="font-family:var(--font-mono)">' + rangeMin + ' ~ ' + rangeMax + '</strong>' +
        escapeHtml(rec && rec.unit ? ' ' + rec.unit : '') +
        t('，超出建议范围则无法提交') +
      '</div>'
    : '';

  var body = rangeHintHtml +
    '<div class="form-group">' +
      '<label class="form-label">' + t('拟批准值') + unitLabel + '</label>' +
      '<div style="position:relative">' +
        '<input class="form-input" type="number" id="decideExecVal" placeholder="' + escapeHtml(t('留空表示采纳建议值')) + '" step="any"' +
          (hasRange
            ? ' data-range-min="' + rangeMin + '" data-range-max="' + rangeMax + '" ' +
              gwAction.on('input', 'dec.validateExecValRange')
            : '') +
        '>' +
        '<span id="decideExecValFeedback" style="position:absolute;right:10px;top:50%;transform:translateY(-50%);font-size:calc(12px * var(--font-scale))"></span>' +
      '</div>' +
    '</div>' +
    '<div class="form-group">' +
      '<label class="form-label">' + t('决策备注（可选）') + '</label>' +
      '<textarea class="form-textarea" id="decideNote" rows="2" placeholder="' + escapeHtml(t('说明采纳原因或执行要点')) + '"></textarea>' +
    '</div>';

  window._pendingDecideRecId = recId;
  window._pendingDecideDecision = decision;
  window._pendingDecideHasRange = hasRange;
  showModal(titleLabel, body,
    '<button class="btn btn-outline" ' + gwAction('dec.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" id="confirmDecideBtn" ' + gwAction('dec.confirmDecideRec') + '>' +
      (decision === 'accepted' ? t('确认采纳') : t('确认部分采纳')) + '</button>'
  );
};

/**
 * P3-T4: 实时校验拟批准值是否在物理安全区间内
 */
window._validateExecValRange = function(input) {
  var val = input.value.trim();
  var btn = document.getElementById('confirmDecideBtn');
  var feedback = document.getElementById('decideExecValFeedback');
  if (val === '') {
    // 留空 = 采纳建议值，合法
    if (feedback) feedback.textContent = '';
    if (btn) btn.disabled = false;
    return;
  }
  var num = parseFloat(val);
  if (isNaN(num)) {
    if (feedback) { feedback.innerHTML = icon('alert', { size: 12, color: 'var(--danger)' }) + ' ' + t('请输入数字'); feedback.style.color = 'var(--danger)'; }
    if (btn) btn.disabled = true;
    return;
  }
  var rangeMin = parseFloat(input.getAttribute('data-range-min'));
  var rangeMax = parseFloat(input.getAttribute('data-range-max'));
  if (num < rangeMin || num > rangeMax) {
    if (feedback) {
      feedback.innerHTML = icon('alert', { size: 12, color: 'var(--danger)' }) + ' ' + t('超出安全区间');
      feedback.style.color = 'var(--danger)';
    }
    if (btn) btn.disabled = true;
  } else {
    var nearEdge = (num - rangeMin) / (rangeMax - rangeMin);
    if (nearEdge < 0.05 || nearEdge > 0.95) {
      if (feedback) { feedback.innerHTML = icon('zap', { size: 12, color: 'var(--warning)' }) + ' ' + t('接近边界'); feedback.style.color = 'var(--warning)'; }
    } else {
      if (feedback) { feedback.textContent = '✓ ' + t('区间内'); feedback.style.color = 'var(--success)'; }
    }
    if (btn) btn.disabled = false;
  }
};

window.confirmDecideRec = async function() {
  var val = document.getElementById('decideExecVal').value.trim();
  var execVal = val !== '' ? parseFloat(val) : null;
  var noteEl = document.getElementById('decideNote');
  var note = noteEl ? noteEl.value : '';
  var recId = window._pendingDecideRecId;
  var decision = window._pendingDecideDecision;
  closeModal();
  await _doDecideRec(recId, decision, execVal, null, note);
};

// P6-11：记录本次反馈弹窗的目标字段列表（field_code → {unit, pred, q10, q90}），供 submitFeedback 采集
var _fbPredTargets = {};

// #9：ML 产品标签 code → 中文名兜底映射（镜像 ml/server.py:CN_LABEL_NAMES 的成品质量段）。
// 这些是模型 label 列名，多数不在 field_dictionary 里（field_code 体系不同），resolveField 解析不出，
// 故对字典外的 label code 用此兜底，使反馈弹窗目标列显示中文而非英文代号。
var _FB_ML_LABEL_CN = {
  true_density: '真密度', sulfur_content_product: '产品硫含量', CTE_value: 'CTE值',
  microstrength: '微强度', ash_content: '灰分', volatile_matter: '挥发分',
};
// 目标 code → 友好中文名：优先字典（resolveField 命中真名）、再 ML 标签兜底、再预测自带 field_name、最后回退 code。
function _fbResolveTargetLabel(fc, predFieldName) {
  var rf = (typeof resolveField === 'function') ? resolveField(fc) : { name: fc };
  if (rf && rf.name && rf.name !== fc) return rf.name;
  if (_FB_ML_LABEL_CN[fc]) return _FB_ML_LABEL_CN[fc];
  if (predFieldName && predFieldName !== fc) return predFieldName;
  return fc;
}

window.showFeedbackModal = async function(taskId) {
  // #12：填写/再次反馈即清未读（反馈中心落点）
  try { if (window.api.task.setUnread) window.api.task.setUnread(taskId, false); } catch (e) { /* 忽略 */ }
  // 尝试加载任务已有的 ML 预测结果（含 q10/q90），用于实绩录入（不触发新预测）
  _fbPredTargets = {};
  var targetHtml = '';
  try {
    if (typeof ensureFieldMeta === 'function') { try { await ensureFieldMeta(); } catch (_me) { /* 离线回退代号 */ } }
    var storedPred = await window.api.ml.getPrediction(taskId);
    var predictions = null;
    if (storedPred && storedPred.prediction_json) {
      try {
        var parsed = JSON.parse(storedPred.prediction_json);
        predictions = parsed.predictions || parsed || null;
      } catch (_pe) {}
    }
    // P6-11：predictions 与「ML 量化预测卡」同源，是数组，元素含 field_code/field_name/predicted_value/q10/q90/unit
    var predList = Array.isArray(predictions) ? predictions
                 : (predictions && Array.isArray(predictions.predictions)) ? predictions.predictions
                 : [];
    // V6.8 S4-2c：放大推演任务没有 ML 预测；实测输入框改按它的建议条目生成，键 = 建议条目的目标级字段，
    // 这样「报告与实测」才能把中试实测值对回建议区间（使用者不手打任何编码）。
    var isDeductionFeedback = false;
    if (predList.length === 0 && window.api.scaleupDeduction && window.api.scaleupDeduction.report) {
      try {
        var dedRes = await window.api.scaleupDeduction.report({ task_id: taskId });
        var dedRep = dedRes && dedRes.ok ? dedRes.data : null;
        if (dedRep && Array.isArray(dedRep.rows) && dedRep.rows.length > 0) {
          isDeductionFeedback = true;
          dedRep.rows.forEach(function(r) {
            if (!r.target_code) return;
            predList.push({ field_code: r.target_code, field_name: r.target_name, predicted_value: null, q10: r.range_min, q90: r.range_max, unit: r.unit || '' });
          });
        }
      } catch (_de) { /* 报告取不到就退回无实测输入框，不阻断反馈 */ }
    }
    if (predList.length > 0) {
      predList.forEach(function(p) {
        var fc = p.field_code || p.field_name;
        if (!fc) return;
        // 点估计兼容历史字段名；区间保证 [min, max] 顺序（避免出现 [0.5262, 0.5] 高低颠倒）
        var pv = (p.predicted_value != null) ? p.predicted_value : (p.value != null ? p.value : null);
        var lo = p.q10, hi = p.q90;
        if (lo != null && hi != null && Number(lo) > Number(hi)) { var _sw = lo; lo = hi; hi = _sw; }
        _fbPredTargets[fc] = { pred: pv, q10: lo, q90: hi, unit: p.unit || '', label: _fbResolveTargetLabel(fc, p.field_name) };
      });
      // 渲染实绩输入表格
      var rows = Object.keys(_fbPredTargets).map(function(fc) {
        var p = _fbPredTargets[fc];
        var rangeHint = (p.q10 != null && p.q90 != null)
          ? '<span style="color:var(--text-muted);font-size:calc(10px * var(--font-scale));margin-left:6px">[' + escapeHtml(p.q10) + ', ' + escapeHtml(p.q90) + ']</span>'
          : '';
        var predStr = (p.pred != null) ? p.pred : '—';
        return '<tr>' +
          '<td style="padding:4px 6px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary);white-space:nowrap">' + escapeHtml(p.label) + '</td>' +
          '<td style="padding:4px 6px;font-size:calc(11px * var(--font-scale));color:var(--text-primary);text-align:right">' + predStr + (p.unit ? ' ' + p.unit : '') + rangeHint + '</td>' +
          '<td style="padding:4px 6px"><input class="form-input" id="fbActual_' + escapeHtml(fc) + '" type="number" step="any" placeholder="—" style="width:100%;padding:3px 6px;height:26px;font-size:calc(11px * var(--font-scale))"></td>' +
        '</tr>';
      }).join('');
      targetHtml =
        '<div class="form-group" style="margin-bottom:14px">' +
          '<label class="form-label" style="margin-bottom:6px">' + (isDeductionFeedback ? t('中试实测值') : t('实际目标指标值')) + ' <span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);font-weight:400">' + (isDeductionFeedback ? t('（选填，用于对照放大推演的建议区间）') : t('（选填，用于 ML 预测精度审计）')) + '</span></label>' +
          '<table style="width:100%;border-collapse:collapse">' +
            '<thead><tr style="border-bottom:1px solid var(--border-light)">' +
              '<th style="padding:4px 6px;font-size:calc(11px * var(--font-scale));text-align:left;color:var(--text-muted);white-space:nowrap">' + t('目标字段') + '</th>' +
              '<th style="padding:4px 6px;font-size:calc(11px * var(--font-scale));text-align:right;color:var(--text-muted);white-space:nowrap">' + (isDeductionFeedback ? t('建议区间') : t('预测值 [90%区间]')) + '</th>' +
              '<th style="padding:4px 6px;font-size:calc(11px * var(--font-scale));text-align:left;color:var(--text-muted);white-space:nowrap">' + t('实际值') + '</th>' +
            '</tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
          '</table>' +
        '</div>';
    }
  } catch (_e) { /* ML 离线或无预测结果时静默跳过，不影响主流程 */ }

  var body =
    '<div style="padding:10px 12px;background:var(--bg-secondary);border-radius:6px;margin-bottom:14px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.6">' +
      t('请记录本次 AI 建议的实际执行情况与效果，便于后续复盘优化。') +
    '</div>' +
    targetHtml +
    '<div class="form-group">' +
      '<label class="form-label">' + t('实际执行情况') + ' <span style="color:var(--danger)">*</span></label>' +
      '<textarea class="form-textarea" id="fbNote" rows="3" placeholder="' + escapeHtml(t('例如：已按建议调整进料量至 82 t/h，操作人员同步跟进…')) + '" style="resize:vertical"></textarea>' +
    '</div>' +
    '<div class="form-group">' +
      '<label class="form-label">' + t('实际结果摘要') + ' <span style="color:var(--danger)">*</span></label>' +
      '<textarea class="form-textarea" id="fbResult" rows="3" placeholder="' + escapeHtml(t('例如：产品收率提升约 1.2%，反应温度稳定在目标区间…')) + '" style="resize:vertical"></textarea>' +
    '</div>' +
    '<div class="form-group">' +
      '<label class="form-label" style="display:flex;align-items:center;gap:6px">' + t('偏差原因') + ' <span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);font-weight:400">' + t('（若与建议不符，请说明原因）') + '</span></label>' +
      '<input class="form-input" id="fbDeviation" placeholder="' + escapeHtml(t('例如：受设备限制，无法完全达到建议值…')) + '">' +
    '</div>';
  showModal(t('提交执行反馈'), body,
    '<button class="btn btn-outline" ' + gwAction('dec.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" id="fbSubmitBtn" ' + gwAction('dec.submitFeedback', taskId) + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('check', { size: 14 }) + t('提交反馈') + '</button>',
    true
  );
  // #17：回车在 input 间跳转（不影响 textarea）
  var _modal = document.getElementById('globalModal');
  if (_modal) {
    _modal.addEventListener('keydown', function _fbEnterNav(ev) {
      if (ev.key !== 'Enter' || ev.target.tagName === 'TEXTAREA' || ev.target.tagName === 'BUTTON') return;
      ev.preventDefault();
      var inputs = Array.from(_modal.querySelectorAll('input:not([disabled]):not([type=hidden])'));
      var idx = inputs.indexOf(ev.target);
      if (idx >= 0 && idx < inputs.length - 1) {
        inputs[idx + 1].focus();
      } else {
        var sub = document.getElementById('fbSubmitBtn');
        if (sub) sub.focus();
      }
    }, { once: false, capture: false });
  }
};

window.submitFeedback = async function(taskId) {
  // B5修复：防止多次点击
  // 迁移后按钮已有稳定 id="fbSubmitBtn"（唯一一个反馈弹窗同时只会存在一个实例），
  // 比拼接 onclick 内联属性选择器更不脆弱，直接用 getElementById 定位。
  var _submitBtn = document.getElementById('fbSubmitBtn');
  if (_submitBtn && _submitBtn.disabled) return;
  // 必填校验：「实际执行情况」「实际结果摘要」为标 * 的必填项，空值阻断提交
  var _noteEl = document.getElementById('fbNote');
  var _resultEl = document.getElementById('fbResult');
  var _note = _noteEl ? _noteEl.value.trim() : '';
  var _result = _resultEl ? _resultEl.value.trim() : '';
  if (!_note) {
    showToast(t('请填写「实际执行情况」'), 'error');
    if (_noteEl) _noteEl.focus();
    return;
  }
  if (!_result) {
    showToast(t('请填写「实际结果摘要」'), 'error');
    if (_resultEl) _resultEl.focus();
    return;
  }
  if (_submitBtn) { _submitBtn.disabled = true; _submitBtn.textContent = t('提交中…'); }
  // P6-11：采集实绩目标值输入框
  var actualValues = {};
  Object.keys(_fbPredTargets).forEach(function(fc) {
    var el = document.getElementById('fbActual_' + fc);
    if (el && el.value.trim() !== '') {
      var v = parseFloat(el.value);
      if (isFinite(v)) actualValues[fc] = v;
    }
  });
  var data = {
    task_id: taskId,
    actual_execution_note: _note,
    actual_result_summary: _result,
    deviation_reason: document.getElementById('fbDeviation').value.trim() || null,
    feedback_user: currentOperatorName,
    actual_values_json: Object.keys(actualValues).length > 0 ? JSON.stringify(actualValues) : undefined
  };
  try {
    var workflowResult = await window.api.workflow.submitExecutionFeedback(data);
    if (!workflowResult || workflowResult.ok !== true) {
      throw new Error(gwApiErr(workflowResult, t('反馈工作流提交失败')));
    }
    showToast(t('反馈提交成功'), 'success');
    // 经验沉淀闭环：反馈完成即「案例闭环」时刻——弹「沉淀为专家经验」卡（正/反双向候选）。
    // 有候选→供专家勾选沉淀；无候选→直接前往反馈结果中心（旧行为）。
    await showExperienceHarvestCard(taskId, workflowResult.data.experienceCandidates);
  } catch (e) {
    if (_submitBtn) { _submitBtn.disabled = false; _submitBtn.innerHTML = icon('check', { size: 14 }) + ' ' + t('提交反馈'); }
    showToast(t('提交失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// ═══════════════════════════════════════════════════════════════
// 经验沉淀闭环：反馈完成后的「沉淀为专家经验」卡片
// 正/反双向候选由 closed-loop-service.generateExperienceDrafts 生成（采纳→推荐动作/成功信号；
// 驳回→禁止动作/风险信号）。专家勾选+可就地编辑→convertDraftToExperience 存为 enabled 经验
// （带 source_task_id），下次同类分析经 prompt-rendering-service 自动注入大模型。
// ═══════════════════════════════════════════════════════════════
window._expHarvestDrafts = [];

async function showExperienceHarvestCard(taskId, submittedDrafts) {
  var drafts = Array.isArray(submittedDrafts) ? submittedDrafts : [];
  if (!Array.isArray(submittedDrafts)) {
    try { drafts = (await window.api.loop.generateExperienceDrafts(taskId)) || []; } catch (_e) { drafts = []; }
  }
  // 无候选（如全 pending / 无决策）→ 维持旧行为：直接前往反馈结果中心
  if (!drafts.length) {
    closeModal();
    setTimeout(function() { switchPage('page-feedback-center'); }, 200);
    return;
  }
  window._expHarvestDrafts = drafts;
  var rows = drafts.map(function(d, i) {
    var isNeg = d.polarity === 'negative';
    var accent = isNeg ? 'var(--danger)' : 'var(--success)';
    var tag = isNeg ? t('禁忌（禁止动作）') : t('经验（推荐动作）');
    var actionLabel = isNeg ? t('禁止动作') : t('推荐动作');
    var actionVal = isNeg ? (d.forbidden_action || '') : (d.recommended_action || '');
    var signalLabel = isNeg ? t('风险信号') : t('成功信号');
    var signalVal = isNeg ? (d.risk_signal || '') : (d.success_signal || '');
    return '<div style="border:1px solid var(--border-light);border-left:3px solid ' + accent + ';border-radius:6px;padding:10px 12px;margin-bottom:10px">' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:8px">' +
          '<input type="checkbox" id="expHarvChk_' + i + '" checked>' +
          '<span style="font-size:calc(11px * var(--font-scale));color:' + accent + ';font-weight:700;white-space:nowrap">' + tag + '</span>' +
          '<input class="form-input" id="expHarvTitle_' + i + '" value="' + escapeHtml(d.experience_title || '') + '" style="flex:1;height:26px;font-size:calc(12px * var(--font-scale))">' +
        '</label>' +
        '<div style="display:flex;flex-direction:column;gap:6px">' +
          '<div><div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:2px">' + actionLabel + '</div>' +
            '<textarea class="form-textarea" id="expHarvAction_' + i + '" rows="2" style="font-size:calc(11px * var(--font-scale));resize:vertical">' + escapeHtml(actionVal) + '</textarea></div>' +
          '<div><div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:2px">' + signalLabel + '</div>' +
            '<input class="form-input" id="expHarvSignal_' + i + '" value="' + escapeHtml(signalVal) + '" style="height:26px;font-size:calc(11px * var(--font-scale))"></div>' +
        '</div>' +
      '</div>';
  }).join('');
  var body =
    '<div style="padding:10px 12px;background:var(--bg-secondary);border-radius:6px;margin-bottom:12px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.6">' +
      t('系统已根据本任务的决策与反馈生成以下经验候选。勾选的将存入专家经验库，并在今后同类分析中自动提示给大模型。可就地编辑，不需要的取消勾选即可。') +
    '</div>' + rows;
  showModal(t('沉淀为专家经验'), body,
    '<button class="btn btn-outline" ' + gwAction('dec.skipExperienceHarvest') + '>' + t('跳过') + '</button>' +
    // 稳定 id="decSaveExpHarvest-<taskId>"，供 saveExperienceHarvest 内部按 taskId 精确定位置灰
    '<button class="btn btn-primary" id="decSaveExpHarvest-' + taskId + '" ' + gwAction('dec.saveExperienceHarvest', taskId) + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('check', { size: 14 }) + t('保存并完成') + '</button>',
    true
  );
}

window.skipExperienceHarvest = function() {
  closeModal();
  setTimeout(function() { switchPage('page-feedback-center'); }, 200);
};

window.saveExperienceHarvest = async function(taskId) {
  var _btn = document.getElementById('decSaveExpHarvest-' + taskId);
  if (_btn) { _btn.disabled = true; _btn.textContent = t('保存中…'); }
  var drafts = window._expHarvestDrafts || [];
  var saved = 0, failed = 0;
  for (var i = 0; i < drafts.length; i++) {
    var chk = document.getElementById('expHarvChk_' + i);
    if (!chk || !chk.checked) continue;
    // 浅拷贝候选 + 覆盖专家就地编辑值
    var d = {};
    for (var k in drafts[i]) { if (Object.prototype.hasOwnProperty.call(drafts[i], k)) d[k] = drafts[i][k]; }
    var titleEl = document.getElementById('expHarvTitle_' + i);
    var actionEl = document.getElementById('expHarvAction_' + i);
    var signalEl = document.getElementById('expHarvSignal_' + i);
    if (titleEl && titleEl.value.trim()) d.experience_title = titleEl.value.trim();
    if (d.polarity === 'negative') {
      if (actionEl) d.forbidden_action = actionEl.value.trim() || null;
      if (signalEl) d.risk_signal = signalEl.value.trim() || null;
    } else {
      if (actionEl && actionEl.value.trim()) d.recommended_action = actionEl.value.trim();
      if (signalEl) d.success_signal = signalEl.value.trim() || null;
    }
    try {
      var ok = await window.api.loop.convertDraftToExperience(d, currentOperatorName);
      if (ok) { saved++; } else { failed++; }
    } catch (_e) { failed++; }
  }
  closeModal();
  if (saved > 0) {
    showToast(t('已沉淀 {n} 条专家经验', { n: saved }) + (failed ? t('（{n} 条失败/重复）', { n: failed }) : ''), 'success');
  } else if (failed > 0) {
    showToast(t('经验沉淀失败（可能编码重复）'), 'error');
  } else {
    showToast(t('未选择任何经验'), 'info');
  }
  setTimeout(function() { switchPage('page-feedback-center'); }, 300);
};

// ═══════════════════════════════════════════════════════════════
// P2-T7：驳回原因 Drawer（树状多级选择 + CSS translateX 过渡）
// ═══════════════════════════════════════════════════════════════

/**
 * 将 rejection_tags_json 字符串渲染为彩色标签徽章（用于卡片显示）
 */
function _renderRejectionTagBadges(tagsJson) {
  try {
    var tags = JSON.parse(tagsJson);
    if (!Array.isArray(tags) || tags.length === 0) return '';
    return tags.map(function(tag) {
      return '<span style="display:inline-block;font-size:calc(11px * var(--font-scale));padding:1px 8px;border-radius:10px;' +
        'background:color-mix(in srgb, var(--danger) 12%, transparent);color:var(--danger);margin:2px 2px 2px 0;border:1px solid color-mix(in srgb, var(--danger) 25%, transparent)">' +
        escapeHtml(window.t(_rejectionReasonLabel(tag.id))) + '</span>';
    }).join('');
  } catch (_e) { return escapeHtml(tagsJson || ''); }
}

/**
 * 批量驳回：所有 pending 建议统一写入相同的驳回标签
 */
async function _doBatchReject(tags) {
  var taskId = window._batchRejectTaskId;
  var pendingRecs = window._batchRejectPendingRecs || [];
  var tagsJson = JSON.stringify(tags);
  try {
    var report = await _submitDecisionBatch(pendingRecs, 'rejected', tagsJson, 'reject-' + taskId);
    if (report.failed > 0) { if (typeof viewDecisionDetail === 'function') viewDecisionDetail(taskId); return; }
    // 与批量采纳一致：不再弹第二个确认框，toast 告知 + 刷新明细（issue #5）
    showToast(t('已批量驳回 {n} 条建议，可点击「完成决策」进入下一步', { n: pendingRecs.length }), 'success');
    if (typeof viewDecisionDetail === 'function') viewDecisionDetail(taskId);
  } catch (e) { showToast(t('批量驳回失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
}

/**
 * 打开驳回原因 Drawer
 * @param {number|null} recId   — 单条建议 ID；批量模式传 null
 * @param {boolean} batchMode  — true = 批量驳回模式
 */
window.openRejectionDrawer = function(recId, batchMode) {
  // 统一使用 gwDrawer：提供焦点陷阱、Esc 关闭与触发元素焦点归还。
  // 先关闭既有实例，避免重复提交和跨任务残留。
  if (window._rejectionDrawerHandle) {
    try { window._rejectionDrawerHandle.close(); } catch (e) {}
  }

  // X1：每次打开重置「标签→关联字段」映射，避免跨 Drawer 残留
  window._rejectionTagFieldMap = {};

  // 构建树形选择器 HTML
  var treeHtml = REJECTION_REASON_TREE.map(function(cat) {
    var childrenHtml = cat.children.map(function(child) {
      return '<label style="display:flex;align-items:center;gap:9px;padding:5px 12px 5px 32px;' +
        'cursor:pointer;border-radius:4px;transition:background 0.15s;">' +
        '<input type="checkbox" class="rejection-tag-cb" ' +
        'value="' + escapeHtml(child.id) + '" ' +
        'style="accent-color:var(--danger);width:14px;height:14px;flex-shrink:0">' +
        '<span style="font-size:calc(13px * var(--font-scale));color:var(--text-primary)">' + escapeHtml(t(child.label)) + '</span>' +
      '</label>';
    }).join('');

    return '<div style="margin-bottom:2px">' +
      '<button type="button" data-rj-action="toggle-category" aria-expanded="true" style="width:100%;padding:8px 12px;font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary);' +
        'letter-spacing:.4px;display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;background:none;border:none;text-align:left">' +
        '<span>' + escapeHtml(t(cat.label)) + '</span>' +
        '<span style="margin-left:auto;font-size:calc(10px * var(--font-scale));opacity:.6">▼</span>' +
      '</button>' +
      '<div class="rejection-category-body">' + childrenHtml + '</div>' +
    '</div>';
  }).join('<div style="height:1px;background:var(--border);margin:3px 0"></div>');

  var headerTitle = batchMode
    ? t('批量驳回 — 选择原因')
    : t('选择驳回原因');

  var body =
    // P3-T4: 历史相似案例双视窗（异步加载）
    '<div id="rejection-similar-panel" style="margin:8px 8px 0;padding:8px 10px;' +
      'background:var(--bg-secondary);border-radius:6px;border:1px solid var(--border);' +
      'font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
      '<div style="font-weight:600;color:var(--text-secondary);margin-bottom:4px;display:flex;align-items:center;gap:4px">' + icon('list', { size: 14 }) + t('相似案例驳回记录') + '</div>' +
      '<div id="rejection-similar-content" style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('加载中…') + '</div>' +
    '</div>' +
    '<div style="flex:1;overflow-y:auto;padding:10px 4px">' +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin:4px 8px 10px;padding:6px 10px;' +
        'background:var(--bg-hover);border-radius:4px;border-left:3px solid var(--warning)">' +
        t('请至少选择一个驳回原因，选择后方可提交') +
      '</div>' +
      treeHtml +
      '<div id="rejection-field-selectors"></div>' +
    '</div>';
  var actions =
    '<button type="button" class="btn btn-outline btn-sm" data-rj-action="close">' + escapeHtml(t('取消')) + '</button>' +
    '<button type="button" id="rejection-submit-btn" class="btn btn-danger btn-sm" disabled data-rj-action="submit">' +
      escapeHtml(t('确认驳回')) +
    '</button>';

  // 若由全局原生 dialog 触发，gwDrawer 挂到同一 Top Layer，保持旧场景的层级正确性。
  var dialogEl = document.getElementById('globalModal');
  var handle = window.gwDrawer({
    title: headerTitle,
    subtitle: batchMode ? t('统一记录待决建议的驳回依据') : t('记录本条建议不采纳的依据'),
    icon: 'alert',
    body: body,
    actions: actions,
    width: '420px',
    parent: dialogEl || undefined,
    onClose: function() {
      if (window._rejectionDrawerHandle === handle) window._rejectionDrawerHandle = null;
    }
  });
  window._rejectionDrawerHandle = handle;
  handle.el.id = 'rejection-drawer';
  if (handle.el.parentNode) handle.el.parentNode.id = 'rejection-drawer-overlay';

  // 全部抽屉内动作经 data-rj-action 委托，避免把运行时值拼回内联 onclick。
  handle.el.addEventListener('click', function(e) {
    var actionEl = e.target.closest('[data-rj-action]');
    if (!actionEl || !handle.el.contains(actionEl)) return;
    var action = actionEl.getAttribute('data-rj-action');
    if (action === 'close') { closeRejectionDrawer(); return; }
    if (action === 'submit') { window._submitRejectionDrawer(recId, batchMode); return; }
    if (action === 'toggle-category') {
      var categoryBody = actionEl.nextElementSibling;
      var expanded = actionEl.getAttribute('aria-expanded') !== 'false';
      actionEl.setAttribute('aria-expanded', expanded ? 'false' : 'true');
      if (categoryBody) categoryBody.style.display = expanded ? 'none' : 'block';
    }
  });
  handle.el.addEventListener('change', function(e) {
    if (e.target && e.target.classList.contains('rejection-tag-cb')) window._updateRejectionSubmitBtn();
    if (e.target && e.target.classList.contains('rejection-tag-field-select')) window._onRejectionTagFieldChange(e.target);
  });

  // P3-T4: 异步加载相似案例驳回记录（非阻塞）
  _loadRejectionSimilarCases();
  // X1: 异步加载字段字典（非阻塞），用于「关联字段」下拉的人语字段名
  _loadRejectionFieldDict();
};

window.closeRejectionDrawer = function() {
  if (window._rejectionDrawerHandle) {
    var handle = window._rejectionDrawerHandle;
    window._rejectionDrawerHandle = null;
    try { handle.close(); } catch (e) {}
    return;
  }
  // 兼容已在页面内的历史实例（热更新或旧会话残留）。
  var overlay = document.getElementById('rejection-drawer-overlay');
  if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
};

/**
 * P3-T4: 在驳回 Drawer 中加载相似案例的驳回记录（历史经验参考）
 */
async function _loadRejectionSimilarCases() {
  var contentEl = document.getElementById('rejection-similar-content');
  if (!contentEl) return;
  var taskId = window._currentDecisionTaskId;
  if (!taskId) {
    contentEl.textContent = t('无关联任务，跳过相似案例查询');
    return;
  }
  try {
    var res = await window.api.ml.findSimilarArchived(taskId, 3);
    var similar = (res && res.ok && res.similar) ? res.similar : [];
    if (!similar.length) {
      contentEl.textContent = t('暂无相似历史案例');
      return;
    }
    var html = similar.map(function(s) {
      var simPct = Math.round((s.similarity || 0) * 100);
      return '<div style="margin-bottom:6px;padding:5px 8px;background:var(--bg-hover);border-radius:4px">' +
        '<div style="display:flex;justify-content:space-between;margin-bottom:2px">' +
          '<span style="font-weight:600;color:var(--text-primary);font-size:calc(11px * var(--font-scale))">' + escapeHtml(s.task_name || ('#' + s.task_id)) + '</span>' +
          '<span style="font-size:calc(10px * var(--font-scale));color:var(--accent)">' + t('{n}% 相似', { n: simPct }) + '</span>' +
        '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(s.task_code || '') + '</div>' +
      '</div>';
    }).join('');
    contentEl.innerHTML = html;
  } catch (e) {
    contentEl.textContent = t('加载失败');
  }
}

window._updateRejectionSubmitBtn = function() {
  var btn = document.getElementById('rejection-submit-btn');
  if (btn) {
    var checked = document.querySelectorAll('#rejection-drawer .rejection-tag-cb:checked');
    btn.disabled = (checked.length === 0);
  }
  // X1：勾选变化时同步刷新「关联字段」下拉行
  _renderRejectionFieldSelectors();
};

// ── X1：驳回打标 Drawer — 已选标签「关联字段」下拉（可选，人语字段名为主） ──────
// 数据源复用字段字典 dict.listFields（人语 field_name 优先，编码次要标注），
// 选中结果写入 window._rejectionTagFieldMap[tagId] = field_code，提交时并入 tag 对象。
async function _loadRejectionFieldDict() {
  if (!window._rjFieldDictCache) {
    try {
      var r = await window.api.dict.listFields();
      window._rjFieldDictCache = (r && r.ok && r.data) ? r.data : (Array.isArray(r) ? r : []);
    } catch (e) { window._rjFieldDictCache = []; }
  }
  _renderRejectionFieldSelectors();
}

function _rjFieldOptionsHtml(selectedCode) {
  var fields = window._rjFieldDictCache || [];
  var html = '<option value=""' + (!selectedCode ? ' selected' : '') + '>' + escapeHtml(t('不关联')) + '</option>';
  fields.forEach(function(f) {
    var code = (f && f.field_code) || '';
    if (!code) return;
    var name = (f && f.field_name) || code;
    var sel = (selectedCode && selectedCode === code) ? ' selected' : '';
    html += '<option value="' + escapeHtml(code) + '"' + sel + '>' + escapeHtml(name) + '（' + escapeHtml(code) + '）</option>';
  });
  return html;
}

function _renderRejectionFieldSelectors() {
  var container = document.getElementById('rejection-field-selectors');
  if (!container) return;
  var checked = document.querySelectorAll('#rejection-drawer .rejection-tag-cb:checked');
  if (!checked.length) { container.innerHTML = ''; return; }
  var fieldMap = window._rejectionTagFieldMap || {};
  var rows = Array.from(checked).map(function(cb) {
    var tagId = cb.value;
    var label = cb.dataset.label || tagId;
    var selId = 'rjFieldSel_' + encodeURIComponent(tagId).replace(/[^a-zA-Z0-9]/g, '_');
    return '<div style="display:flex;align-items:center;gap:8px;padding:4px 0">' +
      '<span style="flex:0 0 auto;max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' +
        'font-size:calc(11px * var(--font-scale));color:var(--text-secondary)" title="' + escapeHtml(t(label)) + '">' +
        escapeHtml(t(label)) + '</span>' +
      '<select id="' + selId + '" class="form-select rejection-tag-field-select" data-tag-id="' + escapeHtml(tagId) + '" ' +
        'style="flex:1;font-size:calc(11px * var(--font-scale))">' +
        _rjFieldOptionsHtml(fieldMap[tagId]) +
      '</select>' +
    '</div>';
  }).join('');
  container.innerHTML =
    '<div class="gw-card" style="margin:8px 4px 0;padding:8px 10px">' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:6px">' +
        t('可选：为已选标签关联工艺字段（供诊断根因对齐使用，不填不影响驳回）') +
      '</div>' +
      rows +
    '</div>';
}

window._onRejectionTagFieldChange = function(sel) {
  window._rejectionTagFieldMap = window._rejectionTagFieldMap || {};
  var tagId = sel.dataset.tagId;
  var val = sel.value;
  if (val) window._rejectionTagFieldMap[tagId] = val;
  else delete window._rejectionTagFieldMap[tagId];
};

window._submitRejectionDrawer = async function(recId, batchMode) {
  var checked = document.querySelectorAll('#rejection-drawer .rejection-tag-cb:checked');
  if (checked.length === 0) { showToast(t('请至少选择一个驳回原因'), 'warning'); return; }
  var fieldMap = window._rejectionTagFieldMap || {};
  var tags = Array.from(checked).map(function(cb) {
    var tag = { id: cb.value };
    var fc = fieldMap[cb.value];
    if (fc) tag.field_code = fc;
    return tag;
  });
  closeRejectionDrawer();
  if (batchMode) {
    await _doBatchReject(tags);
  } else {
    await _doDecideRec(recId, 'rejected', null, JSON.stringify(tags));
  }
};

// UI-5: leave_ 生命周期钩子 — 离开决策分析页时自动关闭驳回 Drawer
window['leave_page-decision-center'] = function() {
  // 走统一 close，确保移除 gwDrawer 的 document 级键盘监听器。
  closeRejectionDrawer();
  _destroyDecisionGraphOverlay();
};

// ── B3 / #33：方案优选对比（本地裁判；V6.8 S0-3 起不再发往云端）——重设计为「预览选择 → 发送 → 结果留痕」──────
// 旧版直接取前 2 条、用通用提示词发送、只 toast 优选字母后无痕。现改为：①弹预览框，>2 条可选
// 哪两条对比、展示将发送的方案文本 + 提示词、确认才发；②返回内联展示优选方案+裁判理由+留痕说明
// （结果已沉淀到反哺语料，可在审计中心回看）。
function _dpoCandText(r) {
  var s = ((r && (r.action_target_name || '')) + ' ' + (r && (r.suggestion_summary || r.goal_text) || '')).trim();
  return s || window.t('（空建议）');
}
window._launchDpoJudge = function(taskId) {
  var recs = window._currentDecisionRecs || [];
  if (recs.length < 2) { showToast(t('至少需要 2 条建议才能发起方案优选对比'), 'warning'); return; }
  var optHtml = function(selIdx) {
    return recs.map(function(r, i) {
      var label = '#' + (i + 1) + ' ' + _dpoCandText(r);
      if (label.length > 90) label = label.slice(0, 90) + '…';
      return '<option value="' + i + '"' + (i === selIdx ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
    }).join('');
  };
  var body = '<div style="display:flex;flex-direction:column;gap:12px;font-size:calc(12px * var(--font-scale))">' +
    '<div style="padding:10px 12px;background:var(--bg-secondary);border-radius:6px;color:var(--text-secondary);line-height:1.6">' +
      t('把两条候选建议交给本地大模型当裁判，判定哪条更优；结果沉淀为「优劣偏好对」语料（供 DPO 微调，可在「保密与审计中心 → 反哺语料」回看），不影响你的采纳/驳回决策。') +
    '</div>' +
    '<div><label class="form-label">' + t('方案 A') + '</label><select id="dpoSelA" class="form-select" style="width:100%">' + optHtml(0) + '</select></div>' +
    '<div><label class="form-label">' + t('方案 B') + '</label><select id="dpoSelB" class="form-select" style="width:100%">' + optHtml(1) + '</select></div>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('两方案的文本只交给本机的本地模型评判，不会发往云端；没有本地模型时无法使用本功能。') + '</div>' +
  '</div>';
  showModal(t('方案优选对比'), body,
    '<button class="btn btn-outline" ' + gwAction('dec.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('dec.doDpoJudge', taskId) + '>' + t('开始对比') + '</button>');
};

window._doDpoJudge = async function(taskId) {
  var recs = window._currentDecisionRecs || [];
  var ia = parseInt((document.getElementById('dpoSelA') || {}).value, 10);
  var ib = parseInt((document.getElementById('dpoSelB') || {}).value, 10);
  if (isNaN(ia) || isNaN(ib) || ia === ib) { showToast(t('请选择两条不同的方案'), 'warning'); return; }
  var aText = _dpoCandText(recs[ia]), bText = _dpoCandText(recs[ib]);
  closeModal();
  showToast(t('正在发起裁判，请稍候…'), 'info');
  try {
    var r = await window.api.dpo.judgeAndStore({
      task_id: taskId,
      task_type: '',
      desensitized_prompt: t('任务 #{id} 方案 A/B 优选对比', { id: taskId }),
      candidate_a: aText,
      candidate_b: bText,
    }, currentOperatorName || t('操作员'));
    var data = (r && r.data) ? r.data : r;
    if (data && data.ok) {
      var win = (String(data.preferred || '').toLowerCase() === 'b') ? 'B' : 'A';
      var winText = (win === 'A') ? aText : bText;
      var resBody = '<div style="display:flex;flex-direction:column;gap:12px;font-size:calc(12px * var(--font-scale))">' +
        '<div style="display:flex;align-items:center;gap:8px"><span class="gw-tag tag-done">' + t('优选方案') + ' ' + win + '</span></div>' +
        '<div><div class="form-label">' + t('优选方案内容') + '</div><div style="padding:8px 10px;background:var(--bg-secondary);border-radius:6px;line-height:1.6">' + escapeHtml(winText) + '</div></div>' +
        (data.preference_reason ? '<div><div class="form-label">' + t('裁判理由') + '</div><div style="padding:8px 10px;background:var(--bg-secondary);border-radius:6px;line-height:1.7;white-space:pre-wrap">' + escapeHtml(data.preference_reason) + '</div></div>' : '') +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('本次对比已存入「保密与审计中心 → 反哺语料」，可随时回看。') + '</div>' +
      '</div>';
      showModal(t('方案优选对比结果'), resBody, '<button class="btn btn-primary" ' + gwAction('dec.closeModal') + '>' + t('知道了') + '</button>');
    } else {
      showToast(t('裁判失败：') + gwApiErr(data, t('未知错误')), 'error');
    }
  } catch (e) { showToast(t('裁判异常：') + gwApiErr(e, t('未知错误')), 'error'); }
};

// ════════════════════════════════════════════════════════════════════════════
// 分析结论上图（P&ID 结论叠加）
// 把决策中心的结论——拦截(block_reason/physics_check)、规则违规(硬/软)、动作目标、
// 依据字段——按 field_code 映射回工艺图谱节点，在只读 X6 画布上按严重度着色叠加。
// 复用 pid-symbols.js 符号库（单一事实来源）；点击受影响节点定位到对应建议卡。
// 严重度等级（rank）：-1 上下文 / 0 依据 / 1 动作目标 / 2 软警告 / 3 拦截·硬违规。
// ════════════════════════════════════════════════════════════════════════════
var _decisionOverlayGraph = null;

var _DECISION_OVERLAY_SEV = {
  '-1': { color: 'var(--color-legacy-3a4150)', width: 1.1, op: 0.4,  label: '上下文设备' },
  '0':  { color: 'var(--color-legacy-14b8a6)', width: 1.8, op: 1,    label: '依据字段' },
  '1':  { color: 'var(--color-legacy-3b82f6)', width: 2.2, op: 1,    label: '动作目标' },
  '2':  { color: 'var(--color-legacy-f59e0b)', width: 2.5, op: 1,    label: '软警告' },
  '3':  { color: 'var(--color-legacy-f43f5e)', width: 3,   op: 1,    label: '拦截 / 硬违规' }
};

/**
 * 从建议 + 两道规则检验 + 两段式诊断 anomalies 提炼 field_code → {rank, recIds[]} 严重度图。
 * anomalies 为字段级诊断发现（high/medium→软警告 2、low→依据 0）；OOD 是任务级全局信号，
 * 不在此着色（由面板横幅单独提示）。
 */
function _computeDecisionFieldSeverity(recs, rr1, rr2, anomalies) {
  var map = {};
  function bump(fc, rank, recId) {
    if (!fc) return;
    if (!map[fc]) map[fc] = { rank: -1, recIds: [] };
    if (rank > map[fc].rank) map[fc].rank = rank;
    if (recId != null && map[fc].recIds.indexOf(recId) < 0) map[fc].recIds.push(recId);
  }
  (recs || []).forEach(function(r) {
    var blocked = (r.physics_check_passed === 0 || r.physics_check_passed === '0');
    if (r.action_target_code) bump(r.action_target_code, blocked ? 3 : 1, r.id);
    if ((r.self_check_flag === 1 || r.self_check_flag === '1') && r.action_target_code) bump(r.action_target_code, 2, r.id);
    var ef = null;
    try { ef = r.evidence_fields_json ? JSON.parse(r.evidence_fields_json) : null; } catch (_e) { ef = null; }
    if (ef && ef.length) ef.forEach(function(e) { bump(e.field_code, 0, r.id); });
  });
  [rr1, rr2].forEach(function(rr) {
    if (!rr || !Array.isArray(rr.violations)) return;
    rr.violations.forEach(function(v) {
      if (v.violation_level === 'HARD_VIOLATION') bump(v.field_code, 3, null);
      else if (v.violation_level === 'SOFT_WARNING') bump(v.field_code, 2, null);
    });
  });
  (anomalies || []).forEach(function(a) {
    if (!a || !a.field) return;
    bump(a.field, (a.severity === 'high' || a.severity === 'medium') ? 2 : 0, null);
  });
  return map;
}

/** 构建结论叠加面板 HTML（异步取图谱拓扑 + 绑定），模型挂 window._decisionOverlayModel；无可叠加内容返回 '' */
async function _buildDecisionGraphOverlaySection(taskId, taskObj, recs, rr1, rr2, snapshots, mlPredRaw) {
  window._decisionOverlayModel = null;
  if (typeof window.X6 === 'undefined' || !window.X6.Graph) return '';

  // 两段式诊断 anomalies（字段级）→ 并入着色；OOD（任务级）→ 面板横幅
  var anomalies = [];
  try {
    var snapRows = gwUnwrap(snapshots, []);
    if (Array.isArray(snapRows)) {
      var diagSnap = snapRows.filter(function(s) { return s && s.diagnosis_json; })[0];
      if (diagSnap) { var dg = JSON.parse(diagSnap.diagnosis_json); if (dg && Array.isArray(dg.anomalies)) anomalies = dg.anomalies; }
    }
  } catch (_ae) { anomalies = []; }
  var oodStatus = '';
  try { if (mlPredRaw && mlPredRaw.prediction_json) { oodStatus = (JSON.parse(mlPredRaw.prediction_json) || {}).ood_status || ''; } } catch (_oe) { oodStatus = ''; }

  var fieldSev = _computeDecisionFieldSeverity(recs, rr1, rr2, anomalies);
  var involvedFields = Object.keys(fieldSev);

  // 衡算残差（DVR gross error，节点级；参与物料流在边的 linked_flow_field_code 上）
  var balViol = [];
  try {
    var bal = await window.api.graph.validateTaskBalance(taskId);
    var balData = (bal && bal.ok && bal.data) ? bal.data : (bal && bal.violations ? bal : null);
    if (balData && Array.isArray(balData.violations)) balViol = balData.violations;
  } catch (_be) { balViol = []; }

  if (involvedFields.length === 0 && balViol.length === 0) return '';

  // field_code → node_id（全局绑定表）
  var bm = await window.api.graph.listAllBoundMetrics();
  var bmRows = (bm && bm.ok && bm.data) ? bm.data : (Array.isArray(bm) ? bm : []);
  var fieldToNodes = {};
  bmRows.forEach(function(b) { (fieldToNodes[b.field_code] = fieldToNodes[b.field_code] || []).push(b.node_id); });

  // 受影响节点：node_id → {rank, recIds[]}
  var involved = {};
  involvedFields.forEach(function(fc) {
    (fieldToNodes[fc] || []).forEach(function(nid) {
      if (!involved[nid]) involved[nid] = { rank: -1, recIds: [] };
      if (fieldSev[fc].rank > involved[nid].rank) involved[nid].rank = fieldSev[fc].rank;
      fieldSev[fc].recIds.forEach(function(id) { if (involved[nid].recIds.indexOf(id) < 0) involved[nid].recIds.push(id); });
    });
  });

  // 合并衡算失衡：失衡节点至少软警告(2)并记残差；参与流量字段记下供边标注
  var imbalNodeResidual = {};
  var imbalFlowFields = {};
  balViol.forEach(function(v) {
    if (!v || !v.node_id) return;
    imbalNodeResidual[v.node_id] = v.residual;
    if (!involved[v.node_id]) involved[v.node_id] = { rank: -1, recIds: [] };
    if (involved[v.node_id].rank < 2) involved[v.node_id].rank = 2;
    (v.fields || []).forEach(function(f) { if (f && f.field_code) imbalFlowFields[f.field_code] = { value: f.value, direction: f.direction }; });
  });

  if (Object.keys(involved).length === 0) return '';

  // 取图谱拓扑（优先按任务工艺过滤；若过滤后缺失受影响节点则回退全图）
  var pc = (taskObj && taskObj.process_code) ? taskObj.process_code : undefined;
  async function fetchGraph(code) {
    var g = await window.api.graph.listAll(code);
    var d = (g && g.ok && g.data) ? g.data : (g && g.nodes ? g : { nodes: [], edges: [] });
    return { nodes: d.nodes || [], edges: d.edges || [] };
  }
  var graph = await fetchGraph(pc);
  var nodeById = {}; graph.nodes.forEach(function(n) { nodeById[n.node_id] = n; });
  var missing = Object.keys(involved).some(function(id) { return !nodeById[id]; });
  if (!graph.nodes.length || missing) {
    graph = await fetchGraph(undefined);
    nodeById = {}; graph.nodes.forEach(function(n) { nodeById[n.node_id] = n; });
  }

  // #15：显示整张工艺图谱（全局整图）——受影响节点按严重度着色，其余节点作为上下文降透明展示，
  //   使专家能在完整 P&ID 拓扑里定位问题位置（旧版仅画受影响节点+一跳邻居的聚焦子图，缺全局观感）。
  //   仍保留"无任何受影响节点则不出面板"的门控（上方 involved 为空已 return）。
  var seeds = Object.keys(involved).filter(function(id) { return nodeById[id]; });
  if (seeds.length === 0) return '';
  var display = {};
  graph.nodes.forEach(function(n) { if (n && n.node_id) display[n.node_id] = true; });

  var modelNodes = [];
  Object.keys(display).forEach(function(id) {
    var n = nodeById[id];
    var inv = involved[id];
    modelNodes.push({
      id: id, node_type: n.node_type,
      x: typeof n.x === 'number' ? n.x : 0,
      y: typeof n.y === 'number' ? n.y : 0,
      label: n.display_name || n.node_code || id,
      node_code: n.node_code || id,
      display_name: n.display_name || n.node_code || id,
      medium: n.medium || '',
      rank: inv ? inv.rank : -1,
      recIds: inv ? inv.recIds : [],
      residual: (imbalNodeResidual[id] != null) ? imbalNodeResidual[id] : null
    });
  });
  var modelEdges = [];
  graph.edges.forEach(function(e) {
    if (display[e.from_node] && display[e.to_node]) {
      var flow = e.linked_flow_field_code ? imbalFlowFields[e.linked_flow_field_code] : null;
      modelEdges.push({
        source: e.from_node, target: e.to_node, edge_type: e.edge_type, feedback: !!e.is_feedback_loop,
        imbalanced: !!flow, flowVal: flow ? flow.value : null
      });
    }
  });
  window._decisionOverlayModel = { nodes: modelNodes, edges: modelEdges };

  // 统计各级数量（仅受影响节点）
  var counts = { 3: 0, 2: 0, 1: 0, 0: 0 };
  modelNodes.forEach(function(n) { if (n.rank >= 0) counts[n.rank] = (counts[n.rank] || 0) + 1; });
  var legendOrder = ['3', '2', '1', '0'];
  var legendHtml = legendOrder.map(function(k) {
    var meta = _DECISION_OVERLAY_SEV[k];
    var dim = counts[k] ? '' : 'opacity:.4;';
    return '<span style="display:inline-flex;align-items:center;gap:5px;' + dim + '">' +
      '<span style="width:11px;height:11px;border-radius:3px;border:2px solid ' + meta.color + ';flex-shrink:0"></span>' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t(meta.label) + (counts[k] ? ' · ' + counts[k] : '') + '</span>' +
    '</span>';
  }).join('');

  // OOD 任务级横幅（模型预测分布外/边界 → 整体置信度下降；非字段级，不着色单点）
  var oodBanner = '';
  if (oodStatus === 'out_of_dist' || oodStatus === 'near_boundary') {
    var _oodColor = oodStatus === 'out_of_dist' ? 'var(--color-legacy-f43f5e)' : 'var(--color-legacy-f59e0b)';
    var _oodTxt = oodStatus === 'out_of_dist' ? t('模型预测处于分布外') : t('模型预测处于边界区域');
    oodBanner = '<div style="display:flex;align-items:center;gap:7px;padding:5px 14px;border-bottom:1px solid var(--border);background:' + _oodColor + '14">' +
      '<span style="width:8px;height:8px;border-radius:50%;background:' + _oodColor + ';flex-shrink:0"></span>' +
      '<span style="font-size:calc(11px * var(--font-scale));color:' + _oodColor + ';font-weight:600">' + _oodTxt + '</span>' +
      '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">· ' + t('整体结论置信度下降，请结合本地证据审慎采纳') + '</span>' +
    '</div>';
  }

  // 衡算失衡提示（节点标残差%，参与物料流以虚线标出）
  var balNote = balViol.length
    ? '<span style="font-size:calc(10px * var(--font-scale));color:var(--color-legacy-f59e0b)">' + t('含 {n} 处物料失衡（残差超阈值）', { n: balViol.length }) + '</span>'
    : '';

  return '<div style="margin-bottom:12px;border:1px solid var(--border);border-radius:8px;background:var(--bg-secondary);overflow:hidden">' +
    '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 14px;border-bottom:1px solid var(--border)">' +
      '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + t('分析结论上图') + '</span>' +
      '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('完整工艺图谱：受影响设备按严重度着色，其余为上下文；点受影响设备定位到对应建议') + '</span>' +
      balNote +
      '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-left:auto">' + legendHtml + '</div>' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('dec.exportOverlay') + ' title="' + t('把结论叠加图导出为 PNG 图片（用于存档或嵌入报告）') + '" style="flex-shrink:0">' + t('导出结论图') + '</button>' +
    '</div>' +
    oodBanner +
    '<div id="decisionOverlayCanvasWrap" style="position:relative;height:300px;background:var(--bg-primary)">' +
      '<div id="decisionOverlayCanvas" style="width:100%;height:100%"></div>' +
    '</div>' +
  '</div>';
}

// X6 渲染成 SVG，fill 写 var(--css) 浏览器不解析→回退黑色（节点黑底看不清字根因）。解析成具体色值。
function _decisionCssColor(name, fallback) {
  try { var v = (getComputedStyle(document.body).getPropertyValue(name) || '').trim(); return v || fallback; }
  catch (e) { return fallback; }
}

/** 单个叠加节点的 X6 配置（按 rank 着色，复用 P&ID 符号；上下文节点降透明度） */
function _buildDecisionOverlayNodeCfg(nd) {
  var meta = _DECISION_OVERLAY_SEV[String(nd.rank)] || _DECISION_OVERLAY_SEV['-1'];
  var sym = (typeof pidSymbolFor === 'function') ? pidSymbolFor(nd.node_type) : null;
  var bodyFill = _decisionCssColor('--bg-secondary', 'var(--color-legacy-1c1f2a)');
  var labelColor = nd.rank >= 0 ? _decisionCssColor('--text-primary', 'var(--color-legacy-dde3ec)') : _decisionCssColor('--text-muted', 'var(--color-legacy-5c6a7f)');
  // 失衡节点：标题后缀残差%
  var nodeLabel = nd.label + (nd.residual != null ? ' · ' + t('失衡') + Math.round(nd.residual * 100) + '%' : '');
  var base = {
    id: nd.id, x: nd.x, y: nd.y, zIndex: nd.rank >= 0 ? 12 : 8,
    label: nodeLabel, data: { recIds: nd.recIds, rank: nd.rank, node_code: nd.node_code, display_name: nd.display_name, medium: nd.medium }
  };
  if (sym) {
    base.width = sym.w; base.height = sym.h; base.shape = 'pid';
    base.attrs = {
      body: { d: sym.d, fill: bodyFill, stroke: meta.color, strokeWidth: meta.width, opacity: meta.op, cursor: nd.recIds.length ? 'pointer' : 'default' },
      label: { fill: labelColor, fontSize: 11, opacity: meta.op, textWrap: { width: Math.max(sym.w, 72), ellipsis: true } }
    };
  } else {
    base.width = 84; base.height = 44; base.shape = 'rect';
    base.attrs = {
      body: { fill: bodyFill, stroke: meta.color, strokeWidth: meta.width, opacity: meta.op, rx: 8, ry: 8, cursor: nd.recIds.length ? 'pointer' : 'default' },
      label: { fill: labelColor, fontSize: 11, opacity: meta.op, textWrap: { width: 74, ellipsis: true } }
    };
  }
  return base;
}

// Q10：介质流向动画开关（默认开；setting=graph_flow_animation，'0'=关；系统「减少动态」强制关）。
var _decisionFlowAnim = true;
async function _loadDecisionFlowAnim() {
  var rm = false;
  try { rm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
  try { var vResult = await window.api.settingsControl.getPreference('graph_flow_animation'); var v = vResult && vResult.ok ? vResult.data : vResult; _decisionFlowAnim = (v !== '0') && !rm; }
  catch (e) { _decisionFlowAnim = !rm; }
}

/** 在内容落地后初始化只读叠加画布 */
async function _initDecisionGraphOverlay() {
  _destroyDecisionGraphOverlay();
  var container = document.getElementById('decisionOverlayCanvas');
  var model = window._decisionOverlayModel;
  if (!container || !model || !model.nodes || model.nodes.length === 0) return;
  if (typeof window.X6 === 'undefined' || !window.X6.Graph) return;
  await _loadDecisionFlowAnim();   // Q10：渲染前刷新流向动画开关
  if (typeof registerPidSymbols === 'function') registerPidSymbols();
  var wrap = document.getElementById('decisionOverlayCanvasWrap');
  var w = wrap ? wrap.clientWidth : 600;
  var h = wrap ? wrap.clientHeight : 300;
  try {
    _decisionOverlayGraph = new window.X6.Graph({
      container: container, width: w, height: h, autoResize: true,
      background: { color: _decisionCssColor('--bg-primary', 'var(--color-legacy-12151c)') },
      grid: { visible: false },
      interacting: { nodeMovable: false, edgeMovable: false, edgeLabelMovable: false, arrowheadMovable: false, vertexMovable: false },
      panning: { enabled: true, eventTypes: ['leftMouseDown'] },
      mousewheel: { enabled: true, zoomAtMousePosition: true, modifiers: null, minScale: 0.3, maxScale: 3 },
      connecting: { enabled: false }, selecting: { enabled: false }
    });
    model.nodes.forEach(function(nd) { _decisionOverlayGraph.addNode(_buildDecisionOverlayNodeCfg(nd)); });
    model.edges.forEach(function(ed) {
      var color = ed.feedback ? 'var(--color-legacy-f43f5e)' : ((ed.edge_type === 'energy' || ed.edge_type === 'signal') ? 'var(--color-legacy-94a1b5)' : 'var(--color-legacy-10b981)');
      var dash = ed.edge_type === 'energy' ? '6 4' : ed.edge_type === 'signal' ? '2 4' : null;
      var line = { stroke: color, strokeWidth: 1.3, opacity: 0.7, targetMarker: { name: 'block', width: 9, height: 7, fill: color } };
      if (dash) line.strokeDasharray = dash;
      // Q10：物料流边（非能量/信号）介质流向动画——虚线沿 source→target 流动（仅在未触发失衡专样式时）。
      if (_decisionFlowAnim && ed.edge_type !== 'energy' && ed.edge_type !== 'signal' && !ed.imbalanced) {
        line.strokeDasharray = '6 4';
        line.style = { animation: 'pgFlowDash 0.6s linear infinite' };
      }
      // 衡算失衡：参与该失衡的物料流以琥珀虚线 + 流量值标注，优先于常规样式
      if (ed.imbalanced) {
        line.stroke = 'var(--color-legacy-f59e0b)'; line.strokeWidth = 2; line.opacity = 1;
        line.strokeDasharray = '5 3'; line.targetMarker.fill = 'var(--color-legacy-f59e0b)';
      }
      var edgeCfg = {
        source: ed.source, target: ed.target, zIndex: ed.imbalanced ? 6 : 5,
        router: { name: 'manhattan', args: { padding: 10 } },
        connector: { name: 'jumpover', args: { type: 'arc', size: 4 } },
        attrs: { line: line }
      };
      if (ed.imbalanced && ed.flowVal != null) {
        edgeCfg.labels = [{ attrs: {
          label: { text: String(ed.flowVal), fontSize: 10, fill: 'var(--color-legacy-f59e0b)' },
          body: { fill: _decisionCssColor('--bg-primary', 'var(--color-legacy-12151c)'), stroke: 'none' }
        } }];
      }
      _decisionOverlayGraph.addEdge(edgeCfg);
    });
    _decisionOverlayGraph.centerContent();
    _decisionOverlayGraph.zoomToFit({ padding: 24, maxScale: 1.4 });
    _decisionOverlayGraph.on('node:click', function(params) {
      var d = (params.node && params.node.getData()) || {};
      if (d.recIds && d.recIds.length) {
        var card = document.getElementById('rec-card-' + d.recIds[0]);
        if (card) { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); _flashDecisionRecCard(card); }
      }
    });
    _decisionOverlayGraph.on('node:mouseenter', function(params) {
      var d = (params.node && params.node.getData()) || {};
      if (typeof window.gwShowNodeTooltip === 'function') window.gwShowNodeTooltip(d, params.e);
    });
    _decisionOverlayGraph.on('node:mousemove', function(params) {
      if (typeof window.gwMoveNodeTooltip === 'function') window.gwMoveNodeTooltip(params.e);
    });
    _decisionOverlayGraph.on('node:mouseleave', function() {
      if (typeof window.gwHideNodeTooltip === 'function') window.gwHideNodeTooltip();
    });
  } catch (_e) { _destroyDecisionGraphOverlay(); }
}

function _destroyDecisionGraphOverlay() {
  if (_decisionOverlayGraph) {
    try { _decisionOverlayGraph.dispose(); } catch (_e) { /* ignore */ }
    _decisionOverlayGraph = null;
  }
  if (typeof window.gwHideNodeTooltip === 'function') window.gwHideNodeTooltip();
}

// 导出结论叠加图为 PNG（复用 pid-symbols.js 的共享导出助手）
window._exportDecisionOverlay = function () {
  window.exportX6Graph(_decisionOverlayGraph, t('分析结论图'), 'png');
};

/** 定位到建议卡时的短暂高亮 */
function _flashDecisionRecCard(card) {
  var prev = card.style.boxShadow;
  card.style.transition = 'box-shadow .2s';
  card.style.boxShadow = '0 0 0 2px var(--accent, var(--color-legacy-4fc3f7))';
  setTimeout(function() { card.style.boxShadow = prev || ''; }, 1100);
}

// B4: 状态记忆
window['getPageState_page-decision-center'] = function() {
  return { page: _decisionPage, pageSize: _decisionPageSize };
};
window['applyPageState_page-decision-center'] = function(s) {
  if (!s) return;
  if (s.page > 1) _decisionPage = s.page;
  if (s.pageSize) _decisionPageSize = s.pageSize;
  renderDecisionCenter();
};

// ── P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）───────────────
// 迁移纪律：handler 只转调本文件已有的全局函数/业务逻辑，不重写行为；el === 触发元素。
gwRegisterActions({
  // 决策列表
  'dec.viewDetail': function (taskId) { viewDecisionDetail(taskId); },
  'dec.selectTask': function (el) {
    var taskId = el && el.value != null ? Number(el.value) : NaN;
    if (Number.isSafeInteger(taskId) && taskId > 0) viewDecisionDetail(taskId);
  },
  'dec.toggleManagementSummary': function () { _decisionManagementSummary = !_decisionManagementSummary; if (window._currentDecisionTaskId) viewDecisionDetail(window._currentDecisionTaskId); },
  'dec.pipelineStart': function (taskId) { _startDecisionPipeline(taskId); },
  'dec.pipelineRefresh': function (taskId) { _operateDecisionPipeline(taskId, 'get'); },
  'dec.pipelineCancel': function (taskId) { _operateDecisionPipeline(taskId, 'cancel'); },
  'dec.pipelineRetry': function (taskId) { _operateDecisionPipeline(taskId, 'retry'); },
  'dec.pagePrev': function () { _decisionPage--; renderDecisionCenter(); },
  'dec.pageNext': function () { _decisionPage++; renderDecisionCenter(); },

  // F 多模型仲裁排名总览
  'dec.adoptBestRejectRest': function (taskId) { adoptBestRejectRest(taskId); },
  // 原内联：仲裁失败角标点击弹 toast 展示错误详情（msg 由渲染期算好直接走 JSON 参数，无需 gwOnArg）
  'dec.showErrorToast': function (msg) { showToast(msg, 'error'); },
  'dec.acceptModelGroup': function (taskId, modelName) { acceptModelGroup(taskId, modelName); },
  'dec.rejectModelGroup': function (taskId, modelName) { rejectModelGroup(taskId, modelName); },

  // B18 批量决策 + B3 DPO 对比入口
  'dec.launchDpoJudge': function (taskId) { _launchDpoJudge(taskId); },
  'dec.batchDecideAll': function (decision, taskId) { batchDecideAll(decision, taskId); },

  // 建议卡：经济推演 / 采纳 / 部分采纳 / 驳回
  'dec.openEconWhatif': function (taskId) { window.openEconWhatif(taskId); },
  'dec.decideRec': function (recId, decision) { decideRec(recId, decision); },
  'dec.showPartialInline': function (recId) { showPartialInline(recId); },
  'dec.confirmPartialInline': function (recId) { confirmPartialInline(recId); },
  'dec.cancelPartialInline': function (recId) { cancelPartialInline(recId); },

  // 反馈 / 返回列表 / 完成决策
  'dec.showFeedbackModal': function (taskId) { showFeedbackModal(taskId); },
  'dec.closeDetail': function () { closeDecisionDetail(); },
  'dec.cloneTask': function (taskId) { return cloneTask(taskId, { goToTaskCenter: true }); },
  'dec.confirmCompleteDecision': function (taskId, pendingCount) { confirmCompleteDecision(taskId, pendingCount); },

  // 通用弹窗关闭（原多处内联 click 处理器 closeModal()，行为完全相同，合并成一个 action）
  'dec.closeModal': function () { closeModal(); },

  // 采纳/部分采纳弹窗：实际执行值实时校验（原内联 input 处理器 _validateExecValRange(this)，
  // this === 触发的 input 元素，gwAction.on 委托后由基建自动追加的 el 等价替代）
  'dec.validateExecValRange': function (el) { _validateExecValRange(el); },
  'dec.confirmDecideRec': function () { confirmDecideRec(); },

  // 执行反馈弹窗
  'dec.submitFeedback': function (taskId) { submitFeedback(taskId); },

  // 经验沉淀闭环弹窗
  'dec.skipExperienceHarvest': function () { skipExperienceHarvest(); },
  'dec.saveExperienceHarvest': function (taskId) { saveExperienceHarvest(taskId); },

  // 方案优选对比（DPO 裁判）
  'dec.doDpoJudge': function (taskId) { _doDpoJudge(taskId); },

  // 分析结论上图：导出 PNG
  'dec.exportOverlay': function () { _exportDecisionOverlay(); },
});
