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
  try {
    var policyResult = await window.api.settingsControl.getBackupPolicy();
    s = gwUnwrap(policyResult, {}) || {};
  } catch (e) { /* ignore */ }
  var autoBackupHours = s.enabled ? '1' : '0';
  var backupRetention = String(s.retention_count || 7);
  var backupPath      = s.path || '';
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
          '<div style="position:relative"><input class="form-input" id="unifiedBackupPwd" type="password" placeholder="' + escapeHtml(t('≥8位，含大小写字母和数字')) + '" style="padding-right:36px"><span class="auth-toggle-pwd" ' + gwAction('bk.togglePwdVisibility', 'unifiedBackupPwd') + ' title="' + escapeHtml(t('显示/隐藏密码')) + '">' + icon('eye',{size:14}) + '</span></div>' +
        '</div>' +
        '<button class="btn btn-primary" ' + gwAction('bk.saveBackupPassword') + '>' + t('保存密码') + '</button>' +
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
        // data-bk-tab1 是 active 态定位锚点：bkSwitchTab1 靠它找同组按钮（原先靠解析 onclick 文本）
        return '<button class="pm-tab-btn' + (isActive ? ' pm-tab-active' : '') + '" data-bk-tab1="' + escapeHtml(tb.id) + '" ' + gwAction('bk.switchTab1', tb.id) + '>' + escapeHtml(tb.label) + '</button>';
      }).join('') +
    '</div>';
  }
  function bkTabHtml2(activeId, tabs) {
    return '<div style="display:flex;gap:2px;padding:4px;background:var(--bg-tertiary);border-radius:var(--radius-sm,6px);margin-bottom:14px">' +
      tabs.map(function(tb) {
        var isActive = tb.id === activeId;
        // data-bk-tab2 是 active 态定位锚点：bkSwitchTab2 靠它找同组按钮（原先靠解析 onclick 文本）
        return '<button class="pm-tab-btn' + (isActive ? ' pm-tab-active' : '') + '" data-bk-tab2="' + escapeHtml(tb.id) + '" ' + gwAction('bk.switchTab2', tb.id) + '>' + escapeHtml(tb.label) + '</button>';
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
        (hasBackupPwd ? '' : '<div class="backup-warning" style="margin-bottom:12px"><strong>' + t('提示') + '</strong> ' + t('请先在「备份密码」页签设置备份密码。') + '</div>') +
        '<button class="btn btn-primary" ' + gwAction('bk.createBackup') + ' style="width:100%"' + (hasBackupPwd ? '' : ' disabled') + '>' + t('创建备份') + '</button>' +
      '</div>' +
      // 恢复备份 panel（初始隐藏）
      '<div id="bkPanel1_restore" style="display:none">' +
        '<p style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:14px">' + t('从加密备份文件恢复数据，默认使用统一备份密码。恢复操作将覆盖当前数据库中的所有数据。') + '</p>' +
        '<details style="margin-bottom:12px"><summary style="cursor:pointer;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('该备份使用了不同的密码？点此手动输入') + '</summary>' +
          '<div class="form-group" style="margin-top:8px"><div style="position:relative"><input class="form-input" id="restorePwd" type="password" placeholder="' + escapeHtml(t('留空则使用统一备份密码')) + '" style="padding-right:36px"><span class="auth-toggle-pwd" ' + gwAction('bk.togglePwdVisibility', 'restorePwd') + ' title="' + escapeHtml(t('显示/隐藏密码')) + '">' + icon('eye',{size:14}) + '</span></div></div>' +
        '</details>' +
        '<div class="backup-warning" style="margin-bottom:16px"><strong>' + t('警告') + '</strong> ' + t('恢复操作将覆盖当前所有数据，此操作不可撤销！') + '</div>' +
        '<button class="btn btn-danger" ' + gwAction('bk.restoreBackup') + ' style="width:100%">' + t('恢复备份') + '</button>' +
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
          '<select class="form-select" style="width:140px" ' + gwAction.on('change', 'bk.saveSetting', 'auto_backup_hours') + '>' +
            backupSelOpt('0',  autoBackupHours, t('不启用')) +
            backupSelOpt('1',  autoBackupHours, t('启用')) +
          '</select>' +
        '</div>' +
        '<div class="settings-row" style="padding:10px 0;border-bottom:1px solid var(--border)">' +
          '<div class="settings-label"><span>' + t('保留备份数量') + '</span><span>' + t('超出后自动删除最旧的快照文件') + '</span></div>' +
          '<input class="form-input" type="number" min="1" max="100" id="backupRetentionInput" value="' + escapeHtml(backupRetention) + '" style="width:90px" ' + gwAction.on('change', 'bk.saveSetting', 'backup_retention_count') + '>' +
        '</div>' +
        '<div class="settings-row" style="padding:10px 0">' +
          '<div class="settings-label"><span>' + t('备份目录') + '</span><span>' + t('自动备份文件的存放路径，留空则使用桌面') + '</span></div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex:1;max-width:420px">' +
            '<input class="form-input" id="backupAutoPathInput" value="' + escapeHtml(backupPath) + '" placeholder="' + escapeHtml(t('留空则使用桌面')) + '" style="flex:1" ' + gwAction.on('change', 'bk.saveSetting', 'backup_path') + '>' +
            '<button class="btn btn-outline btn-sm" ' + gwAction('bk.selectAutoBackupDir') + '>' + t('浏览') + '</button>' +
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
            '<div style="position:relative"><input class="form-input" id="unifiedBackupPwd" type="password" placeholder="' + escapeHtml(t('≥8位，含大小写字母和数字')) + '" style="padding-right:36px"><span class="auth-toggle-pwd" ' + gwAction('bk.togglePwdVisibility', 'unifiedBackupPwd') + ' title="' + escapeHtml(t('显示/隐藏密码')) + '">' + icon('eye',{size:14}) + '</span></div>' +
          '</div>' +
          '<button class="btn btn-primary" ' + gwAction('bk.saveBackupPassword') + '>' + t('保存密码') + '</button>' +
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
      actions: '<button class="btn btn-outline btn-sm" ' + gwAction('bk.loadBackupHistory') + '>' + t('刷新') + '</button>',
      body: '<div id="backupHistoryContainer"><div class="loading"><div class="spinner"></div><p>' + t('加载中…') + '</p></div></div>'
    }) +

    // ── V5-9 离线协作包（.cgxpack）：导出向导 + 三步导入 + 交换台账
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px">' +
    gwPanel({
      title: t('离线协作包 · 导出'),
      cls: 'mb-0',
      body:
        '<div class="card-subtitle" style="margin-bottom:10px">' + t('将本机知识资产打包为 .cgxpack 文件，经 U 盘摆渡到其他单机导入。价格、许可证、用户、审计与脱敏映射永不入包。') + '</div>' +
        '<div style="display:flex;gap:14px;flex-wrap:wrap;margin-bottom:12px">' +
          ['dictionary', 'graph', 'rules', 'cases', 'golden'].map(function(k) {
            var labels = { dictionary: window.t('字段字典'), graph: window.t('工艺图谱'), rules: window.t('约束规则'), cases: window.t('案例复盘'), golden: window.t('黄金批次') };
            return '<label style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale));cursor:pointer">' +
              '<input type="checkbox" id="collabKind_' + k + '"' + (k === 'graph' ? '' : ' checked') + '> ' + labels[k] + '</label>';
          }).join('') +
        '</div>' +
        '<div class="form-group"><label class="form-label">' + t('工艺（导出图谱段必选；字段字典留空=全部工艺）') + '</label>' +
          '<select class="form-select" id="collabProcSel"><option value="">' + t('全部工艺') + '</option></select></div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">' +
          '<div class="form-group"><label class="form-label">' + t('本机标识') + '</label><input class="form-input" id="collabMachineLabel" placeholder="' + escapeHtml(t('如：研发-01')) + '"></div>' +
          '<div class="form-group"><label class="form-label">' + t('口令（可选，用于对端验证来源）') + '</label><input class="form-input" id="collabExportPwd" type="password" placeholder="' + escapeHtml(t('留空则不签名')) + '"></div>' +
        '</div>' +
        '<div class="card-subtitle" style="margin-bottom:10px">' + t('口令不落盘不入包，请通过独立渠道告知对端管理员。') + '</div>' +
        '<button class="btn btn-primary" ' + gwAction('bk.collabExport') + ' style="width:100%">' + t('导出协作包') + '</button>'
    }) +
    gwPanel({
      title: t('离线协作包 · 导入'),
      cls: 'mb-0',
      body:
        '<div class="card-subtitle" style="margin-bottom:10px">' + t('三步导入：选择文件并校验 → 逐条确认冲突处置 → 提交（单事务，中途出错不写入任何数据）。') + '</div>' +
        '<div style="display:flex;gap:10px;align-items:flex-end;margin-bottom:12px">' +
          '<div class="form-group" style="flex:1;margin-bottom:0"><label class="form-label">' + t('口令（可选，验证包来源）') + '</label><input class="form-input" id="collabImportPwd" type="password" placeholder="' + escapeHtml(t('与导出方约定的口令')) + '"></div>' +
          '<button class="btn btn-outline" ' + gwAction('bk.collabParse') + '>' + window.icon('folder', { size: 14 }) + ' ' + t('选择文件并校验') + '</button>' +
        '</div>' +
        '<div id="collabVerifyBanner"></div>' +
        '<div id="collabPreviewBox"></div>'
    }) +
    '</div>' +
    gwPanel({
      title: t('协作包交换台账'),
      actions: '<button class="btn btn-outline btn-sm" ' + gwAction('bk.collabLoadLog') + '>' + t('刷新') + '</button>',
      body: '<div id="collabLogBox">' + gwEmpty({ icon: 'info', title: t('暂无交换记录') }) + '</div>'
    }) +

    // ── 异地冷副本指引
    gwPanel({
      title: t('异地冷副本 · 计划任务指引'),
      body:
        '<div class="card-subtitle" style="margin-bottom:14px">' + t('以下命令把一次备份的三个文件（.cdbenc 主库、.archive.cdbenc 归档库、.mlbak 模型资产）一并同步到异地目录，建议通过 Windows 任务计划每日低峰期自动执行。三个文件缺一不可。') + '</div>' +
        '<div class="settings-row" style="padding:10px 0;border-bottom:1px solid var(--border);margin-bottom:14px">' +
          '<div class="settings-label"><span>' + t('目标目录') + '</span><span>' + t('异地路径：本地 NAS、映射网络驱动器或外置磁盘目录') + '</span></div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex:1;max-width:480px">' +
            '<input class="form-input" id="coldBackupDst" placeholder="' + escapeHtml(t('例：D:/ColdBackup 或网络路径')) + '" style="flex:1" ' + gwAction.on('input', 'bk.refreshColdCmds') + '>' +
            '<button class="btn btn-outline btn-sm" ' + gwAction('bk.selectColdBackupDst') + '>' + t('浏览') + '</button>' +
          '</div>' +
        '</div>' +
        '<div style="margin-bottom:12px">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
            '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary)">' + t('Robocopy 同步命令') + '</span>' +
            '<button class="btn btn-outline btn-sm" ' + gwAction('bk.copyColdCmd', 'robocopy') + '>' + window.icon('copy',{size:13}) + ' ' + t('复制') + '</button>' +
          '</div>' +
          '<pre id="coldRobocopyCmd" style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;padding:10px 14px;font-size:calc(11px * var(--font-scale));color:var(--text-primary);white-space:pre-wrap;word-break:break-all;margin:0">' + escapeHtml(t('请先填写目标目录')) + '</pre>' +
        '</div>' +
        '<div>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
            '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary)">' + t('Windows 任务计划（每日 03:00 执行）') + '</span>' +
            '<button class="btn btn-outline btn-sm" ' + gwAction('bk.copyColdCmd', 'schtasks') + '>' + window.icon('copy',{size:13}) + ' ' + t('复制') + '</button>' +
          '</div>' +
          '<pre id="coldSchtasksCmd" style="background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;padding:10px 14px;font-size:calc(11px * var(--font-scale));color:var(--text-primary);white-space:pre-wrap;word-break:break-all;margin:0">' + escapeHtml(t('请先填写目标目录')) + '</pre>' +
        '</div>'
    }) +
    '</div></div>';

  el.innerHTML = html;
  loadBackupHistory();
  collabLoadProcesses();
  collabLoadLog();
}

// ══ V5-9 离线协作包（.cgxpack）════════════════════════════════════════════════

var _collabImportFile = null;   // 已校验文件：{ filePath, manifest, hmacVerified }
var _collabPreview = null;      // previewImport 结果（冲突勾选按索引读取）

window.collabLoadProcesses = async function() {
  var sel = document.getElementById('collabProcSel');
  if (!sel) return;
  try {
    var res = await window.api.graph.listProcesses();
    var list = (res && res.data) ? res.data : (Array.isArray(res) ? res : []);
    list.forEach(function(p) {
      var opt = document.createElement('option');
      opt.value = p.process_code;
      opt.textContent = p.process_name + ' (' + p.process_code + ')';
      sel.appendChild(opt);
    });
  } catch (e) { /* 无工艺时保留“全部” */ }
};

window.collabExport = async function() {
  var kinds = ['dictionary', 'graph', 'rules', 'cases', 'golden'].filter(function(k) {
    var cb = document.getElementById('collabKind_' + k);
    return cb && cb.checked;
  });
  if (kinds.length === 0) { showToast(t('请至少选择一个导出段'), 'error'); return; }
  var procSel = document.getElementById('collabProcSel');
  var processCode = procSel ? procSel.value : '';
  if (kinds.indexOf('graph') >= 0 && !processCode) { showToast(t('导出图谱段必须选择工艺'), 'error'); return; }
  var machineLabel = (document.getElementById('collabMachineLabel') || {}).value || '';
  var passphrase = (document.getElementById('collabExportPwd') || {}).value || '';
  var capToken = await requestCapabilityToken('collab.import', t('导出协作包会将本机知识资产写出到外部文件'));
  if (!capToken) return;
  try {
    var res = await window.api.collab.export({
      kinds: kinds, processCode: processCode || null,
      machineLabel: machineLabel, passphrase: passphrase || undefined
    }, capToken);
    if (res && res.ok === false) { showToast(t('导出失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    var data = (res && res.data) ? res.data : res;
    if (data && data.canceled) return;
    showToast(t('协作包已导出'), 'success');
    var pwdEl = document.getElementById('collabExportPwd');
    if (pwdEl) pwdEl.value = '';
    collabLoadLog();
  } catch (e) { showToast(t('导出失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.collabParse = async function() {
  var banner = document.getElementById('collabVerifyBanner');
  var box = document.getElementById('collabPreviewBox');
  var passphrase = (document.getElementById('collabImportPwd') || {}).value || '';
  _collabImportFile = null; _collabPreview = null;
  if (box) box.innerHTML = '';
  try {
    var res = await window.api.collab.parse('', passphrase || undefined);
    if (res && res.ok === false) {
      if (banner) banner.innerHTML = _collabBanner('error', t('校验失败，导入已阻断：') + escapeHtml(gwApiErr(res, t('未知错误'))));
      return;
    }
    var data = (res && res.data) ? res.data : res;
    if (data && data.canceled) return;
    _collabImportFile = data;
    if (banner) {
      if (data.hmacVerified === true) {
        banner.innerHTML = _collabBanner('success', t('完整性与来源验证均通过（口令 HMAC 匹配）'));
      } else if (data.hmacVerified === false) {
        banner.innerHTML = _collabBanner('warning', t('口令验证失败：口令不匹配或包未签名，请与导出方核对'));
      } else {
        banner.innerHTML = _collabBanner('warning', t('未验证来源：仅通过完整性校验（未提供口令），请确认文件来自可信渠道'));
      }
      if (data.signatureVerified === true) {
        banner.innerHTML += _collabBanner('success', t('机器签名与包内公钥一致，请核对签名指纹') +
          ' <code>' + escapeHtml(data.machineKeyFingerprint || '') + '</code>');
      } else if (data.signatureVerified === false) {
        banner.innerHTML += _collabBanner('warning', t('机器签名验证失败，请与导出方核对后再导入'));
      } else {
        banner.innerHTML += _collabBanner('warning', t('此协作包没有可验证的机器签名'));
      }
    }
    var pv = await window.api.collab.preview(data.filePath);
    if (pv && pv.ok === false) {
      if (banner) banner.innerHTML = _collabBanner('error', t('预览失败：') + escapeHtml(gwApiErr(pv, t('未知错误'))));
      return;
    }
    _collabPreview = (pv && pv.data) ? pv.data : pv;
    _collabRenderPreview();
  } catch (e) {
    if (banner) banner.innerHTML = _collabBanner('error', t('校验失败，导入已阻断：') + escapeHtml(e.message || ''));
  }
};

function _collabBanner(kind, htmlText) {
  var color = kind === 'success' ? 'var(--success)' : (kind === 'warning' ? 'var(--warning)' : 'var(--danger)');
  var ic = kind === 'success' ? 'check-circle' : (kind === 'warning' ? 'alert' : 'close');
  return '<div style="display:flex;align-items:center;gap:8px;padding:10px 12px;margin-bottom:12px;' +
    'border:1px solid ' + color + ';border-radius:var(--radius-sm,6px);color:' + color + ';font-size:calc(12px * var(--font-scale))">' +
    window.icon(ic, { size: 15 }) + '<span>' + htmlText + '</span></div>';
}

function _collabRenderPreview() {
  var box = document.getElementById('collabPreviewBox');
  var p = _collabPreview;
  if (!box || !p) return;
  var m = _collabImportFile && _collabImportFile.manifest ? _collabImportFile.manifest : {};
  var html = '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:10px">' +
    t('来源机') + '：<strong>' + escapeHtml(m.machine_label || '-') + '</strong> · ' +
    t('打包时间') + '：<span style="font-family:var(--font-mono)">' + escapeHtml(formatUtcDate(m.created_at)) + '</span></div>';

  function secHead(name) {
    return '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;margin:10px 0 6px">' + name + '</div>';
  }
  function counts(newN, skipN, conflictN) {
    return '<span style="font-family:var(--font-mono)">' + t('新增 {n}', { n: newN }) + ' · ' + t('跳过 {n}', { n: skipN }) + (conflictN != null ? ' · ' + t('冲突 {n}', { n: conflictN }) : '') + '</span>';
  }

  if (p.dictionary) {
    html += secHead(t('字段字典')) + '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
      counts(p.dictionary.newCount, p.dictionary.dupCount, p.dictionary.conflicts.length) + '</div>';
    if (p.dictionary.conflicts.length) {
      html += '<div class="card-subtitle" style="margin:6px 0">' + t('以下字段本机已存在且内容不同，默认跳过；勾选表示用包内版本覆盖本机（绝不自动改码）') + '</div>' +
        '<div style="max-height:160px;overflow-y:auto;border:1px solid var(--border);border-radius:var(--radius-sm,6px);padding:6px 10px">' +
        p.dictionary.conflicts.map(function(c, i) {
          return '<label style="display:flex;align-items:center;gap:6px;padding:2px 0;font-size:calc(12px * var(--font-scale));cursor:pointer">' +
            '<input type="checkbox" class="collab-dict-ov" data-idx="' + i + '">' +
            '<span style="font-family:var(--font-mono)">' + escapeHtml(c.field_code) + '</span>' +
            '<span style="color:var(--text-muted)">' + escapeHtml(c.local_name) + ' → ' + escapeHtml(c.incoming_name) + '</span></label>';
        }).join('') + '</div>';
    }
  }
  if (p.rules) {
    html += secHead(t('约束规则')) + '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
      counts(p.rules.newCount, p.rules.dupCount, p.rules.conflicts.length) + '</div>';
    if (p.rules.conflicts.length) {
      html += '<div class="card-subtitle" style="margin:6px 0">' + t('以下规则本机已存在且内容不同，默认跳过；勾选表示覆盖') + '</div>' +
        '<div style="max-height:160px;overflow-y:auto;border:1px solid var(--border);border-radius:var(--radius-sm,6px);padding:6px 10px">' +
        p.rules.conflicts.map(function(c, i) {
          return '<label style="display:flex;align-items:center;gap:6px;padding:2px 0;font-size:calc(12px * var(--font-scale));cursor:pointer">' +
            '<input type="checkbox" class="collab-rule-ov" data-idx="' + i + '">' +
            '<span style="font-family:var(--font-mono)">' + escapeHtml(c.rule_code) + '</span>' +
            '<span style="color:var(--text-muted)">' + escapeHtml(c.local_name) + ' → ' + escapeHtml(c.incoming_name) + '</span></label>';
        }).join('') + '</div>';
    }
  }
  if (p.graph) {
    html += secHead(t('工艺图谱')) +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
        escapeHtml(p.graph.process_name) + ' (<span style="font-family:var(--font-mono)">' + escapeHtml(p.graph.process_code) + '</span>) · ' +
        '<span style="font-family:var(--font-mono)">' + t('节点 {n}', { n: p.graph.nodes }) + ' / ' + t('边 {n}', { n: p.graph.edges }) + ' / ' + t('测点绑定 {n}', { n: p.graph.metrics }) + '</span></div>';
    if (p.graph.processExists) {
      var defCode = p.graph.process_code + '_import_' + new Date().toISOString().slice(0, 10).replace(/-/g, '');
      html += '<div class="card-subtitle" style="margin:6px 0">' + t('本机已存在同名工艺，请选择处置方式：') + '</div>' +
        '<label style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale));cursor:pointer"><input type="radio" name="collabGraphMode" value="skip" checked> ' + t('整段跳过（不导入图谱）') + '</label>' +
        '<label style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale));cursor:pointer;margin-top:4px"><input type="radio" name="collabGraphMode" value="new_process"> ' + t('存为新工艺（撞码即阻断）') + '</label>' +
        '<input class="form-input" id="collabNewProcCode" value="' + escapeHtml(defCode) + '" style="margin-top:6px;font-family:var(--font-mono)">';
    }
    if (!p.graph.processExists && p.graph.boundFieldConflicts && p.graph.boundFieldConflicts.length) {
      html += '<div style="color:var(--danger);font-size:calc(12px * var(--font-scale));margin-top:6px">' +
        window.icon('alert', { size: 13 }) + ' ' +
        t('以下字段已绑定到本机节点（field_code 全局唯一），导入图谱段将被阻断：') +
        ' <span style="font-family:var(--font-mono)">' + escapeHtml(p.graph.boundFieldConflicts.join('、')) + '</span></div>';
    }
    if (p.graph.missingFields && p.graph.missingFields.length) {
      html += '<div style="color:var(--warning);font-size:calc(12px * var(--font-scale));margin-top:6px">' +
        t('以下绑定字段本机字典与包内字典均不含，导入时将跳过对应绑定：') +
        ' <span style="font-family:var(--font-mono)">' + escapeHtml(p.graph.missingFields.join('、')) + '</span></div>';
    }
  }
  if (p.cases) {
    html += secHead(t('案例复盘')) + '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
      counts(p.cases.newCount, p.cases.skipExisting + p.cases.skipNoTask, null) +
      (p.cases.skipNoTask ? ' <span style="color:var(--text-muted)">' + t('（{n} 条因本机无对应任务跳过）', { n: p.cases.skipNoTask }) + '</span>' : '') + '</div>';
  }
  if (p.golden) {
    html += secHead(t('黄金批次')) + '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
      counts(p.golden.newCount, p.golden.skipExisting + p.golden.skipNoTask, null) +
      (p.golden.skipNoTask ? ' <span style="color:var(--text-muted)">' + t('（{n} 条因本机无对应任务跳过）', { n: p.golden.skipNoTask }) + '</span>' : '') + '</div>';
  }

  html += '<button class="btn btn-primary" ' + gwAction('bk.collabCommit') + ' style="width:100%;margin-top:14px">' + t('提交导入（单事务）') + '</button>';
  box.innerHTML = html;
}

window.collabCommit = async function() {
  if (!_collabImportFile || !_collabPreview) { showToast(t('请先选择并校验协作包文件'), 'error'); return; }
  var p = _collabPreview;
  var resolutions = {};
  if (p.dictionary && p.dictionary.conflicts.length) {
    var ov = [];
    document.querySelectorAll('.collab-dict-ov').forEach(function(cb) {
      var i = parseInt(cb.getAttribute('data-idx'), 10);
      if (cb.checked && p.dictionary.conflicts[i]) ov.push(p.dictionary.conflicts[i].field_code);
    });
    resolutions.dictionaryOverwrite = ov;
  }
  if (p.rules && p.rules.conflicts.length) {
    var rov = [];
    document.querySelectorAll('.collab-rule-ov').forEach(function(cb) {
      var i = parseInt(cb.getAttribute('data-idx'), 10);
      if (cb.checked && p.rules.conflicts[i]) rov.push(p.rules.conflicts[i].rule_code);
    });
    resolutions.rulesOverwrite = rov;
  }
  if (p.graph && p.graph.processExists) {
    var mode = document.querySelector('input[name="collabGraphMode"]:checked');
    resolutions.graph = mode ? mode.value : 'skip';
    if (resolutions.graph === 'new_process') {
      resolutions.newProcessCode = ((document.getElementById('collabNewProcCode') || {}).value || '').trim();
    }
  }
  var passphrase = (document.getElementById('collabImportPwd') || {}).value || '';
  if (passphrase) resolutions.passphrase = passphrase;
  var capToken = await requestCapabilityToken('collab.import', t('导入协作包会将外来数据写入本机知识库'));
  if (!capToken) return;
  try {
    var res = await window.api.collab.commitImport(_collabImportFile.filePath, resolutions, capToken);
    if (res && res.ok === false) {
      var banner = document.getElementById('collabVerifyBanner');
      if (banner) banner.innerHTML = _collabBanner('error', t('导入失败（已整体回滚，未写入任何数据）：') + escapeHtml(gwApiErr(res, t('未知错误'))));
      return;
    }
    showToast(t('协作包导入完成'), 'success');
    _collabImportFile = null; _collabPreview = null;
    var box = document.getElementById('collabPreviewBox');
    if (box) box.innerHTML = '';
    var b2 = document.getElementById('collabVerifyBanner');
    if (b2) b2.innerHTML = '';
    collabLoadLog();
  } catch (e) { showToast(t('导入失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.collabLoadLog = async function() {
  var el = document.getElementById('collabLogBox');
  if (!el) return;
  try {
    var res = await window.api.collab.log();
    var rows = (res && res.data) ? res.data : (Array.isArray(res) ? res : []);
    if (!rows || rows.length === 0) {
      el.innerHTML = gwEmpty({ icon: 'info', title: t('暂无交换记录') });
      return;
    }
    var html = '<table class="data-table"><thead><tr><th>' + t('方向') + '</th><th>' + t('来源机') + '</th><th>' + t('内容段') + '</th><th>SHA256</th><th>' + t('来源验证') + '</th><th>' + t('结果') + '</th><th>' + t('时间') + '</th></tr></thead><tbody>';
    rows.slice(0, 30).forEach(function(r) {
      var dirTag = r.direction === 'export'
        ? '<span class="tag tag-success">' + t('导出') + '</span>'
        : '<span class="tag tag-warning">' + t('导入') + '</span>';
      var hmacLabel = r.hmac_verified === 1 ? t('已验证') : (r.hmac_verified === 0 ? t('验证失败') : t('未验证'));
      var kinds = '';
      try { kinds = (JSON.parse(r.kinds_json || '[]') || []).join(', '); } catch (e2) { kinds = ''; }
      var resultTxt = '';
      try {
        var rj = JSON.parse(r.result_json || '{}');
        resultTxt = Object.keys(rj).map(function(k) {
          var v = rj[k];
          return k + ':' + (typeof v === 'number' ? v : ((v.inserted || 0) + '+/' + (v.overwritten || 0) + '~/' + (v.skipped || 0) + '-'));
        }).join(' ');
      } catch (e3) { resultTxt = ''; }
      html += '<tr>' +
        '<td>' + dirTag + '</td>' +
        '<td>' + escapeHtml(r.machine_label || '-') + '</td>' +
        '<td style="font-size:calc(11px * var(--font-scale))">' + escapeHtml(kinds) + '</td>' +
        '<td style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale))" title="' + escapeHtml(r.sha256 || '') + '">' + escapeHtml((r.sha256 || '').slice(0, 12)) + '…</td>' +
        '<td>' + escapeHtml(hmacLabel) + '</td>' +
        '<td style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale))">' + escapeHtml(resultTxt) + '</td>' +
        '<td style="font-size:calc(11px * var(--font-scale))">' + formatUtcDate(r.created_at) + '</td>' +
      '</tr>';
    });
    html += '</tbody></table>';
    el.innerHTML = html;
  } catch (e) {
    el.innerHTML = gwEmpty({ icon: 'info', title: t('暂无交换记录') });
  }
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
  // V6.7 J73：**必须同时带走 .mlbak**。原命令只写 `*.cdbenc`，而一次备份产出三个文件
  // （主库 .cdbenc + 归档库 .archive.cdbenc + ML 资产 .mlbak）——前两个都以 .cdbenc 结尾会被匹配到，
  // **.mlbak 整个漏掉**。照着这条命令配置计划任务的人以为自己在做异地备份，
  // 真去恢复时才会撞上「未找到对应的 ML 资产备份文件（.mlbak）；为避免部分恢复已拒绝执行」。
  var patterns = '*.cdbenc *.mlbak';
  var robo = 'robocopy "' + src + '" "' + dst + '" ' + patterns + ' /MIR /R:3 /W:5';
  var scht = 'schtasks /create /sc DAILY /tn "CogniG-ColdBackup" /tr "robocopy \\"' + src + '\\" \\"' + dst + '\\" ' + patterns + ' /MIR /R:3 /W:5" /st 03:00 /ru SYSTEM /f';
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
  // P1-4：原先靠 [onclick^="bkSwitchTab1"] 选中同组按钮并从 onclick 文本正则解析 tabId；
  // 内联迁走后该选择器会静默失配（active 高亮不再跟随）。改用稳定的 data-bk-tab1 锚点。
  document.querySelectorAll('[data-bk-tab1]').forEach(function(btn) {
    btn.classList.toggle('pm-tab-active', btn.getAttribute('data-bk-tab1') === tabId);
  });
};
window.bkSwitchTab2 = function(tabId) {
  ['autoconfig','password'].forEach(function(id) {
    var p = document.getElementById('bkPanel2_' + id);
    if (p) p.style.display = id === tabId ? '' : 'none';
  });
  // P1-4：同 bkSwitchTab1，改用稳定的 data-bk-tab2 锚点（原 [onclick^=…] 迁移后会静默失配）
  document.querySelectorAll('[data-bk-tab2]').forEach(function(btn) {
    btn.classList.toggle('pm-tab-active', btn.getAttribute('data-bk-tab2') === tabId);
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
        '<td style="font-size:calc(11px * var(--font-scale))">' + formatUtcDate(r.created_at) + '</td>' +
      '</tr>';
    });
    html += '</tbody></table>';
    if (bhTotal > _backupHistPageSize) {
      html += '<div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 0;font-size:calc(12px * var(--font-scale))">' +
        '<span style="color:var(--text-muted)">' + t('第 {p} / {n} 页，共 {total} 条', { p: _backupHistPage, n: bhTotalPages, total: bhTotal }) + '</span>' +
        (_backupHistPage > 1 ? '<button class="btn btn-outline btn-xs" ' + gwAction('bk.histPagePrev') + '>' + t('上一页') + '</button>' : '<button class="btn btn-outline btn-xs" disabled>' + t('上一页') + '</button>') +
        (_backupHistPage < bhTotalPages ? '<button class="btn btn-outline btn-xs" ' + gwAction('bk.histPageNext') + '>' + t('下一页') + '</button>' : '<button class="btn btn-outline btn-xs" disabled>' + t('下一页') + '</button>') +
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
    var capToken = await requestCapabilityToken('backup:setPassword', t('设置备份密码将改变本机备份恢复凭据'));
    if (!capToken) return;
    var res = await window.api.backup.setPassword(pwd, capToken);
    if (res && res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    showToast(t('备份密码已保存（创建/恢复/自动备份将统一使用）'), 'success');
    renderBackup(); // 刷新状态徽标 + 解锁创建按钮
  } catch (e) { showToast(t('保存失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

/**
 * V6.7 J73：把「这次备份产出了哪三个文件、它们必须一起保管」摆给用户看。
 *
 * 为什么不是一条 toast：toast 会自己消失，而这是**用户需要照着做事**的信息
 * （拷到异地、别只拷一个）。产品对缺文件是 fail-closed 的，那条判断是对的——
 * 问题从来不是拒绝得不对，而是没人提前告诉他要保管三个。
 */
function _showBackupFilesNotice(files) {
  var list = Array.isArray(files) ? files : [];
  if (!list.length) { showToast(t('备份创建成功'), 'success'); return; }
  var roleOf = function (p) {
    if (/\.mlbak$/i.test(p)) return t('模型资产');
    if (/\.archive\.cdbenc$/i.test(p)) return t('归档库');
    return t('主库');
  };
  var rows = list.map(function (p) {
    var name = String(p).split(/[\/]/).pop();
    return '<div style="display:flex;gap:8px;align-items:baseline;padding:4px 0">' +
      '<span class="gw-tag">' + escapeHtml(roleOf(p)) + '</span>' +
      '<span class="mono" style="word-break:break-all">' + escapeHtml(name) + '</span>' +
    '</div>';
  }).join('');
  showModal(t('备份创建成功'),
    '<div style="min-width:360px;max-width:520px">' +
      '<div style="margin-bottom:10px;line-height:1.8">' +
        escapeHtml(t('这次备份产出了下面 3 个文件，它们属于同一次备份，必须一起保管：')) +
      '</div>' + rows +
      '<div style="margin-top:12px;color:var(--text-secondary);font-size:calc(12px * var(--font-scale));line-height:1.8">' +
        escapeHtml(t('恢复时三个文件缺一不可——只拷走其中一个或两个，恢复会被拒绝（这是为了避免只恢复一部分数据）。')) +
      '</div>' +
    '</div>',
    gwButton({ label: '知道了', variant: 'primary', onclick: 'closeModal()' }), false);
}

window.createBackup = async function() {
  var capToken = await requestCapabilityToken('backup:createWithStored', t('创建备份将导出当前数据库与 ML 资产'));
  if (!capToken) return;
  showProgress(t('正在创建加密备份'));
  updateProgress(10, t('读取数据库文件...'));
  try {
    updateProgress(30, t('PBKDF2 密钥派生...'));
    // 使用已存储的统一备份密码（无需每次输入）
    var result = await window.api.backup.createWithStored(capToken);
    hideProgress();
    if (result && result.ok === false) { showToast(t('备份失败：') + gwApiErr(result, t('未知错误')), 'error'); return; }
    var data = (result && result.data) ? result.data : result;
    if (data && data.canceled) return;   // 用户取消文件对话框
    if (data && data.success === false) { showToast(t('备份失败：') + gwApiErr(data, t('未知错误')), 'error'); return; }
    // V6.7 J73：备份产出的是**三个必须一起保管的文件**，界面此前从未说过这件事。
    // 一条 toast 说不清也留不住，改为成功后弹一屏把三个文件名和保管要求一起摆出来——
    // 缺任何一个，恢复都会被 fail-closed 拒绝（那个拒绝是对的，问题在于没人提前告诉用户）。
    _showBackupFilesNotice(data && data.files);
    // #B3-2：备份成功后立即刷新历史（复位到第 1 页，新记录在顶部），无需手动刷新/重进页面
    _backupHistPage = 1;
    loadBackupHistory();
  } catch (e) {
    hideProgress();
    showToast(t('备份失败: ') + gwApiErr(e, t('未知错误')), 'error');
  }
};

window.restoreBackup = function() {
  var overrideEl = document.getElementById('restorePwd');
  var pwd = overrideEl ? overrideEl.value : '';
  showConfirmModal(t('确定要恢复备份吗？当前数据将被覆盖！'), async function() {
    var capToken = await requestCapabilityToken('backup:restore', t('恢复备份将覆盖当前所有数据，此操作不可撤销'));
    if (!capToken) return;
    showProgress(t('正在恢复备份'));
    updateProgress(15, t('验证备份文件完整性...'));
    try {
      updateProgress(40, t('解密数据...'));
      var result = await window.api.backup.restore(pwd, capToken);
      hideProgress();
      // ⚠ V6.7 J72/J74：这里原本是
      //     if (result && result.canceled) return;
      //     if (result && !result.success) showToast(t('恢复失败：') + gwApiErr(result, t('未知错误')));
      //   两条都踩空：`canceled` 字段从来不存在（用户按"取消"会看到一条红色的恢复失败），
      //   而前置闸返回的是 `{ok:false, errorMsg}` ⇒ `result.error` 是 undefined ⇒
      //   `|| ''` 把真因整条降级成空串，toast 就是「恢复失败：」后面**空白**。
      //   现在统一走 `gwFailure`：它两种信封都认，并把原因码翻成人话、带出下一步入口。
      //   ⚠ 前缀只在这里拼一次——服务层已不再自带「恢复失败: 」（J74 的双重前缀就是这么来的）。
      var f = gwFailure(result, t('恢复未完成，且未能取得具体原因'));
      if (f.canceled) return;                                  // 用户自己取消，不是失败
      if (!result || result.ok !== true) { showToast(t('恢复失败：') + f.text, 'error'); return; }
      showToast(t('备份恢复成功'), 'success');
      // #B3-2：恢复成功后数据库已切换到恢复库（连接已重连，恢复事件已写入新库），立即刷新历史。
      // ⚠ 恢复后是恢复时刻那个库的历史 + 本次恢复事件；恢复后产生的备份记录已随旧库被覆盖（符合恢复语义）。
      _backupHistPage = 1;
      loadBackupHistory();
    } catch (e) {
      hideProgress();
      // 通道本身抛错（invoke reject）：同一个读取器负责剥掉 `Error invoking remote method …` 外壳。
      showToast(t('恢复失败：') + gwFailure(e, t('恢复未完成，且未能取得具体原因')).text, 'error');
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
      var saved = await window.saveBackupPolicyField('backup_path', dir);
      if (saved === false) return;
      showToast(t('备份目录已设置'), 'success');
    }
  } catch (e) { showToast(t('选择失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.saveBackupPolicyField = async function(key, value) {
  var policyResult = await window.api.settingsControl.getBackupPolicy();
  var policy = gwUnwrap(policyResult, {}) || {};
  if (key === 'auto_backup_hours') policy.enabled = String(value) === '1';
  else if (key === 'backup_retention_count') policy.retention_count = parseInt(value, 10);
  else if (key === 'backup_path') policy.path = String(value || '');
  if (!policy || !Number.isInteger(policy.retention_count) || policy.retention_count < 1 || policy.retention_count > 100) {
    throw new Error(t('保留备份数量必须为 1-100 的整数'));
  }
  if (!currentUserInfo || currentUserInfo.role !== 'admin') {
    showToast(t('仅管理员可修改自动备份策略'), 'error');
    return false;
  }
  var result = await window.withCapability(
    'settings.control.admin',
    t('修改自动备份策略需要管理员二次验证'),
    function(token) { return window.api.settingsControl.setBackupPolicy({
      enabled: !!policy.enabled, retention_count: policy.retention_count, path: policy.path || '', capabilityToken: token,
    }); }
  );
  if (result === null) return false;
  if (!result || result.ok === false) throw new Error(result && result.errorMsg || t('保存失败'));
  window.clearCapabilityTokenCache('settings.control.admin');
  showToast(t('自动备份策略已保存'), 'success');
  return true;
};

// ── P1-4 事件委托注册（bk.* 命名空间）────────────────────────────────────────
// 每个 handler 只转调原全局函数，不含业务逻辑；原多语句内联的语句顺序原样保留。
gwRegisterActions({
  // 框1/框2 页签切换（active 高亮由 bkSwitchTab1/2 经 data-bk-tab1/2 锚点维护）
  'bk.switchTab1': function (tabId) { bkSwitchTab1(tabId); },
  'bk.switchTab2': function (tabId) { bkSwitchTab2(tabId); },

  // 备份密码 / 创建 / 恢复
  'bk.togglePwdVisibility': function (inputId) { togglePwdVisibility(inputId); },
  'bk.saveBackupPassword': function () { saveBackupPassword(); },
  'bk.createBackup': function () { createBackup(); },
  'bk.restoreBackup': function () { restoreBackup(); },

  // 自动备份设置（原内联 saveSetting('key', this.value) → key 走渲染参数，值现取现读）
  'bk.saveSetting': function (key, el) { saveBackupPolicyField(key, el.value); },
  'bk.selectAutoBackupDir': function () { selectAutoBackupDir(); },

  // 备份历史（原多语句内联：_backupHistPage--/++ 紧跟 loadBackupHistory()）
  'bk.loadBackupHistory': function () { loadBackupHistory(); },
  'bk.histPagePrev': function () { _backupHistPage--; loadBackupHistory(); },
  'bk.histPageNext': function () { _backupHistPage++; loadBackupHistory(); },

  // 协作包导出/校验/提交/日志
  'bk.collabExport': function () { collabExport(); },
  'bk.collabParse': function () { collabParse(); },
  'bk.collabCommit': function () { collabCommit(); },
  'bk.collabLoadLog': function () { collabLoadLog(); },

  // 冷备份命令区
  'bk.refreshColdCmds': function () { refreshColdCmds(); },
  'bk.selectColdBackupDst': function () { selectColdBackupDst(); },
  'bk.copyColdCmd': function (kind) { copyColdCmd(kind); },
});
