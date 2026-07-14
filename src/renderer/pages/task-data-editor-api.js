// G2 任务数据编辑 API adapter。
(function () { var r = window.GwFeatureModules = window.GwFeatureModules || {}; r.taskDataEditorApi = { unwrap: function (res) { return r.unwrap(res); }, listGraph: function () { return window.api.graph.list(); } }; }());
