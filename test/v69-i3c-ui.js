'use strict';
const assert = require('assert');
const fs = require('fs');
const { loadRenderer, escapeHtml } = require('./helpers/renderer-vm');
let passed = 0, failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('PASS ' + name); }
  catch (error) { failed++; console.error('FAIL ' + name, error); }
}
(async () => {
  let token = null, writes = [], details = [];
  const action = (name, ...args) => 'data-action="' + name + '" data-args="' + escapeHtml(JSON.stringify(args)) + '"';
  action.on = (event, name) => 'data-action-' + event + '="' + name + '"';
  const ui = loadRenderer(['src/renderer/pages/data-gateway/binding-correction-panel.js'], {
    gwAction: action,
    gwSelect: opts => '<select ' + opts.attrs + '>' + opts.options.map(o => '<option value="' + escapeHtml(o.value) + '">' + escapeHtml(o.label) + '</option>').join('') + '</select>',
    requestCapabilityToken: async () => token,
    viewTaskDetail: id => details.push(id),
    document: { getElementById: () => null },
    window: { api: { sourceProfile: {
      receiptColumnMappings: async () => ({ ok: true, data: { columns: [{ raw_tag: 'TI-1<危险>', field_name: '进料温度', field_unit: '℃' }], jobs: [] } }),
      receiptColumnCandidates: async input => ({ ok: true, data: { current_mapping_revision: 8, decision: { raw_tag: input.raw_tag, candidates: [{ field_code: 'fcc_riser_outlet_temp', field_name: '提升管出口温度', field_unit: 'c', unit_options: [{ unit_code: 'c', display_label: '摄氏度（℃）' }, { unit_code: 'f', display_label: '华氏度（℉）' }] }] } } }),
      changeColumnMapping: async (input, capability) => { writes.push({ input, capability }); return { ok: true, data: {} }; },
    }, task: { reanalyseBindingCorrection: async () => { throw new Error('取消时不应调用'); } } } },
  });
  const body = () => ui.modals.at(-1).body;
  await test('RECEIPT_COLUMNS_AND_SERVER_CANDIDATES', async () => {
    await ui.actions['bc.open'](12);
    assert.ok(body().includes('进料温度') && body().includes('bc.edit'));
    assert.ok(body().includes('&lt;危险&gt;') && !body().includes('<危险>'));
    await ui.actions['bc.edit']('TI-1');
    assert.ok(body().includes('提升管出口温度'));
    assert.ok(!body().includes('fcc_riser_outlet_temp'), '界面不得暴露字段编码');
  });
  await test('I3C_SOURCE_UNIT_USES_DISPLAY_LABEL', async () => {
    await ui.actions['bc.select']({ value: '0' });
    const html = body();
    assert.ok(html.includes('摄氏度（℃）') && html.includes('华氏度（℉）'), 'I3C_SOURCE_UNIT_USES_DISPLAY_LABEL: 候选应使用服务端 display_label');
    assert.ok(html.includes('value="c"') && html.includes('value="f"'), 'I3C_SOURCE_UNIT_USES_DISPLAY_LABEL: option value 必须保留 unit_code');
  });
  await test('CAPABILITY_CANCEL_AND_SELECTION_ONLY', async () => {
    await ui.actions['bc.select']({ value: '0' });
    await ui.actions['bc.unit']({ value: 'f' });
    await ui.actions['bc.save']();
    assert.strictEqual(writes.length, 0, '取消能力确认不得写入');
    assert.ok(body().includes('保存对应并更新数据'), '取消后应恢复编辑');
    token = 'synthetic-token';
    await ui.actions['bc.save']();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(writes)), [{ input: { batch_id: 12, expected_mapping_revision: 8, choice: { raw_tag: 'TI-1', candidate_index: 0, source_unit: 'f', unit_action: 'CONVERT' } }, capability: token }], 'I3C_SOURCE_UNIT_SUBMITS_UNIT_CODE_ONLY');
  });
  await test('TASK_BANNER_JOB_STATE_AND_CANCEL_RESTORE', async () => {
    const banner = ui.window.GwBindingCorrection.taskBanner;
    assert.ok(banner([{ batch_id: 12, id: 4, task_id: 9, job_status: 'DONE' }]).includes('bc.reanalyse'));
    assert.ok(!banner([{ batch_id: 12, job_status: 'RUNNING' }]).includes('bc.reanalyse'));
    assert.ok(banner([{ batch_id: 12, job_status: 'FAILED' }]).includes('查看数据更新'));
    token = null;
    await ui.actions['bc.reanalyse'](4, 9);
    assert.deepStrictEqual(details, [9]);
  });
  await test('DELEGATED_ENTRY_AND_RETIRED_REPROCESS', () => {
    const gateway = fs.readFileSync('src/renderer/pages/page-data-gateway.js', 'utf8');
    const panel = fs.readFileSync('src/renderer/pages/data-gateway/operator-import-panel.js', 'utf8');
    assert.ok(gateway.includes("gwAction('bc.open', rep.batchId)"));
    assert.ok(gateway.includes("gwAction('bc.open', b.batch_id)"));
    assert.ok(panel.includes("gwAction('bc.open'"));
    assert.ok(!/dgReprocessUnmapped|dg\.reprocess|historian\.reprocessUnmapped/.test(gateway));
    assert.ok(!/on(?:click|change)\s*=/.test(body()));
  });
  await test('FAILED_JOB_HUMAN_MESSAGE', async () => {
    const failedUi = loadRenderer(['src/renderer/pages/data-gateway/binding-correction-panel.js'], {
      document: { getElementById: () => ({}) }, window: { api: { sourceProfile: {
        receiptColumnMappings: async () => ({ ok: true, data: { columns: [], jobs: [{ job_id: 'synthetic-failed' }] } }),
        rebindJob: async () => ({ ok: true, data: { job_id: 'synthetic-failed', status: 'FAILED', receipts: [1],
          progress: { done: [], skipped: [] }, error: 'SQLITE_CONSTRAINT: raw_internal_code' } }),
      } } },
    });
    await failedUi.actions['bc.open'](1);
    await Promise.resolve();
    const html = failedUi.modals.at(-1).body;
    assert.ok(html.includes('重试更新'));
    assert.ok(!/SQLITE|raw_internal_code/.test(html), '失败作业不得直接显示数据库英文代码');
  });
  console.log(`[V69-I3C-UI] ${passed}/${passed + failed} passed`);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
