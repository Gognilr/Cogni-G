// ============================================================
// 上下文预览 — 依赖: app.js 核心工具函数
// ============================================================

async function renderContextView() {
  var el = getPageContentEl();
  if (!el) return;
  var origin = window._contextViewOrigin === 'page-feedback-center' ? 'page-feedback-center' : 'page-task-center';
  var originLabel = origin === 'page-feedback-center' ? t('返回反馈结果中心') : t('返回分析任务中心');
  var html =
    '<div class="page-container flex-col overflow-y-auto">' +
    // 问题#21：本页无侧边栏导航入口（仅从任务/反馈菜单进入），补「返回」按钮避免无法回到主页面
    '<div style="max-width:48rem;margin:0 auto;width:100%;padding-top:16px"><button class="gw-btn-outline" ' + gwAction('ctx.returnToOrigin') + '>← ' + originLabel + '</button></div>' +
    '<div style="max-width:48rem;margin:0 auto;width:100%;padding-bottom:40px">' +
    '<div class="gw-card p-8 flex flex-col gap-6">' +
    '<div class="form-group-gw">' +
      '<label>' + t('任务 ID') + '</label>' +
      '<div style="display:flex;gap:8px">' +
        '<input class="gw-input" id="ctxTaskId" type="number" placeholder="' + escapeHtml(t('输入任务ID')) + '" style="max-width:200px">' +
        '<button class="gw-btn primary" ' + gwAction('ctx.load') + '>' + t('加载') + '</button>' +
      '</div>' +
    '</div>' +
    '<div id="ctxResult">' + gwEmpty({ icon: 'chart', title: t('输入任务ID并加载以预览上下文数据') }) + '</div>' +
    '</div></div></div>';
  el.innerHTML = html;
}

window.contextReturnToOrigin = function() {
  switchPage(window._contextViewOrigin === 'page-feedback-center' ? 'page-feedback-center' : 'page-task-center');
};

window.loadContextView = async function() {
  var taskId = parseInt(document.getElementById('ctxTaskId').value, 10);
  if (!taskId) { showToast(t('请输入任务ID'), 'error'); return; }
  var resultEl = document.getElementById('ctxResult');
  resultEl.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + t('正在构建上下文...') + '</p></div>';
  showProgress(t('构建六层数据包'));
  updateProgress(10, t('读取任务数据...'));
  try {
    updateProgress(30, t('构建上下文结构...'));
    var pkg = await window.api.context.build(taskId);
    updateProgress(55, t('执行脱敏流水线...'));
    var desenPkg = await window.api.desensitization.pipelineProcess(taskId);
    // B3 外发可见化 pre-flight：拉取逐字段脱敏级别 + DP 预算 + 有效路由/沙箱态（只读）
    updateProgress(75, t('生成外发预检...'));
    var preflightHtml = '';
    try { preflightHtml = await _buildOutboundPreflight(taskId); } catch (e) { preflightHtml = ''; }
    updateProgress(90, t('渲染预览...'));
    var rules = desenPkg.layer6_constraint_boundary || [];
    var resultHtml = preflightHtml + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">';
    resultHtml += buildContextSection(t('任务摘要'), desenPkg.task_summary);
    resultHtml += buildContextSection(t('数据质量'), { 评分: desenPkg.data_quality && desenPkg.data_quality.overall_score ? (desenPkg.data_quality.overall_score * 100).toFixed(0) + '%' : 'N/A', 标记数: desenPkg.data_quality && desenPkg.data_quality.flags ? desenPkg.data_quality.flags.length : 0 });
    resultHtml += buildContextSection(t('L1-装置区域'), desenPkg.layer1_static);
    resultHtml += buildContextSection(t('L2-原料条件'), desenPkg.layer2_raw_material);
    resultHtml += buildContextSection(t('L3-工艺动态'), t('{n} 个区域', { n: (desenPkg.layer3_process_dynamic || []).length }));
    resultHtml += buildContextSection(t('L4-中间产物'), t('{n} 项指标', { n: (desenPkg.layer4_intermediate || []).length }));
    resultHtml += buildContextSection(t('L5-产品质量'), t('{n} 项指标', { n: (desenPkg.layer5_product_quality || []).length }));
    resultHtml += buildContextSection(t('L6-约束边界'), t('{n} 条约束', { n: rules.length }));
    resultHtml += buildContextSection(t('事件'), t('{n} 条事件', { n: (desenPkg.events || []).length }));
    resultHtml += buildContextSection(t('质量滞后'), t('{n} 条配置', { n: (desenPkg.lag_config || []).length }));
    resultHtml += buildContextSection(t('脱敏说明'), (desenPkg.desensitization_note || '').substring(0, 200) + '...');
    resultHtml += '</div>';
    resultEl.innerHTML = resultHtml;
    hideProgress();
  } catch (e) {
    hideProgress();
    resultEl.innerHTML = gwEmpty({ icon: 'alert', title: t('加载失败'), desc: e.message || '' });
  }
};

function buildContextSection(title, data) {
  var contentHtml = '';
  if (typeof data === 'string' || typeof data === 'number') {
    contentHtml = '<pre style="font-size:calc(11px * var(--font-scale));white-space:pre-wrap;max-height:200px;overflow-y:auto">' + escapeHtml(String(data)) + '</pre>';
  } else {
    contentHtml = '<pre style="font-size:calc(11px * var(--font-scale));white-space:pre-wrap;max-height:200px;overflow-y:auto">' + escapeHtml(JSON.stringify(data, null, 2)) + '</pre>';
  }
  return '<div class="five-part-card" style="margin-bottom:8px">' +
    '<div class="five-part-header" style="padding:6px 12px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(title) + '</div>' +
    '<div class="five-part-body" style="padding:8px 12px">' + contentHtml + '</div>' +
  '</div>';
}

// ============================================================
// B3 外发可见化 pre-flight：把脱敏外发从隐形管道 → 可见、可信的「设计时刻」。
// 只读复用既有 desensitization / DP 预算 / routing / sandbox 服务，【不改脱敏管道本体】。
// 逐字段标脱敏级别（P0屏蔽/P1扰动/P2裁剪/P3直传明文/无量纲）+ DP 预算仪表 + 外发全文预览。
// 纯本地(effective_policy=local_only) / 沙箱模式下：外发不会发生 → 隐藏放行、给出说明。
// ============================================================

// 脱敏级别 → 语义（一概念=一词=一图标）。风险序：P3 明文直传最需警惕，P0 屏蔽最安全。
var _DZ_LEVEL = {
  P0:      { cls: 'dz-p0', label: '屏蔽', desc: '不出境' },
  P1:      { cls: 'dz-p1', label: '扰动', desc: '统计扰动' },
  P2:      { cls: 'dz-p2', label: '裁剪', desc: '区间裁剪' },
  P3:      { cls: 'dz-p3', label: '直传', desc: '明文出境' },
  DIMLESS: { cls: 'dz-dimless', label: '无量纲', desc: '比值化' },
  // V6.8 Z1：预览取自真实管线后才会出现的四档（系统默认策略/伪名/未覆盖）。
  AFFINE:    { cls: 'dz-p2', label: '仿射', desc: '系统默认：仿射变换+噪声' },
  DEVIATION: { cls: 'dz-p2', label: '偏差率', desc: '系统默认：相对目标偏差率' },
  PSEUDONYM: { cls: 'dz-dimless', label: '伪名', desc: '伪名替换' },
  UNCOVERED: { cls: 'dz-p3', label: '未覆盖', desc: '未应用任何策略，发送会被阻断' },
};

async function _buildOutboundPreflight(taskId) {
  // 并行拉取：逐字段脱敏预览（含全文 prompt）+ DP 预算 + 有效路由 + 沙箱态
  var preview = null, dp = null, mode = null, sandbox = null;
  try { preview = await window.api.desensitization.previewFull(taskId); } catch (e) { preview = null; }
  try { dp = await window.api.audit.getDpBudget(); } catch (e) { dp = null; }
  try { var mr = await window.api.routing.getModeStatus(); mode = (mr && mr.ok !== false) ? (mr.data || mr) : mr; } catch (e) { mode = null; }
  try { var sr = await window.api.sandbox.getStatus(); sandbox = (sr && sr.ok !== false) ? (sr.data || sr) : sr; } catch (e) { sandbox = null; }
  if (!preview || !preview.fields) return '';

  var fields = preview.fields || [];
  var effPolicy = mode && (mode.effective_policy || mode.policy) || 'hybrid';
  var sandboxActive = !!(sandbox && sandbox.active);
  var noOutbound = effPolicy === 'local_only' || sandboxActive; // 此模式下内容不离开本机

  // ① 模式横幅（多通道：色 + 文字）
  var banner;
  if (noOutbound) {
    banner = '<div class="preflight-banner is-safe">' + icon('shield', { size: 15 }) +
      '<span>' + escapeHtml(sandboxActive
        ? t('沙箱模式：内容不会离开本机，以下仅为「若外发会是什么样」的脱敏预览。')
        : t('纯本地模式：内容不会离开本机，以下仅为脱敏后样貌预览。')) + '</span></div>';
  } else {
    banner = '<div class="preflight-banner is-warn">' + icon('alert', { size: 15 }) +
      '<span>' + escapeHtml(t('以下内容经脱敏后将离开本机，发往外部模型。请逐字段核对级别，尤其「明文直传」项。')) + '</span></div>';
  }

  // ② 级别分布条
  var dist = [
    _dzPill('P0', preview.p0_count), _dzPill('P1', preview.p1_count),
    _dzPill('P2', preview.p2_count), _dzPill('P3', preview.p3_count),
    _dzPill('DIMLESS', preview.dimless_count),
    preview.affine_count ? _dzPill('AFFINE', preview.affine_count) : '',
    preview.deviation_count ? _dzPill('DEVIATION', preview.deviation_count) : '',
    preview.pseudonym_count ? _dzPill('PSEUDONYM', preview.pseudonym_count) : '',
    preview.uncovered_count ? _dzPill('UNCOVERED', preview.uncovered_count) : '',
  ].join('');
  var p3warn = (preview.p3_count > 0)
    ? '<div class="preflight-p3warn">' + icon('alert', { size: 12 }) + ' ' +
      escapeHtml(t('{n} 个字段为明文直传（P3），将原样出境，请确认无敏感信息。', { n: preview.p3_count })) + '</div>'
    : '';

  // ③ DP 预算仪表
  var dpHtml = '';
  if (dp && typeof dp.limit === 'number') {
    var used = dp.used || 0, limit = dp.limit || 1;
    var pct = Math.max(0, Math.min(100, (used / limit) * 100));
    var dpCls = pct >= 90 ? 'is-bad' : (pct >= 70 ? 'is-warn' : 'is-ok');
    dpHtml = '<div class="preflight-dp">' +
      '<div class="preflight-dp-label">' + escapeHtml(t('差分隐私预算（今日）')) +
        ' <span class="num">' + used + '</span> / <span class="num">' + limit + '</span></div>' +
      '<div class="preflight-dp-track"><div class="preflight-dp-fill ' + dpCls + '" style="width:' + pct.toFixed(1) + '%"></div></div>' +
    '</div>';
  }

  // ④ 逐字段表（字段 · 级别徽标 · 原值→脱敏值）
  var rowsHtml = fields.map(function (f) {
    var d = _DZ_LEVEL[f.level] || _DZ_LEVEL.P1;
    var orig = (f.original_value == null || f.original_value === '') ? '—' : String(f.original_value);
    var dz = (f.desensitized_value == null || f.desensitized_value === '') ? '—' : String(f.desensitized_value);
    return '<tr' + (f.level === 'P3' ? ' class="dz-row-plain"' : '') + '>' +
      '<td class="mono">' + escapeHtml(f.field_name || f.field_code || '') + '</td>' +
      '<td><span class="dz-badge ' + escapeHtml(d.cls) + '" title="' + escapeHtml(t(d.desc)) + '">' + escapeHtml(f.level + ' · ' + t(d.label)) + '</span></td>' +
      '<td class="num">' + escapeHtml(orig) + '</td>' +
      '<td class="dz-arrow">' + icon('arrow-right', { size: 12 }) + '</td>' +
      '<td class="num">' + escapeHtml(dz) + '</td>' +
    '</tr>';
  }).join('');
  var fieldTable = fields.length
    ? '<div class="preflight-fieldtable-wrap"><table class="data-table preflight-fieldtable"><thead class="sticky-head"><tr>' +
        '<th>' + t('字段') + '</th><th>' + t('脱敏级别') + '</th><th class="col-right">' + t('原值') + '</th><th></th><th class="col-right">' + t('脱敏后') + '</th>' +
      '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>'
    : '<div class="cell-empty" style="padding:8px">' + t('无可外发字段') + '</div>';

  // ⑤ 外发全文预览（折叠）
  var fullPreview = preview.prompt_text
    ? '<details class="preflight-fulltext"><summary>' + escapeHtml(t('查看将外发的完整脱敏内容')) +
        (preview.template_name ? ' · ' + escapeHtml(preview.template_name) : '') + '</summary>' +
        '<pre>' + escapeHtml(preview.prompt_text) + '</pre></details>'
    : '';

  // ⑥ 放行按钮（仅外发模式显示；本地/沙箱隐藏）
  var confirmBtn = noOutbound ? '' :
    '<div class="preflight-actions">' +
      '<button class="btn btn-primary" ' + gwAction('ctx.confirmOutboundPreflight', taskId) + '>' +
        escapeHtml(t('我已核对，确认放行外发')) + '</button>' +
      '<span class="preflight-actions-hint">' + escapeHtml(t('放行 = 确认当前各字段的外发处置；屏蔽(P0)字段始终不出境。')) + '</span>' +
    '</div>';

  return gwPanel({
    title: t('外发预检 · pre-flight'),
    icon: 'shield',
    cls: 'preflight-panel',
    body: banner + '<div class="preflight-dist">' + dist + '</div>' + p3warn + dpHtml + fieldTable + fullPreview + confirmBtn,
  });
}

function _dzPill(level, n) {
  var d = _DZ_LEVEL[level] || _DZ_LEVEL.P1;
  return '<span class="dz-badge ' + d.cls + '">' + escapeHtml(level + ' · ' + t(d.label)) +
    ' <span class="num">' + (n || 0) + '</span></span>';
}

// 确认放行：把当前各字段的脱敏决定写回 is_external_send（P0 屏蔽恒不外发）。
// 复用既有 confirmOutboundFields 审批原语，不改脱敏算法本体。
window.confirmOutboundPreflight = async function (taskId) {
  try {
    var preview = await window.api.desensitization.previewFull(taskId);
    var fields = (preview && preview.fields) || [];
    var confirmations = fields.map(function (f) {
      return { field_code: f.field_code, category: f.category, allow: f.level !== 'P0' };
    });
    await window.api.desensitization.confirmOutboundFields(taskId, confirmations);
    showToast(t('已确认放行：屏蔽字段不出境，其余按脱敏级别外发'), 'success');
  } catch (e) {
    showToast(t('放行确认失败') + (e && gwApiErr(e, t('未知错误')) ? '：' + gwApiErr(e, t('未知错误')) : ''), 'error');
  }
};

// P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）
gwRegisterActions({
  'ctx.returnToOrigin': function () { contextReturnToOrigin(); },
  'ctx.load': function () { loadContextView(); },   // 仍保留全局：page-ml-monitor.js 亦调用
  'ctx.confirmOutboundPreflight': function (taskId) { confirmOutboundPreflight(taskId); },
});
