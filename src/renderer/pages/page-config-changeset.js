// ============================================================
// 配置变更集中心 (V6.0 G3c) — 依赖 app.js 核心工具（t / escapeHtml / gwAction /
//   requestCapabilityToken / getPageContentEl / showModal / closeModal / showToast）
//
// 规则/极值/分级/账套修改走：草稿 → 结构化行编辑 → 影响面预览 → 双人复核 → 版本化生效。
// UX：规则 #14（人语优先/选择不输入/禁裸 JSON/边框容器）+ 规则 #16 三层披露
//   （L1 一句话结论 / L2 六格影响面卡 / L3 抽屉全文 diff）。
// ============================================================

var _ccsSelectedId = null;
var _ccsDomain = 'INDUSTRIAL_LIMIT';

var CCS_DOMAIN_LABELS = {
  INDUSTRIAL_LIMIT: '物理极值',
  FIELD_CLASSIFICATION: '字段分级',
  RULE: '约束规则',
  ECONOMIC_PRICE_BOOK: '账套价格',
};
var CCS_STATUS_LABELS = {
  DRAFT: '草稿', PENDING_REVIEW: '待复核', APPROVED: '已批准',
  APPLIED: '已生效', REJECTED: '已否决', CANCELLED: '已撤回',
};

function _ccsUnwrap(r) { return (r && r.ok && r.data !== undefined) ? r.data : (r && r.ok === undefined ? r : null); }
function _ccsErr(r) { return (r && r.ok === false) ? (r.error || r.message || t('操作失败')) : null; }

function _ccsStatusBadge(status) {
  var key = String(status || 'DRAFT').toUpperCase();
  var label = CCS_STATUS_LABELS[key] || key;
  return '<span class="ccs-status ccs-status-' + escapeHtml(key.toLowerCase()) + '">' + escapeHtml(t(label)) + '</span>';
}

async function renderConfigChangeSet() {
  var el = getPageContentEl();
  if (!el) return;
  if (_ccsSelectedId) { return _ccsRenderDetail(el); }
  return _ccsRenderList(el);
}

async function _ccsRenderList(el) {
  var res = await window.api.configChangeSet.list();
  var err = _ccsErr(res);
  var rows = _ccsUnwrap(res) || [];
  var html = '<div class="gw-card">'
    + '<div class="ccs-toolbar"><h3 class="ccs-h">' + t('配置变更集') + '</h3>'
    + '<button class="btn btn-primary" ' + gwAction('ccs.newDraft') + '>' + t('新建变更集') + '</button></div>'
    + '<p class="ccs-hint">' + t('规则、极值、字段分级、账套价格的改动都在此走「草稿 → 影响面预览 → 复核 → 版本化生效」。极值与字段分级修改强制双人复核（发起≠批准）。') + '</p>';
  if (err) {
    html += '<div class="data-panel ccs-empty">' + escapeHtml(err) + '</div>';
  } else if (!rows.length) {
    html += '<div class="data-panel ccs-empty">' + t('暂无变更集，点击「新建变更集」开始。') + '</div>';
  } else {
    html += '<div class="ccs-list">';
    rows.forEach(function (r) {
      var impact = r.impact_preview_json ? JSON.parse(r.impact_preview_json) : null;
      html += _ccsCard(r, impact);
    });
    html += '</div>';
  }
  html += '</div>';
  el.innerHTML = html;
}

function _ccsCard(r, impact) {
  var s = impact && impact.summary ? impact.summary : null;
  var l1 = t('变更集「{title}」当前状态：{status}', { title: r.title, status: t(CCS_STATUS_LABELS[r.status] || r.status) });
  var six = _ccsSixGrid(r, s);
  return '<div class="data-panel ccs-item" ' + gwAction('ccs.openDetail', r.id) + '>'
    + '<div class="ccs-item-head"><span class="ccs-title">' + escapeHtml(r.title) + '</span>' + _ccsStatusBadge(r.status) + '</div>'
    + '<div class="ccs-l1">' + escapeHtml(l1) + '</div>'
    + six
    + '</div>';
}

// 规则 #16 L2：六格影响面证据卡
function _ccsSixGrid(r, s) {
  function cell(label, val) { return '<div class="ccs-grid-cell"><span class="ccs-grid-k">' + t(label) + '</span><span class="ccs-grid-v">' + escapeHtml(String(val)) + '</span></div>'; }
  var items = s ? s.items : '-';
  var fourEyes = s ? (s.four_eyes_required ? t('需要') : t('不需要')) : (r.requires_four_eyes ? t('需要') : t('不需要'));
  var flipped = s ? s.flipped_batches : '-';
  var sens = s ? (s.security_sensitive ? t('是') : t('否')) : '-';
  var ver = r.configuration_version == null ? t('未生效') : ('v' + r.configuration_version);
  return '<div class="ccs-grid">'
    + cell('变更项数', items)
    + cell('双人复核', fourEyes)
    + cell('翻转批次', flipped)
    + cell('安全敏感', sens)
    + cell('当前状态', t(CCS_STATUS_LABELS[r.status] || r.status))
    + cell('配置版本', ver)
    + '</div>';
}

async function _ccsRenderDetail(el) {
  var res = await window.api.configChangeSet.get(_ccsSelectedId);
  var d = _ccsUnwrap(res);
  if (!d) { _ccsSelectedId = null; return _ccsRenderList(el); }
  var impact = d.impact_preview || (d.impact_preview_json ? JSON.parse(d.impact_preview_json) : null);
  var isDraft = d.status === 'DRAFT';
  var html = '<div class="gw-card">'
    + '<div class="ccs-toolbar"><button class="btn btn-outline" ' + gwAction('ccs.backToList') + '>' + t('返回列表') + '</button>'
    + '<h3 class="ccs-h">' + escapeHtml(d.title) + '</h3>' + _ccsStatusBadge(d.status) + '</div>'
    + '<div class="ccs-l1">' + escapeHtml(t('本变更集含 {n} 项配置改动。', { n: d.items.length })) + (impact && impact.summary ? escapeHtml(t('影响约 {f} 个历史批次判定；{e}。', { f: impact.summary.flipped_batches, e: impact.summary.four_eyes_required ? t('需双人复核') : t('单人复核即可') })) : '') + '</div>'
    + _ccsSixGrid(d, impact && impact.summary ? impact.summary : null);

  // 明细结构化表（禁裸 JSON）
  html += '<div class="data-panel"><h4 class="ccs-h4">' + t('变更明细') + '</h4>';
  if (!d.items.length) {
    html += '<div class="ccs-empty">' + t('尚无明细，请在下方添加。') + '</div>';
  } else {
    html += '<table class="data-table ccs-table"><thead><tr><th>' + t('配置域') + '</th><th>' + t('目标') + '</th><th>' + t('变更摘要') + '</th>' + (isDraft ? '<th></th>' : '') + '</tr></thead><tbody>';
    d.items.forEach(function (it) {
      var after = JSON.parse(it.after_json);
      var summary = after && after.__deleted__ ? t('删除') : _ccsAfterSummary(it.configuration_domain, after);
      html += '<tr><td>' + t(CCS_DOMAIN_LABELS[it.configuration_domain] || it.configuration_domain) + '</td>'
        + '<td>' + escapeHtml(it.target_key) + '</td><td>' + escapeHtml(summary) + '</td>'
        + (isDraft ? '<td><button class="btn btn-mini btn-outline" ' + gwAction('ccs.removeItem', it.id) + '>' + t('移除') + '</button></td>' : '') + '</tr>';
    });
    html += '</tbody></table>';
  }
  html += '</div>';

  if (isDraft) { html += _ccsAddItemForm(); }

  // L3 全文 diff 抽屉入口
  if (impact) { html += '<div class="ccs-actions-row"><button class="btn btn-outline" ' + gwAction('ccs.showL3') + '>' + t('查看全文影响面（L3）') + '</button></div>'; }

  // 流转动作
  html += '<div class="ccs-actions-row">';
  if (isDraft) {
    html += '<button class="btn btn-outline" ' + gwAction('ccs.preview') + '>' + t('计算影响面预览') + '</button>';
    html += '<button class="btn btn-primary" ' + gwAction('ccs.submit') + '>' + t('提交复核') + '</button>';
    html += '<button class="btn btn-outline" ' + gwAction('ccs.cancel') + '>' + t('撤回') + '</button>';
  } else if (d.status === 'PENDING_REVIEW') {
    html += '<button class="btn btn-primary" ' + gwAction('ccs.approve') + '>' + t('批准') + '</button>';
    html += '<button class="btn btn-danger" ' + gwAction('ccs.reject') + '>' + t('否决') + '</button>';
    html += '<button class="btn btn-outline" ' + gwAction('ccs.cancel') + '>' + t('撤回') + '</button>';
  } else if (d.status === 'APPROVED') {
    html += '<button class="btn btn-primary" ' + gwAction('ccs.apply') + '>' + t('生效') + '</button>';
    html += '<button class="btn btn-danger" ' + gwAction('ccs.reject') + '>' + t('否决') + '</button>';
  } else {
    html += '<button class="btn btn-outline" ' + gwAction('ccs.clone') + '>' + t('复制为新草稿') + '</button>';
  }
  html += '</div></div>';
  el.innerHTML = html;
  el.__ccsDetail = d;
}

function _ccsAfterSummary(domain, after) {
  if (domain === 'INDUSTRIAL_LIMIT') return t('区间 [{min}, {max}] {unit}', { min: after.min_value, max: after.max_value, unit: after.unit || '' });
  if (domain === 'FIELD_CLASSIFICATION') return t('分级 {c}｜外发 {s}', { c: after.classification, s: after.external_send_allowed ? t('允许') : t('禁止') });
  if (domain === 'ECONOMIC_PRICE_BOOK') return t('系数 {v} {cur}', { v: after.value, cur: after.currency || 'CNY' });
  if (domain === 'RULE') return t('{n}｜{sev}｜{en}', { n: after.name || '', sev: after.severity || 'hard', en: after.enabled ? t('启用') : t('停用') });
  return '';
}

// 结构化行编辑（选择不输入 + 禁裸 JSON）
function _ccsAddItemForm() {
  var d = _ccsDomain;
  var domainSel = '<select id="ccsDomain" ' + gwAction.on('change', 'ccs.domainChange') + '>'
    + Object.keys(CCS_DOMAIN_LABELS).map(function (k) { return '<option value="' + k + '"' + (k === d ? ' selected' : '') + '>' + t(CCS_DOMAIN_LABELS[k]) + '</option>'; }).join('') + '</select>';
  var fields = '';
  if (d === 'INDUSTRIAL_LIMIT') {
    fields = _ccsRow('目标编码 (field_code)', '<input id="ccsKey" type="text" placeholder="temp_react_01">')
      + _ccsRow('可读名称', '<input id="ccsName" type="text">')
      + _ccsRow('下界 min', '<input id="ccsMin" type="number" step="any">')
      + _ccsRow('上界 max', '<input id="ccsMax" type="number" step="any">')
      + _ccsRow('单位', '<input id="ccsUnit" type="text" placeholder="℃">');
  } else if (d === 'FIELD_CLASSIFICATION') {
    fields = _ccsRow('字段编码 (field_code)', '<input id="ccsKey" type="text">')
      + _ccsRow('分级', '<select id="ccsClass"><option value="A">A</option><option value="B" selected>B</option><option value="C">C</option></select>')
      + _ccsRow('允许外发', '<input id="ccsSend" type="checkbox">')
      + _ccsRow('恢复白名单', '<input id="ccsRestore" type="checkbox">');
  } else if (d === 'ECONOMIC_PRICE_BOOK') {
    fields = _ccsRow('字段编码 (field_code)', '<input id="ccsKey" type="text">')
      + _ccsRow('经济系数值', '<input id="ccsVal" type="number" step="any">')
      + _ccsRow('币种', '<input id="ccsCur" type="text" value="CNY">');
  } else if (d === 'RULE') {
    fields = _ccsRow('规则 ID', '<input id="ccsKey" type="number">')
      + _ccsRow('规则名称', '<input id="ccsName" type="text">')
      + _ccsRow('严重级', '<select id="ccsSev"><option value="hard" selected>hard</option><option value="soft">soft</option></select>')
      + _ccsRow('启用', '<input id="ccsEnabled" type="checkbox" checked>');
  }
  return '<div class="data-panel ccs-addform"><h4 class="ccs-h4">' + t('添加变更项') + '</h4>'
    + _ccsRow('配置域', domainSel) + fields
    + _ccsRow('删除该目标', '<input id="ccsDelete" type="checkbox">')
    + '<div class="ccs-actions-row"><button class="btn btn-primary" ' + gwAction('ccs.addItem') + '>' + t('加入变更集') + '</button></div></div>';
}

function _ccsRow(label, control) {
  return '<div class="ccs-field"><label class="ccs-label">' + t(label) + '</label>' + control + '</div>';
}

function _ccsVal(id) { var e = document.getElementById(id); return e ? e.value : ''; }
function _ccsChk(id) { var e = document.getElementById(id); return !!(e && e.checked); }

function _ccsCollectAfter(domain) {
  if (_ccsChk('ccsDelete')) return { key: _ccsVal('ccsKey').trim(), after: null };
  if (domain === 'INDUSTRIAL_LIMIT') {
    var key = _ccsVal('ccsKey').trim();
    return { key: key, after: { param_code: key, param_name: _ccsVal('ccsName').trim() || key, min_value: parseFloat(_ccsVal('ccsMin')), max_value: parseFloat(_ccsVal('ccsMax')), unit: _ccsVal('ccsUnit').trim() || null, enabled: 1 } };
  }
  if (domain === 'FIELD_CLASSIFICATION') {
    var fk = _ccsVal('ccsKey').trim();
    return { key: fk, after: { field_code: fk, classification: _ccsVal('ccsClass'), external_send_allowed: _ccsChk('ccsSend') ? 1 : 0, restore_whitelist: _ccsChk('ccsRestore') ? 1 : 0 } };
  }
  if (domain === 'ECONOMIC_PRICE_BOOK') {
    var ek = _ccsVal('ccsKey').trim();
    return { key: ek, after: { field_code: ek, value: parseFloat(_ccsVal('ccsVal')), currency: _ccsVal('ccsCur').trim() || 'CNY' } };
  }
  if (domain === 'RULE') {
    var rk = _ccsVal('ccsKey').trim();
    return { key: rk, after: { id: parseInt(rk, 10), name: _ccsVal('ccsName').trim(), severity: _ccsVal('ccsSev'), enabled: _ccsChk('ccsEnabled') ? 1 : 0 } };
  }
  return { key: '', after: null };
}

(function () {
  if (typeof window.gwRegisterActions !== 'function') return;
  function reload() { renderConfigChangeSet(); }
  async function guard(promise, okMsg) {
    var res = await promise;
    var err = _ccsErr(res);
    if (err) { if (window.showToast) showToast(err, 'error'); return null; }
    if (okMsg && window.showToast) showToast(okMsg, 'success');
    return _ccsUnwrap(res);
  }
  window.gwRegisterActions({
    'ccs.newDraft': function () {
      showModal(t('新建变更集'), '<div class="ccs-field"><label class="ccs-label">' + t('标题') + '</label><input id="ccsNewTitle" type="text" placeholder="' + t('如：一号反应器超温极值收紧') + '"></div>',
        '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>'
        + '<button class="btn btn-primary" ' + gwAction('ccs.createDraft') + '>' + t('创建') + '</button>', false);
    },
    'ccs.createDraft': async function () {
      var title = (_ccsVal('ccsNewTitle') || '').trim();
      if (!title) { if (window.showToast) showToast(t('请填写标题'), 'error'); return; }
      var d = await guard(window.api.configChangeSet.createDraft(title), t('已创建草稿'));
      if (d) { closeModal(); _ccsSelectedId = d.id; reload(); }
    },
    'ccs.openDetail': function (id) { _ccsSelectedId = id; reload(); },
    'ccs.backToList': function () { _ccsSelectedId = null; reload(); },
    'ccs.domainChange': function () { _ccsDomain = _ccsVal('ccsDomain') || 'INDUSTRIAL_LIMIT'; reload(); },
    'ccs.addItem': async function () {
      var collected = _ccsCollectAfter(_ccsDomain);
      if (!collected.key) { if (window.showToast) showToast(t('请填写目标编码'), 'error'); return; }
      await guard(window.api.configChangeSet.addItem({ changeSetId: _ccsSelectedId, configuration_domain: _ccsDomain, target_key: collected.key, after: collected.after }), t('已加入变更集'));
      reload();
    },
    'ccs.removeItem': async function (itemId) { await guard(window.api.configChangeSet.removeItem(_ccsSelectedId, itemId)); reload(); },
    'ccs.preview': async function () { await guard(window.api.configChangeSet.previewImpact(_ccsSelectedId), t('影响面已计算')); reload(); },
    'ccs.submit': async function () {
      var tok = await requestCapabilityToken('config.changeset.submit', t('提交配置变更集进入复核，请二次验证'));
      if (!tok) return;
      await guard(window.api.configChangeSet.submit(_ccsSelectedId, tok), t('已提交复核')); reload();
    },
    'ccs.approve': async function () {
      var tok = await requestCapabilityToken('config.changeset.approve', t('批准配置变更集（批准人不得与发起人相同），请二次验证'));
      if (!tok) return;
      await guard(window.api.configChangeSet.approve(_ccsSelectedId, tok), t('已批准')); reload();
    },
    'ccs.reject': async function () {
      var tok = await requestCapabilityToken('config.changeset.reject', t('否决配置变更集，请二次验证'));
      if (!tok) return;
      await guard(window.api.configChangeSet.reject(_ccsSelectedId, tok, t('复核否决')), t('已否决')); reload();
    },
    'ccs.apply': async function () {
      var tok = await requestCapabilityToken('config.changeset.apply', t('生效配置变更集将原子写回真相表并分配配置版本号，请二次验证'));
      if (!tok) return;
      await guard(window.api.configChangeSet.apply(_ccsSelectedId, tok), t('已生效')); reload();
    },
    'ccs.cancel': async function () { await guard(window.api.configChangeSet.cancel(_ccsSelectedId), t('已撤回')); reload(); },
    'ccs.clone': async function () { var d = await guard(window.api.configChangeSet.cloneAsDraft(_ccsSelectedId), t('已复制为新草稿')); if (d) { _ccsSelectedId = d.id; reload(); } },
    'ccs.showL3': function () {
      var el = getPageContentEl();
      var d = el && el.__ccsDetail;
      var impact = d && (d.impact_preview || (d.impact_preview_json ? JSON.parse(d.impact_preview_json) : null));
      if (!impact) return;
      var body = '<div class="ccs-l3">';
      (impact.by_item || []).forEach(function (bi) {
        body += '<div class="data-panel"><div class="ccs-l3-head">' + t(CCS_DOMAIN_LABELS[bi.domain] || bi.domain) + ' · ' + escapeHtml(bi.target_key) + '</div>';
        body += '<table class="data-table"><thead><tr><th>' + t('字段') + '</th><th>' + t('原值') + '</th><th>' + t('新值') + '</th></tr></thead><tbody>';
        (bi.diff || []).forEach(function (df) { body += '<tr><td>' + escapeHtml(df.field) + '</td><td>' + escapeHtml(String(df.before)) + '</td><td>' + escapeHtml(String(df.after)) + '</td></tr>'; });
        body += '</tbody></table>';
        body += '<div class="ccs-l3-ds">' + escapeHtml(JSON.stringify(bi.downstream)) + '</div></div>';
      });
      body += '</div>';
      if (typeof showDrawer === 'function') { showDrawer(t('影响面全文（L3）'), body, ''); }
      else { showModal(t('影响面全文（L3）'), body, '<button class="btn btn-primary" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>', false); }
    },
  });
}());
