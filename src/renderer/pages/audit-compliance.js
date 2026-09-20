// ============================================================
// 保密与审计中心 / 数据出境合规报告子域
// 依赖: app.js 提供的 t / icon / escapeHtml / gwEmpty / showToast / renderAuditCenter
// 说明: 保留页面层的 window 全局动作入口，内部状态与渲染归属本模块。
// ============================================================
(function() {
  'use strict';

  var stats = null;
  var from = '';
  var to = '';
  var exportBusy = false;

  function unwrap(res) {
    if (res && typeof res === 'object' && 'ok' in res) return res.ok ? res.data : null;
    return res;
  }

  function initDefaults() {
    if (from && to) return;
    var now = new Date();
    var first = new Date(now.getFullYear(), now.getMonth(), 1);
    function isoDate(date) { return date.toISOString().slice(0, 10); }
    from = isoDate(first);
    to = isoDate(now);
    var fromInput = document.getElementById('complianceFrom');
    var toInput = document.getElementById('complianceTo');
    if (fromInput) fromInput.value = from;
    if (toInput) toInput.value = to;
  }

  function renderStats(value) {
    function card(label, cardValue, hint) {
      return '<div class="gw-card" style="padding:12px;border-radius:8px;min-width:150px;flex:1">' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-muted)">' + escapeHtml(label) + '</div>' +
        '<div class="mono-num" style="font-size:calc(22px * var(--font-scale));font-weight:700;margin-top:4px">' + escapeHtml(cardValue) + '</div>' +
        '<div style="font-size:calc(11px * var(--font-scale));color:var(--text-secondary);margin-top:4px">' + escapeHtml(hint || '') + '</div>' +
      '</div>';
    }
    var providerRows = Object.keys(value.outbound.byProviderType || {}).map(function(key) {
      return '<tr><td>' + escapeHtml(key) + '</td><td class="mono-num">' + escapeHtml(String(value.outbound.byProviderType[key])) + '</td></tr>';
    }).join('') || '<tr><td colspan="2">' + t('无') + '</td></tr>';
    var opRows = Object.keys(value.highRiskOps.byOp || {}).map(function(key) {
      return '<tr><td>' + escapeHtml(auditActionLabels[key] || key) + '</td><td class="mono-num">' + escapeHtml(String(value.highRiskOps.byOp[key])) + '</td></tr>';
    }).join('') || '<tr><td colspan="2">' + t('无') + '</td></tr>';
    return '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px">' +
      card(t('外发次数'), String(value.outbound.total), t('周期内外发审计记录')) +
      card(t('脱敏执行率'), ((value.outbound.desensRate || 0) * 100).toFixed(1) + '%', t('已执行脱敏 / 外发次数')) +
      card(t('C 类拦截字段'), String(value.outbound.cBlockedFields), t('禁止出境字段拦截量')) +
      card(t('恢复审计'), String(value.restore.operations), t('字段恢复操作次数')) +
      card(t('金丝雀种子'), String(value.canary.seedCount), value.canary.detections === null ? t('机制启用（无检出统计）') : t('检出数')) +
    '</div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
      '<div class="table-wrapper"><table class="gw-table w-full text-left"><thead><tr><th>' + t('Provider 类型') + '</th><th>' + t('次数') + '</th></tr></thead><tbody>' + providerRows + '</tbody></table></div>' +
      '<div class="table-wrapper"><table class="gw-table w-full text-left"><thead><tr><th>' + t('高危操作') + '</th><th>' + t('次数') + '</th></tr></thead><tbody>' + opRows + '</tbody></table></div>' +
    '</div>';
  }

  function renderPanel() {
    var statsHtml = stats ? renderStats(stats) : gwEmpty({
      icon: 'shield-check',
      title: t('选择周期后生成合规报告预览'),
      desc: t('报告统计外发、脱敏、C 类拦截、恢复审计、高危操作和金丝雀状态')
    });
    return '<div class="card audit-tab-content">' +
      '<div class="card-header">' +
        '<div><div class="card-title">' + t('数据出境合规报告') + '</div>' +
        '<div class="card-subtitle">' + t('本报告由系统审计数据自动生成，供内部保密合规使用') + '</div></div>' +
      '</div>' +
      '<div class="gw-form-toolbar" style="margin-bottom:12px">' +
        '<div class="form-group"><label class="form-label">' + t('开始日期') + '</label><input id="complianceFrom" class="form-input" type="date" value="' + escapeHtml(from) + '"></div>' +
        '<div class="form-group"><label class="form-label">' + t('结束日期') + '</label><input id="complianceTo" class="form-input" type="date" value="' + escapeHtml(to) + '"></div>' +
        '<button class="btn btn-primary" ' + gwAction('compliance.loadStats') + '>' + icon('bar-chart-3', { size: 14 }) + ' ' + t('生成预览') + '</button>' +
        '<button id="complianceExportPdfBtn" class="btn btn-outline" ' + gwAction('compliance.export', 'pdf') + ' ' + (stats ? '' : 'disabled') + '>' + icon('file-down', { size: 14 }) + ' ' + t('导出 PDF') + '</button>' +
        '<button id="complianceExportDocBtn" class="btn btn-outline" ' + gwAction('compliance.export', 'doc') + ' ' + (stats ? '' : 'disabled') + '>' + icon('file-text', { size: 14 }) + ' ' + t('导出 Word') + '</button>' +
      '</div>' +
      '<div id="complianceStatsPanel">' + statsHtml + '</div>' +
    '</div>';
  }

  async function loadStats() {
    var fromInput = document.getElementById('complianceFrom');
    var toInput = document.getElementById('complianceTo');
    from = fromInput ? fromInput.value : from;
    to = toInput ? toInput.value : to;
    if (!from || !to) { showToast(t('请选择开始和结束日期'), 'error'); return; }
    var res = await window.api.audit.complianceStats(from + 'T00:00:00', to + 'T23:59:59');
    var data = unwrap(res);
    if (!data) { showToast(gwApiErr(res, t('合规统计失败')), 'error'); return; }
    stats = data;
    renderAuditCenter();
  }

  async function exportReport(kind) {
    if (!stats) { showToast(t('请先生成预览'), 'error'); return; }
    if (exportBusy) return;
    var isDoc = kind === 'doc';
    var btn = document.getElementById(isDoc ? 'complianceExportDocBtn' : 'complianceExportPdfBtn');
    var otherBtn = document.getElementById(isDoc ? 'complianceExportPdfBtn' : 'complianceExportDocBtn');
    exportBusy = true;
    if (btn) { btn.disabled = true; btn.textContent = t('导出中…'); }
    if (otherBtn) otherBtn.disabled = true;
    try {
      var htmlRes = await window.api.audit.complianceReportHtml(stats, (typeof currentLang !== 'undefined' ? currentLang : 'zh'));
      var html = unwrap(htmlRes);
      if (!html) { showToast(t('报告 HTML 生成失败'), 'error'); return; }
      var code = 'Compliance_' + (from || '') + '_' + (to || '');
      var reportLang = (typeof currentLang !== 'undefined' ? currentLang : 'zh');
      var out = isDoc ? await window.api.report.exportDoc(html, code, reportLang) : await window.api.report.exportPdf(html, code, reportLang);
      if (out && out.ok) {
        showToast((isDoc ? t('Word 文档已保存至：') : t('PDF 已保存至：')) + (out.filePath || ''), 'success');
      } else if (out && out.canceled) {
        showToast(t('已取消导出'), 'info');
      } else {
        showToast(gwApiErr(out, t('导出失败')), 'error');
      }
    } catch (e) {
      showToast(t('导出失败：') + gwApiErr(e, t('未知错误')), 'error');
    } finally {
      exportBusy = false;
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = icon(isDoc ? 'file-text' : 'file-down', { size: 14 }) + ' ' + (isDoc ? t('导出 Word') : t('导出 PDF'));
      }
      if (otherBtn) otherBtn.disabled = false;
    }
  }

  window.AuditCompliance = {
    initDefaults: initDefaults,
    renderPanel: renderPanel,
    loadStats: loadStats,
    exportReport: exportReport
  };
  // 页面内联 onclick 入口保持不变，避免路由和既有页面状态契约发生变化。
  window.loadComplianceStats = loadStats;
  window.exportComplianceReport = exportReport;

  // P1-4 事件委托注册（IIFE 内、函数定义之后，只执行一次）
  gwRegisterActions({
    'compliance.loadStats': function () { loadStats(); },
    'compliance.export': function (fmt) { exportReport(fmt); },
  });
})();
