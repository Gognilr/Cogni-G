// ── 全局 ML 引擎打包胶囊（后台打包，跨页面可见，不阻塞操作）────────────────────────
// 打包（PyInstaller 把 ML 服务编译成独立 exe）耗时 5-10 分钟。旧实现用阻塞模态框把用户
// 钉在原页。本控制器把打包「转后台」：右下角浮动胶囊显示阶段进度，用户可继续操作、可点
// 胶囊回看实时日志；打包完成后弹「立即重启应用」确认，确认即优雅重启（app:relaunch）。
//
// 设计要点：
// - 单例：打包进行中再次触发只展开日志，不重复发起。
// - 跨页存活：本文件是全局脚本（非 page 模块），SPA 路由切页不销毁其闭包，故能持有
//   buildExe() 的 Promise 直到完成。
// - 进度是「启发式阶段映射 + 缓动 creep」：PyInstaller 无真实百分比，故按 build_ml.bat
//   的 [Deps]/[Clean]/[Pack] 与 PyInstaller 的 Analyzing/Building 关键字推进到阶段上限，
//   并在长打包阶段用缓动让进度条持续微动（永不超过当前阶段上限、永不回退）。
// - 颜色/字号一律走 CSS 变量（与 #mlTrainChip 同范式），暗/亮主题自适应。
(function () {
  'use strict';

  // 阶段映射表：命中正则 → 进度上限 cap + 阶段中文标签（用 window.t 防 t 遮蔽）
  function STAGES() {
    return [
      { re: /Installing requirements/i,        cap: 18, label: window.t('安装依赖') },
      { re: /Installing PyInstaller/i,         cap: 28, label: window.t('安装打包器') },
      { re: /\[Clean\]/i,                      cap: 36, label: window.t('清理旧产物') },
      { re: /\[Pack\] Running PyInstaller/i,   cap: 50, label: window.t('正在打包') },
      { re: /Analy(zing|sis)/i,                cap: 68, label: window.t('分析依赖树') },
      { re: /Building (PKG|EXE)/i,             cap: 82, label: window.t('生成可执行文件') },
      { re: /Building COLLECT|collecting/i,    cap: 94, label: window.t('收集运行时产物') },
      { re: /\[Done\]|Build successful|打包完成/i, cap: 100, label: window.t('即将完成') },
    ];
  }

  var S = {
    running: false,
    progress: 0,
    cap: 0,             // 当前阶段进度上限
    stageLabel: '',
    logBuf: [],
    result: null,
    creepTimer: null,
  };

  // ── 样式与 DOM（单次注入）────────────────────────────────────────────────────
  function ensureStyle() {
    if (document.getElementById('mlBuildChipStyle')) return;
    var style = document.createElement('style');
    style.id = 'mlBuildChipStyle';
    style.textContent =
      '#mlBuildChip{position:fixed;right:20px;bottom:20px;z-index:4001;min-width:230px;max-width:320px;' +
      'background:var(--color-bg-elevated,var(--card,#fff));border:1px solid var(--border);border-radius:10px;' +
      'box-shadow:0 8px 28px rgba(0,0,0,0.20);padding:12px 14px;cursor:pointer;' +
      'font-size:calc(12px * var(--font-scale,1));color:var(--text-primary,var(--text));' +
      'transform:translateY(10px);opacity:0;transition:opacity .25s ease,transform .25s ease;}' +
      '#mlBuildChip.mbc-show{transform:translateY(0);opacity:1;}' +
      '#mlBuildChip:hover{box-shadow:0 10px 34px rgba(0,0,0,0.28);}' +
      '.mbc-head{display:flex;align-items:center;gap:8px;margin-bottom:8px;font-weight:600;}' +
      '.mbc-head .mbc-title{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.mbc-x{flex-shrink:0;width:18px;height:18px;line-height:16px;text-align:center;border-radius:4px;' +
      'color:var(--text-muted,#6b7280);border:1px solid transparent;}' +
      '.mbc-x:hover{background:var(--bg-hover,rgba(0,0,0,0.06));border-color:var(--border);}' +
      '.mbc-spin{width:14px;height:14px;border-radius:50%;border:2px solid var(--border);' +
      'border-top-color:var(--primary,#3B82F6);animation:mbcSpin .8s linear infinite;flex-shrink:0;}' +
      '@keyframes mbcSpin{to{transform:rotate(360deg);}}' +
      '.mbc-track{height:6px;border-radius:3px;background:var(--border);overflow:hidden;position:relative;}' +
      '.mbc-fill{height:100%;width:0;border-radius:3px;transition:width .5s ease;' +
      'background:linear-gradient(90deg,var(--primary,#3B82F6),var(--accent,#60A5FA));' +
      'background-size:200% 100%;animation:mbcFlow 1.6s linear infinite;}' +
      '@keyframes mbcFlow{0%{background-position:200% 0;}100%{background-position:-200% 0;}}' +
      '.mbc-sub{margin-top:6px;font-size:calc(10px * var(--font-scale,1));color:var(--text-muted,#6b7280);' +
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}';
    document.head.appendChild(style);
  }

  function ensureChip() {
    ensureStyle();
    if (document.getElementById('mlBuildChip')) return;
    var chip = document.createElement('div');
    chip.id = 'mlBuildChip';
    chip.style.display = 'none';
    chip.title = window.t('点击查看打包日志');
    chip.innerHTML =
      '<div class="mbc-head">' +
        '<span class="mbc-spin" id="mlBuildChipSpin"></span>' +
        '<span class="mbc-title" id="mlBuildChipText">' + window.t('ML 引擎打包中') + '</span>' +
        '<span class="mbc-x" id="mlBuildChipX" style="display:none" title="' + window.t('关闭') + '">&times;</span>' +
      '</div>' +
      '<div class="mbc-track"><div class="mbc-fill" id="mlBuildChipFill"></div></div>' +
      '<div class="mbc-sub" id="mlBuildChipSub"></div>';
    chip.onclick = function (e) {
      // 点 × 关闭（仅完成/失败态可关）；点其余处展开日志
      if (e.target && e.target.id === 'mlBuildChipX') { e.stopPropagation(); hideChip(); return; }
      window.MlBuildCapsule.openLog();
    };
    document.body.appendChild(chip);
  }

  function showChip() {
    ensureChip();
    var c = document.getElementById('mlBuildChip');
    if (c) { c.style.display = 'block'; void c.offsetWidth; c.classList.add('mbc-show'); }
  }
  function hideChip() {
    var c = document.getElementById('mlBuildChip');
    if (!c) return;
    c.classList.remove('mbc-show');
    setTimeout(function () { if (c && !c.classList.contains('mbc-show')) c.style.display = 'none'; }, 300);
  }

  function setProgress(pct) {
    pct = Math.max(0, Math.min(100, pct));
    if (pct < S.progress) return;          // 单调不回退
    S.progress = pct;
    var fill = document.getElementById('mlBuildChipFill');
    if (fill) fill.style.width = (Math.max(4, pct)) + '%';
    var txt = document.getElementById('mlBuildChipText');
    if (txt && S.running) txt.textContent = window.t('ML 引擎打包中') + ' ' + Math.round(pct) + '%';
  }

  function setStage(label, cap) {
    S.stageLabel = label;
    if (cap > S.cap) S.cap = cap;
    var sub = document.getElementById('mlBuildChipSub');
    if (sub) sub.textContent = label;
  }

  // 日志 → 阶段推进
  function mapLog(line) {
    var stages = STAGES();
    for (var i = 0; i < stages.length; i++) {
      if (stages[i].re.test(line)) {
        setStage(stages[i].label, stages[i].cap);
        // 命中即跳到「阶段下限」（cap 的 ~70%），其余由 creep 缓动填充
        var floor = (i === 0) ? 8 : Math.round(stages[Math.max(0, i)].cap * 0.7);
        setProgress(Math.max(S.progress, floor));
        break;
      }
    }
  }

  // 缓动 creep：长打包阶段无子标记时让进度条持续微动（趋近当前 cap 但永不到达）
  function startCreep() {
    stopCreep();
    S.creepTimer = setInterval(function () {
      if (!S.running) return;
      var ceil = Math.min(S.cap, 99);
      if (S.progress < ceil - 0.5) setProgress(S.progress + (ceil - S.progress) * 0.05);
    }, 1500);
  }
  function stopCreep() {
    if (S.creepTimer) { clearInterval(S.creepTimer); S.creepTimer = null; }
  }

  // ── 完成/失败态渲染 ──────────────────────────────────────────────────────────
  function renderSuccess() {
    var spin = document.getElementById('mlBuildChipSpin');
    var fill = document.getElementById('mlBuildChipFill');
    var txt = document.getElementById('mlBuildChipText');
    var sub = document.getElementById('mlBuildChipSub');
    var x = document.getElementById('mlBuildChipX');
    if (spin) spin.style.display = 'none';
    if (fill) { fill.style.animation = 'none'; fill.style.width = '100%'; fill.style.background = 'var(--success,#16a34a)'; }
    if (txt) txt.textContent = window.t('✓ 打包完成');
    if (sub) sub.textContent = window.t('点击可查看日志 · 待重启生效');
    if (x) x.style.display = '';
    showChip();
  }
  function renderError(result) {
    var spin = document.getElementById('mlBuildChipSpin');
    var fill = document.getElementById('mlBuildChipFill');
    var txt = document.getElementById('mlBuildChipText');
    var sub = document.getElementById('mlBuildChipSub');
    var x = document.getElementById('mlBuildChipX');
    if (spin) spin.style.display = 'none';
    if (fill) { fill.style.animation = 'none'; fill.style.width = '100%'; fill.style.background = 'var(--danger,#dc2626)'; }
    if (txt) txt.textContent = window.t('✗ 打包失败');
    var code = result && (result.exitCode != null) ? (' (exit ' + result.exitCode + ')') : '';
    if (sub) sub.textContent = window.t('点击查看日志') + code;
    if (x) x.style.display = '';
    showChip();
  }

  // ── 实时日志详情弹窗（转后台 = 关闭弹窗、打包继续）───────────────────────────────
  function appendModalLog(line) {
    var box = document.getElementById('mlBuildLogBoxLive');
    if (box) { box.textContent += line + '\n'; box.scrollTop = box.scrollHeight; }
  }

  function openLogModal() {
    var done = !S.running;
    var note = S.running
      ? window.t('正在调用 PyInstaller 打包 ML 服务，请勿关闭应用。可点「转后台」继续操作，打包不中断。')
      : (S.result && S.result.success
          ? window.t('打包已完成。重启应用后将自动启用独立 ML 引擎。')
          : window.t('打包未成功，请查看下方日志定位原因后重试。'));
    var body =
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:8px">' + note + '</div>' +
      '<div id="mlBuildLogBoxLive" style="' +
        'background:var(--bg-tertiary);border:1px solid var(--border);border-radius:4px;' +
        'padding:10px;height:320px;overflow-y:auto;font-family:var(--font-mono,monospace);' +
        'font-size:calc(11px * var(--font-scale));color:var(--text-secondary);white-space:pre-wrap;' +
        'word-break:break-all;line-height:1.5"></div>';
    var footer;
    if (S.running) {
      footer = '<button class="btn btn-primary" ' + window.gwAction('mlc.closeModal') + '>' + window.t('转后台') + '</button>';
    } else if (S.result && S.result.success) {
      footer = '<button class="btn btn-outline" ' + window.gwAction('mlc.closeModal') + '>' + window.t('关闭') + '</button>' +
        '<button class="btn btn-primary" ' + window.gwAction('mlc.doRestart') + '>' + window.t('立即重启应用') + '</button>';
    } else {
      footer = '<button class="btn btn-outline" ' + window.gwAction('mlc.closeModal') + '>' + window.t('关闭') + '</button>' +
        '<button class="btn btn-primary" ' + window.gwAction('mlc.retryStart') + '>' + window.t('重试打包') + '</button>';
    }
    showModal(window.t('ML 引擎打包'), body, footer, true);
    // 回填已有日志缓冲
    var box = document.getElementById('mlBuildLogBoxLive');
    if (box) { box.textContent = S.logBuf.join('\n') + (S.logBuf.length ? '\n' : ''); box.scrollTop = box.scrollHeight; }
  }

  // ── 完成后的重启确认 ─────────────────────────────────────────────────────────
  function promptRestart() {
    var body = '<div style="line-height:1.8;font-size:calc(13px * var(--font-scale))">' +
      '<div style="display:flex;align-items:center;gap:8px;font-weight:600;color:var(--success);margin-bottom:8px">' +
        (typeof icon === 'function' ? icon('check', { size: 18, color: 'var(--success)' }) : '') +
        window.t('ML 引擎打包完成') + '</div>' +
      '<div style="color:var(--text-secondary)">' + window.t('需要重启应用才能启用新打包的独立 ML 引擎。是否立即重启？') + '</div>' +
    '</div>';
    showModal(window.t('打包完成'), body,
      '<button class="btn btn-outline" ' + window.gwAction('mlc.closeModal') + '>' + window.t('稍后手动重启') + '</button>' +
      '<button class="btn btn-primary" ' + window.gwAction('mlc.doRestart') + '>' + window.t('立即重启应用') + '</button>'
    );
  }

  // ── 公开 API ─────────────────────────────────────────────────────────────────
  window.MlBuildCapsule = {
    isRunning: function () { return S.running; },

    start: async function () {
      if (S.running) { openLogModal(); return; }
      // 重置状态
      S.running = true; S.progress = 0; S.cap = 8; S.stageLabel = ''; S.logBuf = []; S.result = null;
      ensureChip();
      var spin = document.getElementById('mlBuildChipSpin');
      var fill = document.getElementById('mlBuildChipFill');
      var x = document.getElementById('mlBuildChipX');
      if (spin) spin.style.display = '';
      if (fill) { fill.style.background = ''; fill.style.animation = ''; }
      if (x) x.style.display = 'none';
      setStage(window.t('正在启动打包进程…'), 8);
      setProgress(4);
      showChip();

      // 订阅流式日志（preload 每次调用会清旧监听，保证唯一订阅）
      if (window.api && window.api.onMlBuildLog) {
        window.api.onMlBuildLog(function (line) {
          S.logBuf.push(line);
          mapLog(line);
          appendModalLog(line);
        });
      }
      startCreep();

      try {
        var result = await window.api.ml.buildExe();
        S.result = result;
        stopCreep();
        S.running = false;
        if (result && result.success) {
          setProgress(100);
          renderSuccess();
          promptRestart();
        } else {
          renderError(result || {});
          showToast(window.t('打包失败，请查看日志'), 'error');
        }
      } catch (e) {
        stopCreep();
        S.running = false;
        S.result = { success: false, error: (e && e.message) || '' };
        renderError(S.result);
        showToast(window.t('打包失败: ') + ((e && e.message) || window.t('未知错误')), 'error');
      }
    },

    openLog: function () { openLogModal(); },

    _doRestart: function () {
      closeModal();
      showToast(window.t('正在重启应用…'), 'info');
      if (window.api && window.api.app && window.api.app.relaunch) {
        window.api.app.relaunch();
      }
    },
  };

  // P1-4：打包胶囊弹窗按钮（本文件加载于 ui-components.js 之后，gwRegisterActions 已就绪）。
  window.gwRegisterActions({
    'mlc.closeModal': function () { closeModal(); },
    'mlc.doRestart':  function () { window.MlBuildCapsule._doRestart(); },
    'mlc.retryStart': function () { window.MlBuildCapsule.start(); },
  });
})();
