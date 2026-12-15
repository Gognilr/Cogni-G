/* W5-3: pure projection only. No requests, actions, audit writes or recomputation. */
(function () {
  'use strict';
  function safe(value) { return escapeHtml(String(value)); }
  function requireFact(value) { if (!value) throw new Error('Incomplete comparison'); }
  function positiveId(id) { return Number.isSafeInteger(id) && id > 0; }
  function text(s) { return typeof s === 'string' && s.trim(); }
  function number(value, meta) {
    requireFact(Number.isFinite(value));
    var display = typeof window.formatQuantityValue === 'function' && meta.precision_abs > 0
      ? window.formatQuantityValue(value, meta.precision_abs) : String(value);
    return safe(value !== 0 && Number(display) === 0 ? value : display);
  }
  function label(map, key) {
    requireFact(typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key));
    return safe(map[key]);
  }
  function card(row, task, recs, snapshots) {
    requireFact(row && positiveId(row.manifest_id) && positiveId(row.recommendation_id) &&
      row.task_id === task.id && text(task.process_code) && row.process_code === task.process_code &&
      text(task.production_batch_id) && row.batch_id === task.production_batch_id && text(row.model_version) &&
      text(row.snapshot_id) && row.result && row.result.source === 'SYSTEM_PREDICTED');
    var matched = recs.filter(r => r.id === row.recommendation_id && r.task_id === task.id);
    var history = snapshots.filter(s => s.task_id === task.id && s.snapshot_id === row.snapshot_id);
    requireFact(matched.length === 1 && history.length === 1);
    var rec = matched[0], field = row.result.field, pts = row.result.points;
    var binding = JSON.parse(history[0].completion_json).decision_binding;
    requireFact(binding.contract === 'decision-result.v1' && binding.task_id === task.id &&
      binding.snapshot_id === row.snapshot_id && binding.second_rule_status === 'passed' &&
      binding.rows.filter(r => r.recommendation_id === rec.id && r.manifest_id === row.manifest_id).length === 1);
    var lo = rec.suggested_range_min, hi = rec.suggested_range_max, current = rec.current_value_at_proposal;
    requireFact(rec.recommendation_code === row.recommendation_code && rec.action_target_type === 'metric' &&
      rec.action_target_code === field.field_code && text(field.unit) && field.unit === rec.unit &&
      rec.current_value_unit_at_proposal === field.unit && [lo,hi,current].every(Number.isFinite) && lo < hi &&
      Array.isArray(pts) && pts.length === 4);
    var expected = [lo,lo / 2 + hi / 2,hi,current];
    var names = [t('下限（保守）'),t('中点（居中）'),t('上限（激进）'),t('维持现状')];
    var domains = {in_dist:t('适用域内'),near_boundary:t('接近适用边界')};
    var rules = {pass:t('通过'),warning:t('有警告'),blocked:t('未通过'),unchecked:t('未完整核验')};
    var rank = {not_compared:t('未比较'),dominated:t('存在更优点'),frontier:t('未被其他点支配')};
    var targets;
    var lines = pts.map(function (p,i) {
      requireFact(p.position === ['low','mid','high','current'][i] && p.value === expected[i] &&
        Array.isArray(p.targets) && p.targets.length && ['PREDICT','DEGRADED'].includes(p.reliability));
      var keys = p.targets.map(y => [y.field_code,y.unit]);
      if (!targets) targets = keys;
      requireFact(JSON.stringify(keys) === JSON.stringify(targets) && new Set(keys.map(k => k[0])).size === keys.length);
      var intervals = p.targets.map(function (y) {
        requireFact(text(y.field_code) && text(y.unit) && y.low <= y.predicted_value && y.predicted_value <= y.high);
        return '<div>' + safe(y.field_name || y.field_code) + ' ' + number(y.predicted_value,y) +
          ' [' + number(y.low,y) + ', ' + number(y.high,y) + '] ' + safe(y.unit) + '</div>';
      }).join('');
      return '<tr data-position="' + p.position + '"><th scope="row">' + safe(names[i]) + '</th><td>' + number(p.value,field) + ' ' + safe(field.unit) +
        '</td><td>' + intervals + '</td><td>' + label(domains,p.domain) +
        (p.reliability === 'DEGRADED' ? ' · ' + safe(t('可信度下降')) : '') + '</td><td>' +
        number(p.margin,field) + ' ' + safe(field.unit) + '</td><td>' + label(rules,p.rule) +
        '</td><td>' + label(rank,p.comparison) + '</td></tr>';
    }).join('');
    var headings = [t('对照点'),t('取值'),t('预测值与区间'),t('适用域'),t('操作量安全裕度'),t('规则核验'),t('稳健比较')];
    return '<section class="data-panel" data-decision-local-comparison="' + rec.id + '" style="margin-bottom:12px"><div class="data-panel-title">' +
      safe(t('本机四点对照')) + ' · ' + safe(field.field_name || field.field_code) + ' · ' + safe(rec.recommendation_code) +
      '</div><div style="overflow-x:auto"><table class="data-table"><thead><tr>' +
      headings.map(h => '<th scope="col">' + safe(h) + '</th>').join('') + '</tr></thead><tbody>' + lines +
      '</tbody></table></div><p>' + safe(t('仅供参考：本系统不下发控制指令')) + '</p></section>';
  }
  window.renderDecisionLocalComparison = function (task, recs, history, options) {
    if (!task || !positiveId(task.id) || !Array.isArray(recs) || !options || options.ok !== true ||
        !options.data || options.data.task_id !== task.id || !Array.isArray(options.data.comparisons)) return '';
    var snapshots = Array.isArray(history) ? history : history && history.ok === true && history.data;
    if (!Array.isArray(snapshots)) return '';
    var seen = new Set();
    return options.data.comparisons.map(function (row) {
      try {
        if (seen.has(row.recommendation_id)) return '';
        seen.add(row.recommendation_id);
        return card(row,task,recs,snapshots);
      } catch (_) { return ''; }
    }).join('');
  };
})();
