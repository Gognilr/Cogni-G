// ============================================================
// ML 服务监控中心 — 依赖: app.js 核心工具函数
// ============================================================

// ML 监控页面状态
var mlTrainStatusTimer = null;

// ── 前台只留三个页签（V6.8 S2-3 · R18：研究类功能不设前端入口）────────────────────────
// 模型门 / 服务状态 / 训练历史。预测查询、调整收益矩阵、指标 Schema、分析工具、目标反算、因果关系分析、
// 数据来源链路、RAG 向量库、实际效果对照、敏感性分析、异常诊断 11 个研究页签的渲染代码与 42 个动作注册
// 已于 2026-09-30 删除（负责人裁定 S2 待裁定 ③ 不接受「留到 S3-4」）；后端服务 / IPC / preload 保留，
// 供 S3 数据引擎后台化调用。mlSwitchTab / 页面状态恢复只认这三个页签，别的一律回到模型门。
var ML_BASIC_TABS = ['governance', 'status', 'history'];
function _mlNormalizeTab(tab) { return ML_BASIC_TABS.indexOf(tab) !== -1 ? tab : 'governance'; }
var _mlGovernanceRows = [];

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
function _mlFieldLabel(code, opts) { return fieldLabel(code, opts); }
function _mlFieldText(code, opts) { return fieldText(code, opts); }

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
  mlMonitorTab = _mlNormalizeTab(mlMonitorTab);   // R18：app.js 里的初值或旧状态若是研究页签，回到模型门
  await _mlEnsureFieldMeta();
  if (mlTrainStatusTimer) { clearInterval(mlTrainStatusTimer); mlTrainStatusTimer = null; }

  el.innerHTML =
    '<div class="page-container flex-col h-full">' +
    
    // 固定服务状态栏
    '<div id="mlServiceBar">' +
    gwPanel({
      title: t('ML 服务状态'),
      actions: '<button class="btn btn-outline btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.checkHealth') + ' id="btnMlCheck">' + icon('search',{size:14}) + t('检测') + '</button>' +
        (_mlLifecycleAdmin() ?
        '<button class="btn btn-primary btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.startService') + ' id="btnMlStart">' + icon('rocket',{size:14}) + t('启动服务') + '</button>' +
        '<button class="btn btn-outline btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.restartService') + ' id="btnMlRestart">' + icon('refresh',{size:14}) + t('重启服务') + '</button>' +
        '<button class="btn btn-outline btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.stopService') + ' id="btnMlStop" disabled title="' + t('停止 ML 服务后不自动拉起，需手动重启') + '">' + icon('square',{size:14}) + t('停止服务') + '</button>' : ''),
      body: '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">' +
          '<span id="mlServiceDot" style="display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--text-muted);flex-shrink:0"></span>' +
          '<span id="mlServiceLabel" style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('检测中…') + '</span>' +
          '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-left:8px">' + t('启动模式：') + '</span>' +
          '<span id="mlStartupModeInfo" style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('检测中…') + '</span>' +
        '</div>' +
        ''
    }) + '</div>' +
    // Tab 导航栏（只留三个：模型门 / 服务状态 / 训练历史，见文件头 R18 说明）
    '<div class="pm-tab-bar" style="margin-bottom:16px;display:flex;align-items:center;flex-wrap:wrap;gap:2px">' +
      '<button class="pm-tab-btn' + (mlMonitorTab === 'governance' ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'governance') + '>' + t('模型门') + '</button>' +
      '<button class="pm-tab-btn' + (mlMonitorTab === 'status'  ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'status') + '>' + t('服务状态') + '</button>' +
      '<button class="pm-tab-btn' + (mlMonitorTab === 'history' ? ' pm-tab-active' : '') + '" ' + gwAction('ml.switchTab', 'history') + '>' + t('训练历史') + '</button>' +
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
  }
}

// ── Tab 切换 ──────────────────────────────────────────────────────────────────
window.mlSwitchTab = async function(tab) {
  tab = _mlNormalizeTab(tab);   // R18：研究页签不可达，别的一律回模型门
  mlMonitorTab = tab;
  await _mlEnsureFieldMeta();
  // B7修复：按按钮自身携带的 Tab 键匹配而非 index，避免 querySelectorAll 返回顺序问题。
  // Z1 ㊿：P1-4 事件委托迁移后按钮已无 onclick 属性，原按 onclick 文本匹配恒不命中——切换后没有任何 Tab 高亮。
  //        改读 gwAction 写入的 data-action / data-action-args。
  var buttons = document.querySelectorAll('.pm-tab-btn');
  buttons.forEach(function(btn) {
    var args = [];
    try { args = JSON.parse(btn.getAttribute('data-action-args') || '[]'); } catch (e) { args = []; }
    var isActive = btn.getAttribute('data-action') === 'ml.switchTab' && args[0] === tab;
    btn.className = 'pm-tab-btn' + (isActive ? ' pm-tab-active' : '');
  });
  _renderMlTabContent();
  if (tab === 'governance') {
    await mlRefreshModelGovernance();
  } else if (tab === 'status') {
    await mlRefreshTrainStatus();
    await mlRefreshReadiness();
    await mlLoadEquipmentLossSummary();
  } else if (tab === 'history') {
    await mlRefreshVersions();
    mlRefreshSampleClassStats();
  }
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
  } else if (mlMonitorTab === 'history') {
    el.innerHTML = _buildHistoryTabHtml();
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
          '<span style="margin-left:8px">' + t('使用当前工艺模板填入数据。通过预检并再次确认后，仅进行研发评估。') + '</span>' +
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
      { key: 'ml_train', label: t('ML 模型训练') }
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

// ── #18/#25 P4b：工艺选择器 ────────────────────────────────────────────────────
// 填充工艺下拉（默认工艺 + process_defs 列表），回显当前选中。
async function mlPopulateProcessSelect() {
  var sel = document.getElementById('mlProcessSelect');
  if (!sel) return;
  try {
    var r = await window.api.graph.listProcesses();
    var procs = (r && r.ok && Array.isArray(r.data)) ? r.data : (Array.isArray(r) ? r : []);
    var opts = '<option value="">' + t('默认（针状焦 needle_coke）') + '</option>';
    _mlProcessNames = Object.create(null);
    procs.forEach(function(p) {
      if (p.process_code && p.process_name) _mlProcessNames[p.process_code] = p.process_name;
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
  _mlPendingExcel = null;
  ++_mlExcelRevision;
  _mlCurrentProcessCode = val || '';
  _mlGovernanceRows = [];
  if (document.getElementById('mlGovernanceList') && typeof window.mlRefreshModelGovernance === 'function') {
    void window.mlRefreshModelGovernance();
  }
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

var _mlProcessNames = Object.create(null);
function _mlProcessName(code) { return _mlProcessNames[code] || code || '—'; }
function _mlMetricNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string' || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw.trim())) return null;
  var n = Number(raw);
  if (!Number.isFinite(n) || (n === 0 && /[1-9]/.test(raw.split(/[eE]/)[0]))) return null;
  return n;
}
function _mlMetricMeasure(target, raw, precision) {
  var n = _mlMetricNumber(raw);
  if (n === null) return '—';
  var field = typeof resolveField === 'function' && resolveField(target);
  var unit = field && field.unit;
  var value = n === 0 ? '0' : String(Number(n.toPrecision(5)));
  if (n === 0 && precision !== 'full_float') value += ' ' + t('（旧值，舍入精度未知）');
  return value + (unit ? ' ' + unit : '');
}
function _mlQualificationLabel(code) {
  var labels = { DEVELOPMENT: t('开发阶段'), VALIDATED: t('技术验证完成'), QUALIFIED: t('已取得资格'), NOT_QUALIFIED: t('未取得资格'), UNQUALIFIED: t('未取得资格'),
    BLOCKED: t('已阻断'), EXPERIMENTAL: t('仅供试验'), CONDITIONAL: t('有条件可用'), PENDING: t('待评估') };
  return labels[code] || t('尚未评估');
}

function _mlReceiptStatusLabel(code) {
  var labels = { validated: t('技术验证完成'), running: t('训练中'), pending: t('待训练'),
    queued: t('待训练'), completed: t('训练完成'), failed: t('训练失败'),
    cancelled: t('已取消'), canceled: t('已取消'), reserved: t('已预注册') };
  return labels[code] || t('状态未知');
}

function _mlTrainingSourceLabel(raw) {
  var source = String(raw || '');
  var labels = { excel: t('Excel 导入'), archived: t('已完成任务'), manual: t('手动训练'), auto: t('自动训练'),
    json_samples: t('历史样本'), dataset: t('历史数据'), history: t('历史数据'), model_data_pool: t('训练数据池'), pool: t('训练数据池'),
    historical: t('历史数据'), LOCAL_TRAINING: t('本机训练'), IMPORTED_MODEL: t('导入模型'), LEGACY_MIGRATED: t('历史迁移记录') };
  return labels[source] || t('来源未标明');
}

// ── 训练状态刷新 ──────────────────────────────────────────────────────────────
async function mlRefreshTrainStatus() {
  var statusEl = document.getElementById('mlTrainStatus');
  if (!statusEl) {
    if (mlTrainStatusTimer) { clearInterval(mlTrainStatusTimer); mlTrainStatusTimer = null; }
    return;
  }
  try {
    var process = _mlCurrentProcessCode;
    var s = await window.api.ml.trainStatus(process || undefined);
    if (process !== _mlCurrentProcessCode || document.getElementById('mlTrainStatus') !== statusEl) return;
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
        var target = entry[0], m = entry[1] || {};
        var mode = m.validation_mode || 'unknown';
        if (_metricsValidationMode == null) _metricsValidationMode = mode;
        else if (_metricsValidationMode !== mode) _metricsValidationMode = 'mixed';
        var measured = m.validation_available !== false;
        var r2 = measured ? _mlMetricNumber(m.r2) : null;
        if (r2 != null && r2 > 1) r2 = null;
        var mae = measured ? _mlMetricNumber(m.mae) : null;
        if (mae != null && mae < 0) mae = null;
        var r2Color = 'var(--text-muted)', r2Label = t('未评估');
        if (r2 != null) {
          if (r2 >= 0.9) { r2Color = 'var(--success)'; r2Label = t('优秀'); }
          else if (r2 >= 0.7) { r2Color = 'var(--warning)'; r2Label = t('良好'); }
          else { r2Color = 'var(--danger)'; r2Label = t('较差'); }
        }
        _metricsRows.push({ target: target, mae: mae, precision: m.mae_precision, maeStd: mae == null ? null : _mlMetricNumber(m.mae_std),
          mode: mode, r2: r2, r2Std: r2 == null ? null : _mlMetricNumber(m.r2_std), r2Color: r2Color, r2Label: r2Label, cv_folds: m.cv_folds, samples: m.samples });
      });
      var _metricsValidation = { mode: _metricsValidationMode };
      html += '<div class="section-title" style="margin-bottom:4px">' + escapeHtml(t('模型指标（{mode} 验证）', { mode: _mlValidationModeLabel(_metricsValidation.mode) })) + '</div>' +
        '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-bottom:8px">' + escapeHtml(_mlValidationDescription(_metricsValidation)) + ' ' + escapeHtml(t('R² 仅描述验证折表现。缺值不评级，不能单独证明上岗资格。')) + '</div>';
      html += gwDataTable({
        columns: [
          { key: 'target', label: t('目标'), render: function(r) { return _mlFieldLabel(r.target); } },
          { key: 'mae', label: 'MAE ± σ', mono: true, render: function(r) {
            return escapeHtml(_mlMetricMeasure(r.target,r.mae,r.precision)) + (r.maeStd > 0 ? '<span style="color:var(--text-muted)"> ± ' + escapeHtml(_mlMetricMeasure(r.target,r.maeStd,r.precision)) + '</span>' : '');
          }},
          { key: 'mode', label: t('验证口径'), render: function(r) { return escapeHtml(_mlValidationModeLabel(r.mode)); } },
          { key: 'r2', label: 'R² ± σ', mono: true, render: function(r) {
            if (r.r2 === null) return '—';
            return '<span style="font-weight:600;color:' + escapeHtml(r.r2Color) + '">' + fmtNum(r.r2, { decimals: 4 }) + '</span>' +
              (r.r2Std > 0 ? '<span style="color:var(--text-muted)">±' + fmtNum(r.r2Std, { decimals: 4 }) + '</span>' : '');
          }},
          { key: 'cv_folds', label: t('CV折数'), mono: true, align: 'center', render: function(r) { return Number.isSafeInteger(r.cv_folds) && r.cv_folds > 0 ? String(r.cv_folds) : '—'; } },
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
    if (process !== _mlCurrentProcessCode || document.getElementById('mlTrainStatus') !== statusEl) return;
    if (statusEl) {
      statusEl.innerHTML = gwEmpty({ icon: 'alert', title: t('ML 服务未启动或不可达') });
    }
    if (mlTrainStatusTimer) { clearInterval(mlTrainStatusTimer); mlTrainStatusTimer = null; }
    _mlUpdateServiceOffline();
  }
}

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
      if (!pyPath) { try { pyPath = await window.api.ml.getPythonPath(); } catch (e) { /* 忽略非关键回退异常 */ } }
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
  try { curPath = await window.api.ml.getPythonPath(); } catch (e) { /* 忽略非关键回退异常 */ }
  // 取真实运行模式：已打包模式下本设置不生效，给出明确横幅免得用户白配
  var runMode = '';
  try { var bs = await window.api.ml.getBundleStatus(); runMode = bs && bs.runMode; } catch (e) { /* 忽略非关键回退异常 */ }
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
  if (!_mlLifecycleAdmin()) return;
  var input = document.getElementById('mlPythonPathInput');
  if (!input) return;
  var p = input.value.trim();
  // Z1 ㊿：保存失败（如路径非法）时如实提示并留在弹窗里，不去重启服务
  var saved = null;
  try { saved = await window.api.ml.setPythonPath(p); } catch (e) { saved = { ok: false, errorMsg: String(e && e.message || e) }; }
  if (!saved || saved.ok === false) { showToast(gwApiErr(saved, t('Python 路径保存失败')), 'error'); input.focus(); return; }
  closeModal();
  showToast(t('路径已保存，重启服务后生效。'), 'info');
  window.mlRestartService();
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
function _mlLifecycleAdmin() {
  return typeof currentUserInfo !== 'undefined' && !!currentUserInfo && currentUserInfo.role === 'admin';
}
window.mlStopService = function() {
  if (!_mlLifecycleAdmin()) return;
  showConfirmModal(t('确定停止 ML 服务？服务不会自动启动。'), _mlStopServiceConfirmed, false);
};
async function _mlStopServiceConfirmed() {
  if (!_mlLifecycleAdmin()) return;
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
    var res = await window.api.ml.stop();
    if (!res || res.ok !== true) throw new Error((res && res.message) || t('停止失败'));
    if (dot) dot.style.background = 'var(--warning)';
    if (label) { label.style.color = 'var(--warning)'; label.textContent = t('服务已手动停止（不自动拉起）'); }
    if (startBtn) { startBtn.disabled = false; startBtn.title = ''; }
    if (restartBtn) { restartBtn.disabled = false; restartBtn.title = t('重启服务（如修改了 ML 代码或配置需重载生效）'); }
    if (stopBtn) { stopBtn.disabled = true; }
    showToast(t('ML 服务已停止'), 'info');
  } catch (e) {
    if (dot) dot.style.background = 'var(--danger)';
    if (label) { label.style.color = 'var(--danger)'; label.textContent = t('停止失败: ') + (e.message || ''); }
    showToast(gwApiErr(e, t('停止失败')), 'error');
    if (stopBtn) { stopBtn.disabled = false; }
    if (restartBtn) { restartBtn.disabled = false; }
  }
}

// ── ML 服务启动 / 重启 ────────────────────────────────────────────────────────
// 启动与重启分离（用户诉求）：
//   · 启动服务（btnMlStart）：仅离线时可点；在线锁定（无需重复启动正在运行的服务）。
//   · 重启服务（btnMlRestart）：在线也可点（改了 server.py / 配置需重载即用它）；
//     仅在操作进行中临时锁定，防止重复点击。
// 二者底层同一 IPC（ml.restart：离线即启动、在线即杀旧重启）。
async function _mlStartOrRestart(isRestart) {
  if (!_mlLifecycleAdmin()) return;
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
    if (res && res.ok === true) {
      if (dot) dot.style.background = 'var(--success)';
      var okMsg = res.warming ? t('ML 服务进程已启动，正在初始化。') : (isRestart ? t('ML 服务已成功重启') : t('ML 服务已成功启动'));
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
    var errMsg2 = t('ML 服务启动失败: ') + (e.message || '');
    if (label) { label.style.color = 'var(--danger)'; label.textContent = errMsg2; }
    showToast(errMsg2, 'error');
  } finally {
    if (startBtn) { startBtn.innerHTML = icon('rocket',{size:14}) + ' ' + t('启动服务'); }
    if (restartBtn) { restartBtn.innerHTML = icon('refresh',{size:14}) + ' ' + t('重启服务'); }
    // 由健康检测统一裁决启用状态：启动按在线/离线裁决，重启恒放开
    mlCheckHealth();
  }
}
window.mlStartService = function() {
  if (!_mlLifecycleAdmin()) return;
  // 离线指示可能已过时；底层同一 IPC 有可能重启刚恢复的服务。
  showConfirmModal(t('确定启动 ML 服务？若服务已恢复，将会重启。'), function() { return _mlStartOrRestart(false); }, false);
};
window.mlRestartService = function() {
  if (!_mlLifecycleAdmin()) return;
  showConfirmModal(t('确定重启 ML 服务？服务会短暂不可用。'), function() { return _mlStartOrRestart(true); }, false);
};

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

var _mlPendingExcel = null;
var _mlExcelRevision = 0;
function _mlExcelCurrent(ticket) {
  return ticket && ticket.revision === _mlExcelRevision && ticket.processCode === _mlCurrentProcessCode &&
    ticket.session === (typeof currentUserInfo === 'undefined' ? null : currentUserInfo) &&
    ticket.button === document.getElementById('btnTrainExcel') &&
    (typeof currentPage === 'undefined' || currentPage === 'page-ml-monitor');
}
window.mlPickAndTrainExcel = async function() {
  _mlPendingExcel = null;
  var processCode = _mlCurrentProcessCode;
  var processLabel = _mlCurrentProcessLabel();
  if (!processCode) { showToast(t('请先选择工艺范围'), 'warning'); return; }
  try {
    var ticket = { processCode: processCode, revision: ++_mlExcelRevision,
      session: typeof currentUserInfo === 'undefined' ? null : currentUserInfo,
      button: document.getElementById('btnTrainExcel') };
    var pickRes = await window.api.ml.pickExcelFile(processCode);
    if (!_mlExcelCurrent(ticket)) return;
    if (!pickRes || !pickRes.ok) {
      if (pickRes && pickRes.error && pickRes.error !== '用户取消选择') {
        showToast(gwApiErr(pickRes, t('未知错误')), 'error');
      }
      return;
    }
    var filePath = pickRes.file_path;

    // Q3：训练前先做只读预检（列匹配 / 行有效性 / 池内重复），弹统计确认卡再训。
    showProgress(t('校验 Excel 数据…'));
    var v = null;
    try { v = await window.api.ml.validateExcel(filePath, processCode); } catch (e) { v = null; }
    hideProgress();
    if (!_mlExcelCurrent(ticket)) {
      showToast(t('工艺已变更，请重新选择并预检 Excel。'), 'warning');
      return;
    }
    if (!v || !v.ok) {
      showToast(gwApiErr(v, t('Excel 预检未通过，不能启动训练。')), 'error');
      return;
    }
    var ready = v.enough === true && Number.isSafeInteger(v.trainable) && v.trainable >= 5 && v.process_code === processCode && !!v.preflight_token;
    if (ready) _mlPendingExcel = Object.assign(ticket, { path: filePath, token: v.preflight_token });

    // 渲染预检统计卡
    var warnHtml = '';
    if (!ready && !(v.trainable < 5)) warnHtml += '<p role="alert">' + escapeHtml(t('预检未通过。请检查工艺模板，确保每个目标至少有 5 条可用数据。')) + '</p>';
    if (v.trainable < 5) {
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
      '<div style="font-weight:600;margin-bottom:8px">' + escapeHtml(t('研发训练工艺：{process}', { process: processLabel })) + '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:8px;word-break:break-all">' + escapeHtml(filePath) + '</div>' +
      _row(t('总数据行'), v.total) +
      _row(t('可训练样本（含特征+标签）'), v.trainable, v.enough ? 'var(--success,#10B981)' : 'var(--danger,#F43F5E)') +
      _row(t('列匹配'), t('特征 {f} 列 · 标签 {l} 列', { f: (v.feat_cols || []).length, l: (v.label_cols || []).length })) +
      _row(t('文件内重复行'), v.dup_in_file, v.dup_in_file > 0 ? 'var(--warning,#F59E0B)' : null) +
      '<p>' + escapeHtml(t('仅评估本次数据并登记研发指标，不加入训练池，不替换当前模型。')) + '</p>' +
      warnHtml;

    var footer =
      '<button class="btn btn-outline btn-sm" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button>&nbsp;' +
      (ready
        ? '<button class="btn btn-primary btn-sm" ' + gwAction('ml.confirmExcelTrain') + '>' + t('确认并开始训练') + '</button>'
        : '<button class="btn btn-primary btn-sm" disabled style="opacity:.5;cursor:not-allowed">' + t('确认并开始训练') + '</button>');
    showModal(icon('chart',{size:16}) + ' ' + t('训练数据预检'), body, footer);
  } catch (e) {
    hideProgress();
    showToast(t('文件选择失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// 只从已通过的预检确认卡发起；受控档复用操作二次验证，工艺切换使确认失效。
window._mlExecExcelTrain = async function(preflight) {
  if (!preflight || !_mlExcelCurrent(preflight)) {
    showToast(t('工艺已变更，请重新选择并预检 Excel。'), 'warning');
    return;
  }
  var capToken = await requestCapabilityToken('ml:trainFromExcel', t('确认使用已预检数据进行本地研发训练'));
  if (!capToken) return;
  if (!_mlExcelCurrent(preflight)) {
    showToast(t('工艺已变更，请重新选择并预检 Excel。'), 'warning');
    return;
  }
  var btn = document.getElementById('btnTrainExcel');
  _mlSetTrainingLock(true);
  if (btn) btn.textContent = t('训练中…');
  showProgress(t('启动本地研发评估'));
  updateProgress(15, t('解析 Excel 数据…'));
  try {
    var res = await window.api.ml.trainFromExcel(preflight.path, preflight.processCode, preflight.token, capToken);
    updateProgress(60, t('提交训练任务…'));
    if (!_mlExcelCurrent(preflight)) { hideProgress(); _mlSetTrainingLock(false); return; }
    if (res && res.ok === true && res.process_code === preflight.processCode &&
        typeof res.training_run_id === 'string' && res.training_run_id && res.purpose === 'RESEARCH') {
      hideProgress();
      showToast(t('研发任务已受理，结果以本次收据为准。'), 'success');
      if (mlTrainStatusTimer) clearInterval(mlTrainStatusTimer);
      mlTrainStatusTimer = setInterval(mlRefreshTrainStatus, 2000);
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
  if (!_mlLifecycleAdmin() || !_mlCurrentProcessCode) { showToast(t('请先选择有权维护的工艺。'),'error'); return; }
  var code = _mlCurrentProcessCode, actor = currentUserInfo;
  showConfirmModal(t('将清空工艺 {code} 的训练池并停用该工艺模型，不影响其他工艺。确认继续？', {code:code}), async function() {
    if (!_mlLifecycleAdmin() || currentUserInfo !== actor || code !== _mlCurrentProcessCode) {
      showToast(t('工艺或账号已变化，请重新确认。'),'error'); return;
    }
    var btn = document.getElementById('btnClearData');
    if (btn) { btn.disabled = true; btn.textContent = t('清空中…'); }
    try {
      var res = await window.api.ml.clearData(code);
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

function _mlValidationModeLabel(mode) {
  var labels = { random_kfold: '随机 K 折', kfold_random: '随机 K 折', group_batch: '按批次/组留出', time_rolling: '按时间滚动', time_rolling_batch: '按时间滚动并隔离批次', mixed: '多种口径' };
  return t(Object.prototype.hasOwnProperty.call(labels,mode) ? labels[mode] : '未留存');
}

function _mlValidationDescription(config) {
  config = config || {};
  var mode = config.mode;
  if (mode === 'mixed' || mode === 'unknown' || !mode) return t('请按各目标核对验证口径，不可按同一口径推断。');
  if (mode === 'group_batch') return t('按批次/组留出：同一组不会同时进入训练和验证，可降低同批次泄露；这不自动证明跨时间泛化。');
  if (mode === 'time_rolling') return t('按时间滚动：后续时间窗口只用于评估，避免未来数据泄漏；时间字段必须真实存在且可排序。');
  if (mode === 'time_rolling_batch') return t('按时间滚动并隔离生产批次：训练只用更早且完整结束的批次，验证使用后续批次；必须提供真实时间字段。');
  if (mode === 'random_kfold' || mode === 'kfold_random') return t('随机 K 折：仅反映随机重采样表现，不能证明跨批次或未来时间仍然可信。');
  return t('请按各目标核对验证口径，不可按同一口径推断。');
}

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
      var r2 = _mlMetricNumber(v.avg_r2);
      var r2Color = r2 === null ? 'var(--text-muted)' : r2 >= 0.9 ? 'var(--success)' : (r2 >= 0.7 ? 'var(--warning)' : 'var(--danger)');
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
        '<td><span class="tag">' + escapeHtml(_mlTrainingSourceLabel(v.source)) + '</span></td>' +
        '<td class="mono-num">' + escapeHtml(v.sample_count) + '</td>' +
        '<td class="mono-num">' + escapeHtml(v.target_count) + '</td>' +
        '<td class="mono-num" style="font-weight:600;color:' + r2Color + '">' + (r2 === null ? '—' : r2.toFixed(4)) + '</td>' +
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
    html += '<div><span style="color:var(--text-muted)">' + t('数据来源') + '</span><br>' + escapeHtml(_mlTrainingSourceLabel(s.source)) + '</div>';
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
        mae: w.mae, precision: w.mae_precision,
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
        { key: 'mae', label: 'MAE', mono: true, render: function(r) { return r.available ? escapeHtml(_mlMetricMeasure(r.target,r.mae,r.precision)) : escapeHtml(t('样本不足')); } },
        { key: 'r2', label: 'R²', mono: true, render: function(r) { return r.available ? (_mlMetricNumber(r.r2) === null ? '—' : fmtNum(r.r2, { decimals: 4 })) : escapeHtml(t('样本不足')); } }
      ],
      rows: rows,
      opts: { minWidth: 520 }
    });
}

// ── 从任务操作按钮进入其他页面 ─────────────────────────────────────────────────
window.openTaskDataEditor = function(taskId) {
  currentEditTaskId = taskId;
  switchPage('page-task-data-editor');
};

// V6.8 S5-3：openContextView 已迁往 page-context-view.js（上下文预览不再单独成页，改开证据抽屉）。

// UI-5: leave_ 生命周期钩子 — 离开 ML 监控页时清理轮询定时器
window['leave_page-ml-monitor'] = function() {
  ++_mlGovernanceRequest;
  _mlDecisionView = null;
  ++_mlExcelRevision;
  ++_mlCardSequence;
  _mlPendingExcel = null;
  if (mlTrainStatusTimer) { clearInterval(mlTrainStatusTimer); mlTrainStatusTimer = null; }
};

// B4: 状态记忆
window['getPageState_page-ml-monitor'] = function() {
  return { tab: mlMonitorTab };
};
window['applyPageState_page-ml-monitor'] = function(s) {
  if (!s) return;
  if (s.tab) { mlMonitorTab = _mlNormalizeTab(s.tab); }   // R18：旧页面状态里的研究页签回到模型门
  renderMLMonitor();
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
function _mlGovernanceStatusLabel(status) { return ({ candidate: t('候选'), validated: t('技术验证完成'), approved: t('已人工批准'), active: t('登记为已激活'), retired: t('已退役') })[status] || String(status || '-'); }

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
    : row.registrable === true && _mlLifecycleAdmin()
      ? '<button class="btn btn-primary btn-xs" ' + gwAction('ml.registerCandidate', row.id) + '>' + t('注册为候选模型') + '</button>'
      : '<span class="tag tag-warning">' + escapeHtml(t('不可注册')) + '</span>';
  var reason = (!registered && row.blocked_reason)
    ? '<div style="margin-top:6px;color:var(--danger);font-size:calc(11px * var(--font-scale))">' + escapeHtml(t('注册闸：') + row.blocked_reason) + '</div>'
    : '';
  return '<div style="border:1px solid var(--border);border-radius:var(--radius-sm);padding:10px;margin-bottom:8px">' +
    '<div style="display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap">' +
      '<div><b class="mono">' + escapeHtml(row.training_run_id || ('#' + row.id)) + '</b>' +
        '<div style="margin-top:4px;color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' +
          escapeHtml(t('工艺：') + _mlProcessName(row.process_code) + ' · ' + t('收据状态：') + _mlReceiptStatusLabel(row.status)
            + ' · ' + formatUtcDate(row.created_at)) +
        '</div>' +
      '</div>' + right +
    '</div>' + reason +
  '</div>';
}

var _mlRegistrationView = null;
function _mlRegistrationMatches(res, receipt) {
  var row = res && res.data;
  return !!(res && res.ok === true && !('error' in res) && !('errorCode' in res) && !('errorMsg' in res) &&
    row && !Array.isArray(row) && Number.isSafeInteger(row.id) && row.id > 0 &&
    row.process_code === receipt.process_code && row.training_run_evidence_id === receipt.id &&
    row.training_run_id === receipt.training_run_id && typeof row.model_version === 'string' && row.model_version.trim() &&
    typeof row.dataset_sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.dataset_sha256) &&
    typeof row.evidence_sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.evidence_sha256) &&
    ['candidate','validated','approved','active','retired'].indexOf(row.status) >= 0);
}

window.mlRegisterCandidate = async function(trainingRunEvidenceId, button) {
  var id = trainingRunEvidenceId, view = _mlRegistrationView;
  if (typeof id === 'string' && /^[1-9]\d*$/.test(id)) id = Number(id);
  if (!Number.isSafeInteger(id) || id <= 0 || !view || !button || button.disabled) return;
  function current() {
    return _mlRegistrationView === view && view.current() && _mlLifecycleAdmin() &&
      currentPage === 'page-ml-monitor' && mlMonitorTab === 'governance' && view.root.contains(button);
  }
  if (!current() || view.pending.has(id)) return;
  var receipt = view.rows.find(function(row) { return row.id === id; });
  if (!receipt || receipt.registrable !== true || receipt.registered_model_id != null ||
      typeof receipt.training_run_id !== 'string' || !receipt.training_run_id.trim()) return;
  // A missing or malformed receipt is not permission to resend. Require a fresh list.
  view.pending.add(id);
  button.disabled = true;
  var unknown = t('未确认候选登记结果，请先刷新训练收据列表核对。');
  try {
    var res = await window.api.modelRegistry.registerCandidate(id);
    if (!current()) return;
    if (res && res.ok === false) {
      showToast(gwApiErr(res,t('注册候选模型失败')), 'error');
      view.pending.delete(id); button.disabled = false;
      return;
    }
    if (!_mlRegistrationMatches(res, receipt)) { showToast(unknown,'warning'); return; }
    // The service can return an existing row on an idempotent retry.
    showToast(t('已核对该训练收据的注册记录。'), 'success');
    mlRefreshModelGovernance();
  } catch (_) {
    if (current()) showToast(unknown,'warning');
  }
};

// 只描述登记与最近一次资格快照。页面不作运行许可或生产资格裁决。
var _mlGovernanceRequest = 0;
var _mlDecisionView = null;
window.mlRefreshModelGovernance = async function() {
  var request = ++_mlGovernanceRequest, code = _mlCurrentProcessCode;
  _mlRegistrationView = null;
  _mlDecisionView = null;
  var actor = typeof currentUserInfo === 'undefined' ? null : currentUserInfo;
  var actorId = actor && actor.id;
  var el = document.getElementById('mlGovernanceList');
  _mlGovernanceRows = [];
  if (!el) return;
  function current() {
    return request === _mlGovernanceRequest && code === _mlCurrentProcessCode &&
      actor === (typeof currentUserInfo === 'undefined' ? null : currentUserInfo) &&
      (!actor || actorId === actor.id) && document.getElementById('mlGovernanceList') === el;
  }
  function scoped(result) {
    var seen = new Set();
    return result && result.ok === true && Array.isArray(result.data) && result.data.every(function(row) {
      if (!row || !Number.isSafeInteger(row.id) || row.id <= 0 || seen.has(row.id) ||
          typeof row.process_code !== 'string' || !row.process_code.trim() || (code && row.process_code !== code)) return false;
      seen.add(row.id);
      return true;
    });
  }
  el.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  try {
    var receiptsRes;
    try { receiptsRes = await window.api.modelRegistry.listTrainingReceipts({ processCode: code || undefined, limit: 10 }); }
    catch (_) { receiptsRes = null; }
    if (!current()) return;
    var receipts = scoped(receiptsRes) ? receiptsRes.data : null;
    var receiptsHtml = '<section style="margin-bottom:16px">' +
      '<h4 style="margin:0 0 8px;font-size:calc(13px * var(--font-scale))">' + t('训练收据（注册入口）') + '</h4>' +
      (receipts === null
        ? '<p style="color:var(--danger)">' + escapeHtml(t('训练收据读取失败：') + t('请刷新重试')) + '</p>'
        : receipts.length ? receipts.map(_mlReceiptRow).join('')
        : '<p style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + t('当前工艺还没有训练收据。先完成一次正式训练，收据会出现在这里并可注册为候选模型。') + '</p>') +
    '</section>';
    var registryRes = await window.api.modelRegistry.list(code || undefined);
    if (!current()) return;
    if (!scoped(registryRes)) throw new Error(t('读取模型注册表失败'));
    var rows = registryRes.data;
    var qualificationRes = rows.length ? await window.api.modelQualification.listLatest(rows.map(function(row) { return row.id; })) : { ok: true, data: {} };
    if (!current()) return;
    var qualifications = qualificationRes && qualificationRes.data;
    if (!qualificationRes || qualificationRes.ok !== true || !qualifications || typeof qualifications !== 'object' ||
        Array.isArray(qualifications) || rows.some(function(row) {
          var record = qualifications[row.id];
          return !Object.prototype.hasOwnProperty.call(qualifications, row.id) ||
            (record !== null && (!record || record.model_registry_id !== row.id));
        })) throw new Error(t('读取资格记录失败'));
    // V6.7 J53：资格进度与资格结论一起取——否则「不合格」旁边永远没有「还差多少」。
    var progress = rows.length ? await _mlLoadReadinessProgress(rows.map(function (row) { return row.id; })) : { data: {}, errors: {} };
    if (!current()) return;
    if (receipts && actor && Number.isSafeInteger(actorId) && actorId > 0 && _mlLifecycleAdmin()) {
      _mlRegistrationView = { root:el, current:current, pending:new Set(), rows:receipts };
    }
    if (!rows.length) { el.innerHTML = receiptsHtml + '<div class="empty-state" style="padding:24px"><p>' + t('当前工艺暂无已注册训练模型') + '</p><p style="color:var(--text-muted)">' + t('把上面的训练收据注册为候选模型后，它会在此处进入验证、审批和激活流程。') + '</p></div>'; return; }
    var activeByProcess = new Map();
    rows.forEach(function(row) {
      if (row.status === 'active') activeByProcess.set(row.process_code, (activeByProcess.get(row.process_code) || 0) + 1);
    });
    var html = receiptsHtml + rows.map(function(row) {
      var q = qualifications[row.id] || null;
      var gates = q && q.gate_results ? q.gate_results : {};
      var qualified = !!(q && q.qualification_status === 'QUALIFIED' && q.engineering_complete === true &&
        q.evidence_complete === true && gates.DATA === true && gates.TIME_HOLDOUT === true &&
        gates.BATCH_HOLDOUT === true && gates.OOD === true && gates.ENGINEERING_TOLERANCE === true &&
        Array.isArray(q.missing_evidence) && q.missing_evidence.length === 0 &&
        gates.SHADOW === true && gates.D1_BACKTEST === true && gates.D1_FORMAL === true &&
        (row.status !== 'active' || activeByProcess.get(row.process_code) === 1) &&
        (!Object.prototype.hasOwnProperty.call(gates, 'CURRENT_SHADOW') || gates.CURRENT_SHADOW === true));
      var registryOk = _mlRegistryStatusOk(row.status);
      var formalOk = registryOk && qualified && row.status === 'active';
      var productionStatus = formalOk ? 'CONDITIONAL' : row.status === 'candidate' ? 'EXPERIMENTAL' : 'BLOCKED';
      var badgeLabel = formalOk ? t('最近评估合格，使用时须复核') : row.status === 'approved' ? t('已批准，未激活') :
        row.status === 'retired' ? t('已退役') : !q ? t('尚未评估') : t('尚未满足正式建议模型门');
      var snapshotLabel = q && q.qualification_status === 'QUALIFIED' && !qualified
        ? t('资格证据不完整') : q ? _mlQualificationLabel(q.qualification_status) : t('尚未评估');
      var details = progress.data[row.id];
      var sameModel = details && details.model_registry_id === row.id && details.process_code === row.process_code;
      var gateRows = [
        _mlGovernanceGate('注册候选存在', true, row.model_version),
        _mlGovernanceGate('训练证据哈希', !!row.evidence_sha256, row.evidence_sha256 ? String(row.evidence_sha256).slice(0, 12) + '…' : t('缺失')),
        _mlGovernanceGate('技术验证', ['validated', 'approved', 'active'].indexOf(row.status) >= 0, _mlGovernanceStatusLabel(row.status)),
        _mlGovernanceGate('数据资格', gates.DATA === true), _mlGovernanceGate('时间外验证', gates.TIME_HOLDOUT === true),
        _mlGovernanceGate('批次外验证', gates.BATCH_HOLDOUT === true), _mlGovernanceGate('OOD 覆盖', gates.OOD === true),
        _mlGovernanceGate('工程精度', gates.ENGINEERING_TOLERANCE === true), _mlGovernanceGate('Shadow 结果', gates.SHADOW === true),
        _mlGovernanceGate('正式资格 Qualified', qualified, snapshotLabel),
        _mlGovernanceGate('注册表批准或激活', registryOk, _mlGovernanceStatusLabel(row.status)),
      ].join('');
      var actions = '<button class="btn btn-outline btn-xs" ' + gwAction('ml.freezeThresholds', row.id) + '>' + t('预声明门槛') + '</button>';
      actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.startQualification', row.id) + '>' + t('发起资格评估') + '</button>';
      if (row.status === 'candidate') actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.registryValidate', row.id) + '>' + t('标记技术验证') + '</button>';
      if (row.status === 'validated') actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.registryApprove', row.id) + '>' + t('申请人工批准') + '</button>';
      if (row.status === 'approved') actions += '<button class="btn btn-primary btn-xs" ' + gwAction('ml.registryActivate', row.id) + '>' + t('激活正式版本') + '</button>';
      actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.showModelCard', row.id) + '>' + t('查看模型卡') + '</button>';
      if (_mlLifecycleAdmin()) actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.recordValidationRun', row.id, row.process_code) + '>' + t('登记验证记录') + '</button>';
      if (_mlLifecycleAdmin()) actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.listValidationRuns', row.id) + '>' + t('查看验证记录') + '</button>';
      if (_mlLifecycleAdmin()) actions += '<button class="btn btn-outline btn-xs" ' + gwAction('ml.predictionLedger', row.id) + '>' + t('预测台账') + '</button>';
      return '<section style="border:1px solid var(--border);border-radius:var(--radius-md);padding:14px;margin-bottom:12px">' +
        '<div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap"><div><b class="mono">' + escapeHtml(row.model_version || ('#' + row.id)) + '</b><div style="margin-top:4px;color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('工艺：')) + escapeHtml(_mlProcessName(row.process_code)) + ' · ' + escapeHtml(t('注册状态：')) + escapeHtml(_mlGovernanceStatusLabel(row.status)) + '</div></div>' + productionStatusBadge(productionStatus, badgeLabel) + '</div>' +
        _mlSelfReviewNote(row) +
        '<ol style="columns:2;min-width:280px;margin:12px 0;padding-left:18px;font-size:calc(12px * var(--font-scale))">' + gateRows + '</ol>' +
        _mlReadinessProgressHtml(sameModel ? details : null, sameModel ? null : progress.errors[row.id] || t('读取资格记录失败')) +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' + actions + '</div></section>';
    }).join('');
    if (!current()) return;
    el.innerHTML = html;
    _mlGovernanceRows = rows;
    if (actor && Number.isSafeInteger(actorId) && actorId > 0 && _mlLifecycleAdmin()) {
      var records = new Map();
      rows.forEach(function(row) {
        records.set(row.id, {row:row, source:{
          id:row.id, process_code:row.process_code, status:row.status, model_version:row.model_version,
          training_run_id:row.training_run_id, training_run_evidence_id:row.training_run_evidence_id,
          dataset_sha256:row.dataset_sha256, evidence_sha256:row.evidence_sha256,
          validated_by_user_id:row.validated_by_user_id, validated_at:row.validated_at,
          approved_by_user_id:row.approved_by_user_id, approved_at:row.approved_at, approval_note:row.approval_note
        }});
      });
      _mlDecisionView = {root:el, current:current, actorId:actorId, pending:new Set(), records:records};
    }
  } catch (e) {
    if (!current()) return;
    el.innerHTML = '<div class="empty-state" style="padding:20px"><p>' + escapeHtml(t('模型治理加载失败：') + ((e && e.message) || t('请刷新重试'))) + '</p></div>';
  }
};

/**
 * R13（2026-09-28 负责人裁定，R12 推广到模型治理）：单机产品不设第二审批人——训练者本人可验证 / 批准 / 激活，
 * 但必须在界面如实标出，不让单人完成的晋级看起来像经过了第二人复核。步骤来自服务端 self_review_steps。
 */
function _mlSelfReviewNote(row) {
  var steps = row && Array.isArray(row.self_review_steps) ? row.self_review_steps : [];
  if (!steps.length) return '';
  var names = { validate: t('技术验证'), approve: t('批准'), activate: t('激活') };
  var list = steps.map(function (step) { return names[step] || step; }).join('、');
  return '<div class="tag tag-warning" style="display:inline-block;margin-top:8px">' + escapeHtml(t('本人复核（单机，未经第二人）') + '：' + list) + '</div>';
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
 * J41/Q204：任务分析可另记手工备忘，影子只读。两者不混用，手工数不作模型证据。
 */
var _mlLedgerSeq = 0, _mlManualIds = new Set();
var _mlMemoView = null;
window.mlPredictionLedger = async function(modelId, selected) {
  if (!_mlLifecycleAdmin()) return;
  var row = _mlModelRow(modelId);
  var purpose = selected === 'SHADOW' ? 'SHADOW' : 'ANALYSIS';
  if (!row || !row.process_code || !Number.isSafeInteger(Number(modelId))) return;
  var seq = ++_mlLedgerSeq, actor = currentUserInfo, shadow = purpose === 'SHADOW';
  var actorId = actor.id, request = _mlGovernanceRequest, code = _mlCurrentProcessCode;
  var root = document.getElementById('mlGovernanceList');
  var modalVersion = typeof _capModalVersion === 'number' ? _capModalVersion : null;
  var origin = typeof _capOpenModal === 'function' ? _capOpenModal() : null;
  _mlMemoView = null;
  window._mlLedgerModelId = null;
  _mlManualIds = new Set();
  function sameView() {
    return _mlLedgerSeq === seq && _mlLifecycleAdmin() && actor === currentUserInfo && actor.id === actorId &&
      _mlModelRow(modelId) === row && _mlGovernanceRequest === request && _mlCurrentProcessCode === code &&
      document.getElementById('mlGovernanceList') === root &&
      (!root || (currentPage === 'page-ml-monitor' && mlMonitorTab === 'governance'));
  }
  function current() {
    return sameView() && (modalVersion === null || (_capModalVersion === modalVersion && _capOpenModal() === origin));
  }
  var listRes = null, covRes = null;
  try { listRes = await window.api.predictionObservation.listByModel(Number(modelId),50,purpose); } catch (_) { listRes = null; }
  if (!current()) return;
  if (!listRes || listRes.ok !== true || !Array.isArray(listRes.data) ||
      listRes.data.some(function(r) { return !r || r.model_registry_id !== Number(modelId) || r.purpose !== purpose; })) {
    closeModal();
    showToast(gwApiErr(listRes,t('台账读取失败，请重试。')), 'error');
    return;
  }
  try { covRes = await window.api.predictionObservation.coverage(Number(modelId),undefined,purpose); } catch (_) { covRes = null; }
  if (!current()) return;
  if (covRes && covRes.errorCode === 'UNAUTHORIZED') {
    closeModal();
    showToast(t('无法确认当前模型的读取权限。'),'error');
    return;
  }
  var rows = listRes.data;
  var cov = covRes && covRes.ok === true && covRes.data ? covRes.data : null;
  var targets = [], batches = [], batchFailed = false;
  if (!shadow) {
    try {
      var cfg = await window.api.modelQualification.activeThresholds(Number(modelId));
      if (cfg && cfg.ok && cfg.data && cfg.data.thresholds && Array.isArray(cfg.data.thresholds.target_fields))
        targets = cfg.data.thresholds.target_fields;
    } catch (_) { targets = []; }
    if (!current()) return;
    try {
      var bRes = await window.api.batchLineage.list(row.process_code);
      var bRows = bRes && bRes.ok !== false && bRes.data ? (Array.isArray(bRes.data) ? bRes.data : (bRes.data.rows || bRes.data.items)) : null;
      batchFailed = !Array.isArray(bRows);
      if (!batchFailed) batches = bRows.filter(function(b) { return b.process_code === row.process_code; });
    } catch (_) { batchFailed = true; }
  }

  var covLine = cov
    ? t('已核验 {done} 条；带区间 {withInterval} 条；区间覆盖率 {coverage}', {
      done: cov.total, withInterval: cov.with_interval,
      coverage: (cov.coverage == null ? t('暂不可算') : (Math.round(cov.coverage * 1000) / 10) + '%'),
    })
    : t('覆盖率读取失败');

  // ⚠ 行模板与 <thead> 必须靠在一起：table-align-check 按「表头组 ↔ 相邻 td 组」配对，
  //   两者相隔超过 2500 字符就配不上，这张表的表头对齐从此无人看守（原先隔了 3735）。
  //   它只服务本弹层，就近定义即可——不是为过门去调那个上限（那个上限只降不升）。
  function _mlPredictionRowHtml(row) {
    var lo = row.predicted_lower, hi = row.predicted_upper;
    var interval = lo != null && hi != null ? escapeHtml(String(lo) + ' ~ ' + String(hi))
      : lo != null ? escapeHtml(t('仅下界') + ' ' + lo)
      : hi != null ? escapeHtml(t('仅上界') + ' ' + hi) : escapeHtml(t('无区间'));
    var manual = !shadow && row.data_origin === 'TEST_MANUAL';
    var actual = row.actual_value != null
      ? escapeHtml(String(row.actual_value)) + (row.error_percent != null
        ? '<span style="color:var(--text-muted)">（' + escapeHtml(t('误差') + ' ' + Math.round(row.error_percent * 100) / 100 + '%') + '）</span>' : '')
      : manual ? '<button class="btn btn-outline btn-xs" ' + gwAction('ml.fillActual', row.id) + '>' + t('补充手工备忘') + '</button>'
      : escapeHtml(t('暂无实测'));
    return '<tr>' +
      '<td style="padding:4px 8px;font-size:calc(11px * var(--font-scale))">' + _mlFieldLabel(row.target_field_code) + (manual ? ' · ' + escapeHtml(t('手工备忘')) : '') + '</td>' +
      '<td style="padding:4px 8px;font-size:calc(11px * var(--font-scale))">' + escapeHtml(row.predicted_value == null ? '—' : String(row.predicted_value)) + '</td>' +
      '<td style="padding:4px 8px;font-size:calc(11px * var(--font-scale))">' + interval + '</td>' +
      '<td style="padding:4px 8px;font-size:calc(11px * var(--font-scale))">' + actual + '</td>' +
      '<td style="padding:4px 8px;font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(formatUtcDate(row.created_at)) + '</td>' +
    '</tr>';
  }

  // V6.7 J53：台账弹层里也要看得见缺口——「登记了一条」之后最该知道的就是「还差多少条」。
  if (!current()) return;
  var ledgerProgress = await _mlLoadReadinessProgress([modelId]);
  if (!current()) return;
  window._mlLedgerModelId = shadow ? null : modelId;
  _mlManualIds = new Set(rows.filter(function(r) { return !shadow && r.data_origin === 'TEST_MANUAL' && r.actual_value == null; }).map(function(r) { return r.id; }));

  var body = '<div style="line-height:1.6">' +
    '<p style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale))">' +
      escapeHtml(shadow ? t('影子核对只读，未核验实绩不计入覆盖率。') : t('手工备忘不作为模型资格或覆盖率证据。')) + '</p>' +
    '<p>' + escapeHtml(shadow ? t('影子核对') : t('任务分析')) + ' · ' + escapeHtml(_mlProcessName(row.process_code)) +
    ' <button class="btn btn-outline btn-xs" ' + gwAction('ml.ledgerPurpose',modelId,shadow ? 'ANALYSIS' : 'SHADOW') + '>' +
    escapeHtml(shadow ? t('查看任务分析') : t('查看影子核对')) + '</button></p>' +
    '<p style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + escapeHtml(covLine) + '</p>' +
    _mlReadinessProgressHtml(ledgerProgress.data[modelId] || null, ledgerProgress.errors[modelId] || null) +
    (shadow ? '' :
    '<div style="border:1px solid var(--border);border-radius:var(--radius-sm);padding:10px;margin:10px 0">' +
      '<div style="font-size:calc(12px * var(--font-scale));margin-bottom:6px">' + escapeHtml(t('登记手工备忘（不作资格证据）')) + '</div>' +
      gwField({ label: t('目标字段'), control: gwSelect({ id: 'mlPredTarget', placeholder: t('请选择目标字段'),
        options: targets.map(function(x) { return { value: x, label: _mlFieldText(x) }; }) }) }) +
      (batchFailed ? '<p>' + escapeHtml(t('批次读取失败，不能核实关联。')) + '</p>' : '') +
    gwField({ label: t('生产批次（可留空）'), control: gwSelect({ id: 'mlPredBatch', placeholder: t('不绑定批次'),
        options: batches.map(function(b) { return { value: String(b.id || ''), label: String(b.batch_no || b.id || '') }; }).filter(function(o) { return o.value; }) }) }) +
      '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">' +
        '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('预测值')) + '<input type="number" step="any" id="mlPredValue" class="gw-input" style="width:100%"></label>' +
        '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('区间下界')) + '<input type="number" step="any" id="mlPredLower" class="gw-input" style="width:100%"></label>' +
        '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('区间上界')) + '<input type="number" step="any" id="mlPredUpper" class="gw-input" style="width:100%"></label>' +
      '</div>' +
      '<button class="btn btn-primary btn-sm" style="margin-top:8px" ' + gwAction('ml.submitPrediction', modelId) + '>' + t('登记备忘') + '</button>' +
    '</div>') +
    (rows.length
      ? '<div style="max-height:260px;overflow:auto"><table class="data-table" style="width:100%"><thead><tr>' +
        '<th>' + t('目标') + '</th><th>' + t('预测值') + '</th><th>' + t('区间') + '</th><th>' + t('实绩') + '</th><th>' + t('登记时间') + '</th>' +
        '</tr></thead><tbody>' + rows.map(_mlPredictionRowHtml).join('') + '</tbody></table></div>'
      : '<p style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('这个模型还没有预测台账记录。')) + '</p>') +
  '</div>';
  showModal(t('预测台账'), body, '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('关闭') + '</button>', true);
  if (!shadow && root && _capOpenModal()) {
    var dialog = _capOpenModal();
    _mlMemoView = { model: Number(modelId), dialog: dialog, rows: rows, same: sameView, busy: false };
    if (dialog.addEventListener) dialog.addEventListener('close', function() {
      if (_mlMemoView && _mlMemoView.dialog === dialog) _mlMemoView = null;
    }, {once:true});
  }
};

function _mlMemoActive(view) {
  return view && !view.busy && view.dialog === _capOpenModal() && view.same() &&
    Number(window._mlLedgerModelId) === view.model && view.model > 0;
}

// The password prompt may replace the ledger. While awaiting the receipt, do not
// replace a different dialog, revive a closed view or confirm changed input.
async function _mlMemoSubmit(view, prior, values, unchanged) {
  if (view.busy || !view.same()) return;
  view.busy = true;
  var filling = !!prior, sent = false, version, modal, result;
  var hint = filling ? t('手工备忘不参与正式覆盖率统计，请二次验证') : t('手工备忘会写入台账但不作资格证据，请二次验证');
  try {
    result = await withCapability('prediction.observation.edit', hint, function(token) {
      if (!view.same()) return null;
      version = _capModalVersion;
      modal = _capOpenModal();
      if (modal && (filling || modal !== view.dialog || !unchanged())) return null;
      sent = true;
      var input = Object.assign({capabilityToken:token}, values);
      return filling ? window.api.predictionObservation.recordActual(input) : window.api.predictionObservation.recordPrediction(input);
    });
  } catch (_) { result = null; }
  finally { view.busy = false; }
  if (!sent || !view.same() || version !== _capModalVersion || modal !== _capOpenModal() || (modal && !unchanged())) return;
  var receipt = result && result.ok === true && result.data, expected = prior || values;
  if (!receipt || typeof receipt.id !== 'string' || !receipt.id.trim() ||
      receipt.model_registry_id !== view.model || receipt.purpose !== 'ANALYSIS' || receipt.data_origin !== 'TEST_MANUAL' ||
      receipt.task_id !== (filling ? prior.task_id : null) || receipt.batch_id !== expected.batch_id ||
      receipt.target_field_code !== expected.target_field_code || receipt.predicted_value !== expected.predicted_value ||
      receipt.predicted_lower !== expected.predicted_lower || receipt.predicted_upper !== expected.predicted_upper ||
      (filling ? (receipt.id !== prior.id || receipt.actual_value !== values.actual_value || receipt.actual_capture_method !== 'MANUAL_NOTE')
               : (receipt.actual_value !== null || receipt.actual_capture_method !== 'UNKNOWN' ||
                  view.rows.some(function(r) { return r.id === receipt.id; })))) {
    var failure = t('手工备忘写入未确认，请先刷新台账核对，避免重复登记。');
    showToast(result && result.ok === false ? gwApiErr(result, failure) : failure, 'error');
    return;
  }
  showToast(filling ? t('手工备忘已补充') : t('手工备忘已登记'), 'success');
  return window.mlPredictionLedger(view.model);
}

window.mlSubmitPrediction = async function(modelId) {
  var view = _mlMemoView;
  if (!_mlMemoActive(view) || view.model !== Number(modelId)) return;
  var target = ((document.getElementById('mlPredTarget') || {}).value || '').trim();
  if (!target) { showToast(t('请选择目标字段'), 'error'); return; }
  var batch = ((document.getElementById('mlPredBatch') || {}).value || '').trim();
  var num = function(id) {
    var raw = ((document.getElementById(id) || {}).value || '').trim();
    if (!raw) return null;
    var v = _mlMetricNumber(raw);
    return v === null ? NaN : v;
  };
  var value = num('mlPredValue'); var lower = num('mlPredLower'); var upper = num('mlPredUpper');
  if (!Number.isFinite(value) || (lower !== null && !Number.isFinite(lower)) || (upper !== null && !Number.isFinite(upper))) {
    showToast(t('请填写有效预测值和区间。'),'error'); return;
  }
  if (lower != null && upper != null && lower > upper) { showToast(t('区间下界不能大于上界'), 'error'); return; }
  var ids = ['mlPredTarget','mlPredBatch','mlPredValue','mlPredLower','mlPredUpper'];
  var edits = ids.map(function(id){ return document.getElementById(id); });
  if (edits.some(function(el) { return !el; })) return;
  var raw = edits.map(function(el){ return el.value; });
  return _mlMemoSubmit(view, null, {
    model_registry_id:view.model, target_field_code:target, batch_id:batch || null,
    predicted_value:value, predicted_lower:lower, predicted_upper:upper,
  }, function() {
    return edits.every(function(el,i){ return document.getElementById(ids[i]) === el && el.value === raw[i]; });
  });
};

window.mlFillActual = function(observationId) {
  var view = _mlMemoView;
  if (!_mlMemoActive(view) || !_mlManualIds.has(observationId)) return;
  var matches = view.rows.filter(function(r){return r.id === observationId;});
  if (matches.length !== 1) return;
  var promptVersion;
  showPromptModal(t('填写该目标的实测值（来自化验或计量，写入后不可静默覆盖）'), t('实测值'), async function(raw) {
    if (!view.same() || _capModalVersion !== promptVersion || _capOpenModal() || !_mlManualIds.has(observationId)) return;
    var value = _mlMetricNumber(raw);
    if (!Number.isFinite(value)) { showToast(t('实测值必须是数值'), 'error'); return; }
    return _mlMemoSubmit(view, matches[0], {id:observationId,actual_value:value}, function(){return true;});
  });
  promptVersion = _capModalVersion;
};

// R14：「发起模型资格评估」已改为表单，见 ml-monitor/qualification-form.js

// Bind the decision to the exact registry row and rendered session. A registry
// receipt confirms only that transition, not qualification or production use.
function _mlDecisionTime(value) {
  // Registry writes use SQLite datetime('now'), in UTC.
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) return false;
  var iso = value.replace(' ', 'T') + '.000Z';
  var time = new Date(iso);
  return Number.isFinite(time.getTime()) && time.toISOString() === iso;
}
function _mlDecision(modelId, button, required) {
  var view = _mlDecisionView;
  if (!view || !button || button.disabled || !Number.isSafeInteger(modelId) || modelId <= 0 ||
      view.pending.has(modelId) || _capOpenModal()) return;
  var record = view.records.get(modelId);
  if (!record) return;
  var row = record.row, source = record.source;
  function current() {
    return _mlDecisionView === view && view.current() && _mlLifecycleAdmin() &&
      currentPage === 'page-ml-monitor' && mlMonitorTab === 'governance' && view.root.contains(button) &&
      _mlModelRow(modelId) === row && source.status === required &&
      Object.keys(source).every(function(k) { return source[k] === row[k]; });
  }
  if (!current()) return;
  var receipt = { id:source.training_run_evidence_id, training_run_id:source.training_run_id, process_code:source.process_code };
  var unknown = t('未确认保存结果，请重新打开核对后再操作。');
  if (!Number.isSafeInteger(receipt.id) || receipt.id <= 0 || typeof receipt.training_run_id !== 'string' ||
      !receipt.training_run_id.trim() || !_mlRegistrationMatches({ok:true,data:row}, receipt)) {
    showToast(t('原记录已变化，或不属于本次验证。请重新核对。'), 'warning');
    return;
  }
  async function submit(note, spec) {
    if (!current() || view.pending.has(modelId) || button.disabled || _capOpenModal()) return;
    view.pending.add(modelId);
    button.disabled = true;
    var sent = false;
    function retryable() {
      view.pending.delete(modelId);
      button.disabled = false;
    }
    try {
      var res = await spec.request(function() {
        if (!current() || _capOpenModal()) return false;
        sent = true;
        return true;
      });
      if (!current()) return;
      if (!sent) { retryable(); return; }
      if (res && res.ok === false) {
        showToast(gwApiErr(res,spec.failure), 'error');
        retryable();
        return;
      }
      var result = res && res.data;
      if (!_mlRegistrationMatches(res, receipt) || result.id !== modelId ||
          result.model_version !== source.model_version || result.dataset_sha256 !== source.dataset_sha256 ||
          result.evidence_sha256 !== source.evidence_sha256 || result.status !== spec.status ||
          result[spec.step + '_by_user_id'] !== view.actorId ||
          !_mlDecisionTime(result[spec.step + '_at']) ||
          (spec.status !== 'validated' && (result.validated_at !== source.validated_at ||
            result.validated_by_user_id !== source.validated_by_user_id)) ||
          (spec.status === 'approved' && result.approval_note !== note) ||
          (spec.status === 'active' && (result.approval_note !== source.approval_note ||
            result.approved_at !== source.approved_at || result.approved_by_user_id !== source.approved_by_user_id))) {
        showToast(unknown,'warning');
        return;
      }
      showToast(spec.success,'success');
      mlRefreshModelGovernance();
    } catch (_) {
      // Unknown write outcome: keep the old action locked until a fresh read.
      if (current()) {
        if (!sent) retryable();
        showToast(sent ? unknown : spec.failure, sent ? 'warning' : 'error');
      }
    }
  }
  return {submit:submit, current:current, label:source.process_code + ' · ' + source.model_version + ' · #' + modelId};
}

window.mlRegistryValidate = function(modelId, button) {
  var action = _mlDecision(modelId,button,'candidate');
  if (!action) return;
  return action.submit(null, {
    step:'validated',status:'validated',success:t('模型已进入技术验证完成状态'),failure:t('技术验证状态更新失败'),
    request:function(ready) { return ready() ? window.api.modelRegistry.validate(modelId) : null; }
  });
};

function _mlPromptDecision(modelId, button, approve) {
  var action = _mlDecision(modelId,button,approve ? 'validated' : 'approved');
  if (!action) return;
  var promptVersion;
  var hint = approve ? t('请填写人工批准意见。资格门未通过时，批准不会使模型获得正式建议资格。')
    : t('请填写激活说明。只有注册表已批准且资格为 Qualified 的模型才允许进入正式建议链。');
  showPromptModal(action.label + ' · ' + hint, approve ? t('批准意见') : t('激活说明'), function(raw) {
    var note = String(raw || '').trim();
    if (!note || !action.current() || promptVersion !== _capModalVersion) return;
    return action.submit(note, approve ? {
      step:'approved', status:'approved', success:t('模型已获人工批准'), failure:t('模型批准失败'),
      request:function(ready) {
        return withCapability('model.registry.approve', t('人工批准模型进入发布候选，请二次验证'), function(token) {
          return ready() ? window.api.modelRegistry.approve(modelId, note, token) : null;
        });
      }
    } : {
      step:'activated', status:'active', success:t('模型已激活'), failure:t('模型激活失败'),
      request:function(ready) {
        return withCapability('model.registry.activate', t('激活会替换当前工艺正式模型，请二次验证'), function(token) {
          return ready() ? window.api.modelRegistry.activate(modelId, note, token) : null;
        });
      }
    });
  });
  promptVersion = _capModalVersion;
}
window.mlRegistryApprove = function(modelId, button) { return _mlPromptDecision(modelId,button,true); };
window.mlRegistryActivate = function(modelId, button) { return _mlPromptDecision(modelId,button,false); };

function _mlCardNum(value) {
  if (!Number.isFinite(value)) return '—';
  var rounded = Number(value.toPrecision(10));
  return String(Number.isFinite(rounded) ? rounded : value);
}
function _mlWilliamsSvg(points, leverageThreshold, residualThreshold) {
  if (!Array.isArray(points) || !points.length ||
      !Number.isFinite(leverageThreshold) || leverageThreshold < 0 ||
      !Number.isFinite(residualThreshold) || residualThreshold <= 0 ||
      points.some(function(p) { return !p || !Number.isFinite(p.leverage) || p.leverage < 0 ||
        !Number.isFinite(p.standardized_residual); })) return '<p style="color:var(--text-muted)">' + escapeHtml(t('暂无独立评估点，未绘制 Williams 图')) + '</p>';
  var w = 330, h = 180, pad = 30, maxH = Math.max(leverageThreshold || 0, 0.0001, ...points.map(function(p) { return Number(p.leverage) || 0; })) * 1.15;
  var maxR = Math.max(residualThreshold || 3, 1, ...points.map(function(p) { return Math.abs(Number(p.standardized_residual) || 0); })) * 1.15;
  function x(v) { return pad + (w - pad * 2) * Math.max(0, Math.min(1, v / maxH)); }
  function y(v) { return h / 2 - (h / 2 - pad) * Math.max(-1, Math.min(1, v / maxR)); }
  var circles = points.map(function(p) { return '<circle cx="' + x(Number(p.leverage) || 0) + '" cy="' + y(Number(p.standardized_residual) || 0) + '" r="3" fill="var(--accent)" opacity="0.75"><title>' + escapeHtml(t('杠杆')) + ': ' + _mlCardNum(p.leverage) + ' · ' + escapeHtml(t('标准化残差')) + ': ' + _mlCardNum(p.standardized_residual) + '</title></circle>'; }).join('');
  return '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;max-width:330px;height:auto;border:1px solid var(--border);border-radius:var(--radius-sm)"><line x1="' + pad + '" y1="' + y(0) + '" x2="' + (w-pad) + '" y2="' + y(0) + '" stroke="var(--text-muted)"/><line x1="' + x(leverageThreshold) + '" y1="' + pad + '" x2="' + x(leverageThreshold) + '" y2="' + (h-pad) + '" stroke="var(--danger)" stroke-dasharray="4 3"/><line x1="' + pad + '" y1="' + y(residualThreshold) + '" x2="' + (w-pad) + '" y2="' + y(residualThreshold) + '" stroke="var(--danger)" stroke-dasharray="4 3"/><line x1="' + pad + '" y1="' + y(-residualThreshold) + '" x2="' + (w-pad) + '" y2="' + y(-residualThreshold) + '" stroke="var(--danger)" stroke-dasharray="4 3"/>' + circles + '</svg>';
}
// Do not turn malformed or inconsistent receipts into a green badge. The main process
// still owns both scoring and qualification; this check can only withhold a positive label.
function _mlCardBacktestConfirmed(d1, declared) {
  var targets = d1.targets;
  var cut = d1.min_interval_coverage;
  if (d1.passed !== true || !Array.isArray(d1.missing) || d1.missing.length ||
      !Number.isFinite(cut) || cut <= 0 || cut > 1 ||
      !declared || typeof declared !== 'object' || Array.isArray(declared) ||
      !targets || typeof targets !== 'object' || Array.isArray(targets)) return false;
  var keys = Object.keys(declared);
  return keys.length > 0 && keys.length === Object.keys(targets).length && keys.every(function(key) {
    if (!key.trim() || !Object.prototype.hasOwnProperty.call(targets, key)) return false;
    var item = targets[key];
    return item && item.passed === true && item.validation_available === true &&
      item.validation_mode === 'time_rolling_batch' && Array.isArray(item.missing) && !item.missing.length &&
      item.interval_coverage_threshold === cut && Number.isFinite(item.interval_coverage) &&
      item.interval_coverage >= cut && item.interval_coverage <= 1 &&
      [item.train_mean_skill_score, item.previous_value_skill_score].every(function(score) {
        return Number.isFinite(score) && score > 0 && score <= 1;
      });
  });
}
var _mlCardSequence = 0;
window.mlShowModelCard = async function(modelId) {
  var row = _mlModelRow(modelId);
  if (!_mlLifecycleAdmin() || !row || !Number.isSafeInteger(modelId) || modelId <= 0 ||
      (_mlCurrentProcessCode && _mlCurrentProcessCode !== row.process_code) ||
      currentPage !== 'page-ml-monitor' || mlMonitorTab !== 'governance' || _capOpenModal()) return;
  var actor = currentUserInfo, actorId = actor.id, request = ++_mlCardSequence;
  var modal = _capModalVersion, view = _mlGovernanceRequest, code = _mlCurrentProcessCode;
  var root = document.getElementById('mlGovernanceList');
  if (!root) return;
  var result;
  try { result = await window.api.modelRegistry.generateCard(modelId); } catch (_) { result = null; }
  if (request !== _mlCardSequence || !_mlLifecycleAdmin() || actor !== currentUserInfo || actor.id !== actorId ||
      view !== _mlGovernanceRequest || code !== _mlCurrentProcessCode || row !== _mlModelRow(modelId) ||
      currentPage !== 'page-ml-monitor' || mlMonitorTab !== 'governance' || modal !== _capModalVersion ||
      _capOpenModal() || document.getElementById('mlGovernanceList') !== root) return;
  if (!result || result.ok !== true) { showToast(t('生成模型卡失败'), 'error'); return; }
  var card = result.data || {}; var payload;
  try { payload = JSON.parse(card.card_json); } catch (_) { showToast(t('模型卡内容不可解析'), 'error'); return; }
  if (!payload || payload.card_type !== 'industrial_ml_model_card' || payload.schema_version !== 1 ||
      card.model_registry_id !== modelId || payload.model_registry_id !== modelId ||
      card.model_version !== row.model_version || payload.model_version !== row.model_version ||
      card.process_code !== row.process_code || !payload.applicable_process ||
      payload.applicable_process.process_code !== row.process_code || !payload.training ||
      payload.training.training_run_id !== row.training_run_id || payload.training.dataset_sha256 !== row.dataset_sha256 ||
      payload.evidence_sha256 !== row.evidence_sha256 ||
      [row.process_code,row.model_version,row.training_run_id,row.dataset_sha256,row.evidence_sha256].some(function(v) {
        return typeof v !== 'string' || !v.trim();
      })) {
    showToast(t('模型卡与当前登记信息不一致，请刷新后核对。'), 'error');
    return;
  }
  var evaluation = payload.model_card_evaluation || {}; var targets = evaluation.targets || {};
  var d1 = ((payload.validation || {}).d1_production_backtest) || { passed: false, missing: ['D1 回测证据缺失'], targets: {} };
  var d1Targets = d1.targets || {};
  var rate = function(value) {
    return Number.isFinite(value) && value >= 0 && value <= 1 ? _mlCardNum(value * 100) + '%' : '—';
  };
  var backtestMet = _mlCardBacktestConfirmed(d1, payload.training.target_ranges);
  var d1Html = '<section class="data-panel" style="margin-bottom:10px"><h4 style="margin-top:0">' + escapeHtml(t('本厂上岗回测')) + '</h4>' +
    '<p>' + escapeHtml(t('状态')) + '：' + escapeHtml(backtestMet ? t('满足') : d1.passed === false ? t('未满足') : t('回测结论未能核实')) + '</p>' +
    '<p class="text-sm">' + escapeHtml(t('回测满足不等于模型已获正式使用资格。')) + '</p>' +
    Object.keys(d1Targets).map(function(target) {
      var item = d1Targets[target] || {};
      var reasons = Array.isArray(item.missing) ? item.missing : [];
      return '<div style="border-top:1px solid var(--border);padding:8px 0"><b>' + _mlFieldLabel(target) + '</b>' +
        '<div>' + escapeHtml(t('验证口径')) + '：' + escapeHtml(item.validation_mode ? _mlValidationModeLabel(item.validation_mode) : t('未留存')) + '</div>' +
        '<div>' + escapeHtml(t('训练均值基准技能分')) + '：' + escapeHtml(_mlCardNum(item.train_mean_skill_score)) + ' · ' +
        escapeHtml(t('上一实测值基准技能分')) + '：' + escapeHtml(_mlCardNum(item.previous_value_skill_score)) + '</div>' +
        '<div>' + escapeHtml(t('经验区间覆盖率')) + '：' + escapeHtml(rate(item.interval_coverage)) + ' / ' + escapeHtml(t('负责人冻结下限')) + '：' + escapeHtml(rate(item.interval_coverage_threshold)) + '</div>' +
        (reasons.length ? '<div style="color:var(--danger)">' + escapeHtml(t('未通过原因：')) + escapeHtml(reasons.join('；')) + '</div>' : '') +
      '</div>';
    }).join('') +
    (Array.isArray(d1.missing) && d1.missing.length ? '<small style="color:var(--text-muted)">' + escapeHtml(d1.missing.join('；')) + '</small>' : '') + '</section>';
  var evaluationHtml = Object.keys(targets).map(function(target) {
    var row = targets[target] || {}; var skill = row.skill_score || {}; var coverage = row.interval_coverage || {}; var ratio = row.error_allowable_ratio || {}; var williams = row.williams || {};
    if (row.status === 'unavailable') return '<section class="data-panel" style="margin-bottom:10px"><b>' + _mlFieldLabel(target) + '</b><p style="color:var(--text-muted)">' + escapeHtml(row.reason || t('暂无可核验评估证据')) + '</p></section>';
    var regimes = coverage.by_regime ? Object.keys(coverage.by_regime).map(function(k) { var g = coverage.by_regime[k] || {}; return escapeHtml(k) + ': ' + _mlCardNum(g.coverage) + ' (n=' + _mlCardNum(g.n) + ')'; }).join(' · ') : t('不可用');
    return '<section class="data-panel" style="margin-bottom:10px"><h4 style="margin-top:0">' + _mlFieldLabel(target) + '</h4><div style="display:grid;grid-template-columns:repeat(3,minmax(130px,1fr));gap:8px"><div><b>' + escapeHtml(t('Skill Score')) + '</b><div class="mono-num">' + _mlCardNum(skill.value) + '</div><small>' + escapeHtml(t('模型 MAE / 基线 MAE')) + ': ' + _mlCardNum(skill.model_mae) + ' / ' + _mlCardNum(skill.baseline_mae) + '</small></div><div><b>' + escapeHtml(t('区间覆盖率')) + '</b><div class="mono-num">' + _mlCardNum(coverage.empirical_coverage) + '</div><small>' + regimes + '</small></div><div><b>' + escapeHtml(t('误差/允许偏差')) + '</b><div class="mono-num">' + _mlCardNum(ratio.ratio) + '</div><small>' + escapeHtml(ratio.reason || '') + '</small></div></div><div style="margin-top:10px"><b>' + escapeHtml(t('Williams 图（杠杆 vs 标准化残差）')) + '</b><div>' + _mlWilliamsSvg(williams.points, williams.leverage_threshold, williams.standardized_residual_threshold) + '</div></div></section>';
  }).join('') || '<p style="color:var(--text-muted)">' + escapeHtml(evaluation.reason || t('当前模型没有可核验的独立评估证据')) + '</p>';
  showModal(t('模型卡'), d1Html + evaluationHtml, '<button class="btn btn-primary" ' + gwAction('ml.closeModal') + '>' + t('关闭') + '</button>');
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
      '<label style="flex:1;font-size:calc(11px * var(--font-scale))">' + escapeHtml(String(f)) + '</label>' +
      '<input type="number" min="0" step="any" aria-label="' + escapeHtml(String(f)) + '" class="gw-input mlValTargetInput" data-target="' + escapeHtml(String(f)) + '" style="width:110px" placeholder="' + escapeHtml(t('数值')) + '">' +
    '</div>';
  }).join('') || '<div style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + escapeHtml(t('训练收据未声明可核对的目标。')) + '</div>';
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
    '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('建议写入次数')) + '<input type="number" step="1" min="0" id="mlValShadowRecWritten" class="gw-input" style="width:100%"></label>' +
    '<label style="display:flex;align-items:center;gap:6px;font-size:calc(11px * var(--font-scale));color:var(--text-secondary);grid-column:1 / -1"><select id="mlValShadowSameSnapshot" class="gw-select">' + _mlReviewOptions() + '</select> ' + escapeHtml(t('与 Champion 使用同一数据集快照')) + '</label>' +
  '</div>';
}

window.mlCorrectValidationRun = async function(modelId, parentId) {
  var listing = await _mlReadValidationList(modelId);
  if (!listing || !listing.current()) return;
  var row = listing.row;
  var previous = listing.rows.find(function(r) {
    return r.id === parentId && r.can_correct === true;
  });
  if (!previous) { showToast(t('原记录已变化，或不属于本次验证。请重新核对。'), 'error'); return; }
  return window.mlRecordValidationRun(modelId, row.process_code, previous);
};

window.mlRecordValidationRun = async function(modelId, processCode, previous) {
  if (!_mlLifecycleAdmin()) return;
  ++_reviewListSeq;
  var actor = currentUserInfo, row = _mlModelRow(modelId);
  if (!row || row.process_code !== processCode) { showToast(t('模型信息已变化，请刷新后重试。'), 'error'); return; }
  var original = '';
  if (previous) {
    try { original = _mlReviewMetricText(JSON.parse(previous.metrics_json)); }
    catch (_) { showToast(t('指标暂无法读取'),'error'); return; }
  }
  var body = '<div style="line-height:1.6">' +
    (previous ? '<p>' + escapeHtml(t('原验证记录')) + ' · ' + escapeHtml(previous.id) + ' · ' +
      escapeHtml(Number(previous.pass) === 1 ? t('通过') : t('未通过')) + '<br>' + escapeHtml(original) + '</p>' +
      '<label for="mlValReason">' + escapeHtml(t('更正原因')) + '</label><textarea class="gw-input" id="mlValReason" maxlength="500"></textarea>' : '') +
    '<p style="color:var(--text-secondary)">' + escapeHtml(t('持有验证职责的管理员可登记，包括训练者本人。记录不可覆盖；登记不等于模型已上岗。')) + '</p>' +
    '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(t('验证类型')) + '</label>' +
    '<select id="mlValType" class="gw-select" style="width:100%;margin-bottom:8px" ' + (previous ? 'disabled' : gwAction.on('change', 'ml.valRunTypeChanged')) + '>' +
      _MLVAL_TYPES.map(function(o) { return '<option value="' + escapeHtml(o.value) + '"' + (previous && previous.validation_type === o.value ? ' selected' : '') + '>' + escapeHtml(t(o.label)) + '</option>'; }).join('') +
    '</select>' +
    '<label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:block">' + escapeHtml(t('数据集快照内容哈希（64 位十六进制，绑定本次验证证据）')) + '</label>' +
    '<input id="mlValSnapshot" class="gw-input" style="width:100%;font-family:var(--font-mono);margin-bottom:8px" maxlength="64" value="' + escapeHtml(previous ? previous.dataset_snapshot_id : row.dataset_sha256 || '') + '" ' + (previous ? 'readonly ' : '') + 'placeholder="' + escapeHtml(t('例如：训练/验证快照的 SHA-256')) + '">' +
    '<label for="mlValPass">' + escapeHtml(t('本次验证结论')) + '</label>' +
    '<select id="mlValPass" class="gw-select">' + _mlReviewOptions(t('通过'), t('未通过')) + '</select>' +
    '<div id="mlValMetricsArea" role="status">' + escapeHtml(t('正在读取训练收据…')) + '</div>' +
    '<div id="mlValPreview" role="status" hidden style="overflow-wrap:anywhere;white-space:pre-wrap"></div></div>';
  showModal(previous ? t('追加更正') : t('登记模型验证记录'), body,
    '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button>' +
    '<button id="mlValSubmit" disabled class="btn btn-primary" ' + gwAction('ml.submitValidationRun',modelId,processCode) + '>' + t('预览记录') + '</button>');
  var area = document.getElementById('mlValMetricsArea'), btn = document.getElementById('mlValSubmit');
  if (!area || !btn) return;
  btn._previous = previous;
  btn._reviewActor = actor;
  btn._reviewModel = row;
  var result;
  try { result = await window.api.modelQualification.declaredTargets(Number(modelId)); } catch (_) { result = null; }
  if (!_mlCurrentValidation(btn, modelId, processCode)) return;
  if (!result || result.ok !== true || !Array.isArray(result.data)) {
    area.innerHTML = escapeHtml(t('暂时无法读取训练收据。')) + ' <button class="btn btn-outline" ' +
      gwAction('ml.recordValidationRun',modelId,processCode) + '>' + escapeHtml(t('重试')) + '</button>';
    return;
  }
  btn._reviewTargets = result.data;
  btn.disabled = false;
  window.mlValRunTypeChanged(document.getElementById('mlValType'));
};

function _mlReviewOptions(yes,no) {
  return '<option value="">' + escapeHtml(t('请选择')) + '</option><option value="1">' + escapeHtml(yes || t('是')) +
    '</option><option value="0">' + escapeHtml(no || t('否')) + '</option>';
}

function _mlCurrentValidation(btn, id, pc) {
  return !!btn && document.getElementById('mlValSubmit') === btn && _mlLifecycleAdmin() &&
    btn._reviewActor === currentUserInfo && btn._reviewModel === _mlModelRow(id) &&
    btn._reviewModel && btn._reviewModel.process_code === pc;
}

window.mlValRunTypeChanged = function(el) {
  var btn = document.getElementById('mlValSubmit'), area = document.getElementById('mlValMetricsArea');
  if (!el || !btn || btn.disabled || !area) return;
  area.innerHTML = _mlValMetricsAreaHtml(el.value, btn._reviewTargets);
  btn._signature = '';
  btn.textContent = t('预览记录');
  var preview = document.getElementById('mlValPreview');
  if (preview) preview.hidden = true;
};

function _mlReviewNumber(raw) {
  var text = String(raw == null ? '' : raw).trim();
  if (!/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return NaN;
  var n = Number(text);
  return n === 0 && /[1-9]/.test(text.split(/[eE]/)[0]) ? NaN : n;
}

function _mlReviewMetricText(metrics) {
  var rows = [];
  var targetKeys = [
    [t('各目标 MAE（平均绝对误差）'), metrics.mae_by_target || (metrics.metrics_by_target || {}).mae],
    ['RMSE', metrics.rmse_by_target || (metrics.metrics_by_target || {}).rmse],
    [t('各目标最大允许误差'), metrics.max_abs_error_by_target], [t('绝对误差 P95'),metrics.abs_error_p95_by_target]
  ];
  targetKeys.forEach(function(pair) {
    Object.keys(pair[1] || {}).forEach(function(key) {
      rows.push(pair[0] + ' · ' + key + '：' + String(pair[1][key]));
    });
  });
  [
    [t('观测 OOD 比例（0~1）'),metrics.observed_ood_rate ?? metrics.ood_rate],
    [t('样本数'),metrics.sample_count ?? metrics.n ?? metrics.observations],
    [t('失败率（0~1）'),metrics.failure_rate ?? metrics.shadow_failure_rate],
    [t('约束违规率（0~1）'),metrics.constraint_violation_rate ?? metrics.constraint_violations_rate],
    [t('建议写入次数'),metrics.recommendations_written ?? metrics.recommendation_writes]
  ].forEach(function(pair) { if (Number.isFinite(pair[1])) rows.push(pair[0] + '：' + pair[1]); });
  var same = metrics.same_snapshot ?? metrics.snapshot_match;
  if (typeof same === 'boolean') rows.push(t('与 Champion 使用同一数据集快照') + '：' + (same ? t('是') : t('否')));
  return rows.join('；') || t('未留存');
}

window.mlSubmitValidationRun = async function(modelId, processCode) {
  var btn = document.getElementById('mlValSubmit');
  function val(id) { return (document.getElementById(id) || {}).value; }
  function warn(key) { showToast(key, 'error'); }
  if (!btn || btn.disabled) return;
  if (!_mlCurrentValidation(btn, modelId, processCode)) return warn(t('模型信息已变化，请刷新后重试。'));
  var type = val('mlValType'), choice = val('mlValPass');
  if (choice !== '0' && choice !== '1') return warn(t('请明确选择验证结论。'));
  var snapshot = String(val('mlValSnapshot') || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(snapshot)) return warn(t('数据集快照必须是 64 位十六进制内容哈希'));
  var metrics, pass = choice === '1';
  if (type === 'BATCH_HOLDOUT' || type === 'TIME_HOLDOUT' || type === 'ENGINEERING_TOLERANCE') {
    var values = Object.create(null);
    Array.prototype.forEach.call(document.querySelectorAll('.mlValTargetInput'), function(input) {
      if (input.value !== '' || (input.validity && input.validity.badInput)) values[input.getAttribute('data-target')] = _mlReviewNumber(input.value);
    });
    var keys = Object.keys(values);
    if (!keys.length || keys.some(function(k) { return !Number.isFinite(values[k]) || btn._reviewTargets.indexOf(k) === -1; }))
      return warn(t('请核对目标及非负误差。'));
    if (pass && keys.length !== btn._reviewTargets.length) return warn(t('通过前必须填写全部声明目标的误差。'));
    metrics = type === 'ENGINEERING_TOLERANCE' ? { max_abs_error_by_target: values } : { mae_by_target: values };
  } else if (type === 'OOD') {
    var rate = _mlReviewNumber(val('mlValOodRate'));
    if (!Number.isFinite(rate) || rate > 1) return warn(t('请填写 0~1 之间的观测 OOD 比例'));
    metrics = { observed_ood_rate: rate };
  } else if (type === 'SHADOW') {
    var n = _mlReviewNumber(val('mlValShadowSamples')), written = _mlReviewNumber(val('mlValShadowRecWritten'));
    var failure = _mlReviewNumber(val('mlValShadowFailureRate')), constraint = _mlReviewNumber(val('mlValShadowConstraintRate'));
    var same = val('mlValShadowSameSnapshot');
    if (!Number.isSafeInteger(n) || !Number.isSafeInteger(written) || (pass && !n) ||
        !Number.isFinite(failure) || !Number.isFinite(constraint) || failure > 1 || constraint > 1 ||
        (same !== '0' && same !== '1')) return warn(t('请核对整数样本数、写入次数、两项比例和快照选择。'));
    metrics = { sample_count: n, failure_rate: failure, constraint_violation_rate: constraint,
      recommendations_written: written, same_snapshot: same === '1' };
  } else return;
  var input = { model_registry_id: Number(modelId), process_code: processCode, validation_type: type,
    dataset_snapshot_id: snapshot, metrics: metrics, pass: pass };
  if (btn._previous) {
    if (btn._previous.dataset_snapshot_id !== snapshot || btn._previous.validation_type !== type)
      return warn(t('原记录已变化，或不属于本次验证。请重新核对。'));
    var reason = String(val('mlValReason') || '').trim();
    if (!reason || reason.length > 500) return warn(t('请填写更正原因，最多 500 字。'));
    input.correction_reason = reason;
    input.supersedes_validation_id = btn._previous.id;
  }
  var signature = JSON.stringify(input);
  if (btn._signature !== signature) {
    var preview = document.getElementById('mlValPreview');
    if (!preview) return;
    preview.hidden = false;
    preview.textContent = [t('请核对即将写入的验证记录'), processCode + ' · #' + modelId, _mlValTypeLabel(type) + ' · ' +
      (pass ? t('通过') : t('未通过')), _mlReviewMetricText(metrics), snapshot].join('\n');
    if (input.supersedes_validation_id) preview.textContent += '\n' + t('原验证记录') + '：' + input.supersedes_validation_id +
      '\n' + t('更正原因') + '：' + input.correction_reason;
    btn._signature = signature;
    btn.textContent = t('确认写入');
    return;
  }
  btn.disabled = true;
  try {
    var actor = currentUserInfo;
    var res = await window.withCapability('model.validation.record', t('登记验证记录会写入不可变账并直接影响晋级门可通过性，请二次验证'), function(token) {
      if (!_mlLifecycleAdmin() || currentUserInfo !== actor || _mlModelRow(modelId) !== btn._reviewModel) return null;
      return window.api.modelValidation.record(Object.assign({}, input, { capabilityToken: token }));
    });
    if (!res || !_mlLifecycleAdmin() || currentUserInfo !== actor) return;
    if (res.ok !== true || !res.data || !res.data.id || res.data.model_registry_id !== input.model_registry_id ||
        res.data.validation_type !== type || res.data.dataset_snapshot_id !== snapshot || res.data.pass !== pass) {
      return warn(gwApiErr(res,t('验证记录登记失败')));
    }
    if (document.getElementById('mlValSubmit') === btn) closeModal();
    showToast(t('验证记录已登记'), 'success');
    mlRefreshModelGovernance();
  } catch (e) { warn(gwApiErr(e,t('验证记录登记失败'))); }
  finally { btn.disabled = false; }
};

function _mlValTypeLabel(type) {
  var hit = _MLVAL_TYPES.filter(function(o) { return o.value === type; })[0];
  return hit ? t(hit.label) : type;
}

var _reviewListSeq = 0;
async function _mlReadValidationList(modelId) {
  var row = _mlModelRow(modelId);
  if (!_mlLifecycleAdmin() || !row || !Number.isSafeInteger(Number(modelId)) || Number(modelId) <= 0) return;
  var seq = ++_reviewListSeq, actor = currentUserInfo, actorId = actor.id, res;
  var request = _mlGovernanceRequest, code = _mlCurrentProcessCode, root = document.getElementById('mlGovernanceList');
  var version = typeof _capModalVersion === 'number' ? _capModalVersion : null;
  var modal = typeof _capOpenModal === 'function' ? _capOpenModal() : null;
  function current() {
    return seq === _reviewListSeq && _mlLifecycleAdmin() && currentUserInfo === actor && actor.id === actorId &&
      _mlModelRow(modelId) === row && _mlGovernanceRequest === request && _mlCurrentProcessCode === code &&
      document.getElementById('mlGovernanceList') === root &&
      (typeof currentPage === 'undefined' || (root && currentPage === 'page-ml-monitor' && mlMonitorTab === 'governance')) &&
      (version === null || (_capModalVersion === version && _capOpenModal() === modal));
  }
  if (!current()) return;
  try { res = await window.api.modelValidation.list(Number(modelId)); } catch (_) { res = null; }
  if (!current()) return;
  // The list uses SQLite's 0/1, not the boolean used by the registration receipt.
  var seen = new Set();
  if (!res || res.ok !== true || !Array.isArray(res.data) ||
      res.data.some(function(r) {
        if (!r || r.model_registry_id !== Number(modelId) || typeof r.id !== 'string' || !r.id.trim() || seen.has(r.id) ||
            (r.pass !== 0 && r.pass !== 1) || typeof r.current_for_snapshot !== 'boolean' ||
            typeof r.can_correct !== 'boolean' || (r.can_correct && !r.current_for_snapshot)) return true;
        seen.add(r.id);
        return false;
      })) {
    showToast(gwApiErr(res,t('读取验证记录失败')), 'error'); return;
  }
  return {rows:res.data,row:row,current:current};
}

window.mlListValidationRuns = async function(modelId) {
  var listing = await _mlReadValidationList(modelId);
  if (!listing || !listing.current()) return;
  var rows = listing.rows;
  var body = rows.length ? ('<table class="gw-table" style="width:100%"><thead><tr><th>' + escapeHtml(t('类型')) + '</th><th>' + escapeHtml(t('数据集快照')) + '</th><th>' + escapeHtml(t('结论')) + '</th><th>' + escapeHtml(t('登记人')) + '</th><th>' + escapeHtml(t('指标')) + '</th><th>' + escapeHtml(t('登记时间（本机）')) + '</th><th>' + escapeHtml(t('快照内状态')) + '</th></tr></thead><tbody>' +
    rows.map(function(r) {
      var snap = String(r.dataset_snapshot_id || ''), measures = t('未留存');
      try {
        var metrics = JSON.parse(r.metrics_json);
        measures = _mlReviewMetricText(metrics);
        if (metrics.supersedes_validation_id && metrics.correction_reason)
          measures += ' · ' + t('原验证记录') + '：' + metrics.supersedes_validation_id + ' · ' + t('更正原因') + '：' + metrics.correction_reason;
      } catch (_) { measures = t('指标暂无法读取'); }
      var when = String(r.executed_at || '');
      if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(when)) when = when.replace(' ','T') + 'Z';
      var date = new Date(when);
      return '<tr><td>' + escapeHtml(_mlValTypeLabel(r.validation_type)) + '</td>' +
        '<td class="mono" title="' + escapeHtml(snap) + '">' + escapeHtml(snap.slice(0, 10)) + '…</td>' +
        '<td>' + (r.pass === 1 ? ('<span style="color:var(--success)">' + escapeHtml(t('通过')) + '</span>') : ('<span style="color:var(--danger)">' + escapeHtml(t('未通过')) + '</span>')) + '</td>' +
        '<td>' + escapeHtml(r.executed_by || '-') + '</td>' +
        '<td style="overflow-wrap:anywhere">' + escapeHtml(measures) + '</td>' +
        '<td>' + escapeHtml(Number.isFinite(date.getTime()) ? date.toLocaleString() : '—') + '</td>' +
        '<td><span class="mono">' + escapeHtml(r.id) + '</span><br>' +
        escapeHtml(r.current_for_snapshot === true ? t('此快照当前记录') : t('历史记录')) +
        (r.can_correct === true ? '<button class="btn btn-outline btn-xs" ' + gwAction('ml.correctValidationRun',modelId,r.id) +
          '>' + escapeHtml(t('追加更正')) + '</button>' : '') + '</td></tr>';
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
  'ml.switchPage': function (page) { switchPage(page); },
  'ml.refreshModelGovernance': function () { mlRefreshModelGovernance(); },
  'ml.startQualification': function (id) { mlStartQualification(id); },
  'ml.freezeThresholds': function (id) { window.mlFreezeThresholds(id); },
  'ml.predictionLedger': function (id) { window.mlPredictionLedger(id); },
  'ml.ledgerPurpose': function (id,purpose) { window.mlPredictionLedger(id,purpose); },
  'ml.submitPrediction': function (id) { window.mlSubmitPrediction(id); },
  'ml.fillActual': function (id) { window.mlFillActual(id); },
  'ml.submitThresholds': function (id, capability) { window.mlSubmitThresholds(id, capability); },
  'ml.submitQualification': function (id) { mlSubmitQualification(id); },
  'ml.registerCandidate': function (id, el) { return window.mlRegisterCandidate(id, el); },
  'ml.registryValidate': function (id, el) { return mlRegistryValidate(id, el); },
  'ml.registryApprove': function (id, el) { return mlRegistryApprove(id, el); },
  'ml.registryActivate': function (id, el) { return mlRegistryActivate(id, el); },
  'ml.showModelCard': function (id) { mlShowModelCard(id); },
  'ml.correctValidationRun': function (id, parentId) { mlCorrectValidationRun(id, parentId); },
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

  // 训练历史 Tab
  'ml.refreshVersions': function () { mlRefreshVersions(); },
  'ml.refreshSampleClassStats': function () { mlRefreshSampleClassStats(); },
  'ml.viewVersionSnapshot': function (versionId) { mlViewVersionSnapshot(versionId); },
  // 原多语句内联：_mlVersionPage--/++ 紧跟表格重渲染
  'ml.versionPagePrev': function () { _mlVersionPage--; mlRefreshVersions(); },
  'ml.versionPageNext': function () { _mlVersionPage++; mlRefreshVersions(); },

  // Python 路径配置弹窗
  'ml.showPythonPathConfigLink': function (el, ev) { if (ev && ev.preventDefault) ev.preventDefault(); mlShowPythonPathConfig(); },
  'ml.browsePythonPath': function () { mlBrowsePythonPath(); },
  'ml.autoDetectPython': function () { mlAutoDetectPython(); },
  'ml.savePythonPath': function () { mlSavePythonPath(); },
  'ml.pickDetectedPython': function (idx) { mlPickDetectedPython(idx); },

  // 训练数据哨兵 / Excel 预检弹窗
  'ml.sentinelConfirm': function () { _mlSentinelConfirm(); },
  // 原多语句内联：closeModal() 再执行 Excel 训练
  'ml.confirmExcelTrain': function () {
    var preflight = _mlPendingExcel;
    _mlPendingExcel = null;
    closeModal();
    return window._mlExecExcelTrain(preflight);
  },

  // 通用：关闭弹窗（closeModal 为 app.js 全局函数，本页多处弹窗页脚复用）
  'ml.closeModal': function () { _mlPendingExcel = null; ++_mlLedgerSeq; _mlManualIds = new Set(); window._mlLedgerModelId = null; closeModal(); },
});
