/* ── 全局状态 ─────────────────────────────────────────────────────────────── */
var currentPayload    = null;  // 当前加载的 CDP payload
var currentResult     = null;  // 单模型结果（向后兼容）
var currentMultiResults = [];  // 多模型结果列表 [{ok,label,result,rawResponse}, ...]
var rawResponseText   = '';    // 原始模型响应（单模型用）
var previewVisible    = false; // 数据预览是否展开
var configuredModels  = [];    // 已配置的模型列表
var modelReadState = 'loading';
var gatewayBusy = false;
var auditRequest = 0;

/* ── 工具：escapeHtml ─────────────────────────────────────────────────────── */
function escapeHtml(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function userText(s) { return '<span data-gw-user>' + escapeHtml(s) + '</span>'; }

function setWorkflow(step) {
  var order = ['load','review','result'];
  document.querySelectorAll('.gw-workflow [data-stage]').forEach(function(item) {
    var active = item.dataset.stage === step;
    if (active) item.setAttribute('aria-current','step'); else item.removeAttribute('aria-current');
    item.dataset.complete = String(order.indexOf(item.dataset.stage) < order.indexOf(step));
  });
}
function setFileState(text,tone,feedback) {
  var badge = document.getElementById('gwFileState');
  badge.textContent=text; badge.dataset.tone=tone || '';
  var note=document.getElementById('gwFileFeedback');
  note.hidden=!feedback; note.textContent=feedback || '';
}
function syncGatewayActions() {
  var count=document.querySelectorAll('.model-check:checked').length;
  var badge=document.getElementById('modelSelectionCount');
  badge.textContent=count ? '已选 ' + count + ' 个模型' : '未选择模型';
  document.getElementById('btnSend').disabled=gatewayBusy || !count || !currentPayload || modelReadState!=='ready';
  var reselect=document.querySelector('[data-action="reset-file"]');
  if (reselect) reselect.disabled=gatewayBusy;
  document.querySelectorAll('.model-check').forEach(function(el){el.disabled=gatewayBusy;});
}

/* ── Tab 切换 ─────────────────────────────────────────────────────────────── */
function switchTab(tab) {
  var titles={send:'发送分析',config:'模型配置',prompt:'提示词说明',audit:'出网台账'};
  if (!Object.hasOwn(titles,tab)) return;
  document.querySelectorAll('.gw-tab').forEach(function(btn) {
    var active=btn.dataset.tab===tab;
    btn.classList.toggle('active',active);btn.setAttribute('aria-selected',String(active));btn.tabIndex=active?0:-1;
  });
  document.querySelectorAll('.gw-tab-content').forEach(function(panel) {
    var active=panel.id==='tab-'+tab; panel.classList.toggle('active',active);panel.hidden=!active;
  });
  document.getElementById('gwPageTitle').textContent=titles[tab];
  if (tab==='audit') refreshAudit();
}

/* ── 文件加载 ─────────────────────────────────────────────────────────────── */
window.loadCdpFile = async function() {
  var button=document.getElementById('dropZone');
  if(gatewayBusy || button.disabled) return;
  button.disabled=true;
  setFileState('选择文件中…','busy');
  try {
    var res=await window.api.cdp.openFile();
    if (!res || !res.ok) {
      if (res && res.canceled) { setFileState('待选择'); return; }
      throw new Error(res && res.error || '加载失败');
    }
    setFileState('正在核验…','busy');
    var loaded=await window.api.cdp.loadSelectedFile(res.token);
    if(!loaded || !loaded.ok) throw new Error(loaded && loaded.error || '解析失败');
    applyLoadedPayload(res.fileName,loaded.payload);
    document.getElementById('btnTogglePreview').focus();
  } catch(e) { setFileState('未能加载','error',e && e.message || '加载失败'); }
  finally {button.disabled=false;}
};

window.handleDrop = async function(event) {
  event.preventDefault();
  document.getElementById('dropZone').classList.remove('drag-over');
  showToast('为保护本地文件边界，请点击此处通过系统文件选择器加载 .cdp 文件', 'warning');
};

function applyLoadedPayload(filePath, payload) {
  currentPayload = payload;
  currentResult  = null;
  rawResponseText = '';
  currentMultiResults = [];

  var fileName = filePath ? filePath.replace(/\\/g, '/').split('/').pop() : '未知文件';
  var task = payload.task || {};

  var dropZone = document.getElementById('dropZone');
  dropZone.style.display = 'none';

  var fileInfo = document.getElementById('fileInfo');
  fileInfo.style.display='block';
  fileInfo.innerHTML='<div class="gw-file-info"><div class="gw-file-info-main">' +
    '<div class="gw-file-info-name">' + userText(fileName) + '</div>' +
    '<div class="gw-file-info-meta">任务：' + userText(task.task_name || task.task_code || '—') + ' · 类型：' + userText(task.task_type || '—') + '</div></div>' +
    '<button type="button" class="gw-file-info-reselect" data-action="reset-file">重新选择</button></div>';
  setFileState('完整性核验通过','ok');
  setWorkflow('review');
  document.getElementById('cardSend').style.display = '';
  renderModelCheckList();
  document.getElementById('cardResult').style.display = 'none';
  document.getElementById('dataPreview').style.display = 'none';
  previewVisible = false;
  var previewBtn = document.getElementById('btnTogglePreview');
  if (previewBtn) { previewBtn.textContent='展开脱敏数据预览'; previewBtn.setAttribute('aria-expanded','false'); }

  showToast('文件加载成功', 'success');
}

window.resetFile = function() {
  if(gatewayBusy) return;
  currentPayload = null; currentResult = null; currentMultiResults=[]; rawResponseText='';
  var drop=document.getElementById('dropZone');
  drop.style.display='';
  var fileInfoEl=document.getElementById('fileInfo');
  fileInfoEl.style.display='none'; fileInfoEl.textContent='';
  document.getElementById('cardSend').style.display='none';
  document.getElementById('cardResult').style.display='none';
  document.getElementById('sendStatus').textContent='';
  document.getElementById('multiProgressList').style.display='none';
  setFileState('待选择'); setWorkflow('load'); syncGatewayActions();
  if (!document.getElementById('tab-send').hidden) drop.focus();
};

/* ── 模型选择列表（步骤二）────────────────────────────────────────────────── */
function renderModelCheckList() {
  var list=document.getElementById('modelCheckList'), hint=document.getElementById('noModelHint');
  if (modelReadState!=='ready' || !configuredModels.length) {
    list.textContent=''; hint.style.display='';
    if (modelReadState==='loading') hint.textContent='正在读取模型配置…';
    else if (modelReadState==='error') hint.innerHTML='无法读取模型配置，不能发送。 <button class="gw-btn gw-btn-outline gw-btn-sm" type="button" data-action="retry-models">重试</button>';
    else hint.innerHTML='还没有可用模型。 <button class="gw-btn gw-btn-outline gw-btn-sm" type="button" data-action="switch-tab" data-tab="config">前往模型配置</button>';
  } else {
    hint.style.display='none';
    list.innerHTML=configuredModels.map(function(m,i){
      return '<label class="gw-choice"><input type="checkbox" class="model-check" data-idx="' + i + '" checked>' +
        '<span><strong>' + userText(m.label||m.model) + '</strong><small>' + userText(m.model) + ' · 无输出超时 ' + escapeHtml(m.timeout||120) + ' 秒</small></span></label>';
    }).join('');
  }
  syncGatewayActions();
}

/* ── 数据预览 ─────────────────────────────────────────────────────────────── */
window.togglePreview = function() {
  if (!currentPayload) return;
  previewVisible = !previewVisible;
  var btn = document.getElementById('btnTogglePreview');
  var box = document.getElementById('dataPreview');
  if (btn) btn.setAttribute('aria-expanded',String(previewVisible));
  if (previewVisible) {
    if (btn) btn.textContent = '收起脱敏数据预览';
    box.style.display = '';
    box.innerHTML = buildPreviewHtml(currentPayload);
  } else {
    if (btn) btn.textContent = '展开脱敏数据预览';
    box.style.display = 'none';
  }
};

function buildPreviewHtml(payload) {
  var messages = payload.request && payload.request.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return '<div class="gw-empty">暂无可预览的数据</div>';
  }
  var labels = { system: '系统消息', user: '用户消息', assistant: '助手消息', tool: '工具消息', developer: '开发者消息' };
  return messages.map(function(message) {
    if (!message || typeof message.content !== 'string') return '';
    return '<section class="gw-preview-section"><div class="gw-preview-section-title">' +
      escapeHtml(labels[message.role] || String(message.role || '')) +
      '</div><pre class="gw-preview-message">' + userText(message.content) + '</pre></section>';
  }).join('');
}
/* ── 模型计时器管理 ───────────────────────────────────────────────────────── */
var modelTimers = {};

function startModelTimers(models) {
  modelTimers = {};
  models.forEach(function(m, i) {
    var startTime = Date.now();
    var timerEl   = document.getElementById('mp-timer-' + i);
    var statusEl  = document.getElementById('mp-status-' + i);
    if (statusEl) { statusEl.className = 'gw-model-progress-status running'; statusEl.textContent = '处理中'; }
    var interval = setInterval(function() {
      var elapsed = (Date.now() - startTime) / 1000;
      if (timerEl) timerEl.textContent = elapsed.toFixed(1) + ' s';
    }, 1000);
    modelTimers[i] = { interval: interval, startTime: startTime };
  });
}

function stopModelTimer(idx, success, error) {
  var t = modelTimers[idx];
  if (!t) return;
  clearInterval(t.interval);
  var elapsed  = (Date.now() - t.startTime) / 1000;
  var timerEl  = document.getElementById('mp-timer-' + idx);
  var barEl    = document.getElementById('mp-bar-'   + idx);
  var statusEl = document.getElementById('mp-status-' + idx);
  if (timerEl)  timerEl.textContent = elapsed.toFixed(1) + ' s';
  if (barEl)    barEl.className = 'gw-model-progress-bar-fill ' + (success ? 'done' : 'error');
  if (statusEl) {
    statusEl.className = 'gw-model-progress-status ' + (success ? 'ready' : 'error');
    statusEl.textContent = success ? '调用完成' : '调用失败';
    if (error) statusEl.title=error;
  }
  delete modelTimers[idx];
}

function stopAllModelTimers() {
  Object.keys(modelTimers).forEach(function(idx) { clearInterval(modelTimers[idx].interval); });
  modelTimers = {};
}

/* ── 发送分析（支持多模型并行）─────────────────────────────────────────────── */
async function confirmGatewayOutbound(payload, models) {
  var preview=await window.api.gateway.prepare(payload,models);
  if (!preview || !preview.ok || !Array.isArray(preview.requests) || preview.requests.length===0) {
    throw new Error(preview && preview.error || '无法生成出境内容预览');
  }
  var expires=Date.parse(preview.expiresAt);
  if (!Number.isFinite(expires) || expires<=Date.now()) throw new Error('出境预览已超时，请重试');
  return new Promise(function(resolve) {
    var focusOrigin=document.activeElement, dialog=document.createElement('dialog'), pending=true;
    dialog.className='gw-modal'; dialog.id='gwOutboundDialog'; dialog.setAttribute('aria-labelledby','gwOutboundTitle');
    dialog.innerHTML='<header class="gw-modal-header"><h2 id="gwOutboundTitle">确认完整出境内容</h2></header>' +
      '<div class="gw-modal-body"><p>核对每项的外发目标、模型、请求体及 SHA-256。只有确认后才发送。</p>' +
      '<p class="gw-section-desc">确认有效期至：<time data-gw-user>' + escapeHtml(preview.expiresAt) + '</time></p></div>' +
      '<footer class="gw-modal-actions"><button type="button" class="gw-btn gw-btn-outline" data-action="cancel-outbound">取消发送</button>' +
      '<button type="button" class="gw-btn gw-btn-primary" data-action="confirm-outbound">确认并发送</button></footer>';
    var body=dialog.querySelector('.gw-modal-body');
    preview.requests.forEach(function(request) {
      var details=document.createElement('details');
      details.className='gw-request-details';
      details.innerHTML='<summary>'+userText(request.label)+' · '+userText(request.model)+'</summary><p>外发目标：' +
        userText(request.target)+'</p><p>SHA-256: <code>'+escapeHtml(request.bodySha256)+'</code></p>';
      var pre=document.createElement('pre'); pre.setAttribute('data-gw-user',''); pre.textContent=request.body;
      details.appendChild(pre);body.appendChild(details);
    });
    function finish(approval) {
      if(!pending) return; pending=false; clearTimeout(expiry); dialog.close(); dialog.remove();
      if(focusOrigin && focusOrigin.isConnected) focusOrigin.focus();
      resolve(approval);
    }
    var cancel=dialog.querySelector('[data-action="cancel-outbound"]'), confirm=dialog.querySelector('[data-action="confirm-outbound"]');
    confirm.addEventListener('click',function(){
      if (Date.now()>=expires) { finish(null); showToast('出境预览已超时，请重试','warning'); return; }
      finish({token:preview.token,hashes:preview.requests.map(function(request){return request.bodySha256;})});
    });
    cancel.addEventListener('click',function(){finish(null);});
    dialog.addEventListener('cancel',function(event){event.preventDefault();finish(null);});
    var expiry=setTimeout(function(){finish(null);showToast('出境预览已超时，请重试','warning');},expires-Date.now());
    document.body.appendChild(dialog);dialog.showModal();cancel.focus();
  });
}

window.sendAnalysis = async function() {
  if (gatewayBusy || modelReadState!=='ready') return;
  if (!currentPayload) { showToast('请先加载 .cdp 文件', 'error'); return; }

  // 收集勾选的模型
  var checked = Array.from(document.querySelectorAll('.model-check:checked'));
  if (!checked.length) {
    showToast('请至少勾选一个模型', 'error'); return;
  }
  var selectedModels = checked.map(function(el) {
    return configuredModels[parseInt(el.dataset.idx)];
  }).filter(Boolean);
  var payloadForSend = JSON.parse(JSON.stringify(currentPayload));
  selectedModels = JSON.parse(JSON.stringify(selectedModels));
  var approval;
  var confirmButton=document.getElementById('btnSend');
  if (confirmButton.disabled) return;
  gatewayBusy=true;syncGatewayActions();
  var notice=document.getElementById('sendStatus');
  notice.textContent='正在准备完整出境预览…';
  try { approval=await confirmGatewayOutbound(payloadForSend,selectedModels); }
  catch(error) { showToast(error.message,'error'); }
  if (!approval) {
    gatewayBusy=false; syncGatewayActions(); notice.textContent='本次未发送';
    if (!document.getElementById('tab-send').hidden) confirmButton.focus();
    return;
  }
  currentMultiResults=[];currentResult=null;rawResponseText='';
  document.getElementById('cardResult').style.display='none';
  setWorkflow('review');

  var btnSend  = document.getElementById('btnSend');
  var btnAbort = document.getElementById('btnAbort');
  var statusEl = document.getElementById('sendStatus');
  var progressBar  = document.getElementById('progressBar');
  var progressFill = document.getElementById('progressFill');
  var multiList    = document.getElementById('multiProgressList');

  btnSend.disabled = true;
  btnAbort.style.display = '';
  progressBar.style.display = '';
  progressFill.className = 'gw-progress-fill indeterminate';
  statusEl.textContent = '正在并行调用 ' + selectedModels.length + ' 个模型...';

  // 每个目标单独展示处理状态及耗时。
  if (multiList) {
    multiList.style.display = 'flex';
    multiList.innerHTML = selectedModels.map(function(m, i) {
      return '<div id="mp-row-' + i + '" class="gw-model-progress-row">' +
        '<span class="gw-model-progress-label">' + userText(m.label || m.model) + '</span>' +
        '<div class="gw-model-progress-bar-track">' +
          '<div class="gw-model-progress-bar-fill running" id="mp-bar-' + i + '"></div>' +
        '</div>' +
        '<span class="gw-model-progress-timer" id="mp-timer-' + i + '">0.0 s</span>' +
        '<span class="gw-model-progress-status waiting" id="mp-status-' + i + '">等待</span>' +
      '</div>';
    }).join('');
    startModelTimers(selectedModels);
  }

  // 注册进度回调
  window.api.gateway.onProgress(function(msg) {
    if(typeof msg!=='string') return;
    statusEl.innerHTML=messageHtml(msg,selectedModels.map(function(m){return m.label||m.model;}));
    // 按模型标签定位对应进度行，更新状态标签为 PROC
    selectedModels.forEach(function(m, i) {
      var label = m.label || m.model;
      if (msg.indexOf('[' + label + ']') !== -1) {
        var sEl = document.getElementById('mp-status-' + i);
        if (sEl && sEl.textContent === '等待') {
          sEl.className = 'gw-model-progress-status running';
          sEl.textContent = '处理中';
        }
      }
    });
  });

  // 提示词不再由网关传：它已经在包的 request.messages 里，由主程序生成。
  try {
    var res = await window.api.gateway.sendMulti(payloadForSend, selectedModels, approval);
    if (!res.ok) throw new Error(res.error || '发送被拒绝');
    window.api.gateway.offProgress();

    currentMultiResults = Array.isArray(res.results) ? res.results : [];
    progressFill.className = 'gw-progress-fill';
    progressFill.style.width = '100%';

    // 停止所有计时器，更新各模型最终状态
    currentMultiResults.forEach(function(r, i) {
      stopModelTimer(i, r.ok, r.error);
    });
    stopAllModelTimers();
    setWorkflow('result');
    renderMultiResult(currentMultiResults);

    var succeeded = currentMultiResults.filter(function(r) { return r.ok; });
    if (!succeeded.length) {
      // 显示第一个失败的具体原因
      var firstErr = (currentMultiResults[0] || {}).error || '未知错误';
      showToast('全部模型调用失败：' + firstErr.slice(0, 80), 'error');
      statusEl.textContent = '调用失败';
    } else {
      statusEl.textContent = '完成 ' + succeeded.length + '/' + selectedModels.length;
      // 单模型兼容：currentResult 取第一个成功结果
      currentResult = succeeded[0].result;
      rawResponseText = succeeded[0].rawResponse || '';
      showToast(
        '分析完成：' + succeeded.length + ' 个模型成功' +
        (res.failCount ? '，' + res.failCount + ' 个失败' : ''),
        succeeded.length === selectedModels.length ? 'success' : 'warning'
      );
    }
  } catch (e) {
    window.api.gateway.offProgress();
    showToast('调用异常：' + e.message, 'error');
    statusEl.textContent = '调用异常';
    Object.keys(modelTimers).forEach(function(idx){stopModelTimer(parseInt(idx,10),false,e.message);});
  } finally {
    gatewayBusy=false; syncGatewayActions();
    btnAbort.style.display='none'; btnAbort.disabled=false;
    stopAllModelTimers();
    progressBar.style.display='none'; progressFill.style.width='0%';
  }
};

window.abortSend = async function() {
  var btn=document.getElementById('btnAbort'); if(!gatewayBusy || btn.disabled) return;
  btn.disabled=true;
  try {
    var result=await window.api.gateway.abort();
    if (result && result.ok===false) throw new Error(result.error||'未能中止请求');
    document.getElementById('sendStatus').textContent='已请求中止，等待调用结束';
  } catch(e) {showToast(e.message||'未能中止请求','error');btn.disabled=false;}
};

/* ── 结果渲染 ─────────────────────────────────────────────────────────────── */
var typeNames = {
  parameter_adjustment: '参数调整',
  raw_material_change: '原料变更',
  process_flow: '流程优化',
  quality_control: '质量控制',
};
var dirMap   = { increase: '↑ 增大', decrease: '↓ 减小', maintain: '→ 保持', replace: '⇄ 替换' };
var confCls  = { high: 'gw-badge-high', medium: 'gw-badge-medium', low: 'gw-badge-low' };
var confText = { high: '高置信', medium: '中置信', low: '低置信' };

function buildRecCardsHtml(recs) {
  if (!recs || !recs.length) return '<div class="gw-empty">条数以主程序导入为准</div>';
  var html = '<div class="gw-rec-list">';
  recs.forEach(function(r) {
    var p = Math.min(Math.max(parseInt(r.priority_level) || 3, 1), 5);
    var rangeText = '';
    if (r.suggested_range_min != null || r.suggested_range_max != null) {
      var min = r.suggested_range_min != null ? r.suggested_range_min : '—';
      var max = r.suggested_range_max != null ? r.suggested_range_max : '—';
      var unit = r.unit ? ' ' + escapeHtml(r.unit) : '';
      rangeText = '<div class="gw-rec-range">建议范围：<strong>' + escapeHtml(String(min)) + ' ~ ' + escapeHtml(String(max)) + unit + '</strong></div>';
    }
    html +=
      '<div class="gw-rec-card priority-' + p + '">' +
        '<div class="gw-rec-header">' +
          '<div class="gw-rec-header-left">' +
            '<div class="gw-rec-target">P' + p + '　' + (r.action_target_name ? userText(r.action_target_name) : '未指定对象') + '</div>' +
            '<div class="gw-rec-goal">' + userText(r.goal_text || '') + '</div>' +
          '</div>' +
          '<div class="gw-rec-badges">' +
            '<span class="gw-badge gw-badge-type">' + escapeHtml(typeNames[r.recommendation_type] || r.recommendation_type || '') + '</span>' +
            (r.action_direction ? '<span class="gw-badge gw-badge-dir">' + escapeHtml(dirMap[r.action_direction] || r.action_direction) + '</span>' : '') +
            '<span class="gw-badge ' + (confCls[r.confidence_level] || 'gw-badge-low') + '">' + escapeHtml(confText[r.confidence_level] || r.confidence_level || '') + '</span>' +
          '</div>' +
        '</div>' +
        rangeText +
        (r.reasoning ? '<div class="gw-rec-reasoning">' + userText(r.reasoning) + '</div>' : '') +
      '</div>';
  });
  return html + '</div>';
}

// 多模型结果渲染：按模型分组展示 + 控制导出按钮
function gatewayResultPreview(result) {
  var raw = result && result.raw_completion || '';
  var recs = result && result.recommendations;
  if (!Array.isArray(recs)) {
    try {
      var text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      var parsed = JSON.parse(text);
      recs = parsed.recommendations;
    } catch (e) { recs = null; }
  }
  return { parsed: Array.isArray(recs), chars: raw.length, recs: Array.isArray(recs) ? recs.map(function(r) {
    var five = r.suggestion_five_part || {};
    return Object.assign({}, r, five.action || {}, five.magnitude || {}, {
      goal_text: (five.goal || {}).goal_text || r.goal_text,
      reasoning: (five.evidence || {}).model_reasoning_summary || r.reasoning
    });
  }) : [] };
}

function renderMultiResult(results) {
  var cardResult = document.getElementById('cardResult');
  cardResult.style.display = '';
  var succeeded = results.filter(function(r) { return r.ok; });
  var failed    = results.filter(function(r) { return !r.ok; });

  // 统计栏
  var totalRecs = 0;
  var allParsed = true;
  succeeded.forEach(function(r) { var preview = gatewayResultPreview(r.result); totalRecs += preview.recs.length; if (!preview.parsed) allParsed = false; });
  var statHtml =
    '<div class="gw-result-stat"><div class="gw-result-stat-num">' + succeeded.length + '</div><div class="gw-result-stat-label">成功模型</div></div>' +
    '<div class="gw-result-stat"><div class="gw-result-stat-num">' + (allParsed ? totalRecs : '—') + '</div><div class="gw-result-stat-label">总建议数（展示用）</div></div>' +
    (failed.length ? '<div class="gw-result-stat" style="color:var(--gw-danger)"><div class="gw-result-stat-num">' + failed.length + '</div><div class="gw-result-stat-label">失败模型</div></div>' : '');
  document.getElementById('resultSummary').innerHTML = statHtml;

  // 按模型分块
  var html = '';
  results.forEach(function(r) {
    var preview = gatewayResultPreview(r.result);
    html += '<section class="gw-result-model"><h3 class="gw-result-model-heading">' + userText(r.label) +
      '<span class="gw-pill" data-tone="' + (r.ok?'ok':'error') + '">' + (r.ok?'调用完成':'调用失败') + '</span></h3>' +
      (r.ok ? '<p class="gw-section-desc">' +
        (preview.parsed ? preview.recs.length + ' 条建议' : '已收到回答（' + preview.chars + ' 字），条数以主程序导入为准') +
        '</p>' + buildRecCardsHtml(preview.recs)
        : '<p class="gw-notice gw-notice-danger">' + userText(r.error||'调用失败') + '</p>') + '</section>';
  });
  document.getElementById('resultList').innerHTML = html;

  // 控制导出按钮显示
  var btnSingle = document.getElementById('btnExportSingle');
  var btnMulti  = document.getElementById('btnExportMulti');
  var btnRaw    = document.getElementById('btnRawResp');
  if (btnSingle) btnSingle.style.display = succeeded.length === 1 ? '' : 'none';
  if (btnMulti)  btnMulti.style.display  = succeeded.length > 1  ? '' : (succeeded.length === 1 ? 'none' : 'none');
  // 单个也可批量导出
  if (btnMulti  && succeeded.length >= 1) btnMulti.style.display = '';
  if (btnSingle && succeeded.length === 1) btnSingle.style.display = '';
  if (btnRaw)    btnRaw.style.display    = succeeded.length === 1 ? '' : 'none';

  if (!document.getElementById('tab-send').hidden) cardResult.scrollIntoView({ block:'start' });
}

/* ── 导出结果 ─────────────────────────────────────────────────────────────── */
// 单个文件导出（只有一个成功模型时使用）
window.exportResult = async function() {
  if (!currentResult) { showToast('暂无可导出的结果', 'error'); return; }
  var res = await window.api.cdp.exportResult(currentResult);
  if (res.ok) {
    showToast('已导出至：' + res.filePath, 'success');
    setTimeout(function() { rawResponseText = ''; resetFile(); }, 1500);
  } else if (!res.canceled) {
    showToast('导出失败：' + (res.error || '未知错误'), 'error');
  }
};

// 批量导出：每个成功模型一个 CDPR 文件，选择目录后全部写入
window.exportMultiResults = async function() {
  var succeeded = currentMultiResults.filter(function(r) { return r.ok; });
  if (!succeeded.length) { showToast('没有可导出的成功结果', 'error'); return; }
  var toExport = succeeded.map(function(r) { return { modelId: r.modelId, result: r.result }; });
  var res = await window.api.cdp.exportMultiResults(toExport);
  if (res.ok) {
    showToast('已导出 ' + res.files.length + ' 个文件至：' + res.dir, 'success');
    setTimeout(function() { rawResponseText = ''; currentMultiResults = []; resetFile(); }, 2000);
  } else if (!res.canceled) {
    showToast('导出失败：' + (res.error || '未知错误'), 'error');
  }
};

/* ── 原始响应弹窗 ─────────────────────────────────────────────────────────── */
window.showRawResponse = function() {
  document.getElementById('rawContent').textContent = rawResponseText || '（暂无原始响应）';
  document.getElementById('rawModal').showModal();
};

window.closeRaw = function() {
  var modal=document.getElementById('rawModal'); if(modal.open) modal.close();
};

/* ── 模型配置 Tab ─────────────────────────────────────────────────────────── */

// 字母辨识码不冒充官网 Logo，不接入远程图片。
var VENDOR_MONOGRAMS={deepseek:'DS',openai:'OA',qwen:'QW',zhipu:'GL',moonshot:'MS',custom:'+'};
function getVendorMonogram(m) {
  var url=(m.baseUrl||'').toLowerCase();
  if (url.includes('deepseek')) return 'DS';
  if (url.includes('openai')) return 'OA';
  if (url.includes('dashscope')||url.includes('aliyun')) return 'QW';
  if (url.includes('bigmodel')||url.includes('zhipu')) return 'GL';
  if (url.includes('moonshot')) return 'MS';
  return 'API';
}
async function renderPresetGrid() {
  var grid=document.getElementById('presetGrid'), select=document.getElementById('cfgPreset');
  grid.textContent='正在读取供应商预设…';
  grid.setAttribute('aria-busy','true');
  try {
    var presets=await window.api.config.listPresets();
    if (!Array.isArray(presets)) throw new Error('无法读取供应商预设');
    grid.innerHTML=presets.length ? presets.map(function(p) {
      return '<button type="button" class="gw-preset-card" data-action="preset-click" data-preset-id="' + escapeHtml(p.id) + '">' +
        '<span class="gw-preset-card-icon" aria-hidden="true">' + (VENDOR_MONOGRAMS[p.id]||'API') + '</span>' +
        '<span class="gw-preset-card-name">' + escapeHtml(p.name) + '</span>' +
        '<small class="gw-preset-card-model">' + (p.defaultModel ? userText(p.defaultModel) : '自定义配置') + '</small></button>';
    }).join('') : '<p class="gw-empty-hint">没有供应商预设，可手动配置。</p>';
    select.length=1;
    presets.forEach(function(p){
      var opt=document.createElement('option'); opt.value=p.id; opt.textContent=p.name; select.appendChild(opt);
    });
  } catch(e) {
    grid.innerHTML='<div class="gw-empty-hint">预设暂不可用，可手动配置。 <button class="gw-btn gw-btn-outline gw-btn-sm" type="button" data-action="retry-presets">重试</button></div>';
  } finally { grid.removeAttribute('aria-busy'); }
}

// 渲染已配置模型列表（卡片化）
function renderModelList() {
  var listEl = document.getElementById('modelList');
  var badge  = document.getElementById('modelCountBadge');
  if (!listEl) return;

  if (modelReadState==='loading' || modelReadState==='error' || !configuredModels.length) {
    listEl.innerHTML=modelReadState==='loading' ? '<div class="gw-empty-hint">正在读取模型配置…</div>'
      : modelReadState==='error' ? '<div class="gw-empty-hint" role="alert">无法读取模型配置。 <button class="gw-btn gw-btn-outline gw-btn-sm" type="button" data-action="retry-models">重试</button></div>'
        : '<div class="gw-empty-hint">未添加模型。可选下方预设，也可手动配置。</div>';
    if (badge) badge.style.display = 'none';
    return;
  }

  if (badge) { badge.textContent = configuredModels.length; badge.style.display = ''; }

  listEl.innerHTML = configuredModels.map(function(m, i) {
    var icon = getVendorMonogram(m);
    var urlShort = m.baseUrl ? m.baseUrl.replace(/^https?:\/\//, '').split('/')[0] : '—';
    return '<div class="gw-mc-item">' +
      '<div class="gw-mc-icon">' + icon + '</div>' +
      '<div class="gw-mc-body">' +
        '<div class="gw-mc-label">' +
          userText(m.label || m.model) +

        '</div>' +
        '<div class="gw-mc-meta">' +
          userText(m.model) + ' · ' + userText(urlShort) + ' · 无输出超时 ' + escapeHtml(m.timeout || 120) + ' 秒' +
        '</div>' +
      '</div>' +
      '<div class="gw-mc-actions">' +
        '<button class="gw-btn gw-btn-outline gw-btn-sm" data-action="edit-model" data-idx="' + i + '">编辑</button>' +
        '<button type="button" class="gw-btn gw-btn-danger gw-btn-sm" ' +
          'data-action="delete-model" data-idx="' + i + '">删除</button>' +
      '</div>' +
    '</div>';
  }).join('');
}

async function reloadModels() {
  modelReadState='loading';renderModelList();if(currentPayload) renderModelCheckList();
  try {
    var all=await window.api.config.getModels();
    if(!Array.isArray(all))throw new Error('无法读取模型配置');
    configuredModels=all;modelReadState='ready';
  }catch(e){configuredModels=[];modelReadState='error';}
  renderModelList();if(currentPayload)renderModelCheckList();
}

async function persistModels(models) {
  try {
    var result = await window.api.config.saveModels(models);
    if (!result?.ok) {
      showToast(result?.error || '保存失败', 'error');
      return false;
    }
    await reloadModels();
    if (modelReadState!=='ready') { showToast('配置已保存，但未能重新读取列表','warning'); return false; }
    return true;
  } catch (_) {
    showToast('保存失败', 'error');
    return false;
  }
}

var modelFormReturnFocus=null;
function exposeModelForm() {
  modelFormReturnFocus=document.activeElement;
  var secret=document.getElementById('cfgApiKey');
  secret.type='password';
  document.querySelector('.gw-key-eye').setAttribute('aria-pressed','false');
  document.getElementById('modelFormCard').style.display='';
  document.getElementById('modelFormTitle').focus();
}

// preset 为 { id, name, baseUrl, defaultModel } 或 null（自定义）
window.showAddModelForm = function(preset) {
  document.getElementById('cfgEditIndex').value = '-1';
  document.getElementById('modelFormTitle').textContent = preset ? '添加 ' + preset.name + ' 模型' : '自定义添加模型';
  document.getElementById('cfgLabel').value   = preset ? preset.name : '';
  document.getElementById('cfgBaseUrl').value = preset ? (preset.baseUrl || '') : '';
  document.getElementById('cfgApiKey').value  = '';
  document.getElementById('cfgModel').value   = preset ? (preset.defaultModel || '') : '';
  document.getElementById('cfgTimeout').value = '120';
  document.getElementById('cfgPreset').value  = preset ? (preset.id || '') : '';
  var tr = document.getElementById('testResult');
  if (tr) { tr.textContent = ''; tr.style.display = 'none'; tr.className = 'gw-test-result'; }
  exposeModelForm();
};

// 点击预设卡片：拉取对应预设数据再打开表单
window.handlePresetClick = async function(presetId) {
  try {
    var presets = await window.api.config.listPresets();
    var p = presets.find(function(x) { return x.id === presetId; });
    showAddModelForm(p || null);
  } catch(e){showToast('预设暂不可用，可手动配置。','warning');}
};

window.hideModelForm = function() {
  document.getElementById('modelFormCard').style.display='none';
  var returnTo=modelFormReturnFocus && modelFormReturnFocus.isConnected ? modelFormReturnFocus : document.querySelector('[data-action="show-add-model"]');
  if (returnTo && !document.getElementById('tab-config').hidden) returnTo.focus();
};

window.editModel = function(idx) {
  var m = configuredModels[idx];
  if (!m) return;
  document.getElementById('cfgEditIndex').value = String(idx);
  document.getElementById('modelFormTitle').textContent = '编辑模型';
  document.getElementById('cfgLabel').value   = m.label   || '';
  document.getElementById('cfgBaseUrl').value = m.baseUrl || '';
  document.getElementById('cfgApiKey').value  = '';
  document.getElementById('cfgModel').value   = m.model   || '';
  document.getElementById('cfgTimeout').value = m.timeout || 120;
  document.getElementById('cfgPreset').value  = '';
  var result=document.getElementById('testResult');result.textContent='';result.style.display='none';result.className='gw-test-result';
  exposeModelForm();
};

window.deleteModel = async function(idx) {
  var m = configuredModels[idx];
  if (!m) return;
  var label = m.label || m.model || '该模型';
  // 自定义确认 Toast 替代 window.confirm
  showConfirmToast('确认删除「' + label + '」？', async function() {
    var currentIndex = configuredModels.indexOf(m);
    if (currentIndex < 0) return;
    var remaining = configuredModels.slice();
    remaining.splice(currentIndex, 1);
    if (!await persistModels(remaining)) return;
    renderModelList();
    // 同步刷新步骤二的勾选列表（若文件已加载）
    if (currentPayload) renderModelCheckList();
    showToast('已删除「' + label + '」', 'info', [label]);
  }, [label]);
};

window.saveModelForm = async function() {
  var label   = document.getElementById('cfgLabel').value.trim();
  var baseUrl = document.getElementById('cfgBaseUrl').value.trim();
  var apiKey  = document.getElementById('cfgApiKey').value.trim();
  var model   = document.getElementById('cfgModel').value.trim();
  var timeout = parseInt(document.getElementById('cfgTimeout').value) || 120;
  if (!baseUrl || !model) { showToast('请填写接口地址和模型名称', 'error'); return; }
  var editIdx = parseInt(document.getElementById('cfgEditIndex').value);
  var entry = { label: label || model, baseUrl, apiKey, model, timeout, credentialRef: configuredModels[editIdx]?.credentialRef };
  var duplicateIdx = configuredModels.findIndex(function(existing, idx) {
    return idx !== editIdx && existing.baseUrl.replace(/\/+$/, '') === baseUrl.replace(/\/+$/, '') && existing.model === model && existing.label === entry.label;
  });
  var next = configuredModels.slice();
  if (duplicateIdx >= 0) {
    entry.credentialRef ||= next[duplicateIdx].credentialRef;
    next[duplicateIdx] = entry;
    if (editIdx >= 0) next.splice(editIdx, 1);
  } else
  if (editIdx >= 0) {
    next[editIdx] = entry;
  } else {
    next.push(entry);
  }
  if (!await persistModels(next)) return;
  if (duplicateIdx >= 0) showToast('已更新已有的同名模型配置', 'info');
  document.getElementById('cfgApiKey').value = '';
  renderModelList();
  if (currentPayload) renderModelCheckList();
  hideModelForm();
  showToast('保存成功', 'success');
};

window.applyPreset = function(presetId) {
  if (!presetId) return;
  window.api.config.listPresets().then(function(presets) {
    var p = presets.find(function(x) { return x.id === presetId; });
    if (!p) return;
    if (p.baseUrl)      document.getElementById('cfgBaseUrl').value = p.baseUrl;
    if (p.defaultModel) document.getElementById('cfgModel').value   = p.defaultModel;
  }).catch(function(){showToast('预设暂不可用，可手动配置。','warning');});
};

window.testConnectionForm = async function() {
  var editIdx = parseInt(document.getElementById('cfgEditIndex').value);
  var cfg = {
    baseUrl: document.getElementById('cfgBaseUrl').value.trim(),
    apiKey:  document.getElementById('cfgApiKey').value.trim(),
    model:   document.getElementById('cfgModel').value.trim(),
    credentialRef: configuredModels[editIdx]?.credentialRef,
    timeout: 15,
  };
  if (!cfg.baseUrl || (!cfg.apiKey && !cfg.credentialRef) || !cfg.model) {
    showToast('请先填写接口地址、Key 和模型名', 'error'); return;
  }
  var btnTest  = document.getElementById('btnTest');
  var resultEl = document.getElementById('testResult');
  btnTest.disabled = true; btnTest.textContent = '测试中…';
  if (resultEl) { resultEl.className = 'gw-test-result testing'; resultEl.textContent = '连接中…'; resultEl.style.display = 'block'; }
  try {
    var res=await window.api.config.testConnection(cfg);
    if(!res||!res.ok)throw new Error(res&&res.error||'连接失败');
    resultEl.className='gw-test-result ok'; resultEl.textContent='连接测试通过';
  } catch(e) {
    resultEl.className='gw-test-result fail'; resultEl.textContent='连接失败：' + (e.message||'未知错误');
  } finally { btnTest.disabled=false; btnTest.textContent='测试连接'; }
};

window.toggleKeyVisible = function() {
  var input = document.getElementById('cfgApiKey');
  input.type=input.type==='password'?'text':'password';
  document.querySelector('.gw-key-eye').setAttribute('aria-pressed',String(input.type==='text'));
};

// 保留只读提示，提示词由主程序生成；网关从不编辑或另存模板。
function loadPromptTemplate() {
  var el=document.getElementById('promptEditor');
  el.textContent='需要调整提示词时，请在主程序中修改，再重新导出 .cdp。此处不会保存或发送任何编辑。';
}

/* ── 出网台账 Tab（J59）────────────────────────────────────────────────────── */
window.refreshAudit = async function() {
  var host=document.getElementById('auditTableHost');
  var pathEl=document.getElementById('auditPath');
  var request=++auditRequest;
  host.innerHTML='<div class="gw-audit-state">正在读取出网台账…</div>';
  host.setAttribute('aria-busy','true');pathEl.textContent='—';
  try {
    var rows=await window.api.audit.list(200);
    if(!Array.isArray(rows)) throw new Error('台账数据不可用');
    if(request!==auditRequest)return;
    if(!rows.length)host.innerHTML='<div class="gw-audit-state">没有外发记录。发起外发后，调用信息会追加到这里。</div>';
    else {
      var html='<table class="gw-table"><thead><tr><th scope="col">时刻</th><th scope="col">目标</th><th scope="col">模型</th><th scope="col">任务</th><th scope="col">耗时</th><th scope="col">结果</th></tr></thead><tbody>';
      rows.forEach(function(r) {
        var confirmed=r.event==='confirmed', at=new Date(r.ts);
        var outcome=confirmed?'已确认':r.ok===true?'成功':r.ok===false?'失败':'结果未知';
        var tone=confirmed?'busy':r.ok===true?'ok':r.ok===false?'error':'';
        var detail=confirmed?'':r.ok===false&&r.error?'<div class="gw-section-desc">'+userText(r.error)+'</div>':
          r.ok===true && (r.finish_reason || r.response_chars!=null) ? '<div class="gw-section-desc">' +
            (r.finish_reason ? userText(r.finish_reason) : '') +
            (r.response_chars!=null ? ' · ' + escapeHtml(r.response_chars) + ' 字' : '') + '</div>' : '';
        html += '<tr><td>' + (r.ts && Number.isFinite(at.getTime()) ? '<time datetime="'+escapeHtml(r.ts)+'" title="'+escapeHtml(r.ts)+'">'+escapeHtml(at.toLocaleString())+'</time>' : '—') + '</td>' +
          '<td>'+userText(r.target||'—')+'</td><td>'+userText(r.label||r.model||'—')+'</td><td>'+userText(r.task_code||'—')+
          (r.input_manifest_prefix ? '<br><code>'+escapeHtml(r.input_manifest_prefix)+'…</code>' : '')+'</td>' +
          '<td>'+(!confirmed && Number.isFinite(r.duration_ms) ? escapeHtml(Math.round(r.duration_ms/100)/10)+' s' : '—')+'</td>' +
          '<td><span class="gw-pill" data-tone="'+tone+'">'+outcome+'</span>'+detail+'</td></tr>';
      });
      host.innerHTML=html+'</tbody></table>';
    }
    try {
      var path=await window.api.audit.path(); if(request===auditRequest)pathEl.textContent=path||'—';
    } catch(e) { if(request===auditRequest)pathEl.textContent='位置读取失败'; }
  } catch(e) {
    if(request!==auditRequest)return;
    host.innerHTML='<div class="gw-audit-state" role="alert">无法读取出网台账。 <button class="gw-btn gw-btn-outline gw-btn-sm" type="button" data-action="refresh-audit">重试</button></div>';
    pathEl.textContent='位置未核实';
  } finally { if(request===auditRequest)host.removeAttribute('aria-busy'); }
};

/* ── Toast ────────────────────────────────────────────────────────────────── */
function messageHtml(msg, userValues) {
  var html=escapeHtml(msg);
  (userValues || []).filter(Boolean).sort(function(a,b){return String(b).length-String(a).length;}).forEach(function(value){html=html.split(escapeHtml(value)).join(userText(value));});
  return html;
}
function showToast(msg, type, userValues) {
  type = type || 'info';
  var icons = { success: '✓', error: '✕', warning: '⚠', info: 'ℹ' };
  var container = document.getElementById('toastContainer');
  var toast = document.createElement('div');
  toast.className = 'gw-toast ' + type;
  toast.innerHTML = '<span>' + escapeHtml(icons[type] || '') + '</span><span>' + messageHtml(msg, userValues) + '</span>';
  container.appendChild(toast);
  // 最多显示3条
  var all = container.children;
  if (all.length > 3) container.removeChild(all[0]);
  setTimeout(function() {
    if (toast.parentNode) container.removeChild(toast);
  }, 3500);
}

/** 删除需显式确认，默认焦点在取消，不让键盘误触。 */
var confirmationCallbacks=new WeakMap();
function showConfirmToast(msg,onConfirm,userValues) {
  if(document.getElementById('gwConfirmDelete')) return;
  var dialog=document.createElement('dialog'), previous=document.activeElement;
  dialog.className='gw-modal';dialog.id='gwConfirmDelete';dialog.setAttribute('aria-labelledby','gwDeleteTitle');
  dialog.innerHTML='<header class="gw-modal-header"><h2 id="gwDeleteTitle">删除模型</h2></header>' +
    '<p class="gw-modal-body">'+messageHtml(msg,userValues)+'</p><footer class="gw-modal-actions">' +
    '<button class="gw-btn gw-btn-outline" type="button" data-action="cancel-toast">取消</button>' +
    '<button class="gw-btn gw-btn-danger" type="button" data-action="confirm-toast">确认删除</button></footer>';
  var cancel=dialog.querySelector('[data-action="cancel-toast"]');
  confirmationCallbacks.set(dialog,{callback:onConfirm,previous:previous});
  dialog.addEventListener('cancel',function(event){event.preventDefault();resolveConfirmToast(cancel,false);});
  document.body.appendChild(dialog);dialog.showModal();cancel.focus();
}
function resolveConfirmToast(button,confirmed) {
  var dialog=button.closest('dialog'), record=dialog&&confirmationCallbacks.get(dialog);
  if(!record)return;
  confirmationCallbacks.delete(dialog);dialog.close();dialog.remove();
  if(record.previous&&record.previous.isConnected) record.previous.focus();
  if(confirmed)Promise.resolve().then(record.callback).catch(function(error){showToast(error.message,'error');});
}

/* ── 集中式事件委托（替代 HTML inline onclick，配合 CSP script-src 'self'）── */
function initEventDelegation() {
  // 点击委托
  document.addEventListener('click', function(e) {
    var target = e.target.closest('[data-action]');
    if (!target) return;
    var action = target.dataset.action;
    switch (action) {
      case 'confirm-toast': resolveConfirmToast(target, true); break;
      case 'cancel-toast': resolveConfirmToast(target, false); break;
      case 'switch-tab':
        switchTab(target.dataset.tab);
        if(!target.classList.contains('gw-tab'))document.getElementById('gw-nav-'+target.dataset.tab)?.focus();
        break;
      case 'toggle-theme':     toggleTheme(); break;
      case 'load-cdp':         loadCdpFile(); break;
      case 'toggle-preview':   togglePreview(); break;
      case 'send-analysis':    sendAnalysis(); break;
      case 'abort-send':       abortSend(); break;
      case 'show-raw-response': showRawResponse(); break;
      case 'close-raw':        closeRaw(); break;
      case 'export-result':    exportResult(); break;
      case 'export-multi':     exportMultiResults(); break;
      case 'show-add-model':   showAddModelForm(null); break;
      case 'preset-click':     handlePresetClick(target.dataset.presetId); break;
      case 'hide-model-form':  hideModelForm(); break;
      case 'toggle-key-visible': toggleKeyVisible(); break;
      case 'save-model-form':  saveModelForm(); break;
      case 'test-connection':  testConnectionForm(); break;
      case 'refresh-audit':    refreshAudit(); break;
      case 'retry-models':     reloadModels(); break;
      case 'retry-presets':    renderPresetGrid(); break;
      case 'reset-file':       resetFile(); break;
      case 'edit-model':       editModel(parseInt(target.dataset.idx, 10)); break;
      case 'delete-model':     deleteModel(parseInt(target.dataset.idx, 10)); break;
    }
  });

  document.querySelector('.gw-tabs').addEventListener('keydown',function(event){
    var keys=['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'];
    if(!keys.includes(event.key))return;
    var tabs=Array.from(this.querySelectorAll('.gw-tab'));
    var now=tabs.indexOf(document.activeElement); if(now<0)return;
    var step=event.key==='ArrowDown'||event.key==='ArrowRight'?1:-1;
    var next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(now+step+tabs.length)%tabs.length;
    event.preventDefault();switchTab(tabs[next].dataset.tab);tabs[next].focus();
  });
  document.getElementById('modelCheckList').addEventListener('change',syncGatewayActions);

  // 禁止拖放直接读取文件；始终走原生文件选择器。
  document.addEventListener('dragover', function(e) {
    if (e.target.closest('#dropZone')) {
      e.preventDefault();
      e.target.closest('#dropZone').classList.add('drag-over');
    }
  });
  document.addEventListener('dragleave', function(e) {
    var dz = e.target.closest('#dropZone');
    if (dz) dz.classList.remove('drag-over');
  });
  document.addEventListener('drop', function(e) {
    if (e.target.closest('#dropZone')) handleDrop(e);
  });

  // cfgPreset 的 change 事件（原为 onchange="applyPreset(this.value)"）
  var presetSel = document.getElementById('cfgPreset');
  if (presetSel) {
    presetSel.addEventListener('change', function() { applyPreset(this.value); });
  }
}

/* ── 主题切换 ─────────────────────────────────────────────────────────────── */
var gatewaySystemTheme = window.matchMedia('(prefers-color-scheme: light)');
function applyTheme(theme) {
  if (['dark','light','system'].indexOf(theme)<0) theme='system';
  var light=theme==='light' || (theme==='system' && gatewaySystemTheme.matches);
  document.body.classList.toggle('light-theme',light);
  document.documentElement.style.colorScheme=light?'light':'dark';
  var select=document.getElementById('gwTheme'); if(select) select.value=theme;
}
window.toggleTheme = function() {
  var select=document.getElementById('gwTheme');
  var next=select?select.value:'system';
  localStorage.setItem('gw_theme',next);applyTheme(next);
};
gatewaySystemTheme.addEventListener('change',function(){if((localStorage.getItem('gw_theme')||'system')==='system')applyTheme('system');});
/* ── 初始化 ───────────────────────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', async function() {
  // 初始化集中式事件委托（需在 DOM ready 后立即注册）
  initEventDelegation();

  // 恢复主题偏好
  var savedTheme = localStorage.getItem('gw_theme') || 'system';
  applyTheme(savedTheme);
  document.getElementById('gwTheme').addEventListener('change',window.toggleTheme);

  loadPromptTemplate();
  var bridge=window.api;
  var supported=bridge&&bridge.cdp&&bridge.gateway&&bridge.config&&bridge.audit;
  if (!supported) {
    document.getElementById('gatewayUnavailable').hidden=false;
    document.getElementById('dropZone').disabled=true;
    document.querySelector('[data-action="show-add-model"]').disabled=true;
  }
  await Promise.all([renderPresetGrid(), reloadModels()]);
});
