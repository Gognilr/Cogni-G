/* ══════════════════════════════════════════════════════════════════════════
 * 模型治理页 · 预声明上岗门槛（表单）
 *
 * Z1 ㊿：门槛录入由裸 JSON 改为逐项表单后，从 page-ml-monitor.js 原样搬出，
 * 以免主文件行数恶化（maintainability 增量门）。函数仍挂在 window 上，
 * 由 ml.* 动作注册表在点击时按名调用，与装载先后无关；放在主文件之后仅为阅读顺序。
 * 依赖主文件的全局：_mlModelRow、mlRefreshModelGovernance 等。
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * V6.7 J40：预声明并冻结 readiness 门槛。
 * 资格判定只认服务端冻结的这组阈值——此前这张表全仓库只有种子工厂写过，
 * 于是真实客户环境里资格永远停在「缺少服务端冻结 ML readiness 配置」。
 */
window.mlFreezeThresholds = async function(modelId, capability, capDimensions, capRunnableMinimum) {
  // V6.7 J69：capability 可选（默认 model_qualification）。此前只有那一个能力能冻，
  // 另外 7 项没有任何入口，`production_ready` 结构性恒 false。
  var capKey = capability || 'model_qualification';
  var current = null;
  try {
    var cur = await window.api.modelQualification.activeThresholds(parseInt(modelId, 10), capKey);
    current = (cur && cur.ok) ? cur.data : null;
  } catch (_) { current = null; }
  var thresholds = (current && current.thresholds) ? current.thresholds : null;
  // V6.7 J63：min_effective_samples 是读取方的必填项，模板里漏了它，
  // 用户照模板填出来的门槛会冻结成功但读不回来（能力门 production_ready 恒 false）。
  // V6.7 J69：模板按**该能力声明的维度**生成。写了它不要的维度会被服务层拒
  //（那是 fail-closed，不是刁难：契约与配置不一致时宁可不放行）。
  // ⚠ 维度**由调用方传进来**——渲染层不再抄一份契约（抄一份就是"两处各写各的"的起点）。
  //   驾驶舱的能力卡直接带着 `productionDimensions`（它随 `capability:progress` 一起下发）。
  //   没传时取**最严的那组**（= model_qualification 的形状）：这是本页模型治理行的真实场景，
  //   而且万一用在别的能力上，多出来的维度会被服务端**明确拒绝**，不会静默冻出一份错门槛。
  var dims = capDimensions || { perTargetLabels: true, oodRate: true };
  // V6.7 J69：没有旧门槛时，target_fields **预填该模型声明的训练目标**。
  // 此前给的是空数组——用户照模板填必被拒（「必须至少为一个目标字段声明门槛」），
  // 而那些目标就在训练收据里、产品完全知道。「每层只说缺什么、不说去哪补」不能再犯。
  var declaredTargets = [];
  if (dims.perTargetLabels && !thresholds) {
    try {
      var dt = await window.api.modelQualification.declaredTargets(parseInt(modelId, 10));
      declaredTargets = (dt && dt.ok && Array.isArray(dt.data)) ? dt.data : [];
    } catch (_) { declaredTargets = []; }
  }
  var tpl = { reason: '' };
  if (dims.perTargetLabels) tpl.target_fields = thresholds ? (thresholds.target_fields || []) : declaredTargets;
  // ⚠ 默认值必须是**可提交的**：服务端校验「生产充分线不得低于该能力的算法可运行下限」，
  //   写死 1 会让 `ml_train`（下限 5）之类的能力照模板填也过不去——
  //   这与 target_fields 给空数组是同一类毛病（模板给的默认值自己过不了自己的门）。
  tpl.min_effective_samples = thresholds
    ? thresholds.min_effective_samples
    : Math.max(1, Number(capRunnableMinimum) || 1);
  tpl.min_independent_batches = thresholds ? thresholds.min_independent_batches : 3;
  tpl.min_time_span_days = thresholds ? thresholds.min_time_span_days : 14;
  tpl.min_raw_material_domains = thresholds ? thresholds.min_raw_material_domains : 1;
  tpl.min_operating_domains = thresholds ? thresholds.min_operating_domains : 1;
  if (dims.perTargetLabels) {
    tpl.min_verified_labels_per_target = thresholds ? thresholds.min_verified_labels_per_target : 30;
    if (thresholds) {
      tpl.engineering_tolerance_by_target = thresholds.engineering_tolerance_by_target || {};
    } else {
      // 每个目标预填一个占位阈值，用户按工艺实际改——空对象同样会被服务端拒。
      var tol = {};
      for (var ti = 0; ti < declaredTargets.length; ti += 1) tol[declaredTargets[ti]] = 1;
      tpl.engineering_tolerance_by_target = tol;
    }
  }
  if (dims.oodRate) tpl.max_ood_rate = thresholds ? thresholds.max_ood_rate : 0.1;
  if (capKey === 'model_qualification') {
    tpl.min_interval_coverage = thresholds && Number.isFinite(Number(thresholds.min_interval_coverage))
      ? Number(thresholds.min_interval_coverage) : null;
  }
  // Z1 ㊿（用户拍板）：原来是裸 JSON 文本框——模板 reason 留空，照填提交即报英文字段名「reason 不合法」，
  // 且区间覆盖率下限经通道层被丢弃（现已补收）。改为逐项表单：中文名 + 说明、依据必填、默认值可提交。
  var targetsAll = dims.perTargetLabels ? (tpl.target_fields || []).slice() : [];
  window._mlThrDraft = { modelId: modelId, capKey: capKey, dims: dims, targets: targetsAll };
  var numInput = function (id, value, step, extra) {
    return '<input class="form-input" type="number" id="' + id + '" value="' + escapeHtml(value == null ? '' : String(value)) + '" min="0" step="' + (step || '1') + '"' + (extra || '') + '>';
  };
  var fieldsHtml =
    gwField({ label: '这组门槛的依据', required: true, htmlFor: 'thrReason',
      control: '<textarea class="form-textarea" id="thrReason" rows="2" placeholder="' + escapeHtml(t('例如：依据本厂 2026 年上半年的时间/批次隔离回测，按工艺科确认的精度要求设定')) + '"></textarea>',
      hint: '写入审计，事后可复核' }) +
    (dims.perTargetLabels
      ? gwField({ label: '适用的预测目标', required: true,
          control: '<div style="display:flex;gap:12px;flex-wrap:wrap">' + (targetsAll.length
            ? targetsAll.map(function (code, i) {
              return '<label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" id="thrTarget' + i + '" checked> ' + escapeHtml(typeof fieldText === 'function' ? fieldText(code) : code) + '</label>';
            }).join('')
            : '<span style="color:var(--text-muted)">' + escapeHtml(t('该模型的训练收据没有声明预测目标，无法按目标设门槛')) + '</span>') + '</div>',
          hint: '必须是该模型真的在预测的目标' })
      : '') +
    '<div class="form-grid" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">' +
      gwField({ label: '最少有效样本数', required: true, htmlFor: 'thrMinSamples', control: numInput('thrMinSamples', tpl.min_effective_samples, '1', ' min="' + Math.max(1, Number(capRunnableMinimum) || 1) + '"'),
        hint: t('不得低于该能力的算法可运行下限 {n}', { n: Math.max(1, Number(capRunnableMinimum) || 1) }) }) +
      gwField({ label: '最少独立生产批次数', required: true, htmlFor: 'thrMinBatches', control: numInput('thrMinBatches', tpl.min_independent_batches), hint: '样本须来自至少这么多个不同的生产批次' }) +
      gwField({ label: '最短时间跨度（天）', required: true, htmlFor: 'thrMinDays', control: numInput('thrMinDays', tpl.min_time_span_days, '0.5'), hint: '最早与最晚样本之间的天数' }) +
      gwField({ label: '最少原料工况数', required: true, htmlFor: 'thrMinRaw', control: numInput('thrMinRaw', tpl.min_raw_material_domains), hint: '覆盖的不同原料性质区间个数' }) +
      gwField({ label: '最少操作工况数', required: true, htmlFor: 'thrMinOps', control: numInput('thrMinOps', tpl.min_operating_domains), hint: '覆盖的不同操作条件区间个数' }) +
      (dims.perTargetLabels ? gwField({ label: '每个目标最少已核实化验数', required: true, htmlFor: 'thrMinLabels', control: numInput('thrMinLabels', tpl.min_verified_labels_per_target), hint: '每个预测目标需要的真实化验值条数' }) : '') +
      (dims.oodRate ? gwField({ label: '最大超出训练范围比例', required: true, htmlFor: 'thrMaxOod', control: numInput('thrMaxOod', tpl.max_ood_rate, '0.01', ' max="1"'), hint: '0～1，例如 0.1 表示最多 10% 的预测点超出训练数据范围' }) : '') +
      (capKey === 'model_qualification' ? gwField({ label: '预测区间覆盖率下限', htmlFor: 'thrMinCoverage', control: numInput('thrMinCoverage', tpl.min_interval_coverage, '0.01', ' max="1"'),
        hint: '0～1，依据本厂真实时间/批次回测设定；留空时模型不能取得生产资格' }) : '') +
    '</div>' +
    (dims.perTargetLabels && targetsAll.length
      ? gwField({ label: '各目标工程容差（绝对误差）', required: true,
          control: '<div class="form-grid" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">' + targetsAll.map(function (code, i) {
            var tolVal = (tpl.engineering_tolerance_by_target || {})[code];
            return '<label style="display:flex;align-items:center;gap:6px"><span style="min-width:120px">' + escapeHtml(typeof fieldText === 'function' ? fieldText(code) : code) + '</span>' + numInput('thrTol' + i, tolVal, 'any') + '</label>';
          }).join('') + '</div>',
          hint: '预测与实测相差不超过这个值才算准，请按工艺实际要求填写' })
      : '');
  var body = '<p style="line-height:1.6;color:var(--text-secondary)">' +
    escapeHtml(t('门槛必须在评估之前声明并冻结，之后只能追加新版本（旧版本停用、全程入审计）。目标字段必须是该模型真的在预测的目标。')) + '</p>' +
    (current ? '<p style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' +
      escapeHtml(t('当前已有生效门槛，提交将取代它：') + (current.config_version || '')) + '</p>' : '') +
    fieldsHtml;
  showModal(t('预声明上岗门槛'), body,
    '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('取消') + '</button>' +
    '<button class="btn btn-primary" ' + gwAction('ml.submitThresholds', modelId, capKey) + '>' + t('冻结门槛') + '</button>');
};

window.mlSubmitThresholds = async function(modelId, capability) {
  var draft = window._mlThrDraft || {};
  var el = function (id) { return document.getElementById(id); };
  if (!el('thrReason')) return;
  var num = function (id) { var node = el(id); if (!node || String(node.value).trim() === '') return null; var v = Number(node.value); return isFinite(v) ? v : NaN; };
  var reason = String(el('thrReason').value || '').trim();
  if (!reason) { showToast(t('请写明这组门槛的依据（写入审计，事后可复核）'), 'warning'); el('thrReason').focus(); return; }
  var input = {
    reason: reason,
    min_effective_samples: num('thrMinSamples'),
    min_independent_batches: num('thrMinBatches'),
    min_time_span_days: num('thrMinDays'),
    min_raw_material_domains: num('thrMinRaw'),
    min_operating_domains: num('thrMinOps'),
  };
  var dims = draft.dims || {};
  if (dims.perTargetLabels) {
    var targets = (draft.targets || []).filter(function (_, i) { var box = el('thrTarget' + i); return box && box.checked; });
    if (!targets.length) { showToast(t('请至少勾选一个预测目标'), 'warning'); return; }
    input.target_fields = targets;
    input.min_verified_labels_per_target = num('thrMinLabels');
    var tol = {};
    (draft.targets || []).forEach(function (code, i) { if (targets.indexOf(code) >= 0) tol[code] = num('thrTol' + i); });
    input.engineering_tolerance_by_target = tol;
  }
  if (dims.oodRate) input.max_ood_rate = num('thrMaxOod');
  if ((capability || 'model_qualification') === 'model_qualification') {
    var coverage = num('thrMinCoverage');
    if (coverage != null) input.min_interval_coverage = coverage;
  }
  // 数字项在前端先挡一遍明显的空 / 非法，给中文提示；阈值的业务判定仍以服务端为准
  var bad = Object.keys(input).filter(function (k) { var v = input[k]; return typeof v === 'number' && (!isFinite(v) || v < 0) || v === null; });
  var tolBad = input.engineering_tolerance_by_target && Object.keys(input.engineering_tolerance_by_target).some(function (k) { var v = input.engineering_tolerance_by_target[k]; return v == null || !isFinite(v) || v <= 0; });
  if (bad.length || tolBad) { showToast(t('请把带 * 的数字项填完整（必须是大于等于 0 的数字，工程容差须大于 0）'), 'warning'); return; }
  var res = await withCapability('model.qualification.assess', t('冻结 readiness 门槛会成为资格判定的唯一依据，请二次验证'), function(token) {
    return window.api.modelQualification.freezeThresholds(Object.assign({}, input, {
      modelId: parseInt(modelId, 10),
      // V6.7 J69：把能力键一并送上（默认 model_qualification）
      capability: capability || 'model_qualification',
      capabilityToken: token,
    }));
  });
  if (!res) return;
  if (!res.ok) { showToast(gwApiErr(res, t('门槛冻结失败')), 'error'); return; }
  closeModal(); showToast(t('门槛已冻结，可以发起资格评估'), 'success'); mlRefreshModelGovernance();
};
