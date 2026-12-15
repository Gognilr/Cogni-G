// ============================================================
// 保密与审计中心 — 依赖: app.js 核心工具函数
// ============================================================

// ── V6.8 S5-2（R25）：页签按用途分两组，取代原「基础 / 高级」折叠 ─────────────────────────
// 「记录」：审计日志、合规报告；「外发与知识配置」：脱敏规则、字段分级矩阵、隐私与外发治理、
// 策略模板、提示词模板、本地知识库。「反哺语料」页已撤下（语料照常后台积累，导出在「系统设置 → 数据与支持」）。
var AUDIT_TAB_GROUPS = [
  { title: '记录', tabs: [['audits', '审计日志'], ['compliance', '合规报告']] },
  { title: '外发与知识配置', tabs: [['rules', '脱敏规则'], ['classification', '字段分级矩阵'], ['privacy', '隐私与外发治理'], ['templates', '策略模板'], ['prompt', '提示词模板'], ['knowledge', '本地知识库']] },
];

// 操作码中文映射
// V6.7 D1：审计动作码 → 中文的**唯一事实源**已收口到 src/renderer/human-labels.js。
// 这里原本是一张 86 条的自建表，攒法是「用户投诉一条补一条」——实机普查时
// 库里出现的 17 种动作码只有 2 种被它覆盖，按行数 91.7% 的审计记录显示裸英文码。
// 保留同名变量只为不动下游调用点；内容一律来自注册表，新增动作码由
// `npm run human:label-check` 强制要求同批登记。
var auditActionLabels = (window.HumanLabels && window.HumanLabels.AUDIT) || {};

// 审计目标类型中文映射（#24）
var _auditTargetTypeLabels = {
  analysis_task:             '分析任务',
  recommendation:            '建议',
  execution_feedback:        '执行反馈',
  desensitization_rule:      '脱敏规则',
  field_classification:      '字段分级',
  external_call_audit:       '外发调用',
  constraint_rule:           '约束规则',
  expert_experience:         '专家经验',
  distillation_corpus:       '反哺语料',
  knowledge_document:        '知识文档',
  model_provider:            '模型配置',
  strategy_template:         '策略模板',
  backup:                    '数据备份',
  user:                      '用户',
  system:                    '系统',
  graph_node:                '图谱节点',
  graph_edge:                '图谱连线',
  industrial_limit:          '物理极值',
};

var auditActionTagClass = {
  TASK_SUBMITTED:           'tag-ready',
  MODEL_CALL_SUCCEEDED:     'tag-success',
  MODEL_CALL_FAILED:        'tag-failed',
  MODEL_CALL_RETRYING:      'tag-calling',
  RECOMMENDATION_ACCEPTED:  'tag-success',
  RECOMMENDATION_REJECTED:  'tag-failed',
  TASK_ARCHIVED:            'tag-archived',
  REVIEW_COMPLETED:         'tag-completed',
  FEEDBACK_COMPLETED:       'tag-feedback-done',
  // 安全/拦截/失败类——红，便于一眼看出异常事件
  LOGIN_FAILED:             'tag-failed',
  capability_rejected:      'tag-failed',
  capability_request_failed:'tag-failed',
  IPC_UNAUTHORIZED_SENDER:  'tag-failed',
  IPC_RATE_LIMIT_HIT:       'tag-failed',
  GRAPH_EMPTY_BLOCKED:      'tag-failed',
  DP_BUDGET_EXHAUSTED:      'tag-failed',
  CANARY_BLOCKED:           'tag-failed',
  CANARY_ERROR_BLOCKED:     'tag-failed',
  MASS_BALANCE_VIOLATION:   'tag-failed',
  HYDRAULIC_HEAD_WARNING:   'tag-failed',
  CRITICAL_RECOVERY_OVERFLOW:'tag-failed',
  LOGIN_SUCCESS:            'tag-success',
  OUTBOUND_APPROVED:        'tag-success',
  OUTBOUND_REJECTED:        'tag-failed',
};

var matchModeLabels = {
  field_exact:      '精确字段',
  standard_type:    '标准类型',
  sensitivity:      '敏感度级',
  category_default: '分类默认',
  system_default:   '系统兜底'
};

// 与 page-process-modeling.js STANDARD_FIELD_TYPE_OPTIONS 保持一致（排除空值项）
var _auditSftOptions = [
  {value:'temperature',       label: t('温度')},
  {value:'temperature_delta', label: t('温差')},
  {value:'pressure',          label: t('压力')},
  {value:'flow_rate',         label: t('流量')},
  {value:'level',             label: t('液位')},
  {value:'concentration',     label: t('浓度')},
  {value:'purity',            label: t('纯度')},
  {value:'moisture_content',  label: t('含水量')},
  {value:'oxygen_content',    label: t('含氧量')},
  {value:'humidity',          label: t('湿度')},
  {value:'ph_value',          label: t('pH值')},
  {value:'density',           label: t('密度')},
  {value:'viscosity',         label: t('黏度')},
  {value:'catalyst_amount',   label: t('催化剂用量')},
  {value:'solvent_volume',    label: t('溶剂用量')},
  {value:'formula',           label: t('配方编号')},
  {value:'batch_no',          label: t('批号')},
  {value:'reaction_time',     label: t('反应时间')},
  {value:'yield_rate',        label: t('收率')},
  {value:'conversion_rate',   label: t('转化率')},
  {value:'selectivity',       label: t('选择性')},
  {value:'energy_consumption',label: t('能耗')},
  {value:'power',             label: t('功率')},
  {value:'speed',             label: t('转速')},
  {value:'other',             label: t('其他')},
];

var _auditSlOptions = [{value:'low',label: t('低敏感')},{value:'medium',label: t('中敏感')},{value:'high',label: t('高敏感')},{value:'critical',label: t('极敏感')}];

// 标准类型 code → 中文标签（由 _auditSftOptions 派生），用于把英文 standard_field_type 显示为可读中文
function _auditStdTypeLabel(code) {
  if (!code) return '—';
  for (var i = 0; i < _auditSftOptions.length; i++) {
    if (_auditSftOptions[i].value === code) return _auditSftOptions[i].label;
  }
  return code; // 未登记的类型回退原值
}

function _auditLogReadData(result, rowsKey) {
  if (!result || result.ok === false) return null;
  var data = result.ok === true ? result.data : result;
  return data && Array.isArray(data[rowsKey]) && Number.isInteger(data.total) && data.total >= 0 ? data : null;
}

function _auditLogReadFailure() {
  return gwEmpty({ icon: 'alert', title: t('读取失败'),
    action: '<button class="gw-btn" ' + gwAction('audit.renderCenter') + '>' + escapeHtml(t('重试')) + '</button>' });
}

var _auditRenderGeneration = 0;
async function renderAuditCenter() {
  var el = getPageContentEl();
  if (!el) return;
  var generation = ++_auditRenderGeneration;
  // V6.8 S5-2：页签集合以 AUDIT_TAB_GROUPS 为准；不在其中的旧值（如已撤下的「反哺语料」）回落到脱敏规则
  var _knownAuditTab = AUDIT_TAB_GROUPS.some(function(g) { return g.tabs.some(function(tb) { return tb[0] === auditCenterTab; }); });
  if (!_knownAuditTab) auditCenterTab = 'rules';
  await ensureFieldMeta();
  if (generation !== _auditRenderGeneration || getPageContentEl() !== el) return;
  showSkeleton(el, 5);

  var rules = [], templates = [], activeTemplateId = null;
  var extAuditData = null;
  var opLogData = null;
  var privacyTaskList = [];

  try { rules = await window.api.audit.listDesensitizationRules(); } catch (e) { /* ignore */ }
  try { templates = await window.api.audit.listStrategyTemplates(); } catch (e) { /* ignore */ }
  // F6：加载激活映射（替代旧的 active_strategy_template_id settings 键）
  try {
    var activations = await window.api.audit.listTemplateActivations();
    window._templateActivationMap = {};
    (activations || []).forEach(function(a) { window._templateActivationMap[a.task_type] = a; });
    // global 激活行是唯一事实源；旧 active_strategy_template_id 不再作为 renderer 旁路。
    if (!window._templateActivationMap['global']) {
      activeTemplateId = null;
    } else {
      activeTemplateId = window._templateActivationMap['global'].template_id;
    }
  } catch (e) { /* ignore */ }
  // 为隐私度量 Tab 预加载任务列表（已有外发记录的任务，状态在分析完成之后）
  if (auditCenterTab === 'privacy') {
    try {
      var privRes = await window.api.task.list({ task_statuses: ['result_generated','awaiting_expert_decision','decision_finalized','awaiting_feedback','feedback_completed','reviewing','review_completed','archived'], limit: 200, offset: 0 });
      privacyTaskList = privRes && privRes.tasks ? privRes.tasks : (Array.isArray(privRes) ? privRes : []);
    } catch (e) { privacyTaskList = []; }
    // 出境泄漏金丝雀模式（从系统设置迁入：与脱敏/k-匿名/DP 预算同属外发治理）
    try {
      var _pvSettingsResult = await window.api.settingsControl.getCanaryMode();
      window._canaryMode = _pvSettingsResult && _pvSettingsResult.ok ? _pvSettingsResult.data : (_pvSettingsResult || 'block');
    } catch (e) { window._canaryMode = 'block'; }
  }

  var PAGE_SIZE = (window.calcPageSize ? window.calcPageSize(38, 48) : 18); // 审计日志动态行高
  if (auditCenterTab === 'audits') {
    if (auditLogSubTab === 'external') {
      try {
        extAuditData = _auditLogReadData(await window.api.audit.listExternalCallAudits({ limit: PAGE_SIZE, offset: (auditLogPage - 1) * PAGE_SIZE }), 'audits');
      } catch (e) { /* 读取失败保留 null，不能当作无记录 */ }
    } else if (auditLogSubTab === 'operation') {
      try {
        opLogData = _auditLogReadData(await window.api.audit.listAuditLogs(Object.assign(_opLogQuery(), { limit: PAGE_SIZE, offset: (auditOpLogPage - 1) * PAGE_SIZE })), 'logs');
      } catch (e) { /* 读取失败保留 null，不能当作无记录 */ }
    }
  }
  if (generation !== _auditRenderGeneration || getPageContentEl() !== el) return;
  window._desenRulesCache = rules;

  function tabBtn(key, label) {
    return '<div class="audit-tab' + (auditCenterTab === key ? ' active' : '') + '" ' + gwAction('audit.switchTab', key) + '>' + label + '</div>';
  }
  // V6.8 S5-2：页签分两组——「记录」「外发与知识配置」（见 AUDIT_TAB_GROUPS），不再有「高级」折叠。
  var tabBar = '<div class="audit-tabs" style="display:flex;align-items:center;flex-wrap:wrap">' +
    AUDIT_TAB_GROUPS.map(function(g, gi) {
      return '<span class="audit-tab-group-title" role="presentation" data-audit-group="' + (gi === 0 ? 'records' : 'config') + '">' + t(g.title) + '</span>' +
        g.tabs.map(function(tb) { return tabBtn(tb[0], t(tb[1])); }).join('');
    }).join('') +
  '</div>';

  var contentHtml = '';
  if (auditCenterTab === 'rules') {
    contentHtml = '<div class="card audit-tab-content" style="flex:1;min-height:0;display:flex;flex-direction:column">' +
      '<div class="card-header" style="flex-shrink:0">' +
        '<div style="flex:1 1 320px;min-width:0">' +
          '<div class="card-subtitle">' +
            '<span style="padding:1px 7px;border-radius:4px;font-size:calc(10px * var(--font-scale));font-weight:700;background:rgba(220,38,38,0.12);color:var(--danger,var(--color-legacy-ef5350));margin-right:6px">' + t('P0 屏蔽') + '</span>' + t('字段不外发 · ') +
            '<span style="padding:1px 7px;border-radius:4px;font-size:calc(10px * var(--font-scale));font-weight:700;background:rgba(139,92,246,0.12);color:var(--color-text-regular,var(--color-legacy-b39ddb));margin-right:6px">' + t('P1 扰动') + '</span>' + t('随机扰动（按比例加噪保护） · ') +
            '<span style="padding:1px 7px;border-radius:4px;font-size:calc(10px * var(--font-scale));font-weight:700;background:rgba(59,130,246,0.12);color:var(--color-status-info,var(--color-legacy-4fc3f7));margin-right:6px">' + t('P2 裁剪') + '</span>' + t('替换为历史区间范围 · ') +
            '<span style="padding:1px 7px;border-radius:4px;font-size:calc(10px * var(--font-scale));font-weight:700;background:rgba(16,185,129,0.12);color:var(--success,var(--color-legacy-66bb6a))">' + t('P3 直传') + '</span>' + t('原值不变外发') +
          '</div>' +
        '</div>' +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end;flex-shrink:0">' +
          '<input class="form-input" id="desenFilterText" style="width:180px;height:32px" placeholder="' + t('搜索字段名/编码…') + '" value="' + escapeHtml(_desenFilterText) + '" ' + gwAction.on('input', 'audit.desenFilterTextInput') + '>' +
          '<select class="form-select" id="desenFilterCat" style="width:110px;height:32px;padding-top:0;padding-bottom:0" ' + gwAction.on('change', 'audit.desenFilterCategoryChange') + '>' +
            '<option value="">' + t('全部分类') + '</option>' +
            Object.keys(fieldCategoryLabels).map(function(k){ return '<option value="' + k + '"' + (_desenFilterCategory===k?' selected':'') + '>' + t(fieldCategoryLabels[k]) + '</option>'; }).join('') +
          '</select>' +
          '<select class="form-select" id="desenFilterMode" style="width:110px;height:32px;padding-top:0;padding-bottom:0" ' + gwAction.on('change', 'audit.desenFilterModeChange') + '>' +
            '<option value="">' + t('全部模式') + '</option>' +
            Object.keys(matchModeLabels).map(function(k){ return '<option value="' + k + '"' + (_desenFilterMode===k?' selected':'') + '>' + t(matchModeLabels[k]) + '</option>'; }).join('') +
          '</select>' +
          '<button class="btn btn-primary btn-sm" ' + gwAction('audit.showCreateDesenRuleModal') + '>' + t('+ 新增') + '</button>' +
        '</div>' +
      '</div>' +
      '<div style="flex-shrink:0">' + renderDesenPLevelTabs(rules) + '</div>' +
      '<div id="desenRulesTableWrapper" style="flex:1;min-height:0;overflow:auto">' + renderDesenRulesTable(rules) + '</div>' +
    '</div>';
  } else if (auditCenterTab === 'templates') {
    contentHtml = '<div class="card audit-tab-content">' +
      '<div class="card-header">' +
        '<div>' +
          '<div class="card-subtitle">' + t('将多条脱敏规则组合成模板，激活后脱敏流水线按模板策略处理数据 &nbsp;|&nbsp; 未激活模板时默认 P2 按比例缩放') + '</div>' +
        '</div>' +
        '<button class="btn btn-primary btn-sm" ' + gwAction('audit.showCreateStrategyTemplateModal') + '>' + t('+ 新增') + '</button>' +
      '</div>' +
      renderStrategyTemplatesList(templates, activeTemplateId, rules) +
    '</div>';
  } else if (auditCenterTab === 'privacy') {
    var privTaskOptions = privacyTaskList.length > 0
      ? privacyTaskList.map(function(t) {
          return '<option value="' + t.id + '">[' + escapeHtml(t.task_code) + '] ' + escapeHtml(t.task_name) + '</option>';
        }).join('')
      : '<option value="">' + t('暂无可用任务') + '</option>';
    // 三.1：整体改为左右两半等高——左=重识别风险检查（两按钮纵向堆叠），右=每日外发额度+外发泄漏哨兵纵向堆叠
    contentHtml = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:stretch">' +
      // ── 左半：重识别风险检查 ──
      '<div class="card audit-tab-content" style="margin:0;display:flex;flex-direction:column">' +
        '<div class="card-header"><div class="card-title">' + t('重识别风险检查') + '</div>' +
        '<div class="card-subtitle">' + t('检测脱敏后字段的唯一性风险。同值记录数越多代表隐私保护越强（同值记录≥5 条为达标）') + '</div></div>' +
        '<div class="form-group" style="margin-bottom:16px">' +
          '<label class="form-label">' + t('选择任务') + '</label>' +
          '<select class="form-select" id="privacyTaskId">' +
            '<option value="">' + t('— 请选择任务 —') + '</option>' + privTaskOptions +
          '</select>' +
        '</div>' +
        '<div style="display:flex;flex-direction:column;gap:10px;flex:1">' +
          '<button class="btn btn-primary" style="width:100%" ' + gwAction('audit.checkKAnonymity') + '>' + t('检查重识别风险') + '</button>' +
          '<div id="kAnonymityResult">' + gwEmpty({ icon: 'info', title: t('选择任务后点击计算') }) + '</div>' +
          '<button class="btn btn-outline" style="width:100%;margin-top:6px" ' + gwAction('audit.checkReidentRisk') + '>' + t('组合重识别风险') + '</button>' +
          '<div id="reidentRiskResult"></div>' +
        '</div>' +
      '</div>' +
      // ── 右半：每日外发额度 + 外发泄漏哨兵 纵向堆叠 ──
      '<div style="display:flex;flex-direction:column;gap:16px">' +
      // 每日外发额度管理（去掉面向用户的内部代号「G6」）
      '<div class="card audit-tab-content" style="margin:0;display:flex;flex-direction:column;flex:1">' +
        '<div class="card-header"><div class="card-title">' + t('每日外发额度管理') + '</div>' +
        '<div class="card-subtitle">' + t('每日外发大模型调用次数上限，防止无限制外发消耗。超出额度后当日调用被阻断，次日自动重置。') + '</div></div>' +
        '<div id="dpBudgetPanel" style="flex:1"><div class="loading"><div class="spinner"></div></div></div>' +
        '<div class="form-row" style="margin-top:12px;gap:12px;align-items:flex-end">' +
          '<div class="form-group" style="flex:1">' +
            '<label class="form-label">' + t('每日调用上限') + '</label>' +
            '<input class="form-input" type="number" id="dpBudgetLimitInput" min="1" max="10000" placeholder="' + t('默认 100') + '" />' +
          '</div>' +
          '<div class="form-group" style="align-self:flex-end">' +
            '<button class="btn btn-primary" ' + gwAction('audit.saveDpBudgetLimit') + '>' + t('保存上限') + '</button>' +
          '</div>' +
          '<div class="form-group" style="align-self:flex-end">' +
            '<button class="btn btn-outline" ' + gwAction('audit.resetDpBudgetToday') + ' style="color:var(--warning)">' + t('重置今日计数') + '</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      // 出境泄漏金丝雀（H1：与脱敏管道独立的最后防线，从系统设置迁入本中心）
      '<div class="card audit-tab-content" style="margin:0;display:flex;flex-direction:column;flex:1">' +
        '<div class="card-header"><div class="card-title">' + t('外发泄漏哨兵（最后一道扫描闸）') + '</div>' +
        '<div class="card-subtitle">' + t('云端外发前独立扫描，命中 C 类原始值/字段名/位号即处理。这是脱敏管道之外的最后一道闸。') + '</div></div>' +
        '<div class="form-row" style="margin-top:12px;gap:12px;align-items:center;flex:1">' +
          '<div class="form-group" style="flex:1">' +
            '<label class="form-label">' + t('命中处理方式') + '</label>' +
            '<div style="display:flex;gap:6px">' +
              '<button class="btn ' + ((window._canaryMode || 'block') === 'block' ? 'btn-primary' : 'btn-outline') + ' btn-sm" ' + gwAction('audit.saveCanaryMode', 'block') + '>' + t('拦截') + '</button>' +
              '<button class="btn ' + (window._canaryMode === 'warn' ? 'btn-primary' : 'btn-outline') + ' btn-sm" ' + gwAction('audit.saveCanaryMode', 'warn') + '>' + t('仅警告') + '</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '</div>' +
    '</div>';
  } else if (auditCenterTab === 'compliance') {
    contentHtml = window.AuditCompliance.renderPanel();
  } else if (auditCenterTab === 'classification') {
    contentHtml = '<div class="card audit-tab-content" style="flex:1;min-height:0;display:flex;flex-direction:column">' +
      '<div class="card-header" style="flex-shrink:0">' +
        '<div>' +
          '<div class="card-subtitle">' + t('A 类字段：可逆脱敏（可还原）· B 类：不可逆脱敏（保留代号）· C 类：强制屏蔽（不外发）') + '</div>' +
          '<div class="card-subtitle" style="margin-top:4px;color:var(--text-muted)">' + t('本矩阵已随系统内置预制（新装自动写入，无需手动填写）；如需为自定义字段调整分级可直接在下表编辑。') + '</div>' +
        '</div>' +
        '<div style="display:flex;gap:8px">' +
          ((typeof window.moduleEnabled !== 'function' || window.moduleEnabled('economics'))
            ? '<button class="btn btn-outline btn-sm" ' + gwAction('audit.markEconomicFieldsConfidential') + ' title="' + t('将经济系数和价格账套绑定字段批量标为 C 类，不允许外发') + '">' + icon('lock', { size: 13 }) + ' ' + t('标记经济字段') + '</button>' : '') +
          '<button class="btn btn-outline btn-sm" ' + gwAction('audit.suggestFieldClassifications') + ' title="' + t('按字段类目与标准类型自动推断 A/B/C 分级，专家复核后一键应用') + '">' + t('智能推断分级') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('audit.exportFieldSafetyTemplate') + ' title="' + t('导出含全部字典字段的 CSV，用 Excel 批量填分级与物理极值后再导入') + '">' + t('导出填表模板') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('audit.importFieldSafetyCsv') + ' title="' + t('选择已填好的 CSV，批量写入字段分级 + 物理极值') + '">' + t('批量导入') + '</button>' +
          '<button class="btn btn-primary btn-sm" ' + gwAction('audit.showFieldClassificationEditor') + '>+ ' + t('新增分级') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('audit.renderCenter') + '>' + t('刷新') + '</button>' +
        '</div>' +
      '</div>' +
      // 段控页签条（全部/A/B/C）固定不滚，单独占位
      '<div id="fieldClassificationSeg" style="flex-shrink:0"></div>' +
      '<div id="fieldClassificationMatrix" style="flex:1;min-height:0;overflow:auto">' +
        '<div class="loading"><div class="spinner"></div><p>' + t('正在加载字段分级矩阵…') + '</p></div>' +
      '</div>' +
    '</div>';

  } else if (auditCenterTab === 'knowledge') {
    // Q1：本地知识库 — SOP/HAZOP 文档管理，专为本地大模型供料
    contentHtml = '<div class="card audit-tab-content">' +
      '<div class="card-header">' +
        '<div>' +
          '<div class="card-subtitle">' +
            t('这里管理本机共享文档。保存文档不代表已建立索引或允许模型读取。') +
          '</div>' +
        '</div>' +
        '<button class="btn btn-primary btn-sm" ' + gwAction('audit.showAddKnowledgeDocModal') + '>' + t('+ 新增文档') + '</button>' +
      '</div>' +
      '<div id="knowledgeDocsTableWrapper"><div class="loading"><div class="spinner"></div></div></div>' +
    '</div>';

  } else if (auditCenterTab === 'prompt') {
    // 提示词中心并入：模板列表 + 版本 + Diff（自带 card 与高度，无需 audit-tab-content 外壳）
    contentHtml = buildPromptCenterPaneHtml();

  } else {
    // 审计日志：两个子 Tab
    function subTabBtn(key, label, count) {
      var active = auditLogSubTab === key;
      return '<button class="pm-tab-btn' + (active ? ' pm-tab-active' : '') + '" ' + gwAction('audit.switchLogSubTab', key) + '>' +
        label + (count > 0 ? ' <span style="font-size:calc(10px * var(--font-scale));opacity:0.7">(' + count + ')</span>' : '') +
      '</button>';
    }
    var subTabBar = '<div class="pm-tab-bar" style="margin-bottom:14px">' +
      subTabBtn('external', t('外发调用记录'), extAuditData && extAuditData.total) +
      subTabBtn('operation', t('操作日志'), opLogData && opLogData.total) +
      // V6.8 S5-3（R25）：配置修改记录不再单独成页，作为审计日志的一个筛选项
      subTabBtn('config', t('配置修改记录'), 0) +
    '</div>';
    var subContent = auditLogSubTab === 'external'
      ? renderExternalAuditList(extAuditData, PAGE_SIZE)
      : (auditLogSubTab === 'config'
        ? '<div id="auditConfigChangeHost" style="flex:1;min-height:0;overflow:auto"></div>'
        : renderOpLogList(opLogData, PAGE_SIZE));
    contentHtml = '<div class="card audit-tab-content" style="flex:1;min-height:0;display:flex;flex-direction:column">' +
      '<div class="card-header" style="flex-shrink:0">' +
        '<div></div>' +
        // 三.2：两个子页签都渲染同一按钮盒，非「操作日志」时仅隐藏（占位不可见），
        // 避免按钮有无导致表头高度变化、切换子页签时整页跳动。
        '<button class="gw-btn-outline" ' + gwAction('audit.verifyChain') + ' style="font-size:calc(11px * var(--font-scale));display:inline-flex;align-items:center;gap:5px' +
          (auditLogSubTab === 'operation' ? '' : ';visibility:hidden') + '"' +
          (auditLogSubTab === 'operation' ? '' : ' tabindex="-1" aria-hidden="true" disabled') + '>' +
          icon('link',{size:13}) + ' ' + t('完整性校验') + '</button>' +
      '</div>' +
      '<div style="flex-shrink:0">' + subTabBar + '</div>' +
      '<div style="flex:1;min-height:0;display:flex;flex-direction:column">' + subContent + '</div>' +
    '</div>';
  }

  // rules/classification 与 audits 一样走「过滤区固定 + 表格内部滚动」布局（对齐约束规则），
  // 让表头随表体滚动时吸顶、过滤条不跟随下拉。
  var contentWrapStyle;
  if (auditCenterTab === 'audits') {
    // 外层不再自己滚（改 hidden），由内层表格区 flex:1;overflow:auto 独占滚动，
    // 避免「外层+内层双滚动」导致表格/分页够不到底部（审计日志「不到底」根因）。
    contentWrapStyle = 'flex:1;min-height:0;overflow:hidden;padding:16px;display:flex;flex-direction:column';
  } else if (auditCenterTab === 'rules' || auditCenterTab === 'classification') {
    contentWrapStyle = 'flex:1;min-height:0;overflow:hidden;padding:16px;display:flex;flex-direction:column';
  } else {
    contentWrapStyle = 'flex:1;overflow-y:auto;padding:16px';
  }
  el.innerHTML =
    '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' +
    '<div class="toolbar p-4 border-b">' + tabBar + '</div>' +
    '<div style="' + contentWrapStyle + '">' + contentHtml + '</div>' +
    '</div></div>';

  if (auditCenterTab === 'prompt') return mountPromptCenter(el);

  // P3-T5: 异步加载字段分级矩阵（在 DOM 渲染后执行）
  if (auditCenterTab === 'classification') {
    _loadFieldClassificationMatrix();
  }

  // G6: 异步加载 DP 预算面板（隐私度量 Tab）
  if (auditCenterTab === 'privacy') {
    _loadDpBudgetPanel();
  }
  if (auditCenterTab === 'compliance') {
    window.AuditCompliance.initDefaults();
  }

  // Q1: 本地知识库
  if (auditCenterTab === 'knowledge') {
    _loadKnowledgeDocs();
  }

  // V6.8 S5-3：审计日志 → 配置修改记录子页签（宿主容器渲染，复用 page-config-changeset.js）
  if (auditCenterTab === 'audits' && auditLogSubTab === 'config' && typeof renderConfigChangeSetInto === 'function') {
    renderConfigChangeSetInto(document.getElementById('auditConfigChangeHost'));
  }

  // 审计操作日志虚拟滚动（在 DOM 就绪后初始化，支持大数据量不卡顿）
  if (auditCenterTab === 'audits' && auditLogSubTab === 'operation') {
    _initOpLogVirtualList();
  }
}

// ── P3-T5: 字段分级矩阵加载与渲染 ────────────────────────────────────────────
var _clsFilter = ''; // ABC 段控当前选中（''=全部）
var _fcDictCache = []; // 新增字段分级时的字段字典缓存（按名称搜索下拉 + 选中带出编码/类目）
// 新增态字段下拉：按字段名或编码检索字典，渲染可滚动候选列表
window._fcFilterDict = function(q) {
  var dd = document.getElementById('fcFieldDropdown');
  if (!dd) return;
  var query = (q || '').trim().toLowerCase();
  var list = _fcDictCache.filter(function(f) {
    if (!query) return true;
    return (String(f.field_name || '').toLowerCase().indexOf(query) !== -1) ||
           (String(f.field_code || '').toLowerCase().indexOf(query) !== -1);
  }).slice(0, 200);
  if (!list.length) {
    dd.innerHTML = '<div class="fc-field-opt fc-field-empty">' + t('无匹配字段') + '</div>';
  } else {
    dd.innerHTML = list.map(function(f) {
      var catRaw = f.field_category ? (fieldCategoryLabels[f.field_category] ? t(fieldCategoryLabels[f.field_category]) : f.field_category) : '';
      var meta = escapeHtml(f.field_code) + (catRaw ? (' · ' + escapeHtml(catRaw)) : '');
      // mousedown（非 click）：抢在 input.blur 隐藏列表之前完成选中
      return '<div class="fc-field-opt" ' + gwAction.on('mousedown', 'audit.fcPickDict', f.field_code) + '>' +
        '<span class="fc-field-opt-name">' + escapeHtml(f.field_name || f.field_code) + '</span>' +
        '<span class="fc-field-opt-meta">' + meta + '</span>' +
      '</div>';
    }).join('');
  }
  dd.style.display = 'block';
};
// 失焦延迟隐藏（给 onmousedown 选中留出时间）
window._fcHideDictLater = function() {
  setTimeout(function() {
    var dd = document.getElementById('fcFieldDropdown');
    if (dd) dd.style.display = 'none';
  }, 180);
};
// 选中字典字段：带出编码（隐藏域 + 只读展示）与类目（只读）
window._fcPickDict = function(code) {
  var hit = _fcDictCache.filter(function(f) { return f.field_code === code; })[0];
  if (!hit) return;
  var searchEl = document.getElementById('fcFieldSearch');
  var codeEl = document.getElementById('fcEditorCode');
  var codeShowEl = document.getElementById('fcEditorCodeShow');
  var catEl = document.getElementById('fcEditorCat');
  if (searchEl) searchEl.value = hit.field_name || hit.field_code;
  if (codeEl) codeEl.value = hit.field_code;
  if (codeShowEl) codeShowEl.value = hit.field_code;
  if (catEl) catEl.value = hit.field_category || '';
  var dd = document.getElementById('fcFieldDropdown');
  if (dd) dd.style.display = 'none';
};
var _clsStyleMap = {
  A: 'background:rgba(0,230,118,0.16);color:var(--color-legacy-00e676)',
  B: 'background:rgba(255,214,0,0.16);color:var(--color-legacy-ffd600)',
  C: 'background:rgba(213,0,0,0.18);color:var(--danger,var(--color-legacy-ef5350))'
};

// ABC 段控点击：仅重渲染矩阵（用缓存，不重新拉取）
window._setClsFilter = function(cls) {
  _clsFilter = cls || '';
  _renderClsMatrix();
};

async function _loadFieldClassificationMatrix() {
  var el = document.getElementById('fieldClassificationMatrix');
  if (!el) return;
  try {
    var visit = window._pageVisit;
    var fields = await window.api.field.listAll();
    if (el !== document.getElementById('fieldClassificationMatrix') || visit !== window._pageVisit ||
        (visit && !_isPageVisit(visit))) return;
    if (!fields || !fields.length) {
      el.innerHTML = gwEmpty({ icon: 'info', title: t('暂无字段分级数据'), desc: t('请先在工艺图谱中为节点绑定测点，字段信息将自动写入字典') });
      return;
    }
    window._clsFieldsCache = fields;
    _renderClsMatrix();
  } catch (e) {
    el.innerHTML = gwEmpty({ icon: 'alert', title: t('加载失败'), desc: String(e) });
  }
}

function _renderClsMatrix() {
  var el = document.getElementById('fieldClassificationMatrix');
  if (!el) return;
  var fields = window._clsFieldsCache || [];
  try {
    // 按分级分组
    var groups = { A: [], B: [], C: [], unset: [] };
    fields.forEach(function(f) {
      var cls = (f.classification || '').toUpperCase();
      if (cls === 'A' || cls === 'B' || cls === 'C') groups[cls].push(f);
      else groups.unset.push(f);
    });

    // ABC 段控页签（全部 / A / B / C，带计数）
    var segHtml = renderSegBar([
      { k: '',  label: t('全部'),       n: fields.length },
      { k: 'A', label: t('A 类 · 可逆'), n: groups.A.length },
      { k: 'B', label: t('B 类 · 不可逆'), n: groups.B.length },
      { k: 'C', label: t('C 类 · 强制屏蔽'), n: groups.C.length }
    ], _clsFilter, 'classification', _clsStyleMap);

    var clsConfig = {
      A: { color: 'var(--color-legacy-00e676)', bg: 'rgba(0,230,118,0.1)', label: t('A 类 · 可逆脱敏'), desc: '可还原原始值（经过 Capability 验证）' },
      B: { color: 'var(--color-legacy-ffd600)', bg: 'rgba(255,214,0,0.1)',  label: t('B 类 · 不可逆脱敏'), desc: '保留脱敏代号，不还原原始值' },
      C: { color: 'var(--color-legacy-d50000)', bg: 'rgba(213,0,0,0.1)',   label: t('C 类 · 强制屏蔽'), desc: '不外发，C 类字段强制不参与模型分析' },
    };

    // 段控页签条渲染到固定槽（不随表格滚动）
    var segEl = document.getElementById('fieldClassificationSeg');
    if (segEl) segEl.innerHTML = segHtml;

    var html = '';
    ['A', 'B', 'C'].filter(function(cls){ return !_clsFilter || _clsFilter === cls; }).forEach(function(cls) {
      var list = groups[cls];
      var cfg = clsConfig[cls];
      // 不用 overflow:hidden（会让分组卡变成滚动上下文、破坏内部 sticky）；分组头 position:sticky 吸顶，
      // 背景用「不透明卡底 + 类色叠加」避免半透明 tint 让滚动行透出。
      html += '<div style="margin-bottom:16px;border:1px solid var(--border);border-radius:8px">' +
        '<div style="padding:8px 14px;background-color:var(--bg-card);background-image:linear-gradient(' + cfg.bg + ',' + cfg.bg + ');border-bottom:1px solid var(--border);border-radius:8px 8px 0 0;' +
          'position:sticky;top:0;z-index:4;' +
          'display:flex;align-items:center;gap:10px">' +
          '<span class="field-cls-badge cls-' + cls + '">' + cls + '</span>' +
          '<strong style="color:' + cfg.color + '">' + escapeHtml(cfg.label) + '</strong>' +
          '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t(cfg.desc) + '</span>' +
          '<span style="margin-left:auto;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + list.length + t(' 个字段') + '</span>' +
        '</div>';
      if (list.length === 0) {
        html += '<div style="padding:12px 14px;font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('暂无 ') + cls + t(' 类字段') + '</div>';
      } else {
        html += '<table class="data-table" style="margin:0;border-radius:0"><thead class="sticky-head">' +
          '<tr><th>' + t('字段编码') + '</th><th>' + t('字段名') + '</th><th>' + t('分类') + '</th><th>' + t('可外发') + '</th><th>' + t('可还原') + '</th><th>' + t('状态') + '</th><th>' + t('操作') + '</th></tr>' +
          '</thead><tbody>';
        list.forEach(function(f) {
          var isEnabled = (f.enabled == null) || f.enabled === 1;
          var extAllowed = f.external_send_allowed ? '✓' : '✗';
          var extColor = f.external_send_allowed ? 'var(--success)' : 'var(--danger)';
          var restoreOk = f.restore_whitelist ? '✓' : '—';
          var restoreColor = f.restore_whitelist ? 'var(--success)' : 'var(--text-muted)';
          var isEconomicSecret = f.is_economic_secret === 1 || f.is_economic_secret === true;
          var economicBadge = isEconomicSecret
            ? '<span class="tag tag-danger" style="display:inline-flex;align-items:center;gap:4px;font-size:calc(10px * var(--font-scale))">' + icon('lock', { size: 11 }) + t('经济机密·永不出境') + '</span>'
            : '';
          var editBtn = '<button class="btn btn-outline btn-sm" ' + gwAction('audit.showFieldClassificationEditor', f.field_code) + ' ' +
            'style="font-size:calc(10px * var(--font-scale));padding:2px 8px">' + t('编辑') + '</button>';
          // 启用/禁用切换（与脱敏规则一致）：禁用后该分级在脱敏管道中视为未配置、回退默认策略
          var toggleBtn = '<button class="btn btn-' + (isEnabled ? 'outline' : 'primary') + ' btn-sm" ' +
            gwAction('audit.toggleFieldClassificationEnabled', f.field_code, isEnabled ? 1 : 0, f.external_send_allowed ? 1 : 0, isEconomicSecret ? 1 : 0) + ' ' +
            'style="font-size:calc(10px * var(--font-scale));padding:2px 8px">' + (isEnabled ? t('禁用') : t('启用')) + '</button>';
          var delBtn = '<button class="btn btn-danger btn-sm" ' + gwAction('audit.deleteFieldClassificationRow', f.field_code) + ' ' +
            'style="font-size:calc(10px * var(--font-scale));padding:2px 8px">' + t('删除') + '</button>';
          var actionBtn = '<div style="display:flex;gap:6px;flex-wrap:wrap">' + editBtn + toggleBtn + delBtn + '</div>';
          var rowStyle = isEnabled ? '' : ' style="opacity:0.5"';
          var disabledTag = isEnabled ? '' : '<span style="margin-left:6px;font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('（已禁用）') + '</span>';
          html += '<tr data-cmd-field="' + escapeHtml(f.field_code) + '"' + rowStyle + '>' +
            '<td style="font-family:var(--font-mono);font-size:calc(12px * var(--font-scale))">' + escapeHtml(f.field_code) + disabledTag + '</td>' +
            '<td><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' + escapeHtml(f.field_name || f.field_code) + economicBadge + '</div></td>' +
            '<td>' + escapeHtml(t(fieldCategoryLabels[f.field_category]) || f.field_category || '—') + '</td>' +
            '<td style="color:' + extColor + ';font-weight:600">' + extAllowed + '</td>' +
            '<td style="color:' + restoreColor + '">' + restoreOk + '</td>' +
            '<td><span class="tag ' + (isEnabled ? 'tag-success' : 'tag-draft') + '">' + (isEnabled ? t('启用') : t('禁用')) + '</span></td>' +
            '<td>' + actionBtn + '</td>' +
          '</tr>';
        });
        html += '</tbody></table>';
      }
      html += '</div>';
    });

    if (!_clsFilter && groups.unset.length) {
      html += '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);padding:8px 0">' +
        groups.unset.length + t(' 个字段尚未设置分级（默认 B 类处理）') +
      '</div>';
    }
    el.innerHTML = html;
    var visit = window._pageVisit;
    if (visit && visit.fieldCode && _isPageVisit(visit)) {
      var code = visit.fieldCode;
      delete visit.fieldCode;
      var target = Array.prototype.find.call(el.querySelectorAll('tr[data-cmd-field]'), function(row) {
        return row.dataset.cmdField === code;
      });
      if (target) {
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'center' });
      } else { showToast(t('无匹配字段'), 'info'); }
    }
  } catch (e) {
    el.innerHTML = gwEmpty({ icon: 'alert', title: t('渲染失败'), desc: String(e) });
  }
}

// ── #29 字段分级矩阵可编辑：新增 / 编辑 ──────────────────────────────────────
// fieldCode 传入则为「编辑」（field_code 锁定不可改），不传为「新增」。
window.showFieldClassificationEditor = async function(fieldCode) {
  var isEdit = !!fieldCode;
  var existing = null;
  if (isEdit) {
    try { existing = await window.api.field.getByCode(fieldCode); } catch (e) { existing = null; }
  }
  // 拉字段字典：新增态供「按字段名搜索」下拉（选中自动带出编码+类目，避免手敲孤儿编码/类目）；
  // 编辑态也拉，用于按已锁定编码反查类目只读展示。
  _fcDictCache = [];
  try {
    var dictRes = await window.api.dict.listFields();
    _fcDictCache = (dictRes && dictRes.data) ? dictRes.data : (Array.isArray(dictRes) ? dictRes : []);
  } catch (e) { _fcDictCache = []; }
  var curCls = (existing && existing.classification) ? String(existing.classification).toUpperCase() : 'B';
  var _fcDictHit = fieldCode ? (_fcDictCache.filter(function(f) { return f.field_code === fieldCode; })[0] || null) : null;
  var curCat = (_fcDictHit && _fcDictHit.field_category) ? _fcDictHit.field_category
    : ((existing && existing.field_category) ? existing.field_category : '');
  var curName = (_fcDictHit && _fcDictHit.field_name) ? _fcDictHit.field_name
    : ((existing && existing.field_name) ? existing.field_name : '');
  var curNotes = (existing && existing.notes) ? existing.notes : '';
  var clsOpt = function(v, label) {
    return '<option value="' + v + '"' + (curCls === v ? ' selected' : '') + '>' + label + '</option>';
  };
  // 新增态：按字段名搜索的下拉（输入即过滤、自带滚动），选中自动带出编码+类目；编辑态编码锁定。
  var pickerHtml = isEdit
    ? '<input class="form-input" id="fcFieldSearch" value="' + escapeHtml(curName || fieldCode || '') + '" readonly style="background:var(--bg-secondary)">'
    : '<div style="position:relative">' +
        '<input class="form-input" id="fcFieldSearch" autocomplete="off" placeholder="' + t('输入字段名或编码检索…') + '">' +
        '<div id="fcFieldDropdown" class="fc-field-dropdown" style="display:none"></div>' +
      '</div>';
  var body =
    '<div style="display:flex;flex-direction:column;gap:12px">' +
      '<div><label style="display:block;margin-bottom:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + (isEdit ? t('字段') : t('字段（按名称搜索，自动带出编码与类目）')) + '</label>' +
        pickerHtml +
        '<input type="hidden" id="fcEditorCode" value="' + escapeHtml(fieldCode || '') + '"></div>' +
      '<div><label style="display:block;margin-bottom:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('字段编码（自动带出，只读）') + '</label>' +
        '<input class="form-input" id="fcEditorCodeShow" value="' + escapeHtml(fieldCode || '') + '" readonly style="background:var(--bg-secondary);font-family:var(--font-mono)" placeholder="' + t('选中字段后自动带出') + '"></div>' +
      '<div><label style="display:block;margin-bottom:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('字段类目（取自字段字典，只读）') + '</label>' +
        '<input class="form-input" id="fcEditorCat" value="' + escapeHtml(curCat) + '" readonly style="background:var(--bg-secondary)" placeholder="' + t('选中字段后自动带出') + '"></div>' +
      '<div><label style="display:block;margin-bottom:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('分级') + '</label>' +
        '<select class="form-select" id="fcEditorCls">' +
          clsOpt('A', t('A 类 · 可逆脱敏（可还原，可外发）')) +
          clsOpt('B', t('B 类 · 不可逆脱敏（保留代号，可外发）')) +
          clsOpt('C', t('C 类 · 强制屏蔽（绝不外发）')) +
        '</select></div>' +
      '<div><label style="display:block;margin-bottom:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('备注（可选）') + '</label>' +
        '<input class="form-input" id="fcEditorNotes" value="' + escapeHtml(curNotes) + '"></div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6">' + t('可外发 / 可还原由分级自动推导：A=可还原+可外发，B=不可还原+可外发，C=不可外发。') + '</div>' +
    '</div>';
  var footer =
    '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('audit.saveFieldClassification') + '>' + t('保存') + '</button>';
  showModal(isEdit ? t('编辑字段分级') : t('新增字段分级'), body, footer);
  // 新增态字段搜索框需要 input/focus/blur 三个事件（gwAction 每元素只支持单一 data-action 绑定），
  // 故此处走普通 addEventListener（showModal 同步插入 DOM，此刻元素已在文档中），行为与原内联三处理器一致。
  if (!isEdit) {
    var fcSearchEl = document.getElementById('fcFieldSearch');
    if (fcSearchEl) {
      fcSearchEl.addEventListener('input', function() { _fcFilterDict(this.value); });
      fcSearchEl.addEventListener('focus', function() { _fcFilterDict(this.value); });
      fcSearchEl.addEventListener('blur', function() { _fcHideDictLater(); });
    }
  }
};

window._saveFieldClassification = async function() {
  var code = (document.getElementById('fcEditorCode').value || '').trim();
  var cat = (document.getElementById('fcEditorCat').value || '').trim();
  var cls = document.getElementById('fcEditorCls').value;
  var notes = (document.getElementById('fcEditorNotes').value || '').trim();
  if (!code) { showToast(t('字段编码不能为空'), 'error'); return; }
  try {
    var res = await window.api.field.setClassification({ field_code: code, field_category: cat, classification: cls, notes: notes });
    if (res && res.ok === false) { showToast(gwApiErr(res, t('保存失败')), 'error'); return; }
    closeModal();
    showToast(t('已保存字段分级'), 'success');
    _loadFieldClassificationMatrix();
  } catch (e) {
    showToast(t('保存失败：') + String(e), 'error');
  }
};

window.markEconomicFieldsConfidential = function() {
  showConfirmModal(
    t('将把字段经济系数和价格账套绑定字段批量标为 C 类，并强制保持启用。价格、成本、毛利等经济值将进入本地 P0 屏蔽与金丝雀兜底。确定执行吗？'),
    async function() {
      try {
        var res = await window.api.field.markEconomicConfidential();
        if (res && res.ok === false) { showToast(gwApiErr(res, t('经济字段定级失败')), 'error'); return; }
        var d = (res && res.data) || {};
        showToast(t('经济字段已标记：') + (d.count || 0) + t(' 个字段'), 'success', 6000);
        _loadFieldClassificationMatrix();
      } catch (e) {
        showToast(t('经济字段定级失败：') + String(e), 'error');
      }
    },
    true
  );
};

window.deleteFieldClassificationRow = function(fieldCode) {
  showConfirmModal(t('确定删除字段「') + fieldCode + t('」的分级配置？删除后该字段将按默认 B 类处理。'), async function() {
    try {
      var res = await window.api.field.deleteClassification(fieldCode);
      if (res && res.ok === false) { showToast(gwApiErr(res, t('删除失败')), 'error'); return; }
      showToast(t('已删除'), 'success');
      _loadFieldClassificationMatrix();
    } catch (e) {
      showToast(t('删除失败：') + String(e), 'error');
    }
  }, true);
};

// 字段分级启用/禁用切换（与脱敏规则一致）。禁用后该分级在脱敏管道中视为"未配置"、回退默认策略。
// 安全闸：禁用一条「不可外发」（external_send_allowed=0，即 C 类强制屏蔽）的分级，会使该字段
// 失去强制屏蔽、按默认策略放开外发——故对这种情况强制二次确认警告。
window.toggleFieldClassificationEnabled = function(fieldCode, currentEnabled, externalSendAllowed, isEconomicSecret) {
  var newEnabled = currentEnabled ? 0 : 1;
  var doToggle = async function() {
    try {
      var res = await window.api.field.toggleClassificationEnabled(fieldCode, !!newEnabled);
      if (res && res.ok === false) { showToast(gwApiErr(res, t('切换失败')), 'error'); return; }
      showToast(newEnabled ? t('分级已启用') : t('分级已禁用'), 'success');
      _loadFieldClassificationMatrix();
    } catch (e) {
      showToast(t('切换失败：') + String(e), 'error');
    }
  };
  if (!newEnabled && isEconomicSecret) {
    showModal(
      t('经济机密字段不可禁用'),
      '<div style="padding:12px 14px;border:1px solid var(--color-status-critical);border-radius:8px;color:var(--color-status-critical);line-height:1.7">' +
        icon('lock', { size: 14 }) + ' ' +
        t('该字段参与经济核算或价格账套绑定，必须保持 C 类启用状态。禁用会绕过 P0 强制屏蔽，系统已阻断此操作。') +
      '</div>',
      '<button class="btn btn-primary" ' + gwAction('audit.closeModal') + '>' + t('我知道了') + '</button>'
    );
    return;
  }
  // 仅在「禁用一条强制屏蔽（不可外发）字段」时弹安全警告
  if (!newEnabled && externalSendAllowed === 0) {
    showConfirmModal(
      t('字段「') + fieldCode + t('」当前为强制屏蔽（不可外发）。禁用其分级后，该字段将不再被强制屏蔽，可能按默认脱敏策略外发给大模型。确定要禁用吗？'),
      doToggle, true
    );
  } else {
    doToggle();
  }
};

// ── 「填表批量导入」工具：导出模板 / 选 CSV 批量导入分级 + 物理极值 ──────────────
window.exportFieldSafetyTemplate = async function() {
  try {
    var res = await window.api.field.exportSafetyTemplate();
    if (res && res.ok === false) { showToast(gwApiErr(res, t('导出失败')), 'error'); return; }
    var d = (res && res.data) || {};
    if (d.canceled) return;
    showToast(t('已导出模板（共 ') + (d.rowCount || 0) + t(' 个字段）：') + (d.filePath || ''), 'success', 6000);
  } catch (e) {
    showToast(t('导出失败：') + String(e), 'error');
  }
};

window.importFieldSafetyCsv = async function() {
  try {
    var res = await window.api.field.importSafetyCsv();
    if (res && res.ok === false) {
      // 校验失败：用 Modal 展示逐行错误清单（多行可读），不写入任何数据
      var body = '<div style="white-space:pre-wrap;font-size:calc(12px * var(--font-scale));line-height:1.7;color:var(--text-secondary);max-height:50vh;overflow:auto">' +
        escapeHtml(gwApiErr(res, t('导入失败'))) + '</div>';
      showModal(t('批量导入未通过校验'), body, '<button class="btn btn-primary" ' + gwAction('audit.closeModal') + '>' + t('我知道了') + '</button>');
      return;
    }
    var d = (res && res.data) || {};
    if (d.canceled) return;
    showToast(t('批量导入成功：写入 ') + (d.classifications || 0) + t(' 条分级、') + (d.limits || 0) + t(' 条物理极值'), 'success', 6000);
    _loadFieldClassificationMatrix();
  } catch (e) {
    showToast(t('导入失败：') + String(e), 'error');
  }
};

// ── 🪄 智能推断分级：按 field_category（主）+ standard_field_type（辅）推断 A/B/C ───────
// 规则对齐内置针状焦包既有约定：工艺操作参数→A（可逆还原），原料/中间产物→B（保留代号可外发），
// 产品→默认 B（核心机密规格需人工改 C），配方/批号/催化剂/KPI 类标准类型→C（商业机密强制屏蔽）。
// 关键：这是「建议 → 专家复核 → 选中应用」，绝不静默覆盖既有分级。
window._inferClassification = function(category, stdType) {
  var cat = String(category || '').toLowerCase();
  var st = String(stdType || '').toLowerCase();
  var SECRET_TYPES = ['formula', 'batch_no', 'catalyst_amount', 'solvent_volume', 'conversion_rate', 'selectivity', 'yield_rate'];
  if (SECRET_TYPES.indexOf(st) !== -1) return { cls: 'C', reason: t('配方/批号/催化剂/KPI 类——商业机密，建议强制屏蔽（C）') };
  if (cat === 'process') return { cls: 'A', reason: t('工艺操作参数——专家据此调节，建议可逆脱敏可还原（A）') };
  if (cat === 'raw_material' || cat === 'intermediate') return { cls: 'B', reason: t('原料检验/中间产物——常规指标，建议不可逆脱敏保留代号（B）') };
  if (cat === 'product') return { cls: 'B', reason: t('产品质量指标——默认常规可外发（B）；若属核心出厂机密规格请改为 C') };
  return { cls: 'B', reason: t('未识别类目——按系统默认 B 类处理，请人工确认') };
};

window.suggestFieldClassifications = async function() {
  try {
    var dictRes = await window.api.dict.listFields();
    var fields = (dictRes && dictRes.data) ? dictRes.data : (Array.isArray(dictRes) ? dictRes : []);
    var existing = {};
    try {
      var cur = await window.api.field.listAll();
      (Array.isArray(cur) ? cur : []).forEach(function(c) { if (c && c.field_code) existing[c.field_code] = String(c.classification || '').toUpperCase(); });
    } catch (e) { /* 离线则视为全未分级 */ }
    if (!fields.length) { showToast(t('字段字典为空，请先在工艺图谱/字典创建字段'), 'error'); return; }

    // 拉工艺列表，建 code→name 映射（失败则退化为显示 process_code）
    var processNameMap = {};
    try {
      var prRes = await window.api.graph.listProcesses();
      var prList = (prRes && prRes.data) ? prRes.data : (Array.isArray(prRes) ? prRes : []);
      prList.forEach(function(p) { if (p && p.process_code) processNameMap[p.process_code] = p.process_name || p.process_code; });
    } catch (e) { /* 退化：显示 process_code 原值 */ }

    var clsBadge = function(c) {
      var color = c === 'A' ? 'var(--color-legacy-22c55e)' : (c === 'C' ? 'var(--color-legacy-ef4444)' : 'var(--color-legacy-eab308)');
      return '<span style="display:inline-block;min-width:18px;text-align:center;padding:1px 6px;border-radius:4px;background:' + color + '22;color:' + color + ';font-weight:600;font-size:calc(11px * var(--font-scale))">' + c + '</span>';
    };
    var rowsHtml = '';
    var suggestList = [];
    fields.forEach(function(f, idx) {
      var code = f.field_code;
      var name = f.field_name || '';
      var cat = f.field_category || '';
      var st = f.standard_field_type || '';
      var sug = window._inferClassification(cat, st);
      var curCls = existing[code] || '';
      // 默认勾选：未分级，或建议与现状不同（让专家注意差异）
      var changed = !curCls || curCls !== sug.cls;
      suggestList.push({ field_code: code, field_category: cat || 'process', classification: sug.cls });
      var pcCode = f.process_code || '';
      var pcDisplay = pcCode ? (processNameMap[pcCode] || pcCode) : '—';
      rowsHtml +=
        '<tr>' +
          '<td style="text-align:center"><input type="checkbox" class="sfcChk" data-i="' + idx + '"' + (changed ? ' checked' : '') + '></td>' +
          '<td>' + escapeHtml(name || '—') + '</td>' +
          '<td style="font-family:var(--font-mono,monospace);font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(code) + '</td>' +
          '<td style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(pcDisplay) + '</td>' +
          '<td>' + escapeHtml(t(fieldCategoryLabels[cat]) || cat || '—') + '</td>' +
          '<td>' + escapeHtml(_auditStdTypeLabel(st)) + '</td>' +
          '<td style="text-align:center">' + (curCls ? clsBadge(curCls) : '<span style="color:var(--text-muted)">' + t('未分级') + '</span>') + '</td>' +
          '<td style="text-align:center">' + clsBadge(sug.cls) + (changed && curCls ? ' <span style="color:var(--color-legacy-eab308);font-size:calc(10px * var(--font-scale))">' + t('变更') + '</span>' : '') + '</td>' +
          '<td style="color:var(--text-secondary);font-size:calc(11px * var(--font-scale));white-space:normal;word-break:break-word">' + escapeHtml(sug.reason) + '</td>' +
        '</tr>';
    });
    window._sfcSuggestList = suggestList;

    var body =
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.6;margin-bottom:10px">' +
        t('系统按「字段类目为主、标准类型为辅」推断分级，默认勾选「未分级」与「建议变更」的字段。请复核后点「应用选中」。A=可逆脱敏可还原，B=不可逆脱敏保留代号，C=强制屏蔽不外发。') +
      '</div>' +
      '<div style="margin-bottom:8px;display:flex;gap:8px">' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('audit.sfcToggleAll', true) + '>' + t('全选') + '</button>' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('audit.sfcToggleAll', false) + '>' + t('全不选') + '</button>' +
      '</div>' +
      '<div style="max-height:62vh;overflow:auto;border:1px solid var(--border);border-radius:8px">' +
        '<table class="data-table sfc-infer-table" style="width:100%;font-size:calc(12px * var(--font-scale))"><thead><tr>' +
          '<th style="width:34px;position:sticky;top:0;z-index:1;background:var(--bg-secondary)"></th>' +
          '<th style="position:sticky;top:0;z-index:1;background:var(--bg-secondary)">' + t('字段名') + '</th>' +
          '<th style="position:sticky;top:0;z-index:1;background:var(--bg-secondary)">' + t('字段编码') + '</th>' +
          '<th style="position:sticky;top:0;z-index:1;background:var(--bg-secondary)">' + t('所属工艺') + '</th>' +
          '<th style="position:sticky;top:0;z-index:1;background:var(--bg-secondary)">' + t('类目') + '</th>' +
          '<th style="position:sticky;top:0;z-index:1;background:var(--bg-secondary)">' + t('标准类型') + '</th>' +
          '<th style="text-align:center;position:sticky;top:0;z-index:1;background:var(--bg-secondary)">' + t('现状') + '</th>' +
          '<th style="text-align:center;position:sticky;top:0;z-index:1;background:var(--bg-secondary)">' + t('建议') + '</th>' +
          '<th style="position:sticky;top:0;z-index:1;background:var(--bg-secondary)">' + t('依据') + '</th>' +
        '</tr></thead><tbody>' + rowsHtml + '</tbody></table>' +
      '</div>';
    var footer =
      '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('audit.applyInferredClassifications') + '>' + t('应用选中') + '</button>';
    showModal(t('智能推断字段分级（共 ') + fields.length + t(' 个字段）'), body, footer, true);
    // 加宽：覆盖 modal-lg 默认宽度，给 9 列表格足够空间
    setTimeout(function() {
      var dlg = document.getElementById('globalModal');
      if (dlg) {
        var inner = dlg.querySelector('.modal');
        if (inner) { inner.style.width = 'min(1100px, 92vw)'; inner.style.maxWidth = 'none'; }
      }
    }, 0);
  } catch (e) {
    showToast(t('推断失败：') + String(e), 'error');
  }
};

window._sfcToggleAll = function(on) {
  document.querySelectorAll('.sfcChk').forEach(function(cb) { cb.checked = !!on; });
};

window._applyInferredClassifications = async function() {
  var list = window._sfcSuggestList || [];
  var picked = [];
  document.querySelectorAll('.sfcChk').forEach(function(cb) {
    if (cb.checked) { var i = parseInt(cb.getAttribute('data-i'), 10); if (list[i]) picked.push(list[i]); }
  });
  if (!picked.length) { showToast(t('未选中任何字段'), 'error'); return; }
  try {
    var res = await window.api.field.batchSet(picked);
    if (res && res.ok === false) { showToast(gwApiErr(res, t('应用失败')), 'error'); return; }
    closeModal();
    showToast(t('已应用 ') + picked.length + t(' 个字段的分级建议'), 'success', 5000);
    _loadFieldClassificationMatrix();
  } catch (e) {
    showToast(t('应用失败：') + String(e), 'error');
  }
};

// 问题3：脱敏规则分页
var _desenPage = 1;
var _desenPageSize = 30;

// ── P 级派生 + 样式（模块作用域，段控页签与表格共用）──────────────────────
function getPLevel(r) {
  if (!r.allow_external_send || r.strategy_type === 'mask' || r.strategy_type === 'delete') return 'P0';
  if (r.strategy_type === 'statistical_perturbation') return 'P1';
  if (r.strategy_type === 'range_clipping' || r.strategy_type === 'range') return 'P2';
  if (r.strategy_type === 'no_change') return 'P3';
  return 'P1';
}
var pStyle = {
  P0: 'background:rgba(220,38,38,0.12);color:var(--danger,var(--color-legacy-ef5350))',
  P1: 'background:rgba(139,92,246,0.12);color:var(--color-text-regular,var(--color-legacy-b39ddb))',
  P2: 'background:rgba(59,130,246,0.12);color:var(--color-status-info,var(--color-legacy-4fc3f7))',
  P3: 'background:rgba(16,185,129,0.12);color:var(--success,var(--color-legacy-66bb6a))'
};
var _desenFilterPLevel = ''; // 段控页签当前选中的 P 级（''=全部）

// ── 共享「段控页签条」组件（脱敏规则按 P 级 / 分级矩阵按 ABC 类共用）─────────
// defs: [{k, label, n}]；activeKey 当前选中；action 仅允许固定动作枚举；styleMap[k] 选中态强调样式
function renderSegBar(defs, activeKey, action, styleMap) {
  var safeAction = action === 'classification' || action === 'desens-level' ? action : '';
  return '<div class="audit-seg-bar" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:12px">' +
    defs.map(function(d) {
      var active = (activeKey || '') === d.k;
      var base = 'display:inline-flex;align-items:center;gap:6px;padding:4px 12px;border-radius:6px;cursor:pointer;' +
        'font-size:calc(12px * var(--font-scale));font-weight:600;border:1px solid var(--border);transition:all .15s';
      var accent = (styleMap && styleMap[d.k]) || 'background:rgba(79,195,247,0.14);color:var(--color-status-info,var(--color-legacy-4fc3f7))';
      var style = active
        ? base + ';' + accent + ';border-color:transparent'
        : base + ';background:var(--bg-secondary);color:var(--text-secondary)';
      return '<button type="button" class="audit-seg-btn" data-audit-seg-action="' + escapeHtml(safeAction) +
        '" data-audit-seg-key="' + escapeHtml(d.k) + '" style="' + style + '">' +
        '<span>' + escapeHtml(d.label) + '</span>' +
        '<span style="font-size:calc(10px * var(--font-scale));opacity:0.78;font-weight:700">' + d.n + '</span>' +
      '</button>';
    }).join('') +
  '</div>';
}

// R3/F1：段控条统一走固定事件委托。动作来自白名单，不再把函数名拼进 handler 源码。
document.addEventListener('click', function(event) {
  var target = event.target;
  if (!target || typeof target.closest !== 'function') return;
  var button = target.closest('.audit-seg-btn[data-audit-seg-action]');
  if (!button) return;
  var action = button.dataset.auditSegAction || '';
  var key = button.dataset.auditSegKey || '';
  if (action === 'classification') window._setClsFilter(key);
  else if (action === 'desens-level') window._setDesenPLevel(key);
});

// 脱敏规则 P 级段控（计数来自全量规则缓存）
function renderDesenPLevelTabs(rules) {
  var counts = { P0: 0, P1: 0, P2: 0, P3: 0 };
  (rules || []).forEach(function(r) { var p = getPLevel(r); if (counts[p] != null) counts[p]++; });
  var defs = [
    { k: '',   label: t('全部'),    n: (rules || []).length },
    { k: 'P0', label: t('P0 屏蔽'), n: counts.P0 },
    { k: 'P1', label: t('P1 扰动'), n: counts.P1 },
    { k: 'P2', label: t('P2 裁剪'), n: counts.P2 },
    { k: 'P3', label: t('P3 直传'), n: counts.P3 }
  ];
  return '<div id="desenPLevelTabs">' + renderSegBar(defs, _desenFilterPLevel, 'desens-level', pStyle) + '</div>';
}

// P 级段控点击：仅刷新段控条 + 表格（保留搜索/下拉过滤态），不触发整页重渲染
window._setDesenPLevel = function(p) {
  _desenFilterPLevel = p || '';
  _desenPage = 1;
  var rules = window._desenRulesCache || [];
  var bar = document.getElementById('desenPLevelTabs');
  if (bar) bar.innerHTML = renderSegBar([
    { k: '',   label: t('全部'),    n: rules.length },
    { k: 'P0', label: t('P0 屏蔽'), n: rules.filter(function(r){return getPLevel(r)==='P0';}).length },
    { k: 'P1', label: t('P1 扰动'), n: rules.filter(function(r){return getPLevel(r)==='P1';}).length },
    { k: 'P2', label: t('P2 裁剪'), n: rules.filter(function(r){return getPLevel(r)==='P2';}).length },
    { k: 'P3', label: t('P3 直传'), n: rules.filter(function(r){return getPLevel(r)==='P3';}).length }
  ], _desenFilterPLevel, 'desens-level', pStyle);
  window._renderDesenRulesTable(false);
};

// ── 脱敏规则表格（支持过滤 + 分页） ─────────────────────────────
function renderDesenRulesTable(rules) {
  var filterText = (_desenFilterText || '').toLowerCase();
  var filterCat  = _desenFilterCategory || '';
  var filterMode = _desenFilterMode || '';
  var filterP    = _desenFilterPLevel || '';
  var filtered = (rules || []).filter(function(r) {
    var matchCat  = !filterCat  || r.target_field_category === filterCat;
    var matchText = !filterText ||
      (r.target_field_code || '').toLowerCase().includes(filterText) ||
      (r.alias_field_name  || '').toLowerCase().includes(filterText) ||
      (r.match_standard_type || '').toLowerCase().includes(filterText);
    var matchMode = !filterMode || (r.match_mode || 'field_exact') === filterMode;
    var matchP    = !filterP || getPLevel(r) === filterP;
    return matchCat && matchText && matchMode && matchP;
  });

  if (filtered.length === 0) {
    return gwEmpty({ icon: 'shield', title: filterText || filterCat || filterMode ? t('没有匹配的规则') : t('暂无脱敏规则') });
  }

  var modeStyle = {
    field_exact:      'background:rgba(16,185,129,0.12);color:var(--success,var(--color-legacy-66bb6a))',
    standard_type:    'background:rgba(59,130,246,0.12);color:var(--color-status-info,var(--color-legacy-4fc3f7))',
    sensitivity:      'background:rgba(139,92,246,0.12);color:var(--color-text-regular,var(--color-legacy-b39ddb))',
    category_default: 'background:rgba(245,158,11,0.12);color:var(--warning,var(--color-legacy-ffd54f))',
    system_default:   'background:rgba(255,255,255,0.06);color:var(--text-muted,var(--color-legacy-9e9e9e))'
  };
  function getMatchTarget(r) {
    var mode = r.match_mode || 'field_exact';
    if (mode === 'system_default') return '<span style="font-style:italic;color:var(--text-muted)">[' + t('全局兜底') + ']</span>';
    if (mode === 'standard_type') return '<span style="color:var(--color-legacy-4fc3f7);font-size:calc(11px * var(--font-scale));font-family:var(--font-mono)">' + escapeHtml(r.match_standard_type || '—') + '</span>';
    if (mode === 'sensitivity') return '<span style="color:var(--color-legacy-b39ddb);font-size:calc(11px * var(--font-scale))">' + escapeHtml(r.match_sensitivity_level || '—') + '</span>';
    if (mode === 'category_default') return '<span style="color:var(--color-legacy-ffd54f);font-size:calc(11px * var(--font-scale))">[' + escapeHtml(t(fieldCategoryLabels[r.target_field_category]) || r.target_field_category || '—') + ']</span>';
    return '<span style="font-size:calc(11px * var(--font-scale))">' + (r.target_field_code ? fieldLabel(r.target_field_code) : '—') + '</span>';
  }

  // 分页计算
  var totalRuleCount = filtered.length;
  var totalRulePages = Math.max(1, Math.ceil(totalRuleCount / _desenPageSize));
  if (_desenPage > totalRulePages) _desenPage = 1;
  var pageStart = (_desenPage - 1) * _desenPageSize;
  var paged = filtered.slice(pageStart, pageStart + _desenPageSize);

  var html = '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;position:sticky;top:0;z-index:5;background:var(--bg-card);padding:2px 0">' +
    '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('共 ') + totalRuleCount + t(' 条规则') + (totalRuleCount < rules.length ? t('（已过滤，原 ') + rules.length + t(' 条）') : '') + t(' &nbsp;|&nbsp; P0=屏蔽 · P1=扰动 · P2=裁剪 · P3=直传') + '</span>' +
    (totalRulePages > 1 ? '<div style="display:flex;gap:6px;align-items:center">' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('第 ') + _desenPage + ' / ' + totalRulePages + t(' 页') + '</span>' +
      '<button class="btn btn-outline btn-xs" ' + (_desenPage <= 1 ? 'disabled' : gwAction('audit.desenPagePrev')) + '>' + t('上一页') + '</button>' +
      '<button class="btn btn-outline btn-xs" ' + (_desenPage >= totalRulePages ? 'disabled' : gwAction('audit.desenPageNext')) + '>' + t('下一页') + '</button>' +
    '</div>' : '') +
  '</div>' +
    '<table class="data-table" style="font-size:calc(12px * var(--font-scale))"><thead class="sticky-head"><tr>' +
      '<th>' + t('匹配目标') + '</th><th>' + t('匹配模式') + '</th><th>' + t('别名') + '</th><th>' + t('分类') + '</th><th>' + t('策略') + '</th><th>' + t('P级') + '</th><th>' + t('允许外发') + '</th><th>' + t('状态') + '</th><th>' + t('操作') + '</th>' +
    '</tr></thead><tbody>';

  paged.forEach(function(r) {
    var p = getPLevel(r);
    var mode = r.match_mode || 'field_exact';
    var desenDisabled = (r.enabled === 0 || r.enabled === false);
    html += '<tr' + (desenDisabled ? ' style="opacity:0.5"' : '') + '>' +
      '<td>' + getMatchTarget(r) + '</td>' +
      '<td><span style="padding:1px 6px;border-radius:4px;font-size:calc(10px * var(--font-scale));font-weight:600;' + (modeStyle[mode] || '') + '">' + t(matchModeLabels[mode] || mode) + '</span></td>' +
      '<td>' + escapeHtml(r.alias_field_name || '—') + '</td>' +
      '<td>' + escapeHtml(t(fieldCategoryLabels[r.target_field_category]) || r.target_field_category || '—') + '</td>' +
      '<td>' + escapeHtml(t(strategyTypeLabels[r.strategy_type]) || r.strategy_type) + '</td>' +
      '<td><span style="padding:1px 7px;border-radius:4px;font-size:calc(11px * var(--font-scale));font-weight:700;' + pStyle[p] + '">' + p + '</span></td>' +
      '<td style="text-align:center">' + (r.allow_external_send ? '<span style="color:var(--success)">✓</span>' : '<span style="color:var(--danger)">✗</span>') + '</td>' +
      '<td><span class="tag ' + (desenDisabled ? 'tag-draft' : 'tag-success') + '">' + (desenDisabled ? t('禁用') : t('启用')) + '</span></td>' +
      '<td style="white-space:nowrap">' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('audit.toggleDesenRuleEnabled', r.id, r.enabled ? 1 : 0) + '>' + (desenDisabled ? t('启用') : t('禁用')) + '</button> ' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('audit.showEditDesenRuleModal', r.id) + '>' + t('编辑') + '</button> ' +
        '<button class="btn btn-danger btn-xs" ' + gwAction('audit.deleteDesenRule', r.id, String(r.rule_code || r.target_field_code || ('#'+r.id))) + '>' + t('删除') + '</button>' +
      '</td>' +
    '</tr>';
  });
  html += '</tbody></table>';
  return html;
}

// F4：脱敏规则启用/禁用直接切换
window.toggleDesenRuleEnabled = async function(ruleId, currentEnabled) {
  var newEnabled = currentEnabled ? 0 : 1;
  try {
    await window.api.audit.updateDesensitizationRule(ruleId, { enabled: !!newEnabled });
    // 更新缓存并重新渲染表格（不触发全页 re-render，保持过滤状态）
    var cache = window._desenRulesCache || [];
    cache.forEach(function(r) { if (r.id === ruleId) r.enabled = newEnabled; });
    window._renderDesenRulesTable(false);
    showToast(newEnabled ? t('规则已启用') : t('规则已禁用'), 'success');
  } catch (e) { showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// 问题#14①：删除脱敏规则（需 Capability Token 二次确认）
window.deleteDesenRule = async function(ruleId, ruleLabel) {
  showConfirmModal(t('确定删除脱敏规则「') + ruleLabel + t('」？\n\n删除后该字段将回退到分类默认/全局兜底脱敏策略，且不可恢复。'), async function() {
    var token = await requestCapabilityToken('audit:deleteDesensitizationRule', t('删除脱敏规则会影响数据外发的脱敏处理，请二次验证'));
    if (!token) return;
    try {
      var res = await window.api.audit.deleteDesensitizationRule(ruleId, token);
      if (res && res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
      var cache = (window._desenRulesCache || []).filter(function(r) { return r.id !== ruleId; });
      window._desenRulesCache = cache;
      window._renderDesenRulesTable(false);
      showToast(t('已删除脱敏规则：') + ruleLabel, 'success');
    } catch (e) { showToast(t('删除失败：') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

// 过滤触发（由 oninput/onchange 调用，不重新加载数据；过滤时重置到第1页）
window._renderDesenRulesTable = function(resetPage) {
  if (resetPage !== false) _desenPage = 1; // 过滤/搜索重置到第1页
  var wrapper = document.getElementById('desenRulesTableWrapper');
  if (wrapper) wrapper.innerHTML = renderDesenRulesTable(window._desenRulesCache || []);
};

window._desenRulesCache = [];
var _desenFilterMode = '';

// ── 外发调用审计日志 ──────────────────────────────────────────
function renderExternalAuditList(data, PAGE_SIZE) {
  if (!data) return _auditLogReadFailure();
  var list = data.audits;
  var total = data.total;
  if (list.length === 0) {
    return gwEmpty({ icon: 'list', title: t('暂无外发调用记录') });
  }
  var html = '<div style="flex:1;min-height:0;overflow:auto">' +
    '<table class="data-table" style="font-size:calc(12px * var(--font-scale))"><thead class="sticky-head"><tr>' +
    '<th>' + t('时间') + '</th><th style="text-align:left">' + t('任务编号') + '</th><th>' + t('接入端') + '</th><th>' + t('状态') + '</th><th class="col-num">' + t('耗时') + '</th><th>HTTP</th><th>' + t('操作') + '</th>' +
  '</tr></thead><tbody>';
  list.forEach(function(a) {
    var statusTag = a.call_status === 'success' ? '<span class="tag tag-success">' + t('成功') + '</span>' :
      a.call_status === 'failed'  ? '<span class="tag tag-failed">' + t('失败') + '</span>' :
      a.call_status === 'timeout' ? '<span class="tag tag-calling">' + t('超时') + '</span>' :
      '<span class="tag tag-draft">' + escapeHtml(a.call_status || '') + '</span>';
    html += '<tr>' +
      '<td style="font-size:calc(11px * var(--font-scale));white-space:nowrap">' + formatUtcDate(a.created_at) + '</td>' +
      '<td class="mono" style="text-align:left">' + escapeHtml(a.task_code || (a.task_id ? '#' + a.task_id : '-')) + '</td>' +
      '<td style="font-size:calc(11px * var(--font-scale));max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(a.endpoint_name || '-') + '</td>' +
      '<td>' + statusTag + '</td>' +
      '<td class="mono-num">' + (a.duration_ms ? a.duration_ms + ' ms' : '-') + '</td>' +
      '<td class="mono">' + (a.http_status || '-') + '</td>' +
      '<td><button class="btn btn-outline btn-xs" ' + gwAction('audit.showExternalAuditDetail', a.id) + '>' + t('详情') + '</button></td>' +
    '</tr>';
  });
  html += '</tbody></table></div>' +
    '<div style="flex-shrink:0">' + _renderPagination(auditLogPage, total, PAGE_SIZE, 'auditLogPage') + '</div>';
  return html;
}

// ── 操作日志（虚拟滚动版，支持大数据量不卡顿）──────────────────────────────
var _opLogVirtualData = [];
var _opLogFilters = { action: '', operator: '', start: '', end: '' };

function _opLogQuery() {
  var filters = _opLogFilters;
  var from = filters.start ? new Date(filters.start + 'T00:00:00') : null;
  var to = filters.end ? new Date(filters.end + 'T00:00:00') : null;
  if (to) to.setDate(to.getDate() + 1);
  return {
    action_code: filters.action || undefined, operator_name: filters.operator || undefined,
    from: from ? from.toISOString() : undefined, to: to ? to.toISOString() : undefined,
  };
}

function _opLogFilterBar() {
  var fields = _opLogFilters;
  return '<div class="audit-pagination" style="flex-wrap:wrap;gap:8px">' +
    '<label>' + t('操作') + ' <select id="opLogAction" class="form-select"><option value="">' + t('全部') + '</option>' +
    Object.keys(auditActionLabels).sort().map(function(code) {
      return '<option value="' + escapeHtml(code) + '"' + (fields.action === code ? ' selected' : '') + '>' +
        escapeHtml(t(auditActionLabels[code])) + '</option>';
    }).join('') + '</select></label>' +
    '<label>' + t('操作人') + ' <input id="opLogOperator" class="form-input" maxlength="200" value="' + escapeHtml(fields.operator) + '"></label>' +
    '<label>' + t('开始日期') + ' <input id="opLogStart" class="form-input" type="date" value="' + escapeHtml(fields.start) + '"></label>' +
    '<label>' + t('结束日期') + ' <input id="opLogEnd" class="form-input" type="date" value="' + escapeHtml(fields.end) + '"></label>' +
    '<button class="btn btn-outline btn-sm" ' + gwAction('audit.applyOpLogFilters') + '>' + t('筛选') + '</button>' +
    '<button class="btn btn-outline btn-sm" ' + gwAction('audit.exportOpLogCsv') + '>' + t('导出 CSV') + '</button></div>';
}

function _readOpLogFilters() {
  var filters = {
    action: document.getElementById('opLogAction').value,
    operator: document.getElementById('opLogOperator').value.trim(),
    start: document.getElementById('opLogStart').value,
    end: document.getElementById('opLogEnd').value,
  };
  if (filters.start && filters.end && filters.start > filters.end) {
    showToast(t('开始日期不能晚于结束日期'), 'error');
    return false;
  }
  _opLogFilters = filters;
  return true;
}

function applyOpLogFilters() {
  if (!_readOpLogFilters()) return;
  auditOpLogPage = 1;
  renderAuditCenter();
}

async function exportOpLogCsv() {
  if (!_readOpLogFilters()) return;
  var query = _opLogQuery();
  var now = new Date().toISOString();
  if (!query.to || query.to > now) query.to = now;
  if (query.from && query.from >= query.to) { showToast(t('暂无操作日志'), 'info'); return; }
  try {
    var headers = ['时间','操作','目标类型','目标ID','操作人','详情'].map(function(label) { return t(label); });
    var lines = [headers];
    var pageSize = 500, offset = 0, total = 0;
    do {
      var result = await window.api.audit.listAuditLogs(Object.assign({}, query, { limit: pageSize, offset: offset }));
      if (!result || !Array.isArray(result.logs)) throw result;
      total = result.total;
      if (!result.logs.length) break;
      offset += result.logs.length;
      for (var row of result.logs) {
        lines.push([row.created_at, t(auditActionLabels[row.action_code] || row.action_code),
          t(_auditTargetTypeLabels[row.action_target_type] || row.action_target_type),
          row.action_target_uuid || row.action_target_id, row.operator_name, _humanizeAuditDetail(row.detail_json)]);
      }
    } while (offset < total);
    if (lines.length === 1) { showToast(t('暂无操作日志'), 'info'); return; }
    var content = lines.map(function(line) {
      return line.map(function(value) {
        var cell = String(value == null ? '' : value);
        if (/^\s*[=+\-@]/.test(cell) || /^[\t\r\n]/.test(cell)) cell = "'" + cell;
        return '"' + cell.replace(/"/g, '""') + '"';
      }).join(',');
    }).join('\r\n');
    var url = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }));
    try {
      var link = document.createElement('a');
      link.href = url;
      link.download = 'operation-audit.csv';
      link.click();
    } finally {
      setTimeout(function() { URL.revokeObjectURL(url); }, 0);
    }
  } catch (e) { showToast(gwApiErr(e, t('导出失败')), 'error'); }
}

// #15③ 详情人话化：把审计 detail_json 摊平成「键：值」串（常见键译中文、布尔→是/否），
// 替代原先直显裸 JSON（如 {"param_code":"alk_acid_strength","enabled":true}）。完整原文仍在 title 悬浮。
var _AUDIT_DETAIL_KEY_LABELS = {
  op: '操作', reason: '原因', policy: '路由模式', param_code: '参数代码', enabled: '启用',
  node_id: '节点', cycle_type: '周期类型', cycle_no: '周期号', doc_type: '文档类型',
  doc_uuid: '文档ID', ruleId: '规则ID', rule_code: '规则代码', id: 'ID', expId: '经验ID',
  health_baseline_at: '基准时刻', sections: '范围', cleared: '已清', count: '数量',
  senderId: '来源ID', taskId: '任务', field_code: '字段', fieldCode: '字段', path: '路径',
  name: '名称', format: '格式', detail: '详情', pack_id: '行业包', template_id: '模板',
};
function _humanizeAuditDetailFlatten(obj, out) {
  Object.keys(obj).forEach(function(k) {
    var v = obj[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      _humanizeAuditDetailFlatten(v, out);   // 进入嵌套对象，丢弃包装键（如 patch）
      return;
    }
    if (Array.isArray(v)) v = v.join(',');
    else if (typeof v === 'boolean') v = v ? t('是') : t('否');
    var kl = _AUDIT_DETAIL_KEY_LABELS[k] ? t(_AUDIT_DETAIL_KEY_LABELS[k]) : k;
    out.push(kl + '：' + v);
  });
}
function _humanizeAuditDetail(detailJson) {
  if (!detailJson) return '—';
  var d;
  try { d = JSON.parse(detailJson); } catch (e) { return detailJson; }
  if (d == null || typeof d !== 'object') return String(d);
  var out = [];
  _humanizeAuditDetailFlatten(d, out);
  return out.length ? out.join('　') : '—';
}

function renderOpLogList(data, PAGE_SIZE) {
  _opLogVirtualData = [];
  var filters = _opLogFilterBar();
  if (!data) return filters + _auditLogReadFailure();
  var list = data.logs;
  var total = data.total;
  if (list.length === 0) {
    return filters + gwEmpty({ icon: 'list', title: t('暂无操作日志') });
  }
  // 保存数据供虚拟列表使用（DOM 插入后由 _initOpLogVirtualList() 读取）
  _opLogVirtualData = list;
  // 返回：固定表头 + 虚拟滚动容器 + 分页
  return filters + '<table class="data-table" style="font-size:calc(12px * var(--font-scale));width:100%;table-layout:fixed;flex:none"><thead><tr>' +
    '<th style="width:130px">' + t('时间') + '</th><th style="width:140px">' + t('操作') + '</th>' +
    '<th style="width:100px">' + t('目标类型') + '</th><th style="width:60px">' + t('目标ID') + '</th>' +
    '<th style="width:80px">' + t('操作人') + '</th><th>' + t('详情') + '</th>' +
  '</tr></thead></table>' +
  '<div id="opLogVirtualContainer" style="flex:1;min-height:200px;overflow-y:auto;position:relative"></div>' +
  '<div style="flex-shrink:0">' + _renderPagination(auditOpLogPage, total, PAGE_SIZE, 'auditOpLogPage') + '</div>';
}

/**
 * DOM 就绪后初始化操作日志虚拟列表。
 * 由 renderAuditCenter() 在 el.innerHTML 赋值后调用。
 */
function _initOpLogVirtualList() {
  var container = document.getElementById('opLogVirtualContainer');
  if (!container || !_opLogVirtualData.length) return;
  createVirtualList({
    container: container,
    itemHeight: 38,
    data: _opLogVirtualData,
    renderRow: function(a) {
      var tagClass = auditActionTagClass[a.action_code] || 'tag-draft';
      var label    = t(auditActionLabels[a.action_code] || a.action_code);
      var detail   = _humanizeAuditDetail(a.detail_json);
      return '<table style="width:100%;table-layout:fixed;font-size:calc(12px * var(--font-scale));border-collapse:collapse">' +
        '<tr style="height:38px;border-bottom:1px solid rgba(255,255,255,0.06)">' +
          '<td style="width:130px;font-size:calc(11px * var(--font-scale));white-space:nowrap;padding:0 8px">' + formatUtcDate(a.created_at) + '</td>' +
          '<td style="width:140px;padding:0 8px;overflow:hidden"><span class="tag ' + escapeHtml(tagClass) + '" style="font-size:calc(10px * var(--font-scale));display:inline-block;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:middle" title="' + escapeHtml(label) + '">' + escapeHtml(label) + '</span></td>' +
          '<td style="width:120px;font-size:calc(11px * var(--font-scale));padding:0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="' + escapeHtml(a.action_target_type || '') + '">' + escapeHtml(window.t((_auditTargetTypeLabels[a.action_target_type] || a.action_target_type) || '')) + '</td>' +
          '<td style="width:60px;padding:0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escapeHtml(String(a.action_target_id || '-')) + '</td>' +
          '<td style="width:80px;padding:0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="' + escapeHtml(a.operator_name || '-') + '">' + escapeHtml(a.operator_name || '-') + '</td>' +
          '<td style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0 8px" title="' + escapeHtml(a.detail_json||'') + '">' + escapeHtml(detail) + '</td>' +
        '</tr></table>';
    }
  });
}

function _renderPagination(page, total, pageSize, pageVar) {
  var totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (totalPages <= 1) return '<div class="audit-pagination"><span class="audit-page-info">' + t('共 ') + total + t(' 条') + '</span></div>';
  return '<div class="audit-pagination">' +
    '<span class="audit-page-info">' + t('第 ') + page + ' / ' + totalPages + t(' 页，共 ') + total + t(' 条') + '</span>' +
    (page > 1 ? '<button class="btn btn-outline btn-sm" ' + gwAction('audit.setPage', pageVar, page - 1) + '>' + t('上一页') + '</button>' : '') +
    (page < totalPages ? '<button class="btn btn-outline btn-sm" ' + gwAction('audit.setPage', pageVar, page + 1) + '>' + t('下一页') + '</button>' : '') +
  '</div>';
}

window.auditSetPage = function(pageVar, page) {
  // 仅允许本页两个固定分页状态，避免任意全局赋值目标。
  if (!Number.isInteger(page) || ['auditLogPage', 'auditOpLogPage'].indexOf(pageVar) === -1) return;
  window[pageVar] = page;
  renderAuditCenter();
};

// ── 外发调用详情 ──
window.showExternalAuditDetail = async function(auditId) {
  try {
    var a = await window.api.audit.getExternalCallAuditDetail(auditId);
    if (!a) { showToast(t('记录不存在'), 'error'); return; }
    var body = '<div class="detail-grid" style="margin-bottom:12px">' +
      '<div class="detail-item"><div class="label">' + t('状态') + '</div><div class="value">' + escapeHtml(a.call_status || '') + '</div></div>' +
      '<div class="detail-item"><div class="label">HTTP</div><div class="value">' + (a.http_status || '-') + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('耗时') + '</div><div class="value">' + (a.duration_ms ? a.duration_ms + ' ms' : '-') + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('时间') + '</div><div class="value">' + formatUtcDate(a.created_at) + '</div></div>' +
    '</div>' +
    (a.error_message ? '<div style="padding:8px 12px;background:rgba(220,38,38,0.08);border-left:3px solid var(--danger);border-radius:4px;font-size:calc(12px * var(--font-scale));margin-bottom:10px">' + escapeHtml(gwApiErr({ ok: false, errorMsg: a.error_message }, t('未知错误'))) + '</div>' : '') +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:4px">' + t('请求预览') + '</div>' +
    '<pre style="background:var(--bg-tertiary);padding:8px;border-radius:4px;font-size:calc(11px * var(--font-scale));overflow:auto;max-height:120px">' + escapeHtml(a.request_payload_preview || t('(无)')) + '</pre>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin:8px 0 4px">' + t('响应预览') + '</div>' +
    '<pre style="background:var(--bg-tertiary);padding:8px;border-radius:4px;font-size:calc(11px * var(--font-scale));overflow:auto;max-height:120px">' + escapeHtml(a.response_payload_preview || t('(无)')) + '</pre>';
    showModal(t('外发调用详情 #') + auditId, body, '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('关闭') + '</button>');
  } catch(e) { showToast(t('加载失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// H2：审计日志哈希链完整性校验
window.auditVerifyChain = async function() {
  try {
    var btn = document.querySelector('[data-action="audit.verifyChain"]');
    if (btn) { btn.disabled = true; btn.textContent = t('校验中…'); }
    var r = await window.api.audit.verifyChain();
    if (btn) { btn.disabled = false; btn.innerHTML = icon('link', { size: 14 }) + ' ' + t('完整性校验'); }
    if (!r || !r.ok) { showToast(t('IPC 错误'), 'error'); return; }
    var result = r.data !== undefined ? r.data : r;
    var ok = result.ok;
    var body = '<div class="detail-grid" style="margin-bottom:12px">' +
      '<div class="detail-item"><div class="label">' + t('状态') + '</div><div class="value" style="display:inline-flex;align-items:center;gap:4px;color:' + (ok ? 'var(--success)' : 'var(--danger)') + '">' + (ok ? icon('check', { size: 13, color: 'var(--success)' }) + t('完整，未检测到篡改') : icon('alert', { size: 13, color: 'var(--danger)' }) + t('发现链断裂')) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('已校验') + '</div><div class="value">' + escapeHtml(result.verified) + ' / ' + result.total + t(' 条') + '</div></div>' +
      (!ok && result.first_broken_id ? '<div class="detail-item"><div class="label">' + t('首个异常记录') + '</div><div class="value" style="color:var(--danger)">ID #' + escapeHtml(result.first_broken_id) + '</div></div>' : '') +
    '</div>' +
    (ok
      ? '<div style="padding:8px 12px;background:rgba(34,197,94,0.08);border-left:3px solid var(--success);border-radius:4px;font-size:calc(12px * var(--font-scale))">' + t('全部 ') + result.total + t(' 条审计记录哈希链完整，无篡改迹象。') + '</div>'
      : '<div style="padding:8px 12px;background:rgba(220,38,38,0.08);border-left:3px solid var(--danger);border-radius:4px;font-size:calc(12px * var(--font-scale))">' +
        escapeHtml(result.broken_detail || t('审计链完整性校验失败')) + '</div>');
    showModal(t('审计日志完整性校验'), body, '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('关闭') + '</button>');
  } catch(e) {
    var btn2 = document.querySelector('[data-action="audit.verifyChain"]');
    if (btn2) { btn2.disabled = false; btn2.innerHTML = icon('link', { size: 14 }) + ' ' + t('完整性校验'); }
    showToast(t('校验失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// ── k-匿名性 ──
window.checkKAnonymity = async function() {
  var sel = document.getElementById('privacyTaskId');
  var taskId = sel ? parseInt(sel.value, 10) : 0;
  if (!taskId) { showToast(t('请先选择任务'), 'error'); return; }
  await ensureFieldMeta();
  var resultEl = document.getElementById('kAnonymityResult');
  resultEl.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  try {
    var res = await window.api.audit.computeKAnonymity(taskId);
    if (res.total_fields === 0) {
      resultEl.innerHTML = gwEmpty({ icon: 'shield', title: t('该任务暂无脱敏映射记录'), desc: t('请先执行脱敏分析流程') });
      return;
    }
    if (res.available === false) {
      resultEl.innerHTML = gwEmpty({ icon: 'shield', title: t('当前样本不足以评估重识别风险') });
      return;
    }
    var k = res.k;
    var kColor = k >= 5 ? 'var(--success)' : (k >= 2 ? 'var(--warning)' : 'var(--danger)');
    var kLabel = k >= 5 ? t('达标（高隐私）') : (k >= 2 ? t('可接受（中等隐私）') : t('风险（低隐私）'));
    var html = '<div class="detail-grid" style="margin-bottom:16px">' +
      '<div class="detail-item"><div class="label">' + t('同值记录数（k 值）') + '</div><div class="value" style="font-size:calc(24px * var(--font-scale));font-weight:700;color:' + kColor + '">' + k + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('隐私等级') + '</div><div class="value"><span style="font-weight:600;color:' + kColor + '">' + kLabel + '</span></div></div>' +
      '<div class="detail-item"><div class="label">' + t('总字段数') + '</div><div class="value">' + escapeHtml(res.total_fields) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('唯一可识别字段') + '</div><div class="value" style="color:' + (res.vulnerable_fields.length > 0 ? 'var(--danger)' : 'var(--success)') + '">' + res.vulnerable_fields.length + t(' 个') + '</div></div>' +
    '</div>';
    if (res.vulnerable_fields.length > 0) {
      html += '<div style="padding:10px 14px;background:rgba(220,38,38,0.08);border-left:3px solid var(--danger);border-radius:4px;margin-bottom:12px">' +
        '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--danger);margin-bottom:6px;display:flex;align-items:center;gap:4px">' + icon('alert', { size: 13, color: 'var(--danger)' }) + t('以下字段脱敏值唯一，存在隐私风险（k=1）：') + '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + res.vulnerable_fields.map(function(fc) { return fieldText(fc, { unit: false }); }).map(escapeHtml).join('、') + '</div>' +
      '</div>';
    }
    html += '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);padding:8px 0">' +
      t('重识别风险说明：数据集中每条记录至少有 k-1 条其他记录具有相同的可间接定位身份的字段组合值。同值记录数越多，识别难度越高。建议同值记录≥5 条。') + '</div>';
    resultEl.innerHTML = html;
  } catch (e) {
    resultEl.innerHTML = gwEmpty({ icon: 'alert', title: t('计算失败'), desc: e.message || '' });
  }
};

// ── G7: 组合重识别风险 ────────────────────────────────────────────
window.checkReidentRisk = async function() {
  var sel = document.getElementById('privacyTaskId');
  var taskId = sel ? parseInt(sel.value, 10) : 0;
  if (!taskId) { showToast(t('请先选择任务'), 'error'); return; }
  var el = document.getElementById('reidentRiskResult');
  el.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  try {
    var res = await window.api.audit.computeReidentificationRisk(taskId);
    if (res && res.available === false) {
      el.innerHTML = gwEmpty({ icon: 'info', title: t('当前样本不足以评估重识别风险'), desc: res.explanation || '' });
      return;
    }
    var riskColor = res.risk_level === 'low' ? 'var(--success)' : (res.risk_level === 'medium' ? 'var(--warning)' : 'var(--danger)');
    var riskLabel = res.risk_level === 'low' ? t('低风险') : (res.risk_level === 'medium' ? t('中风险') : t('高风险'));
    el.innerHTML =
      '<div style="padding:12px 0;border-top:1px solid var(--border);margin-top:8px">' +
        '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;margin-bottom:10px;color:var(--text-secondary)">' + t('组合重识别风险评估') + '</div>' +
        '<div class="detail-grid" style="margin-bottom:10px">' +
          '<div class="detail-item"><div class="label">' + t('风险等级') + '</div>' +
            '<div class="value"><span style="font-weight:700;color:' + riskColor + '">' + riskLabel + '</span></div></div>' +
          '<div class="detail-item"><div class="label">' + t('风险评分') + '</div>' +
            '<div class="value" style="font-size:calc(20px * var(--font-scale));font-weight:700;color:' + riskColor + '">' + (res.risk_score * 100).toFixed(1) + '%</div></div>' +
          '<div class="detail-item"><div class="label">' + t('外发字段数（可间接定位身份的字段组合）') + '</div>' +
            '<div class="value">' + escapeHtml(res.quasi_id_count) + t(' 个') + '</div></div>' +
          '<div class="detail-item"><div class="label">' + t('同值记录数估算（重识别风险）') + '</div>' +
            '<div class="value" style="color:' + (res.k_anonymity_estimate >= 5 ? 'var(--success)' : 'var(--danger)') + '">' +
            'k ≈ ' + res.k_anonymity_estimate.toFixed(1) + (res.k_anonymity_estimate >= 5 ? t('（达标）') : t('（不达标，目标≥5）')) + '</div></div>' +
        '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);padding:6px 10px;background:rgba(0,0,0,0.15);border-radius:4px">' +
          escapeHtml(res.explanation) +
        '</div>' +
      '</div>';
  } catch (e) {
    var el2 = document.getElementById('reidentRiskResult');
    if (el2) el2.innerHTML = '<div style="color:var(--danger);font-size:calc(12px * var(--font-scale));padding:6px">' + t('计算失败: ') + escapeHtml(e.message || '') + '</div>';
  }
};

// ── G6: DP 预算面板 ────────────────────────────────────────────
async function _loadDpBudgetPanel() {
  var el = document.getElementById('dpBudgetPanel');
  if (!el) return;
  try {
    var res = await window.api.audit.getDpBudget();
    var pct = res.limit > 0 ? Math.min(100, Math.round(res.used / res.limit * 100)) : 0;
    var barColor = pct >= 90 ? 'var(--danger)' : (pct >= 70 ? 'var(--warning)' : 'var(--success)');
    el.innerHTML =
      '<div class="detail-grid" style="margin-bottom:12px">' +
        '<div class="detail-item"><div class="label">' + t('今日已调用') + '</div>' +
          '<div class="value" style="font-size:calc(22px * var(--font-scale));font-weight:700;color:' + barColor + '">' + res.used + '</div></div>' +
        '<div class="detail-item"><div class="label">' + t('每日上限') + '</div>' +
          '<div class="value">' + res.limit + t(' 次') + '</div></div>' +
        '<div class="detail-item"><div class="label">' + t('剩余次数') + '</div>' +
          '<div class="value" style="color:' + barColor + '">' + res.remaining + t(' 次') + '</div></div>' +
        '<div class="detail-item"><div class="label">' + t('日期') + '</div>' +
          '<div class="value" style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(res.reset_date) + '</div></div>' +
      '</div>' +
      '<div style="background:var(--card-bg);border-radius:4px;height:8px;overflow:hidden;margin-bottom:6px">' +
        '<div style="width:' + pct + '%;height:100%;background:' + barColor + ';transition:width 0.3s"></div>' +
      '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('使用率 ') + pct + t('%（超出上限后当日外发调用将被阻断，次日零点自动重置）') + '</div>';
    // 回填当前上限到输入框
    var input = document.getElementById('dpBudgetLimitInput');
    if (input) input.value = res.limit;
  } catch (e) {
    el.innerHTML = '<div style="color:var(--danger);font-size:calc(12px * var(--font-scale))">' + t('加载失败: ') + escapeHtml(e.message || '') + '</div>';
  }
}

window.saveDpBudgetLimit = async function() {
  var input = document.getElementById('dpBudgetLimitInput');
  var val = parseInt(input ? input.value : '0', 10);
  if (!val || val < 1 || val > 10000) { showToast(t('上限须为 1-10000 的整数'), 'error'); return; }
  try {
    await window.api.audit.setDpBudgetLimit(val);
    showToast(t('预算上限已保存：') + val + t(' 次/日'), 'success');
    _loadDpBudgetPanel();
  } catch (e) { showToast(t('保存失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.resetDpBudgetToday = function() {
  showConfirmModal(t('确定重置今日 DP 调用计数为 0？'), async function() {
    try {
      await window.api.audit.resetDpBudgetToday();
      showToast(t('今日计数已重置'), 'success');
      _loadDpBudgetPanel();
    } catch (e) { showToast(t('重置失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

// 出境泄漏金丝雀模式切换（从系统设置迁入）
window.saveCanaryMode = async function(mode) {
  if (mode !== 'block' && mode !== 'warn') return;
  if (!currentUserInfo || currentUserInfo.role !== 'admin') { showToast(t('仅管理员可修改外发哨兵模式'), 'error'); return; }
  var result = await window.withCapability(
    'settings.control.admin', t('修改外发哨兵模式需要管理员二次验证'),
    function(token) { return window.api.settingsControl.setCanaryMode(mode, token); }
  );
  if (result === null) return;
  window.clearCapabilityTokenCache('settings.control.admin');
  if (!result || result.ok === false) {
    showToast(t('保存失败：') + gwApiErr(result, t('未知错误')), 'error');
    return;
  }
  if (result.ok) {
    window._canaryMode = mode;
    showToast(t('外发泄漏哨兵模式已保存：') + (mode === 'block' ? t('拦截') : t('仅警告')), 'success');
    renderAuditCenter();
  }
};

// ── 策略模板 ──────────────────────────────────────────────────
function buildTemplateRuleSummary(template, allRules) {
  if (!template.rule_ids || template.rule_ids.length === 0) return null;
  var ruleIdSet = {};
  template.rule_ids.forEach(function(id) { ruleIdSet[id] = true; });
  var matched = allRules.filter(function(r) { return ruleIdSet[r.id]; });
  if (matched.length === 0) return null;
  function getPLevel(r) {
    if (!r.allow_external_send || r.strategy_type === 'mask' || r.strategy_type === 'delete') return 'P0';
    if (r.strategy_type === 'statistical_perturbation') return 'P1';
    if (r.strategy_type === 'range_clipping' || r.strategy_type === 'range') return 'P2';
    if (r.strategy_type === 'no_change') return 'P3';
    return 'P1';
  }
  var pLevelStyle = {
    P0:'background:var(--color-legacy-4e1a1a);color:var(--color-legacy-ef5350)', P1:'background:var(--color-legacy-3a2a5e);color:var(--color-legacy-b39ddb)',
    P2:'background:var(--color-legacy-1a3a5e);color:var(--color-legacy-4fc3f7)', P3:'background:var(--color-legacy-1a3e2a);color:var(--color-legacy-66bb6a)'
  };
  var groups = Object.create(null);
  matched.forEach(function(r) {
    var key = r.target_field_category || 'other';
    (groups[key] || (groups[key] = [])).push(r);
  });
  var html = '<div style="margin-top:8px;border-top:1px solid var(--border);padding-top:8px">';
  Object.keys(groups).forEach(function(cat) {
    var list = groups[cat];
    if (list.length === 0) return;
    html += '<div style="margin-bottom:6px"><span style="font-size:calc(10px * var(--font-scale));font-weight:600;color:var(--text-muted);text-transform:uppercase">' + escapeHtml(t(fieldCategoryLabels[cat] || '其他')) + '（' + list.length + '）</span>' +
      '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">';
    list.forEach(function(r) {
      var p = getPLevel(r);
      // #16②：芯片显示「被保护的真实字段（匹配字段）+ 脱敏级别」，规则编号/外发伪名移入 tooltip。
      // 旧版只显示 alias_field_name（外发伪名），管理者无法据此识别该规则保护的是哪个字段。
      var tip = t('规则编号') + ' ' + (r.rule_code || '-') + (r.alias_field_name ? ' · ' + t('外发伪名') + ' ' + r.alias_field_name : '');
      html += '<span title="' + escapeHtml(tip) + '" style="display:inline-flex;align-items:center;gap:3px;padding:1px 6px;border-radius:4px;font-size:calc(10px * var(--font-scale));background:var(--bg-tertiary)">' +
        escapeHtml(r.target_field_code ? fieldText(r.target_field_code, { unit: false }) :
          r.match_standard_type || r.match_sensitivity_level || r.rule_name || r.rule_code || '-') +
        '<span style="padding:0 4px;border-radius:3px;font-size:calc(9px * var(--font-scale));font-weight:700;' + pLevelStyle[p] + '">' + p + '</span>' +
      '</span>';
    });
    html += '</div></div>';
  });
  html += '<div style="margin-top:6px;font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('P0=屏蔽 · P1=扰动 · P2=区间裁剪 · P3=原值直传') + '</div></div>';
  return html;
}

var _auditAllRules = [];

var _stPage = 1, _stPageSize = 8;

// F6：已知任务类型列表 —— 直接复用任务中心权威 taskTypeLabels（app.js 单一事实来源，
// index.html 中 app.js 先于本文件加载，故此处可安全引用）。不再本地维护副本，
// 从根上杜绝任务类型清单多份漂移（历史 abnormal_analysis/optimization_suggestion 漂移即此因）。
// 历史激活映射若残留旧 task_type，渲染处对未知 key 回退原样显示、不报错。
var _TASK_TYPE_LABELS_FOR_ACT = taskTypeLabels;

function renderStrategyTemplatesList(templates, activeTemplateId, allRules) {
  _auditAllRules = allRules || [];
  if (!templates || templates.length === 0) {
    return gwEmpty({ icon: 'list', title: t('暂无策略模板') });
  }

  // F6：激活映射面板
  var actMap = window._templateActivationMap || {};
  var actHtml = '<div style="margin-bottom:16px;padding:12px 14px;background:var(--bg-secondary);border-radius:8px;border:1px solid var(--border)">' +
    '<div style="font-size:calc(12px * var(--font-scale));font-weight:700;color:var(--text-primary);margin-bottom:10px">' + t('按任务类型激活') + '</div>' +
    '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px">';

  // global 兜底行
  var globalAct = actMap['global'];
  actHtml += _buildActivationSlot('global', t('全局兜底（所有类型）'), globalAct, templates);

  // 各任务类型
  Object.keys(_TASK_TYPE_LABELS_FOR_ACT).forEach(function(tt) {
    var act = actMap[tt];
    actHtml += _buildActivationSlot(tt, t(_TASK_TYPE_LABELS_FOR_ACT[tt]), act, templates);
  });

  actHtml += '</div><div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:8px">' +
    t('优先级：精确匹配任务类型 > 全局兜底 > 无模板（默认 P2 按比例缩放）') +
  '</div></div>';

  var html = actHtml;

  var stTotal = templates.length;
  var stTotalPages = Math.max(1, Math.ceil(stTotal / _stPageSize));
  if (_stPage > stTotalPages) _stPage = 1;
  var stPaged = templates.slice((_stPage - 1) * _stPageSize, _stPage * _stPageSize);
  stPaged.forEach(function(t) {
    var activatedFor = Object.keys(actMap).filter(function(k) { return actMap[k].template_id === t.id; });
    var detailId = 'stDetail_' + t.id;
    html += '<div class="five-part-card" style="margin-bottom:8px;' + (activatedFor.length > 0 ? 'border:1px solid var(--success)' : '') + '">' +
      '<div class="five-part-header" style="padding:8px 12px;display:flex;align-items:center;gap:6px">' +
        '<span style="font-size:calc(12px * var(--font-scale));font-weight:600">' + escapeHtml(window.t(t.template_name)) + '</span>' +
        '<span class="tag tag-ready" style="font-size:calc(9px * var(--font-scale))">' + escapeHtml(window.t(scenarioTypeLabels[t.scenario_type]) || t.scenario_type) + '</span>' +
        (activatedFor.length > 0 ? '<span class="tag tag-success" style="font-size:calc(9px * var(--font-scale))">' + window.t('激活中 ×') + activatedFor.length + '</span>' : '') +
        '<div style="margin-left:auto;display:flex;gap:6px">' +
          '<button class="btn btn-outline btn-sm" style="font-size:calc(11px * var(--font-scale))" ' + gwAction('audit.toggleStrategyTemplateDetail', detailId) + '>' + window.t('详情 ▾') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('audit.showCreateStrategyTemplateModal', t.id) + '>' + window.t('编辑') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('audit.confirmDeleteStrategyTemplate', t.id) + '>' + window.t('删除') + '</button>' +
          '<button class="btn btn-primary btn-sm" style="font-size:calc(11px * var(--font-scale))" ' + gwAction('audit.openActivateTemplateModal', t.id, t.template_name) + '>' + window.t('激活给…') + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="five-part-body" style="padding:8px 12px;font-size:calc(11px * var(--font-scale))">' +
        '<div style="margin-bottom:4px"><span style="color:var(--text-muted)">' + window.t('编码：') + '</span>' + escapeHtml(t.template_code) + '　' +
          '<span style="color:var(--text-muted)">' + window.t('规则数：') + '</span>' + (t.rule_ids && t.rule_ids.length > 0 ? t.rule_ids.length + window.t(' 条') : window.t('无')) + '</div>' +
        (t.description ? '<div style="color:var(--text-secondary);margin-bottom:2px">' + escapeHtml(window.t(t.description)) + '</div>' : '') +
        (activatedFor.length > 0 ? '<div style="font-size:calc(10px * var(--font-scale));color:var(--success);margin-top:4px">' + window.t('已激活：') +
          activatedFor.map(function(k){ return k === 'global' ? window.t('全局兜底') : window.t(_TASK_TYPE_LABELS_FOR_ACT[k] || k); }).join('，') +
        '</div>' : '') +
      '</div>' +
      '<div id="' + detailId + '" style="display:none;padding:0 12px 10px">' +
        (buildTemplateRuleSummary(t, _auditAllRules) || '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);padding:6px 0">' + window.t('无关联规则') + '</div>') +
      '</div>' +
    '</div>';
  });
  if (stTotal > _stPageSize) {
    html += '<div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 0;font-size:calc(12px * var(--font-scale))">' +
      '<span style="color:var(--text-muted)">' + t('第 ') + _stPage + ' / ' + stTotalPages + window.t(' 页，共 ') + stTotal + t(' 套模板') + '</span>' +
      (_stPage > 1 ? '<button class="btn btn-outline btn-xs" ' + gwAction('audit.stPagePrev') + '>' + t('上一页') + '</button>' : '<button class="btn btn-outline btn-xs" disabled>' + t('上一页') + '</button>') +
      (_stPage < stTotalPages ? '<button class="btn btn-outline btn-xs" ' + gwAction('audit.stPageNext') + '>' + t('下一页') + '</button>' : '<button class="btn btn-outline btn-xs" disabled>' + t('下一页') + '</button>') +
      '</div>';
  }
  return html;
}

function _buildActivationSlot(taskType, label, activation, templates) {
  var assigned = activation ? templates.find(function(t){ return t.id === activation.template_id; }) : null;
  return '<div style="display:flex;align-items:center;justify-content:space-between;' +
    'padding:8px 10px;border-radius:6px;border:1px solid var(--border);background:var(--bg-card)">' +
    '<div>' +
      '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + escapeHtml(label) + '</div>' +
      (assigned
        ? '<div style="font-size:calc(10px * var(--font-scale));color:var(--success);margin-top:2px">✓ ' + escapeHtml(window.t(assigned.template_name)) + '</div>'
        : '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + t('未激活') + '</div>') +
    '</div>' +
    '<div style="display:flex;gap:4px">' +
      '<button class="btn btn-outline btn-xs" style="font-size:calc(10px * var(--font-scale))" ' +
        gwAction('audit.openActivateTemplateModal2', taskType, label) + '>' +
        (assigned ? t('更换') : t('激活')) +
      '</button>' +
      (assigned
        ? '<button class="btn btn-xs" style="font-size:calc(10px * var(--font-scale));background:var(--bg-tertiary);border:1px solid var(--border)" ' +
            gwAction('audit.deactivateForTaskType', taskType) + '>×</button>'
        : '') +
    '</div>' +
  '</div>';
}

// F6：旧接口保留（向后兼容，实际写入 global 兜底行）
window.activateStrategyTemplate = async function(templateId) {
  try {
    await window.api.audit.activateTemplateForTaskType('global', templateId, currentOperatorName);
    showToast(t('策略模板已激活（全局兜底）'), 'success');
    renderAuditCenter();
  } catch (e) { showToast(t('激活失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};
window.deactivateStrategyTemplate = async function() {
  try {
    await window.api.audit.deactivateTemplateForTaskType('global', currentOperatorName);
    showToast(t('全局兜底策略已取消'), 'info');
    renderAuditCenter();
  } catch (e) { showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// F6：从激活槽位打开选择模态框（从任务类型槽位点击）
window.openActivateTemplateModal2 = async function(taskType, taskTypeLabel) {
  var templates = [];
  try { templates = await window.api.audit.listStrategyTemplates(); } catch(e) { /* ignore */ }
  if (!templates.length) { showToast(t('暂无策略模板，请先创建'), 'warning'); return; }
  var body = '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);margin-bottom:12px">' +
    t('为 ') + '<strong>' + escapeHtml(taskTypeLabel) + '</strong>' + t(' 选择激活的脱敏策略模板：') + '</div>' +
    '<div style="display:flex;flex-direction:column;gap:6px">' +
    templates.filter(function(t){ return t.enabled; }).map(function(t) {
      return '<label style="display:flex;align-items:center;gap:10px;padding:8px 10px;' +
        'border:1px solid var(--border);border-radius:6px;cursor:pointer;background:var(--bg-card)">' +
        '<input type="radio" name="activTpl" value="' + t.id + '" style="accent-color:var(--primary)"> ' +
        '<div>' +
          '<div style="font-size:calc(12px * var(--font-scale));font-weight:600">' + escapeHtml(window.t(t.template_name)) + '</div>' +
          '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t.template_code) + ' · ' +
            (t.rule_ids && t.rule_ids.length ? t.rule_ids.length + window.t(' 条规则') : window.t('无规则')) + '</div>' +
        '</div>' +
      '</label>';
    }).join('') +
    '</div>';
  showModal(window.t('激活策略模板 — ') + escapeHtml(taskTypeLabel), body,
    '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('audit.doActivateForType', taskType) + '>' + t('确认激活') + '</button>');
};

window._doActivateForType = async function(taskType) {
  var sel = document.querySelector('input[name="activTpl"]:checked');
  if (!sel) { showToast(t('请先选择一个模板'), 'warning'); return; }
  var tplId = parseInt(sel.value, 10);
  try {
    await window.api.audit.activateTemplateForTaskType(taskType, tplId, currentOperatorName);
    closeModal();
    showToast(t('激活成功'), 'success');
    renderAuditCenter();
  } catch(e) { showToast(t('激活失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// F6：从模板卡片按钮打开（允许同时选择多个任务类型）
window.openActivateTemplateModal = async function(templateId, templateName) {
  var body = '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);margin-bottom:12px">' +
    t('为 ') + '<strong>' + escapeHtml(templateName) + '</strong>' + t(' 选择要激活的任务类型（可多选）：') + '</div>' +
    '<div style="display:flex;flex-direction:column;gap:6px">';
  var allTypes = [['global',window.t('全局兜底')]].concat(Object.keys(_TASK_TYPE_LABELS_FOR_ACT).map(function(k){ return [k, t(_TASK_TYPE_LABELS_FOR_ACT[k])]; }));
  allTypes.forEach(function(pair) {
    var tt = pair[0], lbl = pair[1];
    var cur = (window._templateActivationMap || {})[tt];
    body += '<label style="display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border);border-radius:6px;cursor:pointer;background:var(--bg-card)">' +
      '<input type="checkbox" name="activType_' + tt + '" value="' + tt + '" ' + (cur && cur.template_id === templateId ? 'checked' : '') + ' style="accent-color:var(--primary)"> ' +
      '<div><div style="font-size:calc(12px * var(--font-scale));font-weight:600">' + escapeHtml(lbl) + '</div>' +
        (cur ? '<div style="font-size:calc(10px * var(--font-scale));color:' + (cur.template_id === templateId ? 'var(--success)' : 'var(--text-muted)') + window.t('">当前：') + escapeHtml(window.t(cur.template_name)) + '</div>' : '') +
      '</div>' +
    '</label>';
  });
  body += '</div>';
  showModal(window.t('激活范围 — ') + escapeHtml(templateName), body,
    '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('audit.doActivateMultiTypes', templateId) + '>' + t('确认') + '</button>', true);
};

window._doActivateMultiTypes = async function(templateId) {
  var allTypes = ['global'].concat(Object.keys(_TASK_TYPE_LABELS_FOR_ACT));
  var selected = allTypes.filter(function(tt) {
    var cb = document.querySelector('input[name="activType_' + tt + '"]');
    return cb && cb.checked;
  });
  if (!selected.length) { showToast(t('请至少选择一个任务类型'), 'warning'); return; }
  try {
    for (var i = 0; i < selected.length; i++) {
      await window.api.audit.activateTemplateForTaskType(selected[i], templateId, currentOperatorName);
    }
    closeModal();
    showToast(t('已激活给 ') + selected.length + t(' 个任务类型'), 'success');
    renderAuditCenter();
  } catch(e) { showToast(t('激活失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.deactivateForTaskType = function(taskType) {
  var lbl = taskType === 'global' ? '全局兜底' : (_TASK_TYPE_LABELS_FOR_ACT[taskType] || taskType);
  showConfirmModal(t('确定停用「') + lbl + t('」的模板激活？'), async function() {
    try {
      await window.api.audit.deactivateTemplateForTaskType(taskType, currentOperatorName);
      showToast(t('已停用'), 'info');
      renderAuditCenter();
    } catch(e) { showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};
window.toggleStrategyTemplateDetail = function(detailId) {
  var el = document.getElementById(detailId);
  if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
};

// ── 新建/编辑规则 Modal ──
window._auditDesenModeToggle = function(prefix) {
  var mode = document.getElementById(prefix + 'Mode').value;
  ['FieldExact','StandardType','Sensitivity','Category'].forEach(function(s) {
    var el = document.getElementById(prefix + 'Sect' + s);
    if (el) el.style.display = 'none';
  });
  var sectMap = { field_exact:'FieldExact', standard_type:'StandardType', sensitivity:'Sensitivity', category_default:'Category' };
  var show = sectMap[mode];
  if (show) { var el = document.getElementById(prefix + 'Sect' + show); if (el) el.style.display = ''; }
};

window.showEditDesenRuleModal = function(ruleId) {
  var r = window._desenRulesCache.find(function(x) { return x.id === ruleId; });
  if (!r) { showToast(t('找不到规则数据'), 'error'); return; }
  var mode = r.match_mode || 'field_exact';
  var sftOpts = _auditSftOptions.map(function(o){ return '<option value="'+escapeHtml(o.value)+'"'+(r.match_standard_type===o.value?' selected':'')+'>'+escapeHtml(o.label)+'</option>'; }).join('');
  var slOpts  = _auditSlOptions.map(function(o){ return '<option value="'+escapeHtml(o.value)+'"'+(r.match_sensitivity_level===o.value?' selected':'')+'>'+escapeHtml(o.label)+'</option>'; }).join('');
  var catSel  = function(id, selectedVal) {
    return '<select class="form-select" id="'+id+'">' +
      Object.keys(fieldCategoryLabels).map(function(k){ return '<option value="'+k+'"'+(selectedVal===k?' selected':'')+'>'+t(fieldCategoryLabels[k])+'</option>'; }).join('') +
    '</select>';
  };
  var body =
    '<div class="form-group"><label class="form-label">' + t('匹配模式') + '</label><select class="form-select" id="edMode" ' + gwAction.on('change', 'audit.desenModeToggle', 'ed') + '>' +
      Object.keys(matchModeLabels).map(function(k){ return '<option value="'+k+'"'+(mode===k?' selected':'')+'>'+t(matchModeLabels[k])+'</option>'; }).join('') +
    '</select></div>' +
    '<div id="edSectFieldExact"' + (mode!=='field_exact'?' style="display:none"':'') + '>' +
      '<div class="form-group"><label class="form-label">' + t('字段编码') + '</label><input class="form-input" id="edFieldCode" value="' + escapeHtml(r.target_field_code||'') + '"></div>' +
      '<div class="form-group"><label class="form-label">' + t('字段分类') + '</label>' + catSel('edCategory', r.target_field_category) + '</div>' +
    '</div>' +
    '<div id="edSectStandardType"' + (mode!=='standard_type'?' style="display:none"':'') + '>' +
      '<div class="form-group"><label class="form-label">' + t('标准字段类型') + '</label><select class="form-select" id="edStandardType">' + sftOpts + '</select></div>' +
    '</div>' +
    '<div id="edSectSensitivity"' + (mode!=='sensitivity'?' style="display:none"':'') + '>' +
      '<div class="form-group"><label class="form-label">' + t('敏感度级别') + '</label><select class="form-select" id="edSensitivity">' + slOpts + '</select></div>' +
    '</div>' +
    '<div id="edSectCategory"' + (mode!=='category_default'?' style="display:none"':'') + '>' +
      '<div class="form-group"><label class="form-label">' + t('字段分类') + '</label>' + catSel('edCategoryDefault', r.target_field_category) + '</div>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('策略类型') + '</label><select class="form-select" id="edStrategy" ' + gwAction.on('change', 'audit.desenRefSourceToggle', 'ed') + '>' +
      Object.keys(strategyTypeLabels).map(function(k){ return '<option value="'+k+'"'+(r.strategy_type===k?' selected':'')+'>'+t(strategyTypeLabels[k])+'</option>'; }).join('') +
    '</select></div>' +
    _desenRefSourceGroupHtml('ed', r) +
    '<div class="form-group"><label class="form-label">' + t('别名') + '</label><input class="form-input" id="edAlias" value="' + escapeHtml(r.alias_field_name||'') + '" placeholder="' + t('外发时使用的字段别名') + '"></div>' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">' + t('允许外发') + '</label><div class="form-check"><input type="checkbox" id="edExtSend"' + (r.allow_external_send?' checked':'') + '><label>' + t('允许') + '</label></div></div>' +
      '<div class="form-group"><label class="form-label">' + t('状态') + '</label><div class="form-check"><input type="checkbox" id="edEnabled"' + (r.enabled?' checked':'') + '><label>' + t('启用') + '</label></div></div>' +
    '</div>';
  showModal(t('编辑脱敏规则'), body,
    '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('audit.saveEditDesenRule', ruleId) + '>' + t('保存') + '</button>');
};
// ── P4-1：无量纲化基准来源选择（策略=dimensionless 时显示）─────────────────────
var _DESEN_REF_SOURCE_OPTS = [
  { value: 'auto',      label: t('自动（设计值 > 极值中点 > 历史P50）') },
  { value: 'design',    label: t('仅图谱节点设计值') },
  { value: 'limit_mid', label: t('仅物理极值区间中点') },
  { value: 'hist_p50',  label: t('仅历史中位数 P50') },
];
function _desenRefSourceGroupHtml(prefix, rule) {
  var current = 'auto';
  try {
    if (rule && rule.strategy_config_json) {
      var cfg = JSON.parse(rule.strategy_config_json);
      if (cfg && cfg.ref_source) current = cfg.ref_source;
    }
  } catch (e) { /* 配置损坏按 auto */ }
  var visible = rule && rule.strategy_type === 'dimensionless';
  return '<div class="form-group" id="' + prefix + 'RefSourceGroup"' + (visible ? '' : ' style="display:none"') + '>' +
    '<label class="form-label">' + t('基准来源') + '</label>' +
    '<select class="form-select" id="' + prefix + 'RefSource">' +
      _DESEN_REF_SOURCE_OPTS.map(function(o){ return '<option value="' + escapeHtml(o.value) + '"' + (current === o.value ? ' selected' : '') + '>' + escapeHtml(o.label) + '</option>'; }).join('') +
    '</select>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:3px">' +
      t('外发值 = 实际值 ÷ 基准值（基准值永不外发）。「仅」模式下该来源缺失时自动降级为统计扰动并在预览中说明。') +
    '</div>' +
  '</div>';
}
window._desenRefSourceToggle = function(prefix) {
  var sel = document.getElementById(prefix + 'Strategy');
  var grp = document.getElementById(prefix + 'RefSourceGroup');
  if (sel && grp) grp.style.display = (sel.value === 'dimensionless') ? '' : 'none';
};
/** 按策略组装 strategy_config_json：dimensionless → {ref_source}；其余保留原配置不动 */
function _desenBuildConfigJson(prefix, strategy, existingJson) {
  if (strategy === 'dimensionless') {
    var el = document.getElementById(prefix + 'RefSource');
    return JSON.stringify({ ref_source: (el && el.value) || 'auto' });
  }
  return existingJson || null;
}

window.saveEditDesenRule = async function(ruleId) {
  var mode = document.getElementById('edMode').value;
  var _edExisting = (window._desenRulesCache || []).find(function(x){ return x.id === ruleId; });
  var data = {
    match_mode: mode,
    strategy_type: document.getElementById('edStrategy').value,
    alias_field_name: document.getElementById('edAlias').value.trim() || null,
    allow_external_send: document.getElementById('edExtSend').checked,
    enabled: document.getElementById('edEnabled').checked
  };
  data.strategy_config_json = _desenBuildConfigJson('ed', data.strategy_type, _edExisting ? _edExisting.strategy_config_json : null);
  if (mode === 'field_exact') {
    var fc = document.getElementById('edFieldCode').value.trim();
    if (!fc) { showToast(t('精确字段模式下字段编码为必填'), 'error'); return; }
    data.target_field_code = fc;
    data.target_field_category = document.getElementById('edCategory').value;
    data.match_standard_type = null; data.match_sensitivity_level = null;
  } else if (mode === 'standard_type') {
    data.match_standard_type = document.getElementById('edStandardType').value;
    data.target_field_code = ''; data.target_field_category = ''; data.match_sensitivity_level = null;
  } else if (mode === 'sensitivity') {
    data.match_sensitivity_level = document.getElementById('edSensitivity').value;
    data.target_field_code = ''; data.target_field_category = ''; data.match_standard_type = null;
  } else if (mode === 'category_default') {
    data.target_field_category = document.getElementById('edCategoryDefault').value;
    data.target_field_code = ''; data.match_standard_type = null; data.match_sensitivity_level = null;
  } else {
    data.target_field_code = ''; data.target_field_category = ''; data.match_standard_type = null; data.match_sensitivity_level = null;
  }
  try { await window.api.audit.updateDesensitizationRule(ruleId, data); closeModal(); showToast(t('脱敏规则保存成功'), 'success'); renderAuditCenter(); }
  catch (e) { showToast(t('保存失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};
window.showCreateDesenRuleModal = function() {
  var sftOpts = _auditSftOptions.map(function(o){ return '<option value="'+escapeHtml(o.value)+'">'+escapeHtml(o.label)+'</option>'; }).join('');
  var slOpts  = _auditSlOptions.map(function(o){ return '<option value="'+escapeHtml(o.value)+'">'+escapeHtml(o.label)+'</option>'; }).join('');
  var catSel  = function(id) {
    return '<select class="form-select" id="'+id+'">' +
      Object.keys(fieldCategoryLabels).map(function(k){ return '<option value="'+k+'">'+t(fieldCategoryLabels[k])+'</option>'; }).join('') +
    '</select>';
  };
  // 问题#14②：规则编码默认自动生成（只读）+ 可选自定义
  var _drAutoCode = window.genSequentialCode('DESEN_', (window._desenRulesCache || []).map(function(r){ return r.rule_code; }));
  var body =
    '<div class="form-group"><label class="form-label">' + t('规则编码 ') + '<span style="color:var(--danger)">*</span></label>' +
      '<div style="display:flex;gap:8px;align-items:center">' +
        '<input class="form-input" id="drCode" value="' + escapeHtml(_drAutoCode) + '" readonly style="flex:1;background:var(--bg-secondary)">' +
        '<label style="display:flex;align-items:center;gap:4px;white-space:nowrap;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);cursor:pointer"><input type="checkbox" ' + gwAction.on('change', 'audit.toggleReadOnlyCustomCode', 'drCode') + '>' + t('自定义') + '</label>' +
      '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:3px">' + t('默认按序自动生成，如需手填请勾选「自定义」') + '</div>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('匹配模式') + '</label><select class="form-select" id="drMode" ' + gwAction.on('change', 'audit.desenModeToggle', 'dr') + '>' +
      Object.keys(matchModeLabels).map(function(k){ return '<option value="'+k+'">'+t(matchModeLabels[k])+'</option>'; }).join('') +
    '</select>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:3px">' + t('精确字段=按编码匹配单个字段；标准类型/敏感度=按属性批量匹配；分类默认=同类未命中时兜底；系统兜底=全局默认规则') + '</div></div>' +
    '<div id="drSectFieldExact">' +
      '<div class="form-group"><label class="form-label">' + t('字段编码 ') + '<span style="color:var(--danger)">*</span></label><input class="form-input" id="drFieldCode" placeholder="' + t('如 temp_setpoint') + '"></div>' +
      '<div class="form-group"><label class="form-label">' + t('字段分类') + '</label>' + catSel('drCategory') + '</div>' +
    '</div>' +
    '<div id="drSectStandardType" style="display:none">' +
      '<div class="form-group"><label class="form-label">' + t('标准字段类型') + '</label><select class="form-select" id="drStandardType">' + sftOpts + '</select></div>' +
    '</div>' +
    '<div id="drSectSensitivity" style="display:none">' +
      '<div class="form-group"><label class="form-label">' + t('敏感度级别') + '</label><select class="form-select" id="drSensitivity">' + slOpts + '</select></div>' +
    '</div>' +
    '<div id="drSectCategory" style="display:none">' +
      '<div class="form-group"><label class="form-label">' + t('字段分类') + '</label>' + catSel('drCategoryDefault') + '</div>' +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('策略类型') + '</label><select class="form-select" id="drStrategy" ' + gwAction.on('change', 'audit.desenRefSourceToggle', 'dr') + '>' +
      Object.keys(strategyTypeLabels).map(function(k){ return '<option value="'+k+'">'+t(strategyTypeLabels[k])+'</option>'; }).join('') +
    '</select></div>' +
    _desenRefSourceGroupHtml('dr', null) +
    '<div class="form-group"><label class="form-label">' + t('别名') + '</label><input class="form-input" id="drAlias" placeholder="' + t('外发时使用的字段别名（可选）') + '"></div>' +
    '<div class="form-group"><label class="form-label">' + t('允许外发') + '</label><div class="form-check"><input type="checkbox" id="drExtSend"><label>' + t('允许') + '</label></div></div>';
  showModal(t('创建脱敏规则'), body, '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('取消') + '</button><button class="btn btn-primary" ' + gwAction('audit.createDesenRule') + '>' + t('创建') + '</button>');
};
window.createDesenRule = async function() {
  var code = document.getElementById('drCode').value.trim();
  var mode = document.getElementById('drMode').value;
  if (!code) { showToast(t('请填写规则编码'), 'error'); return; }
  var data = {
    rule_code: code, match_mode: mode,
    strategy_type: document.getElementById('drStrategy').value,
    alias_field_name: document.getElementById('drAlias').value.trim() || null,
    allow_external_send: document.getElementById('drExtSend').checked, enabled: true
  };
  data.strategy_config_json = _desenBuildConfigJson('dr', data.strategy_type, null);
  if (mode === 'field_exact') {
    var fc = document.getElementById('drFieldCode').value.trim();
    if (!fc) { showToast(t('精确字段模式下字段编码为必填'), 'error'); return; }
    data.target_field_code = fc;
    data.target_field_category = document.getElementById('drCategory').value;
  } else if (mode === 'standard_type') {
    data.match_standard_type = document.getElementById('drStandardType').value;
    data.target_field_code = ''; data.target_field_category = '';
  } else if (mode === 'sensitivity') {
    data.match_sensitivity_level = document.getElementById('drSensitivity').value;
    data.target_field_code = ''; data.target_field_category = '';
  } else if (mode === 'category_default') {
    data.target_field_category = document.getElementById('drCategoryDefault').value;
    data.target_field_code = '';
  } else {
    data.target_field_code = ''; data.target_field_category = '';
  }
  try { await window.api.audit.createDesensitizationRule(data); closeModal(); showToast(t('脱敏规则创建成功'), 'success'); renderAuditCenter(); }
  catch (e) { showToast(t('创建失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};
window.showCreateStrategyTemplateModal = async function(templateId) {
  // 问题#14③：加载已有模板（编码自动生成）+ 已有脱敏规则（关联规则改多选）
  var templates = [], rules = window._desenRulesCache || [];
  try { templates = await window.api.audit.listStrategyTemplates(); } catch (e) {}
  var existing = templateId ? (templates || []).find(function(row) { return row.id === templateId; }) : null;
  if (templateId && !existing) { showToast(t('策略模板已不存在'), 'error'); return; }
  if (!rules.length) { try { rules = await window.api.audit.listDesensitizationRules(); } catch (e) {} }
  var _stAutoCode = existing ? existing.template_code : window.genSequentialCode('TPL_', (templates || []).map(function(t){ return t.template_code; }));
  var selectedRules = new Set(existing ? existing.rule_ids : []);
  var ruleChecklist = (rules && rules.length)
    ? rules.map(function(r){
        var label = (r.rule_code || ('#'+r.id)) + (r.target_field_code ? '（' + r.target_field_code + '）' : '');
        return '<label style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:calc(12px * var(--font-scale));cursor:pointer">' +
          '<input type="checkbox" class="st-rule-cb" value="' + escapeHtml(r.id) + '"' + (selectedRules.has(r.id) ? ' checked' : '') + '>' + escapeHtml(label) + '</label>';
      }).join('')
    : '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('暂无脱敏规则，请先在「脱敏规则」Tab 创建') + '</div>';
  var body = '<div class="form-group"><label class="form-label">' + t('模板编码') + '</label>' +
      '<div style="display:flex;gap:8px;align-items:center">' +
        '<input class="form-input" id="stCode" value="' + escapeHtml(_stAutoCode) + '" readonly style="flex:1;background:var(--bg-secondary)">' +
        (existing ? '' : '<label style="display:flex;align-items:center;gap:4px;white-space:nowrap;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);cursor:pointer"><input type="checkbox" ' + gwAction.on('change', 'audit.toggleReadOnlyCustomCode', 'stCode') + '>' + t('自定义') + '</label>') +
      '</div>' +
      (existing ? '' : '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:3px">' + t('默认按序自动生成，如需手填请勾选「自定义」') + '</div>') +
    '</div>' +
    '<div class="form-group"><label class="form-label">' + t('模板名称') + '</label><input class="form-input" id="stName" value="' + escapeHtml(existing ? existing.template_name : '') + '" placeholder="' + t('如 默认脱敏策略') + '"></div>' +
    '<div class="form-group"><label class="form-label">' + t('场景类型') + '</label><select class="form-select" id="stScenario">' +
      Object.keys(scenarioTypeLabels).map(function(k){ return '<option value="'+k+'"' + (existing && existing.scenario_type === k ? ' selected' : '') + '>'+t(scenarioTypeLabels[k])+'</option>'; }).join('') +
    '</select></div>' +
    '<div class="form-group"><label class="form-label">' + t('描述') + '</label><textarea class="form-textarea" id="stDesc" placeholder="' + t('简要描述此策略模板的用途') + '">' + escapeHtml(existing ? existing.description : '') + '</textarea></div>' +
    '<div class="form-group"><label class="form-label">' + t('关联规则（勾选纳入本模板的脱敏规则）') + '</label>' +
      '<div style="max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;padding:8px 10px">' + ruleChecklist + '</div>' +
    '</div>';
  showModal(existing ? t('修改策略模板') : t('创建策略模板'), body, '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('取消') + '</button><button class="btn btn-primary" ' + gwAction('audit.createStrategyTemplate', templateId || 0) + '>' + (existing ? t('保存') : t('创建')) + '</button>');
};
window.createStrategyTemplate = async function(templateId) {
  var code = document.getElementById('stCode').value.trim();
  var name = document.getElementById('stName').value.trim();
  if (!code || !name) { showToast(t('请填写模板编码和名称'), 'error'); return; }
  var ruleIds = Array.prototype.slice.call(document.querySelectorAll('.st-rule-cb:checked')).map(function(cb){ return parseInt(cb.value, 10); }).filter(function(n){ return !isNaN(n); });
  var data = { template_name:name, scenario_type:document.getElementById('stScenario').value,
    description:document.getElementById('stDesc').value.trim()||'', rule_ids:ruleIds };
  try {
    if (templateId) closeModal(); // 二次验证使用同一弹窗容器。
    var result = templateId
      ? await window.withCapability('audit:manageStrategyTemplate', t('修改策略模板需要二次验证'), function(token) {
          return window.api.audit.updateStrategyTemplate(templateId, data, token);
        })
      : await window.api.audit.createStrategyTemplate(Object.assign({ template_code: code, enabled: true }, data));
    if (result === null) return;
    if (!result || result.ok === false) throw result;
    closeModal();
    showToast(templateId ? t('策略模板已保存') : t('策略模板创建成功'), 'success');
    renderAuditCenter();
  } catch (e) { showToast(gwApiErr(e, t('未知错误')), 'error'); }
};

function confirmDeleteStrategyTemplate(id) {
  showModal(t('删除策略模板'),
    '<p>' + escapeHtml(t('删除后无法恢复，模板引用的脱敏规则会保留。')) + '</p>',
    '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" ' + gwAction('audit.deleteStrategyTemplate', id) + '>' + t('删除') + '</button>');
}

async function deleteStrategyTemplate(id) {
  closeModal();
  try {
    var result = await window.withCapability('audit:manageStrategyTemplate', t('删除策略模板需要二次验证'), function(token) {
      return window.api.audit.deleteStrategyTemplate(id, token);
    });
    if (result === null) return;
    if (!result || !result.ok) throw result;
    showToast(t('策略模板已删除'), 'success');
    renderAuditCenter();
  } catch (e) { showToast(gwApiErr(e, t('未知错误')), 'error'); }
}

// ── Phase 8 Stage 3 · 反哺语料库 Tab ──────────────────────────────────────────

// F2：飞轮健康度四卡（语料增速 / 验证率 / 分数分布 / 导出统计）——只读聚合，指标固定不做配置器
async function _loadCorpusFlywheelStats() {
  var el = document.getElementById('corpusFlywheelPanel');
  if (!el) return;
  var data = null;
  try {
    var r = await window.api.corpus.flywheelStats();
    data = (r && r.data) ? r.data : r;
  } catch (e) { /* ignore */ }
  el.innerHTML = _renderCorpusFlywheelCards(data);
}

/** 纯函数：四卡 HTML 片段生成，data 为空/异常时优雅缺省。可被测试直接静态断言覆盖调用方式。 */
function _renderCorpusFlywheelCards(data) {
  function card(title, bodyHtml) {
    return '<div class="gw-card data-panel" style="padding:14px">' +
      '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary);margin-bottom:8px">' + title + '</div>' +
      bodyHtml +
    '</div>';
  }
  if (!data) {
    return '<div class="gw-card data-panel" style="padding:14px;grid-column:1/-1">' + gwEmpty({ icon: 'alert', title: t('飞轮健康度服务不可用') }) + '</div>';
  }

  // ① 30 天语料增速：周分桶迷你条形（纯 CSS）
  var buckets = data.weekly_buckets || [];
  var maxCount = buckets.reduce(function(m, b) { return Math.max(m, b.count || 0); }, 0);
  var growthBars = buckets.map(function(b) {
    var h = maxCount > 0 ? Math.max(4, Math.round((b.count || 0) / maxCount * 48)) : 4;
    return '<div style="display:flex;flex-direction:column;align-items:center;gap:3px;flex:1">' +
      '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + fmtInt(b.count || 0) + '</div>' +
      '<div title="' + escapeHtml(b.bucket_start || '') + '" style="width:60%;height:' + h + 'px;background:var(--primary);border-radius:3px 3px 0 0"></div>' +
    '</div>';
  }).join('');
  var growthCard = card(t('30 天语料增速'),
    buckets.length
      ? '<div style="display:flex;align-items:flex-end;height:66px;gap:4px">' + growthBars + '</div>' +
        '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:4px">' + t('按 6 天分桶，最右为最近') + '</div>'
      : gwEmpty({ icon: 'list', title: t('暂无语料') }));

  // ② 验证率
  var rate = data.validation_rate;
  var validated = data.validated || 0, total = data.total || 0;
  var validationCard = card(t('验证率'),
    total > 0
      ? '<div style="font-size:calc(24px * var(--font-scale));font-weight:800;color:var(--primary)">' + (rate == null ? '—' : (rate * 100).toFixed(1) + '%') + '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + fmtInt(validated) + ' / ' + fmtInt(total) + '</div>'
      : gwEmpty({ icon: 'list', title: t('暂无语料') }));

  // ③ 分数分布：高≥70 / 中40-70 / 低<40 / 未评分
  var dist = data.score_distribution || { high: 0, mid: 0, low: 0, unscored: 0 };
  var distTotal = (dist.high || 0) + (dist.mid || 0) + (dist.low || 0) + (dist.unscored || 0);
  function distRow(label, count, color) {
    var pct = distTotal > 0 ? Math.round((count || 0) / distTotal * 100) : 0;
    return '<div style="display:flex;align-items:center;gap:6px;margin-bottom:4px">' +
      '<div style="width:44px;font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + label + '</div>' +
      '<div style="flex:1;height:8px;background:var(--bg-tertiary);border-radius:4px;overflow:hidden"><div style="width:' + pct + '%;height:100%;background:' + color + '"></div></div>' +
      '<div style="width:32px;text-align:right;font-size:calc(10px * var(--font-scale));color:var(--text-secondary)">' + fmtInt(count || 0) + '</div>' +
    '</div>';
  }
  var scoreCard = card(t('分数分布'),
    distTotal > 0
      ? distRow(t('高'), dist.high, 'var(--success)') + distRow(t('中'), dist.mid, 'var(--warning)') + distRow(t('低'), dist.low, 'var(--danger)') + distRow(t('未评分'), dist.unscored, 'var(--text-muted)')
      : gwEmpty({ icon: 'list', title: t('暂无语料') }));

  // ④ 导出统计：SFT/DPO 导出流水（audit_logs，本版本起记录）
  var exp = data.export_stats || { sft: { count: 0, latest_at: null }, dpo: { count: 0, latest_at: null } };
  var exportBody =
    '<div style="display:flex;justify-content:space-between;font-size:calc(12px * var(--font-scale));margin-bottom:3px"><span>SFT</span><span style="font-weight:600">' + fmtInt(exp.sft.count || 0) + '</span></div>' +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-bottom:8px">' + (exp.sft.latest_at ? t('最近：') + escapeHtml(formatDate(exp.sft.latest_at)) : t('尚无导出')) + '</div>' +
    '<div style="display:flex;justify-content:space-between;font-size:calc(12px * var(--font-scale));margin-bottom:3px"><span>DPO</span><span style="font-weight:600">' + fmtInt(exp.dpo.count || 0) + '</span></div>' +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + (exp.dpo.latest_at ? t('最近：') + escapeHtml(formatDate(exp.dpo.latest_at)) : t('尚无导出')) + '</div>' +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:6px;border-top:1px solid var(--border);padding-top:4px">' + t('本版本起记录') + '</div>';
  var exportCard = card(t('导出统计'), exportBody);

  return '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px">' + growthCard + validationCard + scoreCard + exportCard + '</div>';
}

async function _loadCorpusStats() {
  var statsEl = document.getElementById('corpusStatsPanel');
  var listEl  = document.getElementById('corpusListPanel');
  if (!statsEl) return;
  _loadCorpusFlywheelStats();

  var stats = null;
  try {
    var r = await window.api.corpus.getStats();
    stats = (r && r.data) ? r.data : r;
  } catch (e) { /* ignore */ }

  if (!stats) {
    statsEl.innerHTML = gwEmpty({ icon: 'alert', title: t('语料服务不可用') });
    return;
  }
  _loadCorpusQualityWeights();

  // 统计卡片
  function statCard(label, value, sub) {
    return '<div style="text-align:center;padding:12px 16px;background:var(--bg-secondary);border-radius:8px;border:1px solid var(--border)">' +
      '<div style="font-size:calc(24px * var(--font-scale));font-weight:800;color:var(--primary)">' + value + '</div>' +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-primary);margin-top:2px">' + label + '</div>' +
      (sub ? '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + sub + '</div>' : '') +
    '</div>';
  }

  statsEl.innerHTML =
    '<div style="display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-bottom:16px">' +
      statCard(t('总条目'), stats.total, '') +
      statCard(t('RAG 规则'), stats.rag, '') +
      statCard('Few-Shot', stats.fewshot, '') +
      statCard(t('指令微调样本'), stats.sft, t('已验证 ') + stats.sft_validated) +
      statCard(t('优劣偏好对'), stats.dpo, t('已验证 ') + stats.dpo_validated) +
    '</div>' +
    (stats.sft_validated === 0 && stats.dpo_validated === 0
      ? '<div style="padding:10px;background:rgba(245,158,11,0.08);border-left:3px solid var(--warning);border-radius:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
          icon('alert', { size: 13, color: 'var(--warning)' }) + ' ' + t('暂无可导出的训练语料。仅采纳定稿且实际反馈达标的脱敏案例可入选，人工标记不能替代。') +
        '</div>'
      : '<div style="padding:10px;background:rgba(16,185,129,0.08);border-left:3px solid var(--success);border-radius:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
          icon('check', { size: 13, color: 'var(--success)' }) + ' ' + t('已验证：SFT ') + stats.sft_validated + t(' 条 / DPO ') + stats.dpo_validated + t(' 对，可导出训练集。') +
        '</div>');

  // 最近语料列表（最多 20 条）
  var { entries } = (function(){ try { return { entries: [] }; } catch(e){ return { entries: [] }; } })();
  try {
    var res = await window.api.corpus.list({ limit: 20, offset: 0 });
    entries = (res && res.data) ? (res.data.entries || []) : ((res && res.entries) || []);
  } catch (e) { entries = []; }

  // F3：缓存完整条目用于详情查看（corpus:list 返回 SELECT *）
  window._corpusEntryCache = {};
  entries.forEach(function(e) { window._corpusEntryCache[e.corpus_uuid] = e; });

  if (!entries.length) {
    listEl.innerHTML = gwEmpty({ icon: 'list', title: t('暂无语料'), desc: t('云端调用成功后自动积累') });
    return;
  }

  listEl.innerHTML =
    '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary);margin-bottom:8px">' + t('最近 20 条语料（全部为脱敏态）') + '</div>' +
    // 三.5：定高滚动容器 + 表头固定（列名行随滚动锁定）
    '<div style="max-height:360px;overflow:auto;border:1px solid var(--border);border-radius:8px">' +
    '<table class="data-table" style="font-size:calc(11px * var(--font-scale))"><thead class="sticky-head"><tr>' +
      '<th>' + t('任务类型') + '</th><th>' + t('模型') + '</th><th>' + t('用途') + '</th><th>' + t('有 CoT') + '</th><th>' + t('已验证') + '</th><th>' + t('质量分') + '</th><th>' + t('采集时间') + '</th><th>' + t('操作') + '</th>' +
    '</tr></thead><tbody>' +
    entries.map(function(e) {
      var _usageMeta = {
        'RAG': t('检索增强 — 分析时自动匹配注入'),
        'Few-Shot': t('少样本示例注入 — 提升推理质量'),
        'SFT': t('指令微调样本 — 用于本地模型训练'),
        'DPO': t('偏好对训练 — 用于偏好对齐微调')
      };
      var usage = [];
      if (e.usable_for_rag) usage.push('RAG');
      if (e.usable_for_fewshot) usage.push('Few-Shot');
      if (e.usable_for_sft) usage.push('SFT');
      if (e.usable_for_dpo) usage.push('DPO');
      return '<tr>' +
        '<td>' + escapeHtml(t(taskTypeLabels[e.task_type] || e.task_type || '-')) + '</td>' +
        '<td style="font-family:var(--font-mono,monospace)">' + escapeHtml((e.cloud_model_id || '').slice(0, 20)) + '</td>' +
        '<td>' + usage.map(function(u) { return '<span class="tag tag-done" style="font-size:calc(9px * var(--font-scale))" title="' + escapeHtml(_usageMeta[u] || u) + '">' + u + '</span>'; }).join(' ') + '</td>' +
        '<td style="text-align:center">' + (e.cloud_cot ? '✓' : '—') + '</td>' +
        '<td style="text-align:center">' + (e.validated ? '<span style="color:var(--success)">✓</span>' : '<span style="color:var(--text-muted)">—</span>') + '</td>' +
        '<td style="text-align:center;font-weight:600">' + (e.quality_score != null ? escapeHtml(String(e.quality_score)) : '—') + '</td>' +
        '<td>' + formatUtcDate(e.created_at) + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn btn-outline btn-sm" style="font-size:calc(10px * var(--font-scale));padding:2px 8px;margin-right:4px" ' + gwAction('audit.showCorpusDetail', e.corpus_uuid) + '>' + t('详情') + '</button>' +
          (e.validated ? '<span style="font-size:calc(11px * var(--font-scale));color:var(--success)">' + t('已验证') + '</span>' : '') +
        '</td>' +
      '</tr>';
    }).join('') +
    '</tbody></table></div>';
}

var _corpusQualityDefaults = { base: 50, adopted: 20, rejected: -15, class_a: 15, class_b: 5, class_c: -5, verified: 10 };
var _corpusQualityLabels = { base: '基础分', adopted: '建议被采纳', rejected: '建议被驳回', class_a: 'A 类执行反馈', class_b: 'B 类执行反馈', class_c: 'C 类执行反馈', verified: '人工偏好验证' };

async function _loadCorpusQualityWeights() {
  var panel = document.getElementById('corpusQualityConfigPanel');
  if (!panel) return;
  var weights = Object.assign({}, _corpusQualityDefaults);
  try {
    var weightsResult = await window.api.settingsControl.getCorpusQualityWeights();
    var raw = weightsResult && weightsResult.ok ? weightsResult.data : weightsResult;
    if (raw) { var parsed = JSON.parse(raw); Object.keys(weights).forEach(function(key) { if (typeof parsed[key] === 'number' && isFinite(parsed[key])) weights[key] = parsed[key]; }); }
  } catch (e) { /* 未保存或异常设置均回退默认权重 */ }
  panel.innerHTML = '<div style="display:flex;justify-content:space-between;gap:12px;align-items:start;flex-wrap:wrap;margin-bottom:10px">' +
    '<div><div style="font-weight:600">' + t('质量评分权重') + '</div><div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:3px">' + t('评分会按任务最终决策、执行反馈和人工偏好重新计算，并限制在 0–100 分。') + '</div></div>' +
    '<button class="btn btn-outline btn-sm" ' + gwAction('audit.saveCorpusQualityWeights') + '>' + t('保存权重') + '</button></div>' +
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px">' +
    Object.keys(weights).map(function(key) { return '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t(_corpusQualityLabels[key]) +
      '<input class="form-input" id="corpusQualityWeight_' + key + '" type="number" step="1" value="' + escapeHtml(String(weights[key])) + '" style="margin-top:4px;width:100%"></label>'; }).join('') +
    '</div>';
}

window._saveCorpusQualityWeights = async function() {
  var weights = {};
  for (var key in _corpusQualityDefaults) {
    var input = document.getElementById('corpusQualityWeight_' + key);
    var value = input ? parseFloat(input.value) : NaN;
    if (!isFinite(value)) { showToast(t('权重必须是有效数字'), 'warning'); return; }
    weights[key] = value;
  }
  try {
    if (!currentUserInfo || currentUserInfo.role !== 'admin') { showToast(t('仅管理员可修改质量评分权重'), 'error'); return; }
    var result = await window.withCapability(
      'settings.control.admin', t('修改质量评分权重需要管理员二次验证'),
      function(token) { return window.api.settingsControl.setCorpusQualityWeights(JSON.stringify(weights), token); }
    );
    if (result === null) return;
    window.clearCapabilityTokenCache('settings.control.admin');
    if (!result || result.ok === false) throw new Error(result && result.errorMsg || t('保存失败'));
    showToast(t('质量评分权重已保存'), 'success');
  } catch (e) { window.clearCapabilityTokenCache('settings.control.admin'); showToast(t('保存失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

window._recalcCorpusQualityScores = async function() {
  try {
    var r = await window.api.corpus.recalcQualityScores(); var data = r && r.data ? r.data : r;
    if (!r || r.ok === false) { showToast(t('重算失败：') + gwApiErr(r, t('未知错误')), 'error'); return; }
    showToast(t('已重算 ') + (data.count || 0) + t(' 条语料评分'), 'success'); _loadCorpusStats();
  } catch (e) { showToast(t('重算失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

window._showCorpusExportModal = function(kind) {
  var isSft = kind === 'sft'; var label = isSft ? t('导出指令微调样本') : t('导出优劣偏好对');
  var body = '<div class="gw-card" style="padding:14px"><label style="display:block;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('最低质量分（可选）') +
    '<input id="corpusExportMinScore" class="form-input" type="number" min="0" max="100" step="1" placeholder="' + escapeHtml(t('留空则不按分数过滤')) + '" style="margin-top:6px"></label>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:8px">' + t('已评分但低于阈值的语料不会导出；尚未评分的语料不会被误排除。') + '</div></div>';
  var confirmButton = isSft
    ? '<button class="btn btn-primary" ' + gwAction('audit.exportCorpusSFTWithMinScore') + '>' + t('导出') + '</button>'
    : '<button class="btn btn-primary" ' + gwAction('audit.exportCorpusDPOWithMinScore') + '>' + t('导出') + '</button>';
  showModal(label, body, '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('取消') + '</button>' + confirmButton, true);
};

function _readCorpusExportMinScore() {
  var input = document.getElementById('corpusExportMinScore'); var minScore;
  if (input && input.value.trim() !== '') { minScore = parseFloat(input.value); if (!isFinite(minScore) || minScore < 0 || minScore > 100) { showToast(t('最低质量分须为 0–100 的数字'), 'warning'); return; } }
  return minScore;
}
window._exportCorpusSFTWithMinScore = async function() { var minScore = _readCorpusExportMinScore(); if (minScore === undefined && document.getElementById('corpusExportMinScore').value.trim() !== '') return; closeModal(); await _exportCorpusSFT(minScore); };
window._exportCorpusDPOWithMinScore = async function() { var minScore = _readCorpusExportMinScore(); if (minScore === undefined && document.getElementById('corpusExportMinScore').value.trim() !== '') return; closeModal(); await _exportCorpusDPO(minScore); };

async function _validateCorpusEntry(corpusUuid) {
  try {
    var r = await window.api.corpus.validate(corpusUuid, currentOperatorName || t('操作员'));
    if (r && r.ok === true && r.data !== false) {
      showToast(t('已复核'), 'success');
      _loadCorpusStats(); // 刷新
    } else {
      showToast(t('标记失败'), 'error');
    }
  } catch (e) { showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
}

// F3：语料详情 Modal（按用途显示不同区块）
window.showCorpusDetail = function(corpusUuid) {
  var e = (window._corpusEntryCache || {})[corpusUuid];
  if (!e) { showToast(t('语料条目不在当前缓存中，请刷新后重试'), 'error'); return; }

  function _block(label, text, collapsed) {
    if (!text) return '';
    var uid = 'cd_' + label.replace(/\W/g, '_') + '_' + Math.random().toString(36).slice(2,6);
    return '<details' + (collapsed ? '' : ' open') + ' style="margin-bottom:12px">' +
      '<summary style="cursor:pointer;font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary);' +
        'padding:4px 0;user-select:none;border-bottom:1px solid var(--border);margin-bottom:6px">' +
        label +
      '</summary>' +
      '<pre style="white-space:pre-wrap;word-break:break-all;font-size:calc(11px * var(--font-scale));line-height:1.65;' +
        'background:var(--bg-secondary);border:1px solid var(--border);border-radius:5px;' +
        'padding:10px;max-height:220px;overflow-y:auto;color:var(--text-primary);margin:0">' +
        escapeHtml(text) +
      '</pre>' +
    '</details>';
  }

  // 基本信息徽章行
  var usage = [];
  if (e.usable_for_rag) usage.push('RAG');
  if (e.usable_for_fewshot) usage.push('Few-Shot');
  if (e.usable_for_sft) usage.push('SFT');
  if (e.usable_for_dpo) usage.push('DPO');

  var metaRow =
    '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid var(--border)">' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('任务类型：') + '<strong>' + escapeHtml(e.task_type || '—') + '</strong></span>' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('模型：') + '<code style="font-size:calc(10px * var(--font-scale))">' + escapeHtml(e.cloud_model_id || '—') + '</code></span>' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('模板：') + '<code style="font-size:calc(10px * var(--font-scale))">' + escapeHtml(e.prompt_template_code || '—') + '</code></span>' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('质量分：') + '<strong>' + (e.quality_score != null ? e.quality_score.toFixed(2) : '—') + '</strong></span>' +
      (e.validated ? '<span style="display:inline-flex;align-items:center;gap:3px;font-size:calc(11px * var(--font-scale));color:var(--success);font-weight:600">' + icon('check', { size: 12, color: 'var(--success)' }) + t('已验证') + '</span>' : '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('未验证') + '</span>') +
      (e.contains_raw_check > 0 ? '<span style="display:inline-flex;align-items:center;gap:3px;font-size:calc(11px * var(--font-scale));color:var(--danger);font-weight:600">' + icon('alert', { size: 12, color: 'var(--danger)' }) + t('含疑似原始数据（请人工复核）') + '</span>' : '') +
      '<span style="margin-left:auto;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + formatUtcDate(e.created_at) + '</span>' +
    '</div>' +
    '<div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:12px">' +
      usage.map(function(u) { return '<span class="tag tag-done" style="font-size:calc(10px * var(--font-scale))">' + u + '</span>'; }).join('') +
    '</div>';

  var body = metaRow +
    (e.validated_by ? _block(t('人工复核'), e.validated_by + (e.validated_at ? ' · ' + e.validated_at : ''), false) : '') +
    _block(t('系统提示词（System Prompt）'), e.system_prompt, false) +
    _block(t('脱敏提示词（发送给模型的 Prompt）'), e.desensitized_prompt, false) +
    _block(t('模型完整响应'), e.cloud_response_full, false) +
    _block(t('思维链 CoT'), e.cloud_cot, true) +
    _block(t('逻辑骨架（Logic Skeleton）'), e.logic_skeleton, true) +
    // RAG
    (e.usable_for_rag ? _block(t('检索范例（') + escapeHtml(e.rule_category || t('未分类')) + '）', e.distilled_rule, true) : '') +
    // Few-Shot
    (e.usable_for_fewshot ? (
      _block(t('示例库问题'), e.fewshot_question, true) +
      _block(t('示例库参考答案'), e.fewshot_answer, true)
    ) : '') +
    // DPO
    (e.usable_for_dpo && e.candidate_a ? (
      '<details open style="margin-bottom:12px">' +
        '<summary style="cursor:pointer;font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary);padding:4px 0;user-select:none;border-bottom:1px solid var(--border);margin-bottom:6px">' +
          t('优劣偏好对（') + (e.preferred_label === 'a' ? t('候选A为优选') : e.preferred_label === 'b' ? t('候选B为优选') : t('未标注')) + '）' +
        '</summary>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px">' +
          '<div>' +
            '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:4px;display:flex;align-items:center;gap:6px">' +
              t('候选 A') + (e.preferred_label === 'a' ? ' <span style="display:inline-flex;align-items:center;gap:3px;color:var(--success)">' + icon('check', { size: 12, color: 'var(--success)' }) + t('优选') + '</span>' : (e.preferred_label === 'b' ? ' <span style="display:inline-flex;align-items:center;gap:3px;color:var(--danger)">' + icon('alert', { size: 12, color: 'var(--danger)' }) + t('劣选') + '</span>' : '')) +
            '</div>' +
            '<pre style="white-space:pre-wrap;font-size:calc(11px * var(--font-scale));background:var(--bg-secondary);border:1px solid var(--border);border-radius:5px;padding:8px;max-height:160px;overflow-y:auto;margin:0">' + escapeHtml(e.candidate_a) + '</pre>' +
          '</div>' +
          '<div>' +
            '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:4px;display:flex;align-items:center;gap:6px">' +
              t('候选 B') + (e.preferred_label === 'b' ? ' <span style="display:inline-flex;align-items:center;gap:3px;color:var(--success)">' + icon('check', { size: 12, color: 'var(--success)' }) + t('优选') + '</span>' : (e.preferred_label === 'a' ? ' <span style="display:inline-flex;align-items:center;gap:3px;color:var(--danger)">' + icon('alert', { size: 12, color: 'var(--danger)' }) + t('劣选') + '</span>' : '')) +
            '</div>' +
            '<pre style="white-space:pre-wrap;font-size:calc(11px * var(--font-scale));background:var(--bg-secondary);border:1px solid var(--border);border-radius:5px;padding:8px;max-height:160px;overflow-y:auto;margin:0">' + escapeHtml(e.candidate_b || '') + '</pre>' +
          '</div>' +
        '</div>' +
        // 偏好标注操作区
        '<div style="padding:10px 12px;background:var(--bg-tertiary);border-radius:6px;border:1px solid var(--border)">' +
          '<div style="font-size:calc(11px * var(--font-scale));font-weight:600;color:var(--text-secondary);margin-bottom:8px">' + t('人工偏好标注') + '</div>' +
          '<div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap">' +
            '<div style="flex:1;min-width:180px">' +
              '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);display:block;margin-bottom:3px">' + t('偏好原因（可选）') + '</label>' +
              '<input class="form-input" id="dpoReasonInput_' + escapeHtml(corpusUuid) + '" ' +
                'value="' + escapeHtml(e.preference_reason || '') + '" ' +
                'placeholder="' + t('说明选择理由…') + '" style="font-size:calc(11px * var(--font-scale))">' +
            '</div>' +
            '<button class="btn btn-sm ' + (e.preferred_label === 'a' ? 'btn-primary' : 'btn-outline') + '" ' +
              gwAction('audit.setCorpusPreference', corpusUuid, 'a') + ' ' +
              'style="white-space:nowrap;display:inline-flex;align-items:center;gap:4px">' + icon('check', { size: 13 }) + t('选 A 为优') + '</button>' +
            '<button class="btn btn-sm ' + (e.preferred_label === 'b' ? 'btn-primary' : 'btn-outline') + '" ' +
              gwAction('audit.setCorpusPreference', corpusUuid, 'b') + ' ' +
              'style="white-space:nowrap;display:inline-flex;align-items:center;gap:4px">' + icon('check', { size: 13 }) + t('选 B 为优') + '</button>' +
          '</div>' +
          (e.preference_reason && !e.preferred_label ? '' : '') +
        '</div>' +
      '</details>'
    ) : '');

  var footer = '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('关闭') + '</button>' +
    (!e.validated ? '<span class="text-muted">' + t('未入选训练候选。须采纳定稿且实际反馈达标，人工标记不能替代。') + '</span>' : '') +
    (e.validated && !e.validated_by ? '<button class="btn btn-primary" style="margin-left:8px;display:inline-flex;align-items:center;gap:4px" ' + gwAction('audit.validateCorpusAndClose', corpusUuid) + '>' + icon('check', { size: 14 }) + t('记录人工复核') + '</button>' : '');

  showModal(t('语料详情 · ') + escapeHtml(e.task_type || '—'), body, footer, true);
};

// T5：DPO 偏好标注（corpus:updatePreference）
window._setCorpusPreference = async function(corpusUuid, label) {
  var reasonInp = document.getElementById('dpoReasonInput_' + corpusUuid);
  var reason = reasonInp ? reasonInp.value.trim() : '';
  try {
    var r = await window.api.corpus.updatePreference(corpusUuid, label, reason || undefined);
    if (!r || r.ok === false) {
      showToast(t('标注失败：') + gwApiErr(r, t('未知错误')), 'error');
      return;
    }
    // 更新缓存中的 preferred_label 和 preference_reason
    var cached = (window._corpusEntryCache || {})[corpusUuid];
    if (cached) {
      cached.preferred_label = label;
      cached.preference_reason = reason || null;
    }
    showToast(t('已标注「候选 ') + label.toUpperCase() + t('」为优选答案'), 'success');
    // 关闭当前 Modal，刷新后重新打开（或直接刷新语料列表）
    closeModal();
    _loadCorpusStats();
  } catch (e) {
    showToast(t('标注失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// #20①：改用系统保存对话框（主进程 dialog.showSaveDialog），不再手填路径文本框。
async function _exportCorpusSFT(minScore) {
  if (!window.api.corpus.exportSFT) { showToast(t('导出失败或已取消'), 'warning'); return; }
  try {
    var r = await window.api.corpus.exportSFT(minScore);
    var d = (r && r.data) ? r.data : r;
    if (d && d.canceled) { showToast(t('已取消'), 'info'); return; }
    if (r && (r.ok || r.data)) {
      showToast(t('已导出到 ') + (d && d.path ? d.path : '') + '（' + ((d && d.count) || 0) + t(' 条') + '）', 'success');
    } else {
      showToast(t('导出失败：') + gwApiErr(r, t('未知错误')), 'warning');
    }
  } catch (e) { showToast(t('导出失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
}

async function _exportCorpusDPO(minScore) {
  if (!window.api.corpus.exportDPO) { showToast(t('导出失败或已取消'), 'warning'); return; }
  try {
    var r = await window.api.corpus.exportDPO(minScore);
    var d = (r && r.data) ? r.data : r;
    if (d && d.canceled) { showToast(t('已取消'), 'info'); return; }
    if (r && (r.ok || r.data)) {
      showToast(t('已导出到 ') + (d && d.path ? d.path : '') + '（' + ((d && d.count) || 0) + t(' 对') + '）', 'success');
    } else {
      showToast(t('导出失败：') + gwApiErr(r, t('未知错误')), 'warning');
    }
  } catch (e) { showToast(t('导出失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
}

// ── Q1：本地知识库文档管理 ─────────────────────────────────────────────────────
var DOC_TYPE_LABELS = { sop:'SOP操作规程', hazop:'HAZOP分析', incident_review:'事故复盘', maintenance_log:'维修日志', coa:'原料质检报告', other:'其他' };

// List metadata belongs to the current view only. It never grants access to document bodies.
var _kdDocCache = Object.create(null);
var _kdVisit = null, _kdSeq = 0, _kdOpeners = new WeakMap();
function _kdContext() {
  return { owner: typeof currentUserInfo === 'undefined' ? null : currentUserInfo, visit: window._pageVisit,
    element: document.getElementById('knowledgeDocsTableWrapper') };
}
function _kdHere(ctx) {
  var now = _kdContext();
  return !!(ctx && ctx.element && ctx.owner && ctx.owner === now.owner && ctx.element === now.element &&
    ctx.visit === now.visit && auditCenterTab === 'knowledge');
}
function _kdKey(id) {
  return typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
}
async function _loadKnowledgeDocs() {
  var ctx = _kdContext(), el = ctx.element;
  if (!_kdHere(ctx)) return;
  var seq = ++_kdSeq;
  _kdDocCache = Object.create(null);
  _kdVisit = null;
  el.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  var docs, cache = Object.create(null);
  try {
    var r = await window.api.knowledge.listDocs();
    if (!_kdHere(ctx) || seq !== _kdSeq) return;
    docs = r && r.ok === true && r.data;
    if (!Array.isArray(docs)) throw new Error('KNOWLEDGE_LIST_INVALID');
    docs.forEach(function(d) {
      if (!d || !_kdKey(d.doc_uuid) || cache[d.doc_uuid] || typeof d.title !== 'string' ||
          typeof d.doc_type !== 'string' || !Object.prototype.hasOwnProperty.call(DOC_TYPE_LABELS, d.doc_type)) {
        throw new Error('KNOWLEDGE_ROW_INVALID');
      }
      cache[d.doc_uuid] = { doc_uuid: d.doc_uuid, doc_type: d.doc_type, title: d.title, vector_id: d.vector_id,
        related_device_codes: d.related_device_codes, citation_label: d.citation_label };
    });
  } catch (_e) {
    if (_kdHere(ctx) && seq === _kdSeq) {
      el.innerHTML = '<div role="alert" class="p-3">' + escapeHtml(t('文档列表读取失败。')) +
        ' <button class="btn btn-outline btn-sm" ' + gwAction('audit.kdRetry') + '>' + escapeHtml(t('重试')) + '</button></div>';
    }
    return;
  }
  _kdDocCache = cache;
  _kdVisit = ctx;
  var kdTotal=docs.length,kdTotalPages=Math.max(1,Math.ceil(kdTotal/_kdPageSize));
  if(_kdPage>kdTotalPages)_kdPage=1;
  var kdPaged=docs.slice((_kdPage-1)*_kdPageSize,_kdPage*_kdPageSize);
  if (!docs.length) {
    el.innerHTML = gwEmpty({ icon: 'folder', title: t('暂无文档'), desc: t('可新增本机共享文档。') });
    return;
  }
  el.innerHTML = '<table class="data-table" style="font-size:calc(12px * var(--font-scale))"><thead><tr>' +
      '<th>' + t('类型') + '</th><th>' + t('来源分类') + '</th><th>' + t('标题') + '</th><th>' + t('关联设备') + '</th><th title="' + escapeHtml(t('把文档转成向量索引，供 RAG 语义检索；待处理=尚未建索引')) + '" style="cursor:help">' + t('向量化') + ' <span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">(?)</span></th><th>' + t('操作') + '</th>' +
    '</tr></thead><tbody>' +
    kdPaged.map(function(d){
      var _dcLabel = d.doc_class === 'industry_ref' ? t('行业参考') : t('本厂资料');
      var _dcColor = d.doc_class === 'industry_ref' ? 'var(--primary,var(--color-legacy-3b82f6))' : 'var(--success,var(--color-legacy-10b981))';
      return '<tr>' +
        '<td><span class="tag tag-draft" style="font-size:calc(10px * var(--font-scale))">' + escapeHtml(t(DOC_TYPE_LABELS[d.doc_type]||d.doc_type)) + '</span></td>' +
        '<td><span style="font-size:calc(10px * var(--font-scale));padding:1px 6px;border-radius:3px;border:1px solid ' + _dcColor + ';color:' + _dcColor + '">' + _dcLabel + '</span></td>' +
        '<td style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(d.title) + '</td>' +
        '<td style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(d.related_device_codes||'—') + '</td>' +
        '<td style="text-align:center">' + (d.vector_id ? '<span style="color:var(--success)">✓</span>' : '<span style="color:var(--text-muted)">' + t('待处理') + '</span>') + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn btn-outline btn-xs" style="margin-right:4px" ' + gwAction('audit.previewKnowledgeDoc', d.doc_uuid) + '>' + t('预览') + '</button>' +
          '<button class="btn btn-danger btn-xs" ' + gwAction('audit.deleteKnowledgeDoc', d.doc_uuid) + '>' + t('删除') + '</button>' +
        '</td>' +
      '</tr>';
    }).join('') + '</tbody></table>' +
    (kdTotalPages > 1
      ? '<div class="pagination p-3 border-t" style="display:flex;justify-content:flex-end;align-items:center;gap:8px">' +
          '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('第 {p} / {n} 页，共 {total} 条', { p: _kdPage, n: kdTotalPages, total: kdTotal }) + '</span>' +
          '<button class="btn btn-outline btn-sm" style="padding:4px 10px" ' + (_kdPage <= 1 ? 'disabled' : gwAction('audit.kdNav', -1)) + '>' + t('上一页') + '</button>' +
          '<button class="btn btn-outline btn-sm" style="padding:4px 10px" ' + (_kdPage >= kdTotalPages ? 'disabled' : gwAction('audit.kdNav', 1)) + '>' + t('下一页') + '</button>' +
        '</div>'
      : '');
}

var _kdPage=1,_kdPageSize=15;
window._kdNavKnowledgeDocs = function(delta) { _kdPage += delta; _loadKnowledgeDocs(); };

// Shared list permission supplies metadata, not a document body.
window.previewKnowledgeDoc = function(docUuid) {
  var d = _kdHere(_kdVisit) && _kdDocCache[docUuid];
  if (!d) { showToast(t('文档未找到，请刷新后重试'), 'error'); return; }
  var typeLabel = t(DOC_TYPE_LABELS[d.doc_type] || d.doc_type);
  var metaHtml =
    '<div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border)">' +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('类型：') + '<strong>' + escapeHtml(typeLabel) + '</strong></span>' +
      (d.related_device_codes ? '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('关联设备：') + '<strong>' + escapeHtml(d.related_device_codes) + '</strong></span>' : '') +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)" title="' + escapeHtml(t('把文档转成向量索引，供 RAG 语义检索；待处理=尚未建索引')) + '">' + t('向量化：') + '<strong>' + (d.vector_id ? '<span style="color:var(--success)">' + t('已完成') + '</span>' : '<span style="color:var(--text-muted)">' + t('待处理') + '</span>') + '</strong></span>' +
      (d.citation_label ? '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('引用标注：') + '<strong style="font-family:var(--font-mono)">' + escapeHtml(d.citation_label) + '</strong></span>' : '') +
    '</div>';
  var body = metaHtml + '<p class="text-muted" role="status">' +
    escapeHtml(t('此入口仅显示文档信息，未授权预览正文。')) + '</p>';
  showModal(escapeHtml(d.title), body, '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('关闭') + '</button>', true);
};

window.showAddKnowledgeDocModal = async function() {
  var types = Object.keys(DOC_TYPE_LABELS);
  var body = '<div class="form-group"><label class="form-label">' + t('文档类型 *') + '</label><select class="form-select" id="kdDocType">' + types.map(function(t){return '<option value="'+t+'">'+window.t(DOC_TYPE_LABELS[t])+'</option>';}).join('') + '</select></div>' +
    '<div class="form-group"><label class="form-label">' + t('文档标题 *') + '</label><input class="form-input" id="kdTitle" placeholder="' + t('如：H-101 加热炉操作规程 v3.2') + '"></div>' +
    '<div class="form-group"><label class="form-label">' + t('文档分类 *') + '</label>' +
    '<select class="form-select" id="kdDocClass">' +
    '<option value="plant_doc">' + t('本厂资料（SOP / HAZOP / 事故复盘）') + '</option>' +
    '<option value="industry_ref">' + t('行业参考（手册 / 设计规范 / 标准）') + '</option>' +
    '</select>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:3px">' + t('分类决定 AI 分析时注入 prompt 的区块位置（本厂资料 / 行业参考双块）') + '</div></div>' +
    '<div class="form-group"><label class="form-label">' + t('引用标注（可选）') + '</label>' +
    '<input class="form-input" id="kdCitationLabel" placeholder="' + escapeHtml(t('如 [1] GB/T 1234—2020 或 [SOP-001]，AI 引用时作为脚注显示')) + '" style="font-size:calc(12px * var(--font-scale))"></div>' +
    '<div class="form-group"><label class="form-label">' + t('关联设备（可选，可多选）') + '</label>' +
    '<select class="form-select" id="kdDevices" multiple style="height:160px;font-size:calc(12px * var(--font-scale))" title="' + t('按住 Ctrl/Cmd 多选') + '"><option value="" disabled>' + t('加载设备列表中…') + '</option></select>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:3px">' + t('按住 Ctrl（Windows）或 Cmd（Mac）多选') + '</div></div>' +
    '<div class="form-group"><label class="form-label">' + t('文档内容 *') + '</label>' +
    '<textarea class="form-textarea" id="kdContent" rows="8" placeholder="' + t('粘贴操作规程、HAZOP报告、事故分析等正文内容') + '" style="font-size:calc(12px * var(--font-scale));line-height:1.6"></textarea>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:4px">' + t('这里管理本机共享文档。保存文档不代表已建立索引或允许模型读取。') + '</div></div>';
  // 三.4：加宽弹窗（modal-lg）+ 关联设备多选框加高，便于一次看到更多设备
  showModal(window.t('新增本地知识文档'), body, '<button class="btn btn-outline" ' + gwAction('audit.closeModal') + '>' + t('取消') + '</button><button class="btn btn-primary" ' + gwAction('audit.saveKnowledgeDoc') + '>' + t('保存到知识库') + '</button>', true);
  var modalCtx = _kdContext(), deviceControl = document.getElementById('kdDevices');
  var opened = document.getElementById('kdContent');
  if (opened) _kdOpeners.set(opened, modalCtx);
  // 异步填充设备列表
  try {
    // graph:listNodes 返回 ipcOk 信封 {ok,data}，须解包后再当数组用（旧代码直接 .length 恒空 → 误报「暂无图谱节点」）
    var _nres = await window.api.graph.listNodes();
    var nodes = (_nres && _nres.ok && Array.isArray(_nres.data)) ? _nres.data
              : (Array.isArray(_nres) ? _nres : []);
    var sel = document.getElementById('kdDevices');
    if (!_kdHere(modalCtx) || sel !== deviceControl) return;
    if (sel && nodes && nodes.length) {
      sel.innerHTML = nodes.map(function(n){
        return '<option value="'+escapeHtml(n.display_name||n.node_id)+'">'+escapeHtml(n.display_name||n.node_id)+'</option>';
      }).join('');
    } else if (sel) { sel.innerHTML = '<option disabled>' + t('（暂无图谱节点）') + '</option>'; }
  } catch(_e) {}
};

window.saveKnowledgeDoc = async function() {
  var docType = (document.getElementById('kdDocType')||{}).value;
  var title = ((document.getElementById('kdTitle')||{}).value||'').trim();
  var content = ((document.getElementById('kdContent')||{}).value||'').trim();
  var docClass = (document.getElementById('kdDocClass')||{}).value || 'plant_doc';
  var citationLabel = ((document.getElementById('kdCitationLabel')||{}).value||'').trim() || null;
  var deviceSel = document.getElementById('kdDevices');
  var devices = deviceSel ? Array.from(deviceSel.selectedOptions).map(function(o){return o.value;}).filter(Boolean) : [];
  if (!title||!content){showToast(t('请填写标题和内容'),'error');return;}
  var input = document.getElementById('kdContent'), ctx = input && _kdOpeners.get(input);
  if (!_kdHere(ctx) || !input || input.dataset.saving === 'true') return;
  var controls = ['kdDocType','kdTitle','kdContent','kdDocClass','kdCitationLabel','kdDevices'].map(function(key) {
    return document.getElementById(key);
  }).filter(function(control) { return control && !control.disabled; });
  input.dataset.saving = 'true';
  controls.forEach(function(control) { control.disabled = true; });
  function current() { return _kdHere(ctx) && input === document.getElementById('kdContent'); }
  try {
    var saved = await window.api.knowledge.addDoc({ doc_type:docType, title:title, content_full:content, related_device_codes:devices, doc_class:docClass, citation_label:citationLabel });
    if (!current()) return;
    if (!saved || saved.ok !== true || !saved.data || !_kdKey(saved.data.doc_uuid)) {
      showToast(t('未确认保存成功，请先刷新列表核对。'),'error');
      return;
    }
    closeModal(); showToast(t('文档已加入本地知识库'),'success'); _loadKnowledgeDocs();
  } catch(_e) {
    if (current()) showToast(t('未确认保存成功，请先刷新列表核对。'),'error');
  } finally {
    delete input.dataset.saving;
    controls.forEach(function(control) { control.disabled = false; });
  }
};

window.deleteKnowledgeDoc = function(docUuid) {
  var ctx = _kdVisit;
  if (!_kdHere(ctx) || !_kdDocCache[docUuid]) return;
  showConfirmModal(t('确定删除此文档？'), async function() {
    if (ctx !== _kdVisit || !_kdHere(ctx) || !_kdDocCache[docUuid]) return;
    var result;
    try { result = await window.api.knowledge.deleteDoc(docUuid, currentOperatorName||window.t('操作员')); }
    catch (_e) { result = null; }
    if (ctx !== _kdVisit || !_kdHere(ctx)) return;
    if (result && result.ok === true) showToast(t('文档已删除'),'success');
    else showToast(t('未确认删除成功，请核对列表。'),'error');
    _loadKnowledgeDocs();
  });
};

// B4: 状态记忆
window['getPageState_page-audit-center'] = function() {
  return {
    tab: auditCenterTab,
    clsFilter: _clsFilter,
    desenPage: _desenPage,
    desenFilterPLevel: _desenFilterPLevel,
    desenFilterMode: _desenFilterMode,
    kdPage: _kdPage
  };
};
window['applyPageState_page-audit-center'] = function(s) {
  if (!s) return;
  // 旧状态里的「反哺语料」页已撤下，回落到脱敏规则
  if (s.tab) auditCenterTab = (s.tab === 'corpus') ? 'rules' : s.tab;
  if (s.clsFilter) _clsFilter = s.clsFilter;
  if (s.desenPage > 1) _desenPage = s.desenPage;
  if (s.desenFilterPLevel) _desenFilterPLevel = s.desenFilterPLevel;
  if (s.desenFilterMode) _desenFilterMode = s.desenFilterMode;
  if (s.kdPage > 1) _kdPage = s.kdPage;
  renderAuditCenter();
};

// ── P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）───────────────
// 迁移纪律：handler 只转调本文件已有的全局函数/业务逻辑，不重写行为；el === 触发元素。
gwRegisterActions({
  // Tab / 子 Tab 切换（原多语句内联：切 Tab + 两个分页态归零 + 重渲染）
  'audit.switchTab': function (key) {
    auditCenterTab = key; auditLogPage = 1; auditOpLogPage = 1; renderAuditCenter();
  },
  'audit.switchLogSubTab': function (key) {
    auditLogSubTab = key; auditLogPage = 1; auditOpLogPage = 1;
    if (key === 'config' && typeof _ccsSelectedId !== 'undefined') _ccsSelectedId = null;   // 每次进入先回列表
    renderAuditCenter();
  },
  'audit.renderCenter': function () { return renderAuditCenter(); },
  'audit.closeModal': function () { closeModal(); },

  // 脱敏规则：过滤区（原 oninput/onchange 用 this.value）
  'audit.desenFilterTextInput': function (el) { _desenFilterText = el.value; _renderDesenRulesTable(); },
  'audit.desenFilterCategoryChange': function (el) { _desenFilterCategory = el.value; _renderDesenRulesTable(); },
  'audit.desenFilterModeChange': function (el) { _desenFilterMode = el.value; _renderDesenRulesTable(); },
  'audit.showCreateDesenRuleModal': function () { showCreateDesenRuleModal(); },
  'audit.showEditDesenRuleModal': function (ruleId) { showEditDesenRuleModal(ruleId); },
  'audit.saveEditDesenRule': function (ruleId) { saveEditDesenRule(ruleId); },
  'audit.createDesenRule': function () { createDesenRule(); },
  'audit.toggleDesenRuleEnabled': function (ruleId, currentEnabled) { toggleDesenRuleEnabled(ruleId, currentEnabled); },
  'audit.deleteDesenRule': function (ruleId, ruleLabel) { deleteDesenRule(ruleId, ruleLabel); },
  // 原多语句内联：_desenPage--/++ 紧跟表格重渲染（不重置过滤态）
  'audit.desenPagePrev': function () { _desenPage--; _renderDesenRulesTable(false); },
  'audit.desenPageNext': function () { _desenPage++; _renderDesenRulesTable(false); },
  'audit.desenModeToggle': function (prefix) { _auditDesenModeToggle(prefix); },
  'audit.desenRefSourceToggle': function (prefix) { _desenRefSourceToggle(prefix); },
  // 规则编码「自定义」勾选框（原多语句内联：解锁只读 + 切背景色），drCode/stCode 共用
  'audit.toggleReadOnlyCustomCode': function (inputId, el) {
    var input = document.getElementById(inputId);
    if (!input) return;
    input.readOnly = !el.checked;
    input.style.background = el.checked ? '' : 'var(--bg-secondary)';
  },

  // 隐私与外发治理
  'audit.checkKAnonymity': function () { checkKAnonymity(); },
  'audit.checkReidentRisk': function () { checkReidentRisk(); },
  'audit.saveDpBudgetLimit': function () { saveDpBudgetLimit(); },
  'audit.resetDpBudgetToday': function () { resetDpBudgetToday(); },
  'audit.saveCanaryMode': function (mode) { saveCanaryMode(mode); },

  // 字段分级矩阵
  'audit.markEconomicFieldsConfidential': function () { markEconomicFieldsConfidential(); },
  'audit.suggestFieldClassifications': function () { suggestFieldClassifications(); },
  'audit.exportFieldSafetyTemplate': function () { exportFieldSafetyTemplate(); },
  'audit.importFieldSafetyCsv': function () { importFieldSafetyCsv(); },
  'audit.showFieldClassificationEditor': function (fieldCode) { showFieldClassificationEditor(fieldCode); },
  'audit.saveFieldClassification': function () { _saveFieldClassification(); },
  'audit.toggleFieldClassificationEnabled': function (fieldCode, currentEnabled, externalSendAllowed, isEconomicSecret) {
    toggleFieldClassificationEnabled(fieldCode, currentEnabled, externalSendAllowed, isEconomicSecret);
  },
  'audit.deleteFieldClassificationRow': function (fieldCode) { deleteFieldClassificationRow(fieldCode); },
  'audit.sfcToggleAll': function (on) { _sfcToggleAll(on); },
  'audit.applyInferredClassifications': function () { _applyInferredClassifications(); },
  // 新增态字段搜索下拉候选行（mousedown 抢在 blur 之前完成选中，语义同原内联）
  'audit.fcPickDict': function (code) { _fcPickDict(code); },

  // 审计日志
  'audit.showExternalAuditDetail': function (auditId) { showExternalAuditDetail(auditId); },
  'audit.verifyChain': function () { auditVerifyChain(); },
  // 原 auditSetPage(this) 从按钮 dataset 读取 pageVar/page；改为渲染时直接传值，函数签名同步简化
  'audit.setPage': function (pageVar, page) { auditSetPage(pageVar, page); },
  'audit.applyOpLogFilters': function () { applyOpLogFilters(); },
  'audit.exportOpLogCsv': function () { exportOpLogCsv(); },

  // 策略模板
  'audit.showCreateStrategyTemplateModal': function (id) { showCreateStrategyTemplateModal(id ? parseInt(id, 10) : 0); },
  'audit.createStrategyTemplate': function (id) { createStrategyTemplate(parseInt(id, 10) || 0); },
  'audit.confirmDeleteStrategyTemplate': function (id) { confirmDeleteStrategyTemplate(parseInt(id, 10)); },
  'audit.deleteStrategyTemplate': function (id) { deleteStrategyTemplate(parseInt(id, 10)); },
  'audit.toggleStrategyTemplateDetail': function (detailId) { toggleStrategyTemplateDetail(detailId); },
  'audit.openActivateTemplateModal': function (templateId, templateName) { openActivateTemplateModal(templateId, templateName); },
  'audit.openActivateTemplateModal2': function (taskType, taskTypeLabel) { openActivateTemplateModal2(taskType, taskTypeLabel); },
  'audit.doActivateForType': function (taskType) { _doActivateForType(taskType); },
  'audit.doActivateMultiTypes': function (templateId) { _doActivateMultiTypes(templateId); },
  'audit.deactivateForTaskType': function (taskType) { deactivateForTaskType(taskType); },
  // 原多语句内联：_stPage--/++ 紧跟整页重渲染
  'audit.stPagePrev': function () { _stPage--; renderAuditCenter(); },
  'audit.stPageNext': function () { _stPage++; renderAuditCenter(); },

  // 反哺语料库
  'audit.showAddKnowledgeDocModal': function () { showAddKnowledgeDocModal(); },
  'audit.loadCorpusStats': function () { _loadCorpusStats(); },
  'audit.recalcCorpusQualityScores': function () { _recalcCorpusQualityScores(); },
  'audit.saveCorpusQualityWeights': function () { _saveCorpusQualityWeights(); },
  'audit.showCorpusExportModal': function (kind) { _showCorpusExportModal(kind); },
  'audit.exportCorpusSFTWithMinScore': function () { _exportCorpusSFTWithMinScore(); },
  'audit.exportCorpusDPOWithMinScore': function () { _exportCorpusDPOWithMinScore(); },
  'audit.showCorpusDetail': function (corpusUuid) { showCorpusDetail(corpusUuid); },
  'audit.setCorpusPreference': function (corpusUuid, label) { _setCorpusPreference(corpusUuid, label); },
  // 原多语句内联：先关闭详情 Modal 再标记验证
  'audit.validateCorpusAndClose': function (corpusUuid) { closeModal(); _validateCorpusEntry(corpusUuid); },

  // 本地知识库
  'audit.previewKnowledgeDoc': function (docUuid) { previewKnowledgeDoc(docUuid); },
  'audit.deleteKnowledgeDoc': function (docUuid) { deleteKnowledgeDoc(docUuid); },
  'audit.saveKnowledgeDoc': function () { saveKnowledgeDoc(); },
  'audit.kdRetry': function () { _loadKnowledgeDocs(); },
  'audit.kdNav': function (delta) { _kdNavKnowledgeDocs(delta); },
});
