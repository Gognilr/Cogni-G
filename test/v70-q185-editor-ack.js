'use strict';
// Synthetic DOM / IPC only. No Electron, license, model, persistent data or network.
const assert = require('node:assert/strict');
const { loadRenderer } = require('./helpers/renderer-vm');
const cases = [
  ['deleteRawMaterial', [11], [11], 'deleteRawMaterial'],
  ['deleteDeviceArea', [11], [11], 'deleteDeviceArea'],
  ['removeProductResultField', [11, 'sample'], [11], 'deleteProductResultValue'],
  ['clearTaskSection', [31, 'stage'], [31, 'stage'], 'clearTaskSection'],
  ['deleteEditorEvent', [11, 31], [11, 31], 'event']
];
const valid = { ok: true, data: { deleted: true, event_id: 11 } };

function fixture([op, args, confirmArgs, method]) {
  const state = { root: { dataset: {} }, close: 0, refresh: 0, clear: 0, auth: 0, calls: [], html: [] };
  const action = 'tde.confirm' + op[0].toUpperCase() + op.slice(1);
  const event = method === 'event';
  state.answer = event ? valid : true;
  state.token = () => 'synthetic-proof';
  const invoke = (...params) => {
    state.calls.push(params);
    if (state.error) throw new Error('synthetic-proof');
    return state.answer;
  };
  const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
    WeakMap, currentPage: 'page-task-data-editor', currentUserInfo: { id: 4 }, currentEditTaskId: 31,
    window: { _currentEditorTaskId: 31, GwFeatureModules: { taskDataEditorState: { get: () => null } },
      api: { process: { [method]: invoke }, event: { delete: invoke } } },
    document: { addEventListener() {}, querySelector: () => null, getElementById(id) {
      if (id === 'editorScrollContainer') return state.root;
      if (id === 'globalModal') return state.dialog;
      return null;
    } },
    requestEventEditToken() { state.auth++; return state.token(); },
    clearEventEditTokenCache() { state.clear++; },
    showModal(title, body, footer) {
      assert.ok(footer.includes(action));
      state.html.push(title + body + footer);
      state.button = {};
      state.dialog = { open: true, classList: { contains: () => false },
        querySelector: selector => selector === '.modal-footer .btn-danger' ? state.button : null };
    },
    closeModal() { state.close++; state.dialog.open = false; }
  });
  state.r = r;
  state.refreshFn = () => { state.refresh++; };
  r.context.renderTaskDataEditor = r.context.loadEditorEvents = state.refreshFn;
  state.start = () => r.window[op](...args);
  state.confirm = (button = state.button) => r.actions[action](...confirmArgs, button);
  state.start();
  assert.equal(state.auth, 0);
  assert.ok(state.button);
  return state;
}
function flagHarness() {
  const row = { id: 5, task_id: 31, field_code: 'F1', quality_type: 'missing', quality_note: 'sample', affected_duration_minutes: 0, can_remove: true };
  const detail = { task: { id: 31, task_status: 'draft', task_source: 'manual_create' },
    process_metric_values: [{ task_id: 31, field_code: 'F1', field_name: 'A' }] };
  const inputs = { '#dqFieldCode': { value: 'F1' }, '#dqType': { value: 'missing' }, '#dqNote': { value: 'sample' }, '#dqDuration': { value: '0' } };
  const root = { dataset: {} };
  const panel = { contains: b => b === f.action, querySelector: name => inputs[name] };
  const f = { root, panel, inputs, row, detail, action: {}, list: [row], reads: 0, calls: [], saves: [], closed: 0,
    reply: { ok: true, data: { task_id: 31, flag_id: 5, deleted: true } } };
  const api = {
    listDataQualityFlags(id) { assert.equal(id, 31); f.reads++; return f.list; },
    saveDataQualityFlag(id, data) { f.saves.push([id, data]); return f.saved; },
    deleteDataQualityFlag(...args) { f.calls.push(args); return f.reply; }
  };
  const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
    WeakMap, currentPage: 'page-task-data-editor', currentUserInfo: { id: 4 }, currentEditTaskId: 31,
    window: { _currentEditorTaskId: 31, GwFeatureModules: { taskDataEditorState: { get: () => null } }, api: { process: api } },
    document: { addEventListener() {}, querySelector: () => null, getElementById(id) {
      return { editorDataQuality: panel, editorScrollContainer: root, globalModal: f.dialog }[id] || null;
    } },
    showModal(title, body, footer) {
      assert.match(footer, /tde.confirmRevokeFlag/);
      assert.match(body, /F1.*#5/);
      const button = f.button = {};
      f.dialog = { open: true, classList: { contains: () => false }, querySelector: () => button };
    },
    closeModal() { f.closed++; f.dialog.open = false; }
  });
  r.context._tdeApplyTaskInputsReadOnly = () => { root.dataset.taskInputsLocked = '1'; };
  return Object.assign(f, { r, api, load: () => r.call('loadEditorDataQualityFlags', 31, detail),
    revoke: () => r.actions['tde.revokeFlag'](31, 5, f.action),
    confirm: () => r.actions['tde.confirmRevokeFlag'](31, 5, f.button),
    add: () => r.actions['tde.addEditorDataQualityFlag'](31, f.action) });
}

async function flags() {
  for (const alter of [
    f => { delete f.api.deleteDataQualityFlag; }, f => { delete f.row.can_remove; },
    f => { f.row.can_remove = 1; }, f => { f.row.can_remove = false; },
    f => { f.detail.process_metric_values = []; }, f => { f.detail.process_metric_values[0].task_id = 12; },
    f => { f.detail.task.is_archived = 1; }, f => { f.detail.task.analysis_completed_at = 'done'; },
    f => { f.detail.task.task_type = 'scale_up_deduction'; }, f => { f.detail.task.task_source = 'system_demo_seed'; },
    f => { f.detail.task.task_status = 'running'; }, f => { f.root.dataset.taskInputsLocked = '1'; },
    f => { f.list.push({ ...f.row }); }
  ]) {
    const f = flagHarness();
    alter(f);
    await f.load();
    assert.match(f.panel.innerHTML, /sample/);
    assert.doesNotMatch(f.panel.innerHTML, /tde.revokeFlag/);
    f.revoke();
    assert.equal(f.dialog, undefined);
  }
  for (const response of [null, { ok: true, data: [] }, [{ task_id: 9, quality_note: 'wrong' }]]) {
    const f = flagHarness();
    f.list = response;
    await f.load();
    assert.match(f.panel.innerHTML, /标记读取失败/);
    assert.doesNotMatch(f.panel.innerHTML, /wrong|暂无数据质量标记/);
  }
  const f = flagHarness();
  let release;
  f.list = new Promise(resolve => { release = resolve; });
  const old = f.load();
  f.list = [f.row];
  f.detail.task.task_status = 'ready_for_review';
  await f.load();
  release(null);
  await old;
  assert.match(f.panel.innerHTML, /tde.revokeFlag/);
  assert.match(f.panel.innerHTML, /mono-num">0</);
  f.revoke();
  const good = f.reply;
  for (const bad of [true, null, { ok: false }, { ok: true, data: { ...good.data, task_id: 42 } },
    { ok: true, data: { ...good.data, flag_id: 7 } }, { ok: true, data: { ...good.data, deleted: 1 } }]) {
    f.reply = bad;
    await f.confirm();
    assert.equal(f.closed, 0);
    assert.equal(f.reads, 2);
    assert.equal(f.button.disabled, false);
    assert.equal(f.r.toasts.at(-1).type, 'error');
  }
  f.reply = good;
  f.list = [];
  await Promise.all([f.confirm(), f.confirm()]);
  assert.equal(f.calls.length, 7);
  assert.deepEqual(f.calls.at(-1), [31, 5]);
  assert.equal(f.closed, 1);
  assert.equal(f.reads, 3);
  assert.match(f.panel.innerHTML, /暂无数据质量标记/);

  for (const change of [v => { v.r.context.currentEditTaskId = 8; }, v => { v.r.context.currentUserInfo = {}; },
    v => { v.dialog = {}; }, v => { v.root.dataset.taskInputsLocked = '1'; }, v => v.load()]) {
    const v = flagHarness();
    await v.load();
    v.revoke();
    const pending = v.confirm();
    change(v);
    await pending;
    assert.equal(v.closed + v.r.toasts.length, 0);
  }
  const a = flagHarness();
  await a.load();
  for (const bad of [true, null, { ok: true, data: a.row }, { ...a.row, task_id: 5 }, { ...a.row, field_code: 'wrong' }, { ...a.row, affected_duration_minutes: null }]) {
    a.saved = bad;
    await a.add();
    assert.equal(a.r.toasts.at(-1).type, 'error');
    assert.equal(a.reads, 1);
  }
  for (const duration of ['-1', 'bad', 'Infinity']) {
    a.inputs['#dqDuration'].value = duration;
    await a.add();
  }
  assert.equal(a.saves.length, 6);
  for (const duration of [0, null]) {
    a.inputs['#dqDuration'].value = duration === null ? '' : '0';
    a.saved = { ...a.row, id: 9, affected_duration_minutes: duration };
    await Promise.all([a.add(), a.add()]);
    assert.equal(a.saves.at(-1)[1].affected_duration_minutes, duration);
    assert.equal(a.r.toasts.at(-1).type, 'success');
  }
  assert.equal(a.saves.length, 8);
  assert.equal(a.reads, 3);
  console.log('Q185-B flags: eligibility, history, frozen state, old requests, strict receipts, zero vs null passed');
}

async function main() {
  await flags();
  for (const c of cases) {
    const event = c[3] === 'event';
    const a = fixture(c);
    let done;
    const positive = a.answer;
    a.answer = new Promise(resolve => { done = resolve; });
    const first = a.confirm();
    await a.confirm();
    assert.equal(a.close, 0);
    assert.equal(a.button.disabled, true);
    assert.deepEqual(a.calls, [event ? [11, 'synthetic-proof'] : c[2]]);
    done(positive);
    await first;
    assert.equal(a.close, 1);
    assert.equal(a.refresh, 1);
    assert.equal(a.r.toasts.at(-1).type, 'success');

    for (const bad of [false, null, undefined, { ok: false }, { ok: true }, { ok: true, data: true },
      { ok: true, data: { deleted: true, event_id: 12 } }, { ok: true, data: { deleted: false, event_id: 11 } }, 'throw']) {
      const f = fixture(c);
      f.answer = bad;
      f.error = bad === 'throw';
      await f.confirm();
      assert.equal(f.close + f.refresh, 0);
      assert.equal(f.button.disabled, false);
      assert.equal(f.r.toasts.at(-1).type, 'error');
      assert.ok(!JSON.stringify(f.r.toasts).includes('synthetic-proof'));
      f.error = false;
      f.answer = positive;
      await f.confirm();
      assert.equal(f.close, 1);
    }
    for (const invalidate of [
      f => { f.r.context.currentEditTaskId = 32; },
      f => { f.r.context.currentUserInfo = { id: 4 }; },
      f => { f.r.context.currentPage = 'page-dashboard'; },
      f => { f.dialog.open = false; },
      f => { f.root = { dataset: {} }; },
      f => { f.root.dataset.taskInputsLocked = '1'; },
      f => { f.button = {}; },
      f => f.start()
    ]) {
      const f = fixture(c);
      const old = f.button;
      let finish;
      f.answer = new Promise(resolve => { finish = resolve; });
      const p = f.confirm();
      await Promise.resolve();
      assert.equal(f.calls.length, 1);
      invalidate(f);
      finish(positive);
      await p;
      await f.confirm(old);
      assert.equal(f.calls.length, 1);
      assert.equal(f.close + f.refresh + f.r.toasts.length, 0);
    }
  }
  const eventCase = cases.at(-1);
  const f = fixture(eventCase);
  f.token = () => null;
  await f.confirm();
  assert.equal(f.calls.length + f.close, 0);
  assert.equal(f.button.disabled, false);
  f.token = () => {
    f.dialog = { classList: { contains: name => name === 'closing' },
      querySelector: selector => selector === '#capabilityPasswordInput' ? {} : null };
    return 'synthetic-proof';
  };
  const old = f.button;
  await f.confirm();
  assert.notEqual(f.button, old);
  assert.equal(f.calls.length, 0);
  assert.ok(!f.html.join('').includes('synthetic-proof'));
  f.token = () => 'synthetic-proof';
  f.answer = { ok: false, errorCode: 'CAPABILITY_EXPIRED' };
  await f.confirm();
  assert.equal(f.clear, 1);
  assert.equal(f.close, 0);
  f.answer = valid;
  await f.confirm();
  assert.equal(f.close, 1);
  const late = fixture(eventCase);
  const p = late.confirm();
  late.start();
  await p;
  assert.equal(late.calls.length + late.close, 0);
  console.log('Q185 5 actions: pending/duplicate, rejection and retry, stale context, event authorization passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
