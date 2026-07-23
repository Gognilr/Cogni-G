// ============================================================
// V5.0 V5-4 · DOE 实验设计工作台
// 依赖: app.js 全局工具（t / escapeHtml / icon / showToast / requestCapabilityToken）
// ============================================================

var _doeCampaignId = window.GwFeatureModules.doeState.get('campaignId');
var _doeCampaignsCache = window.GwFeatureModules.doeState.get('campaigns');
// O4：token 走 app.js 共享会话缓存（acquireCapabilityToken）；前端不再自算 TTL。

var DOE_STATUS_LABEL = { active: '进行中', completed: '已完成' };
var DOE_ACQ_LABEL = { auto: '自动', ei: '期望改进(EI)', explore: '探索优先' };
var DOE_RUN_STATUS_LABEL = { suggested: '待执行', done: '已回录', cancelled: '已取消' };
var _doeResultFields = [];
var _doeResultObjective = null;
var _doeExperimentDrawerHandle = null;
var _doeExperimentContext = null;
var _doeExperimentRecordId = null;
var _doeFactorFields = [];
var _doeFactorConstraints = [];

var _doeUnwrap = window.GwFeatureModules.doeApi.unwrap;

// _doeErr/_doeNum/_doeParseJson/_doeJs → 已下沉为 gwApiErr/gwParseNum/gwParseJson/gwJsEsc（ui-components.js R2）
var _doeErr = gwApiErr;
var _doeNum = gwParseNum;
var _doeParseJson = gwParseJson;

var _doeFmt = window.GwFeatureModules.doeView.format;

async function ensureDoeToken() {
  // O4：复用 app.js 共享会话缓存；TTL 唯一真相源在后端，前端不自算过期
  return acquireCapabilityToken('doe.edit', t('编辑 DOE 实验战役会写入实验轮次表，请再次输入密码（本次会话内仅需验证一次）'));
}

function _doeExperimentUnwrap(res) {
  if (res && typeof res === 'object' && (res.errorCode === 'CAPABILITY_REQUIRED' || res.errorCode === 'CAPABILITY_EXPIRED')) clearCapabilityTokenCache('experiment.edit');
  if (res && typeof res === 'object' && 'ok' in res) {
    if (res.ok) return res.data != null ? res.data : true;
    throw new Error(_doeErr(res, t('实验记录操作失败')));
  }
  return res;
}

async function ensureDoeExperimentToken() {
  return acquireCapabilityToken('experiment.edit', t('写入实验记录、样品、测量或附件前需要确认身份（本次会话内仅需验证一次）'));
}

async function ensureDoeTrainingToken() {
  return acquireCapabilityToken('experiment.train', t('提交真实模型训练前需要再次确认身份；训练将调用本地 ML 服务。'));
}

async function ensureDoeModelRegistryToken(op) {
  return acquireCapabilityToken(op, t('模型审批、激活或回滚属于受控发布操作，需要再次确认身份。'));
}

var _DOE_SKELETON = '<div class="page-container h-full" style="display:grid;grid-template-columns:300px 1fr;gap:12px">' +
  '<div class="gw-card flex-col overflow-hidden"><div class="p-4" style="display:flex;flex-direction:column;gap:10px">' +
    '<div class="skeleton-line" style="width:60%;height:16px"></div>' +
    '<div class="skeleton-line" style="width:100%;height:40px"></div>' +
    '<div class="skeleton-line" style="width:100%;height:40px"></div>' +
    '<div class="skeleton-line" style="width:80%;height:40px"></div>' +
  '</div></div>' +
  '<div class="gw-card flex-col overflow-hidden"><div class="p-4" style="display:flex;flex-direction:column;gap:10px">' +
    '<div class="skeleton-line" style="width:40%;height:20px"></div>' +
    '<div class="skeleton-line" style="width:100%;height:60px"></div>' +
    '<div class="skeleton-line" style="width:100%;height:120px"></div>' +
  '</div></div></div>';

async function renderDoeCenter() {
  var el = getPageContentEl();
  if (!el) return;
  el.innerHTML = _DOE_SKELETON;
  var canManage = !window.isOperatorRole || !window.isOperatorRole();
  await window.gwFieldLabelInit();
  var campaigns = [];
  var detail = null;
  var conv = null;
  try { campaigns = _doeUnwrap(await window.api.doe.listCampaigns()) || []; } catch (e) { campaigns = []; }
  _doeCampaignsCache = campaigns;
  if (!_doeCampaignId && campaigns.length > 0) _doeCampaignId = campaigns[0].id;
  if (_doeCampaignId) {
    try { detail = _doeUnwrap(await window.api.doe.getCampaign(_doeCampaignId)); } catch (e) { detail = null; }
    try { conv = _doeUnwrap(await window.api.doe.convergence(_doeCampaignId)); } catch (e) { conv = null; }
  }

  el.innerHTML = '<div class="page-container h-full" style="display:grid;grid-template-columns:300px 1fr;gap:12px">' +
    '<div class="gw-card flex-col overflow-hidden">' +
      '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px">' +
        '<div style="font-weight:700">' + escapeHtml(t('DOE 战役')) + '</div>' +
        '<span style="flex:1"></span>' +
        (canManage ? '<button class="gw-btn primary" ' + gwAction('doe.showCampaignModal') + '>' + icon('plus', { size: 14 }) + ' ' + escapeHtml(t('新建')) + '</button>' : '') +
      '</div>' +
      '<div class="flex-1 overflow-auto">' + _doeRenderCampaignList(campaigns) + '</div>' +
    '</div>' +
    '<div class="gw-card flex-col overflow-hidden">' +
      (detail ? _doeRenderDetail(detail, conv || { rounds: [] }, canManage) : '<div class="p-4">' + gwEmptyState({
        icon: 'flask',
        title: '暂无 DOE 战役',
        reason: '先创建一个实验战役，再让系统推荐下一轮实验点',
        actions: [
          { label: '一键载入演示', onclick: 'onboardingOpenFromEmpty()', variant: 'primary', icon: 'zap' },
        ].concat(canManage ? [{ label: '去新建战役', onclick: 'doeShowCampaignModal()', variant: 'outline' }] : []),
      }) + '</div>') +
    '</div>' +
  '</div>';

  // T5：scaleup → DOE 接力消费——存在接力上下文时自动打开新建战役弹窗预填，随后立即清空防刷新残留；
  // 只预填，不自动创建（用户仍需人工确认）；无 canManage 权限则不弹出，接力上下文直接丢弃。
  if (window._doeRelayContext && window._doeRelayContext.source === 'scaleup') {
    var _relayCtx = window._doeRelayContext;
    window._doeRelayContext = null;
    if (canManage) setTimeout(function() { doeShowCampaignModal(_relayCtx); }, 0);
  }
}

function _doeRenderCampaignList(campaigns) {
  if (!campaigns.length) return '<div class="p-4">' + gwEmpty({ icon: 'folder', title: t('暂无 DOE 战役') }) + '</div>';
  return campaigns.map(function(c) {
    var active = String(c.id) === String(_doeCampaignId);
    return '<div ' + gwAction('doe.selectCampaign', c.id) + ' style="padding:12px 14px;border-bottom:1px solid var(--border);cursor:pointer;' + (active ? 'background:var(--surface-hover)' : '') + '">' +
      '<div style="display:flex;align-items:center;gap:8px">' +
        '<span style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(c.name) + '</span>' +
        '<span class="gw-tag">' + escapeHtml(DOE_STATUS_LABEL[c.status] ? t(DOE_STATUS_LABEL[c.status]) : (c.status || '-')) + '</span>' +
      '</div>' +
      '<div class="text-xs text-gray-500" style="margin-top:6px">' + escapeHtml(c.process_code) + ' · <span title="' + escapeHtml(c.objective) + '">' + escapeHtml(window.gwFieldLabel(c.objective)) + '</span></div>' +
      '<div class="text-xs text-gray-500" style="margin-top:4px">' + escapeHtml(t('轮次')) + ': ' + escapeHtml(String(c.run_count || 0)) + ' · ' + escapeHtml(t('已回录')) + ': ' + escapeHtml(String(c.done_count || 0)) + '</div>' +
    '</div>';
  }).join('');
}

function _doeRenderDetail(detail, conv, canManage) {
  return '<div class="toolbar p-4 border-b" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
      '<div style="font-weight:800">' + escapeHtml(detail.name) + '</div>' +
      '<span class="gw-tag">' + escapeHtml(detail.process_code) + '</span>' +
      '<span class="gw-tag" title="' + escapeHtml(detail.objective) + '">' + escapeHtml(detail.sense === 'minimize' ? t('最小化') : t('最大化')) + ' · ' + escapeHtml(window.gwFieldLabel(detail.objective)) + '</span>' +
      '<span style="flex:1"></span>' +
      '<button class="gw-btn-outline" ' + gwAction('doe.openExperimentRecords', detail.id, null) + '>' + icon('file-text', { size: 14 }) + ' ' + escapeHtml(t('实验记录')) + '</button>' +
      (canManage && detail.status === 'active' ? '<button class="gw-btn-outline" ' + gwAction('doe.showFactorsModal') + '>' + icon('sliders-horizontal', { size: 14 }) + ' ' + escapeHtml(t('因子设计')) + '</button>' +
        '<button class="gw-btn-outline" ' + gwAction('doe.completeCampaign') + '>' + icon('check-circle', { size: 14 }) + ' ' + escapeHtml(t('完成战役')) + '</button>' +
        '<button class="gw-btn primary" ' + gwAction('doe.suggestNext') + '>' + icon('sparkles', { size: 14 }) + ' ' + escapeHtml(t('推荐下一轮')) + '</button>' : '') +
      (canManage && detail.status === 'completed' ? '<button class="gw-btn-outline" ' + gwAction('doe.reopenCampaign') + '>' + icon('rotate-ccw', { size: 14 }) + ' ' + escapeHtml(t('重新打开')) + '</button>' : '') +
    '</div>' +
    '<div class="flex-1 overflow-auto p-4" style="display:grid;grid-template-columns:minmax(0,1.4fr) minmax(320px,0.8fr);gap:12px;align-items:start">' +
      '<div style="display:flex;flex-direction:column;gap:12px">' +
        _doeRenderRuns(detail, canManage) +
      '</div>' +
      '<div style="display:flex;flex-direction:column;gap:12px">' +
        _doeRenderConvergence(detail, conv) +
        '<div class="gw-card" style="padding:14px">' +
          '<div style="font-weight:800;margin-bottom:8px">' + escapeHtml(t('执行边界')) + '</div>' +
          '<div class="text-sm text-gray-500">' + escapeHtml(t('推荐点仅为实验设计建议，实验方案须经工艺安全审查后执行。越过 industrial_limits 的候选点由 ML 引擎剔除，页面不做二次放宽。')) + '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
}

function _doeRenderRuns(detail, canManage) {
  var runs = detail.runs || [];
  var groups = {};
  runs.forEach(function(r) {
    var k = String(r.round_no || 0);
    if (!groups[k]) groups[k] = [];
    groups[k].push(r);
  });
  var rounds = Object.keys(groups).sort(function(a, b) { return parseInt(a, 10) - parseInt(b, 10); });
  if (!rounds.length) {
    return '<div class="gw-card" style="padding:14px">' + gwEmpty({ icon: 'flask-conical', title: t('还没有实验轮次'), desc: t('点击“推荐下一轮”生成建议点') }) + '</div>';
  }
  return rounds.map(function(round) {
    var rows = groups[round].map(function(r) {
      var s = _doeParseJson(r.suggested_json, {});
      var point = s.point || {};
      var pointRows = Object.keys(point).map(function(fc) {
        return '<div title="' + escapeHtml(fc) + '"><span>' + escapeHtml(window.gwFieldLabel ? window.gwFieldLabel(fc) : fc) + '</span> = <span class="mono-num">' + _doeFmt(point[fc], 4) + '</span></div>';
      }).join('');
      var result = _doeParseJson(r.result_json, {});
      var resultText = r.status === 'done'
        ? Object.keys(result).map(function(fc) { return '<div title="' + escapeHtml(fc) + '"><span>' + escapeHtml(window.gwFieldLabel ? window.gwFieldLabel(fc) : fc) + '</span> = <span class="mono-num">' + _doeFmt(result[fc], 4) + '</span></div>'; }).join('')
        : (r.status === 'cancelled'
          ? '<div class="text-xs text-gray-500">' + escapeHtml(t('已取消')) + (r.result_note ? '：' + escapeHtml(r.result_note) : '') + '</div>'
          : '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
              '<button class="gw-btn-outline" ' + gwAction('doe.showResultModal', r.id) + '>' + icon('clipboard-check', { size: 14 }) + ' ' + escapeHtml(t('回录结果')) + '</button>' +
              (canManage ? '<button class="gw-btn-outline" ' + gwAction('doe.showCancelRunModal', r.id) + '>' + icon('x-circle', { size: 14 }) + ' ' + escapeHtml(t('取消该建议')) + '</button>' : '') +
            '</div>');
      resultText += '<div style="margin-top:6px"><button class="gw-btn-outline" style="padding:3px 8px;font-size:calc(11px * var(--font-scale))" ' + gwAction('doe.openExperimentRecords', detail.id, r.id) + '>' + icon('file-text', { size: 12 }) + ' ' + escapeHtml(t('实验记录')) + '</button></div>';
      resultText += '<div style="margin-top:6px"><button type="button" class="gw-btn-outline" style="padding:3px 8px;font-size:calc(11px * var(--font-scale))" data-doe-action="show-manifest" data-doe-run-id="' + Number(r.id) + '">' + icon('shield-check', { size: 12 }) + ' ' + escapeHtml(t('运行清单')) + '</button></div>';
      return '<tr>' +
        '<td class="mono-num">#' + escapeHtml(String(r.id)) + '</td>' +
        '<td>' + (pointRows || '-') + '</td>' +
        '<td class="mono-num">' + _doeFmt(s.score, 6) + '</td>' +
        '<td class="mono-num">' + _doeFmt(s.predicted_value, 4) + '</td>' +
        '<td>' + escapeHtml(DOE_ACQ_LABEL[r.acquisition] ? t(DOE_ACQ_LABEL[r.acquisition]) : (r.acquisition || '-')) + (s.fallback_reason ? '<div class="text-xs text-gray-500" style="margin-top:4px">' + escapeHtml(s.fallback_reason) + '</div>' : '') + '</td>' +
        '<td><span class="gw-tag">' + escapeHtml(t(DOE_RUN_STATUS_LABEL[r.status] || r.status || '未知状态')) + '</span><div style="margin-top:6px">' + resultText + '</div></td>' +
      '</tr>';
    }).join('');
    var roundLabel = round === '0'
      ? t('第 {n} 轮', { n: round }) + '<span class="gw-tag" style="margin-left:8px;font-weight:400">' + t('LHS 初始设计') + '</span>'
      : escapeHtml(t('第 {n} 轮', { n: round }));
    return '<div class="gw-card" style="padding:14px">' +
      '<div style="font-weight:800;margin-bottom:10px">' + roundLabel + '</div>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr>' +
        '<th>ID</th><th>' + escapeHtml(t('建议点')) + '</th><th>' + escapeHtml(t('评分')) + '</th><th>' + escapeHtml(t('预测目标')) + '</th><th>' + escapeHtml(t('采集函数')) + '</th><th>' + escapeHtml(t('实测结果')) + '</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '</div>';
  }).join('');
}

function _doeRenderConvergence(detail, conv) {
  var rounds = conv && Array.isArray(conv.rounds) ? conv.rounds : [];
  if (!rounds.length) {
    return '<div class="gw-card" style="padding:14px">' + gwEmpty({ icon: 'line-chart', title: t('暂无收敛数据'), desc: t('回录实验结果后生成最佳值曲线') }) + '</div>';
  }
  var w = 360, h = 220, pad = 34;
  var vals = [];
  rounds.forEach(function(r) {
    (r.values || []).forEach(function(v) { var n = _doeNum(v); if (n !== null) vals.push(n); });
    var b = _doeNum(r.best); if (b !== null) vals.push(b);
  });
  var min = Math.min.apply(Math, vals);
  var max = Math.max.apply(Math, vals);
  if (Math.abs(max - min) < 1e-9) { max += 1; min -= 1; }
  function x(i) { return pad + (rounds.length <= 1 ? 0 : i * (w - pad * 2) / (rounds.length - 1)); }
  function y(v) { return h - pad - ((v - min) / (max - min)) * (h - pad * 2); }
  var path = rounds.map(function(r, i) {
    return (i === 0 ? 'M' : 'L') + x(i).toFixed(1) + ' ' + y(_doeNum(r.best) || 0).toFixed(1);
  }).join(' ');
  var dots = rounds.map(function(r, i) {
    return (r.values || []).map(function(v) {
      var n = _doeNum(v);
      if (n === null) return '';
      return '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(n).toFixed(1) + '" r="3" fill="var(--accent)"></circle>';
    }).join('');
  }).join('');
  var labels = rounds.map(function(r, i) {
    return '<text x="' + x(i).toFixed(1) + '" y="' + (h - 8) + '" text-anchor="middle" font-size="10" fill="currentColor">' + escapeHtml(String(r.round)) + '</text>';
  }).join('');
  var stopBanner = '';
  if (conv && conv.should_stop) {
    var stopMsg = conv.stop_reason ? escapeHtml(conv.stop_reason) : t('收敛目标已达成');
    stopBanner = '<div class="gw-tag tag-success" style="display:block;padding:8px 12px;margin-bottom:10px;border-radius:6px">' +
      window.icon('check-circle', { size: 14 }) + ' ' + t('实验已收官：') + stopMsg + '</div>';
  }
  return '<div class="gw-card" style="padding:14px">' + stopBanner +
    '<div style="font-weight:800;margin-bottom:8px">' + escapeHtml(t('收敛曲线')) + '<span style="font-weight:400;font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-left:8px">' + t('{n} 轮', { n: rounds.length }) + '</span></div>' +
    '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;height:auto;color:var(--text-muted)">' +
      '<line x1="' + pad + '" y1="' + (h - pad) + '" x2="' + (w - pad) + '" y2="' + (h - pad) + '" stroke="var(--border)"></line>' +
      '<line x1="' + pad + '" y1="' + pad + '" x2="' + pad + '" y2="' + (h - pad) + '" stroke="var(--border)"></line>' +
      '<path d="' + path + '" fill="none" stroke="var(--primary)" stroke-width="2"></path>' + dots + labels +
    '</svg>' +
    '<div class="text-xs text-gray-500">' + escapeHtml(t('纵轴为目标字段历史最优值，散点为各轮实测结果。')) + '</div>' +
  '</div>';
}

async function doeSelectCampaign(id) {
  _doeCampaignId = id;
  var el = getPageContentEl();
  if (!el) return;
  var grid = el.querySelector('.page-container');
  if (!grid || grid.children.length < 2) return renderDoeCenter();
  var listContainer = grid.children[0].querySelector('.flex-1.overflow-auto');
  var savedScroll = listContainer ? listContainer.scrollTop : 0;
  var canManage = !window.isOperatorRole || !window.isOperatorRole();
  var detail = null, conv = null;
  try { detail = _doeUnwrap(await window.api.doe.getCampaign(id)); } catch (e) {}
  try { conv = _doeUnwrap(await window.api.doe.convergence(id)); } catch (e) {}
  if (listContainer) {
    listContainer.innerHTML = _doeRenderCampaignList(_doeCampaignsCache);
    listContainer.scrollTop = savedScroll;
  }
  grid.children[1].innerHTML = detail ? _doeRenderDetail(detail, conv || { rounds: [] }, canManage)
    : '<div class="p-4">' + gwEmpty({ icon: 'flask-conical', title: t('暂无 DOE 战役'), desc: t('先创建一个实验战役，再让系统推荐下一轮实验点') }) + '</div>';
}

// prefill（可选，T5 scaleup→DOE 接力）：{process_code, objective, factors:[field_code,...]}
// 只预填下拉选中项，不新增表单字段、不改创建流程；找不到匹配项时优雅降级为普通新建弹窗。
async function doeShowCampaignModal(prefill) {
  prefill = (prefill && typeof prefill === 'object') ? prefill : null;
  var processes = [], fields = [];
  try {
    var _pr = await window.api.graph.listProcesses();
    processes = (_pr && _pr.ok && Array.isArray(_pr.data)) ? _pr.data : (Array.isArray(_pr) ? _pr : []);
  } catch (e) { processes = []; }
  try {
    var _fr = await window.api.dict.listFields();
    fields = (_fr && _fr.ok && Array.isArray(_fr.data)) ? _fr.data : (Array.isArray(_fr) ? _fr : []);
  } catch (e) { fields = []; }
  _doeFactorFields = fields;
  var procOpts = '<option value="">' + escapeHtml(t('请选择工艺')) + '</option>' +
    processes.map(function(p) {
      var sel = (prefill && prefill.process_code && prefill.process_code === p.process_code) ? ' selected' : '';
      return '<option value="' + escapeHtml(p.process_code) + '"' + sel + '>' + escapeHtml((p.process_name || p.process_code) + ' · ' + p.process_code) + '</option>';
    }).join('');
  var noFields = !fields.length;
  var fieldInput = noFields
    ? '<div class="gw-card" style="padding:8px 10px;margin-top:4px;color:var(--warning);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('暂无可选字段，请先在工艺组态中心维护字段字典')) + '</div>'
    : '<select id="doeObjective" class="gw-select" style="width:100%;margin-top:4px"><option value="">' + escapeHtml(t('请选择目标字段')) + '</option>' +
        fields.map(function(f) {
          var sel = (prefill && prefill.objective && prefill.objective === f.field_code) ? ' selected' : '';
          return '<option value="' + escapeHtml(f.field_code) + '"' + sel + '>' + escapeHtml((f.field_name || f.field_code) + ' [' + f.field_code + ']') + '</option>';
        }).join('') + '</select>';
  var relayNote = '';
  if (prefill && Array.isArray(prefill.factors) && prefill.factors.length) {
    relayNote = '<div class="gw-card" style="padding:8px 10px;border:1px solid var(--border);font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
      escapeHtml(t('来自放大推演的敏感度因子（仅供参考，实际可调参数区间由字段字典 safe_range 自动生成）')) + '：' +
      prefill.factors.map(function(fc) {
        return '<span class="gw-tag" title="' + escapeHtml(fc) + '" style="margin:2px">' + escapeHtml(window.gwFieldLabel ? window.gwFieldLabel(fc) : fc) + '</span>';
      }).join('') +
    '</div>';
  }
  var html = '<div style="display:grid;gap:10px">' +
    '<label>' + escapeHtml(t('战役名称')) + '<input id="doeName" class="gw-input" style="width:100%;margin-top:4px" placeholder="' + escapeHtml(t('例如：催化剂配比 DOE')) + '"></label>' +
    '<label>' + escapeHtml(t('工艺')) + '<select id="doeProcess" class="gw-select" style="width:100%;margin-top:4px">' + procOpts + '</select></label>' +
    '<label>' + escapeHtml(t('目标字段')) + fieldInput + '</label>' +
    '<label>' + escapeHtml(t('优化方向')) + '<select id="doeSense" class="gw-select" style="width:100%;margin-top:4px"><option value="maximize">' + escapeHtml(t('最大化')) + '</option><option value="minimize">' + escapeHtml(t('最小化')) + '</option></select></label>' +
    '<label>' + escapeHtml(t('可调 DOE 因子')) + '<select id="doeFactors" multiple class="gw-select" style="width:100%;min-height:110px;margin-top:4px">' +
      fields.filter(function(f) { return f.safe_range_min != null && f.safe_range_max != null && Number(f.safe_range_max) > Number(f.safe_range_min); }).map(function(f) {
        var selected = prefill && Array.isArray(prefill.factors) && prefill.factors.indexOf(f.field_code) >= 0 ? ' selected' : '';
        return '<option value="' + escapeHtml(f.field_code) + '"' + selected + '>' + escapeHtml((f.field_name || f.field_code) + ' [' + f.field_code + '] · ' + f.safe_range_min + '–' + f.safe_range_max + (f.unit ? ' ' + f.unit : '')) + '</option>';
      }).join('') + '</select><div class="text-xs text-gray-500" style="margin-top:4px">' + escapeHtml(t('至少选择一个有安全范围的因子；创建后可设置连续/整数/分类水平、单位、冻结及约束。未选择的工艺字段不会被静默纳入设计。')) + '</div></label>' +
    '<label>' + escapeHtml(t('备注')) + '<textarea id="doeNote" class="gw-input" style="width:100%;height:72px;margin-top:4px"></textarea></label>' +
    relayNote +
  '</div>';
  showModal(t('新建 DOE 战役'), html,
    '<button class="gw-btn-outline" ' + gwAction('doe.closeModal') + '>' + escapeHtml(t('取消')) + '</button>' +
    '<button class="gw-btn primary"' + (noFields ? ' disabled' : '') + ' ' + gwAction('doe.createCampaign') + '>' + escapeHtml(t('创建')) + '</button>');
}

async function doeCreateCampaign() {
  var objectiveEl = document.getElementById('doeObjective');
  if (!objectiveEl) { showToast(t('请先在工艺组态中心维护字段字典后再创建'), 'error'); return; }
  var token = await ensureDoeToken();
  if (!token) return;
  var factorSelect = document.getElementById('doeFactors');
  var selectedCodes = factorSelect ? Array.prototype.map.call(factorSelect.selectedOptions, function(option) { return option.value; }) : [];
  if (!selectedCodes.length) return showToast(t('请至少选择一个可调 DOE 因子'), 'warning');
  var factors = selectedCodes.map(function(code) {
    var field = (_doeFactorFields || []).filter(function(item) { return item.field_code === code; })[0] || {};
    return { field_code: code, factor_type: 'continuous', low: parseFloat(field.safe_range_min), high: parseFloat(field.safe_range_max), unit: field.unit || null, fixed: false };
  });
  if (factors.some(function(factor) { return !Number.isFinite(factor.low) || !Number.isFinite(factor.high) || factor.high <= factor.low; })) return showToast(t('所选因子缺少有效安全范围，请重新选择'), 'error');
  var p = {
    name: document.getElementById('doeName').value.trim(),
    process_code: document.getElementById('doeProcess').value.trim(),
    objective: objectiveEl.value.trim(),
    sense: document.getElementById('doeSense').value,
    note: document.getElementById('doeNote').value.trim(), factors: factors
  };
  var res = await window.api.doe.createCampaign(p, token);
  if (res && res.ok === false) return showToast(_doeErr(res, t('创建失败')), 'error');
  var data = _doeUnwrap(res);
  _doeCampaignId = data && data.id ? data.id : _doeCampaignId;
  closeModal();
  showToast(t('DOE 战役已创建'), 'success');
  renderDoeCenter();
}

async function doeShowFactorsModal() {
  if (!_doeCampaignId) return;
  var detail;
  try { detail = _doeUnwrap(await window.api.doe.getCampaign(_doeCampaignId)); } catch (e) { return showToast(t('读取因子设计失败：') + (e.message || ''), 'error'); }
  var factors = detail.factors || [];
  _doeFactorConstraints = factors.map(function(factor) { return _doeParseJson(factor.constraint_json, {}); });
  var existingDesign = (_doeFactorConstraints[0] || {}).design || {};
  if (!factors.length) return showToast(t('请先为战役配置至少一个因子'), 'warning');
  var rows = factors.map(function(factor, index) {
    var levels = _doeParseJson(factor.levels_json, []).join(', ');
    return '<div class="gw-card" style="padding:10px;display:grid;gap:7px" data-factor-row="' + index + '" data-factor-code="' + escapeHtml(factor.field_code) + '">' +
      '<b title="' + escapeHtml(factor.field_code) + '">' + escapeHtml(window.gwFieldLabel ? window.gwFieldLabel(factor.field_code) : factor.field_code) + '</b>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><select class="gw-select doe-factor-type"><option value="continuous"' + (factor.factor_type === 'continuous' ? ' selected' : '') + '>' + escapeHtml(t('连续')) + '</option><option value="integer"' + (factor.factor_type === 'integer' ? ' selected' : '') + '>' + escapeHtml(t('整数')) + '</option><option value="categorical"' + (factor.factor_type === 'categorical' ? ' selected' : '') + '>' + escapeHtml(t('分类')) + '</option></select><input class="gw-input doe-factor-unit" value="' + escapeHtml(factor.unit || '') + '" placeholder="' + escapeHtml(t('单位')) + '"></div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input type="number" step="any" class="gw-input mono-num doe-factor-low" value="' + escapeHtml(factor.low == null ? '' : factor.low) + '" placeholder="' + escapeHtml(t('下限')) + '"><input type="number" step="any" class="gw-input mono-num doe-factor-high" value="' + escapeHtml(factor.high == null ? '' : factor.high) + '" placeholder="' + escapeHtml(t('上限')) + '"></div>' +
      '<input class="gw-input doe-factor-levels" value="' + escapeHtml(levels) + '" placeholder="' + escapeHtml(t('分类水平，逗号分隔')) + '"><label class="text-xs text-gray-500"><input type="checkbox" class="doe-factor-fixed"' + (Number(factor.fixed) ? ' checked' : '') + '> ' + escapeHtml(t('冻结为固定条件（不参与候选采样）')) + '</label></div>';
  }).join('');
  showModal(t('DOE 因子设计'), '<div style="display:grid;gap:10px"><div class="text-xs text-gray-500">' + escapeHtml(t('因子范围、分类水平和冻结状态会固化在战役中；系统仅使用未冻结的数值因子生成 GPBO/LHS 候选。')) + '</div><div class="gw-card" style="padding:10px"><b>' + escapeHtml(t('初始设计附加点')) + '</b><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px"><label class="text-xs">' + escapeHtml(t('中心点数量')) + '<input id="doeDesignCenterPoints" class="gw-input mono-num" type="number" min="0" max="10" value="' + escapeHtml(String(existingDesign.center_points || 0)) + '"></label><label class="text-xs">' + escapeHtml(t('重复次数')) + '<input id="doeDesignReplicates" class="gw-input mono-num" type="number" min="0" max="10" value="' + escapeHtml(String(existingDesign.replicates || 0)) + '"></label></div><div class="text-xs text-gray-500" style="margin-top:6px">' + escapeHtml(t('首次随机 LHS 后追加中心点和重复点；均会获得独立随机运行顺序，并在轮次记录中标注设计角色。')) + '</div></div>' + rows + '</div>', '<button class="gw-btn-outline" ' + gwAction('doe.closeModal') + '>' + escapeHtml(t('取消')) + '</button><button class="gw-btn primary" ' + gwAction('doe.saveFactors') + '>' + escapeHtml(t('保存因子设计')) + '</button>');
}

async function doeSaveFactors() {
  var rows = Array.prototype.slice.call(document.querySelectorAll('[data-factor-row]'));
  var factors = [], centerRaw = document.getElementById('doeDesignCenterPoints').value, replicateRaw = document.getElementById('doeDesignReplicates').value;
  var centerPoints = parseInt(centerRaw, 10), replicates = parseInt(replicateRaw, 10);
  if (!Number.isFinite(centerPoints) || !Number.isFinite(replicates) || centerPoints < 0 || centerPoints > 10 || replicates < 0 || replicates > 10) return showToast(t('中心点数量和重复次数必须是 0 到 10 的整数'), 'warning');
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i], type = row.querySelector('.doe-factor-type').value;
    var levels = row.querySelector('.doe-factor-levels').value.split(',').map(function(value) { return value.trim(); }).filter(Boolean).map(function(value) { var n = parseFloat(value); return Number.isFinite(n) && String(n) === value ? n : value; });
    var lowRaw = row.querySelector('.doe-factor-low').value, highRaw = row.querySelector('.doe-factor-high').value;
    var low = lowRaw === '' ? null : parseFloat(lowRaw), high = highRaw === '' ? null : parseFloat(highRaw);
    if (type === 'categorical' ? levels.length < 2 : !Number.isFinite(low) || !Number.isFinite(high) || high <= low) return showToast(t('请为每个因子填写有效范围，分类因子至少填写两个水平'), 'warning');
    var previousConstraint = _doeFactorConstraints[i] || {};
    if (i === 0) previousConstraint.design = { center_points: centerPoints, replicates: replicates };
    factors.push({ field_code: row.getAttribute('data-factor-code'), factor_type: type, low: low, high: high, levels: levels, unit: row.querySelector('.doe-factor-unit').value.trim() || null, fixed: row.querySelector('.doe-factor-fixed').checked, constraint: previousConstraint });
  }
  var token = await ensureDoeToken(); if (!token) return;
  var res = await window.api.doe.configureFactors(_doeCampaignId, factors, token);
  if (res && res.ok === false) return showToast(_doeErr(res, t('保存因子设计失败')), 'error');
  closeModal(); showToast(t('DOE 因子设计已保存'), 'success'); renderDoeCenter();
}

async function doeSuggestNext() {
  if (!_doeCampaignId) return;
  var token = await ensureDoeToken();
  if (!token) return;
  var html = '<div style="display:grid;gap:10px">' +
    '<label>' + escapeHtml(t('采集函数')) + '<select id="doeAcq" class="gw-select" style="width:100%;margin-top:4px"><option value="auto">' + escapeHtml(t('自动')) + '</option><option value="ei">' + escapeHtml(t('期望改进(EI)')) + '</option><option value="explore">' + escapeHtml(t('探索优先')) + '</option></select></label>' +
    '<label>Top K<input id="doeTopK" class="gw-input mono-num" style="width:100%;margin-top:4px" value="5"></label>' +
    '<div class="text-xs text-gray-500">' + escapeHtml(t('推荐点只写入 DOE 轮次表，不自动写入 ML 训练集。')) + '</div>' +
  '</div>';
  showModal(t('推荐下一轮实验点'), html,
    '<button class="gw-btn-outline" ' + gwAction('doe.closeModal') + '>' + escapeHtml(t('取消')) + '</button>' +
    '<button class="gw-btn primary" ' + gwAction('doe.confirmSuggest') + '>' + escapeHtml(t('生成')) + '</button>');
}

async function doeConfirmSuggest() {
  var token = await ensureDoeToken();
  if (!token) return;
  var acq = document.getElementById('doeAcq').value;
  var topK = parseInt(String(document.getElementById('doeTopK').value), 10) || 5;
  var res = await window.api.doe.suggestNext(_doeCampaignId, acq, topK, token);
  if (res && res.ok === false) return showToast(_doeErr(res, t('推荐失败')), 'error');
  closeModal();
  showToast(t('已生成 DOE 推荐点'), 'success');
  renderDoeCenter();
}

async function doeCompleteCampaign() {
  if (!_doeCampaignId) return;
  var token = await ensureDoeToken();
  if (!token) return;
  var res = await window.api.doe.completeCampaign(_doeCampaignId, '', token);
  if (res && res.ok === false) return showToast(_doeErr(res, t('战役收官失败')), 'error');
  showToast(t('DOE 战役已完成'), 'success');
  renderDoeCenter();
}

async function doeReopenCampaign() {
  if (!_doeCampaignId) return;
  var token = await ensureDoeToken();
  if (!token) return;
  var res = await window.api.doe.reopenCampaign(_doeCampaignId, '', token);
  if (res && res.ok === false) return showToast(_doeErr(res, t('重新打开失败')), 'error');
  showToast(t('DOE 战役已重新打开'), 'success');
  renderDoeCenter();
}

async function doeShowResultModal(runId) {
  _doeResultFields = [];
  _doeResultObjective = null;
  var campaign = null;
  try { campaign = _doeUnwrap(await window.api.doe.getCampaign(_doeCampaignId)); } catch (e) {}
  if (campaign) {
    _doeResultObjective = campaign.objective || null;
    if (_doeResultObjective) _doeResultFields = [_doeResultObjective];
    var run = (campaign.runs || []).filter(function(r) { return String(r.id) === String(runId); })[0];
    if (run) {
      var point = (_doeParseJson(run.suggested_json, {})).point || {};
      Object.keys(point).forEach(function(fc) {
        if (_doeResultFields.indexOf(fc) < 0) _doeResultFields.push(fc);
      });
    }
  }
  var inputsHtml, headerHtml;
  if (_doeResultFields.length) {
    headerHtml = '<div class="text-xs text-gray-500">' + escapeHtml(t('按实验结果填写各字段测量值（数字）')) + '</div>';
    inputsHtml = '<div style="display:grid;gap:8px">' +
      _doeResultFields.map(function(fc) {
        var isObj = fc === _doeResultObjective;
        var fieldLabel = window.gwFieldLabel ? window.gwFieldLabel(fc) : fc;
        return '<label style="display:flex;flex-direction:column;gap:4px" title="' + escapeHtml(fc) + '">' +
          '<span class="text-sm">' + escapeHtml(fieldLabel) +
          (isObj ? ' <span class="gw-tag tag-calling" style="font-size:calc(10px * var(--font-scale))">' + escapeHtml(t('目标')) + '</span>' : '') +
          '</span>' +
          '<input id="doeField_' + escapeHtml(fc) + '" class="gw-input mono-num" type="number" step="any">' +
        '</label>';
      }).join('') + '</div>';
  } else {
    // UX 公约③：禁止裸 JSON 输入框面向业务用户。该分支触发条件为战役详情缺失/建议点无字段可回录，
    // 属数据异常场景，改为阻断提示而非降级为文本框（R4 阶段二修缮，P0）。
    headerHtml = '<div class="text-sm" style="color:var(--danger)">' + escapeHtml(t('该轮次缺少建议点字段数据，无法结构化回录，请联系管理员核查战役数据后重试。')) + '</div>';
    inputsHtml = '';
  }
  var canSave = _doeResultFields.length > 0;
  var html = '<div style="display:grid;gap:10px">' +
    headerHtml + inputsHtml +
    (canSave ? '<label>' + escapeHtml(t('备注')) + '<textarea id="doeResultNote" class="gw-input" style="width:100%;height:56px;margin-top:4px"></textarea></label>' : '') +
  '</div>';
  showModal(t('回录实验结果'), html,
    '<button class="gw-btn-outline" ' + gwAction('doe.closeModal') + '>' + escapeHtml(t('取消')) + '</button>' +
    '<button class="gw-btn primary" ' + (canSave ? '' : 'disabled') + ' ' + gwAction('doe.recordResult', runId) + '>' + escapeHtml(t('保存')) + '</button>');
}

async function doeRecordResult(runId) {
  var obj = {};
  if (_doeResultFields.length) {
    for (var i = 0; i < _doeResultFields.length; i++) {
      var fc = _doeResultFields[i];
      var el = document.getElementById('doeField_' + fc);
      if (!el || el.value.trim() === '') continue;
      var n = parseFloat(el.value);
      if (!isFinite(n)) return showToast(t('字段 {fc} 必须是有效数字', { fc: fc }), 'error');
      obj[fc] = n;
    }
    if (_doeResultObjective && obj[_doeResultObjective] === undefined) {
      return showToast(t('目标字段 {fc} 不能为空', { fc: _doeResultObjective }), 'error');
    }
  } else {
    return showToast(t('该轮次缺少建议点字段数据，无法回录，请联系管理员核查战役数据后重试。'), 'error');
  }
  var token = await ensureDoeToken();
  if (!token) return;
  var note = document.getElementById('doeResultNote').value.trim();
  var res = await window.api.doe.recordResult(runId, obj, note, token);
  if (res && res.ok === false) return showToast(_doeErr(res, t('保存失败')), 'error');
  closeModal();
  showToast(t('实验结果已回录'), 'success');
  renderDoeCenter();
}

function doeShowCancelRunModal(runId) {
  showModal(t('取消 DOE 建议'),
    '<div style="display:grid;gap:10px"><div class="text-sm text-gray-500">' + escapeHtml(t('取消后不会删除历史建议点，但该轮次不能再回录。')) + '</div>' +
      '<label>' + escapeHtml(t('取消原因')) + '<textarea id="doeCancelReason" class="gw-input" style="width:100%;height:72px;margin-top:4px"></textarea></label></div>',
    '<button class="gw-btn-outline" ' + gwAction('doe.closeModal') + '>' + escapeHtml(t('返回')) + '</button>' +
    '<button class="gw-btn danger" ' + gwAction('doe.cancelRun', Number(runId)) + '>' + escapeHtml(t('确认取消')) + '</button>');
}

async function doeCancelRun(runId) {
  var reasonEl = document.getElementById('doeCancelReason');
  var reason = reasonEl ? reasonEl.value.trim() : '';
  if (!reason) return showToast(t('请填写取消原因'), 'error');
  var token = await ensureDoeToken();
  if (!token) return;
  var res = await window.api.doe.cancelRun(runId, reason, token);
  if (res && res.ok === false) return showToast(_doeErr(res, t('取消失败')), 'error');
  closeModal();
  showToast(t('DOE 建议已取消'), 'success');
  renderDoeCenter();
}

// ── V5.5 E4：DOE 内嵌实验记录（不另起中心，实验与建议轮次一一可追溯） ──

var _DOE_EXPERIMENT_STATUS_LABEL = { draft: '草稿', in_progress: '进行中', completed: '已完成', void: '已作废' };

function _doeExperimentStatusLabel(status) {
  return t(_DOE_EXPERIMENT_STATUS_LABEL[status] || status || '未知状态');
}

function _doeExperimentStatusTip(status) {
  var messages = {
    draft: '草稿可补充样品、附件和方案信息；开始后才能记录测量值。',
    in_progress: '进行中：可以记录样品、测量、方法、仪器和附件；完成前至少需要一条有效测量。',
    completed: '已完成：记录已锁定为只读，可在此回查样品、测量和附件。',
    void: '已作废：记录已锁定为只读，作废原因保留在审计轨迹中。'
  };
  return t(messages[status] || '请按实验状态完成记录和复核。');
}

function _doeExperimentCloseDrawer() {
  if (_doeExperimentDrawerHandle) {
    var handle = _doeExperimentDrawerHandle;
    _doeExperimentDrawerHandle = null;
    try { handle.close(); } catch (e) {}
  }
}

function _doeExperimentOpenDrawer(options) {
  _doeExperimentCloseDrawer();
  options = options || {};
  var handle = window.gwDrawer({
    title: options.title || t('实验记录'),
    subtitle: options.subtitle || t('与 DOE 战役和实验轮次关联的结构化记录'),
    icon: 'flask',
    body: options.body || '',
    actions: options.actions || '',
    width: options.width || '760px',
    onClose: function() { if (_doeExperimentDrawerHandle === handle) _doeExperimentDrawerHandle = null; }
  });
  _doeExperimentDrawerHandle = handle;
  handle.el.addEventListener('click', _doeExperimentHandleAction);
  return handle;
}

function _doeExperimentRead(id) {
  var el = document.getElementById(id);
  return el ? String(el.value || '').trim() : '';
}

function _doeExperimentOptionalId(id) {
  var value = _doeExperimentRead(id);
  if (!value) return null;
  var parsed = parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function _doeExperimentEsc(value) { return escapeHtml(value == null ? '' : String(value)); }

async function doeOpenExperimentRecords(campaignId, runId) {
  if (!window.api.experiment) { showToast(t('当前版本未启用实验记录接口'), 'error'); return; }
  var campaign = null;
  try { campaign = _doeUnwrap(await window.api.doe.getCampaign(campaignId)); }
  catch (e) { showToast(t('无法读取 DOE 战役上下文：') + (e.message || ''), 'error'); return; }
  _doeExperimentContext = { campaignId: Number(campaignId), runId: runId == null ? null : Number(runId), campaign: campaign };
  var records = [];
  try { records = _doeExperimentUnwrap(await window.api.experiment.list()) || []; }
  catch (e) { showToast(t('读取实验记录失败：') + (e.message || ''), 'error'); return; }
  var matching = records.filter(function(record) {
    if (runId != null) return String(record.linked_doe_run_id) === String(runId);
    return String(record.linked_doe_campaign_id) === String(campaignId);
  });
  var scopeLabel = runId != null
    ? t('当前实验轮次的记录')
    : t('当前 DOE 战役的记录（含各轮次）');
  var listHtml = matching.length ? matching.map(function(record) {
    var linkedRun = record.linked_doe_run_id ? t('关联第 {n} 条建议轮次', { n: record.linked_doe_run_id }) : t('战役级记录');
    return '<button type="button" data-exp-action="open-record" data-experiment-id="' + Number(record.id) + '" class="gw-card" style="width:100%;padding:12px;text-align:left;cursor:pointer;background:var(--bg-secondary);border:1px solid var(--border)">' +
      '<div style="display:flex;align-items:center;gap:8px"><span style="font-weight:700;flex:1">' + _doeExperimentEsc(record.title) + '</span>' +
      '<span class="gw-tag">' + _doeExperimentEsc(_doeExperimentStatusLabel(record.status)) + '</span></div>' +
      '<div class="text-xs text-gray-500" style="margin-top:6px">' + _doeExperimentEsc(linkedRun) + (record.protocol_name ? ' · ' + _doeExperimentEsc(record.protocol_name) : '') + '</div>' +
    '</button>';
  }).join('') : gwEmpty({ icon: 'flask-conical', title: t('尚无关联实验记录'), desc: t('为本战役或本轮建议点创建一条可追溯的实验记录。') });
  _doeExperimentOpenDrawer({
    title: t('实验记录'),
    subtitle: scopeLabel,
    body: '<div style="display:grid;gap:10px">' + listHtml + '</div>',
    actions: '<button type="button" class="gw-btn-outline" data-exp-action="close">' + _doeExperimentEsc(t('关闭')) + '</button>' +
      '<button type="button" class="gw-btn primary" data-exp-action="new-record">' + icon('plus', { size: 14 }) + ' ' + _doeExperimentEsc(t('新建实验记录')) + '</button>'
  });
}

function _doeExperimentCreateForm() {
  var context = _doeExperimentContext || {};
  var campaign = context.campaign || {};
  var run = context.runId != null ? (campaign.runs || []).filter(function(item) { return String(item.id) === String(context.runId); })[0] : null;
  var point = run ? _doeParseJson(run.suggested_json, {}).point || {} : {};
  var suggested = Object.keys(point).length ? '<div class="gw-card" style="padding:10px;font-size:calc(12px * var(--font-scale));color:var(--text-secondary)">' +
    '<div style="font-weight:600;margin-bottom:5px">' + _doeExperimentEsc(t('本轮建议点')) + '</div>' +
    Object.keys(point).map(function(code) { return '<div>' + _doeExperimentEsc(window.gwFieldLabel ? window.gwFieldLabel(code) : code) + '：<span class="mono-num">' + _doeFmt(point[code], 4) + '</span></div>'; }).join('') +
  '</div>' : '';
  return '<div style="display:grid;gap:12px">' +
    '<div class="gw-card" style="padding:10px;color:var(--text-secondary);font-size:calc(12px * var(--font-scale))">' + _doeExperimentEsc(t('新记录将自动关联当前 DOE 战役；从轮次入口创建时也会自动关联该建议点。')) + '</div>' +
    '<label>' + _doeExperimentEsc(t('实验标题')) + '<input id="doeExpTitle" class="gw-input" style="width:100%;margin-top:4px" placeholder="' + _doeExperimentEsc(t('例如：第 2 轮反应条件验证')) + '"></label>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">' +
      '<label>' + _doeExperimentEsc(t('实验方案名称')) + '<input id="doeExpProtocol" class="gw-input" style="width:100%;margin-top:4px" placeholder="' + _doeExperimentEsc(t('例如：GC 定量方法')) + '"></label>' +
      '<label>' + _doeExperimentEsc(t('方案版本')) + '<input id="doeExpProtocolVersion" class="gw-input" style="width:100%;margin-top:4px" placeholder="V1.0"></label>' +
    '</div>' + suggested +
  '</div>';
}

function _doeExperimentSampleOptions(samples, selectedId) {
  return '<option value="">' + _doeExperimentEsc(t('不关联样品')) + '</option>' + (samples || []).map(function(sample) {
    return '<option value="' + Number(sample.id) + '"' + (String(selectedId) === String(sample.id) ? ' selected' : '') + '>' + _doeExperimentEsc(sample.sample_code + (sample.sample_type ? ' · ' + sample.sample_type : '')) + '</option>';
  }).join('');
}

function _doeExperimentReviewLabel(measurement) {
  if (!measurement.reviewed_at) return '<span class="text-xs" style="color:var(--warning)">' + _doeExperimentEsc(t('未人工复核')) + '</span>';
  var independent = measurement.review_mode === 'independent';
  var label = independent ? t('独立复核') : t('自复核');
  var reviewer = measurement.reviewed_by_name ? (' · ' + measurement.reviewed_by_name) : '';
  return '<span class="text-xs" style="color:' + (independent ? 'var(--success)' : 'var(--warning)') + '">' + _doeExperimentEsc(label + reviewer) + '</span>';
}

function _doeExperimentJsonPreview(raw, fallback) {
  if (!raw) return _doeExperimentEsc(fallback || t('暂无'));
  try { return _doeExperimentEsc(JSON.stringify(JSON.parse(raw))); }
  catch (e) { return _doeExperimentEsc(raw); }
}

function _doeExperimentLearningBody(detail, trainingState, registryModels, registryUnavailable) {
  var candidates = detail.candidates || [];
  var staging = trainingState && trainingState.staging || [];
  var jobs = trainingState && trainingState.jobs || [];
  var candidateRows = candidates.length ? candidates.map(function(candidate) {
    var type = candidate.candidate_type === 'model_calibration_candidate' ? t('模型校准候选') : t('黄金批次候选');
    var status = { pending: t('待人工决策'), confirmed: t('已确认'), rejected: t('已拒绝') }[candidate.status] || candidate.status;
    var buttons = candidate.status === 'pending'
      ? '<button type="button" class="gw-btn-outline" data-exp-action="confirm-candidate" data-candidate-id="' + Number(candidate.id) + '">' + _doeExperimentEsc(t('确认候选')) + '</button><button type="button" class="gw-btn-outline" data-exp-action="reject-candidate" data-candidate-id="' + Number(candidate.id) + '">' + _doeExperimentEsc(t('拒绝候选')) + '</button>'
      : candidate.candidate_type === 'model_calibration_candidate' && candidate.training_eligible === 1
        ? '<button type="button" class="gw-btn-outline" data-exp-action="stage-candidate" data-candidate-id="' + Number(candidate.id) + '">' + _doeExperimentEsc(t('进入训练暂存池')) + '</button>' : '';
    return '<div class="gw-card" style="padding:8px"><div style="display:flex;gap:8px;align-items:center"><b style="flex:1">' + _doeExperimentEsc(type) + '</b><span class="gw-tag">' + _doeExperimentEsc(status) + '</span></div><div class="text-xs text-gray-500" style="margin-top:4px">' + _doeExperimentEsc(candidate.reason || t('未填写理由')) + '</div><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:7px">' + buttons + '</div></div>';
  }).join('') : '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('尚未创建回流候选；候选本身不会自动写入黄金批次或启动训练。')) + '</div>';
  var stagingRows = staging.length ? staging.map(function(item) {
    return '<div class="gw-card" style="padding:8px"><div style="display:flex;gap:8px"><b style="flex:1">' + _doeExperimentEsc(t('训练数据快照 #') + item.id) + '</b><span class="gw-tag">' + _doeExperimentEsc(item.status) + '</span></div><code class="text-xs" style="word-break:break-all">' + _doeExperimentEsc(item.dataset_sha256) + '</code>' + (item.status === 'ready' ? '<div style="margin-top:7px"><button type="button" class="gw-btn-outline" data-exp-action="create-training-job" data-staging-id="' + Number(item.id) + '">' + _doeExperimentEsc(t('创建训练作业')) + '</button></div>' : '') + '</div>';
  }).join('') : '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('没有训练暂存快照。只有已确认的模型校准候选且含人工复核数值测量时才可生成。')) + '</div>';
  var jobRows = jobs.length ? jobs.map(function(job) {
    var controls = '';
    if (job.status === 'queued') controls += '<button type="button" class="gw-btn-outline" data-exp-action="validate-training-job" data-job-id="' + Number(job.id) + '">' + _doeExperimentEsc(t('验证数据集')) + '</button>';
    if (job.status === 'validated') controls += '<button type="button" class="gw-btn-outline" data-exp-action="start-training-job" data-job-id="' + Number(job.id) + '">' + _doeExperimentEsc(t('提交真实训练')) + '</button>';
    if (job.status === 'running') controls += '<button type="button" class="gw-btn-outline" data-exp-action="sync-training-job" data-job-id="' + Number(job.id) + '">' + _doeExperimentEsc(t('同步训练状态')) + '</button>';
    if (job.status === 'validated' && job.execution_status === 'succeeded' && Number(job.training_run_evidence_id) > 0) controls += '<button type="button" class="gw-btn-outline" data-exp-action="register-model" data-run-evidence-id="' + Number(job.training_run_evidence_id) + '">' + _doeExperimentEsc(t('登记模型候选')) + '</button>';
    return '<div class="gw-card" style="padding:8px"><div style="display:flex;gap:8px"><b style="flex:1">' + _doeExperimentEsc(t('训练作业 #') + job.id) + '</b><span class="gw-tag">' + _doeExperimentEsc(job.status + ' / ' + job.execution_status) + '</span></div><div class="text-xs text-gray-500" style="margin-top:4px">' + _doeExperimentEsc(job.failure_reason || t('无失败原因')) + '</div><details style="margin-top:6px"><summary class="text-xs" style="cursor:pointer">' + _doeExperimentEsc(t('数据验证与训练报告')) + '</summary><div class="text-xs" style="margin-top:5px;word-break:break-all"><b>' + _doeExperimentEsc(t('数据集验证')) + '：</b>' + _doeExperimentJsonPreview(job.validation_json, t('未验证')) + '<br><b>' + _doeExperimentEsc(t('训练指标')) + '：</b>' + _doeExperimentJsonPreview(job.training_metrics_json, t('尚无真实训练指标')) + '</div></details><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:7px">' + controls + '</div></div>';
  }).join('') : '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('尚未创建训练作业。数据集验证不代表训练完成，也不会产生模型版本。')) + '</div>';
  var modelRows = registryUnavailable ? '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('模型注册表仅管理员可查看和审批。')) + '</div>' : (registryModels || []).map(function(model) {
    var controls = '';
    if (model.status === 'candidate') controls += '<button type="button" class="gw-btn-outline" data-exp-action="validate-model" data-model-id="' + Number(model.id) + '">' + _doeExperimentEsc(t('验证模型证据')) + '</button>';
    if (model.status === 'validated') controls += '<button type="button" class="gw-btn-outline" data-exp-action="approve-model" data-model-id="' + Number(model.id) + '">' + _doeExperimentEsc(t('审批模型')) + '</button>';
    if (model.status === 'approved') controls += '<button type="button" class="gw-btn-outline" data-exp-action="activate-model" data-model-id="' + Number(model.id) + '">' + _doeExperimentEsc(t('激活模型')) + '</button>';
    if (model.status === 'retired') controls += '<button type="button" class="gw-btn-outline" data-exp-action="rollback-model" data-model-id="' + Number(model.id) + '">' + _doeExperimentEsc(t('回滚到该模型')) + '</button>';
    return '<div class="gw-card" style="padding:8px"><div style="display:flex;gap:8px"><b class="mono-num" style="flex:1">' + _doeExperimentEsc(model.model_version) + '</b><span class="gw-tag">' + _doeExperimentEsc(model.status) + '</span></div><div class="text-xs text-gray-500" style="margin-top:4px">' + _doeExperimentEsc(t('训练证据 #')) + _doeExperimentEsc(String(model.training_run_evidence_id)) + _doeExperimentEsc(' · ' + t('数据集 ')) + '<code>' + _doeExperimentEsc(String(model.dataset_sha256 || '').slice(0, 16)) + '</code></div><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:7px">' + controls + '</div></div>';
  }).join('') || '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('尚无可登记的模型制品。')) + '</div>';
  return '<section class="gw-card" style="padding:10px"><div style="font-weight:700">' + _doeExperimentEsc(t('复核、回流与模型学习链')) + '</div><div class="text-xs text-gray-500" style="margin-top:4px">' + _doeExperimentEsc(t('人工复核 → 候选人工确认 → 冻结训练快照 → 数据集验证 → 真实训练 → 证据登记 → 管理员审批/激活。每一步均独立留痕，不自动跨越。')) + '</div><details style="margin-top:10px"><summary style="cursor:pointer;font-weight:600">' + _doeExperimentEsc(t('创建回流候选')) + '</summary><div style="display:grid;gap:8px;margin-top:8px"><select id="doeExpCandidateType" class="gw-select"><option value="model_calibration_candidate">' + _doeExperimentEsc(t('模型校准候选')) + '</option><option value="golden_batch_candidate">' + _doeExperimentEsc(t('黄金批次候选')) + '</option></select><textarea id="doeExpCandidateReason" class="gw-input" style="min-height:54px" placeholder="' + _doeExperimentEsc(t('必须说明候选理由和适用边界')) + '"></textarea><button type="button" class="gw-btn-outline" data-exp-action="create-candidate">' + _doeExperimentEsc(t('创建待决候选')) + '</button></div></details><div style="margin-top:10px;display:grid;gap:6px">' + candidateRows + '</div><div style="font-weight:600;margin-top:12px">' + _doeExperimentEsc(t('训练暂存与作业')) + '</div><div style="display:grid;gap:6px;margin-top:6px">' + stagingRows + jobRows + '</div><div style="font-weight:600;margin-top:12px">' + _doeExperimentEsc(t('模型证据与审批入口')) + '</div><div style="display:grid;gap:6px;margin-top:6px">' + modelRows + '</div></section>';
}

function _doeExperimentDetailBody(detail, trainingState, registryModels, registryUnavailable) {
  var editable = detail.status === 'draft' || detail.status === 'in_progress';
  var samples = detail.samples || [];
  var measurements = detail.measurements || [];
  var attachments = detail.attachments || [];
  var sampleEvents = detail.sample_events || [];
  var protocolSnapshot = _doeParseJson(detail.protocol_snapshot_json, {});
  var acceptanceCriteria = _doeParseJson(detail.acceptance_criteria_json, {});
  var acceptanceResult = _doeParseJson(detail.acceptance_result_json, {});
  var sampleRows = samples.length ? samples.map(function(sample) {
    return '<div class="gw-card" style="padding:8px"><b>' + _doeExperimentEsc(sample.sample_code) + '</b>' +
      '<div class="text-xs text-gray-500" style="margin-top:3px">' + _doeExperimentEsc([sample.sample_type, sample.batch_code, sample.storage_condition].filter(Boolean).join(' · ') || t('未补充样品属性')) + '</div></div>';
  }).join('') : '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('尚未记录样品')) + '</div>';
  var measurementRows = measurements.length ? measurements.map(function(measurement) {
    var label = window.gwFieldLabel ? window.gwFieldLabel(measurement.field_code) : measurement.field_code;
    var value = measurement.value_number != null ? _doeFmt(measurement.value_number, 6) : _doeExperimentEsc(measurement.value_text || '—');
    var trace = [measurement.method_code, measurement.method_version, measurement.instrument_code, measurement.reagent_lot].filter(Boolean).join(' · ');
    var reviewButton = measurement.status === 'valid' && !measurement.reviewed_at ? '<button type="button" class="gw-btn-outline" style="margin-top:6px" data-exp-action="review-measurement" data-measurement-id="' + Number(measurement.id) + '">' + _doeExperimentEsc(t('人工复核')) + '</button>' : '';
    return '<div class="gw-card" style="padding:8px"><div style="display:flex;gap:8px"><b style="flex:1">' + _doeExperimentEsc(label) + '</b><span class="mono-num">' + value + (measurement.unit ? ' ' + _doeExperimentEsc(measurement.unit) : '') + '</span></div>' +
      '<div class="text-xs text-gray-500" style="margin-top:3px">' + _doeExperimentEsc(trace || t('未补充方法/仪器信息')) + '</div><div style="margin-top:4px">' + _doeExperimentReviewLabel(measurement) + '</div>' + reviewButton + '</div>';
  }).join('') : '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('开始实验后可新增结构化测量记录')) + '</div>';
  var attachmentRows = attachments.length ? attachments.map(function(attachment) {
    return '<div class="gw-card" style="padding:8px"><b>' + _doeExperimentEsc(attachment.file_name) + '</b><div class="text-xs text-gray-500" style="margin-top:3px">' + _doeExperimentEsc(attachment.attachment_type || t('实验附件')) + '</div></div>';
  }).join('') : '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('尚未关联附件')) + '</div>';
  var eventRows = sampleEvents.length ? sampleEvents.map(function(item) {
    var labels = { received: '接收', moved: '转移', split: '分样', merged: '合样', consumed: '消耗', void: '作废' };
    return '<div class="gw-card" style="padding:8px"><b>' + _doeExperimentEsc(t(labels[item.event_type] || item.event_type)) + '</b><div class="text-xs text-gray-500" style="margin-top:3px">' + _doeExperimentEsc([item.location, item.quantity != null ? String(item.quantity) + (item.unit ? ' ' + item.unit : '') : '', item.reason].filter(Boolean).join(' · ') || t('未补充流转详情')) + '</div></div>';
  }).join('') : '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('尚未记录样品流转事件')) + '</div>';
  var protocolSummary = detail.protocol_snapshot_json
    ? '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('方案正文、接受标准和方法事实已固化')) + (detail.instrument_calibration_status ? ' · ' + _doeExperimentEsc(detail.instrument_calibration_status) : '') + '</div>'
    : '<div class="text-xs" style="color:var(--warning)">' + _doeExperimentEsc(t('未固化受控方案；实验不能完成')) + '</div>';
  var acceptanceSummary = detail.acceptance_result_json
    ? '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('接受标准已处理')) + '：' + _doeExperimentEsc(acceptanceResult.status || acceptanceResult.result || t('已记录')) + '</div>'
    : '<div class="text-xs" style="color:var(--warning)">' + _doeExperimentEsc(t('未记录接受标准处理结果；实验不能完成')) + '</div>';
  var addForms = editable ?
    (detail.status === 'draft' ? '<details class="gw-card" style="padding:10px"><summary style="cursor:pointer;font-weight:700">' + _doeExperimentEsc(t('受控方案与接受标准')) + '</summary><div style="display:grid;gap:8px;margin-top:10px"><textarea id="doeExpProtocolBody" class="gw-input" style="min-height:72px" placeholder="' + _doeExperimentEsc(t('方案正文快照')) + '">' + _doeExperimentEsc(protocolSnapshot.body || '') + '</textarea><textarea id="doeExpAcceptanceCriteria" class="gw-input" style="min-height:56px" placeholder="' + _doeExperimentEsc(t('接受标准或判定规则')) + '">' + _doeExperimentEsc(acceptanceCriteria.rule || '') + '</textarea><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input id="doeExpMethodVersion" class="gw-input" value="' + _doeExperimentEsc(detail.method_version || '') + '" placeholder="' + _doeExperimentEsc(t('方法版本')) + '"><select id="doeExpCalibration" class="gw-select"><option value="unmanaged"' + (detail.instrument_calibration_status === 'unmanaged' ? ' selected' : '') + '>' + _doeExperimentEsc(t('仪器校准：未管理')) + '</option><option value="valid"' + (detail.instrument_calibration_status === 'valid' ? ' selected' : '') + '>' + _doeExperimentEsc(t('仪器校准：有效')) + '</option><option value="expired"' + (detail.instrument_calibration_status === 'expired' ? ' selected' : '') + '>' + _doeExperimentEsc(t('仪器校准：过期')) + '</option></select></div><button type="button" class="gw-btn-outline" data-exp-action="save-protocol">' + _doeExperimentEsc(t('固化受控方案')) + '</button></div></details>' : '') +
    (detail.status === 'in_progress' ? '<details class="gw-card" style="padding:10px"><summary style="cursor:pointer;font-weight:700">' + _doeExperimentEsc(t('接受标准处理与偏差')) + '</summary><div style="display:grid;gap:8px;margin-top:10px"><select id="doeExpAcceptanceStatus" class="gw-select"><option value="passed">' + _doeExperimentEsc(t('通过')) + '</option><option value="failed">' + _doeExperimentEsc(t('不通过')) + '</option><option value="conditional">' + _doeExperimentEsc(t('条件通过')) + '</option></select><textarea id="doeExpDeviation" class="gw-input" style="min-height:56px" placeholder="' + _doeExperimentEsc(t('偏差说明（无偏差可留空）')) + '"></textarea><button type="button" class="gw-btn-outline" data-exp-action="save-acceptance">' + _doeExperimentEsc(t('记录处理结果')) + '</button></div></details>' : '') +
    '<details class="gw-card" style="padding:10px"><summary style="cursor:pointer;font-weight:700">' + _doeExperimentEsc(t('新增样品')) + '</summary><div style="display:grid;gap:8px;margin-top:10px">' +
      '<input id="doeExpSampleCode" class="gw-input" placeholder="' + _doeExperimentEsc(t('样品编码')) + '"><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input id="doeExpSampleBatch" class="gw-input" placeholder="' + _doeExperimentEsc(t('批次号（可选）')) + '"><input id="doeExpSampleType" class="gw-input" placeholder="' + _doeExperimentEsc(t('样品类型（可选）')) + '"></div><input id="doeExpSampleStorage" class="gw-input" placeholder="' + _doeExperimentEsc(t('存储条件（可选）')) + '"><button type="button" class="gw-btn-outline" data-exp-action="add-sample">' + _doeExperimentEsc(t('保存样品')) + '</button></div></details>' +
    '<details class="gw-card" style="padding:10px"><summary style="cursor:pointer;font-weight:700">' + _doeExperimentEsc(t('新增测量（含方法与仪器）')) + '</summary><div style="display:grid;gap:8px;margin-top:10px">' +
      '<select id="doeExpMeasurementSample" class="gw-select">' + _doeExperimentSampleOptions(samples) + '</select><input id="doeExpFieldCode" class="gw-input" placeholder="' + _doeExperimentEsc(t('已登记的测量指标编码')) + '"><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input id="doeExpValue" class="gw-input mono-num" type="number" step="any" placeholder="' + _doeExperimentEsc(t('数值测量值')) + '"><input id="doeExpUnit" class="gw-input" placeholder="' + _doeExperimentEsc(t('单位（可选）')) + '"></div><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input id="doeExpMethodCode" class="gw-input" placeholder="' + _doeExperimentEsc(t('方法编号（可选）')) + '"><input id="doeExpMethodVersion" class="gw-input" placeholder="' + _doeExperimentEsc(t('方法版本（可选）')) + '"></div><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input id="doeExpInstrument" class="gw-input" placeholder="' + _doeExperimentEsc(t('仪器编号（可选）')) + '"><input id="doeExpReagentLot" class="gw-input" placeholder="' + _doeExperimentEsc(t('试剂批号（可选）')) + '"></div><button type="button" class="gw-btn-outline" data-exp-action="add-measurement">' + _doeExperimentEsc(t('保存测量')) + '</button></div></details>' +
    '<details class="gw-card" style="padding:10px"><summary style="cursor:pointer;font-weight:700">' + _doeExperimentEsc(t('关联附件')) + '</summary><div style="display:grid;gap:8px;margin-top:10px">' +
      '<select id="doeExpAttachmentSample" class="gw-select">' + _doeExperimentSampleOptions(samples) + '</select><input id="doeExpAttachmentPath" class="gw-input" placeholder="' + _doeExperimentEsc(t('受控本地文件路径')) + '"><input id="doeExpAttachmentType" class="gw-input" placeholder="' + _doeExperimentEsc(t('附件类型（例如：原始谱图）')) + '"><div class="text-xs text-gray-500">' + _doeExperimentEsc(t('文件写入时会由系统校验路径、大小与 SHA-256，不需要手工录入校验值。')) + '</div><button type="button" class="gw-btn-outline" data-exp-action="add-attachment">' + _doeExperimentEsc(t('保存附件关联')) + '</button></div></details>' +
    '<details class="gw-card" style="padding:10px"><summary style="cursor:pointer;font-weight:700">' + _doeExperimentEsc(t('样品流转')) + '</summary><div style="display:grid;gap:8px;margin-top:10px"><select id="doeExpEventSample" class="gw-select">' + _doeExperimentSampleOptions(samples) + '</select><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><select id="doeExpEventType" class="gw-select"><option value="received">' + _doeExperimentEsc(t('接收')) + '</option><option value="moved">' + _doeExperimentEsc(t('转移')) + '</option><option value="split">' + _doeExperimentEsc(t('分样')) + '</option><option value="merged">' + _doeExperimentEsc(t('合样')) + '</option><option value="consumed">' + _doeExperimentEsc(t('消耗')) + '</option><option value="void">' + _doeExperimentEsc(t('作废')) + '</option></select><input id="doeExpEventLocation" class="gw-input" placeholder="' + _doeExperimentEsc(t('位置（可选）')) + '"></div><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input id="doeExpEventQuantity" type="number" step="any" class="gw-input mono-num" placeholder="' + _doeExperimentEsc(t('数量（可选）')) + '"><input id="doeExpEventUnit" class="gw-input" placeholder="' + _doeExperimentEsc(t('单位（可选）')) + '"></div><input id="doeExpEventReason" class="gw-input" placeholder="' + _doeExperimentEsc(t('原因/说明（可选）')) + '"><button type="button" class="gw-btn-outline" data-exp-action="add-sample-event">' + _doeExperimentEsc(t('记录样品流转')) + '</button></div></details>' : '';
  return '<div style="display:grid;gap:12px"><div class="gw-card" style="padding:10px;border-left:3px solid var(--accent)"><div style="display:flex;gap:8px"><b style="flex:1">' + _doeExperimentEsc(detail.title) + '</b><span class="gw-tag">' + _doeExperimentEsc(_doeExperimentStatusLabel(detail.status)) + '</span></div><div class="text-xs text-gray-500" style="margin-top:5px">' + _doeExperimentEsc(_doeExperimentStatusTip(detail.status)) + '</div></div>' +
    '<section><div style="font-weight:700;margin-bottom:6px">' + _doeExperimentEsc(t('受控方案与接受标准')) + '</div>' + protocolSummary + acceptanceSummary + '</section>' +
    '<section><div style="font-weight:700;margin-bottom:6px">' + _doeExperimentEsc(t('样品与批次')) + '</div><div style="display:grid;gap:6px">' + sampleRows + '</div></section>' +
    '<section><div style="font-weight:700;margin-bottom:6px">' + _doeExperimentEsc(t('样品流转')) + '</div><div style="display:grid;gap:6px">' + eventRows + '</div></section>' +
    '<section><div style="font-weight:700;margin-bottom:6px">' + _doeExperimentEsc(t('测量、方法与仪器')) + '</div><div style="display:grid;gap:6px">' + measurementRows + '</div></section>' +
    '<section><div style="font-weight:700;margin-bottom:6px">' + _doeExperimentEsc(t('附件与原始记录')) + '</div><div style="display:grid;gap:6px">' + attachmentRows + '</div></section>' + addForms + _doeExperimentLearningBody(detail, trainingState, registryModels, registryUnavailable) + '</div>';
}

async function doeOpenExperimentDetail(experimentId) {
  var detail;
  try { detail = _doeExperimentUnwrap(await window.api.experiment.get(parseInt(String(experimentId), 10))); }
  catch (e) { showToast(t('读取实验详情失败：') + (e.message || ''), 'error'); return; }
  if (!detail) { showToast(t('实验记录不存在或无访问权限'), 'error'); return; }
  var trainingState = { staging: [], jobs: [] };
  try { trainingState = _doeExperimentUnwrap(await window.api.experiment.trainingState(Number(detail.id))) || trainingState; }
  catch (e) { showToast(t('读取训练状态失败：') + (e.message || ''), 'warning'); }
  var registryModels = [];
  var registryUnavailable = false;
  try {
    if (!window.api.modelRegistry) registryUnavailable = true;
    else registryModels = _doeExperimentUnwrap(await window.api.modelRegistry.list(detail.process_code)) || [];
  } catch (e) { registryUnavailable = true; }
  _doeExperimentRecordId = Number(detail.id);
  _doeExperimentOpenDrawer({
    title: t('实验记录详情'),
    subtitle: _doeExperimentStatusTip(detail.status),
    body: _doeExperimentDetailBody(detail, trainingState, registryModels, registryUnavailable),
    actions: '<button type="button" class="gw-btn-outline" data-exp-action="back-records">' + _doeExperimentEsc(t('返回列表')) + '</button>' +
      (detail.status === 'draft' ? '<button type="button" class="gw-btn primary" data-exp-action="start-experiment" data-experiment-id="' + Number(detail.id) + '">' + _doeExperimentEsc(t('开始实验')) + '</button>' : '') +
      (detail.status === 'in_progress' ? '<button type="button" class="gw-btn primary" data-exp-action="complete-experiment" data-experiment-id="' + Number(detail.id) + '">' + _doeExperimentEsc(t('完成实验')) + '</button>' : '') +
      (detail.status === 'draft' || detail.status === 'in_progress' ? '<button type="button" class="gw-btn-outline" data-exp-action="void-experiment" data-experiment-id="' + Number(detail.id) + '">' + _doeExperimentEsc(t('作废实验')) + '</button>' : '')
  });
}

async function _doeExperimentHandleAction(event) {
  var button = event.target.closest('[data-exp-action]');
  if (!button || !_doeExperimentDrawerHandle || !_doeExperimentDrawerHandle.el.contains(button)) return;
  var action = button.getAttribute('data-exp-action');
  var context = _doeExperimentContext || {};
  if (action === 'close') { _doeExperimentCloseDrawer(); return; }
  if (action === 'back-records') { doeOpenExperimentRecords(context.campaignId, context.runId); return; }
  if (action === 'open-record') { doeOpenExperimentDetail(parseInt(button.getAttribute('data-experiment-id'), 10)); return; }
  if (action === 'new-record') {
    _doeExperimentOpenDrawer({ title: t('新建实验记录'), subtitle: t('自动保留 DOE 战役/轮次关联'), body: _doeExperimentCreateForm(), actions: '<button type="button" class="gw-btn-outline" data-exp-action="back-records">' + _doeExperimentEsc(t('取消')) + '</button><button type="button" class="gw-btn primary" data-exp-action="save-record">' + _doeExperimentEsc(t('创建记录')) + '</button>' });
    return;
  }
  if (action === 'save-record') {
    var title = _doeExperimentRead('doeExpTitle');
    if (!title) { showToast(t('请填写实验标题'), 'warning'); return; }
    var createToken = await ensureDoeExperimentToken(); if (!createToken) return;
    try {
      var created = _doeExperimentUnwrap(await window.api.experiment.create({ title: title, process_code: context.campaign.process_code, linked_doe_campaign_id: context.campaignId, linked_doe_run_id: context.runId, protocol_name: _doeExperimentRead('doeExpProtocol'), protocol_version: _doeExperimentRead('doeExpProtocolVersion') }, createToken));
      showToast(t('实验记录已创建'), 'success'); doeOpenExperimentDetail(created.id);
    } catch (e) { showToast(t('创建实验记录失败：') + (e.message || ''), 'error'); }
    return;
  }
  var experimentId = parseInt(button.getAttribute('data-experiment-id'), 10);
  if (!Number.isFinite(experimentId) || experimentId <= 0) experimentId = _doeExperimentRecordId;
  if (!Number.isFinite(experimentId) || experimentId <= 0) return;
  if (action === 'review-measurement') {
    var measurementId = parseInt(button.getAttribute('data-measurement-id'), 10);
    if (!Number.isFinite(measurementId) || measurementId <= 0) return;
    var reviewNote = window.prompt(t('填写复核说明（可选）。页面会如实显示自复核或独立复核。'));
    if (reviewNote === null) return;
    var reviewToken = await ensureDoeExperimentToken(); if (!reviewToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.reviewMeasurement(experimentId, measurementId, reviewNote, reviewToken)); showToast(t('测量人工复核已记录'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('测量复核失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'create-candidate') {
    var candidateReason = _doeExperimentRead('doeExpCandidateReason');
    if (!candidateReason) { showToast(t('请填写候选理由和适用边界'), 'warning'); return; }
    var candidateToken = await ensureDoeExperimentToken(); if (!candidateToken) return;
    try {
      _doeExperimentUnwrap(await window.api.experiment.createFeedbackCandidate(experimentId, _doeExperimentRead('doeExpCandidateType'), candidateReason, candidateToken));
      showToast(t('回流候选已创建，仍需人工确认'), 'success'); doeOpenExperimentDetail(experimentId);
    } catch (e) { showToast(t('创建回流候选失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'confirm-candidate' || action === 'reject-candidate') {
    var candidateId = parseInt(button.getAttribute('data-candidate-id'), 10);
    if (!Number.isFinite(candidateId) || candidateId <= 0) return;
    var isReject = action === 'reject-candidate';
    var decisionNote = window.prompt(isReject ? t('请填写拒绝候选的原因') : t('填写确认意见（可选）'));
    if (decisionNote === null || (isReject && !String(decisionNote).trim())) return;
    var decisionToken = await ensureDoeExperimentToken(); if (!decisionToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.decideFeedbackCandidate(candidateId, isReject ? 'rejected' : 'confirmed', decisionNote, decisionToken)); showToast(isReject ? t('候选已拒绝') : t('候选已确认'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('候选决策失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'stage-candidate') {
    var stageCandidateId = parseInt(button.getAttribute('data-candidate-id'), 10);
    if (!Number.isFinite(stageCandidateId) || stageCandidateId <= 0) return;
    var stageToken = await ensureDoeExperimentToken(); if (!stageToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.stageTrainingCandidate(stageCandidateId, stageToken)); showToast(t('已冻结训练数据快照'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('进入训练暂存池失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'create-training-job') {
    var stagingId = parseInt(button.getAttribute('data-staging-id'), 10);
    if (!Number.isFinite(stagingId) || stagingId <= 0) return;
    var jobToken = await ensureDoeExperimentToken(); if (!jobToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.createTrainingJob(stagingId, jobToken)); showToast(t('训练作业已创建；请先验证数据集'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('创建训练作业失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'validate-training-job') {
    var validateJobId = parseInt(button.getAttribute('data-job-id'), 10);
    if (!Number.isFinite(validateJobId) || validateJobId <= 0) return;
    var validationToken = await ensureDoeExperimentToken(); if (!validationToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.validateTrainingJob(validateJobId, validationToken)); showToast(t('数据集验证收据已生成；尚未训练或产生模型版本'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('验证训练数据集失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'start-training-job') {
    var startJobId = parseInt(button.getAttribute('data-job-id'), 10);
    if (!Number.isFinite(startJobId) || startJobId <= 0) return;
    var featureInput = window.prompt(t('输入特征 field_code，逗号分隔'));
    if (featureInput === null) return;
    var targetInput = window.prompt(t('输入目标 field_code，逗号分隔'));
    if (targetInput === null) return;
    var features = String(featureInput).split(',').map(function(code) { return code.trim(); }).filter(Boolean);
    var targets = String(targetInput).split(',').map(function(code) { return code.trim(); }).filter(Boolean);
    if (!features.length || !targets.length) { showToast(t('至少需要一个特征字段和一个目标字段'), 'warning'); return; }
    var trainToken = await ensureDoeTrainingToken(); if (!trainToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.startTrainingJob(startJobId, { feature_field_codes: features, target_field_codes: targets, model_type: 'xgboost' }, trainToken)); showToast(t('真实训练请求已提交；请同步状态读取 ML 收据'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('提交真实训练失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'sync-training-job') {
    var syncJobId = parseInt(button.getAttribute('data-job-id'), 10);
    if (!Number.isFinite(syncJobId) || syncJobId <= 0) return;
    var syncToken = await ensureDoeExperimentToken(); if (!syncToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.syncTrainingJob(syncJobId, syncToken)); showToast(t('训练状态已同步；仅有同一训练运行的制品收据才会成功'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('同步训练状态失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'register-model' || action === 'validate-model' || action === 'approve-model' || action === 'activate-model' || action === 'rollback-model') {
    if (!window.api.modelRegistry) { showToast(t('当前版本未启用模型注册表接口'), 'error'); return; }
    try {
      if (action === 'register-model') {
        var registerRunEvidenceId = parseInt(button.getAttribute('data-run-evidence-id'), 10);
        _doeExperimentUnwrap(await window.api.modelRegistry.registerCandidate(registerRunEvidenceId));
        showToast(t('模型制品已登记为候选，尚未审批或激活'), 'success');
      } else if (action === 'validate-model') {
        _doeExperimentUnwrap(await window.api.modelRegistry.validate(parseInt(button.getAttribute('data-model-id'), 10)));
        showToast(t('模型证据已验证'), 'success');
      } else {
        var modelId = parseInt(button.getAttribute('data-model-id'), 10);
        var noteLabel = action === 'approve-model' ? t('请填写审批意见') : action === 'activate-model' ? t('请填写激活发布说明') : t('请填写回滚原因');
        var modelNote = window.prompt(noteLabel);
        if (!modelNote || !String(modelNote).trim()) return;
        var op = action === 'approve-model' ? 'model.registry.approve' : 'model.registry.activate';
        var modelToken = await ensureDoeModelRegistryToken(op); if (!modelToken) return;
        if (action === 'approve-model') _doeExperimentUnwrap(await window.api.modelRegistry.approve(modelId, modelNote, modelToken));
        else if (action === 'activate-model') _doeExperimentUnwrap(await window.api.modelRegistry.activate(modelId, modelNote, modelToken));
        else _doeExperimentUnwrap(await window.api.modelRegistry.rollback(modelId, modelNote, modelToken));
        showToast(action === 'approve-model' ? t('模型已审批') : action === 'activate-model' ? t('模型已激活') : t('模型回滚已执行'), 'success');
      }
      doeOpenExperimentDetail(experimentId);
    } catch (e) { showToast(t('模型注册表操作失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'start-experiment' || action === 'complete-experiment' || action === 'void-experiment') {
    var status = action === 'start-experiment' ? 'in_progress' : action === 'complete-experiment' ? 'completed' : 'void';
    var note = status === 'void' ? window.prompt(t('请填写作废原因')) : '';
    if (status === 'void' && !note) return;
    var transitionToken = await ensureDoeExperimentToken(); if (!transitionToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.transition(experimentId, status, note, transitionToken)); showToast(t('实验状态已更新'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('更新实验状态失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'save-protocol') {
    var body = _doeExperimentRead('doeExpProtocolBody');
    var criteria = _doeExperimentRead('doeExpAcceptanceCriteria');
    if (!body || !criteria) { showToast(t('请填写方案正文快照和接受标准'), 'warning'); return; }
    var protocolToken = await ensureDoeExperimentToken(); if (!protocolToken) return;
    try {
      _doeExperimentUnwrap(await window.api.experiment.setControlledProtocol(experimentId, { protocol_snapshot: { body: body, protocol_name: _doeExperimentRead('doeExpProtocol') || null, protocol_version: _doeExperimentRead('doeExpProtocolVersion') || null }, acceptance_criteria: { rule: criteria }, method_version: _doeExperimentRead('doeExpMethodVersion'), instrument_calibration_status: _doeExperimentRead('doeExpCalibration') }, protocolToken));
      showToast(t('受控方案已固化'), 'success'); doeOpenExperimentDetail(experimentId);
    } catch (e) { showToast(t('固化受控方案失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'save-acceptance') {
    var acceptanceToken = await ensureDoeExperimentToken(); if (!acceptanceToken) return;
    try {
      _doeExperimentUnwrap(await window.api.experiment.recordAcceptanceResult(experimentId, { status: _doeExperimentRead('doeExpAcceptanceStatus') }, { note: _doeExperimentRead('doeExpDeviation') || null }, acceptanceToken));
      showToast(t('接受标准处理结果已记录'), 'success'); doeOpenExperimentDetail(experimentId);
    } catch (e) { showToast(t('记录接受标准失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'add-sample') {
    var sampleCode = _doeExperimentRead('doeExpSampleCode');
    if (!sampleCode) { showToast(t('请填写样品编码'), 'warning'); return; }
    var sampleToken = await ensureDoeExperimentToken(); if (!sampleToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.addSample(experimentId, { sample_code: sampleCode, batch_code: _doeExperimentRead('doeExpSampleBatch'), sample_type: _doeExperimentRead('doeExpSampleType'), storage_condition: _doeExperimentRead('doeExpSampleStorage') }, sampleToken)); showToast(t('样品已保存'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('保存样品失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'add-measurement') {
    var fieldCode = _doeExperimentRead('doeExpFieldCode');
    var rawValue = _doeExperimentRead('doeExpValue');
    var numberValue = rawValue === '' ? null : parseFloat(rawValue);
    if (!fieldCode || rawValue === '' || !Number.isFinite(numberValue)) { showToast(t('请填写已登记的测量指标和有效数值'), 'warning'); return; }
    var measurementToken = await ensureDoeExperimentToken(); if (!measurementToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.addMeasurement(experimentId, { sample_id: _doeExperimentOptionalId('doeExpMeasurementSample'), field_code: fieldCode, value_number: numberValue, unit: _doeExperimentRead('doeExpUnit'), method_code: _doeExperimentRead('doeExpMethodCode'), method_version: _doeExperimentRead('doeExpMethodVersion'), instrument_code: _doeExperimentRead('doeExpInstrument'), reagent_lot: _doeExperimentRead('doeExpReagentLot'), measured_at: new Date().toISOString() }, measurementToken)); showToast(t('测量记录已保存'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('保存测量失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'add-attachment') {
    var localPath = _doeExperimentRead('doeExpAttachmentPath');
    if (!localPath) { showToast(t('请填写受控本地文件路径'), 'warning'); return; }
    var attachmentToken = await ensureDoeExperimentToken(); if (!attachmentToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.addAttachment(experimentId, { sample_id: _doeExperimentOptionalId('doeExpAttachmentSample'), local_path: localPath, attachment_type: _doeExperimentRead('doeExpAttachmentType') }, attachmentToken)); showToast(t('附件已关联并完成校验'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('关联附件失败：') + (e.message || ''), 'error'); }
    return;
  }
  if (action === 'add-sample-event') {
    var quantityRaw = _doeExperimentRead('doeExpEventQuantity');
    var quantity = quantityRaw === '' ? null : parseFloat(quantityRaw);
    if (quantityRaw !== '' && (!Number.isFinite(quantity) || quantity < 0)) { showToast(t('样品数量必须是非负有效数字'), 'warning'); return; }
    var eventToken = await ensureDoeExperimentToken(); if (!eventToken) return;
    try {
      _doeExperimentUnwrap(await window.api.experiment.recordSampleEvent(experimentId, { sample_id: _doeExperimentOptionalId('doeExpEventSample'), event_type: _doeExperimentRead('doeExpEventType'), quantity: quantity, unit: _doeExperimentRead('doeExpEventUnit'), location: _doeExperimentRead('doeExpEventLocation'), reason: _doeExperimentRead('doeExpEventReason') }, eventToken));
      showToast(t('样品流转已记录'), 'success'); doeOpenExperimentDetail(experimentId);
    } catch (e) { showToast(t('记录样品流转失败：') + (e.message || ''), 'error'); }
  }
}

// ── V5.5 R3：DOE 轮次不可变运行清单（只读复现依据） ──

function _doeManifestText(value, emptyText) {
  return value == null || value === '' ? t(emptyText || '未签封') : String(value);
}

function _doeManifestSettingsHtml(raw) {
  var settings = _doeParseJson(raw, {});
  var rows = [];
  if (settings.acquisition) {
    rows.push([t('采集函数'), DOE_ACQ_LABEL[settings.acquisition] ? t(DOE_ACQ_LABEL[settings.acquisition]) : t('已签封采集策略')]);
  }
  if (settings.strategy) {
    var strategies = { ei_topk: 'EI Top-K 独立候选', qei_virtual_batch_decorrelated: '虚拟批次去相关候选' };
    rows.push([t('候选策略'), t(strategies[settings.strategy] || '已签封候选策略')]);
  }
  if (!rows.length) return '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('未登记额外运行设置')) + '</div>';
  return rows.map(function(row) {
    return '<div style="display:flex;justify-content:space-between;gap:12px;padding:5px 0;border-bottom:1px solid var(--border)"><span class="text-xs text-gray-500">' + _doeExperimentEsc(row[0]) + '</span><span style="text-align:right">' + _doeExperimentEsc(row[1]) + '</span></div>';
  }).join('');
}

function _doeManifestHashRow(label, value) {
  return '<div style="display:grid;grid-template-columns:130px minmax(0,1fr);gap:10px;padding:6px 0;border-bottom:1px solid var(--border)"><span class="text-xs text-gray-500">' + _doeExperimentEsc(label) + '</span><code class="mono-num" style="font-size:calc(11px * var(--font-scale));word-break:break-all;color:var(--text-secondary)">' + _doeExperimentEsc(_doeManifestText(value)) + '</code></div>';
}

async function doeShowRunManifest(runId) {
  var id = parseInt(String(runId), 10);
  if (!Number.isFinite(id) || id <= 0 || !window.api.manifest) return;
  var response;
  try { response = await window.api.manifest.get('doe_run', id); }
  catch (e) { showToast(t('读取运行清单失败：') + (e.message || ''), 'error'); return; }
  if (!response || response.ok === false) {
    var isAbsent = response && response.errorCode === 'NOT_FOUND';
    window.gwDrawer({
      title: t('运行清单/复现依据'),
      subtitle: t('DOE 轮次 #{n}', { n: id }),
      icon: 'shield-check',
      width: '680px',
      body: '<div class="gw-card" style="padding:14px;color:var(--text-secondary)">' + _doeExperimentEsc(isAbsent ? t('该历史轮次尚未签封运行清单；新生成的建议点会自动签封。') : t('运行清单暂不可读取，请稍后重试。')) + '</div>'
    });
    return;
  }
  var manifest = response.data != null ? response.data : response;
  var body = '<div style="display:grid;gap:14px">' +
    '<div class="gw-card" style="padding:12px;border-left:3px solid var(--success)"><div style="font-weight:700">' + _doeExperimentEsc(t('不可变签封记录')) + '</div><div class="text-xs text-gray-500" style="margin-top:5px">' + _doeExperimentEsc(t('此清单仅用于复现与审计；页面不提供编辑或覆盖历史记录的操作。')) + '</div></div>' +
    '<section><div style="font-weight:700;margin-bottom:6px">' + _doeExperimentEsc(t('运行身份')) + '</div>' +
      '<div class="gw-card" style="padding:10px">' +
        '<div style="display:flex;justify-content:space-between;gap:12px;padding:5px 0;border-bottom:1px solid var(--border)"><span class="text-xs text-gray-500">' + _doeExperimentEsc(t('算法版本')) + '</span><span class="mono-num">' + _doeExperimentEsc(_doeManifestText(manifest.algorithm_version, '未登记')) + '</span></div>' +
        '<div style="display:flex;justify-content:space-between;gap:12px;padding:5px 0"><span class="text-xs text-gray-500">' + _doeExperimentEsc(t('模型版本')) + '</span><span class="mono-num">' + _doeExperimentEsc(_doeManifestText(manifest.model_version, '未登记')) + '</span></div>' +
      '</div></section>' +
    '<section><div style="font-weight:700;margin-bottom:6px">' + _doeExperimentEsc(t('设置摘要')) + '</div><div class="gw-card" style="padding:10px">' + _doeManifestSettingsHtml(manifest.settings_json) + '</div></section>' +
    '<section><div style="font-weight:700;margin-bottom:6px">' + _doeExperimentEsc(t('签封校验哈希')) + '</div><div class="gw-card" style="padding:10px">' +
      _doeManifestHashRow(t('运行清单哈希'), manifest.manifest_sha256) +
      _doeManifestHashRow(t('输入快照哈希'), manifest.input_snapshot_sha256) +
      _doeManifestHashRow(t('模型池哈希'), manifest.model_pool_sha256) +
      _doeManifestHashRow(t('规则集哈希'), manifest.rule_set_sha256) +
      _doeManifestHashRow(t('单位集哈希'), manifest.unit_set_sha256) +
      _doeManifestHashRow(t('工艺图谱哈希'), manifest.graph_sha256) +
    '</div></section>' +
    '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('签封时间：{time}', { time: manifest.created_at || t('未知') })) + '</div>' +
  '</div>';
  window.gwDrawer({ title: t('运行清单/复现依据'), subtitle: t('DOE 轮次 #{n} · 只读', { n: id }), icon: 'shield-check', width: '680px', body: body });
}

if (!window._doeManifestEventBound) {
  window._doeManifestEventBound = true;
  document.addEventListener('click', function(event) {
    var trigger = event.target.closest('[data-doe-action="show-manifest"]');
    if (!trigger) return;
    var runId = parseInt(trigger.getAttribute('data-doe-run-id'), 10);
    if (!Number.isFinite(runId) || runId <= 0) return;
    event.preventDefault();
    doeShowRunManifest(runId);
  });
}

/* ──────────────────────────────────────────────────────────────────────────
 * P1-4 事件委托（doe.* 命名空间）——单事件按钮薄转调原全局函数。
 * 本页另有两套自带委托 data-exp-action / data-doe-action（各有独立 addEventListener
 * 派发器 + 类型校验），非内联处理器、census 不计，本次一行未动。
 * ────────────────────────────────────────────────────────────────────────── */
gwRegisterActions({
  'doe.closeModal':            function () { closeModal(); },
  'doe.showCampaignModal':     function () { doeShowCampaignModal(); },
  'doe.selectCampaign':        function (id) { doeSelectCampaign(id); },
  'doe.openExperimentRecords': function (campaignId, runId) { doeOpenExperimentRecords(campaignId, runId); },
  'doe.showFactorsModal':      function () { doeShowFactorsModal(); },
  'doe.completeCampaign':      function () { doeCompleteCampaign(); },
  'doe.suggestNext':           function () { doeSuggestNext(); },
  'doe.reopenCampaign':        function () { doeReopenCampaign(); },
  'doe.showResultModal':       function (id) { doeShowResultModal(id); },
  'doe.showCancelRunModal':    function (id) { doeShowCancelRunModal(id); },
  'doe.createCampaign':        function () { doeCreateCampaign(); },
  'doe.saveFactors':           function () { doeSaveFactors(); },
  'doe.confirmSuggest':        function () { doeConfirmSuggest(); },
  'doe.recordResult':          function (runId) { doeRecordResult(runId); },
  'doe.cancelRun':             function (runId) { doeCancelRun(runId); },
});
