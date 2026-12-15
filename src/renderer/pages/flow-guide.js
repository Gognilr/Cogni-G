// ── 全流程总向导（流程条）──────────────────────────────────────────────────────
// V6.8 S2-1（复审 F4）：对所有角色显示（此前只有操作员看得到，管理员一个人用系统时反而没有引导）。
// 阶段按 V6.8 旅程：导入或录入数据 → 建任务 → 开始分析 → 查看建议并决策 → 执行反馈。
// 自动追踪「最近在办的一项任务」，按其状态高亮当前步并给「继续」一键跳到正确页面。
// 复用任务中心既有跳转与 S1-2 的统一入口 startTaskAnalysis，零新增 IPC。
(function () {
  'use strict';

  var FLOW_GUIDE_PAGES = ['page-task-center', 'page-decision-center', 'page-feedback-center'];
  var FLOW_STAGES = [
    { key: 1, label: '导入或录入数据' }, { key: 2, label: '建任务' }, { key: 3, label: '开始分析' },
    { key: 4, label: '查看建议并决策' }, { key: 5, label: '执行反馈' }
  ];
  // 要追踪的任务状态（含失败与等待离线结果：这两态此前流程条直接消失，使用者不知道下一步）
  var FLOW_TRACKED_STATUSES = ['draft', 'ready_for_review', 'calling_model', 'analysis_failed', 'awaiting_offline_result',
    'result_generated', 'awaiting_expert_decision', 'decision_finalized', 'awaiting_feedback'];

  // 任务状态 → { stage, next 文案, act 动作, wait 是否等待态 }；没有任务 → 第 1 步
  function flowStageOf(status) {
    switch (status) {
      case 'draft':                    return { stage: 2, next: '开始分析', act: 'start', wait: false };
      case 'ready_for_review':         return { stage: 3, next: '继续开始分析', act: 'start', wait: false };
      case 'calling_model':            return { stage: 3, next: 'AI 分析中，请稍候', act: '', wait: true };
      case 'analysis_failed':          return { stage: 3, next: '查看原因并重试', act: 'retry', wait: false };
      case 'awaiting_offline_result':  return { stage: 3, next: '导入离线结果', act: 'offline', wait: false };
      case 'result_generated':         return { stage: 4, next: '查看分析建议', act: 'decision', wait: false };
      case 'awaiting_expert_decision': return { stage: 4, next: '查看建议并决策', act: 'decision', wait: false };
      case 'decision_finalized':       return { stage: 5, next: '填写执行反馈', act: 'feedback', wait: false };
      case 'awaiting_feedback':        return { stage: 5, next: '填写执行反馈', act: 'feedback', wait: false };
      default: return null; // 已完成/复盘/归档 → 不在向导范围
    }
  }
  window.flowStageOf = flowStageOf;
  window.FLOW_STAGES = FLOW_STAGES;

  var guideGeneration = 0;
  window.renderFlowGuide = async function () {
    var generation = ++guideGeneration;
    var visit = window._pageVisit;
    var actor = window.currentUserInfo;
    var bar = document.getElementById('flowGuideBar');
    if (!bar) return;
    // 三个作业页显示（编辑器全屏、配置页不显示）；不再按角色过滤
    if (FLOW_GUIDE_PAGES.indexOf(currentPage) === -1) { bar.style.display = 'none'; return; }

    bar.style.display = 'none';
    bar.innerHTML = '';
    var focus = null;
    try {
      var res = await window.api.task.list({ task_statuses: FLOW_TRACKED_STATUSES, limit: 50, offset: 0 });
      var tasks = (res && res.tasks) ? res.tasks : (Array.isArray(res) ? res : []);
      tasks.sort(function (a, b) { return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')); });
      focus = tasks[0] || null;
    } catch (e) { /* 离线/失败：退化为导入或录入数据引导 */ }

    if (generation !== guideGeneration || actor !== window.currentUserInfo || visit !== window._pageVisit ||
        (visit && !_isPageVisit(visit)) || bar !== document.getElementById('flowGuideBar')) return;
    var curStage, nextLabel, act, taskId, taskName, waiting;
    if (!focus) {
      curStage = 1; nextLabel = t('导入或录入数据'); act = 'import'; taskId = 0; taskName = ''; waiting = false;
    } else {
      var info = flowStageOf(focus.task_status);
      if (!info) { bar.style.display = 'none'; return; } // 焦点任务已完成 → 不打扰
      curStage = info.stage; nextLabel = t(info.next); act = info.act; waiting = info.wait;
      taskId = focus.id; taskName = focus.task_name || focus.task_code || ('#' + focus.id);
    }

    var steps = FLOW_STAGES.map(function (s) {
      var state = s.key < curStage ? 'done' : (s.key === curStage ? 'active' : 'todo');
      return '<div class="flow-step flow-' + state + '">' +
        '<span class="flow-step-no">' + (state === 'done' ? '✓' : s.key) + '</span>' +
        '<span class="flow-step-label">' + t(s.label) + '</span>' +
      '</div>';
    }).join('<span class="flow-arrow">›</span>');

    var ctx = focus
      ? '<span class="flow-ctx">' + t('当前任务：') + escapeHtml(taskName) + '</span>'
      : '<span class="flow-ctx">' + t('还没有进行中的任务') + '</span>';
    var btn = waiting
      ? '<button class="btn btn-outline btn-sm" disabled>' + nextLabel + '</button>'
      : '<button class="btn btn-primary btn-sm" ' + gwAction('app.flowGuideContinue', taskId, act) + '>' + nextLabel + ' ›</button>';

    bar.innerHTML = '<div class="flow-guide-inner"><div class="flow-steps">' + steps + '</div><div class="flow-spacer"></div>' + ctx + btn + '</div>';
    bar.style.display = 'block';
  };

  window.flowGuideContinue = function (taskId, act) {
    switch (act) {
      case 'import':   window._dgPipelineView = 'operator'; switchPage('page-data-gateway'); break;
      case 'start':    if (typeof window.startTaskAnalysis === 'function') window.startTaskAnalysis(taskId); else switchPage('page-task-center'); break;
      case 'retry':    if (typeof window.retryCallModel === 'function') window.retryCallModel(taskId); else switchPage('page-task-center'); break;
      case 'offline':  if (typeof window.showReceiveOfflineResultModal === 'function') window.showReceiveOfflineResultModal(taskId); else switchPage('page-task-center'); break;
      case 'decision': window.openDecisionForTask(taskId); break;
      case 'feedback': switchPage('page-feedback-center'); break;
      default: break;
    }
  };
})();
