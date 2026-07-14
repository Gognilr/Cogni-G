// G2 DOE view。
(function () { var r = window.GwFeatureModules = window.GwFeatureModules || {}; r.doeView = { format: function (value, digits) { var n = window.gwParseNum ? window.gwParseNum(value) : parseFloat(value); return n === null || !isFinite(n) ? '-' : escapeHtml(n.toLocaleString(undefined, { maximumFractionDigits: digits == null ? 4 : digits })); } }; }());
