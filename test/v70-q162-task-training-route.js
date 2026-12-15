'use strict';
// Synthetic renderer and IPC only; no real modes, clone, account, license or training database.
const assert = require('node:assert/strict');
const { loadRenderer } = require('./helpers/renderer-vm');
const active = { ok: true, data: { active: true } };
const success = { ok: true, data: { sessionId: 11, scenario: {
  task_id: 7, task_code: 'T7', task_name: 'fixture', adjustable_fields: []
} } };
function deferred() {
  let resolve;
  const promise = new Promise(fn => { resolve = fn; });
  return { promise, resolve };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup() {
  const button = {};
  const source = { contains: el => el === button };
  const panel = { innerHTML: '', querySelector: () => null };
  const f = { panel, reads: 0, starts: [], tasks: [{ id: 7 }], status: () => active, result: success };
  const r = loadRenderer(['src/renderer/pages/page-training-center.js', 'src/renderer/pages/page-case-review.js'], {
    WeakMap,
    gwParseNum: () => null, document: { addEventListener() {} }, currentUserInfo: { id: 2 }, currentPage: 'page-case-review', gwEmpty: () => '', showSkeleton() {}, ensureFieldMeta() {},
    getPageContentEl: () => r.context.currentPage === 'page-case-review' ? source : panel,
    switchPage(id) {
      if (f.deny) return;
      r.context.currentPage = id;
      f.render = Promise.resolve().then(() => r.call('renderTrainingCenter'));
    },
    window: { _runtimeMode: 'DEMO', _sandboxActive: true, moduleEnabled: () => false, api: {
      sandbox: { getStatus: () => f.status(++f.reads) },
      task: { list: () => ({ tasks: f.tasks }) },
      training: { listSessions: () => [], start(params) { f.starts.push({ ...params }); return f.result; } }
    } }
  });
  f.r = r;
  f.go = (caseId = 0, taskId = 7, el = button) => {
    r.actions['case.trainingStart'](caseId, taskId, el);
    return f.render;
  };
  return f;
}
async function main() {
  const golden = setup();
  assert.match(golden.r.call('_renderGoldenEconPanel', [{ task_id: 7 }], []), /case.trainingStart" data-arg="0,7"/);
  assert.doesNotMatch(golden.r.call('_renderGoldenEconPanel', [{ task_id: '7x' }], []), /case.trainingStart/);
  await golden.go();
  assert.deepEqual(golden.starts, [{ taskId: 7, trainee: null }]);
  assert.equal(golden.r.context._trainingSession.id, 11);
  await golden.r.call('renderTrainingCenter');
  assert.equal(golden.starts.length, 1);
  const linked = setup();
  await linked.go(13);
  assert.deepEqual(linked.starts, [{ caseRef: 'case:13', taskId: 7, trainee: null }]);
  assert.equal(linked.r.context._trainingSession.id, 11);
  for (const args of [[null, 7], [-1, 7], ['13x', 7], [1, '7x'], [2, 0], [2, 7, {}]]) {
    const f = setup();
    await f.go(...args);
    assert.equal(f.reads + f.starts.length, 0);
  }
  for (const change of [
    f => { f.deny = true; }, f => { f.tasks = []; }, f => { f.tasks = [{ id: 8 }]; },
    f => { f.r.window._sandboxActive = false; }, f => { f.r.window._runtimeMode = 'PRODUCTION'; },
    f => { f.status = () => ({ active: true }); }, f => { f.status = () => ({ ok: true, data: { active: 1 } }); },
    f => { f.status = () => { throw new Error('failed'); }; },
    f => { f.status = n => n === 1 ? active : { ok: true, data: { active: false } }; }
  ]) {
    const f = setup();
    change(f);
    await f.go(13);
    assert.equal(f.starts.length, 0);
  }
  for (const bad of [null, { ok: false, errorCode: 'CASE_TASK_MISMATCH' }, { ok: true, data: {} },
    { ok: true, data: { ...success.data, scenario: { ...success.data.scenario, task_id: 8 } } }]) {
    const f = setup();
    f.result = bad;
    await f.go(13);
    assert.equal(f.starts.length, 1);
    assert.equal(f.r.context._trainingSession, null);
    assert.equal(f.r.toasts.at(-1).type, 'error');
  }
  for (const stage of ['preflight', 'reply']) {
    for (const stale of [
      f => { f.r.context.currentUserInfo = { id: 2 }; },
      f => f.r.window['leave_page-training-center'](),
      f => { f.r.window._sandboxActive = false; },
      f => f.r.actions['training.taskSelectChange']({ value: '' })
    ]) {
      const f = setup(), wait = deferred();
      if (stage === 'preflight') f.status = n => n === 2 ? wait.promise : active;
      else f.result = wait.promise;
      const run = f.go(13);
      await tick();
      assert.equal(f.reads, 2);
      stale(f);
      wait.resolve(stage === 'preflight' ? active : success);
      await run;
      assert.equal(f.starts.length, stage === 'reply' ? 1 : 0);
      assert.equal(f.r.context._trainingSession, null);
      assert.equal(f.r.toasts.length, 0);
    }
  }
  const manual = setup();
  manual.r.context.currentPage = 'page-training-center';
  await manual.r.call('renderTrainingCenter');
  manual.r.actions['training.taskSelectChange']({ value: '7' });
  await Promise.all([manual.r.window.trainingStart(), manual.r.window.trainingStart()]);
  assert.deepEqual(manual.starts, [{ taskId: 7, trainee: null }]);
  console.log('Q162-A OK: task-only, linked case, rejected navigation, stale actor/page, sandbox, receipts and duplicate start');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
