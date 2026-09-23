// Render direct value lineage and the task-field aggregate lineage in one place.
(function () {
  'use strict';

  function render(taskId, entityType, rowId, fieldCode, fieldName) {
    var drawer = window.EvidenceDrawer;
    if (!drawer || !fieldCode) return '';
    var direct = rowId !== undefined && rowId !== null
      ? drawer.renderBadge({ entityType: entityType, entityId: rowId, fieldCode: fieldCode, fieldName: fieldName })
      : '';
    var aggregate = taskId
      ? drawer.renderBadge({
        entityType: 'task_field',
        entityId: String(taskId) + '::' + String(fieldCode),
        fieldCode: fieldCode,
        fieldName: fieldName,
        label: t('任务字段来源'),
      })
      : '';
    return (direct && aggregate ? ' ' : '') + direct + aggregate;
  }

  window.TaskFieldEvidenceBadges = { render: render };
})();
