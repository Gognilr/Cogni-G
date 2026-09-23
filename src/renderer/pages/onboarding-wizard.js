// ─────────────────────────────────────────────────────────────────────────────
// onboarding-wizard.js — U1 首启向导（V5.1 P0，本波次最高杠杆）
//
// 管理员三步：①从随包清单选择并载入工艺模板（pack.listBundled/importBundled）
// ②仅当所选工艺有对应演示数据时安装演示数据（demo:install + econ:activateBook）
// ③交给 app.js 既有「全流程总向导条」继续引导。操作员无 pack.import/demo.manage 权限。
//
// Token 时序（Opus 契约，list.md「U1 · 首启向导双 token 时序」）：三步各自当场取
// 30s 一次性 token，不预取、不跨步复用；econ.activateBook 是 8h 会话级 token，取自
// demo:status 返回的 book_id。任一步 withCapability 返回 null（用户取消二次验证）
// 或 IPC !ok → 停在当前步，不静默跳过、不回滚已完成步。
//
// 铁律：只消费既有 window.api.*；组件复用 gwButton；escapeHtml 已由被引用的开发者
// 常量字符串规避（无用户数据拼接）；i18n 用 t()，本文件顶层无 t 形参遮蔽，直接用全局 t()。
// ─────────────────────────────────────────────────────────────────────────────
(function () {
  'use strict';

  var LS_SHOWN_KEY = '__onboarding_shown_v1';

  var _ow = {
    step: 1, packs: [], packListFailed: false, packFile: null, packName: '', processCode: '',
    importedPackFile: null, packImported: false, demoStatus: null, demoInstallSupported: false,
    bookId: null, bookActive: false, demoInstalled: false, detailCount: 0, sourcePage: null, intent: null
  };

  // ── 首启自动触发：admin + 库内无用户任务 + 本机从未展示过一次 ──
  window.onboardingMaybeAutoShow = async function () {
    try {
      if (!currentUserInfo || currentUserInfo.role !== 'admin') return;
      var seen = false;
      try { seen = localStorage.getItem(LS_SHOWN_KEY) === '1'; } catch (e) { /* 隐私模式等：视为未见过 */ }
      if (seen) return;
      var tasksRes = await window.api.task.list({ limit: 1, offset: 0 });
      var tasks = (tasksRes && tasksRes.tasks) ? tasksRes.tasks : (Array.isArray(tasksRes) ? tasksRes : []);
      if (tasks.length > 0) { try { localStorage.setItem(LS_SHOWN_KEY, '1'); } catch (e) {} return; }
      window.onboardingOpen();
    } catch (e) { /* 向导只是引导，探测失败静默跳过，不阻断登录 */ }
  };

  // ── 手动重新打开（设置页 U2 重开入口 / U3 空状态引导按钮 均调此函数）──
  window.onboardingOpen = async function (opts) {
    opts = opts && typeof opts === 'object' ? opts : {};
    try { localStorage.setItem(LS_SHOWN_KEY, '1'); } catch (e) {}
    _ow = {
      step: 1, packs: [], packListFailed: false, packFile: null, packName: '', processCode: '',
      importedPackFile: null, packImported: false, demoStatus: null, demoInstallSupported: false,
      bookId: null, bookActive: false,
      demoInstalled: false, detailCount: 0,
      sourcePage: typeof opts.sourcePage === 'string' ? opts.sourcePage : null,
      intent: typeof opts.intent === 'string' ? opts.intent : null,
    };
    if (!currentUserInfo || currentUserInfo.role !== 'admin') _ow.step = 3;
    await _owRefreshStatus();
    _owRender();
  };
  window.onboardingOpenFromEmpty = function (sourcePage, intent) {
    return window.onboardingOpen({ sourcePage: sourcePage || null, intent: intent || null });
  };

  // E2/T2-2：经济模块已下线（默认关）时价格账套本就不会生成/激活，
  // 「账套已激活」不应作为第②步的完成判据，否则向导会卡在「请重试」死循环。
  /**
   * V6.7 J77：当前是否正式生产模式。
   *
   * 实测缘由：PRODUCTION 下演示数据在服务层是**硬拒**的（A-01 禁令①），
   * 而向导第二步仍然把「安装演示数据」作为主按钮推给用户。按永久规则
   * 「发现『要使用者手动绕过』时，默认答案是让软件自己兜住」——
   * 正确做法是**根本不把人引向一个必定被拒的动作**，而不是让他点了再看提示。
   */
  function _owProductionMode() {
    return window._runtimeMode === 'PRODUCTION';
  }

  function _owStep2Ready() {
    // 生产模式下演示数据不会安装、也不该安装：这一步没有"未就绪"可言，直接视为已交代清楚。
    if (_owProductionMode() || !_ow.demoInstallSupported) return true;
    var econOn = (typeof window.moduleEnabled !== 'function') || window.moduleEnabled('economics');
    return _ow.demoInstalled && (!econOn || _ow.bookActive);
  }

  function _owSyncDemoScope() {
    var supportedProcessCode = _ow.demoStatus && _ow.demoStatus.supported_process_code;
    _ow.demoInstallSupported = !!_ow.processCode && !!supportedProcessCode && _ow.processCode === supportedProcessCode;
    _ow.demoInstalled = _ow.demoInstallSupported && !!(_ow.demoStatus && _ow.demoStatus.installed);
    _ow.bookId = _ow.demoInstallSupported ? (_ow.demoStatus.book_id || null) : null;
    _ow.bookActive = _ow.demoInstallSupported && !!_ow.demoStatus.book_active;
    _ow.detailCount = _ow.demoInstallSupported ? (_ow.demoStatus.installed_detail_count || 0) : 0;
  }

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
      _owSyncDemoScope(); _owRender(); return;
    }
    var manifest = selected.manifest || {};
    _ow.packFile = selected.file;
    _ow.packName = manifest.pack_name || selected.file;
    // renamed import paths retain the effective code returned by the importer for this session.
    if (_ow.importedPackFile !== selected.file) _ow.processCode = manifest.process_code || '';
    _ow.packImported = !!selected.imported || _ow.importedPackFile === selected.file;
    _owSyncDemoScope();
    if (_ow.step === 1 && _ow.packImported) _ow.step = 2;
    _owRender();
  };

  gwRegisterActions({
    'onboarding.selectPack': function (el) { window._owSelectPack(el && el.value); },
  });

  async function _owRefreshStatus() {
    if (!currentUserInfo || currentUserInfo.role !== 'admin') return;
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
      var dr = await window.api.demo.status();
      _ow.demoStatus = dr && dr.ok && dr.data ? dr.data : null;
    } catch (e) { /* 忽略 */ }
    _owSyncDemoScope();
    if (_ow.step === 1 && _ow.packImported) _ow.step = 2;
    if (_ow.step === 2 && _owStep2Ready()) _ow.step = 3;
  }

  function _owStepperHtml() {
    var steps = [
      { key: 1, label: '选择工艺模板' },
      { key: 2, label: '安装演示数据' },
      { key: 3, label: '开始使用' }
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

  function _owStep1Body() {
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
    return _owLead('package',
      _owProductionMode() ? '载入所选标准工艺模板' : '选择并载入随包工艺',
      _owProductionMode()
        ? '载入所选工艺包中的规范化拓扑与字段字典；它不是现场数据，载入后请由现场工艺工程师按真实产线调整。'
        : '从随软件预制的工艺包中选择一套模板。演示数据只会在该工艺包有对应支持时提供。') +
      selection + emptyNotice + selectedStatus;
  }

  function _owStep2Body() {
    if (_owProductionMode()) {
      return _owLead('shield', '这台机器是正式生产使用，不安装演示数据',
        '演示业务数据（任务、工艺档案、SOP/知识库等）只用于演示和培训，'
        + '装进生产库会和现场真实数据混在一起。所以这一步在正式生产模式下不执行。') +
        '<div style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale));line-height:1.8">'
        + escapeHtml(t('接下来请从「数据接入」导入本厂的历史数据，再建第一个分析任务。'))
        + '<br>' + escapeHtml(t('确实需要先用演示数据走一遍流程的，请由管理员在系统设置里把运行模式切换到演示模式。'))
        + '</div>';
    }
    if (!_ow.demoInstallSupported) {
      return _owLead('info', '当前工艺包没有配套演示数据',
        '已载入所选工艺模板。为避免混入其他工艺的演示业务数据，本向导不会执行演示数据安装。') +
        '<div style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale));line-height:1.8">' +
        escapeHtml(t('接下来可通过「数据接入」导入本厂历史数据，或创建第一个分析任务。')) + '</div>';
    }
    var ready = _owStep2Ready();
    // E2/T2-2：经济模块已下线（默认关）时引导文案不提经济中心（账套本就不会生成/激活）
    var econOn = (typeof window.moduleEnabled !== 'function') || window.moduleEnabled('economics');
    return _owLead('zap', '安装并激活演示数据',
      econOn
        ? '生成针状焦黄金批次任务、放大档案、SOP/知识库等演示业务数据，并激活配套的虚构价格账套（否则经济中心毛利全为 0）。'
        : '生成针状焦黄金批次任务、放大档案、SOP/知识库等演示业务数据。') +
      (ready
        ? '<div style="display:flex;align-items:center;gap:6px;color:var(--success)">' + window.icon('check', { size: 14 }) + escapeHtml(t('演示数据已安装并激活，共 ')) + fmtInt(_ow.detailCount) + '</div>'
        : (_ow.demoInstalled ? '<div style="color:var(--warning,#d97706);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('演示数据已安装，账套尚未激活，请重试本步骤')) + '</div>' : ''));
  }

  function _owStep3Body(forOperator) {
    return _owLead('rocket', forOperator ? '开始使用' : '一切就绪',
      forOperator
        ? '演示数据由管理员统一配置。点击「开始使用」进入分析任务中心，页面顶部的流程条会带你走完一遍完整流程：建任务 → 录入数据 → 提交分析 → 查看建议 → 执行反馈。'
        : (_owProductionMode()
          // J77 实测：生产库里演示数据一条都没有（也装不了），这句话是假的。
          ? '工艺模板已就位。点击「开始使用」进入分析任务中心，页面顶部的流程条会带你走完一遍完整流程：建任务 → 录入数据 → 提交分析 → 查看建议 → 执行反馈。'
          : (_ow.demoInstallSupported && _ow.demoInstalled
            ? '演示工艺与数据已准备好。点击「开始使用」进入分析任务中心，页面顶部的流程条会带你走完一遍完整流程：建任务 → 录入数据 → 提交分析 → 查看建议 → 执行反馈。'
            : '所选工艺模板已就位。该工艺暂无配套演示数据，可从数据接入导入本厂数据或直接新建分析任务。')));
  }

  function _owRender() {
    var admin = !!(currentUserInfo && currentUserInfo.role === 'admin');
    var title = t('首次使用向导');
    var body, footer;
    if (!admin) {
      body = _owStep3Body(true);
      footer = gwButton({ label: '开始使用', variant: 'primary', onclick: '_owFinish()' }) +
        gwButton({ label: '跳过', variant: 'outline', onclick: '_owSkip()' });
    } else if (_ow.step === 1) {
      body = _owStepperHtml() + _owStep1Body();
      footer = gwButton({
        label: _ow.packImported ? '下一步' : '一键装配所选工艺', variant: 'primary',
        onclick: _ow.packImported ? '_owGoStep(2)' : '_owDoImportPack()', disabled: !_ow.packImported && !_ow.packFile
      }) + gwButton({ label: '跳过本向导', variant: 'outline', onclick: '_owSkip()' });
    } else if (_ow.step === 2) {
      var ready = _owStep2Ready();
      body = _owStepperHtml() + _owStep2Body();
      footer = gwButton({ label: '上一步', variant: 'outline', onclick: '_owGoStep(1)' }) +
        // 生产模式下 ready 恒真（见 _owStep2Ready），因此这里给出的始终是「下一步」，
        // 不存在一个点下去必被服务层拒绝的按钮。
        gwButton({ label: ready ? '下一步' : '安装演示数据', variant: 'primary', onclick: ready ? '_owGoStep(3)' : '_owDoInstallDemo()' }) +
        gwButton({ label: '跳过本向导', variant: 'outline', onclick: '_owSkip()' });
    } else {
      body = _owStepperHtml() + _owStep3Body(false);
      footer = gwButton({ label: '开始使用', variant: 'primary', onclick: '_owFinish()' });
    }
    showModal(title, '<div style="min-width:360px;max-width:440px">' + body + '</div>', footer, false);
  }

  window._owGoStep = function (n) { _ow.step = n; _owRender(); };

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
    _owSyncDemoScope();
    showToast(t('所选工艺包已装配'), 'success');
    _ow.step = 2;
    await _owRefreshStatus();
    _owRender();
  };

  window._owDoInstallDemo = async function () {
    if (!_ow.demoInstallSupported) {
      showToast(t('当前所选工艺没有配套演示数据'), 'info');
      _ow.step = 3; _owRender(); return;
    }
    var res = await window.withCapability('demo.manage', t('安装演示数据将写入演示任务/放大/SOP 等业务行，请输入密码确认'),
      function (tok) { return window.api.demo.install(tok); });
    if (res === null) return; // 用户取消：停在当前步
    if (!res || !res.ok) {
      if (res && res.errorCode === 'UNAUTHORIZED') { showToast(t('仅管理员可执行该步骤'), 'error'); return; }
      showToast(t('安装失败：') + gwApiErr(res, t('未知')), 'error');
      return;
    }
    var bookId = null;
    try {
      var st = await window.api.demo.status();
      if (st && st.ok && st.data) bookId = st.data.book_id;
    } catch (e) { /* 状态查询失败不阻断，激活步跳过 */ }
    // E2/T2-5：演示账套由建库时的内置种子无条件创建（不受总开关影响），book_id 恒非空；
    // 但激活它要走 econ:activateBook，经济模块关闭时该通道未注册、window.api.econ 为
    // undefined，此处必须先判 moduleEnabled 再调用，否则直接抛错（且不在 try/catch 内）。
    var econOnForActivation = (typeof window.moduleEnabled !== 'function') || window.moduleEnabled('economics');
    if (bookId != null && econOnForActivation) {
      var actRes = await window.withCapability('econ.edit', t('激活演示价格账套用于经济中心核算演示，请输入密码确认'),
        function (tok) { return window.api.econ.activateBook(bookId, tok); });
      if (actRes === null) {
        showToast(t('演示数据已安装，账套激活已取消，可重新点击本步骤完成激活'), 'info');
        await _owRefreshStatus(); _owRender(); return;
      }
      if (!actRes.ok) {
        showToast(t('账套激活失败：') + gwApiErr(actRes, t('未知错误')), 'error');
        await _owRefreshStatus(); _owRender(); return;
      }
    }
    showToast(t('演示数据安装完成'), 'success');
    await _owRefreshStatus();
    _owRender();
  };

  window._owSkip = function () { closeModal(); };

  window._owFinish = function () {
    closeModal();
    var destination = _ow.sourcePage || 'page-task-center';
    switchPage(destination);
    // 业务页空态发起的安装完成后，导航本身会触发一次渲染；再延迟刷新可覆盖
    // 同页未发生 page change 的场景，保证新账套/绑定立即可见。
    if (destination === 'page-economics-center' && typeof renderEconomicsCenter === 'function') {
      setTimeout(function () { renderEconomicsCenter(); }, 80);
    }
  };

})();
