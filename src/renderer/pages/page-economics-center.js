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
var _econTab = 'overview';     // overview / energy / carbon / whatif / substitution / books / items
var _econTaskId = null;        // 当前核算任务
var _econActiveBookId = null;  // 当前选中的账套（价格明细面板）
var _econWhatIfFields = [];
var _econWhatIfOverrides = {};
var _econWhatIfTimer = null;
var _econWhatIfSeq = 0;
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
  if (res && typeof res === 'object' && res.ok === false) return res.errorMsg || res.error || fallback;
  return fallback;
}

var ECON_ITEM_TYPES = { raw: '原料', product: '产品', energy: '能源' };
var ECON_LINK_ROLES = { consume: '消耗量', output: '产出量' };

async function renderEconomicsCenter() {
  var el = getPageContentEl();
  if (!el) return;
  if (window.currentEconTaskId) _econTaskId = parseInt(String(window.currentEconTaskId), 10);
  var canManage = !window.isOperatorRole || !window.isOperatorRole();

  var tabs = [
    { id: 'overview', label: t('核算总览') },
    { id: 'energy', label: t('能耗成本') },
    { id: 'carbon', label: t('碳排核算') },
    { id: 'whatif', label: t('What-if') },
    { id: 'substitution', label: t('原料替代') },
  ];
  if (canManage) {
    tabs.push({ id: 'books', label: t('价格账套') });
    tabs.push({ id: 'items', label: t('条目与绑定') });
  } else if (_econTab === 'books' || _econTab === 'items') {
    _econTab = 'overview';
  }
  var tabBar = '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">';
  tabs.forEach(function (tb) {
    tabBar += '<button class="gw-btn' + (_econTab === tb.id ? ' primary' : '') + '" ' +
      'onclick="_econSwitchTab(\'' + tb.id + '\')">' + escapeHtml(tb.label) + '</button>';
  });
  tabBar += '<span style="flex:1"></span>' +
    '<span class="gw-tag neutral" style="display:inline-flex;align-items:center;gap:4px">' +
      icon('lock', { size: 12 }) + ' ' + escapeHtml(t('价格为本地机密，永不外发')) + '</span>' +
    '</div>';

  var body = '<div id="econTabBody" class="flex-1 overflow-auto p-4"></div>';
  el.innerHTML = '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' + tabBar + body + '</div></div>';

  if (_econTab === 'overview') await _econRenderOverview();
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
  return '<select class="gw-input" style="min-width:320px;max-width:520px" onchange="_econSelectCalcTask(this.value)">' + opts + '</select>';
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
  return '<div class="gw-tag warning" style="display:inline-flex;align-items:center;gap:6px">' +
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
    return '<tr>' +
      '<td>' + escapeHtml(line.name || line.item_code || '—') + '</td>' +
      '<td class="mono-num text-xs">' + escapeHtml(line.field_code || '—') + '</td>' +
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

function _econWarningsHtml(warnings) {
  if (!warnings || !warnings.length) return '';
  return '<div style="margin-top:12px;border:1px solid var(--warning);border-radius:6px;padding:10px;background:var(--bg-secondary)">' +
    '<div style="font-weight:600;margin-bottom:6px;color:var(--warning)">' + escapeHtml(t('核算降级提示')) + '</div>' +
    '<ul style="margin:0;padding-left:18px;color:var(--text-secondary);line-height:1.7">' +
      warnings.map(function (w) { return '<li>' + escapeHtml(w) + '</li>'; }).join('') +
    '</ul></div>';
}

function _econSnapshotsHtml(rows, currency) {
  if (!rows || !rows.length) {
    return gwEmpty({ icon: 'archive', title: t('暂无核算快照'), desc: t('保存快照后可回看当时账套、成本、收入和毛利') });
  }
  var body = rows.map(function (row) {
    return '<tr>' +
      '<td class="mono-num">#' + row.id + '</td>' +
      '<td class="mono-num text-xs">' + escapeHtml(formatDate(row.created_at)) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + _econMoney(row.product_revenue, currency) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + _econMoney(row.raw_cost + row.energy_cost, currency) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + _econMoney(row.gross_margin, currency) + '</td>' +
      '<td class="mono-num text-xs">' + escapeHtml(_econShortHash(row.sha256)) + '</td>' +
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
    host.innerHTML = gwEmpty({ icon: 'list', title: t('暂无可核算任务'), desc: t('先在分析任务中心创建并录入任务数据') });
    return;
  }

  var picker = _econTaskPickerHtml(tasks);
  var calcRes = null, snaps = [];
  try { calcRes = await window.api.econ.calcTask(_econTaskId); } catch (e) { calcRes = null; }
  var calc = _econUnwrap(calcRes);
  if (!calc) {
    host.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' + picker +
      '<button class="gw-btn" onclick="_econRefreshAnalysis()">' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button></div>' +
      gwEmpty({ icon: 'alert', title: t('核算失败'), desc: _econErrMsg(calcRes, t('无法读取经济核算结果')) });
    return;
  }
  try { snaps = _econUnwrap(await window.api.econ.listSnapshots(_econTaskId, 20)) || []; } catch (e) { snaps = []; }

  var currency = calc.currency || 'CNY';
  var totalCost = (calc.raw_cost || 0) + (calc.energy_cost || 0);
  var marginRate = calc.product_revenue ? (calc.gross_margin / calc.product_revenue * 100) : 0;
  var marginTag = calc.gross_margin >= 0 ? 'success' : 'danger';
  var marginText = (isFinite(marginRate) ? marginRate.toFixed(1) : '0.0') + '%';

  host.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' + picker +
        '<button class="gw-btn" onclick="_econRefreshAnalysis()">' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button>' +
        '<button class="gw-btn primary" onclick="_econSaveSnapshot()">' + icon('archive', { size: 12 }) + ' ' + t('保存核算快照') + '</button>' +
      '</div>' + _econBoundaryNotice() +
    '</div>' +
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px">' +
      _econKpiCard(t('产品收入'), _econMoney(calc.product_revenue, currency), t('按当前账套折算'), '') +
      _econKpiCard(t('原料成本'), _econMoney(calc.raw_cost, currency), t('原料消耗量 × 单价'), '') +
      _econKpiCard(t('能耗成本'), _econMoney(calc.energy_cost, currency), t('按装置分项可下钻'), '') +
      _econKpiCard(t('毛利'), _econMoney(calc.gross_margin, currency), marginText, marginTag) +
    '</div>' +
    _econWarningsHtml(calc.warnings) +
    '<div style="display:grid;grid-template-columns:minmax(0,1.2fr) minmax(280px,0.8fr);gap:16px;margin-top:16px;align-items:start">' +
      '<div>' +
        _econCostTable(t('收入分项'), calc.product_lines, currency, false) +
        _econCostTable(t('原料成本分项'), calc.raw_lines, currency, false) +
        _econCostTable(t('能耗成本分项'), calc.energy_lines, currency, true) +
      '</div>' +
      '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary);min-width:0">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">' +
          '<div style="font-weight:600">' + escapeHtml(t('核算快照')) + '</div>' +
          '<span class="gw-tag neutral">' + escapeHtml(t('本地留痕')) + '</span>' +
        '</div>' +
        _econSnapshotsHtml(snaps, currency) +
      '</div>' +
    '</div>';
}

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

// ════════════════════════════════════════════════════════════════════════════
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
      '<button class="gw-btn" onclick="_econRefreshAnalysis()">' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button></div>' +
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
        '<button class="gw-btn" onclick="_econRefreshAnalysis()">' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button>' +
      '</div>' + _econBoundaryNotice() +
    '</div>' +
    '<div style="display:grid;grid-template-columns:minmax(260px,0.8fr) minmax(0,1.2fr);gap:16px;align-items:start">' +
      '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary)">' +
        '<div style="font-weight:600;margin-bottom:8px">' + escapeHtml(t('装置区能耗成本')) + '</div>' +
        '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
          '<th>' + t('装置区') + '</th><th>' + t('占比') + '</th><th style="text-align:right">' + t('成本') + '</th>' +
        '</tr></thead><tbody>' + areaRows + '</tbody></table></div>' +
      '</div>' +
      '<div>' + _econCostTable(t('能耗分项明细'), calc.energy_lines, currency, true) + _econWarningsHtml(calc.warnings) + '</div>' +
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
      '<button class="gw-btn" onclick="_econRefreshAnalysis()">' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button></div>' +
      gwEmpty({ icon: 'leaf', title: t('碳排核算失败'), desc: _econErrMsg(carbonRes, t('无法读取碳排核算结果')) });
    return;
  }
  var maxKg = (carbon.lines || []).reduce(function(m, line) { return Math.max(m, line.kgCo2 || 0); }, 0);
  var lineRows = (carbon.lines || []).length ? carbon.lines.map(function(line) {
    var pct = maxKg > 0 ? Math.max(4, Math.round((line.kgCo2 || 0) / maxKg * 100)) : 0;
    return '<tr>' +
      '<td>' + escapeHtml(line.name || line.energy_type || '-') + '</td>' +
      '<td class="mono-num text-xs">' + escapeHtml(line.field_code || '-') + '</td>' +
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
        '<button class="gw-btn" onclick="_econRefreshAnalysis()">' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button>' +
      '</div>' + _econBoundaryNotice() +
    '</div>' +
    '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:14px">' +
      _econKpiCard(t('总碳排'), '<span>' + _econQty(carbon.totalKgCo2) + '</span>', 'kg CO2e', '') +
      _econKpiCard(t('折合吨碳排'), '<span>' + _econQty(carbon.totalTonCo2) + '</span>', 't CO2e', '') +
      _econKpiCard(t('碳排分项数'), '<span>' + String((carbon.lines || []).length) + '</span>', t('按能源条目'), '') +
    '</div>' +
    '<div style="display:grid;grid-template-columns:minmax(0,1.4fr) minmax(320px,0.8fr);gap:16px;align-items:start">' +
      '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary)">' +
        '<div style="font-weight:600;margin-bottom:8px">' + escapeHtml(t('分能源碳排明细')) + '</div>' +
        '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
          '<th>' + t('能源') + '</th><th>' + t('字段编码') + '</th><th style="text-align:right">' + t('数量') + '</th><th>' + t('单位') + '</th>' +
          '<th style="text-align:right">' + t('因子') + '</th><th>' + t('占比') + '</th><th style="text-align:right">kg CO2e</th>' +
        '</tr></thead><tbody>' + lineRows + '</tbody></table></div>' +
        _econWarningsHtml(carbon.warnings) +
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
      '<td style="text-align:right">' + (canManage ? '<button class="gw-btn-outline" onclick="_econShowCarbonFactorModal(\'' + escapeHtml(_econJsArg(f.energy_type)) + '\')">' + icon('edit-3', { size: 12 }) + '</button> ' +
        '<button class="gw-btn-outline" onclick="_econDeleteCarbonFactor(\'' + escapeHtml(_econJsArg(f.energy_type)) + '\')">' + icon('trash', { size: 12 }) + '</button>' : '-') + '</td>' +
    '</tr>';
  }).join('') : '<tr><td colspan="5" class="gw-table-empty">' + escapeHtml(t('暂无碳排因子')) + '</td></tr>';
  return '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary)">' +
    '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">' +
      '<div style="font-weight:600">' + escapeHtml(t('碳排因子')) + '</div><span style="flex:1"></span>' +
      (canManage ? '<button class="gw-btn primary" onclick="_econShowCarbonFactorModal()">' + icon('plus', { size: 12 }) + ' ' + t('新增因子') + '</button>' : '') +
    '</div>' +
    '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>energy_type</th><th style="text-align:right">kg CO2e/unit</th><th>' + t('单位') + '</th><th>' + t('来源') + '</th><th style="text-align:right">' + t('操作') + '</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
  '</div>';
}

window._econShowCarbonFactorModal = async function(energyType) {
  var factors = [];
  try { factors = _econUnwrap(await window.api.econ.listCarbonFactors()) || []; } catch (e) { factors = []; }
  var row = energyType ? factors.find(function(f) { return f.energy_type === energyType; }) : null;
  var body =
    '<div class="form-group"><label class="form-label">energy_type</label><input id="cfEnergyType" class="form-input" value="' + escapeHtml(row ? row.energy_type : '') + '"' + (row ? ' disabled' : '') + '></div>' +
    '<div class="form-group"><label class="form-label">' + t('因子') + '</label><input id="cfFactor" class="form-input" type="number" step="0.000001" value="' + escapeHtml(row ? String(row.factor_kgco2_per_unit) : '') + '"></div>' +
    '<div class="form-group"><label class="form-label">' + t('单位') + '</label><input id="cfUnit" class="form-input" value="' + escapeHtml(row ? (row.unit || '') : 'kWh') + '"></div>' +
    '<div class="form-group"><label class="form-label">' + t('来源') + '</label><textarea id="cfSource" class="form-textarea">' + escapeHtml(row ? (row.source || '') : '') + '</textarea></div>';
  var footer = '<button class="btn btn-outline" onclick="closeModal()">' + t('取消') + '</button>' +
    '<button class="btn btn-primary" onclick="_econSaveCarbonFactor()">' + t('保存') + '</button>';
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
  var tasks = await _econLoadTasks();
  if (!tasks.length) {
    host.innerHTML = gwEmpty({ icon: 'list', title: t('暂无可推演任务'), desc: t('先在分析任务中心创建并录入任务数据') });
    return;
  }
  var picker = _econTaskPickerHtml(tasks);
  var fieldsRes = null, calcRes = null;
  try { fieldsRes = await window.api.econ.whatifFields(_econTaskId); } catch (e) { fieldsRes = null; }
  try { calcRes = await window.api.econ.calcTask(_econTaskId); } catch (e) { calcRes = null; }
  _econWhatIfFields = _econUnwrap(fieldsRes) || [];
  var calc = _econUnwrap(calcRes);
  if (!calc) {
    host.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' + picker +
      '<button class="gw-btn" onclick="_econRefreshAnalysis()">' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button></div>' +
      gwEmpty({ icon: 'alert', title: t('核算失败'), desc: _econErrMsg(calcRes, t('无法读取经济核算结果')) });
    return;
  }
  if (!_econWhatIfFields.length) {
    host.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">' + picker +
      '<button class="gw-btn" onclick="_econRefreshAnalysis()">' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button></div>' +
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
        '<span class="gw-tag neutral mono-num" id="econWhatIfVal' + idx + '">' + escapeHtml(_econQty(value)) + '</span>' +
      '</div>' +
      '<input type="range" class="gw-input" data-index="' + idx + '" min="' + escapeHtml(String(field.minValue)) + '" max="' + escapeHtml(String(field.maxValue)) + '" step="' + escapeHtml(String(field.step || 0.0001)) + '" value="' + escapeHtml(String(value)) + '" oninput="_econWhatIfSliderInput(this)" style="width:100%;padding:0">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-top:8px">' +
        '<input id="econWhatIfNum' + idx + '" class="gw-input mono-num" data-index="' + idx + '" value="' + escapeHtml(String(value)) + '" onchange="_econWhatIfNumberInput(this)" style="width:120px">' +
        '<span class="text-xs" style="color:var(--text-muted);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(rangeText) + '</span>' +
      '</div>' +
    '</div>';
  }).join('');

  host.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' + picker +
        '<button class="gw-btn" onclick="_econRefreshAnalysis()">' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button>' +
        '<button class="gw-btn" onclick="_econResetWhatIf()">' + icon('refresh', { size: 12 }) + ' ' + t('重置') + '</button>' +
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
  return entries.slice(0, 3).map(function (entry) {
    var v = parseFloat(String(entry[1] || 0));
    return '<div class="mono-num" style="font-size:calc(14px * var(--font-scale));line-height:1.5">' +
      escapeHtml(entry[0]) + ': ' + escapeHtml((v > 0 ? '+' : '') + _econQty(v)) +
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
    return '<tr>' +
      '<td class="mono-num text-xs">' + escapeHtml(fc) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + escapeHtml(_econQty(value)) + '</td>' +
      '<td class="mono-num" style="text-align:right">' + escapeHtml(delta === null || !isFinite(delta) ? '—' : ((delta > 0 ? '+' : '') + _econQty(delta))) + '</td>' +
    '</tr>';
  }).join('');
}

function _econWhatIfResultHtml(data) {
  var currency = (data.newEcon && data.newEcon.currency) || (data.baseEcon && data.baseEcon.currency) || 'CNY';
  var predictedCount = Object.keys(data.predicted || {}).length;
  var warn = _econWarningsHtml(data.warnings || []);
  var ood = data.oodFlag ? '<div style="border:1px solid var(--color-status-critical);border-radius:6px;padding:10px;margin-bottom:12px;color:var(--color-status-critical);background:var(--bg-secondary)">' +
    escapeHtml(t('已超出模型训练域，推演仅供参考')) + '</div>' : '';
  return ood +
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px">' +
      _econKpiCard(t('质量预测'), escapeHtml(String(predictedCount)), t('模型输出字段'), '') +
      _econKpiCard(t('收率/质量变化'), _econWhatIfDeltaSummary(data.deltaYield || {}), t('相对当前任务'), '') +
      _econKpiCard(t('能耗成本变化'), _econSignedMoney(data.deltaEnergyCost, currency), t('成本变化'), _econDeltaTag(data.deltaEnergyCost, false)) +
      _econKpiCard(t('利润变化'), _econSignedMoney(data.deltaProfit, currency), t('毛利变化'), _econDeltaTag(data.deltaProfit, true)) +
    '</div>' +
    '<div style="border:1px solid var(--border);border-radius:6px;padding:12px;background:var(--bg-secondary);margin-top:16px">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">' +
        '<div style="font-weight:600">' + escapeHtml(t('预测目标')) + '</div>' +
        '<span class="gw-tag neutral">' + escapeHtml(data.confidence == null ? t('置信度待定') : (t('置信度') + ' ' + Math.round(data.confidence * 100) + '%')) + '</span>' +
      '</div>' +
      '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
        '<th>' + t('字段编码') + '</th><th style="text-align:right">' + t('预测值') + '</th><th style="text-align:right">' + t('变化量') + '</th>' +
      '</tr></thead><tbody>' + _econWhatIfPredRows(data.predicted || {}, data.deltaYield || {}) + '</tbody></table></div>' +
    '</div>' + warn;
}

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
      escapeHtml((it.name || it.item_code) + ' [' + it.item_code + ']') + '</option>';
  }).join('');

  var rows = alternatives.length ? alternatives.map(function (alt) {
    var actions = '<button class="gw-btn" onclick="_econEvaluateAlternative(' + alt.id + ')">' + icon('scale', { size: 12 }) + ' ' + t('对比当前') + '</button>';
    if (canEdit) {
      actions += '<button class="gw-btn" onclick="_econEditAlternative(' + alt.id + ')">' + icon('edit', { size: 12 }) + '</button>' +
        '<button class="gw-btn danger" onclick="_econDeleteAlternative(' + alt.id + ')">' + icon('trash', { size: 12 }) + '</button>';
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
        '<select class="gw-input" style="min-width:260px;max-width:420px" onchange="_econSelectAltItem(this.value)">' + itemOptions + '</select>' +
        '<button class="gw-btn" onclick="_econRefreshAnalysis()">' + icon('refresh', { size: 12 }) + ' ' + t('刷新') + '</button>' +
        (canEdit ? '<button class="gw-btn primary" onclick="_econEditAlternative(null)">' + icon('plus', { size: 12 }) + ' ' + t('新增候选') + '</button>' : '') +
      '</div>' + _econBoundaryNotice() +
    '</div>' +
    '<div style="display:grid;grid-template-columns:minmax(360px,0.95fr) minmax(0,1.05fr);gap:16px;align-items:start">' +
      '<div style="border:1px solid var(--border);border-radius:6px;background:var(--bg-secondary);padding:12px;min-width:0">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;gap:8px">' +
          '<div style="font-weight:600">' + escapeHtml(t('候选原料')) + '</div>' +
          '<span class="gw-tag neutral">' + escapeHtml(t('候选价格仅本地参与测算')) + '</span>' +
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
  var warn = _econWarningsHtml(data.warnings || []);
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

window._econEditAlternative = async function (id) {
  var canEdit = !window.isOperatorRole || !window.isOperatorRole();
  if (!canEdit) return;
  var rawItems = [];
  var alternatives = [];
  try { rawItems = _econUnwrap(await window.api.econ.listItems('raw')) || []; } catch (e) { rawItems = []; }
  try { alternatives = _econUnwrap(await window.api.econ.listAlternatives(_econAltItemCode || undefined)) || []; } catch (e) { alternatives = []; }
  if (!rawItems.length) {
    showModal(t('新增候选'), gwEmpty({ icon: 'material', title: t('暂无原料条目'), desc: t('先在「条目与绑定」创建原料条目') }),
      '<button class="gw-btn primary" onclick="closeModal()">' + t('我知道了') + '</button>', false);
    return;
  }
  var alt = id == null ? null : alternatives.filter(function (x) { return x.id === id; })[0];
  var itemCode = alt ? alt.item_code : (_econAltItemCode || rawItems[0].item_code);
  var opts = rawItems.map(function (it) {
    return '<option value="' + escapeHtml(it.item_code) + '"' + (it.item_code === itemCode ? ' selected' : '') + '>' +
      escapeHtml((it.name || it.item_code) + ' [' + it.item_code + ']') + '</option>';
  }).join('');
  var quality = alt && alt.quality_json ? alt.quality_json : '';
  var body = '<div style="display:grid;gap:12px">' +
    _econField(t('被替代原料'), '<select id="emaItem" class="gw-input" style="width:100%">' + opts + '</select>') +
    _econField(t('候选名称'), '<input id="emaName" class="gw-input" style="width:100%" value="' + escapeHtml(alt ? alt.alt_name : '') + '">') +
    _econField(t('候选单价（C 级机密，仅本地）'), '<input id="emaPrice" class="gw-input mono-num" style="width:100%" value="' + escapeHtml(alt ? String(alt.unit_price) : '') + '">') +
    _econField(t('品质字段覆盖 JSON'), '<textarea id="emaQuality" class="gw-input mono-num" style="width:100%;min-height:110px;resize:vertical" placeholder="{&quot;moisture&quot;:0.2}">' + escapeHtml(quality) + '</textarea>') +
    _econField(t('备注'), '<input id="emaNote" class="gw-input" style="width:100%" value="' + escapeHtml(alt && alt.note ? alt.note : '') + '">') +
  '</div>';
  var footer = '<button class="gw-btn" onclick="closeModal()">' + t('取消') + '</button>' +
    '<button class="gw-btn primary" onclick="_econSaveAlternative(' + (id != null ? id : 'null') + ')">' + t('保存') + '</button>';
  showModal(id != null ? t('编辑候选') : t('新增候选'), body, footer, false);
};

window._econSaveAlternative = async function (id) {
  var itemEl = document.getElementById('emaItem');
  var nameEl = document.getElementById('emaName');
  var priceEl = document.getElementById('emaPrice');
  var qualityEl = document.getElementById('emaQuality');
  var noteEl = document.getElementById('emaNote');
  var price = parseFloat(String(priceEl ? priceEl.value : ''));
  if (!isFinite(price)) { showToast(t('请输入有效数字'), 'error'); return; }
  var quality = qualityEl ? qualityEl.value.trim() : '';
  if (quality) {
    try { JSON.parse(quality); } catch (e) { showToast(t('品质字段覆盖必须是合法 JSON'), 'error'); return; }
  }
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
    '<button class="gw-btn" onclick="closeModal()">' + t('取消') + '</button>' +
    '<button class="gw-btn danger" onclick="_econConfirmDeleteAlternative(' + id + ', \'' + escapeHtml(tok).replace(/'/g, '\\\'') + '\')">' + t('删除') + '</button>',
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
      (canEdit ? '<button class="gw-btn primary" onclick="_econEditBook(null)">+ ' + t('新建账套') + '</button>' : '') +
    '</div>';
  if (books.length === 0) {
    left += gwEmptyState({
      icon: 'chart',
      title: '暂无价格账套',
      reason: '创建账套后可维护原料/产品/能源单价',
      actions: [
        { label: '一键载入演示', onclick: 'onboardingOpenFromEmpty()', variant: 'primary', icon: 'zap' },
      ].concat(canEdit ? [{ label: '去新建账套', onclick: '_econEditBook(null)', variant: 'outline' }] : []),
    });
  } else {
    left += '<div style="display:flex;flex-direction:column;gap:6px">';
    books.forEach(function (b) {
      var selected = b.id === _econActiveBookId;
      left += '<div onclick="_econSelectBook(' + b.id + ')" style="cursor:pointer;padding:10px;border-radius:6px;border:1px solid ' +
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
          (b.is_active ? '' : '<button class="gw-btn" onclick="event.stopPropagation();_econActivateBook(' + b.id + ')">' + t('激活') + '</button>') +
          '<button class="gw-btn" onclick="event.stopPropagation();_econEditBook(' + b.id + ')">' + t('编辑') + '</button>' +
          '<button class="gw-btn danger" onclick="event.stopPropagation();_econDeleteBook(' + b.id + ')">' + t('删除') + '</button>' +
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
    (canEdit ? '<button class="gw-btn primary" onclick="_econEditPrice()">+ ' + t('新增单价') + '</button>' : '') +
    '</div>';

  if (prices.length === 0) {
    panel.innerHTML = head + gwEmpty({ icon: 'chart', title: t('该账套暂无价格'), desc: t('先在「条目与绑定」创建条目，再于此录入单价') });
    return;
  }
  var rows = '';
  prices.forEach(function (p) {
    rows += '<tr>' +
      '<td>' + escapeHtml(p.item_name || p.item_code) + '</td>' +
      '<td><span class="gw-tag info">' + escapeHtml(t(ECON_ITEM_TYPES[p.item_type] || p.item_type || '—')) + '</span></td>' +
      '<td class="mono-num" style="text-align:right">' + escapeHtml(String(p.unit_price)) + '</td>' +
      '<td>' + escapeHtml(p.unit || '—') + '</td>' +
      (canEdit ? '<td style="text-align:right">' +
        '<button class="gw-btn" onclick="_econEditPrice(' + JSON.stringify(p.item_code) + ',' + p.unit_price + ',' + JSON.stringify(p.unit || '') + ')">' + t('编辑') + '</button> ' +
        '<button class="gw-btn danger" onclick="_econDeletePrice(' + JSON.stringify(p.item_code) + ')">' + t('删除') + '</button>' +
      '</td>' : '') +
      '</tr>';
  });
  panel.innerHTML = head +
    '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>' + t('条目') + '</th><th>' + t('类型') + '</th><th style="text-align:right">' + t('单价') + '</th><th>' + t('单位') + '</th>' +
      (canEdit ? '<th style="text-align:right">' + t('操作') + '</th>' : '') +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>';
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
    var footer = '<button class="gw-btn" onclick="closeModal()">' + t('取消') + '</button>' +
      '<button class="gw-btn primary" onclick="_econSaveBook(' + (id != null ? id : 'null') + ')">' + t('保存') + '</button>';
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
    '<button class="gw-btn" onclick="closeModal()">' + t('取消') + '</button>' +
    '<button class="gw-btn danger" onclick="_econDoDeleteBook(' + id + ')">' + t('确认删除') + '</button>', false);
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
        : ('<select id="epItem" class="gw-input" style="width:100%">' + opts + '</select>')) +
      _econField(t('单价（C 级机密，仅本地）'), '<input id="epPrice" class="gw-input mono-num" style="width:100%" value="' + escapeHtml(unitPrice != null ? String(unitPrice) : '') + '">') +
      _econField(t('单位（空=用条目默认单位）'), '<input id="epUnit" class="gw-input" style="width:100%" value="' + escapeHtml(unit || '') + '">') +
      '</div>';
    var footer = '<button class="gw-btn" onclick="closeModal()">' + t('取消') + '</button>' +
      '<button class="gw-btn primary" onclick="_econSavePrice()">' + t('保存') + '</button>';
    if (!isEdit && items.length === 0) {
      body = '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        t('尚无可计价条目，请先在「条目与绑定」创建条目。') + '</div>';
      footer = '<button class="gw-btn primary" onclick="closeModal()">' + t('我知道了') + '</button>';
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

  var items = [], links = [];
  try { items = _econUnwrap(await window.api.econ.listItems()) || []; } catch (e) { /* ignore */ }
  try { links = _econUnwrap(await window.api.econ.listFieldLinks()) || []; } catch (e) { /* ignore */ }

  // ── 条目目录 ──
  var itemHead = '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">' +
    '<div style="font-weight:600">' + escapeHtml(t('可计价条目目录')) + '</div>' +
    (canEdit ? '<button class="gw-btn primary" onclick="_econEditItem(null)">+ ' + t('新建条目') + '</button>' : '') +
    '</div>';
  var itemTable;
  if (items.length === 0) {
    itemTable = gwEmpty({ icon: 'chart', title: t('暂无条目'), desc: t('条目 = 原料/产品/能源的可计价单元') });
  } else {
    var irows = '';
    items.forEach(function (it) {
      irows += '<tr>' +
        '<td class="mono-num text-xs">' + escapeHtml(it.item_code) + '</td>' +
        '<td>' + escapeHtml(it.name) + '</td>' +
        '<td><span class="gw-tag info">' + escapeHtml(t(ECON_ITEM_TYPES[it.item_type] || it.item_type)) + '</span></td>' +
        '<td>' + escapeHtml(it.default_unit || '—') + '</td>' +
        (canEdit ? '<td style="text-align:right">' +
          '<button class="gw-btn" onclick="_econEditItem(' + JSON.stringify(it.item_code) + ')">' + t('编辑') + '</button> ' +
          '<button class="gw-btn danger" onclick="_econDeleteItem(' + JSON.stringify(it.item_code) + ')">' + t('删除') + '</button>' +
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
    (canEdit ? '<button class="gw-btn primary" onclick="_econEditLink()">+ ' + t('新增绑定') + '</button>' : '') +
    '</div>';
  var linkTable;
  if (links.length === 0) {
    linkTable = gwEmptyState({
      icon: 'info',
      title: '暂无字段绑定',
      reason: '把工艺字段（消耗量/产出量）绑定到条目，核算引擎据此取量',
      actions: [
        { label: '一键载入演示', onclick: 'onboardingOpenFromEmpty()', variant: 'primary', icon: 'zap' },
      ].concat(canEdit ? [{ label: '去新增绑定', onclick: '_econEditLink()', variant: 'outline' }] : []),
    });
  } else {
    var lrows = '';
    links.forEach(function (lk) {
      lrows += '<tr>' +
        '<td class="mono-num text-xs">' + escapeHtml(lk.field_code) + '</td>' +
        '<td>' + escapeHtml(lk.field_name || '—') + '</td>' +
        '<td>' + escapeHtml(lk.item_name || lk.item_code) + '</td>' +
        '<td><span class="gw-tag">' + escapeHtml(t(ECON_LINK_ROLES[lk.link_role] || lk.link_role)) + '</span></td>' +
        (canEdit ? '<td style="text-align:right">' +
          '<button class="gw-btn danger" onclick="_econDeleteLink(' + JSON.stringify(lk.field_code) + ')">' + t('删除') + '</button>' +
        '</td>' : '') +
        '</tr>';
    });
    linkTable = '<div class="table-wrapper overflow-auto"><table class="gw-table w-full text-left"><thead class="sticky-head"><tr>' +
      '<th>' + t('字段编码') + '</th><th>' + t('字段名') + '</th><th>' + t('绑定条目') + '</th><th>' + t('角色') + '</th>' +
      (canEdit ? '<th style="text-align:right">' + t('操作') + '</th>' : '') +
      '</tr></thead><tbody>' + lrows + '</tbody></table></div>';
  }

  host.innerHTML = itemHead + itemTable + linkHead + linkTable;
}

// ── 条目增改 ──
window._econEditItem = function (code) {
  (async function () {
    var it = {};
    if (code != null) {
      try {
        var items = _econUnwrap(await window.api.econ.listItems()) || [];
        it = items.filter(function (x) { return x.item_code === code; })[0] || {};
      } catch (e) { /* ignore */ }
    }
    var isEdit = code != null;
    var typeOpts = Object.keys(ECON_ITEM_TYPES).map(function (k) {
      return '<option value="' + k + '"' + (it.item_type === k ? ' selected' : '') + '>' + t(ECON_ITEM_TYPES[k]) + '</option>';
    }).join('');
    var body = '<div style="display:flex;flex-direction:column;gap:10px">' +
      _econField(t('条目编码'), isEdit
        ? '<input class="gw-input mono-num" style="width:100%" value="' + escapeHtml(code) + '" disabled><input type="hidden" id="eiCode" value="' + escapeHtml(code) + '">'
        : '<input id="eiCode" class="gw-input mono-num" style="width:100%" placeholder="raw_naphtha / prod_needle_coke / energy_steam_mp">') +
      _econField(t('类型'), '<select id="eiType" class="gw-input" style="width:100%">' + typeOpts + '</select>') +
      _econField(t('名称'), '<input id="eiName" class="gw-input" style="width:100%" value="' + escapeHtml(it.name || '') + '">') +
      _econField(t('默认单位'), '<input id="eiUnit" class="gw-input" style="width:100%" placeholder="t / kWh / Nm3 / GJ" value="' + escapeHtml(it.default_unit || '') + '">') +
      _econField(t('备注'), '<input id="eiNote" class="gw-input" style="width:100%" value="' + escapeHtml(it.note || '') + '">') +
      '</div>';
    var footer = '<button class="gw-btn" onclick="closeModal()">' + t('取消') + '</button>' +
      '<button class="gw-btn primary" onclick="_econSaveItem()">' + t('保存') + '</button>';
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
        '<button class="gw-btn primary" onclick="closeModal()">' + t('我知道了') + '</button>', false);
      return;
    }
    var fieldOpts = fields.map(function (f) {
      return '<option value="' + escapeHtml(f.field_code) + '">' + escapeHtml((f.field_name || f.field_code) + ' [' + f.field_code + ']') + '</option>';
    }).join('');
    var itemOpts = items.map(function (it) {
      return '<option value="' + escapeHtml(it.item_code) + '">' + escapeHtml(it.name + ' (' + t(ECON_ITEM_TYPES[it.item_type] || it.item_type) + ')') + '</option>';
    }).join('');
    var roleOpts = Object.keys(ECON_LINK_ROLES).map(function (k) {
      return '<option value="' + k + '">' + t(ECON_LINK_ROLES[k]) + '</option>';
    }).join('');
    var fieldInput = fieldOpts
      ? '<select id="elField" class="gw-input" style="width:100%">' + fieldOpts + '</select>'
      : '<input id="elField" class="gw-input mono-num" style="width:100%" placeholder="' + t('输入字段编码 field_code') + '">';
    var body = '<div style="display:flex;flex-direction:column;gap:10px">' +
      _econField(t('工艺字段'), fieldInput) +
      _econField(t('绑定条目'), '<select id="elItem" class="gw-input" style="width:100%">' + itemOpts + '</select>') +
      _econField(t('角色'), '<select id="elRole" class="gw-input" style="width:100%">' + roleOpts + '</select>') +
      '</div>';
    var footer = '<button class="gw-btn" onclick="closeModal()">' + t('取消') + '</button>' +
      '<button class="gw-btn primary" onclick="_econSaveLink()">' + t('保存') + '</button>';
    showModal(t('新增绑定'), body, footer, false);
  })();
};

window._econSaveLink = async function () {
  var fc = ((document.getElementById('elField') || {}).value || '').trim();
  if (!fc) { showToast(t('请选择或输入字段编码'), 'error'); return; }
  var tok = await ensureEconToken();
  if (!tok) { showToast(t('需要二次验证'), 'error'); return; }
  var res = await window.api.econ.upsertFieldLink({
    field_code: fc,
    item_code: (document.getElementById('elItem') || {}).value || '',
    link_role: (document.getElementById('elRole') || {}).value || 'consume',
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
