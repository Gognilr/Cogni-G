/* 导入完成页、回执列表和任务更正横幅共用。候选与当前对应均由主进程读取。 */
(function () {
  'use strict';
  var state = null;
  function normUnit(unit) { return String(unit || '').toLowerCase().replace(/℃/g, 'c').replace(/℉/g, 'f').replace(/°/g, ''); }
  function errorText(result) { return gwApiErr(result, t('读取对应关系失败，请稍后重试')); }
  function active(s) { return state === s; }
  function candidate() { return state && state.decision && state.decision.candidates[parseInt(state.selection, 10)]; }
  function jobHtml(s) {
    if (!s.job) return '';
    var job = s.job;
    var html = '';
      var names = { QUEUED: t('等待更新'), RUNNING: t('正在更新'), DONE: t('更新完成'), FAILED: t('更新未完成') };
      html += '<p role="status">' + escapeHtml(names[job.status] || t('等待更新')) + '：' + escapeHtml(t('已处理 {n} / {total} 份回执', {
        n: job.progress.done.length + job.progress.skipped.length, total: job.receipts.length })) + '</p>';
      if (job.status === 'FAILED') html += '<p role="alert">' + escapeHtml(t('更新未完成：{reason}', { reason: job.error ? gwApiErr(job.error, t('原因未记录，请稍后重试')) : t('原因未记录，请稍后重试') })) + '</p><button class="gw-btn" ' + gwAction('bc.retry', job.job_id) + '>' + escapeHtml(t('重试更新')) + '</button>';
      (job.affected_tasks || []).forEach(function (task) {
        html += '<p>' + escapeHtml(t('受影响任务：{name}', { name: task.task_name })) + ' <button class="gw-btn" ' + gwAction('bc.task', task.id) + '>' + escapeHtml(t('查看任务')) + '</button></p>';
      });
      if ((job.affected_models || []).length) html += '<p>' + escapeHtml(t('已有 {n} 个模型用过这些数据，模型保持原样', { n: job.affected_models.length })) + '</p>';
      (job.result && job.result.receipts_skipped || []).forEach(function (receipt) { html += '<p>' + escapeHtml(receipt.reason) + '</p>'; });
    return html;
  }
  function render() {
    var s = state;
    if (!s || s.reviewing) return;
    var body = '<div id="bindingCorrectionPanel" class="gw-card">';
    if (s.error) body += '<p role="alert">' + escapeHtml(s.error) + '</p>';
    if (s.preview) {
      body += '<p>' + escapeHtml(t('先核对影响并提议。只有批准后才会应用；原分析和决策保持不变。')) + '</p>';
      body += '<div class="table-wrapper"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('位号')) + '</th><th>' + escapeHtml(t('当前对应')) + '</th><th>' + escapeHtml(t('操作')) + '</th></tr></thead><tbody>';
      s.preview.columns.forEach(function (column) {
        var name = column.field_name ? column.field_name + (column.field_unit ? ' · ' + column.field_unit : '')
          : column.disposition === 'IGNORED' ? t('不导入此列') : t('以后再说（原值先保存）');
        body += '<tr><td>' + escapeHtml(column.raw_tag) + '</td><td>' + escapeHtml(name) + '</td><td><button class="gw-btn" ' +
          (s.busy ? 'disabled ' : '') + gwAction('bc.edit', column.raw_tag) + '>' + escapeHtml(t('修改')) + '</button></td></tr>';
      });
      body += '</tbody></table></div>';
      if (!s.preview.columns.length) body += '<p>' + escapeHtml(t('这份回执暂没有可修改的原值列')) + '</p>';
    }
    if (s.decision) {
      var options = [{ value: '', label: t('请选择对应参数') }].concat(s.decision.candidates.map(function (field, index) {
        return { value: String(index), label: field.field_name + (field.field_unit ? ' · ' + field.field_unit : '') };
      })).concat([{ value: 'SKIP', label: t('不导入此列') }]);
      if (!s.decision.allow_skip_only) options.push({ value: 'DEFER', label: t('以后再说（原值先保存）') });
      body += '<div class="gw-card"><p>' + escapeHtml(t('正在修改位号：{name}', { name: s.decision.raw_tag })) + '</p>' +
        (s.decision.allow_skip_only ? '<p role="status">' + escapeHtml(t('该化验项目有多个来源单位，可选择不导入此列。')) + '</p>' : '') +
        gwSelect({ id: 'bcChoice', value: s.selection, options: options, attrs: gwAction.on('change', 'bc.select') });
      var selected = candidate();
      if (selected && selected.field_unit) {
        var units = selected.unit_options || [];
        if (!units.length) units = [{ unit_code: selected.field_unit }];
        body += '<label>' + escapeHtml(t('来源单位')) + gwSelect({ id: 'bcSourceUnit', value: s.unit, options: [{ value: '', label: t('请选择来源单位') }].concat(units.map(function (unit) {
          return { value: unit.unit_code, label: unit.display_label || unit.unit_name || unit.symbol || unit.unit_code };
        })), attrs: gwAction.on('change', 'bc.unit') }) + '</label>';
      }
      var ready = s.selection === 'SKIP' || s.selection === 'DEFER' || (selected && (!selected.field_unit || s.unit));
      if (!ready && !s.busy) {
        var reason = selected && selected.field_unit
          ? t('该参数要求来源单位；请选择来源单位后再保存。')
          : t('请先选择对应参数，或选择“不导入此列 / 以后再说”后再保存。');
        body += '<div role="status" style="margin:8px 0;color:var(--warning,var(--color-legacy-d97706))">' +
          escapeHtml(reason) + ' <button class="gw-btn gw-btn-sm" ' + gwAction('bc.focusMissingChoice') + '>' +
          escapeHtml(t('定位到缺少的选择')) + '</button></div>';
      }
      body += '<button class="gw-btn primary" ' + (!ready || s.busy ? 'disabled ' : '') + gwAction('bc.save') + '>' + escapeHtml(t('预览对应变更')) + '</button></div>';
    }
    body += '<button class="gw-btn" ' + gwAction('bc.proposals') + '>' + escapeHtml(t('查看映射提议')) + '</button>';
    body += '<div id="bcJobArea">' + jobHtml(s) + '</div>';
    body += '</div>';
    showModal(t('查看与修改对应'), body, '<button class="gw-btn" ' + gwAction('bc.close') + '>' + escapeHtml(t('关闭')) + '</button>', false);
  }
  async function open(batchId) {
    var s = { batchId: parseInt(String(batchId), 10), preview: null, decision: null, selection: '', unit: '', job: null, busy: true, error: '' };
    state = s; render();
    var result = await window.api.sourceProfile.receiptColumnMappings({ batch_id: s.batchId });
    if (!active(s)) return;
    s.busy = false;
    if (!result || !result.ok) s.error = errorText(result);
    else { s.preview = result.data; if (result.data.jobs.length) poll(s, result.data.jobs[0].job_id); }
    render();
  }
  async function edit(tag) {
    var s = state;
    if (!s || s.busy) return;
    s.busy = true; s.error = ''; render();
    var result = await window.api.sourceProfile.receiptColumnCandidates({ batch_id: s.batchId, raw_tag: tag });
    if (!active(s)) return;
    s.busy = false;
    if (!result.ok) s.error = errorText(result);
    else { s.decision = result.data.decision; s.selection = ''; s.unit = ''; s.expectedRevision = result.data.current_mapping_revision; }
    render();
  }
  async function poll(s, jobId) {
    var result;
    try { result = await window.api.sourceProfile.rebindJob({ job_id: jobId }); }
    catch (error) {
      if (active(s)) { s.error = gwApiErr(error, t('操作未完成，请稍后重试')); render(); }
      return;
    }
    if (!active(s)) return;
    if (!result.ok) { s.error = errorText(result); render(); return; }
    s.job = result.data;
    if (!document.getElementById('bindingCorrectionPanel')) return;
    // Q-127：排队/运行期间只更新进度区，不销毁重建整个弹窗（否则正在展开的下拉框每 0.6 秒被收起）
    var running = s.job.status === 'QUEUED' || s.job.status === 'RUNNING';
    var jobArea = document.getElementById('bcJobArea');
    if (running && jobArea) jobArea.innerHTML = jobHtml(s); else render();
    if (s.job.status === 'QUEUED' || s.job.status === 'RUNNING') setTimeout(function () { if (active(s)) poll(s, jobId); }, 600);
    else if (s.job.status === 'DONE') {
      try {
        var latest = await window.api.sourceProfile.receiptColumnMappings({ batch_id: s.batchId });
        if (active(s) && latest.ok) { s.preview = latest.data; render(); }
        else if (active(s) && !latest.ok) { s.error = errorText(latest); render(); }
      } catch (error) {
        if (active(s)) { s.error = gwApiErr(error, t('操作未完成，请稍后重试')); render(); }
      }
    }
  }
  async function save() {
    var s = state;
    if (!s || s.busy || !s.decision) return;
    var choice = { raw_tag: s.decision.raw_tag };
    if (s.selection === 'SKIP') choice.skip = true;
    else if (s.selection === 'DEFER') choice.defer = true;
    else {
      var selected = candidate();
      if (!selected) return;
      choice.candidate_index = parseInt(s.selection, 10);
      if (selected.field_unit) { if (!s.unit) return; choice.source_unit = s.unit; choice.unit_action = normUnit(s.unit) === normUnit(selected.field_unit) ? 'DIRECT' : 'CONVERT'; }
    }
    await review(s, {entry:'RECEIPT', batch_id:s.batchId, expected_mapping_revision:s.expectedRevision, choice:choice});
  }
  async function review(s,draft) {
    if (!s || s.reviewing) return;
    s.reviewing=true;
    var proposal;
    try { proposal = await (draft ? window.GwMappingChangeReview.open(draft) : window.GwMappingChangeReview.list()); }
    finally { s.reviewing=false; }
    if (!active(s)) return;
    if (proposal && proposal.status==='APPROVED') { return open(s.batchId); }
    render();
  }
  async function reanalyse(id, taskId) {
    var token = await requestCapabilityToken('historian.import', t('用更正后的数据新建分析任务，请输入密码确认'));
    if (!token) { if (taskId) viewTaskDetail(parseInt(String(taskId), 10)); return; }
    var result = await window.api.task.reanalyseBindingCorrection({ correction_id: parseInt(String(id), 10) }, token);
    if (!result.ok) { showToast(errorText(result), 'error'); return; }
    closeModal(); currentEditTaskId = result.data.task_id; switchPage('page-task-data-editor');
    showToast(t('已使用更正后的数据建立新任务'), 'success');
  }
  function withErrorMessage(run) {
    return function () {
      function showFailure(error) {
        var message = gwApiErr(error, t('操作未完成，请稍后重试'));
        if (state) { state.busy = false; state.error = message; render(); }
        else showToast(message, 'error');
      }
      try {
        return Promise.resolve(run.apply(null, arguments)).catch(showFailure);
      } catch (error) { showFailure(error); }
    };
  }
  gwRegisterActions({
    'bc.proposals': withErrorMessage(function(){return review(state,null);}),
    'bc.open': withErrorMessage(open), 'bc.edit': withErrorMessage(edit), 'bc.save': withErrorMessage(save),
    'bc.close': withErrorMessage(function () { state = null; closeModal(); }),
    'bc.focusMissingChoice': withErrorMessage(function () {
      var selected = candidate();
      var target = document.getElementById(selected && selected.field_unit && !state.unit ? 'bcSourceUnit' : 'bcChoice');
      if (!target) return;
      target.scrollIntoView({ block: 'center' });
      target.focus();
    }),
    'bc.select': withErrorMessage(function (el) { if (state) { state.selection = el.value; var c = candidate(); state.unit = c && c.field_unit ? ((c.unit_options || []).find(function (u) { return normUnit(u.unit_code) === normUnit(c.field_unit); }) || {}).unit_code || c.field_unit : ''; render(); } }),
    'bc.unit': withErrorMessage(function (el) { if (state) { state.unit = el.value; render(); } }),
    'bc.retry': withErrorMessage(async function (id) { var s = state; var token = await requestCapabilityToken('historian.import', t('重试数据更新，请输入密码确认')); if (!s) return; if (!token) { render(); return; } var r = await window.api.sourceProfile.retryRebindJob({ job_id: id }, token); if (!r.ok) { s.error = errorText(r); render(); } else if (r.data.job_id) poll(s, r.data.job_id); }),
    'bc.task': withErrorMessage(function (id) { state = null; viewTaskDetail(parseInt(String(id), 10)); }),
    'bc.reanalyse': withErrorMessage(reanalyse),
  });
  window.GwBindingCorrection = {
    open: open,
    taskBanner: function (corrections) {
      var seen = Object.create(null);
      return (corrections || []).filter(function (row) { if (seen[row.batch_id]) return false; seen[row.batch_id] = true; return true; }).map(function (row) {
        return '<div class="gw-card" role="status"><strong>' + escapeHtml(t('所依据的对应关系已更正')) + '</strong><p>' + escapeHtml(t('原分析、决策与证据保持原样。可使用更新后的数据另建任务重新分析。')) + '</p>' +
          (row.job_status === 'DONE' ? '<button class="gw-btn primary" ' + gwAction('bc.reanalyse', row.id, row.task_id) + '>' + escapeHtml(t('用更正后的数据重新分析')) + '</button>' : row.job_status === 'FAILED' ? escapeHtml(t('数据更新未完成')) + '<button class="gw-btn" ' + gwAction('bc.open', row.batch_id) + '>' + escapeHtml(t('查看数据更新')) + '</button>' : escapeHtml(t('数据更新中，完成后可重新分析'))) + '</div>';
      }).join('');
    },
  };
})();
