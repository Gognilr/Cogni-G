// ============================================================
// app.js — 核心模块
// 包含：全局工具函数、状态变量、路由、认证、主题/字号助手
// 页面级代码已拆分至 pages/ 目录
// ============================================================

// V6.8 S5-3（R25）：「上下文预览」「配置修改记录」不再是独立页面——前者进证据抽屉 L3「技术全文」，
// 后者并入「保密与审计 → 审计日志」子页签；二者的 page id / 容器 / 标题条目一并撤掉。
const pageTitles = {
  'page-dashboard': '驾驶舱',
  // E4a：显示名去"中心"后缀（page id 不变，纯 i18n 显示层，与侧栏 data-i18n 保持一致）
  'page-task-center': '分析任务',
  'page-rules-center': '规则与约束',
  'page-experience-center': '工艺知识库',
  'page-case-review': '案例复盘',
  'page-decision-center': '决策分析',
  'page-feedback-center': '反馈与验证',
  'page-economics-center': '经济推演',
  'page-scaleup-center': '放大推演',
  'page-training-center': '沙盘培训',
  'page-audit-center': '保密与审计',
  'page-prompt-center': '提示词中心',
  'page-backup': '数据备份中心',
  'page-settings': '系统设置',
  'page-ml-monitor': '模型治理',
  'page-task-data-editor': '任务数据编辑',
  'page-license-center': '许可证管理',
  'page-process-graph': '工艺组态',
  'page-data-gateway': '数据接入',
  'page-insights': t('数据洞察'),
  'page-recycle-bin': '任务回收站',
  'page-attention-center': '分析发现汇聚',
  'page-design-gallery': '组件画廊'
};
// E2/T2-4：page-economics-center 的标题条目保持无条件注册——与 page-scaleup-center
// （许可证 data-feature 门控，同样是「可能不可达」的页面）同规格，不单独条件化。
// 真正的可达性把关在别处：nav-item 的 data-module（index.html）+ switchPage
// 里的经济模块专属 fail-closed 分支，标题字典只是纯展示层查找表，与角色/许可证
// 显隐一样的既有先例都不做条件化（SE4A-5 静态一致性门也据此假设）。

// 改造三：页面副标题 Map（描述当前页面的上下文状态/功能定位）
const pageSubtitles = {
  'page-dashboard':        '全局总览 · 任务流转 · AI 状态 · 风险待办',
  'page-task-center':      '草稿 · 待审查 · 调用中 · 已生成 · 分析失败',
  'page-decision-center':  '待决策建议 · 人工二次博弈审批',
  'page-feedback-center':  '执行反馈 · 任务闭环确认',
  'page-economics-center': '价格账套 · 能耗核算 · 毛利总览 · What-if 推演',
  'page-scaleup-center':   '小试 · 中试 · 生产 · 放大推演',
  'page-training-center':  '沙箱演练 · 参数推演 · 评分报告',
  'page-process-graph':    '拓扑图谱 · P&ID · 组态画布 · GraphRAG',
  'page-rules-center':     '约束规则 · 安全红线 · 规则引擎',
  'page-experience-center':'专家经验 · 案例复盘 · SOP · 本地知识库',
  'page-case-review':      '历史复盘 · 经验提炼 · CBR 检索',
  'page-prompt-center':    '提示词模板 · 版本管理 · Diff 对比',
  'page-audit-center':     '脱敏策略 · 字段分级 · 审计日志',
  'page-ml-monitor':       'XGBoost · SHAP · OOD · 特征谱系',
  'page-backup':           '加密备份 · 数据恢复 · 完整性校验',
  'page-settings':         '模型配置 · AI 路由策略 · 界面偏好 · 系统参数',
  'page-task-data-editor': '工况录入 · 原料 · 过程 · 产品指标',
  'page-license-center':   '许可证激活 · 机器码 · 功能权限',
  'page-data-gateway':     '历史数据导入 · 位号映射 · 稳态样本',
  'page-insights':         t('探索轨 SHAP · What-if 反推 · 相似批次 · 上岗阶梯'),
  'page-recycle-bin':      '软归档任务 · 随时恢复 · 彻底删除',
  'page-attention-center': '物理拦截 · 验证存疑 · 待决策 · 严重度排序',
  'page-design-gallery':   '公共组件全状态 · 设计基准（管理工具）',
};

const taskTypeLabels = {
  target_achievement: '目标达成',
  current_optimization: '当前优化',
  raw_material_reverse: '原料反推',
  process_reverse: '工艺反推',
  review_diagnosis: '复盘诊断',
  // V6.8 S4-2a：放大推演（只能从放大页发起，不在「新建任务」下拉里；这里登记是为了列表筛选与类型徽标不露英文码）
  scale_up_deduction: '放大推演',
};
// E2/T2-3：经济模块已下线（默认关）时标签映射条件化——枚举定义/CHECK 约束原样未动
// （§2.9 ①⑨），本段早于 window.moduleEnabled 定义之前执行，直接读 preload 暴露的原始标志。
if (!window.api || !window.api.moduleFlags || window.api.moduleFlags.economics !== false) {
  // V4.0 C2 · 价值优化任务类型（经济目标，与 TaskType 枚举 / VALID_ACTIVATION_TASK_TYPES 同口径）
  taskTypeLabels.profit_max = '利润最大化';
  taskTypeLabels.energy_min = '能耗最小化';
  taskTypeLabels.cost_min = '成本最低化';
}

const taskStatusLabels = {
  draft: '草稿',
  ready_for_review: '待分析',  // V6.8 单机单人：没有第二人审核，此状态即「数据已齐、待发送分析」
  calling_model: '调用中',
  awaiting_offline_result: '等待离线结果',
  analysis_failed: '分析失败',
  result_generated: '结果已生成',
  awaiting_expert_decision: '待专家决策',
  decision_finalized: '决策已定',
  awaiting_feedback: '待反馈',
  feedback_completed: '反馈完成',
  reviewing: '复盘中',
  review_completed: '复盘完成',
  archived: '已归档'
};

// ISA-101 语义映射（对应 styles.css .gw-tag.tag-* 变体）
const taskStatusTags = {
  draft:                    'tag-draft',
  ready_for_review:         'tag-warning',
  calling_model:            'tag-calling',
  awaiting_offline_result:  'tag-warning',
  analysis_failed:          'tag-danger',
  result_generated:         'tag-success',
  awaiting_expert_decision: 'tag-warning',
  decision_finalized:       'tag-success',
  awaiting_feedback:        'tag-warning',
  feedback_completed:       'tag-success',
  reviewing:                'tag-calling',
  review_completed:         'tag-success',
  archived:                 'tag-draft'
};

const ruleTypeLabels = {
  safety_boundary: '安全边界',
  parameter_limit: '参数限值',
  equipment_load: '设备负荷',
  energy_constraint: '能源约束',
  emission_constraint: '排放约束',
  raw_material_constraint: '原料约束',
  forbidden_adjustment: '禁止调整',
  // 通用元规则类型（global 作用域）
  deviation_control: '偏差控制',
  sustained_violation: '持续越限',
  mass_balance: '物料平衡',
  physical_sanity: '物理合理性',
  // Z1 ㊼：平台安全网三类此前漏登记，规则列表 / 类型筛选直接露出 energy_balance、rate_spike 英文码
  flammability_margin: '燃爆裕度',
  energy_balance: '能量平衡',
  rate_spike: '变化率突变'
};

// 作用域类型标签（含 global 通用作用域）
const scopeTypeLabels = {
  area: '区域', stage: '工段', unit: '设备', metric: '测点', global: '全局通用'
};
window.scopeTypeLabels = scopeTypeLabels;

// Z1 ㊽：从任务进入流程图查看这次任务的数据。工艺组态页是懒加载页，入口放全局；
// 图谱页渲染完成后消费 _pgPendingTaskOverlayId（按任务找快照 → 切到该工艺 → 叠加 → 出现任务数据条）。
window.openTaskOnGraph = function (taskId, opts) {
  var id = Number(taskId);
  if (!Number.isInteger(id) || id <= 0) return;
  window._pgPendingTaskOverlayId = id;
  if (opts && opts.returnToEditor) window._pgReturnToEditor = true;
  if (typeof switchPage === 'function') switchPage('page-process-graph');
};

const experienceTypeLabels = {
  // 后端枚举标准类型
  raw_material:          '原料经验',
  stage:                 '阶段经验',
  equipment:             '设备经验',
  tuning:                '调优经验',
  abnormal:              '异常经验',
  strategy:              '策略经验',
  // 扩展类型（种子数据/手动创建时使用）
  process_optimization:  '工艺优化',
  operating_experience:  '操作经验',
  fault_diagnosis:       '故障诊断',
  safety_warning:        '安全预警',
  quality_control:       '质量管控',
  energy_saving:         '节能降耗',
};

const caseTypeLabels = {
  success: '成功案例',
  failure: '失败案例',
  deviation: '偏差案例'
};

const strategyTypeLabels = {
  delete: '删除',
  mapping: '映射替换',
  range: '范围缩放',
  standardize: '标准化',
  no_change: '不处理',
  statistical_perturbation: '统计扰动',
  range_clipping: '范围裁剪',
  mask: '掩码',
  dimensionless: '无量纲化（推荐用于核心工艺参数）'
};

const fieldCategoryLabels = {
  process: '工艺参数',
  raw_material: '原料字段',
  intermediate: '中间产物',
  product: '产品字段',
  metric: '指标字段',
  result: '结果字段'
};

const scenarioTypeLabels = {
  quality_prediction: '质量预测',
  process_adjustment: '工艺调整',
  raw_material_analysis: '原料分析',
  general: '通用'
};

// P0-A3：操作周期类型标签（工艺组态/任务中心/任务编辑器共用，单一事实来源）
const cycleTypeLabels = {
  coking: '生焦周期',
  decoking: '除焦/检修周期',
  steam_strip: '蒸汽吹扫周期',
  cooldown: '降温周期',
  maintenance: '维护周期',
  campaign: '运行周期'
};
function cycleTypeLabel(ct) { return t(cycleTypeLabels[ct] || ct || ''); }

let currentPage = 'page-dashboard';
let taskListData = [];
let currentEditTaskId = null;
// 任务列表分页/过滤状态
let taskListFilter = { keyword: '', task_type: '', task_status: '', task_statuses: null, stageLabel: '', page: 1, pageSize: 20, total: 0 };
let processModelingState = {
  areaTemplates: [],
  stagesByArea: {},
  unitsByStage: {},
  metricsByUnit: {},
  stageResultsByStage: {},
  expandedAreas: {},
  expandedStages: {},
  expandedUnits: {},
  editType: null,
  editId: null,
  createType: null,
  createParentId: null,
  productMetricDefs: [],
  lagConfigs: [],
  rawMaterialCatalog: [],
  catalogMetricsByRaw: {},     // F10②：catalog_id → 字段定义数组
  expandedCatalogRaws: {},     // F10②：catalog_id → 是否展开字段列表
  globalTab: 'product',
  dragItem: null,
};
let promptCenterState = {
  templates: [],
  selectedTemplate: null,
  versions: [],
  diffVersions: []
};

var currentOperatorName = t('当前用户');
var currentNetworkMode = 'online';   // 'online' | 'offline'（向下兼容 page-task-center.js）
var currentRoutingPolicy = 'cloud_only'; // 'cloud_only' | 'local_only' | 'hybrid'
var currentDateFormat = 'iso';    // 'iso' | 'cn' | 'short'
var _confirmCallback = null;
var _promptCallback = null;
var _taskFilterTimer = null;
var _openTaskMenuId = null;
var auditCenterTab = 'rules';
var auditLogPage = 1;
var auditLogSubTab = 'external';  // 'external' | 'operation' | 'config'（V6.8 S5-3：配置修改记录并入审计日志）
var auditOpLogPage = 1;
var _desenFilterText = '';
var _desenFilterCategory = '';
var mlMonitorTab = 'status';      // 'governance' | 'status' | 'history'（V6.8 S2-3：研究页签入口已移除）
var _rulesFilter = null;
var _rulesFilterTimer = null;
var _expFilter = null;
var _expFilterTimer = null;

// ── 任务操作下拉菜单 ──
window.toggleTaskMenu = function(id, event) {
  if (event) event.stopPropagation();
  var dropdown = document.getElementById('tm-' + id);
  if (!dropdown) return;
  // 2026-06-09 问题#2：不再依赖可能跨页面残留的 _openTaskMenuId（旧逻辑会导致
  // 重新进入页面后首次点击因陈旧状态判断错误而点不开）。改为读取目标菜单的真实
  // display 状态，并先关闭页面上所有已展开的菜单，确保每次点击行为确定。
  var willOpen = dropdown.style.display === 'none' || dropdown.style.display === '';
  var all = document.querySelectorAll('.task-dropdown');
  for (var i = 0; i < all.length; i++) all[i].style.display = 'none';
  dropdown.style.display = willOpen ? 'block' : 'none';
  _openTaskMenuId = willOpen ? id : null;
};
window.closeTaskMenu = function() {
  if (_openTaskMenuId) {
    var d = document.getElementById('tm-' + _openTaskMenuId);
    if (d) d.style.display = 'none';
    _openTaskMenuId = null;
  }
};
document.addEventListener('click', function() { window.closeTaskMenu(); });

// ── 侧边 Drawer ──
function showDrawer(title, bodyHtml, footerHtml) {
  closeDrawer();
  var overlay = document.createElement('div');
  overlay.className = 'drawer-overlay';
  overlay.id = 'drawerOverlay';
  overlay.onclick = closeDrawer;
  var drawer = document.createElement('div');
  drawer.className = 'drawer';
  drawer.id = 'mainDrawer';
  drawer.innerHTML =
    '<div class="drawer-header"><span class="drawer-title">' + escapeHtml(title) + '</span><button class="drawer-close" ' + gwAction('app.closeDrawer') + '>✕</button></div>' +
    '<div class="drawer-body">' + bodyHtml + '</div>' +
    '<div class="drawer-footer">' + footerHtml + '</div>';
  // ⚠ 抽屉内的 [data-action] 点击必须放行到 document —— gwAction 委托分发器挂在
  // document 冒泡阶段（pages/ui-components.js `_ensureListener`），此处若无差别
  // stopPropagation，抽屉内每一个 data-action 按钮都会静默失效（P1-4 事件委托迁移后
  // 的真实回归：「创建专家经验」向导与提示词「新建版本/版本对比」抽屉全部点不动，
  // 静态门禁却全绿——内联为 0、action 也都注册了，但注册 ≠ 点得到）。
  // 遮罩 overlay 是抽屉的**兄弟节点**（各自 append 到 body），抽屉内点击本就不经过它，
  // 故此处 stopPropagation 对"点遮罩关闭"无保护作用；保留非 action 分支只为不改动
  // 其余既有行为。
  drawer.addEventListener('click', function(e) {
    if (e.target && e.target.closest && e.target.closest('[data-action]')) return;
    e.stopPropagation();
  });
  document.body.appendChild(overlay);
  document.body.appendChild(drawer);
}
function closeDrawer() {
  var o = document.getElementById('drawerOverlay');
  var d = document.getElementById('mainDrawer');
  if (o) o.remove();
  if (d) d.remove();
}

// =============================================================
// V3.5 §14.1 — 机械阻尼数字翻滚（easeOutExpo，600ms）
// 用法：animateNumber(el, 0, 95.6, 1, '%')
// =============================================================
function animateNumber(el, from, to, decimals, suffix) {
  decimals = decimals || 0;
  suffix = suffix || '';
  var startTime = null;
  var duration = 600;
  function step(ts) {
    if (!startTime) startTime = ts;
    var progress = Math.min((ts - startTime) / duration, 1);
    var eased = progress === 1 ? 1 : 1 - Math.pow(2, -10 * progress);
    var current = from + (to - from) * eased;
    el.textContent = current.toFixed(decimals) + suffix;
    if (progress < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

// =============================================================
// V3.5 §14.2 — Sparkline Tooltip 全局初始化
// 在 .gw-table td[data-history="v1,v2,v3"] 上自动挂载悬停
// =============================================================
(function initSparkline() {
  var tip = document.createElement('div');
  tip.className = 'gw-sparkline-tooltip';
  tip.innerHTML =
    '<div class="gw-sparkline-label" id="spkLabel"></div>' +
    '<svg class="gw-sparkline-svg" id="spkSvg" width="110" height="36" viewBox="0 0 110 36"></svg>' +
    '<div class="gw-sparkline-value" id="spkValue"></div>';
  document.body.appendChild(tip);

  document.addEventListener('mouseover', function(e) {
    var td = e.target.closest('.gw-table td[data-history]');
    if (!td) return;
    var raw = td.getAttribute('data-history');
    if (!raw) return;
    var vals = raw.split(',').map(Number).filter(function(v) { return !isNaN(v); });
    if (vals.length < 2) return;

    var mn = Math.min.apply(null, vals), mx = Math.max.apply(null, vals);
    var range = mx - mn || 1;
    var W = 110, H = 36, pad = 4;
    var pts = vals.map(function(v, i) {
      var x = pad + i * (W - 2 * pad) / (vals.length - 1);
      var y = H - pad - (v - mn) / range * (H - 2 * pad);
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');

    document.getElementById('spkSvg').innerHTML =
      '<polyline points="' + pts + '" fill="none" stroke="var(--color-legacy-10b981)" stroke-width="1.5" stroke-linejoin="round"/>' +
      '<circle cx="' + pts.split(' ').pop().split(',')[0] + '" cy="' +
        pts.split(' ').pop().split(',')[1] + '" r="3" fill="var(--color-legacy-f59e0b)"/>';
    document.getElementById('spkLabel').textContent = 'T-' + (vals.length - 1) + ' → T0';
    document.getElementById('spkValue').textContent = t('当前: ') + vals[vals.length - 1];

    var rect = td.getBoundingClientRect();
    tip.style.left = (rect.left + rect.width / 2 - 65) + 'px';
    tip.style.top  = (rect.top - 84) + 'px';
    tip.classList.add('visible');
  });

  document.addEventListener('mouseout', function(e) {
    var td = e.target.closest('.gw-table td[data-history]');
    if (!td) return;
    tip.classList.remove('visible');
  });
})();

function showToast(message, type, duration) {
  type = type || 'info';
  // i18n 阶段三：自动翻译 IPC 返回的中文错误消息（t() 查不到时原样返回中文，零回归）
  if (message && typeof message === 'string') message = t(message) || message;
  // 全局只保留一个 Toast 宿主；普通覆盖层之上由统一顶层 z-index 保证可见。
  var container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    document.body.appendChild(container);
  }
  // B9 无障碍：toast 区为 live region，屏幕阅读器自动播报（错误用 assertive 抢读，其余 polite）
  container.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
  container.setAttribute('role', type === 'error' ? 'alert' : 'status');

  // 原生 <dialog> 使用 Top Layer，比任何 z-index 都高，toast 会被遮住。
  // 检测当前是否有打开的 dialog，有则把 toast-container 移入 dialog 保证可见。
  var openDialog = document.querySelector('dialog[open]');
  if (openDialog && container.parentNode !== openDialog) {
    openDialog.appendChild(container);
  } else if (!openDialog && container.parentNode !== document.body) {
    document.body.appendChild(container);
  }
  // 最多同时显示 3 条，超出则移除最早一条
  var existing = container.querySelectorAll('.gw-toast');
  if (existing.length >= 3) existing[0].remove();

  var dot = document.createElement('span');
  dot.className = 'gw-toast-dot';

  var text = document.createElement('span');
  text.style.flex = '1';
  text.textContent = message;

  var close = document.createElement('button');
  close.type = 'button';
  close.className = 'gw-toast-close';
  close.setAttribute('aria-label', t('关闭'));
  close.textContent = '×';

  var toast = document.createElement('div');
  toast.className = 'gw-toast ' + type;
  toast.appendChild(dot);
  toast.appendChild(text);
  toast.appendChild(close);
  container.appendChild(toast);

  // 3 秒后淡出销毁；悬停时暂停计时
  var dismissed = false;
  var requestedDuration = parseInt(duration, 10);
  var remaining = Number.isFinite(requestedDuration) && requestedDuration >= 800 ? requestedDuration : 3000;
  var startTime;

  function startTimer(ms) {
    startTime = Date.now();
    return setTimeout(function() {
      if (dismissed) return;
      dismissed = true;
      toast.style.opacity = '0';
      setTimeout(function() { if (toast.parentNode) toast.remove(); }, 320);
    }, ms);
  }

  var timer = startTimer(remaining);

  close.addEventListener('click', function() {
    clearTimeout(timer);
    if (dismissed) return;
    dismissed = true;
    toast.style.opacity = '0';
    setTimeout(function() { if (toast.parentNode) toast.remove(); }, 320);
  });

  toast.addEventListener('mouseenter', function() {
    clearTimeout(timer);
    remaining -= (Date.now() - startTime);
  });
  toast.addEventListener('mouseleave', function() {
    if (!dismissed) timer = startTimer(Math.max(remaining, 800));
  });
}

var _modalEscHandler = null;

// ── 焦点陷阱（Focus Trap）系统 ─────────────────────────────────────────────
// 弹窗/认证遮罩打开时，将键盘焦点锁定在容器内部，防止误触底层元素。

var _focusTrapEl = null;
var _focusTrapLastEl = null;

var FOCUSABLE_SELECTORS = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

function trapFocus(containerEl) {
  if (!containerEl) return;
  _focusTrapLastEl = document.activeElement;
  _focusTrapEl = containerEl;
  var app = document.getElementById('app');
  if (app) app.setAttribute('inert', '');
  var focusables = containerEl.querySelectorAll(FOCUSABLE_SELECTORS);
  if (focusables.length > 0) setTimeout(function(){ focusables[0].focus(); }, 50);
  containerEl.addEventListener('keydown', _focusTrapKeyHandler);
}

function releaseFocusTrap() {
  if (!_focusTrapEl) return;
  _focusTrapEl.removeEventListener('keydown', _focusTrapKeyHandler);
  _focusTrapEl = null;
  var app = document.getElementById('app');
  if (app) app.removeAttribute('inert');
  if (_focusTrapLastEl && typeof _focusTrapLastEl.focus === 'function') {
    try { _focusTrapLastEl.focus(); } catch(e) { /* 忽略非关键回退异常 */ }
  }
  _focusTrapLastEl = null;
}

function _focusTrapKeyHandler(e) {
  var focusables = Array.prototype.slice.call(
    _focusTrapEl.querySelectorAll(FOCUSABLE_SELECTORS)
  ).filter(function(el) { return !el.closest('[hidden]'); });
  if (!focusables.length) return;
  var first = focusables[0];
  var last  = focusables[focusables.length - 1];
  if (e.key === 'Tab') {
    if (e.shiftKey) {
      if (document.activeElement === first) { e.preventDefault(); last.focus(); }
    } else {
      if (document.activeElement === last)  { e.preventDefault(); first.focus(); }
    }
  }
}

// ── 原生 <dialog> showModal（视觉保持不变，底层升级为 Top Layer）─────────────

/**
 * V6.7 J38：把还挂在 DOM 上的旧弹层**同步**摘掉。
 *
 * closeModal() 的销毁是等 closing 动画的 animationend 才做的，于是：
 *  · 「先弹加载中、再弹正文」这种两连 showModal（本仓库到处都是）会在动画播完前
 *    造出**两个 id=globalModal**；
 *  · 系统开了「减少动效」时动画根本不播，animationend 永不触发 ⇒ 旧弹层**永远留着**。
 * 后果不是看不见的脏 DOM：getElementById('globalModal') 取到的是**旧那个**，
 * 于是 closeModal() 关的也是旧那个——用户看到的表现是「点关闭没反应」，
 * 取证脚本看到的是「按钮被 <select> 挡住点不动」（J38 装机复验实测，两者同因）。
 */
function _destroyModalNow(dialog) {
  if (!dialog) return;
  try { dialog.close(); } catch (e) { void e; }
  if (dialog.parentNode) dialog.parentNode.removeChild(dialog);
  var tc = document.getElementById('toast-container');
  if (tc && tc.parentNode !== document.body) document.body.appendChild(tc);
}

/**
 * options.dismissible === false：只能通过弹窗里的显式按钮关闭——点遮罩、按 Esc 不关，也不显示右上角 ×。
 * V6.8 Z1 ⑲：完整外发预览沿用通用弹窗时，点一下遮罩就关闭，而关闭被当作「操作员拒绝」，
 * 整次分析被静默取消（装机实测：负责人核对完正准备确认时，预览已被取消）。
 */
function showModal(title, bodyHtml, footerHtml, wide, options) {
  _capModalVersion++;
  var dismissible = !(options && options.dismissible === false);
  closeModal();
  // 关闭动画是异步的：不等它，旧弹层直接摘掉——否则同一个 id 会同时存在两个。
  Array.prototype.slice.call(document.querySelectorAll('#globalModal')).forEach(_destroyModalNow);

  var dialog = document.createElement('dialog');
  dialog.className = 'gw-dialog';
  dialog.id = 'globalModal';
  // 回调属于这一实例；不要让迟到的 close 结算替换后的新弹窗。
  var onClose = options && options.onClose;
  dialog._settleClose = function() {
    var fn = onClose;
    onClose = null;
    if (typeof fn === 'function') fn();
  };
  dialog.addEventListener('close', dialog._settleClose, { once: true });
  dialog.innerHTML =
    '<div class="modal' + (wide ? ' modal-lg' : '') + '">' +
      '<div class="modal-header">' +
        '<h3>' + title + '</h3>' +
        (dismissible ? '<button class="modal-close" ' + gwAction('app.closeModal') + ' aria-label="' + t('关闭') + '">&times;</button>' : '') +
      '</div>' +
      '<div class="modal-body">' + bodyHtml + '</div>' +
      (footerHtml ? '<div class="modal-footer">' + footerHtml + '</div>' : '') +
    '</div>';

  document.body.appendChild(dialog);
  dialog.showModal();
  trapFocus(dialog);

  // 原生 cancel 事件（Esc 键）→ 走动画关闭（不可随手关闭的弹窗只拦截、不关闭）
  dialog.addEventListener('cancel', function(e) {
    e.preventDefault();
    if (dismissible) closeModal();
  });
  // 点击 backdrop 关闭
  dialog.addEventListener('click', function(e) {
    if (dismissible && e.target === dialog) closeModal();
  });

  if (_modalEscHandler) document.removeEventListener('keydown', _modalEscHandler);
  _modalEscHandler = function(e) {
    if (e.key === 'Escape') { e.preventDefault(); if (dismissible) closeModal(); }
  };
  document.addEventListener('keydown', _modalEscHandler);
}

function closeModal() {
  // Esc、遮罩、关闭按钮和替换窗口都要结清旧验证，不等待动画或 IPC。
  if (_capPrompt) _capPrompt.cancel();
  releaseFocusTrap();
  if (_modalEscHandler) {
    document.removeEventListener('keydown', _modalEscHandler);
    _modalEscHandler = null;
  }
  // 正常只会有一个；重复出现过（见 _destroyModalNow 的注释），所以按集合处理。
  var dialogs = Array.prototype.slice.call(document.querySelectorAll('#globalModal'));
  if (!dialogs.length) return;
  dialogs.forEach(function(dialog) {
    if (dialog._settleClose) dialog._settleClose();
    if (dialog.classList.contains('closing')) return;
    // 播放关闭动画后再销毁，同时把 toast-container 移回 body（脱离 Top Layer 已不再需要）
    dialog.classList.add('closing');
    var done = false;
    var finish = function() { if (done) return; done = true; _destroyModalNow(dialog); };
    dialog.addEventListener('animationend', function handler() {
      dialog.removeEventListener('animationend', handler);
      finish();
    }, { once: true });
    // 「减少动效」下 animationend 不会触发，没有这条兜底旧弹层就永远留在 DOM 里。
    setTimeout(finish, 400);
  });
}

function showConfirmModal(message, onConfirm, isDanger) {
  _confirmCallback = onConfirm;
  var footerHtml =
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn ' + (isDanger ? 'btn-danger' : 'btn-primary') + '" ' + gwAction('app.executeConfirm') + '>' + t('确认') + '</button>';
  // 先 escapeHtml 防注入，再把换行符转成 <br>，保留多行确认文案（如「\n\n注意：…」）的可读性
  var safeBody = escapeHtml(message).replace(/\r?\n/g, '<br>');
  showModal(t('确认操作'), '<p style="margin:0;line-height:1.6">' + safeBody + '</p>', footerHtml);
}

window._executeConfirm = function() {
  var cb = _confirmCallback;
  _confirmCallback = null;
  closeModal();
  if (cb) cb();
};

function showPromptModal(message, placeholder, onConfirm, defaultValue) {
  var body = '<p style="margin-bottom:12px">' + escapeHtml(message) + '</p>' +
    '<input class="form-input" id="promptModalInput" placeholder="' + escapeHtml(placeholder || '') + '"' +
    (defaultValue != null && defaultValue !== '' ? ' value="' + escapeHtml(defaultValue) + '"' : '') + '>';
  var footer =
    '<button class="btn btn-outline" ' + gwAction('app.cancelPrompt') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('app.executePrompt') + '>' + t('确认') + '</button>';
  showModal(t('输入'), body, footer, false, { onClose: function() { _promptCallback = null; } });
  _promptCallback = onConfirm;
  var input = document.getElementById('promptModalInput');
  setTimeout(function() {
    var el = document.getElementById('promptModalInput');
    if (el && el === input && _promptCallback) {
      el.focus();
      // 预填值时把光标移到末尾，便于直接续编辑（等价原生 prompt 的体验）
      try { var _len = el.value.length; el.setSelectionRange(_len, _len); } catch (_e) { /* ignore */ }
      el.addEventListener('keydown', function(e) { if (e.key === 'Enter' && !e.isComposing) window._executePrompt(); });
    }
  }, 50);
}

window._cancelPrompt = function() {
  _promptCallback = null;
  closeModal();
};

window._executePrompt = function() {
  var cb = _promptCallback;
  _promptCallback = null;
  var el = document.getElementById('promptModalInput');
  var val = el ? el.value : '';
  closeModal();
  if (cb) cb(val);
};

function formatUtcDate(dateStr) {
  if (!dateStr) return '-';
  var raw = String(dateStr).trim();
  // SQLite datetime('now') 也是 UTC，但没有 Z；只在已知 UTC 元数据出口补齐。
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)) raw = raw.replace(' ', 'T') + 'Z';
  return formatDate(raw);
}

function formatDate(dateStr) {
  if (!dateStr) return '-';
  var d = new Date(dateStr);
  if (isNaN(d.getTime())) return '-';
  var hh = String(d.getHours()).padStart(2, '0');
  var mm = String(d.getMinutes()).padStart(2, '0');
  var month = String(d.getMonth() + 1).padStart(2, '0');
  var day = String(d.getDate()).padStart(2, '0');
  var time = hh + ':' + mm;
  if (currentDateFormat === 'cn') return month + t('月') + day + t('日 ') + time;
  if (currentDateFormat === 'short') return month + '-' + day + ' ' + time;
  if (currentDateFormat === 'YYYY/MM/DD') return d.getFullYear() + '/' + month + '/' + day + ' ' + time;
  if (currentDateFormat === 'DD/MM/YYYY') return day + '/' + month + '/' + d.getFullYear() + ' ' + time;
  return d.getFullYear() + '-' + month + '-' + day + ' ' + time;
}

// P0-A3：ISO 时间戳差值（小时/天），输入缺失/非法/为负时返回 null（降级哲学：不臆造）
function isoHoursDiff(fromIso, toIso) {
  if (!fromIso) return null;
  var from = new Date(fromIso);
  var to = toIso ? new Date(toIso) : new Date();
  if (isNaN(from.getTime()) || isNaN(to.getTime())) return null;
  var diffMs = to.getTime() - from.getTime();
  if (diffMs < 0) return null;
  return Math.round((diffMs / 3600000) * 100) / 100;
}
function isoDaysDiff(fromIso, toIso) {
  var hours = isoHoursDiff(fromIso, toIso);
  if (hours === null) return null;
  return Math.round((hours / 24) * 100) / 100;
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  // 安全修复：补充单引号转义，防止 onclick="...escapeHtml(val)..." 上下文中的单引号注入
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}
window.escapeHtml = escapeHtml; // 供 `var t=`/forEach 遮蔽作用域及各 page-*.js 显式引用

// ── V6.7 A2：Canvas / SVG 取色的唯一入口 ────────────────────────────────────
// 背景（2026-09-12 Playwright 真机取证，docs/V6.7/取证/A1-令牌真机取证.json）：
//   ① 各处自己写 `getComputedStyle(document.documentElement).getPropertyValue('--x')`，
//      而**主题变量挂在 body 的 .light-theme 上**——读 documentElement 永远只拿到 :root
//      的暗色值。浅色主题下实测 --text-primary：html 给 #DDE3EC、body 给 #1D1B16。
//   ② 变量名写错或从未定义时返回空串，调用方普遍回退成字符串 'var(--xxx)'，
//      而 Canvas 2D **不解析 var()**：`ctx.strokeStyle = 'var(--x)'` 被静默丢弃，
//      保持 canvas.width 重设后的默认 #000000 —— 这就是三张图恒黑的全部原因，
//      且全程不抛异常、控制台一行都没有。
// 因此本函数：读 body（主题所在元素）→ 拿不到值就**响亮失败**，绝不静默回退。
//   themeColor('--accent')            取不到 → 抛
//   themeColor('--accent', 实色字面量) 取不到 → 用显式兜底并 console.warn（仍留痕）
function themeColor(token, fallback) {
  var name = String(token || '');
  if (name.slice(0, 2) !== '--') throw new Error('themeColor 只接受 CSS 自定义属性名（须以 -- 开头）：' + name);
  var value = '';
  try { value = getComputedStyle(document.body).getPropertyValue(name).trim(); } catch (e) { value = ''; }
  if (value) return value;
  if (typeof fallback === 'string' && fallback && fallback.indexOf('var(') === -1) {
    // Canvas 不解析 var()，所以兜底必须是实色；传 var() 形态等于没兜底，这里直接拦。
    console.warn('[themeColor] 令牌 ' + name + ' 未定义，已用显式兜底 ' + fallback);
    return fallback;
  }
  throw new Error('themeColor：CSS 令牌 ' + name + ' 在当前主题下没有值（未定义或拼写错误）。'
    + 'Canvas/SVG 不解析 var()，必须给实色或先在 styles.css 的两套主题里补上该令牌。');
}
window.themeColor = themeColor;

// ── V6.7 F1：IpcResult 解包的唯一入口 ────────────────────────────────────────
// 主进程失败时返回 `{ok:false, errorCode, messageCode, errorMsg, timestamp}`。
// 渲染层长期写成 `res && (res.data || res)` 或 `? res.data : (res || {})`——
// 失败时 `res.data` 是 undefined，于是**整个错误对象被当成业务数据**继续用：
// 既不抛错也不提示，功能悄悄退成空态/默认值。全仓库 2026-09-12 普查到 24 处，
// 其中 17 处一次 `ok` 都没判过；「主题记不住」只是其中最显眼的一个症状。
//   gwUnwrap(res)             失败 → undefined
//   gwUnwrap(res, [])         失败 → []
//   gwUnwrap(res, {}) 等      失败 → 给定降级值
// 需要区分"失败"与"成功但为空"的调用方，仍应自己判 `res.ok`；本函数只负责
// **保证错误对象绝不会流进业务数据**。
// V6.7 J80：**全仓库只能有这一份 gwUnwrap**。
//
// 此前有两份：本文件这份带 fallback 参数、注释自称"唯一入口"；
// `ui-components.js` 另有一份不收 fallback、失败回 null。而 index.html 里
// ui-components 在 app.js **之后**加载 ⇒ 后者覆盖前者，本文件这份**从未生效**。
// 真渲染进程实测过：`window.gwUnwrap.length === 1`，`gwUnwrap({ok:false}, [])` 返回 null 而不是 []。
//
// 实际炸的范围比"26 处传了第二参数"小：多数调用点写成 `gwUnwrap(x, {}) || {}` 自己兜了底，
// 真正会抛 TypeError 的是**传 `[]` 却没有 `|| []`** 的那几处（失败拿到 null，紧跟 .length/.map）。
//
// ⚠ 统一时不能简单删掉一份：两种调用风格的契约不同，硬并会制造新的静默空态。
//   · 带 fallback：失败 → 返回调用方给的 fallback（本文件原契约）
//   · 不带 fallback：ok 但无 data → `true`；失败 → `null`（ui-components 原契约，3 处在用）
// 下面这份**同时兑现两者**，靠 `arguments.length` 区分，而不是靠猜。
function gwUnwrap(result, fallback) {
  var hasFallback = arguments.length > 1;
  if (result && typeof result === 'object' && 'ok' in result) {
    if (result.ok) {
      if (result.data !== undefined && result.data !== null) return result.data;
      return hasFallback ? fallback : true;      // 无 data 的成功：老调用方靠这个 true 判成败
    }
    return hasFallback ? fallback : null;        // 明确失败
  }
  if (result === undefined || result === null) return hasFallback ? fallback : result;
  return result;                                  // 旧式裸返回 handler
}
window.gwUnwrap = gwUnwrap;

// ── V6.7 E1：演示数据角标 ────────────────────────────────────────────────────
// 背景：区分"演示语料"与"真实数据"的机制**早就建好了**——45 张表带 `data_origin`
// 血缘列，活动库里 99.7% 的行已正确标成 `SYNTHETIC_DEMO`。但 2026-09-12 普查时
// `grep data_origin src/renderer/` 的结果是 **0 行**：**界面从来没读过它**，
// 于是使用者无从判断眼前这条是演示数据还是现场数据，只能靠正文里漏出来的
// `SYNTHETIC_DEMO` 字样去猜——那恰恰是"非人语"投诉的一部分。
// 本函数是渲染层读这一列的唯一入口；哪张表没有这一列就自然不出角标，不猜、不伪造。
function isDemoOrigin(row) {
  var origin = row && (row.data_origin || row.dataOrigin);
  return !!origin && /SYNTHETIC/i.test(String(origin));
}
window.isDemoOrigin = isDemoOrigin;

/** 演示数据角标 HTML；非演示行返回空串（不占位、不改变既有排版）。 */
function gwDemoBadge(row) {
  if (!isDemoOrigin(row)) return '';
  var label = window.HumanLabels
    ? window.HumanLabels.enumLabel('dataOrigin', row.data_origin || row.dataOrigin)
    : t('演示数据');
  return '<span class="gw-tag tag-demo" title="' + escapeHtml(t('这条记录来自随包演示语料（data_origin=SYNTHETIC_DEMO），不是现场真实数据')) + '">'
    + escapeHtml(label) + '</span>';
}
window.gwDemoBadge = gwDemoBadge;

// 规则/决策页共用的动作方向人语标签。方向是跨页面的领域枚举，不能由某个
// 页面各自维护一份映射；未知值保留原文，调用方负责按所在 HTML 上下文转义。
function actionDirectionLabel(direction) {
  var _dirMap = { increase: t('升高'), decrease: t('降低'), hold: t('维持'), maintain: t('维持') };
  var raw = String(direction || '').toLowerCase();
  return _dirMap[raw] || String(direction || '-');
}
window.actionDirectionLabel = actionDirectionLabel;

// ── W1-3 XSS 系统化：safeHtml 标签模板（插值默认自动 escapeHtml）──────────────────
// 用法：el.innerHTML = safeHtml`<div class="x">${userValue}</div>`;
//   · 所有 ${...} 插值默认经 escapeHtml，杜绝"漏一处 escapeHtml 即注入"的纪律风险；
//   · 已知安全的 HTML 片段（图标 SVG、已转义的子模板）用 safeHtml.trust(html) 显式放行；
//   · 嵌套组合天然安全：safeHtml`...${ safeHtml`<b>${x}</b>` }...` 内层不会被二次转义；
//   · 数组插值逐项处理（rows.map(r => safeHtml`<tr>...`) 直接插值即可）。
// 返回"可信字符串包装对象"（带 toString），赋给 innerHTML/insertAdjacentHTML 会自动取值；
// 与 window.icon()/t() 一致，全局函数声明即跨 page-*.js 可见，另挂 window.safeHtml 供遮蔽作用域。
function safeHtml(strings, ...values) {
  var out = strings[0];
  for (var i = 0; i < values.length; i++) {
    out += _safeHtmlPart(values[i]) + strings[i + 1];
  }
  return { __safeHtml: true, value: out, toString: function () { return out; } };
}
function _safeHtmlPart(v) {
  if (v === null || v === undefined) return '';
  if (v && v.__safeHtml === true) return v.value;            // 嵌套 safeHtml / trust：原样
  if (Array.isArray(v)) return v.map(_safeHtmlPart).join(''); // 数组：逐项（各自转义/放行）
  return escapeHtml(v);
}
// 显式放行已知安全的原始 HTML（图标、已自行转义的片段）。滥用即引回注入风险，仅用于确证安全处。
safeHtml.trust = function (html) {
  return { __safeHtml: true, value: String(html === null || html === undefined ? '' : html) };
};
window.safeHtml = safeHtml;

// ── 全局字段代号 → 中文名 翻译（字段字典缓存，全应用共享）────────────────────────
// ML 服务 / 历史库 / 子图导入等多处响应均以 field_code（如 c101_top_temp）为键，
// 直接展示用户无法阅读。此处缓存一次字段字典，提供「代号 → 中文名（单位）」翻译，
// 原始代号放 title 悬浮（既可读又保留代号便于对照 Excel/字典）。
// 派生特征（__rate/__cyc_* 等）先剥后缀译基名再补中文后缀。
var _fieldMetaCache = null; // { field_code: { name, unit, safe_min, safe_max } }
// 后缀按"长在前"匹配，避免短缀误截
var _FIELD_DERIV_SUFFIX = [
  ['__cyc_rise_rate', t('·周期升速')], ['__cyc_integral', t('·周期累积')],
  ['__cyc_max', t('·周期峰值')], ['__cyc_min', t('·周期谷值')], ['__cyc_mean', t('·周期均值')],
  ['__rate', t('·变化率')], ['__accel', t('·加速度')], ['__dev', t('·设定偏差')], ['__std', t('·波动')]
];
// 问题 18b：ML 训练特征/标签列名 → 中文（含单位）。这些是模型 feature_cols/label_cols 的命名空间
// （来源：ml/server.py CN_LABEL_NAMES / test-data 种子），与 field_dictionary.field_code 不同源、
// 多不在字典里；作 resolveField 的【最后兜底】，使 SHAP / 预测目标显示中文而非英文代号。
// 字典命中优先（不会被本表覆盖），故 density_20 等仍按字典的装置专名显示。
var _ML_DEFAULT_FIELD_CN = {
  density_20: { name: '20℃密度', unit: 'g/cm³' }, sulfur_content: { name: '硫含量', unit: '%' },
  nitrogen_content: { name: '氮含量', unit: '%' }, acid_value: { name: '酸值', unit: 'mgKOH/g' },
  flash_point: { name: '闪点', unit: '℃' }, viscosity_50: { name: '50℃黏度', unit: 'mm²/s' },
  distillation_ibp: { name: '初馏点', unit: '℃' }, distillation_50pct: { name: '50%馏出温度', unit: '℃' },
  distillation_ep: { name: '终馏点', unit: '℃' }, metal_ni: { name: '镍含量', unit: 'mg/kg' },
  metal_v: { name: '钒含量', unit: 'mg/kg' }, carbon_residue: { name: '残炭值', unit: '%' },
  wax_content: { name: '蜡含量', unit: '%' }, true_density: { name: '真密度', unit: 'g/cm³' },
  sulfur_content_product: { name: '产品硫含量', unit: '%' }, CTE_value: { name: 'CTE值', unit: '×10⁻⁶/℃' },
  microstrength: { name: '微强度', unit: '%' }, ash_content: { name: '灰分', unit: '%' },
  volatile_matter: { name: '挥发分', unit: '%' },
  // 训练数据简写变体（与上等价，兼容历史 / 自定义训练集列名）
  nitrogen: { name: '氮含量', unit: '%' }, sulfur_c: { name: '硫含量', unit: '%' }, acid_val: { name: '酸值', unit: 'mgKOH/g' },
  // V6.7 D2：上面整批是**字段重命名之前的旧大写码**（与 ml/engines/training.py 的
  // CN_LABEL_NAMES 同源、同样作废），与真实 field_code 一个都对不上，所以这层"兜底"
  // 长期是空转的。补上当前真实 code；权威来源仍是 field_dictionary（resolveField 先查它）。
  prod_needle_coke_cte: { name: '煅烧针状焦热膨胀系数', unit: '10⁻⁶/℃' },
  prod_needle_coke_sulfur: { name: '煅烧针状焦硫含量', unit: '%' },
  prod_needle_coke_true_density: { name: '煅烧针状焦真密度', unit: 'g/cm³' },
  prod_needle_coke_crystallite_size: { name: '煅烧针状焦晶粒尺寸Lc', unit: 'nm' },
  h101_outlet_temp: { name: '加热炉出口温度', unit: '℃' },
  dc101_top_pressure: { name: '直流塔顶压力', unit: 'MPa' },
  c101_top_temp: { name: 'C101 顶部温度', unit: '℃' },
  calcination_temp: { name: '煅烧温度', unit: '℃' }
};
async function ensureFieldMeta(force) {
  if (_fieldMetaCache && !force) return _fieldMetaCache;
  var revision = _fieldCacheRevision;
  var map = {};
  try {
    var r = await window.api.dict.listFields();
    var fields = Array.isArray(r) ? r : (r && r.ok !== false ? r.data : null);
    if (!Array.isArray(fields)) return map;
    fields.forEach(function(f) {
      if (f && f.field_code) map[f.field_code] = {
        name: f.field_name || f.field_code, unit: f.unit || '',
        // S-5b：缓存安全区间，供 fieldSafeRange() 在字段名后展示上下限（原料/产品/工艺通用）
        safe_min: (typeof f.safe_range_min === 'number') ? f.safe_range_min : null,
        safe_max: (typeof f.safe_range_max === 'number') ? f.safe_range_max : null,
      };
    });
  } catch (e) { return {}; } // 临时失败不缓存空结果，下次可重试
  if (revision !== _fieldCacheRevision) return ensureFieldMeta();
  _fieldMetaCache = map;
  return _fieldMetaCache;
}

// 字典写入完成后统一作废；异步读取不得把上一次的字段、精度或安全区间写回。
var _fieldCacheRevision = 0;
var _fieldCacheBus = null;
function _clearFieldViews() {
  _fieldCacheRevision++;
  _fieldMetaCache = null;
  window._rjFieldDictCache = null;
  if (typeof window.gwFieldLabelClear === 'function') window.gwFieldLabelClear();
  // 精度订阅者可同步重读，因此最后通知。
  if (typeof window.invalidateQuantityDict === 'function') window.invalidateQuantityDict();
}
function invalidateAllFieldCaches() {
  _clearFieldViews();
  try { if (_fieldCacheBus) _fieldCacheBus.postMessage('invalidate'); }
  catch (_) { /* 页面关闭期间的通知失败不能把已落库的更改报为失败。 */ }
}
function invalidateFieldMeta() { invalidateAllFieldCaches(); }
// 同一应用分区的其他页面只接收失效信号，不传字段内容、不转播回源。
if (typeof window.BroadcastChannel === 'function') {
  try {
    _fieldCacheBus = new window.BroadcastChannel('cognig:field-dictionary');
    _fieldCacheBus.onmessage = function (event) {
      if (event.data === 'invalidate') _clearFieldViews();
    };
  } catch (_) { /* 不支持同源消息时保留页内失效。 */ }
}
// 解析单个代号 → { name, unit, code }；命中字典用中文名，派生特征剥后缀译基名+补中文后缀，未命中回退代号
function resolveField(code) {
  var raw = String(code == null ? '' : code);
  var map = _fieldMetaCache || {};
  if (map[raw]) return { name: map[raw].name, unit: map[raw].unit, code: raw };
  for (var i = 0; i < _FIELD_DERIV_SUFFIX.length; i++) {
    var s = _FIELD_DERIV_SUFFIX[i][0];
    if (raw.length > s.length && raw.slice(-s.length) === s) {
      var base = raw.slice(0, -s.length);
      if (map[base]) return { name: map[base].name + _FIELD_DERIV_SUFFIX[i][1], unit: map[base].unit, code: raw };
      break;
    }
  }
  // 问题 18b：字典 + 派生后缀都未命中 → 退到 ML 默认特征/标签名表（SHAP feature code 等）
  if (_ML_DEFAULT_FIELD_CN[raw]) return { name: _ML_DEFAULT_FIELD_CN[raw].name, unit: _ML_DEFAULT_FIELD_CN[raw].unit, code: raw };
  return { name: raw, unit: '', code: raw };
}
// S-5b：返回字段安全区间 { min, max }（取自字段字典缓存；未命中/缓存未就绪 → null）。
// 调用前页面通常已 ensureFieldMeta()；供任务数据编辑器在字段名后展示上下限等用途。
function fieldSafeRange(code) {
  var m = (_fieldMetaCache || {})[String(code == null ? '' : code)];
  return { min: (m && m.safe_min != null) ? m.safe_min : null, max: (m && m.safe_max != null) ? m.safe_max : null };
}
// 返回「中文名（单位）」HTML，原始代号放 title 悬浮。opts.unit=false 则不带单位。
function fieldLabel(code, opts) {
  opts = opts || {};
  var f = resolveField(code);
  var txt = escapeHtml(f.name) + (opts.unit !== false && f.unit ? '（' + escapeHtml(f.unit) + '）' : '');
  return '<span title="' + escapeHtml(f.code) + '">' + txt + '</span>';
}
// 纯文本版（用于 SVG <text> / CSV / 不能放 HTML 标签处）
function fieldText(code, opts) {
  opts = opts || {};
  var f = resolveField(code);
  return f.name + (opts.unit !== false && f.unit ? '（' + f.unit + '）' : '');
}

// ── DR-9 HTML5 <template> 原生组件工厂 ─────────────────────────────────────
// 规范来源：架构规范书 §3.4 "原生组件化工程实现（Native Template Factory）"
// 强制使用 textContent 赋值，杜绝 innerHTML 拼接带来的 XSS 风险和全量重绘。
// 用法：
//   const row = createFromTemplate('tpl-metric-row', (el) => {
//     el.querySelector('.metric-name').textContent  = name;
//     el.querySelector('.metric-value').textContent = value;
//     el.querySelector('.metric-unit').textContent  = unit;
//   });
//   tableBody.appendChild(row);
/**
 * 克隆指定 template 元素并通过 fillFn 填充内容，返回 DocumentFragment。
 * @param {string}   tplId  - <template id="..."> 的 id（不含 '#'）
 * @param {Function} fillFn - 接收克隆后的 DocumentFragment，负责填充 textContent
 * @returns {DocumentFragment}
 */
function createFromTemplate(tplId, fillFn) {
  var tpl = document.getElementById(tplId);
  if (!tpl || !(tpl instanceof HTMLTemplateElement)) {
    console.error('[createFromTemplate] 未找到 template:', tplId);
    return document.createDocumentFragment();
  }
  var clone = tpl.content.cloneNode(true);
  if (typeof fillFn === 'function') {
    try { fillFn(clone); } catch (e) { console.error('[createFromTemplate] fillFn 异常:', e); }
  }
  return clone;
}

// 输入只认完整的十进制数（可带指数）。千分位仅用于展示，不猜测逗号的含义。
function safeParseFloat(val, defaultVal) {
  if (defaultVal === undefined) defaultVal = null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : defaultVal;
  if (typeof val !== 'string') return defaultVal;
  var text = val.trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return defaultVal;
  var n = parseFloat(text);
  // 与任务编辑器一致：尾数非零却下溢为零时，不以真实零提交。
  if (n === 0 && /[1-9]/.test(text.split(/[eE]/)[0])) return defaultVal;
  return Number.isFinite(n) ? n : defaultVal;
}
function safeParseInt(val, defaultVal, radix) {
  if (defaultVal === undefined) defaultVal = null;
  if (val === null || val === undefined || val === '') return defaultVal;
  var n = parseInt(val, radix || 10);
  return isNaN(n) ? defaultVal : n;
}

// ── 防抖 / 节流（全局工具，所有搜索/滚动事件统一调用）──────────────────────

/**
 * 防抖：等用户停止操作后再执行（适合搜索输入、过滤器）
 * @param {Function} fn    要延迟执行的函数
 * @param {number}   delay 等待时间（ms），默认 300
 */
function debounce(fn, delay) {
  delay = delay || 300;
  var timer = null;
  return function() {
    var ctx = this, args = arguments;
    clearTimeout(timer);
    timer = setTimeout(function() { fn.apply(ctx, args); }, delay);
  };
}

/**
 * 节流：保证函数在时间窗口内最多执行一次（适合 scroll、resize）
 * @param {Function} fn       要限频执行的函数
 * @param {number}   interval 最小间隔（ms），默认 100
 */
function throttle(fn, interval) {
  interval = interval || 100;
  var last = 0;
  return function() {
    var now = Date.now();
    if (now - last >= interval) {
      last = now;
      fn.apply(this, arguments);
    }
  };
}

// ── 虚拟列表引擎（Virtual List，Vanilla JS 原生实现）──────────────────────────
/**
 * 创建虚拟列表，适用于大数据量日志/记录列表渲染。
 * DOM 节点数始终等于视口行数+缓冲，不随数据量增长。
 *
 * @param {Object}   opts
 * @param {HTMLElement} opts.container  外部滚动容器（固定高度 + overflow-y:auto）
 * @param {number}   opts.itemHeight    每行固定高度（px）
 * @param {Array}    opts.data          完整数据数组
 * @param {Function} opts.renderRow     (item, index) => HTML string
 * @param {number}   [opts.buffer=5]    视口外缓冲行数
 * @returns {{ update(newData) }}       可更新数据的控制句柄
 */
function createVirtualList(opts) {
  var container  = opts.container;
  var itemHeight = opts.itemHeight || 40;
  var data       = opts.data       || [];
  var renderRow  = opts.renderRow;
  var buffer     = opts.buffer     || 5;

  var inner = document.createElement('div');
  inner.style.cssText = 'position:relative;width:100%;';
  inner.style.height  = (data.length * itemHeight) + 'px';
  container.innerHTML = '';
  container.appendChild(inner);

  function render() {
    var scrollTop  = container.scrollTop;
    var viewHeight = container.clientHeight;
    var startIdx = Math.max(0, Math.floor(scrollTop / itemHeight) - buffer);
    var endIdx   = Math.min(data.length - 1,
                    Math.ceil((scrollTop + viewHeight) / itemHeight) + buffer);

    var frag = document.createDocumentFragment();
    for (var i = startIdx; i <= endIdx; i++) {
      var row = document.createElement('div');
      row.style.cssText = 'position:absolute;left:0;right:0;' +
                          'top:' + (i * itemHeight) + 'px;' +
                          'height:' + itemHeight + 'px;';
      row.innerHTML = renderRow(data[i], i);
      frag.appendChild(row);
    }
    while (inner.firstChild) inner.removeChild(inner.firstChild);
    inner.appendChild(frag);
  }

  container.addEventListener('scroll', throttle(render, 16));
  render();

  return {
    update: function(newData) {
      data = newData;
      inner.style.height = (data.length * itemHeight) + 'px';
      render();
    }
  };
}

// B32: 带复制按钮的代码块
function codeBlockWithCopy(text) {
  var id = 'cb_' + Math.random().toString(36).slice(2);
  return '<div class="code-block-wrapper">' +
    '<button class="code-copy-btn" ' + gwAction('app.copyCodeBlock', id) + ' title="' + t('复制') + '">' + t('复制') + '</button>' +
    '<div class="code-block" id="' + id + '" style="max-height:200px">' + escapeHtml(text) + '</div>' +
  '</div>';
}
window.copyCodeBlock = function(id, btn) {
  var el = document.getElementById(id);
  if (!el) return;
  navigator.clipboard.writeText(el.textContent || '').then(function() {
    var orig = btn.textContent;
    btn.textContent = t('已复制');
    setTimeout(function() { btn.textContent = orig; }, 1500);
  }).catch(function() { showToast(t('复制失败'), 'error'); });
};

// ── A13: 骨架屏占位 ──
function showSkeleton(el, rows) {
  if (!el) return;
  rows = rows || 5;
  // 顶部标题行骨架
  var html = '<div style="padding:24px 0 16px">' +
    '<div class="skeleton h-4" style="width:160px;margin-bottom:10px"></div>' +
    '<div class="skeleton h-3" style="width:240px"></div>' +
  '</div>';
  // 工具栏骨架
  html += '<div style="display:flex;gap:8px;margin-bottom:16px">' +
    '<div class="skeleton h-8" style="width:180px;border-radius:6px"></div>' +
    '<div class="skeleton h-8" style="width:130px;border-radius:6px"></div>' +
    '<div class="skeleton h-8" style="width:80px;border-radius:6px"></div>' +
  '</div>';
  // 表格行骨架（shimmer 动画，延迟错开）
  for (var i = 0; i < rows; i++) {
    var delay = (i * 0.08) + 's';
    html += '<div style="display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid rgba(255,255,255,0.05);animation-delay:' + delay + '">' +
      '<div class="skeleton h-3" style="width:90px;flex-shrink:0"></div>' +
      '<div class="skeleton h-3" style="flex:1"></div>' +
      '<div class="skeleton h-3" style="width:70px;flex-shrink:0"></div>' +
      '<div class="skeleton h-3" style="width:55px;flex-shrink:0"></div>' +
      '<div class="skeleton h-6" style="width:40px;border-radius:4px;flex-shrink:0"></div>' +
    '</div>';
  }
  el.innerHTML = html;
}

// ── A14: 通用进度条组件 ──
function showProgress(title) {
  var el = document.getElementById('progressToast');
  if (!el) return;
  el.classList.remove('progress-done', 'progress-toast-hide');
  document.getElementById('progressToastTitle').textContent = title;
  document.getElementById('progressToastMsg').textContent = '';
  document.getElementById('progressToastFill').style.width = '0%';
  document.getElementById('progressToastPct').textContent = '0%';
  el.style.display = 'block';
  void el.offsetWidth;
  el.classList.add('progress-toast-show');
}

function updateProgress(pct, msg) {
  var p = Math.min(100, Math.max(0, pct));
  var fill = document.getElementById('progressToastFill');
  var pctEl = document.getElementById('progressToastPct');
  var msgEl = document.getElementById('progressToastMsg');
  if (fill) fill.style.width = p + '%';
  if (pctEl) pctEl.textContent = Math.round(p) + '%';
  if (msgEl && msg !== undefined) msgEl.textContent = msg;
}

function hideProgress() {
  updateProgress(100, t('完成'));
  var el = document.getElementById('progressToast');
  if (!el) return;
  el.classList.add('progress-done');
  setTimeout(function() {
    el.classList.remove('progress-toast-show');
    el.classList.add('progress-toast-hide');
    setTimeout(function() {
      el.style.display = 'none';
      el.classList.remove('progress-toast-hide', 'progress-done');
    }, 380);
  }, 750);
}

// ── T4 Capability Token：高危操作二次验证辅助函数 ──
var _capModalVersion = 0;
var _capRequestVersion = 0;
var _capPrompt = null;

function _capOpenModal() {
  var dialog = document.getElementById('globalModal');
  return dialog && dialog.open && !dialog.classList.contains('closing') ? dialog : null;
}

/**
 * 弹出密码输入框，向主进程申请 capability token。
 * 申请成功后返回 token 字符串；用户取消或验证失败返回 null。
 * @param {string} op - 高危操作名称（如 'task:delete'）
 * @param {string} [hint] - 操作说明（显示在对话框中）
 * @returns {Promise<string|null>}
 */
async function requestCapabilityToken(op, hint) {
  var actor = currentUserInfo;
  if (!actor) return null;
  var request = ++_capRequestVersion;
  if (_capPrompt) {
    if (_capPrompt.dialog === _capOpenModal()) closeModal();
    else _capPrompt.cancel();
  }
  var origin = _capOpenModal();
  var version = _capModalVersion;
  function unchanged() {
    return currentUserInfo === actor && request === _capRequestVersion &&
      version === _capModalVersion && origin === _capOpenModal();
  }
  // V6.7 K1：弹框**之前**先问后端"这个 op 在当前安全档位下还需要二次验证吗"。
  //
  // 只改后端是不够的——K1 首版把判断放在 `CapabilityManager.verify()` 里，后端确实
  // 放行了，但前端照旧弹密码框，用户体验一点没变（首客验收真机实测撞到过这一幕：
  // 门全绿、密码框照弹）。判据仍然只在后端一处，前端不做任何本地推断，
  // 避免两边各写一套迟早跑偏。
  //
  // 查询失败一律退回"要验证"：宁可多问一次，也不能因为一次 IPC 抖动而静默放行。
  // 免二次验证时走**免密签发**：仍向后端要一枚真令牌，只是不再弹框索要密码。
  //
  // 为什么不是"直接返回一个假令牌放行"：后端 `verify()` 的一次性消费、防重放、
  // actor 绑定都还在，拿真令牌才能让这些保护继续生效；假令牌等于把整套语义旁路掉。
  // 拿到的令牌与手输密码换来的**完全一样**，因此调用方无需区分两条路径。
  //
  // 任一环节失败（查询失败、签发失败、返回结构异常）都**不静默放行**，
  // 而是落到下面的正常弹框流程——宁可多问一次。
  try {
    var probe = await window.api.auth.isStepUpRequired(op);
    if (!unchanged()) return null;
    if (probe && probe.ok === true && probe.data && probe.data.required === false) {
      var granted = await window.api.auth.requestCapability('', op);
      if (!unchanged()) return null;
      if (granted && granted.ok === true && granted.data && typeof granted.data.token === 'string' && granted.data.token) return granted.data.token;
    }
  } catch (e) { /* 查询或免密签发失败：按需要验证处理，走下面的正常弹框 */ }
  if (!unchanged()) return null;
  return new Promise(function(resolve) {
    var opHint = hint || t('此操作需要二次验证');
    // 问题#21：弹框文字排版更大气——提示块独立卡片、加大行高与内边距，避免局促换行
    var bodyHtml = '<div style="margin-bottom:14px;color:var(--text-secondary);font-size:calc(12px * var(--font-scale));line-height:1.7;word-break:break-word">' + escapeHtml(opHint) + '</div>' +
      '<div style="position:relative">' +
        '<input type="password" id="capabilityPasswordInput" class="form-input" placeholder="' + t('请输入密码') + '" autocomplete="current-password" ' +
        'style="font-size:calc(12px * var(--font-scale));padding:8px 36px 8px 12px;border-radius:6px;border:1px solid var(--border);background:var(--color-bg-elevated);color:var(--text-primary);width:100%;box-sizing:border-box;" />' +
        '<span class="auth-toggle-pwd" ' + gwAction('app.togglePwdVisibility', 'capabilityPasswordInput') + ' title="' + t('显示/隐藏密码') + '">' + icon('eye', { size: 16 }) + '</span>' +
      '</div>' +
      '<div id="capabilityError" style="color:var(--error-color,var(--color-legacy-f56565));font-size:calc(12px * var(--font-scale));margin-top:6px;display:none;"></div>';
    var footerHtml = '<button class="btn btn-outline" ' + gwAction('app.capabilityCancel') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" id="capabilitySubmitBtn" ' + gwAction('app.capabilitySubmit', op) + '>' + t('验证') + '</button>';
    showModal(t('安全验证'), bodyHtml, footerHtml, false);
    var dialog = _capOpenModal();
    if (!dialog) { resolve(null); return; }
    var opened = _capModalVersion;
    var pw = dialog.querySelector('#capabilityPasswordInput');
    var errEl = dialog.querySelector('#capabilityError');
    var btn = dialog.querySelector('#capabilitySubmitBtn');
    var pending = false;
    var prompt = _capPrompt = { cancel: function() { finish(null); }, submit: submit, dialog: dialog };
    function current() {
      return _capPrompt === prompt && request === _capRequestVersion && opened === _capModalVersion &&
        actor === currentUserInfo && dialog === _capOpenModal();
    }
    function finish(token) {
      if (_capPrompt !== prompt) return;
      _capPrompt = null;
      pw.value = '';
      resolve(token);
    }
    function discardIfStale() {
      if (current()) return false;
      if (_capPrompt === prompt && _capOpenModal() === dialog) closeModal();
      else finish(null);
      return true;
    }
    function failure(message) {
      pending = false;
      errEl.textContent = message;
      errEl.style.display = 'block';
      btn.disabled = false;
      btn.textContent = t('验证');
    }
    async function submit(submittedOp, button) {
      if (submittedOp !== op || button !== btn || pending || discardIfStale()) return;
      if (!pw.value.trim()) { failure(t('请输入密码')); return; }
      pending = btn.disabled = true;
      btn.textContent = t('验证中…');
      try {
        var result = await window.api.auth.requestCapability(pw.value, op);
        if (discardIfStale()) return;
        if (result && result.ok === true && result.data && typeof result.data.token === 'string' && result.data.token) {
          finish(result.data.token);
          closeModal();
        } else {
          failure(t((result && result.errorMsg) || t('密码错误，请重试')));
        }
      } catch (e) {
        if (!discardIfStale()) failure(t('验证失败：') + (e.message || t('未知错误')));
      }
    }
    dialog.addEventListener('close', prompt.cancel, { once: true });
    pw.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(op, btn); }
    });
    setTimeout(function() { if (current()) pw.focus(); }, 100);
  });
}

// ── O4：Capability Token 会话级缓存（前后端 TTL 单一真相源约定）───────────────
// 后端 ipc-capabilities.OP_TTL_OVERRIDES 是 token 有效期的唯一真相源；前端各页不再
// 硬编码 8h TTL 自算过期（消除双源失配：后端一旦调短 TTL，前端会拿着过期 token 撞墙
// 而非重新要密码）。语义：验证一次后在会话内按 op 复用缓存 token；仅当写操作返回
// CAPABILITY_REQUIRED / CAPABILITY_EXPIRED（后端 TTL 到期 / clearAll）时清该 op 缓存，
// 下次操作重新验证（“清缓存重试”）。各页 ensureXToken / _xUnwrap 统一走此层。
var _capTokenCache = Object.create(null);
var _capCacheOwner = null;
function getCachedCapabilityToken(op) {
  if (_capCacheOwner !== currentUserInfo) {
    _capTokenCache = Object.create(null);
    _capCacheOwner = currentUserInfo;
  }
  return _capTokenCache[op] || null;
}
function clearCapabilityTokenCache(op) {
  if (op == null) _capTokenCache = Object.create(null);
  else delete _capTokenCache[op];
}
window.clearCapabilityTokenCache = clearCapabilityTokenCache;

// 取消/迟到只结束自己的请求，不能清除新请求已缓存的令牌。
async function acquireCapabilityToken(op, hint) {
  var actor = currentUserInfo;
  var cached = getCachedCapabilityToken(op);
  if (cached) return cached;
  var cache = _capTokenCache;
  try {
    var pending = requestCapabilityToken(op, hint);
    var version = _capRequestVersion;
    var tok = await pending;
    if (!tok || actor !== currentUserInfo || cache !== _capTokenCache || version !== _capRequestVersion) return null;
    cache[op] = tok;
    return tok;
  } catch (e) { return null; }
}
window.acquireCapabilityToken = acquireCapabilityToken;

// 高危写操作统一入口（可选用）：取 token → invoke(token) → 若 CAPABILITY_REQUIRED/
// EXPIRED 清缓存、重新验证并重试一次。invoke 返回 ipcResult；用户取消返回 null。
async function withCapability(op, hint, invoke) {
  var actor = currentUserInfo;
  var token = await acquireCapabilityToken(op, hint);
  if (!token || currentUserInfo !== actor) return null;
  var res = await invoke(token);
  if (currentUserInfo !== actor) return null;
  if (res && (res.errorCode === 'CAPABILITY_REQUIRED' || res.errorCode === 'CAPABILITY_EXPIRED')) {
    clearCapabilityTokenCache(op);
    var token2 = await acquireCapabilityToken(op, hint);
    if (!token2 || currentUserInfo !== actor) return null;
    res = await invoke(token2);
    if (currentUserInfo !== actor) return null;
    if (res && (res.errorCode === 'CAPABILITY_REQUIRED' || res.errorCode === 'CAPABILITY_EXPIRED')) clearCapabilityTokenCache(op);
  }
  return res;
}
window.withCapability = withCapability;

// ── #11: 工况事件写操作的会话级 token（复用上面的共享缓存，不再自算 TTL）──
async function requestEventEditToken() {
  return acquireCapabilityToken('event.edit', t('记录工况事件需要二次验证（本次会话内仅需验证一次）'));
}
function clearEventEditTokenCache() { clearCapabilityTokenCache('event.edit'); }
window.requestEventEditToken = requestEventEditToken;
window.clearEventEditTokenCache = clearEventEditTokenCache;

// ── #8: 导入同名工艺冲突——让用户选择 阻断 / 覆盖 / 改名导入 ──
// 返回 Promise，解析为 { action:'overwrite' } | { action:'rename', renameTo:{process_code,process_name} } | null（阻断/取消）。
function chooseProcessConflictResolution(processCode, processName) {
  return new Promise(function(resolve) {
    var pcLabel = escapeHtml(processName || processCode || '');
    var body =
      '<div style="margin-bottom:14px;padding:12px 14px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;line-height:1.8;font-size:calc(13px * var(--font-scale))">' +
        t('工艺「') + '<strong>' + pcLabel + '</strong>' + t('」已存在于本系统。请选择导入方式：') +
        '<div style="margin-top:8px;color:var(--text-secondary);font-size:calc(12px * var(--font-scale))">' +
          '· <strong>' + t('覆盖') + '</strong>' + t('：用包内容更新现有工艺的同码条目。') + '<br>' +
          '· <strong>' + t('改名导入') + '</strong>' + t('：为新副本指定独立工艺标识，所有字段/节点自动加前缀，与原工艺并存互不影响。') + '<br>' +
          '· <strong>' + t('阻断') + '</strong>' + t('：取消本次导入。') +
        '</div>' +
      '</div>' +
      '<div id="pcRenameBox" style="display:none;margin-top:4px">' +
        '<label style="display:block;margin-bottom:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('新工艺标识（字母/数字/下划线）') + '</label>' +
        '<input class="form-input" id="pcRenameCode" placeholder="' + t('例如 ') + escapeHtml(processCode || 'process') + '_copy" style="margin-bottom:8px">' +
        '<label style="display:block;margin-bottom:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('新工艺名称') + '</label>' +
        '<input class="form-input" id="pcRenameName" placeholder="' + t('例如 ') + pcLabel + t('（副本）') + '">' +
      '</div>';
    var footer =
      '<button class="btn btn-outline" ' + gwAction('app.pcConflictBlock') + '>' + t('阻断（取消）') + '</button>' +
      '<button class="btn btn-outline" ' + gwAction('app.pcConflictOverwrite') + '>' + t('覆盖') + '</button>' +
      '<button class="btn btn-primary" id="pcRenameBtn" ' + gwAction('app.pcConflictRename') + '>' + t('改名导入…') + '</button>';
    var choice = null;
    showModal(t('工艺已存在 · 选择导入方式'), body, footer, false, { onClose: function() {
      window._pcConflictResolve = null;
      window._pcConflictRename = null;
      resolve(choice);
    } });
    window._pcConflictResolve = function(val) { choice = val; closeModal(); };
    window._pcConflictRename = function() {
      var box = document.getElementById('pcRenameBox');
      var btn = document.getElementById('pcRenameBtn');
      if (box && box.style.display === 'none') {
        // 第一次点击：展开输入框，按钮变「确认改名导入」
        box.style.display = 'block';
        if (btn) btn.textContent = t('确认改名导入');
        var ci = document.getElementById('pcRenameCode'); if (ci) ci.focus();
        return;
      }
      var code = (document.getElementById('pcRenameCode').value || '').trim();
      var name = (document.getElementById('pcRenameName').value || '').trim();
      if (!code) { showToast(t('请填写新工艺标识'), 'error'); return; }
      if (!/^[A-Za-z0-9_]+$/.test(code)) { showToast(t('工艺标识仅允许字母、数字、下划线'), 'error'); return; }
      window._pcConflictResolve({ action: 'rename', renameTo: { process_code: code, process_name: name || code } });
    };
  });
}
window.chooseProcessConflictResolution = chooseProcessConflictResolution;

// ── A7: 启动大秀（V3.5 §6：图谱点亮 + 节点进度条）──
async function runStartupAnimation() {
  var overlay = document.getElementById('startupOverlay');
  if (!overlay) return;
  var stepEl = document.getElementById('startupStep');

  var svgEl = document.querySelector('.startup-cogni-svg');
  // 兜底：无论动画是否中途出错，遮罩都必须自动消失（绝不让用户卡在遮罩上需要点击）
  function dismissOverlay() {
    overlay.classList.add('startup-fadeout');
    setTimeout(function() {
      overlay.style.display = 'none';
      overlay.classList.remove('startup-visible', 'startup-fadeout');
      if (svgEl) svgEl.classList.remove('burst');
    }, 300);
  }

  try {
    // 显示遮罩
    if (overlay.style.display !== 'flex') {
      overlay.style.display = 'flex';
      void overlay.offsetWidth;
      overlay.classList.add('startup-visible');
    }

    // ★ 重置上一轮残留状态：退出后重新登录时，节点/连接线/logo 仍带着上次点亮的
    //   class（active/lit/drawing/visible/burst），不清掉会"一下子全亮"而非逐个走。
    var svgPath = document.getElementById('startupCogniPath');
    var svgDot  = document.getElementById('startupCogniDot');
    if (svgPath) svgPath.classList.remove('drawing');
    if (svgDot)  svgDot.classList.remove('visible');
    if (svgEl)   svgEl.classList.remove('burst');
    for (var ri = 0; ri < 10; ri++) {
      var rn = document.getElementById('sn' + ri);
      if (rn) rn.classList.remove('active');
      var rc = document.getElementById('sc' + ri);
      if (rc) rc.classList.remove('lit');
    }
    if (stepEl) stepEl.textContent = '';
    // 启动遮罩标题/副标题按当前语言翻译（静态 HTML 写死中文，EN 模式下需 t() 刷新）
    var titleEl = overlay.querySelector('.startup-title');
    var subEl   = overlay.querySelector('.startup-subtitle');
    if (titleEl) titleEl.textContent = t('工智策');
    if (subEl)   subEl.textContent   = t('离线质量预测 · 工艺智能决策');
    void overlay.offsetWidth; // 强制重排，确保移除 class 生效后再重新触发动画

    // ① SVG 一笔画（触发 CSS animation）
    if (svgPath) {
      await new Promise(function(r) { setTimeout(r, 80); });
      svgPath.classList.add('drawing');
    }
    if (svgDot) {
      await new Promise(function(r) { setTimeout(r, 400); });
      svgDot.classList.add('visible');
    }
    // ② 节点进度条：10 步骤依次点亮节点 + 连接线（每步约 180ms，进度条匀速可见地走完）
    var steps = [
      { msg: t('正在连接本地数据库...'),    delay: 260 },
      { msg: t('校验许可证授权...'),        delay: 260 },
      { msg: t('加载工艺图谱拓扑...'),      delay: 260 },
      { msg: t('初始化脱敏管道...'),        delay: 260 },
      { msg: t('加载提示词模板...'),        delay: 260 },
      { msg: t('初始化工艺规则引擎...'),    delay: 260 },
      { msg: t('加载专家经验库...'),        delay: 260 },
      { msg: t('连接 ML 预测服务...'),      delay: 280 },
      { msg: t('装配六层上下文构建器...'),  delay: 300 },
      { msg: t('准备就绪'),                 delay: 340 }
    ];

    for (var i = 0; i < steps.length; i++) {
      var node = document.getElementById('sn' + i);
      if (node) node.classList.add('active');
      if (i > 0) {
        var conn = document.getElementById('sc' + (i - 1));
        if (conn) conn.classList.add('lit');
      }
      if (stepEl) stepEl.textContent = steps[i].msg;
      await new Promise(function(r) { setTimeout(r, steps[i].delay); });
    }

    // ③ Logo 爆发光晕（全部节点点亮后：绿色+橙色双色爆发 + 琥珀圆点闪光）
    //   ⚠ 停留时长必须 ≥ 爆发动画时长，否则遮罩淡出会把爆发切掉——
    //   原先只等 250ms，而 logo-burst 是 1.1s、cogni-dot-burst 0.95s，用户几乎看不到收尾。
    if (svgEl) svgEl.classList.add('burst');
    await new Promise(function(r) { setTimeout(r, 1000); });
  } catch (e) {
    console.error('[startup] 动画异常，强制收尾:', e);
  } finally {
    dismissOverlay();
  }
}

// Batch 4B（P4-3）：侧边栏折叠组状态（localStorage 记忆，切至组内页面自动展开）
var NAV_GROUP_STORAGE_PREFIX = 'cognig_nav_group_';

function setNavGroupCollapsed(groupKey, collapsed, persist) {
  if (!groupKey) return;
  var sec = document.querySelector('.nav-section-collapsible[data-nav-group="' + groupKey + '"]');
  if (!sec) return;
  var isCollapsed = !!collapsed;
  sec.classList.toggle('is-collapsed', isCollapsed);
  var btn = sec.querySelector('.nav-group-toggle');
  if (btn) btn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
  if (persist) {
    try { localStorage.setItem(NAV_GROUP_STORAGE_PREFIX + groupKey, isCollapsed ? '1' : '0'); } catch (_e) { /* 忽略隐私模式或存储配额异常 */ }
  }
}

function toggleNavGroup(groupKey) {
  var sec = document.querySelector('.nav-section-collapsible[data-nav-group="' + groupKey + '"]');
  if (!sec) return;
  setNavGroupCollapsed(groupKey, !sec.classList.contains('is-collapsed'), true);
}

function ensureNavGroupExpandedForPage(pageId) {
  if (!pageId) return;
  var item = document.querySelector('.nav-item[data-page="' + pageId + '"]');
  if (!item) return;
  var sec = item.closest('.nav-section-collapsible');
  if (!sec || !sec.classList.contains('is-collapsed')) return;
  setNavGroupCollapsed(sec.getAttribute('data-nav-group'), false, false);
}

function restoreNavGroupStates() {
  document.querySelectorAll('.nav-section-collapsible[data-nav-group]').forEach(function(sec) {
    var key = sec.getAttribute('data-nav-group');
    var defaultCollapsed = sec.getAttribute('data-default-collapsed') === '1';
    var saved = null;
    try { saved = localStorage.getItem(NAV_GROUP_STORAGE_PREFIX + key); } catch (_e) { saved = null; }
    var collapsed = saved === '1' ? true : (saved === '0' ? false : defaultCollapsed);
    setNavGroupCollapsed(key, collapsed, false);
  });
  ensureNavGroupExpandedForPage(currentPage);
}

window.setNavGroupCollapsed = setNavGroupCollapsed;
window.toggleNavGroup = toggleNavGroup;
window.ensureNavGroupExpandedForPage = ensureNavGroupExpandedForPage;
window.restoreNavGroupStates = restoreNavGroupStates;

function initNavigation() {
  var navMenu = document.querySelector('.nav-menu');
  if (navMenu) {
    navMenu.setAttribute('role', 'navigation');
    navMenu.setAttribute('aria-label', t('主要功能'));
  }
  document.querySelectorAll('.nav-group-toggle[data-nav-group]').forEach(function(btn) {
    if (btn.dataset.navGroupBound === '1') return;
    btn.dataset.navGroupBound = '1';
    btn.addEventListener('click', function() {
      toggleNavGroup(this.getAttribute('data-nav-group'));
    });
  });
  restoreNavGroupStates();
  var navItems = document.querySelectorAll('.nav-item');
  navItems.forEach(function(item) {
    item.setAttribute('role', 'link');
    if (!item.hasAttribute('tabindex')) item.setAttribute('tabindex', '0');
    function activateNavigationItem() {
      if (item.hidden || item.getAttribute('aria-hidden') === 'true') return;
      var page = this.getAttribute('data-page');
      if (page) switchPage(page);
    }
    item.addEventListener('click', activateNavigationItem);
    item.addEventListener('keydown', function(event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      activateNavigationItem.call(this);
    });
  });
}

// V6.8 S5-3（R25）：组件画廊是开发用页面，打包安装版隐藏。可用 = 明确知道是开发态（未打包）；
// window._appPackaged 在启动取到运行时信息前为 undefined，按「不可用」处理（fail-closed）。
function isDesignGalleryAvailable() { return window._appPackaged === false; }
window.isDesignGalleryAvailable = isDesignGalleryAvailable;

// 管理员页面列表（需要密码验证才能进入）
var ADMIN_PAGES = ['page-settings', 'page-license-center', 'page-design-gallery'];
var _adminUnlocked = false;  // 本次会话是否已验证（登出后重置，见 lockApp）

// ── 角色分层（操作员瘦身）：操作员只见日常作业页，配置类页面隐藏并阻断直达 ──────
// 配置层（工艺组态/规则/专家经验/审计/ML 监控/系统设置/许可证…）仅管理员可见可入；
// 数据接入是生产主线入口，operator 只能进入它的低干预流水线与授权范围例外。
// 操作员白名单包含「数据接入 → 任务 → 录数 → 分析结果 → 决策 → 反馈」作业闭环
// + 复盘/上下文只读；数据接入页内的高级工具仍由页面内 R1/R4 闸和服务端 ACL 阻断。
// 注：这是 UX 导航闸；真正的写操作安全边界仍由主进程 IPC（Capability Token / requireAdmin /
// operator fail-closed）把关，本闸不替代它，仅降低操作员的认知负担与误入。
var OPERATOR_VISIBLE_PAGES = [
  'page-dashboard', 'page-data-gateway', 'page-task-center', 'page-decision-center', 'page-feedback-center',
  'page-case-review', 'page-task-data-editor',
  'page-recycle-bin', 'page-training-center'
];
// E2/T2-4：经济模块已下线（默认关）时不把该页列入操作员白名单
// （模块级显隐在角色显隐之后再压一次，本条即使不摘也不会实际可达，但保持一致）
if (typeof window === 'undefined' || !window.api || !window.api.moduleFlags || window.api.moduleFlags.economics !== false) {
  OPERATOR_VISIBLE_PAGES.push('page-economics-center');
}
// V6.8 S3-4 复核 R1：带 data-profile-gate="controlled" 的导航项只在受控档显示（单机档由引擎自动治理，不设入口）。
// 档位缓存 window.__securityProfile 由 _refreshLicenseStatus 登录后拉取；读不到（null）按受控档处理＝显示，
// 与服务端职责授权、设置页同口径 fail-closed。
window.__securityProfile = null;
function isNavItemProfileVisible(item) {
  var gate = item.getAttribute('data-profile-gate');
  if (gate !== 'controlled') return true;
  return window.__securityProfile !== 'single_user';
}
function isOperatorRole() { return !!currentUserInfo && currentUserInfo.role !== 'admin'; }
function isPageAllowedForCurrentRole(pageId) {
  return !isOperatorRole() || OPERATOR_VISIBLE_PAGES.indexOf(pageId) !== -1;
}
function setNavItemVisibility(item, visible) {
  item.hidden = !visible;
  item.style.display = visible ? '' : 'none';
  item.setAttribute('aria-hidden', visible ? 'false' : 'true');
  item.setAttribute('tabindex', visible ? '0' : '-1');
}
// 按当前角色显隐导航项；整组都不可见时连分组标题一并隐藏；操作员隐藏底部「设置」快捷入口。
function applyRoleVisibility() {
  var operator = isOperatorRole();
  document.querySelectorAll('.nav-item').forEach(function(item) {
    var page = item.getAttribute('data-page');
    var roleVisible = !operator || OPERATOR_VISIBLE_PAGES.indexOf(page) !== -1;
    // U28：培训中心是沙箱内工作台，生产模式仅保留系统设置里的进入入口。
    var sandboxVisible = page !== 'page-training-center' || !!window._sandboxActive;
    setNavItemVisibility(item, roleVisible && sandboxVisible && isNavItemProfileVisible(item));
  });
  document.querySelectorAll('.nav-section').forEach(function(sec) {
    var items = sec.querySelectorAll('.nav-item');
    if (!items.length) return;
    var anyVisible = Array.prototype.some.call(items, function(it) { return !it.hidden; });
    sec.style.display = anyVisible ? '' : 'none';
  });
  // 操作员隐藏用户栏的系统设置齿轮（switchPage 的管理员门卫仍是硬闸，此处仅 UX 收敛）
  var gearBtn = document.getElementById('userBarSettingsBtn');
  if (gearBtn) gearBtn.style.display = operator ? 'none' : '';
  // U4：操作员隐藏 data-research 研究级功能入口（data-research 属性由各页面标注）
  document.querySelectorAll('[data-research]').forEach(function(el) {
    el.style.display = operator ? 'none' : '';
  });
  // 模块级显隐叠加在角色显隐之上：模块关闭必须压过角色可见
  applyModuleVisibility();
}
window.applyRoleVisibility = applyRoleVisibility;

// E1/T1-4：模块级显隐（运行时总开关，与许可证 featureVisible 语义**不同**）。
//   featureVisible：无证 = 开发/演示态 → 全显；
//   moduleEnabled ：主进程运行时开关，读不到一律按**关**（默认关是安全侧）。
// 经济下线后 window.api.econ / window.api.economics 均为 undefined，任何 [data-module]
// 标注的片段都不得渲染——降级语义=该段不渲染，不是报错、不是黑屏、不是无提示遮罩。
window.moduleEnabled = function(name) {
  try {
    var flags = window.api && window.api.moduleFlags;
    return !!(flags && flags[name] === true);
  } catch (_e) { return false; }
};

// 模块关闭时隐藏其入口；打开时恢复（nav-item 仍受角色闸约束，勿越权放行）。
function applyModuleVisibility() {
  document.querySelectorAll('[data-module]').forEach(function(el) {
    var on = window.moduleEnabled(el.getAttribute('data-module'));
    if (!on) {
      if (el.classList.contains('nav-item')) setNavItemVisibility(el, false);
      else el.style.display = 'none';
      return;
    }
    if (el.classList.contains('nav-item')) setNavItemVisibility(el, isPageAllowedForCurrentRole(el.getAttribute('data-page')));
    else el.style.display = '';
  });
  // 入口收拢后重跑 nav-section 隐藏，避免空分组标题残留
  document.querySelectorAll('.nav-section').forEach(function(sec) {
    var items = sec.querySelectorAll('.nav-item');
    if (!items.length) return;
    var anyVisible = Array.prototype.some.call(items, function(it) { return !it.hidden; });
    sec.style.display = anyVisible ? '' : 'none';
  });
}
window.applyModuleVisibility = applyModuleVisibility;
window.isOperatorRole = isOperatorRole; // 供任务向导按角色默认开启

// G1：功能键显隐（许可证 featureVisible 语义：无证=全显；有证按 features 白名单）
// V6.8 S2 待裁定 ①（负责人 2026-09-30）：例外——打包版正式模式无证时，放大推演隐藏（与服务层
// license-service 的 STRICT_WHEN_PACKAGED_PRODUCTION 同一份清单）。是否打包版 / 运行模式尚未取到时按隐藏处理
// （fail-closed），取到后 initRuntimeStatusBar / 模式推送会重新套用显隐。
window.__licenseStatus = null;
var FEATURE_STRICT_WHEN_PACKAGED_PRODUCTION = ['scaleup'];
window.featureVisible = function(key) {
  var st = window.__licenseStatus;
  var hasCtx = !!(st && (st.valid || st.in_grace_period));
  if (!hasCtx) {
    if (FEATURE_STRICT_WHEN_PACKAGED_PRODUCTION.indexOf(key) !== -1) {
      var packagedKnownFalse = window._appPackaged === false;
      var nonProductionMode = window._runtimeMode === 'DEVELOPMENT' || window._runtimeMode === 'DEMO';
      return packagedKnownFalse || nonProductionMode;
    }
    return true;
  }
  return Array.isArray(st.features) && st.features.indexOf(key) !== -1;
};

// H3：页面级功能键映射——整页挂键的中心页在此登记，switchPage 据此做功能守卫
var PAGE_FEATURE_KEYS = { 'page-scaleup-center': 'scaleup' };
window.PAGE_FEATURE_KEYS = PAGE_FEATURE_KEYS;

// H3：显隐可恢复——授权时主动恢复显示（不能只单向隐藏，否则导入/升级许可证后旧隐藏残留）。
// nav-item 恢复时仍受角色闸约束（勿越权放行）；本函数须在 applyRoleVisibility 之后调用（feature 隐藏优先叠加在角色显隐之上）。
function applyFeatureVisibility() {
  document.querySelectorAll('[data-feature]').forEach(function(el) {
    var key = el.getAttribute('data-feature');
    var licensed = window.featureVisible(key);
    if (!licensed) {
      if (el.classList.contains('nav-item')) setNavItemVisibility(el, false);
      else el.style.display = 'none';
      return;
    }
    // 已授权 → 恢复显示；nav-item 仍受角色可见性约束
    if (el.classList.contains('nav-item')) {
      var page = el.getAttribute('data-page');
      setNavItemVisibility(el, isPageAllowedForCurrentRole(page));
    } else {
      el.style.display = '';
    }
  });
  // 功能键收拢后重跑 nav-section 隐藏逻辑，避免空分组标题残留
  document.querySelectorAll('.nav-section').forEach(function(sec) {
    var items = sec.querySelectorAll('.nav-item');
    if (!items.length) return;
    var anyVisible = Array.prototype.some.call(items, function(it) { return !it.hidden; });
    sec.style.display = anyVisible ? '' : 'none';
  });
  // 许可证显隐会把元素恢复显示，模块级开关必须最后再压一次
  applyModuleVisibility();
}
window.applyFeatureVisibility = applyFeatureVisibility;

// G1/H3：异步刷新许可证缓存并重新应用显隐 + 状态栏（登录/启动/导入/吊销/续期后调用，单一入口）。
// license.getStatus() 返回裸 LicenseStatus（非 {ok,data} 包装），直接赋值。
// 先跑 applyRoleVisibility 重置基线，再叠加 applyFeatureVisibility，保证授权变化后旧隐藏可被恢复。
async function _refreshLicenseStatus() {
  try {
    if (!window.api || !window.api.license) return;
    window.__licenseStatus = await window.api.license.getStatus() || null;
  } catch (_e) { window.__licenseStatus = null; }
  // V6.8 S3-4 复核 R1：安全档位（决定受控档才有的「模型治理」入口）；读不到记 null＝按受控档显示
  try {
    var _pr = window.api && window.api.settingsControl && window.api.settingsControl.getSecurityProfile ? await window.api.settingsControl.getSecurityProfile() : null;
    var _prof = _pr && _pr.ok !== false && _pr.data ? _pr.data.profile : null;
    window.__securityProfile = (_prof === 'single_user' || _prof === 'controlled') ? _prof : null;
  } catch (_ep) { window.__securityProfile = null; }
  try { applyRoleVisibility(); } catch (_e2) { /* 未登录/DOM 未就绪时忽略 */ }
  applyFeatureVisibility();
  // 状态栏文案同步（refreshLicenseStatus 只刷底栏，不动缓存）
  if (typeof window.refreshLicenseStatus === 'function') { try { window.refreshLicenseStatus(); } catch (_e3) { /* 忽略非关键回退异常 */ } }
  // 当前所在页若因授权变化而受限，主动弹回安全页，避免停留在空白受限页
  if (currentPage && PAGE_FEATURE_KEYS[currentPage] &&
      !window.featureVisible(PAGE_FEATURE_KEYS[currentPage])) {
    switchPage('page-dashboard');
  }
}
window._refreshLicenseStatus = _refreshLicenseStatus;

// G4：重型页面运行时按路由首次加载。当前仅对 X6 图谱栈启用：它体积大、不是首屏。
// DOE、训练和敏感度等数值计算继续经 IPC/ML 侧车执行，禁止搬到 renderer 主线程。
var _pageRuntimeLoads = {};
var _x6Core = '../../node_modules/@antv/x6/dist/index.js';
var _x6Export = '../../node_modules/@antv/x6-plugin-export/dist/index.js';
var _pageRuntimeScripts = {
  'page-process-graph': [
    // pid-symbols.js 已由 index.html 常驻加载（V6.8 Z1 ㉒），此处不再重复加载——重复执行会重置其注册标记。
    'pages/pg-node-types.js', 'pages/process-graph-api.js',
    'pages/process-graph-state.js', 'pages/process-graph-view.js',
    // V6.4 O64-4：从 page-process-graph.js 搬出的字典 Tab 模块。只声明函数、
    // 加载时不执行渲染，故与主文件先后无关；漏登记的表现是「字典管理里某个 Tab
    // 点开就报未定义」，因此必须与主文件同处这份清单，不能只在 index.html 里补。
    'pages/process-graph/dict-equipment-class-tab.js',
    'pages/process-graph/dict-unit-property-tab.js',
    // V6.6 G1/G2：不确定性上图与传播点亮/桑基化。同上，只声明函数、加载时不渲染，
    // 但必须排在主文件之前——漏登记的表现是「加载叠加后节点徽标不出现且控制台报未定义」。
    'pages/process-graph/uncertainty-propagation.js',
    // V6.8 H16：设备物理约束 / 连线设计参数编辑器。同上，只声明函数与动作、加载时不渲染；主文件的节点面板与
    // 「在哪里改」待办消费都调用它，漏登记的表现是「点编辑 / 从参数边界卡跳来时报未定义」。
    'pages/process-graph/boundary-editors.js',
    'pages/process-graph/wide-node-drawer.js',
    'pages/process-graph/dict-workbench.js',
    'pages/page-process-graph.js'
  ],
  // 低频 / 条件可见页面按路由首次加载，减少首屏同步 JS 解析体量（约 374 KB）
  'page-economics-center': ['pages/page-economics-center.js'],
  'page-training-center': ['pages/page-training-center.js'],
  'page-design-gallery': ['pages/page-design-gallery.js'],
  'page-ml-monitor': [
    'pages/page-ml-monitor.js',
    'pages/ml-monitor/readiness-thresholds.js',
    'pages/ml-monitor/qualification-form.js'
  ]
};
// 共享同一在途 Promise。失败节点没有第二次 load/error，必须连同失败缓存一起移除。
var _runtimeScriptsBySrc = new Map();
function _loadRuntimeScript(src) {
  if (_runtimeScriptsBySrc.has(src)) return _runtimeScriptsBySrc.get(src);
  var script = document.createElement('script');
  var load = new Promise(function(resolve, reject) {
    script.src = src; script.async = false; script.dataset.pageRuntimeSrc = src;
    script.onerror = function() { reject(new Error('加载页面依赖失败：' + src)); };
    script.onload = function() {
      if ((src === _x6Core && !(window.X6 && typeof window.X6.Graph === 'function')) ||
          (src === _x6Export && !(window.X6PluginExport && typeof window.X6PluginExport.Export === 'function'))) {
        script.onerror();
        return;
      }
      script.dataset.runtimeLoaded = '1';
      resolve();
    };
    document.head.appendChild(script);
  }).catch(function(err) {
    script.remove();
    _runtimeScriptsBySrc.delete(src);
    throw err;
  });
  _runtimeScriptsBySrc.set(src, load);
  return load;
}

// 只读图不加载组态脚本；仅结论图、组态图需要导出插件。
async function ensureX6Runtime(withExport) {
  await _loadRuntimeScript(_x6Core);
  if (withExport) await _loadRuntimeScript(_x6Export);
}

// 按需加载、失败原地重试。访问代际防切页/换人，业务对象由调用方核对。
async function mountReadOnlyX6(container, view) {
  var visit = _pageVisit;
  function current() {
    return _isPageVisit(visit) && currentUserInfo && isPageAllowedForCurrentRole(visit.pageId) &&
      document.getElementById(container.id) === container && view.current();
  }
  if (!current()) return;
  container.textContent = t('加载中…');
  try {
    await ensureX6Runtime(view.withExport);
    if (!current()) return;
    var prepared = view.prepare ? await view.prepare() : undefined;
    if (!current()) return;
    container.replaceChildren();
    view.draw(prepared);
  } catch (_) {
    if (!current()) return;
    view.dispose();
    container.textContent = t('加载失败') + ' ';
    var retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn btn-outline btn-sm';
    retry.textContent = t('重试');
    retry.addEventListener('click', function() {
      if (current()) mountReadOnlyX6(container, view);
    }, { once: true });
    container.appendChild(retry);
  }
}
function ensurePageRuntime(pageId) {
  var scripts = _pageRuntimeScripts[pageId];
  if (!scripts || scripts.length === 0) return Promise.resolve();
  if (_pageRuntimeLoads[pageId]) return _pageRuntimeLoads[pageId];
  _pageRuntimeLoads[pageId] = scripts.reduce(function(chain, src) {
    return chain.then(function() { return _loadRuntimeScript(src); });
  }, pageId === 'page-process-graph' ? ensureX6Runtime(true) : Promise.resolve()).catch(function(err) { delete _pageRuntimeLoads[pageId]; throw err; });
  return _pageRuntimeLoads[pageId];
}

// 显式目标只属于这一次导航；不写全局待办 ID，也不保存到页面偏好。
window.openDecisionForTask = function(taskId) {
  if (!Number.isSafeInteger(taskId) || taskId < 1 || !currentUserInfo || _appLockActive ||
      !isPageAllowedForCurrentRole('page-decision-center')) return false;
  switchPage('page-decision-center', { decisionTaskId: taskId });
  return true;
};

// opts.settingsTab：进入系统设置后要落到的页签。必须随切页一起交给门卫——
// V6.9 U1：此前入口先 switchPage 再单独调 switchSettingsTab，门卫挡住切页后
// 第二句照样执行，renderSettings 把整个设置页画进了当前页，取消验证后仍能看到并操作设置。
function switchPage(pageId, opts) {
  // 退役兜底（V6.0 Q3）：任何进入不存在页面容器的请求（含本地偏好残留的已下线页 id
  // 如 page-doe-center / page-safety-center）一律安全回退到驾驶舱，绝不留白屏/无提示遮罩。
  // 覆盖所有绕过菜单的调用方（登录恢复、互链、直达）。
  if (!document.getElementById(pageId)) {
    console.warn('[switchPage] 未知或已下线页面，回退驾驶舱: ' + pageId);
    if (typeof showToast === 'function') showToast(t('该功能已下线，已返回驾驶舱'), 'info');
    pageId = 'page-dashboard';
  }
  // V6.8 S5-3：组件画廊打包版不可达——命令面板不列出只是 UX，直达同样 fail-closed。
  if (pageId === 'page-design-gallery' && !isDesignGalleryAvailable()) {
    console.warn('[switchPage] 组件画廊仅开发态可用，回退驾驶舱: ' + pageId);
    if (typeof showToast === 'function') showToast(t('该功能已下线，已返回驾驶舱'), 'info');
    pageId = 'page-dashboard';
  }
  // E2/T2-4：经济模块已下线（默认关）时直达同样必须 fail-closed——菜单/入口隐藏只是 UX，
  // 容器 div 仍在 DOM 里（未删除，见方案红线①），不能只靠隐藏挡住绕过菜单的直达调用。
  if (pageId === 'page-economics-center' && typeof window.moduleEnabled === 'function' && !window.moduleEnabled('economics')) {
    console.warn('[switchPage] 经济模块已下线，回退驾驶舱: ' + pageId);
    if (typeof showToast === 'function') showToast(t('该功能已下线，已返回驾驶舱'), 'info');
    pageId = 'page-dashboard';
  }
  // E4a：正式数据证据模式下沙盘培训收敛——菜单置灰只是 UX，直达同样必须 fail-closed。
  // V6.8 R19 后客户没有运行模式切换入口（沙盘新库固定演示模式），提示改为指向「系统设置 → 训练沙箱」。
  if (pageId === 'page-training-center' && window._runtimeMode === 'PRODUCTION') {
    showModal(
      t('正式数据模式下不可用'),
      '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        escapeHtml(t('沙盘培训使用演示数据，只在训练沙箱里开放，避免与真实生产数据混在一起。请到「系统设置 → 训练沙箱」进入沙箱后再使用。')) + '</div>',
      '<button class="btn btn-primary" ' + gwAction('app.openSandboxSettings') + '>' + t('前往训练沙箱') + '</button>' +
      '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('我知道了') + '</button>', false);
    return;
  }
  // 培训页是沙箱专属工作台。菜单显隐只是 UX，直达同样必须 fail-closed。
  if (pageId === 'page-training-center' && !window._sandboxActive) {
    showModal(
      t('沙箱未启用'),
      '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
        escapeHtml(t('沙盘培训仅在沙箱模式中开放，请从系统设置进入沙箱。')) + '</div>',
      '<button class="btn btn-primary" ' + gwAction('app.closeModal') + '>' + t('我知道了') + '</button>', false);
    return;
  }
  // 角色分层闸：操作员直达配置页 → 友好阻断（不导航、不报错）
  if (!isPageAllowedForCurrentRole(pageId)) {
    var nm = (typeof t === 'function' ? t(pageTitles[pageId] || pageId) : (pageTitles[pageId] || pageId));
    showModal(
      t('需要管理员权限'),
      '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);line-height:1.7">「' + escapeHtml(nm) + '」' +
        t('属于系统配置功能，仅管理员可访问。如需调整请联系管理员。') + '</div>',
      '<button class="btn btn-primary" ' + gwAction('app.closeModal') + '>' + t('我知道了') + '</button>', false);
    return;
  }
  // H3：功能授权闸——整页挂许可证功能键的中心页未授权时友好阻断（显锁定说明而非空白页）
  var _featKey = PAGE_FEATURE_KEYS[pageId];
  if (_featKey && !window.featureVisible(_featKey)) {
    var fnm = (typeof t === 'function' ? t(pageTitles[pageId] || pageId) : (pageTitles[pageId] || pageId));
    showModal(
      t('功能未授权'),
      '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary);line-height:1.7">「' + escapeHtml(fnm) + '」' +
        t('需要相应版本的许可证才能使用，请在许可证中心导入或升级许可证。') + '</div>',
      '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('我知道了') + '</button>' +
      '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('app.gotoLicenseCenter') + '>' + t('前往许可证中心') + '</button>', false);
    return;
  }
  // 管理员页面门卫：未解锁时弹密码验证
  if (ADMIN_PAGES.includes(pageId) && !_adminUnlocked) {
    var body = '<div style="display:flex;flex-direction:column;gap:10px">' +
      '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' + t('「系统设置」仅管理员可访问，请输入登录密码验证') + '</div>' +
      '<div style="position:relative">' +
        '<input type="password" id="adminAuthPwd" placeholder="' + t('输入登录密码') + '" class="form-input" autofocus' +
          ' style="padding:8px 36px 8px 12px;background:var(--color-bg-elevated);border:1px solid var(--border);border-radius:6px;color:var(--text-primary);font-size:calc(12px * var(--font-scale));outline:none;width:100%;box-sizing:border-box"' +
          ' ' + gwAction.on('keydown', 'app.adminAuthKeydown', pageId) + '>' +
        '<span class="auth-toggle-pwd" ' + gwAction('app.togglePwdVisibility', 'adminAuthPwd') + ' title="' + t('显示/隐藏密码') + '">' + icon('eye', { size: 16 }) + '</span>' +
      '</div>' +
      '<div id="adminAuthErr" style="color:var(--danger,var(--color-legacy-e11d48));font-size:calc(12px * var(--font-scale));display:none">' + t('密码错误，请重试') + '</div>' +
    '</div>';
    var footer = '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('app.adminAuthSubmit', pageId) + '>' + t('验证') + '</button>';
    showModal(t('管理员验证'), body, footer, false);
    setTimeout(function() { var el=document.getElementById('adminAuthPwd'); if(el)el.focus(); }, 100);
    var pendingOpts = opts;
    window._adminAuthSubmit = async function(target) {
      var pwd = (document.getElementById('adminAuthPwd') || {}).value || '';
      if (!pwd) return;
      try {
        var ok = await window.api.auth.verifyPassword(pwd);
        if (ok) {
          _adminUnlocked = true;
          closeModal();
          switchPage(target, pendingOpts);
        } else {
          var errEl = document.getElementById('adminAuthErr');
          if (errEl) { errEl.style.display='block'; errEl.textContent=t('密码错误，请重试'); }
          var inp = document.getElementById('adminAuthPwd');
          if (inp) inp.value = '';
        }
      } catch(e) { var errEl=document.getElementById('adminAuthErr'); if(errEl){errEl.style.display='block';errEl.textContent=String(e.message||e);} }
    };
    return;
  }
  // 门卫已放行：此时才应用目标页签（未解锁时不得改动任何设置页状态）
  if (pageId === 'page-settings' && opts && opts.settingsTab) window.currentSettingsTab = String(opts.settingsTab);
  // Batch 4A：工艺知识库三合一深链兼容（switchPage('page-case-review') 自动切入案例复盘与 SOP Tab）
  if (pageId === 'page-case-review' && !isOperatorRole() && window.KnowledgeHub) {
    return switchPage('page-experience-center', Object.assign({}, opts, { knowledgeTab: 'cases' }));
  }
  if (pageId === 'page-experience-center' && opts && opts.knowledgeTab && window.KnowledgeHub) {
    window.KnowledgeHub.setTab(opts.knowledgeTab);
  }

  // UI-5: 统一 leave_ 生命周期钩子 — 离开当前页时调用对应 leave_ 函数
  if (currentPage && currentPage !== pageId) {
    // B4: 离页前保存页面状态
    if (typeof window.savePageState === 'function' && _isPageVisit(_pageVisit) && _pageVisit.ready && (!_pageVisit.readFailed || _pageVisit.edited)) {
      window.savePageState(currentPage);
    }
    var leaveFn = window['leave_' + currentPage];
    if (typeof leaveFn === 'function') {
      try { leaveFn(); } catch (e) { console.warn('[leave_] hook error on ' + currentPage + ':', e); }
    }
  }
  currentPage = pageId;
  document.querySelectorAll('.nav-item').forEach(function(item) {
    var isCurrent = item.getAttribute('data-page') === pageId;
    item.classList.toggle('active', isCurrent);
    if (isCurrent) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  ensureNavGroupExpandedForPage(pageId);
  document.querySelectorAll('.page').forEach(function(page) {
    page.classList.toggle('active', page.id === pageId);
  });
  document.getElementById('pageTitle').textContent = (typeof t === 'function' ? t(pageTitles[pageId] || pageId) : (pageTitles[pageId] || pageId));
  // 改造三：同步更新顶栏副标题
  var subEl = document.getElementById('pageSubtitle');
  if (subEl) subEl.textContent = (typeof t === 'function' ? t(pageSubtitles[pageId] || '') : (pageSubtitles[pageId] || ''));

  // 改造四：任务数据编辑器全屏模式
  var appEl = document.getElementById('app');
  if (appEl) {
    if (pageId === 'page-task-data-editor') {
      appEl.classList.add('editor-fullscreen');
    } else {
      appEl.classList.remove('editor-fullscreen');
    }
  }

  // B6: 切页时同步注入骨架屏，消除异步渲染前的空白闪烁
  // 编辑器/画布页保留内容（它们维护自己的状态），其余页重渲染前先注入骨架
  var _B6_KEEP_PAGES = { 'page-task-data-editor': 1, 'page-process-graph': 1 };
  if (!_B6_KEEP_PAGES[pageId]) {
    var _pageContent = document.getElementById(pageId);
    if (_pageContent) {
      var _contentEl = _pageContent.querySelector('.content');
      if (_contentEl) showSkeleton(_contentEl, 5);
    }
  }
  // 只有通过全部门卫并切换容器后才提交一次导航（包括同页重新进入）。
  if (typeof window.closeCommandPalette === 'function') window.closeCommandPalette();
  var visit = _beginPageVisit(pageId);
  var targetId = opts && opts.decisionTaskId;
  var keyword = opts && typeof opts.searchCode === 'string' ? opts.searchCode.trim() : '';
  // 重型运行时首次载入期间保留骨架；用户已离开路由时不再触发过期 render。
  ensurePageRuntime(pageId).then(async function() {
    if (!_isPageVisit(visit)) return;
    // 目标与筛选优先于保存偏好。拒绝、任务失效时只回当前用户列表，不打开第一条。
    if (pageId === 'page-decision-center' && Number.isSafeInteger(targetId) && targetId > 0) {
      if (!currentUserInfo || _appLockActive || !isPageAllowedForCurrentRole(pageId)) return;
      visit.openingDecision = targetId;
      try {
        var opened = await window.viewDecisionDetail(targetId, visit);
        if (opened === false && _isPageVisit(visit) && currentUserInfo && isPageAllowedForCurrentRole(pageId)) {
          window.closeDecisionDetail();
        }
      } finally {
        delete visit.openingDecision;
        if (_isPageVisit(visit)) visit.ready = true;
      }
      return;
    }
    if (keyword && (pageId === 'page-rules-center' || pageId === 'page-audit-center')) {
      if (!currentUserInfo || !isPageAllowedForCurrentRole(pageId)) return;
      if (pageId === 'page-rules-center') {
        window._rcPendingEditor = null;
        clearTimeout(_rulesFilterTimer);
        _rulesCenterTab = 'rules'; _rulesPage = 1;
        _rulesFilter = { keyword: keyword, rule_type: '', priority_level: '', enabled: '' };
      } else {
        auditCenterTab = 'classification';
        _clsFilter = '';
        visit.fieldCode = keyword;
      }
      visit.ready = true;
      _renderCurrentPageInner();
      return;
    }
    // 任务页先给出可用的筛选栏，而非抢跑一次无条件查询。
    if (pageId === 'page-task-center') _showTaskFilterShell();
    var restored = !(opts && (opts.settingsTab || opts.knowledgeTab)) && await window.restorePageState(pageId, visit);
    if (!_isPageVisit(visit) || visit.edited) return;
    visit.ready = true;
    // 既有 applyPageState 钩子负责带状态首绘。无偏好或读取失败才走默认首绘。
    if (!restored) _renderCurrentPageInner();
  }).catch(function(err) {
    if (!_isPageVisit(visit)) return;
    var page = document.getElementById(pageId);
    var content = page && page.querySelector('.content');
    if (content) content.innerHTML = '<div class="empty-state"><div class="empty-state-title">' + t('页面加载失败') + '</div><div class="empty-state-desc">' + escapeHtml(String(err && err.message || err)) + '</div></div>';
    console.error('[page runtime]', err);
  });
  _saveLastPage(pageId);
  if (typeof renderFlowGuide === 'function') renderFlowGuide(); // 全流程总向导条（所有角色，pages/flow-guide.js）
  // B1：每次进页顺手刷新「分析发现」顶栏徽标（任务派生静态快照，非实时；进页即重算）
  if (typeof window.refreshAttentionBadge === 'function') window.refreshAttentionBadge();
}

// 全流程总向导（流程条）已抽到 pages/flow-guide.js（V6.8 S2-1：对所有角色显示，阶段按 V6.8 旅程）。

// i18n：语言切换后重渲染顶栏标题/副标题（供 setLang 调用）
window.refreshTopbarTitles = function () {
  var el = document.getElementById('pageTitle');
  if (el && currentPage) el.textContent = (typeof t === 'function' ? t(pageTitles[currentPage] || currentPage) : (pageTitles[currentPage] || currentPage));
  var sub = document.getElementById('pageSubtitle');
  if (sub && currentPage) sub.textContent = (typeof t === 'function' ? t(pageSubtitles[currentPage] || '') : (pageSubtitles[currentPage] || ''));
};

// 语言/密度变化等主动刷新仍须检查懒加载所属导航，不得再次挂载尚在恢复的页面。
function renderCurrentPage() {
  var visit = _pageVisit;
  if (visit && (!visit.ready || !_isPageVisit(visit))) return;
  var _rt = _pageRuntimeScripts[currentPage];
  if (_rt && _rt.length) {
    ensurePageRuntime(currentPage)
      .then(function() { if (_isPageVisit(visit)) _renderCurrentPageInner(); })
      .catch(function(err) {
        if (!_isPageVisit(visit)) return;
        console.error('[renderCurrentPage] 页面依赖加载失败:', err);
        if (typeof showToast === 'function') showToast(t('页面依赖加载失败，请重试或切换到其它页面'), 'error');
      });
    return;
  }
  _renderCurrentPageInner();
}

function _renderCurrentPageInner() {
  switch (currentPage) {
    case 'page-dashboard': renderDashboard(); break;
    case 'page-task-center': renderTaskCenter(); break;
    case 'page-rules-center': renderRulesCenter(); break;
    case 'page-experience-center': renderExperienceCenter(); break;
    case 'page-case-review': renderCaseReview(); break;
    case 'page-economics-center': renderEconomicsCenter(); break;
    case 'page-scaleup-center': renderScaleupCenter(); break;
    case 'page-training-center': renderTrainingCenter(); break;
    case 'page-decision-center': renderDecisionCenter(); break;
    case 'page-feedback-center': renderFeedbackCenter(); break;
    case 'page-audit-center': renderAuditCenter(); break;
    case 'page-prompt-center': renderPromptCenter(); break;
    case 'page-backup': renderBackup(); break;
    case 'page-settings': renderSettings(); break;
    case 'page-ml-monitor': renderMLMonitor(); break;
    case 'page-task-data-editor': renderTaskDataEditor(); break;
    case 'page-license-center': renderLicenseCenter(); break;
    case 'page-process-graph': renderProcessGraph(); break;
    case 'page-data-gateway': renderDataGateway(); break;
    case 'page-insights': if (typeof window.renderInsightsPage === 'function') window.renderInsightsPage(); break;
    case 'page-recycle-bin': renderRecycleBin(); break;
    case 'page-attention-center': renderAttentionCenter(); break;
    case 'page-design-gallery': renderDesignGallery(); break;
  }
}

function getPageContentEl() {
  var page = document.getElementById(currentPage);
  return page ? page.querySelector('.content') : null;
}

async function loadOperatorName() {
  try {
    var sResult = await window.api.settingsControl.listPreferences();
    var s = gwUnwrap(sResult, {});
    if (s && s.operator_name) currentOperatorName = s.operator_name;
  } catch (e) { /* ignore */ }
}

// B1：刷新顶栏「分析发现」徽标计数 + 严重度配色。任务派生静态快照，进页/处置后调用，非轮询。
var _attentionBadgeReadGeneration = 0;
window.refreshAttentionBadge = async function() {
  var badge = document.getElementById('attnBadge');
  var cntEl = document.getElementById('attnBadgeCount');
  if (!badge || !cntEl) return;
  var generation = ++_attentionBadgeReadGeneration;
  var title = t('分析发现待办');
  badge.classList.remove('attn-sev-critical', 'attn-sev-high', 'attn-sev-medium', 'is-clear');
  cntEl.textContent = '—';
  var counts = null;
  try {
    var res = await window.api.attention.getOutstanding();
    var data = (res && res.ok !== false) ? (res.ok === true ? res.data : res) : null;
    if (data && data.counts && ['total', 'critical', 'high'].every(function (key) {
      return Number.isInteger(data.counts[key]) && data.counts[key] >= 0;
    })) counts = data.counts;
  } catch (e) { /* 未知，不显示无待办 */ }
  if (generation !== _attentionBadgeReadGeneration || document.getElementById('attnBadge') !== badge) return;
  if (!counts) {
    badge.title = title + ' · ' + t('读取失败');
    badge.setAttribute('aria-label', badge.title);
    return;
  }
  badge.title = title;
  badge.removeAttribute('aria-label');
  cntEl.textContent = counts.total > 99 ? '99+' : String(counts.total);
  // 只有成功读取后才显示清零或风险颜色，点击仍进入驾驶舱待办。
  if (!counts.total) badge.classList.add('is-clear');
  else if (counts.critical) badge.classList.add('attn-sev-critical');
  else if (counts.high) badge.classList.add('attn-sev-high');
  else badge.classList.add('attn-sev-medium');
};

// 全局：刷新状态栏动态项（提示词模板数量 + 运行模式标签），登录后和语言切换后调用
window.refreshStatusBar = function() {
  (async function() {
    try {
      var templates = await window.api.prompt.listTemplates();
      var count = Array.isArray(templates) ? templates.length :
                  (templates && typeof templates.total === 'number' ? templates.total : 0);
      var el = document.getElementById('statusPromptCount');
      if (el) el.textContent = t('提示词模板: ') + count + t(' 套');
    } catch (e) {
      var el = document.getElementById('statusPromptCount');
      if (el) el.textContent = t('提示词模板: —');
    }
  })();
  var labels = { cloud_only: t('纯云端'), local_only: t('纯本地'), hybrid: t('混合') };
  var policy = (typeof currentRoutingPolicy !== 'undefined' && currentRoutingPolicy) ? currentRoutingPolicy : null;
  // P2（V3）：运行模式同步进常驻状态栏（与侧栏页脚同源），状态点为中性信息态
  var modeEl = document.getElementById('statusMode');
  if (modeEl) window.setSbItem(modeEl, window._sandboxActive ? t('模式: 沙箱 · 仅本地') : t('模式: ') + (policy ? (labels[policy] || policy) : t('加载中…')), 'idle');
  // 问题#2/#3：刷新外部模型配置状态 + ML 服务状态（语言切换/登录都会经此重渲染文案）
  window.refreshRuntimeStatus();
};

// P2（V3）状态栏多通道项渲染：状态点(色) + 文字 + 语义词，三通道冗余不只靠颜色（总方案 §11.5）。
// text 须已本地化；level ∈ ok|warn|bad|idle。结构容错：span 未预置 dot/txt 时自动补建。
window.setSbItem = function(el, text, level) {
  if (!el) return;
  if (!el.classList.contains('sb-item')) el.classList.add('sb-item');
  var dot = el.querySelector('.sb-dot');
  var txt = el.querySelector('.sb-txt');
  if (!dot || !txt) {
    el.innerHTML = '<i class="sb-dot"></i><span class="sb-txt"></span>';
    dot = el.querySelector('.sb-dot'); txt = el.querySelector('.sb-txt');
  }
  dot.className = 'sb-dot sb-dot--' + (level || 'idle');
  txt.textContent = text;
  el.style.color = ''; // 颜色由状态点承载，文字保持中性以利可读（ISA-101 低噪）
};

// 问题#2：外部模型状态 —— 读取实际激活的 Provider 配置，区分「已配置 / 待配置」
// 问题#3：ML 服务状态 —— 探测 ml:health，离线/异常时红点报警
window.showMlStatusPanel = async function() {
  try {
    var values=await Promise.all([window.api.ml.health(),window.api.ml.getStatus()]);
    var health=values[0] || {}, status=values[1] || {};
    var admin=typeof currentUserInfo!=='undefined' && currentUserInfo && currentUserInfo.role==='admin';
    showModal(t('ML 服务状态'), '<p>'+escapeHtml(health.readiness_message || t('暂无法读取服务状态'))+'</p>' +
      '<p>'+escapeHtml(t('自动重启次数：{n}',{n:status.restartCount || 0}))+'</p>' +
      (status.maxRestartsHit ? '<p>'+escapeHtml(t('自动重启已达上限，可由管理员手动重启。'))+'</p>' : ''),
      '<button class="gw-btn" '+gwAction('app.closeModal')+'>'+escapeHtml(t('关闭'))+'</button>' +
      (admin ? '<button class="gw-btn primary" '+gwAction('app.restartMl')+'>'+escapeHtml(t('重启服务'))+'</button>' : '<span>'+escapeHtml(t('重启服务需要管理员权限'))+'</span>'));
  } catch(error) { showToast(t('暂无法读取服务状态'),'error'); }
};
window.restartMlFromStatus = function() {
  if (window._mlManualRestarting || typeof currentUserInfo === 'undefined' || !currentUserInfo || currentUserInfo.role !== 'admin') return;
  showConfirmModal(t('确定重启 ML 服务？服务会短暂不可用。'), _restartMlFromStatusConfirmed, false);
};
async function _restartMlFromStatusConfirmed() {
  if (window._mlManualRestarting || typeof currentUserInfo === 'undefined' || !currentUserInfo || currentUserInfo.role !== 'admin') return;
  window._mlManualRestarting=true;
  try {
    var result=await window.api.ml.restart();
    showToast(result && result.message || gwApiErr(result,t('重启服务失败')), result && result.ok === true ? 'success':'error');
    window.refreshRuntimeStatus();
    await window.showMlStatusPanel();
  } catch(error) { showToast(gwApiErr(error,t('重启服务失败')),'error'); }
  finally { window._mlManualRestarting=false; }
}

window.refreshRuntimeStatus = function() {
  (async function() {
    var el = document.getElementById('statusModel');
    if (!el) return;
    try {
      // #9：外部模型状态必须**按类型(cloud)+enabled**判断。旧逻辑用 getActiveConfig→
      // getDefaultProvider（不分类型，返回"默认/首个启用"provider），会漏掉未设默认的云端
      // → 配了 DeepSeek 却显示「待配置」。改为：存在启用的 cloud provider 即「已配置」。
      var providers = await window.api.model.listProviders();
      var clouds = (providers || []).filter(function(p) { return p && p.provider_type === 'cloud' && p.enabled; });
      if (clouds.length) {
        window.setSbItem(el, t('外部模型: 已配置'), 'ok');
      } else {
        window.setSbItem(el, t('外部模型: 待配置'), 'idle');
      }
    } catch (e) { window.setSbItem(el, t('外部模型: 待配置'), 'idle'); }
  })();
  (async function() {
    var el = document.getElementById('statusMl');
    if (!el) return;
    try {
      var h = await window.api.ml.health();
      if (h && (h.state === 'alive' || h.state === 'warming')) {
        window.setSbItem(el, t('ML服务: 初始化中'), 'warn');
      } else if (h && h.state === 'degraded' && h.readiness_code === 'MODEL_NOT_LOADED') {
        window.setSbItem(el, t('ML服务: 可用（尚无本厂模型）'), 'idle');
      } else if (h && h.state === 'degraded') {
        window.setSbItem(el, t('ML服务: 降级'), 'warn');
      } else if (h && h.healthy) {
        window.setSbItem(el, t('ML服务: 在线'), 'ok');
      } else {
        window.setSbItem(el, t('ML服务: 离线'), 'bad');
      }
    } catch (e) {
      window.setSbItem(el, t('ML服务: 异常'), 'bad');
    }
  })();
  // 本地 LLM Provider 状态：探测默认（或首个启用）本地 provider 的连通性
  (async function() {
    var el = document.getElementById('statusLocalModel');
    if (!el) return;
    try {
      var providers = await window.api.model.listProviders();
      // #9：本地状态必须**只看启用的** local provider。旧逻辑漏了 enabled 过滤，兜底取
      // locals[0]=禁用的 ollama 预设照样 ping → 没配本地却显示「在线·qwen2.5」。
      var locals = (providers || []).filter(function(p) { return p && p.provider_type === 'local' && p.enabled; });
      if (!locals.length) {
        window.setSbItem(el, t('本地模型: 未配置'), 'idle'); return;
      }
      // 优先默认 provider，否则首个启用的
      var target = locals.filter(function(p){ return p.is_default; })[0] || locals[0];
      var res = await window.api.local.ping(target.id, target.endpoint_url || '');
      var info = (res && res.ok) ? res.data : res; // 兼容 ipcOk 包装
      if (info && info.reachable) {
        var mname = (info.loaded_models && info.loaded_models[0] && info.loaded_models[0].model_name) || target.model_name || '';
        window.setSbItem(el, t('本地模型: 在线') + (mname ? ' · ' + mname : ''), 'ok');
      } else {
        window.setSbItem(el, t('本地模型: 离线'), 'bad');
      }
    } catch (e) { window.setSbItem(el, t('本地模型: 离线'), 'bad'); }
  })();
};

// 定时轮询 ML/外部模型状态（ML 服务可能运行中崩溃/被重启），登录后启动一次
var _runtimeStatusTimer = null;
window.startRuntimeStatusPolling = function() {
  if (_runtimeStatusTimer) return;
  _runtimeStatusTimer = setInterval(function() {
    if (document.visibilityState !== 'hidden') window.refreshRuntimeStatus();
  }, 30000);
};

// ── 全局 ML 训练进度芯片（后台训练，跨页面可见，不阻塞操作）──────────────────────
// 训练跑在 ML 服务端（后台），用户可继续在其它页面工作；本芯片自适应轮询训练状态，
// 训练中右下角浮动显示进度，完成/失败短暂提示后自动消失，点击跳回 ML 监控状态卡。
var _mlTrainWatchTimer = null;
var _mlTrainWatchProcess = '';     // 当前追踪的工艺（训练发起时由 ML 页设置）
var _mlTrainWatchPrev = null;      // 上次状态，用于检测 training→done/failed 转换
var _mlChipHideT = null;

function _ensureMlTrainChip() {
  if (document.getElementById('mlTrainChip')) return;
  var style = document.createElement('style');
  style.textContent =
    '#mlTrainChip{position:fixed;right:20px;bottom:20px;z-index:4000;min-width:210px;max-width:300px;' +
    'background:var(--color-bg-elevated,var(--card,var(--color-legacy-fff)));border:1px solid var(--border);border-radius:10px;' +
    'box-shadow:0 8px 28px rgba(0,0,0,0.20);padding:12px 14px;cursor:pointer;' +
    'font-size:calc(12px * var(--font-scale,1));color:var(--text-primary,var(--text));' +
    'transform:translateY(10px);opacity:0;transition:opacity .25s ease,transform .25s ease;}' +
    '#mlTrainChip.mltc-show{transform:translateY(0);opacity:1;}' +
    '#mlTrainChip:hover{box-shadow:0 10px 34px rgba(0,0,0,0.28);}' +
    '.mltc-head{display:flex;align-items:center;gap:8px;margin-bottom:8px;font-weight:600;}' +
    '.mltc-spin{width:14px;height:14px;border-radius:50%;border:2px solid var(--border);' +
    'border-top-color:var(--primary,var(--color-legacy-3b82f6));animation:mltcSpin .8s linear infinite;flex-shrink:0;}' +
    '@keyframes mltcSpin{to{transform:rotate(360deg);}}' +
    '.mltc-track{height:6px;border-radius:3px;background:var(--border);overflow:hidden;position:relative;}' +
    '.mltc-fill{height:100%;width:0;border-radius:3px;transition:width .4s ease;' +
    'background:linear-gradient(90deg,var(--primary,var(--color-legacy-3b82f6)),var(--accent,var(--color-legacy-60a5fa)));' +
    'background-size:200% 100%;animation:mltcFlow 1.6s linear infinite;}' +
    '@keyframes mltcFlow{0%{background-position:200% 0;}100%{background-position:-200% 0;}}' +
    '.mltc-sub{margin-top:6px;font-size:calc(10px * var(--font-scale,1));color:var(--text-muted,var(--color-legacy-6b7280));' +
    'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}';
  document.head.appendChild(style);

  var chip = document.createElement('div');
  chip.id = 'mlTrainChip';
  chip.style.display = 'none';
  chip.title = t('点击查看训练详情');
  chip.onclick = function() {
    // V6.8 S3-4：单机档模型治理已撤出导航，训练进展看驾驶舱的「本厂数据引擎」卡；受控档仍去模型治理页（人工治理）
    if (window.__securityProfile === 'single_user') { switchPage('page-dashboard'); return; }
    switchPage('page-ml-monitor');
    setTimeout(function() { if (typeof window.mlSwitchTab === 'function') window.mlSwitchTab('status'); }, 60);
  };
  chip.innerHTML =
    '<div class="mltc-head"><span class="mltc-spin" id="mlTrainChipSpin"></span>' +
    '<span id="mlTrainChipText">' + t('ML 训练中') + '</span></div>' +
    '<div class="mltc-track"><div class="mltc-fill" id="mlTrainChipFill"></div></div>' +
    '<div class="mltc-sub" id="mlTrainChipSub"></div>';
  document.body.appendChild(chip);
}

function _showMlTrainChip() {
  _ensureMlTrainChip();
  var c = document.getElementById('mlTrainChip');
  if (c) { c.style.display = 'block'; void c.offsetWidth; c.classList.add('mltc-show'); }
}
function _hideMlTrainChip() {
  var c = document.getElementById('mlTrainChip');
  if (!c) return;
  c.classList.remove('mltc-show');
  setTimeout(function() { if (c && !c.classList.contains('mltc-show')) c.style.display = 'none'; }, 300);
}

function _renderMlTrainChip(s) {
  _ensureMlTrainChip();
  var txt = document.getElementById('mlTrainChipText');
  var fill = document.getElementById('mlTrainChipFill');
  var sub = document.getElementById('mlTrainChipSub');
  var spin = document.getElementById('mlTrainChipSpin');
  var pct = (typeof s.progress === 'number') ? Math.max(0, Math.min(100, Math.round(s.progress))) : 0;
  if (s.status === 'training') {
    if (spin) { spin.style.display = ''; }
    if (fill) { fill.style.background = ''; fill.style.animation = ''; fill.style.width = (pct || 4) + '%'; }
    if (txt) txt.textContent = t('ML 训练中') + ' ' + pct + '%';
    if (sub) sub.textContent = s.message || '';
    if (_mlChipHideT) { clearTimeout(_mlChipHideT); _mlChipHideT = null; }
    _showMlTrainChip();
  } else if (s.status === 'done') {
    if (spin) spin.style.display = 'none';
    if (fill) { fill.style.animation = 'none'; fill.style.width = '100%'; }
    if (txt) txt.textContent = t('训练完成');
    if (sub) sub.textContent = t('点击查看模型指标');
    _showMlTrainChip();
    if (_mlChipHideT) clearTimeout(_mlChipHideT);
    _mlChipHideT = setTimeout(_hideMlTrainChip, 5000);
  } else if (s.status === 'failed') {
    if (spin) spin.style.display = 'none';
    if (fill) { fill.style.animation = 'none'; fill.style.width = '100%'; fill.style.background = 'var(--danger,var(--color-legacy-dc2626))'; }
    if (txt) txt.textContent = t('✗ 训练失败');
    if (sub) sub.textContent = s.message || t('点击查看详情');
    _showMlTrainChip();
    if (_mlChipHideT) clearTimeout(_mlChipHideT);
    _mlChipHideT = setTimeout(_hideMlTrainChip, 9000);
  }
}

async function _mlTrainWatchTick() {
  var nextDelay = 20000;
  try {
    var s = await window.api.ml.trainStatus(_mlTrainWatchProcess || undefined);
    if (s && s.status === 'training') {
      _renderMlTrainChip(s);
      nextDelay = 2000;
    } else if (s) {
      // 仅在「上次还在训练、这次结束」时弹完成/失败芯片 + toast（避免重复提示）
      if (_mlTrainWatchPrev === 'training') {
        _renderMlTrainChip(s);
        if (s.status === 'done') showToast(t('ML 模型训练完成'), 'success');
        // ⚠ 不要把 `s` 交给 gwApiErr：`s` 是 `ml:trainStatus` 的**状态对象**（status/message），
        //   既没有 `ok/success` 也没有 `error/errorMsg`，gwFailure 会走"认不出的对象"分支直接返回
        //   兜底串 ⇒ 侧车给的真实失败原因被丢掉。这里的 `s.message` 本来就是给人看的那句话。
        else if (s.status === 'failed') showToast(s.message || t('ML 模型训练失败'), 'error');
      }
      nextDelay = 20000;
    }
    if (s) _mlTrainWatchPrev = s.status;
  } catch (e) {
    // ML 服务离线/不可达：放慢轮询，芯片维持现状（不强行隐藏，避免闪烁）
    nextDelay = 30000;
  }
  _mlTrainWatchTimer = setTimeout(_mlTrainWatchTick, nextDelay);
}

// 启动/重启训练监视：发起训练时由 ML 页调用并传入当前工艺，立即查一次（不等下次轮询）。
window.startMlTrainingWatch = function(processCode) {
  if (typeof processCode === 'string') _mlTrainWatchProcess = processCode;
  if (_mlTrainWatchTimer) { clearTimeout(_mlTrainWatchTimer); _mlTrainWatchTimer = null; }
  _mlTrainWatchTick();
};

// 全局：刷新状态栏许可证信息（启动时、导入成功后调用）
window.refreshLicenseStatus = async function() {
  var el = document.getElementById('statusLicense');
  if (!el) return;
  // 问题#17：底部状态栏版本号后显示当前实际被授权方
  // 正式产品显示版本由主进程统一提供；技术包 SemVer 仅用于升级协议。
  var verEl = document.getElementById('statusVersion');
  var verStr = window._appVersion || 'V1.0.0';
  function setLicensee(name) {
    if (!verEl) return;
    verEl.textContent = name ? (verStr + t(' · 授权：') + name) : verStr;
  }
  try {
    var s = await window.api.license.getStatus();
    if (s && s.valid && s.tier) {
      var tierMap = { standard: '标准版', enterprise: '企业版', flagship: '旗舰版' };
      var tierLabel = t(tierMap[s.tier]) || s.tier;
      var expiry = (s.expires_at || '').slice(0, 10);
      var days   = s.days_remaining;
      var daysStr = days != null ? (days > 30 ? t('剩 ') + days + t(' 天') : days > 0 ? (icon('alert',{size:13,color:'var(--warning)'}) + ' ' + t('剩 ') + days + t(' 天')) : t('宽限期')) : '';
      el.innerHTML = escapeHtml(tierLabel + (expiry ? ' · ' + expiry : '')) + (daysStr ? ' (' + daysStr + ')' : '');
      el.style.color = days != null && days <= 30 ? 'var(--warning,var(--color-legacy-f59e0b))' : 'var(--success,var(--color-legacy-10b981))';
      setLicensee(s.licensee || '');
    } else if (s && s.in_grace_period) {
      el.innerHTML = icon('alert',{size:13,color:'var(--warning)'}) + ' ' + t('宽限期'); el.style.color = 'var(--warning,var(--color-legacy-f59e0b))';
      setLicensee(s.licensee || '');
    } else {
      el.textContent = t('未激活'); el.style.color = '';
      setLicensee('');
    }
  } catch (e) { el.textContent = t('未激活'); el.style.color = ''; setLicensee(''); }
};


// W-33：全局当前用户状态（登录后设置，注销时清除）
var currentUserInfo = null; // { id, username, display_name, role }

// H6：训练沙箱模式——读取主进程状态，切换全页常驻横幅并暴露全局标志供各页面查询
// （如任务中心外发弹窗据此置灰离线导出）。进程级状态，与登录无关。
window._sandboxActive = false;
window.applySandboxBanner = async function() {
  try {
    var r = await window.api.sandbox.getStatus();
    var active = !!(r && r.ok && r.data && r.data.active);
    window._sandboxActive = active;
    if (typeof window.refreshStatusBar === 'function') window.refreshStatusBar();
    if (active) document.body.classList.add('sandbox-active');
    else document.body.classList.remove('sandbox-active');
    // 沙盘培训左侧入口只在沙箱模式显示；同时重新计算分组标题可见性。
    if (typeof applyRoleVisibility === 'function') applyRoleVisibility();
  } catch (_e) { /* 主进程未就绪或异常时按非沙箱处理，不影响主流程 */ }
};

// 运行模式仍由主进程启动取值 + 推送订阅维护，用于侧栏模式门。
// 函数名保留以兼容既有调用；顶部运行状态条已移除，不再渲染重复徽标。
window.applyRuntimeModeBadge = function(mode) {
  window._runtimeMode = mode || 'DEVELOPMENT'; // E4a：侧栏模式感知收敛读此全局值
  if (typeof window.applyTrainingCenterModeGate === 'function') window.applyTrainingCenterModeGate();
};

// E4a：沙盘培训侧栏项模式感知收敛——PRODUCTION（正式数据证据模式）下置灰 + 悬停说明，
// 不做隐藏（隐藏会重现"菜单又没了"的历史困惑，见记忆 license-feature-list-must-cover-all-keys）。
// 注：本闸叠加在既有 H6 训练沙箱硬闸（window._sandboxActive，见 applySandboxBanner/switchPage）之上，
// 互不替代——H6 闸决定"能否进入"，本闸只是同一入口在 PRODUCTION 语境下的视觉/交互降级表达。
window.applyTrainingCenterModeGate = function() {
  var item = document.getElementById('navTrainingCenter');
  if (!item) return;
  var restricted = window._runtimeMode === 'PRODUCTION';
  item.classList.toggle('nav-item-mode-restricted', restricted);
  if (restricted) {
    item.setAttribute('title', t('正式数据模式下不可用'));
    item.setAttribute('data-i18n-title', '正式数据模式下不可用');
  } else {
    item.removeAttribute('title');
    item.removeAttribute('data-i18n-title');
  }
};
// 启动取一次 + 订阅 onRuntimeModeChanged 推送即可，禁止轮询（切换成功主进程即时广播）。
window.initRuntimeStatusBar = async function() {
  try {
    var r = await window.api.runtime.getMode();
    var data = (typeof window.gwUnwrap === 'function') ? window.gwUnwrap(r) : (r && r.data);
    window._appPackaged = !!(data && data.packaged);   // S1-6：首启向导据此判断许可证一步是否必需
    window.applyRuntimeModeBadge(data && data.mode);
    try { applyFeatureVisibility(); } catch (_fe) { /* 未登录 / DOM 未就绪时忽略：登录后 _refreshLicenseStatus 会再套用 */ }
  } catch (e) {
    // A2：取数失败必须降级显示，绝不阻塞页面渲染或抛出未捕获异常。
    window.applyRuntimeModeBadge('DEVELOPMENT');
  }
  try {
    if (window.api && typeof window.api.onRuntimeModeChanged === 'function') {
      window.api.onRuntimeModeChanged(function(payload) {
        window.applyRuntimeModeBadge(payload && payload.mode);
        try { applyFeatureVisibility(); } catch (_fe) { /* 同上 */ }
      });
    }
  } catch (e) { /* 订阅失败不影响主流程，状态条保持启动时取到的静态徽标 */ }
};

async function initAuth() {
  try {
    var overlay = document.getElementById('authOverlay');
    var title   = document.getElementById('authTitle');
    var desc    = document.getElementById('authDesc');
    var btn     = document.getElementById('authSubmitBtn');
    var loginForm = document.getElementById('authLoginForm');
    var initForm  = document.getElementById('authInitForm');

    var hasUsers = await window.api.auth.hasUsers();

    // ── 【关键修复·登录后遮罩复现】V6.7 K15 ──────────────────────────────
    //
    // `initAuth()` 由 DOMContentLoaded 触发，而 `hasUsers()` 是异步的。若用户在它返回
    // 之前就提交了登录（自动化脚本必然如此，真人手快或机器慢时同样发生），
    // 这段回调会在**登录成功之后**执行，把已经收起的登录遮罩重新设回 display:flex，
    // 于是：后端认证通过、审计写了 LOGIN_SUCCESS、界面也渲染好了，
    // 但登录框一直盖在上面不消失——用户看到的是"密码明明对了却进不去"，
    // 且**没有任何错误提示**（errEl 是空的），只能杀进程重来。
    //
    // 真机取证（拦截 style.display 写入抓调用栈）：
    //   [0] display=none  at window.submitAuth (app.js:2442)
    //   [1] display=flex  at initAuth          (app.js:2266)
    //
    // 这是竞态的教科书形态：**异步回调回来后没有重新检查前提是否仍然成立**。
    // 有害的顺序只有"submitAuth 设 none 在前、本函数设 flex 在后"这一种，
    // 而那一刻 `currentUserInfo` 必然已被赋值（隐藏那行就写在它之后），
    // 所以检查它足以覆盖全部有害情形。
    //
    // 为什么此前一直没暴露：库越大 `hasUsers()` 越慢，竞态窗口越宽。
    // 首客验收重导工艺包后库变大，它就从偶发变成了必现。
    if (currentUserInfo) return;

    if (hasUsers) {
      // 正常登录模式
      overlay.style.display = 'flex';
      if (loginForm) loginForm.style.display = 'block';
      if (initForm)  initForm.style.display  = 'none';
      title.textContent = t('登录');
      desc.textContent  = t('请输入用户名和密码');
      btn.textContent   = t('登录');
      setTimeout(function() {
        // K15：回调可能晚到，此时用户也许正在输密码——只有焦点还没落进遮罩里才代为聚焦，
        // 否则会把光标从密码框拽回用户名框，表现为"打着字突然跳格"。
        var u = document.getElementById('authUsername');
        if (!u) return;
        var active = document.activeElement;
        if (active && overlay.contains(active) && active !== document.body) return;
        u.focus();
      }, 100);
    } else {
      // 首次安装：创建管理员
      overlay.style.display = 'flex';
      if (loginForm) loginForm.style.display = 'none';
      if (initForm)  initForm.style.display  = 'block';
      title.textContent = t('初始化系统');
      desc.textContent  = t('首次使用，请创建管理员账户');
      btn.textContent   = t('创建并登录');
      setTimeout(function() {
        var d = document.getElementById('initDisplayName');
        if (d) d.focus();
      }, 100);
    }
    trapFocus(overlay);
  } catch (e) {
    console.error('initAuth error:', e);
  }
}

var _appLockActive = false; // 重入守卫：防止 lockApp 被回环/重复触发（见下）
window.lockApp = function() {
  // ── 【关键修复·锁屏回环】──────────────────────────────────────────────
  // lockApp() 会调 window.api.auth.lock()（IPC）。主进程 auth:lock 处理器会回发
  // 'app:lock' 事件，渲染进程的 onLockApp 监听器收到后又调 lockApp() → 再调
  // auth.lock() → 再回发 app:lock …… 形成无限回环。每隔一个 IPC round-trip 就重跑
  // 一次 lockApp（重置 trapFocus/重新聚焦/切 inert），把用户正在输入的焦点反复打断，
  // 表现为登录框「光标在闪但打不进字」。此守卫使回环中的二次 lockApp 成为 no-op；
  // 登录成功时（submitAuth）复位，空闲超时锁屏路径（主进程主动发 app:lock）仍可正常锁一次。
  if (_appLockActive) return;
  _appLockActive = true;

  _navSeq++;
  _pageSession++;
  _pageVisit = null;
  if (typeof window.closeCommandPalette === 'function') window.closeCommandPalette();
  window._currentDecisionTaskId = null;
  window._currentDecisionRecs = [];
  window._decisionBestModel = null;
  _pageStateCache = {};
  clearTimeout(_taskFilterTimer);
  taskListData = [];
  taskListFilter = { keyword: '', task_type: '', task_status: '', task_statuses: null, stageLabel: '', page: 1, pageSize: 20, total: 0 };
  currentUserInfo = null;
  _adminUnlocked = false;  // 安全：登出后再次进入「系统设置/许可证」须重新验证密码
  try { window.api.auth.lock().catch(function() { /* 忽略非关键回退异常 */ }); } catch (e) { /* 忽略非关键回退异常 */ }
  // 侧边栏用户栏：收起 popover 并隐藏（_updateUserBadge 判空 currentUserInfo 后自动隐藏）
  try { if (typeof window.closeUserBarPopover === 'function') window.closeUserBarPopover(); } catch (e) { /* 忽略非关键回退异常 */ }
  try { _updateUserBadge(); } catch (e) { /* 忽略非关键回退异常 */ }

  // ── 健壮性清理：清除任何会让登录框无法交互的残留 UI 状态 ──
  // 根因：原生 <dialog>.showModal() 处于 Top Layer 时，会让 dialog 之外的一切
  // （包括 body 级的 authOverlay）变为 inert/不可交互。若登出时仍有未关闭的弹窗
  // 或遗留的 #app inert / 未释放的焦点陷阱，登录框就会“显示但无法输入”。
  // 0) 【关键修复·僵尸焦点】用户点「退出登录」（现位于侧边栏用户栏 popover 内）时焦点落在该按钮上；
  //    紧接着 trapFocus 给 #app 加 inert，按钮连同焦点一起被困在 inert 子树里。
  //    Chromium 在“焦点元素位于 inert 内”这种 limbo 态下，后续点击/ focus() 无法把
  //    焦点真正交给 authUsername —— 表现为“光标在闪但打不进字”。故必须在加 inert 前，
  //    兜底 blur 任何 #app 内的活动元素（popover 本身已在上方 closeUserBarPopover 收起）。
  try {
    var _ae = document.activeElement;
    var _appEl0 = document.getElementById('app');
    if (_ae && _ae !== document.body && _appEl0 && _appEl0.contains(_ae) && typeof _ae.blur === 'function') {
      _ae.blur();
    }
  } catch (e) { /* 忽略非关键回退异常 */ }
  if (document.getElementById('globalModal')) closeModal();
  // 1) 强制关闭并移除所有仍打开的原生 <dialog>（globalModal 等）
  try {
    var openDialogs = document.querySelectorAll('dialog[open]');
    for (var di = 0; di < openDialogs.length; di++) {
      var dlg = openDialogs[di];
      try { dlg.close(); } catch (e) { /* 忽略非关键回退异常 */ }
      if (dlg.parentNode) dlg.parentNode.removeChild(dlg);
    }
  } catch (e) { /* 忽略非关键回退异常 */ }
  // 2) 释放焦点陷阱并硬复位其内部状态（防止 releaseFocusTrap 早退导致残留）
  try { releaseFocusTrap(); } catch (e) { /* 忽略非关键回退异常 */ }
  _focusTrapEl = null;
  _focusTrapLastEl = null;
  // 2b) 移除“任何”元素上残留的 inert（不止 #app）——top-layer dialog 关闭后仍可能有遗留
  try {
    var inertEls = document.querySelectorAll('[inert]');
    for (var ii = 0; ii < inertEls.length; ii++) inertEls[ii].removeAttribute('inert');
  } catch (e) { /* 忽略非关键回退异常 */ }
  // 2c) 关闭仍可能挂在 DOM 里的自定义抽屉/遮罩（如任务数据编辑页的图谱导入抽屉），
  //     这些 backdrop 若 pointer-events:auto 会拦截登录框交互
  try {
    var bd = document.getElementById('editorImportBackdrop');
    if (bd) { bd.style.opacity = '0'; bd.style.pointerEvents = 'none'; }
    var dw = document.getElementById('editorImportDrawer');
    if (dw) dw.style.transform = 'translateX(100%)';
  } catch (e) { /* 忽略非关键回退异常 */ }
  // 2d) 兜底复位 body 上可能被弹窗设置的滚动/指针锁定
  try { document.body.style.overflow = ''; document.body.style.pointerEvents = ''; } catch (e) { /* 忽略非关键回退异常 */ }
  // 2e) 清除任务数据编辑器全屏 class（否则 editor-fullscreen 样式规则覆盖 authOverlay 内 input 交互）
  try { var appEl2 = document.getElementById('app'); if (appEl2) appEl2.classList.remove('editor-fullscreen'); } catch (e) { /* 忽略非关键回退异常 */ }
  // 3) 隐藏可能仍在显示的启动动画遮罩
  var so = document.getElementById('startupOverlay');
  if (so) { so.style.display = 'none'; so.classList.remove('startup-visible', 'startup-fadeout'); }

  var overlay = document.getElementById('authOverlay');
  var loginForm = document.getElementById('authLoginForm');
  var initForm  = document.getElementById('authInitForm');
  if (overlay) overlay.style.display = 'flex';
  if (loginForm) loginForm.style.display = 'block';
  if (initForm)  initForm.style.display  = 'none';
  var titleEl = document.getElementById('authTitle');     if (titleEl) titleEl.textContent = t('登录');
  var descEl  = document.getElementById('authDesc');      if (descEl)  descEl.textContent  = t('请输入用户名和密码');
  var subBtn  = document.getElementById('authSubmitBtn'); if (subBtn)  subBtn.textContent  = t('登录');
  var u = document.getElementById('authUsername');
  var p = document.getElementById('authPassword');
  if (u) u.value = '';
  if (p) p.value = '';
  var errEl = document.getElementById('authError'); if (errEl) errEl.style.display = 'none';
  if (overlay) trapFocus(overlay);
  // 确定性聚焦用户名输入框（不依赖 trapFocus 的 50ms 通用首元素聚焦，避免竞态导致“光标闪但无法输入”）
  setTimeout(function() { var uu = document.getElementById('authUsername'); if (uu) { try { uu.focus(); } catch (e) { /* 忽略非关键回退异常 */ } } }, 60);
};

// W-33：登录/初始化统一入口
window.submitAuth = async function() {
  var errEl = document.getElementById('authError');
  errEl.style.display = 'none';

  var initForm = document.getElementById('authInitForm');
  var isInitMode = initForm && initForm.style.display !== 'none';

  try {
    if (isInitMode) {
      // 初始化管理员账户
      var displayName = (document.getElementById('initDisplayName') || {}).value;
      var username    = (document.getElementById('initUsername')    || {}).value;
      var pwd1        = (document.getElementById('initPassword')    || {}).value;
      var pwd2        = (document.getElementById('initPasswordConfirm') || {}).value;
      if (!displayName || !username || !pwd1) { errEl.textContent = t('请填写所有字段'); errEl.style.display = 'block'; return; }
      if (pwd1 !== pwd2) { errEl.textContent = t('两次密码不一致'); errEl.style.display = 'block'; return; }
      var res = await window.api.auth.createInitialAdmin({ username: username, displayName: displayName, password: pwd1 });
      if (!res || res.ok === false) { errEl.textContent = t((res && res.errorMsg) || t('创建失败')); errEl.style.display = 'block'; return; }
      currentUserInfo = res.data;
    } else {
      // 正常登录
      var uname = (document.getElementById('authUsername') || {}).value;
      var upwd  = (document.getElementById('authPassword') || {}).value;
      if (!uname || !upwd) { errEl.textContent = t('请输入用户名和密码'); errEl.style.display = 'block'; return; }
      var res = await window.api.auth.login(uname, upwd);
      if (!res || res.ok === false) { errEl.textContent = t((res && res.errorMsg) || t('用户名或密码错误')); errEl.style.display = 'block'; return; }
      currentUserInfo = res.data;
    }

    var loginActor = currentUserInfo;
    var loginSeq = ++_navSeq;
    var session = ++_pageSession;
    _pageVisit = null;
    // V6.7 B1：登录成功后必须重读一次界面偏好。
    // 冷启动那一次跑在登录之前，`listPreferences` 被鉴权挡下、什么都没应用（见 applyStoredSettings
    // 的早退分支）；不在这里补，主题/语言/字号/密度/路由/侧边栏六项就永远停在预判脚本的猜测值上。
    try { await applyStoredSettings(true); } catch (_e) { /* 偏好恢复失败绝不阻断登录 */ }

    if (!currentUserInfo || !loginActor || loginActor.id !== currentUserInfo.id || session !== _pageSession) return;
    loginActor = currentUserInfo;
    // 登录成功：同步 currentOperatorName，更新顶栏
    if (currentUserInfo) {
      _appLockActive = false; // 复位锁屏重入守卫，允许下次登出再次锁屏
      currentOperatorName = currentUserInfo.display_name;
      // 更新侧边栏用户栏显示
      _updateUserBadge();
      // 角色分层：按 admin/operator 显隐配置类导航
      applyRoleVisibility();
      _refreshLicenseStatus(); // G1：异步刷新许可证缓存 + applyFeatureVisibility
      // 上一账号停留在配置页时，仍立即转到操作员安全页；后续恢复不再重复挂载。
      if (!isPageAllowedForCurrentRole(currentPage)) switchPage('page-task-center');
    }

    // 显示启动动画
    var _so = document.getElementById('startupOverlay');
    if (_so) {
      _so.style.transition = 'none';
      _so.style.display = 'flex';
      _so.style.opacity = '1';
      _so.classList.add('startup-visible');
      void _so.offsetWidth;
      _so.style.transition = '';
    }
    releaseFocusTrap();
    document.getElementById('authOverlay').style.display = 'none';
    errEl.style.display = 'none';
    // W6：孤儿库不 brick 登录，但必须醒目标明只读修复态并给出报告/备份入口。
    setTimeout(async function() {
      try {
        var modeRes = await window.api.integrity.getRepairMode();
        var mode = gwUnwrap(modeRes, null);
        if (!mode || !mode.active) return;
        var reportRes = await window.api.integrity.orphanReport(50);
        var reportData = gwUnwrap(reportRes, null);
        var markdown = reportData && reportData.markdown ? reportData.markdown : t('完整性报告读取失败');
        var body = '<div style="color:var(--danger);font-weight:700;margin-bottom:10px">' + t('数据库已进入只读修复模式，新决策与高风险写入已阻断。') + '</div>' +
          '<pre style="max-height:52vh;overflow:auto;white-space:pre-wrap;padding:12px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px">' + escapeHtml(markdown) + '</pre>';
        var footer = '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>' +
          '<button class="btn btn-primary" ' + gwAction('app.gotoSettings') + '>' + t('前往备份与恢复') + '</button>';
        showModal(t('数据库完整性修复模式'), body, footer, false);
      } catch (e) { showToast(t('完整性报告读取失败'), 'error'); }
    }, 300);
    // 一次性读取正式产品显示版本，供状态栏动态显示。
    try { window._appVersion = await window.api.app.getDisplayVersion(); } catch (e) { /* 回退默认 */ }
    // 方案B：用 DB units 主表水合录入单位下拉（含行业包自带单位族）；失败保留硬编码 fallback
    await _hydrateUnitOptions();
    refreshLicenseStatus();
    refreshStatusBar();
    if (typeof window.initRuntimeStatusBar === 'function') window.initRuntimeStatusBar(); // V6.0 A2：登录后取真值 + 建立订阅（冷启动时登录门可能挡掉 getMode，登录后须补取一次）
    if (window.refreshAttentionBadge) window.refreshAttentionBadge(); // B1：登录后初次点亮发现徽标
    window.startRuntimeStatusPolling(); // 问题#3：启动 ML/外部模型状态轮询
    window.startMlTrainingWatch();       // 全局训练进度芯片：捕获已在跑/后续发起的训练
    // U26/U27：恢复页面必须统一经过 switchPage 鉴权；敏感页永不自动恢复，
    // 沙箱启动固定落任务中心，避免克隆的 ui_last_page 绕过管理员二次验证。
    var restoreTarget = await window.gwSafePageRestore.resolve({
      fallback: 'page-task-center',
      getSandboxStatus: function() { return window.api.sandbox.getStatus(); },
      restoreLastPage: function() { return window._restoreLastPage(); },
      isSafe: function(pageId) {
        // 已下线页 id（本地偏好残留）容器已不存在 → 判定不安全，回退默认页，杜绝白屏。
        return !!document.getElementById(pageId) &&
          ADMIN_PAGES.indexOf(pageId) === -1 && pageId !== 'page-training-center' &&
          isPageAllowedForCurrentRole(pageId);
      },
      onError: function(stage, error) { console.warn('[login] 安全页面恢复失败：' + stage, error); }
    });
    // 登录直达也走同一门卫、运行时与首绘。等待期间若已有新导航，不再抢回页面。
    if (loginActor !== currentUserInfo) return;
    try {
      if (loginSeq === _navSeq) switchPage(restoreTarget);
    } catch (_re) {
      console.error('[login] 首屏渲染失败（不阻断登录）:', _re);
      if (typeof showToast === 'function') showToast(t('首屏渲染失败，请切换页面重试'), 'error');
    }
    runStartupAnimation();
    // U1：首启向导（库内无用户任务的 admin 首次登录时自动弹出，静默失败不阻断登录）
    if (typeof window.onboardingMaybeAutoShow === 'function') {
      setTimeout(function () { window.onboardingMaybeAutoShow(); }, 900);
    }
  } catch (e) {
    // 兜底：登录后段任何未预料的异常都必须先收掉启动遮罩，绝不留下无法操作的界面。
    // authOverlay 此时可能已隐藏 → errEl 用户看不见，必须同时用 toast 兜住。
    try {
      var _so2 = document.getElementById('startupOverlay');
      if (_so2 && getComputedStyle(_so2).display !== 'none') {
        _so2.style.display = 'none';
        _so2.classList.remove('startup-visible', 'startup-fadeout');
      }
    } catch (_ignored) { /* 收遮罩失败不应再抛 */ }
    var _msg = (e && e.message) || t('操作失败');
    errEl.textContent = _msg;
    errEl.style.display = 'block';
    var _authOv = document.getElementById('authOverlay');
    if (typeof showToast === 'function' && _authOv && getComputedStyle(_authOv).display === 'none') {
      showToast(_msg, 'error');
    }
  }
};

// 更新侧边栏底部用户栏（登录成功 / 会话恢复 / 登出后都会调用；未登录时整栏隐藏）
function _updateUserBadge() {
  var bar = document.getElementById('sidebarUserBar');
  if (!bar) return;
  if (!currentUserInfo) { bar.style.display = 'none'; return; }
  var roleLabel = window.t(currentUserInfo.role === 'admin' ? '管理员' : '操作员');
  var dn = String(currentUserInfo.display_name || currentUserInfo.username || '');
  bar.style.display = '';  // 交还给 CSS 的 flex 布局
  var avatar = document.getElementById('userBarAvatar');
  if (avatar) {
    avatar.textContent = dn.trim().charAt(0).toUpperCase();  // textContent 天然转义
    avatar.classList.toggle('is-admin', currentUserInfo.role === 'admin');
    avatar.title = dn + ' · ' + roleLabel;  // 折叠态仅剩头像时的原生 tooltip
  }
  var nameEl = document.getElementById('userBarName');
  if (nameEl) nameEl.textContent = dn;
  var roleEl = document.getElementById('userBarRoleBadge');
  if (roleEl) {
    roleEl.textContent = roleLabel;
    roleEl.classList.toggle('is-admin', currentUserInfo.role === 'admin');
  }
  var trigger = document.getElementById('userBarTrigger');
  if (trigger) trigger.title = dn + ' · ' + roleLabel;
}

// ── 侧边栏用户栏 popover（仿 displayMenuPopover 范式）─────────────────────────
function _buildUserBarPopoverHtml() {
  if (!currentUserInfo) return '';
  var roleLabel = window.t(currentUserInfo.role === 'admin' ? '管理员' : '操作员');
  function row(label, value) {
    return '<div class="ubp-row"><span class="ubp-label">' + label + '</span>' +
      '<span class="ubp-value">' + escapeHtml(value) + '</span></div>';
  }
  return row(t('用户名'), String(currentUserInfo.username || '')) +
    row(t('姓名'), String(currentUserInfo.display_name || '')) +
    row(t('角色'), roleLabel) +
    '<hr class="dmp-divider">' +
    '<button class="ubp-logout-btn" ' + gwAction('app.logout') + '>' +
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>' +
      t('退出登录') +
    '</button>';
}

window.toggleUserBarPopover = function(e) {
  if (e) e.stopPropagation();
  var pop = document.getElementById('userBarPopover');
  if (!pop || !currentUserInfo) return;
  var isOpen = pop.style.display !== 'none';
  if (isOpen) {
    pop.style.display = 'none';
  } else {
    pop.innerHTML = _buildUserBarPopoverHtml();
    pop.style.display = 'block';
  }
};

window.closeUserBarPopover = function() {
  var pop = document.getElementById('userBarPopover');
  if (pop) pop.style.display = 'none';
};

// 点击用户栏外区域时关闭 popover
document.addEventListener('click', function(e) {
  var pop = document.getElementById('userBarPopover');
  if (!pop || pop.style.display === 'none') return;
  var trigger = document.getElementById('userBarTrigger');
  if (!pop.contains(e.target) && (!trigger || !trigger.contains(e.target))) {
    window.closeUserBarPopover();
  }
});

window.toggleAuthPassword = function() {
  var input = document.getElementById('authPassword');
  input.type = input.type === 'password' ? 'text' : 'password';
};


// ── 虚拟列表（大数据量渲染优化）────────────────────────────────────────────────
/**
 * 在 container 内渲染一个只渲染可视区行的虚拟滚动列表。
 * 适用于单页内有数百行、但分页后依然较多的场景（如参数详情表）。
 *
 * @param {HTMLElement} container  - 设置了固定 height 和 overflow:auto 的容器
 * @param {Array}       items      - 完整数据数组
 * @param {number}      rowHeight  - 每行像素高度（须保持一致）
 * @param {Function}    renderItem - (item, index) => HTML字符串
 */
window.renderVirtualList = function(container, items, rowHeight, renderItem) {
  if (!container || !items) return;
  var total = items.length;
  var containerHeight = container.clientHeight || 400;
  var visibleCount = Math.ceil(containerHeight / rowHeight) + 4; // +4 上下各预渲染2行

  var inner = document.createElement('div');
  inner.style.position = 'relative';
  inner.style.height = (total * rowHeight) + 'px';
  container.innerHTML = '';
  container.appendChild(inner);

  function render(scrollTop) {
    var startIdx = Math.max(0, Math.floor(scrollTop / rowHeight) - 2);
    var endIdx   = Math.min(total, startIdx + visibleCount);
    var html = '';
    for (var i = startIdx; i < endIdx; i++) {
      html += '<div style="position:absolute;top:' + (i * rowHeight) + 'px;left:0;right:0;height:' + rowHeight + 'px">' +
        renderItem(items[i], i) + '</div>';
    }
    inner.innerHTML = html;
  }

  render(0);
  container.addEventListener('scroll', function() { render(container.scrollTop); });
};

// ── 主题 / 字号 / 操作员设置助手（顶栏按钮 & 启动时调用，须在核心中）──
// ── OS 颜色方案变化监听器（只在 theme=system 时启用）────────────────────────
var _systemThemeMediaQuery = null;
var _systemThemeListener  = null;

function _detachSystemThemeWatcher() {
  if (_systemThemeMediaQuery && _systemThemeListener) {
    try { _systemThemeMediaQuery.removeEventListener('change', _systemThemeListener); } catch (_e) {
      try { _systemThemeMediaQuery.removeListener(_systemThemeListener); } catch (_e2) { /* ignore */ }
    }
  }
  _systemThemeMediaQuery = null;
  _systemThemeListener  = null;
}

function applyTheme(theme) {
  // 若切换到非 system 主题，撤销 OS 监听
  if (theme !== 'system') _detachSystemThemeWatcher();

  if (theme === 'system') {
    // 跟随系统：读取当前 OS 偏好，递归应用真实主题
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    applyTheme(mq.matches ? 'dark' : 'light');

    // 注册 OS 变化监听（OS 切换深/浅时自动同步）
    _detachSystemThemeWatcher();   // 防重复
    _systemThemeMediaQuery = mq;
    _systemThemeListener = function(e) {
      // 只在当前存储主题仍为 system 时响应（用户可能已手动切换）
      applyTheme(e.matches ? 'dark' : 'light');
    };
    try { mq.addEventListener('change', _systemThemeListener); } catch (_e) {
      try { mq.addListener(_systemThemeListener); } catch (_e2) { /* ignore */ }
    }
    return;
  }

  document.body.classList.toggle('light-theme',     theme === 'light');
  document.body.classList.toggle('eye-care-theme',  false);   // 彻底关闭绿色主题（向后兼容 CSS 保留）

  // 工艺图节点/画布色是建图时按主题烘焙的具体值（X6 SVG 不认 var()），切主题后即时重着色
  if (typeof window.pgOnThemeChange === 'function') { try { window.pgOnThemeChange(); } catch (e) { /* ignore */ } }

  updateDisplayMenuState();
}

// #26②：工作区底纹功能已移除（鸡肋 + 主题不兼容，2026-06-25 决断删除）。

function applyFontSize(size) {
  document.body.style.zoom = '';  // 清除旧的 zoom（如有残留）
  document.body.setAttribute('data-font-size', size || 'normal');
  updateDisplayMenuState();
}

// S2（V8）密度模式：comfortable（默认/舒适）/ compact（紧凑）。挂 body data-density，CSS 重映射间距/控件高。
function applyDensity(density) {
  document.body.setAttribute('data-density', density === 'compact' ? 'compact' : 'comfortable');
}
window.applyDensity = applyDensity;
window.setDensity = function(density) {
  var d = density === 'compact' ? 'compact' : 'comfortable';
  applyDensity(d);
  try { saveSetting('density', d); } catch (e) { /* 持久化失败不阻断即时生效 */ }
};

// ── V6.7 B1：偏好恢复的失败必须是「什么都不做」，不能是「按默认值覆写权威值」 ──
// 修复前的链路（2026-09-12 真机 + 实机 localStorage 双向坐实）：
//   ① page-settings.js 的 DOMContentLoaded 在**登录之前**调本函数；
//   ② `settingsControl:listPreferences` 第一行是 ctx.requireAuth() → 未登录必返回 {ok:false,…}；
//   ③ 旧兜底 `(sResult || {})` 落到**错误对象本身**（不是空对象），s.theme 为 undefined；
//   ④ 于是按 'dark' 走，并且**把 localStorage.__theme_hint 覆写成 'dark'**，
//      把用户上次选的浅色提示抹掉；`__lang_hint` 同理被无条件写成 'zh'（英文用户被打回中文）。
//   ⑤ submitAuth() 登录成功后**从不重读偏好**，于是主题/语言/字号/密度/侧边栏六项全部失效。
// 实机 LevelDB 里 __theme_hint 的写入序列因此呈严格 dark→light→dark→light 交替。
// 现在：读不到权威偏好就**原样保留冷启动预判脚本已经应用的外观**，一个字节都不回写。
function _prefsFromResult(sResult) {
  if (sResult && sResult.ok === true && sResult.data && typeof sResult.data === 'object') return sResult.data;
  if (sResult && sResult.ok === false) return null;                 // 明确失败：调用方必须走降级分支
  if (sResult && typeof sResult === 'object' && !('ok' in sResult)) return sResult; // 旧式裸对象 handler
  return null;
}

async function applyStoredSettings(afterLogin) {
  var actor = currentUserInfo;
  try {
    var sResult = await window.api.settingsControl.listPreferences();
    if (currentUserInfo !== actor) return false;
    var s = _prefsFromResult(sResult);
    if (!s) {
      // 未登录（冷启动首屏）或 IPC 失败：保持预判脚本的外观，等 submitAuth() 成功后再调一次本函数。
      // 绝不在这里 applyTheme(默认) / 写 localStorage —— 那正是"每次启动把权威值抹掉"的根因。
      if (sResult && sResult.ok === false && sResult.errorCode && sResult.errorCode !== 'INVALID_PARAM') {
        console.warn('[prefs] 读取界面偏好失败，保持当前外观：' + (sResult.errorCode || '') + ' ' + (sResult.errorMsg || ''));
      }
      return false;
    }
    if (s) {
      // 存量迁移：eye-care 已废弃，自动降级为 dark（不回写存储，下次手动设置时覆盖）
      var storedTheme = s.theme || 'dark';
      if (storedTheme === 'eye-care') storedTheme = 'dark';
      applyTheme(storedTheme);
      // 冷启动防闪：把权威主题同步回 localStorage hint，保证下次启动 index.html 预判脚本判断正确。
      // 只有在**确实拿到了权威偏好**时才写（见上方早退分支）。
      try { localStorage.setItem('__theme_hint', storedTheme); } catch (_e) { /* ignore */ }
      // i18n：以 app_settings.ui_language 为权威值同步语言（localStorage hint 已在 i18n.js 冷启动预读）
      try {
        var storedLang = (s.ui_language === 'en') ? 'en' : 'zh';
        window.__lang = storedLang;
        try { localStorage.setItem('__lang_hint', storedLang); } catch (_e) { /* 忽略非关键回退异常 */ }
        if (typeof applyStaticI18n === 'function') applyStaticI18n();
        if (typeof updateLangToggleLabel === 'function') updateLangToggleLabel();
        if (typeof refreshTopbarTitles === 'function') refreshTopbarTitles();
      } catch (_e) { /* ignore */ }
      // W-33：尝试恢复已登录用户状态（刷新页面时保持登录）
      try {
        var cuRes = await window.api.auth.getCurrentUser();
        if (currentUserInfo !== actor) return false;
        if (cuRes && cuRes.ok && cuRes.data) {
          currentUserInfo = cuRes.data;
          currentOperatorName = cuRes.data.display_name;
          _updateUserBadge();
          // 角色分层：刷新/恢复登录态后同样按角色显隐导航
          applyRoleVisibility();
          _refreshLicenseStatus(); // G1：异步刷新许可证缓存 + applyFeatureVisibility
          if (!afterLogin && !isPageAllowedForCurrentRole(currentPage)) switchPage('page-task-center');
        }
      } catch (_e) { /* 未登录，忽略 */ }
      applyFontSize(s.font_size || 'normal');
      applyDensity(s.density || 'comfortable'); // S2：恢复密度偏好
      if (typeof window.applySandboxBanner === 'function') await window.applySandboxBanner(); // H6：横幅与沙箱专属导航须在首屏前就绪
      if (typeof window.initRuntimeStatusBar === 'function') window.initRuntimeStatusBar(); // V6.0 A2：顶部状态条模式徽标（不阻塞：内部已 try/catch 降级）
      if (s.operator_name) currentOperatorName = s.operator_name;
      // Phase 8：立即以旧 network_mode 为初始值更新侧边栏（同步，不依赖 IPC）
      applyNetworkMode(s.network_mode || 'online');
      // 异步从编排器读取更精确的路由策略（有超时兜底，失败不影响初始化）
      (async function _updateRoutingMode() {
        try {
          if (!window.api.orchestrator) return;
          var rs = await Promise.race([
            window.api.orchestrator.getStatus(),
            new Promise(function(_, rej) { setTimeout(function() { rej(new Error('timeout')); }, 3000); })
          ]);
          var rd = gwUnwrap(rs, null);
          if (rd && rd.effective_policy) {
            applyRoutingMode(rd.effective_policy, !!rd.local_available);
          }
        } catch (_e) { /* 超时或失败时保留已有显示，不报错 */ }
      })();
      // 日期格式
      if (s.date_format) currentDateFormat = s.date_format;
      // 每页条数
      if (s.page_size) {
        var ps = parseInt(s.page_size) || 20;
        taskListFilter.pageSize = ps;
        if (typeof _feedbackFilter !== 'undefined') _feedbackFilter.pageSize = ps;
      }
      // V6.7 B1：侧边栏折叠与上面几项同属"界面偏好"，必须走同一个恢复入口、同一个时机。
      try { await restoreSidebarState(); } catch (_e) { /* 不阻断其余偏好 */ }
      return true;
    }
  } catch (e) { console.warn('[prefs] 应用界面偏好时异常（保持当前外观）：' + ((e && e.message) || e)); }
  return false;
}
window.applyStoredSettings = applyStoredSettings;

// ── Phase 8 统一路由模式（替代旧的 online/offline 二元切换）────────────────────
// 2026-06-09：运行模式收紧到任务级——本顶栏开关现仅作为"未锁定任务"的全局默认值，
// 已在创建时锁定运行策略的任务（analysis_tasks.forced_routing_policy 非空）不受此开关影响，
// 从根本上避免"切换全局开关后敏感任务被意外改变数据外发路径"的安全隐患。
var _ROUTING_META = {
  cloud_only: { cls: 'routing-cloud', icon: 'cloud',   label: t('云端'),  shortLabel: t('纯云端'),  tip: t('AI 路由全局默认：纯云端（仅影响未锁定运行模式的任务，点击切换）') },
  local_only:  { cls: 'routing-local', icon: 'monitor', label: t('本地'),  shortLabel: t('纯本地'),  tip: t('AI 路由全局默认：纯本地，断网可用（仅影响未锁定运行模式的任务，点击切换）') },
  hybrid:      { cls: 'routing-hybrid',icon: 'shuffle', label: t('混合'),  shortLabel: t('混合'),    tip: t('AI 路由全局默认：混合，本地优先难题升级云端（仅影响未锁定运行模式的任务，点击切换）') },
};

// #12/#22：任务未读小红点（流转到新中心未点开）。返回 <span> 串供任务编码前缀；
// 参数为任务对象（可能在遮蔽 t 的 forEach 内调用，故内部用 window.t）。
window.unreadDotHtml = function(task) {
  if (!task || !task.unread) return '';
  return '<span title="' + escapeHtml(window.t('未读 · 新流转到此，点开后消失')) + '" ' +
    'style="display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--accent);' +
    'margin-right:6px;vertical-align:middle;flex-shrink:0"></span>';
};

// 运行模式标签（决策分析中心 / 反馈结果中心列表复用，与任务中心口径一致）
// 返回纯 <span>' + t(' 标签（不含 ') + '<td>），调用方自行包裹单元格。
window.routingModeTagHtml = function(t) {
  var routingMode = t.routing_mode || 'cloud_only';
  // 注：参数 t 遮蔽全局翻译函数，标签翻译用 window.t()
  var routingLabel = routingMode === 'cloud_only' ? window.t('云端脱敏') : (routingMode === 'local_only' ? window.t('本地原始') : window.t('混合路由'));
  var routingTagClass = routingMode === 'cloud_only' ? 'tag-cloud' : (routingMode === 'local_only' ? 'tag-local' : 'tag-hybrid');
  var lockTitle = routingMode + (t.forced_routing_policy ? window.t('（已锁定为 {p}，不受全局设置影响）', { p: t.forced_routing_policy }) : window.t('（跟随全局默认）'));
  var lockBadge = t.forced_routing_policy ? ' <span title="' + window.t('本任务已锁定运行模式') + '" style="opacity:.75">' + icon('lock', { size: 12 }) + '</span>' : '';
  return '<span class="gw-tag ' + routingTagClass + '" title="' + escapeHtml(lockTitle) + '"><span class="dot"></span>' + routingLabel + lockBadge + '</span>';
};

// ═══════════════════════════════════════════════════════════════════════════
// 问题#6/#7/#12：统一单位枚举 + 编码自动生成（批次 B 基础设施）
// ═══════════════════════════════════════════════════════════════════════════
// 统一单位枚举（单一事实来源）——按物理量分组，所有手填单位处改为下拉选择
window.UNIT_OPTIONS = [
  { group: t('温度'), units: ['℃', 'K', '°F'] },
  { group: t('压力'), units: ['MPa', 'kPa', 'Pa', 'bar', 'atm', 'mmHg'] },
  { group: t('流量'), units: ['t/h', 'kg/h', 'kg/s', 'm³/h', 'L/min', 'Nm³/h'] },
  { group: t('质量/比例'), units: ['%', 'ppm', 'ppb', 'wt%', 'mol%'] },
  { group: t('质量/重量'), units: ['kg', 't', 'g', 'mg'] },
  { group: t('密度'), units: ['kg/m³', 'g/cm³', 'g/mL'] },
  { group: t('长度/尺寸'), units: ['m', 'cm', 'mm', 'μm', 'nm'] },
  { group: t('时间'), units: ['h', 'min', 's', 'd'] },
  { group: t('黏度'), units: ['mPa·s', 'cP'] },
  { group: t('能量'), units: ['kJ', 'kJ/kg', 'kJ/mol', 'kcal', 'kcal/mol', 'MJ', 'GJ'] },
  { group: t('功率'), units: ['kW', 'MW', 'kW·h', 'MWh'] },
  { group: t('电/信号'), units: ['A', 'V', 'mA', 'mV'] },
  { group: t('体积'), units: ['m³', 'L', 'mL', 'cm³'] },
  { group: t('面积'), units: ['m²', 'cm²', 'mm²'] },
  { group: t('其他'), units: ['pH', 'S/m', 'rpm', 'Hz', 'mol/L'] },
];

// 方案B：登录后用 DB units 主表覆盖 window.UNIT_OPTIONS（含行业包自带单位族）。
// 失败（IPC 异常 / 表空）则保留上方硬编码常量做离线 fallback，零回归。
// unitSelectHtml 保持同步读 window.UNIT_OPTIONS，无需改签名；水合在登录后、首屏渲染前完成。
async function _hydrateUnitOptions() {
  try {
    var r = await window.api.unit.listForSelect();
    if (r && r.ok && Array.isArray(r.data) && r.data.length) {
      var tr = (typeof window.t === 'function') ? window.t : function(s) { return s; };
      window.UNIT_OPTIONS = r.data.map(function(g) {
        // group_label 为中文 gettext key（温度/压力…已在 en.js），翻译后供 optgroup 显示
        return { group: tr(g.group_label), units: (g.units || []).map(function(u) { return u.display_label; }) };
      });
    }
  } catch (e) { /* 保留硬编码 fallback */ }
}
window._hydrateUnitOptions = _hydrateUnitOptions;

// 生成单位下拉 <select> 的 HTML。current 为当前值（不在枚举内时作为「其他」选项保留，零回归）。
window.unitSelectHtml = function(id, current, attrs) {
  current = current || '';
  var inList = false;
  var groupsHtml = window.UNIT_OPTIONS.map(function(g) {
    var opts = g.units.map(function(u) {
      var sel = (u === current) ? ' selected' : '';
      if (u === current) inList = true;
      return '<option value="' + escapeHtml(u) + '"' + sel + '>' + escapeHtml(u) + '</option>';
    }).join('');
    return '<optgroup label="' + escapeHtml(g.group) + '">' + opts + '</optgroup>';
  }).join('');
  var noneSel = current === '' ? ' selected' : '';
  var customOpt = (!inList && current !== '') ? '<option value="' + escapeHtml(current) + '" selected>' + escapeHtml(current) + t('（自定义）') + '</option>' : '';
  return '<select id="' + id + '" class="form-select" data-unit-select ' + gwAction.on('change', 'app.unitSelectChange') + ' ' + (attrs || '') + '>' +
    '<option value=""' + noneSel + '>' + t('— 无 / 请选择 —') + '</option>' +
    customOpt + groupsHtml +
    '<option value="__custom__">' + t('＋ 自定义…') + '</option>' +
  '</select>';
};

// 业务表单也会按参数自动带出单位，不一定派发 change。
document.addEventListener('focusin', function(e) {
  var el = e.target;
  if (el.matches && el.matches('select[data-unit-select]') && el.value !== '__custom__') el.dataset.lastUnit = el.value;
});

// 处理单位下拉选择「＋ 自定义…」分支，回填用户输入值
window.unitSelectOnChange = function(selectEl) {
  if (!selectEl) return;
  if (selectEl.value !== '__custom__') {
    selectEl.dataset.lastUnit = selectEl.value;
    return;
  }
  // 先还原再询问：取消、替换、空输入都不会把哨兵当成单位保存。
  var original = selectEl.querySelector('option[selected]');
  selectEl.value = selectEl.dataset.lastUnit != null ? selectEl.dataset.lastUnit : (original ? original.value : '');
  function applyUnit(val) {
    val = (val || '').trim();
    if (!val || val === '__custom__') return;
    var existing = selectEl.querySelector('option[data-custom]');
    if (existing) { existing.value = val; existing.textContent = val; }
    else {
      var opt = document.createElement('option');
      opt.value = val;
      opt.textContent = val;
      opt.setAttribute('data-custom', '1');
      selectEl.insertBefore(opt, selectEl.querySelector('option[value="__custom__"]'));
    }
    selectEl.value = val;
    selectEl.dataset.lastUnit = val;
  }
  var parent = selectEl.closest('#globalModal');
  if (!parent) return showPromptModal(t('输入自定义单位'), t('例：μS/cm'), applyUnit, '');

  // 极值/字典表单本身就是 globalModal。用原生子对话框保留父表单和未保存的输入。
  var child = document.createElement('dialog');
  child.className = 'gw-dialog';
  child.innerHTML = '<form class="modal" method="dialog"><div class="modal-header"><h3>' +
    t('输入自定义单位') + '</h3><button type="button" class="modal-close" aria-label="' +
    t('关闭') + '">&times;</button></div><div class="modal-body"><input autofocus class="form-input" placeholder="' +
    escapeHtml(t('例：μS/cm')) + '"></div><div class="modal-footer"><button type="button" class="btn btn-outline">' +
    t('取消') + '</button><button type="submit" class="btn btn-primary">' + t('确认') + '</button></div></form>';
  child.addEventListener('keydown', function(e) { e.stopPropagation(); });
  child.addEventListener('click', function(e) {
    if (e.target === child || e.target.closest('button[type="button"]')) child.close();
  });
  child.querySelector('form').addEventListener('submit', function(e) {
    e.preventDefault();
    applyUnit(child.querySelector('input').value);
    child.close();
  });
  child.addEventListener('close', function() { child.remove(); }, { once: true });
  parent.appendChild(child);
  child.showModal();
};

// 编码自动生成：在已有编码集合中按前缀生成下一个流水号，如 RULE_001 → RULE_002
window.genSequentialCode = function(prefix, existingCodes) {
  var max = 0;
  var re = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\d+)$');
  (existingCodes || []).forEach(function(c) {
    var m = re.exec(String(c || ''));
    if (m) { var n = parseInt(m[1], 10); if (n > max) max = n; }
  });
  var next = max + 1;
  return prefix + (next < 100 ? ('00' + next).slice(-3) : String(next));
};

function applyRoutingMode(policy, localAvailable) {
  currentRoutingPolicy = policy || 'cloud_only';
  var effective = (!localAvailable && policy !== 'cloud_only') ? 'cloud_only' : policy;

  // 更新旧的 network_mode（向下兼容 page-task-center.js 的离线检测逻辑）
  currentNetworkMode = (effective === 'local_only') ? 'offline' : 'online';

  var meta = _ROUTING_META[effective] || _ROUTING_META.cloud_only;
  var btn   = document.getElementById('btnNetworkMode');
  var label = document.getElementById('networkModeLabel');

  if (btn) {
    btn.className = 'topbar-network-btn ' + meta.cls;
    btn.title = meta.tip + (effective !== policy ? '（已降级：无本地 provider）' : '');
  }
  if (label) label.textContent = meta.label;
  // 侧边栏页脚「运行模式」行已移除（底部状态栏 statusMode 为同源展示，见 refreshStatusBar）
}

// 旧函数名保持，调用新函数（向下兼容）
function applyNetworkMode(mode) {
  // 旧 online/offline → 对应到路由策略
  var policy = mode === 'offline' ? 'local_only' : 'cloud_only';
  applyRoutingMode(policy, false);
}

// 全局路由配置属于管理员高危写操作：前端先做角色门，再走单次 capability。
// 后端仍是最终授权边界；这里用于避免操作员被无意义地弹出密码框。
async function setRoutingConfigWithCapability(patch) {
  if (!currentUserInfo || currentUserInfo.role !== 'admin') {
    return { ok: false, errorCode: 'UNAUTHORIZED', errorMsg: t('仅管理员可执行该步骤') };
  }
  try {
    return await window.withCapability(
      'setting.setMultiple',
      t('此操作需要二次验证'),
      function(token) { return window.api.routing.setConfig(patch, token); }
    );
  } finally {
    // setting.setMultiple 是 single-use capability；成功、拒绝或异常后都不得缓存复用。
    window.clearCapabilityTokenCache('setting.setMultiple');
  }
}
window.setRoutingConfigWithCapability = setRoutingConfigWithCapability;

window.cycleRoutingMode = async function() {
  // 先获取可用状态
  var localAvailable = false;
  try {
    var s = await window.api.orchestrator.getStatus();
    var _st = gwUnwrap(s, null);
    localAvailable = !!(_st && _st.local_available);
  } catch (e) { /* ignore */ }

  if (!localAvailable) {
    showToast(t('当前无可用的本地 LLM，请先在「模型配置中心」页添加本地模型'), 'warning');
    return;
  }

  var order = ['cloud_only', 'local_only', 'hybrid'];
  var idx = order.indexOf(currentRoutingPolicy);
  var next = order[(idx + 1) % order.length];
  var meta = _ROUTING_META[next];

  try {
    var result = await setRoutingConfigWithCapability({ policy: next });
    if (result === null) return;
    if (!result || !result.ok) {
      showToast(t('切换失败：') + gwApiErr(result, t('未知错误')), 'error');
      return;
    }
    applyRoutingMode(next, true);
    showToast(t('全局默认路由模式已切换为 ') + meta.shortLabel + t('（已锁定运行模式的任务不受影响）'), 'success');
  } catch (e) { showToast(t('切换失败：') + gwApiErr(e, t('未知错误')), 'error'); }
};

// 保持旧的 toggleNetworkMode 名称（向下兼容任何可能的调用）
window.toggleNetworkMode = window.cycleRoutingMode;

window.setTheme = async function(theme) {
  applyTheme(theme);
  // 同步写 localStorage hint，供下次冷启动的内联脚本消除闪烁
  try { localStorage.setItem('__theme_hint', theme); } catch (_e) { /* ignore */ }
  try { await window.api.settingsControl.setPreference('theme', theme); } catch (e) { /* ignore */ }
  if (currentPage === 'page-settings') renderSettings();
};

window.setFontSize = async function(size) {
  applyFontSize(size);
  try { await window.api.settingsControl.setPreference('font_size', size); } catch (e) { /* ignore */ }
};

// ── 改造二：侧边栏折叠/展开 ──────────────────────────────────────────────────
window.toggleSidebar = function() {
  var app = document.getElementById('app');
  if (!app) return;
  var collapsed = app.classList.toggle('sidebar-collapsed');
  try { window.api.settingsControl.setPreference('sidebar_collapsed', collapsed ? '1' : '0'); } catch(e) { /* 忽略非关键回退异常 */ }
};

// 启动时恢复折叠状态
// V6.7 B1：原为模块加载即执行的 IIFE，在登录前跑、`getPreference` 需鉴权必然失败，
// 而全仓库只此一处调用 → 侧边栏折叠状态从来没有被恢复过。现改为具名函数，
// 由 applyStoredSettings() 统一在「确实拿到权威偏好之后」调用（登录后也会再跑一次）。
async function restoreSidebarState() {
  try {
    var vResult = await window.api.settingsControl.getPreference('sidebar_collapsed');
    if (!vResult || vResult.ok !== true) return;      // 失败就保持现状，不按默认值覆写
    var app = document.getElementById('app');
    if (!app) return;
    app.classList.toggle('sidebar-collapsed', vResult.data === '1');
  } catch (e) { /* 保持现状 */ }
}
window.restoreSidebarState = restoreSidebarState;

// ── 动态分页大小计算（让表格刚好填满可视区域，不出现滚动条）───────────────────
/**
 * calcPageSize(rowH, extraOverhead)
 *   rowH         — 每行像素高度（默认 40px，gw-table padding:8px 上下）
 *   extraOverhead — 额外固定高度（如 Tab 栏、额外标题等）
 *
 * 固定扣除：
 *   顶栏 56 + 状态栏 28 + 内容区 padding 32 + 工具栏 54 + 表头 36 + 分页控件 48 = 254px
 */
window.calcPageSize = function(rowH, extraOverhead) {
  var FIXED_OVERHEAD = 56   // .top-bar
                     + 28   // .status-bar
                     + 32   // sys-workspace padding
                     + 54   // toolbar (filter bar)
                     + 36   // table thead
                     + 48   // pagination controls
                     + (extraOverhead || 0);
  var available = Math.max(200, window.innerHeight - FIXED_OVERHEAD);
  return Math.max(10, Math.floor(available / (rowH || 40)));
};

// ── 改造四：全屏编辑器返回函数 ───────────────────────────────────────────────
window.exitEditorFullscreen = function() {
  switchPage('page-task-center');
};

window.cycleTheme = async function() {
  var themes = ['dark', 'light', 'system'];
  // 读当前存储值（比 classList 更可靠，能识别 system）
  var current = 'dark';
  try {
    var storedResult = await window.api.settingsControl.getPreference('theme');
    var stored = storedResult && storedResult.ok ? storedResult.data : storedResult;
    if (stored === 'light' || stored === 'system') current = stored;
    else if (stored === 'eye-care') current = 'dark';  // 存量迁移
  } catch (_e) { /* 降级为 dark */ }
  var next = themes[(themes.indexOf(current) + 1) % themes.length];
  await window.setTheme(next);
  var names = { dark: '深色', light: '浅色', system: '跟随系统' };
  showToast(t('主题切换为：') + t(names[next]), 'info');
};

window.cycleFontSize = async function() {
  var sizes = ['normal', 'small', 'large'];
  var current = document.body.getAttribute('data-font-size') || 'normal';
  var next = sizes[(sizes.indexOf(current) + 1) % sizes.length];
  await window.setFontSize(next);
};

// ── #3 顶栏显示偏好下拉菜单 ────────────────────────────────────────────────

function _buildDisplayMenuHtml() {
  var themeVal = (function() {
    if (document.body.classList.contains('light-theme')) return 'light';
    try { return localStorage.getItem('__theme_hint') || 'dark'; } catch(_e) { return 'dark'; }
  })();
  var fontVal  = document.body.getAttribute('data-font-size') || 'normal';
  var langVal  = (typeof window.__lang !== 'undefined' ? window.__lang : 'zh') || 'zh';

  // actionAttr：gwAction(...) 产出的属性串（P1-4 前此参是一段内联 JS 源码）
  function row(val, cur, label, actionAttr) {
    var sel = val === cur;
    return '<div class="dmp-row' + (sel ? ' selected' : '') + '" ' +
      (actionAttr || '') + '>' +
      '<div class="dmp-dot' + (sel ? ' filled' : '') + '"></div>' +
      label + '</div>';
  }

  return '<div class="dmp-section">' + t('主题') + '</div>' +
    row('dark',   themeVal, t('深色'),     gwAction('app.setTheme', 'dark')) +
    row('light',  themeVal, t('浅色'),     gwAction('app.setTheme', 'light')) +
    row('system', themeVal, t('跟随系统'), gwAction('app.setTheme', 'system')) +
    '<hr class="dmp-divider">' +
    '<div class="dmp-section">' + t('字号') + '</div>' +
    row('small',  fontVal, t('小'),   gwAction('app.setFontSize', 'small')) +
    row('normal', fontVal, t('标准'), gwAction('app.setFontSize', 'normal')) +
    row('large',  fontVal, t('大'),   gwAction('app.setFontSize', 'large')) +
    '<hr class="dmp-divider">' +
    '<div class="dmp-section">' + t('语言') + '</div>' +
    row('zh', langVal, t('简体中文'), gwAction('app.setLang', 'zh')) +
    row('en', langVal, 'English',  gwAction('app.setLang', 'en'));
}

window.toggleDisplayMenu = function(e) {
  if (e) e.stopPropagation();
  var pop = document.getElementById('displayMenuPopover');
  var btn = document.getElementById('btnDisplayMenu');
  if (!pop) return;
  var isOpen = pop.style.display !== 'none';
  if (isOpen) {
    pop.style.display = 'none';
    if (btn) btn.classList.remove('active');
  } else {
    pop.innerHTML = _buildDisplayMenuHtml();
    pop.style.display = 'block';
    if (btn) btn.classList.add('active');
  }
};

window.closeDisplayMenu = function() {
  var pop = document.getElementById('displayMenuPopover');
  var btn = document.getElementById('btnDisplayMenu');
  if (pop) pop.style.display = 'none';
  if (btn) btn.classList.remove('active');
};

// 刷新已打开的下拉菜单选中状态（主题/字号/语言变化时调用）
function updateDisplayMenuState() {
  var pop = document.getElementById('displayMenuPopover');
  if (!pop || pop.style.display === 'none') return;
  pop.innerHTML = _buildDisplayMenuHtml();
}

// 点击菜单外区域时关闭
document.addEventListener('click', function(e) {
  var pop = document.getElementById('displayMenuPopover');
  var btn = document.getElementById('btnDisplayMenu');
  if (!pop || pop.style.display === 'none') return;
  if (!pop.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
    window.closeDisplayMenu();
  }
});

// UI 偏好类 key：保存失败不打断用户（视觉效果已即时生效），静默降级为 console.warn
var _silentSettingKeys = new Set([
  'theme', 'font_size',
  'tray_on_close', 'desktop_notifications', 'page_size', 'date_format',
  'sidebar_collapsed',
]);
window.saveSetting = async function(key, value, inputEl) {
  try {
    var settingResult = await window.api.settingsControl.setPreference(key, value);
    if (settingResult && settingResult.ok === false) {
      var settingError = new Error(settingResult.errorMsg || t('保存失败'));
      settingError.errorCode = settingResult.errorCode;
      throw settingError;
    }
    if (key === 'operator_name') currentOperatorName = value || t('当前用户');
    if (inputEl) inputEl.classList.remove('setting-modified');
    return true;  // 调用方可 await 并判断成功
  } catch (e) {
    if (_silentSettingKeys.has(key)) {
      // 低频路径：UI 偏好已在本地生效，持久化失败不影响当前使用，静默忽略
      console.warn('[setting] save failed (silent):', key, e);
    } else {
      showToast(t('保存失败'), 'error');
    }
    return false;
  }
};

// ── B4：页面状态记忆持久化 ──────────────────────────────────────────────────
// 每页可定义 getPageState_xxx() 返回可序列化状态、applyPageState_xxx(state) 恢复状态。
// switchPage 离开时自动 save、进入时自动 restore。key 按用户隔离。
var _pageStateCache = {};
var _navSeq = 0;
var _pageSession = 0;
var _pageVisit = null;

function _beginPageVisit(pageId) {
  _pageVisit = { seq: ++_navSeq, actor: currentUserInfo, uid: currentUserInfo && currentUserInfo.id, pageId: pageId, ready: false, edited: false };
  return _pageVisit;
}

function _isPageVisit(visit) {
  return !!visit && visit.seq === _navSeq && visit.actor === currentUserInfo &&
    visit.uid === (currentUserInfo && currentUserInfo.id) && visit.pageId === currentPage;
}

function _markPageEdit() {
  if (!_isPageVisit(_pageVisit)) return;
  _pageVisit.edited = true;
  _pageVisit.ready = true;
}

function _pageStateKey(pageId) {
  var uid = currentUserInfo ? currentUserInfo.id : 0;
  return 'ui_state:' + uid + ':' + pageId;
}

window.savePageState = function(pageId) {
  var getter = window['getPageState_' + pageId];
  if (typeof getter !== 'function') return;
  try {
    var state = getter();
    if (!state) return;
    var json = JSON.stringify(state);
    var key = _pageStateKey(pageId);
    _pageStateCache[key] = json;
    window.api.settingsControl.setPreference(key, json).catch(function() { /* 忽略非关键回退异常 */ });
  } catch (e) { console.warn('[pageState] save error', pageId, e); }
};

window.restorePageState = async function(pageId, visit) {
  var applier = window['applyPageState_' + pageId];
  if (typeof applier !== 'function') return false;
  // 独立调用（例如导入页）也须绑定当前代次；无导航上下文时保留原独立用法。
  if (!visit && _pageVisit && _pageVisit.pageId === pageId) visit = _pageVisit;
  var actor = currentUserInfo;
  function valid() {
    return actor === currentUserInfo && (!visit || (_isPageVisit(visit) && !visit.edited));
  }
  var timer;
  try {
    var key = _pageStateKey(pageId);
    var json = _pageStateCache[key];
    if (!json) {
      var result = await Promise.race([
        window.api.settingsControl.getPreference(key),
        new Promise(function(_, reject) {
          timer = setTimeout(function() { reject(new Error('preference timeout')); }, 1500);
        })
      ]);
      if (!valid()) return false;
      if (result && result.ok === false) throw new Error('preference unavailable');
      json = result && result.ok ? result.data : result;
    }
    if (!valid() || !json) return false;
    var state = JSON.parse(json);
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('invalid page state');
    _pageStateCache[key] = json;
    // 这些入口明确指定了落点，或钩子只作用于已有的列表容器。
    if (visit && pageId === 'page-feedback-center' && window._feedbackLanding) return false;
    if (visit && pageId === 'page-data-gateway' && window._dgReviewChosen) return false;
    if (visit && (pageId === 'page-settings' || pageId === 'page-data-gateway') && !state.tab) return false;
    if (visit) visit.ready = true;
    applier(state);
    return pageId !== 'page-recycle-bin';
  } catch (e) {
    if (valid()) {
      if (visit) visit.readFailed = true;
      console.warn('[pageState] restore error', pageId, e);
    }
    return false;
  } finally { clearTimeout(timer); }
};

function _saveLastPage(pageId) {
  if (!currentUserInfo) return;
  var key = 'ui_last_page:' + currentUserInfo.id;
  window.api.settingsControl.setPreference(key, pageId).catch(function() { /* 忽略非关键回退异常 */ });
}

window._restoreLastPage = async function() {
  if (!currentUserInfo) return null;
  try {
    var key = 'ui_last_page:' + currentUserInfo.id;
    var result = await window.api.settingsControl.getPreference(key);
    var page = result && result.ok ? result.data : result;
    // V6.8 Z1 ㉓：编辑页只能从具体任务进入；登录恢复时没有当前任务就落到分析任务页，不进全屏空页。
    if (page === 'page-task-data-editor' && !(typeof currentEditTaskId !== 'undefined' && currentEditTaskId)) return 'page-task-center';
    return page;
  } catch (e) { return null; }
};

window.togglePwdVisibility = function(inputId) {
  var inp = document.getElementById(inputId);
  if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
};

window.showChangePasswordModal = function() {
  var pwField = function(id, label, placeholder) {
    return '<div class="form-group"><label class="form-label">' + label + '</label>' +
      '<div style="position:relative">' +
        '<input class="form-input" id="' + id + '" type="password" placeholder="' + placeholder + '" style="padding-right:36px">' +
        '<span class="auth-toggle-pwd" ' + gwAction('app.togglePwdVisibility', id) + ' title="' + t('显示/隐藏密码') + '">' + icon('eye', { size: 16 }) + '</span>' +
      '</div></div>';
  };
  var body = pwField('cpOldPwd', t('当前密码'), t('输入当前密码')) +
    pwField('cpNewPwd', t('新密码'), t('密码至少8位，且必须包含大写字母、小写字母和数字')) +
    pwField('cpConfirmPwd', t('确认新密码'), t('再次输入新密码'));
  showModal(t('修改密码'), body, '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button><button class="btn btn-primary" ' + gwAction('app.changePassword') + '>' + t('确认修改') + '</button>');
};

window.changePassword = async function() {
  var oldPwd = document.getElementById('cpOldPwd').value;
  var newPwd = document.getElementById('cpNewPwd').value;
  var confirmPwd = document.getElementById('cpConfirmPwd').value;
  if (!oldPwd || !newPwd) { showToast(t('请填写密码'), 'error'); return; }
  if (newPwd !== confirmPwd) { showToast(t('两次输入的新密码不一致'), 'error'); return; }
  try {
    var result = await window.api.auth.changeOwnPassword(oldPwd, newPwd);
    if (result && result.ok) {
      closeModal();
      showToast(t('密码修改成功'), 'success');
    } else {
      showToast(gwApiErr(result, t('旧密码错误，修改失败')), 'error');
    }
  } catch (e) { showToast(t('密码修改失败: ') + gwApiErr(e, t('未知错误')), 'error'); }
};

window.switchPage = switchPage;

// ── 大模型队列状态指示器 ─────────────────────────────────────────────────────

// 更新顶栏队列气泡
function updateMqIndicator(status) {
  var el = document.getElementById('mqIndicator');
  var txt = document.getElementById('mqIndicatorText');
  if (!el || !txt) return;
  var processing = status && status.processing;
  var waiting = (status && status.waiting) ? status.waiting.length : 0;
  if (!processing && waiting === 0) {
    el.style.display = 'none';
    return;
  }
  el.style.display = 'flex';
  if (processing) {
    txt.textContent = waiting > 0
      ? t('分析中 · 排队 ') + waiting
      : t('分析中');
  } else {
    txt.textContent = t('排队 ') + waiting;
  }
}

/**
 * V6.4 B2：阻断码 → 人语说明 + 修复入口。
 *
 * 起因是实机上云端分析被 C5 成本门（`C5_COST_PRICE_NOT_CONFIGURED`）拦下，而失败弹窗
 * 给的四条固定排查指引里**没有一条命中真实原因**，用户被引去检查 Prompt 模板格式。
 * 成本门已在 B2 中整维删除，但这层"不看原因码、只念固定台词"的缺陷是独立的：
 * 换成下一个阻断码照样误导。故改为按 `error_message` 里出现的原因码分支。
 *
 * 匹配不到任何已知码时，退回通用四条——**不假装认识它**，并明确提示去审计中心看原始记录。
 */
var _BLOCK_REASON_GUIDE = [
  // ── 外发预览（Z1）─────────────────────────────────────────────────────
  { code: 'OUTBOUND_POLICY_COVERAGE_BLOCKED', text: '外发策略没有覆盖上面点名的字段，请求已被拦下、未发出（不是服务故障）：到「保密与审计」确认该字段的分级与脱敏策略，或把问题反馈给维护方；处理后重新加入队列。' },
  { code: 'OUTBOUND_PREVIEW_NOT_CONFIRMED', text: '本次完整外发预览被取消或未确认，请求没有发出（不是服务故障）：需要分析时点「重新加入队列」，在预览里核对后确认发送。' },
  { code: 'C5_CONTEXT_TOKEN_BUDGET_EXCEEDED', text: '外发上下文超出 Token 预算：请缩小任务涉及的测点范围，或在系统设置里调高该模型的上下文预算。' },
  { code: 'C5_CONTEXT_BYTE_BUDGET_EXCEEDED', text: '外发上下文超出字节上限：同上，先缩小范围再重试。' },
  { code: 'C5_FINAL_BODY_BYTES_EXCEEDED', text: '最终请求体超出字节上限：提示词模板可能过长，请精简模板或减少附带证据。' },
  { code: 'C5_FINAL_BODY_TOKEN_BUDGET_EXCEEDED', text: '最终请求体超出本次会话剩余 Token：请开新任务或调高上下文预算。' },
  { code: 'C5_MULTIPLE_GRAPH_BLOCKS_REQUESTED', text: '请求里出现了多个图谱块：这是内部装配异常，请把任务号提供给维护方。' },
  { code: 'C5_INVALID_REGISTERED_EVIDENCE_REFERENCE', text: '引用了未登记的证据：请在证据抽屉里重新选择已登记的证据后重试。' },
  { code: 'C5_CANONICAL_GRAPH_BLOCK_COUNT_MISMATCH', text: '图谱块数量与预期不符：请刷新工艺组态后重试。' },
  { code: 'C5_FINAL_BODY_NOT_JSON', text: '最终请求体不是合法 JSON：提示词模板可能被改坏，请在提示词中心回滚到可用版本。' },
  // ── ML 段（J52）────────────────────────────────────────────────────────
  // 这一段原因码此前**一条都没登记**，于是全部落回下面那四条通用话术——
  // 而那四条说的是大模型配置 / API Key / 余额，与 ML 侧的失败毫无关系。
  { code: 'ML_UQ_ABSTAIN', text: '模型已经运行，但因证据不足主动拒答（不是服务故障，也与大模型配置无关）：'
    + '照上面消息里的具体理由处置——缺特征就补任务数据，超出应用域就补同工况的域内批次并缩小动作幅度；'
    + '若缺的全是窗口标准差（__std）列，说明该任务建于窗口特征口径升级之前，请用同一生产批次重新创建分析任务。' },
  { code: 'ML_PREDICT_UNAVAILABLE', text: '本机 ML 服务此刻不可用：多为侧车尚未启动或已退出，'
    + '稍候重试；持续出现请到「模型治理」查看侧车状态。' },
  { code: 'ML_PREDICT_TIMEOUT', text: '本机 ML 预测超时：侧车可能正在加载模型（冷启动要几十秒），稍候重试。' },
  { code: 'ML_FEATURE_SCHEMA_DRIFT', text: '模型工件与当前平台的特征口径不一致：重试无用，'
    + '需重训模型或回滚到与当前口径匹配的版本。' },
  { code: 'ML_WARMING', text: '该工艺的推理引擎正在预热：等它就绪后重试即可。' },
  { code: 'DP_BUDGET', text: '今日外发调用次数已达上限：明日重置，或在系统设置里调整差分隐私预算。' },
  { code: 'CAPABILITY_REQUIRED', text: '缺少二次验证：请重新发起并在弹窗中输入密码。' },
  { code: 'UNAUTHORIZED', text: '当前账号无权发起该操作：请联系管理员授权。' },
];

function _blockReasonGuidance(errMsg) {
  var text = String(errMsg || '');
  var hits = _BLOCK_REASON_GUIDE.filter(function (item) { return text.indexOf(item.code) >= 0; });
  if (hits.length) {
    return '<b>' + t('已识别的阻断原因：') + '</b><br>' +
      hits.map(function (item) {
        return '<code style="font-size:calc(11px * var(--font-scale))">' + escapeHtml(item.code) + '</code> — ' + escapeHtml(t(item.text));
      }).join('<br>');
  }
  // ⚠ 兜底话术只在**没有识别出原因码**时出现，所以不能假设失败一定在外发段。
  //   先说清这一点，再给按段排查的顺序（J52：ML 段失败被这四条指向 API Key，坑过一次）。
  return '<b>' + t('排查思路：') + '</b><br>' +
    t('① 先看上面的错误消息属于哪一段：本机 ML 预测、还是外发大模型调用') + '<br>' +
    t('② 若是 ML 段：到「模型治理」确认侧车在运行、该工艺有已激活的模型') + '<br>' +
    t('③ 若是外发段：确认「模型配置中心」已启用大模型、「提示词中心」有可用模板、API Key 与余额正常') + '<br>' +
    t('④ 都正常时，请到「审计中心 → 外发记录」查看本次调用的原始阻断记录') ;
}

// 主进程通知任务完成
function onModelCallComplete(result) {
  if (!result) return;
  var taskId = result.taskId;
  // 刷新当前页任务列表（如果在任务中心）
  if (typeof renderTaskCenter === 'function' && currentPage === 'page-task-center') {
    renderTaskCenter();
  }
  if (result.success) {
    // #22：不再无条件强制跳转决策中心（不管在哪页都跳，很打扰）。任务已由状态机置「未读」，
    // 决策分析中心列表会显示未读点提醒；这里只给非打扰式 toast，由用户自行前往。
    showToast(t('任务 #') + taskId + t(' 分析完成，已在决策分析中心待决策'), 'success', 4000);
    // 若用户当前正停在决策/任务中心，刷新让未读点即时显现
    if (typeof renderDecisionCenter === 'function' && currentPage === 'page-decision-center' &&
        _isPageVisit(_pageVisit) && _pageVisit.ready && !_pageVisit.openingDecision && !window._currentDecisionTaskId) {
      renderDecisionCenter();
    }
  } else {
    var errMsg = result.error_message || t('未知错误');
    showToast(t('任务 #') + taskId + t(' 分析失败'), 'error', 4000);
    // V6.4 B2：排查指引改为按真实阻断码分支（见 _blockReasonGuidance）。原来的四条
    // 固定指引在实机上一条都没命中真实原因——当时的真因是 C5 成本门，指引却在说
    // "检查 Prompt 模板格式"，把排查方向整个带偏。
    showModal(
      t('模型分析失败 — 任务 #') + taskId,
      '<div style="display:flex;flex-direction:column;gap:12px">' +
        '<div style="padding:12px;background:rgba(220,38,38,0.08);border-radius:8px;border-left:4px solid var(--danger,var(--color-legacy-e24b4a));' +
          'font-size:calc(13px * var(--font-scale));color:var(--danger,var(--color-legacy-c0392b));line-height:1.7;word-break:break-all">' +
          escapeHtml(errMsg) +
        '</div>' +
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.7">' +
          _blockReasonGuidance(errMsg) +
        '</div>' +
      '</div>',
      '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('app.retryCallModel', taskId) + ' style="display:inline-flex;align-items:center;gap:6px">' + icon('refresh', { size: 14 }) + t('重新加入队列') + '</button>'
    );
  }
}

// 点击队列指示器显示当前队列详情
window.showQueueStatus = async function() {
  try {
    var status = await window.api.model.queueStatus();
    var processing = status && status.processing;
    var waiting = (status && status.waiting) ? status.waiting : [];
    var body = '<div style="font-size:calc(13px * var(--font-scale))">';
    if (processing) {
      body +=
        '<div style="margin-bottom:16px;padding:14px 16px;background:color-mix(in srgb,var(--accent) 8%,var(--bg-secondary));' +
        'border-radius:var(--radius-md,8px);border:1px solid color-mix(in srgb,var(--accent) 35%,var(--border))">' +
          '<div style="display:flex;align-items:center;gap:8px;font-size:calc(11px * var(--font-scale));font-weight:700;letter-spacing:.03em;text-transform:uppercase;color:var(--accent);margin-bottom:10px">' +
            '<span class="spinner" style="width:12px;height:12px;border-width:2px;margin:0;flex-shrink:0"></span>' + t('正在处理') +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
            '<span style="display:inline-flex;align-items:center;gap:4px;font-size:calc(14px * var(--font-scale));font-weight:700;font-family:var(--font-mono);color:var(--accent)">' + icon('activity',{size:14}) + t('任务 #') + escapeHtml(processing.taskId) + '</span>' +
            '<span style="display:inline-flex;align-items:center;gap:4px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + icon('user',{size:12}) + escapeHtml(processing.operatorName) + '</span>' +
            '<span style="display:inline-flex;align-items:center;gap:4px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + icon('clock',{size:11}) + formatDate(processing.addedAt) + '</span>' +
          '</div>' +
        '</div>';
    }
    if (waiting.length > 0) {
      body += '<div style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-secondary);margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid var(--border)">' +
        icon('list',{size:13}) + t('等待队列') + ' <span style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);background:var(--bg-tertiary);padding:0 6px;border-radius:10px">' + waiting.length + '</span></div>';
      waiting.forEach(function(item, idx) {
        body +=
          '<div style="padding:8px 14px;background:var(--bg-secondary);border:1px solid var(--border);border-radius:var(--radius-sm,6px);margin-bottom:6px;display:flex;align-items:center;gap:10px">' +
            '<span style="display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:var(--bg-tertiary);color:var(--text-muted);font-size:calc(11px * var(--font-scale));font-family:var(--font-mono);flex-shrink:0">' + (idx + 1) + '</span>' +
            '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;font-family:var(--font-mono);color:var(--text-primary)">' + t('任务 #') + escapeHtml(item.taskId) + '</span>' +
            '<span style="display:inline-flex;align-items:center;gap:4px;font-size:calc(12px * var(--font-scale));color:var(--text-muted);margin-left:auto">' + icon('user',{size:11}) + escapeHtml(item.operatorName) + '</span>' +
          '</div>';
      });
    }
    if (!processing && waiting.length === 0) {
      body += '<div style="padding:32px 16px;text-align:center">' +
        '<div style="color:var(--success);margin-bottom:10px">' + icon('check',{size:32,color:'var(--success)'}) + '</div>' +
        '<div style="font-weight:600;font-size:calc(14px * var(--font-scale));margin-bottom:4px">' + t('队列空闲') + '</div>' +
        '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('当前无大模型调用任务在排队') + '</div>' +
        '</div>';
    }
    body += '</div>';
    showModal(t('大模型调用队列'), body, '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>', true);
  } catch (e) {
    showToast(t('获取队列状态失败'), 'error');
  }
};
// ────────────────────────────────────────────────────────────────────────────

// ── issue 2.2：列表表格横向滚动统一兜底 ──────────────────────────────────────
// 很多页面的 .gw-table/.data-table 未像「分析任务中心」那样套 .table-wrapper，窄窗口下
// 单元格换行、且没有左右滚动轴。此处集中用 MutationObserver 监听页面区新加入的列表表格，
// 若其祖先链上没有横向滚动容器，则自动用 .data-table-wrapper 包裹一层（幂等，带标记防重入）。
(function installTableScrollAutowrap() {
  function alreadyScrollable(tableEl) {
    var p = tableEl.parentElement, depth = 0;
    while (p && depth < 4) {
      if (p.classList && (p.classList.contains('table-wrapper') || p.classList.contains('data-table-wrapper'))) return true;
      var ovx = '';
      try { ovx = getComputedStyle(p).overflowX; } catch (e) { /* 忽略非关键回退异常 */ }
      if (ovx === 'auto' || ovx === 'scroll') return true;
      p = p.parentElement; depth++;
    }
    return false;
  }
  function wrapTable(tableEl) {
    if (!tableEl || tableEl.getAttribute('data-scroll-wrapped') === '1') return;
    if (!tableEl.parentNode) return;
    if (alreadyScrollable(tableEl)) { tableEl.setAttribute('data-scroll-wrapped', '1'); return; }
    var wrap = document.createElement('div');
    wrap.className = 'data-table-wrapper';
    wrap.setAttribute('data-auto-table-wrap', '1');
    tableEl.parentNode.insertBefore(wrap, tableEl);
    wrap.appendChild(tableEl);
    tableEl.setAttribute('data-scroll-wrapped', '1');
  }
  function scan(root) {
    if (!root.querySelectorAll) return;
    var tables = root.querySelectorAll('table.gw-table, table.data-table');
    for (var i = 0; i < tables.length; i++) wrapTable(tables[i]);
  }
  function start() {
    var host = document.getElementById('app') || document.body;
    if (!host) return;
    scan(document);
    var mo = new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var added = muts[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var n = added[j];
          if (!n || n.nodeType !== 1) continue;
          if (n.matches && (n.matches('table.gw-table') || n.matches('table.data-table'))) wrapTable(n);
          else scan(n);
        }
      }
    });
    mo.observe(host, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();

// ── 全局数值归一化：失焦时自动补前导 0（".5"→"0.5"，"-.5"→"-0.5"）──────────────
(function() {
  document.addEventListener('focusout', function(e) {
    var el = e.target;
    if (!el || el.tagName !== 'INPUT') return;
    var isNumericInput =
      el.getAttribute('inputmode') === 'decimal' ||
      el.type === 'number' ||
      el.classList.contains('grid-input') ||
      (el.parentElement && el.parentElement.classList.contains('value-unit-box'));
    if (!isNumericInput) return;
    var v = el.value;
    if (!v) return;
    var changed = false;
    if (/^\./.test(v)) { el.value = '0' + v; changed = true; }
    else if (/^-\./.test(v)) { el.value = '-0' + v.slice(1); changed = true; }
    if (changed) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      if (typeof window.checkInputRange === 'function') window.checkInputRange(el);
    }
  }, true);
})();

// ── P1-4 事件委托注册（app.* 命名空间）────────────────────────────────────────
// 每个 handler 只转调原全局函数，不含业务逻辑；原多语句内联的语句顺序原样保留。
//
// ⚠ 为何不像各 page-*.js 那样在模块顶层注册：gwRegisterActions 由 ui-components.js 定义，
// 而 index.html 中 app.js 加载在它**之前**（这个顺序不能反——见 index.html 的时序契约注释：
// 反了会让 task-center 的「…」菜单永远打不开）。DOMContentLoaded 一定晚于所有同步 <script>
// 执行完毕，此时 gwRegisterActions 必然可用；且它早于任何用户交互，不会漏派发。
// 这不是 typeof 兜底——两个分支都保证注册真实发生，加载序出错时会 loud 抛错而非静默跳过。
(function () {
  function _registerAppActions() {
    gwRegisterActions({
      // 抽屉 / 模态骨架
      'app.closeDrawer': function () { closeDrawer(); },
      'app.showMlStatus': function () { window.showMlStatusPanel(); },
      'app.restartMl': function () { window.restartMlFromStatus(); },
      'app.closeModal': function () { closeModal(); },
      'app.openSandboxSettings': function () {
        closeModal();
        switchPage('page-settings', { settingsTab: 'sandbox' });
      },
      'app.executeConfirm': function () { window._executeConfirm(); },
      'app.cancelPrompt': function () { window._cancelPrompt(); },
      'app.executePrompt': function () { window._executePrompt(); },

      // 代码块复制（原内联把 this 作第二参传入 → 委托后即 el）
      'app.copyCodeBlock': function (id, el) { window.copyCodeBlock(id, el); },
      'app.togglePwdVisibility': function (inputId) { togglePwdVisibility(inputId); },

      'app.capabilityCancel': function (el) {
        if (_capPrompt && _capPrompt.dialog === _capOpenModal() && _capPrompt.dialog.contains(el)) closeModal();
      },
      'app.capabilitySubmit': function (op, el) { if (_capPrompt) _capPrompt.submit(op, el); },

      // G0 行业包导入冲突处置
      'app.pcConflictBlock': function () { if (window._pcConflictResolve) window._pcConflictResolve(null); },
      'app.pcConflictOverwrite': function () { if (window._pcConflictResolve) window._pcConflictResolve({ action: 'overwrite' }); },
      'app.pcConflictRename': function () { if (window._pcConflictRename) window._pcConflictRename(); },

      // 授权闸 / 管理员门卫（原内联：closeModal(); switchPage(...)）
      'app.gotoLicenseCenter': function () { closeModal(); switchPage('page-license-center'); },
      'app.gotoSettings': function () { closeModal(); switchPage('page-settings'); },
      'app.adminAuthSubmit': function (pageId) { window._adminAuthSubmit(pageId); },
      'app.adminAuthKeydown': function (pageId, el, ev) {
        if (ev.key === 'Enter') window._adminAuthSubmit(pageId);
      },

      // 流程引导条 / 用户栏（原内联：closeUserBarPopover(); lockApp();）
      'app.flowGuideContinue': function (taskId, act) { flowGuideContinue(taskId, act); },
      'app.logout': function () { closeUserBarPopover(); lockApp(); },

      // 单位选择器（原内联把 this 传入 → 委托后即 el）
      'app.unitSelectChange': function (el) { window.unitSelectOnChange(el); },

      // 顶栏显示偏好菜单（原内联：window.setX(v); closeDisplayMenu();）
      'app.setTheme': function (v) { window.setTheme(v); closeDisplayMenu(); },
      'app.setFontSize': function (v) { window.setFontSize(v); closeDisplayMenu(); },
      'app.setLang': function (v) { window.setLang(v); closeDisplayMenu(); },

      // 修改密码 / 大模型调用队列（原内联：closeModal(); retryCallModelDirect(taskId);）
      'app.changePassword': function () { changePassword(); },
      'app.retryCallModel': function (taskId) { closeModal(); retryCallModelDirect(taskId); },
      'app.goStage': function (pageId) { if (pageId && typeof switchPage === 'function') switchPage(pageId); },
    });
  }
  window.cgRenderStageBar = function (activeStage) {
    var steps = [
      { key: 'analysis', num: '1', page: 'page-task-center', title: t('分析任务'), sub: t('准备数据与生成报告') },
      { key: 'decision', num: '2', page: 'page-decision-center', title: t('决策分析'), sub: t('审核建议与拍板定稿') },
      { key: 'feedback', num: '3', page: 'page-feedback-center', title: t('反馈与验证'), sub: t('回填实测形成闭环') },
    ];
    return '<div class="cg-stage-bar" role="navigation" aria-label="' + escapeHtml(t('任务闭环流程')) + '">' +
      steps.map(function (s, idx) {
        var active = activeStage === s.key;
        var sep = idx > 0 ? '<span class="cg-stage-arrow" aria-hidden="true">→</span>' : '';
        return sep + '<button type="button" class="cg-stage-step' + (active ? ' active' : '') + '" ' +
          (active ? 'aria-current="step" ' : '') + gwAction('app.goStage', s.page) + '>' +
          '<span class="cg-stage-num">' + s.num + '</span>' +
          '<span>' + escapeHtml(s.title) + '</span>' +
          '<span class="cg-stage-sub">' + escapeHtml(s.sub) + '</span>' +
        '</button>';
      }).join('') +
    '</div>';
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _registerAppActions);
  else _registerAppActions();
})();
// ────────────────────────────────────────────────────────────────────────────
