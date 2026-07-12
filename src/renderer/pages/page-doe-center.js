// ============================================================
// V5.0 V5-4 · DOE 实验设计工作台
// 依赖: app.js 全局工具（t / escapeHtml / icon / showToast / requestCapabilityToken）
// ============================================================

var _doeCampaignId = null;
var _doeCampaignsCache = [];
// O4：token 走 app.js 共享会话缓存（acquireCapabilityToken）；前端不再自算 TTL。

var DOE_STATUS_LABEL = { active: '进行中', completed: '已完成' };
var DOE_ACQ_LABEL = { auto: '自动', ei: '期望改进(EI)', explore: '探索优先' };
var _doeResultFields = [];
var _doeResultObjective = null;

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
        : '<button class="gw-btn-outline" onclick="doeShowResultModal(' + r.id + ')">' + icon('clipboard-check', { size: 14 }) + ' ' + escapeHtml(t('回录结果')) + '</button>';
      return '<tr>' +
        '<td class="mono-num">#' + escapeHtml(String(r.id)) + '</td>' +
        '<td>' + (pointRows || '-') + '</td>' +
        '<td class="mono-num">' + _doeFmt(s.score, 6) + '</td>' +
        '<td class="mono-num">' + _doeFmt(s.predicted_value, 4) + '</td>' +
        '<td>' + escapeHtml(DOE_ACQ_LABEL[r.acquisition] ? t(DOE_ACQ_LABEL[r.acquisition]) : (r.acquisition || '-')) + (s.fallback_reason ? '<div class="text-xs text-gray-500" style="margin-top:4px">' + escapeHtml(s.fallback_reason) + '</div>' : '') + '</td>' +
        '<td>' + resultText + '</td>' +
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
