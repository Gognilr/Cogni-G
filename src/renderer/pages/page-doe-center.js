// ============================================================
// V5.0 V5-4 · DOE 实验设计工作台
// 依赖: app.js 全局工具（t / escapeHtml / icon / showToast / requestCapabilityToken）
// ============================================================

var _doeCampaignId = null;
var _doeCampaignsCache = [];
// O4：token 走 app.js 共享会话缓存（acquireCapabilityToken）；前端不再自算 TTL。

var DOE_STATUS_LABEL = { active: '进行中', completed: '已完成' };
var DOE_ACQ_LABEL = { auto: '自动', ei: '期望改进(EI)', explore: '探索优先' };
var DOE_RUN_STATUS_LABEL = { suggested: '待执行', done: '已回录', cancelled: '已取消' };
var _doeResultFields = [];
var _doeResultObjective = null;
var _doeExperimentDrawerHandle = null;
var _doeExperimentContext = null;
var _doeExperimentRecordId = null;

function _doeUnwrap(res) {
  // O4：写操作返回 token 失效 → 清该 op 缓存，下次操作重新验证
  if (res && typeof res === 'object' && (res.errorCode === 'CAPABILITY_REQUIRED' || res.errorCode === 'CAPABILITY_EXPIRED')) clearCapabilityTokenCache('doe.edit');
  if (res && typeof res === 'object' && 'ok' in res) return res.ok ? (res.data != null ? res.data : true) : null;
  return res;
}

// _doeErr/_doeNum/_doeParseJson/_doeJs → 已下沉为 gwApiErr/gwParseNum/gwParseJson/gwJsEsc（ui-components.js R2）
var _doeErr = gwApiErr;
var _doeNum = gwParseNum;
var _doeParseJson = gwParseJson;

function _doeFmt(v, digits) {
  var n = gwParseNum(v);
  if (n === null) return '-';
  return escapeHtml(n.toLocaleString(undefined, { maximumFractionDigits: digits == null ? 4 : digits }));
}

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
        (canManage ? '<button class="gw-btn primary" onclick="doeShowCampaignModal()">' + icon('plus', { size: 14 }) + ' ' + escapeHtml(t('新建')) + '</button>' : '') +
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
    return '<div onclick="doeSelectCampaign(' + c.id + ')" style="padding:12px 14px;border-bottom:1px solid var(--border);cursor:pointer;' + (active ? 'background:var(--surface-hover)' : '') + '">' +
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
      '<button class="gw-btn-outline" onclick="doeOpenExperimentRecords(' + detail.id + ',null)">' + icon('file-text', { size: 14 }) + ' ' + escapeHtml(t('实验记录')) + '</button>' +
      (canManage && detail.status === 'active' ? '<button class="gw-btn-outline" onclick="doeCompleteCampaign()">' + icon('check-circle', { size: 14 }) + ' ' + escapeHtml(t('完成战役')) + '</button>' +
        '<button class="gw-btn primary" onclick="doeSuggestNext()">' + icon('sparkles', { size: 14 }) + ' ' + escapeHtml(t('推荐下一轮')) + '</button>' : '') +
      (canManage && detail.status === 'completed' ? '<button class="gw-btn-outline" onclick="doeReopenCampaign()">' + icon('rotate-ccw', { size: 14 }) + ' ' + escapeHtml(t('重新打开')) + '</button>' : '') +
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
              '<button class="gw-btn-outline" onclick="doeShowResultModal(' + r.id + ')">' + icon('clipboard-check', { size: 14 }) + ' ' + escapeHtml(t('回录结果')) + '</button>' +
              (canManage ? '<button class="gw-btn-outline" onclick="doeShowCancelRunModal(' + r.id + ')">' + icon('x-circle', { size: 14 }) + ' ' + escapeHtml(t('取消该建议')) + '</button>' : '') +
            '</div>');
      resultText += '<div style="margin-top:6px"><button class="gw-btn-outline" style="padding:3px 8px;font-size:calc(11px * var(--font-scale))" onclick="doeOpenExperimentRecords(' + detail.id + ',' + r.id + ')">' + icon('file-text', { size: 12 }) + ' ' + escapeHtml(t('实验记录')) + '</button></div>';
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
    '<label>' + escapeHtml(t('备注')) + '<textarea id="doeNote" class="gw-input" style="width:100%;height:72px;margin-top:4px"></textarea></label>' +
    relayNote +
  '</div>';
  showModal(t('新建 DOE 战役'), html,
    '<button class="gw-btn-outline" onclick="closeModal()">' + escapeHtml(t('取消')) + '</button>' +
    '<button class="gw-btn primary"' + (noFields ? ' disabled' : '') + ' onclick="doeCreateCampaign()">' + escapeHtml(t('创建')) + '</button>');
}

async function doeCreateCampaign() {
  var objectiveEl = document.getElementById('doeObjective');
  if (!objectiveEl) { showToast(t('请先在工艺组态中心维护字段字典后再创建'), 'error'); return; }
  var token = await ensureDoeToken();
  if (!token) return;
  var p = {
    name: document.getElementById('doeName').value.trim(),
    process_code: document.getElementById('doeProcess').value.trim(),
    objective: objectiveEl.value.trim(),
    sense: document.getElementById('doeSense').value,
    note: document.getElementById('doeNote').value.trim()
  };
  var res = await window.api.doe.createCampaign(p, token);
  if (res && res.ok === false) return showToast(_doeErr(res, t('创建失败')), 'error');
  var data = _doeUnwrap(res);
  _doeCampaignId = data && data.id ? data.id : _doeCampaignId;
  closeModal();
  showToast(t('DOE 战役已创建'), 'success');
  renderDoeCenter();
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
    '<button class="gw-btn-outline" onclick="closeModal()">' + escapeHtml(t('取消')) + '</button>' +
    '<button class="gw-btn primary" onclick="doeConfirmSuggest()">' + escapeHtml(t('生成')) + '</button>');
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
    '<button class="gw-btn-outline" onclick="closeModal()">' + escapeHtml(t('取消')) + '</button>' +
    '<button class="gw-btn primary" ' + (canSave ? '' : 'disabled') + ' onclick="doeRecordResult(' + runId + ')">' + escapeHtml(t('保存')) + '</button>');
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
    '<button class="gw-btn-outline" onclick="closeModal()">' + escapeHtml(t('返回')) + '</button>' +
    '<button class="gw-btn danger" onclick="doeCancelRun(' + Number(runId) + ')">' + escapeHtml(t('确认取消')) + '</button>');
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

function _doeExperimentDetailBody(detail) {
  var editable = detail.status === 'draft' || detail.status === 'in_progress';
  var samples = detail.samples || [];
  var measurements = detail.measurements || [];
  var attachments = detail.attachments || [];
  var sampleRows = samples.length ? samples.map(function(sample) {
    return '<div class="gw-card" style="padding:8px"><b>' + _doeExperimentEsc(sample.sample_code) + '</b>' +
      '<div class="text-xs text-gray-500" style="margin-top:3px">' + _doeExperimentEsc([sample.sample_type, sample.batch_code, sample.storage_condition].filter(Boolean).join(' · ') || t('未补充样品属性')) + '</div></div>';
  }).join('') : '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('尚未记录样品')) + '</div>';
  var measurementRows = measurements.length ? measurements.map(function(measurement) {
    var label = window.gwFieldLabel ? window.gwFieldLabel(measurement.field_code) : measurement.field_code;
    var value = measurement.value_number != null ? _doeFmt(measurement.value_number, 6) : _doeExperimentEsc(measurement.value_text || '—');
    var trace = [measurement.method_code, measurement.method_version, measurement.instrument_code, measurement.reagent_lot].filter(Boolean).join(' · ');
    return '<div class="gw-card" style="padding:8px"><div style="display:flex;gap:8px"><b style="flex:1">' + _doeExperimentEsc(label) + '</b><span class="mono-num">' + value + (measurement.unit ? ' ' + _doeExperimentEsc(measurement.unit) : '') + '</span></div>' +
      '<div class="text-xs text-gray-500" style="margin-top:3px">' + _doeExperimentEsc(trace || t('未补充方法/仪器信息')) + '</div></div>';
  }).join('') : '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('开始实验后可新增结构化测量记录')) + '</div>';
  var attachmentRows = attachments.length ? attachments.map(function(attachment) {
    return '<div class="gw-card" style="padding:8px"><b>' + _doeExperimentEsc(attachment.file_name) + '</b><div class="text-xs text-gray-500" style="margin-top:3px">' + _doeExperimentEsc(attachment.attachment_type || t('实验附件')) + '</div></div>';
  }).join('') : '<div class="text-xs text-gray-500">' + _doeExperimentEsc(t('尚未关联附件')) + '</div>';
  var addForms = editable ?
    '<details class="gw-card" style="padding:10px"><summary style="cursor:pointer;font-weight:700">' + _doeExperimentEsc(t('新增样品')) + '</summary><div style="display:grid;gap:8px;margin-top:10px">' +
      '<input id="doeExpSampleCode" class="gw-input" placeholder="' + _doeExperimentEsc(t('样品编码')) + '"><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input id="doeExpSampleBatch" class="gw-input" placeholder="' + _doeExperimentEsc(t('批次号（可选）')) + '"><input id="doeExpSampleType" class="gw-input" placeholder="' + _doeExperimentEsc(t('样品类型（可选）')) + '"></div><input id="doeExpSampleStorage" class="gw-input" placeholder="' + _doeExperimentEsc(t('存储条件（可选）')) + '"><button type="button" class="gw-btn-outline" data-exp-action="add-sample">' + _doeExperimentEsc(t('保存样品')) + '</button></div></details>' +
    '<details class="gw-card" style="padding:10px"><summary style="cursor:pointer;font-weight:700">' + _doeExperimentEsc(t('新增测量（含方法与仪器）')) + '</summary><div style="display:grid;gap:8px;margin-top:10px">' +
      '<select id="doeExpMeasurementSample" class="gw-select">' + _doeExperimentSampleOptions(samples) + '</select><input id="doeExpFieldCode" class="gw-input" placeholder="' + _doeExperimentEsc(t('已登记的测量指标编码')) + '"><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input id="doeExpValue" class="gw-input mono-num" type="number" step="any" placeholder="' + _doeExperimentEsc(t('数值测量值')) + '"><input id="doeExpUnit" class="gw-input" placeholder="' + _doeExperimentEsc(t('单位（可选）')) + '"></div><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input id="doeExpMethodCode" class="gw-input" placeholder="' + _doeExperimentEsc(t('方法编号（可选）')) + '"><input id="doeExpMethodVersion" class="gw-input" placeholder="' + _doeExperimentEsc(t('方法版本（可选）')) + '"></div><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><input id="doeExpInstrument" class="gw-input" placeholder="' + _doeExperimentEsc(t('仪器编号（可选）')) + '"><input id="doeExpReagentLot" class="gw-input" placeholder="' + _doeExperimentEsc(t('试剂批号（可选）')) + '"></div><button type="button" class="gw-btn-outline" data-exp-action="add-measurement">' + _doeExperimentEsc(t('保存测量')) + '</button></div></details>' +
    '<details class="gw-card" style="padding:10px"><summary style="cursor:pointer;font-weight:700">' + _doeExperimentEsc(t('关联附件')) + '</summary><div style="display:grid;gap:8px;margin-top:10px">' +
      '<select id="doeExpAttachmentSample" class="gw-select">' + _doeExperimentSampleOptions(samples) + '</select><input id="doeExpAttachmentPath" class="gw-input" placeholder="' + _doeExperimentEsc(t('受控本地文件路径')) + '"><input id="doeExpAttachmentType" class="gw-input" placeholder="' + _doeExperimentEsc(t('附件类型（例如：原始谱图）')) + '"><div class="text-xs text-gray-500">' + _doeExperimentEsc(t('文件写入时会由系统校验路径、大小与 SHA-256，不需要手工录入校验值。')) + '</div><button type="button" class="gw-btn-outline" data-exp-action="add-attachment">' + _doeExperimentEsc(t('保存附件关联')) + '</button></div></details>' : '';
  return '<div style="display:grid;gap:12px"><div class="gw-card" style="padding:10px;border-left:3px solid var(--accent)"><div style="display:flex;gap:8px"><b style="flex:1">' + _doeExperimentEsc(detail.title) + '</b><span class="gw-tag">' + _doeExperimentEsc(_doeExperimentStatusLabel(detail.status)) + '</span></div><div class="text-xs text-gray-500" style="margin-top:5px">' + _doeExperimentEsc(_doeExperimentStatusTip(detail.status)) + '</div></div>' +
    '<section><div style="font-weight:700;margin-bottom:6px">' + _doeExperimentEsc(t('样品与批次')) + '</div><div style="display:grid;gap:6px">' + sampleRows + '</div></section>' +
    '<section><div style="font-weight:700;margin-bottom:6px">' + _doeExperimentEsc(t('测量、方法与仪器')) + '</div><div style="display:grid;gap:6px">' + measurementRows + '</div></section>' +
    '<section><div style="font-weight:700;margin-bottom:6px">' + _doeExperimentEsc(t('附件与原始记录')) + '</div><div style="display:grid;gap:6px">' + attachmentRows + '</div></section>' + addForms + '</div>';
}

async function doeOpenExperimentDetail(experimentId) {
  var detail;
  try { detail = _doeExperimentUnwrap(await window.api.experiment.get(parseInt(String(experimentId), 10))); }
  catch (e) { showToast(t('读取实验详情失败：') + (e.message || ''), 'error'); return; }
  if (!detail) { showToast(t('实验记录不存在或无访问权限'), 'error'); return; }
  _doeExperimentRecordId = Number(detail.id);
  _doeExperimentOpenDrawer({
    title: t('实验记录详情'),
    subtitle: _doeExperimentStatusTip(detail.status),
    body: _doeExperimentDetailBody(detail),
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
  if (action === 'start-experiment' || action === 'complete-experiment' || action === 'void-experiment') {
    var status = action === 'start-experiment' ? 'in_progress' : action === 'complete-experiment' ? 'completed' : 'void';
    var note = status === 'void' ? window.prompt(t('请填写作废原因')) : '';
    if (status === 'void' && !note) return;
    var transitionToken = await ensureDoeExperimentToken(); if (!transitionToken) return;
    try { _doeExperimentUnwrap(await window.api.experiment.transition(experimentId, status, note, transitionToken)); showToast(t('实验状态已更新'), 'success'); doeOpenExperimentDetail(experimentId); }
    catch (e) { showToast(t('更新实验状态失败：') + (e.message || ''), 'error'); }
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
