// ============================================================
// B7 组件画廊 — 把 ui-components.js 的公共组件摆出来逐个看全状态，
// 既是"活文档"也是回归基准（改令牌后一眼扫出走样）。仅 admin 可达（管理工具，
// 不入侧栏导航；可经命令面板搜「设计」或直接 switchPage('page-design-gallery') 进入）。
// 纯渲染层、无 IPC、无网络。
// ============================================================

function renderDesignGallery() {
  var el = getPageContentEl();
  if (!el) return;

  function sec(title, body) {
    return gwPanel({ title: title, body: body, cls: 'dg-section' });
  }

  // ① 按钮全态
  var buttons = '<div class="dg-row">' +
    '<button class="btn btn-primary">' + t('主操作') + '</button>' +
    '<button class="btn btn-outline">' + t('次操作') + '</button>' +
    '<button class="btn btn-success">' + t('确认') + '</button>' +
    '<button class="btn btn-warning">' + t('预警') + '</button>' +
    '<button class="btn btn-danger">' + t('删除') + '</button>' +
    '<button class="btn btn-primary" disabled>' + t('禁用') + '</button>' +
    '<button class="btn btn-outline btn-sm">' + t('小号') + '</button>' +
    '<button class="btn btn-outline btn-xs">' + t('超小') + '</button>' +
    '</div>';

  // ② 标签 / 徽章
  var tags = '<div class="dg-row">' +
    gwTag('status', 'draft') + gwTag('status', 'result_generated') + gwTag('status', 'analysis_failed') +
    gwTag('priority', 'high') + gwTag('priority', 'medium') + gwTag('priority', 'low') +
    gwTag('grade', 'A') + gwTag('grade', 'B') + gwTag('grade', 'C') +
    '</div>';

  // ③ 脱敏级别徽标（B3 dz）
  var dz = '<div class="dg-row">' +
    '<span class="dz-badge dz-p0">P0 · ' + t('屏蔽') + '</span>' +
    '<span class="dz-badge dz-p1">P1 · ' + t('扰动') + '</span>' +
    '<span class="dz-badge dz-p2">P2 · ' + t('裁剪') + '</span>' +
    '<span class="dz-badge dz-p3">P3 · ' + t('直传') + '</span>' +
    '<span class="dz-badge dz-dimless">' + t('无量纲') + '</span>' +
    '</div>';

  // ④ 状态点（P2 sb-dot）
  var dots = '<div class="dg-row">' +
    '<span class="sb-item"><i class="sb-dot sb-dot--ok"></i><span class="sb-txt">' + t('在线') + '</span></span>' +
    '<span class="sb-item"><i class="sb-dot sb-dot--warn"></i><span class="sb-txt">' + t('预警') + '</span></span>' +
    '<span class="sb-item"><i class="sb-dot sb-dot--bad"></i><span class="sb-txt">' + t('离线') + '</span></span>' +
    '<span class="sb-item"><i class="sb-dot sb-dot--idle"></i><span class="sb-txt">' + t('未配置') + '</span></span>' +
    '</div>';

  // ⑤ 出处 / 可信度（ui-components）
  var prov = '<div class="dg-row">' +
    (window.provBadge ? provBadge('manual') + provBadge('import') + provBadge('ml') : '') +
    (window.confWhisker ? confWhisker({ q10: 10, q50: 14, q90: 22, unit: '℃' }) : '') +
    '</div>';

  // ⑥ 数字纪律（fmtNum / fmtRange）
  var nums = '<div class="dg-row">' +
    (window.fmtNum ? '<span>' + fmtNum(1234.5, { decimals: 2 }) + '</span>' : '') +
    (window.fmtNum ? '<span>' + fmtNum(-3.14159, { decimals: 3 }) + '</span>' : '') +
    (window.fmtRange ? '<span>' + fmtRange(25, 50, 'nm') + '</span>' : '') +
    '</div>';

  // ⑦ 数据表（gwDataTable）
  var table = window.gwDataTable ? gwDataTable({
    columns: [
      { key: 'code', label: t('编码'), mono: true },
      { key: 'temp', label: t('温度'), numeric: true, unit: '℃', decimals: 1 },
      { key: 'press', label: t('压力'), numeric: true, unit: 'MPa', decimals: 2 },
    ],
    rows: [
      { code: 'T-101', temp: 485.3, press: 1.25 },
      { code: 'V-101', temp: 92.0, press: 0.48 },
    ],
    opts: { minWidth: 400 },
  }) : '';

  // ⑧ 空态 + 抽屉触发
  var empties = '<div class="dg-row">' +
    '<button class="btn btn-outline" ' + gwAction('gallery.openDrawer') + '>' + t('打开示例抽屉') + '</button>' +
    '</div>' +
    gwEmpty({ icon: 'info', title: t('空态示例'), desc: t('引导动作而非裸「暂无数据」'), action: '<button class="btn btn-primary btn-sm">' + t('立即创建') + '</button>' });

  el.innerHTML = '<div class="page-container overflow-y-auto" style="padding:16px;display:flex;flex-direction:column;gap:12px">' +
    gwToolbar({ title: t('组件画廊'), subtitle: t('公共组件全状态 · 设计基准 · 改令牌后一眼扫走样') }) +
    sec(t('按钮'), buttons) +
    sec(t('标签 / 徽章'), tags) +
    sec(t('脱敏级别'), dz) +
    sec(t('状态点'), dots) +
    sec(t('出处 / 置信度'), prov) +
    sec(t('数字纪律'), nums) +
    sec(t('数据表'), table) +
    sec(t('空态 / 抽屉'), empties) +
    '</div>';
}

function _dgOpenDrawer() {
  if (!window.gwDrawer) return;
  window._dgDrawer = window.gwDrawer({
    title: t('示例抽屉'), subtitle: t('右侧滑入 · focus-trap · Esc 关'),
    icon: 'info',
    body: '<p style="color:var(--text-secondary);line-height:1.6">' + escapeHtml(t('这是统一的右侧详情抽屉范式（gwDrawer）。Tab 在抽屉内循环、Esc 关闭、关闭后焦点返回触发按钮。')) + '</p>',
    actions: '<button class="btn btn-outline" ' + gwAction('gallery.closeDrawer') + '>' + t('关闭') + '</button>',
  });
}

// P1-4 事件委托注册（只在模块加载时执行一次，勿放入 render 函数）
gwRegisterActions({
  'gallery.openDrawer': function () { _dgOpenDrawer(); },
  'gallery.closeDrawer': function () { if (window._dgDrawer) window._dgDrawer.close(); },
});
