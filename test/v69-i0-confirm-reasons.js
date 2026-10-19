'use strict';

/**
 * V6.9 I0①②：导入面板「确认并复用映射」不能点时必须说清楚还差什么；陌生列可以「以后再说」不挡导入。
 *
 * 负责人新机器实测：31 列全选后按钮仍是灰的，界面一个字都不说。根因是 6 列流量选完字段后才冒出的
 * 「源单位」下拉，以及单位不一致时再冒出的处理方式下拉。本门用真实面板源码（vm 载入）验证：
 *   ① 每一种置灰原因都在按钮下逐行列出，可点击跳到那一行；全部答完后不再出现原因；
 *   ② 时序文件可选「以后再说」：按钮放行、确认时作为 defer 发出；化验文件不提供该选项；
 *   ③ 以后再说的列不挡第三步导入，其余仍待确认的列照样挡。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failed += 1; console.error(`  ✗ ${name}\n    ${error && error.stack || error}`); }
}

function loadPanel() {
  const e = loadRenderer([], { document: { getElementById: () => null }, window: { api: {} } });
  const ui = fs.readFileSync(path.join(root, 'src/renderer/pages/ui-components.js'), 'utf8');
  const start = ui.indexOf('  function gwSelect(o) {');
  const end = ui.indexOf('  window.gwSelect = gwSelect;', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext('var _esc=escapeHtml,_t=t;' + ui.slice(start, end), e.context);
  let source = fs.readFileSync(path.join(root, 'src/renderer/pages/data-gateway/operator-import-panel.js'), 'utf8');
  const anchor = '  window.GwOperatorImport = {';
  assert.ok(source.includes(anchor));
  source = source.replace(anchor, '  window.__probe={ready:_operatorChoicesReady,html:_operatorConfirmationHtml,blockers:_confirmBlockersHtml,'
    + 'step3:_canShowStep3,set:function(p,m){_mode=m;_tsPreview=p;_limsPreview=p;_tsChoices=Object.create(null);_tsDeferred=Object.create(null);},'
    + 'choose:function(tag,c){_tsChoices[tag]=c;},defer:function(tag){_tsDeferred[_deferKey(tag)]=true;},'
    + 'handoff:function(h){_taskHandoff=h;return _taskHandoffHtml(42,"FACTS");}};\n' + anchor);
  vm.runInContext(source, e.context);
  return e.window.__probe;
}

const flow = {
  raw_tag: 'FI-5001', disposition: 'NEEDS_CONFIRMATION', method: 'PROCESS_FIELD_RANKED', source_unit: null,
  candidates: [{ field_code: 'fcc_flow', field_name: '原料量', field_unit: 't', requires_source_unit_confirmation: true,
    conflicts: [], unit_options: [{ unit_code: 'kg', display_label: 'kg' }, { unit_code: 't', display_label: 't' }] }],
};
const temp = {
  raw_tag: 'TI-1001', disposition: 'NEEDS_CONFIRMATION', method: 'PROCESS_FIELD_RANKED', source_unit: null,
  candidates: [{ field_code: 'fcc_temp', field_name: '预热温度', field_unit: '℃', requires_source_unit_confirmation: true,
    conflicts: [], unit_options: [{ unit_code: '℃', display_label: '℃' }] }],
};
const preview = decisions => ({ automaticMapping: { status: 'READY', plan: { decisions, summary: { blocked: 0, needs_confirmation: decisions.length, auto_apply: 0 } } } });

(async () => {
  await test('① 未答、缺单位、单位不一致未选处理方式：逐行列出原因并可跳转', () => {
    const p = loadPanel();
    const pv = preview([flow, temp]);
    p.set(pv, 'TIMESERIES');
    let html = p.blockers(pv, [flow, temp]);
    assert.ok(/还差 2 项/.test(html) && /FI-5001：还没选对应的参数/.test(html) && /op\.gotoConfirmRow/.test(html), html);
    p.choose('FI-5001', { candidate_index: 0, source_unit: '', unit_action: '' });
    p.choose('TI-1001', { candidate_index: 0, source_unit: '℃', unit_action: 'DIRECT' });
    html = p.blockers(pv, [flow, temp]);
    assert.ok(/FI-5001：还没选源文件里的单位/.test(html) && !/TI-1001/.test(html), html);
    p.choose('FI-5001', { candidate_index: 0, source_unit: 'kg', unit_action: '' });
    assert.ok(/单位与参数不一致，还没选怎么处理/.test(p.blockers(pv, [flow, temp])));
    assert.strictEqual(p.ready([flow, temp]), false);
    p.choose('FI-5001', { candidate_index: 0, source_unit: 'kg', unit_action: 'CONVERT' });
    assert.strictEqual(p.blockers(pv, [flow, temp]), '', '全部答完后不得再出现原因');
    assert.strictEqual(p.ready([flow, temp]), true);
  });

  await test('① 原因与按钮可用性同口径：有原因时按钮必然禁用，确认表里渲染出原因', () => {
    const p = loadPanel();
    const pv = preview([flow]);
    p.set(pv, 'TIMESERIES');
    const html = p.html([flow]);
    assert.ok(/disabled [^>]*op\.confirmOperatorMappings|op\.confirmOperatorMappings[^>]*disabled/.test(html) || /<button class="gw-btn primary" disabled/.test(html), '按钮应禁用');
    assert.ok(/还差 1 项才能确认/.test(html), '确认表应渲染原因');
  });

  await test('② 时序文件提供「以后再说」，选了即放行；化验文件不提供', () => {
    const p = loadPanel();
    p.set(preview([flow]), 'TIMESERIES');
    assert.ok(/value="LATER"/.test(p.html([flow])), '时序文件应有以后再说');
    p.choose('FI-5001', { defer: true });
    assert.strictEqual(p.ready([flow]), true);
    const lims = loadPanel();
    lims.set(preview([flow]), 'LIMS');
    assert.ok(!/value="LATER"/.test(lims.html([flow])), '化验文件不得提供以后再说');
  });

  await test('③ 以后再说的列不挡第三步；仍有未答的列照样挡', () => {
    const p = loadPanel();
    const pv = preview([flow, temp]);
    p.set(pv, 'TIMESERIES');
    assert.strictEqual(p.step3(), false);
    p.defer('FI-5001');
    assert.strictEqual(p.step3(), false, 'TI-1001 仍待确认，必须挡住');
    p.defer('TI-1001');
    assert.strictEqual(p.step3(), true, '只剩以后再说的列时应放行');
  });

  await test('② 服务端：defer 与 skip 互斥、defer 不得夹带候选；化验入口拒收 defer', () => {
    const svc = fs.readFileSync(path.join(root, 'src/services/operator-mapping-confirmation-service.ts'), 'utf8');
    assert.ok(/不能同时选择不导入和以后再说/.test(svc) && /已选择以后再说，不得同时携带候选或单位/.test(svc));
    const lims = fs.readFileSync(path.join(root, 'src/main/ipc/lims-import.ts'), 'utf8');
    assert.ok(/LIMS_DEFER_UNSUPPORTED/.test(lims), '化验确认入口必须拒收 defer');
  });

  await test('I0_ATTACH_MISSING_TASK_SAME_SCREEN_REASON_AND_REAL_NEXT_ACTION', () => {
    const panel=loadPanel();
    let html=panel.handoff({mode:'attach',tasks:[],taskId:'',purpose:'',loading:false,saving:false});
    assert.ok(html.includes('没有可编辑的草稿任务，请用这份数据创建新任务。'),'I0_ATTACH_EMPTY_DRAFT_REASON');
    assert.ok(/op\.openTaskHandoff/.test(html),'I0_ATTACH_EMPTY_DRAFT_CREATE_ACTION');
    html=panel.handoff({mode:'attach',tasks:[{id:7,task_name:'可编辑任务'}],taskId:'',purpose:'',loading:false,saving:false});
    assert.ok(html.includes('请先选择要补入的草稿任务。'),'I0_ATTACH_MISSING_SELECTION_REASON');
    assert.ok(/op\.focusHandoffTask/.test(html),'I0_ATTACH_MISSING_SELECTION_FOCUS_ACTION');
    html=panel.handoff({mode:'attach',tasks:[{id:7,task_name:'可编辑任务'}],taskId:'7',purpose:'',loading:false,saving:false});
    assert.ok(!html.includes('data-handoff-missing-task'),'I0_ATTACH_SELECTED_REMOVES_BLOCKER');
  });

  console.log(`[V69-I0-CONFIRM-REASONS] ${passed}/${passed + failed} 通过`);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
