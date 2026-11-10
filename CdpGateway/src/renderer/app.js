/* ── 全局状态 ─────────────────────────────────────────────────────────────── */
var currentPayload    = null;  // 当前加载的 CDP payload
var currentResult     = null;  // 单模型结果（向后兼容）
var currentMultiResults = [];  // 多模型结果列表 [{ok,label,result,rawResponse}, ...]
var rawResponseText   = '';    // 原始模型响应（单模型用）
var previewVisible    = false; // 数据预览是否展开
var configuredModels  = [];    // 已配置的模型列表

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

/* ── 赛博解密动效 ─────────────────────────────────────────────────────────── */
function cryptoDecryptEffect(element, realText, onDone) {
  var CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
  var len = realText.length;
  var locked = [];
  var lockedChars = [];
  for (var i = 0; i < len; i++) { locked.push(false); lockedChars.push(''); }

  element.classList.add('scrambling');

  // 40ms 间隔疯狂乱码切换
  var scrambleInterval = setInterval(function() {
    var display = '';
    for (var i = 0; i < len; i++) {
      display += locked[i] ? lockedChars[i] : CHARS[Math.floor(Math.random() * CHARS.length)];
    }
    element.textContent = display;
  }, 40);

  // 600ms 后开始从左到右逐字"锁定"为真实文件名
  setTimeout(function() {
    var lockIdx = 0;
    var lockTimer = setInterval(function() {
      if (lockIdx >= len) {
        clearInterval(lockTimer);
        clearInterval(scrambleInterval);
        element.textContent = realText;
        element.classList.remove('scrambling');
        if (onDone) onDone();
        return;
      }
      locked[lockIdx] = true;
      lockedChars[lockIdx] = realText[lockIdx];
      lockIdx++;
    }, 50);
  }, 600);
}

/* ── Tab 切换 ─────────────────────────────────────────────────────────────── */
function switchTab(tab) {
  document.querySelectorAll('.gw-tab').forEach(function(btn) {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  document.querySelectorAll('.gw-tab-content').forEach(function(panel) {
    panel.classList.toggle('active', panel.id === 'tab-' + tab);
  });
  // 进台账页就刷新：否则用户得先点一次「刷新」才看得见内容，
  // 那等于把入口又藏了半层（本产品在别处已经吃过这个亏）。
  if (tab === 'audit' && typeof refreshAudit === 'function') refreshAudit();
}

/* ── 文件加载 ─────────────────────────────────────────────────────────────── */
window.loadCdpFile = async function() {
  var res = await window.api.cdp.openFile();
  if (!res.ok) {
    if (!res.canceled) showToast(res.error || '加载失败', 'error');
    return;
  }
  var loaded = await window.api.cdp.loadSelectedFile(res.token);
  if (!loaded.ok) {
    showToast(loaded.error || '解析失败', 'error');
    return;
  }
  applyLoadedPayload(res.fileName, loaded.payload);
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

  var fileName = filePath ? filePath.replace(/\\/g, '/').split('/').pop() : '未知文件';
  var task = payload.task || {};

  var dropZone = document.getElementById('dropZone');
  dropZone.style.display = 'none';

  // 渲染文件信息（fileInfoName 初始为空，由 cryptoDecryptEffect 填充）
  var fileInfo = document.getElementById('fileInfo');
  fileInfo.style.display = 'block';
  fileInfo.innerHTML =
    '<div class="gw-file-info">' +
      '<span class="gw-file-info-icon">📦</span>' +
      '<div class="gw-file-info-main">' +
        '<div class="gw-file-info-name"><span class="gw-decrypt-text scrambling" id="fileInfoName" data-gw-user></span></div>' +
        '<div class="gw-file-info-meta">' +
          '任务：' + userText(task.task_name || task.task_code || '—') + '　' +
          '类型：' + escapeHtml(task.task_type || '—') +
        '</div>' +
      '</div>' +
      '<span class="gw-file-info-status">✓ 校验通过</span>' +
      '<button class="gw-file-info-reselect" data-action="reset-file">重新选择</button>' +
    '</div>';

  // 触发赛博解密动效
  var nameEl = document.getElementById('fileInfoName');
  if (nameEl) {
    var CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
    nameEl.textContent = fileName.split('').map(function() {
      return CHARS[Math.floor(Math.random() * CHARS.length)];
    }).join('');
    cryptoDecryptEffect(nameEl, fileName);
  }

  document.getElementById('cardSend').style.display = '';
  renderModelCheckList();
  document.getElementById('cardResult').style.display = 'none';
  document.getElementById('dataPreview').style.display = 'none';
  previewVisible = false;
  var previewBtn = document.getElementById('btnTogglePreview');
  if (previewBtn) previewBtn.textContent = '▾ 展开脱敏数据预览';

  showToast('文件加载成功', 'success');
}

window.resetFile = function() {
  currentPayload = null;
  currentResult  = null;
  document.getElementById('dropZone').style.display = '';
  var fileInfoEl = document.getElementById('fileInfo');
  fileInfoEl.style.display = 'none';
  fileInfoEl.innerHTML = '';
  document.getElementById('cardSend').style.display = 'none';
  document.getElementById('cardResult').style.display = 'none';
};

/* ── 模型选择列表（步骤二）────────────────────────────────────────────────── */
function renderModelCheckList() {
  var listEl   = document.getElementById('modelCheckList');
  var hintEl   = document.getElementById('noModelHint');
  if (!listEl) return;
  if (!configuredModels.length) {
    listEl.innerHTML = '';
    if (hintEl) hintEl.style.display = '';
    return;
  }
  if (hintEl) hintEl.style.display = 'none';
  listEl.innerHTML = configuredModels.map(function(m, i) {
    return '<label style="display:flex;align-items:center;gap:10px;padding:8px 10px;' +
      'border:1px solid var(--gw-border);border-radius:6px;cursor:pointer;' +
      'background:var(--gw-bg-2);transition:background 0.15s" ' +
      '>' +
      '<input type="checkbox" class="model-check" data-idx="' + i + '" checked ' +
        'style="width:16px;height:16px;cursor:pointer">' +
      '<div style="flex:1">' +
        '<div style="font-size:13px;font-weight:600;color:var(--gw-text)">' + userText(m.label || m.model) + '</div>' +
        '<div style="font-size:11px;color:var(--gw-text-muted)">' + userText(m.model) + '  ·  无输出超时 ' + (m.timeout || 120) + 's</div>' +
      '</div>' +
    '</label>';
  }).join('');
}

/* ── 数据预览 ─────────────────────────────────────────────────────────────── */
window.togglePreview = function() {
  if (!currentPayload) return;
  previewVisible = !previewVisible;
  var btn = document.getElementById('btnTogglePreview');
  var box = document.getElementById('dataPreview');
  if (previewVisible) {
    if (btn) btn.textContent = '▴ 收起脱敏数据预览';
    box.style.display = '';
    box.innerHTML = buildPreviewHtml(currentPayload);
  } else {
    if (btn) btn.textContent = '▾ 展开脱敏数据预览';
    box.style.display = 'none';
  }
};

function buildPreviewHtml(payload) {
  var html = '';

  var task = payload.task || {};
  var typeMap = {
    target_achievement: '达标分析',
    current_optimization: '当前工艺优化',
    raw_material_reverse: '原料配方反推',
    process_reverse: '工艺参数反推',
    review_diagnosis: '异常复盘诊断',
  };
  html += '<div class="gw-preview-section">' +
    '<div class="gw-preview-section-title">任务概述</div>' +
    '<table class="gw-preview-table"><thead><tr><th>字段</th><th>值</th></tr></thead><tbody>' +
    '<tr><td>类型</td><td>' + escapeHtml(typeMap[task.task_type] || task.task_type || '—') + '</td></tr>' +
    '<tr><td>目标</td><td>' + userText(task.target_summary || '—') + '</td></tr>' +
    '<tr><td>约束</td><td>' + userText(task.constraint_summary || '—') + '</td></tr>' +
    '</tbody></table></div>';

  var metrics = payload.process_metric_values || [];
  if (metrics.length > 0) {
    html += '<div class="gw-preview-section"><div class="gw-preview-section-title">工艺参数（' + metrics.length + ' 项）</div>' +
      '<table class="gw-preview-table"><thead><tr><th>名称</th><th>实际值</th><th>目标值</th><th>单位</th></tr></thead><tbody>';
    metrics.forEach(function(m) {
      html += '<tr><td>' + userText(m.field_name || m.field_code || '—') + '</td>' +
        '<td>' + escapeHtml(m.actual_value != null ? m.actual_value : '—') + '</td>' +
        '<td>' + escapeHtml(m.target_value != null ? m.target_value : '—') + '</td>' +
        '<td>' + escapeHtml(m.unit || '') + '</td></tr>';
    });
    html += '</tbody></table></div>';
  }

  var stages = payload.stage_result_values || [];
  if (stages.length > 0) {
    html += '<div class="gw-preview-section"><div class="gw-preview-section-title">中间检测结果（' + stages.length + ' 项）</div>' +
      '<table class="gw-preview-table"><thead><tr><th>名称</th><th>当前值</th><th>目标值</th><th>单位</th></tr></thead><tbody>';
    stages.forEach(function(r) {
      html += '<tr><td>' + userText(r.result_name || r.field_code || '—') + '</td>' +
        '<td>' + escapeHtml(r.current_value_number != null ? r.current_value_number : '—') + '</td>' +
        '<td>' + escapeHtml(r.target_value_number != null ? r.target_value_number : '—') + '</td>' +
        '<td>' + escapeHtml(r.unit || '') + '</td></tr>';
    });
    html += '</tbody></table></div>';
  }

  var products = payload.product_result_values || [];
  if (products.length > 0) {
    html += '<div class="gw-preview-section"><div class="gw-preview-section-title">产品质量指标（' + products.length + ' 项）</div>' +
      '<table class="gw-preview-table"><thead><tr><th>名称</th><th>实际值</th><th>目标值</th><th>单位</th></tr></thead><tbody>';
    products.forEach(function(p) {
      html += '<tr><td>' + userText(p.metric_name || p.field_code || '—') + '</td>' +
        '<td>' + escapeHtml(p.actual_value != null ? p.actual_value : '—') + '</td>' +
        '<td>' + escapeHtml(p.target_value != null ? p.target_value : '—') + '</td>' +
        '<td>' + escapeHtml(p.unit || '') + '</td></tr>';
    });
    html += '</tbody></table></div>';
  }

  if (!html) {
    html = '<div class="gw-empty"><div class="gw-empty-icon">📭</div>暂无可预览的数据</div>';
  }

  return html;
}

/* ── 神经突触联动 Logo ────────────────────────────────────────────────────── */
function startNeuralSync() {
  var svg = document.getElementById('gwLogoSvg');
  if (svg) svg.classList.add('neural-active');
}

function stopNeuralSync() {
  var svg = document.getElementById('gwLogoSvg');
  if (svg) svg.classList.remove('neural-active');
}

/* ── 虚线雷达按钮图标 ─────────────────────────────────────────────────────── */
function startRadarSpin() {
  var icon = document.getElementById('btnSendIcon');
  if (icon) { icon.className = 'gw-radar-spinner'; icon.textContent = ''; }
}

function stopRadarSpin() {
  var icon = document.getElementById('btnSendIcon');
  if (icon) { icon.className = ''; icon.textContent = '▶'; }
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
      if (timerEl) timerEl.textContent = '等待 ' + elapsed.toFixed(1) + 's';
    }, 100);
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
  if (timerEl)  timerEl.textContent = '已完成 ' + elapsed.toFixed(1) + 's';
  if (barEl)    barEl.className = 'gw-model-progress-bar-fill ' + (success ? 'done' : 'error');
  if (statusEl) {
    statusEl.className = 'gw-model-progress-status ' + (success ? 'ready' : 'error');
    statusEl.textContent = success ? '就绪' : (error || '调用失败') + '；检查 Key、换模型或重试。';
  }
  delete modelTimers[idx];
}

function stopAllModelTimers() {
  Object.keys(modelTimers).forEach(function(idx) { clearInterval(modelTimers[idx].interval); });
  modelTimers = {};
}

/* ── 发送分析（支持多模型并行）─────────────────────────────────────────────── */
async function confirmGatewayOutbound(payload, models) {
  var preview = await window.api.gateway.prepare(payload, models);
  if (!preview || !preview.ok) throw new Error(preview && preview.error || '无法生成出境内容预览');
  return new Promise(function(resolve) {
    var overlay=document.createElement('div');
    overlay.className='gw-modal-overlay';
    overlay.style.cssText='position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center';
    var panel=document.createElement('div');
    panel.style.cssText='background:var(--gw-bg-2);color:var(--gw-text);padding:24px;border-radius:12px;max-width:850px;width:90%;max-height:85vh;overflow:auto';
    panel.innerHTML='<h2>确认完整出境内容</h2><p>请逐个核对目标、模型、完整请求体与 SHA-256。确认后才发送。</p>' +
      '<p>确认有效期至：'+escapeHtml(preview.expiresAt)+'</p>';
    preview.requests.forEach(function(request) {
      var details=document.createElement('details');
      details.innerHTML='<summary>'+userText(request.label)+' · '+userText(request.model)+'</summary><p>'+userText(request.target)+'</p><p style="overflow-wrap:anywhere">SHA-256: '+escapeHtml(request.bodySha256)+'</p>';
      var pre=document.createElement('pre'); pre.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere'; pre.textContent=request.body;
      details.appendChild(pre); panel.appendChild(details);
    });
    var confirm=document.createElement('button'), cancel=document.createElement('button');
    confirm.className='gw-btn gw-btn-primary'; confirm.textContent='确认并发送'; confirm.dataset.action='confirm-outbound';
    cancel.className='gw-btn gw-btn-outline'; cancel.textContent='取消发送'; cancel.dataset.action='cancel-outbound';
    function finish(value) { clearTimeout(expiry); document.removeEventListener('keydown',escape); overlay.remove(); resolve(value); }
    function escape(event) { if(event.key==='Escape') finish(null); }
    confirm.addEventListener('click',function(){finish({token:preview.token,hashes:preview.requests.map(function(request){return request.bodySha256;})});});
    cancel.addEventListener('click',function(){finish(null);});
    document.addEventListener('keydown',escape);
    var expiry=setTimeout(function(){finish(null);},Math.max(0,Date.parse(preview.expiresAt)-Date.now()));
    panel.appendChild(confirm);panel.appendChild(cancel);overlay.appendChild(panel);document.body.appendChild(overlay);
  });
}

window.sendAnalysis = async function() {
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
  var confirmButton = document.getElementById('btnSend');
  if (confirmButton.disabled) return;
  confirmButton.disabled=true;
  try { approval=await confirmGatewayOutbound(payloadForSend,selectedModels); }
  catch(error) { showToast(error.message,'error'); }
  if (!approval) { confirmButton.disabled=false; return; }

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

  // 触发神经突触联动 + 虚线雷达
  startNeuralSync();
  startRadarSpin();

  // 流体队列进度行（每个模型一行，含 2px 进度条 + 毫秒计时器）
  if (multiList) {
    multiList.style.display = 'flex';
    multiList.innerHTML = selectedModels.map(function(m, i) {
      return '<div id="mp-row-' + i + '" class="gw-model-progress-row">' +
        '<span class="gw-model-progress-label">' + userText(m.label || m.model) + '</span>' +
        '<div class="gw-model-progress-bar-track">' +
          '<div class="gw-model-progress-bar-fill running" id="mp-bar-' + i + '"></div>' +
        '</div>' +
        '<span class="gw-model-progress-timer" id="mp-timer-' + i + '">WAIT 0.0s</span>' +
        '<span class="gw-model-progress-status waiting" id="mp-status-' + i + '">等待</span>' +
      '</div>';
    }).join('');
    startModelTimers(selectedModels);
  }

  // 注册进度回调
  window.api.gateway.onProgress(function(msg) {
    statusEl.textContent = msg;
    // 按模型标签定位对应进度行，更新状态标签为 PROC
    selectedModels.forEach(function(m, i) {
      var label = m.label || m.model;
      if (msg.indexOf('[' + label + ']') !== -1) {
        var sEl = document.getElementById('mp-status-' + i);
        if (sEl && sEl.textContent === '等待') {
          sEl.className = 'gw-model-progress-status running';
          sEl.textContent = 'PROC';
        }
      }
    });
  });

  // 提示词不再由网关传：它已经在包的 request.messages 里，由主程序生成。
  try {
    var res = await window.api.gateway.sendMulti(payloadForSend, selectedModels, approval);
    if (!res.ok) throw new Error(res.error || '发送被拒绝');
    window.api.gateway.offProgress();

    currentMultiResults = res.results || [];
    progressFill.className = 'gw-progress-fill';
    progressFill.style.width = '100%';

    // 停止所有计时器，更新各模型最终状态
    currentMultiResults.forEach(function(r, i) {
      stopModelTimer(i, r.ok, r.error);
    });
    stopAllModelTimers();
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
  } finally {
    btnSend.disabled = false;
    btnAbort.style.display = 'none';
    stopNeuralSync();
    stopRadarSpin();
    stopAllModelTimers();
    setTimeout(function() { progressBar.style.display = 'none'; progressFill.style.width = '0%'; }, 1500);
  }
};

window.abortSend = async function() {
  await window.api.gateway.abort();
  showToast('已中止请求', 'info');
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
      '<div class="gw-rec-card priority-' + p + (p === 1 ? ' abyssal-breathing' : '') + '">' +
        '<div class="gw-rec-header">' +
          '<div class="gw-rec-header-left">' +
            '<div class="gw-rec-target">P' + p + '　' + escapeHtml(r.action_target_name || '未指定对象') + '</div>' +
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
    html += '<div style="margin-bottom:20px">' +
      '<div style="font-size:13px;font-weight:700;color:var(--gw-text);margin-bottom:8px;' +
        'padding:6px 10px;background:var(--gw-bg);border-left:3px solid var(--gw-primary);border-radius:0 4px 4px 0">' +
        (r.ok ? '✅' : '❌') + ' ' + userText(r.label) +
        (r.ok ? '<span style="font-weight:400;color:var(--gw-text-muted);font-size:11px;margin-left:8px">' + (preview.parsed ? preview.recs.length + ' 条建议' : '已收到回答（' + preview.chars + ' 字），条数以主程序导入为准') + '</span>' : '<span style="color:var(--gw-danger);font-size:11px;margin-left:8px">' + escapeHtml(r.error || '调用失败') + '；检查 Key、换模型或重试。</span>') +
      '</div>' +
      (r.ok ? buildRecCardsHtml(preview.recs) : '') +
    '</div>';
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

  cardResult.scrollIntoView({ behavior: 'smooth', block: 'start' });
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

// 批量导出：每个成功模型一个 JSON 文件，选择目录后全部写入
window.exportMultiResults = async function() {
  var succeeded = currentMultiResults.filter(function(r) { return r.ok; });
  if (!succeeded.length) { showToast('没有可导出的成功结果', 'error'); return; }
  var toExport = succeeded.map(function(r) { return r.result; });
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
  document.getElementById('rawModal').style.display = 'flex';
};

window.closeRaw = function() {
  document.getElementById('rawModal').style.display = 'none';
};

/* ── 模型配置 Tab ─────────────────────────────────────────────────────────── */

// 供应商图标与颜色映射
var VENDOR_META = {
  deepseek: { icon:'🐳', color:'#4a90d9', label:'DeepSeek' },
  openai:   { icon:'🤖', color:'#10a37f', label:'OpenAI' },
  qwen:     { icon:'🌐', color:'#ff6a00', label:'通义千问' },
  zhipu:    { icon:'💡', color:'#6c5ce7', label:'智谱 GLM' },
  moonshot: { icon:'🌙', color:'#0984e3', label:'Moonshot' },
  custom:   { icon:'⚙️', color:'#636e72', label:'自定义' },
};

function getVendorIcon(m) {
  var url = (m.baseUrl || '').toLowerCase();
  if (url.includes('deepseek')) return VENDOR_META.deepseek.icon;
  if (url.includes('openai'))   return VENDOR_META.openai.icon;
  if (url.includes('dashscope')||url.includes('qwen')) return VENDOR_META.qwen.icon;
  if (url.includes('bigmodel')||url.includes('zhipu')) return VENDOR_META.zhipu.icon;
  if (url.includes('moonshot')) return VENDOR_META.moonshot.icon;
  return '🔌';
}

// 渲染供应商预设网格
async function renderPresetGrid() {
  var grid = document.getElementById('presetGrid');
  if (!grid) return;
  var presets = await window.api.config.listPresets();
  var meta = {
    openai:   { icon:'🤖', sub:'gpt-4o' },
    deepseek: { icon:'🐳', sub:'deepseek-chat' },
    qwen:     { icon:'🌐', sub:'qwen-plus' },
    zhipu:    { icon:'💡', sub:'glm-4' },
    moonshot: { icon:'🌙', sub:'moonshot-v1-8k' },
    custom:   { icon:'⚙️', sub:'自定义配置' },
  };
  grid.innerHTML = presets.map(function(p) {
    var m = meta[p.id] || { icon:'🔌', sub:p.defaultModel||'' };
    return '<div class="gw-preset-card' + (p.id==='custom'?' custom-preset':'') + '" ' +
      'data-action="preset-click" data-preset-id="' + escapeHtml(p.id) + '" ' +
      'title="点击预填 ' + escapeHtml(p.name) + ' 配置">' +
      '<div class="gw-preset-card-icon">' + m.icon + '</div>' +
      '<div class="gw-preset-card-name">' + escapeHtml(p.name) + '</div>' +
      '<div class="gw-preset-card-model">' + escapeHtml(m.sub) + '</div>' +
    '</div>';
  }).join('');
}

// 渲染已配置模型列表（卡片化）
function renderModelList() {
  var listEl = document.getElementById('modelList');
  var badge  = document.getElementById('modelCountBadge');
  if (!listEl) return;

  if (!configuredModels.length) {
    listEl.innerHTML = '<div class="gw-empty-hint">暂无配置，点击上方供应商卡片或「自定义」按钮添加</div>';
    if (badge) badge.style.display = 'none';
    return;
  }

  if (badge) { badge.textContent = configuredModels.length; badge.style.display = ''; }

  listEl.innerHTML = configuredModels.map(function(m, i) {
    var icon = getVendorIcon(m);
    var urlShort = m.baseUrl ? m.baseUrl.replace(/^https?:\/\//, '').split('/')[0] : '—';
    return '<div class="gw-mc-item">' +
      '<div class="gw-mc-icon">' + icon + '</div>' +
      '<div class="gw-mc-body">' +
        '<div class="gw-mc-label">' +
          userText(m.label || m.model) +
          (i === 0 ? '<span class="gw-mc-tag gw-mc-tag-default">默认</span>' : '') +
        '</div>' +
        '<div class="gw-mc-meta">' +
          userText(m.model) + ' · ' + escapeHtml(urlShort) + ' · 无输出超时 ' + (m.timeout || 120) + 's' +
        '</div>' +
      '</div>' +
      '<div class="gw-mc-actions">' +
        '<button class="gw-btn gw-btn-outline gw-btn-sm" data-action="edit-model" data-idx="' + i + '">编辑</button>' +
        '<button class="gw-btn gw-btn-sm" style="background:var(--gw-danger);color:#fff;border-color:var(--gw-danger)" ' +
          'data-action="delete-model" data-idx="' + i + '">删除</button>' +
      '</div>' +
    '</div>';
  }).join('');
}

async function persistModels() {
  await window.api.config.saveModels(configuredModels);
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
  document.getElementById('modelFormCard').style.display = '';
  // 滚动到表单
  document.getElementById('modelFormCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
};

// 点击预设卡片：拉取对应预设数据再打开表单
window.handlePresetClick = async function(presetId) {
  var presets = await window.api.config.listPresets();
  var p = presets.find(function(x) { return x.id === presetId; });
  showAddModelForm(p || null);
};

window.hideModelForm = function() {
  document.getElementById('modelFormCard').style.display = 'none';
};

window.editModel = function(idx) {
  var m = configuredModels[idx];
  if (!m) return;
  document.getElementById('cfgEditIndex').value = String(idx);
  document.getElementById('modelFormTitle').textContent = '编辑模型';
  document.getElementById('cfgLabel').value   = m.label   || '';
  document.getElementById('cfgBaseUrl').value = m.baseUrl || '';
  document.getElementById('cfgApiKey').value  = m.apiKey  || '';
  document.getElementById('cfgModel').value   = m.model   || '';
  document.getElementById('cfgTimeout').value = m.timeout || 120;
  document.getElementById('cfgPreset').value  = '';
  document.getElementById('testResult').textContent = '';
  document.getElementById('modelFormCard').style.display = '';
};

window.deleteModel = async function(idx) {
  var m = configuredModels[idx];
  if (!m) return;
  var label = m.label || m.model || '该模型';
  // 自定义确认 Toast 替代 window.confirm
  showConfirmToast('确认删除「' + label + '」？', async function() {
    var currentIndex = configuredModels.indexOf(m);
    if (currentIndex < 0) return;
    configuredModels.splice(currentIndex, 1);
    await persistModels();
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
  var entry = { label: label || model, baseUrl, apiKey, model, timeout };
  var editIdx = parseInt(document.getElementById('cfgEditIndex').value);
  var duplicateIdx = configuredModels.findIndex(function(existing, idx) {
    return idx !== editIdx && existing.baseUrl.replace(/\/+$/, '') === baseUrl.replace(/\/+$/, '') && existing.model === model && existing.label === entry.label;
  });
  if (duplicateIdx >= 0) {
    configuredModels[duplicateIdx] = entry;
    if (editIdx >= 0) configuredModels.splice(editIdx, 1);
    showToast('已更新已有的同名模型配置', 'info');
  } else
  if (editIdx >= 0) {
    configuredModels[editIdx] = entry;
  } else {
    configuredModels.push(entry);
  }
  await persistModels();
  renderModelList();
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
  });
};

window.testConnectionForm = async function() {
  var cfg = {
    baseUrl: document.getElementById('cfgBaseUrl').value.trim(),
    apiKey:  document.getElementById('cfgApiKey').value.trim(),
    model:   document.getElementById('cfgModel').value.trim(),
    timeout: 15,
  };
  if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
    showToast('请先填写接口地址、Key 和模型名', 'error'); return;
  }
  var btnTest  = document.getElementById('btnTest');
  var resultEl = document.getElementById('testResult');
  btnTest.disabled = true; btnTest.textContent = '测试中…';
  if (resultEl) { resultEl.className = 'gw-test-result testing'; resultEl.textContent = '连接中…'; resultEl.style.display = 'block'; }
  var res = await window.api.config.testConnection(cfg);
  btnTest.disabled = false; btnTest.textContent = '🔍 测试连接';
  if (res.ok) {
    if (resultEl) { resultEl.className = 'gw-test-result ok'; resultEl.textContent = '✓ ' + (res.message || '连接成功'); }
    showToast('连接成功 ✓', 'success');
  } else {
    if (resultEl) { resultEl.className = 'gw-test-result fail'; resultEl.textContent = '✕ ' + (res.error || '连接失败'); }
    showToast('连接失败：' + (res.error || '未知错误'), 'error');
  }
};

window.toggleKeyVisible = function() {
  var input = document.getElementById('cfgApiKey');
  input.type = input.type === 'password' ? 'text' : 'password';
};

async function loadPresets() {
  var presets = await window.api.config.listPresets();
  var sel = document.getElementById('cfgPreset');
  presets.forEach(function(p) {
    var opt = document.createElement('option');
    opt.value = p.id; opt.textContent = p.name;
    sel.appendChild(opt);
  });
}

/* ── Prompt 模板 Tab：已下线 ───────────────────────────────────────────────
 *
 * 网关曾经持有自己的提示词模板，用户还能改它——那是"网关结果与主程序直连不一致"
 * 的直接来源。2026-09-18 起提示词由主程序在导出 .cdp 时生成并放进包里，网关只转发。
 * 这里保留三个函数只为让旧界面入口给出一句人话，而不是抛 undefined。
 */
var PROMPT_TAB_RETIRED_MSG = '提示词由主程序生成并随 .cdp 下发，网关不再持有模板';

window.savePrompt = async function() { showToast(PROMPT_TAB_RETIRED_MSG, 'info'); };
window.resetPrompt = async function() { showToast(PROMPT_TAB_RETIRED_MSG, 'info'); };

async function loadPromptTemplate() {
  var el = document.getElementById('promptEditor');
  if (!el) return;
  el.value = PROMPT_TAB_RETIRED_MSG
    + '\n\n本页只作说明，改动不会生效，也不会被发送。'
    + '\n要调整提示词，请到主程序的「提示词模板」里改，再重新导出 .cdp。';
  el.readOnly = true;
}

/* ── 出网台账 Tab（J59）────────────────────────────────────────────────────── */
window.refreshAudit = async function() {
  var host = document.getElementById('auditTableHost');
  if (!host) return;
  try {
    var rows = await window.api.audit.list(200);
    var p = await window.api.audit.path();
    var pathEl = document.getElementById('auditPath');
    if (pathEl) pathEl.textContent = p || '—';
    if (!rows || rows.length === 0) {
      host.innerHTML = '<div style="padding:16px;color:var(--gw-text-muted);font-size:12px">' +
        '还没有任何外发记录。发送一次分析后这里会出现条目。</div>';
      return;
    }
    var html = '<table class="gw-table" style="width:100%;font-size:11px">' +
      '<thead><tr><th>时刻</th><th>目标</th><th>模型</th><th>任务</th><th>耗时</th><th>结果</th></tr></thead><tbody>';
    rows.forEach(function(r) {
      var okText = r.ok
        ? '成功' + (r.finish_reason ? '（' + escapeHtml(r.finish_reason) + '）' : '') +
          (r.response_chars != null ? ' · ' + r.response_chars + ' 字' : '')
        : '失败：' + escapeHtml(String(r.error || '未知'));
      html += '<tr>' +
        '<td>' + escapeHtml(String(r.ts || '').replace('T', ' ').slice(0, 19)) + '</td>' +
        '<td style="word-break:break-all">' + escapeHtml(String(r.target || '')) + '</td>' +
        '<td>' + userText(String(r.label || r.model || '')) + '</td>' +
        '<td>' + userText(String(r.task_code || '')) +
          (r.input_manifest_prefix ? '<br><span style="color:var(--gw-text-muted)">' + escapeHtml(r.input_manifest_prefix) + '…</span>' : '') + '</td>' +
        '<td>' + (r.duration_ms != null ? Math.round(r.duration_ms / 100) / 10 + ' s' : '—') + '</td>' +
        '<td style="color:' + (r.ok ? 'var(--gw-success,#27ae60)' : 'var(--gw-danger,#e74c3c)') + '">' + okText + '</td>' +
        '</tr>';
    });
    host.innerHTML = html + '</tbody></table>';
  } catch (e) {
    host.innerHTML = '<div style="padding:16px;color:var(--gw-danger,#e74c3c);font-size:12px">' +
      '台账读取失败：' + escapeHtml(String(e && e.message || e)) + '</div>';
  }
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

/* ── 确认 Toast（替代 window.confirm）──────────────────────────────────────── */
var confirmationCallbacks = new WeakMap();
function showConfirmToast(msg, onConfirm, userValues) {
  var container = document.getElementById('toastContainer');
  var toast = document.createElement('div');
  toast.className = 'gw-toast warning';
  toast.style.cssText = 'min-width:260px;display:flex;flex-direction:column;gap:8px';
  toast.innerHTML = '<span>' + messageHtml(msg, userValues) + '</span>' +
    '<div style="display:flex;gap:8px;justify-content:flex-end">' +
    '<button class="gw-btn gw-btn-sm" data-action="confirm-toast">确认删除</button>' +
    '<button class="gw-btn gw-btn-outline gw-btn-sm" data-action="cancel-toast">取消</button></div>';
  confirmationCallbacks.set(toast, onConfirm);
  container.appendChild(toast);
  setTimeout(function() { confirmationCallbacks.delete(toast); if (toast.parentNode) toast.remove(); }, 10000);
}
function resolveConfirmToast(button, confirmed) {
  var toast = button.closest('.gw-toast');
  var callback = toast && confirmationCallbacks.get(toast);
  if (!toast) return;
  confirmationCallbacks.delete(toast);
  toast.remove();
  if (confirmed && callback) Promise.resolve().then(callback).catch(function(error) { showToast(error.message, 'error'); });
}
/* ── ESC 关闭弹窗 ─────────────────────────────────────────────────────────── */
document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape') {
    var modal = document.getElementById('rawModal');
    if (modal && modal.style.display !== 'none') closeRaw();
  }
});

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
      case 'switch-tab':       switchTab(target.dataset.tab); break;
      case 'toggle-theme':     toggleTheme(); break;
      case 'load-cdp':         loadCdpFile(); break;
      case 'toggle-preview':   togglePreview(); break;
      case 'send-analysis':    sendAnalysis(); break;
      case 'abort-send':       abortSend(); break;
      case 'show-raw-response': showRawResponse(); break;
      case 'close-raw':        closeRaw(); break;
      case 'close-raw-overlay':
        if (e.target === target) closeRaw();  // 仅点击遮罩本身时关闭
        break;
      case 'export-result':    exportResult(); break;
      case 'export-multi':     exportMultiResults(); break;
      case 'show-add-model':   showAddModelForm(null); break;
      case 'preset-click':     handlePresetClick(target.dataset.presetId); break;
      case 'hide-model-form':  hideModelForm(); break;
      case 'toggle-key-visible': toggleKeyVisible(); break;
      case 'save-model-form':  saveModelForm(); break;
      case 'test-connection':  testConnectionForm(); break;
      case 'refresh-audit':    refreshAudit(); break;
      case 'reset-prompt':     resetPrompt(); break;
      case 'save-prompt':      savePrompt(); break;
      case 'reset-file':       resetFile(); break;
      case 'edit-model':       editModel(parseInt(target.dataset.idx, 10)); break;
      case 'delete-model':     deleteModel(parseInt(target.dataset.idx, 10)); break;
    }
  });

  // 拖放事件（dropZone 不能用 click 委托）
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

  // 加载供应商预设列表（填充下拉选项 + 渲染快速添加网格）
  await loadPresets();
  await renderPresetGrid();

  // 加载已配置的多模型列表
  try {
    configuredModels = await window.api.config.getModels();
  } catch (e) {
    configuredModels = [];
  }
  renderModelList();

  // 加载 Prompt 模板（读取已保存版本）
  await loadPromptTemplate();
});
