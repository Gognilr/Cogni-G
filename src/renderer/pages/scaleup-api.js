// G2 scaleup API adapter：让页面业务逻辑不再直接依赖 window.api 的嵌套结构。
(function () {
  var root = window.GwFeatureModules = window.GwFeatureModules || {};
  root.scaleupApi = {
    unwrap: function (res) { return root.unwrap(res, 'scaleup.edit'); },
    listProjects: function () { return window.api.scaleup.listProjects(); },
    getProject: function (id) { return window.api.scaleup.getProject(id); },
    listRuns: function (id) { return window.api.scaleup.listRuns(id); }
  };
}());
