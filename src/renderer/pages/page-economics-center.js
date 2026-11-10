// ============================================================
// 经济效益推演中心 — 承载 A1–A8（当前实现 A1/A2/A3/A4/A5/A8 地基）
// 依赖: app.js 核心工具（t / escapeHtml / icon / showToast / showModal /
//       closeModal / requestCapabilityToken / getPageContentEl）
// ⚠ 安全红线：econ_prices.unit_price 及派生成本/毛利属 C 级商业机密，仅本地展示，绝不外发。
// ⚠ 单机·非实时：一切数值为按需静态读取，无轮询/流式。
// ============================================================

// ── econ.edit 会话级 token（8h reusable，与后端 OP_TTL_OVERRIDES 对齐）──
// 账套/条目/绑定的写操作为 admin-only 高频写场景：验证一次，停留期间复用。
// O4：econ.edit token 走 app.js 共享会话缓存；TTL 唯一真相源在后端，前端不自算过期。
async function ensureEconToken() {
  return acquireCapabilityToken('econ.edit', t('编辑价格账套/条目为高危操作，请再次输入密码（本次会话内仅需验证一次）'));
}

// ── 页面状态 ──
var _econTab = 'overview';     // overview / batch / energy / carbon / whatif / substitution / books / items
var _econTaskId = null;        // 当前核算任务
var _econActiveBookId = null;  // 当前选中的账套（价格明细面板）
var _econWhatIfFields = [];
var _econWhatIfOverrides = {};
var _econWhatIfTimer = null;
var _econWhatIfSeq = 0;
var _econWhatIfProcessCode = null; // X3：当前 What-if 任务对应工艺编码，供「转放大推演」携带上下文
var _econLastWhatIfPayload = null;
var _econLastWhatIfManifestId = null; // R2：仅保存本会话最近签封运行的来源 ID，用于派生重放。
var _econAltItemCode = null;
var _econAltSeq = 0;

// econ IPC 统一解包：{ok,data} 或裸值皆容错
function _econUnwrap(res) {
  // O4：token 失效 → 清 econ.edit 缓存，下次操作重新验证
  if (res && typeof res === 'object' && (res.errorCode === 'CAPABILITY_REQUIRED' || res.errorCode === 'CAPABILITY_EXPIRED')) clearCapabilityTokenCache('econ.edit');
  if (res && typeof res === 'object' && 'ok' in res) return res.ok ? (res.data != null ? res.data : true) : null;
  return res;
}
function _econErrMsg(res, fallback) {
  if (res && typeof res === 'object' && res.ok === false) return window.gwApiErr(res, fallback);
  return fallback;
}

var ECON_ITEM_TYPES = { raw: '原料', product: '产品', energy: '能源' };
var ECON_LINK_ROLES = { consume: '消耗量', output: '产出量' };

async function renderEconomicsCenter() {
  var el = getPageContentEl();
  if (!el) return;
  if (window.currentEconTaskId) _econTaskId = parseInt(String(window.currentEconTaskId), 10);
  var canManage = !window.isOperatorRole || !window.isOperatorRole();

  // G1：econ.advanced 控制进阶 Tab 显隐（无证=全显，有证按 features 白名单）
  var _econAdvanced = !window.featureVisible || window.featureVisible('econ.advanced');
  var tabs = [
    { id: 'overview', label: t('核算总览') },
    { id: 'batch', label: t('批次三账') },
    { id: 'energy', label: t('能耗成本') },
  ];
  if (_econAdvanced) {
    tabs.push({ id: 'carbon', label: t('碳排核算') });
    tabs.push({ id: 'whatif', label: t('What-if') });
    tabs.push({ id: 'substitution', label: t('原料替代') });
  } else if (['carbon', 'whatif', 'substitution'].indexOf(_econTab) !== -1) {
    _econTab = 'overview';
  }
  if (canManage) {
    tabs.push({ id: 'books', label: t('价格账套') });
    tabs.push({ id: 'items', label: t('条目与绑定') });
  } else if (_econTab === 'books' || _econTab === 'items') {
    _econTab = 'overview';
  }
  var tabBar = '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">';
  tabs.forEach(function (tb) {
    tabBar += '<button class="gw-btn' + (_econTab === tb.id ? ' primary' : '') + '" ' +
      gwAction('econ.switchTab', tb.id) + '>' + escapeHtml(tb.label) + '</button>';
  });
  tabBar += '<span style="flex:1"></span>' +
    '<span class="gw-tag tag-draft" style="display:inline-flex;align-items:center;gap:4px">' +
      icon('lock', { size: 12 }) + ' ' + escapeHtml(t('价格为本地机密，永不外发')) + '</span>' +
    '</div>';

  var body = '<div id="econTabBody" class="flex-1 overflow-auto p-4"></div>';
  el.innerHTML = '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' + tabBar + body + '</div></div>';

  if (_econTab === 'overview') await _econRenderOverview();
  else if (_econTab === 'batch') await _econRenderBatchAccounting();
  else if (_econTab === 'energy') await _econRenderEnergy();
  else if (_econTab === 'carbon') await _econRenderCarbon();
  else if (_econTab === 'whatif') await _econRenderWhatIf();
  else if (_econTab === 'substitution') await _econRenderSubstitution();
  else if (_econTab === 'books') await _econRenderBooks();
  else await _econRenderItems();
}

window._econSwitchTab = function (tab) {
  _econTab = tab;
  renderEconomicsCenter();
};

window.openEconCalc = function (taskId) {
  var tid = parseInt(String(taskId), 10);
  if (isFinite(tid)) {
    _econTaskId = tid;
    window.currentEconTaskId = tid;
    _econWhatIfOverrides = {};
  }
  _econTab = 'overview';
  switchPage('page-economics-center');
};

window.openEconWhatif = function (taskId) {
  var tid = parseInt(String(taskId), 10);
  if (isFinite(tid)) {
    _econTaskId = tid;
    window.currentEconTaskId = tid;
    _econWhatIfOverrides = {};
  }
  _econTab = 'whatif';
  switchPage('page-economics-center');
};

// ════════════════════════════════════════════════════════════════════════════
// Tab 0 · 核算总览（A1：毛利门面 + 快照）
// ════════════════════════════════════════════════════════════════════════════
async function _econLoadTasks() {
  try {
    var res = await window.api.task.list({ limit: 100, offset: 0 });
    var rows = res && res.tasks ? res.tasks : (Array.isArray(res) ? res : []);
    return rows || [];
  } catch (e) {
    return [];
  }
}

function _econTaskOptionLabel(task) {
  return (task.task_code || ('#' + task.id)) + ' · ' + (task.task_name || t('未命名任务'));
}

function _econTaskPickerHtml(tasks) {
  if (!tasks.length) return '';
  if (!_econTaskId || !tasks.some(function (task) { return task.id === _econTaskId; })) {
    _econTaskId = tasks[0].id;
    window.currentEconTaskId = _econTaskId;
  }
  var opts = tasks.map(function (task) {
    return '<option value="' + task.id + '"' + (task.id === _econTaskId ? ' selected' : '') + '>' +
      escapeHtml(_econTaskOptionLabel(task)) + '</option>';
  }).join('');
  return '<select class="gw-select" style="min-width:320px;max-width:520px" ' + gwAction.on('change', 'econ.selectCalcTask') + '>' + opts + '</select>';
}

window._econSelectCalcTask = function (value) {
  var tid = parseInt(String(value), 10);
  if (isFinite(tid)) {
    _econTaskId = tid;
    window.currentEconTaskId = tid;
    _econWhatIfOverrides = {};
  }
  renderEconomicsCenter();
};

window._econRefreshAnalysis = function () {
  renderEconomicsCenter();
};

function _econMoney(value, currency) {
  var n = parseFloat(String(value || 0));
  if (!isFinite(n)) n = 0;
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + escapeHtml(currency || 'CNY');
}

function _econQty(value) {
  var n = parseFloat(String(value || 0));
  if (!isFinite(n)) n = 0;
  return n.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

function _econShortHash(hash) {
  return (hash || '').slice(0, 12);
}

function _econJsArg(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ');
}

function _econBoundaryNotice() {
  return '<div class="gw-tag tag-warning" style="display:inline-flex;align-items:center;gap:6px">' +
    icon('alert', { size: 12 }) + ' ' +
    escapeHtml(t('工艺优化边际测算，不替代 ERP/财务正式利润核算')) +
  '</div>';
}

function _econKpiCard(label, valueHtml, subText, tagClass) {
  return '<div style="border:1px solid var(--border);border-radius:6px;padding:14px;background:var(--bg-secondary);min-width:0">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">' +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(label) + '</div>' +
      (tagClass ? '<span class="gw-tag ' + tagClass + '"><span class="dot"></span>' + escapeHtml(subText || '') + '</span>' : '') +
    '</div>' +
    '<div class="mono-num" style="font-size:calc(24px * var(--font-scale));font-weight:700;color:var(--text-primary);margin-top:10px;line-height:1.2">' + valueHtml + '</div>' +
    (!tagClass && subText ? '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin-top:8px">' + escapeHtml(subText) + '</div>' : '') +
  '</div>';
}

function _econLineRows(lines, currency, includeEnergyMeta) {
  if (!lines || !lines.length) {
    return '<tr><td colspan="' + (includeEnergyMeta ? 8 : 6) + '" class="gw-table-empty">' + escapeHtml(t('暂无可核算分项')) + '</td></tr>';
  }
  return lines.map(function (line) {
    // C2：来源徽标——经济页只有 task_id+field_code（拿不到逐值行 id），用复合键 task_field
    // 约定查血缘（见 evidence-drawer.js 文件头说明）；无匹配记录时抽屉走空态，不阻断展示。
    var _evidenceBadge = (window.EvidenceDrawer && line.field_code && _econTaskId)
      ? window.EvidenceDrawer.renderBadge({ entityType: 'task_field', entityId: _econTaskId + '::' + line.field_code, fieldCode: line.field_code })
      : '';
    return '<tr>' +
      '<td>' + escapeHtml(line.name || line.item_code || '—') + '</td>' +
      '<td class="mono text-xs">' + escapeHtml(line.field_code || '—') + ' ' + _evidenceBadge + '</td>' +
      (includeEnergyMeta ? '<td>' + escapeHtml(line.area_code || '—') + '</td><td>' + escapeHtml(line.node_code || '—') + '</td>' : '') +
      '<td class="mono-num" style="text-align:right">' + _econQty(line.qty) + '</td>' +
      '<td>' + escapeHtml(line.unit || '—') + '</td>' +
      '<td class="mono-num" style="text-align:right">' + _econMoney(line.unit_price, currency) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + _econMoney(line.cost, currency) + '</td>' +
    '</tr>';
  }).join('');
}

function _econCostTable(title, lines, currency, includeEnergyMeta) {
  var headers = '<th>' + t('条目') + '</th><th>' + t('字段编码') + '</th>' +
    (includeEnergyMeta ? '<th>' + t('装置区') + '</th><th>' + t('节点') + '</th>' : '') +
    '<th style="text-align:right">' + t('数量') + '</th><th>' + t('单位') + '</th>' +
    '<th style="text-align:right">' + t('单价') + '</th><th style="text-align:right">' + t('金额') + '</th>';
  return '<div style="margin-top:16px">' +
    '<div style="font-weight:600;margin-bottom:8px">' + escapeHtml(title) + '</div>' +
    '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      headers + '</tr></thead><tbody>' + _econLineRows(lines, currency, includeEnergyMeta) + '</tbody></table></div>' +
  '</div>';
}

// ── E2 · 成本结构可视化（SVG 瀑布图 + TopN 横条）──────────────────────────
function _econWaterfallSvg(revenue, rawCost, energyCost, margin) {
  var r = gwParseNum(revenue) || 0;
  var rc = gwParseNum(rawCost) || 0;
  var ec = gwParseNum(energyCost) || 0;
  var m = gwParseNum(margin) || (r - rc - ec);
  var maxVal = Math.max(r, Math.abs(m), 1);
  var SVG_H = 150, SVG_W = 320, BOTT = SVG_H - 22, BARW = 50, GAP = 14;
  var scale = (BOTT - 8) / maxVal;
  function bx(i) { return 10 + i * (BARW + GAP); }
  // Waterfall Y positions (SVG top=0, bottom=BOTT)
  var rev_top = BOTT - r * scale;
  var raw_top = rev_top, raw_bot = rev_top + rc * scale;
  var enrg_top = raw_bot, enrg_bot = raw_bot + ec * scale;
  var marg_top = m >= 0 ? BOTT - m * scale : BOTT;
  var marg_bot = m >= 0 ? BOTT : BOTT + Math.abs(m) * scale;
  var mColor = m >= 0 ? 'var(--success)' : 'var(--danger)';
  function bar(i, top, bot, color) {
    var h = Math.max(2, bot - top);
    return '<rect x="' + bx(i) + '" y="' + top.toFixed(1) + '" width="' + BARW + '" height="' + h.toFixed(1) + '" fill="' + color + '" rx="3" opacity="0.85"/>';
  }
  function conn(fromX, fromY, toX, toY) {
    return '<line x1="' + (fromX + BARW) + '" y1="' + fromY.toFixed(1) + '" x2="' + toX + '" y2="' + toY.toFixed(1) + '" stroke="var(--border)" stroke-dasharray="3 2"/>';
  }
  function lbl(i, text) {
    return '<text x="' + (bx(i) + BARW / 2) + '" y="' + (BOTT + 16) + '" text-anchor="middle" font-size="9" fill="var(--text-muted)">' + escapeHtml(text) + '</text>';
  }
  var bars = bar(0, rev_top, BOTT, 'var(--success)') +
    bar(1, raw_top, raw_bot, 'var(--danger)') +
    bar(2, enrg_top, enrg_bot, 'var(--warning)') +
    bar(3, marg_top, marg_bot, mColor);
  var conns = conn(bx(0), rev_top, bx(1), rev_top) +
    conn(bx(1), raw_bot, bx(2), enrg_top) +
    conn(bx(2), enrg_bot, bx(3), marg_bot);
  var lbls = lbl(0, t('收入')) + lbl(1, t('原料')) + lbl(2, t('能耗')) + lbl(3, t('毛利'));
  return '<svg width="' + SVG_W + '" height="' + SVG_H + '" viewBox="0 0 ' + SVG_W + ' ' + SVG_H + '" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<line x1="10" y1="' + BOTT + '" x2="' + (SVG_W - 8) + '" y2="' + BOTT + '" stroke="var(--border)"/>' +
    conns + bars + lbls +
  '</svg>';
}

function _econTopNBars(lines, currency, topN) {
  if (!lines || !lines.length) return '';
  var sorted = lines.slice().sort(function(a, b) { return (b.cost || 0) - (a.cost || 0); }).slice(0, topN || 5);
  var maxCost = sorted[0] ? (sorted[0].cost || 0) : 1;
  if (!maxCost) maxCost = 1;
  return '<div>' +
    sorted.map(function(line) {
      var pct = Math.max(4, Math.round((line.cost || 0) / maxCost * 100));
      return '<div style="margin-bottom:8px">' +
        '<div style="display:flex;justify-content:space-between;font-size:calc(11px * var(--font-scale));margin-bottom:3px">' +
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:60%">' + escapeHtml(line.name || line.item_code || '-') + '</span>' +
          '<span class="mono-num">' + _econMoney(line.cost, currency) + '</span>' +
        '</div>' +
        '<div style="height:7px;border-radius:4px;background:var(--surface-hover);overflow:hidden">' +
          '<div style="height:100%;width:' + pct + '%;border-radius:4px;background:var(--danger)"></div>' +
        '</div>' +
      '</div>';
    }).join('') +
  '</div>';
}

/**
 * @param {string[]} warnings 服务层中文成品串（旧字段，作回退）
 * @param {Array<{tpl:string,params:object}>} [items] V5.9-U5 结构化版本，有则用它翻译
 */
function _econWarningsHtml(warnings, items) {
  var texts = window.gwSvcMsgList(items, warnings || []);
  if (!texts || !texts.length) return '';
  return '<div style="margin-top:12px;border:1px solid var(--warning);border-radius:6px;padding:10px;background:var(--bg-secondary)">' +
    '<div style="font-weight:600;margin-bottom:6px;color:var(--warning)">' + escapeHtml(t('核算降级提示')) + '</div>' +
    '<ul style="margin:0;padding-left:18px;color:var(--text-secondary);line-height:1.7">' +
      texts.map(function (w) { return '<li>' + escapeHtml(w) + '</li>'; }).join('') +
    '</ul></div>';
}

// V5.9-U24：演示数据写入需要管理员能力；业务空态必须携带来源页，完成后原地刷新。
function _econDemoActions() {
  if (window._runtimeMode === 'PRODUCTION' || !currentUserInfo || currentUserInfo.role !== 'admin') return [];
  return [{
    label: t('打开演示数据向导'),
    onclick: "onboardingOpenFromEmpty('page-economics-center','economics')",
    variant: 'primary', icon: 'zap'
  }];
}

function _econSnapshotsHtml(rows, currency) {
  if (!rows || !rows.length) {
    return gwEmpty({ icon: 'archive', title: t('暂无核算快照'), desc: t('保存快照后可回看当时账套、成本、收入和毛利') });
  }
  var body = rows.map(function (row) {
    return '<tr>' +
      '<td class="mono">#' + row.id + '</td>' +
      '<td class="mono text-xs">' + escapeHtml(formatUtcDate(row.created_at)) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + _econMoney(row.product_revenue, currency) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + _econMoney(row.raw_cost + row.energy_cost, currency) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + _econMoney(row.gross_margin, currency) + '</td>' +
      '<td class="mono text-xs">' + escapeHtml(_econShortHash(row.sha256)) + '</td>' +
    '</tr>';
  }).join('');
  return '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
    '<th>ID</th><th>' + t('时间') + '</th><th style="text-align:right">' + t('收入') + '</th>' +
    '<th style="text-align:right">' + t('成本') + '</th><th style="text-align:right">' + t('毛利') + '</th><th>SHA256</th>' +
    '</tr></thead><tbody>' + body + '</tbody></table></div>';
}

async function _econRenderOverview() {
  var host = document.getElementById('econTabBody');
  if (!host) return;
  var tasks = await _econLoadTasks();
  if (!tasks.length) {
    host.innerHTML = gwEmptyState({
      icon: 'bar-chart-3',
      title: t('暂无可核算任务'),
      reason: t('需要先在任务中心录入任务数据才能进行经济核算'),
      actions: _econDemoActions().concat([
        { label: t('去任务中心'), onclick: "switchPage('page-task-center')", variant: 'outline' }
      ])
    });
    return;
  }

  var picker = _econTaskPickerHtml(tasks);
  var currentTask = tasks.filter(function (t) { return t.id === _econTaskId; })[0] || null;
  var processCode = currentTask ? (String(currentTask.process_code || '').trim()) : '';
  var calcRes = null, snaps = [], sceneSummary = null, demoSt = null, activeBook = null;
  try {
    var parallelRes = await Promise.all([
      window.api.econ.calcTask(_econTaskId),
      window.api.dashboard.sceneSummary(),
      window.api.demo ? window.api.demo.status() : Promise.resolve(null),
      window.api.econ.listBooks ? window.api.econ.listBooks() : Promise.resolve(null)
    ]);
    calcRes = parallelRes[0];
    var sc = parallelRes[1];
    sceneSummary = (sc && sc.ok && sc.data && sc.data.economics) ? sc.data.economics : null;
    var ds = parallelRes[2];
    demoSt = (ds && ds.ok && ds.data) ? ds.data : null;
    var booksArr = (parallelRes[3] && parallelRes[3].ok && parallelRes[3].data) ? parallelRes[3].data : [];
    activeBook = booksArr.filter(function(b) { return b.is_active; })[0] || null;
  } catch (e) { calcRes = null; }
  var isQuickBook = !!(activeBook && activeBook.name === '快速账套（估算）');
  var calc = _econUnwrap(calcRes);

  // 引导区：演示账套未激活时顶部横幅
  var guidanceHtml = '';
  if (demoSt && !demoSt.book_active) {
    guidanceHtml += '<div style="margin-bottom:12px">' + gwEmptyState({
      icon: 'zap',
      title: t('演示账套未激活，经济核算结果全为 0'),
      reason: t('载入演示数据后系统将自动激活价格账套，毛利数字立即可用'),
      actions: _econDemoActions()
    }) + '</div>';
  }
  if (sceneSummary) {
    var missingPrice = gwParseNum(sceneSummary.missing_price_count) || 0;
    var missingBind = gwParseNum(sceneSummary.missing_binding_count) || 0;
    if (missingPrice > 0 || missingBind > 0) {
      var actions = [];
      if (missingPrice > 0) actions.push({ label: t('去完善价格'), onclick: "_econSwitchTab('books')", variant: 'primary' });
      if (missingBind > 0) actions.push({ label: t('去配置绑定'), onclick: "_econSwitchTab('items')", variant: 'outline' });
      guidanceHtml = '<div style="margin-bottom:12px">' + gwEmptyState({
        icon: 'alert-circle',
        title: t('数据缺口影响核算精度'),
        reason: (missingPrice > 0 ? t('缺 {n} 项价格配置；', { n: missingPrice }) : '') + (missingBind > 0 ? t('缺 {n} 项字段绑定', { n: missingBind }) : ''),
        actions: actions
      }) + '</div>';
    }
  }

  if (!calc) {
    host.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' + picker +
      '<button class="gw-btn" ' + gwAction('econ.refreshAnalysis') + '>' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button></div>' +
      guidanceHtml +
      gwEmptyState({ icon: 'alert', title: t('核算失败'), reason: _econErrMsg(calcRes, t('无法读取经济核算结果')), actions: [] });
    return;
  }
  try { snaps = _econUnwrap(await window.api.econ.listSnapshots(_econTaskId, 20)) || []; } catch (e) { snaps = []; }

  var currency = calc.currency || 'CNY';
  var incompleteNotice = calc.status === 'draft_incomplete'
    ? '<div class="gw-card" style="padding:12px;margin-bottom:12px;border-color:var(--warning);color:var(--warning)"><div style="font-weight:600">' + escapeHtml(t('经济输入不完整：以下仅为草稿估算，不能作为正式毛利。')) + '</div><ul class="text-xs" style="margin:6px 0 0 18px">' + (calc.missing_inputs || []).map(function(x) {
        var label = x.field_label || (x.code === 'price_book' ? t('价格账套') : t('经济配置'));
        // V5.9-U5：metric_type 等仍是服务层中文，逐个过 t() 翻译（中文态原样返回）
        var detail = x.metric_type ? (label + '（' + t(x.metric_type) + (x.field_unit ? '，' + x.field_unit : '') + '）') : label;
        // reason/suggested_action 优先用结构化 tpl+params 翻译，旧数据回退中文串
        var reason = window.gwSvcMsg({ tpl: x.reason_tpl, params: x.reason_params }, x.reason) || t('数据不完整');
        var action = window.gwSvcMsg({ tpl: x.action_tpl }, x.suggested_action);
        return '<li>' + escapeHtml(detail + '：' + reason + (action ? '。' + action : '')) + '</li>';
      }).join('') + '</ul></div>'
    : '';
  var formalReady = calc.status === 'complete';
  var marginRate = calc.product_revenue ? (calc.gross_margin / calc.product_revenue * 100) : 0;
  var marginTag = calc.gross_margin >= 0 ? 'success' : 'danger';
  var marginRateText = (isFinite(marginRate) ? marginRate.toFixed(1) : '0.0') + '%';
  // 结论徽标
  var verdictHtml = '';
  if (!formalReady) verdictHtml = '<span class="gw-tag tag-warning" style="font-size:1em">' + t('草稿估算（不可判定）') + '</span>';
  else if (calc.gross_margin >= 0 && marginRate >= 15) verdictHtml = '<span class="gw-tag tag-success" style="font-size:1em">' + t('盈利健康') + '</span>';
  else if (calc.gross_margin >= 0) verdictHtml = '<span class="gw-tag tag-warning" style="font-size:1em">' + t('盈利偏薄') + '</span>';
  else verdictHtml = '<span class="gw-tag tag-danger" style="font-size:1em">' + t('毛利为负') + '</span>';

  host.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' + picker +
        '<button class="gw-btn" ' + gwAction('econ.refreshAnalysis') + '>' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button>' +
        '<button class="gw-btn primary" ' + gwAction('econ.saveSnapshot') + (formalReady ? '' : ' disabled title="' + escapeHtml(t('经济输入不完整，不能保存正式核算快照')) + '"') + '>' + icon('archive', { size: 12 }) + ' ' + t('保存核算快照') + '</button>' +
        (processCode ? '<button class="gw-btn" ' + gwAction('econ.showQuickSetup', processCode) + '>' + icon('zap', { size: 12 }) + ' ' + t('快速核算') + '</button>' : '') +
        (processCode ? '<button class="gw-btn" ' + gwAction('econ.launchOptimize', processCode) + (formalReady ? '' : ' disabled title="' + escapeHtml(t('经济输入不完整，不能进行正式经济寻优')) + '"') + '>' + icon('target', { size: 12 }) + ' ' + t('让系统找最优') + '</button>' : '') +
      '</div>' + _econBoundaryNotice() +
    '</div>' +
    '<div id="econOptimPanel"></div>' +
    '<div id="econQuickSetupPanel" style="display:none"></div>' +
      guidanceHtml + incompleteNotice +
    // 估算口径水印（H2：激活账套为快速账套时显示）
    (isQuickBook ? '<div class="gw-card" style="padding:10px 14px;border:1px solid var(--warning);margin-bottom:12px;display:flex;align-items:center;gap:10px">' +
      icon('alert-triangle', { size: 14, color: 'var(--warning)' }) +
      '<div style="flex:1">' +
        '<span class="gw-tag tag-warning" style="margin-right:8px">' + t('估算口径') + '</span>' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
          t('当前账套为快速估算账套，精度有限，仅供参考。如需精确核算，请在「价格账套」Tab 建立精确账套并激活。') +
        '</span>' +
      '</div>' +
    '</div>' : '') +
    // 毛利大数字 + 徽标（E1 驾驶舱核心）
    '<div class="gw-card" style="padding:16px;border:1px solid var(--border);margin-bottom:12px;display:flex;align-items:center;gap:16px">' +
      '<div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:4px">' + t('毛利') + ' · ' + escapeHtml(currency) + '</div>' +
        '<div class="mono-num" style="font-size:calc(28px * var(--font-scale));font-weight:800;line-height:1;color:' + (formalReady && calc.gross_margin >= 0 ? 'var(--success)' : 'var(--text-muted)') + '">' + (formalReady ? _econMoney(calc.gross_margin, currency) : t('草稿估算')) + '</div>' +
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin-top:4px">' + (formalReady ? (t('毛利率') + ' ' + marginRateText) : t('存在未计入项目，正式毛利不可判定')) + '</div>' +
      '</div>' +
      '<div style="display:flex;flex-direction:column;gap:6px">' + verdictHtml + '</div>' +
    '</div>' +
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px">' +
      _econKpiCard(t('产品收入'), _econMoney(calc.product_revenue, currency), t('按当前账套折算'), '') +
      _econKpiCard(t('原料成本'), _econMoney(calc.raw_cost, currency), t('原料消耗量 × 单价'), '') +
      _econKpiCard(t('能耗成本'), _econMoney(calc.energy_cost, currency), t('按装置分项可下钻'), '') +
    '</div>' +
    // E2：成本结构可视化（瀑布图 + 原料 TopN）
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px">' +
      '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
        '<div style="font-weight:600;font-size:calc(12px * var(--font-scale));margin-bottom:8px">' + t('成本结构瀑布') + '</div>' +
        _econWaterfallSvg(calc.product_revenue, calc.raw_cost, calc.energy_cost, calc.gross_margin) +
      '</div>' +
      '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
        '<div style="font-weight:600;font-size:calc(12px * var(--font-scale));margin-bottom:8px">' + t('原料成本 Top5') + '</div>' +
        (_econTopNBars(calc.raw_lines, currency, 5) || '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('暂无原料分项') + '</div>') +
      '</div>' +
    '</div>' +
    _econWarningsHtml(calc.warnings, calc.warning_items) +
    '<div style="display:grid;grid-template-columns:minmax(0,1.2fr) minmax(280px,0.8fr);gap:16px;margin-top:16px;align-items:start">' +
      '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' +
        _econCostTable(t('收入分项'), calc.product_lines, currency, false) +
        _econCostTable(t('原料成本分项'), calc.raw_lines, currency, false) +
        _econCostTable(t('能耗成本分项'), calc.energy_lines, currency, true) +
      '</div>' +
      '<div class="gw-card" style="padding:12px;border:1px solid var(--border);min-width:0">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">' +
          '<div style="font-weight:600">' + escapeHtml(t('核算快照')) + '</div>' +
          '<span class="gw-tag tag-draft">' + escapeHtml(t('本地留痕')) + '</span>' +
        '</div>' +
        _econSnapshotsHtml(snaps, currency) +
      '</div>' +
    '</div>';
}

// ── H2：快速核算向导 ──────────────────────────────────────────────────────────
function _econQuickSetupCardHtml(processCode) {
  return '<div class="gw-card" style="padding:16px;border:1px solid var(--border);margin-bottom:12px">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">' +
      '<div>' +
        '<span style="font-weight:600">' + icon('zap', { size: 14 }) + ' ' + t('快速核算') + '</span>' +
        '<span class="gw-tag tag-draft" style="margin-left:8px">' + t('估算口径') + '</span>' +
      '</div>' +
      '<button class="gw-btn" ' + gwAction('econ.hideQuickSetupPanel') + '>' + t('收起') + '</button>' +
    '</div>' +
    '<p style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:12px">' +
      t('输入 5 个关键价格，系统自动建立估算账套并重算毛利。精确核算请在「价格账套」Tab 配置完整条目。') +
    '</p>' +
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:12px">' +
      '<div class="form-group"><label class="form-label">' + t('产品单价') + t(' (CNY/单位)') + ' <span style="color:var(--danger)">*</span></label>' +
        '<input class="form-input" id="qsProductPrice" type="number" min="0" step="any" placeholder="e.g. 5000"></div>' +
      '<div class="form-group"><label class="form-label">' + t('主原料单价') + t(' (CNY/单位)') + ' <span style="color:var(--danger)">*</span></label>' +
        '<input class="form-input" id="qsRawPrice" type="number" min="0" step="any" placeholder="e.g. 3000"></div>' +
      '<div class="form-group"><label class="form-label">' + t('电价') + ' (CNY/kWh) <span style="color:var(--danger)">*</span></label>' +
        '<input class="form-input" id="qsElecPrice" type="number" min="0" step="any" placeholder="e.g. 0.65"></div>' +
      '<div class="form-group"><label class="form-label">' + t('蒸汽价格') + ' (CNY/t) <span style="color:var(--danger)">*</span></label>' +
        '<input class="form-input" id="qsSteamPrice" type="number" min="0" step="any" placeholder="e.g. 180"></div>' +
      '<div class="form-group"><label class="form-label">' + t('燃料气价格') + ' (CNY/Nm³) <span style="color:var(--text-muted)">' + t('可选') + '</span></label>' +
        '<input class="form-input" id="qsGasPrice" type="number" min="0" step="any" placeholder="e.g. 3.5"></div>' +
    '</div>' +
    '<div style="display:flex;gap:8px">' +
      '<button id="qsSubmitBtn" class="gw-btn primary" ' + gwAction('econ.submitQuickSetup', processCode) + '>' + icon('check', { size: 12 }) + ' ' + t('建立估算账套并激活') + '</button>' +
      '<button class="gw-btn" ' + gwAction('econ.hideQuickSetupPanel') + '>' + t('取消') + '</button>' +
    '</div>' +
  '</div>';
}

window._econShowQuickSetup = function(processCode) {
  var panel = document.getElementById('econQuickSetupPanel');
  if (!panel) return;
  if (panel.style.display !== 'none') { panel.style.display = 'none'; return; } // toggle
  panel.innerHTML = _econQuickSetupCardHtml(processCode);
  panel.style.display = 'block';
};

window._econSubmitQuickSetup = async function(processCode) {
  var productPrice     = parseFloat((document.getElementById('qsProductPrice') || {}).value || '');
  var rawPrice         = parseFloat((document.getElementById('qsRawPrice') || {}).value || '');
  var elecPrice        = parseFloat((document.getElementById('qsElecPrice') || {}).value || '');
  var steamPrice       = parseFloat((document.getElementById('qsSteamPrice') || {}).value || '');
  var gasPriceRaw      = ((document.getElementById('qsGasPrice') || {}).value || '').trim();
  var gasPrice         = gasPriceRaw !== '' ? parseFloat(gasPriceRaw) : null;

  if (!isFinite(productPrice) || productPrice < 0) { showToast(t('产品单价必须是非负数'), 'error'); return; }
  if (!isFinite(rawPrice)     || rawPrice < 0)     { showToast(t('主原料单价必须是非负数'), 'error'); return; }
  if (!isFinite(elecPrice)    || elecPrice < 0)    { showToast(t('电价必须是非负数'), 'error'); return; }
  if (!isFinite(steamPrice)   || steamPrice < 0)   { showToast(t('蒸汽价格必须是非负数'), 'error'); return; }
  if (gasPrice !== null && (!isFinite(gasPrice) || gasPrice < 0)) { showToast(t('燃料气价格必须是非负数'), 'error'); return; }

  var btn = document.getElementById('qsSubmitBtn');
  if (btn) { btn.disabled = true; btn.textContent = t('处理中…'); }

  var params = {
    process_code: processCode,
    product_price: productPrice,
    main_raw_price: rawPrice,
    electricity_price: elecPrice,
    steam_price: steamPrice,
  };
  if (gasPrice !== null) params.gas_price = gasPrice;

  // 步骤 1：quickSetup（建/更新快速账套）
  var setupRes = await window.withCapability(
    'econ.edit',
    t('建立快速估算账套需要二次验证'),
    function(tok) { return window.api.econ.quickSetup(params, tok); }
  );
  if (setupRes === null) { if (btn) { btn.disabled = false; btn.innerHTML = icon('check', { size: 12 }) + ' ' + t('建立估算账套并激活'); } return; }
  var setupData = _econUnwrap(setupRes);
  if (!setupData) { showToast(_econErrMsg(setupRes, t('快速账套建立失败')), 'error'); if (btn) { btn.disabled = false; btn.innerHTML = icon('check', { size: 12 }) + ' ' + t('建立估算账套并激活'); } return; }

  // 步骤 2：激活账套
  var activateRes = await window.withCapability(
    'econ.edit',
    t('激活账套需要二次验证'),
    function(tok) { return window.api.econ.activateBook(setupData.book_id, tok); }
  );
  if (activateRes === null) { showToast(t('账套已建立，激活已取消，可在「价格账套」Tab 手动激活'), 'warning'); renderEconomicsCenter(); return; }
  if (!_econUnwrap(activateRes)) { showToast(_econErrMsg(activateRes, t('账套激活失败')), 'error'); renderEconomicsCenter(); return; }

  // 成功：汇报缺口并刷新
  var realGaps = (setupData.gaps || []).filter(function(g) { return g.source === 'missing'; });
  var defaultGaps = (setupData.gaps || []).filter(function(g) { return g.source === 'existing_default'; });
  var msg = t('快速账套已激活！');
  if (realGaps.length > 0) msg += ' ' + t('{n} 项价格缺口（将按 0 核算）', { n: realGaps.length });
  if (defaultGaps.length > 0) msg += ' ' + t('{m} 项使用已有缺省价', { m: defaultGaps.length });
  showToast(msg, realGaps.length > 0 ? 'warning' : 'success');
  renderEconomicsCenter();
};

window._econSaveSnapshot = async function () {
  if (!_econTaskId) { showToast(t('请选择任务'), 'error'); return; }
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  var res = await window.api.econ.snapshot(_econTaskId, null, tok);
  var data = _econUnwrap(res);
  if (!data) { showToast(_econErrMsg(res, t('保存快照失败')), 'error'); return; }
  showToast(t('核算快照已保存'), 'success');
  renderEconomicsCenter();
};

// ── E5：自动寻优 ──────────────────────────────────────────────────────────
window._econLaunchOptimize = async function (processCode) {
  var panel = document.getElementById('econOptimPanel');
  if (!panel) return;
  if (!processCode) {
    showToast(t('当前任务未绑定工艺，无法寻优'), 'error');
    return;
  }
  panel.innerHTML = '<div style="border:1px solid var(--border);border-radius:6px;padding:14px;margin-bottom:12px;background:var(--bg-secondary)">' +
    '<div style="color:var(--text-muted);font-size:calc(13px * var(--font-scale))">' + escapeHtml(t('提交中…')) + '</div></div>';
  var res = null;
  try { res = await window.api.econ.optimizeSubmit({ process_code: processCode, targetMetric: 'profit' }); } catch (e) { res = null; }
  var data = res && res.ok ? res.data : null;
  if (!data) {
    var errCode = res && res.errorCode;
    var errMsg = errCode === 'INVALID_PARAM' ? t('工艺或经济系数配置不完整，无法提交寻优') :
      (errCode === 'OPTIMIZE_FAILED' ? t('寻优提交失败，请检查本地模型是否已训练') :
        _econErrMsg(res, t('提交寻优失败')));
    panel.innerHTML = '<div style="border:1px solid var(--color-status-critical);border-radius:6px;padding:14px;margin-bottom:12px;color:var(--color-status-critical)">' +
      escapeHtml(errMsg) + '</div>';
    return;
  }
  panel.innerHTML = _econOptimPanelHtml(data.job_id, processCode, null);
};

window._econRefreshOptimStatus = async function (processCode) {
  var panel = document.getElementById('econOptimPanel');
  if (!panel) return;
  var statusBox = panel.querySelector('[data-optim-status]');
  if (statusBox) statusBox.textContent = t('查询中…');
  var res = null;
  try { res = await window.api.ml.reverseInferStatus(processCode); } catch (e) { /* 查询失败时维持空状态，不阻断面板 */ res = null; }
  var status = res && res.ok ? res.data : null;
  var jobIdEl = panel.querySelector('[data-optim-job]');
  var jobId = jobIdEl ? jobIdEl.getAttribute('data-optim-job') : null;
  panel.innerHTML = _econOptimPanelHtml(jobId, processCode, status);
};

function _econOptimPanelHtml(jobId, processCode, status) {
  var statusHtml = '';
  if (status) {
    var st = status.status || 'unknown';
    var stTag = st === 'done' || st === 'completed' ? 'success' : (st === 'failed' || st === 'error' ? 'danger' : 'warning');
    var stLabel = st === 'done' || st === 'completed' ? t('已完成') :
      (st === 'failed' || st === 'error' ? t('失败') :
        (st === 'running' ? t('运行中') : t('排队中')));
    statusHtml =
      '<div style="display:flex;align-items:flex-start;gap:12px;margin-top:8px;flex-wrap:wrap">' +
        '<div>' +
          '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:2px">' + escapeHtml(t('当前状态')) + '</div>' +
          '<span class="gw-tag ' + stTag + '" data-optim-status>' + escapeHtml(stLabel) + '</span>' +
        '</div>' +
        (status.best_params && Object.keys(status.best_params).length ?
          '<div><div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:2px">' + escapeHtml(t('最优参数（Top5）')) + '</div>' +
          Object.entries(status.best_params).slice(0, 5).map(function (e) {
            return '<div class="mono-num" style="font-size:calc(12px * var(--font-scale))">' + escapeHtml(e[0] + ': ' + gwParseNum(e[1])) + '</div>';
          }).join('') + '</div>' : '') +
        (typeof status.best_profit === 'number' ?
          '<div><div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:2px">' + escapeHtml(t('预期毛利改善')) + '</div>' +
          '<div class="mono-num" style="font-size:calc(16px * var(--font-scale));font-weight:700;color:var(--color-status-success)">' + escapeHtml(String(gwParseNum(status.best_profit))) + '</div></div>' : '') +
      '</div>';
  }
  return '<div style="border:1px solid var(--border);border-radius:6px;padding:14px;margin-bottom:12px;background:var(--bg-secondary)">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">' +
      '<div style="font-weight:600">' + escapeHtml(t('自动寻优')) + '</div>' +
      '<div style="display:flex;gap:6px">' +
        '<button class="gw-btn" ' + gwAction('econ.refreshOptimStatus', processCode) + '>' + icon('refresh', { size: 12 }) + ' ' + t('刷新进度') + '</button>' +
        '<button class="gw-btn" ' + gwAction('econ.clearOptimPanel') + '>' + icon('x', { size: 12 }) + '</button>' +
      '</div>' +
    '</div>' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' +
      escapeHtml(t('任务已提交，寻优在本地后台运行。手动刷新查询进度，无自动轮询。')) +
    '</div>' +
    (jobId ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:4px" data-optim-job="' + escapeHtml(String(jobId)) + '">' + escapeHtml(t('Job ID: ') + jobId) + '</div>' : '') +
    statusHtml +
  '</div>';
}

// ════════════════════════════════════════════════════════════════════════════
// Tab J2 · 批次三账（最小科目：主原料、主要能耗、主产品；不替代 ERP）
async function _econRenderBatchAccounting() {
  var host = document.getElementById('econTabBody');
  if (!host) return;
  var tasks = await _econLoadTasks();
  var picker = _econTaskPickerHtml(tasks);
  if (!_econTaskId) { host.innerHTML = gwEmptyState({ icon: 'box', title: t('暂无可核算任务'), reason: t('请先创建并录入任务数据'), actions: [] }); return; }
  var runsRes = null;
  try { runsRes = await window.api.econ.listBatchRuns(_econTaskId); } catch (e) { runsRes = null; }
  var runs = _econUnwrap(runsRes) || [];
  var rows = runs.map(function (r) {
    var snap = {}; try { snap = JSON.parse(r.calculation_snapshot_json || '{}'); } catch (e) { /* 历史/损坏快照仅按空声明展示，绝不阻断账别区分。 */ }
    var missing = (snap.missing_declarations || []).length;
    return '<tr><td><span class="gw-tag ' + (r.calculation_type === 'ACTUAL' ? 'tag-success' : (r.calculation_type === 'SCENARIO' ? 'tag-warning' : 'tag-draft')) + '">' + escapeHtml(r.calculation_type) + '</span></td>' +
      '<td>' + escapeHtml(r.status === 'COMPLETE' ? t('最小科目齐全') : t('缺项已声明')) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + _econMoney(r.raw_cost, 'CNY') + '</td><td class="mono-num" style="text-align:right">' + _econMoney(r.energy_cost, 'CNY') + '</td><td class="mono-num" style="text-align:right">' + _econMoney(r.product_revenue, 'CNY') + '</td><td class="mono-num" style="text-align:right">' + _econMoney(r.contribution_margin, 'CNY') + '</td><td>' + escapeHtml(missing ? t('{n} 项缺项', { n: missing }) : t('无')) + '</td><td class="text-xs">' + escapeHtml(formatUtcDate(r.created_at)) + '</td><td><button class="gw-btn sm" ' + gwAction('econ.openBatchRunTrace', r.id) + '>' + escapeHtml(t('逐行追溯')) + '</button></td></tr>';
  }).join('') || '<tr><td colspan="9" class="gw-table-empty">' + escapeHtml(t('尚未生成批次三账')) + '</td></tr>';
  host.innerHTML = '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px">' + picker +
    '<button class="gw-btn primary" ' + gwAction('econ.createBatchRun', 'ACTUAL') + '>' + icon('receipt', { size: 13 }) + ' ' + escapeHtml(t('生成 ACTUAL 账')) + '</button>' +
    '<button class="gw-btn" ' + gwAction('econ.createBatchRun', 'ESTIMATED') + '>' + escapeHtml(t('生成 ESTIMATED 账')) + '</button></div>' +
    '<div class="gw-card" style="padding:12px;margin-bottom:12px"><div style="font-weight:600;margin-bottom:8px">' + escapeHtml(t('最高采购价反推')) + '</div><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><input id="econBreakEvenItem" class="gw-input" placeholder="raw item_code"><input id="econBreakEvenRate" class="gw-input" type="number" min="0" max="99.99" step="0.01" value="0" placeholder="%"><button class="gw-btn" ' + gwAction('econ.breakEvenPurchasePrice') + '>' + escapeHtml(t('计算最高采购价')) + '</button></div><div id="econBreakEvenResult" class="text-xs" style="margin-top:8px;color:var(--text-secondary)">' + escapeHtml(t('只使用已完成且通过量纲门的真实核算行；输入不足会列出原因，不生成伪造上限。')) + '</div></div>' +
    '<div class="gw-card" style="padding:12px;margin-bottom:12px"><div style="font-weight:600;margin-bottom:8px">' + escapeHtml(t('SCENARIO 情景账')) + '</div><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><input id="econScenarioField" class="gw-input" placeholder="field_code"><input id="econScenarioValue" class="gw-input" type="number" step="any" placeholder="value"><button class="gw-btn" ' + gwAction('econ.createBatchRun', 'SCENARIO') + '>' + escapeHtml(t('生成 SCENARIO 账')) + '</button></div><div class="text-xs text-gray-500" style="margin-top:6px">' + escapeHtml(t('情景账必须明确覆盖一个工艺字段；三账在库中强制标记，不能互相冒充。')) + '</div></div>' +
    '<div class="gw-card" style="padding:12px;margin-bottom:12px">' + escapeHtml(t('口径：仅主原料成本、主要能耗、主产品收入；边际贡献=主产品收入−主原料成本−主要能耗。缺项和未纳入科目将显式声明，本页不追八项全算，也不替代 ERP/财务正式利润核算。')) + '</div>' +
    '<div class="table-wrapper overflow-auto"><table class="gw-table w-full"><thead><tr><th>' + t('账别') + '</th><th>' + t('状态') + '</th><th>' + t('主原料') + '</th><th>' + t('主要能耗') + '</th><th>' + t('主产品收入') + '</th><th>' + t('边际贡献') + '</th><th>' + t('缺项') + '</th><th>' + t('生成时间') + '</th><th>' + t('证据') + '</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
}

window._econOpenBatchRunTrace = async function (runId) {
  var response = await window.api.econ.getBatchRunTrace(runId);
  var trace = _econUnwrap(response);
  if (!trace) { showToast(_econErrMsg(response, t('经济明细追溯失败')), 'error'); return; }
  var lineRows = (trace.lines || []).map(function (line) {
    return '<tr><td>' + escapeHtml(line.line_type || '') + '</td><td>' + escapeHtml(line.item_code || '') + '</td>' +
      '<td class="mono-num">' + escapeHtml(line.quantity == null ? '—' : String(line.quantity)) + ' ' + escapeHtml(line.quantity_unit || '') + '</td>' +
      '<td class="mono-num">' + escapeHtml(line.unit_price == null ? t('按权限隐藏') : String(line.unit_price)) + '</td>' +
      '<td class="mono-num">' + escapeHtml(line.amount == null ? t('按权限隐藏') : String(line.amount)) + '</td>' +
      '<td>' + escapeHtml(line.quantity_trace_status || '') + '</td><td>' + escapeHtml(line.formula_name ? (line.formula_name + ' v' + line.formula_version) : t('直接数量')) + '</td></tr>';
  }).join('');
  gwDrawer({
    title: t('经济运行逐行追溯'),
    subtitle: runId,
    icon: 'receipt',
    width: '760px',
    body: '<div class="gw-card" style="padding:10px;margin-bottom:8px">' + escapeHtml(t('价格快照封签：')) + '<span class="mono-num">' + escapeHtml(trace.run.price_snapshot_sha256 || '—') + '</span></div>' +
      '<div class="table-wrapper"><table class="gw-table w-full"><thead><tr><th>' + t('科目') + '</th><th>item_code</th><th class="col-num">' + t('数量') + '</th><th class="col-num">' + t('单价') + '</th><th class="col-num">' + t('金额') + '</th><th>' + t('数量证据') + '</th><th>' + t('转换公式') + '</th></tr></thead><tbody>' + lineRows + '</tbody></table></div>',
  });
};

window._econCreateBatchRun = async function (type) {
  if (!_econTaskId) return;
  var input = { task_id: _econTaskId, calculation_type: type };
  if (type === 'SCENARIO') {
    var field = ((document.getElementById('econScenarioField') || {}).value || '').trim();
    var value = parseFloat((document.getElementById('econScenarioValue') || {}).value);
    if (!field || !isFinite(value)) { showToast(t('请填写情景字段编码和数值'), 'warning'); return; }
    input.overrides = {}; input.overrides[field] = value;
  }
  var token = await ensureEconToken();
  if (!token) return;
  var res = await window.api.econ.createBatchRun(input, token);
  if (!_econUnwrap(res)) { showToast(_econErrMsg(res, t('批次核算保存失败')), 'error'); return; }
  showToast(t('批次三账已生成，缺项已随账显式声明'), 'success');
  _econRenderBatchAccounting();
};

window._econBreakEvenPurchasePrice = async function () {
  if (!_econTaskId) return;
  var itemCode = ((document.getElementById('econBreakEvenItem') || {}).value || '').trim();
  var percent = parseFloat((document.getElementById('econBreakEvenRate') || {}).value);
  var host = document.getElementById('econBreakEvenResult');
  if (!itemCode || !isFinite(percent) || percent < 0 || percent >= 100) { showToast(t('请填写原料条目编码和 0–99.99 的目标利润率'), 'warning'); return; }
  var response = await window.api.econ.breakEvenPurchasePrice({ task_id: _econTaskId, raw_item_code: itemCode, target_margin_rate: percent / 100 });
  var result = _econUnwrap(response);
  if (!result) { showToast(_econErrMsg(response, t('最高采购价反推失败')), 'error'); return; }
  if (!host) return;
  if (result.state !== 'CALCULATED') {
    var reasons = (result.declarations || []).map(function (x) { return x.reason; }).join('；');
    host.textContent = t('输入不足：') + reasons;
    return;
  }
  host.textContent = t('最高采购单价：') + _econMoney(result.max_unit_price, result.currency) + ' / ' + (result.quantity_unit || '-') +
    (result.feasible ? '' : ' · ' + t('在当前其他成本下该目标利润率不可达（上限为负）'));
};

// Tab 0b · 能耗成本（A2 UI 消费既有 IPC）
// ════════════════════════════════════════════════════════════════════════════
async function _econRenderEnergy() {
  var host = document.getElementById('econTabBody');
  if (!host) return;
  var tasks = await _econLoadTasks();
  if (!tasks.length) {
    host.innerHTML = gwEmpty({ icon: 'list', title: t('暂无可核算任务'), desc: t('先在分析任务中心创建并录入任务数据') });
    return;
  }
  var picker = _econTaskPickerHtml(tasks);
  var calcRes = null, byAreaRes = null;
  try { calcRes = await window.api.econ.calcTask(_econTaskId); } catch (e) { calcRes = null; }
  try { byAreaRes = await window.api.econ.energyByArea(_econTaskId); } catch (e) { byAreaRes = null; }
  var calc = _econUnwrap(calcRes);
  var byArea = _econUnwrap(byAreaRes) || [];
  if (!calc) {
    host.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' + picker +
      '<button class="gw-btn" ' + gwAction('econ.refreshAnalysis') + '>' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button></div>' +
      gwEmpty({ icon: 'alert', title: t('核算失败'), desc: _econErrMsg(calcRes, t('无法读取经济核算结果')) });
    return;
  }
  var currency = calc.currency || 'CNY';
  var maxCost = byArea.reduce(function (m, row) { return Math.max(m, row.cost || 0); }, 0);
  var areaRows = byArea.length ? byArea.map(function (row) {
    var pct = maxCost > 0 ? Math.max(4, Math.round((row.cost || 0) / maxCost * 100)) : 0;
    return '<tr><td>' + escapeHtml(row.area_code || t('未归属装置区')) + '</td>' +
      '<td style="min-width:160px"><div style="height:8px;border-radius:4px;background:var(--bg-tertiary);overflow:hidden">' +
        '<div style="height:8px;width:' + pct + '%;background:var(--accent)"></div></div></td>' +
      '<td class="mono-num" style="text-align:right">' + _econMoney(row.cost, currency) + '</td></tr>';
  }).join('') : '<tr><td colspan="3" class="gw-table-empty">' + escapeHtml(t('暂无能耗分项')) + '</td></tr>';

  host.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' + picker +
        '<button class="gw-btn" ' + gwAction('econ.refreshAnalysis') + '>' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button>' +
      '</div>' + _econBoundaryNotice() +
    '</div>' +
    '<div style="display:grid;grid-template-columns:minmax(260px,0.8fr) minmax(0,1.2fr);gap:16px;align-items:start">' +
      '<div class="gw-card" style="padding:12px;border:1px solid var(--border)">' +
        '<div style="font-weight:600;margin-bottom:8px">' + escapeHtml(t('装置区能耗成本')) + '</div>' +
        '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
          '<th>' + t('装置区') + '</th><th>' + t('占比') + '</th><th style="text-align:right">' + t('成本') + '</th>' +
        '</tr></thead><tbody>' + areaRows + '</tbody></table></div>' +
      '</div>' +
      '<div class="gw-card" style="padding:14px;border:1px solid var(--border)">' + _econCostTable(t('能耗分项明细'), calc.energy_lines, currency, true) + _econWarningsHtml(calc.warnings, calc.warning_items) + '</div>' +
    '</div>';
}

// ════════════════════════════════════════════════════════════════════════════
// Tab 0c · 碳排核算（A8）
// ════════════════════════════════════════════════════════════════════════════
async function _econRenderCarbon() {
  var host = document.getElementById('econTabBody');
  if (!host) return;
  var canManage = !window.isOperatorRole || !window.isOperatorRole();
  var tasks = await _econLoadTasks();
  if (!tasks.length) {
    host.innerHTML = gwEmpty({ icon: 'list', title: t('暂无可核算任务'), desc: t('先在分析任务中心创建并录入任务数据') });
    return;
  }
  var picker = _econTaskPickerHtml(tasks);
  var carbonRes = null, factorRes = null;
  try { carbonRes = await window.api.econ.carbonTask(_econTaskId); } catch (e) { carbonRes = null; }
  try { factorRes = await window.api.econ.listCarbonFactors(); } catch (e) { factorRes = null; }
  var carbon = _econUnwrap(carbonRes);
  var factors = _econUnwrap(factorRes) || [];
  if (!carbon) {
    host.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' + picker +
      '<button class="gw-btn" ' + gwAction('econ.refreshAnalysis') + '>' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button></div>' +
      gwEmpty({ icon: 'leaf', title: t('碳排核算失败'), desc: _econErrMsg(carbonRes, t('无法读取碳排核算结果')) });
    return;
  }
  var maxKg = (carbon.lines || []).reduce(function(m, line) { return Math.max(m, line.kgCo2 || 0); }, 0);
  var lineRows = (carbon.lines || []).length ? carbon.lines.map(function(line) {
    var pct = maxKg > 0 ? Math.max(4, Math.round((line.kgCo2 || 0) / maxKg * 100)) : 0;
    return '<tr>' +
      '<td>' + escapeHtml(line.name || line.energy_type || '-') + '</td>' +
      '<td class="mono text-xs">' + escapeHtml(line.field_code || '-') + '</td>' +
      '<td class="mono-num" style="text-align:right">' + _econQty(line.qty) + '</td>' +
      '<td>' + escapeHtml(line.unit || '-') + '</td>' +
      '<td class="mono-num" style="text-align:right">' + (line.factor_kgco2_per_unit == null ? '-' : escapeHtml(String(line.factor_kgco2_per_unit))) + '</td>' +
      '<td style="min-width:160px"><div style="height:8px;border-radius:4px;background:var(--bg-tertiary);overflow:hidden"><div style="height:8px;width:' + pct + '%;background:var(--accent)"></div></div></td>' +
      '<td class="mono-num" style="text-align:right">' + _econQty(line.kgCo2) + '</td>' +
    '</tr>';
  }).join('') : '<tr><td colspan="7" class="gw-table-empty">' + escapeHtml(t('暂无能耗分项')) + '</td></tr>';

  host.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' + picker +
        '<button class="gw-btn" ' + gwAction('econ.refreshAnalysis') + '>' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button>' +
      '</div>' + _econBoundaryNotice() +
    '</div>' +
    '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:14px">' +
      _econKpiCard(t('总碳排'), '<span>' + _econQty(carbon.totalKgCo2) + '</span>', 'kg CO2e', '') +
      _econKpiCard(t('折合吨碳排'), '<span>' + _econQty(carbon.totalTonCo2) + '</span>', 't CO2e', '') +
      _econKpiCard(t('碳排分项数'), '<span>' + String((carbon.lines || []).length) + '</span>', t('按能源条目'), '') +
    '</div>' +
    '<div style="display:grid;grid-template-columns:minmax(0,1.4fr) minmax(320px,0.8fr);gap:16px;align-items:start">' +
      '<div class="gw-card" style="padding:12px;border:1px solid var(--border)">' +
        '<div style="font-weight:600;margin-bottom:8px">' + escapeHtml(t('分能源碳排明细')) + '</div>' +
        '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
          '<th>' + t('能源') + '</th><th>' + t('字段编码') + '</th><th style="text-align:right">' + t('数量') + '</th><th>' + t('单位') + '</th>' +
          '<th style="text-align:right">' + t('因子') + '</th><th>' + t('占比') + '</th><th style="text-align:right">kg CO2e</th>' +
        '</tr></thead><tbody>' + lineRows + '</tbody></table></div>' +
        _econWarningsHtml(carbon.warnings, carbon.warning_items) +
      '</div>' +
      _econCarbonFactorsHtml(factors, canManage) +
    '</div>';
}

function _econCarbonFactorsHtml(factors, canManage) {
  var rows = factors.length ? factors.map(function(f) {
    return '<tr>' +
      '<td class="mono-num">' + escapeHtml(f.energy_type || '-') + '</td>' +
      '<td class="mono-num" style="text-align:right">' + escapeHtml(String(f.factor_kgco2_per_unit)) + '</td>' +
      '<td>' + escapeHtml(f.unit || '-') + '</td>' +
      '<td>' + escapeHtml(f.source || '-') + '</td>' +
      '<td style="text-align:right">' + (canManage ? '<button class="gw-btn-outline" ' + gwAction('econ.showCarbonFactorModal', f.energy_type) + '>' + icon('edit-3', { size: 12 }) + '</button> ' +
        '<button class="gw-btn-outline" ' + gwAction('econ.deleteCarbonFactor', f.energy_type) + '>' + icon('trash', { size: 12 }) + '</button>' : '-') + '</td>' +
    '</tr>';
  }).join('') : '<tr><td colspan="5" class="gw-table-empty">' + escapeHtml(t('暂无碳排因子')) + '</td></tr>';
  return '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary)">' +
    '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">' +
      '<div style="font-weight:600">' + escapeHtml(t('碳排因子')) + '</div><span style="flex:1"></span>' +
      (canManage ? '<button class="gw-btn primary" ' + gwAction('econ.showCarbonFactorModal') + '>' + icon('plus', { size: 12 }) + ' ' + t('新增因子') + '</button>' : '') +
    '</div>' +
    '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>' + t('能源类型') + '</th><th style="text-align:right">kg CO2e/unit</th><th>' + t('单位') + '</th><th>' + t('来源') + '</th><th style="text-align:right">' + t('操作') + '</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
  '</div>';
}

var _ECON_ENERGY_TYPES = [
  { value: 'electricity', label: t('电力') },
  { value: 'natural_gas', label: t('天然气') },
  { value: 'steam_hp', label: t('高压蒸汽') },
  { value: 'steam_mp', label: t('中压蒸汽') },
  { value: 'steam_lp', label: t('低压蒸汽') },
  { value: 'diesel', label: t('柴油') },
  { value: 'coal', label: t('原煤') },
  { value: 'lpg', label: t('液化气') },
];

var _ECON_ENERGY_UNITS = ['kWh', 'MWh', 'GJ', 'MJ', 'Nm3', 't', 'kg', 'L'];

window._econShowCarbonFactorModal = async function(energyType) {
  var factors = [];
  try { factors = _econUnwrap(await window.api.econ.listCarbonFactors()) || []; } catch (e) { factors = []; }
  var row = energyType ? factors.find(function(f) { return f.energy_type === energyType; }) : null;
  var existingTypes = factors.map(function(f) { return f.energy_type; });
  var builtinOpts = _ECON_ENERGY_TYPES.filter(function(e) {
    return !existingTypes.includes(e.value) || (row && row.energy_type === e.value);
  }).map(function(e) {
    return '<option value="' + escapeHtml(e.value) + '"' + ((row && row.energy_type === e.value) ? ' selected' : '') + '>' + escapeHtml(e.label) + ' (' + escapeHtml(e.value) + ')</option>';
  }).join('');
  var energyTypeInput = row
    ? '<input id="cfEnergyType" class="form-input" value="' + escapeHtml(row.energy_type) + '" disabled>'
    : '<select id="cfEnergyType" class="form-select">' + builtinOpts +
        factors.filter(function(f) { return !_ECON_ENERGY_TYPES.some(function(e) { return e.value === f.energy_type; }); }).map(function(f) {
          return '<option value="' + escapeHtml(f.energy_type) + '">' + escapeHtml(f.energy_type) + '</option>';
        }).join('') +
      '</select>';
  var unitDatalist = '<datalist id="cfUnitList">' + _ECON_ENERGY_UNITS.map(function(u) { return '<option value="' + escapeHtml(u) + '">'; }).join('') + '</datalist>';
  var body =
    '<div class="form-group"><label class="form-label">' + t('能源类型') + '</label>' + energyTypeInput + '</div>' +
    '<div class="form-group"><label class="form-label">' + t('因子') + '</label><input id="cfFactor" class="form-input" type="number" step="0.000001" value="' + escapeHtml(row ? String(row.factor_kgco2_per_unit) : '') + '"></div>' +
    unitDatalist +
    '<div class="form-group"><label class="form-label">' + t('单位') + '</label><input id="cfUnit" class="form-input" list="cfUnitList" value="' + escapeHtml(row ? (row.unit || '') : 'kWh') + '"></div>' +
    '<div class="form-group"><label class="form-label">' + t('来源') + '</label><textarea id="cfSource" class="form-textarea">' + escapeHtml(row ? (row.source || '') : '') + '</textarea></div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('econ.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('econ.saveCarbonFactor') + '>' + t('保存') + '</button>';
  showModal(row ? t('编辑碳排因子') : t('新增碳排因子'), body, footer);
};

window._econSaveCarbonFactor = async function() {
  var energyType = (document.getElementById('cfEnergyType') || {}).value || '';
  var factor = parseFloat(String((document.getElementById('cfFactor') || {}).value || ''));
  var unit = (document.getElementById('cfUnit') || {}).value || '';
  var source = (document.getElementById('cfSource') || {}).value || '';
  if (!energyType.trim()) { showToast(t('能源类型不能为空'), 'error'); return; }
  if (!isFinite(factor) || factor < 0) { showToast(t('因子必须是非负数字'), 'error'); return; }
  if (!unit.trim()) { showToast(t('单位不能为空'), 'error'); return; }
  var tok = await ensureEconToken();
  if (!tok) return;
  var res = await window.api.econ.upsertCarbonFactor({
    energy_type: energyType.trim(),
    factor_kgco2_per_unit: factor,
    unit: unit.trim(),
    source: source
  }, tok);
  if (!_econUnwrap(res)) { showToast(_econErrMsg(res, t('保存失败')), 'error'); return; }
  closeModal();
  showToast(t('保存成功'), 'success');
  renderEconomicsCenter();
};

window._econDeleteCarbonFactor = function(energyType) {
  showConfirmModal(t('确定删除该碳排因子吗？'), async function() {
    var tok = await ensureEconToken();
    if (!tok) return;
    var res = await window.api.econ.deleteCarbonFactor(energyType, tok);
    if (!_econUnwrap(res)) { showToast(_econErrMsg(res, t('删除失败')), 'error'); return; }
    closeModal();
    showToast(t('删除成功'), 'success');
    renderEconomicsCenter();
  });
};

// ════════════════════════════════════════════════════════════════════════════
// Tab 0d · What-if 利润推演（A4）
// ════════════════════════════════════════════════════════════════════════════
async function _econRenderWhatIf() {
  var host = document.getElementById('econTabBody');
  if (!host) return;
  await window.gwFieldLabelInit(); // 公约①：预测目标表人语化，编码只作 title 次要标注
  var tasks = await _econLoadTasks();
  if (!tasks.length) {
    host.innerHTML = gwEmpty({ icon: 'list', title: t('暂无可推演任务'), desc: t('先在分析任务中心创建并录入任务数据') });
    return;
  }
  var picker = _econTaskPickerHtml(tasks);
  var whatIfTask = tasks.filter(function (t) { return t.id === _econTaskId; })[0] || null;
  _econWhatIfProcessCode = whatIfTask ? String(whatIfTask.process_code || '').trim() : '';
  var fieldsRes = null, calcRes = null;
  try { fieldsRes = await window.api.econ.whatifFields(_econTaskId); } catch (e) { fieldsRes = null; }
  try { calcRes = await window.api.econ.calcTask(_econTaskId); } catch (e) { calcRes = null; }
  _econWhatIfFields = _econUnwrap(fieldsRes) || [];
  var calc = _econUnwrap(calcRes);
  if (!calc) {
    host.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' + picker +
      '<button class="gw-btn" ' + gwAction('econ.refreshAnalysis') + '>' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button></div>' +
      gwEmpty({ icon: 'alert', title: t('核算失败'), desc: _econErrMsg(calcRes, t('无法读取经济核算结果')) });
    return;
  }
  if (!_econWhatIfFields.length) {
    host.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' + picker +
      '<button class="gw-btn" ' + gwAction('econ.refreshAnalysis') + '>' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button></div>' +
      gwEmpty({ icon: 'settings', title: t('暂无可调工艺参数'), desc: t('当前任务未录入带数值的工艺参数') });
    return;
  }

  _econWhatIfFields.forEach(function (field) {
    if (!Object.prototype.hasOwnProperty.call(_econWhatIfOverrides, field.fieldCode)) {
      _econWhatIfOverrides[field.fieldCode] = field.currentValue;
    }
  });
  var controls = _econWhatIfFields.map(function (field, idx) {
    var value = parseFloat(String(_econWhatIfOverrides[field.fieldCode]));
    if (!isFinite(value)) value = field.currentValue;
    var rangeText = _econQty(field.minValue) + ' - ' + _econQty(field.maxValue) + (field.unit ? ' ' + field.unit : '');
    return '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary);min-width:0">' +
      '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:8px">' +
        '<div style="min-width:0">' +
          '<div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escapeHtml(field.fieldName || field.fieldCode) + '</div>' +
          '<div class="mono-num text-xs" style="color:var(--text-muted);margin-top:2px">' + escapeHtml(field.fieldCode) + '</div>' +
        '</div>' +
        '<span class="gw-tag tag-draft mono-num" id="econWhatIfVal' + idx + '">' + escapeHtml(_econQty(value)) + '</span>' +
      '</div>' +
      '<input type="range" class="gw-input" data-index="' + idx + '" min="' + escapeHtml(String(field.minValue)) + '" max="' + escapeHtml(String(field.maxValue)) + '" step="' + escapeHtml(String(field.step || 0.0001)) + '" value="' + escapeHtml(String(value)) + '" ' + gwAction.on('input', 'econ.whatIfSliderInput') + ' style="width:100%;padding:0">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-top:8px">' +
        '<input id="econWhatIfNum' + idx + '" class="gw-input mono-num" data-index="' + idx + '" value="' + escapeHtml(String(value)) + '" ' + gwAction.on('change', 'econ.whatIfNumberInput') + ' style="width:120px">' +
        '<span class="text-xs" style="color:var(--text-muted);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(rangeText) + '</span>' +
      '</div>' +
    '</div>';
  }).join('');

  host.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' + picker +
        '<button class="gw-btn" ' + gwAction('econ.refreshAnalysis') + '>' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button>' +
        '<button class="gw-btn" ' + gwAction('econ.resetWhatIf') + '>' + icon('refresh', { size: 12 }) + ' ' + t('重置') + '</button>' +
      '</div>' + _econBoundaryNotice() +
    '</div>' +
    '<div style="display:grid;grid-template-columns:minmax(260px,0.9fr) minmax(0,1.1fr);gap:16px;align-items:start">' +
      '<div style="display:flex;flex-direction:column;gap:10px">' + controls + '</div>' +
      '<div id="econWhatIfResult" style="min-width:0">' +
        gwEmpty({ icon: 'chart', title: t('推演准备中'), desc: t('本地模型计算中') }) +
      '</div>' +
    '</div>';

  _econScheduleWhatIf(0);
}

window._econWhatIfSliderInput = function (el) {
  var idx = parseInt(String(el.getAttribute('data-index')), 10);
  var field = _econWhatIfFields[idx];
  if (!field) return;
  var value = parseFloat(String(el.value));
  if (!isFinite(value)) return;
  _econWhatIfOverrides[field.fieldCode] = value;
  var label = document.getElementById('econWhatIfVal' + idx);
  if (label) label.textContent = _econQty(value);
  var num = document.getElementById('econWhatIfNum' + idx);
  if (num) num.value = String(value);
  _econScheduleWhatIf(250);
};

window._econWhatIfNumberInput = function (el) {
  var idx = parseInt(String(el.getAttribute('data-index')), 10);
  var field = _econWhatIfFields[idx];
  if (!field) return;
  var value = parseFloat(String(el.value));
  if (!isFinite(value)) { showToast(t('请输入有效数字'), 'error'); return; }
  value = Math.max(field.minValue, Math.min(field.maxValue, value));
  _econWhatIfOverrides[field.fieldCode] = value;
  el.value = String(value);
  var label = document.getElementById('econWhatIfVal' + idx);
  if (label) label.textContent = _econQty(value);
  var slider = document.querySelector('input[type="range"][data-index="' + idx + '"]');
  if (slider) slider.value = String(value);
  _econScheduleWhatIf(0);
};

window._econResetWhatIf = function () {
  _econWhatIfOverrides = {};
  renderEconomicsCenter();
};

function _econScheduleWhatIf(delay) {
  if (_econWhatIfTimer) clearTimeout(_econWhatIfTimer);
  _econWhatIfTimer = setTimeout(function () { _econRunWhatIf(); }, delay);
}

async function _econRunWhatIf() {
  if (!_econTaskId || !_econWhatIfFields.length) return;
  var panel = document.getElementById('econWhatIfResult');
  if (!panel) return;
  var seq = ++_econWhatIfSeq;
  var payload = { taskId: _econTaskId, overrides: {} };
  _econWhatIfFields.forEach(function (field) {
    var value = parseFloat(String(_econWhatIfOverrides[field.fieldCode]));
    if (isFinite(value)) payload.overrides[field.fieldCode] = value;
  });
  panel.innerHTML = gwEmpty({ icon: 'refresh', title: t('推演中'), desc: t('本地模型计算中') });
  var res = null;
  try { res = await window.api.econ.whatif(payload); } catch (e) { res = null; }
  if (seq !== _econWhatIfSeq) return;
  var data = _econUnwrap(res);
  if (!data) {
    panel.innerHTML = gwEmpty({ icon: 'alert', title: t('推演失败'), desc: _econErrMsg(res, t('无法完成 What-if 推演')) });
    return;
  }
  if (data.stale) return;
  _econLastWhatIfPayload = payload;
  panel.innerHTML = _econWhatIfResultHtml(data);
}

function _econSignedMoney(value, currency) {
  var n = parseFloat(String(value || 0));
  if (!isFinite(n)) n = 0;
  return (n > 0 ? '+' : '') + _econMoney(n, currency);
}

function _econDeltaTag(value, positiveGood) {
  var n = parseFloat(String(value || 0));
  if (!isFinite(n) || Math.abs(n) < 1e-9) return 'neutral';
  return (positiveGood ? n > 0 : n < 0) ? 'success' : 'danger';
}

function _econWhatIfDeltaSummary(deltaYield) {
  var entries = Object.entries(deltaYield || {});
  if (!entries.length) return '<span style="font-size:calc(14px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('待模型输出')) + '</span>';
  return entries.slice(0, 5).map(function (entry) {
    var v = parseFloat(String(entry[1] || 0));
    var fieldLabel = window.gwFieldLabel ? window.gwFieldLabel(entry[0]) : entry[0];
    return '<div class="mono-num" style="font-size:calc(13px * var(--font-scale));line-height:1.6" title="' + escapeHtml(entry[0]) + '">' +
      escapeHtml(fieldLabel) + ': ' + escapeHtml((v > 0 ? '+' : '') + _econQty(v)) +
    '</div>';
  }).join('');
}

function _econWhatIfPredRows(predicted, deltaYield) {
  var entries = Object.entries(predicted || {});
  if (!entries.length) {
    return '<tr><td colspan="3" class="gw-table-empty">' + escapeHtml(t('暂无模型预测目标')) + '</td></tr>';
  }
  return entries.map(function (entry) {
    var fc = entry[0];
    var value = parseFloat(String(entry[1] || 0));
    var delta = Object.prototype.hasOwnProperty.call(deltaYield || {}, fc) ? parseFloat(String(deltaYield[fc])) : null;
    var fieldLabel = window.gwFieldLabel ? window.gwFieldLabel(fc) : fc;
    return '<tr>' +
      '<td class="text-xs" title="' + escapeHtml(fc) + '">' + escapeHtml(fieldLabel) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + escapeHtml(_econQty(value)) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + escapeHtml(delta === null || !isFinite(delta) ? '—' : ((delta > 0 ? '+' : '') + _econQty(delta))) + '</td>' +
    '</tr>';
  }).join('');
}

function _econWhatIfResultHtml(data) {
  var currency = (data.newEcon && data.newEcon.currency) || (data.baseEcon && data.baseEcon.currency) || 'CNY';
  var predictedCount = Object.keys(data.predicted || {}).length;
  var warn = _econWarningsHtml(data.warnings || [], data.warning_items);
  var ood = data.oodFlag ? (window.renderOODBanner ? window.renderOODBanner('out_of_dist') : '') : '';
  var ruleCheck = _econWhatIfRuleCheckHtml(data.ruleCheck);

  // 基线 vs 新方案对比（当 baseEcon 和 newEcon 都有时展示）
  // GX-5 修复：EconCalcResult 无 gross_profit 字段（原代码大数字恒显示 —），且原实现把毛利
  //   「绝对金额」当「毛利率百分比」渲染（如毛利 12345 元 → 显示 12345.7%）。此处大数字取
  //   gross_margin（金额），毛利率按 gross_margin/product_revenue×100 计（与主面板同口径）。
  var compareHtml = '';
  if (data.baseEcon && data.newEcon) {
    var _econMarginRate = function(ec) {
      if (!ec || typeof ec.gross_margin !== 'number' || typeof ec.product_revenue !== 'number' || !ec.product_revenue) return null;
      var r = ec.gross_margin / ec.product_revenue * 100;
      return isFinite(r) ? r : null;
    };
    var bMarginAmt = typeof data.baseEcon.gross_margin === 'number' ? data.baseEcon.gross_margin : null;
    var nMarginAmt = typeof data.newEcon.gross_margin === 'number' ? data.newEcon.gross_margin : null;
    var bRate = _econMarginRate(data.baseEcon);
    var nRate = _econMarginRate(data.newEcon);
    // 草稿口径角标（GX-14 联动）：newEcon 不完整时明示不可判定
    var _draftTag = (data.newEcon.status === 'draft_incomplete')
      ? ' <span class="gw-tag tag-warning" style="font-size:.85em">' + escapeHtml(t('草稿估算')) + '</span>'
      : '';
    compareHtml =
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px">' +
        '<div style="border:1px solid var(--border);border-radius:6px;padding:10px;background:var(--bg-secondary)">' +
          '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:4px">' + escapeHtml(t('基线')) + '</div>' +
          '<div class="mono-num" style="font-size:calc(16px * var(--font-scale));font-weight:700">' + (bMarginAmt != null ? _econMoney(bMarginAmt, currency) : '—') + '</div>' +
          (bRate != null ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('毛利率') + ' ' + bRate.toFixed(1) + '%') + '</div>' : '') +
        '</div>' +
        '<div style="border:1px solid var(--color-status-success);border-radius:6px;padding:10px;background:var(--bg-secondary)">' +
          '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-bottom:4px">' + escapeHtml(t('调参后')) + _draftTag + '</div>' +
          '<div class="mono-num" style="font-size:calc(16px * var(--font-scale));font-weight:700;color:' + (nMarginAmt != null && bMarginAmt != null && nMarginAmt >= bMarginAmt ? 'var(--color-status-success)' : 'var(--color-status-critical)') + '">' + (nMarginAmt != null ? _econMoney(nMarginAmt, currency) : '—') + '</div>' +
          (nRate != null ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(t('毛利率') + ' ' + nRate.toFixed(1) + '%') + '</div>' : '') +
        '</div>' +
      '</div>';
  }

  // 恢复基线按钮（仅有 baseEcon 时显示）
  var restoreBtn = data.baseEcon
    ? '<button class="gw-btn" style="margin-top:8px" ' + gwAction('econ.restoreBaseline') + '>' + icon('refresh', { size: 12 }) + ' ' + escapeHtml(t('恢复基线')) + '</button>'
    : '';

  // X3：转放大推演（仅导航，项目选择由用户在放大中心完成，导航方式复用 openScaleupWithProcess）
  var scaleupBtn = '<button class="gw-btn" style="margin-top:8px" ' + gwAction('econ.transferToScaleup') + '>' +
    icon('trending-up', { size: 12 }) + ' ' + escapeHtml(t('转放大推演')) + '</button>';
    var saveBtn = '<button class="gw-btn-outline" style="margin-top:8px" ' + gwAction('econ.saveWhatIfRun') + '>' +
      icon('bookmark', { size: 12 }) + ' ' + escapeHtml(t('保存为可复现推演')) + '</button>';
    var replayBtn = _econLastWhatIfManifestId
      ? '<button class="gw-btn-outline" style="margin-top:8px" ' + gwAction('econ.replayWhatIfRun') + '>' + icon('copy', { size: 12 }) + ' ' + escapeHtml(t('派生重放上次签封运行')) + '</button>'
      : '';

  // GX-7：降级路径（无工艺模型/ML 失败，系数估算）显式横幅——降级值不得与正式推演视觉等价。
  var degradedBanner = data.degraded
    ? '<div class="gw-card" style="padding:10px 14px;border:1px solid var(--warning);margin-bottom:12px;display:flex;align-items:center;gap:10px">' +
        icon('alert-triangle', { size: 14, color: 'var(--warning)' }) +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
          escapeHtml(t('本次为降级估算（无工艺模型或推演失败），仅按经济系数估算利润变化，能耗变化不可知，请勿作正式依据。')) +
        '</span>' +
      '</div>'
    : '';
  // GX-7：能耗差量为 null 表示"未知"（降级路径），不再显示 +0.00 的虚假"无变化"。
  var energyCostCard = (data.deltaEnergyCost == null)
    ? _econKpiCard(t('能耗成本变化'), escapeHtml(t('未知（降级估算）')), t('无工艺模型，不可推演'), '')
    : _econKpiCard(t('能耗成本变化'), _econSignedMoney(data.deltaEnergyCost, currency), t('成本变化'), _econDeltaTag(data.deltaEnergyCost, false));
  // GX-14：草稿口径利润变化加角标。
  var profitDraftTag = (data.formal_status === 'draft_incomplete') ? 'tag-warning' : _econDeltaTag(data.deltaProfit, true);

  return ood + degradedBanner + compareHtml +
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px">' +
      _econKpiCard(t('质量预测'), escapeHtml(String(predictedCount)), t('模型输出字段'), '') +
      _econKpiCard(t('收率/质量变化'), _econWhatIfDeltaSummary(data.deltaYield || {}), t('相对当前任务'), '') +
      energyCostCard +
      _econKpiCard(t('利润变化'), _econSignedMoney(data.deltaProfit, currency), (data.formal_status === 'draft_incomplete' ? t('草稿估算，不可判定') : t('毛利变化')), profitDraftTag) +
    '</div>' +
    '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary);margin-top:16px">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">' +
        '<div style="font-weight:600">' + escapeHtml(t('预测目标')) + '</div>' +
        '<span class="gw-tag tag-draft">' + escapeHtml(data.confidence == null ? t('置信度待定') : (t('置信度') + ' ' + Math.round(data.confidence * 100) + '%')) + '</span>' +
      '</div>' +
      '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
        '<th>' + t('目标字段') + '</th><th style="text-align:right">' + t('预测值') + '</th><th style="text-align:right">' + t('变化量') + '</th>' +
      '</tr></thead><tbody>' + _econWhatIfPredRows(data.predicted || {}, data.deltaYield || {}) + '</tbody></table></div>' +
    '</div>' +
    ruleCheck +
    _econCarbonLinkCard(data.deltaEnergyCost, data.deltaProfit, currency) +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' + restoreBtn + scaleupBtn + saveBtn + replayBtn + '</div>' + warn;
}

window.econSaveWhatIfRun = async function () {
  if (!_econLastWhatIfPayload) return showToast(t('请先完成一次 What-if 推演'), 'error');
  var tok = await ensureEconToken();
  if (!tok) return;
  var res = await window.api.econ.saveWhatif(_econLastWhatIfPayload, tok);
  if (res && res.ok === false) return showToast(_econErrMsg(res, t('保存可复现推演失败')), 'error');
    var saved = _econUnwrap(res);
    _econLastWhatIfManifestId = saved && parseInt(String(saved.manifestId), 10) || null;
    showToast(t('已保存 What-if 运行清单'), 'success');
    _econRunWhatIf();
  };

  window.econReplayWhatIfRun = async function () {
    if (!_econLastWhatIfManifestId) return showToast(t('请先保存 What-if 运行清单'), 'warning');
    var tok = await ensureEconToken();
    if (!tok) return;
    var res = await window.api.econ.replayWhatif(_econLastWhatIfManifestId, tok);
    var replayed = _econUnwrap(res);
    if (!replayed) return showToast(_econErrMsg(res, t('派生重放失败')), 'error');
    _econLastWhatIfManifestId = parseInt(String(replayed.manifestId), 10) || _econLastWhatIfManifestId;
    _econLastWhatIfPayload = null;
    showToast(t('已创建新的 What-if 草稿和运行清单，历史记录未被覆盖'), 'success');
    _econRunWhatIf();
  };

// X3：What-if 结果 → 放大推演中心（仅导航 + toast，项目选择留给用户）
window._econTransferToScaleup = function () {
  if (!_econWhatIfProcessCode) { showToast(t('当前任务未绑定工艺，无法转放大推演'), 'error'); return; }
  showToast(t('已从 What-if 携带工况上下文，请选择目标项目'), 'info');
  window.openScaleupWithProcess(_econWhatIfProcessCode);
};

function _econWhatIfRuleCheckHtml(ruleCheck) {
  if (ruleCheck && ruleCheck.determinate === false) return '<div class="gw-tag tag-warning" style="margin-top:12px">' + escapeHtml(t('规则校验未形成结论，推演结果不可作为正式依据')) + '</div>';
  if (!ruleCheck || !Array.isArray(ruleCheck.violations) || !ruleCheck.violations.length) return '';
  var rows = ruleCheck.violations.map(function (v) {
    var hard = v.violation_level === 'HARD_VIOLATION';
    var ruleDescription = window.getLang && window.getLang() === 'en' && v.rule_description_en
      ? v.rule_description_en : v.rule_description;
    return '<div style="display:flex;gap:8px;padding:6px 0;border-bottom:1px solid var(--border)">' +
      '<span class="gw-tag ' + (hard ? 'tag-danger' : 'tag-warning') + '">' + escapeHtml(hard ? t('硬约束') : t('软约束警告')) + '</span>' +
      '<span style="font-size:calc(12px * var(--font-scale));line-height:1.5">' + escapeHtml(String(ruleDescription || '')) + '</span>' +
    '</div>';
  }).join('');
  return '<div style="border:1px solid var(--warning);border-radius:6px;padding:12px;background:var(--bg-secondary);margin-top:16px">' +
    '<div style="font-weight:600;margin-bottom:6px">' + escapeHtml(t('表达式约束')) + '</div>' + rows +
  '</div>';
}

function _econCarbonLinkCard(deltaEnergy, deltaProfit, currency) {
  var de = parseFloat(String(deltaEnergy || 0));
  var dp = parseFloat(String(deltaProfit || 0));
  if (!isFinite(de) && !isFinite(dp)) return '';
  var energySave = isFinite(de) && de < 0;
  var profitUp = isFinite(dp) && dp > 0;
  // 仅当能耗或毛利有显著变化时显示联动卡
  if (Math.abs(de || 0) < 0.0001 && Math.abs(dp || 0) < 0.0001) return '';
  var rows = '';
  if (isFinite(de) && de !== 0) {
    rows += '<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0">' +
      '<span style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('能耗成本变化')) + '</span>' +
      '<span class="mono-num" style="color:' + (de < 0 ? 'var(--color-status-success)' : 'var(--color-status-critical)') + '">' +
        escapeHtml((de > 0 ? '+' : '') + _econMoney(de, currency)) + '</span>' +
    '</div>';
  }
  if (isFinite(dp) && dp !== 0) {
    rows += '<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0">' +
      '<span style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('毛利变化')) + '</span>' +
      '<span class="mono-num" style="color:' + (dp > 0 ? 'var(--color-status-success)' : 'var(--color-status-critical)') + '">' +
        escapeHtml((dp > 0 ? '+' : '') + _econMoney(dp, currency)) + '</span>' +
    '</div>';
  }
  var dirBadge = energySave
    ? '<span class="gw-tag tag-success">' + escapeHtml(t('减排正向')) + '</span>'
    : (de > 0 ? '<span class="gw-tag tag-warning">' + escapeHtml(t('碳排增加')) + '</span>' : '');
  var hint = energySave
    ? t('能耗节约可减少碳排放，精确 CO₂ 量见碳排核算页')
    : (de > 0 ? t('能耗增加，碳排或上升，请在碳排核算页确认') : '');
  return '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary);margin-top:12px">' +
    '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">' +
      '<div style="font-weight:600;font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('碳排-收益联动')) + '</div>' +
      dirBadge +
    '</div>' +
    rows +
    (hint ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:6px;border-top:1px solid var(--border);padding-top:6px">' +
      escapeHtml(hint) +
      ' <button class="gw-btn" style="padding:2px 6px;font-size:calc(11px * var(--font-scale))" ' + gwAction('econ.switchTab', 'carbon') + '>' + t('去碳排核算') + '</button>' +
    '</div>' : '') +
  '</div>';
}

window.econRestoreBaseline = function () {
  _econResetWhatIf();
};

// ════════════════════════════════════════════════════════════════════════════
// Tab 0d · 原料替代经济评估（A5）
// ════════════════════════════════════════════════════════════════════════════
async function _econRenderSubstitution() {
  var host = document.getElementById('econTabBody');
  if (!host) return;
  var canEdit = !window.isOperatorRole || !window.isOperatorRole();
  var tasks = await _econLoadTasks();
  if (!tasks.length) {
    host.innerHTML = gwEmpty({ icon: 'list', title: t('暂无可评估任务'), desc: t('先在分析任务中心创建并录入任务数据') });
    return;
  }

  var rawItems = [];
  try { rawItems = _econUnwrap(await window.api.econ.listItems('raw')) || []; } catch (e) { rawItems = []; }
  if (!rawItems.length) {
    host.innerHTML =
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' + _econTaskPickerHtml(tasks) + '</div>' +
      gwEmpty({ icon: 'material', title: t('暂无原料条目'), desc: t('先在「条目与绑定」创建原料条目，再维护候选供应商或品质方案') });
    return;
  }
  if (!_econAltItemCode || !rawItems.some(function (it) { return it.item_code === _econAltItemCode; })) {
    _econAltItemCode = rawItems[0].item_code;
  }

  var alternatives = [];
  try { alternatives = _econUnwrap(await window.api.econ.listAlternatives(_econAltItemCode)) || []; } catch (e) { alternatives = []; }

  var itemOptions = rawItems.map(function (it) {
    return '<option value="' + escapeHtml(it.item_code) + '"' + (it.item_code === _econAltItemCode ? ' selected' : '') + '>' +
      escapeHtml((it.name || it.item_code) + ' [' + escapeHtml(it.item_code) + ']') + '</option>';
  }).join('');

  var rows = alternatives.length ? alternatives.map(function (alt) {
    var actions = '<button class="gw-btn" ' + gwAction('econ.evaluateAlternative', alt.id) + '>' + icon('scale', { size: 12 }) + ' ' + t('对比当前') + '</button>';
    if (canEdit) {
      actions += '<button class="gw-btn" ' + gwAction('econ.editAlternative', alt.id) + '>' + icon('edit', { size: 12 }) + '</button>' +
        '<button class="gw-btn danger" ' + gwAction('econ.deleteAlternative', alt.id) + '>' + icon('trash', { size: 12 }) + '</button>';
    }
    return '<tr>' +
      '<td>' + escapeHtml(alt.alt_name) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + escapeHtml(_econQty(alt.unit_price)) + '</td>' +
      '<td>' + escapeHtml(alt.default_unit || '—') + '</td>' +
      '<td class="mono-num" style="text-align:right">' + escapeHtml(String(alt.quality_fields_count || 0)) + '</td>' +
      '<td><div style="display:flex;gap:6px;flex-wrap:wrap">' + actions + '</div></td>' +
    '</tr>';
  }).join('') : '<tr><td colspan="5" class="gw-table-empty">' + escapeHtml(t('暂无候选原料')) + '</td></tr>';

  host.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
        _econTaskPickerHtml(tasks) +
        '<select class="gw-select" style="min-width:260px;max-width:420px" ' + gwAction.on('change', 'econ.selectAltItem') + '>' + itemOptions + '</select>' +
        '<button class="gw-btn" ' + gwAction('econ.refreshAnalysis') + '>' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button>' +
        (canEdit ? '<button class="gw-btn primary" ' + gwAction('econ.editAlternative', null) + '>' + icon('plus', { size: 12 }) + ' ' + t('新增候选') + '</button>' : '') +
        (alternatives.length > 1 ? '<button class="gw-btn" ' + gwAction('econ.compareAllAlternatives') + '>' + icon('scale', { size: 12 }) + ' ' + t('一键对比全部') + '</button>' : '') +
      '</div>' + _econBoundaryNotice() +
    '</div>' +
    '<div style="display:grid;grid-template-columns:minmax(360px,0.95fr) minmax(0,1.05fr);gap:16px;align-items:start">' +
      '<div style="border:1px solid var(--border);border-radius:6px;background:var(--bg-secondary);padding:12px;min-width:0">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;gap:8px">' +
          '<div style="font-weight:600">' + escapeHtml(t('候选原料')) + '</div>' +
          '<span class="gw-tag tag-draft">' + escapeHtml(t('候选价格仅本地参与测算')) + '</span>' +
        '</div>' +
        '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
          '<th>' + t('候选名称') + '</th><th style="text-align:right">' + t('候选单价') + '</th><th>' + t('单位') + '</th><th style="text-align:right">' + t('品质字段') + '</th><th>' + t('操作') + '</th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '</div>' +
      '<div id="econAltResult" style="min-width:0">' +
        gwEmpty({ icon: 'scale', title: t('选择候选并对比'), desc: t('系统将复用 What-if 推演品质影响，并以内存方式替换候选单价') }) +
      '</div>' +
    '</div>';
}

window._econSelectAltItem = function (value) {
  _econAltItemCode = String(value || '').trim();
  renderEconomicsCenter();
};

window._econEvaluateAlternative = async function (id) {
  if (!_econTaskId) { showToast(t('请先选择任务'), 'error'); return; }
  var panel = document.getElementById('econAltResult');
  if (!panel) return;
  var seq = ++_econAltSeq;
  panel.innerHTML = gwEmpty({ icon: 'refresh', title: t('评估中'), desc: t('本地模型计算中') });
  var res = null;
  try { res = await window.api.econ.evaluateAlternative(_econTaskId, id); } catch (e) { res = null; }
  if (seq !== _econAltSeq) return;
  var data = _econUnwrap(res);
  if (!data) {
    panel.innerHTML = gwEmpty({ icon: 'alert', title: t('评估失败'), desc: _econErrMsg(res, t('无法完成原料替代评估')) });
    return;
  }
  panel.innerHTML = _econAlternativeResultHtml(data);
};

function _econAlternativeResultHtml(data) {
  var currency = (data.alt && data.alt.currency) || (data.base && data.base.currency) || 'CNY';
  var warn = _econWarningsHtml(data.warnings || [], data.warning_items);
  var qualityEntries = Object.entries(data.predictedQualityDelta || {});
  var qRows = qualityEntries.length ? qualityEntries.slice(0, 8).map(function (entry) {
    var v = parseFloat(String(entry[1] || 0));
    return '<tr><td class="mono-num text-xs">' + escapeHtml(entry[0]) + '</td><td class="mono-num" style="text-align:right">' +
      escapeHtml((v > 0 ? '+' : '') + _econQty(v)) + '</td></tr>';
  }).join('') : '<tr><td colspan="2" class="gw-table-empty">' + escapeHtml(t('暂无品质预测变化')) + '</td></tr>';

  return '<div style="display:flex;flex-direction:column;gap:12px">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">' +
      '<div style="font-weight:600">' + escapeHtml(data.alternative ? data.alternative.alt_name : t('候选原料')) + '</div>' +
      '<span class="gw-tag ' + _econAltVerdictTag(data.verdict) + '">' + escapeHtml(_econAltVerdictLabel(data.verdict)) + '</span>' +
    '</div>' +
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px">' +
      _econKpiCard(t('当前毛利'), _econMoney(data.base.gross_margin, currency), t('当前任务'), '') +
      _econKpiCard(t('替代后毛利'), _econMoney(data.alt.gross_margin, currency), t('候选方案'), '') +
      _econKpiCard(t('毛利变化'), _econSignedMoney(data.deltaMargin, currency), t('综合差量'), _econDeltaTag(data.deltaMargin, true)) +
    '</div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
      '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary);min-width:0">' +
        '<div style="font-weight:600;margin-bottom:8px">' + escapeHtml(t('经济对比')) + '</div>' +
        '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead><tr><th>' + t('项目') + '</th><th style="text-align:right">' + t('当前') + '</th><th style="text-align:right">' + t('替代后') + '</th></tr></thead><tbody>' +
          _econAltCompareRow(t('原料成本'), data.base.raw_cost, data.alt.raw_cost, currency) +
          _econAltCompareRow(t('能耗成本'), data.base.energy_cost, data.alt.energy_cost, currency) +
          _econAltCompareRow(t('产品收入'), data.base.product_revenue, data.alt.product_revenue, currency) +
          _econAltCompareRow(t('毛利'), data.base.gross_margin, data.alt.gross_margin, currency) +
        '</tbody></table></div>' +
      '</div>' +
      '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary);min-width:0">' +
        '<div style="font-weight:600;margin-bottom:8px">' + escapeHtml(t('品质/收率变化')) + '</div>' +
        '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead><tr><th>' + t('字段编码') + '</th><th style="text-align:right">' + t('变化量') + '</th></tr></thead><tbody>' + qRows + '</tbody></table></div>' +
      '</div>' +
    '</div>' + warn +
  '</div>';
}

function _econAltCompareRow(label, baseValue, altValue, currency) {
  return '<tr><td>' + escapeHtml(label) + '</td>' +
    '<td class="mono-num" style="text-align:right">' + escapeHtml(_econMoney(baseValue, currency)) + '</td>' +
    '<td class="mono-num" style="text-align:right">' + escapeHtml(_econMoney(altValue, currency)) + '</td></tr>';
}

function _econAltVerdictLabel(verdict) {
  if (verdict === 'better') return t('更优');
  if (verdict === 'worse') return t('更差');
  return t('持平');
}

function _econAltVerdictTag(verdict) {
  if (verdict === 'better') return 'success';
  if (verdict === 'worse') return 'danger';
  return 'neutral';
}

window._econCompareAllAlternatives = async function () {
  if (!_econTaskId) { showToast(t('请先选择任务'), 'error'); return; }
  await window.gwFieldLabelInit();
  var panel = document.getElementById('econAltResult');
  if (!panel) return;
  var seq = ++_econAltSeq;
  var alternatives = [];
  try { alternatives = _econUnwrap(await window.api.econ.listAlternatives(_econAltItemCode || undefined)) || []; } catch (e) { alternatives = []; }
  if (!alternatives.length) {
    panel.innerHTML = gwEmpty({ icon: 'scale', title: t('暂无候选原料'), desc: t('先新增候选原料再对比') });
    return;
  }
  panel.innerHTML = '<div style="padding:16px;color:var(--text-muted)">' + escapeHtml(t('评估中：0 / ') + alternatives.length) + '</div>';
  var results = [];
  for (var i = 0; i < alternatives.length; i++) {
    if (seq !== _econAltSeq) return;
    var alt = alternatives[i];
    try {
      var res = await window.api.econ.evaluateAlternative(_econTaskId, alt.id);
      var data = _econUnwrap(res);
      if (data) results.push({ alt: alt, data: data });
    } catch (e) { /* 单条失败跳过，继续下一条 */ }
    if (panel && seq === _econAltSeq) {
      panel.innerHTML = '<div style="padding:16px;color:var(--text-muted)">' + escapeHtml(t('评估中：') + (i + 1) + ' / ' + alternatives.length) + '</div>';
    }
  }
  if (seq !== _econAltSeq) return;
  panel.innerHTML = results.length ? _econAltMatrixHtml(results) : gwEmpty({ icon: 'alert', title: t('全部评估失败'), desc: t('请检查任务数据或本地模型状态') });
};

function _econAltMatrixHtml(results) {
  var groups = { better: [], neutral: [], worse: [] };
  results.forEach(function (r) {
    var v = r.data.verdict || 'neutral';
    (groups[v] || groups.neutral).push(r);
  });
  var currency = (results[0].data.base && results[0].data.base.currency) || 'CNY';

  function renderGroup(label, tag, items) {
    if (!items.length) return '';
    return '<div style="margin-bottom:12px">' +
      '<div style="font-weight:600;margin-bottom:6px;display:flex;align-items:center;gap:6px">' +
        '<span class="gw-tag ' + tag + '">' + escapeHtml(label) + '</span>' +
        '<span style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">×' + items.length + '</span>' +
      '</div>' +
      '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
        '<th>' + t('候选名称') + '</th>' +
        '<th style="text-align:right">' + t('候选单价') + '</th>' +
        '<th style="text-align:right">' + t('毛利变化') + '</th>' +
        '<th>' + t('品质影响') + '</th>' +
        '<th>' + t('综合结论') + '</th>' +
      '</tr></thead><tbody>' +
      items.map(function (r) {
        var d = r.data;
        var qEntries = Object.entries(d.predictedQualityDelta || {}).slice(0, 3);
        var qSummary = qEntries.length
          ? qEntries.map(function (e) { var v = parseFloat(String(e[1] || 0)); return window.gwFieldLabel(e[0]) + ':' + (v > 0 ? '+' : '') + _econQty(v); }).join('; ')
          : t('—');
        return '<tr>' +
          '<td>' + escapeHtml(d.alternative ? d.alternative.alt_name : r.alt.alt_name) + '</td>' +
          '<td class="mono-num" style="text-align:right">' + escapeHtml(_econQty(r.alt.unit_price)) + '</td>' +
          '<td class="mono-num" style="text-align:right;color:' + (d.deltaMargin > 0 ? 'var(--color-status-success)' : (d.deltaMargin < 0 ? 'var(--color-status-critical)' : 'inherit')) + '">' +
            escapeHtml((d.deltaMargin > 0 ? '+' : '') + _econMoney(d.deltaMargin, currency)) +
          '</td>' +
          '<td style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(qSummary) + '</td>' +
          '<td><span class="gw-tag ' + _econAltVerdictTag(d.verdict) + '">' + escapeHtml(_econAltVerdictLabel(d.verdict)) + '</span></td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div></div>';
  }

  var better = groups.better.slice().sort(function (a, b) { return (b.data.deltaMargin || 0) - (a.data.deltaMargin || 0); });
  var neutral = groups.neutral;
  var worse = groups.worse.slice().sort(function (a, b) { return (b.data.deltaMargin || 0) - (a.data.deltaMargin || 0); });

  return '<div style="font-weight:600;margin-bottom:10px">' + escapeHtml(t('原料替代决策矩阵')) + '</div>' +
    renderGroup(t('更优'), 'success', better) +
    renderGroup(t('持平'), 'neutral', neutral) +
    renderGroup(t('更差'), 'danger', worse);
}

// ── 品质字段覆盖：结构化行编辑辅助（替代裸 JSON textarea）──────────────────
var _econQualityFieldsCache = [];

function _econQualityFieldOpts(selectedCode) {
  return '<option value="">' + escapeHtml(t('选择字段')) + '</option>' +
    _econQualityFieldsCache.map(function(f) {
      return '<option value="' + escapeHtml(f.field_code) + '"' + (f.field_code === selectedCode ? ' selected' : '') + '>' +
        escapeHtml((f.field_name || f.field_code) + ' [' + escapeHtml(f.field_code) + ']') + '</option>';
    }).join('');
}

function _econQualityRowHtml(fc, val) {
  return '<div class="ema-q-row" style="display:flex;gap:6px;align-items:center;margin-bottom:5px">' +
    '<select class="ema-q-field gw-select" style="flex:1;min-width:0">' + _econQualityFieldOpts(fc || '') + '</select>' +
    '<input class="ama-q-val gw-input mono-num" type="number" step="any" style="width:90px" value="' + escapeHtml(fc && val !== undefined ? String(val) : '') + '">' +
    '<button type="button" class="gw-btn" ' + gwAction('econ.removeQualityRow') + ' style="padding:4px 8px;flex-shrink:0">×</button>' +
  '</div>';
}

function _econQualityRows(jsonStr) {
  var obj = {};
  if (jsonStr) { try { obj = JSON.parse(jsonStr); } catch (e) { /* ignore invalid JSON */ } }
  var keys = Object.keys(obj);
  if (!keys.length) return _econQualityRowHtml('', ''); // start with one empty row
  return keys.map(function(fc) { return _econQualityRowHtml(fc, obj[fc]); }).join('');
}

window._econQualityAddRow = function() {
  var c = document.getElementById('emaQualityRows');
  if (c) c.insertAdjacentHTML('beforeend', _econQualityRowHtml('', ''));
};

window._econEditAlternative = async function (id) {
  var canEdit = !window.isOperatorRole || !window.isOperatorRole();
  if (!canEdit) return;
  var rawItems = [], alternatives = [], fields = [];
  try { rawItems = _econUnwrap(await window.api.econ.listItems('raw')) || []; } catch (e) { rawItems = []; }
  try { alternatives = _econUnwrap(await window.api.econ.listAlternatives(_econAltItemCode || undefined)) || []; } catch (e) { alternatives = []; }
  try {
    var _fr3 = await window.api.dict.listFields();
    fields = (_fr3 && _fr3.ok && Array.isArray(_fr3.data)) ? _fr3.data : (Array.isArray(_fr3) ? _fr3 : []);
  } catch (e) { fields = []; }
  _econQualityFieldsCache = fields;

  if (!rawItems.length) {
    showModal(t('新增候选'), gwEmpty({ icon: 'material', title: t('暂无原料条目'), desc: t('先在「条目与绑定」创建原料条目') }),
      '<button class="gw-btn primary" ' + gwAction('econ.closeModal') + '>' + t('我知道了') + '</button>', false);
    return;
  }
  var alt = id == null ? null : alternatives.filter(function (x) { return x.id === id; })[0];
  var itemCode = alt ? alt.item_code : (_econAltItemCode || rawItems[0].item_code);
  var opts = rawItems.map(function (it) {
    return '<option value="' + escapeHtml(it.item_code) + '"' + (it.item_code === itemCode ? ' selected' : '') + '>' +
      escapeHtml((it.name || it.item_code) + ' [' + escapeHtml(it.item_code) + ']') + '</option>';
  }).join('');
  var quality = alt && alt.quality_json ? alt.quality_json : '';
  var qualityRowsHtml = _econQualityRows(quality);
  var body = '<div style="display:grid;gap:12px">' +
    _econField(t('被替代原料'), '<select id="emaItem" class="gw-select" style="width:100%">' + opts + '</select>') +
    _econField(t('候选名称'), '<input id="emaName" class="gw-input" style="width:100%" value="' + escapeHtml(alt ? alt.alt_name : '') + '">') +
    _econField(t('候选单价（C 级机密，仅本地）'), '<input id="emaPrice" class="gw-input mono-num" style="width:100%" value="' + escapeHtml(alt ? String(alt.unit_price) : '') + '">') +
    _econField(t('品质字段差异'), '<div id="emaQualityRows" style="margin-bottom:4px">' + qualityRowsHtml + '</div>' +
      '<button type="button" class="gw-btn" ' + gwAction('econ.qualityAddRow') + ' style="font-size:calc(12px * var(--font-scale))">+ ' + escapeHtml(t('添加字段')) + '</button>') +
    _econField(t('备注'), '<input id="emaNote" class="gw-input" style="width:100%" value="' + escapeHtml(alt && alt.note ? alt.note : '') + '">') +
  '</div>';
  var footer = '<button class="gw-btn" ' + gwAction('econ.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="gw-btn primary" ' + gwAction('econ.saveAlternative', id) + '>' + t('保存') + '</button>';
  showModal(id != null ? t('编辑候选') : t('新增候选'), body, footer, false);
};

window._econSaveAlternative = async function (id) {
  var itemEl = document.getElementById('emaItem');
  var nameEl = document.getElementById('emaName');
  var priceEl = document.getElementById('emaPrice');
  var noteEl = document.getElementById('emaNote');
  var price = parseFloat(String(priceEl ? priceEl.value : ''));
  if (!isFinite(price)) { showToast(t('请输入有效数字'), 'error'); return; }
  // 从结构化行编辑器收集品质字段差异
  var qualityObj = {};
  var qualityOk = true;
  document.querySelectorAll('#emaQualityRows .ama-q-val').forEach(function(valEl, i) {
    var fc = (document.querySelectorAll('#emaQualityRows .ema-q-field')[i] || {}).value || '';
    var n = parseFloat(valEl.value);
    if (!fc) return; // 未选字段则跳过
    if (!isFinite(n)) { qualityOk = false; return; }
    qualityObj[fc] = n;
  });
  if (!qualityOk) { showToast(t('品质字段值必须是数字'), 'error'); return; }
  var quality = Object.keys(qualityObj).length ? JSON.stringify(qualityObj) : null;
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  var params = {
    id: id == null ? undefined : id,
    item_code: itemEl ? itemEl.value : '',
    alt_name: nameEl ? nameEl.value.trim() : '',
    unit_price: price,
    quality_json: quality || null,
    note: noteEl ? noteEl.value.trim() : '',
  };
  var res = await window.api.econ.upsertAlternative(params, tok);
  if (_econUnwrap(res) == null) { showToast(_econErrMsg(res, t('保存失败')), 'error'); return; }
  _econAltItemCode = params.item_code;
  closeModal();
  showToast(t('已保存'), 'success');
  renderEconomicsCenter();
};

window._econDeleteAlternative = async function (id) {
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  showModal(t('删除候选'),
    '<div style="line-height:1.7;color:var(--text-secondary)">' + escapeHtml(t('确定删除该候选原料吗？')) + '</div>',
    '<button class="gw-btn" ' + gwAction('econ.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="gw-btn danger" ' + gwAction('econ.confirmDeleteAlternative', id, tok) + '>' + t('删除') + '</button>',
    false);
};

window._econConfirmDeleteAlternative = async function (id, tok) {
  var res = await window.api.econ.deleteAlternative(id, tok);
  if (_econUnwrap(res) == null) { showToast(_econErrMsg(res, t('删除失败')), 'error'); return; }
  closeModal();
  showToast(t('已删除'), 'success');
  renderEconomicsCenter();
};

// ════════════════════════════════════════════════════════════════════════════
// Tab 1 · 价格账套（账套列表 + 选中账套价格明细）
// ════════════════════════════════════════════════════════════════════════════
async function _econRenderBooks() {
  var host = document.getElementById('econTabBody');
  if (!host) return;
  var canEdit = !window.isOperatorRole || !window.isOperatorRole();

  var books = [];
  try { books = _econUnwrap(await window.api.econ.listBooks()) || []; } catch (e) { /* ignore */ }

  // 选中项容错：默认取激活账套 → 首个
  if (_econActiveBookId == null || !books.some(function (b) { return b.id === _econActiveBookId; })) {
    var act = books.filter(function (b) { return b.is_active; })[0] || books[0];
    _econActiveBookId = act ? act.id : null;
  }

  var left = '<div style="width:320px;flex-shrink:0;border-right:1px solid var(--border);padding-right:12px">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">' +
      '<div style="font-weight:600">' + escapeHtml(t('价格账套')) + '</div>' +
      (canEdit ? '<button class="gw-btn primary" ' + gwAction('econ.editBook', null) + '>+ ' + t('新建账套') + '</button>' : '') +
    '</div>';
  if (books.length === 0) {
    left += gwEmptyState({
      icon: 'chart',
      title: '暂无价格账套',
      reason: '创建账套后可维护原料/产品/能源单价',
      actions: _econDemoActions().concat(canEdit ? [{ label: '去新建账套', onclick: '_econEditBook(null)', variant: 'outline' }] : []),
    });
  } else {
    left += '<div style="display:flex;flex-direction:column;gap:6px">';
    books.forEach(function (b) {
      var selected = b.id === _econActiveBookId;
      left += '<div ' + gwAction('econ.selectBook', b.id) + ' style="cursor:pointer;padding:10px;border-radius:6px;border:1px solid ' +
        (selected ? 'var(--accent)' : 'var(--border)') + ';background:' +
        (selected ? 'var(--color-bg-elevated)' : 'transparent') + '">' +
        '<div style="display:flex;align-items:center;gap:6px">' +
          '<span style="font-weight:600">' + escapeHtml(b.name) + '</span>' +
          (b.is_active ? '<span class="gw-tag tag-ready"><span class="dot"></span>' + t('已激活') + '</span>' : '') +
        '</div>' +
        '<div class="text-xs" style="color:var(--text-muted);margin-top:2px">' +
          escapeHtml(b.currency || 'CNY') + (b.effective_from ? ' · ' + escapeHtml(t('生效')) + ' ' + escapeHtml(b.effective_from) : '') +
        '</div>' +
        (canEdit ? '<div style="display:flex;gap:6px;margin-top:8px">' +
          (b.is_active ? '' : '<button class="gw-btn" ' + gwAction('econ.activateBook', b.id) + '>' + t('激活') + '</button>') +
          '<button class="gw-btn" ' + gwAction('econ.editBook', b.id) + '>' + t('编辑') + '</button>' +
          '<button class="gw-btn danger" ' + gwAction('econ.deleteBook', b.id) + '>' + t('删除') + '</button>' +
        '</div>' : '') +
        '</div>';
    });
    left += '</div>';
  }
  left += '</div>';

  var right = '<div style="flex:1;min-width:0;padding-left:16px" id="econPricePanel"></div>';

  host.innerHTML = '<div style="display:flex;gap:0;align-items:flex-start">' + left + right + '</div>';
  await _econRenderPrices();
}

window._econSelectBook = function (id) { _econActiveBookId = id; _econRenderBooks(); };

async function _econRenderPrices() {
  var panel = document.getElementById('econPricePanel');
  if (!panel) return;
  var canEdit = !window.isOperatorRole || !window.isOperatorRole();
  if (_econActiveBookId == null) {
    panel.innerHTML = gwEmpty({ icon: 'info', title: t('请选择或创建一个账套') });
    return;
  }
  var prices = [];
  try { prices = _econUnwrap(await window.api.econ.listPrices(_econActiveBookId)) || []; } catch (e) { /* ignore */ }

  var head = '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">' +
    '<div style="font-weight:600">' + escapeHtml(t('价格明细')) + '</div>' +
    (canEdit ? '<button class="gw-btn primary" ' + gwAction('econ.editPrice') + '>+ ' + t('新增单价') + '</button>' : '') +
    '</div>';

  if (prices.length === 0) {
    panel.innerHTML = head + gwEmpty({ icon: 'chart', title: t('该账套暂无价格'), desc: t('先在「条目与绑定」创建条目，再于此录入单价') });
    return;
  }
  var rows = '';
  prices.forEach(function (p) {
    rows += '<tr>' +
      '<td>' + escapeHtml(p.item_name || p.item_code) + '</td>' +
      '<td><span class="gw-tag tag-calling">' + escapeHtml(t(ECON_ITEM_TYPES[p.item_type] || p.item_type || '—')) + '</span></td>' +
      '<td class="mono-num" style="text-align:right">' + escapeHtml(String(p.unit_price)) + '</td>' +
      '<td>' + escapeHtml(p.unit || '—') + '</td>' +
      (canEdit ? '<td style="text-align:right">' +
        '<button class="gw-btn" data-econ-action="edit-price" data-item-code="' + escapeHtml(p.item_code) + '" data-unit-price="' + escapeHtml(String(p.unit_price)) + '" data-unit="' + escapeHtml(p.unit || '') + '">' + t('编辑') + '</button> ' +
        '<button class="gw-btn danger" data-econ-action="delete-price" data-item-code="' + escapeHtml(p.item_code) + '">' + t('删除') + '</button>' +
      '</td>' : '') +
      '</tr>';
  });
  panel.innerHTML = head +
    '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>' + t('条目') + '</th><th>' + t('类型') + '</th><th style="text-align:right">' + t('单价') + '</th><th>' + t('单位') + '</th>' +
      (canEdit ? '<th style="text-align:right">' + t('操作') + '</th>' : '') +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  // R7：只对本面板委托固定动作；所有参数来自 text data 属性，不执行拼接脚本。
  panel.onclick = function (event) {
    var target = event.target && event.target.closest ? event.target.closest('[data-econ-action]') : null;
    if (!target) return;
    var code = target.getAttribute('data-item-code') || '';
    if (target.getAttribute('data-econ-action') === 'edit-price') _econEditPrice(code, parseFloat(target.getAttribute('data-unit-price') || '0'), target.getAttribute('data-unit') || '');
    if (target.getAttribute('data-econ-action') === 'delete-price') _econDeletePrice(code);
  };
}

// ── 账套增改 ──
window._econEditBook = function (id) {
  var book = null;
  (async function () {
    if (id != null) {
      try {
        var books = _econUnwrap(await window.api.econ.listBooks()) || [];
        book = books.filter(function (b) { return b.id === id; })[0] || null;
      } catch (e) { /* ignore */ }
    }
    var b = book || {};
    var body = '<div style="display:flex;flex-direction:column;gap:10px">' +
      _econField(t('账套名称'), '<input id="ebName" class="gw-input" style="width:100%" value="' + escapeHtml(b.name || '') + '">') +
      _econField(t('币种'), '<input id="ebCurrency" class="gw-input" style="width:100%" value="' + escapeHtml(b.currency || 'CNY') + '">') +
      _econField(t('生效日期（可空）'), '<input id="ebEff" class="gw-input" style="width:100%" placeholder="YYYY-MM-DD" value="' + escapeHtml(b.effective_from || '') + '">') +
      _econField(t('备注'), '<input id="ebNote" class="gw-input" style="width:100%" value="' + escapeHtml(b.note || '') + '">') +
      '</div>';
    var footer = '<button class="gw-btn" ' + gwAction('econ.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="gw-btn primary" ' + gwAction('econ.saveBook', id) + '>' + t('保存') + '</button>';
    showModal(id != null ? t('编辑账套') : t('新建账套'), body, footer, false);
  })();
};

window._econSaveBook = async function (id) {
  var name = (document.getElementById('ebName') || {}).value || '';
  if (!name.trim()) { showToast(t('账套名称不能为空'), 'error'); return; }
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证才能保存'), 'error'); return; }
  var params = {
    id: id != null ? id : undefined,
    name: name.trim(),
    currency: ((document.getElementById('ebCurrency') || {}).value || 'CNY').trim(),
    effective_from: ((document.getElementById('ebEff') || {}).value || '').trim(),
    note: ((document.getElementById('ebNote') || {}).value || '').trim(),
  };
  var res = await window.api.econ.upsertBook(params, tok);
  if (_econUnwrap(res) == null) { showToast(_econErrMsg(res, t('保存失败')), 'error'); return; }
  closeModal();
  showToast(t('已保存'), 'success');
  renderEconomicsCenter();
};

window._econActivateBook = async function (id) {
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  var res = await window.api.econ.activateBook(id, tok);
  if (_econUnwrap(res) == null) { showToast(_econErrMsg(res, t('激活失败')), 'error'); return; }
  showToast(t('账套已激活'), 'success');
  renderEconomicsCenter();
};

window._econDeleteBook = function (id) {
  showModal(t('删除账套'),
    '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
      t('删除账套将同时删除其全部价格明细，且不可恢复。确认删除？') + '</div>',
    '<button class="gw-btn" ' + gwAction('econ.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="gw-btn danger" ' + gwAction('econ.doDeleteBook', id) + '>' + t('确认删除') + '</button>', false);
};
window._econDoDeleteBook = async function (id) {
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  var res = await window.api.econ.deleteBook(id, tok);
  if (_econUnwrap(res) == null) { showToast(_econErrMsg(res, t('删除失败')), 'error'); return; }
  closeModal();
  _econActiveBookId = null;
  showToast(t('已删除'), 'success');
  renderEconomicsCenter();
};

// ── 单价增改 ──
window._econEditPrice = function (itemCode, unitPrice, unit) {
  (async function () {
    var items = [];
    try { items = _econUnwrap(await window.api.econ.listItems()) || []; } catch (e) { /* ignore */ }
    var isEdit = itemCode != null;
    var opts = items.map(function (it) {
      var sel = (isEdit && it.item_code === itemCode) ? ' selected' : '';
      return '<option value="' + escapeHtml(it.item_code) + '"' + sel + '>' +
        escapeHtml(it.name + ' (' + t(ECON_ITEM_TYPES[it.item_type] || it.item_type) + ')') + '</option>';
    }).join('');
    var body = '<div style="display:flex;flex-direction:column;gap:10px">' +
      _econField(t('条目'), isEdit
        ? '<input class="gw-input" style="width:100%" value="' + escapeHtml(itemCode) + '" disabled><input type="hidden" id="epItem" value="' + escapeHtml(itemCode) + '">'
        : ('<select id="epItem" class="gw-select" style="width:100%">' + opts + '</select>')) +
      _econField(t('单价（C 级机密，仅本地）'), '<input id="epPrice" class="gw-input mono-num" style="width:100%" value="' + escapeHtml(unitPrice != null ? String(unitPrice) : '') + '">') +
      _econField(t('单位（空=用条目默认单位）'), '<input id="epUnit" class="gw-input" style="width:100%" value="' + escapeHtml(unit || '') + '">') +
      '</div>';
    var footer = '<button class="gw-btn" ' + gwAction('econ.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="gw-btn primary" ' + gwAction('econ.savePrice') + '>' + t('保存') + '</button>';
    if (!isEdit && items.length === 0) {
      body = '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        t('尚无可计价条目，请先在「条目与绑定」创建条目。') + '</div>';
      footer = '<button class="gw-btn primary" ' + gwAction('econ.closeModal') + '>' + t('我知道了') + '</button>';
    }
    showModal(isEdit ? t('编辑单价') : t('新增单价'), body, footer, false);
  })();
};

window._econSavePrice = async function () {
  var item = (document.getElementById('epItem') || {}).value || '';
  if (!item) { showToast(t('请选择条目'), 'error'); return; }
  var price = parseFloat((document.getElementById('epPrice') || {}).value);
  if (!isFinite(price)) { showToast(t('单价必须是有效数字'), 'error'); return; }
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  var res = await window.api.econ.upsertPrice({
    book_id: _econActiveBookId, item_code: item, unit_price: price,
    unit: ((document.getElementById('epUnit') || {}).value || '').trim(),
  }, tok);
  if (_econUnwrap(res) == null) { showToast(_econErrMsg(res, t('保存失败')), 'error'); return; }
  closeModal();
  showToast(t('已保存'), 'success');
  _econRenderPrices();
};

window._econDeletePrice = async function (itemCode) {
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  var res = await window.api.econ.deletePrice(_econActiveBookId, itemCode, tok);
  if (_econUnwrap(res) == null) { showToast(_econErrMsg(res, t('删除失败')), 'error'); return; }
  showToast(t('已删除'), 'success');
  _econRenderPrices();
};

// ════════════════════════════════════════════════════════════════════════════
// Tab 2 · 条目与绑定（econ_items + econ_field_links）
// ════════════════════════════════════════════════════════════════════════════
async function _econRenderItems() {
  var host = document.getElementById('econTabBody');
  if (!host) return;
  var canEdit = !window.isOperatorRole || !window.isOperatorRole();
  await window.gwFieldLabelInit();

  var items = [], links = [];
  try { items = _econUnwrap(await window.api.econ.listItems()) || []; } catch (e) { /* ignore */ }
  try { links = _econUnwrap(await window.api.econ.listFieldLinks()) || []; } catch (e) { /* ignore */ }

  // ── 条目目录 ──
  var itemHead = '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">' +
    '<div style="font-weight:600">' + escapeHtml(t('可计价条目目录')) + '</div>' +
    (canEdit ? '<button class="gw-btn primary" ' + gwAction('econ.editItem', null) + '>+ ' + t('新建条目') + '</button>' : '') +
    '</div>';
  var itemTable;
  if (items.length === 0) {
    itemTable = gwEmpty({ icon: 'chart', title: t('暂无条目'), desc: t('条目 = 原料/产品/能源的可计价单元') });
  } else {
    var irows = '';
    items.forEach(function (it) {
      irows += '<tr>' +
        '<td class="mono text-xs">' + escapeHtml(it.item_code) + '</td>' +
        '<td>' + escapeHtml(it.name) + '</td>' +
        '<td><span class="gw-tag tag-calling">' + escapeHtml(t(ECON_ITEM_TYPES[it.item_type] || it.item_type)) + '</span></td>' +
        '<td>' + escapeHtml(it.default_unit || '—') + '</td>' +
        (canEdit ? '<td style="text-align:right">' +
          '<button class="gw-btn" ' + gwAction('econ.editItem', it.item_code) + '>' + t('编辑') + '</button> ' +
          '<button class="gw-btn danger" ' + gwAction('econ.deleteItem', it.item_code) + '>' + t('删除') + '</button>' +
        '</td>' : '') +
        '</tr>';
    });
    itemTable = '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>' + t('编码') + '</th><th>' + t('名称') + '</th><th>' + t('类型') + '</th><th>' + t('默认单位') + '</th>' +
      (canEdit ? '<th style="text-align:right">' + t('操作') + '</th>' : '') +
      '</tr></thead><tbody>' + irows + '</tbody></table></div>';
  }

  // ── 字段绑定 ──
  var linkHead = '<div style="display:flex;align-items:center;justify-content:space-between;margin:20px 0 8px">' +
    '<div style="font-weight:600">' + escapeHtml(t('字段 → 条目绑定')) + '</div>' +
    (canEdit ? '<button class="gw-btn primary" ' + gwAction('econ.editLink') + '>+ ' + t('新增绑定') + '</button>' : '') +
    '</div>';
  var linkTable;
  if (links.length === 0) {
    linkTable = gwEmptyState({
      icon: 'info',
      title: '暂无字段绑定',
      reason: '把工艺字段（消耗量/产出量）绑定到条目，核算引擎据此取量',
      actions: _econDemoActions().concat(canEdit ? [{ label: '去新增绑定', onclick: '_econEditLink()', variant: 'outline' }] : []),
    });
  } else {
    var lrows = '';
    links.forEach(function (lk) {
      var fieldLabel = lk.field_name || window.gwFieldLabel(lk.field_code);
      lrows += '<tr>' +
        '<td><span title="' + escapeHtml(lk.field_code) + '">' + escapeHtml(fieldLabel) + '</span></td>' +
        '<td>' + escapeHtml(lk.item_name || lk.item_code) + '</td>' +
        '<td><span class="gw-tag">' + escapeHtml(t(ECON_LINK_ROLES[lk.link_role] || lk.link_role)) + '</span></td>' +
        '<td><span class="gw-tag">' + escapeHtml(t(lk.measurement_role === 'quantity' ? '数量' : '待审核')) + ' / ' + escapeHtml(t(lk.pricing_eligibility === 'approved_conversion' ? '已审核换算' : (lk.pricing_eligibility === 'direct' ? '直接计价' : '禁止计价'))) + '</span></td>' +
        '<td><span class="gw-tag ' + (Number(lk.required_for_formal_calc) === 1 ? 'tag-warning' : 'tag-draft') + '">' + escapeHtml(Number(lk.required_for_formal_calc) === 1 ? t('正式核算必填') : t('非必填')) + '</span></td>' +
        (canEdit ? '<td style="text-align:right">' +
          '<button class="gw-btn danger" ' + gwAction('econ.deleteLink', lk.field_code) + '>' + t('删除') + '</button>' +
        '</td>' : '') +
        '</tr>';
    });
    linkTable = '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>' + t('字段名') + '</th><th>' + t('绑定条目') + '</th><th>' + t('角色') + '</th><th>' + t('计价资格') + '</th><th>' + t('完整性') + '</th>' +
      (canEdit ? '<th style="text-align:right">' + t('操作') + '</th>' : '') +
      '</tr></thead><tbody>' + lrows + '</tbody></table></div>';
  }

  host.innerHTML = itemHead + itemTable + linkHead + linkTable;
}

// ── 条目增改 ──
var _ECON_ITEM_UNITS = ['t', 'kg', 'kWh', 'MWh', 'Nm3', 'm3', 'GJ', 'MJ', 'L', 'gal', '件', 'set'];

window._econEditItem = function (code) {
  (async function () {
    var it = {};
    if (code != null) {
      try {
        var items = _econUnwrap(await window.api.econ.listItems()) || [];
        it = items.filter(function (x) { return x.item_code === code; })[0] || {};
      } catch (e) { /* ignore */ }
    }
    // 从字段字典补充单位候选
    var extraUnits = [];
    try {
      var _fr2 = await window.api.dict.listFields();
      var _flds = (_fr2 && _fr2.ok && Array.isArray(_fr2.data)) ? _fr2.data : (Array.isArray(_fr2) ? _fr2 : []);
      _flds.forEach(function(f) { if (f.unit && !_ECON_ITEM_UNITS.includes(f.unit) && !extraUnits.includes(f.unit)) extraUnits.push(f.unit); });
    } catch (e) { /* ignore */ }
    var allUnits = _ECON_ITEM_UNITS.concat(extraUnits);

    var isEdit = code != null;
    var typeOpts = Object.keys(ECON_ITEM_TYPES).map(function (k) {
      return '<option value="' + k + '"' + (it.item_type === k ? ' selected' : '') + '>' + t(ECON_ITEM_TYPES[k]) + '</option>';
    }).join('');
    var codeSuggestions = '<datalist id="eiCodeList"><option value="raw_"><option value="prod_"><option value="energy_electricity"><option value="energy_natural_gas"><option value="energy_steam_mp"><option value="energy_steam_hp"><option value="energy_steam_lp"></datalist>';
    var unitDatalist = '<datalist id="eiUnitList">' + allUnits.map(function(u) { return '<option value="' + escapeHtml(u) + '">'; }).join('') + '</datalist>';
    var body = codeSuggestions + unitDatalist + '<div style="display:flex;flex-direction:column;gap:10px">' +
      _econField(t('条目编码'), isEdit
        ? '<input class="gw-input mono-num" style="width:100%" value="' + escapeHtml(code) + '" disabled><input type="hidden" id="eiCode" value="' + escapeHtml(code) + '">'
        : '<input id="eiCode" class="gw-input mono-num" style="width:100%" list="eiCodeList" placeholder="raw_ / prod_ / energy_">') +
      _econField(t('类型'), '<select id="eiType" class="gw-select" style="width:100%">' + typeOpts + '</select>') +
      _econField(t('名称'), '<input id="eiName" class="gw-input" style="width:100%" value="' + escapeHtml(it.name || '') + '">') +
      _econField(t('默认单位'), '<input id="eiUnit" class="gw-input" style="width:100%" list="eiUnitList" placeholder="t / kWh / Nm3 / GJ" value="' + escapeHtml(it.default_unit || '') + '">') +
      _econField(t('备注'), '<input id="eiNote" class="gw-input" style="width:100%" value="' + escapeHtml(it.note || '') + '">') +
      '</div>';
    var footer = '<button class="gw-btn" ' + gwAction('econ.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="gw-btn primary" ' + gwAction('econ.saveItem') + '>' + t('保存') + '</button>';
    showModal(isEdit ? t('编辑条目') : t('新建条目'), body, footer, false);
  })();
};

window._econSaveItem = async function () {
  var code = ((document.getElementById('eiCode') || {}).value || '').trim();
  if (!code) { showToast(t('条目编码不能为空'), 'error'); return; }
  var name = ((document.getElementById('eiName') || {}).value || '').trim();
  if (!name) { showToast(t('名称不能为空'), 'error'); return; }
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  var res = await window.api.econ.upsertItem({
    item_code: code,
    item_type: (document.getElementById('eiType') || {}).value || 'raw',
    name: name,
    default_unit: ((document.getElementById('eiUnit') || {}).value || '').trim(),
    note: ((document.getElementById('eiNote') || {}).value || '').trim(),
  }, tok);
  if (_econUnwrap(res) == null) { showToast(_econErrMsg(res, t('保存失败')), 'error'); return; }
  closeModal();
  showToast(t('已保存'), 'success');
  _econRenderItems();
};

window._econDeleteItem = async function (code) {
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  var res = await window.api.econ.deleteItem(code, tok);
  if (_econUnwrap(res) == null) { showToast(_econErrMsg(res, t('删除失败（可能仍被价格/绑定引用）')), 'error'); return; }
  showToast(t('已删除'), 'success');
  _econRenderItems();
};

// ── 字段绑定增改 ──
window._econEditLink = function () {
  (async function () {
    var items = [], fields = [];
    try { items = _econUnwrap(await window.api.econ.listItems()) || []; } catch (e) { /* ignore */ }
    try {
      var fr = await window.api.dict.listFields();
      fields = (fr && fr.ok && Array.isArray(fr.data)) ? fr.data : (Array.isArray(fr) ? fr : []);
    } catch (e) { /* ignore */ }
    if (items.length === 0) {
      showModal(t('新增绑定'),
        '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' + t('尚无可计价条目，请先创建条目。') + '</div>',
        '<button class="gw-btn primary" ' + gwAction('econ.closeModal') + '>' + t('我知道了') + '</button>', false);
      return;
    }
    var fieldOpts = fields.map(function (f) {
      return '<option value="' + escapeHtml(f.field_code) + '">' + escapeHtml((f.field_name || f.field_code) + ' [' + escapeHtml(f.field_code) + ']') + '</option>';
    }).join('');
    var itemOpts = items.map(function (it) {
      return '<option value="' + escapeHtml(it.item_code) + '">' + escapeHtml(it.name + ' (' + t(ECON_ITEM_TYPES[it.item_type] || it.item_type) + ')') + '</option>';
    }).join('');
    var roleOpts = Object.keys(ECON_LINK_ROLES).map(function (k) {
      return '<option value="' + k + '">' + t(ECON_LINK_ROLES[k]) + '</option>';
    }).join('');
    var noFields = !fieldOpts;
    var fieldInput = noFields
      ? '<div class="gw-card" style="padding:8px 10px;color:var(--warning);font-size:calc(12px * var(--font-scale))">' + t('暂无可选字段，请先在工艺组态中心维护字段字典') + '</div>'
      : '<select id="elField" class="gw-select" style="width:100%">' + fieldOpts + '</select>';
    var body = '<div style="display:flex;flex-direction:column;gap:10px">' +
      _econField(t('工艺字段'), fieldInput) +
      _econField(t('绑定条目'), '<select id="elItem" class="gw-select" style="width:100%">' + itemOpts + '</select>') +
      _econField(t('角色'), '<select id="elRole" class="gw-select" style="width:100%">' + roleOpts + '</select>') +
      _econField(t('计量角色'), '<select id="elMeasurementRole" class="gw-select" style="width:100%"><option value="quantity">' + t('数量') + '</option></select>') +
      _econField(t('计价资格'), '<select id="elPricingEligibility" class="gw-select" style="width:100%"><option value="direct">' + t('直接计价') + '</option><option value="approved_conversion">' + t('已审核换算') + '</option></select>') +
      _econField(t('正式性'), '<label style="display:flex;align-items:flex-start;gap:8px;line-height:1.5"><input id="elRequired" type="checkbox" checked><span>' + escapeHtml(t('缺失时禁止将本任务经济结果作为正式结论')) + '</span></label>') +
      '</div>';
    var footer = '<button class="gw-btn" ' + gwAction('econ.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="gw-btn primary"' + (noFields ? ' disabled' : '') + ' ' + gwAction('econ.saveLink') + '>' + t('保存') + '</button>';
    showModal(t('新增绑定'), body, footer, false);
  })();
};

window._econSaveLink = async function () {
  var fc = ((document.getElementById('elField') || {}).value || '').trim();
  if (!fc) { showToast(t('请先在工艺组态中心维护字段字典后再选择字段'), 'error'); return; }
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  var res = await window.api.econ.upsertFieldLink({
    field_code: fc,
    item_code: (document.getElementById('elItem') || {}).value || '',
    link_role: (document.getElementById('elRole') || {}).value || 'consume',
    measurement_role: (document.getElementById('elMeasurementRole') || {}).value || 'quantity',
    pricing_eligibility: (document.getElementById('elPricingEligibility') || {}).value || 'direct',
    required_for_formal_calc: !!((document.getElementById('elRequired') || {}).checked),
  }, tok);
  if (_econUnwrap(res) == null) { showToast(_econErrMsg(res, t('保存失败')), 'error'); return; }
  closeModal();
  showToast(t('已保存'), 'success');
  _econRenderItems();
};

window._econDeleteLink = async function (fc) {
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  var res = await window.api.econ.deleteFieldLink(fc, tok);
  if (_econUnwrap(res) == null) { showToast(_econErrMsg(res, t('删除失败')), 'error'); return; }
  showToast(t('已删除'), 'success');
  _econRenderItems();
};

// ── 表单字段封装 ──
function _econField(label, inputHtml) {
  return '<div><div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:4px">' + escapeHtml(label) + '</div>' + inputHtml + '</div>';
}

// ── P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）───────────────
// 迁移纪律：handler 只转调本文件已有的全局函数/业务逻辑，不重写行为；el === 触发元素。
gwRegisterActions({
  // 顶部 Tab 切换
  'econ.switchTab': function (tab) { _econSwitchTab(tab); },

  // 核算总览
  'econ.selectCalcTask': function (el) { _econSelectCalcTask(el.value); },
  'econ.refreshAnalysis': function () { _econRefreshAnalysis(); },
  'econ.saveSnapshot': function () { _econSaveSnapshot(); },
  'econ.showQuickSetup': function (processCode) { _econShowQuickSetup(processCode); },
  'econ.launchOptimize': function (processCode) { _econLaunchOptimize(processCode); },
  'econ.createBatchRun': function (type) { _econCreateBatchRun(type); },
  'econ.openBatchRunTrace': function (runId) { _econOpenBatchRunTrace(runId); },
  'econ.breakEvenPurchasePrice': function () { window._econBreakEvenPurchasePrice(); },

  // H2 快速核算向导
  'econ.hideQuickSetupPanel': function () {
    var panel = document.getElementById('econQuickSetupPanel');
    if (panel) panel.style.display = 'none';
  },
  'econ.submitQuickSetup': function (processCode) { _econSubmitQuickSetup(processCode); },

  // E5 自动寻优
  'econ.refreshOptimStatus': function (processCode) { _econRefreshOptimStatus(processCode); },
  'econ.clearOptimPanel': function () {
    var panel = document.getElementById('econOptimPanel');
    if (panel) panel.innerHTML = '';
  },

  // 碳排核算
  'econ.showCarbonFactorModal': function (energyType) { _econShowCarbonFactorModal(energyType); },
  'econ.deleteCarbonFactor': function (energyType) { _econDeleteCarbonFactor(energyType); },
  'econ.saveCarbonFactor': function () { _econSaveCarbonFactor(); },

  // What-if 推演
  'econ.whatIfSliderInput': _econWhatIfSliderInput,
  'econ.whatIfNumberInput': _econWhatIfNumberInput,
  'econ.resetWhatIf': function () { _econResetWhatIf(); },
  'econ.restoreBaseline': function () { window.econRestoreBaseline(); },
  // 🔴 地雷：test/run-tests.js:10475 写死断言 onclick="_econTransferToScaleup\(\)"，
  // 迁移后该内联字面量已不存在，新 action 名为 econ.transferToScaleup（需同步改断言）。
  'econ.transferToScaleup': function () { window._econTransferToScaleup(); },
  'econ.saveWhatIfRun': function () { window.econSaveWhatIfRun(); },
  'econ.replayWhatIfRun': function () { window.econReplayWhatIfRun(); },

  // 原料替代经济评估
  'econ.evaluateAlternative': function (id) { _econEvaluateAlternative(id); },
  'econ.editAlternative': function (id) { _econEditAlternative(id); },
  'econ.deleteAlternative': function (id) { _econDeleteAlternative(id); },
  'econ.selectAltItem': function (el) { _econSelectAltItem(el.value); },
  'econ.compareAllAlternatives': function () { _econCompareAllAlternatives(); },
  'econ.removeQualityRow': function (el) { el.parentElement.remove(); },
  'econ.qualityAddRow': function () { _econQualityAddRow(); },
  'econ.saveAlternative': function (id) { _econSaveAlternative(id); },
  'econ.confirmDeleteAlternative': function (id, tok) { _econConfirmDeleteAlternative(id, tok); },

  // 价格账套
  'econ.selectBook': function (id) { _econSelectBook(id); },
  // 原内联为 event.stopPropagation() + 具体操作；gwAction 委托下点击只命中最近的
  // data-action 元素（不会再冒泡触发外层卡片的 econ.selectBook），stopPropagation 已无实际
  // 效果差异，但为保持原语句顺序原样保留调用。
  'econ.activateBook': function (id, el, ev) { if (ev) ev.stopPropagation(); _econActivateBook(id); },
  'econ.editBook': function (id, el, ev) { if (ev) ev.stopPropagation(); _econEditBook(id); },
  'econ.deleteBook': function (id, el, ev) { if (ev) ev.stopPropagation(); _econDeleteBook(id); },
  'econ.saveBook': function (id) { _econSaveBook(id); },
  'econ.doDeleteBook': function (id) { _econDoDeleteBook(id); },
  'econ.editPrice': function () { _econEditPrice(); },
  'econ.savePrice': function () { _econSavePrice(); },

  // 条目与绑定
  'econ.editItem': function (code) { _econEditItem(code); },
  'econ.deleteItem': function (code) { _econDeleteItem(code); },
  'econ.editLink': function () { _econEditLink(); },
  'econ.deleteLink': function (fc) { _econDeleteLink(fc); },
  'econ.saveItem': function () { _econSaveItem(); },
  'econ.saveLink': function () { _econSaveLink(); },

  // 通用
  'econ.closeModal': function () { closeModal(); },
});
