// Render direct value lineage and the task-field aggregate lineage in one place.
(function () {
  'use strict';

  var valueColumns = {
    task_raw_material_metric_value: ['value_number', 'value_text'],
    task_process_metric_value: ['setpoint_value', 'actual_value', 'average_value', 'max_value', 'min_value', 'current_value', 'value_t_minus_1', 'value_t_minus_2'],
    task_stage_result_value: ['current_value_number', 'current_value_text', 'target_value_number', 'target_value_text'],
    task_product_result_value: ['current_value_number', 'current_value_text', 'target_value_number', 'target_value_text', 'actual_value_number', 'actual_value_text'],
  };

  function render(taskId, entityType, rowId, fieldCode, fieldName, row) {
    var drawer = window.EvidenceDrawer;
    if (!drawer || !fieldCode) return '';
    var currentValues = {};
    (valueColumns[entityType] || []).forEach(function (column) { currentValues[column] = row && row[column]; });
    var stateLabels = {
      manual_modified: t('已手工修改'),
      manual_entry: t('手工录入'),
      mismatch: t('当前值与血缘不一致'),
      file: t('文件来源'),
      batch: t('批次来源'),
      scaleup_basis: t('放大基准值（非目标装置读数）'),
    };
    var directLabel = stateLabels[row && row.evidence_state] || t('来源');
    var direct = rowId !== undefined && rowId !== null
      ? drawer.renderBadge({ entityType: entityType, entityId: rowId, fieldCode: fieldCode, fieldName: fieldName,
        label: directLabel, currentValues: currentValues || {} })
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
