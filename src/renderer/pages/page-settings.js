// ============================================================
// 系统设置 — 依赖: app.js (含 applyTheme/applyFontSize/applyStoredSettings)
// ============================================================

// P0/V1 左树重构（2026-06-27）：横向 10 Tab → 左侧分组导航树 + 右侧聚焦内容。
// 旧「通用设置」杂物间拆为 外观与语言/安全与通知/报告水印 三项；ML 引擎打包 + AI 混合推理并入「AI 与计算」组。
// 各非 general 渲染函数（model_config/storage/backup/release/license/users/health/sandbox/danger_zone）按各自边界维护。
var currentSettingsTab = 'appearance';
var _dangerZoneExpanded = false; // V6.8 S5-2：危险操作内容默认折叠
var _SETTINGS_GROUP_STORAGE_PREFIX = 'cognig_settings_group_';

// 历史 currentSettingsTab key 归一化：保持旧入口/深链/模块引用兼容
function _normalizeSettingsTab(tab) {
  if (tab === 'models' || tab === 'ai_routing' || tab === 'ai_models') return 'model_config';
  if (tab === 'general') return 'appearance';
  return tab;
}

function _isSettingsGroupCollapsed(groupKey, defaultCollapsed) {
  var saved = null;
  try { saved = localStorage.getItem(_SETTINGS_GROUP_STORAGE_PREFIX + groupKey); } catch (_e) { saved = null; }
  if (saved === '1') return true;
  if (saved === '0') return false;
  return !!defaultCollapsed;
}

function _setSettingsGroupCollapsed(groupKey, collapsed, persist) {
  if (!groupKey) return;
  var isCollapsed = !!collapsed;
  var groupEl = document.querySelector('.settings-nav-group-collapsible[data-settings-group="' + groupKey + '"]');
  if (groupEl) {
    groupEl.classList.toggle('is-collapsed', isCollapsed);
    var btn = groupEl.querySelector('.settings-nav-group-toggle');
    if (btn) btn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
  }
  if (persist) {
    try { localStorage.setItem(_SETTINGS_GROUP_STORAGE_PREFIX + groupKey, isCollapsed ? '1' : '0'); } catch (_e) { /* 忽略隐私模式或存储配额异常 */ }
  }
}

function _toggleSettingsGroup(groupKey) {
  var groupEl = document.querySelector('.settings-nav-group-collapsible[data-settings-group="' + groupKey + '"]');
  if (!groupEl) return;
  _setSettingsGroupCollapsed(groupKey, !groupEl.classList.contains('is-collapsed'), true);
}

// Batch 4C（P4-5）：系统设置瘦身为 3 组——常用与账户 / AI 与数据 / 高级与运维（默认折叠）。
// admin 专属项（用户管理 / 训练沙箱 / 危险操作）仅对管理员可见；危险操作内容区仍保持二次折叠保护。
// model_config 作为「AI 模型与路由」合一视图的规范 key（兼容 models / ai_routing / ai_models 旧 key）。
function _settingsNavGroups() {
  var isAdmin = typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role === 'admin';
  var groups = [
    { key: 'account', title: '常用与账户', items: [
      { key: 'appearance', icon: 'settings', label: '外观与语言' },
      { key: 'security',   icon: 'lock',     label: '安全与通知' },
      { key: 'license',    icon: 'key',      label: '许可证' },
      { key: 'users',      icon: 'user',     label: '用户管理', adminOnly: true },
    ] },
    { key: 'ai_data', title: 'AI 与数据', items: [
      { key: 'model_config',   icon: 'shuffle',  label: 'AI 模型与路由' },
      { key: 'backup',         icon: 'save',     label: '数据备份' },
      { key: 'plant_calendar', icon: 'calendar', label: '工厂日历' },
      { key: 'watermark',      icon: 'file',     label: '报告水印' },
      { key: 'demo_data',      icon: 'zap',      label: '演示数据' },
    ] },
    { key: 'ops', title: '高级与运维', collapsible: true, defaultCollapsed: true, items: [
      { key: 'storage',       icon: 'archive',  label: '存储维护' },
      { key: 'ml_bundle',     icon: 'package',  label: 'ML 引擎打包' },
      { key: 'corpus_export', icon: 'download', label: '语料导出' },
      { key: 'release',       icon: 'package',  label: '版本与安装' },
      { key: 'health',        icon: 'activity', label: '系统体检' },
      { key: 'sandbox',       icon: 'flask',    label: '训练沙箱', adminOnly: true },
      { key: 'danger_zone',   icon: 'alert',    label: '危险操作', adminOnly: true, danger: true },
    ] },
  ];
  groups.forEach(function(g) { g.items = g.items.filter(function(it) { return !it.adminOnly || isAdmin; }); });
  return groups.filter(function(g) { return g.items.length > 0; });
}

async function renderSettings() {
  // V6.9 U1：只往系统设置页自己的容器里画。getPageContentEl 取的是「当前页」，
  // 门卫挡下切页时当前页仍是别的页面，在这里画会把设置页铺进驾驶舱 / 任务中心。
  if (currentPage !== 'page-settings') return;
  var el = getPageContentEl();
  if (!el) return;
  currentSettingsTab = _normalizeSettingsTab(currentSettingsTab);
  var allSettings = { _securityReadFailed: true };
  try {
    var settingResult = await window.api.settingsControl.listPreferences();
    var prefs = gwUnwrap(settingResult, null);
    if (prefs && typeof prefs === 'object' && !Array.isArray(prefs)) allSettings = prefs;
  } catch (e) { /* 读取失败，通知和锁屏不以默认值冒充现状。 */ }
  var currentTheme = allSettings.theme || 'dark';

  var groups = _settingsNavGroups();
  // 当前 key 不在可见分组里（如非 admin 残留选中了 admin 项、或旧 key）→ 回落到 appearance
  var validKeys = {};
  groups.forEach(function(g) { g.items.forEach(function(it) { validKeys[it.key] = 1; }); });
  if (!validKeys[currentSettingsTab]) currentSettingsTab = 'appearance';

  var navHtml = groups.map(function(g) {
    var itemsHtml = g.items.map(function(it) {
      var active = currentSettingsTab === it.key;
      var cls = 'settings-nav-item' + (active ? ' active' : '') + (it.danger ? ' danger' : '');
      return '<div class="' + cls + '" role="button" tabindex="0" title="' + escapeHtml(t(it.label)) + '" ' + gwAction('settings.switchTab', it.key) + '>' +
        icon(it.icon, { size: 16, color: it.danger ? 'var(--danger)' : undefined }) +
        '<span>' + t(it.label) + '</span>' +
      '</div>';
    }).join('');
    if (g.collapsible) {
      var containsActive = g.items.some(function(it) { return it.key === currentSettingsTab; });
      // 直达折叠组内页签时自动展开，不覆盖用户已记住的偏好
      var collapsed = containsActive ? false : _isSettingsGroupCollapsed(g.key, g.defaultCollapsed);
      var bodyId = 'settingsNavGroup_' + g.key;
      return '<div class="settings-nav-group settings-nav-group-collapsible' + (collapsed ? ' is-collapsed' : '') + '" data-settings-group="' + escapeHtml(g.key) + '">' +
        '<button type="button" class="settings-nav-group-toggle" aria-expanded="' + (collapsed ? 'false' : 'true') + '" aria-controls="' + bodyId + '" title="' + escapeHtml(t(g.title)) + '" ' + gwAction('settings.toggleGroup', g.key) + '>' +
          '<span class="settings-nav-group-title">' + t(g.title) + '</span>' +
          '<svg class="settings-nav-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>' +
        '</button>' +
        '<div class="settings-nav-group-items" id="' + bodyId + '">' + itemsHtml + '</div>' +
      '</div>';
    }
    return '<div class="settings-nav-group">' +
      '<div class="settings-nav-group-title">' + t(g.title) + '</div>' +
      '<div class="settings-nav-group-items">' + itemsHtml + '</div>' +
    '</div>';
  }).join('');

  el.innerHTML =
    '<div class="settings-master">' +
      '<nav class="settings-nav">' + navHtml + '</nav>' +
      '<div class="settings-detail">' +
        '<div id="settingsTabContent"></div>' +
      '</div>' +
    '</div>';
  renderSettingsTabContent(allSettings, currentTheme);
}

function renderSettingsTabContent(allSettings, currentTheme) {
  var tabEl = document.getElementById('settingsTabContent');
  if (!tabEl) return;
  currentSettingsTab = _normalizeSettingsTab(currentSettingsTab);
  var loading = '<div class="loading"><div class="spinner"></div><p>' + t('加载中...') + '</p></div>';
  if (currentSettingsTab === 'appearance') {
    tabEl.innerHTML = renderAppearanceSection(allSettings, currentTheme);
  } else if (currentSettingsTab === 'security') {
    tabEl.innerHTML = renderSecuritySection(allSettings);
    _settingsBindSecurityMultiListeners();
    _loadSettingsSecurityProfile();
  } else if (currentSettingsTab === 'watermark') {
    tabEl.innerHTML = renderWatermarkSection(allSettings);
    _settingsBindWatermarkMultiListeners();
  } else if (currentSettingsTab === 'ml_bundle') {
    tabEl.innerHTML = renderMlBundleSection(allSettings);
    _checkSettingsMlBundleStatus(); // 异步刷新打包状态
  } else if (currentSettingsTab === 'model_config') {
    // Batch 4C（P4-5）：AI 模型配置与混合推理路由合一视图
    tabEl.innerHTML = renderAiModelsUnifiedSection();
    _renderAiRoutingCard();         // 上半区：异步渲染推理模式与路由策略卡
    if (typeof renderModelConfig === 'function') renderModelConfig(); // 下半区：模型供应商与连通性配置
  } else if (currentSettingsTab === 'storage') {
    tabEl.innerHTML = loading;
    renderStorageMaintenanceTab();
  } else if (currentSettingsTab === 'backup') {
    // 6.2：数据备份中心迁入系统设置 Tab（复用 page-backup.js 的 renderBackup，渲染到此容器）
    tabEl.innerHTML = '<div id="settingsBackupBody">' + loading + '</div>';
    if (typeof renderBackup === 'function') renderBackup();
  } else if (currentSettingsTab === 'plant_calendar') {
    tabEl.innerHTML = loading;
    renderPlantCalendarSettingsTab(tabEl);
  } else if (currentSettingsTab === 'corpus_export') {
    tabEl.innerHTML = renderCorpusExportSection();
  } else if (currentSettingsTab === 'demo_data') {
    tabEl.innerHTML = renderDemoDataSection();
    _refreshSettingsDemoStatus();
  } else if (currentSettingsTab === 'release') {
    tabEl.innerHTML = loading;
    renderReleaseTab(tabEl);
  } else if (currentSettingsTab === 'license') {
    tabEl.innerHTML = loading;
    renderLicenseSettingsTab(tabEl);
  } else if (currentSettingsTab === 'users') {
    tabEl.innerHTML = loading;
    renderUserManagementTab(tabEl);
  } else if (currentSettingsTab === 'health') {
    tabEl.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + t('体检初始化中...') + '</p></div>';
    renderHealthTab(tabEl);
  } else if (currentSettingsTab === 'sandbox') {
    tabEl.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + t('读取沙箱状态…') + '</p></div>';
    renderSandboxTab(tabEl);
  } else if (currentSettingsTab === 'danger_zone') {
    tabEl.innerHTML = loading;
    renderDangerZoneTab(tabEl);
  }
}

// 改造三：许可证 Tab 内嵌（复用 page-license-center 渲染逻辑）
async function renderLicenseSettingsTab(tabEl) {
  if (!tabEl) return;
  var status = null;
  var fingerprint = '';
  try {
    // 许可证 API 在 window.api.license 命名空间（非 auth）
    status  = await window.api.license.getStatus();
    fingerprint = status && status.fingerprint ? status.fingerprint : '';
    if (!fingerprint) {
      var fp = await window.api.license.getMachineFingerprint();
      fingerprint = fp && fp.fingerprint ? fp.fingerprint : (typeof fp === 'string' ? fp : '');
    }
  } catch (e) {
    tabEl.innerHTML = '<div class="data-panel" style="padding:24px;color:var(--danger)">' + t('许可证信息加载失败：') + escapeHtml(String(e)) + '</div>';
    return;
  }
  // 若 page-license-center 暴露了 renderLicenseCenterHtml，直接复用
  if (typeof window.renderLicenseCenterHtml === 'function') {
    tabEl.innerHTML = window.renderLicenseCenterHtml(status, fingerprint);
    return;
  }
  // 降级：最小状态视图 + 跳转链接
  var tierMap = { standard: '标准版', enterprise: '企业版', flagship: '旗舰版' };
  var tierLabel  = status && status.tier ? t(tierMap[status.tier] || status.tier) : t('未授权');
  var statusText = status && status.valid
    ? (status.in_grace_period ? t('宽限期内') : t('有效'))
    : (status && status.tier ? t('已过期') : t('未导入'));
  var daysHtml = (status && status.days_remaining != null) ? (t('，剩余 ') + status.days_remaining + t(' 天')) : '';
  tabEl.innerHTML =
    '<div class="gw-card p-6">' +
      '<div class="text-lg font-bold mb-4">' + t('许可证状态') + '</div>' +
      '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);margin-bottom:8px">' + t('版本：') + escapeHtml(tierLabel) + t(' · 状态：') + escapeHtml(statusText) + escapeHtml(daysHtml) + '</div>' +
      (fingerprint ? '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin-bottom:16px;font-family:var(--font-mono)">' + t('机器码：') + escapeHtml(fingerprint) + '</div>' : '') +
      '<div style="margin-top:12px;display:flex;gap:8px">' +
        '<button class="gw-btn primary" ' + gwAction('settings.showLicenseImportModal') + '>' + t('导入许可证') + '</button>' +
      '</div>' +
    '</div>';
}

// H7：系统体检 Tab
var _healthLastResult = null;
var _healthLastLang = null; // 记录体检结果对应的语言，语言切换后自动失效

async function renderHealthTab(tabEl) {
  if (!tabEl) return;
  // 若缓存结果语言与当前界面语言不同，丢弃缓存，避免英文模式下显示中文结果
  var _curLang = (window.getLang && window.getLang()) || 'zh';
  if (_healthLastLang && _healthLastLang !== _curLang) { _healthLastResult = null; _healthLastLang = null; }
  var statusIcon = { ok: icon('check', { size: 14, color: 'var(--success)' }), warn: icon('alert', { size: 14, color: 'var(--warning)' }), error: icon('alert', { size: 14, color: 'var(--danger)' }) };
  var statusColor = { ok: 'var(--success)', warn: 'var(--warning,#f59e0b)', error: 'var(--danger)' };

  function buildHtml(result) {
    var items = result ? result.items : [];
    var checkedAt = result ? result.checked_at : null;
    var allOk = items.length > 0 && items.every(function(i) { return i.status === 'ok'; });
    var summary = !result ? '' :
      allOk
        ? '<div style="padding:10px 14px;background:rgba(34,197,94,0.08);border-left:3px solid var(--success);border-radius:4px;margin-bottom:14px;font-size:calc(12px * var(--font-scale))">' + t('全部 ') + items.length + t(' 项体检通过，系统运行健康') + '</div>'
        : '<div style="padding:10px 14px;background:rgba(245,158,11,0.08);border-left:3px solid var(--warning,#f59e0b);border-radius:4px;margin-bottom:14px;font-size:calc(12px * var(--font-scale))">' + t('发现 ') + items.filter(function(i){return i.status!=='ok';}).length + t(' 项需要关注，请查看详情') + '</div>';

    var rows = items.map(function(item) {
      return '<tr>' +
        '<td style="width:28px;text-align:center">' + (statusIcon[item.status] || '?') + '</td>' +
        '<td style="font-weight:500;color:' + (statusColor[item.status] || 'inherit') + '">' + escapeHtml(t(item.label)) + '</td>' +
        '<td style="color:var(--text-secondary)">' + escapeHtml(item.detail) + '</td>' +
        '<td style="width:120px;text-align:right">' +
          (item.fixable
            ? '<button class="gw-btn-outline gw-btn-sm" ' + gwAction('settings.fixHealthItem', item.id) + '>' + escapeHtml(t(item.fix_label || '修复')) + '</button>'
            : '') +
        '</td>' +
      '</tr>';
    }).join('');

    return '<div class="data-panel" style="padding:20px">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px">' +
        '<div style="font-weight:600;font-size:calc(14px * var(--font-scale))">' + t('系统体检') + '</div>' +
        '<div style="display:flex;align-items:center;gap:10px">' +
          (checkedAt ? '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('上次检查：') + new Date(checkedAt).toLocaleTimeString() + '</span>' : '') +
          '<button class="gw-btn gw-btn-sm" id="btnRunHealthCheck" ' + gwAction('settings.runHealthCheck') + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('activity', { size: 13 }) + t('运行全面体检') + '</button>' +
        '</div>' +
      '</div>' +
      summary +
      (!result ? '<div style="color:var(--text-muted);text-align:center;padding:40px 0">' + t('点击「运行全面体检」开始检查') + '</div>' :
        '<table class="gw-table w-full text-left" style="border-collapse:collapse"><tbody>' + rows + '</tbody></table>') +
    '</div>';
  }

  tabEl.innerHTML = buildHtml(_healthLastResult);
  // 问题#11：进入体检 Tab 不再自动触发全面体检（体检涉及 DB/ML/文件多项串行检查，
  // 自动跑会造成进入页签时明显卡顿）。改为仅展示占位提示，由用户手动点击「运行全面体检」。
}

window.settingsRunHealthCheck = async function() {
  var btn = document.getElementById('btnRunHealthCheck');
  if (btn) { btn.disabled = true; btn.textContent = t('检查中…'); }
  try {
    var r = await window.api.health.runCheck();
    _healthLastResult = r && r.ok ? r.data : null;
    _healthLastLang = (window.getLang && window.getLang()) || 'zh';
    var tabEl = document.getElementById('settingsTabContent');
    if (tabEl && currentSettingsTab === 'health') renderHealthTab(tabEl);
  } catch(e) {
    showToast(t('体检失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

window.settingsFixHealthItem = async function(id, btn) {
  if (btn) { btn.disabled = true; btn.textContent = t('处理中…'); }
  try {
    var r = await window.api.health.fix(id);
    var msg = (r && r.ok && r.data) ? r.data.message : gwApiErr(r, t('操作失败'));
    var ok = r && r.ok && r.data && r.data.success;
    showToast(msg, ok ? 'success' : 'error');
    // 修复后重新体检
    if (ok) window.settingsRunHealthCheck();
    else if (btn) { btn.disabled = false; btn.textContent = btn.getAttribute('data-label') || t('修复'); }
  } catch(e) {
    showToast(t('修复失败: ') + gwApiErr(e, t('未知错误')), 'error');
    if (btn) { btn.disabled = false; }
  }
};

// V6.8 S1-7：工厂日历（生产日、班次、检修期）——原在工艺图谱工具栏，与图谱编辑无关，挪到系统设置。
async function renderPlantCalendarSettingsTab(tabEl) {
  if (!tabEl) return;
  var procs = [];
  try {
    var r = await window.api.graph.listProcesses();
    procs = (r && r.ok && Array.isArray(r.data)) ? r.data : (Array.isArray(r) ? r : []);
  } catch (e) { procs = []; }
  var options = procs.map(function(p) {
    return '<option value="' + escapeHtml(p.process_code) + '">' + escapeHtml(p.process_name || p.process_code) + '</option>';
  }).join('');
  tabEl.innerHTML =
    '<div class="data-panel" style="padding:16px">' +
      '<div class="data-panel-title" style="margin-bottom:6px">' + t('工厂日历') + '</div>' +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:12px;line-height:1.7">' +
        t('配置各工艺的生产日、班次与检修期；分析时据此判断数据是否处在稳定生产期。') + '</div>' +
      (procs.length
        ? '<div style="display:flex;gap:8px;align-items:center">' +
            '<select id="settingsPlantCalendarProcess" class="gw-select" style="min-width:220px">' + options + '</select>' +
            '<button class="btn btn-primary btn-sm" ' + gwAction('settings.openPlantCalendar') + '>' + t('配置工厂日历') + '</button>' +
          '</div>'
        : '<div style="color:var(--text-muted)">' + t('还没有工艺，请先载入工艺包后再配置。') + '</div>') +
    '</div>';
}

window.switchSettingsTab = function(tab) {
  tab = _normalizeSettingsTab(tab); // 兼容 models / ai_routing / ai_models / general 等历史 key
  // V6.8 S5-2：每次从别的页签进入危险操作都回到折叠态（同页重渲染要复位模块状态）
  if (tab === 'danger_zone' && currentSettingsTab !== 'danger_zone') _dangerZoneExpanded = false;
  currentSettingsTab = tab;
  renderSettings();
};

// ── H6：训练沙箱模式 Tab（i18n 延迟策略：中文明文，待批量补译）──────────────────
async function renderSandboxTab(tabEl) {
  if (!tabEl) return;
  var st = null;
  try {
    var r = await window.api.sandbox.getStatus();
    if (r && r.ok) st = r.data;
  } catch (e) {
    tabEl.innerHTML = '<div class="data-panel" style="padding:24px;color:var(--danger)">' + t('读取沙箱状态失败：') + escapeHtml(String(e && e.message || e)) + '</div>';
    return;
  }
  var active = !!(st && st.active);
  var dir = (st && st.sandboxDir) || '';

  var intro =
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:16px;line-height:1.7">' +
      t('沙箱模式把整个数据目录（数据库 / ML 数据池 / 备份 / Few-Shot）一刀切隔离到独立目录，用于练手、演示、试功能——所有改动<strong>不影响生产数据</strong>。沙箱内自动禁用：在线外发（强制本地分析）、离线导出、自动备份调度、许可证写操作。切换沙箱需<strong>重启应用</strong>。') +
    '</div>';

  var body;
  if (!active) {
    // 生产模式：提供进入沙箱入口
    body =
      '<div style="padding:10px 14px;background:rgba(34,197,94,0.08);border-left:3px solid var(--success);border-radius:4px;margin-bottom:16px;font-size:calc(12px * var(--font-scale))">' +
        t('当前为<strong>生产模式</strong>，所有操作写入生产数据。') +
      '</div>' +
      intro +
      '<div style="padding:14px;border:1px solid var(--border);border-radius:6px">' +
        '<div style="font-weight:600;margin-bottom:8px">' + t('进入沙箱模式') + '</div>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:12px;font-size:calc(12px * var(--font-scale))">' +
          '<input type="checkbox" id="sandboxCloneChk" style="width:15px;height:15px">' +
          '<span>' + t('克隆当前生产数据进沙箱（文件级拷贝，进入后基于生产数据副本练手）') + '</span>' +
        '</label>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--warning,#f59e0b);margin-bottom:12px;display:flex;align-items:center;gap:4px">' + icon('alert', { size: 13, color: 'var(--warning,#f59e0b)' }) + t('点击后应用将立即重启进入沙箱。') + '</div>' +
        '<button class="gw-btn primary" ' + gwAction('settings.sandboxEnter') + '>' + t('进入沙箱模式并重启') + '</button>' +
      '</div>';
  } else {
    // 沙箱模式：提供退出入口
    body =
      '<div style="padding:10px 14px;background:rgba(245,158,11,0.10);border-left:3px solid var(--warning,#f59e0b);border-radius:4px;margin-bottom:16px;font-size:calc(12px * var(--font-scale))">' +
        t('当前为<strong>沙箱模式</strong>，所有改动不影响生产数据。') +
        (dir ? '<div style="margin-top:6px;font-family:var(--font-mono);font-size:calc(11px * var(--font-scale));color:var(--text-muted);word-break:break-all">' + t('沙箱目录：') + escapeHtml(dir) + '</div>' : '') +
      '</div>' +
      intro +
      '<div style="padding:14px;border:1px solid var(--border);border-radius:6px">' +
        '<div style="font-weight:600;margin-bottom:8px">' + t('退出沙箱（回到生产模式）') + '</div>' +
        '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:12px;font-size:calc(12px * var(--font-scale))">' +
          '<input type="checkbox" id="sandboxWipeChk" style="width:15px;height:15px">' +
          '<span style="color:var(--danger)">' + t('退出时清空沙箱目录（删除全部沙箱数据，不可恢复）') + '</span>' +
        '</label>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--warning,#f59e0b);margin-bottom:12px;display:flex;align-items:center;gap:4px">' + icon('alert', { size: 13, color: 'var(--warning,#f59e0b)' }) + t('点击后应用将立即重启回到生产模式。勾选清空时需二次验证密码。') + '</div>' +
        '<button class="gw-btn" ' + gwAction('settings.sandboxExit') + '>' + t('退出沙箱并重启') + '</button>' +
      '</div>';
  }

  // #24：移除 max-width，让沙箱卡片与其它设置页一致拉伸填满可用宽度（不再右侧留白）。
  tabEl.innerHTML = '<div class="data-panel" style="padding:20px">' +
    '<div style="font-weight:600;font-size:calc(15px * var(--font-scale));margin-bottom:6px">' + t('训练沙箱模式') + '</div>' +
    body +
  '</div>';
}

// clone 参数：显式传入则用之（供培训中心锁定页直接调用）；缺省时回退读设置页的勾选框。
window.sandboxEnter = async function(clone) {
  if (clone === undefined) {
    clone = !!(document.getElementById('sandboxCloneChk') && document.getElementById('sandboxCloneChk').checked);
  }
  clone = !!clone;
  showConfirmModal(t('确定进入沙箱模式？应用将立即重启，之后所有改动不影响生产数据。'), async function() {
    try {
      var r = await window.api.sandbox.enter({ cloneProduction: clone });
      if (r && r.ok) { showToast(t('正在重启进入沙箱模式…'), 'info'); }
      else { showToast(t('进入沙箱失败：') + gwApiErr(r, t('未知')), 'error'); }
    } catch (e) { showToast(t('进入沙箱失败：') + gwApiErr(e, t('未知错误')), 'error'); }
  });
};

window.sandboxExit = async function() {
  var wipe = !!(document.getElementById('sandboxWipeChk') && document.getElementById('sandboxWipeChk').checked);
  var token = null;
  if (wipe) {
    token = await requestCapabilityToken('sandbox.wipe', t('退出并清空沙箱目录将永久删除全部沙箱数据，请输入密码确认'));
    if (!token) return;
  }
  showConfirmModal(wipe
      ? t('确定退出沙箱并清空沙箱目录？全部沙箱数据将被删除且不可恢复，应用将立即重启。')
      : t('确定退出沙箱回到生产模式？应用将立即重启（沙箱数据保留）。'),
    async function() {
      try {
        var r = await window.api.sandbox.exit({ wipeSandbox: wipe }, token);
        if (r && r.ok) { showToast(t('正在重启回到生产模式…'), 'info'); }
        else { showToast(t('退出沙箱失败：') + gwApiErr(r, t('未知')), 'error'); }
      } catch (e) { showToast(t('退出沙箱失败：') + gwApiErr(e, t('未知错误')), 'error'); }
    });
};

// ── P0/V1：模块级 helper（原 renderGeneralSettings 内联函数提升，供各 section 复用）──
function _stSelOpt(val, cur, label) {
  return '<option value="' + val + '"' + (cur === val ? ' selected' : '') + '>' + label + '</option>';
}
function _stToggleBtn(key, val, cur, label) {
  var active = cur === val;
  return '<button class="btn ' + (active ? 'btn-primary' : 'btn-outline') + ' btn-sm" data-setting-key="' + escapeHtml(key) + '" data-setting-value="' + escapeHtml(val) + '" ' + gwAction('settings.setToggle') + '>' + label + '</button>';
}
window.stSetToggle = async function(button) {
  var key = button && button.dataset ? button.dataset.settingKey : '';
  var value = button && button.dataset ? button.dataset.settingValue : '';
  if (key === 'font_size') await setFontSize(value);
  else if (key === 'density') setDensity(value);
  else if (key === 'desktop_notifications') return _saveSecurityPreference(button, key, value);
  else if (key === 'tray_on_close') saveSetting(key, value);
  else return;
  renderSettings();
};
function _stRow(label, desc, control) {
  return '<div class="settings-row">' +
    '<div class="settings-label"><span>' + label + '</span>' + (desc ? '<span>' + desc + '</span>' : '') + '</div>' +
    control +
  '</div>';
}

// ── 外观与语言（界面外观 + 显示）────────────────────────────────────────────
function renderAppearanceSection(allSettings, currentTheme) {
  var currentFontSize = allSettings.font_size   || 'normal';
  var currentDensity  = allSettings.density     || 'comfortable';
  var currentPageSize = allSettings.page_size   || '20';
  var currentDateFmt  = allSettings.date_format || 'iso';
  return '<div class="settings-zone-2col">' +
    '<div class="settings-card">' +
      '<div class="settings-card-header">' + t('界面外观') + '</div>' +
      '<div class="settings-card-body">' +
        // 主题（深色 / 浅色 / 跟随系统；护眼绿已废弃，存量自动迁移到深色）
        '<div class="settings-row">' +
          '<div class="settings-label"><span>' + t('界面主题') + '</span><span>' + t('或用顶栏「显示」菜单切换') + '</span></div>' +
          '<div class="theme-preview">' +
            '<div class="theme-option' + (currentTheme === 'dark' ? ' selected' : '') + '" ' + gwAction('settings.setTheme', 'dark') + ' title="' + t('固定深色') + '">' +
              '<div class="swatch swatch-dark"></div>' + t('深色') + '</div>' +
            '<div class="theme-option' + (currentTheme === 'light' ? ' selected' : '') + '" ' + gwAction('settings.setTheme', 'light') + ' title="' + t('固定浅色') + '">' +
              '<div class="swatch swatch-light"></div>' + t('浅色') + '</div>' +
            '<div class="theme-option' + (currentTheme === 'system' ? ' selected' : '') + '" ' + gwAction('settings.setTheme', 'system') + ' title="' + t('自动跟随操作系统深色/浅色设置') + '">' +
              '<div class="swatch swatch-system"></div>' + t('跟随系统') + '</div>' +
          '</div>' +
        '</div>' +
        _stRow(t('字号大小'), t('或用顶栏「显示」菜单切换'),
          '<div style="display:flex;gap:6px">' +
            _stToggleBtn('font_size', 'small',  currentFontSize, t('小')) +
            _stToggleBtn('font_size', 'normal', currentFontSize, t('标准')) +
            _stToggleBtn('font_size', 'large',  currentFontSize, t('大')) +
          '</div>') +
        _stRow(t('显示密度'), t('紧凑模式一屏可见更多行'),
          '<div style="display:flex;gap:6px">' +
            _stToggleBtn('density', 'comfortable', currentDensity, t('舒适')) +
            _stToggleBtn('density', 'compact',     currentDensity, t('紧凑')) +
          '</div>') +
        _stRow(t('界面语言'), t('或用顶栏「显示」菜单切换'),
          '<div style="display:flex;gap:6px">' +
            '<button class="btn btn-' + ((window.getLang && window.getLang() === 'zh') ? 'primary' : 'outline') + ' btn-sm" ' + gwAction('settings.setLang', 'zh') + '>' + t('简体中文') + '</button>' +
            '<button class="btn btn-' + ((window.getLang && window.getLang() === 'en') ? 'primary' : 'outline') + ' btn-sm" ' + gwAction('settings.setLang', 'en') + '>English</button>' +
          '</div>') +
      '</div>' +
    '</div>' +
    '<div class="settings-card">' +
      '<div class="settings-card-header" style="display:flex;align-items:center;gap:6px">' + icon('list', { size: 15 }) + t('显示') + '</div>' +
      '<div class="settings-card-body">' +
        _stRow(t('每页条数'), t('任务/规则等列表'),
          '<select class="setting-select" ' + gwAction.on('change', 'settings.pageSizeChange') + '>' +
            _stSelOpt('10', currentPageSize, t('10 条')) +
            _stSelOpt('20', currentPageSize, t('20 条')) +
            _stSelOpt('50', currentPageSize, t('50 条')) +
          '</select>') +
        _stRow(t('日期格式'), t('所有时间戳显示方式'),
          '<select class="setting-select" ' + gwAction.on('change', 'settings.dateFormatChange') + '>' +
            _stSelOpt('iso',   currentDateFmt, 'YYYY-MM-DD HH:mm') +
            _stSelOpt('cn',    currentDateFmt, t('MM月DD日 HH:mm')) +
            _stSelOpt('short', currentDateFmt, 'MM-DD HH:mm') +
            _stSelOpt('YYYY/MM/DD', currentDateFmt, 'YYYY/MM/DD HH:mm') +
            _stSelOpt('DD/MM/YYYY', currentDateFmt, 'DD/MM/YYYY HH:mm') +
          '</select>') +
      '</div>' +
    '</div>' +
  '</div>';
}

// ── 安全与通知（密码/关闭/通知 + 通用系统参数）────────────────────────────────
function renderSecuritySection(allSettings) {
  var trayOnClose    = allSettings.tray_on_close || 'minimize';
  var desktopNotif = allSettings.desktop_notifications;
  var minutes = allSettings.auto_lock_minutes;
  var unavailable = allSettings._securityReadFailed === true;
  var unknown = '<span role="alert">' + t('设置读取失败，当前状态未知，请重新打开设置。') + '</span>';
  var canConfigureModels = typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role === 'admin';
  return '<div class="settings-zone-2col">' +
    '<div class="settings-card">' +
      '<div class="settings-card-header">' + t('安全与通知') + '</div>' +
      '<div class="settings-card-body">' +
        _stRow(t('修改密码'), t('修改当前登录用户的密码'),
          '<button class="btn btn-outline btn-sm" ' + gwAction('settings.showChangePasswordModal') + '>' + t('修改') + '</button>') +
        (canConfigureModels ? '<div id="settingsSecurityProfile" aria-live="polite">' + t('加载中...') + '</div>' : '') +
        // 说明：操作人署名改由登录用户体系提供
        '<div style="padding:8px 0;font-size:calc(11px * var(--font-scale));color:var(--text-muted);border-bottom:1px solid var(--border-light);margin-bottom:4px">' +
          t('任务署名与操作审计已统一使用') + '<strong>' + t('当前登录用户') + '</strong>' + t('。账户的新建、停用、重置密码、角色调整请前往「用户管理」标签页。') +
        '</div>' +
        _stRow(t('关闭按钮'),  t('× 键的行为'),
          '<div style="display:flex;gap:6px">' +
            _stToggleBtn('tray_on_close', 'minimize', trayOnClose, t('最小化托盘')) +
            _stToggleBtn('tray_on_close', 'exit',     trayOnClose, t('直接退出')) +
          '</div>') +
        _stRow(t('桌面通知'), t('仅在后台分析完成或失败时通知'),
          unavailable ? unknown : '<div style="display:flex;gap:6px">' +
            (desktopNotif == null ? '<span role="alert">' + t('通知设置损坏，暂不发送，请重新选择') + '</span>' : '') +
            _stToggleBtn('desktop_notifications', '1', desktopNotif, t('开启')) +
            _stToggleBtn('desktop_notifications', '0', desktopNotif, t('关闭')) +
          '</div>') +
      '</div>' +
    '</div>' +
    '<div class="settings-card">' +
      '<div class="settings-card-header" style="display:flex;align-items:center;gap:6px">' + icon('settings', { size: 15 }) + t('通用') + '</div>' +
      '<div class="settings-card-body">' +
        _stRow(t('自动锁定（分钟）'), t('空闲后锁定，0 表示关闭（0–240 分钟）'),
          unavailable ? unknown :
            (minutes == null ? '<span role="alert">' + t('锁定时长无效，当前不会自动锁定，请重新设置') + '</span>' : '') +
            '<input class="setting-input" id="settingAutoLock" type="number" min="0" max="240" step="1" style="width:70px" value="' + escapeHtml(minutes || '') + '">') +
        _stRow(t('归档任务保留'), t('旧版保留天数不会触发自动删除。'), '') +
        _stRow(t('模型请求超时'), t('按模型分别设置，单位为毫秒。旧版全局秒数不生效。'),
          canConfigureModels ?
            '<button type="button" class="btn btn-outline btn-sm" ' + gwAction('settings.switchTab', 'model_config') + '>' + t('AI 模型与路由') + '</button>' :
            '<span>' + t('如需修改，请联系管理员。') + '</span>') +
      '</div>' +
    '</div>' +
  '</div>';
}

// 档位不是普通偏好。只在主进程确认当前值后提供一次性的目标动作。
var _securitySwitchOwner = null;
var _securityProfileLoad = 0;
var _settingsUsersLoad = 0;
async function _loadSettingsSecurityProfile() {
  var el = document.getElementById('settingsSecurityProfile');
  if (!el || !currentUserInfo || currentUserInfo.role !== 'admin') return;
  var actor = currentUserInfo;
  var seq = ++_securityProfileLoad;
  var res;
  try { res = await window.api.settingsControl.getSecurityProfile(); } catch (e) { res = null; }
  if (seq !== _securityProfileLoad || currentUserInfo !== actor || currentSettingsTab !== 'security' ||
      document.getElementById('settingsSecurityProfile') !== el) return;
  var profile = res && res.ok === true && res.data && res.data.profile;
  if (profile !== 'single_user' && profile !== 'controlled') {
    el.textContent = t('无法确认安全档位，请重新打开设置。');
    return;
  }
  var single = profile === 'single_user';
  el.innerHTML = _stRow(t('安全档位'), single ? t('当前：单机档') : t('当前：受控档'),
    '<button type="button" class="btn btn-outline btn-sm" ' + gwAction('settings.switchSecurityProfile', profile) +
    (_securitySwitchOwner === actor ? ' disabled' : '') + '>' + (single ? t('切到受控档') : t('切到单机档')) + '</button>');
}

async function _switchSettingsSecurityProfile(before, button) {
  var actor = currentUserInfo;
  if (!actor || actor.role !== 'admin' || _securitySwitchOwner === actor ||
      (before !== 'single_user' && before !== 'controlled') || !button || button.disabled) return;
  var stillHere = function() {
    var el = document.getElementById('settingsSecurityProfile');
    return actor === currentUserInfo && actor.role === 'admin' && currentPage === 'page-settings' &&
      currentSettingsTab === 'security' && el && el.contains(button);
  };
  if (!stillHere()) return;
  var next = before === 'single_user' ? 'controlled' : 'single_user';
  var sent = false;
  _securitySwitchOwner = actor;
  button.disabled = true;
  try {
    var token = await requestCapabilityToken('settings.securityProfile.switch', next === 'controlled' ?
      t('受控档将停止自动编排，业务职责须逐项授权，复核类职责不能自授。请输入管理员密码。') :
      t('单机档将恢复管理员的默认业务职责，并允许符合条件的自动编排。请输入管理员密码。'));
    if (!token || !stillHere()) return;
    sent = true;
    var receipt = await window.api.settingsControl.setSecurityProfile(before, next, token);
    if (currentUserInfo !== actor) return;
    if (!receipt || receipt.ok !== true || !receipt.data || receipt.data.profile !== next ||
        !Number.isSafeInteger(receipt.auditId) || receipt.auditId <= 0) {
      if (receipt && receipt.errorCode === 'PROFILE_BUSY') {
        showToast(t('数据引擎正在工作或启停，请稍后再切换。'), 'warning');
      } else if (receipt && receipt.errorCode === 'PROFILE_READ_GRANTS') {
        showToast(t('请先在用户管理中核对并撤销已有的本机读表授权。'), 'warning');
      } else {
        throw new Error('Unconfirmed profile');
      }
      return;
    }
    if (typeof window.clearCapabilityTokenCache === 'function') window.clearCapabilityTokenCache();
    if (window.GwWorkbookReview && typeof window.GwWorkbookReview.dispose === 'function') window.GwWorkbookReview.dispose();
    ++_settingsUsersLoad;
    _hideDutyGrant = next === 'single_user';
    await window._refreshLicenseStatus();
    if (currentUserInfo !== actor) return;
    if (currentPage === 'page-settings' && currentSettingsTab === 'users') {
      await renderUserManagementTab(document.getElementById('settingsTabContent'));
    }
    if (currentUserInfo !== actor) return;
    if (window.__securityProfile !== next) throw new Error('Profile readback failed');
    if (receipt.data.engineRestoreFailed) showToast(t('已切到单机档，但数据引擎未恢复，请检查服务状态。'), 'warning');
    else showToast(next === 'controlled' ? t('已切到受控档') : t('已切到单机档'), 'success');
  } catch (e) {
    if (currentUserInfo !== actor) return;
    if (sent && typeof window.clearCapabilityTokenCache === 'function') window.clearCapabilityTokenCache();
    showToast(t('无法确认安全档位，请重新打开设置。'), 'error');
  } finally {
    if (_securitySwitchOwner === actor) _securitySwitchOwner = null;
    if (currentUserInfo === actor && currentPage === 'page-settings' && currentSettingsTab === 'security') {
      await _loadSettingsSecurityProfile();
    }
  }
}

// 设置回执确认后才改变锁屏与通知的生效状态。
async function _saveSecurityPreference(el, key, value) {
  if (el.disabled) return;
  var isLock = key === 'auto_lock_minutes';
  var group = el.parentElement;
  var controls = isLock ? [el] : Array.from(group.querySelectorAll('button[data-setting-key="desktop_notifications"]'));
  var previous = el.defaultValue;
  controls.forEach(function(control) { control.disabled = true; });
  try {
    if (isLock && (!/^(0|[1-9]\d*)$/.test(value) || Number(value) > 240)) {
      el.value = previous;
      showToast(t('请输入 0 至 240 的整数'), 'error');
      return;
    }
    var receipt = await window.api.settingsControl.setPreference(key, value);
    if (!receipt || receipt.ok !== true || receipt.data !== true) throw new Error('unconfirmed');
    if (isLock) el.defaultValue = value;
    else controls.forEach(function(control) {
      var active = control.dataset.settingValue === value;
      control.classList.toggle('btn-primary', active);
      control.classList.toggle('btn-outline', !active);
    });
    var warning = group.querySelector('[role="alert"]');
    if (warning) warning.remove();
    showToast(t('已保存'), 'success');
  } catch (e) {
    if (isLock) el.value = previous;
    showToast(t('保存失败'), 'error');
  } finally {
    if (isLock) el.classList.remove('setting-modified');
    controls.forEach(function(control) { control.disabled = false; });
  }
}

function _settingsBindSecurityMultiListeners() {
  var lockEl = document.getElementById('settingAutoLock');
  if (lockEl) {
    lockEl.addEventListener('input', function () { lockEl.classList.add('setting-modified'); });
    lockEl.addEventListener('change', function () { return _saveSecurityPreference(lockEl, 'auto_lock_minutes', lockEl.value); });
  }
}

// ── 报告水印 ────────────────────────────────────────────────────────────────
function renderWatermarkSection(allSettings) {
  var watermarkText    = allSettings.watermark_text || '';
  var watermarkDateFmt = allSettings.watermark_date_format || 'cn_short';
  return '<div class="settings-card">' +
      '<div class="settings-card-header">' + t('报告水印') + '</div>' +
      '<div class="settings-card-body">' +
        '<div class="settings-row" style="flex-direction:column;align-items:flex-start;gap:8px">' +
          '<div class="settings-label">' +
            '<span>' + t('水印文字') + '</span>' +
            '<span>' + t('支持 ') + '<code>{operator}</code> <code>{date}</code>' + t(' 变量') + '</span>' +
          '</div>' +
          '<div style="display:flex;gap:6px;width:100%">' +
            '<input class="setting-input" id="settingWatermark" style="flex:1;font-size:calc(11px * var(--font-scale))" value="' + escapeHtml(watermarkText) + '" ' +
              'placeholder="' + t('如：内部资料 {operator} {date}') + '">' +
            '<button class="btn btn-outline btn-sm" ' + gwAction('settings.saveWatermarkBtn') + '>' + t('保存') + '</button>' +
          '</div>' +
        '</div>' +
        // F9：水印日期格式选择器
        '<div class="settings-row" style="margin-top:10px">' +
          '<div class="settings-label">' +
            '<span>' + t('{date} 格式') + '</span>' +
            '<span>' + t('控制水印中日期变量的显示样式') + '</span>' +
          '</div>' +
          '<select class="setting-select" style="width:180px" ' + gwAction.on('change', 'settings.watermarkDateFormatChange') + '>' +
            _stSelOpt('cn_short', watermarkDateFmt, t('MM月DD日（默认）')) +
            _stSelOpt('iso',      watermarkDateFmt, 'YYYY-MM-DD') +
            _stSelOpt('slash',    watermarkDateFmt, 'YYYY/MM/DD') +
            _stSelOpt('compact',  watermarkDateFmt, 'YYYYMMDD') +
            _stSelOpt('full_cn',  watermarkDateFmt, t('YYYY年MM月DD日')) +
          '</select>' +
        '</div>' +
      '</div>' +
    '</div>';
}

// settingWatermark 需要 input+change+keydown 三个事件（gwAction 每元素只支持单一 data-action
// 绑定），故走普通 addEventListener（渲染后 DOM 已插入），三处理器行为与原内联版本逐条对应：
// input 打「已修改」高亮；change 落库并 toast；keydown 回车即 blur（触发 change）。
function _settingsBindWatermarkMultiListeners() {
  var wmEl = document.getElementById('settingWatermark');
  if (!wmEl) return;
  wmEl.addEventListener('input', function () { wmEl.classList.add('setting-modified'); });
  wmEl.addEventListener('change', function () {
    saveSetting('watermark_text', wmEl.value, wmEl);
    showToast(t('水印已保存'), 'success');
  });
  wmEl.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') { wmEl.blur(); }
  });
}

// ── 数据与支持 · 语料导出（V6.8 S5-2：「反哺语料」页撤下后的唯一导出入口，走原 corpus:exportSFT / exportDPO 服务） ──
function renderCorpusExportSection() {
  return '<div class="settings-card">' +
      '<div class="settings-card-header">' + t('语料导出') + '</div>' +
      '<div class="settings-card-body" id="settingsCorpusExportBody">' +
        '<div class="settings-row">' +
          '<div class="settings-label"><span>' + t('导出反哺语料') + '</span><span>' + t('每次云端调用成功会在后台自动积累语料；需要微调本地模型时，在这里导出训练样本文件') + '</span></div>' +
          '<button class="btn btn-primary btn-sm" id="settingsCorpusExportBtn" ' + gwAction('settings.exportCorpus') + '>' + icon('download', { size: 13 }) + t('导出语料') + '</button>' +
        '</div>' +
      '</div>' +
    '</div>';
}

function settingsOpenCorpusExport() {
  // 复用原导出服务的取数与落盘函数（页面脚本 page-audit-center.js 中的 _exportCorpusSFTWithMinScore / DPO）；
  // 输入框 id 与原弹层一致，由原函数读取最低质量分。
  var body = '<div class="gw-card" style="padding:14px"><label style="display:block;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('最低质量分（可选）') +
    '<input id="corpusExportMinScore" class="form-input" type="number" min="0" max="100" step="1" placeholder="' + escapeHtml(t('留空则不按分数过滤')) + '" style="margin-top:6px"></label>' +
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:8px">' + t('仅导出已采纳定稿且实际反馈达标的本地训练候选。已评分但低于阈值的语料会被排除，未评分的不受分数限制。导出不代表允许外发。') + '</div></div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('settings.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('settings.exportCorpusSft') + '>' + t('导出指令微调样本') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('settings.exportCorpusDpo') + '>' + t('导出优劣偏好对') + '</button>';
  showModal(t('导出反哺语料'), body, footer, true);
}

// ── 演示数据（U2 / V5.1，复用 U1 首启向导的 demo:status/clear 接口） ────────────
function _settingsDemoBookVisible() {
  try { return typeof window.moduleEnabled === 'function' && window.moduleEnabled('economics') === true; }
  catch (_) { return false; }
}

function renderDemoDataSection() {
  var isAdmin = typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role === 'admin';
  return '<div class="settings-card">' +
      '<div class="settings-card-header">' + t('演示数据') + '</div>' +
      '<div class="settings-card-body" id="settingsDemoDataBody">' +
        '<div class="settings-row">' +
          '<div class="settings-label"><span>' + t('安装状态') + '</span><span>' + (!_settingsDemoBookVisible()
            ? t('针状焦演示工艺包 + 演示任务/放大/SOP 数据')
            : t('针状焦演示工艺包 + 演示任务/放大/SOP 数据 + 配套价格账套')) + '</span></div>' +
          '<span id="settingDemoStatusText" style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('检测中…') + '</span>' +
        '</div>' +
        '<div class="settings-row" style="margin-top:4px">' +
          '<div class="settings-label"><span>' + t('重新打开首启向导') + '</span><span>' + t('可重新走一遍许可证、工艺包、大模型与首份数据的装机步骤') + '</span></div>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('settings.openOnboarding') + '>' + t('打开向导') + '</button>' +
        '</div>' +
        (isAdmin ?
        '<div class="settings-row" style="margin-top:4px">' +
          '<div class="settings-label"><span>' + t('清除演示数据') + '</span><span>' + t('按演示标记批量删除演示行，不影响你自建的任务与数据') + '</span></div>' +
          '<button class="btn btn-outline btn-sm" id="settingClearDemoBtn" style="color:var(--danger)" ' + gwAction('settings.clearDemoData') + '>' + icon('trash', { size: 13 }) + t('清除') + '</button>' +
        '</div>' : '') +
      '</div>' +
    '</div>';
}

var _settingsDemoStatusRequest = 0;
async function _refreshSettingsDemoStatus() {
  var ticket = ++_settingsDemoStatusRequest;
  var elText = document.getElementById('settingDemoStatusText');
  if (!elText) return;
  var actor = typeof currentUserInfo === 'undefined' ? null : currentUserInfo;
  var actorId = actor && actor.id;
  elText.textContent = t('检测中…');
  var res;
  try { res = await window.api.demo.status(); } catch (_) { res = null; }
  if (ticket !== _settingsDemoStatusRequest || document.getElementById('settingDemoStatusText') !== elText ||
      actor !== (typeof currentUserInfo === 'undefined' ? null : currentUserInfo) || (actor && actor.id !== actorId)) return;
  var d = res && res.ok === true && res.data;
  if (!d || typeof d.installed !== 'boolean') {
    elText.textContent = t('检测失败');
    return;
  }
  if (!d.installed) {
    elText.textContent = t('未安装');
    return;
  }
  var count = d.installed_detail_count;
  var countLabel = Number.isSafeInteger(count) && count >= 0 ? count.toLocaleString() : '—';
  var book = '';
  if (_settingsDemoBookVisible()) {
    book = '，' + (d.book_active === true ? t('账套已激活') :
      d.book_active === false ? t('账套未激活') : t('检测失败'));
  }
  elText.textContent = t('已安装') + '（' + countLabel + t(' 行') + book + '）';
}

async function settingsClearDemoData() {
  var res = await window.withCapability('demo.manage', t('清除演示数据将按演示标记批量删除演示行，请输入密码确认'),
    function (tok) { return window.api.demo.clear(tok); });
  if (res === null) return; // 用户取消二次验证
  if (!res || !res.ok) {
    showToast(t('清除失败：') + gwApiErr(res, t('未知')), 'error');
    return;
  }
  showToast(t('演示数据已清除'), 'success');
  _refreshSettingsDemoStatus();
}

// ── ML 智能引擎打包 ─────────────────────────────────────────────────────────
function renderMlBundleSection(allSettings) {
  return '<div class="settings-card">' +
      '<div class="settings-card-header">' + t('ML 智能引擎打包') + '</div>' +
      '<div class="settings-card-body" id="mlPackBody">' +
        '<div class="settings-row">' +
          '<div class="settings-label"><span>' + t('打包状态') + '</span><span>' + t('将 ML 预测引擎打包为独立程序（无需 Python），随应用一起分发') + '</span></div>' +
          '<span id="settingMlBundleStatus" style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('检测中…') + '</span>' +
        '</div>' +
        '<div class="settings-row" style="margin-top:4px">' +
          '<div class="settings-label"><span>' + t('Python 路径') + '</span>' +
            '<span>' + t('如 ') + '<code>C:\\Python311\\python.exe</code></span></div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex:1;max-width:560px;flex-wrap:wrap">' +
            '<input class="setting-input" id="settingPythonPath" style="flex:1;min-width:200px;font-size:calc(12px * var(--font-scale))"' +
              ' value="' + escapeHtml(allSettings.ml_python_path || '') + '"' +
              ' placeholder="' + t('Python 可执行路径') + '"' +
              ' ' + gwAction.on('input', 'settings.pythonPathInput') + '>' +
            '<button class="btn btn-outline btn-sm" ' + gwAction('settings.browsePythonPath') + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('folder', { size: 13 }) + t('浏览…') + '</button>' +
            '<button class="btn btn-outline btn-sm" id="settingAutoDetectPyBtn" ' + gwAction('settings.autoDetectPython') + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('search', { size: 13 }) + t('自动扫描') + '</button>' +
            '<button class="btn btn-outline btn-sm" ' + gwAction('settings.savePythonPath') + '>' + t('保存') + '</button>' +
            '<div id="settingPyDetectResult" style="flex-basis:100%"></div>' +
          '</div>' +
        '</div>' +
        '<div class="settings-row" style="margin-top:4px">' +
          '<div class="settings-label"><span>' + t('执行打包') + '</span><span>' + t('首次约 5-10 分钟，完成后重启应用') + '</span></div>' +
          '<button class="btn btn-outline btn-sm" id="btnBuildMlExe" ' + gwAction('settings.buildMlExe') + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('wrench', { size: 13 }) + t('立即打包') + '</button>' +
        '</div>' +
      '</div>' +
    '</div>';
}

// ── AI 混合推理策略（卡片容器，内容由 _renderAiRoutingCard 异步填充）──────────
function renderAiRoutingSection() {
  return '<div class="settings-card" id="settingsAiRoutingCard">' +
      '<div class="settings-card-header settings-ai-section-header">' +
        '<span>' + t('推理模式与路由策略') + '</span>' +
        '<span class="settings-ai-section-hint">' + t('无本地模型时自动回落为纯云端') + '</span>' +
      '</div>' +
      '<div class="settings-card-body" id="aiRoutingCardBody">' +
        '<div class="settings-row"><div class="settings-label"><span>' + t('加载中…') + '</span></div></div>' +
      '</div>' +
    '</div>';
}

// ── Batch 4C（P4-5）：AI 模型与路由合一视图（上半区路由策略 + 下半区模型供应商）──
function renderAiModelsUnifiedSection() {
  var loading = '<div class="loading"><div class="spinner"></div><p>' + t('加载中...') + '</p></div>';
  return '<div class="settings-ai-unified">' +
    '<div class="settings-ai-overview" id="settingsAiOverview">' +
      '<div class="settings-ai-overview-main">' +
        '<div class="settings-ai-overview-title">' + icon('shuffle', { size: 16 }) + '<span>' + t('AI 模型与路由') + '</span></div>' +
        '<div class="settings-ai-overview-desc">' + t('在同一视图中切换纯云端 / 纯本地 / 混合推理路径，并管理可用模型与连通性') + '</div>' +
      '</div>' +
      '<div class="settings-ai-overview-badges" id="settingsAiOverviewBadges">' +
        '<span class="tag tag-draft">' + t('检测中…') + '</span>' +
      '</div>' +
    '</div>' +
    '<section class="settings-ai-section" aria-label="' + escapeHtml(t('推理模式与路由策略')) + '">' +
      renderAiRoutingSection() +
    '</section>' +
    '<section class="settings-ai-section settings-ai-providers-section" aria-label="' + escapeHtml(t('模型供应商与连通性配置')) + '">' +
      '<div class="settings-card settings-ai-providers-card">' +
        '<div class="settings-card-header settings-ai-providers-header">' +
          '<span>' + t('模型供应商与连通性配置') + '</span>' +
          '<span class="settings-ai-section-hint">' + t('点击厂商卡片编辑接口地址、密钥与超时参数') + '</span>' +
        '</div>' +
        '<div class="settings-ai-providers-body" id="settingsModelConfigBody">' + loading + '</div>' +
      '</div>' +
    '</section>' +
  '</div>';
}

// ── 字号即时生效（设置页切换时同步 applyFontSize）
window.applyPageSize = function(size) {
  var n = parseInt(size, 10) || 20;
  if (typeof taskListFilter !== 'undefined') { taskListFilter.pageSize = n; taskListFilter.page = 1; }
  if (typeof _feedbackFilter !== 'undefined') { _feedbackFilter.pageSize = n; _feedbackFilter.page = 1; }
};

// 两个下拉都以主进程成功回执为准；不走会吞掉日期错误的静默保存。
async function _saveFormatPreference(el, key) {
  if (el.disabled) return;
  var next = el.value;
  var original = Array.from(el.options).find(function (item) { return item.defaultSelected; });
  var previous = el.dataset.savedFormat || (original || el.options[0]).value;
  el.disabled = true;
  try {
    var result = await window.api.settingsControl.setPreference(key, next);
    if (!result || result.ok !== true || result.data !== true) {
      el.value = previous;
      showToast(t('保存失败'), 'error');
      return;
    }
    el.dataset.savedFormat = next;
    if (key === 'date_format') applyDateFormat(next);
    showToast(t('已保存'), 'success');
  } catch (e) {
    el.value = previous;
    showToast(t('保存失败'), 'error');
  } finally {
    el.disabled = false;
  }
}

window.applyDateFormat = function(fmt) {
  if (typeof currentDateFormat !== 'undefined') currentDateFormat = fmt;
};

async function renderModelConfigsTab() {
  var tabEl = document.getElementById('settingsTabContent');
  if (!tabEl) return;
  var configs = [];
  try { configs = await window.api.model.listConfigs(); } catch (e) { /* ignore */ }
  // #26③ 默认/已启用置顶
  configs = configs.slice().sort(function(a, b) {
    if (b.is_default !== a.is_default) return (b.is_default ? 1 : 0) - (a.is_default ? 1 : 0);
    if (b.is_enabled !== a.is_enabled) return (b.is_enabled ? 1 : 0) - (a.is_enabled ? 1 : 0);
    return 0;
  });
  var html = '<div class="data-panel">' +
    '<div class="data-panel-head">' +
      '<div><div class="data-panel-title">' + t('大模型接入配置') + '</div><div class="card-subtitle">' + t('管理多个大模型的连接参数，用于并行分发') + '</div></div>' +
      '<button class="btn btn-primary btn-sm" ' + gwAction('settings.showModelConfigModal') + '>' + t('+ 新增模型') + '</button>' +
    '</div>';
  if (!configs || configs.length === 0) {
    html += '<div class="ui-empty"><div class="ui-empty-icon">' + icon('plug') + '</div><div class="ui-empty-title">' + t('暂无模型配置，点击上方新增') + '</div></div>';
  } else {
    html += '<table class="data-table"><thead><tr>' +
      '<th>' + t('名称') + '</th><th>' + t('代号') + '</th><th>' + t('供应商') + '</th><th>' + t('接口地址') + '</th><th>' + t('状态') + '</th><th>' + t('优先级') + '</th><th>' + t('超时(s)') + '</th><th>' + t('操作') + '</th>' +
    '</tr></thead><tbody>';
    configs.forEach(function(c) {
      html += '<tr>' +
        '<td>' + escapeHtml(c.model_name || '') + '</td>' +
        '<td>' + escapeHtml(c.model_code || '') + '</td>' +
        '<td>' + escapeHtml(c.provider || '') + '</td>' +
        '<td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(c.endpoint_url || '') + '</td>' +
        '<td>' + (c.is_enabled ? '<span class="tag tag-success">' + t('启用') + '</span>' : '<span class="tag tag-draft">' + t('禁用') + '</span>') + '</td>' +
        '<td>' + (c.priority || 0) + '</td>' +
        '<td>' + (c.timeout_seconds || 60) + '</td>' +
        '<td>' +
          '<button class="btn btn-outline btn-xs" ' + gwAction('settings.showModelConfigModal', c.id) + '>' + t('编辑') + '</button>' +
          '<button class="btn btn-danger btn-xs" ' + gwAction('settings.deleteModelConfig', c.id, c.model_name || '') + ' style="margin-left:4px">' + t('删除') + '</button>' +
        '</td>' +
      '</tr>';
    });
    html += '</tbody></table>';
  }
  html += '</div>';
  tabEl.innerHTML = html;
}

window.showModelConfigModal = function(id) {
  var isEdit = id != null;
  var title = isEdit ? t('编辑模型配置') : t('新增模型配置');
  var body = '<input type="hidden" id="mcEditId" value="' + (id || '') + '">' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">' + t('模型名称') + '</label><input class="form-input" id="mcName" placeholder="' + t('如 GPT-4o') + '"></div>' +
      '<div class="form-group"><label class="form-label">' + t('模型代号') + '</label><input class="form-input" id="mcCode" placeholder="' + t('如 gpt-4o') + '"></div>' +
    '</div>' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">' + t('供应商') + '</label><input class="form-input" id="mcProvider" placeholder="' + t('如 OpenAI') + '"></div>' +
      '<div class="form-group"><label class="form-label">' + t('接口地址') + '</label><input class="form-input" id="mcUrl" placeholder="' + t('如 https://api.openai.com/v1/chat/completions') + '"></div>' +
    '</div>' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">API Key</label><input class="form-input" id="mcKey" type="password" placeholder="' + t('输入 API Key') + '"></div>' +
      '<div class="form-group"><label class="form-label">' + t('优先级') + '</label><input class="form-input" id="mcPriority" type="number" value="0"></div>' +
    '</div>' +
    '<div class="form-row">' +
      '<div class="form-group"><label class="form-label">' + t('超时时间(秒)') + '</label><input class="form-input" id="mcTimeout" type="number" value="60"></div>' +
      '<div class="form-group"><label class="form-label">' + t('最大Token数') + '</label><input class="form-input" id="mcMaxTokens" type="number" value="4096"></div>' +
    '</div>' +
    '<div class="form-check" style="margin-top:8px">' +
      '<input type="checkbox" id="mcEnabled" checked><label for="mcEnabled">' + t('启用此模型') + '</label>' +
    '</div>';
  showModal(title, body,
    '<button class="btn btn-outline" ' + gwAction('settings.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('settings.saveModelConfig') + '>' + t('保存') + '</button>');
  if (isEdit) {
    loadModelConfigForEdit(id);
  }
};

window.loadModelConfigForEdit = async function(id) {
  try {
    var configs = await window.api.model.listConfigs();
    var c = configs.find(function(item) { return item.id === id; });
    if (!c) return;
    document.getElementById('mcName').value = c.model_name || '';
    document.getElementById('mcCode').value = c.model_code || '';
    document.getElementById('mcProvider').value = c.provider || '';
    document.getElementById('mcUrl').value = c.endpoint_url || '';
    document.getElementById('mcKey').value = '';
    document.getElementById('mcPriority').value = c.priority || 0;
    document.getElementById('mcTimeout').value = c.timeout_seconds || 60;
    document.getElementById('mcMaxTokens').value = c.max_tokens || 4096;
    document.getElementById('mcEnabled').checked = !!c.is_enabled;
  } catch (e) { /* ignore */ }
};

window.saveModelConfig = async function() {
  var id = document.getElementById('mcEditId').value;
  var data = {
    id: id ? parseInt(id, 10) : undefined,
    model_name: document.getElementById('mcName').value.trim(),
    model_code: document.getElementById('mcCode').value.trim(),
    provider: document.getElementById('mcProvider').value.trim(),
    endpoint_url: document.getElementById('mcUrl').value.trim(),
    api_key: document.getElementById('mcKey').value.trim() || undefined,
    priority: parseInt(document.getElementById('mcPriority').value, 10) || 0,
    timeout_seconds: parseInt(document.getElementById('mcTimeout').value, 10) || 60,
    max_tokens: parseInt(document.getElementById('mcMaxTokens').value, 10) || 4096,
    is_enabled: document.getElementById('mcEnabled').checked ? 1 : 0
  };
  if (!data.model_name || !data.model_code) { showToast(t('请填写模型名称和代号'), 'error'); return; }
  try {
    await window.api.model.upsertConfig(data);
    closeModal();
    showToast(t('保存成功'), 'success');
    renderModelConfigsTab();
  } catch (e) { showToast(t('保存失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.deleteModelConfig = function(id, name) {
  showConfirmModal(t('确定要删除模型配置 "') + name + t('" 吗？'), async function() {
    try {
      await window.api.model.deleteConfig(id);
      showToast(t('删除成功'), 'success');
      renderModelConfigsTab();
    } catch (e) { showToast(t('删除失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
  }, true);
};

// ── P2-T10 SQLite 冷热分离运维状态（只读）────────────────────────────────────
// A2：用户在目录对话框里选中的新数据目录（尚未提交）。放模块级而不是塞进 DOM，
// 是因为真实路径不该进 DOM 属性——重渲染就丢，且属性里的路径会被下一次 innerHTML 带走。
var _dataDirPending = '';

/**
 * A2：数据存放位置卡片。
 *
 * 单独成函数并**独立于归档状态**渲染：归档状态取不到时整个 Tab 早退，
 * 会连带把数据目录入口一起藏掉——而"库在哪、怎么挪"恰恰是排查存储问题时最先要看的。
 */
async function _renderDataLocationCard() {
  var loc = null;
  try {
    var r = await window.api.dataLocation.getStatus();
    if (r && r.ok) loc = r.data;
  } catch (e) { /* 下面按不可用渲染 */ }

  if (!loc) {
    return '<div class="data-panel" style="margin-bottom:16px">' +
      '<div class="data-panel-head"><div class="data-panel-title">' + t('数据存放位置') + '</div></div>' +
      '<div class="card-body" style="padding:16px;color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' +
        t('数据目录状态读取失败') + '</div></div>';
  }

  var pathLine = function (label, value) {
    return '<div style="display:flex;gap:12px;align-items:baseline;padding:8px 0;border-bottom:1px solid var(--border)">' +
      '<span style="flex:0 0 96px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(label) + '</span>' +
      '<span style="flex:1;font-family:var(--font-mono);font-size:calc(12px * var(--font-scale));color:var(--text-primary);word-break:break-all">' + escapeHtml(value) + '</span>' +
    '</div>';
  };

  var body =
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.7;margin-bottom:12px">' +
      t('数据库、ML 模型、备份信任锚与升级前快照全部存放在该目录。默认位置在系统盘的用户数据区，通常<strong>不在 IT 的备份范围内</strong>；把它移到数据盘可以同时解决系统盘容量与"机器一坏数据就没了"两个问题。') +
    '</div>' +
    pathLine(t('当前目录'), loc.dataDir) +
    pathLine(t('主库文件'), loc.mainDbPath) +
    (loc.isDefault ? '' : pathLine(t('默认目录'), loc.defaultDir));

  if (loc.sandboxActive) {
    body += '<div style="margin-top:12px;padding:10px 14px;background:color-mix(in srgb, var(--warning) 10%, transparent);border-left:3px solid var(--warning);border-radius:4px;font-size:calc(12px * var(--font-scale))">' +
      t('当前处于沙箱模式，数据目录不可变更。请先退出沙箱回到生产模式。') + '</div>';
  } else {
    body +=
      '<div style="margin-top:14px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
        '<input class="setting-input" id="dataDirTargetInput" readonly' +
          ' style="flex:1;min-width:240px;font-family:var(--font-mono);font-size:calc(12px * var(--font-scale))"' +
          ' value="' + escapeHtml(_dataDirPending) + '"' +
          ' placeholder="' + t('尚未选择新目录') + '">' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('settings.dataDirBrowse') + ' style="display:inline-flex;align-items:center;gap:4px">' +
          icon('folder', { size: 13 }) + t('选择目录…') + '</button>' +
        '<button class="gw-btn primary" ' + gwAction('settings.dataDirChange') + '>' + t('搬迁并重启') + '</button>' +
        (loc.isDefault ? '' :
          '<button class="btn btn-outline btn-sm" ' + gwAction('settings.dataDirReset') + '>' + t('恢复到默认目录') + '</button>') +
      '</div>' +
      '<div style="margin-top:10px;padding:10px 14px;background:var(--bg-secondary);border-radius:6px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        t('变更会把整个数据目录搬到新位置，随后<strong>应用立即重启</strong>；需要管理员二次验证。请选择<strong>空目录</strong>，并确认该盘常在（移动硬盘/网络盘断开时应用会拒绝启动并提示，而不是新建一个空库让你以为数据丢了）。') +
      '</div>';
  }

  return '<div class="data-panel" style="margin-bottom:16px">' +
    '<div class="data-panel-head"><div><div class="data-panel-title">' + t('数据存放位置') + '</div>' +
      '<div class="card-subtitle">' + (loc.isDefault ? t('当前使用默认目录') : t('当前使用自定义目录')) + '</div></div></div>' +
    '<div class="card-body" style="padding:16px">' + body + '</div>' +
  '</div>';
}

async function renderStorageMaintenanceTab() {
  var tabEl = document.getElementById('settingsTabContent');
  if (!tabEl) return;
  var locHtml = await _renderDataLocationCard();
  var st = null;
  try { st = await window.api.backup.getArchiveStatus(); } catch (e) { /* ignore */ }

  if (!st) {
    tabEl.innerHTML = locHtml +
      '<div class="data-panel"><div class="data-panel-head"><div class="data-panel-title">' + t('存储维护') + '</div></div>' +
      '<div class="card-body" style="padding:20px"><div class="empty-state"><p>' + t('运维状态加载失败') + '</p></div></div></div>';
    return;
  }

  var fragColor = st.fragmentationPercent > 20 ? 'var(--danger)' : (st.fragmentationPercent > 10 ? 'var(--warning)' : 'var(--success)');
  function statRow(label, value, sub) {
    return '<div style="display:flex;justify-content:space-between;align-items:baseline;padding:10px 0;border-bottom:1px solid var(--border)">' +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(label) + '</span>' +
      '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;font-family:var(--font-mono);color:var(--text-primary)">' + value +
        (sub ? '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);font-weight:400;margin-left:6px">' + sub + '</span>' : '') +
      '</span></div>';
  }

  var html = '<div class="data-panel" style="margin-bottom:16px">' +
    '<div class="data-panel-head"><div><div class="data-panel-title">' + t('SQLite 冷热分离') + '</div>' +
      '<div class="card-subtitle">' + t('90 天前的审计日志自动归档至 archive.db，主库定期碎片整理（每 4 小时巡检）') + '</div></div>' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('settings.refreshStorageMaintenance') + '>' + t('刷新') + '</button>' +
    '</div>' +
    '<div class="card-body" style="padding:16px">' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0 24px">' +
        '<div>' +
          statRow(t('主库大小'), st.mainDbSizeMB + ' MB') +
          statRow(t('WAL 大小'), st.walSizeMB + ' MB', st.walSizeMB > 100 ? t('将触发 checkpoint') : t('正常')) +
          statRow(t('归档库大小'), st.archiveDbSizeMB + ' MB') +
        '</div>' +
        '<div>' +
          statRow(t('已归档审计日志'), st.archivedAuditLogs + t(' 条')) +
          statRow(t('已归档上下文快照'), st.archivedContextSnapshots + t(' 条')) +
          '<div style="display:flex;justify-content:space-between;align-items:baseline;padding:10px 0;border-bottom:1px solid var(--border)">' +
            '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('主库碎片率') + '</span>' +
            '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;font-family:var(--font-mono);color:' + fragColor + '">' + st.fragmentationPercent + ' %' +
              '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);font-weight:400;margin-left:6px">' + (st.fragmentationPercent > 20 ? t('待 VACUUM') : t('健康')) + '</span></span>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div style="margin-top:14px;padding:10px 14px;background:var(--bg-secondary);border-radius:6px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        '<b>' + t('归档策略') + '</b>' + t('：超过 ') + '<b>' + escapeHtml(st.archiveCutoffDays) + t(' 天') + '</b>' + t('的审计日志迁移至独立归档库；') +
        t('WAL 文件超 ') + '<b>100MB</b>' + t(' 自动 TRUNCATE checkpoint；碎片率超 ') + '<b>20%</b>' + t(' 时每周执行一次 VACUUM。此面板为只读监控，维护由后台定时任务自动完成。') +
      '</div>' +
    '</div>' +
  '</div>';
  tabEl.innerHTML = locHtml + html;
}

// ── A2：数据目录变更（选目录 → 搬迁并重启 / 恢复默认）────────────────────────
window.dataDirBrowse = async function () {
  try {
    var r = await window.api.dataLocation.browse();
    if (!r || !r.ok) { showToast(t('选择目录失败：') + gwApiErr(r, t('未知')), 'error'); return; }
    if (r.data.canceled || !r.data.dir) return;
    _dataDirPending = r.data.dir;
    var inp = document.getElementById('dataDirTargetInput');
    if (inp) inp.value = _dataDirPending;
  } catch (e) { showToast(t('选择目录失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.dataDirChange = async function () {
  if (!_dataDirPending) { showToast(t('请先选择新的数据目录'), 'warning'); return; }
  var target = _dataDirPending;
  showConfirmModal(
    t('确定把数据目录搬到该位置？搬迁完成后应用会立即重启。') + '\n' + target,
    async function () {
      var res = await window.withCapability('datadir.change',
        t('变更数据目录会移动全部数据并重启应用，请输入密码确认'),
        function (tok) { return window.api.dataLocation.change({ targetDir: target }, tok); });
      if (res === null) return; // 用户取消二次验证
      // datadir.change 是一次性 token：成功、拒绝或异常后都不得留在缓存里复用。
      window.clearCapabilityTokenCache('datadir.change');
      if (!res || !res.ok) { showToast(t('数据目录变更失败：') + gwApiErr(res, t('未知')), 'error'); return; }
      _dataDirPending = '';
      showToast(t('数据已搬迁，正在重启…'), 'info');
    });
};

window.dataDirReset = async function () {
  showConfirmModal(t('确定把数据搬回默认目录？完成后应用会立即重启。'), async function () {
    var res = await window.withCapability('datadir.change',
      t('恢复默认数据目录会移动全部数据并重启应用，请输入密码确认'),
      function (tok) { return window.api.dataLocation.resetToDefault(tok); });
    if (res === null) return;
    window.clearCapabilityTokenCache('datadir.change');
    if (!res || !res.ok) { showToast(t('恢复默认目录失败：') + gwApiErr(res, t('未知')), 'error'); return; }
    showToast(t('数据已搬回默认目录，正在重启…'), 'info');
  });
};

async function renderReleaseTab(tabEl) {
  if (!tabEl) return;
  var version = 'V1.0.0';
  try {
    var v = await window.api.app.getDisplayVersion();
    version = v || version;
  } catch (e) { /* 版本展示失败时使用产品标签回退 */ }
  if (currentSettingsTab !== 'release') return;
  tabEl.style.display = 'flex';
  tabEl.style.flexDirection = 'column';
  tabEl.style.flex = '1';
  tabEl.innerHTML =
    '<div class="data-panel" style="margin-bottom:16px;flex-shrink:0">' +
      '<div class="data-panel-head"><div class="data-panel-title">' + t('版本与安装') + '</div><div class="card-subtitle">' + t('当前版本: ') + escapeHtml(version) + '</div></div>' +
      '<div class="card-body" style="padding:16px;line-height:1.8">' +
        '<div style="display:flex;gap:10px;align-items:flex-start;padding:12px 14px;border:1px solid var(--warning);background:color-mix(in srgb, var(--warning) 8%, transparent);border-radius:6px;margin-bottom:14px">' +
          icon('alert', { size: 18, color: 'var(--warning)' }) +
          '<div><strong>' + t('自动更新已正式退役') + '</strong><div style="margin-top:4px;color:var(--text-secondary)">' + t('应用不会下载、校验、解压、应用或自动回滚更新包。') + '</div></div>' +
        '</div>' +
        '<div class="settings-row"><div class="settings-label"><span>' + t('批准的安装流程') + '</span><span>' + t('生产环境仅接受项目负责人批准的 Windows 签名安装包，由部署人员按发布清单执行安装。') + '</span></div></div>' +
        '<div class="settings-row"><div class="settings-label"><span>' + t('安装前核对') + '</span><span>' + t('部署前应核对 Authenticode、SHA-256、SBOM、provenance 与备份记录。') + '</span></div></div>' +
        '<div class="settings-row"><div class="settings-label"><span>' + t('回退方式') + '</span><span>' + t('回退由部署人员使用批准的签名回退包执行，应用不提供自动回滚。') + '</span></div></div>' +
        '<div style="margin-top:14px;padding:10px 14px;background:var(--bg-secondary);border-radius:6px;color:var(--text-secondary)">' + t('如需升级或回退，请联系项目负责人或部署人员。') + '</div>' +
      '</div>' +
    '</div>';
}



// ── Phase 8 · AI 路由策略卡（异步渲染，在 renderSettingsTabContent 后调用）──────

async function _renderAiRoutingCard() {
  var bodyEl = document.getElementById('aiRoutingCardBody');
  if (!bodyEl) return;

  var status = null;
  var routingCfg = null;
  var allProviders = [];
  try {
    // IpcResult 统一格式：两个 handler 均返回 {ok,data,timestamp}，必须解包到 .data 再读字段，
    // 否则 routingCfg.policy / status.effective_policy 全为 undefined → 卡片无高亮、当前模式空白。
    var _st = await window.api.orchestrator.getStatus();
    status = gwUnwrap(_st, null);
    var _rc = await window.api.routing.getConfig();
    routingCfg = gwUnwrap(_rc, null);
    var _ps = await window.api.model.listProviders();
    allProviders = gwUnwrap(_ps, []) || [];
  } catch (e) { /* 忽略 */ }

  var badgesEl = document.getElementById('settingsAiOverviewBadges');
  if (!document.body.contains(bodyEl)) return;
  if (!status || !routingCfg) {
    if (badgesEl && document.body.contains(badgesEl)) {
      badgesEl.innerHTML = '<span class="tag tag-warning">' + t('路由状态未知') + '</span>';
    }
    bodyEl.innerHTML = '<div class="settings-row"><span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('编排器服务不可用') + '</span></div>';
    return;
  }

  var localProviders = allProviders.filter(function(p) { return p.provider_type === 'local' && p.enabled; });
  var cloudProviders = allProviders.filter(function(p) { return p.provider_type === 'cloud' && p.enabled; });

  if (badgesEl && document.body.contains(badgesEl)) {
    var modeShortMap = { cloud_only: '纯云端', local_only: '纯本地', hybrid: '混合' };
    var effModeText = t(modeShortMap[status.effective_policy] || status.effective_policy || '纯云端');
    var readyCloud = cloudProviders.filter(function(p) { return !!p.api_key_configured; }).length;
    var enabledTotal = allProviders.filter(function(p) { return !!p.enabled; }).length;
    badgesEl.innerHTML =
      '<span class="tag settings-ai-badge-mode">' + t('当前：') + escapeHtml(effModeText) + '</span>' +
      '<span class="tag tag-draft">' + escapeHtml(t('已启用 {n} 个', { n: enabledTotal })) + '</span>' +
      '<span class="tag tag-draft">' + escapeHtml(t('云端就绪 {n}', { n: readyCloud })) + '</span>' +
      '<span class="tag ' + (localProviders.length > 0 ? 'tag-success' : 'tag-draft') + '">' + escapeHtml(t('本地 {n}', { n: localProviders.length })) + '</span>';
  }

  function modeBtn(mode, icon, label, desc) {
    var active = routingCfg.policy === mode;
    var disabled = (mode !== 'cloud_only') && localProviders.length === 0;
    // #23：用 .route-mode-card[.active][.disabled] 类承载选中高亮（CSS 变量驱动），
    //      选中项有明显边框高亮 var(--primary) + 背景微染 + 右上角 ✓ 角标，点击切换跟随。
    var cls = 'route-mode-card' + (active ? ' active' : '') + (disabled ? ' disabled' : '');
    return '<div class="' + cls + '" ' + (disabled ? '' : gwAction('settings.setRoutingMode', mode)) + '>' +
      (active ? '<span class="route-mode-check">✓</span>' : '') +
      '<div class="route-mode-icon">' + icon + '</div>' +
      '<div class="route-mode-label">' + label + '</div>' +
      '<div class="route-mode-desc">' + desc + '</div>' +
      (disabled ? '<div class="route-mode-warn">' + t('需先配置本地模型') + '</div>' : '') +
    '</div>';
  }

  function providerOpt(p) {
    return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.name) + ' (' + escapeHtml(p.model_name || '') + ')</option>';
  }

  var effectiveLabel = { cloud_only:'纯云端（当前）', local_only:'纯本地（当前）', hybrid:'混合（当前）' }[status.effective_policy] || status.effective_policy;
  var hasLocal = status.local_available;

  // ── 左栏：路由策略（路径选择 + 当前生效模式）──────────────────────────
  var leftHtml =
    '<div class="settings-label" style="margin-bottom:8px"><span>' + t('路由策略') + '</span><span>' + t('选择 AI 调用路径') + '</span></div>' +
    '<div class="route-mode-rail">' +
      modeBtn('cloud_only', icon('cloud', { size: 20 }),   t('纯云端'), t('现有行为，始终脱敏外发')) +
      modeBtn('local_only', icon('monitor', { size: 20 }), t('纯本地'), t('原始数据，断网可用')) +
      modeBtn('hybrid',     icon('shuffle', { size: 20 }), t('混合'),   t('本地优先，难题升级云端')) +
    '</div>' +
    // 当前有效模式（紧随路由策略，说明所选路径实际落定结果）
    '<div class="route-effective-note">' +
      '<span class="settings-label-title">' + t('当前有效模式') + '</span>' +
      '<span style="font-size:calc(12px * var(--font-scale));font-weight:700;color:' + (hasLocal ? 'var(--primary)' : 'var(--text-muted)') + '">' + escapeHtml(t(effectiveLabel)) + '</span>' +
      '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('无本地模型时强制为纯云端') + '</span>' +
    '</div>';

  // ── 右栏：模型绑定 + 调用选项 ─────────────────────────────────────────
  var rightHtml =
    // 本地模型选择（仅当有本地 provider 时显示）
    (localProviders.length > 0 ? (
      '<div class="settings-row" style="margin-top:14px">' +
        '<div class="settings-label"><span>' + t('交互主力（14B）') + '</span><span>' + t('高频交互，速度优先') + '</span></div>' +
        // B8修复：空值传 null；统一入口负责 capability 与 IpcResult 错误提示。
        '<select class="setting-select" id="aiRoutingInteractive" ' + gwAction.on('change', 'settings.routingInteractiveChange') + '>' +
          '<option value="">' + t('— 未配置 —') + '</option>' +
          localProviders.map(providerOpt).join('') +
        '</select>' +
      '</div>' +
      '<div class="settings-row">' +
        '<div class="settings-label"><span>' + t('离线深度（32B）') + '</span><span>' + t('批量报告，精度优先') + '</span></div>' +
        '<select class="setting-select" id="aiRoutingDeep" ' + gwAction.on('change', 'settings.routingDeepChange') + '>' +
          '<option value="">' + t('— 与交互主力相同 —') + '</option>' +
          localProviders.map(providerOpt).join('') +
        '</select>' +
      '</div>'
    ) : '') +

    // 升级阈值（仅 hybrid 显示）
    (routingCfg.policy === 'hybrid' ? (
      '<div class="settings-row" style="margin-top:10px">' +
        '<div class="settings-label"><span>' + t('升级阈值 TrustScore') + '</span><span>' + t('低于此值自动升级到云端 (0-1)') + '</span></div>' +
        '<input class="setting-input" type="number" min="0" max="1" step="0.05" style="width:90px" ' +
          'value="' + (routingCfg.trust_escalation_threshold || 0.60) + '" ' +
          gwAction.on('change', 'settings.routingThresholdChange') + '>' +
      '</div>'
    ) : '') +

    // P3-1：调用模式（单段 / 两段式诊断+开方）
    '<div class="settings-row" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border)">' +
      '<div class="settings-label"><span>' + t('调用模式') + '</span><span>' + t('两段式=先诊断后开方，输出更短、根治截断（计 2 次外发）') + '</span></div>' +
      '<select class="setting-select" id="aiRoutingCallMode" style="width:200px" ' + gwAction.on('change', 'settings.routingCallModeChange') + '>' +
        '<option value="single"' + (routingCfg.call_mode !== 'two_stage' ? ' selected' : '') + '>' + t('单段调用（默认）') + '</option>' +
        '<option value="two_stage"' + (routingCfg.call_mode === 'two_stage' ? ' selected' : '') + '>' + t('两段式（诊断 + 开方）') + '</option>' +
      '</select>' +
    '</div>' +

    // G7：LLM 工具调用回路（agentic，≤2 轮只读工具，默认关闭）
    '<div class="settings-row" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border)">' +
      '<div class="settings-label"><span>' + t('工具调用回路') + '</span><span>' + t('开启后大模型可在作答前请求本地只读工具（衡算/历史统计/单位换算）核实数据，最多 2 轮；结果脱敏后回灌。默认关闭') + '</span></div>' +
      '<label style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale))">' +
        '<input type="checkbox" id="aiRoutingToolLoop" style="width:auto;margin:0"' + (routingCfg.tool_loop_enabled ? ' checked' : '') +
          ' ' + gwAction.on('change', 'settings.routingToolLoopChange') + '> ' +
        t('启用') +
      '</label>' +
    '</div>';
    // V6.8 S5-2：「反哺语料」页已撤下（语料照常后台积累），导出入口在「数据与支持 → 语料导出」。

  bodyEl.innerHTML =
    '<div class="ai-routing-2col">' +
      '<div class="ai-routing-left">' + leftHtml + '</div>' +
      '<div class="ai-routing-right">' + rightHtml + '</div>' +
    '</div>';

  // 回填已选 provider
  if (routingCfg.interactive_provider_id) {
    var sel1 = document.getElementById('aiRoutingInteractive');
    if (sel1) sel1.value = routingCfg.interactive_provider_id;
  }
  if (routingCfg.deep_provider_id) {
    var sel2 = document.getElementById('aiRoutingDeep');
    if (sel2) sel2.value = routingCfg.deep_provider_id;
  }
}

window._saveRoutingConfig = async function(patch, quietSuccess) {
  try {
    var result = await window.setRoutingConfigWithCapability(patch);
    if (result === null) return false;
    if (!result || !result.ok) {
      showToast(t('保存失败: ') + gwApiErr(result, t('未知错误')), 'error');
      return false;
    }
    if (!quietSuccess) showToast(t('已保存'), 'success');
    return true;
  } catch (e) {
    showToast(t('保存失败: ') + gwApiErr(e, t('未知错误')), 'error');
    return false;
  }
};

window._setRoutingMode = async function(mode) {
  try {
    var saved = await window._saveRoutingConfig({ policy: mode }, true);
    if (!saved) return;
    // F-6 修复：同步更新顶栏网络按钮 + 侧边栏路由状态标签
    var s = null;
    try { var _s = await window.api.orchestrator.getStatus(); s = gwUnwrap(_s, null); } catch (_e) { /* 忽略 */ }
    if (typeof applyRoutingMode === 'function') {
      applyRoutingMode(mode, s ? !!s.local_available : false);
    }
    showToast(t('路由策略已切换为：') + t({ cloud_only:'纯云端', local_only:'纯本地', hybrid:'混合' }[mode]), 'success');
    _renderAiRoutingCard(); // 刷新卡片
  } catch (e) { showToast(t('切换失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

// ── ML 智能引擎打包 ────────────────────────────────────────────────────────────

async function _checkSettingsMlBundleStatus() {
  var statusEl = document.getElementById('settingMlBundleStatus');
  if (!statusEl) return;
  try {
    var bs = await window.api.ml.getBundleStatus();
    if (bs && bs.bundleExists) {
      statusEl.innerHTML =
        '<span class="tag tag-done" style="font-size:calc(11px * var(--font-scale));display:inline-flex;align-items:center;gap:3px">' + icon('check', { size: 12, color: 'currentColor' }) + t('已打包') + '</span>' +
        ' <span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('独立可执行文件就绪，无需 Python') + '</span>';
    } else {
      statusEl.innerHTML =
        '<span class="tag tag-draft" style="font-size:calc(11px * var(--font-scale))">' + t('未打包') + '</span>' +
        ' <span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('当前使用 Python 脚本模式启动') + '</span>';
    }
  } catch (e) {
    statusEl.innerHTML = '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('（重启应用后检测）') + '</span>';
  }
}

window.settingsSavePythonPath = async function() {
  var input = document.getElementById('settingPythonPath');
  if (!input) return;
  var p = input.value.trim();
  try {
    // Z1 ㊿：通道改为返回 ipcErr（不再 throw）——必须按 ok 判定，否则非法路径会被当成保存成功
    var saved = await window.api.ml.setPythonPath(p);
    if (!saved || saved.ok === false) { showToast(t('保存失败: ') + gwApiErr(saved, t('未知错误')), 'error'); return; }
    input.classList.remove('setting-modified');
    showToast(t('Python 路径已保存') + (p ? ': ' + p : t('（已清空，使用系统默认）')), 'success');
  } catch (e) {
    showToast(t('保存失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

// #30：系统设置 Python 路径浏览/自动扫描（复用 ML 监控同款 IPC，以系统设置为主，写同一 ml_python_path）
function _settingsPyDepsBadge(hasDeps) {
  return hasDeps
    ? '<span class="tag tag-success" style="font-size:calc(10px * var(--font-scale))">' + t('依赖齐全') + '</span>'
    : '<span class="tag tag-awaiting" style="font-size:calc(10px * var(--font-scale))">' + t('缺 ML 依赖') + '</span>';
}
window.settingsBrowsePythonPath = async function() {
  var res;
  try { res = await window.api.ml.browsePythonPath(); } catch (e) { showToast(t('打开文件对话框失败'), 'error'); return; }
  if (!res || res.canceled) return;
  var input = document.getElementById('settingPythonPath');
  if (input) { input.value = res.path || ''; input.classList.add('setting-modified'); }
  var box = document.getElementById('settingPyDetectResult');
  if (box) box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px">' +
    '<span>' + escapeHtml(res.version || t('已选择')) + '</span>' + _settingsPyDepsBadge(res.hasDeps) +
    (res.hasDeps ? '' : '<span style="color:var(--warning)">' + t('该 Python 缺少 ML 依赖，脚本模式无法启动；可改用打包 exe 或先安装 requirements.txt') + '</span>') +
    '<span style="color:var(--text-muted)">' + t('点「保存」生效') + '</span></div>';
};
window.settingsAutoDetectPython = async function() {
  var box = document.getElementById('settingPyDetectResult');
  var btn = document.getElementById('settingAutoDetectPyBtn');
  if (btn) btn.disabled = true;
  if (box) box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:6px">' + t('探测中…') + '</div>';
  var res;
  try { res = await window.api.ml.autoDetectPython(); }
  catch (e) { if (box) box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--danger);margin-top:6px">' + t('探测失败: ') + escapeHtml(e.message || '') + '</div>'; if (btn) btn.disabled = false; return; }
  if (btn) btn.disabled = false;
  var list = (res && res.candidates) ? res.candidates : [];
  if (!list.length) { if (box) box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--warning);margin-top:6px">' + t('未探测到已安装的 Python；请用「浏览…」手动选择，或安装 Python 3.10+') + '</div>'; return; }
  window._settingsDetectedPythons = list;
  var rows = list.map(function(c, i) {
    var isRec = (res.recommended && c.path === res.recommended);
    return '<div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;margin-top:6px;' + (isRec ? 'background:color-mix(in srgb,var(--accent) 8%,transparent)' : '') + '">' +
      '<div style="flex:1;min-width:0">' +
        '<div class="mono" style="font-size:calc(11px * var(--font-scale));white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="' + escapeHtml(c.path) + '">' + escapeHtml(c.path) + '</div>' +
        '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:2px;display:flex;align-items:center;gap:6px">' + escapeHtml(c.version || '') + _settingsPyDepsBadge(c.hasDeps) + (isRec ? '<span class="tag tag-done" style="font-size:calc(10px * var(--font-scale))">' + t('推荐') + '</span>' : '') + '</div>' +
      '</div>' +
      '<button class="btn btn-outline btn-xs" style="flex-shrink:0" ' + gwAction('settings.pickDetectedPython', i) + '>' + t('选用') + '</button>' +
    '</div>';
  }).join('');
  if (box) box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-top:6px">' + t('探测到 {n} 个 Python：', { n: list.length }) + '</div>' + rows;
};
window.settingsPickDetectedPython = function(idx) {
  var list = window._settingsDetectedPythons || [];
  var c = list[idx];
  if (!c) return;
  var input = document.getElementById('settingPythonPath');
  if (input) { input.value = c.path || ''; input.classList.add('setting-modified'); }
  if (!c.hasDeps) showToast(t('该 Python 缺少 ML 依赖，脚本模式无法启动；建议改用打包 exe'), 'warning');
  showToast(t('已选用，点「保存」生效'), 'info');
};

window.settingsBuildMlExe = function() {
  // 改为「后台打包」：交给全局打包胶囊（pages/ml-build-capsule.js）——右下角胶囊显示阶段进度、
  // 可转后台继续操作、点胶囊回看实时日志、完成后弹「立即重启应用」确认。设置页按钮不再阻塞。
  if (window.MlBuildCapsule) {
    window.MlBuildCapsule.start();
    window.MlBuildCapsule.openLog();   // 先展开日志让用户看到启动，可随时点「转后台」收起
  } else {
    showToast(t('打包组件未就绪，请重启应用后重试'), 'error');
  }
};

// ── W-33 用户管理 Tab ──────────────────────────────────────────────────────────

// V6.8 S3-4（R16/R18）：单机档下管理员隐式具备全部业务职责，「业务职责授权」整块不显示；受控档仍逐项授权。
// 档位读不到按受控档处理（显示），与服务端职责授权同口径 fail-closed。
var _hideDutyGrant = false;
window.settingsDutyGrantHidden = function (profileResponse) {
  return !!(profileResponse && profileResponse.ok !== false && profileResponse.data && profileResponse.data.profile === 'single_user');
};
async function renderUserManagementTab(tabEl) {
  if (!tabEl) return;
  var actor = currentUserInfo;
  var seq = ++_settingsUsersLoad;
  var profileRes = await (window.api.settingsControl && window.api.settingsControl.getSecurityProfile ? window.api.settingsControl.getSecurityProfile() : Promise.resolve(null)).catch(function() { return null; });
  if (seq !== _settingsUsersLoad || currentUserInfo !== actor || tabEl.isConnected === false) return;
  var res = await window.api.auth.listUsers().catch(function() { return null; });
  if (seq !== _settingsUsersLoad || currentUserInfo !== actor || tabEl.isConnected === false) return;
  _hideDutyGrant = window.settingsDutyGrantHidden(profileRes);
  if (!res || res.ok === false) {
    tabEl.innerHTML = '<div class="gw-card p-6"><p style="color:var(--danger)">' + escapeHtml(gwApiErr(res, t('权限不足'))) + '</p></div>';
    return;
  }
  var users = res.data || [];
  var roleLabels = { admin: '管理员', operator: '操作员' };

  var rows = users.map(function(u) {
    var isCurrentUser = typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.id === u.id;
    return '<tr>' +
      '<td style="padding:6px 10px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(u.display_name) + (isCurrentUser ? ' <span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('(当前)') + '</span>' : '') + '</td>' +
      '<td style="padding:6px 10px;font-family:var(--font-mono);font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(u.username) + '</td>' +
      '<td style="padding:6px 10px"><span class="tag ' + (u.role === 'admin' ? 'tag-warning' : 'tag-draft') + '">' + escapeHtml(t(roleLabels[u.role] || u.role)) + '</span></td>' +
      '<td style="padding:6px 10px;font-size:calc(11px * var(--font-scale));color:' + (u.is_active ? 'var(--success)' : 'var(--text-muted)') + '">' + (u.is_active ? t('活跃') : t('已停用')) + '</td>' +
      '<td style="padding:6px 10px;font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + escapeHtml((u.last_login_at || '').slice(0, 16) || '—') + '</td>' +
      '<td style="padding:6px 10px;white-space:nowrap">' +
        // V6.7 J38：**业务职责授权对每一行都要给入口**，管理员与当前用户也不例外。
        // 生产范围授权（access_scopes）admin 天然全域（production-batch-access-service 里
        // `role === 'admin'` 直接放行），给了也没意义，所以仍只对非管理员显示；
        // 但业务职责授权（governance_acl_grants）**没有任何管理员旁路**——assertAccess
        // 逐条查授权行，admin 一样会被 GOV_ACCESS_DENIED 挡下。此前这个入口挂在
        // 「生产范围授权」按钮里、而该按钮对管理员和当前用户都不渲染 ⇒ 首客机上只有
        // 一个 admin 用户（他自己），于是 J37 把表单里的枚举补全之后，**表单本身仍然
        // 打不开**：模型注册要的 MODEL_VALIDATION + CREATE 还是授不出去。
        (currentUserInfo && currentUserInfo.role === 'admin' ?
          '<button class="btn btn-outline btn-xs" ' + gwAction('settings.labVerifiers', u.id, u.username) + '>' + t('化验核验权限') + '</button>' : '') +
        '<button class="btn btn-outline btn-xs" ' + gwAction('settings.workbookPermission', u.id, u.username) + '>' + t('本机读表授权') + '</button>' +
        (_hideDutyGrant ? '' : '<button class="btn btn-outline btn-xs" ' + gwAction('settings.manageDuties', u.id, u.display_name) + ' style="margin-right:4px">' + t('业务职责授权') + '</button>') +
        (isCurrentUser
          ? '<button class="btn btn-outline btn-xs" ' + gwAction('settings.showChangePasswordModal') + '>' + t('修改密码') + '</button>'
          : '<button class="btn btn-outline btn-xs" ' + gwAction('settings.resetPassword', u.id, u.username) + ' style="margin-right:4px">' + t('重置密码') + '</button>' +
          (u.role !== 'admin'
            ? '<button class="btn btn-outline btn-xs" ' + gwAction('settings.manageScopes', u.id, u.display_name) + ' style="margin-right:4px">' + t('生产范围授权') + '</button>' +
              '<button class="btn btn-outline btn-xs" ' + gwAction('settings.promoteToAdmin', u.id, u.display_name) + ' style="margin-right:4px">' + t('升为管理员') + '</button>'
            : '') +
          (u.is_active
            ? '<button class="btn btn-danger btn-xs" ' + gwAction('settings.deactivateUser', u.id, u.display_name) + '>' + t('停用') + '</button>'
            : '<button class="btn btn-outline btn-xs" ' + gwAction('settings.activateUser', u.id) + '>' + t('启用') + '</button>')
        ) +
      '</td>' +
    '</tr>';
  }).join('');

  tabEl.innerHTML =
    '<div class="gw-card p-6">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">' +
        '<div><h3 style="margin:0;font-size:calc(14px * var(--font-scale))">' + t('用户管理') + '</h3>' +
        '<p style="color:var(--text-muted);font-size:calc(11px * var(--font-scale));margin:4px 0 0">' + t('管理员可创建操作员账户、重置密码、停用账户') + '</p></div>' +
        '<button class="btn btn-primary btn-sm" ' + gwAction('settings.createUser') + '>' + t('+ 新建用户') + '</button>' +
      '</div>' +
      '<table class="data-table"><thead><tr>' +
        '<th>' + t('姓名') + '</th><th>' + t('用户名') + '</th><th>' + t('角色') + '</th><th>' + t('状态') + '</th><th>' + t('最近登录') + '</th><th>' + t('操作') + '</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table>' +
    '</div>';
}

window.settingsCreateUser = function() {
  showModal(t('新建用户'),
    '<div style="display:flex;flex-direction:column;gap:10px">' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('姓名 *') + '</label><input class="form-input" id="newUserDisplayName" placeholder="' + t('如：张工') + '" style="margin-top:3px"></div>' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('用户名 *') + '</label><input class="form-input" id="newUserUsername" placeholder="' + t('如：zhangsan') + '" style="margin-top:3px"></div>' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('角色') + '</label>' +
        '<select class="form-select" id="newUserRole" style="margin-top:3px"><option value="operator">' + t('操作员') + '</option><option value="admin">' + t('管理员') + '</option></select></div>' +
      '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('密码至少8位，且必须包含大写字母、小写字母和数字') + '</label><div style="position:relative;margin-top:3px"><input class="form-input" type="password" id="newUserPassword" style="padding-right:36px;width:100%;box-sizing:border-box"><span class="auth-toggle-pwd" ' + gwAction('settings.togglePwdVisibility', 'newUserPassword') + ' title="' + t('显示/隐藏密码') + '">' + icon('eye',{size:14}) + '</span></div></div>' +
    '</div>',
    '<button class="btn btn-outline" ' + gwAction('settings.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('settings.doCreateUser') + '>' + t('创建') + '</button>'
  );
};

window._doCreateUser = async function() {
  var dn  = ((document.getElementById('newUserDisplayName') || {}).value || '').trim();
  var un  = ((document.getElementById('newUserUsername')    || {}).value || '').trim();
  var rl  = ((document.getElementById('newUserRole')        || {}).value || 'operator');
  var pwd = ((document.getElementById('newUserPassword')    || {}).value || '');
  if (!dn || !un || !pwd) { showToast(t('请填写所有必填项'), 'error'); return; }
  var res = await window.api.auth.createUser({ username: un, displayName: dn, role: rl, password: pwd });
  if (!res || res.ok === false) { showToast(t('创建失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal(); showToast(t('用户 ') + dn + t(' 已创建'), 'success'); renderSettings();
};

window.settingsResetPassword = function(id, username) {
  showModal(t('重置密码 — ') + escapeHtml(username),
    '<div><label style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('密码至少8位，且必须包含大写字母、小写字母和数字') + '</label><div style="position:relative;margin-top:4px"><input class="form-input" type="password" id="resetPwdInput" style="padding-right:36px;width:100%;box-sizing:border-box"><span class="auth-toggle-pwd" ' + gwAction('settings.togglePwdVisibility', 'resetPwdInput') + ' title="' + t('显示/隐藏密码') + '">' + icon('eye',{size:14}) + '</span></div></div>',
    '<button class="btn btn-outline" ' + gwAction('settings.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('settings.doResetPassword', id) + '>' + t('确认重置') + '</button>'
  );
};

window._doResetPassword = async function(id) {
  var pwd = ((document.getElementById('resetPwdInput') || {}).value || '');
  if (!pwd) { showToast(t('请输入新密码'), 'error'); return; }
  var res = await window.api.auth.resetPassword(id, pwd);
  if (!res || res.ok === false) { showToast(t('重置失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal(); showToast(t('密码已重置'), 'success');
};

// ── V6.3 S4 生产范围授权（user_access_scopes）──────────────────────────────────
// 授权对象已由用户管理表格锁定（id 来自服务端 listUsers，不是自由输入）；
// 厂区/装置/工艺一律来自 accessScope:listDictionary 的服务端字典下拉，不出现裸输入框。

window._scopeModalUserId = null;
window._scopeModalDictionary = null;

function _scopeSelectOptions(codes) {
  return (codes || []).map(function(c) { return { value: c, label: c }; });
}

async function _renderScopeModalBody(userId, displayName) {
  var listRes = await window.api.accessScope.listForUser(userId).catch(function() { return null; });
  var dictRes = window._scopeModalDictionary || await window.api.accessScope.listDictionary().catch(function() { return null; });
  window._scopeModalDictionary = dictRes;
  if (!dictRes || dictRes.ok === false) {
    return '<p style="color:var(--danger)">' + escapeHtml(gwApiErr(dictRes, t('权限不足'))) + '</p>';
  }
  var scopes = (listRes && listRes.ok !== false && listRes.data) ? listRes.data : [];
  var dict = dictRes.data || { plants: [], units: [], processes: [] };

  var rows = scopes.length
    ? scopes.map(function(s) {
        var parts = [];
        if (s.process_code) parts.push(t('工艺') + '：' + escapeHtml(s.process_code));
        if (s.plant_code) parts.push(t('厂区') + '：' + escapeHtml(s.plant_code));
        if (s.unit_code) parts.push(t('装置') + '：' + escapeHtml(s.unit_code));
        if (!parts.length) parts.push(t('（不限定，等同全域）'));
        return '<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--border)">' +
          '<span style="font-size:calc(12px * var(--font-scale))">' + parts.join('　') + '</span>' +
          '<button class="btn btn-danger btn-xs" ' + gwAction('settings.revokeScope', s.scope_id, userId, displayName) + '>' + t('回收') + '</button>' +
        '</div>';
      }).join('')
    : '<p style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + t('该用户当前没有任何生产范围授权，无法创建或列出生产批次。') + '</p>';

  var processOptions = (dict.processes || []).map(function(p) { return { value: p.code, label: p.name ? (p.name + '（' + p.code + '）') : p.code }; });

  return '<div style="display:flex;flex-direction:column;gap:14px">' +
    '<div><h4 style="margin:0 0 6px;font-size:calc(12px * var(--font-scale))">' + t('已授予的范围') + '</h4>' + rows + '</div>' +
    '<div>' +
      '<h4 style="margin:0 0 6px;font-size:calc(12px * var(--font-scale))">' + t('新增授权') + '</h4>' +
      '<p style="color:var(--text-muted);font-size:calc(11px * var(--font-scale));margin:0 0 8px">' + t('至少选择一项；未选定的维度视为不限定（该维度全放行）。') + '</p>' +
      gwField({ label: t('工艺'), control: gwSelect({ id: 'scopeGrantProcess', placeholder: t('不限定'), options: processOptions }) }) +
      gwField({ label: t('厂区'), control: gwSelect({ id: 'scopeGrantPlant', placeholder: t('不限定'), options: _scopeSelectOptions(dict.plants) }) }) +
      gwField({ label: t('装置'), control: gwSelect({ id: 'scopeGrantUnit', placeholder: t('不限定'), options: _scopeSelectOptions(dict.units) }) }) +
    '</div>' +
    // V6.7 J38：业务职责授权已挪到自己的弹层（用户列表里每一行都有入口）。
    // 留在这里的话，它就只对"非管理员且非当前用户"可见——首客机上唯一的 admin 永远打不开。
    (_hideDutyGrant ? '' : '<p style="color:var(--text-muted);font-size:calc(11px * var(--font-scale));margin:0">' +
      t('业务职责授权（模型验证、决策等）在用户列表的「业务职责授权」按钮里。') +
    '</p>') +
  '</div>';
}

// ── V6.4 D1 业务职责授权（governance_acl_grants）────
// 生产范围授权回答的是“这个人能碰哪些厂区/装置/工艺”，业务职责授权回答的是
// “这个人在某个具体资源上担的是什么职责、能做哪个动作”。后者此前**没有任何写入路径**：
// grantAccess 全仓库零调用者，而十余处 assertResourceAccess 一律 fail-closed，
// 于是权威证据快照、决策候选流水线等能力对所有人永久不可达（管理员也没有旁路）。
// 这里补上具名 admin 入口；职责分离规则（不得自授复核/批准/验证/激活）仍由服务端把守。
function _settingsDutyPage(res, userId, displayName, first) {
  var data = res && res.ok === true && res.data;
  if (!data || !Array.isArray(data.rows) || data.rows.length > 200 ||
      !(data.nextCursor === null || typeof data.nextCursor === 'string')) {
    return '<p role="alert">' + t('业务职责读取失败或已变化，请重新打开。') + '</p>';
  }
  var live = data.rows;
  var granted = live.length
    ? live.map(function(g) {
        return '<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--border)">' +
          '<span style="font-size:calc(12px * var(--font-scale))">' +
            escapeHtml(g.business_duty) + '　' + escapeHtml(g.action) + '　' +
            escapeHtml(g.resource_type) + '：' + escapeHtml(String(g.resource_id || '')) +
          (g.self_review === 1 ? ' · ' + t('本人授予，受控档不生效') : '') + '</span>' +
          '<button class="btn btn-danger btn-xs" ' + gwAction('settings.revokeDuty', String(g.id), userId, displayName) + '>' + t('回收') + '</button>' +
        '</div>';
      }).join('')
    : '<p style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + t('该用户当前没有任何业务职责授权。没有职责授权就无法发布权威证据快照或推进决策候选。') + '</p>';

  if (!first) granted += '<button type="button" class="btn btn-outline btn-xs" ' +
    gwAction('settings.dutyPage', userId, displayName, null) + '>' + t('回到首页') + '</button>';
  if (data.nextCursor) granted += '<button type="button" class="btn btn-outline btn-xs" ' +
    gwAction('settings.dutyPage', userId, displayName, data.nextCursor) + '>' + t('更早的职责') + '</button>';
  return granted;
}

async function _loadEarlierDuties(userId, displayName, cursor, button) {
  var dialog = document.getElementById('globalModal');
  var box = dialog && dialog.querySelector('[data-duty-page]');
  if (!box || !box.contains(button) || box.hasAttribute('aria-busy')) return;
  if (dialog._dutiesOwner !== currentUserInfo || !currentUserInfo || currentUserInfo.role !== 'admin' ||
      _hideDutyGrant || currentSettingsTab !== 'users') { box.textContent = ''; return; }
  box.setAttribute('aria-busy', 'true');
  var res = await window.api.governance.listDuties(userId, cursor).catch(function() { return null; });
  if (!box.isConnected || dialog.classList.contains('closing')) return;
  box.removeAttribute('aria-busy');
  if (dialog._dutiesOwner !== currentUserInfo || !currentUserInfo || currentUserInfo.role !== 'admin' ||
      _hideDutyGrant || currentSettingsTab !== 'users') { box.textContent = ''; return; }
  box.innerHTML = _settingsDutyPage(res, userId, displayName, cursor === null);
  box.scrollIntoView({ block: 'start' });
}

async function _renderGovernanceDutyBlock(userId, displayName) {
  var listRes = await window.api.governance.listDuties(userId, null).catch(function() { return null; });
  // V6.7 J42：这条 IPC 要的是**工艺码字符串**（`batchLineage:list` 的 schema 是
  // `z.string().optional()`），此前传的是 `{ limit: 200 }` ⇒ 服务端一律回「参数 不合法」，
  // 而调用处 `.catch` 成 null、非 ok 也当空数组 ⇒ **生产批次下拉恒空、还不报错**。
  // 后果：PRODUCTION_BATCH 这一类职责（建任务冻结权威证据快照要的那条）在界面上仍然授不出去。
  // 传 undefined = 全部有权限的批次；失败要如实说，而不是装作"没有批次"。
  var batchRes = await window.api.batchLineage.list().catch(function(e) { return { ok: false, errorMsg: String(e && e.message || e) }; });
  var batchListFailed = !batchRes || batchRes.ok === false;
  var batchRows = (!batchListFailed && batchRes.data)
    ? (Array.isArray(batchRes.data) ? batchRes.data : (batchRes.data.rows || batchRes.data.items || []))
    : [];
  var batchOptions = batchRows.map(function(b) {
    var id = String(b.id || b.batch_id || '');
    var label = (b.batch_no || id) + (b.process_code ? '（' + b.process_code + '）' : '');
    return { value: id, label: label };
  }).filter(function(o) { return o.value; });

  var granted = '<div data-duty-page aria-live="polite">' + _settingsDutyPage(listRes, userId, displayName, true) + '</div>';

  return '<div>' +
    '<h4 style="margin:0 0 6px;font-size:calc(12px * var(--font-scale))">' + t('业务职责授权') + '</h4>' +
    '<p style="color:var(--text-secondary);font-size:calc(11px * var(--font-scale));margin:0 0 8px">' + t('受控档按项授权。本人授予的复核、批准、验证或激活职责不生效；如需更换，请先回收，再由其他管理员授予。') + '</p>' +
    granted +
    '<p style="color:var(--text-muted);font-size:calc(11px * var(--font-scale));margin:8px 0">' + t('生产批次的「执行」职责由工艺工程师承担；由已确认批次建任务时自动冻结权威证据快照，需要该职责。') + '</p>' +
    // V6.7 J37：三个枚举此前都被截断了——资源类型只给「生产批次」1/11 种、职责 3/8、动作 3/11。
    // 后果是**管理员在产品里授不出模型注册要的那条权限**（MODEL_VALIDATION + CREATE），
    // 于是模型资格/注册对所有人不可达（装机态实测原话：「缺少匹配 action、resource
    // 与生产作用域的业务授权」）。IPC 与服务层一直支持全部枚举，缺的只是界面把它们给出来。
    gwField({ label: t('资源类型'), control: gwSelect({ id: 'dutyGrantResourceType', placeholder: t('请选择资源类型'), options: [
      { value: 'PRODUCTION_BATCH', label: t('生产批次') },
      { value: 'MODEL_VALIDATION', label: t('模型验证（注册/晋级/激活）') },
      { value: 'GRAPH_REVISION', label: t('图谱修订') },
      { value: 'FIELD_SEMANTIC', label: t('字段语义') },
      { value: 'MECHANISM_ASSERTION', label: t('机理断言') },
      { value: 'CAUSAL_ASSERTION', label: t('因果断言') },
      { value: 'RECONCILIATION_MODEL', label: t('衡算校正模型') },
      { value: 'DECISION_CANDIDATE', label: t('决策候选') },
      { value: 'DECISION', label: t('决策') },
      { value: 'EXPORT', label: t('导出') }
    ], attrs: gwAction.on('change', 'settings.dutyResourceTypeChanged') }) }) +
    // 资源标识：生产批次仍走下拉（选择优于输入）；其它类型的标识形状各不相同
    // （如模型验证是 training:<训练收据号>），给输入框并在 placeholder 里写清格式。
    '<div id="dutyGrantBatchWrap">' +
      gwField({ label: t('生产批次'), control: gwSelect({ id: 'dutyGrantBatch', placeholder: t('请选择生产批次'), options: batchOptions }) }) +
      (batchListFailed
        ? '<p style="color:var(--danger);font-size:calc(11px * var(--font-scale));margin:0 0 8px">' +
          escapeHtml(t('生产批次读取失败：') + gwApiErr(batchRes, t('未知错误'))) + '</p>'
        : (batchOptions.length === 0
          ? '<p style="color:var(--text-muted);font-size:calc(11px * var(--font-scale));margin:0 0 8px">' +
            escapeHtml(t('当前没有可授权的生产批次（先在数据接入里确认批次）。')) + '</p>'
          : '')) +
    '</div>' +
    '<div id="dutyGrantIdWrap" style="display:none">' +
      gwField({ label: t('资源标识'), control: '<input class="form-input" id="dutyGrantResourceId" placeholder="' + escapeHtml(t('如模型验证填 training:<训练收据号>')) + '">' }) +
    '</div>' +
    gwField({ label: t('业务职责'), control: gwSelect({ id: 'dutyGrantDuty', placeholder: t('请选择业务职责'), options: [
      { value: 'PROCESS_ENGINEER', label: t('工艺工程师') },
      { value: 'ANALYST', label: t('分析员') },
      { value: 'MODEL_TRAINER', label: t('模型训练员') },
      { value: 'MODEL_VALIDATOR', label: t('模型验证员') },
      { value: 'MODEL_ACTIVATOR', label: t('模型激活员') },
      { value: 'SAFETY_REVIEWER', label: t('安全复核员') },
      { value: 'DECISION_APPROVER', label: t('决策批准人') },
      { value: 'AUDITOR', label: t('审计员') }
    ] }) }) +
    gwField({ label: t('动作'), control: gwSelect({ id: 'dutyGrantAction', placeholder: t('请选择动作'), options: [
      { value: 'READ', label: t('查看') },
      { value: 'CREATE', label: t('创建') },
      { value: 'EDIT', label: t('编辑') },
      { value: 'SUBMIT', label: t('提交') },
      { value: 'REVIEW', label: t('复核') },
      { value: 'APPROVE', label: t('批准') },
      { value: 'VALIDATE', label: t('验证') },
      { value: 'ACTIVATE', label: t('激活') },
      { value: 'EXECUTE', label: t('执行') },
      { value: 'EXPORT', label: t('导出') },
      { value: 'DELETE', label: t('删除') }
    ] }) }) +
    '<button class="btn btn-primary btn-sm" ' + gwAction('settings.doGrantDuty', userId, displayName) + '>' + t('授予业务职责') + '</button>' +
  '</div>';
}

/** V6.7 J37：生产批次走下拉，其它资源类型走标识输入。 */
window.settingsDutyResourceTypeChanged = function() {
  var type = ((document.getElementById('dutyGrantResourceType') || {}).value || '');
  var batchWrap = document.getElementById('dutyGrantBatchWrap');
  var idWrap = document.getElementById('dutyGrantIdWrap');
  if (batchWrap) batchWrap.style.display = type === 'PRODUCTION_BATCH' ? '' : 'none';
  if (idWrap) idWrap.style.display = (type && type !== 'PRODUCTION_BATCH') ? '' : 'none';
};

window._doGrantDuty = async function(userId, displayName) {
  var resourceType = ((document.getElementById('dutyGrantResourceType') || {}).value || '');
  var resourceId = resourceType === 'PRODUCTION_BATCH'
    ? ((document.getElementById('dutyGrantBatch') || {}).value || '')
    : String(((document.getElementById('dutyGrantResourceId') || {}).value || '')).trim();
  var duty = ((document.getElementById('dutyGrantDuty') || {}).value || '');
  var action = ((document.getElementById('dutyGrantAction') || {}).value || '');
  if (!resourceType || !resourceId || !duty || !action) {
    showToast(t('请先选择资源类型、资源标识、业务职责与动作'), 'error'); return;
  }
  var res = await window.api.governance.grantDuty({
    userId: userId, duty: duty, action: action,
    resourceType: resourceType, resourceId: resourceId
  });
  if (!res || res.ok === false) { showToast(t('业务职责授权失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(t('已授予业务职责'), 'success');
  window.settingsManageDuties(userId, displayName);
};

window.settingsRevokeDuty = async function(grantId, userId, displayName) {
  var res = await window.api.governance.revokeDuty({ grantId: String(grantId), reason: '管理员在用户管理中回收' });
  if (!res || res.ok === false) { showToast(t('回收失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(t('已回收业务职责'), 'success');
  window.settingsManageDuties(userId, displayName);
};

window.settingsManageScopes = async function(id, displayName) {
  window._scopeModalUserId = id;
  window._scopeModalDictionary = null;
  showModal(t('生产范围授权 — ') + escapeHtml(displayName), '<p style="color:var(--text-muted)">' + t('加载中…') + '</p>', '<button class="btn btn-outline" ' + gwAction('settings.closeModal') + '>' + t('关闭') + '</button>');
  var body = await _renderScopeModalBody(id, displayName);
  showModal(t('生产范围授权 — ') + escapeHtml(displayName), body,
    '<button class="btn btn-outline" ' + gwAction('settings.closeModal') + '>' + t('关闭') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('settings.doGrantScope', id, displayName) + '>' + t('授予') + '</button>'
  );
};

/**
 * V6.7 J38：业务职责授权的独立入口。
 * 原来它只长在「生产范围授权」弹层里，而那个按钮对管理员和当前用户都不渲染——
 * 入口不可达等于能力不存在（与 V6.4 D1、V6.7 J37 同型，只是死在更外面一层）。
 */
window.settingsManageDuties = async function(id, displayName) {
  var owner = currentUserInfo;
  if (!owner || owner.role !== 'admin' || _hideDutyGrant || currentSettingsTab !== 'users') return;
  showModal(t('业务职责授权 — ') + escapeHtml(displayName), '<p style="color:var(--text-muted)">' + t('加载中…') + '</p>',
    '<button class="btn btn-outline" ' + gwAction('settings.closeModal') + '>' + t('关闭') + '</button>');
  var loading = document.getElementById('globalModal');
  var body = await _renderGovernanceDutyBlock(id, displayName);
  if (currentUserInfo !== owner || owner.role !== 'admin' || _hideDutyGrant || currentSettingsTab !== 'users' ||
      !loading || loading !== document.getElementById('globalModal') || loading.classList.contains('closing')) return;
  showModal(t('业务职责授权 — ') + escapeHtml(displayName), body,
    '<button class="btn btn-outline" ' + gwAction('settings.closeModal') + '>' + t('关闭') + '</button>');
  document.getElementById('globalModal')._dutiesOwner = owner;
};

window._doGrantScope = async function(userId, displayName) {
  var processCode = ((document.getElementById('scopeGrantProcess') || {}).value || '') || null;
  var plantCode = ((document.getElementById('scopeGrantPlant') || {}).value || '') || null;
  var unitCode = ((document.getElementById('scopeGrantUnit') || {}).value || '') || null;
  if (!processCode && !plantCode && !unitCode) { showToast(t('请至少选择工艺、厂区或装置中的一项'), 'error'); return; }
  var res = await window.api.accessScope.grant({ userId: userId, plantCode: plantCode, unitCode: unitCode, processCode: processCode });
  if (!res || res.ok === false) { showToast(t('授权失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(t('已授权'), 'success');
  window.settingsManageScopes(userId, displayName);
};

window.settingsRevokeScope = async function(scopeId, userId, displayName) {
  var res = await window.api.accessScope.revoke(scopeId);
  if (!res || res.ok === false) { showToast(t('回收失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(t('已回收'), 'success');
  window.settingsManageScopes(userId, displayName);
};

window.settingsPromoteToAdmin = async function(id, displayName) {
  var res = await window.api.auth.updateUser(id, { role: 'admin' });
  if (!res || res.ok === false) { showToast(t('操作失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(displayName + t(' 已升为管理员'), 'success'); renderSettings();
};

window.settingsDeactivateUser = async function(id, displayName) {
  var res = await window.api.auth.setUserActive(id, false);
  if (!res || res.ok === false) { showToast(t('操作失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(displayName + t(' 已停用'), 'success'); renderSettings();
};

window.settingsActivateUser = async function(id) {
  var res = await window.api.auth.setUserActive(id, true);
  if (!res || res.ok === false) { showToast(t('操作失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(t('账户已启用'), 'success'); renderSettings();
};

document.addEventListener('DOMContentLoaded', function() {
  initNavigation();
  initAuth();
  applyStoredSettings();
  renderCurrentPage();
  // A4: 监听主进程锁屏指令
  if (window.api && window.api.onLockApp) {
    window.api.onLockApp(function() { lockApp(); });
  }

  // 大模型队列：监听主进程推送的队列状态和任务完成事件
  if (window.api && window.api.onModelQueueUpdate) {
    window.api.onModelQueueUpdate(function(status) {
      updateMqIndicator(status);
    });
  }
  if (window.api && window.api.onModelCallComplete) {
    window.api.onModelCallComplete(function(result) {
      onModelCallComplete(result);
    });
  }

  // 动态更新状态栏：提示词模板数量
  (async function() {
    try {
      var templates = await window.api.prompt.listTemplates();
      var count = Array.isArray(templates) ? templates.length :
                  (templates && typeof templates.total === 'number' ? templates.total : 0);
      var el = document.getElementById('statusPromptCount');
      if (el) el.textContent = t('提示词模板: ') + count + t(' 套');
    } catch (e) {
      var el = document.getElementById('statusPromptCount');
      if (el) el.textContent = t('提示词模板: —');
    }
  })();

  // 动态更新状态栏：许可证版本与到期时间
  (async function() {
    try {
      var s = await window.api.license.getStatus();
      var el = document.getElementById('statusLicense');
      if (!el) return;
      if (s && s.valid && s.tier) {
        var tierMap = { standard: '标准版', enterprise: '企业版', flagship: '旗舰版' };
        var tierLabel = t(tierMap[s.tier] || s.tier);
        var expiry = (s.expires_at || '').slice(0, 10);
        var days   = s.days_remaining;
        var daysStr = days != null ? (days > 30 ? t('剩 ') + days + ' 天' : days > 0 ? t('剩 ') + days + ' 天' : t('宽限期')) : '';
        el.innerHTML = '<span style="display:inline-flex;align-items:center;gap:4px">' + icon('check', { size: 13, color: 'var(--success,#10B981)' }) + tierLabel + (expiry ? ' · ' + expiry : '') + (daysStr ? ' (' + daysStr + ')' : '') + '</span>';
        el.style.color = days != null && days <= 30 ? 'var(--warning,#F59E0B)' : 'var(--success,#10B981)';
      } else if (s && s.in_grace_period) {
        el.innerHTML = '<span style="display:inline-flex;align-items:center;gap:4px">' + icon('alert', { size: 13, color: 'var(--warning,#F59E0B)' }) + t('宽限期') + '</span>';
        el.style.color = 'var(--warning,#F59E0B)';
      } else {
        el.innerHTML = '<span style="display:inline-flex;align-items:center;gap:4px">' + icon('lock', { size: 13 }) + t('未激活') + '</span>';
        el.style.color = '';
      }
    } catch (e) {
      var el = document.getElementById('statusLicense');
      if (el) el.innerHTML = '<span style="display:inline-flex;align-items:center;gap:4px">' + icon('lock', { size: 13 }) + t('未激活') + '</span>';
    }
  })();
});

// ── #14 危险操作 Tab ──────────────────────────────────────────────────────────

var _CLEAR_SECTIONS = [
  { key: 'analysis_tasks',  label: '分析任务（含子记录、决策快照、还原审计）' },
  { key: 'ml_training',     label: 'ML 训练数据池、训练作业、模型版本、预测结果' },
  { key: 'corpus',          label: '反哺语料（RAG/SFT/DPO/Few-Shot）及 DPO 偏好对' },
  { key: 'prompt_templates',label: '提示词模板及版本（系统默认模板也会删除）' },
  { key: 'knowledge_docs',  label: '本地知识库文档' },
  { key: 'desens_rules',    label: '脱敏规则、策略模板及任务类型激活记录' },
  { key: 'expert_rules',    label: '专家经验、约束规则' },
  { key: 'case_reviews',    label: '案例复盘记录' },
  { key: 'feedback',        label: '执行反馈与建议' },
  // QW1：主审计日志是仅追加哈希链，任何删除都会让链校验永久断裂，故不在清除范围内（标签如实说明）。
  { key: 'audit_logs',      label: '外发调用日志、还原审计（主审计链仅追加，不可清除）' },
  { key: 'backup_history',  label: '备份历史记录（不删除备份文件，按仅追加方式停止展示）' },
];

async function renderDangerZoneTab(tabEl) {
  var pwStatus = { isSet: false };
  try { pwStatus = await window.api.setting.getSuperDevPasswordStatus(); } catch (e) { /* ignore */ }

  var html = '<div class="data-panel" style="margin-bottom:16px;border:1px solid var(--danger)">' +
    '<div class="data-panel-head" style="background:rgba(225,29,72,0.08)">' +
      '<div><div class="data-panel-title" style="color:var(--danger);display:flex;align-items:center;gap:6px">' + icon('alert', { size: 15, color: 'var(--danger)' }) + t('危险操作区') + '</div>' +
      '<div class="card-subtitle">' + t('以下操作不可撤销，执行前系统自动创建备份') + '</div></div>' +
      // V6.8 S5-2：默认折叠，需要时手动展开
      '<button class="btn btn-outline btn-sm" id="dangerZoneToggleBtn" ' + gwAction('settings.toggleDangerZone') + '>' + (_dangerZoneExpanded ? t('收起') : t('展开')) + '</button>' +
    '</div>' +
    (!_dangerZoneExpanded ? '' :
    '<div class="card-body" id="dangerZoneBody" style="padding:16px">' +
      // 超级密码状态
      '<div class="settings-row" style="padding-bottom:14px;margin-bottom:14px;border-bottom:1px solid var(--border)">' +
        '<div style="display:flex;align-items:center;justify-content:space-between">' +
          '<div>' +
            '<div style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--text-primary)">' + t('超级开发者密码') + '</div>' +
            '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin-top:2px">' +
              (pwStatus.isSet
                ? '<span style="color:var(--success)">✓ ' + t('已设置') + '</span>'
                : '<span style="color:var(--danger)">✗ ' + t('未设置 — 请先设置才能使用一键清库') + '</span>') +
            '</div>' +
          '</div>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('settings.openSetSuperDevPasswordModal') + '>' +
            (pwStatus.isSet ? t('更改超级密码') : t('设置超级密码')) +
          '</button>' +
        '</div>' +
      '</div>' +
      // 一键清库
      '<div>' +
        '<div style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--danger);margin-bottom:8px;display:flex;align-items:center;gap:6px">' + icon('trash', { size: 14, color: 'var(--danger)' }) + t('一键清库') + '</div>' +
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:12px;line-height:1.6">' +
          t('选择要清除的数据类别，输入超级密码并确认后执行。系统将在清除前自动创建备份。') +
        '</div>' +
        '<button class="btn btn-danger btn-sm" ' + gwAction('settings.openClearDatabaseModal') + ' ' + (!pwStatus.isSet ? 'disabled title="' + t('请先设置超级密码') + '"' : '') + '>' +
          t('打开一键清库') +
        '</button>' +
        (!pwStatus.isSet ? '<div role="status" style="margin-top:8px;color:var(--warning,var(--color-legacy-d97706));font-size:calc(12px * var(--font-scale))">' +
          escapeHtml(t('还未设置超级密码，完成设置后才能打开一键清库。')) + ' ' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('settings.openSetSuperDevPasswordModal') + '>' +
            escapeHtml(t('现在设置超级密码')) + '</button></div>' : '') +
      '</div>' +
    '</div>') +
  '</div>';
  tabEl.innerHTML = html;
}

window.openSetSuperDevPasswordModal = async function() {
  var token = await requestCapabilityToken('setting.setSuperDevPassword');
  if (!token) return;
  var body =
    '<div style="display:flex;flex-direction:column;gap:12px">' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('请输入当前登录密码（二次验证）和新超级密码：') + '</div>' +
    '<div><label class="form-label">' + t('当前登录密码') + '</label>' +
      '<input type="password" id="sdpCurrentPwd" class="form-input" placeholder="' + t('当前登录密码') + '" style="width:100%"></div>' +
    '<div><label class="form-label">' + t('新超级密码（≥8位）') + '</label>' +
      '<input type="password" id="sdpNewPwd" class="form-input" placeholder="' + t('新超级密码') + '" style="width:100%"></div>' +
    '<div><label class="form-label">' + t('再次确认') + '</label>' +
      '<input type="password" id="sdpConfirmPwd" class="form-input" placeholder="' + t('再次输入新超级密码') + '" style="width:100%"></div>' +
    '<div id="sdpErr" style="color:var(--danger);font-size:calc(12px * var(--font-scale));display:none"></div>' +
    '</div>';
  // ⚠ showModal 第三参是 **footer HTML 字符串**（见 app.js:498），传对象数组会被拼成
  //   "[object Object]" 且按钮无任何事件——本处曾因此整个功能失效。按钮一律走 gwAction 委托。
  window._sdpToken = token;
  var footer =
    '<button class="btn btn-outline" ' + gwAction('settings.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('settings.submitSuperDevPassword') + '>' + t('确定') + '</button>';
  showModal(t('设置/更改超级密码'), body, footer);
};

// 提交超级密码（原内联 onClick，改为委托 handler；行为逐行保留）
window.submitSuperDevPassword = async function() {
  var token = window._sdpToken;
  var cur = document.getElementById('sdpCurrentPwd').value;
  var np  = document.getElementById('sdpNewPwd').value;
  var cp  = document.getElementById('sdpConfirmPwd').value;
  var errEl = document.getElementById('sdpErr');
  if (!cur || !np || !cp) { errEl.textContent = t('请填写所有字段'); errEl.style.display = 'block'; return; }
  if (np !== cp) { errEl.textContent = t('两次输入的新密码不一致'); errEl.style.display = 'block'; return; }
  if (np.length < 8) { errEl.textContent = t('超级密码不得少于 8 位'); errEl.style.display = 'block'; return; }
  try {
    var r = await window.api.setting.setSuperDevPassword({ newPassword: np, currentPassword: cur, capabilityToken: token });
    if (!r || r.ok === false) { errEl.textContent = gwApiErr(r, t('设置失败')); errEl.style.display = 'block'; return; }
    closeModal();
    window._sdpToken = null;
    showToast(t('超级密码已设置'), 'success');
    renderDangerZoneTab(document.getElementById('settingsTabContent'));
  } catch (e) { errEl.textContent = String(e); errEl.style.display = 'block'; }
};

window.openClearDatabaseModal = function() {
  var sectionsHtml = _CLEAR_SECTIONS.map(function(s) {
    return '<label style="display:flex;align-items:flex-start;gap:8px;padding:6px 0;cursor:pointer;font-size:calc(12px * var(--font-scale))">' +
      '<input type="checkbox" class="clear-section-cb" value="' + s.key + '" style="margin-top:2px;accent-color:var(--danger)"> ' +
      '<span>' + escapeHtml(t(s.label)) + '</span></label>';
  }).join('');

  var body =
    '<div style="display:flex;flex-direction:column;gap:12px">' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--danger);padding:8px 12px;background:rgba(225,29,72,0.08);border-radius:6px;border-left:3px solid var(--danger)">' +
      icon('alert', { size: 13, color: 'var(--danger)' }) + ' ' + t('此操作将永久删除选定数据，系统将自动先创建备份。请谨慎操作！') + '</div>' +
    '<div><label style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale));font-weight:600;margin-bottom:6px;cursor:pointer">' +
      '<input type="checkbox" id="clearSelectAll" ' + gwAction.on('change', 'settings.clearSelectAllChange') + ' style="accent-color:var(--danger)"> ' +
      t('全选') + '</label>' +
      '<div style="max-height:220px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;padding:8px 12px">' + sectionsHtml + '</div>' +
    '</div>' +
    '<div><label class="form-label" for="clearLoginPwd">' + t('当前登录密码') + '</label>' +
      '<input type="password" id="clearLoginPwd" class="form-input" autocomplete="current-password"></div>' +
    '<div><label class="form-label" style="color:var(--danger)">' + t('超级密码') + '</label>' +
      '<input type="password" id="clearSuperPwd" class="form-input" placeholder="' + t('输入超级密码确认操作') + '" style="width:100%;border-color:var(--danger)"></div>' +
    '<div id="clearErr" style="color:var(--danger);font-size:calc(12px * var(--font-scale));display:none"></div>' +
    '</div>';

  // ⚠ footer 必须是 HTML 字符串（同 openSetSuperDevPasswordModal 的说明）
  var footer =
    '<button class="btn btn-outline" ' + gwAction('settings.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" id="clearDbSubmitBtn" style="margin-left:8px" ' + gwAction('settings.submitClearDatabase') + '>' + t('确认清除（不可恢复）') + '</button>';
  showModal(t('一键清库'), body, footer);
};

// 执行清库（原内联 onClick，改为委托 handler；行为逐行保留）
window.submitClearDatabase = async function() {
  var sections = Array.from(document.querySelectorAll('.clear-section-cb:checked')).map(function(c) { return c.value; });
  var loginPwd = document.getElementById('clearLoginPwd').value;
  var pwd = document.getElementById('clearSuperPwd').value;
  var errEl = document.getElementById('clearErr');
  var submitBtn = document.getElementById('clearDbSubmitBtn');
  if (submitBtn.disabled) return;
  if (sections.length === 0) { errEl.textContent = t('请至少勾选一个清除项'); errEl.style.display = 'block'; return; }
  if (!loginPwd) { errEl.textContent = t('请填写所有字段'); errEl.style.display = 'block'; return; }
  if (!pwd) { errEl.textContent = t('请输入超级密码'); errEl.style.display = 'block'; return; }
  submitBtn.disabled = true;
  errEl.style.display = 'none';
  try {
    var grant = await window.api.auth.requestCapability(loginPwd, 'setting.clearDatabase');
    if (!grant || !grant.ok || !grant.data || !grant.data.token) {
      errEl.textContent = gwApiErr(grant, t('密码错误，请重试'));
      errEl.style.display = 'block';
      return;
    }
    var r = await window.api.setting.clearDatabase({ superPassword: pwd, sections: sections, capabilityToken: grant.data.token });
    if (!r || r.ok === false) { errEl.textContent = gwApiErr(r, t('清除失败')); errEl.style.display = 'block'; return; }
    if (submitBtn.isConnected) closeModal();
    showToast(t('数据清除完成，已自动备份') + (r.backupFilePath ? '\n' + r.backupFilePath : ''), 'success');
    // P1-02：ML 训练文件池清理为旁路（依赖 ML 服务在线），离线时单独告警提示用户重试
    if (r.mlPoolWarning) { showToast(r.mlPoolWarning, 'warning'); }
    // QW1：审计链仅追加，清除范围与用户勾选可能不完全一致，如实回告（主进程已给出中文说明）
    if (r.auditChainNotice) { showToast(r.auditChainNotice, 'info'); }
  } catch (e) { errEl.textContent = String(e); errEl.style.display = 'block'; }
  finally { submitBtn.disabled = false; }
};

// B4: 状态记忆
window['getPageState_page-settings'] = function() {
  return { tab: currentSettingsTab };
};
window['applyPageState_page-settings'] = function(s) {
  if (!s) return;
  if (s.tab) { currentSettingsTab = _normalizeSettingsTab(s.tab); renderSettings(); }
};

// ── P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）───────────────
// 迁移纪律：handler 只转调本文件已有的全局函数/业务逻辑，不重写行为；el === 触发元素。
gwRegisterActions({
  // 左侧导航树切换与折叠组（switchSettingsTab 内部会把旧 key 'models'/'ai_routing'/'ai_models'→'model_config'、
  // 'general'→'appearance' 归一化，行为原样保留；保持 smoke-actions.js 的 settings.switchTab 选择器兼容）
  'settings.switchTab': function (tab) { switchSettingsTab(tab); },
  'settings.toggleGroup': function (groupKey) { _toggleSettingsGroup(groupKey); },
  'settings.openPlantCalendar': function () {
    var sel = document.getElementById('settingsPlantCalendarProcess');
    if (sel && sel.value && typeof window.pgOpenPlantCalendar === 'function') window.pgOpenPlantCalendar(sel.value);
  },

  // 许可证 Tab 降级视图
  'settings.showLicenseImportModal': function () { showLicenseImportModal(); },

  // 系统体检
  'settings.fixHealthItem': function (id, el) { settingsFixHealthItem(id, el); },
  'settings.runHealthCheck': function () { settingsRunHealthCheck(); },

  // 训练沙箱（高危：进入/退出均触发应用重启，原二次确认/密码验证链路在 sandboxEnter/
  // sandboxExit 内部，本次仅转调，未改动其确认逻辑）
  'settings.sandboxEnter': function () { sandboxEnter(); },
  'settings.sandboxExit': function () { sandboxExit(); },

  // 外观与语言（原 stSetToggle(this) → el；setTheme/setLang 原样传参）
  'settings.setToggle': function (el) { return stSetToggle(el); },
  'settings.setTheme': function (mode) { setTheme(mode); },
  'settings.setLang': function (lang) { setLang(lang); },
  // 原多语句内联：先落库再应用（顺序保留）
  'settings.pageSizeChange': function (el) { saveSetting('page_size', el.value); applyPageSize(el.value); },
  'settings.dateFormatChange': function (el) { return _saveFormatPreference(el, 'date_format'); },

  // 安全与通知
  'settings.switchSecurityProfile': function (before, el) { return _switchSettingsSecurityProfile(before, el); },
  'settings.showChangePasswordModal': function () { showChangePasswordModal(); },
  // 报告水印：保存按钮原多语句内联（重取 input 元素 + 落库 + toast，逐句保留）
  'settings.saveWatermarkBtn': function () {
    var inp = document.getElementById('settingWatermark');
    saveSetting('watermark_text', inp.value, inp);
    showToast(t('已保存'), 'success');
  },
  'settings.watermarkDateFormatChange': function (el) {
    return _saveFormatPreference(el, 'watermark_date_format');
  },

  // 演示数据
  'settings.openOnboarding': function () { if (window.onboardingOpen) window.onboardingOpen(); },
  'settings.clearDemoData': function () { settingsClearDemoData(); },

  // ML 智能引擎打包
  'settings.pythonPathInput': function (el) { el.classList.add('setting-modified'); },
  'settings.browsePythonPath': function () { settingsBrowsePythonPath(); },
  'settings.autoDetectPython': function () { settingsAutoDetectPython(); },
  'settings.savePythonPath': function () { settingsSavePythonPath(); },
  'settings.buildMlExe': function () { settingsBuildMlExe(); },
  'settings.pickDetectedPython': function (idx) { settingsPickDetectedPython(idx); },

  // 大模型接入配置（renderModelConfigsTab 表格，当前无直达入口，按原样迁移保留行为）
  // showModelConfigModal 原可无参调用（新增）或带 id（编辑），两处渲染点合用同一 action。
  'settings.showModelConfigModal': function (id) { showModelConfigModal(id); },
  'settings.deleteModelConfig': function (id, name) { deleteModelConfig(id, name); },
  'settings.saveModelConfig': function () { saveModelConfig(); },

  // 存储维护
  'settings.refreshStorageMaintenance': function () { renderStorageMaintenanceTab(); },
  // A2：数据存放位置
  'settings.dataDirBrowse': function () { dataDirBrowse(); },
  'settings.dataDirChange': function () { dataDirChange(); },
  'settings.dataDirReset': function () { dataDirReset(); },

  // AI 混合推理策略
  'settings.setRoutingMode': function (mode) { _setRoutingMode(mode); },
  'settings.routingInteractiveChange': function (el) { window._saveRoutingConfig({ interactive_provider_id: el.value || null }); },
  'settings.routingDeepChange': function (el) { window._saveRoutingConfig({ deep_provider_id: el.value || null }); },
  'settings.routingThresholdChange': function (el) { window._saveRoutingConfig({ trust_escalation_threshold: parseFloat(el.value) }); },
  'settings.routingCallModeChange': function (el) { window._saveRoutingConfig({ call_mode: el.value }); },
  'settings.routingToolLoopChange': function (el) { window._saveRoutingConfig({ tool_loop_enabled: el.checked }); },
  // 原多语句内联：跳转前先设定语料 Tab
  'settings.toggleDangerZone': function () { _dangerZoneExpanded = !_dangerZoneExpanded; renderDangerZoneTab(document.getElementById('settingsTabContent')); },
  'settings.exportCorpus': function () { settingsOpenCorpusExport(); },
  'settings.exportCorpusSft': function () { window._exportCorpusSFTWithMinScore(); },
  'settings.exportCorpusDpo': function () { window._exportCorpusDPOWithMinScore(); },

  // 用户管理
  'settings.createUser': function () { settingsCreateUser(); },
  'settings.resetPassword': function (id, username) { settingsResetPassword(id, username); },
  'settings.manageScopes': function (id, displayName) { settingsManageScopes(id, displayName); },
  'settings.labVerifiers': function (id, username) { return _settingsLabVerifiers(id, username); },
  'settings.labGrantProcess': function (el) { if (el._labDescribe) return el._labDescribe(); },
  'settings.labGrantChange': function (el) { if (el._labSubmit) return el._labSubmit(); },
  'settings.workbookPermission': function (id, username) { return manageWorkbookPermission(id, username); },
  'settings.dutyPage': _loadEarlierDuties,
  'settings.manageDuties': function (id, displayName) { window.settingsManageDuties(id, displayName); },
  'settings.doGrantScope': function (id, displayName) { window._doGrantScope(id, displayName); },
  'settings.doGrantDuty': function (id, displayName) { window._doGrantDuty(id, displayName); },
  'settings.dutyResourceTypeChanged': function () { window.settingsDutyResourceTypeChanged(); },
  'settings.revokeDuty': function (grantId, id, displayName) { window.settingsRevokeDuty(grantId, id, displayName); },
  'settings.revokeScope': function (scopeId, userId, displayName) { settingsRevokeScope(scopeId, userId, displayName); },
  'settings.promoteToAdmin': function (id, displayName) { settingsPromoteToAdmin(id, displayName); },
  'settings.deactivateUser': function (id, displayName) { settingsDeactivateUser(id, displayName); },
  'settings.activateUser': function (id) { settingsActivateUser(id); },
  'settings.togglePwdVisibility': function (fieldId) { togglePwdVisibility(fieldId); },
  'settings.doCreateUser': function () { window._doCreateUser(); },
  'settings.doResetPassword': function (id) { window._doResetPassword(id); },

  // 危险操作区（高危：openSetSuperDevPasswordModal / openClearDatabaseModal 内部的
  // capability token 申领 + 二次密码校验链路未改动，本次仅转调）
  'settings.openSetSuperDevPasswordModal': function () { openSetSuperDevPasswordModal(); },
  'settings.openClearDatabaseModal': function () { openClearDatabaseModal(); },
  // 原多语句内联：querySelectorAll(...).forEach(fn, thisArg) 的 thisArg 原为触发的
  // checkbox 本身（内联 this）→ 改用 el，其余原样保留
  'settings.clearSelectAllChange': function (el) {
    document.querySelectorAll('.clear-section-cb').forEach(function (c) { c.checked = this.checked; }, el);
  },

  // 通用
  'settings.closeModal': function () { closeModal(); },

  // 危险区双弹窗的提交按钮（原为 showModal 第三参对象数组内联 onClick，
  // 因 footer 只接受 HTML 字符串而渲染成 [object Object] 且完全无事件，已改委托）
  'settings.submitSuperDevPassword': function () { submitSuperDevPassword(); },
  'settings.submitClearDatabase': function () { submitClearDatabase(); },
});


// Q209：核验与模型职责不同。两种档位都要求明确工艺授权，不复用业务职责或读表令牌。
async function _settingsLabVerifiers(userId, username) {
  var actor = currentUserInfo, seq = _settingsUsersLoad;
  function current() {
    return actor && currentUserInfo === actor && actor.role === 'admin' && seq === _settingsUsersLoad &&
      currentPage === 'page-settings' && currentSettingsTab === 'users';
  }
  if (!current() || !Number.isSafeInteger(userId) || userId < 1 || typeof username !== 'string') return;
  var fail = t('未能核实核验权限，请重新打开检查。');
  showModal(t('化验核验权限') + ' · ' + escapeHtml(username),
    '<p>' + t('只授予指定工艺的核验职责，不增加任务或批次访问权。申报人不能核验自己的实测值。') + '</p>' +
    '<label>' + t('工艺') + '<select id="labGrantProcess" class="form-select" disabled ' +
      gwAction.on('change', 'settings.labGrantProcess') + '></select></label>' +
    '<p role="status" id="labGrantStatus">' + t('加载中…') + '</p>',
    '<button class="btn btn-outline" ' + gwAction('settings.closeModal') + '>' + t('关闭') + '</button>' +
    '<button class="btn btn-primary" id="labGrantChange" disabled ' + gwAction('settings.labGrantChange') + '>' + t('确认') + '</button>');
  var dialog = _capOpenModal();
  var select = dialog.querySelector('#labGrantProcess'), status = dialog.querySelector('#labGrantStatus');
  var button = dialog.querySelector('#labGrantChange'), busy = false, version = 0, state = null;
  var uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function active() { return current() && _capOpenModal() === dialog; }
  try {
    var pair = await Promise.all([window.api.graph.listProcesses(), window.api.labVerifier.manage({ op:'list', userId:userId })]);
    if (!active()) return;
    var processes = pair[0] && pair[0].ok === true && pair[0].data;
    var grants = pair[1] && pair[1].ok === true && pair[1].data && pair[1].data.grants;
    if (!Array.isArray(processes) || !Array.isArray(grants)) throw new Error();
    var labels = new Map(), existing = new Map();
    processes.forEach(function(p) {
      if (p && typeof p.process_code === 'string' && p.process_code.trim())
        labels.set(p.process_code, (p.process_name || p.process_code) + ' · ' + p.process_code);
    });
    grants.forEach(function(g) {
      if (!g || !uuid.test(g.grantId) || typeof g.processCode !== 'string' || !g.processCode.trim() || existing.has(g.processCode)) throw new Error();
      existing.set(g.processCode, g.grantId);
      if (!labels.has(g.processCode)) labels.set(g.processCode, g.processCode);
    });
    select.add(new Option(t('请选择工艺'), ''));
    labels.forEach(function(name, code) {
      select.add(new Option(name + (existing.has(code) ? ' · ' + t('有未撤销的指派') : ''), code));
    });
    select.disabled = !labels.size;
    status.textContent = labels.size ? t('选择工艺后核对授权状态。') : t('暂无可选工艺');
    select._labDescribe = async function () {
      if (!active() || busy) return;
      var n = ++version, code = select.value;
      state = null; button.disabled = true; button.textContent = t('确认');
      status.textContent = '';
      if (!labels.has(code)) return;
      status.textContent = t('加载中…');
      var res;
      try { res = await window.api.labVerifier.manage({ op:'describe', userId:userId, processCode:code }); }
      catch (_) { res = null; }
      if (!active() || n !== version || select.value !== code) return;
      var data = res && res.ok === true && res.data;
      var prior = existing.get(code) || null;
      if (!data || typeof data.canGrant !== 'boolean' || data.grantId !== prior) { status.textContent = fail; return; }
      if (!prior && (!data.canGrant || userId === actor.id)) { status.textContent = t('此账号当前不能获授该工艺核验权限。'); return; }
      state = { op: prior ? 'revoke' : 'grant', userId:userId, processCode:code, previousId:prior };
      status.textContent = prior ? t('有未撤销的指派，不代表当前仍有核验权限。撤销后保留原记录。') : t('尚未指派。授权需管理员再次验证。');
      button.textContent = prior ? t('撤销核验权限') : t('授予核验权限');
      button.disabled = false;
    };
    button._labSubmit = async function () {
      if (!active() || busy || button.disabled || !state || select.value !== state.processCode) return;
      var request = state;
      busy = true; state = null; select.disabled = button.disabled = true;
      try {
        var token = await requestCapabilityToken('lab.verifier.manage',
          button.textContent + ' · ' + username + ' · ' + request.processCode);
        if (!token || !current() || _capOpenModal()) return;
        var result = await window.api.labVerifier.manage(Object.assign({ token:token }, request));
        if (!current() || _capOpenModal()) return;
        var row = result && result.ok === true && result.data;
        if (!row || !Number.isSafeInteger(result.auditId) || result.auditId <= 0 || row.granted !== (request.op === 'grant') ||
            !uuid.test(row.grantId) || (request.previousId && row.grantId !== request.previousId)) throw new Error();
        showToast(row.granted ? t('已授予核验权限') : t('已撤销核验权限'), 'success');
      } catch (_) { if (current() && !_capOpenModal()) showToast(fail, 'error'); }
    };
  } catch (_) { if (active()) status.textContent = fail; }
}

async function manageWorkbookPermission(id, username) {
  var userId = parseInt(String(id), 10);
  if (!Number.isSafeInteger(userId) || userId < 1) return;
  var failed = function () { showToast(t('无法核实账号、单机档或有效许可，请检查后再试。'), 'error'); };
  try {
    var state = await window.api.historian.manageWorkbookReview({ op: 'describe', userId: userId });
    if (!state || !state.ok || !state.data) {
      if (state && state.errorCode === 'REVIEW_DENIED') showToast(t('仅限获准的单机环境，请核对许可与档位。'), 'warning');
      else failed();
      return;
    }
    var prior = state.data.grantId;
    if (!prior && !state.data.canGrant) { showToast(t('该账号当前不能获授本机读表权限。'), 'warning'); return; }
    var title = prior ? t('撤销此账号的本机读表权限？') : t('允许此账号在本机手选 Excel 工作簿？');
    showConfirmModal(title + ' ' + escapeHtml(String(username)) + ' · ' + t('仅限本机临时核对，不授予入库、训练或外发权限。'), async function () {
      try {
        var token = await requestCapabilityToken('workbook.review.manage', t('请验证管理员身份以更改本机读表权限'));
        if (!token) return;
        var response = await window.api.historian.manageWorkbookReview({
          op: 'change', userId: userId, previousId: prior, token: token
        });
        if (!response || !response.ok || !response.data || response.data.granted !== !prior) {
          showToast(t('授权未变更，请重新核对账号和权限。'), 'error');
          return;
        }
        showToast(prior ? t('已撤销本机读表权限') : t('已授予本机读表权限'), 'success');
      } catch (e) { failed(); }
    });
  } catch (e) { failed(); }
}
