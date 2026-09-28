/* ══════════════════════════════════════════════════════════════════════════
 * 工艺组态页 · V6.6 G1/G2：不确定性上图 与 影响传播点亮/物料流桑基化
 *
 * 从 page-process-graph.js 搬出（同 V6.4 O64-4 的补偿性重构惯例）：**函数体一字未改**，
 * 仍是全局顶层声明，随懒加载清单在主文件之前加载。搬出的原因是可维护性增量门
 * （fileLines 只降不升）——不是为了过门调基线，而是按门指的方向拆。
 *
 * 视觉契约见 docs/工艺图谱可视化增强方案.md §9（G1 冻结）与 §10（G2 底账）。
 * ══════════════════════════════════════════════════════════════════════════ */

// ── G1 · 不确定性上图（V6.6）──────────────────────────────────────────────
// 契约见 docs/工艺图谱可视化增强方案.md §9，G2 只读、不得另立一套。
//
// 红线二（动画必须有静态回退）在这里是**结构性**满足的：本段不使用任何
// animation/transition/requestAnimationFrame，区间条、四态配色、虚线边框与序号
// 全部是静态 SVG 属性。开了 prefers-reduced-motion 的机器上看到的东西一模一样。
// 红线三（CSP 禁内联）：徽标走 X6 tools 的对象化 markup，不拼任何 on* 属性。

// 六态 → 语义色令牌。OOD 是**叠加层**不是第七态，见 _pgUncertaintyVisual。
var _PG_UQ_TONE = {
  INTERVAL_NARROW:           'var(--color-success)',
  INTERVAL_WIDE:             'var(--color-warning)',
  INTERVAL_WIDER_THAN_RANGE: 'var(--color-danger)',
  POINT_ESTIMATE_ONLY:       'var(--color-text-muted)',
  NOT_NORMALIZABLE:          'var(--color-text-muted)',
  NO_PREDICTION:             'var(--color-text-muted)',
};
var _PG_UQ_STATE_LABEL = {
  INTERVAL_NARROW:           '区间窄',
  INTERVAL_WIDE:             '区间宽',
  INTERVAL_WIDER_THAN_RANGE: '区间宽于量程',
  POINT_ESTIMATE_ONLY:       '仅点估计·无区间证据',
  NOT_NORMALIZABLE:          '区间不可跨字段比较',
  NO_PREDICTION:             '本快照无该字段预测',
};
var _PG_UQ_NORMALIZATION_LABEL = {
  AVAILABLE:              '已按字段量程归一化',
  RANGE_UNAVAILABLE:      '字段字典没有量程，无法归一化',
  BLOCKED_UNIT_MISMATCH:  '区间单位与量程单位不可换算，已停用归一化',
  UNIT_UNPROVEN:          '区间单位无法证明，已停用归一化',
  NO_INTERVAL:            '没有区间',
};
var _PG_UQ_SOURCE_LABEL = {
  PREDICTION_OBSERVATION: '预测台账（快照血缘内）',
  ML_CONFORMAL:           'Conformal 区间（预测缓存）',
  ML_QUANTILE:            '分位数模型直出（无独立覆盖率证据）',
  ML_POINT_ESTIMATE:      '仅点估计（预测缓存）',
};
var _PG_UQ_OOD_LABEL = {
  IN_DOMAIN:     '在适用域内',
  NEAR_BOUNDARY: '接近适用域边界',
  OUT_OF_DOMAIN: '超出适用域',
  UNKNOWN:       '适用域未知',
};

function _pgUncertaintyRuntime(data) {
  var ctx = (data && data.uncertainty_context) || {};
  return (ctx.runtime && typeof ctx.runtime === 'object') ? ctx.runtime : {};
}

/**
 * 把一条字段级不确定性折算成静态视觉参数。
 *
 * OOD 只在**该字段真有预测**时叠加（ood_applies），且 OUT_OF_DOMAIN / NEAR_BOUNDARY
 * 一律不给绿色——哪怕区间很窄。区间窄只说明模型自认为有把握，不说明这个工况在
 * 它见过的范围里。
 */
function _pgUncertaintyVisual(u, runtime) {
  var state = (u && u.state) || 'NO_PREDICTION';
  var ood = (u && u.ood_applies) ? String((runtime && runtime.ood_status) || 'UNKNOWN') : null;
  var oodDegraded = ood === 'OUT_OF_DOMAIN' || ood === 'NEAR_BOUNDARY';
  var tone = _PG_UQ_TONE[state] || 'var(--color-text-muted)';
  if (oodDegraded) tone = ood === 'OUT_OF_DOMAIN' ? 'var(--color-danger)' : 'var(--color-warning)';
  var ratio = null;
  if (state === 'INTERVAL_NARROW' || state === 'INTERVAL_WIDE' || state === 'INTERVAL_WIDER_THAN_RANGE') {
    var n = Number(u.normalized_width);
    ratio = isFinite(n) ? Math.max(0.02, Math.min(1, n)) : null;   // 只夹视觉宽度，数值原样展示
  }
  return {
    state: state,
    tone: tone,
    ratio: ratio,
    ood: ood,
    // 虚线边框同时表达"超适用域"和"区间不可比"——两者都是"别照着这个数下结论"。
    dashed: oodDegraded || state === 'NOT_NORMALIZABLE' || state === 'POINT_ESTIMATE_ONLY',
    stateLabel: t(_PG_UQ_STATE_LABEL[state] || '未知'),
    oodLabel: ood ? t(_PG_UQ_OOD_LABEL[ood] || '适用域未知') : '',
  };
}

/** 归一化宽度的人语百分比。刻意不用 toFixed 字面量（设计门 #17）。 */
function _pgUncertaintyPercentText(u) {
  var n = u == null ? null : Number(u.normalized_width);
  if (n == null || !isFinite(n)) return t('不可用');
  return String(Math.round(n * 1000) / 10) + '%';
}

function _pgUncertaintyIntervalText(u, slot) {
  if (!u || u.interval_low == null || u.interval_high == null) return t('无区间');
  return _pgFormatOverlayQuantity(slot, u.interval_low) + ' ~ ' + _pgFormatOverlayQuantity(slot, u.interval_high);
}

/** 节点标签追加的一行不确定性人语。静态文本，是红线二的兜底形态。 */
function _pgUncertaintyLabelLine(u, slot, runtime) {
  if (!u) return '';
  var visual = _pgUncertaintyVisual(u, runtime);
  if (u.state === 'NO_PREDICTION') return '\n' + t('预测：不可用');
  if (u.state === 'POINT_ESTIMATE_ONLY') {
    return '\n' + t('预测 {value}（无区间）', { value: _pgFormatOverlayQuantity(slot, u.predicted_value) });
  }
  var suffix = visual.ood && visual.ood !== 'IN_DOMAIN' ? ' · ' + visual.oodLabel : '';
  if (u.state === 'NOT_NORMALIZABLE') {
    return '\n' + t('区间 {range}（不可跨字段比较）', { range: _pgUncertaintyIntervalText(u, slot) }) + suffix;
  }
  return '\n' + t('区间 {range} · 量程占比 {ratio}', {
    range: _pgUncertaintyIntervalText(u, slot), ratio: _pgUncertaintyPercentText(u),
  }) + suffix;
}

function _pgClearUncertaintyBadges() {
  if (!_pgGraph) return;
  _pgGraph.getNodes().forEach(function (node) {
    try { node.removeTools(); } catch (e) { /* 该节点本来就没挂徽标：清理是幂等的，不算失败 */ }
  });
}

/**
 * 主指标的不确定性徽标：静态 SVG 轨道 + 填充条，挂在节点下方。
 * 用 X6 node tools 而不是改节点 markup / 尺寸 / 坐标——方案 §4 明确"不动节点位置"。
 */
function _pgApplyUncertaintyBadges(data) {
  if (!_pgGraph) return 0;
  var runtime = _pgUncertaintyRuntime(data);
  var applied = 0;
  (Array.isArray(data && data.nodes) ? data.nodes : []).forEach(function (n) {
    var cell = _pgGraph.getCellById(n.node_id);
    if (!cell || typeof cell.addTools !== 'function') return;
    var slot = _pgPrimaryMetricSlot(n);
    var u = slot && slot.uncertainty;
    if (!u) return;
    var visual = _pgUncertaintyVisual(u, runtime);
    var trackWidth = 44;
    var markup = [{
      tagName: 'rect', selector: 'uqTrack',
      attrs: {
        x: 0, y: 0, width: trackWidth, height: 5, rx: 2, ry: 2,
        fill: 'var(--color-bg-elevated)', stroke: 'var(--color-border-subtle)', strokeWidth: 0.5,
      },
    }];
    if (visual.ratio != null) {
      markup.push({
        tagName: 'rect', selector: 'uqFill',
        attrs: {
          x: 0, y: 0, width: Math.max(2, Math.round(trackWidth * visual.ratio)), height: 5, rx: 2, ry: 2,
          fill: visual.tone,
          // 区间越宽越淡：宽度和饱和度同向表达同一件事，不制造第二套语义。
          fillOpacity: visual.state === 'INTERVAL_NARROW' ? 1 : 0.55,
          stroke: visual.tone, strokeWidth: 0.5,
          strokeDasharray: visual.dashed ? '2 2' : null,
        },
      });
    } else {
      // 无区间/不可比：**不画条**。画一条空轨道加叉号，避免"看起来有个很窄的区间"。
      markup.push({
        tagName: 'path', selector: 'uqNone',
        attrs: {
          d: 'M2 0.5 L' + (trackWidth - 2) + ' 4.5 M' + (trackWidth - 2) + ' 0.5 L2 4.5',
          stroke: visual.tone, strokeWidth: 1, fill: 'none',
        },
      });
    }
    if (visual.dashed) {
      markup.push({
        tagName: 'rect', selector: 'uqFlag',
        attrs: {
          x: -0.75, y: -0.75, width: trackWidth + 1.5, height: 6.5, rx: 2.5, ry: 2.5,
          fill: 'none', stroke: visual.tone, strokeWidth: 0.75, strokeDasharray: '3 2',
        },
      });
    }
    try {
      cell.removeTools();
      cell.addTools({
        name: 'button',
        args: { markup: markup, x: '50%', y: '100%', offset: { x: -trackWidth / 2, y: 8 } },
      });
      applied += 1;
    } catch (e) { /* 徽标失败不影响标签兜底形态 */ }
  });
  return applied;
}

/** 图例：把六态、OOD 叠加与归一化口径当场讲清楚，不让颜色靠猜。 */
function _pgUncertaintyLegendHtml() {
  var items = [
    ['INTERVAL_NARROW', '实心条，越短越确定'],
    ['INTERVAL_WIDE', '条变宽变淡'],
    ['INTERVAL_WIDER_THAN_RANGE', '条占满并标红'],
    ['POINT_ESTIMATE_ONLY', '不画条，只给点估计'],
    ['NOT_NORMALIZABLE', '不画条，虚线框'],
    ['NO_PREDICTION', '灰显'],
  ];
  return '<div style="display:flex;flex-wrap:wrap;gap:10px;margin:6px 0;font-size:calc(10px * var(--font-scale))">' +
    items.map(function (item) {
      return '<span style="display:inline-flex;align-items:center;gap:4px">' +
        '<span style="width:14px;height:5px;border-radius:2px;background:' + escapeHtml(_PG_UQ_TONE[item[0]]) + '"></span>' +
        escapeHtml(t(_PG_UQ_STATE_LABEL[item[0]])) + '：' + escapeHtml(t(item[1])) + '</span>';
    }).join('') +
    '<span>' + escapeHtml(t('虚线框＝超适用域或区间不可比，不得照数下结论')) + '</span>' +
    '</div>';
}

function _pgUncertaintyPanelHtml(data) {
  var ctx = (data && data.uncertainty_context) || {};
  var runtime = _pgUncertaintyRuntime(data);
  var qualification = ctx.model_qualification || null;
  var rows = [];
  (Array.isArray(data && data.nodes) ? data.nodes : []).forEach(function (node) {
    (Array.isArray(node.metric_slots) ? node.metric_slots : []).forEach(function (slot) {
      var u = slot && slot.uncertainty;
      if (!u || u.state === 'NO_PREDICTION') return;
      rows.push({ node: node, slot: slot, u: u });
    });
  });
  var body = rows.slice(0, 24).map(function (row) {
    var visual = _pgUncertaintyVisual(row.u, runtime);
    return '<tr>' +
      '<td>' + escapeHtml(String(row.node.display_name || row.node.node_id)) + '</td>' +
      '<td>' + escapeHtml(String(row.slot.field_name || row.slot.field_code)) + '</td>' +
      '<td>' + escapeHtml(_pgFormatOverlayQuantity(row.slot, row.u.predicted_value)) + '</td>' +
      '<td>' + escapeHtml(_pgUncertaintyIntervalText(row.u, row.slot)) + '</td>' +
      '<td>' + escapeHtml(_pgUncertaintyPercentText(row.u)) + '</td>' +
      '<td style="color:' + escapeHtml(visual.tone) + '">' + escapeHtml(visual.stateLabel) + '</td>' +
      '<td>' + escapeHtml(t(_PG_UQ_SOURCE_LABEL[row.u.interval_source] || '未知')) + '</td>' +
      '<td>' + escapeHtml(t(_PG_UQ_NORMALIZATION_LABEL[row.u.normalization_status] || '未知')) + '</td>' +
      '<td>' + escapeHtml(row.u.lineage === 'SNAPSHOT_LINEAGE_PINNED' ? t('快照已钉定') : t('仅任务范围，未被快照钉定')) + '</td>' +
      '</tr>';
  }).join('');

  // 运行级说明：OOD 与拒答是"这一次预测"的属性，写在表头之上，不逐字段重复暗示。
  var runtimeLine = runtime.status === 'AVAILABLE'
    ? t('本次预测：{ood} · 模型 {model} · 算于 {at}', {
        ood: t(_PG_UQ_OOD_LABEL[String(runtime.ood_status || 'UNKNOWN')] || '适用域未知'),
        model: String(runtime.model_version || t('未知')),
        at: String(runtime.computed_at || t('未知')),
      })
    : t('本快照对应任务没有 ML 预测记录；不确定性一律显示为不可用，不臆造点估计。');
  var lineageLine = runtime.lineage === 'PREDICTION_AFTER_SNAPSHOT'
    ? '<div style="color:var(--color-status-warning)">' + escapeHtml(t('预测缓存晚于本快照，它描述的不是快照冻结时的那次预测。')) + '</div>'
    : '';
  var qualificationLine = qualification
    ? '<div>' + escapeHtml(t('快照内的模型资格 OOD 率 {rate}（阈值 {max}）——这是资格期统计量，不是本工况判定。', {
        rate: qualification.observed_ood_rate == null ? t('不可用') : String(qualification.observed_ood_rate),
        max: qualification.max_ood_rate == null ? t('不可用') : String(qualification.max_ood_rate),
      })) + '</div>'
    : '';

  return '<div style="font-weight:600;margin:10px 0 4px">' + escapeHtml(t('预测不确定性（附注层）')) + '</div>' +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary);line-height:1.7">' +
    escapeHtml(runtimeLine) + lineageLine + qualificationLine +
    '<div>' + escapeHtml(t('区间宽度已除以该字段量程后才可跨字段比较；窄/宽只是视觉分档，不是覆盖率保证。')) + '</div>' +
    '</div>' +
    _pgUncertaintyLegendHtml() +
    '<div class="table-wrapper"><table class="gw-table"><thead><tr>' +
    '<th>' + escapeHtml(t('节点')) + '</th><th>' + escapeHtml(t('字段')) + '</th><th>' + escapeHtml(t('预测值')) + '</th>' +
    '<th>' + escapeHtml(t('区间')) + '</th><th>' + escapeHtml(t('量程占比')) + '</th><th>' + escapeHtml(t('状态')) + '</th>' +
    '<th>' + escapeHtml(t('区间来源')) + '</th><th>' + escapeHtml(t('归一化')) + '</th><th>' + escapeHtml(t('血缘')) + '</th>' +
    '</tr></thead><tbody>' +
    (body || '<tr><td colspan="9">' + escapeHtml(t('本快照没有任何字段级预测；图上全部测点按「不可用」灰显。')) + '</td></tr>') +
    '</tbody></table></div>';
}

// ── G2 · 影响传播点亮与物料流桑基化（V6.6）──────────────────────────────
// 契约见 docs/工艺图谱可视化增强方案.md §9（G1 冻结，本段只读不改）。
//
// 红线一：`claim_level` 决定视觉权重与措辞。**活动库实测：根因路径回来的
//   evidence_links 全是 PHYSICAL_FLOW/STRUCTURAL，causal/statistical/SHAP 全为 0**，
//   并带 blocked_reason `RCA_CAUSAL_EVIDENCE_UNAVAILABLE`。所以图上必须写
//   「物理流向，不是因果」——不写就等于把拓扑当因果画。
// 红线二：本段与 G1 同构，**零动画**。传播顺序靠**静态序号徽标**表达，
//   不靠流水灯；开了 prefers-reduced-motion 的机器上看到的东西一模一样。
// 红线三：徽标走 X6 tools 的对象化 markup，不拼任何 on* 属性。

// claim_level → 视觉权重。**未验证的关联一律虚线**，不得与已验证同权重。
var _PG_RCA_CLAIM_STYLE = {
  VALIDATED:  { tone: 'var(--color-status-info)',    dash: null,    width: 3.5, label: '已验证因果' },
  INFERRED:   { tone: 'var(--color-warning)',        dash: '5 3',   width: 2.5, label: '模型推断·未验证' },
  RELATED:    { tone: 'var(--color-warning)',        dash: '3 3',   width: 2,   label: '仅关联·未验证' },
  OBSERVED:   { tone: 'var(--color-text-secondary)', dash: '2 2',   width: 2,   label: '事件观察' },
  STRUCTURAL: { tone: 'var(--color-text-secondary)', dash: null,    width: 2.5, label: '物理流向·不是因果' },
};
var _PG_RCA_EVIDENCE_LABEL = {
  PHYSICAL_FLOW: '物料/能量流向',
  CONTROL_RELATION: '控制回路关系',
  MECHANISM_ASSERTION: '机理断言',
  STATISTICAL_ASSOCIATION: '统计关联',
  CAUSAL_HYPOTHESIS: '因果假设·待验证',
  CAUSAL_VALIDATED: '因果·已验证',
  EVENT_OBSERVATION: '事件观察',
  MODEL_ATTRIBUTION: 'SHAP 模型归因',
};

var _pgRcaHighlightedEdgeIds = [];
var _pgRcaHighlightedNodeIds = [];

function _pgRcaClaimStyle(claimLevel) {
  return _PG_RCA_CLAIM_STYLE[String(claimLevel || '')] || _PG_RCA_CLAIM_STYLE.STRUCTURAL;
}

/** 时滞：null 且带 I4 策略缺失阻断时说清原因，**不得显示成 0**。 */
function _pgRcaLagText(link, blockedCodes) {
  if (link && link.lag_seconds != null) return String(link.lag_seconds) + ' s';
  var codes = Array.isArray(blockedCodes) ? blockedCodes : [];
  if (codes.indexOf('I4_LAG_POLICY_MISSING') >= 0) return t('滞后不可用（缺 I4 时滞策略）');
  return t('滞后未声明');
}

/**
 * field → node 落图普查（方案 §3.2 / §9.6）。
 *
 * DAG/因果证据是 field_code 级的，图谱节点是 node 级的，映射靠
 * cp_graph_node_metrics，是**多对一**。本函数：
 *  · 逐条展开，同一节点上的多个 field **各自成行**，不合并；
 *  · 两端都能落到节点的才算「可上图」；
 *  · 落不了的**显式成清单**，不静默丢弃。
 *
 * 纯函数，无 DOM 依赖——门里直接执行它做行为断言，不靠正则看一眼。
 */
function _pgRcaMappingCensus(rcaData, overlayData) {
  var fieldToNodes = {};
  var nodes = overlayData && Array.isArray(overlayData.nodes) ? overlayData.nodes : [];
  for (var i = 0; i < nodes.length; i += 1) {
    var slots = Array.isArray(nodes[i].metric_slots) ? nodes[i].metric_slots : [];
    for (var j = 0; j < slots.length; j += 1) {
      var code = slots[j] && slots[j].field_code;
      if (!code) continue;
      if (!fieldToNodes[code]) fieldToNodes[code] = [];
      if (fieldToNodes[code].indexOf(nodes[i].node_id) < 0) fieldToNodes[code].push(nodes[i].node_id);
    }
  }
  var nodeIds = {};
  for (var k = 0; k < nodes.length; k += 1) nodeIds[nodes[k].node_id] = true;

  var resolve = function (ref) {
    var key = String(ref == null ? '' : ref);
    if (nodeIds[key]) return { kind: 'NODE', node_ids: [key] };
    if (fieldToNodes[key]) return { kind: 'FIELD', node_ids: fieldToNodes[key].slice() };
    return { kind: 'UNMAPPED', node_ids: [] };
  };

  var buckets = [
    ['causal_evidence', rcaData && rcaData.causal_evidence],
    ['statistical_evidence', rcaData && rcaData.statistical_evidence],
    ['mechanism_evidence', rcaData && rcaData.mechanism_evidence],
  ];
  var mapped = [];
  var unmapped = [];
  for (var b = 0; b < buckets.length; b += 1) {
    var bucketName = buckets[b][0];
    var list = Array.isArray(buckets[b][1]) ? buckets[b][1] : [];
    for (var n = 0; n < list.length; n += 1) {
      var link = list[n];
      var from = resolve(link.from_ref);
      var to = resolve(link.to_ref);
      var row = {
        bucket: bucketName,
        link_id: String(link.link_id || ''),
        from_ref: String(link.from_ref == null ? '' : link.from_ref),
        to_ref: String(link.to_ref == null ? '' : link.to_ref),
        from_kind: from.kind, to_kind: to.kind,
        from_node_ids: from.node_ids, to_node_ids: to.node_ids,
        claim_level: String(link.claim_level || ''),
        evidence_type: String(link.evidence_type || ''),
      };
      if (from.kind !== 'UNMAPPED' && to.kind !== 'UNMAPPED') {
        row.reason = null;
        mapped.push(row);
      } else {
        // 只有一端落图也算未落图——单端画不成一条边，硬画就是编一个终点。
        row.reason = from.kind === 'UNMAPPED' && to.kind === 'UNMAPPED'
          ? 'BOTH_ENDS_UNMAPPED'
          : (from.kind === 'UNMAPPED' ? 'FROM_END_UNMAPPED' : 'TO_END_UNMAPPED');
        unmapped.push(row);
      }
    }
  }
  // SHAP 归因是单端的 field 级证据：能落到节点就挂在那个节点上，落不了同样进清单。
  var attributions = rcaData && Array.isArray(rcaData.model_attributions) ? rcaData.model_attributions : [];
  var attributionRows = [];
  for (var a = 0; a < attributions.length; a += 1) {
    var target = resolve(attributions[a].feature_ref);
    attributionRows.push({
      feature_ref: String(attributions[a].feature_ref == null ? '' : attributions[a].feature_ref),
      kind: target.kind, node_ids: target.node_ids,
      claim_level: String(attributions[a].claim_level || ''),
    });
    if (target.kind === 'UNMAPPED') {
      unmapped.push({
        bucket: 'model_attributions', link_id: String(attributions[a].source_ref || ''),
        from_ref: String(attributions[a].feature_ref == null ? '' : attributions[a].feature_ref), to_ref: '',
        from_kind: 'UNMAPPED', to_kind: 'UNMAPPED', from_node_ids: [], to_node_ids: [],
        claim_level: String(attributions[a].claim_level || ''), evidence_type: 'MODEL_ATTRIBUTION',
        reason: 'FEATURE_UNMAPPED',
      });
    }
  }
  return {
    field_to_node_count: Object.keys(fieldToNodes).length,
    mapped: mapped,
    unmapped: unmapped,
    attributions: attributionRows,
    mapped_count: mapped.length,
    unmapped_count: unmapped.length,
  };
}

/**
 * 桑基带宽度（方向③）。
 *
 * **同一把尺子只能量同一个量类。** 边的流量来自各自的 linked_flow_field_code，
 * 单位与 quantity_kind 可能不同；把它们除以同一个 maxFlow 就是 G1 §9.2 禁的
 * 跨量纲比较。所以按 (quantity_kind, unit) 分组各自归一化；分不出组的失效关闭。
 *
 * 纯函数，门里直接执行。
 */
function _pgSankeyEdgeScales(edges) {
  var list = Array.isArray(edges) ? edges : [];
  var groups = {};
  var unbound = [];
  var unscaled = [];
  for (var i = 0; i < list.length; i += 1) {
    var edge = list[i];
    if (!edge || !edge.flow_field_code) { unbound.push(String(edge && edge.edge_id || '')); continue; }
    var value = Number(edge.flow_value);
    if (edge.flow_value == null || !isFinite(value)) { unscaled.push({ edge_id: String(edge.edge_id || ''), reason: 'FLOW_VALUE_UNAVAILABLE' }); continue; }
    var unit = edge.flow_unit == null ? '' : String(edge.flow_unit).trim().toLowerCase();
    var kind = edge.flow_quantity_kind == null ? '' : String(edge.flow_quantity_kind).trim().toUpperCase();
    if (!unit || !kind || kind === 'UNKNOWN') { unscaled.push({ edge_id: String(edge.edge_id || ''), reason: 'FLOW_UNIT_UNPROVEN' }); continue; }
    var key = kind + '|' + unit;
    if (!groups[key]) groups[key] = { quantity_kind: kind, unit: unit, max: 0, edges: [] };
    groups[key].max = Math.max(groups[key].max, Math.abs(value));
    groups[key].edges.push({ edge_id: String(edge.edge_id || ''), value: value });
  }
  var widths = {};
  var scales = [];
  for (var key2 in groups) {
    if (!Object.prototype.hasOwnProperty.call(groups, key2)) continue;
    var group = groups[key2];
    if (!(group.max > 0)) {
      for (var z = 0; z < group.edges.length; z += 1) unscaled.push({ edge_id: group.edges[z].edge_id, reason: 'GROUP_MAX_NOT_POSITIVE' });
      continue;
    }
    scales.push({ quantity_kind: group.quantity_kind, unit: group.unit, max: group.max, edge_count: group.edges.length });
    for (var e = 0; e < group.edges.length; e += 1) {
      var share = Math.abs(group.edges[e].value) / group.max;
      // 桑基带：宽度严格正比于该量类内的流量占比，最细也保留可见下限。
      widths[group.edges[e].edge_id] = { width: 1 + 13 * share, share: share, scale_key: key2 };
    }
  }
  return { widths: widths, scales: scales, unbound_edge_ids: unbound, unscaled: unscaled };
}

/** 传播点亮：静态高亮 + 序号徽标。清除时复位到叠加态。 */
function _pgApplyRootCausePathHighlight(data) {
  if (!_pgGraph) return 0;
  _pgClearRootCausePathHighlight();
  var paths = data && Array.isArray(data.paths) ? data.paths : [];
  var order = {};
  var edgeStyle = {};
  for (var p = 0; p < paths.length; p += 1) {
    var nodes = Array.isArray(paths[p].nodes) ? paths[p].nodes : [];
    for (var i = 0; i < nodes.length; i += 1) {
      var ref = String(nodes[i].ref || '');
      // 序号取该节点在所有路径中最靠前的位置——传播顺序是静态可读的。
      if (!ref) continue;
      if (order[ref] == null || order[ref] > i + 1) order[ref] = i + 1;
    }
    var links = Array.isArray(paths[p].evidence_links) ? paths[p].evidence_links : [];
    for (var l = 0; l < links.length; l += 1) {
      var id = String(links[l].link_id || '').replace(/^graph:/, '');
      if (!id) continue;
      var style = _pgRcaClaimStyle(links[l].claim_level);
      var previous = edgeStyle[id];
      // 同一条边被多条路径命中时，保留声明等级最强的一档（VALIDATED > 其余）。
      if (!previous || (links[l].claim_level === 'VALIDATED' && previous.claim_level !== 'VALIDATED')) {
        edgeStyle[id] = { style: style, claim_level: String(links[l].claim_level || '') };
      }
    }
  }
  var applied = 0;
  for (var nodeId in order) {
    if (!Object.prototype.hasOwnProperty.call(order, nodeId)) continue;
    var cell = _pgGraph.getCellById(nodeId);
    if (!cell || typeof cell.addTools !== 'function') continue;
    cell.attr('body/stroke', 'var(--color-status-info)');
    cell.attr('body/strokeWidth', 3);
    try {
      cell.addTools({
        name: 'button',
        args: {
          markup: [
            { tagName: 'circle', selector: 'rcaSeqDot', attrs: { r: 8, cx: 0, cy: 0, fill: 'var(--color-status-info)', stroke: 'var(--color-bg-surface)', strokeWidth: 1 } },
            { tagName: 'text', selector: 'rcaSeqText', attrs: { x: 0, y: 3, textAnchor: 'middle', fill: 'var(--color-bg-surface)', fontSize: 9, text: String(order[nodeId]) } },
          ],
          x: '0%', y: '0%', offset: { x: -2, y: -2 },
        },
      });
    } catch (e) { /* 徽标失败不影响高亮与面板兜底 */ }
    _pgRcaHighlightedNodeIds.push(nodeId);
    applied += 1;
  }
  for (var edgeId in edgeStyle) {
    if (!Object.prototype.hasOwnProperty.call(edgeStyle, edgeId)) continue;
    var edgeCell = _pgGraph.getCellById(edgeId);
    if (!edgeCell) continue;
    var s = edgeStyle[edgeId].style;
    edgeCell.attr('line/stroke', s.tone);
    edgeCell.attr('line/strokeWidth', s.width);
    edgeCell.attr('line/strokeDasharray', s.dash);
    edgeCell.attr('line/targetMarker/fill', s.tone);
    _pgRcaHighlightedEdgeIds.push(edgeId);
  }
  return applied;
}

function _pgClearRootCausePathHighlight() {
  if (!_pgGraph) { _pgRcaHighlightedEdgeIds = []; _pgRcaHighlightedNodeIds = []; return; }
  for (var i = 0; i < _pgRcaHighlightedNodeIds.length; i += 1) {
    var cell = _pgGraph.getCellById(_pgRcaHighlightedNodeIds[i]);
    if (cell) { try { cell.removeTools(); } catch (e) { /* 同上：熄灭点亮是幂等操作，没挂过工具也算已熄灭 */ } }
  }
  _pgRcaHighlightedNodeIds = [];
  _pgRcaHighlightedEdgeIds = [];
  // 熄灭后恢复节点边框（当前选中节点保持高亮）。原由子图选择模块代劳，Z1 ㊽ 撤下子图建任务后就地恢复
  _pgGraph.getNodes().forEach(function (node) {
    var data = node.getData() || {};
    var current = node.id === _pgSelectedNodeId;
    node.attr('body/stroke', current ? 'var(--color-status-info, #3B82F6)' : (_PG_NODE_TYPE_COLORS[data.node_type] || 'var(--color-border-subtle)'));
    node.attr('body/strokeWidth', current ? 2.5 : 1.5);
  });
}

/** 桑基带上图：只改边的绘制，不动任何节点位置（方案 §4）。 */
function _pgApplySankeyEdges(overlayData) {
  if (!_pgGraph) return { applied: 0 };
  var result = _pgSankeyEdgeScales(overlayData && overlayData.edges);
  var applied = 0;
  for (var edgeId in result.widths) {
    if (!Object.prototype.hasOwnProperty.call(result.widths, edgeId)) continue;
    var cell = _pgGraph.getCellById(edgeId);
    if (!cell) continue;
    cell.attr('line/strokeWidth', result.widths[edgeId].width);
    cell.attr('line/strokeLinecap', 'butt');
    applied += 1;
  }
  result.applied = applied;
  return result;
}

/** 图例：把 claim_level 的视觉差别讲清楚（红线一要求图例必须说明这个区别）。 */
function _pgRcaLegendHtml() {
  var order = ['VALIDATED', 'INFERRED', 'RELATED', 'OBSERVED', 'STRUCTURAL'];
  return '<div style="display:flex;flex-wrap:wrap;gap:10px;margin:6px 0;font-size:calc(10px * var(--font-scale))">' +
    order.map(function (level) {
      var style = _PG_RCA_CLAIM_STYLE[level];
      return '<span style="display:inline-flex;align-items:center;gap:4px">' +
        '<span style="width:18px;height:0;border-top:' + (style.dash ? '2px dashed ' : '2px solid ') + escapeHtml(style.tone) + '"></span>' +
        escapeHtml(t(style.label)) + '</span>';
    }).join('') +
    '<span>' + escapeHtml(t('虚线＝未验证的关联或推断，视觉权重低于已验证因果，不得当作已验证结论。')) + '</span>' +
    '</div>';
}

/** 落图普查表：多对一逐条展开 + 未落图显式清单。 */
function _pgRcaMappingHtml(census) {
  var mappedRows = census.mapped.slice(0, 24).map(function (row) {
    return '<tr><td>' + escapeHtml(row.bucket) + '</td><td>' + escapeHtml(row.from_ref) + '</td><td>' + escapeHtml(row.to_ref) + '</td>' +
      '<td>' + escapeHtml(row.from_node_ids.join(' / ') + ' → ' + row.to_node_ids.join(' / ')) + '</td>' +
      '<td>' + escapeHtml(t(_PG_RCA_EVIDENCE_LABEL[row.evidence_type] || row.evidence_type)) + '</td>' +
      '<td>' + escapeHtml(t(_pgRcaClaimStyle(row.claim_level).label)) + '</td></tr>';
  }).join('');
  var unmappedRows = census.unmapped.slice(0, 24).map(function (row) {
    return '<tr><td>' + escapeHtml(row.bucket) + '</td><td>' + escapeHtml(row.from_ref) + '</td><td>' + escapeHtml(row.to_ref) + '</td>' +
      '<td>' + escapeHtml(t(_PG_RCA_UNMAPPED_REASON[row.reason] || row.reason || '未知')) + '</td></tr>';
  }).join('');
  return '<div style="font-weight:600;margin:10px 0 5px">' + escapeHtml(t('field → 节点落图普查')) + '</div>' +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary);line-height:1.7">' +
    escapeHtml(t('可上图 {mapped} 条 · 未落图 {unmapped} 条；同一节点上的多个测点逐条展开，不合并成一条。', {
      mapped: census.mapped_count, unmapped: census.unmapped_count,
    })) + '</div>' +
    '<div class="table-wrapper"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('来源')) + '</th><th>' + escapeHtml(t('起')) + '</th><th>' + escapeHtml(t('止')) + '</th><th>' + escapeHtml(t('落到节点')) + '</th><th>' + escapeHtml(t('证据类型')) + '</th><th>' + escapeHtml(t('声明等级')) + '</th></tr></thead><tbody>' +
    (mappedRows || '<tr><td colspan="6">' + escapeHtml(t('没有两端都能落到图上的证据边')) + '</td></tr>') + '</tbody></table></div>' +
    '<div style="font-weight:600;margin:8px 0 5px;color:var(--color-status-warning)">' + escapeHtml(t('未落图清单（不静默丢弃）')) + '</div>' +
    '<div class="table-wrapper"><table class="gw-table"><thead><tr><th>' + escapeHtml(t('来源')) + '</th><th>' + escapeHtml(t('起')) + '</th><th>' + escapeHtml(t('止')) + '</th><th>' + escapeHtml(t('原因')) + '</th></tr></thead><tbody>' +
    (unmappedRows || '<tr><td colspan="4">' + escapeHtml(t('没有未落图的证据边')) + '</td></tr>') + '</tbody></table></div>';
}

var _PG_RCA_UNMAPPED_REASON = {
  BOTH_ENDS_UNMAPPED: '两端都不在图上（既不是节点，也不是已绑定测点）',
  FROM_END_UNMAPPED: '起点不在图上；单端画不成一条边',
  TO_END_UNMAPPED: '终点不在图上；单端画不成一条边',
  FEATURE_UNMAPPED: '该特征没有绑定到任何图谱节点',
};

/** 桑基带说明：把"为什么没画出来"当场讲清楚，不留静默空白。 */
function _pgSankeyDeclarationHtml(sankey) {
  var unbound = sankey.unbound_edge_ids.length;
  var unscaled = sankey.unscaled.length;
  var scaleText = sankey.scales.length
    ? sankey.scales.map(function (scale) {
        return escapeHtml(scale.quantity_kind + ' / ' + scale.unit + '：' + String(scale.edge_count) + ' 条');
      }).join('；')
    : escapeHtml(t('没有任何一组可归一化的流量'));
  return '<div style="font-weight:600;margin:10px 0 5px">' + escapeHtml(t('物料流桑基带')) + '</div>' +
    '<div style="font-size:calc(10px * var(--font-scale));color:var(--color-text-secondary);line-height:1.7">' +
    '<div>' + escapeHtml(t('已按量类分尺归一化：')) + scaleText + '</div>' +
    (unbound ? '<div style="color:var(--color-status-warning)">' + escapeHtml(t('{count} 条边未绑定流量字段，桑基带不可用——这不是渲染失败，是图谱还没有把流量测点绑到边上。', { count: unbound })) + '</div>' : '') +
    (unscaled ? '<div style="color:var(--color-status-warning)">' + escapeHtml(t('{count} 条边有绑定但不可定尺（缺流量值或单位/量类不可证），已保持原样不画带宽。', { count: unscaled })) + '</div>' : '') +
    '<div>' + escapeHtml(t('不同量类的流量不放同一把尺子上量；带宽只在同量类同单位内可比。')) + '</div>' +
    '</div>';
}

