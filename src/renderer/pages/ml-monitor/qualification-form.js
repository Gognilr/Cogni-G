/* ══════════════════════════════════════════════════════════════════════════
 * 模型治理页 · 发起模型资格评估（表单）
 *
 * R14（2026-09-29 负责人裁定）：原来是裸 JSON 文本框（`_mlQualificationTemplate`，含中文键 `_说明`
 * 与服务端根本不采信的 readiness_criteria / readiness_evidence 两段、各门自报的 passed）。
 * 服务端的判据其实只有两样，都是「选」不是「填」：
 *   - 数据门：证据索引必须等于该模型训练收据的数据集哈希 → 系统自动带上，只读展示；
 *   - 五个验证门：证据索引必须命中该模型已登记的同类验证记录（dataset_snapshot_id）
 *     → 每门一个下拉，从已登记记录里选，默认最新一条通过的。
 * 通过与否一律由服务端按库里事实现算；门槛只认「预声明门槛」冻结的配置。
 * 单机不设第二人（R13）：训练者本人登记的验证记录照样计入，界面如实标「本人复核」。
 * 依赖主文件的全局：_mlModelRow、mlRefreshModelGovernance、withCapability 等。
 * ══════════════════════════════════════════════════════════════════════════ */

var _ML_QUAL_GATES = [
  { key: 'time_holdout', type: 'TIME_HOLDOUT', label: '时间外验证' },
  { key: 'batch_holdout', type: 'BATCH_HOLDOUT', label: '批次外验证' },
  { key: 'ood', type: 'OOD', label: '超出训练范围检验' },
  { key: 'engineering_tolerance', type: 'ENGINEERING_TOLERANCE', label: '工程精度检验' },
  { key: 'shadow', type: 'SHADOW', label: '影子运行' },
];

function _mlQualRunLabel(run, trainerUserId) {
  var when = run.executed_at ? (typeof formatDate === 'function' ? formatDate(run.executed_at) : String(run.executed_at).slice(0, 16)) : '—';
  var self = trainerUserId != null && Number(run.executed_by_user_id) === Number(trainerUserId);
  return when + ' · ' + (Number(run.pass) === 1 ? t('通过') : t('未通过')) + ' · ' + (run.executed_by || '—') +
    (self ? '（' + t('本人复核') + '）' : '');
}

window.mlStartQualification = async function(modelId) {
  var row = _mlModelRow(modelId);
  var sha = row && row.dataset_sha256 ? String(row.dataset_sha256) : '';
  var runs = [];
  var runsError = null;
  try {
    var lr = await window.api.modelValidation.list(parseInt(modelId, 10));
    if (lr && lr.ok !== false) runs = Array.isArray(lr.data) ? lr.data : [];
    else runsError = gwApiErr(lr, t('读取验证记录失败'));
  } catch (e) { runsError = String((e && e.message) || e); }
  var trainerUserId = row ? row.trainer_user_id : null;
  var gateFields = _ML_QUAL_GATES.map(function (g) {
    var ofType = runs.filter(function (r) { return r.validation_type === g.type && r.dataset_snapshot_id; });
    if (!ofType.length) {
      return gwField({ label: g.label,
        control: '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('尚未登记这一类验证记录，本门将判为未通过。请先用「登记验证记录」把验证结果登记进来。')) + '</div>' });
    }
    var firstPass = ofType.find(function (r) { return Number(r.pass) === 1; });
    return gwField({ label: g.label, htmlFor: 'mlQual_' + g.key,
      control: gwSelect({ id: 'mlQual_' + g.key, value: String((firstPass || ofType[0]).dataset_snapshot_id),
        options: ofType.map(function (r) { return { value: String(r.dataset_snapshot_id), label: _mlQualRunLabel(r, trainerUserId) }; }) }),
      hint: '选择作为本门证据的那条已登记验证记录；通过与否由系统按记录判定' });
  }).join('');
  var body = '<p style="line-height:1.6;color:var(--text-secondary)">' +
      escapeHtml(t('资格评估按已登记的证据判定：数据门核对训练数据集，五个验证门各选一条已登记的验证记录。门槛以「预声明门槛」冻结的配置为准。未通过或缺少证据时模型保持「证据待完成」，不会被标为合格。')) + '</p>' +
    (runsError ? '<p style="color:var(--danger);font-size:calc(12px * var(--font-scale))">' + escapeHtml(runsError) + '</p>' : '') +
    gwField({ label: '数据门（训练数据集）',
      control: sha
        ? '<span class="mono">' + escapeHtml(sha.slice(0, 16)) + '…</span>'
        : '<span style="color:var(--danger)">' + escapeHtml(t('读不到该模型的训练数据集，数据门将判为未通过')) + '</span>',
      hint: '由训练收据自动带出，不需要填写' }) +
    gateFields;
  showModal(t('发起模型资格评估'), body,
    '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('ml.submitQualification', modelId) + '>' + t('提交资格评估') + '</button>');
  window._mlQualDraft = { modelId: modelId, sha: sha };
};

window.mlSubmitQualification = async function(modelId) {
  var draft = window._mlQualDraft || {};
  if (String(draft.modelId) !== String(modelId)) return;
  var input = { data_gate: { evidence_reference: draft.sha || '' } };
  _ML_QUAL_GATES.forEach(function (g) {
    var sel = document.getElementById('mlQual_' + g.key);
    input[g.key] = { evidence_reference: sel && sel.value ? String(sel.value) : '' };
  });
  var res = await withCapability('model.qualification.assess', t('资格评估会写入正式证据账并影响正式建议准入，请二次验证'), function(token) {
    return window.api.modelQualification.assess(Object.assign({}, input, { modelId: parseInt(modelId, 10), capabilityToken: token }));
  });
  if (!res) return;
  if (!res.ok) { showToast(gwApiErr(res, t('资格评估失败')), 'error'); return; }
  closeModal(); showToast(t('模型资格评估已记录'), 'success'); mlRefreshModelGovernance();
};
