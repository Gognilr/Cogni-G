/* ══════════════════════════════════════════════════════════════════════════
 * 模型治理页 · 发起模型资格评估（表单）
 *
 * R14（2026-09-29 负责人裁定）：原来是裸 JSON 文本框（`_mlQualificationTemplate`，含中文键 `_说明`
 * 与服务端根本不采信的 readiness_criteria / readiness_evidence 两段、各门自报的 passed）。
 * 服务端的判据其实只有两样，都是「选」不是「填」：
 *   - 数据门：证据索引必须等于该模型训练收据的数据集哈希 → 系统自动带上，只读展示；
 *   - 五个验证门：证据索引必须命中该模型已登记的同类验证记录（dataset_snapshot_id）
 *     → 每门一个下拉，从已登记记录里选，仅列各快照当前记录，默认最新一条通过的。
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

// 复用验证记录页的读取契约。空清单可以如实评估缺项；读取失败绝不等同于空清单。
// 同一类型和快照只认服务端标记的当前记录，更正前的通过记录仅留在历史表。
async function _mlQualRead(modelId) {
  var list = await _mlReadValidationList(modelId);
  if (!list || !list.current()) return;
  var seen = new Set();
  var runs = list.rows.filter(function(r) { return r.current_for_snapshot; });
  function key(r) { return JSON.stringify([r.validation_type, r.dataset_snapshot_id]); }
  if (runs.some(function(r) {
    var ref = r.dataset_snapshot_id;
    if (!_ML_QUAL_GATES.some(function(g) { return g.type === r.validation_type; }) ||
        typeof ref !== 'string' || !ref.trim() || ref.trim() !== ref || ref.length > 500 || seen.has(key(r))) return true;
    seen.add(key(r));
    return false;
  }) || list.rows.some(function(r) { return !seen.has(key(r)); })) {
    showToast(t('读取验证记录失败'), 'error');
    return;
  }
  return { runs:runs, current:list.current };
}

window.mlStartQualification = async function(modelId) {
  var view = _mlDecisionView;
  if (!view || _capOpenModal() || view.pending.has(modelId)) return;
  var record = view.records.get(modelId);
  if (!record) return;
  var row = record.row, source = record.source;
  function current() {
    return _mlDecisionView === view && view.current() && _mlLifecycleAdmin() &&
      currentPage === 'page-ml-monitor' && mlMonitorTab === 'governance' && _mlModelRow(modelId) === row &&
      Object.keys(source).every(function(k) { return source[k] === row[k]; });
  }
  if (!current()) return;
  var listing = await _mlQualRead(modelId);
  if (!listing || !listing.current() || !current()) return;
  var sha = typeof row.dataset_sha256 === 'string' ? row.dataset_sha256 : '';
  var trainerUserId = row.trainer_user_id;
  var choices = {};
  var gateFields = _ML_QUAL_GATES.map(function (g) {
    var ofType = listing.runs.filter(function (r) { return r.validation_type === g.type; });
    choices[g.key] = ofType;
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
    gwField({ label: '数据门（训练数据集）',
      control: sha
        ? '<span class="mono">' + escapeHtml(sha.slice(0, 16)) + '…</span>'
        : '<span style="color:var(--danger)">' + escapeHtml(t('读不到该模型的训练数据集，数据门将判为未通过')) + '</span>',
      hint: '由训练收据自动带出，不需要填写' }) +
    gateFields;
  showModal(t('发起模型资格评估'), body,
    '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('ml.submitQualification', modelId) + '>' + t('提交资格评估') + '</button>');
  var dialog = _capOpenModal();
  if (dialog) dialog._mlQualDraft = { modelId:modelId, sha:sha, choices:choices, current:current, view:view };
};

window.mlSubmitQualification = async function(modelId) {
  var dialog = _capOpenModal(), draft = dialog && dialog._mlQualDraft;
  if (!draft || draft.modelId !== modelId || !draft.current() || draft.view.pending.has(modelId)) return;
  var input = { data_gate: { evidence_reference: draft.sha } };
  var selected = {};
  var changed = t('原记录已变化，或不属于本次验证。请重新核对。');
  if (!_ML_QUAL_GATES.every(function(g) {
    var sel = dialog.querySelector('#mlQual_' + g.key);
    var options = draft.choices[g.key];
    var chosen = options.find(function(r) { return sel && r.dataset_snapshot_id === sel.value; });
    if (options.length ? !chosen : !!sel) return false;
    selected[g.key] = chosen;
    input[g.key] = { evidence_reference:chosen ? chosen.dataset_snapshot_id : '' };
    return true;
  })) { showToast(changed, 'warning'); return; }

  var controls = dialog.querySelectorAll('select,[data-action="ml.submitQualification"]');
  controls.forEach(function(el) { el.disabled = true; });
  draft.view.pending.add(modelId);
  var sent = false, version = _capModalVersion;
  var unknown = t('未确认保存结果，请重新打开核对后再操作。');
  function stillHere() {
    return draft.current() && version === _capModalVersion && _capOpenModal() === dialog;
  }
  try {
    var res = await withCapability('model.qualification.assess', t('资格评估会写入正式证据账并影响正式建议准入，请二次验证'), async function(token) {
      // 二次验证可能替换表单并在发令牌前关闭。免密路径则保留原表单。
      sent = false;
      if (!stillHere() && !(draft.current() && _capModalVersion === version + 1 && !_capOpenModal())) return null;
      version = _capModalVersion;
      dialog = _capOpenModal();
      // 评估入参仅传快照，提交前重新确认该快照没有被追加更正。
      var fresh = await _mlQualRead(modelId);
      if (!fresh || !fresh.current() || !stillHere()) return null;
      if (!_ML_QUAL_GATES.every(function(g) {
        var before = selected[g.key];
        var now = fresh.runs.filter(function(r) { return r.validation_type === g.type; });
        return before ? now.some(function(r) {
          return r.id === before.id && r.dataset_snapshot_id === before.dataset_snapshot_id && r.pass === before.pass;
        }) : !now.length;
      })) { showToast(changed, 'warning'); return null; }
      sent = true;
      return window.api.modelQualification.assess(Object.assign({}, input, { modelId:modelId, capabilityToken:token }));
    });
    if (!stillHere() || !sent) return;
    if (res && res.ok === false) { showToast(gwApiErr(res, t('资格评估失败')), 'error'); return; }
    var receipt = res && res.data;
    if (!res || res.ok !== true || !receipt || receipt.model_registry_id !== modelId ||
        typeof receipt.id !== 'string' || !receipt.id.trim() ||
        ['DEVELOPMENT','VALIDATED','QUALIFIED'].indexOf(receipt.qualification_status) === -1) {
      showToast(unknown, 'warning');
    } else { showToast(t('模型资格评估已记录'), 'success'); }
    if (dialog) closeModal();
    mlRefreshModelGovernance();
  } catch (_) {
    if (!stillHere()) return;
    showToast(sent ? unknown : t('资格评估失败'), 'warning');
    if (sent) {
      if (dialog) closeModal();
      mlRefreshModelGovernance();
    }
  } finally {
    draft.view.pending.delete(modelId);
    controls.forEach(function(el) { el.disabled = false; });
  }
};
