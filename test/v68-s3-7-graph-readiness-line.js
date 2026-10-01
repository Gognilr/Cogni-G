'use strict';

/**
 * V6.8 S3-7 · 驾驶舱一行「图谱可用于分析」。
 *
 *   ① 只看基础就绪（拓扑 / 边分类 / 测点 / 计量质量 / 外发治理）：基础全就绪 → ✓；
 *      该挡的仍挡（E4 口径）：只有进阶项（模型覆盖 / 衡算 / 版本）阻断时，**不得**显示为「还缺」；
 *   ② 基础项有 BLOCKED / WARNING → 「还缺 N 项」按钮，N = 基础项里的阻断 + 警告数；状态不是 READY 至少算 1 项；
 *   ③ 卡片：没有工艺 / 读不到 → 不显示（不虚报就绪）；工艺名进 HTML 前转义；按钮带工艺编码；
 *   ④ 读取：每个工艺调一次 getReadiness；单个工艺读取失败只少这一行；
 *   ⑤ 点击直达：动作写入待办工艺并切到工艺图谱页；图谱页渲染完消费待办 → 切到该工艺、组态视图、打开组态检查，且只消费一次。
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
const check = (key, status) => ({ key, status });
const BASE = ['TOPOLOGY_SCOPE', 'EDGE_CLASSIFICATION', 'MEASUREMENT_BINDING', 'MEASUREMENT_QUALITY', 'EXTERNAL_GOVERNANCE'];

function boot(api) {
  const pages = [];
  const env = loadRenderer(['src/renderer/pages/page-dashboard.js'], { switchPage: (id) => pages.push(id), window: { api: api || {} } });
  return { env, pages };
}

(async () => {
  await test('① 基础全就绪 → ✓；只有进阶项阻断不算「还缺」', async () => {
    const { env } = boot();
    const allReady = { base_readiness_status: 'READY', checks: BASE.map((k) => check(k, 'READY')) };
    assert.deepStrictEqual(JSON.parse(JSON.stringify(env.window.dashGraphReadinessRow({ process_code: 'fcc', data: allReady }))), { process_code: 'fcc', ready: true, missing: 0 });
    const advancedBlocked = { base_readiness_status: 'READY', checks: [...BASE.map((k) => check(k, 'READY')), check('MODEL_COVERAGE', 'BLOCKED'), check('BALANCE_CONSTRAINTS', 'BLOCKED')] };
    assert.strictEqual(env.window.dashGraphReadinessRow({ process_code: 'fcc', data: advancedBlocked }).ready, true, '模型覆盖 / 衡算属进阶项，不得让基础就绪显示为还缺');
  });

  await test('② 基础项阻断 / 警告 → 还缺 N 项；非 READY 至少 1 项', async () => {
    const { env } = boot();
    const twoMissing = { base_readiness_status: 'BLOCKED', checks: [check('TOPOLOGY_SCOPE', 'READY'), check('MEASUREMENT_BINDING', 'BLOCKED'), check('MEASUREMENT_QUALITY', 'WARNING'), check('MODEL_COVERAGE', 'BLOCKED')] };
    const row = env.window.dashGraphReadinessRow({ process_code: 'fcc', data: twoMissing });
    assert.strictEqual(row.ready, false);
    assert.strictEqual(row.missing, 2, '只数基础项');
    const noChecks = env.window.dashGraphReadinessRow({ process_code: 'x', data: { base_readiness_status: 'WARNING', checks: [] } });
    assert.deepStrictEqual([noChecks.ready, noChecks.missing], [false, 1]);
  });

  await test('③ 卡片：无工艺不显示；名字转义；按钮带工艺编码与直达动作', async () => {
    const { env } = boot();
    const line = env.context._graphReadinessLine;
    assert.strictEqual(line([]), '');
    assert.strictEqual(line(null), '');
    const html = line([
      { process_code: 'fcc', process_name: '催化<裂化>', data: { base_readiness_status: 'READY', checks: BASE.map((k) => check(k, 'READY')) } },
      { process_code: 'ec', process_name: '乙烯', data: { base_readiness_status: 'BLOCKED', checks: [check('MEASUREMENT_BINDING', 'BLOCKED')] } },
    ]);
    assert.ok(html.includes('催化&lt;裂化&gt;') && !html.includes('催化<裂化>'), '工艺名必须转义');
    assert.ok(html.includes('✓'));
    assert.ok(/data-act="dash\.graphReadinessCheck" data-arg="ec"/.test(html), '缺项工艺应有直达按钮');
    assert.ok(!/data-arg="fcc"/.test(html), '就绪工艺不需要按钮');
  });

  await test('④ 读取：每个工艺一次；单个失败只少一行；读不到工艺清单返回空', async () => {
    const calls = [];
    const { env } = boot({ graph: {
      listProcesses: async () => ({ ok: true, data: [{ process_code: 'fcc', process_name: '催化裂化' }, { process_code: 'bad', process_name: '坏' }] }),
      getReadiness: async (pc) => { calls.push(pc); if (pc === 'bad') throw new Error('boom'); return { ok: true, data: { base_readiness_status: 'READY', checks: [] } }; },
    } });
    const got = await env.context._fetchGraphReadiness();
    assert.deepStrictEqual(calls, ['fcc', 'bad']);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(got.map((g) => g.process_code))), ['fcc']);
    const empty = boot({ graph: { listProcesses: async () => ({ ok: false }), getReadiness: async () => { throw new Error('不应调用'); } } });
    assert.strictEqual((await empty.env.context._fetchGraphReadiness()).length, 0);
  });

  await test('⑤ 点击直达：写待办并切页；图谱页只消费一次并打开组态检查', async () => {
    const { env, pages } = boot();
    env.actions['dash.graphReadinessCheck']('ec');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(env.window._pgPendingConfigCheck)), { processCode: 'ec' });
    assert.deepStrictEqual(pages, ['page-process-graph']);
    const pg = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-process-graph.js'), 'utf8');
    const fn = /async function _pgConsumePendingConfigCheck\(\) \{([\s\S]*?)\n\}/.exec(pg);
    assert.ok(fn, '图谱页应有待办组态检查的消费函数');
    assert.ok(/window\._pgPendingConfigCheck = null;/.test(fn[1]), '必须先清待办（只消费一次）');
    assert.ok(/pgOnProcessFilterChange\(processCode\)/.test(fn[1]) && /_pgViewMode = 'config'/.test(fn[1]) && /await window\.pgRunConfigCheck\(\)/.test(fn[1]));
    assert.ok(/await _pgConsumePendingTaskOverlay\(\);\s*await _pgConsumePendingConfigCheck\(\);/.test(pg), '图谱页初始化渲染完后消费');
  });

  console.log(`[V68-S3-7-GRAPH-READINESS-LINE] ${passed}/${passed + failed} 通过`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
