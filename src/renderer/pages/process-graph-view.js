// G2 工艺图谱 view。
// V6.2 W1：四种工作目的视图共享同一张图谱画布，不复制数据源或菜单。
(function () {
  var r = window.GwFeatureModules = window.GwFeatureModules || {};
  // Z1 ㊽（用户拍板）：原「运行 / 分析 / 组态 / 审计」四视图里 12 个控件四个视图都显示，切视图起不到分流作用，
  // 反把证据快照、叠加、就绪度、MOC 等工程术语全摊在「看现场」里。收成两个：
  //   查看——只看流程图（缩放 / 流向 / 导出）；某次任务的数据改为从任务进入（「在流程图上查看本任务数据」），
  //         回放 / 根因 / 子图建任务收进进入后出现的任务数据条，不再常驻工具栏；
  //   组态——搭流程、字典、测点绑定、组态检查、图谱管理（含版本差异 / MOC）。
  // 系统实际只有 admin / operator 两种角色（users.role CHECK），其余角色映射是死配置，一并删去。
  var VIEW_DEFINITIONS = {
    run: {
      labelKey: '查看视图',
      optionSuffixKey: '看流程图',
      descriptionKey: '查看流程图与节点；在任务里点「在流程图上查看本任务数据」可把那次的数据画到图上',
      readOnly: true,
    },
    config: {
      labelKey: '组态视图',
      optionSuffixKey: '改配置',
      descriptionKey: '搭流程、维护字典、绑定测点、组态检查与图谱管理；发布仍需复核',
      readOnly: false,
    },
  };
  var ROLE_VIEWS = {
    operator: ['run'],
    admin: ['run', 'config'],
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
