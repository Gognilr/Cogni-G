// X3：四态唯一渲染入口；缺失或未知状态不是试运行。
(function () {
  function _t(label) { return typeof window.t === 'function' ? window.t(label) : label; }
  window.productionStatusBadge = function (status, label) {
    var key = typeof status === 'string' ? status.toUpperCase() : 'UNKNOWN';
    var display;
    switch (key) {
      case 'QUALIFIED': display = label || _t('合格'); break;
      case 'CONDITIONAL': display = label || _t('有条件'); break;
      case 'EXPERIMENTAL': display = label || _t('试运行'); break;
      case 'BLOCKED': display = label || _t('阻断'); break;
      default: key = 'UNKNOWN'; display = _t('未评估');
    }
    return '<span class="production-status production-status-' + key.toLowerCase() + '">' + escapeHtml(display) + '</span>';
  };
}());
