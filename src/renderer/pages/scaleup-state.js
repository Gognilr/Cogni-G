// G2 scaleup state：与旧全局变量并存，供新功能渐进迁移。
(function () { var r = window.GwFeatureModules = window.GwFeatureModules || {}; r.scaleupState = r.createState({ projectId: null, tab: 'dashboard', runs: {} }); }());
