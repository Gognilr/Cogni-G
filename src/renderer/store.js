// P2-T11: 极简全局状态 store
// 状态变更时通过 eventBus 广播 'store:change' 和 'store:change:<key>' 事件
// 用法：
//   store.set('activeTaskId', 42);
//   store.get('currentUser');
//   eventBus.on('store:change:mlServiceStatus', function(d) { /* d.value, d.prev */ });
(function () {
  'use strict';
  var _state = {
    /** 当前登录的操作员名（字符串，null = 未登录）*/
    currentUser: null,
    /** 当前决策/查看中的任务 ID（数字，null = 无）*/
    activeTaskId: null,
    /** ML 服务运行状态: 'unknown' | 'running' | 'stopped' | 'error' */
    mlServiceStatus: 'unknown',
  };

  window.store = {
    /**
     * 读取状态值
     * @param {string} key
     * @returns {*}
     */
    get: function (key) {
      return _state[key];
    },

    /**
     * 写入状态值，仅值变更时才触发事件（严格相等比较）
     * @param {string} key
     * @param {*} value
     */
    set: function (key, value) {
      var prev = _state[key];
      if (prev === value) return;
      _state[key] = value;
      if (window.eventBus) {
        window.eventBus.emit('store:change', { key: key, value: value, prev: prev });
        window.eventBus.emit('store:change:' + key, { value: value, prev: prev });
      }
    },

    /**
     * 返回当前全部状态的浅拷贝（只读快照）
     * @returns {Object}
     */
    getAll: function () {
      return Object.assign({}, _state);
    },
  };
})();
