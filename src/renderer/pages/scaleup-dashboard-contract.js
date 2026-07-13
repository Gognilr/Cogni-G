// V5.6 P1：研发放大驾驶舱唯一消费契约。
// 同一纯函数同时供 renderer 与 Node 回归使用，避免 service DTO 与页面取值再次漂移。
(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ScaleupDashboardContract = api;
})(typeof window !== 'undefined' ? window : globalThis, function() {
  var LEVEL_KEYS = ['lab', 'pilot', 'prod'];

  function finiteOrNull(value) {
    var parsed = parseFloat(String(value));
    return isFinite(parsed) ? parsed : null;
  }

  function levelSource(data) {
    var source = data && data.level_completion;
    if (Array.isArray(source)) {
      var mapped = {};
      source.forEach(function(row) {
        if (row && LEVEL_KEYS.indexOf(row.level) >= 0) mapped[row.level] = row;
      });
      return mapped;
    }
    return source && typeof source === 'object' ? source : {};
  }

  function normalizeLevel(raw, key) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var processCode = raw.process_code ? String(raw.process_code) : null;
    var bound = raw.bound === true || !!processCode;
    var hasScaleBasis = raw.has_scale_basis === true;
    var completionPct = finiteOrNull(raw.completion_pct);
    if (completionPct === null) completionPct = bound ? (hasScaleBasis ? 100 : 50) : 0;
    return {
      level: key,
      bound: bound,
      process_code: processCode,
      has_scale_basis: hasScaleBasis,
      completion_pct: Math.max(0, Math.min(100, completionPct))
    };
  }

  function normalizeSummary(data) {
    data = data && typeof data === 'object' ? data : {};
    var source = levelSource(data);
    var levels = {};
    LEVEL_KEYS.forEach(function(key) { levels[key] = normalizeLevel(source[key], key); });
    var latestRun = data.latest_run && typeof data.latest_run === 'object' ? data.latest_run : null;
    return Object.assign({}, data, {
      level_completion: levels,
      latest_run: latestRun ? Object.assign({}, latestRun, {
        risk: latestRun.risk && typeof latestRun.risk === 'object' ? latestRun.risk : null,
        econ: latestRun.econ && typeof latestRun.econ === 'object' ? latestRun.econ : null
      }) : null
    });
  }

  function latestMetrics(run) {
    var risk = run && run.risk && typeof run.risk === 'object' ? run.risk : {};
    var econ = run && run.econ && typeof run.econ === 'object' ? run.econ : {};
    return {
      // 兼容历史 risk_json；新记录只认未校准风险筛查指数。
      risk_screening_index: finiteOrNull(risk.risk_screening_index != null ? risk.risk_screening_index : risk.failure_probability),
      roi: finiteOrNull(econ.roi)
    };
  }

  return {
    LEVEL_KEYS: LEVEL_KEYS.slice(),
    normalizeSummary: normalizeSummary,
    latestMetrics: latestMetrics
  };
});
