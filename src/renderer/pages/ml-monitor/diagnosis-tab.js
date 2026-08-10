/* ══════════════════════════════════════════════════════════════════════════
 * 模型治理页 · 异常诊断（根因反推）Tab
 *
 * 同 dag-causal-tab.js：从 page-ml-monitor.js 原样搬出的一整个 Tab，
 * 属 V6.4 O64-4 的补偿性重构，函数体未改、仍为全局顶层声明。
 * ══════════════════════════════════════════════════════════════════════════ */

// ══ Tab：异常诊断（V5-7 根因反推）═══════════════════════════════════════════
// 勾选异常症状 → 沿 BBN 因果网 child→parent 反向 BFS 排序可能根因（诚实性优先：
// 展示得分、逐边 p_value、样本数、证据弱徽标）→ 相似案例区（可跳案例复盘）。
var _diagSymptomGroups = null;
var _diagSelected = {};   // { 症状名: true }

function _buildDiagnosisTabHtml() {
  return (
    gwPanel({
      title: t('异常诊断向导（根因反推）'),
      body: '<div class="card-subtitle" style="margin-bottom:10px">' +
          t('勾选当前出现异常的指标/现象，系统沿贝叶斯因果网反向排序可能根因，并挂接历史相似案例。结果仅供参考，请结合现场判断。') +
        '</div>' +
        '<div id="diagSymptomPanel"><div class="loading"><div class="spinner"></div><p>' + t('加载症状清单…') + '</p></div></div>' +
        '<div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
          '<button class="btn btn-primary" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.diagRun') + ' id="btnDiagRun">' + icon('search', { size: 14 }) + t('开始诊断') + '</button>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('ml.diagClearSelection') + '>' + t('清空勾选') + '</button>' +
          '<button class="btn btn-outline btn-sm" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.diagShowAlignmentSuggestions') + '>' + icon('list', { size: 14 }) + t('历史标签对齐建议') + '</button>' +
          '<span id="diagSelCount" style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)"></span>' +
        '</div>'
    }) +
    '<div id="diagResultPanel" style="margin-top:14px"></div>'
  );
}

async function mlDiagLoadSymptoms() {
  var panel = document.getElementById('diagSymptomPanel');
  if (!panel) return;
  try {
    var res = await window.api.diag.symptoms();
    if (!res || !res.success) throw new Error((res && res.error && res.error.message) || t('加载失败'));
    _diagSymptomGroups = res.data || { causal: [], temperature: [], pressure: [], quality: [] };
    _renderDiagSymptomPanel();
  } catch (e) {
    panel.innerHTML = '<div style="color:var(--danger);padding:12px">' + escapeHtml(t('症状清单加载失败：') + (e.message || '')) + '</div>';
  }
}

function _renderDiagSymptomPanel() {
  var panel = document.getElementById('diagSymptomPanel');
  if (!panel || !_diagSymptomGroups) return;
  var groups = [
    { key: 'causal', label: t('因果网症状（历史累积）') },
    { key: 'temperature', label: t('温度类') },
    { key: 'pressure', label: t('压力类') },
    { key: 'quality', label: t('质量类') }
  ];
  var html = '';
  var anyItem = false;
  groups.forEach(function(g) {
    var items = (_diagSymptomGroups[g.key] || []);
    if (!items.length) return;
    anyItem = true;
    html += '<div style="margin-bottom:10px">' +
      '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted);letter-spacing:0.5px;margin-bottom:6px">' + escapeHtml(g.label) + '</div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:8px">';
    items.forEach(function(it) {
      var nm = it.name;
      var checked = _diagSelected[nm] ? ' checked' : '';
      var idSafe = 'diagCk_' + encodeURIComponent(nm).replace(/[^a-zA-Z0-9]/g, '_');
      html += '<label style="display:inline-flex;align-items:center;gap:5px;font-size:calc(12px * var(--font-scale));cursor:pointer;padding:3px 8px;border:1px solid var(--border-color);border-radius:4px">' +
        '<input type="checkbox" id="' + idSafe + '" ' + checked + ' ' + gwAction.on('change', 'ml.diagToggle', nm) + '>' +
        '<span>' + escapeHtml(nm) + '</span>' +
      '</label>';
    });
    html += '</div></div>';
  });
  if (!anyItem) {
    html = '<div style="color:var(--text-muted);padding:10px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('暂无可勾选的症状（因果网无累积边，字段字典无温度/压力/质量类字段）。')) + '</div>';
  }
  panel.innerHTML = html;
  _updateDiagSelCount();
}

// ── X1：历史标签对齐建议（只读清单） ─────────────────────────────────────────
// 展示历史驳回打标（未关联 field_code 的标签文本）与候选字段的对齐建议，
// 仅供人工参考，不做任何写操作/自动改写。
window.mlDiagShowAlignmentSuggestions = async function() {
  var body = '<div class="loading"><div class="spinner"></div><p>' + t('加载对齐建议…') + '</p></div>';
  showModal(t('历史标签对齐建议'), body, '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('关闭') + '</button>');
  try {
    var res = await window.api.diag.alignmentSuggestions();
    if (!res || !res.ok) throw new Error(gwApiErr(res, t('加载失败')));
    var list = res.data || [];
    var html = '<div style="display:flex;flex-direction:column;gap:10px;font-size:calc(12px * var(--font-scale))">' +
      '<div class="data-panel" style="padding:8px 10px;color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' +
        t('仅为建议清单，不会自动改写历史数据；如需关联字段，请在专家驳回打标时于「关联字段」下拉选择。') +
      '</div>';
    if (!list.length) {
      html += '<div class="gw-card" style="padding:14px;text-align:center;color:var(--text-muted)">' +
        escapeHtml(t('历史标签均已关联或无可对齐项')) + '</div>';
    } else {
      html += '<div class="gw-card" style="padding:0;overflow:hidden">' +
        '<table class="gw-table w-full">' +
          '<thead><tr>' +
            '<th>' + t('历史标签文本') + '</th>' +
            '<th>' + t('出现次数') + '</th>' +
            '<th>' + t('候选字段') + '</th>' +
          '</tr></thead>' +
          '<tbody>' +
          list.map(function(s) {
            var cands = (s.candidates || []).map(function(c) {
              return '<span class="gw-tag" style="margin:2px 4px 2px 0">' + escapeHtml(c.field_name || c.field_code) + '（' + escapeHtml(c.field_code) + '）</span>';
            }).join('') || ('<span style="color:var(--text-muted)">' + escapeHtml(t('暂无候选')) + '</span>');
            return '<tr>' +
              '<td>' + escapeHtml(s.tag_text || '') + '</td>' +
              '<td class="mono-num">' + (parseInt(s.occurrence_count, 10) || 0) + '</td>' +
              '<td>' + cands + '</td>' +
            '</tr>';
          }).join('') +
          '</tbody>' +
        '</table>' +
      '</div>';
    }
    html += '</div>';
    showModal(t('历史标签对齐建议'), html, '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('关闭') + '</button>');
  } catch (e) {
    showModal(t('历史标签对齐建议'),
      '<div style="color:var(--danger);padding:12px">' + escapeHtml(t('加载失败：') + (e.message || '')) + '</div>',
      '<button class="btn btn-outline" ' + gwAction('ml.closeModal') + '>' + t('关闭') + '</button>');
  }
};

window.mlDiagToggle = function(name, checked) {
  if (checked) _diagSelected[name] = true; else delete _diagSelected[name];
  _updateDiagSelCount();
};

window.mlDiagClearSelection = function() {
  _diagSelected = {};
  _renderDiagSymptomPanel();
  var rp = document.getElementById('diagResultPanel');
  if (rp) rp.innerHTML = '';
};

function _updateDiagSelCount() {
  var el = document.getElementById('diagSelCount');
  if (!el) return;
  var n = Object.keys(_diagSelected).length;
  el.textContent = n ? window.t('已选 {n} 项').replace('{n}', String(n)) : '';
}

window.mlDiagRun = async function() {
  var symptoms = Object.keys(_diagSelected);
  var rp = document.getElementById('diagResultPanel');
  if (!symptoms.length) {
    if (rp) rp.innerHTML = '<div style="color:var(--color-status-warning);padding:10px;font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('请至少勾选一个症状')) + '</div>';
    return;
  }
  var btn = document.getElementById('btnDiagRun');
  if (btn) btn.disabled = true;
  if (rp) rp.innerHTML = '<div class="loading"><div class="spinner"></div><p>' + t('反向推理根因中…') + '</p></div>';
  try {
    var res = await window.api.diag.run(symptoms);
    if (!res || !res.success) throw new Error((res && res.error && res.error.message) || t('诊断失败'));
    _renderDiagResult(res.data);
  } catch (e) {
    if (rp) rp.innerHTML = '<div style="color:var(--danger);padding:12px">' + escapeHtml(t('诊断失败：') + (e.message || '')) + '</div>';
  } finally {
    if (btn) btn.disabled = false;
  }
};

function _fmtP(v) {
  var n = parseFloat(v);
  return Number.isFinite(n) ? n.toFixed(2) : '-';
}

function _renderDiagResult(data) {
  var rp = document.getElementById('diagResultPanel');
  if (!rp || !data) return;
  var html = '';
  var diagEvidence = data.evidence || {};
  html += '<div class="data-panel" style="padding:8px 10px;margin-bottom:10px;color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' +
    escapeHtml(t('证据等级：{level}；样本：{n}。适用范围：{scope}。仅供人工排查排序，不可替代根因结论。', { level: diagEvidence.evidence_level || 'insufficient', n: diagEvidence.sample_count == null ? 0 : diagEvidence.sample_count, scope: diagEvidence.applicability ? t(String(diagEvidence.applicability)) : t('当前症状与因果路径') })) + '</div>';

  // ── 根因排序卡 ──────────────────────────────────────────────────────────
  if (!data.paths_found || !data.roots || !data.roots.length) {
    html += '<div class="data-panel" style="padding:12px;margin-bottom:12px">' +
      '<div style="color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' +
      escapeHtml(data.degraded_reason || t('因果网暂无相关边，仅供参考案例检索')) + '</div></div>';
  } else {
    var maxScore = data.roots[0].relative_suspicion || data.roots[0].score || 1;
    html += '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin-bottom:8px">' + t('可能根因（按相对怀疑度排序，非概率）') + '</div>';
    data.roots.forEach(function(r, idx) {
      var relative = r.relative_suspicion !== undefined ? r.relative_suspicion : r.score;
      var pct = maxScore > 0 ? Math.max(4, Math.round((relative / maxScore) * 100)) : 4;
      var weakBadge = r.weakEvidence
        ? '<span style="margin-left:8px;font-size:calc(10px * var(--font-scale));color:var(--color-status-warning);border:1px solid var(--color-status-warning);border-radius:3px;padding:1px 5px">' + escapeHtml(t('证据弱（样本<5）')) + '</span>'
        : '';
      var detailId = 'diagRoot_' + idx;
      html += '<div class="data-panel" style="padding:10px 12px;margin-bottom:8px">' +
        '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
          '<span style="font-weight:700">' + escapeHtml(r.name) + '</span>' +
          weakBadge +
          '<span class="mono-num" style="margin-left:auto;font-weight:700;color:var(--color-primary)">' + t('相对怀疑度') + ' ' + _fmtP(relative) + '</span>' +
        '</div>' +
        '<div style="height:6px;background:var(--bg-tertiary);border-radius:3px;overflow:hidden;margin:6px 0">' +
          '<div style="height:100%;width:' + pct + '%;background:var(--color-primary)"></div>' +
        '</div>' +
        '<div style="display:flex;gap:14px;align-items:center;font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' +
          '<span>' + t('命中路径样本合计') + '：<span class="mono-num">' + (parseInt(r.sampleCount, 10) || 0) + '</span></span>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('ml.diagToggleDetail', detailId) + '>' + t('展开路径链') + '</button>' +
        '</div>' +
        '<div id="' + detailId + '" style="display:none;margin-top:8px">' + _buildDiagPaths(r.paths) + '</div>' +
      '</div>';
    });
  }

  // ── 相似案例区 ──────────────────────────────────────────────────────────
  html += '<div style="font-size:calc(12px * var(--font-scale));color:var(--text-secondary);margin:14px 0 8px">' + t('历史相似案例') + '</div>';
  var sim = data.similar || { available: false, reason: '', cases: [] };
  if (!sim.available && (!sim.cases || !sim.cases.length)) {
    html += '<div class="data-panel" style="padding:10px 12px;color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' +
      escapeHtml(sim.reason || t('暂无匹配的历史案例')) + '</div>';
  } else {
    if (sim.reason) {
      html += '<div style="color:var(--color-status-warning);font-size:calc(11px * var(--font-scale));margin-bottom:6px">' + escapeHtml(sim.reason) + '</div>';
    }
    if (sim.cases && sim.cases.length) {
      html += '<div class="data-panel" style="padding:6px 12px">';
      sim.cases.forEach(function(c) {
        var label = (c.task_code ? '[' + c.task_code + '] ' : '') + (c.task_name || ('#' + c.task_id));
        html += '<div style="display:flex;align-items:center;gap:10px;padding:5px 0;border-bottom:1px solid var(--border-color)">' +
          '<span style="flex:1">' + escapeHtml(label) + '</span>' +
          '<span style="font-size:calc(10px * var(--font-scale));color:var(--text-muted)">' + t('命中') + '：' + escapeHtml(c.matched_by || '') + '</span>' +
          '<button class="btn btn-outline btn-sm" ' + gwAction('ml.switchPage', 'page-case-review') + '>' + t('去案例复盘') + '</button>' +
        '</div>';
      });
      html += '</div>';
    } else {
      html += '<div class="data-panel" style="padding:10px 12px;color:var(--text-muted);font-size:calc(12px * var(--font-scale))">' + escapeHtml(t('本地关键词未命中历史案例')) + '</div>';
    }
  }

  // ── 记入案例复盘快捷入口 ────────────────────────────────────────────────
  html += '<div style="margin-top:12px">' +
    '<button class="btn btn-secondary" style="display:inline-flex;align-items:center;gap:6px" ' + gwAction('ml.switchPage', 'page-case-review') + '>' +
      icon('book', { size: 14 }) + t('记入案例复盘') +
    '</button>' +
  '</div>';

  rp.innerHTML = html;
}

function _buildDiagPaths(paths) {
  if (!paths || !paths.length) return '<div style="color:var(--text-muted);font-size:calc(11px * var(--font-scale))">' + escapeHtml(window.t('无路径')) + '</div>';
  var out = '';
  paths.forEach(function(p) {
    // 逐边"根因→…→症状"，每边标注 p_value 与样本数
    var chain = '';
    var nodes = [];
    (p.edges || []).forEach(function(e, i) {
      if (i === 0) nodes.push(e.parent);
      nodes.push(e.child);
    });
    for (var i = 0; i < nodes.length; i++) {
      if (i > 0) {
        var e = p.edges[i - 1];
        chain += ' <span style="color:var(--text-muted)">─(p=' + _fmtP(e.p_value) + ', n=' + (parseInt(e.sample_count, 10) || 0) + ')→</span> ';
      }
      chain += '<span class="mono-num">' + escapeHtml(nodes[i]) + '</span>';
    }
    out += '<div style="font-size:calc(11px * var(--font-scale));padding:4px 0;line-height:1.7">' +
      chain +
      ' <span style="color:var(--text-muted)">［' + window.t('路径强度') + ' ' + _fmtP(p.strength) + '］</span>' +
    '</div>';
  });
  return out;
}

window.mlDiagToggleDetail = function(id) {
  var el = document.getElementById(id);
  if (el) el.style.display = (el.style.display === 'none') ? 'block' : 'none';
};
