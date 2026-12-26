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
 *     { expectVisible: 'css选择器' }    —— 断言点击后的目标已显示（不可见 = 失败）
 *     { expectGone: 'css选择器' }       —— 断言元素已从 DOM 消失（仍在 = 失败）
 *
 * ⚠ **click 只验证"按钮存在且可点"，不验证处理器跑没跑。** 凡是"点了应该关闭/消失"的
 * 交互，都要配一条 `expectGone`，否则按钮死掉时冒烟照样绿——P1-4 迁移后 showDrawer
 * 抽屉内所有按钮被 stopPropagation 截断、瘫痪多时而冒烟全绿，就是这么漏的。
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
        // admin 默认进入运行视图；字典入口属于组态视图，先走真实视图选择器再点击。
        { select: ['#pgViewMode', 'config'] },
        { wait: 400 },
        { click: '[data-action="pg.toggleDictDrawer"]' },
        { wait: 800 },
        { click: '[data-action="pg.dictSwitchTab"][data-action-args=\'["propCorr"]\']' },
        { wait: 600 },
        { click: '[data-action="pg.toggleDictDrawer"]' },
        { wait: 300 },
      ],
    },
    {
      // B2-5（OPT-14）：画布节点搜索定位 + 宽屏 4-Tab 抽屉打开/切 Tab/关闭交互
      desc: 'B2-5 画布搜索定位与宽屏 4-Tab 抽屉（含下拉控件与测点 Tab）',
      steps: [
        { select: ['#pgViewMode', 'config'] },
        { wait: 400 },
        { expectVisible: '#pgCanvasSearchInput' },
        { fill: ['#pgCanvasSearchInput', 'NO_SUCH_NODE_B25'] },
        { click: '[data-action="pg.canvasSearch"]' },
        { wait: 250 },
        // 搜索任意单字符（命中图谱中任一内置节点并选中，随后打开宽屏 4-Tab 抽屉）
        { fill: ['#pgCanvasSearchInput', 'a'] },
        { click: '[data-action="pg.canvasSearch"]' },
        { wait: 300 },
        { click: '[data-action="pg.canvasSearchNext"]' },
        { wait: 200 },
        { click: '[data-action="pg.openWideNodeDrawer"]' },
        { wait: 500 },
        // 若内置图谱存在节点则宽屏抽屉打开，校验 4-Tab 切换与关闭；若空库则 clickIf 安全跳过
        { clickIf: '#pgWideNodeDrawerRoot [data-wnd-tab="metrics"]' },
        { wait: 300 },
        { clickIf: '#pgWideNodeDrawerRoot [data-wnd-tab="safety"]' },
        { wait: 200 },
        { clickIf: '#pgWideNodeDrawerRoot [data-wnd-tab="edges"]' },
        { wait: 200 },
        { clickIf: '#pgWideNodeDrawerRoot [data-wnd-action="close"]' },
        { wait: 250 },
        { expectGone: '#pgWideNodeDrawerRoot [data-wnd-backdrop]' },
      ],
    },
    {
      // B3-1（OPT-14 远期）：小地图可折叠浮窗开关与只读态框选权限闸验证（无 pageerror、无横向溢出）
      desc: 'B3-1 画布小地图可折叠浮窗切换与只读态框选门卫',
      steps: [
        { select: ['#pgViewMode', 'config'] },
        { wait: 400 },
        { expectVisible: '#pgMinimapBtn' },
        { click: '#pgMinimapBtn' },
        { wait: 250 },
        { expectVisible: '#pgMinimapPanel[data-open="1"]' },
        { click: '#pgMinimapBtn' },
        { wait: 250 },
        { expectGone: '#pgMinimapPanel[data-open="1"]' },
        { expectVisible: '#pgMinimapBtn[aria-pressed="false"]' },
      ],
    },
  ],

  'page-rules-center': [
    {
      desc: '创建规则 Modal 开/关',
      steps: [
        // V6.8 S6-1：页面默认页签是「参数边界」，创建规则按钮在「按规则类型查看 → 约束规则」页签
        { click: '[data-action="rules.switchTab"][data-action-args=\'["rules"]\']' },
        { wait: 500 },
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
      // B1-4（OPT-01）：默认呈现单一醒目主入口「一拖即喂」，手工导入与「本机核对」留作次入口
      desc: 'B1-4 单一主入口默认可见 + 本机核对次入口切回',
      steps: [
        { click: '[data-action="dg.switchTab"][data-action-args=\'["pipeline"]\']' },
        { wait: 300 },
        { expectVisible: '#dgSmartDropHost [data-sdi-dropzone="1"]' },
        { click: '[data-action="dg.switchTab"][data-action-args=\'["workbook-review"]\']' },
        { wait: 300 },
        { click: '[data-action="dg.switchTab"][data-action-args=\'["pipeline"]\']' },
        { wait: 300 },
        { expectVisible: '#dgSmartDropHost [data-sdi-dropzone="1"]' },
      ],
    },
    {
      // R51：旧 mapping 已下线；走实际的接入配置 → 映射规则，只查看，不提议或发布。
      desc: '高级数据工具轮巡（接入配置/映射规则/数据浏览/批量入库）',
      steps: [
        // 切换语言时可能仍是展开态，但后续用户可见入口与页面效果都必须命中。
        { clickIf: '[data-action="dg.showAdvanced"]' },
        { expectVisible: '[data-action="dg.hideAdvanced"]' },
        { expectGone: '[data-action="dg.switchTab"][data-action-args=\'["mapping"]\']' },
        { click: '[data-action="dg.switchTab"][data-action-args=\'["onboarding"]\']' },
        { click: '#dgTabContent [data-action="src.switchSection"][data-action-args=\'["publish"]\']' },
        { expectVisible: '#dgTabContent #srcPubProfileSelect' },
        { click: '[data-action="dg.switchTab"][data-action-args=\'["browse"]\']' },
        { expectVisible: '.audit-tab.active[data-action="dg.switchTab"][data-action-args=\'["browse"]\']' },
        { click: '[data-action="dg.switchTab"][data-action-args=\'["import"]\']' },
        { expectVisible: '#dgTabContent [data-action="dg.pickFile"]' },
      ],
    },
    {
      // V6.0 H2：数据质量看板 + 训练准入自查（空库下应显示引导空态，不得 pageerror）
      desc: 'H2 数据质量 Tab 渲染 + 技术全文抽屉开/关',
      steps: [
        { click: '[data-action="dg.switchTab"][data-action-args=\'["quality"]\']' },
        { wait: 800 },
        { click: '[data-action="dg.qOpenDetail"]' },
        { wait: 400 },
        // 抽屉必须真能关掉（expectGone 能抓"按钮可点但处理器未生效"的 op）
        { click: '.gw-drawer-close' },
        { expectGone: '.gw-drawer-overlay' },
        { click: '[data-action="dg.switchTab"][data-action-args=\'["import"]\']' },
        { wait: 400 },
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
      // V6.8 S2-3（R18）：研究页签入口已移除，页签只剩 模型门 / 服务状态 / 训练历史，轮巡这三个
      desc: '模型治理页签切换（模型门 / 训练历史 / 服务状态）',
      steps: [
        { click: '[data-action="ml.switchTab"][data-action-args=\'["history"]\']' },
        { wait: 500 },
        { click: '[data-action="ml.switchTab"][data-action-args=\'["governance"]\']' },
        { wait: 500 },
        { click: '[data-action="ml.switchTab"][data-action-args=\'["status"]\']' },
        { wait: 300 },
      ],
    },
  ],

  'page-settings': [
    // 管理员门卫由 ui-smoke.js 自动处理；v1 仅渲染默认 Tab
    // 2026-07-19：原为 clickIf（元素恒在，追踪表已记录"等于零点击覆盖"），改硬 click。
    {
      desc: 'H6 训练沙箱 Tab 渲染（renderSandboxTab 异步状态读取）',
      steps: [
        { click: '[data-action="settings.switchTab"][data-action-args=\'["sandbox"]\']' },
        { wait: 600 },
        { click: '[data-action="settings.switchTab"][data-action-args=\'["general"]\']' },
        { wait: 300 },
      ],
    },
  ],

  // 2026-07-19 扩展 UI 冒烟覆盖：page-experience-center 在侧栏内但此前 0 个注册动作
  // （只被导航到，任何按钮都没被真实点过）。补 2 组：类型/状态筛选下拉 + 重置。
  // 空库首启时 allExp=[]，表格不渲染，但 filterBar（含两个筛选 <select> 和 resetFilter
  // 按钮）恒渲染（page-experience-center.js:49-67），故此处全用硬 click/select，非条件性 UI。
  //
  // 🔴 未注册 exp.showCreateModal/exp.closeDrawer/exp.stepNext 等创建抽屉交互——
  // 已用隔离复现脚本确认这是**真实产品 bug**，不是选择器/时序问题：
  // showDrawer()（app.js:269-285，legacy 抽屉，page-experience-center.js 的"创建专家经验"
  // 向导用它）内部给 drawer 容器挂了 `drawer.addEventListener('click', function(e){
  // e.stopPropagation(); })`（app.js:282，本意是防止点击抽屉内容时误触发 overlay 的
  // onclick=closeDrawer)。但 P1-4 事件委托的 gwAction 分发器也是挂在 document 的**冒泡阶段**
  // （ui-components.js:858，click 不在 _NON_BUBBLING 表里→ useCapture=false）。这意味着
  // 抽屉内任何 data-action 按钮（取消/下一步/上一步/创建经验）点击后，事件在冒泡到
  // document 之前就被 drawer 自己的监听器掐断——委托 handler 永远收不到事件，按钮点了
  // 没反应。已用 test/_tmp-verify-drawer-bug.js（复现后已删除）验证：点击
  // [data-action="exp.closeDrawer"] 后 #mainDrawer 仍在 DOM 里；改为直接
  // window.closeDrawer() 才会真正关闭，证明 closeDrawer 函数本身没问题，纯粹是
  // delegation 被 stopPropagation 拦截。已知同样用 showDrawer() 的还有
  // page-prompt-center.js，同一模式下大概率同样受影响。此 bug 已写入
  // docs/V3.0/待测试追踪表.md 交给人工处置，此处不顺手修业务代码，也不用 clickIf 掩盖。
  'page-experience-center': [
    {
      desc: '类型/状态筛选下拉联动 + 重置（exp.filterTypeChange / exp.filterEnabledChange / exp.resetFilter）',
      steps: [
        { select: ['[data-action="exp.filterTypeChange"]', 'raw_material'] },
        { wait: 300 },
        { select: ['[data-action="exp.filterEnabledChange"]', 'true'] },
        { wait: 300 },
        { click: '[data-action="exp.resetFilter"]' },
        { wait: 300 },
      ],
    },
    {
      // 🔴 这条是**抽屉事件委托的回归网**，不是普通的开关覆盖。
      // showDrawer() 建的抽屉曾因无差别 stopPropagation 截断 gwAction 的 document 委托，
      // 导致抽屉内每个按钮都点不动（「创建专家经验」向导全流程瘫痪）。当时冒烟全绿，
      // 因为 click 只验证"按钮可点"。**必须用 expectGone 验证点击真的产生了效果。**
      // page-prompt-center 的「新建版本 / 版本对比」抽屉走同一个 showDrawer()，
      // 机制一致，本条守住机制即同时守住那两处。
      desc: '创建经验抽屉：打开 → 取消按钮必须真的关掉抽屉（抽屉内事件委托回归网）',
      steps: [
        { click: '[data-action="exp.showCreateModal"]' },
        { wait: 600 },
        { click: '[data-action="exp.closeDrawer"]' },
        { wait: 400 },
        { expectGone: '#mainDrawer' },
      ],
    },
  ],
};
