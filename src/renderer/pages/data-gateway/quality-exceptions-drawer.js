/* ══════════════════════════════════════════════════════════════════════════
 * 数据接入 · 数据质量 · 「处理质量例外」抽屉
 *
 * Z1 D1 装机实测（2026-09-29，负责人要求顺带修）：原抽屉一次列最多 200 条、没有全选、不能按严重度筛选。
 * 要把训练准入等级从 D/C 降下来只需处理「阻断 / 严重」，却得在上百条「提示 / 轻微」里逐条找着勾
 * （实测 31 条散在约 180 行里）。更糟的是服务端只按时间倒序截前 200 条——未处理例外一多，
 * 早先的阻断级例外会被截掉、界面上根本看不见，等级永远降不下来（服务端已改为按严重度优先排序）。
 *
 * 现在：
 *   - 严重度筛选（默认「阻断 + 严重（影响训练准入）」）在服务端做，不受条数上限影响；
 *   - 表头全选只作用于当前筛选出的行；按钮上显示已选条数；
 *   - 结果达到上限时明说「只显示前 N 条」，处理掉一批后再打开会列出剩下的。
 * 旧实现从 page-data-gateway.js 整段搬出（本文件先于它加载，只能有一份定义）。
 * 依赖主文件的全局：_dgQEventLabel、_dgQualityReload。
 * ══════════════════════════════════════════════════════════════════════════ */

var _DGQ_LIMIT = 500;
var _DGQ_FILTERS = [
  { key: 'blocking', label: '阻断 + 严重（影响训练准入）', severities: ['critical', 'major'] },
  { key: 'all', label: '全部', severities: null },
  { key: 'critical', label: '阻断', severities: ['critical'] },
  { key: 'major', label: '严重', severities: ['major'] },
  { key: 'minor', label: '轻微', severities: ['minor'] },
  { key: 'info', label: '提示', severities: ['info'] },
];
var _dgqFilter = 'blocking';
var _dgqScope = null;   // Q-125：{ batchIds?, processCode?, label }；null=全库（仅驾驶舱待办入口）

function _dgqFilterDef(key) {
  for (var i = 0; i < _DGQ_FILTERS.length; i += 1) if (_DGQ_FILTERS[i].key === key) return _DGQ_FILTERS[i];
  return _DGQ_FILTERS[0];
}

async function _dgqFetch() {
  var def = _dgqFilterDef(_dgqFilter);
  var query = { resolved: false, limit: _DGQ_LIMIT };
  if (def.severities) query.severities = def.severities;
  if (_dgqScope && _dgqScope.batchIds) query.batchIds = _dgqScope.batchIds;
  if (_dgqScope && _dgqScope.processCode) query.processCode = _dgqScope.processCode;
  try { return await window.api.dataQuality.listEvents(query); } catch (e) { return { ok: false, errorMsg: String((e && e.message) || e) }; }
}

function _dgqListHtml(events) {
  var cell = 'padding:5px 8px;border-bottom:1px solid var(--border)';
  if (!events.length) {
    return '<div style="color:var(--text-secondary);font-size:calc(12px*var(--font-scale))">' +
      escapeHtml(_dgqFilter === 'all' ? t('当前没有未处理的质量例外') : t('当前筛选下没有未处理的质量例外')) + '</div>';
  }
  var rows = events.map(function (e) {
    return '<tr>' +
      '<td style="' + cell + '"><input type="checkbox" data-dgq-id="' + escapeHtml(String(e.id)) + '" ' + gwAction.on('change', 'dg.qResolveRowToggle') + '></td>' +
      '<td style="' + cell + '">' + escapeHtml(t(_dgQEventLabel(e.event_type))) + '</td>' +
      '<td style="' + cell + '">' + escapeHtml(window.HumanLabels.enumLabel('severity', e.severity)) + '</td>' +
      '<td style="' + cell + '">' + escapeHtml(e.field_code || '—') + '</td>' +
      '<td style="' + cell + '">' + escapeHtml(e.batch_no ? (e.batch_no + (e.process_code ? '（' + e.process_code + '）' : '')) : t('未绑定生产批次')) + '</td>' +
      '<td style="' + cell + ';max-width:240px;word-break:break-all">' + escapeHtml(e.message || '—') + '</td>' +
      '<td style="' + cell + '">' + escapeHtml(formatUtcDate(e.created_at)) + '</td>' +
    '</tr>';
  }).join('');
  return (events.length >= _DGQ_LIMIT
      ? '<div style="margin-bottom:6px;color:var(--warning);font-size:calc(12px*var(--font-scale))">' +
        escapeHtml(t('只显示前 {n} 条（按严重度优先）；处理完这一批后再打开，会列出剩下的。', { n: _DGQ_LIMIT })) + '</div>'
      : '') +
    '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:calc(12px*var(--font-scale))">' +
    '<thead><tr>' +
      '<th style="text-align:left;padding:5px 8px;border-bottom:1px solid var(--border)"><input type="checkbox" id="dgQSelectAll" title="' + escapeHtml(t('全选当前筛选出的例外')) + '" ' + gwAction.on('change', 'dg.qResolveToggleAll') + '></th>' +
      [t('例外类型'), t('严重度'), t('字段'), t('生产批次'), t('说明（数值与判据）'), t('发生时间')].map(function (h) {
        return '<th style="text-align:left;padding:5px 8px;border-bottom:1px solid var(--border)">' + escapeHtml(h) + '</th>';
      }).join('') +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
      '<select class="gw-select" id="dgQResolveReason" style="min-width:280px">' +
        '<option value="">' + escapeHtml(t('请选择处理结论')) + '</option>' +
        '<option value="' + escapeHtml(t('已复核原始数据，判定为可接受偏差')) + '">' + escapeHtml(t('已复核原始数据，判定为可接受偏差')) + '</option>' +
        '<option value="' + escapeHtml(t('已重新采集并覆盖异常数据')) + '">' + escapeHtml(t('已重新采集并覆盖异常数据')) + '</option>' +
        '<option value="' + escapeHtml(t('已按偏差处理流程闭环')) + '">' + escapeHtml(t('已按偏差处理流程闭环')) + '</option>' +
        '<option value="__other__">' + escapeHtml(t('其他（请补充说明）')) + '</option>' +
      '</select>' +
      '<input class="form-input" id="dgQResolveNote" style="min-width:280px" placeholder="' + escapeHtml(t('选择"其他"时填写处理说明')) + '">' +
      '<button class="gw-btn primary" id="dgQResolveBtn" ' + gwAction('dg.qResolveConfirm') + '>' + escapeHtml(t('标记已处理')) + '</button>' +
    '</div>';
}

function _dgqSyncSelection() {
  var boxes = document.querySelectorAll('input[data-dgq-id]');
  var n = 0;
  for (var i = 0; i < boxes.length; i += 1) if (boxes[i].checked) n += 1;
  var all = document.getElementById('dgQSelectAll');
  if (all) { all.checked = boxes.length > 0 && n === boxes.length; all.indeterminate = n > 0 && n < boxes.length; }
  var btn = document.getElementById('dgQResolveBtn');
  if (btn) btn.textContent = n > 0 ? t('标记已处理（{n} 条）', { n: n }) : t('标记已处理');
}

async function _dgqRenderList() {
  var host = document.getElementById('dgQResolveList');
  if (!host) return;
  host.innerHTML = '<div style="color:var(--text-secondary);font-size:calc(12px*var(--font-scale))">' + escapeHtml(t('加载中…')) + '</div>';
  var r = await _dgqFetch();
  if (!r || !r.ok) { host.innerHTML = '<div style="color:var(--danger)">' + escapeHtml(gwApiErr(r, t('读取质量例外失败'))) + '</div>'; return; }
  host.innerHTML = _dgqListHtml(r.data || []);
  _dgqSyncSelection();
}

window.dgQOpenResolve = async function (scope) {
  _dgqFilter = 'blocking';
  _dgqScope = scope && (scope.batchIds || scope.processCode) ? scope : null;
  var filterSel = '<select class="gw-select" id="dgQSeverityFilter" style="min-width:240px" ' + gwAction.on('change', 'dg.qResolveFilter') + '>' +
    _DGQ_FILTERS.map(function (f) {
      return '<option value="' + escapeHtml(f.key) + '"' + (f.key === _dgqFilter ? ' selected' : '') + '>' + escapeHtml(t(f.label)) + '</option>';
    }).join('') + '</select>';
  gwDrawer({
    title: t('处理质量例外'),
    subtitle: (_dgqScope ? t('范围：{scope}。', { scope: _dgqScope.label || '' }) : t('范围：全库所有工艺与回执（请逐条核对生产批次再处理）。')) +
      t('只列出未处理的例外，按严重度优先；处理会写入处理人、处理时刻与审计留痕。训练准入等级只受阻断 / 严重例外影响。'),
    width: '820px',
    body: '<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">' +
        '<span style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary)">' + escapeHtml(t('严重度')) + '</span>' + filterSel +
      '</div><div id="dgQResolveList"></div>',
  });
  await _dgqRenderList();
};

window.dgQResolveConfirm = async function () {
  var boxes = document.querySelectorAll('input[data-dgq-id]');
  var ids = [];
  for (var i = 0; i < boxes.length; i++) {
    if (boxes[i].checked) ids.push(String(boxes[i].getAttribute('data-dgq-id')));
  }
  if (!ids.length) { showToast(t('请先勾选要处理的质量例外'), 'error'); return; }
  var reasonEl = document.getElementById('dgQResolveReason');
  var reason = reasonEl ? String(reasonEl.value || '') : '';
  var noteEl = document.getElementById('dgQResolveNote');
  var note = noteEl ? String(noteEl.value || '').trim() : '';
  if (reason === '__other__') {
    if (!note) { showToast(t('选择"其他"时必须填写处理说明'), 'error'); return; }
    reason = note;
  } else if (note) {
    reason = reason + '：' + note;
  }
  if (!reason) { showToast(t('请选择处理结论'), 'error'); return; }
  var token = await requestCapabilityToken('data.quality.event.resolve',
    t('处理质量例外会改变未解决例外计数并影响训练准入口径，请输入密码确认'));
  if (!token) return;
  var r = await window.api.dataQuality.resolveEvents(ids, reason, token);
  if (r && r.ok) {
    showToast(t('已处理 {n} 条质量例外。', { n: r.data.resolved }), 'success');
    _dgQualityReload();
    if (window.GwPipelineShell) window.GwPipelineShell.notifyMutation();
    await _dgqRenderList();   // 抽屉留着：处理完一批，列表即刷新为剩下的
  } else {
    showToast(gwApiErr(r, t('处理质量例外失败')), 'error');
  }
};

(function () {
  if (typeof window.gwRegisterActions !== 'function') return;
  window.gwRegisterActions({
    'dg.qResolveFilter': function (el) { _dgqFilter = String((el && el.value) || 'blocking'); _dgqRenderList(); },
    'dg.qResolveToggleAll': function (el) {
      var on = !!(el && el.checked);
      var boxes = document.querySelectorAll('input[data-dgq-id]');
      for (var i = 0; i < boxes.length; i += 1) boxes[i].checked = on;
      _dgqSyncSelection();
    },
    'dg.qResolveRowToggle': function () { _dgqSyncSelection(); },
  });
}());
