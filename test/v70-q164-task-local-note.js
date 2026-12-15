'use strict';

// 最终统一回归用：独立临时库 + 真实 preload/IPC；不启动模型和网络。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(() => require('./helpers/isolated-fixture').withElectronScratch(app, __filename, 'q164-note-', async dir => {
  let database, context, win;
  try {
    app.setPath('userData', dir);
    require('../dist/services/runtime-mode-service').setFirstRunModeSelection('PRODUCTION');
    database = require('../dist/main/database');
    database.initDatabase(path.join(dir, 'synthetic.db'));
    const db = database.getDatabase();
    context = require('../dist/main/ipc-context');
    const { withAuthGate } = require('../dist/main/ipc-auth-gate');
    const { registerTaskHandlers } = require('../dist/main/ipc/task');
    const { readTaskLocalReference: read } = require('../dist/services/local-knowledge-provenance');
    const migration = require('../dist/main/migrations/local-knowledge-origin');
    const { auditRepository } = require('../dist/repositories/audit-repository');
    withAuthGate(() => registerTaskHandlers(context.createIpcContext()));
    migration.verifyLocalKnowledgeOrigin(db);
    const person = (username, role) => ({
      id: Number(db.prepare(`INSERT INTO users(username,display_name,password_hash,role)
        VALUES (?,?,'unused',?)`).run(username, username, role).lastInsertRowid),
      username, display_name: username, role,
    });
    const owner = person('q164_owner', 'operator');
    const other = person('q164_other', 'operator');
    const admin = person('q164_admin', 'admin');
    const task = (code, author) => Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,creator_user_id,target_summary)
      VALUES (?,?,'current_optimization','draft',?,?,'synthetic')`)
      .run(code, code, author.username, author.id).lastInsertRowid);
    const id = task('Q164-A', owner), second = task('Q164-B', owner), foreign = task('Q164-C', other);
    const shared = () => db.prepare('SELECT count(*) AS n FROM local_knowledge_docs').get().n;
    const before = shared();
    const source = auditId => db.prepare('SELECT detail_json FROM audit_logs WHERE id=?').get(auditId);
    const ref = () => read(id, owner.id);
    win = new BrowserWindow({ show: false, webPreferences: {
      preload: path.resolve(__dirname, '../dist/main/preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
    } });
    await win.loadURL('data:text/html;charset=utf-8,<title>Q164 isolated</title>');
    const save = (...args) => win.webContents.executeJavaScript(
      'window.api.task.saveLocalNotes(...' + JSON.stringify(args) + ')');
    const permit = async (text) => {
      const result = await save(id, text, 'other', true);
      assert.equal(result.taskModelAllowed, true);
      assert.equal(result.ok, true);
      assert.equal(result.data, true);
      assert.equal(ref()?.text, text);
      assert.equal(JSON.parse(source(result.auditId).detail_json).task_model_request, ref().revision);
      return result.auditId;
    };

    context.setCurrentUser(owner);
    for (const invalid of [null, 1, 'true', {}, []]) {
      assert.equal((await save(id, 'unsafe', 'sop', invalid)).errorCode, 'SCHEMA_VALIDATION_FAILED');
    }
    assert.equal((await save(foreign, 'wrong owner', 'sop', true)).errorCode, 'ENTITY_ACCESS_DENIED');
    const old = await save(id, 'before', 'sop');
    assert.deepEqual(JSON.parse(source(old.auditId).detail_json),
      { notes: 'before', note_type: 'sop', operator_user_id: owner.id });
    assert.equal(ref(), null);
    assert.equal((await save(id, ' before ', 'other', true)).taskModelAllowed, false);
    assert.equal(ref(), null);
    await permit('first');
    const first = ref().revision;
    assert.equal(read(second, owner.id), null);
    assert.equal(read(id, String(owner.id)), null);
    assert.equal(read(String(id), owner.id), null);
    assert.equal(read(id, other.id), null);
    context.setCurrentUser(admin);
    assert.equal(ref(), null);
    assert.equal(read(id, admin.id), null);
    context.setCurrentUser(null);
    assert.equal(ref(), null);
    context.setCurrentUser(owner);
    context.setIsAuthenticated(false);
    assert.equal(ref(), null);
    context.setCurrentUser(owner);
    await permit('second');
    assert.notEqual(ref().revision, first);
    await save(id, 'new unselected', 'other', false);
    assert.equal(ref(), null);
    await permit('third');
    await save(id, 'legacy write', 'other');
    assert.equal(ref(), null);

    await permit('fourth');
    db.exec(`CREATE TEMP TRIGGER simulated_fault BEFORE INSERT ON task_knowledge_notes
      BEGIN SELECT RAISE(ABORT,'synthetic failure'); END`);
    const partial = await save(id, 'unconfirmed', 'sop', true);
    db.exec('DROP TRIGGER temp.simulated_fault');
    assert.equal(partial.ok, true);
    assert.equal(partial.taskModelAllowed, false);
    assert.equal(JSON.parse(source(partial.auditId).detail_json).task_model_request, undefined);
    assert.equal(ref(), null);
    db.exec(`CREATE TEMP TRIGGER no_audit BEFORE INSERT ON audit_logs
      WHEN NEW.action_code='LOCAL_TASK_NOTES_SAVED' BEGIN SELECT RAISE(ABORT,'no receipt'); END`);
    assert.equal((await save(id, 'audit denied', 'other', true)).errorCode, 'AUDIT_UNAVAILABLE');
    db.exec('DROP TRIGGER temp.no_audit');
    assert.equal(ref(), null);

    const oldProcess = db.prepare('SELECT process_code FROM analysis_tasks WHERE id=?').get(id).process_code;
    db.prepare('INSERT INTO process_defs(process_code,process_name,created_at) VALUES(?,?,?)')
      .run('NOTE_BOUNDARY','Note scope',new Date().toISOString());
    const setProcess = db.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?');
    await permit('process switch');
    setProcess.run('NOTE_BOUNDARY',id);
    setProcess.run(oldProcess,id);
    assert.equal(ref(),null);
    const setType = db.prepare('UPDATE analysis_tasks SET task_type=? WHERE id=?');
    await permit('task purpose switch');
    setType.run('review_diagnosis',id);
    setType.run('current_optimization',id);
    assert.equal(ref(),null);

    await permit('fifth');
    db.prepare('UPDATE users SET is_active=0 WHERE id=?').run(owner.id);
    assert.equal(ref(), null);
    db.prepare('UPDATE users SET is_active=1 WHERE id=?').run(owner.id);
    assert.equal(ref(), null);
    await permit('sixth');
    const changeOwner = db.prepare('UPDATE analysis_tasks SET creator_user_id=? WHERE id=?');
    changeOwner.run(other.id, id);
    assert.equal(ref(), null);
    changeOwner.run(owner.id, id);
    assert.equal(ref(), null);
    const auditId = await permit('last');
    const transition = db.prepare('UPDATE analysis_tasks SET task_status=? WHERE id=?');
    transition.run('calling_model', id);
    assert.equal(ref().text, 'last');
    assert.equal((await save(id, 'locked', 'sop', true)).errorCode, 'TASK_INPUTS_FROZEN');
    transition.run('archived', id);
    assert.equal(ref(), null);
    transition.run('draft', id);
    assert.equal(ref(), null);
    assert.ok(source(auditId));
    const retained = await permit('delete reference only');
    db.prepare('DELETE FROM analysis_tasks WHERE id=?').run(id);
    assert.equal(db.prepare('SELECT count(*) AS n FROM task_knowledge_notes WHERE task_id=?').get(id).n, 0);
    assert.ok(source(retained));
    assert.equal(shared(), before);
    assert.equal(auditRepository.verifyChain().ok, true);

    // 旧表数据只保留原审计语义；反向、前向不得据旧行重建引用。
    const scratch = db.transaction(() => {
      db.exec(migration.LOCAL_KNOWLEDGE_ORIGIN_REVERSE_SQL);
      migration.localKnowledgeOrigin.run(db);
      migration.verifyLocalKnowledgeOrigin(db);
      assert.equal(db.prepare('SELECT count(*) AS n FROM task_knowledge_notes').get().n, 0);
      assert.ok(source(retained));
    });
    scratch();
    console.log('PASS Q164 task-only opt-in, same-save receipt, authorization, replacement and lifecycle');
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    if (context) context.setCurrentUser(null);
    if (database) database.closeDatabase();
  }
})).then(() => app.exit(0)).catch(err => { console.error(err); app.exit(1); });
