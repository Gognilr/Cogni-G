// ─────────────────────────────────────────────────────────────────────────────
// ui-components.js — 公共 UI 组件与数字纪律工具（P1 定调母本，仿 ui-icons.js）
//
// 设计契约见 docs/V3.0/视觉精装修-分阶段施工清单.md §3。本文件是「专业工业软件」
// 设计语言的单一事实来源：P3 全系统照抄，不得各页另发明。
//
// 全部为「返回 HTML 字符串」的全局函数（无 DOM 副作用），用法仿 window.icon()：
//   gwToolbar({...}) / gwPanel({...}) / gwDataTable({...}) / fmtNum(v,{...}) ...
//
// 加载顺序：index.html 中置于 ui-icons.js 之后、各 page-*.js 之前。
// 铁律：
//   - 一切颜色走 CSS 变量（样式在 styles.css，本文件只产出 class）。
//   - 数字纪律：负号 U+2212、℃ 用 U+2103、定小数补零、tabular-nums、单位弱化。
//   - i18n：文案用 window.t()（防 forEach(function(t)) 等遮蔽作用域，见永久规则 #9）。
//   - 所有用户/数据文本经 escapeHtml() 再拼入 HTML（永久规则 #5）。
// ─────────────────────────────────────────────────────────────────────────────
(function () {
  'use strict';

  var _t = function (s, p) { return (typeof window.t === 'function') ? window.t(s, p) : s; };
  var _esc = function (s) { return (typeof window.escapeHtml === 'function') ? window.escapeHtml(String(s == null ? '' : s)) : String(s == null ? '' : s); };
  var _icon = function (n, o) { return (typeof window.icon === 'function') ? window.icon(n, o) : ''; };

  var MINUS = '−';   // U+2212 真减号
  var ENDASH = '–';  // U+2013 区间连接号
  var DEG_C = '℃';   // U+2103 摄氏度字形

  // ═══════════════════════════════════════════════════════════════════════════
  // 3.1 数字纪律工具（总方案 §11.4）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * 单位字形归一：连字符/ASCII 减号 → U+2212；°C / degC → ℃。
   * @param {string} s
   * @returns {string}
   */
  function normSign(s) {
    if (s == null) return '';
    return String(s)
      .replace(/(?<=\d)\s*-\s*(?=\d)/g, ' ' + ENDASH + ' ')  // 数字区间 1-2 → 1 – 2
      .replace(/(?<![\d.])-(?=\d)/g, MINUS)                    // 前导负号 → U+2212
      .replace(/°\s*C/g, DEG_C)                           // °C → ℃
      .replace(/degC/g, DEG_C);
  }
  window.normSign = normSign;

  // 把一个数值格式化为「定小数位 + 千分位」纯文本（含真减号），不含 HTML。
  function _fmtRaw(value, decimals) {
    var n = (typeof value === 'number') ? value : parseFloat(value);
    if (value == null || !Number.isFinite(n)) return null;
    var neg = n < 0;
    var abs = Math.abs(n);
    var s = (decimals != null && decimals >= 0) ? abs.toFixed(decimals) : String(abs);
    // 千分位（仅整数部分）
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    s = parts.join('.');
    return (neg ? MINUS : '') + s;
  }

  /**
   * 工业数值呈现：定小数补零 + 千分位 + tabular-nums + U+2212 负号 + 弱化单位后缀。
   * @param {number|string} value
   * @param {{decimals?:number, unit?:string}} [opts]
   * @returns {string} <span class="num">…<span class="num-unit">℃</span></span>；空值 → 弱化「—」
   */
  function fmtNum(value, opts) {
    opts = opts || {};
    var raw = _fmtRaw(value, opts.decimals);
    if (raw == null) return '<span class="num num-empty">' + ENDASH + '</span>';
    var unit = opts.unit ? '<span class="num-unit">' + _esc(normSign(opts.unit)) + '</span>' : '';
    return '<span class="num">' + raw + unit + '</span>';
  }
  window.fmtNum = fmtNum;

  /**
   * 千分位整数。
   * @param {number|string} value
   * @returns {string}
   */
  function fmtInt(value) {
    var raw = _fmtRaw(value, 0);
    if (raw == null) return '<span class="num num-empty">' + ENDASH + '</span>';
    return '<span class="num">' + raw + '</span>';
  }
  window.fmtInt = fmtInt;

  /**
   * 区间呈现：「[518.0 – 531.0] ℃」，端点同小数位，单位弱化后缀。
   * @param {number} q10
   * @param {number} q90
   * @param {string} [unit]
   * @param {{decimals?:number}} [opts]
   * @returns {string}
   */
  function fmtRange(q10, q90, unit, opts) {
    opts = opts || {};
    var lo = _fmtRaw(q10, opts.decimals != null ? opts.decimals : 1);
    var hi = _fmtRaw(q90, opts.decimals != null ? opts.decimals : 1);
    if (lo == null || hi == null) return '<span class="num num-empty">' + ENDASH + '</span>';
    var unitTxt = unit ? ' <span class="num-unit">' + _esc(normSign(unit)) + '</span>' : '';
    return '<span class="num">[' + lo + ' ' + ENDASH + ' ' + hi + ']' + unitTxt + '</span>';
  }
  window.fmtRange = fmtRange;

  // ═══════════════════════════════════════════════════════════════════════════
  // 3.2 gwToolbar — 统一工具条（复用/扩展旧 .toolbar/.page-header，禁起第三套命名）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * @param {{title?:string, subtitle?:string, filters?:string[], actions?:string[], count?:string|number, countLabel?:string}} opts
   *   filters/actions 为已组装好的 HTML 片段数组（调用方负责 escape）。
   *   主 CTA 仅一个 .btn-primary，其余用色调按钮（[[button-tonal-design-language]]）。
   * @returns {string} <div class="gw-toolbar toolbar">…</div>
   */
  function gwToolbar(opts) {
    opts = opts || {};
    var left = '';
    if (opts.title) {
      left += '<div class="gw-toolbar-titles"><div class="gw-toolbar-title txt-1line">' + _esc(opts.title) + '</div>' +
        (opts.subtitle ? '<div class="gw-toolbar-subtitle txt-1line">' + _esc(opts.subtitle) + '</div>' : '') + '</div>';
    }
    var filters = (opts.filters && opts.filters.length)
      ? '<div class="filters">' + opts.filters.join('') + '</div>' : '';
    var count = '';
    if (opts.count != null && opts.count !== '') {
      var cl = opts.countLabel || _t('共');
      count = '<span class="gw-toolbar-count">' + _esc(cl) + ' <span class="num">' + _esc(String(opts.count)) + '</span></span>';
    }
    var actions = (opts.actions && opts.actions.length)
      ? '<div class="gw-toolbar-actions">' + opts.actions.join('') + '</div>' : '';
    return '<div class="gw-toolbar toolbar">' +
      '<div class="gw-toolbar-left">' + left + filters + '</div>' +
      '<div class="gw-toolbar-right">' + count + actions + '</div>' +
      '</div>';
  }
  window.gwToolbar = gwToolbar;

  // ═══════════════════════════════════════════════════════════════════════════
  // 3.3 gwPanel — 扁平仪表面板（取代散落 gw-card；发丝线分隔、阴影 ≤ §1.4）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * @param {{title?:string, body?:string, actions?:string, icon?:string, cls?:string, flush?:boolean}} opts
   *   flush=true 时内容区无内边距（用于贴边表格）。
   * @returns {string}
   */
  function gwPanel(opts) {
    opts = opts || {};
    var head = '';
    if (opts.title || opts.actions) {
      head = '<div class="data-panel-head">' +
        '<div class="data-panel-title txt-1line">' +
          (opts.icon ? _icon(opts.icon, { size: 14, cls: 'data-panel-title-icon' }) : '') +
          _esc(opts.title || '') + '</div>' +
        (opts.actions ? '<div class="data-panel-actions">' + opts.actions + '</div>' : '') +
        '</div>';
    }
    var bodyCls = 'data-panel-body' + (opts.flush ? ' is-flush' : '');
    return '<div class="data-panel' + (opts.cls ? ' ' + opts.cls : '') + '">' +
      head + '<div class="' + bodyCls + '">' + (opts.body || '') + '</div>' +
      '</div>';
  }
  window.gwPanel = gwPanel;

  // ═══════════════════════════════════════════════════════════════════════════
  // 3.4 gwDataTable — 仪表表格（数字纪律 + 表头吸顶 + 行十字光标，复用 .data-table）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * @param {{
   *   columns: Array<{key:string,label:string,align?:'left'|'right'|'center',numeric?:boolean,
   *                   mono?:boolean,unit?:string,decimals?:number,render?:Function,thStyle?:string}>,
   *   rows: object[],
   *   opts?: {empty?:string, rowAttr?:Function, sticky?:boolean, minWidth?:number}
   * }} cfg
   *   - numeric 列：自动右对齐 + tabular-nums + 小数点对齐 + fmtNum，单位提到表头。
   *   - mono 列：等宽（位号/编码/ID），左对齐。
   *   - render(row,col)：返回单元 HTML（覆盖默认数字纪律渲染）。
   * @returns {string}
   */
  function gwDataTable(cfg) {
    cfg = cfg || {};
    var cols = cfg.columns || [];
    var rows = cfg.rows || [];
    var o = cfg.opts || {};
    // 外层滚动容器：调用方可把 flex-1 / overflow 交给它（取代另包 .table-wrapper），
    // 保证 .sticky-head 的 top:0 相对此容器生效。
    var wrapCls = 'data-table-wrapper' + (o.wrapCls ? ' ' + o.wrapCls : '');
    var wrapAttr = '<div class="' + wrapCls + '"' + (o.wrapStyle ? ' style="' + o.wrapStyle + '"' : '') + '>';
    if (!rows.length) {
      return wrapAttr + '<div class="gw-table-empty">' + _esc(o.empty || _t('暂无数据')) + '</div></div>';
    }
    // 表头：numeric 列把单位提到表头「温度 (℃)」
    var thead = '<thead class="' + (o.sticky === false ? '' : 'sticky-head') + '"><tr>';
    cols.forEach(function (c) {
      var align = c.align || (c.numeric ? 'right' : (c.mono ? 'left' : 'left'));
      var unitSuffix = (c.numeric && c.unit) ? ' <span class="th-unit">(' + _esc(normSign(c.unit)) + ')</span>' : '';
      thead += '<th class="col-' + align + '"' + (c.thStyle ? ' style="' + c.thStyle + '"' : '') + '>' +
        _esc(c.label) + unitSuffix + '</th>';
    });
    thead += '</tr></thead>';
    // 行
    var tbody = '<tbody>';
    rows.forEach(function (row) {
      var attr = (typeof o.rowAttr === 'function') ? (o.rowAttr(row) || '') : '';
      tbody += '<tr' + (attr ? ' ' + attr : '') + '>';
      cols.forEach(function (c) {
        var align = c.align || (c.numeric ? 'right' : (c.mono ? 'left' : 'left'));
        var tdCls = 'col-' + align + (c.numeric ? ' numeric' : '') + (c.mono ? ' mono' : '');
        var cell;
        if (typeof c.render === 'function') {
          cell = c.render(row, c);
        } else if (c.numeric) {
          // 单位已在表头 → 单元格留纯数字
          cell = fmtNum(row[c.key], { decimals: c.decimals });
        } else {
          var v = row[c.key];
          cell = (v == null || v === '') ? '<span class="cell-empty">' + ENDASH + '</span>' : _esc(v);
        }
        tbody += '<td class="' + tdCls + '">' + cell + '</td>';
      });
      tbody += '</tr>';
    });
    tbody += '</tbody>';
    var style = 'min-width:' + (o.minWidth || 600) + 'px';
    return wrapAttr + '<table class="data-table" style="' + style + '">' + thead + tbody + '</table></div>';
  }
  window.gwDataTable = gwDataTable;

  // ═══════════════════════════════════════════════════════════════════════════
  // 3.5 出处 / 可信度（总方案 §11.2）— 本系统差异化核心
  // ═══════════════════════════════════════════════════════════════════════════

  // 数据来源：人工录入 / 历史导入 / ML 推断（各异色形）。
  var _PROV = {
    manual: { tag: 'tag-success', icon: 'edit',   label: '人工录入' },
    import: { tag: 'tag-calling', icon: 'download', label: '历史导入' },
    ml:     { tag: 'tag-draft',   icon: 'activity', label: 'ML 推断' }
  };
  /**
   * @param {'manual'|'import'|'ml'|string} source
   * @returns {string}
   */
  function provBadge(source) {
    var d = _PROV[source] || _PROV.ml;
    return '<span class="gw-tag prov-badge ' + d.tag + '" title="' + _esc(_t('数据来源')) + '">' +
      _icon(d.icon, { size: 11 }) + _esc(_t(d.label)) + '</span>';
  }
  window.provBadge = provBadge;

  /**
   * 置信须线（轨道 + q10–q90 区间填充 + q50 中位刻度）。单机离线：表达「这批数据的离散度」。
   * @param {{q10:number, q50?:number, q90:number, unit?:string, decimals?:number}} o
   * @returns {string}
   */
  function confWhisker(o) {
    o = o || {};
    var lo = parseFloat(o.q10), hi = parseFloat(o.q90);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
      return '<span class="num num-empty" title="' + _esc(_t('无置信区间')) + '">' + ENDASH + '</span>';
    }
    var mid = parseFloat(o.q50);
    var midPct = Number.isFinite(mid) ? Math.max(0, Math.min(100, ((mid - lo) / (hi - lo)) * 100)) : 50;
    var tip = _t('置信区间') + ' q10–q90: ' + lo + ' – ' + hi + (o.unit ? ' ' + normSign(o.unit) : '');
    return '<span class="conf-whisker" title="' + _esc(tip) + '" aria-label="' + _esc(tip) + '">' +
      '<span class="cw-track"><span class="cw-fill"></span>' +
        '<span class="cw-mid" style="left:' + midPct.toFixed(1) + '%"></span></span>' +
      '<span class="cw-range">' + fmtRange(lo, hi, o.unit, { decimals: o.decimals }) + '</span>' +
      '</span>';
  }
  window.confWhisker = confWhisker;

  /**
   * OOD 分布内/外徽标（多通道：色 + 图标 + 文字）。
   * @param {boolean|string} state  true / 'in_dist' = 内；false / 'out_of_dist' / 'near_boundary' = 外/边界
   * @returns {string}
   */
  function oodBadge(state) {
    if (state == null || state === '') return '';  // 未知 → 不显示（避免误判分布外）
    var s = (state === true || state === 'in_dist' || state === 'in') ? 'in'
          : (state === 'near_boundary') ? 'boundary' : 'out';
    if (s === 'in') {
      return '<span class="gw-tag ood-badge tag-success" title="' + _esc(_t('模型预测处于分布内')) + '">' +
        _icon('check', { size: 11 }) + _esc(_t('分布内')) + '</span>';
    }
    if (s === 'boundary') {
      return '<span class="gw-tag ood-badge tag-warning" title="' + _esc(_t('模型预测处于边界区域')) + '">' +
        _icon('zap', { size: 11 }) + _esc(_t('边界')) + '</span>';
    }
    return '<span class="gw-tag ood-badge tag-warning" title="' + _esc(_t('模型预测处于分布外')) + '">' +
      _icon('alert', { size: 11 }) + _esc(_t('分布外')) + '</span>';
  }
  window.oodBadge = oodBadge;

  /**
   * 数据新鲜度点：「基于 T₀ · 历史导入」——单机离线表达「这批数据的时点」，非实时遥测。
   * @param {string} basisLabel  如 'T₀' / 'T₋₁'
   * @param {string} [note]      如来源/时点说明
   * @returns {string}
   */
  function freshness(basisLabel, note) {
    return '<span class="freshness" title="' + _esc(_t('数据时点')) + '">' +
      '<span class="freshness-dot"></span>' +
      '<span class="freshness-basis mono">' + _esc(basisLabel || 'T₀') + '</span>' +
      (note ? '<span class="freshness-note"> · ' + _esc(note) + '</span>' : '') +
      '</span>';
  }
  window.freshness = freshness;

  // 脱敏级别徽标 P0 屏蔽 / P1 扰动 / P2 裁剪 / P3 直传。
  var _DESENS = {
    P0: { tag: 'tag-danger',  label: 'P0 屏蔽' },
    P1: { tag: 'tag-warning', label: 'P1 扰动' },
    P2: { tag: 'tag-calling', label: 'P2 裁剪' },
    P3: { tag: 'tag-draft',   label: 'P3 直传' }
  };
  /**
   * @param {'P0'|'P1'|'P2'|'P3'|string} level
   * @returns {string}
   */
  function desensBadge(level) {
    var key = String(level || '').toUpperCase();
    var d = _DESENS[key];
    if (!d) return '';
    return '<span class="gw-tag desens-badge ' + d.tag + '" title="' + _esc(_t('脱敏级别')) + '">' +
      _icon('shield', { size: 11 }) + _esc(_t(d.label)) + '</span>';
  }
  window.desensBadge = desensBadge;

  // ═══════════════════════════════════════════════════════════════════════════
  // 3.6 gwTag — 状态/分级/优先级统一标签（硬约束映射，P3 套用不另发明）
  // ═══════════════════════════════════════════════════════════════════════════

  // 优先级：高=红 / 中=琥珀 / 低=灰（告警纪律，总方案 §3.2/§4.4）。
  var _PRIORITY = {
    high:   { tag: 'tag-danger',  label: '高' },
    medium: { tag: 'tag-warning', label: '中' },
    low:    { tag: 'tag-draft',   label: '低' }
  };
  // 字段分级矩阵 A/B/C。
  var _GRADE = {
    A: { tag: 'tag-danger',  label: 'A（核心）' },
    B: { tag: 'tag-warning', label: 'B（敏感）' },
    C: { tag: 'tag-success', label: 'C（普通）' }
  };
  // 启用/禁用。
  var _ENABLED = {
    on:  { tag: 'tag-success', label: '启用' },
    off: { tag: 'tag-draft',   label: '禁用' }
  };

  /**
   * 统一标签。任务状态复用 app.js 的 taskStatusLabels/taskStatusTags（单一事实来源）。
   * @param {'status'|'priority'|'grade'|'enabled'} kind
   * @param {string|boolean} value
   * @returns {string} <span class="gw-tag …"><span class="dot"></span>label</span>
   */
  function gwTag(kind, value) {
    var tagCls = 'tag-draft', label = String(value == null ? '' : value), dot = true;
    if (kind === 'status') {
      var sl = (typeof taskStatusLabels !== 'undefined') ? taskStatusLabels : {};
      var st = (typeof taskStatusTags !== 'undefined') ? taskStatusTags : {};
      tagCls = st[value] || 'tag-draft';
      label = _t(sl[value] || value);
    } else if (kind === 'priority') {
      var p = _PRIORITY[value] || _PRIORITY.medium;
      tagCls = p.tag; label = _t(p.label);
    } else if (kind === 'grade') {
      var g = _GRADE[String(value || '').toUpperCase()];
      if (g) { tagCls = g.tag; label = _t(g.label); }
    } else if (kind === 'enabled') {
      var e = (value === true || value === 1 || value === 'on') ? _ENABLED.on : _ENABLED.off;
      tagCls = e.tag; label = _t(e.label);
    }
    return '<span class="gw-tag ' + tagCls + '">' + (dot ? '<span class="dot"></span>' : '') + _esc(label) + '</span>';
  }
  window.gwTag = gwTag;

  /**
   * 空态 = 引导动作（标题 + 一句话 + 主按钮），不裸「暂无数据」。
   * @param {{icon?:string, title?:string, desc?:string, action?:string}} opts
   *   action 为已组装的按钮 HTML。
   * @returns {string}
   */
  function gwEmpty(opts) {
    opts = opts || {};
    return '<div class="gw-empty">' +
      '<div class="gw-empty-icon">' + _icon(opts.icon || 'info', { size: 28 }) + '</div>' +
      '<div class="gw-empty-title">' + _esc(opts.title || _t('暂无数据')) + '</div>' +
      (opts.desc ? '<div class="gw-empty-desc">' + _esc(opts.desc) + '</div>' : '') +
      (opts.action ? '<div class="gw-empty-action">' + opts.action + '</div>' : '') +
      '</div>';
  }
  window.gwEmpty = gwEmpty;

  /**
   * gwSvcMsg — 翻译主进程下发的**结构化提示**（V5.9-U5）。
   *
   * 服务层（economic-calc-service / scaleup-service）过去把中文拼成成品串塞进 warnings，
   * 渲染层原样上屏 → 英文模式永远是中文。现在服务层同时下发 `{ tpl, params }`：
   * tpl 是中文模板（**即 i18n key**，`{x}` 为占位符），交给 t(tpl, params) 出当前语言文本。
   *
   * @param {{tpl?:string, params?:object}|null|undefined} item 结构化项
   * @param {string} [fallbackText] 拿不到 item 时的回退（旧数据/旧快照里只有中文串）
   * @returns {string} 未转义的纯文本；调用方自行 escapeHtml
   */
  function gwSvcMsg(item, fallbackText) {
    if (item && item.tpl) return _t(item.tpl, item.params || {});
    return fallbackText || '';
  }
  window.gwSvcMsg = gwSvcMsg;

  /**
   * gwSvcMsgList — 批量翻译；items 与 fallbackTexts 按下标一一对应。
   * items 缺失或长度不匹配时整体回退 fallbackTexts，避免错位。
   */
  function gwSvcMsgList(items, fallbackTexts) {
    var fb = fallbackTexts || [];
    if (!items || !items.length || items.length !== fb.length) return fb.slice();
    return items.map(function (it, i) { return gwSvcMsg(it, fb[i]); });
  }
  window.gwSvcMsgList = gwSvcMsgList;

  /**
   * gwEmptyState — 强化版产品化空态（U3 / V5.1）：标题 + 「为什么空」原因 + 多个引导动作。
   * 用途：替代各页裸「暂无数据」，明确告诉用户「缺什么、去哪补、或一键载入演示」。
   * 与 gwEmpty 的关系：gwEmpty 只接单个已组装 action HTML 串；gwEmptyState 接**结构化**
   * actions[]，逐个走 gwButton（onclick 由 gwButton 的 `_esc` 整体转义——onclick 是开发者常量
   * 表达式如 'demoInstallFromEmpty()'，**绝不可拼用户数据**）。样式全部复用 gwEmpty 的
   * `.gw-empty*` 令牌类（styles.css，纯 var()，无写死色/字号）。
   *
   * 两种调用形态（皆可，**对象式为规范**）：
   *   gwEmptyState({ title, reason, actions:[{label,onclick,variant?,icon?}], icon? })
   *   gwEmptyState(title, reason, actions)                    // 位置式（list.md 草签签名，等价）
   *
   * title / reason 内部走 `_t`（同 gwButton/gwField 约定）——Sonnet 直接传中文原文即可，
   * en 模式自动翻译；查不到 key 回退中文原文（永久规则 #9）。
   *
   * @param {{title?:string, reason?:string, icon?:string,
   *          actions?:Array<{label:string, onclick?:string, variant?:string,
   *                          icon?:string, disabled?:boolean, id?:string}>}|string} optsOrTitle
   * @returns {string} <div class="gw-empty">…</div>
   */
  function gwEmptyState(optsOrTitle, reasonArg, actionsArg) {
    var o = (optsOrTitle && typeof optsOrTitle === 'object' && !Array.isArray(optsOrTitle))
      ? optsOrTitle
      : { title: optsOrTitle, reason: reasonArg, actions: actionsArg };
    var actions = Array.isArray(o.actions) ? o.actions : [];
    var btns = actions.map(function (a) {
      a = a || {};
      return gwButton({
        label: a.label,
        onclick: a.onclick,
        variant: a.variant || 'default',
        icon: a.icon,
        disabled: a.disabled,
        id: a.id,
      });
    }).join('');
    return '<div class="gw-empty">' +
      '<div class="gw-empty-icon">' + _icon(o.icon || 'info', { size: 28 }) + '</div>' +
      '<div class="gw-empty-title">' + _esc(_t(o.title || '暂无数据')) + '</div>' +
      (o.reason ? '<div class="gw-empty-desc">' + _esc(_t(o.reason)) + '</div>' : '') +
      (btns ? '<div class="gw-empty-action">' + btns + '</div>' : '') +
      '</div>';
  }
  window.gwEmptyState = gwEmptyState;

  // ═══════════════════════════════════════════════════════════════════════════
  // V4.0 不确定性公共组件（B2 红线二，A4/B2/B3 三处共用同一口径，不得各页另造）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * 置信区间徽标：`均值 [下界 – 上界]`，等宽数字。放大/What-if 预测值展示的唯一口径——
   * 禁止只显示 mean（红线二）。
   * @param {number} mean @param {number} lo @param {number} hi
   * @param {{decimals?:number, unit?:string}} [opts]
   * @returns {string}
   */
  function renderCIBadge(mean, lo, hi, opts) {
    opts = opts || {};
    var d = (opts.decimals != null) ? opts.decimals : 2;
    var f = function (v) { var s = _fmtRaw(v, d); return s == null ? '−' : s; };
    return '<span class="num" style="font-family:var(--font-mono);font-variant-numeric:tabular-nums;white-space:nowrap">' +
      '<b>' + f(mean) + '</b>' +
      '<span style="color:var(--text-muted);font-size:0.85em;margin-left:4px">[' + f(lo) + ' ' + ENDASH + ' ' + f(hi) + ']</span>' +
      (opts.unit ? '<span style="color:var(--text-muted);font-size:0.85em;margin-left:3px">' + _esc(normSign(opts.unit)) + '</span>' : '') +
      '</span>';
  }
  window.renderCIBadge = renderCIBadge;

  /**
   * OOD/外推警示横幅：status !== 'in_dist'（或显式 warn=true）时返回醒目红条，否则空串。
   * @param {string} status  in_dist / near_boundary / out_of_dist / unknown
   * @param {{message?:string}} [opts]
   * @returns {string}
   */
  function renderOODBanner(status, opts) {
    opts = opts || {};
    if (status === 'in_dist') return '';
    var msg = opts.message || _t('工况已超出模型训练域（OOD），预测结果仅供参考，不可作为执行依据');
    return '<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;margin:8px 0;' +
      'border:1px solid var(--color-status-critical, var(--danger));border-left-width:4px;border-radius:6px;' +
      'color:var(--color-status-critical, var(--danger));font-size:calc(12px * var(--font-scale));line-height:1.6">' +
      _icon('alert', { size: 14 }) + '<span>' + _esc(msg) + '</span></div>';
  }
  window.renderOODBanner = renderOODBanner;

  // ═══════════════════════════════════════════════════════════════════════════
  // 3.6 gwDrawer — 统一右侧详情抽屉范式（B5）：保上下文不整页跳转。
  //     focus-trap + Esc 关 + 关闭后焦点返回触发元素；右滑入场；宽度档位统一。
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * @param {{title?:string, subtitle?:string, body?:string, actions?:string, width?:string,
   *          icon?:string, onClose?:Function, parent?:HTMLElement}} opts  body/actions 为已 escape 的 HTML。
   * @returns {{close:Function, el:HTMLElement}}
   */
  function gwDrawer(opts) {
    opts = opts || {};
    var prevFocus = document.activeElement;
    var overlay = document.createElement('div');
    overlay.className = 'gw-drawer-overlay';
    var w = opts.width || '480px';
    overlay.innerHTML =
      '<div class="gw-drawer" role="dialog" aria-modal="true" style="width:' + _esc(w) + ';max-width:92vw" tabindex="-1">' +
        '<div class="gw-drawer-head">' +
          '<div class="gw-drawer-titles">' +
            '<div class="gw-drawer-title txt-1line">' +
              (opts.icon ? _icon(opts.icon, { size: 16, cls: 'gw-drawer-title-icon' }) : '') + _esc(opts.title || '') + '</div>' +
            (opts.subtitle ? '<div class="gw-drawer-subtitle txt-1line">' + _esc(opts.subtitle) + '</div>' : '') +
          '</div>' +
          '<button class="gw-drawer-close" aria-label="' + _esc(_t('关闭')) + '">' + _icon('close', { size: 16 }) + '</button>' +
        '</div>' +
        '<div class="gw-drawer-body">' + (opts.body || '') + '</div>' +
        (opts.actions ? '<div class="gw-drawer-foot">' + opts.actions + '</div>' : '') +
      '</div>';
    // 某些页面从全局 <dialog> 打开抽屉。挂到该 Top Layer 容器内，避免抽屉被原生
    // dialog 压在下面；未指定时仍保持既有 document.body 行为。
    var parent = opts.parent && typeof opts.parent.appendChild === 'function' ? opts.parent : document.body;
    parent.appendChild(overlay);
    var drawer = overlay.querySelector('.gw-drawer');
    // opts.body 的标签只要不平衡（多一个 </div>），浏览器解析 innerHTML 时就会**提前闭合**
    // .gw-drawer，把它后面的 foot 挤成 overlay 的直接子节点。此时 foot 里的按钮不在
    // 任何以 drawer 为根的事件委托作用域内，表现是「点确认/取消都没反应，且一句提示都没有」
    // ——2026-09-18 驳回原因抽屉就这么静默失效，专家决策整条链卡死在这里。
    // 这里把被挤出去的部件搬回抽屉并响亮报错：功能照常可用，问题不许悄悄过去。
    var straySel = ':scope > .gw-drawer-head, :scope > .gw-drawer-body, :scope > .gw-drawer-foot';
    for (var stray = overlay.querySelector(straySel); stray; stray = overlay.querySelector(straySel)) {
      console.error('[gwDrawer] opts.body 标签不平衡：`' + stray.className + '` 被挤出 .gw-drawer，已搬回。'
        + '请检查该抽屉 body 的标签闭合——不修的话，抽屉底部按钮在别的浏览器/版本上仍可能失效。');
      drawer.appendChild(stray);
    }

    function close() {
      document.removeEventListener('keydown', onKey, true);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (prevFocus && typeof prevFocus.focus === 'function') { try { prevFocus.focus(); } catch (e) { /* 忽略非关键回退异常 */ } }
      if (typeof opts.onClose === 'function') { try { opts.onClose(); } catch (e) { /* 忽略非关键回退异常 */ } }
    }
    function focusables() {
      return Array.prototype.slice.call(drawer.querySelectorAll(
        'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
      )).filter(function (el) { return el.offsetParent !== null; });
    }
    function onKey(e) {
      // A native modal above this drawer owns its own Escape and Tab lifecycle.
      if (e.target && e.target.closest && e.target.closest('dialog[open]')) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key === 'Tab') {
        var f = focusables(); if (!f.length) { e.preventDefault(); drawer.focus(); return; }
        var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }
    var _closeGuard = true;
    setTimeout(function() { _closeGuard = false; }, 150);
    overlay.addEventListener('mousedown', function (e) { if (!_closeGuard && e.target === overlay) close(); });
    overlay.querySelector('.gw-drawer-close').addEventListener('click', close);
    document.addEventListener('keydown', onKey, true);
    // 入场后把焦点移进抽屉（focus-trap 起点）
    setTimeout(function () {
      if (!overlay.isConnected || document.querySelector('dialog[open]') ||
          (document.activeElement !== prevFocus && document.activeElement !== document.body)) return;
      var f = focusables(); (f[0] || drawer).focus();
    }, 30);
    return { close: close, el: drawer };
  }
  window.gwDrawer = gwDrawer;

  // ═══════════════════════════════════════════════════════════════════════════
  // 共享：图谱节点悬停胶囊（决策中心 + 任务编辑图 共用，与工艺图谱中心保持一致）
  // ═══════════════════════════════════════════════════════════════════════════
  var _gwNodeTooltipEl = null;
  function _gwEnsureNodeTooltip() {
    if (_gwNodeTooltipEl && document.body.contains(_gwNodeTooltipEl)) return _gwNodeTooltipEl;
    var el = document.createElement('div');
    el.id = 'gwSharedNodeTooltip';
    el.style.cssText =
      'position:fixed;z-index:9999;pointer-events:none;display:none;max-width:280px;' +
      'background:var(--color-bg-elevated,#232733);color:var(--text-primary,#DDE3EC);' +
      'border:1px solid var(--border);border-radius:6px;padding:8px 10px;' +
      'font-size:calc(12px * var(--font-scale));line-height:1.5;' +
      'box-shadow:var(--shadow,0 4px 16px rgba(0,0,0,0.35))';
    document.body.appendChild(el);
    _gwNodeTooltipEl = el;
    return el;
  }
  function _gwShowNodeTooltip(nd, evt) {
    var el = _gwEnsureNodeTooltip();
    var name = nd.display_name || nd.node_id || nd.node_code || '';
    var rows =
      '<div style="font-weight:600;margin-bottom:2px">' + _esc(name) + '</div>' +
      '<div style="font-family:var(--font-mono);color:var(--text-secondary);font-size:calc(11px * var(--font-scale))">' + _esc(nd.node_code || '') + '</div>';
    if (nd.medium) rows += '<div style="color:var(--text-secondary)">' + _t('介质：') + _esc(nd.medium) + '</div>';
    el.innerHTML = rows;
    el.style.display = 'block';
    _gwMoveNodeTooltip(evt);
  }
  function _gwMoveNodeTooltip(evt) {
    if (!_gwNodeTooltipEl || _gwNodeTooltipEl.style.display === 'none') return;
    var x = (evt && typeof evt.clientX === 'number') ? evt.clientX : 0;
    var y = (evt && typeof evt.clientY === 'number') ? evt.clientY : 0;
    _gwNodeTooltipEl.style.left = (x + 14) + 'px';
    _gwNodeTooltipEl.style.top = (y + 14) + 'px';
  }
  function _gwHideNodeTooltip() {
    if (_gwNodeTooltipEl) _gwNodeTooltipEl.style.display = 'none';
  }
  window.gwShowNodeTooltip = _gwShowNodeTooltip;
  window.gwMoveNodeTooltip = _gwMoveNodeTooltip;
  window.gwHideNodeTooltip = _gwHideNodeTooltip;

  // ═══════════════════════════════════════════════════════════════════════════
  // O5 · 统一控件下沉（审查报告 3.3/3.4）
  //   现状：4 套 Tab（pm-tab-btn / tab-btn / gw-btn 切换 / safety pill）、3 套表单控件
  //   （form-group+form-input / gw-input+gw-select / …）、页面 gw-btn 与弹窗 btn 混用。
  //   本组 = Opus 定调的唯一新增规范（gw-*）。组件 API 定于此，页面替换由后续 UI 任务执行。
  //   全部「返回 HTML 字符串」。声明式动作写入 data-gw-action，由固定分发器解析受限的
  //   `全局函数(零或一个字面量参数)`，不把动态字符串拼回 onclick。
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * gwTabs — 统一 Tab 栏。复用 styles.css .tabs/.tab 设计令牌；<button role="tab"> 语义 +
   * 键盘可达 + aria-selected（取代 safety-center 的 <div> 内联 pill 等四套自造）。
   * @param {{tabs: Array<{key:string, label:string, disabled?:boolean, badge?:string|number}>,
   *          active: string, onSelect: string, cls?:string}} opts
   *   onSelect: 全局函数名字符串，点击以 tab.key 为唯一实参调用，如 'safetySwitchTab'。
   * @returns {string} <div class="gw-tabs tabs" role="tablist">…</div>
   */
  function gwTabs(opts) {
    opts = opts || {};
    var tabs = opts.tabs || [];
    var active = opts.active;
    var fn = String(opts.onSelect || '');
    var btns = tabs.map(function (tb) {
      var isActive = tb.key === active;
      var badge = (tb.badge != null && tb.badge !== '')
        ? '<span class="gw-tabs-badge">' + _esc(String(tb.badge)) + '</span>' : '';
      var handler = fn + '(' + JSON.stringify(String(tb.key)) + ')';
      var action = (tb.disabled || !fn) ? '' : ' data-gw-action="' + encodeURIComponent(handler) + '" ' + gwAction('ui.runGwAction');
      return '<button type="button" role="tab" class="tab' + (isActive ? ' active' : '') + '"' +
        ' aria-selected="' + (isActive ? 'true' : 'false') + '"' +
        (tb.disabled ? ' disabled aria-disabled="true"' : '') + action + '>' +
        _esc(_t(tb.label)) + badge + '</button>';
    }).join('');
    return '<div class="gw-tabs tabs' + (opts.cls ? ' ' + opts.cls : '') + '" role="tablist">' + btns + '</div>';
  }
  window.gwTabs = gwTabs;

  window.gwRunAction = function(button) {
    var encoded = button && button.dataset ? button.dataset.gwAction : '';
    var action = '';
    try { action = decodeURIComponent(encoded || ''); } catch (_) { return; }
    var match = /^([A-Za-z_$][\w$]*)\((.*)\)$/.exec(action);
    if (!match) return;
    var fn = window[match[1]];
    if (typeof fn !== 'function') return;
    var rawArg = match[2].trim();
    var args = [];
    if (rawArg) {
      try {
        args = [JSON.parse(rawArg)];
      } catch (_) {
        // 兼容既有单引号常量参数；只接受普通页面/枚举标识，拒绝表达式和转义序列。
        var literal = /^'([A-Za-z0-9_.:-]+)'$/.exec(rawArg);
        if (literal) args = [literal[1]];
        else if (/^-?\d+(?:\.\d+)?$/.test(rawArg)) args = [Number(rawArg)];
        else return;
      }
    }
    fn.apply(window, args);
  };

  /**
   * gwButton — 统一按钮（gw-btn 家族为唯一新增规范，取代页面 gw-btn / 弹窗 btn 混用）。
   * @param {{label:string, variant?:'primary'|'outline'|'danger'|'success'|'ghost'|'default',
   *          icon?:string, onclick?:string, id?:string, type?:string, disabled?:boolean,
   *          title?:string, attrs?:string}} o
   *   onclick = JS 处理器表达式（开发者常量，如 'doeCreateCampaign()'），非用户数据。
   * @returns {string} <button class="gw-btn …">
   */
  function gwButton(o) {
    o = o || {};
    var v = o.variant || 'default';
    var cls = (v === 'outline') ? 'gw-btn-outline'
      : 'gw-btn' + (v && v !== 'default' ? ' ' + v : '');
    var ic = o.icon ? _icon(o.icon, { size: 14 }) + ' ' : '';
    return '<button type="' + _esc(o.type || 'button') + '" class="' + cls + '"' +
      (o.id ? ' id="' + _esc(o.id) + '"' : '') +
      (o.title ? ' title="' + _esc(_t(o.title)) + '"' : '') +
      (o.disabled ? ' disabled' : '') +
       (o.onclick ? ' data-gw-action="' + encodeURIComponent(String(o.onclick)) + '" ' + gwAction('ui.runGwAction') : '') +
      (o.attrs ? ' ' + o.attrs : '') + '>' +
      ic + _esc(_t(o.label)) + '</button>';
  }
  window.gwButton = gwButton;

  /**
   * gwInput — 文本/数值输入（gw-input）。数值场景用 type:'number'（配合 parseFloat，规则#4）。
   * @param {{id?:string, name?:string, type?:string, value?:string|number, placeholder?:string,
   *          step?:string|number, min?:string|number, max?:string|number, disabled?:boolean,
   *          cls?:string, attrs?:string}} o
   * @returns {string} <input class="gw-input …">
   */
  function gwInput(o) {
    o = o || {};
    var a = '';
    if (o.id) a += ' id="' + _esc(o.id) + '"';
    if (o.name) a += ' name="' + _esc(o.name) + '"';
    a += ' type="' + _esc(o.type || 'text') + '"';
    if (o.value != null && o.value !== '') a += ' value="' + _esc(o.value) + '"';
    if (o.placeholder) a += ' placeholder="' + _esc(_t(o.placeholder)) + '"';
    if (o.step != null) a += ' step="' + _esc(o.step) + '"';
    if (o.min != null) a += ' min="' + _esc(o.min) + '"';
    if (o.max != null) a += ' max="' + _esc(o.max) + '"';
    if (o.disabled) a += ' disabled';
    if (o.attrs) a += ' ' + o.attrs;
    return '<input class="gw-input' + (o.cls ? ' ' + o.cls : '') + '"' + a + '>';
  }
  window.gwInput = gwInput;

  /**
   * gwSelect — 下拉（gw-select）。用于工艺码/字段码等应"选而非打"的场景（审查报告 2.1/2.2）。
   * @param {{id?:string, name?:string, value?:string, disabled?:boolean, cls?:string, attrs?:string,
   *          placeholder?:string, options: Array<{value:string,label:string}|string>}} o
   *   placeholder 存在时插一条 value="" 的禁用占位项（无选中值时呈未选态）。
   * @returns {string} <select class="gw-select …">
   */
  function gwSelect(o) {
    o = o || {};
    var cur = (o.value == null) ? '' : String(o.value);
    var opts = (o.options || []).map(function (op) {
      var isObj = op && typeof op === 'object';
      var val = isObj ? String(op.value) : String(op);
      var lab = isObj ? String(op.label != null ? op.label : op.value) : String(op);
      return '<option value="' + _esc(val) + '"' + (val === cur ? ' selected' : '') + '>' + _esc(lab) + '</option>';
    });
    if (o.placeholder != null) {
      opts.unshift('<option value=""' + (cur === '' ? ' selected' : '') + ' disabled>' + _esc(_t(o.placeholder)) + '</option>');
    }
    var a = '';
    if (o.id) a += ' id="' + _esc(o.id) + '"';
    if (o.name) a += ' name="' + _esc(o.name) + '"';
    if (o.disabled) a += ' disabled';
    if (o.attrs) a += ' ' + o.attrs;
    return '<select class="gw-select' + (o.cls ? ' ' + o.cls : '') + '"' + a + '>' + opts.join('') + '</select>';
  }
  window.gwSelect = gwSelect;

  /**
   * gwField — 表单字段容器（label 在上、控件在下，复用 .form-group-gw）。统一新页表单范式。
   * @param {{label?:string, control:string, hint?:string, error?:string, required?:boolean, htmlFor?:string}} o
   *   control = 已组装的控件 HTML（gwInput/gwSelect/textarea 等）。
   * @returns {string} <div class="form-group-gw">…</div>
   */
  function gwField(o) {
    o = o || {};
    var lbl = o.label
      ? '<label' + (o.htmlFor ? ' for="' + _esc(o.htmlFor) + '"' : '') + '>' + _esc(_t(o.label)) +
        (o.required ? ' <span class="gw-field-req" aria-hidden="true">*</span>' : '') + '</label>'
      : '';
    var hint = o.hint ? '<div class="gw-field-hint">' + _esc(_t(o.hint)) + '</div>' : '';
    var err = o.error ? '<div class="gw-field-error">' + _esc(o.error) + '</div>' : '';
    return '<div class="form-group-gw">' + lbl + (o.control || '') + hint + err + '</div>';
  }
  window.gwField = gwField;

  // ── R2：跨页通用工具函数（取代五页各自的私有副本）─────────────────────────

  /**
   * gwParseNum(v) → number | null
   * 等价于各页的 _doeNum / _caseNum（parseFloat + isFinite 守卫）。
   */
  function gwParseNum(v) {
    var n = parseFloat(String(v));
    return isFinite(n) ? n : null;
  }
  window.gwParseNum = gwParseNum;

  /**
   * gwJsEsc(v) → string
   * JSON.stringify 安全转义字符串。⚠ 返回值**自带双引号**，只能用于**单引号**属性
   * （onclick='fn(' + gwJsEsc(v) + ')'）；放进**双引号** onclick 会因引号嵌套截断处理器（已实测）。
   * 内联 onclick 一律改用 gwOnArg（见下）。保留此函数仅为兼容既有单引号属性/非属性 JS 上下文。
   * 等价于 _doeJs / _hzJs。
   */
  function gwJsEsc(v) {
    return JSON.stringify(String(v == null ? '' : v)).replace(/</g, '\\u003c');
  }
  window.gwJsEsc = gwJsEsc;

  /**
   * gwOnArg(v) → string  【H4 内联事件处理器唯一正确的字符串参数编码器】
   * 内联事件属性有**双层解析**：浏览器先 HTML 解码属性值，再把结果当 JS 编译。故必须双层转义：
   *   ① 先按「单引号 JS 字符串」转义（\ ' 换行 <）——保证 HTML 解码后仍是合法 JS 字符串，值不会越出引号；
   *   ② 再按「双引号 HTML 属性」转义（& "）——保证不提前截断 onclick="..." 属性。
   * 用法（值置于单引号内、属性用双引号）：'<b onclick="fn(\'' + gwOnArg(v) + '\')">'
   * 实测：对 payload  a'b"c);evil()//  能原样传入且不注入（escapeHtml 单用会因 &#x27; 回解为 ' 而被击穿）。
   */
  function gwOnArg(v) {
    var s = String(v == null ? '' : v)
      .replace(/\\/g, '\\\\')      // 反斜杠先行
      .replace(/'/g, "\\'")        // 单引号 → \'（HTML 解码后仍是转义引号，不越出 JS 字符串）
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/</g, '\\x3c');     // 阻断 </script> 之类
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;'); // HTML 属性层（双引号属性只需转 & "）
  }
  window.gwOnArg = gwOnArg;

  /* ══════════════════════════════════════════════════════════════════════════
   * P1-4 事件委托基建（data-action）
   *
   * 目标：让事件属性里**不再出现任何 JS**，只剩数据，从而可摘掉 CSP 的
   * `script-src 'unsafe-inline'`。与 gwOnArg 的区别是根本性的：
   *   gwOnArg  —— 把值安全地塞进内联 JS 字符串（路修得稳，但路本身要拆）
   *   gwAction —— 属性里只有 handler 名 + JSON 参数，浏览器不把它当代码编译
   * 因此 gwAction 不需要 gwOnArg 的双层转义：值只经 HTML 属性一层解码，再 JSON.parse。
   *
   * 用法：
   *   渲染：'<button ' + gwAction('econ.openDrawer', row.id, row.code) + '>…</button>'
   *   注册：gwRegisterActions({ 'econ.openDrawer': function (id, code, el, ev) { … } })
   *   非 click 事件：gwAction.on('change', 'econ.switchScene', code)
   * handler 形参 = 渲染时传入的参数，其后追加 (element, event)。
   * ══════════════════════════════════════════════════════════════════════════ */

  var _actionRegistry = Object.create(null);

  /** 注册 action handler；重名直接抛错（静默覆盖会造成极难查的串页 bug）。 */
  function gwRegisterActions(map) {
    if (!map || typeof map !== 'object') throw new Error('gwRegisterActions：需要一个 {name: fn} 映射');
    for (var name in map) {
      if (!Object.prototype.hasOwnProperty.call(map, name)) continue;
      if (typeof map[name] !== 'function') throw new Error('gwRegisterActions：' + name + ' 不是函数');
      if (_actionRegistry[name]) throw new Error('gwRegisterActions：action 重名 ' + name + '（禁止静默覆盖）');
      _actionRegistry[name] = map[name];
    }
  }

  /** 仅用于 data-* 属性值：单层 HTML 属性转义即可（值不会被当 JS 编译）。 */
  function _attr(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      .replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function _buildAction(eventType, name, args) {
    _ensureListener(eventType);   // 惰性安装：只为真正用到的事件类型付出监听成本
    var out = 'data-action="' + _attr(name) + '"';
    if (eventType && eventType !== 'click') out += ' data-action-event="' + _attr(eventType) + '"';
    if (args.length) out += ' data-action-args="' + _attr(JSON.stringify(args)) + '"';
    return out;
  }

  /** gwAction(name, ...args) → 绑定到 click 的属性串。 */
  function gwAction(name) {
    return _buildAction('click', name, Array.prototype.slice.call(arguments, 1));
  }
  /** gwAction.on(eventType, name, ...args) → 绑定到指定事件的属性串。 */
  gwAction.on = function (eventType, name) {
    return _buildAction(eventType, name, Array.prototype.slice.call(arguments, 2));
  };

  /**
   * 不冒泡的事件必须用**捕获阶段**委托（捕获阶段仍会从 document 向下经过目标，
   * 故非冒泡事件也能在 document 上截到）。漏登记会导致该类 action 永不触发。
   */
  var _NON_BUBBLING = { blur: 1, focus: 1, mouseenter: 1, mouseleave: 1 };

  /**
   * 惰性安装监听：只为渲染时真正用到的事件类型付出代价。
   * 若把 mouseover/mouseout 之类高频事件常驻监听，每次鼠标移动都要跑一次 closest()，
   * 在大页面（如 process-graph）上是可观察的开销。gwAction 在**渲染期**调用，
   * 早于节点插入与用户交互，故此时安装不会漏事件。
   */
  var _installed = Object.create(null);
  function _ensureListener(type) {
    if (!type || _installed[type] || typeof document === 'undefined') return;
    _installed[type] = true;
    document.addEventListener(type, function (ev) { _dispatch(type, ev); }, !!_NON_BUBBLING[type]);
  }

  function _dispatch(eventType, ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
    if (!el) return;
    var bound = el.getAttribute('data-action-event') || 'click';
    if (bound !== eventType) return;
    var name = el.getAttribute('data-action');
    var fn = _actionRegistry[name];
    if (!fn) {
      // 未注册即 loud 报错：静默失效会让按钮"点了没反应"，比抛错难查得多。
      console.error('[gwAction] 未注册的 action：' + name + '（渲染处写了 data-action，但没 gwRegisterActions）');
      return;
    }
    var args = [];
    var raw = el.getAttribute('data-action-args');
    if (raw) {
      try {
        args = JSON.parse(raw);
        if (!Array.isArray(args)) args = [args];
      } catch (e) {
        console.error('[gwAction] ' + name + ' 的 data-action-args 不是合法 JSON：' + raw, e);
        return;
      }
    }
    fn.apply(el, args.concat([el, ev]));
  }

  _ensureListener('click');   // click 占渲染点九成以上，直接装上

  /**
   * V6.1 Q2：键盘等价触发。
   *
   * `<button>` 上按 Enter/Space 浏览器会自动合成 click，但挂在 `<div>`/`<span>`/`<tr>`
   * 上的 data-action **不会**——即便补了 tabindex 让它能被 Tab 聚焦，回车也毫无反应。
   * 纯键盘用户看得到焦点框却按不动，比根本聚焦不到更容易误以为是程序卡了。
   *
   * 这里只对**非原生可聚焦宿主**补合成点击：原生控件交给浏览器，避免同一次按键
   * 触发两遍（浏览器合成的 click + 这里再补一次 = 双击语义，会重复提交）。
   * Space 需要 preventDefault，否则页面会同时滚动一屏。
   */
  var _NATIVE_KEY_TAGS = { BUTTON: 1, A: 1, INPUT: 1, SELECT: 1, TEXTAREA: 1 };
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' && ev.key !== ' ' && ev.key !== 'Spacebar') return;
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
      var el = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
      if (!el) return;
      if (_NATIVE_KEY_TAGS[el.tagName]) return;       // 原生控件由浏览器合成 click
      if ((el.getAttribute('data-action-event') || 'click') !== 'click') return;
      if (ev.key !== 'Enter') ev.preventDefault();    // Space 否则会滚动页面
      // 传真实事件而非合成对象：动作处理器可能调用 preventDefault/stopPropagation，
      // 给个假 ev 会在某些动作里抛 "not a function"，而那正是键盘路径才会踩到的坑。
      _dispatch('click', ev);
    });
  }

  window.gwAction = gwAction;
  window.gwRegisterActions = gwRegisterActions;
  window._gwActionRegistry = _actionRegistry;      // 仅供测试断言注册表状态
  window._gwActionNonBubbling = _NON_BUBBLING;     // 仅供测试核对非冒泡事件登记

  // P1-4：gwTabs / gwButton 的遗留触发 onclick="gwRunAction(this)" → data-action 委托。
  // 派发器 gwRunAction 本体与 data-gw-action 属性一行未动（读 button.dataset.gwAction，白名单校验）。
  gwRegisterActions({ 'ui.runGwAction': function (el) { window.gwRunAction(el); } });

  // ══ V6.7 J72/J74/J75/J76：失败信封的唯一读取器 ════════════════════════════
  //
  // ## 为什么必须只有一个
  //
  // 阶段 8 实测，「恢复备份」失败时 toast 是「**恢复失败：**」后面**空白**。
  // 真因不在文案，在**信封形状**：`backup:restore` 这一条通道上同时存在两种返回体——
  // 前置闸返回 `ipcErr` 的 `{ok:false, errorMsg}`，服务层返回 `{success, error}`，
  // 而渲染层只认后者，于是 `result.error || ''` 把一句写得很好的
  // 「未设置统一备份密码，请先设置备份密码或手动输入该备份的密码」降级成了空串。
  //
  // 形状是**主进程**决定的，渲染层无从知道这次会收到哪一种。所以"让每个调用方
  // 各自兼容两种形状"从来不是解法——那正是造成 J72 的做法：全仓库 23 处直接读
  // `.success`、240 处走 `gwApiErr`，同一条通道两种读法并存，且没有任何门守着。
  //
  // 收口是两层：主进程侧同通道单一信封（见 `ipc-failure-reason.ts`），
  // 渲染层这一个读取器兜住剩下的一切——包括 `invoke` 直接抛出的 `Error`。
  //
  // ## 机器原文一律不得独占提示
  //
  // J76 的 toast 原文是
  //   `删除失败：Error invoking remote method 'task:deleteWithCascade': SqliteError: FOREIGN KEY constraint failed`
  // 所以这里对"机器形态"的内容做**形态识别**（不是匹配某个具体错误串——那样换个错误就失守），
  // 识别到就降级成「人话（技术细节：…）」，绝不让它当整条提示。

  /** `invoke` 抛出的 Error 会把通道名包在前面，先剥掉再看内容。 */
  var _GW_INVOKE_PREFIX = /^Error invoking remote method '[^']*':\s*/;

  /** 机器形态：异常类名前缀、errno 前缀、纯大写代号、栈帧。守形态，不守具体字符串。 */
  var _GW_MACHINE_SHAPES = [
    /^[A-Za-z_$][\w$]*Error\b\s*:/,        // SqliteError: / TypeError: …
    /^E[A-Z]{2,}\s*:/,                     // EPERM: / ENOENT: …
    /^[A-Z][A-Z0-9_]{4,}$/,                // 裸原因码整条上屏
    /\n\s*at\s+/,                          // 调用栈
    /\bSQLITE_[A-Z_]+\b/,
  ];

  function _gwLooksMachine(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return false;
    for (var i = 0; i < _GW_MACHINE_SHAPES.length; i++) {
      if (_GW_MACHINE_SHAPES[i].test(s)) return true;
    }
    return false;
  }

  /**
   * gwFailure(subject, fallback) → { code, label, reason, nextStep, text, canceled }
   *
   * `subject` 可以是：`{ok:false,…}` 信封、旧式 `{success:false,error}`、
   * `invoke` 抛出的 `Error`、或一个字符串。成功信封返回 `text = fallback`。
   */
  function gwFailure(subject, fallback) {
    var fb = fallback || (typeof window.t === 'function' ? window.t('未知错误') : '未知错误');
    var code = '';
    var raw = '';
    var canceled = false;

    if (subject instanceof Error) {
      raw = String(subject.message || '').replace(_GW_INVOKE_PREFIX, '');
      code = subject.reasonCode || subject.errorCode || '';
    } else if (subject && typeof subject === 'object') {
      if (subject.ok === true) {
        // 成功信封：`data.canceled` 是"用户自己取消"，调用方通常应当静默返回。
        canceled = !!(subject.data && subject.data.canceled);
        return { code: '', label: '', reason: '', nextStep: '', text: fb, canceled: canceled };
      }
      if (subject.ok === false) {
        code = subject.messageCode || subject.errorCode || '';
        raw = subject.errorMsg || subject.error || '';
      } else if (subject.success === false || 'error' in subject) {
        // 旧式服务层形状。**不再直接读 `.error` 就算了**——J72 的病就是
        // 另一半信封被当成"没有原因"，这里必须两种都认。
        code = subject.reasonCode || subject.errorCode || '';
        raw = subject.error || subject.errorMsg || '';
        canceled = !!subject.canceled;
      } else {
        return { code: '', label: '', reason: '', nextStep: '', text: fb, canceled: false };
      }
    } else if (typeof subject === 'string') {
      raw = subject.replace(_GW_INVOKE_PREFIX, '');
    } else {
      return { code: '', label: '', reason: '', nextStep: '', text: fb, canceled: false };
    }

    raw = String(raw == null ? '' : raw).replace(_GW_INVOKE_PREFIX, '').trim();
    if (code === 'USER_CANCELED') canceled = true;

    var human = { label: '', nextStep: '', known: false };
    if (code && window.HumanLabels && typeof window.HumanLabels.failure === 'function') {
      human = window.HumanLabels.failure(code);
    }
    // 服务层给的中文原因通常已经是人话，优先用它；没有才退到原因码的登记名。
    var reason = raw && !_gwLooksMachine(raw) ? raw : '';
    if (!reason && human.label) reason = human.label;
    if (!reason && code && typeof window.t === 'function') {
      var translated = window.t(code);
      if (translated && translated !== code) reason = translated;
    }

    var detail = (raw && _gwLooksMachine(raw)) ? raw : '';

    var parts = [];
    if (reason) {
      parts.push(reason);
    } else {
      // 走到这里说明**只有机器原文**。给用户的那句话仍然必须是人话——
      // ⚠ 机器原文不进 toast，一个字都不进。它是诊断证据，去控制台/日志，
      //   不是给正在删任务的人读的。「禁止把异常 message 原文送进 toast」就是这一条。
      parts.push(human.label || (typeof window.t === 'function'
        ? window.t('操作未完成，系统返回的是技术错误信息，详情见运行日志')
        : '操作未完成，系统返回的是技术错误信息，详情见运行日志'));
    }
    if (human.nextStep) parts.push(human.nextStep);

    // 诊断不销毁——J72 的病恰恰是"原因被整条丢掉"。原文留在返回对象里并打进控制台。
    if (detail && typeof console !== 'undefined' && console.warn) {
      console.warn('[gwFailure] 未能人语化的原始错误：' + detail + (code ? ' (code=' + code + ')' : ''));
    }

    return {
      code: code, label: human.label, reason: reason, nextStep: human.nextStep,
      detail: detail, text: parts.join(' '), canceled: canceled,
    };
  }
  window.gwFailure = gwFailure;

  /**
   * gwApiErr(res, fallback) → string
   * 从 IPC 返回体中提取错误消息；等价于 _doeErr / _hzErr / _scaleupErr。
   * ⚠ 现在只是 `gwFailure` 的字符串外壳——240 个既有调用点一字不改地拿到
   * 「人话 + 下一步」，而不是各自再补一遍兼容逻辑。
   */
  function gwApiErr(res, fallback) {
    return gwFailure(res, fallback).text;
  }
  window.gwApiErr = gwApiErr;

  /**
   * gwParseJson(raw, fallback) → any
   * 安全 JSON.parse；等价于 _doeParseJson。
   */
  function gwParseJson(raw, fallback) {
    try { return JSON.parse(raw || ''); } catch (e) { return fallback; }
  }
  window.gwParseJson = gwParseJson;

  // V6.7 J80：这里原有第二份 gwUnwrap，且因为 ui-components 在 app.js **之后**加载，
  // 它**覆盖**了 app.js 那份带 fallback 的实现——于是 26 处按 fallback 契约写的调用点
  // 在 IPC 失败时拿到的是 null 而不是给定的降级值。
  // 唯一实现已收口到 `app.js` 的 `gwUnwrap`（同时兑现"带 fallback"与"不带 fallback"两种契约）。
  // **不要在这里重新定义它**——覆盖是静默的，下一个人同样看不出来。

  // ── H6：gwFieldLabel — field_code → 中文名缓存查询（人语化审计统一工具）──────
  // 用法：先 await gwFieldLabelInit() 预热缓存，再同步调用 gwFieldLabel(code)。
  // 未命中时回退 code 本身（不显示 undefined，永不报错）。
  // null=未初始化/已清空（可重试）；Promise=加载中（并发调用共享同一 Promise）；Map=已加载。

  var _gwFieldLabelCache = null;

  window.gwFieldLabelInit = async function() {
    if (_gwFieldLabelCache instanceof Map) return;       // 已加载，直接用
    if (_gwFieldLabelCache instanceof Promise) return _gwFieldLabelCache; // 共享进行中的 Promise
    // 首次或失败后重试：创建 Promise 立即赋值（后续并发直接等此 Promise）
    var p = Promise.resolve().then(async function() {
      var map = new Map();
      var ok = false;
      try {
        var r = typeof window.api !== 'undefined' && window.api.dict ? await window.api.dict.listFields() : null;
        var arr = Array.isArray(r) ? r : (r && r.ok !== false ? r.data : null);
        if (Array.isArray(arr)) arr.forEach(function(f) {
          if (f && f.field_code) map.set(String(f.field_code), f.field_name || f.field_code);
        });
        ok = Array.isArray(arr);
      } catch (e) { /* 离线降级 */ }
      // 成功→固化为 Map；失败→回到 null 允许下次重试
      if (_gwFieldLabelCache !== p) return window.gwFieldLabelInit();
      _gwFieldLabelCache = ok ? map : null;
    });
    _gwFieldLabelCache = p;
    return p;
  };

  // 字典写入后主动失效（由 page-process-graph 字段保存/删除路径调用）
  window.gwFieldLabelClear = function() { _gwFieldLabelCache = null; };

  /**
   * gwFieldLabel(field_code) → string
   * 同步返回字段中文名；miss 时回退 field_code 本身（不暴露编码给业务用户之外的场景）。
   * 必须先 await gwFieldLabelInit() 完成后调用。
   */
  window.gwFieldLabel = function(field_code) {
    if (field_code == null || field_code === '') return '';
    var cache = (_gwFieldLabelCache instanceof Map) ? _gwFieldLabelCache : null;
    if (!cache || !cache.has(String(field_code))) return String(field_code);
    return cache.get(String(field_code));
  };

})();
