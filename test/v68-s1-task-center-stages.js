'use strict';

/**
 * V6.8 S1-5 · 任务找得到、任何阶段可克隆（复审 F12）。
 *
 * 此前任务中心默认只列分析阶段，任务一旦进了「决策分析 / 反馈与验证」就从列表里消失，
 * 状态筛选里还留着一个已迁出的「已生成」选项；决策页没有「再分析一次」的入口。本门在 vm 沙盘里加载真实页面脚本：
 *   ① 状态下拉有「全部阶段」，且不再有已迁出的「已生成」；
 *   ② 选「全部阶段」→ 不限状态；选具体状态 → 单状态；默认 → 仍只分析阶段；
 *   ③ 每行显示「所在页面」：分析阶段是纯文字，决策/反馈阶段是可点击跳转；
 *   ④ 点击跳转：决策阶段直接打开该任务的决策页，反馈阶段进反馈与验证；
 *   该挡的仍挡：
 *   ⑤ 默认视图仍不列出决策阶段任务（D3/#10 防止同一任务在两个中心双现）；
 *   ⑥ 决策页「克隆」复用任务中心已修好的克隆（后端 task.clone），成功后跳到任务中心而不是在决策页里重绘任务列表；
 *      克隆失败不跳页、给出提示。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadRenderer } = require('./helpers/renderer-vm');

let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

const STATUS_LABELS = {
  draft: '草稿', ready_for_review: '待分析', calling_model: '调用中', awaiting_offline_result: '等待离线结果',
  analysis_failed: '分析失败', result_generated: '结果已生成', awaiting_expert_decision: '待专家决策',
  decision_finalized: '决策已定', awaiting_feedback: '待反馈', feedback_completed: '反馈完成',
  reviewing: '复盘中', review_completed: '复盘完成', archived: '已归档',
};

function boot(tasks, extra) {
  const state = { listCalls: [], pages: [], cloneCalls: [] };
  const el = { innerHTML: '', querySelector: () => ({}) };
  const filter = { keyword: '', task_type: '', task_status: '', task_statuses: null, stageLabel: '', page: 1, pageSize: 20, total: 0 };
  const env = loadRenderer(
    ['src/renderer/pages/page-task-center.js', 'src/renderer/pages/page-decision-center.js'],
    Object.assign({
      getPageContentEl: () => el,
      showSkeleton: () => {},
      gwEmpty: () => '<div class="empty"></div>',
      formatDate: (v) => String(v || ''),
      formatUtcDate: (v) => String(v || ''),
      taskListFilter: filter,
      currentPageSize: 20,
      currentOperatorName: '测试员',
      taskTypeLabels: { goal_achievement: '目标达成' },
      taskStatusLabels: STATUS_LABELS,
      taskStatusTags: {},
      switchPage: (id) => { state.pages.push(id); },
      window: {
        api: {
          graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: 'p1', process_name: '演示工艺' }] }) },
          task: {
            list: async (params) => { state.listCalls.push(params); return { tasks, total: tasks.length }; },
            clone: async (...args) => { state.cloneCalls.push(args); if (state.cloneFails) throw new Error('clone failed'); return { ok: true }; },
          },
        },
      },
    }, extra || {}),
  );
  return { env, el, state, filter };
}

const row = (id, status) => ({ id, task_code: 'T' + id, task_name: '任务' + id, task_type: 'goal_achievement', task_status: status, process_code: 'p1', created_at: '2026-09-29', creator_name: '张三', confidentiality_level: 'normal' });
const ALL = Object.keys(STATUS_LABELS).map((s, i) => row(i + 1, s));

(async () => {
  await test('① 状态下拉有「全部阶段」，不再有已迁出的「已生成」', async () => {
    const { env, el } = boot(ALL);
    await env.call('renderTaskCenter');
    const select = (el.innerHTML.match(/<select class="gw-select" style="width:150px" id="tlStatus"[\s\S]*?<\/select>/) || [])[0] || '';
    assert.ok(select.includes('>全部阶段<'), '缺少「全部阶段」');
    assert.ok(select.includes('>全部分析阶段<'), '默认「全部分析阶段」应保留');
    assert.ok(!select.includes('value="result_generated"') && !select.includes('>已生成<'), '已迁出的「已生成」应删除');
  });

  await test('② 「全部阶段」不限状态；具体状态走单状态；默认只分析阶段', async () => {
    const a = boot(ALL); a.filter.task_status = '__all_stages__';
    await a.env.call('renderTaskCenter');
    assert.ok(!('task_status' in a.state.listCalls[0]) || a.state.listCalls[0].task_status === undefined);
    assert.ok(!a.state.listCalls[0].task_statuses, '全部阶段不应带状态列表');
    const b = boot(ALL); b.filter.task_status = 'draft';
    await b.env.call('renderTaskCenter');
    assert.strictEqual(b.state.listCalls[0].task_status, 'draft');
    const c = boot(ALL);
    await c.env.call('renderTaskCenter');
    assert.strictEqual(JSON.stringify(c.state.listCalls[0].task_statuses), JSON.stringify(['draft', 'ready_for_review', 'calling_model', 'awaiting_offline_result', 'analysis_failed']));
  });

  await test('③ 每行显示「所在页面」；分析阶段纯文字，决策/反馈阶段可点击', async () => {
    const { env, el } = boot(ALL); env.context.taskListFilter.task_status = '__all_stages__';
    await env.call('renderTaskCenter');
    assert.ok(el.innerHTML.includes('<th>所在页面</th>'));
    const cell = (id) => (el.innerHTML.match(new RegExp(`data-act="task.gotoStagePage" data-arg="${id},(\\w+)"[^>]*>([^<]*)`)) || []);
    assert.strictEqual(cell(6)[1] + '|' + cell(6)[2].trim(), 'decision|决策分析 →', '结果已生成 → 决策分析');
    assert.strictEqual(cell(7)[1], 'decision', '待专家决策 → 决策分析');
    for (const id of [8, 9, 10, 11, 12, 13]) assert.strictEqual(cell(id)[1], 'feedback', `任务 ${id} 应指向反馈与验证`);
    assert.strictEqual(cell(1)[1], undefined, '分析阶段的任务在本页，不需要跳转链接');
    assert.ok(el.innerHTML.includes('>分析任务<'));
  });

  await test('④ 点击跳转：决策阶段直接打开该任务的决策页，反馈阶段进反馈与验证', async () => {
    const { env, state } = boot(ALL);
    env.actions['task.gotoStagePage'](6, 'decision');
    assert.strictEqual(JSON.stringify(state.pages), JSON.stringify(['page-decision-center']));
    assert.strictEqual(env.window.currentDecisionTaskId === undefined ? env.context.currentDecisionTaskId : env.window.currentDecisionTaskId, 6, '应把该任务设为当前决策任务');
    env.actions['task.gotoStagePage'](9, 'feedback');
    assert.strictEqual(state.pages[1], 'page-feedback-center');
  });

  await test('⑤ 该挡的仍挡：默认视图仍不列出决策阶段任务（不与决策中心双现）', async () => {
    const { env, state } = boot(ALL);
    await env.call('renderTaskCenter');
    const statuses = state.listCalls[0].task_statuses;
    assert.ok(statuses && statuses.indexOf('result_generated') < 0 && statuses.indexOf('awaiting_expert_decision') < 0);
  });

  await test('⑥ 决策页克隆：调用后端 task.clone，成功跳到任务中心；失败不跳页', async () => {
    const ok = boot(ALL);
    await ok.env.actions['dec.cloneTask'](6);
    assert.strictEqual(ok.state.cloneCalls.length, 1);
    assert.strictEqual(ok.state.cloneCalls[0][0], 6);
    assert.strictEqual(JSON.stringify(ok.state.pages), JSON.stringify(['page-task-center']), '成功后应跳到任务中心');
    const bad = boot(ALL); bad.state.cloneFails = true;
    await bad.env.actions['dec.cloneTask'](6);
    assert.strictEqual(bad.state.pages.length, 0, '克隆失败不应跳页');
    assert.ok(bad.env.toasts.some((t) => t.type === 'error'), '克隆失败应提示');
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'page-decision-center.js'), 'utf8');
    assert.ok(/dec\.cloneTask/.test(src) && /克隆任务（用同样数据再分析）/.test(src), '决策详情顶栏应有克隆按钮');
  });

  console.log(`[V68-S1-TASK-CENTER-STAGES] ${passed}/${passed + failed} 通过`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
