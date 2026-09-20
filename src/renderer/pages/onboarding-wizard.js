// ─────────────────────────────────────────────────────────────────────────────
// onboarding-wizard.js — U1 首启向导（V5.1 P0，本波次最高杠杆）
//
// 管理员三步：①载入演示工艺包（pack.listBundled/importBundled）②安装并激活演示数据
// （demo:install + econ:activateBook）③交给 app.js 既有「全流程总向导条」接管针状焦
// 流程。操作员无 pack.import/demo.manage 权限，打开向导直接进入第③步引导。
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

  var _ow = { step: 1, packFile: null, packImported: false, bookId: null, bookActive: false, demoInstalled: false, detailCount: 0, sourcePage: null, intent: null };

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
      step: 1, packFile: null, packImported: false, bookId: null, bookActive: false,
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
    if (_owProductionMode()) return true;
    var econOn = (typeof window.moduleEnabled !== 'function') || window.moduleEnabled('economics');
    return _ow.demoInstalled && (!econOn || _ow.bookActive);
  }

  async function _owRefreshStatus() {
    if (!currentUserInfo || currentUserInfo.role !== 'admin') return;
    try {
      var pr = await window.api.pack.listBundled();
      if (pr && pr.ok) {
        var list = pr.data || [];
        var hit = null;
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].manifest && list[i].manifest.process_code === 'needle_coke') { hit = list[i]; break; }
        }
        if (hit) { _ow.packFile = hit.file; _ow.packImported = !!hit.imported; }
      }
    } catch (e) { /* 忽略：按钮态保持默认，用户仍可点击重试 */ }
    try {
      var dr = await window.api.demo.status();
      if (dr && dr.ok && dr.data) {
        _ow.demoInstalled = !!dr.data.installed;
        _ow.bookId = dr.data.book_id;
        _ow.bookActive = !!dr.data.book_active;
        _ow.detailCount = dr.data.installed_detail_count || 0;
      }
    } catch (e) { /* 忽略 */ }
    if (_ow.step === 1 && _ow.packImported) _ow.step = 2;
    if (_ow.step === 2 && _owStep2Ready()) _ow.step = 3;
  }

  function _owStepperHtml() {
    var steps = [
      { key: 1, label: '载入演示工艺包' },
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
    return _owLead('package',
      _owProductionMode() ? '载入一套标准工艺模板' : '针状焦演示工艺包',
      _owProductionMode()
        // J77：生产库里这一步写的是**工艺模板**（图谱拓扑 + 字段字典），不是现场测量数据。
        // 第一版文案把它叫「演示工艺包」，在正式生产机上会让人以为自己在装演示数据。
        ? '载入随软件预制的针状焦标准工艺拓扑与字段字典。它是规范化模板，不是现场数据——'
          + '载入后请由现场工艺工程师按真实产线逐项调整。'
        : '载入随软件预制的针状焦标准工艺拓扑与字段字典（虚构规范化模板），后续步骤将基于该工艺装配演示数据。') +
      (done
        ? '<div style="display:flex;align-items:center;gap:6px;color:var(--success)">' + window.icon('check', { size: 14 }) + escapeHtml(t('演示工艺包已装配')) + '</div>'
        : (!_ow.packFile ? '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('未找到内置演示工艺包，可跳过本向导后在工艺图谱中心手动导入')) + '</div>' : ''));
  }

  function _owStep2Body() {
    if (_owProductionMode()) {
      return _owLead('shield', '这台机器是正式生产使用，不安装演示数据',
        '演示业务数据（针状焦黄金批次任务、放大档案、SOP/知识库）只用于演示和培训，'
        + '装进生产库会和现场真实数据混在一起。所以这一步在正式生产模式下不执行。') +
        '<div style="color:var(--text-secondary);font-size:calc(12px * var(--font-scale));line-height:1.8">'
        + escapeHtml(t('接下来请从「数据接入」导入本厂的历史数据，再建第一个分析任务。'))
        + '<br>' + escapeHtml(t('确实需要先用演示数据走一遍流程的，请由管理员在系统设置里把运行模式切换到演示模式。'))
        + '</div>';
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
          : '演示工艺与数据已准备好。点击「开始使用」进入分析任务中心，页面顶部的流程条会带你走完一遍完整流程：建任务 → 录入数据 → 提交分析 → 查看建议 → 执行反馈。'));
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
        label: _ow.packImported ? '下一步' : '一键装配', variant: 'primary',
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
    if (!_ow.packFile) { showToast(t('未找到针状焦演示工艺包'), 'error'); return; }
    var opts = { strategy: 'skip' };
    if (_ow.packImported) {
      var resolution = await chooseProcessConflictResolution('needle_coke', t('针状焦演示工艺'));
      if (!resolution) return; // 阻断/取消：停在当前步，不静默跳过
      opts.processConflict = resolution.action;
      if (resolution.renameTo) opts.renameTo = resolution.renameTo;
    }
    var res = await window.withCapability('pack.import', t('载入演示工艺包将写入图谱拓扑与字典，请输入密码确认'),
      function (tok) { return window.api.pack.importBundled(_ow.packFile, opts, tok); });
    if (res === null) return; // 用户取消二次验证：停在当前步
    if (!res || !res.ok) {
      if (res && res.errorCode === 'UNAUTHORIZED') { showToast(t('仅管理员可执行该步骤'), 'error'); return; }
      showToast(t('载入失败：') + gwApiErr(res, t('未知')), 'error');
      return;
    }
    if (typeof window.invalidateQuantityDict === 'function') window.invalidateQuantityDict();
    showToast(t('演示工艺包已装配'), 'success');
    _ow.packImported = true;
    _ow.step = 2;
    await _owRefreshStatus();
    _owRender();
  };

  window._owDoInstallDemo = async function () {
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
