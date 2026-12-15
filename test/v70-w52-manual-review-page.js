// T09：只执行案例复盘页面。假弹窗、假接口，无真实任务、IPC 或写库。
'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const src = fs.readFileSync(require.resolve('../src/renderer/pages/page-case-review.js'), 'utf8');
const task = { id: 7, task_code: 'AT-7', task_name: '演示', task_status: 'feedback_completed', task_type: 'normal', target_summary: '目标999' };
const receipt = { id: 22, linked_task_id: 7, case_type: 'deviation', golden_flag: 0 };
function counts(a, p, r, u = 0) {
  return { total_recommendations: a+p+r+u, accepted_count: a, partially_accepted_count: p, rejected_count: r, pending_count: u };
}
function fixture() {
  let dialog, select;
  const f = {
    gwRegisterActions() {}, gwAction: x => x, gwParseNum: Number,
    t: x => x, escapeHtml: String, taskStatusLabels: {}, taskTypeLabels: {},
    currentPage: 'page-case-review', currentUserInfo: { id: 2 },
    document: { addEventListener() {}, getElementById: id => id === 'globalModal' ? dialog : id === 'ccTaskId' ? select : null },
    showModal(title, body, footer = '') {
      select = body.includes('id="ccTaskId"') ? { value: '7' } : null;
      dialog = { open: true, classList: { contains: () => false }, querySelector: () => select };
      f.html = title + body + footer;
    },
    closeModal() { dialog = select = null; f.html = ''; },
    showToast(msg, type) { f.events.push(type); },
    tasks: [task], cases: [], summary: counts(1,0,1), receipt, writes: 0, events: [],
    api: {
      task: { list: async () => ({ tasks: f.tasks }) },
      loop: { generateDeviationSummary: async id => { assert.equal(id, 7); return f.summary; } },
      rule: {
        listCaseReviews: async () => f.cases,
        createCaseReviewFromTask: async id => { assert.equal(id, 7); f.writes++; return f.receipt; }
      }
    }
  };
  f.window = f;
  vm.runInNewContext(src, f);
  f.renderCaseReview = () => { f.rendered = true; };
  f.open = async () => { await f.showCreateCaseFromTaskModal(); await f.previewCaseFromTask(); };
  return f;
}
async function run() {
  for (const summary of [null, counts(0,0,0), counts(1,0,0), counts(0,0,1), counts(1,0,1,1),
    { ...counts(0,1,0), total_recommendations: 2 }, counts(-1,2,0), counts(0,1.5,0), counts(0,'1',0),
    counts(0,Number.MAX_SAFE_INTEGER+1,0), { ok:false }]) {
    const f = fixture(); f.summary = summary;
    await f.open();
    assert.doesNotMatch(f.html, /成功案例|case\.createCaseFromTask|目标999/);
    await f.createCaseFromTask(7); assert.equal(f.writes, 0);
  }
  for (const override of [{ task_type:'scale_up_deduction' }, { task_status:'executing' }, { id:'7' }]) {
    const f = fixture(); f.tasks = [{ ...task, ...override }];
    await f.open(); await f.createCaseFromTask(7); assert.equal(f.writes, 0);
  }
  for (const status of ['feedback_completed','reviewing','review_completed','archived']) {
    const f = fixture(); f.tasks = [{ ...task, task_status:status }];
    if (status === 'archived') { f.summary = counts(0,1,0); f.receipt = { ...receipt, golden_flag:false }; }
    await f.open();
    assert.match(f.html, /记录决策偏差/); assert.doesNotMatch(f.html, /成功案例|目标999/);
    await f.createCaseFromTask('7junk'); await f.createCaseFromTask(8); assert.equal(f.writes, 0);
    await Promise.all([f.createCaseFromTask(7), f.createCaseFromTask(7)]);
    assert.equal(f.writes, 1); assert.equal(f.rendered, true); assert.deepEqual(f.events, ['success']);
  }
  for (const invalid of [null, { ...receipt, id:0 }, { ...receipt, linked_task_id:8 },
    { ...receipt, case_type:'success' }, { ...receipt, golden_flag:1 }, { ...receipt, ok:false }]) {
    const f = fixture(); f.receipt = invalid; await f.open();
    await f.createCaseFromTask(7); assert.ok(f.html); assert.deepEqual(f.events, ['error']);
  }
  for (const change of [f => { f.summary = counts(1,1,0); }, f => { f.cases = [{ linked_task_id:7 }]; },
    f => { f.currentUserInfo = { id:3 }; }, f => { f['leave_page-case-review'](); },
    f => { f.tasks = []; }, f => { f.closeModal(); }]) {
    const f = fixture(); await f.open(); change(f); await f.createCaseFromTask(7);
    assert.equal(f.writes, 0);
  }
  for (const fail of [f => { f.api.loop.generateDeviationSummary = async () => { throw Error('read'); }; },
    f => { f.api.rule.createCaseReviewFromTask = async () => { throw Error('save'); }; }]) {
    const f = fixture(); fail(f); await f.open(); await f.createCaseFromTask(7);
    assert.ok(f.html); assert.deepEqual(f.events, ['error']);
  }
  const f = fixture();
  await f.showCreateCaseFromTaskModal();
  let resolve;
  f.summary = new Promise(r => { resolve = r; });
  const pending = f.previewCaseFromTask();
  f.showModal('其他', '窗口'); resolve(counts(0,1,0)); await pending;
  assert.equal(f.html, '其他窗口');
  const g = fixture(); await g.open();
  g.api.rule.createCaseReviewFromTask = async () => { g.showModal('其他','窗口'); return receipt; };
  await g.createCaseFromTask(7); assert.equal(g.html,'其他窗口'); assert.deepEqual(g.events, []);
  console.log('T09 manual decision preview: OK');
}
run().catch(e => { console.error(e); process.exitCode = 1; });
