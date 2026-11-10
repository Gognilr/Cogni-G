'use strict';

/**
 * V6.8 S1-2 · 「开始分析」统一入口（⚠ 安全：C2 仍是唯一必经的人工确认）。
 *
 * 此前交接结果卡「已关联任务 #N」无出口，草稿行主按钮恒为「录入数据」，一次分析要经过
 * 提交分析 → 衡算确认 → 脱敏策略预览 → 选择模型与方式 → C2 完整外发预览。本门在 vm 沙盘里加载真实的
 * task-readiness.js，对 window.startTaskAnalysis 做行为断言（方案 §4 S1-2 完成门 ①–④ 与反例）：
 *   ① 文件交接任务（单模型、策略全覆盖、该工艺已有确认记录）→ 从结果卡一步到 callModel（C2 由它触发），中间零弹窗；
 *   ② 预览里有未覆盖项 → 仍先弹脱敏策略预览，且不会调用模型（发送本身另有 C3 阻断）；
 *   ③ 该工艺从未有过人工确认的出境 → 仍弹脱敏策略预览；
 *   ④ 未就绪 → 进编辑器并列出缺项，不流转状态、不调用模型；
 *   其余「该挡的仍挡」：
 *   ⑤ 预览/历史查询失败 → 按「需要预览」处理（宁可多弹）；
 *   ⑥ 启用多个模型 / 混合路由 / 沙箱 → 仍弹选择框，不自动调用；
 *   ⑦ 物料衡算有不平衡 → 仍确认一次，确认前不流转、不调用；
 *   ⑧ 使用者主动「调整脱敏策略」→ 无条件先弹预览；
 *   ⑨ 状态机拒绝流转 → 不调用模型；
 *   ⑩ 本地路由 → 走本地分析确认，不外发、不弹脱敏预览；
 *   ⑪ 接线：交接结果卡有「开始分析 / 先看看数据」，草稿行主按钮是「开始分析」，编辑器提交也走同一入口，
 *      编辑器里不再保留第二份就绪判定。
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

const READY_DETAIL = (status) => ({
  task: { id: 5, task_type: 'current_optimization', task_status: status || 'draft' },
  raw_materials: [], device_areas: [{}],
  process_metric_values: [{ actual_value: 501.2, is_external_send: 1 }],
  stage_result_values: [], product_result_values: [], raw_material_metrics: [],
});

/** 组装一次「开始分析」环境：所有页面级依赖都是可观测的桩。 */
function boot(over) {
  over = over || {};
  const log = { transitions: [], calls: [], popups: [], editors: [], preview: 0, choose: 0, local: 0, updates: [], confirms: [] };
  const env = loadRenderer(['src/renderer/pages/task-readiness.js'], {
    currentOperatorName: '测试员',
    currentRoutingPolicy: over.policy || 'cloud_only',
    callModel: async (...a) => { log.calls.push(a); },
    openDesensPreview: () => { log.preview++; },
    chooseOutboundMethod: () => { log.choose++; },
    startLocalAnalysis: () => { log.local++; },
    openTaskDataEditor: (id) => { log.editors.push(id); },
    switchPage: () => {},
    showConfirmModal: (message, onConfirm) => { log.confirms.push({ message, onConfirm }); },
    window: {
      featureVisible: key => key==='offline.cdp' && !!over.offline,
      _sandboxActive: !!over.sandbox,
      runTaskBalanceCheck: over.balance,
      api: {
        task: {
          getDetail: async () => (over.detail === undefined ? READY_DETAIL(over.status) : over.detail),
          transition: async (...a) => { log.transitions.push(a); return over.transitionResult === undefined ? true : over.transitionResult; },
          update: async (...a) => { log.updates.push(a); return { ok: true }; },
        },
        desensitization: {
          previewFull: over.previewFull || (async () => ({ fields: [{ field_code: 'x' }], uncovered_count: 0 })),
          outboundHistory: over.history || (async () => ({ ok: true, data: { confirmed_before: true } })),
        },
        model: { listProviders: async () => over.providers || [{ id: 'p1', enabled: true, provider_type: 'cloud', is_default: true }] },
      },
    },
  });
  // 任何 showModal 都算一次弹窗
  const showModal = env.window.showModal;
  env.window.showModal = (...a) => { log.popups.push(a[0]); return showModal(...a); };
  return { env, log };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

(async () => {
  await test('① 单模型、策略全覆盖、该工艺已有确认记录 → 一步到 callModel，中间零弹窗', async () => {
    const { env, log } = boot();
    const r = await env.call('startTaskAnalysis', 5);
    await flush();
    assert.strictEqual(r.step, 'call-model');
    assert.strictEqual(log.transitions.length, 1);
    assert.strictEqual(log.transitions[0][1], 'ready_for_review');
    assert.strictEqual(log.calls.length, 1, '应恰好调用一次 callModel（C2 完整外发预览由它触发）');
    assert.deepStrictEqual([log.preview, log.choose, log.popups.length, log.confirms.length], [0, 0, 0, 0], '中间不得有任何弹窗');
    assert.strictEqual(log.updates.length, 1, '与选择框路径一样记录外发授权');
  });

  await test('② 预览里有未覆盖项 → 仍先弹脱敏策略预览，不调用模型', async () => {
    const { env, log } = boot({ previewFull: async () => ({ fields: [{ field_code: 'x' }], uncovered_count: 2 }) });
    const r = await env.call('startTaskAnalysis', 5);
    await flush();
    assert.deepStrictEqual([r.step, r.reason], ['policy-preview', 'uncovered']);
    assert.strictEqual(log.preview, 1);
    assert.strictEqual(log.calls.length, 0);
  });

  await test('③ 该工艺从未有过人工确认的出境 → 仍弹脱敏策略预览', async () => {
    const { env, log } = boot({ history: async () => ({ ok: true, data: { confirmed_before: false } }) });
    const r = await env.call('startTaskAnalysis', 5);
    await flush();
    assert.deepStrictEqual([r.step, r.reason], ['policy-preview', 'first_outbound']);
    assert.strictEqual(log.preview, 1);
    assert.strictEqual(log.calls.length, 0);
  });

  await test('④ 未就绪 → 进编辑器并列出缺项，不流转、不调用模型', async () => {
    const detail = READY_DETAIL('draft'); detail.process_metric_values = [];
    const { env, log } = boot({ detail });
    const r = await env.call('startTaskAnalysis', 5);
    assert.strictEqual(r.step, 'readiness');
    assert.ok(r.missing.some((m) => /工艺参数/.test(m)), '缺项应包含工艺参数');
    assert.deepStrictEqual(log.editors, [5]);
    assert.ok(env.toasts.some((t) => /还缺：/.test(t.message) && /工艺参数/.test(t.message)), '应把缺项列给使用者');
    assert.deepStrictEqual([log.transitions.length, log.calls.length], [0, 0]);
  });

  await test('⑤ 预览 / 历史查询失败 → 按「需要预览」处理（宁可多弹）', async () => {
    const a = boot({ previewFull: async () => { throw new Error('boom'); } });
    assert.strictEqual((await a.env.call('startTaskAnalysis', 5)).reason, 'preview_failed');
    const b = boot({ history: async () => { throw new Error('boom'); } });
    assert.strictEqual((await b.env.call('startTaskAnalysis', 5)).reason, 'history_failed');
    const c = boot({ history: async () => ({ ok: false }) });
    assert.strictEqual((await c.env.call('startTaskAnalysis', 5)).reason, 'first_outbound');
    const d = boot({ previewFull: async () => ({ fields: [], uncovered_count: 0 }) });
    assert.strictEqual((await d.env.call('startTaskAnalysis', 5)).reason, 'no_fields');
    await flush();
    for (const x of [a, b, c, d]) assert.strictEqual(x.log.calls.length, 0, '检查失败时不得调用模型');
  });

  await test('⑥ 多个模型 / 混合路由 / 沙箱 / 唯一模型是本地的 → 仍弹选择框，不自动调用', async () => {
    const two = boot({ providers: [{ id: 'a', enabled: true, provider_type: 'cloud' }, { id: 'b', enabled: true, provider_type: 'cloud' }] });
    assert.strictEqual((await two.env.call('startTaskAnalysis', 5)).step, 'choose-model');
    const hybrid = boot({ policy: 'hybrid' });
    assert.strictEqual((await hybrid.env.call('startTaskAnalysis', 5)).step, 'choose-model');
    const sandbox = boot({ sandbox: true });
    assert.strictEqual((await sandbox.env.call('startTaskAnalysis', 5)).step, 'choose-model');
    const localOnly = boot({ providers: [{ id: 'l', enabled: true, provider_type: 'local' }] });
    assert.strictEqual((await localOnly.env.call('startTaskAnalysis', 5)).step, 'choose-model');
    const none = boot({ providers: [] });
    assert.strictEqual((await none.env.call('startTaskAnalysis', 5)).step, 'choose-model');
    for (const x of [two, hybrid, sandbox, localOnly, none]) { assert.strictEqual(x.log.calls.length, 0); assert.strictEqual(x.log.choose, 1); }
  });

  await test('⑦ 物料衡算有不平衡 → 仍确认一次；确认前不流转、不调用；确认后才继续', async () => {
    const { env, log } = boot({ balance: async () => ({ violations: [{}, {}] }) });
    const r = await env.call('startTaskAnalysis', 5);
    assert.strictEqual(r.step, 'balance-confirm');
    assert.strictEqual(log.confirms.length, 1);
    assert.ok(/2 处不平衡/.test(log.confirms[0].message));
    assert.deepStrictEqual([log.transitions.length, log.calls.length], [0, 0], '确认前不得流转或调用');
    await log.confirms[0].onConfirm();
    await flush();
    assert.deepStrictEqual([log.transitions.length, log.calls.length], [1, 1], '确认后才继续');
  });

  await test('⑧ 使用者主动「调整脱敏策略」→ 无条件先弹预览（即使全覆盖且有确认记录）', async () => {
    const { env, log } = boot();
    const r = await env.call('startTaskAnalysis', 5, { adjustPolicy: true });
    await flush();
    assert.deepStrictEqual([r.step, r.reason], ['policy-preview', 'user_requested']);
    assert.deepStrictEqual([log.preview, log.calls.length], [1, 0]);
  });

  await test('⑨ 状态机拒绝流转 → 不调用模型', async () => {
    const { env, log } = boot({ transitionResult: false });
    const r = await env.call('startTaskAnalysis', 5);
    assert.strictEqual(r.step, 'transition');
    assert.deepStrictEqual([log.calls.length, log.preview, log.choose], [0, 0, 0]);
    assert.ok(env.toasts.some((t) => t.type === 'error'));
  });

  await test('⑩ 本地路由 → 走本地分析确认，不弹脱敏预览、不选模型、不直接调用', async () => {
    const { env, log } = boot({ policy: 'local_only' });
    const r = await env.call('startTaskAnalysis', 5);
    assert.strictEqual(r.step, 'local');
    assert.deepStrictEqual([log.local, log.preview, log.choose, log.calls.length], [1, 0, 0, 0]);
  });

  await test('⑪ 接线：结果卡「开始分析/先看看数据」、草稿行主按钮、编辑器同一入口，编辑器不留第二份就绪判定', async () => {
    const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
    const panel = read('src/renderer/pages/data-gateway/operator-import-panel.js');
    assert.ok(/op\.startAnalysis[\s\S]{0,200}开始分析/.test(panel) && /op\.viewTaskData[\s\S]{0,200}先看看数据/.test(panel), '交接结果卡缺少「开始分析 / 先看看数据」');
    const center = read('src/renderer/pages/page-task-center.js');
    assert.ok(/st === 'draft'\) primary = [^\n]*task\.startAnalysis[^\n]*开始分析/.test(center), '草稿行主按钮应是「开始分析」');
    assert.ok(/'task\.startAnalysis': function \(tid\) \{ return window\.startTaskAnalysis\(tid\); \}/.test(center));
    const editor = read('src/renderer/pages/page-task-data-editor.js');
    assert.ok(/return window\.startTaskAnalysis\(taskId\)/.test(editor), '编辑器「提交分析」应走同一入口');
    assert.ok(!/function _computeSubmissionReadiness/.test(editor), '编辑器里不得再保留第二份就绪判定');
    const readiness = read('src/renderer/pages/task-readiness.js');
    assert.ok(/function _computeSubmissionReadiness\(detail\)/.test(readiness));
    const html = read('src/renderer/index.html');
    const at = html.indexOf('pages/task-readiness.js');
    for (const later of ['pages/page-task-center.js', 'pages/data-gateway/operator-import-panel.js', 'pages/page-task-data-editor.js']) {
      assert.ok(at > 0 && at < html.indexOf(later), `task-readiness.js 必须先于 ${later} 加载`);
    }
  });

  await test('T9_SINGLE_CLOUD_WITH_OFFLINE_LICENSE_ALWAYS_SHOWS_METHOD_CHOICE', async()=>{
    const x=boot({offline:true});await x.env.window.startTaskAnalysis(5);
    assert.equal(x.log.choose,1);assert.equal(x.log.calls.length,0);
  });
  console.log(`[V68-S1-START-ANALYSIS] ${passed}/${passed + failed} 通过`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
