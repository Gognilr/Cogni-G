'use strict';

/**
 * V6.8 S1-3 · 选择模型与发送方式：多个启用模型时默认只勾默认模型。
 *
 * 此前每个启用的模型都默认勾上，操作员一路点「继续分析」，同一次分析就并行调了所有付费模型。
 * 本门在 vm 沙盘里加载真实的 page-task-center.js，渲染弹窗并断言：
 *   ① 有默认模型 → 只勾默认；② 没有默认 → 只勾第一项；③ 只有一个模型 → 勾上它；未启用的不出现；
 *   ④ 「在线直发 / 离线导出」来回切换后，切回在线仍只勾默认模型（不会把全部重新勾上）；
 *   该挡的仍挡：
 *   ⑤ 一个都不勾 → 拒绝继续（不写外发授权、不进入分析）；
 *   ⑥ 使用者手动多勾 → 仍可多模型并行（能力没有被拿掉，只是不再默认）。
 */
const assert = require('assert');
const { loadRenderer } = require('./helpers/renderer-vm');

let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

// 正向默认选择使用可在线调用的 Provider；无凭据反例由 OBS-5 专项门覆盖。
const provider = (id, extra) => Object.assign({ id, name: '模型' + id, model_name: 'm-' + id, provider_type: 'cloud', api_key_configured: true, enabled: true, is_default: false }, extra);

function boot(providers, doc) {
  const calls = { update: [], submit: [], caps: [], queue: [] };
  const env = loadRenderer(['src/renderer/pages/page-task-center.js'], {
    document: doc || { getElementById: () => null, querySelectorAll: () => [] },
    currentOperatorName: '测试员', currentPage:'page-dashboard',
    requestCapabilityToken: async op=>{ calls.caps.push(op); return 'fixture-cap'; },
    window: {
      api: {
        model: { listProviders: async () => providers, enqueue: async (...args)=>{ calls.queue.push(args); return {success:true,position:0}; } },
        task: { update: async (...a) => { calls.update.push(a); return { ok: true }; }, transition: async (...a) => { calls.submit.push(a); return { ok: true }; } },
      },
    },
  });
  return { env, calls };
}

function checkedIds(html) {
  return [...html.matchAll(/<input type="checkbox" class="provider-cb" value="([^"]*)"([^>]*)>/g)]
    .filter((m) => /\bchecked\b/.test(m[2])).map((m) => m[1]);
}
function allIds(html) {
  return [...html.matchAll(/<input type="checkbox" class="provider-cb" value="([^"]*)"/g)].map((m) => m[1]);
}

(async () => {
  await test('① 有默认模型 → 只勾默认模型', async () => {
    const { env } = boot([provider('a'), provider('b', { is_default: true }), provider('c'), provider('d', { enabled: false })]);
    await env.call('chooseOutboundMethod', 1);
    const html = env.modals[0].body;
    assert.deepStrictEqual(allIds(html), ['a', 'b', 'c'], '未启用的模型不应出现');
    assert.deepStrictEqual(checkedIds(html), ['b']);
  });

  await test('② 没有默认模型 → 只勾第一项', async () => {
    const { env } = boot([provider('a'), provider('b')]);
    await env.call('chooseOutboundMethod', 1);
    assert.deepStrictEqual(checkedIds(env.modals[0].body), ['a']);
  });

  await test('③ 只有一个启用模型 → 勾上它', async () => {
    const { env } = boot([provider('only')]);
    await env.call('chooseOutboundMethod', 1);
    assert.deepStrictEqual(checkedIds(env.modals[0].body), ['only']);
  });

  await test('④ 在线/离线来回切换后，切回在线仍只勾默认模型', async () => {
    const boxes = [
      { value: 'a', checked: true, getAttribute: () => null },
      { value: 'b', checked: true, getAttribute: (k) => (k === 'data-default' ? '1' : null) },
      { value: 'c', checked: true, getAttribute: () => null },
    ];
    const radio = { checked: false };
    const doc = { getElementById: (id) => (id === 'chkDoOnline' ? radio : null), querySelectorAll: () => boxes };
    const { env } = boot([provider('a')], doc);
    radio.checked = false; env.call('toggleSendMethod');
    assert.deepStrictEqual(boxes.filter((b) => b.checked).map((b) => b.value), [], '切到离线导出应全部取消');
    radio.checked = true; env.call('toggleSendMethod');
    assert.deepStrictEqual(boxes.filter((b) => b.checked).map((b) => b.value), ['b'], '切回在线只应勾默认模型');
  });

  await test('⑤ 该挡的仍挡：一个都不勾 → 拒绝继续，不写外发授权', async () => {
    const doc = {
      getElementById: (id) => (id === 'chkDoOnline' ? { checked: true } : id === 'chkExportCDP' ? { checked: false } : null),
      querySelectorAll: () => [],
    };
    const { env, calls } = boot([provider('a')], doc);
    await env.call('executeSubmitTask', 1);
    assert.ok(env.toasts.some((t) => /请至少勾选一个大模型/.test(t.message)), '应提示至少勾选一个模型');
    assert.strictEqual(calls.update.length, 0, '未勾选模型时不得写外发授权');
    assert.deepStrictEqual([calls.caps.length,calls.queue.length],[0,0]);
  });

  await test('⑥ 使用者手动多勾 → 仍可多模型并行（能力保留，只是不再默认）', async () => {
    const doc = {
      getElementById: (id) => (id === 'chkDoOnline' ? { checked: true } : id === 'chkExportCDP' ? { checked: false } : null),
      querySelectorAll: (sel) => (sel === '.provider-cb:checked' ? [{ value: 'a' }, { value: 'b' }] : []),
    };
    const { env, calls } = boot([provider('a'), provider('b', { is_default: true })], doc);
    await env.call('executeSubmitTask', 1);
    assert.ok(!env.toasts.some((t) => /请至少勾选一个大模型/.test(t.message)), '手动勾选 2 个模型不应被拦');
    assert.strictEqual(calls.update.length,0,'选择模型不是外发确认，不得提前写授权');
    assert.deepStrictEqual(calls.caps,['model:enqueue']);
    assert.strictEqual(calls.queue.length,1);
    const [id,actor,cap,ids]=calls.queue[0];
    assert.deepStrictEqual([id,actor,cap,Array.from(ids)],[1,'测试员','fixture-cap',['a','b']]);
  });

  console.log(`[V68-S1-MODEL-DEFAULT-CHECK] ${passed}/${passed + failed} 通过`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
