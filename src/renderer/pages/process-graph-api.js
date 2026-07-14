// G2 工艺图谱 API adapter。
(function () { var r = window.GwFeatureModules = window.GwFeatureModules || {}; r.processGraphApi = { list: function () { return window.api.graph.list(); }, unwrap: function (res) { return r.unwrap(res, 'graph.edit'); } }; }());
