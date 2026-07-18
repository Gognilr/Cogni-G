'use strict';
/**
 * H5 UI 冒烟动作注册表
 *
 * 维护纪律（横切纪律 3c/7 配套）：新增页面或新增 Modal/抽屉时，必须在此注册
 * 对应的打开动作——open 动作正是 t 遮蔽类运行时崩溃的触发点，不注册=冒烟盲区。
 *
 * 选择器约定：一律用 id 或 **[data-action="…"]**（语言无关），禁止用按钮文字
 * （切英文后文字选择器全部失效）。
 *
 * ⚠ 禁止再用 `[onclick*="fn"]` 选择器（P1-4 事件委托迁移中，内联处理器正被逐页迁走，
 * 迁到哪页哪页的 onclick 选择器就失效）：`click` 失配会报失败尚可发现，但 **`clickIf`
 * 失配是静默跳过**——冒烟照样报绿而该动作实为空转（audit-center 已真实发生过）。
 * `test/v57-p14-action-delegation.js` 的 P14-7 会拦截此类残留选择器。
 *
 * 动作格式：{ '页面id': [ { desc, steps: [op, ...] } ] }
 *   op 类型：
 *     { click: 'css选择器' }            —— 点击（找不到元素 = 失败，注册表过期）
 *     { clickIf: 'css选择器' }          —— 存在才点（条件性 UI，如有数据才出现的按钮）
 *     { fill: ['css选择器', '值'] }     —— 填输入框
 *     { wait: 毫秒 }                    —— 等待
 *     { closeModal: true }              —— 调全局 closeModal() 并兜底移除残留 dialog
 */
module.exports = {
  'page-task-center': [
    {
      desc: '创建任务 Modal 开/关',
      steps: [
        { click: '[data-action="task.showCreateModal"]' },
        { wait: 500 },
        { closeModal: true },
      ],
    },
  ],

  'page-process-graph': [
    {
      desc: '字典管理抽屉 开/关（含物性关联式 Tab）',
      steps: [
        { click: '[data-action="pg.toggleDictDrawer"]' },
        { wait: 800 },
        { click: '[data-action="pg.dictSwitchTab"][data-action-args=\'["propCorr"]\']' },
        { wait: 600 },
        { click: '[data-action="pg.toggleDictDrawer"]' },
        { wait: 300 },
      ],
    },
  ],

  'page-rules-center': [
    {
      desc: '创建规则 Modal 开/关',
      steps: [
        { click: '[data-action="rules.showCreateModal"]' },
        { wait: 500 },
        { closeModal: true },
      ],
    },
  ],

  'page-task-data-editor': [
    // P0-B2：编辑器页面基础渲染验证（无任务时显示占位状态，不崩溃即通过）
    // OCR「📷 拍照识别」按钮在编辑器工具栏中，需加载任务才可见，此处仅验证页面不崩溃。
    // clickIf 找不到元素时静默跳过，不报失败。
    {
      desc: 'P0-B2 编辑器页面基础渲染（OCR 按钮所在页面）',
      steps: [
        { wait: 300 },
        // showOcrPickModal 按钮仅在编辑器内有任务时可见，无任务则不存在，静默跳过
        { clickIf: '[data-action="tde.showOcrPickModal"]' },
        { wait: 200 },
        { closeModal: true },
      ],
    },
    // P0-B5：LLM 文本抽取 Modal（仅在编辑器有任务时可见，clickIf 静默跳过）
    {
      desc: 'P0-B5 LLM 文本抽取 Modal 开/关',
      steps: [
        { wait: 200 },
        { clickIf: '[data-action="tde.showLlmExtractModal"]' },
        { wait: 200 },
        { closeModal: true },
      ],
    },
  ],

  'page-data-gateway': [
    {
      // 基础默认显示 import/mapping/browse（稳态/越限/化验/时滞收在「高级」开关后，
      // 其渲染代码未变；`_dgAdvancedMode` 跨 zh/en 两轮遍历会保留，靠 toggle 进高级非幂等，
      // 故 smoke 仅轮巡常显的基础 Tab，避免 false 失败）。
      desc: 'Tab 轮巡（基础：位号映射/数据浏览/文件导入）',
      steps: [
        // 带参 action 必须连 data-action-args 一起匹配，否则三个 tab 会选中同一颗按钮
        { click: '[data-action="dg.switchTab"][data-action-args=\'["mapping"]\']' },
        { wait: 500 },
        { click: '[data-action="dg.switchTab"][data-action-args=\'["browse"]\']' },
        { wait: 500 },
        { click: '[data-action="dg.switchTab"][data-action-args=\'["import"]\']' },
        { wait: 500 },
      ],
    },
  ],

  'page-audit-center': [
    // v1 仅渲染主视图；Tab 轮巡待补注册
    {
      desc: 'P4-1 创建脱敏规则 Modal（含无量纲化策略+基准来源联动）',
      steps: [
        { clickIf: '[data-action="audit.showCreateDesenRuleModal"]' },
        { wait: 500 },
        { closeModal: true },
      ],
    },
  ],

  'page-ml-monitor': [
    {
      desc: 'G3 增益矩阵 Tab 切换（gainmatrix tab 渲染）',
      steps: [
        { click: '[data-action="ml.switchTab"][data-action-args=\'["gainmatrix"]\']' },
        { wait: 500 },
        { click: '[data-action="ml.switchTab"][data-action-args=\'["status"]\']' },
        { wait: 300 },
      ],
    },
  ],

  'page-settings': [
    // 管理员门卫由 ui-smoke.js 自动处理；v1 仅渲染默认 Tab
    {
      desc: 'H6 训练沙箱 Tab 渲染（renderSandboxTab 异步状态读取）',
      steps: [
        { clickIf: '[data-action="settings.switchTab"][data-action-args=\'["sandbox"]\']' },
        { wait: 600 },
        { clickIf: '[data-action="settings.switchTab"][data-action-args=\'["general"]\']' },
        { wait: 300 },
      ],
    },
  ],
};
