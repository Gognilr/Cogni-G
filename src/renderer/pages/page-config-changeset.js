// ============================================================
// 配置修改记录（原 V6.0 G3c 配置变更集中心）— 依赖 app.js 核心工具（t / escapeHtml / gwAction）
//
// V6.8 S5-3（R25）：不再单独成页、不进导航；作为「保密与审计 → 审计日志」里的一个筛选项
// （子页签「配置修改记录」），由 page-audit-center.js 在宿主容器 #auditConfigChangeHost 内渲染。
//
// R14（负责人 2026-09-29 裁定）：工智策是单机软件，第二人审核没有意义——变更集的
// 起草 / 影响面预览 / 提交 / 批准 / 生效流程整体下线。本页只读：列出受管配置
// （物理极值、字段分级、表达式与约束规则、账套价格）每次直接编辑时同事务补记的修改记录，
// 回答「谁在什么时候把什么从什么改成了什么、是第几版配置」。
// UX：规则 #14（人语优先 / 禁裸 JSON / 边框容器）。
// ============================================================

var _ccsSelectedId = null;
var CCS_HOST_ID = 'auditConfigChangeHost';
function _ccsHost() { return typeof document !== 'undefined' ? document.getElementById(CCS_HOST_ID) : null; }

var CCS_DOMAIN_LABELS = {
  INDUSTRIAL_LIMIT: '物理极值',
  FIELD_CLASSIFICATION: '字段分级',
  RULE: '表达式约束',
  CONSTRAINT_RULE: '约束规则',
  ECONOMIC_PRICE_BOOK: '账套价格',
  GRAPH_REVISION: '图谱修订',
  FIELD_SEMANTIC: '字段语义',
  MECHANISM_ASSERTION: '机理依据',
  CAUSAL_ASSERTION: '因果依据',
  MODEL_QUALIFICATION: '模型资格',
};

// 修改明细里常见列的中文名；未登记的列按原列名显示
var CCS_FIELD_LABELS = {
  param_code: '字段编码', param_name: '名称', min_value: '下界', max_value: '上界', unit: '单位', enabled: '启用',
  field_code: '字段编码', field_category: '字段类目', classification: '分级', external_send_allowed: '允许外发',
  restore_whitelist: '恢复白名单', notes: '备注', note: '备注', name: '名称', severity: '严重级',
  process_code: '工艺', expr_json: '表达式', coeff_type: '系数类型', value: '数值', currency: '币种',
  rule_code: '规则编码', rule_name: '规则名称', description: '说明',
  physical_constraints_json: '物理约束', design_params_json: '设计参数',
};

function _ccsUnwrap(r) { return (r && r.ok && r.data !== undefined) ? r.data : (r && r.ok === undefined ? r : null); }
function _ccsErr(r) { return (r && r.ok === false) ? gwApiErr(r, t('读取修改记录失败')) : null; }

function _ccsTime(iso) {
  if (!iso) return '—';
  return typeof formatDate === 'function' ? formatDate(iso) : String(iso).replace('T', ' ').slice(0, 19);
}

function _ccsCellText(v) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'string' && /^\s*[\[{]/.test(v)) {
    try { v = JSON.parse(v); } catch (e) { /* 普通文本照常展示 */ }
  }
  if (typeof v === 'object') {
    // 表达式等结构化值只给摘要，不把原文 JSON 甩给用户
    return t('（结构化内容）');
  }
  return String(v);
}

// 在审计日志的宿主容器里渲染（列表 / 详情二选一）；宿主不存在（用户已切走）时静默返回。
async function renderConfigChangeSetInto(el) {
  el = el || _ccsHost();
  if (!el) return;
  if (_ccsSelectedId) { return _ccsRenderDetail(el); }
  return _ccsRenderList(el);
}

async function _ccsRenderList(el) {
  var res = await window.api.configChangeSet.list();
  var err = _ccsErr(res);
  var rows = _ccsUnwrap(res) || [];
  var html = '<div class="gw-card" style="padding:16px 20px">'
    + '<div class="ccs-toolbar"><h3 class="ccs-h">' + t('配置修改记录') + '</h3></div>'
    + '<p class="ccs-hint">' + t('物理极值、字段分级、表达式与约束规则、账套价格每次被直接修改时，系统会自动记下改前改后、操作人、时间，并递增配置版本号。分析结果会记录当时的配置版本，便于事后追溯。本页只读。') + '</p>';
  if (err) {
    html += '<div class="data-panel ccs-empty">' + escapeHtml(err) + '</div>';
  } else if (!rows.length) {
    html += '<div class="data-panel ccs-empty">' + t('暂无修改记录。修改物理极值、字段分级、规则或账套价格后，记录会出现在这里。') + '</div>';
  } else {
    html += '<table class="data-table ccs-table"><thead><tr>'
      + '<th>' + t('配置版本') + '</th><th>' + t('时间') + '</th><th>' + t('操作人') + '</th><th>' + t('配置类别') + '</th><th>' + t('对象') + '</th><th>' + t('改动') + '</th><th></th>'
      + '</tr></thead><tbody>';
    rows.forEach(function (r) { html += _ccsRow(r); });
    html += '</tbody></table>';
  }
  html += '</div>';
  el.innerHTML = html;
}

function _ccsRow(r) {
  var impact = null;
  try { impact = r.impact_preview_json ? JSON.parse(r.impact_preview_json) : null; } catch (_) { impact = null; }
  var item = impact && Array.isArray(impact.by_item) && impact.by_item[0] ? impact.by_item[0] : null;
  var domain = item ? item.domain : '';
  var target = item ? item.target_key : '';
  var diffCount = item && Array.isArray(item.diff) ? item.diff.length : 0;
  var ver = r.configuration_version == null ? '—' : ('v' + r.configuration_version);
  return '<tr>'
    + '<td class="mono">' + escapeHtml(ver) + '</td>'
    + '<td>' + escapeHtml(_ccsTime(r.applied_at || r.created_at)) + '</td>'
    + '<td>' + escapeHtml(r.applied_by || r.requested_by || '—') + '</td>'
    + '<td>' + escapeHtml(t(CCS_DOMAIN_LABELS[domain] || domain || '—')) + '</td>'
    + '<td>' + escapeHtml(typeof fieldText === 'function' && target ? fieldText(target) : (target || '—')) + '</td>'
    + '<td>' + escapeHtml(t('{n} 项', { n: diffCount })) + '</td>'
    + '<td><button class="btn btn-outline btn-sm" ' + gwAction('ccs.openDetail', r.id) + '>' + t('查看') + '</button></td>'
    + '</tr>';
}

async function _ccsRenderDetail(el) {
  var res = await window.api.configChangeSet.get(_ccsSelectedId);
  var d = _ccsUnwrap(res);
  if (!d) { _ccsSelectedId = null; return _ccsRenderList(el); }
  var impact = d.impact_preview || null;
  var html = '<div class="gw-card" style="padding:16px 20px">'
    + '<div class="ccs-toolbar"><button class="btn btn-outline" ' + gwAction('ccs.backToList') + '>' + t('返回列表') + '</button>'
    + '<h3 class="ccs-h">' + escapeHtml(t('配置版本 {v}', { v: d.configuration_version == null ? '—' : 'v' + d.configuration_version })) + '</h3></div>'
    + '<div class="ccs-l1">' + escapeHtml(t('{who} 于 {at} 直接修改；单机产品不设第二人复核。', { who: d.applied_by || d.requested_by || '—', at: _ccsTime(d.applied_at || d.created_at) })) + '</div>';
  ((impact && impact.by_item) || []).forEach(function (bi) {
    var deleted = false;
    (d.items || []).forEach(function (it) {
      if (it.id === bi.item_id) { try { deleted = !!(JSON.parse(it.after_json) || {}).__deleted__; } catch (_) { deleted = false; } }
    });
    html += '<div class="data-panel"><h4 class="ccs-h4">' + escapeHtml(t(CCS_DOMAIN_LABELS[bi.domain] || bi.domain)) + ' · '
      + escapeHtml(typeof fieldText === 'function' ? fieldText(bi.target_key) : bi.target_key) + (deleted ? '（' + escapeHtml(t('已删除')) + '）' : '') + '</h4>';
    var diff = Array.isArray(bi.diff) ? bi.diff : [];
    if (!diff.length) {
      html += '<div class="ccs-empty">' + t('没有字段值发生变化') + '</div>';
    } else {
      html += '<table class="data-table ccs-table"><thead><tr><th>' + t('项目') + '</th><th>' + t('改前') + '</th><th>' + t('改后') + '</th></tr></thead><tbody>';
      diff.forEach(function (df) {
        html += '<tr><td>' + escapeHtml(t(CCS_FIELD_LABELS[df.field] || df.field)) + '</td><td>' + escapeHtml(_ccsCellText(df.before)) + '</td><td>' + escapeHtml(_ccsCellText(df.after)) + '</td></tr>';
      });
      html += '</tbody></table>';
    }
    html += '</div>';
  });
  html += '</div>';
  el.innerHTML = html;
}

(function () {
  if (typeof window.gwRegisterActions !== 'function') return;
  function reload() { renderConfigChangeSetInto(); }
  window.gwRegisterActions({
    'ccs.openDetail': function (id) { _ccsSelectedId = id; reload(); },
    'ccs.backToList': function () { _ccsSelectedId = null; reload(); },
  });
}());
