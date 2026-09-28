// ============================================================
// ML 服务监控中心 — 依赖: app.js 核心工具函数
// ============================================================

// ML 监控页面状态
var mlTrainStatusTimer = null;
// #24 目标反算异步任务：轮询定时器 + 运行中标志（状态驻留 ML 服务端，离开页面再回来可回看）
var _mlRevPollTimer = null;
var _mlRevJobRunning = false;

// ── 基础 / 高级 分层（降低门槛）──────────────────────────────────────────────
// 默认只显示工程师日常真用得上的 4 个 Tab（服务状态/训练历史/预测查询/增益矩阵）；
// 其余 7 个研究级 Tab（分析工具/反推推理/因果推断/特征谱系/RAG/实绩对照/What-if）
// 与训练高级旋钮（算法/链式多目标/物理基线）收进「高级分析」开关后面。
var _mlAdvancedMode = false;
var ML_BASIC_TABS = ['governance', 'status', 'history', 'predict', 'gainmatrix'];
var _mlGovernanceRows = [];
var _mlLastSamplingAdjustable = [];
var _mlDiscoverCandidateStore = [];
window.mlToggleAdvanced = function() {
  _mlAdvancedMode = !_mlAdvancedMode;
  // 关闭高级时若当前停留在高级 Tab，回落到服务状态
  if (!_mlAdvancedMode && ML_BASIC_TABS.indexOf(mlMonitorTab) === -1) mlMonitorTab = 'status';
  renderMLMonitor();
};

// #四.4(b)：从反算「目标未训练」错误卡片一键跳到「指标 Schema」配置（自动展开高级分析）
window.mlJumpToSchemaConfig = function() {
  _mlAdvancedMode = true;
  mlMonitorTab = 'schema';
  renderMLMonitor();
};

// #18/#25 P4b：当前选中工艺（池级操作上下文：训练状态/清空池/Schema 配置按此工艺路由）。
// 空串 = 默认工艺（needle_coke），向后兼容老行为。
var _mlCurrentProcessCode = '';

// ── 当前工艺显示名（UX 回显辅助，不影响路由逻辑）─────────────────────────────────
// 优先取下拉选中 option 文本，回退到 process_code 原码，再回退到默认说明文字。
function _mlCurrentProcessLabel() {
  var opt = document.querySelector('#mlProcessSelect option:checked');
  if (opt && opt.textContent && opt.textContent.trim()) return opt.textContent.trim();
  return _mlCurrentProcessCode || '默认（针状焦 needle_coke）';
}

// ── 字段代号 → 中文名 翻译：统一复用 app.js 全局工具（ensureFieldMeta/fieldLabel/fieldText/resolveField）──
// 下列薄封装保留本页历史调用名，内部直接委托给全局实现，避免重复维护字段字典缓存。
function _mlEnsureFieldMeta() { return ensureFieldMeta(); }
function _mlResolveField(code) { return resolveField(code); }
function _mlFieldLabel(code, opts) { return fieldLabel(code, opts); }
function _mlFieldText(code, opts) { return fieldText(code, opts); }

// V5.9-U6：机理公式只在人机展示层替换字段编码；候选对象/落库公式仍保留原 field_code。
// 最长编码优先，避免 `temp` 先替换后破坏 `temp_outlet`；未知字段安全回退原编码。
function _mlHumanizeMechanismText(raw, fieldCodes) {
  var out = String(raw == null ? '' : raw);
  var codes = Array.from(new Set((fieldCodes || []).filter(Boolean).map(String)))
    .sort(function(a, b) { return b.length - a.length; });
  codes.forEach(function(code) {
    var meta = _mlResolveField(code) || {};
    var name = meta.name && String(meta.name).trim() ? String(meta.name).trim() : code;
    out = out.split(code).join(name);
  });
  return out
    .replace(/\^2\b/g, '²')
    .replace(/\^3\b/g, '³');
}

// ── #19：已应用的「指标角色配置」本地回显 ──────────────────────────────────────
// ML 服务侧的 _schema_override 仅驻内存、不随重启持久化，前端重进页面无从回读已应用配置。
// 故在「应用配置」成功后把生效的 Schema 持久化到本地设置，重进页面 / 加载工艺指标时回显，
// 使单选钮、算法、链式开关、状态文案恢复到已应用状态（而非空白要求重配）。
var _ML_SCHEMA_SETTING_KEY = 'ml_schema_applied';
// 按工艺隔离回显键：每个工艺各存各的已应用 Schema，避免切工艺后串台回显。
// 空串=默认工艺（needle_coke）仍用原键 'ml_schema_applied'，兼容历史已存配置（与 pc__ 命名空间约定一致）。
function _mlSchemaSettingKey() {
  return _mlCurrentProcessCode ? (_ML_SCHEMA_SETTING_KEY + '__' + _mlCurrentProcessCode) : _ML_SCHEMA_SETTING_KEY;
}
async function _mlSaveAppliedSchema(snapshot) {
  try { await window.api.settingsControl.setPreference(_mlSchemaSettingKey(), JSON.stringify(snapshot || {})); } catch (e) { /* 设置写入失败不影响主流程 */ }
}
async function _mlLoadAppliedSchema() {
  try {
    var rawResult = await window.api.settingsControl.getPreference(_mlSchemaSettingKey());
    var raw = rawResult && rawResult.ok ? rawResult.data : rawResult;
    if (raw == null || raw === '') return null;
    var obj = (typeof raw === 'string') ? JSON.parse(raw) : raw;
    if (obj && (Array.isArray(obj.featureCols) || Array.isArray(obj.labelCols))) return obj;
    return null;
  } catch (e) { return null; }
}
// 进入「服务状态」时，若本地有已应用配置，立即在状态行回显（无需先点「加载工艺指标」）
async function _mlShowAppliedSchemaHint() {
  var statusEl = document.getElementById('mlSchemaStatus');
  if (!statusEl) return;
  var saved = await _mlLoadAppliedSchema();
  if (!saved) return;
  await _mlEnsureFieldMeta();
  statusEl.innerHTML = '';
  var fc = (saved.featureCols || []).length, lc = (saved.labelCols || []).length;
  var labelNames = (saved.labelCols || []).map(function(c) { return _mlFieldText(c, { unit: false }); }).join('、');
  var span = document.createElement('span');
  span.style.display = 'inline-flex';
  span.style.alignItems = 'center';
  span.style.gap = '4px';
  span.innerHTML = icon('check',{size:14,color:'var(--success)'}) + ' ' + t('当前已应用：{fc} 个输入特征，{lc} 个预测目标（点「加载工艺指标」可查看/调整）', { fc: fc, lc: lc });
  span.title = t('预测目标：') + labelNames;
  statusEl.appendChild(span);
}

// ── 页面入口 ──────────────────────────────────────────────────────────────────
async function renderMLMonitor() {
  var el = getPageContentEl();
  if (!el) return;
  await _mlEnsureFieldMeta();
  if (mlTrainStatusTimer) { clearInterval(mlTrainStatusTimer); mlTrainStatusTimer = null; }
  _mlStopReversePoll();   // #24：重渲整页时停反算轮询（reverse Tab 入场会按需重启）

  el.innerHTML =
    '<div class="page-container flex-col h-full">' +
    
    // 固定服务状态栏
    '<div id="mlServiceBar">' +
    gwPanel({
      title: t('ML 服务状态'),
      actions: '<button class="btn btn-outline btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.checkHealth') + ' id="btnMlCheck">' + icon('search',{size:14}) + t('检测') + '</button>' +
        '<button class="btn btn-primary btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.startService') + ' id="btnMlStart">' + icon('rocket',{size:14}) + t('启动服务') + '</button>' +
        '<button class="btn btn-outline btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.restartService') + ' id="btnMlRestart">' + icon('refresh',{size:14}) + t('重启服务') + '</button>' +
        '<button class="btn btn-outline btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.stopService') + ' id="btnMlStop" disabled title="' + t('停止 ML 服务后不自动拉起，需手动重启') + '">' + icon('square',{size:14}) + t('停止服务') + '</button>',
      body: '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">' +
          '<span id="mlServiceDot" style="display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--text-muted);flex-shrink:0"></span>' +
          '<span id="mlServiceLabel" style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('检测中…') + '</span>' +
          '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-left:8px">' + t('启动模式：') + '</span>' +
          '<span id="mlStartupModeInfo" style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('检测中…') + '</span>' +
        '</div>' +
        ''
    }) + '</div>' +
    // Tab 导航栏（基础 4 个常显；研究级 7 个仅「高级分析」开启时显示）
    '<div class="pm-tab-bar" style="margin-bottom:16px;display:flex;align-items:center;flex-wrap:wrap;gap:2px">' +
      '<button class="pm-tab-btn' + (mlMonitorTab === 'governance' ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'governance') + '>' + t('模型门') + '</button>' +
      '<button class="pm-tab-btn' + (mlMonitorTab === 'status'  ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'status') + '>' + t('服务状态') + '</button>' +
      '<button class="pm-tab-btn' + (mlMonitorTab === 'history' ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'history') + '>' + t('训练历史') + '</button>' +
      '<button class="pm-tab-btn' + (mlMonitorTab === 'predict' ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'predict') + '>' + t('预测查询') + '</button>' +
      '<button class="pm-tab-btn' + (mlMonitorTab === 'gainmatrix' ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'gainmatrix') + '>' + t('调整收益矩阵') + '</button>' +
      '<button class="btn btn-outline btn-sm" style="margin:0 6px;flex-shrink:0" ' + gwAction('ml.toggleAdvanced') + ' title="' + t('展开/收起因果推断、反推、机理发现等研究级分析功能') + '" data-research="true">' + (_mlAdvancedMode ? t('收起高级分析') : t('高级分析')) + '</button>' +
      (_mlAdvancedMode ?
        '<span style="width:1px;height:18px;background:var(--border);margin:0 6px;flex-shrink:0"></span>' +
        '<button class="pm-tab-btn' + (mlMonitorTab === 'schema' ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'schema') + '>' + t('指标 Schema') + '</button>' +
        '<button class="pm-tab-btn' + (mlMonitorTab === 'analysis' ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'analysis') + '>' + t('分析工具') + '</button>' +
        '<button class="pm-tab-btn' + (mlMonitorTab === 'reverse' ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'reverse') + '>' + t('目标反算') + '</button>' +
        '<button class="pm-tab-btn' + (mlMonitorTab === 'dag'     ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'dag') + ' title="' + t('因果关系分析（DAG/BBN）') + '">' + t('因果关系分析') + '</button>' +
        '<button class="pm-tab-btn' + (mlMonitorTab === 'lineage' ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'lineage') + '>' + t('数据来源链路') + '</button>' +
        '<button class="pm-tab-btn' + (mlMonitorTab === 'rag'        ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'rag') + '>' + t('RAG 向量库') + '</button>' +
        '<button class="pm-tab-btn' + (mlMonitorTab === 'performance' ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'performance') + '>' + t('实际效果对照') + '</button>' +
        '<button class="pm-tab-btn' + (mlMonitorTab === 'whatif'     ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'whatif') + ' title="' + t('假设推演：拖动滑块改变某项参数，看模型预测如何响应（What-if）') + '">' + t('敏感性分析') + '</button>' +
        '<button class="pm-tab-btn' + (mlMonitorTab === 'diagnosis'  ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'diagnosis') + ' title="' + t('勾选异常症状，沿因果网反向排序可能根因') + '">' + t('异常诊断') + '</button>'
        : '') +
    '</div>' +
    // Tab 内容区
    '<div class="data-panel flex-1 overflow-y-auto" style="padding:14px" id="mlTabContent"></div>' +
    '</div>';

  mlCheckHealth();
  mlCheckBundleStatus();
  _renderMlTabContent();

  // 初始化 tab 各自需要的数据
  if (mlMonitorTab === 'governance') {
    await mlRefreshModelGovernance();
  } else if (mlMonitorTab === 'status') {
    await mlRefreshTrainStatus();
    await mlRefreshReadiness();
    await mlLoadEquipmentLossSummary();
  } else if (mlMonitorTab === 'analysis') {
    mlLoadClusterInfo();
  } else if (mlMonitorTab === 'dag') {
    await mlDagLoadStatus();
  }
}

// ── Tab 切换 ──────────────────────────────────────────────────────────────────
window.mlSwitchTab = async function(tab) {
  _mlStopReversePoll();   // #24：切走时停旧轮询（切到反算 Tab 会由 _mlReverseTabOnEnter 按需重启）
  mlMonitorTab = tab;
  await _mlEnsureFieldMeta();
  // B7修复：通过 onclick 属性匹配而非 index，避免 querySelectorAll 返回顺序问题
  var buttons = document.querySelectorAll('.pm-tab-btn');
  buttons.forEach(function(btn) {
    var onclickStr = btn.getAttribute('onclick') || '';
    var isActive = onclickStr.indexOf("mlSwitchTab('" + tab + "')") >= 0;
    btn.className = 'pm-tab-btn' + (isActive ? ' pm-tab-active' : '');
  });
  _renderMlTabContent();
  if (tab === 'governance') {
    await mlRefreshModelGovernance();
  } else if (tab === 'status') {
    await mlRefreshTrainStatus();
    await mlRefreshReadiness();
    await mlLoadEquipmentLossSummary();
  } else if (tab === 'analysis') {
    mlLoadClusterInfo();
  } else if (tab === 'history') {
    await mlRefreshVersions();
    mlRefreshSampleClassStats();
  } else if (tab === 'dag') {
    await mlDagLoadStatus();
  } else if (tab === 'lineage') {
    mlLoadFeatureLineage();
  } else if (tab === 'rag') {
    mlLoadRagStatus();
  } else if (tab === 'diagnosis') {
    mlDiagLoadSymptoms();
  }
  // whatif: 由 _renderMlTabContent → mlWhatIfInit 初始化
};

function _renderMlTabContent() {
  var el = document.getElementById('mlTabContent');
  if (!el) return;
  if (mlMonitorTab === 'governance') {
    el.innerHTML = _buildModelGovernanceTabHtml();
  } else if (mlMonitorTab === 'status') {
    el.innerHTML = _buildStatusTabHtml();
    _mlShowAppliedSchemaHint();
    mlPopulateProcessSelect(); // #18/#25 P4b：填充工艺选择器
  } else if (mlMonitorTab === 'schema') {
    el.innerHTML = _buildSchemaTabHtml();
    window.mlUpdateValidationMode();
    mlPopulateProcessSelect();   // 填充工艺选择器（回显当前工艺）
    _mlShowAppliedSchemaHint();  // 回显该工艺已应用的 Schema
  } else if (mlMonitorTab === 'analysis') {
    el.innerHTML = _buildAnalysisToolsTabHtml();
    mlLoadClusterInfo();
  } else if (mlMonitorTab === 'history') {
    el.innerHTML = _buildHistoryTabHtml();
  } else if (mlMonitorTab === 'reverse') {
    el.innerHTML = _buildReverseTabHtml();
    mlPopulateReverseDropdowns();
    _mlReverseTabOnEnter();   // #24：渲染已有目标 chip + 重连在跑/已完成的反算任务
  } else if (mlMonitorTab === 'predict') {
    el.innerHTML = _buildPredictTabHtml();
    mlPopulateTaskDropdown();
  } else if (mlMonitorTab === 'dag') {
    el.innerHTML = _buildDagTabHtml();
  } else if (mlMonitorTab === 'lineage') {
    el.innerHTML = _buildLineageTabHtml();
    mlLoadFeatureLineage();
  } else if (mlMonitorTab === 'rag') {
    el.innerHTML = '<div id="ragStatusPanel"><div class="loading"><div class="spinner"></div><p>' + t('加载 RAG 状态…') + '</p></div></div>';
    mlLoadRagStatus();
  } else if (mlMonitorTab === 'performance') {
    el.innerHTML = '<div id="perfReportPanel"><div class="loading"><div class="spinner"></div><p>' + t('加载实绩对照数据…') + '</p></div></div>';
    mlLoadPerformanceReport();
  } else if (mlMonitorTab === 'whatif') {
    el.innerHTML = _buildWhatIfTabHtml();
    mlWhatIfInit();
  } else if (mlMonitorTab === 'gainmatrix') {
    el.innerHTML = _buildGainMatrixTabHtml();
    mlGainMatrixInit();
  } else if (mlMonitorTab === 'diagnosis') {
    el.innerHTML = _buildDiagnosisTabHtml();
    mlDiagLoadSymptoms();
  }
}

// ── Tab 1：服务状态 ───────────────────────────────────────────────────────────
function _buildStatusTabHtml() {
  return (
    // #18/#25 P4b：工艺选择器——训练状态/清空池/Schema 配置均按所选工艺隔离。
    gwPanel({
      title: t('当前工艺'),
      body: '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
        '<select id="mlProcessSelect" class="gw-select" ' + gwAction.on('change', 'ml.onProcessChange') + ' style="font-size:calc(12px * var(--font-scale));min-width:180px">' +
          '<option value="">' + t('默认（针状焦 needle_coke）') + '</option>' +
        '</select>' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('训练状态 / 清空数据池 / 指标角色配置 按所选工艺隔离生效') + '</span>' +
      '</div>'
    }) +
    gwPanel({
      title: t('能力就绪度'),
      actions: '<button class="btn btn-outline btn-sm" ' + gwAction('ml.refreshReadiness') + '>' + t('刷新') + '</button>',
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('算法可运行与生产证据充分分开判定；同一生产批次不会重复增加独立批次数') + '</div>' +
        '<div id="mlReadinessPanel"><div class="loading"><div class="spinner"></div><p>' + t('正在聚合能力证据…') + '</p></div></div>'
    }) +
    // 启动训练
    gwPanel({
      title: t('启动训练'),
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('选择数据来源训练 XGBoost 多目标回归模型') + '</div>' +
        '<div style="margin-bottom:8px;font-size:calc(11px * var(--font-scale));color:var(--text-muted);letter-spacing:0.5px">' + t('训练数据来源') + '</div>' +
        '<div class="form-row" style="gap:12px;margin-bottom:16px;flex-wrap:wrap">' +
          '<button class="btn btn-primary" ' + gwAction('ml.trainFromArchived') + ' id="btnTrainArchived">' + t('从已完成任务训练') + '</button>' +
          '<button class="btn btn-outline" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.pickAndTrainExcel') + ' id="btnTrainExcel">' + icon('chart',{size:14}) + t('选择 Excel 文件训练') + '</button>' +
          '<button class="btn btn-outline" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.exportTemplate') + ' id="btnExportTemplate">' + icon('download',{size:14}) + t('导出训练模板') + '</button>' +
          '<button class="btn btn-danger" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.clearData') + ' id="btnClearData">' + icon('trash',{size:14}) + t('清空数据池') + '</button>' +
        '</div>' +
        '<div style="padding:10px 14px;background:var(--bg-tertiary);border-left:3px solid var(--accent);border-radius:var(--radius-sm);font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.6">' +
          '<strong style="color:var(--accent)">' + t('训练流程：') + '</strong>' +
          '<span style="margin-left:8px">' + t('① 导出训练模板 → ② 填入历史样本数据 → ③ 选择 Excel 文件训练 → ④ 系统自动启动 XGBoost 训练') + '</span>' +
        '</div>' +
        '<div style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.6">' +
          '<span>' + t('有 DCS 历史 / 化验数据？先在「数据导入中心」导入历史库，再在任务录入时用「从历史库取时序」回填；任务走完闭环后才会进入「从已完成任务训练」。冷启动想直接训练，请用上方「导出训练模板 → 选择 Excel 文件训练」。') + '</span>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('ml.switchPage', 'page-data-gateway') + '>' + t('前往数据导入中心') + '</button>' +
        '</div>'
    }) +
    // 训练状态面板
    gwPanel({
      title: t('训练状态'),
      actions: '<button class="btn btn-outline btn-sm" ' + gwAction('ml.refreshTrainStatus') + '>' + t('刷新') + '</button>',
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('当前模型训练进度与质量指标') + '</div>' +
        '<div id="mlTrainStatus">' +
          '<div class="loading"><div class="spinner"></div><p>' + t('正在获取训练状态…') + '</p></div>' +
        '</div>'
    }) +
    // E2/T2-2：经济模块已下线（默认关）时「设备健康经济损失」整块面板不渲染
    ((typeof window.moduleEnabled !== 'function' || window.moduleEnabled('economics'))
      ? gwPanel({
          title: t('设备健康经济损失'),
          actions: '<button class="btn btn-outline btn-sm" ' + gwAction('ml.loadEquipmentLossSummary') + '>' + t('刷新') + '</button>',
          body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('按任务汇总设备退化代理量折算的每日经济损失') + '</div>' +
            '<div id="mlEquipmentLossPanel">' +
              '<div class="loading"><div class="spinner"></div><p>' + t('正在加载损失估算…') + '</p></div>' +
            '</div>'
        })
      : '') +
    // 指标角色配置已迁移到「高级分析 → 指标 Schema」独立 Tab（_buildSchemaTabHtml）。
    // 服务状态 Tab 仅保留日常高频内容（工艺选择 / 训练状态 / 启动训练）。
    ''
  );
}

function _mlUnwrapIpc(res) {
  if (res && typeof res === 'object' && 'ok' in res) return res.ok ? (res.data != null ? res.data : true) : null;
  return res;
}

function _mlColdStartStatusHtml(response) {
  if (!response || !response.ok || !response.data) {
    var errorCode = response && response.errorCode ? String(response.errorCode) : t('未知错误');
    return '<div class="data-panel" style="margin-bottom:10px;padding:12px;border-left:3px solid var(--danger)">' +
      '<b>' + escapeHtml(t('ML 冷启动状态暂不可用')) + '</b><div style="margin-top:5px;color:var(--text-secondary)">' +
      escapeHtml(t('读取真实配对数据或模型资格失败（{code}）；当前不能判断本厂数据积累状态。', { code: errorCode })) + '</div></div>';
  }
  var row = response.data;
  var state = row.state === 'onboarded' ? t('本厂模型已通过上岗门')
    : row.state === 'zero_data' ? t('本厂数据积累从 0 开始')
      : row.state === 'accumulating' ? t('本厂数据积累中') : t('ML 冷启动状态暂不可用');
  var color = row.state === 'onboarded' ? 'var(--success)' : row.state === 'unavailable' ? 'var(--danger)' : 'var(--warning)';
  var countLine = row.paired_sample_count == null || row.paired_batch_count == null
    ? t('真实工况＋化验配对统计不可用，不能按 0 条处理。')
    : t('已有 {samples} 条真实工况＋化验配对，覆盖 {batches} 个质量合格生产批次。', {
      samples: row.paired_sample_count, batches: row.paired_batch_count,
    });
  var thresholdLine = row.thresholds_frozen
    ? t('D1 上岗门槛：至少 {samples} 条、覆盖 {batches} 个批次、区间覆盖率不低于 {coverage}。', {
      samples: row.minimum_sample_count, batches: row.minimum_batch_count,
      coverage: Math.round(row.minimum_interval_coverage * 10000) / 100 + '%',
    })
    : t('D1 上岗门槛尚未冻结；系统不填默认数值，须待真实回测形成基线后由负责人冻结。');
  var reasonLabels = {
    ML_NO_QUALIFIED_MODEL: t('尚无通过本厂 D1 回测的已上岗模型'),
    ML_QUALIFICATION_INCOMPLETE: t('模型资格证据尚未完成'),
    ML_NON_PRODUCTION_MODEL: t('当前模型训练来源不是可核验的本厂生产数据'),
    ML_PRODUCTION_BACKTEST_INCOMPLETE: t('当前模型尚未通过本厂时间／批次回测门'),
    ML_MODEL_ELIGIBILITY_UNAVAILABLE: t('模型资格事实读取失败，暂不能判断是否已上岗'),
  };
  var explanation = row.state === 'onboarded'
    ? t('本厂模型已通过生产资格与 D1 回测门，可以参与正式分析。')
    : (reasonLabels[row.eligibility_reason_code] || t('在模型通过本厂上岗门之前，ML 不参与正式分析。'));
  var usage = row.state === 'onboarded'
    ? ''
    : '<div style="margin-top:5px;color:var(--text-secondary)">' + escapeHtml(t('在此之前，分析依据是规则和工艺知识。')) + '</div>';
  return '<div class="data-panel" style="margin-bottom:10px;padding:12px;border-left:3px solid ' + color + ';font-size:calc(12px * var(--font-scale));line-height:1.65">' +
    '<b style="color:' + color + '">' + escapeHtml(state) + '</b>' +
    '<div style="margin-top:5px">' + escapeHtml(countLine) + '</div>' +
    '<div>' + escapeHtml(thresholdLine) + '</div>' +
    '<div style="margin-top:5px;color:var(--text-secondary)">' + escapeHtml(explanation) + '</div>' + usage + '</div>';
}

async function mlRefreshReadiness() {
  var panel = document.getElementById('mlReadinessPanel');
  if (!panel) return;
  panel.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + t('正在聚合能力证据…') + '</p></div>';
  var processCode = _mlCurrentProcessCode || 'needle_coke';
  try {
    var capabilities = [
      { key: 'ml_train', label: t('ML 模型训练') },
      { key: 'mechanism', label: t('机理发现 (SINDy)') },
      { key: 'clustering', label: t('工况自动分群') }
    ];
    // 经 window._mlReadinessGetFn 间接调用：contextBridge 暴露的 window.api 是深冻结的，
    // 测试无法直接替身来构造"一张成功卡+多张失败卡混排"的场景验证 U3 等高/字号骨架。
    // 兜底分支必须写成**真实调用**而非取函数引用——`ipc-contract-check` 只把
    // `window.api.x.y(...)` 算作 renderer 消费者，取引用会让它被判成无消费者的 preload-only 暴露。
    var readinessGetOverride = window._mlReadinessGetFn;
    var readinessGetFn = readinessGetOverride || function (params) { return window.api.ml.readinessGet(params); };
    var activeModelId = null;
    var noActiveModel = false;
    var registryError = null;
    if (!readinessGetOverride) {
      // 就绪度阈值按模型版本隔离；先经过真实 modelRegistry:list IPC 找到该工艺
      // 当前 active 版本，再把它传入每一张卡。不能让 renderer 自己猜测或省略该 ID。
      var registryResponse = await window.api.modelRegistry.list(processCode);
      // 「查不动」和「确实没有已发布模型」必须分开报。`_mlUnwrapIpc` 对任何 ok:false
      // 一律返回 null（会话过期的 UNAUTHORIZED、库异常的 MODEL_REGISTRY_LIST_FAILED
      // 都在内），若把它并进 no_active_model，就是把一次调用失败改写成一句业务断言 ——
      // 正是本条要根治的毛病，不能换个位置再犯一遍。
      var registryRows = _mlUnwrapIpc(registryResponse);
      if (!Array.isArray(registryRows)) {
        registryError = (registryResponse && registryResponse.errorCode)
          ? String(registryResponse.errorCode) : 'MODEL_REGISTRY_LIST_FAILED';
      } else {
        var activeModel = registryRows.find(function (model) { return model && model.status === 'active'; });
        if (!activeModel) {
          noActiveModel = true;
        } else {
          activeModelId = Number(activeModel.id);
          // id 取不到正整数说明登记行本身异常，同样不是"没有模型"。
          if (!isFinite(activeModelId) || activeModelId <= 0) {
            activeModelId = null;
            registryError = 'MODEL_REGISTRY_INVALID_ID';
          }
        }
      }
    }
    var results = (registryError || noActiveModel)
      ? capabilities.map(function () {
        return { ok: true, data: registryError ? { registry_error: registryError } : { no_active_model: true } };
      })
      : await Promise.all(capabilities.map(function(capability) {
        var params = { process_code: processCode, capability: capability.key };
        if (activeModelId !== null) params.model_registry_id = activeModelId;
        return readinessGetFn(params);
      }));
    var coldStartResponse = null;
    if (!readinessGetOverride && window.api.ml.productionColdStartStatus) {
      try { coldStartResponse = await window.api.ml.productionColdStartStatus(processCode); }
      catch (coldStartError) { coldStartResponse = { ok: false, errorMsg: coldStartError && coldStartError.message }; }
    }
    // U3（TC64-READINESS-CARD）：三张卡片曾各写各的骨架（失败分支短一大截、字号继承
    // body 的 13px 而非同页其它面板用的 11/12px 档位），同行卡片明显大小不一。
    // 统一：卡片根节点走 flex 列布局撑满行高，字号一律走 font-scale 档位，
    // 失败分支复用同一骨架（标题行 + 状态行 + 明细占位）而不是塌缩成两行。
    // 卡片外层保持纯 block（grid item 本身不建立新的格式化上下文），flex 列布局挪到
    // 内层 wrapper（height:100%）——Chromium 对"grid item 自身又是 flex 容器"的
    // align-items:stretch 场合不总是把 stretch 后的行高传导给该 flex 容器自身的
    // used height，实测会退化成按内容自身高度渲染，三卡因此又不等高。外层保持 block
    // 可稳定拿到 grid 的 stretch 结果，内层 wrapper 显式 height:100% 再接手撑满。
    var html = '<div class="ml-readiness-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;align-items:stretch">';
    capabilities.forEach(function(capability, index) {
      var response = results[index];
      var row = response && response.ok ? response.data : null;
      var cardOpen = '<div class="data-panel ml-readiness-card" style="padding:12px;font-size:calc(12px * var(--font-scale))"><div style="display:flex;flex-direction:column;height:100%">';
      var cardClose = '</div></div>';
      if (!row) {
        html += cardOpen +
          '<div style="display:flex;justify-content:space-between;gap:8px;font-weight:600">' + escapeHtml(capability.label) + '<span style="color:var(--danger)">' + escapeHtml(t('就绪度暂不可用')) + '</span></div>' +
          '<div style="margin-top:8px;color:var(--text-secondary);line-height:1.65;font-size:calc(11px * var(--font-scale));flex:1">—</div>' +
        cardClose;
        return;
      }
      if (row.registry_error) {
        html += cardOpen +
          '<div style="display:flex;justify-content:space-between;gap:8px;font-weight:600"><span>' + escapeHtml(capability.label) + '</span><span style="color:var(--danger)">' + escapeHtml(t('模型登记读取失败')) + '</span></div>' +
          '<div style="margin-top:8px;color:var(--text-secondary);line-height:1.65;font-size:calc(11px * var(--font-scale));flex:1">' +
            escapeHtml(t('读不到模型登记（{code}），因此无法判断是否有已发布模型，也无法评估生产证据；请重试或联系管理员。', { code: row.registry_error })) +
          '</div>' +
        cardClose;
        return;
      }
      if (row.no_active_model) {
        html += cardOpen +
          '<div style="display:flex;justify-content:space-between;gap:8px;font-weight:600"><span>' + escapeHtml(capability.label) + '</span><span style="color:var(--text-muted)">' + escapeHtml(t('尚无已发布模型')) + '</span></div>' +
          '<div style="margin-top:8px;color:var(--text-secondary);line-height:1.65;font-size:calc(11px * var(--font-scale));flex:1">' +
            escapeHtml(t('该工艺尚无已发布模型，暂不能评估生产证据；请先在模型治理中激活正式模型。')) +
          '</div>' +
        cardClose;
        return;
      }
      var labels = Object.keys(row.verified_labels_by_target || {}).reduce(function(sum, key) {
        return sum + (parseInt(String(row.verified_labels_by_target[key]), 10) || 0);
      }, 0);
      var state = row.production_ready ? t('生产证据已就绪') : (row.runnable ? t('仅技术可运行') : t('未达到技术下限'));
      var color = row.production_ready ? 'var(--success)' : (row.runnable ? 'var(--warning)' : 'var(--text-muted)');
      var blockers = (row.quality_blockers || []).slice(0, 3).map(function(blocker) {
        return t(blocker.code) + ' ×' + blocker.count;
      });
      var actions = (row.next_actions || []).slice(0, 2).map(function(action) { return t(action.label); });
      html += cardOpen +
        '<div style="display:flex;justify-content:space-between;gap:8px;font-weight:600"><span>' + escapeHtml(capability.label) + '</span><span style="color:' + color + '">' + escapeHtml(state) + '</span></div>' +
        '<div style="margin-top:8px;color:var(--text-secondary);line-height:1.65;font-size:calc(11px * var(--font-scale));flex:1">' +
          escapeHtml(t('有效样本') + ' ' + row.effective_sample_count + ' · ' + t('独立批次') + ' ' + row.independent_batch_count) + '<br>' +
          escapeHtml(t('已核验标签') + ' ' + labels + ' · ' + t('时间跨度') + ' ' + row.time_span_days + ' ' + t('天')) + '<br>' +
          escapeHtml(t('原料域') + ' ' + row.raw_material_domain_count + ' · ' + t('工况域') + ' ' + row.operating_domain_count) +
          (blockers.length ? '<div style="margin-top:7px;color:var(--warning)">' + escapeHtml(blockers.join('；')) + '</div>' : '') +
          (actions.length ? '<div style="margin-top:7px;color:var(--text-muted)">' + escapeHtml(t('下一动作：') + actions.join('；')) + '</div>' : '') +
        '</div>' +
      cardClose;
    });
    panel.innerHTML = _mlColdStartStatusHtml(coldStartResponse) + html + '</div>';
  } catch (error) {
    panel.innerHTML = '<div style="color:var(--danger);padding:12px">' + escapeHtml(t('就绪度加载失败：') + (error.message || '')) + '</div>';
  }
}
window.mlRefreshReadiness = mlRefreshReadiness;

function _mlFmtLossMoney(v) {
  var n = parseFloat(String(v));
  if (!isFinite(n)) return '-';
  return 'CNY ' + n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

async function mlLoadEquipmentLossSummary(taskIdRaw) {
  var panel = document.getElementById('mlEquipmentLossPanel');
  if (!panel) return;
  // E2/T2-2：经济模块已下线（默认关）时该段不渲染，不是报错
  if (typeof window.moduleEnabled === 'function' && !window.moduleEnabled('economics')) { panel.innerHTML = ''; return; }
  panel.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + t('正在加载损失估算…') + '</p></div>';
  try {
    var tr = await window.api.task.list({ limit: 30, offset: 0 });
    var tasks = (tr && tr.tasks) ? tr.tasks : (Array.isArray(tr) ? tr : []);
    if (tasks.length === 0) {
      panel.innerHTML = gwEmpty({ icon: 'health', title: t('暂无任务可估算') });
      return;
    }
    var selectedId = parseInt(String(taskIdRaw || tasks[0].id), 10);
    if (!isFinite(selectedId)) selectedId = parseInt(String(tasks[0].id), 10);
    var rows = _mlUnwrapIpc(await window.api.econ.equipmentLoss(selectedId)) || [];
    var measured = rows.filter(function(r) { return parseFloat(String(r.dailyLossCny)) > 0; });
    measured.sort(function(a, b) { return parseFloat(String(b.dailyLossCny)) - parseFloat(String(a.dailyLossCny)); });
    var total = measured.reduce(function(sum, row) { return sum + parseFloat(String(row.dailyLossCny)); }, 0);
    var opts = tasks.map(function(task) {
      var id = parseInt(String(task.id), 10);
      return '<option value="' + id + '"' + (id === selectedId ? ' selected' : '') + '>' +
        escapeHtml('[' + (task.task_code || ('#' + id)) + '] ' + (task.task_name || '')) + '</option>';
    }).join('');
    var html = '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">' +
      '<select class="gw-select" style="min-width:260px" ' + gwAction.on('change', 'ml.loadEquipmentLossSummarySelect') + '>' + opts + '</select>' +
      '<span class="gw-tag tag-warning">' + icon('alert-triangle', { size: 12 }) + ' ' + t('估算') + '</span>' +
      '<span class="mono-num" style="font-weight:700;color:var(--color-status-warning)">' + escapeHtml(_mlFmtLossMoney(total)) + ' / ' + t('天') + '</span>' +
    '</div>';
    if (rows.length === 0) {
      html += gwEmpty({ icon: 'health', title: t('该任务暂无已绑定设备测点') });
    } else {
      html += '<div class="table-wrapper" style="max-height:220px;overflow:auto"><table class="gw-table w-full text-left"><thead><tr>' +
        '<th>' + t('设备') + '</th><th>' + t('退化代理') + '</th><th class="col-num">' + t('估计损失/天') + '</th><th>' + t('依据') + '</th></tr></thead><tbody>';
      rows.slice(0, 8).forEach(function(row) {
        var loss = parseFloat(String(row.dailyLossCny));
        var basis = (row.basis || []).slice(0, 2).join('；');
        html += '<tr>' +
          '<td class="mono">' + escapeHtml(row.node_code || '-') + '</td>' +
          '<td>' + escapeHtml(t(row.degradationKind || '健康偏移')) + '</td>' +
          '<td class="mono-num">' + (isFinite(loss) ? '<span style="color:var(--color-status-warning)">' + escapeHtml(_mlFmtLossMoney(loss)) + '</span>' : '<span class="text-gray-500">' + t('数据不足') + '</span>') + '</td>' +
          '<td><span class="gw-overflow-cell" tabindex="0" title="' + escapeHtml(basis) + '">' + escapeHtml(basis || '-') + '</span></td>' +
        '</tr>';
      });
      html += '</tbody></table></div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:8px">' +
          t('设备健康经济损失为本地估算，仅用于诊断排序；缺基线/缺系数时显示数据不足。') +
        '</div>';
    }
    panel.innerHTML = html;
  } catch (e) {
    panel.innerHTML = '<div style="color:var(--danger);padding:12px">' + escapeHtml(t('损失估算加载失败：') + (e.message || '')) + '</div>';
  }
}

// ── Tab：指标 Schema（#20 延伸：从「服务状态」拆出为高级分析独立页签）─────────────
// 日常走 ML 服务自动检测即可，手动配置角色是偶发的专家干预，故归入高级分析。
// 自带工艺选择器（复用 _mlCurrentProcessCode / mlOnProcessChange），与服务状态共享当前工艺。
function _buildSchemaTabHtml() {
  return (
    // 工艺选择器（与服务状态共用同一 id / 处理函数；同一时刻仅一个 Tab 在 DOM，无冲突）
    gwPanel({
      title: t('当前工艺'),
      body: '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
        '<select id="mlProcessSelect" class="gw-select" ' + gwAction.on('change', 'ml.onProcessChange') + ' style="font-size:calc(12px * var(--font-scale));min-width:180px">' +
          '<option value="">' + t('默认（针状焦 needle_coke）') + '</option>' +
        '</select>' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('指标角色配置按所选工艺隔离生效') + '</span>' +
        // 审查 P1-03（路线 A 口径）：模型粒度=工艺，同一工艺的全部产品/装置数据共训一个模型。
        '<span style="flex-basis:100%;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('注：模型按工艺隔离；同一工艺下不同产品/装置的数据将共训一个模型（一工艺一模型）。') + '</span>' +
      '</div>'
    }) +
    // Schema 配置卡（可视化指标选择器）
    gwPanel({
      title: t('指标角色配置'),
      actions: '<button class="btn btn-outline btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.loadSchemaMetrics') + ' id="btnLoadMetrics">' + icon('list',{size:14}) + t('加载工艺指标') + '</button>',
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('指定哪些指标作为模型输入（已知量），哪些作为预测目标（想知道的量）') + '</div>' +
        '<div style="padding:10px 14px;background:var(--bg-secondary);border-radius:6px;margin-bottom:14px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.6;display:flex;align-items:flex-start;gap:6px">' +
          icon('bulb',{size:14}) + '<span>' + t('<b>输入指标</b>（特征）：操作时<b>已知</b>的参数，如原料用量、温度、压力；<b>预测目标</b>（标签）：想让模型<b>预测</b>的结果，如产品收率、质量指标。<br><b>使用步骤</b>：① 点「加载工艺指标」→ ② 在表格中为<b>每个指标</b>点选右侧三个单选钮之一（输入特征 / 预测目标 / 不参与）→ ③ 点「应用配置」，下次训练即按此 Schema 生效。') + '</span>' +
        '</div>' +
        '<div id="mlSchemaPickerArea">' +
          gwEmpty({ icon: 'list', title: t('点击「加载工艺指标」从字段字典导入可选指标') }) +
        '</div>' +
        '<div class="gw-card" style="margin-top:12px;padding:12px;border:1px solid var(--border)">' +
          '<div style="font-weight:700;margin-bottom:8px">' + escapeHtml(t('验证与泛化边界')) + '</div>' +
          '<div style="display:grid;grid-template-columns:minmax(180px,1fr) minmax(160px,1fr) minmax(110px,0.45fr);gap:10px;align-items:end">' +
            '<label style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('验证模式')) +
              '<select id="mlValidationMode" class="gw-select" style="display:block;width:100%;margin-top:4px" ' + gwAction.on('change', 'ml.updateValidationMode') + '>' +
                '<option value="random_kfold">' + escapeHtml(t('随机 K 折')) + '</option><option value="group_batch">' + escapeHtml(t('按批次/组留出')) + '</option><option value="time_rolling">' + escapeHtml(t('按时间滚动')) + '</option><option value="time_rolling_batch">' + escapeHtml(t('按时间滚动并隔离批次')) + '</option>' +
              '</select></label>' +
            '<label id="mlValidationFieldWrap" style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('分组/时间字段')) +
              '<input id="mlValidationField" class="gw-input" style="display:block;width:100%;margin-top:4px" placeholder="' + escapeHtml(t('例如：batch_code 或 collected_at')) + '"></label>' +
            '<label style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('折数')) +
              '<input id="mlValidationFolds" class="gw-input mono-num" type="number" min="2" max="10" step="1" value="5" style="display:block;width:100%;margin-top:4px"></label>' +
          '</div>' +
          '<div id="mlValidationHelp" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6;margin-top:8px"></div>' +
        '</div>' +
        '<div style="display:flex;gap:12px;align-items:center;margin-top:12px;flex-wrap:wrap">' +
          '<span class="ml-adv-inline" style="display:' + (_mlAdvancedMode ? 'contents' : 'none') + '">' +
            '<label style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('算法') +
              '<select id="mlModelTypeSelect" class="gw-select" style="margin-left:6px;font-size:calc(12px * var(--font-scale))">' +
                '<option value="xgboost">XGBoost（' + t('梯度提升·默认') + '）</option>' +
                '<option value="pls">PLS（' + t('潜变量回归·适合强共线/小样本') + '）</option>' +
                '<option value="random_forest">Random Forest</option>' +
                '<option value="lightgbm">LightGBM</option>' +
              '</select>' +
            '</label>' +
            '<label style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);display:flex;align-items:center;gap:5px" ' +
              'title="' + t('开启后：目标按缺失率升序链式训练，前序目标的折外（OOF）预测作为后续目标的附加特征。适合产品质量指标间强相关的场景（如真密度↔CTE）。默认关闭。') + '">' +
              '<input type="checkbox" id="mlChainedTargets" style="width:auto;margin:0"> ' + t('链式多目标') +
            '</label>' +
            '<button class="btn btn-outline" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.configBaselines') + ' title="' + t('为预测目标配置物理基线（线性式）：ML 只学残差 y−基线，预测=基线+残差，OOD 越界时基线兜底') + '">' + icon('settings',{size:14}) + t('物理基线（灰箱）') + '</button>' +
          '</span>' +
          '<button class="btn btn-primary" ' + gwAction('ml.applySchemaFromPicker') + ' id="btnApplySchema">' + t('应用配置') + '</button>' +
          '<button class="btn btn-outline" ' + gwAction('ml.clearSchema') + ' title="' + t('清除手动 Schema，恢复由 ML 服务自动判定特征/标签列') + '">' + t('恢复自动检测') + '</button>' +
          '<span id="mlSchemaStatus" style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)"></span>' +
          '<span id="mlBaselineStatus" style="font-size:calc(11px * var(--font-scale));color:var(--primary,#3B82F6)"></span>' +
        '</div>' +
        (_mlAdvancedMode ?
          '<div style="margin-top:6px;font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6;display:flex;align-items:flex-start;gap:6px">' +
            icon('bulb',{size:13}) + '<span>' + t('<b>PLS</b>（偏最小二乘）为化工强共线、小样本、宽变量数据的化学计量学标准方法；同时启用 MSPC 多变量监控（T²/SPE 控制限 + 贡献图）。') + '</span>' +
          '</div>' : '') +
        '<div style="margin-top:10px;font-size:calc(11px * var(--font-scale));color:var(--text-muted);line-height:1.6">' +
          // V6.7 J29：原文写的是「ML 服务会在训练时自动推断」，而 G0 行业包平台化早已删掉
          // Python 侧那段回退（避免在非针状焦装置上误用针状焦字段）。真实行为是：**数据接入的
          // 入池路径由主进程按字段字典声明角色**，别的入口没有兜底。文案按真实行为改写。
          t('关于<b>默认角色</b>：从「数据接入」入池的训练（稳态窗确认、化验时滞配对）会<b>按字段字典自动声明角色</b>——产品/中间产物质量作为预测目标（标签），工艺/原料参数作为输入特征。手动「应用配置」后以你的设定为准；点「恢复自动检测」即清除手动设定、回到按字段字典判定。') +
        '</div>'
    }) +
    ''
  );
}

// ── Tab：分析工具（#20：从「服务状态」拆出，缩短主页面长度）─────────────────────
// 将【工况分群】【建议记录工况(主动采样)】【机理发现】三个分析功能聚合到独立 Tab，
// 功能逻辑完全不变（沿用 mlLoadClusterInfo / mlSuggestSampling / mlDiscoverInit）。
function _buildAnalysisToolsTabHtml() {
  return (
    // ADV-4：K-Means 工况分群信息卡
    gwPanel({
      title: t('工况分群信息'),
      icon: 'settings',
      actions: '<button class="btn btn-outline btn-sm" ' + gwAction('ml.loadClusterInfo') + '>' + t('刷新') + '</button>',
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('自动将历史样本分群，每个工况簇独立训练子模型，提升局部预测精度') + '</div>' +
        '<div id="mlClusterInfoArea">' +
          gwEmpty({ icon: 'activity', title: t('样本不足 300 条时不启用分群'), desc: t('达到条件后训练自动生成分群子模型') }) +
        '</div>'
    }) +
    // P5-4/G4：主动采样建议卡片「建议记录工况」
    gwPanel({
      title: t('建议记录工况'),
      icon: 'target',
      actions: '<select id="mlSamplingAcq" class="gw-select" style="font-size:calc(12px * var(--font-scale))" title="' + t('采集函数：EI=朝质量目标进步最快；纯探索=压缩模型不确定性最快；自动=区间宽+边缘度综合') + '">' +
            '<option value="auto">' + t('自动（区间宽+边缘度）') + '</option>' +
            '<option value="ei">EI（' + t('朝质量目标进步') + '）</option>' +
            '<option value="explore">' + t('纯探索（最大不确定性）') + '</option>' +
          '</select>' +
          '<button class="btn btn-primary btn-sm" ' + gwAction('ml.suggestSampling') + '>' + t('生成建议') + '</button>',
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('告诉你"下一批在哪个工况记录数据对模型最有价值"——数据贵，要有方向地积累') + '</div>' +
        '<div id="mlSamplingArea">' +
          gwEmpty({ icon: 'target', title: t('点「生成建议」获取采样建议'), desc: t('在可调参数（工艺类字段 safe_range）内拉丁超立方采样，按信息价值排序 Top-5；剔除越物理极限的组合') }) +
        '</div>'
    }) +
    // G5：符号回归机理发现卡片「机理发现」
    gwPanel({
      title: t('机理发现'),
      icon: 'flask',
      actions: '<button class="btn btn-outline btn-sm" ' + gwAction('ml.discoverInit') + '>' + t('加载字段') + '</button>',
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('从历史数据发现可读的经验关联式（如 y≈2·进料量+0.5·ln(温度)），工程师审核后可作灰箱基线/知识库条目') + '</div>' +
        '<div id="mlDiscoverArea">' +
          gwEmpty({ icon: 'flask', title: t('点「加载字段」开始机理发现'), desc: t('选目标与候选输入 → 运行 → 输出 1~3 个稀疏候选公式（LASSO/BIC，每式 ≤4 项，需 ML 在线、样本 ≥100）') }) +
        '</div>'
    })
  );
}

// ── Tab 2：训练历史 ───────────────────────────────────────────────────────────
function _buildHistoryTabHtml() {
  return (
    gwPanel({
      title: t('训练版本历史'),
      actions: '<button class="btn btn-outline btn-sm" ' + gwAction('ml.refreshVersions') + '>' + t('刷新') + '</button>',
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('最近 20 次训练记录，含样本数和 CV-R² 均值') + '</div>' +
        '<div id="mlVersionList">' +
          '<div class="loading"><div class="spinner"></div><p>' + t('加载中…') + '</p></div>' +
        '</div>'
    }) +
    // P2-T9：样本分层统计卡
    gwPanel({
      title: t('反馈样本分层'),
      icon: 'chart',
      actions: '<button class="btn btn-outline btn-sm" ' + gwAction('ml.refreshSampleClassStats') + '>' + t('刷新') + '</button>',
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('闭环反馈按采纳结果分为 A/B/C 三类，训练时按权重加权（C 类负样本权重最高）') + '</div>' +
        '<div id="mlSampleClassStats">' +
          '<div class="loading"><div class="spinner"></div><p>' + t('加载中…') + '</p></div>' +
        '</div>'
    })
  );
}

// ── Tab 3：反推推理 ───────────────────────────────────────────────────────────
function _buildReverseTabHtml() {
  var _revBody =
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:12px;padding:0 2px">' + t('当前工艺：') + escapeHtml(_mlCurrentProcessLabel()) + '</div>' +
      '<div style="padding:10px 14px;background:var(--bg-secondary);border-radius:6px;margin-bottom:16px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.8;display:flex;align-items:flex-start;gap:6px">' +
        icon('info',{size:14}) + '<span>' + t('<b>目标反算原理</b>：正向预测是「给参数 → 预测结果」，目标反算是「给期望结果 → 优化器自动找最优参数」。<br>第 ① 步设定想达到的目标值，第 ② 步选择允许调整的参数范围，然后点击开始反算。') + '</span>' +
      '</div>' +
      '<div style="font-weight:600;font-size:calc(13px * var(--font-scale));margin-bottom:10px">' + t('① 设定预测目标') + '</div>' +
      '<div id="mlReverseTargetArea">' +
        '<div style="display:flex;gap:10px;margin-bottom:8px;align-items:flex-end">' +
          '<div class="form-group" style="flex:2;margin:0">' +
            '<label class="form-label">' + t('目标指标') + '</label>' +
            '<select class="form-select" id="mlRevTargetField"><option value="">' + t('加载中…') + '</option></select>' +
          '</div>' +
          '<div class="form-group" style="flex:1;margin:0">' +
            '<label class="form-label">' + t('期望值') + '</label>' +
            '<input class="form-input" id="mlRevTargetValue" type="number" placeholder="' + t('如 93.5') + '">' +
          '</div>' +
          '<button class="btn btn-outline btn-sm" style="flex-shrink:0;height:36px" ' + gwAction('ml.addReverseTarget') + '>' + t('+ 添加') + '</button>' +
        '</div>' +
        '<div id="mlRevTargetList" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:4px"></div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('可预测目标来自字段字典中的「产品质量 / 中间产物」类字段（从下拉中选择）') + '</div>' +
      '</div>' +
      '<div style="font-weight:600;font-size:calc(13px * var(--font-scale));margin:14px 0 10px">' + t('② 可调参数范围（可选）') + '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:8px">' + t('不填则由模型自动使用训练数据的历史范围') + '</div>' +
      '<div id="mlRevConstraintArea">' +
        '<div style="display:flex;gap:10px;align-items:flex-end;margin-bottom:8px">' +
          '<div class="form-group" style="flex:2;margin:0">' +
            '<label class="form-label">' + t('参数字段') + '</label>' +
            '<select class="form-select" id="mlRevConstrField"><option value="">' + t('加载中…') + '</option></select>' +
          '</div>' +
          '<div class="form-group" style="flex:1;margin:0">' +
            '<label class="form-label">' + t('最小值') + '</label>' +
            '<input class="form-input" id="mlRevConstrMin" type="number" placeholder="' + t('下限') + '">' +
          '</div>' +
          '<div class="form-group" style="flex:1;margin:0">' +
            '<label class="form-label">' + t('最大值') + '</label>' +
            '<input class="form-input" id="mlRevConstrMax" type="number" placeholder="' + t('上限') + '">' +
          '</div>' +
          '<button class="btn btn-outline btn-sm" style="flex-shrink:0;height:36px" ' + gwAction('ml.addReverseConstraint') + '>' + t('+ 添加') + '</button>' +
        '</div>' +
        '<div id="mlRevConstraintList" style="display:flex;flex-direction:column;gap:4px;margin-bottom:4px"></div>' +
      '</div>' +
      // E2/T2-2：经济模块已下线（默认关）时「③ 经济目标寻优」整块不渲染
      ((typeof window.moduleEnabled !== 'function' || window.moduleEnabled('economics'))
        ? '<div style="font-weight:600;font-size:calc(13px * var(--font-scale));margin:14px 0 10px">' + t('③ 经济目标寻优（可选）') + '</div>' +
          '<div style="padding:10px 14px;background:var(--bg-secondary);border-radius:6px;margin-bottom:10px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
            t('以利润最大 / 能耗成本最低 / 成本最低为目标自动反推参数，无需设定目标值（经济系数取自工艺组态中心的字段经济标注，仅本地计算不出境）。第 ② 步的参数范围同样生效。寻优解须经规则引擎与物理验证二次校验后方可执行，本结果为工艺优化边际测算，不替代财务核算。') +
          '</div>' +
          '<div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;margin-bottom:4px">' +
            '<div class="form-group" style="flex:2;margin:0;min-width:180px">' +
              '<label class="form-label">' + t('经济目标') + '</label>' +
              '<select class="form-select" id="mlEconTargetMetric">' +
                '<option value="profit">' + t('利润最大化') + '</option>' +
                '<option value="energy">' + t('能耗成本最低') + '</option>' +
                '<option value="cost">' + t('成本最低') + '</option>' +
              '</select>' +
            '</div>' +
            '<div class="form-group" style="flex:1;margin:0;min-width:140px">' +
              '<label class="form-label">' + t('方案数') + '</label>' +
              '<select class="form-select" id="mlEconNumPareto">' +
                '<option value="1">' + t('单方案') + '</option>' +
                '<option value="3">' + t('Pareto 三方案（保守/均衡/激进）') + '</option>' +
              '</select>' +
            '</div>' +
            '<button class="btn btn-primary" id="btnEconOptimize" style="flex-shrink:0;height:36px;display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.runEconOptimize') + '>' + icon('trend-up',{size:14}) + t('开始经济寻优') + '</button>' +
          '</div>'
        : '') +
      '<div style="display:flex;gap:10px;margin-top:16px;padding-top:14px;border-top:1px solid var(--border);flex-wrap:wrap">' +
        '<button class="btn btn-primary" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.runReverseInferForm') + ' id="btnReverseInfer">' + icon('search',{size:14}) + t('开始反算（差分进化·精确）') + '</button>' +
        '<button class="btn btn-outline" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.runReverseInferForm', 'minimize') + ' id="btnReverseInfer2">' + icon('activity',{size:14}) + t('快速反算（L-BFGS-B）') + '</button>' +
        '<button class="btn btn-success" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.runParetoInfer') + ' id="btnReverseInferPareto" title="' + t('运行三种策略权重，返回保守/平衡/激进多目标权衡方案') + '">' + icon('flask',{size:14}) + t('多目标权衡反算') + '</button>' +
        '<button class="btn btn-outline" ' + gwAction('ml.clearReverseForm') + ' style="margin-left:auto">' + t('清空') + '</button>' +
      '</div>';
  return (
    gwPanel({
      title: t('目标反算（按目标倒推参数）'),
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('设定想要达到的产品目标，模型自动反算最佳操作参数配置') + '</div>' + _revBody
    }) +
    '<div id="mlReverseResult">' + gwEmpty({ icon: 'refresh', title: t('设定目标值后点击开始反算') }) + '</div>'
  );
}

// ── Tab 4：预测查询 ───────────────────────────────────────────────────────────
function _buildPredictTabHtml() {
  return (
    gwPanel({
      title: t('预测结果查询'),
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('查看指定任务的 ML 预测（含置信区间）、各因素影响度和漂移检测') + '</div>' +
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:12px;padding:0 2px">' + t('当前工艺：') + escapeHtml(_mlCurrentProcessLabel()) + '</div>' +
        '<div class="form-row" style="margin-bottom:16px">' +
          '<div class="form-group" style="flex:2"><label class="form-label">' + t('选择任务') + '</label>' +
          '<select class="form-select" id="mlTaskId"><option value="">' + t('加载中…') + '</option></select></div>' +
          '<div class="form-group" style="align-self:flex-end">' +
          '<button class="btn btn-primary" ' + gwAction('ml.queryMLResult') + '>' + t('查询') + '</button></div>' +
        '</div>' +
        '<div id="mlResult">' + gwEmpty({ icon: 'activity', title: t('选择任务后点击查询 ML 预测结果') }) + '</div>'
    })
  );
}

// ── 下拉数据填充（替代手填字段编码/任务ID）──────────────────────────────────────
// 按 field_category 把字段字典分组为 <optgroup>，priorityCats 指定靠前展示的分组顺序
function _mlBuildFieldOptgroups(fields, priorityCats, allowedCats) {
  var catLabel = { process: t('工艺参数'), raw_material: t('原料质量'), intermediate: t('中间产物'), product: t('产品质量') };
  var byCat = {};
  fields.forEach(function(f) {
    var cat = f.field_category || 'process';
    if (allowedCats && allowedCats.indexOf(cat) < 0) return;
    if (!byCat[cat]) byCat[cat] = [];
    byCat[cat].push(f);
  });
  // 先按优先分类顺序，再追加其余分类
  var order = priorityCats.slice();
  Object.keys(byCat).forEach(function(c) { if (order.indexOf(c) < 0) order.push(c); });
  var html = '';
  order.forEach(function(cat) {
    var list = byCat[cat];
    if (!list || !list.length) return;
    html += '<optgroup label="' + escapeHtml(catLabel[cat] || cat) + '">';
    list.forEach(function(f) {
      var unit = f.unit ? '（' + f.unit + '）' : '';
      html += '<option value="' + escapeHtml(f.field_code) + '">' +
        escapeHtml((f.field_name || f.field_code) + unit) + '　[' + escapeHtml(f.field_code) + ']</option>';
    });
    html += '</optgroup>';
  });
  return html;
}

// 反推推理：填充「目标指标」（产品/中间产物优先）与「参数字段」（工艺/原料优先）下拉
window.mlPopulateReverseDropdowns = async function() {
  var targetEl = document.getElementById('mlRevTargetField');
  var constrEl = document.getElementById('mlRevConstrField');
  if (!targetEl && !constrEl) return;
  try {
    var dictRes = await window.api.dict.listFields();
    var fields = (dictRes && dictRes.data) ? dictRes.data : (Array.isArray(dictRes) ? dictRes : []);
    if (!fields.length) {
      var emptyOpt = '<option value="">' + t('字段字典为空，请先在「工艺组态中心」绑定测点') + '</option>';
      if (targetEl) targetEl.innerHTML = emptyOpt;
      if (constrEl) constrEl.innerHTML = emptyOpt;
      return;
    }
    if (targetEl) {
      targetEl.innerHTML = '<option value="">' + t('— 请选择目标指标 —') + '</option>' +
        _mlBuildFieldOptgroups(fields, ['product', 'intermediate'], ['product', 'intermediate']);
    }
    if (constrEl) {
      constrEl.innerHTML = '<option value="">' + t('— 请选择可调参数 —') + '</option>' +
        _mlBuildFieldOptgroups(fields, ['process', 'raw_material'], ['process', 'raw_material']);
    }
  } catch (e) {
    var errOpt = '<option value="">' + t('加载字段失败：') + escapeHtml(e.message || '') + '</option>';
    if (targetEl) targetEl.innerHTML = errOpt;
    if (constrEl) constrEl.innerHTML = errOpt;
  }
};

// 预测查询：填充「选择任务」下拉（按创建时间倒序，显示 任务编码 · 名称）
window.mlPopulateTaskDropdown = async function() {
  var el = document.getElementById('mlTaskId');
  if (!el) return;
  try {
    var result = await window.api.task.list({ limit: 500 });
    var tasks = result && result.tasks ? result.tasks : (Array.isArray(result) ? result : []);
    if (!tasks.length) {
      el.innerHTML = '<option value="">' + t('暂无任务') + '</option>';
      return;
    }
    var typeLabels = { target_achievement: t('目标达成'), current_optimization: t('当前优化'), raw_material_reverse: t('原料反推'), process_reverse: t('工艺反推'), review_diagnosis: t('复盘诊断') };
    var html = '<option value="">' + t('— 请选择任务 —') + '</option>';
    tasks.forEach(function(t) {
      var tl = typeLabels[t.task_type] || t.task_type || '';
      html += '<option value="' + t.id + '">' +
        escapeHtml((t.task_code || ('#' + t.id)) + ' · ' + (t.task_name || '') + (tl ? '（' + tl + '）' : '')) +
        '</option>';
    });
    el.innerHTML = html;
  } catch (e) {
    el.innerHTML = '<option value="">' + t('加载任务失败：') + escapeHtml(e.message || '') + '</option>';
  }
};

// ── #18/#25 P4b：工艺选择器 ────────────────────────────────────────────────────
// 填充工艺下拉（默认工艺 + process_defs 列表），回显当前选中。
async function mlPopulateProcessSelect() {
  var sel = document.getElementById('mlProcessSelect');
  if (!sel) return;
  try {
    var r = await window.api.graph.listProcesses();
    var procs = (r && r.ok && Array.isArray(r.data)) ? r.data : (Array.isArray(r) ? r : []);
    var opts = '<option value="">' + t('默认（针状焦 needle_coke）') + '</option>';
    procs.forEach(function(p) {
      // 默认工艺 needle_coke 已由首项覆盖，避免重复
      if (p.process_code === 'needle_coke') return;
      var selAttr = (_mlCurrentProcessCode === p.process_code) ? ' selected' : '';
      opts += '<option value="' + escapeHtml(p.process_code) + '"' + selAttr + '>' + escapeHtml(p.process_name || p.process_code) + '</option>';
    });
    sel.innerHTML = opts;
    // P3-03：若部署中并无 needle_coke 工艺、却仍默认落「默认（needle_coke）」空项，
    //   会让用户误看一个不存在工艺的空池/错池。此时自动选中首个真实工艺，杜绝静默错工艺。
    if (!_mlCurrentProcessCode) {
      var hasNeedleCoke = procs.some(function(p) { return p.process_code === 'needle_coke'; });
      var firstReal = procs.find(function(p) { return p.process_code && p.process_code !== 'needle_coke'; });
      if (!hasNeedleCoke && firstReal) {
        _mlCurrentProcessCode = firstReal.process_code;
        sel.value = _mlCurrentProcessCode;
        if (typeof window.mlOnProcessChange === 'function') { window.mlOnProcessChange(_mlCurrentProcessCode); return; }
      }
    }
    sel.value = _mlCurrentProcessCode || '';
  } catch (e) { /* 列表加载失败保留默认项 */ }
}

// 工艺切换：刷新训练状态 + 重置 Schema 选择器（避免跨工艺指标残留）。
window.mlOnProcessChange = async function(val) {
  _mlCurrentProcessCode = val || '';
  var area = document.getElementById('mlSchemaPickerArea');
  if (area) {
    area.innerHTML = '<div class="empty-state" style="padding:20px"><p>' + t('点击「加载工艺指标」从字段字典导入可选指标') + '</p></div>';
    area.removeAttribute('data-item-keys');
  }
  var schemaStatus = document.getElementById('mlSchemaStatus');
  if (schemaStatus) schemaStatus.textContent = '';
  // 切换工艺后回显「该工艺」已应用的 Schema（每工艺独立，无则保持空白）
  await _mlShowAppliedSchemaHint();
  await mlRefreshTrainStatus();
  await mlRefreshReadiness();
};

// ── 训练状态刷新 ──────────────────────────────────────────────────────────────
async function mlRefreshTrainStatus() {
  var statusEl = document.getElementById('mlTrainStatus');
  if (!statusEl) {
    if (mlTrainStatusTimer) { clearInterval(mlTrainStatusTimer); mlTrainStatusTimer = null; }
    return;
  }
  try {
    var s = await window.api.ml.trainStatus(_mlCurrentProcessCode || undefined);
    var statusColor = { idle: 'var(--text-secondary)', training: 'var(--primary)', done: 'var(--success)', failed: 'var(--danger)' }[s.status] || 'var(--text)';
    var statusLabel = { idle: t('空闲'), training: t('训练中'), done: t('已完成'), failed: t('失败') }[s.status] || s.status;
    // V6.7 J81：随包出厂模型在"本机没训练过、也没走完注册链"时按**尚未训练**呈现。
    // 主进程已把 model_loaded / sample_count / metrics 一并压制（判据在那一层，界面不做本地推断），
    // 这里只负责把状态说成人话——「空闲」会让人以为是"训练完了正闲着"。
    var _mlFactory = s.factory_model && s.factory_model.suppress ? s.factory_model : null;
    if (_mlFactory) statusLabel = t('尚未训练');
    var mlAvailBadge = s.ml_available
      ? '<span class="tag tag-done">' + t('XGBoost 已安装') + '</span>'
      : '<span class="tag tag-failed">' + t('XGBoost 未安装') + '</span>';

    var html = '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:10px">' + t('当前工艺：') + escapeHtml(_mlCurrentProcessLabel()) + '</div>' +
      '<div class="detail-grid" style="margin-bottom:12px">' +
      '<div class="detail-item"><div class="label">' + t('ML 依赖') + '</div><div class="value">' + mlAvailBadge + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('模型状态') + '</div><div class="value" style="color:' + statusColor + '">' + statusLabel + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('数据池样本') + '</div><div class="value">' + escapeHtml(s.sample_count) + ' ' + t('条') + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('已训练目标') + '</div><div class="value">' + (s.targets && s.targets.length ? s.targets.length + ' ' + t('个') : t('无')) + '</div></div>' +
    '</div>';

    if (_mlFactory) {
      // 说清三件事：现在为什么是空的、目录里那套模型是什么、下一步该做什么。
      html += '<div style="margin-bottom:12px;padding:10px 12px;border:1px solid var(--border);'
        + 'border-radius:var(--radius-sm);background:var(--bg-tertiary);font-size:calc(12px * var(--font-scale));line-height:1.7">'
        + '<div style="color:var(--text-primary);margin-bottom:4px">' + escapeHtml(_mlFactory.reason) + '</div>'
        + (_mlFactory.bundled_data_origin === 'SYNTHETIC_DEMO'
          ? '<div style="color:var(--warning,#b7791f);margin-bottom:4px">' + t('随包模型信任来源：合成演示数据；真实客户预测资格：禁止') + '</div>'
          : '')
        + '<div style="color:var(--text-secondary)">' + escapeHtml(_mlFactory.next_step) + '</div>'
        + '</div>';
    }

    if (s.status === 'training') {
      html += '<div style="margin-bottom:8px">' +
        '<div style="display:flex;justify-content:space-between;margin-bottom:4px">' +
          '<span style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(s.message || '') + '</span>' +
          '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--primary)">' + escapeHtml(s.progress) + '%</span>' +
        '</div>' +
        '<div style="height:6px;background:var(--border);border-radius:3px;overflow:hidden">' +
          // 问题#9：训练进度条加 barber-pole 流动动画（整卡每 2s 重渲染会重建元素，
          // 单靠 transition:width 无法体现动画，故用持续滚动的条纹背景表达"正在训练"）
          '<div class="ml-train-bar" style="height:100%;width:' + s.progress + '%"></div>' +
        '</div>' +
      '</div>';
    } else if (s.message) {
      html += '<div style="font-size:calc(13px * var(--font-scale));color:' + statusColor + ';margin-bottom:8px">' + escapeHtml(s.message) + '</div>';
    }

    // 训练指标（含 K-Fold CV 均值 ± 标准差）
    if (s.metrics && Object.keys(s.metrics).length > 0) {
      var _metricsRows = [];
      var _metricsValidationMode = null;
      Object.entries(s.metrics).forEach(function(entry) {
        var target = entry[0]; var m = entry[1];
        if (!_metricsValidationMode && m && m.validation_mode) _metricsValidationMode = m.validation_mode;
        var r2 = typeof m.r2 === 'number' ? m.r2 : parseFloat(m.r2);
        var r2Std = m.r2_std !== undefined ? parseFloat(m.r2_std) : 0;
        var maeStd = m.mae_std !== undefined ? parseFloat(m.mae_std) : 0;
        var r2Color, r2Label;
        if (r2 >= 0.9) { r2Color = 'var(--success)'; r2Label = t('优秀'); }
        else if (r2 >= 0.7) { r2Color = 'var(--warning)'; r2Label = t('良好'); }
        else { r2Color = 'var(--danger)'; r2Label = t('较差'); }
        _metricsRows.push({ target: target, mae: m.mae, maeStd: maeStd, r2: r2, r2Std: r2Std, r2Color: r2Color, r2Label: r2Label, cv_folds: m.cv_folds, samples: m.samples });
      });
      var _metricsValidation = { mode: _metricsValidationMode || 'random_kfold' };
      html += '<div class="section-title" style="margin-bottom:4px">' + escapeHtml(t('模型指标（{mode} 验证）', { mode: _mlValidationModeLabel(_metricsValidation.mode) })) + '</div>' +
        '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-bottom:8px">' + escapeHtml(_mlValidationDescription(_metricsValidation)) + ' ' + escapeHtml(t('R² 评级：≥0.9 优秀；≥0.7 良好；<0.7 较差。R²±σ 表示各验证折均值与标准差')) + '</div>';
      html += gwDataTable({
        columns: [
          { key: 'target', label: t('目标'), render: function(r) { return _mlFieldLabel(r.target); } },
          { key: 'mae', label: 'MAE ± σ', mono: true, render: function(r) {
            return fmtNum(r.mae, { decimals: 4 }) + (r.maeStd > 0 ? '<span style="color:var(--text-muted)">±' + fmtNum(r.maeStd, { decimals: 4 }) + '</span>' : '');
          }},
          { key: 'r2', label: 'R² ± σ', mono: true, render: function(r) {
            return '<span style="font-weight:600;color:' + escapeHtml(r.r2Color) + '">' + fmtNum(r.r2, { decimals: 4 }) + '</span>' +
              (r.r2Std > 0 ? '<span style="color:var(--text-muted)">±' + fmtNum(r.r2Std, { decimals: 4 }) + '</span>' : '');
          }},
          { key: 'cv_folds', label: t('CV折数'), mono: true, align: 'center', render: function(r) { return String(r.cv_folds || 1); } },
          { key: 'r2Label', label: t('评级'), align: 'center', render: function(r) {
            return '<span style="font-size:calc(10px * var(--font-scale));font-weight:600;color:' + escapeHtml(r.r2Color) + '">' + escapeHtml(r.r2Label) + '</span>';
          }},
          { key: 'samples', label: t('样本'), mono: true }
        ],
        rows: _metricsRows,
        opts: { minWidth: 600 }
      });
      // R53：上表是历史全部样本混在一起的数；再给一段按新旧切开的分层视图。
      html += _mlWindowedMetricsSection(s.metrics);
    }

    statusEl.innerHTML = html;

    // 训练互斥锁——训练进行中禁用所有训练操作按钮（含导出模板），由轮询统一裁决
    var isTraining = (s.status === 'training');
    _mlSetTrainingLock(isTraining);
    // 训练结束时恢复按钮原始文案（发起训练时改成了"训练中…"）
    if (!isTraining) {
      var _b1 = document.getElementById('btnTrainArchived');
      if (_b1 && _b1.textContent !== t('从已完成任务训练')) _b1.textContent = t('从已完成任务训练');
      var _b2 = document.getElementById('btnTrainExcel');
      if (_b2) { var _b2expected = t('选择 Excel 文件训练'); if (_b2.textContent !== _b2expected) _b2.innerHTML = icon('chart',{size:14}) + ' ' + _b2expected; }
    }

    // 根据状态调整轮询频率
    if (mlTrainStatusTimer) { clearInterval(mlTrainStatusTimer); mlTrainStatusTimer = null; }
    if (s.status === 'training') {
      mlTrainStatusTimer = setInterval(mlRefreshTrainStatus, 2000);
    } else {
      mlTrainStatusTimer = setInterval(mlRefreshTrainStatus, 30000);
    }
  } catch (e) {
    if (statusEl) {
      statusEl.innerHTML = gwEmpty({ icon: 'alert', title: t('ML 服务未启动或不可达') });
    }
    if (mlTrainStatusTimer) { clearInterval(mlTrainStatusTimer); mlTrainStatusTimer = null; }
    _mlUpdateServiceOffline();
  }
}

// ── ADV-4：工况分群信息加载 ──────────────────────────────────────────────────
// P5-4/G4：主动采样建议
window.mlSuggestSampling = async function() {
  var area = document.getElementById('mlSamplingArea');
  if (!area) return;
  await _mlEnsureFieldMeta();
  var acq = (document.getElementById('mlSamplingAcq') || {}).value || 'auto';
  area.innerHTML = '<div class="loading" style="padding:16px"><div class="spinner"></div><p>' + t('生成采样建议中…（需 ML 服务在线、已训练模型）') + '</p></div>';
  try {
    var r = await window.api.ml.suggestSampling({
      acquisition: acq,
      topK: 5,
      processCode: _mlCurrentProcessCode || 'needle_coke'
    });
    if (r && r.ok === false && r.errorCode === 'FEATURE_NOT_LICENSED') {
      area.innerHTML = '<div style="padding:16px;background:color-mix(in srgb, var(--warning) 10%, transparent);border:1px solid var(--warning,#f59e0b);border-radius:6px;font-size:calc(12px * var(--font-scale));display:flex;align-items:flex-start;gap:6px">' +
        icon('lock',{size:14}) + '<span>' + t('「主动采样建议」为高级功能，当前许可证未授权。请在「系统设置 → 许可证」升级后使用。') + '</span></div>';
      return;
    }
    var d = (r && r.ok) ? r.data : null;
    if (!d || !d.ok) { area.innerHTML = '<div style="color:var(--danger);padding:16px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(gwApiErr(d, gwApiErr(r, t('生成失败')))) + '</div>'; return; }
    var sugg = d.suggestions || [];
    if (sugg.length === 0) {
      area.innerHTML = '<div style="color:var(--text-muted);padding:16px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(d.note || t('无可用建议')) + '</div>';
      return;
    }
    var acqLabel = { ei: 'EI（' + t('朝质量目标进步') + '）', explore: t('纯探索（最大不确定性）'), interval_ood: t('区间宽+边缘度'), none: '—' }[d.acquisition_used] || d.acquisition_used;
    _mlLastSamplingAdjustable = (d.adjustable || []).slice(0, 8);
    // #23①：用户选了 EI/纯探索但因数据不足回退 interval_ood 时，显式说明（否则"选了纯探索却同结果"无从解释）
    var fallbackNote = d.fallback_reason
      ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--warning,#f59e0b);margin-bottom:6px;display:flex;align-items:flex-start;gap:4px">' +
          icon('info', { size: 12 }) + '<span>' + t('采集函数已回退：') + escapeHtml(d.fallback_reason) + '</span></div>'
      : '';
    var rows = sugg.map(function(s, i) {
      var comboHtml = Object.keys(s.combo).map(function(k) { return _mlFieldLabel(k, { unit: false }) + '=' + s.combo[k]; }).join('，');
      var comboText = Object.keys(s.combo).map(function(k) { return _mlFieldText(k, { unit: false }) + '=' + s.combo[k]; }).join('，');
      var why = (s.gp_std != null) ? (t('GP 不确定性') + ' σ=' + s.gp_std + (s.gp_mean != null ? '，' + t('预测') + ' ' + s.gp_mean : ''))
        : (s.interval_width != null ? (t('区间宽') + ' ' + s.interval_width + (s.predicted_value != null ? '，' + t('预测') + ' ' + s.predicted_value : '')) : ('score ' + s.score));
      var note = t('历史相似工况建议组合：') + comboText + '（' + why + '）';
      return '<tr>' +
        '<td class="mono" style="text-align:center">' + (i + 1) + '</td>' +
        '<td style="font-size:calc(11px * var(--font-scale))">' + comboHtml + '</td>' +
        '<td class="mono" style="text-align:right">' + escapeHtml(s.score) + '</td>' +
        '<td style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(why) + '</td>' +
        '<td style="text-align:center"><button class="btn btn-outline btn-xs" ' + gwAction('ml.samplingCreateTask', note) + '>' + t('按此创建任务') + '</button></td>' +
      '</tr>';
    }).join('');
    area.innerHTML =
      fallbackNote +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:6px">' +
        t('采集函数：') + escapeHtml(acqLabel) + ' · ' + t('候选 {n} 个 · 可调字段 {m} 个', { n: d.n_candidates, m: (d.adjustable || []).length }) +
        '<button class="btn btn-outline btn-xs" style="margin-left:8px" ' + gwAction('ml.samplingExportPlan') + '>' + t('导出试验表 CSV') + '</button>' +
      '</div>' +
      '<table class="gw-table w-full text-left"><thead><tr>' +
        '<th style="text-align:center">#</th><th>' + t('建议工况组合') + '</th><th style="text-align:right">' + t('信息价值') + '</th><th>' + t('为什么') + '</th><th></th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table>';
  } catch (e) { area.innerHTML = '<div style="color:var(--danger);padding:16px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('生成失败：') + (e.message || '')) + '</div>'; }
};

window.mlSamplingExportPlan = function() {
  var fields = (_mlLastSamplingAdjustable || []).slice(0, 4);
  if (fields.length < 2) {
    showToast(t('至少需要 2 个可调字段才能生成试验表'), 'warning');
    return;
  }
  var defaults = fields.join(',');
  showPromptModal(
    t('输入 2-4 个字段编码，用逗号分隔；系统将按字段安全区间生成 3 水平正交/拉丁超立方 CSV。'),
    defaults,
    async function(value) {
      var codes = String(value || '').split(',').map(function(s) { return s.trim(); }).filter(Boolean).slice(0, 4);
      if (codes.length < 2) { showToast(t('至少需要 2 个字段'), 'warning'); return; }
      try {
        var r = await window.api.ml.exportExperimentPlanCsv({ fields: codes.map(function(code) { return { field_code: code, levels: 3 }; }), maxRows: 100 });
        if (r && r.ok && r.data && r.data.canceled) { showToast(t('已取消'), 'warning'); return; }
        if (r && r.ok) {
          showToast(t('试验表已导出：{n} 行', { n: r.data.rowCount }), 'success');
        } else {
          showToast(gwApiErr(r, t('导出失败')), 'error');
        }
      } catch (e) {
        showToast(t('导出失败：') + gwApiErr(e, t('未知错误')), 'error');
      }
    },
    defaults
  );
};

// 「按此创建任务」：切到任务中心并预填创建任务弹窗的备注
window.mlSamplingCreateTask = function(note) {
  note = String(note == null ? '' : note);
  window._mlSamplingTaskNote = note;
  if (typeof switchPage === 'function') switchPage('page-task-center');
  setTimeout(function() {
    if (typeof showCreateTaskModal === 'function') {
      showCreateTaskModal();
      setTimeout(function() {
        var ta = document.getElementById('ctNote') || document.getElementById('taskNote') || document.querySelector('#globalModal textarea');
        if (ta) { ta.value = note; ta.dispatchEvent(new Event('input')); }
      }, 150);
    }
  }, 200);
};

// G5：机理发现——加载字段选择器
window.mlDiscoverInit = async function() {
  var area = document.getElementById('mlDiscoverArea');
  if (!area) return;
  area.innerHTML = '<div class="loading" style="padding:12px"><div class="spinner"></div><p>' + t('加载字段…') + '</p></div>';
  try {
    await _mlEnsureFieldMeta();
    var r = await window.api.dict.listFields();
    var fields = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
    var targets = fields.filter(function(f) { return f.field_category === 'product' || f.field_category === 'intermediate'; });
    var procs = fields.filter(function(f) { return (f.field_category || 'process') === 'process' || f.field_category === 'raw_material'; });
    if (!targets.length || !procs.length) {
      area.innerHTML = '<div style="color:var(--text-muted);padding:12px;font-size:calc(12px * var(--font-scale))">' + t('字段字典中需有产品/中间产物（目标）与工艺/原料（候选输入）字段') + '</div>';
      return;
    }
    var tOpts = targets.map(function(f) { return '<option value="' + escapeHtml(f.field_code) + '">' + escapeHtml((f.field_name || f.field_code)) + '</option>'; }).join('');
    var iOpts = procs.map(function(f) { return '<label style="display:inline-flex;align-items:center;gap:4px;margin:2px 8px 2px 0;font-size:calc(11px * var(--font-scale))"><input type="checkbox" class="mlDiscInput" value="' + escapeHtml(f.field_code) + '">' + escapeHtml((f.field_name || f.field_code)) + '</label>'; }).join('');
    area.innerHTML =
      '<div style="display:flex;gap:10px;align-items:flex-end;margin-bottom:10px;flex-wrap:wrap">' +
        '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + t('目标（待发现机理）') + '</label>' +
          '<select id="mlDiscTarget" class="gw-select" style="min-width:200px">' + tOpts + '</select></div>' +
        '<button class="btn btn-primary btn-sm" ' + gwAction('ml.discoverRun') + '>' + t('运行机理发现') + '</button>' +
      '</div>' +
      '<div style="margin-bottom:6px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('候选输入（勾选参与项库）：') + '</div>' +
      '<div style="max-height:90px;overflow-y:auto;margin-bottom:10px">' + iOpts + '</div>' +
      '<div id="mlDiscResult"></div>';
  } catch (e) { area.innerHTML = '<div style="color:var(--danger);padding:12px">' + escapeHtml(t('加载失败：') + (e.message || '')) + '</div>'; }
};

window.mlDiscoverRun = async function() {
  var tgt = (document.getElementById('mlDiscTarget') || {}).value;
  var inputs = Array.prototype.map.call(document.querySelectorAll('.mlDiscInput:checked'), function(c) { return c.value; });
  var res = document.getElementById('mlDiscResult');
  if (!tgt || inputs.length === 0) { showToast(t('请选目标并勾选至少一个候选输入'), 'warning'); return; }
  if (res) res.innerHTML = '<div class="loading" style="padding:12px"><div class="spinner"></div><p>' + t('LASSO 稀疏拟合中…（需 ML 在线、样本 ≥100）') + '</p></div>';
  try {
    var r = await window.api.ml.discoverCorrelations(tgt, inputs);
    var d = (r && r.ok) ? r.data : null;
    if (!d || !d.ok) {
      // 四.3：把暴露内部字段代号的报错改成人话（中文名 + 可执行指引）
      var rawErr = gwApiErr(d, gwApiErr(r, t('发现失败')));
      var humanErr = rawErr;
      if (/不在数据池/.test(rawErr)) {
        var _tn = (_mlResolveField(tgt) || {}).name || tgt;
        humanErr = t('所选目标「{name}」在当前数据池中暂无历史数据，无法做机理发现。请改选下拉里已有数据的目标，或先在「数据导入中心 / 训练」把含该目标的样本入池后再试。', { name: _tn });
      } else if (/数据池为空/.test(rawErr)) {
        humanErr = t('当前数据池为空，无法做机理发现。请先在「数据导入中心」导入历史数据，或从归档 / Excel 训练样本入池后再运行。');
      }
      if (res) res.innerHTML = '<div style="color:var(--danger);padding:12px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(humanErr) + '</div>';
      return;
    }
    var cands = d.candidates || [];
    if (!cands.length) { if (res) res.innerHTML = '<div style="color:var(--text-muted);padding:12px">' + t('未发现显著关联式') + '</div>'; return; }
    _mlDiscoverCandidateStore = cands.map(function(c) {
      return {
        target: tgt,
        inputs: inputs,
        process_code: _mlCurrentProcessCode || null,
        formula: c.formula,
        criterion: c.criterion,
        train_r2: c.train_r2,
        cv_r2: c.cv_r2,
        terms: c.terms || []
      };
    });
    var warn = d.small_sample_warning ? '<div style="padding:6px 10px;background:color-mix(in srgb, var(--warning) 10%, transparent);border-radius:4px;font-size:calc(11px * var(--font-scale));color:var(--warning,#f59e0b);margin-bottom:8px;display:flex;align-items:flex-start;gap:6px">' + icon('alert',{size:13,color:'var(--warning)'}) + '<span>' + t('小样本拟合（n<200），建议仅作线索不作结论') + '</span></div>' : '';
    var displayCodes = [tgt].concat(inputs);
    var cards = cands.map(function(c, i) {
      var terms = (c.terms || []).map(function(tm) {
        return escapeHtml(_mlHumanizeMechanismText(tm.term, displayCodes)) + '（' + escapeHtml(tm.coef) + '）';
      }).join('，');
      return '<div style="border:1px solid var(--border);border-radius:6px;padding:10px 12px;margin-bottom:8px">' +
        '<div style="font-family:var(--font-mono);font-size:calc(13px * var(--font-scale));color:var(--text-primary)">' + escapeHtml(_mlHumanizeMechanismText(c.formula, displayCodes)) + '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-top:4px">' +
          '[' + escapeHtml(c.criterion) + '] ' + t('训练 R²') + ' <b>' + escapeHtml(c.train_r2) + '</b> · ' + t('CV R²') + ' <b>' + (c.cv_r2 != null ? c.cv_r2 : '—') + '</b> · ' + t('项') + '：' + terms +
        '</div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">' +
          '<button class="btn btn-outline btn-xs" ' + gwAction('ml.discoverHandle', i, 'baseline') + '>' + t('采纳为灰箱基线') + '</button>' +
          '<button class="btn btn-outline btn-xs" ' + gwAction('ml.discoverHandle', i, 'knowledge') + '>' + t('存入知识库') + '</button>' +
          '<button class="btn btn-outline btn-xs" ' + gwAction('ml.discoverHandle', i, 'discard') + '>' + t('丢弃') + '</button>' +
        '</div></div>';
    }).join('');
    // 公式为数学表达式（内嵌字段代号），不改写公式本身，改在下方给出「代号 → 中文名」对照图例
    var legendItems = [tgt].concat(inputs).map(function(code) {
      var f = _mlResolveField(code);
      if (f.name === f.code) return null;
      return '<code style="color:var(--text-muted)">' + escapeHtml(code) + '</code> = ' + escapeHtml(f.name);
    }).filter(Boolean).join('　·　');
    var legendHtml = legendItems
      ? '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-secondary);margin-bottom:8px;padding:6px 8px;background:var(--bg-secondary);border-radius:4px;line-height:1.7">' + t('字段对照：') + legendItems + '</div>'
      : '';
    if (res) res.innerHTML = warn +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:6px">' + t('样本 {n} · 项库 {k} 项 · 候选 {c} 式', { n: d.n_samples, k: d.library_size, c: cands.length }) + '</div>' +
      legendHtml +
      cards;
  } catch (e) { if (res) res.innerHTML = '<div style="color:var(--danger);padding:12px">' + escapeHtml(t('发现失败：') + (e.message || '')) + '</div>'; }
};

window.mlDiscoverHandle = async function(index, action) {
  var cand = _mlDiscoverCandidateStore[index];
  if (!cand) return;
  try {
    var r = await window.api.ml.handleDiscoveredFormula(action, cand);
    if (r && r.ok) {
      if (action === 'baseline') showToast(t('已登记为灰箱基线候选；重新训练后生效'), 'success');
      else if (action === 'knowledge') showToast(t('已存入本地知识库'), 'success');
      else showToast(t('已丢弃候选式'), 'success');
    } else {
      showToast(gwApiErr(r, t('操作失败')), 'error');
    }
  } catch (e) {
    showToast(t('操作失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
};

window.mlLoadClusterInfo = async function() {
  var area = document.getElementById('mlClusterInfoArea');
  if (!area) return;
  area.innerHTML = '<div class="loading" style="padding:16px"><div class="spinner"></div><p>' + t('查询分群信息…') + '</p></div>';
  try {
    var info = await window.api.ml.clusterInfo(_mlCurrentProcessCode || undefined);
    if (!info || !info.ok) {
      area.innerHTML = '<div class="empty-state" style="padding:20px;color:var(--text-muted)"><p>' + escapeHtml((info && info.error) || t('ML 服务不可达')) + '</p></div>';
      return;
    }
    if (!info.has_cluster_models || info.n_clusters === 0) {
      var progress = Math.min(100, Math.round((info.current_sample_count / info.min_samples_required) * 100));
      var html = '<div style="padding:14px 0">' +
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:10px">' +
          t('当前样本量') + ' <strong>' + escapeHtml(info.current_sample_count) + '</strong> ' + t('条') + '，' +
          t('最小启用阈值') + ' <strong>' + escapeHtml(info.min_samples_required) + '</strong> ' + t('条') +
        '</div>' +
        '<div style="margin-bottom:6px;display:flex;justify-content:space-between;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
          '<span>' + t('样本积累进度') + '</span>' +
          '<span>' + progress + '%</span>' +
        '</div>' +
        '<div style="height:6px;background:var(--border);border-radius:3px;overflow:hidden;margin-bottom:12px">' +
          '<div style="height:100%;width:' + progress + '%;background:var(--accent);border-radius:3px;transition:width 0.5s"></div>' +
        '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);padding:8px 12px;background:var(--bg-secondary);border-radius:var(--radius-sm)">' +
          icon('bulb',{size:13}) + ' ' + t('K-Means 分群在样本量 ≥ {n} 条时自动启用，每个工况簇独立训练子模型', { n: info.min_samples_required }) +
        '</div>' +
      '</div>';
      area.innerHTML = html;
      return;
    }
    // 有分群模型 — 显示分群详情
    var n = info.n_clusters;
    var counts = info.cluster_sample_counts || [];
    var totalSamples = counts.reduce(function(a, b) { return a + b; }, 0) || 1;
    var maxCount = Math.max.apply(null, counts.length ? counts : [1]);
    var html = '<div style="display:flex;align-items:center;gap:16px;margin-bottom:14px;padding:10px 14px;background:var(--bg-secondary);border-radius:var(--radius-sm)">' +
      '<div style="text-align:center">' +
        '<div style="font-size:calc(28px * var(--font-scale));font-weight:700;color:var(--accent)">' + n + '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('工况簇数') + '</div>' +
      '</div>' +
      '<div style="width:1px;height:40px;background:var(--border)"></div>' +
      '<div style="text-align:center">' +
        '<div style="font-size:calc(20px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + escapeHtml(info.current_sample_count) + '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('总样本数') + '</div>' +
      '</div>' +
      '<div style="width:1px;height:40px;background:var(--border)"></div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);flex:1">' +
        '<span class="tag tag-done">' + t('子模型已就绪') + '</span>' +
        '<span style="margin-left:8px">' + t('K-Means Elbow 自动选最优簇数（K={n}）', { n: n }) + '</span>' +
      '</div>' +
    '</div>';
    // 每个簇的样本分布条形图（SVG inline）
    html += '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:8px">' + t('各工况簇样本分布') + '</div>';
    html += '<div style="display:flex;flex-direction:column;gap:6px">';
    for (var i = 0; i < n; i++) {
      var cnt = counts[i] || 0;
      var pct = totalSamples > 0 ? Math.round((cnt / totalSamples) * 100) : 0;
      var barW = maxCount > 0 ? Math.round((cnt / maxCount) * 100) : 0;
      var clusterColors = ['var(--color-legacy-10b981)','var(--color-legacy-3b82f6)','var(--color-legacy-f59e0b)','var(--color-legacy-ec4899)','var(--color-legacy-8b5cf6)','var(--color-legacy-06b6d4)','var(--color-legacy-84cc16)','var(--color-legacy-f97316)'];
      var col = clusterColors[i % clusterColors.length];
      html += '<div style="display:flex;align-items:center;gap:10px">' +
        '<div style="width:56px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary);flex-shrink:0">' + t('簇 #{i}', { i: i }) + '</div>' +
        '<div style="flex:1;height:16px;background:var(--border);border-radius:3px;overflow:hidden">' +
          '<div style="height:100%;width:' + barW + '%;background:' + col + ';border-radius:3px;transition:width 0.5s"></div>' +
        '</div>' +
        '<div style="width:80px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary);text-align:right;flex-shrink:0">' + t('{cnt} 条（{pct}%）', { cnt: cnt, pct: pct }) + '</div>' +
      '</div>';
    }
    html += '</div>';
    area.innerHTML = html;
  } catch (e) {
    area.innerHTML = '<div class="empty-state" style="padding:20px;color:var(--danger)"><p>' + t('查询失败: ') + escapeHtml(e.message || '') + '</p></div>';
  }
};

// ── ML 启动模式状态（打包 exe vs Python 脚本）──────────────────────────────
window.mlCheckBundleStatus = async function() {
  var barEl = document.getElementById('mlServiceBar');
  if (!barEl) return;
  try {
    var bs = await window.api.ml.getBundleStatus();
    var modeEl = document.getElementById('mlStartupModeInfo');
    if (!modeEl) return;
    // 优先用后端上报的"实际运行模式"（runMode），而非仅凭 exe 文件是否存在猜测——
    // exe 文件可能存在但因陈旧被自愈回退到脚本模式，旧逻辑会错误显示"已打包模式"。
    var runMode = bs.runMode || (bs.bundleExists ? 'packaged' : 'script');
    if (runMode === 'packaged') {
      modeEl.innerHTML = '<span class="tag tag-done" style="display:inline-flex;align-items:center;gap:4px">' + icon('check',{size:13,color:'var(--success)'}) + t('已打包模式') + '</span> <span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('使用独立可执行文件，无需 Python 环境') + '</span>';
    } else if (runMode === 'script') {
      var pyPath = bs.runCommand || '';
      if (!pyPath) { try { pyPath = await window.api.ml.getPythonPath(); } catch (e) {} }
      modeEl.innerHTML = '<span class="tag tag-awaiting">' + t('Python 脚本模式') + '</span> ' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('路径: ') + escapeHtml(pyPath || t('(默认)')) + '</span> ' +
        '<a href="#" style="font-size:calc(11px * var(--font-scale))" ' + gwAction('ml.showPythonPathConfigLink') + '>' + t('配置') + '</a>';
    } else {
      // runMode === 'none'：尚未启动
      modeEl.innerHTML = '<span class="tag tag-awaiting">' + t('未启动') + '</span> <span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('点击「启动服务」启动 ML 服务') + '</span>';
    }
  } catch (e) {
    // IPC 尚未注册（应用需重启后生效）或调用失败，显示友好提示
    var modeEl2 = document.getElementById('mlStartupModeInfo');
    if (modeEl2) {
      modeEl2.innerHTML = '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);display:inline-flex;align-items:center;gap:4px">' + icon('alert',{size:13,color:'var(--warning)'}) + t('无法获取启动模式（重启应用后生效）— 当前使用默认 Python 模式') + '</span>' +
        ' <a href="#" style="font-size:calc(11px * var(--font-scale))" ' + gwAction('ml.showPythonPathConfigLink') + '>' + t('配置 Python 路径') + '</a>';
    }
  }
};

window.mlShowPythonPathConfig = async function() {
  var curPath = '';
  try { curPath = await window.api.ml.getPythonPath(); } catch (e) { }
  // 取真实运行模式：已打包模式下本设置不生效，给出明确横幅免得用户白配
  var runMode = '';
  try { var bs = await window.api.ml.getBundleStatus(); runMode = bs && bs.runMode; } catch (e) { }
  var banner = '';
  if (runMode === 'packaged') {
    banner = '<div style="font-size:calc(12px * var(--font-scale));background:color-mix(in srgb,var(--success) 12%,transparent);border:1px solid color-mix(in srgb,var(--success) 40%,var(--border));border-radius:6px;padding:9px 12px;margin-bottom:12px;line-height:1.6;display:flex;gap:8px;align-items:flex-start">' +
      icon('check',{size:15,color:'var(--success)'}) +
      '<span>' + t('当前为<b>已打包模式</b>（独立 exe，无需 Python）——<b>下面的 Python 路径此时不生效</b>。仅当你删除/停用 exe、回退到脚本模式时才会用到此设置。') + '</span>' +
    '</div>';
  } else {
    banner = '<div style="font-size:calc(12px * var(--font-scale));background:color-mix(in srgb,var(--warning) 12%,transparent);border:1px solid color-mix(in srgb,var(--warning) 40%,var(--border));border-radius:6px;padding:9px 12px;margin-bottom:12px;line-height:1.6;display:flex;gap:8px;align-items:flex-start">' +
      icon('alert',{size:15,color:'var(--warning)'}) +
      '<span>' + t('当前为<b>脚本模式</b>（直接运行 server.py），下面的 Python 路径<b>会生效</b>。推荐运行 <code>ml\\build_ml.bat</code> 打包为独立 exe，更稳更省心。') + '</span>' +
    '</div>';
  }
  var body = banner +
  '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:12px;line-height:1.6">' +
    t('如果默认的 <code>python</code>/<code>python3</code> 命令不可用，请在下方填写您的 Python 可执行文件完整路径（如 <code>C:\\Python311\\python.exe</code>），或用「浏览…」「自动探测」。') +
  '</div>' +
  '<div class="form-group">' +
    '<label class="form-label">' + t('Python 可执行文件路径') + '</label>' +
    '<div style="display:flex;gap:8px;align-items:center">' +
      '<input class="form-input" id="mlPythonPathInput" style="flex:1" value="' + escapeHtml(curPath) + '" placeholder="' + t('留空则使用默认 python/python3') + '">' +
      '<button class="btn btn-outline btn-sm" style="flex-shrink:0;display:inline-flex;align-items:center;gap:5px" ' + gwAction('ml.browsePythonPath') + '>' + icon('folder',{size:14}) + t('浏览…') + '</button>' +
      '<button class="btn btn-outline btn-sm" id="mlAutoDetectBtn" style="flex-shrink:0;display:inline-flex;align-items:center;gap:5px" ' + gwAction('ml.autoDetectPython') + '>' + icon('search',{size:14}) + t('自动探测') + '</button>' +
    '</div>' +
    '<div id="mlPyDetectResult" style="margin-top:10px"></div>' +
  '</div>';
  showModal(t('配置 Python 路径'), body,
    '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('ml.savePythonPath') + '>' + t('保存并重启服务') + '</button>'
  );
};

// 依赖状态徽章：齐全=绿√ / 缺失=黄⚠（脚本模式需 xgboost 等八库齐全）
function _mlDepsBadge(hasDeps) {
  return hasDeps
    ? '<span class="tag tag-success" style="font-size:calc(10px * var(--font-scale))">' + t('依赖齐全') + '</span>'
    : '<span class="tag tag-awaiting" style="font-size:calc(10px * var(--font-scale))">' + t('缺 ML 依赖') + '</span>';
}

// 浏览：原生文件对话框选 python.exe，回填并显示版本/依赖
window.mlBrowsePythonPath = async function() {
  var res;
  try { res = await window.api.ml.browsePythonPath(); } catch (e) { showToast(t('打开文件对话框失败'), 'error'); return; }
  if (!res || res.canceled) return;
  var input = document.getElementById('mlPythonPathInput');
  if (input) input.value = res.path || '';
  var box = document.getElementById('mlPyDetectResult');
  if (box) {
    box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
      '<span>' + escapeHtml(res.version || t('已选择')) + '</span>' + _mlDepsBadge(res.hasDeps) +
      (res.hasDeps ? '' : '<span style="color:var(--warning)">' + t('该 Python 缺少 ML 依赖，脚本模式无法启动；可改用打包 exe 或先安装 requirements.txt') + '</span>') +
    '</div>';
  }
};

// 自动探测：扫描系统已装 Python，列出并允许一键选用（推荐项=依赖齐全者）
window.mlAutoDetectPython = async function() {
  var box = document.getElementById('mlPyDetectResult');
  var btn = document.getElementById('mlAutoDetectBtn');
  if (btn) { btn.disabled = true; }
  if (box) box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('探测中…') + '</div>';
  var res;
  try { res = await window.api.ml.autoDetectPython(); } catch (e) { if (box) box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--danger)">' + t('探测失败: ') + escapeHtml(e.message || '') + '</div>'; if (btn) btn.disabled = false; return; }
  if (btn) btn.disabled = false;
  var list = (res && res.candidates) ? res.candidates : [];
  if (!list.length) {
    if (box) box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--warning)">' + t('未探测到已安装的 Python；请用「浏览…」手动选择，或安装 Python 3.10+') + '</div>';
    return;
  }
  // 把探测结果缓存到全局，供点击选用（避免把路径塞进 onclick 字符串）
  window._mlDetectedPythons = list;
  var rows = list.map(function(c, i) {
    var isRec = (res.recommended && c.path === res.recommended);
    return '<div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;margin-top:6px;' + (isRec ? 'background:color-mix(in srgb,var(--accent) 8%,transparent)' : '') + '">' +
      '<div style="flex:1;min-width:0">' +
        '<div class="mono" style="font-size:calc(11px * var(--font-scale));white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="' + escapeHtml(c.path) + '">' + escapeHtml(c.path) + '</div>' +
        '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:2px;display:flex;align-items:center;gap:6px">' + escapeHtml(c.version || '') + _mlDepsBadge(c.hasDeps) + (isRec ? '<span class="tag tag-done" style="font-size:calc(10px * var(--font-scale))">' + t('推荐') + '</span>' : '') + '</div>' +
      '</div>' +
      '<button class="btn btn-outline btn-xs" style="flex-shrink:0" ' + gwAction('ml.pickDetectedPython', i) + '>' + t('选用') + '</button>' +
    '</div>';
  }).join('');
  if (box) box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:2px">' + t('探测到 {n} 个 Python：', { n: list.length }) + '</div>' + rows;
};

window.mlPickDetectedPython = function(idx) {
  var list = window._mlDetectedPythons || [];
  var c = list[idx];
  if (!c) return;
  var input = document.getElementById('mlPythonPathInput');
  if (input) input.value = c.path || '';
  if (!c.hasDeps) showToast(t('该 Python 缺少 ML 依赖，脚本模式无法启动；建议改用打包 exe'), 'warning');
};

window.mlSavePythonPath = async function() {
  var input = document.getElementById('mlPythonPathInput');
  if (!input) return;
  var p = input.value.trim();
  await window.api.ml.setPythonPath(p);
  closeModal();
  showToast(t('已保存，正在重启 ML 服务…'), 'info');
  try {
    await window.api.ml.restart();
    showToast(t('ML 服务已重启'), 'success');
    mlCheckBundleStatus();
    mlCheckHealth();
  } catch (e) {
    showToast(t('重启失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// ── ML 服务健康检测 ───────────────────────────────────────────────────────────
window.mlCheckHealth = async function() {
  var dot = document.getElementById('mlServiceDot');
  var label = document.getElementById('mlServiceLabel');
  var btn = document.getElementById('btnMlCheck');
  var startBtn = document.getElementById('btnMlStart');
  var restartBtn = document.getElementById('btnMlRestart');
  var stopBtn = document.getElementById('btnMlStop');
  if (btn) { btn.disabled = true; }
  if (dot) dot.style.background = 'var(--text-muted)';
  if (label) label.textContent = t('检测中…');
  // 重启按钮恒可点（在线也可重启，如改了 ML 代码/配置需重载），仅操作过程中临时锁定
  if (restartBtn) { restartBtn.disabled = false; restartBtn.title = t('重启服务（如修改了 ML 代码或配置需重载生效）'); }
  try {
    var res = await window.api.ml.health();
    // W4-1：同时拉取进程状态（用户停止锁 / 最大重启已达 / 重启计数）
    var st = null;
    try { st = await window.api.ml.getStatus(); } catch (_e) { /* 旧版本降级 */ }
    if (res && (res.state === 'alive' || res.state === 'warming')) {
      if (dot) dot.style.background = 'var(--warning)';
      if (label) { label.style.color = 'var(--warning)'; label.textContent = t('服务初始化中，请稍候'); }
      if (startBtn) { startBtn.disabled = true; startBtn.title = t('服务初始化中，请稍候'); }
      if (stopBtn) { stopBtn.disabled = false; }
    } else if (res && res.state === 'degraded') {
      if (dot) dot.style.background = 'var(--warning)';
      if (label) {
        label.style.color = 'var(--warning)';
        label.textContent = t('服务降级：') + (res.readiness_message || res.readiness_code || t('未知'));
      }
      if (startBtn) { startBtn.disabled = true; startBtn.title = t('服务已在线，无需启动'); }
      if (stopBtn) { stopBtn.disabled = false; }
    } else if (res && res.healthy) {
      if (dot) dot.style.background = 'var(--success)';
      if (label) { label.style.color = 'var(--success)'; label.textContent = t('服务在线，运行正常'); }
      // 服务在线时仅锁定「启动服务」（无需重复启动）；「重启服务」保持可用
      if (startBtn) { startBtn.disabled = true; startBtn.title = t('服务已在线，无需启动'); }
      if (stopBtn) { stopBtn.disabled = false; }
    } else if (st && st.userStopped) {
      // W4-1：用户手动停止
      if (dot) dot.style.background = 'var(--warning)';
      if (label) { label.style.color = 'var(--warning)'; label.textContent = t('服务已手动停止（不自动拉起）'); }
      if (startBtn) { startBtn.disabled = false; startBtn.title = ''; }
      if (stopBtn) { stopBtn.disabled = true; }
    } else if (st && st.maxRestartsHit) {
      // W4-1：已达最大自动重启次数
      if (dot) dot.style.background = 'var(--danger)';
      if (label) { label.style.color = 'var(--danger)'; label.textContent = t('自动重启已达上限，请手动重启'); }
      if (startBtn) { startBtn.disabled = false; startBtn.title = ''; }
      if (stopBtn) { stopBtn.disabled = true; }
    } else {
      if (dot) dot.style.background = 'var(--danger)';
      if (label) { label.style.color = 'var(--danger)'; label.textContent = t('服务离线 — 点击「启动服务」'); }
      if (startBtn) { startBtn.disabled = false; startBtn.title = ''; }
      if (stopBtn) { stopBtn.disabled = true; }
    }
  } catch (e) {
    if (dot) dot.style.background = 'var(--danger)';
    if (label) { label.style.color = 'var(--danger)'; label.textContent = t('检测失败: ') + escapeHtml(e.message || ''); }
    if (startBtn) { startBtn.disabled = false; startBtn.title = ''; }
    if (stopBtn) { stopBtn.disabled = true; }
  } finally {
    if (btn) { btn.disabled = false; }
  }
};

var _mlUpdateServiceOffline = function() {
  var dot = document.getElementById('mlServiceDot');
  var label = document.getElementById('mlServiceLabel');
  if (dot) dot.style.background = 'var(--danger)';
  if (label) { label.style.color = 'var(--danger)'; label.textContent = t('服务离线 — 点击「启动服务」'); }
  var startBtn = document.getElementById('btnMlStart');
  if (startBtn) { startBtn.disabled = false; startBtn.title = ''; }
  var restartBtn = document.getElementById('btnMlRestart');
  if (restartBtn) { restartBtn.disabled = false; restartBtn.title = ''; }
  var stopBtn = document.getElementById('btnMlStop');
  if (stopBtn) { stopBtn.disabled = true; }
};

// W4-1：手动停止 ML 服务（设置停止锁，exit 事件不自动拉起）
window.mlStopService = async function() {
  var startBtn = document.getElementById('btnMlStart');
  var restartBtn = document.getElementById('btnMlRestart');
  var stopBtn = document.getElementById('btnMlStop');
  var dot = document.getElementById('mlServiceDot');
  var label = document.getElementById('mlServiceLabel');
  if (stopBtn) { stopBtn.disabled = true; }
  if (restartBtn) { restartBtn.disabled = true; }
  if (dot) dot.style.background = 'var(--warning)';
  if (label) { label.style.color = 'var(--warning)'; label.textContent = t('正在停止 ML 服务…'); }
  try {
    await window.api.ml.stop();
    if (dot) dot.style.background = 'var(--warning)';
    if (label) { label.style.color = 'var(--warning)'; label.textContent = t('服务已手动停止（不自动拉起）'); }
    if (startBtn) { startBtn.disabled = false; startBtn.title = ''; }
    if (restartBtn) { restartBtn.disabled = false; restartBtn.title = t('重启服务（如修改了 ML 代码或配置需重载生效）'); }
    if (stopBtn) { stopBtn.disabled = true; }
    showToast(t('ML 服务已停止'), 'info');
  } catch (e) {
    if (dot) dot.style.background = 'var(--danger)';
    if (label) { label.style.color = 'var(--danger)'; label.textContent = t('停止失败: ') + escapeHtml(e.message || ''); }
    if (stopBtn) { stopBtn.disabled = false; }
    if (restartBtn) { restartBtn.disabled = false; }
  }
};

// ── ML 服务启动 / 重启 ────────────────────────────────────────────────────────
// 启动与重启分离（用户诉求）：
//   · 启动服务（btnMlStart）：仅离线时可点；在线锁定（无需重复启动正在运行的服务）。
//   · 重启服务（btnMlRestart）：在线也可点（改了 server.py / 配置需重载即用它）；
//     仅在操作进行中临时锁定，防止重复点击。
// 二者底层同一 IPC（ml.restart：离线即启动、在线即杀旧重启）。
async function _mlStartOrRestart(isRestart) {
  var startBtn = document.getElementById('btnMlStart');
  var restartBtn = document.getElementById('btnMlRestart');
  var dot = document.getElementById('mlServiceDot');
  var label = document.getElementById('mlServiceLabel');
  // 操作期间两个按钮都禁用，防止重复点击 / 启动与重启互相打架
  if (startBtn) startBtn.disabled = true;
  if (restartBtn) restartBtn.disabled = true;
  if (isRestart && restartBtn) restartBtn.textContent = t('重启中…');
  if (!isRestart && startBtn) startBtn.textContent = t('启动中…');
  if (dot) dot.style.background = 'var(--warning)';
  if (label) { label.style.color = 'var(--warning)'; label.textContent = isRestart ? t('正在重启 ML 服务，请稍候…') : t('正在启动 ML 服务，请稍候…'); }
  try {
    var res = await window.api.ml.restart();
    if (res && res.ok) {
      if (dot) dot.style.background = 'var(--success)';
      var okMsg = isRestart ? t('ML 服务已成功重启') : t('ML 服务已成功启动');
      if (label) { label.style.color = 'var(--success)'; label.textContent = okMsg; }
      showToast(okMsg, 'success');
      if (mlMonitorTab === 'status') await mlRefreshTrainStatus();
    } else {
      if (dot) dot.style.background = 'var(--danger)';
      var errMsg = (res && res.message) ? res.message : t('启动失败，请检查 Python 环境');
      if (label) { label.style.color = 'var(--danger)'; label.textContent = errMsg; }
      showToast(errMsg, 'error');
    }
  } catch (e) {
    if (dot) dot.style.background = 'var(--danger)';
    var errMsg2 = t('ML 服务启动失败: ') + escapeHtml(e.message || '');
    if (label) { label.style.color = 'var(--danger)'; label.textContent = errMsg2; }
    showToast(errMsg2, 'error');
  } finally {
    if (startBtn) { startBtn.innerHTML = icon('rocket',{size:14}) + ' ' + t('启动服务'); }
    if (restartBtn) { restartBtn.innerHTML = icon('refresh',{size:14}) + ' ' + t('重启服务'); }
    // 由健康检测统一裁决启用状态：启动按在线/离线裁决，重启恒放开
    mlCheckHealth();
  }
}
window.mlStartService = function() { return _mlStartOrRestart(false); };
window.mlRestartService = function() { return _mlStartOrRestart(true); };

// ── 训练操作 ──────────────────────────────────────────────────────────────────

// 训练互斥锁：训练进行中禁用所有训练操作按钮（含导出模板），防止并发竞态与误操作。
// 由 mlRefreshTrainStatus 轮询回调统一调用（训练中→锁定，完成/空闲→解锁），
// 也可在发起训练时主动调用以立即锁定（不依赖首次轮询回调的 2s 延迟）。
function _mlSetTrainingLock(locked) {
  var ids = ['btnTrainArchived', 'btnTrainExcel', 'btnExportTemplate', 'btnClearData'];
  ids.forEach(function(id) {
    var btn = document.getElementById(id);
    if (btn) {
      btn.disabled = locked;
      btn.title = locked ? t('训练进行中，请等待完成后再操作') : '';
    }
  });
}

// P6-10: 训练数据哨兵 — 全局状态存储当前批次列表
window._mlSentinelBatches = [];

// P6-10: 哨兵弹窗"排除后训练"按钮 onclick
window._mlSentinelConfirm = async function() {
  var batches = window._mlSentinelBatches || [];
  var excludeIds = [];
  batches.forEach(function(b, i) {
    var cb = document.getElementById('mlSentBatch' + i);
    if (cb && cb.checked) {
      excludeIds = excludeIds.concat(b.taskIds);
    }
  });
  closeModal();
  await window._mlDoTrain(excludeIds);
};

// P6-10: 实际训练执行（含哨兵排除列表）
window._mlDoTrain = async function(excludeTaskIds) {
  var capToken = await requestCapabilityToken('ml:trainFromArchived', t('训练 ML 模型将更新当前预测模型'));
  if (!capToken) return;
  // 立即锁定所有训练按钮 + 启动 2s 轮询（不等首次回调的延迟）
  _mlSetTrainingLock(true);
  var btn = document.getElementById('btnTrainArchived');
  if (btn) btn.textContent = t('训练中…');
  try {
    var res = await window.api.ml.trainFromArchived(capToken, excludeTaskIds || []);
    if (res && res.ok) {
      var sentNote = '';
      if (res._sentinel_manual || res._sentinel_deduped) {
        sentNote = t('（哨兵排除：') + (res._sentinel_manual || 0) + t(' 条手动 + ') + (res._sentinel_deduped || 0) + t(' 条近重复）');
      }
      showToast(t('已启动训练') + sentNote, 'success');
      // 启动 2s 轮询跟踪训练进度（轮询回调会渲染进度条 + 完成后自动解锁按钮）
      if (mlTrainStatusTimer) clearInterval(mlTrainStatusTimer);
      mlTrainStatusTimer = setInterval(mlRefreshTrainStatus, 2000);
      // 全局浮动进度芯片：跨页面可见，离开本页也能看到进度
      if (typeof window.startMlTrainingWatch === 'function') window.startMlTrainingWatch(_mlCurrentProcessCode || '');
      await mlRefreshTrainStatus();
    } else {
      showToast(gwApiErr(res, t('启动失败')), 'error');
      _mlSetTrainingLock(false);
      if (btn) btn.textContent = t('从已完成任务训练');
    }
  } catch (e) {
    showToast(t('训练请求失败: ') + gwApiErr(e, t('未知错误')), 'error');
    _mlSetTrainingLock(false);
    if (btn) btn.textContent = t('从已完成任务训练');
  }
};

window.mlTrainFromArchived = async function() {
  // P6-10: 先做数据哨兵检查（只读，无需鉴权）
  var sentinelRes = null;
  try {
    sentinelRes = await window.api.ml.trainSentinelCheck();
  } catch (e) { /* 检查失败静默，按无警告处理 */ }

  var batches = (sentinelRes && sentinelRes.ok && sentinelRes.data) ? (sentinelRes.data.suspiciousBatches || []) : [];

  if (batches.length > 0) {
    // 发现生产批次或来源血缘异常，默认排除且不允许在本弹窗绕过。
    window._mlSentinelBatches = batches;
    var totalTasks = (sentinelRes.data.totalTasks) || 0;
    var suspiciousCount = batches.reduce(function(a, b) { return a + b.count; }, 0);
    var safeCount = totalTasks - suspiciousCount;

    var batchHtml = batches.map(function(b, i) {
      return '<label style="display:flex;align-items:center;gap:8px;margin:6px 0;">' +
        '<input type="checkbox" id="mlSentBatch' + i + '" checked disabled style="width:14px;height:14px;"> ' +
        '<span>' + t('排除 ') + '<strong>' + b.count + '</strong>' + t(' 条（') + escapeHtml(b.second) + t('，创建者：') + escapeHtml(b.creator || t('未知')) + '）</span>' +
        '</label>';
    }).join('');

    var bodyHtml =
      '<div style="background:var(--warning-bg,#fef3c7);border:1px solid var(--warning-border,#f59e0b);border-radius:6px;padding:12px;margin-bottom:12px;">' +
        '<div style="font-weight:600;margin-bottom:6px;display:flex;align-items:center;gap:6px">' + icon('alert',{color:'var(--warning)'}) + t('训练数据哨兵：发现来源或生产批次异常') + '</div>' +
        '<div style="font-size:calc(12px * var(--font-scale,1));color:var(--text-secondary);">' + t('以下归档任务缺少真实生产批次或来源血缘，或同一生产批次重复归档，默认排除：') + '</div>' +
        '<div style="margin:8px 0;">' + batchHtml + '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale,1));color:var(--text-muted,#6b7280);">' + t('这些任务不能作为生产训练证据；请补齐批次与来源血缘后再重新归档。') + '</div>' +
      '</div>' +
      '<p style="margin:0;">' + t('其余 ') + '<strong>' + safeCount + '</strong>' + t(' 条归档任务将用于训练，是否继续？') + '</p>';

    showModal(
      t('训练数据哨兵'),
      bodyHtml,
      '<button class="btn btn-outline btn-sm" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button>&nbsp;' +
      '<button class="btn btn-primary btn-sm" ' + gwAction('ml.sentinelConfirm') + '>' + t('排除后训练') + '</button>'
    );
    return;
  }

  // 无哨兵警告，走标准确认流程
  showConfirmModal(t('将从已完成（反馈完成/复盘完成/已归档）任务收集数据并训练 XGBoost 模型，是否继续？'), async function() {
    await window._mlDoTrain([]);
  }, false);
};

window.mlPickAndTrainExcel = async function() {
  try {
    var pickRes = await window.api.ml.pickExcelFile();
    if (!pickRes || !pickRes.ok) {
      if (pickRes && pickRes.error && pickRes.error !== '用户取消选择') {
        showToast(gwApiErr(pickRes, t('未知错误')), 'error');
      }
      return;
    }
    var filePath = pickRes.file_path;
    window._mlPendingExcelPath = filePath;

    // Q3：训练前先做只读预检（列匹配 / 行有效性 / 池内重复），弹统计确认卡再训。
    showProgress(t('校验 Excel 数据…'));
    var v = null;
    try { v = await window.api.ml.validateExcel(filePath); } catch (e) { v = null; }
    hideProgress();

    // 预检不可用（ML 离线/异常）→ 回退原简单确认，不阻断训练
    if (!v || !v.ok) {
      showConfirmModal(
        t('数据预检不可用（ML 服务可能离线）。确定仍使用以下文件启动训练？') + '\n\n' + filePath +
        (v && v.error ? '\n\n' + v.error : ''),
        function() { closeModal(); window._mlExecExcelTrain(filePath); }
      );
      return;
    }

    // 渲染预检统计卡
    var warnHtml = '';
    if (!v.enough) {
      warnHtml += '<div style="margin-top:8px;padding:8px 10px;border-radius:6px;background:color-mix(in srgb, var(--danger) 12%, transparent);color:var(--danger,#F43F5E);font-size:calc(12px * var(--font-scale))">' +
        icon('alert',{size:13,color:'var(--danger)'}) + ' ' + t('可训练样本不足 5 条，无法启动训练（请检查列名是否匹配模板，或补足带标签的数据行）。') + '</div>';
    }
    if (v.missing_label_rows > 0) {
      warnHtml += '<div style="margin-top:6px;font-size:calc(11px * var(--font-scale));color:var(--warning,#F59E0B)">' +
        icon('alert',{size:12,color:'var(--warning)'}) + ' ' + t('其中 {n} 行无任何标签值，将无法用于训练。', { n: v.missing_label_rows }) + '</div>';
    }
    if ((v.missing_labels && v.missing_labels.length) || (v.missing_features && v.missing_features.length)) {
      var miss = [];
      if (v.missing_labels && v.missing_labels.length) miss.push(t('缺标签列：') + escapeHtml(v.missing_labels.join('、')));
      if (v.missing_features && v.missing_features.length) miss.push(t('缺特征列：') + escapeHtml(v.missing_features.join('、')));
      warnHtml += '<div style="margin-top:6px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + miss.join('；') + '</div>';
    }

    function _row(label, val, color) {
      return '<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--border)">' +
        '<span style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale))">' + label + '</span>' +
        '<span class="mono" style="font-weight:600;font-size:calc(12px * var(--font-scale))' + (color ? ';color:' + color : '') + '">' + val + '</span></div>';
    }
    var body =
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:8px;word-break:break-all">' + escapeHtml(filePath) + '</div>' +
      _row(t('总数据行'), v.total) +
      _row(t('可训练样本（含特征+标签）'), v.trainable, v.enough ? 'var(--success,#10B981)' : 'var(--danger,#F43F5E)') +
      _row(t('列匹配'), t('特征 {f} 列 · 标签 {l} 列', { f: (v.feat_cols || []).length, l: (v.label_cols || []).length })) +
      _row(t('文件内重复行'), v.dup_in_file, v.dup_in_file > 0 ? 'var(--warning,#F59E0B)' : null) +
      _row(t('与现有数据池重复'), v.dup_in_pool + ' / ' + t('池现有 {n}', { n: v.pool_size }), v.dup_in_pool > 0 ? 'var(--warning,#F59E0B)' : null) +
      _row(t('预计新增入池'), v.new_trainable, 'var(--accent)') +
      warnHtml;

    var footer =
      '<button class="btn btn-outline btn-sm" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button>&nbsp;' +
      (v.enough
        ? '<button class="btn btn-primary btn-sm" ' + gwAction('ml.confirmExcelTrain') + '>' + t('确认并开始训练') + '</button>'
        : '<button class="btn btn-primary btn-sm" disabled style="opacity:.5;cursor:not-allowed">' + t('确认并开始训练') + '</button>');
    showModal(icon('chart',{size:16}) + ' ' + t('训练数据预检'), body, footer);
  } catch (e) {
    hideProgress();
    showToast(t('文件选择失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// Q3：真正执行 Excel 训练（从预检确认卡或回退确认调用）
window._mlExecExcelTrain = async function(filePath) {
  var btn = document.getElementById('btnTrainExcel');
  _mlSetTrainingLock(true);
  if (btn) btn.textContent = t('训练中…');
  showProgress(t('启动 XGBoost 训练'));
  updateProgress(15, t('解析 Excel 数据…'));
  try {
    var res = await window.api.ml.trainFromExcel(filePath);
    updateProgress(60, t('提交训练任务…'));
    if (res && res.ok) {
      hideProgress();
      showToast(res.message || t('已启动 Excel 训练任务'), 'success');
      if (mlTrainStatusTimer) clearInterval(mlTrainStatusTimer);
      mlTrainStatusTimer = setInterval(mlRefreshTrainStatus, 2000);
      if (typeof window.startMlTrainingWatch === 'function') window.startMlTrainingWatch(_mlCurrentProcessCode || '');
      if (mlMonitorTab === 'status') await mlRefreshTrainStatus();
    } else {
      hideProgress();
      showToast(gwApiErr(res, t('启动失败')), 'error');
      _mlSetTrainingLock(false);
      if (btn) { btn.innerHTML = icon('chart',{size:14}) + ' ' + t('选择 Excel 文件训练'); }
    }
  } catch (e) {
    hideProgress();
    showToast(t('训练请求失败: ') + gwApiErr(e, t('未知错误')), 'error');
    _mlSetTrainingLock(false);
    if (btn) { btn.innerHTML = icon('chart',{size:14}) + ' ' + t('选择 Excel 文件训练'); }
  }
};

window.mlExportTemplate = async function() {
  var btn = document.getElementById('btnExportTemplate');
  if (btn) { btn.disabled = true; btn.textContent = t('导出中…'); }
  showProgress(t('生成训练模板'));
  updateProgress(20, t('调用 ML 服务…'));
  try {
    updateProgress(50, t('使用 openpyxl 生成 Excel…'));
    var res = await window.api.ml.exportTemplate(_mlCurrentProcessCode || undefined);
    if (res && res.ok) {
      updateProgress(95, t('写入文件…'));
      hideProgress();
      showToast(t('模板已导出：{path}（特征 {fc} 列 / 标签 {lc} 列）', { path: res.file_path || t('已保存'), fc: res.feature_count || 0, lc: res.label_count || 0 }), 'success');
    } else {
      hideProgress();
      if (res && res.error && res.error !== '用户取消保存') {
        showToast(gwApiErr(res, t('未知错误')), 'error');
      }
    }
  } catch (e) {
    hideProgress();
    showToast(t('导出失败: ') + gwApiErr(e, t('未知错误')), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('download',{size:14}) + ' ' + t('导出训练模板'); }
  }
};

window.mlClearData = function() {
  showConfirmModal(t('此操作将清空所有训练数据和模型，下次预测将回退到公式模式。确认继续？'), async function() {
    var btn = document.getElementById('btnClearData');
    if (btn) { btn.disabled = true; btn.textContent = t('清空中…'); }
    try {
      var res = await window.api.ml.clearData(_mlCurrentProcessCode || undefined);
      if (res && res.ok) {
        showToast(res.message || t('已清空'), 'success');
        if (mlMonitorTab === 'status') await mlRefreshTrainStatus();
      } else {
        showToast(gwApiErr(res, t('清空失败')), 'error');
      }
    } catch (e) {
      showToast(t('清空失败: ') + gwApiErr(e, t('未知错误')), 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = icon('trash',{size:14}) + ' ' + t('清空数据池'); }
    }
  }, true);
};

// ── Schema 可视化指标选择器 ────────────────────────────────────────────────────
window.mlLoadSchemaMetrics = async function() {
  var area = document.getElementById('mlSchemaPickerArea');
  if (!area) return;
  area.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + t('加载工艺指标…') + '</p></div>';
  try {
    // W-22 修复：旧的 listAllProcessMetricDefinitions/listProductMetricDefinitions（Phase 5 四层表 API）已废弃
    // 改为从 field_dictionary 读取全量字段，按 field_category 分组
    // #18/#25 P4b：按当前工艺过滤字段（当前工艺 + 未分类）
    var dictRes = await window.api.dict.listFields(undefined, _mlCurrentProcessCode || undefined);
    var dictFields = (dictRes && dictRes.data) ? dictRes.data : (Array.isArray(dictRes) ? dictRes : []);
    var catGroupMap = { process: t('工艺参数'), raw_material: t('原料质量'), intermediate: t('中间产物'), product: t('产品质量') };
    // #19：读取已应用的配置，命中字段优先回显其角色（特征/目标），未命中字段不参与（none）
    var savedSchema = await _mlLoadAppliedSchema();
    var savedFeatureSet = null, savedLabelSet = null;
    if (savedSchema) {
      savedFeatureSet = {}; savedLabelSet = {};
      (savedSchema.featureCols || []).forEach(function(c) { savedFeatureSet[c] = true; });
      (savedSchema.labelCols || []).forEach(function(c) { savedLabelSet[c] = true; });
    }
    var allItems = [];
    dictFields.forEach(function(f) {
      var cat = f.field_category || 'process';
      var group = catGroupMap[cat] || cat;
      var defaultRole = (cat === 'product' || cat === 'intermediate') ? 'label' : 'feature';
      // 有已应用配置时按配置回显：在配置内→对应角色；不在配置内→不参与
      if (savedFeatureSet) {
        if (savedFeatureSet[f.field_code]) defaultRole = 'feature';
        else if (savedLabelSet[f.field_code]) defaultRole = 'label';
        else defaultRole = 'none';
      }
      allItems.push({ key: f.field_code, label: f.field_name || f.field_code, unit: f.unit || '', group: group, defaultRole: defaultRole });
    });
    if (!allItems.length) {
      area.innerHTML = '<div class="empty-state" style="padding:16px"><p>' + t('字段字典为空，请先在「工艺图谱」页为节点绑定测点，字段信息将自动写入字典') + '</p></div>';
      return;
    }
    var html = '<table class="data-table"><thead><tr>' +
      '<th>' + t('指标名称') + '</th><th>' + t('所属分组') + '</th><th>' + t('单位') + '</th>' +
      '<th style="text-align:center">' + icon('download',{size:12}) + ' ' + t('输入特征') + '<br><span style="font-size:calc(10px * var(--font-scale));font-weight:400">' + t('模型的已知量') + '</span></th>' +
      '<th style="text-align:center">' + icon('upload',{size:12}) + ' ' + t('预测目标') + '<br><span style="font-size:calc(10px * var(--font-scale));font-weight:400">' + t('想知道的结果') + '</span></th>' +
      '<th style="text-align:center">' + t('⏭ 不参与') + '</th>' +
      '</tr></thead><tbody>';
    allItems.forEach(function(item) {
      var isFeature = item.defaultRole === 'feature';
      var isLabel = item.defaultRole === 'label';
      var name = 'schema_role_' + item.key;
      html += '<tr>' +
        '<td><span style="font-size:calc(12px * var(--font-scale))">' + escapeHtml(item.label) + '</span><br><span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);font-family:var(--font-mono)">' + escapeHtml(item.key) + '</span></td>' + // field_code
        '<td><span class="tag">' + escapeHtml(item.group) + '</span></td>' +
        '<td style="font-size:calc(12px * var(--font-scale))">' + escapeHtml(item.unit) + '</td>' +
        '<td style="text-align:center"><input type="radio" name="' + name + '" value="feature"' + (isFeature ? ' checked' : '') + '></td>' +
        '<td style="text-align:center"><input type="radio" name="' + name + '" value="label"' + (isLabel ? ' checked' : '') + '></td>' +
        '<td style="text-align:center"><input type="radio" name="' + name + '" value="none"' + (!isFeature && !isLabel ? ' checked' : '') + '></td>' +
      '</tr>';
    });
    html += '</tbody></table>';
    // 保存 item keys 到 dataset，供 apply 时读取
    area.innerHTML = html;
    area.setAttribute('data-item-keys', JSON.stringify(allItems.map(function(i) { return i.key; })));
    // #19：回显已应用的算法 / 链式开关 / 物理基线 / 状态文案
    if (savedSchema) {
      var algoSel = document.getElementById('mlModelTypeSelect');
      if (algoSel && savedSchema.modelType) algoSel.value = savedSchema.modelType;
      var chainCb = document.getElementById('mlChainedTargets');
      if (chainCb) chainCb.checked = !!savedSchema.chainedTargets;
      var validation = savedSchema.validation || {};
      var validationMode = document.getElementById('mlValidationMode');
      var validationField = document.getElementById('mlValidationField');
      var validationFolds = document.getElementById('mlValidationFolds');
      if (validationMode && validation.mode) validationMode.value = validation.mode;
      if (validationField) validationField.value = validation.groupField || validation.timeField || '';
      if (validationFolds && validation.folds) validationFolds.value = validation.folds;
      window.mlUpdateValidationMode();
      _mlBaselineConfig = savedSchema.baselines || {};
      var _blSt2 = document.getElementById('mlBaselineStatus');
      var _blN2 = Object.keys(_mlBaselineConfig).length;
      if (_blSt2) _blSt2.textContent = _blN2 ? ('· ' + t('物理基线 {n} 个目标', { n: _blN2 })) : '';
      document.getElementById('mlSchemaStatus').innerHTML =
        icon('check',{size:13,color:'var(--success)'}) + ' ' + t('当前已应用：{fc} 个输入特征，{lc} 个预测目标（已回显，可调整后重新应用）', { fc: (savedSchema.featureCols || []).length, lc: (savedSchema.labelCols || []).length });
    } else {
      document.getElementById('mlSchemaStatus').textContent = t('已加载 {n} 个指标，调整角色后点击「应用配置」', { n: allItems.length });
    }
  } catch (e) {
    area.innerHTML = '<div class="empty-state" style="color:var(--danger);padding:16px"><p>' + t('加载失败: ') + escapeHtml(e.message || '') + '</p></div>';
  }
};

// P6-5：灰箱物理基线配置 {target: {type:'linear', features:[...]}}（仅启用的目标入表）
var _mlBaselineConfig = {};

// 从当前 schema 选择读取 featureCols/labelCols
function _mlReadSchemaSelection() {
  var area = document.getElementById('mlSchemaPickerArea');
  if (!area || !area.getAttribute('data-item-keys')) return null;
  var keys = JSON.parse(area.getAttribute('data-item-keys') || '[]');
  var featureCols = [], labelCols = [];
  keys.forEach(function(key) {
    document.querySelectorAll('input[name="schema_role_' + key + '"]').forEach(function(r) {
      if (r.checked) { if (r.value === 'feature') featureCols.push(key); else if (r.value === 'label') labelCols.push(key); }
    });
  });
  return { featureCols: featureCols, labelCols: labelCols };
}

function _mlValidationModeLabel(mode) {
  return t({ random_kfold: '随机 K 折', group_batch: '按批次/组留出', time_rolling: '按时间滚动', time_rolling_batch: '按时间滚动并隔离批次' }[mode] || '随机 K 折');
}

function _mlValidationDescription(config) {
  config = config || {};
  var mode = config.mode || 'random_kfold';
  if (mode === 'group_batch') return t('按批次/组留出：同一组不会同时进入训练和验证，可降低同批次泄露；这不自动证明跨时间泛化。');
  if (mode === 'time_rolling') return t('按时间滚动：后续时间窗口只用于评估，避免未来数据泄漏；时间字段必须真实存在且可排序。');
  if (mode === 'time_rolling_batch') return t('按时间滚动并隔离生产批次：训练只用更早且完整结束的批次，验证使用后续批次；必须提供真实时间字段。');
  return t('随机 K 折：仅反映随机重采样表现，不能证明跨批次或未来时间仍然可信。');
}

window.mlUpdateValidationMode = function() {
  var mode = ((document.getElementById('mlValidationMode') || {}).value) || 'random_kfold';
  var field = document.getElementById('mlValidationField');
  var fieldWrap = document.getElementById('mlValidationFieldWrap');
  var help = document.getElementById('mlValidationHelp');
  if (fieldWrap) fieldWrap.style.opacity = mode === 'random_kfold' ? '0.58' : '1';
  if (field) {
    field.disabled = mode === 'random_kfold';
    field.readOnly = mode === 'group_batch';
    if (mode === 'group_batch') {
      field.value = '_production_batch_id';
      field.placeholder = '_production_batch_id';
    } else {
      if (field.value === '_production_batch_id') field.value = '';
      field.placeholder = (mode === 'time_rolling' || mode === 'time_rolling_batch') ? t('例如：collected_at') : t('随机 K 折无需字段');
    }
  }
  if (help) help.textContent = _mlValidationDescription({ mode: mode });
};

function _mlReadValidationConfig() {
  var mode = ((document.getElementById('mlValidationMode') || {}).value) || 'random_kfold';
  var field = String(((document.getElementById('mlValidationField') || {}).value) || '').trim();
  var folds = parseInt(String(((document.getElementById('mlValidationFolds') || {}).value) || '5'), 10);
  if (!Number.isFinite(folds) || folds < 2 || folds > 10) return { error: t('验证折数必须在 2 到 10 之间') };
  if (mode === 'group_batch') field = '_production_batch_id';
  if ((mode === 'time_rolling' || mode === 'time_rolling_batch') && !field) return { error: t('按时间滚动需要填写时间字段') };
  return { mode: mode, groupField: (mode === 'group_batch' || mode === 'time_rolling_batch') ? '_production_batch_id' : null, timeField: (mode === 'time_rolling' || mode === 'time_rolling_batch') ? field : null, folds: folds };
}

window.mlConfigBaselines = function() {
  var sel = _mlReadSchemaSelection();
  if (!sel) { showToast(t('请先点击「加载工艺指标」'), 'error'); return; }
  if (!sel.featureCols.length || !sel.labelCols.length) { showToast(t('请先选择输入特征和预测目标'), 'error'); return; }
  var body = '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:12px;line-height:1.6">' +
    t('为每个预测目标可选配置') + '<strong>' + t('线性物理基线') + '</strong>' + t('：勾选作为基线的输入特征（按物理意义选，如收率随进料量线性变化）。ML 将只学习') + '<strong>' + t('残差') + '</strong>' + t('，预测=基线+残差，OOD 越界时基线兜底。不勾选=纯 ML（无基线）。') +
    '</div>';
  body += sel.labelCols.map(function(lab) {
    var cur = _mlBaselineConfig[lab];
    var on = cur && cur.type === 'linear';
    var feats = (cur && cur.features) || [];
    var checks = sel.featureCols.map(function(f) {
      return '<label style="display:inline-flex;align-items:center;gap:3px;margin:0 10px 4px 0;font-size:calc(11px * var(--font-scale))">' +
        '<input type="checkbox" class="mlBlFeat" data-target="' + escapeHtml(lab) + '" value="' + escapeHtml(f) + '"' + (feats.indexOf(f) >= 0 ? ' checked' : '') + '>' + _mlFieldLabel(f, { unit: false }) + '</label>';
    }).join('');
    return '<div style="border:1px solid var(--border);border-radius:6px;padding:10px;margin-bottom:8px">' +
      '<label style="display:flex;align-items:center;gap:6px;font-weight:600;margin-bottom:6px">' +
        '<input type="checkbox" class="mlBlEnable" data-target="' + escapeHtml(lab) + '"' + (on ? ' checked' : '') + '> ' +
        _mlFieldLabel(lab) + ' — ' + t('启用线性基线') +
      '</label>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:4px">' + t('基线特征：') + '</div>' +
      '<div>' + checks + '</div>' +
    '</div>';
  }).join('');
  showModal(t('物理基线配置（灰箱）'), body,
    '<button class="btn btn-primary" ' + gwAction('ml.saveBaselineConfig') + '>' + t('保存') + '</button>' +
    '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button>');
};

window.mlSaveBaselineConfig = function() {
  var cfg = {};
  document.querySelectorAll('.mlBlEnable').forEach(function(en) {
    if (!en.checked) return;
    var tgt = en.getAttribute('data-target');
    var feats = [];
    document.querySelectorAll('.mlBlFeat[data-target="' + tgt + '"]').forEach(function(c) { if (c.checked) feats.push(c.value); });
    if (feats.length) cfg[tgt] = { type: 'linear', features: feats };
  });
  _mlBaselineConfig = cfg;
  var n = Object.keys(cfg).length;
  var st = document.getElementById('mlBaselineStatus');
  if (st) st.textContent = n ? ('· ' + t('物理基线 {n} 个目标', { n: n })) : '';
  closeModal();
  showToast(n ? t('已配置 {n} 个目标的物理基线，应用配置后生效', { n: n }) : t('已清除物理基线配置'), 'success');
};

window.mlApplySchemaFromPicker = async function() {
  var area = document.getElementById('mlSchemaPickerArea');
  var statusEl = document.getElementById('mlSchemaStatus');
  if (!area || !area.getAttribute('data-item-keys')) {
    showToast(t('请先点击「加载工艺指标」'), 'error'); return;
  }
  var keys = JSON.parse(area.getAttribute('data-item-keys') || '[]');
  var featureCols = [], labelCols = [];
  keys.forEach(function(key) {
    var radios = document.querySelectorAll('input[name="schema_role_' + key + '"]');
    radios.forEach(function(r) {
      if (r.checked) {
        if (r.value === 'feature') featureCols.push(key);
        else if (r.value === 'label') labelCols.push(key);
      }
    });
  });
  if (!featureCols.length || !labelCols.length) {
    showToast(t('至少需要选择 1 个输入特征和 1 个预测目标'), 'error'); return;
  }
  // P6-5：仅保留当前标签集内、且特征都在当前特征集内的基线配置
  var baselines = {};
  Object.keys(_mlBaselineConfig).forEach(function(tgt) {
    if (labelCols.indexOf(tgt) < 0) return;
    var feats = (_mlBaselineConfig[tgt].features || []).filter(function(f) { return featureCols.indexOf(f) >= 0; });
    if (feats.length) baselines[tgt] = { type: 'linear', features: feats };
  });
  var btn = document.getElementById('btnApplySchema');
  if (btn) { btn.disabled = true; btn.textContent = t('应用中…'); }
  // G1：算法选择
  var modelType = ((document.getElementById('mlModelTypeSelect') || {}).value) || 'xgboost';
  // P6-6：链式多目标开关
  var chainedTargets = !!((document.getElementById('mlChainedTargets') || {}).checked);
  var validation = _mlReadValidationConfig();
  if (validation.error) { showToast(gwApiErr(validation, t('未知错误')), 'warning'); if (btn) { btn.disabled = false; btn.innerHTML = icon('check',{size:14,color:'var(--success)'}) + ' ' + t('应用配置'); } return; }
  try {
    var res = await window.api.ml.setSchema(featureCols, labelCols, modelType, Object.keys(baselines).length ? baselines : undefined, chainedTargets, _mlCurrentProcessCode || undefined, validation);
    if (res && res.ok) {
      var _blN = Object.keys(baselines).length;
      if (statusEl) statusEl.innerHTML = icon('check',{size:13,color:'var(--success)'}) + ' ' + t('已应用：{fc} 个输入特征，{lc} 个预测目标', { fc: featureCols.length, lc: labelCols.length }) + (_blN ? ('（' + t('物理基线 {n} 个目标', { n: _blN }) + '）') : '') + (chainedTargets ? ('（' + t('链式多目标') + '）') : '') + '<div style="margin-top:4px;color:var(--text-muted)">' + escapeHtml(t('验证：{mode}。{desc}', { mode: _mlValidationModeLabel(validation.mode), desc: _mlValidationDescription(validation) })) + '</div>';
      // #19：持久化已生效配置，供重进页面回显
      await _mlSaveAppliedSchema({ featureCols: featureCols, labelCols: labelCols, modelType: modelType, chainedTargets: chainedTargets, baselines: baselines, validation: validation });
      showToast(t('Schema 已应用，下次训练时生效'), 'success');
    } else {
      showToast(gwApiErr(res, t('Schema 应用失败')), 'error');
    }
  } catch (e) {
    showToast(t('ML 服务不可达: ') + gwApiErr(e, t('未知错误')), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('check',{size:14,color:'var(--success)'}) + ' ' + t('应用配置'); }
  }
};

window.mlClearSchema = async function() {
  var statusEl = document.getElementById('mlSchemaStatus');
  var area = document.getElementById('mlSchemaPickerArea');
  try {
    var res = await window.api.ml.setSchema([], [], undefined, undefined, undefined, _mlCurrentProcessCode || undefined);
    if (res && res.ok) {
      // 重置选择器区域（清除已加载的指标数据）
      if (area) {
        area.innerHTML = '<div class="empty-state" style="padding:20px"><p>' + t('点击「加载工艺指标」从工艺建模中心导入可选指标') + '</p></div>';
        area.removeAttribute('data-item-keys');
      }
      if (statusEl) statusEl.textContent = t('已恢复自动检测');
      _mlBaselineConfig = {};
      var _blSt = document.getElementById('mlBaselineStatus');
      if (_blSt) _blSt.textContent = '';
      // #19：清除本地回显快照
      await _mlSaveAppliedSchema(null);
      showToast(t('Schema 已清除，将自动检测列'), 'success');
    } else {
      showToast(gwApiErr(res, t('清除失败')), 'error');
    }
  } catch (e) {
    showToast(t('ML 服务不可达: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

var _mlVersionPage = 1, _mlVersionPageSize = 10;
// ── 训练版本历史 ──────────────────────────────────────────────────────────────
window.mlRefreshVersions = async function() {
  var el = document.getElementById('mlVersionList');
  if (!el) return;
  el.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  try {
    // 必带当前工艺：训练历史按工艺隔离存储，不传则恒查默认工艺、非默认工艺看着像「没保留」
    var res = await window.api.ml.trainingVersions(_mlCurrentProcessCode || undefined);
    var versions = (res && res.versions) ? res.versions : [];
    if (!versions.length) {
      el.innerHTML = '<div class="empty-state" style="padding:20px"><p>' + t('暂无训练版本记录') + '</p></div>';
      return;
    }
    var vAll = versions.slice().reverse();
    var vTotal = vAll.length;
    var vTotalPages = Math.max(1, Math.ceil(vTotal / _mlVersionPageSize));
    if (_mlVersionPage > vTotalPages) _mlVersionPage = 1;
    var vPaged = vAll.slice((_mlVersionPage - 1) * _mlVersionPageSize, _mlVersionPage * _mlVersionPageSize);
    var html = '<table class="data-table"><thead><tr><th>#</th><th>' + t('训练时间') + '</th><th>' + t('数据来源') + '</th><th class="col-num">' + t('样本数') + '</th><th class="col-num">' + t('目标数') + '</th><th class="col-num">avg CV-R²</th><th title="' + t('单调约束：本次训练生效的单调方向约束项数（冲突时以警告标注）') + '">' + t('单调约束') + '</th><th title="' + t('链式多目标：前序目标的折外预测作为后续目标特征，按缺失率升序链式训练') + '">' + t('链式') + '</th><th>' + t('快照') + '</th></tr></thead><tbody>';
    vPaged.forEach(function(v) {
      var r2 = parseFloat(v.avg_r2);
      var r2Color = r2 >= 0.9 ? 'var(--success)' : (r2 >= 0.7 ? 'var(--warning)' : 'var(--danger)');
      // P6-2：单调约束单元格（已忽略/有冲突/正常/无）
      var monoN = parseInt(v.monotonic_constraints, 10) || 0;
      var warnN = Array.isArray(v.monotonic_warnings) ? v.monotonic_warnings.length : 0;
      var monoCell;
      if (monoN === 0) {
        monoCell = '<span style="color:var(--text-muted)">—</span>';
      } else if (v.monotonic_ignored) {
        monoCell = '<span style="color:var(--text-muted)" title="' + t('当前算法不支持单调约束，已忽略') + '">' + monoN + t('（已忽略）') + '</span>';
      } else if (warnN > 0) {
        monoCell = '<span style="color:var(--warning);font-weight:600;display:inline-flex;align-items:center;gap:2px" title="' + escapeHtml(v.monotonic_warnings.join('；')) + '">' + monoN + ' ' + icon('alert',{size:10,color:'var(--warning)'}) + warnN + '</span>';
      } else {
        monoCell = '<span style="color:var(--primary,#3B82F6);font-weight:600">' + monoN + '</span>';
      }
      html += '<tr>' +
        '<td class="mono" style="text-align:left">v' + escapeHtml(v.version_id) + '</td>' +
        '<td>' + formatDate(v.trained_at) + '</td>' +
        '<td><span class="tag">' + escapeHtml(v.source || '-') + '</span></td>' +
        '<td class="mono-num">' + escapeHtml(v.sample_count) + '</td>' +
        '<td class="mono-num">' + escapeHtml(v.target_count) + '</td>' +
        '<td class="mono-num" style="font-weight:600;color:' + r2Color + '">' + (isNaN(r2) ? '-' : r2.toFixed(4)) + '</td>' +
        '<td class="mono">' + monoCell + '</td>' +
        '<td class="mono">' + (v.chained_targets
          ? '<span style="color:var(--primary,#3B82F6);font-weight:600" title="' + escapeHtml(t('链序：') + (Array.isArray(v.chain_order) ? v.chain_order.join(' → ') : '')) + '">' + (Array.isArray(v.chain_order) ? v.chain_order.length : '✓') + '</span>'
          : '<span style="color:var(--text-muted)">—</span>') + '</td>' +
        '<td><button class="btn btn-outline btn-xs" ' + gwAction('ml.viewVersionSnapshot', v.version_id) + '>' + t('快照') + '</button></td>' +
      '</tr>';
    });
    html += '</tbody></table>';
    if (vTotal > _mlVersionPageSize) {
      html += '<div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 0;font-size:calc(12px * var(--font-scale))">' +
        '<span style="color:var(--text-muted)">' + t('第 {p} / {n} 页，共 {total} 条', { p: _mlVersionPage, n: vTotalPages, total: vTotal }) + '</span>' +
        (_mlVersionPage > 1 ? '<button class="btn btn-outline btn-xs" ' + gwAction('ml.versionPagePrev') + '>' + t('上一页') + '</button>' : '<button class="btn btn-outline btn-xs" disabled>' + t('上一页') + '</button>') +
        (_mlVersionPage < vTotalPages ? '<button class="btn btn-outline btn-xs" ' + gwAction('ml.versionPageNext') + '>' + t('下一页') + '</button>' : '<button class="btn btn-outline btn-xs" disabled>' + t('下一页') + '</button>') +
        '</div>';
    }
    el.innerHTML = html;
  } catch (e) {
    el.innerHTML = '<div class="empty-state" style="padding:16px;color:var(--text-secondary)"><p>' + t('ML 服务不可达，请确认已启动') + '</p></div>';
  }
};

// ── P6-8 训练集版本快照查看 ────────────────────────────────────────────────────
window.mlViewVersionSnapshot = async function(versionId) {
  try {
    var res = await window.api.ml.getVersionSnapshot(versionId, _mlCurrentProcessCode || undefined);
    if (!res || !res.ok) {
      showToast(gwApiErr(res, t('快照文件不存在（该版本可能在训练快照功能启用前完成训练）')), 'warning');
      return;
    }
    var s = res.snapshot;
    var html = '<div style="font-size:calc(12px * var(--font-scale));line-height:1.6">';
    html += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px">';
    html += '<div><span style="color:var(--text-muted)">' + t('版本') + '</span><br><b class="mono">v' + escapeHtml(String(s.version_id)) + '</b></div>';
    html += '<div><span style="color:var(--text-muted)">' + t('训练时间') + '</span><br>' + escapeHtml(String(s.trained_at || '-')) + '</div>';
    html += '<div><span style="color:var(--text-muted)">' + t('数据来源') + '</span><br>' + escapeHtml(String(s.source || '-')) + '</div>';
    html += '<div><span style="color:var(--text-muted)">' + t('样本数') + '</span><br><b class="mono">' + escapeHtml(String(s.sample_count || 0)) + '</b></div>';
    html += '</div>';
    if (s.pool_sha256) {
      html += '<div style="background:var(--bg-tertiary);border-radius:4px;padding:6px 8px;margin-bottom:10px;word-break:break-all">' +
        '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('数据池 SHA256') + '</span><br>' +
        '<span class="mono" style="font-size:calc(11px * var(--font-scale))">' + escapeHtml(String(s.pool_sha256)) + '</span></div>';
    }
    var feats = Array.isArray(s.feature_cols) ? s.feature_cols : [];
    var labels = Array.isArray(s.label_cols) ? s.label_cols : [];
    html += '<div style="margin-bottom:10px"><b>' + t('特征列（') + feats.length + '）</b><div style="max-height:120px;overflow-y:auto;background:var(--bg-tertiary);border-radius:4px;padding:6px 8px;margin-top:4px">';
    if (feats.length) {
      html += feats.map(function(f) { return '<span style="display:inline-block;margin:2px 4px 2px 0;font-size:calc(11px * var(--font-scale))">' + _mlFieldLabel(f, { unit: false }) + '</span>'; }).join('');
    } else { html += '<span style="color:var(--text-muted)">—</span>'; }
    html += '</div></div>';
    html += '<div style="margin-bottom:10px"><b>' + t('标签列（') + labels.length + '）</b><div style="background:var(--bg-tertiary);border-radius:4px;padding:6px 8px;margin-top:4px">';
    if (labels.length) {
      html += labels.map(function(f) { return '<span style="display:inline-block;margin:2px 4px 2px 0;font-size:calc(11px * var(--font-scale))">' + _mlFieldLabel(f, { unit: false }) + '</span>'; }).join('');
    } else { html += '<span style="color:var(--text-muted)">—</span>'; }
    html += '</div></div>';
    var sids = Array.isArray(s.sample_ids) ? s.sample_ids : [];
    if (sids.length) {
      html += '<div style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('样本 ID 范围：') + escapeHtml(String(sids[0])) + ' ~ ' + escapeHtml(String(sids[sids.length - 1])) + t('（共 ') + sids.length + t(' 条）') + '</div>';
    }
    html += '</div>';
    showModal('v' + versionId + t(' 训练集快照'), html, '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('关闭') + '</button>');
  } catch (e) {
    showToast(t('快照加载失败：') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// ── P2-T9 反馈样本分层统计 ────────────────────────────────────────────────────
window.mlRefreshSampleClassStats = async function() {
  var el = document.getElementById('mlSampleClassStats');
  if (!el) return;
  el.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  try {
    var stats = await window.api.ml.sampleClassStats();
    var meta = {
      A: { name: t('正样本（全采纳）'), color: 'var(--success)', desc: t('专家全部采纳，作为正向学习样本') },
      B: { name: t('混合样本'), color: 'var(--warning)', desc: t('部分采纳部分驳回，常规权重') },
      C: { name: t('负样本（多驳回）'), color: 'var(--danger)', desc: t('高比例驳回，加大权重重点纠偏') },
    };
    var byClass = {};
    (stats || []).forEach(function(row) { byClass[row.sample_class] = row; });
    var total = (stats || []).reduce(function(s, r) { return s + (r.sample_count || 0); }, 0);
    if (total === 0) {
      el.innerHTML = '<div class="empty-state" style="padding:20px"><p>' + t('暂无已分层的反馈样本（需先完成案例复盘闭环）') + '</p></div>';
      return;
    }
    var html = '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px">';
    ['A', 'B', 'C'].forEach(function(cls) {
      var m = meta[cls];
      var row = byClass[cls];
      var count = row ? row.sample_count : 0;
      var avgW = row && row.avg_weight != null ? parseFloat(row.avg_weight).toFixed(2) : '-';
      var pct = total > 0 ? Math.round((count / total) * 100) : 0;
      html += '<div style="border:1px solid var(--border);border-left:4px solid ' + m.color + ';border-radius:8px;padding:14px">' +
        '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">' +
          '<span style="display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:' + m.color + ';color:var(--color-legacy-000);font-weight:700;font-size:calc(13px * var(--font-scale))">' + cls + '</span>' +
          '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + escapeHtml(m.name) + '</span>' +
        '</div>' +
        '<div style="font-size:calc(26px * var(--font-scale));font-weight:700;font-family:var(--font-mono);color:' + m.color + '">' + count +
          '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);font-weight:400;margin-left:4px">' + t('条 · {pct}%', { pct: pct }) + '</span></div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-top:6px">' + t('平均权重') + ' <b style="font-family:var(--font-mono)">' + avgW + '</b></div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:4px;line-height:1.5">' + escapeHtml(m.desc) + '</div>' +
      '</div>';
    });
    html += '</div>';
    el.innerHTML = html;
  } catch (e) {
    el.innerHTML = '<div class="empty-state" style="padding:16px;color:var(--text-secondary)"><p>' + t('样本统计加载失败') + '</p></div>';
  }
};

// ── 反推推理表单（新交互方式）─────────────────────────────────────────────────
// 内部状态：目标列表 + 约束列表
var _mlRevTargets = {};    // {field_key: target_value}
var _mlRevConstraints = {}; // {field_key: {min, max}}

window.mlAddReverseTarget = function() {
  var fieldEl = document.getElementById('mlRevTargetField');
  var valEl = document.getElementById('mlRevTargetValue');
  if (!fieldEl || !valEl) return;
  var field = fieldEl.value.trim();
  var val = safeParseFloat(valEl.value);
  if (!field) { showToast(t('请输入目标指标字段编码'), 'error'); return; }
  if (val === null) { showToast(t('请输入有效的期望数值'), 'error'); return; }
  if (_mlRevConstraints && _mlRevConstraints[field] !== undefined) {
    showToast(t('该字段已作为「可调参数」，不能同时作为目标指标'), 'error'); return;
  }
  _mlRevTargets[field] = val;
  fieldEl.value = ''; valEl.value = '';
  _renderRevTargetList();
};

function _renderRevTargetList() {
  var el = document.getElementById('mlRevTargetList');
  if (!el) return;
  var html = '';
  Object.keys(_mlRevTargets).forEach(function(key) {
    html += '<span style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;background:var(--bg-secondary);border:1px solid var(--accent);border-radius:20px;font-size:calc(12px * var(--font-scale))">' +
      '<span style="color:var(--accent)">' + _mlFieldLabel(key) + '</span>' +
      '<span style="font-weight:700">= ' + _mlRevTargets[key] + '</span>' +
      // P1-4：gwAction 属性自带 JSON 转义，无需再手工 &quot; 转义特殊字符
      '<button ' + gwAction('ml.revTargetRemove', key) + ' style="background:none;border:none;cursor:pointer;color:var(--text-muted);padding:0;line-height:1">✕</button>' +
    '</span>';
  });
  el.innerHTML = html || '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('尚未添加目标（至少需要 1 个）') + '</span>';
}

window._mlRevTargetRemove = function(key) {
  delete _mlRevTargets[key];
  _renderRevTargetList();
};

window.mlAddReverseConstraint = function() {
  var fEl = document.getElementById('mlRevConstrField');
  var minEl = document.getElementById('mlRevConstrMin');
  var maxEl = document.getElementById('mlRevConstrMax');
  if (!fEl || !minEl || !maxEl) return;
  var field = fEl.value.trim();
  var minV = safeParseFloat(minEl.value);
  var maxV = safeParseFloat(maxEl.value);
  if (!field) { showToast(t('请输入参数字段编码'), 'error'); return; }
  if (minV === null || maxV === null) { showToast(t('请输入有效的最小值和最大值'), 'error'); return; }
  if (minV >= maxV) { showToast(t('最小值必须小于最大值'), 'error'); return; }
  if (_mlRevTargets && _mlRevTargets[field] !== undefined) {
    showToast(t('该字段已作为「目标指标」，不能同时作为可调参数'), 'error'); return;
  }
  _mlRevConstraints[field] = { min: minV, max: maxV };
  fEl.value = ''; minEl.value = ''; maxEl.value = '';
  _renderRevConstraintList();
};

function _renderRevConstraintList() {
  var el = document.getElementById('mlRevConstraintList');
  if (!el) return;
  var keys = Object.keys(_mlRevConstraints);
  if (!keys.length) {
    el.innerHTML = '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('尚未添加约束（可选，不添加则使用历史数据范围）') + '</span>';
    return;
  }
  var html = '';
  keys.forEach(function(key) {
    var c = _mlRevConstraints[key];
    html += '<div style="display:flex;align-items:center;gap:10px;padding:5px 10px;background:var(--bg-secondary);border-radius:6px;font-size:calc(12px * var(--font-scale))">' +
      '<span style="color:var(--text-primary);flex:1">' + _mlFieldLabel(key) + '</span>' +
      '<span style="color:var(--text-secondary)">' + t('范围：') + c.min + ' ~ ' + c.max + '</span>' +
      '<button ' + gwAction('ml.revConstrRemove', key) + ' style="background:none;border:none;cursor:pointer;color:var(--text-muted);padding:0 4px">✕</button>' +
    '</div>';
  });
  el.innerHTML = html;
}

window._mlRevConstrRemove = function(key) {
  delete _mlRevConstraints[key];
  _renderRevConstraintList();
};

window.mlClearReverseForm = function() {
  _mlRevTargets = {};
  _mlRevConstraints = {};
  _renderRevTargetList();
  _renderRevConstraintList();
  var resultEl = document.getElementById('mlReverseResult');
  if (resultEl) resultEl.innerHTML = '<div class="ui-empty"><div class="ui-empty-icon">' + icon('refresh') + '</div><div class="ui-empty-title">' + t('设定目标值后点击开始反算') + '</div></div>';
};

// 当前反算所用工艺（与训练/状态共用 _mlCurrentProcessCode；空=默认 needle_coke）
function _mlReverseProcessCode() { return _mlCurrentProcessCode || undefined; }

// #24：运行中时禁用三个反算按钮（避免重复提交；状态列单一真相在服务端）
function _mlSetReverseRunning(running) {
  _mlRevJobRunning = running;
  ['btnReverseInfer', 'btnReverseInfer2', 'btnReverseInferPareto', 'btnEconOptimize'].forEach(function(id) {
    var b = document.getElementById(id);
    if (b) b.disabled = running;
  });
}

// #24：把当前表单的 target/constraint 组装成提交载荷
function _mlBuildReversePayload(extra) {
  var constraintsPayload = {};
  Object.keys(_mlRevConstraints).forEach(function(key) {
    constraintsPayload[key] = [_mlRevConstraints[key].min, _mlRevConstraints[key].max];
  });
  var payload = { target_values: _mlRevTargets, process_code: _mlReverseProcessCode() };
  if (Object.keys(constraintsPayload).length) payload.constraints = constraintsPayload;
  if (extra) Object.keys(extra).forEach(function(k) { payload[k] = extra[k]; });
  return payload;
}

// #24：统一提交入口——提交后台任务 → 启动轮询（不再同步阻塞）
async function _mlSubmitReverse(extra) {
  if (!Object.keys(_mlRevTargets).length) {
    showToast(t('请先在「① 设定预测目标」中添加至少一个目标'), 'error'); return;
  }
  var resultEl = document.getElementById('mlReverseResult');
  _mlSetReverseRunning(true);
  if (resultEl) resultEl.innerHTML = _mlRenderReverseProgress({ progress: 0, message: t('正在提交…') });
  try {
    var sub = await window.api.ml.reverseInferSubmit(_mlBuildReversePayload(extra));
    if (!sub || !sub.ok) {
      _mlSetReverseRunning(false);
      var emsg = (sub && sub.error) ? sub.error : t('提交反算失败');
      if (resultEl) resultEl.innerHTML = '<div class="empty-state" style="color:var(--danger)"><p>' + escapeHtml(emsg) + '</p></div>';
      return;
    }
    _mlStartReversePoll();
  } catch (e) {
    _mlSetReverseRunning(false);
    if (resultEl) resultEl.innerHTML = '<div class="empty-state" style="color:var(--danger)"><p>' + t('反算失败: ') + escapeHtml(e.message || '') + '</p></div>';
  }
}

window.mlRunReverseInferForm = function(method) {
  return _mlSubmitReverse(method === 'minimize' ? { method: 'minimize' } : null);
};

/**
 * P3-T6: Pareto 多目标反推 — 三种权重策略并行运行，返回对比卡片（#24 改为异步提交+轮询）
 */
window.mlRunParetoInfer = function() {
  return _mlSubmitReverse({ num_pareto_solutions: 3 });
};

/**
 * V4.0 A6/A7：经济目标寻优——主进程从 field_economics 组系数（C 级，仅 localhost），
 * 复用 #24 异步轮询。process_code 为空时阻断（P1-01：不落默认工艺）。
 */
window.mlRunEconOptimize = async function() {
  var pc = _mlReverseProcessCode();
  if (!pc) { showToast(t('请先在顶部选择具体工艺（经济寻优不使用默认工艺）'), 'error'); return; }
  var metricEl = document.getElementById('mlEconTargetMetric');
  var npEl = document.getElementById('mlEconNumPareto');
  var metric = metricEl ? metricEl.value : 'profit';
  var numPareto = (npEl && npEl.value === '3') ? 3 : 1;
  var constraintsPayload = {};
  Object.keys(_mlRevConstraints).forEach(function(key) {
    constraintsPayload[key] = [_mlRevConstraints[key].min, _mlRevConstraints[key].max];
  });
  var resultEl = document.getElementById('mlReverseResult');
  _mlSetReverseRunning(true);
  if (resultEl) resultEl.innerHTML = _mlRenderReverseProgress({ progress: 0, message: t('正在提交经济寻优…') });
  try {
    var params = { process_code: pc, targetMetric: metric, numPareto: numPareto };
    if (Object.keys(constraintsPayload).length) params.constraints = constraintsPayload;
    var sub = await window.api.econ.optimizeSubmit(params);
    if (!sub || !sub.ok) {
      _mlSetReverseRunning(false);
      var emsg = gwApiErr(sub, t('提交经济寻优失败'));
      if (resultEl) resultEl.innerHTML = '<div class="empty-state" style="color:var(--danger)"><p>' + escapeHtml(emsg) + '</p></div>';
      return;
    }
    _mlStartReversePoll();
  } catch (e) {
    _mlSetReverseRunning(false);
    if (resultEl) resultEl.innerHTML = '<div class="empty-state" style="color:var(--danger)"><p>' + t('经济寻优失败: ') + escapeHtml(e.message || '') + '</p></div>';
  }
};

// #24：渲染反算进度条 + 取消按钮（运行中态，每秒轮询刷新）
function _mlRenderReverseProgress(s) {
  var pct = Math.max(0, Math.min(100, parseInt(s.progress, 10) || 0));
  return '<div class="data-panel" style="padding:18px">' +
    '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
      '<span style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);display:inline-flex;align-items:center;gap:6px">' +
        '<span class="spinner" style="width:14px;height:14px"></span>' + escapeHtml(s.message || t('反算进行中…')) + '</span>' +
      '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--primary)">' + pct + '%</span>' +
    '</div>' +
    '<div style="height:8px;background:var(--border);border-radius:4px;overflow:hidden;margin-bottom:14px">' +
      '<div class="ml-train-bar" style="height:100%;width:' + pct + '%"></div>' +
    '</div>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:12px">' +
      t('反算在后台运行，可离开本页稍后回来查看进度与结果。') + '</div>' +
    '<button class="btn btn-outline btn-sm" ' + gwAction('ml.cancelReverseJob') + '>' + icon('minus',{size:13}) + ' ' + t('中断反算') + '</button>' +
  '</div>';
}

// #24：取消当前反算任务
window.mlCancelReverseJob = async function() {
  try { await window.api.ml.reverseInferCancel(_mlReverseProcessCode()); } catch (e) { /* 忽略 */ }
  // 轮询会拿到 cancelled 状态并收尾
};

function _mlStartReversePoll() {
  if (_mlRevPollTimer) { clearInterval(_mlRevPollTimer); _mlRevPollTimer = null; }
  _mlPollReverseJob();   // 立即拉一次
  _mlRevPollTimer = setInterval(_mlPollReverseJob, 1000);
}

function _mlStopReversePoll() {
  if (_mlRevPollTimer) { clearInterval(_mlRevPollTimer); _mlRevPollTimer = null; }
}

// #24：轮询反算任务状态，刷新进度条 / 渲染完成结果 / 处理失败与取消
async function _mlPollReverseJob() {
  var resultEl = document.getElementById('mlReverseResult');
  if (!resultEl) { _mlStopReversePoll(); return; }   // 已离开反算 Tab，停止轮询
  var s;
  try {
    s = await window.api.ml.reverseInferStatus(_mlReverseProcessCode());
  } catch (e) { return; }   // 单次失败不中断轮询
  if (!s || !s.ok) return;
  if (s.status === 'running') {
    _mlSetReverseRunning(true);
    resultEl.innerHTML = _mlRenderReverseProgress(s);
  } else if (s.status === 'done') {
    _mlStopReversePoll();
    _mlSetReverseRunning(false);
    resultEl.innerHTML = _buildReverseResultHtml(s.result || {});
  } else if (s.status === 'failed') {
    _mlStopReversePoll();
    _mlSetReverseRunning(false);
    await _mlEnsureFieldMeta();
    resultEl.innerHTML = _mlBuildReverseErrorHtml(s.result || s);
  } else if (s.status === 'cancelled') {
    _mlStopReversePoll();
    _mlSetReverseRunning(false);
    resultEl.innerHTML = '<div class="ui-empty"><div class="ui-empty-icon">' + icon('alert') + '</div><div class="ui-empty-title">' + t('反算已中断') + '</div><div class="ui-empty-sub">' + t('可调整目标后重新发起') + '</div></div>';
  } else {   // idle
    _mlStopReversePoll();
    _mlSetReverseRunning(false);
  }
}

// #24：进入反算 Tab 时——渲染已有目标/约束 chip（修「残留但删不掉」），并重连服务端在跑/已完成的任务
async function _mlReverseTabOnEnter() {
  _renderRevTargetList();
  _renderRevConstraintList();
  var s;
  try { s = await window.api.ml.reverseInferStatus(_mlReverseProcessCode()); } catch (e) { return; }
  if (!s || !s.ok) return;
  if (s.status === 'running' || s.status === 'done') {
    // 复原本次反算的目标/约束，使表单与服务端任务一致（离开再回来可回看）
    if (s.target_values && Object.keys(s.target_values).length) {
      _mlRevTargets = {};
      Object.keys(s.target_values).forEach(function(k) { _mlRevTargets[k] = s.target_values[k]; });
    }
    if (s.constraints && Object.keys(s.constraints).length) {
      _mlRevConstraints = {};
      Object.keys(s.constraints).forEach(function(k) {
        var pair = s.constraints[k];
        if (Array.isArray(pair) && pair.length === 2) _mlRevConstraints[k] = { min: pair[0], max: pair[1] };
      });
    }
    _renderRevTargetList();
    _renderRevConstraintList();
  }
  if (s.status === 'running') {
    _mlStartReversePoll();
  } else if (s.status === 'done') {
    _mlSetReverseRunning(false);
    var resultEl = document.getElementById('mlReverseResult');
    if (resultEl) resultEl.innerHTML = _buildReverseResultHtml(s.result || {});
  }
}

// #32：把反推后端错误里的英文字段码翻译成中文名，并优化文案。
// 优先用结构化 res.available_targets；无则对 res.error 串内的代号做正则替换兜底。
function _mlBuildReverseErrorHtml(res) {
  var avail = (res && Array.isArray(res.available_targets)) ? res.available_targets : null;
  if (res && res.errorCode === 'TARGET_NOT_IN_MODEL' && avail) {
    var names = avail.map(function(c) { return _mlFieldText(c, { unit: false }); });
    var listHtml = avail.map(function(c) { return '<li style="margin:2px 0">' + _mlFieldLabel(c, { unit: false }) + '</li>'; }).join('');
    return '<div style="padding:14px;color:var(--text-secondary)">' +
      '<div style="font-weight:600;color:var(--warning,#f59e0b);margin-bottom:8px;display:flex;align-items:center;gap:6px">' + icon('alert',{color:'var(--warning)'}) + ' ' + t('所选目标指标尚未训练，无法反算') + '</div>' +
      '<div style="font-size:calc(12px * var(--font-scale));line-height:1.7;margin-bottom:8px">' +
        t('当前模型只学习了下列指标，请从中选择作为反算目标；若需反算其它指标，请先在「服务状态 → 指标角色配置」把它设为预测目标并重新训练。') + '</div>' +
      (names.length ? ('<div style="font-size:calc(12px * var(--font-scale));margin-bottom:4px;color:var(--text-muted)">' + t('当前可反算目标：') + '</div><ul style="margin:0;padding-left:20px;font-size:calc(12px * var(--font-scale))">' + listHtml + '</ul>')
                    : ('<div style="color:var(--text-muted)">' + t('模型暂无已训练目标，请先训练模型。') + '</div>')) +
      // #四.4(b)：直接给跳转入口，免去用户手动找「高级分析 → 指标 Schema」
      '<div style="margin-top:12px"><button class="btn btn-outline btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.jumpToSchemaConfig') + '>' + icon('settings',{size:13}) + t('前往指标角色配置') + '</button></div>' +
    '</div>';
  }
  // 兜底：替换 error 串中出现的字段代号为中文
  var msg = (res && res.error) ? String(res.error) : t('反算失败，请确认 ML 模型已训练');
  var meta = _fieldMetaCache || {};
  Object.keys(meta).forEach(function(code) {
    if (code && msg.indexOf(code) >= 0) {
      var nm = meta[code].name || code;
      if (nm !== code) msg = msg.split(code).join(nm);
    }
  });
  return '<div class="empty-state" style="color:var(--danger)"><p>' + escapeHtml(msg) + '</p></div>';
}

function _buildReverseResultHtml(res) {
  // P3-T6: 如果返回了 Pareto 方案，优先渲染三列对比卡片
  if (res.pareto_solutions && res.pareto_solutions.length >= 2) {
    return _buildParetoCardsHtml(res.pareto_solutions);
  }

  // 兜底：单方案结果（旧格式兼容）
  var statusBadge = res.converged
    ? '<span class="tag tag-done">' + t('已收敛') + '</span>'
    : '<span class="tag tag-awaiting">' + t('未完全收敛') + '</span>';
  var bodyHtml = '<div class="detail-grid" style="margin-bottom:12px">' +
    '<div class="detail-item"><div class="label">' + t('优化状态') + '</div><div class="value">' + statusBadge + '</div></div>' +
    '<div class="detail-item"><div class="label">' + t('优化损失') + '</div><div class="value mono">' + fmtNum(res.optimization_loss, { decimals: 6 }) + '</div></div>' +
    '<div class="detail-item"><div class="label">' + t('迭代次数') + '</div><div class="value">' + (res.iterations || '−') + '</div></div>' +
    '<div class="detail-item"><div class="label">' + t('方法') + '</div><div class="value">' + escapeHtml(res.method_used || '−') + '</div></div>' +
    (typeof res.econ_value_at_optimum === 'number'
      ? '<div class="detail-item"><div class="label">' + t('预期经济价值（边际估算）') + '</div><div class="value mono" style="color:' + (res.econ_value_at_optimum >= 0 ? 'var(--success)' : 'var(--danger)') + '">' + fmtNum(res.econ_value_at_optimum, { decimals: 2 }) + ' CNY</div></div>'
      : '') +
    '</div>' +
    (typeof res.econ_value_at_optimum === 'number'
      ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin:-6px 0 10px">' + t('经济寻优结果为工艺优化边际测算，须经规则引擎与物理验证二次校验后方可执行，不替代财务核算。') + '</div>'
      : '');
  if (res.feature_recommendations && res.feature_recommendations.length > 0) {
    bodyHtml += _buildSingleRecommendationsTable(res.feature_recommendations);
  }
  if (res.predicted_at_optimum && Object.keys(res.predicted_at_optimum).length > 0) {
    bodyHtml += _buildPredictAtOptimumTable(res.predicted_at_optimum, res.target_requested, res.interval_at_optimum);
  }
  return gwPanel({ title: t('反算结果'), body: bodyHtml });
}

// ── P3-T6: Pareto 三列对比卡片 ───────────────────────────────────────────────
var _PARETO_CFG = {
  conservative: { icon: icon('shield'), label: '保守方案', color: 'var(--color-legacy-00b4d8)', border: 'color-mix(in srgb, var(--color-legacy-00b4d8) 40%, transparent)', desc: '低风险、稳健收益，适合常规操作' },
  balanced:     { icon: icon('scale'), label: '平衡方案', color: 'var(--color-legacy-00e676)', border: 'color-mix(in srgb, var(--color-legacy-00e676) 40%, transparent)', desc: '收益与风险均衡，综合最优' },
  aggressive:   { icon: icon('rocket'), label: '激进方案', color: 'var(--color-legacy-ffd600)', border: 'color-mix(in srgb, var(--color-legacy-ffd600) 40%, transparent)', desc: '追求最高收益，执行难度较大' },
};
function _paretoCfgT(cfg) {
  return { icon: cfg.icon, label: t(cfg.label), color: cfg.color, border: cfg.border, desc: t(cfg.desc) };
}

// C1r：只渲染 ML 端随方案返回的 OOF CVaR 证据；不得从普通收益值推测最差情形。
function _riskReturnHtml(riskReturn) {
  if (!riskReturn || riskReturn.status !== 'available' || typeof riskReturn.cvar_5 !== 'number') {
    var reason = riskReturn && riskReturn.reason ? String(riskReturn.reason) : t('当前模型没有可用的 OOF 尾部校准证据');
    return '<div style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--border);font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' +
      icon('info', { size: 12 }) + ' ' + escapeHtml(t('最差 5% 情形：证据不足')) + ' · ' + escapeHtml(reason) + '</div>';
  }
  var color = riskReturn.cvar_5 >= 0 ? 'var(--success,#00E676)' : 'var(--danger,#D50000)';
  return '<div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;padding-top:6px;border-top:1px dashed var(--border)">' +
    '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('最差 5% 情形（CVaR）')) + '</span>' +
    '<span style="font-family:var(--font-mono);font-size:calc(13px * var(--font-scale));font-weight:700;color:' + color + '">' + fmtNum(riskReturn.cvar_5, { decimals: 2 }) + ' CNY</span>' +
  '</div>';
}

function _riskReturnFrontierHtml(solutions) {
  var pts = (solutions || []).filter(function(sol) {
    return sol && sol.risk_return && sol.risk_return.status === 'available' &&
      typeof sol.risk_return.expected_return === 'number' && typeof sol.risk_return.cvar_5 === 'number';
  });
  if (pts.length < 2) {
    return '<div style="margin:8px 0 14px;padding:8px 10px;border:1px dashed var(--border);border-radius:6px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
      icon('info', { size: 13 }) + ' ' + t('风险—收益前沿暂不可绘制：至少两组方案需要 OOF 尾部校准证据。') + '</div>';
  }
  var xs = pts.map(function(p) { return p.risk_return.cvar_5; });
  var ys = pts.map(function(p) { return p.risk_return.expected_return; });
  var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
  var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
  var xSpan = Math.max(maxX - minX, 1e-9), ySpan = Math.max(maxY - minY, 1e-9);
  var dots = pts.map(function(p) {
    var x = 8 + 84 * (p.risk_return.cvar_5 - minX) / xSpan;
    var y = 88 - 78 * (p.risk_return.expected_return - minY) / ySpan;
    var cfg = _paretoCfgT(_PARETO_CFG[p.solution_type] || { color: 'var(--accent)', icon: '', label: p.solution_type, border: '', desc: '' });
    return '<circle cx="' + String(Math.round(x * 10) / 10) + '" cy="' + String(Math.round(y * 10) / 10) + '" r="4" fill="' + cfg.color + '"><title>' + escapeHtml(cfg.label + ' | CVaR ' + fmtNum(p.risk_return.cvar_5, { decimals: 2 }) + ' | ' + t('期望收益') + ' ' + fmtNum(p.risk_return.expected_return, { decimals: 2 })) + '</title></circle>';
  }).join('');
  return '<div style="margin:8px 0 14px;padding:10px;border:1px solid var(--border);border-radius:7px;background:var(--bg-secondary)">' +
    '<div style="font-weight:600;font-size:calc(12px * var(--font-scale));margin-bottom:2px">' + icon('chart', { size: 14 }) + ' ' + t('风险—收益前沿') + '</div>' +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-bottom:5px">' + t('横轴为最差 5% 情形（CVaR），纵轴为期望收益；仅展示具备 OOF 尾部证据的方案。') + '</div>' +
    '<svg viewBox="0 0 100 100" role="img" aria-label="' + escapeHtml(t('风险—收益前沿')) + '" style="width:100%;max-width:360px;height:160px;display:block"><path d="M8 8V88H94" fill="none" stroke="var(--border)" stroke-width="1"/>' + dots + '</svg>' +
  '</div>';
}

function _buildParetoCardsHtml(solutions) {
  var html = '<div style="margin-bottom:8px">' +
    '<div style="font-weight:600;font-size:calc(14px * var(--font-scale));color:var(--text-primary);display:inline-flex;align-items:center;gap:6px" title="' + t('多目标权衡反算（Pareto 方案对比）') + '">' + icon('flask') + t('多目标权衡反算 — 方案对比') + '</div>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:4px">' + t('差分进化算法精化，三种权重策略各自最优解。选择最适合当前工况的方案执行。') + '</div>' +
  '</div>' +
  '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-bottom:8px">';

  solutions.forEach(function(sol) {
    var cfg = _paretoCfgT(_PARETO_CFG[sol.solution_type] || { icon: icon('chart'), label: sol.solution_type, color: 'var(--accent)', border: 'var(--border)', desc: '' });
    var gainPct = Math.round((sol.expected_gain_score || 0) * 100);
    var riskPct = Math.round((sol.risk_score || 0) * 100);
    var complexVal = sol.execution_complexity || 0;
    var stars = Math.round(complexVal * 5);
    var starsHtml = '★'.repeat(stars) + '☆'.repeat(5 - stars);
    var starsColor = stars <= 2 ? 'var(--color-legacy-00e676)' : (stars <= 3 ? 'var(--color-legacy-ffd600)' : 'var(--color-legacy-d50000)');
    var convergeBadge = sol.converged
      ? '<span style="font-size:calc(10px * var(--font-scale));background:color-mix(in srgb, var(--success) 15%, transparent);color:var(--success,#00E676);padding:1px 6px;border-radius:8px">' + t('已收敛') + '</span>'
      : '<span style="font-size:calc(10px * var(--font-scale));background:color-mix(in srgb, var(--warning) 15%, transparent);color:var(--warning,#FFD600);padding:1px 6px;border-radius:8px">' + t('未完全收敛') + '</span>';
    var refineBadge = sol.refinement_converged
      ? '<span style="font-size:calc(10px * var(--font-scale));background:color-mix(in srgb, var(--info) 15%, transparent);color:var(--color-status-info,#00B4D8);padding:1px 6px;border-radius:8px">SLSQP ✓</span>'
      : '';

    // 推荐参数列表（最多 5 条，只显示 !is_fixed）
    var recs = (sol.feature_recommendations || []).filter(function(r) { return !r.is_fixed; }).slice(0, 5);
    var recsHtml = recs.length ? recs.map(function(r) {
      var devSign = r.deviation_from_baseline > 0 ? '+' : '';
      var devColor = Math.abs(r.deviation_from_baseline) > 0.5 ? 'var(--color-legacy-ffd600)' : 'var(--color-legacy-00e676)';
      return '<div style="display:flex;justify-content:space-between;align-items:baseline;' +
        'font-size:calc(11px * var(--font-scale));padding:3px 0;border-bottom:1px solid var(--border)">' +
        '<span style="color:var(--text-secondary);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + escapeHtml(r.feature || '') + '">' +
          escapeHtml(_mlFieldText(r.feature, { unit: false }).slice(0, 18)) + '</span>' +
        '<span style="font-family:var(--font-mono);font-weight:700;color:var(--accent);margin:0 4px">' + escapeHtml(r.recommended_value) + '</span>' +
        '<span style="font-family:var(--font-mono);color:' + devColor + ';font-size:calc(10px * var(--font-scale))">' + devSign + escapeHtml(r.deviation_from_baseline) + '</span>' +
      '</div>';
    }).join('') : '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('无可调参数') + '</div>';

    html += '<div style="background:var(--bg-card);border:1px solid ' + cfg.border + ';border-radius:10px;overflow:hidden;display:flex;flex-direction:column">' +
      // 卡片标题
      '<div style="padding:10px 14px;background:color-mix(in srgb, black 15%, transparent);border-bottom:1px solid ' + cfg.border + '">' +
        '<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">' +
          cfg.icon +
          '<span style="font-weight:700;font-size:calc(13px * var(--font-scale));color:' + cfg.color + '">' + escapeHtml(cfg.label) + '</span>' +
          '<span style="flex:1"></span>' +
          convergeBadge + ' ' + refineBadge +
        '</div>' +
        '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(cfg.desc) + '</div>' +
      '</div>' +
      // 三项指标
      '<div style="padding:10px 14px;display:flex;flex-direction:column;gap:7px">' +
        // 收益评分
        '<div>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px">' +
            '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('预期收益') + '</span>' +
            '<span style="font-size:calc(13px * var(--font-scale));font-weight:700;color:var(--success,#00E676)">' + gainPct + '%</span>' +
          '</div>' +
          '<div style="height:5px;background:var(--bg-tertiary);border-radius:3px;overflow:hidden">' +
            '<div style="width:' + gainPct + '%;height:100%;background:var(--success,#00E676);border-radius:3px"></div>' +
          '</div>' +
        '</div>' +
        // 风险色条
        '<div>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px">' +
            '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('执行风险') + '</span>' +
            '<span style="font-size:calc(13px * var(--font-scale));font-weight:700;color:' + (riskPct < 30 ? 'var(--color-legacy-00e676)' : riskPct < 60 ? 'var(--color-legacy-ffd600)' : 'var(--color-legacy-d50000)') + '">' + riskPct + '%</span>' +
          '</div>' +
          '<div style="height:5px;background:var(--bg-tertiary);border-radius:3px;overflow:hidden">' +
            '<div style="width:' + riskPct + '%;height:100%;background:' + (riskPct < 30 ? 'var(--color-legacy-00e676)' : riskPct < 60 ? 'var(--color-legacy-ffd600)' : 'var(--color-legacy-d50000)') + ';border-radius:3px"></div>' +
          '</div>' +
        '</div>' +
        // 执行难度星级
        '<div style="display:flex;justify-content:space-between;align-items:center">' +
          '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('执行难度') + '</span>' +
          '<span style="font-family:var(--font-mono);font-size:calc(13px * var(--font-scale));color:' + starsColor + ';letter-spacing:1px">' + starsHtml + '</span>' +
        '</div>' +
        // V4.0 经济寻优：预期经济价值（边际估算，CNY）
        (typeof sol.econ_value_at_optimum === 'number'
          ? '<div style="display:flex;justify-content:space-between;align-items:center">' +
              '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + window.t('预期经济价值') + '</span>' +
              '<span style="font-family:var(--font-mono);font-size:calc(13px * var(--font-scale));font-weight:700;color:' + (sol.econ_value_at_optimum >= 0 ? 'var(--success,#00E676)' : 'var(--danger,#D50000)') + '">' + fmtNum(sol.econ_value_at_optimum, { decimals: 2 }) + ' CNY</span>' +
            '</div>'
          : '') +
        _riskReturnHtml(sol.risk_return) +
      '</div>' +
      // 推荐参数列表
      '<div style="padding:6px 14px 10px;border-top:1px solid var(--border);flex:1">' +
        '<div style="font-size:calc(11px * var(--font-scale));font-weight:600;color:var(--text-secondary);margin-bottom:4px">' + t('推荐参数调整') + '</div>' +
        recsHtml +
      '</div>' +
    '</div>';
  });

  html += '</div>';
  html += _riskReturnFrontierHtml(solutions);
  return html;
}

// ── 单方案辅助渲染函数 ────────────────────────────────────────────────────────
function _buildSingleRecommendationsTable(featureRecs) {
  var html = '<div class="section-title" style="margin-bottom:8px;display:inline-flex;align-items:center;gap:6px">' + icon('list') + t('推荐参数调整') + '</div>' +
    '<table class="data-table" style="margin-bottom:12px"><thead><tr>' +
    '<th>' + t('参数名称') + '</th><th>' + t('推荐值') + '</th><th>' + t('当前基线') + '</th><th>' + t('变化量') + '</th><th>' + t('允许范围') + '</th>' +
    '</tr></thead><tbody>';
  featureRecs.filter(function(r) { return !r.is_fixed; }).forEach(function(r) {
    var devColor = Math.abs(r.deviation_from_baseline) > 0.5 ? 'var(--warning)' : 'var(--success)';
    var devSign = r.deviation_from_baseline > 0 ? '+' : '';
    html += '<tr>' +
      '<td style="font-size:calc(12px * var(--font-scale))">' + _mlFieldLabel(r.feature) + '</td>' +
      '<td style="font-family:var(--font-mono);font-weight:700;color:var(--accent)">' + escapeHtml(r.recommended_value) + '</td>' +
      '<td style="font-family:var(--font-mono);color:var(--text-muted)">' + escapeHtml(r.baseline) + '</td>' +
      '<td style="font-family:var(--font-mono);color:' + devColor + '">' + devSign + escapeHtml(r.deviation_from_baseline) + '</td>' +
      '<td style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">[' + escapeHtml(r.bound_min) + ', ' + escapeHtml(r.bound_max) + ']</td>' +
    '</tr>';
  });
  return html + '</tbody></table>';
}

function _buildPredictAtOptimumTable(predictedAtOptimum, targetRequested, intervalAtOptimum) {
  var html = '<div class="section-title" style="margin-bottom:8px;display:inline-flex;align-items:center;gap:6px">' + icon('target') + t('最优点预测质量') + '</div>' +
    // #34：解释本表含义
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:8px;line-height:1.6;display:flex;align-items:flex-start;gap:6px">' +
      icon('bulb') + '<span>' + t('按反算出的最优参数，模型预测各目标指标能达到的水平；偏差=预测值−目标值（越接近 0 越好）；q10–q90 为中心 80% 分位预测区间。') + '</span></div>' +
    '<table class="data-table" style="margin-bottom:12px"><thead><tr>' +
    '<th>' + t('指标') + '</th><th>' + t('目标值') + '</th><th title="' + t('模型在最优参数下对该指标的估计值') + '">' + t('预测值') + '</th><th title="' + t('预测值 − 目标值，越接近 0 表示越能达成目标') + '">' + t('偏差') + '</th><th title="' + t('q10 下界 ~ q90 上界，为中心 80% 分位预测区间') + '">' + t('80% 分位预测区间') + '</th>' +
    '</tr></thead><tbody>';
  Object.entries(predictedAtOptimum).forEach(function(entry) {
    var field = entry[0]; var pred = entry[1];
    var target = (targetRequested || {})[field];
    var diff = target !== undefined ? (pred - target).toFixed(4) : '-';
    var diffColor = Math.abs(pred - (target || pred)) < 0.01 ? 'var(--success)' : 'var(--warning)';
    var interval = (intervalAtOptimum || {})[field];
    var intervalStr = interval ? ('[' + (interval.q10 !== null ? interval.q10 : '-') + ', ' + (interval.q90 !== null ? interval.q90 : '-') + ']') : '-';
    html += '<tr>' +
      '<td>' + _mlFieldLabel(field) + '</td>' +
      '<td style="font-family:var(--font-mono)">' + (target !== undefined ? target : '-') + '</td>' +
      '<td style="font-family:var(--font-mono);font-weight:600;color:var(--accent)">' + pred + '</td>' +
      '<td style="font-family:var(--font-mono);color:' + diffColor + '">' + diff + '</td>' +
      '<td style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + intervalStr + '</td>' +
    '</tr>';
  });
  return html + '</tbody></table>';
}

// ── P3-T3: 可信度看板辅助函数 ─────────────────────────────────────────────────

/**
 * 构建 OOD 状态灯（CSS 脉冲 LED + 标签）
 * @param {string} oodStatus 'in_dist' | 'near_boundary' | 'out_of_dist'
 */
function _buildOodLed(oodStatus) {
  // 兼容两种写法：live ML 返回缩写（in_dist/out_of_dist），种子/存储预测用全名（in_distribution/out_of_distribution）。
  var cfg = {
    'in_dist':             { color: 'var(--color-legacy-00e676)', label: '训练范围内',   anim: '' },
    'in_distribution':     { color: 'var(--color-legacy-00e676)', label: '训练范围内',   anim: '' },
    'near_boundary':       { color: 'var(--color-legacy-ffd600)', label: '接近训练边界', anim: 'animation:oodPulse 1.2s ease-in-out infinite;' },
    'out_of_dist':         { color: 'var(--color-legacy-d50000)', label: '超出训练范围', anim: 'animation:oodPulse 0.8s ease-in-out infinite;' },
    'out_of_distribution': { color: 'var(--color-legacy-d50000)', label: '超出训练范围', anim: 'animation:oodPulse 0.8s ease-in-out infinite;' },
  };
  var _raw = cfg[oodStatus] || { color: 'var(--text-muted)', label: oodStatus || t('未知'), anim: '' };
  var c = { color: _raw.color, label: t(_raw.label), anim: _raw.anim };
  return '<span style="display:inline-flex;align-items:center;gap:7px;font-size:calc(12px * var(--font-scale));font-weight:600">' +
    '<span style="display:inline-block;width:11px;height:11px;border-radius:50%;background:' + c.color + ';' +
      'box-shadow:0 0 8px ' + c.color + ',0 0 3px ' + c.color + ';flex-shrink:0;' + c.anim + '"></span>' +
    '<span style="color:' + c.color + '">' + escapeHtml(c.label) + '</span>' +
  '</span>';
}

/**
 * G1：构建 MSPC（多变量统计过程控制）展示块。
 * T²（霍特林）= 主成分子空间内的偏离；SPE（Q 统计量）= 模型残差子空间内的偏离。
 * 超限时展示各变量贡献条形图（指认是哪些变量驱动了多变量异常）。
 */
function _buildMspcSection(m) {
  if (!m) return '';
  var exceeded = !!m.exceeded;
  var border = exceeded ? 'var(--danger)' : 'var(--success)';
  var title = exceeded
    ? icon('alert',{color:'var(--danger)'}) + ' ' + t('多变量统计监控（MSPC）：本任务数据多变量异常')
    : icon('check',{color:'var(--success)'}) + ' ' + t('多变量统计监控（MSPC）：处于历史多变量分布内');
  function statLine(label, val, lim, exc) {
    var limStr = (lim === null || lim === undefined) ? t('（无限值）') : Number(lim).toFixed(2);
    var valColor = exc ? 'var(--danger)' : 'var(--text-primary)';
    return '<span style="margin-right:18px">' + label + '：' +
      '<b style="color:' + valColor + '">' + Number(val).toFixed(2) + '</b>' +
      ' <span style="color:var(--text-muted)">/ ' + t('限') + ' ' + limStr + (exc ? ' ' + icon('alert',{size:10,color:'var(--warning)'}) : '') + '</span></span>';
  }
  var html = '<div style="padding:10px 14px;background:var(--bg-tertiary);border-left:3px solid ' + border + ';border-radius:4px;margin-bottom:12px;font-size:calc(12px * var(--font-scale))">' +
    '<strong style="color:' + border + ';display:inline-flex;align-items:center;gap:6px">' + title + '</strong>' +
    (m.n_components ? '<span style="color:var(--text-muted);margin-left:8px">' + t('{k} 主成分', { k: m.n_components }) + '</span>' : '') +
    '<div style="margin-top:6px">' +
      statLine('T²', m.t2, m.t2_limit, m.t2_exceeded) +
      statLine('SPE', m.spe, m.spe_limit, m.spe_exceeded) +
    '</div>';
  // 超限贡献图（前 8 变量条形）
  if (exceeded && m.contributions && m.contributions.length) {
    var maxAbs = m.contributions.reduce(function(mx, c) { return Math.max(mx, Math.abs(c.contribution || 0)); }, 1e-9);
    html += '<div style="margin-top:8px">' +
      '<div style="color:var(--text-secondary);margin-bottom:4px">' + t('主要驱动变量（贡献度）：') + '</div>' +
      m.contributions.map(function(c) {
        var w = Math.round(Math.abs(c.contribution || 0) / maxAbs * 100);
        return '<div style="display:flex;align-items:center;gap:8px;margin-bottom:3px">' +
          '<span style="min-width:120px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + escapeHtml(c.feature) + '">' + escapeHtml(_mlFieldText(c.feature, { unit: false })) + '</span>' +
          '<span style="flex:1;height:10px;background:var(--bg-secondary);border-radius:5px;overflow:hidden">' +
            '<span style="display:block;height:100%;width:' + w + '%;background:var(--danger)"></span>' +
          '</span>' +
          '<span class="mono" style="min-width:54px;text-align:right;font-size:calc(11px * var(--font-scale))">' + Number(c.contribution).toFixed(3) + '</span>' +
        '</div>';
      }).join('') +
    '</div>';
  }
  html += '</div>';
  return html;
}

/**
 * 构建可信度指标色条（0-1，辅助排序指标，不是预测为真的概率）
 * @param {number} score
 */
function _buildConfidenceBar(score) {
  if (score === null || score === undefined || isNaN(score)) return '<span style="color:var(--text-muted)">—</span>';
  var pct = Math.round(score * 100);
  var color = score >= 0.7 ? 'var(--color-legacy-00e676)' : (score >= 0.4 ? 'var(--color-legacy-ffd600)' : 'var(--color-legacy-d50000)');
  return '<div style="display:inline-flex;align-items:center;gap:8px;min-width:140px">' +
    '<div style="flex:1;height:6px;background:var(--bg-tertiary);border-radius:3px;overflow:hidden">' +
      '<div style="width:' + pct + '%;height:100%;background:' + color + ';border-radius:3px;transition:width 0.4s"></div>' +
    '</div>' +
    '<span style="font-family:var(--font-mono);font-size:calc(12px * var(--font-scale));font-weight:700;color:' + color + ';min-width:30px">' + pct + '%</span>' +
  '</div>';
}

/**
 * G4: 构建通用不确定性进度条（偶然/认知不确定性）
 * @param {number} score 0-1 之间的不确定性分数
 * @param {string} color 进度条颜色
 */
function _buildUncertaintyBar(score, color) {
  if (score === null || score === undefined || isNaN(score)) return '<span style="color:var(--text-muted)">—</span>';
  var pct = Math.round(score * 100);
  return '<div style="display:inline-flex;align-items:center;gap:8px;min-width:140px">' +
    '<div style="flex:1;height:6px;background:var(--bg-tertiary);border-radius:3px;overflow:hidden">' +
      '<div style="width:' + pct + '%;height:100%;background:' + color + ';border-radius:3px;transition:width 0.4s"></div>' +
    '</div>' +
    '<span style="font-family:var(--font-mono);font-size:calc(12px * var(--font-scale));font-weight:700;color:' + color + ';min-width:30px">' + pct + '%</span>' +
  '</div>';
}

function _mlCalibrationPct(value) {
  var num = parseFloat(value);
  if (!Number.isFinite(num)) return null;
  if (num >= 0 && num <= 1) num *= 100;
  return num >= 0 && num <= 100 ? Math.round(num * 10) / 10 : null;
}

function _mlTrustFactPct(value) {
  var num = parseFloat(value);
  if (!Number.isFinite(num)) return '—';
  if (num >= 0 && num <= 1) num *= 100;
  return Math.round(num * 10) / 10 + '%';
}

async function _mlTrustScoreFactReportHtml() {
  if (!window.api.ml.getTrustScoreCalibrationReport) return '';
  var report;
  try { report = await window.api.ml.getTrustScoreCalibrationReport(); }
  catch (e) {
    return '<div class="gw-card" style="padding:10px;margin-top:10px;border-left:3px solid var(--warning)"><b>' + escapeHtml(t('执行反馈分箱事实报告')) + '</b><div class="text-xs text-gray-500" style="margin-top:4px">' + escapeHtml(t('报告暂不可读取，不影响当前预测。')) + '</div></div>';
  }
  if (!report || report.available !== true) {
    return '<div class="gw-card" style="padding:10px;margin-top:10px;border-left:3px solid var(--warning)"><div style="font-weight:700">' + escapeHtml(t('执行反馈分箱事实报告')) + '</div><div class="text-xs text-gray-500" style="margin-top:4px">' + escapeHtml(t('TrustScore 是可信度指标，不是事件概率；当前缺少可关联的已保存评分与执行反馈，无法形成分箱事实。')) + '</div><div class="text-xs text-gray-500" style="margin-top:3px">' + escapeHtml((report && report.reason) || t('数据不足')) + '</div></div>';
  }
  var bins = Array.isArray(report.bins) ? report.bins : [];
  var rows = bins.map(function(bin) {
    return '<tr><td class="mono">' + escapeHtml(bin.label || '—') + '</td><td class="mono-num">' + escapeHtml(String(bin.sample_count || 0)) + '</td><td class="mono-num">' + escapeHtml(bin.mean_trust_score == null ? '—' : String(bin.mean_trust_score)) + '</td><td class="mono-num">' + escapeHtml(_mlTrustFactPct(bin.strict_interval_hit_rate)) + '<span class="text-xs text-gray-500"> / n=' + escapeHtml(String(bin.outcome_n || 0)) + '</span></td><td class="mono-num">' + escapeHtml(_mlTrustFactPct(bin.adoption_rate)) + '<span class="text-xs text-gray-500"> / n=' + escapeHtml(String(bin.adoption_n || 0)) + '</span></td></tr>';
  }).join('');
  var adequacy = report.adequate_sample_size ? t('样本量达到建议阈值') : t('样本量未达到建议阈值，结果仅作事实观察');
  return '<div class="gw-card" style="padding:10px;margin-top:10px;border-left:3px solid var(--accent)"><div style="font-weight:700">' + escapeHtml(t('执行反馈分箱事实报告')) + '</div><div class="text-xs text-gray-500" style="margin:4px 0 8px">' + escapeHtml(t('TrustScore 是可信度指标，不是概率校准。严格区间命中和专家采纳仅汇总已闭环任务的事实。')) + '</div><div class="table-wrap"><table class="data-table"><thead><tr><th>' + escapeHtml(t('评分分箱')) + '</th><th class="col-num">' + escapeHtml(t('样本')) + '</th><th class="col-num">' + escapeHtml(t('平均 TrustScore')) + '</th><th class="col-num">' + escapeHtml(t('严格区间命中')) + '</th><th class="col-num">' + escapeHtml(t('专家采纳率')) + '</th></tr></thead><tbody>' + rows + '</tbody></table></div><div class="text-xs text-gray-500" style="margin-top:6px">' + escapeHtml(adequacy) + ' · ' + escapeHtml(t('已评分任务 {n}，具备实测结果 {outcomeN}，具备专家决策 {adoptionN}', { n: report.scored_task_count || 0, outcomeN: report.outcome_task_count || 0, adoptionN: report.adoption_task_count || 0 })) + '</div></div>';
}

/**
 * V6.6 R53：分层评分（最近 3 / 6 / 12 个月的 MAE / R²）。
 *
 * 与上方"模型指标"表是同一批折外预测，区别只在取哪些行；窗口是累计的（互相包含），
 * 只作描述性对比，**不承载覆盖率保证**——这句必须写在界面上，不能让读者自己推断。
 * @param {object} metrics 训练状态里的 metrics（{target: {...}}）
 */
function _mlWindowedMetricsSection(metrics) {
  var names = { RECENT_3M: t('最近 3 个月'), RECENT_6M: t('最近 6 个月'), RECENT_12M: t('最近 12 个月'), ALL: t('全部历史样本') };
  var rows = [];
  Object.entries(metrics || {}).forEach(function(entry) {
    var target = entry[0];
    var payload = entry[1] && entry[1].windowed_metrics;
    if (!payload || !Array.isArray(payload.windows)) return;
    payload.windows.forEach(function(w) {
      if (!w || !w.window) return;
      rows.push({
        target: target,
        windowLabel: names[w.window] || w.window,
        n: parseInt(String(w.n == null ? 0 : w.n), 10) || 0,
        mae: w.mae,
        r2: w.r2,
        available: w.status === 'available'
      });
    });
  });
  if (!rows.length) return '';
  return '<div class="section-title" style="margin:10px 0 4px">' + escapeHtml(t('分时间窗评分（按样本新旧切开）')) + '</div>'
    + '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-bottom:8px">'
    + escapeHtml(t('与上表同一批折外预测，只是按样本采集时间分段各算一次；同样不按新旧加权。时间窗互相包含，仅供对比，不构成区间覆盖保证；采集时间未知的样本不计入任何近期窗。'))
    + '</div>'
    + gwDataTable({
      columns: [
        { key: 'target', label: t('目标'), render: function(r) { return _mlFieldLabel(r.target); } },
        { key: 'windowLabel', label: t('时间窗'), render: function(r) { return escapeHtml(r.windowLabel); } },
        { key: 'n', label: t('样本'), mono: true },
        { key: 'mae', label: 'MAE', mono: true, render: function(r) { return r.available ? fmtNum(r.mae, { decimals: 4 }) : escapeHtml(t('样本不足')); } },
        { key: 'r2', label: 'R²', mono: true, render: function(r) { return r.available ? fmtNum(r.r2, { decimals: 4 }) : escapeHtml(t('样本不足')); } }
      ],
      rows: rows,
      opts: { minWidth: 520 }
    });
}

/**
 * V6.6 R53：把「最近这段时间覆盖得怎么样」用人话说出来。
 *
 * 三条纪律（对应 CLAUDE.md 规则 14 的 UX 公约）：
 *  · **人语**——窗口代号 `W0_3M` 之类不上界面，说成「最近 3 个月」；
 *  · **禁裸 JSON**——只取需要的字段拼中文句子，绝不把报告对象 stringify 甩给用户；
 *  · **不许编**——样本不足的窗如实说"样本不足，用的是全局边际"，不冒充近期保证。
 * @param {object} report interval_calibration.time_windows（可能不存在）
 */
function _mlTimeWindowCoverageRows(report) {
  if (!report || typeof report !== 'object' || !report.windows || typeof report.windows !== 'object') return '';
  var names = {
    W0_3M: t('最近 3 个月'),
    W3_6M: t('3–6 个月前'),
    W6_12M: t('6–12 个月前'),
    W12M_PLUS: t('12 个月以前'),
    AGE_UNKNOWN: t('采集时间未知')
  };
  var order = ['W0_3M', 'W3_6M', 'W6_12M', 'W12M_PLUS', 'AGE_UNKNOWN'];
  var parts = order.filter(function(key) { return report.windows[key]; }).map(function(key) {
    var entry = report.windows[key] || {};
    var available = entry.status === 'available';
    var empirical = _mlCalibrationPct(entry.empirical_coverage);
    var calibrationN = parseInt(String(entry.calibration_n == null ? 0 : entry.calibration_n), 10) || 0;
    var evaluationN = parseInt(String(entry.evaluation_n == null ? 0 : entry.evaluation_n), 10) || 0;
    var text = available
      ? t('{window}：实测覆盖 {empirical}%（本窗独立校准 n={calibrationN}，评估 n={evaluationN}）', { window: names[key] || key, empirical: empirical == null ? '—' : empirical, calibrationN: calibrationN, evaluationN: evaluationN })
      : t('{window}：本窗校准样本不足（n={calibrationN}），未声明本窗覆盖保证，改用全局边际', { window: names[key] || key, calibrationN: calibrationN });
    return '<div style="padding:3px 0"><span class="gw-tag ' + (available ? 'tag-success' : 'tag-warning') + '" style="white-space:normal;line-height:1.5">' + escapeHtml(text) + '</span></div>';
  });
  if (!parts.length) return '';
  return '<div style="margin-top:6px"><div style="font-weight:600">' + escapeHtml(t('分时间窗覆盖率')) + '</div>'
    + '<div class="text-xs text-gray-500" style="margin:2px 0 4px">' + escapeHtml(t('每个时间窗各自用本窗校准样本单独计算，窗口互不重叠；这里只是分层查看，不改变预测时实际使用的区间。')) + '</div>'
    + parts.join('') + '</div>';
}

function _mlIntervalCalibrationSummary(predictions) {
  var rows = (predictions || []).filter(function(p) { return p && p.interval_calibration && typeof p.interval_calibration === 'object'; }).map(function(p) {
    var cal = p.interval_calibration || {};
    var available = cal.status === 'available' && cal.calibrated !== false;
    var nominal = _mlCalibrationPct(cal.nominal_coverage);
    var empirical = _mlCalibrationPct(cal.empirical_coverage);
    var calibrationN = parseInt(String(cal.calibration_n == null ? 0 : cal.calibration_n), 10) || 0;
    var evaluationN = parseInt(String(cal.evaluation_n == null ? 0 : cal.evaluation_n), 10) || 0;
    var label = p.field_code ? _mlFieldLabel(p.field_code, { unit: false }) : escapeHtml(p.field_name || t('未命名目标'));
    var evidence = available
      ? t('名义 {nominal}% · 实测 {empirical}% · 校准 n={calibrationN} / 评估 n={evaluationN}', { nominal: nominal == null ? '—' : nominal, empirical: empirical == null ? '—' : empirical, calibrationN: calibrationN, evaluationN: evaluationN })
      : t('不可用（校准 n={calibrationN} / 评估 n={evaluationN}）；样本不足时不生成覆盖率结论。', { calibrationN: calibrationN, evaluationN: evaluationN });
    return '<div style="display:grid;grid-template-columns:minmax(120px,1fr) minmax(260px,2fr);gap:10px;padding:7px 0;border-top:1px solid var(--border);align-items:center"><span>' + label + '</span><span class="gw-tag ' + (available ? 'tag-success' : 'tag-warning') + '" style="white-space:normal;line-height:1.5">' + escapeHtml(evidence) + '</span></div>'
      + _mlTimeWindowCoverageRows(cal.time_windows);
  });
  if (!rows.length) return '';
  return '<div class="gw-card" style="padding:10px;margin:0 0 10px;border-left:3px solid var(--accent)"><div style="font-weight:700;margin-bottom:4px">' + escapeHtml(t('保形区间校准证据')) + '</div><div class="text-xs text-gray-500" style="margin-bottom:5px">' + escapeHtml(t('实测覆盖率来自与校准集合隔离的评估样本；不可用不表示覆盖率为零，而是证据不足。')) + '</div>'
    // R53：`metric_weighted=false` 的含义写成人话，不让用户从字段名去猜。
    + '<div class="text-xs text-gray-500" style="margin-bottom:5px">' + escapeHtml(t('这里的覆盖率不按样本新旧加权，描述的是历史全部样本混在一起的表现；想看最近这批制程，请读下面按时间窗分层的数字。')) + '</div>'
    + rows.join('') + '</div>';
}

/**
 * 将后端不同时期的区间字段归一为可展示的语义。
 * q10/q90 固定表示第 10/90 分位，因此覆盖率为 80%；其他上下界在未给出
 * method/coverage 时只称“预测区间”，不伪称为 90% 区间。
 */
function _mlIntervalMeta(result, kind) {
  result = result || {};
  var method = result.interval_method || result.intervalMethod || result.conf_method || result.confMethod || '';
  var calibration = result.interval_calibration && typeof result.interval_calibration === 'object' ? result.interval_calibration : {};
  var coverageRaw = result.nominal_coverage;
  if (coverageRaw === undefined || coverageRaw === null) coverageRaw = result.nominalCoverage;
  if (coverageRaw === undefined || coverageRaw === null) coverageRaw = result.coverage;
  if (coverageRaw === undefined || coverageRaw === null) coverageRaw = calibration.nominal_coverage;
  var coverage = parseFloat(coverageRaw);
  if (!isNaN(coverage) && coverage > 0 && coverage <= 1) coverage *= 100;
  if (isNaN(coverage) || coverage <= 0 || coverage > 100) coverage = null;
  if (kind === 'quantile') return { label: t('80% 分位预测区间'), coverage: 80, method: 'quantile_10_90' };
  if (method === 'isolated_oof') return { label: t('保形预测区间（校准/评估隔离）'), coverage: coverage || 90, method: method };
  if (method === 'cv_oof') return { label: t('保形预测区间（交叉验证袋外校准）'), coverage: coverage || 90, method: method };
  if (method === 'in_sample') return { label: t('保形预测区间（样本内回退）'), coverage: coverage || 90, method: method };
  if (method) return { label: t('预测区间') + ' (' + escapeHtml(method) + ')', coverage: coverage, method: method };
  return { label: t('预测区间'), coverage: coverage, method: '' };
}

function _mlIntervalLabel(result, kind) {
  var meta = _mlIntervalMeta(result, kind);
  return meta.coverage ? meta.label + ' · ' + meta.coverage + '%' : meta.label;
}

/**
 * 构建 q10-q90 分位预测区间可视化条（HTML 进度条，带预测值标记）
 * @param {number} predicted 点预测值
 * @param {number|null} q10
 * @param {number|null} q90
 */
function _buildIntervalBar(predicted, q10, q90) {
  if (q10 === null || q10 === undefined || q90 === null || q90 === undefined) return '';
  var lo = parseFloat(q10), hi = parseFloat(q90), mid = parseFloat(predicted);
  if (isNaN(lo) || isNaN(hi) || lo >= hi) return '';
  var margin = (hi - lo) * 0.15;
  var domainMin = lo - margin, domainMax = hi + margin;
  var domainRange = domainMax - domainMin;
  var bandLeft = ((lo - domainMin) / domainRange * 100).toFixed(1);
  var bandWidth = ((hi - lo) / domainRange * 100).toFixed(1);
  var markerLeft = ((mid - domainMin) / domainRange * 100);
  markerLeft = Math.max(1, Math.min(99, markerLeft)).toFixed(1);
  return '<div style="position:relative;height:6px;background:var(--border);border-radius:3px;width:110px;margin:3px 0">' +
    '<div style="position:absolute;left:' + bandLeft + '%;width:' + bandWidth + '%;height:100%;background:var(--accent);opacity:0.3;border-radius:2px"></div>' +
    '<div style="position:absolute;left:' + markerLeft + '%;top:-2px;width:2px;height:10px;background:var(--accent);border-radius:1px;transform:translateX(-50%)"></div>' +
  '</div>';
}

/**
 * ADV-1: 构建 5 维 TrustScore 蜘蛛图 + 维度明细卡片（纯 SVG 内联）
 * @param {number} trustScore    — 5 维几何平均综合评分 [0,1]
 * @param {object} breakdown     — {d1_ood, d2_interval, d3_shap, d4_training_domain, d5_sample_support}
 */
function _buildTrustScoreSection(trustScore, breakdown) {
  var W = 190, H = 170, cx = 95, cy = 85, R = 58;
  var dims = [
    { key: 'd1_ood',      label: t('训练范围适配') },
    { key: 'd2_interval', label: t('区间精度') },
    { key: 'd3_shap',     label: t('影响集中度') },
    // 兼容已保存的旧预测；新预测仅写入准确命名的字段。
    { key: 'd4_training_domain', legacyKey: 'd4_physics', label: t('训练域一致性') },
    { key: 'd5_sample_support', legacyKey: 'd5_feedback', label: t('样本支持度') },
  ];
  var n = dims.length;
  var angles = dims.map(function(_, i) { return (Math.PI * 2 * i / n) - Math.PI / 2; });

  function toXY(angle, radius) {
    return { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) };
  }

  // 背景等高线（0.25 / 0.5 / 0.75 / 1.0）
  var bgLines = [0.25, 0.5, 0.75, 1.0].map(function(lv) {
    var pts = angles.map(function(a) { var p = toXY(a, R * lv); return p.x + ',' + p.y; }).join(' ');
    return '<polygon points="' + pts + '" fill="none" stroke="color-mix(in srgb, var(--color-legacy-94a3b8) 20%, transparent)" stroke-width="0.6"/>';
  }).join('');

  // 坐标轴射线
  var axLines = angles.map(function(a) {
    var p = toXY(a, R);
    return '<line x1="' + cx + '" y1="' + cy + '" x2="' + p.x + '" y2="' + p.y + '" stroke="color-mix(in srgb, var(--color-legacy-94a3b8) 25%, transparent)" stroke-width="0.8"/>';
  }).join('');

  // 轴标签
  var labels = dims.map(function(d, i) {
    var a = angles[i];
    var p = toXY(a, R + 15);
    var anchor = Math.abs(p.x - cx) < 6 ? 'middle' : (p.x > cx ? 'start' : 'end');
    return '<text x="' + p.x.toFixed(1) + '" y="' + (p.y + 3.5).toFixed(1) + '" text-anchor="' + anchor + '" font-size="8.5" fill="var(--text-secondary,#94A3B8)">' + escapeHtml(d.label) + '</text>';
  }).join('');

  // 数据多边形
  var vals = dims.map(function(d) {
    var raw = breakdown[d.key] !== undefined ? breakdown[d.key] : breakdown[d.legacyKey];
    return Math.max(0, Math.min(1, parseFloat(raw || 0)));
  });
  var valPts = vals.map(function(v, i) { var p = toXY(angles[i], R * Math.max(0.04, v)); return p.x + ',' + p.y; }).join(' ');
  var fillPolygon = '<polygon points="' + valPts + '" fill="color-mix(in srgb, var(--success) 18%, transparent)" stroke="var(--color-legacy-10b981)" stroke-width="1.8" stroke-linejoin="round"/>';

  // 数据点
  var dots = vals.map(function(v, i) {
    var p = toXY(angles[i], R * Math.max(0.04, v));
    return '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="3.2" fill="var(--color-legacy-10b981)"/>';
  }).join('');

  // 中心综合分
  var ts = parseFloat(trustScore) || 0;
  var tsPct = Math.round(ts * 100);
  var tsColor = ts >= 0.7 ? 'var(--color-legacy-10b981)' : (ts >= 0.4 ? 'var(--color-legacy-f59e0b)' : 'var(--color-legacy-e11d48)');
  var centerLabel = '<text x="' + cx + '" y="' + (cy - 3) + '" text-anchor="middle" font-size="15" font-weight="700" fill="' + tsColor + '">' + tsPct + '</text>' +
    '<text x="' + cx + '" y="' + (cy + 10) + '" text-anchor="middle" font-size="7.5" fill="var(--text-muted,#64748B)">TrustScore</text>';

  var svg = '<svg width="' + W + '" height="' + H + '" xmlns="http://www.w3.org/2000/svg" style="overflow:visible">' +
    bgLines + axLines + fillPolygon + dots + labels + centerLabel +
  '</svg>';

  // 右侧维度列表
  var dimRows = dims.map(function(d, i) {
    var v = vals[i];
    var pct = Math.round(v * 100);
    var barColor = v >= 0.7 ? 'var(--color-legacy-10b981)' : (v >= 0.4 ? 'var(--color-legacy-f59e0b)' : 'var(--color-legacy-e11d48)');
    return '<div style="display:flex;align-items:center;gap:8px;margin-bottom:5px">' +
      // #四.1②：标签列加宽到 84px（"训练范围适配"6 字在 54px 会折行压到进度条上）
      '<div style="flex:0 0 84px;font-size:calc(10px * var(--font-scale));color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="' + escapeHtml(d.label) + '">' + escapeHtml(d.label) + '</div>' +
      '<div style="flex:1;height:5px;background:var(--border);border-radius:3px;position:relative">' +
        '<div style="position:absolute;left:0;top:0;height:100%;width:' + (pct) + '%;background:' + barColor + ';border-radius:3px"></div>' +
      '</div>' +
      '<div style="width:28px;text-align:right;font-size:calc(10px * var(--font-scale));font-family:var(--font-mono);color:var(--text-muted)">' + pct + '%</div>' +
    '</div>';
  }).join('');

  return '<div style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;padding:10px 12px;margin-bottom:12px">' +
    '<div style="font-size:calc(11px * var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:8px">' + t('5 维可信度评分') + '</div>' +
    '<div style="display:flex;gap:16px;align-items:center">' +
      '<div style="flex-shrink:0">' + svg + '</div>' +
      '<div style="flex:1;min-width:0">' + dimRows + '</div>' +
    '</div>' +
  '</div>';
}

/**
 * 构建 Top-3 SHAP 贡献横向柱图（纯 SVG 内联，无需 chart 库）
 * @param {Array<{feature:string, contribution:number}>} topFeatures
 */
function _buildShapBarSvg(topFeatures) {
  if (!topFeatures || !topFeatures.length) return '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('无数据') + '</span>';
  var top3 = topFeatures.slice(0, 3);
  var maxAbs = top3.reduce(function(m, f) { return Math.max(m, Math.abs(parseFloat(f.contribution) || 0)); }, 0);
  if (maxAbs === 0) return '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('贡献值为 0') + '</span>';
  var W = 200, rowH = 22, labelW = 90, barArea = W - labelW - 8;
  var svgH = top3.length * rowH + 4;
  var rows = top3.map(function(f, i) {
    var contrib = parseFloat(f.contribution) || 0;
    var barW = Math.round(Math.abs(contrib) / maxAbs * barArea);
    var color = contrib >= 0 ? 'var(--color-legacy-d50000)' : 'var(--color-legacy-00e676)';
    // #33：特征代号映射为中文名（SVG <text> 用纯文本），完整名放 <title> 悬浮
    var fullName = _mlFieldText(f.feature, { unit: false });
    var label = fullName.slice(0, 8);
    var y = i * rowH + 2;
    return '<text x="' + (labelW - 4) + '" y="' + (y + 14) + '" font-size="10" fill="var(--text-secondary)" text-anchor="end"><title>' +
        escapeHtml(fullName) + '</title>' +
        escapeHtml(label) + '</text>' +
      '<rect x="' + labelW + '" y="' + (y + 5) + '" width="' + barW + '" height="12" fill="' + color + '" rx="2" opacity="0.85"/>' +
      '<text x="' + (labelW + barW + 3) + '" y="' + (y + 14) + '" font-size="9" fill="' + color + '" font-family="var(--font-mono)">' +
        (contrib >= 0 ? '+' : '') + contrib.toFixed(3) + '</text>';
  });
  return '<svg width="' + W + '" height="' + svgH + '" style="display:block;overflow:visible">' + rows.join('') + '</svg>';
}

// ── 预测结果查询 ──────────────────────────────────────────────────────────────
// 预测查询结果：把堆叠区块包成带标题色条的子面板，建立视觉层次（避免一长条平铺）
function _mlResultPanel(title, bodyHtml, opts) {
  opts = opts || {};
  if (!bodyHtml) return '';
  var sub = opts.subtitle
    ? '<div class="card-subtitle" style="margin-bottom:8px">' + escapeHtml(opts.subtitle) + '</div>'
    : '';
  return gwPanel({
    title: title,
    icon: opts.icon,
    body: sub + bodyHtml,
    cls: 'ml-result-panel'
  });
}

window.queryMLResult = async function() {
  var taskIdEl = document.getElementById('mlTaskId');
  if (!taskIdEl) return;
  var taskId = parseInt(taskIdEl.value, 10);
  if (!taskId) { showToast(t('请先选择任务'), 'error'); return; }
  var resultEl = document.getElementById('mlResult');
  // 关键修复：初始空态用 .ui-empty（居中收窄），但查询结果是左对齐的全宽面板，
  // 必须摘掉 .ui-empty，否则 align-items:center 会把每个面板挤成居中窄条（预测查询「UI 乱套」根因）。
  if (resultEl) {
    resultEl.className = '';
    resultEl.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + t('正在查询 ML 预测...') + '</p></div>';
  }
  try {
    // G2：并行加载预测结果与 EWMA 偏差状态
    var [prediction, biasStateRes] = await Promise.all([
      window.api.ml.getPrediction(taskId),
      window.api.ml.getBiasState().catch(function() { return null; }),
    ]);
    var _g2BiasMap = {};
    var _g2Guards = [];
    if (biasStateRes && biasStateRes.ok) {
      (biasStateRes.entries || []).forEach(function(e) { _g2BiasMap[e.field_code] = e; });
      _g2Guards = (biasStateRes.guards || []).filter(function(g) { return g.triggered; });
    }
    if (!prediction) {
      // #21：说明"为何无预测"——预测在「提交分析」外发链路中由 ML 服务即时产出并落库，
      //   从未分析过、或分析时 ML 服务离线、或任务无可外发数值目标字段的任务，都不会有预测结果。
      if (resultEl) resultEl.innerHTML = '<div class="ui-empty"><div class="ui-empty-icon">' + icon('activity') + '</div>' +
        '<div class="ui-empty-title">' + t('该任务暂无 ML 预测结果') + '</div>' +
        '<div class="ui-empty-desc" style="line-height:1.8;text-align:left;max-width:480px;margin:0 auto">' +
          '<div style="margin-bottom:6px">' + t('预测在任务「提交分析」时由 ML 服务即时生成，通常因以下原因为空：') + '</div>' +
          '<ol style="margin:0 0 8px;padding-left:20px">' +
            '<li>' + t('该任务尚未提交过分析') + '</li>' +
            '<li>' + t('提交分析时 ML 服务离线') + '</li>' +
            '<li>' + t('任务没有勾选「外发」的数值目标字段') + '</li>' +
          '</ol>' +
          '<div style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('确认 ML 服务在线后，到决策中心对该任务重新提交分析。') + '</div>' +
        '</div></div>';
      return;
    }
    var predData = JSON.parse(prediction.prediction_json || '{}');
    var shapData = prediction.shap_json ? JSON.parse(prediction.shap_json) : null;
    var anomalyData = prediction.anomaly_flags_json ? JSON.parse(prediction.anomaly_flags_json) : null;
    var sourceLabel = predData.source === 'xgboost'
      ? '<span class="tag tag-done">' + t('XGBoost 模型') + '</span>'
      : '<span class="tag tag-awaiting">' + t('公式推算') + '</span>';

    // ══ 面板 1：预测概览（来源/版本/时间/OOD/可信度/不确定性 + TrustScore）══
    // #21②：紧凑横排元信息行 + 等宽数字列，去除 auto-fill 造成的宽度不均
    var overviewBody =
      // #四.1①：元信息行用 grid 均分铺满整行（auto-fit 自适应 3/4 列），不再左挤一团
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px">' +
        '<div class="detail-item"><div class="label">' + t('预测来源') + '</div><div class="value">' + sourceLabel + '</div></div>' +
        '<div class="detail-item"><div class="label">' + t('模型版本') + '</div><div class="value mono">' + escapeHtml(prediction.model_version || 'N/A') + '</div></div>' +
        '<div class="detail-item"><div class="label">' + t('计算时间') + '</div><div class="value">' + formatDate(prediction.computed_at) + '</div></div>' +
        (predData.ood_status ? '<div class="detail-item"><div class="label">' + t('训练范围状态') + '</div><div class="value">' + _buildOodLed(predData.ood_status) + '</div></div>' : '') +
      '</div>' +
      (predData.confidence_score !== undefined || predData.aleatoric_uncertainty !== undefined || predData.epistemic_uncertainty !== undefined
        ? '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px">' +
          (predData.confidence_score !== undefined ? '<div class="detail-item"><div class="label">' + t('综合可信度指标') + '</div><div class="value">' + _buildConfidenceBar(predData.confidence_score) + '</div></div>' : '') +
          (predData.aleatoric_uncertainty !== undefined && predData.aleatoric_uncertainty !== null
            ? '<div class="detail-item"><div class="label">' + t('偶然不确定性') + ' <small style="color:var(--text-secondary)">' + t('数据噪声') + '</small></div><div class="value">' + _buildUncertaintyBar(predData.aleatoric_uncertainty, 'var(--color-legacy-64b5f6)') + '</div></div>' : '') +
          (predData.epistemic_uncertainty !== undefined && predData.epistemic_uncertainty !== null
            ? '<div class="detail-item"><div class="label">' + t('认知不确定性') + ' <small style="color:var(--text-secondary)">' + t('模型知识缺口') + '</small></div><div class="value">' + _buildUncertaintyBar(predData.epistemic_uncertainty, 'var(--color-legacy-ffd600)') + '</div></div>' : '') +
        '</div>'
        : '');
    // ADV-1: 5 维 TrustScore 蜘蛛图并入概览面板
    if (predData.trust_score !== undefined && predData.trust_score !== null) {
      overviewBody += _buildTrustScoreSection(predData.trust_score, predData.trust_score_breakdown || {});
    }
    overviewBody += await _mlTrustScoreFactReportHtml();
    var html = _mlResultPanel(t('预测概览'), overviewBody, { icon: 'activity', accent: 'var(--primary)' });

    // ══ 面板 2：预警与监控（漂移 / MSPC / EWMA 偏差 / OOD 退化，按需出现）══
    var alertsBody = '';
    // 单点标准化新颖度警告（非 PSI；PSI 需要两个样本窗口）
    var novelty = predData.standardized_novelty_info;
    // 历史已保存预测只读兼容：转换后仍按“新颖度”展示，避免沿用错误 PSI 术语。
    if (!novelty && predData.psi_info) {
      novelty = {
        overall_novelty: predData.psi_info.overall_drift,
        high_novelty_features: predData.psi_info.high_drift_features,
        max_standardized_distance: predData.psi_info.max_z_score
      };
    }
    if (novelty && novelty.overall_novelty) {
      var driftColor = novelty.overall_novelty === 'high' ? 'var(--danger)' : (novelty.overall_novelty === 'medium' ? 'var(--warning)' : 'var(--success)');
      var _driftMap = { high: icon('alert',{size:12,color:'var(--warning)'}) + ' ' + t('高漂移'), medium: '△ ' + t('中漂移'), low: icon('check',{size:12,color:'var(--success)'}) + ' ' + t('稳定') };
      var driftLabel = _driftMap[novelty.overall_novelty] || novelty.overall_novelty;
      alertsBody += '<div style="padding:8px 12px;background:var(--bg-tertiary);border-left:3px solid ' + driftColor + ';border-radius:4px;margin-bottom:10px;font-size:calc(12px * var(--font-scale))">' +
        '<strong style="color:' + driftColor + '">' + t('标准化新颖度: ') + driftLabel + '</strong>';
      if (novelty.high_novelty_features && novelty.high_novelty_features.length) {
        alertsBody += '  <span style="color:var(--text-secondary)">' + t('高新颖度字段: ') + novelty.high_novelty_features.map(function(fc) { return _mlFieldText(fc, { unit: false }); }).map(escapeHtml).join(', ') + '</span>';
      }
      alertsBody += '</div>';
    }
    // G1 MSPC：T²/SPE 多变量监控 + 贡献图（线性可解释口径）
    if (predData.mspc) {
      alertsBody += _buildMspcSection(predData.mspc);
    }
    // G2 守卫横幅：|bias| > 0.5σ 时提示重训
    if (_g2Guards.length > 0) {
      alertsBody += '<div style="background:color-mix(in srgb, var(--warning) 12%, transparent);border:1px solid var(--warning);border-radius:6px;padding:10px 14px;margin-bottom:10px;font-size:calc(12px * var(--font-scale))">' +
        '<strong style="display:inline-flex;align-items:center;gap:6px">' + icon('alert',{color:'var(--warning)'}) + t('EWMA 偏差持续偏大，建议重训') + '</strong>' +
        '<div style="margin-top:4px;color:var(--text-secondary)">' +
        _g2Guards.map(function(g) {
          var sign = g.bias_value > 0 ? '+' : '';
          return fieldLabel(g.field_code, { unit: false }) + '：bias=' + sign + g.bias_value.toFixed(4) +
            '，>0.5σ (' + (g.sigma).toFixed(4) + ')，n=' + g.n_samples;
        }).join('；') +
        '</div></div>';
    }
    // P6-5：OOD 越界灰箱退化横幅
    if (predData.baseline_dominant) {
      alertsBody += '<div style="background:color-mix(in srgb, var(--warning) 12%, transparent);border:1px solid var(--warning,#f59e0b);border-radius:6px;padding:10px 14px;margin-bottom:10px;font-size:calc(12px * var(--font-scale))">' +
        '<strong style="color:var(--warning,#f59e0b);display:inline-flex;align-items:center;gap:6px">' + icon('alert',{color:'var(--warning)'}) + t('当前工况超出训练范围：预测以物理基线为主，数据补充量不可信') + '</strong>' +
        '<div style="margin-top:3px;color:var(--text-secondary);font-size:calc(11px * var(--font-scale))">' + t('当前工况点超出模型经验范围，机器学习补充量不可靠，预测以物理基线为兜底，请谨慎参考。') + '</div>' +
      '</div>';
    }
    if (alertsBody) html += _mlResultPanel(t('预警与监控'), alertsBody, { icon: 'alert', accent: 'var(--warning)' });

    // ══ 面板 3：预测结果（含预测区间）══
    if (predData.predictions && predData.predictions.length > 0) {
      var predBody =
        // #34：结果区简短说明，降低专业门槛
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:8px;line-height:1.6">' +
          icon('bulb',{size:13}) + ' ' + t('预测值为模型对该指标的最可能估计；q10–q90 为中心 80% 分位预测区间；保形区间会标注校准方法与名义覆盖率；偏差校正后=结合近期实绩对系统性偏差做的修正。') +
        '</div>' +
        _mlIntervalCalibrationSummary(predData.predictions) +
        '<table class="data-table"><thead><tr>' +
        '<th>' + t('字段') + '</th><th>' + t('当前值') + '</th><th title="' + t('模型对该指标的最可能估计值') + '">' + t('预测值') + '</th>' +
        '<th title="' + t('结合近期实绩对预测的系统性偏差做的修正') + '">' + t('偏差校正后') + '</th>' +
        '<th title="' + t('q10 下界 ~ q90 上界，为中心 80% 分位预测区间') + '">' + t('80% 分位预测区间') + '</th><th title="' + t('保形区间会显示校准方法与名义覆盖率；样本内回退不等同于覆盖保证') + '">' + t('保形预测区间') + '</th><th>' + t('单位') + '</th>' +
        '</tr></thead><tbody>';
      predData.predictions.slice(0, 20).forEach(function(p) {
        var confInterval = (p.conf_lo !== null && p.conf_lo !== undefined && p.conf_hi !== null && p.conf_hi !== undefined)
          ? ('<div style="font-family:var(--font-mono);font-size:calc(10px * var(--font-scale));color:var(--text-muted)">[' + escapeHtml(p.conf_lo) + ', ' + escapeHtml(p.conf_hi) + ']</div>' +
            '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + _mlIntervalLabel(p, 'conformal') + '</div>') : '—';
        var intervalCell = '';
        if (p.q10 !== null && p.q10 !== undefined && p.q90 !== null && p.q90 !== undefined) {
          intervalCell = '<div style="font-family:var(--font-mono);font-size:calc(10px * var(--font-scale));color:var(--text-muted)">[' +
            escapeHtml(p.q10) + ', ' + escapeHtml(p.q90) + ']</div>' +
            '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + _mlIntervalLabel(p, 'quantile') + '</div>' +
            _buildIntervalBar(p.predicted_value, p.q10, p.q90);
        } else {
          intervalCell = '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">—</span>';
        }
        // G2 偏差校正列
        var biasEntry = _g2BiasMap[p.field_code];
        var correctedCell;
        if (biasEntry && biasEntry.n_samples >= 1 && p.predicted_value !== undefined && p.predicted_value !== null) {
          var corrected = Math.round((p.predicted_value + biasEntry.bias_value) * 1e6) / 1e6;
          var sign = biasEntry.bias_value >= 0 ? '+' : '';
          correctedCell = '<span style="font-family:var(--font-mono);font-weight:600;color:var(--success)">' + corrected + '</span>' +
            '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">bias=' + sign + biasEntry.bias_value.toFixed(4) + ', n=' + escapeHtml(biasEntry.n_samples) + '</div>';
        } else {
          correctedCell = '<span style="color:var(--text-muted)">—</span>';
        }
        // P6-5：灰箱分解子行（基线 + 残差修正）
        var baselineSub = (p.baseline_value !== null && p.baseline_value !== undefined)
          ? '<div style="font-size:calc(10px * var(--font-scale));color:var(--primary,#3B82F6)" title="' + t('物理基线 + ML 残差修正 = 预测值') + '">= ' + t('基线') + ' ' + escapeHtml(p.baseline_value) + ' ' + (p.residual_correction >= 0 ? '+' : '−') + ' ' + t('残差') + ' ' + Math.abs(p.residual_correction) + '</div>'
          : '';
        predBody += '<tr>' +
          // #33：优先用字段字典中文名展示（field_code 放 title 悬浮）
          '<td>' + (p.field_code ? _mlFieldLabel(p.field_code, { unit: false }) : escapeHtml(p.field_name || '')) + '</td>' +
          '<td style="font-family:var(--font-mono)">' + (p.current_value !== undefined && p.current_value !== null ? p.current_value : '—') + '</td>' +
          '<td style="font-family:var(--font-mono);font-weight:700;color:var(--accent)">' + (p.predicted_value !== undefined ? p.predicted_value : '—') + baselineSub + '</td>' +
          '<td>' + correctedCell + '</td>' +
          '<td>' + intervalCell + '</td>' +
          '<td style="font-size:calc(11px * var(--font-scale));font-family:var(--font-mono);color:var(--text-muted)">' + confInterval + '</td>' +
          '<td>' + escapeHtml(p.unit || '') + '</td>' +
        '</tr>';
      });
      predBody += '</tbody></table>';
      html += _mlResultPanel(t('预测结果（含预测区间）'), predBody, { icon: 'bulb', accent: 'var(--accent)', subtitle: predData.predictions.length + ' ' + t('条') });
    }

    // ══ 面板 4：影响度分析（SHAP Top-3 各目标柱图）══
    if (shapData && shapData.length > 0) {
      var shapBody = '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:10px;line-height:1.6">' +
        // #34：解释含义
        icon('bulb') + ' ' + t('各因素影响度：下图每个目标列出影响最大的前 3 个因素：') +
        t('红色 = 正向影响（把预测值推高），绿色 = 负向影响（把预测值拉低），条形越长影响越大。') + '</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:14px">';
      // 每个预测目标显示一个 SVG 柱图（#33：目标名也用中文），flex 自适应换行对齐
      shapData.slice(0, 5).forEach(function(s) {
        if (!s.top_features || !s.top_features.length) return;
        shapBody += '<div style="flex:1 1 220px;background:var(--bg-tertiary);border:1px solid var(--border);border-radius:6px;padding:10px 12px">' +
          '<div style="font-size:calc(11px * var(--font-scale));font-weight:600;color:var(--text-secondary);margin-bottom:6px">' +
          (s.field_code ? _mlFieldLabel(s.field_code, { unit: false }) : escapeHtml(s.field_name || '')) + '</div>' +
          _buildShapBarSvg(s.top_features) +
        '</div>';
      });
      shapBody += '</div>';
      html += _mlResultPanel(t('影响最大的 3 项因素（各因素影响度）'), shapBody, { icon: 'activity', accent: 'var(--accent)' });
    }

    // ══ 面板 5：异常检测 ══
    if (anomalyData && anomalyData.length > 0) {
      var anomBody = '<table class="data-table"><thead><tr><th>' + t('字段') + '</th><th>' + t('实际值') + '</th><th>' + t('偏离率') + '</th><th>' + t('严重性') + '</th></tr></thead><tbody>';
      anomalyData.forEach(function(a) {
        anomBody += '<tr style="' + (a.severity === 'high' ? 'background:color-mix(in srgb, var(--color-legacy-d50000) 8%, transparent)' : '') + '">' +
          '<td>' + (a.field_code ? _mlFieldLabel(a.field_code, { unit: false }) : escapeHtml(a.field_name || '')) + '</td>' +
          '<td style="font-family:var(--font-mono)">' + a.actual_value + '</td>' +
          '<td style="font-family:var(--font-mono);color:' + (a.deviation_ratio > 0.25 ? 'var(--danger)' : 'var(--warning)') + '">' + (a.deviation_ratio * 100).toFixed(1) + '%</td>' +
          '<td><span class="tag ' + (a.severity === 'high' ? 'tag-failed' : 'tag-awaiting') + '">' + escapeHtml(window.HumanLabels.enumLabel('severity', a.severity)) + '</span></td>' +
        '</tr>';
      });
      anomBody += '</tbody></table>';
      html += _mlResultPanel(t('异常检测'), anomBody, { icon: 'alert', accent: 'var(--danger)', subtitle: anomalyData.length + ' ' + t('个') });
    }

    if (resultEl) {
      resultEl.innerHTML = html;
      // K4：只补充训练期已固化的历史 OOF 图证据，不能据此替代当前输入的 OOD 门。
      window.api.ml.modelCardEvidence(_mlCurrentProcessCode || undefined).then(function(response) {
        var evidence = response && response.ok ? response.data : response;
        if (!evidence || !evidence.available || !evidence.targets || !document.getElementById('mlResult')) return;
        var first = Object.keys(evidence.targets).map(function(key) { return evidence.targets[key]; }).find(function(row) { return row && row.available && row.williams; });
        if (!first) return;
        var panel = document.createElement('div');
        panel.innerHTML = _mlResultPanel(t('模型适用域证据（Williams 图）'), _mlWilliamsSvg(first.williams.points, first.williams.leverage_threshold, first.williams.standardized_residual_threshold) + '<div style="margin-top:6px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('图点来自训练期独立评估折，不含样本 ID 或原始特征；用于解释模型历史适用域，不代表当前单次输入已通过 OOD 门。')) + '</div>', { icon: 'activity', accent: 'var(--accent)' });
        resultEl.appendChild(panel);
      }).catch(function() { /* ML 离线或旧模型缺工件不影响预测结果 */ });
    }
  } catch (e) {
    if (resultEl) resultEl.innerHTML = '<div class="empty-state" style="color:var(--danger)"><p>' + t('查询失败: ') + escapeHtml(e.message || '') + '</p></div>';
  }
};

// ── 从任务操作按钮进入其他页面 ─────────────────────────────────────────────────
window.openTaskDataEditor = function(taskId) {
  currentEditTaskId = taskId;
  switchPage('page-task-data-editor');
};

window.openContextView = function(taskId, originPage) {
  window._contextViewOrigin = originPage === 'page-feedback-center' ? 'page-feedback-center' : 'page-task-center';
  switchPage('page-context-view');
  setTimeout(function() {
    var inp = document.getElementById('ctxTaskId');
    if (inp) { inp.value = taskId; loadContextView(); }
  }, 50);
};


// ── ADV-5：特征谱系 Tab ──────────────────────────────────────────────────────
function _buildLineageTabHtml() {
  return gwPanel({
    title: t('特征谱系'),
    actions: '<button class="btn btn-outline btn-sm" ' + gwAction('ml.loadFeatureLineage') + '>' + t('刷新') + '</button>',
    body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('追踪每个输入/标签特征的来源、变换方式和模型版本覆盖，支持模型解释性审计') + '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:16px;padding:8px 12px;background:var(--bg-secondary);border-radius:var(--radius-sm)">' +
        icon('bulb',{size:13}) + ' ' + t('特征谱系记录在每次点击「应用配置」（设置 Schema）时自动更新。') +
        t('移除的特征将被标记为"已废弃"，历史模型不受影响。') +
      '</div>' +
      '<div id="mlLineageContent">' +
        '<div class="loading" style="padding:24px"><div class="spinner"></div><p>' + t('加载中…') + '</p></div>' +
      '</div>'
  });
}

window.mlLoadFeatureLineage = async function() {
  var contentEl = document.getElementById('mlLineageContent');
  if (!contentEl) return;
  contentEl.innerHTML = '<div class="loading" style="padding:24px"><div class="spinner"></div><p>' + t('加载中…') + '</p></div>';
  try {
    var records = await window.api.ml.getFeatureLineage();
    if (!records || records.length === 0) {
      contentEl.innerHTML = gwEmpty({ icon: 'activity', title: t('暂无特征谱系记录'), desc: t('在「服务状态 → 指标角色配置」中应用 Schema 后，谱系将自动创建') });
      return;
    }

    // 统计
    var activeCount = records.filter(function(r) { return !r.deprecated_at; }).length;
    var deprecatedCount = records.length - activeCount;

    var summaryHtml =
      '<div style="display:flex;gap:24px;margin-bottom:20px;padding:10px 14px;background:var(--bg-secondary);border-radius:var(--radius-sm);font-size:calc(12px * var(--font-scale))">' +
        '<div><span style="color:var(--text-muted)">' + t('总特征数：') + '</span><strong>' + records.length + '</strong></div>' +
        '<div><span style="color:var(--text-muted)">' + t('活跃：') + '</span><strong style="color:var(--success)">' + activeCount + '</strong></div>' +
        '<div><span style="color:var(--text-muted)">' + t('已废弃：') + '</span><strong style="color:var(--text-muted)">' + deprecatedCount + '</strong></div>' +
      '</div>';

    // 竖向时间线 SVG + 特征卡片
    // 竖线 x=18；每条记录高度 64px；节点圆 r=7
    var ITEM_H = 72;
    var AXIS_X = 18;
    var svgH = records.length * ITEM_H + 16;
    var svgW = 36; // 仅轴线部分

    var svgAxisHtml = '<svg width="' + svgW + '" height="' + svgH + '" xmlns="http://www.w3.org/2000/svg" style="flex-shrink:0;margin-top:8px">' +
      // 竖主轴线
      '<line x1="' + AXIS_X + '" y1="0" x2="' + AXIS_X + '" y2="' + svgH + '" stroke="var(--border)" stroke-width="2"/>';

    var cardsHtml = '';
    records.forEach(function(r, i) {
      var isActive = !r.deprecated_at;
      var dotColor = isActive ? 'var(--success)' : 'var(--text-muted)';
      var dotY = i * ITEM_H + ITEM_H / 2;

      // SVG 节点圆 + 横连线
      svgAxisHtml +=
        '<circle cx="' + AXIS_X + '" cy="' + dotY + '" r="7" fill="' + dotColor + '" stroke="var(--bg-primary)" stroke-width="2"/>' +
        '<line x1="' + (AXIS_X + 7) + '" y1="' + dotY + '" x2="' + svgW + '" y2="' + dotY + '" stroke="' + dotColor + '" stroke-width="1.5" stroke-dasharray="2,2"/>';

      // 来源标签颜色
      var _srcTableLabels = {
        schema_feature: t('输入特征'),
        schema_label:   t('预测标签'),
        task_process_metric_values: t('任务工艺实测值'),
        historian_samples:          t('历史稳态样本'),
        field_dictionary:           t('字段字典'),
        cp_graph_node_metrics:      t('图谱节点测点'),
      };
      var srcColor = r.source_table === 'schema_feature'
        ? 'var(--accent)'
        : (r.source_table === 'schema_label' ? 'var(--primary)' : 'var(--warning)');
      var srcLabel = _srcTableLabels[r.source_table] || escapeHtml(r.source_table);

      // 版本范围文本
      var versionText = '';
      if (r.model_version_range) {
        try {
          var vr = typeof r.model_version_range === 'string' ? JSON.parse(r.model_version_range) : r.model_version_range;
          versionText = t('版本覆盖: ') + (vr.from || '?') + ' → ' + (vr.to || t('当前'));
        } catch (_) { versionText = r.model_version_range; }
      }

      cardsHtml +=
        '<div style="height:' + ITEM_H + 'px;display:flex;align-items:center">' +
          '<div style="flex:1;padding:8px 12px;background:var(--bg-tertiary);border-radius:var(--radius-sm);' +
            'border-left:3px solid ' + (isActive ? 'var(--success)' : 'var(--border)') + ';' +
            (isActive ? '' : 'opacity:0.55;') + '">' +
            '<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">' +
              '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + _mlFieldLabel(r.feature_code, { unit: false }) + '</span>' +
              '<code style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(r.feature_code) + '</code>' +
              '<span style="font-size:calc(10px * var(--font-scale));padding:1px 6px;border-radius:10px;background:' + srcColor + ';color:var(--color-legacy-fff)">' + srcLabel + '</span>' +
              (isActive ? '' : '<span style="font-size:calc(10px * var(--font-scale));padding:1px 6px;border-radius:10px;background:var(--bg-secondary);color:var(--text-muted)">' + t('已废弃') + '</span>') +
              '<span style="font-size:calc(10px * var(--font-scale));padding:1px 6px;border-radius:10px;background:var(--bg-secondary);color:var(--text-secondary)">' + escapeHtml(r.transformation || 'raw') + '</span>' +
            '</div>' +
            '<div style="display:flex;gap:16px;font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' +
              '<span>' + t('添加：') + (r.added_at ? r.added_at.substring(0, 16).replace('T', ' ') : '—') + '</span>' +
              (r.deprecated_at ? '<span>' + t('废弃：') + r.deprecated_at.substring(0, 16).replace('T', ' ') + '</span>' : '') +
              (versionText ? '<span>' + escapeHtml(versionText) + '</span>' : '') +
            '</div>' +
          '</div>' +
        '</div>';
    });

    svgAxisHtml += '</svg>';

    var timelineHtml =
      '<div style="display:flex;gap:0;align-items:stretch">' +
        svgAxisHtml +
        '<div style="flex:1;padding-left:12px">' + cardsHtml + '</div>' +
      '</div>';

    contentEl.innerHTML = summaryHtml + timelineHtml;
  } catch (e) {
    contentEl.innerHTML =
      '<div class="empty-state" style="padding:24px;color:var(--danger)"><p>' + t('加载失败: ') + escapeHtml(e.message || '') + '</p></div>';
  }
};

// UI-5: leave_ 生命周期钩子 — 离开 ML 监控页时清理轮询定时器
window['leave_page-ml-monitor'] = function() {
  if (mlTrainStatusTimer) { clearInterval(mlTrainStatusTimer); mlTrainStatusTimer = null; }
  _mlStopReversePoll();   // #24：离开页面停反算轮询（服务端任务继续，回来可重连）
};

// ── Phase 8 Stage 3 · B1：RAG 向量库状态 Tab ─────────────────────────────────
window.mlLoadRagStatus = async function() {
  var el = document.getElementById('ragStatusPanel');
  if (!el) return;

  var status = null;
  var corpusStats = null;
  try {
    var r1 = await window.api.rag.status();
    status = (r1 && r1.data) ? r1.data : r1;
  } catch (e) { /* 向量服务离线 */ }
  try {
    var r2 = await window.api.corpus.getStats();
    corpusStats = (r2 && r2.data) ? r2.data : r2;
  } catch (e) { /* ignore */ }

  var html = '<div style="max-width:680px">' +
    '<div class="section-title" style="margin-bottom:12px">' + t('RAG 向量知识库') + '</div>';

  // 向量库状态卡
  html += '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;margin-bottom:20px">';
  if (status) {
    html +=
      '<div style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;padding:14px;text-align:center">' +
        '<div style="font-size:calc(24px * var(--font-scale));font-weight:800;color:var(--primary)">' + (status.rule_count || 0) + '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + t('已嵌入规则') + '</div>' +
      '</div>' +
      '<div style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;padding:14px;text-align:center">' +
        '<div style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + escapeHtml(status.embed_model || '—') + '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + t('向量模型') + '</div>' +
      '</div>' +
      '<div style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;padding:14px;text-align:center">' +
        '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:' + (status.backend === 'bge-m3' ? 'var(--success)' : 'var(--warning)') + '">' +
          (status.backend === 'bge-m3'
            ? escapeHtml(t('bge-m3（语义）'))
            : '<span title="' + escapeHtml(t('按词频/逆文档频率给关键词打分检索，非神经向量')) + '" style="cursor:help">' + escapeHtml(t('关键词匹配（TF-IDF）')) + '</span>') +
        '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + t('检索后端') + '</div>' +
      '</div>';
  } else {
    html += '<div style="grid-column:1/-1;padding:16px;text-align:center;color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + t('RAG 服务离线（ML 服务未启动或版本过旧）') + '</div>';
  }
  html += '</div>';

  // 语料库统计
  if (corpusStats) {
    html += '<div class="section-title" style="margin-bottom:8px">' + t('反哺语料库统计') + '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin-bottom:16px">' +
        [[t('总条目'), corpusStats.total, ''],
         [t('RAG 规则'), corpusStats.rag, ''],
         ['Few-Shot', corpusStats.fewshot, ''],
         [t('SFT 候选'), corpusStats.sft, t('已验证 {n}', {n: corpusStats.sft_validated})],
         [t('DPO 偏好'), corpusStats.dpo, t('已验证 {n}', {n: corpusStats.dpo_validated})]].map(function(c) {
          return '<div style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;padding:10px;text-align:center">' +
            '<div style="font-size:calc(18px * var(--font-scale));font-weight:700;color:var(--primary)">' + c[1] + '</div>' +
            '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + c[0] + '</div>' +
            (c[2] ? '<div style="font-size:calc(9px * var(--font-scale));color:var(--text-secondary);margin-top:1px">' + c[2] + '</div>' : '') +
          '</div>';
        }).join('') +
      '</div>';
  }

  // 操作按钮
  html += '<div style="display:flex;gap:10px;flex-wrap:wrap">' +
    '<button class="btn btn-outline btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.rebuildRagIndex') + '>' + icon('refresh',{size:13}) + t('重建向量索引') + '</button>' +
    '<button class="btn btn-outline btn-sm" ' + gwAction('ml.loadRagStatus') + '>' + t('刷新') + '</button>' +
  '</div>';

  html += '</div>';
  el.innerHTML = html;
};

window.mlRebuildRagIndex = async function() {
  showToast(t('正在重建 RAG 向量索引，请稍候…'), 'info');
  try {
    var r = await window.api.rag.rebuild();
    var data = (r && r.data) ? r.data : r;
    if (data && data.ok !== false) {
      showToast(t('索引重建完成：{n} 条规则已嵌入', {n: data.count || 0}), 'success');
      mlLoadRagStatus();
    } else {
      showToast(t('重建失败：') + gwApiErr(data, t('未知错误')), 'error');
    }
  } catch (e) { showToast(t('重建失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

// ── P6-11：预测-实绩看板 Tab ──────────────────────────────────────────────────

// 生成区间覆盖率仪表盘 SVG（宽120px）
function _coverageGaugeSvg(coverage) {
  if (coverage === null) return '<span style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">—</span>';
  var pct = Math.round(coverage * 100);
  // 颜色语义：<70%=红（过度自信），70-95%=绿（良好），>95%=黄（过于保守）
  var color = pct < 70 ? 'var(--danger)' : (pct > 95 ? 'var(--warning)' : 'var(--success)');
  var badge = '<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:10px;background:var(--bg-tertiary);border:1px solid ' + color + ';color:' + color + ';font-size:calc(12px * var(--font-scale));font-weight:600">' + pct + '%</span>';
  var label = pct < 70
    ? '<span style="font-size:calc(10px * var(--font-scale));color:var(--danger);margin-left:4px">' + t('区间过窄·过度自信') + '</span>'
    : (pct > 95 ? '<span style="font-size:calc(10px * var(--font-scale));color:var(--warning);margin-left:4px">' + t('区间过宽·信息量不足') + '</span>' : '');
  return badge + label;
}

// 渲染散点折线图（误差 vs 反馈时间）
function _perfScatterHtml(points) {
  if (!points || points.length === 0) return '';
  var W = 320, H = 80, PAD = 20;
  var times = points.map(function(p) { return new Date(p.feedback_time).getTime(); });
  var errs = points.map(function(p) { return p.absErr; });
  var tMin = Math.min.apply(null, times), tMax = Math.max.apply(null, times);
  var eMax = Math.max.apply(null, errs) || 1;
  var toX = function(t) { return tMax === tMin ? W / 2 : PAD + (t - tMin) / (tMax - tMin) * (W - PAD * 2); };
  var toY = function(e) { return H - PAD - (e / eMax) * (H - PAD * 2); };
  var pts = points.map(function(p) {
    return toX(new Date(p.feedback_time).getTime()) + ',' + toY(p.absErr);
  }).join(' ');
  var circles = points.map(function(p) {
    var cx = toX(new Date(p.feedback_time).getTime());
    var cy = toY(p.absErr);
    return '<circle cx="' + cx + '" cy="' + cy + '" r="3" fill="var(--primary)" opacity="0.7"/>';
  }).join('');
  return '<svg width="' + W + '" height="' + H + '" style="overflow:visible;display:block">' +
    '<polyline points="' + pts + '" fill="none" stroke="var(--primary)" stroke-width="1.5" opacity="0.5"/>' +
    circles +
    '<text x="' + PAD + '" y="' + (H - 4) + '" font-size="8" fill="var(--text-muted)">' + t('最早') + '</text>' +
    '<text x="' + (W - PAD) + '" y="' + (H - 4) + '" font-size="8" fill="var(--text-muted)" text-anchor="end">' + t('最近') + '</text>' +
  '</svg>';
}

// ─────────────────────────────────────────────────────────────────────────────
// P6-12 What-if 灵敏度面板
// ─────────────────────────────────────────────────────────────────────────────

var _wiState = {
  taskId: null,         // 当前任务 id
  sliders: [],          // [{fieldCode, fieldName, unit, lo, hi, cur, initialVal}]
  multiMode: false,     // true=多字段联动模式，false=单字段扫描
  activeSweepField: null,   // 单字段扫描时当前选中字段
  sweepDebounce: null,
  pointDebounce: null,
};

function _buildWhatIfTabHtml() {
  return (
    '<div style="display:flex;gap:16px;height:100%;min-height:0">' +

    // 左侧控制面板
    '<div style="width:360px;flex-shrink:0;display:flex;flex-direction:column;gap:12px;overflow-y:auto">' +
      gwPanel({
        title: t('基准任务'),
        body: '<select id="wiTaskSelect" class="gw-select" style="width:100%" ' + gwAction.on('change', 'ml.whatIfSelectTask') + '>' +
            '<option value="">' + t('— 选择任务 —') + '</option>' +
          '</select>'
      }) +
      '<div id="wiSliderPanel" style="flex:1;overflow-y:auto">' +
        '<div style="text-align:center;padding:32px 12px;color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('请先选择基准任务') + '</div>' +
      '</div>' +
      '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);padding:4px 0;border-top:1px solid var(--border);display:flex;align-items:center;gap:4px">' + icon('alert',{size:10,color:'var(--warning)'}) + t('模型推演，非工艺指令') + '</div>' +
    '</div>' +

    // 右侧结果面板
    '<div style="flex:1;min-width:0;overflow-y:auto" id="wiResultPanel">' +
      gwEmpty({ icon: 'trend-up', title: t('选择任务后，拖动左侧滑块即可查看响应曲线') }) +
    '</div>' +

    '</div>'
  );
}

async function mlWhatIfInit() {
  // 填充任务下拉
  try {
    var taskList = await window.api.task.list({ limit: 200 });
    var tasks = (taskList && taskList.tasks) ? taskList.tasks : (Array.isArray(taskList) ? taskList : []);
    var sel = document.getElementById('wiTaskSelect');
    if (!sel) return;
    var opts = '<option value="">' + t('— 选择任务 —') + '</option>';
    var taskTypeLabels = { target_achievement: '目标达成', current_optimization: '当前优化', raw_material_reverse: '原料反推', process_reverse: '工艺反推', review_diagnosis: '复盘诊断' };
    tasks.forEach(function(t) {
      var label = (t.task_code || '') + ' · ' + (window.t(taskTypeLabels[t.task_type] || t.task_type));
      opts += '<option value="' + t.id + '" title="' + escapeHtml(label) + '">' + escapeHtml(label) + '</option>';
    });
    sel.innerHTML = opts;
  } catch (e) {
    // 静默失败
  }
}

window.mlWhatIfSelectTask = async function(taskIdStr) {
  var taskId = parseInt(taskIdStr, 10);
  if (!taskId) {
    _wiState.taskId = null;
    _wiState.sliders = [];
    var sp = document.getElementById('wiSliderPanel');
    if (sp) sp.innerHTML = '<div style="text-align:center;padding:32px 12px;color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('请先选择基准任务') + '</div>';
    var rp = document.getElementById('wiResultPanel');
    if (rp) rp.innerHTML = '<div style="text-align:center;padding:60px 20px;color:var(--text-muted)"><div style="margin-bottom:12px">' + icon('trend-up',{size:32}) + '</div><div style="font-size:calc(12px * var(--font-scale))">' + t('选择任务后，拖动左侧滑块即可查看响应曲线') + '</div></div>';
    return;
  }
  _wiState.taskId = taskId;
  _wiState.activeSweepField = null;

  var sp = document.getElementById('wiSliderPanel');
  if (sp) sp.innerHTML = '<div class="loading"><div class="spinner"></div><p style="font-size:calc(11px * var(--font-scale))">' + t('加载可调因素字段…') + '</p></div>';

  try {
    // 读取已存的 SHAP 结果（取最近的预测）。
    // #20 修复：shap_json 的权威结构（ml/server.py:_compute_real_shap）是【数组】，每个元素对应一个
    //   预测目标：{ field_code, field_name, base_value, shap_value, top_features:[{feature, contribution}] }。
    //   旧代码错按 shapData.shap_values[].actual_value 解析（该结构从未产出）→ 永远取不到字段、滑块不出现。
    //   现改为跨所有目标聚合 top_features，按 |contribution| 之和排序取可调工艺字段 Top-8。
    var pred = await window.api.ml.getPrediction(taskId);
    var shapFields = [];
    if (pred && pred.shap_json) {
      var shapData;
      try { shapData = typeof pred.shap_json === 'string' ? JSON.parse(pred.shap_json) : pred.shap_json; } catch(e) { shapData = null; }
      if (Array.isArray(shapData)) {
        var derivedSuffix = /(__rate|__accel|__dev|__std|__cyc_max|__cyc_min|__cyc_mean|__cyc_rise_rate|__cyc_integral)$/;
        var impactByFeature = {};
        shapData.forEach(function(targetEntry) {
          var feats = (targetEntry && Array.isArray(targetEntry.top_features)) ? targetEntry.top_features : [];
          feats.forEach(function(f) {
            var code = f && f.feature;
            if (!code || derivedSuffix.test(code)) return;          // 排除时序导数等派生列（不可直接调）
            impactByFeature[code] = (impactByFeature[code] || 0) + Math.abs(Number(f.contribution) || 0);
          });
        });
        shapFields = Object.keys(impactByFeature)
          .sort(function(a, b) { return impactByFeature[b] - impactByFeature[a]; })
          .slice(0, 8)
          .map(function(code) { return { fieldCode: code, currentVal: 0, shapVal: impactByFeature[code] }; });
      }
    }
    if (shapFields.length === 0) {
      sp.innerHTML = '<div style="padding:16px;color:var(--text-muted);font-size:calc(11px * var(--font-scale));line-height:1.7">' +
        icon('search') + ' ' + t('该任务暂无各因素影响度数据，因此左侧没有可拖动的滑块。') + '<br>' +
        t('请先在「预测分析」Tab 对该任务运行一次 ML 预测（需 ML 服务在线）；预测产出各因素影响度后，可调工艺字段会在此显示为滑块。') +
        '</div>';
      return;
    }

    // 查 safe_range + field_name
    var dictRes = await window.api.dict.listFields();
    var db_rows = (dictRes && dictRes.data) ? dictRes.data : (Array.isArray(dictRes) ? dictRes : []);
    var fieldMeta = {};
    db_rows.forEach(function(f) { fieldMeta[f.field_code] = f; });
    // #20：shap_json 不含特征当前值，从任务详情取各字段实测值作为滑块初始位置（缺失回退区间中点）。
    var curByField = {};
    try {
      var detail = await window.api.task.getDetail(taskId);
      (detail && detail.process_metric_values ? detail.process_metric_values : []).forEach(function(m) {
        if (m && m.field_code != null) {
          var v = (m.actual_value != null) ? m.actual_value : m.current_value;
          if (typeof v === 'number' && isFinite(v)) curByField[m.field_code] = v;
        }
      });
    } catch (_e) { /* 取不到当前值不阻断，回退区间中点 */ }

    _wiState.sliders = shapFields.map(function(sf) {
      var meta = fieldMeta[sf.fieldCode] || {};
      var cur = (typeof curByField[sf.fieldCode] === 'number') ? curByField[sf.fieldCode] : null;
      var lo = typeof meta.safe_range_min === 'number' ? meta.safe_range_min : (cur != null ? cur * 0.8 : 0);
      var hi = typeof meta.safe_range_max === 'number' ? meta.safe_range_max : (cur != null ? cur * 1.2 + 1 : 1);
      if (hi <= lo) hi = lo + 1;
      if (cur == null) cur = (lo + hi) / 2;   // 无实测值 → 取区间中点，保证滑块落在有效范围内
      return {
        fieldCode: sf.fieldCode,
        fieldName: meta.field_name || sf.fieldCode,
        unit: meta.unit || '',
        lo: lo,
        hi: hi,
        cur: cur,
        initialVal: cur,
      };
    });

    _renderWiSliders();
    // 默认选中第一个字段做扫描
    if (_wiState.sliders.length > 0) {
      _wiState.activeSweepField = _wiState.sliders[0].fieldCode;
      _mlWhatIfTriggerSweep(_wiState.sliders[0].fieldCode);
    }
  } catch (e) {
    if (sp) sp.innerHTML = '<div style="padding:16px;color:var(--danger);font-size:calc(11px * var(--font-scale))">' + t('加载失败：') + escapeHtml((e && e.message) || '') + '</div>';
  }
};

function _renderWiSliders() {
  var sp = document.getElementById('wiSliderPanel');
  if (!sp) return;
  if (!_wiState.sliders.length) {
    sp.innerHTML = '<div style="padding:16px;color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + t('无可调字段') + '</div>';
    return;
  }

  var modeHtml =
    '<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--bg-secondary);border-radius:6px;margin-bottom:10px">' +
      '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);cursor:pointer">' +
        '<input type="checkbox" id="wiMultiMode" ' + gwAction.on('change', 'ml.whatIfToggleMode') + ' style="margin-right:4px">' +
        t('多字段联动模式') +
      '</label>' +
    '</div>';

  var slidersHtml = _wiState.sliders.map(function(s, idx) {
    var isActive = !_wiState.multiMode && s.fieldCode === _wiState.activeSweepField;
    var pct = (s.hi > s.lo) ? Math.round((s.cur - s.lo) / (s.hi - s.lo) * 100) : 50;
    return (
      '<div class="data-panel" style="padding:10px;margin-bottom:8px;cursor:pointer;border:1px solid ' + (isActive ? 'var(--primary)' : 'var(--border)') + '" ' +
        gwAction('ml.whatIfActivateField', s.fieldCode) + ' ' +
        'id="wiSlider_' + escapeHtml(s.fieldCode) + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">' +
          '<span style="font-size:calc(11px * var(--font-scale));font-weight:500;color:var(--text-primary)" title="' + escapeHtml(s.fieldCode) + '">' +
            escapeHtml(s.fieldName && s.fieldName !== s.fieldCode ? s.fieldName + ' (' + s.fieldCode + ')' : s.fieldCode) +
          '</span>' +
          '<span class="mono" style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + s.cur.toFixed(3) + (s.unit ? ' ' + escapeHtml(s.unit) : '') + '</span>' +
        '</div>' +
        '<input type="range" min="0" max="1000" value="' + pct * 10 + '" ' +
          'style="width:100%;accent-color:var(--primary)" ' +
          gwAction.on('input', 'ml.whatIfSliderInput', s.fieldCode) + ' ' +
          /* 无需再手动阻止冒泡：data-action 的 closest() 命中本元素后因事件类型不匹配('input'!=='click')而终止查找，
             天然阻断了外层滑块卡片 data-action=ml.whatIfActivateField 的 click 触发，等价于原有的 stopPropagation。 */
          'id="wiRange_' + escapeHtml(s.fieldCode) + '">' +
        '<div style="display:flex;justify-content:space-between;margin-top:2px">' +
          '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + s.lo.toFixed(2) + '</span>' +
          '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + s.hi.toFixed(2) + '</span>' +
        '</div>' +
      '</div>'
    );
  }).join('');

  sp.innerHTML = modeHtml + slidersHtml;
}

window.mlWhatIfToggleMode = function(isMulti) {
  _wiState.multiMode = isMulti;
  _renderWiSliders();
  if (isMulti) {
    _mlWhatIfTriggerPoint();
  } else if (_wiState.activeSweepField) {
    _mlWhatIfTriggerSweep(_wiState.activeSweepField);
  }
};

window.mlWhatIfActivateField = function(fieldCode) {
  if (_wiState.multiMode) return;
  _wiState.activeSweepField = fieldCode;
  _renderWiSliders();
  _mlWhatIfTriggerSweep(fieldCode);
};

window.mlWhatIfSliderInput = function(rangeEl, fieldCode) {
  var slider = _wiState.sliders.find(function(s) { return s.fieldCode === fieldCode; });
  if (!slider) return;
  // range input value is 0-1000, map to [lo, hi]
  var frac = parseInt(rangeEl.value, 10) / 1000;
  slider.cur = slider.lo + (slider.hi - slider.lo) * frac;

  // 更新显示值
  var card = document.getElementById('wiSlider_' + fieldCode);
  if (card) {
    var span = card.querySelector('span.mono');
    if (span) span.textContent = slider.cur.toFixed(3) + (slider.unit ? ' ' + slider.unit : '');
  }

  // 触发预测（debounce 300ms）
  if (_wiState.multiMode) {
    if (_wiState.pointDebounce) clearTimeout(_wiState.pointDebounce);
    _wiState.pointDebounce = setTimeout(function() { _mlWhatIfTriggerPoint(); }, 300);
  } else {
    _wiState.activeSweepField = fieldCode;
    _renderWiSliders();
    if (_wiState.sweepDebounce) clearTimeout(_wiState.sweepDebounce);
    _wiState.sweepDebounce = setTimeout(function() { _mlWhatIfTriggerSweep(fieldCode); }, 300);
  }
};

async function _mlWhatIfTriggerSweep(fieldCode) {
  if (!_wiState.taskId) return;
  var rp = document.getElementById('wiResultPanel');
  if (!rp) return;
  rp.innerHTML = '<div class="loading"><div class="spinner"></div><p style="font-size:calc(11px * var(--font-scale))">' + t('计算响应曲线…') + '</p></div>';

  try {
    var r = await window.api.ml.whatIfSweep(_wiState.taskId, fieldCode);
    if (!r || !r.ok) {
      rp.innerHTML = '<div style="padding:20px;color:var(--danger);font-size:calc(12px * var(--font-scale))">' + t('扫描失败：') + escapeHtml((r && r.error) || t('未知错误')) + '</div>';
      return;
    }
    rp.innerHTML = _buildSweepResultHtml(r);
  } catch(e) {
    rp.innerHTML = '<div style="padding:20px;color:var(--danger)">' + t('扫描失败：') + escapeHtml((e && e.message) || '') + '</div>';
  }
}

async function _mlWhatIfTriggerPoint() {
  if (!_wiState.taskId) return;
  var rp = document.getElementById('wiResultPanel');
  if (!rp) return;
  var overrides = {};
  _wiState.sliders.forEach(function(s) { overrides[s.fieldCode] = s.cur; });

  rp.innerHTML = '<div class="loading"><div class="spinner"></div><p style="font-size:calc(11px * var(--font-scale))">' + t('计算联动预测…') + '</p></div>';
  try {
    var r = await window.api.ml.whatIfPoint(_wiState.taskId, overrides);
    if (!r || !r.ok) {
      rp.innerHTML = '<div style="padding:20px;color:var(--danger)">' + t('预测失败：') + escapeHtml((r && r.error) || '') + '</div>';
      return;
    }
    rp.innerHTML = _buildPointResultHtml(r, _wiState.sliders);
  } catch(e) {
    rp.innerHTML = '<div style="padding:20px;color:var(--danger)">' + t('预测失败：') + escapeHtml((e && e.message) || '') + '</div>';
  }
}

function _buildSweepResultHtml(r) {
  // r = {sweepField, fieldName, unit, range:[lo,hi], results:[{value, predictions:{target:{pred,q10,q90,is_ood}}}]}
  var targets = r.results.length > 0 ? Object.keys(r.results[0].predictions) : [];
  if (targets.length === 0) {
    return '<div style="padding:32px;text-align:center;color:var(--text-muted)">' + t('无预测目标，请先训练模型') + '</div>';
  }

  var header =
    '<div style="margin-bottom:12px;padding-bottom:8px;border-bottom:1px solid var(--border)">' +
      '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + t('响应曲线') + '</span>' +
      '<span style="margin-left:8px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('调节字段: ') + escapeHtml(r.fieldName) + (r.unit ? ' (' + escapeHtml(r.unit) + ')' : '') + t(' · 范围: [') + r.range[0].toFixed(2) + ', ' + r.range[1].toFixed(2) + ']</span>' +
    '</div>';

  var legend =
    '<div style="display:flex;align-items:center;gap:16px;margin-bottom:10px;font-size:calc(10px * var(--font-scale));color:var(--text-secondary)">' +
      '<span style="display:flex;align-items:center;gap:4px"><svg width="24" height="10"><line x1="0" y1="5" x2="24" y2="5" stroke="var(--primary)" stroke-width="2"/></svg>' + t('预测值') + '</span>' +
      '<span style="display:flex;align-items:center;gap:4px"><svg width="24" height="10"><rect x="0" y="1" width="24" height="8" fill="var(--primary)" opacity="0.12"/></svg>' + t('q10–q90（中心 80% 分位预测区间）') + '</span>' +
      '<span style="display:flex;align-items:center;gap:4px"><svg width="24" height="10"><line x1="0" y1="5" x2="24" y2="5" stroke="var(--text-muted)" stroke-width="2" stroke-dasharray="4,3"/></svg>' + t('超出模型经验范围') + '</span>' +
    '</div>';

  var charts = targets.map(function(target) {
    return _buildSweepChartSvg(r, target);
  }).join('');

  return header + legend + '<div style="display:flex;flex-wrap:wrap;gap:16px">' + charts + '</div>';
}

function _buildSweepChartSvg(r, target) {
  var W = 320, H = 200, PAD_L = 52, PAD_R = 16, PAD_T = 24, PAD_B = 50;
  var CW = W - PAD_L - PAD_R, CH = H - PAD_T - PAD_B;

  // 收集目标数据
  var pts = r.results.map(function(pt) {
    var p = pt.predictions[target];
    return p ? { x: pt.value, pred: p.pred, q10: p.q10, q90: p.q90, is_ood: p.is_ood } : null;
  }).filter(Boolean);

  if (!pts.length) return '';

  var xLo = r.range[0], xHi = r.range[1];
  var allVals = [];
  pts.forEach(function(p) { allVals.push(p.pred); if (p.q10 !== null) allVals.push(p.q10); if (p.q90 !== null) allVals.push(p.q90); });
  var yLo = Math.min.apply(null, allVals), yHi = Math.max.apply(null, allVals);
  var yPad = (yHi - yLo) * 0.1 || 0.5;
  yLo -= yPad; yHi += yPad;

  function xPx(v) { return PAD_L + (v - xLo) / (xHi - xLo) * CW; }
  function yPx(v) { return PAD_T + CH - (v - yLo) / (yHi - yLo) * CH; }

  // q10/q90 confidence band
  var bandPath = '';
  var hasInterval = pts.some(function(p) { return p.q10 !== null && p.q90 !== null; });
  if (hasInterval) {
    var top = pts.filter(function(p) { return p.q90 !== null; }).map(function(p) { return xPx(p.x) + ',' + yPx(p.q90); }).join(' ');
    var bot = pts.filter(function(p) { return p.q10 !== null; }).reverse().map(function(p) { return xPx(p.x) + ',' + yPx(p.q10); }).join(' ');
    if (top && bot) bandPath = '<polygon points="' + top + ' ' + bot + '" fill="var(--primary)" opacity="0.12"/>';
  }

  // OOD 分段：非 OOD 用主色，OOD 用灰色
  var segments = [];
  var curSeg = { ood: pts[0].is_ood, pts: [pts[0]] };
  for (var i = 1; i < pts.length; i++) {
    if (pts[i].is_ood === curSeg.ood) {
      curSeg.pts.push(pts[i]);
    } else {
      segments.push(curSeg);
      curSeg = { ood: pts[i].is_ood, pts: [pts[i]] };
    }
  }
  segments.push(curSeg);

  var lines = segments.map(function(seg) {
    var pStr = seg.pts.map(function(p) { return xPx(p.x) + ',' + yPx(p.pred); }).join(' ');
    var color = seg.ood ? 'var(--text-muted)' : 'var(--primary)';
    var dash = seg.ood ? ' stroke-dasharray="4,3"' : '';
    var label = seg.ood && seg.pts.length > 0 ? '<text x="' + xPx(seg.pts[Math.floor(seg.pts.length / 2)].x) + '" y="' + (yPx(seg.pts[Math.floor(seg.pts.length / 2)].pred) - 6) + '" font-size="8" fill="var(--text-muted)" text-anchor="middle">' + t('超出模型经验范围') + '</text>' : '';
    return '<polyline points="' + pStr + '" fill="none" stroke="' + color + '" stroke-width="2"' + dash + '/>' + label;
  }).join('');

  // 轴标注（简单 3 刻度）
  var xLabels = [xLo, (xLo + xHi) / 2, xHi].map(function(v) {
    return '<text x="' + xPx(v) + '" y="' + (H - 4) + '" font-size="9" fill="var(--text-muted)" text-anchor="middle">' + v.toFixed(1) + '</text>';
  }).join('');
  var yLabels = [yLo, (yLo + yHi) / 2, yHi].map(function(v) {
    return '<text x="' + (PAD_L - 4) + '" y="' + (yPx(v) + 3) + '" font-size="9" fill="var(--text-muted)" text-anchor="end">' + v.toFixed(2) + '</text>';
  }).join('');

  var targetMeta = resolveField(target);
  var xAxisLabel = escapeHtml(r.fieldName) + (r.unit ? ' (' + escapeHtml(r.unit) + ')' : '');
  var yAxisLabel = escapeHtml(targetMeta.name) + (targetMeta.unit ? ' (' + escapeHtml(targetMeta.unit) + ')' : '');

  return (
    '<div style="background:var(--bg-secondary);border-radius:8px;padding:10px">' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:6px">' + _mlFieldLabel(target) + '</div>' +
      '<svg width="' + W + '" height="' + H + '" style="display:block">' +
        '<line x1="' + PAD_L + '" y1="' + PAD_T + '" x2="' + PAD_L + '" y2="' + (PAD_T + CH) + '" stroke="var(--border)" stroke-width="1"/>' +
        '<line x1="' + PAD_L + '" y1="' + (PAD_T + CH) + '" x2="' + (PAD_L + CW) + '" y2="' + (PAD_T + CH) + '" stroke="var(--border)" stroke-width="1"/>' +
        bandPath +
        lines +
        xLabels + yLabels +
        '<text x="' + (PAD_L + CW / 2) + '" y="' + (H - 4) + '" font-size="9" fill="var(--text-muted)" text-anchor="middle">' + xAxisLabel + '</text>' +
        '<text x="10" y="' + (PAD_T + CH / 2) + '" font-size="9" fill="var(--text-muted)" text-anchor="middle" transform="rotate(-90,10,' + (PAD_T + CH / 2) + ')">' + yAxisLabel + '</text>' +
      '</svg>' +
    '</div>'
  );
}

function _buildPointResultHtml(r, sliders) {
  // r = {ok, predictions:{target:{value,q10,q90}}, ood_flags:{target:bool}}
  var preds = r.predictions || {};
  var oodFlags = r.ood_flags || {};
  var targets = Object.keys(preds);
  if (targets.length === 0) {
    return '<div style="padding:32px;text-align:center;color:var(--text-muted)">' + t('无预测结果，请先训练模型') + '</div>';
  }

  var header =
    '<div style="margin-bottom:12px;padding-bottom:8px;border-bottom:1px solid var(--border)">' +
      '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + t('联动预测结果') + '</span>' +
      '<span style="margin-left:8px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('已同时调整 ') + sliders.length + t(' 个字段') + '</span>' +
    '</div>';

  var cards = targets.map(function(target) {
    var p = preds[target] || {};
    var pred = typeof p.value === 'number' ? p.value : p;
    if (typeof pred !== 'number') pred = 0;
    var q10 = typeof p.q10 === 'number' ? p.q10 : null;
    var q90 = typeof p.q90 === 'number' ? p.q90 : null;
    var isOod = !!(oodFlags[target]);
    var intervalStr = (q10 !== null && q90 !== null) ? '[' + q10.toFixed(3) + ', ' + q90.toFixed(3) + ']' : '—';
    return (
      '<div style="background:var(--bg-secondary);border-radius:8px;padding:12px;min-width:160px;flex:1">' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + _mlFieldLabel(target) + '</div>' +
        '<div class="mono" style="font-size:calc(18px * var(--font-scale));font-weight:700;color:' + (isOod ? 'var(--text-muted)' : 'var(--primary)') + '">' + pred.toFixed(4) + '</div>' +
        '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:4px">' + _mlIntervalLabel(p, 'quantile') + ': ' + intervalStr + '</div>' +
        (isOod ? '<div style="font-size:calc(10px * var(--font-scale));color:var(--warning);margin-top:4px;display:flex;align-items:center;gap:4px">' + icon('alert',{size:10,color:'var(--warning)'}) + t('超出模型经验范围') + '</div>' : '') +
      '</div>'
    );
  }).join('');

  return header + '<div style="display:flex;flex-wrap:wrap;gap:12px">' + cards + '</div>';
}

async function mlLoadPerformanceReport() {
  var panel = document.getElementById('perfReportPanel');
  if (!panel) return;
  try {
    var r = await window.api.ml.getPerformanceReport();
    if (!r || !r.ok || !r.targets || r.targets.length === 0) {
      panel.innerHTML =
        '<div style="text-align:center;padding:40px 20px;color:var(--text-muted)">' +
          '<div style="margin-bottom:12px">' + icon('chart',{size:32}) + '</div>' +
          '<div style="font-size:calc(13px * var(--font-scale));margin-bottom:6px">' + t('暂无实绩对照数据') + '</div>' +
          '<div style="font-size:calc(11px * var(--font-scale))">' + t('请在「决策分析中心」提交执行反馈时填写实际目标指标值，积累 10 条后开始展示预测精度审计') + '</div>' +
        '</div>';
      return;
    }

    var rows = r.targets.map(function(tg) {
      var n = tg.n;
      // n < 10：显示积累进度条，不展示覆盖率/MAE
      if (n < 10) {
        var pct = Math.round(n / 10 * 100);
        return '<tr>' +
          '<td style="padding:8px 10px;font-size:calc(12px * var(--font-scale))">' + _mlFieldLabel(tg.target) + '</td>' +
          '<td colspan="4" style="padding:8px 10px">' +
            '<div style="display:flex;align-items:center;gap:8px">' +
              '<div style="flex:1;height:8px;background:var(--bg-tertiary);border-radius:4px;overflow:hidden">' +
                '<div style="height:100%;width:' + pct + '%;background:var(--primary);transition:width 0.4s"></div>' +
              '</div>' +
              '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);white-space:nowrap">' + n + t('/10 条，积累中…') + '</span>' +
            '</div>' +
          '</td>' +
        '</tr>';
      }

      var maeStr = tg.mae !== null ? tg.mae.toFixed(4) : '—';
      // 滚动 MAE（最近 10 个点）
      var recentPoints = tg.points.slice(-10);
      var rollingMae = recentPoints.length > 0
        ? (recentPoints.reduce(function(s, p) { return s + p.absErr; }, 0) / recentPoints.length).toFixed(4)
        : '—';
      return '<tr>' +
        '<td style="padding:8px 10px;font-size:calc(12px * var(--font-scale))">' + _mlFieldLabel(tg.target) + '</td>' +
        '<td style="padding:8px 10px;text-align:center;font-size:calc(12px * var(--font-scale))">' + n + '</td>' +
        '<td style="padding:8px 10px">' + _coverageGaugeSvg(tg.coverage) + '</td>' +
        '<td style="padding:8px 10px;font-size:calc(12px * var(--font-scale));font-family:var(--font-mono)">' + maeStr + ' / ' + rollingMae + '</td>' +
        '<td style="padding:8px 10px">' + _perfScatterHtml(tg.points) + '</td>' +
      '</tr>';
    }).join('');

    // G2：加载 EWMA 偏差状态摘要
    var biasHtml = '';
    try {
      var biasRes = await window.api.ml.getBiasState();
      if (biasRes && biasRes.ok && biasRes.entries && biasRes.entries.length > 0) {
        var guardEntries = (biasRes.guards || []).filter(function(g) { return g.triggered; });
        var guardBanner = '';
        if (guardEntries.length > 0) {
          guardBanner = '<div style="background:color-mix(in srgb, var(--warning) 12%, transparent);border:1px solid var(--warning);border-radius:4px;padding:8px 12px;margin-bottom:8px;font-size:calc(11px * var(--font-scale));color:var(--warning)">' +
            icon('alert',{size:13,color:'var(--warning)'}) + ' ' + t('以下字段偏差持续偏大（|bias|>0.5σ），建议重训：') +
            guardEntries.map(function(g) { return fieldText(g.field_code, { unit: false }); }).map(escapeHtml).join('、') +
            '</div>';
        }
        biasHtml = '<div style="margin-top:20px">' +
          '<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">' +
            '<h4 style="margin:0;font-size:calc(13px * var(--font-scale))">' + t('EWMA 偏差校正状态') + '</h4>' +
            '<button class="btn btn-outline btn-sm" ' + gwAction('ml.g2ClearBias') + ' style="font-size:calc(11px * var(--font-scale))">' + t('手动清零') + '</button>' +
          '</div>' +
          guardBanner +
          '<p style="margin:0 0 8px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('偏差由最近 5 条含实际值反馈 EWMA 估计（λ=0.3）；重训后自动清零重积累。') + '</p>' +
          '<table class="gw-table w-full text-left">' +
            '<thead><tr>' +
              '<th style="padding:6px 8px">' + t('目标字段') + '</th>' +
              '<th style="padding:6px 8px;text-align:right">' + t('EWMA 偏差') + '</th>' +
              '<th style="padding:6px 8px;text-align:right">' + t('校正后 = 原始 + bias') + '</th>' +
              '<th style="padding:6px 8px;text-align:right">' + t('样本数') + '</th>' +
              '<th style="padding:6px 8px;text-align:right">' + t('更新时间') + '</th>' +
            '</tr></thead><tbody>' +
            biasRes.entries.map(function(e) {
              var sign = e.bias_value >= 0 ? '+' : '';
              var guardEntry = (biasRes.guards || []).find(function(g) { return g.field_code === e.field_code; });
              var rowStyle = (guardEntry && guardEntry.triggered) ? 'background:color-mix(in srgb, var(--warning) 8%, transparent)' : '';
              return '<tr style="' + rowStyle + '">' +
                '<td style="padding:5px 8px">' + fieldLabel(e.field_code) + '</td>' +
                '<td style="padding:5px 8px;text-align:right;font-family:var(--font-mono);color:var(--accent)">' + sign + e.bias_value.toFixed(4) + '</td>' +
                '<td style="padding:5px 8px;text-align:right;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">raw ' + sign + e.bias_value.toFixed(4) + '</td>' +
                '<td style="padding:5px 8px;text-align:right">' + escapeHtml(e.n_samples) + '</td>' +
                '<td style="padding:5px 8px;text-align:right;font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(e.updated_at || '') + '</td>' +
              '</tr>';
            }).join('') +
          '</tbody></table>' +
        '</div>';
      }
    } catch (_) { /* 偏差状态加载失败不影响主看板 */ }

    panel.innerHTML =
      '<div style="margin-bottom:12px">' +
        '<h4 style="margin:0 0 4px;font-size:calc(13px * var(--font-scale))">' + t('预测-实绩对照看板') + '</h4>' +
        '<p style="margin:0;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('区间覆盖率标称 80%（[q10, q90] 区间应覆盖约 80% 实绩）；低于 70% 红色告警（模型过度自信），高于 95% 黄色提示（区间过宽）。MAE 格式为 全量/近10条。') + '</p>' +
      '</div>' +
      '<div style="overflow-x:auto">' +
        '<table class="gw-table w-full text-left" style="min-width:600px">' +
          '<thead><tr>' +
            '<th style="padding:8px 10px">' + t('目标字段') + '</th>' +
            '<th style="padding:8px 10px;text-align:center">' + t('样本数') + '</th>' +
            '<th class="col-num" style="padding:8px 10px">' + t('区间覆盖率') + '</th>' +
            '<th class="col-num" style="padding:8px 10px">' + t('MAE (全量/近10)') + '</th>' +
            '<th class="col-num" style="padding:8px 10px">' + t('误差趋势') + '</th>' +
          '</tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table>' +
      '</div>' +
      biasHtml;
  } catch (e) {
    if (panel) panel.innerHTML = '<div style="padding:20px;color:var(--danger)">' + t('加载失败：') + escapeHtml(e.message || '') + '</div>';
  }
}

window._mlG2ClearBias = function() {
  showConfirmModal(t('清零 EWMA 偏差状态后，将从下一条反馈重新积累。确认清零？'), async function() {
    try {
      var r = await window.api.ml.clearBiasState();
      if (r && r.ok) {
        showToast(t('EWMA 偏差状态已清零'), 'success');
        mlLoadPerformanceReport();
      } else {
        showToast(t('清零失败：') + escapeHtml(gwApiErr(r, t('未知错误'))), 'error');
      }
    } catch (e) {
      showToast(t('清零失败：') + escapeHtml(gwApiErr(e, t('未知错误'))), 'error');
    }
  });
};

// ── G3 增益矩阵 ───────────────────────────────────────────────────────────────
var _gmState = { taskId: null, result: null };

function _buildGainMatrixTabHtml() {
  return (
    '<div style="display:flex;flex-direction:column;gap:16px">' +

    // 控制栏
    gwPanel({
      title: t('基准任务'),
      actions: '<button class="btn btn-primary btn-sm" id="gmComputeBtn" ' + gwAction('ml.gainMatrixCompute') + ' disabled>' + t('计算增益矩阵') + '</button>' +
        '<button class="btn btn-outline btn-sm" id="gmExportBtn" ' + gwAction('ml.gainMatrixExportCsv') + ' style="display:none">' + t('导出 CSV') + '</button>',
      body: '<select id="gmTaskSelect" class="gw-select" style="min-width:260px;width:100%" ' + gwAction.on('change', 'ml.gainMatrixTaskChange') + '>' +
          '<option value="">' + t('— 选择任务 —') + '</option>' +
        '</select>' +
        '<div style="margin-top:8px;font-size:calc(11px * var(--font-scale));color:var(--text-muted);display:flex;align-items:center;gap:4px">' + icon('alert',{size:11,color:'var(--warning)'}) + t('模型推演，非工艺指令 · 中心差分法（±2% 量程，每个参数 2 次预测）') + '</div>'
    }) +

    // 图例
    '<div style="display:flex;gap:16px;flex-wrap:wrap;font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' +
      '<span style="display:flex;align-items:center;gap:4px"><span style="width:14px;height:14px;background:color-mix(in srgb, var(--color-legacy-22c55e) 25%, transparent);border:1px solid color-mix(in srgb, var(--color-legacy-22c55e) 50%, transparent);display:inline-block;border-radius:2px"></span> ' + t('正增益（调升→目标升）') + '</span>' +
      '<span style="display:flex;align-items:center;gap:4px"><span style="width:14px;height:14px;background:color-mix(in srgb, var(--color-legacy-ef4444) 25%, transparent);border:1px solid color-mix(in srgb, var(--color-legacy-ef4444) 50%, transparent);display:inline-block;border-radius:2px"></span> ' + t('负增益（调升→目标降）') + '</span>' +
      '<span style="display:flex;align-items:center;gap:4px"><span style="width:14px;height:14px;background:var(--bg-tertiary);border:1px solid var(--border);display:inline-block;border-radius:2px"></span> ' + t('≈0（可忽略）') + '</span>' +
      '<span style="display:flex;align-items:center;gap:4px"><span style="width:14px;height:14px;border:2px solid var(--color-legacy-f59e0b);display:inline-block;border-radius:2px"></span> ' + t('与单调约束冲突') + '</span>' +
    '</div>' +

    // 矩阵展示区
    '<div id="gmResultPanel" style="overflow-x:auto">' +
      gwEmpty({ icon: 'maximize', title: t('选择任务并点击「计算增益矩阵」') }) +
    '</div>' +

    '</div>'
  );
}

async function mlGainMatrixInit() {
  try {
    var taskList = await window.api.task.list({ limit: 200 });
    var tasks = (taskList && taskList.tasks) ? taskList.tasks : (Array.isArray(taskList) ? taskList : []);
    var sel = document.getElementById('gmTaskSelect');
    if (!sel) return;
    var taskTypeLabels = { target_achievement: '目标达成', current_optimization: '当前优化', raw_material_reverse: '原料反推', process_reverse: '工艺反推', review_diagnosis: '复盘诊断' };
    var opts = '<option value="">' + t('— 选择任务 —') + '</option>';
    tasks.forEach(function(t) {
      opts += '<option value="' + t.id + '">' + escapeHtml(t.task_code || '') + ' · ' + escapeHtml(window.t(taskTypeLabels[t.task_type] || t.task_type)) + '</option>';
    });
    sel.innerHTML = opts;
    // 恢复上次选中
    if (_gmState.taskId) {
      sel.value = String(_gmState.taskId);
      if (sel.value) {
        var btn = document.getElementById('gmComputeBtn');
        if (btn) btn.removeAttribute('disabled');
        // 恢复矩阵
        if (_gmState.result) _renderGainMatrix(_gmState.result);
      }
    }
  } catch (e) {
    // 静默失败
  }
}

window.mlGainMatrixTaskChange = function(taskIdStr) {
  var taskId = parseInt(taskIdStr, 10);
  _gmState.taskId = taskId || null;
  _gmState.result = null;
  var btn = document.getElementById('gmComputeBtn');
  if (btn) { if (taskId) btn.removeAttribute('disabled'); else btn.setAttribute('disabled', ''); }
  var exportBtn = document.getElementById('gmExportBtn');
  if (exportBtn) exportBtn.style.display = 'none';
  var panel = document.getElementById('gmResultPanel');
  if (panel) panel.innerHTML = '<div style="text-align:center;padding:60px 20px;color:var(--text-muted)"><div style="margin-bottom:12px">' + icon('maximize',{size:32}) + '</div><div style="font-size:calc(12px * var(--font-scale))">' + t('点击「计算增益矩阵」开始分析') + '</div></div>';
};

window.mlGainMatrixCompute = async function() {
  if (!_gmState.taskId) return;
  var btn = document.getElementById('gmComputeBtn');
  if (btn) { btn.setAttribute('disabled', ''); btn.textContent = t('计算中…'); }
  var panel = document.getElementById('gmResultPanel');
  if (panel) panel.innerHTML = '<div class="loading"><div class="spinner"></div><p style="font-size:calc(12px * var(--font-scale))">' + t('计算增益矩阵（每个参数 2 次预测）…') + '</p></div>';

  try {
    var r = await window.api.ml.computeGainMatrix(_gmState.taskId);
    if (btn) { btn.removeAttribute('disabled'); btn.textContent = t('重新计算'); }
    if (!r || !r.ok) {
      // 后端 error 为可翻译模板（中文原文即 key），detail 经 {detail} 占位插值后跟随语言展示
      var gmErr = (r && r.error) ? t(r.error, r.detail ? { detail: r.detail } : null) : t('计算失败');
      if (panel) panel.innerHTML = '<div style="padding:20px;color:var(--danger)">' + escapeHtml(gmErr) + '</div>';
      return;
    }
    _gmState.result = r;
    _renderGainMatrix(r);
    var exportBtn = document.getElementById('gmExportBtn');
    if (exportBtn) exportBtn.style.display = '';
  } catch (e) {
    if (btn) { btn.removeAttribute('disabled'); btn.textContent = t('计算增益矩阵'); }
    if (panel) panel.innerHTML = '<div style="padding:20px;color:var(--danger)">' + t('计算失败：') + escapeHtml((e && e.message) || '') + '</div>';
  }
};

function _renderGainMatrix(r) {
  var panel = document.getElementById('gmResultPanel');
  if (!panel) return;

  var params = r.params || [];
  var targets = r.targets || [];
  var gains = r.gains || {};

  if (!params.length || !targets.length) {
    panel.innerHTML = '<div style="padding:20px;color:var(--text-muted)">' + t('无增益数据可展示') + '</div>';
    return;
  }

  // 每个目标列的 σ 阈值：0.05 × (safe_range_max - safe_range_min)
  // 若无 safe_range，退化为该列最大 |gain| 的 5%
  var colThreshold = {};
  targets.forEach(function(tc) {
    var lo = tc.safeRangeMin, hi = tc.safeRangeMax;
    if (typeof lo === 'number' && typeof hi === 'number' && hi > lo) {
      colThreshold[tc.fieldCode] = 0.05 * (hi - lo);
    } else {
      // 退化：取该列所有增益绝对值最大值的 5%
      var maxAbs = 0;
      params.forEach(function(p) {
        var g = (gains[p.fieldCode] || {})[tc.fieldCode];
        if (typeof g === 'number' && isFinite(g) && Math.abs(g) > maxAbs) maxAbs = Math.abs(g);
      });
      colThreshold[tc.fieldCode] = maxAbs * 0.05;
    }
  });

  // 表头
  var headCells = '<th style="padding:6px 10px;text-align:left;white-space:nowrap;position:sticky;left:0;background:var(--bg-secondary);z-index:2;font-size:calc(11px * var(--font-scale))">' + t('参数 / 目标') + '</th>';
  targets.forEach(function(tc) {
    headCells += '<th style="padding:6px 10px;text-align:right;white-space:nowrap;font-size:calc(11px * var(--font-scale))" title="' + escapeHtml(tc.fieldCode) + '">' +
      escapeHtml(tc.fieldName) + (tc.unit ? '<br><span style="font-weight:400;color:var(--text-muted)">' + escapeHtml(tc.unit) + '</span>' : '') +
    '</th>';
  });

  // 行
  var rows = params.map(function(p) {
    var rowGains = gains[p.fieldCode] || {};
    var cells = '<td style="padding:6px 10px;white-space:nowrap;position:sticky;left:0;background:var(--bg-secondary);z-index:1;font-size:calc(11px * var(--font-scale))" title="' + escapeHtml(p.fieldCode) + '">' +
      '<div style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale))">' + escapeHtml(p.fieldCode) + '</div>' +
      '<div style="color:var(--text-muted);font-size:calc(10px * var(--font-scale))">' + escapeHtml(p.fieldName) + (p.unit ? ' (' + escapeHtml(p.unit) + ')' : '') + '</div>' +
      (p.shapSign !== null ? '<div style="font-size:calc(9px * var(--font-scale));color:var(--text-muted)">SHAP: ' + (p.shapSign > 0 ? '↑' : '↓') + '</div>' : '') +
    '</td>';

    targets.forEach(function(tc) {
      var g = rowGains[tc.fieldCode];
      var threshold = colThreshold[tc.fieldCode] || 0;
      var cellStyle = 'padding:6px 10px;text-align:right;font-family:var(--font-mono);font-size:calc(11px * var(--font-scale));';
      var borderStyle = '';
      var label = '—';
      var title = '';

      if (typeof g === 'number' && isFinite(g)) {
        var isNearZero = Math.abs(g) < threshold;
        if (isNearZero) {
          cellStyle += 'background:var(--bg-tertiary);color:var(--text-muted);';
          label = '≈0';
        } else if (g > 0) {
          cellStyle += 'background:color-mix(in srgb, var(--color-legacy-22c55e) 18%, transparent);color:var(--success,#16a34a);';
          label = '+' + g.toFixed(4);
        } else {
          cellStyle += 'background:color-mix(in srgb, var(--color-legacy-ef4444) 18%, transparent);color:var(--danger,#dc2626);';
          label = g.toFixed(4);
        }

        // 单调约束冲突检查
        var monoDir = p.monotonicJson ? p.monotonicJson[tc.fieldCode] : null;
        if (!isNearZero && typeof monoDir === 'number' && monoDir !== 0) {
          var gainSign = g > 0 ? 1 : -1;
          if (gainSign !== (monoDir > 0 ? 1 : -1)) {
            borderStyle = '2px solid var(--color-legacy-f59e0b)';
            title = t('数据增益与配置约束方向冲突（配置：{cfg}，实际：{act}）', { cfg: (monoDir > 0 ? t('正向') : t('负向')), act: (g > 0 ? t('正') : t('负')) });
          }
        }
        // SHAP 符号冲突检查（仅在有 SHAP 数据且增益非零时）
        if (!isNearZero && p.shapSign !== null) {
          var gSign = g > 0 ? 1 : -1;
          if (gSign !== p.shapSign) {
            var shapConflict = t('增益方向与影响方向不一致（影响方向: {shap}，增益: {gain}）', { shap: (p.shapSign > 0 ? '↑' : '↓'), gain: (g > 0 ? '+' : '-') });
            if (title) { title += '；' + shapConflict; } else { title = shapConflict; }
            if (!borderStyle) borderStyle = '2px solid var(--color-legacy-a855f7)'; // 紫色=影响方向冲突
          }
        }
      } else {
        cellStyle += 'color:var(--text-muted);';
        label = '—';
        title = t('计算失败或无对应预测');
      }

      var borderAttr = borderStyle ? 'border:' + borderStyle + ';box-sizing:border-box;' : '';
      cells += '<td style="' + cellStyle + borderAttr + '" title="' + escapeHtml(title) + '">' + label + '</td>';
    });

    return '<tr>' + cells + '</tr>';
  }).join('');

  panel.innerHTML =
    '<div style="margin-bottom:8px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('共 {p} 个参数 × {t} 个目标。黄框=单调约束冲突；紫框=影响方向不一致。', { p: params.length, t: targets.length }) + '</div>' +
    '<div style="max-height:52vh;overflow:auto">' +
      '<table class="gw-table w-full" style="border-collapse:separate;border-spacing:0">' +
        '<thead class="sticky-head"><tr>' + headCells + '</tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table>' +
    '</div>';
}

window.mlGainMatrixExportCsv = function() {
  var r = _gmState.result;
  if (!r || !r.ok) return;
  var params = r.params || [];
  var targets = r.targets || [];
  var gains = r.gains || {};

  var lines = [];
  var header = [t('参数字段'), t('参数名称'), t('参数单位')].concat(targets.map(function(tc) { return tc.fieldCode; }));
  lines.push(header.join(','));

  params.forEach(function(p) {
    var rowGains = gains[p.fieldCode] || {};
    var cols = [p.fieldCode, p.fieldName, p.unit].concat(targets.map(function(tc) {
      var g = rowGains[tc.fieldCode];
      return typeof g === 'number' && isFinite(g) ? g.toFixed(6) : '';
    }));
    lines.push(cols.map(function(c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(','));
  });

  var csv = lines.join('\r\n');
  var blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = 'gain_matrix_task' + (_gmState.taskId || '') + '_' + new Date().toISOString().slice(0, 10) + '.csv';
  document.body.appendChild(a);
  a.click();
  setTimeout(function() { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
};

// B4: 状态记忆
window['getPageState_page-ml-monitor'] = function() {
  return { tab: mlMonitorTab, advanced: _mlAdvancedMode };
};
window['applyPageState_page-ml-monitor'] = function(s) {
  if (!s) return;
  if (s.advanced) _mlAdvancedMode = true;
  if (s.tab) { mlMonitorTab = s.tab; }
  renderMlMonitor();
};

/* ══════════════════════════════════════════════════════════════════════════
 * P1-4 事件委托迁移：action 注册表（命名空间 ml.*，全部转调原有全局函数）
 * 只在模块顶层执行一次；handler 形参 = 渲染时传的参数，其后自动追加 (el, ev)。
 * ══════════════════════════════════════════════════════════════════════════ */
// ── V6.0 K3：模型资格与晋级流水线 ─────────────────────────────────────────────
function _mlGovernanceGate(label, passed, detail) {
  var color = passed ? 'var(--success)' : 'var(--danger)';
  return '<li style="display:flex;gap:7px;align-items:flex-start;padding:4px 0"><span style="color:' + color + '">' + icon(passed ? 'check' : 'alert', { size: 14, color: color }) + '</span><span><b>' + escapeHtml(t(label)) + '</b>' + (detail ? '<span style="color:var(--text-muted);margin-left:6px">' + escapeHtml(detail) + '</span>' : '') + '</span></li>';
}

/**
 * V6.7 J53：把「离 QUALIFIED 还差多少」摊开说。
 *
 * 缺这一段时用户看到的是**一个永远不亮的 QUALIFIED**：11 个目标 × 每目标 30 条已核验标签，
 * 界面却只有一句「目标标签 X 已核验样本不足」，既不说还差多少条，也不说 OOD 有没有超。
 * 这里的数字**全部是服务端现算的事实**（同一条 SQL 数同一张表），界面不自己算、不给默认值：
 * 门槛没冻结就直说没冻结，OOD 没有验证记录就直说没有——不拿 0 冒充"合格"。
 *
 * `progress` 为 null 表示读取失败（与"确实没有进度"分开提示，别再退回静默空白）。
 */
function _mlReadinessProgressHtml(progress, errorMsg) {
  var box = function (inner) {
    return '<div style="border:1px dashed var(--border);border-radius:var(--radius-sm);padding:8px 10px;margin:10px 0;font-size:calc(11px * var(--font-scale))">' +
      '<div style="color:var(--text-secondary);margin-bottom:4px">' + escapeHtml(t('资格进度（服务端现算）')) + '</div>' + inner + '</div>';
  };
  if (errorMsg) {
    return box('<div style="color:var(--danger)">' + escapeHtml(t('资格进度读取失败：') + errorMsg) + '</div>');
  }
  if (!progress) return '';
  var lines = [];
  if (!progress.thresholds_frozen) {
    lines.push('<div style="color:var(--warning)">' + escapeHtml(t('门槛尚未冻结：先用「预声明门槛」冻结一份，进度才有参照。')) + '</div>');
    lines.push('<div>' + escapeHtml(t('当前已核验标签合计 {done} 条', { done: progress.total_verified })) + '</div>');
    return box(lines.join(''));
  }
  var gap = progress.total_shortfall == null ? 0 : progress.total_shortfall;
  lines.push('<div><b>' + escapeHtml(t('已核验标签 {done}/{need} 条', {
    done: progress.total_verified, need: progress.total_required,
  })) + '</b>' + (gap > 0
    ? '<span style="color:var(--danger);margin-left:6px">' + escapeHtml(t('还差 {gap} 条', { gap: gap })) + '</span>'
    : '<span style="color:var(--success);margin-left:6px">' + escapeHtml(t('已达标')) + '</span>') + '</div>');
  var pending = (progress.targets || []).reduce(function (sum, row) { return sum + (row.pending_observations || 0); }, 0);
  if (pending > 0) {
    lines.push('<div style="color:var(--text-muted)">' + escapeHtml(t('已预测待回填 {n} 条：化验/计量回录后自动转为已核验标签', { n: pending })) + '</div>');
  }
  // V6.7 J55：被排除的条数必须**摆出来**。台账里明明有行、进度却不涨，
  // 不说原因的话用户只会以为坏了。
  if (progress.total_excluded_non_evidence > 0) {
    lines.push('<div style="color:var(--warning)">' + escapeHtml(t('另有 {n} 条不计入证据（演示数据或取证回环，实绩非独立产生）', {
      n: progress.total_excluded_non_evidence,
    })) + '</div>');
  }
  var short = (progress.targets || []).filter(function (row) { return (row.shortfall || 0) > 0; });
  if (short.length) {
    lines.push('<div style="margin-top:4px;color:var(--text-muted)">' + escapeHtml(t('各目标缺口：')) + '</div>');
    lines.push('<ul style="margin:2px 0 0;padding-left:16px">' + short.map(function (row) {
      return '<li>' + escapeHtml(row.target_field_code + '　' + row.verified_labels + '/' + row.required
        + '（' + t('还差 {gap} 条', { gap: row.shortfall }) + '）') + '</li>';
    }).join('') + '</ul>');
  }
  if (progress.observed_ood_rate == null) {
    lines.push('<div style="margin-top:4px;color:var(--warning)">' + escapeHtml(t('OOD 率未知：该模型还没有 OOD 验证记录')) + '</div>');
  } else {
    var oodColor = progress.ood_within_threshold === false ? 'var(--danger)' : 'var(--success)';
    lines.push('<div style="margin-top:4px;color:' + oodColor + '">' + escapeHtml(t('当前 OOD 率 {rate} / 门槛 {max}', {
      rate: Math.round(progress.observed_ood_rate * 10000) / 100 + '%',
      max: progress.max_ood_rate == null ? t('未冻结') : (Math.round(progress.max_ood_rate * 10000) / 100 + '%'),
    })) + '</div>');
  }
  return box(lines.join(''));
}

/** 按模型批量取资格进度；读取失败与"没有进度"必须分得开（J42 的教训）。 */
async function _mlLoadReadinessProgress(modelIds) {
  var out = { data: {}, errors: {} };
  await Promise.all(modelIds.map(async function (id) {
    try {
      var res = await window.api.modelQualification.readinessProgress(parseInt(id, 10));
      if (res && res.ok) out.data[id] = res.data;
      else out.errors[id] = (res && res.errorMsg) || t('未知错误');
    } catch (e) { out.errors[id] = (e && e.message) || t('未知错误'); }
  }));
  return out;
}

function _buildModelGovernanceTabHtml() {
  return gwPanel({
    title: t('模型资格与晋级流水线'),
    actions: '<button class="btn btn-outline btn-sm" ' + gwAction('ml.refreshModelGovernance') + '>' + icon('refresh', { size: 14 }) + ' ' + t('刷新') + '</button>',
    body: '<div id="mlGovernanceList"><div class="loading"><div class="spinner"></div><p>' + t('加载模型注册表与资格事实…') + '</p></div></div>',
  });
}

function _mlRegistryStatusOk(status) { return status === 'approved' || status === 'active'; }
function _mlGovernanceStatusLabel(status) { return ({ candidate: t('候选'), validated: t('技术验证完成'), approved: t('已人工批准'), active: t('当前正式版本'), retired: t('已退役') })[status] || String(status || '-'); }

/**
 * V6.7 J38：训练收据 → 候选模型的**起点**。
 * 此前这一步在界面上根本不存在：registerCandidate 的 IPC 在、服务层在，
 * 但 preload 没桥、渲染层没调用方、训练完成也没人自动注册，于是注册表永远是空的，
 * 下面那张"模型资格与晋级流水线"永远显示"暂无已注册训练模型"——
 * 而空表的文案还写着"完成训练收据后，模型会在此处进入候选…"，等于指了一条不存在的路。
 */
function _mlReceiptRow(row) {
  var registered = row.registered_model_id != null;
  var right = registered
    ? '<span class="tag tag-draft">' + escapeHtml(t('已注册') + '：#' + row.registered_model_id + '（' + _mlGovernanceStatusLabel(row.registered_status) + '）') + '</span>'
    : row.registrable
      ? '<button class="btn btn-primary btn-xs" ' + gwAction('ml.registerCandidate', row.id) + '>' + t('注册为候选模型') + '</button>'
      : '<span class="tag tag-warning">' + escapeHtml(t('不可注册')) + '</span>';
  var reason = (!registered && row.blocked_reason)
    ? '<div style="margin-top:6px;color:var(--danger);font-size:calc(11px * var(--font-scale))">' + escapeHtml(t('注册闸：') + row.blocked_reason) + '</div>'
    : '';
  return '<div style="border:1px solid var(--border);border-radius:var(--radius-sm);padding:10px;margin-bottom:8px">' +
    '<div style="display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap">' +
      '<div><b class="mono">' + escapeHtml(row.training_run_id || ('#' + row.id)) + '</b>' +
        '<div style="margin-top:4px;color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' +
          escapeHtml(t('工艺：') + (row.process_code || '-') + ' · ' + t('收据状态：') + row.status
            + ' · ' + (row.created_at || '').slice(0, 16)) +
        '</div>' +
      '</div>' + right +
    '</div>' + reason +
  '</div>';
}

window.mlRegisterCandidate = async function(trainingRunEvidenceId) {
  var res = await window.api.modelRegistry.registerCandidate(parseInt(trainingRunEvidenceId, 10));
  if (!res || !res.ok) { showToast(gwApiErr(res, t('注册候选模型失败')), 'error'); return; }
  showToast(t('训练收据已注册为候选模型'), 'success');
  mlRefreshModelGovernance();
};

window.mlRefreshModelGovernance = async function() {
  var el = document.getElementById('mlGovernanceList');
  if (!el) return;
  el.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  try {
    var receiptsRes = await window.api.modelRegistry.listTrainingReceipts({ processCode: _mlCurrentProcessCode || undefined, limit: 10 });
    var receipts = (receiptsRes && receiptsRes.ok && Array.isArray(receiptsRes.data)) ? receiptsRes.data : [];
    var receiptsHtml = '<section style="margin-bottom:16px">' +
      '<h4 style="margin:0 0 8px;font-size:calc(13px * var(--font-scale))">' + t('训练收据（注册入口）') + '</h4>' +
      (receipts.length
        ? receipts.map(_mlReceiptRow).join('')
        : '<p style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + t('当前工艺还没有训练收据。先完成一次正式训练，收据会出现在这里并可注册为候选模型。') + '</p>') +
      ((receiptsRes && !receiptsRes.ok)
        ? '<p style="color:var(--danger);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('训练收据读取失败：') + ((receiptsRes && receiptsRes.errorMsg) || '')) + '</p>'
        : '') +
    '</section>';
        var registryRes = await window.api.modelRegistry.list(_mlCurrentProcessCode || undefined);
    if (!registryRes || !registryRes.ok) throw new Error((registryRes && registryRes.errorMsg) || t('读取模型注册表失败'));
    var rows = Array.isArray(registryRes.data) ? registryRes.data : [];
    var qualificationRes = rows.length ? await window.api.modelQualification.listLatest(rows.map(function(row) { return row.id; })) : { ok: true, data: {} };
    if (!qualificationRes || !qualificationRes.ok) throw new Error((qualificationRes && qualificationRes.errorMsg) || t('读取资格记录失败'));
    var qualifications = qualificationRes.data || {};
    // V6.7 J53：资格进度与资格结论一起取——否则「不合格」旁边永远没有「还差多少」。
    var progress = rows.length ? await _mlLoadReadinessProgress(rows.map(function (row) { return row.id; })) : { data: {}, errors: {} };
    _mlGovernanceRows = rows;
    if (!rows.length) { el.innerHTML = receiptsHtml + '<div class="empty-state" style="padding:24px"><p>' + t('当前工艺暂无已注册训练模型') + '</p><p style="color:var(--text-muted)">' + t('把上面的训练收据注册为候选模型后，它会在此处进入验证、审批和激活流程。') + '</p></div>'; return; }
    el.innerHTML = receiptsHtml + rows.map(function(row) {
      var q = qualifications[row.id] || null;
      var gates = q && q.gate_results ? q.gate_results : {};
      var qualified = !!(q && q.qualification_status === 'QUALIFIED');
      var registryOk = _mlRegistryStatusOk(row.status);
      var formalOk = registryOk && qualified;
      var productionStatus = formalOk ? 'QUALIFIED' : row.status === 'retired' ? 'BLOCKED' : row.status === 'candidate' ? 'EXPERIMENTAL' : 'CONDITIONAL';
      var gateRows = [
        _mlGovernanceGate('注册候选存在', true, row.model_version),
        _mlGovernanceGate('训练证据哈希', !!row.evidence_sha256, row.evidence_sha256 ? String(row.evidence_sha256).slice(0, 12) + '…' : t('缺失')),
        _mlGovernanceGate('技术验证', ['validated', 'approved', 'active'].indexOf(row.status) >= 0, _mlGovernanceStatusLabel(row.status)),
        _mlGovernanceGate('数据资格', !!gates.DATA), _mlGovernanceGate('时间外验证', !!gates.TIME_HOLDOUT),
        _mlGovernanceGate('批次外验证', !!gates.BATCH_HOLDOUT), _mlGovernanceGate('OOD 覆盖', !!gates.OOD),
        _mlGovernanceGate('工程精度', !!gates.ENGINEERING_TOLERANCE), _mlGovernanceGate('Shadow 结果', !!gates.SHADOW),
        _mlGovernanceGate('正式资格 Qualified', qualified, q ? q.qualification_status : t('尚未评估')),
        _mlGovernanceGate('注册表批准或激活', registryOk, _mlGovernanceStatusLabel(row.status)),
      ].join('');
      var actions = '<button class="btn btn-outline btn-xs" ' + gwAction('ml.freezeThresholds', row.id) + '>' + t('预声明门槛') + '</button>';
      actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.startQualification', row.id) + '>' + t('发起资格评估') + '</button>';
      if (row.status === 'candidate') actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.registryValidate', row.id) + '>' + t('标记技术验证') + '</button>';
      if (row.status === 'validated') actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.registryApprove', row.id) + '>' + t('申请人工批准') + '</button>';
      if (row.status === 'approved') actions += '<button class="btn btn-primary btn-xs" ' + gwAction('ml.registryActivate', row.id) + '>' + t('激活正式版本') + '</button>';
      actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.showModelCard', row.id) + '>' + t('查看模型卡') + '</button>';
      actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.recordValidationRun', row.id, row.process_code) + '>' + t('登记验证记录') + '</button>';
      actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.listValidationRuns', row.id) + '>' + t('查看验证记录') + '</button>';
      actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.predictionLedger', row.id) + '>' + t('预测台账') + '</button>';
      return '<section style="border:1px solid var(--border);border-radius:var(--radius-md);padding:14px;margin-bottom:12px">' +
        '<div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap"><div><b class="mono">' + escapeHtml(row.model_version || ('#' + row.id)) + '</b><div style="margin-top:4px;color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('工艺：')) + escapeHtml(row.process_code || '-') + ' · ' + escapeHtml(t('注册状态：')) + escapeHtml(_mlGovernanceStatusLabel(row.status)) + '</div></div>' + productionStatusBadge(productionStatus, formalOk ? t('允许进入正式建议链') : t('尚未满足正式建议模型门')) + '</div>' +
        '<ol style="columns:2;min-width:280px;margin:12px 0;padding-left:18px;font-size:calc(12px * var(--font-scale))">' + gateRows + '</ol>' +
        _mlReadinessProgressHtml(progress.data[row.id] || null, progress.errors[row.id] || null) +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' + actions + '</div></section>';
    }).join('');
  } catch (e) { el.innerHTML = '<div class="empty-state" style="padding:20px"><p>' + escapeHtml(t('模型治理加载失败：') + (e.message || '')) + '</p></div>'; }
};

/**
 * V6.7 J40：模板要**预填服务端已知的事实**，不能让人猜。
 *
 * 判据是服务端定的：data_gate 的证据索引必须等于该模型训练收据的 dataset_sha256；
 * 五个验证门的证据索引必须命中已登记的验证记录（model_validation_runs.dataset_snapshot_id）。
 * 这两样产品自己都知道，此前模板却给一串空字符串——照着提交必然六门全灭，
 * 而界面只说「缺少证据索引」，不说该填什么。
 *
 * readiness_criteria / readiness_evidence 保留是因为 IPC 契约仍要求这两段，但**服务端一律不采信**：
 * 门槛只认冻结配置（见「预声明门槛」按钮），证据一律从库里现算。模板里直接写清楚这件事。
 */
function _mlQualificationTemplate(datasetSha256) {
  var gate = { passed: true, evidence_reference: String(datasetSha256 || '') };
  return JSON.stringify({
    _说明: '证据索引已按该模型的训练数据集哈希预填；五个验证门要求先用「登记验证记录」把对应验证登记进来（快照哈希填同一个值）。门槛来自「预声明门槛」冻结的配置，下面两段不会被服务端采信。',
    data_gate: gate, time_holdout: gate, batch_holdout: gate, ood: gate, engineering_tolerance: gate, shadow: gate,
    readiness_criteria: { min_independent_batches: 1, min_time_span_days: 1, min_raw_material_domains: 1, min_operating_domains: 1, min_verified_labels_per_target: 1, engineering_tolerance_by_target: { target_field_code: 1 }, max_ood_rate: 0.1 },
    readiness_evidence: { real_independent_production_data: false, independent_batch_count: 0, time_span_days: 0, raw_material_domain_count: 0, operating_domain_count: 0, verified_labels_by_target: { target_field_code: 0 }, observed_ood_rate: 1 } }, null, 2);
}

/** 从已加载的注册表行里取该模型的训练数据集哈希（服务端事实，不是界面自己算的）。 */
function _mlModelRow(modelId) {
  var rows = _mlGovernanceRows || [];
  for (var i = 0; i < rows.length; i += 1) {
    if (String(rows[i].id) === String(modelId)) return rows[i];
  }
  return null;
}

/**
 * V6.7 J40：预声明并冻结 readiness 门槛。
 * 资格判定只认服务端冻结的这组阈值——此前这张表全仓库只有种子工厂写过，
 * 于是真实客户环境里资格永远停在「缺少服务端冻结 ML readiness 配置」。
 */
window.mlFreezeThresholds = async function(modelId, capability, capDimensions, capRunnableMinimum) {
  // V6.7 J69：capability 可选（默认 model_qualification）。此前只有那一个能力能冻，
  // 另外 7 项没有任何入口，`production_ready` 结构性恒 false。
  var capKey = capability || 'model_qualification';
  var current = null;
  try {
    var cur = await window.api.modelQualification.activeThresholds(parseInt(modelId, 10), capKey);
    current = (cur && cur.ok) ? cur.data : null;
  } catch (_) { current = null; }
  var thresholds = (current && current.thresholds) ? current.thresholds : null;
  // V6.7 J63：min_effective_samples 是读取方的必填项，模板里漏了它，
  // 用户照模板填出来的门槛会冻结成功但读不回来（能力门 production_ready 恒 false）。
  // V6.7 J69：模板按**该能力声明的维度**生成。写了它不要的维度会被服务层拒
  //（那是 fail-closed，不是刁难：契约与配置不一致时宁可不放行）。
  // ⚠ 维度**由调用方传进来**——渲染层不再抄一份契约（抄一份就是"两处各写各的"的起点）。
  //   驾驶舱的能力卡直接带着 `productionDimensions`（它随 `capability:progress` 一起下发）。
  //   没传时取**最严的那组**（= model_qualification 的形状）：这是本页模型治理行的真实场景，
  //   而且万一用在别的能力上，多出来的维度会被服务端**明确拒绝**，不会静默冻出一份错门槛。
  var dims = capDimensions || { perTargetLabels: true, oodRate: true };
  // V6.7 J69：没有旧门槛时，target_fields **预填该模型声明的训练目标**。
  // 此前给的是空数组——用户照模板填必被拒（「必须至少为一个目标字段声明门槛」），
  // 而那些目标就在训练收据里、产品完全知道。「每层只说缺什么、不说去哪补」不能再犯。
  var declaredTargets = [];
  if (dims.perTargetLabels && !thresholds) {
    try {
      var dt = await window.api.modelQualification.declaredTargets(parseInt(modelId, 10));
      declaredTargets = (dt && dt.ok && Array.isArray(dt.data)) ? dt.data : [];
    } catch (_) { declaredTargets = []; }
  }
  var tpl = { reason: '' };
  if (dims.perTargetLabels) tpl.target_fields = thresholds ? (thresholds.target_fields || []) : declaredTargets;
  // ⚠ 默认值必须是**可提交的**：服务端校验「生产充分线不得低于该能力的算法可运行下限」，
  //   写死 1 会让 `ml_train`（下限 5）之类的能力照模板填也过不去——
  //   这与 target_fields 给空数组是同一类毛病（模板给的默认值自己过不了自己的门）。
  tpl.min_effective_samples = thresholds
    ? thresholds.min_effective_samples
    : Math.max(1, Number(capRunnableMinimum) || 1);
  tpl.min_independent_batches = thresholds ? thresholds.min_independent_batches : 3;
  tpl.min_time_span_days = thresholds ? thresholds.min_time_span_days : 14;
  tpl.min_raw_material_domains = thresholds ? thresholds.min_raw_material_domains : 1;
  tpl.min_operating_domains = thresholds ? thresholds.min_operating_domains : 1;
  if (dims.perTargetLabels) {
    tpl.min_verified_labels_per_target = thresholds ? thresholds.min_verified_labels_per_target : 30;
    if (thresholds) {
      tpl.engineering_tolerance_by_target = thresholds.engineering_tolerance_by_target || {};
    } else {
      // 每个目标预填一个占位阈值，用户按工艺实际改——空对象同样会被服务端拒。
      var tol = {};
      for (var ti = 0; ti < declaredTargets.length; ti += 1) tol[declaredTargets[ti]] = 1;
      tpl.engineering_tolerance_by_target = tol;
    }
  }
  if (dims.oodRate) tpl.max_ood_rate = thresholds ? thresholds.max_ood_rate : 0.1;
  if (capKey === 'model_qualification') {
    tpl.min_interval_coverage = thresholds && Number.isFinite(Number(thresholds.min_interval_coverage))
      ? Number(thresholds.min_interval_coverage) : null;
  }
  var template = JSON.stringify(tpl, null, 2);
  var body = '<p style="line-height:1.6;color:var(--text-secondary)">' +
    escapeHtml(t('门槛必须在评估之前声明并冻结，之后只能追加新版本（旧版本停用、全程入审计）。目标字段必须是该模型真的在预测的目标；定门槛的人不得是训练发起人。')) + '</p>' +
    (capKey === 'model_qualification' ? '<p style="line-height:1.6;color:var(--text-secondary)">' +
      escapeHtml(t('区间覆盖率下限没有默认值。生产模式须等本厂真实时间/批次回测形成基线后，由负责人填写并冻结；留空时模型不能取得生产资格。')) + '</p>' : '') +
    (current ? '<p style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' +
      escapeHtml(t('当前已有生效门槛，提交将取代它：') + (current.config_version || '')) + '</p>' : '') +
    '<textarea id="mlThresholdsJson" class="form-input" style="width:100%;height:320px;font-family:monospace;font-size:calc(12px * var(--font-scale));white-space:pre" spellcheck="false">' + escapeHtml(template) + '</textarea>';
  showModal(t('预声明 ML readiness 门槛'), body,
    '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('ml.submitThresholds', modelId, capKey) + '>' + t('冻结门槛') + '</button>');
};

window.mlSubmitThresholds = async function(modelId, capability) {
  var textarea = document.getElementById('mlThresholdsJson');
  if (!textarea) return;
  var input;
  try { input = JSON.parse(textarea.value); } catch (_) { showToast(t('门槛 JSON 格式无效'), 'error'); return; }
  var res = await withCapability('model.qualification.assess', t('冻结 readiness 门槛会成为资格判定的唯一依据，请二次验证'), function(token) {
    return window.api.modelQualification.freezeThresholds(Object.assign({}, input, {
      modelId: parseInt(modelId, 10),
      // V6.7 J69：把能力键一并送上（默认 model_qualification）
      capability: capability || 'model_qualification',
      capabilityToken: token,
    }));
  });
  if (!res) return;
  if (!res.ok) { showToast(gwApiErr(res, t('门槛冻结失败')), 'error'); return; }
  closeModal(); showToast(t('门槛已冻结，可以发起资格评估'), 'success'); mlRefreshModelGovernance();
};

/**
 * V6.7 J41：预测 → 实绩台账。
 *
 * 「prediction_observations」 的写入通道（recordPrediction / recordActual）**从没桥到渲染层**
 * （V6.3 R2 把它们判成 backend_only 从 preload 摘掉），也没有任何服务端自动登记，
 * 于是这张表恒为 0 行：预测留不下痕、实绩回填不了，
 * 模型资格的「每目标已核验标签」永远是 0 —— M8 的证据完成因此永远到不了。
 *
 * 台账只记**已经发生**的事：预测值与区间来自任务分析或侧车，实绩来自化验/计量。
 * 界面不替任何一方编数，回填实绩后误差与区间覆盖由服务端现算。
 */
window.mlPredictionLedger = async function(modelId) {
  window._mlLedgerModelId = modelId;
  var row = _mlModelRow(modelId);
  var targets = [];
  try {
    var cfg = await window.api.modelQualification.activeThresholds(parseInt(modelId, 10));
    if (cfg && cfg.ok && cfg.data && cfg.data.thresholds && Array.isArray(cfg.data.thresholds.target_fields)) {
      targets = cfg.data.thresholds.target_fields;
    }
  } catch (_) { targets = []; }
  var listRes = null; var covRes = null;
  try { listRes = await window.api.predictionObservation.listByModel(parseInt(modelId, 10), 50); } catch (_) { listRes = null; }
  try { covRes = await window.api.predictionObservation.coverage(parseInt(modelId, 10)); } catch (_) { covRes = null; }
  var rows = (listRes && listRes.ok && Array.isArray(listRes.data)) ? listRes.data : [];
  var cov = (covRes && covRes.ok && covRes.data) ? covRes.data : null;
  var batches = [];
  try {
    // V6.7 J42：同一处写法错误——这条 IPC 要的是工艺码字符串，传对象会被判「参数 不合法」。
    var bRes = await window.api.batchLineage.list(_mlCurrentProcessCode || undefined);
    var bRows = (bRes && bRes.ok !== false && bRes.data) ? (Array.isArray(bRes.data) ? bRes.data : (bRes.data.rows || bRes.data.items || [])) : [];
    batches = bRows.filter(function(b) { return !row || !row.process_code || b.process_code === row.process_code; });
  } catch (_) { batches = []; }

  var covLine = cov
    ? t('已回填 {done} 条；带区间 {withInterval} 条；区间覆盖率 {coverage}', {
      done: cov.total, withInterval: cov.with_interval,
      coverage: (cov.coverage == null ? t('暂不可算') : (Math.round(cov.coverage * 1000) / 10) + '%'),
    })
    : t('覆盖率读取失败');

  // ⚠ 行模板与 <thead> 必须靠在一起：table-align-check 按「表头组 ↔ 相邻 td 组」配对，
  //   两者相隔超过 2500 字符就配不上，这张表的表头对齐从此无人看守（原先隔了 3735）。
  //   它只服务本弹层，就近定义即可——不是为过门去调那个上限（那个上限只降不升）。
  function _mlPredictionRowHtml(row) {
    var interval = (row.predicted_lower != null && row.predicted_upper != null)
      ? escapeHtml(String(row.predicted_lower) + ' ~ ' + String(row.predicted_upper))
      : '<span style="color:var(--text-muted)">' + escapeHtml(t('无区间')) + '</span>';
    var actual = row.actual_value != null
      ? escapeHtml(String(row.actual_value)) + (row.error_percent != null
        ? '<span style="color:var(--text-muted)">（' + escapeHtml(t('误差') + ' ' + Math.round(row.error_percent * 100) / 100 + '%') + '）</span>' : '')
      : '<button class="btn btn-outline btn-xs" ' + gwAction('ml.fillActual', row.id) + '>' + t('回填实绩') + '</button>';
    return '<tr>' +
      '<td style="padding:4px 8px;font-size:calc(11px * var(--font-scale))">' + escapeHtml(row.target_field_code) + '</td>' +
      '<td style="padding:4px 8px;font-size:calc(11px * var(--font-scale))">' + escapeHtml(row.predicted_value == null ? '—' : String(row.predicted_value)) + '</td>' +
      '<td style="padding:4px 8px;font-size:calc(11px * var(--font-scale))">' + interval + '</td>' +
      '<td style="padding:4px 8px;font-size:calc(11px * var(--font-scale))">' + actual + '</td>' +
      '<td style="padding:4px 8px;font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(String(row.created_at || '').slice(0, 16)) + '</td>' +
    '</tr>';
  }

  // V6.7 J53：台账弹层里也要看得见缺口——「登记了一条」之后最该知道的就是「还差多少条」。
  var ledgerProgress = await _mlLoadReadinessProgress([modelId]);

  var body = '<div style="line-height:1.6">' +
    '<p style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale))">' +
      escapeHtml(t('台账只记已经发生的事：预测值与区间来自任务分析或侧车，实绩来自化验/计量。误差与区间覆盖由服务端现算，界面不替任何一方编数。')) + '</p>' +
    '<p style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + escapeHtml(covLine) + '</p>' +
    _mlReadinessProgressHtml(ledgerProgress.data[modelId] || null, ledgerProgress.errors[modelId] || null) +
    '<div style="border:1px solid var(--border);border-radius:var(--radius-sm);padding:10px;margin:10px 0">' +
      '<div style="font-size:calc(12px * var(--font-scale));margin-bottom:6px">' + escapeHtml(t('登记一条预测')) + '</div>' +
      gwField({ label: t('目标字段'), control: gwSelect({ id: 'mlPredTarget', placeholder: t('请选择目标字段'),
        options: targets.map(function(x) { return { value: x, label: x }; }) }) }) +
      gwField({ label: t('生产批次（可留空）'), control: gwSelect({ id: 'mlPredBatch', placeholder: t('不绑定批次'),
        options: batches.map(function(b) { return { value: String(b.id || ''), label: String(b.batch_no || b.id || '') }; }).filter(function(o) { return o.value; }) }) }) +
      '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">' +
        '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('预测值')) + '<input type="number" step="any" id="mlPredValue" class="gw-input" style="width:100%"></label>' +
        '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('区间下界')) + '<input type="number" step="any" id="mlPredLower" class="gw-input" style="width:100%"></label>' +
        '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('区间上界')) + '<input type="number" step="any" id="mlPredUpper" class="gw-input" style="width:100%"></label>' +
      '</div>' +
      '<button class="btn btn-primary btn-sm" style="margin-top:8px" ' + gwAction('ml.submitPrediction', modelId) + '>' + t('登记预测') + '</button>' +
    '</div>' +
    (rows.length
      ? '<div style="max-height:260px;overflow:auto"><table class="data-table" style="width:100%"><thead><tr>' +
        '<th>' + t('目标') + '</th><th>' + t('预测值') + '</th><th>' + t('区间') + '</th><th>' + t('实绩') + '</th><th>' + t('登记时间') + '</th>' +
        '</tr></thead><tbody>' + rows.map(_mlPredictionRowHtml).join('') + '</tbody></table></div>'
      : '<p style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('这个模型还没有预测台账记录。')) + '</p>') +
  '</div>';
  showModal(t('预测台账'), body, '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('关闭') + '</button>', true);
};

window.mlSubmitPrediction = async function(modelId) {
  var target = ((document.getElementById('mlPredTarget') || {}).value || '').trim();
  if (!target) { showToast(t('请选择目标字段'), 'error'); return; }
  var batch = ((document.getElementById('mlPredBatch') || {}).value || '').trim();
  var num = function(id) {
    var raw = ((document.getElementById(id) || {}).value || '').trim();
    if (!raw) return null;
    var v = parseFloat(raw);
    return isFinite(v) ? v : null;
  };
  var value = num('mlPredValue'); var lower = num('mlPredLower'); var upper = num('mlPredUpper');
  if (value == null) { showToast(t('请填写预测值'), 'error'); return; }
  if (lower != null && upper != null && lower > upper) { showToast(t('区间下界不能大于上界'), 'error'); return; }
  var res = await withCapability('prediction.observation.edit', t('登记预测会写入预测—实绩台账，请二次验证'), function(token) {
    return window.api.predictionObservation.recordPrediction({
      model_registry_id: parseInt(modelId, 10), target_field_code: target,
      batch_id: batch || null, predicted_value: value,
      predicted_lower: lower, predicted_upper: upper, capabilityToken: token,
    });
  });
  if (!res) return;
  if (!res.ok) { showToast(gwApiErr(res, t('登记预测失败')), 'error'); return; }
  showToast(t('预测已登记'), 'success');
  window.mlPredictionLedger(modelId);
};

window.mlFillActual = function(observationId) {
  showPromptModal(t('填写该目标的实测值（来自化验或计量，写入后不可静默覆盖）'), t('实测值'), async function(raw) {
    var value = parseFloat(String(raw || '').trim());
    if (!isFinite(value)) { showToast(t('实测值必须是数值'), 'error'); return; }
    var res = await withCapability('prediction.observation.edit', t('回填实绩会写入台账并参与区间覆盖统计，请二次验证'), function(token) {
      return window.api.predictionObservation.recordActual({ id: String(observationId), actual_value: value, capabilityToken: token });
    });
    if (!res) return;
    if (!res.ok) { showToast(gwApiErr(res, t('回填实绩失败')), 'error'); return; }
    showToast(t('实绩已回填'), 'success');
    if (window._mlLedgerModelId) window.mlPredictionLedger(window._mlLedgerModelId);
  });
};

window.mlStartQualification = function(modelId) {
  var row = _mlModelRow(modelId);
  var body = '<p style="line-height:1.6;color:var(--text-secondary)">' + escapeHtml(t('逐项填写可复核证据索引与预声明门槛。未通过或缺少证据将保持工程验证/证据待完成，不能伪造 Qualified。')) + '</p>' +
    (row && row.dataset_sha256
      ? '<p style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + escapeHtml(t('证据索引已按训练数据集哈希预填；门槛以「预声明门槛」冻结的配置为准。')) + '</p>'
      : '<p style="color:var(--danger);font-size:calc(11px * var(--font-scale))">' + escapeHtml(t('读不到该模型的训练数据集哈希，证据索引需要手工填写。')) + '</p>') +
    '<textarea id="mlQualificationJson" class="form-input" style="width:100%;height:360px;font-family:monospace;font-size:calc(12px * var(--font-scale));white-space:pre" spellcheck="false">' + escapeHtml(_mlQualificationTemplate(row && row.dataset_sha256)) + '</textarea>';
  showModal(t('发起模型资格评估'), body, '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button><button class="btn btn-primary" ' + gwAction('ml.submitQualification', modelId) + '>' + t('提交资格评估') + '</button>');
};

window.mlSubmitQualification = async function(modelId) {
  var textarea = document.getElementById('mlQualificationJson');
  if (!textarea) return;
  var input;
  try { input = JSON.parse(textarea.value); } catch (_) { showToast(t('资格评估 JSON 格式无效'), 'error'); return; }
  var res = await withCapability('model.qualification.assess', t('资格评估会写入正式证据账并影响正式建议准入，请二次验证'), function(token) {
    return window.api.modelQualification.assess(Object.assign({}, input, { modelId: parseInt(modelId, 10), capabilityToken: token }));
  });
  if (!res) return;
  if (!res.ok) { showToast(gwApiErr(res, t('资格评估失败')), 'error'); return; }
  closeModal(); showToast(t('模型资格评估已记录'), 'success'); mlRefreshModelGovernance();
};

window.mlRegistryValidate = async function(modelId) {
  var res = await window.api.modelRegistry.validate(parseInt(modelId, 10));
  if (!res || !res.ok) showToast(gwApiErr(res, t('技术验证状态更新失败')), 'error'); else { showToast(t('模型已进入技术验证完成状态'), 'success'); mlRefreshModelGovernance(); }
};
window.mlRegistryApprove = function(modelId) { showPromptModal(t('请填写人工批准意见。资格门未通过时，批准不会使模型获得正式建议资格。'), t('批准意见'), async function(note) {
  if (!String(note || '').trim()) return; var res = await withCapability('model.registry.approve', t('人工批准模型进入发布候选，请二次验证'), function(token) { return window.api.modelRegistry.approve(parseInt(modelId, 10), note, token); });
  if (res && res.ok) { showToast(t('模型已获人工批准'), 'success'); mlRefreshModelGovernance(); } else if (res) showToast(gwApiErr(res, t('模型批准失败')), 'error');
}); };
window.mlRegistryActivate = function(modelId) { showPromptModal(t('请填写激活说明。只有注册表已批准且资格为 Qualified 的模型才允许进入正式建议链。'), t('激活说明'), async function(note) {
  if (!String(note || '').trim()) return; var res = await withCapability('model.registry.activate', t('激活会替换当前工艺正式模型，请二次验证'), function(token) { return window.api.modelRegistry.activate(parseInt(modelId, 10), note, token); });
  if (res && res.ok) { showToast(t('模型已激活'), 'success'); mlRefreshModelGovernance(); } else if (res) showToast(gwApiErr(res, t('模型激活失败')), 'error');
}); };

function _mlCardNum(value) { return typeof value === 'number' && isFinite(value) ? String(Math.round(value * 10000) / 10000) : '—'; }
function _mlWilliamsSvg(points, leverageThreshold, residualThreshold) {
  if (!Array.isArray(points) || !points.length) return '<p style="color:var(--text-muted)">' + escapeHtml(t('暂无独立评估点，未绘制 Williams 图')) + '</p>';
  var w = 330, h = 180, pad = 30, maxH = Math.max(leverageThreshold || 0, 0.0001, ...points.map(function(p) { return Number(p.leverage) || 0; })) * 1.15;
  var maxR = Math.max(residualThreshold || 3, 1, ...points.map(function(p) { return Math.abs(Number(p.standardized_residual) || 0); })) * 1.15;
  function x(v) { return pad + (w - pad * 2) * Math.max(0, Math.min(1, v / maxH)); }
  function y(v) { return h / 2 - (h / 2 - pad) * Math.max(-1, Math.min(1, v / maxR)); }
  var circles = points.map(function(p) { return '<circle cx="' + x(Number(p.leverage) || 0) + '" cy="' + y(Number(p.standardized_residual) || 0) + '" r="3" fill="var(--accent)" opacity="0.75"><title>' + escapeHtml(t('杠杆')) + ': ' + _mlCardNum(p.leverage) + ' · ' + escapeHtml(t('标准化残差')) + ': ' + _mlCardNum(p.standardized_residual) + '</title></circle>'; }).join('');
  return '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;max-width:330px;height:auto;border:1px solid var(--border);border-radius:var(--radius-sm)"><line x1="' + pad + '" y1="' + y(0) + '" x2="' + (w-pad) + '" y2="' + y(0) + '" stroke="var(--text-muted)"/><line x1="' + x(leverageThreshold) + '" y1="' + pad + '" x2="' + x(leverageThreshold) + '" y2="' + (h-pad) + '" stroke="var(--danger)" stroke-dasharray="4 3"/><line x1="' + pad + '" y1="' + y(residualThreshold) + '" x2="' + (w-pad) + '" y2="' + y(residualThreshold) + '" stroke="var(--danger)" stroke-dasharray="4 3"/><line x1="' + pad + '" y1="' + y(-residualThreshold) + '" x2="' + (w-pad) + '" y2="' + y(-residualThreshold) + '" stroke="var(--danger)" stroke-dasharray="4 3"/>' + circles + '</svg>';
}
window.mlShowModelCard = async function(modelId) {
  var result = await window.api.modelRegistry.generateCard(parseInt(modelId, 10));
  if (!result || !result.ok) { showToast(gwApiErr(result, t('生成模型卡失败')), 'error'); return; }
  var card = result.data || {}; var payload;
  try { payload = JSON.parse(card.card_json || '{}'); } catch (_) { showToast(t('模型卡内容不可解析'), 'error'); return; }
  var evaluation = payload.model_card_evaluation || {}; var targets = evaluation.targets || {};
  var d1 = ((payload.validation || {}).d1_production_backtest) || { passed: false, missing: ['D1 回测证据缺失'], targets: {} };
  var d1Targets = d1.targets || {};
  var rate = function(value) { return typeof value === 'number' && isFinite(value) ? (Math.round(value * 1000) / 10) + '%' : '—'; };
  var d1Html = '<section class="data-panel" style="margin-bottom:10px"><h4 style="margin-top:0">' + escapeHtml(t('本厂上岗回测')) + '</h4>' +
    '<p>' + escapeHtml(t('状态')) + '：' + escapeHtml(d1.passed ? t('满足') : t('未满足')) + '</p>' +
    Object.keys(d1Targets).map(function(target) {
      var item = d1Targets[target] || {};
      var reasons = Array.isArray(item.missing) ? item.missing : [];
      return '<div style="border-top:1px solid var(--border);padding:8px 0"><b>' + escapeHtml(target) + '</b>' +
        '<div>' + escapeHtml(t('验证口径')) + '：' + escapeHtml(item.validation_mode ? _mlValidationModeLabel(item.validation_mode) : t('未留存')) + '</div>' +
        '<div>' + escapeHtml(t('训练均值基准技能分')) + '：' + escapeHtml(_mlCardNum(item.train_mean_skill_score)) + ' · ' +
        escapeHtml(t('上一实测值基准技能分')) + '：' + escapeHtml(_mlCardNum(item.previous_value_skill_score)) + '</div>' +
        '<div>' + escapeHtml(t('经验区间覆盖率')) + '：' + escapeHtml(rate(item.interval_coverage)) + ' / ' + escapeHtml(t('负责人冻结下限')) + '：' + escapeHtml(rate(item.interval_coverage_threshold)) + '</div>' +
        (reasons.length ? '<div style="color:var(--danger)">' + escapeHtml(t('未通过原因：')) + escapeHtml(reasons.join('；')) + '</div>' : '') +
      '</div>';
    }).join('') +
    (Array.isArray(d1.missing) && d1.missing.length ? '<small style="color:var(--text-muted)">' + escapeHtml(d1.missing.join('；')) + '</small>' : '') + '</section>';
  var body = d1Html + Object.keys(targets).map(function(target) {
    var row = targets[target] || {}; var skill = row.skill_score || {}; var coverage = row.interval_coverage || {}; var ratio = row.error_allowable_ratio || {}; var williams = row.williams || {};
    if (row.status === 'unavailable') return '<section class="data-panel" style="margin-bottom:10px"><b>' + escapeHtml(target) + '</b><p style="color:var(--text-muted)">' + escapeHtml(row.reason || t('暂无可核验评估证据')) + '</p></section>';
    var regimes = coverage.by_regime ? Object.keys(coverage.by_regime).map(function(k) { var g = coverage.by_regime[k]; return escapeHtml(k) + ': ' + _mlCardNum(g.coverage) + ' (n=' + _mlCardNum(g.n) + ')'; }).join(' · ') : t('不可用');
    return '<section class="data-panel" style="margin-bottom:10px"><h4 style="margin-top:0">' + escapeHtml(target) + '</h4><div style="display:grid;grid-template-columns:repeat(3,minmax(130px,1fr));gap:8px"><div><b>' + escapeHtml(t('Skill Score')) + '</b><div class="mono-num">' + _mlCardNum(skill.value) + '</div><small>' + escapeHtml(t('模型 MAE / 基线 MAE')) + ': ' + _mlCardNum(skill.model_mae) + ' / ' + _mlCardNum(skill.baseline_mae) + '</small></div><div><b>' + escapeHtml(t('区间覆盖率')) + '</b><div class="mono-num">' + _mlCardNum(coverage.empirical_coverage) + '</div><small>' + regimes + '</small></div><div><b>' + escapeHtml(t('误差/允许偏差')) + '</b><div class="mono-num">' + _mlCardNum(ratio.ratio) + '</div><small>' + escapeHtml(ratio.reason || '') + '</small></div></div><div style="margin-top:10px"><b>' + escapeHtml(t('Williams 图（杠杆 vs 标准化残差）')) + '</b><div>' + _mlWilliamsSvg(williams.points, williams.leverage_threshold, williams.standardized_residual_threshold) + '</div></div></section>';
  }).join('') || '<p style="color:var(--text-muted)">' + escapeHtml(evaluation.reason || t('当前模型没有可核验的独立评估证据')) + '</p>';
  showModal(t('模型卡'), body, '<button class="btn btn-primary" ' + gwAction('ml.closeModal') + '>' + t('关闭') + '</button>');
};

// ── V6.3 S5：model_validation_runs 唯一应用层写入口的用户旅程 ──────────────────
var _MLVAL_TYPES = [
  { value: 'BATCH_HOLDOUT', label: '批次外验证' },
  { value: 'TIME_HOLDOUT', label: '时间外验证' },
  { value: 'OOD', label: 'OOD 覆盖' },
  { value: 'ENGINEERING_TOLERANCE', label: '工程精度' },
  { value: 'SHADOW', label: 'Shadow 影子对照' },
];

function _mlValMetricsFieldsHtml(targets) {
  return (targets || []).map(function(f) {
    return '<div style="display:flex;align-items:center;gap:6px;margin:2px 0">' +
      '<label style="flex:1;font-size:calc(11px * var(--font-scale))">' + escapeHtml(f.field_name || f.field_code) + '</label>' +
      '<input type="number" step="any" class="gw-input mlValTargetInput" data-target="' + escapeHtml(f.field_code) + '" style="width:110px" placeholder="' + escapeHtml(t('数值')) + '">' +
    '</div>';
  }).join('') || '<div style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + escapeHtml(t('字段字典中暂无产品/中间产物目标字段')) + '</div>';
}

function _mlValMetricsAreaHtml(type, targets) {
  if (type === 'BATCH_HOLDOUT' || type === 'TIME_HOLDOUT') {
    return '<div style="margin-top:8px"><div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + escapeHtml(t('各目标 MAE（平均绝对误差）')) + '</div>' + _mlValMetricsFieldsHtml(targets) + '</div>';
  }
  if (type === 'ENGINEERING_TOLERANCE') {
    return '<div style="margin-top:8px"><div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + escapeHtml(t('各目标最大允许误差')) + '</div>' + _mlValMetricsFieldsHtml(targets) + '</div>';
  }
  if (type === 'OOD') {
    return '<div style="margin-top:8px"><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(t('观测 OOD 比例（0~1）')) + '</label><input type="number" step="any" min="0" max="1" id="mlValOodRate" class="gw-input" style="width:140px"></div>';
  }
  return '<div style="margin-top:8px;display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
    '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('样本数')) + '<input type="number" step="1" min="0" id="mlValShadowSamples" class="gw-input" style="width:100%"></label>' +
    '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('失败率（0~1）')) + '<input type="number" step="any" min="0" max="1" id="mlValShadowFailureRate" class="gw-input" style="width:100%"></label>' +
    '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('约束违规率（0~1）')) + '<input type="number" step="any" min="0" max="1" id="mlValShadowConstraintRate" class="gw-input" style="width:100%"></label>' +
    '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('建议写入次数')) + '<input type="number" step="1" min="0" id="mlValShadowRecWritten" class="gw-input" style="width:100%" value="0"></label>' +
    '<label style="display:flex;align-items:center;gap:6px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary);grid-column:1 / -1"><input type="checkbox" id="mlValShadowSameSnapshot" checked> ' + escapeHtml(t('与 Champion 使用同一数据集快照')) + '</label>' +
  '</div>';
}

window.mlRecordValidationRun = async function(modelId, processCode) {
  var body = '<div style="line-height:1.6">' +
    '<p style="color:var(--text-secondary)">' + escapeHtml(t('验证执行者不得是该模型的训练者本人，且必须持有验证职责授权；记录一旦登记不可修改，只能追加新记录。')) + '</p>' +
    '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(t('验证类型')) + '</label>' +
    '<select id="mlValType" class="gw-select" style="width:100%;margin-bottom:8px" ' + gwAction.on('change', 'ml.valRunTypeChanged') + '>' +
      _MLVAL_TYPES.map(function(o) { return '<option value="' + escapeHtml(o.value) + '">' + escapeHtml(t(o.label)) + '</option>'; }).join('') +
    '</select>' +
    '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(t('数据集快照内容哈希（64 位十六进制，绑定本次验证证据）')) + '</label>' +
    '<input id="mlValSnapshot" class="gw-input" style="width:100%;font-family:var(--font-mono);margin-bottom:8px" maxlength="64" value="' + escapeHtml((_mlModelRow(modelId) || {}).dataset_sha256 || '') + '" placeholder="' + escapeHtml(t('例如：训练/验证快照的 SHA-256')) + '">' +
    '<label style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale));margin-bottom:4px"><input type="checkbox" id="mlValPass" checked> ' + escapeHtml(t('本次验证判定为通过')) + '</label>' +
    '<div id="mlValMetricsArea">' + _mlValMetricsAreaHtml('BATCH_HOLDOUT', []) + '</div>' +
  '</div>';
  showModal(t('登记模型验证记录'), body, '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button><button class="btn btn-primary" ' + gwAction('ml.submitValidationRun', modelId, processCode) + '>' + t('登记记录') + '</button>');
  var targets = [];
  try {
    var dictRes = await window.api.dict.listFields();
    var fields = (dictRes && dictRes.data) ? dictRes.data : (Array.isArray(dictRes) ? dictRes : []);
    targets = fields.filter(function(f) { return f.field_category === 'product' || f.field_category === 'intermediate'; });
  } catch (_) { targets = []; }
  window._mlValTargets = targets;
  var area = document.getElementById('mlValMetricsArea');
  var typeEl = document.getElementById('mlValType');
  if (area && typeEl) area.innerHTML = _mlValMetricsAreaHtml(typeEl.value, targets);
};

window.mlValRunTypeChanged = function(el) {
  var area = document.getElementById('mlValMetricsArea');
  if (area) area.innerHTML = _mlValMetricsAreaHtml(el.value, window._mlValTargets || []);
};

function _mlValCollectTargetMetrics() {
  var out = {};
  Array.prototype.forEach.call(document.querySelectorAll('.mlValTargetInput'), function(input) {
    var v = parseFloat(input.value);
    if (input.value !== '' && isFinite(v)) out[input.getAttribute('data-target')] = v;
  });
  return out;
}

window.mlSubmitValidationRun = async function(modelId, processCode) {
  var typeEl = document.getElementById('mlValType');
  var snapshotEl = document.getElementById('mlValSnapshot');
  var passEl = document.getElementById('mlValPass');
  if (!typeEl || !snapshotEl || !passEl) return;
  var type = typeEl.value;
  var snapshot = String(snapshotEl.value || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(snapshot)) { showToast(t('数据集快照必须是 64 位十六进制内容哈希'), 'error'); return; }
  var metrics;
  if (type === 'BATCH_HOLDOUT' || type === 'TIME_HOLDOUT') {
    var mae = _mlValCollectTargetMetrics();
    if (!Object.keys(mae).length) { showToast(t('至少填写一个目标的 MAE'), 'error'); return; }
    metrics = { mae_by_target: mae };
  } else if (type === 'ENGINEERING_TOLERANCE') {
    var tol = _mlValCollectTargetMetrics();
    if (!Object.keys(tol).length) { showToast(t('至少填写一个目标的最大允许误差'), 'error'); return; }
    metrics = { max_abs_error_by_target: tol };
  } else if (type === 'OOD') {
    var rate = parseFloat((document.getElementById('mlValOodRate') || {}).value);
    if (!isFinite(rate) || rate < 0 || rate > 1) { showToast(t('请填写 0~1 之间的观测 OOD 比例'), 'error'); return; }
    metrics = { observed_ood_rate: rate };
  } else {
    var samples = parseFloat((document.getElementById('mlValShadowSamples') || {}).value);
    var failureRate = parseFloat((document.getElementById('mlValShadowFailureRate') || {}).value);
    var constraintRate = parseFloat((document.getElementById('mlValShadowConstraintRate') || {}).value);
    var recWritten = parseFloat((document.getElementById('mlValShadowRecWritten') || {}).value);
    var sameSnapshot = !!(document.getElementById('mlValShadowSameSnapshot') || {}).checked;
    if (![samples, failureRate, constraintRate, recWritten].every(isFinite)) { showToast(t('请完整填写 Shadow 验证的样本数/失败率/约束违规率/建议写入次数'), 'error'); return; }
    metrics = { sample_count: samples, failure_rate: failureRate, constraint_violation_rate: constraintRate, recommendations_written: recWritten, same_snapshot: sameSnapshot };
  }
  var res = await window.withCapability('model.validation.record', t('登记验证记录会写入不可变账并直接影响晋级门可通过性，请二次验证'), function(token) {
    return window.api.modelValidation.record({
      model_registry_id: parseInt(modelId, 10), process_code: processCode, validation_type: type,
      dataset_snapshot_id: snapshot, metrics: metrics, pass: !!passEl.checked, capabilityToken: token,
    });
  });
  if (!res) return;
  if (!res.ok) { showToast(gwApiErr(res, t('验证记录登记失败')), 'error'); return; }
  closeModal(); showToast(t('验证记录已登记'), 'success'); mlRefreshModelGovernance();
};

function _mlValTypeLabel(type) {
  var hit = _MLVAL_TYPES.filter(function(o) { return o.value === type; })[0];
  return hit ? t(hit.label) : type;
}

window.mlListValidationRuns = async function(modelId) {
  var res = await window.api.modelValidation.list(parseInt(modelId, 10));
  if (!res || !res.ok) { showToast(gwApiErr(res, t('读取验证记录失败')), 'error'); return; }
  var rows = Array.isArray(res.data) ? res.data : [];
  var body = rows.length ? ('<table class="gw-table" style="width:100%"><thead><tr><th>' + escapeHtml(t('类型')) + '</th><th>' + escapeHtml(t('数据集快照')) + '</th><th>' + escapeHtml(t('结论')) + '</th><th>' + escapeHtml(t('登记人')) + '</th><th>' + escapeHtml(t('登记时间')) + '</th></tr></thead><tbody>' +
    rows.map(function(r) {
      var snap = String(r.dataset_snapshot_id || '');
      return '<tr><td>' + escapeHtml(_mlValTypeLabel(r.validation_type)) + '</td>' +
        '<td class="mono" title="' + escapeHtml(snap) + '">' + escapeHtml(snap.slice(0, 10)) + '…</td>' +
        '<td>' + (Number(r.pass) === 1 ? ('<span style="color:var(--success)">' + escapeHtml(t('通过')) + '</span>') : ('<span style="color:var(--danger)">' + escapeHtml(t('未通过')) + '</span>')) + '</td>' +
        '<td>' + escapeHtml(r.executed_by || '-') + '</td>' +
        '<td>' + escapeHtml(r.executed_at || '-') + '</td></tr>';
    }).join('') + '</tbody></table>')
    : ('<p style="color:var(--text-muted)">' + escapeHtml(t('该模型尚无已登记的验证记录')) + '</p>');
  showModal(t('模型验证记录'), body, '<button class="btn btn-primary" ' + gwAction('ml.closeModal') + '>' + t('关闭') + '</button>');
};

gwRegisterActions({
  // 服务状态栏
  'ml.checkHealth': function () { mlCheckHealth(); },
  'ml.startService': function () { mlStartService(); },
  'ml.restartService': function () { mlRestartService(); },
  'ml.stopService': function () { mlStopService(); },

  // Tab 导航 / 高级模式
  'ml.switchTab': function (tab) { mlSwitchTab(tab); },
  'ml.toggleAdvanced': function () { mlToggleAdvanced(); },
  'ml.switchPage': function (page) { switchPage(page); },
  'ml.refreshModelGovernance': function () { mlRefreshModelGovernance(); },
  'ml.startQualification': function (id) { mlStartQualification(id); },
  'ml.freezeThresholds': function (id) { window.mlFreezeThresholds(id); },
  'ml.predictionLedger': function (id) { window.mlPredictionLedger(id); },
  'ml.submitPrediction': function (id) { window.mlSubmitPrediction(id); },
  'ml.fillActual': function (id) { window.mlFillActual(id); },
  'ml.submitThresholds': function (id, capability) { window.mlSubmitThresholds(id, capability); },
  'ml.submitQualification': function (id) { mlSubmitQualification(id); },
  'ml.registerCandidate': function (id) { window.mlRegisterCandidate(id); },
  'ml.registryValidate': function (id) { mlRegistryValidate(id); },
  'ml.registryApprove': function (id) { mlRegistryApprove(id); },
  'ml.registryActivate': function (id) { mlRegistryActivate(id); },
  'ml.showModelCard': function (id) { mlShowModelCard(id); },
  'ml.recordValidationRun': function (id, processCode) { mlRecordValidationRun(id, processCode); },
  'ml.submitValidationRun': function (id, processCode) { mlSubmitValidationRun(id, processCode); },
  'ml.valRunTypeChanged': function (el) { mlValRunTypeChanged(el); },
  'ml.listValidationRuns': function (id) { mlListValidationRuns(id); },

  // 当前工艺选择（原 onchange="mlOnProcessChange(this.value)"，改用 el.value）
  'ml.onProcessChange': function (el) { mlOnProcessChange(el.value); },

  // 服务状态 Tab：启动训练
  'ml.trainFromArchived': function () { mlTrainFromArchived(); },
  'ml.pickAndTrainExcel': function () { mlPickAndTrainExcel(); },
  'ml.exportTemplate': function () { mlExportTemplate(); },
  'ml.clearData': function () { mlClearData(); },
  'ml.refreshTrainStatus': function () { mlRefreshTrainStatus(); },
  'ml.refreshReadiness': function () { mlRefreshReadiness(); },
  'ml.loadEquipmentLossSummary': function () { mlLoadEquipmentLossSummary(); },
  // 设备健康经济损失卡的任务下拉（原 onchange="mlLoadEquipmentLossSummary(this.value)"）
  'ml.loadEquipmentLossSummarySelect': function (el) { mlLoadEquipmentLossSummary(el.value); },

  // 指标 Schema Tab
  'ml.updateValidationMode': function () { mlUpdateValidationMode(); },
  'ml.configBaselines': function () { mlConfigBaselines(); },
  'ml.applySchemaFromPicker': function () { mlApplySchemaFromPicker(); },
  'ml.clearSchema': function () { mlClearSchema(); },
  'ml.loadSchemaMetrics': function () { mlLoadSchemaMetrics(); },
  'ml.saveBaselineConfig': function () { mlSaveBaselineConfig(); },
  'ml.jumpToSchemaConfig': function () { mlJumpToSchemaConfig(); },

  // 分析工具 Tab（工况分群 / 主动采样 / 机理发现）
  'ml.loadClusterInfo': function () { mlLoadClusterInfo(); },
  'ml.suggestSampling': function () { mlSuggestSampling(); },
  'ml.discoverInit': function () { mlDiscoverInit(); },
  'ml.discoverRun': function () { mlDiscoverRun(); },
  'ml.discoverHandle': function (index, action) { mlDiscoverHandle(index, action); },
  'ml.samplingCreateTask': function (note) { mlSamplingCreateTask(note); },
  'ml.samplingExportPlan': function () { mlSamplingExportPlan(); },

  // 训练历史 Tab
  'ml.refreshVersions': function () { mlRefreshVersions(); },
  'ml.refreshSampleClassStats': function () { mlRefreshSampleClassStats(); },
  'ml.viewVersionSnapshot': function (versionId) { mlViewVersionSnapshot(versionId); },
  // 原多语句内联：_mlVersionPage--/++ 紧跟表格重渲染
  'ml.versionPagePrev': function () { _mlVersionPage--; mlRefreshVersions(); },
  'ml.versionPageNext': function () { _mlVersionPage++; mlRefreshVersions(); },

  // 目标反算 Tab
  'ml.addReverseTarget': function () { mlAddReverseTarget(); },
  'ml.addReverseConstraint': function () { mlAddReverseConstraint(); },
  'ml.runEconOptimize': function () { mlRunEconOptimize(); },
  'ml.runReverseInferForm': function (mode) { mlRunReverseInferForm(mode); },
  'ml.runParetoInfer': function () { mlRunParetoInfer(); },
  'ml.clearReverseForm': function () { mlClearReverseForm(); },
  'ml.cancelReverseJob': function () { mlCancelReverseJob(); },
  'ml.revTargetRemove': function (key) { window._mlRevTargetRemove(key); },
  'ml.revConstrRemove': function (key) { window._mlRevConstrRemove(key); },

  // 预测查询 Tab
  'ml.queryMLResult': function () { queryMLResult(); },

  // Python 路径配置弹窗
  'ml.showPythonPathConfigLink': function (el, ev) { if (ev && ev.preventDefault) ev.preventDefault(); mlShowPythonPathConfig(); },
  'ml.browsePythonPath': function () { mlBrowsePythonPath(); },
  'ml.autoDetectPython': function () { mlAutoDetectPython(); },
  'ml.savePythonPath': function () { mlSavePythonPath(); },
  'ml.pickDetectedPython': function (idx) { mlPickDetectedPython(idx); },

  // 训练数据哨兵 / Excel 预检弹窗
  'ml.sentinelConfirm': function () { _mlSentinelConfirm(); },
  // 原多语句内联：closeModal() 再执行 Excel 训练
  'ml.confirmExcelTrain': function () { closeModal(); window._mlExecExcelTrain(window._mlPendingExcelPath); },

  // 因果关系分析（DAG/BBN）Tab
  'ml.runDagAnalysis': function () { mlRunDagAnalysis(); },
  // 因果拓扑融合开关（原 onchange="mlToggleDagFusion(this.checked)"，改用 el.checked）
  'ml.toggleDagFusion': function (el) { mlToggleDagFusion(el.checked); },

  // 特征谱系 Tab
  'ml.loadFeatureLineage': function () { mlLoadFeatureLineage(); },

  // RAG 向量库 Tab
  'ml.rebuildRagIndex': function () { mlRebuildRagIndex(); },
  'ml.loadRagStatus': function () { mlLoadRagStatus(); },

  // 敏感性分析（What-if）Tab
  'ml.whatIfSelectTask': function (el) { mlWhatIfSelectTask(el.value); },
  'ml.whatIfToggleMode': function (el) { mlWhatIfToggleMode(el.checked); },
  'ml.whatIfActivateField': function (fieldCode) { mlWhatIfActivateField(fieldCode); },
  // 原 oninput="mlWhatIfSliderInput(this, fieldCode)"：形参顺序按 gwAction.on 追加约定改为 (fieldCode, el)
  'ml.whatIfSliderInput': function (fieldCode, el) { mlWhatIfSliderInput(el, fieldCode); },

  // 实际效果对照 Tab（G2 EWMA 偏差校正）
  'ml.g2ClearBias': function () { _mlG2ClearBias(); },

  // 调整收益矩阵 Tab
  'ml.gainMatrixCompute': function () { mlGainMatrixCompute(); },
  'ml.gainMatrixExportCsv': function () { mlGainMatrixExportCsv(); },
  'ml.gainMatrixTaskChange': function (el) { mlGainMatrixTaskChange(el.value); },

  // 异常诊断 Tab
  'ml.diagRun': function () { mlDiagRun(); },
  'ml.diagClearSelection': function () { mlDiagClearSelection(); },
  'ml.diagShowAlignmentSuggestions': function () { mlDiagShowAlignmentSuggestions(); },
  // 症状勾选框（原 onchange="mlDiagToggle('name', this.checked)"，改用 el.checked）
  'ml.diagToggle': function (name, el) { mlDiagToggle(name, el.checked); },
  'ml.diagToggleDetail': function (id) { mlDiagToggleDetail(id); },

  // 通用：关闭弹窗（closeModal 为 app.js 全局函数，本页多处弹窗页脚复用）
  'ml.closeModal': function () { closeModal(); },
});
