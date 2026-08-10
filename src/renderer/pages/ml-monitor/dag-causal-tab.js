/* ══════════════════════════════════════════════════════════════════════════
 * 模型治理页 · 贝叶斯 DAG 因果推断 Tab
 *
 * 本文件是从 page-ml-monitor.js 原样搬出的一整个 Tab（V6.4 O64-4 补偿性重构）。
 * 搬出的理由是 M1 可维护性门的「critical 文件严格只降不升」：U3 就绪度卡片骨架
 * 统一使 page-ml-monitor.js 由 5447 行增至 5466 行，而门明令不得为过门调大基线，
 * 正确处置是把成块的功能拆成独立模块，而不是回退正当的功能改动。
 *
 * 搬迁纪律：函数体一个字节未改，仍为非模块脚本的顶层声明（因此仍是全局），
 * 调用方（renderMlMonitor / gwRegisterActions 注册表）无需改动。
 * ══════════════════════════════════════════════════════════════════════════ */

// ═══════════════════════════════════════════════════════════════════════════════
// 贝叶斯 DAG 因果推断 Tab（P-DAG：门控启用，样本量 >= 200 后解锁）
// ═══════════════════════════════════════════════════════════════════════════════

/** 构建 DAG Tab 骨架 HTML（内容由 mlDagLoadStatus 异步填充） */
function _buildDagTabHtml() {
  return '<div id="dagStatusCard" class="data-panel" style="margin-bottom:16px">' +
    '<div class="data-panel-body"><div class="loading"><div class="spinner"></div><p>' + t('正在加载状态…') + '</p></div></div>' +
  '</div>' +
  '<div id="dagResultArea"></div>';
}

/** 加载并渲染 DAG 状态卡片 */
window.mlDagLoadStatus = async function() {
  var card = document.getElementById('dagStatusCard');
  if (!card) return;
  try {
    var res = await window.api.ml.dagStatus();
    var status = (res && res.data) ? res.data : (res || {});
    var current = parseInt(status.currentCount || 0, 10);
    var required = parseInt(status.requiredCount || 200, 10);
    var unlocked = !!status.unlocked;
    var pct = Math.min(100, Math.round((current / required) * 100));

    // 读取 DAG 因果拓扑融合联动开关状态
    var fusionOn = false;
    try {
      var fusionResult = await window.api.settingsControl.getDagFusionEnabled();
      fusionOn = fusionResult && fusionResult.ok ? !!fusionResult.data : !!fusionResult;
    } catch (e) { /* 默认关 */ }

    // 进度条
    var barColor = unlocked ? 'var(--color-legacy-00e676)' : (pct >= 60 ? 'var(--color-legacy-ffd600)' : 'var(--accent)');
    var progressBar =
      '<div style="background:var(--bg-tertiary);border-radius:6px;height:10px;margin:10px 0;overflow:hidden">' +
        '<div style="height:10px;width:' + pct + '%;background:' + barColor + ';border-radius:6px;transition:width 0.4s"></div>' +
      '</div>';

    if (unlocked) {
      card.innerHTML =
        '<div class="data-panel-head">' +
          '<div class="data-panel-title">' + t('贝叶斯 DAG 因果推断引擎') + '</div>' +
          '<div class="data-panel-actions"><button class="btn btn-primary btn-sm" style="display:inline-flex;align-items:center;gap:6px" id="btnRunDag" ' + gwAction('ml.runDagAnalysis') + '>' + icon('activity',{size:13}) + t('开始因果分析') + '</button></div>' +
        '</div>' +
        '<div class="data-panel-body">' +
        '<div style="display:flex;align-items:center;gap:8px;margin-top:4px">' +
          '<span style="width:10px;height:10px;border-radius:50%;background:var(--success,#00E676);display:inline-block;flex-shrink:0"></span>' +
          '<span style="font-size:calc(13px * var(--font-scale));color:var(--success,#00E676);font-weight:600">' + t('已解锁') + '</span>' +
          '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-left:4px">' + t('基于 {n} 条结构化驳回样本', {n: current}) + '</span>' +
        '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:6px">' +
          t('算法：PC-simplified（Fisher-Z 条件独立性检验 + V-结构定向 + Meek R1）') +
          ' · ' + t('从归档任务工艺参数中挖掘变量间因果关系') +
        '</div>' +
        // 🔗 DAG 因果拓扑融合联动开关
        '<div style="margin-top:12px;padding:10px 12px;background:var(--bg-tertiary);border-radius:6px">' +
          '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px">' +
            '<div style="flex:1">' +
              '<div style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--text-primary);display:inline-flex;align-items:center;gap:6px">' + icon('activity',{size:13}) + t('因果拓扑融合至分析') + '</div>' +
              '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:2px">' + t('开启后，因果分析发现的因果边将作为低置信"推断边"（inferred_edges）注入大模型分析上下文，辅助沿真实流向反推根因') + '</div>' +
            '</div>' +
            '<label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;flex-shrink:0;margin-top:2px">' +
              '<input type="checkbox" id="dagFusionToggle" ' + (fusionOn ? 'checked' : '') + ' ' +
                gwAction.on('change', 'ml.toggleDagFusion') + ' style="width:16px;height:16px;cursor:pointer">' +
              '<span style="font-size:calc(12px * var(--font-scale));color:' + (fusionOn ? 'var(--success,#00E676)' : 'var(--text-secondary)') + ';font-weight:600">' + (fusionOn ? t('已开启') : t('已关闭')) + '</span>' +
            '</label>' +
          '</div>' +
          (fusionOn
            ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:8px;display:flex;align-items:center;gap:4px">' + icon('check',{size:12,color:'var(--success)'}) + t('融合已开启。请确保已运行过一次因果分析（下方按钮），否则暂无可融合的因果边。') + '</div>'
            : '<div style="font-size:calc(11px * var(--font-scale));color:var(--warning);margin-top:8px;display:flex;align-items:flex-start;gap:6px">' + icon('bulb',{size:13}) + '<span>' + t('功能已解锁！建议先运行一次因果分析，再开启本开关，让数据驱动的因果拓扑参与决策推理。') + '</span></div>'
          ) +
        '</div>' +
        '</div>';  // close data-panel-body
    } else {
      card.innerHTML =
        '<div class="data-panel-head"><div class="data-panel-title">' + t('贝叶斯 DAG 因果推断引擎') + '</div></div>' +
        '<div class="data-panel-body">' +
        '<div style="display:flex;align-items:center;gap:8px;margin-top:4px">' +
          icon('lock',{size:18}) +
          '<span style="font-size:calc(13px * var(--font-scale));color:var(--text-secondary)">' + t('功能未解锁 — 需要') + ' <strong style="color:var(--warning)">' + required + '</strong> ' + t('条结构化驳回样本') + '</span>' +
        '</div>' +
        progressBar +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">' +
          '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('当前：{n} 条', {n: current}) + '</span>' +
          '<span style="font-size:calc(12px * var(--font-scale));font-weight:700;color:' + barColor + '">' + pct + '%</span>' +
          '<span style="font-size:calc(12px * var(--font-scale));color:var(--text-muted)">' + t('目标：{n} 条', {n: required}) + '</span>' +
        '</div>' +
        '<div style="background:var(--bg-tertiary);border-radius:6px;padding:10px 12px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
          '<div style="font-weight:600;color:var(--text-primary);margin-bottom:6px;display:flex;align-items:center;gap:6px">' + icon('bulb',{size:13}) + t('如何加速积累') + '</div>' +
          '<div>• ' + t('在「决策分析中心」驳回 AI 建议时，务必选择结构化驳回原因（设备/排产/原料/安全等）') + '</div>' +
          '<div>• ' + t('每次驳回至少选择 1 个子类标签，确保标签不为空') + '</div>' +
          '<div>• ' + t('当前进度：仍需') + ' <strong style="color:var(--accent)">' + Math.max(0, required - current) + '</strong> ' + t('条记录达到解锁条件') + '</div>' +
        '</div>' +
        '</div>';  // close data-panel-body
    }
  } catch (e) {
    card.innerHTML =
      '<div class="data-panel-body">' + gwEmpty({ icon: 'alert', title: t('无法加载状态'), desc: e.message || t('未知错误') }) + '</div>';
  }
};

/** 切换 DAG 因果拓扑融合联动开关 */
window.mlToggleDagFusion = async function(checked) {
  try {
    if (!currentUserInfo || currentUserInfo.role !== 'admin') { showToast(t('仅管理员可修改因果拓扑融合开关'), 'error'); return; }
    var result = await window.withCapability(
      'settings.control.admin', t('修改因果拓扑融合开关需要管理员二次验证'),
      function(token) { return window.api.settingsControl.setDagFusionEnabled(!!checked, token); }
    );
    if (result === null) return;
    window.clearCapabilityTokenCache('settings.control.admin');
    if (!result || result.ok === false) throw new Error(result && result.errorMsg || t('设置失败'));
    showToast(checked ? t('因果拓扑融合已开启，将注入后续分析') : t('因果拓扑融合已关闭'), checked ? 'success' : 'info');
    mlDagLoadStatus(); // 刷新卡片以更新开关文案
  } catch (e) {
    showToast(t('设置失败：') + (e.message || t('未知错误')), 'error');
  }
};

/** 运行 DAG 因果分析 */
window.mlRunDagAnalysis = async function() {
  var btn = document.getElementById('btnRunDag');
  var resultEl = document.getElementById('dagResultArea');
  if (btn) { btn.disabled = true; btn.innerHTML = icon('clock',{size:13}) + ' ' + t('分析中（可能需要 15-60s）…'); }
  if (resultEl) {
    resultEl.innerHTML =
      '<div class="data-panel"><div class="loading"><div class="spinner"></div>' +
      '<p>' + t('正在运行 PC 算法（Fisher-Z 条件独立性检验 + 因果边定向）…') + '</p></div></div>';
  }
  try {
    var res = await window.api.ml.dagAnalysis();
    // ipcOk 包装
    var data = (res && res.data) ? res.data : res;
    if (!data || !data.ok) {
      var errMsg = gwApiErr(data, gwApiErr(res, t('分析失败')));
      if (resultEl) resultEl.innerHTML =
        '<div class="data-panel"><div class="empty-state" style="color:var(--danger)"><p>' +
        escapeHtml(errMsg) + '</p></div></div>';
      return;
    }
    // T8：同时拉取 BBN 驳回驱动边
    var bbnEdges = [];
    try {
      var bbnRes = await window.api.ml.getCausalEdges();
      bbnEdges = (bbnRes && bbnRes.data) ? bbnRes.data : (bbnRes || []);
    } catch (e2) { /* BBN 边加载失败不影响主流程 */ }
    if (resultEl) resultEl.innerHTML = _buildDagResultHtml(data, bbnEdges);
  } catch (e) {
    if (resultEl) resultEl.innerHTML =
      '<div class="data-panel"><div class="empty-state" style="color:var(--danger)"><p>' + t('调用失败: ') +
      escapeHtml(e.message || '') + '</p></div></div>';
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = icon('activity',{size:13}) + ' ' + t('开始因果分析'); }
  }
};

/** 构建 DAG 分析结果 HTML（边表 + SVG 图） */
function _buildDagResultHtml(data, bbnEdges) {
  var nodes = data.nodes || [];
  var edges = data.edges || [];
  bbnEdges = bbnEdges || [];
  var causalCount = edges.filter(function(e) { return e.direction === 'causal'; }).length;
  var undeterCount = edges.length - causalCount;

  var html = gwPanel({
    title: t('因果分析概览'),
    icon: 'chart',
    body: '<div class="detail-grid">' +
      '<div class="detail-item"><div class="label">' + t('样本数') + '</div><div class="value" style="font-family:var(--font-mono)">' + escapeHtml(data.n_samples) + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('分析变量') + '</div><div class="value" style="font-family:var(--font-mono)">' + nodes.length + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('PC 因果边') + '</div><div class="value" style="color:var(--success,#00E676);font-family:var(--font-mono)">' + causalCount + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('待定向边') + '</div><div class="value" style="color:var(--warning,#FFD600);font-family:var(--font-mono)">' + undeterCount + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('BBN 驳回边') + '</div><div class="value" style="color:var(--color-legacy-7c3aed);font-family:var(--font-mono)">' + bbnEdges.length + '</div></div>' +
      '<div class="detail-item"><div class="label">' + t('算法') + '</div><div class="value" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(data.algorithm || '-') + '</div></div>' +
    '</div>'
  });

  // SVG 可视化（叠加 BBN 边）
  if (nodes.length >= 2 && (edges.length > 0 || bbnEdges.length > 0)) {
    html += gwPanel({
      title: t('因果图可视化'),
      icon: 'activity',
      actions: '<div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
          '<span><svg width="20" height="8"><line x1="0" y1="4" x2="20" y2="4" stroke="var(--color-legacy-00e676)" stroke-width="2"/></svg> ' + t('PC 已定向因果边') + '</span>' +
          '<span><svg width="20" height="8"><line x1="0" y1="4" x2="20" y2="4" stroke="var(--color-legacy-ffd600)" stroke-width="1.5" stroke-dasharray="4,3"/></svg> ' + t('PC 待定向边') + '</span>' +
          '<span><svg width="20" height="8"><line x1="0" y1="4" x2="20" y2="4" stroke="var(--color-legacy-7c3aed)" stroke-width="2" stroke-dasharray="3,2"/></svg> ' + t('BBN 驳回驱动边') + '</span>' +
        '</div>',
      body: _buildDagSvg(nodes, edges, bbnEdges),
      flush: true
    });
  }

  // PC 边列表表格
  var _pcEdgesHead = '<div class="data-panel"><div class="data-panel-head"><div class="data-panel-title">' + icon('list',{size:14,cls:'data-panel-title-icon'}) + t('PC 因果边明细') + '</div>' +
    '<div class="data-panel-actions" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('按相关强度排序，共 {n} 条', {n: data.n_edges_total}) +
    (data.n_edges_total > 50 ? t('（仅显示前 50 条）') : '') + '</div></div><div class="data-panel-body">';
  html += _pcEdgesHead;

  if (!edges.length) {
    html += '<div class="empty-state" style="padding:16px"><p>' + t('未发现显著因果关系（可尝试增加样本量或调整 alpha）') + '</p></div>';
  } else {
    // 四.6：定高滚动容器 + 表头固定，避免边数多时表格无限下拉撑长页面
    html += '<div style="max-height:340px;overflow:auto;border:1px solid var(--border-color,var(--border));border-radius:6px">' +
      '<table class="data-table"><thead class="sticky-head"><tr>' +
      '<th>' + t('原因变量（From）') + '</th><th>' + t('结果变量（To）') + '</th><th>' + t('相关强度') + '</th><th>' + t('方向状态') + '</th>' +
      '</tr></thead><tbody>';
    edges.forEach(function(edge) {
      var dirBadge = edge.direction === 'causal'
        ? '<span style="color:var(--success,#00E676);font-weight:600">→ ' + t('因果') + '</span>'
        : '<span style="color:var(--warning,#FFD600)">⟷ ' + t('待定') + '</span>';
      var strengthPct = Math.round((edge.strength || 0) * 100);
      var strengthBar =
        '<div style="display:flex;align-items:center;gap:6px">' +
          '<div style="flex:1;height:6px;background:var(--bg-tertiary);border-radius:3px;overflow:hidden">' +
            '<div style="height:6px;width:' + strengthPct + '%;background:var(--accent);border-radius:3px"></div>' +
          '</div>' +
          '<span style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale));width:36px">' + escapeHtml(edge.strength) + '</span>' +
        '</div>';
      html += '<tr>' +
        '<td style="font-size:calc(12px * var(--font-scale));color:var(--accent)">' + _mlFieldLabel(edge.from, { unit: false }) + '</td>' +
        '<td style="font-size:calc(12px * var(--font-scale))">' + _mlFieldLabel(edge.to, { unit: false }) + '</td>' +
        '<td style="min-width:120px">' + strengthBar + '</td>' +
        '<td>' + dirBadge + '</td>' +
      '</tr>';
    });
    html += '</tbody></table></div>';
  }
  html += '</div></div>';  // close data-panel-body + data-panel

  // BBN 驳回驱动边列表
  html += '<div class="data-panel"><div class="data-panel-head"><div class="data-panel-title" style="color:var(--color-legacy-7c3aed)">' + icon('activity',{size:14,cls:'data-panel-title-icon'}) + t('BBN 驳回驱动边') + '</div>' +
    '<div class="data-panel-actions" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + t('每次专家驳回后 Laplace 平滑增量更新，体现"越用越像老总工"的因果积累') + '</div>' +
  '</div><div class="data-panel-body">';
  if (!bbnEdges.length) {
    html += gwEmpty({ icon: 'activity', title: t('暂无 BBN 驳回边'), desc: t('专家驳回 AI 建议时自动积累') });
  } else {
    // 四.6：BBN 驳回边表同样定高滚动 + 表头固定
    html += '<div style="max-height:340px;overflow:auto;border:1px solid var(--border-color,var(--border));border-radius:6px">' +
      '<table class="data-table"><thead class="sticky-head"><tr>' +
      '<th>' + t('父节点（Parent）') + '</th><th>' + t('子节点（Child）') + '</th><th>P(child|parent)</th><th>' + t('样本数') + '</th><th>' + t('边类型') + '</th>' +
      '</tr></thead><tbody>';
    var _bbnEdgeTypeLabels = { positive: t('正相关'), negative: t('负相关'), inhibits: t('抑制'), activates: t('激活'), inferred: t('推断'), unknown: t('未知') };
    bbnEdges.forEach(function(e) {
      var pPct = Math.round((e.p_value || 0) * 100);
      var pBar =
        '<div style="display:flex;align-items:center;gap:6px">' +
          '<div style="flex:1;height:6px;background:var(--bg-tertiary);border-radius:3px;overflow:hidden">' +
            '<div style="height:6px;width:' + pPct + '%;background:var(--color-legacy-7c3aed);border-radius:3px"></div>' +
          '</div>' +
          '<span style="font-family:var(--font-mono);font-size:calc(11px * var(--font-scale));width:40px">' + (e.p_value || 0).toFixed(3) + '</span>' +
        '</div>';
      var _pf = _mlResolveField(e.parent); var parentLabel = (_pf && _pf.name) || e.parent;
      var _cf = _mlResolveField(e.child);  var childLabel  = (_cf && _cf.name)  || e.child;
      var edgeTypeLabel = _bbnEdgeTypeLabels[e.edge_type] || escapeHtml(e.edge_type || 'inferred');
      html += '<tr>' +
        '<td style="text-align:left;color:var(--color-legacy-7c3aed)" title="' + escapeHtml(e.parent) + '">' + escapeHtml(parentLabel) + '</td>' +
        '<td style="text-align:left" title="' + escapeHtml(e.child) + '">' + escapeHtml(childLabel) + '</td>' +
        '<td style="min-width:130px">' + pBar + '</td>' +
        '<td class="mono" style="text-align:center">' + (e.sample_count || 0) + '</td>' +
        '<td><span style="font-size:calc(10px * var(--font-scale));padding:1px 6px;border-radius:4px;background:color-mix(in srgb, var(--color-legacy-7c3aed) 12%, transparent);color:var(--color-legacy-7c3aed)">' + edgeTypeLabel + '</span></td>' +
      '</tr>';
    });
    html += '</tbody></table></div>';
  }
  html += '</div></div>';  // close data-panel-body + data-panel
  return html;
}

/**
 * 构建 DAG SVG 内联图（网格布局，节点为圆+标签，边为带箭头连线）
 * 最多展示 15 个节点（超出截取）
 * bbnEdges: BBN 驳回驱动边数组（每项含 parent/child/p_value）
 */
function _buildDagSvg(nodes, edges, bbnEdges) {
  bbnEdges = bbnEdges || [];
  var MAX_NODES = 15;

  // 合并 PC 节点 + BBN 节点，确保 BBN 中出现的节点也在图中
  var allNodeNames = nodes.slice(0, MAX_NODES);
  var nodeNameSet = new Set(allNodeNames);
  bbnEdges.forEach(function(be) {
    if (!nodeNameSet.has(be.parent) && allNodeNames.length < MAX_NODES) { allNodeNames.push(be.parent); nodeNameSet.add(be.parent); }
    if (!nodeNameSet.has(be.child)  && allNodeNames.length < MAX_NODES) { allNodeNames.push(be.child);  nodeNameSet.add(be.child);  }
  });

  var visNodes = allNodeNames;
  var nodeSet = nodeNameSet;

  // 过滤出涉及可见节点的边
  var visEdges = edges.filter(function(e) { return nodeSet.has(e.from) && nodeSet.has(e.to); });
  var visBbnEdges = bbnEdges.filter(function(e) { return nodeSet.has(e.parent) && nodeSet.has(e.child); });

  var N = visNodes.length;
  // 网格参数
  var cols = Math.min(N, 5);
  var rows = Math.ceil(N / cols);
  var cellW = 140, cellH = 80;
  var nodeR = 20;
  var svgW = cols * cellW + 40;
  var svgH = rows * cellH + 40;

  // 节点位置映射
  var pos = {};
  visNodes.forEach(function(name, idx) {
    var col = idx % cols;
    var row = Math.floor(idx / cols);
    pos[name] = { x: 30 + col * cellW + cellW / 2, y: 30 + row * cellH + cellH / 2 };
  });

  var defs =
    '<defs>' +
      '<marker id="arrowG" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">' +
        '<path d="M0,0 L0,6 L8,3 z" fill="var(--color-legacy-00e676)"/>' +
      '</marker>' +
      '<marker id="arrowY" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">' +
        '<path d="M0,0 L0,6 L8,3 z" fill="var(--color-legacy-ffd600)"/>' +
      '</marker>' +
      '<marker id="arrowP" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">' +
        '<path d="M0,0 L0,6 L8,3 z" fill="var(--color-legacy-7c3aed)"/>' +
      '</marker>' +
    '</defs>';

  // 绘制 PC 边
  var edgesHtml = '';
  visEdges.forEach(function(edge) {
    var p1 = pos[edge.from];
    var p2 = pos[edge.to];
    if (!p1 || !p2) return;
    var dx = p2.x - p1.x, dy = p2.y - p1.y;
    var dist = Math.sqrt(dx * dx + dy * dy) || 1;
    var ux = dx / dist, uy = dy / dist;
    var x1 = p1.x + ux * nodeR, y1 = p1.y + uy * nodeR;
    var x2 = p2.x - ux * (nodeR + 6), y2 = p2.y - uy * (nodeR + 6);
    if (edge.direction === 'causal') {
      edgesHtml += '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '"' +
        ' stroke="var(--color-legacy-00e676)" stroke-width="1.5" marker-end="url(#arrowG)" opacity="0.8"/>';
    } else {
      edgesHtml += '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '"' +
        ' stroke="var(--color-legacy-ffd600)" stroke-width="1.2" stroke-dasharray="4,3" marker-end="url(#arrowY)" opacity="0.6"/>';
    }
  });

  // 叠加 BBN 驳回驱动边（紫色虚线，粗细随 p_value 变化）
  visBbnEdges.forEach(function(be) {
    var p1 = pos[be.parent];
    var p2 = pos[be.child];
    if (!p1 || !p2) return;
    var dx = p2.x - p1.x, dy = p2.y - p1.y;
    var dist = Math.sqrt(dx * dx + dy * dy) || 1;
    var ux = dx / dist, uy = dy / dist;
    // 稍微偏移，避免与 PC 边完全重叠
    var ox = -uy * 4, oy = ux * 4;
    var x1 = p1.x + ux * nodeR + ox, y1 = p1.y + uy * nodeR + oy;
    var x2 = p2.x - ux * (nodeR + 6) + ox, y2 = p2.y - uy * (nodeR + 6) + oy;
    var sw = 1 + (be.p_value || 0.5) * 2;  // 线宽随概率变化（1~3px）
    edgesHtml += '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '"' +
      ' stroke="var(--color-legacy-7c3aed)" stroke-width="' + sw.toFixed(1) + '" stroke-dasharray="3,2" marker-end="url(#arrowP)" opacity="0.75">' +
      '<title>BBN：' + escapeHtml(_mlFieldText(be.parent, { unit: false })) + ' → ' + escapeHtml(_mlFieldText(be.child, { unit: false })) + '  P=' + (be.p_value || 0).toFixed(3) + '  n=' + (be.sample_count || 0) + '</title>' +
    '</line>';
  });

  // 绘制节点
  var nodesHtml = '';
  visNodes.forEach(function(name) {
    var p = pos[name];
    var disp = _mlFieldText(name, { unit: false });
    var label = disp.length > 10 ? disp.slice(0, 9) + '…' : disp;
    nodesHtml +=
      '<circle cx="' + p.x + '" cy="' + p.y + '" r="' + nodeR + '"' +
        ' fill="var(--bg-card)" stroke="var(--accent)" stroke-width="1.5"/>' +
      '<title>' + escapeHtml(disp + '（' + name + '）') + '</title>' +
      '<text x="' + p.x + '" y="' + (p.y + 4) + '"' +
        ' text-anchor="middle" font-size="9" fill="var(--text-primary)">' +
        escapeHtml(label) + '</text>';
  });

  var truncNote = N < nodes.length
    ? '<text x="' + (svgW / 2) + '" y="' + (svgH - 4) + '"' +
        ' text-anchor="middle" font-size="9" fill="var(--text-muted)">' + t('（仅展示前 ') + MAX_NODES + t(' 个节点）') + '</text>'
    : '';

  return '<div style="overflow-x:auto;padding:8px 0">' +
    '<svg width="' + svgW + '" height="' + svgH + '" xmlns="http://www.w3.org/2000/svg" style="display:block;max-width:100%">' +
      defs + edgesHtml + nodesHtml + truncNote +
    '</svg></div>';
}
