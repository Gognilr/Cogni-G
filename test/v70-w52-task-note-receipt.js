'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
  const dist = (...p) => path.join(__dirname, '..', 'dist', ...p);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-w52-note-'));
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
    withAuthGate(() => { registerTaskHandlers(ctx); });
    const addUser = db.prepare('INSERT INTO users (username,display_name,password_hash,role) VALUES (?,?,?,?)');
    const operator = Number(addUser.run('note-owner', 'Synthetic owner', 'not-used', 'operator').lastInsertRowid);
    const other = Number(addUser.run('note-other', 'Synthetic other', 'not-used', 'operator').lastInsertRowid);
    const insert = db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_status,creator_name,creator_user_id,
      target_summary,is_archived) VALUES (?,?,'current_optimization',?,'Synthetic owner',?,'Test only',?)`);
    const draft = Number(insert.run('N1', 'Note 1', 'draft', operator, 0).lastInsertRowid);
    const frozen = Number(insert.run('N2', 'Note 2', 'archived', operator, 1).lastInsertRowid);
    const foreign = Number(insert.run('N3', 'Note 3', 'draft', other, 0).lastInsertRowid);
    const count = () => db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='LOCAL_TASK_NOTES_SAVED'").get().n;
    const kbCount = () => db.prepare('SELECT COUNT(*) AS n FROM local_knowledge_docs').get().n;
    const before = count(), kb = kbCount();
    win = new BrowserWindow({ show: false, webPreferences: {
      preload: dist('main', 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false,
    }});
    await win.loadURL('data:text/html;charset=utf-8,<title>Q184 synthetic IPC fixture</title>');
    const save = (...args) => win.webContents.executeJavaScript(
      `window.api.task.saveLocalNotes(...${JSON.stringify(args)})`,
    );
    context.setCurrentUser(null);
    assert.equal((await save(draft, 'private')).errorCode, 'UNAUTHORIZED');
    context.setCurrentUser({ id: operator, username: 'note-owner', display_name: 'Synthetic owner', role: 'operator' });
    for (const id of [String(draft), draft + 'junk', 0, 1.25]) {
      assert.equal((await save(id, 'test')).errorCode, 'SCHEMA_VALIDATION_FAILED');
    }
    for (const [notes, type] of [['  ', 'sop'], ['x'.repeat(20001), 'other'], ['test', 'bad_type']]) {
      assert.equal((await save(draft, notes, type)).errorCode, 'SCHEMA_VALIDATION_FAILED');
    }
    assert.equal((await save(foreign, 'test')).errorCode, 'ENTITY_ACCESS_DENIED');
    assert.equal((await save(frozen, 'test')).errorCode, 'TASK_INPUTS_FROZEN');
    db.prepare('UPDATE users SET is_active=0 WHERE id=?').run(operator);
    assert.equal((await save(draft, 'test')).errorCode, 'ENTITY_ACCESS_DENIED');
    db.prepare('UPDATE users SET is_active=1 WHERE id=?').run(operator);
    assert.equal(count(), before);
    db.exec(`CREATE TEMP TRIGGER deny_test_note BEFORE INSERT ON audit_logs
      WHEN NEW.action_code='LOCAL_TASK_NOTES_SAVED' BEGIN SELECT RAISE(ABORT,'fixture-denial'); END`);
    assert.equal((await save(draft, 'synthetic rollback')).errorCode, 'AUDIT_UNAVAILABLE');
    db.exec('DROP TRIGGER temp.deny_test_note');
    assert.equal(count(), before);
    const good = await save(draft, 'synthetic note', 'incident_review');
    assert.equal(good.ok, true);
    assert.equal(good.data, true);
    assert.ok(good.auditId > 0);
    const row = db.prepare('SELECT * FROM audit_logs WHERE id=?').get(good.auditId);
    assert.equal(row.action_target_id, draft);
    assert.equal(row.action_target_type, 'analysis_task');
    assert.equal(row.action_code, 'LOCAL_TASK_NOTES_SAVED');
    assert.equal(row.operator_name, 'Synthetic owner');
    assert.deepEqual(JSON.parse(row.detail_json), { notes: 'synthetic note', note_type: 'incident_review', operator_user_id: operator });
    assert.equal(count(), before + 1);
    assert.equal(kbCount(), kb);
    console.log('PASS Q184-A exact owner, frozen input, malformed and inactive denied, audit rollback and receipt');
    await rendererCheck(good);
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

async function rendererCheck(good) {
  const { loadRenderer } = require('./helpers/renderer-vm');
  const el = {
    editorScrollContainer: { dataset: {} }, localDocsText: { value: 'sample' },
    localDocsSave: { disabled: false }, chkAddToKnowledge: { checked: true },
    localDocsKbType: { value: 'other' },
  };
  let saved = 0, added = 0, create = null;
  let reply;
  const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
    currentEditTaskId: 31, currentUserInfo: { id: 8 }, document: {
      addEventListener() {}, getElementById: id => el[id] || null,
    },
    window: {
      GwFeatureModules: { taskDataEditorState: { get: () => null } },
      api: {
        task: { saveLocalNotes: async () => { saved++; return reply(); } },
        knowledge: { addDoc: async () => { added++; return create; } },
        audit: { listAuditLogsByTask: async () => ({ ok: false }) },
      },
    },
  });
  const click = () => r.call('saveLocalDocs', 31);
  el.editorScrollContainer.dataset.taskInputsLocked = '1';
  assert.equal(await click(), false);
  assert.equal(saved, 0);
  el.editorScrollContainer.dataset.taskInputsLocked = '0';
  for (const result of [null, { ok: false }, { ok: true }, { ok: true, data: true }]) {
    reply = () => result;
    assert.equal(await click(), false);
  }
  reply = () => { throw Error('write rejected'); };
  assert.equal(await click(), false);
  assert.equal(added, 0);
  let resolveSave;
  reply = () => new Promise(resolve => { resolveSave = resolve; });
  const pending = click();
  assert.equal(await click(), false);
  assert.equal(saved, 6);
  r.context.currentEditTaskId = 32;
  resolveSave(good);
  assert.equal(await pending, false);
  assert.equal(added, 0);
  r.context.currentEditTaskId = 31;
  el.localDocsSave = { disabled: false };
  reply = () => good;
  create = { ok: false };
  assert.equal(await click(), false);
  assert.equal(added, 1);
  assert.match(r.toasts.at(-1).message, /已保存.*未获确认/);
  assert.ok(!r.toasts.some(t => t.type === 'success'));
  create = { ok: true, data: { doc_uuid: 'test-document' } };
  assert.equal(await click(), true);
  assert.equal(added, 2);
  assert.equal(el.chkAddToKnowledge.checked, false);
  assert.match(r.toasts.at(-1).message, /未提交给模型/);
  assert.equal(await click(), true);
  assert.equal(added, 2);
  // Reuse this editor's events, rather than a second standalone smoke pass.
  const listeners = new Map();
  function wire(item, key) {
    item.addEventListener = (event, handler) => listeners.set(key + ':' + event, handler);
    return item;
  }
  const editor = wire(el.localDocsText, 'note');
  const ref = el.chkTaskModelReference = wire({ checked: true, disabled: true }, 'ref');
  const share = wire(el.chkAddToKnowledge, 'share');
  editor.defaultValue = editor.value = '';
  r.window.api.audit.listAuditLogsByTask = async () => [{ action_target_id: 31, action_target_type: 'analysis_task',
    action_code: 'LOCAL_TASK_NOTES_SAVED', detail_json: JSON.stringify({ notes: 'prior', note_type: 'other' }) }];
  await r.call('loadLocalDocsNote',31);
  assert.equal(editor.value,'prior');
  assert.equal(ref.checked,false); assert.equal(ref.disabled,true);
  const edit = text => { editor.value=text; listeners.get('note:input')(); };
  edit(' prior '); assert.equal(ref.disabled,true);
  edit('fresh'); assert.equal(ref.disabled,false);
  share.checked=true;
  ref.checked=true; listeners.get('ref:change')(); assert.equal(share.checked,false);
  share.checked=true; listeners.get('share:change')(); assert.equal(ref.checked,false);
  ref.checked=true; assert.equal(await click(),false); // reject malformed double opt-in
  listeners.get('ref:change')();
  edit('fresh edit'); assert.equal(ref.checked,false);
  ref.checked=true; listeners.get('ref:change')();
  let sent;
  r.window.api.task.saveLocalNotes = async (...args) => { sent=args; return {...good, taskModelAllowed:true}; };
  assert.equal(await click(),true);
  assert.deepEqual(sent,[31,'fresh edit','other',true]);
  assert.equal(added,2);
  assert.equal(ref.checked,false); assert.equal(ref.disabled,true);
  edit('new contents');
  ref.checked=true;
  r.window.api.task.saveLocalNotes = async () => good; // old response cannot prove consent
  assert.equal(await click(),false);
  assert.match(r.toasts.at(-1).message,/未确认本机模型参考/);
  edit('not shared');
  r.window.api.task.saveLocalNotes = async (...args) => { sent=args; return good; };
  assert.equal(await click(),true); assert.equal(sent[3],undefined); assert.equal(added,2);
  console.log('PASS Q184-A renderer unconfirmed receipt, duplicate and stale, separate knowledge write');
}
