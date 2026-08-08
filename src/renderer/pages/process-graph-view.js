// G2 工艺图谱 view。
// V6.2 W1：四种工作目的视图共享同一张图谱画布，不复制数据源或菜单。
(function () {
  var r = window.GwFeatureModules = window.GwFeatureModules || {};
  var VIEW_DEFINITIONS = {
    run: {
      labelKey: '运行视图',
      // U1：选项后缀——让人在**选之前**就知道该选哪个，而不是选完看说明才知道选错了。
      optionSuffixKey: '看现场',
      descriptionKey: '选择授权批次、回放状态、查看异常/质量/建议并生成任务',
      readOnly: true,
    },
    analysis: {
      labelKey: '分析视图',
      optionSuffixKey: '查原因',
      descriptionKey: '沿根因路径、黄金参照、What-if 与证据检查进行分析',
      readOnly: true,
    },
    config: {
      labelKey: '组态视图',
      optionSuffixKey: '改配置',
      descriptionKey: '编辑拓扑、DXF、字段语义、单位和约束草稿；发布仍需复核',
      readOnly: false,
    },
    audit: {
      labelKey: '审计视图',
      optionSuffixKey: '追证据',
      descriptionKey: '只读追溯图谱版本、快照、模型、候选、人工决策并导出重放',
      readOnly: true,
    },
  };
  var ROLE_VIEWS = {
    operator: ['run'],
    admin: ['run', 'analysis', 'config', 'audit'],
    engineer: ['analysis'],
    analyst: ['analysis'],
    configurator: ['config'],
    auditor: ['audit'],
    approver: ['audit'],
  };

  function normalizeRole(role) {
    return String(role || '').trim().toLowerCase();
  }

  function allowedModes(role) {
    var modes = ROLE_VIEWS[normalizeRole(role)];
    return modes ? modes.slice() : [];
  }

  function canAccess(role, mode) {
    return allowedModes(role).indexOf(String(mode || '').trim()) !== -1;
  }

  function defaultMode(role) {
    var modes = allowedModes(role);
    return modes[0] || 'run';
  }

  r.processGraphView = {
    text: function (value) { return escapeHtml(value == null ? '' : String(value)); },
    definitions: VIEW_DEFINITIONS,
    roles: ROLE_VIEWS,
    normalizeRole: normalizeRole,
    allowedModes: allowedModes,
    canAccess: canAccess,
    defaultMode: defaultMode,
  };
}());
