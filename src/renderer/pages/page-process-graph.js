// ============================================================
// 工艺图谱 (CogniGraph) — Phase 5.2 只读画布
// 依赖：
//   - app.js 核心工具（showToast / escapeHtml / getPageContentEl）
//   - window.api.graph.*（Phase 5.1 IPC handlers）
//   - window.X6（AntV X6 v2.x UMD，由 index.html 提前加载）
// ============================================================

// ── 模块状态 ─────────────────────────────────────────────────────────────────
var _pgGraph = null;          // 当前 X6 Graph 实例（重新渲染时先 dispose）
var _pgSelectedNodeId = window.GwFeatureModules.processGraphState.get('selectedNodeId'); // 当前选中的节点 ID
// V6.2 W5：Shift+点击形成子图选择；最终创建仍由主进程按快照/ACL 重算。
var _pgSubgraphNodeIds = [];
var _pgTaskGenerationDraft = null;
var _pgEditMode = window.GwFeatureModules.processGraphState.get('editMode');      // 是否处于编辑模式（Phase 5.3）
var _pgUndoStack = [];        // 撤销栈，每项 { type, data }，最多 20 步
var _pgPendingChanges = {};   // 待保存变更 Map { nodeId: { x, y, display_name, ... } }
var _pgCtxMenu = null;        // 右键菜单 DOM 元素（只保留一个）
// 阶段 A：当前选中的工艺过滤（''=全量）
var _pgCurrentProcessCode = window.GwFeatureModules.processGraphState.get('processCode');
// V6.2 W1：现有图谱中心内的工作目的视图。权限只决定可达视图，写入仍由主进程最终守卫。
var _pgViewMode = 'run';
var _pgViewRole = '';
// #5(a)：当前已持久化的「默认工艺」码（''=未设默认/全部工艺）；用于「设为默认」按钮置灰判断
var _pgDefaultProcessCode = '';
// Q10/#4：介质流向动画开关（默认开；setting=graph_flow_animation，'0'=关）。
// 旧实现用 X6 `line/style/animation` 注入 CSS keyframe（pgFlowDash），但①受全局
// `@media(prefers-reduced-motion:reduce){*{animation-duration:.01ms!important}}`（styles.css:144）
// 压制——Windows 关「显示动画」时蚂蚁线被强掐；②X6 内联 style 注入在部分环境不落到 SVG path
// → 开关「失效」。改为 **rAF 直接驱动 strokeDashoffset**（不依赖 CSS keyframe、不受 reduce-motion
// CSS 影响），并去掉 reduce-motion 硬阻断（流向动画是用户显式开关，非自动装饰，尊重其选择）。
var _pgFlowAnim = true;
var _pgFlowRafId = null;     // rAF 句柄（null=未运行）
var _pgFlowOffset = 0;       // 当前 dashoffset
var _pgFlowLastTs = 0;       // 上一帧时间戳（节流用）
// V6.2 I1：每次切换/清除/离页均使旧叠加请求失效，迟到响应不得回写新画布。
var _pgOverlayRequestGeneration = 0;
var _pgOverlaySnapshotId = null;
function _pgInvalidateOverlayRequest() { _pgOverlayRequestGeneration += 1; return _pgOverlayRequestGeneration; }
// V6.2 W2：时间轴回放请求与叠加请求分开失效；切批次/切工艺/离页后的迟到响应不得回写。
var _pgReplayRequestGeneration = 0;
var _pgReplayTimeline = null;
function _pgInvalidateReplayRequest() { _pgReplayRequestGeneration += 1; return _pgReplayRequestGeneration; }
function _pgCanApplyReplayResponse(request, current) {
  return !!request && !!current && request.generation === current.generation
    && request.snapshot_id === current.snapshot_id && request.process_code === current.process_code;
}
// 保持纯函数，供 UI 契约测试用 deferred promise 验证 A→B 乱序不会覆盖当前状态。
function _pgCanApplyOverlayCandidates(request, current) {
  return !!request && !!current && request.generation === current.generation && request.process_code === current.process_code;
}
function _pgCanApplyOverlayResponse(request, current) {
  return !!request && !!current && request.generation === current.generation && request.snapshot_id === current.snapshot_id && (!current.process_code || request.process_code === current.process_code);
}
// V6.2 W3：根因证据路径请求单独失效，切快照/工艺/离页后的迟到响应不得覆盖当前分析。
var _pgRootCauseRequestGeneration = 0;
function _pgInvalidateRootCauseRequest() { _pgRootCauseRequestGeneration += 1; return _pgRootCauseRequestGeneration; }
async function _pgLoadFlowAnimFlag() {
  try { var vResult = await window.api.settingsControl.getPreference('graph_flow_animation'); var v = vResult && vResult.ok ? vResult.data : vResult; _pgFlowAnim = (v !== '0'); }
  catch (e) { _pgFlowAnim = true; }
}
// Q10：工具栏「流向动画」按钮态回显（开=主色填充，关=描边）。
function _pgUpdateFlowAnimBtn() {
  var btn = document.getElementById('pgFlowAnimBtn');
  if (!btn) return;
  btn.className = 'btn btn-sm ' + (_pgFlowAnim ? 'btn-primary' : 'btn-outline');
  btn.style.display = 'inline-flex';
  btn.style.alignItems = 'center';
  btn.style.gap = '5px';
}
// 物料流边判定（排除能量/信号边）
function _pgIsMaterialEdge(edge) {
  var d = (edge.getData && edge.getData()) || {};
  return d.edge_type !== 'energy' && d.edge_type !== 'signal';
}
// 取某条边的可见 line path 的 DOM 元素（直接改 inline style，绕过 X6 attr→重渲/重布线，杜绝抖动）。
function _pgEdgeLineEl(edge) {
  try {
    var view = _pgGraph && _pgGraph.findViewByCell(edge);
    if (!view) return null;
    if (typeof view.findOne === 'function') {
      var el = view.findOne('line');
      if (el) return el;
    }
    if (view.container) return view.container.querySelector('path.x6-edge-line') || view.container.querySelector('path');
  } catch (e) { /* ignore */ }
  return null;
}
// 收集所有物料边的 line DOM 元素（每次 apply/tick 重取，自动适配增删边/重渲）。
function _pgCollectFlowEls() {
  var els = [];
  if (!_pgGraph) return els;
  _pgGraph.getEdges().forEach(function(e) {
    if (!_pgIsMaterialEdge(e)) return;
    var el = _pgEdgeLineEl(e);
    if (el) els.push(el);
  });
  return els;
}
// 按当前开关把动画应用到所有物料边。**只改 SVG path 的 inline style**（不动 X6 attr → 切换不触发
// 整图重渲/重布线，消除「很多地方晃一下」），inline style 优先级又高于全局 reduce-motion 的 `*`
// 规则，故 Windows 关动画时此显式功能仍可手动开。
function _pgApplyFlowAnim() {
  if (!_pgGraph) return;
  var els = _pgCollectFlowEls();
  if (_pgFlowAnim) {
    els.forEach(function(el) { el.style.strokeDasharray = '6 4'; });
    _pgStartFlowRaf();
  } else {
    _pgStopFlowRaf();
    els.forEach(function(el) { el.style.strokeDasharray = 'none'; el.style.strokeDashoffset = ''; });
  }
}
function _pgStartFlowRaf() {
  if (_pgFlowRafId || typeof requestAnimationFrame !== 'function') return;
  var tick = function(ts) {
    _pgFlowRafId = requestAnimationFrame(tick);
    if (ts - _pgFlowLastTs < 66) return;   // ~15fps
    _pgFlowLastTs = ts;
    _pgFlowOffset = (_pgFlowOffset + 2) % 1000;
    if (!_pgGraph || !_pgFlowAnim) return;
    _pgCollectFlowEls().forEach(function(el) {
      el.style.strokeDasharray = '6 4';            // 防 X6 重渲覆盖
      el.style.strokeDashoffset = String(-_pgFlowOffset);
    });
  };
  _pgFlowRafId = requestAnimationFrame(tick);
}
function _pgStopFlowRaf() {
  if (_pgFlowRafId) { cancelAnimationFrame(_pgFlowRafId); _pgFlowRafId = null; }
}
// Q10：就地实时开关——翻转标志 + 持久化 + 启停动画（不重渲，保住未保存的编辑）。
window.pgToggleFlowAnim = async function() {
  _pgFlowAnim = !_pgFlowAnim;
  try { await window.api.settingsControl.setPreference('graph_flow_animation', _pgFlowAnim ? '1' : '0'); } catch (e) { /* 持久化失败不阻断视觉切换 */ }
  _pgApplyFlowAnim();
  _pgUpdateFlowAnimBtn();
};

// 当前选中工艺 == 已存默认工艺时，「设为默认」按钮置灰（已是默认无需重复设置）
function _pgUpdateSetDefaultBtnState() {
  var btn = document.getElementById('pgSetDefaultProcBtn');
  if (!btn) return;
  var isAlready = (_pgCurrentProcessCode || '') === (_pgDefaultProcessCode || '');
  btn.disabled = isAlready;
  btn.style.opacity = isAlready ? '0.45' : '';
  btn.style.cursor = isAlready ? 'not-allowed' : 'pointer';
  btn.title = isAlready
    ? t('当前工艺已是默认显示')
    : t('将当前选中工艺设为进入本页时的默认显示（避免全部工艺节点重叠）；选「全部工艺」时点此清除默认');
}

// leave 钩子：switchPage() 离开此页时调用（Phase 6 UI-5 统一生命周期）
window['leave_page-process-graph'] = function () {
  _pgInvalidateOverlayRequest();
  _pgInvalidateReplayRequest();
  _pgOverlaySnapshotId = null;
  _pgReplayTimeline = null;
  _pgCloseCtxMenu();
  _pgStopFlowRaf();   // #4：离开页面停掉流向动画 rAF，避免常驻空转
  if (_pgGraph) {
    try { _pgGraph.dispose(); } catch (e) { /* ignore */ }
    _pgGraph = null;
  }
  _pgSelectedNodeId = null;
  _pgSubgraphNodeIds = [];
  _pgTaskGenerationDraft = null;
  _pgEditMode = false;
  _pgUndoStack = [];
  _pgPendingChanges = {};
  // 离开工艺组态中心 → 清除会话级编辑 token（用户要求：停留期间验证一次即可，
  // 离开后重入需重新验证）。函数定义在下方，这里通过 window 引用调用以规避声明顺序。
  if (typeof _pgClearEditTokenCache === 'function') _pgClearEditTokenCache();
};

// ── V6.2 W1：四视图与角色可达性 ─────────────────────────────────────────────
function _pgViewModel() {
  return window.GwFeatureModules && window.GwFeatureModules.processGraphView;
}

function _pgRole() {
  return (typeof currentUserInfo !== 'undefined' && currentUserInfo)
    ? String(currentUserInfo.role || '').trim().toLowerCase()
    : '';
}

function _pgAllowedViewModes() {
  var model = _pgViewModel();
  return model && typeof model.allowedModes === 'function' ? model.allowedModes(_pgRole()) : [];
}

function _pgIsViewAllowed(mode) {
  var model = _pgViewModel();
  return !!(model && typeof model.canAccess === 'function' && model.canAccess(_pgRole(), mode));
}

function _pgViewText(key, fallback) {
  return t(key || fallback);
}

function _pgRenderViewModeOptions() {
  var select = document.getElementById('pgViewMode');
  var model = _pgViewModel();
  if (!select || !model) return;
  var allowed = _pgAllowedViewModes();
  var definitions = model.definitions || {};
  select.innerHTML = allowed.map(function (mode) {
    var def = definitions[mode] || {};
    // U1：光写「运行视图/分析视图/组态视图/审计视图」四个词，选之前无从判断该选哪个。
    // 每项补一句功能后缀，把"这个视图能干什么"放进选项本身，而不是只放在选完之后的说明里。
    var suffix = _pgViewText(def.optionSuffixKey, '');
    var label = _pgViewText(def.labelKey, mode) + (suffix ? '（' + suffix + '）' : '');
    return '<option value="' + escapeHtml(mode) + '">' + escapeHtml(label) + '</option>';
  }).join('');
  if (!_pgIsViewAllowed(_pgViewMode)) {
    _pgViewMode = (model.defaultMode && model.defaultMode(_pgRole())) || allowed[0] || 'run';
  }
  select.value = _pgViewMode;
  select.disabled = allowed.length <= 1;
}

function _pgApplyViewMode() {
  var model = _pgViewModel();
  if (!model) return;
  if (!_pgIsViewAllowed(_pgViewMode)) {
    _pgViewMode = (model.defaultMode && model.defaultMode(_pgRole())) || 'run';
  }
  _pgRenderViewModeOptions();
  var roleAllowsMode = _pgIsViewAllowed(_pgViewMode);
  document.querySelectorAll('[data-pg-view-modes]').forEach(function (el) {
    var modes = String(el.getAttribute('data-pg-view-modes') || '').split(',');
    var visible = roleAllowsMode && modes.indexOf(_pgViewMode) !== -1;
    if (el.getAttribute('data-pg-edit-only') === 'true') {
      el.style.display = visible && _pgEditMode ? (el.getAttribute('data-pg-view-display') || 'flex') : 'none';
      return;
    }
    if (_pgEditMode && el.getAttribute('data-pg-config-only') !== 'true') visible = false;
    if (el.getAttribute('data-pg-conditional') === 'true') {
      el.style.display = visible && !!_pgOverlaySnapshotId ? 'inline-flex' : 'none';
      return;
    }
    el.style.display = visible ? (el.getAttribute('data-pg-view-display') || 'inline-flex') : 'none';
  });
  var def = (model.definitions || {})[_pgViewMode] || {};
  var label = document.getElementById('pgViewModeLabel');
  var hint = document.getElementById('pgViewModeHint');
  var role = document.getElementById('pgViewRoleLabel');
  if (label) label.textContent = _pgViewText(def.labelKey, _pgViewMode);
  // U1：说明改两行钳制后仍可能放不下，title 挂全文兜底（钳制只是视觉截断，不丢信息）。
  if (hint) {
    var hintText = _pgViewText(def.descriptionKey, '');
    hint.textContent = hintText;
    if (hintText) hint.setAttribute('title', hintText); else hint.removeAttribute('title');
  }
  if (role) role.textContent = _pgRole() ? (_pgViewText('角色', '角色') + '：' + _pgRole()) : '';
  var selector = document.getElementById('pgViewMode');
  if (selector) selector.value = _pgViewMode;
}

window.pgOnViewModeChange = function (mode) {
  mode = String(mode || '').trim();
  if (!_pgIsViewAllowed(mode)) {
    showToast(t('当前账号无权进入该图谱视图'), 'error');
    _pgApplyViewMode();
    return;
  }
  if (_pgEditMode && mode !== 'config') {
    showToast(t('请先退出组态编辑模式，再切换视图'), 'warning');
    _pgApplyViewMode();
    return;
  }
  _pgViewMode = mode;
  _pgApplyViewMode();
};

// ── 节点类型常量已迁至 pg-node-types.js（R2 首刀，index.html 中紧在本文件前加载）──

// ── 页面入口 ─────────────────────────────────────────────────────────────────
async function renderProcessGraph() {
  var el = getPageContentEl();
  if (!el) return;

  // 销毁旧实例，防止容器复用时 X6 报错
  if (_pgGraph) {
    try { _pgGraph.dispose(); } catch (e) { /* ignore */ }
    _pgGraph = null;
  }
  _pgSelectedNodeId = null;

  // 预加载区域/工段定义缓存 + 设备类目缓存（供属性面板下拉使用）
  _pgLoadAreaStageDefs();
  _pgLoadEquipClasses();
  // 阶段 A：重置工艺过滤状态（离开后重入不保留上次选择，避免混淆）
  _pgCurrentProcessCode = '';

  // 骨架 HTML：工具栏 + 主体（组件坞 + 画布区 + 详情面板）
  el.innerHTML =
    '<div class="page-container" style="flex-direction:column;height:100%">' +
    '<div style="display:flex;flex-direction:column;flex:1;min-height:0;gap:0">' +
      // ── 工具栏 ──────────────────────────────────────────────
      '<div class="pg-toolbar" style="display:flex;align-items:center;gap:10px;padding:10px 16px;flex-wrap:wrap;row-gap:8px;' +
           'background:var(--color-bg-surface,#1C1F2A);border-bottom:1px solid var(--color-border-base,rgba(255,255,255,0.08));flex-shrink:0">' +
        // U1：页壳已经在标题栏写了「工艺组态」，工具栏再写一遍「可视化工艺组态中心」是同一件事说两遍，
        // 白占一整行工具栏宽度、把真正需要读的视图说明挤成省略号。标题只保留页壳那一处。
        '<span id="pgModeLabel" style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-left:4px">' + t('只读模式') + '</span>' +
        '<label for="pgViewMode" style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-left:8px;white-space:nowrap">' + t('工作视图：') + '</label>' +
        '<select id="pgViewMode" ' + gwAction.on('change', 'pg.viewModeChange') + ' aria-describedby="pgViewModeHint" ' +
          'style="font-size:calc(11px * var(--font-scale));background:var(--color-bg-surface);color:var(--color-text-primary);border:1px solid var(--color-border-base);border-radius:4px;padding:2px 6px;cursor:pointer"></select>' +
        '<span id="pgViewModeLabel" style="font-size:calc(11px * var(--font-scale));font-weight:600;color:var(--color-text-regular,#94A1B5)"></span>' +
        '<span id="pgViewRoleLabel" style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)"></span>' +
        // U1：原来是 white-space:nowrap + 单行省略，在"大"字号档（--font-scale:1.42）下
        // 视图说明只剩前几个字，等于把唯一解释"这个视图能干什么"的文案裁掉。改两行钳制 +
        // title 全文兜底：宽度不够时换行而不是截断，鼠标悬停仍可读到完整句子。
        '<span id="pgViewModeHint" role="status" aria-live="polite" style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);max-width:360px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.35"></span>' +
        // 阶段 A：工艺过滤下拉
        '<label style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-left:8px;white-space:nowrap">' + t('工艺：') + '</label>' +
        '<select id="pgProcessFilter" ' + gwAction.on('change', 'pg.processFilterChange') + ' ' +
          'style="font-size:calc(11px * var(--font-scale));background:var(--color-bg-surface);color:var(--color-text-primary);' +
          'border:1px solid var(--color-border-base,rgba(255,255,255,0.12));border-radius:4px;padding:2px 6px;cursor:pointer">' +
          '<option value="">' + t('全部工艺') + '</option>' +
        '</select>' +
        // #5(a)：把当前选中工艺设为进入本页的默认显示，避免「全部工艺」节点重叠成一团；
        //         当前选「全部工艺」时点此=清除默认。
        '<button class="btn btn-outline btn-sm" id="pgSetDefaultProcBtn" ' + gwAction('pg.setDefaultProcess') + ' ' +
          'title="' + t('将当前选中工艺设为进入本页时的默认显示（避免全部工艺节点重叠）；选「全部工艺」时点此清除默认') + '" ' +
          'style="font-size:calc(11px * var(--font-scale));padding:2px 8px;margin-left:4px">' + t('★ 设为默认') + '</button>' +
        '<div style="flex:1"></div>' +
        // 只读模式工具
        '<div id="pgReadTools" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;row-gap:6px">' +
          // Q4：从任务数据编辑器跳入时，显示返回按钮
          '<button class="btn btn-outline btn-sm" id="pgReturnEditorBtn" data-pg-view-modes="run" data-pg-view-display="inline-flex" ' +
            gwAction('pg.returnToEditor') + ' title="' + t('返回任务数据编辑页') + '" ' +
            'style="display:none;border-color:var(--primary);color:var(--primary)">' + t('← 返回数据编辑') + '</button>' +
          '<button class="btn btn-outline btn-sm" data-pg-view-modes="run,analysis,config,audit" ' + gwAction('pg.fitView') + ' title="' + t('适应窗口') + '" style="display:inline-flex;align-items:center;gap:6px">' + icon('maximize',{size:12}) + ' ' + t('适应窗口') + '</button>' +
          '<button class="btn btn-outline btn-sm" data-pg-view-modes="run,analysis,config,audit" ' + gwAction('pg.zoomIn') + '  title="' + t('放大') + '">＋</button>' +
          '<button class="btn btn-outline btn-sm" data-pg-view-modes="run,analysis,config,audit" ' + gwAction('pg.zoomOut') + ' title="' + t('缩小') + '">－</button>' +
          '<button class="btn btn-outline btn-sm" data-pg-view-modes="run,analysis,config,audit" ' + gwAction('pg.reload') + '  title="' + t('刷新图谱') + '" style="display:inline-flex;align-items:center;gap:4px">' + icon('refresh', { size: 13 }) + t('刷新') + '</button>' +
          '<label for="pgOverlaySnapshotSelect" data-pg-view-modes="run,analysis,config,audit" data-pg-view-display="inline-block" style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);white-space:nowrap">' + t('权威证据快照：') + '</label>' +
          '<select id="pgOverlaySnapshotSelect" data-pg-view-modes="run,analysis,config,audit" data-pg-view-display="inline-block" ' + gwAction.on('change', 'pg.overlaySnapshotChange') + ' aria-describedby="pgOverlayStatus" ' +
            'style="max-width:220px;font-size:calc(11px * var(--font-scale));background:var(--color-bg-surface);color:var(--color-text-primary);border:1px solid var(--color-border-base,rgba(255,255,255,0.12));border-radius:4px;padding:2px 6px">' +
            '<option value="">' + t('正在加载可用证据快照…') + '</option></select>' +
          '<button class="btn btn-outline btn-sm" data-pg-view-modes="run,analysis,config,audit" ' + gwAction('pg.loadDataOverlay') + ' title="' + t('按所选权威证据快照叠加图谱') + '">' + t('加载叠加') + '</button>' +
          '<button class="btn btn-outline btn-sm" id="pgClearOverlayBtn" data-pg-view-modes="run,analysis,config,audit" data-pg-conditional="true" ' + gwAction('pg.clearDataOverlay') + ' style="display:none" title="' + t('清除批次数据叠加并恢复图谱样式') + '">' + t('清除叠加') + '</button>' +
          '<button class="btn btn-primary btn-sm" id="pgGraphTaskBtn" data-pg-view-modes="run,analysis" ' + gwAction('pg.openTaskFromSubgraph') + ' title="' + t('Shift+点击选择子图，再从授权生产批次生成任务') + '">' + t('从选中子图生成任务') + '</button>' +
          '<button class="btn btn-outline btn-sm" data-pg-view-modes="run,analysis,config,audit" ' + gwAction('pg.runPhysicsValidation') + ' title="' + t('物理合理性检查：物料是否守恒、流向是否顺重力（不写审计日志）') + '">' + t('物理合理性检查') + '</button>' +
          '<button class="btn btn-outline btn-sm" data-pg-view-modes="run,analysis,config,audit" ' + gwAction('pg.runReadiness') + ' title="' + t('按当前工艺检查图谱工业就绪度，输出逐项可修复清单（不计算总分）') + '">' + t('图谱工业就绪度') + '</button>' +
          '<button class="btn btn-outline btn-sm" data-pg-view-modes="config" ' + gwAction('pg.openPlantCalendar') + ' title="' + t('配置生产日、班次与检修期') + '">' + t('工厂日历') + '</button>' +
          '<button class="btn btn-outline btn-sm" data-pg-view-modes="run,analysis,audit" ' + gwAction('pg.exportDrawing') + ' title="' + t('把当前工艺图纸导出为 PNG 图片（用于打印或嵌入文档）') + '">' + t('导出图纸') + '</button>' +
          '<button class="btn btn-outline btn-sm" data-pg-view-modes="config,audit" ' + gwAction('pg.openVersionMoc') + ' title="' + t('查看活图谱与基线版本差异，发布需走配置变更集四眼流程') + '">' + t('版本差异/MOC') + '</button>' +
          // #7：图谱重要操作（退役 / 重置 / 行业包导入导出）收进「⚙ 图谱管理 ▾」展开菜单，
          //     不再平铺占据工具栏；点按钮展开，菜单内按管理员权限分段显示。
          '<div data-pg-view-modes="config" data-pg-view-display="inline-block" style="position:relative;display:inline-block">' +
            '<button class="btn btn-outline btn-sm" id="pgRetirementBtn" ' + gwAction('pg.toggleGraphMgmtMenu') + ' title="' + t('图谱管理：退役 / 重置 / 行业包导入导出') + '">' + t('图谱管理 ▾') + '</button>' +
            '<div id="pgGraphMgmtMenu" style="display:none;position:absolute;top:calc(100% + 4px);right:0;z-index:2000;min-width:180px;flex-direction:column;gap:2px;background:var(--color-bg-surface,#1C1F2A);border:1px solid var(--color-border-base,rgba(255,255,255,0.12));border-radius:6px;box-shadow:0 8px 24px rgba(0,0,0,0.4);padding:4px">' +
              _pgMgmtMenuItem(t('退役管理'), 'checkRetirement', t('查看图谱退役条件（旧六层 JSON 表停写）'), false) +
              // 阶段 B1 / #6：管理员行业包全套（导入文件 / 导入内置 / 导出当前），系统设置入口已下线
              ((typeof currentUserInfo !== 'undefined' && currentUserInfo && currentUserInfo.role === 'admin')
                ? '<div style="height:1px;background:var(--color-border-subtle,rgba(255,255,255,0.08));margin:3px 0"></div>' +
                  _pgMgmtMenuItem(t('导入行业包'), 'importIndustryPack', t('从 .cgpack 文件导入行业包（含图谱拓扑 + 字典，管理员）'), false) +
                  _pgMgmtMenuItem(t('工艺库（一键装配）'), 'importBundledPack', t('从随软件预制的 18+ 套标准工艺中一键装配（管理员）'), false) +
                  _pgMgmtMenuItem(t('导出当前工艺'), 'exportCurrentProcess', t('按当前工艺范围导出行业包（.cgpack，含字段名与区间，请按保密规定流转）'), false) +
                  '<div style="height:1px;background:var(--color-border-subtle,rgba(255,255,255,0.08));margin:3px 0"></div>' +
                  // #1/#10：仅重置内置针状焦+未分类范围，不影响其它已导入工艺包
                  _pgMgmtMenuItem(t('重置为内置图谱'), 'resetToBuiltin', t('重置内置针状焦工艺图谱及未分类节点（不影响其它已导入工艺包 · 管理员 · 不可撤销）'), true)
                : '') +
            '</div>' +
          '</div>' +
          '<button class="btn btn-outline btn-sm" data-pg-view-modes="config" ' + gwAction('pg.toggleDictDrawer') + ' title="' + t('管理区域/工段/原料/产品/字段字典') + '">' + t('字典管理') + '</button>' +
           '<button class="btn btn-outline btn-sm" data-pg-view-modes="config" ' + gwAction('pg.openDeviceEventPanel') + ' title="' + t('装置级工况事件记录（与任务无关的设备事件）') + '">' + t('事件记录') + '</button>' +
           '<button class="btn btn-outline btn-sm" data-pg-view-modes="analysis" ' + gwAction('pg.runRootCausePath') + ' title="' + t('查看选中异常节点的传播与根因证据路径') + '">' + t('根因证据路径') + '</button>' +
           // Q10：介质流向动画开关（就地实时切换，持久化 graph_flow_animation；状态由 _pgUpdateFlowAnimBtn 回显）
          '<button class="btn btn-outline btn-sm" id="pgFlowAnimBtn" data-pg-view-modes="run,analysis,config,audit" ' + gwAction('pg.toggleFlowAnim') + ' title="' + t('开关物料流向「蚂蚁线」动画（示意工艺流向）') + '" style="display:inline-flex;align-items:center;gap:5px">' + icon('activity', { size: 13 }) + t('流向动画') + '</button>' +
          '<button class="btn btn-primary btn-sm" data-pg-view-modes="config" data-pg-config-only="true" ' + gwAction('pg.enterEditMode') + ' title="' + t('进入编辑模式（需二次验证）') + '" style="display:inline-flex;align-items:center;gap:4px">' + icon('edit', { size: 13 }) + t('编辑图谱') + '</button>' +
        '</div>' +
        // 编辑模式工具（默认隐藏）
        '<div id="pgEditTools" data-pg-view-modes="config" data-pg-edit-only="true" style="display:none;gap:6px;align-items:center;flex-wrap:wrap;row-gap:6px">' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('pg.undo') + ' title="' + t('撤销 (Ctrl+Z)') + '" id="pgUndoBtn">' + t('↩ 撤销') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('pg.toggleStencil') + ' title="' + t('显示/隐藏组件坞') + '" id="pgStencilToggleBtn">' + t('组件坞') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('pg.addNodeDialog') + ' title="' + t('手动添加节点（对话框）') + '">' + t('＋ 节点') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('pg.openCodeRuleEditor') + ' title="' + t('配置位号自动生成规则') + '" style="display:inline-flex;align-items:center;gap:6px">' + icon('settings',{size:12}) + ' ' + t('编号规则') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('pg.toggleDictDrawer') + ' title="' + t('管理区域/工段/原料/产品/字段字典') + '">' + t('字典管理') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('pg.openDeviceEventPanel') + ' title="' + t('装置级工况事件记录') + '">' + t('事件记录') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('pg.importDxf') + ' title="' + t('从 DXF/P&ID 图纸自动提取拓扑候选（需人工校对）') + '">' + t('导入 DXF') + '</button>' +
          '<button class="btn btn-danger btn-sm"  ' + gwAction('pg.saveChanges') + ' id="pgSaveBtn" style="display:none">' + t('保存变更') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('pg.exitEditMode') + ' title="' + t('退出编辑模式') + '">' + t('✕ 退出编辑') + '</button>' +
        '</div>' +
        '<div id="pgStatsLabel" style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);padding:0 8px"></div>' +
        '<div id="pgOverlayStatus" role="status" aria-live="polite" style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);padding:0 8px"></div>' +
      '</div>' +
      '<div id="pgOverlayDetails" class="data-panel" style="display:none;margin:8px 16px;padding:8px 10px;max-height:180px;overflow:auto"></div>' +
      // V6.2 W2：时间轴留在图谱中心；只显示主进程分桶结果与证据 lane，不把原始 historian 点写入 DOM。
      '<div id="pgReplayPanel" data-pg-view-modes="run,analysis,config,audit" data-pg-conditional="true" class="data-panel" style="display:none;margin:0 16px 8px;padding:8px 10px;max-height:300px;overflow:auto">' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">' +
          '<span style="font-weight:700;font-size:calc(12px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + t('批次时间轴回放') + '</span>' +
          '<span id="pgReplayStatus" role="status" aria-live="polite" style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)"></span>' +
          '<span id="pgReplayWindowLabel" style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)"></span>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">' +
          '<label for="pgReplayCursor" style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);white-space:nowrap">' + t('时间轴游标') + '</label>' +
          '<input id="pgReplayCursor" type="range" min="0" max="0" value="0" step="1" ' + gwAction.on('input', 'pg.replayCursorChange') + ' aria-describedby="pgReplayCursorLabel" style="flex:1;min-width:180px">' +
          '<span id="pgReplayCursorLabel" style="min-width:180px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#94A1B5)"></span>' +
        '</div>' +
        '<div id="pgReplayDetails"></div>' +
      '</div>' +
      // V6.2 W3：根因证据路径留在图谱中心；只展示快照内结构与分级证据，不输出因果总分。
      '<div id="pgRootCausePanel" data-pg-view-modes="analysis" data-pg-conditional="true" class="data-panel" style="display:none;margin:0 16px 8px;padding:8px 10px;max-height:360px;overflow:auto">' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">' +
          '<span style="font-weight:700;font-size:calc(12px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + t('异常传播与根因证据路径') + '</span>' +
          '<span id="pgRootCauseStatus" role="status" aria-live="polite" style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)"></span>' +
        '</div>' +
        '<div id="pgRootCauseDetails"></div>' +
      '</div>' +
      // ── 图例说明 ─────────────────────────────────────────────
      '<div style="display:flex;align-items:center;gap:16px;padding:6px 16px;' +
           'background:var(--color-bg-base,#12151C);border-bottom:1px solid var(--color-border-subtle,rgba(255,255,255,0.04));flex-shrink:0;flex-wrap:wrap">' +
        _pgLegendItem('#10B981', 'solid', t('物料流')) +
        _pgLegendItem('#F59E0B', 'dashed', t('能量流')) +
        _pgLegendItem('#3B82F6', 'dotted', t('信号流')) +
        '<div style="width:1px;height:14px;background:var(--color-border-base,rgba(255,255,255,0.08))"></div>' +
        '<span style="display:inline-flex;align-items:center;gap:4px;font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)"><span class="status-light is-off"></span>' + t('反馈回路') + '</span>' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + t('· 点击节点查看详情 · 滚轮缩放 · 拖拽平移') + '</span>' +
      '</div>' +
      // ── 主体 ─────────────────────────────────────────────────
      '<div style="display:flex;flex:1;min-height:0;overflow:hidden">' +
        // 组件坞（编辑模式时展开，默认收起）
        '<div id="pgStencilPanel" style="width:0">' +
          '<div id="pgStencilInner">' +
            '<div class="pg-stencil-header">' + icon('grid', { size: 13 }) + ' <span>' + t('组件坞') + '</span></div>' +
            '<div id="pgStencilGroups"></div>' +
          '</div>' +
        '</div>' +
        // 画布区（加拖拽接收事件）
        '<div id="pgCanvasWrap" style="flex:1;position:relative;overflow:hidden;' +
             'background:var(--color-bg-base,#12151C)">' +
          '<div id="pgCanvas" style="width:100%;height:100%"></div>' +
          // B2 showpiece：画布缩放控制条（右下浮层；纯 X6 API 调用，不喂颜色给节点 attrs，守颜色铁律）
          '<div id="pgZoomCtl" class="pg-zoom-ctl">' +
            '<button class="pg-zoom-btn" ' + gwAction('pg.zoomIn') + ' title="' + t('放大') + '" aria-label="' + t('放大') + '">' + icon('plus', { size: 15 }) + '</button>' +
            '<button class="pg-zoom-btn" ' + gwAction('pg.zoomOut') + ' title="' + t('缩小') + '" aria-label="' + t('缩小') + '">' + icon('minus', { size: 15 }) + '</button>' +
            '<button class="pg-zoom-btn pg-zoom-btn-wide" ' + gwAction('pg.zoomFit') + ' title="' + t('适应窗口') + '" aria-label="' + t('适应窗口') + '">' + t('适应') + '</button>' +
            '<button class="pg-zoom-btn pg-zoom-btn-wide" ' + gwAction('pg.zoomReset') + ' title="' + t('实际大小') + '" aria-label="' + t('实际大小') + '">100%</button>' +
          '</div>' +
          // #5(c)：空状态覆盖层（绝对定位于画布之上）。空状态改用它显示，**绝不替换 #pgCanvas 的 innerHTML**——
          //         后者会销毁 X6 挂载 DOM，导致此后切换工艺时 addNode 加进坏掉的图、整页白屏（须刷新才恢复）。
          '<div id="pgEmptyOverlay" style="display:none;position:absolute;inset:0;z-index:5;flex-direction:column;' +
               'align-items:center;justify-content:center;gap:14px;text-align:center;' +
               'background:var(--color-bg-base,#12151C);color:var(--color-text-muted,#5C6A7F)"></div>' +
          // 工程图标题栏 + 图例（HTML 覆盖层，不随画布平移缩放漂移；pointer-events:none 不挡画布操作）
          '<div id="pgTitleBlock" style="display:none;position:absolute;left:10px;bottom:10px;z-index:6;' +
               'pointer-events:none;font-size:calc(11px * var(--font-scale));' +
               'background:var(--color-bg-surface,#1C1F2A);border:1px solid var(--color-border-base,rgba(255,255,255,0.10));' +
               'border-radius:6px;box-shadow:0 2px 10px rgba(0,0,0,0.25);overflow:hidden"></div>' +
        '</div>' +
        // 详情面板（默认隐藏）
        '<div id="pgDetailPanel" style="width:0;overflow:hidden;transition:width 0.25s ease;' +
             'background:var(--color-bg-surface,#1C1F2A);border-left:1px solid var(--color-border-base,rgba(255,255,255,0.08));flex-shrink:0">' +
          '<div id="pgDetailInner" style="width:280px;height:100%;overflow-y:auto;padding:16px;box-sizing:border-box"></div>' +
        '</div>' +
        // 字典管理抽屉（默认收起）
        '<div id="pgDictDrawer" style="width:0;overflow:hidden;transition:width 0.25s ease;' +
             'background:var(--color-bg-surface,#1C1F2A);border-left:1px solid var(--color-border-base,rgba(255,255,255,0.08));flex-shrink:0">' +
          '<div id="pgDictInner" style="width:100%;height:100%;display:flex;flex-direction:column;box-sizing:border-box">' +
            '<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;' +
                 'border-bottom:1px solid var(--color-border-base,rgba(255,255,255,0.08));flex-shrink:0">' +
              '<span style="font-weight:700;font-size:calc(13px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + t('字典管理') + '</span>' +
              '<button class="btn btn-outline btn-xs" ' + gwAction('pg.toggleDictDrawer') + '>' + t('✕ 关闭') + '</button>' +
            '</div>' +
            '<div style="display:flex;border-bottom:1px solid var(--color-border-base,rgba(255,255,255,0.08));flex-shrink:0">' +
              '<button id="pgDictTabBtn_area" ' + gwAction('pg.dictSwitchTab', 'area') + ' style="flex:1;padding:8px 2px;background:transparent;border:none;border-bottom:2px solid var(--primary,#6366F1);color:var(--primary,#6366F1);font-weight:500;cursor:pointer;font-size:calc(11px * var(--font-scale))">' + t('区域') + '</button>' +
              '<button id="pgDictTabBtn_stage" ' + gwAction('pg.dictSwitchTab', 'stage') + ' style="flex:1;padding:8px 2px;background:transparent;border:none;border-bottom:2px solid transparent;color:var(--color-text-secondary,#6B7280);cursor:pointer;font-size:calc(11px * var(--font-scale))">' + t('工段') + '</button>' +
              '<button id="pgDictTabBtn_raw" ' + gwAction('pg.dictSwitchTab', 'raw') + ' style="flex:1;padding:8px 2px;background:transparent;border:none;border-bottom:2px solid transparent;color:var(--color-text-secondary,#6B7280);cursor:pointer;font-size:calc(11px * var(--font-scale))">' + t('原料') + '</button>' +
              '<button id="pgDictTabBtn_product" ' + gwAction('pg.dictSwitchTab', 'product') + ' style="flex:1;padding:8px 2px;background:transparent;border:none;border-bottom:2px solid transparent;color:var(--color-text-secondary,#6B7280);cursor:pointer;font-size:calc(11px * var(--font-scale))">' + t('产品') + '</button>' +
              '<button id="pgDictTabBtn_field" ' + gwAction('pg.dictSwitchTab', 'field') + ' style="flex:1;padding:8px 2px;background:transparent;border:none;border-bottom:2px solid transparent;color:var(--color-text-secondary,#6B7280);cursor:pointer;font-size:calc(11px * var(--font-scale))">' + t('字段') + '</button>' +
              '<button id="pgDictTabBtn_equipclass" ' + gwAction('pg.dictSwitchTab', 'equipclass') + ' style="flex:1;padding:8px 2px;background:transparent;border:none;border-bottom:2px solid transparent;color:var(--color-text-secondary,#6B7280);cursor:pointer;font-size:calc(11px * var(--font-scale))">' + t('设备类目') + '</button>' +
              '<button id="pgDictTabBtn_propCorr" ' + gwAction('pg.dictSwitchTab', 'propCorr') + ' style="flex:1;padding:8px 2px;background:transparent;border:none;border-bottom:2px solid transparent;color:var(--color-text-secondary,#6B7280);cursor:pointer;font-size:calc(11px * var(--font-scale))">' + t('物性关联式') + '</button>' +
              '<button id="pgDictTabBtn_unit" ' + gwAction('pg.dictSwitchTab', 'unit') + ' style="flex:1;padding:8px 2px;background:transparent;border:none;border-bottom:2px solid transparent;color:var(--color-text-secondary,#6B7280);cursor:pointer;font-size:calc(11px * var(--font-scale))">' + t('单位') + '</button>' +
            '</div>' +
            // 统一三段式：容器为 flex 列，激活 panel flex:1 撑满到抽屉底部（display 由 _pgDictSwitchTab 切 flex/none）
            '<div style="flex:1;min-height:0;display:flex;flex-direction:column">' +
              '<div id="pgDictPanel_area" style="padding:12px;box-sizing:border-box;flex:1;min-height:0;display:flex;flex-direction:column"></div>' +
              '<div id="pgDictPanel_stage" style="padding:12px;box-sizing:border-box;flex:1;min-height:0;flex-direction:column;display:none"></div>' +
              '<div id="pgDictPanel_raw" style="padding:12px;box-sizing:border-box;flex:1;min-height:0;flex-direction:column;display:none"></div>' +
              '<div id="pgDictPanel_product" style="padding:12px;box-sizing:border-box;flex:1;min-height:0;flex-direction:column;display:none"></div>' +
              '<div id="pgDictPanel_field" style="padding:12px;box-sizing:border-box;flex:1;min-height:0;flex-direction:column;display:none"></div>' +
              '<div id="pgDictPanel_equipclass" style="padding:12px;box-sizing:border-box;flex:1;min-height:0;flex-direction:column;display:none"></div>' +
              '<div id="pgDictPanel_propCorr" style="padding:12px;box-sizing:border-box;flex:1;min-height:0;flex-direction:column;display:none"></div>' +
              '<div id="pgDictPanel_unit" style="padding:12px;box-sizing:border-box;flex:1;min-height:0;flex-direction:column;display:none"></div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '</div></div>';

  _pgRenderViewModeOptions();
  _pgApplyViewMode();

  // P1-4：#pgCanvasWrap 一元素三事件（dragover/drop/dragleave），基建每元素只支持单一
  // data-action，走原生 addEventListener 委托；renderProcessGraph 每次进页面重建该元素，
  // 故每次都重新 attach，不会重复累积。
  var _pgCanvasWrap = document.getElementById('pgCanvasWrap');
  if (_pgCanvasWrap) {
    _pgCanvasWrap.addEventListener('dragover', pgCanvasDragOver);
    _pgCanvasWrap.addEventListener('drop', pgCanvasDrop);
    _pgCanvasWrap.addEventListener('dragleave', pgCanvasDragLeave);
  }

  // 等 DOM 稳定后初始化 X6
  setTimeout(function () { _pgInitGraph(); }, 50);
}

function _pgLegendItem(color, dashCode, label) {
  var dashStyle = dashCode === 'dashed' ? 'border-top:2px dashed ' + color
                : dashCode === 'dotted' ? 'border-top:2px dotted ' + color
                : 'border-top:2px solid ' + color;
  return '<div style="display:flex;align-items:center;gap:6px">' +
    '<div style="width:28px;height:0;' + dashStyle + '"></div>' +
    '<span style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + escapeHtml(label) + '</span>' +
  '</div>';
}

// ── 全局错误监听（仅挂一次，把静默错误暴露成 toast，便于调试）─────────────
var _pgErrHookInstalled = false;
function _pgInstallErrorHook() {
  if (_pgErrHookInstalled) return;
  _pgErrHookInstalled = true;
  window.addEventListener('unhandledrejection', function(ev) {
    var msg = ev.reason && ev.reason.message ? ev.reason.message : String(ev.reason);
    if (typeof showToast === 'function') showToast(t('未捕获Promise错误: ') + msg, 'error', 6000);
    console.error('[unhandledrejection]', ev.reason);
  });
}

// ── X6 初始化 ──────────────────────────────────────────────────────────────
async function _pgInitGraph() {
  _pgInstallErrorHook();
  // 检查 X6 是否已加载
  if (typeof window.X6 === 'undefined' || !window.X6.Graph) {
    var canvasEl = document.getElementById('pgCanvas');
    if (canvasEl) {
      canvasEl.innerHTML =
        '<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;' +
             'height:100%;color:var(--color-status-warning,#F59E0B);gap:12px">' +
          '<div style="margin-bottom:8px">' + icon('alert',{size:32,color:'var(--warning)'}) + '</div>' +
          '<div style="font-size:calc(14px * var(--font-scale))">' + t('AntV X6 库未加载') + '</div>' +
          '<div style="font-size:calc(12px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + t('请先运行 ') + '<code>npm install</code>' + t(' 安装依赖') + '</div>' +
        '</div>';
    }
    return;
  }

  var container = document.getElementById('pgCanvas');
  if (!container) return;
  var wrap = document.getElementById('pgCanvasWrap');
  var w = wrap ? wrap.clientWidth  : 800;
  var h = wrap ? wrap.clientHeight : 600;

  // P&ID 符号注册（幂等，全局一次）——必须在任何 addNode(shape:'pid') 之前
  if (typeof registerPidSymbols === 'function') registerPidSymbols();

  // ── 创建 Graph 实例 ───────────────────────────────────────────────────────
  _pgGraph = new window.X6.Graph({
    container: container,
    width:  w,
    height: h,
    autoResize: true,   // 容器尺寸变化（如详情面板展开/收起）时自动更新 SVG + 坐标系
    // X6 背景色同样不能用 var()（SVG/canvas 取不到）——解析成具体色值随主题翻转
    background: { color: _pgCssColor('--color-bg-base', 'var(--color-legacy-12151c)') },
    grid: { visible: false },
    // 只读模式：禁止节点/边拖动、变形，但允许画布平移和滚轮缩放
    interacting: {
      nodeMovable:      false,
      edgeMovable:      false,
      edgeLabelMovable: false,
      arrowheadMovable: false,
      vertexMovable:    false,
      vertexAddable:    false,
      vertexDeletable:  false,
    },
    panning: {
      enabled: true,
      eventTypes: ['leftMouseDown'],
    },
    mousewheel: {
      enabled: true,
      zoomAtMousePosition: true,
      modifiers: null,
      minScale: 0.2,
      maxScale: 4,
    },
    // 连线样式全局默认
    connecting: { enabled: false },
    // 选中样式：蓝色 glow
    selecting: { enabled: false },
  });

  // 窗口 resize 时自动调整画布尺寸
  var _pgResizeObserver = null;
  if (typeof ResizeObserver !== 'undefined' && wrap) {
    _pgResizeObserver = new ResizeObserver(function () {
      if (_pgGraph) {
        _pgGraph.resize(wrap.clientWidth, wrap.clientHeight);
      }
    });
    _pgResizeObserver.observe(wrap);
  }

  // ── 节点点击事件 → 展开详情面板 ─────────────────────────────────────────
  _pgGraph.on('node:click', function (params) {
    var cell = params.node || (params.e && params.cell);
    if (!cell) return;
    if (params.e && params.e.shiftKey) _pgToggleSubgraphNode(cell.id);
    else _pgSetSubgraphSelection([cell.id]);
    // B4修复：重置 panning 状态，防止 autoResize 触发后 panning 状态锁住后续点击
    try {
      _pgGraph.disablePanning();
      _pgGraph.enablePanning();
    } catch (e) { /* X6 版本差异忽略 */ }
    _pgSelectNode(cell.id).catch(function(err) {
      showToast(t('属性栏错误: ') + (err && err.message ? err.message : String(err)), 'error');
      console.error('[pgSelectNode]', err);
    });
  });

  // #4④：节点 hover 浮层 tooltip —— label 因 textWrap ellipsis 截断时，悬停看全名 + 编码 + 介质
  _pgGraph.on('node:mouseenter', function (params) {
    var cell = params.node || (params.e && params.cell);
    if (!cell) return;
    var nd = cell.getData && cell.getData();
    if (!nd) return;
    _pgShowNodeTooltip(nd, params.e);
  });
  _pgGraph.on('node:mouseleave', function () { _pgHideNodeTooltip(); });
  _pgGraph.on('node:mousemove', function (params) {
    if (params && params.e) _pgMoveNodeTooltip(params.e);
  });

  // 点击空白处：收起详情面板
  _pgGraph.on('blank:click', function () {
    _pgCloseDetailPanel();
    _pgSelectedNodeId = null;
  });

  // #5(a)：若已配置「默认工艺」，进入页面即过滤到它（避免「全部工艺」节点重叠一团）；
  //         未配置 → 保持 '' = 全部工艺（向后兼容）。持久配置，与「不记忆上次临时选择」不冲突。
  try {
    var _defProcResult = await window.api.settingsControl.getPreference('graph_default_process_code');
    var _defProc = _defProcResult && _defProcResult.ok ? _defProcResult.data : _defProcResult;
    _pgDefaultProcessCode = _defProc || '';
    if (_defProc) _pgCurrentProcessCode = _defProc;
  } catch (_e) { /* 读取失败保持全部工艺 */ }

  // 阶段 A：初始化工艺过滤下拉（await：内部会校验默认工艺是否仍存在，杜绝渲染落空）
  await _pgLoadProcessFilter();

  // Q10：渲染前刷新介质流向动画开关 + 回显工具栏按钮态
  await _pgLoadFlowAnimFlag();
  _pgUpdateFlowAnimBtn();

  // ── 加载数据并渲染 ────────────────────────────────────────────────────────
  await _pgLoadAndRender();
  await _pgLoadOverlayCandidates();
  // Q4：初始化后检查返回按钮
  _pgCheckReturnBtn();
}

// ── 数据加载与渲染 ──────────────────────────────────────────────────────────
async function _pgLoadAndRender() {
  if (!_pgGraph) return;
  var statsLabel = document.getElementById('pgStatsLabel');

  try {
    var result = await window.api.graph.listAll(_pgCurrentProcessCode || undefined);
    if (!result || !result.ok) {
      _pgShowEmptyState(t('数据加载失败：') + gwApiErr(result, t('未知错误')));
      return;
    }

    var nodes = (result.data && result.data.nodes) ? result.data.nodes : [];
    var edges = (result.data && result.data.edges) ? result.data.edges : [];

    if (statsLabel) {
      statsLabel.textContent = nodes.length + t(' 个节点 · ') + edges.length + t(' 条边');
    }

    if (nodes.length === 0) {
      _pgShowEmptyState(t('当前工艺暂无节点。可从工艺库一键装配标准工艺，或切换到其它工艺/「全部工艺」查看。'), { libraryCta: true });
      return;
    }

    // #5(c)：有节点 → 隐藏空状态覆盖层（之前若残留），再清空旧单元重绘
    _pgHideEmptyState();
    // #B3-5a：挂载/切页重绘期间先遮挡画布，待节点定位 + zoomToFit 完成后再显，根除首帧黑闪
    // （X6 在写入具体 fill / 完成视口定位之前会有一帧落在 (0,0) 默认黑色文本 + 未定位节点，
    //  表现为左上角黑长条闪一下）。比单纯给 <text> 兜底 CSS 更彻底（覆盖文本/矩形/视口跳）。
    var _pgCanvasEl = document.getElementById('pgCanvas');
    if (_pgCanvasEl) _pgCanvasEl.style.visibility = 'hidden';
    // 清空旧内容
    _pgGraph.clearCells();

    // G2：「全部工艺」下先按工艺算分区偏移。各工艺的 x/y 是各自独立布置的，
    // 直接照原坐标画必然叠成一团（代码里早就承认过这件事，只是当时用"设默认工艺"回避）。
    _pgComputeProcessPartitions(nodes);

    // 批量添加节点
    nodes.forEach(function (nd) {
      _pgGraph.addNode(_pgBuildNodeConfig(nd));
    });
    // G2：分区标题带（在节点之后加，保证压在节点层之下不挡交互）
    _pgAddPartitionLabels();

    // 批量添加边
    edges.forEach(function (ed) {
      _pgGraph.addEdge(_pgBuildEdgeConfig(ed));
    });

    // #4：边就绪后启动/同步流向动画（rAF 驱动 strokeDashoffset）
    _pgApplyFlowAnim();

    // 自动适应视图
    _pgGraph.centerContent();
    _pgGraph.zoomToFit({ padding: 40 });

    // #B3-5a：定位完成后，double rAF 等浏览器把已定位的帧画好再显画布（避免显出未定位的一帧）
    if (_pgCanvasEl) {
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { _pgCanvasEl.style.visibility = ''; });
      });
    }

    // 工程图标题栏 + 图例（有节点时显示）
    _pgUpdateTitleBlock(nodes.length, edges.length);

    // 跨页跳转：消费来自「任务数据编辑」页的待选中节点
    if (window._pgPendingSelectNodeId) {
      var _pendId = window._pgPendingSelectNodeId;
      window._pgPendingSelectNodeId = null;
      setTimeout(function () {
        var cell = _pgGraph && (_pgGraph.getCellById(_pendId) || _pgGraph.getCellById(_pendId));
        if (cell) {
          _pgSelectNode(_pendId);
          try {
            _pgGraph.zoomTo(1.1);
            _pgGraph.centerCell(cell);
          } catch (e) { /* 居中失败不影响选中 */ }
        }
      }, 80);
    }

  } catch (e) {
    // #B3-5a：异常路径务必恢复画布可见性，否则遮挡闸会把画布永久藏起来
    var _pgC = document.getElementById('pgCanvas');
    if (_pgC) _pgC.style.visibility = '';
    _pgShowEmptyState(t('加载图谱数据出错：') + (e && e.message ? e.message : String(e)));
  }
}

// B2 showpiece：画布缩放控制（纯 X6 API，相对/绝对缩放 + 适应视图；不涉及任何节点着色）
window.pgZoomIn = function () { if (_pgGraph) { try { _pgGraph.zoom(0.15); } catch (e) {} } };
window.pgZoomOut = function () { if (_pgGraph) { try { _pgGraph.zoom(-0.15); } catch (e) {} } };
window.pgZoomReset = function () { if (_pgGraph) { try { _pgGraph.zoomTo(1); } catch (e) {} } };
window.pgZoomFit = function () { if (_pgGraph) { try { _pgGraph.zoomToFit({ padding: 40, maxScale: 1.5 }); } catch (e) {} } };

// E5a：只把后端事实包映射为画布样式；无测点、黄金或协调运行时不使用设计值补造。
function _pgOverlayColor(slot, grade) {
  if (slot && slot.standardized_deviation != null) { var d = Math.abs(Number(slot.standardized_deviation)); return d <= 1 ? 'var(--color-success,#10B981)' : d <= 3 ? 'var(--color-warning,#F59E0B)' : 'var(--color-danger,#EF4444)'; }
  return ({ A:'var(--color-success,#10B981)', B:'var(--color-warning,#F59E0B)', C:'var(--color-warning,#F97316)', BLOCKED:'var(--color-danger,#EF4444)' })[grade] || 'var(--color-text-muted,#64748B)';
}
function _pgAdjustmentColor(v) { if (v == null) return 'var(--color-text-muted,#64748B)'; return Math.abs(v) <= 1e-9 ? 'var(--color-success,#10B981)' : v > 0 ? 'var(--color-warning,#F59E0B)' : 'var(--color-danger,#EF4444)'; }
// D1：状态区可带一个去处按钮。空态只说"没有"是死路，必须能一键走到产生它的地方。
function _pgOverlayStatus(text, cta) {
  var el = document.getElementById('pgOverlayStatus');
  if (!el) return;
  if (!cta) { el.textContent = text || ''; return; }
  el.innerHTML = escapeHtml(text || '')
    + ' <button class="btn btn-outline btn-sm" style="margin-left:6px" ' + gwAction(cta.action) + '>'
    + escapeHtml(cta.label) + '</button>';
}
function _pgFormatOverlayQuantity(slot, value) {
  if (value == null || !isFinite(Number(value))) return t('无观测值');
  var text = typeof window.formatQuantity === 'function' ? window.formatQuantity(slot.field_code, Number(value)) : String(value);
  return text + (slot.unit ? ' ' + slot.unit : '');
}
function _pgPrimaryMetricSlot(node) {
  var slots = Array.isArray(node && node.metric_slots) ? node.metric_slots : [];
  var code = node && node.primary_metric_field_code;
  return slots.filter(function(slot) { return slot && slot.field_code === code; })[0] || null;
}
function _pgOverlaySummary(data, nodeCount) {
  var a = data.authority || {}, b = data.batch || {};
  return t('快照 {snapshot} · 批次 {batch} · 已叠加 {count} 个主指标；节点颜色表示标准化偏差，边颜色表示协调调整量。', {
    snapshot: a.snapshot_id || t('未知'), batch: b.batch_no || b.id || t('未知'), count: nodeCount,
  });
}
function _pgRenderOverlayDetails(data) {
  var host = document.getElementById('pgOverlayDetails');
  if (!host) return;
  var authority = data.authority || {};
  var rows = (Array.isArray(data.nodes) ? data.nodes : []).map(function(node) { return _pgPrimaryMetricSlot(node); }).filter(Boolean).slice(0, 24);
  var slotRows = rows.map(function(slot) {
    var quality = slot.quality || {};
    var delta = _pgFormatOverlayQuantity(slot, slot.golden_delta);
    var z = slot.standardized_deviation == null ? t('不可用') : String(slot.standardized_deviation);
    var observed = slot.observed_at != null && String(slot.observed_at).trim()
      ? String(slot.observed_at)
      : slot.relative_sample_time_minutes != null
        ? t('相对取样时间 {minutes} 分钟', { minutes: slot.relative_sample_time_minutes })
        : t('未知');
    return '<tr><td>' + escapeHtml(String(slot.field_name || slot.field_code || t('未知'))) + '</td><td>' + escapeHtml(_pgFormatOverlayQuantity(slot, slot.value)) + '</td><td>' + escapeHtml(String(slot.role || slot.slot || t('未知'))) + '</td><td>' + escapeHtml(String(quality.value_status || t('未知'))) + '</td><td>' + escapeHtml(observed) + '</td><td>' + escapeHtml(delta) + '</td><td>' + escapeHtml(z) + '</td></tr>';
  }).join('');
  var edgeRows = (Array.isArray(data.edges) ? data.edges : []).filter(function(edge) { return edge.reconciliation_adjustment != null || edge.reconciliation_residual != null; }).slice(0, 12).map(function(edge) {
    return '<tr><td>' + escapeHtml(String(edge.flow_field_code || t('未绑定流量字段'))) + '</td><td>' + escapeHtml(edge.reconciliation_adjustment == null ? t('不可用') : String(edge.reconciliation_adjustment)) + '</td><td>' + escapeHtml(edge.reconciliation_residual == null ? t('不可用') : String(edge.reconciliation_residual)) + '</td><td>' + escapeHtml(edge.reconciliation_residual_zscore == null ? t('不可用') : String(edge.reconciliation_residual_zscore)) + '</td></tr>';
  }).join('');
  host.innerHTML = '<div style="font-weight:600;margin-bottom:6px">' + escapeHtml(t('证据快照 {snapshot}', { snapshot: authority.snapshot_id || t('未知') })) + '</div>' +
    '<div class="table-wrapper"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('主指标字段')) + '</th><th>' + escapeHtml(t('值与单位')) + '</th><th>' + escapeHtml(t('角色')) + '</th><th>' + escapeHtml(t('质量')) + '</th><th>' + escapeHtml(t('观测时间')) + '</th><th>' + escapeHtml(t('黄金差值')) + '</th><th>' + escapeHtml(t('标准化偏差')) + '</th></tr></thead><tbody>' + (slotRows || '<tr><td colspan="7">' + escapeHtml(t('没有可显示的主指标')) + '</td></tr>') + '</tbody></table></div>' +
    '<div style="font-weight:600;margin:8px 0 6px">' + escapeHtml(t('边协调事实')) + '</div><div class="table-wrapper"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('流量字段')) + '</th><th>' + escapeHtml(t('协调调整量')) + '</th><th>' + escapeHtml(t('正式残差')) + '</th><th>' + escapeHtml(t('残差标准分')) + '</th></tr></thead><tbody>' + (edgeRows || '<tr><td colspan="4">' + escapeHtml(t('没有已引用的协调运行')) + '</td></tr>') + '</tbody></table></div>';
  host.style.display = '';
}

function _pgReplayBucketForCursor(series, cursor) {
  var buckets = Array.isArray(series && series.buckets) ? series.buckets : [];
  if (!buckets.length) return null;
  return buckets.filter(function (bucket) { return Number(bucket.index) === Number(cursor); })[0]
    || buckets.filter(function (bucket) { return Number(bucket.index) <= Number(cursor); }).slice(-1)[0]
    || buckets[0];
}
function _pgReplayCell(value) {
  return value == null ? t('不可用') : escapeHtml(String(value));
}
function _pgReplayTable(heads, rows, emptyText) {
  return '<div class="table-wrapper"><table class="gw-table"><thead><tr>' + heads.map(function (head) { return '<th>' + escapeHtml(head) + '</th>'; }).join('') + '</tr></thead><tbody>' +
    (rows.length ? rows.join('') : '<tr><td colspan="' + heads.length + '">' + escapeHtml(emptyText || t('暂无数据')) + '</td></tr>') +
    '</tbody></table></div>';
}
function _pgRenderReplayDetails(timeline, cursor) {
  var host = document.getElementById('pgReplayDetails');
  var slider = document.getElementById('pgReplayCursor');
  var cursorLabel = document.getElementById('pgReplayCursorLabel');
  var windowLabel = document.getElementById('pgReplayWindowLabel');
  var status = document.getElementById('pgReplayStatus');
  if (!host || !timeline) return;
  var bucketCount = Number(timeline.window && timeline.window.bucket_count) || 0;
  var safeCursor = Math.max(0, Math.min(Math.max(0, bucketCount - 1), Number(cursor) || 0));
  if (slider) { slider.max = String(Math.max(0, bucketCount - 1)); slider.value = String(safeCursor); }
  var metrics = Array.isArray(timeline.lanes && timeline.lanes.metrics) ? timeline.lanes.metrics : [];
  var cursorBucket = null;
  metrics.some(function (series) { cursorBucket = _pgReplayBucketForCursor(series, safeCursor); return !!cursorBucket; });
  if (cursorLabel) cursorLabel.textContent = cursorBucket ? String(cursorBucket.start || '') + ' ~ ' + String(cursorBucket.end || '') : t('该时间桶没有关键字段点');
  if (windowLabel) {
    var selected = timeline.window && timeline.window.selected || {};
    windowLabel.textContent = t('证据窗') + '：' + String(selected.start || '') + ' ~ ' + String(selected.end || '');
  }
  if (status) {
    var diagnostics = Array.isArray(timeline.diagnostics) ? timeline.diagnostics : [];
    status.textContent = String(timeline.status || '') + ' · ' + t('字段 {fields} · 事件 {events} · 质量 {quality} · 化验 {lab} · 协调 {reconciliation} · 黄金 {golden}', {
      fields: metrics.length,
      events: Array.isArray(timeline.lanes && timeline.lanes.events) ? timeline.lanes.events.length : 0,
      quality: Array.isArray(timeline.lanes && timeline.lanes.quality) ? timeline.lanes.quality.length : 0,
      lab: Array.isArray(timeline.lanes && timeline.lanes.lab) ? timeline.lanes.lab.length : 0,
      reconciliation: Array.isArray(timeline.lanes && timeline.lanes.reconciliation) ? timeline.lanes.reconciliation.length : 0,
      golden: timeline.lanes && timeline.lanes.golden && timeline.lanes.golden.status || t('不可用'),
    }) + (diagnostics.length ? ' · ' + diagnostics.slice(0, 3).map(function (item) { return item.code; }).join(', ') : '');
  }
  var metricRows = metrics.slice(0, 30).map(function (series) {
    var bucket = _pgReplayBucketForCursor(series, safeCursor);
    return '<tr><td>' + escapeHtml(String(series.field_name || series.field_code)) + '</td><td>' + escapeHtml(String(series.role || t('未声明'))) + '</td><td>' + escapeHtml(String(series.unit || t('无单位'))) + '</td><td>' + _pgReplayCell(bucket && bucket.min) + ' ~ ' + _pgReplayCell(bucket && bucket.max) + '</td><td>' + _pgReplayCell(bucket && bucket.last) + '</td><td>' + _pgReplayCell(bucket && bucket.rate_per_minute) + '</td><td>' + _pgReplayCell(bucket && bucket.n) + '</td></tr>';
  });
  var events = Array.isArray(timeline.lanes && timeline.lanes.events) ? timeline.lanes.events : [];
  var eventRows = events.slice(0, 20).map(function (event) {
    return '<tr><td>' + escapeHtml(String(event.started_at || '')) + '</td><td>' + escapeHtml(String(event.event_type || '')) + '</td><td>' + escapeHtml(String(event.severity || '')) + '</td><td>' + escapeHtml(String(event.source || '')) + '</td></tr>';
  });
  var quality = Array.isArray(timeline.lanes && timeline.lanes.quality) ? timeline.lanes.quality : [];
  var qualityRows = quality.slice(0, 20).map(function (flag) {
    return '<tr><td>' + escapeHtml(String(flag.field_code || '')) + '</td><td>' + escapeHtml(String(flag.quality_type || '')) + '</td><td>' + _pgReplayCell(flag.affected_duration_minutes) + '</td><td>' + _pgReplayCell(flag.quality_note) + '</td></tr>';
  });
  var lab = Array.isArray(timeline.lanes && timeline.lanes.lab) ? timeline.lanes.lab : [];
  var labRows = lab.slice(0, 20).map(function (point) {
    return '<tr><td>' + escapeHtml(String(point.field_name || point.field_code || '')) + '</td><td>' + _pgReplayCell(point.value != null ? point.value : point.text_value) + '</td><td>' + _pgReplayCell(point.unit) + '</td><td>' + _pgReplayCell(point.at || point.relative_sample_time_minutes) + '</td><td>' + escapeHtml(String(point.source || '')) + '</td></tr>';
  });
  var reconciliation = Array.isArray(timeline.lanes && timeline.lanes.reconciliation) ? timeline.lanes.reconciliation : [];
  var reconciliationRows = reconciliation.slice(0, 20).map(function (point) {
    return '<tr><td>' + escapeHtml(String(point.field_code || '')) + '</td><td>' + _pgReplayCell(point.adjustment) + '</td><td>' + _pgReplayCell(point.residual) + '</td><td>' + _pgReplayCell(point.residual_zscore) + '</td><td>' + escapeHtml(String(point.status || '')) + '</td></tr>';
  });
  var golden = timeline.lanes && timeline.lanes.golden || {};
  var goldenRows = (Array.isArray(golden.points) ? golden.points : []).slice(0, 20).map(function (point) {
    return '<tr><td>' + escapeHtml(String(point.field_code || '')) + '</td><td>' + _pgReplayCell(point.value) + '</td><td>' + _pgReplayCell(point.unit) + '</td><td>' + _pgReplayCell(point.delta) + '</td><td>' + _pgReplayCell(point.standardized_deviation) + '</td></tr>';
  });
  host.innerHTML =
    '<div style="font-weight:600;margin:8px 0 5px">' + escapeHtml(t('关键字段（本机分桶）')) + '</div>' + _pgReplayTable([t('字段'), t('角色'), t('单位'), t('桶内范围'), t('末值'), t('变化率/分'), t('点数')], metricRows, t('证据窗内没有可聚合的关键字段')) +
    '<div style="font-weight:600;margin:8px 0 5px">' + escapeHtml(t('工况事件')) + '</div>' + _pgReplayTable([t('开始'), t('类型'), t('严重度'), t('来源')], eventRows, t('证据窗内没有事件')) +
    '<div style="font-weight:600;margin:8px 0 5px">' + escapeHtml(t('质量标记')) + '</div>' + _pgReplayTable([t('字段'), t('质量码'), t('影响分钟'), t('说明')], qualityRows, t('没有任务质量标记')) +
    '<div style="font-weight:600;margin:8px 0 5px">' + escapeHtml(t('化验/阶段结果')) + '</div>' + _pgReplayTable([t('指标'), t('值'), t('单位'), t('时间'), t('来源')], labRows, t('没有化验或阶段结果')) +
    '<div style="font-weight:600;margin:8px 0 5px">' + escapeHtml(t('协调残差')) + '</div>' + _pgReplayTable([t('字段'), t('调整量'), t('正式残差'), t('残差标准分'), t('状态')], reconciliationRows, t('快照没有可用的协调残差')) +
    '<div style="font-weight:600;margin:8px 0 5px">' + escapeHtml(t('黄金参照')) + ' · ' + escapeHtml(String(golden.status || t('不可用'))) + '</div>' + _pgReplayTable([t('字段'), t('黄金值'), t('单位'), t('当前-黄金'), t('标准化偏差')], goldenRows, t('没有可比较的黄金参照'));
  var panel = document.getElementById('pgReplayPanel');
  if (panel) panel.style.display = '';
}
function _pgClearReplayPanel(message) {
  _pgReplayTimeline = null;
  var panel = document.getElementById('pgReplayPanel');
  var host = document.getElementById('pgReplayDetails');
  var status = document.getElementById('pgReplayStatus');
  if (host) host.innerHTML = '';
  if (status) status.textContent = message || '';
  if (panel) panel.style.display = 'none';
  _pgApplyViewMode();
}

function _pgRootCauseEvidenceLinkHtml(link) {
  var strength = link && link.strength != null ? String(link.strength) : t('未声明');
  var lag = link && link.lag_seconds != null ? String(link.lag_seconds) : t('未声明');
  return '<tr><td>' + escapeHtml(String(link.evidence_type || '')) + '</td>' +
    '<td>' + escapeHtml(String(link.claim_level || '')) + '</td>' +
    '<td>' + escapeHtml(strength + ' · ' + String(link.strength_semantics || '')) + '</td>' +
    '<td>' + escapeHtml(lag) + '</td>' +
    '<td>' + escapeHtml(String(link.evidence_count == null ? 0 : link.evidence_count)) + '</td>' +
    '<td>' + escapeHtml(String(link.statement || '')) + '</td></tr>';
}

function _pgRenderRootCausePath(result) {
  var panel = document.getElementById('pgRootCausePanel');
  var host = document.getElementById('pgRootCauseDetails');
  var status = document.getElementById('pgRootCauseStatus');
  if (!panel || !host) return;
  var data = result && result.data ? result.data : result;
  if (!data) return;
  var summary = data.evidence_summary || {};
  var paths = Array.isArray(data.paths) ? data.paths : [];
  var pathHtml = paths.map(function(path, index) {
    var nodes = Array.isArray(path.nodes) ? path.nodes : [];
    var links = Array.isArray(path.evidence_links) ? path.evidence_links : [];
    var nodeLine = nodes.map(function(node) { return escapeHtml(String(node.display_name || node.ref || '')); }).join(' → ');
    return '<div style="border:1px solid var(--color-border-subtle);border-radius:4px;padding:7px;margin-top:7px">' +
      '<div style="font-weight:600;margin-bottom:4px">' + escapeHtml(String(index + 1) + ' · ' + String(path.direction || '')) +
        ' <span style="font-weight:400;color:var(--color-text-muted,#5C6A7F)">[' + escapeHtml(String(path.claim_level || '')) + ']</span></div>' +
      '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#94A1B5);margin-bottom:5px">' + nodeLine + '</div>' +
      '<table class="data-table" style="font-size:calc(10px * var(--font-scale));width:100%"><thead><tr><th>' + t('证据类型') + '</th><th>' + t('等级') + '</th><th>' + t('强度') + '</th><th>' + t('时滞') + '</th><th>' + t('证据数') + '</th><th>' + t('解释') + '</th></tr></thead><tbody>' +
        links.map(_pgRootCauseEvidenceLinkHtml).join('') + '</tbody></table>' +
      '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:5px">' + escapeHtml(String(path.statement || '')) + '</div></div>';
  }).join('');
  var eventRows = (Array.isArray(data.events) ? data.events : []).map(function(event) {
    return '<tr><td>' + escapeHtml(String(event.start || '')) + '</td><td>' + escapeHtml(String(event.type || '')) + '</td><td>' + escapeHtml(String(event.severity || '')) + '</td><td>' + escapeHtml(String(event.source || '')) + '</td><td>' + escapeHtml(String(event.claim_level || '')) + '</td></tr>';
  }).join('');
  var modelRows = (Array.isArray(data.model_attributions) ? data.model_attributions : []).map(function(item) {
    return '<tr><td>' + escapeHtml(String(item.feature_ref || '')) + '</td><td>' + escapeHtml(String(item.feature_name || '')) + '</td><td>' + escapeHtml(String(item.shap_value == null ? t('未声明') : item.shap_value)) + '</td><td>' + escapeHtml(String(item.direction || '')) + '</td><td>' + escapeHtml(String(item.claim_level || '')) + '</td><td>' + escapeHtml(String(item.statement || '')) + '</td></tr>';
  }).join('');
  var causalRows = (Array.isArray(data.causal_evidence) ? data.causal_evidence : []).map(_pgRootCauseEvidenceLinkHtml).join('');
  var blocked = (Array.isArray(data.blocked_reasons) ? data.blocked_reasons : []).map(function(reason) {
    return '<li>' + escapeHtml(String(reason.code || '')) + '：' + escapeHtml(String(reason.message || '')) + '</li>';
  }).join('');
  if (status) status.textContent = String(data.status || '') + ' · ' + t('快照 {snapshot} · 锚点 {anchor}', { snapshot: data.snapshot_ref && data.snapshot_ref.id || '', anchor: data.anchor && (data.anchor.display_name || data.anchor.node_id) || '' });
  host.innerHTML =
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#94A1B5);margin-bottom:6px">' +
      escapeHtml(t('结构边 {structural} · 事件 {events} · 规则 {rules} · SHAP {model} · 统计 {statistical} · 待验证因果 {causal} · 已验证因果 {validated}', { structural: summary.structural_links || 0, events: summary.observed_events || 0, rules: summary.related_rules || 0, model: summary.model_attributions || 0, statistical: summary.statistical_links || 0, causal: summary.causal_hypotheses || 0, validated: summary.causal_validated || 0 })) +
    '</div>' +
    (pathHtml || '<div style="padding:8px;color:var(--color-text-muted,#5C6A7F)">' + t('没有可展开的上下游结构路径') + '</div>') +
    '<div style="font-weight:600;margin:10px 0 5px">' + t('事件观察') + '</div>' +
    '<table class="data-table" style="font-size:calc(10px * var(--font-scale));width:100%"><thead><tr><th>' + t('开始') + '</th><th>' + t('类型') + '</th><th>' + t('严重度') + '</th><th>' + t('来源') + '</th><th>' + t('等级') + '</th></tr></thead><tbody>' + (eventRows || '<tr><td colspan="5">' + t('快照内没有事件') + '</td></tr>') + '</tbody></table>' +
    '<div style="font-weight:600;margin:10px 0 5px">' + t('SHAP 模型归因（不是因果）') + '</div>' +
    '<table class="data-table" style="font-size:calc(10px * var(--font-scale));width:100%"><thead><tr><th>' + t('字段') + '</th><th>' + t('名称') + '</th><th>' + t('SHAP') + '</th><th>' + t('方向') + '</th><th>' + t('等级') + '</th><th>' + t('解释') + '</th></tr></thead><tbody>' + (modelRows || '<tr><td colspan="6">' + t('没有可用 SHAP 归因') + '</td></tr>') + '</tbody></table>' +
    '<div style="font-weight:600;margin:10px 0 5px">' + t('因果/统计证据') + '</div>' +
    '<table class="data-table" style="font-size:calc(10px * var(--font-scale));width:100%"><thead><tr><th>' + t('证据类型') + '</th><th>' + t('等级') + '</th><th>' + t('强度') + '</th><th>' + t('时滞') + '</th><th>' + t('证据数') + '</th><th>' + t('解释') + '</th></tr></thead><tbody>' + (causalRows || '<tr><td colspan="6">' + t('没有带作用域的因果证据；不得作已验证因果结论') + '</td></tr>') + '</tbody></table>' +
    (blocked ? '<div style="font-weight:600;margin:10px 0 5px;color:var(--color-status-warning,#F59E0B)">' + t('阻断/降级项') + '</div><ul style="margin:0;padding-left:18px;font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + blocked + '</ul>' : '');
  panel.style.display = 'inline-flex';
  _pgApplyViewMode();
}

function _pgClearRootCausePath(message) {
  _pgInvalidateRootCauseRequest();
  var panel = document.getElementById('pgRootCausePanel');
  var host = document.getElementById('pgRootCauseDetails');
  var status = document.getElementById('pgRootCauseStatus');
  if (host) host.innerHTML = '';
  if (status) status.textContent = message || '';
  if (panel) panel.style.display = 'none';
  _pgApplyViewMode();
}

window.pgRunRootCausePath = async function () {
  if (!_pgOverlaySnapshotId) { showToast(t('请先选择并加载权威证据快照'), 'warning'); return; }
  if (!_pgSelectedNodeId || !_pgGraph) { showToast(t('请先选择异常节点'), 'warning'); return; }
  var cell = _pgGraph.getCellById(_pgSelectedNodeId);
  var node = cell && cell.getData ? (cell.getData() || {}) : {};
  var panel = document.getElementById('pgRootCausePanel');
  var status = document.getElementById('pgRootCauseStatus');
  var host = document.getElementById('pgRootCauseDetails');
  var generation = _pgInvalidateRootCauseRequest();
  if (panel) panel.style.display = 'inline-flex';
  if (status) status.textContent = t('正在编译根因证据路径…');
  if (host) host.innerHTML = '<div class="loading" style="padding:8px"><div class="spinner" style="width:16px;height:16px"></div></div>';
  _pgApplyViewMode();
  try {
    var response = await window.api.graph.rootCausePath({
      snapshot_id: _pgOverlaySnapshotId,
      process_code: _pgCurrentProcessCode || '',
      anchor_node_id: _pgSelectedNodeId,
      anchor_field_code: node.linked_field_code || null,
      max_depth: 4,
      max_paths: 24,
    });
    if (generation !== _pgRootCauseRequestGeneration) return;
    if (!response || !response.ok) {
      var message = gwApiErr(response, t('根因证据路径不可用'));
      _pgClearRootCausePath(message);
      showToast(message, 'warning');
      return;
    }
    _pgRenderRootCausePath(response);
  } catch (error) {
    if (generation !== _pgRootCauseRequestGeneration) return;
    var failure = t('根因证据路径加载失败：') + String(error);
    _pgClearRootCausePath(failure);
    showToast(failure, 'error');
  }
};
window.pgReplayCursorChange = function (value) {
  if (!_pgReplayTimeline) return;
  _pgRenderReplayDetails(_pgReplayTimeline, Number(value));
};
async function _pgLoadReplayTimeline(snapshotId) {
  if (!window.api.graph.getReplayTimeline) return;
  var generation = _pgInvalidateReplayRequest();
  var request = { generation: generation, snapshot_id: snapshotId, process_code: _pgCurrentProcessCode || '' };
  var status = document.getElementById('pgReplayStatus');
  if (status) status.textContent = t('正在编译时间轴回放…');
  try {
    var r = await window.api.graph.getReplayTimeline({ snapshot_id: snapshotId, bucket_count: 120 });
    var current = { generation: _pgReplayRequestGeneration, snapshot_id: _pgOverlaySnapshotId || '', process_code: _pgCurrentProcessCode || '' };
    if (!_pgCanApplyReplayResponse(request, current) || !_pgGraph) return;
    if (!r || !r.ok || !r.data) { _pgClearReplayPanel(gwApiErr(r, t('时间轴回放不可用'))); return; }
    _pgReplayTimeline = r.data;
    _pgRenderReplayDetails(_pgReplayTimeline, 0);
    _pgApplyViewMode();
  } catch (e) {
    var currentGeneration = _pgReplayRequestGeneration;
    if (generation !== currentGeneration) return;
    _pgClearReplayPanel(t('时间轴回放加载失败：') + String(e));
  }
}
async function _pgLoadOverlayCandidates() {
  var select = document.getElementById('pgOverlaySnapshotSelect');
  if (!select || !window.api.graph.listDataOverlayCandidates) return;
  var request = { generation: _pgOverlayRequestGeneration, process_code: _pgCurrentProcessCode || '' };
  select.disabled = true;
  select.innerHTML = '<option value="">' + escapeHtml(t('正在加载可用证据快照…')) + '</option>';
  try {
    var input = { limit: 100 };
    if (_pgCurrentProcessCode) input.process_code = _pgCurrentProcessCode;
    var r = await window.api.graph.listDataOverlayCandidates(input);
    var current = { generation: _pgOverlayRequestGeneration, process_code: _pgCurrentProcessCode || '' };
    if (!_pgCanApplyOverlayCandidates(request, current) || !document.getElementById('pgOverlaySnapshotSelect')) return;
    var rows = r && r.ok && Array.isArray(r.data) ? r.data : [];
    if (!r || !r.ok) {
      select.innerHTML = '<option value="">' + escapeHtml(gwApiErr(r, t('可用证据快照加载失败'))) + '</option>';
      _pgOverlayStatus(t('可用证据快照加载失败'));
      return;
    }
    if (!rows.length) {
      // D1：空态必须说清"这东西从哪来"并给出去处。原来只写一句"没有可用快照"，
      // 与"功能坏了"无法区分，用户也无从知道快照是由"确认生产批次后建任务"自动冻结的。
      select.innerHTML = '<option value="">' + escapeHtml(t('当前工艺没有可用的权威证据快照')) + '</option>';
      _pgOverlayStatus(
        t('权威证据快照由「导入流水线 → 确认生产批次 → 由该批次建任务」时自动冻结，不需要手动创建；当前工艺还没有走完这条链。'),
        { action: 'pg.gotoIngestPipeline', label: t('前往导入流水线') }
      );
      return;
    }
    select.innerHTML = '<option value="">' + escapeHtml(t('请选择权威证据快照')) + '</option>' + rows.map(function(row) {
      var label = (row.batch_no || row.batch_id || t('未知')) + ' · ' + (row.process_code || t('未知')) + ' · ' + (row.snapshot_created_at || row.snapshot_id);
      return '<option value="' + escapeHtml(String(row.snapshot_id || '')) + '">' + escapeHtml(label) + '</option>';
    }).join('');
    _pgOverlayStatus(t('请选择权威证据快照后加载叠加'));
  } catch (e) {
    select.innerHTML = '<option value="">' + escapeHtml(t('可用证据快照加载失败')) + '</option>';
    _pgOverlayStatus(t('可用证据快照加载失败'));
  } finally {
    var currentFinally = { generation: _pgOverlayRequestGeneration, process_code: _pgCurrentProcessCode || '' };
    if (_pgCanApplyOverlayCandidates(request, currentFinally) && document.getElementById('pgOverlaySnapshotSelect') === select) select.disabled = false;
  }
}
window.pgLoadDataOverlay = async function () {
  var select = document.getElementById('pgOverlaySnapshotSelect');
  var snapshotId = select && select.value ? String(select.value).trim() : '';
  if (!snapshotId) { _pgOverlayStatus(t('请先选择权威证据快照')); showToast(t('请先选择权威证据快照'), 'warning'); return; }
  var generation = _pgInvalidateOverlayRequest();
  _pgOverlaySnapshotId = snapshotId;
  _pgOverlayStatus(t('正在加载证据快照叠加…'));
  try {
    var r = await window.api.graph.getDataOverlay({ snapshot_id: snapshotId }); var data = r && r.data;
    var authority = data && data.authority || {};
    if (!_pgCanApplyOverlayResponse(
      { generation: generation, snapshot_id: snapshotId, process_code: authority.process_code || '' },
      { generation: _pgOverlayRequestGeneration, snapshot_id: _pgOverlaySnapshotId, process_code: _pgCurrentProcessCode || '' },
    ) || !_pgGraph) return;
    if (!r || !r.ok || !data || !data.available) { var message = (data && data.declaration) || gwApiErr(r, t('证据快照叠加不可用')); _pgOverlayStatus(message); showToast(message, 'warning'); return; }
    var maxFlow = Math.max.apply(null, data.edges.map(function(e){ return Number(e.flow_value) || 0; }).filter(function(v){ return v > 0; }).concat([1]));
    var rendered = 0;
    data.nodes.forEach(function(n) { var cell = _pgGraph && _pgGraph.getCellById(n.node_id); var slot = _pgPrimaryMetricSlot(n); if (!cell || !slot) return; var d = cell.getData() || {}; var label = _pgNodeLabelText(d) + '\n' + String(slot.field_name || slot.field_code || t('主指标')) + ' ' + _pgFormatOverlayQuantity(slot, slot.value) + '\n[' + String(slot.role || slot.slot || t('未知')) + ' · ' + String((slot.quality && slot.quality.value_status) || t('未知')) + ']'; cell.attr('body/fill', _pgOverlayColor(slot, data.batch && data.batch.quality_grade)); cell.attr('body/strokeWidth', 3); cell.attr('label/text', label); rendered += 1; });
    data.edges.forEach(function(e) { var cell = _pgGraph && _pgGraph.getCellById(e.edge_id); if (!cell || e.flow_value == null) return; var width = 1.5 + 7 * Math.min(1, Math.abs(Number(e.flow_value)) / maxFlow); var color = _pgAdjustmentColor(e.reconciliation_adjustment); cell.attr('line/stroke', color); cell.attr('line/strokeWidth', width); cell.attr('line/targetMarker/fill', color); cell.setData(Object.assign({}, cell.getData() || {}, { overlay_flow_value: e.flow_value, reconciliation_adjustment: e.reconciliation_adjustment, reconciliation_residual: e.reconciliation_residual, reconciliation_residual_zscore: e.reconciliation_residual_zscore, reconciliation_status: e.reconciliation_status })); });
    var status = document.getElementById('pgStatsLabel'); if (status) status.textContent = _pgOverlaySummary(data, rendered);
    _pgRenderOverlayDetails(data);
    _pgOverlayStatus(t('主指标显示字段、单位、角色、质量与观测时间；黄金差值和标准化偏差可在节点详情查看。'));
    var clear = document.getElementById('pgClearOverlayBtn'); if (clear) clear.style.display = ''; _pgApplyFlowAnim();
    await _pgLoadReplayTimeline(snapshotId);
  } catch (e) { if (generation !== _pgOverlayRequestGeneration) return; var error = t('证据快照叠加加载失败：') + String(e); _pgOverlayStatus(error); showToast(error, 'error'); }
};
window.pgClearDataOverlay = function () { _pgInvalidateOverlayRequest(); _pgInvalidateReplayRequest(); _pgOverlaySnapshotId = null; var btn = document.getElementById('pgClearOverlayBtn'); if (btn) btn.style.display = 'none'; var detail = document.getElementById('pgOverlayDetails'); if (detail) { detail.innerHTML = ''; detail.style.display = 'none'; } _pgClearReplayPanel(); _pgClearRootCausePath(); _pgOverlayStatus(t('已清除证据快照叠加')); _pgLoadAndRender(); };

// ── V6.2 W5：子图选择与受控建任务 ───────────────────────────────────────────
function _pgApplySubgraphSelection() {
  if (!_pgGraph) return;
  _pgGraph.getNodes().forEach(function (node) {
    var data = node.getData() || {};
    var typeColor = _PG_NODE_TYPE_COLORS[data.node_type] || 'var(--color-border-subtle)';
    var selected = _pgSubgraphNodeIds.indexOf(node.id) >= 0;
    var current = node.id === _pgSelectedNodeId;
    node.attr('body/stroke', selected || current ? 'var(--color-status-info, #3B82F6)' : typeColor);
    node.attr('body/strokeWidth', selected ? (current ? 3.5 : 3) : (current ? 2.5 : 1.5));
  });
  var btn = document.getElementById('pgGraphTaskBtn');
  if (btn) btn.textContent = t('从选中子图生成任务') + (_pgSubgraphNodeIds.length ? ' (' + _pgSubgraphNodeIds.length + ')' : '');
}
function _pgSetSubgraphSelection(nodeIds) {
  _pgSubgraphNodeIds = [...new Set((Array.isArray(nodeIds) ? nodeIds : []).map(function (id) { return String(id || '').trim(); }).filter(Boolean))];
  _pgApplySubgraphSelection();
}
function _pgToggleSubgraphNode(nodeId) {
  var id = String(nodeId || '').trim();
  if (!id) return;
  var next = _pgSubgraphNodeIds.slice();
  var at = next.indexOf(id);
  if (at >= 0) next.splice(at, 1); else next.push(id);
  _pgSetSubgraphSelection(next);
}
function _pgTaskAssigneeOptions(users, placeholder) {
  return '<option value="">' + escapeHtml(t(placeholder)) + '</option>' +
    (Array.isArray(users) ? users : []).map(function (user) {
      var label = user.display_name || user.username || ('#' + user.id);
      if (user.username && user.display_name) label += ' (' + user.username + ')';
      return '<option value="' + escapeHtml(String(user.id)) + '">' + escapeHtml(label) + '</option>';
    }).join('');
}
function _pgRenderTaskGenerationPreview(preview, users) {
  var funnel = preview.field_funnel || {};
  var quality = preview.quality_funnel || {};
  var funnelValue = function (value) { return escapeHtml(String(value == null ? 0 : value)); };
  var blockers = Array.isArray(preview.blockers) ? preview.blockers : [];
  var statusColor = preview.allowed ? 'var(--color-success,#10B981)' : 'var(--color-danger,#EF4444)';
  var fieldRows = (Array.isArray(preview.fields) ? preview.fields : []).map(function (field) {
    return '<tr><td>' + escapeHtml(field.field_code) + '</td><td>' + escapeHtml(field.role || '—') + '</td><td>' +
      escapeHtml(field.classification || 'UNKNOWN') + '</td><td style="color:' + (field.qualified ? 'var(--color-success,#10B981)' : 'var(--color-danger,#EF4444)') + '">' +
      escapeHtml(field.qualified ? t('合格') : (field.blocked_reason || t('阻断'))) + '</td><td>' +
      escapeHtml(field.external_allowed ? t('可外发') : t('仅本地/阻断')) + '</td></tr>';
  }).join('');
  var blockerHtml = blockers.length
    ? '<div style="margin-top:10px;color:var(--color-status-danger,#EF4444)"><strong>' + t('阻断项') + '</strong><ul style="margin:4px 0 0 18px">' + blockers.map(function (item) { return '<li>' + escapeHtml(item.code + '：' + item.detail) + '</li>'; }).join('') + '</ul></div>'
    : '<div style="margin-top:10px;color:var(--color-success,#10B981)">' + t('全部创建前门禁已通过，提交后仍由主进程重算。') + '</div>';
  var assigneeHtml = preview.allowed
    ? '<div class="form-row" style="margin-top:12px"><div class="form-group"><label class="form-label">' + t('责任人 ★') + '</label><select class="form-select" id="pgTaskResponsibleUser">' + _pgTaskAssigneeOptions(users, '请选择责任人') + '</select></div><div class="form-group"><label class="form-label">' + t('执行人 ★') + '</label><select class="form-select" id="pgTaskExecutorUser">' + _pgTaskAssigneeOptions(users, '请选择执行人') + '</select></div></div>'
    : '';
  return '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#94A1B5)">' +
    '<div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:8px"><span style="color:' + statusColor + ';font-weight:700">' + escapeHtml(preview.status) + '</span><span>' + t('工艺') + '：' + escapeHtml(preview.process_code || '—') + '</span><span>' + t('授权批次') + '：' + escapeHtml(preview.evidence.production_batch_id) + '</span><span>' + t('证据窗') + '：' + escapeHtml(preview.evidence.window_start) + ' → ' + escapeHtml(preview.evidence.window_end) + '</span></div>' +
     '<div style="padding:8px 10px;background:var(--color-bg-base,#12151C);border-radius:5px;line-height:1.7">' + t('字段漏斗') + '：' + funnelValue(funnel.source_fields) + ' → ' + funnelValue(funnel.authorized_fields) + ' → ' + funnelValue(funnel.qualified_fields) + ' → ' + funnelValue(funnel.task_fields) + '；' + t('本地模型') + ' ' + funnelValue(funnel.local_model_fields) + '；' + t('可外发') + ' ' + funnelValue(funnel.cloud_included_fields) + '；' + t('质量') + ' ' + funnelValue(quality.observed_fields) + '/' + funnelValue(quality.mapped_fields) + '/' + funnelValue(quality.measurement_ready_fields) + '</div>' +
    '<div style="margin-top:10px;max-height:180px;overflow:auto"><table style="width:100%;border-collapse:collapse"><thead><tr><th style="text-align:left">' + t('字段') + '</th><th style="text-align:left">' + t('角色') + '</th><th style="text-align:left">' + t('分级') + '</th><th style="text-align:left">' + t('质量') + '</th><th style="text-align:left">' + t('外发') + '</th></tr></thead><tbody>' + fieldRows + '</tbody></table></div>' +
    blockerHtml + assigneeHtml +
     '<div style="margin-top:10px;font-family:var(--font-family-mono,monospace);font-size:calc(10px * var(--font-scale))">preview_sha256: ' + escapeHtml(preview.preview_sha256 || '') + '</div></div>';
}
window.pgOpenTaskFromSubgraph = async function () {
  var nodeIds = _pgSubgraphNodeIds.length ? _pgSubgraphNodeIds.slice() : (_pgSelectedNodeId ? [_pgSelectedNodeId] : []);
  if (!nodeIds.length) { showToast(t('请先选择问题锚点或按住 Shift 选择子图'), 'warning'); return; }
  if (!_pgOverlaySnapshotId || !_pgReplayTimeline || !_pgReplayTimeline.window || !_pgReplayTimeline.window.selected) {
    showToast(t('请先加载权威证据快照并完成时间轴回放'), 'warning'); return;
  }
  var anchor = _pgSelectedNodeId && nodeIds.indexOf(_pgSelectedNodeId) >= 0 ? _pgSelectedNodeId : nodeIds[0];
  showPromptModal(t('请输入本次图上建任务目标'), t('例如：降低出口波动并保持约束'), async function (target) {
    var targetText = String(target || '').trim();
    if (!targetText) { showToast(t('任务目标不能为空'), 'error'); return; }
    var request = {
      snapshot_id: String(_pgOverlaySnapshotId),
      node_ids: nodeIds,
      anchor_node_id: anchor,
      window_start: String(_pgReplayTimeline.window.selected.start),
      window_end: String(_pgReplayTimeline.window.selected.end),
      target_summary: targetText,
    };
    try {
      var response = await window.api.graph.previewTaskGeneration(request);
      if (!response || !response.ok || !response.data) { showToast(gwApiErr(response, t('图上建任务预览失败')), 'error'); return; }
      _pgTaskGenerationDraft = { request: request, preview: response.data };
      var usersResponse = window.api.batchLineage && window.api.batchLineage.listAssignableUsers
        ? await window.api.batchLineage.listAssignableUsers(response.data.evidence.production_batch_id)
        : null;
      var users = usersResponse && usersResponse.ok && Array.isArray(usersResponse.data) ? usersResponse.data : [];
      var body = _pgRenderTaskGenerationPreview(response.data, users);
      var footer = '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>';
      if (response.data.allowed && users.length) footer += '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('pg.createTaskFromSubgraph') + '>' + t('创建任务并导入子图') + '</button>';
      else if (response.data.allowed) body += '<div style="margin-top:10px;color:var(--color-status-danger,#EF4444)">' + t('当前批次没有可分派责任人/执行人，已阻断创建。') + '</div>';
      showModal(t('图上选子图生成任务'), body, footer, true);
    } catch (error) { showToast(t('图上建任务预览失败：') + String(error && error.message ? error.message : error), 'error'); }
  });
};
window.pgCreateTaskFromSubgraph = async function () {
  var draft = _pgTaskGenerationDraft;
  if (!draft || !draft.preview || !draft.preview.allowed) { showToast(t('当前预览未通过创建门禁'), 'error'); return; }
  var responsible = Number((document.getElementById('pgTaskResponsibleUser') || {}).value || 0);
  var executor = Number((document.getElementById('pgTaskExecutorUser') || {}).value || 0);
  if (!Number.isInteger(responsible) || responsible <= 0 || !Number.isInteger(executor) || executor <= 0) { showToast(t('请选择责任人和执行人'), 'error'); return; }
  try {
    var created = await window.api.graph.createTaskFromSubgraph(Object.assign({}, draft.request, { task_name: draft.preview.target_summary, responsible_user_id: responsible, executor_user_id: executor }));
    if (!created || !created.ok || !created.data) throw new Error(gwApiErr(created, t('从图谱子图创建任务失败')));
    var imported = await window.api.process.importSubgraph(created.data.task_id, draft.preview.selected_node_ids);
    if (imported && imported.success === false) throw new Error(imported.error || t('子图字段装配失败'));
    var taskId = created.data.task_id;
    closeModal();
    showToast(t('任务已创建并导入选中子图'), 'success');
    currentEditTaskId = taskId;
    switchPage('page-task-data-editor');
  } catch (error) { showToast(t('图上建任务失败：') + String(error && error.message ? error.message : error), 'error'); }
};

// ── V6.2 W6：版本差异/MOC 只读预览；发布与替代必须转入配置变更集 ─────────────
window.pgOpenVersionMoc = async function () {
  if (!_pgCurrentProcessCode) { showToast(t('请先选择一个工艺'), 'warning'); return; }
  try {
    var response = await window.api.graph.previewVersionMoc({ process_code: _pgCurrentProcessCode, phase: 'REVIEW' });
    if (!response || !response.ok || !response.data) { showToast(gwApiErr(response, t('图谱版本 MOC 预览失败')), 'error'); return; }
    var decision = response.data;
    var summary = (decision.diff && decision.diff.summary) || {};
    var blockers = Array.isArray(decision.blockers) ? decision.blockers : [];
    var blockerHtml = blockers.length
      ? '<ul style="margin:6px 0 0 18px;color:var(--color-status-danger,#EF4444)">' + blockers.map(function (item) { return '<li>' + escapeHtml(item.code + '：' + item.message) + '</li>'; }).join('') + '</ul>'
      : '<div style="margin-top:6px;color:var(--color-success,#10B981)">' + t('当前技术门无阻断项') + '</div>';
    var body = '<div style="font-size:calc(12px * var(--font-scale));line-height:1.7">' +
      '<div><strong>' + escapeHtml(String(decision.status || '—')) + '</strong> · ' + escapeHtml(_pgCurrentProcessCode) + '</div>' +
      '<div style="margin-top:8px;padding:8px 10px;background:var(--color-bg-base,#12151C);border-radius:5px">' +
        t('节点') + ' +' + Number(summary.node_added || 0) + ' / −' + Number(summary.node_removed || 0) + ' / Δ' + Number(summary.node_changed || 0) + '；' +
        t('边') + ' +' + Number(summary.edge_added || 0) + ' / −' + Number(summary.edge_removed || 0) + ' / Δ' + Number(summary.edge_changed || 0) + '；' +
        t('字段绑定') + ' +' + Number(summary.field_binding_added || 0) + ' / −' + Number(summary.field_binding_removed || 0) + ' / Δ' + Number(summary.field_binding_changed || 0) +
      '</div>' +
      '<div style="margin-top:10px"><strong>' + t('阻断项') + '</strong>' + blockerHtml + '</div>' +
      '<div style="margin-top:10px;color:var(--color-text-muted,#94A1B5)">' + t('仅此预览不发布图谱；请在配置变更集中提交 GRAPH_REVISION，经物理/规则/模型重检和独立复核后再替代旧版本。') + '</div>' +
      '<div style="margin-top:8px;font-family:var(--font-family-mono,monospace);font-size:calc(10px * var(--font-scale))">diff_sha256: ' + escapeHtml(String((decision.diff || {}).diff_sha256 || '')) + '</div></div>';
    showModal(t('图谱版本差异/MOC'), body, '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>', true);
  } catch (error) { showToast(t('图谱版本 MOC 预览失败：') + String(error && error.message ? error.message : error), 'error'); }
};

// ── #4④：节点 hover 浮层 tooltip ─────────────────────────────────────────────
var _pgTooltipEl = null;
function _pgEnsureTooltipEl() {
  if (_pgTooltipEl && document.body.contains(_pgTooltipEl)) return _pgTooltipEl;
  var el = document.createElement('div');
  el.id = 'pgNodeTooltip';
  el.style.cssText =
    'position:fixed;z-index:9999;pointer-events:none;display:none;max-width:280px;' +
    'background:var(--color-bg-elevated, #232733);color:var(--text-primary, #DDE3EC);' +
    'border:1px solid var(--border);border-radius:6px;padding:8px 10px;' +
    'font-size:calc(12px * var(--font-scale));line-height:1.5;' +
    'box-shadow:var(--shadow, 0 4px 16px rgba(0,0,0,0.35))';
  document.body.appendChild(el);
  _pgTooltipEl = el;
  return el;
}
function _pgShowNodeTooltip(nd, evt) {
  var el = _pgEnsureTooltipEl();
  var name = nd.display_name || nd.node_id;
  var rows =
    '<div style="font-weight:600;margin-bottom:2px">' + escapeHtml(name) + '</div>' +
    '<div style="font-family:var(--font-mono);color:var(--text-secondary);font-size:calc(11px * var(--font-scale))">' + escapeHtml(nd.node_code || nd.node_id) + '</div>';
  if (nd.medium) rows += '<div style="color:var(--text-secondary)">' + t('介质：') + escapeHtml(nd.medium) + '</div>';
  el.innerHTML = rows;
  el.style.display = 'block';
  _pgMoveNodeTooltip(evt);
}
function _pgMoveNodeTooltip(evt) {
  if (!_pgTooltipEl || _pgTooltipEl.style.display === 'none') return;
  var x = (evt && typeof evt.clientX === 'number') ? evt.clientX : 0;
  var y = (evt && typeof evt.clientY === 'number') ? evt.clientY : 0;
  _pgTooltipEl.style.left = (x + 14) + 'px';
  _pgTooltipEl.style.top = (y + 14) + 'px';
}
function _pgHideNodeTooltip() {
  if (_pgTooltipEl) _pgTooltipEl.style.display = 'none';
}

// X6 渲染到 SVG，presentation 属性里写 var(--css) 浏览器不解析→回退 SVG 默认黑色
// （正是「黑底看不清字」根因）。这里在渲染时把主题 CSS 变量解析成具体色值再交给 X6。
function _pgCssColor(name, fallback) {
  try {
    var v = getComputedStyle(document.body).getPropertyValue(name);
    v = (v || '').trim();
    return v || fallback;
  } catch (e) { return fallback; }
}

// 主题切换时（在工艺图页打开状态下）即时重着色：节点底色/字色/画布背景按新主题翻转。
// 由 app.js:applyTheme 在切换后调用；节点色值是建图时烘焙的具体值，不重着色会停留旧主题。
window.pgOnThemeChange = function () {
  if (!_pgGraph) return;
  try {
    if (typeof registerPidSymbols === 'function') registerPidSymbols(); // 按新主题重注册 pid 默认色
    var bodyFill  = _pgCssColor('--color-bg-surface', 'var(--color-legacy-1c1f2a)');
    var labelFill = _pgCssColor('--color-text-primary', 'var(--color-legacy-dde3ec)');
    try { _pgGraph.drawBackground({ color: _pgCssColor('--color-bg-base', 'var(--color-legacy-12151c)') }); } catch (e) { /* 版本差异忽略 */ }
    _pgGraph.getNodes().forEach(function (node) {
      // 只重着色普通工艺节点（有 data），跳过 DXF 候选/告警等临时节点（自带专色）
      if (!node.getData()) return;
      try {
        node.attr('body/fill', bodyFill);
        node.attr('label/fill', labelFill);
      } catch (e) { /* 个别节点忽略 */ }
    });
  } catch (e) { /* 整体失败不阻断主题切换 */ }
};

// 节点双行标签：上行=位号(node_code)、下行=节点名(display_name)。两者相同/缺一时退化为单行。
function _pgNodeLabelText(nd) {
  var code = (nd.node_code || '').trim();
  var name = (nd.display_name || '').trim();
  // G2：`node_code` 跨工艺重复本身合法（位号在装置内唯一即可，与 field_code 全局唯一是两回事）。
  // 要解决的不是重名，是「全部工艺」叠画时同位号无法分辨——只在分区生效时加工艺短名前缀。
  var prefix = '';
  if (!_pgCurrentProcessCode && nd.process_code && _pgPartitionOffsets[String(nd.process_code)]) {
    var shortName = _pgProcessShortName(nd.process_code);
    if (shortName) prefix = '[' + shortName + '] ';
  }
  if (code && name && code !== name) return prefix + code + '\n' + name;
  return prefix + (name || code || nd.node_id || '');
}

// ── 构建节点配置对象 ─────────────────────────────────────────────────────────
// ── G2：「全部工艺」按工艺分区 ────────────────────────────────────────────────
// 偏移只作用在渲染配置上，**绝不回写库里的坐标**——库里的 x/y 是该工艺自己的版图，
// 是组态视图编辑的对象；为了并排显示去改它，等于用显示需求污染事实。
var _pgPartitionOffsets = {};   // process_code -> { dx, dy }
var _pgPartitionBoxes = [];     // [{ process_code, x, y, w, h, color }]
var _PG_PARTITION_GAP = 320;    // 分区之间的水平间隔（画布单位）
var _PG_PARTITION_COLORS = [
  'var(--color-legacy-4f8cff)', 'var(--color-legacy-f5a524)', 'var(--color-legacy-38b2ac)',
  'var(--color-legacy-b794f4)', 'var(--color-legacy-f56565)', 'var(--color-legacy-68d391)'
];

function _pgProcessShortName(processCode) {
  var code = String(processCode || '');
  if (!code) return '';
  var parts = code.split('_');
  // needle_coke → NC；alkylation → ALK。取首字母缩写；单段则取前 3 个字符。
  return (parts.length > 1
    ? parts.map(function (p) { return (p[0] || '').toUpperCase(); }).join('')
    : code.slice(0, 3).toUpperCase());
}

function _pgPartitionColor(index) {
  return _PG_PARTITION_COLORS[index % _PG_PARTITION_COLORS.length];
}

/** 按工艺算包围盒并在 x 方向依次平移；只在「全部工艺」下生效。 */
function _pgComputeProcessPartitions(nodes) {
  _pgPartitionOffsets = {};
  _pgPartitionBoxes = [];
  if (_pgCurrentProcessCode) return;   // 单工艺视图沿用原坐标，不动

  var groups = {};
  var order = [];
  (nodes || []).forEach(function (nd) {
    var pc = String(nd.process_code || '');
    if (!groups[pc]) { groups[pc] = []; order.push(pc); }
    groups[pc].push(nd);
  });
  if (order.length <= 1) return;       // 只有一个工艺时不必分区

  var cursorX = 0;
  order.forEach(function (pc, index) {
    var list = groups[pc];
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    list.forEach(function (nd) {
      var x = typeof nd.x === 'number' ? nd.x : 0;
      var y = typeof nd.y === 'number' ? nd.y : 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    });
    if (!isFinite(minX)) { minX = 0; maxX = 0; minY = 0; maxY = 0; }
    var width = (maxX - minX) + 200;   // 200 ≈ 一个节点宽，保证右边缘节点整体在区内
    var height = (maxY - minY) + 120;
    // dx 把本工艺的左边缘推到 cursorX；dy 统一把顶边对齐到 0，避免工艺间竖向错位。
    var dx = cursorX - minX;
    var dy = -minY;
    _pgPartitionOffsets[pc] = { dx: dx, dy: dy };
    _pgPartitionBoxes.push({
      process_code: pc, x: cursorX, y: 0, w: width, h: height, color: _pgPartitionColor(index)
    });
    cursorX += width + _PG_PARTITION_GAP;
  });
}

function _pgPartitionOffsetOf(nd) {
  var pc = String((nd && nd.process_code) || '');
  return _pgPartitionOffsets[pc] || { dx: 0, dy: 0 };
}

/** 每个分区上方标工艺名分隔标签——没有它，并排之后仍然不知道哪一片是哪个工艺。 */
function _pgAddPartitionLabels() {
  if (!_pgGraph || !_pgPartitionBoxes.length) return;
  _pgPartitionBoxes.forEach(function (box) {
    _pgGraph.addNode({
      id: '__pg_partition_' + box.process_code,
      x: box.x,
      y: -70,
      width: Math.max(160, box.w),
      height: 34,
      zIndex: 1,
      shape: 'rect',
      attrs: {
        body: { fill: 'transparent', stroke: box.color, strokeWidth: 1, strokeDasharray: '4 3', rx: 4 },
        label: {
          text: (window.gwProcessDisplayName ? window.gwProcessDisplayName(box.process_code) : box.process_code),
          fill: box.color,
          fontSize: 13,
          fontFamily: 'var(--font-family-base, Inter, sans-serif)',
          refX: 10,
          textAnchor: 'start'
        }
      },
      data: { __partitionLabel: true }
    });
  });
}

function _pgBuildNodeConfig(nd) {
  var typeColor = _PG_NODE_TYPE_COLORS[nd.node_type] || 'rgba(255,255,255,0.12)';
  // 主题感知的具体色值（白底深字 / 暗底浅字随主题翻转，避免 var() 在 SVG 里失效变黑）
  var bodyFill  = _pgCssColor('--color-bg-surface', 'var(--color-legacy-1c1f2a)');
  var labelFill = _pgCssColor('--color-text-primary', 'var(--color-legacy-dde3ec)');

  // P&ID 符号：命中则用语义化设备图元（罐/塔/炉/泵/阀/进料口/产品口/采样点/操作单元…，
  // pidSymbolFor 含下划线归一 + 关键字就近匹配，行业包自定义 equipment_class 多数也能命中）；
  // 仅真正无法匹配的未知类型回退原 rect/ellipse 几何图形，零回归。
  var sym = (typeof pidSymbolFor === 'function') ? pidSymbolFor(nd.node_type) : null;
  // G2：分区偏移只在这里加到渲染坐标上，库里的 x/y 一个字节都不动。
  var _off = _pgPartitionOffsetOf(nd);
  var _nx = (typeof nd.x === 'number' ? nd.x : 0) + _off.dx;
  var _ny = (typeof nd.y === 'number' ? nd.y : 0) + _off.dy;
  if (sym) {
    return {
      id:    nd.node_id,
      x:     _nx,
      y:     _ny,
      width: sym.w,
      height: sym.h,
      shape: 'pid',
      label: _pgNodeLabelText(nd),
      zIndex: 10,
      attrs: {
        body: {
          d:      sym.d,
          fill:   bodyFill,
          stroke: typeColor,
          strokeWidth: 1.5,
          cursor: 'pointer',
        },
        label: {
          fill:        labelFill,
          fontSize:    10,
          lineHeight:  12,
          fontFamily:  'var(--font-family-base, Inter, sans-serif)',
          textWrap:    { width: Math.max(sym.w, 72), height: sym.h, ellipsis: true },
          cursor: 'pointer',
        },
      },
      data: nd,
    };
  }

  var cfg = _PG_NODE_SHAPES[nd.node_type] || _PG_NODE_SHAPES['unit'];
  var isEllipse = cfg.shape === 'ellipse';

  return {
    id:    nd.node_id,
    x:     _nx,
    y:     _ny,
    width: cfg.w,
    height: cfg.h,
    shape: isEllipse ? 'ellipse' : 'rect',
    label: _pgNodeLabelText(nd),
    zIndex: 10,
    attrs: {
      body: {
        fill:   bodyFill,
        stroke: typeColor,
        strokeWidth: 1.5,
        rx: isEllipse ? cfg.w / 2 : cfg.rx,
        ry: isEllipse ? cfg.h / 2 : cfg.rx,
        cursor: 'pointer',
      },
      label: {
        fill:        labelFill,
        fontSize:    10,
        lineHeight:  12,
        fontFamily:  'var(--font-family-base, Inter, sans-serif)',
        textWrap:    { width: cfg.w - 8, height: cfg.h, ellipsis: true },
        cursor: 'pointer',
      },
    },
    // 存储原始数据供详情面板使用
    data: nd,
  };
}

// ── 构建边配置对象 ────────────────────────────────────────────────────────────
function _pgBuildEdgeConfig(ed) {
  var color     = ed.is_feedback_loop ? 'var(--color-legacy-f43f5e)' : (_PG_EDGE_COLORS[ed.edge_type] || 'var(--color-legacy-10b981)');
  var dashArray = ed.edge_type === 'energy' ? '6 4'
                : ed.edge_type === 'signal'  ? '2 4'
                : null;

  var lineAttrs = {
    stroke:      color,
    strokeWidth: ed.is_feedback_loop ? 2 : 1.5,
    targetMarker: {
      name:   'block',
      width:  10,
      height: 8,
      fill:   color,
    },
  };
  if (dashArray) lineAttrs.strokeDasharray = dashArray;

  // Q10/#4：物料流边（非能量/信号）开启介质流向动画——初始设虚线，蚂蚁线由 rAF（_pgApplyFlowAnim）
  // 驱动 strokeDashoffset（不再用 CSS keyframe，避免被全局 reduce-motion CSS 掐死）。
  if (_pgFlowAnim && ed.edge_type !== 'energy' && ed.edge_type !== 'signal') {
    lineAttrs.strokeDasharray = '6 4';
  }

  return {
    id:     ed.edge_id,
    source: ed.from_node,
    target: ed.to_node,
    data:   { edge_type: ed.edge_type },   // Q10：供「流向动画」就地切换识别物料边
    zIndex: 5,
    // 正交布线：直角拐弯（manhattan 自动避让节点）+ 交叉处跳线（jumpover），
    // 让连线呈工程图样式而非斜对角线。能量/信号虚线、回流红线样式不受影响（在 lineAttrs）。
    router:    { name: 'manhattan', args: { padding: 12 } },
    connector: { name: 'jumpover', args: { type: 'arc', size: 5 } },
    attrs:  { line: lineAttrs },
    labels: (function() {
      var parts = [];
      if (ed.medium) parts.push(ed.medium);
      if (ed.from_port || ed.to_port) parts.push((ed.from_port || '—') + '→' + (ed.to_port || '—'));
      if (ed.flow_quantity != null) parts.push(ed.flow_quantity + (ed.flow_unit ? ' ' + ed.flow_unit : ''));
      if (!parts.length) return [];
      // #4③：按边 id 稳定散列错开 label 沿线位置/侧偏，缓解平行边·短边 label 叠字。
      // 同一条边每次渲染落点恒定（非随机），不同边分散到不同 distance 槽 + 上下错位。
      var _h = 0, _s = String(ed.edge_id || ed.from_node || '');
      for (var _i = 0; _i < _s.length; _i++) { _h = (_h * 31 + _s.charCodeAt(_i)) & 0xffff; }
      var _distSlots = [0.5, 0.36, 0.64, 0.28, 0.72];
      var _dist = _distSlots[_h % _distSlots.length];
      var _off  = (_h & 1) ? -12 : 12;
      return [{
        attrs: {
          label: {
            text:               parts.join(' · '),
            fontSize:           10,
            fill:               'var(--color-legacy-4b5667)',
            // 细描边只在复杂交叉边上维持文字可读；不再用固定白色粗描边制造“白框”。
            stroke:             'var(--color-bg-base, #12151C)',
            strokeWidth:        1.1,
            paintOrder:         'stroke',
            textAnchor:         'middle',
            textVerticalAnchor: 'middle',
          }
        },
        position: { distance: _dist, offset: _off },
      }];
    })(),
    data: ed,
  };
}

// ── 节点选中 + 详情面板 ───────────────────────────────────────────────────────
// ── 节点类型 → 业务语义标注（属性栏 header 用）─────────────────────────────
var _PG_NODE_LAYER_HINT = {
  'source': '进料口 · 原料质量 → layer2',
  'sink':   '产品口 · 产品质量 → layer5',
  'sample': '采样点 · 中间产出 → layer4',
};

/**
 * 选中节点 → 展开右侧属性栏（Phase 2 全面升级版）
 * 编辑模式：可编辑基础属性 + 测点绑定；只读模式：展示只读信息
 */
async function _pgSelectNode(nodeId) {
  if (!_pgGraph) return;
  _pgSelectedNodeId = nodeId;
  try {
  // 高亮选中节点（恢复其他节点类型颜色）
  _pgGraph.getNodes().forEach(function (n) {
    var isSelected = n.id === nodeId || _pgSubgraphNodeIds.indexOf(n.id) >= 0;
    var typeColor = _PG_NODE_TYPE_COLORS[(n.getData() || {}).node_type] || 'rgba(255,255,255,0.12)';
    n.attr('body/stroke', isSelected ? 'var(--color-status-info, #3B82F6)' : typeColor);
    n.attr('body/strokeWidth', isSelected ? (n.id === nodeId ? 2.5 : 3) : 1.5);
  });

  var cell = _pgGraph.getCellById(nodeId) || _pgGraph.getCellById(nodeId);
  var nd = cell ? cell.getData() : null;
  if (!nd) nd = { node_id: nodeId };

  var inner = document.getElementById('pgDetailInner');
  if (!inner) return;

  var typeLabel  = t(_PG_NODE_TYPE_LABELS[nd.node_type]) || nd.node_type || t('未知');
  var typeColor  = _PG_NODE_TYPE_COLORS[nd.node_type] || 'var(--color-legacy-5c6a7f)';
  var layerHint  = t(_PG_NODE_LAYER_HINT[nd.node_type]) || '';
  var isEditing  = _pgEditMode;
  var safeId     = escapeHtml(nd.node_id || '');

  // ── 面板骨架（立即渲染，不等 async）──────────────────────────────────────
  var html =
    // 标题行
    '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
      '<div style="display:flex;align-items:center;gap:8px">' +
        '<span style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--color-text-primary,#DDE3EC)">' +
          (isEditing ? t('节点配置') : t('节点详情')) + '</span>' +
        '<span class="pg-inspector-type-badge" style="color:' + typeColor + ';border-color:' + typeColor + '">' +
          escapeHtml(typeLabel) + '</span>' +
      '</div>' +
      '<button ' + gwAction('pg.closeDetail') + ' style="background:none;border:none;cursor:pointer;' +
             'color:var(--color-text-muted,#5C6A7F);font-size:calc(16px * var(--font-scale));padding:0 4px">✕</button>' +
    '</div>' +
    // 层语义提示（仅物料口节点显示）
    (layerHint ? '<div style="font-size:calc(10px * var(--font-scale));color:' + typeColor + ';margin-bottom:10px;' +
      'padding:3px 8px;border-radius:4px;background:rgba(0,0,0,0.15);border-left:2px solid ' + typeColor + '">' +
      escapeHtml(layerHint) + '</div>' : '') +
    (!isEditing
      ? '<button class="btn btn-outline btn-sm" data-pg-view-modes="analysis" ' + gwAction('pg.runRootCausePath') +
          ' style="width:100%;margin-bottom:10px">' + t('查看根因证据路径') + '</button>'
      : '') +
    // ── 基础属性区 ──────────────────────────────────────────────────────────
    '<div style="margin-bottom:12px">' +
    _pgInspectorFieldHtml('display_name', t('显示名称'), nd.display_name || '', isEditing, false, safeId) +
    _pgInspectorFieldHtml('node_code',    t('物理位号'), nd.node_code    || '', isEditing, false, safeId) +
    _pgInspectorAreaSelectHtml(nd.parent_area_code  || '', isEditing, nd.node_id || '') +
    _pgInspectorStageSelectHtml(nd.parent_stage_code || '', nd.parent_area_code || '', isEditing, nd.node_id || '') +
    _pgInspectorClassSelectHtml(nd.equipment_class || null, nd.class_attrs_json || null, isEditing, nd.node_id || '') +
    '<div class="pg-inspector-field">' +
      '<span class="pg-inspector-field-label">' + t('高程 Z（液压头验证用）') + '</span>' +
      '<div style="display:flex;align-items:center;gap:4px">' +
        '<input class="pg-inspector-input" id="pi_z_' + safeId + '" type="number" step="0.1" ' +
          'value="' + escapeHtml(String(nd.z != null ? nd.z : 0)) + '"' +
          (isEditing ? '' : ' readonly') + ' style="flex:1">' +
        '<span style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);flex-shrink:0">m</span>' +
      '</div>' +
    '</div>' +
    // 坐标（只读显示）
    '<div style="display:flex;gap:4px;margin-bottom:8px">' +
      '<div style="flex:1;font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);background:rgba(0,0,0,0.1);' +
        'padding:4px 6px;border-radius:3px;font-family:var(--font-family-mono,monospace)">X ' +
        (nd.x != null ? Math.round(nd.x) : '—') + '</div>' +
      '<div style="flex:1;font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);background:rgba(0,0,0,0.1);' +
        'padding:4px 6px;border-radius:3px;font-family:var(--font-family-mono,monospace)">Y ' +
        (nd.y != null ? Math.round(nd.y) : '—') + '</div>' +
    '</div>' +
    (isEditing
      ? '<button class="btn btn-primary btn-sm" style="width:100%;margin-bottom:4px" ' +
          gwAction('pg.inspectorSaveBasic', nd.node_id || '') + '>' + icon('save', { size: 13 }) + ' ' + t('保存基础信息') + '</button>'
      : '') +
    '</div>' +
    // 分隔线
    '<div style="height:1px;background:var(--color-border-subtle,rgba(255,255,255,0.04));margin-bottom:12px"></div>' +
    // ── 测点绑定区（骨架，async 填充）───────────────────────────────────────
    '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">' +
      '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--color-text-regular,#94A1B5)">' +
        (nd.node_type === 'source' ? t('原料质量指标') :
         nd.node_type === 'sink'   ? t('产品质量指标') :
         nd.node_type === 'sample' ? t('中间产出指标') : t('工艺测点')) +
      '</span>' +
      (isEditing
        ? '<button class="btn btn-outline btn-xs" ' + gwAction('pg.inspectorOpenMetricPicker', nd.node_id || '') + ' ' +
            'style="font-size:calc(10px * var(--font-scale))">' + t('+ 新增指标') + '</button>'
        : '') +
    '</div>' +
    '<div id="pgMetricList_' + safeId + '">' +
      '<div class="loading" style="padding:8px"><div class="spinner" style="width:16px;height:16px"></div></div>' +
    '</div>' +
    // 分隔线
    '<div style="height:1px;background:var(--color-border-subtle,rgba(255,255,255,0.04));margin:12px 0"></div>' +
    // ── 关联边区 ─────────────────────────────────────────────────────────────
    '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--color-text-regular,#94A1B5);margin-bottom:8px">' + t('关联边') + '</div>' +
    _pgDetailEdges(nodeId) +
    '<div style="height:1px;background:var(--color-border-subtle,rgba(255,255,255,0.04));margin:12px 0"></div>' +
    '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">' +
      '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--color-text-regular,#94A1B5)">' + t('健康经济损失') + '</span>' +
    '</div>' +
    '<div id="pgLossCard_' + safeId + '">' +
      '<div class="loading" style="padding:8px"><div class="spinner" style="width:16px;height:16px"></div></div>' +
    '</div>' +
    // ── 操作周期区（P0-A3，仅周期设备类型）─────────────────────────────────────
    (_PG_CYCLE_CAPABLE_TYPES.indexOf(nd.node_type) !== -1
      ? '<div style="height:1px;background:var(--color-border-subtle,rgba(255,255,255,0.04));margin:12px 0"></div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">' +
          '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--color-text-regular,#94A1B5)">' + t('操作周期') + '</span>' +
          (isEditing
            ? '<button class="btn btn-outline btn-xs" ' + gwAction('pg.openStartCycleModal', nd.node_id || '') + ' ' +
                'style="font-size:calc(10px * var(--font-scale))">' + t('+ 开始新周期') + '</button>'
            : '') +
        '</div>' +
        '<div id="pgCycleCard_' + safeId + '">' +
          '<div class="loading" style="padding:8px"><div class="spinner" style="width:16px;height:16px"></div></div>' +
        '</div>'
      : '');

  inner.innerHTML = html;
  inner.scrollTop = 0; // 切换节点后面板回到顶部，不继承上个节点的下拉位置
  _pgApplyViewMode();

  // 展开面板（比 Phase 1 宽 40px 以容纳表单）
  var panel = document.getElementById('pgDetailPanel');
  if (panel) {
    panel.style.width = '300px';
    setTimeout(function() { if (_pgGraph) _pgGraph.resize(); }, 280);
  }

  // 异步加载测点列表并填充
  await _pgLoadInspectorMetrics(nodeId);
  await _pgLoadInspectorLoss(nodeId, nd);
  // P0-A3：周期设备额外加载"操作周期"卡片
  if (_PG_CYCLE_CAPABLE_TYPES.indexOf(nd.node_type) !== -1) {
    await _pgLoadInspectorCycles(nodeId, nd);
  }
  } catch(err) {
    console.error('[_pgSelectNode] 运行时错误:', err);
    throw err; // 往上传给 .catch
  }
}

function _pgDetailRow(label, valueHtml) {
  return '<div style="display:flex;gap:8px;align-items:flex-start">' +
    '<span style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);width:64px;flex-shrink:0;padding-top:1px">' + label + '</span>' +
    '<span style="font-size:calc(12px * var(--font-scale));color:var(--color-text-primary,#DDE3EC);flex:1;word-break:break-all">' + valueHtml + '</span>' +
  '</div>';
}

function _pgDetailEdges(nodeId) {
  if (!_pgGraph) return '<span style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">—</span>';
  var edges = _pgGraph.getEdges().filter(function (e) {
    return e.getSourceCellId() === nodeId || e.getTargetCellId() === nodeId;
  });
  if (edges.length === 0) {
    return '<span style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + t('无关联边') + '</span>';
  }
  return edges.slice(0, 8).map(function (e) {
    var ed = e.getData() || {};
    var dir = e.getSourceCellId() === nodeId ? t('→ 输出') : t('← 输入');
    var typeLabel = ed.edge_type === 'material' ? t('物料') : ed.edge_type === 'energy' ? t('能量') : t('信号');
    var otherNodeId = e.getSourceCellId() === nodeId ? e.getTargetCellId() : e.getSourceCellId();
    var otherCell = _pgGraph.getCellById(otherNodeId);
    var otherName = otherCell ? (otherCell.getData() || {}).display_name || otherNodeId : otherNodeId;
    // 介质/设计参数/端口附加信息
    var extraParts = [];
    if (ed.medium) extraParts.push(t('介质:') + escapeHtml(ed.medium));
    if (ed.from_port || ed.to_port) extraParts.push(t('端口:') + escapeHtml((ed.from_port || '—') + '→' + (ed.to_port || '—')));
    if (ed.design_pressure != null) extraParts.push(ed.design_pressure.toFixed(2) + ' MPa');
    if (ed.design_temperature != null) extraParts.push(ed.design_temperature.toFixed(1) + ' °C');
    var extraHtml = extraParts.length > 0
      ? '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:1px;padding-left:0">' + extraParts.join(' · ') + '</div>'
      : '';
    return '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-regular,#94A1B5);' +
           'padding:4px 0;border-bottom:1px solid var(--color-border-subtle,rgba(255,255,255,0.04))">' +
      '<div style="display:flex;align-items:center;gap:6px">' +
        '<span style="color:' + (_PG_EDGE_COLORS[ed.edge_type] || 'var(--color-legacy-10b981)') + '">' + dir + '</span>' +
        '<span>' + escapeHtml(String(otherName)) + '</span>' +
        '<span style="color:var(--color-text-muted,#5C6A7F)">[' + typeLabel + ']</span>' +
      '</div>' +
      extraHtml +
    '</div>';
  }).join('') +
  (edges.length > 8 ? '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:4px">' + t('… 共 ') + edges.length + t(' 条边') + '</div>' : '');
}

function _pgUnwrapIpc(res) {
  if (res && typeof res === 'object' && 'ok' in res) return res.ok ? (res.data != null ? res.data : true) : null;
  return res;
}

function _pgFmtMoney(v) {
  var n = parseFloat(String(v));
  if (!isFinite(n)) return '-';
  return 'CNY ' + n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

async function _pgLoadInspectorLoss(nodeId, nd) {
  var box = document.getElementById('pgLossCard_' + nodeId);
  if (!box) return;
  try {
    var tr = await window.api.task.list({ limit: 30, offset: 0 });
    var tasks = (tr && tr.tasks) ? tr.tasks : (Array.isArray(tr) ? tr : []);
    if (nd && nd.process_code) {
      var sameProc = tasks.filter(function(task) { return task.process_code === nd.process_code; });
      if (sameProc.length > 0) tasks = sameProc;
    }
    if (tasks.length === 0) {
      box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);padding:8px">' +
        t('暂无可用于估算的任务') + '</div>';
      return;
    }
    var first = tasks[0];
    box.innerHTML = _pgBuildLossTaskSelect(nodeId, tasks, first.id) +
      '<div id="pgLossResult_' + nodeId + '" style="margin-top:6px"></div>';
    await pgRefreshNodeLoss(nodeId, first.id);
  } catch (e) {
    box.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--danger);padding:8px">' +
      escapeHtml(t('损失估算加载失败：') + (e.message || '')) + '</div>';
  }
}

function _pgBuildLossTaskSelect(nodeId, tasks, selectedId) {
  var options = tasks.map(function(task) {
    var id = parseInt(String(task.id), 10);
    var text = '[' + (task.task_code || ('#' + id)) + '] ' + (task.task_name || '');
    return '<option value="' + id + '"' + (id === selectedId ? ' selected' : '') + '>' + escapeHtml(text) + '</option>';
  }).join('');
  return '<select class="gw-select" style="width:100%;font-size:calc(11px * var(--font-scale))" ' + gwAction.on('change', 'pg.refreshNodeLoss', nodeId) + '>' +
    options + '</select>';
}

window.pgRefreshNodeLoss = async function(nodeId, taskIdRaw) {
  var result = document.getElementById('pgLossResult_' + nodeId);
  if (!result) return;
  var taskId = parseInt(String(taskIdRaw), 10);
  if (!isFinite(taskId)) {
    result.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);padding:8px">' + t('请选择任务') + '</div>';
    return;
  }
  result.innerHTML = '<div class="loading" style="padding:8px"><div class="spinner" style="width:14px;height:14px"></div></div>';
  try {
    var row = _pgUnwrapIpc(await window.api.econ.equipmentLossNode(taskId, nodeId));
    if (!row) throw new Error(t('无估算结果'));
    var loss = parseFloat(String(row.dailyLossCny));
    var lossHtml = isFinite(loss)
      ? '<span class="mono-num" style="color:var(--color-status-warning);font-weight:700">' + escapeHtml(_pgFmtMoney(loss)) + '</span>'
      : '<span style="color:var(--color-text-muted,#5C6A7F)">' + t('数据不足') + '</span>';
    var basis = (row.basis || []).slice(0, 3).map(function(b) {
      return '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);line-height:1.5">· ' + escapeHtml(b) + '</div>';
    }).join('');
    result.innerHTML = '<div style="padding:8px;border-radius:6px;background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.25)">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">' +
        '<span style="display:inline-flex;align-items:center;gap:5px;font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' +
          icon('alert-triangle', { size: 13 }) + t('估计损失') + '</span>' +
        '<span>' + lossHtml + '<span style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)"> / ' + t('天') + '</span></span>' +
      '</div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-regular,#94A1B5);margin-top:4px">' + escapeHtml(t(row.degradationKind || '健康偏移')) + '</div>' +
      '<div style="margin-top:4px">' + basis + '</div>' +
      '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:4px">' + t('估算结果，仅供诊断排序') + '</div>' +
    '</div>';
  } catch (e) {
    result.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--danger);padding:8px">' +
      escapeHtml(t('估算失败：') + (e.message || '')) + '</div>';
  }
};

function _pgCloseDetailPanel() {
  var panel = document.getElementById('pgDetailPanel');
  if (panel) {
    panel.style.width = '0';
    setTimeout(function() { if (_pgGraph) _pgGraph.resize(); }, 280);
  }
  // 重置所有节点描边为类型颜色
  if (_pgGraph) {
    _pgGraph.getNodes().forEach(function (n) {
      var typeColor = _PG_NODE_TYPE_COLORS[(n.getData() || {}).node_type] || 'rgba(255,255,255,0.12)';
      n.attr('body/stroke', typeColor);
      n.attr('body/strokeWidth', 1.5);
    });
  }
}

// 空状态提示
function _pgShowEmptyState(msg, opts) {
  // #5(c)：清空图谱单元但**保留 X6 容器 DOM**，再用覆盖层显示空状态。
  // 此前直接 `pgCanvas.innerHTML=...` 会销毁 X6 挂载点 → 触发一次空状态后，
  // 再切到有节点的工艺时 addNode 加进坏掉的图，整页白屏须刷新（正是 #5(c) 现象）。
  if (_pgGraph) { try { _pgGraph.clearCells(); } catch (_e) { /* 图未就绪忽略 */ } }
  var _tb = document.getElementById('pgTitleBlock');
  if (_tb) _tb.style.display = 'none'; // 空/错误态隐藏工程图标题栏
  var overlay = document.getElementById('pgEmptyOverlay');
  // 开箱即用：当前工艺无节点时，直接给"从工艺库一键装配"入口（本页仅管理员可达，无需额外鉴权）
  var libraryCta = opts && opts.libraryCta
    ? '<button class="btn btn-primary" style="margin-top:6px;font-size:calc(13px * var(--font-scale));padding:9px 22px" ' + gwAction('pg.importBundledPack') + '>' + t('从工艺库一键装配') + '</button>' +
      '<div style="font-size:calc(11px * var(--font-scale));opacity:0.7;max-width:80%;line-height:1.6">' + t('随软件预制 18+ 套标准工艺（FCC/加氢/乙烯/合成氨…），选一套即可出图，再按现场实际调整。') + '</div>'
    : '';
  if (overlay) {
    overlay.innerHTML =
      '<div style="font-size:calc(48px * var(--font-scale));opacity:0.3">⬡</div>' +
      '<div style="font-size:calc(14px * var(--font-scale));color:var(--color-text-regular,#94A1B5);white-space:pre-line;max-width:80%">' +
        escapeHtml(msg) + '</div>' +
      libraryCta +
      '<div style="font-size:calc(11px * var(--font-scale));opacity:0.6">' + t('或点击右上角「编辑图谱」进入编辑模式手动添加节点') + '</div>';
    overlay.style.display = 'flex';
    return;
  }
  // 兜底：覆盖层尚未渲染（如 X6 未初始化阶段）时退回旧行为
  var canvasEl = document.getElementById('pgCanvas');
  if (canvasEl) {
    canvasEl.innerHTML =
      '<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;' +
           'height:100%;gap:14px;color:var(--color-text-muted,#5C6A7F)">' +
        '<div style="font-size:calc(48px * var(--font-scale));opacity:0.3">⬡</div>' +
        '<div style="font-size:calc(14px * var(--font-scale));color:var(--color-text-regular,#94A1B5);white-space:pre-line;text-align:center">' +
          escapeHtml(msg) + '</div>' +
      '</div>';
  }
}

// #5(c)：渲染到有节点时隐藏空状态覆盖层
function _pgHideEmptyState() {
  var overlay = document.getElementById('pgEmptyOverlay');
  if (overlay) overlay.style.display = 'none';
}

// 工程图标题栏 + 图例填充（仅在有节点渲染后调用）。数据均取现成：工艺名取自工艺筛选器
// 选中项、制图人取自 currentUserInfo、日期取当天——不杜撰、缺失则省略该行。
function _pgUpdateTitleBlock(nodeCount, edgeCount) {
  var el = document.getElementById('pgTitleBlock');
  if (!el) return;
  var procName = '';
  var sel = document.getElementById('pgProcessFilter');
  if (sel && sel.selectedIndex >= 0 && sel.options[sel.selectedIndex]) procName = sel.options[sel.selectedIndex].text || '';
  if (!procName) procName = _pgCurrentProcessCode || t('全部工艺');
  var user = (typeof currentUserInfo !== 'undefined' && currentUserInfo)
    ? (currentUserInfo.username || currentUserInfo.name || currentUserInfo.display_name || '') : '';
  var dateStr = new Date().toLocaleDateString();
  var muted = 'var(--color-text-muted,#5C6A7F)';
  var txt   = 'var(--color-text-regular,#94A1B5)';
  function row(k, v) {
    return '<div style="display:flex;gap:6px;white-space:nowrap"><span style="color:' + muted + ';width:30px">' + k +
      '</span><span style="color:' + txt + '">' + v + '</span></div>';
  }
  function legendItem(style, label) {
    return '<div style="display:flex;align-items:center;gap:6px"><span style="display:inline-block;width:16px;height:0;' + style + '"></span>' + label + '</div>';
  }
  el.innerHTML =
    '<div style="padding:6px 9px;display:flex;flex-direction:column;gap:2px">' +
      '<div style="font-weight:700;color:var(--color-text-primary,#DDE3EC);letter-spacing:0.04em;margin-bottom:2px">' + t('工艺流程图 P&ID') + '</div>' +
      row(t('工艺'), '<span style="font-weight:600;color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(procName) + '</span>') +
      row(t('规模'), nodeCount + t(' 节点 · ') + edgeCount + t(' 连线')) +
      row(t('日期'), escapeHtml(dateStr)) +
      (user ? row(t('制图'), escapeHtml(user)) : '') +
    '</div>' +
    '<div style="border-top:1px solid var(--color-border-base,rgba(255,255,255,0.10));padding:5px 9px;display:flex;flex-direction:row;flex-wrap:wrap;gap:3px 12px;color:' + muted + '">' +
      legendItem('border-top:2px solid var(--color-legacy-10b981)', t('物料')) +
      legendItem('border-top:2px solid var(--color-legacy-f43f5e)', t('回流')) +
      legendItem('border-top:2px dashed var(--color-legacy-94a1b5)', t('能量 / 信号')) +
    '</div>';
  el.style.display = 'block';
}

// ── 工具栏操作（全局函数，由 onclick 调用）──────────────────────────────────
window.pgFitView = function () {
  if (!_pgGraph) return;
  _pgGraph.zoomToFit({ padding: 40 });
  _pgGraph.centerContent();
};

// 导出当前工艺图纸为 PNG（复用 pid-symbols.js 的共享导出助手）
window.pgExportDrawing = function () {
  var base = t('工艺图纸');
  if (_pgCurrentProcessCode) base = base + '_' + _pgCurrentProcessCode;
  window.exportX6Graph(_pgGraph, base, 'png');
};

window.pgZoomIn = function () {
  if (!_pgGraph) return;
  _pgGraph.zoom(0.2);
};

window.pgZoomOut = function () {
  if (!_pgGraph) return;
  _pgGraph.zoom(-0.2);
};

window.pgReload = async function () {
  if (!_pgGraph) return;
  _pgCloseDetailPanel();
  _pgSelectedNodeId = null;
  await _pgLoadAndRender();
  // Q4：刷新后恢复返回按钮状态
  _pgCheckReturnBtn();
  showToast(t('图谱已刷新'), 'success');
};

// Q4：检查并显示「返回数据编辑」按钮
function _pgCheckReturnBtn() {
  var btn = document.getElementById('pgReturnEditorBtn');
  if (btn) btn.style.display = window._pgReturnToEditor ? '' : 'none';
}

window.pgReturnToEditor = function() {
  window._pgReturnToEditor = false;
  if (typeof switchPage === 'function') switchPage('page-task-data-editor');
};

window.pgCloseDetail = function () {
  _pgCloseDetailPanel();
  _pgSelectedNodeId = null;
};

// ═══════════════════════════════════════════════════════════════════════════
// Phase 5.3：编辑模式
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 兼容设置 X6 交互模式。
 * X6 v2（当前 2.19.2）无 setInteracting，改写 graph.options.interacting；
 * 保留对 v1 setInteracting 的兼容。
 */
function _pgSetInteracting(opts) {
  if (!_pgGraph) return;
  if (typeof _pgGraph.setInteracting === 'function') {
    _pgGraph.setInteracting(opts);
  } else if (_pgGraph.options) {
    _pgGraph.options.interacting = opts;
  }
}

// ── 进入 / 退出编辑模式 ─────────────────────────────────────────────────────
window.pgEnterEditMode = async function () {
  if (!_pgGraph) return;
  if (_pgViewMode !== 'config' || !_pgIsViewAllowed('config')) {
    showToast(t('组态编辑仅可在组态视图中使用'), 'error');
    return;
  }
  if (typeof currentUserInfo === 'undefined' || !currentUserInfo || currentUserInfo.role !== 'admin') {
    showToast(t('当前账号只能使用运行/分析/审计视图，不能进入组态编辑'), 'error');
    return;
  }
  // 申请 Capability Token（需要二次密码验证）
  var token = null;
  try {
    token = await requestCapabilityToken('graph.edit', t('修改图谱拓扑为高危操作，请再次输入密码'));
  } catch (e) { /* 用户取消 */ }
  if (!token) return;
  // W-2 修复：缓存 token 供本次编辑会话所有操作复用
  _pgCachedEditToken = token;
  _pgCachedEditTokenAt = Date.now();

  _pgEditMode = true;
  _pgUndoStack = [];
  _pgPendingChanges = {};

  // 切换 X6 交互模式：允许拖动节点（X6 v2 用 options.interacting，兼容 v1 setInteracting）
  _pgSetInteracting({
    nodeMovable: true,
    edgeMovable: false,
    edgeLabelMovable: false,
    arrowheadMovable: false,
    vertexMovable: false,
    vertexAddable: false,
    vertexDeletable: false,
  });

  // 拖动结束时记录变更
  _pgGraph.on('node:moved', function (params) {
    var node = params.node;
    if (!node) return;
    var pos = node.getPosition();
    var nd = node.getData() || {};
    var prevX = nd.x != null ? nd.x : pos.x;
    var prevY = nd.y != null ? nd.y : pos.y;

    // 推入撤销栈
    _pgUndoStack.push({ type: 'move', nodeId: node.id, prevX: prevX, prevY: prevY });
    if (_pgUndoStack.length > 20) _pgUndoStack.shift();

    // 更新节点 data 记录新坐标
    node.setData(Object.assign({}, nd, { x: pos.x, y: pos.y }));

    // 记录待保存变更
    if (!_pgPendingChanges[node.id]) _pgPendingChanges[node.id] = {};
    _pgPendingChanges[node.id].x = pos.x;
    _pgPendingChanges[node.id].y = pos.y;

    _pgRefreshSaveBtn();
  });

  // 右键菜单（节点上右键）
  _pgGraph.on('node:contextmenu', function (params) {
    params.e.preventDefault();
    var node = params.node;
    if (!node) return;
    _pgShowCtxMenu(params.e.clientX, params.e.clientY, node.id);
  });

  // 画布右键（空白区）
  _pgGraph.on('blank:contextmenu', function (params) {
    params.e.preventDefault();
    _pgShowCtxMenuBlank(params.e.clientX, params.e.clientY, params.x, params.y);
  });

  // 边右键（编辑模式下删除连线）
  _pgGraph.on('edge:contextmenu', function (params) {
    params.e.preventDefault();
    var edge = params.edge;
    if (!edge) return;
    _pgShowCtxMenuEdge(params.e.clientX, params.e.clientY, edge.id);
  });

  // 键盘快捷键（Ctrl+Z 撤销）
  document.addEventListener('keydown', _pgKeyHandler);

  // 渲染并展开组件坞（加错误捕获，定位静默失败）
  try {
    _pgRenderStencil();
    _pgSetStencilVisible(true);
  } catch (err) {
    showToast(t('组件坞渲染失败: ') + (err && err.message ? err.message : String(err)), 'error');
    console.error('[pgStencil]', err);
  }

  // 画布加编辑网格
  var canvasEl = document.getElementById('pgCanvas');
  if (canvasEl) canvasEl.classList.add('pg-edit-grid');

  // 更新 UI
  _pgSetEditUI(true);
  showToast(t('已进入编辑模式 — 从左侧组件坞拖拽图元，或右键节点操作'), 'info');
};

window.pgExitEditMode = function () {
  if (!_pgGraph) return;
  if (Object.keys(_pgPendingChanges).length > 0) {
    showConfirmModal(t('有未保存的变更，确定退出编辑模式（变更将丢失）？'), function () {
      _pgLeaveEditMode();
    }, true);
    return;
  }
  _pgLeaveEditMode();
};

function _pgLeaveEditMode() {
  _pgEditMode = false;
  _pgUndoStack = [];
  _pgPendingChanges = {};
  // 注：不在此清除 token 缓存。用户要求"停留在工艺组态中心期间验证一次即可"，
  // 切换画布只读/编辑模式不应让会话 token 失效；token 仅在「离开本页面」时清除
  // （见 app.js navigateTo 中对 _pgClearEditTokenCache 的调用）。
  _pgCloseCtxMenu();
  document.removeEventListener('keydown', _pgKeyHandler);

  // 收起组件坞 + 移除编辑网格
  _pgSetStencilVisible(false);
  var canvasEl2 = document.getElementById('pgCanvas');
  if (canvasEl2) canvasEl2.classList.remove('pg-edit-grid');

  if (_pgGraph) {
    // 重置为只读
    _pgSetInteracting({
      nodeMovable: false, edgeMovable: false, edgeLabelMovable: false,
      arrowheadMovable: false, vertexMovable: false, vertexAddable: false, vertexDeletable: false,
    });
    _pgGraph.off('node:moved');
    _pgGraph.off('node:contextmenu');
    _pgGraph.off('blank:contextmenu');
    _pgGraph.off('edge:contextmenu');
  }

  _pgSetEditUI(false);
}

function _pgSetEditUI(editing) {
  var readTools  = document.getElementById('pgReadTools');
  var editTools  = document.getElementById('pgEditTools');
  var modeLabel  = document.getElementById('pgModeLabel');
  if (readTools) readTools.style.display = editing ? 'none' : 'flex';
  if (editTools) editTools.style.display = editing ? 'flex' : 'none';
  if (modeLabel) {
    modeLabel.innerHTML = editing ? (icon('edit', { size: 13, color: 'var(--color-status-warning,#F59E0B)' }) + ' ' + t('编辑模式')) : t('只读模式');
    modeLabel.style.color = editing ? 'var(--color-status-warning,#F59E0B)' : 'var(--color-text-muted,#5C6A7F)';
  }
  // 编辑模式下：节点拖动时设鼠标样式
  var canvasEl = document.getElementById('pgCanvas');
  if (canvasEl) canvasEl.style.cursor = editing ? 'grab' : 'default';
  _pgApplyViewMode();
}

function _pgRefreshSaveBtn() {
  var saveBtn = document.getElementById('pgSaveBtn');
  var hasChanges = Object.keys(_pgPendingChanges).length > 0;
  if (saveBtn) saveBtn.style.display = hasChanges ? 'inline-flex' : 'none';
}

// ── 组件坞 —— 渲染 / 显隐 / 拖拽 ────────────────────────────────────────────

/**
 * 组件坞图标 = 对应节点类型的真实 P&ID 符号缩略图（同 pid-symbols.js 单一事实来源，无 emoji）。
 * pidSymbolFor 命中（含归一/关键字就近匹配）则渲染 18×14 内联 SVG，描边走类型色；
 * 未命中（真正未知的自定义设备）回退一个中性方块占位，保证图标槽不塌陷。
 */
function _pgStencilIconSvg(nodeType, color) {
  var stroke = escapeHtml(color || 'var(--color-legacy-94a1b5)');
  var sym = (typeof pidSymbolFor === 'function') ? pidSymbolFor(nodeType) : null;
  if (sym) {
    return '<svg class="pg-stencil-icon" viewBox="0 0 ' + sym.w + ' ' + sym.h + '" ' +
      'preserveAspectRatio="xMidYMid meet" aria-hidden="true">' +
      '<path d="' + sym.d + '" fill="none" stroke="' + stroke + '" stroke-width="5" ' +
      'stroke-linejoin="round" stroke-linecap="round"/></svg>';
  }
  return '<svg class="pg-stencil-icon" viewBox="0 0 24 16" preserveAspectRatio="xMidYMid meet" aria-hidden="true">' +
    '<rect x="3" y="2" width="18" height="12" rx="2" fill="none" stroke="' + stroke + '" stroke-width="1.5"/></svg>';
}

/** 渲染组件坞内容（分组 + 图元列表 + 动态自定义设备类目） */
function _pgRenderStencil() {
  var container = document.getElementById('pgStencilGroups');
  if (!container) return;
  var html = '';
  _PG_STENCIL_GROUPS.forEach(function(group) {
    html += '<div class="pg-stencil-group">' +
      '<div class="pg-stencil-group-title"' + (group.tip ? ' title="' + escapeHtml(group.tip) + '"' : '') + '>' + escapeHtml(group.label) + '</div>';
    group.items.forEach(function(item) {
      html += '<div class="pg-stencil-item" draggable="true"' +
        ' data-node-type="' + escapeHtml(item.type) + '"' +
        ' title="' + escapeHtml(item.label) + (item.desc ? '  ' + item.desc : '') + '">' +
        _pgStencilIconSvg(item.type, item.color) +
        '<span class="pg-stencil-label">' + escapeHtml(item.label) + '</span>' +
        '<span class="pg-stencil-type-dot" style="background:' + escapeHtml(item.color || 'var(--color-legacy-5c6a7f)') + '"></span>' +
      '</div>';
    });
    html += '</div>';
  });
  // #10 治本：动态加载 equipment_class_defs 自定义设备类目（图标同样走真实符号缩略图，
  // class_code 经 pidSymbolFor 归一/关键字匹配多数能落到设备符号，匹配不到才回退方块占位）
  var customClasses = (_pgEquipClassList || []).filter(function(cls) {
    return !_PG_NODE_TYPE_LABELS[cls.class_code];
  });
  if (customClasses.length > 0) {
    html += '<div class="pg-stencil-group">' +
      '<div class="pg-stencil-group-title">' + t('自定义设备') + '</div>';
    customClasses.forEach(function(cls) {
      html += '<div class="pg-stencil-item" draggable="true"' +
        ' data-node-type="' + escapeHtml(cls.class_code) + '"' +
        ' title="' + escapeHtml(t(cls.class_name)) + '">' +
        _pgStencilIconSvg(cls.class_code, '#94A1B5') +
        '<span class="pg-stencil-label">' + escapeHtml(t(cls.class_name)) + '</span>' +
        '<span class="pg-stencil-type-dot" style="background:var(--color-legacy-5c6a7f)"></span>' +
      '</div>';
    });
    html += '</div>';
  }
  container.innerHTML = html;

  // P1-4：单元素 dragstart+dragend 两事件，走 addEventListener 委托（不用 data-action）。
  // 容器 #pgStencilGroups 持久存在，但 innerHTML 每次重设——委托挂容器本身，用标志防重复 attach。
  if (container && !container._pgDragDelegated) {
    container._pgDragDelegated = true;
    container.addEventListener('dragstart', function (e) {
      var it = e.target.closest && e.target.closest('.pg-stencil-item');
      if (it) pgStencilDragStart(e, it.getAttribute('data-node-type'));
    });
    container.addEventListener('dragend', function (e) {
      var it = e.target.closest && e.target.closest('.pg-stencil-item');
      if (it) pgStencilDragEnd(e);
    });
  }
}

/** 展开/收起组件坞面板 */
function _pgSetStencilVisible(visible) {
  var panel = document.getElementById('pgStencilPanel');
  if (!panel) {
    console.warn('[stencil] pgStencilPanel 未找到，DOM 可能未就绪');
    return;
  }
  panel.style.width = visible ? '220px' : '0';
  panel.style.minWidth = visible ? '220px' : '0';
  panel.style.overflow = 'hidden';
  if (visible) {
    // 确保内容可见
    var inner = document.getElementById('pgStencilInner');
    if (inner) inner.style.display = 'flex';
  }
  if (_pgGraph && visible) {
    setTimeout(function() { if (_pgGraph) _pgGraph.resize(); }, 280);
  }
}

/** 工具栏t("组件坞")按钮：切换显隐（用显式 220px 判断，避免'0'/'0px'/''歧义）*/
window.pgToggleStencil = function() {
  var panel = document.getElementById('pgStencilPanel');
  if (!panel) return;
  var isVisible = panel.style.width === '220px';
  _pgSetStencilVisible(!isVisible);
};

// ── 拖拽事件（图元 → 画布）────────────────────────────────────────────────

/** 图元开始拖拽：记录 node_type 到 dataTransfer */
window.pgStencilDragStart = function(e, nodeType) {
  e.dataTransfer.setData('text/plain', nodeType);
  e.dataTransfer.effectAllowed = 'copy';
  var el = e.currentTarget;
  if (el) el.classList.add('dragging');
};

/** 图元拖拽结束：清理样式 */
window.pgStencilDragEnd = function(e) {
  var el = e.currentTarget;
  if (el) el.classList.remove('dragging');
};

/** 画布 dragover：允许 drop + 高亮 */
window.pgCanvasDragOver = function(e) {
  if (!_pgEditMode) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  var wrap = document.getElementById('pgCanvasWrap');
  if (wrap) wrap.classList.add('pg-drop-active');
};

/** 画布 dragleave：移除高亮 */
window.pgCanvasDragLeave = function(e) {
  var wrap = document.getElementById('pgCanvasWrap');
  if (wrap) wrap.classList.remove('pg-drop-active');
};

/** 画布 drop：根据坐标创建节点 */
window.pgCanvasDrop = async function(e) {
  e.preventDefault();
  var wrap = document.getElementById('pgCanvasWrap');
  if (wrap) wrap.classList.remove('pg-drop-active');
  if (!_pgEditMode || !_pgGraph) return;

  var nodeType = e.dataTransfer.getData('text/plain');
  if (!nodeType) return;

  // 将鼠标客户端坐标转换为画布内坐标
  var canvasEl = document.getElementById('pgCanvas');
  if (!canvasEl) return;
  var rect = canvasEl.getBoundingClientRect();
  var clientX = e.clientX - rect.left;
  var clientY = e.clientY - rect.top;

  // X6 的 clientToLocal 转换（含平移/缩放）
  var graphPoint = { x: clientX, y: clientY };
  try {
    if (_pgGraph.clientToLocal) graphPoint = _pgGraph.clientToLocal(graphPoint);
  } catch (_e) { /* 部分 X6 版本 API 差异，降级用原始坐标 */ }

  await pgAddNodeFromDrop(nodeType, Math.round(graphPoint.x), Math.round(graphPoint.y));
};

/**
 * 拖拽建节点的核心逻辑：直接创建节点（无对话框），自动命名，立即选中。
 * 用户可随后通过右键 → 重命名，或 Phase 2 的属性栏编辑。
 */
window.pgAddNodeFromDrop = async function(nodeType, graphX, graphY) {
  var defaultName = t(_PG_NODE_TYPE_LABELS[nodeType]) || nodeType;
  // 同类型节点多个时加序号
  var existingCount = _pgGraph ? _pgGraph.getNodes().filter(function(n) {
    return (n.getData() || {}).node_type === nodeType;
  }).length : 0;
  if (existingCount > 0) defaultName = defaultName + '-' + (existingCount + 1);

  // Q1a：自动生成物理位号（区域分段递增）
  var autoNodeCode = await _pgGenerateNodeCode(nodeType, null);

  var _addTok = await _pgRequestEditToken();
  if (!_addTok) { showToast(t('需要二次验证才能添加节点'), 'error'); return; }

  try {
    var result = await window.api.graph.addNode({
      nodeType: nodeType,
      displayName: defaultName,
      nodeCode: autoNodeCode,
      x: graphX,
      y: graphY,
      z: 0,
    }, _addTok);
    if (!result || !result.ok) {
      showToast(t('添加节点失败：') + gwApiErr(result, t('未知错误')), 'error');
      return;
    }
    var nd = result.data;
    if (_pgGraph) {
      _pgGraph.addNode(_pgBuildNodeConfig(nd));
      _pgUndoStack.push({ type: 'addNode', nodeId: nd.node_id, nodeData: nd });
      if (_pgUndoStack.length > 20) _pgUndoStack.shift();
      // 选中新节点
      setTimeout(function() { _pgSelectNode(nd.node_id); }, 50);
    }
    _pgRefreshSaveBtn();
  } catch (e) {
    showToast(t('添加节点出错：') + (e && e.message ? e.message : String(e)), 'error');
  }
};

// ── 保存变更 ────────────────────────────────────────────────────────────────
window.pgSaveChanges = async function () {
  if (!_pgGraph) return;
  var nodeIds = Object.keys(_pgPendingChanges);
  if (nodeIds.length === 0) { showToast(t('没有待保存的变更'), 'info'); return; }

  var saveBtn = document.getElementById('pgSaveBtn');
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = t('保存中…'); }

  var _saveTok = await _pgRequestEditToken();
  if (!_saveTok) {
    showToast(t('需要二次验证才能保存变更'), 'error');
    if (saveBtn) { saveBtn.disabled = false; saveBtn.innerHTML = icon('save', { size: 13 }) + ' ' + t('保存变更'); }
    return;
  }

  var failCount = 0;
  for (var i = 0; i < nodeIds.length; i++) {
    var nid = nodeIds[i];
    var changes = _pgPendingChanges[nid];
    try {
      var result = await window.api.graph.updateNode(nid, changes, _saveTok);
      if (!result || !result.ok) failCount++;
    } catch (e) {
      failCount++;
    }
  }

  if (failCount === 0) {
    _pgPendingChanges = {};
    showToast(t('图谱变更已保存（') + nodeIds.length + t(' 个节点）'), 'success');
  } else {
    showToast(t('保存时出现 ') + failCount + t(' 个错误，请检查'), 'error');
  }

  _pgRefreshSaveBtn();
  if (saveBtn) { saveBtn.disabled = false; saveBtn.innerHTML = icon('save', { size: 13 }) + ' ' + t('保存变更'); }
};

// ── 撤销 ───────────────────────────────────────────────────────────────────
window.pgUndo = function () {
  if (_pgUndoStack.length === 0) { showToast(t('没有可撤销的操作'), 'info'); return; }
  var op = _pgUndoStack.pop();
  if (!_pgGraph) return;

  if (op.type === 'move') {
    var node = _pgGraph.getCellById(op.nodeId);
    if (node) {
      node.setPosition(op.prevX, op.prevY);
      var nd = node.getData() || {};
      node.setData(Object.assign({}, nd, { x: op.prevX, y: op.prevY }));
      if (_pgPendingChanges[op.nodeId]) {
        _pgPendingChanges[op.nodeId].x = op.prevX;
        _pgPendingChanges[op.nodeId].y = op.prevY;
      }
    }
  } else if (op.type === 'addNode') {
    var cell = _pgGraph.getCellById(op.nodeId);
    if (cell) { _pgGraph.removeCell(cell); }
    delete _pgPendingChanges[op.nodeId];
  } else if (op.type === 'deleteNode') {
    // 恢复被删除的节点（重新绘制）
    _pgGraph.addNode(_pgBuildNodeConfig(op.nodeData));
  } else if (op.type === 'deleteEdge') {
    _pgGraph.addEdge(_pgBuildEdgeConfig(op.edgeData));
  } else if (op.type === 'rename') {
    var rnode = _pgGraph.getCellById(op.nodeId);
    if (rnode) {
      var rnd = rnode.getData() || {};
      var _rndPrev = Object.assign({}, rnd, { display_name: op.prevName });
      rnode.setData(_rndPrev);
      rnode.setLabel(_pgNodeLabelText(_rndPrev));
      if (_pgPendingChanges[op.nodeId]) {
        _pgPendingChanges[op.nodeId].displayName = op.prevName;
      }
    }
  }

  _pgRefreshSaveBtn();
};

var _pgKeyHandler = function (e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
    e.preventDefault();
    pgUndo();
  }
};

// ── 添加节点对话框 ──────────────────────────────────────────────────────────
window.pgAddNodeDialog = function (canvasX, canvasY) {
  var defaultX = canvasX != null ? Math.round(canvasX) : 100;
  var defaultY = canvasY != null ? Math.round(canvasY) : 100;

  var typeOptions = [
    ['unit', t('操作单元（默认）')], ['reactor', t('反应器')], ['tank', t('储罐')],
    ['heat-exchanger', t('换热器')], ['pump', t('泵')], ['valve', t('阀门')], ['sensor', t('传感器/仪表')],
  ].map(function (o) {
    return '<option value="' + o[0] + '">' + o[1] + '</option>';
  }).join('');

  var html =
    '<div style="display:flex;flex-direction:column;gap:12px;padding:4px 0">' +
      '<div><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('显示名称 *') + '</label>' +
        '<input id="pgAddNodeName" class="form-control" style="margin-top:4px" placeholder="' + t('如：一号反应器') + '"></div>' +
      '<div><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('节点类型') + '</label>' +
        '<select id="pgAddNodeType" class="form-control" style="margin-top:4px">' + typeOptions + '</select></div>' +
      '<div style="display:flex;gap:8px">' +
        '<div style="flex:1"><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('X 坐标') + '</label>' +
          '<input id="pgAddNodeX" class="form-control" type="number" value="' + defaultX + '" style="margin-top:4px"></div>' +
        '<div style="flex:1"><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('Y 坐标') + '</label>' +
          '<input id="pgAddNodeY" class="form-control" type="number" value="' + defaultY + '" style="margin-top:4px"></div>' +
      '</div>' +
      '<div><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('高程 Z（米，用于液压头验证）') + '</label>' +
        '<input id="pgAddNodeZ" class="form-control" type="number" value="0" style="margin-top:4px"></div>' +
      '<div style="display:flex;gap:8px">' +
        '<div style="flex:1"><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('位号（node_code，可选）') + '</label>' +
          '<input id="pgAddNodeCode" class="form-control" placeholder="' + t('如：R-101') + '" style="margin-top:4px"></div>' +
        '<div style="flex:1"><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('所属区域（可选）') + '</label>' +
          '<input id="pgAddNodeArea" class="form-control" placeholder="' + t('如：AREA-A') + '" style="margin-top:4px"></div>' +
      '</div>' +
      '<div><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('关联字段编码（可选）') + '</label>' +
        '<input id="pgAddNodeField" class="form-control" placeholder="' + t('如：TEMP_REACT_01') + '" style="margin-top:4px"></div>' +
    '</div>';

  showModal(t('添加节点'), html,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('pg.doAddNodeFromDialog') + '>' + t('添加') + '</button>');
};

window._pgDoAddNodeFromDialog = async function () {
        var name     = (document.getElementById('pgAddNodeName')  || {}).value;
        var type     = (document.getElementById('pgAddNodeType')  || {}).value;
        var x        = parseFloat((document.getElementById('pgAddNodeX') || {}).value) || 0;
        var y        = parseFloat((document.getElementById('pgAddNodeY') || {}).value) || 0;
        var z        = parseFloat((document.getElementById('pgAddNodeZ') || {}).value) || 0;
        var nodeCode = ((document.getElementById('pgAddNodeCode') || {}).value || '').trim();
        var areaCode = ((document.getElementById('pgAddNodeArea') || {}).value || '').trim();
        var field    = ((document.getElementById('pgAddNodeField') || {}).value || '').trim();

        if (!name || !name.trim()) { showToast(t('请填写显示名称'), 'error'); return; }

        var _dialogTok = await _pgRequestEditToken();
        if (!_dialogTok) { showToast(t('需要二次验证才能添加节点'), 'error'); return; }

        try {
          var result = await window.api.graph.addNode({
            displayName: name.trim(),
            nodeType: type,
            x: x, y: y, z: z,
            nodeCode: nodeCode || null,
            parentAreaCode: areaCode || null,
            linkedFieldCode: field || null,
          }, _dialogTok);
          if (!result || !result.ok) {
            showToast(t('添加节点失败：') + gwApiErr(result, t('未知错误')), 'error');
            return;
          }
          var nd = result.data;
          if (_pgGraph) {
            _pgGraph.addNode(_pgBuildNodeConfig(nd));
            _pgUndoStack.push({ type: 'addNode', nodeId: nd.node_id, nodeData: nd });
            if (_pgUndoStack.length > 20) _pgUndoStack.shift();
          }
          showToast(t('节点已添加：') + name.trim(), 'success');
          _pgRefreshSaveBtn();
          closeModal();
        } catch (e) {
          showToast(t('添加节点出错：') + (e && e.message ? e.message : String(e)), 'error');
        }
};

// ── 右键菜单 ───────────────────────────────────────────────────────────────

function _pgCloseCtxMenu() {
  if (_pgCtxMenu && _pgCtxMenu.parentNode) {
    _pgCtxMenu.parentNode.removeChild(_pgCtxMenu);
  }
  _pgCtxMenu = null;
}

// 节点上右键
function _pgShowCtxMenu(clientX, clientY, nodeId) {
  _pgCloseCtxMenu();
  var menu = document.createElement('div');
  menu.id = 'pgCtxMenu';
  menu.style.cssText =
    'position:fixed;left:' + clientX + 'px;top:' + clientY + 'px;' +
    'background:var(--color-bg-elevated,#252936);border:1px solid var(--color-border-base,rgba(255,255,255,0.08));' +
    'border-radius:6px;box-shadow:0 4px 20px rgba(0,0,0,0.4);padding:4px 0;z-index:9999;min-width:160px';

  menu.innerHTML = _pgCtxItem(icon('edit',{size:13}) + ' ' + t('重命名节点'), 'rename-node', [nodeId]) +
                   _pgCtxItem(t('连接到其他节点'), 'connect-node', [nodeId]) +
                   '<div style="height:1px;background:var(--color-border-subtle,rgba(255,255,255,0.04));margin:4px 0"></div>' +
                   _pgCtxItem(icon('trash',{size:13}) + ' ' + t('删除节点'), 'delete-node', [nodeId], 'var(--color-status-critical,#E11D48)');

  document.body.appendChild(menu);
  _pgCtxMenu = menu;

  // 点击其他区域关闭
  setTimeout(function () {
    document.addEventListener('click', _pgCloseCtxMenu, { once: true });
  }, 0);
}

// 画布空白右键（添加节点快捷方式）
function _pgShowCtxMenuBlank(clientX, clientY, canvasX, canvasY) {
  _pgCloseCtxMenu();
  var menu = document.createElement('div');
  menu.id = 'pgCtxMenu';
  menu.style.cssText =
    'position:fixed;left:' + clientX + 'px;top:' + clientY + 'px;' +
    'background:var(--color-bg-elevated,#252936);border:1px solid var(--color-border-base,rgba(255,255,255,0.08));' +
    'border-radius:6px;box-shadow:0 4px 20px rgba(0,0,0,0.4);padding:4px 0;z-index:9999;min-width:160px';

  menu.innerHTML = _pgCtxItem(t('＋ 在此处添加节点'), 'add-node', [Number((canvasX || 0).toFixed(0)), Number((canvasY || 0).toFixed(0))]);

  document.body.appendChild(menu);
  _pgCtxMenu = menu;

  setTimeout(function () {
    document.addEventListener('click', _pgCloseCtxMenu, { once: true });
  }, 0);
}

function _pgCtxItem(label, action, args, color) {
  var colorStyle = color ? 'color:' + color + ';' : '';
  var argJson = encodeURIComponent(JSON.stringify(args || []));
  return '<div class="pg-ctx-menu-item" style="padding:8px 14px;font-size:calc(12px * var(--font-scale));cursor:pointer;' + colorStyle +
    'color:' + (color || 'var(--color-text-primary,#DDE3EC)') + '"' +
    ' data-pg-context-action="' + action + '" data-pg-context-args="' + argJson + '" ' + gwAction('pg.runContextAction') + '>' + label + '</div>';
}

window.pgRunContextAction = function(item) {
  var action = item && item.dataset ? item.dataset.pgContextAction : '';
  var args = [];
  try { args = JSON.parse(decodeURIComponent(item.dataset.pgContextArgs || '[]')); } catch (_) { return; }
  if (!Array.isArray(args)) return;
  if (action === 'rename-node' && typeof args[0] === 'string') pgCtxRename(args[0]);
  else if (action === 'connect-node' && typeof args[0] === 'string') pgCtxConnectMode(args[0]);
  else if (action === 'delete-node' && typeof args[0] === 'string') pgCtxDeleteNode(args[0]);
  else if (action === 'add-node' && Number.isFinite(args[0]) && Number.isFinite(args[1])) pgAddNodeDialog(args[0], args[1]);
  else if (action === 'edit-edge-ports' && typeof args[0] === 'string') pgCtxEditEdgePorts(args[0]);
  else if (action === 'delete-edge' && typeof args[0] === 'string') pgCtxDeleteEdge(args[0]);
};

// 边右键菜单（编辑模式）
function _pgShowCtxMenuEdge(clientX, clientY, edgeId) {
  _pgCloseCtxMenu();
  var menu = document.createElement('div');
  menu.id = 'pgCtxMenu';
  menu.style.cssText =
    'position:fixed;left:' + clientX + 'px;top:' + clientY + 'px;' +
    'background:var(--color-bg-elevated,#252936);border:1px solid var(--color-border-base,rgba(255,255,255,0.08));' +
    'border-radius:6px;box-shadow:0 4px 20px rgba(0,0,0,0.4);padding:4px 0;z-index:9999;min-width:160px';
  menu.innerHTML =
    _pgCtxItem(icon('edit',{size:13}) + ' ' + t('编辑端口'), 'edit-edge-ports', [edgeId]) +
    _pgCtxItem(icon('trash',{size:13}) + ' ' + t('删除此连线'), 'delete-edge', [edgeId], 'var(--color-status-critical,#E11D48)');
  document.body.appendChild(menu);
  _pgCtxMenu = menu;
  setTimeout(function () {
    document.addEventListener('click', _pgCloseCtxMenu, { once: true });
  }, 0);
}

// P0-A2：编辑边端口（弹窗）
window.pgCtxEditEdgePorts = async function (edgeId) {
  _pgCloseCtxMenu();
  if (!_pgGraph) return;
  var edge = _pgGraph.getCellById(edgeId);
  if (!edge) return;
  var ed = edge.getData() || {};
  var fromPorts = _pgGetNodePortList(ed.from_node);
  var toPorts   = _pgGetNodePortList(ed.to_node);
  var fromPortHtml = _pgPortSelectHtml('pgEditFromPort', fromPorts, ed.from_port || '', t('源节点出口端口'));
  var toPortHtml   = _pgPortSelectHtml('pgEditToPort',   toPorts,   ed.to_port   || '', t('目标节点入口端口'));
  // P0-D4：流量字段绑定（始终可配，与端口无关）
  var _flowFields = await _pgLoadFlowFields();
  var flowFieldHtml = _pgFlowFieldSelectHtml('pgEditFlowField', ed.linked_flow_field_code || '', _flowFields);
  var token = await _pgRequestEditToken();
  if (!token) return;
  showModal(t('编辑连线端口与流量字段'),
    '<div style="display:flex;flex-direction:column;gap:10px;padding:4px 0">' +
      (fromPortHtml || '') + (toPortHtml || '') + flowFieldHtml +
    '</div>',
    '<button class="btn btn-primary" ' + gwAction('pg.saveEdgePorts', edgeId, JSON.stringify(token)) + '>' + t('保存') + '</button>' +
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>',
    false
  );
};

window._pgSaveEdgePorts = async function (edgeId, tokenStr) {
  var token;
  try { token = JSON.parse(tokenStr); } catch (e) { token = tokenStr; }
  var fromPort = ((document.getElementById('pgEditFromPort') || {}).value || '') || null;
  var toPort   = ((document.getElementById('pgEditToPort')   || {}).value || '') || null;
  var flowField = ((document.getElementById('pgEditFlowField') || {}).value || '') || null;
  var res = await window.api.graph.updateEdge(edgeId, { fromPort: fromPort, toPort: toPort, linkedFlowFieldCode: flowField }, token);
  if (!res || !res.ok) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  // 更新 X6 边数据 + 标签
  var edge = _pgGraph && _pgGraph.getCellById(edgeId);
  if (edge) {
    var ed = Object.assign({}, edge.getData() || {}, { from_port: fromPort, to_port: toPort, linked_flow_field_code: flowField });
    edge.setData(ed);
    var cfg = _pgBuildEdgeConfig(ed);
    edge.setLabels(cfg.labels || []);
  }
  closeModal();
  showToast(t('已保存'), 'success');
};

window.pgCtxDeleteEdge = async function (edgeId) {
  _pgCloseCtxMenu();
  if (!_pgGraph) return;
  var edge = _pgGraph.getCellById(edgeId);
  if (!edge) return;
  var ed = edge.getData() || {};
  showConfirmModal(t('确认删除此连线？'), async function () {
    var _delEdgeTok = await _pgRequestEditToken();
    if (!_delEdgeTok) { showToast(t('需要二次验证才能删除连线'), 'error'); return; }
    try {
      var result = await window.api.graph.deleteEdge(edgeId, _delEdgeTok);
      if (!result || !result.ok) {
        showToast(t('删除连线失败：') + gwApiErr(result, t('未知错误')), 'error');
        return;
      }
      _pgUndoStack.push({ type: 'deleteEdge', edgeId: edgeId, edgeData: ed });
      if (_pgUndoStack.length > 20) _pgUndoStack.shift();
      _pgGraph.removeCell(edge);
      _pgRefreshSaveBtn();
      showToast(t('连线已删除'), 'success');
    } catch (e) {
      showToast(t('删除连线出错：') + (e && e.message ? e.message : String(e)), 'error');
    }
  }, true);
};

// ── 右键菜单操作 ─────────────────────────────────────────────────────────────
window.pgCtxRename = function (nodeId) {
  _pgCloseCtxMenu();
  if (!_pgGraph) return;
  var node = _pgGraph.getCellById(nodeId);
  if (!node) return;
  var nd = node.getData() || {};
  showPromptModal(t('重命名节点：'), '', function (newName) {
    if (newName === null || newName === undefined) return;
    newName = newName.trim();
    if (!newName) { showToast(t('名称不能为空'), 'error'); return; }

    var prevName = nd.display_name;
    var _ndNext = Object.assign({}, nd, { display_name: newName });
    node.setData(_ndNext);
    // 保持双行标签（上行位号 / 下行节点名），重命名只换下行
    node.setLabel(_pgNodeLabelText(_ndNext));

    if (!_pgPendingChanges[nodeId]) _pgPendingChanges[nodeId] = {};
    _pgPendingChanges[nodeId].displayName = newName;

    _pgUndoStack.push({ type: 'rename', nodeId: nodeId, prevName: prevName });
    if (_pgUndoStack.length > 20) _pgUndoStack.shift();
    _pgRefreshSaveBtn();
  }, nd.display_name || '');
};

window.pgCtxDeleteNode = function (nodeId) {
  _pgCloseCtxMenu();
  if (!_pgGraph) return;
  var node = _pgGraph.getCellById(nodeId);
  if (!node) return;
  var nd = node.getData() || {};
  var _delMsg = t('确认删除节点「') + (nd.display_name || nodeId) + t('」？\n关联的边也将同时删除。');
  showConfirmModal(_delMsg, async function () {
    var _delNodeTok = await _pgRequestEditToken();
    if (!_delNodeTok) { showToast(t('需要二次验证才能删除节点'), 'error'); return; }

    try {
      var result = await window.api.graph.deleteNode(nodeId, _delNodeTok);
      if (!result || !result.ok) {
        showToast(t('删除节点失败：') + gwApiErr(result, t('未知错误')), 'error');
        return;
      }
      // 同时软删除关联边（UI 侧）
      var connEdges = _pgGraph.getEdges().filter(function (e) {
        return e.getSourceCellId() === nodeId || e.getTargetCellId() === nodeId;
      });
      connEdges.forEach(function (e) { _pgGraph.removeCell(e); });
      _pgGraph.removeCell(node);

      _pgUndoStack.push({ type: 'deleteNode', nodeId: nodeId, nodeData: nd });
      if (_pgUndoStack.length > 20) _pgUndoStack.shift();
      delete _pgPendingChanges[nodeId];
      _pgRefreshSaveBtn();
      showToast(t('节点已删除'), 'success');
    } catch (e) {
      showToast(t('删除节点出错：') + (e && e.message ? e.message : String(e)), 'error');
    }
  }, true);
};

// 连线模式：弹出目标节点选择对话框
window.pgCtxConnectMode = async function (fromNodeId) {
  _pgCloseCtxMenu();
  if (!_pgGraph) return;
  var allNodes = _pgGraph.getNodes().filter(function (n) { return n.id !== fromNodeId; });
  if (allNodes.length === 0) { showToast(t('没有其他节点可连接'), 'info'); return; }

  var options = allNodes.map(function (n) {
    var nd = n.getData() || {};
    return '<option value="' + n.id + '">' + escapeHtml(nd.display_name || n.id) + '</option>';
  }).join('');

  // P0-A2：获取源节点端口列表（X6 data 已包含 equipment_class）
  var fromPorts = _pgGetNodePortList(fromNodeId);
  var fromPortHtml = _pgPortSelectHtml('pgConnFromPort', fromPorts, '', t('源节点出口端口（可选）'));

  // P0-A2：目标节点端口区域，动态更新（初始按第一个目标节点）
  var firstTargetId = allNodes.length ? allNodes[0].id : null;
  var toPorts = firstTargetId ? _pgGetNodePortList(firstTargetId) : null;
  var toPortHtml = _pgPortSelectHtml('pgConnToPort', toPorts, '', t('目标节点入口端口（可选）'));

  // P0-D4：流量字段绑定下拉
  var _flowFields = await _pgLoadFlowFields();
  var flowFieldHtml = _pgFlowFieldSelectHtml('pgConnFlowField', '', _flowFields);

  var html =
    '<div style="display:flex;flex-direction:column;gap:12px;padding:4px 0">' +
      '<div><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('目标节点') + '</label>' +
        '<select id="pgConnTarget" class="form-control" style="margin-top:4px" ' + gwAction.on('change', 'pg.updateConnToPortHtml') + '>' + options + '</select></div>' +
      (fromPortHtml ? fromPortHtml : '') +
      '<div id="pgConnToPortWrapper">' + toPortHtml + '</div>' +
      '<div><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('边类型') + '</label>' +
        '<select id="pgConnType" class="form-control" style="margin-top:4px">' +
          '<option value="material">' + t('物料流（实线绿）') + '</option>' +
          '<option value="energy">' + t('能量流（虚线黄）') + '</option>' +
          '<option value="signal">' + t('信号流（点线蓝）') + '</option>' +
        '</select></div>' +
      '<div><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('流量值（可选）') + '</label>' +
        '<input id="pgConnFlow" class="form-control" type="number" placeholder="' + t('设计流量数值') + '" style="margin-top:4px"></div>' +
      '<div><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('流量单位（可选）') + '</label>' +
        '<input id="pgConnUnit" class="form-control" placeholder="' + t('如 kg/h') + '" style="margin-top:4px"></div>' +
      flowFieldHtml +
      '<div style="display:flex;align-items:center;gap:8px">' +
        '<input type="checkbox" id="pgConnFeedback">' +
        '<label for="pgConnFeedback" style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5);cursor:pointer">' + t('标记为反馈回路（红色加粗）') + '</label>' +
      '</div>' +
    '</div>';

  window._pgConnFromNodeId = fromNodeId;
  showModal(t('连接节点'), html,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('pg.doConnect') + '>' + t('连接') + '</button>'
  );
};

// P0-A2：目标节点切换时，动态刷新目标端口下拉
window._pgUpdateConnToPortHtml = function () {
  var sel = document.getElementById('pgConnTarget');
  var wrapper = document.getElementById('pgConnToPortWrapper');
  if (!sel || !wrapper) return;
  var targetId = sel.value;
  var toPorts = targetId ? _pgGetNodePortList(targetId) : null;
  wrapper.innerHTML = _pgPortSelectHtml('pgConnToPort', toPorts, '', t('目标节点入口端口（可选）'));
};

window._pgDoConnect = async function () {
  var fromNodeId = window._pgConnFromNodeId;
  var toNode    = (document.getElementById('pgConnTarget')   || {}).value;
  var edgeType  = (document.getElementById('pgConnType')     || {}).value;
  var flow      = parseFloat((document.getElementById('pgConnFlow') || {}).value);
  var unit      = ((document.getElementById('pgConnUnit')    || {}).value || '').trim();
  var isFb      = (document.getElementById('pgConnFeedback') || {}).checked;
  // P0-A2：端口（仅当下拉存在且有选值时附带）
  var fromPort  = ((document.getElementById('pgConnFromPort') || {}).value || '') || null;
  var toPort    = ((document.getElementById('pgConnToPort')   || {}).value || '') || null;
  // P0-D4：流量字段绑定
  var flowField = ((document.getElementById('pgConnFlowField') || {}).value || '') || null;

  if (!toNode) { showToast(t('请选择目标节点'), 'error'); return; }

  var _addEdgeTok = await _pgRequestEditToken();
  if (!_addEdgeTok) { showToast(t('需要二次验证才能添加连线'), 'error'); return; }

  try {
    var result = await window.api.graph.addEdge({
      fromNode: fromNodeId,
      toNode: toNode,
      edgeType: edgeType,
      flowQuantity: isNaN(flow) ? null : flow,
      flowUnit: unit || null,
      isFeedbackLoop: isFb,
      fromPort: fromPort,
      toPort: toPort,
      linkedFlowFieldCode: flowField,
    }, _addEdgeTok);
    if (!result || !result.ok) {
      showToast(t('连接失败：') + gwApiErr(result, t('未知错误')), 'error');
      return;
    }
    var ed = result.data;
    if (_pgGraph) { _pgGraph.addEdge(_pgBuildEdgeConfig(ed)); }
    closeModal();
    showToast(t('节点已连接'), 'success');
  } catch (e) {
    showToast(t('连接出错：') + ((e && e.message) ? e.message : String(e)), 'error');
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// Phase 5.4：物理验证（质量守恒 + 液压头）
// ═══════════════════════════════════════════════════════════════════════════

/**
 * pgRunPhysicsValidation
 * 调用 graph:validatePhysics IPC（纯预览，不写审计日志），
 * 将质量守恒 + 液压头验证结果在 showModal 中展示。
 */
window.pgRunPhysicsValidation = async function () {
  if (!window.api || !window.api.graph || !window.api.graph.validatePhysics) {
    showToast(t('物理合理性检查 API 不可用'), 'error');
    return;
  }

  var result;
  try {
    result = await window.api.graph.validatePhysics();
  } catch (e) {
    showToast(t('物理合理性检查请求失败：') + String(e), 'error');
    return;
  }
  if (!result || !result.ok) {
    showToast(t('物理合理性检查失败：') + gwApiErr(result, t('未知错误')), 'error');
    return;
  }

  var data = result.data || {};
  var mv   = data.mass_violations  || [];
  var hw   = data.head_warnings    || [];

  // ── 构建结果 HTML ──
  var html = '<div style="font-size:calc(13px * var(--font-scale));line-height:1.7">';

  // 问题#8：验证依据说明——让用户清楚"验什么、依据什么数据"，避免把"无数据可验"误读为"验证通过"
  html += '<div style="padding:8px 12px;background:rgba(59,130,246,0.08);border:1px solid rgba(59,130,246,0.25);border-radius:6px;margin-bottom:14px;font-size:calc(11px * var(--font-scale));color:var(--color-text-regular,#A6B0C3);line-height:1.6">' +
    '<div style="font-weight:600;color:var(--color-text-primary,#DDE3EC);margin-bottom:4px">' + t('验证依据') + '</div>' +
    '① <strong>' + t('质量守恒') + '</strong>' + t('：对每个同时有入边和出边、且边上已填写「流量值」的中间节点，校验 |入流−出流|/入流 ≤ 5%（流量数据在「连接节点」弹窗中录入；未填流量的节点会被跳过）。') + '<br>' +
    '② <strong>' + t('液压头单调性') + '</strong>' + t('：对每条非反馈边，若上游节点标高 z 低于下游节点（逆重力流动）且上游不是「泵」类型则告警（节点 z 标高在节点属性面板录入；全部 z 相同则此项无可验内容）。') +
  '</div>';

  // 质量守恒
  html += '<div style="font-weight:600;color:var(--color-text-primary,#DDE3EC);margin-bottom:8px">' +
    t('质量守恒验证（ΔF/F_in ≤ 5% 为合格）') +
  '</div>';
  if (mv.length === 0) {
    html += '<div style="display:flex;align-items:center;gap:6px;color:var(--success,#10B981);margin-bottom:16px">' + icon('check',{size:13,color:'var(--success,#10B981)'}) + ' ' + t('全部中间节点质量守恒，无违规') + '</div>';
  } else {
    html += '<table style="width:100%;border-collapse:collapse;margin-bottom:16px">' +
      '<thead><tr>' +
        '<th style="text-align:left;padding:4px 8px;color:var(--color-text-muted,#5C6A7F);font-size:calc(11px * var(--font-scale));border-bottom:1px solid rgba(255,255,255,0.08)">' + t('节点') + '</th>' +
        '<th style="text-align:right;padding:4px 8px;color:var(--color-text-muted,#5C6A7F);font-size:calc(11px * var(--font-scale));border-bottom:1px solid rgba(255,255,255,0.08)">' + t('入流') + '</th>' +
        '<th style="text-align:right;padding:4px 8px;color:var(--color-text-muted,#5C6A7F);font-size:calc(11px * var(--font-scale));border-bottom:1px solid rgba(255,255,255,0.08)">' + t('出流') + '</th>' +
        '<th style="text-align:right;padding:4px 8px;color:var(--color-text-muted,#5C6A7F);font-size:calc(11px * var(--font-scale));border-bottom:1px solid rgba(255,255,255,0.08)">' + t('失衡率') + '</th>' +
      '</tr></thead><tbody>';
    mv.forEach(function (v) {
      var ratio = (v.imbalance_ratio * 100).toFixed(1);
      var color = v.imbalance_ratio > 0.2 ? 'var(--color-legacy-e11d48)' : 'var(--color-legacy-f59e0b)';
      html += '<tr>' +
        '<td style="padding:4px 8px;color:var(--color-text-regular,#A6B0C3)">' + escapeHtml(v.display_name) + '</td>' +
        '<td style="text-align:right;padding:4px 8px;font-family:var(--font-family-mono,monospace)">' + v.f_in.toFixed(2) + '</td>' +
        '<td style="text-align:right;padding:4px 8px;font-family:var(--font-family-mono,monospace)">' + v.f_out.toFixed(2) + '</td>' +
        '<td style="text-align:right;padding:4px 8px;font-weight:600;color:' + color + '">' + ratio + '%</td>' +
      '</tr>';
    });
    html += '</tbody></table>';
  }

  // 液压头
  html += '<div style="font-weight:600;color:var(--color-text-primary,#DDE3EC);margin-bottom:8px">' +
    t('液压头单调性验证（非泵节点不应驱动逆重力流动）') +
  '</div>';
  if (hw.length === 0) {
    html += '<div style="display:flex;align-items:center;gap:6px;color:var(--success,#10B981);margin-bottom:8px">' + icon('check',{size:13,color:'var(--success,#10B981)'}) + ' ' + t('所有非反馈边液压头方向正确，无逆流警告') + '</div>';
  } else {
    hw.forEach(function (w) {
      html += '<div style="padding:8px 12px;background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.25);' +
        'border-radius:6px;margin-bottom:6px;font-size:calc(12px * var(--font-scale))">' +
        icon('alert',{color:'var(--warning,#F59E0B)'}) + ' ' + t('逆液压头流动：') + '<strong>' + escapeHtml(w.from_node_name) + '</strong>（z=' + escapeHtml(w.from_z) + '）' +
        ' → <strong>' + escapeHtml(w.to_node_name) + '</strong>（z=' + escapeHtml(w.to_z) + '）<br>' +
        '<span style="color:var(--color-text-muted,#5C6A7F);font-size:calc(11px * var(--font-scale))">' + t('建议：在两节点间添加"泵"节点，或核实 z 坐标设置是否正确') + '</span>' +
      '</div>';
    });
  }

  // 提示：正式分析时会自动运行并写入审计日志
  var hasIssue = mv.length > 0 || hw.length > 0;
  html += '<div style="margin-top:12px;padding:8px 12px;background:rgba(255,255,255,0.04);border-radius:6px;' +
    'font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' +
    (hasIssue
      ? icon('alert',{color:'var(--warning,#F59E0B)'}) + ' ' + t('发现 ') + (mv.length + hw.length) + t(' 项物理问题。执行"调用大模型分析"时系统将自动重新检查并写入审计日志，LLM 会在 Prompt 中收到工艺图谱上下文及检查摘要。')
      : icon('check',{color:'var(--success,#10B981)'}) + ' ' + t('物理合理性检查通过。执行"调用大模型分析"时工艺图谱将被序列化为 YAML 注入 Prompt（{{process_graph}} 占位符）。')) +
  '</div>';

  html += '</div>';

  showModal(t('物理合理性检查结果'), html,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>');
};

// V6.2 W4：按当前工艺读取工业就绪度逐项事实，不将不同物理意义压成总分。
window.pgRunReadiness = async function () {
  if (!_pgCurrentProcessCode) {
    showToast(t('请先选择当前工艺，再检查图谱工业就绪度'), 'warning');
    return;
  }
  if (!window.api || !window.api.graph || !window.api.graph.getReadiness) {
    showToast(t('图谱工业就绪度 API 不可用'), 'error');
    return;
  }
  var result;
  try {
    result = await window.api.graph.getReadiness(_pgCurrentProcessCode);
  } catch (e) {
    showToast(t('读取图谱工业就绪度失败：') + String(e), 'error');
    return;
  }
  if (!result || !result.ok) {
    showToast(t('读取图谱工业就绪度失败：') + gwApiErr(result, t('未知错误')), 'error');
    return;
  }
  var data = result.data || {};
  var checks = Array.isArray(data.checks) ? data.checks : [];
  var colors = {
    READY: 'var(--color-success,#10B981)',
    WARNING: 'var(--color-warning,#F59E0B)',
    BLOCKED: 'var(--color-danger,#EF4444)',
    NOT_APPLICABLE: 'var(--color-text-muted,#64748B)',
  };
  var labels = {
    READY: t('就绪'),
    WARNING: t('警告'),
    BLOCKED: t('阻断'),
    NOT_APPLICABLE: t('不适用'),
  };
  var summary = data.summary || {};
  var html = '<div style="font-size:calc(13px * var(--font-scale));line-height:1.65">' +
    '<div style="padding:9px 12px;background:color-mix(in srgb,var(--color-status-info) 8%,transparent);border:1px solid color-mix(in srgb,var(--color-status-info) 25%,transparent);border-radius:6px;margin-bottom:12px;color:var(--color-text-regular,#A6B0C3)">' +
      '<div style="font-weight:600;color:var(--color-text-primary,#DDE3EC);margin-bottom:4px">' + t('逐项就绪度清单') + '</div>' +
      escapeHtml(t('当前工艺：')) + '<strong>' + escapeHtml(String(data.process_code || _pgCurrentProcessCode)) + '</strong> · ' +
      escapeHtml(t('整体状态：')) + '<strong style="color:' + (colors[data.overall_status] || colors.NOT_APPLICABLE) + '">' + escapeHtml(labels[data.overall_status] || String(data.overall_status || '')) + '</strong><br>' +
      '<span style="font-size:calc(11px * var(--font-scale))">' + escapeHtml(t('统计仅表示各项状态数量，不构成物理总分；每项均需按证据和责任角色修复。')) + '</span>' +
    '</div>';
  html += '<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-bottom:12px">' +
    [['ready', t('就绪')], ['warning', t('警告')], ['blocked', t('阻断')], ['not_applicable', t('不适用')]].map(function (item) {
      return '<div style="padding:6px 8px;border:1px solid var(--color-border-base);border-radius:5px;color:var(--color-text-muted,#5C6A7F);font-size:calc(11px * var(--font-scale))">' + escapeHtml(item[1]) + '<strong style="display:block;font-size:calc(16px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + Number(summary[item[0]] || 0) + '</strong></div>';
    }).join('') + '</div>';
  html += checks.map(function (check) {
    var status = String(check.status || 'NOT_APPLICABLE');
    var evidence = check.evidence && typeof check.evidence === 'object' ? JSON.stringify(check.evidence) : '{}';
    var remediation = check.remediation || {};
    return '<section style="padding:9px 10px;margin-bottom:8px;border-left:3px solid ' + (colors[status] || colors.NOT_APPLICABLE) + ';background:var(--color-bg-surface);border-radius:4px">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><strong style="color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(t(String(check.label || check.key || ''))) + '</strong><span style="color:' + (colors[status] || colors.NOT_APPLICABLE) + ';font-weight:600">' + escapeHtml(labels[status] || status) + '</span></div>' +
      '<div style="margin-top:4px;color:var(--color-text-regular,#A6B0C3)">' + escapeHtml(String(check.impact || '')) + '</div>' +
      '<div style="margin-top:4px;color:var(--color-text-muted,#5C6A7F);font-size:calc(11px * var(--font-scale));word-break:break-word"><strong>' + t('证据') + '：</strong>' + escapeHtml(evidence) + '</div>' +
      (remediation.action ? '<div style="margin-top:4px;color:var(--color-text-muted,#5C6A7F);font-size:calc(11px * var(--font-scale))"><strong>' + t('修复') + '：</strong>' + escapeHtml(String(remediation.action)) + ' · ' + escapeHtml(String(remediation.owner_role || '')) + (remediation.entrypoint ? ' · ' + escapeHtml(String(remediation.entrypoint)) : '') + '</div>' : '') +
    '</section>';
  }).join('');
  html += '</div>';
  showModal(t('图谱工业就绪度体检'), html,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>');
};

// ── #7：图谱管理下拉菜单（折叠 退役/重置/行业包导入导出 等重要操作）──────────────
// 渲染单个菜单项：点击先关菜单再执行动作；danger=true 用警示色（重置）。
// P1-4：call 原为「JS 源码字符串」内联参数，已改为动作键（key），见 pg.mgmt 注册处白名单派发；
// 悬停由 CSS class .pg-mgmt-menu-item:hover 接管（styles.css 已加）。
function _pgMgmtMenuItem(label, key, title, danger) {
  var color = danger ? 'var(--danger,#dc2626)' : 'var(--color-text-primary,#DDE3EC)';
  return '<button class="pg-mgmt-menu-item" ' + gwAction('pg.mgmt', key) + ' title="' + escapeHtml(title || '') + '" ' +
    'style="display:block;width:100%;text-align:left;background:none;border:none;color:' + color + ';font-size:calc(11px * var(--font-scale));padding:6px 10px;border-radius:4px;cursor:pointer;white-space:nowrap">' + escapeHtml(label) + '</button>';
}

window.pgToggleGraphMgmtMenu = function (ev) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  var menu = document.getElementById('pgGraphMgmtMenu');
  if (!menu) return;
  var willShow = (menu.style.display === 'none' || !menu.style.display);
  menu.style.display = willShow ? 'flex' : 'none';
  // 展开后下一次点击文档任意处即收起（延迟挂载避免本次点击立刻触发）
  if (willShow) {
    setTimeout(function () { document.addEventListener('click', _pgCloseGraphMgmtMenu, { once: true }); }, 0);
  }
};

window._pgCloseGraphMgmtMenu = function () {
  var menu = document.getElementById('pgGraphMgmtMenu');
  if (menu) menu.style.display = 'none';
};

// ═══════════════════════════════════════════════════════════════════════════
// Phase 5.5：旧表退役管理
// ═══════════════════════════════════════════════════════════════════════════

/**
 * #10：管理员「重置为内置工艺图谱」。清空当前图谱并恢复为内置针状焦完整拓扑，
 * 不可撤销，故经 Capability Token（op='graph.reset'，密码二次确认 + 破坏性提示）守卫。
 */
window.pgResetToBuiltin = async function () {
  var token = await requestCapabilityToken(
    'graph.reset',
    t('此操作仅重置内置「针状焦」工艺图谱及未分类节点（节点 / 连线 / 测点绑定 / 操作周期），其它已导入工艺包（如 FCC / 乙烯）不受影响，不可撤销。请输入密码确认。')
  );
  if (!token) return;
  try {
    var r = await window.api.graph.resetToBuiltin(token);
    if (r && r.ok) {
      showToast(t('已重置为内置工艺图谱（{n} 个节点 / {e} 条连线）', { n: r.data.nodeCount, e: r.data.edgeCount }), 'success');
      if (typeof pgReload === 'function') pgReload();
    } else {
      showToast(gwApiErr(r, t('重置失败')), 'error');
    }
  } catch (e) {
    showToast(t('重置失败：') + (e.message || ''), 'error');
  }
};

/**
 * pgCheckRetirement
 * 查询退役条件当前状态并弹窗展示。
 * 若满足所有条件且持有 Flagship license，展示"执行退役"按钮。
 */
window.pgCheckRetirement = async function () {
  if (!window.api || !window.api.graph || !window.api.graph.getRetirementStatus) {
    showToast(t('退役管理 API 不可用'), 'error');
    return;
  }

  var result;
  try {
    result = await window.api.graph.getRetirementStatus();
  } catch (e) {
    showToast(t('状态查询失败：') + String(e), 'error');
    return;
  }
  if (!result || !result.ok) {
    showToast(t('状态查询失败：') + gwApiErr(result, t('未知')), 'error');
    return;
  }

  var d = result.data || {};
  var cond = d.conditions || {};
  var isRetired = d.is_retired;

  function condRow(ok, label, detail) {
    var statusIcon = ok ? icon('check',{size:14,color:'var(--success)'}) : icon('alert',{size:14,color:'var(--danger)'});
    var color = ok ? 'var(--success)' : 'var(--danger)';
    return '<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--border)">' +
      '<span style="display:inline-flex;align-items:center">' + statusIcon + '</span>' +
      '<div style="flex:1">' +
        '<div style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(label) + '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:' + color + '">' + escapeHtml(detail) + '</div>' +
      '</div>' +
    '</div>';
  }

  var allMet = cond.nodes_ok && cond.calls_ok;

  var html = '<div style="font-size:calc(13px * var(--font-scale));line-height:1.6">';

  if (isRetired) {
    html += '<div style="padding:10px 14px;background:var(--bg-tertiary);border:1px solid var(--success);border-radius:var(--radius-sm);margin-bottom:16px;color:var(--text-primary)">' +
      icon('check',{color:'var(--success)'}) + ' <strong>' + t('图谱模式已激活') + '</strong> — ' + t('系统已切换至工艺图谱驱动模式，六层 JSON 表停止写入。分析时将优先使用图谱上下文（{{process_graph}} 占位符）。') +
    '</div>';
  }

  html += '<div style="margin-bottom:12px;font-weight:600;color:var(--text-primary)">' + t('退役前提条件检查') + '</div>';
  html += condRow(
    cond.nodes_ok,
    t('① 工艺图谱节点数 ≥ 10'),
    t('当前节点数：') + d.node_count + t('，边数：') + d.edge_count + t('（需 ≥ 10 个节点）')
  );
  html += condRow(
    cond.calls_ok,
    t('② 关联工艺段提取已被触发 ≥ 5 次'),
    t('当前调用次数：') + d.graph_rag_call_count + t('（每次大模型分析时自动触发）')
  );
  html += condRow(
    false,
    t('③ 管理员手动确认（Flagship 许可证）'),
    t('本次弹窗"执行退役"按钮即为此步骤')
  );

  html += '<div style="margin-top:12px;padding:8px 12px;background:var(--bg-tertiary);border-radius:var(--radius-sm);font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
    // 【修复】删除 "is_graph_mode 置 1" 相关内容，永久使用图谱模式
    t('归档操作将：① 将所有分析任务的六层 JSON 上下文序列化并归档到 archive.db；② 旧表结构保留（仍可读取历史数据）。此操作不可逆，执行前请确保工艺图谱节点/边数据已充分录入。') +
  '</div>';

  html += '</div>';

  var footerBtns = '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>';
  if (allMet) {
    footerBtns = '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>' +
      '<button class="btn btn-danger" style="margin-left:8px;display:inline-flex;align-items:center;gap:6px" ' + gwAction('pg.retireOldTables') + '>' + icon('alert',{size:14,color:'white'}) + ' ' + t('执行历史归档') + '</button>';
  }

  showModal(t('图谱退役管理'), html, footerBtns);
};

/**
 * pgRetireOldTables
 * 最终确认 + 调用 retireOldTables IPC 执行退役。
 */
window.pgRetireOldTables = function () {
  showConfirmModal(
    t('警告：此操作将把全部分析任务的六层 JSON 上下文归档到 archive.db，并激活工艺图谱驱动模式。操作不可逆，建议先备份数据库。确认执行？'),
    _pgRetireOldTablesConfirmed,
    true
  );
};

async function _pgRetireOldTablesConfirmed() {
  var _retireTok = await _pgRequestEditToken();
  if (!_retireTok) { showToast(t('需要二次验证才能执行退役操作'), 'error'); return; }

  showToast(t('正在执行归档操作…'), 'info');

  var result;
  try {
    result = await window.api.graph.retireOldTables(_retireTok);
  } catch (e) {
    showToast(t('退役操作失败：') + String(e), 'error');
    return;
  }
  if (!result || !result.ok) {
    var msg = gwApiErr(result, t('未知错误'));
    // 许可证不足时给出清晰提示
    if (result && result.errorCode === 'FEATURE_NOT_LICENSED') {
      showToast(t('需要 Flagship 许可证才能执行图谱退役'), 'error');
    } else {
      showToast(t('退役失败：') + msg, 'error');
    }
    return;
  }

  var d = result.data || {};
  showToast(
    t('图谱退役成功！已归档 ') + d.archived_tasks + ' / ' + d.total_tasks + t(' 个任务快照，系统已切换至图谱模式'),
    'success'
  );
  // 刷新退役按钮状态
  pgCheckRetirement();
};

// ═══════════════════════════════════════════════════════════════════════════
// Phase 10：DXF/P&ID 图纸导入（人工确认环）
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 主入口：用户点击「📐 导入 DXF」按钮后调用。
 * 流程：pickDxfFile → parseDxf → 渲染候选节点/边到画布 → 显示确认提示条
 */
async function _pgEnsureDxfEditAccess() {
  if (!_pgEditMode) {
    showToast(t('DXF 导入仅可在编辑模式中使用'), 'error');
    return null;
  }
  if (typeof currentUserInfo === 'undefined' || !currentUserInfo || currentUserInfo.role !== 'admin') {
    showToast(t('需要管理员权限'), 'error');
    return null;
  }
  if (typeof window.featureVisible === 'function' && !window.featureVisible('dxf.import')) {
    showToast(t('当前许可证未授权 DXF 导入'), 'error');
    return null;
  }
  var token = await _pgRequestEditToken();
  if (!token) {
    showToast(t('DXF 导入需要图谱编辑权限'), 'error');
    return null;
  }
  return token;
}

window.pgImportDxf = async function () {
  // DXF 候选会覆盖当前画布，因此入口必须与图谱编辑会话共享同一组前置门。
  var dxfEditToken = await _pgEnsureDxfEditAccess();
  if (!dxfEditToken) return;
  if (!_pgCurrentProcessCode) {
    showToast(t('请先选择当前工艺，再导入 DXF'), 'error');
    return;
  }

  // 当前编辑变更必须先落库；取消确认则原地保留当前画布，绝不清空。
  if (Object.keys(_pgPendingChanges).length > 0) {
    showConfirmModal(t('检测到未保存的图谱变更。请先保存，保存成功后继续导入 DXF；或取消导入。'), async function () {
      await window.pgSaveChanges();
      if (Object.keys(_pgPendingChanges).length === 0) window.pgImportDxf();
    }, false);
    return;
  }

  // 1. 文件选择
  var pickResult;
  try {
    pickResult = await window.api.blueprint.pickDxfFile({
      process_code: _pgCurrentProcessCode,
    }, dxfEditToken);
  } catch (e) {
    showToast(t('打开文件对话框失败：') + (e && e.message ? e.message : String(e)), 'error');
    return;
  }
  if (!pickResult || !pickResult.ok || pickResult.data.canceled) return;
  var fileHandle = pickResult.data.file_handle;

  // 2. 解析 DXF
  showToast(t('正在解析 DXF 图纸，请稍候…'), 'info');
  var parseResult;
  try {
    parseResult = await window.api.blueprint.parseDxf({
      process_code: _pgCurrentProcessCode,
      file_handle: fileHandle,
    }, dxfEditToken);
  } catch (e) {
    showToast(t('解析出错：') + (e && e.message ? e.message : String(e)), 'error');
    return;
  }
  if (!parseResult || !parseResult.ok) {
    showToast(t('DXF 解析失败：') + gwApiErr(parseResult, t('未知错误')), 'error');
    return;
  }

  var dxfData = parseResult.data;
  var nodes = dxfData.nodes || [];
  var edges = dxfData.edges || [];

  if (nodes.length === 0) {
    showToast(t('未在 DXF 文件中找到 INSERT 图块（P&ID 图纸须包含命名图块）'), 'error');
    return;
  }

  // 3. 将候选节点/边渲染到 AntV X6 画布（预览模式，不写库）
  _pgRenderDxfCandidates(
    nodes,
    edges,
    dxfData.file_handle,
    dxfData.expected_file_sha256,
    dxfData.confirmation_nonce,
    dxfData.confirmation_version,
    _pgCurrentProcessCode
  );
};

/**
 * 将 DXF 候选节点/边渲染到 AntV X6 画布（覆盖当前图谱视图）。
 * 同时在画布顶部添加黄色提示条（含「确认入库」和「取消」按钮）。
 */
function _pgRenderDxfCandidates(nodes, edges, fileHandle, expectedFileSha256, confirmationNonce, confirmationVersion, processCode) {
  if (!_pgGraph) return;

  // 清空当前画布
  _pgGraph.clearCells();

  // 构建 temp_id → node_id 映射（DXF 候选阶段 node_id = temp_id）
  // 保存到模块级变量，供确认时使用
  _pgDxfCandidateNodes = nodes;
  _pgDxfCandidateEdges = edges;
  _pgDxfFileHandle = fileHandle;
  _pgDxfFileSha256 = expectedFileSha256 || '';
  _pgDxfConfirmationNonce = confirmationNonce || '';
  _pgDxfConfirmationVersion = confirmationVersion || 0;
  _pgDxfProcessCode = processCode || '';

  // 添加候选节点（黄色虚线样式，与正式节点区分）
  nodes.forEach(function (n) {
    _pgGraph.addNode({
      id: n.temp_id,
      x: n.x,
      y: n.y,
      width: 80,
      height: 36,
      shape: 'rect',
      label: escapeHtml(n.display_name),
      attrs: {
        body: {
          fill: 'rgba(245,158,11,0.08)',
          stroke: 'var(--color-legacy-f59e0b)',
          strokeWidth: 1.5,
          strokeDasharray: '4,3',
          rx: 4,
        },
        label: {
          fill: 'var(--color-legacy-f59e0b)',
          fontSize: 11,
          fontWeight: 600,
        },
      },
      data: n,
    });
  });

  // 添加候选边（橙色半透明）
  edges.forEach(function (e, idx) {
    var edgeColor = { material: 'var(--color-legacy-10b981)', energy: 'var(--color-legacy-f59e0b)', signal: 'var(--color-legacy-3b82f6)' }[e.edge_type] || 'var(--color-legacy-10b981)';
    _pgGraph.addEdge({
      id: 'dxf-edge-' + idx,
      source: e.from_node_temp_id,
      target: e.to_node_temp_id,
      attrs: {
        line: {
          stroke: edgeColor,
          strokeWidth: 1.5,
          opacity: 0.5,
          strokeDasharray: '6,3',
          targetMarker: { name: 'classic', size: 8 },
        },
      },
      data: e,
    });
  });

  _pgGraph.zoomToFit({ padding: 40 });
  _pgGraph.centerContent();

  // 4. 显示确认提示条（悬浮在画布上方）
  _pgShowDxfConfirmBanner(nodes.length, edges.length);
}

/** DXF 候选数据（模块级，供确认/取消共享） */
var _pgDxfCandidateNodes = [];
var _pgDxfCandidateEdges = [];
var _pgDxfFileHandle = '';
var _pgDxfFileSha256 = '';
var _pgDxfConfirmationNonce = '';
var _pgDxfConfirmationVersion = 0;
var _pgDxfProcessCode = '';

/**
 * 在画布容器内顶部显示黄色确认提示条。
 */
function _pgShowDxfConfirmBanner(nodeCount, edgeCount) {
  // 移除已有提示条
  var existing = document.getElementById('pgDxfBanner');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

  var canvasEl = document.getElementById('pgCanvas');
  if (!canvasEl || !canvasEl.parentNode) return;

  var banner = document.createElement('div');
  banner.id = 'pgDxfBanner';
  banner.style.cssText =
    'position:absolute;top:0;left:0;right:0;z-index:200;' +
    'background:rgba(245,158,11,0.18);border-bottom:2px solid var(--color-legacy-f59e0b);' +
    'display:flex;align-items:center;gap:10px;padding:8px 16px;flex-wrap:wrap';
  banner.innerHTML =
    '<span style="display:inline-flex;align-items:center;gap:6px;font-size:calc(13px * var(--font-scale));color:var(--warning,#F59E0B);font-weight:600">' + icon('check', { size: 14 }) + t('DXF 自动解析完毕') + '</span>' +
    '<span style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' +
      t('已识别 ') + nodeCount + t(' 个图块节点 + ') + edgeCount + t(' 条管道连接。请在画布上微调后点击「确认入库」。') +
    '</span>' +
    '<div style="flex:1"></div>' +
    '<button class="btn btn-outline btn-sm" style="border-color:var(--warning,#F59E0B);color:var(--warning,#F59E0B)" ' + gwAction('pg.dxfCancelImport') + ' title="' + t('放弃此次导入，恢复原始图谱') + '">' + t('✕ 取消') + '</button>' +
    '<button class="btn btn-primary btn-sm" id="pgDxfConfirmBtn" style="background:var(--warning,#F59E0B);border-color:var(--warning,#F59E0B);color:var(--color-legacy-0e1116)" ' + gwAction('pg.dxfConfirmImport') + ' title="' + t('将候选节点/边写入图谱库') + '">' + t('✔ 确认入库 (') + nodeCount + t(' 节点)') + '</button>';

  // 相对定位父容器
  var parent = canvasEl.parentNode;
  parent.style.position = 'relative';
  parent.insertBefore(banner, canvasEl);
}

/**
 * 用户点击「✕ 取消」：恢复原始图谱，移除提示条。
 */
window.pgDxfCancelImport = async function () {
  if (_pgDxfFileHandle && _pgDxfProcessCode) {
    try {
      await window.api.blueprint.cancelDxfImport({
        process_code: _pgDxfProcessCode,
        file_handle: _pgDxfFileHandle,
      });
    } catch (_) { /* 本地恢复不能因句柄已过期而失败 */ }
  }
  _pgDxfCandidateNodes = [];
  _pgDxfCandidateEdges = [];
  _pgDxfFileHandle = '';
  _pgDxfFileSha256 = '';
  _pgDxfConfirmationNonce = '';
  _pgDxfConfirmationVersion = 0;
  _pgDxfProcessCode = '';
  var banner = document.getElementById('pgDxfBanner');
  if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
  // 重新加载真实图谱
  await _pgLoadAndRender();
  showToast(t('已取消 DXF 导入，恢复原始图谱'), 'info');
};

/**
 * 用户点击「✔ 确认入库」：
 * 从画布当前状态读取节点位置（支持用户拖动微调），批量写库。
 */
window.pgDxfConfirmImport = async function () {
  if (!_pgGraph || _pgDxfCandidateNodes.length === 0) {
    showToast(t('没有待确认的 DXF 候选数据'), 'error');
    return;
  }
  // 确认动作必须重新核对编辑模式、角色、许可证和 graph.edit 会话令牌。
  var dxfEditToken = await _pgEnsureDxfEditAccess();
  if (!dxfEditToken) return;
  if (!_pgDxfFileHandle || !_pgDxfConfirmationNonce || !_pgDxfConfirmationVersion
      || !_pgDxfProcessCode || _pgDxfProcessCode !== _pgCurrentProcessCode) {
    showToast(t('DXF 文件句柄或当前工艺已变化，请重新选择文件'), 'error');
    return;
  }

  // 从 X6 画布读取最新节点位置（用户可能已拖动）
  var nodePayload = [];
  _pgDxfCandidateNodes.forEach(function (n) {
    var cell = _pgGraph.getCellById(n.temp_id);
    var pos = cell ? cell.getPosition() : { x: n.x, y: n.y };
    nodePayload.push({
      temp_id:        n.temp_id,
      display_name:    n.display_name,
      node_type:       n.node_type,
      x:               Math.round(pos.x),
      y:               Math.round(pos.y),
      z:               n.z || 0,
      node_code:       null,
      parent_area_code: null,
    });
  });

  var edgePayload = _pgDxfCandidateEdges.map(function (e) {
    return {
      from_temp_id: e.from_node_temp_id,
      to_temp_id:   e.to_node_temp_id,
      edge_type:    e.edge_type,
    };
  });

  var btn = document.getElementById('pgDxfConfirmBtn');
  if (btn) { btn.disabled = true; btn.textContent = t('写入中…'); }

  try {
    var commitResult = await window.api.blueprint.commitDxfImport({
      process_code: _pgDxfProcessCode,
      file_handle: _pgDxfFileHandle,
      confirmation_nonce: _pgDxfConfirmationNonce,
      confirmation_version: _pgDxfConfirmationVersion,
      expected_file_sha256: _pgDxfFileSha256,
      nodes: nodePayload,
      edges: edgePayload,
    }, dxfEditToken);

    if (!commitResult || !commitResult.ok) {
      throw new Error(gwApiErr(commitResult, t('批量插入失败')));
    }

    // 移除提示条，刷新真实图谱
    var banner = document.getElementById('pgDxfBanner');
    if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
    _pgDxfCandidateNodes = [];
    _pgDxfCandidateEdges = [];
    _pgDxfFileHandle = '';
    _pgDxfFileSha256 = '';
    _pgDxfConfirmationNonce = '';
    _pgDxfConfirmationVersion = 0;
    _pgDxfProcessCode = '';

    await _pgLoadAndRender();
    showToast(
      t('DXF 导入成功：') + commitResult.data.inserted_nodes + t(' 个节点、') +
        commitResult.data.inserted_edges + t(' 条连接已写入图谱'),
      'success'
    );
  } catch (e) {
    showToast(t('确认入库失败：') + (e && e.message ? e.message : String(e)), 'error');
    if (btn) { btn.disabled = false; btn.textContent = t('确认入库'); }
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// CogniGraph Builder Phase 2 — 属性栏表单 + 测点绑定
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 生成单个表单字段的 HTML（可编辑/只读两态）。
 */
function _pgInspectorFieldHtml(fieldKey, label, value, editable, readonly, safeNodeId) {
  return '<div class="pg-inspector-field">' +
    '<span class="pg-inspector-field-label">' + escapeHtml(label) + '</span>' +
    '<input class="pg-inspector-input" id="pi_' + escapeHtml(fieldKey) + '_' + safeNodeId + '" ' +
      'value="' + escapeHtml(value) + '"' +
      (editable && !readonly ? '' : ' readonly') + ' ' +
      'placeholder="' + t('' + (editable ? '可填写' : '—') + '') + '">' +
  '</div>';
}

/**
 * 保存基础属性（名称/位号/区域/工段/Z）到 DB + X6 节点数据。
 */
window.pgInspectorSaveBasic = async function(nodeId) {
  var get = function(fieldKey) {
    var el = document.getElementById('pi_' + fieldKey + '_' + nodeId);
    return el ? el.value.trim() : null;
  };
  var displayName  = get('display_name');
  var nodeCode     = get('node_code');
  var areaCode     = get('parent_area_code');
  var stageCode    = get('parent_stage_code');
  var zRaw         = document.getElementById('pi_z_' + nodeId);
  var z            = zRaw ? parseFloat(zRaw.value) || 0 : 0;

  // P0-A1：读取设备类目和类属性
  var equipClassEl = document.getElementById('pi_equipment_class_' + nodeId);
  var equipClass = equipClassEl ? (equipClassEl.value || null) : undefined;
  var classAttrsJson = null;
  if (equipClass) {
    var attrInputs = document.querySelectorAll('#pgClassAttrsForm_' + nodeId + ' .pg-class-attr');
    var attrsObj = {};
    attrInputs.forEach(function(inp) {
      var k = inp.getAttribute('data-attr-key');
      if (k) {
        var v = inp.value.trim();
        if (v !== '') {
          attrsObj[k] = inp.type === 'number' ? parseFloat(v) : v;
        }
      }
    });
    classAttrsJson = JSON.stringify(attrsObj);
  }

  if (!displayName) { showToast(t('名称不能为空'), 'error'); return; }

  var _savePropsTok = await _pgRequestEditToken();
  if (!_savePropsTok) { showToast(t('需要二次验证才能保存属性'), 'error'); return; }

  var changes = {
    displayName:       displayName,
    nodeCode:          nodeCode || null,
    parentAreaCode:    areaCode || null,
    parentStageCode:   stageCode || null,
    z:                 z,
  };
  if (equipClassEl !== null) {
    changes.equipmentClass  = equipClass;
    changes.classAttrsJson  = classAttrsJson;
  }

  try {
    var result = await window.api.graph.updateNode(nodeId, changes, _savePropsTok);
    if (!result || !result.ok) {
      showToast(t('保存失败：') + gwApiErr(result, t('未知错误')), 'error');
      return;
    }
    // 更新 X6 节点 label 和 data
    var cell = _pgGraph && (_pgGraph.getCellById(nodeId) || _pgGraph.getCellById(nodeId));
    if (cell) {
      var nd = cell.getData() || {};
      var _ndMerged = Object.assign({}, nd, {
        display_name:      displayName,
        node_code:         nodeCode || null,
        parent_area_code:  areaCode || null,
        parent_stage_code: stageCode || null,
        z:                 z,
      });
      cell.setData(_ndMerged);
      cell.setLabel(_pgNodeLabelText(_ndMerged));
    }
    showToast(t('节点属性已保存'), 'success');
  } catch (e) {
    showToast(t('保存失败：') + (e.message || ''), 'error');
  }
};

/**
 * 异步加载节点测点列表并渲染到 #pgMetricList_<nodeId>。
 * 超过 20 条时启用虚拟列表（createVirtualList，app.js 已有）。
 */
async function _pgLoadInspectorMetrics(nodeId) {
  var container = document.getElementById('pgMetricList_' + nodeId);
  if (!container) return;

  var metrics = [];
  try {
    if (window.api && window.api.graph && window.api.graph.listNodeMetrics) {
      var res = await window.api.graph.listNodeMetrics(nodeId);
      metrics = (res && res.data) ? res.data : (Array.isArray(res) ? res : []);
    }
  } catch (e) { /* 不影响主流程 */ }

  if (metrics.length === 0) {
    container.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);padding:6px 0">' +
      (_pgEditMode ? t('暂无测点绑定，点击"+ 绑定字段"添加') : t('暂无绑定测点')) + '</div>';
    return;
  }

  var isEditing = _pgEditMode;

  if (metrics.length <= 20) {
    // 直接渲染
    container.innerHTML = metrics.map(function(m) {
      return _pgMetricBadgeHtml(m, nodeId, isEditing);
    }).join('');
  } else {
    // 虚拟列表（超 20 条）
    container.style.height = '220px';
    container.style.overflowY = 'auto';
    container.style.position = 'relative';
    if (typeof createVirtualList === 'function') {
      createVirtualList({
        container: container,
        itemHeight: 46,
        data: metrics,
        renderRow: function(m) { return _pgMetricBadgeHtml(m, nodeId, isEditing); },
      });
    } else {
      container.innerHTML = metrics.map(function(m) {
        return _pgMetricBadgeHtml(m, nodeId, isEditing);
      }).join('');
    }
  }
}

// V6.0 D1：变量角色 → 中文人语标签（图谱节点指标处只读摘要用；元数据仍只读自 field_dictionary，
// 本函数不落库、不提供任何写入口，编辑请去「字段字典」编辑器 —— 全局裁定 5：不建第二处编辑入口）。
var _PG_VAR_ROLE_LABEL = {
  MV: '可操纵 MV', CV: '被控 CV', DV: '扰动 DV', SV: '设定值 SV',
  QV: '质量 QV', MVL: '限位 MVL', EV: '环境 EV', DERIVED: '派生',
};

/** V6.0 D1：节点指标只读语义摘要（角色徽标 + 可操纵/ML/经济准入 + 正常范围），纯展示、无写入口。 */
function _pgVarSemanticSummaryHtml(m) {
  var hasAny = m.variable_role || m.variable_type || m.is_manipulable ||
    (m.normal_range_min != null) || (m.normal_range_max != null) || (m.max_step_change != null);
  if (!hasAny) return '';
  var chips = [];
  if (m.variable_role) {
    chips.push('<span class="gw-tag" style="font-size:calc(9px * var(--font-scale))" title="' + t('变量角色（只读，编辑请去字段字典）') + '">' +
      escapeHtml(t(_PG_VAR_ROLE_LABEL[m.variable_role] || m.variable_role)) + '</span>');
  }
  if (m.is_manipulable) {
    chips.push('<span class="gw-tag" style="font-size:calc(9px * var(--font-scale))" title="' + t('可操纵变量') + '">' + icon('zap', { size: 9 }) + ' ' + t('可操纵') + '</span>');
  }
  if (!m.can_ml_input) {
    chips.push('<span class="gw-tag" style="font-size:calc(9px * var(--font-scale))" title="' + t('不允许作为 ML 模型输入特征') + '">' + t('ML 不可入') + '</span>');
  }
  if (m.can_econ_input) {
    chips.push('<span class="gw-tag" style="font-size:calc(9px * var(--font-scale))" title="' + t('允许作为经济核算输入') + '">' + t('经济准入') + '</span>');
  }
  if (m.normal_range_min != null || m.normal_range_max != null) {
    chips.push('<span style="font-size:calc(9px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)" title="' + t('正常操作范围') + '">' +
      t('正常') + ' ' + (m.normal_range_min != null ? m.normal_range_min : '—') + '~' + (m.normal_range_max != null ? m.normal_range_max : '—') + '</span>');
  }
  if (m.max_step_change != null) {
    chips.push('<span style="font-size:calc(9px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)" title="' + t('单步最大变化量')  + '">' + t('步限') + ' ' + (m.max_step_change) + '</span>');
  }
  if (!chips.length) return '';
  return '<div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:2px">' + chips.join('') + '</div>';
}

/** 生成单条测点徽章 HTML。 */
function _pgMetricBadgeHtml(m, nodeId, isEditing) {
  var sensClass = 'pg-sens-' + (m.sensitivity_level || 'medium');
  var rangeHtml = '';
  if (m.safe_range_min != null || m.safe_range_max != null) {
    rangeHtml = '<span style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-left:2px">' +
      (m.safe_range_min != null ? m.safe_range_min : '—') + '~' +
      (m.safe_range_max != null ? m.safe_range_max : '—') + '</span>';
  }
  // P0-C：标定日期
  var calHtml = m.calibration_date
    ? '<span style="display:inline-flex;align-items:center;gap:3px;font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-left:4px" title="' + t('上次标定日期') + '">' + icon('wrench', { size: 10 }) + escapeHtml(m.calibration_date.slice(0, 10)) + '</span>'
    : '';
  var calBtn = isEditing
    ? '<button ' + gwAction('pg.metricSetCalibration', nodeId, m.field_code, m.calibration_date || '') + ' ' +
        'style="background:none;border:none;cursor:pointer;color:var(--color-text-muted,#5C6A7F);font-size:calc(10px * var(--font-scale));padding:2px 3px;flex-shrink:0" title="' + t('设置标定日期') + '">' + icon('wrench', { size: 11 }) + '</button>'
      : '';
  var measurementGateHtml = '';
  if (m.measurement_gate_allowed === false) {
    var gateReasons = Array.isArray(m.measurement_gate_reasons) ? m.measurement_gate_reasons.join(', ') : t('契约未完成');
    measurementGateHtml = '<span class="gw-tag" style="font-size:calc(9px * var(--font-scale));color:var(--danger,#E11D48)" title="' + escapeHtml(gateReasons) + '">' + t('计量阻断') + '</span>';
  } else if (m.measurement_gate_allowed === true) {
    measurementGateHtml = '<span class="gw-tag" style="font-size:calc(9px * var(--font-scale));color:var(--success,#10B981)" title="' + t('安装、量程、标定、来源和质量消费门已就绪') + '">' + t('计量就绪') + '</span>';
  }
  var measurementSummary = (m.instrument_role || m.measurement_status || m.installation_position)
    ? '<span style="font-size:calc(9px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)" title="' + t('I3 测点语义摘要') + '">' +
      escapeHtml([m.instrument_role || '—', m.measurement_status || 'UNKNOWN', m.sampling_period_s != null ? (m.sampling_period_s + 's') : '—'].join(' · ')) + '</span>'
    : '';
  var measurementEditBtn = isEditing
    ? '<button ' + gwAction('pg.metricEditMeasurement', nodeId, m.field_code) + ' style="background:none;border:none;cursor:pointer;color:var(--color-text-muted,#5C6A7F);font-size:calc(10px * var(--font-scale));padding:2px 3px;flex-shrink:0" title="' + t('维护测点语义与计量状态') + '">' + icon('settings', { size: 11 }) + '</button>'
    : '';
  var measurementEvidenceBtn = '<button ' + gwAction('pg.metricInspectState', nodeId, m.field_code, m.process_code || '') +
    ' style="background:none;border:none;cursor:pointer;color:var(--color-text-muted,#5C6A7F);font-size:calc(10px * var(--font-scale));padding:2px 3px;flex-shrink:0" title="' +
    t('查看计量消费证据与例外') + '">' + icon('search', { size: 11 }) + '</button>';
  return '<div class="pg-metric-badge">' +
    '<div style="flex:1;overflow:hidden">' +
      '<div style="display:flex;align-items:center;gap:4px">' +
        '<span class="pg-metric-name">' + escapeHtml(m.field_name || m.field_code) + '</span>' +
         '<span class="pg-metric-sensitivity ' + sensClass + '">' + escapeHtml(m.sensitivity_level || 'medium') + '</span>' +
         measurementGateHtml +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:6px;margin-top:1px">' +
        '<span class="pg-metric-code">' + escapeHtml(m.field_code) + '</span>' +
        (m.unit ? '<span class="pg-metric-unit">' + escapeHtml(m.unit) + '</span>' : '') +
         rangeHtml + calHtml + measurementSummary +
      '</div>' +
      _pgVarSemanticSummaryHtml(m) +
    '</div>' +
    (isEditing
       ? measurementEvidenceBtn + measurementEditBtn + calBtn +
        '<button ' + gwAction('pg.inspectorUnbindMetric', nodeId, m.field_code) + ' ' +
          'style="background:none;border:none;cursor:pointer;color:var(--color-text-muted,#5C6A7F);' +
          'font-size:calc(13px * var(--font-scale));padding:2px 4px;flex-shrink:0" title="' + t('解绑') + '">×</button>'
      : '') +
  '</div>';
}

/** V6.2 I3：查看服务端计量消费门、当前选中证据和工艺例外队列。 */
window.pgMetricInspectState = async function(nodeId, fieldCode, processCode) {
  var pc = processCode || _pgCurrentProcessCode || '';
  if (!pc) { showToast(t('缺少工艺作用域，无法读取计量证据'), 'error'); return; }
  try {
    var gateResult = await window.api.measurement.evaluateBinding({ field_code: fieldCode, process_code: pc });
    var selectionResult = await window.api.measurement.select({ field_code: fieldCode, process_code: pc });
    var exceptionResult = await window.api.measurement.listExceptions({ process_code: pc });
    var gate = gateResult && gateResult.data ? gateResult.data : {};
    var selection = selectionResult && selectionResult.data ? selectionResult.data : {};
    var exceptions = exceptionResult && exceptionResult.data ? exceptionResult.data : [];
    var gateReasons = Array.isArray(gate.reasons) && gate.reasons.length ? gate.reasons.join('、') : t('无');
    var selectionReasons = Array.isArray(selection.reasons) && selection.reasons.length ? selection.reasons.join('、') : t('无');
    var selectedValue = selection.value == null ? t('无可消费值') : String(selection.value);
    var selectedSource = selection.source_profile_id || t('无');
    var body =
      '<div style="font-size:calc(12px * var(--font-scale));line-height:1.7">' +
        '<div><strong>' + escapeHtml(fieldCode) + '</strong> · ' + escapeHtml(pc) + '</div>' +
        '<div style="margin-top:8px;padding:8px;border-radius:6px;background:' + (gate.allowed ? 'var(--color-success-soft,var(--color-bg-subtle,#E8F7EF))' : 'var(--color-danger-soft,var(--color-bg-subtle,#FDECEF))') + '">' +
          '<div>' + t('绑定门') + '：<strong>' + (gate.allowed ? t('通过') : t('阻断')) + '</strong></div>' +
          '<div style="color:var(--color-text-muted,#5C6A7F)">' + t('原因') + '：' + escapeHtml(gateReasons) + '</div>' +
        '</div>' +
        '<div style="margin-top:8px;padding:8px;border-radius:6px;background:var(--color-bg-subtle,#F3F5F7)">' +
          '<div>' + t('消费结果') + '：<strong>' + escapeHtml(selection.state || t('未知')) + '</strong> · ' + escapeHtml(selection.evidence_grade || t('无证据')) + '</div>' +
          '<div>' + t('值 / 来源') + '：' + escapeHtml(selectedValue) + ' / ' + escapeHtml(selectedSource) + '</div>' +
          '<div style="color:var(--color-text-muted,#5C6A7F)">' + t('原因') + '：' + escapeHtml(selectionReasons) + '</div>' +
        '</div>' +
        '<div style="margin-top:8px;color:var(--color-text-muted,#5C6A7F)">' +
          t('当前工艺例外') + '：' + exceptions.length + ' ' + t('条；低质量、冲突、过期或缺失值不会静默补零。') +
        '</div>' +
      '</div>';
    showModal(t('计量消费证据') + ' · ' + fieldCode, body,
      '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>');
  } catch (e) {
    showToast(t('读取计量证据失败：') + (e.message || ''), 'error');
  }
};

/** P0-C：设置测点绑定的标定日期（#4⑤：日历选择器，清空则删除）。 */
window.pgMetricSetCalibration = function(nodeId, fieldCode, currentDate) {
  var cur = (currentDate || '').slice(0, 10);
  var body =
    '<div class="form-group">' +
      '<label class="form-label">' + t('标定 / 校验日期') + '</label>' +
      '<input type="date" class="form-input" id="pgCalibDate" value="' + escapeHtml(cur) + '">' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:6px">' +
        t('清空日期并确认即可删除标定记录。') +
      '</div>' +
    '</div>';
  showModal(t('设置标定日期'), body,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('pg.metricSaveCalibration', nodeId, fieldCode) + '>' + t('确认') + '</button>');
};

/** #4⑤：保存日历选择器中的标定日期。 */
window.pgMetricSaveCalibration = async function(nodeId, fieldCode) {
  var el = document.getElementById('pgCalibDate');
  var d = el ? (el.value || '').trim() : '';
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.graph.bindMetric({ node_id: nodeId, field_code: fieldCode, calibration_date: d || null }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal();
  showToast(d ? t('标定日期已更新') : t('标定日期已清除'), 'success');
  await _pgLoadInspectorMetrics(nodeId);
};

/** V6.2 I3：管理员维护测点语义与计量状态；事实只写入 field_dictionary 语义修订链。 */
window.pgMetricEditMeasurement = async function(nodeId, fieldCode) {
  try {
    var res = await window.api.measurement.get({ field_code: fieldCode });
    var m = res && res.data ? res.data : null;
    if (!m) { showToast(t('读取测点语义失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    var roles = ['PV', 'SP', 'OP', 'MODE', 'NONE'];
    var statuses = ['ACTIVE', 'MAINTENANCE', 'OUT_OF_SERVICE', 'UNKNOWN'];
    var roleOpts = roles.map(function(role) { return '<option value="' + role + '"' + (m.instrument_role === role ? ' selected' : '') + '>' + role + '</option>'; }).join('');
    var statusOpts = statuses.map(function(status) { return '<option value="' + status + '"' + ((m.measurement_status || 'UNKNOWN') === status ? ' selected' : '') + '>' + status + '</option>'; }).join('');
    var body =
      '<div class="form-group"><label class="form-label">' + t('安装位置 / 端口') + '</label>' +
        '<input class="form-input" id="pgMeasureInstallation" value="' + escapeHtml(m.installation_position || '') + '" placeholder="' + t('例如 R-101/出口') + '"></div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
        '<div class="form-group"><label class="form-label">' + t('仪表角色') + '</label><select class="form-select" id="pgMeasureRole">' + roleOpts + '</select></div>' +
        '<div class="form-group"><label class="form-label">' + t('测点状态') + '</label><select class="form-select" id="pgMeasureStatus">' + statusOpts + '</select></div>' +
      '</div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
        '<div class="form-group"><label class="form-label">' + t('仪表量程下限') + '</label><input type="number" step="any" class="form-input" id="pgMeasureRangeMin" value="' + (m.instrument_range_min == null ? '' : escapeHtml(String(m.instrument_range_min))) + '"></div>' +
        '<div class="form-group"><label class="form-label">' + t('仪表量程上限') + '</label><input type="number" step="any" class="form-input" id="pgMeasureRangeMax" value="' + (m.instrument_range_max == null ? '' : escapeHtml(String(m.instrument_range_max))) + '"></div>' +
      '</div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
        '<div class="form-group"><label class="form-label">' + t('采样周期（秒）') + '</label><input type="number" min="0.001" step="any" class="form-input" id="pgMeasurePeriod" value="' + (m.sampling_period_s == null ? '' : escapeHtml(String(m.sampling_period_s))) + '"></div>' +
        '<div class="form-group"><label class="form-label">' + t('标定有效至') + '</label><input type="datetime-local" class="form-input" id="pgMeasureCalUntil" value="' + escapeHtml((m.calibration_valid_until || '').slice(0, 16)) + '"></div>' +
      '</div>' +
      '<div class="form-group"><label class="form-label">' + t('标定有效起始') + '</label><input type="datetime-local" class="form-input" id="pgMeasureCalFrom" value="' + escapeHtml((m.calibration_valid_from || '').slice(0, 16)) + '"></div>' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:6px">' + t('缺失任一契约项会在绑定与消费时阻断；系统不会自动补零或猜测。') + '</div>';
    showModal(t('维护测点语义与计量状态') + ' · ' + fieldCode, body,
      '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" ' + gwAction('pg.metricSaveMeasurement', fieldCode, nodeId) + '>' + t('保存修订') + '</button>');
  } catch (e) { showToast(t('读取测点语义失败：') + (e.message || ''), 'error'); }
};

window.pgMetricSaveMeasurement = async function(fieldCode, nodeId) {
  var read = function(id) { var el = document.getElementById(id); return el ? (el.value || '').trim() : ''; };
  var numberOrNull = function(value) { if (!value) return null; var n = Number(value); return isFinite(n) ? n : null; };
  var patch = {
    installation_position: read('pgMeasureInstallation') || null,
    instrument_role: read('pgMeasureRole') || 'NONE',
    measurement_status: read('pgMeasureStatus') || 'UNKNOWN',
    instrument_range_min: numberOrNull(read('pgMeasureRangeMin')),
    instrument_range_max: numberOrNull(read('pgMeasureRangeMax')),
    sampling_period_s: numberOrNull(read('pgMeasurePeriod')),
    calibration_valid_from: read('pgMeasureCalFrom') ? new Date(read('pgMeasureCalFrom')).toISOString() : null,
    calibration_valid_until: read('pgMeasureCalUntil') ? new Date(read('pgMeasureCalUntil')).toISOString() : null,
  };
  var token = await _pgRequestEditToken();
  if (!token) { showToast(t('需要二次验证才能维护测点语义'), 'error'); return; }
  try {
    var res = await window.api.measurement.revise({
      field_code: fieldCode,
      patch: patch,
      change_reason: '图谱管理员维护测点计量契约',
    }, token);
    if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    closeModal();
    showToast(t('测点语义修订已保存'), 'success');
    await _pgLoadInspectorMetrics(nodeId);
  } catch (e) { showToast(t('保存失败：') + (e.message || ''), 'error'); }
};

/**
 * 解绑节点上的某个测点，并刷新测点列表。
 */
window.pgInspectorUnbindMetric = async function(nodeId, fieldCode) {
  var _unbindTok = await _pgRequestEditToken();
  if (!_unbindTok) { showToast(t('需要二次验证才能解绑测点'), 'error'); return; }
  try {
    var res = await window.api.graph.unbindMetric(nodeId, fieldCode, _unbindTok);
    if (!res || res.ok === false) {
      showToast(t('解绑失败：') + gwApiErr(res, t('未知')), 'error'); return;
    }
    showToast(t('已解绑 ') + fieldCode, 'success');
    await _pgLoadInspectorMetrics(nodeId);
  } catch (e) { showToast(t('解绑失败：') + (e.message || ''), 'error'); }
};

// ═══════════════════════════════════════════════════════════════════════════
// P0-A3 — 操作周期维度（属性栏"操作周期"卡片 + 健康基准 + 周期 CRUD）
// ═══════════════════════════════════════════════════════════════════════════

// 操作周期类型 → UI 标签（单一事实来源：app.js 全局 cycleTypeLabels/cycleTypeLabel，
// 任务中心/任务编辑器同款共用；与 equipment-health.ts CYCLE_TYPES 对齐）
var _PG_CYCLE_TYPE_LABELS = cycleTypeLabels;
function _pgCycleTypeLabel(ct) { return cycleTypeLabel(ct); }

var _pgCycleListCache = {};   // nodeId -> 周期数组（最近一次加载，供分页重渲染复用）
var _pgCycleNodeCache = {};   // nodeId -> 节点数据快照（health_baseline_at/cumulative_throughput）
var _pgCycleHistoryPage = {}; // nodeId -> 历史周期当前页码（0-based）

/** 取节点当前数据（X6 cell.getData()），找不到返回空对象。 */
function _pgGetNodeData(nodeId) {
  var cell = _pgGraph && _pgGraph.getCellById(nodeId);
  return cell ? (cell.getData() || {}) : {};
}

/** 两个 ISO 时间相差小时数（保留 2 位小数）；toIso 缺省=现在；非法/负值返回 null。 */
function _pgHoursDiff(fromIso, toIso) {
  if (!fromIso) return null;
  var from = new Date(fromIso).getTime();
  var to = toIso ? new Date(toIso).getTime() : Date.now();
  if (!isFinite(from) || !isFinite(to) || to < from) return null;
  return Math.round((to - from) / 36000) / 100;
}

/** 两个 ISO 时间相差天数（保留 2 位小数）。 */
function _pgDaysDiff(fromIso, toIso) {
  var h = _pgHoursDiff(fromIso, toIso);
  return h == null ? null : Math.round(h / 24 * 100) / 100;
}

/** 当前本地时间，格式化为 <input type="datetime-local"> 可用值。 */
function _pgNowForDatetimeLocal() {
  var d = new Date();
  var pad = function(n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

/**
 * 异步加载节点操作周期列表并渲染到 #pgCycleCard_<nodeId>。
 */
async function _pgLoadInspectorCycles(nodeId, nd) {
  var container = document.getElementById('pgCycleCard_' + nodeId);
  if (!container) return;

  var cycles = [];
  try {
    var res = await window.api.cycle.list(nodeId);
    cycles = (res && res.data) ? res.data : (Array.isArray(res) ? res : []);
  } catch (e) { /* 不影响主流程 */ }

  _pgCycleListCache[nodeId] = cycles;
  _pgCycleNodeCache[nodeId] = nd || {};
  _pgRenderCycleCard(nodeId, cycles, nd || {}, _pgCycleHistoryPage[nodeId] || 0);
}

// P1-4：原分页箭头内联为两条语句（置页码 + 重渲），合成一个 action 前抽成小函数，
// 严格保持原顺序：先写 _pgCycleHistoryPage[nodeId]，再用缓存重渲卡片。
function _pgGotoCycleHistoryPage(nodeId, page) {
  _pgCycleHistoryPage[nodeId] = page;
  _pgRenderCycleCard(nodeId, _pgCycleListCache[nodeId], _pgCycleNodeCache[nodeId], page);
}

/** 渲染t("操作周期")卡片：当前周期 + 设备健康基准 + 历史列表（分页 10）。 */
function _pgRenderCycleCard(nodeId, cycles, nd, historyPage) {
  var container = document.getElementById('pgCycleCard_' + nodeId);
  if (!container) return;
  var isEditing = _pgEditMode;
  var safeId = escapeHtml(nodeId);

  var currentList = [], history = [];
  (cycles || []).forEach(function(c) {
    if (c.ended_at == null) { currentList.push(c); } else { history.push(c); }
  });

  var html = '';

  // ── 当前周期（同节点不同类型理论上可同时有多个进行中周期，逐一展示不丢数据）──
  if (currentList.length > 0) {
    html += currentList.map(function(current) {
      var phaseHours = _pgHoursDiff(current.started_at, null);
      return '<div style="padding:8px;border-radius:6px;background:rgba(16,185,129,0.08);' +
        'border:1px solid rgba(16,185,129,0.25);margin-bottom:8px">' +
        '<div style="display:flex;align-items:center;justify-content:space-between">' +
          '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--color-legacy-10b981)">' +
            escapeHtml(_pgCycleTypeLabel(current.cycle_type)) + ' #' + (current.cycle_no != null ? current.cycle_no : '—') +
          '</span>' +
          (isEditing
            ? '<button class="btn btn-outline btn-xs" ' + gwAction('pg.endCycle', nodeId, current.cycle_id) + ' ' +
                'style="font-size:calc(10px * var(--font-scale))">' + t('结束周期') + '</button>'
            : '') +
        '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-regular,#94A1B5);margin-top:4px">' +
          t('开始于 {time}', { time: formatDate(current.started_at) }) +
        '</div>' +
        '<div class="mono" style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--success,#10B981);margin-top:2px">' +
          (phaseHours != null ? t('已运行 {h} 小时', { h: phaseHours }) : '—') +
        '</div>' +
      '</div>';
    }).join('');
  } else {
    html += '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);padding:2px 0 8px">' +
      t('当前无进行中周期') + '</div>';
  }

  // ── 设备健康基准 ─────────────────────────────────────────────────────────
  var runDays = _pgDaysDiff(nd.health_baseline_at, null);
  html += '<div style="padding:8px;border-radius:6px;background:rgba(0,0,0,0.12);margin-bottom:8px">' +
    '<div style="display:flex;align-items:center;justify-content:space-between">' +
      '<span style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--color-text-regular,#94A1B5)">' +
        t('设备健康基准') + '</span>' +
      (isEditing
        ? '<button class="btn btn-outline btn-xs" ' + gwAction('pg.openResetBaselineModal', nodeId) + ' ' +
            'style="font-size:calc(10px * var(--font-scale))">' + t('重置基准') + '</button>'
        : '') +
    '</div>' +
    (nd.health_baseline_at
      ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:4px">' +
          t('基准时刻：{time}', { time: formatDate(nd.health_baseline_at) }) +
        '</div>' +
        '<div class="mono" style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--success,#10B981);margin-top:2px">' +
          (runDays != null ? t('已运行 {d} 天', { d: runDays }) : '—') +
        '</div>'
      : '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:4px">' +
          t('尚未设置基准') + '</div>') +
    (nd.cumulative_throughput != null
      ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:2px">' +
          t('累计处理量：{v} 吨', { v: nd.cumulative_throughput }) +
        '</div>'
      : '') +
  '</div>';

  // ── 历史周期列表（分页 10）───────────────────────────────────────────────
  if (history.length === 0) {
    html += '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);padding:2px 0">' +
      t('暂无历史周期') + '</div>';
  } else {
    var pageSize = 10;
    var totalPages = Math.ceil(history.length / pageSize);
    var page = Math.min(Math.max(historyPage, 0), totalPages - 1);
    var pageItems = history.slice(page * pageSize, page * pageSize + pageSize);

    html += '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-bottom:4px">' +
      t('历史周期（共 {n} 条）', { n: history.length }) +
    '</div>';

    html += pageItems.map(function(c) {
      var dur = _pgHoursDiff(c.started_at, c.ended_at);
      return '<div class="pg-metric-badge" style="cursor:default">' +
        '<div style="flex:1;overflow:hidden">' +
          '<div style="display:flex;align-items:center;gap:4px">' +
            '<span class="pg-metric-name">' + escapeHtml(_pgCycleTypeLabel(c.cycle_type)) + ' #' + (c.cycle_no != null ? c.cycle_no : '—') + '</span>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:6px;margin-top:1px">' +
            '<span class="pg-metric-code">' + escapeHtml(formatDate(c.started_at)) + ' → ' + escapeHtml(formatDate(c.ended_at)) + '</span>' +
            (dur != null ? '<span class="pg-metric-unit">' + dur + ' h</span>' : '') +
          '</div>' +
        '</div>' +
        (isEditing
          ? '<button ' + gwAction('pg.deleteCycle', nodeId, c.cycle_id) + ' ' +
              'style="background:none;border:none;cursor:pointer;color:var(--color-text-muted,#5C6A7F);' +
              'font-size:calc(13px * var(--font-scale));padding:2px 4px;flex-shrink:0" title="' + t('删除该周期记录') + '">×</button>'
          : '') +
      '</div>';
    }).join('');

    if (totalPages > 1) {
      html += '<div style="display:flex;align-items:center;justify-content:center;gap:8px;margin-top:6px">' +
        '<button class="btn btn-outline btn-xs" ' + (page <= 0 ? 'disabled' : '') +
          ' ' + gwAction('pg.cycleHistoryPage', nodeId, page - 1) +
          ' style="font-size:calc(10px * var(--font-scale))">‹</button>' +
        '<span style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + (page + 1) + ' / ' + totalPages + '</span>' +
        '<button class="btn btn-outline btn-xs" ' + (page >= totalPages - 1 ? 'disabled' : '') +
          ' ' + gwAction('pg.cycleHistoryPage', nodeId, page + 1) +
          ' style="font-size:calc(10px * var(--font-scale))">›</button>' +
      '</div>';
    }
  }

  container.innerHTML = html;
}

/** 打开「开始新周期」弹窗。 */
window.pgOpenStartCycleModal = async function(nodeId) {
  var safeId = escapeHtml(nodeId);
  // G0：周期类型由行业包提供（cycle_type_defs 枚举表）。优先读 DB，失败/为空回退到内置 cycleTypeLabels。
  var optionsHtml = '';
  try {
    var tr = await window.api.cycle.listTypes();
    if (tr && tr.ok && Array.isArray(tr.data) && tr.data.length) {
      optionsHtml = tr.data.map(function(ctRow) {
        var label = (typeof window.t === 'function' ? window.t(ctRow.label) : null) || ctRow.label || ctRow.code;
        return '<option value="' + escapeHtml(ctRow.code) + '">' + escapeHtml(label) + '</option>';
      }).join('');
    }
  } catch (e) { /* 回退到内置枚举 */ }
  if (!optionsHtml) {
    optionsHtml = Object.keys(_PG_CYCLE_TYPE_LABELS).map(function(ct) {
      return '<option value="' + ct + '">' + escapeHtml(_pgCycleTypeLabel(ct)) + '</option>';
    }).join('');
  }
  var html =
    '<div style="margin-bottom:10px">' +
      '<label style="display:block;font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-bottom:2px">' + t('周期类型') + '</label>' +
      '<select class="form-input" id="pgNewCycleType">' + optionsHtml + '</select>' +
    '</div>' +
    '<div style="margin-bottom:10px">' +
      '<label style="display:block;font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-bottom:2px">' + t('开始时刻') + '</label>' +
      '<input class="form-input" type="datetime-local" id="pgNewCycleStart" value="' + _pgNowForDatetimeLocal() + '">' +
    '</div>' +
    '<div>' +
      '<label style="display:block;font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-bottom:2px">' + t('备注（可选）') + '</label>' +
      '<textarea class="form-input" id="pgNewCycleNotes" rows="2"></textarea>' +
    '</div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('pg.doStartCycle', nodeId) + '>' + t('开始周期') + '</button>';
  showModal(t('开始新周期'), html, footer);
};

/** 提交「开始新周期」。 */
window.pgDoStartCycle = async function(nodeId) {
  var typeEl  = document.getElementById('pgNewCycleType');
  var startEl = document.getElementById('pgNewCycleStart');
  var notesEl = document.getElementById('pgNewCycleNotes');
  var cycleType = typeEl ? typeEl.value : '';
  var startedAt = (startEl && startEl.value) ? new Date(startEl.value).toISOString() : undefined;
  var notes = notesEl ? notesEl.value.trim() : '';

  var tok = await _pgRequestEditToken();
  if (!tok) { showToast(t('需要二次验证才能开始新周期'), 'error'); return; }

  try {
    var res = await window.api.cycle.start({
      node_id: nodeId, cycle_type: cycleType, started_at: startedAt, notes: notes || null,
    }, tok);
    if (!res || res.ok === false) {
      showToast(t('开始周期失败：') + gwApiErr(res, t('未知')), 'error');
      return;
    }
    closeModal();
    showToast(t('已开始新周期'), 'success');
    await _pgLoadInspectorCycles(nodeId, _pgGetNodeData(nodeId));
  } catch (e) {
    showToast(t('开始周期失败：') + (e.message || ''), 'error');
  }
};

/** 结束当前进行中周期。 */
window.pgEndCycle = function(nodeId, cycleId) {
  showConfirmModal(t('确认结束当前周期？结束时刻将记为现在。'), async function() {
    var tok = await _pgRequestEditToken();
    if (!tok) { showToast(t('需要二次验证才能结束周期'), 'error'); return; }
    try {
      var res = await window.api.cycle.end(cycleId, undefined, tok);
      if (!res || res.ok === false) {
        showToast(t('结束周期失败：') + gwApiErr(res, t('未知')), 'error');
        return;
      }
      showToast(t('周期已结束'), 'success');
      await _pgLoadInspectorCycles(nodeId, _pgGetNodeData(nodeId));
    } catch (e) {
      showToast(t('结束周期失败：') + (e.message || ''), 'error');
    }
  });
};

/** 删除一条历史周期记录（被任务引用时阻断）。 */
window.pgDeleteCycle = function(nodeId, cycleId) {
  showConfirmModal(t('确认删除该历史周期记录？此操作不可恢复。'), async function() {
    var tok = await _pgRequestEditToken();
    if (!tok) { showToast(t('需要二次验证才能删除周期'), 'error'); return; }
    try {
      var res = await window.api.cycle.delete(cycleId, tok);
      if (!res || res.ok === false) {
        showToast(t('删除失败：') + gwApiErr(res, t('未知')), 'error');
        return;
      }
      showToast(t('已删除'), 'success');
      await _pgLoadInspectorCycles(nodeId, _pgGetNodeData(nodeId));
    } catch (e) {
      showToast(t('删除失败：') + (e.message || ''), 'error');
    }
  }, true);
};

/** 打开「重置健康基准」弹窗（烧焦/检修完成后）。 */
window.pgOpenResetBaselineModal = function(nodeId) {
  var safeId = escapeHtml(nodeId);
  var nd = _pgGetNodeData(nodeId);
  var html =
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5);margin-bottom:10px">' +
      t('烧焦/检修完成后重置设备健康基准，运行天数将从此时刻重新计算。') +
    '</div>' +
    '<div style="margin-bottom:10px">' +
      '<label style="display:block;font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-bottom:2px">' + t('基准时刻') + '</label>' +
      '<input class="form-input" type="datetime-local" id="pgBaselineAt" value="' + _pgNowForDatetimeLocal() + '">' +
    '</div>' +
    '<div>' +
      '<label style="display:block;font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-bottom:2px">' + t('累计处理量（吨，可选）') + '</label>' +
      '<input class="form-input" type="number" step="0.01" id="pgBaselineThroughput" value="' +
        (nd.cumulative_throughput != null ? escapeHtml(String(nd.cumulative_throughput)) : '') + '">' +
    '</div>';
  var footer = '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('pg.doResetBaseline', nodeId) + '>' + t('确认重置') + '</button>';
  showModal(t('重置健康基准'), html, footer);
};

/** 提交「重置健康基准」。 */
window.pgDoResetBaseline = async function(nodeId) {
  var atEl = document.getElementById('pgBaselineAt');
  var tpEl = document.getElementById('pgBaselineThroughput');
  var baselineAt = (atEl && atEl.value) ? new Date(atEl.value).toISOString() : new Date().toISOString();
  var throughput;
  if (tpEl && tpEl.value !== '') {
    var parsed = parseFloat(tpEl.value);
    if (isFinite(parsed)) throughput = parsed;
  }

  var tok = await _pgRequestEditToken();
  if (!tok) { showToast(t('需要二次验证才能重置健康基准'), 'error'); return; }

  try {
    var res = await window.api.cycle.resetHealthBaseline({
      node_id: nodeId, health_baseline_at: baselineAt, cumulative_throughput: throughput,
    }, tok);
    if (!res || res.ok === false) {
      showToast(t('重置失败：') + gwApiErr(res, t('未知')), 'error');
      return;
    }
    closeModal();
    showToast(t('健康基准已重置'), 'success');
    var cell = _pgGraph && _pgGraph.getCellById(nodeId);
    if (cell) {
      var cellData = cell.getData() || {};
      cell.setData(Object.assign({}, cellData, {
        health_baseline_at: baselineAt,
        cumulative_throughput: (throughput !== undefined ? throughput : cellData.cumulative_throughput),
      }));
      await _pgLoadInspectorCycles(nodeId, cell.getData());
    }
  } catch (e) {
    showToast(t('重置失败：') + (e.message || ''), 'error');
  }
};

/**
 * 打开字段选择器 Modal——从 field_dictionary 选字段绑定到节点。
 * 支持搜索过滤；已绑定的字段标记为"已绑定"。
 */
// 节点类型 → 字段分类映射（与 pgInspectorQuickCreateField 保持一致，物料口节点锁定分类，设备节点默认 process）
var _PG_NODE_CAT_MAP = { source: 'raw_material', sink: 'product', sample: 'intermediate' };
var _PG_CAT_LABEL = { raw_material: '原料质量', intermediate: '中间产出', product: '产品质量', process: '工艺参数' };
function _pgNodeTypeToCategory(nodeType) { return _PG_NODE_CAT_MAP[nodeType] || 'process'; }
function _pgCategoryLabel(cat) { return t(_PG_CAT_LABEL[cat]) || cat || ''; }

window.pgInspectorOpenMetricPicker = async function(nodeId) {
  // 1. 拉取字典全量 + 当前已绑定
  var allFields = [], bound = [], allBound = [];
  try {
    var r1 = await window.api.dict.listFields();
    allFields = (r1 && r1.data) ? r1.data : (Array.isArray(r1) ? r1 : []);
    var r2 = await window.api.graph.listNodeMetrics(nodeId);
    bound = (r2 && r2.data) ? r2.data : (Array.isArray(r2) ? r2 : []);
    // 全局已绑定（field_code 全局唯一 §3）：用于筛除/标记被其他节点占用的字段
    var r3 = await window.api.graph.listAllBoundMetrics();
    allBound = (r3 && r3.data) ? r3.data : (Array.isArray(r3) ? r3 : []);
  } catch (e) { /* ignore */ }

  var boundCodes = new Set(bound.map(function(m) { return m.field_code; }));
  // 被「其他节点」占用的 field_code（排除当前节点自身已绑定的，那些标记为"✓已绑定"）
  var otherBoundCodes = new Set();
  allBound.forEach(function(b) {
    if (b && b.field_code && b.node_id !== nodeId) otherBoundCodes.add(b.field_code);
  });

  // 取当前节点 nodeType → 推断期望分类（用于默认过滤 + 快速创建时自动锁定分类）
  var _pickerCell = _pgGraph ? _pgGraph.getCellById(nodeId) : null;
  var _nodeType = _pickerCell ? ((_pickerCell.getData() || {}).node_type || '') : '';
  var _expectedCat = _pgNodeTypeToCategory(_nodeType);
  var _catLabelText = _pgCategoryLabel(_expectedCat);

  // 2. 渲染 Modal
  var modalId = 'pgMetricPickerModal_' + nodeId;
  var pickerHtml =
    '<div style="margin-bottom:10px">' +
      '<input class="form-input" id="pgFieldSearch" placeholder="' + t('搜索字段名或编码…') + '" ' +
        gwAction.on('input', 'pg.filterFieldPicker', nodeId) + ' style="width:100%">' +
    '</div>' +
    // 分类过滤开关：默认仅显示与当前节点匹配的分类
    '<div style="margin-bottom:10px;display:flex;align-items:center;gap:6px">' +
      '<label style="display:flex;align-items:center;gap:6px;font-size:calc(12px * var(--font-scale));color:var(--text-muted);cursor:pointer">' +
        '<input type="checkbox" id="pgFieldCatFilterToggle" checked ' +
          gwAction.on('change', 'pg.filterFieldPicker', nodeId) + '>' +
        t('仅显示「') + escapeHtml(_catLabelText) + t('」分类字段') +
      '</label>' +
    '</div>' +
    // 新建字段快捷入口（传入 nodeType 供分类自动推断）
    '<div style="margin-bottom:10px">' +
      '<button class="btn btn-outline btn-sm" ' +
        gwAction('pg.inspectorQuickCreateField', nodeId, window._pgPickerNodeType || '') + ' ' +
        'style="width:100%">' + t('✚ 没有合适的字段？快速新建并绑定') + '</button>' +
    '</div>' +
    '<div id="pgFieldPickerList" style="max-height:320px;overflow-y:auto">' +
      _pgFieldPickerListHtml(allFields.filter(function(f) { return (f.field_category || 'process') === _expectedCat; }), boundCodes, nodeId, _catLabelText, otherBoundCodes) +
    '</div>';

  // 存全量字段供过滤用；nodeType/expectedCat 供快速创建&分类过滤时使用
  window._pgPickerAllFields  = allFields;
  window._pgPickerBoundCodes = boundCodes;
  window._pgPickerOtherBoundCodes = otherBoundCodes;
  window._pgPickerNodeType = _nodeType;
  window._pgPickerExpectedCategory = _expectedCat;
  window._pgPickerExpectedCategoryLabel = _catLabelText;

  showModal(t('绑定测点字段 — ') + escapeHtml(nodeId.slice(0, 8)) + '…', pickerHtml,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>',
    false
  );
};

/** 渲染字段选择器列表 HTML。catLabel 非空时表示当前处于t("按分类过滤")状态，用于定制空状态提示文案。 */
function _pgFieldPickerListHtml(fields, boundCodes, nodeId, catLabel, otherBoundCodes) {
  if (fields.length === 0) {
    var emptyMsg = catLabel
      ? t('字段字典中暂无「') + escapeHtml(catLabel) + t('」分类的字段，可勾选上方开关查看全部分类，或点击下方「✚ 快速新建并绑定」按钮创建')
      : t('字段字典暂无数据，请点击上方「✚ 快速新建并绑定」按钮创建第一个字段');
    return '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-muted);padding:16px;text-align:center">' +
      emptyMsg + '</div>';
  }
  return fields.map(function(f) {
    var isBound = boundCodes && boundCodes.has(f.field_code);
    // 被其他节点占用：不可点击（绑定必失败，§3 全局唯一），灰显并提示
    var isOtherBound = !isBound && otherBoundCodes && otherBoundCodes.has(f.field_code);
    var clickable = !isBound && !isOtherBound;
    var sensClass = 'pg-sens-' + (f.sensitivity_level || 'medium');
    var categoryTag = f.field_category
      ? '<span style="font-size:calc(10px * var(--font-scale));background:rgba(255,255,255,0.06);padding:1px 4px;border-radius:2px;color:var(--text-muted)">' + escapeHtml(f.field_category) + '</span>'
      : '';
    var rightLabel;
    if (isBound) {
      // 已绑定行可点击切换解绑（与属性栏 × 按钮等效）
      rightLabel = '<span style="font-size:calc(10px * var(--font-scale));color:var(--success,#10B981);flex-shrink:0">' + t('✓ 已绑定（点击解绑）') + '</span>';
    } else if (isOtherBound) {
      rightLabel = '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);flex-shrink:0" title="' + t('该字段已被其他节点绑定，field_code 全局唯一，需先在原节点解绑') + '">' + t('已被其他节点占用') + '</span>';
    } else {
      rightLabel = '<span style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);flex-shrink:0">' + t('点击绑定 →') + '</span>';
    }
    return '<div class="pg-field-picker-item' + (isBound ? ' selected' : '') + '"' +
      (isOtherBound ? ' style="opacity:0.5;cursor:not-allowed"' : '') +
      (isBound ? ' ' + gwAction('pg.pickerUnbindField', nodeId, f.field_code)
               : (clickable ? ' ' + gwAction('pg.inspectorBindField', nodeId, f.field_code) : '')) + '>' +
      '<div style="flex:1;overflow:hidden">' +
        '<div style="display:flex;align-items:center;gap:6px">' +
          '<span style="font-size:calc(12px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(f.field_name) + '</span>' +
          '<span class="pg-metric-sensitivity ' + sensClass + '">' + escapeHtml(f.sensitivity_level || '') + '</span>' +
          categoryTag +
        '</div>' +
        '<div style="font-size:calc(10px * var(--font-scale));font-family:var(--font-family-mono,monospace);color:var(--text-muted);margin-top:1px">' +
          escapeHtml(f.field_code) +
          (f.unit ? ' · ' + escapeHtml(f.unit) : '') +
          (f.safe_range_min != null || f.safe_range_max != null
            ? ' · ' + (f.safe_range_min ?? '—') + '~' + (f.safe_range_max ?? '—')
            : '') +
        '</div>' +
      '</div>' +
      rightLabel +
    '</div>';
  }).join('');
}

/** 字段搜索过滤（同时叠加分类过滤开关）。 */
window._pgFilterFieldPicker = function(nodeId) {
  var q = (document.getElementById('pgFieldSearch') || {}).value;
  if (!q) q = '';
  q = q.toLowerCase();
  var catToggle = document.getElementById('pgFieldCatFilterToggle');
  var catFilterOn = !catToggle || catToggle.checked; // 找不到开关时默认按分类过滤（更安全的默认行为）
  var expectedCat = window._pgPickerExpectedCategory;
  var filtered = (window._pgPickerAllFields || []).filter(function(f) {
    if (catFilterOn && expectedCat && (f.field_category || 'process') !== expectedCat) return false;
    return !q ||
      (f.field_code  && f.field_code.toLowerCase().includes(q)) ||
      (f.field_name  && f.field_name.toLowerCase().includes(q)) ||
      (f.field_category && f.field_category.toLowerCase().includes(q));
  });
  var listEl = document.getElementById('pgFieldPickerList');
  var catLabelForEmpty = catFilterOn ? window._pgPickerExpectedCategoryLabel : '';
  if (listEl) listEl.innerHTML = _pgFieldPickerListHtml(filtered, window._pgPickerBoundCodes, nodeId, catLabelForEmpty, window._pgPickerOtherBoundCodes);
};

/** 在选择器里点击绑定某个字段。 */
window.pgInspectorBindField = async function(nodeId, fieldCode) {
  var _bindTok = await _pgRequestEditToken();
  if (!_bindTok) { showToast(t('需要二次验证才能绑定测点'), 'error'); return; }
  try {
    var res = await window.api.measurement.bind({ node_id: nodeId, field_code: fieldCode }, _bindTok);
    if (!res || res.ok === false) {
      showToast(t('绑定失败：') + gwApiErr(res, t('未知错误')), 'error'); return;
    }
    // 更新 boundCodes
    if (window._pgPickerBoundCodes) window._pgPickerBoundCodes.add(fieldCode);
    // 刷新选择器列表（保留搜索词）
    window._pgFilterFieldPicker(nodeId);
    // 刷新属性栏测点列表
    await _pgLoadInspectorMetrics(nodeId);
    showToast(t('已绑定 ') + fieldCode, 'success');
    // 若有"已绑定其他节点"警告，给出提示
    if (res.data && res.data.alreadyBoundNodes && res.data.alreadyBoundNodes.length > 0) {
      showToast(t('该字段已绑定在 ') + res.data.alreadyBoundNodes.length + t(' 个其他节点（§3 全局唯一性提示）'), 'info', 4000);
    }
  } catch (e) { showToast(t('绑定失败：') + (e.message || ''), 'error'); }
};

/** 在选择器里点击已绑定字段 → 解绑（与属性栏 × 等效，但额外刷新选择器列表）。 */
window.pgPickerUnbindField = async function(nodeId, fieldCode) {
  var _unbindTok = await _pgRequestEditToken();
  if (!_unbindTok) { showToast(t('需要二次验证才能解绑测点'), 'error'); return; }
  try {
    var res = await window.api.graph.unbindMetric(nodeId, fieldCode, _unbindTok);
    if (!res || res.ok === false) {
      showToast(t('解绑失败：') + gwApiErr(res, t('未知')), 'error'); return;
    }
    // 更新 boundCodes
    if (window._pgPickerBoundCodes) window._pgPickerBoundCodes.delete(fieldCode);
    // 刷新选择器列表（保留搜索词）
    window._pgFilterFieldPicker(nodeId);
    // 刷新属性栏测点列表
    await _pgLoadInspectorMetrics(nodeId);
    showToast(t('已解绑 ') + fieldCode, 'success');
  } catch (e) { showToast(t('解绑失败：') + (e.message || ''), 'error'); }
};

/**
 * 快速创建字段并绑定——弹一个小表单，填写后写入字典再绑定。
 * nodeType 用于自动推断并锁定"分类"下拉（物料口节点已隐含分类语义）。
 */
window.pgInspectorQuickCreateField = async function(nodeId, nodeType) {
  // 一致性：复用统一字段编辑器（与字典「新增字段」完全同一套表单），按节点类型锁定分类，
  //         保存后自动绑定到本节点。不再维护独立的精简表单（曾与统一编辑器字段不一致）。
  var _catMap = { source: 'raw_material', sink: 'product', sample: 'intermediate' }; // 设备节点不锁，默认 process 可选
  // 确保字段列表缓存就位（自动编号去重 / 单调目标依赖），即使尚未打开字典页签
  try { await _pgDictLoadFields(); } catch (_e) {}
  pgDictOpenFieldEditor(null, { bindNodeId: nodeId, lockCategory: _catMap[nodeType] || null });
};

// 注：原 pgInspectorQuickCreateSubmit（独立精简表单的提交器）已随 pgInspectorQuickCreateField
//     改为复用统一字段编辑器而退役——创建+绑定逻辑现统一在 pgDictSaveFieldEditor（bindCtx 分支）。

// ═══════════════════════════════════════════════════════════════════════════
// Q1b：区域/工段结构化管理
// ═══════════════════════════════════════════════════════════════════════════

// 编辑会话级 token 缓存：用户要求"在工艺组态中心内验证一次后，停留期间不再重复验证"。
// 后端 graph.edit token TTL 已放宽到 8 小时（见 ipc-capabilities.ts OP_TTL_OVERRIDES），
// 前端缓存窗口与之对齐；离开工艺组态中心页面时由 _pgClearEditTokenCache() 主动清除，
// 因此"离开再进入"仍需重新验证。
var _pgCachedEditToken = null;
var _pgCachedEditTokenAt = 0;
var _PG_TOKEN_TTL_MS = 8 * 60 * 60 * 1000; // 8 小时，与后端 graph.edit TTL 对齐（工作会话级）

/** 获取图谱编辑 Capability Token：优先复用缓存（会话有效期内），否则重新申请 */
async function _pgRequestEditToken() {
  var now = Date.now();
  if (_pgCachedEditToken && (now - _pgCachedEditTokenAt) < _PG_TOKEN_TTL_MS) {
    return _pgCachedEditToken;
  }
  try {
    var t = await requestCapabilityToken('graph.edit', window.t('修改图谱拓扑为高危操作，请再次输入密码'));
    _pgCachedEditToken = t;
    _pgCachedEditTokenAt = Date.now();
    return t;
  } catch (e) {
    _pgCachedEditToken = null;
    return null;
  }
}

function _pgClearEditTokenCache() {
  _pgCachedEditToken = null;
  _pgCachedEditTokenAt = 0;
}
// 暴露给 app.js：离开工艺组态中心页面时清除会话 token（重入需重新验证）
window._pgClearEditTokenCache = _pgClearEditTokenCache;

// ── V6.0 G2t：工厂时间语义（结构化日历编辑，不向业务用户暴露 JSON）──────────
window.pgOpenPlantCalendar = async function () {
  var processCode = _pgCurrentProcessCode;
  if (!processCode) { showToast(t('请先选择一个工艺后再配置工厂日历'), 'info'); return; }
  var rows = [];
  try { var res = await window.api.plantCalendar.list(processCode); rows = (res && res.data) || []; } catch (e) { showToast(t('读取工厂日历失败'), 'error'); return; }
  var current = rows.find(function (x) { return x.status === 'active'; }) || rows[0] || {};
  var shifts = current.shifts || [];
  var maintenance = current.maintenance_windows || [];
  function esc(v) { return escapeHtml(v || ''); }
  function shiftRow(i) { var x = shifts[i] || {}; return '<div style="display:grid;grid-template-columns:1fr 110px;gap:8px"><input id="pgCalShiftName' + i + '" class="form-control" value="' + esc(x.name) + '" placeholder="' + t('班次名称') + '"><input id="pgCalShiftStart' + i + '" class="form-control" value="' + esc(x.start) + '" placeholder="HH:mm"></div>'; }
  function maintRow(i) { var x = maintenance[i] || {}; return '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input id="pgCalMaintStart' + i + '" class="form-control" value="' + esc(x.start) + '" placeholder="' + t('检修开始 ISO 时间') + '"><input id="pgCalMaintEnd' + i + '" class="form-control" value="' + esc(x.end) + '" placeholder="' + t('检修结束 ISO 时间') + '"></div>'; }
  var body = '<div style="display:flex;flex-direction:column;gap:12px">' +
    '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);line-height:1.65">' + t('所有导入与批次对齐均以此处生产日和周期时间坐标解释；历史原始时间戳不会被改写。') + '</div>' +
    '<label>' + t('日历名称') + '<input id="pgCalName" class="form-control" value="' + esc(current.name || processCode + ' 日历') + '"></label>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><label>' + t('生产日边界') + '<input id="pgCalDayStart" class="form-control" value="' + esc(current.production_day_start || '06:00') + '" placeholder="HH:mm"></label><label>' + t('时区') + '<input id="pgCalTimezone" class="form-control" value="' + esc(current.timezone || 'Asia/Shanghai') + '" placeholder="Asia/Shanghai"></label></div>' +
    '<div><div style="font-weight:600;margin-bottom:6px">' + t('班次（按开始时间排序）') + '</div>' + shiftRow(0) + shiftRow(1) + shiftRow(2) + '</div>' +
    '<div><div style="font-weight:600;margin-bottom:6px">' + t('检修期（开始与结束均为 ISO 时间）') + '</div>' + maintRow(0) + maintRow(1) + '</div>' +
    '<label>' + t('周期坐标基准') + '<select id="pgCalBasis" class="form-control"><option value="cycle_start"' + ((current.cycle_basis || 'cycle_start') === 'cycle_start' ? ' selected' : '') + '>' + t('周期开始') + '</option><option value="production_day"' + (current.cycle_basis === 'production_day' ? ' selected' : '') + '>' + t('生产日开始') + '</option></select></label>' +
    '</div>';
  window._pgPlantCalendarId = current.id || null;
  showModal(t('工厂日历'), body, '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button><button class="btn btn-primary" style="margin-left:8px" ' + gwAction('pg.savePlantCalendar', processCode) + '>' + t('保存') + '</button>');
};
window.pgSavePlantCalendar = async function (processCode) {
  function val(id) { return ((document.getElementById(id) || {}).value || '').trim(); }
  var shifts = [];
  for (var i = 0; i < 3; i++) { var name = val('pgCalShiftName' + i); var start = val('pgCalShiftStart' + i); if (name || start) shifts.push({ name: name, start: start }); }
  var maintenance = [];
  for (var j = 0; j < 2; j++) { var startAt = val('pgCalMaintStart' + j); var endAt = val('pgCalMaintEnd' + j); if (startAt || endAt) maintenance.push({ start: startAt, end: endAt }); }
  var token = await _pgRequestEditToken(); if (!token) return;
  var res = await window.api.plantCalendar.upsert(window._pgPlantCalendarId, { process_code: processCode, name: val('pgCalName'), production_day_start: val('pgCalDayStart'), timezone: val('pgCalTimezone'), shifts: shifts, maintenance_windows: maintenance, cycle_basis: val('pgCalBasis'), status: 'active' }, token);
  if (!res || res.ok === false) { showToast(t('保存工厂日历失败：') + ((res && res.error) || t('未知错误')), 'error'); return; }
  closeModal(); showToast(t('工厂日历已保存'), 'success');
};

/** 缓存：供下拉渲染和自动编号使用，页面加载和管理 Modal 保存后刷新 */
var _pgAreaDefs  = [];   // { area_code, area_name, area_segment, sort_order }
var _pgStageDefs = [];   // { stage_code, stage_name, area_code, sort_order }

// 阶段 A：工艺过滤下拉 ───────────────────────────────────────────────────────

/** 加载工艺列表并填充 #pgProcessFilter 下拉 */
async function _pgLoadProcessFilter() {
  var sel = document.getElementById('pgProcessFilter');
  if (!sel) return;
  try {
    var r = await window.api.graph.listProcesses();
    var processes = (r && r.data) ? r.data : [];
    // #5(a)：当前选中工艺（含已配置默认）若已被删/改名而不在列表中，回退「全部工艺」防空图
    if (_pgCurrentProcessCode && !processes.some(function(p){ return p.process_code === _pgCurrentProcessCode; })) {
      _pgCurrentProcessCode = '';
    }
    // 保留"全部工艺"占位项，追加各工艺条目
    var html = '<option value="">' + t('全部工艺') + '</option>';
    processes.forEach(function(proc) {
      var selected = (_pgCurrentProcessCode === proc.process_code) ? ' selected' : '';
      html += '<option value="' + escapeHtml(proc.process_code) + '"' + selected + '>' + escapeHtml(proc.process_name) + '</option>';
    });
    sel.innerHTML = html;
    _pgUpdateSetDefaultBtnState();
  } catch (e) {
    console.warn('[pgLoadProcessFilter]', e);
  }
}

/** 切换工艺过滤器时触发 */
async function pgOnProcessFilterChange(val) {
  _pgInvalidateOverlayRequest();
  _pgInvalidateReplayRequest();
  _pgOverlaySnapshotId = null;
  _pgClearReplayPanel();
  _pgClearRootCausePath();
  _pgCurrentProcessCode = val || '';
  _pgUpdateSetDefaultBtnState();
  await _pgLoadAndRender();
  await _pgLoadOverlayCandidates();
  // #38-A：字典抽屉若已打开，切换工艺后同步刷新字段字典（跟随当前工艺）
  if (document.getElementById('pgDictPanel_field')) {
    try { await _pgDictLoadFields(); } catch (_e) {}
  }
}

// #5(a)：把当前选中工艺存为「默认工艺」（进入本页默认显示它）；选「全部工艺」时存空=清除默认。
window.pgSetDefaultProcess = async function() {
  try {
    await window.api.settingsControl.setPreference('graph_default_process_code', _pgCurrentProcessCode || '');
    _pgDefaultProcessCode = _pgCurrentProcessCode || '';
    _pgUpdateSetDefaultBtnState();
    showToast(_pgCurrentProcessCode
      ? t('已设为默认工艺：下次进入本页将默认显示该工艺')
      : t('已清除默认工艺：下次进入本页将显示全部工艺'), 'success');
  } catch (e) {
    showToast(t('保存默认工艺失败：') + (e && e.message ? e.message : ''), 'error');
  }
};

// 阶段 B1：从 .cgpack 导入行业包（含图谱拓扑） ─────────────────────────────────

/** 管理员从组态画布一键导入行业包（选文件 → 预览 → 二次验证 → 导入 → 刷新） */
window.pgImportIndustryPack = async function() {
  try {
    // 1. 选择文件并预览
    var prev = await window.api.pack.selectAndPreview();
    if (!prev || !prev.ok) { showToast(t('选择文件失败：') + gwApiErr(prev, t('未知错误')), 'error'); return; }
    if (prev.data && prev.data.canceled) return;
    var previewData = prev.data;
    var manifest = previewData.manifest || {};
    var sections = previewData.sections || {};

    // 2. 构建预览摘要文本
    var rows = '';
    var sectionLabels = { area_defs: t('区域定义'), stage_defs: t('工段定义'), field_dictionary: t('字段字典'), equipment_classes: t('设备类目'), graph_nodes: t('图谱节点'), graph_edges: t('图谱连线'), node_metrics: t('测点绑定'), constraint_rules: t('约束规则'), industrial_limits: t('物理极值'), product_defs: t('产品定义'), raw_material_catalog: t('原料目录'), econ_items: t('经济条目'), carbon_factors: t('碳排因子'), econ_field_links: t('经济字段绑定'), scaleup_levels: t('放大模板级别') };
    Object.keys(sectionLabels).forEach(function(k) {
      if (sections[k] > 0) rows += '<tr><td style="padding:3px 8px;color:var(--color-text-muted)">' + escapeHtml(sectionLabels[k]) + '</td><td style="padding:3px 8px;text-align:right;font-weight:600">' + sections[k] + '</td></tr>';
    });
    var hasEcon = (sections.econ_items > 0 || sections.carbon_factors > 0 || sections.econ_field_links > 0);
    var hasScaleup = (sections.scaleup_levels > 0);
    var badges = '';
    if (hasEcon) badges += '<span class="gw-tag" style="margin-right:6px">' + t('含经济模型') + '</span>';
    if (hasScaleup) badges += '<span class="gw-tag">' + t('含放大模板') + '</span>';
    var html =
      '<p style="margin:0 0 10px;color:var(--color-text-primary)">' + t('包名：') + '<strong>' + escapeHtml(manifest.pack_name || '-') + '</strong></p>' +
      '<p style="margin:0 0 10px;color:var(--color-text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(manifest.pack_id || '') + ' · v' + escapeHtml(manifest.version || '1.0') + '</p>' +
      (badges ? '<p style="margin:0 0 10px">' + badges + '<span style="color:var(--color-text-muted);font-size:calc(11px * var(--font-scale));margin-left:6px">' + t('（价格账套为本地机密，绝不入包）') + '</span></p>' : '') +
      (manifest.process_code ? '<p style="margin:0 0 10px;color:var(--color-accent-cyan,#06b6d4);font-size:calc(12px * var(--font-scale))">' + t('工艺：') + escapeHtml(manifest.process_code) + '</p>' : '') +
      '<table style="width:100%;border-collapse:collapse;font-size:calc(12px * var(--font-scale))">' + rows + '</table>' +
      '<p style="margin:12px 0 0;font-size:calc(11px * var(--font-scale));color:var(--color-text-muted)">' + t('冲突策略：跳过（不覆盖同主键已存在的条目）') + '</p>';
    showModal(t('导入行业包预览'), html,
      '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
      '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('pg.doImportPack', previewData.text, !!previewData.processExists, manifest.process_code || '', manifest.pack_name || '') + '>' + t('确认导入') + '</button>');
  } catch (e) {
    showToast(t('导入行业包失败：') + (e && e.message ? e.message : String(e)), 'error');
  }
};

window.pgDoImportPack = async function(text, processExists, processCode, packName) {
  closeModal();
  // #8：该工艺已存在 → 先让用户选择 阻断/覆盖/改名
  var opts = { strategy: 'skip' };
  if (processExists) {
    var resolution = await chooseProcessConflictResolution(processCode, packName || processCode);
    if (!resolution) return; // 阻断/取消
    opts.processConflict = resolution.action;
    if (resolution.renameTo) opts.renameTo = resolution.renameTo;
  }
  var tok = null;
  try { tok = await requestCapabilityToken('pack.import', window.t('导入行业包将写入图谱拓扑与字典，请再次输入密码确认')); } catch(e) { /* 用户取消 */ }
  if (!tok) { showToast(t('需要二次验证才能导入行业包'), 'error'); return; }
  try {
    var r = await window.api.pack.import(text, opts, tok);
    if (r && r.ok && r.data && r.data.blocked) { showToast(t('已取消导入'), 'info'); return; }
    if (!r || !r.ok) { showToast(t('导入行业包失败：') + gwApiErr(r, t('未知错误')), 'error'); return; }
    if (typeof window.invalidateQuantityDict === 'function') window.invalidateQuantityDict();
    showToast(t('行业包导入成功，正在刷新图谱…'), 'success');
    // 刷新工艺下拉 + 图谱
    await _pgLoadProcessFilter();
    await _pgLoadAndRender();
  } catch (e) {
    showToast(t('导入行业包失败：') + (e && e.message ? e.message : String(e)), 'error');
  }
};

// 工艺库卡片图标：统一用线性「工艺包」图标（包名/编码已足够区分，避免杂乱 emoji）
function _pgPackIcon() {
  return window.icon('package', { size: 30, color: 'var(--accent)' });
}

// 工艺库画廊客户端搜索：按工艺名/编码过滤卡片
window._pgFilterPackCards = function(q) {
  var query = (q || '').trim().toLowerCase();
  document.querySelectorAll('#pgPackGallery [data-pack-name]').forEach(function(card) {
    var name = card.getAttribute('data-pack-name') || '';
    card.style.display = (!query || name.indexOf(query) !== -1) ? '' : 'none';
  });
};

// #6：从系统设置迁入——管理员「工艺库」（随软件预制的标准工艺包一键装配，画廊式）
window.pgImportBundledPack = async function() {
  try {
    var r = await window.api.pack.listBundled();
    if (!r || !r.ok) { showToast(t('加载预制工艺包失败：') + gwApiErr(r, t('未知')), 'error'); return; }
    var list = r.data || [];
    var body;
    if (list.length === 0) {
      body = '<div style="color:var(--color-text-muted);font-size:calc(12px * var(--font-scale))">' + t('暂无预制工艺包') + '</div>';
    } else {
      var cards = list.map(function(p) {
        var m = p.manifest || {}; var s = p.sections || {};
        var nodeN = s.graph_nodes || 0, fieldN = s.field_dictionary || 0, ruleN = s.constraint_rules || 0;
        var nm = m.pack_name || p.file;
        var packIcon = _pgPackIcon();
        var badge = p.imported ? '<span class="pack-card-badge">✓ ' + t('已导入') + '</span>' : '';
        var btnCls = p.imported ? 'btn-outline' : 'btn-primary';
        var btnLabel = p.imported ? t('重新导入') : t('一键装配');
        var nameKey = (nm + ' ' + (m.process_code || '')).toLowerCase();
        return '<div class="pack-card" data-pack-name="' + escapeHtml(nameKey) + '">' +
            '<div class="pack-card-icon">' + packIcon + '</div>' +
            '<div class="pack-card-name">' + escapeHtml(nm) + badge + '</div>' +
            '<div class="pack-card-meta">' + t('节点 ') + nodeN + ' · ' + t('字段 ') + fieldN + (ruleN ? ' · ' + t('规则 ') + ruleN : '') + '</div>' +
            '<button class="btn ' + btnCls + ' btn-sm pack-card-btn" ' + gwAction('pg.doImportBundled', p.file, !!p.imported, m.process_code || '') + '>' + btnLabel + '</button>' +
          '</div>';
      }).join('');
      body = '<div style="font-size:calc(12px * var(--font-scale));color:var(--color-text-muted);margin-bottom:10px;line-height:1.6">' +
          t('随软件预制的标准工艺包（数值为规范化模板，落地后由现场专家按真实产线调整）。选一套「一键装配」，该工艺即出现在上方工艺下拉，画布直接出图。') + '</div>' +
        '<input type="text" class="form-input" placeholder="' + t('搜索工艺（如 FCC / 加氢 / 乙烯）') + '" ' + gwAction.on('input', 'pg.filterPackCards') + ' style="margin-bottom:12px;width:100%;box-sizing:border-box">' +
        '<div id="pgPackGallery" class="pack-gallery">' + cards + '</div>';
    }
    showModal(t('工艺库'), body, '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>', true);
  } catch (e) { showToast(t('加载预制工艺包失败：') + ((e && e.message) || ''), 'error'); }
};

window.pgDoImportBundled = async function(fileName, imported, processCode) {
  // #8：该工艺已存在 → 先让用户选择 阻断/覆盖/改名，再请求密码
  var opts = { strategy: 'skip' };
  if (imported) {
    var resolution = await chooseProcessConflictResolution(processCode, processCode);
    if (!resolution) return; // 阻断/取消
    opts.processConflict = resolution.action;
    if (resolution.renameTo) opts.renameTo = resolution.renameTo;
  }
  var token = await requestCapabilityToken('pack.import', t('导入预制工艺包将写入区域/字段字典/拓扑/规则等多张表，请输入密码确认'));
  if (!token) return;
  try {
    var r = await window.api.pack.importBundled(fileName, opts, token);
    if (r && r.ok && r.data && r.data.blocked) { showToast(t('已取消导入'), 'info'); return; }
    if (r && r.ok) {
      if (typeof window.invalidateQuantityDict === 'function') window.invalidateQuantityDict();
      var secs = (r.data && r.data.sections) || {};
      var ins = Object.keys(secs).reduce(function(a, k) { return a + (secs[k].inserted || 0); }, 0);
      var ovr = Object.keys(secs).reduce(function(a, k) { return a + (secs[k].overwritten || 0); }, 0);
      showToast(t('导入成功：新增 ') + ins + t(' 项，更新 ') + ovr + t(' 项'), 'success');
      closeModal();
      await _pgLoadProcessFilter();
      await _pgLoadAndRender();
    } else {
      showToast(t('导入失败：') + gwApiErr(r, t('未知')), 'error');
    }
  } catch (e) { showToast(t('导入失败：') + ((e && e.message) || ''), 'error'); }
};

// #6：从系统设置迁入——管理员「导出当前工艺」（按工艺范围下拉过滤导出；全部工艺=全库导出）
window.pgExportCurrentProcess = async function() {
  try {
    var pc = _pgCurrentProcessCode || '';
    var r = await window.api.pack.export(pc ? { processCode: pc } : undefined);
    if (r && r.ok && r.data && r.data.canceled) return;
    if (r && r.ok) { showToast(t('已导出行业包：') + ((r.data && r.data.filePath) || ''), 'success'); }
    else { showToast(t('导出失败：') + gwApiErr(r, t('未知')), 'error'); }
  } catch (e) { showToast(t('导出失败：') + ((e && e.message) || ''), 'error'); }
};

/** 加载区域/工段缓存（页面初始化 + 管理 Modal 保存后调用） */
async function _pgLoadAreaStageDefs() {
  try {
    var ra = await window.api.graph.listAreaDefs();
    _pgAreaDefs  = (ra && ra.data) ? ra.data : [];
    var rs = await window.api.graph.listStageDefs();
    _pgStageDefs = (rs && rs.data) ? rs.data : [];
  } catch (e) { /* 静默降级，下拉为空时可手填 */ }
}

// P0-A1：加载设备类目列表（供属性面板下拉 + 字典管理 Tab 使用）
async function _pgLoadEquipClasses() {
  try {
    var r = await window.api.graph.listEquipmentClasses();
    _pgEquipClassList = (r && r.data) ? r.data : [];
  } catch (e) { _pgEquipClassList = []; }
}

/**
 * P0-A2：根据节点 id 获取其类目的可用端口数组（从 X6 data 取 equipment_class → _pgEquipClassList）。
 * 节点无类目或类目无 ports 时返回 null。
 */
function _pgGetNodePortList(nodeId) {
  if (!nodeId || !_pgGraph) return null;
  var cell = _pgGraph.getCellById(nodeId);
  if (!cell) return null;
  var nd = cell.getData() || {};
  var classCode = nd.equipment_class;
  if (!classCode) return null;
  var classDef = _pgEquipClassList.find(function(c) { return c.class_code === classCode; });
  if (!classDef || !classDef.ports_json) return null;
  try {
    var ports = JSON.parse(classDef.ports_json);
    return Array.isArray(ports) && ports.length ? ports : null;
  } catch (e) { return null; }
}

/**
 * P0-A2：渲染端口下拉 select HTML，ports 为 null 时返回空字符串（不渲染）。
 */
function _pgPortSelectHtml(selectId, ports, currentPort, label) {
  if (!ports || !ports.length) return '';
  var opts = '<option value="">' + t('— 未指定 —') + '</option>';
  ports.forEach(function(p) {
    opts += '<option value="' + escapeHtml(p) + '"' + (p === currentPort ? ' selected' : '') + '>' + escapeHtml(p) + '</option>';
  });
  return '<div><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + escapeHtml(label) + '</label>' +
    '<select id="' + selectId + '" class="form-control" style="margin-top:4px">' + opts + '</select></div>';
}

// P0-D4：拉取流量类字段（standard_field_type='flow'），失败返回空数组
async function _pgLoadFlowFields() {
  try {
    var r = await window.api.dict.listFields();
    var all = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
    return all.filter(function(f) { return (f.standard_field_type || '') === 'flow'; });
  } catch (e) { return []; }
}

// P0-D4：边绑定流量字段下拉。currentCode 为当前已绑定字段（即便非 flow 类型也保留为选项）
function _pgFlowFieldSelectHtml(selectId, currentCode, flowFields) {
  var list = (flowFields || []).slice();
  // 当前已绑定但不在 flow 列表里（如历史/手动）→ 追加保留，不丢
  if (currentCode && !list.find(function(f) { return f.field_code === currentCode; })) {
    list.unshift({ field_code: currentCode, field_name: currentCode, unit: '' });
  }
  var opts = '<option value="">' + t('— 不绑定（该边不参与衡算）—') + '</option>';
  list.forEach(function(f) {
    var lbl = (f.field_name || f.field_code) + (f.unit ? ' (' + f.unit + ')' : '') + ' · ' + f.field_code;
    opts += '<option value="' + escapeHtml(f.field_code) + '"' + (f.field_code === currentCode ? ' selected' : '') + '>' + escapeHtml(lbl) + '</option>';
  });
  return '<div><label style="font-size:calc(12px * var(--font-scale));color:var(--color-text-regular,#94A1B5)">' + t('实际流量字段（物料衡算用·可选）') + '</label>' +
    '<select id="' + selectId + '" class="form-control" style="margin-top:4px">' + opts + '</select>' +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted,#6c757d);margin-top:2px">' + t('绑定后，任务中该字段的实际值即作为本条边的实际流量参与节点物料平衡校验') + '</div></div>';
}

/** 渲染属性面板t("区域")下拉 */
function _pgInspectorAreaSelectHtml(currentVal, isEditing, nodeId) {
  var safeId = escapeHtml(nodeId);
  if (!isEditing) {
    // 只读态显示区域「名称」而非编码（与设备类目只读态一致）；找不到定义时回退编码。
    var _adef = _pgAreaDefs.find(function(a) { return a.area_code === currentVal; });
    var _areaLabel = _adef ? _adef.area_name : (currentVal || '—');
    return '<div class="pg-inspector-field">' +
      '<span class="pg-inspector-field-label">' + t('区域') + '</span>' +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(_areaLabel) + '</span>' +
    '</div>';
  }
  var opts = '<option value="">' + t('— 未指定 —') + '</option>';
  _pgAreaDefs.forEach(function(a) {
    opts += '<option value="' + escapeHtml(a.area_code) + '"' +
      (a.area_code === currentVal ? ' selected' : '') + '>' +
      escapeHtml(a.area_name) + ' (' + escapeHtml(a.area_code) + ')</option>';
  });
  // 存量兼容：手填值不在列表时追加
  if (currentVal && !_pgAreaDefs.find(function(a) { return a.area_code === currentVal; })) {
    opts += '<option value="' + escapeHtml(currentVal) + '" selected>' + escapeHtml(currentVal) + ' ' + t('(手填)') + '</option>';
  }
  return '<div class="pg-inspector-field">' +
    '<span class="pg-inspector-field-label">' + t('区域') + '</span>' +
    '<div style="display:flex;gap:4px;align-items:center">' +
      '<select class="pg-inspector-input" id="pi_parent_area_code_' + safeId + '" style="flex:1" ' +
        gwAction.on('change', 'pg.onAreaSelectChange', nodeId) + '>' + opts + '</select>' +
    '</div>' +
  '</div>';
}

/** 渲染属性面板t("工段")下拉（随区域联动过滤） */
function _pgInspectorStageSelectHtml(currentVal, currentArea, isEditing, nodeId) {
  var safeId = escapeHtml(nodeId);
  if (!isEditing) {
    // 只读态显示工段「名称」而非编码；找不到定义时回退编码。
    var _sdef = _pgStageDefs.find(function(s) { return s.stage_code === currentVal; });
    var _stageLabel = _sdef ? _sdef.stage_name : (currentVal || '—');
    return '<div class="pg-inspector-field">' +
      '<span class="pg-inspector-field-label">' + t('工段') + '</span>' +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(_stageLabel) + '</span>' +
    '</div>';
  }
  var filtered = currentArea
    ? _pgStageDefs.filter(function(s) { return !s.area_code || s.area_code === currentArea; })
    : _pgStageDefs;
  var opts = '<option value="">' + t('— 未指定 —') + '</option>';
  filtered.forEach(function(s) {
    opts += '<option value="' + escapeHtml(s.stage_code) + '"' +
      (s.stage_code === currentVal ? ' selected' : '') + '>' +
      escapeHtml(s.stage_name) + ' (' + escapeHtml(s.stage_code) + ')</option>';
  });
  if (currentVal && !_pgStageDefs.find(function(s) { return s.stage_code === currentVal; })) {
    opts += '<option value="' + escapeHtml(currentVal) + '" selected>' + escapeHtml(currentVal) + ' ' + t('(手填)') + '</option>';
  }
  return '<div class="pg-inspector-field">' +
    '<span class="pg-inspector-field-label">' + t('工段') + '</span>' +
    '<select class="pg-inspector-input" id="pi_parent_stage_code_' + safeId + '" style="width:100%">' +
      opts +
    '</select>' +
  '</div>';
}

/** P0-A1：渲染属性面板t("设备类目")下拉 + 类属性表单 */
function _pgInspectorClassSelectHtml(currentClass, currentAttrsJson, isEditing, nodeId) {
  var safeId = escapeHtml(nodeId);
  var attrsObj = {};
  try { if (currentAttrsJson) attrsObj = JSON.parse(currentAttrsJson); } catch (e) { /* 忽略 */ }

  if (!isEditing) {
    var classDef = _pgEquipClassList.find(function(c) { return c.class_code === currentClass; });
    var label = classDef ? (t(classDef.class_name) + ' (' + classDef.class_code + ')') : (currentClass || '—');
    return '<div class="pg-inspector-field">' +
      '<span class="pg-inspector-field-label">' + t('设备类目') + '</span>' +
      '<span style="font-size:calc(12px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(label) + '</span>' +
    '</div>';
  }

  var opts = '<option value="">' + t('— 未分类 —') + '</option>';
  _pgEquipClassList.forEach(function(c) {
    opts += '<option value="' + escapeHtml(c.class_code) + '"' +
      (c.class_code === currentClass ? ' selected' : '') + '>' +
      escapeHtml(t(c.class_name)) + ' (' + escapeHtml(c.class_code) + ')</option>';
  });

  // 已有类目但不在列表时（停用类目）保留选项
  if (currentClass && !_pgEquipClassList.find(function(c) { return c.class_code === currentClass; })) {
    opts += '<option value="' + escapeHtml(currentClass) + '" selected>' + escapeHtml(currentClass) + ' ' + t('(已停用)') + '</option>';
  }

  // 类属性表单（按所选类目的 attr_template_json 动态渲染）
  var attrFormId = 'pgClassAttrsForm_' + safeId;
  var classDef = _pgEquipClassList.find(function(c) { return c.class_code === currentClass; });
  var attrForm = _pgBuildClassAttrsForm(attrFormId, classDef, attrsObj);

  return '<div class="pg-inspector-field">' +
      '<span class="pg-inspector-field-label">' + t('设备类目') + '</span>' +
      '<select class="pg-inspector-input" id="pi_equipment_class_' + safeId + '" style="width:100%"' +
        ' ' + gwAction.on('change', 'pg.onClassSelectChange', nodeId) + '>' +
        opts +
      '</select>' +
    '</div>' +
    '<div id="' + attrFormId + '" style="margin-bottom:4px">' + attrForm + '</div>';
}

/** 根据 attr_template_json 动态生成类属性表单行 */
function _pgBuildClassAttrsForm(formId, classDef, attrsObj) {
  if (!classDef) return '';
  var tpl = [];
  try { tpl = JSON.parse(classDef.attr_template_json || '[]'); } catch (e) { tpl = []; }
  if (tpl.length === 0) return '';
  var html = '';
  tpl.forEach(function(item) {
    var val = attrsObj[item.key] != null ? attrsObj[item.key] : '';
    var req = item.required ? ' *' : '';
    html += '<div class="pg-inspector-field" style="margin-bottom:4px">' +
      '<span class="pg-inspector-field-label" style="font-size:calc(10px * var(--font-scale))">' +
        escapeHtml(t(item.label) + req) +
        (item.unit ? ' <span style="color:var(--color-text-muted,#5C6A7F)">(' + escapeHtml(item.unit) + ')</span>' : '') +
      '</span>';
    if (item.type === 'enum' && Array.isArray(item.options)) {
      var eopts = '<option value="">' + t('— 选择 —') + '</option>';
      item.options.forEach(function(o) {
        eopts += '<option value="' + escapeHtml(o) + '"' + (o === val ? ' selected' : '') + '>' + escapeHtml(t(o)) + '</option>';
      });
      html += '<select class="pg-inspector-input pg-class-attr" data-attr-key="' + escapeHtml(item.key) + '" style="width:100%">' + eopts + '</select>';
    } else {
      html += '<input class="pg-inspector-input pg-class-attr" data-attr-key="' + escapeHtml(item.key) + '" ' +
        'type="' + (item.type === 'number' ? 'number' : 'text') + '" step="any" ' +
        'value="' + escapeHtml(String(val)) + '" placeholder="' + escapeHtml(t(item.label)) + '">';
    }
    html += '</div>';
  });
  return html;
}

/** 类目下拉联动：选新类目时重新渲染属性表单 */
window._pgOnClassSelectChange = function(safeId) {
  var sel = document.getElementById('pi_equipment_class_' + safeId);
  var formDiv = document.getElementById('pgClassAttrsForm_' + safeId);
  if (!sel || !formDiv) return;
  var newCode = sel.value;
  var classDef = _pgEquipClassList.find(function(c) { return c.class_code === newCode; });
  formDiv.innerHTML = _pgBuildClassAttrsForm('pgClassAttrsForm_' + safeId, classDef, {});
};

/** 区域下拉联动：切换区域时重新渲染工段下拉 */
window._pgOnAreaSelectChange = function(safeId) {
  var areaEl  = document.getElementById('pi_parent_area_code_' + safeId);
  var stageEl = document.getElementById('pi_parent_stage_code_' + safeId);
  if (!areaEl || !stageEl) return;
  var newArea = areaEl.value;
  var filtered = newArea
    ? _pgStageDefs.filter(function(s) { return !s.area_code || s.area_code === newArea; })
    : _pgStageDefs;
  var opts = '<option value="">' + t('— 未指定 —') + '</option>';
  filtered.forEach(function(s) {
    opts += '<option value="' + escapeHtml(s.stage_code) + '">' +
      escapeHtml(s.stage_name) + ' (' + escapeHtml(s.stage_code) + ')</option>';
  });
  stageEl.innerHTML = opts;
};

/** 独立编号规则编辑器 Modal（供字典抽屉之外的编辑工具栏使用） */
window.pgOpenCodeRuleEditor = async function() {
  await _pgGetCodeRule().then(function(r) { window._pgCurrentCodeRule = r; });
  showModal(icon('settings',{size:16}) + ' ' + t('位号编号规则'), _pgBuildCodeRuleEditorHtml(),
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>', false);
};

function _pgRenderAreaStageModal() {
  var areaRows = _pgAreaDefs.map(function(a) {
    return '<tr>' +
      '<td style="padding:4px 6px;font-family:var(--font-mono,monospace);font-size:calc(11px * var(--font-scale))">' + escapeHtml(a.area_code) + '</td>' +
      '<td style="padding:4px 6px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(a.area_name) + '</td>' +
      '<td style="padding:4px 6px;text-align:center;font-size:calc(12px * var(--font-scale))">' + escapeHtml(a.area_segment) + '</td>' +
      '<td style="padding:4px 6px;text-align:center">' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.deleteAreaDef', a.area_code) + ' ' +
          'style="color:var(--danger);border-color:var(--danger);font-size:calc(10px * var(--font-scale))">' + t('删除') + '</button>' +
      '</td>' +
    '</tr>';
  }).join('');

  var stageRows = _pgStageDefs.map(function(s) {
    return '<tr>' +
      '<td style="padding:4px 6px;font-family:var(--font-mono,monospace);font-size:calc(11px * var(--font-scale))">' + escapeHtml(s.stage_code) + '</td>' +
      '<td style="padding:4px 6px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(s.stage_name) + '</td>' +
      '<td style="padding:4px 6px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(s.area_code || '—') + '</td>' +
      '<td style="padding:4px 6px;text-align:center">' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.deleteStageDef', s.stage_code) + ' ' +
          'style="color:var(--danger);border-color:var(--danger);font-size:calc(10px * var(--font-scale))">' + t('删除') + '</button>' +
      '</td>' +
    '</tr>';
  }).join('');

  var areaOpts = _pgAreaDefs.map(function(a) {
    return '<option value="' + escapeHtml(a.area_code) + '">' + escapeHtml(a.area_name) + '</option>';
  }).join('');

  var body =
    // Tab 切换
    '<div style="display:flex;gap:0;border-bottom:1px solid var(--border);margin-bottom:14px">' +
      '<button class="btn btn-sm" id="pgAreaStageTab1" ' + gwAction('pg.areaStageTab', 1) + ' ' +
        'style="border-radius:4px 4px 0 0;border-bottom:2px solid var(--primary);font-weight:600">' + t('区域 / 工段') + '</button>' +
      '<button class="btn btn-sm btn-outline" id="pgAreaStageTab2" ' + gwAction('pg.areaStageTab', 2) + ' ' +
        'style="border-radius:4px 4px 0 0;border-bottom:2px solid transparent">' + t('编号规则') + '</button>' +
    '</div>' +

    // 页1：区域/工段
    '<div id="pgAreaStagePanel1" style="display:flex;gap:16px">' +

    // 左：区域管理
    '<div style="flex:1;min-width:0">' +
      '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:8px">' + t('区域管理') + '</div>' +
      '<table style="width:100%;border-collapse:collapse;margin-bottom:10px">' +
        '<thead><tr style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' +
          '<th style="text-align:left;padding:4px 6px">' + t('编码') + '</th>' +
          '<th style="text-align:left;padding:4px 6px">' + t('名称') + '</th>' +
          '<th style="text-align:center;padding:4px 6px" title="' + t('百位段：决定位号百位数，如 1→R-1xx') + '">' + t('段') + '</th>' +
          '<th style="padding:4px 6px"></th>' +
        '</tr></thead>' +
        '<tbody id="pgAreaDefRows">' + (areaRows || '<tr><td colspan="4" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);padding:8px;text-align:center">' + t('暂无区域') + '</td></tr>') + '</tbody>' +
      '</table>' +
      '<div style="display:flex;gap:6px;align-items:flex-end">' +
        '<div style="flex:1"><label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('编码*') + '</label><input class="form-input" id="pgNewAreaCode" placeholder="AREA_RXN" style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale));margin-top:2px"></div>' +
        '<div style="flex:1"><label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('名称*') + '</label><input class="form-input" id="pgNewAreaName" placeholder="' + t('反应区') + '" style="font-size:calc(11px * var(--font-scale));margin-top:2px"></div>' +
        '<div style="width:48px"><label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('段') + '</label><input class="form-input" id="pgNewAreaSeg" type="number" min="1" max="9" value="1" style="font-size:calc(11px * var(--font-scale));margin-top:2px"></div>' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('pg.addAreaDef') + ' style="flex-shrink:0;white-space:nowrap">' + t('+ 新增') + '</button>' +
      '</div>' +
    '</div>' +

    '<div style="width:1px;background:var(--border);margin:0 4px"></div>' +

    // 右：工段管理
    '<div style="flex:1;min-width:0">' +
      '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:8px">' + t('工段管理') + '</div>' +
      '<table style="width:100%;border-collapse:collapse;margin-bottom:10px">' +
        '<thead><tr style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' +
          '<th style="text-align:left;padding:4px 6px">' + t('编码') + '</th>' +
          '<th style="text-align:left;padding:4px 6px">' + t('名称') + '</th>' +
          '<th style="text-align:left;padding:4px 6px">' + t('归属区域') + '</th>' +
          '<th style="padding:4px 6px"></th>' +
        '</tr></thead>' +
        '<tbody id="pgStageDefRows">' + (stageRows || '<tr><td colspan="4" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);padding:8px;text-align:center">' + t('暂无工段') + '</td></tr>') + '</tbody>' +
      '</table>' +
      '<div style="display:flex;gap:6px;align-items:flex-end">' +
        '<div style="flex:1"><label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('编码*') + '</label><input class="form-input" id="pgNewStageCode" placeholder="STG_FEED" style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale));margin-top:2px"></div>' +
        '<div style="flex:1"><label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('名称*') + '</label><input class="form-input" id="pgNewStageName" placeholder="' + t('进料工段') + '" style="font-size:calc(11px * var(--font-scale));margin-top:2px"></div>' +
        '<div style="flex:1"><label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('归属区域') + '</label>' +
          '<select class="form-select" id="pgNewStageArea" style="font-size:calc(11px * var(--font-scale));margin-top:2px"><option value="">' + t('— 不限 —') + '</option>' + areaOpts + '</select></div>' +
        '<button class="btn btn-outline btn-sm" ' + gwAction('pg.addStageDef') + ' style="flex-shrink:0;white-space:nowrap">' + t('+ 新增') + '</button>' +
      '</div>' +
    '</div>' +

    '</div>' + // end pgAreaStagePanel1

    // 页2：编号规则
    '<div id="pgAreaStagePanel2" style="display:none">' +
      _pgBuildCodeRuleEditorHtml() +
    '</div>';

  showModal(icon('settings',{size:16}) + ' ' + t('区域 / 工段管理'), body,
    '<button class="btn btn-primary" ' + gwAction('pg.closeAreaStageModal') + '>' + t('完成') + '</button>',
    false
  );
}

window._pgAddAreaDef = async function() {
  var code = ((document.getElementById('pgNewAreaCode') || {}).value || '').trim().toUpperCase();
  var name = ((document.getElementById('pgNewAreaName') || {}).value || '').trim();
  var seg  = parseInt((document.getElementById('pgNewAreaSeg') || {}).value || '1', 10);
  if (!code || !name) { showToast(t('编码和名称不能为空'), 'error'); return; }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.graph.upsertAreaDef({ area_code: code, area_name: name, area_segment: isNaN(seg) ? 1 : seg }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  if (typeof window.invalidateQuantityDict === 'function') window.invalidateQuantityDict();
  showToast(t('区域已保存'), 'success');
  await _pgLoadAreaStageDefs();
  _pgRenderAreaStageModal();
};

window._pgDeleteAreaDef = async function(areaCode) {
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.graph.deleteAreaDef(areaCode, token);
  if (!res || res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(t('已删除'), 'success');
  await _pgLoadAreaStageDefs();
  _pgRenderAreaStageModal();
};

window._pgAddStageDef = async function() {
  var code  = ((document.getElementById('pgNewStageCode')  || {}).value || '').trim().toUpperCase();
  var name  = ((document.getElementById('pgNewStageName')  || {}).value || '').trim();
  var area  = ((document.getElementById('pgNewStageArea')  || {}).value || '') || null;
  if (!code || !name) { showToast(t('编码和名称不能为空'), 'error'); return; }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.graph.upsertStageDef({ stage_code: code, stage_name: name, area_code: area }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(t('工段已保存'), 'success');
  await _pgLoadAreaStageDefs();
  _pgRenderAreaStageModal();
};

window._pgDeleteStageDef = async function(stageCode) {
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.graph.deleteStageDef(stageCode, token);
  if (!res || res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(t('已删除'), 'success');
  await _pgLoadAreaStageDefs();
  _pgRenderAreaStageModal();
};

// ── Tab 切换 ──────────────────────────────────────────────────────────────
window._pgAreaStageTab = function(tab) {
  var p1 = document.getElementById('pgAreaStagePanel1');
  var p2 = document.getElementById('pgAreaStagePanel2');
  var t1 = document.getElementById('pgAreaStageTab1');
  var t2 = document.getElementById('pgAreaStageTab2');
  if (!p1 || !p2) return;
  if (tab === 1) {
    p1.style.display = 'flex'; p2.style.display = 'none';
    if (t1) { t1.style.borderBottom = '2px solid var(--primary)'; t1.style.fontWeight = '600'; t1.className = 'btn btn-sm'; }
    if (t2) { t2.style.borderBottom = '2px solid transparent'; t2.style.fontWeight = ''; t2.className = 'btn btn-sm btn-outline'; }
  } else {
    p1.style.display = 'none'; p2.style.display = 'block';
    if (t2) { t2.style.borderBottom = '2px solid var(--primary)'; t2.style.fontWeight = '600'; t2.className = 'btn btn-sm'; }
    if (t1) { t1.style.borderBottom = '2px solid transparent'; t1.style.fontWeight = ''; t1.className = 'btn btn-sm btn-outline'; }
  }
};

// ── 编号规则编辑器 ──────────────────────────────────────────────────────────

/** 默认编号规则（内置，符合 P&ID 标准） */
var _PG_DEFAULT_CODE_RULE = {
  pattern:   '{prefix}-{segment}{seq:02}',
  seq_step:  1,
  seq_start: 1,
  prefixes: {
    'reactor': 'R', 'tank': 'T', 'heat-exchanger': 'E',
    'pump': 'P', 'valve': 'V', 'sensor': 'I', 'unit': 'U',
    'source': 'F', 'sink': 'S', 'sample': 'SP',
  },
};

/** 获取当前生效的编号规则（settings 优先，否则用默认值） */
async function _pgGetCodeRule() {
  try {
    var valResult = await window.api.settingsControl.getNodeCodeRule();
    var val = valResult && valResult.ok ? valResult.data : valResult;
    if (val && typeof val === 'string') {
      return Object.assign({}, _PG_DEFAULT_CODE_RULE, JSON.parse(val));
    }
  } catch (e) { /* 降级 */ }
  return JSON.parse(JSON.stringify(_PG_DEFAULT_CODE_RULE));
}

/** 构建编号规则编辑器 HTML（同步，初始值在打开 Modal 前异步加载后注入） */
function _pgBuildCodeRuleEditorHtml() {
  var rule = window._pgCurrentCodeRule || _PG_DEFAULT_CODE_RULE;
  var rows = Object.keys(_PG_DEFAULT_CODE_RULE.prefixes).map(function(type) {
    var label = t(_PG_NODE_TYPE_LABELS[type]) || type;
    var prefix = (rule.prefixes && rule.prefixes[type]) || _PG_DEFAULT_CODE_RULE.prefixes[type] || '';
    var seg = rule.area_segment_override && rule.area_segment_override[type] != null
      ? rule.area_segment_override[type] : t('(由区域决定)');
    return '<tr>' +
      '<td style="padding:4px 8px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + escapeHtml(label) + '</td>' +
      '<td style="padding:4px 8px"><input class="form-input" id="pgPfx_' + type + '" value="' +
        escapeHtml(prefix) + '" maxlength="4" style="width:60px;font-family:var(--font-mono);font-size:calc(12px * var(--font-scale))" ' +
        gwAction.on('input', 'pg.previewCode', type) + '></td>' +
      '<td style="padding:4px 8px;font-size:calc(11px * var(--font-scale));color:var(--text-muted)" id="pgPfxPreview_' + type + '">' +
        _pgFormatCodePreview(prefix, type, rule) +
      '</td>' +
    '</tr>';
  }).join('');

  return '<div style="font-size:calc(12px * var(--font-scale));margin-bottom:10px">' +
    '<div style="display:flex;gap:16px;margin-bottom:12px">' +
      '<div style="flex:1">' +
        '<label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('格式模板') + '</label>' +
        '<input class="form-input" id="pgCodePattern" value="' + escapeHtml(rule.pattern || '{prefix}-{segment}{seq:02}') + '" ' +
          'placeholder="{prefix}-{segment}{seq:02}" style="margin-top:2px;font-family:var(--font-mono);font-size:calc(11px * var(--font-scale))" ' +
          'title="' + t('{prefix}=类型前缀，{segment}=区域百位段，{seq}=序号，:02=最少2位补0') + '">' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;align-items:center">' +
          '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('点击插入：') + '</span>' +
          '<button type="button" class="btn btn-outline btn-sm" ' + gwAction('pg.insertCodeToken', '{prefix}') + '>{prefix}</button>' +
          '<button type="button" class="btn btn-outline btn-sm" ' + gwAction('pg.insertCodeToken', '{segment}') + '>{segment}</button>' +
          '<button type="button" class="btn btn-outline btn-sm" ' + gwAction('pg.insertCodeToken', '{seq:02}') + '>{seq:02}</button>' +
          '<button type="button" class="btn btn-outline btn-sm" ' + gwAction('pg.insertCodeToken', '-') + '>-</button>' +
        '</div>' +
        '<div style="font-size:calc(10px * var(--font-scale));color:var(--text-muted);margin-top:4px;line-height:1.7">' +
          '<span style="margin-right:10px"><code style="background:var(--bg-secondary);padding:1px 4px;border-radius:3px">{prefix}</code> = ' + t('类型前缀') + '</span>' +
          '<span style="margin-right:10px"><code style="background:var(--bg-secondary);padding:1px 4px;border-radius:3px">{segment}</code> = ' + t('区域段') + '</span>' +
          '<span style="margin-right:10px"><code style="background:var(--bg-secondary);padding:1px 4px;border-radius:3px">{seq}</code> = ' + t('流水号') + '</span>' +
          '<span><code style="background:var(--bg-secondary);padding:1px 4px;border-radius:3px">{seq:02}</code> = ' + t('补零流水号') + ' (01, 02…)</span>' +
          '<div style="margin-top:2px">' + t('示例：') + '<code style="background:var(--bg-secondary);padding:1px 4px;border-radius:3px">TIC-{segment}-{seq:02}</code> → <span style="color:var(--success)">TIC-A-01</span></div>' +
        '</div>' +
      '</div>' +
      '<div style="width:80px">' +
        '<label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('起始号') + '</label>' +
        '<input class="form-input" id="pgCodeSeqStart" type="number" min="1" value="' + (rule.seq_start || 1) + '" style="margin-top:2px">' +
      '</div>' +
      '<div style="width:80px">' +
        '<label style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('步长') + '</label>' +
        '<input class="form-input" id="pgCodeSeqStep" type="number" min="1" value="' + (rule.seq_step || 1) + '" style="margin-top:2px">' +
      '</div>' +
    '</div>' +
    '<table style="width:100%;border-collapse:collapse">' +
      '<thead><tr style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' +
        '<th style="text-align:left;padding:4px 8px">' + t('节点类型') + '</th>' +
        '<th style="text-align:left;padding:4px 8px">' + t('前缀字母') + '</th>' +
        '<th style="text-align:left;padding:4px 8px">' + t('预览（区域段=1，序号=1）') + '</th>' +
      '</tr></thead>' +
      '<tbody>' + rows + '</tbody>' +
    '</table>' +
    '<div style="display:flex;justify-content:flex-end;margin-top:12px">' +
      '<button class="btn btn-outline btn-sm" ' + gwAction('pg.resetCodeRule') + ' style="margin-right:8px">' + t('恢复默认') + '</button>' +
      '<button class="btn btn-primary btn-sm" ' + gwAction('pg.saveCodeRule') + '>' + t('保存规则') + '</button>' +
    '</div>' +
  '</div>';
}

function _pgFormatCodePreview(prefix, type, rule) {
  var pattern = (rule && rule.pattern) || '{prefix}-{segment}{seq:02}';
  var seg = '1';
  var seq = String(rule && rule.seq_start != null ? rule.seq_start : 1);
  if (pattern.includes(':02')) seq = seq.padStart(2, '0');
  return escapeHtml(pattern
    .replace(/\{prefix\}/g, prefix || '?')
    .replace(/\{segment\}/g, seg)
    .replace(/\{seq:\d+\}/g, seq)
    .replace(/\{seq\}/g, seq));
}

window._pgPreviewCode = function(type) {
  var pfxEl = document.getElementById('pgPfx_' + type);
  var preEl = document.getElementById('pgPfxPreview_' + type);
  if (!pfxEl || !preEl) return;
  var rule = window._pgCurrentCodeRule || _PG_DEFAULT_CODE_RULE;
  rule.pattern = ((document.getElementById('pgCodePattern') || {}).value || rule.pattern);
  preEl.textContent = _pgFormatCodePreview(pfxEl.value, type, rule);
};

/** 在当前光标位置插入格式片段，避免用户手工记忆占位符语法。 */
window._pgInsertCodeToken = function(token) {
  var input = document.getElementById('pgCodePattern');
  if (!input) return;
  var start = input.selectionStart == null ? input.value.length : input.selectionStart;
  var end = input.selectionEnd == null ? start : input.selectionEnd;
  input.value = input.value.slice(0, start) + token + input.value.slice(end);
  var cursor = start + token.length;
  input.focus();
  input.setSelectionRange(cursor, cursor);
  Object.keys(_PG_DEFAULT_CODE_RULE.prefixes).forEach(function(type) { window._pgPreviewCode(type); });
};

window._pgSaveCodeRule = async function() {
  var pattern  = ((document.getElementById('pgCodePattern')  || {}).value || '{prefix}-{segment}{seq:02}').trim();
  var seqStart = parseInt((document.getElementById('pgCodeSeqStart') || {}).value, 10) || 1;
  var seqStep  = parseInt((document.getElementById('pgCodeSeqStep')  || {}).value, 10) || 1;
  var prefixes = {};
  Object.keys(_PG_DEFAULT_CODE_RULE.prefixes).forEach(function(type) {
    var el = document.getElementById('pgPfx_' + type);
    prefixes[type] = el ? el.value.trim().toUpperCase() : _PG_DEFAULT_CODE_RULE.prefixes[type];
  });
  var rule = { pattern: pattern, seq_start: seqStart, seq_step: seqStep, prefixes: prefixes };
  try {
    if (!currentUserInfo || currentUserInfo.role !== 'admin') { showToast(t('仅管理员可修改编号规则'), 'error'); return; }
    var result = await window.withCapability(
      'settings.control.admin', t('修改编号规则需要管理员二次验证'),
      function(token) { return window.api.settingsControl.setNodeCodeRule(JSON.stringify(rule), token); }
    );
    if (result === null) return;
    window.clearCapabilityTokenCache('settings.control.admin');
    if (!result || result.ok === false) throw new Error(result && result.errorMsg || t('保存失败'));
    window._pgCurrentCodeRule = rule;
    showToast(t('编号规则已保存'), 'success');
  } catch (e) { showToast(t('保存失败：') + (e.message || ''), 'error'); }
};

window._pgResetCodeRule = async function() {
  window._pgCurrentCodeRule = JSON.parse(JSON.stringify(_PG_DEFAULT_CODE_RULE));
  if (currentUserInfo && currentUserInfo.role === 'admin') {
    try {
      var result = await window.withCapability(
        'settings.control.admin', t('恢复编号规则需要管理员二次验证'),
        function(token) { return window.api.settingsControl.setNodeCodeRule('', token); }
      );
      if (result === null) return;
      window.clearCapabilityTokenCache('settings.control.admin');
      if (!result || result.ok === false) throw new Error(result && result.errorMsg || t('恢复失败'));
    } catch (e) { showToast(t('恢复失败：') + (e.message || ''), 'error'); return; }
  } else { showToast(t('仅管理员可恢复编号规则'), 'error'); return; }
  // 重新渲染规则编辑器面板
  var panel = document.getElementById('pgAreaStagePanel2');
  if (panel) panel.innerHTML = _pgBuildCodeRuleEditorHtml();
  showToast(t('已恢复为默认编号规则'), 'success');
};

// ── Q1a：位号自动生成 ──────────────────────────────────────────────────────

/**
 * 根据节点类型和所属区域自动生成下一个物理位号。
 * @param {string} nodeType  节点类型
 * @param {string|null} areaCode  所属区域编码（null 时退化为纯全局递增）
 * @returns {string} 如 "R-101"
 */
async function _pgGenerateNodeCode(nodeType, areaCode) {
  try {
    var rule = window._pgCurrentCodeRule || await _pgGetCodeRule();
    window._pgCurrentCodeRule = rule;

    var prefix = (rule.prefixes && rule.prefixes[nodeType]) || nodeType.substring(0, 2).toUpperCase();
    var pattern = rule.pattern || '{prefix}-{segment}{seq:02}';
    var seqStart = rule.seq_start || 1;
    var seqStep  = rule.seq_step  || 1;

    // 区域段（百位）：有区域且列表里有记录时使用，否则为 ''
    var segment = '';
    if (areaCode && _pgAreaDefs.length > 0) {
      var areaDef = _pgAreaDefs.find(function(a) { return a.area_code === areaCode; });
      if (areaDef && areaDef.area_segment != null) segment = String(areaDef.area_segment);
    }

    // 统计画布上已有的同类型同区域节点，找最大序号
    var existingNodes = _pgGraph ? _pgGraph.getNodes().map(function(n) { return n.getData() || {}; }) : [];
    var maxSeq = seqStart - seqStep;
    existingNodes.forEach(function(nd) {
      if (nd.node_type !== nodeType) return;
      if (areaCode && nd.parent_area_code !== areaCode) return;
      if (!nd.node_code) return;
      // 从位号中解析序号部分（前缀+区域段之后的数字）
      var pfxSegPart = prefix + (segment ? '-' + segment : '-');
      if (!nd.node_code.startsWith(pfxSegPart)) {
        // 兼容无区域段的格式（如 R-1）
        var altPfx = prefix + '-';
        if (!nd.node_code.startsWith(altPfx)) return;
        var numStr = nd.node_code.slice(altPfx.length);
        var num = parseInt(numStr);
        if (!isNaN(num) && num > maxSeq) maxSeq = num;
        return;
      }
      var numStr = nd.node_code.slice(pfxSegPart.length);
      var num = parseInt(numStr);
      if (!isNaN(num) && num > maxSeq) maxSeq = num;
    });
    var nextSeq = maxSeq + seqStep;
    if (nextSeq < seqStart) nextSeq = seqStart;

    // 格式化序号（支持 {seq:02} 补零）
    var seqStr = String(nextSeq);
    var minWidth = 0;
    var m = pattern.match(/\{seq:(\d+)\}/);
    if (m) minWidth = parseInt(m[1]);
    if (minWidth > 0) seqStr = seqStr.padStart(minWidth, '0');

    return pattern
      .replace(/\{prefix\}/g,    prefix)
      .replace(/\{segment\}/g,   segment)
      .replace(/\{seq:\d+\}/g,   seqStr)
      .replace(/\{seq\}/g,       seqStr)
      // 清理多余连字符（如区域段为空时 "R--01" → "R-01"）
      .replace(/-{2,}/g, '-')
      .replace(/-$/, '');
  } catch (e) {
    return '';  // 降级：生成失败不阻断建节点
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 字典管理抽屉（区域 / 工段 / 原料 / 产品/中产 / 字段字典）
// ═══════════════════════════════════════════════════════════════════════════

var _pgDictActiveTab  = 'area';
var _pgDictRawList    = [];
var _pgDictProductList = [];
var _pgDictFieldList  = [];
var _pgDictRawMetricsCache     = {};
var _pgDictProductMetricsCache = {};
var _pgDictExpandedRawId     = null;
var _pgDictExpandedProductId = null;
var _pgDictTabNames = ['area', 'stage', 'raw', 'product', 'field', 'equipclass', 'propCorr', 'unit'];
var _pgEquipClassList = [];  // P0-A1：设备类目列表缓存
// H4：字段经济系数缓存（C 级商业机密，永不出境，仅本地展示用）
var _pgDictEconomicsMap = {};  // field_code → { value, currency, note }
var _PG_DICT_DRAWER_MAX_WIDTH = 1080;
var _PG_DICT_DRAWER_MIN_WIDTH = 600;
var _PG_DICT_NAV_WIDTH = 224;
var _PG_DICT_DRAWER_MIN_CANVAS_WIDTH = 500;
var _PG_DICT_VIEWPORT_GUTTER = 32;

function _pgDictDrawerWidth() {
  // drawer 为 fixed 元素，需显式扣除导航、画布最小可操作区和视口余量。
  // 1366px 下约 610px 并让字段表内部滚动；1920px 下可扩展至 1080px。
  var viewport = Math.max(0, window.innerWidth || 0);
  var available = viewport - _PG_DICT_NAV_WIDTH - _PG_DICT_DRAWER_MIN_CANVAS_WIDTH - _PG_DICT_VIEWPORT_GUTTER;
  return Math.max(_PG_DICT_DRAWER_MIN_WIDTH, Math.min(_PG_DICT_DRAWER_MAX_WIDTH, available));
}

// ── 开关 ────────────────────────────────────────────────────────────────────

window.pgToggleDictDrawer = function() {
  var el = document.getElementById('pgDictDrawer');
  if (!el) return;
  var opening = el.style.width === '0px' || el.style.width === '0';
  el.style.width    = opening ? _pgDictDrawerWidth() + 'px' : '0';
  el.style.overflow = opening ? 'visible' : 'hidden';
  if (opening) { _pgDictSwitchTab(_pgDictActiveTab); }
};

// 同步从现有缓存渲染指定标签面板（杜绝异步取数空档的空白页）。各 render 函数均无参、纯读模块级缓存。
function _pgDictRenderCachedPanel(tab) {
  try {
    if      (tab === 'area')       _pgDictRenderAreaPanel();
    else if (tab === 'stage')      _pgDictRenderStagePanel();
    else if (tab === 'raw')        _pgDictRenderRawPanel();
    else if (tab === 'product')    _pgDictRenderProductPanel();
    else if (tab === 'field')      _pgDictRenderFieldPanel();
    else if (tab === 'equipclass') _pgDictRenderEquipClassPanel();
    else if (tab === 'propCorr')   _pgDictRenderPropCorrPanel();
    else if (tab === 'unit')       _pgDictRenderUnitPanel();
  } catch (_e) { /* 缓存渲染失败不阻断后续真实加载 */ }
}

window._pgDictSwitchTab = async function(tab) {
  _pgDictActiveTab = tab;
  _pgDictTabNames.forEach(function(t) {
    var btn   = document.getElementById('pgDictTabBtn_' + t);
    var panel = document.getElementById('pgDictPanel_' + t);
    if (btn) {
      btn.style.borderBottom = t === tab ? '2px solid var(--primary,#6366F1)' : '2px solid transparent';
      btn.style.color        = t === tab ? 'var(--primary,#6366F1)' : 'var(--color-text-secondary,#6B7280)';
      btn.style.fontWeight   = t === tab ? '500' : '400';
    }
    if (panel) panel.style.display = t === tab ? 'flex' : 'none';
  });
  // 修复「点进去/多点几次出现空白页」：所有 loader 都含 await（IPC），异步等待期间目标面板已
  // display:block 但内容尚未写入 → 全白；快速来回切换更易撞上这个空档。统一在任何 await 之前，
  // 用现有缓存把当前面板同步渲染一次（首次缓存为空 → 显示「暂无…」空态骨架，绝不全白），
  // loader 取数返回后再以真实数据重渲染。同步预渲染先于 await，也规避竞态下渲染被整体跳过。
  _pgDictRenderCachedPanel(tab);
  if (tab === 'area') {
    await _pgLoadAreaStageDefs();
    _pgDictRenderAreaPanel();
  } else if (tab === 'stage') {
    await _pgLoadAreaStageDefs();
    _pgDictRenderStagePanel();
  } else if (tab === 'raw') {
    await _pgDictLoadRaw();
  } else if (tab === 'product') {
    await _pgDictLoadProducts();
  } else if (tab === 'field') {
    await _pgDictLoadFields();
  } else if (tab === 'equipclass') {
    await _pgDictLoadEquipClasses();
  } else if (tab === 'propCorr') {
    await _pgDictLoadPropCorr();
  } else if (tab === 'unit') {
    await _pgDictLoadUnits();
  }
  // 问题#2：上面各 loader 含 await，期间若与「抽屉打开自动切换 area」等并发调用交错，
  // 另一次 _pgDictSwitchTab 的 forEach 可能把本面板 display 改回 none（首屏渲染落空 → 需二次点击）。
  // 加载完成后，若用户仍停留在本 tab，重新断言其按钮高亮 + 面板可见，杜绝该竞态。
  if (_pgDictActiveTab === tab) {
    _pgDictTabNames.forEach(function (nm) {
      var b = document.getElementById('pgDictTabBtn_' + nm);
      var p = document.getElementById('pgDictPanel_' + nm);
      if (b) {
        b.style.borderBottom = nm === tab ? '2px solid var(--primary,#6366F1)' : '2px solid transparent';
        b.style.color        = nm === tab ? 'var(--primary,#6366F1)' : 'var(--color-text-secondary,#6B7280)';
        b.style.fontWeight   = nm === tab ? '500' : '400';
      }
      if (p) p.style.display = nm === tab ? 'flex' : 'none';
    });
  }
};

// ── 辅助 ────────────────────────────────────────────────────────────────────

function _pgDictEmptyMsg(msg) {
  return '<div style="padding:12px 0;text-align:center;font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + escapeHtml(msg) + '</div>';
}
function _pgDictLabel(text) {
  return '<label style="display:block;font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-bottom:2px">' + escapeHtml(text) + '</label>';
}

// ── 字典各 Tab 统一外壳（三段式）─────────────────────────────────────────────
// 所有 Tab 共用同一骨架，杜绝以后再漂移：
//   ① 顶部操作条（固定不滚）：标题 ·(n 项) ……右侧 actionsHtml（新增按钮等）
//   ② 列表卡（统一边框、圆角，flex:1 撑到抽屉底部，内部滚动，表头吸顶）
// 新增按钮统一放操作条右上、统一 btn-outline 描边（不再底部全宽、不再实色），无论列表多长都一眼可达。
// opts: { title, count(可 null 不显示), actions(右侧 HTML), body(列表主体 HTML), bodyPad(列表卡是否内补白，chips/空态用 true、表格用 false) }
function _pgDictPanelShell(opts) {
  opts = opts || {};
  var countHtml = (opts.count != null)
    ? '<span style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-left:6px;font-weight:400">· ' + opts.count + ' ' + t('项') + '</span>'
    : '';
  var bodyStyle = 'flex:1;min-height:0;overflow:auto;border:1px solid var(--color-border-base,rgba(255,255,255,0.08));border-radius:8px;background:var(--color-bg-base,#12151C)'
    + (opts.bodyPad ? ';padding:10px' : '');
  var searchHtml = opts.search ? '<div style="flex-shrink:0">' + opts.search + '</div>' : '';
  return '' +
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;flex-shrink:0">' +
      '<div style="display:flex;align-items:baseline;font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(opts.title || '') + countHtml + '</div>' +
      '<div style="display:flex;align-items:center;gap:6px;flex-shrink:0">' + searchHtml + (opts.actions || '') + '</div>' +
    '</div>' +
    '<div style="' + bodyStyle + '">' + (opts.body || '') + '</div>';
}
// 统一新增按钮（操作条右上、描边、＋ 前缀）。action 仅可取本页固定白名单。
function _pgDictAddBtn(action, label) {
  return '<button class="btn btn-outline btn-sm" data-pg-dict-action="' + escapeHtml(action) + '" ' + gwAction('pg.runDictAction') + '>＋ ' + escapeHtml(label) + '</button>';
}
window.pgRunDictAction = function(button) {
  var action = button && button.dataset ? button.dataset.pgDictAction : '';
  var actions = {
    openArea: pgDictOpenAreaEditor,
    openStage: pgDictOpenStageEditor,
    openRaw: pgDictOpenRawEditor,
    openProduct: pgDictOpenProductEditor,
    openField: pgDictOpenFieldEditor,
    openEquipClass: pgDictOpenEquipClassEditor,
    openUnit: _pgUnitOpenAddModal,
    openPropCorr: pgPropCorrOpenAddModal
  };
  if (Object.prototype.hasOwnProperty.call(actions, action)) actions[action]();
};
// 列表卡内表格的吸顶表头背景（与卡底色一致，行滚动时干净地滑入表头下方）
var _PG_DICT_THEAD_STICKY = 'position:sticky;top:0;z-index:1;background:var(--color-bg-base,#12151C)';

// ⑧ 常见 CoolProp 流体名 datalist（可下拉选或自行输入），用于字典 G6 物性配置与物性关联式表单。
var _PG_COMMON_FLUIDS = ['Water', 'Air', 'Nitrogen', 'Oxygen', 'CarbonDioxide', 'Hydrogen', 'Methane', 'Ethane', 'Propane', 'n-Butane', 'IsoButane', 'Ammonia', 'Ethanol', 'Methanol', 'Benzene', 'Toluene', 'R134a', 'R22', 'Acetone'];
// item 5：中文流体名映射——下拉在中文界面显示中文名，但 value 始终用 CoolProp 英文名（引擎要求）。
var _PG_FLUID_LABELS = {
  Water: '水', Air: '空气', Nitrogen: '氮气', Oxygen: '氧气', CarbonDioxide: '二氧化碳',
  Hydrogen: '氢气', Methane: '甲烷', Ethane: '乙烷', Propane: '丙烷', 'n-Butane': '正丁烷',
  IsoButane: '异丁烷', Ammonia: '氨', Ethanol: '乙醇', Methanol: '甲醇', Benzene: '苯',
  Toluene: '甲苯', R134a: 'R134a 制冷剂', R22: 'R22 制冷剂', Acetone: '丙酮',
};
function _pgFluidDatalistHtml(id) {
  var zh = (typeof getLang === 'function' ? getLang() : 'zh') !== 'en';
  return '<datalist id="' + id + '">' +
    _PG_COMMON_FLUIDS.map(function(f) {
      // 中文态用 option 文本展示中文名（datalist 仍以 value=英文名 落库/送 CoolProp）；英文态留空只显英文 value
      var label = zh ? (_PG_FLUID_LABELS[f] || '') : '';
      return '<option value="' + f + '">' + (label ? escapeHtml(label) : '') + '</option>';
    }).join('') +
    '</datalist>';
}

// 名称关键词 → 语义编码前缀（指标/字段编码按填写的名称自动生成不同前缀，issue 追加需求）
var _PG_NAME_PREFIX = [
  { kw: [t('温度'), 'temp'],                 px: 'TEMP' },
  { kw: [t('压力'), t('压强'), 'press'],         px: 'PRES' },
  { kw: [t('流量'), t('流速'), 'flow', 'veloc'], px: 'FLOW' },
  { kw: [t('液位'), t('料位'), 'level'],         px: 'LVL' },
  { kw: [t('浓度'), 'concentr'],             px: 'CONC' },
  { kw: [t('密度'), 'densit'],               px: 'DENS' },
  { kw: [t('粘度'), t('黏度'), 'viscos'],        px: 'VISC' },
  { kw: [t('纯度'), 'purit'],                px: 'PUR' },
  { kw: [t('含量'), 'content'],              px: 'CONT' },
  { kw: [t('收率'), t('产率'), 'yield'],         px: 'YLD' },
  { kw: [t('转化率'), 'convers'],            px: 'CONV' },
  { kw: [t('水分'), t('含水'), 'moist'],         px: 'MOIST' },
  { kw: [t('硫'), 'sulf'],                   px: 'SULF' },
  { kw: [t('灰分'), 'ash'],                  px: 'ASH' },
  { kw: ['ph'],                          px: 'PH' },
  { kw: [t('质量'), t('重量'), 'mass', 'weight'],px: 'MASS' },
  { kw: [t('时间'), 'time'],                 px: 'TIME' },
  { kw: [t('酸值'), 'acid'],                 px: 'ACID' },
  { kw: [t('闪点'), 'flash'],                px: 'FLASH' },
  { kw: [t('粒度'), t('粒径'), 'size'],          px: 'SIZE' }
];

/** 按名称匹配语义前缀（带下划线），无匹配时返回 fallback（已含下划线）。 */
function _pgPrefixFromName(name, fallback) {
  var n = (name || '').toLowerCase();
  if (n) {
    for (var i = 0; i < _PG_NAME_PREFIX.length; i++) {
      var item = _PG_NAME_PREFIX[i];
      for (var j = 0; j < item.kw.length; j++) {
        if (n.indexOf(item.kw[j].toLowerCase()) >= 0) return item.px + '_';
      }
    }
  }
  return fallback || 'METRIC_';
}

/**
 * 名称输入时按"名称→语义前缀"自动重算编码（issue 追加需求）。
 * 现有编码集合从编码框的 data-existing 属性读取（逗号分隔，渲染时嵌入）。
 * 仅当编码框未被用户手动改动（值 === 上次自动值或为空）时才覆盖，尊重手填。
 * 暴露到 window 以供内联 oninput 调用。
 * @param {string} codeId       编码输入框 id
 * @param {string} name         当前名称
 * @param {string} fallbackPx   无名称匹配时的回退前缀（含下划线）
 */
window._pgRecodeByName = function(codeId, name, fallbackPx) {
  var codeEl = document.getElementById(codeId);
  if (!codeEl) return;
  // 自定义模式（勾选了自定义）下不覆盖用户手填
  var custCb = document.getElementById(codeId + '_cust');
  if (custCb && custCb.checked) return;
  var lastAuto = codeEl.getAttribute('data-auto-code') || '';
  // 用户手动改过（当前值既非空也不等于上次自动值）→ 不覆盖
  if (codeEl.value && codeEl.value !== lastAuto) return;
  var existing = (codeEl.getAttribute('data-existing') || '').split(',').filter(Boolean);
  var px = _pgPrefixFromName(name, fallbackPx);
  var next = (typeof window.genSequentialCode === 'function')
    ? window.genSequentialCode(px, existing)
    : px + '001';
  codeEl.value = next;
  codeEl.setAttribute('data-auto-code', next);
};

/**
 * 字典编码输入框：默认按前缀自动生成流水号且只读，勾选「自定义」后可手填（issue #7）。
 * @param {string} inputId   输入框 id
 * @param {string} prefix    编码前缀，如 'AREA_' / 'STG_' / 'PROD_' / 'FIELD_'
 * @param {string[]} existingCodes 现有编码集合（用于流水号去重）
 */
function _pgDictCodeInput(inputId, prefix, existingCodes) {
  var auto = (typeof window.genSequentialCode === 'function')
    ? window.genSequentialCode(prefix, existingCodes || [])
    : prefix + '001';
  var cb = inputId + '_cust';
  return _pgDictLabel(t('编码 *')) +
    '<input class="form-input" id="' + inputId + '" value="' + escapeHtml(auto) + '" data-auto-code="' + escapeHtml(auto) + '" ' +
      'data-existing="' + escapeHtml((existingCodes || []).join(',')) + '" readonly ' +
      'style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale));text-transform:uppercase;background:var(--bg-secondary,#1a1f2b)">' +
    '<label style="display:flex;align-items:center;gap:4px;font-size:calc(10px * var(--font-scale));color:var(--text-muted);cursor:pointer;margin-top:2px">' +
      '<input type="checkbox" id="' + cb + '" ' + gwAction.on('change', 'pg.toggleCustomCode', inputId) + '>' +
      t('自动生成，勾选自定义') + '</label>';
}

// P1-4：原 onchange 内联多语句（切只读 + 切背景色 + 勾选时清空聚焦），合成一个 action 前
// 抽成小函数，严格保持原顺序。checked 由 handler 从触发的 checkbox 元素读取（el.checked）。
function _pgToggleCustomCode(inputId, checked) {
  var i = document.getElementById(inputId);
  if (!i) return;
  i.readOnly = !checked;
  i.style.background = checked ? '' : 'var(--bg-secondary,#1a1f2b)';
  if (checked) { i.value = ''; i.focus(); }
}

// ── Tab：区域 ────────────────────────────────────────────────────────────────

function _pgDictRenderAreaPanel() {
  var el = document.getElementById('pgDictPanel_area');
  if (!el) return;
  var rows = _pgAreaDefs.length ? _pgAreaDefs.map(function(a) {
    return '<tr data-search="' + escapeHtml(((a.area_code || '') + ' ' + (a.area_name || '')).toLowerCase()) + '" style="border-bottom:1px solid var(--color-border-subtle,rgba(255,255,255,0.04))">' +
      '<td style="padding:5px 6px;font-family:var(--font-mono,monospace);font-size:calc(11px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(a.area_code) + '</td>' +
      '<td style="padding:5px 6px;font-size:calc(12px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(a.area_name) + '</td>' +
      '<td style="padding:5px 6px;text-align:center;font-size:calc(12px * var(--font-scale));color:var(--color-text-secondary,#6B7280)">' + escapeHtml(a.area_segment) + '</td>' +
      '<td style="padding:5px 6px;text-align:right;white-space:nowrap">' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictOpenAreaEditor', a.area_code) + ' style="margin-right:4px">' + t('编辑') + '</button>' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictDeleteArea', a.area_code) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('删除') + '</button></td>' +
    '</tr>';
  }).join('') : '<tr><td colspan="4">' + _pgDictEmptyMsg(t('暂无区域，点击右上角「＋ 新增区域」添加')) + '</td></tr>';

  el.innerHTML = _pgDictPanelShell({
    title: t('区域列表'), count: _pgAreaDefs.length,
    search: '<input class="form-input" ' + gwAction.on('input', 'pg.dictTabSearch', 'pgDictPanel_area') + ' placeholder="' + escapeHtml(t('检索区域（编码 / 名称）')) + '" style="width:160px;font-size:calc(11px * var(--font-scale));height:28px;padding-top:3px;padding-bottom:3px">',
    actions: _pgDictAddBtn('openArea', t('新增区域')),
    body:
      '<table style="width:100%;border-collapse:collapse">' +
        '<thead style="' + _PG_DICT_THEAD_STICKY + '"><tr style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' +
          '<th style="text-align:left;padding:6px 6px">' + t('编码') + '</th><th style="text-align:left;padding:6px 6px">' + t('名称') + '</th>' +
          '<th style="text-align:center;padding:6px 6px" title="' + t('百位段：区域编号百位') + '">' + t('段') + '</th><th></th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table>'
  });
}

// #一致性：区域 新增/编辑共用弹窗（与字段一致）。无参=新增；传 code=编辑（编码锁定）。
var _pgAreaEditCode = null;
window.pgDictOpenAreaEditor = function(code) {
  var entry = null;
  if (code) {
    entry = _pgAreaDefs.find(function(a){ return a.area_code === code; });
    if (!entry) { showToast(t('未找到该区域'), 'error'); return; }
  }
  _pgAreaEditCode = code || null;
  var isEdit = !!entry;
  var codeBlock = isEdit
    ? _pgDictLabel(t('编码（不可修改）')) + '<input class="form-input" value="' + escapeHtml(entry.area_code) + '" readonly style="font-size:calc(11px * var(--font-scale));background:var(--color-bg-subtle,rgba(255,255,255,0.04));cursor:not-allowed">'
    : _pgDictCodeInput('pgDictAreaCode', 'AREA_', _pgAreaDefs.map(function(a){ return a.area_code; }));
  var body =
    '<div style="display:flex;gap:8px;margin-bottom:8px">' +
      '<div style="flex:1">' + codeBlock + '</div>' +
      '<div style="flex:1">' + _pgDictLabel(t('名称 *')) + '<input class="form-input" id="pgDictAreaName" placeholder="' + t('反应区') + '" value="' + escapeHtml(isEdit ? entry.area_name : '') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
      '<div style="width:70px">' + _pgDictLabel(t('段')) + '<input class="form-input" id="pgDictAreaSeg" type="number" min="1" max="9" value="' + (isEdit ? (entry.area_segment || 1) : 1) + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
    '</div>';
  showModal(isEdit ? (t('编辑区域 · ') + escapeHtml(entry.area_name)) : t('新增区域'), body,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('pg.dictSaveAreaEditor') + '>' + (isEdit ? t('保存修改') : t('添加')) + '</button>');
};
window.pgDictSaveAreaEditor = async function() {
  var isEdit = !!_pgAreaEditCode;
  var code = isEdit ? _pgAreaEditCode : (((document.getElementById('pgDictAreaCode') || {}).value || '').trim().toUpperCase());
  var name = (((document.getElementById('pgDictAreaName') || {}).value || '').trim());
  var seg  = parseInt((document.getElementById('pgDictAreaSeg') || {}).value, 10) || 1;
  if (!code || !name) { showToast(t('编码和名称不能为空'), 'error'); return; }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.graph.upsertAreaDef({ area_code: code, area_name: name, area_segment: seg }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal();
  _pgAreaEditCode = null;
  showToast(isEdit ? t('区域已更新') : t('区域已添加'), 'success');
  await _pgLoadAreaStageDefs();
  _pgDictRenderAreaPanel();
  _pgDictRenderStagePanel();
};

window.pgDictDeleteArea = function(code) {
  showConfirmModal(t('确认删除区域「') + code + '」？', async function() {
    var token = await _pgRequestEditToken();
    if (!token) return;
    var res = await window.api.graph.deleteAreaDef(code, token);
    if (!res || res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    if (typeof window.invalidateQuantityDict === 'function') window.invalidateQuantityDict();
    showToast(t('已删除'), 'success');
    await _pgLoadAreaStageDefs();
    _pgDictRenderAreaPanel();
    _pgDictRenderStagePanel();
  }, true);
};

// ── Tab：工段 ────────────────────────────────────────────────────────────────

function _pgDictRenderStagePanel() {
  var el = document.getElementById('pgDictPanel_stage');
  if (!el) return;
  var rows = _pgStageDefs.length ? _pgStageDefs.map(function(s) {
    var adef = _pgAreaDefs.find(function(a) { return a.area_code === s.area_code; });
    var areaLabel = adef ? escapeHtml(adef.area_name) : escapeHtml(s.area_code || '—');
    return '<tr data-search="' + escapeHtml(((s.stage_code || '') + ' ' + (s.stage_name || '')).toLowerCase()) + '" style="border-bottom:1px solid var(--color-border-subtle,rgba(255,255,255,0.04))">' +
      '<td style="padding:5px 6px;font-family:var(--font-mono,monospace);font-size:calc(11px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(s.stage_code) + '</td>' +
      '<td style="padding:5px 6px;font-size:calc(12px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(s.stage_name) + '</td>' +
      '<td style="padding:5px 6px;font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#6B7280)">' + areaLabel + '</td>' +
      '<td style="padding:5px 6px;text-align:right;white-space:nowrap">' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictOpenStageEditor', s.stage_code) + ' style="margin-right:4px">' + t('编辑') + '</button>' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictDeleteStage', s.stage_code) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('删除') + '</button></td>' +
    '</tr>';
  }).join('') : '<tr><td colspan="4">' + _pgDictEmptyMsg(t('暂无工段，点击右上角「＋ 新增工段」添加')) + '</td></tr>';

  el.innerHTML = _pgDictPanelShell({
    title: t('工段列表'), count: _pgStageDefs.length,
    search: '<input class="form-input" ' + gwAction.on('input', 'pg.dictTabSearch', 'pgDictPanel_stage') + ' placeholder="' + escapeHtml(t('检索工段（编码 / 名称）')) + '" style="width:160px;font-size:calc(11px * var(--font-scale));height:28px;padding-top:3px;padding-bottom:3px">',
    actions: _pgDictAddBtn('openStage', t('新增工段')),
    body:
      '<table style="width:100%;border-collapse:collapse">' +
        '<thead style="' + _PG_DICT_THEAD_STICKY + '"><tr style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' +
          '<th style="text-align:left;padding:6px 6px">' + t('编码') + '</th><th style="text-align:left;padding:6px 6px">' + t('名称') + '</th>' +
          '<th style="text-align:left;padding:6px 6px">' + t('归属区域') + '</th><th></th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table>'
  });
}

// #一致性：工段 新增/编辑共用弹窗。归属区域下拉由 _pgAreaDefs 现算。
var _pgStageEditCode = null;
window.pgDictOpenStageEditor = function(code) {
  var entry = null;
  if (code) {
    entry = _pgStageDefs.find(function(s){ return s.stage_code === code; });
    if (!entry) { showToast(t('未找到该工段'), 'error'); return; }
  }
  _pgStageEditCode = code || null;
  var isEdit = !!entry;
  var curArea = isEdit ? (entry.area_code || '') : '';
  var areaOpts = '<option value="">' + t('— 不限 —') + '</option>' + _pgAreaDefs.map(function(a) {
    return '<option value="' + escapeHtml(a.area_code) + '"' + (a.area_code === curArea ? ' selected' : '') + '>' + escapeHtml(a.area_name) + '</option>';
  }).join('');
  var codeBlock = isEdit
    ? _pgDictLabel(t('编码（不可修改）')) + '<input class="form-input" value="' + escapeHtml(entry.stage_code) + '" readonly style="font-size:calc(11px * var(--font-scale));background:var(--color-bg-subtle,rgba(255,255,255,0.04));cursor:not-allowed">'
    : _pgDictCodeInput('pgDictStageCode', 'STG_', _pgStageDefs.map(function(s){ return s.stage_code; }));
  var body =
    '<div style="display:flex;gap:8px;margin-bottom:8px">' +
      '<div style="flex:1">' + codeBlock + '</div>' +
      '<div style="flex:1">' + _pgDictLabel(t('名称 *')) + '<input class="form-input" id="pgDictStageName" placeholder="' + t('进料工段') + '" value="' + escapeHtml(isEdit ? entry.stage_name : '') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
    '</div>' +
    '<div style="margin-bottom:6px">' + _pgDictLabel(t('归属区域')) +
      '<select class="form-select" id="pgDictStageArea" style="font-size:calc(11px * var(--font-scale))">' + areaOpts + '</select>' +
    '</div>';
  showModal(isEdit ? (t('编辑工段 · ') + escapeHtml(entry.stage_name)) : t('新增工段'), body,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('pg.dictSaveStageEditor') + '>' + (isEdit ? t('保存修改') : t('添加')) + '</button>');
};
window.pgDictSaveStageEditor = async function() {
  var isEdit = !!_pgStageEditCode;
  var code = isEdit ? _pgStageEditCode : (((document.getElementById('pgDictStageCode') || {}).value || '').trim().toUpperCase());
  var name = (((document.getElementById('pgDictStageName') || {}).value || '').trim());
  var area = (((document.getElementById('pgDictStageArea') || {}).value || '')) || null;
  if (!code || !name) { showToast(t('编码和名称不能为空'), 'error'); return; }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.graph.upsertStageDef({ stage_code: code, stage_name: name, area_code: area }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal();
  _pgStageEditCode = null;
  showToast(isEdit ? t('工段已更新') : t('工段已添加'), 'success');
  await _pgLoadAreaStageDefs();
  _pgDictRenderStagePanel();
};

window.pgDictDeleteStage = function(code) {
  showConfirmModal(t('确认删除工段「') + code + '」？', async function() {
    var token = await _pgRequestEditToken();
    if (!token) return;
    var res = await window.api.graph.deleteStageDef(code, token);
    if (!res || res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    showToast(t('已删除'), 'success');
    await _pgLoadAreaStageDefs();
    _pgDictRenderStagePanel();
  }, true);
};

// ── Tab：原料 ────────────────────────────────────────────────────────────────

async function _pgDictLoadRaw() {
  try {
    var r = await window.api.process.listRawMaterialCatalog(false);
    _pgDictRawList = Array.isArray(r) ? r : ((r && r.data) ? r.data : []);
  } catch (e) { _pgDictRawList = []; }
  _pgDictExpandedRawId = null;
  _pgDictRenderRawPanel();
}

function _pgDictRenderRawPanel() {
  var el = document.getElementById('pgDictPanel_raw');
  if (!el) return;
  var rows = _pgDictRawList.length ? _pgDictRawList.map(function(m) {
    return '<tbody data-search="' + escapeHtml(((m.material_code || '') + ' ' + (m.material_name || '')).toLowerCase()) + '">' +
      '<tr style="border-bottom:1px solid var(--color-border-subtle,rgba(255,255,255,0.04))">' +
        '<td style="padding:5px 6px;font-family:var(--font-mono,monospace);font-size:calc(11px * var(--font-scale));color:var(--color-text-primary,#DDE3EC);max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(m.material_code) + '</td>' +
        '<td style="padding:5px 6px;font-size:calc(12px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(m.material_name) + '</td>' +
        '<td style="padding:5px 6px;text-align:right;white-space:nowrap">' +
          '<button class="btn btn-outline btn-xs" id="pgDictRawExpBtn_' + m.id + '" ' + gwAction('pg.dictToggleRawMetrics', m.id) + ' style="margin-right:3px">' + t('▶ 指标') + '</button>' +
          '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictOpenRawEditor', m.id) + ' style="margin-right:3px">' + t('编辑') + '</button>' +
          '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictDeleteRaw', m.id) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('删除') + '</button>' +
        '</td>' +
      '</tr>' +
      '<tr id="pgDictRawExp_' + m.id + '" style="display:none"><td colspan="3" style="padding:0;background:var(--color-bg-base,#12151C)">' +
        '<div id="pgDictRawExpContent_' + m.id + '" style="padding:8px 12px"></div>' +
      '</td></tr>' +
    '</tbody>';
  }).join('') : '<tbody><tr><td colspan="3">' + _pgDictEmptyMsg(t('暂无原料，点击右上角「＋ 新增原料」添加')) + '</td></tr></tbody>';

  el.innerHTML = _pgDictPanelShell({
    title: t('原料目录'), count: _pgDictRawList.length,
    search: '<input class="form-input" ' + gwAction.on('input', 'pg.dictTabSearch', 'pgDictPanel_raw') + ' placeholder="' + escapeHtml(t('检索原料（编码 / 名称）')) + '" style="width:160px;font-size:calc(11px * var(--font-scale));height:28px;padding-top:3px;padding-bottom:3px">',
    actions: _pgDictAddBtn('openRaw', t('新增原料')),
    body:
      '<table style="width:100%;border-collapse:collapse">' +
        '<thead style="' + _PG_DICT_THEAD_STICKY + '"><tr style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' +
          '<th style="text-align:left;padding:6px 6px">' + t('编码') + '</th><th style="text-align:left;padding:6px 6px">' + t('名称') + '</th><th></th>' +
        '</tr></thead>' + rows + '</table>'
  });
}

// #一致性：原料 新增/编辑共用弹窗。编辑按 id 走 updateRawMaterialCatalog（编码锁定）。
var _pgRawEditId = null;
window.pgDictOpenRawEditor = function(id) {
  var entry = null;
  if (id != null) {
    entry = _pgDictRawList.find(function(m){ return m.id === id; });
    if (!entry) { showToast(t('未找到该原料'), 'error'); return; }
  }
  _pgRawEditId = (id != null) ? id : null;
  var isEdit = !!entry;
  var codeBlock = isEdit
    ? _pgDictLabel(t('编码（不可修改）')) + '<input class="form-input" value="' + escapeHtml(entry.material_code) + '" readonly style="font-size:calc(11px * var(--font-scale));background:var(--color-bg-subtle,rgba(255,255,255,0.04));cursor:not-allowed">'
    : _pgDictCodeInput('pgDictRawCode', 'RM_', _pgDictRawList.map(function(m){ return m.material_code; }));
  var body =
    '<div style="display:flex;gap:8px;margin-bottom:8px">' +
      '<div style="flex:1">' + codeBlock + '</div>' +
      '<div style="flex:1">' + _pgDictLabel(t('名称 *')) + '<input class="form-input" id="pgDictRawName" placeholder="' + t('乙烯') + '" value="' + escapeHtml(isEdit ? entry.material_name : '') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
    '</div>' +
    '<div style="display:flex;gap:8px;margin-bottom:6px">' +
      '<div style="flex:1">' + _pgDictLabel(t('类别')) + '<input class="form-input" id="pgDictRawCat" placeholder="' + t('基础化工原料') + '" value="' + escapeHtml(isEdit ? (entry.material_category || '') : '') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
      '<div style="flex:1">' + _pgDictLabel(t('计量单位')) + window.unitSelectHtml('pgDictRawUnit', (isEdit ? (entry.default_unit || '') : ''), 'style="font-size:calc(11px * var(--font-scale));width:100%"') + '</div>' +
    '</div>';
  showModal(isEdit ? (t('编辑原料 · ') + escapeHtml(entry.material_name)) : t('新增原料'), body,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('pg.dictSaveRawEditor') + '>' + (isEdit ? t('保存修改') : t('添加')) + '</button>');
};
window.pgDictSaveRawEditor = async function() {
  var isEdit = (_pgRawEditId != null);
  var name = (((document.getElementById('pgDictRawName') || {}).value || '').trim());
  var cat  = (((document.getElementById('pgDictRawCat')  || {}).value || '').trim()) || null;
  var unit = (((document.getElementById('pgDictRawUnit') || {}).value || '').trim()) || null;
  var data = { material_name: name, material_category: cat, default_unit: unit };
  if (!name) { showToast(t('名称不能为空'), 'error'); return; }
  try {
    var res;
    if (isEdit) {
      res = await window.api.process.updateRawMaterialCatalog(_pgRawEditId, data);
    } else {
      var code = (((document.getElementById('pgDictRawCode') || {}).value || '').trim());
      if (!code) { showToast(t('编码不能为空'), 'error'); return; }
      data.material_code = code;
      res = await window.api.process.createRawMaterialCatalog(data);
    }
    if (res && res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    closeModal();
    _pgRawEditId = null;
    showToast(isEdit ? t('原料已更新') : t('原料已添加'), 'success');
    await _pgDictLoadRaw();
  } catch (e) { showToast(t('保存失败：') + (e.message || ''), 'error'); }
};

window.pgDictDeleteRaw = function(id) {
  showConfirmModal(t('确认删除该原料？其所有检验指标也将删除。'), async function() {
    try {
      await window.api.process.deleteRawMaterialCatalog(id);
      showToast(t('已删除'), 'success');
      await _pgDictLoadRaw();
    } catch (e) { showToast(t('删除失败：') + (e.message || ''), 'error'); }
  }, true);
};

window.pgDictToggleRawMetrics = async function(id) {
  var expRow = document.getElementById('pgDictRawExp_' + id);
  var btn    = document.getElementById('pgDictRawExpBtn_' + id);
  if (!expRow) return;
  var isOpen = expRow.style.display !== 'none';
  if (isOpen) {
    expRow.style.display = 'none';
    if (btn) btn.textContent = t('▶ 指标');
    _pgDictExpandedRawId = null;
    return;
  }
  if (_pgDictExpandedRawId !== null) {
    var prev = document.getElementById('pgDictRawExp_' + _pgDictExpandedRawId);
    if (prev) prev.style.display = 'none';
    var prevBtn = document.getElementById('pgDictRawExpBtn_' + _pgDictExpandedRawId);
    if (prevBtn) prevBtn.textContent = t('▶ 指标');
  }
  _pgDictExpandedRawId = id;
  expRow.style.display = '';
  if (btn) btn.textContent = t('▼ 指标');
  var contentEl = document.getElementById('pgDictRawExpContent_' + id);
  if (contentEl) contentEl.innerHTML = '<span style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + t('加载中…') + '</span>';
  try {
    var r = await window.api.process.listCatalogMetrics(id);
    var metrics = Array.isArray(r) ? r : ((r && r.data) ? r.data : []);
    _pgDictRenderRawMetrics(id, metrics);
  } catch (e) {
    if (contentEl) contentEl.innerHTML = '<span style="color:var(--danger)">' + t('加载失败') + '</span>';
  }
};

function _pgDictRenderRawMetrics(catalogId, metrics) {
  var contentEl = document.getElementById('pgDictRawExpContent_' + catalogId);
  if (!contentEl) return;
  var mRows = metrics.length ? metrics.map(function(m) {
    return '<tr style="border-bottom:1px solid var(--color-border-subtle,rgba(255,255,255,0.04))">' +
      '<td style="padding:3px 5px;font-family:var(--font-mono,monospace);font-size:calc(10px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(m.field_code) + '</td>' +
      '<td style="padding:3px 5px;font-size:calc(11px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(m.field_name) + '</td>' +
      '<td style="padding:3px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#6B7280)">' + escapeHtml(m.unit || '—') + '</td>' +
      '<td style="padding:3px 5px;text-align:right"><button class="btn btn-outline btn-xs" ' + gwAction('pg.dictDeleteRawMetric', m.id, catalogId) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('删除') + '</button></td>' +
    '</tr>';
  }).join('') : '<tr><td colspan="4" style="padding:6px;font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + t('暂无检验指标') + '</td></tr>';

  contentEl.innerHTML =
    '<div style="font-size:calc(11px * var(--font-scale));font-weight:600;color:var(--color-text-secondary,#6B7280);margin-bottom:5px">' + t('检验指标') + '</div>' +
    '<table style="width:100%;border-collapse:collapse;margin-bottom:6px">' +
      '<thead><tr style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' +
        '<th style="text-align:left;padding:3px 5px">' + t('编码') + '</th><th style="text-align:left;padding:3px 5px">' + t('名称') + '</th><th style="text-align:left;padding:3px 5px">' + t('单位') + '</th><th></th>' +
      '</tr></thead><tbody>' + mRows + '</tbody></table>' +
    '<div style="display:flex;gap:4px">' +
      (function(){ var _rmAuto = (typeof window.genSequentialCode === 'function') ? window.genSequentialCode('RM_C' + catalogId + '_', metrics.map(function(m){return m.field_code;})) : ('RM_C' + catalogId + '_001'); return '<input class="form-input" id="pgDictRMC_' + catalogId + '" value="' + escapeHtml(_rmAuto) + '" data-auto-code="' + escapeHtml(_rmAuto) + '" data-existing="' + escapeHtml(metrics.map(function(m){return m.field_code;}).join(',')) + '" title="' + t('按名称自动生成编码，可直接修改') + '" style="flex:1;font-family:var(--font-mono);font-size:calc(11px * var(--font-scale))">'; })() +
      '<input class="form-input" id="pgDictRMN_' + catalogId + '" placeholder="' + t('名称*') + '" ' + gwAction.on('input', 'pg.recodeByName', 'pgDictRMC_' + catalogId, 'RM_C' + catalogId + '_') + ' style="flex:1;font-size:calc(11px * var(--font-scale))">' +
      window.unitSelectHtml('pgDictRMU_' + catalogId, '', 'style="width:90px;font-size:calc(11px * var(--font-scale))"') +
      '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictAddRawMetric', catalogId) + ' style="white-space:nowrap">＋</button>' +
    '</div>';
}

window.pgDictAddRawMetric = async function(catalogId) {
  var code = ((document.getElementById('pgDictRMC_' + catalogId) || {}).value || '').trim().toUpperCase();
  var name = ((document.getElementById('pgDictRMN_' + catalogId) || {}).value || '').trim();
  var unit = ((document.getElementById('pgDictRMU_' + catalogId) || {}).value || '').trim() || null;
  if (!code || !name) { showToast(t('字段编码和名称不能为空'), 'error'); return; }
  try {
    var res = await window.api.process.createCatalogMetric({ catalog_id: catalogId, field_code: code, field_name: name, unit: unit });
    if (res && res.ok === false) { showToast(t('添加失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    showToast(t('指标已添加'), 'success');
    var r2 = await window.api.process.listCatalogMetrics(catalogId);
    _pgDictRenderRawMetrics(catalogId, Array.isArray(r2) ? r2 : ((r2 && r2.data) ? r2.data : []));
  } catch (e) { showToast(t('添加失败：') + (e.message || ''), 'error'); }
};

window.pgDictDeleteRawMetric = function(id, catalogId) {
  showConfirmModal(t('确认删除该检验指标？'), async function() {
    try {
      await window.api.process.deleteCatalogMetric(id);
      showToast(t('已删除'), 'success');
      var r2 = await window.api.process.listCatalogMetrics(catalogId);
      _pgDictRenderRawMetrics(catalogId, Array.isArray(r2) ? r2 : ((r2 && r2.data) ? r2.data : []));
    } catch (e) { showToast(t('删除失败：') + (e.message || ''), 'error'); }
  }, true);
};

// ── Tab：产品/中产 ────────────────────────────────────────────────────────────

async function _pgDictLoadProducts() {
  try {
    var r = await window.api.graph.listProductDefs();
    _pgDictProductList = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
  } catch (e) { _pgDictProductList = []; }
  _pgDictExpandedProductId = null;
  _pgDictRenderProductPanel();
}

function _pgDictRenderProductPanel() {
  var el = document.getElementById('pgDictPanel_product');
  if (!el) return;
  var TYPE_LABEL = { product: '产品', intermediate: '中间产物' };
  var rows = _pgDictProductList.length ? _pgDictProductList.map(function(p) {
    return '<tbody data-search="' + escapeHtml(((p.product_code || '') + ' ' + (p.product_name || '')).toLowerCase()) + '">' +
      '<tr style="border-bottom:1px solid var(--color-border-subtle,rgba(255,255,255,0.04))">' +
        '<td style="padding:5px 6px;font-family:var(--font-mono,monospace);font-size:calc(11px * var(--font-scale));color:var(--color-text-primary,#DDE3EC);max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(p.product_code) + '</td>' +
        '<td style="padding:5px 6px;font-size:calc(12px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(p.product_name) + '</td>' +
        '<td style="padding:5px 6px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#6B7280)">' + escapeHtml(t(TYPE_LABEL[p.product_type]) || p.product_type) + '</td>' +
        '<td style="padding:5px 6px;text-align:right;white-space:nowrap">' +
          '<button class="btn btn-outline btn-xs" id="pgDictProdExpBtn_' + p.id + '" ' + gwAction('pg.dictToggleProductMetrics', p.id) + ' style="margin-right:3px">' + t('▶ 指标') + '</button>' +
          '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictOpenProductEditor', p.product_code) + ' style="margin-right:3px">' + t('编辑') + '</button>' +
          '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictDeleteProduct', p.product_code) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('删除') + '</button>' +
        '</td>' +
      '</tr>' +
      '<tr id="pgDictProdExp_' + p.id + '" style="display:none"><td colspan="4" style="padding:0;background:var(--color-bg-base,#12151C)">' +
        '<div id="pgDictProdExpContent_' + p.id + '" style="padding:8px 12px"></div>' +
      '</td></tr>' +
    '</tbody>';
  }).join('') : '<tbody><tr><td colspan="4">' + _pgDictEmptyMsg(t('暂无记录，点击右上角「＋ 新增产品/中产」添加')) + '</td></tr></tbody>';

  el.innerHTML = _pgDictPanelShell({
    title: t('产品 / 中间产物目录'), count: _pgDictProductList.length,
    search: '<input class="form-input" ' + gwAction.on('input', 'pg.dictTabSearch', 'pgDictPanel_product') + ' placeholder="' + escapeHtml(t('检索产品（编码 / 名称）')) + '" style="width:160px;font-size:calc(11px * var(--font-scale));height:28px;padding-top:3px;padding-bottom:3px">',
    actions: _pgDictAddBtn('openProduct', t('新增产品/中产')),
    body:
      '<table style="width:100%;border-collapse:collapse">' +
        '<thead style="' + _PG_DICT_THEAD_STICKY + '"><tr style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' +
          '<th style="text-align:left;padding:6px 6px">' + t('编码') + '</th><th style="text-align:left;padding:6px 6px">' + t('名称') + '</th><th style="text-align:left;padding:6px 6px">' + t('类型') + '</th><th></th>' +
        '</tr></thead>' + rows + '</table>'
  });
}

// #一致性：产品/中产 新增/编辑共用弹窗（upsertProductDef，按 code，编辑时编码锁定）。
var _pgProductEditCode = null;
window.pgDictOpenProductEditor = function(code) {
  var entry = null;
  if (code) {
    entry = _pgDictProductList.find(function(p){ return p.product_code === code; });
    if (!entry) { showToast(t('未找到该记录'), 'error'); return; }
  }
  _pgProductEditCode = code || null;
  var isEdit = !!entry;
  var curType = isEdit ? (entry.product_type || 'product') : 'product';
  var codeBlock = isEdit
    ? _pgDictLabel(t('编码（不可修改）')) + '<input class="form-input" value="' + escapeHtml(entry.product_code) + '" readonly style="font-size:calc(11px * var(--font-scale));background:var(--color-bg-subtle,rgba(255,255,255,0.04));cursor:not-allowed">'
    : _pgDictCodeInput('pgDictProdCode', 'PROD_', _pgDictProductList.map(function(p){ return p.product_code; }));
  var body =
    '<div style="display:flex;gap:8px;margin-bottom:8px">' +
      '<div style="flex:1">' + codeBlock + '</div>' +
      '<div style="flex:1">' + _pgDictLabel(t('名称 *')) + '<input class="form-input" id="pgDictProdName" placeholder="' + t('聚乙烯') + '" value="' + escapeHtml(isEdit ? entry.product_name : '') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
    '</div>' +
    '<div style="display:flex;gap:8px;margin-bottom:6px">' +
      '<div style="flex:1">' + _pgDictLabel(t('类型')) +
        '<select class="form-select" id="pgDictProdType" style="font-size:calc(11px * var(--font-scale))">' +
          '<option value="product"' + (curType === 'product' ? ' selected' : '') + '>' + t('产品') + '</option>' +
          '<option value="intermediate"' + (curType === 'intermediate' ? ' selected' : '') + '>' + t('中间产物') + '</option>' +
        '</select></div>' +
      '<div style="flex:1">' + _pgDictLabel(t('计量单位')) + window.unitSelectHtml('pgDictProdUnit', (isEdit ? (entry.default_unit || '') : ''), 'style="font-size:calc(11px * var(--font-scale));width:100%"') + '</div>' +
    '</div>';
  showModal(isEdit ? (t('编辑产品/中产 · ') + escapeHtml(entry.product_name)) : t('新增产品/中产'), body,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('pg.dictSaveProductEditor') + '>' + (isEdit ? t('保存修改') : t('添加')) + '</button>');
};
window.pgDictSaveProductEditor = async function() {
  var isEdit = !!_pgProductEditCode;
  var code = isEdit ? _pgProductEditCode : (((document.getElementById('pgDictProdCode') || {}).value || '').trim());
  var name = (((document.getElementById('pgDictProdName') || {}).value || '').trim());
  var type = ((document.getElementById('pgDictProdType') || {}).value || 'product');
  var unit = (((document.getElementById('pgDictProdUnit') || {}).value || '').trim()) || null;
  if (!code || !name) { showToast(t('编码和名称不能为空'), 'error'); return; }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.graph.upsertProductDef({ product_code: code, product_name: name, product_type: type, default_unit: unit }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal();
  _pgProductEditCode = null;
  showToast(isEdit ? t('已更新') : t('已添加'), 'success');
  await _pgDictLoadProducts();
};

window.pgDictDeleteProduct = function(code) {
  showConfirmModal(t('确认删除「') + code + t('」？其质量指标也将删除。'), async function() {
    var token = await _pgRequestEditToken();
    if (!token) return;
    var res = await window.api.graph.deleteProductDef(code, token);
    if (!res || res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    showToast(t('已删除'), 'success');
    await _pgDictLoadProducts();
  }, true);
};

window.pgDictToggleProductMetrics = async function(id) {
  var expRow = document.getElementById('pgDictProdExp_' + id);
  var btn    = document.getElementById('pgDictProdExpBtn_' + id);
  if (!expRow) return;
  var isOpen = expRow.style.display !== 'none';
  if (isOpen) {
    expRow.style.display = 'none';
    if (btn) btn.textContent = t('▶ 指标');
    _pgDictExpandedProductId = null;
    return;
  }
  if (_pgDictExpandedProductId !== null) {
    var prev = document.getElementById('pgDictProdExp_' + _pgDictExpandedProductId);
    if (prev) prev.style.display = 'none';
    var prevBtn = document.getElementById('pgDictProdExpBtn_' + _pgDictExpandedProductId);
    if (prevBtn) prevBtn.textContent = t('▶ 指标');
  }
  _pgDictExpandedProductId = id;
  expRow.style.display = '';
  if (btn) btn.textContent = t('▼ 指标');
  var contentEl = document.getElementById('pgDictProdExpContent_' + id);
  if (contentEl) contentEl.innerHTML = '<span style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + t('加载中…') + '</span>';
  try {
    var r = await window.api.graph.listProductMetrics(id);
    var metrics = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
    _pgDictRenderProductMetrics(id, metrics);
  } catch (e) {
    if (contentEl) contentEl.innerHTML = '<span style="color:var(--danger)">' + t('加载失败') + '</span>';
  }
};

function _pgDictRenderProductMetrics(productId, metrics) {
  var contentEl = document.getElementById('pgDictProdExpContent_' + productId);
  if (!contentEl) return;
  var mRows = metrics.length ? metrics.map(function(m) {
    return '<tr style="border-bottom:1px solid var(--color-border-subtle,rgba(255,255,255,0.04))">' +
      '<td style="padding:3px 5px;font-family:var(--font-mono,monospace);font-size:calc(10px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(m.field_code) + '</td>' +
      '<td style="padding:3px 5px;font-size:calc(11px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(m.field_name) + '</td>' +
      '<td style="padding:3px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#6B7280)">' + escapeHtml(m.unit || '—') + '</td>' +
      '<td style="padding:3px 5px;text-align:right"><button class="btn btn-outline btn-xs" ' + gwAction('pg.dictDeleteProductMetric', m.id, productId) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('删除') + '</button></td>' +
    '</tr>';
  }).join('') : '<tr><td colspan="4" style="padding:6px;font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + t('暂无质量指标') + '</td></tr>';

  contentEl.innerHTML =
    '<div style="font-size:calc(11px * var(--font-scale));font-weight:600;color:var(--color-text-secondary,#6B7280);margin-bottom:5px">' + t('质量指标') + '</div>' +
    '<table style="width:100%;border-collapse:collapse;margin-bottom:6px">' +
      '<thead><tr style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' +
        '<th style="text-align:left;padding:3px 5px">' + t('编码') + '</th><th style="text-align:left;padding:3px 5px">' + t('名称') + '</th><th style="text-align:left;padding:3px 5px">' + t('单位') + '</th><th></th>' +
      '</tr></thead><tbody>' + mRows + '</tbody></table>' +
    '<div style="display:flex;gap:4px">' +
      (function(){ var _pmAuto = (typeof window.genSequentialCode === 'function') ? window.genSequentialCode('PM_P' + productId + '_', metrics.map(function(m){return m.field_code;})) : ('PM_P' + productId + '_001'); return '<input class="form-input" id="pgDictPMC_' + productId + '" value="' + escapeHtml(_pmAuto) + '" data-auto-code="' + escapeHtml(_pmAuto) + '" data-existing="' + escapeHtml(metrics.map(function(m){return m.field_code;}).join(',')) + '" title="' + t('按名称自动生成编码，可直接修改') + '" style="flex:1;font-family:var(--font-mono);font-size:calc(11px * var(--font-scale))">'; })() +
      '<input class="form-input" id="pgDictPMN_' + productId + '" placeholder="' + t('名称*') + '" ' + gwAction.on('input', 'pg.recodeByName', 'pgDictPMC_' + productId, 'PM_P' + productId + '_') + ' style="flex:1;font-size:calc(11px * var(--font-scale))">' +
      window.unitSelectHtml('pgDictPMU_' + productId, '', 'style="width:90px;font-size:calc(11px * var(--font-scale))"') +
      '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictAddProductMetric', productId) + ' style="white-space:nowrap">＋</button>' +
    '</div>';
}

window.pgDictAddProductMetric = async function(productId) {
  var code = ((document.getElementById('pgDictPMC_' + productId) || {}).value || '').trim().toUpperCase();
  var name = ((document.getElementById('pgDictPMN_' + productId) || {}).value || '').trim();
  var unit = ((document.getElementById('pgDictPMU_' + productId) || {}).value || '').trim() || null;
  if (!code || !name) { showToast(t('字段编码和名称不能为空'), 'error'); return; }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.graph.upsertProductMetric({ product_id: productId, field_code: code, field_name: name, unit: unit }, token);
  if (!res || res.ok === false) { showToast(t('添加失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(t('指标已添加'), 'success');
  var r2 = await window.api.graph.listProductMetrics(productId);
  _pgDictRenderProductMetrics(productId, (r2 && r2.data) ? r2.data : (Array.isArray(r2) ? r2 : []));
};

window.pgDictDeleteProductMetric = function(id, productId) {
  showConfirmModal(t('确认删除该质量指标？'), async function() {
    var token = await _pgRequestEditToken();
    if (!token) return;
    var res = await window.api.graph.deleteProductMetric(id, token);
    if (!res || res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    showToast(t('已删除'), 'success');
    var r2 = await window.api.graph.listProductMetrics(productId);
    _pgDictRenderProductMetrics(productId, (r2 && r2.data) ? r2.data : (Array.isArray(r2) ? r2 : []));
  }, true);
};

// ── Tab：字段字典 ────────────────────────────────────────────────────────────

async function _pgDictLoadFields() {
  try {
    // #38-A：字段字典跟随当前选中工艺（含未分类字段），不再全局平铺
    var r = await window.api.dict.listFields(undefined, _pgCurrentProcessCode || undefined);
    _pgDictFieldList = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
  } catch (e) { _pgDictFieldList = []; }
  // H4：加载经济系数（静默失败，表尚未创建时兼容）
  try {
    var er = await window.api.economics.list();
    _pgDictEconomicsMap = {};
    var econRows = (er && er.data) ? er.data : (Array.isArray(er) ? er : []);
    econRows.forEach(function(e) { _pgDictEconomicsMap[e.field_code] = e; });
  } catch (_ee) { _pgDictEconomicsMap = {}; }
  _pgDictRenderFieldPanel();
}

// 一.1：字段字典快速检索——按 data-fsearch 子串过滤行，纯 DOM toggle（保持输入框焦点）
window._pgDictFilterFields = function(term) {
  var q = (term || '').trim().toLowerCase();
  var panel = document.getElementById('pgDictPanel_field');
  if (!panel) return;
  var rows = panel.querySelectorAll('tr[data-fsearch]');
  for (var i = 0; i < rows.length; i++) {
    var hit = !q || (rows[i].getAttribute('data-fsearch') || '').indexOf(q) >= 0;
    rows[i].style.display = hit ? '' : 'none';
  }
};
// 通用 Tab 检索——按 data-search 子串过滤 tr/tbody（区域/工段/原料/产品/设备类目/物性关联式）
window._pgDictTabSearch = function(panelId, term) {
  var q = (term || '').trim().toLowerCase();
  var panel = document.getElementById(panelId);
  if (!panel) return;
  var els = panel.querySelectorAll('tr[data-search],tbody[data-search]');
  for (var i = 0; i < els.length; i++) {
    var hit = !q || (els[i].getAttribute('data-search') || '').indexOf(q) >= 0;
    els[i].style.display = hit ? '' : 'none';
  }
};
// 单位 Tab chip 检索
window._pgDictUnitSearch = function(term) {
  var q = (term || '').trim().toLowerCase();
  var panel = document.getElementById('pgDictPanel_unit');
  if (!panel) return;
  var groups = panel.querySelectorAll('[data-unit-group]');
  for (var i = 0; i < groups.length; i++) {
    var chips = groups[i].querySelectorAll('[data-search]');
    var anyVisible = false;
    for (var j = 0; j < chips.length; j++) {
      var hit = !q || (chips[j].getAttribute('data-search') || '').indexOf(q) >= 0;
      chips[j].style.display = hit ? '' : 'none';
      if (hit) anyVisible = true;
    }
    groups[i].style.display = (anyVisible || !q) ? '' : 'none';
  }
};

function _pgDictRenderFieldPanel() {
  var el = document.getElementById('pgDictPanel_field');
  if (!el) return;
  var CAT_LABEL = { process: '工艺参数', raw_material: '原料质量', intermediate: '中间产出', product: '产品质量' };
  var rows = _pgDictFieldList.length ? _pgDictFieldList.map(function(f) {
    // P6-2：单调约束已配置目标数（用于徽标显示）
    var monoCount = 0;
    if (f.monotonic_json) { try { monoCount = Object.keys(JSON.parse(f.monotonic_json) || {}).length; } catch (e) { monoCount = 0; } }
    // #38：别名 / 派生字段 内联展示（此前表单可填但列表完全不显示 → 填了「消失」）
    var aliasInline = '';
    if (f.aliases_json) { try { var _al = JSON.parse(f.aliases_json); if (Array.isArray(_al) && _al.length) aliasInline = _al.join(', '); } catch (_ae) {} }
    var isLabelCat = (f.field_category === 'product' || f.field_category === 'intermediate');
    var lagVal = f.lag_minutes || 0;
    var ecRow = _pgDictEconomicsMap[f.field_code];
    // 只读状态徽标（配置统一在「编辑」弹窗里改，列表只展示当前状态，消除列表↔表单不一致）
    var badge = function(txt, on, title) {
      return '<span title="' + escapeHtml(title || '') + '" style="display:inline-block;padding:1px 5px;border-radius:3px;font-size:calc(9px * var(--font-scale));' +
        (on ? 'color:var(--primary,#3B82F6);border:1px solid var(--primary,#3B82F6)' : 'color:var(--color-text-muted,#5C6A7F);border:1px solid var(--color-border-subtle,rgba(255,255,255,0.08))') + '">' + txt + '</span>';
    };
    return '<tr data-fsearch="' + escapeHtml(((f.field_code || '') + ' ' + (f.field_name || '') + ' ' + aliasInline).toLowerCase()) + '" style="border-bottom:1px solid var(--color-border-subtle,rgba(255,255,255,0.04))">' +
      '<td style="padding:4px 5px;font-family:var(--font-mono,monospace);font-size:calc(10px * var(--font-scale));color:var(--color-text-primary,#DDE3EC);max-width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + escapeHtml(f.field_code) + '">' + escapeHtml(f.field_code) + '</td>' +
      '<td style="padding:4px 5px;font-size:calc(11px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(f.field_name) +
        (f.is_computed ? ' <span title="' + t('派生字段（值由计算表达式得出，不可手动录入）') + '" style="display:inline-block;padding:0 4px;border-radius:3px;font-size:calc(8px * var(--font-scale));color:var(--warning,#F59E0B);border:1px solid var(--warning,#F59E0B)">fx</span>' : '') +
        (aliasInline ? '<div style="font-size:calc(9px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + escapeHtml(aliasInline) + '">' + t('别名：') + escapeHtml(aliasInline) + '</div>' : '') +
      '</td>' +
      '<td style="padding:4px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#6B7280);white-space:nowrap">' + escapeHtml(f.unit || '—') + '</td>' +
      '<td style="padding:4px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#6B7280);white-space:nowrap">' + escapeHtml(t(CAT_LABEL[f.field_category]) || f.field_category || '—') + '</td>' +
      '<td style="padding:4px 5px;font-size:calc(9px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);white-space:nowrap">' +
        (f.precision_abs != null ? '±' + f.precision_abs : '') +
        (f.test_method ? '<br>' + escapeHtml(f.test_method.slice(0, 12)) : '') + '</td>' +
      '<td style="padding:4px 5px;text-align:center">' + badge(f.is_steady_key ? '✓' : '—', !!f.is_steady_key, t('参与稳态窗判定的关键字段（数据导入中心识别稳态时使用）')) + '</td>' +
      '<td style="padding:4px 5px;text-align:center">' + badge(monoCount ? t('单调·{n}', { n: monoCount }) : '—', !!monoCount, t('单调影响：本特征对预测目标的单调方向约束')) + '</td>' +
      '<td style="padding:4px 5px;text-align:center">' + (isLabelCat ? badge(lagVal > 0 ? lagVal + 'min' : '—', lagVal > 0, t('时滞：该质量指标对应多少分钟前的工艺状态')) : '<span style="color:var(--color-text-muted,#5C6A7F);font-size:calc(10px * var(--font-scale))">—</span>') + '</td>' +
      '<td style="padding:4px 5px;text-align:center">' +
        badge(ecRow ? ('¥' + (ecRow.value >= 0 ? '+' : '') + ecRow.value) : '¥—', !!ecRow, ecRow ? (t('经济系数：') + ecRow.value + ' ' + (ecRow.currency || 'CNY')) : t('尚未配置经济系数（仅本地可见，不出境）')) +
        (ecRow ? ('<div style="font-size:calc(8px * var(--font-scale));margin-top:2px;color:var(--color-text-muted,#5C6A7F)">' +
          (ecRow.note && ecRow.note.startsWith('auto:') ? t('自动估算') : t('专家修正')) + '</div>') : '') +
      '</td>' +
      '<td style="padding:4px 5px;text-align:right;white-space:nowrap">' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictOpenFieldEditor', f.field_code) + ' style="margin-right:4px">' + t('编辑') + '</button>' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictDeleteField', f.field_code) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('删除') + '</button>' +
      '</td>' +
    '</tr>';
  }).join('') : _pgDictEmptyMsg(t('暂无字段，点击右上角「＋ 新增字段」添加'));

  // #38：新增/编辑共用同一套完整字段编辑器（弹窗），列表不再内联半套表单，消除「列表↔表单不一致」
  el.innerHTML = _pgDictPanelShell({
    title: t('字段字典'), count: _pgDictFieldList.length,
    search: '<input id="pgDictFieldSearch" class="form-input" ' + gwAction.on('input', 'pg.dictFilterFields') + ' placeholder="' + escapeHtml(t('检索字段（编码 / 名称 / 别名）')) + '" style="width:180px;font-size:calc(11px * var(--font-scale));height:28px;padding-top:3px;padding-bottom:3px">',
    actions: (_pgCurrentProcessCode
      ? '<button class="btn btn-outline btn-sm" id="pgDictDeriveEconBtn" ' + gwAction('pg.dictDeriveEconomics') + ' style="margin-right:4px" title="' + escapeHtml(t('调用 ML 自动推导各字段边际经济系数，不覆盖专家修正行')) + '">' + icon('zap', { size: 12 }) + ' ' + t('一键推导') + '</button>'
      : '') + _pgDictAddBtn('openField', t('新增字段')),
    body:
      '<table style="min-width:900px;width:100%;border-collapse:collapse">' +
        '<thead style="' + _PG_DICT_THEAD_STICKY + '">' +
          '<tr style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' +
            '<th style="text-align:left;padding:6px 5px">' + t('编码') + '</th><th style="text-align:left;padding:6px 5px">' + t('名称') + '</th>' +
            '<th style="text-align:left;padding:6px 5px">' + t('单位') + '</th><th style="text-align:left;padding:6px 5px">' + t('分类') + '</th>' +
            '<th style="text-align:left;padding:6px 5px" title="' + t('精度/检测方法') + '">' + t('精度/方法') + '</th>' +
            '<th style="text-align:center;padding:6px 5px" title="' + t('参与稳态窗判定的关键字段（数据导入中心识别稳态时使用）') + '">' + t('稳态') + '</th>' +
            '<th style="text-align:center;padding:6px 5px" title="' + t('单调影响：本特征对预测目标的单调方向约束') + '">' + t('单调') + '</th>' +
            '<th style="text-align:center;padding:6px 5px" title="' + t('时滞：该质量指标对应多少分钟前的工艺状态，仅产品/中间产物可配') + '">' + t('滞时') + '</th>' +
            '<th style="text-align:center;padding:6px 5px" title="' + t('经济系数：每单位变化的经济影响，C 级商业机密，永不出境') + '">' + t('¥系数') + '</th><th></th>' +
          '</tr>' +
        '</thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table>'
  }) +
    '<div style="font-size:calc(9px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:6px;line-height:1.5;flex-shrink:0">' +
      t('提示：稳态 / 单调 / 滞时 / 经济系数 等高级配置已并入新增与编辑弹窗，可一次配齐；列表中以徽标只读展示当前状态，点「编辑」修改。') + '</div>';
}

// item 5：把选中的常用表达式模板填入 compute_expr 输入框，并自动勾选「派生字段」
window._pgFillComputeExpr = function(tpl) {
  if (!tpl) return;
  var inp = document.getElementById('pgDictFldComputeExpr');
  if (inp) { inp.value = tpl; inp.focus(); }
  var chk = document.getElementById('pgDictFldIsComputed');
  if (chk) chk.checked = true;
};

// ── #38：统一字段编辑器（新增 / 编辑 共用一套完整属性，含 稳态/单调/滞时/经济系数 一次配齐）──
// 设计：列表 = 纯展示 + [编辑][删除]；本编辑器承担全部「定义类 + 配置类」属性的录入，
// 彻底消除「列表里看得到、新增表单里设不了」与「表单里能填、列表里看不见」两类不一致。
var _pgFieldEditCode = null;  // null=新增；非空=正在编辑的 field_code（编码锁定，工艺隔离红线）

function _pgDictFieldFormHtml(entry) {
  var isEdit = !!entry;
  var e = entry || {};
  var existingCodes = _pgDictFieldList.map(function(f){ return f.field_code; });
  var aliasStr = '';
  if (e.aliases_json) { try { var a = JSON.parse(e.aliases_json); if (Array.isArray(a)) aliasStr = a.join(', '); } catch (_x) {} }
  var ec = isEdit ? (_pgDictEconomicsMap[e.field_code] || null) : null;
  // 一致性：从节点配置弹窗「新建并绑定」打开时，按节点类型锁定分类（物料口/产品口/采样点）
  var lockCat = (!isEdit && _pgFieldEditorBindCtx && _pgFieldEditorBindCtx.lockCategory) ? _pgFieldEditorBindCtx.lockCategory : null;
  var cat = lockCat || e.field_category || 'process';
  var isLabel = (cat === 'product' || cat === 'intermediate');
  function catOpt(v, label) { return '<option value="' + v + '"' + (cat === v ? ' selected' : '') + '>' + t(label) + '</option>'; }
  var sumStyle = 'font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#6B7280);cursor:pointer;user-select:none';

  var codeBlock = isEdit
    ? _pgDictLabel(t('编码（不可修改）')) + '<input class="form-input" id="pgDictFldCode" value="' + escapeHtml(e.field_code) + '" readonly style="font-size:calc(11px * var(--font-scale));background:var(--color-bg-subtle,rgba(255,255,255,0.04));cursor:not-allowed">'
    : _pgDictCodeInput('pgDictFldCode', 'FIELD_', existingCodes);
  var nameOnInput = isEdit ? '' : ' ' + gwAction.on('input', 'pg.recodeByName', 'pgDictFldCode', 'FIELD_') + '';

  return '' +
    '<div style="display:flex;gap:6px;margin-bottom:6px">' +
      '<div style="flex:1">' + codeBlock + '</div>' +
      '<div style="flex:1">' + _pgDictLabel(t('名称 *')) + '<input class="form-input" id="pgDictFldName" placeholder="' + t('入口温度') + '" value="' + escapeHtml(e.field_name || '') + '"' + nameOnInput + ' style="font-size:calc(11px * var(--font-scale))"></div>' +
    '</div>' +
    '<div style="display:flex;gap:6px;margin-bottom:6px;align-items:flex-end">' +
      '<div style="flex:1">' + _pgDictLabel(t('单位')) + window.unitSelectHtml('pgDictFldUnit', (e.unit || ''), 'style="font-size:calc(11px * var(--font-scale));width:100%"') + '</div>' +
      '<div style="flex:1">' + _pgDictLabel(t('分类') + (lockCat ? t('（按节点类型自动）') : '')) +
        '<select class="form-select" id="pgDictFldCat" ' + gwAction.on('change', 'pg.feToggleCatSections') + '' + (lockCat ? ' disabled' : '') + ' style="font-size:calc(11px * var(--font-scale))">' +
          catOpt('process', t('工艺参数')) + catOpt('raw_material', t('原料质量')) +
          catOpt('intermediate', t('中间产出')) + catOpt('product', t('产品质量')) +
        '</select>' +
        (lockCat ? '<input type="hidden" id="pgDictFldCatHidden" value="' + escapeHtml(lockCat) + '">' : '') +
      '</div>' +
    '</div>' +
    '<div style="display:flex;gap:6px;margin-bottom:6px;align-items:flex-end">' +
      '<div style="flex:1">' + _pgDictLabel(t('绝对精度（可选）')) +
        '<input class="form-input" id="pgDictFldPrecision" type="number" step="any" min="0" placeholder="' + t('如 0.5') + '" value="' + (e.precision_abs != null ? e.precision_abs : '') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
      '<div style="flex:2">' + _pgDictLabel(t('检测标准（可选，可下拉选常用国标或自行输入）')) +
        '<input class="form-input" id="pgDictFldMethod" list="pgDictMethodList" placeholder="' + t('如 GB/T 8929') + '" value="' + escapeHtml(e.test_method || '') + '" style="font-size:calc(11px * var(--font-scale))">' +
        '<datalist id="pgDictMethodList">' +
          ['GB/T 8929', 'GB/T 384', 'GB/T 268', 'GB/T 2541', 'GB/T 2001', 'GB/T 2007', 'GB/T 3536', 'GB/T 4929', 'SH/T 0246', 'SH/T 0604', 'ASTM D2638', 'ASTM D5004', 'ASTM D6791']
            .map(function(s){ return '<option value="' + s + '">'; }).join('') +
        '</datalist></div>' +
    '</div>' +
    '<div style="margin-bottom:6px">' + _pgDictLabel(t('别名（可选，逗号分隔）')) +
      '<input class="form-input" id="pgDictFldAliases" placeholder="' + t('如 TIC-1101, 顶温') + '" value="' + escapeHtml(aliasStr) + '" style="font-size:calc(11px * var(--font-scale));width:100%;box-sizing:border-box"></div>' +
    // 安全区间 + 敏感度（与节点弹窗「新建并绑定」一致；安全区间供规则引擎/越限判定，敏感度供脱敏分级）
    '<div style="display:flex;gap:6px;margin-bottom:6px;align-items:flex-end">' +
      '<div style="flex:1">' + _pgDictLabel(t('安全下界（可选）')) +
        '<input class="form-input" id="pgDictFldSafeMin" type="number" step="any" placeholder="—" value="' + (e.safe_range_min != null ? e.safe_range_min : '') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
      '<div style="flex:1">' + _pgDictLabel(t('安全上界（可选）')) +
        '<input class="form-input" id="pgDictFldSafeMax" type="number" step="any" placeholder="—" value="' + (e.safe_range_max != null ? e.safe_range_max : '') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
      '<div style="flex:1">' + _pgDictLabel(t('敏感度')) +
        '<select class="form-select" id="pgDictFldSens" style="font-size:calc(11px * var(--font-scale))">' +
          [['low', t('低')], ['medium', t('中')], ['high', t('高')], ['critical', t('极敏感')]].map(function(p) {
            return '<option value="' + p[0] + '"' + ((e.sensitivity_level || 'medium') === p[0] ? ' selected' : '') + '>' + t(p[1]) + '</option>';
          }).join('') +
        '</select></div>' +
    '</div>' +
    // G6 物性配置（有值时默认展开）
    '<details style="margin-bottom:6px"' + ((e.fluid || e.is_computed || e.compute_expr) ? ' open' : '') + '><summary style="' + sumStyle + '">' + t('物性计算配置（可选）') + '</summary>' +
    '<div style="padding:6px 0 2px">' +
      '<div style="display:flex;gap:6px;margin-bottom:6px">' +
        '<div style="flex:1">' + _pgDictLabel(t('流体名（CoolProp，可下拉选或输入）')) +
          '<input class="form-input" id="pgDictFldFluid" list="pgFluidList" placeholder="Water / Propane / ..." value="' + escapeHtml(e.fluid || '') + '" style="font-size:calc(11px * var(--font-scale))">' +
          _pgFluidDatalistHtml('pgFluidList') + '</div>' +
        '<div style="flex:1">' + _pgDictLabel(t('相态提示')) +
          '<select class="form-select" id="pgDictFldPhaseHint" style="font-size:calc(11px * var(--font-scale))">' +
            '<option value=""' + (!e.phase_hint ? ' selected' : '') + '>' + t('——（不设置）') + '</option>' +
            '<option value="liquid"' + (e.phase_hint === 'liquid' ? ' selected' : '') + '>' + t('液相 liquid') + '</option>' +
            '<option value="gas"' + (e.phase_hint === 'gas' ? ' selected' : '') + '>' + t('气相 gas') + '</option>' +
            '<option value="mixed"' + (e.phase_hint === 'mixed' ? ' selected' : '') + '>' + t('气液混合') + '</option>' +
          '</select></div>' +
      '</div>' +
      '<div style="margin-bottom:6px"><label style="display:flex;align-items:center;gap:6px;font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#6B7280);cursor:pointer">' +
        '<input type="checkbox" id="pgDictFldIsComputed"' + (e.is_computed ? ' checked' : '') + '> ' + t('派生字段（值由 compute_expr 计算，不可手动录入）') +
      '</label></div>' +
      '<div style="margin-bottom:6px">' + _pgDictLabel(t('计算表达式（compute_expr，如 Tsat(Water,{P_field}) - {T_field}）')) +
        '<select class="form-select" ' + gwAction.on('change', 'pg.fillComputeExpr') + ' style="font-size:calc(11px * var(--font-scale));width:100%;box-sizing:border-box;margin-bottom:4px">' +
          '<option value="">' + t('— 选择常用表达式模板 —') + '</option>' +
          '<option value="Tsat(Water,{压力字段}) - {温度字段}">' + t('过冷度 = 饱和温度 − 实际温度') + '</option>' +
          '<option value="{温度字段} - Tsat(Water,{压力字段})">' + t('过热度 = 实际温度 − 饱和温度') + '</option>' +
          '<option value="Psat(Water,{温度字段})">' + t('饱和蒸气压 Psat(流体, 温度)') + '</option>' +
          '<option value="{热侧温度} - {冷侧温度}">' + t('温差 = 热侧 − 冷侧') + '</option>' +
          '<option value="{进口压力} - {出口压力}">' + t('压差 = 进口 − 出口') + '</option>' +
        '</select>' +
        '<input class="form-input" id="pgDictFldComputeExpr" placeholder="Tsat(Water,{pressure_field_code}) - {temp_field_code}" value="' + escapeHtml(e.compute_expr || '') + '" style="font-size:calc(11px * var(--font-scale));width:100%;box-sizing:border-box"></div>' +
    '</div></details>' +
    // #38(A)：高级配置（稳态 / 滞时 / 单调 / 经济系数）— 一次配齐（有值时默认展开）
    '<details style="margin-bottom:6px"' + ((e.is_steady_key || e.monotonic_json || e.lag_minutes || ec) ? ' open' : '') + '><summary style="display:inline-flex;align-items:center;gap:6px;' + sumStyle + '">' + icon('target',{size:12}) + ' ' + t('高级配置：稳态 / 单调 / 滞时 / 经济系数（可选）') + '</summary>' +
    '<div style="padding:6px 0 2px">' +
      '<div style="margin-bottom:10px"><label style="display:flex;align-items:center;gap:6px;font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#6B7280);cursor:pointer">' +
        '<input type="checkbox" id="pgDictFldSteady"' + (e.is_steady_key ? ' checked' : '') + '> ' + t('稳态判定关键字段（数据导入中心识别稳态窗时参与）') + '</label></div>' +
      '<div id="pgFeLagSection" style="margin-bottom:10px;' + (isLabel ? '' : 'display:none') + '">' +
        _pgDictLabel(t('滞时（分钟，仅产品/中间产物：化验值对应多少分钟前的工艺状态）')) +
        '<div style="display:flex;gap:6px;align-items:center">' +
          '<input class="form-input" id="pgLagInput" type="number" min="0" step="1" value="' + (e.lag_minutes || 0) + '" style="flex:1;font-size:calc(11px * var(--font-scale))">' +
          (isEdit ? '<button type="button" class="btn btn-outline btn-xs" ' + gwAction('pg.dictEstimateLag', e.field_code) + ' style="display:inline-flex;align-items:center;gap:4px">' + icon('clock',{size:12}) + ' ' + t('估算') + '</button>' : '') +
        '</div><div id="pgLagEstNote" style="font-size:calc(9px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:4px"></div></div>' +
      '<div style="margin-bottom:10px">' +
        _pgDictLabel(t('单调影响（本特征 → 各预测目标方向；仅工艺/原料类对产品/中产目标有意义）')) +
        '<div id="pgMonoRows"></div>' +
        '<button type="button" class="btn btn-outline btn-xs" ' + gwAction('pg.monoAddRow') + ' style="margin-top:4px">＋ ' + t('添加一行') + '</button>' +
      '</div>' +
      '<div style="margin-bottom:4px">' + _pgDictLabel(t('经济系数（C 级机密，永不出境；每变化 1 单位的收益＋/成本−）')) +
        '<div style="display:flex;gap:6px">' +
          '<input class="form-input" id="pgEconValue" type="number" step="any" placeholder="' + t('如 120.5 或 -35（留空=不设置）') + '" value="' + (ec ? ec.value : '') + '" style="flex:2;font-size:calc(11px * var(--font-scale))">' +
          '<select class="form-select" id="pgEconCurrency" style="flex:1;font-size:calc(11px * var(--font-scale))"><option value="CNY"' + (!ec || ec.currency === 'CNY' ? ' selected' : '') + '>CNY</option><option value="USD"' + (ec && ec.currency === 'USD' ? ' selected' : '') + '>USD</option></select>' +
        '</div>' +
        '<input class="form-input" id="pgEconNote" placeholder="' + t('备注（来源依据等，可选）') + '" value="' + escapeHtml(ec ? (ec.note || '') : '') + '" style="font-size:calc(11px * var(--font-scale));width:100%;box-sizing:border-box;margin-top:4px">' +
      '</div>' +
    '</div></details>' +
    // V6.0 D1：变量语义配置（元数据唯一真相源 field_dictionary；有值时默认展开）
    '<details style="margin-bottom:6px"' + ((e.variable_type || e.variable_role || e.is_manipulable || (e.normal_range_min != null) || (e.normal_range_max != null) || (e.max_step_change != null)) ? ' open' : '') + '><summary style="display:inline-flex;align-items:center;gap:6px;' + sumStyle + '">' + icon('cpu',{size:12}) + ' ' + t('变量语义配置（可选）') + '</summary>' +
    '<div style="padding:6px 0 2px">' +
      '<div style="display:flex;gap:6px;margin-bottom:6px">' +
        '<div style="flex:1">' + _pgDictLabel(t('变量类型')) +
          '<select class="form-select" id="pgDictFldVarType" style="font-size:calc(11px * var(--font-scale))">' +
            [['', t('——（不设置）')], ['Quantity', t('数量型 Quantity')], ['Flow', t('流量型 Flow')], ['Property', t('物性 Property')],
             ['State', t('状态量 State')], ['Quality', t('质量指标 Quality')], ['Energy', t('能量/能耗 Energy')],
             ['Price', t('价格 Price')], ['Economic', t('经济量 Economic')], ['Derived', t('派生量 Derived')]].map(function(p) {
              return '<option value="' + p[0] + '"' + ((e.variable_type || '') === p[0] ? ' selected' : '') + '>' + t(p[1]) + '</option>';
            }).join('') +
          '</select></div>' +
        '<div style="flex:1">' + _pgDictLabel(t('变量角色')) +
          '<select class="form-select" id="pgDictFldVarRole" style="font-size:calc(11px * var(--font-scale))">' +
            [['', t('——（不设置）')], ['MV', t('可操纵变量 MV')], ['CV', t('被控变量 CV')], ['DV', t('扰动变量 DV')],
             ['SV', t('设定值 SV')], ['QV', t('质量变量 QV')], ['MVL', t('操纵限位变量 MVL')],
             ['EV', t('环境变量 EV')], ['DERIVED', t('派生变量 DERIVED')]].map(function(p) {
              return '<option value="' + p[0] + '"' + ((e.variable_role || '') === p[0] ? ' selected' : '') + '>' + t(p[1]) + '</option>';
            }).join('') +
          '</select></div>' +
      '</div>' +
      '<div style="margin-bottom:10px;display:flex;gap:14px;flex-wrap:wrap">' +
        '<label style="display:flex;align-items:center;gap:6px;font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#6B7280);cursor:pointer">' +
          '<input type="checkbox" id="pgDictFldManipulable"' + (e.is_manipulable ? ' checked' : '') + '> ' + t('可操纵变量（人工/控制系统可主动改变）') + '</label>' +
        '<label style="display:flex;align-items:center;gap:6px;font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#6B7280);cursor:pointer">' +
          '<input type="checkbox" id="pgDictFldMlInput"' + (e.can_ml_input !== 0 ? ' checked' : '') + '> ' + t('允许作为 ML 模型输入特征') + '</label>' +
        '<label style="display:flex;align-items:center;gap:6px;font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#6B7280);cursor:pointer">' +
          '<input type="checkbox" id="pgDictFldEconInput"' + (e.can_econ_input ? ' checked' : '') + '> ' + t('允许作为经济核算输入') + '</label>' +
      '</div>' +
      '<div style="display:flex;gap:6px;margin-bottom:6px">' +
        '<div style="flex:1">' + _pgDictLabel(t('正常范围下界（可选，区别于安全下界）')) +
          '<input class="form-input" id="pgDictFldNormMin" type="number" step="any" placeholder="—" value="' + (e.normal_range_min != null ? e.normal_range_min : '') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
        '<div style="flex:1">' + _pgDictLabel(t('正常范围上界（可选）')) +
          '<input class="form-input" id="pgDictFldNormMax" type="number" step="any" placeholder="—" value="' + (e.normal_range_max != null ? e.normal_range_max : '') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
        '<div style="flex:1">' + _pgDictLabel(t('单步最大变化量（可选）')) +
          '<input class="form-input" id="pgDictFldMaxStep" type="number" step="any" min="0" placeholder="—" value="' + (e.max_step_change != null ? e.max_step_change : '') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
      '</div>' +
    '</div></details>';
}

// 分类切换时按需显隐「滞时」段（仅产品/中间产物可配）
window._pgFeToggleCatSections = function() {
  var cat = ((document.getElementById('pgDictFldCat') || {}).value || 'process');
  var isLabel = (cat === 'product' || cat === 'intermediate');
  var lagSec = document.getElementById('pgFeLagSection');
  if (lagSec) lagSec.style.display = isLabel ? '' : 'none';
};

// 一致性：从节点配置弹窗「新建并绑定」打开时的上下文 {bindNodeId, lockCategory}；null=普通字典新增/编辑
var _pgFieldEditorBindCtx = null;

// 打开统一字段编辑器（无参=新增；传 code=编辑；opts={bindNodeId,lockCategory}=新建后绑定到节点）
window.pgDictOpenFieldEditor = function(code, opts) {
  var entry = null;
  if (code) {
    for (var i = 0; i < _pgDictFieldList.length; i++) {
      if (_pgDictFieldList[i].field_code === code) { entry = _pgDictFieldList[i]; break; }
    }
    if (!entry) { showToast(t('未找到该字段'), 'error'); return; }
  }
  _pgFieldEditCode = code || null;
  _pgFieldEditorBindCtx = opts || null;
  var bindMode = !!(opts && opts.bindNodeId);
  // 复用既有 _pgMono* 行渲染：初始化单调编辑状态
  var monoRows = [];
  if (entry && entry.monotonic_json) {
    try { var m = JSON.parse(entry.monotonic_json) || {}; for (var k in m) { if (m[k] === 1 || m[k] === -1) monoRows.push({ target: k, dir: m[k] }); } } catch (_e) {}
  }
  _pgMonoEditState = { code: code || '__new__', field_name: entry ? entry.field_name : '', rows: monoRows };
  var footer =
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('pg.dictSaveFieldEditor') + '>' + (entry ? t('保存修改') : (bindMode ? t('创建并绑定') : t('添加字段'))) + '</button>';
  var title = entry ? (t('编辑字段 · ') + escapeHtml(entry.field_name)) : (bindMode ? t('新建并绑定指标字段') : t('新增字段'));
  showModal(title, _pgDictFieldFormHtml(entry), footer, true);
  _pgMonoRenderRows();
};

// 保存统一字段编辑器：主属性走 upsertField；经济系数走独立 economics 副表（用命名空间化后的返回码）
window.pgDictSaveFieldEditor = async function() {
  var isEdit = !!_pgFieldEditCode;
  var code = isEdit ? _pgFieldEditCode : (((document.getElementById('pgDictFldCode') || {}).value || '').trim().toUpperCase());
  var name = (((document.getElementById('pgDictFldName') || {}).value || '').trim());
  if (!code || !name) { showToast(t('编码和名称不能为空'), 'error'); return; }
  var unit = (((document.getElementById('pgDictFldUnit') || {}).value || '').trim()) || null;
  // 分类：锁定时 select 为 disabled，用隐藏 input 兜底取值
  var _catHidden = document.getElementById('pgDictFldCatHidden');
  var cat = _catHidden ? _catHidden.value : ((document.getElementById('pgDictFldCat') || {}).value || 'process');
  var precRaw = parseFloat(((document.getElementById('pgDictFldPrecision') || {}).value || '').trim());
  var method = (((document.getElementById('pgDictFldMethod') || {}).value || '').trim()) || null;
  var aliasRaw = (((document.getElementById('pgDictFldAliases') || {}).value || '').trim());
  var aliasArr = aliasRaw ? aliasRaw.split(/[,，]+/).map(function(s){ return s.trim(); }).filter(Boolean) : null;
  var fluidRaw = (((document.getElementById('pgDictFldFluid') || {}).value || '').trim());
  var phaseHint = (((document.getElementById('pgDictFldPhaseHint') || {}).value || '').trim()) || null;
  var isComputed = !!(document.getElementById('pgDictFldIsComputed') || {}).checked;
  var computeExpr = (((document.getElementById('pgDictFldComputeExpr') || {}).value || '').trim()) || null;
  var isSteady = !!(document.getElementById('pgDictFldSteady') || {}).checked;
  var isLabel = (cat === 'product' || cat === 'intermediate');
  var lagVal = isLabel ? parseInt(((document.getElementById('pgLagInput') || {}).value || '0'), 10) : 0;
  if (isNaN(lagVal) || lagVal < 0) lagVal = 0;
  // 单调：从 DOM 同步回 state 再聚合
  _pgMonoSyncFromDom();
  var mono = {};
  (_pgMonoEditState ? _pgMonoEditState.rows : []).forEach(function(r) { if (r.target && (r.dir === 1 || r.dir === -1)) mono[r.target] = r.dir; });
  // 经济系数
  var econRaw = ((document.getElementById('pgEconValue') || {}).value || '').trim();
  var econVal = econRaw === '' ? null : parseFloat(econRaw);
  var econCur = ((document.getElementById('pgEconCurrency') || {}).value || 'CNY');
  var econNote = (((document.getElementById('pgEconNote') || {}).value || '').trim()) || null;
  // 安全区间 + 敏感度
  var sMinRaw = parseFloat(((document.getElementById('pgDictFldSafeMin') || {}).value || '').trim());
  var sMaxRaw = parseFloat(((document.getElementById('pgDictFldSafeMax') || {}).value || '').trim());
  var sens = ((document.getElementById('pgDictFldSens') || {}).value || 'medium');
  // V6.0 D1：变量语义（枚举下拉，禁手打编码；数值走 parseFloat，不隐式转换）
  var varType = ((document.getElementById('pgDictFldVarType') || {}).value || '').trim() || null;
  var varRole = ((document.getElementById('pgDictFldVarRole') || {}).value || '').trim() || null;
  var isManipulable = !!(document.getElementById('pgDictFldManipulable') || {}).checked;
  var canMlInput = !!(document.getElementById('pgDictFldMlInput') || {}).checked;
  var canEconInput = !!(document.getElementById('pgDictFldEconInput') || {}).checked;
  var normMinRaw = parseFloat(((document.getElementById('pgDictFldNormMin') || {}).value || '').trim());
  var normMaxRaw = parseFloat(((document.getElementById('pgDictFldNormMax') || {}).value || '').trim());
  var maxStepRaw = parseFloat(((document.getElementById('pgDictFldMaxStep') || {}).value || '').trim());

  var token = await _pgRequestEditToken();
  if (!token) return;
  var params = {
    field_code: code, field_name: name, unit: unit, field_category: cat,
    precision_abs: isNaN(precRaw) ? null : precRaw,
    test_method: method,
    aliases_json: aliasArr ? JSON.stringify(aliasArr) : null,
    fluid: fluidRaw || null, phase_hint: phaseHint,
    is_computed: isComputed ? 1 : 0, compute_expr: computeExpr,
    is_steady_key: isSteady ? 1 : 0,
    lag_minutes: lagVal,
    monotonic_json: Object.keys(mono).length ? JSON.stringify(mono) : null,
    safe_range_min: isNaN(sMinRaw) ? null : sMinRaw,
    safe_range_max: isNaN(sMaxRaw) ? null : sMaxRaw,
    sensitivity_level: sens,
    variable_type: varType,
    variable_role: varRole,
    is_manipulable: isManipulable ? 1 : 0,
    can_ml_input: canMlInput ? 1 : 0,
    can_econ_input: canEconInput ? 1 : 0,
    normal_range_min: isNaN(normMinRaw) ? null : normMinRaw,
    normal_range_max: isNaN(normMaxRaw) ? null : normMaxRaw,
    max_step_change: isNaN(maxStepRaw) ? null : maxStepRaw,
  };
  // #38-A：仅新建时归属当前工艺（编辑不改 process_code，避免误改归属）
  if (!isEdit) params.process_code = _pgCurrentProcessCode || null;
  var res = await window.api.dict.upsertField(params, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  var savedCode = (res.data && res.data.field_code) || code;
  // 经济系数二次落库（独立副表；用命名空间化后的返回码，C 级机密失败不阻断主字段）
  try {
    if (econVal != null && isFinite(econVal)) {
      await window.api.economics.upsert({ field_code: savedCode, value: econVal, currency: econCur, note: econNote }, token);
    } else if (isEdit && _pgDictEconomicsMap[code]) {
      await window.api.economics.delete(savedCode, token);  // 编辑时清空 → 删除既有系数
    }
  } catch (_ee) { /* 副表失败静默，主字段已保存 */ }
  if (typeof invalidateFieldMeta === 'function') invalidateFieldMeta();
  var bindCtx = _pgFieldEditorBindCtx;
  _pgFieldEditorBindCtx = null;
  var didBind = false;
  // 一致性：从节点「新建并绑定」打开 → 新建成功后绑定到该节点 + 刷新 picker 缓存
  if (bindCtx && bindCtx.bindNodeId && !isEdit) {
    try {
      var br = await window.api.measurement.bind({ node_id: bindCtx.bindNodeId, field_code: savedCode }, token);
      didBind = !(br && br.ok === false);
    } catch (_be) { /* 绑定失败不阻断字段已建 */ }
    try { var rr = await window.api.dict.listFields(); window._pgPickerAllFields = (rr && rr.data) ? rr.data : (Array.isArray(rr) ? rr : []); } catch (_le) {}
    if (window._pgPickerBoundCodes) { try { window._pgPickerBoundCodes.add(savedCode); } catch (_se) {} }
  }
  closeModal();
  _pgFieldEditCode = null;
  if (!isEdit && savedCode !== code) {
    showToast(t('字段已添加：与其它工艺存在同名字段「') + code + t('」，已按当前工艺命名为「') + savedCode + t('」（互不影响）'), 'success');
  } else if (didBind) {
    showToast(t('字段 ') + savedCode + t(' 已创建并绑定'), 'success');
  } else {
    showToast(isEdit ? t('字段已更新') : t('字段已添加'), 'success');
  }
  if (typeof window.gwFieldLabelClear === 'function') window.gwFieldLabelClear(); // H6：失效跨页缓存
  await _pgDictLoadFields();
  // 刷新节点测点列表（绑定上下文）
  if (bindCtx && bindCtx.bindNodeId && !isEdit) { try { await _pgLoadInspectorMetrics(bindCtx.bindNodeId); } catch (_ie) {} }
};

window.pgDictEstimateLag = async function(code) {
  var note = document.getElementById('pgLagEstNote');
  if (note) note.textContent = t('估算中…');
  try {
    var r = await window.api.historian.estimateResidence(code);
    var d = (r && r.ok) ? r.data : (r && r.data ? r.data : r);
    if (d && d.minutes != null) {
      var inp = document.getElementById('pgLagInput');
      if (inp) inp.value = d.minutes;
      if (note) note.textContent = t('估算 ≈ {min} min（{note}）', { min: d.minutes, note: (d.note || '') });
    } else {
      if (note) note.textContent = (d && d.note) || t('无法估算（缺少容积或设计流量数据）');
    }
  } catch (e) {
    if (note) note.textContent = t('估算失败：') + (e.message || '');
  }
};

window.pgDictDeleteField = function(code) {
  showConfirmModal(t('确认删除字段「') + code + '」？', async function() {
    var token = await _pgRequestEditToken();
    if (!token) return;
    var res = await window.api.dict.deleteField(code, token);
    if (!res || res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
    if (typeof invalidateFieldMeta === 'function') invalidateFieldMeta(); // 字段删除，作废全局翻译缓存
    showToast(t('已删除'), 'success');
    await _pgDictLoadFields();
  }, true);
};

// ── P6-2：字段单调影响配置（特征 → 各预测目标的单调方向 1|-1）──────────────────
// 文案按 i18n 延迟策略（2026-06-11 起）写中文明文，已登记「待 i18n 追踪表」。
var _pgMonoEditState = null;  // {code, field_name, rows:[{target,dir}]}

function _pgMonoTargetOptions(selected) {
  var opts = '<option value="">' + t('— 选择目标 —') + '</option>';
  _pgDictFieldList.forEach(function(f) {
    if (f.field_category !== 'product' && f.field_category !== 'intermediate') return;
    if (_pgMonoEditState && f.field_code === _pgMonoEditState.code) return;  // 不能约束自身
    var sel = (f.field_code === selected) ? ' selected' : '';
    opts += '<option value="' + escapeHtml(f.field_code) + '"' + sel + '>' + escapeHtml(f.field_name) + '（' + escapeHtml(f.field_code) + '）</option>';
  });
  return opts;
}

function _pgMonoRenderRows() {
  var el = document.getElementById('pgMonoRows');
  if (!el || !_pgMonoEditState) return;
  if (!_pgMonoEditState.rows.length) {
    el.innerHTML = '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);padding:6px 0">' + t('暂无配置，点击下方「＋ 添加一行」') + '</div>';
    return;
  }
  el.innerHTML = _pgMonoEditState.rows.map(function(r, idx) {
    return '<div style="display:flex;gap:6px;margin-bottom:6px;align-items:center">' +
      '<select class="form-select" id="pgMonoTarget_' + idx + '" style="flex:2;font-size:calc(11px * var(--font-scale))">' + _pgMonoTargetOptions(r.target) + '</select>' +
      '<select class="form-select" id="pgMonoDir_' + idx + '" style="flex:1;font-size:calc(11px * var(--font-scale))">' +
        '<option value="1"' + (r.dir === 1 ? ' selected' : '') + '>' + t('正向 ↑') + '</option>' +
        '<option value="-1"' + (r.dir === -1 ? ' selected' : '') + '>' + t('负向 ↓') + '</option>' +
      '</select>' +
      '<button class="btn btn-outline btn-xs" ' + gwAction('pg.monoRemoveRow', idx) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('移除') + '</button>' +
    '</div>';
  }).join('');
}

// 保存前先把 DOM 中的选择同步回 state，避免增/删行时丢失用户已选值
function _pgMonoSyncFromDom() {
  if (!_pgMonoEditState) return;
  _pgMonoEditState.rows.forEach(function(r, idx) {
    var ts = document.getElementById('pgMonoTarget_' + idx);
    var ds = document.getElementById('pgMonoDir_' + idx);
    if (ts) r.target = ts.value;
    if (ds) r.dir = parseInt(ds.value, 10);
  });
}

window.pgMonoAddRow = function() {
  _pgMonoSyncFromDom();
  _pgMonoEditState.rows.push({ target: '', dir: 1 });
  _pgMonoRenderRows();
};

window.pgMonoRemoveRow = function(idx) {
  _pgMonoSyncFromDom();
  _pgMonoEditState.rows.splice(idx, 1);
  _pgMonoRenderRows();
};

// ── G3：一键推导边际系数（调 econ:deriveCoefficients，写 econ.edit token，不覆盖专家修正行）─
window.pgDictDeriveEconomics = async function() {
  var pc = _pgCurrentProcessCode;
  if (!pc) { showToast(t('当前未选择工艺，无法推导'), 'error'); return; }
  var btn = document.getElementById('pgDictDeriveEconBtn');
  if (btn) { btn.disabled = true; btn.textContent = t('推导中…'); }
  try {
    var res = await window.withCapability(
      'econ.edit',
      t('一键推导将调用 ML 批量估算字段边际系数（写入 field_economics），请确认'),
      function(tok) { return window.api.econ.deriveCoefficients({ process_code: pc }, tok); }
    );
    if (res === null) { return; } // 用户取消二次验证
    var data = res && res.ok ? res.data : null;
    if (!data) {
      var msg = gwApiErr(res, t('推导失败'));
      if (data && data.available === false && data.warnings && data.warnings.length) msg = data.warnings[0];
      showToast(msg, 'error');
      return;
    }
    if (data.available === false) {
      showToast((data.warnings && data.warnings[0]) || t('ML 离线或无激活账套，推导跳过'), 'warn');
    } else {
      var derived = (data.derived || []).filter(function(d) { return d.written; }).length;
      var skipped = (data.skipped_manual || []).length;
      showToast(t('推导完成：写入 {n} 条，跳过 {s} 条专家修正行', { n: derived, s: skipped }), 'success');
    }
    await _pgDictLoadFields(); // 刷新字典与经济系数缓存
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('zap', { size: 12 }) + ' ' + t('一键推导'); }
  }
};

// ── P0-A1 设备类目 Tab ───────────────────────────────────────────────────────

async function _pgDictLoadEquipClasses() {
  await _pgLoadEquipClasses();
  _pgDictRenderEquipClassPanel();
}

function _pgDictRenderEquipClassPanel() {
  var panel = document.getElementById('pgDictPanel_equipclass');
  if (!panel) return;

  var rows = _pgEquipClassList.length ? _pgEquipClassList.map(function(c) {
    var isBuiltin = c.is_builtin === 1;
    return '<tr data-search="' + escapeHtml(((c.class_code || '') + ' ' + (c.class_name || '')).toLowerCase()) + '">' +
      '<td style="padding:4px 6px;font-family:var(--font-mono,monospace);font-size:calc(11px * var(--font-scale))"><span style="display:inline-flex;align-items:center;gap:5px">' + window.pidMiniSymbol(c.class_code, { size: 14, color: 'var(--text-secondary)' }) + escapeHtml(c.class_code) + '</span></td>' +
      '<td style="padding:4px 6px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(t(c.class_name)) + '</td>' +
      '<td style="padding:4px 6px;font-size:calc(11px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + (isBuiltin ? t('内置') : t('自定义')) + '</td>' +
      '<td style="padding:4px 5px;text-align:right">' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictEditEquipClass', c.class_code) + ' style="margin-right:4px">' + t('编辑') + '</button>' +
        (!isBuiltin ? '<button class="btn btn-outline btn-xs" ' + gwAction('pg.dictDeleteEquipClass', c.class_code) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('删除') + '</button>' : '') +
      '</td>' +
    '</tr>';
  }).join('') : ('<tr><td colspan="4">' + _pgDictEmptyMsg(t('暂无设备类目')) + '</td></tr>');

  panel.innerHTML = _pgDictPanelShell({
    title: t('设备类目'), count: _pgEquipClassList.length,
    search: '<input class="form-input" ' + gwAction.on('input', 'pg.dictTabSearch', 'pgDictPanel_equipclass') + ' placeholder="' + escapeHtml(t('检索设备类目（编码 / 名称）')) + '" style="width:160px;font-size:calc(11px * var(--font-scale));height:28px;padding-top:3px;padding-bottom:3px">',
    actions: _pgDictAddBtn('openEquipClass', t('新增设备类目')),
    body:
      '<table class="gw-table w-full text-left" style="width:100%">' +
        '<thead style="' + _PG_DICT_THEAD_STICKY + '"><tr>' +
          '<th style="padding:6px 6px;font-size:calc(11px * var(--font-scale))">' + t('代码') + '</th>' +
          '<th style="padding:6px 6px;font-size:calc(11px * var(--font-scale))">' + t('名称') + '</th>' +
          '<th style="padding:6px 6px;font-size:calc(11px * var(--font-scale))">' + t('类型') + '</th>' +
          '<th style="padding:6px 6px"></th>' +
        '</tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table>'
  });
}

// #一致性：设备类目「新增」也走弹窗（编辑早已是弹窗，复用同一 _pgBuildEquipClassForm）。
window.pgDictOpenEquipClassEditor = function() {
  showModal(t('新增设备类目'), _pgBuildEquipClassForm(null),
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('pg.dictAddEquipClass') + '>' + t('添加') + '</button>', false);
};

// ⑨ 常见设备预设：选中后自动填充代码/端口/属性模板（设备图标统一由 P&ID 符号库渲染，无图标字段）。
// attr_template 字段格式与行业包一致（{key,label,unit,type,required}）。
var _PG_EQUIP_PRESETS = [
  { class_code: 'reactor',        class_name: '反应器',     ports: ['feed', 'product_out', 'vent'],
    attr_template: [ { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: true }, { key: 'design_temp_c', label: '设计温度', unit: '°C', type: 'number', required: true }, { key: 'design_pressure', label: '设计压力', unit: 'MPa', type: 'number', required: true } ] },
  { class_code: 'fractionator',   class_name: '分馏塔',     ports: ['feed', 'top_vapor', 'side_draw_1', 'bottoms', 'reflux'],
    attr_template: [ { key: 'tray_count', label: '理论板数', unit: '块', type: 'number', required: false }, { key: 'diameter_m', label: '塔径', unit: 'm', type: 'number', required: true } ] },
  { class_code: 'heat_exchanger', class_name: '换热器',     ports: ['hot_inlet', 'hot_outlet', 'cold_inlet', 'cold_outlet'],
    attr_template: [ { key: 'heat_area_m2', label: '换热面积', unit: 'm²', type: 'number', required: true }, { key: 'heat_duty_kw', label: '设计热负荷', unit: 'kW', type: 'number', required: true } ] },
  { class_code: 'furnace',        class_name: '加热炉',     ports: ['feed', 'outlet', 'flue_gas'],
    attr_template: [ { key: 'heat_duty_mw', label: '设计热负荷', unit: 'MW', type: 'number', required: true }, { key: 'outlet_temp_design', label: '设计出口温度', unit: '°C', type: 'number', required: true } ] },
  { class_code: 'pump',           class_name: '泵',         ports: ['inlet', 'outlet'],
    attr_template: [ { key: 'flow_m3h', label: '设计流量', unit: 'm³/h', type: 'number', required: true }, { key: 'head_m', label: '扬程', unit: 'm', type: 'number', required: true } ] },
  { class_code: 'drum_vessel',    class_name: '罐/缓冲罐',  ports: ['inlet', 'outlet', 'vent'],
    attr_template: [ { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: true } ] },
  { class_code: 'compressor',     class_name: '压缩机',     ports: ['suction', 'discharge'],
    attr_template: [ { key: 'flow_nm3h', label: '设计流量', unit: 'Nm³/h', type: 'number', required: true }, { key: 'pressure_ratio', label: '压比', unit: '', type: 'number', required: false } ] },
  { class_code: 'separator',      class_name: '分离器',     ports: ['feed', 'gas_out', 'liquid_out'],
    attr_template: [ { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: true } ] },
  { class_code: 'valve',          class_name: '阀门',       ports: ['inlet', 'outlet'],
    attr_template: [] },
  { class_code: 'tank',           class_name: '储罐',       ports: ['inlet', 'outlet'],
    attr_template: [ { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: true } ] },
  // —— #4① 补充：针状焦域核心单元 + 通用缺口（2026-06-25）——
  { class_code: 'coke_drum',     class_name: '焦炭塔',       ports: ['feed', 'vapor_out'],
    attr_template: [
      { key: 'diameter_m',         label: '塔径',         unit: 'm',   type: 'number', required: true },
      { key: 'height_m',           label: '切线高度',     unit: 'm',   type: 'number', required: true },
      { key: 'coking_temp_design', label: '设计焦化温度', unit: '°C',  type: 'number', required: true },
      { key: 'cycle_time_h',       label: '生焦周期',     unit: 'h',   type: 'number', required: false },
      { key: 'design_pressure',    label: '设计压力',     unit: 'MPa', type: 'number', required: false }
    ] },
  { class_code: 'rotary_kiln',   class_name: '回转窑(煅烧炉)', ports: ['feed', 'product_out', 'flue_gas'],
    attr_template: [
      { key: 'kiln_length_m',           label: '窑长',         unit: 'm',   type: 'number', required: true },
      { key: 'kiln_diameter_m',         label: '窑径',         unit: 'm',   type: 'number', required: true },
      { key: 'calcination_temp_design', label: '设计煅烧温度', unit: '°C',  type: 'number', required: true },
      { key: 'residence_time_h',        label: '物料停留时间', unit: 'h',   type: 'number', required: false }
    ] },
  { class_code: 'condenser',     class_name: '冷凝器',       ports: ['vapor_in', 'condensate_out', 'coolant_in', 'coolant_out'],
    attr_template: [
      { key: 'heat_area_m2', label: '换热面积',   unit: 'm²', type: 'number', required: true },
      { key: 'heat_duty_kw', label: '设计热负荷', unit: 'kW', type: 'number', required: true }
    ] },
  { class_code: 'reboiler',      class_name: '再沸器',       ports: ['liquid_in', 'vapor_return', 'heating_in', 'heating_out'],
    attr_template: [
      { key: 'heat_area_m2', label: '换热面积',   unit: 'm²', type: 'number', required: true },
      { key: 'heat_duty_kw', label: '设计热负荷', unit: 'kW', type: 'number', required: true }
    ] },
  { class_code: 'cyclone',       class_name: '旋风分离器',   ports: ['inlet', 'gas_out', 'solids_out'],
    attr_template: [
      { key: 'cut_size_um',       label: '分割粒径', unit: 'µm',  type: 'number', required: false },
      { key: 'pressure_drop_kpa', label: '设计压降', unit: 'kPa', type: 'number', required: false }
    ] },
  { class_code: 'mixer',         class_name: '混合器',       ports: ['inlet_a', 'inlet_b', 'outlet'],
    attr_template: [
      { key: 'volume_m3', label: '容积', unit: 'm³', type: 'number', required: false }
    ] },
];

/** ⑨ 选中预设 → 自动填充表单各字段（中文名/代码/端口/属性模板）。设备图标统一由 P&ID 符号库渲染，无图标字段。 */
window._pgEquipApplyPreset = function(idx) {
  var p = _PG_EQUIP_PRESETS[parseInt(idx, 10)];
  if (!p) return;
  function setVal(id, v) { var el = document.getElementById(id); if (el) el.value = v; }
  setVal('pgEqName', p.class_name);
  setVal('pgEqCode', p.class_code);
  setVal('pgEqPorts', (p.ports || []).join(', '));
  setVal('pgEqTpl', JSON.stringify(p.attr_template || [], null, 2));
};

function _pgBuildEquipClassForm(existing) {
  var code  = existing ? existing.class_code  : '';
  var name  = existing ? existing.class_name  : '';
  var tpl   = existing ? (existing.attr_template_json || '[]') : '[]';
  var ports = existing ? (existing.ports_json || '') : '';
  var sort  = existing ? String(existing.sort_order || 0) : '0';

  // 新增时提供"常见设备"预设下拉，一键带入代码/端口/属性模板（普通用户无需懂技术参数）。
  var presetSelect = existing ? '' :
    _pgDictLabel(t('常见设备（选一项自动填充，下方仍可微调）')) +
    '<select class="gw-input" ' + gwAction.on('change', 'pg.equipApplyPreset') + ' style="margin-bottom:4px">' +
      '<option value="">' + t('— 从常见设备选择 —') + '</option>' +
      _PG_EQUIP_PRESETS.map(function(p, i) {
        return '<option value="' + i + '">' + escapeHtml(t(p.class_name)) + '</option>';
      }).join('') +
    '</select>';

  return '<div style="display:flex;flex-direction:column;gap:6px">' +
    presetSelect +
    '<div style="display:flex;gap:6px">' +
      '<div style="flex:1">' + _pgDictLabel(t('中文名 *')) +
        '<input class="gw-input" id="pgEqName" value="' + escapeHtml(name) + '" placeholder="' + t('如 回转窑') + '"></div>' +
    '</div>' +
    // 高级设置：普通用户不必展开；代码/端口/排序/模板均可由预设自动填充
    '<details' + (existing ? ' open' : '') + ' style="margin-top:2px"><summary style="font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#6B7280);cursor:pointer;user-select:none">' + t('高级设置（代码 / 端口 / 属性模板，通常无需修改）') + '</summary>' +
    '<div style="padding:6px 0 2px;display:flex;flex-direction:column;gap:6px">' +
      '<div style="display:flex;gap:6px">' +
        '<div style="flex:1">' + _pgDictLabel(t('类目代码（唯一）')) +
          '<input class="gw-input" id="pgEqCode" value="' + escapeHtml(code) + '" placeholder="' + t('如 rotary_kiln') + '"' + (existing ? ' readonly' : '') + '></div>' +
        '<div style="flex:0 0 90px">' + _pgDictLabel(t('排序序号')) +
          '<input class="gw-input" id="pgEqSort" type="number" value="' + escapeHtml(sort) + '" min="0"></div>' +
      '</div>' +
      _pgDictLabel(t('可用端口（逗号分隔，如 inlet,outlet,feed）')) +
      '<input class="gw-input" id="pgEqPorts" value="' + escapeHtml(ports.replace(/[\[\]"]/g,'').replace(/,/g,', ')) + '" placeholder="inlet, outlet">' +
      _pgDictLabel(t('属性模板 JSON（留空则自动解析端口为空模板）')) +
      '<textarea class="gw-input" id="pgEqTpl" rows="3" style="font-family:var(--font-mono,monospace);font-size:calc(11px * var(--font-scale));resize:vertical">' + escapeHtml(tpl) + '</textarea>' +
    '</div></details>' +
  '</div>';
}

window.pgDictAddEquipClass = async function() {
  var code  = ((document.getElementById('pgEqCode') || {}).value || '').trim();
  var name  = ((document.getElementById('pgEqName') || {}).value || '').trim();
  var sort  = parseInt((document.getElementById('pgEqSort') || {}).value || '0', 10);
  var ports = (document.getElementById('pgEqPorts') || {}).value;
  var tpl   = (document.getElementById('pgEqTpl') || {}).value;

  if (!name) { showToast(t('名称不能为空'), 'error'); return; }
  // ⑨ 普通用户只填中文名时，自动从名称派生一个代码（小写英数下划线），无需手填技术代码
  if (!code) {
    code = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!code) code = 'equip_' + Date.now().toString(36);
  }
  var portsArr = ports ? ports.split(',').map(function(p) { return p.trim(); }).filter(Boolean) : [];
  var portsJson = portsArr.length ? JSON.stringify(portsArr) : null;
  var tplJson = '[]';
  if (tpl.trim()) {
    try { JSON.parse(tpl.trim()); tplJson = tpl.trim(); } catch (e) { showToast(t('属性模板 JSON 格式错误：') + e.message, 'error'); return; }
  }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.graph.upsertEquipmentClass({ class_code: code, class_name: name, icon: null, attr_template_json: tplJson, ports_json: portsJson, sort_order: sort }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal(); // 新增走弹窗：成功后关闭
  showToast(t('设备类目已保存'), 'success');
  await _pgDictLoadEquipClasses();
  await _pgLoadEquipClasses();
};

window.pgDictEditEquipClass = async function(code) {
  var entry = _pgEquipClassList.find(function(c) { return c.class_code === code; });
  if (!entry) return;
  var token = await _pgRequestEditToken();
  if (!token) return;
  showModal(t('编辑设备类目：') + escapeHtml(code),
    _pgBuildEquipClassForm(entry),
    '<button class="btn btn-primary" ' + gwAction('pg.doSaveEquipClass', code, JSON.stringify(token)) + '>' + t('保存') + '</button>' +
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>',
    false
  );
};

window._pgDoSaveEquipClass = async function(code, tokenStr) {
  var token;
  try { token = JSON.parse(tokenStr); } catch (e) { token = tokenStr; }
  var name  = (document.getElementById('pgEqName') || {}).value;
  var sort  = parseInt((document.getElementById('pgEqSort') || {}).value || '0', 10);
  var ports = (document.getElementById('pgEqPorts') || {}).value;
  var tpl   = (document.getElementById('pgEqTpl') || {}).value;

  if (!name) { showToast(t('名称不能为空'), 'error'); return; }
  var portsArr = ports ? ports.split(',').map(function(p) { return p.trim(); }).filter(Boolean) : [];
  var portsJson = portsArr.length ? JSON.stringify(portsArr) : null;
  var tplJson = '[]';
  if (tpl.trim()) {
    try { JSON.parse(tpl.trim()); tplJson = tpl.trim(); } catch (e) { showToast(t('属性模板 JSON 格式错误：') + e.message, 'error'); return; }
  }
  var res = await window.api.graph.upsertEquipmentClass({ class_code: code, class_name: name, icon: null, attr_template_json: tplJson, ports_json: portsJson, sort_order: sort }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal();
  showToast(t('设备类目已保存'), 'success');
  await _pgDictLoadEquipClasses();
  await _pgLoadEquipClasses();
};

window.pgDictDeleteEquipClass = function(code) {
  showConfirmModal(t('确认删除设备类目"') + code + t('"？此操作不可恢复。'), async function() {
    var token = await _pgRequestEditToken();
    if (!token) return;
    var res = await window.api.graph.deleteEquipmentClass(code, token);
    if (!res || res.ok === false) {
      showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error');
      return;
    }
    showToast(t('设备类目已删除'), 'success');
    await _pgDictLoadEquipClasses();
    await _pgLoadEquipClasses();
  }, true);
};

// ────────────────────────────────────────────────────────────────────────────
// P0-A4 装置级事件记录面板（工艺图谱工具栏入口）
// task_id = null：事件绑定到装置/图谱，而非具体任务
// ────────────────────────────────────────────────────────────────────────────

var _pgDeviceEventNodes = null; // 节点缓存

async function _pgGetNodes() {
  if (_pgDeviceEventNodes) return _pgDeviceEventNodes;
  try {
    // graph:listNodes 经 ipcOk 包裹为 { ok, data }，需解包；兼容裸数组
    var nr = await window.api.graph.listNodes();
    _pgDeviceEventNodes = (nr && nr.data) ? nr.data : (Array.isArray(nr) ? nr : []);
  } catch { _pgDeviceEventNodes = []; }
  return _pgDeviceEventNodes;
}

var _PG_EVT_TYPES = {
  drum_switch: '切鼓', feed_change: '进料调整', steam_adjust: '蒸汽调节',
  quench: '急冷', power_dip: '电网波动', shutdown: '停车',
  startup: '开车', instrument_fault: '仪表故障', other: '其他',
};
var _PG_EVT_SEV = { info: '一般', warning: '警告', critical: '严重' };
var _PG_EVT_SEV_CLS = { info: 'tag-success', warning: 'tag-warning', critical: 'tag-danger' };

window.pgOpenDeviceEventPanel = async function() {
  var nodes = await _pgGetNodes();
  var r = await window.api.event.list({ taskId: null });
  var events = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
  _pgRenderDeviceEventModal(events, nodes);
};

function _pgRenderDeviceEventModal(events, nodes) {
  var nodeMap = {};
  (nodes || []).forEach(function(n) { nodeMap[n.node_id || n.id] = n.display_name || n.node_code || n.node_id; });

  var typeOptions = Object.keys(_PG_EVT_TYPES).map(function(k) {
    return '<option value="' + k + '">' + t(_PG_EVT_TYPES[k]) + '</option>';
  }).join('');
  var nowStr = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0,16);

  var nodeSelectHtml = '';
  if (nodes && nodes.length > 0) {
    nodeSelectHtml = '<select id="pgEvtAffNodes" multiple class="form-select" style="height:150px;font-size:calc(11px * var(--font-scale));width:100%">' +
      (nodes || []).map(function(n) {
        return '<option value="' + escapeHtml(n.node_id || n.id) + '">' + escapeHtml(n.display_name || n.node_code || n.node_id) + '</option>';
      }).join('') + '</select>';
  } else {
    nodeSelectHtml = '<span style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary)">' + t('（图谱暂无节点）') + '</span>';
  }

  var rows = '';
  events.forEach(function(ev) {
    var affNodes = '';
    try {
      var ids = ev.affected_node_ids_json ? JSON.parse(ev.affected_node_ids_json) : [];
      if (ids.length > 0) affNodes = ids.map(function(nid) { return escapeHtml(nodeMap[nid] || nid); }).join('、');
    } catch { affNodes = ''; }
    rows += '<tr>' +
      '<td><span class="tag tag-draft" style="font-size:calc(10px * var(--font-scale))">' + escapeHtml(t(_PG_EVT_TYPES[ev.event_type] || ev.event_type)) + '</span></td>' +
      '<td style="font-size:calc(11px * var(--font-scale))">' + escapeHtml(ev.description || '-') + '</td>' +
      '<td class="mono" style="font-size:calc(10px * var(--font-scale))">' + escapeHtml((ev.started_at || '').slice(0,16)) + '</td>' +
      '<td><span class="tag ' + (_PG_EVT_SEV_CLS[ev.severity] || 'tag-draft') + '" style="font-size:calc(10px * var(--font-scale))">' + t(_PG_EVT_SEV[ev.severity] || ev.severity) + '</span></td>' +
      '<td style="font-size:calc(10px * var(--font-scale))">' + (affNodes || '-') + '</td>' +
      '<td><button class="btn btn-danger btn-xs" ' + gwAction('pg.deleteDeviceEvent', ev.event_id) + '>' + t('删除') + '</button></td>' +
    '</tr>';
  });

  var body =
    '<div style="padding:2px 0 12px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' + t('装置级事件不绑定具体任务，注入所有任务的 ±24h 事件时间线。') + '</div>' +
    // 新增表单
    '<div style="padding:10px;background:var(--bg-secondary);border-radius:6px;margin-bottom:12px">' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">' +
        '<div class="form-group" style="margin:0;flex:0 0 130px"><label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('事件类型') + '</label>' +
          '<select class="form-select form-input-sm" id="pgEvtType" style="height:30px;font-size:calc(11px * var(--font-scale))">' + typeOptions + '</select></div>' +
        '<div class="form-group" style="margin:0;flex:1;min-width:140px"><label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('描述') + '</label>' +
          '<input class="form-input form-input-sm" id="pgEvtDesc" placeholder="' + t('简述事件内容') + '" style="height:30px;font-size:calc(11px * var(--font-scale))"></div>' +
        '<div class="form-group" style="margin:0;width:155px"><label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('开始时间') + '</label>' +
          '<input class="form-input form-input-sm" id="pgEvtStart" type="datetime-local" value="' + nowStr + '" style="height:30px;font-size:calc(11px * var(--font-scale))"></div>' +
        '<div class="form-group" style="margin:0;width:155px"><label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('结束时间（可选）') + '</label>' +
          '<input class="form-input form-input-sm" id="pgEvtEnd" type="datetime-local" style="height:30px;font-size:calc(11px * var(--font-scale))"></div>' +
        '<div class="form-group" style="margin:0;width:80px"><label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('严重程度') + '</label>' +
          '<select class="form-select form-input-sm" id="pgEvtSev" style="height:30px;font-size:calc(11px * var(--font-scale))">' +
            '<option value="info">' + t('一般') + '</option><option value="warning" selected>' + t('警告') + '</option><option value="critical">' + t('严重') + '</option>' +
          '</select></div>' +
      '</div>' +
      '<div style="margin-top:8px">' +
        '<label class="form-label" style="font-size:calc(11px * var(--font-scale))">' + t('影响节点（多选，Ctrl+点击）') + '</label>' +
        nodeSelectHtml +
      '</div>' +
      '<div style="margin-top:8px"><button class="btn btn-primary btn-sm" ' + gwAction('pg.addDeviceEvent') + '>+ ' + t('添加装置事件') + '</button></div>' +
    '</div>' +
    // 历史列表
    (events.length === 0
      ? '<div class="empty-state" style="padding:16px"><p style="font-size:calc(12px * var(--font-scale))">' + t('暂无装置级事件记录') + '</p></div>'
      : '<table class="gw-table w-full text-left" style="font-size:calc(11px * var(--font-scale))"><thead><tr><th>' + t('类型') + '</th><th>' + t('描述') + '</th><th>' + t('开始时间') + '</th><th>' + t('严重程度') + '</th><th>' + t('影响节点') + '</th><th>' + t('操作') + '</th></tr></thead><tbody>' + rows + '</tbody></table>'
    );

  showModal(t('装置级工况事件记录'), body,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('关闭') + '</button>'
  );
}

window._pgAddDeviceEvent = async function() {
  var evtType   = document.getElementById('pgEvtType').value;
  var evtDesc   = (document.getElementById('pgEvtDesc').value || '').trim();
  var startedAt = document.getElementById('pgEvtStart').value;
  var endedAt   = (document.getElementById('pgEvtEnd').value || '').trim();
  var severity  = document.getElementById('pgEvtSev').value;
  if (!startedAt) { showToast(t('请填写开始时间'), 'error'); return; }

  var affectedIds = [];
  var nodesEl = document.getElementById('pgEvtAffNodes');
  if (nodesEl) {
    for (var i = 0; i < nodesEl.options.length; i++) {
      if (nodesEl.options[i].selected) affectedIds.push(nodesEl.options[i].value);
    }
  }
  var toISO = function(v) { return v ? v.replace('T', ' ') + ':00' : null; };

  var _evtTok = await requestEventEditToken();
  if (!_evtTok) return; // 用户取消验证
  try {
    var r = await window.api.event.create({
      task_id:                null,
      event_type:             evtType,
      description:            evtDesc || null,
      started_at:             toISO(startedAt),
      ended_at:               endedAt ? toISO(endedAt) : null,
      severity:               severity,
      affected_node_ids_json: affectedIds.length > 0 ? JSON.stringify(affectedIds) : null,
    }, _evtTok);
    if (r && r.ok === false) {
      if (r.errorCode === 'CAPABILITY_REQUIRED' || r.errorCode === 'CAPABILITY_EXPIRED') clearEventEditTokenCache();
      throw new Error(gwApiErr(r, t('添加失败')));
    }
    showToast(t('装置事件已添加'), 'success');
    // 刷新面板
    _pgDeviceEventNodes = null;
    window.pgOpenDeviceEventPanel();
  } catch (e) { showToast(t('添加失败: ') + ((e && e.message) || ''), 'error'); }
};

window._pgDeleteDeviceEvent = function(eventId) {
  showModal(t('确认删除装置事件'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认删除该装置级事件？此操作不可恢复。') + '</div>',
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('pg.confirmDeleteDeviceEvent', eventId) + '>' + t('确认删除') + '</button>'
  );
};

window._pgDoDeleteDeviceEvent = async function(eventId) {
  var _evtTok = await requestEventEditToken();
  if (!_evtTok) return; // 用户取消验证
  try {
    var r = await window.api.event.delete(eventId, _evtTok);
    if (r && r.ok === false) {
      if (r.errorCode === 'CAPABILITY_REQUIRED' || r.errorCode === 'CAPABILITY_EXPIRED') clearEventEditTokenCache();
      throw new Error(gwApiErr(r, t('删除失败')));
    }
    showToast(t('装置事件已删除'), 'success');
    _pgDeviceEventNodes = null;
    window.pgOpenDeviceEventPanel();
  } catch (e) { showToast(t('删除失败: ') + ((e && e.message) || ''), 'error'); }
};

// ═══════════════════════════════════════════════════════════════════════════
// G6 物性关联式 Tab（property_correlations 表，Antoine / Polynomial）
// ═══════════════════════════════════════════════════════════════════════════

var _pgPropCorrList = [];

// ⑧ 常用 Antoine 蒸气压预设（系数取自标准物性手册，T=°C，P=mmHg）。选中后一键填表，免去手算。
var _PG_PROPCORR_PRESETS = [
  { name: '水蒸气压 Antoine',   fluid: 'Water',    output_property: 'psat', formula_type: 'antoine', unit: 'mmHg', params: { A: 8.07131, B: 1730.63, C: 233.426 },  valid_range: { T_min: 1,   T_max: 100 } },
  { name: '丙烷蒸气压 Antoine', fluid: 'Propane',  output_property: 'psat', formula_type: 'antoine', unit: 'mmHg', params: { A: 6.80398, B: 803.81,  C: 246.99 },   valid_range: { T_min: -130, T_max: 5 } },
  { name: '苯蒸气压 Antoine',   fluid: 'Benzene',  output_property: 'psat', formula_type: 'antoine', unit: 'mmHg', params: { A: 6.90565, B: 1211.033, C: 220.79 },  valid_range: { T_min: 8,   T_max: 103 } },
  { name: '甲苯蒸气压 Antoine', fluid: 'Toluene',  output_property: 'psat', formula_type: 'antoine', unit: 'mmHg', params: { A: 6.95464, B: 1344.8,  C: 219.48 },   valid_range: { T_min: 6,   T_max: 137 } },
  { name: '乙醇蒸气压 Antoine', fluid: 'Ethanol',  output_property: 'psat', formula_type: 'antoine', unit: 'mmHg', params: { A: 8.20417, B: 1642.89, C: 230.3 },    valid_range: { T_min: -57, T_max: 80 } },
  { name: '甲醇蒸气压 Antoine', fluid: 'Methanol', output_property: 'psat', formula_type: 'antoine', unit: 'mmHg', params: { A: 8.07246, B: 1574.99, C: 238.86 },   valid_range: { T_min: -16, T_max: 91 } },
];

/** ⑧ 选中 Antoine 预设 → 一键填充关联式表单全部字段。 */
window._pgPropCorrApplyPreset = function(idx) {
  var p = _PG_PROPCORR_PRESETS[parseInt(idx, 10)];
  if (!p) return;
  function setVal(id, v) { var el = document.getElementById(id); if (el) el.value = v; }
  setVal('pgPropCorrName', t(p.name));
  setVal('pgPropCorrFluid', p.fluid);
  setVal('pgPropCorrOutput', p.output_property);
  setVal('pgPropCorrUnit', p.unit || '');
  setVal('pgPropCorrParams', JSON.stringify(p.params));
  setVal('pgPropCorrRange', p.valid_range ? JSON.stringify(p.valid_range) : '');
  var typeSel = document.getElementById('pgPropCorrType');
  if (typeSel) { typeSel.value = p.formula_type; _pgPropCorrTypeHint(); }
};

async function _pgDictLoadPropCorr() {
  try {
    var r = await window.api.prop.listCorrelations();
    _pgPropCorrList = (r && r.data) ? r.data : (Array.isArray(r) ? r : []);
  } catch (e) { _pgPropCorrList = []; }
  _pgDictRenderPropCorrPanel();
}

// ── 方案B：单位库管理（字典管理「单位」Tab）─────────────────────────────────
var _pgUnitList = [];
async function _pgDictLoadUnits() {
  try { var r = await window.api.unit.listAll(); _pgUnitList = (r && r.ok && r.data) ? r.data : []; }
  catch (e) { _pgUnitList = []; }
  _pgDictRenderUnitPanel();
}
function _pgDictRenderUnitPanel() {
  var el = document.getElementById('pgDictPanel_unit');
  if (!el) return;
  var groupsOrder = [], byGroup = {};
  _pgUnitList.forEach(function(u) {
    if (!byGroup[u.group_label]) { byGroup[u.group_label] = []; groupsOrder.push(u.group_label); }
    byGroup[u.group_label].push(u);
  });
  var listHtml = groupsOrder.length ? groupsOrder.map(function(g) {
    var chips = byGroup[g].map(function(u) {
      var isUser = u.pack_id === 'user';
      var conv = u.convertible ? (' · ' + t('可换算') + (u.dimension ? ('(' + escapeHtml(u.dimension) + ')') : '')) : '';
      var srcTag = isUser
        ? ('<span style="font-size:calc(9px * var(--font-scale));color:var(--primary,#6366F1);margin-left:4px">' + t('本厂') + '</span>')
        : (u.pack_id && u.pack_id !== 'builtin' ? '<span style="font-size:calc(9px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-left:4px">' + escapeHtml(u.pack_id) + '</span>' : '');
      var del = isUser
        ? '<span ' + gwAction('pg.unitDelete', String(u.unit_code)) + ' title="' + t('删除此单位') + '" style="cursor:pointer;color:var(--danger,#E11D48);margin-left:6px;font-weight:600">✕</span>'
        : '';
      return '<span data-search="' + escapeHtml(((u.unit_code || '') + ' ' + (u.display_label || '')).toLowerCase()) + '" style="display:inline-flex;align-items:center;padding:3px 8px;margin:3px;border:1px solid var(--color-border-base,rgba(255,255,255,0.08));border-radius:12px;font-size:calc(11px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)" title="' + escapeHtml(String(u.unit_code)) + conv + '">' + escapeHtml(u.display_label) + srcTag + del + '</span>';
    }).join('');
    return '<div data-unit-group="' + escapeHtml(g) + '" style="margin-bottom:10px"><div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-bottom:2px">' + escapeHtml(t(g)) + '</div><div>' + chips + '</div></div>';
  }).join('') : _pgDictEmptyMsg(t('暂无单位'));
  el.innerHTML = _pgDictPanelShell({
    title: t('单位库'), count: _pgUnitList.length,
    search: '<input class="form-input" ' + gwAction.on('input', 'pg.dictUnitSearch') + ' placeholder="' + escapeHtml(t('检索单位（符号 / 代码）')) + '" style="width:140px;font-size:calc(11px * var(--font-scale))">',
    actions: _pgDictAddBtn('openUnit', t('新增单位')),
    bodyPad: true,
    body: listHtml
  }) +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:6px;line-height:1.6;flex-shrink:0">' +
      t('录入单位库（全系统下拉共用）。带「本厂」标记的为新增单位、可删除；带换算因子的同时参与单位换算。') + '</div>';
}
window._pgUnitOpenAddModal = function() {
  // 量纲下拉对齐 unit_conversions 的换算族；选「无」则仅作录入单位不参与换算
  var dims = [['', '（无换算关系 / 无量纲）'], ['pressure', '压力'], ['temperature', '温度'], ['flow', '流量'], ['mass', '质量'], ['length', '长度'], ['volume', '体积']];
  var groups = (window.UNIT_OPTIONS || []).map(function(g) { return g.group; });
  if (!groups.length) groups = [t('其他')];
  var body =
    '<div class="form-group"><label class="form-label">' + t('单位显示符 *') + '</label><input class="form-input" id="pgUnitDisplay" placeholder="' + t('如 kgf/cm²、μS/cm') + '"></div>' +
    '<div class="form-group"><label class="form-label">' + t('归类 *') + '</label><select class="form-select" id="pgUnitGroup">' + groups.map(function(g) { return '<option value="' + escapeHtml(g) + '">' + escapeHtml(g) + '</option>'; }).join('') + '</select></div>' +
    '<div class="form-group"><label class="form-label">' + t('量纲（可换算时必填）') + '</label><select class="form-select" id="pgUnitDim" ' + gwAction.on('change', 'pg.unitToggleFactor') + '>' + dims.map(function(d) { return '<option value="' + d[0] + '">' + escapeHtml(t(d[1])) + '</option>'; }).join('') + '</select></div>' +
    '<div class="form-group" id="pgUnitFactorWrap" style="display:none">' +
      '<label class="form-label">' + t('换算因子（基准值 = 本单位值 × 因子 + 偏移）') + '</label>' +
      '<div style="display:flex;gap:8px"><input class="form-input" id="pgUnitFactor" type="number" step="any" placeholder="' + t('因子') + '" style="flex:1"><input class="form-input" id="pgUnitOffset" type="number" step="any" placeholder="' + t('偏移(默认0)') + '" style="flex:1"></div>' +
      '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:4px">' + t('例：kgf/cm²→压力(基准 Pa) 因子=98066.5；不填则仅作录入单位、不参与换算。') + '</div>' +
    '</div>';
  showModal(t('新增单位'), body, '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button><button class="btn btn-primary" ' + gwAction('pg.unitSubmitAdd') + '>' + t('确认新增') + '</button>');
};
window._pgUnitToggleFactor = function() {
  var dim = document.getElementById('pgUnitDim'), wrap = document.getElementById('pgUnitFactorWrap');
  if (wrap) wrap.style.display = (dim && dim.value) ? 'block' : 'none';
};
window._pgUnitSubmitAdd = async function() {
  var display = (document.getElementById('pgUnitDisplay') || {}).value || '';
  var group = (document.getElementById('pgUnitGroup') || {}).value || '';
  var dim = (document.getElementById('pgUnitDim') || {}).value || '';
  var factor = (document.getElementById('pgUnitFactor') || {}).value || '';
  var offset = (document.getElementById('pgUnitOffset') || {}).value || '';
  if (!display.trim()) { showToast(t('请填写单位显示符'), 'error'); return; }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var params = { display_label: display.trim(), group_label: group, dimension: dim || null };
  if (dim && String(factor).trim() !== '') { params.factor = parseFloat(factor); params.offset = offset === '' ? 0 : parseFloat(offset); }
  var r = await window.api.unit.add(params, token);
  if (!r || r.ok === false) { showToast(gwApiErr(r, t('新增失败')), 'error'); return; }
  closeModal();
  showToast(t('单位已新增'), 'success');
  await _pgDictLoadUnits();
  if (typeof window._hydrateUnitOptions === 'function') await window._hydrateUnitOptions(); // 刷新全局下拉缓存
};
window._pgUnitDelete = async function(code) {
  var token = await _pgRequestEditToken();
  if (!token) return;
  var r = await window.api.unit.delete(code, token);
  if (!r || r.ok === false) { showToast(gwApiErr(r, t('删除失败')), 'error'); return; }
  showToast(t('单位已删除'), 'success');
  await _pgDictLoadUnits();
  if (typeof window._hydrateUnitOptions === 'function') await window._hydrateUnitOptions();
};

function _pgDictRenderPropCorrPanel() {
  var el = document.getElementById('pgDictPanel_propCorr');
  if (!el) return;

  var typeLabel = { antoine: 'Antoine 方程', polynomial: '多项式', vogel: 'Vogel 粘度' };
  var rows = _pgPropCorrList.length ? _pgPropCorrList.map(function(c, idx) {
    var style = c.enabled ? '' : 'opacity:0.4';
    return '<tr data-search="' + escapeHtml(((c.name || '') + ' ' + (c.fluid || '') + ' ' + (c.output_property || '')).toLowerCase()) + '" style="border-bottom:1px solid var(--color-border-subtle,rgba(255,255,255,0.04));' + style + '">' +
      '<td style="padding:4px 5px;font-size:calc(11px * var(--font-scale));color:var(--color-text-primary,#DDE3EC)">' + escapeHtml(c.name) + '</td>' +
      '<td style="padding:4px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#6B7280)">' + escapeHtml(c.fluid) + '</td>' +
      '<td style="padding:4px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#6B7280)">' + escapeHtml(c.output_property) + '</td>' +
      '<td style="padding:4px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary,#6B7280)">' + escapeHtml(t(typeLabel[c.formula_type] || c.formula_type)) + '</td>' +
      '<td style="padding:4px 5px;font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' + escapeHtml(c.unit || '—') + '</td>' +
      '<td style="padding:4px 5px;text-align:right;white-space:nowrap">' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.propCorrEdit', idx) + ' style="margin-right:4px">' + t('编辑') + '</button>' +
        '<button class="btn btn-outline btn-xs" ' + gwAction('pg.propCorrDelete', c.id) + ' style="color:var(--danger,#E11D48);border-color:var(--danger,#E11D48)">' + t('删除') + '</button>' +
      '</td>' +
    '</tr>';
  }).join('') : _pgDictEmptyMsg(t('暂无物性关联式，点击右上角「＋ 新增关联式」添加。CoolProp 不可用时回退此处配置。'));

  el.innerHTML = _pgDictPanelShell({
    title: t('物性关联式'), count: _pgPropCorrList.length,
    search: '<input class="form-input" ' + gwAction.on('input', 'pg.dictTabSearch', 'pgDictPanel_propCorr') + ' placeholder="' + escapeHtml(t('检索关联式（名称 / 流体 / 物性）')) + '" style="width:180px;font-size:calc(11px * var(--font-scale))">',
    actions: _pgDictAddBtn('openPropCorr', t('新增关联式')),
    body:
      '<table style="width:100%;border-collapse:collapse">' +
        '<thead style="' + _PG_DICT_THEAD_STICKY + '">' +
          '<tr style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F)">' +
            '<th style="text-align:left;padding:6px 5px">' + t('名称') + '</th>' +
            '<th style="text-align:left;padding:6px 5px">' + t('流体') + '</th>' +
            '<th style="text-align:left;padding:6px 5px">' + t('目标物性') + '</th>' +
            '<th style="text-align:left;padding:6px 5px">' + t('公式类型') + '</th>' +
            '<th style="text-align:left;padding:6px 5px">' + t('单位') + '</th>' +
            '<th></th>' +
          '</tr>' +
        '</thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table>'
  }) +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-top:6px;line-height:1.6;flex-shrink:0">' +
      t('物性查询优先使用 CoolProp（ML 服务 /prop_lookup）；CoolProp 不可用时回退此处配置的 Antoine 方程或多项式关联式。用于：相态合理性校验 Tsat 计算、compute_expr 派生字段和 prop_lookup 工具调用。') +
    '</div>';
}

// #一致性：物性关联式「新增」也走弹窗（编辑早已是弹窗）。表单与原内联段一致，含常用预设。
function _pgPropCorrAddFormHtml() {
  return '' +
    // ⑧ 常用 Antoine 预设：选一项自动带入名称/流体/目标物性/参数 JSON，无需手算系数
    _pgDictLabel(t('常用预设（选一项自动填充下方所有参数，可再微调）')) +
    '<select class="form-select" ' + gwAction.on('change', 'pg.propCorrApplyPreset') + ' style="font-size:calc(11px * var(--font-scale));margin-bottom:6px;width:100%">' +
      '<option value="">' + t('— 从常用预设选择 —') + '</option>' +
      _PG_PROPCORR_PRESETS.map(function(p, i) { return '<option value="' + i + '">' + escapeHtml(t(p.name)) + '</option>'; }).join('') +
    '</select>' +
    '<div style="display:flex;gap:6px;margin-bottom:6px;align-items:flex-end">' +
      '<div style="flex:2">' + _pgDictLabel(t('名称 *')) +
        '<input class="form-input" id="pgPropCorrName" placeholder="' + t('水蒸气压 Antoine') + '" style="font-size:calc(11px * var(--font-scale))"></div>' +
      '<div style="flex:1">' + _pgDictLabel(t('流体名 *（CoolProp 风格）')) +
        '<input class="form-input" id="pgPropCorrFluid" list="pgPropCorrFluidList" placeholder="Water" style="font-size:calc(11px * var(--font-scale))">' +
        _pgFluidDatalistHtml('pgPropCorrFluidList') + '</div>' +
    '</div>' +
    '<div style="display:flex;gap:6px;margin-bottom:6px;align-items:flex-end">' +
      '<div style="flex:1">' + _pgDictLabel(t('目标物性 *（psat/tsat/rho/mu/cp/h）')) +
        '<input class="form-input" id="pgPropCorrOutput" placeholder="psat" style="font-size:calc(11px * var(--font-scale))"></div>' +
      '<div style="flex:1">' + _pgDictLabel(t('公式类型 *')) +
        '<select class="form-select" id="pgPropCorrType" style="font-size:calc(11px * var(--font-scale))" ' + gwAction.on('change', 'pg.propCorrTypeHint') + '>' +
          '<option value="antoine">' + t('Antoine 方程（log10(P_mmHg)=A-B/(C+T_°C)）') + '</option>' +
          '<option value="polynomial">' + t('多项式（y=Σ aᵢ·xⁱ）') + '</option>' +
          '<option value="vogel">' + t('Vogel 粘度（ln μ=A+B/(C+T_°C)）') + '</option>' +
        '</select></div>' +
      '<div style="flex:1">' + _pgDictLabel(t('结果单位')) +
        '<input class="form-input" id="pgPropCorrUnit" placeholder="MPa / kg/m³ ..." style="font-size:calc(11px * var(--font-scale))"></div>' +
    '</div>' +
    '<div id="pgPropCorrTypeHint" style="font-size:calc(10px * var(--font-scale));color:var(--color-text-muted,#5C6A7F);margin-bottom:6px">' +
      t('Antoine 参数 JSON 示例：') + '<code>{"A":8.07131,"B":1730.63,"C":233.426}</code>' + t('（水，T 适用范围 1–100°C，P_mmHg）') +
    '</div>' +
    '<div style="margin-bottom:6px">' + _pgDictLabel(t('参数 JSON *')) +
      '<input class="form-input" id="pgPropCorrParams" placeholder=\'{"A":8.07131,"B":1730.63,"C":233.426}\' style="font-size:calc(11px * var(--font-scale));width:100%;box-sizing:border-box"></div>' +
    '<div style="margin-bottom:6px">' + _pgDictLabel(t('有效范围 JSON（可选）')) +
      '<input class="form-input" id="pgPropCorrRange" placeholder=\'{"T_min":1,"T_max":100}\' style="font-size:calc(11px * var(--font-scale));width:100%;box-sizing:border-box"></div>';
}

window.pgPropCorrOpenAddModal = function() {
  showModal(t('新增物性关联式'), _pgPropCorrAddFormHtml(),
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('pg.propCorrAdd') + '>＋ ' + t('添加关联式') + '</button>', false);
  try { _pgPropCorrTypeHint(); } catch (_e) {}
};

function _pgPropCorrTypeHint() {
  var sel = (document.getElementById('pgPropCorrType') || {}).value || 'antoine';
  var hint = document.getElementById('pgPropCorrTypeHint');
  if (!hint) return;
  if (sel === 'antoine') {
    hint.innerHTML = t('Antoine 参数 JSON 示例：') + '<code>{"A":8.07131,"B":1730.63,"C":233.426}</code>' + t('（水，1–100°C，P_mmHg）');
  } else if (sel === 'vogel') {
    hint.innerHTML = t('Vogel 粘度参数 JSON 示例：') + '<code>{"A":-3.7188,"B":578.919,"C":137.546,"T_min":0,"T_max":100}</code>' + t('（水，0–100°C，mPa·s）');
  } else {
    hint.innerHTML = t('多项式参数 JSON 示例：') + '<code>{"coeffs":[1000,−0.5,0.002],"x_min":0,"x_max":90}</code>' + t('（y=1000−0.5x+0.002x²，x=温度°C）');
  }
}

window._pgPropCorrAdd = async function() {
  var name    = ((document.getElementById('pgPropCorrName')   || {}).value || '').trim();
  var fluid   = ((document.getElementById('pgPropCorrFluid')  || {}).value || '').trim();
  var output  = ((document.getElementById('pgPropCorrOutput') || {}).value || '').trim();
  var type    = ((document.getElementById('pgPropCorrType')   || {}).value || 'antoine');
  var unit    = ((document.getElementById('pgPropCorrUnit')   || {}).value || '').trim() || null;
  var params  = ((document.getElementById('pgPropCorrParams') || {}).value || '').trim();
  var range   = ((document.getElementById('pgPropCorrRange')  || {}).value || '').trim() || null;
  if (!name || !fluid || !output || !params) { showToast(t('名称、流体、目标物性和参数 JSON 不能为空'), 'error'); return; }
  try { JSON.parse(params); } catch (e) { showToast(t('参数 JSON 格式错误: ') + e.message, 'error'); return; }
  if (range) { try { JSON.parse(range); } catch (e) { showToast(t('有效范围 JSON 格式错误: ') + e.message, 'error'); return; } }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.prop.upsertCorrelation({
    name: name, fluid: fluid, output_property: output, formula_type: type,
    unit: unit, params_json: params, valid_range_json: range,
  }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal(); // 新增走弹窗：成功后关闭
  showToast(t('关联式已添加'), 'success');
  await _pgDictLoadPropCorr();
};

window._pgPropCorrEdit = function(idx) {
  var c = _pgPropCorrList[idx];
  if (!c) return;
  var typeLabel = { antoine: 'Antoine 方程', polynomial: '多项式', vogel: 'Vogel 粘度' };
  var body =
    '<div style="font-size:calc(11px * var(--font-scale));color:var(--color-text-secondary,#6B7280);margin-bottom:10px">' +
      t('关联式：') + '<strong>' + escapeHtml(c.name) + '</strong>（' + escapeHtml(t(typeLabel[c.formula_type] || c.formula_type)) + '）<br>' +
      t('流体：') + escapeHtml(c.fluid) + '  ' + t('目标物性：') + escapeHtml(c.output_property) + (c.unit ? '  ' + t('单位：') + escapeHtml(c.unit) : '') +
    '</div>' +
    '<div>' + _pgDictLabel(t('参数 JSON')) +
      '<textarea id="pgPropCorrEditParams" style="width:100%;box-sizing:border-box;height:80px;font-family:monospace;font-size:calc(11px * var(--font-scale));padding:6px;background:var(--color-bg-base,#0F1117);border:1px solid var(--color-border-base);border-radius:4px;color:var(--color-text-primary)">' +
        escapeHtml(c.params_json || '{}') +
      '</textarea></div>' +
    '<div>' + _pgDictLabel(t('有效范围 JSON（可选）')) +
      '<input class="form-input" id="pgPropCorrEditRange" value="' + escapeHtml(c.valid_range_json || '') + '" style="font-size:calc(11px * var(--font-scale));width:100%;box-sizing:border-box"></div>';
  showModal(t('编辑物性关联式'), body,
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" style="margin-left:8px" ' + gwAction('pg.propCorrSaveEdit', c.id) + '>' + t('保存') + '</button>'
  );
};

window._pgPropCorrSaveEdit = async function(id) {
  var params = ((document.getElementById('pgPropCorrEditParams') || {}).value || '').trim();
  var range  = ((document.getElementById('pgPropCorrEditRange')  || {}).value || '').trim() || null;
  if (!params) { showToast(t('参数 JSON 不能为空'), 'error'); return; }
  try { JSON.parse(params); } catch (e) { showToast(t('参数 JSON 格式错误: ') + e.message, 'error'); return; }
  if (range) { try { JSON.parse(range); } catch (e) { showToast(t('有效范围 JSON 格式错误: ') + e.message, 'error'); return; } }
  var token = await _pgRequestEditToken();
  if (!token) return;
  var c = _pgPropCorrList.find(function(x){ return x.id === id; });
  if (!c) { showToast(t('关联式不存在'), 'error'); return; }
  var res = await window.api.prop.upsertCorrelation({
    id: id, name: c.name, fluid: c.fluid, output_property: c.output_property,
    formula_type: c.formula_type, unit: c.unit, params_json: params, valid_range_json: range,
  }, token);
  if (!res || res.ok === false) { showToast(t('保存失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  closeModal();
  showToast(t('关联式已更新'), 'success');
  await _pgDictLoadPropCorr();
};

window._pgPropCorrDelete = function(id) {
  showModal(t('确认删除'),
    '<div style="font-size:calc(13px * var(--font-scale))">' + t('确认删除该物性关联式？此操作不可恢复。') + '</div>',
    '<button class="btn btn-outline" ' + gwAction('app.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-danger" style="margin-left:8px" ' + gwAction('pg.confirmPropCorrDelete', id) + '>' + t('确认删除') + '</button>'
  );
};

window._pgDoPropCorrDelete = async function(id) {
  var token = await _pgRequestEditToken();
  if (!token) return;
  var res = await window.api.prop.deleteCorrelation(id, token);
  if (!res || res.ok === false) { showToast(t('删除失败：') + gwApiErr(res, t('未知错误')), 'error'); return; }
  showToast(t('关联式已删除'), 'success');
  await _pgDictLoadPropCorr();
};

/* ══════════════════════════════════════════════════════════════════════════
 * P1-4 事件委托注册（gwRegisterActions）——本页 179 处内联事件收口。
 * handler 只薄转调原全局函数，不重写业务逻辑；原 this.value/this.checked 一律改读
 * 尾参 el（el.value/el.checked）；原显式传 event 的改读尾参 ev。
 * ══════════════════════════════════════════════════════════════════════════ */
gwRegisterActions({
  // D1：权威证据快照空态的去处——快照由导入流水线走到"确认批次 → 建任务"时自动冻结。
  'pg.gotoIngestPipeline': function () { switchPage('page-data-gateway'); },
  // ── 工具栏 ──────────────────────────────────────────────────────────────
  'pg.processFilterChange': function (el) { pgOnProcessFilterChange(el.value); },
  'pg.viewModeChange': function (el) { pgOnViewModeChange(el.value); },
  'pg.overlaySnapshotChange': function () { _pgInvalidateOverlayRequest(); _pgInvalidateReplayRequest(); _pgOverlaySnapshotId = null; _pgClearReplayPanel(); _pgClearRootCausePath(t('已切换证据快照，请加载叠加')); _pgOverlayStatus(t('已切换证据快照，请加载叠加')); },
  'pg.replayCursorChange': function (el) { pgReplayCursorChange(el.value); },
  'pg.setDefaultProcess': function () { pgSetDefaultProcess(); },
  'pg.returnToEditor': function () { pgReturnToEditor(); },
  'pg.fitView': function () { pgFitView(); },
  'pg.zoomIn': function () { pgZoomIn(); },
  'pg.zoomOut': function () { pgZoomOut(); },
  'pg.zoomFit': function () { pgZoomFit(); },
  'pg.zoomReset': function () { pgZoomReset(); },
  'pg.reload': function () { pgReload(); },
  'pg.loadDataOverlay': function () { pgLoadDataOverlay(); },
  'pg.clearDataOverlay': function () { pgClearDataOverlay(); },
  'pg.openTaskFromSubgraph': function () { pgOpenTaskFromSubgraph(); },
  'pg.createTaskFromSubgraph': function () { pgCreateTaskFromSubgraph(); },
  'pg.openVersionMoc': function () { pgOpenVersionMoc(); },
  'pg.runRootCausePath': function () { pgRunRootCausePath(); },
  'pg.runPhysicsValidation': function () { pgRunPhysicsValidation(); },
  'pg.runReadiness': function () { pgRunReadiness(); },
  'pg.exportDrawing': function () { pgExportDrawing(); },
  'pg.toggleGraphMgmtMenu': function (el, ev) { pgToggleGraphMgmtMenu(ev); },
  'pg.importDxf': function () { pgImportDxf(); },
  'pg.toggleDictDrawer': function () { pgToggleDictDrawer(); },
  'pg.openDeviceEventPanel': function () { pgOpenDeviceEventPanel(); },
  'pg.toggleFlowAnim': function () { pgToggleFlowAnim(); },
  'pg.enterEditMode': function () { pgEnterEditMode(); },
  'pg.exitEditMode': function () { pgExitEditMode(); },
  'pg.undo': function () { pgUndo(); },
  'pg.toggleStencil': function () { pgToggleStencil(); },
  'pg.addNodeDialog': function () { pgAddNodeDialog(); },
  'pg.doAddNodeFromDialog': function () { window._pgDoAddNodeFromDialog(); },
  'pg.openCodeRuleEditor': function () { pgOpenCodeRuleEditor(); },
  'pg.saveChanges': function () { pgSaveChanges(); },
  // #7 图谱管理菜单：先关菜单再执行动作，白名单派发（仿 pgRunContextAction 风格，禁 window[key]() 动态调用）
  'pg.mgmt': function (key) {
    _pgCloseGraphMgmtMenu();
    if (key === 'checkRetirement') pgCheckRetirement();
    else if (key === 'importIndustryPack') pgImportIndustryPack();
    else if (key === 'importBundledPack') pgImportBundledPack();
    else if (key === 'exportCurrentProcess') pgExportCurrentProcess();
    else if (key === 'resetToBuiltin') pgResetToBuiltin();
  },
  'pg.retireOldTables': function () { closeModal(); setTimeout(pgRetireOldTables, 100); },
  'pg.importBundledPack': function () { pgImportBundledPack(); },

  // ── 字典抽屉 tab ────────────────────────────────────────────────────────
  'pg.dictSwitchTab': function (tabId) { _pgDictSwitchTab(tabId); },

  // ── 节点详情面板 ────────────────────────────────────────────────────────
  'pg.closeDetail': function () { pgCloseDetail(); },
  'pg.inspectorSaveBasic': function (nodeId) { pgInspectorSaveBasic(nodeId); },
  'pg.inspectorOpenMetricPicker': function (nodeId) { pgInspectorOpenMetricPicker(nodeId); },
  'pg.openStartCycleModal': function (nodeId) { pgOpenStartCycleModal(nodeId); },
  'pg.refreshNodeLoss': function (nodeId, el) { pgRefreshNodeLoss(nodeId, el.value); },
  'pg.onAreaSelectChange': function (nodeId) { window._pgOnAreaSelectChange(nodeId); },
  'pg.onClassSelectChange': function (nodeId) { window._pgOnClassSelectChange(nodeId); },

  // ── 画布右键菜单（③：class 悬停 + gwAction 点击，原上下文动作白名单派发属性不动）──
  'pg.runContextAction': function (el) { pgRunContextAction(el); },

  // ── 连线弹窗 ────────────────────────────────────────────────────────────
  'pg.updateConnToPortHtml': function () { window._pgUpdateConnToPortHtml(); },
  'pg.doConnect': function () { window._pgDoConnect(); },
  'pg.saveEdgePorts': function (edgeId, tokenStr) { window._pgSaveEdgePorts(edgeId, tokenStr); },

  // ── DXF 导入 ────────────────────────────────────────────────────────────
  'pg.dxfCancelImport': function () { pgDxfCancelImport(); },
  'pg.dxfConfirmImport': function () { pgDxfConfirmImport(); },

  // ── 测点标定 / 绑定 ─────────────────────────────────────────────────────
  'pg.metricInspectState': function (nodeId, fieldCode, processCode) { pgMetricInspectState(nodeId, fieldCode, processCode); },
  'pg.metricEditMeasurement': function (nodeId, fieldCode) { pgMetricEditMeasurement(nodeId, fieldCode); },
  'pg.metricSaveMeasurement': function (fieldCode, nodeId) { pgMetricSaveMeasurement(fieldCode, nodeId); },
  'pg.metricSetCalibration': function (nodeId, fieldCode, calDate) { pgMetricSetCalibration(nodeId, fieldCode, calDate); },
  'pg.inspectorUnbindMetric': function (nodeId, fieldCode) { pgInspectorUnbindMetric(nodeId, fieldCode); },
  'pg.metricSaveCalibration': function (nodeId, fieldCode) { pgMetricSaveCalibration(nodeId, fieldCode); },
  'pg.filterFieldPicker': function (nodeId) { window._pgFilterFieldPicker(nodeId); },
  'pg.inspectorQuickCreateField': function (nodeId, nodeType) { pgInspectorQuickCreateField(nodeId, nodeType); },
  'pg.pickerUnbindField': function (nodeId, fieldCode) { pgPickerUnbindField(nodeId, fieldCode); },
  'pg.inspectorBindField': function (nodeId, fieldCode) { pgInspectorBindField(nodeId, fieldCode); },

  // ── 操作周期 ────────────────────────────────────────────────────────────
  'pg.endCycle': function (nodeId, cycleId) { pgEndCycle(nodeId, cycleId); },
  'pg.openResetBaselineModal': function (nodeId) { pgOpenResetBaselineModal(nodeId); },
  'pg.deleteCycle': function (nodeId, cycleId) { pgDeleteCycle(nodeId, cycleId); },
  // 原分页箭头两条语句（置页码 + 重渲）已抽成 _pgGotoCycleHistoryPage，见其定义处注释
  'pg.cycleHistoryPage': function (nodeId, page) { _pgGotoCycleHistoryPage(nodeId, page); },
  'pg.doStartCycle': function (nodeId) { pgDoStartCycle(nodeId); },
  'pg.doResetBaseline': function (nodeId) { pgDoResetBaseline(nodeId); },

  // ── 行业包导入 ──────────────────────────────────────────────────────────
  'pg.doImportPack': function (text, processExists, processCode, packName) { pgDoImportPack(text, processExists, processCode, packName); },
  'pg.doImportBundled': function (fileName, imported, processCode) { pgDoImportBundled(fileName, imported, processCode); },
  'pg.filterPackCards': function (el) { window._pgFilterPackCards(el.value); },

  // ── 区域 / 工段管理弹窗 ─────────────────────────────────────────────────
  'pg.deleteAreaDef': function (areaCode) { window._pgDeleteAreaDef(areaCode); },
  'pg.deleteStageDef': function (stageCode) { window._pgDeleteStageDef(stageCode); },
  'pg.areaStageTab': function (tab) { window._pgAreaStageTab(tab); },
  'pg.addAreaDef': function () { window._pgAddAreaDef(); },
  'pg.addStageDef': function () { window._pgAddStageDef(); },
  'pg.closeAreaStageModal': function () { closeModal(); _pgLoadAreaStageDefs(); },

  // ── 位号编号规则编辑器 ──────────────────────────────────────────────────
  'pg.previewCode': function (type) { window._pgPreviewCode(type); },
  'pg.insertCodeToken': function (token) { window._pgInsertCodeToken(token); },
  'pg.resetCodeRule': function () { window._pgResetCodeRule(); },
  'pg.saveCodeRule': function () { window._pgSaveCodeRule(); },

  // ── 字典管理：混合委托（⑤：原字典动作白名单派发属性不动）──────────────
  'pg.runDictAction': function (el) { pgRunDictAction(el); },
  // 原 onchange 内联多语句（切只读 + 切背景色 + 勾选清空聚焦）已抽成 _pgToggleCustomCode
  'pg.toggleCustomCode': function (inputId, el) { _pgToggleCustomCode(inputId, el.checked); },
  'pg.recodeByName': function (codeId, fallbackPx, el) { window._pgRecodeByName(codeId, el.value, fallbackPx); },
  'pg.dictTabSearch': function (panelId, el) { window._pgDictTabSearch(panelId, el.value); },

  // 区域
  'pg.dictOpenAreaEditor': function (areaCode) { pgDictOpenAreaEditor(areaCode); },
  'pg.dictDeleteArea': function (areaCode) { pgDictDeleteArea(areaCode); },
  'pg.dictSaveAreaEditor': function () { pgDictSaveAreaEditor(); },
  // 工段
  'pg.dictOpenStageEditor': function (stageCode) { pgDictOpenStageEditor(stageCode); },
  'pg.dictDeleteStage': function (stageCode) { pgDictDeleteStage(stageCode); },
  'pg.dictSaveStageEditor': function () { pgDictSaveStageEditor(); },
  // 原料
  'pg.dictToggleRawMetrics': function (id) { pgDictToggleRawMetrics(id); },
  'pg.dictOpenRawEditor': function (id) { pgDictOpenRawEditor(id); },
  'pg.dictDeleteRaw': function (id) { pgDictDeleteRaw(id); },
  'pg.dictSaveRawEditor': function () { pgDictSaveRawEditor(); },
  'pg.dictDeleteRawMetric': function (id, catalogId) { pgDictDeleteRawMetric(id, catalogId); },
  'pg.dictAddRawMetric': function (catalogId) { pgDictAddRawMetric(catalogId); },
  // 产品
  'pg.dictToggleProductMetrics': function (id) { pgDictToggleProductMetrics(id); },
  'pg.dictOpenProductEditor': function (productCode) { pgDictOpenProductEditor(productCode); },
  'pg.dictDeleteProduct': function (productCode) { pgDictDeleteProduct(productCode); },
  'pg.dictSaveProductEditor': function () { pgDictSaveProductEditor(); },
  'pg.dictDeleteProductMetric': function (id, productId) { pgDictDeleteProductMetric(id, productId); },
  'pg.dictAddProductMetric': function (productId) { pgDictAddProductMetric(productId); },
  // 字段
  'pg.dictOpenFieldEditor': function (fieldCode) { pgDictOpenFieldEditor(fieldCode); },
  'pg.dictDeleteField': function (fieldCode) { pgDictDeleteField(fieldCode); },
  'pg.dictFilterFields': function (el) { window._pgDictFilterFields(el.value); },
  'pg.dictDeriveEconomics': function () { pgDictDeriveEconomics(); },
  'pg.feToggleCatSections': function () { window._pgFeToggleCatSections(); },
  'pg.fillComputeExpr': function (el) { window._pgFillComputeExpr(el.value); el.selectedIndex = 0; },
  'pg.dictEstimateLag': function (fieldCode) { window.pgDictEstimateLag(fieldCode); },
  'pg.monoAddRow': function () { pgMonoAddRow(); },
  'pg.monoRemoveRow': function (idx) { pgMonoRemoveRow(idx); },
  'pg.dictSaveFieldEditor': function () { pgDictSaveFieldEditor(); },
  // 设备类目
  'pg.dictEditEquipClass': function (classCode) { pgDictEditEquipClass(classCode); },
  'pg.dictDeleteEquipClass': function (classCode) { pgDictDeleteEquipClass(classCode); },
  'pg.dictAddEquipClass': function () { pgDictAddEquipClass(); },
  'pg.equipApplyPreset': function (el) { window._pgEquipApplyPreset(el.value); },
  'pg.doSaveEquipClass': function (code, tokenStr) { window._pgDoSaveEquipClass(code, tokenStr); },
  // 装置事件
  'pg.deleteDeviceEvent': function (eventId) { window._pgDeleteDeviceEvent(eventId); },
  'pg.addDeviceEvent': function () { window._pgAddDeviceEvent(); },
  'pg.confirmDeleteDeviceEvent': function (eventId) { closeModal(); window._pgDoDeleteDeviceEvent(eventId); },
  // 单位
  'pg.unitDelete': function (unitCode) { window._pgUnitDelete(unitCode); },
  'pg.dictUnitSearch': function (el) { window._pgDictUnitSearch(el.value); },
  'pg.unitToggleFactor': function () { window._pgUnitToggleFactor(); },
  'pg.unitSubmitAdd': function () { window._pgUnitSubmitAdd(); },
  // 物性关联式
  'pg.propCorrEdit': function (idx) { window._pgPropCorrEdit(idx); },
  'pg.propCorrDelete': function (id) { window._pgPropCorrDelete(id); },
  'pg.propCorrApplyPreset': function (el) { window._pgPropCorrApplyPreset(el.value); },
  'pg.propCorrTypeHint': function () { _pgPropCorrTypeHint(); },
  'pg.propCorrAdd': function () { window._pgPropCorrAdd(); },
  'pg.propCorrSaveEdit': function (id) { window._pgPropCorrSaveEdit(id); },
  'pg.openPlantCalendar': function () { window.pgOpenPlantCalendar(); },
  'pg.savePlantCalendar': function (processCode) { window.pgSavePlantCalendar(processCode); },
  'pg.confirmPropCorrDelete': function (id) { closeModal(); window._pgDoPropCorrDelete(id); },
});
