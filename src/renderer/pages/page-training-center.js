// ============================================================
// V4.0 D1 · 操作员虚拟推演培训（仅沙箱模式可用）
// ============================================================

var _trainingTaskId = '';
var _trainingTrainee = '';
var _trainingBookId = '';
var _trainingSession = null;
var _trainingResult = null;
var _trainingSessions = [];
var _trainingOverrides = {};

function _trainingUnwrap(res) {
  if (res && typeof res === 'object' && 'ok' in res) return res.ok ? (res.data != null ? res.data : true) : null;
  return res;
}

function _trainingErr(res, fallback) {
  if (res && typeof res === 'object' && res.ok === false) return gwApiErr(res, fallback);
  return fallback;
}

function _trainingNum(v) {
  var n = parseFloat(String(v));
  return isFinite(n) ? n : null;
}

function _trainingFmt(v, digits) {
  var n = _trainingNum(v);
  if (n === null) return '-';
  return escapeHtml(n.toLocaleString(undefined, { maximumFractionDigits: digits == null ? 2 : digits }));
}

function _trainingJsArg(v) {
  return JSON.stringify(String(v == null ? '' : v)).replace(/</g, '\\u003c');
}

function _trainingFields() {
  return (_trainingSession && _trainingSession.scenario && Array.isArray(_trainingSession.scenario.adjustable_fields))
    ? _trainingSession.scenario.adjustable_fields
    : [];
}

function _trainingMetricCard(label, value, sub) {
  return '<div class="gw-card" style="padding:14px;min-width:150px;flex:1">' +
    '<div class="text-xs text-gray-500">' + escapeHtml(t(label)) + '</div>' +
    '<div class="mono-num" style="font-size:var(--text-2xl);font-weight:800;margin-top:6px">' + value + '</div>' +
    (sub ? '<div class="text-xs text-gray-500" style="margin-top:4px">' + escapeHtml(t(sub)) + '</div>' : '') +
  '</div>';
}

function _trainingWorkflowHtml() {
  var steps = [
    ['1', '选择工艺场景'], ['2', '调整设备与工艺参数'], ['3', '检查安全、质量与设备后果'], ['4', '对比方案并完成复盘']
  ];
  return '<div class="data-panel"><div class="data-panel-head"><span class="data-panel-title">' +
    icon('route', { size: 14 }) + escapeHtml(t('核心推演流程')) + '</span></div>' +
    '<div class="data-panel-body" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px">' +
      steps.map(function(s) {
        return '<div style="display:flex;align-items:center;gap:8px"><span class="gw-tag tag-normal mono-num">' + escapeHtml(s[0]) + '</span><span style="font-size:calc(11px * var(--font-scale))">' + escapeHtml(t(s[1])) + '</span></div>';
      }).join('') +
    '</div></div>';
}

function _trainingYieldConsequencesHtml(result) {
  var rows = Object.entries((result && result.deltaYield) || {});
  if (!rows.length) return '<div class="text-xs text-gray-500">' + escapeHtml(t('本次没有可展示的质量或收率目标变化')) + '</div>';
  return '<div class="table-wrapper"><table class="gw-table w-full text-left"><thead><tr><th>' + escapeHtml(t('质量/收率目标')) + '</th><th style="text-align:right">' + escapeHtml(t('相对基线变化')) + '</th></tr></thead><tbody>' +
    rows.map(function(row) {
      var n = _trainingNum(row[1]);
      var display = n === null ? '-' : ((n > 0 ? '+' : '') + n.toLocaleString(undefined, { maximumFractionDigits: 3 }));
      return '<tr><td>' + escapeHtml(fieldText(row[0], { unit: false })) + '</td><td class="mono-num" style="text-align:right">' + escapeHtml(display) + '</td></tr>';
    }).join('') + '</tbody></table></div>';
}

function _trainingRuleConsequencesHtml(result) {
  var rows = result && result.ruleCheck && Array.isArray(result.ruleCheck.violations)
    ? result.ruleCheck.violations.map(function(v) {
        return {
          fieldCode: v.field_code, level: v.violation_level, description: v.rule_description,
          descriptionEn: v.rule_description_en, actualValue: v.actual_value, limitValue: v.limit_value
        };
      })
    : (result && Array.isArray(result.ruleConsequences) ? result.ruleConsequences : []);
  if (!rows.length) {
    return '<div class="text-xs text-gray-500">' + escapeHtml(t('未触发设备或工艺约束后果')) + '</div>';
  }
  return '<div class="table-wrapper"><table class="gw-table w-full text-left"><thead><tr>' +
    '<th>' + escapeHtml(t('设备/工艺字段')) + '</th><th>' + escapeHtml(t('后果等级')) + '</th>' +
    '<th>' + escapeHtml(t('约束后果')) + '</th><th style="text-align:right">' + escapeHtml(t('推演值 / 限值')) + '</th>' +
    '</tr></thead><tbody>' + rows.map(function(row) {
      var description = window.getLang && window.getLang() === 'en' && row.descriptionEn ? row.descriptionEn : row.description;
      return '<tr><td>' + escapeHtml(fieldText(row.fieldCode, { unit: false })) + '</td>' +
        '<td><span class="gw-tag ' + (row.level === 'HARD_VIOLATION' ? 'tag-danger' : 'tag-warning') + '">' + escapeHtml(t(row.level === 'HARD_VIOLATION' ? '硬约束违规' : '软约束警告')) + '</span></td>' +
        '<td>' + escapeHtml(description || '-') + '</td>' +
        '<td class="mono-num" style="text-align:right">' + _trainingFmt(row.actualValue, 3) + ' / ' + _trainingFmt(row.limitValue, 3) + '</td></tr>';
    }).join('') + '</tbody></table></div>';
}

function _trainingRenderLocked() {
  return '<div class="page-container flex-col h-full" style="gap:12px">' +
    '<div class="gw-card" style="padding:18px">' +
      '<div style="display:flex;align-items:flex-start;gap:12px">' +
        '<div style="display:flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:8px;background:var(--surface-hover);color:var(--accent);flex-shrink:0">' + icon('flask-conical', { size: 20 }) + '</div>' +
        '<div style="flex:1">' +
          '<div style="font-weight:800;font-size:var(--text-lg)">' + escapeHtml(t('沙箱未启用')) + '</div>' +
          '<div class="gw-help-text">' + escapeHtml(t('沙盘演练只在训练沙箱中运行，训练记录落在沙箱数据目录，不影响生产库。')) + '</div>' +
          '<div class="gw-help-text">' + escapeHtml(t('沙箱会把整个数据目录隔离到独立目录，练手改动不影响生产数据；进入后自动强制本地分析。')) + '</div>' +
          '<label class="gw-help-text" style="display:flex;align-items:center;gap:8px;margin-top:12px;cursor:pointer">' +
            '<input type="checkbox" id="trainingSandboxCloneChk" style="width:15px;height:15px">' +
            '<span>' + escapeHtml(t('克隆当前生产数据进沙箱（文件级拷贝，进入后基于生产数据副本练手）')) + '</span>' +
          '</label>' +
          '<div style="font-size:calc(11px * var(--font-scale));color:var(--warning,#f59e0b);margin-top:8px;display:flex;align-items:center;gap:4px">' + icon('alert', { size: 13, color: 'var(--warning,#f59e0b)' }) + escapeHtml(t('点击后应用将立即重启进入沙箱。')) + '</div>' +
        '</div>' +
        '<div style="display:flex;flex-direction:column;gap:8px;flex-shrink:0">' +
          '<button class="gw-btn primary" ' + gwAction('training.enterSandbox') + '>' + icon('flask-conical', { size: 14 }) + ' ' + escapeHtml(t('进入沙箱模式并重启')) + '</button>' +
          '<button class="gw-btn-outline" ' + gwAction('training.goSandboxSettings') + '>' + icon('settings', { size: 14 }) + ' ' + escapeHtml(t('沙箱设置')) + '</button>' +
        '</div>' +
      '</div>' +
    '</div>' +
  '</div>';
}

// 锁定页直接开启沙箱：读本页勾选框 → 复用设置页 sandboxEnter（含确认框 + 重启），免去跳设置一跳
window.trainingEnterSandbox = function() {
  var clone = !!(document.getElementById('trainingSandboxCloneChk') && document.getElementById('trainingSandboxCloneChk').checked);
  if (typeof window.sandboxEnter === 'function') {
    window.sandboxEnter(clone);
  } else {
    trainingGoSandboxSettings();
  }
};

function _trainingReadFailure(title) {
  return gwEmpty({ icon: 'alert', title: title, desc: title === t('读取失败') ? '' : t('读取失败'),
    action: '<button class="gw-btn" ' + gwAction('training.refresh') + '>' + escapeHtml(t('重试')) + '</button>' });
}

function _trainingRenderStart(tasks) {
  if (tasks === null) return _trainingReadFailure(t('选择演练任务'));
  var taskOptions = '<option value="">' + escapeHtml(tasks.length ? t('选择演练任务') : t('暂无可用任务')) + '</option>';
  tasks.forEach(function(task) {
    var id = String(task.id);
    taskOptions += '<option value="' + escapeHtml(id) + '"' + (_trainingTaskId === id ? ' selected' : '') + '>' +
      escapeHtml((task.task_code || ('#' + id)) + ' · ' + (task.task_name || '')) +
      '</option>';
  });
  return '<div class="gw-card" style="padding:14px">' +
    '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
      '<select class="gw-select" style="width:300px" ' + gwAction.on('change', 'training.taskSelectChange') + '>' + taskOptions + '</select>' +
      '<input class="gw-input" style="width:180px" placeholder="' + escapeHtml(t('学员标识')) + '" value="' + escapeHtml(_trainingTrainee) + '" ' + gwAction.on('change', 'training.traineeChange') + '>' +
      '<button class="gw-btn primary" ' + (tasks.length ? gwAction('training.start') : 'disabled') + '>' + icon('play', { size: 14 }) + ' ' + escapeHtml(t('开始沙盘演练')) + '</button>' +
      '<button class="gw-btn-outline" ' + gwAction('training.refresh') + '>' + icon('refresh-cw', { size: 14 }) + ' ' + escapeHtml(t('刷新')) + '</button>' +
    '</div>' +
  '</div>';
}

function _trainingRenderSession() {
  var scenario = _trainingSession && _trainingSession.scenario ? _trainingSession.scenario : null;
  if (!scenario) return '';
  var fields = _trainingFields();
  var result = _trainingResult || (_trainingSession.actions && _trainingSession.actions.length ? { result: _trainingSession.actions[_trainingSession.actions.length - 1].result } : null);
  var r = result && result.result ? result.result : result;
  var html = '<div class="gw-card" style="padding:14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap">' +
    '<div style="flex:1;min-width:260px">' +
      '<div style="font-weight:800">' + escapeHtml(scenario.task_code + ' · ' + scenario.task_name) + '</div>' +
      '<div class="text-xs text-gray-500" style="margin-top:4px">' + escapeHtml(t('会话')) + ' #' + escapeHtml(String(_trainingSession.id)) + ' · ' + escapeHtml(scenario.process_code || '-') + '</div>' +
    '</div>' +
    '<button class="gw-btn-outline" ' + gwAction('training.runAction') + '>' + icon('activity', { size: 14 }) + ' ' + escapeHtml(t('推演工艺后果')) + '</button>' +
    '<button class="gw-btn primary" ' + gwAction('training.finish') + '>' + icon('check-circle', { size: 14 }) + ' ' + escapeHtml(t('完成评分')) + '</button>' +
  '</div>';

  html += '<div class="gw-card" style="padding:14px">' +
    '<div style="font-weight:800;margin-bottom:4px">' + escapeHtml(t('第一步：调整设备与工艺参数')) + '</div>' +
    '<div class="text-xs text-gray-500" style="margin-bottom:10px">' + escapeHtml(t('所有滑块都对应当前任务中的真实工艺字段；先调整参数，再运行工艺后果推演。')) + '</div>';
  if (fields.length === 0) {
    html += gwEmpty({ icon: 'sliders-horizontal', title: t('暂无可调整参数') });
  } else {
    html += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px">';
    fields.forEach(function(f) {
      var fc = f.fieldCode;
      var cur = _trainingOverrides[fc];
      if (cur == null) cur = f.currentValue;
      html += '<div style="border:1px solid var(--border);border-radius:8px;padding:12px">' +
        '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center">' +
          '<div style="font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escapeHtml(f.fieldName || fc) + '</div>' +
          '<span class="gw-tag mono-num">' + escapeHtml(fc) + '</span>' +
        '</div>' +
        '<input type="range" min="' + escapeHtml(String(f.minValue)) + '" max="' + escapeHtml(String(f.maxValue)) + '" step="' + escapeHtml(String(f.step || 0.0001)) + '" value="' + escapeHtml(String(cur)) + '" ' +
          gwAction.on('input', 'training.setOverride', fc) + '>' +
        '<div style="display:flex;justify-content:space-between;gap:8px;margin-top:6px" class="text-xs text-gray-500">' +
          '<span class="mono-num">' + escapeHtml(String(f.minValue)) + '</span>' +
          '<span class="mono-num" id="trainingVal_' + escapeHtml(fc) + '">' + escapeHtml(String(cur)) + ' ' + escapeHtml(f.unit || '') + '</span>' +
          '<span class="mono-num">' + escapeHtml(String(f.maxValue)) + '</span>' +
        '</div>' +
      '</div>';
    });
    html += '</div>';
  }
  html += '</div>';

  var warnings = r && Array.isArray(r.warnings) ? r.warnings : [];
  html += '<div class="gw-card" style="padding:14px">' +
    '<div style="font-weight:800;margin-bottom:10px">' + escapeHtml(t('第二步：安全、质量与设备后果')) + '</div>' +
    '<div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:12px">' +
      _trainingMetricCard('安全状态', warnings.length ? escapeHtml(t('{n} 条提示', { n: warnings.length })) : escapeHtml(t('未发现红线提示')), '规则与约束优先') +
      _trainingMetricCard('模型可信度', r && r.confidence != null ? _trainingFmt(r.confidence * 100, 1) + '%' : '-', '置信度') +
      _trainingMetricCard('训练域状态', r && r.oodFlag ? escapeHtml(t('外推')) : escapeHtml(t('域内')), 'OOD 检查') +
    '</div>' +
    _trainingYieldConsequencesHtml(r) +
    '<div style="font-weight:700;margin:12px 0 8px">' + escapeHtml(t('设备与工艺约束后果')) + '</div>' +
    _trainingRuleConsequencesHtml(r) +
  '</div>';

  if (warnings.length) {
    html += '<div class="gw-card" style="padding:14px">' +
      '<div style="font-weight:800;margin-bottom:8px">' + escapeHtml(t('约束、越限与设备提示')) + '</div>' +
      warnings.map(function(w) { return '<span class="gw-tag tag-warning" style="margin:0 6px 6px 0">' + icon('alert-triangle', { size: 12 }) + ' ' + escapeHtml(w) + '</span>'; }).join('') +
    '</div>';
  }

  // 经济下线（默认关）时主进程不做经济折算、评分不含经济维，这块整段不渲染
  var econOn = (typeof window.moduleEnabled !== 'function') || window.moduleEnabled('economics');
  if (econOn) {
    html += '<details class="gw-card" style="padding:14px"><summary style="font-weight:700;cursor:pointer">' +
      escapeHtml(t('辅助指标：经济与能耗影响')) + '</summary>' +
      '<div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:12px">' +
        _trainingMetricCard('利润变化', _trainingFmt(r && r.deltaProfit, 2), '辅助参考') +
        _trainingMetricCard('能耗成本变化', _trainingFmt(r && r.deltaEnergyCost, 2), '辅助参考') +
      '</div></details>';
  }

  if (_trainingSession.report) {
    var score = _trainingSession.report.score || _trainingSession.score;
    html += '<div class="gw-card" style="padding:14px">' +
      '<div style="font-weight:800;margin-bottom:10px">' + escapeHtml(t('培训评分报告')) + '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px">' +
        _trainingMetricCard('总分', _trainingFmt(score && score.total, 2), '加权综合') +
        _trainingMetricCard('安全', _trainingFmt(score && score.safety, 2), '最高权重') +
        _trainingMetricCard('质量', _trainingFmt(score && score.quality, 2), '达标趋势') +
        (score && score.economy != null ? _trainingMetricCard('经济', _trainingFmt(score.economy, 2), '毛利变化') : '') +
        (score && score.energy != null ? _trainingMetricCard('能耗', _trainingFmt(score.energy, 2), '成本变化') : '') +
      '</div>' +
      '<div class="text-xs text-gray-500" style="margin-top:10px">' + escapeHtml(_trainingSession.report.boundary || t('沙箱培训报告，仅用于操作员演练复盘，不写回生产数据。')) + '</div>' +
    '</div>';
  }
  return html;
}

function _trainingRenderHistory() {
  if (_trainingSessions === null) return _trainingReadFailure(t('最近演练'));
  var rows = _trainingSessions;
  if (!rows.length) return gwEmpty({ icon: 'list', title: t('最近演练'), desc: t('暂无数据') });
  var html = '<div class="gw-card" style="padding:14px">' +
    '<div style="font-weight:800;margin-bottom:10px">' + escapeHtml(t('最近演练')) + '</div>' +
    '<div class="table-wrapper" style="max-height:220px;overflow:auto"><table class="gw-table w-full text-left"><thead><tr>' +
      '<th>' + escapeHtml(t('会话')) + '</th><th>' + escapeHtml(t('任务')) + '</th><th>' + escapeHtml(t('学员')) + '</th><th class="col-num">' + escapeHtml(t('动作数')) + '</th><th class="col-num">' + escapeHtml(t('总分')) + '</th><th>' + escapeHtml(t('创建时间')) + '</th>' +
    '</tr></thead><tbody>';
  rows.forEach(function(s) {
    var scenario = s.scenario || {};
    var score = s.score || {};
    html += '<tr ' + gwAction('training.loadSession', parseInt(String(s.id), 10)) + ' style="cursor:pointer">' +
      '<td class="mono">#' + escapeHtml(String(s.id)) + '</td>' +
      '<td>' + escapeHtml((scenario.task_code || '-') + ' · ' + (scenario.task_name || '-')) + '</td>' +
      '<td>' + escapeHtml(s.trainee || '-') + '</td>' +
      '<td class="mono-num">' + escapeHtml(String((s.actions || []).length)) + '</td>' +
      '<td class="mono-num">' + _trainingFmt(score.total, 2) + '</td>' +
      '<td class="mono text-xs">' + escapeHtml(formatUtcDate(s.created_at)) + '</td>' +
    '</tr>';
  });
  html += '</tbody></table></div></div>';
  return html;
}

var _trainingRenderGeneration = 0;
async function renderTrainingCenter() {
  var el = getPageContentEl();
  if (!el) return;
  var generation = ++_trainingRenderGeneration;
  if (!el.querySelector('.gw-card')) showSkeleton(el, 4);
  try { await ensureFieldMeta(); } catch (_e) { /* 字段名称失败时 fieldText 安全回退编码 */ }
  var sandbox = null;
  try { sandbox = _trainingUnwrap(await window.api.sandbox.getStatus()); } catch (e) { sandbox = null; }
  if (generation !== _trainingRenderGeneration || getPageContentEl() !== el) return;
  if (!sandbox || typeof sandbox.active !== 'boolean') {
    el.innerHTML = _trainingReadFailure(t('读取失败'));
    return;
  }
  if (!sandbox.active) {
    el.innerHTML = _trainingRenderLocked();
    return;
  }

  var reads = await Promise.allSettled([
    Promise.resolve().then(function() { return window.api.task.list({ limit: 200, offset: 0 }); }),
    Promise.resolve().then(function() { return window.api.training.listSessions(30); }),
  ]);
  if (generation !== _trainingRenderGeneration || getPageContentEl() !== el) return;
  var tr = reads[0].status === 'fulfilled' ? _trainingUnwrap(reads[0].value) : null;
  var tasks = tr && Array.isArray(tr.tasks) ? tr.tasks : (Array.isArray(tr) ? tr : null);
  var sessions = reads[1].status === 'fulfilled' ? _trainingUnwrap(reads[1].value) : null;
  _trainingSessions = Array.isArray(sessions) ? sessions : null;

  el.innerHTML = '<div class="page-container flex-col h-full" style="gap:12px">' +
    _trainingWorkflowHtml() +
    _trainingRenderStart(tasks) +
    (_trainingSession ? _trainingRenderSession() : '') +
    _trainingRenderHistory() +
  '</div>';
}

window.trainingGoSandboxSettings = function() {
  switchPage('page-settings', { settingsTab: 'sandbox' });
};

window.trainingRefresh = function() {
  return renderTrainingCenter();
};

window.trainingStart = async function() {
  var taskId = parseInt(String(_trainingTaskId), 10);
  if (!isFinite(taskId)) { showToast(t('请选择演练任务'), 'warning'); return; }
  var trainee = (_trainingTrainee || '').trim();
  var res = await window.api.training.start({ taskId: taskId, trainee: trainee || null });
  if (!res || res.ok === false) { showToast(_trainingErr(res, t('启动沙盘演练失败')), 'error'); return; }
  var data = _trainingUnwrap(res);
  _trainingSession = { id: data.sessionId, scenario: data.scenario, actions: [] };
  _trainingResult = null;
  _trainingOverrides = {};
  _trainingFields().forEach(function(f) { _trainingOverrides[f.fieldCode] = f.currentValue; });
  renderTrainingCenter();
};

window.trainingStartFromCase = async function(caseId, taskId) {
  _trainingTaskId = taskId ? String(taskId) : '';
  switchPage('page-training-center');
  var res = await window.api.training.start({ caseRef: 'case:' + String(caseId), taskId: taskId ? parseInt(String(taskId), 10) : undefined, trainee: _trainingTrainee || null });
  if (!res || res.ok === false) { showToast(_trainingErr(res, t('启动沙盘演练失败')), 'error'); return; }
  var data = _trainingUnwrap(res);
  _trainingSession = { id: data.sessionId, scenario: data.scenario, actions: [] };
  _trainingResult = null;
  _trainingOverrides = {};
  _trainingFields().forEach(function(f) { _trainingOverrides[f.fieldCode] = f.currentValue; });
  renderTrainingCenter();
};

window.trainingSetOverride = function(fieldCode, value) {
  var n = parseFloat(String(value));
  if (!isFinite(n)) return;
  _trainingOverrides[fieldCode] = n;
  var el = document.getElementById('trainingVal_' + fieldCode);
  if (el) {
    var field = _trainingFields().find(function(f) { return f.fieldCode === fieldCode; }) || {};
    el.textContent = String(n) + (field.unit ? ' ' + field.unit : '');
  }
};

window.trainingRunAction = async function() {
  if (!_trainingSession || !_trainingSession.id) { showToast(t('请先开始沙盘演练'), 'warning'); return; }
  var res = await window.api.training.action(_trainingSession.id, _trainingOverrides, _trainingBookId ? parseInt(String(_trainingBookId), 10) : undefined);
  if (!res || res.ok === false) { showToast(_trainingErr(res, t('刷新后果失败')), 'error'); return; }
  var data = _trainingUnwrap(res);
  _trainingResult = data.result;
  _trainingSession.actions = (_trainingSession.actions || []).concat([data.action]);
  renderTrainingCenter();
};

window.trainingFinish = async function() {
  if (!_trainingSession || !_trainingSession.id) { showToast(t('请先开始沙盘演练'), 'warning'); return; }
  var res = await window.api.training.finish(_trainingSession.id);
  if (!res || res.ok === false) { showToast(_trainingErr(res, t('完成评分失败')), 'error'); return; }
  var data = _trainingUnwrap(res);
  _trainingSession.score = data.score;
  _trainingSession.report = data.report;
  showToast(t('培训评分已生成'), 'success');
  renderTrainingCenter();
};

window.trainingLoadSession = function(id) {
  var found = (_trainingSessions || []).find(function(s) { return parseInt(String(s.id), 10) === id; });
  if (!found) return;
  _trainingSession = found;
  _trainingResult = null;
  _trainingOverrides = {};
  _trainingFields().forEach(function(f) { _trainingOverrides[f.fieldCode] = f.currentValue; });
  renderTrainingCenter();
};

// ── P1-4 事件委托注册（只在模块加载时执行一次）───────────────────────────────
gwRegisterActions({
  'training.enterSandbox': function () { trainingEnterSandbox(); },
  'training.goSandboxSettings': function () { trainingGoSandboxSettings(); },
  'training.taskSelectChange': function (el) { _trainingTaskId = el.value; },
  'training.traineeChange': function (el) { _trainingTrainee = el.value; },
  'training.start': function () { trainingStart(); },
  'training.refresh': function () { return trainingRefresh(); },
  'training.runAction': function () { trainingRunAction(); },
  'training.finish': function () { trainingFinish(); },
  'training.setOverride': function (fieldCode, el) { trainingSetOverride(fieldCode, el.value); },
  'training.loadSession': function (id) { trainingLoadSession(id); },
});
