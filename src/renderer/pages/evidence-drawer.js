/**
 * V6.0 Wave 1 · C2「统一证据抽屉」组件（E7 三层披露组件首件，供 G5c L3 抽屉复用）。
 *
 * 消费 C1 血缘只读接口（window.api.provenance.ofEntity / traceBack / traceForward），
 * 把「这条数据是哪来的、经过什么变换、谁在用它」组装成结构化证据，右侧抽屉展示。
 * 不读裸 JSON：变换参数/血缘字段一律拆成人语行（Rule 14②③）。
 *
 * 两段职责严格分离，供 Node 回归直接 require 装配函数做纯单测（本文件用 UMD 包装，
 * 同一份代码浏览器 <script> 与 Node require 共用，做法与 scaleup-dashboard-contract.js 一致）：
 *   · buildEvidenceModel(...)  —— 纯函数：把 ofEntity/traceBack/traceForward 的原始返回
 *     装配成 { empty, target, roots, ancestors, transformationSteps, descendants, consumers, truncated }。
 *   · EvidenceDrawer.open(...) —— DOM 副作用：调用 IPC → 装配 → 用 window.gwDrawer 渲染。
 *
 * 挂载 API（渲染层全局）：
 *   window.EvidenceDrawer.open({ entityType, entityId, fieldCode?, fieldName? })  → Promise<void>
 *   window.EvidenceDrawer.renderBadge({ entityType, entityId, fieldCode?, fieldName?, label? }) → string（HTML 徽标，
 *     调用方插入既有 gw-card/data-panel 容器内，点击后走 gwAction('evidence.open', ...) 打开抽屉）
 *   window.EvidenceDrawer.buildEvidenceModel(rows, traceBack, traceForward)  —— 同 buildEvidenceModel（供页面自定义渲染时复用装配结果）
 *
 * 接入点（三处，见各页面调用 renderBadge 处）：
 *   · src/renderer/pages/page-task-data-editor.js —— 工艺指标卡元信息行（entityType='task_process_metric_value'，entityId=真实行 id）
 *   · src/renderer/pages/page-decision-center.js —— 规则检验违规表（entityType='task_field'，entityId=`${taskId}::${field_code}`）
 *   · src/renderer/pages/page-economics-center.js —— 成本分项表（entityType='task_field'，entityId=`${taskId}::${field_code}`）
 *   ⚠ 'task_field' 是本任务新增的复合键约定（taskId::field_code），因为经济/决策两页当前只有
 *     task_id+field_code、拿不到逐值行 id；哪天 C1 血缘写入接入这两条链路时，写入端 entityId
 *     需按此约定对齐，否则抽屉永远查不到记录（不会报错，只会走空态——静默但不阻断）。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.EvidenceDrawerModel = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /** 把血缘记录数组按 id 建索引，供变换步骤解析 from/to 展示标签用。 */
  function mapRecordsById(records) {
    var map = Object.create(null);
    (records || []).forEach(function (r) { if (r && r.id != null) map[String(r.id)] = r; });
    return map;
  }

  // 只为系统写入的 UTC 元数据补时区。采样墙钟未声明时区时按原值展示，不猜测。
  function evidenceLocalTime(value, utcMetadata) {
    var raw = value == null ? '' : String(value).trim();
    if (!raw) return '';
    function label(key) { return typeof window !== 'undefined' && typeof window.t === 'function' ? window.t(key) : key; }
    var m = /^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(raw);
    if (!m) return raw + ' (' + label('时间无效或格式未知') + ')';
    var day = new Date(m[1] + 'T00:00:00Z');
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== m[1]) return raw + ' (' + label('时间无效或格式未知') + ')';
    if (!m[6] && !utcMetadata) return raw + ' (' + label('时区未标明') + ')';
    var date = new Date(raw.replace(' ', 'T') + (m[6] ? '' : 'Z'));
    if (!Number.isFinite(date.getTime())) return raw + ' (' + label('时间无效或格式未知') + ')';
    function two(n) { return String(n).padStart(2, '0'); }
    var offset = -date.getTimezoneOffset();
    var zone = 'UTC' + (offset < 0 ? '-' : '+') + two(Math.floor(Math.abs(offset) / 60)) + ':' + two(Math.abs(offset) % 60);
    var local = date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate()) +
      ' ' + two(date.getHours()) + ':' + two(date.getMinutes()) + (m[4] ? ':' + two(date.getSeconds()) : '') + (m[5] || '');
    return local + ' (' + label('本地时间') + ' ' + zone + ')';
  }

  /** 字段编码和采样时间。 */
  function recordLabel(rec) {
    if (!rec) return null;
    var parts = [];
    if (rec.fieldCode) parts.push(rec.fieldCode);
    else parts.push(rec.entityType + ':' + rec.entityId);
    if (rec.timestamp) parts.push(evidenceLocalTime(rec.timestamp));
    return parts.join(' · ');
  }

  /** 变换参数对象 → 结构化键值行数组（禁止裸 JSON.stringify 上屏，Rule 14③）。 */
  function flattenParameters(parameters) {
    if (!parameters || typeof parameters !== 'object') return [];
    return Object.keys(parameters).map(function (k) {
      var v = parameters[k];
      var text;
      if (v == null) text = '—';
      else if (typeof v === 'object') text = Object.keys(v).map(function (kk) { return kk + '=' + v[kk]; }).join('，');
      else text = String(v);
      return { key: k, value: text };
    });
  }

  /** 单条变换边 → 展示用描述（人语 from/to 标签 + 结构化参数行）。 */
  function describeTransformation(tr, recordsById) {
    var from = recordsById[String(tr.inputLineageId)];
    var to = recordsById[String(tr.outputLineageId)];
    return {
      id: tr.id,
      transformationType: tr.transformationType,
      formulaId: tr.formulaId,
      performedBy: tr.performedBy,
      performedAt: tr.performedAt,
      fromLabel: recordLabel(from) || tr.inputLineageId,
      toLabel: recordLabel(to) || tr.outputLineageId,
      parameterRows: flattenParameters(tr.parameters),
    };
  }

  /** 消费记录去重（同一 lineageId 被多次 recordConsumption 记录同一 consumer 时合并）。 */
  function dedupeConsumers(consumers) {
    var seen = {};
    var out = [];
    (consumers || []).forEach(function (c) {
      var key = c.consumerType + ':' + c.consumerId + ':' + c.lineageId;
      if (seen[key]) return;
      seen[key] = true;
      out.push(c);
    });
    return out;
  }

  /**
   * 纯函数：把 ofEntity 结果 + traceBack + traceForward 装配成抽屉可直接渲染的模型。
   * @param {Array} rows          window.api.provenance.ofEntity 的返回（该实体的全部血缘行）
   * @param {Object|null} traceBack     traceBack(targetLineageId) 的返回（可为 null：无血缘行时不会调用）
   * @param {Object|null} traceForward  traceForward(targetLineageId) 的返回
   * @returns {Object}
   */
  function buildEvidenceModel(rows, traceBack, traceForward) {
    if (!rows || !rows.length) {
      return { empty: true, target: null, roots: [], ancestors: [], transformationSteps: [], descendants: [], consumers: [], truncatedBack: false, truncatedForward: false };
    }
    // 同一实体可能有多行（历史版本），取最新一行（created_at/id 序，ofEntity 已按 created_at ASC 排序）作为当前目标。
    var target = (traceBack && traceBack.target) || rows[rows.length - 1];
    var ancestors = (traceBack && traceBack.ancestors) || [];
    var roots = (traceBack && traceBack.roots) || [];
    var descendants = (traceForward && traceForward.descendants) || [];
    var allRecordsForLabels = [target].concat(ancestors, descendants);
    var recordsById = mapRecordsById(allRecordsForLabels);

    var seen = new Set();
    var transformationSteps = []
      .concat((traceBack && traceBack.transformations) || [])
      .concat((traceForward && traceForward.transformations) || [])
      .filter(function (tr) {
        if (!tr || typeof tr !== 'object') return false;
        // 主进程按输入边签发字符串 ID；无 ID 或畸形身份不能证明是同一次变换。
        if (typeof tr.id !== 'string' || !tr.id || tr.id.trim() !== tr.id) return true;
        if (seen.has(tr.id)) return false;
        seen.add(tr.id);
        return true;
      })
      .map(function (tr) { return describeTransformation(tr, recordsById); });

    return {
      empty: false,
      target: target,
      roots: roots,
      ancestors: ancestors,
      transformationSteps: transformationSteps,
      descendants: descendants,
      consumers: dedupeConsumers((traceForward && traceForward.consumers) || []),
      truncatedBack: !!(traceBack && traceBack.truncated),
      truncatedForward: !!(traceForward && traceForward.truncated),
    };
  }

  return {
    mapRecordsById: mapRecordsById,
    recordLabel: recordLabel,
    evidenceLocalTime: evidenceLocalTime,
    flattenParameters: flattenParameters,
    describeTransformation: describeTransformation,
    dedupeConsumers: dedupeConsumers,
    buildEvidenceModel: buildEvidenceModel,
  };
});

// ── DOM 渲染层：仅在浏览器环境挂载（Node 回归只 require 上面的纯函数模块）──────
(function () {
  if (typeof window === 'undefined') return;

  var Model = window.EvidenceDrawerModel;

  function _t(key, params) { return (typeof window.t === 'function') ? window.t(key, params) : key; }
  function _esc(s) { return (typeof window.escapeHtml === 'function') ? window.escapeHtml(String(s == null ? '' : s)) : String(s == null ? '' : s); }
  function _icon(n, o) { return (typeof window.icon === 'function') ? window.icon(n, o) : ''; }
  function _fmtQty(fieldCode, value) {
    if (typeof window.formatQuantity === 'function') return window.formatQuantity(fieldCode, value);
    return value == null ? '—' : String(value);
  }
  function _fieldHuman(fieldCode) {
    if (!fieldCode) return '';
    if (typeof window.fieldText === 'function') { try { return window.fieldText(fieldCode); } catch (e) { /* ignore */ } }
    return fieldCode;
  }
  function _badges(point) {
    return (window.dataPointBadges && typeof window.dataPointBadges.renderDataPointBadges === 'function')
      ? window.dataPointBadges.renderDataPointBadges(point) : '';
  }

  // ── 各分区渲染（结构化行，非裸 JSON）──────────────────────────────────────

  function _kvRow(label, valueHtml) {
    if (valueHtml == null || valueHtml === '') return '';
    return '<div class="ev-kv-row" style="display:flex;gap:8px;padding:3px 0;font-size:calc(12px * var(--font-scale))">' +
      '<span style="color:var(--text-muted);min-width:88px;flex-shrink:0">' + _esc(label) + '</span>' +
      '<span style="color:var(--text-primary);word-break:break-all">' + valueHtml + '</span>' +
    '</div>';
  }

  function _sectionTitle(iconName, text) {
    return '<div style="display:flex;align-items:center;gap:6px;font-size:calc(11px * var(--font-scale));font-weight:600;' +
      'color:var(--text-secondary);text-transform:uppercase;letter-spacing:.5px;margin:14px 0 6px">' +
      _icon(iconName, { size: 13 }) + _esc(text) + '</div>';
  }

  function _renderTargetCard(target) {
    var fieldName = _fieldHuman(target.fieldCode) || target.fieldCode || target.entityType;
    var valueText = _fmtQty(target.fieldCode, (target.value != null ? target.value : target.originalValue));
    return '<div class="gw-card" style="padding:12px">' +
      '<div style="font-size:calc(13px * var(--font-scale));font-weight:600;color:var(--text-primary);margin-bottom:4px" title="' + _esc(target.fieldCode || '') + '">' +
        _esc(fieldName) + (target.unit ? ' <span style="color:var(--text-muted);font-weight:400">(' + _esc(target.unit) + ')</span>' : '') +
      '</div>' +
      '<div style="margin-bottom:6px">' + _badges({
        valueKind: target.valueKind, acquisitionSource: target.acquisitionSource,
        verificationStatus: target.verificationStatus, qualityGrade: target.qualityGrade,
      }) + '</div>' +
      _kvRow(_t('当前值'), '<span class="mono-num">' + _esc(valueText) + '</span>') +
      _kvRow(_t('数据时间'), target.timestamp ? _esc(Model.evidenceLocalTime(target.timestamp)) : null) +
      _kvRow(_t('批次'), target.batchId ? _esc(target.batchId) : null) +
      _kvRow(_t('粒度'), target.granularity ? _esc(target.granularity === 'AGGREGATE' ? _t('聚合级（同批次同字段合计 {n} 点）', { n: target.pointCount }) : _t('逐值级')) : null) +
    '</div>';
  }

  function _renderCurrentValueReview(model, currentValues) {
    if (!model || model.empty || !model.target) return '';
    var target = model.target;
    var locator = null;
    try { locator = JSON.parse(String(target.sourceLocator || '')); } catch (e) { /* non-JSON legacy locator */ }
    var column = locator && (locator.value_column || locator.target_column || locator.column);
    var hasCurrent = column != null && Object.prototype.hasOwnProperty.call(currentValues || {}, String(column));
    var currentValue = hasCurrent ? currentValues[String(column)] : undefined;
    var lineageValue = target.value != null ? target.value : target.originalValue;
    var mismatch = hasCurrent && String(currentValue == null ? '' : currentValue).trim()
      !== String(lineageValue == null ? '' : lineageValue).trim();
    var manualEdit = target.acquisitionSource === 'MANUAL' && model.ancestors && model.ancestors.length > 0;
    if (!manualEdit && !mismatch) return '';
    var title = manualEdit ? _t('已手工修改') : _t('当前值与血缘不一致');
    var details = [];
    if (hasCurrent) details.push(_t('当前字段') + ' ' + String(column));
    if (mismatch) details.push(_t('当前值') + ' ' + String(currentValue == null ? _t('空') : currentValue)
      + '；' + _t('血缘记录值') + ' ' + String(lineageValue == null ? _t('空') : lineageValue));
    if (manualEdit) details.push(_t('原文件或批次来源仍保留在下方变换链中'));
    return '<div class="gw-card" style="padding:9px 11px;margin-bottom:8px;border-left:3px solid var(--color-status-warning,#f59e0b)" role="status">' +
      '<strong>' + _esc(title) + '</strong>' +
      (details.length ? '<div style="margin-top:4px;color:var(--text-secondary);font-size:calc(11px * var(--font-scale))">' + _esc(details.join(' · ')) + '</div>' : '') +
      '</div>';
  }

  function _renderOriginSection(model) {
    var target = model.target;
    var rows = '';
    rows += _kvRow(_t('业务来源系统'), target.sourceSystem ? _esc(target.sourceSystem) : _t('未记录'));
    rows += _kvRow(_t('来源位号/标签'), target.sourceTag ? _esc(target.sourceTag) : null);
    rows += _kvRow(_t('来源记录号'), target.sourceRecordId ? _esc(target.sourceRecordId) : null);
    rows += _kvRow(_t('文件校验(SHA256)'), target.sourceFileSha256 ? '<span class="mono-num" style="font-size:calc(11px * var(--font-scale))">' + _esc(target.sourceFileSha256) + '</span>' : null);
    rows += _kvRow(_t('文件导入回执'), target.importBatchId != null ? _esc(String(target.importBatchId)) : null);
    var manualUnverified = target.acquisitionSource === 'MANUAL' && target.verificationStatus === 'UNVERIFIED';
    if (manualUnverified) {
      var enteredBy = target.sourceDeclaredBy || target.verifiedBy;
      var enteredAt = target.sourceDeclaredAt || target.verifiedAt;
      rows += _kvRow(_t('录入人/时间'), (enteredBy || enteredAt) ? _esc([enteredBy, Model.evidenceLocalTime(enteredAt)].filter(Boolean).join(' · ')) : null);
    } else {
      rows += _kvRow(_t('申报人/时间'), (target.sourceDeclaredBy || target.sourceDeclaredAt) ? _esc([target.sourceDeclaredBy, Model.evidenceLocalTime(target.sourceDeclaredAt)].filter(Boolean).join(' · ')) : null);
    }
    if (target.sourceLocator) {
      var locator = null;
      try { locator = JSON.parse(String(target.sourceLocator)); } catch (e) { /* 历史来源可能是纯文本定位符 */ }
      if (locator && typeof locator === 'object' && !Array.isArray(locator)) {
        var locatorLabels = {
          file_name: _t('文件名'), worksheet: _t('工作表'), row: _t('行'),
          source_column: _t('来源列'), cell: _t('单元格'), target_table: _t('目标表'),
          target_row_id: _t('目标行'), target_column: _t('目标字段'),
          source_unit: _t('来源单位'), target_unit: _t('任务单位'),
          window_id: _t('时间窗'), window_start: _t('窗起点'), window_end: _t('窗终点'),
        };
        Object.keys(locatorLabels).forEach(function (key) {
          if (locator[key] != null && locator[key] !== '') rows += _kvRow(locatorLabels[key], _esc(key === 'window_start' || key === 'window_end' ? Model.evidenceLocalTime(locator[key]) : String(locator[key])));
        });
        if (locator.unit_conversion && typeof locator.unit_conversion === 'object') {
          var conversion = locator.unit_conversion;
          var fromTo = (conversion.from != null ? conversion.from : locator.source_unit) + ' → ' +
            (conversion.to != null ? conversion.to : locator.target_unit);
          var converted = conversion.output_value != null ? ' = ' + conversion.output_value
            : (conversion.value != null ? ' = ' + conversion.value : '');
          rows += _kvRow(_t('单位换算'), _esc(fromTo + converted));
        }
      } else {
        rows += _kvRow(_t('文件位置'), _esc(String(target.sourceLocator)));
      }
    }
    if (!manualUnverified) rows += _kvRow(_t('核验人/时间'), (target.verifiedBy || target.verifiedAt) ? _esc([target.verifiedBy, Model.evidenceLocalTime(target.verifiedAt)].filter(Boolean).join(' · ')) : null);
    rows += _kvRow(_t('核验说明'), target.verificationNote ? _esc(target.verificationNote) : null);

    var rootsHtml = '';
    if (model.roots && model.roots.length) {
      rootsHtml = model.roots.map(function (r) {
        return '<div class="data-panel" style="padding:6px 10px;margin-top:6px">' +
          _kvRow(_t('原始来源节点'), _esc(Model.recordLabel(r))) +
          _kvRow(_t('采集方式'), window.dataPointBadges ? _esc(window.dataPointBadges.labelAcquisitionSource(r.acquisitionSource)) : _esc(r.acquisitionSource)) +
        '</div>';
      }).join('');
    }
    return _sectionTitle('database', '原始来源') +
      '<div class="data-panel" style="padding:6px 10px">' + rows + '</div>' + rootsHtml;
  }

  function _transformLabel(raw) {
    var code = typeof raw === 'string' ? raw.trim() : '';
    switch (code.toLowerCase()) {
      case 'unit_convert': return _t('单位换算');
      case 'aggregate': return _t('数据聚合');
      case 'reconcile': return _t('数据协调');
      case 'manual_correction': return _t('人工更正');
      case 'model_predict': return _t('模型预测');
      case 'mapping_correction': return _t('字段映射更正');
      case 'window_aggregate': return _t('时间窗聚合');
      case 'historian_nearest_sample': return _t('历史最近采样');
      default: return _t('未登记变换') + (code ? ' (' + code + ')' : '');
    }
  }

  function _renderTransformSection(model) {
    if (!model.transformationSteps.length) {
      return _sectionTitle('shuffle', '变换链') +
        '<div class="data-panel" style="padding:10px;color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + _esc(_t('未记录变换步骤（原始值未经过换算/聚合/校正）')) + '</div>';
    }
    var items = model.transformationSteps.map(function (step, idx) {
      var paramsHtml = step.parameterRows.length
        ? '<div style="margin-top:4px">' + step.parameterRows.map(function (p) {
            return '<span class="gw-tag" style="margin:2px 4px 0 0;font-size:calc(11px * var(--font-scale))">' + _esc(p.key) + '=' + _esc(p.value) + '</span>';
          }).join('') + '</div>'
        : '';
      return '<div class="data-panel" style="padding:8px 10px;margin-bottom:6px">' +
        '<div style="font-size:calc(12px * var(--font-scale));font-weight:600;color:var(--text-primary)">' +
          '#' + (idx + 1) + ' ' + _esc(_transformLabel(step.transformationType)) +
        '</div>' +
        _kvRow(_t('输入 → 输出'), _esc(step.fromLabel) + ' → ' + _esc(step.toLabel)) +
        _kvRow(_t('公式'), step.formulaId ? _esc(step.formulaId) : null) +
        _kvRow(_t('操作人/时间'), (step.performedBy || step.performedAt) ? _esc([step.performedBy, Model.evidenceLocalTime(step.performedAt, true)].filter(Boolean).join(' · ')) : null) +
        paramsHtml +
      '</div>';
    }).join('');
    return _sectionTitle('shuffle', '变换链') + items +
      (model.truncatedBack ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + _esc(_t('回溯已达最大深度，链路可能被截断')) + '</div>' : '');
  }

  function _renderConsumersSection(model) {
    var consumerTypeLabels = {
      task: '任务', econ_calc: '经济核算', model_run: '模型运行',
      recommendation: '决策建议', report: '报告',
    };
    if (!model.consumers.length) {
      return _sectionTitle('link', '被谁消费') +
        '<div class="data-panel" style="padding:10px;color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + _esc(_t('暂无消费记录')) + '</div>';
    }
    var rows = model.consumers.map(function (c) {
      var typeLabel = consumerTypeLabels[c.consumerType] ? _t(consumerTypeLabels[c.consumerType]) : c.consumerType;
      return '<tr>' +
        '<td>' + _esc(typeLabel) + '</td>' +
        '<td class="mono text-xs">' + _esc(c.consumerId) + '</td>' +
        '<td>' + _esc(c.purpose || '—') + '</td>' +
        '<td class="text-xs">' + _esc(Model.evidenceLocalTime(c.createdAt, true) || '—') + '</td>' +
      '</tr>';
    }).join('');
    return _sectionTitle('link', '被谁消费') +
      '<table class="gw-table" style="width:100%;font-size:calc(12px * var(--font-scale))">' +
        '<thead><tr><th>' + _t('消费方类型') + '</th><th>' + _t('消费方 ID') + '</th><th>' + _t('用途') + '</th><th>' + _t('记录时间') + '</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table>' +
      (model.truncatedForward ? '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);margin-top:4px">' + _esc(_t('前推已达最大深度，链路可能被截断')) + '</div>' : '');
  }

  function _renderEmptyState(fieldCode, fieldName) {
    var title = fieldName || fieldCode || _t('该数据');
    return (typeof window.gwEmpty === 'function')
      ? window.gwEmpty({ icon: 'link', title: _t('暂无血缘记录'), desc: _t('{f} 尚未记录来源与变换链路，可能是历史数据或未接入血缘登记的录入渠道。', { f: title }) })
      : '<div class="gw-card">' + _esc(_t('暂无血缘记录')) + '</div>';
  }

  var pendingDrawer = null;
  /** 打开证据抽屉：拉取血缘 → 装配 → 渲染。entityType/entityId 见文件头接入点约定。 */
  async function open(opts) {
    opts = opts || {};
    var actor = typeof currentUserInfo === 'undefined' ? null : currentUserInfo;
    var page = typeof currentPage === 'undefined' ? null : currentPage;
    var ticket = {};
    if (pendingDrawer && pendingDrawer.close) pendingDrawer.close();
    pendingDrawer = ticket;
    function current() {
      if (ticket !== pendingDrawer) return false;
      if (actor !== (typeof currentUserInfo === 'undefined' ? null : currentUserInfo) ||
          page !== (typeof currentPage === 'undefined' ? null : currentPage) ||
          (handle && handle.el && handle.el.isConnected === false)) {
        if (ticket.close) ticket.close();
        return false;
      }
      return true;
    }
    var entityType = String(opts.entityType || '');
    var entityId = String(opts.entityId == null ? '' : opts.entityId);
    var fieldCode = opts.fieldCode || null;
    var fieldName = opts.fieldName || _fieldHuman(fieldCode);
    var subtitleParts = [];
    if (fieldName) subtitleParts.push(fieldName);
    if (fieldCode && fieldCode !== fieldName) subtitleParts.push(fieldCode);

    // Z1 ㊹：数值格式化依赖字段字典；未预热时 formatQuantity 返回占位「…」且不会重绘
    if (typeof window.ensureQuantityDictLoaded === 'function') { try { await window.ensureQuantityDictLoaded(); } catch (_) { /* 兜底位数生效 */ } }
    if (!current()) return;
    var handle = window.gwDrawer({
      onClose: function () { if (pendingDrawer === ticket) pendingDrawer = null; },
      title: _t('数据来源与血缘'),
      subtitle: subtitleParts.join(' · '),
      icon: 'link',
      width: '520px',
      body: '<div class="gw-card" style="padding:20px;text-align:center;color:var(--text-muted)">' + _esc(_t('加载中…')) + '</div>',
    });

    ticket.close = handle.close;
    function setBody(html) {
      if (!current()) return;
      var bodyEl = handle.el && handle.el.querySelector('.gw-drawer-body');
      if (bodyEl) bodyEl.innerHTML = html;
    }

    if (!entityType || !entityId) {
      setBody(_renderEmptyState(fieldCode, fieldName));
      return;
    }

    try {
      var rowsRes = await window.api.provenance.ofEntity(entityType, entityId);
      if (!current()) return;
      if (!rowsRes || !rowsRes.ok || !Array.isArray(rowsRes.data)) throw new Error(_t('读取失败'));
      var rows = rowsRes.data;
      if (!rows.length) { setBody(_renderEmptyState(fieldCode, fieldName)); return; }

      var targetId = rows[rows.length - 1].id;
      function checkedTrace(res) {
        if (!res || !res.ok || !res.data || !res.data.target || res.data.target.id !== targetId ||
            !Array.isArray(res.data.transformations)) throw new Error(_t('读取失败'));
        return res.data;
      }
      var tbRes = await window.api.provenance.traceBack(targetId);
      if (!current()) return;
      var traceBack = checkedTrace(tbRes);
      var tfRes = await window.api.provenance.traceForward(targetId);
      if (!current()) return;
      var traceForward = checkedTrace(tfRes);

      var model = Model.buildEvidenceModel(rows, traceBack, traceForward);
      if (model.empty) { setBody(_renderEmptyState(fieldCode, fieldName)); return; }

      setBody(
        _renderCurrentValueReview(model, opts.currentValues || {}) +
        _renderTargetCard(model.target) +
        _renderOriginSection(model) +
        _renderTransformSection(model) +
        _renderConsumersSection(model)
      );
    } catch (e) {
      setBody('<div class="gw-card" role="alert" style="color:var(--danger)">' + _esc(_t('血缘加载失败：') + _t('请稍后重试')) + '</div>');
    }
  }

  /**
   * 渲染可点击的来源徽标（供数据行旁挂载）。调用方把返回串插入 gw-card/data-panel 容器内。
   * @param {{entityType:string, entityId:string|number, fieldCode?:string, fieldName?:string, label?:string}} opts
   */
  function renderBadge(opts) {
    opts = opts || {};
    if (!opts.entityType || opts.entityId == null || opts.entityId === '') return '';
    var label = opts.label || _t('来源');
    return '<span class="gw-badge" tabindex="0" role="button" ' +
      gwAction('evidence.open', opts.entityType, String(opts.entityId), opts.fieldCode || '', opts.fieldName || '', opts.currentValues || {}) +
      ' style="cursor:pointer;display:inline-flex;align-items:center;gap:3px" title="' + _esc(_t('查看数据来源与血缘')) + '">' +
      _icon('link', { size: 10 }) + _esc(label) +
      '</span>';
  }

  /**
   * 三层披露 L3 的统一抽屉载体。调用方只传结构化模型，本模块独占抽屉渲染职责。
   */
  function openConclusion(model) {
    model = model || {};
    var disclosure = window.ThreeTierDisclosureModel || {};
    var labels = disclosure.CELL_LABELS || {};
    var technical = model.technicalEvidence || {};
    var cellRows = (model.cells || []).map(function (cell) {
      var label = labels[cell.key] || cell.key;
      return '<div class="data-panel" style="padding:9px;margin-bottom:6px"><div style="font-weight:600">' +
        _esc(label) + '：' + _esc(cell.value == null ? _t('未知') : cell.value) + '</div>' +
        '<div class="text-xs" style="color:var(--text-secondary);margin-top:3px">' +
        _esc(cell.detail || _t('该格未提供补充说明')) + '</div></div>';
    }).join('');
    var reasonRows = (technical.reasons || []).concat(technical.conditions || []).map(function (item) {
      var text = item && (item.message || item.reason || item.code)
        ? (item.message || item.reason || item.code)
        : String(item);
      return '<li>' + _esc(text) + '</li>';
    }).join('');
    var sourceButton = model.evidence
      ? '<button class="gw-btn" ' + gwAction(
          'evidence.open',
          model.evidence.entityType,
          model.evidence.entityId,
          model.evidence.fieldCode || '',
          model.evidence.fieldName || ''
        ) + '>' + _esc(_t('查看数据来源与血缘')) + '</button>'
      : '';
    // V6.8 S5-3（R25）：上下文预览不再单独成页，作为技术全文的一节——按需加载（构建六层包 + 脱敏流水线较重）
    var contextSection = (model.taskId != null && model.taskId !== '')
      ? '<div class="gw-card" data-ev-context="' + _esc(String(model.taskId)) + '" style="padding:10px;margin-top:8px">' +
          '<div style="font-weight:600;margin-bottom:4px">' + _esc(_t('脱敏上下文预览')) + '</div>' +
          '<div class="text-xs" style="color:var(--text-secondary);margin-bottom:8px">' +
            _esc(_t('核对这个任务将交给大模型的脱敏内容与逐字段脱敏级别；点击后才会构建，不会自动外发。')) + '</div>' +
          '<button class="gw-btn" ' + gwAction('evidence.loadContext', String(model.taskId)) + '>' + _esc(_t('加载脱敏上下文预览')) + '</button>' +
          '<div id="evCtxResult" style="margin-top:8px"></div>' +
        '</div>'
      : '';
    var conclusionCard = model.contextOnly ? '' :
      '<div class="gw-card" style="padding:10px;margin-bottom:8px"><strong>' +
        _esc(model.conclusion || _t('暂无结论')) + '</strong></div>';
    window.gwDrawer({
      title: _t('结论技术全文'),
      subtitle: _esc(String(technical.snapshotId || technical.status || '')),
      icon: 'file-text',
      width: '620px',
      body: conclusionCard +
        cellRows +
        (reasonRows
          ? '<div class="gw-card" style="padding:10px"><div style="font-weight:600;margin-bottom:4px">' +
            _esc(_t('判定理由与条件')) + '</div><ul>' + reasonRows + '</ul></div>'
          : '') +
        (sourceButton ? '<div style="margin-top:8px;text-align:right">' + sourceButton + '</div>' : '') +
        contextSection,
    });
  }

  /** 只按任务号打开技术全文抽屉（任务菜单 / 反馈菜单的「上下文预览」入口）：没有结论模型，只有上下文预览一节。 */
  function openTaskTechnical(taskId) {
    if (taskId == null || taskId === '') return;
    openConclusion({ contextOnly: true, taskId: taskId, cells: [], technicalEvidence: {} });
  }

  window.EvidenceDrawer = {
    open: open,
    openConclusion: openConclusion,
    openTaskTechnical: openTaskTechnical,
    renderBadge: renderBadge,
    buildEvidenceModel: Model.buildEvidenceModel,
  };

  if (typeof window.gwRegisterActions === 'function') {
    window.gwRegisterActions({
      'evidence.open': function (entityType, entityId, fieldCode, fieldName, currentValues) {
        open({ entityType: entityType, entityId: entityId, fieldCode: fieldCode || null, fieldName: fieldName || null, currentValues: currentValues || {} });
      },
      // V6.8 S5-3：技术全文抽屉里按需加载脱敏上下文预览（逻辑在 page-context-view.js）
      'evidence.loadContext': function (taskId) {
        var box = document.getElementById('evCtxResult');
        if (box && typeof window.buildContextPreviewInto === 'function') window.buildContextPreviewInto(taskId, box);
      },
    });
  }
})();
