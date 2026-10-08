// G2 scaleup API adapter：让页面业务逻辑不再直接依赖 window.api 的嵌套结构。
(function () {
  var root = window.GwFeatureModules = window.GwFeatureModules || {};
  root.scaleupApi = {
    unwrap: function (res) { return root.unwrap(res, 'scaleup.edit'); },
    listProjects: function () { return window.api.scaleup.listProjects(); },
    getProject: function (id) { return window.api.scaleup.getProject(id); },
    listRuns: function (id) { return window.api.scaleup.listRuns(id); },
    // V6.8 S4-2a：放大推演任务通道的页面侧适配（S4-2c 的「推演」页签消费；建任务透传 scaleup.edit 令牌）。
    deductionAssess: function (params) { return window.api.scaleupDeduction.assess(params); },
    deductionCreate: function (params, token) { return window.api.scaleupDeduction.create(params, token); },
    deductionList: function (params) { return window.api.scaleupDeduction.list(params); }
  };
}());
