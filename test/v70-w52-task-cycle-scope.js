'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
  const dist = (...p) => path.join(__dirname, '..', 'dist', ...p);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-w52-cycle-'));
  let win;
  let database;
  let context;
  try {
    app.setPath('userData', dir);
    const mode = require(dist('services', 'runtime-mode-service'));
    mode.setFirstRunModeSelection('PRODUCTION');
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'synthetic.db'));
    const db = database.getDatabase();
    assert.strictEqual(mode.getActiveMode(db), 'PRODUCTION');
    context = require(dist('main', 'ipc-context'));
    const ctx = context.createIpcContext();
    const { withAuthGate } = require(dist('main', 'ipc-auth-gate'));
    const { registerTaskHandlers } = require(dist('main', 'ipc', 'task'));
    const { registerCycleHandlers } = require(dist('main', 'ipc', 'cycles'));
    withAuthGate(() => { registerTaskHandlers(ctx); registerCycleHandlers(ctx); });
    const addUser = db.prepare('INSERT INTO users (username,display_name,password_hash,role) VALUES (?,?,?,?)');
    const admin = Number(addUser.run('cycle-test-admin', 'Synthetic admin', 'not-used', 'admin').lastInsertRowid);
    const operator = Number(addUser.run('cycle-test-owner', 'Synthetic operator', 'not-used', 'operator').lastInsertRowid);
    const a = 'cycle_test_a';
    const b = 'cycle_test_b';
    const addProcess = db.prepare('INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES (?,?,0)');
    addProcess.run(a, 'Synthetic A');
    addProcess.run(b, 'Synthetic B');
    db.prepare(`INSERT INTO user_access_scopes(user_id,process_code,granted_by_user_id,created_at)
      VALUES (?,?,?,CURRENT_TIMESTAMP)`).run(operator, a, admin);
    const node = db.prepare(`INSERT INTO cp_graph_nodes(node_id,node_type,node_code,display_name,process_code,is_active)
      VALUES (?,'furnace',?,?,?,?)`);
    node.run('cycle-a', 'A', 'Active A', a, 1);
    node.run('cycle-b', 'B', 'Active B', b, 1);
    node.run('cycle-inactive', 'I', 'Inactive A', a, 0);
    const cycle = db.prepare(`INSERT INTO operation_cycles(node_id,cycle_type,cycle_no,started_at,ended_at,notes)
      VALUES (?,'coking',?,'2026-01-01 01:00:00',?,'Not part of the task picker')`);
    const add = (id, number, ended = null) => Number(cycle.run(id, number, ended).lastInsertRowid);
    const valid = add('cycle-a', 2);
    const otherProcess = add('cycle-b', 1);
    const ended = add('cycle-a', 1, '2026-01-01 03:00:00');
    const inactive = add('cycle-inactive', 1);
    const old = db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_status,creator_name,creator_user_id,
      target_summary,process_code,cycle_id,cycle_phase_hours,is_archived)
      VALUES ('Q191-OLD','Existing task','current_optimization','archived','Synthetic operator',?,'Historical case',?,?,1,1)`);
    const oldId = Number(old.run(operator, a, ended).lastInsertRowid);
    context.setCurrentUser({ id: operator, username: 'cycle-test-owner', display_name: 'Synthetic operator', role: 'operator' });
    win = new BrowserWindow({ show: false, webPreferences: {
      preload: dist('main', 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false,
    }});
    await win.loadURL('data:text/html;charset=utf-8,<title>Q191 synthetic IPC fixture</title>');
    const call = (group, method, ...args) => win.webContents.executeJavaScript(
      `window.api[${JSON.stringify(group)}][${JSON.stringify(method)}](...${JSON.stringify(args)})`,
    );
    const options = await call('cycle', 'listInProgress', a);
    assert.ok(options.ok);
    assert.deepStrictEqual(options.data.map(c => c.cycle_id), [valid]);
    assert.strictEqual(options.data[0].node_name, 'Active A');
    assert.strictEqual(Object.hasOwn(options.data[0], 'notes'), false);
    assert.strictEqual((await call('cycle', 'listInProgress', b)).errorCode, 'ENTITY_ACCESS_DENIED');
    const create = (name, cycleId, phase = null, code = a) => call('task', 'create', {
      task_name: name, task_type: 'current_optimization', task_source: 'manual_create',
      confidentiality_level: 'normal', target_summary: 'Synthetic objective', process_code: code,
      cycle_id: cycleId, cycle_phase_hours: phase,
    });
    const count = db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks');
    const before = count.get().n;
    for (const id of [otherProcess, ended, inactive]) {
      assert.strictEqual((await create('Not created', id)).errorCode, 'TASK_CYCLE_UNAVAILABLE');
    }
    assert.strictEqual((await create('Negative duration', valid, -1)).errorCode, 'INVALID_PARAM');
    assert.strictEqual(count.get().n, before);
    // 已有下拉选项不是授权票据：用同一登录会话、同一正整数 ID 重放选择后的变化。
    const stale = async (change, restore) => {
      assert.deepStrictEqual((await call('cycle', 'listInProgress', a)).data.map(c => c.cycle_id), [valid]);
      change();
      try {
        assert.deepStrictEqual((await call('cycle', 'listInProgress', a)).data, []);
        assert.strictEqual((await create('Stale choice', valid, 0)).errorCode, 'TASK_CYCLE_UNAVAILABLE');
        assert.strictEqual(count.get().n, before);
      } finally { restore(); }
    };
    const finish = db.prepare('UPDATE operation_cycles SET ended_at=? WHERE cycle_id=?');
    await stale(() => finish.run('2026-02-01 00:00:00', valid), () => finish.run(null, valid));
    const active = db.prepare("UPDATE cp_graph_nodes SET is_active=? WHERE node_id='cycle-a'");
    await stale(() => active.run(0), () => active.run(1));
    const move = db.prepare("UPDATE cp_graph_nodes SET process_code=? WHERE node_id='cycle-a'");
    await stale(() => move.run(b), () => move.run(a));

    // B 的周期确实存在并符合 B，但操作者只获 A；不能用匹配的工艺文本跨越授权。
    assert.strictEqual((await create('Wrong scope', otherProcess, 0, b)).errorCode, 'ENTITY_ACCESS_DENIED');
    const account = db.prepare('UPDATE users SET is_active=? WHERE id=?');
    account.run(0, operator);
    try {
      assert.strictEqual((await call('cycle', 'listInProgress', a)).errorCode, 'ENTITY_ACCESS_DENIED');
      assert.strictEqual((await create('Disabled owner', valid, 0)).errorCode, 'ENTITY_ACCESS_DENIED');
    } finally { account.run(1, operator); }
    for (const badId of [0, -1, valid + 0.5, Number.MAX_SAFE_INTEGER + 1, true, [valid], { id: valid }, valid + 10000]) {
      assert.strictEqual((await create('Invalid cycle', badId, 0)).errorCode, 'TASK_CYCLE_UNAVAILABLE');
    }
    for (const badHours of [false, '0', [0], { value: 0 }]) {
      assert.strictEqual((await create('Invalid hours', valid, badHours)).errorCode, 'INVALID_PARAM');
    }
    // JSON.stringify 会把非有限数转成 null。直接通过 preload 传递，不能误测成可选空值。
    for (const token of ['NaN', 'Infinity', '-Infinity']) {
      const r = await win.webContents.executeJavaScript(
        `window.api.task.create({task_name:'Nonfinite',task_type:'current_optimization',task_source:'manual_create',` +
        `confidentiality_level:'normal',target_summary:'Synthetic objective',process_code:${JSON.stringify(a)},` +
        `cycle_id:${valid},cycle_phase_hours:${token}})`);
      assert.strictEqual(r.errorCode, 'INVALID_PARAM');
    }
    assert.strictEqual(count.get().n, before);
    const selected = await create('Authorized association', valid, 2.5);
    assert.ok(selected.id > 0);
    assert.strictEqual(selected.cycle_id, valid);
    assert.strictEqual(selected.cycle_phase_hours, 2.5);
    assert.strictEqual((await call('task', 'getById', selected.id)).cycle_id, valid);
    const optional = await create('No association', null);
    assert.ok(optional.id > 0);
    assert.strictEqual(optional.cycle_id, null);
    assert.strictEqual((await call('task', 'getById', oldId)).cycle_id, ended);
    // 创建与更新均不能用传入的另一工艺跨挂、改历史或保留旧周期时长。
    const edit = (id, patch) => call('task', 'update', id, patch);
    const get = id => call('task', 'getById', id);
    assert.strictEqual((await create('No cycle, no phase', null, 2)).errorCode, 'INVALID_PARAM');
    assert.strictEqual((await create('String id', String(valid))).errorCode, 'TASK_CYCLE_UNAVAILABLE');
    assert.strictEqual((await edit(oldId, { cycle_id: valid })).errorCode, 'TASK_INPUTS_FROZEN');
    assert.strictEqual((await get(oldId)).cycle_id, ended);
    for (const id of [otherProcess, ended, inactive, String(valid), 0]) {
      const bad = await edit(selected.id, { process_code: b, cycle_id: id, task_name: 'Do not persist' });
      assert.strictEqual(bad.errorCode, 'TASK_CYCLE_UNAVAILABLE');
    }
    assert.strictEqual((await edit(selected.id, { cycle_phase_hours: -1 })).errorCode, 'INVALID_PARAM');
    assert.strictEqual((await edit(optional.id, { cycle_phase_hours: 1 })).errorCode, 'INVALID_PARAM');
    assert.strictEqual((await get(selected.id)).task_name, 'Authorized association');
    assert.strictEqual((await get(selected.id)).cycle_phase_hours, 2.5);
    assert.strictEqual((await edit(selected.id, { cycle_phase_hours: 0 })).cycle_phase_hours, 0);
    const cleared = await edit(selected.id, { cycle_id: null });
    assert.strictEqual(cleared.cycle_id, null);
    assert.strictEqual(cleared.cycle_phase_hours, null);
    assert.strictEqual((await edit(selected.id, { cycle_id: valid })).cycle_id, valid);
    // 选择器返回以后、提交以前，权限变化必须生效，不能拿旧选项继续写入。
    db.prepare('DELETE FROM user_access_scopes WHERE user_id=? AND process_code=?').run(operator, a);
    assert.strictEqual((await call('cycle', 'listInProgress', a)).errorCode, 'ENTITY_ACCESS_DENIED');
    assert.strictEqual((await create('After revocation', valid)).errorCode, 'ENTITY_ACCESS_DENIED');
    assert.strictEqual((await edit(selected.id, { cycle_phase_hours: 2 })).errorCode, 'ENTITY_ACCESS_DENIED');
    assert.strictEqual((await edit(selected.id, { cycle_id: null })).errorCode, 'ENTITY_ACCESS_DENIED');
    assert.strictEqual(count.get().n, before + 2);
    const stillBound = db.prepare('SELECT cycle_id,cycle_phase_hours FROM analysis_tasks WHERE id=?').get(selected.id);
    assert.strictEqual(stillBound.cycle_id, valid);
    assert.strictEqual(stillBound.cycle_phase_hours, null);
    context.setCurrentUser({ id: admin, username: 'cycle-test-admin', display_name: 'Synthetic admin', role: 'admin' });
    addUser.run('cycle-retained-admin', 'Retained admin', 'not-used', 'admin');
    db.prepare("UPDATE users SET role='operator' WHERE id=?").run(admin);
    assert.strictEqual((await call('cycle', 'listInProgress', a)).errorCode, 'ENTITY_ACCESS_DENIED');
    assert.strictEqual((await create('Demoted operator', valid)).errorCode, 'ENTITY_ACCESS_DENIED');
    assert.strictEqual(count.get().n, before + 2);
    console.log('PASS Q191 stale selection, moved node, disabled operator, invalid types and nonfinite duration');
    console.log('PASS Q191 scoped update, frozen history, true zero, unlink, stale authorization and no partial writes');
    console.log('PASS Q191 task cycle choices and explicit create checks over actual Electron preload/IPC/SQLite');
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    if (context) context.setCurrentUser(null);
    if (database) database.closeDatabase();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}).then(() => app.exit(0)).catch(error => {
  console.error(error);
  app.exit(1);
});
