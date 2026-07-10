// ─────────────────────────────────────────────────────────────────────────────
// ui-icons.js — 统一线性图标系统（替代散落的 emoji，提升工业专业感）
//
// 用法：在拼 HTML 字符串处调用 window.icon('refresh')，返回一段内联 <svg>。
//   - stroke=currentColor → 自动跟随所在文字的颜色（含 CSS 变量 / 主题切换）。
//   - 默认尺寸 1em → 跟随字号缩放，与文字基线对齐。
//   - 需要自定义：icon('refresh', { size: 16, cls: 'mr-1', color: 'var(--danger)' })。
//
// 加载顺序：index.html 中置于各 page-*.js 之前（与 pid-symbols.js 同级）。
// 设计语言：Feather/Lucide 风格（24×24 viewBox，stroke-width 2，round 端点）。
// 新增图标只需往 _ICON_PATHS 加一条 path 片段，全系统即可复用。
// ─────────────────────────────────────────────────────────────────────────────
(function () {
  'use strict';

  // name → 内部 path/line/polyline 片段（不含 <svg> 外壳）
  var _ICON_PATHS = {
    // —— 数据流转 ——
    download:   '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    upload:     '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
    'refresh':  '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
    // —— 列表 / 视图 ——
    list:       '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>',
    search:     '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
    maximize:   '<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>',
    grid:       '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>',
    // —— 图表 / 趋势 ——
    chart:      '<line x1="12" y1="20" x2="12" y2="10"/><line x1="18" y1="20" x2="18" y2="4"/><line x1="6" y1="20" x2="6" y2="16"/>',
    'trend-up': '<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/>',
    'trend-down':'<polyline points="23 18 13.5 8.5 8.5 13.5 1 6"/><polyline points="17 18 23 18 23 12"/>',
    activity:   '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
    // —— 安全 / 审计 ——
    shield:     '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    lock:       '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    key:        '<path d="M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3"/>',
    // —— 工艺 / 实验 ——
    flask:      '<path d="M9 3h6"/><path d="M10 3v6l-5.2 9.4A2 2 0 0 0 6.5 21.4h11a2 2 0 0 0 1.74-2.99L14 9V3"/><line x1="7" y1="14" x2="17" y2="14"/>',
    target:     '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
    clock:      '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>',
    // —— 容器 / 归档 ——
    archive:    '<polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/>',
    package:    '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>',
    // —— 操作 ——
    settings:   '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    sparkle:    '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/>',
    edit:       '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
    save:       '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
    wrench:     '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    plug:       '<path d="M12 22v-5M9 8V2M15 8V2M6 8h12v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4z"/>',
    cloud:      '<path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>',
    monitor:    '<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>',
    shuffle:    '<polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/>',
    link:       '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    globe:      '<circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18z"/>',
    file:       '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
    folder:     '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
    book:       '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
    user:       '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    eye:        '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/>',
    zap:        '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
    scale:      '<path d="M12 3v18M5 21h14M6 7l-3 7h6zM18 7l-3 7h6zM6 7l6-2 6 2"/>',
    trash:      '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    plus:       '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    minus:      '<line x1="5" y1="12" x2="19" y2="12"/>',
    check:      '<polyline points="20 6 9 17 4 12"/>',
    'check-circle':'<circle cx="12" cy="12" r="9"/><polyline points="8.5 12.5 11 15 15.5 9"/>',
    'arrow-left':'<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>',
    'arrow-right':'<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>',
    close:      '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    // —— 状态 / 提示 ——
    info:       '<circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="11"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
    alert:      '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    bulb:       '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V18h6v-1.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z"/>',
    rocket:     '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
    cpu:        '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/>',
    square:     '<rect x="3" y="3" width="18" height="18" rx="2"/>',
    // —— 2026-07-11 S-3 补注册：曾以 Lucide 名调用但未注册、且无近似现有图标的 6 个（Feather/Lucide 同源 path）——
    play:       '<polygon points="5 3 19 12 5 21 5 3"/>',
    copy:       '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    calculator: '<rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/><line x1="16" y1="14" x2="16" y2="18"/><path d="M16 10h.01M12 10h.01M8 10h.01M12 14h.01M8 14h.01M12 18h.01M8 18h.01"/>',
    'git-compare':'<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><path d="M11 18H8a2 2 0 0 1-2-2V9"/>',
    'git-network':'<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><line x1="12" y1="12" x2="12" y2="8"/>',
    'clipboard-check':'<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>'
  };

  /**
   * 返回一段内联 SVG 图标字符串。
   * @param {string} name  图标名（见 _ICON_PATHS）
   * @param {object} [opts] { size: number|string(默认 '1em'), cls: string, color: string(默认 currentColor), strokeWidth }
   * @returns {string} <svg…>…</svg>，未知名返回空串（优雅降级，不报错）
   */
  var _iconWarned = {};  // S-3：未知名只警告一次，暴露问题但不刷屏
  window.icon = function (name, opts) {
    var body = _ICON_PATHS[name];
    if (!body) {
      if (!_iconWarned[name]) {
        _iconWarned[name] = 1;
        try { console.warn('[ui-icons] 未注册图标名（渲染为空）: ' + name); } catch (_e) { /* 忽略 */ }
      }
      return '';
    }
    opts = opts || {};
    var size = (opts.size != null) ? opts.size : '1em';
    if (typeof size === 'number') size = size + 'px';
    var stroke = opts.color || 'currentColor';
    // P5 图标光学（总方案 §5）：未显式指定时按渲染尺寸微调描边，保各处"视重一致"
    // ——大图标 2px 显粗、小图标 1.5px 显糊，故 ≥20→1.5 / 14–20→1.75 / ≤14→2。
    var sw = opts.strokeWidth;
    if (sw == null) {
      var _px = (typeof opts.size === 'number') ? opts.size : (parseFloat(size) || 0);
      sw = _px >= 20 ? 1.5 : (_px >= 14 ? 1.75 : 2);
    }
    var cls = 'ui-icon' + (opts.cls ? (' ' + opts.cls) : '');
    return '<svg class="' + cls + '" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" ' +
      'fill="none" stroke="' + stroke + '" stroke-width="' + sw + '" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true" focusable="false">' + body + '</svg>';
  };

  // 是否存在某图标（供调用方在缺图标时回退文字）
  window.hasIcon = function (name) { return Object.prototype.hasOwnProperty.call(_ICON_PATHS, name); };

  // ── B8：语义图标映射（一概念=一图标，全系统统一） ────────────────────────────
  // 业务概念 → 对应底层图标名。页面使用 icon('task') 而非记忆底层名。
  var _SEMANTIC_ALIASES = {
    // 核心业务实体
    'task':       'list',        // 分析任务
    'rule':       'shield',      // 规则/约束
    'node':       'target',      // 工艺节点/设备
    'field':      'activity',    // 测点/字段
    'prediction': 'chart',       // ML 预测
    'alarm':      'alert',       // 告警/越界
    'experience': 'bulb',        // 专家经验
    'case':       'book',        // 案例复盘
    'feedback':   'check',       // 执行反馈
    'corpus':     'file',        // 反哺语料
    'knowledge':  'book',        // 知识库
    'model':      'cpu',         // AI 模型
    'process':    'grid',        // 工艺/工段
    'cycle':      'clock',       // 操作周期
    'material':   'package',     // 物料/原料
    'report':     'file',        // 报告
    'backup':     'archive',     // 备份
    'license':    'key',         // 许可证
    'user':       'user',        // 用户
    'sandbox':    'flask',       // 沙箱
    'health':     'wrench',      // 系统体检
    // 操作
    'run':        'rocket',      // 运行/启动
    'train':      'zap',         // 训练
    'import':     'upload',      // 导入
    'export':     'download',    // 导出
    'delete':     'trash',       // 删除
    'configure':  'settings',    // 配置
    'inspect':    'search',      // 查看/检索
    'connect':    'link',        // 关联/连接
    'decouple':   'shield',      // 脱敏
    // 状态
    'online':     'globe',       // 在线
    'offline':    'monitor',     // 本地/离线
    'locked':     'lock',        // 锁定
    'caution':    'alert',       // 警告
    'success':    'check',       // 成功
    'trend':      'trend-up',    // 趋势上升
    'decline':    'trend-down',  // 趋势下降
    // —— 2026-07-11 S-3：Lucide 惯用名 → 本地注册名（48 处调用点曾因未注册而静默渲染为空）——
    'x':              'close',
    'trending-up':    'trend-up',
    'alert-triangle': 'alert',
    'triangle-alert': 'alert',
    'refresh-cw':     'refresh',
    'sparkles':       'sparkle',
    'edit-2':         'edit',
    'edit-3':         'edit',
    'pencil':         'edit',
    'trash-2':        'trash',
    'maximize-2':     'maximize',
    'file-text':      'file',
    'file-down':      'download',
    'external-link':  'link',
    'chevron-right':  'arrow-right',
    'bar-chart-3':    'chart',
    'flask-conical':  'flask',
    'box':            'package',
    'shield-alert':   'shield',
  };

  // 扩展 icon() 以支持语义别名
  var _originalIcon = window.icon;
  window.icon = function (name, opts) {
    var resolved = _SEMANTIC_ALIASES[name] || name;
    return _originalIcon(resolved, opts);
  };
  // 保留 hasIcon 也支持语义别名
  var _originalHasIcon = window.hasIcon;
  window.hasIcon = function (name) {
    return _originalHasIcon(_SEMANTIC_ALIASES[name] || name);
  };
})();
