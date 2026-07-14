// G2：Vanilla 页面拆分共享底座。各页面保留原有全局入口，状态/API/视图则可独立测试。
(function () {
  'use strict';
  var root = window.GwFeatureModules = window.GwFeatureModules || {};
  root.createState = function (initial) {
    var data = Object.assign({}, initial || {});
    return {
      get: function (key) { return data[key]; },
      set: function (key, value) { data[key] = value; return value; },
      patch: function (next) { Object.assign(data, next || {}); return data; },
      snapshot: function () { return Object.assign({}, data); }
    };
  };
  root.unwrap = function (res, capabilityOp) {
    if (res && typeof res === 'object' && (res.errorCode === 'CAPABILITY_REQUIRED' || res.errorCode === 'CAPABILITY_EXPIRED') && capabilityOp && window.clearCapabilityTokenCache) {
      window.clearCapabilityTokenCache(capabilityOp);
    }
    if (res && typeof res === 'object' && Object.prototype.hasOwnProperty.call(res, 'ok')) return res.ok ? (res.data != null ? res.data : true) : null;
    return res;
  };
  root.error = function (res, fallback) { return window.gwApiErr ? window.gwApiErr(res, fallback) : (res && res.errorMsg) || fallback; };
}());
