// ─────────────────────────────────────────────────────────────────────
// onboarding-wizard.js — 首启向导（V5.1 U1；V6.8 S1-6 / R19 / R20 改为四步）
//
// 管理员四步：①导入许可证（打包版正式模式下必需、不可跳过；开发/测试环境可跳过，避免 UI 冒烟被卡）
// ②从随包清单选择并载入工艺包（pack.listBundled/importBundled）③配置大模型（含「测试连接」，可稍后配置）
// ④导入第一份数据（直接打开数据接入的三步导入）。不再有演示数据这一步：客户只有正式模式，
// 演示/培训走沙盘（沙盘内固定演示模式，见 S2-4）。操作员无 pack.import 权限，只看「开始使用」。
//
// Token 时序（沿用 Opus 契约）：需要 Capability Token 的一步（pack.import）当场取 30s 一次性 token，
// 不预取、不跨步复用；withCapability 返回 null（用户取消二次验证）或 IPC !ok → 停在当前步，
// 不静默跳过、不回滚已完成步。许可证导入与模型保存走各自既有接口的授权（admin），API 密钥只从输入框读取、
// 提交后立即清空，不进入向导状态、不写日志。
//
// 铁律：只消费既有 window.api.*；组件复用 gwButton；用户可输入的内容进 HTML 前一律 escapeHtml；
// i18n 用 t()，本文件顶层无 t 形参遮蔽，直接用全局 t()。
// ─────────────────────────────────────────────────────────────────────
(function () {
  'use strict';

  var LS_SHOWN_KEY = '__onboarding_shown_v1';

  function _owFreshState(opts) {
    opts = opts || {};
    return {
      step: 1, licenseValid: false, licenseChecked: false, licenseError: '', licenseBusy: false,
      packs: [], packListFailed: false, packFile: null, packName: '', processCode: '',
      importedPackFile: null, packImported: false,
      providers: [], providerId: '', llmTested: false, llmMessage: '', llmBusy: false,
      sourcePage: typeof opts.sourcePage === 'string' ? opts.sourcePage : null,
      intent: typeof opts.intent === 'string' ? opts.intent : null
    };
  }
  var _ow = _owFreshState();

  /** 打包版正式模式：许可证是第一步、必需、不可跳过（R19/R20）。开发与测试环境不强制。 */
  function _owLicenseRequired() {
    return window._appPackaged === true && window._runtimeMode === 'PRODUCTION';
  }

  // ── 首启自动触发：admin + 库内无用户任务 + 本机从未展示过一次 ──
  // 例外（R20）：打包版正式模式下没有有效许可证时，无论是否展示过，都要把向导（许可证一步）打开——
  // 没有许可证，图谱编辑等功能都不可用，不能让使用者自己去找入口。
  window.onboardingMaybeAutoShow = async function () {
    try {
      if (!currentUserInfo || currentUserInfo.role !== 'admin') return;
      // 启动时的运行模式读取是异步的：没拿到「是否打包版」之前不能误判为可跳过
      if (window._appPackaged === undefined && window.api && window.api.runtime && window.api.runtime.getMode) {
        try {
          var rr = await window.api.runtime.getMode();
          var rd = (typeof window.gwUnwrap === 'function') ? window.gwUnwrap(rr) : (rr && rr.data);
          if (rd) { window._appPackaged = !!rd.packaged; if (!window._runtimeMode && rd.mode) window._runtimeMode = rd.mode; }
        } catch (e) { /* 读取失败按非打包版处理 */ }
      }
      if (_owLicenseRequired() && window.api && window.api.license) {
        var ls = null;
        try { ls = await window.api.license.getStatus(); } catch (e) { ls = null; }
        if (!(ls && ls.valid)) { window.onboardingOpen(); return; }
      }
      var seen = false;
      try { seen = localStorage.getItem(LS_SHOWN_KEY) === '1'; } catch (e) { /* 隐私模式等：视为未见过 */ }
      if (seen) return;
      var tasksRes = await window.api.task.list({ limit: 1, offset: 0 });
      var tasks = (tasksRes && tasksRes.tasks) ? tasksRes.tasks : (Array.isArray(tasksRes) ? tasksRes : []);
      if (tasks.length > 0) { try { localStorage.setItem(LS_SHOWN_KEY, '1'); } catch (e) {} return; }
      window.onboardingOpen();
    } catch (e) { /* 向导只是引导，探测失败静默跳过，不阻断登录 */ }
  };

  // ── 手动重新打开（设置页重开入口 / 空状态引导按钮 / 驾驶舱开工清单 均调此函数）──
  window.onboardingOpen = async function (opts) {
    opts = opts && typeof opts === 'object' ? opts : {};
    try { localStorage.setItem(LS_SHOWN_KEY, '1'); } catch (e) {}
    _ow = _owFreshState(opts);
    if (!currentUserInfo || currentUserInfo.role !== 'admin') _ow.step = 4;
    await _owRefreshStatus();
    _owRender();
  };
  window.onboardingOpenFromEmpty = function (sourcePage, intent) {
    return window.onboardingOpen({ sourcePage: sourcePage || null, intent: intent || null });
  };

  function _owSelectedPack() {
    for (var i = 0; i < _ow.packs.length; i++) {
      if (_ow.packs[i] && _ow.packs[i].file === _ow.packFile) return _ow.packs[i];
    }
    return null;
  }

  window._owSelectPack = function (file) {
    var selected = null;
    for (var i = 0; i < _ow.packs.length; i++) {
      if (_ow.packs[i] && _ow.packs[i].file === file) { selected = _ow.packs[i]; break; }
    }
    if (!selected) {
      _ow.packFile = null; _ow.packName = ''; _ow.processCode = ''; _ow.packImported = false;
      _owRender(); return;
    }
    var manifest = selected.manifest || {};
    _ow.packFile = selected.file;
    _ow.packName = manifest.pack_name || selected.file;
    // renamed import paths retain the effective code returned by the importer for this session.
    if (_ow.importedPackFile !== selected.file) _ow.processCode = manifest.process_code || '';
    _ow.packImported = !!selected.imported || _ow.importedPackFile === selected.file;
    _owRender();
  };

  window._owSelectProvider = function (id) {
    _ow.providerId = typeof id === 'string' ? id : '';
    _ow.llmTested = false;
    _ow.llmMessage = '';
    _owRender();
  };

  gwRegisterActions({
    'onboarding.selectPack': function (el) { window._owSelectPack(el && el.value); },
    'onboarding.selectProvider': function (el) { window._owSelectProvider(el && el.value); },
  });

  async function _owRefreshStatus() {
    if (!currentUserInfo || currentUserInfo.role !== 'admin') return;
    // 许可证：读不到状态（接口不存在/失败）时按「未导入」处理，由 _owLicenseRequired 决定能不能跳过
    try {
      var ls = (window.api && window.api.license) ? await window.api.license.getStatus() : null;
      _ow.licenseValid = !!(ls && ls.valid);
    } catch (e) { _ow.licenseValid = false; }
    _ow.licenseChecked = true;
    try {
      var pr = await window.api.pack.listBundled();
      if (pr && pr.ok && Array.isArray(pr.data)) {
        _ow.packListFailed = false;
        _ow.packs = pr.data.filter(function (pack) {
          return !!(pack && typeof pack.file === 'string' && pack.manifest &&
            typeof pack.manifest.process_code === 'string' && pack.manifest.process_code.trim());
        });
        var selected = _owSelectedPack();
        if (!selected && _ow.packFile) {
          _ow.packFile = null; _ow.packName = ''; _ow.processCode = ''; _ow.packImported = false;
        } else if (selected) {
          _ow.packName = selected.manifest.pack_name || selected.file;
          if (_ow.importedPackFile !== selected.file) _ow.processCode = selected.manifest.process_code || '';
          _ow.packImported = !!selected.imported || _ow.importedPackFile === selected.file;
        }
      } else {
        _ow.packListFailed = true;
        _ow.packs = [];
      }
    } catch (e) { _ow.packListFailed = true; _ow.packs = []; }
    try {
      var mr = (window.api && window.api.model && window.api.model.listProviders) ? await window.api.model.listProviders() : [];
      _ow.providers = Array.isArray(mr) ? mr : [];
      if (!_ow.providerId) {
        var pick = _ow.providers.filter(function (p) { return p && p.enabled && p.is_default; })[0]
          || _ow.providers.filter(function (p) { return p && p.enabled; })[0]
          || _ow.providers[0];
        _ow.providerId = pick ? pick.id : '';
      }
    } catch (e) { _ow.providers = []; }
    // 已完成的步骤自动跳过：许可证有效 → 工艺包；工艺包已载入 → 大模型
    if (_ow.step === 1 && _ow.licenseValid) _ow.step = 2;
    if (_ow.step === 2 && _ow.packImported) _ow.step = 3;
  }

  function _owStepperHtml() {
    var steps = [
      { key: 1, label: '导入许可证' },
      { key: 2, label: '选择工艺包' },
      { key: 3, label: '配置大模型' },
      { key: 4, label: '导入第一份数据' }
    ];
    return '<div class="flow-steps" style="margin-bottom:16px;flex-wrap:wrap">' + steps.map(function (s) {
      var state = s.key < _ow.step ? 'done' : (s.key === _ow.step ? 'active' : 'todo');
      return '<div class="flow-step flow-' + state + '">' +
        '<span class="flow-step-no">' + (state === 'done' ? '✓' : s.key) + '</span>' +
        '<span class="flow-step-label">' + escapeHtml(t(s.label)) + '</span>' +
        '</div>';
    }).join('<span class="flow-arrow">›</span>') + '</div>';
  }

  function _owLead(iconName, title, desc) {
    return '<div style="display:flex;align-items:flex-start;gap:12px;margin-bottom:14px">' +
      window.icon(iconName, { size: 26, color: 'var(--accent)' }) +
      '<div><div style="font-weight:600;margin-bottom:4px">' + escapeHtml(t(title)) + '</div>' +
      '<div style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale));line-height:1.6">' + escapeHtml(t(desc)) + '</div></div></div>';
  }

  // ── ① 许可证 ──
  function _owLicenseBody() {
    var required = _owLicenseRequired();
    if (_ow.licenseValid) {
      return _owLead('key', '许可证已就绪', '本机已有有效许可证，可以继续。') +
        '<div style="display:flex;align-items:center;gap:6px;color:var(--success)">' + window.icon('check', { size: 14 }) + escapeHtml(t('许可证有效')) + '</div>';
    }
    return _owLead('key', '导入许可证',
      required
        ? '许可证是使用本软件的前提：请粘贴或选择许可证文件，验证通过后才能继续。'
        : '请粘贴或选择许可证文件并验证导入；当前环境不强制，也可暂时跳过，稍后到「系统设置 → 许可证」导入。') +
      '<textarea id="owLicenseText" rows="6" class="gw-input" style="width:100%;box-sizing:border-box;font-family:var(--font-mono);font-size:calc(11px * var(--font-scale))" ' +
        'placeholder="' + escapeHtml(t('在此粘贴许可证内容…')) + '"></textarea>' +
      '<div style="margin-top:6px">' + gwButton({ label: '选择许可证文件', variant: 'outline', onclick: '_owPickLicenseFile()' }) + '</div>' +
      (_ow.licenseError ? '<div role="alert" style="margin-top:8px;color:var(--danger);font-size:calc(12px * var(--font-scale))">' + escapeHtml(_ow.licenseError) + '</div>' : '');
  }

  // ── ② 工艺包 ──
  function _owPackBody() {
    var done = _ow.packImported;
    var options = _ow.packs.map(function (pack) {
      var manifest = pack.manifest || {};
      var name = manifest.pack_name || pack.file;
      var code = manifest.process_code || '';
      var importedLabel = pack.imported ? ' · ' + t('已导入') : '';
      return '<option value="' + escapeHtml(pack.file) + '"' + (pack.file === _ow.packFile ? ' selected' : '') + '>' +
        escapeHtml(name + (code ? '（' + code + '）' : '') + importedLabel) + '</option>';
    }).join('');
    var selection = '<label for="owPackSelect" style="display:block;font-size:calc(12px * var(--font-scale));margin:10px 0 5px;color:var(--text-secondary)">' +
      escapeHtml(t('选择随包工艺包')) + '</label>' +
      '<select id="owPackSelect" class="gw-select" style="width:100%" ' + gwAction.on('change', 'onboarding.selectPack') + ' ' + (_ow.packs.length ? '' : 'disabled') + '>' +
      '<option value="">' + escapeHtml(t('请选择一套工艺包')) + '</option>' + options + '</select>';
    var emptyNotice = _ow.packListFailed
      ? '<div style="color:var(--warning,#d97706);font-size:calc(12px * var(--font-scale));margin-top:8px">' + escapeHtml(t('无法读取随包工艺包清单，请检查安装文件；也可跳过向导后在工艺图谱中心手动导入。')) + '</div>'
      : (_ow.packs.length === 0
        ? '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale));margin-top:8px">' + escapeHtml(t('当前安装包没有可选的预制工艺包。可跳过本向导，稍后在工艺图谱中心手动导入。')) + '</div>'
        : (!_ow.packFile ? '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale));margin-top:8px">' + escapeHtml(t('请先从清单中选择要载入的工艺包。')) + '</div>' : ''));
    var selectedStatus = done
      ? '<div style="display:flex;align-items:center;gap:6px;color:var(--success);margin-top:8px">' + window.icon('check', { size: 14 }) + escapeHtml(t('已载入所选工艺包：')) + escapeHtml(_ow.packName) + '</div>'
      : '';
    return _owLead('package', '载入所选标准工艺模板',
      '载入所选工艺包中的规范化拓扑与字段字典；它不是现场数据，载入后请由现场工艺工程师按真实产线调整。') +
      selection + emptyNotice + selectedStatus;
  }

  // ── ③ 大模型 ──
  function _owLlmBody() {
    var options = _ow.providers.map(function (p) {
      if (!p || !p.id) return '';
      var label = (p.name || p.id) + (p.model_name ? ' · ' + p.model_name : '') + (p.provider_type === 'local' ? ' · ' + t('本地') : '');
      return '<option value="' + escapeHtml(p.id) + '"' + (p.id === _ow.providerId ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
    }).join('');
    var current = null;
    for (var i = 0; i < _ow.providers.length; i++) { if (_ow.providers[i] && _ow.providers[i].id === _ow.providerId) current = _ow.providers[i]; }
    var needKey = !!(current && current.provider_type !== 'local');
    var keyHtml = needKey
      ? '<label for="owApiKey" style="display:block;font-size:calc(12px * var(--font-scale));margin:10px 0 5px;color:var(--text-secondary)">' + escapeHtml(t('接口密钥')) + '</label>' +
        '<input id="owApiKey" type="password" autocomplete="off" class="gw-input" style="width:100%;box-sizing:border-box" placeholder="' +
        escapeHtml(current && current.api_key_configured ? t('已配置；留空则沿用') : t('粘贴大模型接口密钥')) + '">'
      : '';
    return _owLead('cpu', '配置大模型',
      '选择要用来做分析的大模型并测试连接。也可以点「稍后配置」，之后在「系统设置 → 大模型」里配置；没有大模型时无法开始分析。') +
      '<label for="owProviderSelect" style="display:block;font-size:calc(12px * var(--font-scale));margin:10px 0 5px;color:var(--text-secondary)">' + escapeHtml(t('选择大模型')) + '</label>' +
      '<select id="owProviderSelect" class="gw-select" style="width:100%" ' + gwAction.on('change', 'onboarding.selectProvider') + ' ' + (_ow.providers.length ? '' : 'disabled') + '>' +
        (options || '<option value="">' + escapeHtml(t('暂无可选的大模型')) + '</option>') + '</select>' +
      keyHtml +
      (_ow.llmMessage ? '<div role="status" style="margin-top:8px;font-size:calc(12px * var(--font-scale));color:' + (_ow.llmTested ? 'var(--success)' : 'var(--warning,#d97706)') + '">' + escapeHtml(_ow.llmMessage) + '</div>' : '');
  }

  // ── ④ 第一份数据 ──
  function _owDataBody() {
    return _owLead('upload', '导入第一份数据',
      '从「数据接入」选一份 DCS/历史数据文件：系统自动识别表头，只在第一次问你确认对应关系，之后同格式文件不再询问；导入后一步就能用这份数据建任务并开始分析。') +
      '<div style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale));line-height:1.8">' +
      escapeHtml(t('也可以直接新建分析任务，手工录入工艺数据。')) + '</div>';
  }

  function _owOperatorBody() {
    return _owLead('rocket', '开始使用',
      '点击「开始使用」进入分析任务中心，页面顶部的流程条会带你走完一遍完整流程：导入或录入数据 → 建任务 → 开始分析 → 查看建议并决策 → 执行反馈。');
  }

  function _owRender() {
    var admin = !!(currentUserInfo && currentUserInfo.role === 'admin');
    var title = t('首次使用向导');
    var body, footer;
    var required = _owLicenseRequired();
    var mustImportLicense = admin && _ow.step === 1 && !_ow.licenseValid && required;
    if (!admin) {
      body = _owOperatorBody();
      footer = gwButton({ label: '开始使用', variant: 'primary', onclick: '_owFinish()' }) +
        gwButton({ label: '跳过', variant: 'outline', onclick: '_owSkip()' });
    } else if (_ow.step === 1) {
      body = _owStepperHtml() + _owLicenseBody();
      footer = gwButton({
        label: _ow.licenseValid ? '下一步' : '验证并导入', variant: 'primary',
        onclick: _ow.licenseValid ? '_owGoStep(2)' : '_owDoImportLicense()', disabled: _ow.licenseBusy
      }) + (_ow.licenseValid || required ? '' : gwButton({ label: '暂时跳过', variant: 'outline', onclick: '_owGoStep(2)' }));
    } else if (_ow.step === 2) {
      body = _owStepperHtml() + _owPackBody();
      footer = gwButton({
        label: _ow.packImported ? '下一步' : '一键装配所选工艺', variant: 'primary',
        onclick: _ow.packImported ? '_owGoStep(3)' : '_owDoImportPack()', disabled: !_ow.packImported && !_ow.packFile
      }) + gwButton({ label: '上一步', variant: 'outline', onclick: '_owGoStep(1)' }) +
        gwButton({ label: '跳过本向导', variant: 'outline', onclick: '_owSkip()' });
    } else if (_ow.step === 3) {
      body = _owStepperHtml() + _owLlmBody();
      footer = gwButton({
        label: _ow.llmTested ? '下一步' : '保存并测试连接', variant: 'primary',
        onclick: _ow.llmTested ? '_owGoStep(4)' : '_owDoSaveAndTestLlm()', disabled: _ow.llmBusy || (!_ow.llmTested && !_ow.providerId)
      }) + gwButton({ label: '稍后配置', variant: 'outline', onclick: '_owGoStep(4)' }) +
        gwButton({ label: '上一步', variant: 'outline', onclick: '_owGoStep(2)' });
    } else {
      body = _owStepperHtml() + _owDataBody();
      footer = gwButton({ label: '打开数据导入', variant: 'primary', onclick: '_owOpenImport()' }) +
        gwButton({ label: '稍后再说', variant: 'outline', onclick: '_owFinish()' }) +
        gwButton({ label: '上一步', variant: 'outline', onclick: '_owGoStep(3)' });
    }
    // 必需的许可证一步不允许点遮罩/Esc 关掉；其余步骤可以
    showModal(title, '<div style="min-width:360px;max-width:440px">' + body + '</div>', footer, false, { dismissible: !mustImportLicense });
  }

  window._owGoStep = function (n) {
    // 必需的许可证一步：没有有效许可证时，任何入口都不能越过它（按钮本就不提供，这里再守一道）
    if (n > 1 && _ow.step === 1 && !_ow.licenseValid && _owLicenseRequired()) { _owRender(); return; }
    _ow.step = n; _owRender();
  };

  // ── ① 导入许可证：粘贴内容 / 选择文件 → 既有 license.import（验证签名、机器绑定、有效期）──
  window._owPickLicenseFile = function () {
    var fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,.lic,.license';
    fileInput.style.display = 'none';
    document.body.appendChild(fileInput);
    fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) { document.body.removeChild(fileInput); return; }
      var reader = new FileReader();
      reader.onload = function (e) {
        var box = document.getElementById('owLicenseText');
        if (box) box.value = String(e.target.result || '');
        document.body.removeChild(fileInput);
      };
      reader.onerror = function () {
        document.body.removeChild(fileInput);
        showToast(t('读取许可证文件失败'), 'error');
      };
      reader.readAsText(file);
    });
    fileInput.click();
  };

  window._owDoImportLicense = async function () {
    var box = document.getElementById('owLicenseText');
    var text = box ? String(box.value || '').trim() : '';
    if (!text) {
      _ow.licenseError = t('请先粘贴或选择许可证内容');
      _owRender();
      return;
    }
    _ow.licenseBusy = true; _ow.licenseError = '';
    var res = null;
    try { res = await window.api.license.import(text); }
    catch (e) { res = { ok: false, error: gwApiErr(e, t('未知错误')) }; }
    _ow.licenseBusy = false;
    if (res && res.ok) {
      _ow.licenseValid = true;
      if (window._refreshLicenseStatus) window._refreshLicenseStatus();
      showToast(t('许可证导入成功'), 'success');
      _ow.step = 2;
      await _owRefreshStatus();
      _owRender();
      return;
    }
    _ow.licenseError = t('许可证验证失败：') + ((res && res.error) ? String(res.error) : t('未知错误'));
    _owRender();
  };

  // ── ② 载入工艺包 ──
  window._owDoImportPack = async function () {
    if (!_ow.packFile) { showToast(t('请先从清单中选择一套随包工艺'), 'error'); return; }
    var opts = { strategy: 'skip' };
    if (_ow.packImported) {
      var resolution = await chooseProcessConflictResolution(_ow.processCode, _ow.packName);
      if (!resolution) return; // 阻断/取消：停在当前步，不静默跳过
      opts.processConflict = resolution.action;
      if (resolution.renameTo) opts.renameTo = resolution.renameTo;
    }
    var res = await window.withCapability('pack.import', t('载入所选工艺包将写入图谱拓扑与字典，请输入密码确认'),
      function (tok) { return window.api.pack.importBundled(_ow.packFile, opts, tok); });
    if (res === null) return; // 用户取消二次验证：停在当前步
    if (!res || !res.ok) {
      if (res && res.errorCode === 'UNAUTHORIZED') { showToast(t('仅管理员可执行该步骤'), 'error'); return; }
      showToast(t('载入失败：') + gwApiErr(res, t('未知')), 'error');
      return;
    }
    if (typeof window.invalidateQuantityDict === 'function') window.invalidateQuantityDict();
    var importedManifest = res.data && res.data.manifest;
    if (importedManifest && typeof importedManifest.process_code === 'string') _ow.processCode = importedManifest.process_code;
    if (importedManifest && typeof importedManifest.pack_name === 'string') _ow.packName = importedManifest.pack_name;
    _ow.importedPackFile = _ow.packFile;
    _ow.packImported = true;
    showToast(t('所选工艺包已装配'), 'success');
    _ow.step = 3;
    await _owRefreshStatus();
    _owRender();
  };

  // ── ③ 保存并测试大模型连接（密钥只从输入框读取，用后清空，不进入状态）──
  window._owDoSaveAndTestLlm = async function () {
    if (!_ow.providerId || _ow.llmBusy) return;
    var keyBox = document.getElementById('owApiKey');
    var apiKey = keyBox ? String(keyBox.value || '') : '';
    var config = { id: _ow.providerId, enabled: true };
    if (apiKey) config.api_key = apiKey;   // 留空 → 服务端保留已存密钥
    if (keyBox) keyBox.value = '';
    apiKey = '';
    _ow.llmBusy = true; _ow.llmMessage = t('正在保存并测试连接…'); _ow.llmTested = false;
    _owRender();
    var ok = false;
    var message = '';
    try {
      var saved = await window.api.model.saveProvider(config);
      if (saved && saved.ok === false) throw Object.assign(new Error(saved.errorMsg || saved.error || ''), { envelope: saved });
      var test = await window.api.model.testConnection(_ow.providerId);
      ok = !!(test && test.success);
      message = ok ? t('连接成功，可以用它开始分析') : t('连接失败：') + ((test && test.message) ? String(test.message) : t('未知错误'));
    } catch (e) {
      message = t('保存或测试失败：') + gwApiErr(e && e.envelope ? e.envelope : e, t('未知错误'));
    }
    _ow.llmBusy = false; _ow.llmTested = ok; _ow.llmMessage = message;
    if (ok) await _owRefreshStatus();
    _owRender();
  };

  // ── ④ 打开数据接入的三步导入 ──
  window._owOpenImport = function () {
    closeModal();
    window._dgPipelineView = 'operator';
    switchPage('page-data-gateway');
  };

  window._owSkip = function () { closeModal(); };

  window._owFinish = function () {
    closeModal();
    var destination = _ow.sourcePage || 'page-task-center';
    switchPage(destination);
  };

})();
