// ============================================================
// 经济效益推演中心 — 承载 A1–A8（本文件当前实现 A3 价格账套地基）
// 依赖: app.js 核心工具（t / escapeHtml / icon / showToast / showModal /
//       closeModal / requestCapabilityToken / getPageContentEl）
// ⚠ 安全红线：econ_prices.unit_price 及派生成本/毛利属 C 级商业机密，仅本地展示，绝不外发。
// ⚠ 单机·非实时：一切数值为按需静态读取，无轮询/流式。
// ============================================================

// ── econ.edit 会话级 token（8h reusable，与后端 OP_TTL_OVERRIDES 对齐）──
// 账套/条目/绑定的写操作为 admin-only 高频写场景：验证一次，停留期间复用。
var _econEditToken = null;
var _econEditTokenAt = 0;
var _ECON_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
async function ensureEconToken() {
  var now = Date.now();
  if (_econEditToken && (now - _econEditTokenAt) < _ECON_TOKEN_TTL_MS) return _econEditToken;
  try {
    var tok = await requestCapabilityToken('econ.edit', t('编辑价格账套/条目为高危操作，请再次输入密码（本次会话内仅需验证一次）'));
    if (tok) { _econEditToken = tok; _econEditTokenAt = Date.now(); }
    return tok;
  } catch (e) { _econEditToken = null; return null; }
}

// ── 页面状态 ──
var _econTab = 'books';        // books（价格账套） / items（条目与绑定）
var _econActiveBookId = null;  // 当前选中的账套（价格明细面板）

// econ IPC 统一解包：{ok,data} 或裸值皆容错
function _econUnwrap(res) {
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

  var tabs = [
    { id: 'books', label: t('价格账套') },
    { id: 'items', label: t('条目与绑定') },
  ];
  var tabBar = '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">';
  tabs.forEach(function (tb) {
    tabBar += '<button class="gw-btn' + (_econTab === tb.id ? ' primary' : '') + '" ' +
      'onclick="_econSwitchTab(\'' + tb.id + '\')">' + escapeHtml(tb.label) + '</button>';
  });
  tabBar += '<span style="flex:1"></span>' +
    '<span class="gw-tag" style="background:rgba(148,163,184,0.15);color:var(--text-muted)">' +
      icon('lock', { size: 12 }) + ' ' + escapeHtml(t('价格为本地机密，永不外发')) + '</span>' +
    '</div>';

  var body = '<div id="econTabBody" class="flex-1 overflow-auto p-4"></div>';
  el.innerHTML = '<div class="page-container flex-col h-full">' +
    '<div class="gw-card flex-1 flex flex-col overflow-hidden">' + tabBar + body + '</div></div>';

  if (_econTab === 'books') await _econRenderBooks();
  else await _econRenderItems();
}

window._econSwitchTab = function (tab) {
  _econTab = tab;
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
    left += gwEmpty({ icon: 'chart', title: t('暂无价格账套'), desc: t('创建账套后可维护原料/产品/能源单价') });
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
    linkTable = gwEmpty({ icon: 'info', title: t('暂无字段绑定'), desc: t('把工艺字段（消耗量/产出量）绑定到条目，核算引擎据此取量') });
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
