// ============================================================
// V6.1 P3：导入流水线例外抽屉（GwExceptionDrawer）
//
// 只读依赖（务必先读）：
//  · docs/V6.1/PLAN-导入流水线与生产批次闭环.md 4.3 小节；
//  · src/renderer/pages/data-gateway/pipeline-shell.js（本模块挂在它留的例外容器位上）。
//
// 设计边界：
//  · 四类例外原地处理，不整页跳转、不切页签：未映射位号、质量异常、稳态候选、对齐歧义；
//  · 抽屉壳复用 ui-components.js 的 gwDrawer()，它已提供 Esc 关闭、focus-trap、
//    关闭后焦点回到触发元素，本模块不重复实现这三件事；
//  · 关闭后必须恢复「原导入回执 + 原展开步骤 + 原滚动位置」三要素：前两者由
//    GwPipelineShell 持有（本模块打开前快照、关闭后校验并纠正），滚动位置由本模块记录；
//  · 抽屉内一律复用 page-data-gateway.js 既有工具函数，不新写后端、不新增 IPC；
//  · 处理完成后调用 GwPipelineShell.notifyMutation()，让状态从数据库重新聚合，
//    禁止本模块自行增减前端计数冒充进度。
// ============================================================

(function () {
  'use strict';

  var KINDS = ['UNMAPPED_TAG', 'QUALITY_EVENT', 'STEADY_CANDIDATE', 'ALIGNMENT_AMBIGUITY'];

  // 步骤 → 该步骤对应的例外类别。未列出的步骤（文件与来源、识别与模板）当前没有
  // 可原地处理的例外事实：来源声明须在导入时填写，模板识别不追溯改写既有回执。
  var STEP_TO_KIND = {
    mapping: 'UNMAPPED_TAG',
    quality: 'QUALITY_EVENT',
    steady_state: 'STEADY_CANDIDATE',
    batch_assembly: 'ALIGNMENT_AMBIGUITY',
  };

  function kindTitle(kind) {
    switch (kind) {
      case 'UNMAPPED_TAG': return t('未映射位号');
      case 'QUALITY_EVENT': return t('质量异常');
      case 'STEADY_CANDIDATE': return t('稳态候选窗');
      case 'ALIGNMENT_AMBIGUITY': return t('批次对齐歧义');
      default: return t('例外处理');
    }
  }

  function kindHint(kind) {
    switch (kind) {
      case 'UNMAPPED_TAG': return t('补全位号与字段的对应关系；原始行已暂存，补全后会自动重新入库。');
      case 'QUALITY_EVENT': return t('逐条核查未解决的质量事件；未解决事件会阻断该批次的确认。');
      case 'STEADY_CANDIDATE': return t('确认或驳回稳态候选窗；只有确认过的窗口才会进入批次组装。');
      case 'ALIGNMENT_AMBIGUITY': return t('对齐建议只读，歧义须人工判断；系统不会替你生成或猜测生产批次。');
      default: return '';
    }
  }

  // ── 打开前的上下文快照：关闭后据此还原 ───────────────────────────────────
  var _snapshot = null;
  var _handle = null;

  function _scroller() {
    // 数据接入页的滚动容器；取不到时回落到文档滚动元素，保证快照/还原始终有对象。
    return document.getElementById('dgTabContent') || document.scrollingElement || document.documentElement;
  }

  function _takeSnapshot() {
    var shell = window.GwPipelineShell;
    var el = _scroller();
    return {
      batchId: (shell && typeof shell.currentBatchId === 'function') ? shell.currentBatchId() : null,
      step: (shell && typeof shell.currentStep === 'function') ? shell.currentStep() : null,
      scrollTop: el ? el.scrollTop : 0,
      scroller: el,
    };
  }

  // 关闭后还原三要素。顺序重要：先把回执/步骤恢复成打开前的样子（抽屉内的操作
  // 可能触发过 notifyMutation 自动推进），重绘完成后再还原滚动位置，否则新 DOM
  // 高度还没就位，scrollTop 会被浏览器截断成 0。
  async function _restore() {
    var snap = _snapshot;
    _snapshot = null;
    _handle = null;
    if (!snap) return;
    var shell = window.GwPipelineShell;
    if (shell && typeof shell.restoreContext === 'function') {
      await shell.restoreContext(snap.batchId, snap.step);
    }
    var el = snap.scroller;
    if (el && typeof snap.scrollTop === 'number') {
      // 双 rAF：等本轮重绘与随后的异步面板挂载都落地后再回位。
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { el.scrollTop = snap.scrollTop; });
      });
    }
  }

  function isOpen() { return !!_handle; }

  function close() {
    if (_handle && typeof _handle.close === 'function') _handle.close();
  }

  /**
   * 打开例外抽屉。
   * @param {string} kind KINDS 之一
   * @param {{batchId?:number}} ctx 可选上下文；缺省时沿用 GwPipelineShell 当前回执
   */
  function open(kind, ctx) {
    if (KINDS.indexOf(kind) === -1) return;
    if (_handle) return; // 已打开时不重复叠加抽屉
    _snapshot = _takeSnapshot();
    var batchId = (ctx && ctx.batchId != null) ? ctx.batchId : _snapshot.batchId;

    _handle = gwDrawer({
      title: kindTitle(kind),
      subtitle: batchId != null ? t('文件导入回执 #{id}', { id: batchId }) : '',
      icon: 'alert',
      width: '640px',
      body: '<div style="font-size:calc(12px*var(--font-scale));color:var(--text-secondary);line-height:1.6;margin-bottom:10px">' +
        escapeHtml(kindHint(kind)) + '</div>' +
        '<div id="psExcBody"></div>',
      onClose: function () { _restore(); },
    });

    _mountBody(kind, batchId);
  }

  // 抽屉正文：复用既有工具渲染函数，容器换成抽屉正文即可，行为与专家页签一致。
  // 这些函数内部已各自处理鉴权、请求中锁与错误提示，本模块不重复包一层。
  function _mountBody(kind, batchId) {
    var body = document.getElementById('psExcBody');
    if (!body) return;
    if (kind === 'UNMAPPED_TAG' && typeof _dgRenderMappingTab === 'function') {
      _dgRenderMappingTab(body);
      return;
    }
    if (kind === 'QUALITY_EVENT' && typeof _dgRenderQualityTab === 'function') {
      _dgRenderQualityTab(body);
      return;
    }
    if (kind === 'STEADY_CANDIDATE' && typeof _dgRenderSteadyTab === 'function') {
      if (batchId != null) window._dgSteadyBatchId = batchId;
      _dgRenderSteadyTab(body);
      return;
    }
    if (kind === 'ALIGNMENT_AMBIGUITY' && typeof _dgPipelineAlignmentPanelHtml === 'function') {
      body.innerHTML = _dgPipelineAlignmentPanelHtml();
      return;
    }
    body.innerHTML = gwEmpty({
      icon: 'alert',
      title: t('该例外暂无可用的处理工具'),
      desc: t('请改用高级数据工具处理，或联系管理员确认该功能是否已启用。'),
    });
  }

  // ── 步骤面板上的例外入口 ────────────────────────────────────────────────
  // 只有该步骤确实存在阻断/待确认事实时才显示入口；数量一律来自 pipeline:getState，
  // 不做本地推导。无例外时返回空串，由 gwEmpty/摘要句负责空状态。
  function slotHtml(step, stepState) {
    var kind = STEP_TO_KIND[step];
    if (!kind || !stepState) return '';
    var blocked = Number(stepState.blockedCount);
    var pending = Number(stepState.pendingCount);
    if (!isFinite(blocked) || blocked < 0) blocked = 0;
    if (!isFinite(pending) || pending < 0) pending = 0;
    var total = blocked + pending;
    if (total <= 0) return '';
    return '<div style="margin-top:8px">' +
      '<button class="gw-btn gw-btn-primary" ' + gwAction('ps.openException', kind) + '>' +
      escapeHtml(t('处理 {n} 项例外', { n: total })) + '</button>' +
      '<span style="margin-left:8px;font-size:calc(11px*var(--font-scale));color:var(--text-muted)">' +
      escapeHtml(t('在此处直接处理，关闭后回到当前回执与当前步骤。')) + '</span>' +
    '</div>';
  }

  gwRegisterActions({
    'ps.openException': function (kind) { open(kind, null); },
  });

  window.GwExceptionDrawer = {
    open: open,
    close: close,
    isOpen: isOpen,
    slotHtml: slotHtml,
    KINDS: KINDS,
    STEP_TO_KIND: STEP_TO_KIND,
  };
})();
