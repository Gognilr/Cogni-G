'use strict';

/**
 * V6.8 S2-1 · 流程条对所有角色显示，阶段按 V6.8 旅程，覆盖失败 / 离线态（复审 F4）；三步向导对所有角色默认开启。
 *
 * 此前流程条只有操作员能看到（管理员一个人用系统时反而没有引导），阶段仍是旧的「建任务→录入数据→提交分析」，
 * 分析失败与等待离线结果两态流程条直接消失。本门在 vm 沙盘里加载真实的 flow-guide.js：
 *   ① 管理员与操作员都渲染，阶段依次为「导入或录入数据 → 建任务 → 开始分析 → 查看建议并决策 → 执行反馈」；
 *   ② 没有任务 → 第 1 步，「导入或录入数据」直达三步导入视图；
 *   ③ 草稿 → 第 2 步，「开始分析」走 S1-2 的统一入口（startTaskAnalysis）；
 *   ④ 分析失败 → 「查看原因并重试」；等待离线结果 → 「导入离线结果」；分析中 → 禁用按钮；
 *   ⑤ 决策 / 反馈阶段各自跳到对应页面；
 *   该挡的仍挡：
 *   ⑥ 只在三个作业页显示（编辑器、配置页不显示）；焦点任务已完成 → 不打扰；
 *   ⑦ 读取任务失败 → 退化为第 1 步引导，不抛错；
 *   ⑧ 追踪的状态清单含失败与离线态，且不含已完成 / 归档；
 *   ⑨ 三步向导默认对所有角色开启，源码里不再按角色分支。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

function boot({ page = 'page-task-center', role = 'admin', tasks = [], listFails = false } = {}) {
  const bar = { style: {}, innerHTML: '' };
  const calls = { list: [], switched: [], start: [], retry: [], offline: [], decision: [] };
  const env = loadRenderer(['src/renderer/pages/flow-guide.js'], {
    currentPage: page,
    currentUserInfo: { role },
    document: { getElementById: (id) => (id === 'flowGuideBar' ? bar : null) },
    switchPage: (p) => { calls.switched.push(p); },
    window: {
      openDecisionForTask: (id) => { calls.decision.push(id); },
      api: { task: { list: async (q) => { calls.list.push(q); if (listFails) throw new Error('offline'); return { tasks }; } } },
      startTaskAnalysis: (id) => { calls.start.push(id); },
      retryCallModel: (id) => { calls.retry.push(id); },
      showReceiveOfflineResultModal: (id) => { calls.offline.push(id); },
    },
  });
  return { env, bar, calls };
}
const task = (id, status, at) => ({ id, task_name: '任务' + id, task_status: status, updated_at: at || '2026-09-29 10:00:00' });
const activeStage = (html) => (html.match(/flow-active">\s*<span class="flow-step-no">(\d)</) || [])[1];
const argOf = (html) => (html.match(/data-act="app.flowGuideContinue" data-arg="([^"]*)"/) || [])[1];

(async () => {
  await test('① 管理员与操作员都渲染，阶段按 V6.8 旅程', async () => {
    for (const role of ['admin', 'operator']) {
      const { env, bar } = boot({ role });
      await env.window.renderFlowGuide();
      assert.strictEqual(bar.style.display, 'block', `${role} 应显示流程条`);
      const labels = [...bar.innerHTML.matchAll(/flow-step-label">([^<]+)</g)].map((m) => m[1]);
      assert.deepStrictEqual(labels, ['导入或录入数据', '建任务', '开始分析', '查看建议并决策', '执行反馈']);
    }
  });

  await test('② 没有任务 → 第 1 步，直达三步导入视图', async () => {
    const { env, bar, calls } = boot({ tasks: [] });
    await env.window.renderFlowGuide();
    assert.strictEqual(activeStage(bar.innerHTML), '1');
    assert.ok(bar.innerHTML.includes('还没有进行中的任务'));
    const [id, act] = argOf(bar.innerHTML).split(',');
    env.window.flowGuideContinue(Number(id), act);
    assert.strictEqual(env.window._dgPipelineView, 'operator');
    assert.deepStrictEqual(calls.switched, ['page-data-gateway']);
  });

  await test('③ 草稿 → 第 2 步，「开始分析」走统一入口', async () => {
    const { env, bar, calls } = boot({ tasks: [task(7, 'draft')] });
    await env.window.renderFlowGuide();
    assert.strictEqual(activeStage(bar.innerHTML), '2');
    assert.ok(bar.innerHTML.includes('开始分析 ›'));
    const [id, act] = argOf(bar.innerHTML).split(',');
    env.window.flowGuideContinue(Number(id), act);
    assert.deepStrictEqual(calls.start, [7]);
  });

  await test('④ 分析失败 / 等待离线结果 / 分析中', async () => {
    let s = boot({ tasks: [task(8, 'analysis_failed')] });
    await s.env.window.renderFlowGuide();
    assert.strictEqual(activeStage(s.bar.innerHTML), '3');
    assert.ok(s.bar.innerHTML.includes('查看原因并重试'));
    let [id, act] = argOf(s.bar.innerHTML).split(',');
    s.env.window.flowGuideContinue(Number(id), act);
    assert.deepStrictEqual(s.calls.retry, [8]);

    s = boot({ tasks: [task(9, 'awaiting_offline_result')] });
    await s.env.window.renderFlowGuide();
    assert.ok(s.bar.innerHTML.includes('导入离线结果'));
    [id, act] = argOf(s.bar.innerHTML).split(',');
    s.env.window.flowGuideContinue(Number(id), act);
    assert.deepStrictEqual(s.calls.offline, [9]);

    s = boot({ tasks: [task(10, 'calling_model')] });
    await s.env.window.renderFlowGuide();
    assert.ok(/<button class="btn btn-outline btn-sm" disabled>AI 分析中，请稍候/.test(s.bar.innerHTML), '分析中按钮应禁用');
    assert.strictEqual(argOf(s.bar.innerHTML), undefined);
  });

  await test('⑤ 决策 / 反馈阶段跳到对应页面', async () => {
    let s = boot({ tasks: [task(11, 'awaiting_expert_decision')] });
    await s.env.window.renderFlowGuide();
    assert.strictEqual(activeStage(s.bar.innerHTML), '4');
    let [id, act] = argOf(s.bar.innerHTML).split(',');
    s.env.window.flowGuideContinue(Number(id), act);
    assert.deepStrictEqual(s.calls.decision, [11]);

    s = boot({ tasks: [task(12, 'awaiting_feedback')] });
    await s.env.window.renderFlowGuide();
    assert.strictEqual(activeStage(s.bar.innerHTML), '5');
    [id, act] = argOf(s.bar.innerHTML).split(',');
    s.env.window.flowGuideContinue(Number(id), act);
    assert.deepStrictEqual(s.calls.switched, ['page-feedback-center']);
  });

  await test('⑥ 该挡的仍挡：非作业页不显示；焦点任务已完成不打扰', async () => {
    for (const page of ['page-task-data-editor', 'page-settings', 'page-model-config']) {
      const { env, bar, calls } = boot({ page, tasks: [task(1, 'draft')] });
      await env.window.renderFlowGuide();
      assert.strictEqual(bar.style.display, 'none', `${page} 不应显示流程条`);
      assert.strictEqual(calls.list.length, 0, '非作业页不应白查任务');
    }
    const { env, bar } = boot({ tasks: [task(2, 'review_completed')] });
    await env.window.renderFlowGuide();
    assert.strictEqual(bar.style.display, 'none');
  });

  await test('⑦ 读取任务失败 → 退化为第 1 步引导，不抛错', async () => {
    const { env, bar } = boot({ listFails: true });
    await env.window.renderFlowGuide();
    assert.strictEqual(bar.style.display, 'block');
    assert.strictEqual(activeStage(bar.innerHTML), '1');
  });

  await test('⑧ 追踪状态含失败与离线态，不含已完成 / 归档', async () => {
    const { env, calls } = boot({});
    await env.window.renderFlowGuide();
    const statuses = calls.list[0].task_statuses;
    for (const st of ['analysis_failed', 'awaiting_offline_result', 'draft', 'awaiting_feedback']) assert.ok(statuses.includes(st), st);
    for (const st of ['review_completed', 'archived', 'feedback_completed']) assert.ok(!statuses.includes(st), st);
  });

  await test('⑨ 三步向导默认对所有角色开启；app.js 不再有仅操作员条件', async () => {
    const editor = fs.readFileSync(path.join(root, 'src/renderer/pages/page-task-data-editor.js'), 'utf8');
    const fn = editor.match(/function _isEditorWizardMode\(\) \{[\s\S]*?\n\}/)[0];
    assert.ok(!/isOperatorRole|role/.test(fn), '向导默认值不应再按角色分支');
    assert.ok(/return true;/.test(fn));
    const flow = fs.readFileSync(path.join(root, 'src/renderer/pages/flow-guide.js'), 'utf8');
    assert.ok(!/isOperatorRole/.test(flow), '流程条不应再按角色过滤');
    const app = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
    assert.ok(!/window\.renderFlowGuide\s*=|_flowStageOf/.test(app), 'app.js 不应保留旧的流程条实现');
    assert.ok(/'app\.flowGuideContinue'/.test(app), '动作注册必须保留');
    assert.ok(fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8').includes('pages/flow-guide.js'), 'index.html 必须加载 flow-guide.js');
  });

  console.log(`[V68-S2-FLOW-GUIDE] ${passed}/${passed + failed} 通过`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
