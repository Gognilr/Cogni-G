'use strict';

// 研发放大只读摘要：真实页面及委托回调，合成 IPC 回执，不启动模型或数据库。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadRenderer } = require('./helpers/renderer-vm');

function mount(summary, family = () => []) {
  const body = {}, box = {}, calls = [];
  const page = loadRenderer(['src/renderer/pages/page-dashboard.js'], {
    window: { api: {
      dashboard: { sceneSummary: async () => { calls.push('projects'); return summary(); } },
      scaleup: { familySummary: async () => { calls.push('family'); return family(); } },
    } },
    document: { getElementById: id => id === 'dashBody' ? body :
      id === 'dashFamilyBox' && body.innerHTML?.includes('id="dashFamilyBox"') ? box : null },
    gwEmptyState: o => o.title,
  });
  page.context._dashScene = 'scaleup';
  return { body, box, calls, page, load: () => page.call('_loadDashboard') };
}

const empty = { ok: true, data: { scaleup: { available: false, projects: [] } } };
const populated = { ok: true, data: { scaleup: { available: true, projects: [
  { name: '<示例>', latest_run: { id: 1, ood: true, risk_screening_index: 0 } },
  { name: '无旧推演', latest_run: null },
] } } };

test('Q106 项目查询失败不能表示空项目，点击重试后才显示合法空', async () => {
  for (const reply of [
    () => ({ ok: false, error: 'DENIED' }), () => { throw new Error('DENIED'); },
    () => ({ ok: true, data: { scaleup: { available: false, reason: 'DENIED' } } }),
    () => ({ scaleup: { available: false, projects: [], reason: 'DENIED' } }),
    () => ({ scaleup: { available: true } }), () => null,
  ]) {
    let first = true;
    const { body, calls, page, load } = mount(() => first ? reply() : empty);
    await load();
    assert.match(body.innerHTML, /读取失败/);
    assert.doesNotMatch(body.innerHTML, /暂无放大项目|DENIED/);
    assert.match(body.innerHTML, /data-act="dash.retryScaleupRead" data-arg="projects"/);
    first = false;
    await page.actions['dash.retryScaleupRead']('projects');
    assert.match(body.innerHTML, /暂无放大项目/);
    assert.deepEqual(calls, ['projects', 'projects']);
  }
});

test('Q151 仅标注旧推演；Q106 推演族局部失败重试不重复读取项目', async () => {
  let denied = true;
  const { body, box, calls, page, load } = mount(() => populated,
    () => denied ? { ok: false } : { ok: true, data: [] });
  await load();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(body.innerHTML, /历史推演（旧）/);
  assert.match(body.innerHTML, /&lt;示例&gt;.*超训练域.*0\.00.*无旧推演/);
  assert.match(box.innerHTML, /读取失败/);
  assert.doesNotMatch(box.innerHTML, /暂无可聚合的推演族/);
  assert.match(box.innerHTML, /data-act="dash.retryScaleupRead" data-arg="family"/);
  denied = false;
  await page.actions['dash.retryScaleupRead']('family');
  assert.match(box.innerHTML, /暂无可聚合的推演族/);
  page.context._dashScene = 'global';
  await page.actions['dash.retryScaleupRead']('projects');
  assert.deepEqual(calls, ['projects', 'family', 'family']);
});
