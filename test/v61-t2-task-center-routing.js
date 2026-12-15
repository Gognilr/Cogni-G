'use strict';

// V6.1 T2 / V6.8 B1：普通新建任务必须按真实运行模式分流。正式模式允许文件来源任务，
// 但要求选用当前账号可见的工艺；批次路径仍使用受控批次创建服务。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const code = fs.readFileSync(path.join(root, 'src/renderer/pages/page-task-center.js'), 'utf8');
const ipc = fs.readFileSync(path.join(root, 'src/main/ipc/task.ts'), 'utf8');
const repository = fs.readFileSync(path.join(root, 'src/repositories/task-repository.ts'), 'utf8');

// TC61-TASK-006：DEVELOPMENT 明确给出两个入口；研发任务未绑定批次时不伪装成生产证据。
assert(/创建研发任务/.test(code), 'DEVELOPMENT 必须提供“创建研发任务”分流');
assert(/从生产批次创建/.test(code), 'DEVELOPMENT 必须提供“从生产批次创建”分流');
assert(/研发任务未绑定生产批次，属于非生产证据/.test(code), '研发任务必须显式标注非生产证据');

// TC61-TASK-007：批次分流只列 confirmed 事实，创建必须复用 T1 的受控 IPC。
assert(/batch\.status === 'confirmed'/.test(code), '任务中心只能把已确认生产批次提供给创建表单');
assert(/window\.api\.task\.createFromProductionBatch\(/.test(code), '从批次创建必须复用受控批次建任务服务');
assert(/idempotency_key: 'task-center-batch-/.test(code), '批次创建请求必须携带幂等关联键');

// B1：正式模式默认走文件来源；工艺选择来自服务端按用户授权过滤的图谱接口。
assert(/requestedPath === 'production_batch' \? 'production_batch' : 'file_source'/.test(code), 'PRODUCTION 默认创建文件来源任务');
assert(/window\.api\.graph\.listProcesses\(\)/.test(code) && /id="ctProcessCode"/.test(code), '文件来源表单必须要求选择可见工艺');
assert(/creationPath === 'file_source' && !processCode/.test(code), '文件来源表单缺少工艺时不得提交');
assert(/process_code: creationPath === 'file_source' \? processCode/.test(code), '文件来源创建请求必须携带工艺');
// 明确切到批次路径但无可用批次时，用户仍能直接进入文件来源任务表单。
assert(/暂无可用的已确认生产批次/.test(code), '必须显示无可用批次的明确空态');
assert(/task\.createFileSourceTask/.test(code) && /新建任务（导入或录入数据）/.test(code), '无批次空态必须提供导入或录入数据的空任务入口');
assert(/'task\.createFileSourceTask': function \(\) \{ closeModal\(\); showCreateTaskModal\('file_source'\); \}/.test(code), '文件来源入口必须打开创建表单');

// B1：前端不能代替后端授权与工艺校验，正式模式需登录、校验工艺范围。
assert(/runtimeMode === 'PRODUCTION' && !productionBatchId && !processCode/.test(repository), 'repository 必须拒绝缺少工艺的正式模式任务');
assert(/process_defs WHERE process_code=\?/.test(repository), 'repository 必须校验文件来源工艺已注册');
assert(/if \(!cu\) return ipcErr\('UNAUTHORIZED'/.test(ipc), '正式模式文件来源建任务必须有已登录用户');
assert(/productionBatchAccessService\.assertProcessScope\(cu, processCode\)/.test(ipc), '正式模式文件来源建任务必须校验工艺范围');
assert(/PRODUCTION_PROCESS_REQUIRED/.test(ipc), 'IPC 缺工艺时必须 fail-closed');
assert(/task:createFromProductionBatch/.test(ipc), '批次路径必须经过已有服务端 IPC');
assert(/只能从已确认的生产批次创建任务/.test(fs.readFileSync(path.join(root, 'src/services/production-batch-task-service.ts'), 'utf8')), '服务端必须继续拒绝未确认批次');
assert(/task_repository\.createTask|taskRepository\.createTask/.test(fs.readFileSync(path.join(root, 'src/services/production-batch-task-service.ts'), 'utf8')), '批次路径必须继续由受控服务创建任务');

// TC61-TASK-010 / NEG：运行模式读取失败或返回未知值时，前端也必须 fail-closed，
// 不得默认 DEVELOPMENT 后暴露研发任务入口。
assert(/var runtimeMode = null;/.test(code), '运行模式必须从未确认态开始，禁止默认 DEVELOPMENT');
assert(/if \(!runtimeMode\)/.test(code), '无法确认运行模式时必须在渲染创建表单前阻断');
assert(/无法确认当前数据模式/.test(code) && /task\.retryCreateModal/.test(code), '阻断态必须说明原因并提供显式重试动作');
assert(!/window\._runtimeMode \|\| 'DEVELOPMENT'/.test(code), '禁止在运行模式读取失败时回退 DEVELOPMENT');

// Q191：实际页面 + 合成 DOM/IPC。由 showCreateTaskModal 创建表单，点击走原有事件分派。
function deferred() {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  return { pending, resolve };
}

const ok = data => ({ ok: true, data });
const cycle = id => ({ cycle_id: id, node_name: '合成节点', started_at: '2026-01-01 01:00:00' });
const users = ok([{ id: 1, username: '甲' }, { id: 2, username: '乙' }]);

function fixture(mode = 'PRODUCTION') {
  const fields = { recycleBinContent: {} };
  const manual = [], batches = [], visits = [], scopes = [], renders = [];
  let closed = 0;
  const api = {
    runtime: { getMode: async () => ok({ mode }) },
    graph: { listProcesses: async () => ok([{ process_code: 'pa' }, { process_code: 'pb' }]) },
    batchLineage: {
      list: async () => ok([
        { status: 'confirmed', id: 'a', process_code: 'pa' },
        { status: 'confirmed', id: 'b', process_code: 'pb' },
        { status: 'draft', id: 'notReady', process_code: 'pa' },
      ]),
      listAssignableUsers: async () => users,
    },
    cycle: { listInProgress: async code => { scopes.push(code); return ok([cycle(code === 'pa' ? 1 : 2)]); } },
    task: {
      create: async req => { manual.push(req); return { id: 21 }; },
      createFromProductionBatch: async req => { batches.push(req); return ok({ task_id: 32 }); },
      restoreArchived: async () => ({ success: true }),
    },
  };
  function select() {
    return {
      value: '', disabled: false, options: [],
      get selectedIndex() { return this.options.findIndex(o => o.value === this.value); },
      set innerHTML(markup) {
        this.options = Array.from(markup.matchAll(/<option value="([^"]*)"/g), m => ({ value: m[1], getAttribute: () => '' }));
        this.value = (markup.match(/<option value="([^"]*)" selected/) || [])[1] || this.options[0]?.value || '';
      },
      appendChild(option) { this.options.push(option); },
    };
  }
  function fill(html) {
    for (const [, tag, id, attrs] of html.matchAll(/<(input|select|textarea|button|div)[^>]*? id="(ct\w+)"([^>]*)>/g)) {
      const field = fields[id] = tag === 'select' ? select() : { value: '' };
      field.disabled = attrs.includes('disabled');
      if (tag === 'select') field.innerHTML = html.split('id="' + id + '"')[1].split('</select>')[0];
      if (id === 'ctTypeFields') Object.defineProperty(field, 'innerHTML', { set: fill });
    }
  }
  function render(body, footer) {
    for (const id of Object.keys(fields)) if (id.startsWith('ct')) delete fields[id];
    if (!body.includes('id="ctPathSection"')) return;
    const [common, section] = body.split('<div id="ctPathSection"');
    fill(common + footer);
    fields.ctPathSection = {
      set innerHTML(markup) {
        this.content = markup;
        for (const id of ['ctTypeFields', 'ctConstraint', 'ctTarget', 'ctProductionBatch', 'ctResponsibleUser',
          'ctExecutorUser', 'ctCycle', 'ctCyclePhaseHours', 'ctProcessCode', 'ctCycleStatus']) delete fields[id];
        fill(markup);
      },
    };
    fields.ctPathSection.innerHTML = section;
    fields.ctName.value = '合成任务';
  }
  const env = loadRenderer(['src/renderer/pages/page-task-center.js'], {
    WeakMap,
    document: {
      getElementById: id => fields[id] || null,
      createElement: () => ({ setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k]; } }),
    },
    currentUserInfo: { id: 7 }, currentPage: 'page-task-center', currentOperatorName: '甲',
    isoHoursDiff: () => 2, cycleTypeLabel: () => '合成周期',
    showModal: (_, body, footer) => render(body, footer),
    closeModal: () => { closed++; },
    switchPage: page => visits.push(page),
    _renderRecycleBinList: async () => { renders.push('recycle'); },
    window: { api },
  });
  env.context.renderTaskCenter = async () => { renders.push('tasks'); };
  function change(id, value, action) {
    fields[id].value = value;
    return env.actions['task.' + action](fields[id]);
  }
  return { fields, env, api, manual, batches, visits, scopes, renders, closed: () => closed,
    open: path => env.call('showCreateTaskModal', path),
    changePath: path => change('ctCreationPath', path, 'creationPathChange'),
    process: code => change('ctProcessCode', code, 'processCycleScopeChange'),
    batch: id => change('ctProductionBatch', id, 'productionBatchChange'),
    link: id => change('ctCycle', id, 'cycleSelectChange'),
    submit: () => env.actions['task.createTask'](),
  };
}

(async () => {
  {
    const f = fixture();
    const { fields, env } = f;
    await f.open();
    assert.deepStrictEqual(f.scopes, []);
    await f.process('pa');
    fields.ctTarget.value = '保留 <原文>';
    fields.ctConstraint.value = '工艺约束';
    fields.ctType.value = 'review_diagnosis';
    env.actions['task.typeSelectChange'](fields.ctType);
    assert.equal(fields.ctTarget.value, '保留 <原文>');
    f.link('1');
    fields.ctCyclePhaseHours.value = '0';
    await f.changePath('production_batch');
    assert.equal(fields.ctTarget.value, '保留 <原文>');
    assert(!fields.ctConstraint);
    assert.deepStrictEqual(fields.ctProductionBatch.options.map(o => o.value), ['a', 'b']);
    fields.ctTarget.value = '改'.repeat(1001);
    fields.ctResponsibleUser.value = '1';
    fields.ctExecutorUser.value = '2';
    await f.changePath('file_source');
    assert.deepStrictEqual([fields.ctName.value, fields.ctTarget.value.length, fields.ctConstraint.value,
      fields.ctProcessCode.value, fields.ctCycle.value, fields.ctCyclePhaseHours.value], ['合成任务', 1001, '工艺约束', 'pa', '1', '0']);
    await f.submit();
    assert.equal(f.manual.length, 0);
    assert(env.toasts.at(-1).message.includes('1000'));
    await f.changePath('production_batch');
    assert.equal(fields.ctTarget.value.length, 1001);
    assert.deepStrictEqual([fields.ctResponsibleUser.value, fields.ctExecutorUser.value], ['1', '2']);
    await f.batch('b');
    assert.equal(fields.ctTarget.value, '');
    assert.equal(fields.ctResponsibleUser.value, '');
    await f.changePath('file_source');
    assert.equal(fields.ctTarget.value.length, 1001);
    await f.process('pb');
    assert.deepStrictEqual([fields.ctTarget.value, fields.ctConstraint.value, fields.ctCycle.value], ['', '', '']);
    await f.process('pa');
    assert.equal(fields.ctConstraint.value, '工艺约束');
    assert.equal(fields.ctCycle.value, '');
    await f.open();
    assert.equal(fields.ctTarget.value, '');
    console.log('PASS Q191 scoped text survives type/path changes; no silent truncation or cross-process reuse');
  }
  {
    const f = fixture('DEVELOPMENT');
    const { fields, api, manual, env } = f;
    await f.open();
    assert(!fields.ctCycle);
    const queued = [];
    api.batchLineage.listAssignableUsers = () => { const d = deferred(); queued.push(d); return d.pending; };
    const first = f.changePath('production_batch');
    await new Promise(setImmediate);
    assert(fields.ctCreateSubmit.disabled);
    await f.changePath('research');
    const latest = f.changePath('production_batch');
    queued[1].resolve(users);
    await latest;
    queued[0].resolve(ok([{ id: 9, username: 'expired' }]));
    await first;
    assert(!fields.ctPathSection.content.includes('expired'));
    const a = f.batch('b'), b = f.batch('a'), c = f.batch('b');
    queued[4].resolve(users);
    await c;
    queued[3].resolve(ok([])); queued[2].resolve(ok([]));
    await Promise.all([a,b]);
    assert.deepStrictEqual(fields.ctResponsibleUser.options.map(x => x.value), ['', '1', '2']);
    await f.changePath('research');
    await f.submit();
    assert.equal(manual.length, 0, '手工目标必填');
    fields.ctTarget.value = '模拟目的';
    fields.ctName.value = '测'.repeat(201);
    await f.submit();
    assert.equal(manual.length, 0);
    fields.ctName.value = '测'.repeat(200);
    const reply = deferred();
    api.task.create = req => { manual.push(req); return reply.pending; };
    const pending = f.submit();
    assert(fields.ctCreateSubmit.disabled);
    assert.equal(await f.submit(), false);
    assert.equal(manual.length, 1);
    assert.strictEqual(manual[0].cycle_id, null);
    assert.strictEqual(manual[0].cycle_phase_hours, null);
    assert.equal(manual[0].task_name.length, 200);
    reply.resolve({ ok: false, errorCode: 'UNAUTHORIZED', errorMsg: '合成拒绝', id: 41 });
    await pending;
    assert.equal(fields.ctCreateSubmit.disabled, false);
    assert.equal(f.closed(), 0);
    assert(!env.toasts.some(t => t.type === 'success'));
    api.task.create = async () => undefined;
    await f.submit();
    assert.equal(f.closed(), 0);
    api.task.create = async () => ({ id: 21 });
    await f.submit();
    assert.deepStrictEqual(f.visits, ['page-task-data-editor']);
    assert.equal(env.context.currentEditTaskId, 21);
    console.log('PASS Q191 manual form waits for one real receipt and rejects delayed batch reads');
  }
  {
    const f = fixture();
    const { fields, api, env } = f;
    await f.open();
    const replies = [];
    api.cycle.listInProgress = code => {
      const d = deferred(); replies.push([code, d]); return d.pending;
    };
    const first = f.process('pa');
    assert.equal(fields.ctCycle.disabled, true);
    const latest = f.process('pb');
    assert.strictEqual(await f.submit(), false);
    replies[1][1].resolve(ok([cycle(2)]));
    await latest;
    replies[0][1].resolve(ok([cycle(1)]));
    await first;
    assert.deepStrictEqual(replies.map(r => r[0]), ['pa', 'pb']);
    assert.deepStrictEqual(fields.ctCycle.options.map(o => o.value), ['', '2']);
    const denied = f.process('pa');
    replies[2][1].resolve({ ok: false, errorCode: 'ENTITY_ACCESS_DENIED', data: [cycle(1)] });
    await denied;
    assert(fields.ctCycle.disabled && fields.ctCyclePhaseHours.disabled);
    assert.equal(fields.ctCycleStatus.textContent, '无法读取所选工艺的操作周期');
    api.cycle.listInProgress = async () => ok([]);
    await f.process('pb');
    assert.equal(fields.ctCycleStatus.textContent, '所选工艺暂无可关联的进行中周期');
    api.cycle.listInProgress = async () => ok([{ ...cycle(2), process_code: 'pb' }]);
    await f.process('pa');
    assert(fields.ctCycle.disabled);
    api.cycle.listInProgress = async () => ok([cycle(1)]);
    await f.process('pa');
    fields.ctTarget.value = '合成目标';
    f.link('1');
    for (const id of ['3', '1.0', '1x', '-1', '0', '1e0', '9007199254740993']) {
      fields.ctCycle.value = id;
      await f.submit();
    }
    fields.ctCycle.value = '1';
    for (const bad of ['NaN', 'Infinity', '1e319', '1e-999', '-1', '0abc', '0x20', ' ']) {
      fields.ctCyclePhaseHours.value = bad;
      await f.submit();
    }
    assert.equal(f.manual.length, 0);
    fields.ctCyclePhaseHours.value = '0';
    api.task.create = async req => { f.manual.push(req); return { ok: false, errorCode: 'TASK_CYCLE_UNAVAILABLE' }; };
    await f.submit();
    assert.strictEqual(f.manual[0].cycle_id, 1);
    assert.strictEqual(f.manual[0].cycle_phase_hours, 0);
    assert.strictEqual(f.manual[0].process_code, 'pa');
    assert.equal(fields.ctCycle.value, '');
    assert.equal(f.closed(), 0);
    assert(env.toasts.at(-1).message.includes('所选周期不可用'));
    fields.ctCyclePhaseHours.value = '777';
    api.task.create = async req => { f.manual.push(req); return { id: 19 }; };
    await f.submit();
    assert.strictEqual(f.manual[1].cycle_id, null);
    assert.strictEqual(f.manual[1].cycle_phase_hours, null);
    assert.deepStrictEqual(f.visits, ['page-task-data-editor']);
    for (const errorCode of ['ENTITY_ACCESS_DENIED', 'UNAUTHORIZED']) {
      await f.open();
      await f.process('pa');
      fields.ctTarget.value = '合成目标';
      f.link('1');
      fields.ctCyclePhaseHours.value = '';
      api.task.create = async req => {
        f.manual.push(req);
        return { ok: false, errorCode };
      };
      await f.submit();
      assert.strictEqual(f.manual.at(-1).cycle_phase_hours, null);
      assert.strictEqual(f.manual.at(-1).cycle_id, 1);
      assert.equal(fields.ctCycle.value, '');
      assert.equal(fields.ctCycle.options.length, 1);
      assert.equal(fields.ctCyclePhaseHours.value, '');
      assert.equal(await f.submit(), false);
      assert.deepStrictEqual(f.visits, ['page-task-data-editor']);
    }
    console.log('PASS Q191 process-scoped cycle IPC, denial, stale receipt, invalid number, zero and explicit null');
  }
  {
    const f = fixture();
    const { api, fields, env, batches } = f;
    await f.open('production_batch');
    fields.ctResponsibleUser.value = '1x';
    fields.ctExecutorUser.value = '2';
    await f.submit();
    fields.ctResponsibleUser.value = '1';
    fields.ctTarget.value = '测'.repeat(4001);
    await f.submit();
    assert.equal(fields.ctTarget.value.length, 4001);
    assert.equal(batches.length, 0);
    fields.ctTarget.value = '';
    fields.ctName.value = '测'.repeat(200);
    fields.ctRouting.value = 'local_only';
    fields.ctConf.value = 'core';
    api.task.createFromProductionBatch = async () => ({ ok: false, data: { task_id: 41 } });
    await f.submit();
    assert.equal(f.closed(), 0);
    const reply = deferred();
    api.task.createFromProductionBatch = req => { batches.push(req); return reply.pending; };
    const pending = f.submit();
    assert.strictEqual(await f.submit(), false);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].forced_routing_policy, 'local_only');
    assert.equal(batches[0].confidentiality_level, 'core');
    assert.strictEqual(batches[0].target_summary, undefined);
    assert.equal(batches[0].task_name.length, 200);
    assert.equal(batches[0].responsible_user_id, 1);
    assert.equal(batches[0].executor_user_id, 2);
    assert.equal(batches[0].batch_id, 'a');
    reply.resolve(ok({ task_id: 32 }));
    await pending;
    assert.deepStrictEqual(f.visits, ['page-task-data-editor']);
    assert.equal(env.context.currentEditTaskId, 32);
    console.log('PASS Q191 controlled batch form, assigned users, route policy and single submit');
  }
  {
    const f = fixture();
    const { api, env, fields } = f;
    const old = deferred();
    api.runtime.getMode = () => old.pending;
    const oldOpen = f.open();
    api.runtime.getMode = async () => ok({ mode: 'PRODUCTION' });
    await f.open();
    old.resolve(ok({ mode: 'DEVELOPMENT' }));
    await oldOpen;
    assert.equal(fields.ctCreationPath.value, 'file_source');
    const cycles = deferred();
    api.cycle.listInProgress = () => cycles.pending;
    const query = f.process('pa');
    env.context.currentUserInfo = { id: 22 };
    cycles.resolve(ok([cycle(31)]));
    await query;
    assert.equal(fields.ctCycle.options.length, 1);
    assert.equal(await f.submit(), false);
    assert.equal(f.manual.length, 0);
    await f.open('production_batch');
    fields.ctResponsibleUser.value = '1';
    fields.ctExecutorUser.value = '2';
    const pending = deferred();
    api.task.createFromProductionBatch = () => pending.pending;
    const oldSubmit = f.submit();
    await f.open();
    const closed = f.closed();
    pending.resolve(ok({ task_id: 77 }));
    await oldSubmit;
    assert.equal(f.closed(), closed);
    assert.deepStrictEqual(f.visits, []);
    assert(!fields.ctCreateSubmit.disabled);
    assert(!env.toasts.some(t => t.type === 'success'));
    console.log('PASS Q191 account change, replaced modal and stale creation cannot navigate or overwrite');
  }
  {
    const f = fixture();
    const { env, renders, api } = f;
    await env.call('restoreArchivedTask', 21, 'DEMO');
    env.context.currentPage = 'page-recycle-bin';
    await env.call('restoreArchivedTask', 22, 'DEMO');
    env.context.currentPage = 'page-dashboard';
    await env.call('restoreArchivedTask', 23, 'DEMO');
    assert.deepStrictEqual(renders, ['tasks', 'recycle']);
    env.context.currentPage = 'page-task-center';
    env.context.renderTaskCenter = async () => { throw new Error('合成刷新错误'); };
    await env.call('restoreArchivedTask', 24, 'DEMO');
    assert.equal(env.toasts.at(-1).message, '任务已恢复，列表暂时无法刷新。');
    const reply = deferred();
    api.task.restoreArchived = () => reply.pending;
    const pending = env.call('restoreArchivedTask', 25, 'DEMO');
    env.context.currentPage = 'page-recycle-bin';
    reply.resolve({ success: true });
    await pending;
    assert.deepStrictEqual(renders, ['tasks', 'recycle']);
    console.log('PASS Q191 recycle restore refreshes only the active page; refresh failure is not mutation failure');
  }
  {
    const host = { innerHTML: '' };
    const reads = [], restores = [];
    const row = id => ({ id, task_code: 'DEMO-' + id, task_name: '样本' + id, task_type: 'review_diagnosis' });
    let read = async () => ({ tasks: [row(11)], total: 11 });
    const env = loadRenderer(['src/renderer/pages/page-task-center.js', 'src/renderer/pages/page-recycle-bin.js'], {
      WeakMap,
      document: { getElementById: id => id === 'recycleBinContent' ? host : null },
      currentUserInfo: { id: 7 }, currentPage: 'page-recycle-bin',
      taskTypeLabels: {}, taskStatusLabels: {}, taskStatusTags: {}, formatUtcDate: () => '',
      gwEmpty: o => [o.title, o.desc, o.action].join(' '),
      gwToolbar: o => o.filters.join('') + (o.count == null ? '' : '共' + o.count + '条'),
      window: { api: { task: {
        listSoftArchived: p => { reads.push({ ...p }); return read(p); },
        restoreArchived: async id => { restores.push(id); return { success: true }; },
      } } },
    });
    const query = { keyword: '样本', task_type: 'review_diagnosis', page: 2, pageSize: 10 };
    env.context._recycleFilter = { ...query };
    const refresh = () => env.call('_renderRecycleBinList');
    await refresh();
    assert.match(host.innerHTML, /DEMO-11/);
    read = async () => { throw new Error('fixture-private-error'); };
    await env.call('restoreArchivedTask', 11, 'DEMO-11');
    assert.match(host.innerHTML, /读取失败/);
    assert.match(host.innerHTML, /recycle.retry/);
    assert.doesNotMatch(host.innerHTML, /回收站为空|共0条|fixture-private-error/);
    read = async p => ({ tasks: p.offset ? [] : Array.from({ length: 10 }, (_, i) => row(i + 1)), total: 10 });
    await env.actions['recycle.retry']();
    assert.deepStrictEqual(restores, [11], '重试只重读，不重新恢复');
    assert.deepStrictEqual(reads[2], reads[1]);
    assert.deepStrictEqual(reads[3], { ...reads[1], offset: 0 });
    assert.match(host.innerHTML, /DEMO-10/);
    assert.doesNotMatch(host.innerHTML, /DEMO-11|回收站为空|读取失败/);
    assert.equal(env.window['getPageState_page-recycle-bin']().page, 1);
    console.log('PASS W5-2 Q106/Q191 restore, retry and final page recovery');
    for (const reply of [null, { ok: false, tasks: [], total: 0 }, { tasks: [] }, { tasks: [], total: 1 }]) {
      read = async () => reply;
      await refresh();
      assert.match(host.innerHTML, /读取失败/);
      assert.doesNotMatch(host.innerHTML, /回收站为空|共0条/);
    }
    const delayed = deferred();
    read = () => delayed.pending;
    const old = refresh();
    read = async () => ({ tasks: [], total: 0 });
    await refresh();
    assert.match(host.innerHTML, /暂无匹配的分析任务/);
    assert.doesNotMatch(host.innerHTML, /回收站为空/);
    await env.actions['recycle.resetFilter']();
    assert.match(host.innerHTML, /回收站为空/);
    delayed.resolve({ tasks: [row(22)], total: 1 });
    await old;
    assert.doesNotMatch(host.innerHTML, /DEMO-22/);
    for (const change of [{ currentUserInfo: { id: 9 } }, { currentPage: 'page-dashboard' }]) {
      read = async () => ({ tasks: [row(23)], total: 1 });
      const pending = refresh();
      Object.assign(env.context, change);
      await pending;
      assert.doesNotMatch(host.innerHTML, /DEMO-23/);
    }
    console.log('PASS W5-2 Q106 invalid, filtered, empty and late recycle-list reads');
  }
  console.log('V6.1 T2 task center routing checks passed');
})().catch(err => { console.error(err); process.exitCode = 1; });
