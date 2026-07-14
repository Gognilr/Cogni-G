// G2 scaleup view：纯显示辅助，避免 API/状态逻辑继续沉入页面主体。
(function () { var r = window.GwFeatureModules = window.GwFeatureModules || {}; r.scaleupView = { empty: function (text) { return '<div class="empty-state">' + escapeHtml(text) + '</div>'; } }; }());
