// ============================================================
// 模型配置中心 — 依赖: app.js 核心工具函数
// ============================================================

// 厂商颜色与常用模型速查
var _vendorMeta = {
  openai:    { color: 'var(--color-legacy-10a37f)', label: 'OpenAI',    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo', 'gpt-3.5-turbo'] },
  deepseek:  { color: 'var(--color-legacy-4d6bff)', label: 'DeepSeek',  models: ['deepseek-v4-pro', 'deepseek-v4-flash', 'deepseek-reasoner'] },
  anthropic: { color: 'var(--color-legacy-d97757)', label: 'Anthropic', models: ['claude-3-5-sonnet-20241022', 'claude-3-opus-20240229', 'claude-3-haiku-20240307'] },
  moonshot:  { color: 'var(--color-legacy-7c3aed)', label: 'Moonshot',  models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'] },
  zhipu:     { color: 'var(--color-legacy-1890ff)', label: '智谱',       models: ['glm-4', 'glm-4-flash', 'glm-3-turbo'] },
  qwen:      { color: 'var(--color-legacy-ff6a00)', label: '通义千问',   models: ['qwen-max', 'qwen-plus', 'qwen-turbo'] },
  baidu:     { color: 'var(--color-legacy-2932e1)', label: '百度文心',   models: ['ernie-4.0-8k', 'ernie-3.5-8k', 'ernie-speed-8k'] },
  custom:    { color: 'var(--color-legacy-6b7280)', label: '自定义',     models: [] },
};

var _selectedProviderId = null;

// 2026-06-09：模型配置中心已并入「系统设置」作为 Tab（不再是独立导航项）。
// 渲染目标随宿主切换：在系统设置 Tab 内渲染到 #settingsModelConfigBody，
// 否则（兼容旧入口/直接调用）回退到页面内容容器。
function _mcTargetEl() {
  return document.getElementById('settingsModelConfigBody') || getPageContentEl();
}

async function renderModelConfig() {
  var el = _mcTargetEl();
  if (!el) return;
  var providers = [];
  try { providers = await window.api.model.listProviders(); } catch (e) { /* ignore */ }
  window._providersCache = providers;

  // 画廊浏览态优先：不再自动选中，点击卡片才滑出编辑抽屉。
  // 仅当已选项已被删除/失效时清掉选择（防止抽屉指向不存在的 provider）。
  if (_selectedProviderId && !providers.find(function(p) { return p.id === _selectedProviderId; })) {
    _selectedProviderId = null;
  }

  el.innerHTML = renderModelConfigLayout(providers);
}

// 单张厂商卡片（画廊单元）
function renderProviderCard(p) {
  var meta = _vendorMeta[p.vendor] || _vendorMeta.custom;
  var isSelected = p.id === _selectedProviderId;
  var isLocal = p.provider_type === 'local';
  var hasKey = !!p.api_key_configured || isLocal; // 本地模型无需 API Key
  // 状态：禁用=灰 / 启用但缺密钥=黄 / 启用且就绪=绿
  var dot, label, color;
  if (!p.enabled) { dot = 'var(--text-muted)'; color = 'var(--text-muted)'; label = t('已禁用'); }
  else if (!hasKey) { dot = 'var(--warning)'; color = 'var(--warning)'; label = t('缺密钥'); }
  else { dot = 'var(--success)'; color = 'var(--success)'; label = t('已启用'); }

  return '<div class="mc-card' + (isSelected ? ' mc-card-active' : '') + (p.is_default ? ' mc-card-is-default' : (p.enabled ? ' mc-card-enabled' : '')) + (!p.enabled ? ' mc-card-disabled' : '') + '" ' +
      gwAction('mc.selectProvider', p.id) + '>' +
    (p.is_default ? '<span class="mc-card-default">' + t('默认') + '</span>' : '') +
    '<span class="mc-card-badge" style="background:' + meta.color + '22;color:' + meta.color + '">' + escapeHtml(meta.label.slice(0, 2)) + '</span>' +
    '<div class="mc-card-name">' + escapeHtml(p.name || p.id) + '</div>' +
    '<div class="mc-card-model" id="mc-card-model-' + escapeHtml(p.id) + '">' + escapeHtml(p.model_name || t('未设置模型')) + '</div>' +
    '<div class="mc-card-status" style="color:' + color + '"><span class="mc-status-dot" style="background:' + dot + '"></span>' + label + '</div>' +
  '</div>';
}

function renderModelConfigLayout(providers) {
  var selectedProvider = (providers || []).find(function(p) { return p.id === _selectedProviderId; }) || null;
  var enabledCount = (providers || []).filter(function(p) { return p.enabled; }).length;

  // ── 顶部工具栏：标题 + 计数 + 重置 + 新增 ──
  var header = '<div class="mc-header">' +
    '<div>' +
      '<div class="mc-title">' + t('已配置模型') + '</div>' +
      '<div class="mc-sub">' + t('共 {n} 个 · {m} 个启用', { n: (providers || []).length, m: enabledCount }) + '</div>' +
    '</div>' +
    '<div style="display:flex;gap:8px;flex-shrink:0">' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('mc.resetProviders') + '>' + t('重置预设') + '</button>' +
      '<button class="btn btn-primary btn-sm" ' + gwAction('mc.showCreateModal') + '>+ ' + t('新增模型') + '</button>' +
    '</div>' +
  '</div>';

  // ── 卡片画廊（自适应铺满整行；默认 > 已启用置顶）──
  var sortedProviders = (providers || []).slice().sort(function(a, b) {
    var da = a.is_default ? 1 : 0, db = b.is_default ? 1 : 0;
    if (db !== da) return db - da;
    var ea = a.enabled ? 1 : 0, eb = b.enabled ? 1 : 0;
    return eb - ea;
  });
  var cards = sortedProviders.map(renderProviderCard).join('');
  var addCard = '<div class="mc-card-add" ' + gwAction('mc.showCreateModal') + '>' +
    '<span class="mc-card-add-plus">+</span>' +
    '<span>' + t('新增模型') + '</span>' +
  '</div>';
  var galleryHtml = (!providers || providers.length === 0)
    ? '<div class="mc-gallery">' + addCard + '</div>'
    : '<div class="mc-gallery">' + cards + addCard + '</div>';

  // ── 主体：选中时画廊（左）+ 编辑抽屉（右），否则画廊占满 ──
  var bodyInner;
  if (selectedProvider) {
    bodyInner = '<div class="mc-split">' +
      '<div class="mc-gallery-col">' + galleryHtml + '</div>' +
      '<div class="mc-drawer">' +
        '<div class="mc-drawer-head"><button class="mc-drawer-close" ' + gwAction('mc.closeDrawer') + ' aria-label="' + t('关闭') + '" title="' + t('关闭') + '">×</button></div>' +
        renderProviderDetailPanel(selectedProvider) +
      '</div>' +
    '</div>';
  } else {
    bodyInner = '<div class="mc-gallery-col">' + galleryHtml + '</div>';
  }

  return '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' +
      '<div class="mc-toolbar">' + header + '</div>' +
      '<div class="mc-body flex-1 overflow-hidden">' + bodyInner + '</div>' +
    '</div></div>';
}

// 关闭编辑抽屉，回到画廊浏览态
window.closeProviderDrawer = function() {
  _selectedProviderId = null;
  var el = _mcTargetEl();
  if (el) el.innerHTML = renderModelConfigLayout(window._providersCache || []);
};

function renderProviderDetailPanel(p) {
  var meta = _vendorMeta[p.vendor] || _vendorMeta.custom;
  var hasKey = !!(p.api_key_configured);
  var keyStatus = hasKey
    ? '<span style="display:inline-flex;align-items:center;gap:3px;color:var(--success);font-size:calc(12px * var(--font-scale))">✓ ' + t('已配置') + '</span>'
    : '<span style="display:inline-flex;align-items:center;gap:3px;color:var(--warning);font-size:calc(12px * var(--font-scale))">' + icon('alert', { size: 12, color: 'var(--warning)' }) + t('未配置') + '</span>';

  // 常用模型速查
  var modelSuggestions = meta.models.length > 0
    ? '<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">' +
        meta.models.map(function(m) {
          return '<span ' + gwAction('mc.fillModelName', m) + ' ' +
            'style="font-size:calc(11px * var(--font-scale));padding:2px 8px;border:1px solid var(--border);border-radius:10px;cursor:pointer;background:var(--bg-tertiary);color:var(--text-secondary)">' +
            escapeHtml(m) + '</span>';
        }).join('') +
      '</div>'
    : '';

  // 连接测试结果区域
  var testResultHtml = '<span id="mpDetailTestResult" style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">—</span>';

  return '<div>' +
    // 头部：厂商 + 名称 + 状态开关
    '<div style="display:flex;align-items:center;gap:14px;margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border);flex-wrap:wrap">' +
      '<div style="width:44px;height:44px;border-radius:10px;background:' + meta.color + '22;display:flex;align-items:center;justify-content:center;font-size:calc(14px * var(--font-scale));font-weight:700;color:' + meta.color + ';flex-shrink:0">' + escapeHtml(meta.label.slice(0, 2)) + '</div>' +
      '<div style="flex:1;min-width:0">' +
        '<div style="font-size:calc(16px * var(--font-scale));font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(p.name || p.id) + '</div>' +
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(t(meta.label)) + ' &nbsp;|&nbsp; ID: ' + escapeHtml(p.id) + '</div>' +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:10px;flex-shrink:0">' +
        (p.is_default
          ? '<span class="tag tag-success" style="font-size:calc(10px * var(--font-scale))">' + t('当前默认') + '</span>'
          : '<button class="btn btn-outline btn-sm" ' + gwAction('mc.setDefault', p.id) + '>' + t('设为默认') + '</button>') +
        '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:calc(12px * var(--font-scale))">' +
          '<input type="checkbox" id="mpDetailEnabled"' + (p.enabled ? ' checked' : '') + ' ' + gwAction.on('change', 'mc.toggleEnabled', p.id) + '>' +
          '<span>' + (p.enabled ? t('已启用') : t('已禁用')) + '</span>' +
        '</label>' +
      '</div>' +
    '</div>' +

    // 配置信息网格
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:20px">' +

      // API 地址
      '<div style="grid-column:1/-1">' +
        '<label class="form-label">' + t('API 地址') + '</label>' +
        '<input class="form-input" id="mpDetailBaseUrl" value="' + escapeHtml(p.api_base_url || p.endpoint_url || '') + '" ' +
          gwAction.on('change', 'mc.markDirty') + ' placeholder="https://api.example.com/v1/chat/completions">' +
      '</div>' +

      // API Key（已改为安全模式：不显示明文，「显示」按钮已移除）
      '<div>' +
        '<label class="form-label">API Key &nbsp;' + keyStatus + '</label>' +
        '<div style="display:flex;gap:8px">' +
          '<input class="form-input" id="mpDetailApiKey" type="password" value="" placeholder="' + escapeHtml(hasKey ? t('已配置，留空保留原有密钥') : t('请输入 API Key')) + '" style="flex:1" ' + gwAction.on('change', 'mc.markDirty') + '>' +
          /* 安全修复：API Key 不再显示明文，「显示」按钮已移除 */
        '</div>' +
      '</div>' +

      // 模型名称
      '<div>' +
        '<label class="form-label">' + t('模型名称') + '</label>' +
        '<input class="form-input" id="mpDetailModel" value="' + escapeHtml(p.model_name || '') + '" ' +
          'placeholder="' + escapeHtml(t('如 deepseek-chat')) + '" ' + gwAction.on('input', 'mc.onModelNameInput', p.id) + '>' +
        modelSuggestions +
      '</div>' +

    '</div>' +

    // 高级参数（折叠）
    '<div style="border:1px solid var(--border);border-radius:6px;margin-bottom:20px;overflow:hidden">' +
      '<div ' + gwAction('mc.toggleAdvanced') + ' style="padding:10px 14px;cursor:pointer;background:var(--bg-tertiary);display:flex;justify-content:space-between;align-items:center;font-size:calc(13px * var(--font-scale));font-weight:600">' +
        '<span style="display:inline-flex;align-items:center;gap:6px">' + icon('settings', { size: 14 }) + t('高级参数') + '</span>' +
        '<span id="mpAdvancedArrow" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">▶</span>' +
      '</div>' +
      '<div id="mpAdvancedBody" style="display:none;padding:14px">' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px;align-items:end">' +
          '<div style="display:flex;flex-direction:column"><label class="form-label" style="min-height:calc(2.6em * var(--font-scale));margin-bottom:4px">' + t('采样温度') + ' Temperature</label><input class="form-input" id="mpDetailTemp" type="number" step="0.1" min="0" max="2" value="' + (p.temperature != null ? p.temperature : 0.7) + '" ' + gwAction.on('change', 'mc.markDirty') + '></div>' +
          '<div style="display:flex;flex-direction:column"><label class="form-label" style="min-height:calc(2.6em * var(--font-scale));margin-bottom:4px">' + t('Max Tokens (输出)') + '</label><input class="form-input" id="mpDetailMaxTokens" type="number" value="' + (p.max_tokens || 4096) + '" ' + gwAction.on('change', 'mc.markDirty') + '></div>' +
          '<div style="display:flex;flex-direction:column"><label class="form-label" style="min-height:calc(2.6em * var(--font-scale));margin-bottom:4px" title="' + escapeHtml(t('模型上下文窗口大小，用于自动压缩过大的上下文')) + '">' + t('输入 Token 上限') + '</label><input class="form-input" id="mpDetailInputLimit" type="number" value="' + (p.input_token_limit || 32768) + '" ' + gwAction.on('change', 'mc.markDirty') + '></div>' +
          '<div style="display:flex;flex-direction:column"><label class="form-label" style="min-height:calc(2.6em * var(--font-scale));margin-bottom:4px">' + t('超时(ms)') + '</label><input class="form-input" id="mpDetailTimeout" type="number" value="' + (p.timeout_ms || 30000) + '" ' + gwAction.on('change', 'mc.markDirty') + '></div>' +
        '</div>' +
      '</div>' +
    '</div>' +

    // 操作区
    '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
      '<button class="btn btn-primary" id="mpSaveBtn" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('mc.saveDetail', p.id) + '>' + icon('save', { size: 14 }) + t('保存修改') + '</button>' +
      '<button class="btn btn-outline" id="mpTestBtn" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('mc.testConnection', p.id) + '>' + icon('plug', { size: 14 }) + t('测试连接') + '</button>' +
      '<button class="btn btn-outline" id="mpDiagBtn" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('mc.diagnoseConnection', p.id) + '>' + icon('activity', { size: 14 }) + t('真实负载诊断') + '</button>' +
      // 本地模型健康检查按钮（Phase 8 · 8.2）
      (p.provider_type === 'local'
        ? '<button class="btn btn-outline" id="mpHealthBtn" ' + gwAction('mc.pingLocal', p.id, p.endpoint_url || '') + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('activity', { size: 14 }) + t('服务检测') + '</button>' +
          '<span id="mpHealthResult" style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">—</span>'
        : '') +
      // 微调热插拔验证按钮（Phase 8 · B4，仅微调 provider）
      (p.is_finetuned
        ? '<button class="btn btn-outline btn-sm" ' + gwAction('mc.verifyHotswap', p.id) + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('link', { size: 13 }) + t('热插拔验证') + '</button>'
        : '') +
      '<div style="flex:1"></div>' +
      '<div style="flex-basis:100%;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('轻量测试仅验证端点、密钥和短响应；正式分析请运行真实负载诊断。') + '</div>' +
      testResultHtml +
      '<div style="flex:1"></div>' +
      (p.vendor === 'custom'
        ? '<button class="btn btn-danger btn-sm" ' + gwAction('mc.deleteProvider', p.id) + '>' + t('删除') + '</button>'
        : '') +
    '</div>' +
  '</div>';
}

window.selectModelProvider = function(id) {
  _selectedProviderId = id;
  var el = _mcTargetEl();
  if (!el) return;
  el.innerHTML = renderModelConfigLayout(window._providersCache || []);
};

window.toggleAdvancedParams = function() {
  var body = document.getElementById('mpAdvancedBody');
  var arrow = document.getElementById('mpAdvancedArrow');
  if (!body) return;
  var isHidden = body.style.display === 'none';
  body.style.display = isHidden ? '' : 'none';
  if (arrow) arrow.textContent = isHidden ? '▼' : '▶';
};

// Phase 8 · B4 微调热插拔验证
window.verifyFinetuneHotswap = async function(providerId) {
  if (!window.api.finetune) { showToast(t('热插拔验证 API 不可用'), 'error'); return; }
  try {
    var r = await window.api.finetune.verifyHotswap(providerId);
    var data = (r && r.data) ? r.data : r;
    if (!data) { showToast(t('验证失败'), 'error'); return; }
    var gd7 = data.gd7_verification || {};
    var lines = [
      t('热插拔链路验证结果'),
      '',
      '· Provider：' + (data.provider_name || providerId),
      '· is_finetuned：' + (data.is_finetuned ? t('是') : t('否')),
      '· ' + t('基底模型：') + ((data.finetune_info && data.finetune_info.base_model) || '—'),
      '· ' + t('微调方法：') + ((data.finetune_info && data.finetune_info.finetune_method) || '—'),
      '',
      t('路由决策（高 trust 时）：'),
      '· ' + t('选定 provider：') + (data.decision_selected_provider || '—'),
      '· ' + t('是否升级：') + (data.decision_will_escalate ? t('是') : t('否')),
      '',
      t('GD-7 不变量：'),
      '· ' + t('热插拔生效：') + (gd7.hot_swap_works ? t('是') : t('否')),
      '· ' + t('血缘追踪微调：') + (gd7.lineage_tracks_finetune ? t('是') : t('否')),
      '· ' + t('零代码改动：') + (gd7.zero_code_change_required ? t('是') : t('否')),
    ];
    showModal(t('微调热插拔验证报告'), '<pre style="font-size:calc(12px * var(--font-scale));font-family:var(--font-mono);white-space:pre-wrap">' + escapeHtml(lines.join('\n')) + '</pre>',
      '<button class="btn btn-primary" ' + gwAction('mc.closeModal') + '>' + t('关闭') + '</button>');
  } catch (e) { showToast(t('验证异常：') + gwApiErr(e, t('未知错误')), 'error'); }
};

// Phase 8 · 8.2 本地模型服务健康检查
window.pingLocalProvider = async function(providerId, endpointUrl) {
  var btn = document.getElementById('mpHealthBtn');
  var resultEl = document.getElementById('mpHealthResult');
  if (btn) { btn.disabled = true; btn.innerHTML = icon('search', { size: 14 }) + ' ' + t('检测中…'); }
  if (resultEl) resultEl.innerHTML = '<span style="color:var(--text-muted)">' + t('检测中…') + '</span>';
  try {
    var res = await window.api.local.ping(providerId, endpointUrl);
    var data = (res && res.data) ? res.data : res;
    if (data && data.reachable) {
      var models = data.loaded_models || [];
      var modelsText = models.length > 0
        ? t('已加载: ') + models.map(function(m) { return m.model_name; }).join(', ')
        : t('（未检测到已加载模型）');
      if (resultEl) resultEl.innerHTML =
        '<span style="color:var(--success)">✓ ' + t('在线 · ') + (data.latency_ms || 0) + 'ms</span>' +
        '<span style="color:var(--text-muted);font-size:calc(10px * var(--font-scale));margin-left:8px">' + escapeHtml(modelsText) + '</span>';
    } else {
      var errMsg = (data && data.error) || t('服务不可达');
      if (resultEl) resultEl.innerHTML = '<span style="color:var(--danger)">✕ ' + t('离线: ') + escapeHtml(errMsg) + '</span>';
    }
  } catch (e) {
    if (resultEl) resultEl.innerHTML = '<span style="color:var(--danger)">✕ ' + escapeHtml(e.message || t('检测失败')) + '</span>';
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('activity', { size: 14 }) + ' ' + t('服务检测'); }
  }
};

window.fillModelName = function(modelName) {
  var el = document.getElementById('mpDetailModel');
  if (el) { el.value = modelName; markProviderDirty(); }
  // #20：同步更新卡片中的模型显示（未保存时显示选择值，保存后由 renderModelConfigLayout 刷新）
  if (_selectedProviderId) {
    var cardEl = document.getElementById('mc-card-model-' + _selectedProviderId);
    if (cardEl) cardEl.textContent = modelName || t('未设置模型');
  }
};

window.markProviderDirty = function() {
  var btn = document.getElementById('mpSaveBtn');
  if (btn) { btn.innerHTML = icon('save', { size: 14 }) + ' ' + t('保存修改 *'); btn.style.boxShadow = '0 0 0 2px var(--accent)'; }
};

window.saveProviderDetail = async function(id) {
  var p = (window._providersCache || []).find(function(x) { return x.id === id; });
  var apiKeyEl = document.getElementById('mpDetailApiKey');
  // api_key 为空时传空字符串，后端 model:saveProvider 会自动保留已存储的密钥
  var apiKey = apiKeyEl ? apiKeyEl.value.trim() : '';
  var data = {
    id: id,
    api_key: apiKey,
    endpoint_url: document.getElementById('mpDetailBaseUrl') ? document.getElementById('mpDetailBaseUrl').value.trim() : (p && (p.endpoint_url || p.api_base_url) || ''),
    model_name: document.getElementById('mpDetailModel') ? document.getElementById('mpDetailModel').value.trim() : (p && p.model_name || ''),
    temperature: document.getElementById('mpDetailTemp') ? safeParseFloat(document.getElementById('mpDetailTemp').value, 0.7) : (p && p.temperature || 0.7),
    max_tokens: document.getElementById('mpDetailMaxTokens') ? safeParseInt(document.getElementById('mpDetailMaxTokens').value, 4096) : (p && p.max_tokens || 4096),
    input_token_limit: document.getElementById('mpDetailInputLimit') ? safeParseInt(document.getElementById('mpDetailInputLimit').value, 32768) : (p && p.input_token_limit || 32768),
    timeout_ms: document.getElementById('mpDetailTimeout') ? safeParseInt(document.getElementById('mpDetailTimeout').value, 30000) : (p && p.timeout_ms || 30000),
    enabled: p ? p.enabled : true,
    is_default: p ? p.is_default : false,
  };
  try {
    await window.api.model.saveProvider(data);
    var btn = document.getElementById('mpSaveBtn');
    if (btn) { btn.innerHTML = icon('save', { size: 14 }) + ' ' + t('保存修改'); btn.style.boxShadow = ''; }
    showToast(t('配置已保存'), 'success');
    var providers = await window.api.model.listProviders();
    window._providersCache = providers;
    var el = _mcTargetEl();
    if (el) el.innerHTML = renderModelConfigLayout(providers);
  } catch (e) { showToast(t('保存失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.toggleProviderEnabled = async function(id, enabled) {
  var p = (window._providersCache || []).find(function(x) { return x.id === id; });
  if (!p) return;
  try {
    await window.api.model.saveProvider({ id: id, enabled: enabled });
    showToast(enabled ? t('已启用') : t('已禁用'), 'success');
    var providers = await window.api.model.listProviders();
    window._providersCache = providers;
    var el = _mcTargetEl();
    if (el) el.innerHTML = renderModelConfigLayout(providers);
  } catch (e) { showToast(t('操作失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.testProviderFromDetail = async function(id) {
  var btn = document.getElementById('mpTestBtn');
  var resultEl = document.getElementById('mpDetailTestResult');
  if (btn) { btn.disabled = true; btn.innerHTML = icon('plug', { size: 14 }) + ' ' + t('测试中…'); }
  if (resultEl) resultEl.innerHTML = '<span style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + t('连接测试中…') + '</span>';
  var t0 = Date.now();
  try {
    var result = await window.api.model.testConnection(id);
    var elapsed = result && result.latency_ms ? result.latency_ms : (Date.now() - t0);
    if (result && result.success) {
      if (resultEl) resultEl.innerHTML = '<span style="color:var(--success);font-size:calc(12px * var(--font-scale))">✓ ' + t('轻量连接成功 · ') + elapsed + 'ms</span>';
      showToast(t('轻量连接成功（{ms}ms）；仅验证端点和密钥', { ms: elapsed }), 'success');
    } else {
      var errMsg = (result && result.message) ? result.message : t('未知错误');
      if (resultEl) resultEl.innerHTML = '<span style="color:var(--danger);font-size:calc(12px * var(--font-scale))">✕ ' + escapeHtml(errMsg) + '</span>';
      showToast(t('连接失败: ') + errMsg, 'error');
    }
  } catch (e) {
    var msg = e.message || t('连接失败');
    if (resultEl) resultEl.innerHTML = '<span style="color:var(--danger);font-size:calc(12px * var(--font-scale))">✕ ' + escapeHtml(msg) + '</span>';
    showToast(t('连接测试失败: ') + msg, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('plug', { size: 14 }) + ' ' + t('测试连接'); }
  }
};

window.diagnoseProviderFromDetail = async function(id) {
  var btn = document.getElementById('mpDiagBtn');
  var resultEl = document.getElementById('mpDetailTestResult');
  if (btn) { btn.disabled = true; btn.innerHTML = icon('activity', { size: 14 }) + ' ' + t('诊断中…'); }
  if (resultEl) resultEl.innerHTML = '<span style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + t('真实负载诊断中…') + '</span>';
  try {
    var raw = await window.api.model.diagnoseConnection(id);
    if (raw && raw.ok === false) throw new Error(gwApiErr(raw, t('诊断失败')));
    var result = raw && raw.data ? raw.data : raw;
    var diag = result && result.diagnostic || {};
    if (result && result.success) {
      var okText = t('真实负载诊断通过：首响应 {ttfb}ms，{chunks} 个分块，总耗时 {total}ms', {
        ttfb: diag.ttfbMs == null ? '-' : diag.ttfbMs,
        chunks: diag.chunkCount || 0,
        total: diag.durationMs || result.latency_ms || 0,
      });
      if (resultEl) resultEl.innerHTML = '<span style="color:var(--success);font-size:calc(12px * var(--font-scale))">✓ ' + escapeHtml(okText) + '</span>';
      showToast(t('真实负载诊断通过'), 'success');
    } else {
      // V6.7 L9b：**失败原因必须指名真因**。
      // 原实现无论因为什么失败，都套同一句「请求失败；当前 Xs，建议不少于 Ys」——
      // 密钥错（HTTP 401）实测就被这么改写成了超时口径，还反过来建议用户去加超时，
      // 把人引向完全错误的修复方向。而服务层早就把真因算好放在 `result.message` 里
      // （`真实负载诊断失败（HTTP 401）：…`），是这一层把它丢了。
      // 判据：**只有真的超时**（`diag.timeoutStage` 有值）才给超时建议；
      // 其余一律以服务层给的原因为准。
      var stageNames = { first_byte: t('首响应超时'), chunk_gap: t('流式分块间隙超时'), overall: t('整体请求超时') };
      var timedOut = !!(diag && diag.timeoutStage && stageNames[diag.timeoutStage]);
      var failText;
      if (timedOut) {
        failText = stageNames[diag.timeoutStage] + '；' + t('当前 {current}s，建议不少于 {recommended}s', {
          current: Math.round((result.configured_timeout_ms || 0) / 1000),
          recommended: Math.round((result.recommended_timeout_ms || 0) / 1000),
        });
      } else {
        failText = (result && result.message) ? String(result.message) : t('请求失败');
        // 401/403 是"这份配置不被对方接受"，下一步该查密钥与授权，不是调超时。
        if (/\b(401|403)\b/.test(failText)) failText += '；' + t('请检查 API Key 是否正确、是否已授权该模型');
      }
      if (resultEl) resultEl.innerHTML = '<span style="color:var(--danger);font-size:calc(12px * var(--font-scale))">✕ ' + escapeHtml(failText) + '</span>';
      // ⚠ J74 的老坑：服务层给的 message **自带**「真实负载诊断失败…」这句措辞，
      //   展示层再拼一次前缀就会变成「真实负载诊断失败: 真实负载诊断失败（HTTP 401）：…」。
      //   超时那一支的文案是本层自己拼的、不带措辞，才需要前缀。
      showToast(timedOut ? t('真实负载诊断失败: ') + failText : failText, 'error');
    }
  } catch (e) {
    var msg = e && e.message || t('诊断失败');
    if (resultEl) resultEl.innerHTML = '<span style="color:var(--danger);font-size:calc(12px * var(--font-scale))">✕ ' + escapeHtml(msg) + '</span>';
    showToast(t('真实负载诊断失败: ') + msg, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('activity', { size: 14 }) + ' ' + t('真实负载诊断'); }
  }
};

// V6.4 B1：设为默认模型此前 100% 失败却提示成功，两个独立缺陷叠在一起——
// ①preload 没有透传 capability token，handler 恒返回 CAPABILITY_REQUIRED；
// ②这里用 `ok === false` 判失败，而失败时拿到的是 IpcResult 对象（`{ok:false,…}`），
//   对象永远不等于 false，于是必定落到成功分支。修法是走 _mcFailed() 统一识别。
//
// `model.activate` 是 single_use 能力：token 一次性消费，不能用会话缓存的
// withCapability（缓存的 token 第二次必被拒），故直接 requestCapabilityToken。
function _mcFailed(res, prefix) {
  // 兼容三种返回形态：IpcResult 失败对象、裸 false（旧契约）、以及 null/undefined。
  if (res && typeof res === 'object' && res.ok === false) {
    showToast(prefix + (typeof gwApiErr === 'function' ? gwApiErr(res, t('未知错误')) : (res.errorMsg || t('未知错误'))), 'error');
    return true;
  }
  if (res === false) { showToast(prefix + t('后端拒绝了本次操作'), 'error'); return true; }
  if (res == null) { showToast(prefix + t('未收到后端响应'), 'error'); return true; }
  return false;
}

window.setDefaultProvider = async function(id) {
  try {
    var token = await requestCapabilityToken('model.activate', t('切换默认外部模型会改变后续所有分析的调用去向，请输入密码确认'));
    if (!token) return; // 用户取消二次验证：不提示成功，也不提示失败
    var res = await window.api.model.setDefaultProvider(id, token);
    if (_mcFailed(res, t('设置默认失败：'))) return;
    showToast(t('已设为默认'), 'success');
    var providers = await window.api.model.listProviders();
    window._providersCache = providers;
    var el = _mcTargetEl();
    if (el) el.innerHTML = renderModelConfigLayout(providers);
  } catch (e) { showToast(t('设置失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.deleteProvider = function(id) {
  showConfirmModal(t('确定要删除此 Provider 吗？'), async function() {
    try {
      var res = await window.api.model.deleteProvider(id);
      // 同页同款误判：内置 Provider 不可删除时后端返回失败，原来一样被判成成功
      if (_mcFailed(res, t('删除失败：'))) return;
      showToast(t('Provider 已删除'), 'success');
      _selectedProviderId = null;
      renderModelConfig();
    } catch (e) { showToast(t('删除失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
  }, true);
};

window.resetModelProviders = function() {
  showConfirmModal(t('确定要重置所有 Provider 配置吗？这将清除所有自定义设置。'), async function() {
    try {
      await window.api.model.resetProviders();
      showToast(t('已重置为预设配置'), 'success');
      _selectedProviderId = null;
      renderModelConfig();
    } catch (e) { showToast(t('重置失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
  }, true);
};

window.showCreateProviderModal = function() {
  // 厂商选择生成常用模型列表
  var vendorOptions = Object.keys(_vendorMeta).map(function(k) {
    return '<option value="' + k + '">' + t(_vendorMeta[k].label) + '</option>';
  }).join('');

  var body =
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
      '<div><label class="form-label">' + t('名称') + ' <span style="color:var(--danger)">*</span></label><input class="form-input" id="cpName" placeholder="' + escapeHtml(t('如 DeepSeek-V4-Pro')) + '"></div>' +
      '<div><label class="form-label">' + t('厂商') + '</label>' +
        '<select class="form-select" id="cpVendor" ' + gwAction.on('change', 'mc.onVendorChange') + '>' + vendorOptions + '</select>' +
      '</div>' +
      '<div style="grid-column:1/-1"><label class="form-label">' + t('API 地址') + ' <span style="color:var(--danger)">*</span></label>' +
        '<input class="form-input" id="cpBaseUrl" placeholder="https://api.deepseek.com/v1/chat/completions"></div>' +
      '<div><label class="form-label">API Key</label><input class="form-input" id="cpApiKey" type="password" placeholder="' + escapeHtml(t('输入 API Key')) + '"></div>' +
      '<div><label class="form-label">' + t('模型名称') + '</label><input class="form-input" id="cpModel" placeholder="' + escapeHtml(t('如 deepseek-chat')) + '"><div id="cpModelSuggestions" style="margin-top:4px"></div></div>' +
    '</div>';

  showModal(t('新增模型配置'), body,
    '<button class="btn btn-outline" ' + gwAction('mc.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('mc.createProvider') + '>' + t('创建') + '</button>');
};

window.onCreateVendorChange = function() {
  var vendorEl = document.getElementById('cpVendor');
  if (!vendorEl) return;
  var meta = _vendorMeta[vendorEl.value] || _vendorMeta.custom;
  var sugEl = document.getElementById('cpModelSuggestions');
  if (sugEl) {
    sugEl.innerHTML = meta.models.length > 0
      ? '<div style="display:flex;gap:4px;flex-wrap:wrap">' + meta.models.map(function(m) {
          return '<span ' + gwAction('mc.fillCreateModel', m) + ' ' +
            'style="font-size:calc(11px * var(--font-scale));padding:2px 7px;border:1px solid var(--border);border-radius:10px;cursor:pointer;background:var(--bg-tertiary)">' + escapeHtml(m) + '</span>';
        }).join('') + '</div>' : '';
  }
};

window.createProvider = async function() {
  var name = document.getElementById('cpName') ? document.getElementById('cpName').value.trim() : '';
  var vendor = document.getElementById('cpVendor') ? document.getElementById('cpVendor').value : 'custom';
  var baseUrl = document.getElementById('cpBaseUrl') ? document.getElementById('cpBaseUrl').value.trim() : '';
  var apiKey = document.getElementById('cpApiKey') ? document.getElementById('cpApiKey').value.trim() : '';
  var model = document.getElementById('cpModel') ? document.getElementById('cpModel').value.trim() : '';
  if (!name || !baseUrl) { showToast(t('请填写名称和 API 地址'), 'error'); return; }
  var data = {
    name: name, vendor: vendor,
    endpoint_url: baseUrl,
    api_key: apiKey || null,
    model_name: model || null,
    enabled: true, is_default: false,
  };
  try {
    var saved = await window.api.model.saveProvider(data);
    closeModal();
    showToast(t('模型配置已创建'), 'success');
    _selectedProviderId = saved ? saved.id : null;
    renderModelConfig();
  } catch (e) { showToast(t('创建失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

// 兼容旧代码调用（不再使用但保留接口）
window.showEditProviderModal = function(id) { window.selectModelProvider(id); };
window.testProviderConnection = window.testProviderFromDetail;

// ============================================================
// P1-4 事件委托迁移：data-action handler 注册（命名空间 mc.*）
// handler 一律薄转调既有全局函数，不重写业务逻辑；本页涉密（API Key），
// 密钥值一律在 handler 内现取 el.value，绝不经 gwAction 参数传递。
// ============================================================
gwRegisterActions({
  'mc.selectProvider': function (id) { selectModelProvider(id); },
  'mc.resetProviders': function () { resetModelProviders(); },
  'mc.showCreateModal': function () { showCreateProviderModal(); },
  'mc.closeDrawer': function () { closeProviderDrawer(); },
  'mc.fillModelName': function (m) { fillModelName(m); },
  'mc.setDefault': function (id) { setDefaultProvider(id); },
  // 原内联：onchange="toggleProviderEnabled(id, this.checked)" —— this.checked → el.checked
  'mc.toggleEnabled': function (id, el) { toggleProviderEnabled(id, el.checked); },
  'mc.markDirty': function () { markProviderDirty(); },
  // 原多语句内联：markProviderDirty() + 同步卡片模型名显示（this.value → el.value）
  'mc.onModelNameInput': function (id, el) {
    markProviderDirty();
    var c = document.getElementById('mc-card-model-' + id);
    if (c) c.textContent = el.value || t('未设置模型');
  },
  'mc.toggleAdvanced': function () { toggleAdvancedParams(); },
  'mc.saveDetail': function (id) { saveProviderDetail(id); },
  'mc.testConnection': function (id) { testProviderFromDetail(id); },
  'mc.diagnoseConnection': function (id) { diagnoseProviderFromDetail(id); },
  'mc.pingLocal': function (id, endpointUrl) { pingLocalProvider(id, endpointUrl); },
  'mc.verifyHotswap': function (id) { verifyFinetuneHotswap(id); },
  'mc.deleteProvider': function (id) { deleteProvider(id); },
  'mc.closeModal': function () { closeModal(); },
  'mc.onVendorChange': function () { onCreateVendorChange(); },
  'mc.createProvider': function () { createProvider(); },
  // 原内联：document.getElementById('cpModel').value = m
  'mc.fillCreateModel': function (m) {
    var el = document.getElementById('cpModel');
    if (el) el.value = m;
  },
});
