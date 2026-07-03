// ============================================================
// 数据备份中心 — 依赖: app.js 核心工具函数
// ============================================================

async function renderBackup() {
  // 6.2：渲染目标随宿主切换——在系统设置「数据备份」Tab 内渲染到 #settingsBackupBody，
  // 独立页（若仍保留入口）回退到页面 .content。
  var el = document.getElementById('settingsBackupBody') || getPageContentEl();
  if (!el) return;
  showSkeleton(el, 3);

  // 读取自动备份配置
  var s = {};
  try { s = await window.api.setting.getAll(); } catch (e) { /* ignore */ }
  var autoBackupHours = s.auto_backup_hours || '0';
  var backupRetention = s.backup_retention_count || '7';
  var backupPath      = s.backup_path || '';
  // 问题#16：统一备份密码是否已设置
  var hasBackupPwd = false;
  try { var hp = await window.api.backup.hasPassword(); hasBackupPwd = !!(hp && hp.data && hp.data.hasPassword); } catch (e) { /* ignore */ }

  function backupSelOpt(val, cur, label) {
    return '<option value="' + val + '"' + (cur === val ? ' selected' : '') + '>' + label + '</option>';
  }

  // #21：第一排两列栅格 — 「备份密码」与「自动备份配置」并列；创建/恢复保持原位。
  var pwdCardHtml =
    gwPanel({
      title: t('备份密码'),
      actions: '<span class="gw-tag ' + (hasBackupPwd ? 'tag-success' : 'tag-warning') + '"><span class="dot"></span>' + (hasBackupPwd ? t('已设置') : t('未设置')) + '</span>',
      cls: 'mb-0',
      body: '<div class="card-subtitle" style="margin-bottom:10px">' + t('设置一次，创建备份、恢复备份、自动备份统一使用此密码，无需每次重复输入') + '</div>' +
      '<div style="padding:0 16px 16px;display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">' +
        '<div style="flex:1;min-width:240px">' +
          '<label class="form-label">' + (hasBackupPwd ? t('修改备份密码') : t('设置备份密码')) + '</label>' +
          '<div style="position:relative"><input class="form-input" id="unifiedBackupPwd" type="password" placeholder="' + escapeHtml(t('≥8位，含大小写字母和数字')) + '" style="padding-right:36px"><span class="auth-toggle-pwd" onclick="togglePwdVisibility(\'unifiedBackupPwd\')" title="' + escapeHtml(t('显示/隐藏密码')) + '">' + icon('eye',{size:14}) + '</span></div>' +
        '</div>' +
        '<button class="btn btn-primary" onclick="saveBackupPassword()">' + t('保存密码') + '</button>' +
      '</div>' +
      '<div class="backup-password-requirements" style="margin-top:10px">' +
        '<strong>' + t('备份密码要求') + '</strong>' +
        '<ul><li>' + t('至少8位字符，含大写字母、小写字母和数字') + '</li><li>' + t('请妥善保管，密码丢失将无法恢复任何备份') + '</li></ul>' +
      '</div>'
    });

  // 共用 tab 切换辅助
  function bkTabHtml(activeId, tabs) {
    return '<div style="display:flex;gap:2px;padding:4px;background:var(--bg-tertiary);border-radius:var(--radius-sm,6px);margin-bottom:14px">' +
      tabs.map(function(tb) {
        var isActive = tb.id === activeId;
        return '<button class="pm-tab-btn' + (isActive ? ' pm-tab-active' : '') + '" onclick="bkSwitchTab1(\'' + tb.id + '\')">' + tb.label + '</button>';
      }).join('') +
    '</div>';
  }
  function bkTabHtml2(activeId, tabs) {
    return '<div style="display:flex;gap:2px;padding:4px;background:var(--bg-tertiary);border-radius:var(--radius-sm,6px);margin-bottom:14px">' +
      tabs.map(function(tb) {
        var isActive = tb.id === activeId;
        return '<button class="pm-tab-btn' + (isActive ? ' pm-tab-active' : '') + '" onclick="bkSwitchTab2(\'' + tb.id + '\')">' + tb.label + '</button>';
      }).join('') +
    '</div>';
  }

  var html =
    '<div class="page-container flex-col h-full">' +
    '<div class="data-panel flex-1 overflow-y-auto" style="padding:20px">' +
    // ── 两列并排：左=创建/恢复备份，右=自动备份配置/备份密码 ──────────
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px">' +
    // 框1：创建备份 / 恢复备份（两页签）
    '<div class="gw-card" style="padding:16px">' +
      bkTabHtml('create', [{ id: 'create', label: t('创建备份') }, { id: 'restore', label: t('恢复备份') }]) +
      // 创建备份 panel
      '<div id="bkPanel1_create">' +
        '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:14px">' + t('将当前数据库完整导出为加密备份文件，使用统一备份密码加密。') + '</p>' +
        '<div class="form-group"><label class="form-label">' + t('操作人') + '</label><input class="form-input" id="backupOp" placeholder="' + escapeHtml(t('输入操作人姓名')) + '" value="' + escapeHtml(currentOperatorName) + '"></div>' +
        (hasBackupPwd ? '' : '<div class="backup-warning" style="margin-bottom:12px"><strong>' + t('提示') + '</strong> ' + t('请先在「备份密码」页签设置备份密码。') + '</div>') +
        '<button class="btn btn-primary" onclick="createBackup()" style="width:100%"' + (hasBackupPwd ? '' : ' disabled') + '>' + t('创建备份') + '</button>' +
      '</div>' +
      // 恢复备份 panel（初始隐藏）
      '<div id="bkPanel1_restore" style="display:none">' +
        '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:14px">' + t('从加密备份文件恢复数据，默认使用统一备份密码。恢复操作将覆盖当前数据库中的所有数据。') + '</p>' +
        '<div class="form-group"><label class="form-label">' + t('操作人') + '</label><input class="form-input" id="restoreOp" placeholder="' + escapeHtml(t('输入操作人姓名')) + '" value="' + escapeHtml(currentOperatorName) + '"></div>' +
        '<details style="margin-bottom:12px"><summary style="cursor:pointer;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('该备份使用了不同的密码？点此手动输入') + '</summary>' +
          '<div class="form-group" style="margin-top:8px"><div style="position:relative"><input class="form-input" id="restorePwd" type="password" placeholder="' + escapeHtml(t('留空则使用统一备份密码')) + '" style="padding-right:36px"><span class="auth-toggle-pwd" onclick="togglePwdVisibility(\'restorePwd\')" title="' + escapeHtml(t('显示/隐藏密码')) + '">' + icon('eye',{size:14}) + '</span></div></div>' +
        '</details>' +
        '<div class="backup-warning" style="margin-bottom:16px"><strong>' + t('警告') + '</strong> ' + t('恢复操作将覆盖当前所有数据，此操作不可撤销！') + '</div>' +
        '<button class="btn btn-danger" onclick="restoreBackup()" style="width:100%">' + t('恢复备份') + '</button>' +
      '</div>' +
    '</div>' +
    // 框2：自动备份配置 / 备份密码（两页签）
    '<div class="gw-card" style="padding:16px">' +
      bkTabHtml2('autoconfig', [{ id: 'autoconfig', label: t('自动备份配置') }, { id: 'password', label: t('备份密码') }]) +
      // 自动备份配置 panel
      '<div id="bkPanel2_autoconfig">' +
        '<div class="card-subtitle" style="margin-bottom:10px">' + t('事件驱动快照：启用后在每日首次启动和退出应用时自动备份，无需轮询定时器（需先设置备份密码）') + '</div>' +
        '<div class="settings-row" style="padding:10px 0;border-bottom:1px solid var(--border)">' +
          '<div class="settings-label"><span>' + t('自动备份') + '</span><span>' + t('启用后每日首启和退出时自动备份一次') + '</span></div>' +
          '<select class="form-select" style="width:140px" onchange="saveSetting(\'auto_backup_hours\',this.value)">' +
            backupSelOpt('0',  autoBackupHours, t('不启用')) +
            backupSelOpt('1',  autoBackupHours, t('启用')) +
          '</select>' +
        '</div>' +
        '<div class="settings-row" style="padding:10px 0;border-bottom:1px solid var(--border)">' +
          '<div class="settings-label"><span>' + t('保留备份数量') + '</span><span>' + t('超出后自动删除最旧的快照文件') + '</span></div>' +
          '<input class="form-input" type="number" min="1" max="100" id="backupRetentionInput" value="' + escapeHtml(backupRetention) + '" style="width:90px" onchange="saveSetting(\'backup_retention_count\',this.value)">' +
        '</div>' +
        '<div class="settings-row" style="padding:10px 0">' +
          '<div class="settings-label"><span>' + t('备份目录') + '</span><span>' + t('自动备份文件的存放路径，留空则使用桌面') + '</span></div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex:1;max-width:420px">' +
            '<input class="form-input" id="backupAutoPathInput" value="' + escapeHtml(backupPath) + '" placeholder="' + escapeHtml(t('留空则使用桌面')) + '" style="flex:1" onchange="saveSetting(\'backup_path\',this.value)">' +
            '<button class="btn btn-outline btn-sm" onclick="selectAutoBackupDir()">' + t('浏览') + '</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      // 备份密码 panel（初始隐藏）
      '<div id="bkPanel2_password" style="display:none">' +
        '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">' +
          '<span style="font-size:calc(13px * var(--font-scale));font-weight:600">' + t('备份密码') + '</span>' +
          '<span class="gw-tag ' + (hasBackupPwd ? 'tag-success' : 'tag-warning') + '"><span class="dot"></span>' + (hasBackupPwd ? t('已设置') : t('未设置')) + '</span>' +
        '</div>' +
        '<div class="card-subtitle" style="margin-bottom:10px">' + t('设置一次，创建备份、恢复备份、自动备份统一使用此密码，无需每次重复输入') + '</div>' +
        '<div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;margin-bottom:12px">' +
          '<div style="flex:1;min-width:240px">' +
            '<label class="form-label">' + (hasBackupPwd ? t('修改备份密码') : t('设置备份密码')) + '</label>' +
            '<div style="position:relative"><input class="form-input" id="unifiedBackupPwd" type="password" placeholder="' + escapeHtml(t('≥8位，含大小写字母和数字')) + '" style="padding-right:36px"><span class="auth-toggle-pwd" onclick="togglePwdVisibility(\'unifiedBackupPwd\')" title="' + escapeHtml(t('显示/隐藏密码')) + '">' + icon('eye',{size:14}) + '</span></div>' +
          '</div>' +
          '<button class="btn btn-primary" onclick="saveBackupPassword()">' + t('保存密码') + '</button>' +
        '</div>' +
        '<div class="backup-password-requirements">' +
          '<strong>' + t('备份密码要求') + '</strong>' +
          '<ul><li>' + t('至少8位字符，含大写字母、小写字母和数字') + '</li><li>' + t('请妥善保管，密码丢失将无法恢复任何备份') + '</li></ul>' +
        '</div>' +
      '</div>' +
    '</div>' +
    '</div>' + // 关闭两列网格

    // ── 备份历史
    gwPanel({
      title: t('备份历史'),
      actions: '<button class="btn btn-outline btn-sm" onclick="loadBackupHistory()">' + t('刷新') + '</button>',
      body: '<div id="backupHistoryContainer"><div class="loading"><div class="spinner"></div><p>' + t('加载中…') + '</p></div></div>'
    }) +

    // ── 异地冷副本指引
    gwPanel({
      title: t('异地冷副本 · 计划任务指引'),
      body:
        '<div class="card-subtitle" style="margin-bottom:14px">' + t('以下命令将 .cdbenc 备份文件同步到异地目录，建议通过 Windows 任务计划每日低峰期自动执行。') + '</div>' +
        '<div class="settings-row" style="padding:10px 0;border-bottom:1px solid var(--border);margin-bottom:14px">' +
          '<div class="settings-label"><span>' + t('目标目录') + '</span><span>' + t('异地路径：本地 NAS、映射网络驱动器或外置磁盘目录') + '</span></div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex:1;max-width:480px">' +
            '<input class="form-input" id="coldBackupDst" placeholder="' + escapeHtml(t('例：D:/ColdBackup 或网络路径')) + '" style="flex:1" oninput="refreshColdCmds()">' +
            '<button class="btn btn-outline btn-sm" onclick="selectColdBackupDst()">' + t('浏览') + '</button>' +
          '</div>' +
        '</div>' +
        '<div style="margin-bottom:12px">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
            '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary)">' + t('Robocopy 同步命令') + '</span>' +
            '<button class="btn btn-outline btn-sm" onclick="copyColdCmd(\'robocopy\')">' + window.icon('copy',{size:13}) + ' ' + t('复制') + '</button>' +
          '</div>' +
          '<pre id="coldRobocopyCmd" style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;padding:10px 14px;font-size:calc(11px * var(--font-scale));color:var(--text-primary);white-space:pre-wrap;word-break:break-all;margin:0">' + escapeHtml(t('请先填写目标目录')) + '</pre>' +
        '</div>' +
        '<div>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
            '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary)">' + t('Windows 任务计划（每日 03:00 执行）') + '</span>' +
            '<button class="btn btn-outline btn-sm" onclick="copyColdCmd(\'schtasks\')">' + window.icon('copy',{size:13}) + ' ' + t('复制') + '</button>' +
          '</div>' +
          '<pre id="coldSchtasksCmd" style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;padding:10px 14px;font-size:calc(11px * var(--font-scale));color:var(--text-primary);white-space:pre-wrap;word-break:break-all;margin:0">' + escapeHtml(t('请先填写目标目录')) + '</pre>' +
        '</div>'
    }) +
    '</div></div>';

  el.innerHTML = html;
  loadBackupHistory();
}

// ── 异地冷副本指引辅助函数 ──────────────────────────────────────────────────

window.refreshColdCmds = function() {
  var src = (document.getElementById('backupAutoPathInput') && document.getElementById('backupAutoPathInput').value) || '%USERPROFILE%\\Desktop';
  var dst = (document.getElementById('coldBackupDst') && document.getElementById('coldBackupDst').value) || '';
  if (!dst) {
    var ph = escapeHtml(t('请先填写目标目录'));
    var roboEl = document.getElementById('coldRobocopyCmd');
    var schtEl = document.getElementById('coldSchtasksCmd');
    if (roboEl) roboEl.textContent = t('请先填写目标目录');
    if (schtEl) schtEl.textContent = t('请先填写目标目录');
    return;
  }
  var robo = 'robocopy "' + src + '" "' + dst + '" *.cdbenc /MIR /R:3 /W:5';
  var scht = 'schtasks /create /sc DAILY /tn "CogniG-ColdBackup" /tr "robocopy \\"' + src + '\\" \\"' + dst + '\\" *.cdbenc /MIR /R:3 /W:5" /st 03:00 /ru SYSTEM /f';
  var roboEl = document.getElementById('coldRobocopyCmd');
  var schtEl = document.getElementById('coldSchtasksCmd');
  if (roboEl) roboEl.textContent = robo;
  if (schtEl) schtEl.textContent = scht;
};

window.selectColdBackupDst = async function() {
  try {
    var result = await window.api.setting.selectDirectory();
    if (result && !result.canceled && result.filePaths && result.filePaths[0]) {
      var inp = document.getElementById('coldBackupDst');
      if (inp) { inp.value = result.filePaths[0]; window.refreshColdCmds(); }
    }
  } catch(e) { /* 用户取消或不支持 */ }
};

window.copyColdCmd = function(type) {
  var el = document.getElementById(type === 'robocopy' ? 'coldRobocopyCmd' : 'coldSchtasksCmd');
  if (!el || !el.textContent || el.textContent === t('请先填写目标目录')) return;
  navigator.clipboard.writeText(el.textContent).then(function() {
    window.showToast && window.showToast(t('已复制到剪贴板'));
  });
};

// #32：框1/框2 页签切换
window.bkSwitchTab1 = function(tabId) {
  ['create','restore'].forEach(function(id) {
    var p = document.getElementById('bkPanel1_' + id);
    if (p) p.style.display = id === tabId ? '' : 'none';
  });
  document.querySelectorAll('[onclick^="bkSwitchTab1"]').forEach(function(btn) {
    var match = (btn.getAttribute('onclick') || '').match(/bkSwitchTab1\('(\w+)'\)/);
    if (match) { btn.classList.toggle('pm-tab-active', match[1] === tabId); }
  });
};
window.bkSwitchTab2 = function(tabId) {
  ['autoconfig','password'].forEach(function(id) {
    var p = document.getElementById('bkPanel2_' + id);
    if (p) p.style.display = id === tabId ? '' : 'none';
  });
  document.querySelectorAll('[onclick^="bkSwitchTab2"]').forEach(function(btn) {
    var match = (btn.getAttribute('onclick') || '').match(/bkSwitchTab2\('(\w+)'\)/);
    if (match) { btn.classList.toggle('pm-tab-active', match[1] === tabId); }
  });
};

var _backupHistPage = 1, _backupHistPageSize = 15;
async function loadBackupHistory() {
  // #B3-2：固定每页条数（不再随视口动态算），保证记录稍多即出现翻页条；自动备份后端仅保留最新 10 条、手动全保留
  _backupHistPageSize = 15;
  var el = document.getElementById('backupHistoryContainer');
  if (!el) return;
  try {
    var records = await window.api.backup.listHistory();
    if (!records || records.length === 0) {
      el.innerHTML = gwEmpty({ icon: 'info', title: t('暂无备份记录') });
      return;
    }
    var bhTotal = records.length;
    var bhTotalPages = Math.max(1, Math.ceil(bhTotal / _backupHistPageSize));
    if (_backupHistPage > bhTotalPages) _backupHistPage = 1;
    var bhPaged = records.slice((_backupHistPage - 1) * _backupHistPageSize, _backupHistPage * _backupHistPageSize);
    var html = '<table class="data-table"><thead><tr><th>' + t('操作类型') + '</th><th>' + t('备份文件') + '</th><th>' + t('操作人') + '</th><th>' + t('时间') + '</th></tr></thead><tbody>';
    bhPaged.forEach(function(r) {
      var eventLabel = r.event === 'database_backup_created' ? '<span class="tag tag-success">' + t('创建备份') + '</span>' :
        (r.event === 'database_backup_restored' ? '<span class="tag tag-warning">' + t('恢复备份') + '</span>' : '<span class="tag tag-draft">' + escapeHtml(r.event) + '</span>');
      html += '<tr>' +
        '<td>' + eventLabel + '</td>' +
        '<td style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale))">' + escapeHtml(r.file || '-') + '</td>' +
        '<td>' + escapeHtml(r.operator || '-') + '</td>' +
        '<td style="font-size:calc(11px * var(--font-scale))">' + formatDate(r.created_at) + '</td>' +
      '</tr>';
    });
    html += '</tbody></table>';
    if (bhTotal > _backupHistPageSize) {
      html += '<div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 0;font-size:calc(12px * var(--font-scale))">' +
        '<span style="color:var(--text-muted)">' + t('第 {p} / {n} 页，共 {total} 条', { p: _backupHistPage, n: bhTotalPages, total: bhTotal }) + '</span>' +
        (_backupHistPage > 1 ? '<button class="btn btn-outline btn-xs" onclick="_backupHistPage--;loadBackupHistory()">' + t('上一页') + '</button>' : '<button class="btn btn-outline btn-xs" disabled>' + t('上一页') + '</button>') +
        (_backupHistPage < bhTotalPages ? '<button class="btn btn-outline btn-xs" onclick="_backupHistPage++;loadBackupHistory()">' + t('下一页') + '</button>' : '<button class="btn btn-outline btn-xs" disabled>' + t('下一页') + '</button>') +
        '</div>';
    }
    el.innerHTML = html;
  } catch (e) {
    el.innerHTML = gwEmpty({ icon: 'info', title: t('暂无备份记录') });
  }
}

// 问题#16：保存统一备份密码
window.saveBackupPassword = async function() {
  var el = document.getElementById('unifiedBackupPwd');
  var pwd = el ? el.value : '';
  if (!pwd || pwd.length < 8) { showToast(t('备份密码至少8位'), 'error'); return; }
  if (!/[A-Z]/.test(pwd)) { showToast(t('备份密码须包含大写字母'), 'error'); return; }
  if (!/[a-z]/.test(pwd)) { showToast(t('备份密码须包含小写字母'), 'error'); return; }
  if (!/[0-9]/.test(pwd)) { showToast(t('备份密码须包含数字'), 'error'); return; }
  try {
    var res = await window.api.backup.setPassword(pwd);
    if (res && res.ok === false) { showToast(t('保存失败：') + (res.errorMsg || res.error || ''), 'error'); return; }
    showToast(t('备份密码已保存（创建/恢复/自动备份将统一使用）'), 'success');
    renderBackup(); // 刷新状态徽标 + 解锁创建按钮
  } catch (e) { showToast(t('保存失败：') + (e.message || ''), 'error'); }
};

window.createBackup = async function() {
  var op = document.getElementById('backupOp').value.trim() || currentOperatorName;
  showProgress(t('正在创建加密备份'));
  updateProgress(10, t('读取数据库文件...'));
  try {
    updateProgress(30, t('PBKDF2 密钥派生...'));
    // 使用已存储的统一备份密码（无需每次输入）
    var result = await window.api.backup.createWithStored(op);
    hideProgress();
    if (result && result.ok === false) { showToast(t('备份失败：') + (result.errorMsg || result.error || ''), 'error'); return; }
    var data = (result && result.data) ? result.data : result;
    if (data && data.canceled) return;   // 用户取消文件对话框
    if (data && data.success === false) { showToast(t('备份失败：') + (data.error || ''), 'error'); return; }
    showToast(t('备份创建成功'), 'success');
    // #B3-2：备份成功后立即刷新历史（复位到第 1 页，新记录在顶部），无需手动刷新/重进页面
    _backupHistPage = 1;
    loadBackupHistory();
  } catch (e) {
    hideProgress();
    showToast(t('备份失败: ') + (e.message || ''), 'error');
  }
};

window.restoreBackup = function() {
  var overrideEl = document.getElementById('restorePwd');
  var pwd = overrideEl ? overrideEl.value : '';
  var op = document.getElementById('restoreOp').value.trim() || currentOperatorName;
  showConfirmModal(t('确定要恢复备份吗？当前数据将被覆盖！'), async function() {
    var capToken = await requestCapabilityToken('backup:restore', t('恢复备份将覆盖当前所有数据，此操作不可撤销'));
    if (!capToken) return;
    showProgress(t('正在恢复备份'));
    updateProgress(15, t('验证备份文件完整性...'));
    try {
      updateProgress(40, t('解密数据...'));
      var result = await window.api.backup.restore(pwd, op, capToken);
      hideProgress();
      if (result && result.canceled) return;   // W-35: 用户取消文件对话框
      if (result && !result.success) { showToast(t('恢复失败：') + (result.error || ''), 'error'); return; }
      showToast(t('备份恢复成功'), 'success');
      // #B3-2：恢复成功后数据库已切换到恢复库（连接已重连，恢复事件已写入新库），立即刷新历史。
      // ⚠ 恢复后是恢复时刻那个库的历史 + 本次恢复事件；恢复后产生的备份记录已随旧库被覆盖（符合恢复语义）。
      _backupHistPage = 1;
      loadBackupHistory();
    } catch (e) {
      hideProgress();
      showToast(t('恢复失败: ') + (e.message || ''), 'error');
    }
  }, true);
};

// ── 浏览按钮：选择自动备份目录
window.selectAutoBackupDir = async function() {
  try {
    var dir = await window.api.setting.selectDirectory();
    if (dir) {
      var inp = document.getElementById('backupAutoPathInput');
      if (inp) inp.value = dir;
      await window.api.setting.set('backup_path', dir);
      showToast(t('备份目录已设置'), 'success');
    }
  } catch (e) { showToast(t('选择失败: ') + (e.message || ''), 'error'); }
};
