(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.gwSafePageRestore = api;
})(typeof window !== 'undefined' ? window : globalThis, function() {
  'use strict';

  async function resolve(options) {
    var fallback = String(options.fallback || 'page-task-center');
    var sandboxStatus = null;
    try {
      sandboxStatus = await options.getSandboxStatus();
    } catch (e) {
      if (typeof options.onError === 'function') options.onError('sandbox-status', e);
      return fallback;
    }
    var statusKnown = !!(sandboxStatus && sandboxStatus.ok === true && sandboxStatus.data &&
      typeof sandboxStatus.data.active === 'boolean');
    if (!statusKnown || sandboxStatus.data.active) return fallback;

    var lastPage = null;
    try {
      lastPage = await options.restoreLastPage();
    } catch (e) {
      if (typeof options.onError === 'function') options.onError('last-page', e);
      return fallback;
    }
    return lastPage && options.isSafe(lastPage) ? lastPage : fallback;
  }

  return { resolve: resolve };
});
