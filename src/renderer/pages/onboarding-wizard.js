// ─────────────────────────────────────────────────────────────────────
// onboarding-wizard.js — 首启向导（V5.1 U1；V6.8 S1-6 / R19 / R20；R27 去掉大模型一步，改为三步）
//
// 管理员四步：①激活软件（V6.9 U9：同页给出本机机器码 → 向授权人员申请本机许可证 → 选择许可证文件导入，粘贴为辅；
//   打包版正式模式下必需、不可跳过，等待签发期间可关闭软件、下次启动回到此页；开发/测试环境可跳过，避免 UI 冒烟被卡）
// ②从随包清单选择并载入工艺包（pack.listBundled/importBundled）③导入第一份数据（直接打开数据接入的三步导入）。
// 首次安装不需要设置大模型接口（R27）：到开始分析时再按需配置——「选择发送方式」里没有已启用模型时
// 直接给「前往模型配置」入口，也可以离线导出；驾驶舱开工清单保留「配置大模型」一项。
// 不再有演示数据这一步：客户只有正式模式，演示/培训走沙盘（沙盘内固定演示模式，见 S2-4）。
// 操作员无 pack.import 权限，只看「开始使用」。
//
// Token 时序（沿用 Opus 契约）：需要 Capability Token 的一步（pack.import）当场取 30s 一次性 token，
// 不预取、不跨步复用；withCapability 返回 null（用户取消二次验证）或 IPC !ok → 停在当前步，
// 不静默跳过、不回滚已完成步。许可证导入走既有接口的授权（admin）。
//
// 铁律：只消费既有 window.api.*；组件复用 gwButton；用户可输入的内容进 HTML 前一律 escapeHtml；
// i18n 用 t()，本文件顶层无 t 形参遮蔽，直接用全局 t()。
// ─────────────────────────────────────────────────────────────────────
(function () {
  'use strict';

  // v1 在弹窗打开时就写标记，无法区分中断与完成。
  var LS_COMPLETED_KEY = '__onboarding_completed_v2';

  function _owFreshState(opts) {
    opts = opts || {};
    return {
      step: 1, licenseValid: false, licenseChecked: false, licenseError: '', licenseBusy: false,
      fingerprint: '', fingerprintFailed: false,
      packs: [], packListFailed: false, packFile: null, packName: '', processCode: '',
      importedPackFile: null, packImported: false, tagListDone: false,
      sourcePage: typeof opts.sourcePage === 'string' ? opts.sourcePage : null,
      intent: typeof opts.intent === 'string' ? opts.intent : null
    };
  }
  var _ow = _owFreshState();

  /** 打包版正式模式：许可证是第一步、必需、不可跳过（R19/R20）。开发与测试环境不强制。 */
  function _owLicenseRequired() {
    return window._appPackaged === true && window._runtimeMode === 'PRODUCTION';
  }

  // ── 首启自动触发：admin + 库内无用户任务 + 本机尚未完成或跳过向导 ──
  // 例外（R20）：打包版正式模式下没有有效许可证时，始终打开激活向导——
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
        if (!(ls && ls.valid)) { await window.onboardingOpen(); return; }
      }
      var seen = false;
      try { seen = localStorage.getItem(LS_COMPLETED_KEY) === '1'; } catch (e) { /* 隐私模式等：下次仍可引导 */ }
      if (seen) return;
      var tasksRes = await window.api.task.list({ limit: 1, offset: 0 });
      var tasks = (tasksRes && tasksRes.tasks) ? tasksRes.tasks : (Array.isArray(tasksRes) ? tasksRes : []);
      if (tasks.length > 0) return;
      await window.onboardingOpen();
    } catch (e) { /* 向导只是引导，探测失败静默跳过，不阻断登录 */ }
  };

  // ── 手动重新打开（设置页重开入口 / 空状态引导按钮 / 驾驶舱开工清单 均调此函数）──
  window.onboardingOpen = async function (opts) {
    opts = opts && typeof opts === 'object' ? opts : {};
    _ow = _owFreshState(opts);
    var state = _ow;
    if (!currentUserInfo || currentUserInfo.role !== 'admin') _ow.step = 3;
    await _owRefreshStatus();
    if (_ow === state) _owRender();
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

  window._owSelectPack = async function (file) {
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
    await _owRefreshTagList(_ow);
  };

  gwRegisterActions({
    'onboarding.selectPack': function (el) { window._owSelectPack(el && el.value); },
    'onboarding.openDraftFromTagList': function () { window._owOpenTagListDraft(); },
  });

  async function _owRefreshStatus() {
    if (!currentUserInfo || currentUserInfo.role !== 'admin') return;
    var state = _ow;
    // 许可证：读不到状态（接口不存在/失败）时按「未导入」处理，由 _owLicenseRequired 决定能不能跳过
    try {
      var ls = (window.api && window.api.license) ? await window.api.license.getStatus() : null;
      state.licenseValid = !!(ls && ls.valid);
    } catch (e) { state.licenseValid = false; }
    if (_ow !== state) return;
    _ow.licenseChecked = true;
    // 未激活：激活页要先给出本机机器码，用户凭它向授权人员申请本机许可证（V6.9 U9）
    if (!_ow.licenseValid && !_ow.fingerprint) {
      try {
        var fp = (window.api && window.api.license && window.api.license.getMachineFingerprint)
          ? await window.api.license.getMachineFingerprint() : null;
        if (_ow !== state) return;
        var fpText = typeof fp === 'string' ? fp : (fp && typeof fp.fingerprint === 'string' ? fp.fingerprint : '');
        _ow.fingerprint = (fpText && fpText !== 'unknown') ? fpText : '';
      } catch (e) { _ow.fingerprint = ''; }
      _ow.fingerprintFailed = !_ow.fingerprint;
    }
    try {
      var pr = await window.api.pack.listBundled();
      if (_ow !== state) return;
      if (pr && pr.ok && Array.isArray(pr.data)) {
        _ow.packListFailed = false;
        _ow.packs = pr.data.filter(function (pack) {
          return !!(pack && typeof pack.file === 'string' && pack.manifest &&
            typeof pack.manifest.process_code === 'string' && pack.manifest.process_code.trim());
        });
        var selected = _owSelectedPack();
        if (!selected && !_ow.packFile) {
          selected = _ow.packs.filter(function(pack) { return pack.imported; })
            .sort(function(a, b) { return (b.imported_order || 0) - (a.imported_order || 0); })[0] || null;
          if (selected) _ow.packFile = selected.file;
        }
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
    } catch (e) { state.packListFailed = true; state.packs = []; }
    if (_ow !== state) return;
    await _owRefreshTagList(state);
    if (_ow !== state) return;
    // 根据数据库里的实际进度继续上一次未完成的步骤。
    if (_ow.step === 1 && _ow.licenseValid) _ow.step = 2;
    if (_ow.step === 2 && _ow.packImported) _ow.step = 3;
    if (_ow.step === 3 && _ow.tagListDone) _ow.step = 4;
  }

  async function _owRefreshTagList(state) {
    var code = state.processCode;
    state.tagListDone = false;
    if (!code || !state.packImported || !window.api.sourceProfile) return;
    try {
      var result = await window.api.sourceProfile.list({
        process_code: code,
        status: 'approved',
        source_system_code: 'PLANT_TAG_LIST',
      });
      if (_ow !== state || state.processCode !== code) return;
      state.tagListDone = !!(result && result.ok && Array.isArray(result.data) &&
        result.data.some(function (profile) { return profile.current_mapping_revision > 0; }));
      if (state.step === 3 && state.tagListDone) _owRender();
    } catch (e) { /* 档案读取失败时保留导入入口 */ }
  }

  function _owStepperHtml() {
    var steps = [
      { key: 1, label: '激活软件' },
      { key: 2, label: '选择工艺包' },
      { key: 3, label: '导入位号表' },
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

  // ── ① 激活软件（V6.9 U9：机器码 → 向授权人员申请 → 导入本机许可证）──
  function _owActStep(no, title, inner) {
    return '<div style="display:flex;gap:10px;margin-top:12px">' +
      '<span class="flow-step-no" style="flex-shrink:0">' + no + '</span>' +
      '<div style="flex:1;min-width:0"><div style="font-weight:600;margin-bottom:6px">' + escapeHtml(t(title)) + '</div>' + inner + '</div></div>';
  }

  function _owLicenseBody() {
    var required = _owLicenseRequired();
    var small = 'color:var(--text-secondary);font-size:calc(12px * var(--font-scale));line-height:1.6';
    if (_ow.licenseValid) {
      return _owLead('key', '软件已激活', '本机已有有效许可证，可以继续。') +
        '<div style="display:flex;align-items:center;gap:6px;color:var(--success)">' + window.icon('check', { size: 14 }) + escapeHtml(t('许可证有效')) + '</div>';
    }
    var codeBlock = _ow.fingerprint
      ? '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
          '<code id="owMachineCode" style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale));background:var(--bg-tertiary);padding:5px 10px;border-radius:6px;user-select:all;flex:1;min-width:0;word-break:break-all">' +
          escapeHtml(_ow.fingerprint) + '</code>' +
          gwButton({ label: '复制机器码', variant: 'outline', onclick: '_owCopyMachineCode()' }) + '</div>'
      : '<div role="alert" style="color:var(--warning);font-size:calc(12px * var(--font-scale));line-height:1.6">' +
          escapeHtml(t('暂时读不到本机机器码。请关闭软件后重新打开再试；仍读不到时，请把这一情况告诉授权人员。')) + '</div>';
    return _owLead('key', '激活软件',
      required
        ? '本软件需要激活后才能使用。许可证与这台电脑绑定：请先把本机机器码交给授权人员，拿到本机许可证后在这里导入。'
        : '本软件按电脑授权：把本机机器码交给授权人员，拿到本机许可证后在这里导入。当前环境不强制，也可暂时跳过，稍后到「系统设置 → 许可证」激活。') +
      _owActStep(1, '复制本机机器码', codeBlock) +
      _owActStep(2, '向授权人员申请本机许可证',
        '<div style="' + small + '">' + escapeHtml(t('把机器码发给为你开通软件的授权人员，他们会签发一份只适用于这台电脑的许可证文件。等待期间可以直接关闭软件，下次打开会回到这一页继续。')) + '</div>') +
      _owActStep(3, '导入收到的许可证文件',
        '<div>' + gwButton({ label: '选择许可证文件并激活', variant: 'primary', onclick: '_owPickLicenseFile()', disabled: _ow.licenseBusy }) + '</div>' +
        '<div style="' + small + ';margin:10px 0 4px">' + escapeHtml(t('收到的是一段文字而不是文件时，粘贴到下面再验证：')) + '</div>' +
        '<textarea id="owLicenseText" rows="3" class="gw-input" style="width:100%;box-sizing:border-box;font-family:var(--font-mono);font-size:calc(11px * var(--font-scale))" ' +
          'placeholder="' + escapeHtml(t('在此粘贴许可证内容…')) + '"></textarea>' +
        '<div style="margin-top:6px">' + gwButton({ label: '验证并导入', variant: 'outline', onclick: '_owDoImportLicense()', disabled: _ow.licenseBusy }) + '</div>') +
      (_ow.licenseError ? '<div role="alert" style="margin-top:10px;color:var(--danger);font-size:calc(12px * var(--font-scale))">' + escapeHtml(_ow.licenseError) + '</div>' : '');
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
      selection + emptyNotice + selectedStatus +
      '<div style="margin-top:12px;padding:10px 12px;border:1px dashed var(--border);border-radius:8px;background:var(--bg-secondary);font-size:calc(12px * var(--font-scale));line-height:1.6">' +
        '<div style="font-weight:600;margin-bottom:4px">' + escapeHtml(t('没有匹配的预制工艺包？')) + '</div>' +
        '<div style="color:var(--text-secondary);margin-bottom:8px">' +
          escapeHtml(t('可以直接从工厂 DCS 点表建立字典草稿（默认标记「本机草稿 · 待分类」，不自动生成有向边，外发前再经二次验密分级）。')) +
        '</div>' +
        '<button type="button" class="gw-btn" ' + gwAction('onboarding.openDraftFromTagList') + '>' +
          escapeHtml(t('从点表建立字典草稿')) +
        '</button>' +
      '</div>';
  }

  // ── ③ 工厂位号表（V6.9 I2 / R30 + OPT-13 从点表建立字典草稿，可跳过）──
  function _owTagListBody() {
    var done = _ow.tagListDone;
    return _owLead('list', '导入工厂位号表',
      '位号表就是工厂的 DCS 点表或仪表索引（有「位号」「描述」「单位」三列最好）。导入一次后，报表里的位号会自动对应到参数和单位，第一份数据就不用逐列去选了。若目标工艺尚无字段字典，可直接从点表预览并建立字典草稿（默认本机草稿 · 待分类，绝不自动生成有向边）。') +
      (done ? '<div style="display:flex;align-items:center;gap:6px;color:var(--success)">' + window.icon('check', { size: 14 }) + escapeHtml(t('位号表已导入')) + '</div>' : '');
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
      // 未激活时的导入动作都在正文第 ③ 步里（选文件为主、粘贴为辅）；页脚只放「下一步」或非强制环境的「暂时跳过」
      footer = (_ow.licenseValid ? gwButton({ label: '下一步', variant: 'primary', onclick: '_owGoStep(2)' }) : '') +
        (_ow.licenseValid || required ? '' : gwButton({ label: '暂时跳过', variant: 'outline', onclick: '_owGoStep(2)' }));
    } else if (_ow.step === 2) {
      body = _owStepperHtml() + _owPackBody();
      footer = gwButton({
        label: _ow.packImported ? '下一步' : '一键装配所选工艺', variant: 'primary',
        onclick: _ow.packImported ? '_owGoStep(3)' : '_owDoImportPack()', disabled: !_ow.packImported && !_ow.packFile
      }) + gwButton({ label: '上一步', variant: 'outline', onclick: '_owGoStep(1)' }) +
        gwButton({ label: '跳过本向导', variant: 'outline', onclick: '_owSkip()' });
    } else if (_ow.step === 3) {
      body = _owStepperHtml() + _owTagListBody();
      footer = gwButton({ label: _ow.tagListDone ? '下一步' : '导入位号表', variant: 'primary',
        onclick: _ow.tagListDone ? '_owGoStep(4)' : '_owOpenTagList()' }) +
        (_ow.tagListDone ? '' : '<button type="button" class="gw-btn" ' + gwAction('onboarding.openDraftFromTagList') + '>' + escapeHtml(t('从点表建立字典草稿')) + '</button>') +
        (_ow.tagListDone ? '' : gwButton({ label: '没有点表，先跳过', variant: 'outline', onclick: '_owGoStep(4)' })) +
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

  // ── ① 激活软件：复制机器码；选择文件即验证导入 / 粘贴内容 → 既有 license.import（验证签名、机器绑定、有效期）──
  window._owCopyMachineCode = function () {
    var code = _ow.fingerprint;
    if (!code) return;
    var done = function () { showToast(t('机器码已复制，请发给授权人员'), 'success'); };
    var fail = function () { showToast(t('复制失败，请手动选中机器码复制'), 'error'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(done, fail);
      else fail();
    } catch (e) { fail(); }
  };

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
        document.body.removeChild(fileInput);
        _owImportLicenseText(String(e.target.result || '').trim(), t('所选文件是空的，请确认收到的许可证文件'));
      };
      reader.onerror = function () {
        document.body.removeChild(fileInput);
        showToast(t('读取许可证文件失败'), 'error');
      };
      reader.readAsText(file);
    });
    fileInput.click();
  };

  window._owDoImportLicense = function () {
    var box = document.getElementById('owLicenseText');
    var text = box ? String(box.value || '').trim() : '';
    return _owImportLicenseText(text, t('请先粘贴许可证内容，或点「选择许可证文件并激活」'));
  };

  async function _owImportLicenseText(text, emptyMessage) {
    if (_ow.licenseBusy) return;
    if (!text) {
      _ow.licenseError = emptyMessage;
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
    var reason = (res && res.error) ? String(res.error) : t('未知错误');
    // 机器绑定不符是新机器最常见的失败：直接告诉用户下一步，而不是只给技术原因
    if (/机器指纹不匹配/.test(reason)) reason += t('。这份许可证是为另一台电脑签发的，请把本页的机器码发给授权人员重新签发。');
    _ow.licenseError = t('许可证验证失败：') + reason;
    _owRender();
  }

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
    if (res.data && res.data.blocked) { showToast(t('已取消导入'), 'info'); return; }
    if (typeof window.invalidateAllFieldCaches === 'function') window.invalidateAllFieldCaches();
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

  // ── ③ 打开位号表导入；目标工艺无字典时可在弹窗内转入「从点表建立字典草稿」 ──
  window._owOpenTagList = function () {
    if (!window.GwTagListImport) { showToast(t('位号表导入不可用'), 'error'); return; }
    window.GwTagListImport.open({
      processCode: _ow.processCode,
      processName: _ow.packName,
      allowDraftBootstrap: true,
      onDone: function (res) {
        if (res && res.process_code) _ow.processCode = res.process_code;
        if (res && res.process_name) _ow.packName = res.process_name;
        _ow.packImported = true;
        _ow.tagListDone = true;
        _ow.step = 4;
        _owRender();
      },
      onCancel: function () { _owRender(); },
    });
  };

  // ── OPT-13：直接打开「从点表建立字典草稿」分支（空工艺或自建工艺均可用）──
  window._owOpenTagListDraft = function () {
    if (!window.GwTagListImport) { showToast(t('位号表导入不可用'), 'error'); return; }
    window.GwTagListImport.open({
      processCode: _ow.processCode,
      processName: _ow.packName,
      initialMode: 'draft',
      allowDraftBootstrap: true,
      onDone: function (res) {
        if (res && res.process_code) _ow.processCode = res.process_code;
        if (res && res.process_name) _ow.packName = res.process_name;
        _ow.packImported = true;
        _ow.tagListDone = true;
        _ow.step = 4;
        _owRender();
      },
      onCancel: function () { _owRender(); },
    });
  };

  // ── ④ 打开数据接入的三步导入 ──
  window._owOpenImport = function () {
    _owMarkCompleted();
    closeModal();
    window._dgOnboardingImport = { processCode: _ow.processCode };
    switchPage('page-data-gateway');
  };

  function _owMarkCompleted() {
    if (!currentUserInfo || currentUserInfo.role !== 'admin') return;
    try { localStorage.setItem(LS_COMPLETED_KEY, '1'); } catch (e) { /* 隐私模式等 */ }
  }

  window._owSkip = function () { _owMarkCompleted(); closeModal(); };

  window._owFinish = function () {
    _owMarkCompleted();
    closeModal();
    var destination = _ow.sourcePage || 'page-task-center';
    switchPage(destination);
  };

})();
