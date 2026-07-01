'use strict';
/**
 * H5 UI 冒烟动作注册表
 *
 * 维护纪律（横切纪律 3c/7 配套）：新增页面或新增 Modal/抽屉时，必须在此注册
 * 对应的打开动作——open 动作正是 t 遮蔽类运行时崩溃的触发点，不注册=冒烟盲区。
 *
 * 选择器约定：一律用 id 或 onclick 属性子串（语言无关），禁止用按钮文字
 * （切英文后文字选择器全部失效）。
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
        { click: '[onclick*="showCreateTaskModal"]' },
        { wait: 500 },
        { closeModal: true },
      ],
    },
  ],

  'page-process-graph': [
    {
      desc: '字典管理抽屉 开/关（含物性关联式 Tab）',
      steps: [
        { click: '[onclick*="pgToggleDictDrawer"]' },
        { wait: 800 },
        { click: '[onclick*="_pgDictSwitchTab(\'propCorr\')"]' },
        { wait: 600 },
        { click: '[onclick*="pgToggleDictDrawer"]' },
        { wait: 300 },
      ],
    },
  ],

  'page-rules-center': [
    {
      desc: '创建规则 Modal 开/关',
      steps: [
        { click: '[onclick*="showCreateRuleModal"]' },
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
        { clickIf: '[onclick*="showOcrPickModal"]' },
        { wait: 200 },
        { closeModal: true },
      ],
    },
    // P0-B5：LLM 文本抽取 Modal（仅在编辑器有任务时可见，clickIf 静默跳过）
    {
      desc: 'P0-B5 LLM 文本抽取 Modal 开/关',
      steps: [
        { wait: 200 },
        { clickIf: '[onclick*="showLlmExtractModal"]' },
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
        { click: '[onclick*="dgSwitchTab(\'mapping\')"]' },
        { wait: 500 },
        { click: '[onclick*="dgSwitchTab(\'browse\')"]' },
        { wait: 500 },
        { click: '[onclick*="dgSwitchTab(\'import\')"]' },
        { wait: 500 },
      ],
    },
  ],

  'page-audit-center': [
    // v1 仅渲染主视图；Tab 轮巡待补注册
    {
      desc: 'P4-1 创建脱敏规则 Modal（含无量纲化策略+基准来源联动）',
      steps: [
        { clickIf: '[onclick*="showCreateDesenRuleModal"]' },
        { wait: 500 },
        { closeModal: true },
      ],
    },
  ],

  'page-ml-monitor': [
    {
      desc: 'G3 增益矩阵 Tab 切换（gainmatrix tab 渲染）',
      steps: [
        { click: '[onclick*="mlSwitchTab(\'gainmatrix\')"]' },
        { wait: 500 },
        { click: '[onclick*="mlSwitchTab(\'status\')"]' },
        { wait: 300 },
      ],
    },
  ],

  'page-settings': [
    // 管理员门卫由 ui-smoke.js 自动处理；v1 仅渲染默认 Tab
    {
      desc: 'H6 训练沙箱 Tab 渲染（renderSandboxTab 异步状态读取）',
      steps: [
        { clickIf: '[onclick*="switchSettingsTab(\'sandbox\')"]' },
        { wait: 600 },
        { clickIf: '[onclick*="switchSettingsTab(\'general\')"]' },
        { wait: 300 },
      ],
    },
  ],
};
