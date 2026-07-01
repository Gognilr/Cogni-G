// P2-T11: 极简发布-订阅事件总线（< 30 行）
// 用法：
//   var unsub = eventBus.on('store:change', function(data) { ... });
//   eventBus.emit('my-event', payload);
//   eventBus.once('my-event', function(data) { ... });
//   unsub(); // 取消订阅
(function () {
  'use strict';
  var _listeners = {};

  window.eventBus = {
    on: function (event, handler) {
      if (!_listeners[event]) _listeners[event] = [];
      _listeners[event].push(handler);
      return function () { window.eventBus.off(event, handler); };
    },
    off: function (event, handler) {
      if (!_listeners[event]) return;
      _listeners[event] = _listeners[event].filter(function (h) { return h !== handler; });
    },
    emit: function (event, data) {
      (_listeners[event] || []).slice().forEach(function (h) {
        try { h(data); } catch (e) { console.warn('[EventBus] handler error for "' + event + '":', e); }
      });
    },
    once: function (event, handler) {
      var unsub = window.eventBus.on(event, function (data) {
        unsub();
        handler(data);
      });
    },
  };
})();
