/**
 * V6.0 Wave 1 · G5c「三层披露组件」（规则 #16 三层披露公约的通用实现，复用 C2 证据抽屉做 L3 载体）。
 *
 * 规则 #16 原文：系统内任何"结论"类展示只有三层——
 *   L1 一句话结论；L2 六格证据卡（数据等级/模型资格/OOD/规则/区间/风险）；L3 技术全文（右侧抽屉，一次点击可达，绝不主动打扰）。
 *   默认展示 L1+L2。禁止把 L3 细节糊在首屏，也禁止只给 L1 无证据锚点。
 *
 * 六格是规则钦定，格数与语义键（CELL_KEYS）不得改动、不得增减。
 *
 * 两段职责严格分离（同 evidence-drawer.js 的 UMD 手法，供 Node 回归直接 require 纯装配函数做单测）：
 *   · buildDisclosureModel(input) —— 纯函数：把调用方给的散装字段（可能残缺）装配成恒为六格的
 *     结构化模型；缺失的格显式标 tone='unknown'（渲染层再显式画"未知"，不留空白，不假装绿色）。
 *   · render(model, opts)         —— DOM 渲染：L1 结论行 + L2 六格卡，L3 只出一个"查看技术全文"
 *     触发点，点击后直接调用 window.EvidenceDrawer.open(...)（同一个 gwAction('evidence.open', ...)
 *     委托，不另起炉灶自建抽屉）。没有证据锚点（model.evidence 为 null）时禁用触发点并显式说明，
 *     而不是假装可点击——但 L2 六格本身已经是证据锚点，不因 L3 缺失而违反规则 #16。
 *
 * 挂载 API（渲染层全局，浏览器环境）：
 *   window.ThreeTierDisclosure.buildDisclosureModel(input) → { conclusion, cells[6], evidence|null }
 *   window.ThreeTierDisclosure.render(model, opts?) → string（HTML，插入既有 gw-card/data-panel 容器即可）
 *   window.ThreeTierDisclosure.CELL_KEYS   —— 固定六键数组（顺序即渲染顺序）
 *   window.ThreeTierDisclosure.CELL_LABELS —— 六键 → 中文标签
 *
 * 接入点（首个样板，见 docs/V6.0/list.md G5c 行）：
 *   · src/renderer/pages/page-decision-center.js —— 建议卡内嵌一份三层披露摘要
 *     （L1=一句话建议结论，L2 六格=模型资格/OOD/规则/区间/风险 由建议自身字段映射，数据等级暂缺显式标"未知"；
 *      L3 复用既有 'task_field' 复合键约定 entityId=`${taskId}::${field_code}`）。
 *
 * input 六格字段（每格可选，缺省则记 unknown）：
 *   { value: string|number, tone?: 'success'|'warning'|'danger'|'muted'|'unknown', detail?: string, notApplicable?: boolean }
 *   或直接传字符串/数字（等价于 { value: x, tone: 'muted' }）。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ThreeTierDisclosureModel = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  // 规则 #16 钦定六格，顺序即展示顺序。不得增删改键名。
  var CELL_KEYS = ['dataGrade', 'modelQualification', 'ood', 'rules', 'interval', 'risk'];
  var CELL_LABELS = {
    dataGrade: '数据等级',
    modelQualification: '模型资格',
    ood: 'OOD',
    rules: '规则',
    interval: '区间',
    risk: '风险',
  };

  var VALID_TONES = { success: 1, warning: 1, danger: 1, muted: 1, unknown: 1 };

  /** 单格装配：raw 可以是 null/字符串/数字/{value,tone,detail,notApplicable}。恒返回结构化格，缺项 tone='unknown'。 */
  function buildCell(key, raw) {
    if (raw == null) {
      return { key: key, value: null, tone: 'unknown', notApplicable: false, detail: null };
    }
    if (typeof raw === 'string' || typeof raw === 'number') {
      var sVal = String(raw);
      return { key: key, value: sVal === '' ? null : sVal, tone: sVal === '' ? 'unknown' : 'muted', notApplicable: false, detail: null };
    }
    var notApplicable = !!raw.notApplicable;
    var hasValue = !notApplicable && raw.value != null && raw.value !== '';
    var tone = notApplicable ? 'muted' : (VALID_TONES[raw.tone] ? raw.tone : (hasValue ? 'muted' : 'unknown'));
    return {
      key: key,
      value: notApplicable ? null : (hasValue ? String(raw.value) : null),
      tone: tone,
      notApplicable: notApplicable,
      detail: raw.detail != null && raw.detail !== '' ? String(raw.detail) : null,
    };
  }

  /**
   * 纯函数：把调用方散装字段装配成三层披露模型。
   * @param {Object} input { conclusion?, dataGrade?, modelQualification?, ood?, rules?, interval?, risk?, evidence? }
   *   evidence?: { entityType, entityId, fieldCode?, fieldName? } —— 与 EvidenceDrawer 接入点约定一致；
   *   给了 entityType+entityId 才会生成可点击的 L3 入口，否则该格仍在但 L3 触发点禁用并显式说明。
   * @returns {{conclusion: string|null, cells: Array, evidence: Object|null}}
   */
  function buildDisclosureModel(input) {
    input = input || {};
    var cells = CELL_KEYS.map(function (key) { return buildCell(key, input[key]); });
    var conclusion = (input.conclusion != null && String(input.conclusion) !== '') ? String(input.conclusion) : null;
    var evidence = (input.evidence && input.evidence.entityType && input.evidence.entityId != null && String(input.evidence.entityId) !== '')
      ? {
          entityType: String(input.evidence.entityType),
          entityId: String(input.evidence.entityId),
          fieldCode: input.evidence.fieldCode ? String(input.evidence.fieldCode) : null,
          fieldName: input.evidence.fieldName ? String(input.evidence.fieldName) : null,
        }
      : null;
    var technicalEvidence = input.technicalEvidence && typeof input.technicalEvidence === 'object'
      ? input.technicalEvidence
      : null;
    return { conclusion: conclusion, cells: cells, evidence: evidence, technicalEvidence: technicalEvidence };
  }

  function _parseJsonObject(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
      var parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch (e) { return null; }
  }

  /**
   * Find the newest completed online/offline analysis event with captured decision evidence.
   * Missing logs or legacy rows without a snapshot stay unknown; callers must not infer NOT_USED.
   */
  function latestDecisionEvidenceFromAuditLogs(logs) {
    var allowedActions = {
      MODEL_CALL_SUCCEEDED: true,
      MODEL_CALL_FAILED: true,
      OFFLINE_IMPORT_VERIFIED: true,
    };
    var rows = (Array.isArray(logs) ? logs : []).map(function (log) {
      if (!log || !allowedActions[String(log.action_code || '').toUpperCase()]) return null;
      var detail = _parseJsonObject(log.detail_json) || {};
      var evidence = _parseJsonObject(detail.decision_evidence)
        || _parseJsonObject(detail.decisionEvidence)
        || _parseJsonObject(detail.evidence && detail.evidence.decision_evidence);
      if (!evidence || typeof evidence.ml_status !== 'string') return null;
      return {
        id: log.id == null ? null : log.id,
        created_at: log.created_at || null,
        action_code: String(log.action_code).toUpperCase(),
        decision_evidence: evidence,
      };
    }).filter(Boolean);
    rows.sort(function (a, b) {
      var byTime = String(b.created_at || '').localeCompare(String(a.created_at || ''));
      if (byTime) return byTime;
      return Number(b.id || 0) - Number(a.id || 0);
    });
    return rows.length ? rows[0] : null;
  }

  return {
    CELL_KEYS: CELL_KEYS,
    CELL_LABELS: CELL_LABELS,
    buildCell: buildCell,
    buildDisclosureModel: buildDisclosureModel,
    latestDecisionEvidenceFromAuditLogs: latestDecisionEvidenceFromAuditLogs,
  };
});

// ── DOM 渲染层：仅在浏览器环境挂载（Node 回归只 require 上面的纯函数模块）──────
(function () {
  if (typeof window === 'undefined') return;

  var Model = window.ThreeTierDisclosureModel;
  var _technicalModels = {};
  var _technicalSeq = 0;

  function _t(key, params) { return (typeof window.t === 'function') ? window.t(key, params) : key; }
  function _esc(s) { return (typeof window.escapeHtml === 'function') ? window.escapeHtml(String(s == null ? '' : s)) : String(s == null ? '' : s); }
  function _icon(n, o) { return (typeof window.icon === 'function') ? window.icon(n, o) : ''; }

  function _toneColor(tone) {
    switch (tone) {
      case 'success': return 'var(--success)';
      case 'warning': return 'var(--warning)';
      case 'danger': return 'var(--danger)';
      case 'unknown': return 'var(--text-muted)';
      default: return 'var(--text-secondary)';
    }
  }

  /** 单格 → HTML（缺数据显式画"未知"/"不适用"，绝不留空白格） */
  function _renderCell(cell) {
    var label = Model.CELL_LABELS[cell.key] || cell.key;
    var displayText = cell.notApplicable ? _t('不适用') : (cell.value != null ? cell.value : _t('未知'));
    var color = _toneColor(cell.tone);
    var titleAttr = cell.detail ? ' title="' + _esc(cell.detail) + '"' : '';
    // V6.7 G1：这里原本复用 .data-panel，于是被 `.data-panel + .data-panel{margin-top:12px}`
    // （为**纵向堆叠**写的相邻兄弟规则）无差别命中——六格是横排 grid，第 2～6 格被整体下推
    // 12px，看着就是"第一个框和后面不一样大"。真机实测 offsetTop=[298,310,310,310,310,310]、
    // marginTop=["0px","12px"×5]，与 margin 值逐位吻合。
    // 修法不是再打一个 !important 单点补丁（ml-readiness-card 已经那样打过一次，而 CSS 注释
    // 当时就预言了"同类横排都会撞"），而是**解除错误的复用**：证据格不是面板，给它自己的类。
    return '<div class="gw-evidence-cell" style="padding:7px 9px;display:flex;flex-direction:column;gap:2px;min-width:0"' + titleAttr + '>' +
      '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + _esc(label) + '</span>' +
      '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:' + color + ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + _esc(displayText) + '</span>' +
    '</div>';
  }

  function renderMlNotUsedDisclosure(auditLogs, opts) {
    var latest = Model.latestDecisionEvidenceFromAuditLogs(auditLogs);
    var evidence = latest && latest.decision_evidence;
    if (!evidence) return '';

    var allCodes = Array.isArray(evidence.reason_codes)
      ? evidence.reason_codes.filter(function (code) { return typeof code === 'string' && code.trim(); })
      : [];
    var developmentDemoReference = String(evidence.ml_status).toLowerCase() === 'passed'
      && allCodes.indexOf('ML_DEVELOPMENT_UNQUALIFIED_MODEL') >= 0;
    if (String(evidence.ml_status).toLowerCase() !== 'not_used' && !developmentDemoReference) return '';
    var mlCodes = allCodes.filter(function (code) { return code.indexOf('ML_') === 0; });
    var humanReasons = mlCodes.map(function (code) {
      var labelled = window.HumanLabels && typeof window.HumanLabels.reason === 'function'
        ? window.HumanLabels.reason(code)
        : null;
      return labelled && labelled.known ? labelled.label : '';
    }).filter(Boolean);
    humanReasons = Array.from(new Set(humanReasons));
    var reasonSummary = humanReasons.length
      ? humanReasons.join('；')
      : _t(allCodes.length ? '具体原因请查看技术全文' : '具体原因未留存，请查看技术全文');
    var demoDisclaimer = _t('研发/演示模型参考，未经本厂回测');
    // V6.8 R17（S1-8）：L1/L2 统一写「本次无本厂历史数据支撑」；原因人话放进「模型资格」这一格的说明里，
    // 原因码只进 L3 技术全文。
    var noSupport = _t('本次无本厂历史数据支撑');
    var conclusion = developmentDemoReference ? demoDisclaimer : noSupport;
    var modelLabel = developmentDemoReference ? demoDisclaimer : noSupport;
    var ruleLabels = {
      passed: _t('通过'),
      violated: _t('未通过'),
      failed: _t('检查失败'),
      skipped: _t('未执行'),
    };
    var ruleStatus = String(evidence.rule_status || '').toLowerCase();
    var ruleTones = { passed: 'success', violated: 'danger', failed: 'danger', skipped: 'muted' };
    // Z1 ㉟：这里的规则是分析前对输入/图谱跑的平台元规则（G2–G5），软警告命中时照常分析。
    // 此前一律画成红色「未通过」，专家读成「建议没通过」；按命中级别如实分档，原文放在悬停说明里。
    var ruleViolations = Array.isArray(evidence.rule_violations) ? evidence.rule_violations : [];
    var ruleDetail = ruleViolations.map(function (v) { return v && v.rule_description ? String(v.rule_description) : ''; }).filter(Boolean).join('；');
    var hardHits = ruleViolations.filter(function (v) { return v && v.violation_level === 'HARD_VIOLATION'; }).length;
    var ruleCell = (ruleStatus === 'violated' && ruleViolations.length)
      ? (hardHits
        ? { value: _t('输入越限 {n} 项', { n: hardHits }), tone: 'danger', detail: ruleDetail }
        : { value: _t('输入提示 {n} 项', { n: ruleViolations.length }), tone: 'warning', detail: ruleDetail })
      : { value: ruleLabels[ruleStatus] || _t('未知'), tone: ruleTones[ruleStatus] || 'unknown', detail: ruleStatus ? '' : _t('规则状态未留存') };
    var technicalReasons = allCodes.map(function (code) {
      var labelled = window.HumanLabels && typeof window.HumanLabels.reasonText === 'function'
        ? window.HumanLabels.reasonText(code)
        : code;
      return { code: code, message: labelled || code };
    });
    var technicalConditions = [
      { reason: _t('来源模式：{mode}', { mode: evidence.source_mode || _t('未知') }) },
      { reason: _t('ML 状态：{status}', { status: evidence.ml_status }) },
      { reason: _t('第一道预测规则：{status}', { status: evidence.first_rule_status || _t('未知') }) },
      { reason: _t('是否允许进入专家决策：{allowed}', { allowed: evidence.decision_allowed === true ? _t('是') : evidence.decision_allowed === false ? _t('否') : _t('未知') }) },
    ];
    if (allCodes.length === 0) technicalConditions.push({ reason: _t('ML 原因码未留存') });
    var contextTaskId = opts && opts.taskId != null ? opts.taskId : null;

    var model = Model.buildDisclosureModel({
      conclusion: conclusion,
      modelQualification: { value: modelLabel, tone: 'warning', detail: reasonSummary },
      ood: { notApplicable: true, detail: developmentDemoReference
        ? demoDisclaimer
        : _t('本次没有运行历史模型预测') },
      rules: ruleCell,
      dataGrade: { value: _t('见各条建议'), tone: 'muted', detail: _t('数据等级按建议字段逐条给出') },
      interval: { notApplicable: true, detail: developmentDemoReference
        ? demoDisclaimer
        : _t('本次没有历史模型预测区间') },
      risk: { value: _t('见各条建议'), tone: 'muted', detail: _t('本块只说明本地模型是否参与；风险结论见各条建议') },
      technicalEvidence: {
        snapshotId: latest.created_at || latest.action_code,
        status: evidence.state || evidence.ml_status,
        reasons: technicalReasons,
        conditions: technicalConditions,
      },
    });
    // V6.8 S5-3：带任务号时，L3 技术全文抽屉里附「脱敏上下文预览」一节
    if (contextTaskId != null) model.taskId = contextTaskId;
    return render(model, { compact: true });
  }

  /**
   * 渲染三层披露组件：L1 一句话结论 + L2 六格证据卡（默认展示），L3 只出一个一次点击可达的触发点
   * （复用 EvidenceDrawer.open，不自建抽屉）。绝不在首屏自动展开 L3。
   * @param {Object} model  buildDisclosureModel(...) 的返回
   * @param {Object} [opts] { compact?: boolean }
   * @returns {string} HTML
   */
  function render(model, opts) {
    model = model || { conclusion: null, cells: [], evidence: null };
    opts = opts || {};
    var l1 = '<div style="display:flex;align-items:center;gap:6px;padding:6px 2px">' +
      _icon('flag', { size: 13 }) +
      '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary)">' +
        _esc(model.conclusion || _t('暂无结论（等待模型/规则产出）')) +
      '</span>' +
    '</div>';

    var l2 = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:5px">' +
      (model.cells || []).map(_renderCell).join('') +
    '</div>';

    var l3;
    if (model.technicalEvidence) {
      var technicalKey = 'technical-' + (++_technicalSeq);
      _technicalModels[technicalKey] = model;
      l3 = '<div style="margin-top:5px;text-align:right">' +
        '<span class="gw-badge" tabindex="0" role="button" ' + gwAction('disclosure.openTechnical', technicalKey) +
          ' style="cursor:pointer;display:inline-flex;align-items:center;gap:3px" title="' + _esc(_t('查看六格结论的技术依据')) + '">' +
          _icon('file-text', { size: 10 }) + _esc(_t('查看技术全文')) +
        '</span></div>';
    } else if (model.evidence) {
      l3 = '<div style="margin-top:5px;text-align:right">' +
        '<span class="gw-badge" tabindex="0" role="button" ' +
          gwAction('evidence.open', model.evidence.entityType, model.evidence.entityId, model.evidence.fieldCode || '', model.evidence.fieldName || '') +
          ' style="cursor:pointer;display:inline-flex;align-items:center;gap:3px" title="' + _esc(_t('查看数据来源与血缘')) + '">' +
          _icon('link', { size: 10 }) + _esc(_t('查看数据来源')) +
        '</span>' +
      '</div>';
    } else {
      l3 = '<div style="margin-top:5px;text-align:right">' +
        '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);opacity:.6">' + _esc(_t('证据链暂未接入')) + '</span>' +
      '</div>';
    }

    return '<div class="gw-three-tier-disclosure" style="padding:6px 8px;border-top:1px dashed var(--border);border-bottom:1px dashed var(--border);margin:6px 0">' +
      l1 + l2 + l3 +
    '</div>';
  }

  window.ThreeTierDisclosure = {
    CELL_KEYS: Model.CELL_KEYS,
    CELL_LABELS: Model.CELL_LABELS,
    buildDisclosureModel: Model.buildDisclosureModel,
    renderMlNotUsedDisclosure: renderMlNotUsedDisclosure,
    render: render,
  };

  if (typeof window.gwRegisterActions === 'function') {
    window.gwRegisterActions({
      'disclosure.openTechnical': function (key) {
        var model = _technicalModels[key];
        if (!model) return;
        if (window.EvidenceDrawer && typeof window.EvidenceDrawer.openConclusion === 'function') {
          window.EvidenceDrawer.openConclusion(model);
        }
      },
    });
  }
})();
