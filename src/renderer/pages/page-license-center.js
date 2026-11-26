// P3-T1: 许可证管理中心
// 功能：展示许可证状态、导入许可证 JSON、吊销许可证、查看机器指纹

(function () {
  'use strict';

  /**
   * 渲染许可证管理中心页面（由 app.js switchPage 调用）
   */
  window.renderLicenseCenter = async function () {
    var container = document.querySelector('#page-license-center .content');
    if (!container) return;
    showSkeleton(container, 3);

    var status = null;
    var fingerprint = '';
    var packNames = new Map();
    try {
      // 并行拉取（原为两次串行 await，机器指纹计算较慢会拖慢整页加载）
      var _res = await Promise.all([
        window.api.license.getStatus(),
        window.api.license.getMachineFingerprint(),
      ]);
      status = _res[0];
      var fp = _res[1];
      // IPC 返回 { fingerprint: '...' } 对象，取 .fingerprint 字段
      fingerprint = typeof fp === 'string' ? fp : (fp && fp.fingerprint ? fp.fingerprint : '');
      if (fingerprint === 'unknown') fingerprint = '';
    } catch (e) {
      container.innerHTML = '<div style="padding:32px;color:var(--danger)">' + t('加载失败：') + escapeHtml(String(e)) + '</div>';
      return;
    }

    var codes = status.authorized_packs || [];
    if (codes.length && !codes.includes('*')) {
      var catalogs = await Promise.allSettled([
        Promise.resolve().then(function () { return window.api.pack.listBundled(); }),
        Promise.resolve().then(function () { return window.api.graph.listProcesses(); }),
      ]);
      catalogs.forEach(function (result, index) {
        if (result.status !== 'fulfilled' || !result.value || !result.value.ok || !Array.isArray(result.value.data)) return;
        result.value.data.forEach(function (entry) {
          var item = index === 0 ? entry && entry.manifest : entry;
          var name = item && (item.pack_name || item.process_name);
          if (name && item.process_code) packNames.set(item.process_code, name);
        });
      });
    }
    container.innerHTML = _buildHtml(status, fingerprint, packNames);
  };

  // ─────────────────────────────────────────────────────
  // 构建页面 HTML
  // ─────────────────────────────────────────────────────

  function _buildHtml(status, fingerprint, packNames) {
    var tierLabel = _tierLabel(status.tier);
    var statusColor = status.valid
      ? (status.in_grace_period ? 'var(--warning, var(--color-legacy-ffd600))' : 'var(--success, var(--color-legacy-00e676))')
      : 'var(--danger, var(--color-legacy-d50000))';
    var statusText = status.valid
      ? (status.in_grace_period ? t('宽限期内') : t('有效'))
      : (status.tier ? t('已过期') : t('未导入'));

    var daysHtml = '';
    if (status.valid && status.days_remaining !== null) {
      var days = status.days_remaining;
      if (days < 0) {
        daysHtml = '<span style="color:var(--warning,var(--color-legacy-ffd600))">' + t('已过期 {n} 天（宽限期内）', { n: Math.abs(days) }) + '</span>';
      } else if (days <= 7) {
        daysHtml = '<span style="color:var(--warning,var(--color-legacy-ffd600))">' + t('{n} 天后到期', { n: days }) + '</span>';
      } else {
        daysHtml = '<span>' + t('{n} 天后到期', { n: days }) + '</span>';
      }
    }

    // V6.7 J4：特性名走**人语注册表**（`HumanLabels.enumLabel('licenseFeature', …)`），
    // 不再在本页维护局部表——原局部表只有 8 个键、证里有 12 个，于是
    // `econ.advanced` / `scaleup` / `doe` / `graph.retire` 四个裸机器键直接上屏。
    // 现在漏键由 FEAT01 那道门拦（旗舰清单每个键都必须有中文名）。
    var featuresHtml = '';
    if (status.features && status.features.length > 0) {
      featuresHtml = status.features.map(function (f) {
        var name = (window.HumanLabels && window.HumanLabels.enumLabel)
          ? window.HumanLabels.enumLabel('licenseFeature', f) : f;
        return '<span class="license-feature-badge" title="' + escapeHtml(f) + '">' + escapeHtml(name) + '</span>';
      }).join('');
    } else {
      featuresHtml = '<span style="color:var(--text-secondary)">—</span>';
    }

    var packsHtml = '';
    var _packs = status.authorized_packs || [];
    if (_packs.length === 0 || _packs.indexOf('*') !== -1) {
      packsHtml = '<span style="color:var(--text-secondary)">' + t('不限（全部工艺包）') + '</span>';
    } else {
      packsHtml = _packs.map(function (pc) {
        var name = packNames.get(pc) || pc;
        return '<span class="license-feature-badge" title="' + escapeHtml(pc) + '">' + escapeHtml(name) + '</span>';
      }).join('');
    }

    var errorHtml = '';
    if (status.error) {
      errorHtml = '<div class="license-error-msg">' + escapeHtml(status.error) + '</div>';
    }

    // 版本功能对照表
    var tierTable = [
      '<table style="width:100%;border-collapse:collapse;font-size:calc(12px * var(--font-scale));margin-top:12px">',
      '  <thead><tr>',
      '    <th style="text-align:left;padding:6px 10px;border-bottom:1px solid var(--border);color:var(--text-secondary)">' + t('功能') + '</th>',
      '    <th style="text-align:center;padding:6px 10px;border-bottom:1px solid var(--border);color:var(--color-legacy-94a3b8)">' + t('标准版') + '</th>',
      '    <th style="text-align:center;padding:6px 10px;border-bottom:1px solid var(--border);color:var(--color-legacy-60a5fa)">' + t('企业版') + '</th>',
      '    <th style="text-align:center;padding:6px 10px;border-bottom:1px solid var(--border);color:var(--color-legacy-a78bfa)">' + t('旗舰版') + '</th>',
      '  </tr></thead><tbody>',
    ];
    var catalog = status.tier_features || {};
    var tiers = ['standard', 'enterprise', 'flagship'];
    var keys = new Set(tiers.flatMap(function (tier) { return catalog[tier] || []; }));
    if (typeof window.moduleEnabled === 'function' && !window.moduleEnabled('economics')) keys.delete('econ.advanced');
    keys.forEach(function (key) {
      var name = window.HumanLabels.enumLabel('licenseFeature', key);
      var active = status.valid ? status.tier : null;
      var hl = function(tier, yes) {
        var isActive = active === tier;
        var val = yes ? icon('check', { size: 14, color: isActive ? 'var(--success,var(--color-legacy-00e676))' : 'currentColor' }) : '<span style="color:var(--text-muted)">—</span>';
        return '<td style="text-align:center;padding:5px 10px;' + (isActive && yes ? 'color:var(--success,var(--color-legacy-00e676));font-weight:700' : yes ? '' : 'color:var(--text-muted)') + '">' + val + '</td>';
      };
      var cells = tiers.map(function (tier) { return hl(tier, (catalog[tier] || []).includes(key)); });
      tierTable.push('<tr><td style="padding:5px 10px;color:var(--text-primary)">' + escapeHtml(name) + '</td>' + cells.join('') + '</tr>');
    });
    tierTable.push('</tbody></table>');

    // ── 激活状态大卡 ──
    var statusCard = status.tier ? [
      '<div class="data-panel" style="border:2px solid ' + statusColor + '">',
      '  <div class="data-panel-body" style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">',
      '    <div style="font-size:calc(26px * var(--font-scale))">' + icon(status.valid && !status.in_grace_period ? 'check' : 'alert', { size: 26, color: statusColor }) + '</div>',
      '    <div style="flex:1;min-width:0">',
      '      <div style="font-size:calc(17px * var(--font-scale));font-weight:700;color:' + statusColor + '">' + escapeHtml(tierLabel) + ' · ' + escapeHtml(status.valid && !status.in_grace_period ? t('已激活') : statusText) + '</div>',
      '      <div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-top:2px">' + t('被授权方：') + escapeHtml(status.licensee || '—') + ' &nbsp;|&nbsp; ' + t('到期：') + escapeHtml((status.expires_at || '').slice(0,10)) + (daysHtml ? ' &nbsp;(' + daysHtml + ')' : '') + '</div>',
      '    </div>',
      '    <div style="font-size:calc(13px * var(--font-scale));font-weight:600;color:' + statusColor + ';white-space:nowrap">' + escapeHtml(statusText) + '</div>',
      '  </div>',
      errorHtml,
      '</div>',
    ].join('') : [
      '<div class="data-panel" style="border:2px solid var(--text-muted);background:var(--bg-tertiary,var(--color-legacy-2a3340))">',
      '  <div class="data-panel-body" style="display:flex;align-items:center;gap:16px">',
      '    <div style="font-size:calc(26px * var(--font-scale))">' + icon('lock', { size: 26 }) + '</div>',
      '    <div>',
      '      <div style="font-size:calc(17px * var(--font-scale));font-weight:700;color:var(--text-muted)">' + t('未激活') + '</div>',
      '      <div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-top:2px">' + t('请导入许可证文件以激活系统功能') + '</div>',
      '    </div>',
      '  </div>',
      '</div>',
    ].join('');

    // ── 左列：授权详情（与右列动作卡同处两栏，等高对齐）──
    var leftCol = [
      status.tier ? [
        '<div class="data-panel license-status-card">',
        '  <div class="data-panel-head"><span class="data-panel-title">' + t('授权详情') + '</span></div>',
        '  <div class="license-info-grid">',
        '    <div class="license-info-row"><span class="label">' + t('版本分层') + '</span><span class="value">' + escapeHtml(tierLabel) + '</span></div>',
        '    <div class="license-info-row"><span class="label">' + t('被授权方') + '</span><span class="value">' + escapeHtml(status.licensee || '—') + '</span></div>',
        '    <div class="license-info-row"><span class="label">' + t('到期时间') + '</span><span class="value">' + escapeHtml((status.expires_at || '').slice(0,10)) + '</span></div>',
        '    <div class="license-info-row"><span class="label">' + t('剩余天数') + '</span><span class="value">' + (daysHtml || '—') + '</span></div>',
        '    <div class="license-info-row"><span class="label">' + t('已授权功能') + '</span><span class="value" style="flex-wrap:wrap;display:flex;gap:4px">' + featuresHtml + '</span></div>',
        '    <div class="license-info-row"><span class="label">' + t('已授权工艺包') + '</span><span class="value" style="flex-wrap:wrap;display:flex;gap:4px">' + packsHtml + '</span></div>',
        '  </div>',
        '</div>',
      ].join('') : '',
    ].join('');

    // ── 版本功能对照（全宽，置于两栏之下，左右拉伸）──
    var tierCard = [
      '<div class="card license-tier-card">',
      '  <div class="data-panel-head"><span class="data-panel-title">' + t('版本功能对照') + '</span></div>',
      tierTable.join(''),
      '</div>',
    ].join('');

    // ── 右列：机器指纹（置顶）+ 导入 + 升级 + 吊销（紧凑，总高度与左侧授权详情对齐）──
    var rightCol = [
      // 机器指纹（问题 2.4：置于右列首位，方便先复制指纹再激活）
      '<div class="data-panel">',
      '  <div class="data-panel-head"><span class="data-panel-title">' + t('机器指纹') + '</span></div>',
      // Z1 界面普查：卡片由 .card 迁到 .data-panel 后，.license-right-compact .card 的内边距规则失效，正文贴左框；
      // 按 data-panel 规范包一层 data-panel-body
      '  <div class="data-panel-body">',
      '  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">',
      '    <code id="machineFingerprint" style="font-family:monospace;font-size:calc(11px * var(--font-scale));background:var(--bg-tertiary,var(--color-legacy-2a3340));padding:5px 10px;border-radius:6px;user-select:all;flex:1;min-width:0;word-break:break-all">' + escapeHtml(fingerprint || t('暂时读不到本机机器码')) + '</code>',
      '    <button class="btn btn-outline btn-sm" ' + gwAction('license.copyFingerprint') + (fingerprint ? '' : ' disabled') + ' style="white-space:nowrap;flex-shrink:0">' + t('复制') + '</button>',
      '  </div>',
      '  <div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-top:6px">' + t('提供给许可证颁发方以绑定机器授权') + '</div>',
      '  </div>',
      '</div>',

      // 导入/更换
      '<div class="data-panel">',
      '  <div class="data-panel-head"><span class="data-panel-title">' + (status.tier ? t('更新/替换许可证') : t('激活许可证')) + '</span></div>',
      '  <div class="data-panel-body">',
      !status.tier ? [
        '  <div style="background:var(--bg-tertiary,var(--color-legacy-2a3340));border-radius:8px;padding:12px;margin-bottom:12px;font-size:calc(12px * var(--font-scale));line-height:1.8;color:var(--text-secondary)">',
        '    <div style="font-weight:600;color:var(--text-primary);margin-bottom:6px">' + t('激活步骤') + '</div>',
        '    <div>' + t('① 联系许可证颁发方，提供下方机器指纹') + '</div>',
        '    <div>' + t('② 收到许可证 JSON 后粘贴至下方') + '</div>',
        '    <div>' + t('③ 点击"验证并导入"') + '</div>',
        '  </div>',
      ].join('') : '',
      '  <textarea id="licenseJsonInput" rows="3" placeholder=\'{"payload":"...","signature":"..."}\'',
      '    style="width:100%;box-sizing:border-box;font-family:monospace;font-size:calc(11px * var(--font-scale));resize:vertical;',
      '      background:var(--bg-tertiary,var(--color-legacy-2a3340));color:var(--text-primary);border:1px solid var(--border);',
      '      border-radius:6px;padding:8px;margin-bottom:8px"></textarea>',
      '  <div style="display:flex;gap:8px">',
      '    <button class="btn btn-primary btn-sm" ' + gwAction('license.import') + '>' + t('验证并导入') + '</button>',
      '    <button class="btn btn-outline btn-sm" ' + gwAction('license.loadFromFile') + '>' + t('从文件加载') + '</button>',
      '  </div>',
      '  <div id="licenseImportResult" style="margin-top:8px;font-size:calc(12px * var(--font-scale))"></div>',
      '  </div>',
      '</div>',

      // 升级申请
      (status.tier && status.tier !== 'flagship' ? [
        '<div class="data-panel">',
        '  <div class="data-panel-head"><span class="data-panel-title">' + t('申请版本升级') + '</span></div>',
        '  <div class="data-panel-body">',
        '  <div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:10px">' + t('生成升级请求报文发送给许可证颁发方，收到新许可证后在上方重新导入。') + '</div>',
        '  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">',
        '    <select class="form-select form-input-sm" id="upgradeTargetTier">',
        (status.tier === 'standard' ? '      <option value="enterprise">' + t('升级至企业版') + '</option>' : ''),
        '      <option value="flagship">' + t('升级至旗舰版') + '</option>',
        '    </select>',
        '    <button class="btn btn-outline btn-sm" ' + gwAction('license.generateUpgradeRequest') + '>' + t('生成请求') + '</button>',
        '  </div>',
        '  <div id="upgradeRequestResult" style="margin-top:10px"></div>',
        '  </div>',
        '</div>',
      ].join('') : ''),

      // 吊销
      (status.tier ? [
        '<div class="data-panel" style="border-color:var(--danger,var(--color-legacy-d50000))">',
        '  <div class="data-panel-head"><span class="data-panel-title" style="color:var(--danger,var(--color-legacy-d50000))">' + t('吊销许可证') + '</span></div>',
        '  <div class="data-panel-body">',   // #B3-3：套带 14px 内边距的正文容器，避免文字/按钮贴左框
        '    <div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:10px">' + t('吊销后立即失去许可证功能，已有数据不受影响。') + '</div>',
        '    <button class="btn btn-sm" style="background:var(--danger,var(--color-legacy-d50000));color:var(--color-legacy-fff)" ' + gwAction('license.revoke') + '>' + t('吊销当前许可证') + '</button>',
        '  </div>',
        '</div>',
      ].join('') : ''),
    ].join('');

    return [
      '<div class="page-container flex-col h-full">',
      '<div class="data-panel flex-1 overflow-y-auto" style="padding:20px"><div class="license-center-wrap">',
      statusCard,
      '<div class="license-two-col' + (leftCol ? '' : ' is-single') + '">',
      leftCol ? '<div class="license-col">' + leftCol + '</div>' : '',
      '<div class="license-col license-right-compact">' + rightCol + '</div>',
      '</div>',
      tierCard,
      '</div></div></div>',
    ].join('\n');
  }

  function _tierLabel(tier) {
    if (!tier) return t('未授权');
    var map = { standard: t('标准版'), enterprise: t('企业版'), flagship: t('旗舰版') };
    return map[tier] || tier;
  }

  // ─────────────────────────────────────────────────────
  // 全局动作函数
  // ─────────────────────────────────────────────────────

  window.copyMachineFingerprint = function () {
    var el = document.getElementById('machineFingerprint');
    if (!el) return;
    var text = el.textContent || '';
    navigator.clipboard.writeText(text).then(function () {
      showToast(t('机器指纹已复制到剪贴板'), 'success');
    }).catch(function () {
      showToast(t('复制失败，请手动选择复制'), 'error');
    });
  };

  window.importLicense = async function () {
    var input = document.getElementById('licenseJsonInput');
    var resultEl = document.getElementById('licenseImportResult');
    if (!input || !resultEl) return;

    var jsonText = (input.value || '').trim();
    if (!jsonText) {
      resultEl.innerHTML = '<span style="color:var(--danger,var(--color-legacy-d50000))">' + t('请先粘贴许可证 JSON 文本') + '</span>';
      return;
    }

    resultEl.innerHTML = '<span style="color:var(--text-secondary)">' + t('验证中…') + '</span>';
    try {
      var res = await window.api.license.import(jsonText);
      if (res && res.ok) {
        var s = res.status;
        resultEl.innerHTML = '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--success,var(--color-legacy-00e676))">' + icon('check', { size: 14, color: 'var(--success,var(--color-legacy-00e676))' }) + t('导入成功！版本：') +
          escapeHtml(_tierLabel(s.tier)) + t('，到期：') + escapeHtml(s.expires_at || '—') + '</span>';
        showToast(t('许可证导入成功'), 'success');
        // H3：刷新许可证缓存 + 显隐 + 状态栏（单一入口，回退旧状态栏刷新）
        if (window._refreshLicenseStatus) window._refreshLicenseStatus();
        else if (window.refreshLicenseStatus) window.refreshLicenseStatus();
        setTimeout(function () { window.renderLicenseCenter(); }, 800);
      } else {
        var errMsg = (res && res.error) ? res.error : t('未知错误');
        resultEl.innerHTML = '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--danger,var(--color-legacy-d50000))">' + icon('alert', { size: 14, color: 'var(--danger,var(--color-legacy-d50000))' }) + escapeHtml(errMsg) + '</span>';
      }
    } catch (e) {
      resultEl.innerHTML = '<span style="display:inline-flex;align-items:center;gap:4px;color:var(--danger,var(--color-legacy-d50000))">' + icon('alert', { size: 14, color: 'var(--danger,var(--color-legacy-d50000))' }) + escapeHtml(String(e)) + '</span>';
    }
  };

  window.loadLicenseFromFile = async function () {
    // 使用 setting:selectDirectory 替代，或通过 dialog 选择文件
    // 简化：通过 input[type=file] 读取（隐藏 DOM 元素）
    var fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,.lic,.license';
    fileInput.style.display = 'none';
    document.body.appendChild(fileInput);
    fileInput.addEventListener('change', function () {
      var file = fileInput.files[0];
      if (!file) { document.body.removeChild(fileInput); return; }
      var reader = new FileReader();
      reader.onload = function (e) {
        var text = e.target.result;
        var input = document.getElementById('licenseJsonInput');
        if (input) input.value = text;
        document.body.removeChild(fileInput);
      };
      reader.onerror = function () {
        showToast(t('文件读取失败'), 'error');
        document.body.removeChild(fileInput);
      };
      reader.readAsText(file, 'utf-8');
    });
    fileInput.click();
  };

  window.revokeLicense = function () {
    // B9修复：使用正确的 showModal 签名（title, bodyHtml, footerHtml）
    showModal(
      t('确认吊销许可证'),
      '<div style="font-size:calc(13px * var(--font-scale));line-height:1.7;color:var(--text-primary)">' + t('吊销后将<b>立即</b>失去所有许可证权限，已有数据不受影响。') + '<br>' + t('确定继续吊销？') + '</div>',
      '<button class="btn btn-outline" ' + gwAction('license.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="btn" style="background:var(--danger,var(--color-legacy-d50000));color:var(--color-legacy-fff);margin-left:8px" ' + gwAction('license.doRevokeConfirm') + '>' + t('确认吊销') + '</button>'
    );
    window._doRevokeLicense = async function() {
      closeModal();
      try {
        var result = await window.withCapability('license.revoke', t('吊销许可证需要二次验证'), function (token) {
          return window.api.license.revoke(token);
        });
        if (result === null) return;
        if (!result || !result.ok) {
          showToast(t('吊销失败：') + gwApiErr(result, t('未知错误')), 'error');
          return;
        }
        showToast(t('许可证已吊销'), 'success');
        // H3：吊销后同步刷新缓存 + 显隐 + 状态栏
        if (window._refreshLicenseStatus) window._refreshLicenseStatus();
        else if (window.refreshLicenseStatus) window.refreshLicenseStatus();
        window.renderLicenseCenter();
      } catch (e) {
        showToast(t('吊销失败：') + String(e), 'error');
      }
    };
  };

  window.generateUpgradeRequest = async function() {
    var tierEl = document.getElementById('upgradeTargetTier');
    var targetTier = tierEl ? tierEl.value : 'flagship';
    var resultEl = document.getElementById('upgradeRequestResult');
    if (!resultEl) return;
    resultEl.innerHTML = '<span style="color:var(--text-secondary)">' + t('生成中…') + '</span>';
    try {
      var status = await window.api.license.getStatus();
      var fp = await window.api.license.getMachineFingerprint();
      var fingerprint = typeof fp === 'string' ? fp : (fp && fp.fingerprint ? fp.fingerprint : '');
      var payload = {
        request_type: 'license_upgrade',
        current_tier: (status && status.tier) || 'unknown',
        requested_tier: targetTier,
        machine_fingerprint: fingerprint,
        current_licensee: (status && status.licensee) || '',
        timestamp: new Date().toISOString(),
      };
      var json = JSON.stringify(payload, null, 2);
      resultEl.innerHTML =
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-bottom:6px">' + t('将以下报文发送给许可证颁发方：') + '</div>' +
        '<pre style="background:var(--bg-tertiary,var(--color-legacy-2a3340));border-radius:6px;padding:10px;font-size:calc(11px * var(--font-scale));' +
          'white-space:pre-wrap;word-break:break-all;max-height:160px;overflow-y:auto">' +
          escapeHtml(json) + '</pre>' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('license.copyUpgradeRequest') + ' style="margin-top:6px">' + t('复制报文') + '</button>';
      window._upgradeRequestJson = json;
    } catch (e) {
      resultEl.innerHTML = '<span style="color:var(--danger)">' + t('生成失败：') + escapeHtml(String(e)) + '</span>';
    }
  };

  window._copyUpgradeRequest = function() {
    navigator.clipboard.writeText(window._upgradeRequestJson || '').then(function() {
      showToast(t('升级请求报文已复制'), 'success');
    }).catch(function() {
      showToast(t('复制失败，请手动选择文本'), 'error');
    });
  };

  // 暴露完整渲染函数供 page-settings.js 的许可证 Tab 复用，
  // 避免降级视图引用未定义的 showLicenseImportModal
  window.renderLicenseCenterHtml = _buildHtml;

  // 防御性兜底：若其他路径仍调用 showLicenseImportModal，弹出完整导入 Modal
  window.showLicenseImportModal = function () {
    showModal(
      t('导入许可证'),
      '<div style="margin-bottom:8px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('将许可证 JSON 文本粘贴至此处：') + '</div>' +
      '<textarea id="licenseJsonInput" rows="6" placeholder=\'{"payload":"...","signature":"..."}\'' +
        ' style="width:100%;box-sizing:border-box;font-family:monospace;font-size:calc(12px * var(--font-scale));resize:vertical;' +
        'background:var(--bg-tertiary,var(--color-legacy-2a3340));color:var(--text-primary);border:1px solid var(--border);' +
        'border-radius:6px;padding:8px"></textarea>' +
      '<div style="display:flex;gap:8px;margin-top:8px">' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('license.loadFromFile') + '>' + t('从文件加载') + '</button>' +
      '</div>' +
      '<div id="licenseImportResult" style="margin-top:8px;font-size:calc(12px * var(--font-scale))"></div>',
      '<button class="btn btn-outline" ' + gwAction('license.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('license.import') + '>' + t('验证并导入') + '</button>'
    );
  };

  // ── P1-4 事件委托注册（只在模块加载时执行一次）───────────────────────────────
  gwRegisterActions({
    'license.copyFingerprint': function () { copyMachineFingerprint(); },
    'license.import': function () { importLicense(); },
    'license.loadFromFile': function () { loadLicenseFromFile(); },
    'license.generateUpgradeRequest': function () { generateUpgradeRequest(); },
    'license.revoke': function () { revokeLicense(); },
    'license.closeModal': function () { closeModal(); },
    'license.doRevokeConfirm': function () { window._doRevokeLicense(); },
    'license.copyUpgradeRequest': function () { _copyUpgradeRequest(); },
  });

})();
