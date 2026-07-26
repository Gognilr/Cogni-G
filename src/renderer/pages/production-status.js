// X3：四态唯一渲染入口。调用者只能传枚举，禁止自行拼颜色或图形。
(function () {
  var labels = { QUALIFIED:'Qualified', CONDITIONAL:'Conditional', EXPERIMENTAL:'Experimental', BLOCKED:'Blocked' };
  window.productionStatusBadge = function (status, label) {
    var key = String(status || 'EXPERIMENTAL').toUpperCase();
    if (!labels[key]) key = 'EXPERIMENTAL';
    return '<span class="production-status production-status-' + key.toLowerCase() + '">' + escapeHtml(label || labels[key]) + '</span>';
  };
}());
